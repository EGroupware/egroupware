import {assert, fixture, fixtureCleanup, html} from "@open-wc/testing";
import * as sinon from "sinon";
import {sendKeys, sendMouse} from "@web/test-runner-commands";
import {Et2Date} from "../Et2Date";
import "../Et2DateTime";
// the date widget's input
import "../../Et2Textbox/Et2Textbox";

/**
 * Contract under test: a date field keeps and reports its value the way a user works with it.
 * - Entering and leaving a field without editing keeps its value and sends no "change".
 * - A typed date that is only complete once the field is left (eg. "2026-9-1" for 2026-09-01) becomes the value
 *   when the field is left, with exactly one "change".
 * - A value set from code sends no "change" and survives the input being drawn again.
 * - Escape with the cursor in the field closes an open calendar, keeps the cursor and the text in the field and is
 *   not passed on (a dialog around the field stays open); with the calendar closed Escape is passed on.
 *
 * Why it matters: Flatpickr writes the stored value straight into the <input> inside the widget's et2-textbox.
 * The et2-textbox draws that <input> from its own value, so whenever the two differ the next redraw (leaving the
 * field is enough to cause one) replaces the date with whatever the et2-textbox still has - the field keeps
 * showing a date, but submits nothing.
 *
 * Setup strategy:
 * - A connected et2-date / et2-date-time with a stubbed egw, above a button to click on "outside".
 * - The field is entered and left with real input from the test runner (mouse click on the visible input, typed
 *   keys, Tab, click on the button), not with dispatched events: focus order and trusted events are what decides
 *   how Flatpickr closes.
 * - "change" events are recorded on the widget together with the value at that moment.
 *
 * Pass criteria are the widget's value (what would be submitted), the text the user sees in the field and the
 * recorded "change" events; each test states the exact values.
 *
 * Environment: the widgets treat what the user sees as UTC, so the timezone of the machine running the tests does
 * not matter.
 */

window.egwIsMobile = () => false;

const wait = (ms : number) => new Promise(resolve => setTimeout(resolve, ms));

/** Middle of an element in viewport coordinates, as the test runner's mouse wants it */
async function center(el : Element) : Promise<[number, number]>
{
	el.scrollIntoView({block: "center"});
	await wait(50);
	const rect = el.getBoundingClientRect();
	return [Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2)];
}

/**
 * Create a date widget with its Flatpickr started and "change" events recorded
 *
 * @param tag et2-date or et2-date-time
 * @param value initial value, set from code before the user does anything
 */
async function setup(tag : "et2-date" | "et2-date-time" = "et2-date", value? : string)
{
	const box = await fixture<HTMLDivElement>(html`
        <div style="padding: 2em">
            <div id="widget"></div>
            <div style="height: 30em"></div>
            <button id="outside">outside</button>
        </div>`);
	const element = <Et2Date>document.createElement(tag);
	element.setAttribute("label", "Date");
	box.querySelector("#widget").append(element);
	await element.updateComplete;
	await element.init();
	await element.updateComplete;
	assert.isTrue(element._instance !== undefined, "Flatpickr must have started");

	const changes : string[] = [];
	element.addEventListener("change", () => changes.push(element.value));
	if(value)
	{
		element.value = value;
		await element.updateComplete;
		// "change" is sent after an update, give a wrong one the time to arrive
		await wait(200);
	}
	return {
		element,
		changes,
		/** The input the user sees and types into */
		visible: <HTMLInputElement>element._instance.altInput,
		outside: <HTMLElement>box.querySelector("#outside")
	};
}

/** Let Flatpickr close, the widget update and any "change" arrive */
async function settle(element : Et2Date)
{
	await wait(400);
	await element.updateComplete;
}

