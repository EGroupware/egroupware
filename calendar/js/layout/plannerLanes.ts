/*
 * Egroupware
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @link https://www.egroupware.org
 */

/**
 * Layout of one planner row: the row's events stacked into as few lanes as their overlaps allow,
 * whole-day events on the top lanes.
 *
 * Plain functions over plain event data.  Times are "user time as UTC": 09:00 for the user is
 * 09:00Z, whatever the user's timezone.  Date values are read with parseEventDate(): a number or a
 * string of digits is a Unix timestamp in seconds, as in the event records; Dates are taken as
 * they are.  Nothing is written into the events passed in.
 */

import {CalendarDateValue, DAY_MS, isWeekend, toEventDate} from "./dates";

/** A date value of a planner event, see parseEventDate() */
export type PlannerDateValue = CalendarDateValue;

/**
 * The fields of an event the planner row layout reads.  Any other fields are carried along
 * untouched.
 */
export interface PlannerLaneEvent
{
	start : PlannerDateValue;
	end : PlannerDateValue;
	/** Whole-day events are placed first, so they get the top lanes */
	whole_day? : boolean;
	/** Orders whole-day events with the same start and end, as a number */
	app_id? : string;
}

export interface PlannerLanesOptions
{
	/**
	 * Leave out events that lie entirely on a weekend (see isWeekendOnlyEvent()).  Set it when the
	 * planner hides weekends; a planner grouped by month always shows them.
	 */
	hideWeekends? : boolean;
}

export interface PlannerLanesResult<T extends PlannerLaneEvent = PlannerLaneEvent>
{
	/** The lanes from top to bottom, each with its events (as passed in) in layout order */
	lanes : T[][];
	/** Events left out because they lie entirely on a hidden weekend, in layout order */
	hidden : T[];
}

const time = (value : PlannerDateValue) : number => toEventDate(value).valueOf();

/**
 * Layout order of a planner row's events.
 *
 * Whole-day events first, then timed events; each group by start.  With the same start, whole-day
 * events by end, later end (longer) first, then by `app_id`; timed events by end, earlier first.
 * Usable as an `Array.sort()` comparator.
 */
export function comparePlannerEvents(a : PlannerLaneEvent, b : PlannerLaneEvent) : number
{
	if(!a.whole_day != !b.whole_day)
	{
		return a.whole_day ? -1 : 1;
	}
	const start = time(a.start) - time(b.start);
	if(start)
	{
		return start;
	}
	if(a.whole_day)
	{
		const duration = time(b.end) - time(a.end);
		return duration ? duration : (Number(a.app_id) - Number(b.app_id));
	}
	return time(a.end) - time(b.end);
}

/**
 * True when an event starts on a Saturday or Sunday, ends on a Saturday or Sunday (UTC day of
 * week) and is less than two days long.
 *
 * A Saturday-to-Sunday event qualifies; a Friday-to-Saturday or Saturday-to-Monday event does not.
 */
export function isWeekendOnlyEvent(event : PlannerLaneEvent) : boolean
{
	const start = toEventDate(event.start);
	const end = toEventDate(event.end);
	return isWeekend(start) && isWeekend(end) && end.valueOf() - start.valueOf() < 2 * DAY_MS;
}

/**
 * Stack the events of a planner row into lanes.
 *
 * The events are put in layout order (see comparePlannerEvents()).  Each event then goes into the
 * first lane that has no event overlapping it; events that only touch (one ends when the other
 * starts) share a lane, and any free gap in a lane can be used.  Because whole-day events come
 * first they take the top lanes.
 *
 * @param {PlannerLaneEvent[]} events the row's events in any order; not modified, nor is the array
 * @param {PlannerLanesOptions} options
 */
export function plannerLanes<T extends PlannerLaneEvent>(events : T[], options : PlannerLanesOptions = {}) : PlannerLanesResult<T>
{
	const result : PlannerLanesResult<T> = {lanes: [], hidden: []};
	// Per lane, the [start, end] times already taken
	const lane_busy : [number, number][][] = [];

	for(const event of [...events].sort(comparePlannerEvents))
	{
		if(options.hideWeekends && isWeekendOnlyEvent(event))
		{
			result.hidden.push(event);
			continue;
		}

		const event_start = time(event.start);
		const event_end = time(event.end);
		let lane = 0;
		while(lane_busy[lane]?.some(([start, end]) => start < event_end && end > event_start))
		{
			lane++;
		}
		if(typeof result.lanes[lane] === 'undefined')
		{
			result.lanes[lane] = [];
			lane_busy[lane] = [];
		}
		result.lanes[lane].push(event);
		lane_busy[lane].push([event_start, event_end]);
	}
	return result;
}
