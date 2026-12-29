import {assert} from "@open-wc/testing";
import {MailJmap} from "../jmap";
import type {MailApp} from "../app";

/**
 * Coverage for doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 3: sending/saving AS a
 * pinned shared mailbox's own identity. MailJmap.getPinnedSharedMailboxIdentities() (tested
 * directly in MailJmapSharedAccountsNamespaceRoot.test.ts) tags each synthetic identity with the
 * foreign accountId it belongs to (`sharedAccountId`), embedded in its own `id`
 * (SHARED_ACCOUNTS_ROOT_ID + accountId + SHARED_ACCOUNT_SEP + <Stalwart's own native id>) -
 * resolveComposeContext() recovers that `targetAccountId` from the chosen ident_id alone (no extra
 * lookup) and every Drafts/Sent/Identity/EmailSubmission call then runs against THAT account
 * instead of the profile's own primary token.accountId. These tests exercise sendNewEmail() end to
 * end (same "sequential requestMany() calls, counted by call order" harness as
 * MailJmapSendNewEmailSentFolderOverride.test.ts's own createFakeClient()) and assert every one of
 * those calls actually targets the foreign account, not the primary one.
 */

const EMAIL = {to : ["recipient@example.org"], subject : "Hello", body : "Hi there", isHtml : false};

function createFakeApp() : MailApp
{
	const egw = {
		user : (_key : string) => 1,
		lang : (label : string, ...args : string[]) =>
		{
			let i = 0;
			return String(label).replace(/%(\d+)/g, () => args[i++] ?? '');
		},
		preference : (_key : string, _app? : string) => null,
		config : (_name : string, _app? : string) => null,
		request : async() => ({}),
		message : (_msg : string, _type? : string) => {},
	};
	return {egw, getCustomLabels : () => ({})} as unknown as MailApp;
}

