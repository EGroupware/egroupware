import {assert, fixture, html} from "@open-wc/testing";
import * as sinon from "sinon";
import "./CalendarAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
// Home's app first, as on the page: Et2Portlet and the portlets of Home import each other
import "../../../home/js/app";
import {etemplate2} from "../../../api/js/etemplate/etemplate2";
import {EgwApp} from "../../../api/js/jsapi/egw_app";
import type {CalendarApp} from "../app";

/** See ComposeMeetingMail.test.ts for why app.ts is imported through its explicit source path. */
const APP_SOURCE = '/calendar/js/app.ts';
const TEMPLATE = "calendar.test_portlet_content";

/**
 * Contract: removing a calendar portlet from Home destroys the CalendarApp object that belongs to
 * the portlet's content, and leaves the main window's app.calendar alone.
 *
 * Why it matters: a calendar view in a portlet is a calendar template loaded while Home is the
 * current app, so etemplate2 gives it an app object of its own with a CalendarApp of its own. That
 * object is in the list of all app objects (which get every refresh and push message) and
 * registers a callback for fetching calendar rows. Both would keep it, and through it the removed
 * portlet's widgets, alive and working.
 *
 * Setup: a real et2-portlet-calendar with a form as on Home, and a real etemplate2 object for the
 * form which is not loaded, but registered and given its own app object by hand, the way loading
 * does it. The CalendarApp objects are bare Object.create(CalendarApp.prototype) ones (the test
 * page lacks what the constructor needs) with the constructor's two registrations made by hand:
 * the list of all app objects, and the fetch callback with a stand-in for egw's registry. One of
 * them stands in for app.calendar. destroy() is the real one.
 *
 * Pass criteria: after the portlet is removed from the page, the portlet's CalendarApp was
 * destroyed, is no longer in the list of app objects, and its fetch callback is unregistered;
 * app.calendar is still set, still in the list and still has its fetch callback registered.
 *
 * Environment: no network.
 */
describe('Calendar portlet removed from Home', () =>
{
	let CalendarAppClass : typeof CalendarApp;
	let egwStub : any;
	let fetchCallbacks : Function[];
	let savedCalendar : any;
	let main : any;
	let own : any;

	const instances = () => Array.from(<any>EgwApp);
	const nextTask = () => new Promise(resolve => setTimeout(resolve, 20));

	/** a CalendarApp with the registrations its constructor makes: the list of app objects and the fetch callback */
	const make = () =>
	{
		const calendar = Object.create(CalendarAppClass.prototype);
		Object.assign(calendar, {
			appname: 'calendar',
			egw: {
				is_popup: () => false,
				dataRegisterFetch: egwStub.dataRegisterFetch,
				dataUnregisterFetch: egwStub.dataUnregisterFetch
			},
			_viewsFetchCallback: () => false
		});
		(<any>EgwApp)._instances.push(calendar);
		calendar.egw.dataRegisterFetch(calendar.appname, calendar._viewsFetchCallback, calendar);
		return calendar;
	};

	before(async function()
	{
		this.timeout(20000);
		CalendarAppClass = (await import(APP_SOURCE)).CalendarApp;
	});

	beforeEach(() =>
	{
		fetchCallbacks = [];
		egwStub = {};
		egwStub.dataRegisterFetch = sinon.stub().callsFake((prefix, callback) => {fetchCallbacks.push(callback);});
		egwStub.dataUnregisterFetch = sinon.stub().callsFake((prefix, callback) =>
		{
			fetchCallbacks = fetchCallbacks.filter(registered => callback && registered !== callback);
		});
		savedCalendar = (<any>window).app.calendar;
		main = (<any>window).app.calendar = make();
		own = make();
	});

	afterEach(() =>
	{
		[main, own].forEach(calendar => instances().includes(calendar) && calendar.destroy());
		(<any>window).app.calendar = savedCalendar;
		delete (<any>etemplate2)._byTemplate[TEMPLATE];
		sinon.restore();
	});

	it('destroys the CalendarApp of its content, not app.calendar', async() =>
	{
		const host = await fixture(html`
            <div style="display: grid; grid-auto-columns: 10em; grid-auto-rows: 10em; gap: 0.5em;">
                <et2-portlet-calendar id="home-index_portlets_portlet_1">
                    <form id="portlet_1"></form>
                </et2-portlet-calendar>
            </div>`);
		const portlet : any = host.querySelector("et2-portlet-calendar");
		assert.isTrue(portlet instanceof customElements.get("et2-portlet-calendar"), 'setup: et2-portlet-calendar is not defined');
		await portlet.updateComplete;
		await nextTask();

		const content = new etemplate2(portlet.querySelector("form"));
		const registry = (<any>etemplate2)._byTemplate;
		(registry[TEMPLATE] = registry[TEMPLATE] || []).push(content);
		(<any>content).app_obj = {classes: (<any>window).app.classes, calendar: own};
		const destroy = sinon.spy(own, 'destroy');

		assert.isTrue(instances().includes(own), 'setup: the CalendarApp of the portlet is not in the list of app objects');
		assert.equal(fetchCallbacks.length, 2, 'setup: expected a fetch callback of each CalendarApp');

		portlet.remove();
		await nextTask();

		assert.equal(destroy.callCount, 1, 'the CalendarApp of the portlet was not destroyed');
		assert.isFalse(instances().includes(own), 'the CalendarApp of the portlet is still in the list of app objects');
		assert.isTrue(egwStub.dataUnregisterFetch.calledWith('calendar', own._viewsFetchCallback),
			'the fetch callback of the portlet\'s CalendarApp is still registered');

		assert.isTrue((<any>window).app.calendar === main, 'app.calendar was removed or replaced');
		assert.isTrue(instances().includes(main), 'app.calendar is no longer in the list of app objects');
		assert.deepEqual(fetchCallbacks, [main._viewsFetchCallback], 'expected only the fetch callback of app.calendar to be left');
	});
});
