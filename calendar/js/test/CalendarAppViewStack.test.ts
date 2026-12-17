import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import "./CalendarAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import * as egwGlobal from "../../../api/js/jsapi/egw_global";
import type {CalendarApp} from "../app";
import {dispatchEventChange, dispatchReorder, openNewEvent} from "../interactions/calendarDefaultActions";
import type {EventRecord} from "../eventInfo";

/** See ComposeMeetingMail.test.ts for why app.ts is imported through its explicit source path. */
const APP_SOURCE = '/calendar/js/app.ts';

/**
 * Contract: CalendarApp.setState() shows the day, 4 day, week, multi-week and month views in the
 * template's calendar-stack: one row per time grid (per owner of a week, per week of a month, a
 * single row for a day), each with an id from the day-wise cache, and the view's settings set on
 * the stack (granularity, weekend, owners, range, status filter, whole-day display, day titles
 * once for owner rows).  The whole-day display comes from the "whole_day_display" preference,
 * 'non-blocking' when it is not one of its values.  A changed event is saved by the view alone (one request per drop; the
 * templates give the view no onevent_change).  Rows or day columns the user put into another
 * order become the new order of the owners.  A new event the view asks for opens the small dialog
 * or, with the "new_event_dialog" preference "edit", the edit popup, with every parameter the
 * view gives (lists of links as arrays).  A context menu on empty space of a time grid gives the
 * day, time and column owners of the slot under the pointer.
 *
 * Why it matters: these are the calendar's main views; the rows decide which events each time
 * grid gets from the cache, the settings what it looks like.  A second save would send every
 * move twice.
 *
 * Setup: a bare Object.create(CalendarApp.prototype) with a stubbed egw; the view's template is a
 * stand-in whose widget "view" is a real calendar-stack (not attached, nothing is rendered).
 * Everything setState() does besides the view (sidebox, favorites, header, autorefresh, saving
 * the state) is stubbed out, as is fetching data (_need_data()).
 *
 * Pass criteria: the stack's value and properties as listed; exactly one save request; the
 * dialog / popup parameters and the slot context as listed.
 *
 * Environment: no network besides the test server (the two view.xet files are read from it).
 */
