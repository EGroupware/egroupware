import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import {MailJmap} from "../jmap";
import type {MailApp} from "../app";

/**
 * Coverage for the "Other users" namespace-root synthesis added for ticket #126691 follow-up (see
 * doc/ai/projects/mail-jmap-shared-mailboxes.md): a real-JMAP (Stalwart) account has no NAMESPACE-
 * equivalent concept at all, so unlike the local shim (real IMAP underneath) the "user" namespace
 * root has to be synthesized client-side from the JMAP Session's own `accounts` map whenever any
 * non-personal (shared) account is present there.
 *
 * Tests the two private helpers directly (injectSharedAccountsRoot()/getSharedAccountPlaceholders())
 * rather than the full getMailboxChildren()/getRootFolders() call chain, matching this project's own
 * (jmap as any).<private member> convention for unit-testing MailJmap internals (see
 * MailJmapMailboxCrud.test.ts's primeToken()) - those two callers only ever glue this logic into the
 * right spot in an already-fetched list, which is a thin, low-risk wiring concern.
 */

const egw = {
	user : (_key : string) => 1,
	lang : (label : string) => String(label),
	preference : (_key : string, _app? : string) => null,
	request : async() => ({}),
	link : (_path : string) => "https://example.com",
};

function createFakeApp() : MailApp
{
	return {egw} as unknown as MailApp;
}

function jmapWithSession(session : any, pinned? : string[]) : MailJmap
{
	const pinnedEgw = pinned ? {
		...egw,
		preference : (key : string, app? : string) => key === 'pinnedSharedMailboxes' && app === 'mail' ? pinned : null,
	} : egw;
	const jmap = new MailJmap({egw : pinnedEgw} as unknown as MailApp);
	(jmap as any).clients["89"] = {session};
	return jmap;
}

