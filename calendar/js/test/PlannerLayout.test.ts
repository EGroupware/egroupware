import {assert} from "@open-wc/testing";
import {
	groupPlannerEvents,
	monthGrouper,
	plannerGrouper,
	PlannerGroupContext,
	PlannerGrouping,
	PlannerRow,
	userGrouper,
	categoryGrouper,
	categoryFilterIds
} from "../layout/plannerGroups";
import {PlannerHeaderScale, plannerHeaderScales, plannerMinuteAt, plannerPosition} from "../layout/plannerHeaders";
import {
	ACCOUNTS,
	CATEGORIES,
	CATEGORY_FILTERS,
	CURRENT_USER,
	EVENTS,
	FILTERS,
	GROUPING_CATEGORY_FILTERS,
	GROUPING_OWNERS,
	HOLIDAYS,
	MONTH_GROUPING_RANGES,
	NOW,
	ODD_EVENTS,
	OWNER_OPTIONS,
	OWNER_SETS,
	RANGES
} from "./fixtures/planner";
import type {EventRecord} from "../eventInfo";

/**
 * Contract: the planner's header scales (plannerHeaderScales()), its rows per way of grouping and
 * the rows events land in (plannerGroups.ts), and the place of a time along a row
 * (plannerPosition() / plannerMinuteAt()) give the labels, dates, places, marks and rows written
 * out in the tables below, for the data of fixtures/planner.ts.
 *
 * Why it matters: the planner is read by its header and row titles; a label, a date a header
 * click leads to, a missing today / holiday mark, a row too many or an event in the wrong row is
 * what users notice first.
 *
 * Rules the tables show:
 * - Grouped by month, every month row, the first one included, gets its events; twelve months in
 *   a row, also when the range starts on the 29th - 31st.
 * - Status filter "owner": an owner matches its row whether it is a string or a number; an owner
 *   without row makes no row.
 * - A group the owner options do not know shows nobody, an event without category field is in
 *   the "none" row, and neither throws.
 * - Owner "0" is the current user's row.  Numeric owner ids are strings.
 * - Choosing a sub-category shows it and its children; an event of a sub-category is in its own
 *   row first, else in the nearest category shown above it.
 * - With the weekend hidden, every hour of the days shown is on the hour scale.
 * - A user row's data-owner is always the owner, with or without owner options.
 *
 * Setup: plain data.  "Now" is NOW, holidays are HOLIDAYS, translation returns the phrase.
 *
 * Environment: no network.
 */
const ROW_RANGE = {start: "2026-12-01T00:00:00Z", end: "2026-12-31T23:59:59Z"};
/** A 28 day month, for the "by month" planner, where every row is scaled as if it had 31 days */
const ROW_RANGE_SHORT_MONTH = {start: "2026-02-01T00:00:00Z", end: "2026-02-28T23:59:59Z"};
const ROW_TIMES_SHORT_MONTH = ["2026-02-01T00:00:00Z", "2026-02-14T12:00:00Z", "2026-02-28T00:00:00Z", "2026-02-28T23:00:00Z"];
const ROW_TIMES = [
	"2026-11-30T12:00:00Z", "2026-12-01T00:00:00Z", "2026-12-01T12:00:00Z", "2026-12-04T18:00:00Z",
	"2026-12-05T12:00:00Z", "2026-12-06T23:00:00Z", "2026-12-07T00:00:00Z", "2026-12-15T09:30:00Z",
	"2026-12-16T00:00:00Z", "2026-12-26T06:00:00Z", "2026-12-31T23:59:59Z", "2027-01-01T00:00:00Z"
];

/** A percentage rounded to 6 decimals, so that tables written with fewer digits compare */
const r6 = (value : number) => Math.round(value * 1e6) / 1e6;
const D = (iso : string) => new Date(iso);
/** The egw object the header and the groupings translate with: phrases as they are */
const egw_stub = {lang: (text : string) => text};
const TODAY = new Date(NOW.substring(0, 10) + "T00:00:00Z");
const holidays = (day : string) => HOLIDAYS[parseInt(day.substring(0, 4))]?.[day] ?? [];

/** The scales of a range */
function scales(name : string, grouping : PlannerGrouping = "user", options : any = {}) : PlannerHeaderScale[]
{
	return plannerHeaderScales({
		start: D(RANGES[name].start),
		end: D(RANGES[name].end),
		grouping,
		showWeekend: options.showWeekend ?? true,
		weekStart: options.weekStart ?? "Monday",
		twelveHour: !!options.twelveHour,
		today: TODAY,
		holidays
	}, egw_stub);
}

/** The cells of one scale with their left and width in percent */
function placed(scale : PlannerHeaderScale)
{
	let units = 0;
	return scale.cells.map(cell =>
	{
		const left = units / scale.units * 100;
		units += cell.span;
		return {...cell, left, width: cell.span / scale.units * 100};
	});
}

const scaleOf = (list : PlannerHeaderScale[], kind : string) => list.find(s => s.kind === kind);

/** Name of an owner, as the planner finds it: the owner options, the accounts, else "?" */
function ownerName(id : string, options : any[] | null = OWNER_OPTIONS) : string
{
	return (options ?? []).find(o => o.value === id)?.label ?? ACCOUNTS.find(a => String(a.value) === id)?.label ?? "?";
}

function context(extra : Partial<PlannerGroupContext> = {}, range = "1 week") : PlannerGroupContext
{
	return {
		start: D(RANGES[range].start),
		end: D(RANGES[range].end),
		owner: OWNER_SETS[GROUPING_OWNERS].map(String),
		currentUser: String(CURRENT_USER),
		ownerOptions: <any>OWNER_OPTIONS,
		ownerName,
		statusFilter: "",
		categories: <any>CATEGORIES,
		categoryFilter: [],
		...extra
	};
}

/** Events with ids and the further fields of a record, as the cache has them */
const records = (list = EVENTS) : EventRecord[] => list.map((e, i) => ({
	app: "calendar", app_id: String(i + 1), description: " ", location: " ", date: e.start.substring(0, 10).replace(/-/g, ""),
	participant_types: {}, category: "", class: "", whole_day: false, non_blocking: false, public: true, is_private: false,
	priority: 2, recur_type: 0,
	...e, id: String(i + 1), row_id: String(i + 1)
}));

