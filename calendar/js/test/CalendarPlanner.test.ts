/**
 * calendar-planner and calendar-planner_row, events along time in rows
 *
 * Contract: the planner shows one row per owner (members for a group), per month or per category
 * as `groupBy` says, each titled; the header has the scales of the range, marks weekends and
 * today, leaves hidden weekend days out; clicking a header cell or a row title asks for another
 * range, grouping, owner or category (`et2-change`).  Events come from the day lists of all owners
 * together and are placed along their row by time (`--left` / `--width` as plannerPosition()
 * gives), overlapping ones in separate lanes, the row as high as its lanes.  A changed record
 * updates its row only: other rows keep their event list and elements.  set_value() puts events
 * into the cache; `hide_empty` leaves rows without events out; `filter` is the status filter;
 * groups whose members the owner options do not list are looked up once.  Registrations are
 * given up with the planner.
 *
 * Why it matters: the planner is the overview of who does what when; a wrong row, a missing event
 * or a planner that redraws everything for one change is what users see.
 *
 * Setup: calendarViewHarness (user 5 "Demo User", 6 "Second User", 7 "Third User", weeks from
 * Monday); the planner in a container of a fixed size; the week of Monday 2026-12-14.
 */
import {assert, fixture, html} from "@open-wc/testing";
import {
	addDays, CURRENT_USER, dataCallbacks, dataStore, daywiseId, event, frames, holidays, registrations, requests, resetHarness, stubEgw,
	stubs, text, todayYmd, unstubEgw, until, wholeDay
} from "./calendarViewHarness";
import {patchEgw} from "./calendarInteractionHarness";
import {CalendarPlanner} from "../CalendarPlanner/CalendarPlanner";
import {CalendarPlannerRow} from "../CalendarPlannerRow/CalendarPlannerRow";
import type {CalendarEvent} from "../CalendarEvent/CalendarEvent";
import type {CalendarChangeDetail} from "../CalendarView/CalendarView";
import {plannerPosition} from "../layout/plannerHeaders";
import {newEventOptions} from "../interactions/calendarDefaultActions";

const MONDAY = "20261214";
const SUNDAY = "20261220";

/** Store records and the day lists of all owners together, for every day of a range */
function storeDays(owner : string[], records : any[], from = MONDAY, to = SUNDAY)
{
	for(const record of records)
	{
		stubs.dataStoreUID("calendar::" + record.row_id, record);
	}
	const key = owner.length === 1 && owner[0] === CURRENT_USER ? "" : "-" + owner.join(",");
	for(let day = from; day <= to; day = addDays(day, 1))
	{
		const ids = records.filter(r => r.date === day ||
			r.start.substring(0, 10).replace(/-/g, "") < day && r.end.substring(0, 10).replace(/-/g, "") >= day).map(r => r.row_id);
		stubs.dataStoreUID("calendar_daywise::" + day + key, ids);
	}
}

async function planner(props : any = {}, size = "width: 60em; height: 30em") : Promise<CalendarPlanner>
{
	const container = await fixture<HTMLElement>(html`
		<div style="display: flex; flex-direction: column; ${size}">
			<calendar-planner
					.id=${"planner"}
					.owner=${props.owner ?? [CURRENT_USER]}
					.startDate=${props.start ?? MONDAY}
					.endDate=${props.end ?? SUNDAY}
					.groupBy=${props.groupBy ?? "user"}
					.showWeekend=${props.showWeekend ?? true}
					.ownerOptions=${props.ownerOptions ?? null}
					.categories=${props.categories ?? null}
					.category=${props.category ?? null}
					.hideEmpty=${!!props.hideEmpty}
					.statusFilter=${props.statusFilter ?? ""}
					?readonly=${!!props.readonly}
			></calendar-planner>
		</div>`);
	const element = container.querySelector("calendar-planner");
	await element.updateComplete;
	await Promise.all(element.rowElements.map(r => r.updateComplete));
	await frames(2);
	return element;
}

