import {assert} from "@open-wc/testing";
import {
	dayEventBox, dayList, dayScaleMetrics, dayScaleRows, dayTimeFromPosition, dayTimeToPosition, endOfWeek, fromYmd,
	isWeekend, plannerDayCells, plannerDayCount, plannerDayOfMonthCells, plannerHourCells, plannerMonthCells,
	plannerScales, plannerTimeFromPosition, plannerTimeToPosition, plannerWeekCells, snapToSlot, startOfWeek,
	timegridMode, viewGranularity, viewRange, weekNumber, ymd
} from "../../layout/timeScale";

/**
 * Contract: the time scale functions place times on the day scale and the planner scale, list the
 * days of a range, build the header cells of the planner (months, weeks, days, hours, days of the
 * month) and find week boundaries.
 *
 * Why it matters: these numbers decide where every event and every header cell of the day, week,
 * month and planner views is drawn and which time a click or drag lands on, so any difference is
 * a visible change.
 *
 * Setup: plain Dates in user time (09:00 for the user is 09:00Z).  Ranges are in December 2026
 * unless a case says otherwise; the tables list the expected cells as [date, left, width] in
 * percent of the scale.
 *
 * Pass criteria: expected values are matched (header cell positions to 1e-9, they are built by
 * adding widths up one by one); no Date argument changes.
 *
 * Environment: no network.  The functions only read UTC fields, so the result is the same in
 * every browser timezone.
 */

const D = (iso : string) => new Date(iso);
const iso = (date : Date | false) => date ? date.toISOString() : date;
const day = (ymdDate : string) => D(ymdDate + 'T00:00:00Z');

/**
 * Planner ranges and the scales they get when grouped by user or category: first day, last day,
 * number of days, header rows, grid rows.  The lengths either side of 6, 7, 60 and 120 days are
 * where the scales shown change.
 */
