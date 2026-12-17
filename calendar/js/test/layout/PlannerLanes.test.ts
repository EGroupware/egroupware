import {assert} from "@open-wc/testing";
import {comparePlannerEvents, isWeekendOnlyEvent, plannerLanes} from "../../layout/plannerLanes";

/**
 * Contract: plannerLanes() stacks a planner row's events into as few lanes as their overlaps
 * allow, with whole day events on the top lanes, and, with weekends hidden, leaves out the events
 * that lie on a weekend only; and it does so without changing the events it is given.
 *
 * Why it matters: one planner row spans weeks.  Packing events into lanes only works when any free
 * gap of a lane can be reused: whole day events are placed first, so a late whole day event must
 * not close its lane to the earlier timed events, or users get extra lanes although none of their
 * events overlap.  The events come from a cache shared by every view.
 *
 * Setup: plain event objects (title, start and end as Dates, app_id = position + 1), in December
 * 2026.  Times are "user time as UTC": 09:00 for the user is 09:00Z here.  Each case of the table
 * lists the titles of the lanes it expects, from the top lane down, with weekends shown and hidden.
 *
 * Pass criteria: every case deep-equals the titles of the returned lanes; events are unchanged
 * afterwards.
 *
 * Environment: no network.
 */
interface TestEvent
{
	title : string;
	start : string;
	end : string;
	whole_day? : boolean;
}

const ev = (title : string, start : string, end : string, extra : Partial<TestEvent> = {}) : TestEvent =>
	({title, start: start + 'Z', end: end + 'Z', ...extra});

/** A whole day event: midnight to 23:59 of one or more days */
const day = (title : string, from : string, to : string = from) : TestEvent =>
	ev(title, from + 'T00:00:00', to + 'T23:59:00', {whole_day: true});

/**
 * The cases: the events, the lanes with weekends shown and, where they differ, the lanes with
 * weekends hidden.  In December 2026 the 12th and 13th, 19th and 20th, 26th and 27th are weekends.
 */
const CASES : { name : string, events : TestEvent[], lanes : string[][], noWeekend? : string[][] }[] = [
	{name: 'no events', events: [], lanes: []},
	{name: 'a single event', events: [ev('A', '2026-12-10T09:00:00', '2026-12-10T10:00:00')], lanes: [['A']]},
	{
		name: 'events apart share one lane, a Sunday one is dropped with weekends hidden',
		events: [
			ev('A', '2026-12-02T09:00:00', '2026-12-02T10:00:00'),
			ev('B', '2026-12-10T09:00:00', '2026-12-10T10:00:00'),
			ev('C', '2026-12-20T09:00:00', '2026-12-20T10:00:00')
		],
		lanes: [['A', 'B', 'C']],
		noWeekend: [['A', 'B']]
	},
	{
		name: 'an overlapping chain: the last event goes back to the first lane',
		events: [
			ev('A', '2026-12-10T09:00:00', '2026-12-10T11:00:00'),
			ev('B', '2026-12-10T10:00:00', '2026-12-10T12:00:00'),
			ev('C', '2026-12-10T11:00:00', '2026-12-10T13:00:00')
		],
		lanes: [['A', 'C'], ['B']]
	},
	{
		name: 'an event starting when the other ends shares its lane',
		events: [ev('A', '2026-12-10T09:00:00', '2026-12-10T10:00:00'), ev('B', '2026-12-10T10:00:00', '2026-12-10T11:00:00')],
		lanes: [['A', 'B']]
	},
	{
		name: 'a whole day event is above a timed event of the same day',
		events: [
			ev('Meeting', '2026-12-10T09:00:00', '2026-12-10T10:00:00'),
			day('Sick', '2026-12-10'),
			ev('Later', '2026-12-12T09:00:00', '2026-12-12T10:00:00')
		],
		lanes: [['Sick', 'Later'], ['Meeting']],
		noWeekend: [['Sick'], ['Meeting']]
	},
	{
		name: 'whole day events given out of date order share one lane, in date order',
		events: [day('Holiday', '2026-12-22'), day('Sick', '2026-12-10'), day('Spa', '2026-12-18'), day('Mes', '2026-12-02')],
		lanes: [['Mes', 'Sick', 'Spa', 'Holiday']]
	},
	{
		name: 'whole day events starting together: the longest is on top',
		events: [day('One day', '2026-12-07'), day('Week', '2026-12-07', '2026-12-11'), day('Three days', '2026-12-07', '2026-12-09')],
		lanes: [['Week'], ['Three days'], ['One day']]
	},
	{
		name: 'a multi day timed event with events during and after it',
		events: [
			ev('Trip', '2026-12-08T14:00:00', '2026-12-11T12:00:00'),
			ev('During trip', '2026-12-09T09:00:00', '2026-12-09T10:00:00'),
			ev('After trip', '2026-12-11T13:00:00', '2026-12-11T14:00:00')
		],
		lanes: [['Trip', 'After trip'], ['During trip']]
	},
	{
		name: 'events given out of order are laid out by time',
		events: [
			ev('Late', '2026-12-28T09:00:00', '2026-12-28T10:00:00'),
			ev('Early', '2026-12-01T09:00:00', '2026-12-01T10:00:00'),
			ev('Middle', '2026-12-15T09:00:00', '2026-12-15T10:00:00')
		],
		lanes: [['Early', 'Middle', 'Late']]
	},
	{
		name: 'events reaching beyond the month are laid out by their real times',
		events: [
			ev('Before', '2026-11-28T09:00:00', '2026-12-02T10:00:00'),
			ev('After', '2026-12-30T09:00:00', '2027-01-03T10:00:00'),
			ev('All of it', '2026-11-01T00:00:00', '2027-01-31T00:00:00')
		],
		lanes: [['All of it'], ['Before', 'After']]
	},
	{
		name: 'events on a weekend only are left out when weekends are hidden',
		events: [
			ev('Saturday', '2026-12-12T10:00:00', '2026-12-12T12:00:00'),
			ev('Sunday', '2026-12-13T10:00:00', '2026-12-13T12:00:00'),
			ev('Sat to Sun', '2026-12-12T20:00:00', '2026-12-13T08:00:00'),
			ev('Fri to Sat', '2026-12-11T20:00:00', '2026-12-12T08:00:00'),
			ev('Sat to Mon', '2026-12-12T10:00:00', '2026-12-14T10:00:00'),
			ev('Weekday', '2026-12-14T10:00:00', '2026-12-14T12:00:00')
		],
		lanes: [['Fri to Sat', 'Saturday', 'Sat to Sun', 'Sunday', 'Weekday'], ['Sat to Mon']],
		noWeekend: [['Fri to Sat', 'Sat to Mon', 'Weekday']]
	},
	{
		name: 'a busy month: whole day events above, timed events below',
		events: [
			day('Project', '2026-12-01', '2026-12-31'),
			day('Vacation', '2026-12-21', '2026-12-31'),
			ev('Kickoff', '2026-12-01T09:00:00', '2026-12-01T12:00:00'),
			ev('Workshop', '2026-12-01T10:00:00', '2026-12-03T16:00:00'),
			ev('Review', '2026-12-03T15:00:00', '2026-12-03T17:00:00'),
			ev('Release', '2026-12-15T08:00:00', '2026-12-15T20:00:00'),
			ev('Hotfix', '2026-12-15T12:00:00', '2026-12-16T12:00:00'),
			ev('Party', '2026-12-18T18:00:00', '2026-12-19T01:00:00')
		],
		lanes: [['Project'], ['Vacation', 'Kickoff', 'Review', 'Release', 'Party'], ['Workshop', 'Hotfix']]
	}
];

