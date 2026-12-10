import {assert} from "@open-wc/testing";
// both of these have to come before "../app" - see MailAppImportStub's own docblock
import "./MailAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import {MailApp} from "../app";

/**
 * Coverage for refreshMessageGrid() - two independent bugs found live on boulder.egroupware.org
 * (2026-12-10, verifying the fallback-reload fix below against ralf's own question "why call
 * applyFilters with empty dates first, then an unconditional refresh - do we need to reset the
 * date-filters specifically?"):
 *
 * 1. help.egroupware.org "Stalwart/JMAP: Mark all as read leaves messages unread" #5
 *    (2026-12-09, ATSrl/Gabriele): marking a Stalwart/JMAP folder read updates the server, but
 *    the message list stays stale until a manual page reload (F5) - diagnosed live as
 *    refreshMessageGrid() calling applyFilters({startdate: null, enddate: null}), which
 *    Et2Nextmatch.applyFilters() only reloads for when something in that object actually
 *    differs from the current filters - both dates are normally already null (no "bydate"
 *    filter active), so the call is a silent no-op and nothing is ever re-fetched. Fixed
 *    (independently, upstream, while this was also being worked on here) by falling back to
 *    nm.refresh(null) - an explicit hard reload (itself a bare applyFilters(), plus a "refresh"
 *    event mail's own app.ts code depends on elsewhere) - whenever the filtered call reports no
 *    change.
 *
 * 2. A SEPARATE, pre-existing bug the first one's own live-verification surfaced: the code
 *    clearly intends to preserve an ACTIVE "bydate" range across the refresh (that's the whole
 *    point of rebuilding `filters` from the live startdate/enddate widgets instead of just
 *    reusing {startdate: null, enddate: null} outright) - but it looked up the date widgets'
 *    container via the wrong, stale id ('mail.index.datefilter' - no such widget exists; the
 *    real template id is 'mail.index.dates', see searchtypeChange()'s own correct lookup a few
 *    hundred lines up) so `dates` was always undefined, the `if (filter && dates)` guard never
 *    passed, and a "bydate" search's own date range was silently WIPED to null on every single
 *    refreshMessageGrid() call, not just preserved-but-redundant - confirmed live: with a real
 *    date range already active, refreshMessageGrid() reset it to null AND reloaded the
 *    unfiltered folder instead, with no further intervention needed to reproduce it (every
 *    caller of refreshMessageGrid() - delete, move, flag changes, tab-visibility-resume, ... -
 *    triggers this, not just a deliberate re-search). Fixed by correcting the widget id.
 */

function createMailApp(
	nm : { applyFilters : (set? : any) => boolean },
	catIdValue : string = "",
	dateValues : { startdate? : string, enddate? : string } = {},
)
{
	const calls : { applyFilters : any[], refresh : any[] } = {applyFilters: [], refresh: []};
	const wrappedNm = {
		applyFilters: (set? : any) =>
		{
			calls.applyFilters.push(set);
			return nm.applyFilters(set);
		},
		refresh: (rowIds? : any) =>
		{
			calls.refresh.push(rowIds);
		},
	};
	const dateWidget = (value? : string) => ({
		get_value: () => value,
		value: value,
	});

	const app = Object.create(MailApp.prototype) as any;
	Object.assign(app, {
		isMainWindow: true,
		nm_index: "nm",
		et2: {
			getWidgetById: (id : string) =>
			{
				if(id === "nm") return wrappedNm;
				if(id === "cat_id") return {getValue: () => catIdValue};
				// the real template id - a stale 'mail.index.datefilter' lookup here used to
				// always return null, making the "preserve an active bydate range" logic below
				// completely dead (see bug 2 above)
				if(id === "mail.index.dates") return {};
				if(id === "startdate") return dateWidget(dateValues.startdate);
				if(id === "enddate") return dateWidget(dateValues.enddate);
				return null;
			},
		},
	});
	return {app, calls};
}

describe("MailApp.refreshMessageGrid() - fallback to a hard reload", () =>
{
	it("falls back to refresh(null) when the filtered call is a no-op (no active date filter)", () =>
	{
		const {app, calls} = createMailApp({applyFilters: () => false});

		app.refreshMessageGrid();

		assert.deepEqual(calls.applyFilters[0], {startdate: null, enddate: null});
		assert.strictEqual(calls.applyFilters.length, 1);
		// the fallback hard reload - refresh(null) is itself a bare applyFilters() plus a
		// "refresh" event mail's own app.ts code listens for, see Et2Nextmatch.refresh()
		assert.strictEqual(calls.refresh.length, 1);
		assert.isNull(calls.refresh[0]);
	});

	it("does not fall back when the filtered call itself caused a real reload", () =>
	{
		const {app, calls} = createMailApp({applyFilters: () => true});

		app.refreshMessageGrid();

		assert.strictEqual(calls.applyFilters.length, 1);
		assert.strictEqual(calls.refresh.length, 0);
	});

	it("sends no date range when bydate is active but the pickers are still empty", () =>
	{
		const {app, calls} = createMailApp({applyFilters: () => true}, "bydate");

		app.refreshMessageGrid();

		assert.deepEqual(calls.applyFilters[0], {startdate: null, enddate: null});
		assert.strictEqual(calls.applyFilters.length, 1);
	});

	it("reads the live start/end date picker values when bydate is active (bug 2)", () =>
	{
		const {app, calls} = createMailApp(
			{applyFilters: () => true}, "bydate", {startdate: "2026-01-01", enddate: "2026-01-31"},
		);

		app.refreshMessageGrid();

		// previously always {startdate: null, enddate: null} regardless of the pickers, due to
		// the 'mail.index.datefilter' vs 'mail.index.dates' id mismatch
		assert.deepEqual(calls.applyFilters[0], {startdate: "2026-01-01", enddate: "2026-01-31"});
		assert.strictEqual(calls.applyFilters.length, 1);
	});
});
