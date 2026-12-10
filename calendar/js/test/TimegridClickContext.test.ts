import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import "./CalendarAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";

/** See ComposeMeetingMail.test.ts for why calendar sources are imported through their explicit source path. */
const TIMEGRID_SOURCE = '/calendar/js/et2_widget_timegrid.ts';

/**
 * Contract: every click listener of et2_calendar_timegrid runs its click() with the widget as
 * `this`, whichever way the click reaches it.
 *
 * Why it matters: the time grid listens for clicks twice on its own node - in the capture phase
 * itself, once it finished loading, and in the bubble phase through the legacy widget base class,
 * which adds the widget's `click` property as it is when the node is set. A click nothing in
 * click() handles (eg. the one the browser sends to the common ancestor after the mouse was
 * pressed and released on different elements, as in dragging over the grid) is not stopped in the
 * capture phase and reaches the second listener. With an unbound method there, `this` is the
 * grid's DOM node and reading this.options throws a TypeError.
 *
 * Setup: a real et2_calendar_timegrid without parent or data, constructed but not loaded, so only
 * the base class's bubble phase listener is there; its node is attached to the document and a
 * bubbling click dispatched on the grid's scroll area, which click() does not handle.
 *
 * Pass criteria: click() ran, each time with the widget as `this`, and without throwing.
 *
 * Environment: no network.
 */
describe('et2_calendar_timegrid click listeners', () =>
{
	let TimegridClass : any;
	let grid : any;

	before(async function()
	{
		this.timeout(20000);
		TimegridClass = (await import(TIMEGRID_SOURCE)).et2_calendar_timegrid;
	});

	afterEach(() =>
	{
		sinon.restore();
		grid?.div?.[0]?.remove();
		grid = null;
	});

	it('run click() with the widget as this', () =>
	{
		// replaces click() before the constructor takes its reference to it
		const click = sinon.stub(TimegridClass.prototype, 'click');
		grid = new TimegridClass(null, {});
		document.body.append(grid.div[0]);

		grid.scrolling[0].dispatchEvent(new MouseEvent('click', {bubbles: true}));

		assert.isAbove(click.callCount, 0, 'no click listener ran, so this proves nothing');
		click.thisValues.forEach((thisValue, i) =>
		{
			assert.isTrue(thisValue === grid, 'click() call ' + (i + 1) + ' ran with ' +
				Object.prototype.toString.call(thisValue) + ' as this instead of the widget');
		});
	});

	it('do not throw for a click nothing handles', () =>
	{
		const click = sinon.spy(TimegridClass.prototype, 'click');
		grid = new TimegridClass(null, {});
		// click() reads the owners, which a grid without data does not have
		grid.options.owner = [5, 6];
		document.body.append(grid.div[0]);

		grid.scrolling[0].dispatchEvent(new MouseEvent('click', {bubbles: true}));

		assert.isAbove(click.callCount, 0, 'no click listener ran, so this proves nothing');
		click.exceptions.forEach((exception, i) =>
		{
			assert.isUndefined(exception, 'click() call ' + (i + 1) + ' threw ' + exception);
		});
	});
});
