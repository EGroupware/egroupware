import {assert} from "@open-wc/testing";
import {render} from "lit";
import {Et2Nextmatch} from "../Et2Nextmatch";
import {Et2Dialog} from "../../Et2Dialog/Et2Dialog";
import type {Et2Datagrid} from "../../Et2Datagrid/Et2Datagrid";
import {ET2_NEXTMATCH_FILTER_EVENT, ET2_NEXTMATCH_SORT_EVENT, Et2NextmatchSortEventDetail} from "../Headers/events";
import {et2_IInput, et2_implements_registry} from "../../et2_core_interfaces";
import * as sinon from "sinon";
import {assertNoElement} from "../../test/assertDom";

/**
 * Contract under test:
 * - Header filter/sort events are handled by et2-nextmatch after bubbling completes.
 * - `preventDefault()` on those events cancels filter/sort application.
 *
 * Setup strategy:
 * - Render a minimal `et2-nextmatch` with stubbed `egw` methods.
 * - Dispatch cancelable custom events from a descendant node.
 * - Assert filter state changes on the component instance.
 *
 * Pass criteria:
 * - Non-canceled events update `activeFilters`.
 * - Canceled events leave `activeFilters` unchanged.
 *
 * Environment note:
 * - Uses microtask deferral, so each assertion waits one tick after dispatch.
 */

const egwStub = {
	lang: (label : string) => label,
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	image: () => "",
	preference: (key? : string) => String(key || "").endsWith("-lettersearch") ? true : null,
	set_preference: () => {},
	app_name: () => "addressbook",
	link: (url : string) => url,
	dataFetch: (_execId, _request, _filters, _widgetId, callback) => callback({order: [], total: 0}),
	dataRegisterUID: (_uid, callback) => callback({}, "row::1"),
	debug: () => {}
};
window.egw = function() { return egwStub; } as any;
Object.assign(window.egw, egwStub);

const waitForBubblingHandlers = async() =>
{
	await Promise.resolve();
	await Promise.resolve();
};

const waitForCondition = async(condition : () => boolean) =>
{
	for(let i = 0; i < 10 && !condition(); i++)
	{
		await waitForBubblingHandlers();
	}
};

const sortableMode = (sortHeader : HTMLElement) =>
{
	const label = sortHeader.shadowRoot!.querySelector(".nextmatch_sortheader") as HTMLElement | null;
	return label?.classList.contains("asc") ? "asc" :
	       label?.classList.contains("desc") ? "desc" :
	       "none";
};

