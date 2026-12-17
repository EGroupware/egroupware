import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import "./CalendarAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import type {CalendarApp} from "../app";

/** See ComposeMeetingMail.test.ts for why app.ts is imported through its explicit source path. */
const APP_SOURCE = '/calendar/js/app.ts';

/**
 * Contract: CalendarApp._fetch_data() gives every request to egw.dataFetch() a context object of
 * its own, carrying the calendar's prefix.
 *
 * Why it matters: egw.dataFetch() keeps the ids a request refreshes on the context it is given,
 * and deletes each of them that an answer for that context does not contain.  With one context for
 * all requests (the app itself), the event last refreshed by a push was deleted by the next answer
 * without it, eg. the other owner's half of a view with two owners.
 *
 * Setup: a bare Object.create(CalendarApp.prototype) with a stubbed egw.dataFetch().
 *
 * Pass criteria: the context is never the app, has the prefix, differs between two requests, and a
 * refresh list written on one is neither on the app nor on the next request's context.
 *
 * Environment: no network.
 */
describe('CalendarApp._fetch_data() context', () =>
{
	let app : any;
	let dataFetch : sinon.SinonStub;
	let CalendarAppClass : typeof CalendarApp;
	const state = {view: 'week', date: '2026-12-16', first: '2026-12-14', last: '2026-12-20', owner: ['6', '9']};
	const instance = {etemplate_exec_id: 'exec'};

	before(async function()
	{
		this.timeout(10000);
		CalendarAppClass = (await import(APP_SOURCE)).CalendarApp;
	});

	beforeEach(() =>
	{
		// As egw.dataFetch() does: keep the ids to refresh on the context
		dataFetch = sinon.stub().callsFake((_execId, range, _filters, _widgetId, _callback, context) =>
		{
			if(range.refresh)
			{
				context.refresh = range.refresh;
			}
		});
		app = Object.create(CalendarAppClass.prototype);
		Object.assign(app, {appname: 'calendar', egw: {dataFetch}, _queries_in_progress: [], _fetchesInFlight: 0});
		Object.defineProperty(app, 'prefix', {value: 'calendar'});
	});

	it('gives each request its own context with the prefix, never the app', () =>
	{
		app._fetch_data(state, instance, 0, ['123']);
		app._fetch_data({...state, owner: ['6']}, instance);

		assert.equal(dataFetch.callCount, 2);
		const refreshContext = dataFetch.firstCall.args[5];
		const nextContext = dataFetch.secondCall.args[5];

		assert.notStrictEqual(refreshContext, app);
		assert.notStrictEqual(nextContext, app);
		assert.notStrictEqual(refreshContext, nextContext);
		assert.equal(refreshContext.prefix, 'calendar');
		assert.equal(nextContext.prefix, 'calendar');
	});

	it('leaves the ids of a refresh neither on the app nor on the next request', () =>
	{
		app._fetch_data(state, instance, 0, ['123']);
		app._fetch_data({...state, owner: ['6']}, instance);

		assert.deepEqual(dataFetch.firstCall.args[5].refresh, ['123']);
		assert.isUndefined(app.refresh);
		assert.isUndefined(dataFetch.secondCall.args[5].refresh);
	});
});
