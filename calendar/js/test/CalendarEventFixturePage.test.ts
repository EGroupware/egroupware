/**
 * A page to look at calendar-event, placed as the calendar views place it
 *
 * Contract: events are drawn in a day column (by time, overlapping events side by side), in the
 * all-day area, in a list and in planner rows, once at the default width and once at a phone's
 * width with the mobile attribute.  Every event gets a size from its custom properties.  Of n
 * overlapping events in a day column (n > 1), the first keeps the column from 6% to 70% of its
 * width, the others start at 6% + 94% * column / n and end at 98%: the first is overlapped by the
 * others, which are drawn above it.  On the phone width there is no tooltip.
 *
 * Why it matters: positioning moved from the views' code into the event's styles; this page is
 * where that can be seen, and the assertions keep it from silently falling apart.
 *
 * To look at it, run
 *     npx web-test-runner calendar/js/test/CalendarEventFixturePage.test.ts --manual
 * and open the printed URL (eg. http://localhost:8000/) in a browser, then the test file in the
 * list.  The page is left as it is after the test ran.  Hovering an event shows nothing: the
 * stand-in tooltip only records that it would be shown.
 *
 * Setup: a stand-in egw object (translation returns the phrase, 24 hour times, user 5), a category
 * stylesheet made in the page (category 10 red, 11 blue, 12 green).  Records come from
 * fixtures/events.ts.
 */
import {assert, nextFrame} from "@open-wc/testing";
import {html, render, TemplateResult} from "lit";
import "./CalendarAppImportStub";
import {CATEGORIES, CURRENT_USER, EVENTS} from "./fixtures/events";
import "../CalendarEvent/CalendarEvent";
import type {CalendarEvent} from "../CalendarEvent/CalendarEvent";
import {CategoryStylesheetController} from "../CalendarEvent/CategoryStylesheetController";

const globals : any = window;
/** Elements a tooltip was bound to */
const tooltips : HTMLElement[] = [];

const stubs = {
	lang: (text : string, ...args : any[]) => args.reduce((t, arg, i) => t.replace('%' + (i + 1), arg), text),
	image: (name : string, app? : string) => '/api/templates/default/images/' + name + '.svg',
	user: (field : string) => field === 'account_id' ? CURRENT_USER : field === 'apps' ? {} : null,
	preference: (name : string) => ({timeformat: '24', dateformat: 'Y-m-d'})[name] ?? null,
	link_get_registry: () => undefined,
	tooltipBind: (elem : HTMLElement) => { tooltips.push(elem); },
	tooltipUnbind: () => {},
	debug: () => {},
	getCache: (name : string) => name === 'Et2Select' ? {'ET2-SELECT-CAT_RO_true,,calendar,calendar': CATEGORIES} : {},
	dataHasUID: () => true,
	dataGetUIDdata: () => null,
	dataStoreUID: () => {},
	dataRegisterUID: () => {},
	dataUnregisterUID: () => {}
};

/** A record of the fixtures, on another time and in a category */
function record(name : string, start : string, end : string, extra = {}) : any
{
	const {start_m, end_m, ...rest} = JSON.parse(JSON.stringify(EVENTS[name]));
	return {...rest, start: '2026-12-15T' + start + ':00Z', end: '2026-12-15T' + end + ':00Z', date: '20261215', ...extra};
}

const minutes = (time : string) => parseInt(time.substring(0, 2)) * 60 + parseInt(time.substring(3));

/** A day column event: placed by minutes and lane */
const timed = (mobile : boolean, name : string, start : string, end : string, lane = 0, lanes = 1, extra = {}) => html`
	<calendar-event ?mobile=${mobile} .value=${record(name, start, end, extra)}
					style="--start: ${minutes(start)}; --end: ${minutes(end)}; --lane: ${lane}; --lanes: ${lanes}"></calendar-event>`;

function views(mobile : boolean) : TemplateResult
{
	return html`
		<h2>${mobile ? "Phone width, mobile" : "Default width"}</h2>
		<div class="views ${mobile ? 'views--mobile' : ''}">
			<h3>All-day area</h3>
			<div class="all-day">
				<calendar-event layout="all-day" ?mobile=${mobile}
								.value=${record('whole day', '00:00', '23:59', {category: '10'})}></calendar-event>
				<calendar-event layout="all-day" ?mobile=${mobile}
								.value=${record('whole day, non-blocking', '00:00', '23:59')}></calendar-event>
			</div>

			<h3>Day column, 07:00 - 15:00</h3>
			<div class="day-scroll">
				<div class="day-column">
					${timed(mobile, 'plain timed', '08:00', '09:00', 0, 1, {category: '10'})}
					${timed(mobile, '90 minutes', '09:30', '11:00', 0, 2)}
					${timed(mobile, '30 minutes', '09:30', '10:00', 1, 2, {category: '11'})}
					${timed(mobile, '15 minutes', '11:15', '11:30')}
					${timed(mobile, 'me unknown', '12:00', '12:45')}
					${timed(mobile, 'everything at once', '13:00', '14:30', 0, 3, {category: '12'})}
					${timed(mobile, 'other unknown, me accepted', '13:00', '14:00', 1, 3)}
					${timed(mobile, 'long title and location', '13:30', '15:00', 2, 3)}
				</div>
			</div>

			<h3>List</h3>
			<div class="list">
				<calendar-event layout="list" ?mobile=${mobile} .value=${record('plain timed', '08:00', '09:00')}></calendar-event>
				<calendar-event layout="list" ?mobile=${mobile}
								.value=${record('several categories', '10:00', '11:00')}></calendar-event>
			</div>

			<h3>Planner row, 06:00 - 18:00, two lanes</h3>
			<div class="planner-row">
				<calendar-event layout="planner" ?mobile=${mobile} .value=${record('plain timed', '08:00', '10:00', {category: '10'})}
								style="--left: 16.67; --width: 16.67; --lane: 0; --lanes: 2"></calendar-event>
				<calendar-event layout="planner" ?mobile=${mobile} .value=${record('me unknown', '09:00', '12:00')}
								style="--left: 25; --width: 25; --lane: 1; --lanes: 2"></calendar-event>
				<calendar-event layout="planner" ?mobile=${mobile} .value=${record('high priority', '13:00', '17:00', {category: '11'})}
								style="--left: 58.33; --width: 33.33; --lane: 0; --lanes: 2"></calendar-event>
			</div>
		</div>`;
}

