/*
 * Egroupware
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @link https://www.egroupware.org
 */

/**
 * Time scales of the calendar views: where a time sits on the vertical day scale of the time grid
 * and on the horizontal scale of the planner, which time a position stands for, which days a date
 * range shows, and where weeks start.
 *
 * Plain functions over plain values; nothing here reads preferences, the DOM or the clock.  Every
 * setting is a parameter, and every returned Date is a new object: no argument is changed.
 *
 * Date convention: unless a function says otherwise, Dates are "user time as UTC".  09:00 on
 * 15 December for the user is 2026-12-15T09:00:00Z, whatever the user's timezone, and only the
 * UTC fields (getUTCHours(), getUTCDay() ...) are read.  In this form every day has 24 hours, also
 * the days a real timezone changes to or from daylight saving time, and the results do not depend
 * on the timezone of the browser.
 */

import {DAY_MINUTES, DAY_MS, endOfDay, isWeekend, startOfDay, ymd} from "./dates";

export {DAY_MINUTES, DAY_MS, isWeekend, ymd} from "./dates";

/** First day of the week, as the calendar's "weekdaystarts" preference names it */
export type WeekStart = 'Monday' | 'Sunday' | 'Saturday';

/*
 * --------------------------------------------------------------------------------------------
 * Days and weeks
 * --------------------------------------------------------------------------------------------
 */

/**
 * Midnight of a Ymd day (eg. "20261215") in user time
 */
export function fromYmd(day : string) : Date
{
	return new Date(Date.UTC(parseInt(day.substring(0, 4)), parseInt(day.substring(4, 6)) - 1,
		parseInt(day.substring(6, 8))));
}

/**
 * Same moment, a number of days later (or earlier for a negative count)
 */
function addDays(date : Date, days : number) : Date
{
	const result = new Date(date.getTime());
	result.setUTCDate(result.getUTCDate() + days);
	return result;
}

/**
 * The days a time grid shows for a date range
 *
 * When start and end are the same instant the result is that one day, also when it is a Saturday
 * or Sunday and weekends are hidden.
 *
 * Starts with the start date and steps one day at a time while the step is not after the end
 * date, so the start date is always in the list, even when the end date is before it.  Each day
 * keeps the time of day of the start date.
 *
 * With showWeekend false Saturdays and Sundays are left out, except in that single-instant case.
 * A range that is only a Saturday from 00:00 to 23:59 gives an empty list.
 *
 * At most maxDays days are looked at (15 by default), weekend days included, so a longer range
 * is cut off after its 15th day whether those days are shown or not.
 *
 * @param start first day, user time
 * @param end last day, user time; any time of that day
 * @param showWeekend false to leave out Saturdays and Sundays
 * @param maxDays how many days to look at at most
 * @return new Date objects, one per day shown, in order
 */
export function dayList(start : Date, end : Date, showWeekend : boolean, maxDays : number = 15) : Date[]
{
	const days : Date[] = [];
	if(!start || !end || isNaN(start.getTime()) || isNaN(end.getTime()))
	{
		return days;
	}
	const single = start.getTime() === end.getTime();
	let day = new Date(start.getTime());
	let looked_at = 0;
	do
	{
		if(showWeekend || single || !isWeekend(day))
		{
			days.push(day);
		}
		day = addDays(day, 1);
		looked_at++;
	}
	while(end >= day && looked_at < maxDays);

	return days;
}

/**
 * The first day of the week a date is in
 *
 * Only the date moves; the time of day of the given date is kept.
 *
 * @param date user time
 * @param weekStart first day of the week; anything else than Monday or Saturday counts as Sunday
 */
export function startOfWeek(date : Date, weekStart : WeekStart | string) : Date
{
	const day = date.getUTCDay();
	let diff : number;
	switch(weekStart)
	{
		case 'Saturday':
			diff = day === 6 ? 0 : day === 0 ? -1 : -(day + 1);
			break;
		case 'Monday':
			diff = day === 0 ? -6 : 1 - day;
			break;
		case 'Sunday':
		default:
			diff = -day;
	}
	return addDays(date, diff);
}