/** Titles of the events per row id, rows without events left out */
function grouped(grouping : PlannerGrouping, ctx : PlannerGroupContext, list = records()) : { [row : string] : string[] }
{
	const grouper = plannerGrouper(grouping);
	const rows = grouper.rows(ctx, egw_stub).rows;
	const result = {};
	for(const [id, events] of groupPlannerEvents(grouper, list, rows, ctx))
	{
		if(events.length)
		{
			result[id] = events.map(e => e.title);
		}
	}
	return result;
}


/** Scales of a range, by the number of days: the kinds of header lines, and those with grid lines */
const KINDS : [string, string[], string[]][] = [
	['1 day', ['weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	['2 days', ['weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	['3 days', ['weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	['4 days, Friday to Monday', ['weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	['5 days', ['weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	['6 days', ['months', 'weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	['1 week', ['months', 'weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	['1 week, starting on the 31st', ['months', 'weeks', 'days', 'hours'], ['weeks', 'days', 'hours']],
	['8 days', ['months', 'weeks', 'days'], ['weeks', 'days']],
	['2 weeks', ['months', 'weeks', 'days'], ['weeks', 'days']],
	['2 weeks, starting mid-week', ['months', 'weeks', 'days'], ['weeks', 'days']],
	['3 weeks over the year end', ['months', 'weeks', 'days'], ['weeks', 'days']],
	['February', ['months', 'weeks', 'days'], ['weeks', 'days']],
	['1 month', ['months', 'weeks', 'days'], ['weeks', 'days']],
	['6 weeks', ['months', 'weeks', 'days'], ['weeks', 'days']],
	['59 days', ['months', 'weeks', 'days'], ['weeks', 'days']],
	['60 days', ['months', 'weeks'], ['weeks']],
	['3 months', ['months', 'weeks'], ['weeks']],
	['119 days', ['months', 'weeks'], ['weeks']],
	['120 days', ['months'], []],
	['1 year', ['months'], []]
];

/** Month cells: label (with the year when the month has more than 10 days and the range spans years), date, left and width in percent */
const MONTHS : { name : string, cells : [string, string, number, number][] }[] = [
	{name: '1 week', cells: [['December', '2026-12-01T00:00:00.000Z', 0, 100]]},
	{name: '1 week, starting on the 31st', cells: [['', '2026-08-01T00:00:00.000Z', 0, 14.285714285714285], ['September', '2026-09-01T00:00:00.000Z', 14.285714285714285, 85.71428571428571]]},
	{name: '3 weeks over the year end', cells: [
			['December 2026', '2026-12-01T00:00:00.000Z', 0, 52.38095238095239],
			['January', '2027-01-01T00:00:00.000Z', 52.38095238095239, 47.61904761904761]
		]},
	{name: 'February', cells: [['February 2026', '2026-02-01T00:00:00.000Z', 0, 100]]},
	{name: '3 months', cells: [
			['October 2026', '2026-10-01T00:00:00.000Z', 0, 33.69565217391305],
			['November 2026', '2026-11-01T00:00:00.000Z', 33.69565217391305, 32.608695652173914],
			['December 2026', '2026-12-01T00:00:00.000Z', 66.30434782608695, 33.69565217391305]
		]},
	{name: '60 days', cells: [['November 2026', '2026-11-01T00:00:00.000Z', 0, 50], ['December 2026', '2026-12-01T00:00:00.000Z', 50, 50]]},
	{name: '1 year', cells: [
			['January 2026', '2026-01-01T00:00:00.000Z', 0, 8.493150684931507],
			['February 2026', '2026-02-01T00:00:00.000Z', 8.493150684931507, 7.671232876712329],
			['March 2026', '2026-03-01T00:00:00.000Z', 16.164383561643834, 8.493150684931507],
			['April 2026', '2026-04-01T00:00:00.000Z', 24.65753424657534, 8.21917808219178],
			['May 2026', '2026-05-01T00:00:00.000Z', 32.87671232876712, 8.493150684931507],
			['June 2026', '2026-06-01T00:00:00.000Z', 41.369863013698634, 8.21917808219178],
			['July 2026', '2026-07-01T00:00:00.000Z', 49.589041095890416, 8.493150684931507],
			['August 2026', '2026-08-01T00:00:00.000Z', 58.082191780821915, 8.493150684931507],
			['September 2026', '2026-09-01T00:00:00.000Z', 66.57534246575342, 8.21917808219178],
			['October 2026', '2026-10-01T00:00:00.000Z', 74.79452054794521, 8.493150684931507],
			['November 2026', '2026-11-01T00:00:00.000Z', 83.28767123287672, 8.21917808219178],
			['December 2026', '2026-12-01T00:00:00.000Z', 91.5068493150685, 8.493150684931507]
		]}
];

/** Week cells: label, date, left and width in percent; a week with a single day in range has a cell without label which keeps its space */
const WEEKS : { weekStart : string, name : string, cells : [string, string, number, number][] }[] = [
	{weekStart: 'Monday', name: '1 day', cells: [['Week 51', '2026-12-14T00:00:00.000Z', 0, 100]]},
	{weekStart: 'Monday', name: '1 week', cells: [['Week 51', '2026-12-14T00:00:00.000Z', 0, 100]]},
	{weekStart: 'Monday', name: '2 weeks, starting mid-week', cells: [
			['Week 50', '2026-12-07T00:00:00.000Z', 0, 28.571428571428573],
			['Week 51', '2026-12-14T00:00:00.000Z', 28.571428571428573, 50],
			['Week 52', '2026-12-21T00:00:00.000Z', 78.57142857142857, 21.42857142857143]
		]},
	{weekStart: 'Monday', name: '3 weeks over the year end', cells: [
			['Week 52', '2026-12-21T00:00:00.000Z', 0, 33.333333333333336],
			['Week 53', '2026-12-28T00:00:00.000Z', 33.333333333333336, 33.333333333333336],
			['Week 1', '2027-01-04T00:00:00.000Z', 66.66666666666667, 33.333333333333336]
		]},
	{weekStart: 'Monday', name: 'February', cells: [
			['Week 6', '2026-02-02T00:00:00.000Z', 3.5714285714285716, 25],
			['Week 7', '2026-02-09T00:00:00.000Z', 28.571428571428573, 25],
			['Week 8', '2026-02-16T00:00:00.000Z', 53.57142857142857, 25],
			['Week 9', '2026-02-23T00:00:00.000Z', 78.57142857142857, 21.42857142857143]
		]},
	{weekStart: 'Monday', name: '1 month', cells: [
			['Week 49', '2026-11-30T00:00:00.000Z', 0, 19.354838709677416],
			['Week 50', '2026-12-07T00:00:00.000Z', 19.354838709677416, 22.58064516129032],
			['Week 51', '2026-12-14T00:00:00.000Z', 41.93548387096774, 22.58064516129032],
			['Week 52', '2026-12-21T00:00:00.000Z', 64.51612903225805, 22.58064516129032],
			['Week 53', '2026-12-28T00:00:00.000Z', 87.09677419354837, 12.903225806451612]
		]},
	{weekStart: 'Sunday', name: '1 week', cells: [['Week 51', '2026-12-13T00:00:00.000Z', 0, 85.71428571428572]]},
	{weekStart: 'Sunday', name: '3 weeks over the year end', cells: [
			['Week 52', '2026-12-20T00:00:00.000Z', 0, 28.57142857142857],
			['Week 53', '2026-12-27T00:00:00.000Z', 28.57142857142857, 33.333333333333336],
			['Week 1', '2027-01-03T00:00:00.000Z', 61.904761904761905, 33.333333333333336]
		]},
	{weekStart: 'Saturday', name: '1 week', cells: [['Week 51', '2026-12-12T00:00:00.000Z', 0, 71.42857142857143], ['Week 52', '2026-12-19T00:00:00.000Z', 71.42857142857143, 28.571428571428573]]},
	{weekStart: 'Saturday', name: '2 weeks, starting mid-week', cells: [
			['Week 50', '2026-12-05T00:00:00.000Z', 0, 14.285714285714286],
			['Week 51', '2026-12-12T00:00:00.000Z', 14.285714285714286, 50],
			['Week 52', '2026-12-19T00:00:00.000Z', 64.28571428571429, 35.714285714285715]
		]}
];

/** Day cells: label, date, title (names of holidays and birthdays), today, holiday, birthday, birthday icon */
const DAYS : { name : string, weekend : boolean, cells : [string, string, string, boolean, boolean, boolean, boolean][] }[] = [
	{
		name: '1 day',
		weekend: true,
		cells: [
			['Wednesday, 16. December', '2026-12-16T00:00:00.000Z', '', true, false, false, false]
		]
	},
	{
		name: '3 days',
		weekend: true,
		cells: [
			['Tuesday, 15. December', '2026-12-15T00:00:00.000Z', 'Anna Admin', false, false, true, true],
			['Wednesday, 16. December', '2026-12-16T00:00:00.000Z', '', true, false, false, false],
			['Thursday, 17. December', '2026-12-17T00:00:00.000Z', '', false, false, false, false]
		]
	},
	{
		name: '4 days, Friday to Monday',
		weekend: true,
		cells: [
			['Friday 18', '2026-12-18T00:00:00.000Z', '', false, false, false, false],
			['Saturday 19', '2026-12-19T00:00:00.000Z', '', false, false, false, false],
			['Sunday 20', '2026-12-20T00:00:00.000Z', '', false, false, false, false],
			['Monday 21', '2026-12-21T00:00:00.000Z', '', false, false, false, false]
		]
	},
	{
		name: '4 days, Friday to Monday',
		weekend: false,
		cells: [
			['Friday 18', '2026-12-18T00:00:00.000Z', '', false, false, false, false],
			['Monday 21', '2026-12-21T00:00:00.000Z', '', false, false, false, false]
		]
	},
	{
		name: '1 week',
		weekend: true,
		cells: [
			['Monday 14', '2026-12-14T00:00:00.000Z', '', false, false, false, false],
			['Tuesday 15', '2026-12-15T00:00:00.000Z', 'Anna Admin', false, false, true, true],
			['Wednesday 16', '2026-12-16T00:00:00.000Z', '', true, false, false, false],
			['Thursday 17', '2026-12-17T00:00:00.000Z', '', false, false, false, false],
			['Friday 18', '2026-12-18T00:00:00.000Z', '', false, false, false, false],
			['Saturday 19', '2026-12-19T00:00:00.000Z', '', false, false, false, false],
			['Sunday 20', '2026-12-20T00:00:00.000Z', '', false, false, false, false]
		]
	},
	{
		name: '1 week',
		weekend: false,
		cells: [
			['Monday 14', '2026-12-14T00:00:00.000Z', '', false, false, false, false],
			['Tuesday 15', '2026-12-15T00:00:00.000Z', 'Anna Admin', false, false, true, true],
			['Wednesday 16', '2026-12-16T00:00:00.000Z', '', true, false, false, false],
			['Thursday 17', '2026-12-17T00:00:00.000Z', '', false, false, false, false],
			['Friday 18', '2026-12-18T00:00:00.000Z', '', false, false, false, false]
		]
	}
];

/** Longer ranges: number of day cells, the first and last label and the marked days */
const MARKED_DAYS : {
	name : string, weekend : boolean, count : number, first : string, last : string,
	marked : [string, string, string, boolean, boolean, boolean, boolean][]
}[] = [
	{
		name: '1 month',
		weekend: true,
		count: 31,
		first: 'Tu\n1',
		last: 'Th\n31',
		marked: [
			['Tu\n15', '2026-12-15T00:00:00.000Z', 'Anna Admin', false, false, true, false],
			['We\n16', '2026-12-16T00:00:00.000Z', '', true, false, false, false],
			['Th\n24', '2026-12-24T00:00:00.000Z', 'Bert Baker,Christmas Eve', false, true, true, false],
			['Fr\n25', '2026-12-25T00:00:00.000Z', 'Christmas Day', false, true, false, false],
			['Sa\n26', '2026-12-26T00:00:00.000Z', 'Boxing Day', false, true, false, false]
		]
	},
	{
		name: '1 month',
		weekend: false,
		count: 23,
		first: 'Tu\n1',
		last: 'Th\n31',
		marked: [
			['Tu\n15', '2026-12-15T00:00:00.000Z', 'Anna Admin', false, false, true, false],
			['We\n16', '2026-12-16T00:00:00.000Z', '', true, false, false, false],
			['Th\n24', '2026-12-24T00:00:00.000Z', 'Bert Baker,Christmas Eve', false, true, true, false],
			['Fr\n25', '2026-12-25T00:00:00.000Z', 'Christmas Day', false, true, false, false]
		]
	},
	{
		name: '3 weeks over the year end',
		weekend: true,
		count: 21,
		first: 'Mo\n21',
		last: 'Su\n10',
		marked: [
			['Th\n24', '2026-12-24T00:00:00.000Z', 'Bert Baker,Christmas Eve', false, true, true, true],
			['Fr\n25', '2026-12-25T00:00:00.000Z', 'Christmas Day', false, true, false, false],
			['Sa\n26', '2026-12-26T00:00:00.000Z', 'Boxing Day', false, true, false, false],
			['Fr\n1', '2027-01-01T00:00:00.000Z', 'New Year', false, true, false, false]
		]
	},
	{
		name: '2 weeks, starting mid-week',
		weekend: false,
		count: 10,
		first: 'Th\n10',
		last: 'We\n23',
		marked: [
			['Tu\n15', '2026-12-15T00:00:00.000Z', 'Anna Admin', false, false, true, true],
			['We\n16', '2026-12-16T00:00:00.000Z', '', true, false, false, false]
		]
	}
];

/** Hour labels in 24 and 12 hour format, of the first cells */
const HOURS : [string, string[], string[]][] = [
	['1 day', ['00', '01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16', '17', '18', '19', '20', '21', '22', '23'], ['12am', '01am', '02am', '03am', '04am', '05am', '06am', '07am', '08am', '09am', '10am', '11am', '12pm', '01pm', '02pm', '03pm', '04pm', '05pm', '06pm', '07pm', '08pm', '09pm', '10pm', '11pm']],
	['3 days', ['00', '03', '06', '09', '12', '15', '18', '21'], ['12am', '03am', '06am', '09am', '12pm', '03pm', '06pm', '09pm']],
	['1 week', ['00', '06', '12', '18'], ['12am', '06am', '12pm', '06pm']]
];

/** Title of the first scale, by range, grouped by month: first and last month shown */
const TITLES : [string, string][] = [
	['1 day', 'December 2026 - December 2026'],
	['1 week, starting on the 31st', 'August 2026 - September 2026'],
	['3 weeks over the year end', 'December 2026 - January 2027'],
	['February', 'February 2026 - February 2026'],
	['1 month', 'December 2026 - December 2026'],
	['6 weeks', 'November 2026 - January 2027'],
	['3 months', 'October 2026 - December 2026'],
	['1 year', 'January 2026 - December 2026']
];

/** Rows by user: owners as chosen, rows (id and label), groups whose members were asked for.  "selection" is whether owner options are known */
const USER_ROWS : { owners : string, selection : boolean, ids : string[], labels : string[], missing : string[] }[] = [
	{owners: 'one user', selection: true, ids: ['5'], labels: ['Anna Admin'], missing: []},
	{owners: 'one user', selection: false, ids: ['5'], labels: ['Anna Admin'], missing: []},
	{owners: 'users, in reverse name order', selection: true, ids: ['5', '6', '7'], labels: ['Anna Admin', 'Bert Baker', 'Cleo Clark'], missing: []},
	{owners: 'users, in reverse name order', selection: false, ids: ['5', '6', '7'], labels: ['Anna Admin', 'Bert Baker', 'Cleo Clark'], missing: []},
	{owners: 'users as numbers', selection: true, ids: ['5', '6'], labels: ['Anna Admin', 'Bert Baker'], missing: []},
	{owners: 'users as numbers', selection: false, ids: ['5', '6'], labels: ['Anna Admin', 'Bert Baker'], missing: []},
	{owners: 'same user twice', selection: true, ids: ['6'], labels: ['Bert Baker'], missing: []},
	{owners: 'same user twice', selection: false, ids: ['6'], labels: ['Bert Baker'], missing: []},
	{owners: 'current user as 0', selection: true, ids: ['5'], labels: ['Anna Admin'], missing: []},
	{owners: 'current user as 0', selection: false, ids: ['5'], labels: ['Anna Admin'], missing: []},
	{owners: 'group', selection: true, ids: ['5', '6', '8'], labels: ['Anna Admin', 'Bert Baker', 'Dora Dent'], missing: []},
	{owners: 'group', selection: false, ids: [], labels: [], missing: ['-3']},
	{owners: 'users, group and resource', selection: true, ids: ['5', 'r5', '6', '7', '8'], labels: ['Anna Admin', 'Beamer', 'Bert Baker', 'Cleo Clark', 'Dora Dent'], missing: []},
	{owners: 'users, group and resource', selection: false, ids: ['r5', '6', '7'], labels: ['?', 'Bert Baker', 'Cleo Clark'], missing: ['-3']},
	{owners: 'group without known members', selection: true, ids: ['5'], labels: ['Anna Admin'], missing: ['-4']},
	{owners: 'group without known members', selection: false, ids: ['5'], labels: ['Anna Admin'], missing: ['-4']},
	{owners: 'resource only', selection: true, ids: ['r5'], labels: ['Beamer'], missing: []},
	{owners: 'resource only', selection: false, ids: ['r5'], labels: ['?'], missing: []},
	{owners: 'unknown user and resource', selection: true, ids: ['99', 'r99'], labels: ['?', '?'], missing: []},
	{owners: 'unknown user and resource', selection: false, ids: ['99', 'r99'], labels: ['?', '?'], missing: []}
];

/** Rows by month, for a range */
const MONTH_ROWS : { range : string, rows : [string, string][] }[] = [
	{range: '1 month', rows: [
			['2026-11', 'December 2026'],
			['2027-00', 'January 2027'],
			['2027-01', 'February 2027'],
			['2027-02', 'March 2027'],
			['2027-03', 'April 2027'],
			['2027-04', 'May 2027'],
			['2027-05', 'June 2027'],
			['2027-06', 'July 2027'],
			['2027-07', 'August 2027'],
			['2027-08', 'September 2027'],
			['2027-09', 'October 2027'],
			['2027-10', 'November 2027']
		]},
	{range: '1 week, starting on the 31st', rows: [
			['2026-07', 'August 2026'],
			['2026-08', 'September 2026'],
			['2026-09', 'October 2026'],
			['2026-10', 'November 2026'],
			['2026-11', 'December 2026'],
			['2027-00', 'January 2027'],
			['2027-01', 'February 2027'],
			['2027-02', 'March 2027'],
			['2027-03', 'April 2027'],
			['2027-04', 'May 2027'],
			['2027-05', 'June 2027'],
			['2027-06', 'July 2027']
		]},
	{range: 'February', rows: [
			['2026-01', 'February 2026'],
			['2026-02', 'March 2026'],
			['2026-03', 'April 2026'],
			['2026-04', 'May 2026'],
			['2026-05', 'June 2026'],
			['2026-06', 'July 2026'],
			['2026-07', 'August 2026'],
			['2026-08', 'September 2026'],
			['2026-09', 'October 2026'],
			['2026-10', 'November 2026'],
			['2026-11', 'December 2026'],
			['2027-00', 'January 2027']
		]},
	{range: '1 year', rows: [
			['2026-00', 'January 2026'],
			['2026-01', 'February 2026'],
			['2026-02', 'March 2026'],
			['2026-03', 'April 2026'],
			['2026-04', 'May 2026'],
			['2026-05', 'June 2026'],
			['2026-06', 'July 2026'],
			['2026-07', 'August 2026'],
			['2026-08', 'September 2026'],
			['2026-09', 'October 2026'],
			['2026-10', 'November 2026'],
			['2026-11', 'December 2026']
		]}
];

/** Rows by category, for a category filter: [id, label, main category, has sub-categories] */
const CATEGORY_ROWS : { filter : string, rows : [string, string, boolean, boolean][], missing : string[] }[] = [
	{filter: 'none chosen (empty)', rows: [['', 'none', true, false], ['10', 'Projects', true, true], ['20', 'Private', true, false], ['30', 'Travel', true, false]], missing: []},
	{filter: 'none chosen (0)', rows: [['', 'none', true, false], ['10', 'Projects', true, true], ['20', 'Private', true, false], ['30', 'Travel', true, false]], missing: []},
	{filter: 'none chosen (number 0)', rows: [['', 'none', true, false], ['10', 'Projects', true, true], ['20', 'Private', true, false], ['30', 'Travel', true, false]], missing: []},
	{filter: 'none chosen (not set)', rows: [['', 'none', true, false], ['10', 'Projects', true, true], ['20', 'Private', true, false], ['30', 'Travel', true, false]], missing: []},
	{filter: 'category with sub-categories', rows: [['10', 'Projects', true, true], ['11', 'Project A', false, false], ['12', 'Project B', false, true]], missing: []},
	{filter: 'category without sub-categories', rows: [['20', 'Private', true, false]], missing: []},
	{filter: 'two categories', rows: [['20', 'Private', true, false], ['30', 'Travel', true, false]], missing: []},
	{filter: 'two categories as list', rows: [['30', 'Travel', true, false], ['10', 'Projects', true, true], ['11', 'Project A', false, false], ['12', 'Project B', false, true]], missing: []},
	{filter: 'sub-category', rows: [['12', 'Project B', false, true], ['13', 'Project B, phase 1', false, false]], missing: []},
	{filter: 'unknown category', rows: [], missing: ['99']}
];

/** Titles of the events per row id, for a status filter, grouped by user */
const USER_GROUPS : { filter : string, rows : { [row : string] : string[] } }[] = [
	{filter: '', rows: {
			'5': [
				'Anna alone',
				'Anna chairs, Bert not answered',
				'Anna accepted, Bert rejected',
				'Team invited, Bert accepted',
				'Bert owns and rejected',
				'Anna invited through a group',
				'Holiday over new year',
				'Project from October to December',
				'January kickoff',
				'October workshop',
				'Task from InfoLog'
			],
			'6': ['Anna chairs, Bert not answered', 'Team invited, Bert accepted', 'Project from October to December', 'November into December'],
			'7': ['Cleo tentative', 'Cleo with the beamer', 'Cleo without status', 'Ends at midnight of the next month'],
			'8': ['Team invited, Bert accepted', 'Dora delegated'],
			r5: ['Cleo with the beamer']
		}},
	{filter: 'unknown', rows: {
			'5': ['Team invited, Bert accepted', 'Anna invited through a group'],
			'6': ['Anna chairs, Bert not answered'],
			'7': ['Cleo without status'],
			'8': ['Team invited, Bert accepted']
		}},
	{filter: 'accepted', rows: {
			'5': [
				'Anna alone',
				'Anna chairs, Bert not answered',
				'Anna accepted, Bert rejected',
				'Bert owns and rejected',
				'Holiday over new year',
				'January kickoff',
				'October workshop',
				'Task from InfoLog'
			],
			'6': ['Team invited, Bert accepted', 'Project from October to December', 'November into December'],
			'7': ['Cleo with the beamer', 'Cleo without status', 'Ends at midnight of the next month'],
			r5: ['Cleo with the beamer']
		}},
	{filter: 'tentative', rows: {'5': ['Project from October to December'], '7': ['Cleo tentative', 'Cleo without status']}},
	{filter: 'rejected', rows: {'6': ['Anna accepted, Bert rejected', 'Bert owns and rejected', 'Bert owns (number) and rejected'], '7': ['Cleo without status']}},
	{filter: 'delegated', rows: {'7': ['Cleo without status'], '8': ['Dora delegated']}},
	{filter: 'all', rows: {
			'5': [
				'Anna alone',
				'Anna chairs, Bert not answered',
				'Anna accepted, Bert rejected',
				'Team invited, Bert accepted',
				'Bert owns and rejected',
				'Anna invited through a group',
				'Holiday over new year',
				'Project from October to December',
				'January kickoff',
				'October workshop',
				'Task from InfoLog'
			],
			'6': [
				'Anna chairs, Bert not answered',
				'Anna accepted, Bert rejected',
				'Team invited, Bert accepted',
				'Bert owns and rejected',
				'Bert owns (number) and rejected',
				'Project from October to December',
				'November into December'
			],
			'7': ['Cleo tentative', 'Cleo with the beamer', 'Cleo without status', 'Ends at midnight of the next month'],
			'8': ['Team invited, Bert accepted', 'Dora delegated'],
			r5: ['Cleo with the beamer']
		}},
	{filter: 'owner', rows: {
			'5': [
				'Anna alone',
				'Anna chairs, Bert not answered',
				'Anna accepted, Bert rejected',
				'Team invited, Bert accepted',
				'Bert owns and rejected',
				'Anna invited through a group',
				'Holiday over new year',
				'Project from October to December',
				'January kickoff',
				'October workshop',
				'Task from InfoLog'
			],
			'6': [
				'Anna chairs, Bert not answered',
				'Team invited, Bert accepted',
				'Bert owns and rejected',
				'Bert owns (number) and rejected',
				'Project from October to December',
				'November into December'
			],
			'7': ['Cleo tentative', 'Cleo with the beamer', 'Cleo without status', 'Ends at midnight of the next month'],
			'8': ['Team invited, Bert accepted', 'Dora delegated'],
			r5: ['Cleo with the beamer']
		}}
];

/** The same, grouped by month for a range */
const MONTH_GROUPS : { range : string, rows : { [row : string] : string[] } }[] = [
	{range: '1 year', rows: {
			'2026-00': ['January kickoff'],
			'2026-09': ['Project from October to December', 'October workshop'],
			'2026-10': ['Project from October to December', 'November into December', 'Ends at midnight of the next month'],
			'2026-11': [
				'Anna alone',
				'Anna chairs, Bert not answered',
				'Anna accepted, Bert rejected',
				'Cleo tentative',
				'Team invited, Bert accepted',
				'Cleo with the beamer',
				'Dora delegated',
				'Nobody shown',
				'Bert owns and rejected',
				'Bert owns (number) and rejected',
				'Anna invited through a group',
				'Cleo without status',
				'Holiday over new year',
				'Project from October to December',
				'November into December',
				'Ends at midnight of the next month'
			]
		}},
	{range: '3 months', rows: {
			'2026-09': ['Project from October to December', 'October workshop'],
			'2026-10': ['Project from October to December', 'November into December', 'Ends at midnight of the next month'],
			'2026-11': [
				'Anna alone',
				'Anna chairs, Bert not answered',
				'Anna accepted, Bert rejected',
				'Cleo tentative',
				'Team invited, Bert accepted',
				'Cleo with the beamer',
				'Dora delegated',
				'Nobody shown',
				'Bert owns and rejected',
				'Bert owns (number) and rejected',
				'Anna invited through a group',
				'Cleo without status',
				'Holiday over new year',
				'Project from October to December',
				'November into December',
				'Ends at midnight of the next month'
			],
			'2027-00': ['Holiday over new year']
		}},
	{range: '1 month', rows: {
			'2026-11': [
				'Anna alone',
				'Anna chairs, Bert not answered',
				'Anna accepted, Bert rejected',
				'Cleo tentative',
				'Team invited, Bert accepted',
				'Cleo with the beamer',
				'Dora delegated',
				'Nobody shown',
				'Bert owns and rejected',
				'Bert owns (number) and rejected',
				'Anna invited through a group',
				'Cleo without status',
				'Holiday over new year',
				'Project from October to December',
				'November into December',
				'Ends at midnight of the next month'
			],
			'2027-00': ['Holiday over new year']
		}}
];

/** The same, grouped by category for a category filter */
const CATEGORY_GROUPS : { filter : string, rows : { [row : string] : string[] } }[] = [
	{filter: 'none chosen (empty)', rows: {
			'10': [
				'Anna alone',
				'Anna chairs, Bert not answered',
				'Team invited, Bert accepted',
				'Cleo with the beamer',
				'Bert owns (number) and rejected',
				'Cleo without status',
				'Project from October to December',
				'January kickoff',
				'October workshop',
				'Task from InfoLog'
			],
			'20': ['Anna accepted, Bert rejected', 'Anna invited through a group', 'Ends at midnight of the next month'],
			'30': ['Anna accepted, Bert rejected', 'Dora delegated', 'Holiday over new year'],
			'': ['Cleo tentative', 'Bert owns and rejected', 'November into December']
		}},
	{filter: 'category with sub-categories', rows: {
			'10': ['Anna alone', 'Cleo with the beamer', 'Project from October to December', 'January kickoff', 'Task from InfoLog'],
			'11': ['Anna chairs, Bert not answered', 'Cleo with the beamer', 'Cleo without status', 'October workshop'],
			'12': ['Team invited, Bert accepted', 'Bert owns (number) and rejected', 'Cleo without status']
		}},
	{filter: 'two categories', rows: {
			'20': ['Anna accepted, Bert rejected', 'Anna invited through a group', 'Ends at midnight of the next month'],
			'30': ['Anna accepted, Bert rejected', 'Dora delegated', 'Holiday over new year']
		}},
	{filter: 'sub-category', rows: {'12': ['Bert owns (number) and rejected'], '13': ['Team invited, Bert accepted', 'Cleo without status']}}
];

/** One odd event each, grouped by user, month (a year) and category */
const ODD_GROUPS : { name : string, user : any, month : any, category : any }[] = [
	{name: 'group the owner selection does not know', user: {}, month: {'2026-11': ['Other team']}, category: {'10': ['Other team']}},
	{name: 'group without known members', user: {}, month: {'2026-11': ['Unknown members']}, category: {'10': ['Unknown members']}},
	{name: 'no participants', user: {}, month: {'2026-11': ['Empty']}, category: {'10': ['Empty']}},
	{name: 'category not set', user: {'5': ['No category field']}, month: {'2026-11': ['No category field']}, category: {'': ['No category field']}},
	{name: 'before the first month shown', user: {'5': ['Long ago']}, month: {}, category: {'10': ['Long ago']}},
	{name: 'after the last month shown', user: {'5': ['Far ahead']}, month: {}, category: {'10': ['Far ahead']}},
	{name: 'started before the first month shown', user: {'5': ['Running']}, month: {'2026-00': ['Running'], '2026-01': ['Running'], '2026-02': ['Running'], '2026-03': ['Running'], '2026-04': ['Running'], '2026-05': ['Running'], '2026-06': ['Running'], '2026-07': ['Running'], '2026-08': ['Running'], '2026-09': ['Running'], '2026-10': ['Running']}, category: {'10': ['Running']}}
];

/** Place along a row in percent, for a time: with the weekend shown and hidden, by month */
const POSITIONS = {
	shown: {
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
	},
	hidden: {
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
	},
	month: {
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
	},
	shortMonth: {
		'2026-02-01T00:00:00Z': 0,
		'2026-02-14T12:00:00Z': 43.5484,
		'2026-02-28T00:00:00Z': 87.0968,
		'2026-02-28T23:00:00Z': 90.1882
	}
};


describe("planner: headers, rows and groups", () =>
{
	describe("header", () =>
	{
		it("title of each grouping", () =>
		{
			assert.deepEqual(["user", "month", "category"].map(g => plannerGrouper(<PlannerGrouping>g).title), ["User", "Month", "Category"]);
		});

		it("scales and grid lines of each range, the same by user and by category", () =>
		{
			for(const [name, kinds, grid] of KINDS)
			{
				for(const grouping of ["user", "category"])
				{
					const list = scales(name, <PlannerGrouping>grouping);
					assert.deepEqual(list.map(s => s.kind).filter(k => k !== "title"), kinds, `${grouping}: ${name}`);
					assert.deepEqual(list.filter(s => s.grid).map(s => s.kind), grid, `${grouping}: ${name}, lines`);
				}
				const byMonth = scales(name, "month");
				assert.deepEqual(byMonth.map(s => s.kind).filter(k => k !== "title"), ["day_of_month"], `month: ${name}`);
				assert.deepEqual(byMonth.filter(s => s.grid).map(s => s.kind), [], `month: ${name}, lines`);
			}
		});

		it("months: name, year when the range spans years, nothing under 5 days, place, click", () =>
		{
			for(const {name, cells: expected} of MONTHS)
			{
				const cells = placed(scaleOf(scales(name), "months"));
				assert.deepEqual(cells.map(c => [(c.label + (c.year ? " " + c.year.label : "")).trim(), c.date.toJSON(), r6(c.left), r6(c.width)]),
					expected.map(c => [c[0], c[1], r6(c[2]), r6(c[3])]), name);
				for(const cell of cells)
				{
					assert.strictEqual(cell.change?.plannerView, "month", `${name}: click`);
					if(cell.year)
					{
						assert.strictEqual(cell.year.change.sortby, "month", `${name}: click on the year`);
					}
				}
			}
		});

		it("weeks: 'Week N', place and click, by first day of the week", () =>
		{
			for(const {weekStart, name, cells: expected} of WEEKS)
			{
				const cells = placed(scaleOf(scales(name, "user", {weekStart}), "weeks")).filter(c => c.label);
				assert.deepEqual(cells.map(c => [c.label, c.date.toJSON(), r6(c.left), r6(c.width)]),
					expected.map(c => [c[0], c[1], r6(c[2]), r6(c[3])]), `${weekStart}: ${name}`);
				for(const cell of cells)
				{
					assert.strictEqual(cell.change.plannerView, "week", `${weekStart}: ${name}: click`);
				}
			}
		});

		it("days: label by length, today / holiday / birthday marks and names, click", () =>
		{
			for(const {name, weekend, cells: expected} of DAYS)
			{
				const cells = scaleOf(scales(name, "user", {showWeekend: weekend}), "days").cells;
				assert.deepEqual(cells.map(c => [c.label, c.date.toJSON(), c.title, !!c.today, !!c.holiday, !!c.birthday, !!c.birthdayIcon]),
					expected, `${name}${weekend ? "" : ", no weekend"}`);
				for(const cell of cells)
				{
					assert.strictEqual(cell.change.plannerView, "day", `${name}: click`);
				}
			}
		});

		it("days of a longer range: how many, the first and the last, the marked ones", () =>
		{
			for(const {name, weekend, count, first, last, marked} of MARKED_DAYS)
			{
				const cells = scaleOf(scales(name, "user", {showWeekend: weekend}), "days").cells;
				const rows = cells.map(c => [c.label, c.date.toJSON(), c.title, !!c.today, !!c.holiday, !!c.birthday, !!c.birthdayIcon]);
				const label = `${name}${weekend ? "" : ", no weekend"}`;
				assert.strictEqual(cells.length, count, label);
				assert.strictEqual(cells[0].label, first, label + ": first");
				assert.strictEqual(cells[cells.length - 1].label, last, label + ": last");
				assert.deepEqual(rows.filter(r => r[2] || r[3] || r[4] || r[5] || r[6]), marked, label + ": marked");
			}
		});

		it("hours: label, place and click, 24 and 12 hour format", () =>
		{
			for(const [name, hours, twelve] of HOURS)
			{
				const cells = placed(scaleOf(scales(name), "hours"));
				assert.deepEqual(cells.slice(0, hours.length).map(c => c.label), hours, name);
				assert.approximately(cells[0].left, 0, 1e-9);
				assert.approximately(cells[0].width, 100 / cells.length, 1e-9, name + ": width");
				assert.approximately(cells[cells.length - 1].left + cells[cells.length - 1].width, 100, 1e-9, name + ": fills the row");
				assert.isTrue(cells.every(c => c.change.plannerView === "day"), name + ": click");
				const twelveCells = placed(scaleOf(scales(name, "user", {twelveHour: true}), "hours"));
				assert.deepEqual(twelveCells.slice(0, twelve.length).map(c => c.label), twelve, name + ", 12 hour");
				assert.deepEqual(twelveCells.map(c => c.date.toJSON()), cells.map(c => c.date.toJSON()), name + ": same cells");
			}
		});

		it("hours with the weekend hidden: every hour of the days shown is on the scale", () =>
		{
			// Friday and Monday, 6 cells of 4 hours each, half of the scale each
			const cells = placed(scaleOf(scales("4 days, Friday to Monday", "user", {showWeekend: false}), "hours"));
			assert.deepEqual(cells.map(c => c.date.toJSON().substring(0, 13)), [
				..."00 04 08 12 16 20".split(" ").map(h => "2026-12-18T" + h),
				..."00 04 08 12 16 20".split(" ").map(h => "2026-12-21T" + h)
			]);
			assert.approximately(cells[6].left, 50, 1e-9);
			// 1 week without weekend: Monday to Friday, five days of hours
			const week = scaleOf(scales("1 week", "user", {showWeekend: false}), "hours");
			assert.strictEqual(week.cells.length, 20);
			assert.strictEqual(week.cells[week.cells.length - 1].date.toJSON().substring(0, 10), "2026-12-18");
			assert.isFalse(week.cells.some(c => [0, 6].includes(c.date.getUTCDay())), "weekend hours");
		});

		it("yearly planner: the title is the first and the last month, the days of the month are 1 - 31 each 1/31 wide", () =>
		{
			for(const [name, title] of TITLES)
			{
				const list = scales(name, "month");
				assert.strictEqual(scaleOf(list, "title").cells[0].label, title, name);
				const cells = placed(scaleOf(list, "day_of_month"));
				assert.deepEqual(cells.map(c => c.label), Array.from({length: 31}, (_, i) => String(i + 1)), name);
				cells.forEach((cell, i) =>
				{
					assert.approximately(cell.left, 100 * i / 31, 1e-9, `${name}: day ${i + 1}`);
					assert.approximately(cell.width, 100 / 31, 1e-9, `${name}: width of day ${i + 1}`);
				});
			}
		});
	});

	describe("rows", () =>
	{
		it("by user: one row per owner, members of groups, sorted by name", () =>
		{
			for(const {owners: set, selection, ids, labels, missing} of USER_ROWS)
			{
				const name = set + (selection ? "" : ", without owner selection");
				const options = selection ? <any>OWNER_OPTIONS : null;
				const result = userGrouper.rows(context({owner: OWNER_SETS[set].map(String), ownerOptions: options, ownerName: (id) => ownerName(id, options)}), egw_stub);
				assert.deepEqual(result.rows.map(r => r.id), ids, name + ": ids");
				assert.deepEqual(result.rows.map(r => r.label), labels, name + ": labels");
				assert.deepEqual(result.missingGroups, missing, name + ": members asked for");
				result.rows.forEach(row =>
				{
					assert.deepEqual(row.data, {participants: row.id, owner: row.id}, name + ": data");
					assert.deepEqual(row.change, {owner: [row.id]}, name + ": title click");
					assert.strictEqual(row.current, row.id === String(CURRENT_USER), name + ": current");
				});
			}
		});

		it("by month: twelve months from the start, 'Month Year', from the 1st to the last day", () =>
		{
			for(const {range, rows: expected} of MONTH_ROWS)
			{
				const rows = monthGrouper.rows(context({}, range), egw_stub).rows;
				assert.deepEqual(rows.map(r => [r.id, r.label]), expected, range);
				for(const row of rows)
				{
					assert.strictEqual(row.start.getUTCDate(), 1);
					assert.strictEqual(new Date(row.end.getTime() + 1000).getUTCDate(), 1, range + ": row ends with its month");
					assert.strictEqual(row.change.sortby, "user");
					assert.strictEqual(row.change.date.getTime(), row.start.getTime());
				}
			}
		});

		it("by category: none + top level ones, or the chosen ones and their sub-categories", () =>
		{
			for(const {filter, rows: expected, missing} of CATEGORY_ROWS)
			{
				const result = categoryGrouper.rows(context({categoryFilter: categoryFilterIds(CATEGORY_FILTERS[filter])}), egw_stub);
				assert.deepEqual(result.rows.map(r => [r.id, r.label, r.data.main === "true", r.hasChildren]), expected, filter);
				result.rows.forEach(row =>
				{
					assert.strictEqual(row.data.cat_id, row.id, filter + ": cat_id");
					assert.deepEqual(row.change, row.id === "" ? null : {category: [row.id]}, filter + ": title click");
				});
				assert.deepEqual(result.missingCategories, missing, filter + ": unknown asked for");
			}
		});
	});

	describe("events in rows", () =>
	{
		it("by user, per status filter", () =>
		{
			for(const {filter, rows: expected} of USER_GROUPS)
			{
				assert.deepEqual(grouped("user", context({statusFilter: filter})), expected, filter || "(no filter)");
			}
		});

		it("by user, the status filter 'default' shows what no filter shows", () =>
		{
			assert.deepEqual(grouped("user", context({statusFilter: "default"})), grouped("user", context()));
		});

		it("by month: an event is in every month it touches, the first month included", () =>
		{
			for(const {range, rows: expected} of MONTH_GROUPS)
			{
				assert.deepEqual(grouped("month", context({}, range)), expected, range);
			}
		});

		it("by category: an event is in the row of its own category first, else of the nearest one shown above it", () =>
		{
			for(const {filter, rows: expected} of CATEGORY_GROUPS)
			{
				assert.deepEqual(grouped("category", context({categoryFilter: categoryFilterIds(CATEGORY_FILTERS[filter])})), expected, filter);
			}
		});

		it("odd events do not throw and land where they belong", () =>
		{
			for(const {name, user, month, category} of ODD_GROUPS)
			{
				const list = records([ODD_EVENTS[name]]);
				const expected = {user, month, category};
				for(const grouping of ["user", "month", "category"])
				{
					const ctx = context({}, grouping === "month" ? "1 year" : "1 week");
					assert.deepEqual(grouped(<PlannerGrouping>grouping, ctx, list), expected[grouping], `${name}, ${grouping}`);
				}
			}
		});
	});

	describe("time along a row", () =>
	{
		const axis = (range, grouping : PlannerGrouping, showWeekend = true) =>
			({start: D(range.start), end: D(range.end), grouping, showWeekend});

		it("places times: by user / category, weekend hidden, by month", () =>
		{
			const check = (expected : { [time : string] : number }, times : string[], range, grouping : PlannerGrouping, showWeekend = true) =>
			{
				for(const time of times)
				{
					const position = plannerPosition(D(time), axis(range, grouping, showWeekend));
					assert.strictEqual(Math.round(position * 10000) / 10000, expected[time], `${grouping}${showWeekend ? "" : ", no weekend"}: ${time}`);
				}
			};
			check(POSITIONS.shown, ROW_TIMES, ROW_RANGE, "user");
			check(POSITIONS.shown, ROW_TIMES, ROW_RANGE, "category");
			check(POSITIONS.hidden, ROW_TIMES, ROW_RANGE, "user", false);
			check(POSITIONS.month, ROW_TIMES, ROW_RANGE, "month");
			check(POSITIONS.shortMonth, ROW_TIMES_SHORT_MONTH, ROW_RANGE_SHORT_MONTH, "month");
		});

		it("the time at a position is the time placed there, weekend shown or hidden, by month", () =>
		{
			const cases : [any, PlannerGrouping, boolean][] = [
				[ROW_RANGE, "user", true], [ROW_RANGE, "user", false], [ROW_RANGE, "month", true],
				[ROW_RANGE_SHORT_MONTH, "month", true], [RANGES["1 day"], "user", true], [RANGES["2 weeks, starting mid-week"], "category", false]
			];
			for(const [range, grouping, weekend] of cases)
			{
				const a = axis(range, grouping, weekend);
				for(const time of [...ROW_TIMES, ...ROW_TIMES_SHORT_MONTH, "2026-12-16T09:30:00Z", "2026-12-22T17:00:00Z"])
				{
					const date = D(time);
					if(date < a.start || date > a.end || !weekend && [0, 6].includes(date.getUTCDay()))
					{
						continue;
					}
					const minute = plannerMinuteAt(plannerPosition(date, a) / 100, a);
					// The row ends at 23:59:59, a second off a whole day: within 0.05 minutes
					assert.approximately(minute, (date.getTime() - a.start.getTime()) / 60000, 0.05,
						`${JSON.stringify(range)} ${grouping} ${weekend}: ${time}`);
				}
			}
		});
	});
});
