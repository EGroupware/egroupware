import {assert} from "@open-wc/testing";
import {MailJmap} from "../jmap";

/**
 * Ticket #128441 follow-up (2026-12-01): Stalwart's own Email.attachments (RFC 8621 S4.1.4) omits
 * an inline image part with no Content-ID ENTIRELY, not just hasAttachment (unlike the original
 * ticket's PDF case, where Stalwart's own attachments list already had the real part correctly -
 * see MailJmap.hasRealAttachment()'s own docblock). MailJmap.resolveAttachments() (private, called
 * via the same (MailJmap as any) cast MailJmapHasRealAttachment.test.ts's sibling files use for a
 * single pure static helper) derives the missing part directly from bodyStructure instead.
 *
 * Confirmed live (2026-12-01, bb-trunk/sysop): a synthetic multipart/mixed message - empty
 * text/plain, inline image/jpeg with a filename and no cid, trailing text/plain signature (exactly
 * Apple Mail's own shape, mirroring the original ticket's PDF repro one-for-one except for the MIME
 * type) - imported into a real Stalwart test account came back with bodyStructure.subParts
 * correctly listing the image, Email.attachments = [] and hasAttachment = false. Also discovered,
 * testing this exact fix against that same repro: Stalwart's OWN textBody/htmlBody for this shape
 * (no multipart/alternative wrapper) list ALL THREE sibling parts, the image included - so "is this
 * part in textBody/htmlBody" can't be used to tell real body text apart from a real attachment for
 * this message shape (see resolveAttachments()'s own docblock for why requiring a `name` is used
 * instead, unconditionally - no isRealAttachmentPart()-style size-16-bytes nameless fallback here).
 */