/**
 * The last day of the week a date is in: six days after startOfWeek()
 *
 * Only the date moves; the time of day of the given date is kept, so the result is not the end of
 * that day unless the given date already was.
 */
export function endOfWeek(date : Date, weekStart : WeekStart | string) : Date
{
	return addDays(startOfWeek(date, weekStart), 6);
}

/**
 * ISO 8601 week number of a date, adjusted for weeks that do not start on Monday
 *
 * ISO weeks start on Monday.  With weeks starting on Sunday (or any other value than Monday), a
 * Sunday gets the number of the following Monday; with weeks starting on Saturday, a Saturday
 * also gets the number of the following Monday.  Every other day keeps its ISO week number.
 *
 * @param date user time
 * @param weekStart first day of the week
 */
export function weekNumber(date : Date, weekStart : WeekStart | string) : number
{
	let d = startOfDay(date);
	const day = d.getUTCDay();
	if(weekStart !== 'Monday' && day === 0)
	{
		d = addDays(d, 1);
	}
	else if(weekStart === 'Saturday' && day === 6)
	{
		d = addDays(d, 2);
	}
	// Thursday of the same ISO week decides the year
	const thursday = addDays(d, 3 - ((d.getUTCDay() + 6) % 7));
	const week1 = new Date(Date.UTC(thursday.getUTCFullYear(), 0, 4));
	return 1 + Math.round(((thursday.getTime() - week1.getTime()) / DAY_MS - 3 + ((week1.getUTCDay() + 6) % 7)) / 7);
}

/** Calendar views that have a date range */
export type CalendarViewName = 'day' | 'day4' | 'week' | 'weekN' | 'month' | 'planner' | 'listview';

/**
 * Settings that decide the date range of a view
 */
export interface ViewRangeSettings
{
	/** First day of the week, default Monday */
	weekStart? : WeekStart | string;
	/** Weeks the multi-week view shows, default 3 */
	multipleWeeks? : number;
	/** Planner: a view whose range the planner takes over (day, day4, week, weekN, month) */
	plannerView? : string;
	/** Planner: "month" for the yearly planner with one row per month */
	sortBy? : string;
	/** Planner: number of days, used when there is no plannerView */
	days? : number;
}

/**
 * First and last moment a view shows around a date
 *
 * - day, listview and unknown views: the day itself, 00:00:00 to 23:59:59.
 * - day4: four days from the date, ending 23:59:59.
 * - week: the week the date is in, from its first day 00:00:00 to the seventh day 23:59:59.
 * - weekN: multipleWeeks weeks from the week the date is in; the end is 23:00:00 of the last day,
 *   not 23:59:59.
 * - month: whole weeks covering the date's month: from the first day of the week the 1st of the
 *   month is in, 00:00:00, to the last day of the week the month's last day is in, 23:59:59 (4 to
 *   6 weeks).  Eg. December 2026 with weeks starting on Monday: 2026-11-30 00:00:00 to
 *   2027-01-03 23:59:59.
 * - planner: with sortBy "month", twelve months from the 1st of the date's month, ending on the
 *   last day of the previous month one year later; with a plannerView the range of that view;
 *   otherwise from the first day of the date's week to (days given) the date plus days - 1, or
 *   (no days) the last day of the date's week.  With days the range therefore starts at the
 *   beginning of the week but ends counted from the date.
 *
 * Milliseconds are always 0.
 *
 * @param view name of the view
 * @param date user time; only its day is used
 * @param settings week start and the planner's options
 */