describe("MailJmap.injectSharedAccountsRoot()", () =>
{
	it("appends a synthetic 'user' root when the session has a shared account", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
			},
		});
		const top : any[] = [{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null}];

		await (jmap as any).injectSharedAccountsRoot("89", {isLocal : false}, top);

		assert.lengthOf(top, 2);
		const root = top.find((m) => m.name === "user");
		assert.exists(root, "expected a synthetic 'user' namespace-root entry");
		assert.isTrue(root.hasChildren, "an empty root would be a dead end (ralf's own prior requirement)");
		assert.isNull(root.parentId);
		assert.isTrue(root.isSubscribed, "must survive a subscribedOnly filter pass");
	});

	it("replaces an EMPTY real mailbox named 'user' by the synthetic root", async() =>
	{
		// found live, 2026-10-30 (ralf's own egroupware.org account): the imported Dovecot "user"
		// placeholder, a childless, mail-less top-level mailbox, hid every shared account
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
			},
		});
		const top : any[] = [
			{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null},
			{id : "q", name : "user", role : null, parentId : null, hasChildren : false, totalEmails : 0},
			{id : "p", name : "user", role : null, parentId : null, hasChildren : false, totalEmails : 0, isSubscribed : false},
		];

		await (jmap as any).injectSharedAccountsRoot("89", {isLocal : false}, top);

		assert.deepEqual(top.map((m) => m.id), ["inbox-id", (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID]);
	});

	it("does not inject a duplicate when a real mailbox is already literally named 'user'", async() =>
	{
		// found live, 2026-10-29 (boulder.egroupware.org acc_id=89): a genuine pre-existing
		// top-level mailbox named "user" - isNamespaceRootName() already treats it as the
		// namespace root via its own heuristic, so a second, synthetic one must never be added
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
			},
		});
		const top : any[] = [
			{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null},
			{id : "q", name : "user", role : null, parentId : null, hasChildren : false, totalEmails : 3},
		];

		await (jmap as any).injectSharedAccountsRoot("89", {isLocal : false}, top);

		assert.lengthOf(top, 2, "no second 'user' entry (this one holds mail, so it is kept)");
	});

	it("does not inject a 'user' root when the only shared accounts are 'noreply-' ACL-only groups", async() =>
	{
		// ralf, 2026-10-29: "noreply-" groups have no real mailbox a user would ever want to browse
		// into - they exist purely to set ACL via. An account shared with nothing else must behave
		// exactly like having nothing shared at all - no empty/dead root.
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "noreply-admins@example.invalid", isPersonal : false},
				v : {name : "noreply-family@example.invalid", isPersonal : false},
			},
		});
		const top : any[] = [{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null}];

		await (jmap as any).injectSharedAccountsRoot("89", {isLocal : false}, top);

		assert.lengthOf(top, 1, "no 'user' root when only noreply- groups are shared");
	});

	it("does nothing when every account is personal (the common case)", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {ca : {name : "ralf@example.invalid", isPersonal : true}},
		});
		const top : any[] = [{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null}];

		await (jmap as any).injectSharedAccountsRoot("89", {isLocal : false}, top);

		assert.lengthOf(top, 1, "no empty/dead 'user' node when nothing is actually shared");
	});

	it("is a no-op for a local/shim account, even without reading the session at all", async() =>
	{
		const jmap = new MailJmap(createFakeApp());
		// no `.clients["89"]` registered at all - a real attempt to read `.session` would throw
		const top : any[] = [{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null}];

		await (jmap as any).injectSharedAccountsRoot("89", {isLocal : true}, top);

		assert.lengthOf(top, 1, "JmapShim accounts already get a real namespace root server-side");
	});

	it("degrades silently (no throw) if reading the session fails", async() =>
	{
		const jmap = new MailJmap(createFakeApp());
		(jmap as any).clients["89"] = {
			get session() { return Promise.reject(new Error("boom")); },
		};
		const top : any[] = [{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null}];

		await (jmap as any).injectSharedAccountsRoot("89", {isLocal : false}, top);

		assert.lengthOf(top, 1);
	});

	// doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 1: a shared account pinned as its
	// own top-level root must disappear from the nested "user" branch - including the "user" root
	// itself, once nothing non-pinned is left under it (same "no empty/dead root" rule as having
	// nothing shared at all).
	it("still shows 'user' with only the non-pinned entries, when some but not all shares are pinned", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
				l : {name : "birgit@example.invalid", isPersonal : false},
			},
		}, ["89::user/info"]);
		const top : any[] = [{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null}];

		await (jmap as any).injectSharedAccountsRoot("89", {isLocal : false}, top);

		assert.lengthOf(top, 2, "birgit is still shared and not pinned, so 'user' must still appear");
	});

	it("hides 'user' entirely once every current share is pinned", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
			},
		}, ["89::user/info"]);
		const top : any[] = [{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null}];

		await (jmap as any).injectSharedAccountsRoot("89", {isLocal : false}, top);

		assert.lengthOf(top, 1, "info is the only share and it's pinned - no empty/dead 'user' node");
	});

	it("hides 'user' entirely when the preference is 'all', without needing each share listed", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
				l : {name : "birgit@example.invalid", isPersonal : false},
			},
		}, ["all"]);
		const top : any[] = [{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null}];

		await (jmap as any).injectSharedAccountsRoot("89", {isLocal : false}, top);

		assert.lengthOf(top, 1, "'all' pins every current share, regardless of its own name");
	});
});

