/**
 * Pointer and drag and drop interaction with the planner
 *
 * Contract: on empty space of a row, a click asks for a new event at that time (default length),
 * pressing and dragging along the row asks for one of the range covered (marker with the times
 * while dragging), for the row's owner and, in a category row, its category; never from a row's
 * title.  An event's right edge resizes it: its shown width follows the pointer
 * (`--resize-width`), releasing dispatches `et2-event-change` (action resize) with the new end,
 * saved with ajax_moveEvent when not cancelled.  An event dragged along its row moves to the time
 * under the pointer, with no offset; dragged into the row of an owner who is not a participant,
 * "Invite" and "Move to" are offered, and Invite saves with ajax_invite.  A right click on an
 * event opens its menu, on empty space of a row the view's menu.  A click on an event opens it.
 *
 * Why it matters: dragging in the planner is how users plan over days and people; a drop an hour
 * off, an invite that sends nothing or a new event at the wrong time breaks that.
 *
 * Setup: calendarViewHarness (user 5 "Demo User", 6 "Second User"); the planner of Monday 14 to
 * Friday 18 December 2026 for users 5 and 6, 60em wide; real pointer and drag event sequences.
 */
import {assert, fixture, html} from "@open-wc/testing";
import {addDays, CURRENT_USER, event, frames, requests, resetHarness, stubEgw, stubs, unstubEgw, until} from "./calendarViewHarness";
import {deepElementAt, htmlDrag, linkRegistry, mouse, patchEgw, pointer, pointerDrag, tick} from "./calendarInteractionHarness";
import "../CalendarPlanner/CalendarPlanner";
import type {CalendarPlanner} from "../CalendarPlanner/CalendarPlanner";
import type {CalendarPlannerRow} from "../CalendarPlannerRow/CalendarPlannerRow";
import type {CalendarEvent} from "../CalendarEvent/CalendarEvent";
import type {CalendarEventChangeDetail, CalendarEventCreateDetail} from "../CalendarView/CalendarView";
import {DROP_CHANGE_PARTICIPANT, DROP_INVITE} from "../controllers/CalendarDropController";
import {getPopupImplementation} from "../../../api/js/egw_action/EgwPopupActionImplementation";
import {EgwActionObject} from "../../../api/js/egw_action/EgwActionObject";

const MONDAY = "20261214";
const FRIDAY = "20261218";

function storeDays(owner : string[], records : any[])
{
	for(const record of records)
	{
		stubs.dataStoreUID("calendar::" + record.row_id, record);
	}
	for(let day = MONDAY; day <= FRIDAY; day = addDays(day, 1))
	{
		stubs.dataStoreUID("calendar_daywise::" + day + "-" + owner.join(","), records.filter(r => r.date === day).map(r => r.row_id));
	}
}

async function planner(props : any = {}) : Promise<CalendarPlanner>
{
	const container = await fixture<HTMLElement>(html`
		<div style="display: flex; flex-direction: column; width: 60em; height: 25em">
			<calendar-planner
					.id=${"planner"}
					.owner=${props.owner ?? ["5", "6"]}
					.startDate=${MONDAY}
					.endDate=${FRIDAY}
					.groupBy=${props.groupBy ?? "user"}
					.categories=${props.categories ?? null}
					.granularity=${30}
					?readonly=${!!props.readonly}
			></calendar-planner>
		</div>`);
	const element = container.querySelector("calendar-planner");
	await element.updateComplete;
	await frames(2);
	return element;
}

const rowOf = (p : CalendarPlanner, id : string) => p.rowElements.find(r => r.dataset.rowId === id);
const eventsIn = (row : CalendarPlannerRow) => <CalendarEvent[]>Array.from(row?.shadowRoot.querySelectorAll("calendar-event") ?? []);
const iso = (date : Date) => date.toISOString().substring(0, 16);

/** The point of a row at a time, a little right of it, inside the slot */
function at(row : CalendarPlannerRow, time : string, line = 0.5)
{
	const point = row.pointAt(new Date(time));
	const area = row.shadowRoot.querySelector(".row__events").getBoundingClientRect();
	return {x: point.x + 1, y: area.top + area.height * line};
}

async function shown(p : CalendarPlanner, row : string, title : string) : Promise<CalendarEvent>
{
	await until(() => eventsIn(rowOf(p, row)).some(e => e.value?.title === title));
	await frames(1);
	return eventsIn(rowOf(p, row)).find(e => e.value?.title === title);
}

function center(element : Element)
{
	const rect = element.getBoundingClientRect();
	return {x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2)};
}

function listen<T>(p : HTMLElement, type : string, cancel = true) : T[]
{
	const list = [];
	p.addEventListener(type, (e : CustomEvent) =>
	{
		list.push(e.detail);
		if(cancel)
		{
			e.preventDefault();
		}
	});
	return list;
}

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