export function viewRange(view : CalendarViewName | string, date : Date, settings : ViewRangeSettings = {}) : { start : Date, end : Date }
{
	const week_start = settings.weekStart || 'Monday';
	const day_start = startOfDay(date);
	const day_end = endOfDay(date);

	switch(view)
	{
		case 'day4':
			return {start: day_start, end: addDays(day_end, 3)};
		case 'week':
		{
			const start = startOfWeek(day_start, week_start);
			return {start, end: new Date(start.getTime() + 7 * DAY_MS - 1000)};
		}
		case 'weekN':
		{
			const start = startOfWeek(day_start, week_start);
			const weeks = settings.multipleWeeks || 3;
			return {start, end: new Date(start.getTime() + (24 * 7 * weeks - 1) * 3600 * 1000)};
		}
		case 'month':
		{
			const first = new Date(Date.UTC(day_start.getUTCFullYear(), day_start.getUTCMonth(), 1));
			const last = new Date(Date.UTC(day_start.getUTCFullYear(), day_start.getUTCMonth() + 1, 1) - 1000);
			return {start: startOfWeek(first, week_start), end: endOfWeek(last, week_start)};
		}
		case 'planner':
			if(settings.sortBy === 'month')
			{
				const start = new Date(Date.UTC(day_start.getUTCFullYear(), day_start.getUTCMonth(), 1));
				const end = new Date(day_end.getTime());
				end.setUTCDate(0);
				end.setUTCFullYear(end.getUTCFullYear() + 1);
				return {start, end};
			}
			if(settings.plannerView && settings.plannerView !== 'planner' &&
				['day', 'day4', 'week', 'weekN', 'month', 'listview'].includes(settings.plannerView))
			{
				return viewRange(settings.plannerView, date, settings);
			}
			return {
				start: startOfWeek(day_start, week_start),
				end: settings.days ? addDays(day_end, settings.days - 1) : endOfWeek(day_end, week_start)
			};
		case 'day':
		case 'listview':
		default:
			return {start: day_start, end: day_end};
	}
}

/**
 * Minutes per time grid row for a view; 0 means the view shows its days as lists, without a time
 * scale
 *
 * @param view name of the view
 * @param useTimeGrid views that show lists instead of a time scale: a list, a comma separated
 *	string, or an object of names.  Empty, "0" or undefined: no view does.
 * @param interval minutes per row, read with parseInt(): 0, "" and anything that does not start
 *	with a number give 30; a negative number is returned as it is (eg. "-5" gives -5)
 */
export function viewGranularity(view : string, useTimeGrid : string | string[] | { [key : string] : string } | undefined | null, interval : number | string) : number
{
	const minutes = parseInt('' + interval) || 30;
	if(useTimeGrid === '0' || useTimeGrid === undefined || useTimeGrid === null || useTimeGrid === '')
	{
		return minutes;
	}
	const list = typeof useTimeGrid === 'string' ? useTimeGrid.split(',') :
				 Array.isArray(useTimeGrid) ? useTimeGrid : Object.values(useTimeGrid);
	return list.indexOf(view) >= 0 ? 0 : minutes;
}

/*
 * --------------------------------------------------------------------------------------------
 * Day scale: vertical, one day of 24 hours
 * --------------------------------------------------------------------------------------------
 */

/**
 * Working hours and row size of a time grid
 */
export interface DayScaleSettings
{
	/** Hour the working day starts, eg. 9 */
	dayStart : number;
	/** Hour the working day ends, eg. 17 */
	dayEnd : number;
	/** Minutes per row; 0 is list mode, which has no time scale */
	granularity : number;
}

/**
 * Vertical position of a time in a day column, in percent of the whole day (00:00 = 0, 24:00 =
 * 100), rounded to one decimal
 *
 * @param minutes minutes from the day's midnight
 */
export function dayTimeToPosition(minutes : number) : number
{
	return Number(((minutes / 60 / 24) * 100).toFixed(1));
}

/**
 * Top and height of a timed event in a day column, in percent of the whole day
 *
 * Both ends are rounded to one decimal first and the height is their difference, so it can carry
 * floating point noise (eg. 4.200000000000003); round it at output if needed.
 *
 * @param startMinute start in minutes from the day's midnight
 * @param endMinute end in minutes from the day's midnight
 */
