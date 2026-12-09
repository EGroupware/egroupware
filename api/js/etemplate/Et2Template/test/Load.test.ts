import {assert, elementUpdated, fixture, html, nextFrame, oneEvent} from "@open-wc/testing";
import * as sinon from "sinon";
import {Et2Template} from "../Et2Template";
import {Et2Description} from "../../Et2Description/Et2Description";
import {assertNoElement} from "../../test/assertDom";

/**
 * Test file for Template webComponent
 *
 * In here we test just basics and simple loading to avoid as few additional dependencies as possible.
 */
// Stub global egw
// @ts-ignore
window.egw = {
	debug: () => {},
	debug_level: () => 0,
	image: () => "data:image/svg+xml;base64,PD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0idXRmLTgiPz4NCjwhLS0gR2VuZXJhdG9yOiBBZG9iZSBJbGx1c3RyYXRvciAxNS4wLjAsIFNWRyBFeHBvcnQgUGx1Zy1JbiAuIFNWRyBWZXJzaW9uOiA2LjAwIEJ1aWxkIDApICAtLT4NCjwhRE9DVFlQRSBzdmcgUFVCTElDICItLy9XM0MvL0RURCBTVkcgMS4xLy9FTiIgImh0dHA6Ly93d3cudzMub3JnL0dyYXBoaWNzL1NWRy8xLjEvRFREL3N2ZzExLmR0ZCI+DQo8c3ZnIHZlcnNpb249IjEuMSIgaWQ9IkViZW5lXzEiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgeG1sbnM6eGxpbms9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkveGxpbmsiIHg9IjBweCIgeT0iMHB4Ig0KCSB3aWR0aD0iMzJweCIgaGVpZ2h0PSIzMnB4IiB2aWV3Qm94PSIwIDAgMzIgMzIiIGVuYWJsZS1iYWNrZ3JvdW5kPSJuZXcgMCAwIDMyIDMyIiB4bWw6c3BhY2U9InByZXNlcnZlIj4NCjxwYXRoIGZpbGwtcnVsZT0iZXZlbm9kZCIgY2xpcC1ydWxlPSJldmVub2RkIiBmaWxsPSIjNjk2OTY5IiBkPSJNNi45NDMsMjguNDUzDQoJYzAuOTA2LDAuNzY1LDIuMDk3LDEuMTI3LDMuMjg2LDEuMTA5YzAuNDMsMC4wMTQsMC44NTItMC4wNjgsMS4yNjUtMC4yMDdjMC42NzktMC4xOCwxLjMyOC0wLjQ1LDEuODY2LTAuOTAyTDI5LjQwMywxNC45DQoJYzEuNzcyLTEuNDk4LDEuNzcyLTMuOTI1LDAtNS40MjJjLTEuNzcyLTEuNDk3LTQuNjQ2LTEuNDk3LTYuNDE4LDBMMTAuMTE5LDIwLjM0OWwtMi4zODktMi40MjRjLTEuNDQtMS40NTctMy43NzItMS40NTctNS4yMTIsMA0KCWMtMS40MzgsMS40Ni0xLjQzOCwzLjgyNSwwLDUuMjgxQzIuNTE4LDIzLjIwNiw1LjQ3NCwyNi45NDcsNi45NDMsMjguNDUzeiIvPg0KPC9zdmc+DQo=",
	lang: i => i + "*",
	link: i => i,
	tooltipUnbind: () => { },
	webserverUrl: ""
};
let element : Et2Template;
let keepImport : Et2Description = new Et2Description();

async function before()
{
	// Create an element to test with, and wait until it's ready
	// @ts-ignore
	element = await fixture(html`
        <et2-template>
        </et2-template>
	`);
	// Stub egw()
	sinon.stub(element, "egw").returns(window.egw);
	await elementUpdated(element);
	return element;
}

function fakedTemplate(template_text)
{
	const parser = new window.DOMParser();
	return parser.parseFromString(template_text, "text/xml").children[0];
}

const SIMPLE_EMPTY = `<overlay><template id="simple.empty"></template></overlay>`;
const SIMPLE = `<overlay><template id="simple">
<et2-description id="static" value="Static value"></et2-description>
<et2-description id="test"></et2-description>
</template></overlay>`;
const TEMPLATE_ATTRIBUTES = `<overlay><template id="attributes" class="gotClass" slot="gotSlot"></template></overlay>`;
const MULTIPLE = `<overlay>
	<template id="multiple.one" class="one"/>
	<template id="multiple.two" class="two"/>
	<template id="multiple" class="multiple"></template>
	</overlay>`;
const INVALID = `<overlay><template id="invalid"><overlay>`;