describe("MailJmap.getSharedAccountPlaceholders()", () =>
{
	it("returns one selectable, expandable-into-real-folders placeholder per shared account", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
				l : {name : "birgit@example.invalid", isPersonal : false},
			},
		});

		const placeholders = await (jmap as any).getSharedAccountPlaceholders("89");

		assert.lengthOf(placeholders, 2, "the personal account must never appear as a shared placeholder");
		const names = placeholders.map((p : any) => p.name).sort();
		assert.deepEqual(names, ["birgit", "info"], "domain (incl. '@') stripped - ralf, 2026-10-29");
		for (const p of placeholders)
		{
			assert.isTrue(p.hasChildren, "expanding it must list the account's real folders");
			assert.isNotTrue(p.noSelect, "selectable - clicking it lands on that account's own INBOX");
			assert.equal(p.parentId, (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID);
			assert.isTrue(p.id.startsWith((MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u") ||
				p.id.startsWith((MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "l"),
				"id must encode the shared accountId for getSharedAccountMailboxChildren() to recover");
		}
	});

	it("suppresses 'noreply-' ACL-only groups entirely", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
				v : {name : "noreply-admins@example.invalid", isPersonal : false},
				w : {name : "NOREPLY-family@example.invalid", isPersonal : false},
			},
		});

		const placeholders = await (jmap as any).getSharedAccountPlaceholders("89");

		assert.deepEqual(placeholders.map((p : any) => p.name), ["info"],
			"noreply- groups (case-insensitively) have no real mailbox worth browsing into");
	});

	it("keeps the full address for BOTH sides of a local-part collision across domains", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
				v : {name : "info@other.invalid", isPersonal : false},
			},
		});

		const placeholders = await (jmap as any).getSharedAccountPlaceholders("89");

		const names = placeholders.map((p : any) => p.name).sort();
		assert.deepEqual(names, ["info@example.invalid", "info@other.invalid"],
			"stripping both to 'info' would collide and make the reverse lookup ambiguous");
	});

	it("excludes a pinned entry - it's promoted to its own top-level root instead (see getPinnedSharedAccountMailboxes())", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
				l : {name : "birgit@example.invalid", isPersonal : false},
			},
		}, ["89::user/info"]);

		const placeholders = await (jmap as any).getSharedAccountPlaceholders("89");

		assert.deepEqual(placeholders.map((p : any) => p.name), ["birgit"]);
	});
});

describe("MailJmap.getPinnedSharedAccountMailboxes()", () =>
{
	it("returns [] when nothing is pinned (the common case)", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
			},
		});
		(jmap as any).tokens["89"] = {
			sessionUrl : "https://example.com", accountId : "ca", access_token : "tok",
			expires_at : Date.now() + 100000, isLocal : false, customLabels : {},
		};

		const pinned = await jmap.getPinnedSharedAccountMailboxes("89");

		assert.deepEqual(pinned, []);
	});

	it("returns only the pinned subset - the exact complement of getSharedAccountPlaceholders()", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
				l : {name : "birgit@example.invalid", isPersonal : false},
			},
		}, ["89::user/info"]);
		(jmap as any).tokens["89"] = {
			sessionUrl : "https://example.com", accountId : "ca", access_token : "tok",
			expires_at : Date.now() + 100000, isLocal : false, customLabels : {},
		};

		const pinned = await jmap.getPinnedSharedAccountMailboxes("89");

		assert.deepEqual(pinned.map((p : any) => p.name), ["info"]);
		assert.isTrue(pinned[0].id.startsWith((MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u"),
			"same id-encoding scheme as getSharedAccountPlaceholders(), so the lazy expand/row-reading machinery needs no changes");
	});

	it("'all' pins every current share, without needing each one listed", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
				l : {name : "birgit@example.invalid", isPersonal : false},
			},
		}, ["all"]);
		(jmap as any).tokens["89"] = {
			sessionUrl : "https://example.com", accountId : "ca", access_token : "tok",
			expires_at : Date.now() + 100000, isLocal : false, customLabels : {},
		};

		const pinned = await jmap.getPinnedSharedAccountMailboxes("89");

		assert.deepEqual(pinned.map((p : any) => p.name).sort(), ["birgit", "info"]);
	});

	it("returns [] for a local/shim account - no session.accounts/shared-mailbox concept there", async() =>
	{
		const jmap = new MailJmap(createFakeApp());
		(jmap as any).tokens["89"] = {
			sessionUrl : "https://example.com", accountId : "ca", access_token : "tok",
			expires_at : Date.now() + 100000, isLocal : true, customLabels : {},
		};

		const pinned = await jmap.getPinnedSharedAccountMailboxes("89");

		assert.deepEqual(pinned, []);
	});

	it("returns null when the account isn't reachable, same contract as getRootFolders()/getMailboxChildren()", async() =>
	{
		const jmap = new MailJmap(createFakeApp());
		// no token primed at all - ensureToken() resolves null

		const pinned = await jmap.getPinnedSharedAccountMailboxes("89");

		assert.isNull(pinned);
	});
});

