import {assert} from "@open-wc/testing";
import {MailJmap} from "../jmap";
import type {MailApp} from "../app";

/**
 * Ticket #128271 (Birgit's own root-cause analysis in the ticket, 2026-11-27): Outlook forwarding
 * a TNEF message alongside the forwarder's own plain-text note produces
 * multipart/mixed[text/plain, application/ms-tnef] - a NESTED winmail.dat. isSpecialCase()'s
 * unconditional recursive walk used to still match it, routing the whole message to the server's
 * special-case resolver (ajax_resolveSpecialCaseBody() -> JmapImap::specialCaseType()), which only
 * recognizes a TOP-LEVEL TNEF part and correctly returns null for this nested one - leaving
 * "Could not load this message." showing instead of the ordinary text/plain body one level up
 * (MessageDisplayHandler::get_load_email_data()'s own Stalwart-only safety net for exactly that
 * null case). See isSpecialCase()'s own docblock for the full writeup.
 */

function createJmap() : MailJmap
{
	const egw : any = {lang : (s : string) => s};
	const app = {egw} as unknown as MailApp;
	return new MailJmap(app);
}

describe("MailJmap.isSpecialCase() with a TNEF (winmail.dat) part (ticket #128271)", () =>
{
	it("is still a special case for a bare, top-level winmail.dat (the original, unaffected shape)", () =>
	{
		const jmap = createJmap();
		const part = {type : 'application/ms-tnef', size : 50000};

		assert.isTrue((jmap as any).isSpecialCase(part));
	});

	it("is still a special case for a top-level winmail.dat identified only by its filename", () =>
	{
		const jmap = createJmap();
		const part = {type : 'application/octet-stream', name : 'winmail.dat', size : 50000};

		assert.isTrue((jmap as any).isSpecialCase(part));
	});

	it("is NOT a special case for a winmail.dat nested alongside the forwarder's own plain-text note", () =>
	{
		const jmap = createJmap();
		const part = {
			type : 'multipart/mixed',
			subParts : [
				{type : 'text/plain', size : 200, charset : 'iso-8859-1'},
				{type : 'application/ms-tnef', name : 'winmail.dat', size : 50000, disposition : 'attachment'},
			],
		};

		assert.isFalse((jmap as any).isSpecialCase(part),
			"the plain text/plain part one level up is the real body - must NOT be routed to the server's whole-message-only TNEF resolver");
	});

	it("is NOT a special case for a winmail.dat nested several levels deep", () =>
	{
		const jmap = createJmap();
		const part = {
			type : 'multipart/mixed',
			subParts : [
				{type : 'text/plain', size : 200},
				{
					type : 'multipart/related',
					subParts : [
						{type : 'application/ms-tnef', name : 'winmail.dat', size : 50000},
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
				{type : 'application/ms-tnef', name : 'winmail.dat', size : 50000},
			],
		};

		assert.isTrue((jmap as any).isSpecialCase(part),
			"the inline calendar part must still be found by the (unrestricted) recursive walk, independent of the TNEF fix");
	});
});
