/**
 * Asking for a new event in a time grid: click, press and drag, all-day area, list
 *
 * Contract: a click on empty time dispatches `et2-event-create` for that slot with the default
 * length, a press dragged up or down the day for the dragged range (at least one slot), a click
 * in the all-day area for a non-blocking whole-day event, in a list for the day at the start of
 * the working day; the owner is the column's.  The marker shows the slot under the mouse and the
 * dragged range.  Nothing is asked from an event, a title, with another button, in a read-only
 * view, by the second click of a double click, or after Escape.  Unless cancelled, the view opens
 * the add dialog (app.calendar.add) with the parameters it takes.  The listeners go with the view.
 *
 * Why it matters: creating events by clicking and dragging on the grid is the most used way to
 * add an appointment.
 *
 * Setup: calendarViewHarness (user 5, working day 9 - 17, granularity 30), a single day
 * 2026-12-15 in a container of fixed size; points from the day columns' geometry, events are real
 * PointerEvent / MouseEvent sequences on the element under the point.
 */
import {assert, fixture, html} from "@open-wc/testing";
import {CURRENT_USER, event, frames, prefs, resetHarness, store, stubEgw, unstubEgw, until} from "./calendarViewHarness";
import {allDayPoint, click, eventPoint, mouse, pointer, pointerDrag, timePoint, titlePoint} from "./calendarInteractionHarness";
import "../CalendarTimegrid/CalendarTimegrid";
import type {CalendarTimegrid} from "../CalendarTimegrid/CalendarTimegrid";
import type {CalendarEventCreateDetail} from "../CalendarView/CalendarView";
import type {CalendarEvent} from "../CalendarEvent/CalendarEvent";

const DAY = "20261215";

async function timegrid(props : any = {}) : Promise<CalendarTimegrid>
{
	const container = await fixture<HTMLElement>(html`
		<div style="display: flex; flex-direction: column; width: 48em; height: 35em">
			<calendar-timegrid
					.id=${"tg"}
					.owner=${props.owner ?? CURRENT_USER}
					.startDate=${props.start ?? DAY}
					.endDate=${props.end ?? DAY}
					.granularity=${props.granularity ?? 30}
					?readonly=${!!props.readonly}
			></calendar-timegrid>
		</div>`);
	const grid = container.querySelector("calendar-timegrid");
	await grid.updateComplete;
	await frames(2);
	// Show the morning, so the slots used are on screen
	grid.scrollToMinute(8 * 60);
	await frames(1);
	return grid;
}

/** Record et2-event-create, cancelled so no dialog is opened */
function requests(grid : HTMLElement, cancel = true) : CalendarEventCreateDetail[]
{
	const list = [];
	grid.addEventListener("et2-event-create", (e : CustomEvent) =>
	{
		list.push(e.detail);
		if(cancel)
		{
			e.preventDefault();
		}
	});
	return list;
}

const iso = (date : Date) => date.toISOString().substring(0, 16);

