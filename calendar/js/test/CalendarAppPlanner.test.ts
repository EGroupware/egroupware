/**
 * Contract: CalendarApp.setState() shows the planner view in the template's calendar-planner: its
 * range (the planner_view's range around the date, the week without one, a year from the month's
 * first day for sortby "month"), owners, grouping (`sortby`), weekends, status filter, categories
 * (`cat_id`), empty rows as the "planner_show_empty_rows" preference says, the owner options and
 * the prepareEvent of the other views.  The events the application fetches reach the planner's
 * rows through the day lists of all owners together, which the planner listens to.  A click on a
 * planner header cell or row title becomes a new state: plannerView -> planner_view, sortby,
 * category -> cat_id, owner, date.  A context menu on empty space of a planner row gives the day
 * and time of the place under the pointer (counted from the row's first day) and the row's
 * category.
 *
 * Why it matters: the planner is one of the calendar's main views; a wrong cache id leaves it
 * empty, a lost state name sends a header click nowhere.
 *
 * Setup: calendarViewHarness's egw (user 5 "Demo User", 6 "Second User", weeks from Monday); a bare
 * Object.create(CalendarApp.prototype); the planner view's template is a stand-in whose widget
 * "planner" is a real calendar-planner in the page.  Everything setState() does besides the view
 * (sidebox, favorites, header, autorefresh, saving the state) is stubbed out; fetching from the
 * server is replaced by storing the records and calling _update_events(), as the fetch's answer
 * does.
 *
 * Pass criteria: the planner's properties, its rows and the titles of the events in each, the
 * states asked for and the menu context as listed.
 *
 * Environment: no network.
 */
import {assert, fixture, html} from "@open-wc/testing";
import * as sinon from "sinon";
import {CURRENT_USER, event, frames, prefs, resetHarness, stubEgw, stubs, unstubEgw, until} from "./calendarViewHarness";
import {patchEgw} from "./calendarInteractionHarness";
import type {CalendarApp} from "../app";
import type {CalendarPlanner} from "../CalendarPlanner/CalendarPlanner";
import type {CalendarPlannerRow} from "../CalendarPlannerRow/CalendarPlannerRow";

/** See ComposeMeetingMail.test.ts for why app.ts is imported through its explicit source path. */
const APP_SOURCE = '/calendar/js/app.ts';

const DATE = '2026-12-16T00:00:00.000Z';	// a Wednesday

