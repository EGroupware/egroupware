/**
 * Calendar: scenarios of its own for the browser leak and error scan
 *
 * One per view other than its list: show the view, go to its next period and back, return to the
 * list. The planner is scanned grouped by user, by category and as a year grouped by month. The
 * events come from seed.php beside this file, which also makes calendar open with its list.
 *
 * Loaded by api/tests/scan/scenarios.mts, which describes what such a file exports and how its
 * scenarios are run.
 *
 * @link https://www.egroupware.org
 * @package calendar
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */
import type {Driver} from '../../../api/tests/scan/driver.mts';
import {inPage} from '../../../api/tests/scan/egw.mts';
import type {AppScenarios} from '../../../api/tests/scan/scenarios.mts';

/** the views scanned: the part of calendar's state that shows the view */
const VIEWS : {[kind : string] : {[state : string] : string}} = {
	'day view': {view: 'day'},
	'week view': {view: 'week'},
	'month view': {view: 'month'},
	'planner by user': {view: 'planner', sortby: 'user'},
	'planner by category': {view: 'planner', sortby: 'category'},
	'planner by month': {view: 'planner', sortby: 'month'},
};
const LIST = {view: 'listview'};

/** change calendar's state and wait until it shows it; {move: n} moves the shown view by n of its periods */
const show = (d : Driver, state : {[name : string] : string | number}) => d.evaluate(inPage(async(state : {[name : string] : string | number}, h) =>
{
	const calendar = (window as any).app.calendar;
	// calendar is done when it neither changes its state nor waits for events, stable for 300 ms
	const settled = async() =>
	{
		const end = Date.now() + 60_000;
		await h.delay(100);
		for (let stable = 0; stable < 3; await h.delay(100))
		{
			stable = calendar.state_update_in_progress || calendar._queries_in_progress.length ? 0 : stable + 1;
			if (Date.now() > end) throw new Error('calendar still loading after 60000 ms');
		}
		await h.idle('calendar');
	};
	// a number moves the shown view by that many of its periods, as its next and previous buttons do
	if (typeof state.move === 'number')
	{
		const view = (window as any).app.classes.calendar.views[calendar.state.view];
		state = {date: calendar.date.toString(view.scroll(state.move))};
	}
	calendar.update_state(state);
	await settled();
	const shown = Object.entries(state).filter(([name, value]) => name !== 'date' && calendar.state[name] !== value);
	if (shown.length) throw new Error(`calendar did not change to ${JSON.stringify(state)}: ${JSON.stringify(calendar.state)}`);
}), state);

export const scenarios : AppScenarios = Object.fromEntries(Object.entries(VIEWS).map(([kind, view]) => [kind, {
	setup: (d : Driver) => show(d, LIST),
	iterate: async(d : Driver) =>
	{
		await show(d, view);
		await show(d, {move: 1});
		await show(d, {move: -1});
		await show(d, LIST);
	},
	// also when an iteration failed: calendar opens with the view it was last in, the list scenarios need its list
	teardown: (d : Driver) => show(d, LIST),
}]));
