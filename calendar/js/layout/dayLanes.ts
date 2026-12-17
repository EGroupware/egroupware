/*
 * Egroupware
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @link https://www.egroupware.org
 */

/**
 * Layout of one day column: which events go to the all-day area at the top, which lane each timed
 * event goes into, and where each event starts and ends in minutes from the day's
 * midnight.
 *
 * Plain functions over plain event data.  Times are "user time as UTC": 09:00 for the user is
 * 09:00Z, whatever the user's timezone.  Date values are read with parseEventDate(): a number or a
 * string of digits is a Unix timestamp in seconds, as in the event records; Dates are taken as
 * they are.  Nothing is written into the events passed in; every computed value is in the
 * returned objects.
 */

import {CalendarDateValue, DAY_MINUTES, toEventDate, ymd} from "./dates";

export type {CalendarDateValue} from "./dates";

/**
 * The fields of an event the day layout reads.  Any other fields are carried along untouched.
 */
export interface DayColumnEvent
{
	start : CalendarDateValue;
	end : CalendarDateValue;
	/** Whole-day events are sorted before timed ones */
	whole_day? : boolean;
	/** A 00:00 - 23:59 event that does not block time goes to the all-day area at the top */
	non_blocking? : boolean;
	/** Kept for events that are not 00:00 - 23:59 (eg. holiday and birthday entries) */
	whole_day_on_top? : boolean;
	/** Used to order whole-day events of (about) the same length; required for whole-day events */
	title? : string;
	/** Day the event is listed under, Ymd.  See dayLanes() for events listed under another day */
	date? : string;
}

/**
 * The part of an event one day shows: start and end within the day, and whether it goes to the
 * all-day area at the top.  The event text (time span, body, flags) is drawn from this.
 */
export interface DayPlacement
{
	/** Start in whole minutes from the day's midnight, 0 when the event starts on an earlier day */
	start_m : number;
	/** End in whole minutes from the day's midnight, 1439 when the event ends at or after 24:00 */
	end_m : number;
	/** True when start or end had to be clipped to the day */
	multiday : boolean;
	/** True when the event belongs in the all-day area at the top instead of the time grid */
	whole_day_on_top : boolean;
}

/**
 * Where one event of a day column goes
 */
export interface DayEventLayout<T extends DayColumnEvent = DayColumnEvent> extends DayPlacement
{
	/** The event as it was passed in, not modified */
	event : T;
	/** Event start and end as Date objects (new objects, also when the event already had Dates) */
	start : Date;
	end : Date;
	/** Index of the lane; events at the top are always in lane 0 */
	lane : number;
}

export interface DayLanesResult<T extends DayColumnEvent = DayColumnEvent>
{
	/**
	 * Lanes in order, each with its events in layout order.  Lane 0 also holds the events for the
	 * all-day area (whole_day_on_top), which take no time in the grid.
	 */
	lanes : DayEventLayout<T>[][];
	/** The events for the all-day area at the top, in layout order (also contained in lanes[0]) */
	onTop : DayEventLayout<T>[];
	/** Events listed under another day that do not span this day; they are not laid out */
	dropped : T[];
}

export interface DayLanesOptions
{
	/**
	 * The day's key as Ymd, compared with each event's `date`.  Defaults to the UTC year, month
	 * and day of the `day` argument.
	 */
	dayKey? : string;
	/**
	 * How titles of whole-day events of (about) the same length are compared: a locale (or list of
	 * locales) for `localeCompare()`, or a collator.  Default: `localeCompare()` with the browser's
	 * locale.
	 */
	collation? : TitleCollation;
	/** Which whole-day events go to the all-day area at the top.  Default: the non-blocking ones. */
	wholeDay? : WholeDayDisplay;
}

/** A locale or list of locales for `localeCompare()`, or a collator */
export type TitleCollation = string | string[] | Intl.Collator;

/** Whole-day events whose lengths differ by no more than this (ms) are ordered by title */
const SAME_LENGTH_MS = 360000;

const toDate = toEventDate;

/**
 * Seconds since the epoch the day's minute 0 is counted from.
 *
 * `day` minus its UTC hours: minutes, seconds and milliseconds of `day` are kept.  For a `day` at
 * 00:00 UTC, the form the calendar uses, this is `day` itself.  A `day` at local midnight east of
 * UTC (eg. 23:00 UTC of the day before) therefore starts at 00:00 UTC of the day before.
 *
 * @param {Date} day
 * @returns {number} seconds, may be fractional
 */