const SCALES : [string, string, number, string[], string[]][] = [
	// 1 day
	['2026-12-16', '2026-12-16', 1, ['weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	// 2 days
	['2026-12-16', '2026-12-17', 2, ['weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	// 3 days
	['2026-12-15', '2026-12-17', 3, ['weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	// 4 days, Friday to Monday
	['2026-12-18', '2026-12-21', 4, ['weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	// 5 days
	['2026-12-14', '2026-12-18', 5, ['weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	// 6 days
	['2026-12-14', '2026-12-19', 6, ['months', 'weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	// 1 week
	['2026-12-14', '2026-12-20', 7, ['months', 'weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	// 1 week, starting on the 31st
	['2026-08-31', '2026-09-06', 7, ['months', 'weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	// 8 days
	['2026-12-14', '2026-12-21', 8, ['months', 'weeks', 'days'], ['weeks', 'days']],
	// 2 weeks
	['2026-12-14', '2026-12-27', 14, ['months', 'weeks', 'days'], ['weeks', 'days']],
	// 2 weeks, starting mid-week
	['2026-12-10', '2026-12-23', 14, ['months', 'weeks', 'days'], ['weeks', 'days']],
	// 3 weeks over the year end
	['2026-12-21', '2027-01-10', 21, ['months', 'weeks', 'days'], ['weeks', 'days']],
	// February
	['2026-02-01', '2026-02-28', 28, ['months', 'weeks', 'days'], ['weeks', 'days']],
	// 1 month
	['2026-12-01', '2026-12-31', 31, ['months', 'weeks', 'days'], ['weeks', 'days']],
	// 6 weeks
	['2026-11-30', '2027-01-10', 42, ['months', 'weeks', 'days'], ['weeks', 'days']],
	// 59 days
	['2026-11-01', '2026-12-29', 59, ['months', 'weeks', 'days'], ['weeks', 'days']],
	// 60 days
	['2026-11-01', '2026-12-30', 60, ['months', 'weeks'], ['weeks']],
	// 3 months
	['2026-10-01', '2026-12-31', 92, ['months', 'weeks'], ['weeks']],
	// 119 days
	['2026-09-01', '2026-12-28', 119, ['months', 'weeks'], ['weeks']],
	// 120 days
	['2026-09-01', '2026-12-29', 120, ['months'], []],
	// 1 year
	['2026-01-01', '2026-12-31', 365, ['months'], []]
];

/** Whole days of a planner range, from its first day 00:00:00 to its last day 23:59:59 */
const planner = (first : string, last : string) => ({start: day(first), end: D(last + 'T23:59:59Z')});
const days = (first : string, last : string) => plannerDayCount(planner(first, last).start, planner(first, last).end);

/** A day list case: first, last, weekend shown, expected days */
const DAY_LISTS : [string, string, boolean, string[]][] = [
	['2026-12-14T00:00:00.000Z', '2026-12-14T00:00:00.000Z', true, ['20261214']],
	['2026-12-14T00:00:00.000Z', '2026-12-14T23:59:59.000Z', true, ['20261214']],
	// A single Saturday: kept when start equals end, dropped when the end is later that day
	['2026-12-19T00:00:00.000Z', '2026-12-19T00:00:00.000Z', false, ['20261219']],
	['2026-12-19T00:00:00.000Z', '2026-12-19T23:59:59.000Z', false, []],
	['2026-12-14T00:00:00.000Z', '2026-12-20T00:00:00.000Z', true,
		['20261214', '20261215', '20261216', '20261217', '20261218', '20261219', '20261220']],
	['2026-12-14T00:00:00.000Z', '2026-12-20T23:59:59.000Z', true,
		['20261214', '20261215', '20261216', '20261217', '20261218', '20261219', '20261220']],
	['2026-12-14T00:00:00.000Z', '2026-12-20T23:59:59.000Z', false,
		['20261214', '20261215', '20261216', '20261217', '20261218']],
	['2026-12-14T00:00:00.000Z', '2026-12-17T23:59:59.000Z', true, ['20261214', '20261215', '20261216', '20261217']],
	['2026-12-18T00:00:00.000Z', '2026-12-21T23:59:59.000Z', false, ['20261218', '20261221']],
	// Over the year end
	['2026-12-28T00:00:00.000Z', '2027-01-03T23:59:59.000Z', true,
		['20261228', '20261229', '20261230', '20261231', '20270101', '20270102', '20270103']],
	// Over a month end
	['2026-02-23T00:00:00.000Z', '2026-03-01T23:59:59.000Z', true,
		['20260223', '20260224', '20260225', '20260226', '20260227', '20260228', '20260301']],
	// Over the daylight saving change in Europe
	['2026-03-23T00:00:00.000Z', '2026-03-29T23:59:59.000Z', true,
		['20260323', '20260324', '20260325', '20260326', '20260327', '20260328', '20260329']],
	// More than the 14 day limit: only the first 14 days
	['2026-12-14T00:00:00.000Z', '2027-01-10T23:59:59.000Z', true,
		['20261214', '20261215', '20261216', '20261217', '20261218', '20261219', '20261220', '20261221', '20261222',
			'20261223', '20261224', '20261225', '20261226', '20261227', '20261228']],
	// End before start: the start day only
	['2026-12-20T00:00:00.000Z', '2026-12-14T23:59:59.000Z', true, ['20261220']]
];

/** A planner header cell: first day, left, width, and what the cell shows (days, or its title) */
type Cell = [string, number, number, number | string];

/** Month cells of a range: first day, last day, cells with the number of days each covers */
const MONTH_CELLS : { name : string, first : string, last : string, cells : Cell[] }[] = [
	{name: 'a week inside one month', first: '2026-12-14', last: '2026-12-20', cells: [['2026-12-01', 0, 100, 7]]},
	{
		name: 'a week starting on the 31st: the first month has one day',
		first: '2026-08-31', last: '2026-09-06',
		cells: [['2026-08-01', 0, 14.285714285714286, 1], ['2026-09-01', 14.285714285714286, 85.71428571428572, 6]]
	},
	{
		name: 'three weeks over the year end',
		first: '2026-12-21', last: '2027-01-10',
		cells: [['2026-12-01', 0, 52.38095238095238, 11], ['2027-01-01', 52.38095238095238, 47.61904761904762, 10]]
	},
	{name: 'February', first: '2026-02-01', last: '2026-02-28', cells: [['2026-02-01', 0, 100, 28]]},
	{
		name: 'three months',
		first: '2026-10-01', last: '2026-12-31',
		cells: [
			['2026-10-01', 0, 33.69565217391304, 31],
			['2026-11-01', 33.69565217391304, 32.608695652173914, 30],
			['2026-12-01', 66.30434782608695, 33.69565217391304, 31]
		]
	},
	{
		name: 'sixty days',
		first: '2026-11-01', last: '2026-12-30',
		cells: [['2026-11-01', 0, 50, 30], ['2026-12-01', 50, 50, 30]]
	}
];

/** Week cells of a range for each first day of the week: [date, left, width, week number] */
const WEEK_CELLS : { name : string, first : string, last : string, weekStart : string, cells : Cell[] }[] = [
	{name: 'one day', first: '2026-12-16', last: '2026-12-16', weekStart: 'Monday', cells: [['2026-12-14', 0, 100, 51]]},
	{name: 'one week', first: '2026-12-14', last: '2026-12-20', weekStart: 'Monday', cells: [['2026-12-14', 0, 100, 51]]},
	{
		name: 'two weeks starting mid-week',
		first: '2026-12-10', last: '2026-12-23', weekStart: 'Monday',
		cells: [
			['2026-12-07', 0, 28.571428571428573, 50], ['2026-12-14', 28.571428571428573, 50, 51],
			['2026-12-21', 78.57142857142857, 21.42857142857143, 52]
		]
	},
	{
		name: 'three weeks over the year end',
		first: '2026-12-21', last: '2027-01-10', weekStart: 'Monday',
		cells: [
			['2026-12-21', 0, 33.333333333333336, 52], ['2026-12-28', 33.333333333333336, 33.333333333333336, 53],
			['2027-01-04', 66.66666666666667, 33.333333333333336, 1]
		]
	},
	{
		name: 'a month',
		first: '2026-12-01', last: '2026-12-31', weekStart: 'Monday',
		cells: [
			['2026-11-30', 0, 19.354838709677416, 49], ['2026-12-07', 19.354838709677416, 22.58064516129032, 50],
			['2026-12-14', 41.93548387096774, 22.58064516129032, 51], ['2026-12-21', 64.51612903225805, 22.58064516129032, 52],
			['2026-12-28', 87.09677419354837, 12.903225806451612, 53]
		]
	},
	{
		name: 'February: a week with a single day in the range, here the Sunday, has no cell but keeps its space',
		first: '2026-02-01', last: '2026-02-28', weekStart: 'Monday',
		cells: [
			['2026-02-02', 3.5714285714285716, 25, 6], ['2026-02-09', 28.571428571428573, 25, 7],
			['2026-02-16', 53.57142857142857, 25, 8], ['2026-02-23', 78.57142857142857, 21.42857142857143, 9]
		]
	},
	{name: 'one week', first: '2026-12-14', last: '2026-12-20', weekStart: 'Sunday', cells: [['2026-12-13', 0, 85.71428571428572, 51]]},
	{
		name: 'two weeks starting mid-week',
		first: '2026-12-10', last: '2026-12-23', weekStart: 'Sunday',
		cells: [
			['2026-12-06', 0, 21.42857142857143, 50], ['2026-12-13', 21.42857142857143, 50, 51],
			['2026-12-20', 71.42857142857143, 28.571428571428573, 52]
		]
	},
	{
		name: 'three weeks over the year end',
		first: '2026-12-21', last: '2027-01-10', weekStart: 'Sunday',
		cells: [
			['2026-12-20', 0, 28.57142857142857, 52], ['2026-12-27', 28.57142857142857, 33.333333333333336, 53],
			['2027-01-03', 61.904761904761905, 33.333333333333336, 1]
		]
	},
	{
		name: 'one week',
		first: '2026-12-14', last: '2026-12-20', weekStart: 'Saturday',
		cells: [['2026-12-12', 0, 71.42857142857143, 51], ['2026-12-19', 71.42857142857143, 28.571428571428573, 52]]
	},
	{
		name: 'two weeks starting mid-week',
		first: '2026-12-10', last: '2026-12-23', weekStart: 'Saturday',
		cells: [
			['2026-12-05', 0, 14.285714285714286, 50], ['2026-12-12', 14.285714285714286, 50, 51],
			['2026-12-19', 64.28571428571429, 35.714285714285715, 52]
		]
	},
	{
		name: 'three weeks over the year end',
		first: '2026-12-21', last: '2027-01-10', weekStart: 'Saturday',
		cells: [
			['2026-12-19', 0, 23.80952380952381, 52], ['2026-12-26', 23.80952380952381, 33.333333333333336, 53],
			['2027-01-02', 57.142857142857146, 33.333333333333336, 1], ['2027-01-09', 90.47619047619048, 9.523809523809524, 2]
		]
	}
];

/** Day cells of a range, with weekends shown and hidden: first day, last day, days shown */
const DAY_CELLS : [string, string, boolean, string[]][] = [
	['2026-12-16', '2026-12-16', true, ['2026-12-16']],
	['2026-12-15', '2026-12-17', true, ['2026-12-15', '2026-12-16', '2026-12-17']],
	['2026-12-18', '2026-12-21', true, ['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21']],
	['2026-12-18', '2026-12-21', false, ['2026-12-18', '2026-12-21']],
	['2026-12-14', '2026-12-20', true,
		['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']],
	['2026-12-14', '2026-12-20', false, ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']],
	['2026-12-10', '2026-12-23', false,
		['2026-12-10', '2026-12-11', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21',
			'2026-12-22', '2026-12-23']]
];

/**
 * Hour cells of a range: first day, last day, weekend shown, number of cells, hours between cells,
 * the width of a cell in percent, the day and hour of the last cell.  Cell n is at n x width.
 */
const HOUR_CELLS : [string, string, boolean, number, number, number, string][] = [
	['2026-12-16', '2026-12-16', true, 24, 1, 4.166666666666667, '2026-12-16T23:00:00.000Z'],
	['2026-12-16', '2026-12-17', true, 24, 2, 4.166666666666667, '2026-12-17T22:00:00.000Z'],
	['2026-12-15', '2026-12-17', true, 24, 3, 4.166666666666666, '2026-12-17T21:00:00.000Z'],
	['2026-12-18', '2026-12-21', true, 24, 4, 4.166666666666667, '2026-12-21T20:00:00.000Z'],
	['2026-12-14', '2026-12-18', true, 30, 4, 3.3333333333333335, '2026-12-18T20:00:00.000Z'],
	['2026-12-14', '2026-12-19', true, 24, 6, 4.166666666666666, '2026-12-19T18:00:00.000Z'],
	['2026-12-14', '2026-12-20', true, 28, 6, 3.571428571428571, '2026-12-20T18:00:00.000Z'],
	// Weekend hidden: the cells stop where the first weekend day would begin
	['2026-12-18', '2026-12-21', false, 6, 4, 4.166666666666667, '2026-12-18T20:00:00.000Z'],
	['2026-12-14', '2026-12-20', false, 20, 6, 3.571428571428571, '2026-12-18T18:00:00.000Z']
];

describe('calendar time scale', () =>
{
	describe('day scale positions', () =>
	{
		it('places a minute of the day as a percentage of the day, to one decimal', () =>
		{
			const expected : { [minute : number] : number } = {
				0: 0.0,
				1: 0.1,
				15: 1.0,
				30: 2.1,
				59: 4.1,
				60: 4.2,
				90: 6.3,
				360: 25.0,
				540: 37.5,
				719: 49.9,
				720: 50.0,
				721: 50.1,
				1020: 70.8,
				1380: 95.8,
				1439: 99.9,
				1440: 100.0
			};
			for(const [minute, position] of Object.entries(expected))
			{
				assert.strictEqual(dayTimeToPosition(Number(minute)), position, `minute ${minute}`);
			}
		});
	});

	describe('planner row positions', () =>
	{
		const TIMES : { [time : string] : number } = {
			'2026-11-30T12:00:00Z': 0,
			'2026-12-01T00:00:00Z': 0,
			'2026-12-01T12:00:00Z': 1.6129,
			'2026-12-04T18:00:00Z': 12.0968,
			'2026-12-05T12:00:00Z': 14.5161,
			'2026-12-06T23:00:00Z': 19.2204,
			'2026-12-07T00:00:00Z': 19.3548,
			'2026-12-15T09:30:00Z': 46.4382,
			'2026-12-16T00:00:00Z': 48.3871,
			'2026-12-26T06:00:00Z': 81.4516,
			'2026-12-31T23:59:59Z': 100,
			'2027-01-01T00:00:00Z': 100
		};
		const NO_WEEKEND_TIMES : { [time : string] : number } = {
			'2026-11-30T12:00:00Z': 0,
			'2026-12-01T00:00:00Z': 0,
			'2026-12-01T12:00:00Z': 2.1739,
			'2026-12-04T18:00:00Z': 16.3044,
			'2026-12-05T12:00:00Z': 17.3913,
			'2026-12-06T23:00:00Z': 17.3913,
			'2026-12-07T00:00:00Z': 17.3913,
			'2026-12-15T09:30:00Z': 45.1993,
			'2026-12-16T00:00:00Z': 47.8261,
			'2026-12-26T06:00:00Z': 82.6087,
			'2026-12-31T23:59:59Z': 100,
			'2027-01-01T00:00:00Z': 100
		};
		const SHORT_MONTH_TIMES : { [time : string] : number } = {
			'2026-02-01T00:00:00Z': 0,
			'2026-02-14T12:00:00Z': 43.5484,
			'2026-02-28T00:00:00Z': 87.0968,
			'2026-02-28T23:00:00Z': 90.1882
		};
		const december = {start: D('2026-12-01T00:00:00Z'), end: D('2026-12-31T23:59:59Z')};
		const february = {start: D('2026-02-01T00:00:00Z'), end: D('2026-02-28T23:59:59Z')};

		/** Percent to 4 decimals */
		const position = (time : string, range : { start : Date, end : Date }, settings : any) =>
			Math.round(plannerTimeToPosition(D(time), range.start, range.end, settings) * 10000) / 10000;

		it('places times in the month as a percentage of its width; outside it they sit at the edges', () =>
		{
			for(const [time, expected] of Object.entries(TIMES))
			{
				assert.strictEqual(position(time, december, {groupBy: 'user', showWeekend: true}), expected, time);
			}
		});

		it('leaves the weekend out of the width when it is hidden', () =>
		{
			for(const [time, expected] of Object.entries(NO_WEEKEND_TIMES))
			{
				assert.strictEqual(position(time, december, {groupBy: 'user', showWeekend: false}), expected, time);
			}
		});

		it('places times of a month of 31 days the same when grouped by month', () =>
		{
			for(const [time, expected] of Object.entries(TIMES))
			{
				assert.strictEqual(position(time, december, {groupBy: 'month', showWeekend: true}), expected, time);
			}
		});

		it('scales every month row as if it had 31 days when grouped by month', () =>
		{
			for(const [time, expected] of Object.entries(SHORT_MONTH_TIMES))
			{
				assert.strictEqual(position(time, february, {groupBy: 'month', showWeekend: true}), expected, time);
			}
		});
	});

	describe('planner scales', () =>
	{
		it('chooses the scales for the length of the range, grouped by user or category', () =>
		{
			for(const group of ['user', 'category'])
			{
				for(const [first, last, count, headers, grid] of SCALES)
				{
					const name = `${group}: ${first} to ${last}`;
					const scales = plannerScales(group, days(first, last));
					assert.strictEqual(days(first, last), count, name);
					assert.deepEqual(scales.headers, headers, name);
					assert.deepEqual(scales.grid, grid, name);
				}
			}
		});

		it('shows only the day of month scale, without grid, when grouped by month', () =>
		{
			for(const [first, last] of SCALES)
			{
				const scales = plannerScales('month', days(first, last));
				assert.deepEqual(scales.headers, ['day_of_month'], `${first} to ${last}`);
				assert.deepEqual(scales.grid, [], `${first} to ${last}`);
			}
		});

		it('builds month cells, with the number of days each covers', () =>
		{
			for(const {name, first, last, cells} of MONTH_CELLS)
			{
				const actual = plannerMonthCells(day(first), days(first, last));
				assert.deepEqual(actual.map(c => c.date.toISOString()), cells.map(c => c[0] + 'T00:00:00.000Z'), name);
				actual.forEach((cell, i) =>
				{
					assert.closeTo(cell.left, cells[i][1] as number, 1e-9, `${name} left ${i}`);
					assert.closeTo(cell.width, cells[i][2] as number, 1e-9, `${name} width ${i}`);
					assert.strictEqual(cell.days, cells[i][3], `${name} days ${i}`);
				});
			}
		});

		it('builds week cells with week numbers, for weeks starting Monday, Sunday and Saturday', () =>
		{
			for(const {name, first, last, weekStart, cells} of WEEK_CELLS)
			{
				const label = `${weekStart}: ${name}`;
				const actual = plannerWeekCells(day(first), days(first, last), weekStart);
				assert.deepEqual(actual.map(c => c.date.toISOString()), cells.map(c => c[0] + 'T00:00:00.000Z'), label);
				actual.forEach((cell, i) =>
				{
					assert.closeTo(cell.left, cells[i][1] as number, 1e-9, `${label} left ${i}`);
					assert.closeTo(cell.width, cells[i][2] as number, 1e-9, `${label} width ${i}`);
					assert.strictEqual(cell.week, cells[i][3], `${label} week ${i}`);
				});
			}
		});

		it('lists the days of the range, leaving out weekend days when they are hidden', () =>
		{
			for(const [first, last, showWeekend, expected] of DAY_CELLS)
			{
				assert.deepEqual(plannerDayCells(day(first), days(first, last), showWeekend).map(d => String(iso(d)).substring(0, 10)), expected,
					`${first} to ${last}${showWeekend ? '' : ', no weekend'}`);
			}
		});

		it('builds hour cells that share the width equally', () =>
		{
			for(const [first, last, showWeekend, count, step, width, lastCell] of HOUR_CELLS)
			{
				const name = `${first} to ${last}${showWeekend ? '' : ', no weekend'}`;
				const cells = plannerHourCells(day(first), days(first, last), showWeekend);
				assert.lengthOf(cells, count, name);
				assert.strictEqual(iso(cells[0].date), first + 'T00:00:00.000Z', name);
				assert.strictEqual(iso(cells[cells.length - 1].date), lastCell, name);
				cells.forEach((cell, i) =>
				{
					assert.strictEqual(cell.date.getTime(), cells[0].date.getTime() + i * step * 3600000, `${name} cell ${i}`);
					assert.closeTo(cell.left, i * width, 1e-9, `${name} left ${i}`);
					assert.closeTo(cell.width, width, 1e-9, `${name} width ${i}`);
				});
			}
		});

		it('builds the 31 cells of the day of month scale, 3.23% wide each', () =>
		{
			const cells = plannerDayOfMonthCells();
			assert.lengthOf(cells, 31);
			assert.deepEqual(cells.map(c => c.day), Array.from({length: 31}, (_, i) => i + 1));
			assert.isTrue(cells.every(c => c.width === 3.23));
			assert.strictEqual(cells[0].left, 0);
			assert.closeTo(cells[11].left, 35.53, 1e-9);
			assert.closeTo(cells[30].left, 96.9, 1e-9);
		});
	});

	describe('day lists', () =>
	{
		it('lists the days of a range', () =>
		{
			for(const [start, end, weekend, expected] of DAY_LISTS)
			{
				const name = `${start.substring(0, 10)} to ${end.substring(0, 16)}${weekend ? '' : ', no weekend'}`;
				assert.deepEqual(dayList(D(start), D(end), weekend).map(ymd), expected, name);
			}
		});
	});

	describe('day scale', () =>
	{
		const settings = {dayStart: 9, dayEnd: 17, granularity: 30};

		it('gives an event top and height from its minutes; the height keeps the rounding noise', () =>
		{
			assert.deepEqual(dayEventBox(540, 600), {top: 37.5, height: 41.7 - 37.5});
			assert.strictEqual(dayEventBox(540, 600).height, 4.200000000000003);
			assert.deepEqual(dayEventBox(0, 1439), {top: 0, height: 99.9});
			assert.deepEqual(dayEventBox(600, 600), {top: 41.7, height: 0});
		});

		it('builds the rows of the whole day with working hours and labels', () =>
		{
			const rows = dayScaleRows(settings);
			assert.lengthOf(rows, 48);
			assert.deepEqual(rows[19], {minute: 570, hour: 9, minuteOfHour: 30, workingHours: true, label: false, height: 100 / 48});
			assert.deepEqual(rows.filter(r => r.workingHours).map(r => r.minute), Array.from({length: 16}, (_, i) => 540 + i * 30));
			assert.deepEqual(rows.filter(r => r.label).map(r => r.hour), Array.from({length: 24}, (_, i) => i));

			const quarter = dayScaleRows({...settings, granularity: 15});
			assert.deepEqual(quarter.filter(r => r.hour === 9 && r.label).map(r => r.minuteOfHour), [0, 30]);
			const odd = dayScaleRows({...settings, granularity: 45});
			assert.lengthOf(odd, 32);
			assert.deepEqual(odd.filter(r => r.label).slice(0, 4).map(r => r.minute), [0, 45, 90, 135]);
			const twenty = dayScaleRows({...settings, granularity: 20});
			assert.deepEqual(twenty.filter(r => r.hour === 9).map(r => r.label), [true, false, false]);
			assert.deepEqual(dayScaleRows({...settings, granularity: 0}), []);
		});

		it('sizes the scale so working hours plus one hour fill the visible height', () =>
		{
			assert.deepEqual(dayScaleMetrics(settings, 540),
				{rowsToDisplay: 18, rowCount: 48, rowHeight: 30, fullHeight: 1440, scale: 48 / 18, scrollTop: 540});
			// 8 to 18 in 45 minute rows: 660 / 45 = 14.7, rounded up
			const odd = dayScaleMetrics({dayStart: 8, dayEnd: 18, granularity: 45}, 600);
			assert.strictEqual(odd.rowsToDisplay, 15);
			assert.strictEqual(odd.rowHeight, 40);
			assert.strictEqual(odd.scrollTop, 480 * 40 / 45);
			// Not laid out yet
			assert.strictEqual(dayScaleMetrics(settings, 0).rowHeight, 5);
			assert.isNull(dayScaleMetrics({...settings, granularity: 0}, 540));
		});

		it('snaps a vertical position to the row it is in', () =>
		{
			assert.strictEqual(dayTimeFromPosition(0, 30, 30), 0);
			assert.strictEqual(dayTimeFromPosition(29.9, 30, 30), 0);
			assert.strictEqual(dayTimeFromPosition(30, 30, 30), 30);
			assert.strictEqual(dayTimeFromPosition(545, 30, 30), 540);
			assert.strictEqual(dayTimeFromPosition(-5, 30, 30), 0);
			assert.strictEqual(dayTimeFromPosition(1e6, 30, 30), 1410);
			// In percent of the day
			assert.strictEqual(dayTimeFromPosition(50, 100 / 48, 30), 720);
			assert.strictEqual(dayTimeFromPosition(37.6, 100 / 96, 15), 540);
			assert.strictEqual(snapToSlot(557, 15), 555);
			assert.strictEqual(snapToSlot(557, 0), 557);
		});

		it('decides fit, fixed and list for the rows of a container', () =>
		{
			// 8 hours of 30 minutes at 20 = 320, plus header
			const fit = timegridMode(settings, [40, 60], 900, 20);
			assert.deepEqual(fit, {mode: 'fit', share: 450, needed: [360, 380], heights: [450, 450]});
			const fixed = timegridMode(settings, [40, 160], 900, 20);
			assert.deepEqual(fixed, {mode: 'fixed', share: 450, needed: [360, 480], heights: [450, 480]});
			const list = timegridMode({...settings, granularity: 0}, [40, 600], 900, 20);
			assert.deepEqual(list, {mode: 'list', share: 450, needed: [40, 600], heights: [450, 450]});
		});
	});

	describe('days and weeks', () =>
	{
		it('formats and parses Ymd from UTC fields', () =>
		{
			assert.strictEqual(ymd(D('2027-01-01T23:30:00Z')), '20270101');
			assert.strictEqual(fromYmd('20270314').toISOString(), '2027-03-14T00:00:00.000Z');
			assert.isTrue(isWeekend(D('2027-03-14T12:00:00Z')));
			assert.isFalse(isWeekend(D('2027-03-15T00:00:00Z')));
		});

		it('finds the first and last day of the week, keeping the time of day', () =>
		{
			const wednesday = D('2026-12-16T10:15:00Z');
			assert.strictEqual(iso(startOfWeek(wednesday, 'Monday')), '2026-12-14T10:15:00.000Z');
			assert.strictEqual(iso(startOfWeek(wednesday, 'Sunday')), '2026-12-13T10:15:00.000Z');
			assert.strictEqual(iso(startOfWeek(wednesday, 'Saturday')), '2026-12-12T10:15:00.000Z');
			assert.strictEqual(iso(endOfWeek(wednesday, 'Monday')), '2026-12-20T10:15:00.000Z');
			// The edges: the start day itself, and Sunday for weeks starting Monday
			assert.strictEqual(iso(startOfWeek(D('2026-12-20T00:00:00Z'), 'Monday')), '2026-12-14T00:00:00.000Z');
			assert.strictEqual(iso(startOfWeek(D('2026-12-19T00:00:00Z'), 'Saturday')), '2026-12-19T00:00:00.000Z');
			assert.strictEqual(iso(startOfWeek(D('2026-12-20T00:00:00Z'), 'Saturday')), '2026-12-19T00:00:00.000Z');
			assert.strictEqual(iso(startOfWeek(D('2026-12-20T00:00:00Z'), 'Sunday')), '2026-12-20T00:00:00.000Z');
			// Unknown values count as Sunday
			assert.strictEqual(iso(startOfWeek(wednesday, '')), '2026-12-13T10:15:00.000Z');
		});

		it('numbers weeks the ISO way, moving Sunday (and Saturday) to the next week', () =>
		{
			assert.strictEqual(weekNumber(D('2026-12-31T00:00:00Z'), 'Monday'), 53);
			assert.strictEqual(weekNumber(D('2027-01-01T00:00:00Z'), 'Monday'), 53);
			assert.strictEqual(weekNumber(D('2027-01-03T00:00:00Z'), 'Monday'), 53);
			assert.strictEqual(weekNumber(D('2027-01-04T00:00:00Z'), 'Monday'), 1);
			assert.strictEqual(weekNumber(D('2027-01-03T00:00:00Z'), 'Sunday'), 1);
			assert.strictEqual(weekNumber(D('2027-01-02T00:00:00Z'), 'Sunday'), 53);
			assert.strictEqual(weekNumber(D('2027-01-02T00:00:00Z'), 'Saturday'), 1);
		});

		it('gives the range of each view', () =>
		{
			const date = D('2026-12-16T15:00:00Z');
			const range = (view : string, settings = {}) =>
			{
				const r = viewRange(view, date, settings);
				return [r.start.toISOString(), r.end.toISOString()];
			};
			assert.deepEqual(range('day'), ['2026-12-16T00:00:00.000Z', '2026-12-16T23:59:59.000Z']);
			assert.deepEqual(range('listview'), ['2026-12-16T00:00:00.000Z', '2026-12-16T23:59:59.000Z']);
			assert.deepEqual(range('day4'), ['2026-12-16T00:00:00.000Z', '2026-12-19T23:59:59.000Z']);
			assert.deepEqual(range('week'), ['2026-12-14T00:00:00.000Z', '2026-12-20T23:59:59.000Z']);
			assert.deepEqual(range('week', {weekStart: 'Sunday'}), ['2026-12-13T00:00:00.000Z', '2026-12-19T23:59:59.000Z']);
			// Ends at 23:00, not 23:59:59
			assert.deepEqual(range('weekN'), ['2026-12-14T00:00:00.000Z', '2027-01-03T23:00:00.000Z']);
			assert.deepEqual(range('weekN', {multipleWeeks: 2}), ['2026-12-14T00:00:00.000Z', '2026-12-27T23:00:00.000Z']);
			assert.deepEqual(range('month'), ['2026-11-30T00:00:00.000Z', '2027-01-03T23:59:59.000Z']);
			assert.deepEqual(range('month', {weekStart: 'Saturday'}), ['2026-11-28T00:00:00.000Z', '2027-01-01T23:59:59.000Z']);
			assert.deepEqual(range('planner', {sortBy: 'month'}), ['2026-12-01T00:00:00.000Z', '2027-11-30T23:59:59.000Z']);
			assert.deepEqual(range('planner', {plannerView: 'month'}), range('month'));
			assert.deepEqual(range('planner', {plannerView: 'day'}), range('day'));
			// Days: starts at the week, ends counted from the date
			assert.deepEqual(range('planner', {days: 4}), ['2026-12-14T00:00:00.000Z', '2026-12-19T23:59:59.000Z']);
			assert.deepEqual(range('planner'), ['2026-12-14T00:00:00.000Z', '2026-12-20T23:59:59.000Z']);
			// Leap day plus one year
			assert.deepEqual(viewRange('planner', D('2028-03-10T00:00:00Z'), {sortBy: 'month'}).end.toISOString(), '2029-03-01T23:59:59.000Z');
		});

		it('takes the granularity from interval and the list-mode views', () =>
		{
			assert.strictEqual(viewGranularity('month', undefined, 15), 15);
			assert.strictEqual(viewGranularity('month', '0', '15'), 15);
			assert.strictEqual(viewGranularity('month', 'month,weekN', 15), 0);
			assert.strictEqual(viewGranularity('week', 'month,weekN', 15), 15);
			assert.strictEqual(viewGranularity('weekN', ['weekN'], 0), 0);
			assert.strictEqual(viewGranularity('week', {0: 'month'}, ''), 30);
			assert.strictEqual(viewGranularity('week', undefined, '-5'), -5, 'a negative interval is kept');
			assert.strictEqual(viewGranularity('week', undefined, 'abc'), 30);
			assert.strictEqual(viewGranularity('month', {0: 'month'}, 30), 0);
		});
	});

	describe('daylight saving changes and hidden weekends', () =>
	{
		// 2027-03-14: America/Edmonton springs forward (02:00 -> 03:00); 2027-03-28: Europe/Berlin;
		// 2026-11-01: Edmonton falls back; 2026-10-25: Berlin.  In user time every one has 24 hours.
		const dst_days = ['2027-03-14', '2027-03-28', '2026-11-01', '2026-10-25'];

		it('lists days over a change without gaps or doubles', () =>
		{
			const list = dayList(D('2027-03-08T00:00:00Z'), D('2027-03-21T23:59:59Z'), true).map(ymd);
			assert.deepEqual(list, Array.from({length: 14}, (_, i) => '202703' + String(8 + i).padStart(2, '0')));
			const weekdays = dayList(D('2027-03-08T00:00:00Z'), D('2027-03-21T23:59:59Z'), false).map(ymd);
			assert.deepEqual(weekdays, ['20270308', '20270309', '20270310', '20270311', '20270312',
				'20270315', '20270316', '20270317', '20270318', '20270319']);
			const berlin = dayList(D('2027-03-22T00:00:00Z'), D('2027-03-28T23:59:59Z'), true).map(ymd);
			assert.deepEqual(berlin, ['20270322', '20270323', '20270324', '20270325', '20270326', '20270327', '20270328']);
		});

		it('counts days and finds weeks over a change', () =>
		{
			assert.strictEqual(plannerDayCount(D('2027-03-08T00:00:00Z'), D('2027-03-21T23:59:59Z')), 14);
			assert.strictEqual(plannerDayCount(D('2026-10-19T00:00:00Z'), D('2026-11-08T23:59:59Z')), 21);
			assert.strictEqual(iso(startOfWeek(D('2027-03-14T00:00:00Z'), 'Monday')), '2027-03-08T00:00:00.000Z');
			assert.strictEqual(iso(startOfWeek(D('2027-03-14T00:00:00Z'), 'Sunday')), '2027-03-14T00:00:00.000Z');
			assert.deepEqual(plannerWeekCells(D('2027-03-08T00:00:00Z'), 14, 'Monday').map(c => [ymd(c.date), c.left, c.width, c.week]),
				[['20270308', 0, 50, 10], ['20270315', 50, 50, 11]]);
		});

		it('gives a change day 24 rows and 24 hour cells', () =>
		{
			for(const day of dst_days)
			{
				const hours = plannerHourCells(D(day + 'T00:00:00Z'), 1, true);
				assert.lengthOf(hours, 24, day);
				assert.strictEqual(hours[2].date.toISOString(), day + 'T02:00:00.000Z', day);
				assert.closeTo(hours[23].left, 23 * 100 / 24, 1e-9, day);
			}
			assert.lengthOf(dayScaleRows({dayStart: 9, dayEnd: 17, granularity: 60}), 24);
		});

		it('places times linearly over a change on the planner', () =>
		{
			const start = D('2027-03-08T00:00:00Z'), end = D('2027-03-14T23:59:59Z');
			// The range is 7 days less 1 second: 604 799 000 ms.  Sunday 01:30 is 6 days 1.5 hours
			// (523 800 000 ms) after the start: 100 x 523 800 000 / 604 799 000 = 86.6072860570...;
			// each further hour adds 3 600 000 ms, 0.5952390794... percent
			const expected = {
				'2027-03-14T01:30:00Z': 86.6072860570206,
				'2027-03-14T02:30:00Z': 87.20252513645029,
				'2027-03-14T03:30:00Z': 87.79776421587998
			};
			for(const [time, position] of Object.entries(expected))
			{
				assert.closeTo(plannerTimeToPosition(D(time), start, end, {showWeekend: true}), position, 1e-9, time);
			}
			// Weekend hidden: all of Saturday and Sunday sit at the end of Friday.  Without the two
			// weekend days the range is 604 799 000 - 172 800 000 = 431 999 000 ms, and Saturday
			// 00:00 is 5 days (432 000 000 ms) after the start: 100 x 432 000 000 / 431 999 000 =
			// 100.000231482...
			const friday_end = plannerTimeToPosition(D('2027-03-13T00:00:00Z'), start, end, {showWeekend: false});
			assert.strictEqual(plannerTimeToPosition(D('2027-03-14T02:30:00Z'), start, end, {showWeekend: false}), friday_end);
			assert.closeTo(friday_end, 100.00023148201731, 1e-9);
		});

		it('hides weekend hour cells: the scale stops at the first weekend cell, compactWeekend closes the gap', () =>
		{
			const friday = D('2026-12-18T00:00:00Z');
			const stopping = plannerHourCells(friday, 4, false);
			assert.deepEqual(stopping.map(c => c.date.toISOString().substring(5, 13)),
				['12-18T00', '12-18T04', '12-18T08', '12-18T12', '12-18T16', '12-18T20']);
			assert.closeTo(stopping[5].left, 5 * 100 / 24, 1e-9);

			const compact = plannerHourCells(friday, 4, false, true);
			assert.lengthOf(compact, 12);
			assert.strictEqual(compact[6].date.toISOString(), '2026-12-21T00:00:00.000Z');
			assert.strictEqual(compact[0].width, 100 / 48 * 4);
			assert.closeTo(compact[6].left, 50, 1e-9);
			assert.closeTo(compact[6].left, plannerTimeToPosition(D('2026-12-21T00:00:00Z'), friday, D('2026-12-21T23:59:59Z'), {showWeekend: false}), 0.01);
			// A range that starts on a weekend day has no hour cells at all without compactWeekend
			assert.lengthOf(plannerHourCells(D('2026-12-19T00:00:00Z'), 1, false), 0);
		});

		it('finds the time at a planner position', () =>
		{
			const start = D('2026-12-14T00:00:00Z'), end = D('2026-12-20T23:59:59Z');
			assert.strictEqual(iso(plannerTimeFromPosition(0.5, start, end, 30, {showWeekend: true})), '2026-12-17T12:00:00.000Z');
			assert.strictEqual(iso(plannerTimeFromPosition(0, start, end, 30, {showWeekend: true})), '2026-12-14T00:00:00.000Z');
			assert.strictEqual(plannerTimeFromPosition(-0.1, start, end, 30, {showWeekend: true}), false);
			// Past the right edge counts as the edge, which rounds up to the next midnight
			assert.strictEqual(iso(plannerTimeFromPosition(1.5, start, end, 30, {showWeekend: true})), '2026-12-21T00:00:00.000Z');
			// Weekend hidden, day scale shown: 5 visible days share the width
			assert.strictEqual(iso(plannerTimeFromPosition(0.5, start, end, 30, {showWeekend: false})), '2026-12-16T12:00:00.000Z');
			assert.strictEqual(iso(plannerTimeFromPosition(0.99, start, end, 30, {showWeekend: false})), '2026-12-18T23:00:00.000Z');
			assert.strictEqual(iso(plannerTimeFromPosition(0.21, start, end, 60, {showWeekend: false})), '2026-12-15T01:00:00.000Z');
			// Weekend hidden but 3 days or fewer: no day scale, so linear over the whole range
			const fri = D('2026-12-18T00:00:00Z'), sun = D('2026-12-20T23:59:59Z');
			assert.strictEqual(iso(plannerTimeFromPosition(0.5, fri, sun, 30, {showWeekend: false})), '2026-12-19T12:00:00.000Z');
			// Grouped by month: 31 days from the row's start
			assert.strictEqual(iso(plannerTimeFromPosition(0.5, D('2026-02-01T00:00:00Z'), D('2026-02-28T23:59:59Z'), 30, {groupBy: 'month'})),
				'2026-02-16T12:00:00.000Z');
		});

		it('changes none of its Date arguments', () =>
		{
			const start = D('2026-12-14T00:00:00Z'), end = D('2026-12-20T23:59:59Z'), time = D('2026-12-19T10:00:00Z');
			const before = [start, end, time].map(d => d.getTime());
			dayList(start, end, false);
			startOfWeek(time, 'Saturday');
			endOfWeek(time, 'Monday');
			weekNumber(time, 'Sunday');
			viewRange('month', time);
			plannerTimeToPosition(time, start, end, {showWeekend: false});
			plannerTimeFromPosition(0.3, start, end, 15, {showWeekend: false});
			plannerMonthCells(start, 7);
			plannerWeekCells(start, 7, 'Sunday');
			plannerDayCells(start, 7, false);
			plannerHourCells(start, 7, false, true);
			assert.deepEqual([start, end, time].map(d => d.getTime()), before);
			const list = dayList(start, end, true);
			assert.notStrictEqual(list[0], start);
		});
	});
});
