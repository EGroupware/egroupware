/**
 * A page to look at the planner: calendar-planner by user, by category and by month
 *
 * Contract: the page shows, at the default width and at a phone's width,
 * - a week by user, three owners,
 * - a month by user, one owner,
 * - a week by category,
 * - a year by month,
 * each with events of the current week and month.  Every row and event is laid out with a size,
 * the header and the row titles stay in view when the planner scrolls, at a phone's width the
 * planner scrolls sideways.
 *
 * Why it matters: sizing is the part of the planner that tests can only check in numbers; this
 * page is where it can be seen.
 *
 * To look at it, run
 *     npx web-test-runner calendar/js/test/CalendarPlannerFixturePage.test.ts --manual
 * and open the printed URL (eg. http://localhost:8000/) in a browser, then the test file in the
 * list.  The page is left as it is after the test ran.
 *
 * Setup: calendarViewHarness (stand-in egw, user 5 "Demo User", 6 "Second User", 7 "Third User"),
 * with events stored in its data store for the owners shown together; Shoelace's light theme for
 * the colours.  The stubs are left in
 * place, so the page keeps working when looked at.
 */
import {assert, nextFrame} from "@open-wc/testing";
import {html, render} from "lit";
import {addDays, event, frames, holidays, mondayOf, prefs, stubEgw, stubs, todayYmd, until, wholeDay} from "./calendarViewHarness";
import lightTheme from "@shoelace-style/shoelace/dist/themes/light.styles.js";
import "../CalendarPlanner/CalendarPlanner";
import type {CalendarPlanner} from "../CalendarPlanner/CalendarPlanner";

const TODAY = todayYmd();
const MONDAY = mondayOf(TODAY);
const FIRST = TODAY.substring(0, 6) + "01";
const YEAR = TODAY.substring(0, 4) + "0101";

const CATEGORIES = [
	{value: "10", label: "Projects", main: 10, children: [{value: "11", label: "Project A", main: 10}]},
	{value: "20", label: "Private", main: 20},
	{value: "30", label: "Travel", main: 30}
];

/** Events of a year, for the owners 5, 6 and 7, stored for every owner list the page shows */
function fill()
{
	const records = [];
	const add = (record) => records.push(record);
	for(let d = -40; d < 60; d++)
	{
		const day = addDays(MONDAY, d);
		const date = new Date(Date.UTC(parseInt(day.substring(0, 4)), parseInt(day.substring(4, 6)) - 1, parseInt(day.substring(6, 8))));
		if([0, 6].includes(date.getUTCDay()))
		{
			continue;
		}
		add(event("Stand-up", day, "09:00", "09:30", {category: "10", participants: {"5": "A", "6": "A"}}));
		if(d % 2 === 0)
		{
			add(event("Workshop", day, "10:00", "15:30", {category: "11", owner: "6", participants: {"6": "A", "7": "T"}}));
		}
		if(d % 3 === 0)
		{
			add(event("Review", day, "11:00", "12:00", {category: "20", owner: "7", participants: {"7": "A"}}));
		}
		if(d % 7 === 2)
		{
			add(wholeDay("Trip", day, {category: "30", end: day.substring(0, 4) + "-" + addDays(day, 2).substring(4, 6) + "-" +
					addDays(day, 2).substring(6, 8) + "T23:59:00Z", participants: {"5": "A"}}));
		}
	}
	for(let m = 0; m < 12; m++)
	{
		const day = TODAY.substring(0, 4) + String(m + 1).padStart(2, "0") + "10";
		add(event("Monthly", day, "14:00", "16:00", {participants: {"5": "A"}}));
		add(event("Long project", day, "08:00", "17:00", {end: TODAY.substring(0, 4) + "-" + String(m + 1).padStart(2, "0") + "-20T17:00:00Z", participants: {"5": "A"}}));
	}
	for(const record of records)
	{
		stubs.dataStoreUID("calendar::" + record.row_id, record);
	}
	holidays[addDays(MONDAY, 2)] = [{name: "A holiday"}];
	const from = YEAR;
	const to = TODAY.substring(0, 4) + "1231";
	for(const owner of ["", "-5,6,7"])
	{
		for(let day = from; day <= to; day = addDays(day, 1))
		{
			const ids = records.filter(r =>
			{
				const start = r.start.substring(0, 10).replace(/-/g, "");
				const end = r.end.substring(0, 10).replace(/-/g, "");
				return start <= day && day <= end;
			}).map(r => r.row_id);
			stubs.dataStoreUID("calendar_daywise::" + day + owner, ids);
		}
	}
}

