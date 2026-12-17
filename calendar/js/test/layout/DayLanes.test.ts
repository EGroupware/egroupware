import {assert} from "@open-wc/testing";
import {compareDayEvents, dayLanes, dayEventTimes, dayStartSeconds} from "../../layout/dayLanes";

/**
 * Contract: dayLanes() sorts a day's events into lanes, side by side where they overlap, with the
 * start and end minute of each in the day, its multiday flag and whether it belongs in the
 * all-day area; and it does so without changing the events it is given.
 *
 * Why it matters: the lanes decide how overlapping events sit side by side in the day and week
 * views.  The events come from a cache shared by every view, so writing into them changes what
 * the other views get.
 *
 * Setup: plain event objects (title, start, end, optional whole_day and non_blocking, and
 * app_id = position + 1), laid out for 2026-12-15 at midnight UTC.  Times are "user time as UTC":
 * 09:00 for the user is 09:00Z here.  Each case of the table lists its lanes as
 * [title, start minute, end minute, flags], flags being 'multiday' (the event continues into
 * another day) and 'top' (shown in the all-day area).
 *
 * Pass criteria: every case deep-equals the expected lanes; events are unchanged afterwards.
 *
 * Environment: no network.
 */

interface TestEvent
{
	title : string;
	start : string;
	end : string;
	whole_day? : boolean;
	non_blocking? : boolean;
}

type Box = [title : string, startMinute : number, endMinute : number, flags? : string];

const DAY = '2026-12-15';
const D = DAY + 'T';

const ev = (title : string, start : string, end : string, extra : Partial<TestEvent> = {}) : TestEvent =>
	({title, start: start + 'Z', end: end + 'Z', ...extra});

/** A whole day event: midnight to 23:59 of one or more days */
const wholeDay = (title : string, from : string, to : string = from, non_blocking : boolean = false) : TestEvent =>
	ev(title, from + 'T00:00:00', to + 'T23:59:00', {whole_day: true, non_blocking});

/** Eleven events of a working day, with every kind of overlap */
const BUSY_DAY : TestEvent[] = [
	ev('Standup', D + '09:00:00', D + '09:15:00'),
	ev('Review', D + '09:00:00', D + '10:00:00'),
	ev('Call', D + '09:30:00', D + '10:30:00'),
	ev('Workshop', D + '10:00:00', D + '12:00:00'),
	ev('Lunch', D + '12:00:00', D + '13:00:00'),
	ev('1:1', D + '12:30:00', D + '13:00:00'),
	ev('Planning', D + '13:00:00', D + '15:00:00'),
	ev('Demo', D + '14:00:00', D + '14:30:00'),
	ev('Retro', D + '14:15:00', D + '15:15:00'),
	ev('Late', D + '18:00:00', D + '23:30:00'),
	wholeDay('Release day', DAY, DAY, true)
];