// Pre-fill cache
Et2Template.templateCache["simple.empty"] = <Element>fakedTemplate(SIMPLE_EMPTY).childNodes.item(0);
Et2Template.templateCache["simple"] = <Element>fakedTemplate(SIMPLE).childNodes.item(0);
Et2Template.templateCache["attributes"] = <Element>fakedTemplate(TEMPLATE_ATTRIBUTES).childNodes.item(0);

describe("Template widget basics", () =>
{
	// Setup run before each test
	beforeEach(before);
	// Make sure it works
	it('is defined', () =>
	{
		assert.instanceOf(element, Et2Template);
	});
	it("starts empty", () =>
	{
		assertNoElement(element.querySelectorAll("*"), "Not-loaded template has content.  It should be empty.");
	});
});
describe("Loading", () =>
{
	beforeEach(before);
	it("loads from file", async() =>
	{
		// Stub the url to point to the fixture
		let xml = fakedTemplate(SIMPLE_EMPTY);

		// @ts-ignore
		sinon.stub(element, "loadFromFile").returns(xml);

		const listener = oneEvent(element, "load");

		// Set the template to start load
		element.template = "simple.empty";

		// Wait for load & load event
		await element.updateComplete;
		const loadEvent = await listener;

		assert.exists(loadEvent);
	})
	it("loads from cache", async() =>
	{
		// Cache was pre-filled above
		const listener = oneEvent(element, "load");

		// Set the template to start load
		element.template = "simple.empty";

		// Wait for load & load event
		await element.updateComplete;
		const loadEvent = await listener;

		assert.exists(loadEvent);
	});
	it("loads with short name (from cache)", async() =>
	{
		// Cache was pre-filled above

		const listener = oneEvent(element, "load");
		// @ts-ignore
		sinon.stub(element, "getRoot").returns({
			getInstanceManager: () => {return {name: "simple"}}
		});

		// Set the template to start load, but use "short" name
		element.template = "empty";

		// Wait for load & load event
		await element.updateComplete;
		const loadEvent = await listener;

		assert.exists(loadEvent);
	});
	it("takes template attributes", async() =>
	{
		// Set the template to start load
		element.template = "attributes";

		// Wait for load
		await element.updateComplete;

		assert.isTrue(element.classList.contains("gotClass"), "Did not get class from template");
		assert.isTrue(element.hasAttribute("slot"), "Did not get slot from template");
		assert.equal(element.getAttribute("slot"), "gotSlot", "Did not get slot from template");
	});
	it("loads last template in file when it has no template otherwise", async() =>
	{
		const listener = oneEvent(element, "load");
		// Stub the url to point to the fixture
		let xml = fakedTemplate(MULTIPLE);

		// @ts-ignore
		sinon.stub(element, "loadFromFile").returns(xml);

		// We don't set the template, just give the URL
		element.id = "Test-template";
		element.url = "load a file that has several template"
		element.requestUpdate("url");

		// Wait for load
		await listener;

		assert.isTrue(element.classList.contains("multiple"));
	});

	it("shows loader while loading", async() =>
	{
		// @ts-ignore
		sinon.stub(element, "findTemplate").returns(new Promise((resolve) =>
		{
			// It's not good to wait in the test, but...
			setTimeout(() => resolve(Et2Template.templateCache["simple.empty"]), 100);
		}));

		// Set the template to start load
		element.template = "simple.empty";

		// Wait for load to start
		await nextFrame();

		// Check for loader
		let loader = element.shadowRoot.querySelector(".template--loading");
		assert.isNotNull(loader, "Loader (shown while loading) not found")

		// Wait for load, check the loader is gone
		await oneEvent(element, "load");
		loader = element.shadowRoot.querySelector(".template--loading");
		assertNoElement(loader, "Loader still there after load");
	});

	it("actually creates children", async() =>
	{
		// Set the template to start load
		element.template = "simple";

		// Wait for load
		await element.updateComplete;

		// Should be not be empty
		assert.isNotEmpty(element.querySelectorAll("*"));
		assert.isNotNull(element.querySelector("#static"), "Missing template element");
		assert.isNotNull(element.querySelector("#test"), "Missing template element");
	})
	it("does not load when disabled", async() =>
	{
		// Disable
		// @ts-ignore can't find disabled attribute, though it's inherited from Et2Widget
		element.disabled = true;

		// Set the template to start load
		element.template = "simple";

		// Wait for load
		await element.updateComplete;

		// Should be empty
		assert.isEmpty(element.querySelectorAll("*"));
	});
	it("ignores a poisoned url of literal string 'null'", async() =>
	{
		// Simulate a server-pushed "url" attribute override of null (eg. for a bare
		// <et2-template id="..."> reference tag whose sub-template was never resolved
		// server-side) getting stringified to the literal string "null" on the way in
		element.id = "app.something";
		// @ts-ignore url is a real property, but poisoned with the string "null"
		element.url = "null";

		// @ts-ignore getUrl() is protected
		const url = element.getUrl();

		assert.notEqual(url, "null", "Literal string 'null' was treated as a valid url");
	});

	it("shows a message when it can't find the template", async() =>
	{
		const clock = sinon.useFakeTimers();

		try
		{
			// Set the template to start load
			element.template = "fail";

			// Let Lit process the property change
			await element.updateComplete;

			// Advance past the timeout
			await clock.tickAsync(15000);

			// Wait for any resulting render
			await element.updateComplete;

			// Should not be empty, it has some error text
			assert.isNotEmpty(element.querySelectorAll("*"));
			assert.isTrue(element.innerText.includes("failed"));
		}
		finally
		{
			clock.restore();
		}
	});
});