/** Fake client whose requestMany() resolves Identity.get({accountId}) straight from this map - same "fake directly returns the already-resolved shape" convention getPinnedSharedAccountMailboxes()'s own sibling tests use for Mailbox.get(). */
function identityClient(identitiesByAccount : Record<string, any[]>) : any
{
	return {
		requestMany : async(buildFn : (t : any) => any) =>
		{
			const t = {Identity : {get : (args : any) => ({list : identitiesByAccount[args.accountId] ?? []})}};
			return [buildFn(t)];
		},
	};
}

describe("MailJmap.getPinnedSharedMailboxIdentities()", () =>
{
	it("returns [] when nothing is pinned (the common case)", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
			},
		});
		(jmap as any).tokens["89"] = {
			sessionUrl : "https://example.com", accountId : "ca", access_token : "tok",
			expires_at : Date.now() + 100000, isLocal : false, customLabels : {},
		};
		(jmap as any).clients["89"] = {...(jmap as any).clients["89"], ...identityClient({})};

		const identities = await (jmap as any).getPinnedSharedMailboxIdentities("89");

		assert.deepEqual(identities, []);
	});

	it("returns [] for a local/shim account - no session.accounts/shared-mailbox concept there", async() =>
	{
		const jmap = new MailJmap(createFakeApp());
		(jmap as any).tokens["89"] = {
			sessionUrl : "https://example.com", accountId : "ca", access_token : "tok",
			expires_at : Date.now() + 100000, isLocal : true, customLabels : {},
		};

		const identities = await (jmap as any).getPinnedSharedMailboxIdentities("89");

		assert.deepEqual(identities, []);
	});

	it("builds one synthetic identity per native Stalwart identity on each pinned account, id encoding the foreign accountId", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
			},
		}, ["89::user/info"]);
		(jmap as any).tokens["89"] = {
			sessionUrl : "https://example.com", accountId : "ca", access_token : "tok",
			expires_at : Date.now() + 100000, isLocal : false, customLabels : {},
		};
		(jmap as any).clients["89"] = {
			...(jmap as any).clients["89"],
			...identityClient({u : [{id : 'stalwart-opaque-1', name : 'Info Team', email : 'info@example.invalid'}]}),
		};

		const identities = await (jmap as any).getPinnedSharedMailboxIdentities("89");

		assert.equal(identities.length, 1);
		assert.equal(identities[0].email, 'info@example.invalid');
		assert.equal(identities[0].name, 'Info Team');
		assert.equal(identities[0].sharedAccountId, 'u');
		assert.equal(identities[0].id,
			(MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u" + (MailJmap as any).SHARED_ACCOUNT_SEP + "stalwart-opaque-1",
			"must embed the foreign accountId the same way every other shared-mailbox id does, so resolveComposeContext() can recover it from the id string alone");
		assert.isFalse(identities[0].isStandard);
		assert.isFalse(identities[0].isPersonal);
		assert.isFalse(identities[0].mayDelete);
	});

	it("builds one entry per native identity when a pinned account has more than one (e.g. its own aliases)", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
			},
		}, ["all"]);
		(jmap as any).tokens["89"] = {
			sessionUrl : "https://example.com", accountId : "ca", access_token : "tok",
			expires_at : Date.now() + 100000, isLocal : false, customLabels : {},
		};
		(jmap as any).clients["89"] = {
			...(jmap as any).clients["89"],
			...identityClient({
				u : [
					{id : 'native-1', name : 'Info', email : 'info@example.invalid'},
					{id : 'native-2', name : 'Info (alias)', email : 'info-alt@example.invalid'},
				],
			}),
		};

		const identities = await (jmap as any).getPinnedSharedMailboxIdentities("89");

		assert.deepEqual(identities.map((i : any) => i.email).sort(),
			['info-alt@example.invalid', 'info@example.invalid']);
	});

	it("degrades gracefully to [] (never throws) if fetching Stalwart's native identities fails - must not block the account's own real identities from loading", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
			},
		}, ["all"]);
		(jmap as any).tokens["89"] = {
			sessionUrl : "https://example.com", accountId : "ca", access_token : "tok",
			expires_at : Date.now() + 100000, isLocal : false, customLabels : {},
		};
		(jmap as any).clients["89"] = {
			...(jmap as any).clients["89"],
			requestMany : async() => { throw new Error('boom'); },
		};

		const identities = await (jmap as any).getPinnedSharedMailboxIdentities("89");

		assert.deepEqual(identities, []);
	});
});

