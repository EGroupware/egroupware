/**
 * A page to look at the calendar views: calendar-stack with calendar-timegrid rows
 *
 * Contract: the page shows, at the default width and at a phone's width,
 * - a week that fits (one row, scrolled to the start of the working day),
 * - five weeks that do not fit and tip the stack to fixed (the stack scrolls, every row shows the
 *   working hours),
 * - a month in list mode (granularity 0),
 * - a single day with three owners, one column each.
 * Every view has its day columns and events laid out with a size; the modes are as listed.
 *
 * Why it matters: sizing is the part of the views that tests can only check in numbers; this page
 * is where it can be seen.
 *
 * To look at it, run
 *     npx web-test-runner calendar/js/test/CalendarViewFixturePage.test.ts --manual
 * and open the printed URL (eg. http://localhost:8000/) in a browser, then the test file in the
 * list.  The page is left as it is after the test ran.
 *
 * Setup: calendarViewHarness (stand-in egw, user 5 "Demo User", working day 9 - 17), with events
 * of the current week and month stored in its data store.  The stubs are left in place, so the
 * page keeps working when looked at.
 */
import {assert, nextFrame} from "@open-wc/testing";
import {html, render} from "lit";
import {addDays, event, frames, mondayOf, prefs, store, stubEgw, todayYmd, until, wholeDay} from "./calendarViewHarness";
import "../CalendarStack/CalendarStack";
import type {CalendarStack, CalendarStackRow} from "../CalendarStack/CalendarStack";

const TODAY = todayYmd();
const MONDAY = mondayOf(TODAY);

const week = (id : string, start : string, owner : string | string[] = "5") : CalendarStackRow =>
	({id, start_date: start, end_date: addDays(start, 6), owner});

/** Some events on every day of five weeks from the Monday of this week, for user 5 */
function fillWeeks()
{
	for(let d = 0; d < 35; d++)
	{
		const day = addDays(MONDAY, d);
		const records = [
			event("Stand-up " + day.substring(6), day, "09:00", "09:30", {category: "10"}),
			event("Workshop", day, "10:00", "12:30"),
			event("Review", day, "11:00", "12:00"),
			event("Late call", day, "19:00", "20:00")
		];
		if(d % 3 === 0)
		{
			records.push(wholeDay("Conference", day, {non_blocking: true}));
		}
		if(d % 5 === 0)
		{
			records.push(event("Early bird", day, "06:30", "07:30"));
		}
		store(day, records);
	}
}

/** Events of the three owners of the day view */
function fillOwners()
{
	for(const [owner, offset] of [["5", 0], ["6", 1], ["7", 2]] as [string, number][])
	{
		const participants = {[owner]: "A"};
		store(TODAY, [
			event("Meeting of " + owner, TODAY, `${String(9 + offset).padStart(2, "0")}:00`, `${String(10 + offset).padStart(2, "0")}:30`, {owner, participants}),
			event("Lunch", TODAY, "12:00", "13:00", {owner, participants})
		], owner);
	}
}

const views = (phone : boolean) => html`
	<h2>${phone ? "Phone width" : "Default width"}</h2>
	<div class="views ${phone ? "views--phone" : ""}">
		<h3>Week, fits</h3>
		<div class="frame"><calendar-stack class="week" .value=${[week("w", MONDAY)]}></calendar-stack></div>

		<h3>Five weeks: fixed</h3>
		<div class="frame"><calendar-stack class="weeks" .value=${[0, 1, 2, 3, 4].map(i => week("w" + i, addDays(MONDAY, 7 * i)))}></calendar-stack></div>

		<h3>Month, list</h3>
		<div class="frame"><calendar-stack class="month" .granularity=${0}
										   .value=${[0, 1, 2, 3, 4].map(i => week("m" + i, addDays(MONDAY, 7 * i)))}></calendar-stack></div>

		<h3>Day, three owners</h3>
		<div class="frame"><calendar-stack class="owners"
										   .value=${[{id: "d", start_date: TODAY, end_date: TODAY, owner: ["5", "6", "7"]}]}></calendar-stack></div>
	</div>`;

const pageStyles = html`
	<style>
		.calendar-view-fixture-page {
			font-family: sans-serif;
			font-size: 14px;
		}

		.views {
			display: grid;
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 1em 2em;
		}

		.views--phone {
			grid-template-columns: 23em 23em;
		}

		.views h3 {
			grid-column: 1 / -1;
			margin: 0.5em 0 0;
		}

		.frame {
			grid-column: 1 / -1;
			display: flex;
			flex-direction: column;
			height: 36em;
			border: 1px solid #999;
		}

		.views--phone .frame {
			grid-column: auto;
			height: 40em;
		}
	</style>`;

describe("calendar view fixture page", () =>
{
	let page : HTMLElement;
	const stacks = (selector : string) => Array.from(page.querySelectorAll<CalendarStack>("calendar-stack" + selector));

	before(async function()
	{
		this.timeout(20000);
		await stubEgw();
		prefs.birthdays_as_events = "";
		fillWeeks();
		fillOwners();
		page = document.createElement("div");
		page.className = "calendar-view-fixture-page";
		document.body.append(page);
		render(html`${pageStyles}${views(false)}${views(true)}`, page);
		const all = stacks("");
		await Promise.all(all.map(s => s.updateComplete));
		await nextFrame();
		await frames(4);
	});

	it("lays out every day column and event with a size", async() =>
	{
		for(const view of stacks(""))
		{
			for(const timegrid of view.timegrids)
			{
				for(const col of timegrid.dayColumns)
				{
					const box = col.getBoundingClientRect();
					assert.isAbove(box.width, 0, view.className + " " + col.dataset.date + " width");
					assert.isAbove(box.height, 0, view.className + " " + col.dataset.date + " height");
				}
			}
		}
		const week = stacks(".week")[0];
		assert.isTrue(await until(() => !!week.timegrids[0].dayColumns[0].shadowRoot.querySelector("calendar-event")));
		for(const el of Array.from(week.timegrids[0].dayColumns[0].shadowRoot.querySelectorAll<HTMLElement>("calendar-event")))
		{
			const box = el.getBoundingClientRect();
			assert.isAbove(box.width, 0);
			assert.isAbove(box.height, 0);
		}
	});

	it("week: fits, scrolled to the start of the working day", () =>
	{
		for(const view of stacks(".week"))
		{
			assert.isFalse(view.fixed);
			assert.approximately(view.timegrids[0].scrollMinute, 9 * 60, 3);
		}
	});

	it("five weeks: fixed, the stack scrolls", () =>
	{
		for(const view of stacks(".weeks"))
		{
			assert.isTrue(view.fixed);
			assert.isAbove(view.rowsElement.scrollHeight, view.rowsElement.clientHeight);
		}
	});

	it("month: list mode, never fixed", () =>
	{
		for(const view of stacks(".month"))
		{
			assert.isFalse(view.fixed);
			assert.isTrue(view.timegrids.every(t => t.list));
		}
	});

	it("day with three owners: one column each", () =>
	{
		for(const view of stacks(".owners"))
		{
			const timegrid = view.timegrids[0];
			assert.isTrue(timegrid.dailyOwner);
			assert.deepEqual(timegrid.dayColumns.map(c => c.dataset.owner), ["5", "6", "7"]);
		}
	});
});
