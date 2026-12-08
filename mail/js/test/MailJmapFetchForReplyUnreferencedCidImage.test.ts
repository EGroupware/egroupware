import {assert} from "@open-wc/testing";
import {MailJmap} from "../jmap";
import type {MailApp} from "../app";

/**
 * A camera/alarm system sends a text/plain body plus a JPEG with a Content-ID and no
 * Content-Disposition. Nothing references cid:000, so forwarding has to carry the image as an
 * attachment. Stalwart returns this message with `attachments: []` (the JPEG is only in
 * bodyStructure, and in htmlBody/textBody of the flat multipart/mixed), so the forward list must
 * come from the same bodyStructure walk as the message view, not from Email.attachments.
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
		downloadBlob : async() => new Response(new Blob()),
		requestMany : async(buildFn : (t : any) => any) =>
		{
			const t = {Email : {get : (_args : any) => ({list : [email]})}};
			return [buildFn(t)];
		},
	});
}

const cameraImage = {
	partId : "2", blobId : "b2", type : "image/jpeg", name : "camera1796396176_561979.jpg",
	cid : "000", disposition : null, size : 17700,
};

describe("MailJmap.fetchForReply() - cid parts the HTML body does not reference", () =>
{
	it("carries the cid image of a text-only message along, also when Stalwart left it out of attachments", async() =>
	{
		const jmap = new MailJmap(createFakeApp());
		const textPart = {partId : "1", type : "text/plain"};
		primeWithEmail(jmap, "1", fixtureEmail({
			// Stalwart's own shape for this message
			attachments : [],
			textBody : [textPart, cameraImage],
			htmlBody : [textPart, cameraImage],
			bodyValues : {"1" : {value : "Serverroom-Test has detected a motion"}},
			bodyStructure : {type : "multipart/mixed", subParts : [textPart, cameraImage]},
		}));

		const context = await jmap.fetchForReply("1::1::INBOX::42");

		assert.deepEqual(context.attachments.map((a) => [a.name, a.blobId]), [["camera1796396176_561979.jpg", "b2"]]);
	});

	it("does not carry a cid image the HTML body shows inline", async() =>
	{
		const jmap = new MailJmap(createFakeApp());
		const logo = {partId : "3", blobId : "b3", type : "image/png", name : "logo.png", cid : "<logo@example.org>", disposition : "inline", size : 2000};
		const htmlPart = {partId : "2", type : "text/html"};
		primeWithEmail(jmap, "1", fixtureEmail({
			attachments : [logo],
			htmlBody : [htmlPart],
			bodyValues : {p1 : {value : "Hi"}, "2" : {value : '<p>Hi</p><img src="cid:logo@example.org">'}},
			bodyStructure : {type : "multipart/related", subParts : [htmlPart, logo]},
		}));

		const context = await jmap.fetchForReply("1::1::INBOX::42");

		assert.deepEqual(context.attachments, []);
	});
});