const rowIds = (p : CalendarPlanner) => p.rowElements.map(r => r.dataset.rowId);
const labels = (p : CalendarPlanner) => p.rowElements.map(r => text(r.shadowRoot.querySelector(".row__label")));
const eventsIn = (row : CalendarPlannerRow) => <CalendarEvent[]>Array.from(row.shadowRoot.querySelectorAll("calendar-event"));
const titlesIn = (row : CalendarPlannerRow) => eventsIn(row).map(e => e.value?.title);
const rowOf = (p : CalendarPlanner, id : string) => p.rowElements.find(r => r.dataset.rowId === id);
const cells = (p : CalendarPlanner, kind : string) =>
	Array.from(p.shadowRoot.querySelectorAll<HTMLElement>(`.planner__scale--${kind} .planner__cell`));

async function settled(p : CalendarPlanner)
{
	await p.updateComplete;
	await Promise.all(p.rowElements.map(r => r.updateComplete));
	await Promise.all(p.rowElements.flatMap(r => eventsIn(r).map(e => e.updateComplete)));
}

function changes(p : HTMLElement) : CalendarChangeDetail[]
{
	const list = [];
	p.addEventListener("et2-change", (e : CustomEvent) => list.push(e.detail));
	return list;
}

describe("calendar-planner", () =>
{
	before(async() => await stubEgw());
	after(() => unstubEgw());
	beforeEach(() => resetHarness());

	it("is the custom element calendar-planner, its rows calendar-planner_row", () =>
	{
		assert.strictEqual(customElements.get("calendar-planner"), CalendarPlanner);
		assert.strictEqual(customElements.get("calendar-planner_row"), CalendarPlannerRow);
	});

	describe("rows", () =>
	{
		it("by user: one row per owner sorted by name, a group's members instead of the group", async() =>
		{
			const options = [{value: "-3", label: "Team", resources: ["6", "7"]}];
			const p = await planner({owner: ["7", "-3", "5"], ownerOptions: options});
			await until(() => !labels(p).includes("?"));
			await settled(p);
			assert.deepEqual(labels(p), ["Demo User", "Second User", "Third User"]);
			assert.deepEqual(rowIds(p), ["5", "6", "7"]);
			assert.isTrue(rowOf(p, "5").current, "current user's row not marked");
			assert.strictEqual(rowOf(p, "6").dataset.participants, "6");
			assert.strictEqual(text(p.shadowRoot.querySelector(".planner__corner")), "User");
		});

		it("looks the members of an unknown group up once, then shows them", async() =>
		{
			const asked = [];
			const restore = await patchEgw({
				accountData: (id) =>
				{
					asked.push(id);
					return Promise.resolve({"6": "Second User", "7": "Third User"});
				}
			});
			try
			{
				const p = await planner({owner: ["-9"]});
				await until(() => p.rowElements.length === 2);
				await p.updateComplete;
				assert.deepEqual(rowIds(p), ["6", "7"]);
				p.requestUpdate();
				await p.updateComplete;
				assert.deepEqual(asked, [-9], "asked again");
			}
			finally
			{
				restore();
			}
		});

		it("by month: twelve rows from the start's month, 31 days each, days after the month's end greyed", async() =>
		{
			const p = await planner({groupBy: "month", start: "20260101", end: "20261231"});
			assert.strictEqual(p.rowElements.length, 12);
			assert.strictEqual(labels(p)[0], "January 2026");
			assert.strictEqual(labels(p)[11], "December 2026");
			const february = rowOf(p, "2026-01");
			const missing = february.shadowRoot.querySelector<HTMLElement>(".row__day--missing");
			assert.isOk(missing, "no grey part after the 28th");
			assert.strictEqual(missing.style.gridColumn, "29 / -1");
			assert.isNull(rowOf(p, "2026-00").shadowRoot.querySelector(".row__day--missing"), "January has 31 days");
			assert.strictEqual(text(p.shadowRoot.querySelector(".planner__corner")), "Month");
			assert.strictEqual(cells(p, "day_of_month").length, 31);
		});

		it("by category: none and the top level categories, or the chosen one with its sub-categories", async() =>
		{
			const categories = [
				{value: "10", label: "Projects", main: 10, children: [{value: "11", label: "Project A", main: 10}]},
				{value: "20", label: "Private", main: 20}
			];
			const p = await planner({groupBy: 0, categories});
			assert.deepEqual(labels(p), ["none", "Projects", "Private"]);
			assert.isTrue(rowOf(p, "10").hasChildren);
			p.category = "10";
			await settled(p);
			assert.deepEqual(rowIds(p), ["10", "11"]);
			assert.strictEqual(text(p.shadowRoot.querySelector(".planner__corner")), "Category");
		});

		it("hide_empty leaves rows without events out", async() =>
		{
			storeDays(["5", "6"], [event("Mine", "20261215", "10:00", "11:00")]);
			const p = await planner({owner: ["5", "6"], hideEmpty: true});
			await until(() => p.rowElements.length === 1);
			assert.deepEqual(rowIds(p), ["5"]);
			p.hideEmpty = false;
			await settled(p);
			assert.deepEqual(rowIds(p), ["5", "6"]);
		});

		it("hide_empty leaves the months of the yearly planner all shown", async() =>
		{
			const p = await planner({groupBy: "month", start: "20260101", end: "20261231", hideEmpty: true});
			await settled(p);
			assert.strictEqual(p.rowElements.length, 12, "months without events left out");
		});

		it("the template attribute cat_id (set as catId) chooses the categories", async() =>
		{
			const categories = [
				{value: "10", label: "Projects", main: 10, children: [{value: "11", label: "Project A", main: 10}]},
				{value: "20", label: "Private", main: 20}
			];
			const p = await planner({groupBy: 0, categories});
			(<any>p).catId = "10";
			await settled(p);
			assert.strictEqual(p.category, "10");
			assert.deepEqual(rowIds(p), ["10", "11"]);
		});

		it("an owner whose name is not found is looked up once, not on every regrouping", async() =>
		{
			const asked = [];
			const restore = await patchEgw({
				accounts: () => Promise.resolve([]),
				request: (method : string, params : any) =>
				{
					asked.push(params?.[0]);
					return Promise.resolve(null);
				}
			});
			try
			{
				const p = await planner({owner: ["5", "4711"]});
				await until(() => asked.length > 0);
				await frames(2);
				for(let i = 0; i < 4; i++)
				{
					p.hideEmpty = !p.hideEmpty;
					await settled(p);
					await frames(1);
				}
				assert.deepEqual(asked, ["4711"], "asked again");
				assert.include(labels(p), "?");
			}
			finally
			{
				restore();
			}
		});
	});

	describe("header", () =>
	{
		it("a week: months, weeks, days and hours; weekend days marked, left out when the weekend is hidden", async() =>
		{
			const p = await planner();
			assert.deepEqual(Array.from(p.shadowRoot.querySelectorAll(".planner__scale")).map(s => s.part[1]), ["months", "weeks", "days", "hours"]);
			const days = cells(p, "days");
			assert.strictEqual(days.length, 7);
			assert.strictEqual(text(days[0]), "Monday 14");
			assert.deepEqual(days.map(d => d.classList.contains("planner__cell--weekend")), [false, false, false, false, false, true, true]);
			assert.strictEqual(text(cells(p, "weeks")[0]), "Week 51");
			p.showWeekend = false;
			await settled(p);
			assert.strictEqual(cells(p, "days").length, 5);
			assert.strictEqual(getComputedStyle(p.shadowRoot.querySelector(".planner__scale--days")).getPropertyValue("--units").trim(), "5");
		});

		it("marks today and holidays, with the names as tooltip; today in the header only", async() =>
		{
			const today = todayYmd();
			holidays[addDays(today, 1)] = [{name: "Test holiday"}];
			const p = await planner({start: today, end: addDays(today, 2)});
			await until(() => !!p.shadowRoot.querySelector(".planner__cell--holiday"));
			const [cell, holiday] = cells(p, "days");
			assert.isTrue(cell.classList.contains("planner__cell--today"), "today not marked");
			assert.isTrue(holiday.classList.contains("planner__cell--holiday"), "holiday not marked");
			assert.strictEqual(holiday.title, "Test holiday");
			assert.isOk(p.shadowRoot.querySelector(".planner__now"), "no line at the current time");
			// The line is at the current time of the first of the three days, also when the end
			// date is given as the last day's last second
			const expected = () =>
			{
				const now = new Date();
				return 100 * (now.getHours() * 60 + now.getMinutes()) / (3 * 1440);
			};
			const shownAt = () => parseFloat(p.shadowRoot.querySelector<HTMLElement>(".planner__now-track").style.getPropertyValue("--now"));
			assert.closeTo(shownAt(), expected(), 0.05);
			p.endDate = new Date(p.endDate.getTime() - (p.endDate.getTime() % 86400000) + 86399000);
			await p.updateComplete;
			assert.closeTo(shownAt(), expected(), 0.05, "end of day as end date moved the line");
			// Behind the rows a holiday's column is marked, today's is not coloured
			const columns = Array.from(p.shadowRoot.querySelectorAll<HTMLElement>(".planner__layer--days .planner__column"));
			const transparent = (e : HTMLElement) => /^(transparent|rgba\(0, 0, 0, 0\))$/.test(getComputedStyle(e).backgroundColor);
			assert.isAtLeast(parseInt(getComputedStyle(cell).fontWeight), 600, "today not marked in the header");
			assert.isTrue(columns[1].classList.contains("planner__column--holiday"), "holiday not marked behind the rows");
			if(!columns[0].classList.contains("planner__column--weekend"))
			{
				assert.isTrue(transparent(columns[0]), "today's column is coloured behind the rows");
			}
		});

		it("the lines behind the rows and the titles' column run down to the bottom when the rows do not fill it", async() =>
		{
			const p = await planner();
			await settled(p);
			const scroll = p.shadowRoot.querySelector(".planner__scroll").getBoundingClientRect();
			const row = rowOf(p, CURRENT_USER).getBoundingClientRect();
			assert.isBelow(row.bottom, scroll.bottom - 100, "the rows fill the planner, nothing to check");
			const background = p.shadowRoot.querySelector(".planner__background").getBoundingClientRect();
			assert.approximately(background.top, row.top, 1, "background does not start at the first row");
			assert.approximately(background.bottom, scroll.bottom, 1, "background ends before the bottom");
			const day = p.shadowRoot.querySelector<HTMLElement>(".planner__layer--days .planner__column:nth-child(2)");
			assert.approximately(day.getBoundingClientRect().bottom, scroll.bottom, 1, "a day's line ends before the bottom");
			const filler = p.shadowRoot.querySelector(".planner__label-filler").getBoundingClientRect();
			assert.approximately(filler.top, row.bottom, 1);
			assert.approximately(filler.bottom, scroll.bottom, 1, "the titles' column ends before the bottom");
			assert.approximately(filler.right, row.left + rowOf(p, CURRENT_USER).shadowRoot.querySelector(".row__label").getBoundingClientRect().width, 1);
		});

		it("clicking a day, week, month or year asks for that range; a row title for that owner", async() =>
		{
			const p = await planner({owner: ["5", "6"], end: "20261227"});
			const list = changes(p);
			cells(p, "days")[1].querySelector<HTMLElement>(".planner__label").click();
			cells(p, "weeks")[0].querySelector<HTMLElement>(".planner__label").click();
			const month = cells(p, "months")[0].querySelectorAll<HTMLElement>(".planner__label");
			month[0].click();
			month[1].click();
			rowOf(p, "6").shadowRoot.querySelector<HTMLElement>(".row__label").click();
			assert.deepEqual(list.map(d => ({...d, date: d.date?.toJSON()})), [
				{plannerView: "day", date: "2026-12-15T00:00:00.000Z"},
				{plannerView: "week", date: "2026-12-14T00:00:00.000Z"},
				{plannerView: "month", date: "2026-12-01T00:00:00.000Z"},
				{sortby: "month", date: "2026-12-01T00:00:00.000Z"},
				{owner: ["6"], date: undefined}
			]);
		});

		it("read-only: nothing to click", async() =>
		{
			const p = await planner({readonly: true});
			const list = changes(p);
			cells(p, "days")[1].querySelector<HTMLElement>(".planner__label").click();
			rowOf(p, CURRENT_USER).shadowRoot.querySelector<HTMLElement>(".row__label").click();
			assert.strictEqual(list.length, 0);
			assert.isNull(p.shadowRoot.querySelector(".planner__label.et2_clickable"));
		});
	});

	describe("events", () =>
	{
		it("places events by time in their owner's row, overlapping ones on separate lanes", async() =>
		{
			const a = event("A", "20261215", "10:00", "11:00");
			const b = event("B", "20261215", "10:30", "12:00");
			const c = event("Second's", "20261216", "09:00", "10:00", {owner: "6", participants: {"6": "A"}});
			storeDays(["5", "6"], [a, b, c]);
			const p = await planner({owner: ["5", "6"]});
			await until(() => eventsIn(rowOf(p, "5")).length === 2 && eventsIn(rowOf(p, "6")).length === 1);
			await settled(p);
			const row = rowOf(p, "5");
			assert.deepEqual(titlesIn(row), ["A", "B"]);
			assert.deepEqual(titlesIn(rowOf(p, "6")), ["Second's"]);
			assert.strictEqual(row.lanes, 2);
			const axis = {start: new Date("2026-12-14T00:00:00Z"), end: new Date("2026-12-20T23:59:59Z"), grouping: <any>"user", showWeekend: true};
			const [ea, eb] = eventsIn(row);
			const left = plannerPosition(new Date(a.start), axis);
			assert.approximately(parseFloat(ea.style.getPropertyValue("--left")), left, 1e-9);
			assert.approximately(parseFloat(ea.style.getPropertyValue("--width")), plannerPosition(new Date(a.end), axis) - left, 1e-9);
			assert.deepEqual([ea.style.getPropertyValue("--lane"), eb.style.getPropertyValue("--lane")], ["0", "1"]);
			// Where it is drawn
			const area = row.shadowRoot.querySelector(".row__events").getBoundingClientRect();
			const box = ea.getBoundingClientRect();
			assert.approximately(box.left - area.left, area.width * left / 100, 1);
			assert.approximately(box.height * 2, area.height, 1, "a lane is half the row");
			assert.isAbove(rowOf(p, "5").getBoundingClientRect().height, rowOf(p, "6").getBoundingClientRect().height, "row not as high as its lanes");
		});

		it("events at the same time in lanes below each other are drawn apart, not as one bar", async() =>
		{
			const records = ["A", "B", "C"].map(title => event(title, "20261215", "10:00", "11:00"));
			storeDays([CURRENT_USER], records);
			const p = await planner();
			await until(() => eventsIn(rowOf(p, CURRENT_USER)).length === 3);
			await settled(p);
			const boxes = eventsIn(rowOf(p, CURRENT_USER))
				.map(e => e.shadowRoot.querySelector(".event").getBoundingClientRect())
				.sort((a, b) => a.top - b.top);
			for(let i = 1; i < boxes.length; i++)
			{
				assert.isAtLeast(boxes[i].top - boxes[i - 1].bottom, 1, "no gap between lane " + (i - 1) + " and " + i);
				assert.isAbove(boxes[i].height, 0);
			}
		});

		it("with the weekend hidden, events on the weekend only are not shown", async() =>
		{
			storeDays([CURRENT_USER], [event("Saturday", "20261219", "10:00", "11:00"), event("Friday", "20261218", "10:00", "11:00")]);
			const p = await planner({showWeekend: false});
			await until(() => eventsIn(rowOf(p, CURRENT_USER)).length > 0);
			await settled(p);
			assert.deepEqual(titlesIn(rowOf(p, CURRENT_USER)), ["Friday"]);
		});

		it("a narrow event (an hour of a week) can be taken by its middle, not only by its end", async() =>
		{
			storeDays([CURRENT_USER], [event("Hour", "20261215", "10:00", "11:00")]);
			const p = await planner({}, "width: 120em; height: 30em");
			await until(() => eventsIn(rowOf(p, CURRENT_USER)).length === 1);
			await settled(p);
			const element = eventsIn(rowOf(p, CURRENT_USER))[0];
			assert.isTrue(element.resizable, "the event should have a handle at its end");
			const box = element.getBoundingClientRect();
			assert.isBelow(box.width, 20, "not a narrow event");
			const atMiddle = element.shadowRoot.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
			assert.isFalse(atMiddle?.classList.contains("event__resize"), "the middle is the end's handle");
			const atEnd = element.shadowRoot.elementFromPoint(box.right - 0.5, box.top + box.height / 2);
			assert.isTrue(atEnd?.classList.contains("event__resize"), "no handle at the end");
		});

		it("in dark mode the events keep dark text on their light colours (the calendar's stylesheet)", async() =>
		{
			const style = document.createElement("style");
			style.textContent = await (await fetch("/calendar/templates/default/app.css")).text();
			document.head.append(style);
			document.documentElement.setAttribute("data-darkmode", "1");
			try
			{
				storeDays([CURRENT_USER], [event("Dark", "20261215", "10:00", "11:00")]);
				const p = await planner();
				await until(() => eventsIn(rowOf(p, CURRENT_USER)).length === 1);
				await settled(p);
				const box = eventsIn(rowOf(p, CURRENT_USER))[0].shadowRoot.querySelector(".event");
				assert.strictEqual(getComputedStyle(box).color, "rgb(0, 0, 0)", "no dark text in dark mode");
				assert.include(getComputedStyle(box).filter, "brightness", "not dimmed in dark mode");
			}
			finally
			{
				document.documentElement.removeAttribute("data-darkmode");
				style.remove();
			}
		});

		it("with the weekend hidden, an event on the weekend and after the range is not shown as a sliver at the edge", async() =>
		{
			const overWeekend = event("Sunday to Monday", "20261220", "10:00", "11:00", {end: "2026-12-21T11:00:00Z"});
			storeDays([CURRENT_USER], [overWeekend, event("Friday", "20261218", "10:00", "11:00")]);
			const p = await planner({showWeekend: false});
			await until(() => eventsIn(rowOf(p, CURRENT_USER)).length > 0);
			await settled(p);
			assert.deepEqual(titlesIn(rowOf(p, CURRENT_USER)), ["Friday"]);
			const scroll = p.shadowRoot.querySelector(".planner__scroll");
			assert.isAtMost(scroll.scrollWidth, scroll.clientWidth, "the planner scrolls sideways");
		});

		it("a changed record updates its row only; another row keeps its list and elements", async() =>
		{
			const mine = event("Mine", "20261215", "10:00", "11:00");
			const theirs = event("Theirs", "20261216", "10:00", "11:00", {owner: "6", participants: {"6": "A"}});
			storeDays(["5", "6"], [mine, theirs]);
			const p = await planner({owner: ["5", "6"]});
			await until(() => eventsIn(rowOf(p, "6")).length === 1 && eventsIn(rowOf(p, "5")).length === 1);
			await settled(p);
			const row5 = rowOf(p, "5");
			const row6 = rowOf(p, "6");
			const list5 = row5.events;
			const element5 = eventsIn(row5)[0];
			const element6 = eventsIn(row6)[0];
			let updates5 = 0;
			const original = row5.updated;
			row5.updated = function(...args)
			{
				updates5++;
				return original.apply(this, args);
			};
			stubs.dataStoreUID("calendar::" + theirs.row_id, {...theirs, title: "Theirs, renamed", end: "2026-12-16T12:00:00Z"});
			await until(() => eventsIn(row6)[0]?.value?.title === "Theirs, renamed");
			await settled(p);
			assert.strictEqual(rowOf(p, "5"), row5, "row re-created");
			assert.strictEqual(row5.events, list5, "other row's list changed");
			assert.strictEqual(eventsIn(row5)[0], element5, "other row's event re-created");
			assert.strictEqual(eventsIn(row6)[0], element6, "the changed event re-created");
			assert.strictEqual(updates5, 0, "other row updated");
			row5.updated = original;
		});

		it("an event moved to another day moves along the row, the day lists of all owners are stored anew", async() =>
		{
			const mine = event("Moving", "20261215", "10:00", "11:00");
			storeDays(["5", "6"], [mine]);
			const p = await planner({owner: ["5", "6"]});
			await until(() => eventsIn(rowOf(p, "5")).length === 1);
			const before = parseFloat(eventsIn(rowOf(p, "5"))[0].style.getPropertyValue("--left"));
			stubs.dataStoreUID("calendar::" + mine.row_id, {...mine, date: "20261217", start: "2026-12-17T10:00:00Z", end: "2026-12-17T11:00:00Z"});
			await until(() => parseFloat(eventsIn(rowOf(p, "5"))[0]?.style.getPropertyValue("--left")) > before);
			assert.include(dataStore.get("calendar_daywise::20261217-5,6"), mine.row_id);
			assert.notInclude(dataStore.get("calendar_daywise::20261215-5,6"), mine.row_id);
			assert.strictEqual(eventsIn(rowOf(p, "5")).length, 1);
		});

		it("the status filter (attribute filter) decides whose rows an event is in", async() =>
		{
			storeDays(["5", "6"], [event("Rejected by 6", "20261215", "10:00", "11:00", {participants: {"5": "A", "6": "R"}})]);
			const p = await planner({owner: ["5", "6"]});
			await until(() => eventsIn(rowOf(p, "5")).length === 1);
			assert.strictEqual(eventsIn(rowOf(p, "6")).length, 0);
			p.setAttribute("filter", "rejected");
			await settled(p);
			assert.strictEqual(p.statusFilter, "rejected");
			assert.strictEqual(eventsIn(rowOf(p, "6")).length, 1);
			assert.strictEqual(eventsIn(rowOf(p, "5")).length, 0);
		});

		it("set_value() puts a list of events into the cache, with the day lists of the owners", async() =>
		{
			const p = await planner({owner: ["5", "6"]});
			const long = event("Two days", "20261215", "20:00", "08:00", {end: "2026-12-16T08:00:00Z"});
			p.set_value([long, wholeDay("All day", "20261218")]);
			await until(() => eventsIn(rowOf(p, "5")).length === 2);
			assert.deepEqual(dataStore.get("calendar_daywise::20261215-5,6"), [long.row_id]);
			assert.deepEqual(dataStore.get("calendar_daywise::20261216-5,6"), [long.row_id]);
			assert.strictEqual(dataStore.get("calendar::" + long.row_id).title, "Two days");
		});

		it("set_value() keeps a day list the cache has already: the calendar shares it", async() =>
		{
			const shown = event("Shown in the calendar", "20261215", "10:00", "11:00");
			storeDays(["5", "6"], [shown]);
			const p = await planner({owner: ["5", "6"]});
			const other = event("Of a filtered value", "20261215", "12:00", "13:00");
			const later = event("Another day", "20261217", "12:00", "13:00");
			p.set_value([other, later]);
			await settled(p);
			assert.deepEqual(dataStore.get("calendar_daywise::20261215-5,6"), [shown.row_id], "the shared list was overwritten");
			assert.deepEqual(dataStore.get("calendar::" + other.row_id).title, "Of a filtered value");
		});

		it("an event a day list still names but that lies outside the range is not shown", async() =>
		{
			const inside = event("Inside", "20261215", "10:00", "11:00");
			const moved = event("Moved away", "20261222", "10:00", "11:00");
			storeDays([CURRENT_USER], [inside]);
			stubs.dataStoreUID("calendar::" + moved.row_id, moved);
			stubs.dataStoreUID(daywiseId("20261220"), [moved.row_id]);
			const p = await planner();
			await until(() => eventsIn(rowOf(p, CURRENT_USER)).length > 0);
			await settled(p);
			assert.deepEqual(titlesIn(rowOf(p, CURRENT_USER)), ["Inside"]);
		});

		it("events by month go into each month they touch; by category into their category's row", async() =>
		{
			const records = [
				event("Over the month end", "20261130", "20:00", "10:00", {end: "2026-12-01T10:00:00Z"}),
				event("Projects", "20261215", "10:00", "11:00", {category: "10"})
			];
			for(const r of records)
			{
				stubs.dataStoreUID("calendar::" + r.row_id, r);
			}
			for(let day = "20261101"; day <= "20261231"; day = addDays(day, 1))
			{
				stubs.dataStoreUID("calendar_daywise::" + day, records.filter(r => r.date === day || day === "20261201" && r.title === "Over the month end").map(r => r.row_id));
			}
			const p = await planner({groupBy: "month", start: "20261101", end: "20261231"});
			await until(() => eventsIn(rowOf(p, "2026-11")).length === 2);
			assert.deepEqual(titlesIn(rowOf(p, "2026-10")), ["Over the month end"]);
			p.groupBy = 0;
			p.categories = [{value: "10", label: "Projects", main: 10}];
			p.startDate = "20261214";
			p.endDate = "20261220";
			await until(() => !!rowOf(p, "10") && eventsIn(rowOf(p, "10")).length > 0);
			await settled(p);
			assert.deepEqual(titlesIn(rowOf(p, "10")), ["Projects"]);
		});

		it("gives up its registrations when removed", async() =>
		{
			const p = await planner({owner: ["5", "6"]});
			assert.strictEqual(registrations("calendar_daywise::20261214-5,6"), 1);
			p.parentElement.remove();
			assert.strictEqual(registrations("calendar_daywise::20261214-5,6"), 0);
			assert.isFalse(Array.from(dataCallbacks.values()).some(list => list.length), "registrations left");
		});
	});

	describe("place and time", () =>
	{
		it("slotAt() gives the row, the time along it, and the row's owner and category", async() =>
		{
			const p = await planner({owner: ["5", "6"]});
			const row = rowOf(p, "6");
			const point = row.pointAt(new Date("2026-12-16T13:10:00Z"));
			const slot = p.slotAt(point.x, point.y);
			assert.strictEqual(slot.column, <any>row);
			assert.deepEqual(slot.owner, ["6"]);
			assert.strictEqual(slot.date.toJSON(), "2026-12-14T00:00:00.000Z", "date is the row's start");
			assert.strictEqual(slot.start.toJSON(), "2026-12-16T13:00:00.000Z", "time snapped down to the slot");
			assert.strictEqual(slot.minute, (2 * 24 + 13) * 60);
			const header = p.shadowRoot.querySelector(".planner__header").getBoundingClientRect();
			assert.isNull(p.slotAt(point.x, header.top + 2), "a slot in the header");
			const label = row.shadowRoot.querySelector(".row__label").getBoundingClientRect();
			assert.isNull(p.slotAt(label.left + 2, point.y), "a slot on the row title");
		});

		it("a new event asked for in a category row gets the category (cat_id)", () =>
		{
			const options = newEventOptions(window.egw, {
				start: new Date("2026-12-16T13:00:00Z"), end: new Date("2026-12-16T14:00:00Z"), owner: ["5"],
				wholeDay: false, dragged: false, category: "10"
			});
			assert.strictEqual(options.cat_id, "10");
		});

		it("time labels show the day when more than one day is shown", async() =>
		{
			const p = await planner();
			const row = rowOf(p, CURRENT_USER);
			assert.strictEqual(p.timeLabel(2 * 1440 + 13 * 60, row), "Wed 16 13:00");
			p.endDate = MONDAY;
			await settled(p);
			assert.strictEqual(p.timeLabel(13 * 60, row), "13:00");
		});
	});
});
