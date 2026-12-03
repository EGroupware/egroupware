import {assert} from "@open-wc/testing";
import {MailJmap, JmapUserError} from "../jmap";
import type {MailApp} from "../app";

/**
 * MailJmap.fetchRawSource()/fetchRawHeader()'s own partID case - ticket #125561 follow-up
 * (2026-12-03, ralf, the same nordenham.de forward-as-attachment whose own body/attachments
 * fetchBodyFromMessagePart()/fetchAttachmentsMetadataForPart() already fixed): the "view source"/
 * "view header" toolbar buttons inside the "view attached message" popup (mail/js/app.ts's
 * mailSource()/header()) used to unconditionally force the classic Api\Mail::getMessageRawBody()/
 * getMessageRawHeader() path whenever a partID was present - a real IMAP structure fetch that
 * timed out for this large nested message, the exact same way the classic attachments-list path
 * did. fetchRawSource()/fetchRawHeader() now resolve the sub-part's own blobId (via the same
 * resolvePartAttachment() helper fetchAttachmentsMetadataForPart() uses) and download THAT
 * directly - no classic IMAP fetch needed. mailSource()/header() still fall back to their own
 * classic popup on any throw here, so a local-shim account or a resolution failure never regresses.
 */

const egw = {
	user : (_key : string) => 5,
	lang : (label : string) => String(label),
};

function createFakeApp() : MailApp
{
	return {egw} as unknown as MailApp;
}

const ROW_ID = 'mail::5::42::b2xkZXJib3g=::12345';
const PART_ID = '2';

function createJmap(opts : {isLocal : boolean, attachments? : any[], sourceText? : string}) : MailJmap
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
				},
			};
			return [buildFn(t)];
		},
		downloadBlob : async(_args : any) => new Response(opts.sourceText ?? '', {headers : {'Content-Type' : 'message/rfc822'}}),
	};
	(jmap as any).clients = {'42' : client};
	return jmap;
}

describe('MailJmap.fetchRawSource() - partID (message/rfc822 sub-part) case', () =>
{
	it('downloads the sub-part\'s own blobId directly, not the containing message\'s', async() =>
	{
		const jmap = createJmap({
			isLocal : false,
			attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}],
			sourceText : 'From: clemens.voigt@nordenham.de\r\nSubject: Test\r\n\r\nHello',
		});
		let downloadedBlobId : string;
		(jmap as any).clients['42'].downloadBlob = async(args : any) =>
		{
			downloadedBlobId = args.blobId;
			return new Response('From: clemens.voigt@nordenham.de\r\nSubject: Test\r\n\r\nHello',
				{headers : {'Content-Type' : 'message/rfc822'}});
		};

		const text = await jmap.fetchRawSource(ROW_ID, PART_ID);

		assert.equal(downloadedBlobId, 'b:12345:2');
		assert.include(text, 'clemens.voigt@nordenham.de');
	});

	it('throws when no attachment matches the given partID - caller falls back to the classic popup', async() =>
	{
		const jmap = createJmap({isLocal : false, attachments : [{partId : '1', blobId : 'other', type : 'application/pdf'}]});

		let thrown : any;
		try { await jmap.fetchRawSource(ROW_ID, PART_ID); } catch (e) { thrown = e; }

		assert.instanceOf(thrown, JmapUserError);
	});

	it('throws for a local-shim account - it already has a cheap classic path and does not need this', async() =>
	{
		const jmap = createJmap({isLocal : true, attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}]});
		let requestManyCalled = false;
		(jmap as any).clients['42'].requestMany = async() =>
		{
			requestManyCalled = true;
			return [{emails : {list : []}}];
		};

		let thrown : any;
		try { await jmap.fetchRawSource(ROW_ID, PART_ID); } catch (e) { thrown = e; }

		assert.instanceOf(thrown, JmapUserError);
		assert.isFalse(requestManyCalled, "must never even look up the attachment for a local-shim account");
	});

	it('still fetches the containing message\'s own source when no partID is given (regression check)', async() =>
	{
		const jmap = createJmap({isLocal : false, sourceText : 'whole message source'});
		(jmap as any).resolveMessageBlobId = async() => ({profileID : '42', blobId : 'whole-blob', accountId : 'account-id'});

		const text = await jmap.fetchRawSource(ROW_ID);

		assert.equal(text, 'whole message source');
	});
});

describe('MailJmap.fetchRawHeader() - partID (message/rfc822 sub-part) case', () =>
{
	it('slices the sub-part\'s own source at the first blank line', async() =>
	{
		const jmap = createJmap({
			isLocal : false,
			attachments : [{partId : PART_ID, blobId : 'b:12345:2', type : 'message/rfc822'}],
		});
		(jmap as any).clients['42'].downloadBlob = async() => new Response(
			'From: clemens.voigt@nordenham.de\r\nSubject: Test\r\n\r\nHello body',
			{headers : {'Content-Type' : 'message/rfc822'}});

		const header = await jmap.fetchRawHeader(ROW_ID, PART_ID);

		assert.equal(header, 'From: clemens.voigt@nordenham.de\r\nSubject: Test');
	});
});
