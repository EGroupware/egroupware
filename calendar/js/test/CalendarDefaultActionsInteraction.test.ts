/**
 * What a view does with `et2-event-change` and `et2-event-create` when no listener took them over
 *
 * Contract: the events are cancelable and composed; cancelled (preventDefault(), or the view's
 * `oneventChange` returning false) nothing is sent.  Otherwise: move / resize go to
 * ajax_moveEvent (InfoLog entries to ajax_moveInfologEvent), "whole_day" for an event that
 * becomes non-blocking; invite / change_participant to ajax_invite (removing the source owners only for
 * change_participant); link to ajax_link with the event's id and the message "Linked".  A failed
 * save calls back so the view can show the event as it was.  New events open app.calendar.add()
 * with the parameters add() takes, links as link_app / link_id.
 *
 * Why it matters: these are the server calls the calendar makes after drag and drop; the
 * application listens to the same events and must be able to take them over.
 *
 * Setup: calendarViewHarness egw stub (records requests), a bare calendar-timegrid as the view.
 */
import {assert, fixture, html} from "@open-wc/testing";
import {CURRENT_USER, event, requests, resetHarness, store, stubEgw, unstubEgw, until, wholeDay} from "./calendarViewHarness";
import {linkRegistry, patchEgw, tick} from "./calendarInteractionHarness";
import "../CalendarTimegrid/CalendarTimegrid";
import type {CalendarTimegrid} from "../CalendarTimegrid/CalendarTimegrid";
import {
	dispatchEventChange, dispatchEventCreate, moveDuration, newEventOptions
} from "../interactions/calendarDefaultActions";
import type {CalendarEventChangeDetail} from "../CalendarView/CalendarView";

const DAY = "20261215";

async function view() : Promise<CalendarTimegrid>
{
	const element = await fixture<CalendarTimegrid>(html`
		<calendar-timegrid .id=${"tg"} .owner=${CURRENT_USER} .startDate=${DAY} .endDate=${DAY}></calendar-timegrid>`);
	await element.updateComplete;
	return element;
}

const move = (record, extra : Partial<CalendarEventChangeDetail> = {}) : CalendarEventChangeDetail => ({
	action: "move", value: record,
	start: new Date("2026-12-16T09:00:00Z"), end: new Date("2026-12-16T10:00:00Z"), duration: 3600,
	targetOwner: ["6"], button: "single", ...extra
});