describe("MailJmap.getIdentities() appends pinned shared-mailbox identities", () =>
{
	it("merges the account's own (shim-sourced) identities with getPinnedSharedMailboxIdentities()'s result", async() =>
	{
		const jmap = new MailJmap(createFakeApp());
		const ownIdentity = {id : '15', email : 'me@example.invalid', name : 'Me'};
		const pinnedIdentity = {id : 'synthetic-1', email : 'info@example.invalid', name : 'Info', sharedAccountId : 'u'};
		(jmap as any).getPinnedSharedMailboxIdentities = async() => [pinnedIdentity];
		const fetchStub = sinon.stub(globalThis, 'fetch').resolves({
			ok : true,
			json : async() => ({methodResponses : [['Identity/get', {list : [ownIdentity]}, 'c0']]}),
		} as any);

		const identities = await jmap.getIdentities("89");

		assert.deepEqual(identities, [ownIdentity, pinnedIdentity]);
		fetchStub.restore();
	});
});

describe("MailJmap.getSharedAccountMailboxChildren()", () =>
{
	// same jmap-jam invocation-proxy convention as MailJmap.test.ts's own createMailboxProxyStub():
	// requestMany()'s fake ignores buildFn's return value (only real jmap-jam cares about which
	// keys were assigned), but still actually CALLS buildFn so Mailbox.query()'s real args get
	// captured - the resolved data comes from this fake's own canned `resolvedList` instead.
	function jmapWithFakeClient(resolvedList : any[])
	{
		const invocation = () => ({$ref : (_path : string) => ({})});
		const captured : {mailboxQuery : any[]} = {mailboxQuery : []};
		const client = {
			requestMany : async(buildFn : (t : any) => any) =>
			{
				const t = {
					Mailbox : {
						query : (args : any) => { captured.mailboxQuery.push(args); return invocation(); },
						get : (_args : any) => invocation(),
					},
				};
				buildFn(t);
				return [{mailboxes : {list : resolvedList}}];
			},
		};
		const jmap = new MailJmap(createFakeApp());
		(jmap as any).clients["89"] = client;
		(jmap as any).tokens["89"] = {
			sessionUrl : "https://example.com", accountId : "ca", access_token : "tok",
			expires_at : Date.now() + 100000, isLocal : false, customLabels : {},
		};
		return {jmap, captured};
	}

	it("queries Mailbox/query against the SHARED accountId, not the primary one", async() =>
	{
		const {jmap, captured} = jmapWithFakeClient([
			{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null, isSubscribed : true, hasChildren : false},
			{id : "archive-id", name : "Archive", role : null, parentId : null, isSubscribed : false, hasChildren : false},
		]);
		const placeholderId = (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u" + (MailJmap as any).SHARED_ACCOUNT_SEP;

		const children = await (jmap as any).getSharedAccountMailboxChildren("89", placeholderId);

		assert.equal(captured.mailboxQuery[0].accountId, "u", "must use the shared accountId, not the primary account's own ('ca')");
		assert.isNull(captured.mailboxQuery[0].filter.parentId, "top level of the shared account's own hierarchy");
		assert.lengthOf(children, 1, "the Inbox entry is collapsed into the owner placeholder itself, see the describe() below");
		assert.equal(children[0].name, "Archive");
		assert.isNotTrue(children[0].noSelect, "selectable now that getRows() reads a shared account's own folder");
	});

	it("re-encodes each returned mailbox's own id so a deeper expand still carries the shared accountId", async() =>
	{
		const {jmap} = jmapWithFakeClient(
			[{id : "real-folder-id", name : "Archive", role : null, parentId : null, isSubscribed : true, hasChildren : false}]);
		const placeholderId = (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u" + (MailJmap as any).SHARED_ACCOUNT_SEP;

		const children = await (jmap as any).getSharedAccountMailboxChildren("89", placeholderId);

		assert.equal(children[0].id,
			(MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u" + (MailJmap as any).SHARED_ACCOUNT_SEP + "real-folder-id");
	});

	it("never filters by isSubscribed, unlike the primary account's own getMailboxChildren()", async() =>
	{
		// found live (2026-10-29, boulder.egroupware.org acc_id=1, "teachers@..." shared account):
		// every mailbox in a shared account is typically isSubscribed:false (the viewer never
		// subscribed to something they don't own) - a subscribedOnly fetch came back empty, and
		// Et2Tree's own self-correction then made a real, populated shared account look like an
		// empty dead end
		const {jmap, captured} = jmapWithFakeClient([
			{id : "archive-id", name : "Archive", role : null, parentId : null, isSubscribed : false, hasChildren : false},
		]);
		const placeholderId = (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u" + (MailJmap as any).SHARED_ACCOUNT_SEP;

		const children = await (jmap as any).getSharedAccountMailboxChildren("89", placeholderId);

		assert.notProperty(captured.mailboxQuery[0].filter, "isSubscribed");
		assert.lengthOf(children, 1, "an unsubscribed shared mailbox must still show up");
	});

	it("excludes the shared account's own Inbox from its top-level children - 'user/<name>' already IS that Inbox", async() =>
	{
		// ralf, 2026-11-10: Stalwart's own real IMAP "user/<name>" namespace has no separate
		// "Inbox" segment below the owner's name at all - matching that exactly, the owner
		// placeholder (getSharedAccountPlaceholders()) is already selectable straight into this
		// account's own INBOX, so listing the role:'inbox' mailbox AGAIN as a child here would be
		// a second, redundant path to the exact same folder that doesn't exist server-side
		const {jmap, captured} = jmapWithFakeClient([
			{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null, isSubscribed : true, hasChildren : false},
			{id : "archive-id", name : "Archive", role : null, parentId : null, isSubscribed : false, hasChildren : false},
		]);
		const placeholderId = (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u" + (MailJmap as any).SHARED_ACCOUNT_SEP;

		const children = await (jmap as any).getSharedAccountMailboxChildren("89", placeholderId);

		assert.isUndefined(children.find((m : any) => m.role === "inbox"), "no 'user/<name>/INBOX' duplicate");
		assert.deepEqual(children.map((m : any) => m.name), ["Archive"], "ordinary siblings of INBOX are unaffected");
		assert.notEqual(captured.mailboxQuery.length, 0);
	});

	it("still excludes Inbox at a genuinely top-level fetch even when it is the ONLY mailbox the account has", async() =>
	{
		const {jmap} = jmapWithFakeClient(
			[{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null, isSubscribed : true, hasChildren : false}]);
		const placeholderId = (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u" + (MailJmap as any).SHARED_ACCOUNT_SEP;

		const children = await (jmap as any).getSharedAccountMailboxChildren("89", placeholderId);

		assert.lengthOf(children, 0, "an account shared with us that has nothing but an Inbox has no CHILD nodes at all - " +
			"the owner placeholder itself is the Inbox; Et2Tree's own self-correcting hasChildren handles the now-stale 'expandable' hint");
	});

	it("does NOT exclude a genuine mailbox literally named 'Inbox' that is NOT the account's special-use role:'inbox' one level down", async() =>
	{
		// the exclusion is role-based, not name-based - it must never apply below the top level,
		// where 'Inbox' (if it occurred at all) would just be an ordinary folder with that name
		const {jmap, captured} = jmapWithFakeClient(
			[{id : "nested-id", name : "Inbox", role : null, parentId : "archive-id", isSubscribed : false, hasChildren : false}]);
		const encodedParentId = (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u" + (MailJmap as any).SHARED_ACCOUNT_SEP + "archive-id";

		const children = await (jmap as any).getSharedAccountMailboxChildren("89", encodedParentId);

		assert.equal(captured.mailboxQuery[0].filter.parentId, "archive-id", "a descent, not the top level");
		assert.lengthOf(children, 1, "only the top-level Inbox mailbox is special-cased, not every mailbox named 'Inbox'");
		assert.equal(children[0].name, "Inbox");
	});

	it("splices the Inbox's own real children in as top-level entries, when it genuinely has any", async() =>
	{
		// rare in this setup (ordinary folders are siblings of INBOX, not nested under it, per
		// the describe() above) but must not be silently hidden if it ever happens
		const responsesByParentId : Record<string, any[]> = {
			"null" : [{id : "inbox-id", name : "Inbox", role : "inbox", parentId : null, isSubscribed : true, hasChildren : true}],
			"inbox-id" : [{id : "under-inbox-id", name : "UnderInbox", role : null, parentId : "inbox-id", isSubscribed : false, hasChildren : false}],
		};
		const captured : {mailboxQuery : any[]} = {mailboxQuery : []};
		const client = {
			requestMany : async(buildFn : (t : any) => any) =>
			{
				let parentId : any;
				const t = {
					Mailbox : {
						query : (args : any) => { captured.mailboxQuery.push(args); parentId = args.filter.parentId; return {$ref : (_p : string) => ({})}; },
						get : (_args : any) => ({$ref : (_p : string) => ({})}),
					},
				};
				buildFn(t);
				return [{mailboxes : {list : responsesByParentId[String(parentId)] || []}}];
			},
		};
		const jmap = new MailJmap(createFakeApp());
		(jmap as any).clients["89"] = client;
		(jmap as any).tokens["89"] = {
			sessionUrl : "https://example.com", accountId : "ca", access_token : "tok",
			expires_at : Date.now() + 100000, isLocal : false, customLabels : {},
		};
		const placeholderId = (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u" + (MailJmap as any).SHARED_ACCOUNT_SEP;

		const children = await (jmap as any).getSharedAccountMailboxChildren("89", placeholderId);

		assert.lengthOf(children, 1, "the Inbox entry itself is dropped, its real child takes its place");
		assert.equal(children[0].name, "UnderInbox");
		assert.equal(children[0].id, (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u" + (MailJmap as any).SHARED_ACCOUNT_SEP + "under-inbox-id",
			"re-encoded the same as any other top-level entry - it now IS one");
	});

	it("descends a further level using the real parent id recovered from the encoded parentId", async() =>
	{
		const {jmap, captured} = jmapWithFakeClient([]);
		const encodedInboxId = (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID + "u" + (MailJmap as any).SHARED_ACCOUNT_SEP + "real-inbox-id";

		await (jmap as any).getSharedAccountMailboxChildren("89", encodedInboxId);

		assert.equal(captured.mailboxQuery[0].accountId, "u");
		assert.equal(captured.mailboxQuery[0].filter.parentId, "real-inbox-id");
	});
});

describe("MailJmap.getMailboxChildren() - shared-accounts root sentinel", () =>
{
	it("routes to getSharedAccountPlaceholders() instead of a real Mailbox/query when expanding the synthetic root", async() =>
	{
		const jmap = jmapWithSession({
			accounts : {
				ca : {name : "ralf@example.invalid", isPersonal : true},
				u : {name : "info@example.invalid", isPersonal : false},
			},
		});
		(jmap as any).tokens["89"] = {
			sessionUrl : "https://example.com", accountId : "ca", access_token : "tok",
			expires_at : Date.now() + 100000, isLocal : false, customLabels : {},
		};
		let realQueryMade = false;
		(jmap as any).clients["89"].requestMany = async() => { realQueryMade = true; return [{mailboxes : {list : []}}]; };

		const children = await jmap.getMailboxChildren("89", (MailJmap as any).SHARED_ACCOUNTS_ROOT_ID, false);

		assert.isFalse(realQueryMade, "must never make a real JMAP call for the synthetic sentinel parentId");
		assert.lengthOf(children, 1);
		assert.equal(children[0].name, "info");
	});
});
