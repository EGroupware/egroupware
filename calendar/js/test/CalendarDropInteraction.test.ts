/**
 * Dragging events and dropping events or entries of other applications on a time grid
 *
 * Contract: with links available the view registers one drop target (its scrolling part, class
 * et2dropzone) and the drag / drop actions, its events are draggable; a read-only view registers
 * none, and everything is released with the view.  An event dropped on another time, day or the
 * all-day area dispatches `et2-event-change` (action move) with start, end, duration, whole-day
 * flags and owners as moveDetail() describes, after the series question; a whole-day event dropped
 * on a time of a day becomes a timed event, elsewhere it stays whole day and never gets a length of
 * zero or less.  Dropped where it was: nothing.  Over a column of an owner who is
 * not a participant, "Invite" and "Move to" are offered instead (decided for the column under the
 * pointer); `rowNoEdit` events are not moved.  The dragged event stays shown.  Entries of other
 * applications dropped on an event are linked to it, on empty time they ask for a new event
 * linked to them.  Where the event would go is shown with its time while dragging; the drag image
 * is a box with the title.  Not cancelled, the view saves the move with ajax_moveEvent, sending
 * "whole_day" for an event dropped on the all-day area.
 *
 * Why it matters: moving appointments by drag and drop, inviting colleagues by dropping on their
 * column, and linking entries are everyday calendar work; a drop that loses the event, misses the
 * invite offer or saves a whole-day event with a negative length breaks it.
 *
 * Setup: calendarViewHarness, the calendar's link registry stubbed, a week from Monday 2026-12-14 or
 * one day with one column per owner; real DragEvent sequences (with a DataTransfer) through the
 * egw_action drag and drop implementations.
 */
import {assert, fixture, html} from "@open-wc/testing";
import {
	addDays, CURRENT_USER, dataStore, event, frames, requests, resetHarness, store, stubEgw, unstubEgw, until, wholeDay
} from "./calendarViewHarness";
import {allDayPoint, eventPoint, htmlDrag, linkRegistry, patchEgw, tick, timePoint} from "./calendarInteractionHarness";
import "../CalendarTimegrid/CalendarTimegrid";
import "../CalendarStack/CalendarStack";
import type {CalendarTimegrid} from "../CalendarTimegrid/CalendarTimegrid";
import type {CalendarEvent} from "../CalendarEvent/CalendarEvent";
import type {CalendarEventChangeDetail, CalendarEventCreateDetail} from "../CalendarView/CalendarView";
import {CalendarDropController, DROP_CHANGE_PARTICIPANT, DROP_INVITE, DROP_LINK, moveDetail} from "../controllers/CalendarDropController";
import {getPopupImplementation} from "../../../api/js/egw_action/EgwPopupActionImplementation";
import {moveDuration} from "../interactions/calendarDefaultActions";
import {egw_getObjectManager} from "../../../api/js/egw_action/egw_action";
import {Et2Dialog} from "../../../api/js/etemplate/Et2Dialog/Et2Dialog";

const MONDAY = "20261214";

async function timegrid(props : any = {}) : Promise<CalendarTimegrid>
{
	const container = await fixture<HTMLElement>(html`
		<div style="display: flex; flex-direction: column; width: 48em; height: 35em">
			<calendar-timegrid
					.id=${props.id ?? "tg"}
					.owner=${props.owner ?? CURRENT_USER}
					.startDate=${props.start ?? MONDAY}
					.endDate=${props.end ?? addDays(MONDAY, 4)}
					.granularity=${props.granularity ?? 30}
					?readonly=${!!props.readonly}
			></calendar-timegrid>
		</div>`);
	const grid = container.querySelector("calendar-timegrid");
	await grid.updateComplete;
	await frames(2);
	grid.scrollToMinute(8 * 60);
	await frames(1);
	return grid;
}

const eventsOf = (grid : CalendarTimegrid) => <CalendarEvent[]>grid.dayColumns.flatMap(c => Array.from(c.shadowRoot.querySelectorAll("calendar-event")));
const eventTitled = (grid : CalendarTimegrid, title : string) => eventsOf(grid).find(e => e.value?.title === title);
const iso = (date : Date) => date.toISOString().substring(0, 16);

