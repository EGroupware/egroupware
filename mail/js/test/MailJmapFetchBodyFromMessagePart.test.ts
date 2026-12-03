import {assert} from "@open-wc/testing";
import {MailJmap} from "../jmap";
import type {MailApp} from "../app";

/**
 * MailJmap.fetchBodyFromMessagePart() - ticket found live 2026-09-25 (ralf, a real forward-as-
 * attachment .eml that stopped rendering when its attached message finally had real content):
 *
 * 1. A local-shim account (token.isLocal) must skip the raw-dump-as-plain-text shortcut entirely
 *    and fall back to the classic renderer, which already recurses into a message/rfc822 part's
 *    own structure to find ITS text/html body (Api\Mail::getMessageBody()'s 'message'/'rfc822'
 *    case) - unlike a real JMAP-native (Stalwart) row, a local-shim row's classic fallback costs
 *    nothing extra (it's already a real IMAP UID), so there's no reason to ever raw-dump for one.
 * 2. A real JMAP-native account prefers RFC 8621 Email/parse (found live 2026-12-03, ralf, a real
 *    nordenham.de forward-as-attachment: the raw-dump below showed the embedded message's own
 *    RFC 5322 source as its "body", and the CONTAINING message's envelope instead of the embedded
 *    message's own) - a successful parse returns a structured `envelope` and a real rendered body/
 *    attachments, built the exact same way fetchBody() already does for a normal top-level message.
 * 3. Email/parse coming back empty (notParsable/notFound) or throwing (server doesn't support it)
 *    falls back to the original raw-dump-as-plain-text below, same as before this method existed.
 * 4. Even for a real JMAP-native account, a downloaded-but-empty part (found live: the local
 *    shim's own BODYSTRUCTURE->JMAP translation mis-reporting a message/rfc822 attachment as
 *    {type: 'application/octet-stream', size: 0}) must fall back rather than silently returning
 *    a "successful" empty body.
 */

const egw = {
	user : (_key : string) => 5,
	lang : (label : string) => String(label),
	link : (path : string, params? : any) => path + '?' + new URLSearchParams(params ?? {}).toString(),
	// wrapDocument()'s external-content CSP reads allowExternalIMGs/allowExternalDomains
	preference : (_name : string, _app? : string) => null,
};

function createFakeApp() : MailApp
{
	return {egw} as unknown as MailApp;
}

const ROW_ID = 'mail::5::42::b2xkZXJib3g=::12345';
const PART_ID = '2';

function createJmap(opts : {
	isLocal : boolean, attachments? : any[], downloadText? : string,
	parsedEmail? : any, parseThrows? : boolean, parseNotParsable? : boolean,
}) : MailJmap
{
	const app = createFakeApp();
	const jmap = new MailJmap(app);
	(jmap as any).ensureToken = async() => ({accountId : 'account-id', isLocal : opts.isLocal});
	const client = {
		requestMany : async(buildFn : (t : any) => any) =>
		{
			const t = {
				Email : {
					get : (_args : any) => ({list : [{id : '12345', attachments : opts.attachments ?? []}]}),
					parse : (args : any) =>
					{
						if (opts.parseThrows) throw new Error('unknownMethod');
						const blobId = args.blobIds[0];
						return {
							accountId : args.accountId,
							parsed : opts.parsedEmail && !opts.parseNotParsable ? {[blobId] : opts.parsedEmail} : null,
							notParsable : opts.parseNotParsable ? [blobId] : null,
							notFound : null,
						};
					},
				},
			};
			return [buildFn(t)];
		},
		downloadBlob : async(_args : any) => ({text : async() => opts.downloadText ?? ''}),
	};
	(jmap as any).clients = {'42' : client};
	return jmap;
}

