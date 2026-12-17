import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import "./CalendarAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import type {CalendarApp} from "../app";

/** See ComposeMeetingMail.test.ts for why app.ts is imported through its explicit source path. */
const APP_SOURCE = '/calendar/js/app.ts';

/**
 * Contract: CalendarApp._fetch_group_members() adds the group participants it fetches to the sidebox
 * owner widget's options, and adds nothing else.
 *
 * Why it matters: the owner widget's select_options getter returns its own options plus the search
 * results currently shown, which come back grouped by app (option groups with an array value).  When
 * those groups were written back as options, every later search of the widget failed matching against
 * them, before it sent its request - the search did nothing until the page was reloaded.
 *
 * Setup: a bare Object.create(CalendarApp.prototype) with a stubbed egw.request(), and a stand-in owner
 * widget whose select_options getter / setter behave like the real one: the getter adds the current
 * search results, the setter replaces only the widget's own options.
 *
 * Pass criteria: after fetching a group, the widget's own options are the ones it had plus the fetched
 * group with its members, and no option group; a group that already has its members is not fetched.
 *
 * Environment: no network.
 */
describe('CalendarApp._fetch_group_members()', () =>
{
	let app : any;
	let request : sinon.SinonStub;
	let owner : any;
	let CalendarAppClass : typeof CalendarApp;

	before(async function()
	{
		this.timeout(10000);
		CalendarAppClass = (await import(APP_SOURCE)).CalendarApp;
	});

	beforeEach(() =>
	{
		owner = {
			own: [
				{value: "9", label: "Me"},
				{value: "-1", label: "Default", resources: ["9"]}
			],
			searchResults: [
				{label: "api-accounts", value: [{value: "6", label: "Demo, Account"}]},
				{label: "addressbook", value: [{value: "c12", label: "Somebody"}]}
			],
			get select_options() { return [...this.own, ...this.searchResults]; },
			set select_options(options) { this.own = options; }
		};
		request = sinon.stub();
		app = Object.create(CalendarAppClass.prototype);
		Object.assign(app, {
			appname: 'calendar',
			egw: {request},
			_group_query_cache: {},
			sidebox_et2: {getWidgetById: (id) => id === 'owner' ? owner : null}
		});
	});

	it('adds the fetched group, but not the search results shown at the time', async() =>
	{
		request.resolves({"-1171": {value: "-1171", label: "Group AG", app: "api-accounts", resources: ["9", "6"]}});

		await app._fetch_group_members({participants: {"-1171": "A", "9": "A"}});

		assert.isTrue(request.calledOnceWithExactly("calendar.calendar_owner_etemplate_widget.ajax_owner", [[-1171]]));
		assert.deepEqual(owner.own.map(o => o.value), ["9", "-1", "-1171"]);
		assert.isFalse(owner.own.some(o => Array.isArray(o.value)), "search result groups became options");
		assert.deepEqual(owner.own.find(o => o.value === "-1171").resources, ["9", "6"]);
	});

	it('does not fetch a group whose members it already has', async() =>
	{
		assert.isNull(await app._fetch_group_members({participants: {"-1": "A", "9": "A"}}));
		assert.isFalse(request.called);
	});
});

/**
 * Contract: a pushed calendar event whose only link to a shown owner is a group taking part is
 * shown, also when the members of that group are not among the owner options yet.
 *
 * Why it matters: the push carries the group, not its members.  Checked right away, the event
 * belongs to none of the shown owners and the push is dropped, so a new invitation of the user's
 * group does not show up until the view is loaded again.
 *
 * Setup: a bare Object.create(CalendarApp.prototype) showing owner 9, a stand-in owner widget
 * without the group, a stubbed egw.request() answering the group with its members, and the event
 * in the data cache as just stored, so the push only has to update the views (_update_events()).
 *
 * Pass criteria: the views are not updated before the members arrived and are afterwards; a group
 * the shown owner is not in does not update them.
 *
 * Environment: no network.
 */
describe('CalendarApp push of an event a group takes part in', () =>
{
	let app : any;
	let request : sinon.SinonStub;
	let update : sinon.SinonStub;
	let restoreCache : () => void;
	let owner : any;
	let CalendarAppClass : typeof CalendarApp;

	before(async function()
	{
		this.timeout(10000);
		CalendarAppClass = (await import(APP_SOURCE)).CalendarApp;
	});

	beforeEach(() =>
	{
		owner = {select_options: [{value: "9", label: "Me"}]};
		request = sinon.stub();
		update = sinon.stub();
		const egw = (<any>window).egw;
		const had = Object.prototype.hasOwnProperty.call(egw, "dataGetUIDdata");
		const old = egw.dataGetUIDdata;
		egw.dataGetUIDdata = () => ({timestamp: Date.now(), data: {}});
		restoreCache = () => { had ? egw.dataGetUIDdata = old : delete egw.dataGetUIDdata; };
		app = Object.create(CalendarAppClass.prototype);
		Object.assign(app, {
			appname: 'calendar',
			egw: {request},
			state: {owner: ['9'], status_filter: 'default', first: '2026-12-14T00:00:00Z', last: '2026-12-20T23:59:59Z'},
			_grants: {},
			_group_query_cache: {},
			_update_events: update,
			sidebox_et2: {getWidgetById: (id) => id === 'owner' ? owner : null}
		});
	});

	afterEach(() => restoreCache());

	const push = (group : string) => ({
		app: 'calendar', id: 77, type: 'add',
		acl: {id: 77, owner: 6, participants: {[group]: 'U', '6': 'A'}, start: 1797325200, end: 1797328800}
	});

	it('waits for the members of the group, then shows the event', async() =>
	{
		let answer : (data : any) => void;
		request.returns(new Promise(resolve => answer = resolve));

		app.push_calendar(push("-1171"));
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.isTrue(request.calledOnceWithExactly("calendar.calendar_owner_etemplate_widget.ajax_owner", [[-1171]]));
		assert.isFalse(update.called, "shown before the members were known");

		answer({"-1171": {value: "-1171", label: "Group AG", resources: ["9", "6"]}});
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.isTrue(update.calledOnce);
		assert.deepEqual(update.firstCall.args[1], ['calendar::77']);
	});

	it('does not show the event of a group the shown owner is not in', async() =>
	{
		request.resolves({"-1172": {value: "-1172", label: "Others", resources: ["6", "7"]}});

		app.push_calendar(push("-1172"));
		await new Promise(resolve => setTimeout(resolve, 0));
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.isTrue(request.calledOnce);
		assert.isFalse(update.called);
	});
});