export function dayEventBox(startMinute : number, endMinute : number) : { top : number, height : number }
{
	const top = dayTimeToPosition(startMinute);
	return {top, height: dayTimeToPosition(endMinute) - top};
}

/**
 * One row of the time scale
 */
export interface DayScaleRow
{
	/** Start of the row in minutes from midnight */
	minute : number;
	/** Hour and minute of the row's start */
	hour : number;
	minuteOfHour : number;
	/** The row starts inside the working hours (dayStart inclusive, dayEnd exclusive) */
	workingHours : boolean;
	/** The row shows its time as a label */
	label : boolean;
	/** Height of the row in percent of the whole day */
	height : number;
}

/** Minutes past the hour that get a label, by granularity; other granularities label full hours */
const LABELLED_MINUTES : { [granularity : number] : number[] } = {
	5: [0, 15, 30, 45],
	10: [0, 30],
	15: [0, 30],
	45: [0, 15, 30, 45]
};

/**
 * The rows of a time grid's time scale, covering the whole day
 *
 * Rows start at 00:00 and step by the granularity while before 24:00, so a granularity that does
 * not divide 1440 gives a last row that reaches past midnight; every row's height is still
 * granularity / 1440 of the day.  Labels: full hours, and with a granularity of 5 or 45 also :15,
 * :30 and :45, with 10 or 15 also :30.
 *
 * @return an empty list in list mode (granularity 0 or less)
 */
export function dayScaleRows(settings : DayScaleSettings) : DayScaleRow[]
{
	const granularity = settings.granularity;
	if(!(granularity > 0))
	{
		return [];
	}
	const wd_start = 60 * settings.dayStart;
	const wd_end = 60 * settings.dayEnd;
	const height = 100 / (DAY_MINUTES / granularity);
	const rows : DayScaleRow[] = [];
	for(let t = 0; t < DAY_MINUTES; t += granularity)
	{
		const minute_of_hour = t % 60;
		rows.push({
			minute: t,
			hour: Math.floor(t / 60),
			minuteOfHour: minute_of_hour,
			workingHours: t >= wd_start && t < wd_end,
			label: LABELLED_MINUTES[granularity] ? LABELLED_MINUTES[granularity].indexOf(minute_of_hour) !== -1 : minute_of_hour === 0,
			height
		});
	}
	return rows;
}

/**
 * Sizes of a time grid's scroll area
 */
export interface DayScaleMetrics
{
	/** Rows that fit the visible height: the working hours plus one hour, rounded up to whole rows */
	rowsToDisplay : number;
	/** Rows of the whole day */
	rowCount : number;
	/** Height of one row, in the unit of the visible height */
	rowHeight : number;
	/** Height of the whole day: rowHeight x rowCount */
	fullHeight : number;
	/** Whole day height as a multiple of the visible height: rowCount / rowsToDisplay */
	scale : number;
	/** Scroll position that puts the start of the working day at the top */
	scrollTop : number;
}

/**
 * Size the time scale so the working hours plus one hour fill the visible height
 *
 * A visible height of 0 (nothing laid out yet) gives a row height of 5.
 *
 * @param settings working hours and granularity
 * @param visibleHeight height of the visible part of the scroll area, in any unit (eg. px)
 * @return null in list mode (granularity 0 or less), which has no time scale
 */
export function dayScaleMetrics(settings : DayScaleSettings, visibleHeight : number) : DayScaleMetrics | null
{
	const granularity = settings.granularity;
	if(!(granularity > 0))
	{
		return null;
	}
	const wd_start = 60 * settings.dayStart;
	const wd_end = 60 * settings.dayEnd;
	const rows_to_display = Math.ceil((wd_end - wd_start + 60) / granularity);
	const row_count = DAY_MINUTES / granularity;
	const row_height = visibleHeight / rows_to_display || 5;
	return {
		rowsToDisplay: rows_to_display,
		rowCount: row_count,
		rowHeight: row_height,
		fullHeight: row_height * row_count,
		scale: row_count / rows_to_display,
		scrollTop: wd_start * row_height / granularity
	};
}

