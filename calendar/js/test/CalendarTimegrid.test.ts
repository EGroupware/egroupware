/**
 * calendar-timegrid, days side by side with a time scale
 *
 * Contract: the time grid shows one day column per day of its range (weekend left out when asked),
 * or one per owner for a single day with a few owners; its time scale is sized so the working hours
 * plus one hour fill what is visible below the header, it starts scrolled to the start of the
 * working day and keeps the hour at the top over a resize; `fixed` cuts it to the working hours
 * without inner scrolling, `list` (granularity 0) has no time scale.  The corner shows the week
 * number (or the owner's name), clicking it, the owner's name or a day's title asks for that view;
 * clicking an event opens it, right-clicking opens its context menu; the now line is shown on today
 * and its timer is released on disconnect; set_value() with days puts the events into the cache.
 *
 * Why it matters: this is the frame of the day and week views; a wrong scale, scroll position or
 * column set is the first thing users see.
 *
 * Setup: calendarViewHarness (stand-in egw, user 5 "Demo User", working day 9 - 17, weeks from
 * Monday).  The time grid is rendered in a container of a fixed size.
 */
import {assert, fixture, html} from "@open-wc/testing";
import {
	addDays, CURRENT_USER, dataStore, daywiseId, event, frames, mondayOf, prefs, resetHarness, store, stubEgw, text,
	todayYmd, unstubEgw, until
} from "./calendarViewHarness";
import {CalendarTimegrid} from "../CalendarTimegrid/CalendarTimegrid";
import type {CalendarEvent} from "../CalendarEvent/CalendarEvent";
import {dayScaleMetrics} from "../layout/timeScale";
import {EgwActionObject} from "../../../api/js/egw_action/EgwActionObject";

const MONDAY = "20261214";

async function timegrid(props : any = {}, size = "width: 60em; height: 40em") : Promise<CalendarTimegrid>
{
	const container = await fixture<HTMLElement>(html`
		<div style="display: flex; flex-direction: column; ${size}">
			<calendar-timegrid
					.id=${props.id ?? "tg"}
					.owner=${props.owner ?? CURRENT_USER}
					.startDate=${props.start ?? MONDAY}
					.endDate=${props.end ?? addDays(MONDAY, 6)}
					.granularity=${props.granularity ?? 30}
					.showWeekend=${props.showWeekend ?? true}
					.rowCount=${props.rowCount ?? 1}
					?readonly=${!!props.readonly}
			></calendar-timegrid>
		</div>`);
	const grid = container.querySelector("calendar-timegrid");
	await grid.updateComplete;
	await frames(2);
	return grid;
}

const dates = (grid : CalendarTimegrid) => grid.dayColumns.map(c => c.dataset.date);
const scaleOf = () => dayScaleMetrics({dayStart: 9, dayEnd: 17, granularity: 30}, 1).scale;