/**
 * Once the template's content is in place, it waits for its child widgets to finish loading, with a timeout that
 * reports the template as failed if they take too long.
 *
 * The children here are stand-ins that hand over a promise the test controls.
 */
describe("Load timeout", () =>
{
	const TIMEOUT = 15000;
	let clock : sinon.SinonFakeTimers;
	let loadFailed : sinon.SinonStub;

	/**
	 * Give the template a child whose loading finishes with the given promise
	 */
	function addChild(loaded : Promise<any>)
	{
		element.getChildren().push(<any>{
			loadingFinished: (promises : Promise<any>[]) => promises.push(loaded)
		});
	}

	/**
	 * How many timers the template's own timeout accounts for
	 */
	function pendingTimeouts() : number
	{
		return Object.values((<any>clock).timers ?? {}).filter((timer : any) => timer.delay === TIMEOUT).length;
	}

	beforeEach(async() =>
	{
		await before();
		clock = sinon.useFakeTimers();
		// @ts-ignore
		loadFailed = sinon.stub(element, "loadFailed");
	});
	afterEach(() =>
	{
		clock.restore();
	});

	it("drops the timeout once every child has loaded", async() =>
	{
		addChild(Promise.resolve());

		// @ts-ignore loadFinished() is protected
		await element.loadFinished();

		assert.equal(pendingTimeouts(), 0, "The timeout was still pending after everything loaded");

		await clock.tickAsync(TIMEOUT);
		assert.isFalse(loadFailed.called, "A template that loaded was reported as failed");
	});

	it("keeps the timeout while a child is still loading, and drops it when that child is done", async() =>
	{
		let finish : () => void;
		addChild(new Promise<void>(resolve => finish = resolve));

		// @ts-ignore loadFinished() is protected
		const finished = element.loadFinished();
		await clock.tickAsync(TIMEOUT / 3);
		assert.equal(pendingTimeouts(), 1, "The timeout was dropped while a child was still loading");

		finish();
		await finished;
		assert.equal(pendingTimeouts(), 0, "The timeout was still pending after everything loaded");

		await clock.tickAsync(TIMEOUT);
		assert.isFalse(loadFailed.called, "A template that loaded was reported as failed");
	});

	it("reports a timeout when a child fails to load", async() =>
	{
		addChild(Promise.reject(new Error("child failed")));

		// @ts-ignore loadFinished() is protected
		const failure = await element.loadFinished().then(() => null, (e : Error) => e);
		assert.equal(failure?.message, "child failed", "The child's failure did not reach the caller");
		assert.equal(pendingTimeouts(), 1, "The timeout was dropped although a child failed");
		assert.isFalse(loadFailed.called, "Reported as failed before the timeout");

		await clock.tickAsync(TIMEOUT);
		assert.isTrue(loadFailed.calledOnceWith("Load timeout"), "A failed child was not reported after the timeout");
	});

	it("reports a timeout when one child fails and the others load", async() =>
	{
		addChild(Promise.resolve());
		addChild(Promise.reject(new Error("child failed")));
		addChild(Promise.resolve());

		// @ts-ignore loadFinished() is protected
		await element.loadFinished().catch(() => {});
		assert.equal(pendingTimeouts(), 1, "The timeout was dropped although a child failed");

		await clock.tickAsync(TIMEOUT);
		assert.isTrue(loadFailed.calledOnceWith("Load timeout"), "A failed child was not reported after the timeout");
	});

	it("reports a timeout when a child never finishes loading", async() =>
	{
		addChild(new Promise(() => {}));

		// @ts-ignore loadFinished() is protected
		const finished = element.loadFinished();
		await clock.tickAsync(TIMEOUT - 1);
		assert.isFalse(loadFailed.called, "Reported as failed before the timeout");

		await clock.tickAsync(1);
		await finished;
		assert.isTrue(loadFailed.calledOnceWith("Load timeout"), "A child that never loads was not reported after the timeout");
	});
});
