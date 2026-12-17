/**
 * Reordering the owners of a view by dragging their columns (one day, one column per owner) or
 * their rows (a stack with one row per owner)
 *
 * Contract: Sortable is set up only where reordering makes sense (columns: one day, several
 * owners, not read-only; rows: several rows of one different owner each, not read-only) and taken
 * away with the view.  Dragging a column by its title, or a row by its owner's name, to another
 * place dispatches `et2-reorder` with the owners in their new order; the view keeps rendering its
 * old order (the DOM is put back) until its owners change.  Such a drag is not an event drag: the
 * egw_action drag and drop of the view does not see it.
 *
 * Why it matters: users arrange the columns and rows of their colleagues by dragging them; the
 * order is kept in the calendar's state, which only the application changes.
 *
 * Setup: calendarViewHarness; HTML drag events as the browser sends them in Sortable's native
 * mode (pointerdown on the handle, dragstart on the item, dragover on the way, drop, dragend).
 */
import {assert, fixture, html} from "@open-wc/testing";
import {frames, resetHarness, stubEgw, unstubEgw} from "./calendarViewHarness";
import {deepElementAt, linkRegistry, mouse, patchEgw, pointer, tick, titlePoint} from "./calendarInteractionHarness";
import "../CalendarTimegrid/CalendarTimegrid";
import "../CalendarStack/CalendarStack";
import type {CalendarTimegrid} from "../CalendarTimegrid/CalendarTimegrid";
import type {CalendarStack} from "../CalendarStack/CalendarStack";
import type {CalendarReorderDetail} from "../CalendarView/CalendarView";

const DAY = "20261215";

/** Drag an element by a point of its handle to a point, the way Sortable's native mode sees it */
async function sortDrag(item : HTMLElement, from : { x : number, y : number }, to : { x : number, y : number })
{
	const transfer = new DataTransfer();
	const opts = (p, buttons = 1) => ({bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, buttons, dataTransfer: transfer});
	const handle = deepElementAt(from.x, from.y);
	pointer("pointerdown", from, {target: handle});
	mouse("mousedown", from, handle);
	await tick();
	const start = new DragEvent("dragstart", opts(from));
	item.dispatchEvent(start);
	await tick(5);
	// Slowly, Sortable does not swap while it animates the last swap
	for(let i = 1; i <= 10; i++)
	{
		const p = {x: from.x + (to.x - from.x) * i / 10, y: from.y + (to.y - from.y) * i / 10};
		deepElementAt(p.x, p.y).dispatchEvent(new DragEvent("dragover", opts(p)));
		await tick(40);
	}
	deepElementAt(to.x, to.y).dispatchEvent(new DragEvent("drop", opts(to, 0)));
	item.dispatchEvent(new DragEvent("dragend", opts(to, 0)));
	await tick(5);
	return start;
}

function reorders(view : HTMLElement) : CalendarReorderDetail[]
{
	const list = [];
	view.addEventListener("et2-reorder", (e : CustomEvent) => list.push(e.detail));
	return list;
}