describe("calendar-timegrid", () =>
{
	before(async() => await stubEgw());
	after(() => unstubEgw());
	beforeEach(() => resetHarness());

	it("is the custom element calendar-timegrid", () =>
	{
		assert.strictEqual(customElements.get("calendar-timegrid"), CalendarTimegrid);
	});

	describe("days and owners", () =>
	{
		it("working hours: the property, else the preference, else 9 to 17; midnight is an hour, the end is after the start", async() =>
		{
			const grid = await timegrid({start: MONDAY, end: MONDAY});
			const hours = () => [grid.workdayStart, grid.workdayEnd];
			assert.deepEqual(hours(), [9, 17], "preferences of the harness");

			prefs.workdaystarts = "0";
			prefs.workdayends = "12";
			assert.deepEqual(hours(), [0, 12], "a working day starting at midnight");

			prefs.workdaystarts = null;
			prefs.workdayends = "";
			assert.deepEqual(hours(), [9, 17], "no preferences");

			prefs.workdaystarts = "22";
			prefs.workdayends = "6";
			assert.deepEqual(hours(), [22, 24], "an end before the start is the end of the day");
			prefs.workdayends = "22";
			assert.deepEqual(hours(), [22, 24], "an end at the start too");

			grid.dayStart = 0;
			grid.dayEnd = 30;
			assert.deepEqual(hours(), [0, 24], "properties win, kept within the day");
			await grid.updateComplete;
			assert.isAbove(grid.neededHeight, grid.headerHeight, "the working hours need room");
		});

		it("shows a column per day of a week, without the weekend when asked", async() =>
		{
			const grid = await timegrid();
			assert.deepEqual(dates(grid), [0, 1, 2, 3, 4, 5, 6].map(n => addDays(MONDAY, n)));
			grid.showWeekend = false;
			await grid.updateComplete;
			assert.deepEqual(dates(grid), [0, 1, 2, 3, 4].map(n => addDays(MONDAY, n)));
			assert.strictEqual(grid.days.length, 5);
		});

		it("shows a single day with a few owners as one column per owner, titled with the owner", async() =>
		{
			const grid = await timegrid({start: "20261215", end: "20261215", owner: ["5", "6", "7"]});
			assert.isTrue(grid.dailyOwner);
			assert.deepEqual(grid.dayColumns.map(c => c.dataset.owner), ["5", "6", "7"]);
			assert.deepEqual(dates(grid), ["20261215", "20261215", "20261215"]);
			await until(() => grid.dayColumns.every(c => c.label && !c.label.startsWith("Owner")));
			assert.deepEqual(grid.dayColumns.map(c => c.label), ["Demo User", "Second User", "Third User"]);
			assert.strictEqual(text(grid.shadowRoot.querySelector(".timegrid__corner")), "", "no week number in the corner");
		});

		it("shows a single day with as many owners as day_consolidate as one column for all", async() =>
		{
			prefs.day_consolidate = "3";
			const grid = await timegrid({start: "20261215", end: "20261215", owner: ["5", "6", "7"]});
			assert.isFalse(grid.dailyOwner);
			assert.deepEqual(grid.dayColumns.map(c => c.dataset.owner), ["5,6,7"]);
		});

		it("passes owner and settings to its day columns", async() =>
		{
			const grid = await timegrid({owner: ["5", "6"], granularity: 15});
			for(const col of grid.dayColumns)
			{
				assert.deepEqual(col.owner, ["5", "6"]);
				assert.strictEqual(col.granularity, 15);
			}
		});
	});

	describe("header", () =>
	{
		it("shows the week number in the corner; clicking it asks for that week", async() =>
		{
			const grid = await timegrid();
			const corner = <HTMLElement>grid.shadowRoot.querySelector(".timegrid__corner");
			assert.strictEqual(text(corner), "wk 51");
			let detail = null;
			grid.addEventListener("et2-change", (e : CustomEvent) => detail = e.detail);
			corner.click();
			assert.strictEqual(detail.view, "week");
			assert.strictEqual(detail.date.toISOString().substring(0, 10), "2026-12-14");
			assert.deepEqual(detail.owner, [CURRENT_USER]);
		});

		it("shows another user's name above the days; clicking it asks for that owner", async() =>
		{
			const grid = await timegrid({owner: "6"});
			await until(() => text(grid.shadowRoot.querySelector(".timegrid__owner")) === "Second User");
			const owner = <HTMLElement>grid.shadowRoot.querySelector(".timegrid__owner");
			assert.strictEqual(text(owner), "Second User");
			let detail = null;
			grid.addEventListener("et2-change", (e : CustomEvent) => detail = e.detail);
			owner.click();
			assert.deepEqual(detail, {owner: ["6"]});
		});

		it("a list of one other owner shows the name, not the week number; the user's own calendar the week number", async() =>
		{
			const grid = await timegrid({owner: ["6"]});
			await until(() => text(grid.shadowRoot.querySelector(".timegrid__owner")) === "Second User");
			assert.strictEqual(text(grid.shadowRoot.querySelector(".timegrid__corner")), "");
			for(const owner of [[CURRENT_USER], CURRENT_USER])
			{
				const own = await timegrid({owner});
				assert.match(text(own.shadowRoot.querySelector(".timegrid__corner")), /^wk \d+$/i);
				assert.isNull(own.shadowRoot.querySelector(".timegrid__owner"), "own name for " + JSON.stringify(owner));
			}
		});

		it("a row for one owner among several shows the owner's name, the user's own too; the week number where the days are titled", async() =>
		{
			const first = await timegrid({owner: CURRENT_USER, rowCount: 2});
			await until(() => !!text(first.shadowRoot.querySelector(".timegrid__owner")));
			assert.match(text(first.shadowRoot.querySelector(".timegrid__corner")), /^wk \d+$/i);

			const second = await timegrid({owner: "6", rowCount: 2});
			second.hideDayTitles = true;
			await second.updateComplete;
			assert.strictEqual(text(second.shadowRoot.querySelector(".timegrid__owner")), "Second User");
			assert.strictEqual(text(second.shadowRoot.querySelector(".timegrid__corner")), "");
		});

		it("shows no owner name for the user's own calendar", async() =>
		{
			const grid = await timegrid({owner: [CURRENT_USER]});
			assert.isNull(grid.shadowRoot.querySelector(".timegrid__owner"));
		});

		it("does not keep an owner name it no longer shows", async() =>
		{
			const grid = await timegrid({owner: "6"});
			await until(() => !!grid.shadowRoot.querySelector(".timegrid__owner"));
			const name = grid.shadowRoot.querySelector(".timegrid__owner");
			grid.owner = [CURRENT_USER];
			await grid.updateComplete;
			assert.isNull(grid.shadowRoot.querySelector(".timegrid__owner"));
			// The elements watched for their size: the removed name must not be held on to
			assert.notInclude((<any>grid)._size.observed, name);
		});

		it("a click on a day's title reaches the time grid's onchange with the time grid as widget", async() =>
		{
			const grid = await timegrid();
			let args = null;
			grid.onchange = (e, widget) => { args = [e.detail, widget]; };
			(<HTMLElement>grid.dayColumns[2].shadowRoot.querySelector(".daycol__title")).click();
			assert.strictEqual(args[0].view, "day");
			assert.strictEqual(args[0].date.toISOString().substring(0, 10), "2026-12-16");
			assert.strictEqual(args[1], grid);
		});

		it("headers of all days have the same height", async() =>
		{
			const grid = await timegrid();
			grid.dayColumns[3].label = "A long label that wraps onto more than one line in a narrow column";
			await grid.dayColumns[3].updateComplete;
			await frames(2);
			const heights = grid.dayColumns.map(c => (<HTMLElement>c.shadowRoot.querySelector(".daycol__header")).getBoundingClientRect().height);
			assert.isTrue(heights.every(h => Math.abs(h - heights[0]) < 1), heights.join(", "));
		});

		it("has truthful roles: a grid with a row of a row header and cells", async() =>
		{
			const grid = await timegrid();
			const base = grid.shadowRoot.querySelector("[part=base]");
			assert.strictEqual(base.getAttribute("role"), "grid");
			assert.strictEqual(grid.shadowRoot.querySelector(".timegrid__corner").getAttribute("role"), "rowheader");
			assert.isTrue(grid.dayColumns.every(c => c.getAttribute("role") === "gridcell"));
			assert.strictEqual(grid.shadowRoot.querySelector(".timegrid__rows").getAttribute("aria-hidden"), "true");
		});
	});

	describe("sizing", () =>
	{
		it("fit: the time scale is the visible height times 1440 / (working minutes + 60)", async() =>
		{
			const grid = await timegrid();
			const scroll = grid.scrollElement;
			const rows = <HTMLElement>grid.shadowRoot.querySelector(".timegrid__rows");
			const header = grid.shadowRoot.querySelector<HTMLElement>(".timegrid__corner").offsetHeight;
			const expected = scaleOf() * (scroll.clientHeight - header);
			assert.approximately(rows.offsetHeight, expected, 2);
			assert.approximately(scaleOf(), 1440 / (8 * 60 + 60), 0.001);
		});

		it("starts scrolled to the start of the working day, and keeps the minute at the top on a resize", async() =>
		{
			const grid = await timegrid();
			assert.approximately(grid.scrollMinute, 9 * 60, 2);
			grid.scrollToMinute(12 * 60);
			grid.scrollElement.dispatchEvent(new Event("scroll"));
			(<HTMLElement>grid.parentElement).style.height = "30em";
			await frames(3);
			assert.approximately(grid.scrollMinute, 12 * 60, 3);
		});

		it("scrolls to the start of the working day again when the granularity changes", async() =>
		{
			const grid = await timegrid();
			grid.scrollToMinute(14 * 60);
			grid.granularity = 15;
			await grid.updateComplete;
			await frames(2);
			assert.approximately(grid.scrollMinute, 9 * 60, 3);
		});

		it("fixed: no inner scrolling, at least one line per working time row, working day at the top", async() =>
		{
			const grid = await timegrid({}, "width: 60em; height: 10em");
			grid.fixed = true;
			await grid.updateComplete;
			await frames(3);
			const scroll = grid.scrollElement;
			// Nothing to scroll, but the scrolling container sticky parts stick to
			assert.strictEqual(getComputedStyle(scroll).overflowY, "hidden");
			assert.isAtMost(scroll.scrollHeight, scroll.clientHeight);
			assert.isAtLeast(scroll.offsetHeight + 1, grid.neededHeight - grid.shadowRoot.querySelector<HTMLElement>(".timegrid__owner")?.offsetHeight || 0);
			assert.isAbove(grid.neededHeight, grid.headerHeight);
			// The 9:00 row is at the top of the body
			const nine = grid.shadowRoot.querySelector<HTMLElement>('.timegrid__time[data-hour="9"][data-minute="0"]');
			const corner = grid.shadowRoot.querySelector<HTMLElement>(".timegrid__corner");
			assert.approximately(nine.getBoundingClientRect().top, corner.getBoundingClientRect().bottom, 2);
			// Only the rows of the working hours, and they fill the body down to the bottom
			const rows = Array.from(grid.shadowRoot.querySelectorAll<HTMLElement>(".timegrid__time")).map(r => r.dataset.hour);
			assert.deepEqual([...new Set(rows)], ["9", "10", "11", "12", "13", "14", "15", "16"]);
			assert.approximately(grid.shadowRoot.querySelector<HTMLElement>(".timegrid__rows").getBoundingClientRect().bottom,
				scroll.getBoundingClientRect().bottom, 1);
		});

		it("fixed: events are placed in the working hours, the earlier and later ones are out of view", async() =>
		{
			store(MONDAY, [
				event("Early", MONDAY, "06:00", "07:00"),
				event("Ten", MONDAY, "10:00", "11:00"),
				event("Late", MONDAY, "20:00", "21:00")
			]);
			const grid = await timegrid({}, "width: 60em; height: 10em");
			grid.fixed = true;
			await grid.updateComplete;
			await frames(3);
			const col = grid.dayColumns[0];
			assert.isTrue(await until(() => col.shadowRoot.querySelectorAll("calendar-event").length === 3));
			const day = col.shadowRoot.querySelector<HTMLElement>(".daycol__events").getBoundingClientRect();
			const scroll = grid.scrollElement.getBoundingClientRect();
			// The events part is the working hours, 9:00 - 17:00, and ends with the time grid
			assert.approximately(day.bottom, scroll.bottom, 1);
			const box = (title : string) => Array.from(col.shadowRoot.querySelectorAll<CalendarEvent>("calendar-event"))
				.find(e => e.value.title === title).getBoundingClientRect();
			const ten = box("Ten");
			assert.approximately(ten.top, day.top + day.height / 8, 1);
			assert.approximately(ten.height, day.height / 8, 1);
			assert.isAtMost(box("Early").bottom, day.top + 0.5);
			assert.isAtLeast(box("Late").top, day.bottom - 0.5);
			// A point in the events part is a time of the working hours
			assert.approximately(col.minuteAt(day.top + day.height / 2), 13 * 60, 1);
			// The indicator of later events sits at the end of the working hours
			assert.isTrue(await until(() => !!col.shadowRoot.querySelector(".daycol__hidden--after")));
			assert.approximately(col.shadowRoot.querySelector<HTMLElement>(".daycol__hidden--after").getBoundingClientRect().bottom, day.bottom, 1);
		});

		/**
		 * The full hours of the time scale as lines: [label top, line top, line left, line right,
		 * line width] of each label at a full hour, and the number of other labels with a line
		 */
		const hourLines = (grid : CalendarTimegrid) =>
		{
			const labels = Array.from(grid.shadowRoot.querySelectorAll<HTMLElement>(".timegrid__time"));
			const lines = labels.map(label =>
			{
				const row = label.parentElement;
				const box = row.getBoundingClientRect();
				return {
					hour: label.dataset.minute === "0", label: label.getBoundingClientRect().top, top: box.top,
					left: box.left, right: box.right, width: parseFloat(getComputedStyle(row).borderTopWidth) || 0
				};
			});
			return {full: lines.filter(l => l.hour), others: lines.filter(l => !l.hour && l.width > 0).length};
		};

		it("draws a line at each full hour across all days, behind the events, in line with the times", async() =>
		{
			for(const fixed of [false, true])
			{
				const grid = await timegrid({granularity: 30});
				grid.fixed = fixed;
				await grid.updateComplete;
				await frames(2);
				const {full, others} = hourLines(grid);
				assert.isAbove(full.length, 7, (fixed ? "fixed" : "fit") + ": the working hours at least");
				assert.strictEqual(others, 0, "no line at the half hours");
				const days = grid.dayColumns.map(c => c.getBoundingClientRect());
				for(const line of full)
				{
					assert.isAtLeast(line.width, 1, "a line");
					// The line, then the time right below it
					assert.approximately(line.top + line.width, line.label, 0.5, "at the time label");
					assert.isAtMost(line.left, days[0].left + 0.5, "from the first day");
					assert.isAtLeast(line.right, days[days.length - 1].right - 0.5, "to the last day");
				}
				// The days let the lines through
				for(const day of grid.dayColumns)
				{
					for(const element of [day, day.shadowRoot.querySelector(".daycol__events")])
					{
						const color = getComputedStyle(element).backgroundColor;
						// Past days and days of another month are shaded, see-through
						assert.match(color, /^(transparent|rgba\(\d+, \d+, \d+, 0(\.\d+)?\)|color\(srgb [\d. ]+\/ 0(\.\d+)?\))$/, "see-through: " + color);
					}
				}
				grid.parentElement.remove();
			}
		});

		it("keeps the hour lines at the times when the granularity changes", async() =>
		{
			const grid = await timegrid({granularity: 30});
			grid.granularity = 15;
			await grid.updateComplete;
			await frames(2);
			const {full, others} = hourLines(grid);
			assert.isAbove(full.length, 7);
			assert.strictEqual(others, 0);
			full.forEach(line => assert.approximately(line.top + line.width, line.label, 0.5));
		});

		it("list: granularity 0 reflects list, no time scale and no now line", async() =>
		{
			const today = todayYmd();
			const grid = await timegrid({granularity: 0, start: mondayOf(today), end: addDays(mondayOf(today), 6)});
			assert.isTrue(grid.list);
			assert.isTrue(grid.hasAttribute("list"));
			assert.isNull(grid.shadowRoot.querySelector(".timegrid__rows"));
			assert.isNull(grid.shadowRoot.querySelector(".timegrid__now"));
			assert.isTrue(grid.dayColumns.every(c => c.list));
		});
	});

	describe("now line", () =>
	{
		it("is shown in today's column and its timer is released on disconnect", async() =>
		{
			const today = todayYmd();
			const grid = await timegrid({start: mondayOf(today), end: addDays(mondayOf(today), 6)});
			const now = <HTMLElement>grid.shadowRoot.querySelector(".timegrid__now");
			assert.isNotNull(now);
			// Across today's column, at the current minute of the time scale
			const index = dates(grid).indexOf(today);
			const line = now.getBoundingClientRect();
			const column = grid.dayColumns[index].getBoundingClientRect();
			assert.approximately(line.left, column.left, 1);
			assert.approximately(line.right, column.right, 1);
			const rows = grid.shadowRoot.querySelector<HTMLElement>(".timegrid__rows").getBoundingClientRect();
			assert.approximately(line.top, rows.top + (<any>grid)._now / 1440 * rows.height, 1);
			assert.isNotNull((<any>grid)._nowTimer);
			grid.remove();
			assert.isNull((<any>grid)._nowTimer);
		});

		it("is not shown for a range without today", async() =>
		{
			const grid = await timegrid({start: "20200106", end: "20200112"});
			assert.isNull(grid.shadowRoot.querySelector(".timegrid__now"));
			assert.isNull((<any>grid)._nowTimer);
		});
	});

	describe("events", () =>
	{
		it("set_value() with days puts the events into the cache, and the days show them", async() =>
		{
			const grid = await timegrid();
			const a = event("A", "20261215", "09:00", "10:00");
			const b = event("B", "20261216", "11:00", "12:00");
			grid.set_value({id: "tg", owner: CURRENT_USER, "20261215": [a], "20261216": [b]});
			await grid.updateComplete;
			await until(() => grid.dayColumns.length === 2 && grid.dayColumns.every(c => c.shadowRoot?.querySelector("calendar-event")));
			assert.deepEqual(dates(grid), ["20261215", "20261216"]);
			assert.deepEqual(dataStore.get(daywiseId("20261215")), [a.row_id]);
			assert.notStrictEqual(dataStore.get("calendar::" + a.row_id), a, "a copy is stored");
		});

		it("a click on an event calls onclick, then opens it unless onclick returned false", async() =>
		{
			const a = event("A", MONDAY, "09:00", "10:00");
			store(MONDAY, [a]);
			const grid = await timegrid();
			await until(() => !!grid.dayColumns[0].shadowRoot.querySelector("calendar-event"));
			const element = <CalendarEvent>grid.dayColumns[0].shadowRoot.querySelector("calendar-event");
			let opened = 0;
			element.recurPrompt = <any>(() => { opened++; });
			let clicked = 0;
			grid.onclick = () => { clicked++; return false; };
			element.click();
			assert.strictEqual(clicked, 1);
			assert.strictEqual(opened, 0);
			grid.onclick = () => { clicked++; };
			element.click();
			assert.strictEqual(opened, 1);
		});

		it("a right click on an event opens its context menu; the action object is released on disconnect", async() =>
		{
			const a = event("A", MONDAY, "09:00", "10:00");
			store(MONDAY, [a]);
			const grid = await timegrid();
			await until(() => !!grid.dayColumns[0].shadowRoot.querySelector("calendar-event"));
			const element = <CalendarEvent>grid.dayColumns[0].shadowRoot.querySelector("calendar-event");
			const calls = [];
			const original = EgwActionObject.prototype.executeActionImplementation;
			EgwActionObject.prototype.executeActionImplementation = function(context, type)
			{
				calls.push([this.id, type, context.target, context.innerText]);
				return true;
			};
			try
			{
				const contextmenu = new MouseEvent("contextmenu", {bubbles: true, composed: true, cancelable: true, clientX: 10, clientY: 10});
				// The path of a DOM event is known while it is dispatched only
				let found = null;
				grid.addEventListener("contextmenu", (e) => found = grid.findActionTarget(e), {capture: true, once: true});
				element.dispatchEvent(contextmenu);
				// Booleans only: a failing comparison of DOM nodes or action objects hangs chai
				assert.deepEqual(calls.map(c => c.slice(0, 2)), [["calendar::" + a.row_id, "popup"]]);
				assert.isTrue(calls[0][2] === element, "the event is the target");
				// The menu's "Copy ..." takes the text the event shows, words apart
				assert.match(calls[0][3], /^09:00\b.* A$/);
				assert.notInclude(calls[0][3], "Time:", "not the accessible name");
				assert.isTrue(contextmenu.defaultPrevented);
				const {target, action} = found;
				assert.isTrue(target === element, "findActionTarget() finds the event");
				const container = action.parent;
				assert.strictEqual(container.id, "tg");
				const manager = container.parent;
				assert.isTrue(manager.children.includes(container));
				grid.remove();
				assert.isFalse(manager.children.includes(container), "container removed");
			}
			finally
			{
				EgwActionObject.prototype.executeActionImplementation = original;
			}
		});

		it("marks events above and below the visible hours in their day, and clicking scrolls to them", async() =>
		{
			const early = event("Early", MONDAY, "06:00", "06:30");
			const late = event("Late", MONDAY, "22:00", "22:30");
			const normal = event("Normal", MONDAY, "10:00", "11:00");
			store(MONDAY, [early, late, normal]);
			const grid = await timegrid({}, "width: 60em; height: 30em");
			const col = grid.dayColumns[0];
			assert.isTrue(await until(() => !!col.shadowRoot.querySelector(".daycol__hidden--before") && !!col.shadowRoot.querySelector(".daycol__hidden--after")));
			const before = <HTMLElement>col.shadowRoot.querySelector(".daycol__hidden--before");
			const after = <HTMLElement>col.shadowRoot.querySelector(".daycol__hidden--after");
			assert.include(text(before), "Early");
			assert.include(text(after), "Late");
			assert.isNull(col.shadowRoot.querySelector(".daycol__hidden--before ~ .daycol__hidden--before"));
			after.click();
			assert.isTrue(await until(() => grid.scrollMinute > 12 * 60));
			assert.isTrue(await until(() => !col.shadowRoot.querySelector(".daycol__hidden--after")), "Late is in view");
		});

		it("marks an event of which less than a px is below the header as out of view", async() =>
		{
			const edge = event("Edge", MONDAY, "08:00", "09:00");
			const normal = event("Normal", MONDAY, "10:00", "11:00");
			store(MONDAY, [edge, normal]);
			// A font size that gives the header a height of a fraction of a px
			const grid = await timegrid({}, "width: 60em; height: 30em; font-size: 13.3px");
			const col = grid.dayColumns[0];
			await until(() => !!col.shadowRoot.querySelector("calendar-event") && grid.headerHeight > 0);
			const corner = () => grid.shadowRoot.querySelector<HTMLElement>(".timegrid__corner").getBoundingClientRect().bottom;
			// Scroll so that between 0 and 1 px of the event's bottom is below the header
			const element = Array.from(col.shadowRoot.querySelectorAll<HTMLElement>("calendar-event")).find(e => (<any>e).value?.title === "Edge");
			grid.scrollElement.scrollTop += Math.floor(element.getBoundingClientRect().bottom - corner());
			await frames(3);
			const showing = element.getBoundingClientRect().bottom - corner();
			assert.isTrue(showing >= 0 && showing < 1, "setup: " + showing + " px below the header");
			assert.isTrue(await until(() => !!col.shadowRoot.querySelector(".daycol__hidden--before")), "Edge is out of view");
			assert.include(text(col.shadowRoot.querySelector(".daycol__hidden--before")), "Edge");
		});

		/**
		 * An event of the first day by its title, its box, the boxes of its time, its text and its
		 * title, and the gap its time keeps below the day headers when it stays in view
		 */
		const eventParts = (grid : CalendarTimegrid, title : string) =>
		{
			const element = Array.from(grid.dayColumns[0].shadowRoot.querySelectorAll<CalendarEvent>("calendar-event"))
				.find(e => e.value?.title === title);
			return {
				element,
				box: element.getBoundingClientRect(),
				gap: 0.4 * parseFloat(getComputedStyle(element.shadowRoot.querySelector<HTMLElement>(".event__content")).fontSize),
				header: element.shadowRoot.querySelector<HTMLElement>(".event__header").getBoundingClientRect(),
				text: element.shadowRoot.querySelector<HTMLElement>(".event__text").getBoundingClientRect(),
				title: element.shadowRoot.querySelector<HTMLElement>(".event__text .event__title").getBoundingClientRect()
			};
		};

		it("an event whose top is scrolled out of view keeps time and title at the top of its visible part, below the header", async() =>
		{
			store(MONDAY, [
				event("Long", MONDAY, "08:00", "17:00"),
				event("Short", MONDAY, "14:00", "14:30"),
				event("Late", MONDAY, "15:00", "23:30")
			]);
			const grid = await timegrid({}, "width: 60em; height: 30em");
			const col = grid.dayColumns[0];
			assert.isTrue(await until(() => col.shadowRoot.querySelectorAll("calendar-event").length === 3));
			assert.isTrue(await until(() => eventParts(grid, "Short").element.hasAttribute("small")), "setup: Short is small");
			const corner = () => grid.shadowRoot.querySelector<HTMLElement>(".timegrid__corner").getBoundingClientRect().bottom;

			// Scroll so that 12:00 is at the top of the visible part
			const long = eventParts(grid, "Long");
			grid.scrollElement.scrollTop += long.box.top + long.box.height * 4 / 9 - corner();
			await frames(3);

			const scrolled = eventParts(grid, "Long");
			assert.isBelow(scrolled.box.top, corner() - 10, "setup: the top of Long is out of view");
			assert.approximately(scrolled.header.top, corner() + scrolled.gap, 1, "time at the top of the visible part");
			assert.approximately(scrolled.text.top, scrolled.header.bottom, 0.5, "title below the time");
			assert.isBelow(scrolled.title.bottom, scrolled.box.bottom);
			// The line the day shows below its header for events above is not over the time
			assert.isAtMost(col.shadowRoot.querySelector<HTMLElement>(".daycol__indicator--before").getBoundingClientRect().bottom,
				scrolled.header.top + 0.5);
			assert.isAbove(scrolled.title.height, 0);

			// A small event and one cut off at the bottom keep their text at their top
			for(const title of ["Short", "Late"])
			{
				const parts = eventParts(grid, title);
				assert.isAbove(parts.box.top, corner(), "setup: " + title + " starts in view");
				assert.approximately(parts.header.top, parts.box.top, 1, title);
			}
			const late = eventParts(grid, "Late");
			assert.isAbove(late.box.bottom, grid.scrollElement.getBoundingClientRect().bottom, "setup: Late is cut off at the bottom");
			assert.approximately(late.text.top, late.header.bottom, 0.5);
		});

		it("an event whose text fills it keeps time and title in view too, the text cut off at its end", async() =>
		{
			store(MONDAY, [event("Wordy", MONDAY, "08:00", "17:00", {description: "word ".repeat(2000)})]);
			const grid = await timegrid({}, "width: 60em; height: 30em");
			const col = grid.dayColumns[0];
			assert.isTrue(await until(() => !!col.shadowRoot.querySelector("calendar-event[visible-lines]")));
			const corner = () => grid.shadowRoot.querySelector<HTMLElement>(".timegrid__corner").getBoundingClientRect().bottom;
			const before = eventParts(grid, "Wordy");
			assert.isAtLeast(before.text.bottom, before.box.bottom - 2 * before.header.height, "setup: the text fills the event");

			grid.scrollElement.scrollTop += before.box.top + before.box.height / 2 - corner();
			await frames(3);
			const scrolled = eventParts(grid, "Wordy");
			assert.isBelow(scrolled.box.top, corner() - 10, "setup: the top of Wordy is out of view");
			assert.approximately(scrolled.header.top, corner() + scrolled.gap, 1, "time at the top of the visible part");
			assert.approximately(scrolled.text.top, scrolled.header.bottom, 0.5, "title below the time");
		});

		it("fixed: an event starting before the working hours shows time and title at the top of the body row, under an owner's name", async() =>
		{
			store(MONDAY, [event("Early", MONDAY, "06:00", "12:00")], "6");
			const grid = await timegrid({owner: "6"}, "width: 60em; height: 20em");
			grid.fixed = true;
			await grid.updateComplete;
			await frames(3);
			const col = grid.dayColumns[0];
			assert.isTrue(await until(() => !!col.shadowRoot.querySelector("calendar-event") && !!grid.shadowRoot.querySelector(".timegrid__owner")));
			await frames(2);
			const body = col.shadowRoot.querySelector<HTMLElement>(".daycol__events").getBoundingClientRect().top;
			const early = eventParts(grid, "Early");
			assert.isBelow(early.box.top, body - 10, "setup: Early reaches above the working hours");
			assert.approximately(early.header.top, body + early.gap, 1, "time at the top of the body row");
			assert.approximately(early.text.top, early.header.bottom, 0.5);
		});

		it("a right click on empty time opens the menu of the view, not of an event; outside the days nothing", async() =>
		{
			const a = event("A", MONDAY, "09:00", "10:00");
			store(MONDAY, [a]);
			const grid = await timegrid();
			await until(() => !!grid.dayColumns[0].shadowRoot.querySelector("calendar-event"));
			const calls = [];
			const original = EgwActionObject.prototype.executeActionImplementation;
			EgwActionObject.prototype.executeActionImplementation = function(context, type, execType)
			{
				// A container object takes no part in a menu (it is left out of the selection)
				calls.push([this.id, type, execType, context.target, context.event, (this.flags & 1) === 0, this.iface.getWidget() === grid]);
				return true;
			};
			const manager = (<any>grid)._actions.actionManager;
			const menuAction = manager.addAction("popup", "cwc_menu_test", "Test");
			try
			{
				const column = grid.dayColumns[2];
				const rect = column.shadowRoot.querySelector(".daycol__events").getBoundingClientRect();
				const empty = new MouseEvent("contextmenu", {
					bubbles: true, composed: true, cancelable: true,
					clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2
				});
				column.shadowRoot.querySelector(".daycol__events").dispatchEvent(empty);
				// Booleans only: a failing comparison of DOM nodes or action objects hangs chai
				assert.deepEqual(calls.map(c => c.slice(0, 3)), [["tg:empty", "popup", 1]], "the view's own object, nothing selected");
				assert.isTrue(calls[0][5], "not a container object");
				assert.isTrue(calls[0][6], "its widget is the view, the actions find the time with its slotAt()");
				const emptyObject = (<any>grid)._actions.emptyObject;
				assert.isTrue(emptyObject.actionLinks.some(link => link.actionId === "cwc_menu_test"), "linked to the menu actions");
				// A bound popup implementation would get the next right click as well, and close the menu
				assert.lengthOf(emptyObject.registeredImpls, 0, "binds nothing to the view");
				assert.isTrue(calls[0][3] === grid, "the view is the target");
				assert.isTrue(calls[0][4] === empty, "the actions get the DOM event to find the time from");
				assert.isTrue(empty.defaultPrevented);

				const labels = grid.shadowRoot.querySelector(".timegrid__rows").getBoundingClientRect();
				const outside = new MouseEvent("contextmenu", {
					bubbles: true, composed: true, cancelable: true, clientX: labels.left + 2, clientY: rect.top + rect.height / 2
				});
				grid.shadowRoot.querySelector(".timegrid__rows").dispatchEvent(outside);
				assert.lengthOf(calls, 1, "nothing on the time scale");
				assert.isFalse(outside.defaultPrevented, "the browser's menu there");

				grid.readonly = true;
				await grid.updateComplete;
				column.shadowRoot.querySelector(".daycol__events").dispatchEvent(new MouseEvent("contextmenu", {
					bubbles: true, composed: true, cancelable: true,
					clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2
				}));
				assert.lengthOf(calls, 1, "nothing in a read-only view");
			}
			finally
			{
				menuAction.remove();
				EgwActionObject.prototype.executeActionImplementation = original;
			}
		});

		it("a read-only time grid opens nothing", async() =>
		{
			const a = event("A", MONDAY, "09:00", "10:00");
			store(MONDAY, [a]);
			const grid = await timegrid({readonly: true});
			await until(() => !!grid.dayColumns[0].shadowRoot.querySelector("calendar-event"));
			const element = <CalendarEvent>grid.dayColumns[0].shadowRoot.querySelector("calendar-event");
			let opened = 0;
			element.recurPrompt = <any>(() => { opened++; });
			element.click();
			assert.strictEqual(opened, 0);
		});
	});
});