describe("calendar-planner: pointer and drag and drop", () =>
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

	describe("new events", () =>
	{
		it("a click on empty space asks for an event at that time in the row's owner's calendar", async() =>
		{
			const p = await planner();
			const list = listen<CalendarEventCreateDetail>(p, "et2-event-create");
			const point = at(rowOf(p, "6"), "2026-12-16T10:00:00Z");
			pointer("pointerdown", point);
			pointer("pointerup", point, {buttons: 0});
			await tick();
			assert.strictEqual(list.length, 1);
			assert.strictEqual(iso(list[0].start), "2026-12-16T10:00");
			assert.strictEqual(iso(list[0].end), "2026-12-16T11:00");
			assert.deepEqual(list[0].owner, ["6"]);
			assert.isFalse(list[0].dragged);
		});

		it("pressing and dragging along a row asks for an event of the range, showing it while dragging", async() =>
		{
			const p = await planner();
			const list = listen<CalendarEventCreateDetail>(p, "et2-event-create");
			const row = rowOf(p, "5");
			await pointerDrag(at(row, "2026-12-15T09:00:00Z"), at(row, "2026-12-15T15:10:00Z"), {release: false, capture: p});
			assert.strictEqual(p.marker?.marker.kind, "create");
			assert.strictEqual(p.marker.marker.label, "Tue 15 09:00 - Tue 15 15:30");
			assert.isOk(row.shadowRoot.querySelector(".row__marker"), "no marker shown");
			const end = at(row, "2026-12-15T15:10:00Z");
			pointer("pointerup", end, {buttons: 0, target: p});
			await tick();
			assert.strictEqual(list.length, 1);
			assert.isTrue(list[0].dragged);
			assert.strictEqual(iso(list[0].start), "2026-12-15T09:00");
			assert.strictEqual(iso(list[0].end), "2026-12-15T15:30");
			assert.deepEqual(list[0].owner, ["5"]);
			assert.isNull(p.marker);
		});

		it("in a category row, the new event gets the row's category; nothing from a row's title", async() =>
		{
			const p = await planner({groupBy: 0, owner: ["5"], categories: [{value: "10", label: "Projects", main: 10}]});
			const list = listen<CalendarEventCreateDetail>(p, "et2-event-create");
			const row = rowOf(p, "10");
			const point = at(row, "2026-12-17T08:00:00Z");
			pointer("pointerdown", point);
			pointer("pointerup", point, {buttons: 0});
			await tick();
			assert.strictEqual(list[0]?.category, "10");
			assert.deepEqual(list[0].owner, ["5"]);
			const title = center(row.shadowRoot.querySelector(".row__label"));
			pointer("pointerdown", title);
			pointer("pointerup", title, {buttons: 0});
			await tick();
			assert.strictEqual(list.length, 1, "asked for an event from the title");
		});

		it("the mouse over empty space shows the time there", async() =>
		{
			const p = await planner();
			const row = rowOf(p, "5");
			pointer("pointermove", at(row, "2026-12-16T13:00:00Z"), {buttons: 0});
			await p.updateComplete;
			assert.strictEqual(p.marker?.marker.kind, "hover");
			assert.strictEqual(p.marker.marker.label, "Wed 16 13:00");
		});
	});

	describe("resizing", () =>
	{
		it("dragging the right edge changes the end; not cancelled, it is saved", async() =>
		{
			const record = event("Meeting", "20261215", "10:00", "11:00");
			storeDays(["5", "6"], [record]);
			const p = await planner();
			const element = await shown(p, "5", "Meeting");
			const handle = element.shadowRoot.querySelector(".event__resize");
			assert.isOk(handle, "no resize handle");
			const list = listen<CalendarEventChangeDetail>(p, "et2-event-change", false);
			const from = center(handle);
			const to = {x: at(rowOf(p, "5"), "2026-12-15T13:00:00Z").x, y: from.y};
			await pointerDrag(from, to, {release: false});
			assert.isTrue(element.resizing);
			const width = parseFloat(element.style.getPropertyValue("--resize-width"));
			assert.isAbove(width, parseFloat(element.style.getPropertyValue("--width")), "shown width did not follow");
			assert.strictEqual(p.marker?.marker.label, "Tue 15 10:00 - Tue 15 13:00");
			const target = deepElementAt(to.x, to.y);
			pointer("pointerup", to, {buttons: 0, target});
			mouse("mouseup", to, target);
			await tick();
			assert.strictEqual(list.length, 1);
			assert.strictEqual(list[0].action, "resize");
			assert.strictEqual(iso(list[0].start), "2026-12-15T10:00");
			assert.strictEqual(iso(list[0].end), "2026-12-15T13:00");
			assert.strictEqual(list[0].duration, 3 * 3600);
			const saved = requests.find(r => r[0] === "calendar.calendar_uiforms.ajax_moveEvent");
			assert.isOk(saved, "not saved: " + JSON.stringify(requests.map(r => r[0])));
		});

		it("read-only: no handle", async() =>
		{
			storeDays(["5", "6"], [event("Fixed", "20261215", "10:00", "11:00")]);
			const p = await planner({readonly: true});
			const element = await shown(p, "5", "Fixed");
			assert.isNull(element.shadowRoot.querySelector(".event__resize"));
		});
	});

	describe("drag and drop", () =>
	{
		it("an event dropped further along its row moves to the time under the pointer", async() =>
		{
			const record = event("Moving", "20261215", "10:00", "11:00");
			storeDays(["5", "6"], [record]);
			const p = await planner();
			const element = await shown(p, "5", "Moving");
			const list = listen<CalendarEventChangeDetail>(p, "et2-event-change");
			// Taken at its middle, dropped with its middle over Thursday 14:00: it starts at 14:00
			await htmlDrag(element, center(element), at(rowOf(p, "5"), "2026-12-17T14:00:00Z"));
			assert.strictEqual(list.length, 1, "not moved");
			assert.strictEqual(list[0].action, "move");
			assert.strictEqual(iso(list[0].start), "2026-12-17T14:00");
			assert.strictEqual(list[0].duration, 3600);
			assert.deepEqual(list[0].targetOwner, ["5"]);
		});

		it("dropped in the row of an owner who is not a participant, Invite and Move to are offered; Invite saves", async() =>
		{
			const record = event("Mine", "20261215", "10:00", "11:00");
			storeDays(["5", "6"], [record]);
			const p = await planner();
			const element = await shown(p, "5", "Mine");
			const list = listen<CalendarEventChangeDetail>(p, "et2-event-change", false);
			const menus = catchPopup();
			try
			{
				let marker = null;
				// Dropped at another time of the row: the marker stays at the event's own time
				await htmlDrag(element, center(element), at(rowOf(p, "6"), "2026-12-17T14:00:00Z"), {
					beforeDrop: async() =>
					{
						marker = p.marker;
					}
				});
				assert.strictEqual(marker?.marker.kind, "drop");
				assert.isTrue(marker.column === rowOf(p, "6"), "marker not in the row dropped on");
				assert.strictEqual(marker.marker.label, "Tue 15 10:00 - Tue 15 11:00");
				await tick(5);
				assert.strictEqual(menus.length, 1, "no menu");
				const offered = Object.keys(menus[0].links).filter(k => menus[0].links[k].enabled && menus[0].links[k].visible);
				assert.sameMembers(offered, [DROP_INVITE, DROP_CHANGE_PARTICIPANT]);
				menus[0].links[DROP_INVITE].actionObj.execute(menus[0].selected, menus[0].target);
				await tick(5);
				assert.strictEqual(list[0]?.action, "invite");
				assert.deepEqual(list[0].targetOwner, ["6"]);
				const invite = requests.find(r => r[0] === "calendar.calendar_uiforms.ajax_invite");
				assert.isOk(invite, "Invite sent nothing");
				assert.deepEqual(invite[1].slice(1), [["6"], []]);
			}
			finally
			{
				menus.restore();
			}
		});
	});

	describe("menus and clicks", () =>
	{
		it("a right click on an event opens its menu, on empty space of a row the planner's own", async() =>
		{
			const record = event("Menu", "20261215", "10:00", "11:00");
			storeDays(["5", "6"], [record]);
			const p = await planner();
			const element = await shown(p, "5", "Menu");
			const calls = [];
			const original = EgwActionObject.prototype.executeActionImplementation;
			EgwActionObject.prototype.executeActionImplementation = function(context, type)
			{
				calls.push([this.id, type, context.target === p]);
				return true;
			};
			try
			{
				element.dispatchEvent(new MouseEvent("contextmenu", {bubbles: true, composed: true, cancelable: true, ...{clientX: center(element).x, clientY: center(element).y}}));
				const empty = at(rowOf(p, "6"), "2026-12-17T09:00:00Z");
				const area = rowOf(p, "6").shadowRoot.querySelector(".row__events");
				const menu = new MouseEvent("contextmenu", {bubbles: true, composed: true, cancelable: true, clientX: empty.x, clientY: empty.y});
				let slot = null;
				p.addEventListener("contextmenu", (e : MouseEvent) => slot = p.slotAt(e.clientX, e.clientY), {once: true});
				area.dispatchEvent(menu);
				assert.deepEqual(calls.map(c => c.slice(0, 2)), [["calendar::" + record.row_id, "popup"], ["planner:empty", "popup"]]);
				assert.isTrue(calls[1][2], "the planner is the target");
				const links = (<any>p)._actions.emptyObject.actionLinks.map(link => link.actionId);
				assert.isTrue(links.every(id => id === "add"), "only \"Add\" on empty space of a row");
				assert.strictEqual(iso(slot.start), "2026-12-17T09:00");
				assert.deepEqual(slot.owner, ["6"]);
			}
			finally
			{
				EgwActionObject.prototype.executeActionImplementation = original;
			}
		});

		it("a click on an event opens it", async() =>
		{
			storeDays(["5", "6"], [event("Open me", "20261215", "10:00", "11:00")]);
			const p = await planner();
			const element = await shown(p, "5", "Open me");
			let opened = 0;
			element.recurPrompt = <any>(() => { opened++; });
			element.click();
			assert.strictEqual(opened, 1);
		});
	});
});