function sharedIdentityId(accountId : string, nativeId : string) : string
{
	return (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + accountId + (MailJmap as any).SHARED_ACCOUNT_SEP + nativeId;
}

/**
 * Same per-call "steps" dispatch as MailJmapSendNewEmailSentFolderOverride.test.ts's own
 * createFakeClient(), but captures every `accountId` argument instead of asserting inline, so each
 * test can check exactly which account every single JMAP call targeted.
 */
function createFakeClient(identityEmail : string, mailboxes : any[]) :
	{client : any, calls : {mailboxQuery : string[], identityGet : string[], emailSetCreate : string[], submissionSet : string[], submissionDestroy : string[], emailSetUpdate : string[]}}
{
	const calls = {
		mailboxQuery : [] as string[], identityGet : [] as string[], emailSetCreate : [] as string[],
		submissionSet : [] as string[], submissionDestroy : [] as string[], emailSetUpdate : [] as string[],
	};
	const steps : any[] = [
		{
			Mailbox : {
				query : (args : any) => { calls.mailboxQuery.push(args.accountId); return {$ref : () => undefined}; },
				get : (_args : any) => ({list : mailboxes}),
			},
			Identity : {
				get : (args : any) =>
				{
					calls.identityGet.push(args.accountId);
					return {list : [{id : 'stalwart-native-id', email : identityEmail}]};
				},
			},
		},
		{
			Email : {
				set : (args : any) => { calls.emailSetCreate.push(args.accountId); return {created : {s1 : {id : 'draft-id'}}, notCreated : {}}; },
			},
		},
		{
			EmailSubmission : {
				set : (args : any) =>
				{
					calls.submissionSet.push(args.accountId);
					return {created : {sub1 : {id : 'sub-id', blobId : 'blob-id'}}, notCreated : {}};
				},
			},
		},
		{
			EmailSubmission : {
				set : (args : any) => { calls.submissionDestroy.push(args.accountId); return {destroyed : args.destroy, notDestroyed : {}}; },
			},
		},
		{
			Email : {
				set : (args : any) => { calls.emailSetUpdate.push(args.accountId); return {updated : {'draft-id' : {}}, notUpdated : {}}; },
			},
		},
	];
	let call = 0;
	const client = {
		requestMany : async(buildFn : (t : any) => any) =>
		{
			const t = steps[call];
			call++;
			return [buildFn(t)];
		},
	};
	return {client, calls};
}

function primeToken(jmap : MailJmap, profileID : string, client : any) : void
{
	(jmap as any).tokens[profileID] = {
		sessionUrl : "https://example.com", accountId : "primary-acc", access_token : "tok",
		expires_at : Date.now() + 100000, isLocal : false, customLabels : {},
	};
	(jmap as any).clients[profileID] = client;
}

describe("MailJmap.sendNewEmail() sends as a pinned shared mailbox's own identity", () =>
{
	it("targets the FOREIGN accountId for every Drafts/Identity/Email/EmailSubmission call, not the primary account", async() =>
	{
		const identity = {
			id : sharedIdentityId('shared-acc', 'native-1'), email : 'info@example.invalid',
			name : 'Info Team', sharedAccountId : 'shared-acc',
		};
		const jmap = new MailJmap(createFakeApp());
		(jmap as any).getIdentities = async() => [identity];
		(jmap as any).rememberLastUsedIdentity = () => {};
		const mailboxes = [
			{id : 'foreign-drafts-id', role : 'drafts', name : 'Drafts'},
			{id : 'foreign-sent-id', role : 'sent', name : 'Sent'},
		];
		const {client, calls} = createFakeClient(identity.email, mailboxes);
		primeToken(jmap, "89:" + identity.id, client);

		const result = await jmap.sendNewEmail("89:" + identity.id, EMAIL);

		assert.deepEqual(calls.mailboxQuery, ['shared-acc'], "Drafts/Sent lookup must run against the foreign account");
		assert.deepEqual(calls.identityGet, ['shared-acc'], "the submissionIdentityId match must be against the foreign account's OWN native identities");
		assert.deepEqual(calls.emailSetCreate, ['shared-acc'], "the draft Email/set create must target the foreign account");
		assert.deepEqual(calls.submissionSet, ['shared-acc'], "EmailSubmission/set must submit under the foreign account");
		assert.deepEqual(calls.submissionDestroy, ['shared-acc'], "the self-cleanup destroy must also target the foreign account");
		assert.deepEqual(calls.emailSetUpdate, ['shared-acc'], "filing the sent copy must patch the Email under the foreign account");
		assert.equal(result.mailboxId, 'foreign-sent-id');
	});

	it("still targets the primary account as before when the chosen identity is an ordinary (non-pinned) one", async() =>
	{
		const identity = {id : '15', email : 'me@example.invalid', name : 'Me'};
		const jmap = new MailJmap(createFakeApp());
		(jmap as any).getIdentities = async() => [identity];
		(jmap as any).rememberLastUsedIdentity = () => {};
		const mailboxes = [
			{id : 'drafts-id', role : 'drafts', name : 'Drafts'},
			{id : 'sent-id', role : 'sent', name : 'Sent'},
		];
		const {client, calls} = createFakeClient(identity.email, mailboxes);
		primeToken(jmap, "89:15", client);

		await jmap.sendNewEmail("89:15", EMAIL);

		assert.deepEqual(calls.mailboxQuery, ['primary-acc']);
		assert.deepEqual(calls.emailSetCreate, ['primary-acc']);
		assert.deepEqual(calls.submissionSet, ['primary-acc']);
	});

	it("blocks S/MIME when sending as a pinned shared mailbox - there's no admin-configurable certificate for a group mailbox to sign with", async() =>
	{
		const identity = {
			id : sharedIdentityId('shared-acc', 'native-1'), email : 'info@example.invalid',
			name : 'Info Team', sharedAccountId : 'shared-acc',
		};
		const jmap = new MailJmap(createFakeApp());
		(jmap as any).getIdentities = async() => [identity];
		(jmap as any).rememberLastUsedIdentity = () => {};
		const mailboxes = [
			{id : 'foreign-drafts-id', role : 'drafts', name : 'Drafts'},
			{id : 'foreign-sent-id', role : 'sent', name : 'Sent'},
		];
		const {client} = createFakeClient(identity.email, mailboxes);
		primeToken(jmap, "89:" + identity.id, client);

		let threw = false;
		try
		{
			await jmap.sendNewEmail("89:" + identity.id, EMAIL, 'TYPE_SIGN');
		}
		catch (e)
		{
			threw = true;
		}

		assert.isTrue(threw, "must refuse rather than silently sign with the viewer's own certificate while claiming a different From address");
	});
});
