import {assert, fixture, html} from '@open-wc/testing';
import * as sinon from "sinon";

import '../EgwFrameworkApp';
import {EgwFrameworkApp} from '../EgwFrameworkApp';
import * as egwGlobal from "../../../api/js/jsapi/egw_global";
// egw_global.js hands out the egw it saw when it was first imported.  Its .d.ts only
// declares globals, so the export has to be reached without types.
const egw = (<any>egwGlobal).egw;
import "../../../api/js/etemplate/Et2Filterbox/Et2Filterbox";
import {Et2Filterbox} from "../../../api/js/etemplate/Et2Filterbox/Et2Filterbox";

/**
 * An app always lives inside a framework: it registers tab listeners on it while connecting and
 * waits on its getEgwComplete() before admitting an update is done.  A stand-in element is enough
 * for that, and avoids dragging a whole EgwFramework (with its own egw expectations, singleton
 * global-framework handover and initial-loader removal) into every app test.
 */
function frameworkStandIn() : HTMLElement
{
	const framework = document.createElement("egw-framework");
	(<any>framework).getEgwComplete = () => Promise.resolve();
	return framework;
}

/**
 * EgwFrameworkApp reaches egw two ways: window.egw of the moment, and the binding egw_global.js
 * captured when it was first imported.  Those are not the same object under the test runner, so
 * both have to be stubbed.  Callable, because widgets get their own instance via egw(appname).
 */
function stubEgw() : any
{
	const egwStub : any = function() { return egwStub; };
	Object.assign(egwStub, {
		window: window,
		lang: sinon.stub().callsFake(t => t),
		debug: sinon.stub(),
		debug_level: sinon.stub().returns(0),
		preference: sinon.stub().resolves(""),
		set_preference: sinon.stub(),
		link_get_registry: sinon.stub().returns(null),
		image: sinon.stub().returns(""),
		user: sinon.stub().returns({preferences: {}}),
		tooltipBind: sinon.stub(),
		tooltipUnbind: sinon.stub()
	});
	(<any>window).egw = egwStub;
	Object.assign(egw, egwStub);
	(<any>window).app = (<any>window).app || {};
	return egwStub;
}

