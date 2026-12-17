/**
 * calendar-stack, the rows of time grids of a view
 *
 * Contract: the stack shows one calendar-timegrid per row of `value`, keyed by row id (a row that
 * stays keeps its element and its scroll position, also when it moves), passes its settings to
 * every row, and chooses for all rows together: fit while every row gets the height of its header
 * plus four fifths of a line per working time row, else fixed (the stack scrolls) - without flipping back and
 * forth - and never fixed in list mode.  Changes from a row reach the stack's onchange /
 * oneventChange with the row as widget.
 *
 * Why it matters: month and multi-week views are stacks of week rows, owner views stacks of owner
 * rows; rows too small to read, or a view that jumps between modes, make them unusable.
 *
 * Setup: calendarViewHarness (stand-in egw, user 5, working day 9 - 17).  The stack is rendered
 * in a container of a fixed size.
 */
import {assert, fixture, html} from "@open-wc/testing";
import {addDays, CURRENT_USER, dataStore, daywiseId, event, frames, resetHarness, stubEgw, unstubEgw, until} from "./calendarViewHarness";
import {CalendarStack, CalendarStackRow} from "../CalendarStack/CalendarStack";

const MONDAY = "20261214";

/** Rows of weeks from MONDAY */
const weeks = (count : number) : CalendarStackRow[] => Array.from({length: count}, (_, i) => ({
	id: "week" + i,
	start_date: addDays(MONDAY, 7 * i),
	end_date: addDays(MONDAY, 7 * i + 6),
	owner: CURRENT_USER
}));

async function stack(rows : CalendarStackRow[], props : any = {}, size = "width: 60em; height: 40em") : Promise<CalendarStack>
{
	const container = await fixture<HTMLElement>(html`
		<div style="display: flex; flex-direction: column; ${size}">
			<calendar-stack .id=${"view"} .value=${rows} .owner=${CURRENT_USER}
							.granularity=${props.granularity ?? 30}
							.showWeekend=${props.showWeekend ?? true}
							?hide-day-titles=${!!props.hideDayTitles}
			></calendar-stack>
		</div>`);
	const view = container.querySelector("calendar-stack");
	await view.updateComplete;
	await Promise.all(view.timegrids.map(t => t.updateComplete));
	await frames(3);
	return view;
}

/** Count changes of `fixed` over some frames */
async function flips(view : CalendarStack, count = 10) : Promise<number>
{
	let changes = 0;
	let last = view.fixed;
	for(let i = 0; i < count; i++)
	{
		await frames(1);
		if(view.fixed !== last)
		{
			changes++;
			last = view.fixed;
		}
	}
	return changes;
}

