import {assert} from "@open-wc/testing";
import {MailJmap} from "../jmap";
import type {MailApp} from "../app";

/**
 * Ticket #129011 (nested-TNEF follow-up to the whole-message-only fix in
 * RecoverTnefHtmlBodyTest.php/RtfHtmlExtractorTest.php): Outlook/M365 often puts a message's
 * ENTIRE real HTML body nowhere in the MIME structure at all - only inside a winmail.dat (TNEF)
 * attached ALONGSIDE an ordinary text/plain body (multipart/mixed[text/plain, application/ms-tnef])
 * - a shape ticket #128271 deliberately keeps OUT of isSpecialCase()'s own TNEF resolver (a nested
 * TNEF can just as easily be a genuinely separate forwarded attachment, unrelated to the body).
 * MailJmap.fetchBody()'s own NORMAL (non-special-case) path now additionally recovers this,
 * calling the new mail.EGroupware\Mail\Ui.ajax_resolveWinmailBody endpoint (AttachmentJmap::
 * resolveWinmailBodyJmap()) - but only when there is no genuine separate HTML part already, to
 * avoid the extra round trip for the (far more common) case where it has nothing to contribute.
 */

function createFakeApp(egwOverrides : Record<string, any> = {}) : MailApp
{
	const egw = {
		user : (_key : string) => 1,
		lang : (label : string) => label,
		preference : (_key : string, _app? : string) => null,
		config : (_name : string, _app? : string) => null,
		request : async() => ({}),
		message : (_msg : string, _type? : string) => {},
		link : (path : string) => path,
		...egwOverrides,
	};
	return {egw, getCustomLabels : () => ({})} as unknown as MailApp;
}

function primeToken(jmap : MailJmap, profileID : string, client : any) : void
{
	(jmap as any).tokens[profileID] = {
		sessionUrl : "https://example.com", accountId : "acc1", access_token : "tok",
		expires_at : Date.now() + 100000, isLocal : false, customLabels : {},
	};
	(jmap as any).clients[profileID] = client;
}

/** A message with a plain-text body and a nested winmail.dat attachment - NOT a special case. */
function nestedTnefEmail(overrides : Record<string, any> = {}) : any
{
	return {
		id : "email1",
		bodyStructure : {
			type : "multipart/mixed",
			subParts : [
				{type : "text/plain", partId : "p1", size : 20},
				{type : "application/ms-tnef", name : "winmail.dat", partId : "2", blobId : "b2", size : 5000},
			],
		},
		textBody : [{partId : "p1", type : "text/plain"}],
		// Stalwart's own "no real HTML" echo-fallback - type is text/plain, NOT text/html (see
		// MailJmap.fetchForReply()'s identical htmlParts.filter(p => p.type === 'text/html') check)
		htmlBody : [{partId : "p1", type : "text/plain"}],
		bodyValues : {p1 : {value : "poor plain-text fallback"}},
		attachments : [
			{partId : "2", blobId : "b2", type : "application/ms-tnef", name : "winmail.dat", size : 5000},
		],
		...overrides,
	};
}

function primeWithEmail(jmap : MailJmap, profileID : string, email : any) : void
{
	primeToken(jmap, profileID, {
		requestMany : async(buildFn : (t : any) => any) =>
		{
			const t = {Email : {get : (_args : any) => ({list : [email]})}};
			return [buildFn(t)];
		},
	});
}

describe("MailJmap.fetchBody() recovers a nested TNEF's real HTML body (ticket #129011)", () =>
{
	it("calls ajax_resolveWinmailBody with the TNEF attachment's own blobId, and uses its HTML as the body", async() =>
	{
		let capturedArgs : any[] | null = null;
		const jmap = new MailJmap(createFakeApp({
			request : async(_method : string, args : any[]) => { capturedArgs = args; return "<p>Recovered HTML</p>"; },
		}));
		primeWithEmail(jmap, "1", nestedTnefEmail());

		const result : any = await jmap.fetchBody("1::1::INBOX::email1");

		assert.isNotNull(capturedArgs, "must call ajax_resolveWinmailBody when there's a TNEF attachment and no genuine HTML part");
		assert.equal(capturedArgs![0], "1::1::INBOX::email1");
		assert.equal(capturedArgs![1], "b2", "must pass the TNEF attachment's own blobId");
		assert.include(result.html, "Recovered HTML");
		assert.notInclude(result.html, "poor plain-text fallback");
	});

	it("falls back to the plain-text body when recovery returns null (not RTF-encapsulated HTML, decode failure, ...)", async() =>
	{
		const jmap = new MailJmap(createFakeApp({request : async() => null}));
		primeWithEmail(jmap, "1", nestedTnefEmail());

		const result : any = await jmap.fetchBody("1::1::INBOX::email1");

		assert.include(result.html, "poor plain-text fallback");
	});

	it("never calls ajax_resolveWinmailBody when a genuine separate HTML part already exists", async() =>
	{
		let called = false;
		const jmap = new MailJmap(createFakeApp({request : async() => { called = true; return "<p>should never be used</p>"; }}));
		primeWithEmail(jmap, "1", nestedTnefEmail({
			htmlBody : [{partId : "p2", type : "text/html"}],
			bodyValues : {p1 : {value : "plain"}, p2 : {value : "<p>real html body</p>"}},
		}));

		const result : any = await jmap.fetchBody("1::1::INBOX::email1");

		assert.isFalse(called, "a message with its own real HTML part has nothing to gain from the extra round trip");
		assert.include(result.html, "real html body");
	});

	it("never calls ajax_resolveWinmailBody when there is no TNEF attachment at all", async() =>
	{
		let called = false;
		const jmap = new MailJmap(createFakeApp({request : async() => { called = true; return "<p>should never be used</p>"; }}));
		primeWithEmail(jmap, "1", nestedTnefEmail({
			bodyStructure : {type : "multipart/mixed", subParts : [{type : "text/plain", partId : "p1", size : 20}]},
			attachments : [],
		}));

		await jmap.fetchBody("1::1::INBOX::email1");

		assert.isFalse(called);
	});
});