describe("calendar views: default actions", () =>
{
	let restoreEgw : () => void;
	before(async() =>
	{
		await stubEgw();
		restoreEgw = await patchEgw({link_get_registry: linkRegistry, app_name: () => "calendar"});
	});
	after(() =>
	{
		restoreEgw();
		unstubEgw();
	});
	beforeEach(() => resetHarness());

	it("a cancelled change, or oneventChange returning false, sends nothing", async() =>
	{
		const element = await view();
		const record = event("A", DAY, "10:00", "11:00");
		const cancel = (e : Event) => e.preventDefault();
		element.addEventListener("et2-event-change", cancel);
		assert.isFalse(dispatchEventChange(element, move(record)));
		element.removeEventListener("et2-event-change", cancel);

		let called = null;
		element.oneventChange = (e, widget, button) =>
		{
			called = {detail: e.detail, button};
			return false;
		};
		assert.isFalse(dispatchEventChange(element, move(record)));
		assert.strictEqual(called?.button, "single");
		await tick();
		assert.strictEqual(requests.length, 0);
	});

	it("a move goes to ajax_moveEvent with id, owner, start, target owner and no duration; reaches the document", async() =>
	{
		const element = await view();
		const record = event("A", DAY, "10:00", "11:00");
		let reached = null;
		const listener = (e : CustomEvent) => reached = e.detail;
		document.addEventListener("et2-event-change", listener);
		try
		{
			assert.isTrue(dispatchEventChange(element, move(record)));
		}
		finally
		{
			document.removeEventListener("et2-event-change", listener);
		}
		assert.isOk(reached, "not composed / bubbling");
		assert.strictEqual(requests.length, 1);
		assert.strictEqual(requests[0][0], "calendar.calendar_uiforms.ajax_moveEvent");
		assert.deepEqual(requests[0][1], [record.app_id, CURRENT_USER, new Date("2026-12-16T09:00:00Z"), ["6"], null, null]);
	});

	it("changing an event from code, as CalendarEvent.md shows it: the shown event is moved to 14:00 and says it is loading", async() =>
	{
		const stored = event("From code", DAY, "10:00", "11:30");
		store(DAY, [stored]);
		const view = await fixture<CalendarTimegrid>(html`
			<calendar-timegrid .id=${"tg"} .owner=${CURRENT_USER} .startDate=${DAY} .endDate=${DAY}></calendar-timegrid>`);
		await until(() => view.dayColumns.some(c => !!c.shadowRoot.querySelector("calendar-event")));
		const calendarEvent = <any>view.dayColumns.map(c => c.shadowRoot.querySelector("calendar-event")).find(e => e);

		// The example of the documentation, as it is there
		const record = calendarEvent.value;
		const start = new Date(record.start);
		start.setUTCHours(14, 0, 0, 0);
		dispatchEventChange(view, {
			event: calendarEvent,
			action: "move",
			value: {...record},
			start,
			duration: (new Date(record.end).getTime() - new Date(record.start).getTime()) / 1000,
			button: "single"
		});

		assert.strictEqual(requests.length, 1);
		assert.strictEqual(requests[0][0], "calendar.calendar_uiforms.ajax_moveEvent");
		assert.deepEqual(requests[0][1], [stored.app_id, CURRENT_USER, new Date("2026-12-15T14:00:00Z"), CURRENT_USER, null, null]);
		assert.isTrue(calendarEvent.loading, "the event does not show it is being saved");
		assert.strictEqual(stored.start, "2026-12-15T10:00:00Z", "the cached record was changed");
	});

	it("whole_day is sent for every event dropped on the all-day area; a whole-day event staying whole day elsewhere sends no duration", () =>
	{
		const short = event("Short", DAY, "10:00", "11:00");
		const day = wholeDay("Day", DAY);
		assert.strictEqual(moveDuration(move(short, {nonBlocking: true, wholeDay: true, duration: 86399})), "whole_day");
		// Without a duration the server keeps the length and whether the event blocks
		assert.strictEqual(moveDuration(move(day, {nonBlocking: true, wholeDay: true, duration: 86399})), "whole_day");
		assert.isNull(moveDuration(move(day, {wholeDay: true, duration: 86399})));
		assert.strictEqual(moveDuration(move(day, {wholeDay: false, duration: 3600})), 3600, "becomes a timed event");
		// A length would make the server set the event blocking
		assert.isNull(moveDuration(move({...short, non_blocking: true}, {wholeDay: false, duration: 3600})), "a timed event moved keeps its length");
		assert.strictEqual(moveDuration({...move(short, {wholeDay: false, duration: 7200}), action: "resize"}), 7200);
		assert.strictEqual(moveDuration({...move(day, {wholeDay: true, duration: 2 * 86400 - 1}), action: "resize"}), 2 * 86400 - 1, "a new length is sent");
	});

	it("an InfoLog entry is moved with ajax_moveInfologEvent", async() =>
	{
		const element = await view();
		const record = event("Task", DAY, "10:00", "11:00", {app: "infolog", app_id: "77", id: "infolog77"});
		dispatchEventChange(element, move(record));
		assert.strictEqual(requests[0][0], "stylite_infolog_calendar_integration::ajax_moveInfologEvent");
		assert.deepEqual(requests[0][1], ["77", new Date("2026-12-16T09:00:00Z"), 3600]);
	});

	it("invite adds the target owners, change_participant also removes the source owners", async() =>
	{
		const element = await view();
		const record = event("A", DAY, "10:00", "11:00");
		dispatchEventChange(element, {action: "invite", value: record, targetOwner: ["6"], sourceOwner: ["5"], button: "single"});
		dispatchEventChange(element, {action: "change_participant", value: record, targetOwner: ["6"], sourceOwner: ["5"], button: "single"});
		assert.deepEqual(requests.map(r => r[0]), ["calendar.calendar_uiforms.ajax_invite", "calendar.calendar_uiforms.ajax_invite"]);
		assert.deepEqual(requests[0][1], [record.app_id, ["6"], []]);
		assert.deepEqual(requests[1][1], [record.app_id, ["6"], ["5"]]);
	});

	it("link sends the links for the event and says Linked", async() =>
	{
		const element = await view();
		const record = event("A", DAY, "10:00", "11:00");
		const messages = [];
		const restore = await patchEgw({
			request: (method, params) =>
			{
				requests.push([method, params]);
				return Promise.resolve(true);
			},
			message: (text) => messages.push(text)
		});
		try
		{
			dispatchEventChange(element, {action: "link", value: record, links: [{app: "infolog", id: "42"}]});
			await tick();
		}
		finally
		{
			restore();
		}
		assert.strictEqual(requests[0][0], "calendar.etemplate_widget_link.ajax_link.etemplate");
		assert.deepEqual(requests[0][1].slice(0, 3), ["calendar", record.id, [{app: "infolog", id: "42"}]]);
		assert.deepEqual(messages, ["Linked"]);
	});

	it("a failed save calls back", async() =>
	{
		const element = await view();
		const restore = await patchEgw({request: () => Promise.reject(new Error("offline"))});
		let cancelled = false;
		try
		{
			dispatchEventChange(element, move(event("A", DAY, "10:00", "11:00")), {cancelled: () => cancelled = true});
			await tick();
		}
		finally
		{
			restore();
		}
		assert.isTrue(cancelled);
	});

	it("a move the server answers without a new record of the event calls back, one with a new record does not", async() =>
	{
		const element = await view();
		const record = event("A", DAY, "10:00", "11:00");
		const uid = "calendar::" + record.row_id;
		let stored : any = {...record};
		let save = false;
		const restore = await patchEgw({
			dataGetUIDdata: (id) => id === uid ? {data: stored} : null,
			request: () =>
			{
				if(save)
				{
					stored = {...record, end: "2026-12-15T12:00:00Z"};
				}
				return Promise.resolve(null);
			}
		});
		let cancelled = 0;
		try
		{
			dispatchEventChange(element, move(record), {cancelled: () => cancelled++});
			await tick();
			assert.strictEqual(cancelled, 1, "nothing saved: the change shown is taken back");

			save = true;
			dispatchEventChange(element, move(record), {cancelled: () => cancelled++});
			await tick();
			assert.strictEqual(cancelled, 1, "saved: the new record shows the change");
		}
		finally
		{
			restore();
		}
	});

	it("new events: parameters of the add dialog for a click, a drag, the all-day area and links", () =>
	{
		const egw = {link_get_registry: linkRegistry};
		const start = new Date("2026-12-15T10:30:00Z");
		const end = new Date("2026-12-15T11:30:00Z");
		assert.deepEqual(newEventOptions(egw, {start, end, owner: ["5"], wholeDay: false, dragged: false}),
			{date: DAY, hour: 10, minute: 30, owner: "5"});
		assert.deepEqual(newEventOptions(egw, {start, end, owner: ["5", "6"], wholeDay: false, dragged: true}),
			{start: "2026-12-15T10:30:00.000Z", end: "2026-12-15T11:30:00.000Z", owner: "5,6"});
		assert.deepEqual(newEventOptions(egw, {start, end, owner: [], wholeDay: true, nonBlocking: true, dragged: false}),
			{start: "2026-12-15T00:00:00.000Z", end: "2026-12-15T23:59:00.000Z", non_blocking: true});
		assert.deepEqual(newEventOptions(egw, {start, end, owner: ["5"], wholeDay: false, dragged: false, links: [{app: "infolog", id: "1"}, {app: "link", id: "/x"}]}),
			{date: DAY, hour: 10, minute: 30, owner: "5", link_app: ["infolog", "link"], link_id: ["1", "/x"]});
	});

	it("a new event request not cancelled opens app.calendar.add, cancelled it does not", async() =>
	{
		const element = await view();
		const calls = [];
		const app = (<any>window).app;
		(<any>window).app = {calendar: {add: (options) => calls.push(options)}};
		try
		{
			const detail = {start: new Date("2026-12-15T10:00:00Z"), end: new Date("2026-12-15T11:00:00Z"), owner: ["5"], wholeDay: false, dragged: false};
			assert.isTrue(dispatchEventCreate(element, detail));
			const cancel = (e : Event) => e.preventDefault();
			element.addEventListener("et2-event-create", cancel);
			assert.isFalse(dispatchEventCreate(element, detail));
			element.removeEventListener("et2-event-create", cancel);
		}
		finally
		{
			(<any>window).app = app;
		}
		assert.strictEqual(calls.length, 1);
	});
});