describe('MailJmap.fetchBodyFromMessagePart()', () =>
{
	it('skips the raw-dump shortcut entirely for a local-shim account, always falling back to classic', async() =>
	{
		const jmap = createJmap({isLocal : true, attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}]});
		let requestManyCalled = false;
		(jmap as any).clients['42'].requestMany = async() =>
		{
			requestManyCalled = true;
			return [{emails : {list : []}}];
		};

		const result = await (jmap as any).fetchBodyFromMessagePart(ROW_ID, PART_ID);

		assert.deepEqual(result, {special : true});
		assert.isFalse(requestManyCalled, "must never even look up the attachment for a local-shim account");
	});

	it('renders a non-empty part for a real JMAP-native account', async() =>
	{
		const jmap = createJmap({
			isLocal : false,
			attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}],
			downloadText : 'From: someone@example.com\nSubject: Test\n\nHello',
		});

		const result = await (jmap as any).fetchBodyFromMessagePart(ROW_ID, PART_ID);

		assert.isFalse(result.special);
		assert.include(result.html, 'Hello');
	});

	it('falls back when the downloaded part is empty (the JMAP-shim mis-reported size:0 case)', async() =>
	{
		const jmap = createJmap({
			isLocal : false,
			attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}],
			downloadText : '',
		});

		const result = await (jmap as any).fetchBodyFromMessagePart(ROW_ID, PART_ID);

		assert.deepEqual(result, {special : true});
	});

	it('falls back when the downloaded part is whitespace-only', async() =>
	{
		const jmap = createJmap({
			isLocal : false,
			attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}],
			downloadText : '   \n\t  ',
		});

		const result = await (jmap as any).fetchBodyFromMessagePart(ROW_ID, PART_ID);

		assert.deepEqual(result, {special : true});
	});

	it('falls back when no attachment matches the given partID', async() =>
	{
		const jmap = createJmap({isLocal : false, attachments : [{partId : '1', blobId : 'other', type : 'application/pdf'}]});

		const result = await (jmap as any).fetchBodyFromMessagePart(ROW_ID, PART_ID);

		assert.deepEqual(result, {special : true});
	});

	it('uses Email/parse to render the embedded message\'s own body/attachments and envelope', async() =>
	{
		const jmap = createJmap({
			isLocal : false,
			attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}],
			// never consulted once Email/parse succeeds - proven below via requestMany override
			downloadText : 'From: wrong@example.com\nSubject: wrong\n\nraw source, must not be shown',
			parsedEmail : {
				from : [{name : 'Clemens Voigt', email : 'clemens.voigt@nordenham.de'}],
				to : [{name : 'Andree Janssen', email : 'andree.janssen@nordenham.de'}],
				cc : null,
				bcc : null,
				subject : 'The embedded message\'s own subject',
				sentAt : '2026-12-03T08:14:18Z',
				textBody : [{partId : '1', type : 'text/plain'}],
				htmlBody : [{partId : '1', type : 'text/plain'}],
				bodyValues : {'1' : {value : 'Hello from the embedded message'}},
				attachments : [],
				bodyStructure : {partId : '1', type : 'text/plain', subParts : null},
			},
		});
		let downloadBlobCalled = false;
		(jmap as any).clients['42'].downloadBlob = async() =>
		{
			downloadBlobCalled = true;
			return {text : async() => ''};
		};

		const result : any = await (jmap as any).fetchBodyFromMessagePart(ROW_ID, PART_ID);

		assert.isFalse(result.special);
		assert.include(result.html, 'Hello from the embedded message');
		assert.notInclude(result.html, 'raw source, must not be shown');
		assert.isFalse(downloadBlobCalled, "a successful Email/parse must never fall through to the raw blob download");
		assert.deepEqual(result.envelope, {
			subject : 'The embedded message\'s own subject',
			from : 'Clemens Voigt <clemens.voigt@nordenham.de>',
			to : 'Andree Janssen <andree.janssen@nordenham.de>',
			cc : '',
			bcc : '',
			date : Math.floor(new Date('2026-12-03T08:14:18Z').getTime() / 1000),
		});
	});

	it('falls back to the raw dump when Email/parse returns notParsable for this blob', async() =>
	{
		const jmap = createJmap({
			isLocal : false,
			attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}],
			downloadText : 'From: someone@example.com\nSubject: Test\n\nHello',
			parseNotParsable : true,
		});

		const result : any = await (jmap as any).fetchBodyFromMessagePart(ROW_ID, PART_ID);

		assert.isFalse(result.special);
		assert.include(result.html, 'Hello');
		assert.isUndefined(result.envelope);
	});

	it('falls back to the raw dump when Email/parse throws (server does not support it)', async() =>
	{
		const jmap = createJmap({
			isLocal : false,
			attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}],
			downloadText : 'From: someone@example.com\nSubject: Test\n\nHello',
			parseThrows : true,
		});

		const result : any = await (jmap as any).fetchBodyFromMessagePart(ROW_ID, PART_ID);

		assert.isFalse(result.special);
		assert.include(result.html, 'Hello');
		assert.isUndefined(result.envelope);
	});

	it('falls back when there is no JMAP session for the account', async() =>
	{
		const jmap = createJmap({isLocal : false});
		(jmap as any).ensureToken = async() => null;

		const result = await (jmap as any).fetchBodyFromMessagePart(ROW_ID, PART_ID);

		assert.deepEqual(result, {special : true});
	});
});

