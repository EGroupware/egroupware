import {assert} from "@open-wc/testing";
import {MailJmap} from "../jmap";
import type {MailApp} from "../app";

/**
 * Ticket #129011 (reply/forward-quote follow-up to MailJmap.fetchBody()'s own identical fix,
 * covered by MailJmapFetchBodyRecoversTnefHtml.test.ts): a message whose real HTML body only
 * exists inside a nested winmail.dat (TNEF) attachment's own RTF must also recover that HTML when
 * quoted into a reply/forward, not just when viewed - fetchForReply() is a separate code path from
 * fetchBody(), reached by the compose window's own bootstrapReply()/bootstrapComposeAsNew(), never
 * routed through fetchBody() at all.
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

/** A message with a plain-text body and a nested winmail.dat attachment - same shape as MailJmapFetchBodyRecoversTnefHtml.test.ts's fixture. */
function nestedTnefEmail(overrides : Record<string, any> = {}) : any
{
	return {
		from : [], to : [], cc : [], bcc : [], replyTo : null,
		subject : "Original subject", sentAt : "2026-01-01T00:00:00Z",
		messageId : ["msg1@example.com"], references : [],
		textBody : [{partId : "p1", type : "text/plain"}],
		// Stalwart's own "no real HTML" echo-fallback - type is text/plain, NOT text/html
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

describe("MailJmap.fetchForReply() recovers a nested TNEF's real HTML body (ticket #129011)", () =>
{
	it("calls ajax_resolveWinmailBody with the TNEF attachment's own blobId, and quotes its HTML instead of the plain-text fallback", async() =>
	{
		let capturedArgs : any[] | null = null;
		const jmap = new MailJmap(createFakeApp({
			request : async(_method : string, args : any[]) => { capturedArgs = args; return "<p>Recovered HTML</p>"; },
		}));
		primeWithEmail(jmap, "1", nestedTnefEmail());

		const context = await jmap.fetchForReply("1::1::INBOX::42");

		assert.isNotNull(capturedArgs, "must call ajax_resolveWinmailBody when there's a TNEF attachment and no genuine HTML part");
		assert.equal(capturedArgs![0], "1::1::INBOX::42");
		assert.equal(capturedArgs![1], "b2", "must pass the TNEF attachment's own blobId");
		assert.equal(context!.mimeType, "html", "the recovered content is HTML, the compose editor must open in HTML mode");
		assert.include(context!.body, "Recovered HTML");
		assert.notInclude(context!.body, "poor plain-text fallback");
	});

	it("falls back to the plain-text quote when recovery returns null", async() =>
	{
		const jmap = new MailJmap(createFakeApp({request : async() => null}));
		primeWithEmail(jmap, "1", nestedTnefEmail());

		const context = await jmap.fetchForReply("1::1::INBOX::42");

		assert.equal(context!.mimeType, "plain");
		assert.include(context!.body, "poor plain-text fallback");
	});

	it("never calls ajax_resolveWinmailBody when a genuine separate HTML part already exists", async() =>
	{
		let called = false;
		const jmap = new MailJmap(createFakeApp({request : async() => { called = true; return "<p>should never be used</p>"; }}));
		primeWithEmail(jmap, "1", nestedTnefEmail({
			htmlBody : [{partId : "p2", type : "text/html"}],
			bodyValues : {p1 : {value : "plain"}, p2 : {value : "<p>real html body</p>"}},
		}));

		const context = await jmap.fetchForReply("1::1::INBOX::42");

		assert.isFalse(called, "a message with its own real HTML part has nothing to gain from the extra round trip");
		assert.include(context!.body, "real html body");
	});

	it("never calls ajax_resolveWinmailBody when there is no TNEF attachment at all", async() =>
	{
		let called = false;
		const jmap = new MailJmap(createFakeApp({request : async() => { called = true; return "<p>should never be used</p>"; }}));
		primeWithEmail(jmap, "1", nestedTnefEmail({attachments : []}));

		await jmap.fetchForReply("1::1::INBOX::42");

		assert.isFalse(called);
	});
});
