/**
 * Resizing an event in a time grid by dragging its bottom edge
 *
 * Contract: interact.js is set up once on the view (not per event) and released with it.  Events
 * placed by time that end on their day show a resize handle; whole-day, read-only, multi-day and
 * list events do not, and `rowNoEdit` events cannot be resized.  Dragging the handle moves the
 * event's end (only its `--end`, snapped to slots, at least one slot) and shows the new times;
 * releasing dispatches `et2-event-change` (action resize) with the new end and duration and the
 * series answer, and does not open the event.  Escape, or "Cancel" in the series question, puts the
 * event back.  The cached record is never changed.  Not cancelled, the view saves the change with
 * ajax_moveEvent (series: after the split question, with the series id and the occurrence).
 *
 * Why it matters: resizing is how users change the length of an appointment in day and week view.
 *
 * Setup: calendarViewHarness, one day 2026-12-15, granularity 30; real pointer event sequences on
 * the handle; Et2Dialog.show_dialog answered by the test.
 */
import {assert, fixture, html} from "@open-wc/testing";
import interact from "@interactjs/interactjs";
import {CURRENT_USER, dataStore, event, frames, requests, resetHarness, store, stubEgw, unstubEgw, until, wholeDay} from "./calendarViewHarness";
import {deepElementAt, eventPoint, mouse, patchEgw, pointer, pointerDrag, tick, timePoint} from "./calendarInteractionHarness";
import "../CalendarTimegrid/CalendarTimegrid";
import type {CalendarTimegrid} from "../CalendarTimegrid/CalendarTimegrid";
import type {CalendarEvent} from "../CalendarEvent/CalendarEvent";
import type {CalendarEventChangeDetail} from "../CalendarView/CalendarView";
import {Et2Dialog} from "../../../api/js/etemplate/Et2Dialog/Et2Dialog";

const DAY = "20261215";

async function timegrid(records : any[], props : any = {}) : Promise<CalendarTimegrid>
{
	store(DAY, records);
	const container = await fixture<HTMLElement>(html`
		<div style="display: flex; flex-direction: column; width: 48em; height: 35em">
			<calendar-timegrid
					.id=${"tg"}
					.owner=${CURRENT_USER}
					.startDate=${DAY}
					.endDate=${props.end ?? DAY}
					.granularity=${props.granularity ?? 30}
					?readonly=${!!props.readonly}
			></calendar-timegrid>
		</div>`);
	const grid = container.querySelector("calendar-timegrid");
	await grid.updateComplete;
	await frames(2);
	grid.scrollToMinute(8 * 60);
	await until(() => grid.dayColumns[0]?.shadowRoot.querySelectorAll("calendar-event").length >= records.length);
	await frames(1);
	return grid;
}

const eventsOf = (grid : CalendarTimegrid) => <CalendarEvent[]>grid.dayColumns.flatMap(c => Array.from(c.shadowRoot.querySelectorAll("calendar-event")));
const eventTitled = (grid : CalendarTimegrid, title : string) => eventsOf(grid).find(e => e.value?.title === title);
const handleOf = (e : CalendarEvent) => e.shadowRoot.querySelector(".event__resize");
const iso = (date : Date) => date.toISOString().substring(0, 16);

function changes(grid : HTMLElement, cancel = true) : CalendarEventChangeDetail[]
{
	const list = [];
	grid.addEventListener("et2-event-change", (e : CustomEvent) =>
	{
		list.push(e.detail);
		if(cancel)
		{
			e.preventDefault();
		}
	});
	return list;
}

/** Answer the dialogs shown with the given buttons, in order */
function answerDialogs(...buttons : any[]) : () => void
{
	const original = Et2Dialog.show_dialog;
	(<any>Et2Dialog).show_dialog = (callback) =>
	{
		const button = buttons.shift();
		window.setTimeout(() => callback(button), 0);
		return null;
	};
	return () => (<any>Et2Dialog).show_dialog = original;
}