const events = (set : TestEvent[]) => set.map((e, index) => ({
	...e, app_id: String(index + 1), start: new Date(e.start), end: new Date(e.end)
}));

const titles = (lanes : { title? : string }[][]) => lanes.map(lane => lane.map(e => e.title));

describe('plannerLanes()', () =>
{
	for(const {name, events: set, lanes, noWeekend} of CASES)
	{
		it(`lays out ${name}`, () =>
		{
			assert.deepEqual(titles(plannerLanes(events(set)).lanes), lanes);
		});

		it(`lays out with weekends hidden: ${name}`, () =>
		{
			assert.deepEqual(titles(plannerLanes(events(set), {hideWeekends: true}).lanes), noWeekend ?? lanes);
		});
	}

	it('does not change the events or the list it is given', () =>
	{
		for(const {name, events: set} of CASES)
		{
			const list = set.map((e, index) => Object.freeze({...e, app_id: String(index + 1)}));
			Object.freeze(list);
			const before = JSON.stringify(list);
			plannerLanes(list, {hideWeekends: true});
			assert.equal(JSON.stringify(list), before, name);
		}
	});

	it('returns the events as passed in, and the ones left out on hidden weekends', () =>
	{
		const list = events(CASES.find(c => c.name.startsWith('events on a weekend only')).events);
		const result = plannerLanes(list, {hideWeekends: true});
		for(const lane of result.lanes)
		{
			lane.forEach(e => assert.include(list, e));
		}
		assert.deepEqual(result.hidden.map(e => e.title), ['Saturday', 'Sat to Sun', 'Sunday']);
		assert.deepEqual(plannerLanes(list).hidden, []);
	});

	it('takes ISO strings and Dates alike', () =>
	{
		const strings = CASES.find(c => c.name.startsWith('a busy month')).events;
		assert.deepEqual(titles(plannerLanes(strings).lanes), titles(plannerLanes(events(strings)).lanes));
	});

	it('reads numbers and digit strings as Unix timestamps in seconds', () =>
	{
		// 2026-12-15T09:00:00Z is 1797325200 seconds after the epoch.  A 09:00 - 10:00 (ISO),
		// B 09:30 - 10:30 (digit strings), C 10:00 - 11:00 (numbers): B overlaps A and C, which
		// only touch.  Read as milliseconds B and C would lie in January 1970, apart from A.
		const list = [
			{title: 'A', start: '2026-12-15T09:00:00Z', end: '2026-12-15T10:00:00Z'},
			{title: 'B', start: '1797327000', end: '1797330600'},
			{title: 'C', start: 1797328800, end: 1797332400}
		];
		assert.deepEqual(titles(plannerLanes(list).lanes), [['A', 'C'], ['B']]);
		// 1797670800 is Saturday 2026-12-19 09:00; read as milliseconds it would be a Wednesday
		assert.isTrue(isWeekendOnlyEvent({start: '1797670800', end: 1797678000}));
	});

	describe('packing', () =>
	{
		let next_id = 1;
		const event = (title : string, start : string, end : string, whole_day = false) => ({
			title, whole_day, app_id: next_id++,
			start: new Date(start + 'Z'),
			end: new Date(end + 'Z')
		});
		const whole_day = (title : string, day : string) => event(title, day + 'T00:00:00', day + 'T23:59:59', true);
		const spread = (...list) => titles(plannerLanes(list).lanes);

		it('puts a whole day event and earlier timed events on one lane', () =>
		{
			assert.deepEqual(spread(
				event('Fr', '2026-10-30T09:00:00', '2026-10-30T10:00:00'),
				whole_day('Test', '2026-11-30'),
				event('Th', '2026-11-26T09:00:00', '2026-11-26T10:00:00'),
				event('Fr 4', '2026-12-04T09:00:00', '2026-12-04T10:00:00')
			), [['Test', 'Fr', 'Th', 'Fr 4']]);
		});

		it('puts whole day events created out of date order on one lane', () =>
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

		it('still splits overlapping events onto separate lanes', () =>
		{
			assert.deepEqual(spread(
				event('A', '2026-11-10T09:00:00', '2026-11-10T11:00:00'),
				event('B', '2026-11-10T10:00:00', '2026-11-10T12:00:00'),
				event('C', '2026-11-10T11:00:00', '2026-11-10T13:00:00')
			), [['A', 'C'], ['B']]);
		});
	});

	describe('comparePlannerEvents()', () =>
	{
		it('orders whole day events with the same start longer first, then by app_id', () =>
		{
			const a = {whole_day: true, app_id: '2', start: '2026-12-07T00:00:00Z', end: '2026-12-07T23:59:00Z'};
			const b = {whole_day: true, app_id: '1', start: '2026-12-07T00:00:00Z', end: '2026-12-09T23:59:00Z'};
			assert.isAbove(comparePlannerEvents(a, b), 0);
			assert.isAbove(comparePlannerEvents(a, {...a, app_id: '1'}), 0);
		});
	});

	describe('isWeekendOnlyEvent()', () =>
	{
		const is = (start : string, end : string) => isWeekendOnlyEvent({start: start + 'Z', end: end + 'Z'});

		it('is true for events starting and ending on a weekend, shorter than two days', () =>
		{
			assert.isTrue(is('2026-12-12T10:00:00', '2026-12-12T12:00:00'));
			assert.isTrue(is('2026-12-12T20:00:00', '2026-12-13T08:00:00'));
		});

		it('is false for events touching a weekday', () =>
		{
			assert.isFalse(is('2026-12-11T20:00:00', '2026-12-12T08:00:00'));
			assert.isFalse(is('2026-12-12T10:00:00', '2026-12-14T10:00:00'));
		});
	});
});

/**
 * Contract: plannerLanes() packs events created out of date order: a whole day event placed
 * first does not close its lane to earlier timed events, and whole day events stay above timed
 * events of the same day.
 *
 * Why it matters: one planner row spans weeks.  Placing a late whole day event first used to
 * close its lane to every earlier event, so users got extra lanes although none of their events
 * overlapped.
 *
 * Setup: plain event objects, times in UTC as the planner gets them.
 *
 * Pass criteria: the lanes hold the expected events, in order.
 *
 * Environment: no network.
 */
describe('plannerLanes() with events out of date order', () =>
{
	let next_id = 1;
	const event = (title : string, start : string, end : string, whole_day = false) => ({
		title, whole_day, app_id: next_id++,
		start: new Date(start + 'Z'),
		end: new Date(end + 'Z')
	});
	const whole_day = (title : string, day : string) => event(title, day + 'T00:00:00', day + 'T23:59:59', true);
	const spread = (...list) => titles(plannerLanes(list).lanes);

	it('puts a whole day event and earlier timed events on one lane', () =>
	{
		assert.deepEqual(spread(
			event('Fr', '2026-10-30T09:00:00', '2026-10-30T10:00:00'),
			whole_day('Test', '2026-11-30'),
			event('Th', '2026-11-26T09:00:00', '2026-11-26T10:00:00'),
			event('Fr 4', '2026-12-04T09:00:00', '2026-12-04T10:00:00')
		), [['Test', 'Fr', 'Th', 'Fr 4']]);
	});

	it('puts whole day events created out of date order on one lane', () =>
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

	it('still splits overlapping events onto separate lanes', () =>
	{
		assert.deepEqual(spread(
			event('A', '2026-11-10T09:00:00', '2026-11-10T11:00:00'),
			event('B', '2026-11-10T10:00:00', '2026-11-10T12:00:00'),
			event('C', '2026-11-10T11:00:00', '2026-11-10T13:00:00')
		), [['A', 'C'], ['B']]);
	});
});