describe("Et2Date keeps its value through real user input", () =>
{
	beforeEach(() =>
	{
		sinon.stub(Et2Date.prototype, "egw").returns(<any>{
			lang: i => i,
			tooltipUnbind: () => {},
			preference: (pref) => pref == "lang" ? Promise.resolve("en") : null,
			image: () => "",
			holidays: () => Promise.resolve({})
		});
	});
	afterEach(async() =>
	{
		fixtureCleanup();
		sinon.restore();
		// Put the mouse and the focus back, the next test file gets the same page state it would get on its own
		await sendMouse({type: "move", position: [0, 0]});
	});

	it("a value set from code sends no change and survives the input being drawn again", async() =>
	{
		const {element, changes, visible} = await setup("et2-date", "2026-03-15T00:00:00Z");

		assert.equal(element.value, "2026-03-15T00:00:00Z");
		assert.deepEqual(changes, [], "setting the value from code is not a change by the user");

		(<any>element._inputNode).requestUpdate();
		await (<any>element._inputNode).updateComplete;

		assert.equal(element.value, "2026-03-15T00:00:00Z", "value lost when the input was drawn again");
		assert.equal(visible.value, "2026-03-15");
	});

	it("click into the field and click outside without editing keeps the value", async() =>
	{
		const {element, changes, visible, outside} = await setup("et2-date", "2026-03-15T00:00:00Z");

		await sendMouse({type: "click", position: await center(visible)});
		await wait(100);
		assert.isTrue(element._instance.isOpen, "clicking the field opens the calendar");
		await sendMouse({type: "click", position: await center(outside)});
		await settle(element);

		assert.isFalse(element._instance.isOpen, "clicking outside closes the calendar");
		assert.equal(element.value, "2026-03-15T00:00:00Z", "value lost by entering and leaving the field");
		assert.equal(visible.value, "2026-03-15");
		assert.deepEqual(changes, [], "nothing was changed");
	});

	it("click into the field and leave with Tab without editing keeps the value", async() =>
	{
		const {element, changes, visible} = await setup("et2-date", "2026-03-15T00:00:00Z");

		await sendMouse({type: "click", position: await center(visible)});
		await wait(100);
		await sendKeys({press: "Tab"});
		await settle(element);

		assert.equal(element.value, "2026-03-15T00:00:00Z", "value lost by entering and leaving the field");
		assert.equal(visible.value, "2026-03-15");
		assert.deepEqual(changes, [], "nothing was changed");
	});

	it("a typed date is taken over with one change when clicking outside", async() =>
	{
		const {element, changes, visible, outside} = await setup();

		await sendMouse({type: "click", position: await center(visible)});
		await wait(100);
		// Not the display format (that would be 2026-09-01), so it is not taken over while typing
		await sendKeys({type: "2026-9-1"});
		await wait(100);
		assert.deepEqual(changes, [], "an incomplete date is no change yet");
		await sendMouse({type: "click", position: await center(outside)});
		await settle(element);

		assert.equal(element.value, "2026-09-01T00:00:00Z");
		assert.equal(visible.value, "2026-09-01", "the typed date is shown in the display format");
		assert.deepEqual(changes, ["2026-09-01T00:00:00Z"], "exactly one change, with the new value");
	});

	for(const key of ["Tab", "Enter"])
	{
		it("a typed date is taken over with one change when leaving with " + key, async() =>
		{
			const {element, changes, visible} = await setup();

			await sendMouse({type: "click", position: await center(visible)});
			await wait(100);
			await sendKeys({type: "2026-9-1"});
			await wait(100);
			await sendKeys({press: key});
			await settle(element);

			assert.equal(element.value, "2026-09-01T00:00:00Z");
			assert.equal(visible.value, "2026-09-01");
			assert.deepEqual(changes, ["2026-09-01T00:00:00Z"], "exactly one change, with the new value");
		});
	}

	it("a typed date replaces the previous value with one change when clicking outside", async() =>
	{
		const {element, changes, visible, outside} = await setup("et2-date", "2026-03-15T00:00:00Z");

		await sendMouse({type: "click", position: await center(visible)});
		await wait(100);
		await sendKeys({press: "Control+a"});
		await sendKeys({type: "2026-9-1"});
		await wait(100);
		await sendMouse({type: "click", position: await center(outside)});
		await settle(element);

		assert.equal(element.value, "2026-09-01T00:00:00Z");
		assert.deepEqual(changes, ["2026-09-01T00:00:00Z"], "exactly one change, with the new value");
	});

	it("emptying the field and clicking outside clears the value", async() =>
	{
		const {element, changes, visible, outside} = await setup("et2-date", "2026-03-15T00:00:00Z");

		await sendMouse({type: "click", position: await center(visible)});
		await wait(100);
		await sendKeys({press: "Control+a"});
		await sendKeys({press: "Backspace"});
		await wait(100);
		await sendMouse({type: "click", position: await center(outside)});
		await settle(element);

		assert.equal(element.value, "");
		assert.equal(visible.value, "");
		assert.isNotEmpty(changes, "emptying the field is a change");
		assert.deepEqual(changes.filter(value => value !== ""), [], "every change reports the empty value");
	});

	it("picking a day in the calendar sets the value with one change", async() =>
	{
		const {element, changes, visible} = await setup("et2-date", "2026-03-15T00:00:00Z");

		await sendMouse({type: "click", position: await center(visible)});
		await wait(300);
		const day = Array.from(element._instance.daysContainer.querySelectorAll(".flatpickr-day:not(.prevMonthDay):not(.nextMonthDay)"))
			.find(d => d.textContent == "20");
		await sendMouse({type: "click", position: await center(day)});
		await settle(element);

		assert.equal(element.value, "2026-03-20T00:00:00Z");
		assert.equal(visible.value, "2026-03-20");
		assert.deepEqual(changes, ["2026-03-20T00:00:00Z"], "exactly one change, with the new value");
	});

	it("date-time: click into the field and click outside without editing keeps the value", async() =>
	{
		const {element, changes, visible, outside} = await setup("et2-date-time", "2026-03-15T10:30:00Z");
		const before = element.value;
		const shown = visible.value;
		assert.isNotEmpty(before, "the value set from code must be there to begin with");

		await sendMouse({type: "click", position: await center(visible)});
		await wait(100);
		await sendMouse({type: "click", position: await center(outside)});
		await settle(element);

		assert.equal(element.value, before, "value lost by entering and leaving the field");
		assert.equal(visible.value, shown);
		assert.deepEqual(changes, [], "nothing was changed");
	});

	it("date-time: a typed date and time is taken over with one change when clicking outside", async() =>
	{
		const {element, changes, visible, outside} = await setup("et2-date-time");

		await sendMouse({type: "click", position: await center(visible)});
		await wait(100);
		// Not the display format (that would be 2026-09-01 10:30), so it is not taken over while typing
		await sendKeys({type: "2026-9-1 10:30"});
		await wait(100);
		assert.deepEqual(changes, [], "an incomplete date is no change yet");
		await sendMouse({type: "click", position: await center(outside)});
		await settle(element);

		assert.equal(element.value, "2026-09-01T10:30:00Z");
		assert.equal(visible.value, "2026-09-01 10:30", "the typed date is shown in the display format");
		assert.deepEqual(changes, ["2026-09-01T10:30:00Z"], "exactly one change, with the new value");
	});

	it("Escape with the cursor in the field closes the calendar and nothing else", async() =>
	{
		const {element, changes, visible} = await setup("et2-date", "2026-03-15T00:00:00Z");
		// What a dialog around the field would get
		const outer : string[] = [];
		const listen = (e : KeyboardEvent) => outer.push(e.key);
		document.addEventListener("keydown", listen);

		try
		{
			await sendMouse({type: "click", position: await center(visible)});
			await wait(100);
			assert.isTrue(element._instance.isOpen, "clicking the field opens the calendar");
			await sendKeys({press: "Escape"});
			await settle(element);

			assert.isFalse(element._instance.isOpen, "Escape closes the calendar");
			assert.deepEqual(outer, [], "Escape that closes the calendar must not also close what the field is in");
			assert.strictEqual((<ShadowRoot>visible.getRootNode()).activeElement, visible, "the cursor stays in the field");
			assert.equal(element.value, "2026-03-15T00:00:00Z");
			assert.equal(visible.value, "2026-03-15");
			assert.deepEqual(changes, [], "nothing was changed");

			// The calendar is closed now, Escape is for whatever the field is in
			await sendKeys({press: "Escape"});
			await settle(element);
			assert.deepEqual(outer, ["Escape"], "Escape with the calendar closed is passed on");
		}
		finally
		{
			document.removeEventListener("keydown", listen);
		}
	});

	it("a typed date is still taken over with one change when the calendar was closed with Escape first", async() =>
	{
		const {element, changes, visible} = await setup();

		await sendMouse({type: "click", position: await center(visible)});
		await wait(100);
		await sendKeys({type: "2026-9-1"});
		await sendKeys({press: "Escape"});
		await wait(100);
		assert.isFalse(element._instance.isOpen, "Escape closes the calendar");
		assert.equal(visible.value, "2026-9-1", "Escape leaves what was typed alone");
		await sendKeys({press: "Tab"});
		await settle(element);

		assert.equal(element.value, "2026-09-01T00:00:00Z");
		assert.equal(visible.value, "2026-09-01");
		assert.deepEqual(changes, ["2026-09-01T00:00:00Z"], "exactly one change, with the new value");
	});
});