describe('CalendarApp and the calendar-planner', () =>
{
	let CalendarAppClass : typeof CalendarApp;
	let calendarDate : any;
	let app : any;
	let planner : CalendarPlanner;
	let saved : any;
	let restore : () => void;
	const w = window as any;

	before(async function()
	{
		this.timeout(10000);
		const module = await import(APP_SOURCE);
		CalendarAppClass = module.CalendarApp;
		calendarDate = module.calendarDate;
		await stubEgw();
		restore = await patchEgw({
			set_preference: () => {},
			dataKnownUIDs: () => [],
			loading_prompt: () => {}
		});
	});

	after(() =>
	{
		restore();
		unstubEgw();
	});

	beforeEach(async() =>
	{
		resetHarness();
		saved = {app: w.app.calendar, framework: w.framework, etemplates: CalendarAppClass.views.planner.etemplates};
		w.framework = {
			setSidebox: () => {},
			// The side panel is not part of this; its update never completes, so nothing runs after a test
			querySelector: () => ({hideRight: () => {}, showRight: () => {}, updateComplete: new Promise(() => {})})
		};
		const container = await fixture<HTMLElement>(html`
			<div style="display: flex; flex-direction: column; width: 60em; height: 30em">
				<calendar-planner .id=${'planner'}></calendar-planner>
			</div>`);
		planner = container.querySelector('calendar-planner');
		const template = {
			DOMContainer: container,
			widgetContainer: {getWidgetById: (id : string) => id === 'planner' ? planner : null, iterateOver: () => {}},
			resize: () => {}
		};
		CalendarAppClass.views.planner.etemplates = [<any>template];

		app = Object.create(CalendarAppClass.prototype);
		Object.assign(app, {
			appname: 'calendar',
			state: {view: 'week', date: DATE, owner: [CURRENT_USER], weekend: true, status_filter: 'default'},
			sidebox_et2: null,
			et2: {getInstanceManager: () => null},
			date: calendarDate,
			egw: w.egw,
			_queries_in_progress: [],
			_fetch_data: sinon.stub(),
			_updateWidgets: () => {},
			highlight_favorite: () => {},
			set_app_header: () => {},
			_set_autorefresh: () => {}
		});
		w.app.calendar = app;
	});

	afterEach(() =>
	{
		w.app.calendar = saved.app;
		w.framework = saved.framework;
		CalendarAppClass.views.planner.etemplates = saved.etemplates;
	});

	const show = (state : any) => app.setState({state: Object.assign({view: 'planner', date: DATE, weekend: true, status_filter: 'default'}, state)});
	const rows = () => planner.rowElements;
	const titles = (row : CalendarPlannerRow) => Array.from(row.shadowRoot.querySelectorAll<any>('calendar-event')).map(e => e.value?.title);
	const settled = async() =>
	{
		await planner.updateComplete;
		await Promise.all(rows().map(r => r.updateComplete));
		await frames(2);
	};

	it('shows the state: range, owners, grouping, filters', async() =>
	{
		prefs.planner_show_empty_rows = 'cat';
		show({owner: [CURRENT_USER, '6'], sortby: 'user', status_filter: 'unknown', cat_id: ['3']});
		await settled();

		assert.equal(planner.startDate.toJSON(), '2026-12-14T00:00:00.000Z', 'not the week of the date');
		assert.equal(planner.endDate.toJSON().substring(0, 10), '2026-12-20');
		assert.deepEqual(planner.owner, [CURRENT_USER, '6']);
		assert.equal(planner.groupBy, 'user');
		assert.equal(planner.grouping, 'user');
		assert.isTrue(planner.showWeekend);
		assert.isTrue(planner.hideEmpty, '"planner_show_empty_rows" is only for category rows');
		assert.equal(planner.statusFilter, 'unknown');
		assert.deepEqual(planner.category, ['3']);
		assert.isFunction(planner.prepareEvent);
		assert.isTrue(planner.loading, 'nothing was in the cache, yet not loading');
		assert.isTrue(app._fetch_data.called, 'nothing fetched');
		assert.equal(app.state.first, '2026-12-14T00:00:00Z');
	});

	it('planner_view and the yearly planner decide the range; without sortby the rows are categories, of all for cat_id 0', async() =>
	{
		show({owner: [CURRENT_USER], planner_view: 'day', cat_id: '0'});
		assert.isNull(planner.category, 'category 0 is no filter');
		assert.equal(planner.startDate.toJSON(), DATE);
		assert.equal(planner.endDate.toJSON().substring(0, 10), '2026-12-16');
		assert.equal(planner.grouping, 'category');

		show({owner: [CURRENT_USER], sortby: 'month'});
		assert.equal(planner.startDate.toJSON(), '2026-12-01T00:00:00.000Z');
		assert.equal(planner.endDate.toJSON().substring(0, 10), '2027-11-30');
		assert.equal(planner.grouping, 'month');
	});

	it('the fetched events reach the rows of their participants', async() =>
	{
		prefs.planner_show_empty_rows = 'user';
		show({owner: [CURRENT_USER, '6'], sortby: 'user'});
		await settled();
		assert.deepEqual(rows().map(r => r.dataset.rowId), [CURRENT_USER, '6']);

		const records = [
			event('Mine', '20261215', '09:00', '10:00'),
			event('Theirs', '20261217', '11:00', '12:00', {owner: '6', participants: {'6': 'A'}}),
			event('Both', '20261218', '14:00', '15:00', {participants: {[CURRENT_USER]: 'A', '6': 'A'}})
		];
		for(const record of records)
		{
			stubs.dataStoreUID('calendar::' + record.row_id, record);
		}
		app._update_events(app.state, records.map(r => 'calendar::' + r.row_id));
		await until(() => rows().every(r => titles(r).length > 0));
		await settled();

		assert.sameMembers(titles(rows()[0]), ['Mine', 'Both']);
		assert.sameMembers(titles(rows()[1]), ['Theirs', 'Both']);

		app._setViewsLoading(false);
		assert.isFalse(planner.loading);
	});

	it('a header cell or row title asks for the state of its detail', async() =>
	{
		prefs.planner_show_empty_rows = 'both';
		show({owner: [CURRENT_USER, '6'], sortby: 'user'});
		await settled();
		const update = sinon.stub(app, 'update_state');
		planner.addEventListener('et2-change', (e : CustomEvent) => app.view_change(e, planner));

		const day = planner.shadowRoot.querySelectorAll<HTMLElement>('.planner__scale--days .planner__cell')[1];
		day.querySelector<HTMLElement>('.planner__label').click();
		const month = planner.shadowRoot.querySelector('.planner__scale--months .planner__cell').querySelectorAll<HTMLElement>('.planner__label');
		month[0].click();
		rows()[1].shadowRoot.querySelector<HTMLElement>('.row__label').click();

		assert.deepEqual(update.args.map(a => a[0]), [
			{planner_view: 'day', date: '2026-12-15T00:00:00.000Z'},
			{planner_view: 'month', date: '2026-12-01T00:00:00.000Z'},
			{owner: ['6']}
		]);

		update.resetHistory();
		app.view_change(new CustomEvent('et2-change', {detail: {category: ['3']}}));
		app.view_change(new CustomEvent('et2-change', {detail: {date: new Date('2026-03-01T00:00:00Z'), sortby: 'user'}}));
		app.view_change(new CustomEvent('et2-change', {detail: {sortby: 'month', date: new Date('2026-12-01T00:00:00Z')}}));
		assert.deepEqual(update.args.map(a => a[0]), [
			{cat_id: ['3']},
			{date: '2026-03-01T00:00:00.000Z', sortby: 'user'},
			{date: '2026-12-01T00:00:00.000Z', sortby: 'month'}
		]);
	});

	it('context menu on empty space of a row: the time there, counted from the row\'s first day, and its category', () =>
	{
		app.state.owner = [CURRENT_USER];
		const grid = {
			slotAt: () => ({
				date: new Date('2026-12-14T00:00:00Z'), minute: 2 * 1440 + 10 * 60 + 30, wholeDay: false,
				start: new Date('2026-12-16T10:30:00Z'), owner: [CURRENT_USER], category: '3'
			})
		};
		const event = new MouseEvent('contextmenu', {clientX: 120, clientY: 300});
		assert.deepEqual(app._slotContext(grid, {event}), {date: '20261216', hour: 10, minute: 30, cat_id: '3'});
	});
});
