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
			bodyStructure: {
				type: 'multipart/mixed',
				subParts: [
					{partId: '1', type: 'text/plain', name: null, cid: null, disposition: null, size: 0},
					{
						partId: '2', type: 'image/png', name: 'image001.png', cid: '<logo@example.org>',
						disposition: 'inline', size: 2000,
					},
				],
			},
		};

		assert.deepEqual(resolveAttachments(email), []);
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