const views = (phone : boolean) => html`
	<h2>${phone ? "Phone width" : "Default width"}</h2>
	<div class="views ${phone ? "views--phone" : ""}">
		<h3>Week by user, three owners</h3>
		<div class="frame"><calendar-planner class="user-week" group_by="user" .owner=${["5", "6", "7"]}
											 .startDate=${MONDAY} .endDate=${addDays(MONDAY, 6)}></calendar-planner></div>

		<h3>Month by user</h3>
		<div class="frame"><calendar-planner class="user-month" group_by="user" .owner=${["5"]}
											 .startDate=${FIRST} .endDate=${addDays(FIRST, 30)}></calendar-planner></div>

		<h3>Week by category</h3>
		<div class="frame"><calendar-planner class="category-week" group_by="0" .owner=${["5"]} .categories=${CATEGORIES}
											 .startDate=${MONDAY} .endDate=${addDays(MONDAY, 6)}></calendar-planner></div>

		<h3>Year by month</h3>
		<div class="frame"><calendar-planner class="year" group_by="month" .owner=${["5"]}
											 .startDate=${YEAR} .endDate=${TODAY.substring(0, 4) + "1231"}></calendar-planner></div>
	</div>`;

const pageStyles = html`
	<style>
		.calendar-planner-fixture-page {
			font-family: sans-serif;
			font-size: 14px;
		}

		.views {
			display: grid;
			grid-template-columns: minmax(0, 1fr);
			gap: 0.5em;
		}

		.views--phone {
			grid-template-columns: 26em;
		}

		.views h3 {
			margin: 0.5em 0 0;
		}

		.frame {
			display: flex;
			flex-direction: column;
			height: 24em;
			border: 1px solid #999;
		}
	</style>`;

describe("calendar planner fixture page", () =>
{
	let page : HTMLElement;
	const planners = (selector = "") => Array.from(page.querySelectorAll<CalendarPlanner>("calendar-planner" + selector));

	before(async function()
	{
		this.timeout(20000);
		await stubEgw();
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, lightTheme.styleSheet];
		prefs.birthdays_as_events = "";
		fill();
		page = document.createElement("div");
		page.className = "calendar-planner-fixture-page sl-theme-light";
		document.body.append(page);
		render(html`${pageStyles}${views(false)}${views(true)}`, page);
		await Promise.all(planners().map(p => p.updateComplete));
		await nextFrame();
		await frames(4);
	});

	it("lays out every row and event with a size", async() =>
	{
		for(const planner of planners())
		{
			assert.isAbove(planner.rowElements.length, 0, planner.className + ": no rows");
			assert.isTrue(await until(() => planner.rowElements.some(r => !!r.shadowRoot.querySelector("calendar-event"))),
				planner.className + ": no events");
			for(const row of planner.rowElements)
			{
				const box = row.getBoundingClientRect();
				assert.isAbove(box.width, 0, planner.className + " " + row.dataset.rowId + " width");
				assert.isAbove(box.height, 0, planner.className + " " + row.dataset.rowId + " height");
				for(const element of Array.from(row.shadowRoot.querySelectorAll("calendar-event")))
				{
					assert.isAbove(element.getBoundingClientRect().height, 0, planner.className + " event height");
				}
			}
		}
	});

	it("the rows: three owners, one owner, none + categories, twelve months", () =>
	{
		assert.strictEqual(planners(".user-week")[0].rowElements.length, 3);
		assert.strictEqual(planners(".user-month")[0].rowElements.length, 1);
		assert.strictEqual(planners(".category-week")[0].rowElements.length, 4);
		assert.strictEqual(planners(".year")[0].rowElements.length, 12);
	});

	it("at a phone's width the planner scrolls sideways, with the row titles in view", async() =>
	{
		const planner = planners(".user-month")[1];
		const scroll = planner.scrollElement;
		assert.isAbove(scroll.scrollWidth, scroll.clientWidth, "does not scroll sideways");
		scroll.scrollLeft = 100;
		await frames(2);
		const label = planner.rowElements[0].shadowRoot.querySelector(".row__label").getBoundingClientRect();
		assert.approximately(label.left, scroll.getBoundingClientRect().left, 1.5, "the row title scrolled away");
		scroll.scrollLeft = 0;
	});

	it("the header stays in view when the planner scrolls down", async() =>
	{
		const planner = planners(".year")[0];
		const scroll = planner.scrollElement;
		assert.isAbove(scroll.scrollHeight, scroll.clientHeight, "year does not scroll");
		scroll.scrollTop = 200;
		await frames(2);
		const header = planner.shadowRoot.querySelector(".planner__header").getBoundingClientRect();
		assert.approximately(header.top, scroll.getBoundingClientRect().top, 1.5, "the header scrolled away");
		scroll.scrollTop = 0;
	});
});