export function dayStartSeconds(day : Date) : number
{
	let day_start = day.valueOf() / 1000;
	const dst_check = new Date(day);
	dst_check.setUTCHours(12);
	const daylight_diff = day_start + 12 * 60 * 60 - (dst_check.valueOf() / 1000);
	if(daylight_diff)
	{
		day_start -= daylight_diff;
	}
	return day_start;
}

/**
 * Minutes between a day start (seconds) and a time, cut to an integer by `parseInt()` of its
 * string form.
 *
 * That truncates towards zero, so a time less than a minute before the day start gives -0.  A
 * difference so small its string form uses an exponent (eg. 1e-7) gives the exponent's mantissa.
 */
const minutesFrom = (day_start : number, time : Date) : number =>
	parseInt(String((time.valueOf() / 1000 - day_start) / 60), 10);

/**
 * Layout order of a day's events.
 *
 * Whole-day events first.  Among whole-day events, the longer one first when their lengths differ
 * by more than 6 minutes, otherwise by title (`localeCompare()`, or the collation given).  Timed
 * events by start, then by end.  Usable as an `Array.sort()` comparator.
 *
 * @param a
 * @param b
 * @param collation how titles are compared, see DayLanesOptions.collation
 */
export function compareDayEvents(a : DayColumnEvent, b : DayColumnEvent, collation? : TitleCollation) : number
{
	const start = toDate(a.start).valueOf() - toDate(b.start).valueOf();
	const end = toDate(a.end).valueOf() - toDate(b.end).valueOf();
	if(a.whole_day && b.whole_day)
	{
		const duration =
			(toDate(b.end).valueOf() - toDate(b.start).valueOf()) -
			(toDate(a.end).valueOf() - toDate(a.start).valueOf());

		if(Math.abs(duration) > SAME_LENGTH_MS)
		{
			return duration;
		}
		return collation instanceof Intl.Collator ? collation.compare(a.title, b.title) : a.title.localeCompare(b.title, collation);
	}
	else if(a.whole_day || b.whole_day)
	{
		return a.whole_day ? -1 : 1;
	}
	return start ? start : end;
}

/**
 * True when start is at 00:00 and end at 23:59 (UTC hours and minutes; seconds are not looked at),
 * on any days
 */
export function isMidnightTo2359(start : Date, end : Date) : boolean
{
	return !start.getUTCHours() && !start.getUTCMinutes() && end.getUTCHours() == 23 && end.getUTCMinutes() == 59;
}

/**
 * Which whole-day events are shown as one line in the all-day area at the top instead of as a
 * full-height block in the time grid:
 * - 'non-blocking': those that do not block their time
 * - 'all': every whole-day event
 * - 'all-but-own': every whole-day event except the user's own (see WholeDayDisplay.isOwn), which
 *   stay in the time grid unless they do not block their time
 * - 'none': no whole-day event, the all-day area stays empty
 */
export type WholeDayOnTop = 'non-blocking' | 'all' | 'all-but-own' | 'none';

export interface WholeDayDisplay
{
	/** Default 'non-blocking' */
	onTop? : WholeDayOnTop;
	/** For 'all-but-own': is this event the user's own?  Without it no event counts as own. */
	isOwn? : (event : any) => boolean;
}

/**
 * Does an event go to the all-day area at the top instead of the time grid?
 *
 * For an event from 00:00 to 23:59 (see isMidnightTo2359()) the answer follows `display.onTop`:
 * with 'non-blocking' (the default) yes when `non_blocking` is set; with 'all' always; with
 * 'all-but-own' yes unless `display.isOwn` says the event is the user's own and it blocks its
 * time; with 'none' never.  The event's own `whole_day_on_top` is ignored for those.  Any other event: its own
 * `whole_day_on_top`.  The decision does not depend on the day the event is
 * shown on.
 *
 * @param event not modified
 * @param start the event's start as a Date
 * @param end the event's end as a Date
 * @param display which whole-day events go to the top
 */