/**
 * The time slot at a vertical position of the time scale
 *
 * The slot is the row the position is in: its start in minutes from midnight, a multiple of the
 * granularity.  Positions above the first row give the first, below the last row the last.
 *
 * @param position distance from the top of the whole day, in the unit of rowHeight
 * @param rowHeight height of one row; pass 100 / rowCount to work in percent of the day
 * @param granularity minutes per row
 */
export function dayTimeFromPosition(position : number, rowHeight : number, granularity : number) : number
{
	const last = Math.ceil(DAY_MINUTES / granularity) - 1;
	const row = Math.min(Math.max(Math.floor(position / rowHeight), 0), last);
	return row * granularity;
}

/**
 * Round minutes down to the start of their time slot
 *
 * @param minutes minutes from midnight
 * @param granularity minutes per slot; 0 or less returns the minutes unchanged
 */
export function snapToSlot(minutes : number, granularity : number) : number
{
	return granularity > 0 ? Math.floor(minutes / granularity) * granularity : minutes;
}

/** How time grids sharing one container are sized */
export type TimegridMode = 'fit' | 'fixed' | 'list';

/**
 * Decide how a set of time grids, one per row of a container, is sized
 *
 * share = availableHeight / number of rows; per row, needed = header height + working hours /
 * (granularity / 60) x lineHeight.  List mode when the granularity is 0; fixed when any row
 * needs more than its share; fit otherwise.  Fit and list rows get the share each; fixed rows get
 * the larger of share and their own need.  Switching to fixed changes none of the inputs, so the
 * decision is stable.
 *
 * @param settings working hours and granularity
 * @param headerHeights height of each time grid's header (label, day headers, whole-day events)
 * @param availableHeight height of the container
 * @param lineHeight minimum height of one time row
 */
/**
 * How much of a text line a time row may be squeezed to while the rows still show the whole day
 * each: below that the rows are cut to the working hours, with a full line per time row.  The
 * difference keeps rows that almost fit from being cut and scrolled by a few pixels only.
 */
export const TIMEGRID_SQUEEZED_LINE = 0.8;

export function timegridMode(settings : DayScaleSettings, headerHeights : number[], availableHeight : number, lineHeight : number) :
	{ mode : TimegridMode, share : number, needed : number[], heights : number[] }
{
	const share = availableHeight / Math.max(headerHeights.length, 1);
	const list = !(settings.granularity > 0);
	const needed = headerHeights.map(header => list ? header :
											   header + (settings.dayEnd - settings.dayStart) / (settings.granularity / 60) * lineHeight);
	const mode : TimegridMode = list ? 'list' : needed.some(n => n > share) ? 'fixed' : 'fit';
	return {
		mode,
		share,
		needed,
		heights: needed.map(n => mode === 'fixed' ? Math.max(share, n) : share)
	};
}

/*
 * --------------------------------------------------------------------------------------------
 * Planner scale: horizontal, a date range
 * --------------------------------------------------------------------------------------------
 */

/** How the planner groups its rows */
export type PlannerGroupBy = 'user' | 'category' | 'month' | string;

/**
 * Settings of the planner's horizontal scale
 */
export interface PlannerScaleSettings
{
	/** Rows grouped by "month" (yearly planner, one row per month) use a fixed 31 day scale */
	groupBy? : PlannerGroupBy;
	/** False: Saturdays and Sundays take no space (not for groupBy "month") */
	showWeekend? : boolean;
}

/** Length of a planner row grouped by month: 31 days */
const MONTH_ROW_MS = 31 * DAY_MS;

