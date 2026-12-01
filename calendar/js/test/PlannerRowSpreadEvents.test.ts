import {assert} from "@open-wc/testing";
import "./CalendarAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";

/**
 * Contract: a planner row sorts its events into as few lines as their overlaps allow, with whole
 * day events on the top lines.
 *
 * Why it matters: one planner row spans weeks. Packing events into lines only works when each
 * line's events are placed in date order or any free gap can be reused; placing a late whole day
 * event first used to close its line to every earlier event, so users got extra lines although
 * none of their events overlapped.
 *
 * Setup: a bare Object.create(et2_calendar_planner_row.prototype) with plain event stand-ins as
 * children, hidden-weekend handling switched off.
 *
 * Pass criteria: the lines _spread_events() returns hold the expected events, in order.
 *
 * Environment: no network.
 */
const ROW_SOURCE = '/calendar/js/et2_widget_planner_row.ts';

describe('et2_calendar_planner_row _spread_events()', () =>
{
	let RowClass : any;
	let next_id = 1;

	before(async function()
	{
		this.timeout(10000);
		RowClass = (await import(ROW_SOURCE)).et2_calendar_planner_row;
	});

	/**
	 * An event stand-in, times in UTC as the planner gets them
	 */
	const event = (title : string, start : string, end : string, whole_day = false) => ({
		title,
		options: {
			value: {
				title, whole_day, app_id: next_id++,
				start: new Date(start + 'Z'),
				end: new Date(end + 'Z')
			}
		}
	});
	const whole_day = (title : string, day : string) => event(title, day + 'T00:00:00', day + 'T23:59:59', true);

	/**
	 * Run _spread_events() on a bare row and return the titles of each line
	 */
	const spread = (...events) =>
	{
		const row = Object.create(RowClass.prototype);
		row._cached_rows = [];
		row._children = events;
		row._hidden_weekend_event = () => false;
		return row._spread_events().map(line => line.map(e => e.title));
	};

	it('puts a whole day event and earlier timed events on one line', () =>
	{
		assert.deepEqual(spread(
			event('Fr', '2026-10-30T09:00:00', '2026-10-30T10:00:00'),
			whole_day('Test', '2026-11-30'),
			event('Th', '2026-11-26T09:00:00', '2026-11-26T10:00:00'),
			event('Fr 4', '2026-12-04T09:00:00', '2026-12-04T10:00:00')
		), [['Test', 'Fr', 'Th', 'Fr 4']]);
	});

	it('puts whole day events created out of date order on one line', () =>
	{
		assert.deepEqual(spread(
			whole_day('Holiday', '2026-12-02'),
			whole_day('Sick', '2026-11-10'),
			whole_day('Spa', '2026-11-20'),
			whole_day('Mes', '2026-11-02')
		), [['Mes', 'Sick', 'Spa', 'Holiday']]);
	});

	it('keeps whole day events above timed events on the same day', () =>
	{
		assert.deepEqual(spread(
			event('Meeting', '2026-11-10T09:00:00', '2026-11-10T10:00:00'),
			whole_day('Sick', '2026-11-10'),
			event('Later', '2026-11-12T09:00:00', '2026-11-12T10:00:00')
		), [['Sick', 'Later'], ['Meeting']]);
	});

	it('still splits overlapping events onto separate lines', () =>
	{
		assert.deepEqual(spread(
			event('A', '2026-11-10T09:00:00', '2026-11-10T11:00:00'),
			event('B', '2026-11-10T10:00:00', '2026-11-10T12:00:00'),
			event('C', '2026-11-10T11:00:00', '2026-11-10T13:00:00')
		), [['A', 'C'], ['B']]);
	});
});
