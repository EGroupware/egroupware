import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import "./CalendarAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import type {CalendarApp} from "../app";

/** See ComposeMeetingMail.test.ts for why app.ts is imported through its explicit source path. */
const APP_SOURCE = '/calendar/js/app.ts';

/**
 * Contract: CalendarApp._fetchViewRows(), the egw.dataRegisterFetch() callback of the day, week, month
 * and planner views, answers only their fetches, and answers them from calendar_uiviews::ajax_get_rows().
 *
 * Why it matters: the views have no nextmatch, so their fetch must never reach the nextmatch's
 * ajax_get_rows, which rejects a form name without a widget.  The list's nextmatch shares the
 * "calendar" prefix and has to keep its regular fetch.
 *
 * Setup: a bare Object.create(CalendarApp.prototype) with a stubbed egw.request().
 *
 * Pass criteria: a fetch of another widget gets false and sends nothing; a fetch of the views sends
 * exec_id, range and filters to calendar_uiviews::ajax_get_rows and resolves to its result; a missing
 * or failed answer resolves to an empty result instead of falling back.
 *
 * Environment: no network.
 */
describe('CalendarApp._fetchViewRows()', () =>
{
	let app : any;
	let request : sinon.SinonStub;
	let CalendarAppClass : typeof CalendarApp;

	before(async function()
	{
		this.timeout(10000);
		CalendarAppClass = (await import(APP_SOURCE)).CalendarApp;
	});

	beforeEach(() =>
	{
		request = sinon.stub();
		app = Object.create(CalendarAppClass.prototype);
		Object.assign(app, {appname: 'calendar', egw: {request}});
	});

	it('leaves fetches of other widgets, eg. the list, to the nextmatch', () =>
	{
		assert.isFalse(app._fetchViewRows('exec', {start: 0, num_rows: 50}, {}, 'calendar-list_nm'));
		assert.isFalse(request.called);
	});

	it('fetches the views from calendar_uiviews::ajax_get_rows', async() =>
	{
		const answer = {order: ['1:2'], data: {'1:2': {id: '1'}}, total: 1, rows: {}};
		request.resolves(answer);
		const range = {start: 0, num_rows: 400};
		const filters = {filter: 'custom', status_filter: 'default'};

		const result = await app._fetchViewRows('exec_id', range, filters, 'calendar', ['x'], 123);

		assert.isTrue(request.calledOnceWithExactly('calendar_uiviews::ajax_get_rows', ['exec_id', range, filters]));
		assert.deepEqual(result, answer);
	});

	it('answers with an empty result if the request fails', async() =>
	{
		const empty = {order: [], data: {}, total: 0};

		request.resolves(undefined);
		assert.deepEqual(await app._fetchViewRows('exec_id', {start: 0}, {}, 'calendar'), empty);

		request.rejects(new Error('network'));
		assert.deepEqual(await app._fetchViewRows('exec_id', {start: 0}, {}, 'calendar'), empty);
	});
});

/**
 * Contract: CalendarApp._fetch_data() hides the views' loading indicator only when every request
 * it sent is answered (a view with one row per owner sends one request per owner), not when the
 * first answer arrives.
 *
 * Setup: a bare Object.create(CalendarApp.prototype) with a stubbed egw.dataFetch() that keeps the
 * callbacks, answered by the test in turn.
 */
describe('CalendarApp._fetch_data() and the loading indicator', () =>
{
	let CalendarAppClass : typeof CalendarApp;
	let app : any;
	let callbacks : Function[];
	let loading : sinon.SinonSpy;

	before(async function()
	{
		this.timeout(10000);
		CalendarAppClass = (await import(APP_SOURCE)).CalendarApp;
	});

	beforeEach(() =>
	{
		callbacks = [];
		loading = sinon.spy();
		app = Object.create(CalendarAppClass.prototype);
		Object.assign(app, {
			appname: 'calendar',
			_queries_in_progress: [],
			_fetchesInFlight: 0,
			_setViewsLoading: loading,
			sidebox_et2: {getInstanceManager: () => ({etemplate_exec_id: 'exec'})},
			egw: {
				dataFetch: (exec, range, query, app, callback, context) => callbacks.push(callback.bind(context)),
				loading_prompt: () => {}
			}
		});
	});

	const state = (owner : string) => ({view: 'week', first: '2026-12-14T00:00:00Z', last: '2026-12-20T23:59:59Z', owner: [owner]});
	const answer = {order: [], total: 0, rows: {}};

	it('keeps the views loading until the last of several requests is answered', () =>
	{
		app._fetch_data(state('5'), null);
		app._fetch_data(state('6'), null);
		assert.lengthOf(callbacks, 2);

		callbacks[0](answer);
		assert.isFalse(loading.calledWith(false), 'one owner still loading');

		callbacks[1](answer);
		assert.isTrue(loading.calledOnceWithExactly(false));
	});
});