/**
 * Horizontal position of a time in a planner row, in percent of the row (not rounded)
 *
 * Times at or before the start give 0, at or after the end 100.  Grouped by month the row is
 * always 31 days long, so shorter months end before 100.  Otherwise the position is linear over
 * the range, hours of the working day are not weighted differently.
 *
 * With the weekend hidden, every Saturday and Sunday of the range takes no space: a time on a
 * weekend day sits where that day starts, which is also where the next weekday starts.  Weekend
 * days are matched to the time by day and month, not year.
 *
 * @param time user time
 * @param start first moment of the row, user time
 * @param end last moment of the row, user time
 */
export function plannerTimeToPosition(time : Date, start : Date, end : Date, settings : PlannerScaleSettings = {}) : number
{
	if(time <= start)
	{
		return 0;
	}
	if(time >= end)
	{
		return 100;
	}
	if(settings.groupBy === 'month')
	{
		return 100 * (time.getTime() - start.getTime()) / MONTH_ROW_MS;
	}

	let weekend_count = 0;
	let weekend_before = 0;
	let partial_weekend = 0;
	if(!settings.showWeekend)
	{
		let counter = new Date(start.getTime());
		do
		{
			if(isWeekend(counter))
			{
				if(counter.getUTCDate() === time.getUTCDate() && counter.getUTCMonth() === time.getUTCMonth())
				{
					partial_weekend += (time.getUTCHours() * 60 + time.getUTCMinutes()) * 60 * 1000;
				}
				else if(counter < time)
				{
					weekend_before++;
				}
				weekend_count++;
			}
			counter = addDays(counter, 1);
		}
		while(counter < end);
		weekend_before *= DAY_MS;
		weekend_count *= DAY_MS;
	}
	return 100 * (time.getTime() - start.getTime() - weekend_before - partial_weekend) /
		(end.getTime() - start.getTime() - weekend_count);
}

/**
 * The time at a horizontal position of the planner, rounded to the interval
 *
 * - Grouped by month: the row is 31 days long from the row's start.
 * - Weekend hidden and a day scale shown (more than 3 and fewer than 60 days): the visible days
 *   share the width equally; the position picks the day and the time within it.
 * - Otherwise linear over the whole range, weekend included even when hidden.
 *
 * The result is the start's date and hour with the minutes set to the rounded number of minutes
 * from it (so the start's own minutes are replaced, not added to).  Positions past the end count
 * as the end.
 *
 * @param fraction position as a fraction of the row's width (0 = left edge, 1 = right edge)
 * @param start first moment of the range (grouped by month: of the row), user time
 * @param end last moment of the range, user time
 * @param interval minutes to round to
 * @return a new Date, or false for a position left of the row (and, weekend hidden, when there
 *	is no visible day)
 */
export function plannerTimeFromPosition(fraction : number, start : Date, end : Date, interval : number, settings : PlannerScaleSettings = {}) : Date | false
{
	const rel_x = Math.min(fraction, 1);
	let rel_time : number;
	let date : Date;
	const days = plannerDayCount(start, end);

	if(settings.groupBy === 'month')
	{
		rel_time = MONTH_ROW_MS / 1000 * rel_x;
		date = new Date(start.getTime());
	}
	else if(!settings.showWeekend && days > 3 && days < 60)
	{
		const visible = plannerDayCells(start, days, false);
		if(!visible.length || rel_x < 0)
		{
			return false;
		}
		const index = Math.min(Math.floor(rel_x * visible.length), visible.length - 1);
		date = new Date(visible[index].getTime());
		const minutes = (rel_x * visible.length - index) * DAY_MINUTES;
		date.setUTCMinutes(Math.round(minutes / interval) * interval);
		return date;
	}
	else
	{
		rel_time = (end.getTime() - start.getTime()) * rel_x / 1000;
		date = new Date(start.getTime());
	}
	if(rel_time < 0)
	{
		return false;
	}
	date.setUTCMinutes(Math.round(rel_time / (60 * interval)) * interval);
	return date;
}

/**
 * Number of days of a planner range: calendar days from the start's day to the end's day,
 * both included
 */