/**
 * MailJmap.fetchAttachmentsMetadataForPart() - ticket found live 2026-12-03 (ralf, the same
 * nordenham.de forward-as-attachment, clicked again after fetchBodyFromMessagePart()'s own fix
 * above): the BODY now renders, but a red error-toast still appeared after a while - a SEPARATE
 * ajax_fetchAttachments() round trip (renderMessageInto(), mail/js/app.ts) for the embedded
 * message's own attachments list, which resolveAttachmentsJmap() never resolved itself for a
 * $partID (see its own docblock), falling through unconditionally to the classic
 * Api\Mail::getMessageAttachments($uid, $partID) path - a real IMAP sub-part structure fetch that
 * timed out entirely for this large nested message. This method parses the sub-part's own
 * attachments via the same RFC 8621 Email/parse fetchBodyFromMessagePart() already uses, so
 * renderMessageInto() can pass them through as ajax_fetchAttachments()'s own $_attachments
 * param instead, letting resolveAttachmentsJmap() skip the slow classic fallback entirely.
 */
describe('MailJmap.fetchAttachmentsMetadataForPart()', () =>
{
	it('returns null for a local-shim account - it already has a cheap classic path', async() =>
	{
		const jmap = createJmap({isLocal : true, attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}]});
		let requestManyCalled = false;
		(jmap as any).clients['42'].requestMany = async() =>
		{
			requestManyCalled = true;
			return [{emails : {list : []}}];
		};

		const result = await (jmap as any).fetchAttachmentsMetadataForPart(ROW_ID, PART_ID);

		assert.isNull(result);
		assert.isFalse(requestManyCalled);
	});

	it('resolves the embedded message\'s own attachments via Email/parse', async() =>
	{
		const jmap = createJmap({
			isLocal : false,
			attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}],
			parsedEmail : {
				attachments : [{
					partId : '2', blobId : 'blob:nested:2', type : 'image/png', name : 'photo.png',
					size : 1234, cid : null, disposition : 'attachment',
				}],
				bodyStructure : {partId : '1', type : 'multipart/mixed', subParts : null},
			},
		});

		const result = await (jmap as any).fetchAttachmentsMetadataForPart(ROW_ID, PART_ID);

		assert.deepEqual(result, [{
			partId : '2', blobId : 'blob:nested:2', type : 'image/png', name : 'photo.png',
			size : 1234, cid : null, disposition : 'attachment',
		}]);
	});

	it('returns null when no attachment matches the given partID', async() =>
	{
		const jmap = createJmap({isLocal : false, attachments : [{partId : '1', blobId : 'other', type : 'application/pdf'}]});

		const result = await (jmap as any).fetchAttachmentsMetadataForPart(ROW_ID, PART_ID);

		assert.isNull(result);
	});

	it('returns null when Email/parse returns notParsable for this blob', async() =>
	{
		const jmap = createJmap({
			isLocal : false,
			attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}],
			parseNotParsable : true,
		});

		const result = await (jmap as any).fetchAttachmentsMetadataForPart(ROW_ID, PART_ID);

		assert.isNull(result);
	});

	it('returns null when Email/parse throws (server does not support it)', async() =>
	{
		const jmap = createJmap({
			isLocal : false,
			attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}],
			parseThrows : true,
		});

		const result = await (jmap as any).fetchAttachmentsMetadataForPart(ROW_ID, PART_ID);

		assert.isNull(result);
	});
});