export function isWholeDayOnTop(event : Pick<DayColumnEvent, 'non_blocking' | 'whole_day_on_top'>, start : Date, end : Date, display : WholeDayDisplay = {}) : boolean
{
	if(isMidnightTo2359(start, end))
	{
		const nonBlocking = !!event.non_blocking;
		switch(display.onTop)
		{
			case 'all':
				return true;
			case 'all-but-own':
				return nonBlocking || !(display.isOwn && display.isOwn(event));
			case 'none':
				return false;
			default:
				return nonBlocking;
		}
	}
	return !!event.whole_day_on_top;
}

/**
 * Start and end of an event clipped to one day, in minutes from the day start (see
 * dayStartSeconds()), truncated towards zero
 *
 * A negative start is set to 0, an end of 1440 or more to 1439; either sets `multiday`.  An event
 * ending exactly at the next midnight therefore counts as multiday, and an event going on past
 * midnight ends at 1439 in the day it starts on.
 *
 * @param start the event's start
 * @param end the event's end
 * @param day midnight (UTC) of the day
 */
export function dayMinutes(start : Date, end : Date, day : Date) : Pick<DayPlacement, 'start_m' | 'end_m' | 'multiday'>
{
	const day_start = dayStartSeconds(day);
	let multiday = false;

	let start_m = minutesFrom(day_start, start);
	if(start_m < 0)
	{
		start_m = 0;
		multiday = true;
	}
	let end_m = minutesFrom(day_start, end);
	if(end_m >= DAY_MINUTES)
	{
		end_m = DAY_MINUTES - 1;
		multiday = true;
	}
	return {start_m, end_m, multiday};
}

/**
 * Start, end and the top / grid decision of one event within a day: dayMinutes() and
 * isWholeDayOnTop()
 *
 * @param {DayColumnEvent} event not modified
 * @param {Date} day midnight (UTC) of the day
 * @param {WholeDayDisplay} wholeDay which whole-day events go to the top
 */
export function dayEventTimes<T extends DayColumnEvent>(event : T, day : Date, wholeDay? : WholeDayDisplay) : Omit<DayEventLayout<T>, 'lane'>
{
	const start = toDate(event.start);
	const end = toDate(event.end);
	return {event, start, end, ...dayMinutes(start, end, day), whole_day_on_top: isWholeDayOnTop(event, start, end, wholeDay)};
}

/**
 * Sort the events of one day into lanes, side by side where they overlap.
 *
 * 1. The events are put in layout order (see compareDayEvents(), titles compared with
 *    options.collation).
 * 2. An event with a `date` other than the day's key that starts at or after the day's midnight,
 *    or ends before it, is left out and returned in `dropped` (an event that was moved to another
 *    day but is still listed here).  Events without `date` are always laid out.
 * 3. Each remaining event gets its minutes and top / grid decision (see dayEventTimes()).
 * 4. Events for the top go into lane 0 and take no time.  Every other event goes into the first
 *    lane whose last event ends at or before its start minute, or into a new lane.  An event
 *    starting at the minute another ends therefore shares that event's lane.
 *
 * @param {DayColumnEvent[]} events the day's events, in any order; not modified, nor is the array
 * @param {Date} day midnight (UTC) of the day.  Without a day nothing is laid out.
 * @param {DayLanesOptions} options
 */
export function dayLanes<T extends DayColumnEvent>(events : T[], day : Date, options : DayLanesOptions = {}) : DayLanesResult<T>
{
	const result : DayLanesResult<T> = {lanes: [], onTop: [], dropped: []};
	if(!day)
	{
		return result;
	}
	const dayKey = options.dayKey ?? ymd(day);
	const lane_ends : number[] = [];

	for(const event of [...events].sort((a, b) => compareDayEvents(a, b, options.collation)))
	{
		if(event.date && event.date !== dayKey &&
			(toDate(event.start) >= day || toDate(event.end) < day)
		)
		{
			result.dropped.push(event);
			continue;
		}

		const times = dayEventTimes(event, day, options.wholeDay);
		let lane = 0;
		if(!times.whole_day_on_top)
		{
			for(lane = 0; times.start_m < lane_ends[lane]; ++lane) ;
			lane_ends[lane] = times.end_m;
		}
		const layout : DayEventLayout<T> = {...times, lane};
		(result.lanes[lane] = result.lanes[lane] || []).push(layout);
		if(layout.whole_day_on_top)
		{
			result.onTop.push(layout);
		}
	}
	return result;
}
