import {assert, fixture, html} from "@open-wc/testing";
import * as sinon from "sinon";
import {Et2Date} from "../Et2Date";
// the date widget's input
import "../../Et2Textbox/Et2Textbox";

/**
 * Contract under test:
 * - Every capturing listener Flatpickr adds to the document while it starts is removed, with the capture flag,
 *   when the widget leaves the document.
 *
 * Why it matters: a listener added with the capture flag is only removed when the flag is given again.  One that
 * stays on the document keeps the Flatpickr instance and its input, and through them the widget and the whole
 * template around it, eg. a list closed with its application tab.
 *
 * Setup strategy:
 * - A connected et2-date with a stubbed egw, Flatpickr started with init(); sinon spies on the document's
 *   addEventListener and removeEventListener record the capturing listeners and their removal.
 *
 * Pass criteria: Flatpickr added at least one capturing "focus" listener to the document, and each of them was
 * passed to removeEventListener with the same type, the same function and the capture flag.
 */

window.egwIsMobile = () => false;

const isCapture = (options : unknown) => options === true || (typeof options === "object" && !!(options as AddEventListenerOptions)?.capture);

describe("Et2Date removes Flatpickr's document listeners", () =>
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
	afterEach(() => sinon.restore());

	it("removes the capturing listeners when the widget is removed", async() =>
	{
		// Flatpickr may already start while the widget renders
		const add = sinon.spy(document, "addEventListener");
		const element = await fixture<Et2Date>(html`<et2-date label="Date"></et2-date>`);
		await element.updateComplete;
		await element.init();
		add.restore();
		assert.isTrue(element._instance !== undefined, "Flatpickr must have started");

		const captured = add.getCalls().filter(c => c.args[0] === "focus" && isCapture(c.args[2])).map(c => ({type: c.args[0], listener: c.args[1]}));
		assert.isAbove(captured.length, 0, "Flatpickr adds a capturing listener to the document");

		const remove = sinon.spy(document, "removeEventListener");
		element.remove();
		for(const {type, listener} of captured)
		{
			assert.isTrue(remove.getCalls().some(c => c.args[0] === type && c.args[1] === listener && isCapture(c.args[2])),
				`the capturing "${type}" listener must be removed with the capture flag`);
		}
	});
});