describe('CalendarApp.setState() and the calendar-stack', () =>
{
	const USER = '5';
	const DATE = '2026-12-16T00:00:00.000Z';	// a Wednesday
	let CalendarAppClass : typeof CalendarApp;
	let calendarDate : any;
	let app : any;
	let prefs : { [name : string] : any };
	let saved : any = {};
	let egws : any[] = [];
	let stack : any;
	let container : HTMLElement;
	const w = window as any;

	before(async function()
	{
		this.timeout(10000);
		const module = await import(APP_SOURCE);
		CalendarAppClass = module.CalendarApp;
		calendarDate = module.calendarDate;
	});

	beforeEach(() =>
	{
		prefs = {
			week_consolidate: 4,
			day_consolidate: 6,
			multiple_weeks: 3,
			interval: 15,
			use_time_grid: 'month',
			weekdaystarts: 'Monday',
			dateformat: 'Y-m-d',
			whole_day_display: 'all-but-own'
		};
		const preference = (name : string) => prefs[name];
		saved = {
			app: w.app.calendar,
			framework: w.framework,
			views: {},
			egw: {}
		};
		// The views (View.ts) use the egw imported from egw_global, which may be another object
		// than window.egw: stub both
		egws = [...new Set([w.egw, (<any>egwGlobal).egw].filter(e => e))];
		saved.egw = egws.map(e => ({...e}));
		for(const e of egws)
		{
			Object.assign(e, {
				preference,
				set_preference: sinon.stub(),
				user: (field : string) => field === 'account_id' ? USER : null,
				dataKnownUIDs: () => [],
				dataStoreUID: sinon.stub(),
				lang: (text : string) => text
			});
		}
		w.framework = {
			setSidebox: () => {},
			// The side panel is not part of this; its update never completes, so nothing runs after a test
			querySelector: () => ({hideRight: () => {}, showRight: () => {}, updateComplete: new Promise(() => {})})
		};

		stack = document.createElement('calendar-stack');
		container = document.createElement('div');
		const template = {
			DOMContainer: container,
			widgetContainer: {getWidgetById: (id : string) => id === 'view' ? stack : null, iterateOver: () => {}},
			resize: () => {}
		};
		for(const view of ['day', 'day4', 'week', 'weekN', 'month'])
		{
			saved.views[view] = CalendarAppClass.views[view].etemplates;
			CalendarAppClass.views[view].etemplates = [template];
		}

		app = Object.create(CalendarAppClass.prototype);
		Object.assign(app, {
			appname: 'calendar',
			state: {view: 'week', date: DATE, owner: [USER], weekend: true, status_filter: 'default'},
			sidebox_et2: null,
			date: calendarDate,
			egw: {
				preference,
				lang: (text : string) => text,
				loading_prompt: sinon.stub(),
				is_popup: () => false
			},
			_need_data: sinon.stub().returns(false),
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
		egws.forEach((e, i) =>
		{
			for(const name of ['preference', 'set_preference', 'user', 'dataKnownUIDs', 'dataStoreUID', 'lang'])
			{
				if(name in saved.egw[i])
				{
					e[name] = saved.egw[i][name];
				}
				else
				{
					delete e[name];
				}
			}
		});
		for(const view in saved.views)
		{
			CalendarAppClass.views[view].etemplates = saved.views[view];
		}
	});

	const show = (state : any) => app.setState({state: Object.assign({date: DATE, weekend: true, status_filter: 'default'}, state)});
	const ids = () => stack.value.map(row => row.id);

	it('week of one owner: one row, the settings on the stack', () =>
	{
		show({view: 'week', owner: [USER]});

		assert.deepEqual(ids(), ['calendar_daywise::20261214']);
		assert.deepEqual(stack.owner, [USER]);
		assert.equal(stack.granularity, 15);
		assert.isTrue(stack.showWeekend);
		assert.isTrue(stack.hideDayTitles, 'owner rows show the day titles once');
		assert.equal(stack.wholeDay, 'all-but-own');
		assert.equal(stack.statusFilter, 'default');
		assert.isFalse(stack.loading);
		assert.equal(stack.startDate.toJSON(), '2026-12-14T00:00:00.000Z');
		assert.equal(stack.endDate.toJSON().substring(0, 10), '2026-12-20');
		assert.isFunction(stack.prepareEvent);
	});

	it('week of several owners: one row per owner', () =>
	{
		show({view: 'week', owner: [USER, '7', '-3']});

		assert.deepEqual(stack.value.map(row => row.owner), [USER, '7', '-3']);
		assert.deepEqual(ids(), ['calendar_daywise::20261214', 'calendar_daywise::20261214-7', 'calendar_daywise::20261214--3']);
	});

	it('week of more owners than "week_consolidate": one row for all', () =>
	{
		show({view: 'week', owner: [USER, '7', '8', '9']});

		assert.lengthOf(stack.value, 1);
		assert.deepEqual(stack.value[0].owner, [USER, '7', '8', '9']);
	});

	it('day: one row with every owner, day titles in every row', () =>
	{
		show({view: 'day', owner: [USER, '7']});

		assert.lengthOf(stack.value, 1);
		assert.deepEqual(stack.value[0].owner, [USER, '7']);
		assert.isFalse(stack.hideDayTitles);
		assert.equal(stack.startDate.toJSON(), DATE);
	});

	it('multi-week: one row per week of the "multiple_weeks" preference', () =>
	{
		show({view: 'weekN', owner: [USER]});

		assert.deepEqual(ids(), ['calendar_daywise::20261214', 'calendar_daywise::20261221', 'calendar_daywise::20261228']);
		assert.isFalse(stack.hideDayTitles);
	});

	it('month: one row per week, as a list when the preference says so', () =>
	{
		show({view: 'month', owner: [USER]});

		assert.deepEqual(ids(), [
			'calendar_daywise::20261130', 'calendar_daywise::20261207', 'calendar_daywise::20261214',
			'calendar_daywise::20261221', 'calendar_daywise::20261228'
		]);
		assert.equal(stack.granularity, 0, 'month is in use_time_grid');
		assert.equal(stack.value[4].end_date.substring(0, 10), '2027-01-03');
	});

	it('shows the loading indicator while data is fetched', () =>
	{
		app._need_data.returns(true);
		show({view: 'week', owner: [USER]});
		assert.isTrue(stack.loading);

		app._setViewsLoading(false);
		assert.isFalse(stack.loading);
	});

	it('takes "non-blocking" for an unknown whole-day display preference', () =>
	{
		prefs.whole_day_display = 'something else';
		show({view: 'week', owner: [USER]});
		assert.equal(stack.wholeDay, 'non-blocking');

		delete prefs.whole_day_display;
		show({view: 'month', owner: [USER]});
		assert.equal(stack.wholeDay, 'non-blocking');
	});

	it('a header click asks for the state of its detail', () =>
	{
		const update = sinon.stub(app, 'update_state');
		app.view_change(new CustomEvent('et2-change', {detail: {view: 'day', date: new Date(DATE), owner: ['7']}}));
		assert.isTrue(update.calledOnceWithExactly({view: 'day', date: DATE, owner: ['7']}));

		update.resetHistory();
		app.view_change(new CustomEvent('et2-change', {detail: {}}));
		assert.isFalse(update.called);
	});
	it('one drop, one request: the view saves, the application adds no second save', async() =>
	{
		show({view: 'week', owner: [USER]});
		const request = sinon.stub().resolves(null);
		const globalRequests = egws.map(e => e.request = sinon.stub().resolves(null));
		stack.egw = () => ({request, lang: (text : string) => text});
		const record : EventRecord = {
			id: '12', row_id: '12', app_id: '12', app: 'calendar', owner: USER, class: '', title: 'Moved', description: ' ',
			location: ' ', start: '2026-12-16T09:00:00Z', end: '2026-12-16T10:00:00Z', date: '20261216', whole_day: false,
			non_blocking: false, public: true, is_private: false, priority: 2, recur_type: 0, category: '',
			participants: {[USER]: 'A'}, participant_types: {'': ['Demo User']}
		};

		const saved = dispatchEventChange(stack, {
			action: 'move', value: record, start: new Date('2026-12-16T11:00:00Z'), duration: 3600, targetOwner: [USER]
		});

		assert.isTrue(saved, 'a listener of the application cancelled the default');
		assert.isUndefined(CalendarAppClass.prototype['event_change'], 'the application has its own save again');
		assert.equal(request.callCount + globalRequests.reduce((sum, r) => sum + r.callCount, 0), 1);
		assert.equal(request.firstCall.args[0], 'calendar.calendar_uiforms.ajax_moveEvent');

		// Neither template hands the change to the application
		for(const file of ['default', 'mobile'])
		{
			const xet = await (await fetch(`/calendar/templates/${file}/view.xet`)).text();
			assert.include(xet, '<calendar-stack', `${file}/view.xet: setup`);
			assert.notInclude(xet, 'onevent_change', `${file}/view.xet`);
		}
		egws.forEach(e => delete e.request);
	});

	it('reordered rows or day columns: the owners in the new order, the listener added once', () =>
	{
		show({view: 'week', owner: [USER, '7', '8']});
		show({view: 'week', owner: [USER, '7', '8']});
		const sort = sinon.spy(app, 'owner_sort');

		dispatchReorder(stack, {kind: 'rows', owner: ['8', USER, '7'], item: null, oldIndex: 2, newIndex: 0});

		assert.isTrue(sort.calledOnceWithExactly(['8', USER, '7']), 'not sorted, or sorted more than once');
		assert.deepEqual(app.state.owner, ['8', USER, '7']);
		assert.deepEqual(stack.value.map(row => row.owner), ['8', USER, '7']);

		show({view: 'day', owner: [USER, '7']});
		dispatchReorder(stack, {kind: 'columns', owner: ['7', USER], item: null, oldIndex: 1, newIndex: 0});
		assert.deepEqual(app.state.owner, ['7', USER]);
		assert.deepEqual(stack.owner, ['7', USER]);
	});

	it('a new event from the view: the small dialog or the edit popup, as the preference says, with all parameters', () =>
	{
		const open = app.egw.open = sinon.stub();
		const openDialog = app.egw.openDialog = sinon.stub().resolves({getComplete: () => new Promise(() => {})});
		const view : any = {
			egw: () => ({link_get_registry: () => ({add_app: 'link_app', add_id: 'link_id'})})
		};
		const detail = {
			start: new Date('2026-12-16T10:00:00Z'), end: new Date('2026-12-16T11:30:00Z'), owner: [USER, '7'],
			wholeDay: false, dragged: true, links: [{app: 'addressbook', id: '4'}, {app: 'infolog', id: '9'}]
		};

		openNewEvent(view, detail);
		assert.isTrue(openDialog.calledOnce, 'small dialog not opened');
		const url = openDialog.firstCall.args[0];
		assert.include(url, 'calendar.calendar_uiforms.edit&template=calendar.add');
		assert.include(url, '&start=' + encodeURIComponent('2026-12-16T10:00:00.000Z'));
		assert.include(url, '&end=' + encodeURIComponent('2026-12-16T11:30:00.000Z'));
		assert.include(url, '&owner=' + encodeURIComponent(USER + ',7'));
		assert.include(url, '&link_app[]=addressbook&link_app[]=infolog&link_id[]=4&link_id[]=9');
		assert.isFalse(open.called);

		prefs.new_event_dialog = 'edit';
		openNewEvent(view, {start: new Date('2026-12-16T00:00:00Z'), end: new Date('2026-12-16T00:00:00Z'), owner: ['7'], wholeDay: true, nonBlocking: true, dragged: false});
		assert.isTrue(open.calledOnce, 'edit popup not opened');
		assert.deepEqual(open.firstCall.args.slice(0, 4), [null, 'calendar', 'edit', {
			start: '2026-12-16T00:00:00.000Z', end: '2026-12-16T23:59:00.000Z', non_blocking: true, owner: '7'
		}]);
		assert.isTrue(openDialog.calledOnce, 'small dialog opened as well');
	});

	it('context menu on empty space: day, time and the column\'s owners from the time grid', () =>
	{
		app.state.owner = [USER];
		const slot = {date: new Date('2026-12-16T00:00:00Z'), minute: 9 * 60 + 30, start: new Date('2026-12-16T09:30:00Z'), wholeDay: false, owner: ['7']};
		const grid = {slotAt: sinon.stub().returns(slot)};
		const event = new MouseEvent('contextmenu', {clientX: 120, clientY: 300});

		assert.deepEqual(app._slotContext(grid, {event}), {date: '20261216', hour: 9, minute: 30, owner: ['7']});
		assert.isTrue(grid.slotAt.calledOnceWithExactly(120, 300));

		// All-day area of a column of the shown owner: the day only
		grid.slotAt.returns({...slot, wholeDay: true, minute: null, start: new Date('2026-12-16T00:00:00Z'), owner: [USER]});
		assert.deepEqual(app._slotContext(grid, {event}), {date: '20261216'});

		// Not over a day
		grid.slotAt.returns(null);
		assert.deepEqual(app._slotContext(grid, {event}), {});
	});

	it('the day lists the application fills are the ones the rows\' day columns show', async function()
	{
		this.timeout(10000);
		// The real data cache of the view harness on every egw, put back afterwards
		const harness = await import('./calendarViewHarness');
		harness.resetHarness();
		const kept = egws.map(e => Object.fromEntries(Object.keys(harness.stubs).map(name => [name, [name in e, e[name]]])));
		egws.forEach(e => Object.assign(e, harness.stubs, {preference: (name : string) => prefs[name]}));
		const host = document.createElement('div');
		host.style.cssText = 'display: flex; flex-direction: column; width: 60em; height: 60em';
		document.body.append(host);
		try
		{
			show({view: 'week', owner: [USER, '7']});
			assert.lengthOf(stack.value, 2, 'one row per owner');
			// What _need_data() and _update_events() write: one list per day and owner
			const monday = harness.event('Mine', '20261214', '09:00', '10:00', {owner: USER, participants: {[USER]: 'A'}});
			const theirs = harness.event('Theirs', '20261215', '11:00', '12:00', {owner: '7', participants: {'7': 'A'}});
			for(const record of [monday, theirs])
			{
				harness.dataStore.set('calendar::' + record.row_id, record);
			}
			harness.dataStore.set(CalendarAppClass._daywise_cache_id('20261214', USER), [monday.row_id]);
			harness.dataStore.set(CalendarAppClass._daywise_cache_id('20261215', '7'), [theirs.row_id]);
			host.append(stack);
			await stack.updateComplete;
			const shown = () => stack.timegrids.map(grid => grid.dayColumns.flatMap(day =>
				Array.from(day.shadowRoot?.querySelectorAll('calendar-event') ?? []).map((e : any) => day.dataset.date + ' ' + e.value?.title)));
			await harness.until(() => shown().flat().length === 2);
			assert.deepEqual(shown(), [['20261214 Mine'], ['20261215 Theirs']]);
		}
		finally
		{
			host.remove();
			egws.forEach((e, i) => Object.entries(kept[i]).forEach(([name, [had, value]] : any) => had ? e[name] = value : delete e[name]));
			harness.resetHarness();
		}
	});
});