const CASES : { name : string, events : TestEvent[], lanes : Box[][] }[] = [
	{name: 'no events', events: [], lanes: []},
	{
		name: 'a single event',
		events: [ev('A', D + '09:00:00', D + '10:00:00')],
		lanes: [[['A', 540, 600]]]
	},
	{
		name: 'two events apart share a lane',
		events: [ev('A', D + '09:00:00', D + '10:00:00'), ev('B', D + '11:00:00', D + '12:00:00')],
		lanes: [[['A', 540, 600], ['B', 660, 720]]]
	},
	{
		name: 'two overlapping events get a lane each',
		events: [ev('A', D + '09:00:00', D + '10:30:00'), ev('B', D + '10:00:00', D + '11:00:00')],
		lanes: [[['A', 540, 630]], [['B', 600, 660]]]
	},
	{
		name: 'an event starting when the other ends shares its lane',
		events: [ev('A', D + '09:00:00', D + '10:00:00'), ev('B', D + '10:00:00', D + '11:00:00')],
		lanes: [[['A', 540, 600], ['B', 600, 660]]]
	},
	{
		name: 'a chain of three reuses the first lane for the last',
		events: [
			ev('A', D + '09:00:00', D + '11:00:00'),
			ev('B', D + '10:00:00', D + '12:00:00'),
			ev('C', D + '11:00:00', D + '13:00:00')
		],
		lanes: [[['A', 540, 660], ['C', 660, 780]], [['B', 600, 720]]]
	},
	{
		name: 'six events at the same time get six lanes',
		events: [1, 2, 3, 4, 5, 6].map(n => ev('E' + n, D + '15:00:00', D + '16:00:00')),
		lanes: [1, 2, 3, 4, 5, 6].map(n => [['E' + n, 900, 960]] as Box[])
	},
	{
		name: 'nested events: later ones fill the gaps of the lanes beside the outer event',
		events: [
			ev('Outer', D + '08:00:00', D + '18:00:00'),
			ev('Inner 1', D + '09:00:00', D + '10:00:00'),
			ev('Inner 2', D + '09:30:00', D + '11:00:00'),
			ev('Inner 3', D + '12:00:00', D + '13:00:00')
		],
		lanes: [[['Outer', 480, 1080]], [['Inner 1', 540, 600], ['Inner 3', 720, 780]], [['Inner 2', 570, 660]]]
	},
	{
		name: 'events starting together are ordered shortest first',
		events: [
			ev('Long', D + '09:00:00', D + '12:00:00'),
			ev('Short', D + '09:00:00', D + '09:30:00'),
			ev('Middle', D + '09:00:00', D + '10:00:00')
		],
		lanes: [[['Short', 540, 570]], [['Middle', 540, 600]], [['Long', 540, 720]]]
	},
	{
		name: 'events given out of order are laid out by time',
		events: [
			ev('Late', D + '16:00:00', D + '17:00:00'),
			ev('Early', D + '08:00:00', D + '09:00:00'),
			ev('Noon', D + '12:00:00', D + '13:00:00'),
			ev('Early overlap', D + '08:30:00', D + '09:30:00')
		],
		lanes: [[['Early', 480, 540], ['Noon', 720, 780], ['Late', 960, 1020]], [['Early overlap', 510, 570]]]
	},
	{
		name: 'a zero length event shares its lane with the one starting then',
		events: [ev('Point', D + '10:00:00', D + '10:00:00'), ev('After', D + '10:00:00', D + '11:00:00')],
		lanes: [[['Point', 600, 600], ['After', 600, 660]]]
	},
	{
		name: 'short events overlap by their real times',
		events: [
			ev('5 min', D + '10:00:00', D + '10:05:00'),
			ev('15 min', D + '10:05:00', D + '10:20:00'),
			ev('Other 15', D + '10:10:00', D + '10:25:00')
		],
		lanes: [[['5 min', 600, 605], ['15 min', 605, 620]], [['Other 15', 610, 625]]]
	},
	{
		name: 'an event started yesterday begins at 00:00 and is multiday',
		events: [ev('Overnight', '2026-12-14T22:00:00', D + '02:00:00'), ev('Morning', D + '01:00:00', D + '03:00:00')],
		lanes: [[['Overnight', 0, 120, 'multiday']], [['Morning', 60, 180]]]
	},
	{
		name: 'an event ending tomorrow ends at 23:59 and is multiday',
		events: [ev('Late shift', D + '22:00:00', '2026-12-16T06:00:00'), ev('Evening', D + '21:00:00', D + '23:00:00')],
		lanes: [[['Evening', 1260, 1380]], [['Late shift', 1320, 1439, 'multiday']]]
	},
	{
		name: 'an event ending at midnight exactly counts as continuing',
		events: [ev('To midnight', D + '20:00:00', '2026-12-16T00:00:00')],
		lanes: [[['To midnight', 1200, 1439, 'multiday']]]
	},
	{
		name: 'an event spanning the day from outside covers all of it',
		events: [ev('Conference', '2026-12-14T09:00:00', '2026-12-17T17:00:00'), ev('Talk', D + '10:00:00', D + '11:00:00')],
		lanes: [[['Conference', 0, 1439, 'multiday']], [['Talk', 600, 660]]]
	},
	{
		name: 'a blocking whole day event takes a lane of the grid',
		events: [wholeDay('Away', DAY), ev('Meeting', D + '10:00:00', D + '11:00:00')],
		lanes: [[['Away', 0, 1439]], [['Meeting', 600, 660]]]
	},
	{
		name: 'a non blocking whole day event goes to the all-day area, in lane 0',
		events: [wholeDay('Birthday', DAY, DAY, true), ev('Meeting', D + '10:00:00', D + '11:00:00')],
		lanes: [[['Birthday', 0, 1439, 'top'], ['Meeting', 600, 660]]]
	},
	{
		name: 'whole day events in the all-day area: longer first, then by title',
		events: [
			wholeDay('Beta', DAY, DAY, true),
			wholeDay('Alpha', DAY, DAY, true),
			wholeDay('Week long', '2026-12-14', '2026-12-18', true),
			wholeDay('Two days', DAY, '2026-12-16', true),
			ev('Timed', D + '09:00:00', D + '10:00:00')
		],
		lanes: [[
			['Week long', 0, 1439, 'multiday top'], ['Two days', 0, 1439, 'multiday top'],
			['Alpha', 0, 1439, 'top'], ['Beta', 0, 1439, 'top'], ['Timed', 540, 600]
		]]
	},
	{
		name: 'blocking and non blocking whole day events mixed with timed events',
		events: [
			wholeDay('On top', DAY, DAY, true),
			wholeDay('In grid', DAY),
			ev('Timed', D + '09:00:00', D + '10:00:00'),
			ev('Timed 2', D + '09:30:00', D + '10:30:00')
		],
		lanes: [
			[['In grid', 0, 1439], ['On top', 0, 1439, 'top']],
			[['Timed', 540, 600]],
			[['Timed 2', 570, 630]]
		]
	},
	{
		name: 'a busy day',
		events: BUSY_DAY,
		lanes: [
			[
				['Release day', 0, 1439, 'top'], ['Standup', 540, 555], ['Call', 570, 630], ['Lunch', 720, 780],
				['Planning', 780, 900], ['Late', 1080, 1410]
			],
			[['Review', 540, 600], ['Workshop', 600, 720], ['1:1', 750, 780], ['Demo', 840, 870]],
			[['Retro', 855, 915]]
		]
	}
];