describe("MailJmap.resolveAttachments() (ticket #128441 follow-up, bodyStructure-derived)", () =>
{
	const resolveAttachments = (MailJmap as any).resolveAttachments.bind(MailJmap);

	it("recovers a named inline image with no cid that Stalwart's own attachments list omitted entirely", () =>
	{
		const email = {
			attachments: [],
			bodyStructure: {
				type: 'multipart/mixed',
				subParts: [
					{partId: '1', type: 'text/plain', name: null, cid: null, disposition: null, size: 0},
					{partId: '2', type: 'image/jpeg', name: 'IMG_1437.JPG', cid: null, disposition: 'inline', size: 1377031},
					{partId: '3', type: 'text/plain', name: null, cid: null, disposition: null, size: 25},
				],
			},
		};

		const result = resolveAttachments(email);

		assert.deepEqual(result.map((a: any) => a.partId), ['2']);
		assert.equal(result[0].name, 'IMG_1437.JPG');
	});

	it("never adds an ordinary body/signature text part, regardless of its size", () =>
	{
		// the trailing "Von meinem iPad gesendet" signature text easily exceeds
		// isRealAttachmentPart()'s own 16-byte nameless-artifact threshold - requiring a name is
		// what actually excludes it here, not size
		const email = {
			attachments: [],
			bodyStructure: {
				type: 'multipart/mixed',
				subParts: [
					{partId: '1', type: 'text/plain', name: null, cid: null, disposition: null, size: 0},
					{partId: '2', type: 'text/plain', name: null, cid: null, disposition: null, size: 500},
				],
			},
		};

		assert.deepEqual(resolveAttachments(email), []);
	});

	it("still excludes a genuine cid-referenced inline body image, even if it happens to have a name", () =>
	{
		const email = {
			attachments: [],
			htmlBody: [{partId: '1', type: 'text/html'}],
			bodyValues: {'1': {value: '<p>Hi</p><img src="cid:logo@example.org">'}},
			bodyStructure: {
				type: 'multipart/related',
				subParts: [
					{partId: '1', type: 'text/html', name: null, cid: null, disposition: null, size: 40},
					{
						partId: '2', type: 'image/png', name: 'image001.png', cid: '<logo@example.org>',
						disposition: 'inline', size: 2000,
					},
				],
			},
		};

		assert.deepEqual(resolveAttachments(email), []);
	});

	describe("cid parts the HTML body does not reference", () =>
	{
		// the camera/alarm-system shape: text/plain body, JPEG with a Content-ID and no
		// Content-Disposition, nothing that could ever reference cid:000
		const cameraImage = {
			partId: '2', blobId: 'b2', type: 'image/jpeg', name: 'camera1796396176_561979.jpg',
			cid: '000', disposition: null, size: 17700,
		};
		const cameraEmail = (extra : any = {}) => ({
			attachments: [cameraImage],
			textBody: [{partId: '1', type: 'text/plain'}],
			// Stalwart echoes the text/plain part into htmlBody for a text-only message
			htmlBody: [{partId: '1', type: 'text/plain'}],
			bodyValues: {'1': {value: 'Serverroom-Test has detected a motion'}},
			bodyStructure: {
				type: 'multipart/mixed',
				subParts: [{partId: '1', type: 'text/plain', name: null, cid: null, disposition: null, size: 37}, cameraImage],
			},
			...extra,
		});

		it("lists every cid image of a text-only message as a regular attachment", () =>
		{
			const result = resolveAttachments(cameraEmail());

			assert.deepEqual(result.map((a : any) => a.partId), ['2']);
			assert.equal(result[0].disposition, 'attachment');
			assert.isTrue(MailJmap.hasRealAttachment(result));
		});

		it("also recovers it from bodyStructure when the server's own attachments list omitted it", () =>
		{
			assert.deepEqual(resolveAttachments(cameraEmail({attachments: []})).map((a : any) => a.partId), ['2']);
		});

		it("never modifies the email's own attachment objects", () =>
		{
			const email = cameraEmail();
			resolveAttachments(email);

			assert.isNull(email.attachments[0].disposition);
		});

		it("lists a cid image an HTML body carries but never references, keeps the referenced one inline", () =>
		{
			const logo = {partId: '3', type: 'image/png', name: 'logo.png', cid: '<logo@example.org>', disposition: 'inline', size: 2000};
			const unused = {partId: '4', type: 'image/png', name: 'unused.png', cid: '<unused@example.org>', disposition: null, size: 3000};
			const email = {
				attachments: [logo, unused],
				htmlBody: [{partId: '2', type: 'text/html'}],
				bodyValues: {'2': {value: '<img src="CID:Logo@example.org" alt="">'}},
				bodyStructure: {type: 'multipart/related', subParts: [{partId: '2', type: 'text/html'}, logo, unused]},
			};

			assert.deepEqual(resolveAttachments(email).filter((a : any) => (MailJmap as any).isRealAttachmentPart(a))
				.map((a : any) => a.partId), ['4']);
		});

		it("counts url-encoded and CSS url(cid:...) references as referenced", () =>
		{
			const a = {partId: '3', type: 'image/png', name: 'a b.png', cid: '<a b@example.org>', disposition: null, size: 2000};
			const bg = {partId: '4', type: 'image/png', name: 'bg.png', cid: 'bg@example.org', disposition: null, size: 2000};
			const email = {
				attachments: [a, bg],
				htmlBody: [{partId: '2', type: 'text/html'}],
				bodyValues: {'2': {value: '<img src="cid:a%20b@example.org"><div style="background: url(cid:bg@example.org)"></div>'}},
				bodyStructure: {type: 'multipart/related', subParts: [{partId: '2', type: 'text/html'}, a, bg]},
			};

			assert.isFalse(MailJmap.hasRealAttachment(resolveAttachments(email)));
		});

		it("leaves cid parts unchanged when the HTML body content was not fetched", () =>
		{
			const logo = {partId: '3', type: 'image/png', name: 'logo.png', cid: '<logo@example.org>', disposition: 'inline', size: 2000};
			const email = {
				attachments: [logo],
				htmlBody: [{partId: '2', type: 'text/html'}],
				bodyStructure: {type: 'multipart/related', subParts: [{partId: '2', type: 'text/html'}, logo]},
			};

			assert.isFalse(MailJmap.hasRealAttachment(resolveAttachments(email)));
		});
	});

	it("includes a cid-carrying image explicitly marked disposition=attachment", () =>
	{
		const email = {
			attachments: [],
			bodyStructure: {
				type: 'multipart/mixed',
				subParts: [
					{
						partId: '2', type: 'image/png', name: 'logo.png', cid: '<logo@example.org>',
						disposition: 'attachment', size: 2000,
					},
				],
			},
		};

		assert.deepEqual(resolveAttachments(email).map((a: any) => a.partId), ['2']);
	});

	it("is a pure superset of Stalwart's own attachments - keeps an already-listed entry unchanged, no duplicate", () =>
	{
		const pdfPart = {partId: '2', type: 'application/pdf', name: 'Dienstreiseantrag.pdf', disposition: 'inline', size: 905};
		const email = {
			attachments: [pdfPart],
			bodyStructure: {
				type: 'multipart/mixed',
				subParts: [
					{partId: '1', type: 'text/plain', name: null, cid: null, disposition: null, size: 0},
					pdfPart,
				],
			},
		};

		const result = resolveAttachments(email);

		assert.equal(result.length, 1);
		assert.strictEqual(result[0], pdfPart);
	});

	it("walks nested multipart/alternative subParts to find an attachment several levels deep", () =>
	{
		const email = {
			attachments: [],
			bodyStructure: {
				type: 'multipart/mixed',
				subParts: [
					{
						type: 'multipart/alternative',
						subParts: [
							{partId: '1', type: 'text/plain', name: null, cid: null, disposition: null, size: 0},
							{partId: '2', type: 'text/html', name: null, cid: null, disposition: null, size: 0},
						],
					},
					{partId: '3', type: 'image/jpeg', name: 'IMG_1437.JPG', cid: null, disposition: 'inline', size: 1377031},
				],
			},
		};

		assert.deepEqual(resolveAttachments(email).map((a: any) => a.partId), ['3']);
	});

	it("handles a missing bodyStructure/attachments gracefully (empty result, no throw)", () =>
	{
		assert.deepEqual(resolveAttachments({}), []);
		assert.deepEqual(resolveAttachments(undefined), []);
	});
});