describe('EgwFrameworkApp', () =>
{
	let element : EgwFrameworkApp;
	let sandbox : sinon.SinonSandbox;

	beforeEach(async() =>
	{
		sandbox = sinon.createSandbox();
		stubEgw();

		const framework = await fixture(frameworkStandIn());
		framework.innerHTML = `<egw-app name="test-app" url="https://test.app" title="Test App"></egw-app>`;
		element = <EgwFrameworkApp>framework.querySelector("egw-app");
		await element.updateComplete;
	});

	afterEach(() =>
	{
		sandbox.restore();
	});

	it('renders with default properties', () =>
	{
		assert.equal(element.name, 'test-app');
		assert.equal(element.url, 'https://test.app');
		assert.equal(element.title, 'Test App');
		assert.deepEqual(element.features, {});
	});

	it('handles active state changes', async() =>
	{
		element.setAttribute('active', '');
		await element.updateComplete;

		assert.isTrue(element.hasAttribute('active'));
	});

	/**
	 * Once egw is complete, a render updates the right header in place: the menu, the buttons and
	 * an open filter-info tooltip stay the same elements, eg. when the row count changes.
	 */
	it('keeps its right header elements across renders', async() =>
	{
		const menu = element.shadowRoot.querySelector(".egw_fw_app__menu");
		assert.isTrue(!!menu, "menu rendered");

		element.rowCount = "42";
		await element.updateComplete;
		// the menu is there right after the render, not only once a promise has resolved
		assert.isTrue(element.shadowRoot.querySelector(".egw_fw_app__menu") === menu, "same menu element after a row count change");

		element.requestUpdate();
		await element.updateComplete;
		assert.isTrue(element.shadowRoot.querySelector(".egw_fw_app__menu") === menu, "same menu element after another render");
	});

	/**
	 * An app can show a list without having a filterbox, eg. Home with a list in a portlet. Clearing
	 * that list's etemplate must not fail, as the failure would stop the clearing halfway.
	 */
	it('copes with the etemplate of its list being cleared when it has no filterbox', () =>
	{
		const container = document.createElement("div");
		element.append(container);
		element.getNextmatch = () => <any>{getInstanceManager: () => ({DOMContainer: container})};
		assert.isTrue(element.filters === null, "test needs an app without filterbox");

		let error = null;
		try
		{
			(<any>element).handleEtemplateClear({target: container});
		}
		catch(e)
		{
			error = e;
		}
		assert.isTrue(error === null, "clearing failed: " + error);
	});

	it('takes the list off its filterbox when the etemplate of the list is cleared', async() =>
	{
		const container = document.createElement("div");
		const nm = <any>{getInstanceManager: () => ({DOMContainer: container})};
		const filterbox = <any>document.createElement("et2-filterbox");
		// only what the app sets on its filterbox is of interest, not what the filterbox does with it
		Object.defineProperty(filterbox, "nextmatch", {value: nm, writable: true});
		element.append(container, filterbox);
		await filterbox.updateComplete;
		element.getNextmatch = () => nm;

		// an etemplate other than the list's leaves it alone
		(<any>element).handleEtemplateClear({target: document.createElement("div")});
		assert.isTrue(filterbox.nextmatch === nm, "list removed for another etemplate");

		(<any>element).handleEtemplateClear({target: container});
		assert.isTrue(filterbox.nextmatch === null, "list still set on the filterbox");
	});

	/**
	 * Fetching the app's content:
	 * - a request that got no HTTP response at all is sent again, without reporting an error
	 * - once the retries are used up the error is reported and the fetch resolves empty
	 * - an HTTP error status is reported at once, without a retry
	 */
	describe('fetching its content', () =>
	{
		let outcomes : any[];
		let requests : any[];

		/**
		 * egw.json() stand-in: each request takes the next of outcomes, and behaves like the real
		 * one, which calls the error callback and resolves with nothing when a request fails
		 */
		beforeEach(() =>
		{
			requests = [];
			const json = () =>
			{
				const request = {
					handleError: sinon.stub(),
					sendRequest: (_async, _method, error) =>
					{
						const outcome = outcomes.shift();
						if(outcome.fail)
						{
							error(outcome.fail, "error");
							return Promise.resolve(undefined);
						}
						return Promise.resolve(outcome);
					}
				};
				requests.push(request);
				return request;
			};
			(<any>window).egw.json = json;
			egw.json = json;
			(<any>element).framework.getMenuaction = () => "test.ajax_exec";
			// no waiting between attempts
			sandbox.stub(window, "setTimeout").callsFake(<any>((callback) => { callback(); return 0; }));
		});

		it('sends a request without a response again', async() =>
		{
			outcomes = [{fail: new TypeError("Failed to fetch")}, {response: [{type: "data", data: ["<div></div>"]}]}];

			const data = await (<any>element)._fetchContent("index.php?menuaction=test");

			assert.deepEqual(data, ["<div></div>"]);
			assert.equal(requests.length, 2, "sent twice");
			assert.isFalse(requests[0].handleError.called, "the failed attempt is not reported");
		});

		it('reports the error once the retries are used up', async() =>
		{
			const fail = {fail: new TypeError("Failed to fetch")};
			outcomes = [fail, fail, fail, fail, fail];

			const data = await (<any>element)._fetchContent("index.php?menuaction=test");

			assert.isUndefined(data);
			assert.equal(requests.length, 3, "first attempt and two retries");
			assert.isTrue(requests[2].handleError.calledOnce, "last failure is reported");
			assert.isFalse(requests[0].handleError.called || requests[1].handleError.called, "earlier ones are not");
		});

		it('reports an HTTP error at once', async() =>
		{
			outcomes = [{fail: {status: 500, statusText: "Internal Server Error"}}];

			await (<any>element)._fetchContent("index.php?menuaction=test");

			assert.equal(requests.length, 1, "no retry");
			assert.isTrue(requests[0].handleError.calledOnce);
		});
	});
});

/**
 * Contract under test:
 * - `handleFilterChange()` re-renders the header when filters change, so the filter button icon
 *   switches between "filter-circle" (no filters) and "filter-circle-fill" (filters set) even
 *   though `rowCount` - the only reactive property the header used to depend on - never changes.
 * - Both event flavours count: "change" from the filterbox itself, and "et2-filter" bubbling up
 *   from a nextmatch (favourite, nextmatch header widget, ...).
 * - A "change" from any other input in the application is ignored, since "change" bubbles up from
 *   every input below us.
 * - `filterInfo()` examines a copy: the filter values it is handed must come back untouched.
 *
 * Setup strategy:
 * - `getNextmatch` is stubbed and a `slot="filter"` child added - the filter button only renders
 *   with both.  They go in after the first update, since `load()` empties the light DOM.
 * - The filterbox's `value` getter is shadowed, so a "filter" can be set and cleared without any
 *   nextmatch data or server round trip.
 * - The icon is read back out of the rendered `et2-button-icon`, ie. what the user actually sees,
 *   rather than out of the return value of `filterInfo()`.
 *
 * Pass criteria:
 * - `rowCount` stays at its initial value throughout, so any icon change proves the handler (and
 *   not an incidental row-count update) is what triggered the re-render.
 * - Ignored events must leave both the icon and `requestUpdate()` alone.
 */