/** Deep-freeze, so any write into an event or the list throws */
function freeze<T>(value : T) : T
{
	if(value && typeof value === 'object' && !Object.isFrozen(value))
	{
		Object.values(value).forEach(freeze);
		Object.freeze(value);
	}
	return value;
}

const events = (set : TestEvent[]) => set.map((e, index) => ({...e, app_id: index + 1}));

/** The lanes of a case in the shape of its expectation */
const boxes = (set : TestEvent[]) : Box[][] =>
	dayLanes(events(set), new Date(DAY + 'T00:00:00Z')).lanes.map(lane => lane.map(e =>
	{
		const flags = [e.multiday ? 'multiday' : '', e.whole_day_on_top ? 'top' : ''].filter(Boolean).join(' ');
		return flags ? [e.event.title, e.start_m, e.end_m, flags] : [e.event.title, e.start_m, e.end_m];
	}));

describe('dayLanes()', () =>
{
	for(const {name, events: set, lanes} of CASES)
	{
		it(`lays out ${name}`, () =>
		{
			assert.deepEqual(boxes(set), lanes);
		});
	}

	it('does not change the events or the list it is given', () =>
	{
		for(const {name, events: set} of CASES)
		{
			const list = freeze(events(set));
			const before = JSON.stringify(list);
			dayLanes(list, new Date(DAY + 'T00:00:00Z'));
			assert.equal(JSON.stringify(list), before, name);
		}
	});

	it('returns the events as passed in, and new Dates for start and end', () =>
	{
		const event = {title: 'A', start: new Date(DAY + 'T09:00:00Z'), end: new Date(DAY + 'T10:00:00Z')};
		const [[layout]] = dayLanes([event], new Date(DAY + 'T00:00:00Z')).lanes;
		assert.strictEqual(layout.event, event);
		assert.notStrictEqual(layout.start, event.start);
		assert.equal(layout.start.valueOf(), event.start.valueOf());
		assert.equal(layout.lane, 0);
	});

	it('lists the events for the top separately, and they stay in lane 0', () =>
	{
		const result = dayLanes(events(BUSY_DAY), new Date(DAY + 'T00:00:00Z'));
		assert.deepEqual(result.onTop.map(e => e.event.title), ['Release day']);
		assert.strictEqual(result.onTop[0], result.lanes[0][0]);
		assert.equal(result.onTop[0].lane, 0);
	});

	it('gives each event the index of its lane', () =>
	{
		const result = dayLanes(events(BUSY_DAY), new Date(DAY + 'T00:00:00Z'));
		result.lanes.forEach((lane, l) => lane.forEach(e => assert.equal(e.lane, l, e.event.title)));
	});

	it('takes ISO strings, Dates and Unix timestamps in seconds alike', () =>
	{
		const start = DAY + 'T09:00:00Z', end = DAY + 'T10:30:00Z';
		// 2026-12-15T09:00:00Z is 1797325200 seconds after the epoch, 10:30 is 5400 seconds later
		for(const value of [
			{start, end},
			{start: DAY + 'T09:00:00', end: DAY + 'T10:30:00'},
			{start: new Date(start), end: new Date(end)},
			{start: 1797325200, end: 1797330600},
			{start: '1797325200', end: '1797330600'}
		])
		{
			const [[layout]] = dayLanes([value], new Date(DAY + 'T00:00:00Z')).lanes;
			assert.deepInclude(layout, {start_m: 540, end_m: 630, multiday: false, whole_day_on_top: false}, JSON.stringify(value));
			assert.equal(layout.start.toJSON(), '2026-12-15T09:00:00.000Z', JSON.stringify(value));
		}
	});

	it('compares titles of whole day events with the collation given', () =>
	{
		const wd = (title : string) => ({title, whole_day: true, non_blocking: true, start: DAY + 'T00:00:00Z', end: DAY + 'T23:59:00Z'});
		const titlesFor = (collation? : any) =>
			dayLanes([wd('z'), wd('ä')], new Date(DAY + 'T00:00:00Z'), {collation}).onTop.map(e => e.event.title);
		assert.deepEqual(titlesFor('de'), ['ä', 'z']);
		assert.deepEqual(titlesFor('sv'), ['z', 'ä'], 'Swedish sorts ä after z');
		assert.deepEqual(titlesFor(new Intl.Collator('sv')), ['z', 'ä']);
		assert.isAbove(compareDayEvents(wd('ä'), wd('z'), 'sv'), 0);
	});

	it('lays out nothing without a day', () =>
	{
		assert.deepEqual(dayLanes(events(BUSY_DAY), undefined), {lanes: [], onTop: [], dropped: []});
	});

	it('leaves out an event listed under another day that does not span this one', () =>
	{
		const moved = {title: 'Moved', date: '20261216', start: '2026-12-16T09:00:00Z', end: '2026-12-16T10:00:00Z'};
		const spanning = {title: 'Spanning', date: '20261214', start: '2026-12-14T09:00:00Z', end: '2026-12-16T10:00:00Z'};
		const here = {title: 'Here', date: '20261215', start: DAY + 'T09:00:00Z', end: DAY + 'T10:00:00Z'};
		const result = dayLanes([moved, spanning, here], new Date(DAY + 'T00:00:00Z'));
		assert.deepEqual(result.dropped, [moved]);
		assert.deepEqual(result.lanes.map(c => c.map(e => e.event.title)), [['Spanning'], ['Here']]);
		// The key can be given explicitly
		assert.deepEqual(dayLanes([here], new Date(DAY + 'T00:00:00Z'), {dayKey: '20261216'}).dropped, [here]);
	});

	it('keeps whole_day_on_top for events that are not 00:00 - 23:59', () =>
	{
		const holiday = {title: 'Holiday', start: DAY + 'T00:00:00Z', end: DAY + 'T23:59:59Z', whole_day_on_top: true};
		const result = dayLanes([holiday], new Date(DAY + 'T00:00:00Z'));
		// 23:59:59 has minute 59 too, so it counts as 00:00 - 23:59 and non_blocking decides
		assert.isFalse(result.lanes[0][0].whole_day_on_top);
		const holiday2 = {...holiday, end: DAY + 'T23:58:00Z'};
		assert.isTrue(dayLanes([holiday2], new Date(DAY + 'T00:00:00Z')).lanes[0][0].whole_day_on_top);
	});

	describe('day start correction', () =>
	{
		it('is a no-op for midnight UTC', () =>
		{
			const day = new Date(DAY + 'T00:00:00Z');
			assert.equal(dayStartSeconds(day), day.valueOf() / 1000);
		});

		it('takes the UTC hours off a day that is not at midnight UTC, keeping the minutes', () =>
		{
			assert.equal(dayStartSeconds(new Date('2026-12-14T23:00:00Z')), Date.parse('2026-12-14T00:00:00Z') / 1000);
			assert.equal(dayStartSeconds(new Date('2026-03-29T05:30:00Z')), Date.parse('2026-03-29T00:30:00Z') / 1000);
		});

		it('counts minutes from the corrected start', () =>
		{
			const times = dayEventTimes({start: '2026-12-14T09:00:00Z', end: '2026-12-14T10:00:00Z'}, new Date('2026-12-14T23:00:00Z'));
			assert.deepInclude(times, {start_m: 540, end_m: 600, multiday: false});
		});
	});

	describe('compareDayEvents()', () =>
	{
		const wd = (title : string, from : string, to : string) =>
			({title, whole_day: true, start: from + 'T00:00:00Z', end: to + 'T23:59:00Z'});

		it('puts whole day events first', () =>
		{
			assert.isBelow(compareDayEvents(wd('X', DAY, DAY), {start: DAY + 'T00:00:00Z', end: DAY + 'T01:00:00Z'}), 0);
		});

		it('orders whole day events by length, then by title when within 6 minutes', () =>
		{
			assert.isBelow(compareDayEvents(wd('Z', DAY, '2026-12-16'), wd('A', DAY, DAY)), 0);
			const short = {...wd('A', DAY, DAY), end: DAY + 'T23:54:00Z'};
			assert.isAbove(compareDayEvents(wd('B', DAY, DAY), short), 0, 'same length within 6 minutes: by title');
		});
	});
	/**
	 * Contract: `wholeDay.onTop` chooses which 00:00 - 23:59 events are one-liners in the all-day
	 * area: only non-blocking ones (default), all of them, or all but the user's own blocking ones.
	 * Why it matters: users choose this per preference; a blocking whole-day event left in the grid
	 * pushes every timed event of the day into a narrower lane.
	 * Setup: one day with a blocking own, a blocking foreign and a non-blocking whole-day event
	 * plus one timed event.  Pass criteria: titles in the all-day area and the timed event's lane.
	 */
	describe('whole-day events on top', () =>
	{
		const day = new Date(DAY + 'T00:00:00Z');
		const whole = (title : string, extra = {}) =>
			({title, start: DAY + 'T00:00:00Z', end: DAY + 'T23:59:00Z', ...extra});
		const events = [
			whole('Own', {owner: '5'}), whole('Foreign', {owner: '7'}), whole('Free', {owner: '7', non_blocking: true}),
			{title: 'Timed', start: DAY + 'T09:00:00Z', end: DAY + 'T10:00:00Z'}
		];
		const isOwn = (event) => event.owner === '5';
		const top = (wholeDay?) => dayLanes(events, day, {wholeDay}).onTop.map(l => l.event.title).sort();
		const timedLane = (wholeDay?) => dayLanes(events, day, {wholeDay}).lanes
			.flat().find(l => l.event.title == 'Timed').lane;

		it('default and "non-blocking": only the non-blocking one', () =>
		{
			assert.deepEqual(top(), ['Free']);
			assert.deepEqual(top({onTop: 'non-blocking'}), ['Free']);
			assert.equal(timedLane(), 2, 'two blocking whole-day events take lanes 0 and 1');
		});

		it('"all": every whole-day event, the timed event gets the full width', () =>
		{
			assert.deepEqual(top({onTop: 'all'}), ['Foreign', 'Free', 'Own']);
			assert.equal(timedLane({onTop: 'all'}), 0);
		});

		it('"none": every whole-day event stays in the grid, also one not blocking its time', () =>
		{
			assert.deepEqual(top({onTop: 'none', isOwn}), []);
		});

		it('"all-but-own": own blocking events stay in the grid', () =>
		{
			assert.deepEqual(top({onTop: 'all-but-own', isOwn}), ['Foreign', 'Free']);
			assert.equal(timedLane({onTop: 'all-but-own', isOwn}), 1);
			assert.deepEqual(top({onTop: 'all-but-own'}), ['Foreign', 'Free', 'Own'], 'without isOwn nothing is own');
		});
	});
});