describe("calendar-timegrid: resizing events", () =>
{
	before(async() => await stubEgw());
	after(() => unstubEgw());
	beforeEach(() => resetHarness());

	it("sets up interact.js once on the view, and releases it with the view", async() =>
	{
		const grid = await timegrid([event("A", DAY, "10:00", "11:00"), event("B", DAY, "12:00", "13:00")]);
		assert.isTrue(interact.isSet(grid), "view not bound");
		assert.isFalse(eventsOf(grid).some(e => interact.isSet(e)), "an event is bound itself");
		grid.remove();
		assert.isFalse(interact.isSet(grid), "still bound after removal");
	});

	it("shows the handle only on events that can be resized here", async() =>
	{
		const grid = await timegrid([
			event("Timed", DAY, "10:00", "11:00"),
			wholeDay("Whole", DAY, {non_blocking: false}),
			event("Holiday", DAY, "12:00", "13:00", {readonly_holiday: true}),
			event("Longer", DAY, "20:00", "23:00", {end: "2026-12-16T09:00:00Z"})
		]);
		assert.isNotNull(handleOf(eventTitled(grid, "Timed")), "timed event has no handle");
		for(const title of ["Whole", "Holiday", "Longer"])
		{
			const e = eventTitled(grid, title);
			assert.isOk(e, title + " not shown");
			assert.isNull(handleOf(e), title + " has a handle");
		}
		grid.readonly = true;
		await grid.updateComplete;
		await grid.dayColumns[0].updateComplete;
		await eventTitled(grid, "Timed").updateComplete;
		assert.isNull(handleOf(eventTitled(grid, "Timed")), "read-only view shows a handle");
	});

	it("dragging the handle moves the end; releasing dispatches the resize and does not open the event", async() =>
	{
		const record = event("Meeting", DAY, "10:00", "11:00");
		const grid = await timegrid([record]);
		const list = changes(grid);
		const opened = [];
		const restore = await patchEgw({open: (...args) => opened.push(args)});
		try
		{
			const calendarEvent = eventTitled(grid, "Meeting");
			const column = grid.dayColumns[0];
			const from = eventPoint(calendarEvent, true);
			await pointerDrag(from, {x: from.x, y: timePoint(column, 12 * 60 + 20).y}, {release: false});
			assert.isTrue(calendarEvent.resizing);
			assert.strictEqual(calendarEvent.style.getPropertyValue("--resize-end"), "750");
			assert.strictEqual(calendarEvent.style.getPropertyValue("--end"), "660", "--end of the record changed");
			const height = calendarEvent.getBoundingClientRect().height;
			const slot = timePoint(grid.dayColumns[0], 30).y - timePoint(grid.dayColumns[0], 0).y;
			assert.approximately(height, 5 * slot, 2, "the event does not show the new end");
			assert.strictEqual(grid.marker?.marker.kind, "resize");
			assert.strictEqual(grid.marker.marker.label, "10:00 - 12:30");

			const to = {x: from.x, y: timePoint(column, 12 * 60 + 20).y};
			const target = deepElementAt(to.x, to.y);
			pointer("pointerup", to, {buttons: 0, target});
			mouse("mouseup", to, target);
			mouse("click", to, handleOf(calendarEvent));
			await tick();
			assert.strictEqual(list.length, 1, "one change");
			const detail = list[0];
			assert.strictEqual(detail.action, "resize");
			assert.isTrue(detail.event === calendarEvent, "the event element");
			assert.strictEqual(iso(detail.start), "2026-12-15T10:00");
			assert.strictEqual(iso(detail.end), "2026-12-15T12:30");
			assert.strictEqual(detail.duration, 9000);
			assert.strictEqual(detail.button, "single");
			assert.deepEqual(detail.targetOwner, [CURRENT_USER]);
			assert.strictEqual(detail.value.end, record.end);
			assert.strictEqual(dataStore.get("calendar::" + record.row_id).end, "2026-12-15T11:00:00Z", "cached record changed");
			assert.isFalse(calendarEvent.resizing);
			assert.isNull(grid.marker);
			assert.strictEqual(opened.length, 0, "the event was opened");
		}
		finally
		{
			restore();
		}
	});

	it("the end snaps to slots and stays at least one slot after the start", async() =>
	{
		const grid = await timegrid([event("Short", DAY, "10:00", "11:00")]);
		const list = changes(grid);
		const calendarEvent = eventTitled(grid, "Short");
		const from = eventPoint(calendarEvent, true);
		await pointerDrag(from, timePoint(grid.dayColumns[0], 9 * 60));
		await tick();
		assert.strictEqual(iso(list[0].end), "2026-12-15T10:30");
	});

	it("Escape puts the event back and dispatches nothing", async() =>
	{
		const grid = await timegrid([event("Keep", DAY, "10:00", "11:00")]);
		const list = changes(grid);
		const calendarEvent = eventTitled(grid, "Keep");
		const from = eventPoint(calendarEvent, true);
		await pointerDrag(from, timePoint(grid.dayColumns[0], 13 * 60), {release: false});
		window.dispatchEvent(new KeyboardEvent("keydown", {key: "Escape"}));
		assert.strictEqual(calendarEvent.style.getPropertyValue("--resize-end"), "");
		assert.isFalse(calendarEvent.resizing);
		const to = timePoint(grid.dayColumns[0], 13 * 60);
		pointer("pointerup", to, {buttons: 0});
		await tick();
		assert.strictEqual(list.length, 0);
	});

	it("an event that may not be edited is not resized", async() =>
	{
		const grid = await timegrid([event("Locked", DAY, "10:00", "11:00", {class: "rowNoEdit"})]);
		const list = changes(grid);
		const calendarEvent = eventTitled(grid, "Locked");
		assert.isTrue(calendarEvent.classList.contains("rowNoEdit"), "no rowNoEdit class");
		const handle = <HTMLElement>handleOf(calendarEvent);
		assert.isTrue(!handle || getComputedStyle(handle).display === "none", "handle shown");
		const rect = calendarEvent.getBoundingClientRect();
		const from = {x: rect.left + rect.width / 2, y: rect.bottom - 2};
		await pointerDrag(from, timePoint(grid.dayColumns[0], 13 * 60));
		await tick();
		assert.strictEqual(list.length, 0);
	});

	it("not cancelled, the view saves the new length and shows the event loading meanwhile", async() =>
	{
		const record = event("Save", DAY, "10:00", "11:00");
		const grid = await timegrid([record]);
		const calendarEvent = eventTitled(grid, "Save");
		let resolve;
		const restore = await patchEgw({
			request: (method, params) =>
			{
				requests.push([method, params]);
				return new Promise(r => resolve = r);
			}
		});
		try
		{
			const from = eventPoint(calendarEvent, true);
			await pointerDrag(from, {x: from.x, y: timePoint(grid.dayColumns[0], 11 * 60 + 50).y});
			await tick();
			assert.strictEqual(requests.length, 1);
			const [method, params] = requests[0];
			assert.strictEqual(method, "calendar.calendar_uiforms.ajax_moveEvent");
			assert.strictEqual(params[0], record.id);
			assert.strictEqual(params[1], CURRENT_USER);
			assert.strictEqual(iso(params[2]), "2026-12-15T10:00");
			assert.deepEqual(params[3], [CURRENT_USER]);
			assert.strictEqual(params[4], 7200);
			assert.isNull(params[5]);
			assert.isTrue(calendarEvent.loading, "not loading while saving");
			resolve(null);
			await tick();
			assert.isFalse(calendarEvent.loading);
		}
		finally
		{
			restore();
		}
	});

	it("a recurring event asks about the series first; series asks to split, cancel puts it back", async() =>
	{
		const record = event("Weekly", DAY, "10:00", "11:00", {
			id: "300", row_id: "300:1797325200", app_id: "300:1797325200", recur_type: 2, recur_date: "2026-12-15T09:00:00Z"
		});
		const grid = await timegrid([record]);
		const calendarEvent = eventTitled(grid, "Weekly");
		const from = eventPoint(calendarEvent, true);
		const to = {x: from.x, y: timePoint(grid.dayColumns[0], 12 * 60 - 10).y};

		let undo = answerDialogs("cancel");
		try
		{
			await pointerDrag(from, to);
			await tick(5);
			assert.strictEqual(calendarEvent.style.getPropertyValue("--resize-end"), "", "cancel did not put the end back");
			assert.strictEqual(requests.length, 0);
		}
		finally
		{
			undo();
		}

		undo = answerDialogs("series", Et2Dialog.OK_BUTTON);
		try
		{
			await pointerDrag(eventPoint(calendarEvent, true), to);
			await tick(5);
			const save = requests.find(r => r[0] === "calendar.calendar_uiforms.ajax_moveEvent");
			assert.isOk(save, "not saved: " + JSON.stringify(requests));
			assert.strictEqual(save[1][0], "300", "not the series id");
			assert.strictEqual(save[1][5], "2026-12-15T09:00:00Z", "not the occurrence");
		}
		finally
		{
			undo();
		}
	});
});