const pageStyles = html`
	<style>
		body {
			font-family: sans-serif;
			font-size: 13px;
		}

		.views {
			max-width: 60em;
			margin-bottom: 2em;
		}

		.views--mobile {
			/* About a phone's width */
			width: 26em;
		}

		.all-day {
			display: flex;
			gap: 0.2em;
			background: #f4f4f4;
			padding: 0.2em 0;
		}

		/* 3em per hour; the whole day is in the column, the scroll container shows 07:00 - 15:00 */
		.day-scroll {
			height: 24em;
			overflow: hidden;
			border: 1px solid #ccc;
		}

		.day-column {
			position: relative;
			height: 72em;
			margin-top: -21em;
			background: repeating-linear-gradient(to bottom, #fff 0 2.9em, #ddd 2.9em 3em);
		}

		.list calendar-event {
			margin-bottom: 0.2em;
		}

		.planner-row {
			position: relative;
			height: 4em;
			border: 1px solid #ccc;
			background: repeating-linear-gradient(to right, #fff 0 8.23%, #eee 8.23% 8.33%);
		}
	</style>`;

describe('calendar-event fixture page', () =>
{
	before(async() =>
	{
		const module_egw = (await import('/api/js/jsapi/egw_global.js' as any)).egw;
		for(const egw of new Set([globals.egw, module_egw].filter(Boolean)))
		{
			Object.assign(egw, stubs);
		}
		const css = [[10, '#cc3333'], [11, '#3366cc'], [12, '#33aa55']].map(([id, color]) =>
			`:root, :host {--cat-${id}-color: ${color}} :host(.cat_${id}), .cat_${id} {--category-color: ${color}} ` +
			`div.cat_${id}, span.cat_${id} {background-color: ${color}}`).join('\n');
		CategoryStylesheetController.url = URL.createObjectURL(new Blob([css], {type: 'text/css'}));

		const page = document.createElement('div');
		page.className = 'calendar-event-fixture-page';
		document.body.append(page);
		render(html`${pageStyles}${views(false)}${views(true)}`, page);
		await Promise.all(Array.from(page.querySelectorAll<CalendarEvent>('calendar-event')).map(el => el.updateComplete));
		await CategoryStylesheetController.load();
		await nextFrame();
	});

	it('gives every event a size', () =>
	{
		for(const el of Array.from(document.querySelectorAll<CalendarEvent>('.calendar-event-fixture-page calendar-event')))
		{
			const box = el.getBoundingClientRect();
			assert.isAbove(box.width, 0, el.value.title + ' (' + el.layout + ') width');
			assert.isAbove(box.height, 0, el.value.title + ' (' + el.layout + ') height');
		}
	});

	it('places overlapping events of a day column: the first wider, the others side by side above it', () =>
	{
		for(const column of Array.from(document.querySelectorAll('.day-column')))
		{
			const width = column.getBoundingClientRect().width;
			const left = column.getBoundingClientRect().left;
			const events = Array.from(column.querySelectorAll('calendar-event'));
			// [left, right] in percent of the column
			const share = (el : Element) =>
			{
				const box = el.getBoundingClientRect();
				return [Math.round((box.left - left) / width * 100), Math.round((box.right - left) / width * 100)];
			};
			assert.deepEqual(share(events[0]), [6, 98], 'alone');
			assert.deepEqual(events.slice(1, 3).map(share), [[6, 70], [53, 98]], 'two overlapping');
			assert.deepEqual(events.slice(5, 8).map(share), [[6, 70], [37, 98], [69, 98]], 'three overlapping');
			assert.deepEqual(events.slice(5, 8).map(el => getComputedStyle(el).zIndex), ['20', '21', '22'], 'later lanes above');
		}
	});

	it('places planner events by percent of the row and lane', () =>
	{
		const row = document.querySelector('.planner-row');
		const box = row.getBoundingClientRect();
		const share = (el : Element) =>
		{
			const r = el.getBoundingClientRect();
			return [Math.round((r.left - box.left - row.clientLeft) / row.clientWidth * 100), Math.round(r.width / row.clientWidth * 100),
				Math.round((r.top - box.top - row.clientTop) / row.clientHeight * 2)];
		};
		assert.deepEqual(Array.from(row.querySelectorAll('calendar-event')).map(share), [[17, 17, 0], [25, 25, 1], [58, 33, 0]]);
	});

	it('shows a tooltip on hover, but not on the phone width', async() =>
	{
		const desktop = document.querySelector('.views:not(.views--mobile) .day-column calendar-event');
		const mobile = document.querySelector('.views--mobile .day-column calendar-event');
		for(const el of [desktop, mobile])
		{
			el.dispatchEvent(new MouseEvent('mouseenter'));
		}
		await new Promise(resolve => setTimeout(resolve, 20));
		assert.include(tooltips, desktop);
		assert.notInclude(tooltips, mobile);
	});
});
