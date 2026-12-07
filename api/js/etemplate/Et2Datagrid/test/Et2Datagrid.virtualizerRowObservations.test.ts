import {assert} from "@open-wc/testing";
import {Et2Datagrid} from "../Et2Datagrid";

/**
 * Contract under test:
 * - Rows that have left the virtualizer's host are unobserved by the virtualizer's row
 *   ResizeObserver once the batch of observe() calls that follows their removal has run.
 * - Rows still in the host stay observed.
 * - Rows the observer already watched when it was wrapped are covered too, as is an observer the
 *   virtualizer builds anew when it reconnects.
 * - Re-applying the wrapper on every render does not stack wrappers.
 *
 * Why it matters: @lit-labs/virtualizer observes every row it lays out and never unobserves one.
 * In Firefox an observation keeps its target alive, so a long-lived grid (the mail list in an
 * EGroupware main window that stays open for days) kept every row it ever rendered - all its
 * widgets included - and grew to gigabytes of detached DOM.
 *
 * Setup strategy:
 * - The grid is left unconnected, with a stub standing in for the live virtualizer: a real host
 *   element (so rows really are, or are not, its children) and a recording observer in place of
 *   the virtualizer's ResizeObserver. That keeps the test out of the virtualizer's own layout
 *   timing (see TestTimingNotes.md) and lets it see exactly which targets get unobserved.
 *
 * Pass criteria:
 * - After rows are replaced and the new ones observed, the replaced rows - and only those - are
 *   unobserved, once each.
 */

type RecordingObserver = {
	observed : Set<Element>,
	unobserved : Element[],
	observe : (target : Element) => void,
	unobserve : (target : Element) => void
};

function createRecordingObserver() : RecordingObserver
{
	const observer : RecordingObserver = {
		observed: new Set(),
		unobserved: [],
		observe(target : Element) { observer.observed.add(target); },
		unobserve(target : Element) { observer.observed.delete(target); observer.unobserved.push(target); }
	};
	return observer;
}

function createGridWithVirtualizerStub()
{
	const host = document.createElement("tbody");
	const virtualizer = {_hostElement: host, _childrenRO: createRecordingObserver()};
	const grid = new Et2Datagrid();
	Object.defineProperty(grid, "_virtualize", {get: () => virtualizer, configurable: true});
	return {grid, host, virtualizer};
}

/** Append rows to the host and observe them, as the virtualizer's DOM update does. */
function renderRows(host : HTMLElement, observer : RecordingObserver, count : number) : HTMLElement[]
{
	const rows = Array.from({length: count}, () => host.appendChild(document.createElement("tr")));
	Array.from(host.children).forEach((row) => observer.observe(row));
	return rows;
}

const afterMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("Et2Datagrid unobserves rows that left the virtualizer", () =>
{
	it("unobserves replaced rows and keeps the current ones observed", async() =>
	{
		const {grid, host, virtualizer} = createGridWithVirtualizerStub();
		const observer = virtualizer._childrenRO;
		(<any>grid)._unobserveRemovedVirtualizerRows();

		const oldRows = renderRows(host, observer, 3);
		await afterMicrotasks();
		oldRows.forEach((row) => row.remove());
		const newRows = renderRows(host, observer, 2);
		await afterMicrotasks();

		assert.sameMembers(observer.unobserved, oldRows, "every replaced row must be released by the observer");
		assert.sameMembers(Array.from(observer.observed), newRows, "rows still in the grid must stay observed");
	});

	it("covers rows that were already observed when the wrapper was installed", async() =>
	{
		const {grid, host, virtualizer} = createGridWithVirtualizerStub();
		const observer = virtualizer._childrenRO;
		const earlyRows = renderRows(host, observer, 2);

		(<any>grid)._unobserveRemovedVirtualizerRows();
		earlyRows.forEach((row) => row.remove());
		renderRows(host, observer, 1);
		await afterMicrotasks();

		assert.sameMembers(observer.unobserved, earlyRows, "rows observed before the first render after connect must not be missed");
	});

	it("wraps the new observer a reconnected virtualizer builds", async() =>
	{
		const {grid, host, virtualizer} = createGridWithVirtualizerStub();
		(<any>grid)._unobserveRemovedVirtualizerRows();
		virtualizer._childrenRO = createRecordingObserver();
		const observer = virtualizer._childrenRO;

		(<any>grid)._unobserveRemovedVirtualizerRows();
		const oldRows = renderRows(host, observer, 2);
		await afterMicrotasks();
		oldRows.forEach((row) => row.remove());
		renderRows(host, observer, 1);
		await afterMicrotasks();

		assert.sameMembers(observer.unobserved, oldRows, "the reconnected virtualizer's observer must be covered as well");
	});

	it("does not stack wrappers when applied again", async() =>
	{
		const {grid, host, virtualizer} = createGridWithVirtualizerStub();
		const observer = virtualizer._childrenRO;
		// updated() applies this on every render, so re-application is the normal case
		(<any>grid)._unobserveRemovedVirtualizerRows();
		(<any>grid)._unobserveRemovedVirtualizerRows();

		const oldRows = renderRows(host, observer, 2);
		await afterMicrotasks();
		oldRows.forEach((row) => row.remove());
		renderRows(host, observer, 1);
		await afterMicrotasks();

		assert.equal(observer.unobserved.length, oldRows.length, "each replaced row must be unobserved exactly once");
	});
});