export function plannerDayCount(start : Date, end : Date) : number
{
	return Math.round((startOfDay(end).getTime() - startOfDay(start).getTime()) / DAY_MS) + 1;
}

/** A header scale of the planner */
export type PlannerScale = 'months' | 'weeks' | 'days' | 'hours' | 'day_of_month';

/**
 * Which header scales the planner shows for a range, and which of them are also drawn as lines
 * in the grid behind the rows
 *
 * Grouped by month: the day of month scale only, nothing in the grid.  Otherwise: months from 6
 * days, weeks below 120 days, days below 60, hours up to 7; the grid gets weeks, days and hours.
 *
 * @param groupBy how rows are grouped
 * @param days number of days of the range, see plannerDayCount()
 */
export function plannerScales(groupBy : PlannerGroupBy, days : number) : { headers : PlannerScale[], grid : PlannerScale[] }
{
	if(groupBy === 'month')
	{
		return {headers: ['day_of_month'], grid: []};
	}
	const headers : PlannerScale[] = [];
	if(days >= 6)
	{
		headers.push('months');
	}
	if(days < 120)
	{
		headers.push('weeks');
	}
	if(days < 60)
	{
		headers.push('days');
	}
	if(days <= 7)
	{
		headers.push('hours');
	}
	return {headers, grid: headers.filter(scale => scale !== 'months')};
}

/**
 * One cell of a planner header scale, positioned in percent of the row width
 */
export interface PlannerCell
{
	/** What the cell stands for: the 1st of the month, the first day of the week, the hour */
	date : Date;
	left : number;
	width : number;
}

/**
 * The month scale: one cell per month the range touches
 *
 * Each day is 100 / days wide.  A month shorter than 5 days in the range usually gets no title,
 * one longer than 10 days also shows the year; that is left to the caller, `days` says how many
 * days of the month are in the range.
 *
 * @param start first day of the range, user time 00:00
 * @param days number of days, see plannerDayCount()
 */
export function plannerMonthCells(start : Date, days : number) : (PlannerCell & { days : number })[]
{
	const cells : (PlannerCell & { days : number })[] = [];
	const day_width = 100 / days;
	let t = new Date(start.getTime());
	let left = 0;
	for(let i = 0; i < days;)
	{
		const last = Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0);
		let days_in_month = 1 + (last - t.getTime()) / DAY_MS;
		if(days_in_month <= 0)
		{
			break;
		}
		if(i + days_in_month > days)
		{
			days_in_month = days - i;
		}
		cells.push({
			date: new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 1)),
			left,
			width: day_width * days_in_month,
			days: days_in_month
		});
		left += days_in_month * day_width;
		i += days_in_month;
		t = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 1));
	}
	return cells;
}

/**
 * The week scale: one cell per week the range touches
 *
 * Each day is 100 / days wide.  A week with only one day in the range gets no cell (unless the
 * range is a single day), but its space stays empty: the next cell starts after it.  For ranges
 * of up to 7 days the first week cell is as wide as the range.
 *
 * @param start first day of the range, user time 00:00
 * @param days number of days, see plannerDayCount()
 * @param weekStart first day of the week
 * @return cells with the first day of their week as date (00:00) and its week number
 */
export function plannerWeekCells(start : Date, days : number, weekStart : WeekStart | string) : (PlannerCell & { week : number })[]
{
	const cells : (PlannerCell & { week : number })[] = [];
	const week_end = endOfWeek(start, weekStart);
	let days_in_week = Math.floor((week_end.getTime() - start.getTime()) / DAY_MS + 1);
	let week_width = 100 / days * (days <= 7 ? days : days_in_week);
	let t = new Date(start.getTime());
	for(let left = 0, i = 0; i < days; t = addDays(t, 7), left += week_width)
	{
		if(days - i < 7)
		{
			days_in_week = days - i;
		}
		week_width = 100 / days * Math.min(days, days_in_week);
		if(days_in_week > 1 || days == 1)
		{
			cells.push({
				date: startOfDay(startOfWeek(t, weekStart)),
				left,
				width: week_width,
				week: weekNumber(t, weekStart)
			});
		}
		i += days_in_week;
		if(days_in_week != 7)
		{
			t = addDays(t, -(7 - days_in_week));
			days_in_week = 7;
		}
	}
	return cells;
}

