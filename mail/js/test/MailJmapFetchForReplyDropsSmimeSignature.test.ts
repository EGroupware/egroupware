import {assert} from "@open-wc/testing";
import {MailJmap} from "../jmap";
import type {MailApp} from "../app";

/**
 * Ticket #129111, case 2 (Birgit): inline-forwarding an S/MIME-signed message carried its detached
 * signature (application/pkcs7-signature, typically named smime.p7s) along as a plain attachment -
 * worthless once the original signed bytes are gone, and worse, it made the NEW message itself
 * unreadable afterward (case 3, isSpecialCase() - see MailJmapNestedSmimeSignatureNotSpecialCase.
 * test.ts). MailJmap.fetchForReply()'s attachment mapper (used for both reply AND forward,
 * carryForwardAttachments()'s own source) now drops it, same as it already drops a nameless
 * boundary-artifact part (MailJmapFetchForReplyNamelessArtifacts.test.ts, same harness reused here).
 */

const egw = {
	user : (_key : string) => 1,
	lang : (label : string) => label,
	preference : (_key : string, _app? : string) => null,
	config : (_name : string, _app? : string) => null,
	request : async() => ({}),
	message : (_msg : string, _type? : string) => {},
};

function createFakeApp() : MailApp
{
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

function fixtureEmail(overrides : Record<string, any> = {}) : any
{
	return {
		from : [], to : [], cc : [], bcc : [], replyTo : null,
		subject : "Original subject", sentAt : "2026-01-01T00:00:00Z",
		messageId : ["msg1@example.com"], references : [],
		textBody : [{partId : "p1", type : "text/plain"}],
		bodyValues : {p1 : {value : "the original body"}},
		attachments : [],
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

describe("MailJmap.fetchForReply() - drops a carried-along S/MIME detached signature (ticket #129111)", () =>
{
	it("drops a smime.p7s (application/pkcs7-signature) attachment alongside a real one", async() =>
	{
		const jmap = new MailJmap(createFakeApp());
		primeWithEmail(jmap, "1", fixtureEmail({
			attachments : [
				{blobId : "b1", partId : "2", name : "report.pdf", type : "application/pdf", size : 12345},
				{blobId : "b2", partId : "3", name : "smime.p7s", type : "application/pkcs7-signature", size : 2048},
			],
		}));

		const context = await jmap.fetchForReply("1::1::INBOX::42");

		assert.deepEqual(context.attachments.map((a) => a.name), ["report.pdf"],
			"the detached signature must not be carried forward into a reply/forward's attachment list");
	});

	it("drops the x-pkcs7-signature spelling too", async() =>
	{
		const jmap = new MailJmap(createFakeApp());
		primeWithEmail(jmap, "1", fixtureEmail({
			attachments : [
				{blobId : "b1", partId : "2", name : "smime.p7s", type : "application/x-pkcs7-signature", size : 2048},
			],
		}));

		const context = await jmap.fetchForReply("1::1::INBOX::42");

		assert.lengthOf(context.attachments, 0);
	});

	it("leaves an ordinary attachment named smime.p7s but of a DIFFERENT content-type untouched", async() =>
	{
		const jmap = new MailJmap(createFakeApp());
		primeWithEmail(jmap, "1", fixtureEmail({
			attachments : [
				{blobId : "b1", partId : "2", name : "smime.p7s", type : "application/octet-stream", size : 2048},
			],
		}));

		const context = await jmap.fetchForReply("1::1::INBOX::42");

		assert.lengthOf(context.attachments, 1,
			"the exclusion is keyed off the real pkcs7-signature content-type, not the filename");
	});
});