describe("calendar-timegrid: new events by click and drag", () =>
{
	before(async() => await stubEgw());
	after(() => unstubEgw());
	beforeEach(() => resetHarness());

	it("a click on empty time asks for an event at that slot with the default length", async() =>
	{
		prefs.defaultlength = "45";
		const grid = await timegrid();
		const list = requests(grid);
		click(timePoint(grid.dayColumns[0], 10 * 60));
		assert.strictEqual(list.length, 1);
		assert.strictEqual(iso(list[0].start), "2026-12-15T10:00");
		assert.strictEqual(iso(list[0].end), "2026-12-15T10:45");
		assert.deepEqual(list[0].owner, [CURRENT_USER]);
		assert.isFalse(list[0].dragged);
		assert.isFalse(list[0].wholeDay);
	});

	it("pressing and dragging down asks for the dragged range, showing it meanwhile", async() =>
	{
		const grid = await timegrid();
		const list = requests(grid);
		const column = grid.dayColumns[0];
		await pointerDrag(timePoint(column, 10 * 60), timePoint(column, 11 * 60 + 30), {release: false});
		const marker = grid.marker;
		assert.isNotNull(marker, "no marker while dragging");
		assert.strictEqual(marker.marker.kind, "create");
		assert.strictEqual(marker.marker.start, 600);
		assert.strictEqual(marker.marker.end, 720);
		assert.strictEqual(marker.marker.label, "10:00 - 12:00");
		await column.updateComplete;
		const part = column.shadowRoot.querySelector(".daycol__marker");
		assert.isNotNull(part, "marker not rendered");
		assert.include(part.textContent, "10:00 - 12:00");

		const up = timePoint(column, 11 * 60 + 30);
		pointer("pointerup", up, {buttons: 0});
		mouse("click", up);
		assert.strictEqual(list.length, 1, "one request, the click after the drag asks for nothing more");
		assert.strictEqual(iso(list[0].start), "2026-12-15T10:00");
		assert.strictEqual(iso(list[0].end), "2026-12-15T12:00");
		assert.isTrue(list[0].dragged);
		assert.isNull(grid.marker, "marker stays after release");
	});

	it("dragging upwards starts at the slot reached; back on the start slot it is one slot long", async() =>
	{
		const grid = await timegrid();
		const list = requests(grid);
		const column = grid.dayColumns[0];
		await pointerDrag(timePoint(column, 11 * 60), timePoint(column, 9 * 60 + 30));
		assert.strictEqual(iso(list[0].start), "2026-12-15T09:30");
		assert.strictEqual(iso(list[0].end), "2026-12-15T11:30");

		await pointerDrag(timePoint(column, 11 * 60), timePoint(column, 12 * 60), {release: false});
		const back = timePoint(column, 11 * 60 + 5);
		pointer("pointermove", back, {buttons: 1});
		pointer("pointerup", back, {buttons: 0});
		assert.strictEqual(list.length, 2);
		assert.strictEqual(iso(list[1].start), "2026-12-15T11:00");
		assert.strictEqual(iso(list[1].end), "2026-12-15T11:30");
	});

	it("a click on the all-day area asks for a non-blocking whole-day event", async() =>
	{
		const grid = await timegrid();
		const list = requests(grid);
		click(allDayPoint(grid.dayColumns[0]));
		assert.strictEqual(list.length, 1);
		assert.isTrue(list[0].wholeDay);
		assert.isTrue(list[0].nonBlocking);
		assert.strictEqual(iso(list[0].start), "2026-12-15T00:00");
		assert.strictEqual(iso(list[0].end), "2026-12-15T23:59");
	});

	it("a press on the all-day area released outside the view asks for nothing, also on a later release over it", async() =>
	{
		const grid = await timegrid();
		const list = requests(grid);
		const point = allDayPoint(grid.dayColumns[0]);
		pointer("pointerdown", point);
		// Released outside: the view is not on the event's path
		pointer("pointerup", point, {target: document.body, buttons: 0});
		// A release over the view of a press that began elsewhere
		pointer("pointerup", point, {buttons: 0});
		assert.strictEqual(list.length, 0);

		click(point);
		assert.strictEqual(list.length, 1, "a click works again");
	});

	it("one column per owner: the request is for the owner of the column clicked", async() =>
	{
		const grid = await timegrid({owner: ["5", "6", "7"]});
		const list = requests(grid);
		click(timePoint(grid.dayColumns[1], 14 * 60));
		assert.deepEqual(list[0].owner, ["6"]);
		assert.strictEqual(iso(list[0].start), "2026-12-15T14:00");
	});

	it("in a list (granularity 0) a click asks for the day at the start of the working day", async() =>
	{
		const grid = await timegrid({granularity: 0});
		const list = requests(grid);
		const column = grid.dayColumns[0];
		const events = column.shadowRoot.querySelector(".daycol__events").getBoundingClientRect();
		click({x: events.left + events.width / 2, y: events.top + 20});
		assert.strictEqual(list.length, 1);
		assert.isTrue(list[0].dayOnly);
		assert.strictEqual(iso(list[0].start), "2026-12-15T09:00");
	});

	it("nothing is asked from an event, a day's title, the right button, a read-only view, or after Escape", async() =>
	{
		const record = event("Busy", DAY, "10:00", "11:00");
		store(DAY, [record]);
		const grid = await timegrid();
		const list = requests(grid);
		const column = grid.dayColumns[0];
		await until(() => !!column.shadowRoot.querySelector("calendar-event"));
		const calendarEvent = <CalendarEvent>column.shadowRoot.querySelector("calendar-event");
		await calendarEvent.updateComplete;
		pointer("pointerdown", eventPoint(calendarEvent));
		pointer("pointerup", eventPoint(calendarEvent), {buttons: 0});
		click(titlePoint(column));

		const right = timePoint(column, 14 * 60);
		const down = new PointerEvent("pointerdown", {bubbles: true, composed: true, clientX: right.x, clientY: right.y, button: 2, buttons: 2, pointerId: 1, isPrimary: true, pointerType: "mouse"});
		column.shadowRoot.querySelector(".daycol__events").dispatchEvent(down);
		pointer("pointerup", right, {buttons: 0});

		await pointerDrag(timePoint(column, 14 * 60), timePoint(column, 15 * 60), {release: false});
		window.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape", bubbles: true}));
		assert.isNull(grid.marker, "Escape leaves the marker");
		pointer("pointerup", timePoint(column, 15 * 60), {buttons: 0});
		assert.strictEqual(list.length, 0, JSON.stringify(list));

		grid.readonly = true;
		await grid.updateComplete;
		click(timePoint(grid.dayColumns[0], 14 * 60));
		assert.strictEqual(list.length, 0, "read-only view asked for an event");
	});

	it("a double click asks for one event", async() =>
	{
		const grid = await timegrid();
		const list = requests(grid);
		const point = timePoint(grid.dayColumns[0], 13 * 60);
		click(point);
		click(point);
		mouse("dblclick", point);
		assert.strictEqual(list.length, 1);
	});

	it("the mouse over empty time highlights the slot, and not over an event; leaving the view clears it", async() =>
	{
		const grid = await timegrid();
		const column = grid.dayColumns[0];
		pointer("pointermove", timePoint(column, 10 * 60 + 10), {buttons: 0});
		assert.strictEqual(grid.marker?.marker.kind, "hover");
		assert.strictEqual(grid.marker.marker.start, 600);
		assert.strictEqual(grid.marker.marker.end, 630);
		pointer("pointermove", allDayPoint(column), {buttons: 0});
		assert.isTrue(grid.marker.marker.wholeDay);
		pointer("pointermove", titlePoint(column), {buttons: 0});
		assert.isNull(grid.marker);
		pointer("pointermove", timePoint(column, 10 * 60), {buttons: 0});
		grid.dispatchEvent(new PointerEvent("pointerleave", {pointerType: "mouse"}));
		assert.isNull(grid.marker);
	});

	it("not cancelled, the add dialog is opened with the slot, range or whole day and the owner", async() =>
	{
		const calls = [];
		const app = (<any>window).app;
		(<any>window).app = {calendar: {add: (options) => calls.push(options)}};
		try
		{
			const grid = await timegrid({owner: ["5", "6"]});
			const column = grid.dayColumns[1];
			click(timePoint(column, 10 * 60));
			await pointerDrag(timePoint(column, 13 * 60), timePoint(column, 14 * 60));
			click(allDayPoint(column));
			assert.deepEqual(calls[0], {date: DAY, hour: 10, minute: 0, owner: "6"});
			assert.deepEqual(calls[1], {start: "2026-12-15T13:00:00.000Z", end: "2026-12-15T14:30:00.000Z", owner: "6"});
			assert.deepEqual(calls[2], {start: "2026-12-15T00:00:00.000Z", end: "2026-12-15T23:59:00.000Z", non_blocking: true, owner: "6"});
		}
		finally
		{
			(<any>window).app = app;
		}
	});

	it("takes its listeners with it when the view is removed", async() =>
	{
		const grid = await timegrid();
		const list = [];
		const point = timePoint(grid.dayColumns[0], 10 * 60);
		const target = grid.dayColumns[0].shadowRoot.querySelector(".daycol__events");
		grid.addEventListener("et2-event-create", (e : CustomEvent) => list.push(e.detail));
		grid.remove();
		pointer("pointerdown", point, {target});
		pointer("pointerup", point, {target, buttons: 0});
		assert.strictEqual(list.length, 0);
		assert.isNull(grid.marker);
	});
});