describe("calendar views: reordering owners", () =>
{
	let restoreEgw : () => void;
	before(async() =>
	{
		await stubEgw();
		restoreEgw = await patchEgw({link_get_registry: linkRegistry});
	});
	after(() =>
	{
		restoreEgw();
		unstubEgw();
	});
	beforeEach(() => resetHarness());

	describe("columns of a day", () =>
	{
		async function timegrid(owner : string[], props : any = {}) : Promise<CalendarTimegrid>
		{
			const container = await fixture<HTMLElement>(html`
				<div style="display: flex; flex-direction: column; width: 48em; height: 30em">
					<calendar-timegrid .id=${"tg"} .owner=${owner} .startDate=${DAY} .endDate=${props.end ?? DAY}
									   .granularity=${30} ?readonly=${!!props.readonly}></calendar-timegrid>
				</div>`);
			const grid = container.querySelector("calendar-timegrid");
			await grid.updateComplete;
			await frames(2);
			return grid;
		}
		const sortable = (grid : CalendarTimegrid) => !!(<any>grid)._sortColumns.active;

		it("are sortable only for one day with several owners, and not read-only; not after removal", async() =>
		{
			const grid = await timegrid(["5", "6", "7"]);
			assert.isTrue(sortable(grid));
			assert.isFalse(sortable(await timegrid(["5"])), "one owner");
			assert.isFalse(sortable(await timegrid(["5", "6"], {end: "20261216"})), "two days");
			assert.isFalse(sortable(await timegrid(["5", "6"], {readonly: true})), "read-only");
			grid.remove();
			assert.isFalse(sortable(grid), "still set up after removal");
		});

		it("dragging the first column by its title behind the last asks for the new order, the view keeps its own", async() =>
		{
			const grid = await timegrid(["5", "6", "7"]);
			const list = reorders(grid);
			const [first, , last] = grid.dayColumns;
			const from = titlePoint(first);
			const lastRect = last.getBoundingClientRect();
			const to = {x: lastRect.right - 5, y: from.y};
			const start = await sortDrag(first, from, to);
			assert.isFalse(start.defaultPrevented, "drag not started");
			assert.strictEqual(list.length, 1, "no reorder");
			assert.strictEqual(list[0].kind, "columns");
			assert.deepEqual(list[0].owner, ["6", "7", "5"]);
			assert.deepEqual(list[0].item, ["5"]);
			assert.strictEqual(list[0].oldIndex, 0);
			assert.strictEqual(list[0].newIndex, 2);
			assert.deepEqual(grid.dayColumns.map(c => c.owner[0]), ["5", "6", "7"], "DOM order changed");
			assert.deepEqual(grid.dayColumns.map(c => c.style.getPropertyValue("grid-column")), ["2", "3", "4"], "columns not put back");
			assert.isNull((<any>window).__egwActionDnDState?.draggedNode ?? null, "seen as an event drag");
		});

		it("a column dropped where it was asks for nothing", async() =>
		{
			const grid = await timegrid(["5", "6"]);
			const list = reorders(grid);
			const from = titlePoint(grid.dayColumns[0]);
			await sortDrag(grid.dayColumns[0], from, {x: from.x + 3, y: from.y});
			assert.strictEqual(list.length, 0);
		});
	});

	describe("rows of a stack", () =>
	{
		async function stack(rows : any[], props : any = {}) : Promise<CalendarStack>
		{
			const container = await fixture<HTMLElement>(html`
				<div style="display: flex; flex-direction: column; width: 48em; height: 30em">
					<calendar-stack .id=${"st"} .value=${rows} .granularity=${30} ?readonly=${!!props.readonly}
									style="flex: 1 1 auto"></calendar-stack>
				</div>`);
			const element = container.querySelector("calendar-stack");
			await element.updateComplete;
			await frames(3);
			return element;
		}
		const row = (owner : string) => ({id: "row" + owner, start_date: DAY, end_date: "20261216", owner});
		const sortable = (element : CalendarStack) => !!(<any>element)._sortRows.active;

		it("are sortable only with one different owner per row, and not read-only", async() =>
		{
			assert.isTrue(sortable(await stack([row("5"), row("6"), row("7")])));
			assert.isFalse(sortable(await stack([row("5")])), "one row");
			assert.isFalse(sortable(await stack([row("5"), {...row("6"), owner: ["6", "7"]}])), "row of two owners");
			assert.isFalse(sortable(await stack([row("5"), {...row("6"), id: "again", owner: "5"}])), "same owner twice");
			assert.isFalse(sortable(await stack([row("5"), row("6")], {readonly: true})), "read-only");
			const element = await stack([row("5"), row("6")]);
			element.remove();
			assert.isFalse(sortable(element), "still set up after removal");
		});

		it("dragging the second row by its owner's name to the top asks for the new order", async() =>
		{
			const element = await stack([row("5"), row("6")]);
			const list = reorders(element);
			const grids = element.timegrids;
			const owner = grids[1].shadowRoot.querySelector(".timegrid__owner").getBoundingClientRect();
			const from = {x: owner.left + owner.width / 2, y: owner.top + 8};
			assert.isBelow(from.y, window.innerHeight, "row not on screen");
			const top = grids[0].getBoundingClientRect();
			await sortDrag(grids[1], from, {x: from.x, y: top.top + 3});
			assert.strictEqual(list.length, 1, "no reorder");
			assert.strictEqual(list[0].kind, "rows");
			assert.deepEqual(list[0].owner, ["6", "5"]);
			assert.deepEqual(list[0].item, ["6"]);
			assert.strictEqual(list[0].oldIndex, 1);
			assert.strictEqual(list[0].newIndex, 0);
			assert.deepEqual(element.timegrids.map(g => g.owner[0]), ["5", "6"], "DOM order changed");
			assert.isNull((<any>window).__egwActionDnDState?.draggedNode ?? null, "seen as an event drag");
		});
	});
});