describe("EgwFrameworkApp filter indicator", () =>
{
	let element : EgwFrameworkApp;
	let filterbox : Et2Filterbox;
	let filterValues : { [id : string] : any };
	let sandbox : sinon.SinonSandbox;

	const filterIcon = () => element.shadowRoot.querySelector(".egw_fw_app__filter_info_tooltip et2-button-icon")
		?.getAttribute("name");

	// handleFilterChange() renders once immediately, and again once the filterbox has caught up
	const settled = async() =>
	{
		await element.updateComplete;
		await filterbox.updateComplete;
		await element.updateComplete;
	};

	beforeEach(async() =>
	{
		sandbox = sinon.createSandbox();
		filterValues = {};
		stubEgw();

		const framework = await fixture(frameworkStandIn());
		framework.innerHTML = `<egw-app name="test-app"></egw-app>`;
		element = <EgwFrameworkApp>framework.querySelector("egw-app");
		await element.updateComplete;

		// load() empties the light DOM on the first update, so children go in afterwards
		element.getNextmatch = () => <any>{id: "nm"};
		const customFilter = document.createElement("div");
		customFilter.slot = "filter";
		element.append(customFilter);

		filterbox = <Et2Filterbox>document.createElement("et2-filterbox");
		Object.defineProperty(filterbox, "value", {get: () => filterValues, configurable: true});
		element.append(filterbox);
		await settled();
	});

	afterEach(() =>
	{
		sandbox.restore();
	});

	it("shows an empty filter icon when no filters are set", () =>
	{
		assert.equal(filterIcon(), "filter-circle", "no filters set");
	});

	it("fills the filter icon on a filterbox change, without a row count change", async() =>
	{
		const rowCount = element.rowCount;

		filterValues = {cat_id: "42"};
		filterbox.dispatchEvent(new Event("change", {bubbles: true}));
		await settled();

		assert.equal(filterIcon(), "filter-circle-fill", "filters set");
		assert.equal(element.rowCount, rowCount, "row count must not be what triggered the update");
	});

	it("empties the filter icon again when the filters are cleared", async() =>
	{
		filterValues = {cat_id: "42"};
		filterbox.dispatchEvent(new Event("change", {bubbles: true}));
		await settled();
		assert.equal(filterIcon(), "filter-circle-fill", "filters set");

		filterValues = {};
		filterbox.dispatchEvent(new Event("change", {bubbles: true}));
		await settled();

		assert.equal(filterIcon(), "filter-circle", "filters cleared");
	});

	it("fills the filter icon on et2-filter from a nextmatch", async() =>
	{
		const nmNode = document.createElement("div");
		nmNode.classList.add("et2_nextmatch");
		element.append(nmNode);

		filterValues = {cat_id: "42"};
		nmNode.dispatchEvent(new CustomEvent("et2-filter", {bubbles: true}));
		await settled();

		assert.equal(filterIcon(), "filter-circle-fill", "filters set by nextmatch");
	});

	it("ignores change events from other inputs", async() =>
	{
		const other = document.createElement("input");
		element.append(other);
		await settled();

		const requestUpdate = sandbox.spy(element, "requestUpdate");

		// Filters "changed" behind our back - an ignored event must not pick that up
		filterValues = {cat_id: "42"};
		other.dispatchEvent(new Event("change", {bubbles: true}));
		await settled();

		assert.isFalse(requestUpdate.called, "change from an unrelated input must not re-render");
		assert.equal(filterIcon(), "filter-circle", "icon must not change");
	});

	/**
	 * Some filters only read back empty once they have re-rendered (an Et2LinkEntry limited to one
	 * app reports its search node's value), so the drawer's clear button has to wait for the
	 * filterbox to settle before applying - otherwise the old value is applied straight back.
	 */
	it("applies the cleared filters, not the ones still being cleared", async() =>
	{
		let settling : Promise<any> = Promise.resolve();
		Object.defineProperty(filterbox, "value", {
			get: () => filterValues,
			// Like a widget that only empties on its next render
			set: () => {settling = new Promise(resolve => setTimeout(resolve)).then(() => filterValues = {});},
			configurable: true
		});
		const baseUpdateComplete = filterbox.getUpdateComplete.bind(filterbox);
		sandbox.stub(filterbox, "getUpdateComplete").callsFake(async() =>
		{
			const result = await baseUpdateComplete();
			await settling;
			return result;
		});
		let applied;
		sandbox.stub(filterbox, "applyFilters").callsFake(() => {applied = {...filterbox.value};});

		filterValues = {col_filter: {pm_id: "2"}};
		filterbox.dispatchEvent(new Event("change", {bubbles: true}));
		await settled();
		const clearButton = <HTMLElement>element.shadowRoot.querySelector("et2-button-icon[name='x-circle-fill']");
		assert.exists(clearButton, "filters are set, so the drawer offers to clear them");

		clearButton.click();
		await settled();

		assert.deepEqual(applied, {}, "clear must apply the emptied filters");
	});

	it("does not modify the filter values it is given", () =>
	{
		const values = {sort: {id: "cat_id", asc: true}, search_type: "rag", cat_id: ""};

		const info = element.filterInfo(values);

		assert.deepEqual(values, {sort: {id: "cat_id", asc: true}, search_type: "rag", cat_id: ""},
			"caller's values untouched");
		assert.equal(info.icon, "filter-circle", "sort & search type alone are not filters");
	});

	it("treats empty col_filter values, including a cleared link entry, as no filter", () =>
	{
		const empty = {col_filter: {cat_id: "", pm_id: {app: "projectmanager", id: ""}, owner: [], x: null}};
		assert.equal(element.filterInfo(empty).icon, "filter-circle");

		const set = {col_filter: {cat_id: "", pm_id: {app: "projectmanager", id: "5"}}};
		assert.equal(element.filterInfo(set).icon, "filter-circle-fill");
	});
});