describe("Et2Nextmatch header event handling", () =>
{
	/**
	 * Contract under test:
	 * - Initial rows must still produce a search-result signal
	 *   when nextmatch is rendered in tile view.
	 *
	 * Setup strategy:
	 * - Configure tile view and preloaded rows before connecting the nextmatch.
	 * - Listen for the bubbling `et2-search-result` event on the host.
	 *
	 * Pass criteria:
	 * - At least one search-result event is emitted with the settings total.
	 */
	it("emits search result for initial rows in tile view", async() =>
	{
		const el = new Et2Nextmatch();
		el.view = "tile";
		el.settings = {total: "17"};
		el.rows = [
			{id: "row-1", title: "Row 1"},
			{id: "row-2", title: "Row 2"}
		];

		let eventTotal = "";
		el.addEventListener("et2-search-result", (event : Event) =>
		{
			eventTotal = String((event as CustomEvent).detail?.total ?? "");
		});

		document.body.append(el);
		await waitForCondition(() => eventTotal === "17");

		assert.strictEqual(el.settings.total, 17, "string settings total should be normalized when settings are applied");
		assert.equal(eventTotal, "17", "initial tile rows should emit a search-result event with settings total");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Non-canceled header filter events merge into active filters.
	 *
	 * Setup strategy:
	 * - Dispatch bubbling/cancelable filter event from a descendant node.
	 *
	 * Pass criteria:
	 * - `activeFilters.col_filter` reflects dispatched filter payload.
	 */
	it("applies filter event when not canceled", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const eventSource = document.createElement("div");
		el.append(eventSource);
		eventSource.dispatchEvent(new CustomEvent(ET2_NEXTMATCH_FILTER_EVENT, {
			bubbles: true,
			composed: true,
			cancelable: true,
			detail: {filters: {col_filter: {owner: "42"}}}
		}));
		await waitForBubblingHandlers();

		assert.equal(el.activeFilters.col_filter.owner, "42", "column filter should be applied");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Prevented header sort events must not apply sort state.
	 *
	 * Setup strategy:
	 * - Attach a one-time listener that calls `preventDefault()` on sort event.
	 *
	 * Pass criteria:
	 * - `activeFilters.sort` remains unset.
	 */
	it("skips sort application when event is prevented", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const prevent = (event : Event) => event.preventDefault();
		document.addEventListener(ET2_NEXTMATCH_SORT_EVENT, prevent, {once: true});

		const eventSource = document.createElement("div");
		el.append(eventSource);
		eventSource.dispatchEvent(new CustomEvent(ET2_NEXTMATCH_SORT_EVENT, {
			bubbles: true,
			composed: true,
			cancelable: true,
			detail: {id: "title", asc: true}
		}));
		await waitForBubblingHandlers();

		assert.isUndefined(el.activeFilters.sort, "sort state should remain unset when canceled");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Prevented header filter events must not apply filter state.
	 *
	 * Setup strategy:
	 * - Attach a one-time listener that calls `preventDefault()` on filter event.
	 *
	 * Pass criteria:
	 * - Dispatched column filter does not appear in active filters.
	 */
	it("skips filter application when event is prevented", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const prevent = (event : Event) => event.preventDefault();
		document.addEventListener(ET2_NEXTMATCH_FILTER_EVENT, prevent, {once: true});

		const eventSource = document.createElement("div");
		el.append(eventSource);
		eventSource.dispatchEvent(new CustomEvent(ET2_NEXTMATCH_FILTER_EVENT, {
			bubbles: true,
			composed: true,
			cancelable: true,
			detail: {filters: {col_filter: {owner: "42"}}}
		}));
		await waitForBubblingHandlers();

		assert.isUndefined(el.activeFilters.col_filter.owner, "filter state should remain unchanged when canceled");
		el.remove();
	});

	it("exposes active filters without allowing direct mutation", () =>
	{
		const el = new Et2Nextmatch();
		el.applyFilters({
			search: "term",
			col_filter: {owner: "42"},
			sort: {id: "title", asc: true}
		}, {reload: false});

		const filters = el.activeFilters;
		filters.search = "changed";
		filters.col_filter.owner = "99";
		filters.sort.asc = false;

		assert.equal(el.activeFilters.search, "term", "top-level active filter mutation should not affect internal state");
		assert.equal(el.activeFilters.col_filter.owner, "42", "nested column filter mutation should not affect internal state");
		assert.deepEqual(el.activeFilters.sort, {id: "title", asc: true}, "nested sort mutation should not affect internal state");
	});

	/**
	 * Contract under test:
	 * - applyFilters() ignores a reentrant call made from within its own synchronous "et2-filter"
	 *   dispatch, instead of recursing forever.
	 *
	 * Why this matters:
	 * - Reproduced live: a filter widget (Et2Date) whose value setter unconditionally re-fired
	 *   "change" on a purely programmatic reset (flatpickr's clear() defaulting
	 *   triggerChangeEvent to true) bubbled that event back into Et2Filterbox, which called back
	 *   into this same applyFilters() before the outer call had returned - an unbounded
	 *   synchronous loop that froze the browser tab. This guard is defense-in-depth: it protects
	 *   against ANY widget with the same one-sided trigger-on-programmatic-set bug, not just the
	 *   one already fixed in Et2Date.
	 *
	 * Pass criteria:
	 * - The reentrant call returns false and its filter change is not applied.
	 * - The outer call still applies and returns normally.
	 */
	it("ignores a reentrant applyFilters() call triggered synchronously from its own et2-filter event", () =>
	{
		const el = new Et2Nextmatch();

		let reentrantResult : boolean | undefined;
		el.addEventListener("et2-filter", () =>
		{
			reentrantResult = el.applyFilters({col_filter: {reentrant: "1"}}, {reload: false});
		}, {once: true});

		const outerResult = el.applyFilters({col_filter: {owner: "42"}}, {reload: false});

		assert.isTrue(outerResult, "outer call should still apply normally");
		assert.isFalse(reentrantResult, "reentrant call should be ignored");
		assert.equal(el.activeFilters.col_filter.owner, "42");
		assert.isUndefined(el.activeFilters.col_filter.reentrant, "reentrant filter must not be applied");
	});

	/**
	 * Contract under test:
	 * - Explicitly applying "" for a filter key the client holds no value for is a change that is sent
	 *   to the server, while applying it again afterwards is not.
	 *
	 * Why this matters:
	 * - The server merges received filters into its own session copy, so a key missing from the request
	 *   keeps its old value there (eg. the addressbook organisation view behind "No filters").
	 *
	 * Pass criteria:
	 * - First applyFilters({grouped_view: ""}) returns true and stores "", the repeat returns false.
	 */
	it("sends an explicit empty top-level filter the client never held", () =>
	{
		const el = new Et2Nextmatch();

		assert.isTrue(el.applyFilters({grouped_view: ""}, {reload: false}));
		assert.equal(el.activeFilters.grouped_view, "");
		assert.isFalse(el.applyFilters({grouped_view: ""}, {reload: false}), "repeat is not a change");
	});

	it("can update filter state without reloading or clearing row actions", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;
		const datagrid = el.shadowRoot!.querySelector("et2-datagrid") as any;
		const reload = sinon.spy(datagrid, "reload");
		const clearRowActionObjects = sinon.spy();
		(el as any)._actionController.clearRowActionObjects = clearRowActionObjects;

		const changed = el.applyFilters({view: "tile"}, {reload: false, clearActions: false});

		assert.isTrue(changed, "filter state should update");
		assert.equal(el.activeFilters.view, "tile", "view should be stored in active filters");
		assert.isFalse(reload.called, "reload should be skipped");
		assert.isFalse(clearRowActionObjects.called, "row actions should be preserved");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - A filter change with reload allowed (the default - every test above this
	 *   one passes `{reload: false}`) must actually drive the child datagrid
	 *   through a real `reload()` and end up showing that reload's real
	 *   rows/total, not just call `reload()` (already covered by the sinon-spy
	 *   test above).
	 *
	 * Setup strategy:
	 * - Patch only the child datagrid's `dataProvider.fetchPage()` (its other
	 *   methods - `getQuerySignature()`, `getRowData()`, etc - stay real) so the
	 *   real `reload()` -> `_fetchPage()` path resolves with known rows/total.
	 *
	 * Pass criteria:
	 * - `applyFilters()` (no `reload: false`) reports the filter change applied.
	 * - The child datagrid ends up with the new fetch's total and row count.
	 */
	it("reloads the child datagrid with real rows/total when applyFilters() is allowed to reload", async() =>
	{
		// Unlike Et2Datagrid.test.ts, this file does not stub ResizeObserver, so a
		// real reload's real layout occasionally trips the harmless
		// "ResizeObserver loop completed with undelivered notifications" warning,
		// which the test runner otherwise treats as an uncaught error/test failure.
		// Suppress only that message, only for this test, the same way (and for
		// the same reason) Et2Datagrid.test.ts does for its whole file - an
		// "error" listener alone was not enough to reliably catch this, since the
		// runner's own `window.onerror` can see it independently.
		const isResizeObserverLoopMessage = (text : string) => text.includes("ResizeObserver loop completed with undelivered notifications");
		const resizeObserverErrorHandler = (event : ErrorEvent) =>
		{
			if(isResizeObserverLoopMessage(String(event?.message || "")))
			{
				event.preventDefault();
				event.stopImmediatePropagation?.();
			}
		};
		window.addEventListener("error", resizeObserverErrorHandler, true);
		const originalWindowOnError = window.onerror;
		window.onerror = (message, source, lineno, colno, error) =>
		{
			const text = String(message || error?.message || "");
			if(isResizeObserverLoopMessage(text))
			{
				return true;
			}
			return typeof originalWindowOnError === "function"
				   ? originalWindowOnError.call(window, message, source, lineno, colno, error)
				   : false;
		};

		const el = new Et2Nextmatch();
		try
		{
			document.body.append(el);
			await el.updateComplete;
			const datagrid = el.shadowRoot!.querySelector("et2-datagrid") as any;

			datagrid.dataProvider.fetchPage = async() => ({
				total: 2,
				rows: [
					{id: "addressbook::owner-42-a", title: "Owner 42 A"},
					{id: "addressbook::owner-42-b", title: "Owner 42 B"}
				]
			});

			const loaded = new Promise<void>((resolve) =>
			{
				datagrid.addEventListener("et2-loading-done", () => resolve(), {once: true});
			});
			const changed = el.applyFilters({col_filter: {owner: "42"}});
			assert.isTrue(changed, "filter state should update");

			await loaded;
			await datagrid.updateComplete;

			assert.equal(datagrid.total, 2, "child datagrid should show the reloaded query's real total");
			assert.equal(datagrid.rows.length, 2, "child datagrid should show the reloaded query's real rows");
			assert.deepEqual(
				datagrid.rows.map((row : any) => row.id),
				["addressbook::owner-42-a", "addressbook::owner-42-b"],
				"child datagrid rows should come from the post-filter-change fetch"
			);
		}
		finally
		{
			el.remove();
			window.removeEventListener("error", resizeObserverErrorHandler, true);
			window.onerror = originalWindowOnError;
		}
	});

	/**
	 * Contract under test:
	 * - A changed root filter keeps root rows expanded, but no child-level data
	 *   or expansion state survives into the new query.
	 *
	 * Pass criteria:
	 * - A matching root row can remain open after reload.
	 * - Its child provider, cached rows, nested expansion state, and initial-load
	 *   marker are discarded so the child reloads with the new filters.
	 */
	it("keeps root expansions but discards subgrid caches when filters change", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;
		const rootRowId = "addressbook::parent-1";
		const childRowId = "addressbook::child-1";
		const initializedChild = {} as Et2Datagrid;
		(el as any)._expandedRowIds = new Set([rootRowId]);
		(el as any)._expandedRowIdsByParent.set(rootRowId, new Set([childRowId]));
		(el as any)._childDataProviders.set(rootRowId, {});
		(el as any)._childGridRowsSnapshots.set(rootRowId, {
			rowsByIndex: [{id: childRowId}],
			total: 1,
			displayedRowIds: [childRowId],
			hasFetchedOnce: true
		});
		(el as any)._subgridColumnSnapshots.set(rootRowId, {
			columns: [{key: "title", title: "Title"}]
		});
		(el as any)._initializedSubgrids.add(initializedChild);

		const changed = el.applyFilters({search: "updated query"}, {reload: false});

		assert.isTrue(changed, "filter change should be accepted");
		assert.isTrue((el as any)._expandedRowIds.has(rootRowId), "root expanded rows should remain open");
		assert.equal((el as any)._expandedRowIdsByParent.size, 0, "nested expansion state should be cleared");
		assert.equal((el as any)._childDataProviders.size, 0, "child providers should be recreated for the new filters");
		assert.equal((el as any)._childGridRowsSnapshots.size, 0, "cached child rows should not cross query changes");
		assert.equal((el as any)._subgridColumnSnapshots.size, 0, "child column snapshots should be reset with the child grids");
		assert.isFalse((el as any)._initializedSubgrids.has(initializedChild), "surviving child grids should be allowed to load again");

		el.remove();
	});

	/**
	 * Contract under test:
	 * - Non-canceled header sort events update sort filter state.
	 *
	 * Setup strategy:
	 * - Dispatch bubbling/cancelable sort event from a descendant node.
	 *
	 * Pass criteria:
	 * - `activeFilters.sort` equals dispatched sort id/asc payload.
	 */
	it("applies sort state when sort event is not canceled", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const eventSource = document.createElement("div");
		el.append(eventSource);
		eventSource.dispatchEvent(new CustomEvent(ET2_NEXTMATCH_SORT_EVENT, {
			bubbles: true,
			composed: true,
			cancelable: true,
			detail: {id: "title", asc: true}
		}));
		await waitForBubblingHandlers();

		assert.deepEqual(el.activeFilters.sort, {id: "title", asc: true}, "sort state should be applied");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Sort headers cycle through unsorted, ascending, descending, and back to
	 *   unsorted.
	 *
	 * Setup strategy:
	 * - Click a standalone sort header, applying each reflected mode between
	 *   clicks the same way Nextmatch does after filter state changes.
	 *
	 * Pass criteria:
	 * - The emitted sort detail requests asc, then desc, then clear.
	 */
	it("emits a clear sort event after ascending and descending states", async() =>
	{
		const sortHeader = document.createElement("et2-nextmatch-sortheader") as any;
		sortHeader.id = "title";
		document.body.append(sortHeader);
		await sortHeader.updateComplete;
		const sortEvents : Et2NextmatchSortEventDetail[] = [];
		sortHeader.addEventListener(ET2_NEXTMATCH_SORT_EVENT, (event : CustomEvent<Et2NextmatchSortEventDetail>) =>
		{
			event.preventDefault();
			sortEvents.push({...event.detail});
		});

		sortHeader.click();
		sortHeader.setSortmode("asc");
		sortHeader.click();
		sortHeader.setSortmode("desc");
		sortHeader.click();

		assert.deepInclude(sortEvents[0], {id: "title", asc: true}, "first click should request ascending sort");
		assert.deepInclude(sortEvents[1], {id: "title", asc: false}, "second click should request descending sort");
		assert.equal(sortEvents[2].id, "title", "third click should still identify the column");
		assert.isTrue(sortEvents[2].clear, "third click should request clearing the sort");
		assert.isUndefined(sortEvents[2].asc, "clear event should not include a sort direction");
		sortHeader.remove();
	});

	/**
	 * Contract under test:
	 * - Sort headers with a descending default still cycle through all three
	 *   states.
	 *
	 * Setup strategy:
	 * - Click a standalone sort header with `sortmode=DESC`, applying each
	 *   reflected mode between clicks.
	 *
	 * Pass criteria:
	 * - The emitted sort detail requests desc, then asc, then clear.
	 */
	it("keeps the three-state cycle when the default sort direction is descending", async() =>
	{
		const sortHeader = document.createElement("et2-nextmatch-sortheader") as any;
		sortHeader.id = "modified";
		sortHeader.sortmode = "DESC";
		document.body.append(sortHeader);
		await sortHeader.updateComplete;
		const sortEvents : Et2NextmatchSortEventDetail[] = [];
		sortHeader.addEventListener(ET2_NEXTMATCH_SORT_EVENT, (event : CustomEvent<Et2NextmatchSortEventDetail>) =>
		{
			event.preventDefault();
			sortEvents.push({...event.detail});
		});

		sortHeader.click();
		sortHeader.setSortmode("desc");
		sortHeader.click();
		sortHeader.setSortmode("asc");
		sortHeader.click();

		assert.deepInclude(sortEvents[0], {id: "modified", asc: false}, "first click should request descending sort");
		assert.deepInclude(sortEvents[1], {id: "modified", asc: true}, "second click should request ascending sort");
		assert.isTrue(sortEvents[2].clear, "third click should request clearing the sort");
		assert.isUndefined(sortEvents[2].asc, "clear event should not include a sort direction");
		sortHeader.remove();
	});

	/**
	 * Contract under test:
	 * - Nextmatch honors explicit clear-sort events from sortable headers.
	 *
	 * Setup strategy:
	 * - Seed an active sort and dispatch a header sort event with `clear`.
	 *
	 * Pass criteria:
	 * - `activeFilters.sort` is cleared.
	 */
	it("clears sort state when sort event requests clear", async() =>
	{
		const el = new Et2Nextmatch();
		el.applyFilters({sort: {id: "title", asc: false}}, {reload: false});
		document.body.append(el);
		await el.updateComplete;

		const eventSource = document.createElement("div");
		el.append(eventSource);
		eventSource.dispatchEvent(new CustomEvent(ET2_NEXTMATCH_SORT_EVENT, {
			bubbles: true,
			composed: true,
			cancelable: true,
			detail: {id: "title", clear: true}
		}));
		await waitForBubblingHandlers();

		assert.isUndefined(el.activeFilters.sort, "sort state should be cleared");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Et2Nextmatch reflects a single active sort into sortheaders rendered by
	 *   the internal datagrid shadow DOM.
	 *
	 * Setup strategy:
	 * - Render Et2Nextmatch and manually place two sortable headers in the
	 *   datagrid shadow root, matching where column headers are rendered.
	 * - Set one active sort and call the internal reflection method.
	 *
	 * Pass criteria:
	 * - Matching header is active.
	 * - Non-matching sibling header is cleared to `none`.
	 */
	it("clears inactive datagrid sort headers when reflecting nextmatch sort state", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const datagrid = el.shadowRoot!.querySelector("et2-datagrid") as HTMLElement & { shadowRoot : ShadowRoot };
		assert.isNotNull(datagrid, "nextmatch should render datagrid");
		const nameHeader = document.createElement("et2-nextmatch-sortheader") as HTMLElement;
		nameHeader.setAttribute("id", "name");
		const dateHeader = document.createElement("et2-nextmatch-sortheader") as HTMLElement;
		dateHeader.setAttribute("id", "date");
		const customfieldsHeader = document.createElement("et2-nextmatch-header-customfields") as any;
		customfieldsHeader.customfields = {
			cf_text: {label: "Text", type: "text"}
		};
		customfieldsHeader.fields = {
			cf_text: true
		};
		datagrid.shadowRoot!.append(nameHeader, dateHeader, customfieldsHeader);
		await customfieldsHeader.updateComplete;
		const customfieldSortHeader = customfieldsHeader.querySelector("et2-nextmatch-sortheader") as HTMLElement | null;
		assert.isNotNull(customfieldSortHeader, "customfield sort header should render in light DOM");
		await (nameHeader as any).updateComplete;
		await (dateHeader as any).updateComplete;
		await (customfieldSortHeader as any).updateComplete;

		(nameHeader as any).setSortmode("desc");
		(dateHeader as any).setSortmode("asc");
		(customfieldSortHeader as any).setSortmode("desc");
		await (nameHeader as any).updateComplete;
		await (dateHeader as any).updateComplete;
		await (customfieldSortHeader as any).updateComplete;

		(el as any)._filters.sort = {id: "date", asc: true};
		(el as any)._updateSortHeaderState();
		await (nameHeader as any).updateComplete;
		await (dateHeader as any).updateComplete;
		await (customfieldSortHeader as any).updateComplete;

		assert.equal(sortableMode(dateHeader), "asc", "active datagrid sort header should reflect current sort");
		assert.equal(sortableMode(nameHeader), "none", "inactive datagrid sort header should be cleared");
		assert.equal(sortableMode(customfieldSortHeader!), "none", "inactive customfield sort header should be cleared");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Initial sort settings are reflected into active filters and
	 *   sortable header state before the first load.
	 *
	 * Setup strategy:
	 * - Create nextmatch with `settings.order` and `settings.sort`.
	 * - Add matching and non-matching sortable headers to the datagrid shadow DOM
	 *   before `firstUpdated()` initializes settings sort.
	 *
	 * Pass criteria:
	 * - `activeFilters.sort` matches the configured default.
	 * - The matching header shows the configured sort direction.
	 */
	it("reflects initial settings sort into sortable headers", async() =>
	{
		const el = new Et2Nextmatch();
		el.settings = {
			order: "date",
			sort: "DESC"
		};
		const nameHeader = document.createElement("et2-nextmatch-sortheader") as HTMLElement;
		nameHeader.setAttribute("id", "name");
		const dateHeader = document.createElement("et2-nextmatch-sortheader") as HTMLElement;
		dateHeader.setAttribute("id", "date");
		const applySlotsStub = sinon.stub(el as any, "_applyTemplateFromSlots").callsFake(async() =>
		{
			const datagrid = el.shadowRoot!.querySelector("et2-datagrid") as HTMLElement & { shadowRoot : ShadowRoot };
			assert.isNotNull(datagrid, "nextmatch should render datagrid");
			datagrid.shadowRoot!.append(nameHeader, dateHeader);
			await (nameHeader as any).updateComplete;
			await (dateHeader as any).updateComplete;
		});

		document.body.append(el);
		await el.updateComplete;
		await waitForCondition(() => !!el.activeFilters.sort);
		await (nameHeader as any).updateComplete;
		await (dateHeader as any).updateComplete;

		assert.deepEqual(el.activeFilters.sort, {id: "date", asc: false}, "initial settings sort should become active");
		assert.equal(sortableMode(dateHeader), "desc", "matching header should show initial descending sort");
		assert.equal(sortableMode(nameHeader), "none", "non-matching header should remain unsorted");
		applySlotsStub.restore();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Setting `filterTemplate` routes template content into the created filterbox.
	 *
	 * Setup strategy:
	 * - Stub `_ensureFilterbox()` with a fake filterbox implementing `setFilterTemplate`.
	 * - Assign template element to `filterTemplate` property.
	 *
	 * Pass criteria:
	 * - Filterbox is created and contains the assigned template node.
	 */
	it("applies filterTemplate through Et2Nextmatch property", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;
		const fakeFilterbox = document.createElement("div") as any;
		fakeFilterbox.setFilterTemplate = (template : HTMLElement | null) =>
		{
			fakeFilterbox.replaceChildren();
			if(template)
			{
				fakeFilterbox.append(template);
			}
		};
		const ensureFilterboxStub = sinon.stub(el as any, "_ensureFilterbox").returns(fakeFilterbox);

		const template = document.createElement("div") as any;
		template.id = "nm-filter-template";
		template.load = () => Promise.resolve();

		el.filterTemplate = template;
		await waitForBubblingHandlers();
		await waitForBubblingHandlers();

		const filterbox = fakeFilterbox as HTMLElement | null;
		assert.isNotNull(filterbox, "nextmatch should create a filterbox for filter template");
		assert.isNotNull(filterbox?.querySelector("#nm-filter-template"), "template should be attached in filterbox");

		ensureFilterboxStub.restore();
		filterbox?.remove();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Enabling `lettersearch` renders letter controls that update the searchletter filter.
	 *
	 * Setup strategy:
	 * - Create nextmatch with `lettersearch=true`.
	 * - Click one rendered letter button.
	 *
	 * Pass criteria:
	 * - `activeFilters.searchletter` matches clicked letter.
	 */
	it("renders lettersearch and applies selected letter filter", async() =>
	{
		const el = new Et2Nextmatch();
		el.lettersearch = true;
		document.body.append(el);
		await el.updateComplete;

		const letterButton = el.shadowRoot?.querySelector(".nextmatch_lettersearch .lettersearch") as HTMLButtonElement | null;
		assert.isNotNull(letterButton, "lettersearch should render when enabled");
		const chosenLetter = letterButton?.textContent?.trim() || "A";
		letterButton?.click();
		await waitForBubblingHandlers();

		assert.equal(el.activeFilters.searchletter, chosenLetter, "clicking a letter should apply searchletter filter");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - The letter bar marks the active letter (or "all" when none) and follows every change,
	 *   even for a nextmatch without its own filter drawer (addressbook).
	 *
	 * Setup strategy:
	 * - Create nextmatch with `lettersearch=true`; click a letter, then "all" (the last button).
	 *
	 * Pass criteria:
	 * - After each click exactly one button has `lettersearch_active`: initially "all", then the
	 *   clicked letter, then "all" again.
	 */
	it("moves the active lettersearch highlight with each click", async() =>
	{
		const el = new Et2Nextmatch();
		el.lettersearch = true;
		document.body.append(el);
		await el.updateComplete;

		const buttons = () => Array.from(el.shadowRoot!.querySelectorAll<HTMLButtonElement>(".nextmatch_lettersearch .lettersearch"));
		const active = () => buttons().filter(b => b.classList.contains("lettersearch_active")).map(b => b.textContent!.trim());
		const allLabel = buttons()[buttons().length - 1].textContent!.trim();

		assert.deepEqual(active(), [allLabel], "'all' is active initially");

		buttons()[0].click();
		await waitForBubblingHandlers();
		await el.updateComplete;
		assert.deepEqual(active(), [buttons()[0].textContent!.trim()], "clicked letter becomes the active one");

		buttons()[buttons().length - 1].click();
		await waitForBubblingHandlers();
		await el.updateComplete;
		assert.deepEqual(active(), [allLabel], "'all' is active again after clicking it");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Letter-search controls stay hidden when neither `lettersearch` nor active `searchletter` is set.
	 *
	 * Setup strategy:
	 * - Render nextmatch with default letter-search settings.
	 *
	 * Pass criteria:
	 * - No `.nextmatch_lettersearch` element is rendered.
	 */
	it("does not render lettersearch when disabled and no active letter is set", async() =>
	{
		const el = new Et2Nextmatch();
		el.lettersearch = false;
		document.body.append(el);
		await el.updateComplete;

		const letterSearch = el.shadowRoot?.querySelector(".nextmatch_lettersearch");
		assertNoElement(letterSearch, "lettersearch should not render by default");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Settings-provided `searchletter` is stored as an active filter, not as a
	 *   retained setting.
	 *
	 * Setup strategy:
	 * - Render nextmatch with a settings-provided search letter.
	 *
	 * Pass criteria:
	 * - `activeFilters.searchletter` matches the settings value.
	 * - `settings.searchletter` is not retained as a setting.
	 * - Letter-search controls render because an active letter is set.
	 */
	it("moves settings searchletter into active filters before render", async() =>
	{
		const el = new Et2Nextmatch();
		el.settings = {searchletter: "M"};
		document.body.append(el);
		await el.updateComplete;

		assert.equal(el.activeFilters.searchletter, "M", "settings searchletter should be moved into filters");
		assert.isUndefined(el.settings.searchletter, "searchletter should not be retained in settings");
		assert.isNotNull(el.shadowRoot?.querySelector(".nextmatch_lettersearch"), "active searchletter should render lettersearch");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Letter search participates in column selection as a pseudo-column.
	 * - Hiding that pseudo-column clears the active search letter and removes the
	 *   pseudo id before real column ordering is applied.
	 *
	 * Setup strategy:
	 * - Render nextmatch with `lettersearch=true` and an active search letter.
	 * - Dispatch the datagrid column-selection extension events directly.
	 *
	 * Pass criteria:
	 * - The chooser item list gains `~search_letter~`.
	 * - Applying a selection without that id clears `searchletter`.
	 */
	it("adds lettersearch to column selection and clears it when hidden", async() =>
	{
		const el = new Et2Nextmatch();
		el.lettersearch = true;
		el.applyFilters({searchletter: "M"}, {reload: false});
		document.body.append(el);
		await el.updateComplete;

		const datagrid = el.shadowRoot?.querySelector("et2-datagrid") as HTMLElement | null;
		assert.isNotNull(datagrid, "nextmatch should render a datagrid");

		const columns : any[] = [];
		datagrid!.dispatchEvent(new CustomEvent("et2-column-selection-items", {
			detail: {columns},
			bubbles: true,
			composed: true
		}));
		assert.equal(columns[0]?.id, "~search_letter~", "lettersearch should be exposed as a chooser item");
		assert.equal(columns[0]?.caption, "Search letter", "chooser item should use the legacy caption");
		assert.isTrue(columns[0]?.visibility, "lettersearch chooser item should reflect current visibility");

		const selectedOrder = ["name", "~search_letter~"];
		datagrid!.dispatchEvent(new CustomEvent("et2-column-selection-apply", {
			detail: {selectedOrder},
			bubbles: true,
			composed: true
		}));
		assert.deepEqual(selectedOrder, ["name"], "lettersearch pseudo id should be removed before column ordering");

		const hiddenSelection = ["name"];
		datagrid!.dispatchEvent(new CustomEvent("et2-column-selection-apply", {
			detail: {selectedOrder: hiddenSelection},
			bubbles: true,
			composed: true
		}));
		await waitForBubblingHandlers();
		await el.updateComplete;

		assert.isFalse(el.activeFilters.searchletter, "hiding lettersearch should clear the active search letter");
		assertNoElement(el.shadowRoot?.querySelector(".nextmatch_lettersearch"), "hidden lettersearch should not render");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - `placeholder` property is forwarded to datagrid empty-state text.
	 *
	 * Setup strategy:
	 * - Set `placeholder` on nextmatch and inspect child datagrid property.
	 *
	 * Pass criteria:
	 * - Datagrid `emptyStateText` equals configured placeholder text.
	 */
	it("maps placeholder text to datagrid empty state text property", async() =>
	{
		const el = new Et2Nextmatch();
		el.placeholder = "Nothing here yet";
		document.body.append(el);
		await el.updateComplete;

		const datagrid = el.shadowRoot?.querySelector("et2-datagrid") as any;
		assert.equal(datagrid?.emptyStateText, "Nothing here yet", "placeholder should be passed to datagrid empty-state text");
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Nextmatch keeps the datagrid in configuration-loading state while an
	 *   initial named row template is still resolving.
	 *
	 * Setup strategy:
	 * - Configure a template name and hold the row-provider promise open during
	 *   first render.
	 *
	 * Pass criteria:
	 * - The child datagrid receives `configurationLoading=true`.
	 * - The missing-template warning is not logged before template resolution
	 *   completes.
	 */
	it("does not warn about missing row template while initial named template is loading", async() =>
	{
		const el = new Et2Nextmatch();
		el.template = "addressbook.index.rows";
		let resolveTemplate : (value : any) => void = () => {};
		const templatePromise = new Promise((resolve) =>
		{
			resolveTemplate = resolve;
		});
		const fromTemplate = sinon.stub((el as any)._rowProvider, "fromTemplate").returns(templatePromise);
		const debug = sinon.spy(egwStub, "debug");
		document.body.append(el);
		await el.updateComplete;

		const datagrid = el.shadowRoot?.querySelector("et2-datagrid") as any;
		await datagrid?.updateComplete;

		assert.isTrue(datagrid?.configurationLoading, "datagrid should stay in configuration-loading state");
		assert.isFalse(debug.getCalls().some((call) =>
				(call.args as any[])[0] === "warn" && (call.args as any[])[1] === "Et2Datagrid: No row template configured"),
			"missing-template warning should not be logged while template is loading");

		resolveTemplate(null);
		await Promise.resolve();
		debug.restore();
		fromTemplate.restore();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Right-click on placeholder area routes configured `placeholderActions`
	 *   to placeholder popup flow.
	 *
	 * Setup strategy:
	 * - Stub action controller popup methods.
	 * - Dispatch a contextmenu event from a `.dg-state` element.
	 *
	 * Pass criteria:
	 * - Placeholder popup is called once with configured action ids.
	 * - Event is prevented and row-popup path is not called.
	 */
	it("uses placeholderActions via action controller context popup on empty state", async() =>
	{
		const el = new Et2Nextmatch();
		el.placeholderActions = ["add", "import_csv"];
		document.body.append(el);
		await el.updateComplete;

		const triggerPlaceholderPopup = sinon.stub((el as any)._actionController, "triggerPlaceholderPopup").returns(true);
		const triggerPopupForRow = sinon.stub((el as any)._actionController, "triggerPopupForRow").returns(false);
		const state = document.createElement("div");
		state.className = "dg-state";
		el.append(state);
		const event = new MouseEvent("contextmenu", {bubbles: true, cancelable: true, composed: true});
		state.dispatchEvent(event);
		await waitForBubblingHandlers();

		assert.isTrue(triggerPlaceholderPopup.calledOnce, "placeholder popup should be attempted");
		assert.deepEqual(triggerPlaceholderPopup.firstCall.args[1], ["add", "import_csv"], "configured placeholderActions should be used");
		assert.isTrue(event.defaultPrevented, "context menu should be prevented when placeholder popup opens");
		assert.isFalse(triggerPopupForRow.called, "row popup should not run when placeholder popup handled event");

		triggerPlaceholderPopup.restore();
		triggerPopupForRow.restore();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - The real datagrid default empty placeholder still routes context menus
	 *   through Nextmatch's placeholder action path.
	 *
	 * Setup strategy:
	 * - Render Nextmatch with columns but no rows, leaving Datagrid to provide
	 *   its built-in no-results placeholder.
	 * - Dispatch a composed `contextmenu` from the actual datagrid shadow DOM
	 *   placeholder.
	 *
	 * Pass criteria:
	 * - Placeholder popup is called with configured placeholder actions.
	 * - The event is prevented and the regular row popup path is not used.
	 */
	it("routes context menu from the datagrid default empty placeholder", async() =>
	{
		const el = new Et2Nextmatch();
		el.placeholderActions = ["add", "import_csv"];
		document.body.append(el);
		const triggerPlaceholderPopup = sinon.stub((el as any)._actionController, "triggerPlaceholderPopup").returns(true);
		const triggerPopupForRow = sinon.stub((el as any)._actionController, "triggerPopupForRow").returns(false);
		try
		{
			el.setColumns([{key: "name", title: "Name"} as any]);
			await el.updateComplete;
			const datagrid = el.shadowRoot?.querySelector("et2-datagrid") as any;
			await datagrid?.updateComplete;
			await waitForCondition(() => !!datagrid?.shadowRoot?.querySelector(".dg-empty-row"));
			const placeholder = datagrid?.shadowRoot?.querySelector(".dg-empty-row") as HTMLElement | null;

			assert.isNotNull(placeholder, "datagrid should render its built-in empty placeholder");
			const event = new MouseEvent("contextmenu", {bubbles: true, cancelable: true, composed: true});
			placeholder!.dispatchEvent(event);
			await waitForBubblingHandlers();

			assert.isTrue(triggerPlaceholderPopup.calledOnce, "placeholder popup should be attempted from rendered placeholder");
			assert.deepEqual(triggerPlaceholderPopup.firstCall.args[1], ["add", "import_csv"], "configured placeholderActions should be used");
			assert.isTrue(event.defaultPrevented, "context menu should be prevented when placeholder popup opens");
			assert.isFalse(triggerPopupForRow.called, "row popup should not run for the empty placeholder");
		}
		finally
		{
			triggerPlaceholderPopup.restore();
			triggerPopupForRow.restore();
			el.remove();
		}
	});

	/**
	 * Contract under test:
	 * - CSV string `placeholderActions` values are normalized to action-id arrays.
	 *
	 * Setup strategy:
	 * - Set `placeholderActions` to `"add,import_csv"`.
	 * - Dispatch contextmenu on `.dg-state` and inspect controller call args.
	 *
	 * Pass criteria:
	 * - Placeholder popup receives `["add", "import_csv"]`.
	 */
	it("splits placeholderActions CSV string when configured as string", async() =>
	{
		const el = new Et2Nextmatch();
		(el as any).placeholderActions = "add,import_csv";
		document.body.append(el);
		await el.updateComplete;

		const triggerPlaceholderPopup = sinon.stub((el as any)._actionController, "triggerPlaceholderPopup").returns(true);
		const triggerPopupForRow = sinon.stub((el as any)._actionController, "triggerPopupForRow").returns(false);
		const state = document.createElement("div");
		state.className = "dg-state";
		el.append(state);
		const event = new MouseEvent("contextmenu", {bubbles: true, cancelable: true, composed: true});
		state.dispatchEvent(event);
		await waitForBubblingHandlers();

		assert.isTrue(triggerPlaceholderPopup.calledOnce, "placeholder popup should be attempted");
		assert.deepEqual(triggerPlaceholderPopup.firstCall.args[1], ["add", "import_csv"], "CSV placeholderActions should split to array");
		triggerPlaceholderPopup.restore();
		triggerPopupForRow.restore();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Configured `extra_attributes` initialize into active filter payload state.
	 *
	 * Setup strategy:
	 * - Configure one extra attribute and matching property value on nextmatch.
	 *
	 * Pass criteria:
	 * - `activeFilters` contains that attribute with expected value.
	 */
	it("seeds extra_attributes into active filters for fetch payloads", async() =>
	{
		const el = new Et2Nextmatch();
		el.extraAttributes = ["selectedFolder"];
		(el as any).selectedFolder = "INBOX";
		document.body.append(el);
		await el.updateComplete;

		assert.equal(el.activeFilters.selectedFolder, "INBOX", "extra attribute should initialize in active filters");
		el.remove();
	});

	it("keeps settings as an object and ignores non-object settings attributes", () =>
	{
		/*
		 * Contract: legacy settings remain available for action/filter behaviour, but
		 * initial rows and actions are exposed through their own attrs so settings
		 * does not retain duplicate initialization payloads.
		 */
		const el = new Et2Nextmatch();
		const rows = [{id: "row-1", label: "Initial row"}];
		const settings = {
			actions: {archive: {}},
			action_var: "nm_action_id",
			col_filter: {owner: "5"},
			filter: "open",
			filter2: "all",
			cat_id: "7",
			search: "urgent",
			filter_aria_label: "Addressbook",
			home_dir: "/home/demo",
			not_a_nextmatch_setting: "pollution",
			placeholder_actions: "add,import_csv",
			searchletter: "M",
			rows,
			total: "17"
		};
		const contentMgr = {
			getEntry: () => settings,
			getPath: () => [],
			expandName: (value) => value,
			parseBoolExpression: (value) => value
		} as any;
		const modificationsMgr = {
			getPerspectiveData: () => ({owner: null}),
			getEntry: () => null
		} as any;
		const getArrayMgr = sinon.stub(el, "getArrayMgr");
		getArrayMgr.withArgs("content").returns(contentMgr);
		getArrayMgr.withArgs("modifications").returns(modificationsMgr);
		const attrs : any = {
			id: "nm",
			settings: "[object Object]"
		};

		el.transformAttributes(attrs);

		assert.deepEqual(attrs.rows, rows, "initial rows should still be exposed for datagrid seeding");
		assert.equal(attrs.home_dir, "/home/demo", "legacy content attributes should still be exposed separately");
		assert.notProperty(attrs.settings, "rows", "settings should not retain the initial row payload");
		assert.notProperty(attrs.settings, "col_filter", "settings should not retain active column filters");
		assert.notProperty(attrs.settings, "home_dir", "settings should not retain undocumented app attributes");
		assert.notProperty(attrs.settings, "not_a_nextmatch_setting", "settings should ignore unknown content keys");
		assert.notProperty(attrs.settings, "searchletter", "settings should not retain active letter-search state");
		assert.notProperty(attrs.settings, "filter", "settings should not retain the active filter value");
		assert.notProperty(attrs.settings, "filter2", "settings should not retain the active filter2 value");
		assert.notProperty(attrs.settings, "cat_id", "settings should not retain the active category filter");
		assert.notProperty(attrs.settings, "search", "settings should not retain the active search text");
		assert.deepEqual(attrs.settings, {
			action_var: "nm_action_id",
			filter_aria_label: "Addressbook",
			placeholder_actions: "add,import_csv",
			total: 17
		}, "settings should keep non-initialization content settings");
		assert.deepEqual(el.activeFilters.col_filter, {owner: "5"}, "content col_filter should move into active filters");
		assert.equal(el.activeFilters.searchletter, "M", "content searchletter should move into active filters");
		// Regression: a filter/category/search value active from persisted page-load state (not
		// just one changed via its header control this session) must reach `_filters`, since
		// that's the only place a push/refresh fetch reads filters from. Missing this let a row
		// that shouldn't match an already-loaded filter get reported as matching anyway.
		assert.equal(el.activeFilters.filter, "open", "content filter should move into active filters");
		assert.equal(el.activeFilters.filter2, "all", "content filter2 should move into active filters");
		assert.equal(el.activeFilters.cat_id, "7", "content cat_id should move into active filters");
		assert.equal(el.activeFilters.search, "urgent", "content search should move into active filters");
		assert.notProperty(el.settings, "rows", "settings property should not retain the initial row payload");
		assert.notProperty(el.settings, "col_filter", "settings property should not retain active column filters");
		assert.notProperty(el.settings, "searchletter", "settings property should not retain active letter-search state");
		assert.notProperty(el.settings, "filter", "settings property should not retain the active filter value");
		assert.notProperty(el.settings, "cat_id", "settings property should not retain the active category filter");
		assert.equal(el.settings.action_var, "nm_action_id", "settings property should receive the object action_var");
		assert.deepEqual(el.placeholderActions, ["add", "import_csv"], "legacy settings should still normalize other properties");

		el.settings = "[object Object]";
		assert.deepEqual(el.settings, {action_var: "action"}, "non-object settings assignments should fall back to defaults");
		getArrayMgr.restore();
	});

	it("warns once when settings.columnselection_pref is used", () =>
	{
		const el = new Et2Nextmatch();
		(Et2Nextmatch as any)._deprecationWarnings?.clear?.();
		const warn = sinon.stub(console, "warn");
		try
		{
			el.settings = {columnselection_pref: "nextmatch-addressbook.index.rows"};
			assert.equal(el.columnPreferenceName, "nextmatch-addressbook.index.rows",
				"columnselection_pref should still be forwarded to columnPreferenceName");
			assert.isTrue(warn.calledOnce, "using columnselection_pref should warn once");

			el.settings = {columnselection_pref: "nextmatch-addressbook.index.rows-details"};
			assert.isTrue(warn.calledOnce, "the deprecation warning should not repeat per settings assignment");
		}
		finally
		{
			warn.restore();
		}
	});

	it("persists the legacy CSV-format column preference for an app that has no key of its own", () =>
	{
		// Et2Datagrid has no concept of the legacy Nextmatch CSV format - it only ever persists
		// its own structured {key,hidden,...} preference. Et2Nextmatch owns writing the
		// `nextmatch-<rowTemplateId>` CSV compatibility preference some apps' PHP still reads
		// directly (calendar, filemanager, bookmarks, projectmanager, addressbook), keyed by
		// row-template id.
		const el = new Et2Nextmatch();
		const setPreference = sinon.stub();
		const egwStubWithSetPreference = {...egwStub, app_name: () => "bookmarks", set_preference: setPreference};
		sinon.stub(el, "egw" as any).returns(egwStubWithSetPreference);
		(el as any)._templateData = {rowTemplateId: "bookmarks.list.rows"};

		const columns = [
			{key: "a", title: "A", hidden: false},
			{key: "b", title: "B", hidden: true}
		] as any;
		(el as any)._persistLegacyColumnSelection(columns);

		assert.isTrue(setPreference.calledOnce, "should persist the legacy CSV preference");
		const [app, key, value] = setPreference.firstCall.args;
		assert.equal(app, "bookmarks");
		assert.equal(key, "nextmatch-bookmarks.list.rows", "legacy key must be row-template-derived");
		assert.equal(value, "a", "only the visible column key should be included");
	});

	it("skips the legacy CSV write for an app that keeps column state under its own key", () =>
	{
		// An app that sets columnPreferenceName has taken its column state elsewhere, so the
		// row-template-keyed CSV is no longer a copy of anything - it just lands on top of
		// whatever that app keeps under the plain key. Infolog's index does this both ways: its
		// columnselection_pref IS `nextmatch-infolog.index.rows`, and its details filter switches
		// the property to that same name plus `-details`, which would otherwise write the CSV
		// over the structured preference the other mode saved.
		const el = new Et2Nextmatch();
		const setPreference = sinon.stub();
		const egwStubWithSetPreference = {...egwStub, app_name: () => "infolog", set_preference: setPreference};
		sinon.stub(el, "egw" as any).returns(egwStubWithSetPreference);
		(el as any)._templateData = {rowTemplateId: "infolog.index.rows"};
		const columns = [
			{key: "a", title: "A", hidden: false},
			{key: "b", title: "B", hidden: true}
		] as any;

		for(const preferenceName of ["nextmatch-infolog.index.rows", "nextmatch-infolog.index.rows-details"])
		{
			el.columnPreferenceName = preferenceName;
			(el as any)._persistLegacyColumnSelection(columns);
			assert.isTrue(setPreference.notCalled,
				`must not write the legacy CSV while columnPreferenceName is ${preferenceName}`);
		}
	});

	it("fetches the rows again only when custom fields get shown, after saving the column preference", () =>
	{
		// Rows carry the data of every column, so showing or hiding a column needs no new rows - except
		// custom fields, which apps may only send while they are shown.  Some apps read the shown columns
		// from the saved preference, so the rows are fetched once that is saved.
		const el = new Et2Nextmatch();
		const saved : Function[] = [];
		const prefs : Record<string, string> = {};
		const egwStubWithSetPreference = {
			...egwStub, app_name: () => "addressbook",
			preference: (name : string) => prefs[name],
			set_preference: (_app : string, name : string, value : string, callback? : Function) =>
			{
				prefs[name] = value;
				if(callback) saved.push(callback);
			}
		};
		sinon.stub(el, "egw" as any).returns(egwStubWithSetPreference);
		(el as any)._templateData = {rowTemplateId: "addressbook.index.rows"};
		const datagrid = {};
		Object.defineProperty(el, "_datagrid", {get: () => datagrid});
		sinon.stub(el as any, "_eventSourceDatagrid").returns(datagrid);
		const applyFilters = sinon.stub(el, "applyFilters");
		const columnsChanged = (customfields : boolean, other : boolean) => (el as any)._handleDatagridColumnsChanged({
			detail: {columns: [
				{key: "n_fileas", title: "Name", hidden: false},
				{key: "org_name", title: "Company", hidden: !other},
				{key: "customfields", title: "Custom fields", hidden: !customfields}
			]}
		});

		columnsChanged(false, false);	// initial load
		columnsChanged(false, true);
		columnsChanged(false, false);
		assert.isTrue(applyFilters.notCalled, "showing or hiding other columns must not fetch the rows again");
		assert.isEmpty(saved, "nothing waits for the preference without custom fields shown");

		columnsChanged(true, false);
		assert.isTrue(applyFilters.notCalled, "the rows are fetched only once the preference is saved");
		assert.lengthOf(saved, 1);
		saved[0]();
		assert.isTrue(applyFilters.calledOnce, "showing the custom fields fetches the rows again");

		columnsChanged(true, true);
		columnsChanged(false, true);
		assert.isTrue(applyFilters.calledOnce, "hiding the custom fields, or other columns changing, fetches nothing");
	});

	it("moves explicit settings col_filter into active filters", () =>
	{
		const el = new Et2Nextmatch();

		el.settings = {
			action_var: "nm_action_id",
			col_filter: {owner: "5"},
			searchletter: "M"
		};

		assert.deepEqual(el.activeFilters.col_filter, {owner: "5"}, "settings col_filter should be moved into filters");
		assert.equal(el.activeFilters.searchletter, "M", "settings searchletter should be moved into filters");
		assert.deepEqual(el.settings, {action_var: "nm_action_id"}, "active filter state should not be retained as settings");
	});

	it("provides getValue input and deprecated set_columns compatibility", async() =>
	{
		const el = new Et2Nextmatch();
		(Et2Nextmatch as any)._deprecationWarnings?.clear?.();
		const warn = sinon.stub(console, "warn");
		el.setColumns([
			{key: "title", title: "Title"} as any,
			{key: "owner", title: "Owner"} as any
		]);
		el.applyFilters({
			search: "term",
			col_filter: {owner: "5"}
		}, {reload: false});

		const value = el.value;
		assert.deepEqual(value.selectcols, ["title", "owner"], "value getter should expose visible column keys");
		assert.equal(value.search, "term", "value getter should include active filter state");
		assert.equal(value.col_filter.owner, "5", "value getter should include column filter state");

		assert.deepEqual(el.getValue(), value, "getValue should return the submitted nextmatch value");
		assert.isFalse(warn.called, "getValue should not warn because it implements et2_IInput");

		el.set_columns(["owner"]);
		assert.deepEqual(
			el.value.selectcols,
			["owner"],
			"set_columns should only change visibility on already defined columns"
		);
		assert.isTrue(warn.calledOnce, "deprecated set_columns compatibility method should warn");

		warn.restore();
	});

	it("shows the custom fields column for a favorite that listed the custom fields as columns", async() =>
	{
		const el = new Et2Nextmatch();
		el.setColumns([
			{key: "title", title: "Title"} as any,
			{key: "owner", title: "Owner"} as any,
			{key: "customfields", title: "Custom fields"} as any
		]);
		el.setColumns(["title", "#Ticket", "#select"]);
		assert.deepEqual(el.value.selectcols, ["title", "customfields"], "legacy custom field keys should show the custom fields column");
		el.setColumns(["gone", "also_gone"]);
		assert.deepEqual(el.value.selectcols, ["title", "customfields"], "keys that match no column should leave the columns alone");
	});

	it("reports the custom fields shown, so a favorite can keep them", async() =>
	{
		const el = new Et2Nextmatch();
		el.setColumns([
			{key: "title", title: "Title"} as any,
			{
				key: "customfields", title: "Custom fields",
				header: {getCustomfieldVisibility: () => ({Ticket: true, hidden_one: false, "Big file": true})}
			} as any
		]);
		assert.deepEqual(el.value.selectcols, ["title", "customfields", "#Ticket", "#Big file"]);

		el.setColumns([
			{key: "title", title: "Title"} as any,
			{key: "customfields", title: "Custom fields", hidden: true, header: {getCustomfieldVisibility: () => ({Ticket: true})}} as any
		]);
		assert.deepEqual(el.value.selectcols, ["title"], "custom fields of a column that is not shown are not reported");
	});

	it("shows only the custom fields a favorite listed", async() =>
	{
		const el = new Et2Nextmatch();
		const visibility = sinon.spy();
		el.setColumns([
			{key: "title", title: "Title"} as any,
			{
				key: "customfields", title: "Custom fields",
				header: {setCustomfieldVisibility: visibility, getCustomfieldVisibility: () => ({Ticket: false, "Big file": true, Label: false})}
			} as any
		]);
		el.setColumns(["title", "#Ticket", "#Big file"]);
		assert.isTrue(visibility.calledOnce, "the custom fields column should be told which custom fields to show");
		assert.deepEqual(visibility.firstCall.args[0], {"Ticket": true, "Big file": true});

		visibility.resetHistory();
		el.setColumns(["title", "customfields"]);
		assert.isTrue(visibility.calledOnce, "the custom fields column without any custom field names shows all of them");
		assert.deepEqual(visibility.firstCall.args[0], {"Ticket": true, "Big file": true, Label: true});

		visibility.resetHistory();
		el.setColumns(["title"]);
		assert.isFalse(visibility.called, "a favorite without the custom fields column should leave the custom fields alone");
	});

	/**
	 * Contract under test:
	 * - `setColumns()` updates the live root datagrid, not only Nextmatch's
	 *   submit value/template cache.
	 *
	 * Setup strategy:
	 * - Render a real Et2Nextmatch so the child datagrid exists, then call
	 *   `setColumns()` with a changed visibility state.
	 *
	 * Pass criteria:
	 * - The child datagrid's current `columns` property reflects the hidden flag.
	 */
	it("applies setColumns changes to the rendered datagrid", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;
		const columnEvents : CustomEvent[] = [];
		el.addEventListener("et2-columns-changed", (event : CustomEvent) =>
		{
			columnEvents.push(event);
		});

		el.setColumns([
			{key: "title", title: "Title"} as any,
			{key: "owner", title: "Owner"} as any
		]);
		await el.updateComplete;

		const grid = el.shadowRoot!.querySelector("et2-datagrid") as any;
		assert.deepEqual(
			grid.columns.map((column) => ({key: column.key, hidden: column.hidden === true})),
			[
				{key: "title", hidden: false},
				{key: "owner", hidden: false}
			],
			"initial setColumns call should reach the rendered datagrid"
		);
		assert.equal(columnEvents.length, 1, "initial setColumns call should emit a column-change event");
		assert.deepEqual(
			columnEvents[0].detail.columns.map((column) => column.key),
			["title", "owner"],
			"setColumns event should expose the updated column list"
		);

		el.setColumns(["owner"]);
		await el.updateComplete;
		await grid.updateComplete;

		assert.deepEqual(
			grid.columns.map((column) => ({key: column.key, hidden: column.hidden === true})),
			[
				{key: "title", hidden: true},
				{key: "owner", hidden: false}
			],
			"string setColumns calls should update current datagrid column visibility"
		);
		assert.equal(columnEvents.length, 2, "string setColumns call should emit a column-change event");
		assert.deepEqual(
			columnEvents[1].detail.columns.map((column) => ({key: column.key, hidden: column.hidden === true})),
			[
				{key: "title", hidden: true},
				{key: "owner", hidden: false}
			],
			"string setColumns event should expose the updated column visibility"
		);

		el.remove();
	});

	it("implements et2_IInput so submit value collection includes it", () =>
	{
		const el = new Et2Nextmatch();

		assert.isTrue(et2_implements_registry[et2_IInput](el as any), "Et2Nextmatch should satisfy et2_IInput structurally");
		assert.deepEqual(el.getValue(), el.value, "getValue should provide the submitted nextmatch value");
	});

});

describe("Et2Nextmatch expandable child grid wiring", () =>
{
	/**
	 * Contract under test:
	 * - Nextmatch grids reserve enough leading metadata column width for row expanders.
	 *
	 * Setup strategy:
	 * - Render a minimal nextmatch and inspect the inner datagrid's explicit CSS variable.
	 *
	 * Pass criteria:
	 * - The normal 6px metadata indicator width is lifted to at least Shoelace large spacing.
	 */
	it("widens the meta column for row expanders", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const grid = el.shadowRoot!.querySelector("et2-datagrid") as HTMLElement | null;
		assert.isNotNull(grid, "nextmatch should render an inner datagrid");
		assert.strictEqual(
			grid!.style.getPropertyValue("--meta-column-width"),
			"max(var(--sl-spacing-large), 6px)"
		);

		el.remove();
	});

	it("collapses expanded rows and forgets child-grid column snapshots", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;
		(el as any)._expandedRowIds = new Set(["addressbook::parent-1"]);
		(el as any)._subgridColumnSnapshots.set("addressbook::parent-1", {
			columns: [{key: "title", title: "Title"}]
		});
		const requestUpdate = sinon.spy(el, "requestUpdate");

		const changed = el.collapseExpandedRows();

		assert.isTrue(changed, "collapse should report changed state");
		assert.equal((el as any)._expandedRowIds.size, 0, "expanded row ids should be cleared");
		assert.equal((el as any)._subgridColumnSnapshots.size, 0, "child grid column snapshots should be cleared");
		assert.isTrue(requestUpdate.called, "collapsing expanded rows should schedule a render");

		requestUpdate.resetHistory();
		assert.isFalse(el.collapseExpandedRows(), "empty expansion state should be a no-op");
		assert.isFalse(requestUpdate.called, "no-op collapse should not schedule another render");
		el.remove();
	});

	it("refreshes rows in a rendered expanded child grid", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;
		const datagrid = sinon.stub(el as any, "_datagrid").get(() => ({}));
		(el as any)._dataProvider = {};
		const refresh = sinon.stub().resolves();
		const findChildGrid = sinon.stub(el as any, "_findChildGridForParent").returns({refresh});
		const refreshEvent = sinon.spy();
		el.addEventListener("refresh", refreshEvent);

		const refreshed = await el.refreshChildRows("filemanager::/home/demo/Documents", ["/home/demo/Documents/report.pdf"], "update" as any);

		assert.isTrue(refreshed, "refresh should report that a rendered child grid was refreshed");
		assert.isTrue(findChildGrid.calledOnceWithExactly("filemanager::/home/demo/Documents"), "parent id should be used to find the child grid");
		assert.isTrue(refresh.calledOnceWithExactly(["/home/demo/Documents/report.pdf"], "update"), "child grid should receive requested rows and type");
		assert.isTrue(refreshEvent.calledOnce, "successful child refresh should emit the legacy refresh event");

		findChildGrid.returns(null);
		assert.isFalse(await el.refreshChildRows("missing-parent", ["missing-row"], "update" as any), "missing child grid should be a no-op");
		datagrid.restore();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Expanded nextmatch child content uses the same row template/columns as the parent.
	 * - Child grids hide only their visible header and disable their column chooser.
	 *
	 * Setup strategy:
	 * - Call the private render hook directly with a minimal expanded-row context.
	 * - Render the returned template into a detached container.
	 *
	 * Pass criteria:
	 * - The rendered child datagrid receives the same templateData and columns objects.
	 * - The visible header is configured hidden while the child remains a normal datagrid.
	 */
		it("renders child grids with the same template data and no visible header", async() =>
		{
			const el = new Et2Nextmatch();
			const columns : any[] = [{key: "title", title: "Title"}];
		const fetchPage = sinon.stub().resolves({rows: [], total: 0});
		const createChildProvider = sinon.stub().returns({
			fetchPage,
			getQuerySignature: () => "child-query",
			getDataStorePrefix: () => "addressbook",
			normalizeRowId: (rowId : string | number) => String(rowId ?? ""),
			toProviderRowId: (rowId : string) => rowId,
			refresh: async() => ({rows: [], removedRowIds: []})
		});
		const templateData = {
			rowTemplateId: "infolog.index.rows",
			rowTemplate: null,
			rowTemplateXml: null,
			rowTemplateAttrMap: {},
			loaderTemplate: null,
			columns
		};
		document.body.append(el);
		await el.updateComplete;
		(el as any)._templateData = templateData;
		(el as any)._templateLoading = false;
		(el as any)._dataProvider = {
			createChildProvider,
			toProviderRowId: (rowId : string) => rowId.replace(/^addressbook::/, ""),
			normalizeRowId: (rowId : string | number, ensurePrefix? : boolean) =>
			{
				const normalized = String(rowId ?? "");
				return ensurePrefix && !normalized.startsWith("addressbook::") ? `addressbook::${normalized}` : normalized;
			}
		};

		const container = document.createElement("div");
		document.body.append(container);
		render((el as any)._renderExpandedNextmatchGrid({
			row: {id: "addressbook::parent-1", data: {is_parent: true}},
			rowIndex: 0,
			parentGrid: document.createElement("et2-datagrid"),
			columnSizes: "120px",
			metaColumnWidth: "28px"
		}), container);
		await Promise.resolve();

		const childGrid = container.querySelector("et2-datagrid") as any;
		assert.isNotNull(childGrid, "expanded content should render a child datagrid");
		// This stub bypasses Et2Datagrid's real _fetchPage(), so it does not exercise
		// the post-fetch _reconcileRowRenderState()/_scheduleVirtualizerLayoutSync()
		// block on this specific (Et2Nextmatch-created) embeddedVirtualized child -
		// this test's own contract is template/column/config inheritance, not that.
		// The virtualizer-reflow fix itself is covered directly on embeddedVirtualized
		// grids with a real fetchPage in Et2Datagrid.test.ts (e.g. "shrinks stale
		// embedded spacer height after final total is known", "clears later
		// placeholder extent after final embedded page resolves"); not duplicated
		// here since it would need a much heavier fixture for no additional coverage
		// of the fix itself, only of Et2Nextmatch's wiring to it.
		const reload = sinon.stub(childGrid, "reload").callsFake(async() =>
		{
			await fetchPage(0, childGrid.pageSize);
		});
		await childGrid.updateComplete;
		await Promise.resolve();
		assert.strictEqual(childGrid.templateData, templateData, "child grid should reuse parent template data");
		assert.notStrictEqual(childGrid.columns, columns, "child grid should not share the parent column array");
		assert.deepEqual(
			childGrid.columns.map((column) => ({key: column.key, title: column.title, width: column.width})),
			columns.map((column) => ({key: column.key, title: column.title, width: column.width})),
			"child grid should receive equivalent parent column descriptors"
		);
		childGrid.columns[0].width = "320px";
		assert.notEqual(columns[0].width, "320px", "child column width changes should not mutate parent column descriptors");
		assert.isTrue(childGrid.noVisibleHeader, "child grid should hide only its visible header");
		assert.isTrue(childGrid.noColumnSelection, "child grid should not expose independent column selection");
		assert.isTrue(childGrid.inheritColumnSizes, "child grid should inherit column track sizing from the parent grid");
		assert.isTrue(childGrid.embeddedVirtualized, "child grid should reserve virtualized height inside the parent scrollport");
		assert.isObject(childGrid.expansionConfig, "child grid should receive the recursive expansion config");
		assert.isTrue(
			childGrid.expansionConfig.isExpandable({id: "addressbook::child-parent", data: {is_parent: true}}, 0),
			"child grid should use the same parent-row marker semantics as the root"
		);
		assert.instanceOf(childGrid.expansionConfig.expandedRowIds, Set, "child grid should own controlled expansion state");
		assert.notStrictEqual(
			childGrid.expansionConfig.expandedRowIds,
			(el as any)._expandedRowIds,
			"child grid expansion state should be distinct from root expansion state"
		);
		childGrid.expansionConfig.onExpandedRowIdsChanged(new Set(["addressbook::child-parent"]));
		await el.updateComplete;
		assert.isTrue(
			(el as any)._expandedRowIdsByParent.get("addressbook::parent-1").has("addressbook::child-parent"),
			"child expansion changes should be stored under the child grid's parent row"
		);
		assert.isFalse(
			(el as any)._expandedRowIds.has("addressbook::child-parent"),
			"child expansion changes should not contaminate root expansion state"
		);
		assert.isFalse(childGrid.hasAttribute("auto-height"), "child grid should not use simple auto-height for large child result sets");
		assert.isFalse(childGrid.noColumnPersistence, "child grid should rely on hidden headers for preference suppression");
		assert.isFalse(childGrid.noColumnResize, "child grid should rely on hidden headers for resize suppression");
		assertNoElement(
			childGrid.shadowRoot?.querySelector(".dg-col-resize-handle"),
			"child grid should not expose independent column resizing when its header is hidden"
		);
		assert.isFalse(childGrid.autoActivateFirstRow, "child grid should not create an active row simply by rendering");
		assert.strictEqual(
			childGrid.style.getPropertyValue("--column-sizes"),
			"",
			"child grid should not set its own column track string"
		);
		assert.strictEqual(childGrid.style.getPropertyValue("--meta-column-width"), "6px", "child grid should use a non-expander meta column width");
		assert.isTrue(createChildProvider.calledOnceWithExactly("addressbook::parent-1"), "child provider should be created for the parent row");
		assert.isTrue(reload.calledOnce, "child grid should be asked to reload when opened");
		assert.isTrue(fetchPage.calledOnceWithExactly(0, 50), "child grid should fetch its first page when opened");

		render(null, container);
		container.remove();
		el.remove();
	});

	it("restores recycled child grids from cached row snapshots instead of reloading", async() =>
	{
		const el = new Et2Nextmatch();
		const columns : any[] = [{key: "title", title: "Title"}];
		const fetchPage = sinon.stub().resolves({rows: [], total: 0});
		const createChildProvider = sinon.stub().returns({
			fetchPage,
			getQuerySignature: () => "child-query",
			getDataStorePrefix: () => "addressbook",
			getRowData: (rowId : string) => ({id: rowId, title: rowId}),
			normalizeRowId: (rowId : string | number, ensurePrefix? : boolean) =>
			{
				const normalized = String(rowId ?? "");
				return ensurePrefix && !normalized.startsWith("addressbook::") ? `addressbook::${normalized}` : normalized;
			},
			toProviderRowId: (rowId : string) => rowId.replace(/^addressbook::/, ""),
			refresh: async() => ({rows: [], removedRowIds: []})
		});
		document.body.append(el);
		await el.updateComplete;
		(el as any)._templateData = {
			rowTemplateId: "infolog.index.rows",
			rowTemplate: null,
			rowTemplateXml: null,
			rowTemplateAttrMap: {},
			loaderTemplate: null,
			columns
		};
		(el as any)._templateLoading = false;
		(el as any)._dataProvider = {
			createChildProvider,
			toProviderRowId: (rowId : string) => rowId.replace(/^addressbook::/, ""),
			normalizeRowId: (rowId : string | number, ensurePrefix? : boolean) =>
			{
				const normalized = String(rowId ?? "");
				return ensurePrefix && !normalized.startsWith("addressbook::") ? `addressbook::${normalized}` : normalized;
			}
		};
		(el as any)._childGridRowsSnapshots.set("addressbook::parent-1", {
			rowsByIndex: [{id: "addressbook::child-1"}, {id: "addressbook::child-2"}],
			total: 2,
			displayedRowIds: ["addressbook::child-1", "addressbook::child-2"],
			hasFetchedOnce: true
		});

		const childGrid = document.createElement("et2-datagrid") as any;
		childGrid.parentRowId = "parent-1";
		childGrid.dataProvider = createChildProvider("addressbook::parent-1");
		document.body.append(childGrid);
		const reload = sinon.stub(childGrid, "reload");
		const restore = sinon.spy(childGrid, "restoreRowsSnapshot");
		(el as any)._loadExpandedGrid(childGrid);
		await childGrid.updateComplete;

		assert.isTrue(restore.calledOnce, "recycled child grid should restore its cached rows immediately");
		assert.isTrue(reload.notCalled, "recycled child grid should not clear itself and reload from scratch");
		assert.equal(childGrid.total, 2, "restored child grid should keep its cached total");
		assert.deepEqual(childGrid.rows.map((row) => row.id), ["addressbook::child-1", "addressbook::child-2"]);

		childGrid.remove();
		el.remove();
	});

	it("uses root datagrid column changes for first expanded child grid render", async() =>
	{
		const el = new Et2Nextmatch();
		const originalColumns = [
			{key: "title", title: "Title", width: "100px"},
			{key: "date", title: "Date", width: "1fr"}
		];
		const resizedColumns = [
			{key: "title", title: "Title", width: "260px"},
			{key: "date", title: "Date", width: "1fr"}
		];
		const laterColumns = [
			{key: "title", title: "Title", width: "320px"},
			{key: "date", title: "Date", width: "1fr"}
		];
		const fetchPage = sinon.stub().resolves({rows: [], total: 0});
		const createChildProvider = sinon.stub().returns({
			fetchPage,
			getQuerySignature: () => "child-query",
			getDataStorePrefix: () => "addressbook",
			normalizeRowId: (rowId : string | number) => String(rowId ?? ""),
			toProviderRowId: (rowId : string) => rowId,
			refresh: async() => ({rows: [], removedRowIds: []})
		});
		const templateData = {
			rowTemplateId: "infolog.index.rows",
			rowTemplate: null,
			rowTemplateXml: null,
			rowTemplateAttrMap: {},
			loaderTemplate: null,
			columns: originalColumns
		};
		document.body.append(el);
		await el.updateComplete;
		(el as any)._templateData = templateData;
		(el as any)._templateLoading = false;
		(el as any)._dataProvider = {
			createChildProvider,
			toProviderRowId: (rowId : string) => rowId,
			normalizeRowId: (rowId : string | number) => String(rowId ?? "")
		};
		await el.requestUpdate();
		await el.updateComplete;

		const rootGrid = el.shadowRoot!.querySelector("et2-datagrid") as any;
		rootGrid.dispatchEvent(new CustomEvent("et2-columns-changed", {
			detail: {columns: resizedColumns},
			bubbles: true,
			composed: true
		}));
		await el.updateComplete;
		assert.strictEqual((el as any)._templateData, templateData, "root column sync must not replace templateData and trigger preference reload loops");

		const container = document.createElement("div");
		document.body.append(container);
		render((el as any)._renderExpandedNextmatchGrid({
			row: {id: "addressbook::parent-1", data: {is_parent: true}},
			rowIndex: 0,
			parentGrid: rootGrid,
			columnSizes: "260px 1fr",
			metaColumnWidth: "28px"
		}), container);
		await Promise.resolve();

		const childGrid = container.querySelector("et2-datagrid") as any;
		assert.deepEqual(
			childGrid.columns.map((column) => ({key: column.key, width: column.width})),
			resizedColumns.map((column) => ({key: column.key, width: column.width})),
			"first expanded child grid should use the root datagrid's current resized columns"
		);
		assert.strictEqual(
			childGrid.style.getPropertyValue("--column-sizes"),
			"",
			"first expanded child grid should inherit the root datagrid's current column track"
		);
		assert.isTrue(childGrid.inheritColumnSizes, "child grid should be configured to inherit column track sizing");
		assert.strictEqual(childGrid.style.getPropertyValue("--meta-column-width"), "6px", "child grid should not inherit the parent expander meta width");

		rootGrid.dispatchEvent(new CustomEvent("et2-columns-changed", {
			detail: {columns: laterColumns},
			bubbles: true,
			composed: true
		}));
		await el.updateComplete;
		render((el as any)._renderExpandedNextmatchGrid({
			row: {id: "addressbook::parent-1", data: {is_parent: true}},
			rowIndex: 0,
			parentGrid: rootGrid,
			columnSizes: "320px 1fr",
			metaColumnWidth: "28px"
		}), container);
		await Promise.resolve();

		const rerenderedChildGrid = container.querySelector("et2-datagrid") as any;
		assert.deepEqual(
			rerenderedChildGrid.columns.map((column) => ({key: column.key, width: column.width})),
			resizedColumns.map((column) => ({key: column.key, width: column.width})),
			"existing child grid should keep the column snapshot captured when it was created"
		);
		assert.strictEqual(
			rerenderedChildGrid.style.getPropertyValue("--column-sizes"),
			"",
			"existing child grid should continue inheriting the parent column track"
		);

		render(null, container);
		container.remove();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Nextmatch expansion treats settings.is_parent as the row-data key to evaluate.
	 * - settings.is_parent_value, when set, is compared to that row-data value.
	 * - The normalized row.is_parent boolean remains a fallback for providers that expose only normalized data.
	 */
	it("evaluates expandable rows from nextmatch hierarchy settings", () =>
	{
		const el = new Et2Nextmatch();
		el.settings = {is_parent: "group_count"};
		const config = (el as any)._datagridExpansionConfig();

		assert.isTrue(
			config.isExpandable({id: "group", data: {group_count: 2}}, 0),
			"truthy configured row field should make the row expandable"
		);
		assert.isFalse(
			config.isExpandable({id: "empty-group", data: {group_count: 0, is_parent: true}}, 1),
			"present but empty configured row field should take precedence over normalized fallback"
		);
		el.settings = {is_parent: "node_type", is_parent_value: "folder"};
		assert.isTrue(
			config.isExpandable({id: "folder", data: {node_type: "folder"}}, 2),
			"configured is_parent_value should allow matching rows"
		);
		assert.isFalse(
			config.isExpandable({id: "leaf", data: {node_type: "leaf"}}, 3),
			"configured is_parent_value should reject non-matching rows"
		);
		el.settings = {};
		assert.isTrue(
			config.isExpandable({id: "normalized-parent", data: {is_parent: true}}, 4),
			"normalized true should remain a fallback when no hierarchy field is configured"
		);
	});


	/**
	 * Contract under test:
	 * - Cancelling the Nextmatch print dialog rejects with the legacy
	 *   no-value signal that aborts the framework print sequence.
	 *
	 * Setup strategy:
	 * - Stub the XET dialog completion as Cancel on a rendered Nextmatch.
	 *
	 * Pass criteria:
	 * - beforePrint rejects with `undefined`, rather than an error object the
	 *   framework treats as handled before continuing to browser print.
	 */
	it("aborts the framework print sequence when the print dialog is cancelled", async() =>
	{
		const transform = sinon.stub(Et2Dialog.prototype, "transformAttributes");
		const complete = sinon.stub(Et2Dialog.prototype, "getComplete").resolves([Et2Dialog.CANCEL_BUTTON, {}]);
		const el = new Et2Nextmatch();
		el.setColumns([{key: "name", title: "Name"}]);
		document.body.append(el);
		try
		{
			let rejection : unknown = Symbol("not rejected");
			try
			{
				await el.beforePrint();
			}
			catch(error)
			{
				rejection = error;
			}
			assert.isUndefined(rejection, "cancel should use the framework's undefined rejection signal");
		}
		finally
		{
			complete.restore();
			transform.restore();
			document.querySelectorAll("et2-dialog").forEach((dialog) => dialog.remove());
			el.remove();
		}
	});

	/**
	 * Contract under test:
	 * - `printOptions` prints without asking: no print dialog, the preset columns,
	 *   orientation and row count, and nothing saved as print preference.
	 * - `columns: "all"` includes columns the user has hidden.
	 */
	describe("printOptions", () =>
	{
		let el : Et2Nextmatch;
		let complete : sinon.SinonStub;
		let setPreference : sinon.SinonSpy;

		beforeEach(async() =>
		{
			complete = sinon.stub(Et2Dialog.prototype, "getComplete").resolves([Et2Dialog.CANCEL_BUTTON, {}]);
			// Et2Widget.egw() can hand out window.egw itself rather than what calling it returns
			setPreference = sinon.spy();
			sinon.replace(egwStub, "set_preference", setPreference);
			sinon.replace(<any>window.egw, "set_preference", setPreference);
			(egwStub as any).loading_prompt = (<any>window.egw).loading_prompt = () => {};
			el = new Et2Nextmatch();
			el.setColumns([{key: "name", title: "Name"}, {key: "email", title: "Email", hidden: true}]);
			document.body.append(el);
			await el.updateComplete;
		});

		afterEach(() =>
		{
			el.afterPrint();
			complete.restore();
			sinon.restore();
			delete (egwStub as any).loading_prompt;
			delete (<any>window.egw).loading_prompt;
			document.querySelectorAll("et2-dialog").forEach((dialog) => dialog.remove());
			el.remove();
		});

		const shownColumns = () => (<any>el)._currentColumns.filter((column) => !column.hidden).map((column) => column.key);

		it("prints all columns, without a dialog and without saving preferences", async() =>
		{
			el.printOptions = {columns: "all", rowCount: 100, orientation: "landscape"};
			await el.beforePrint();

			assert.isTrue(complete.notCalled, "the print dialog was shown although printOptions were set");
			assert.isTrue(setPreference.notCalled, "preset print options were saved as print preference");
			assert.sameMembers(shownColumns(), ["name", "email"], "hidden column was not printed");
			assert.isTrue(el.classList.contains("landscape"), "preset orientation was not used");

			el.afterPrint();
			assert.sameMembers(shownColumns(), ["name"], "columns were not restored after printing");
		});

		it("remembers the scroll position before it changes the layout for printing", async() =>
		{
			const grid = <any>(<any>el)._datagrid;
			const remember = sinon.spy(grid, "rememberScrollForPrint");
			const setColumns = sinon.spy(el, "setColumns");
			el.printOptions = {columns: "all", rowCount: 100};
			await el.beforePrint();

			assert.isTrue(remember.calledOnce, "the grid was not told to remember its scroll position");
			assert.isTrue(remember.calledBefore(setColumns), "the scroll position was remembered after the layout was already changed");
		});

		it("prints the given columns in portrait by default", async() =>
		{
			el.printOptions = {columns: ["email"]};
			await el.beforePrint();

			assert.isTrue(complete.notCalled, "the print dialog was shown although printOptions were set");
			assert.sameMembers(shownColumns(), ["email"], "preset columns were not used");
			assert.isTrue(el.classList.contains("portrait"), "default orientation is not portrait");
		});
	});
});
