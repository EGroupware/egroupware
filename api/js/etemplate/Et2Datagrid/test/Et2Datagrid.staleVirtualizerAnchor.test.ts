import {assert} from "@open-wc/testing";
import {virtualizerRef} from "@lit-labs/virtualizer/virtualize.js";
import {Et2Datagrid} from "../Et2Datagrid";

/**
 * Contract under test: a scroll of the grid's body leaves no layout anchor from before the scroll
 * behind in the virtualizer.
 *
 * Why it matters: a flow layout keeps its anchor row across layout passes while the rendered
 * range still changes. After a jump (dragging the scrollbar to the end) a kept anchor is outside
 * the new viewport; the layout then moves its own scroll position back towards it and asks for a
 * scroll correction that never reaches the body. The layout is left with another scroll position
 * than the body has, and the last rows of a long list are never rendered or requested.
 *
 * Setup strategy: a real, laid-out grid with variable row heights (the flow layout) and more rows
 * than fit, so its body scrolls. An anchor is planted in the layout, as an unfinished layout pass
 * leaves one, and the body is scrolled to its middle (at the very end the grid pins the last
 * row, which sets an anchor of its own).
 *
 * Pass criteria: when the scroll event has been handled, the planted anchor is no longer the
 * layout's anchor (the virtualizer may have chosen a new one in the range that is visible now).
 */

const egw = {
	debug: () => {},
	lang: (label : string) => label,
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	preference: () => null,
	set_preference: () => {},
	app_name: () => "addressbook",
	link: (url : string) => url
};
// @ts-ignore
window.egw = function() { return egw; } as any;
Object.assign(window.egw, egw);

// A subclass under its own tag, which also keeps the Et2Datagrid import a runtime one.
class VirtualizerScrollerDatagrid extends Et2Datagrid {}
customElements.define("test-virtualizer-scroller-datagrid", <CustomElementConstructor><unknown>VirtualizerScrollerDatagrid);

function makeDataProvider(prefix = "addressbook")
{
	return {
		fetchPage: async() => ({rows: [], total: 0}),
		getDataStorePrefix: () => prefix,
		normalizeRowId: (rowId : string | number) => String(rowId ?? ""),
		toProviderRowId: (rowId : string) => rowId.replace(new RegExp(`^${prefix}::`), ""),
		refresh: async() => ({rows: [], removedRowIds: []})
	};
}

function wait(ms : number) : Promise<void>
{
	return new Promise(resolve => setTimeout(resolve, ms));
}

describe("Et2Datagrid drops a stale virtualizer anchor", function()
{
	this.timeout(10000);

	let host : HTMLElement;
	let restoreOnError : () => void;

	// Laying out a viewport of rows can trip the browser's "ResizeObserver loop completed with
	// undelivered notifications", which mocha's global handler would report as a failure.
	before(() =>
	{
		const previous = window.onerror;
		window.onerror = function(message, ...rest)
		{
			if(String(message ?? "").includes("ResizeObserver loop"))
			{
				return true;
			}
			return previous ? (<any>previous).call(this, message, ...rest) : false;
		};
		restoreOnError = () => { window.onerror = previous; };
	});
	after(() => restoreOnError());

	afterEach(() => host?.remove());

	async function mountGrid() : Promise<Et2Datagrid>
	{
		host = document.createElement("div");
		host.style.width = "600px";
		host.style.height = "300px";
		document.body.appendChild(host);

		const grid = <Et2Datagrid>document.createElement("test-virtualizer-scroller-datagrid");
		(<any>grid).dataProvider = makeDataProvider();
		grid.columns = [{key: "label", title: "Label", width: "1fr"}] as any;
		const rows = Array.from({length: 200}, (_v, i) => ({id: `row-${i}`, label: `Row ${i}`}));
		(<any>grid).setInitialRows(rows);
		grid.total = rows.length;
		host.appendChild(grid);
		await grid.updateComplete;
		await wait(300);
		return grid;
	}

	it("drops a layout anchor when the body is scrolled", async function()
	{
		const grid = await mountGrid();
		const body = <HTMLElement>(<any>grid)._body;
		const layout = (<any>grid)._rowsBody[virtualizerRef]._layout;
		assert.property(layout, "_anchorIdx", "precondition: the flow layout keeps an anchor");

		// what an unfinished layout pass leaves behind
		layout._anchorIdx = 3;
		layout._anchorPos = 90;
		let anchorAtScroll : unknown = "no scroll event";
		// added after the grid's own listener, so it sees what that left
		body.addEventListener("scroll", () => anchorAtScroll = layout._anchorIdx, {once: true});
		body.scrollTop = Math.round((body.scrollHeight - body.clientHeight) / 2);
		await wait(200);

		// the virtualizer may already have picked a new anchor inside the range now visible
		assert.notStrictEqual(anchorAtScroll, "no scroll event", "precondition: the body scrolled");
		assert.notStrictEqual(anchorAtScroll, 3, "the anchor from before the scroll was still set after the body scrolled");
	});
});
