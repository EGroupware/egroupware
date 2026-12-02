import {assert} from "@open-wc/testing";
import {MailJmap} from "../jmap";
import type {MailApp} from "../app";

/**
 * Ticket #129111, case 3 (Birgit): inline-forwarding an S/MIME-signed message carries its detached
 * signature along as a plain sibling attachment (case 2 - fixed separately, see
 * MailJmapFetchForReplyDropsSmimeSignature.test.ts, but a message forwarded BEFORE that fix, or
 * received as such from outside, still has this shape):
 *   multipart/mixed
 *   ├── multipart/related (text/plain, text/html, inline images)
 *   └── application/pkcs7-signature  attachment "smime.p7s"
 * isSpecialCase()'s unconditional recursive walk used to still match the nested pkcs7-signature,
 * routing the whole message to the server's special-case resolver - which only recognizes S/MIME
 * at the TOP level (JmapImap::specialCaseType() only ever inspects bodyStructure's own top-level
 * "type", exactly like it always did for TNEF, see MailJmapNestedTnefNotSpecialCase.test.ts) and
 * correctly returns null for this nested one, leaving "Could not load this message." instead of
 * the perfectly fine text/html body one level up. Same fix pattern as ticket #128271 (nested
 * winmail.dat), just for S/MIME: the match is now top-level-only too.
 */

function createJmap() : MailJmap
{
	const egw : any = {lang : (s : string) => s};
	const app = {egw} as unknown as MailApp;
	return new MailJmap(app);
}

describe("MailJmap.isSpecialCase() with an S/MIME detached signature (ticket #129111)", () =>
{
	it("is still a special case for a top-level multipart/signed[..., pkcs7-signature] message", () =>
	{
		const jmap = createJmap();
		const part = {
			type : 'multipart/signed',
			subParts : [
				{type : 'text/plain', size : 200},
				{type : 'application/pkcs7-signature', size : 1024},
			],
		};

		assert.isTrue((jmap as any).isSpecialCase(part));
	});

	it("is still a special case for a bare, top-level application/pkcs7-mime message", () =>
	{
		const jmap = createJmap();
		const part = {type : 'application/pkcs7-mime', size : 50000};

		assert.isTrue((jmap as any).isSpecialCase(part));
	});

	it("is NOT a special case for a pkcs7-signature carried along as a plain sibling attachment", () =>
	{
		const jmap = createJmap();
		const part = {
			type : 'multipart/mixed',
			subParts : [
				{
					type : 'multipart/related',
					subParts : [
						{type : 'text/plain', size : 200},
						{type : 'text/html', size : 400, disposition : 'inline'},
					],
				},
				{type : 'application/pkcs7-signature', name : 'smime.p7s', size : 1024, disposition : 'attachment'},
			],
		};

		assert.isFalse((jmap as any).isSpecialCase(part),
			"the fine text/html body one level up must NOT be routed to the server's whole-message-only S/MIME resolver");
	});

	it("is NOT a special case for a multipart/signed[...] wrapper nested several levels deep", () =>
	{
		const jmap = createJmap();
		const part = {
			type : 'multipart/mixed',
			subParts : [
				{type : 'text/plain', size : 200},
				{
					type : 'multipart/related',
					subParts : [
						{
							type : 'multipart/signed',
							subParts : [
								{type : 'text/plain', size : 100},
								{type : 'application/pkcs7-signature', size : 1024},
							],
						},
					],
				},
			],
		};

		assert.isFalse((jmap as any).isSpecialCase(part));
	});

	it("an inline text/calendar part elsewhere in the SAME message is unaffected and still matches (unrelated check)", () =>
	{
		const jmap = createJmap();
		const part = {
			type : 'multipart/mixed',
			subParts : [
				{type : 'text/calendar', size : 300, disposition : 'inline'},
				{type : 'application/pkcs7-signature', name : 'smime.p7s', size : 1024},
			],
		};

		assert.isTrue((jmap as any).isSpecialCase(part),
			"the inline calendar part must still be found by the (unrestricted) recursive walk, independent of the S/MIME fix");
	});
});