/**
 * The day scale: the days of the range, without Saturdays and Sundays when the weekend is hidden
 *
 * The cells share the width equally, so no position is given.
 *
 * @param start first day of the range, user time
 * @param days number of days, see plannerDayCount()
 * @param showWeekend false to leave out Saturdays and Sundays
 * @return new Dates, one per day shown, with the time of day of start
 */
export function plannerDayCells(start : Date, days : number, showWeekend : boolean) : Date[]
{
	const cells : Date[] = [];
	for(let i = 0; i < days; i++)
	{
		const day = addDays(start, i);
		if(showWeekend || !isWeekend(day))
		{
			cells.push(day);
		}
	}
	return cells;
}

/**
 * The hour scale, for ranges of up to 7 days
 *
 * Each cell spans the largest of 1, 2, 3, 4, 6, 8 and 12 hours that is not more than the number
 * of days, so there are 24 cells for 1 to 4 days and 6 days, 30 for 5 and 28 for 7.  Each cell is
 * 100 / (days x 24) x its hours wide.
 *
 * With the weekend hidden the scale is not compacted: by default cells keep the positions they
 * have with the weekend shown, and the first cell that would fall on a Saturday or Sunday ends the
 * scale, so nothing after a weekend is shown (Friday to Monday gives Friday's cells only).  With
 * compactWeekend the weekend cells are left out, the cells after them move left, and every cell
 * is 100 / (visible days x 24) x its hours wide, which matches plannerTimeToPosition().
 *
 * @param start first day of the range, user time 00:00
 * @param days number of days, see plannerDayCount()
 * @param showWeekend false to hide Saturdays and Sundays
 * @param compactWeekend with the weekend hidden: leave its cells out and close the gap
 * @return cells with the hour they start at as date, and the hours they span
 */
export function plannerHourCells(start : Date, days : number, showWeekend : boolean = true, compactWeekend : boolean = false) :
	(PlannerCell & { hours : number })[]
{
	const divisors = [1, 2, 3, 4, 6, 8, 12];
	let decr = 1;
	for(const divisor of divisors)
	{
		if(divisor > days)
		{
			break;
		}
		decr = divisor;
	}
	const hours = days * 24;
	const cells : (PlannerCell & { hours : number })[] = [];

	if(!showWeekend && compactWeekend)
	{
		const visible_days = plannerDayCells(start, days, false).length;
		const cell_width = 100 / (visible_days * 24) * decr;
		let left = 0;
		for(let i = 0; i < hours; i += decr)
		{
			const t = new Date(start.getTime() + i * 3600 * 1000);
			if(isWeekend(t))
			{
				continue;
			}
			cells.push({date: t, left, width: cell_width, hours: decr});
			left += cell_width;
		}
		return cells;
	}

	const cell_width = 100 / hours * decr;
	for(let i = 0; i < hours; i += decr)
	{
		const t = new Date(start.getTime() + i * 3600 * 1000);
		if(!showWeekend && isWeekend(t))
		{
			break;
		}
		cells.push({date: t, left: i / decr * cell_width, width: cell_width, hours: decr});
	}
	return cells;
}

/**
 * The day of month scale of the planner grouped by month: 31 cells, numbered 1 to 31, each 3.23%
 * wide whatever the month
 *
 * @return cells with the day number, and left / width in percent
 */
export function plannerDayOfMonthCells() : { day : number, left : number, width : number }[]
{
	const width = 3.23;
	const cells : { day : number, left : number, width : number }[] = [];
	for(let i = 0, left = 0; i < 31; left += width, ++i)
	{
		cells.push({day: i + 1, left, width});
	}
	return cells;
}