async function shown(grid : CalendarTimegrid, ...titles : string[])
{
	await until(() => titles.every(t => !!eventTitled(grid, t)));
	await frames(1);
	return titles.map(t => eventTitled(grid, t));
}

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

/** Catch the popup menu a drop with several actions opens: the links offered */
function catchPopup() : { links : any, target : any, selected : any[] }[] & { restore : () => void }
{
	const popup = getPopupImplementation();
	const original = popup.executeImplementation;
	const shownMenus = <any>[];
	popup.executeImplementation = (pos, selected, links, target) =>
	{
		shownMenus.push({links, target, selected});
		return true;
	};
	shownMenus.restore = () => popup.executeImplementation = original;
	return shownMenus;
}

describe("calendar-timegrid: drag and drop", () =>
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

	describe("set up", () =>
	{
		it("registers the scrolling part as drop target, the actions, and draggable events; releases them with the view", async() =>
		{
			store(MONDAY, [event("A", MONDAY, "10:00", "11:00")]);
			const grid = await timegrid();
			const [a] = await shown(grid, "A");
			const scroll = grid.scrollElement;
			const controller = CalendarDropController.forView(grid);
			assert.isTrue(controller.registered);
			assert.isTrue(scroll.classList.contains("et2dropzone"), "no drop zone");
			const manager = controller.actionObject.manager;
			for(const id of [DROP_LINK, DROP_INVITE, DROP_CHANGE_PARTICIPANT, "egw_link_drag"])
			{
				assert.isOk(manager.getActionById(id), id + " missing");
			}
			assert.isTrue(a.draggable, "event not draggable");
			const object = controller.actionObject;
			grid.remove();
			assert.isFalse(scroll.classList.contains("et2dropzone"), "drop zone left");
			assert.isFalse(controller.registered);
			assert.isFalse(object.parent?.children.includes(object) ?? false, "object left in its container");
		});

		it("a read-only view takes no drops and its events are not draggable", async() =>
		{
			store(MONDAY, [event("A", MONDAY, "10:00", "11:00")]);
			const grid = await timegrid({readonly: true});
			const [a] = await shown(grid, "A");
			assert.isFalse(grid.scrollElement.classList.contains("et2dropzone"));
			assert.isFalse(CalendarDropController.forView(grid).registered);
			assert.isFalse(a.draggable);
		});
	});

	describe("moving an event", () =>
	{
		it("to another time and day, showing where it goes; the event stays shown until its record changes", async() =>
		{
			const record = event("Move me", MONDAY, "10:00", "11:00");
			store(MONDAY, [record]);
			const grid = await timegrid();
			const [moving] = await shown(grid, "Move me");
			const list = changes(grid);
			const target = grid.dayColumns[2];
			let marker = null;
			const result = await htmlDrag(moving, eventPoint(moving), timePoint(target, 14 * 60), {
				beforeDrop: async() =>
				{
					marker = grid.marker;
					await target.updateComplete;
					assert.include(target.shadowRoot.querySelector(".daycol__marker")?.textContent ?? "", "14:00 - 15:00");
				}
			});
			assert.isTrue(result.dropped, "not dropped");
			assert.strictEqual(marker?.marker.kind, "drop");
			assert.isTrue(marker.column === target, "marker in another column");
			assert.strictEqual(list.length, 1, "no move");
			const detail = list[0];
			assert.strictEqual(detail.action, "move");
			assert.isTrue(detail.event === moving);
			assert.strictEqual(iso(detail.start), "2026-12-16T14:00");
			assert.strictEqual(iso(detail.end), "2026-12-16T15:00");
			assert.strictEqual(detail.duration, 3600);
			assert.isFalse(detail.wholeDay);
			assert.deepEqual(detail.sourceOwner, [CURRENT_USER]);
			assert.deepEqual(detail.targetOwner, [CURRENT_USER]);
			assert.strictEqual(detail.button, "single");
			assert.strictEqual(dataStore.get("calendar::" + record.row_id).start, record.start, "cached record changed");
			assert.isTrue(moving.isConnected, "the dragged event was removed");
			await tick(250);
			assert.isNull(grid.marker, "marker left after the drop");
		});

		it("dropped on another event, it goes to the time under the pointer and both stay shown", async() =>
		{
			store(MONDAY, [event("Dragged", MONDAY, "10:00", "11:00"), event("Other", MONDAY, "14:00", "16:00")]);
			const grid = await timegrid();
			const [dragged, other] = await shown(grid, "Dragged", "Other");
			const list = changes(grid);
			const point = timePoint(grid.dayColumns[0], 15 * 60);
			await htmlDrag(dragged, eventPoint(dragged), point);
			assert.strictEqual(list.length, 1);
			assert.strictEqual(iso(list[0].start), "2026-12-14T15:00");
			assert.isTrue(dragged.isConnected && other.isConnected, "an event was removed");
		});

		it("dropped where it was, nothing happens", async() =>
		{
			store(MONDAY, [event("Stay", MONDAY, "10:00", "11:00")]);
			const grid = await timegrid();
			const [stay] = await shown(grid, "Stay");
			const list = changes(grid);
			await htmlDrag(stay, eventPoint(stay), timePoint(grid.dayColumns[0], 10 * 60));
			assert.strictEqual(list.length, 0);
		});

		it("a non-blocking whole-day event dropped on its own all-day area is not moved, a blocking one becomes non-blocking", async() =>
		{
			store(MONDAY, [wholeDay("Free", MONDAY, {non_blocking: true}), wholeDay("Busy", MONDAY, {non_blocking: false, whole_day_on_top: true})]);
			const grid = await timegrid();
			const [free] = await shown(grid, "Free");
			const list = changes(grid);
			await htmlDrag(free, eventPoint(free), allDayPoint(grid.dayColumns[0]));
			assert.strictEqual(list.length, 0, "nothing changes for the non-blocking event");

			const [busy] = await shown(grid, "Busy");
			await htmlDrag(busy, eventPoint(busy), allDayPoint(grid.dayColumns[0]));
			assert.strictEqual(list.length, 1);
			assert.isTrue(list[0].nonBlocking);
		});

		it("to the all-day area: whole day and non-blocking, from midnight, never shorter than a day", async() =>
		{
			store(MONDAY, [event("Short", MONDAY, "10:00", "11:00")]);
			const grid = await timegrid();
			const [short] = await shown(grid, "Short");
			const list = changes(grid);
			await htmlDrag(short, eventPoint(short), allDayPoint(grid.dayColumns[1]));
			const detail = list[0];
			assert.isOk(detail, "not moved");
			assert.isTrue(detail.wholeDay);
			assert.isTrue(detail.nonBlocking);
			assert.strictEqual(iso(detail.start), "2026-12-15T00:00");
			assert.strictEqual(detail.duration, 86399);
		});

		it("a whole-day event dropped on a time of a day becomes a timed event there, of the default length", async() =>
		{
			store(MONDAY, [wholeDay("Holiday trip", MONDAY, {non_blocking: true})]);
			const grid = await timegrid();
			const [trip] = await shown(grid, "Holiday trip");
			const list = changes(grid);
			await htmlDrag(trip, eventPoint(trip), timePoint(grid.dayColumns[3], 13 * 60));
			assert.strictEqual(list.length, 1);
			assert.isFalse(list[0].wholeDay, "still whole day");
			assert.isFalse(list[0].nonBlocking);
			assert.strictEqual(iso(list[0].start), "2026-12-17T13:00");
			assert.strictEqual(list[0].duration, 3600);
			assert.strictEqual(moveDuration(list[0]), 3600, "sent as whole_day");
		});

		it("a whole-day event of several days dropped on a time of a day stays whole day with its days, sent without a duration", () =>
		{
			const trip = wholeDay("Trip", MONDAY, {end: "2026-12-16T23:59:59Z"});
			const day = new Date("2026-12-17T00:00:00Z");
			const slot = {column: null, index: 3, date: day, owner: ["5"], wholeDay: false, minute: 780, start: new Date("2026-12-17T13:00:00Z")};
			const detail = moveDetail(trip, <any>slot);
			assert.isTrue(detail.wholeDay);
			assert.isFalse(detail.nonBlocking, "does not ask for non-blocking");
			assert.strictEqual(iso(detail.start), "2026-12-17T00:00");
			assert.strictEqual(detail.duration, 3 * 86400 - 1);
			assert.isNull(moveDuration(detail), "the server keeps length and blocking");
		});

		it("a whole-day event along a planner row or on a day of a list stays whole day, also when its stored end is before its start", () =>
		{
			const broken = wholeDay("Broken", MONDAY, {non_blocking: true, start: "2026-12-14T00:00:00Z", end: "2026-12-13T23:59:59Z"});
			const day = new Date("2026-12-17T00:00:00Z");
			const row = {column: <any>{maxMinute: 7 * 1440}, index: 0, date: day, owner: ["5"], wholeDay: false, minute: 3 * 1440 + 600, start: new Date("2026-12-17T10:00:00Z")};
			const along = moveDetail(broken, row);
			assert.isTrue(along.wholeDay);
			assert.strictEqual(iso(along.start), "2026-12-17T00:00");
			assert.strictEqual(along.duration, 86399, "whole-day event of a length of zero or less");
			const listed = moveDetail(broken, {...row, column: null, minute: null});
			assert.isTrue(listed.wholeDay);
			assert.strictEqual(listed.duration, 86399);
		});

		it("where an event goes: list keeps its time of day, InfoLog entries get a day or the default length", () =>
		{
			const day = new Date("2026-12-17T00:00:00Z");
			const slot = (extra) => ({column: null, index: 0, date: day, owner: ["5"], wholeDay: false, minute: 600, start: new Date("2026-12-17T10:00:00Z"), ...extra});
			const timed = event("Timed", MONDAY, "14:15", "15:00");
			const list = moveDetail(timed, slot({minute: null}));
			assert.strictEqual(iso(list.start), "2026-12-17T14:15");
			assert.strictEqual(list.duration, 2700);

			const task = event("Task", MONDAY, "09:00", "10:00", {app: "infolog", app_id: "77"});
			const allDay = moveDetail(task, slot({wholeDay: true, minute: null, start: day}));
			assert.isTrue(allDay.wholeDay && allDay.nonBlocking);
			assert.strictEqual(allDay.duration, 86399);
			const wholeTask = wholeDay("Whole task", MONDAY, {app: "infolog", app_id: "78"});
			const timedAgain = moveDetail(wholeTask, slot({}), 45);
			assert.isFalse(timedAgain.wholeDay);
			assert.strictEqual(iso(timedAgain.start), "2026-12-17T10:00");
			assert.strictEqual(timedAgain.duration, 2700);

			const zero = moveDetail(event("Zero", MONDAY, "10:00", "10:00"), slot({}));
			assert.strictEqual(zero.duration, 3600, "an event without length gets the default length");
		});

		it("from one week row of a stack to another", async() =>
		{
			const next = addDays(MONDAY, 7);
			store(MONDAY, [event("Across", MONDAY, "10:00", "11:00")]);
			const container = await fixture<HTMLElement>(html`
				<div style="display: flex; flex-direction: column; width: 48em; height: 35em">
					<calendar-stack style="flex: 1 1 auto" .granularity=${30} .value=${[
						{id: "w1", start_date: MONDAY, end_date: addDays(MONDAY, 4), owner: CURRENT_USER},
						{id: "w2", start_date: next, end_date: addDays(next, 4), owner: CURRENT_USER}
					]}></calendar-stack>
				</div>`);
			const stack = <any>container.querySelector("calendar-stack");
			await stack.updateComplete;
			await frames(3);
			const [first, second] = stack.timegrids;
			first.scrollToMinute(8 * 60);
			await frames(1);
			const [across] = await shown(first, "Across");
			const list = changes(stack);
			const scroll = second.scrollElement.getBoundingClientRect();
			const column = second.dayColumns[2];
			const rect = column.getBoundingClientRect();
			const to = {x: rect.left + rect.width / 2, y: scroll.top + Math.min(scroll.height / 2, 40)};
			assert.isBelow(to.y, window.innerHeight, "second row not on screen");
			const slot = second.slotAt(to.x, to.y);
			assert.isOk(slot, "no slot in the second row");
			await htmlDrag(across, eventPoint(across), to);
			assert.strictEqual(list.length, 1, "not moved");
			assert.strictEqual(iso(list[0].start), iso(slot.start));
			assert.strictEqual(iso(list[0].date), "2026-12-23T00:00");
		});

		it("a recurring event asks about the series; cancel sends nothing, series saves with the series id after the split question", async() =>
		{
			const record = event("Weekly", MONDAY, "10:00", "11:00", {
				id: "300", row_id: "300:1797238800", app_id: "300:1797238800", recur_type: 2, recur_date: "2026-12-14T09:00:00Z"
			});
			store(MONDAY, [record]);
			const grid = await timegrid();
			const [weekly] = await shown(grid, "Weekly");
			const answers = ["cancel", "series", Et2Dialog.OK_BUTTON];
			const original = Et2Dialog.show_dialog;
			(<any>Et2Dialog).show_dialog = (callback) =>
			{
				const button = answers.shift();
				window.setTimeout(() => callback(button), 0);
				return null;
			};
			try
			{
				const to = timePoint(grid.dayColumns[1], 13 * 60);
				await htmlDrag(weekly, eventPoint(weekly), to);
				await tick(5);
				assert.strictEqual(requests.length, 0, "saved after cancel");
				await htmlDrag(weekly, eventPoint(weekly), to);
				await tick(5);
			}
			finally
			{
				(<any>Et2Dialog).show_dialog = original;
			}
			const save = requests.find(r => r[0] === "calendar.calendar_uiforms.ajax_moveEvent");
			assert.isOk(save, JSON.stringify(requests));
			assert.strictEqual(save[1][0], "300");
			assert.strictEqual(iso(save[1][2]), "2026-12-15T13:00");
			assert.strictEqual(save[1][5], "2026-12-14T09:00:00Z");
		});

		it("an event that may not be edited is not moved", async() =>
		{
			store(MONDAY, [event("Locked", MONDAY, "10:00", "11:00", {class: "rowNoEdit"})]);
			const grid = await timegrid();
			const [locked] = await shown(grid, "Locked");
			const list = changes(grid);
			await htmlDrag(locked, eventPoint(locked), timePoint(grid.dayColumns[1], 13 * 60));
			await tick(5);
			assert.strictEqual(list.length, 0);
		});

		it("a drag of something in the view that is not an event does not start", async() =>
		{
			const grid = await timegrid();
			const header = grid.dayColumns[0].shadowRoot.querySelector(".daycol__all-day");
			const event = new DragEvent("dragstart", {bubbles: true, composed: true, cancelable: true, dataTransfer: new DataTransfer()});
			header.dispatchEvent(event);
			assert.isTrue(event.defaultPrevented);
			assert.isNull((<any>window).__egwActionDnDState?.draggedNode ?? null);
		});

		it("the drag image is a box with the title, and the event is marked as dragged meanwhile", async() =>
		{
			store(MONDAY, [event("Pictured", MONDAY, "10:00", "11:00")]);
			const grid = await timegrid();
			const [pictured] = await shown(grid, "Pictured");
			changes(grid);
			let helper = null, dragging = false;
			await htmlDrag(pictured, eventPoint(pictured), timePoint(grid.dayColumns[1], 12 * 60), {
				beforeDrop: () =>
				{
					helper = document.querySelector(".calendar_d-n-d_helper");
					dragging = pictured.dragging;
				}
			});
			assert.isOk(helper, "no drag image");
			assert.strictEqual(helper.textContent, "Pictured");
			assert.isTrue(dragging, "not marked as dragged");
			assert.isFalse(pictured.dragging, "still marked after the drag");
			assert.isNull(document.querySelector(".calendar_d-n-d_helper"), "drag image left in the page");
		});

		it("not cancelled, the view saves the move; an event dropped on the all-day area is sent as whole_day", async() =>
		{
			const short = event("Short", MONDAY, "10:00", "11:00");
			const day = wholeDay("Day", MONDAY, {non_blocking: false});
			store(MONDAY, [short, day]);
			const grid = await timegrid();
			const [s, d] = await shown(grid, "Short", "Day");
			await htmlDrag(s, eventPoint(s), allDayPoint(grid.dayColumns[1]));
			const first = requests.filter(r => r[0] === "calendar.calendar_uiforms.ajax_moveEvent");
			assert.strictEqual(first.length, 1, JSON.stringify(requests));
			assert.strictEqual(first[0][1][0], short.id);
			assert.strictEqual(iso(first[0][1][2]), "2026-12-15T00:00");
			assert.strictEqual(first[0][1][4], "whole_day", "a short event becomes a non-blocking whole day");

			await htmlDrag(d, eventPoint(d), allDayPoint(grid.dayColumns[2]));
			const second = requests.filter(r => r[0] === "calendar.calendar_uiforms.ajax_moveEvent")[1];
			assert.isOk(second, "whole-day event not saved");
			assert.strictEqual(second[1][4], "whole_day");
		});
	});

	describe("other owners", () =>
	{
		it("one column per owner: dragged straight into a column of a non-participant, Invite and Move to are offered", async() =>
		{
			store("20261215", [event("Mine", "20261215", "10:00", "11:00")], "5");
			store("20261215", [], "6");
			store("20261215", [event("Shared", "20261215", "12:00", "13:00", {participants: {"5": "A", "7": "A"}})], "7");
			const grid = await timegrid({start: "20261215", end: "20261215", owner: ["5", "6", "7"]});
			const [mine] = await shown(grid, "Mine");
			const list = changes(grid);
			const menus = catchPopup();
			try
			{
				let marker = null;
				await htmlDrag(mine, eventPoint(mine), timePoint(grid.dayColumns[1], 14 * 60), {
					beforeDrop: async() =>
					{
						marker = grid.marker;
					}
				});
				// Dropped, the marker stays while the user is asked what to do
				assert.strictEqual(grid.marker?.marker.label, "10:00 - 11:00", "marker gone with the drop");
				await tick(5);
				// The marker is at the event's own time, not where the pointer is
				assert.isTrue(marker?.column === grid.dayColumns[1], "marker not in the column dropped on");
				assert.strictEqual(marker.marker.start, 10 * 60);
				assert.strictEqual(marker.marker.end, 11 * 60);
				assert.strictEqual(marker.marker.label, "10:00 - 11:00");
				assert.strictEqual(menus.length, 1, "no menu");
				const offered = Object.keys(menus[0].links).filter(k => menus[0].links[k].enabled && menus[0].links[k].visible);
				assert.sameMembers(offered, [DROP_INVITE, DROP_CHANGE_PARTICIPANT]);
				assert.strictEqual(list.length, 0, "moved instead");

				// Choosing "Move to" in the menu
				const move = menus[0].links[DROP_CHANGE_PARTICIPANT].actionObj;
				move.execute(menus[0].selected, menus[0].target);
				await tick(5);
				assert.isNull(grid.marker, "marker left after the answer");
				assert.strictEqual(list.length, 1);
				assert.strictEqual(list[0].action, "change_participant");
				assert.deepEqual(list[0].targetOwner, ["6"]);
				assert.deepEqual(list[0].sourceOwner, ["5"]);
				assert.strictEqual(list[0].button, "single");
			}
			finally
			{
				menus.restore();
			}
		});

		it("dragged to a column of an owner who takes part, it is moved", async() =>
		{
			store("20261215", [event("Ours", "20261215", "10:00", "11:00", {participants: {"5": "A", "7": "A"}})], "5");
			store("20261215", [], "6");
			store("20261215", [], "7");
			const grid = await timegrid({start: "20261215", end: "20261215", owner: ["5", "6", "7"]});
			const [ours] = await shown(grid, "Ours");
			const list = changes(grid);
			await htmlDrag(ours, eventPoint(ours), timePoint(grid.dayColumns[2], 15 * 60));
			assert.strictEqual(list[0]?.action, "move");
			assert.deepEqual(list[0].targetOwner, ["7"]);
			assert.strictEqual(iso(list[0].start), "2026-12-15T15:00");
		});

		it("not cancelled, Invite saves with ajax_invite", async() =>
		{
			store("20261215", [event("Mine", "20261215", "10:00", "11:00")], "5");
			store("20261215", [], "6");
			const grid = await timegrid({start: "20261215", end: "20261215", owner: ["5", "6"]});
			const [mine] = await shown(grid, "Mine");
			const menus = catchPopup();
			try
			{
				await htmlDrag(mine, eventPoint(mine), timePoint(grid.dayColumns[1], 14 * 60));
				await tick(5);
				menus[0].links[DROP_INVITE].actionObj.execute(menus[0].selected, menus[0].target);
				await tick(5);
				const invite = requests.find(r => r[0] === "calendar.calendar_uiforms.ajax_invite");
				assert.isOk(invite, JSON.stringify(requests));
				assert.deepEqual(invite[1].slice(1), [["6"], []]);
			}
			finally
			{
				menus.restore();
			}
		});
	});

	describe("entries of other applications", () =>
	{
		/** Start a drag of an entry of another application, as its list would */
		function foreignDrag(id : string) : { transfer : DataTransfer, done : () => void }
		{
			egw_getObjectManager(id, true);
			const node = document.createElement("div");
			node.classList.add("drag--moving");
			document.body.append(node);
			const state = (<any>window).__egwActionDnDState ?? ((<any>window).__egwActionDnDState = {draggedNode: null});
			state.draggedNode = node;
			const transfer = new DataTransfer();
			transfer.setData("application/json", JSON.stringify({ddTypes: ["link"], selected: [{id}]}));
			return {
				transfer,
				done: () =>
				{
					state.draggedNode = null;
					node.remove();
				}
			};
		}

		it("dropped on an event, they are linked to it", async() =>
		{
			store(MONDAY, [event("Target", MONDAY, "10:00", "12:00")]);
			const grid = await timegrid();
			const [target] = await shown(grid, "Target");
			const list = changes(grid);
			const drag = foreignDrag("infolog::42");
			try
			{
				const point = eventPoint(target);
				await htmlDrag(document.body, {x: point.x - 200, y: point.y}, point, {start: false, transfer: drag.transfer});
				await tick(5);
			}
			finally
			{
				drag.done();
			}
			assert.strictEqual(list.length, 1, "not linked");
			assert.strictEqual(list[0].action, "link");
			assert.isTrue(list[0].event === target);
			assert.deepEqual(list[0].links, [{app: "infolog", id: "42"}]);
		});

		it("dropped on empty time, they ask for a new event there linked to them; files as app link", async() =>
		{
			const grid = await timegrid();
			const created : CalendarEventCreateDetail[] = [];
			grid.addEventListener("et2-event-create", (e : CustomEvent) =>
			{
				created.push(e.detail);
				e.preventDefault();
			});
			const drag = foreignDrag("filemanager::/home/demo/plan.odt");
			try
			{
				const point = timePoint(grid.dayColumns[1], 16 * 60);
				await htmlDrag(document.body, {x: point.x, y: point.y - 100}, point, {start: false, transfer: drag.transfer});
				await tick(5);
			}
			finally
			{
				drag.done();
			}
			assert.strictEqual(created.length, 1, "no new event asked for");
			assert.strictEqual(iso(created[0].start), "2026-12-15T16:00");
			assert.deepEqual(created[0].links, [{app: "link", id: "/home/demo/plan.odt"}]);
		});
	});
});