describe("calendar-stack", () =>
{
	before(async() => await stubEgw());
	after(() => unstubEgw());
	beforeEach(() => resetHarness());

	it("is the custom element calendar-stack", () =>
	{
		assert.strictEqual(customElements.get("calendar-stack"), CalendarStack);
	});

	it("shows one time grid per row, with the row's id, range and owner", async() =>
	{
		const view = await stack(weeks(2));
		assert.deepEqual(view.timegrids.map(t => t.id), ["week0", "week1"]);
		assert.deepEqual(view.timegrids.map(t => t.dayColumns[0].dataset.date), [MONDAY, addDays(MONDAY, 7)]);
		assert.isTrue(view.timegrids.every(t => t.rowCount === 2));
	});

	it("set_value() takes a list or an object of rows and leaves out what is not a row", async() =>
	{
		const view = await stack([]);
		view.set_value(<any>{1: weeks(1)[0], 2: null, 3: {start_date: MONDAY}, 4: weeks(2)[1]});
		await view.updateComplete;
		assert.deepEqual(view.timegrids.map(t => t.id), ["week0", "week1"]);
	});

	it("shows a row given as days with their events and no range (as the home portlets send it)", async() =>
	{
		const view = await stack([]);
		const a = event("A", MONDAY, "09:00", "10:00");
		const b = event("B", addDays(MONDAY, 2), "11:00", "12:00");
		const days = {id: "portlet", owner: CURRENT_USER, [MONDAY]: [a], [addDays(MONDAY, 1)]: [], [addDays(MONDAY, 2)]: [b]};
		view.set_value(<any>{0: days});
		await view.updateComplete;
		await until(() => view.timegrids[0]?.dayColumns.length === 3 &&
			view.timegrids[0].dayColumns.filter(c => c.shadowRoot?.querySelector("calendar-event")).length === 2);
		const grid = view.timegrids[0];
		assert.deepEqual(grid.dayColumns.map(c => c.dataset.date), [MONDAY, addDays(MONDAY, 1), addDays(MONDAY, 2)]);
		assert.deepEqual(dataStore.get(daywiseId(addDays(MONDAY, 2))), [b.row_id]);
		const title = (i : number) => (<any>grid.dayColumns[i].shadowRoot.querySelector("calendar-event"))?.value?.title;
		assert.deepEqual([title(0), title(2)], ["A", "B"]);

		// The stack renders again (eg. a setting changed): the row keeps its range
		view.granularity = 15;
		await view.updateComplete;
		await grid.updateComplete;
		assert.deepEqual(grid.dayColumns.map(c => c.dataset.date), [MONDAY, addDays(MONDAY, 1), addDays(MONDAY, 2)]);
	});

	it("passes granularity and weekend to every row", async() =>
	{
		const view = await stack(weeks(2));
		view.granularity = 15;
		view.showWeekend = false;
		await view.updateComplete;
		await Promise.all(view.timegrids.map(t => t.updateComplete));
		assert.isTrue(view.timegrids.every(t => t.granularity === 15 && t.dayColumns.length === 5));
	});

	it("keeps a row's element and scroll position when the rows are reordered, and changes only what changed", async() =>
	{
		const rows = weeks(3);
		// High enough for three rows to fit, so they scroll inside
		const view = await stack(rows, {}, "width: 60em; height: 100em");
		assert.isFalse(view.fixed);
		const before = new Map(view.timegrids.map(t => [t.id, t]));
		const days = new Map(view.timegrids.map(t => [t.id, t.dayColumns[0]]));
		view.timegrids[2].scrollToMinute(13 * 60);
		const top = view.timegrids[2].scrollElement.scrollTop;
		assert.isAbove(top, 0);

		view.value = [rows[2], rows[0], weeks(4)[3]];
		await view.updateComplete;
		await frames(2);
		const after = view.timegrids;
		assert.deepEqual(after.map(t => t.id), ["week2", "week0", "week3"]);
		assert.isTrue(after[0] === before.get("week2"), "week2 kept its element");
		assert.isTrue(after[1] === before.get("week0"), "week0 kept its element");
		assert.isTrue(after[0].dayColumns[0] === days.get("week2"), "and its day columns");
		assert.isFalse(before.get("week1").isConnected, "week1 is gone");
		assert.approximately(after[0].scrollElement.scrollTop, top, 1);
	});

	describe("fit or fixed", () =>
	{
		it("fit: one row in a high container, every row an equal share", async() =>
		{
			const view = await stack(weeks(1));
			assert.isFalse(view.fixed);
			assert.isFalse(view.hasAttribute("fixed"));
			const view2 = await stack(weeks(2), {}, "width: 60em; height: 80em");
			assert.isFalse(view2.fixed);
			const [a, b] = view2.timegrids.map(t => t.getBoundingClientRect().height);
			assert.approximately(a, b, 1);
		});

		it("a range moved by a week is scrolled to the week that came in, at its start or its end", async() =>
		{
			// Far from today, so today is never what is scrolled to
			const from = (first : number) : CalendarStackRow[] => Array.from({length: 5}, (_, i) => ({
				id: "week" + (first + i),
				start_date: addDays("20250106", 7 * (first + i)),
				end_date: addDays("20250106", 7 * (first + i) + 6),
				owner: CURRENT_USER
			}));
			const settle = async(view : CalendarStack) =>
			{
				await view.updateComplete;
				await Promise.all(view.timegrids.map(t => t.updateComplete));
				await frames(3);
			};
			const view = await stack(from(1));
			await settle(view);
			const rows = view.rowsElement;
			assert.isAbove(rows.scrollHeight, rows.clientHeight, "the rows do not scroll");
			rows.scrollTop = Math.round((rows.scrollHeight - rows.clientHeight) / 2);

			view.value = from(0);
			await settle(view);
			assert.strictEqual(rows.scrollTop, 0, "the earlier week is not shown");

			view.value = from(1);
			await settle(view);
			assert.approximately(rows.scrollTop, rows.scrollHeight - rows.clientHeight, 1, "the later week is not shown");

			rows.scrollTop = 40;
			view.value = from(20);
			await settle(view);
			assert.strictEqual(rows.scrollTop, 0, "another range does not start at its top");
		});

		it("fixed: several rows that do not fit tip the stack to fixed, it scrolls, every row shows the working hours", async() =>
		{
			const view = await stack(weeks(5));
			assert.isTrue(view.fixed);
			assert.isTrue(view.hasAttribute("fixed"));
			assert.isTrue(view.timegrids.every(t => t.fixed));
			const rows = view.rowsElement;
			assert.strictEqual(getComputedStyle(rows).overflowY, "auto");
			assert.isAbove(rows.scrollHeight, rows.clientHeight);
			for(const timegrid of view.timegrids)
			{
				assert.isAtLeast(timegrid.getBoundingClientRect().height + 1, timegrid.neededHeight);
			}
		});

		it("does not flip between fit and fixed once chosen", async() =>
		{
			const view = await stack(weeks(5));
			assert.strictEqual(await flips(view), 0);
			const fit = await stack(weeks(1));
			assert.strictEqual(await flips(fit), 0);
		});

		it("goes back to fit when the container grows enough, and to fixed when it shrinks", async() =>
		{
			const view = await stack(weeks(2), {}, "width: 60em; height: 15em");
			assert.isTrue(view.fixed);
			(<HTMLElement>view.parentElement).style.height = "120em";
			assert.isTrue(await until(() => !view.fixed));
			(<HTMLElement>view.parentElement).style.height = "15em";
			assert.isTrue(await until(() => view.fixed));
		});

		it("rows that almost fit are squeezed, not cut and scrolled by a little", async() =>
		{
			const view = await stack(weeks(2), {}, "width: 60em; height: 120em");
			const container = <HTMLElement>view.parentElement;
			const rows = view.rowsElement;
			const needed = view.timegrids.reduce((sum, timegrid) => sum + timegrid.neededHeight, 0);

			// A little less than a full line per time row: still every row's whole day, nothing to scroll
			container.style.height = (needed * 0.95) + "px";
			await frames(5);
			assert.isFalse(view.fixed, "squeezed");
			assert.isAtMost(rows.scrollHeight, rows.clientHeight);

			// Much less: cut to the working hours, and clearly more than the stack shows
			container.style.height = (needed * 0.6) + "px";
			assert.isTrue(await until(() => view.fixed));
			await frames(3);
			assert.isAbove(rows.scrollHeight - rows.clientHeight, view.timegrids[0].lineHeight * 4);
		});

		it("list mode: never fixed", async() =>
		{
			const view = await stack(weeks(6), {granularity: 0});
			assert.isFalse(view.fixed);
			assert.isTrue(view.timegrids.every(t => t.list && !t.fixed));
		});

		it("printing: a row that fits is fixed while the page is printed, and fits again after", async() =>
		{
			const view = await stack(weeks(1));
			assert.isFalse(view.fixed);
			// The browser's own print
			window.dispatchEvent(new Event("beforeprint"));
			await view.updateComplete;
			assert.isTrue(view.fixed, "not fixed for print");
			await Promise.all(view.timegrids.map(t => t.updateComplete));
			assert.isTrue(view.timegrids.every(t => t.fixed), "row not fixed for print");
			window.dispatchEvent(new Event("afterprint"));
			await view.updateComplete;
			assert.isFalse(view.fixed, "still fixed after print");
			// eTemplate's print
			await view.beforePrint();
			assert.isTrue(view.timegrids.every(t => t.fixed));
			view.afterPrint();
			await view.updateComplete;
			assert.isFalse(view.fixed);

			// A list has no working hours to cut to
			const list = await stack(weeks(1), {granularity: 0});
			window.dispatchEvent(new Event("beforeprint"));
			await list.updateComplete;
			assert.isFalse(list.fixed);
			window.dispatchEvent(new Event("afterprint"));
		});

		it("chooses nothing while hidden, and chooses once it is shown", async() =>
		{
			const container = await fixture<HTMLElement>(html`
				<div style="display: none; flex-direction: column; width: 60em; height: 40em">
					<calendar-stack .value=${weeks(5)}></calendar-stack>
				</div>`);
			const view = container.querySelector("calendar-stack");
			await view.updateComplete;
			await frames(3);
			assert.isFalse(view.fixed);
			container.style.display = "flex";
			assert.isTrue(await until(() => view.fixed));
		});
	});

	it("hides the day titles of rows after the first when asked", async() =>
	{
		const view = await stack(weeks(2), {hideDayTitles: true});
		assert.deepEqual(view.timegrids.map(t => t.hideDayTitles), [false, true]);
		assert.isTrue(view.timegrids[1].dayColumns.every(c => c.hasAttribute("no-title")));
	});

	it("calls onchange with the row a change came from as widget", async() =>
	{
		const view = await stack(weeks(2));
		let args = null;
		view.onchange = (event, widget) => { args = [event.detail, widget]; };
		(<HTMLElement>view.timegrids[1].shadowRoot.querySelector(".timegrid__corner")).click();
		assert.strictEqual(args[0].view, "week");
		assert.isTrue(args[1] === view.timegrids[1], "the row is the widget");
	});

	it("calls oneventChange with the event element and the button", async() =>
	{
		const view = await stack(weeks(1));
		let args = null;
		view.oneventChange = (event, widget, button) => { args = [widget, button]; };
		const day = view.timegrids[0].dayColumns[0];
		day.dispatchEvent(new CustomEvent("et2-event-change", {bubbles: true, composed: true, detail: {button: "save"}}));
		assert.strictEqual(args[1], "save");
	});

	it("lets go of its container when disconnected and sizes itself in the new one when connected again", async() =>
	{
		// Three rows that fit in a high container
		const view = await stack(weeks(3), {}, "width: 60em; height: 100em");
		assert.isFalse(view.fixed);
		const parent = view.parentElement;
		view.remove();
		const small = document.createElement("div");
		small.style.cssText = "display: flex; flex-direction: column; width: 60em; height: 20em";
		document.body.append(small);
		try
		{
			small.append(view);
			await until(() => view.fixed);
			assert.isTrue(view.fixed, "too small there: fixed");
			parent.append(view);
			await until(() => !view.fixed);
			assert.isFalse(view.fixed, "back in the high container: fit");
		}
		finally
		{
			small.remove();
		}
	});

});
