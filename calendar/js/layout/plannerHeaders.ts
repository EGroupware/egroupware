/**
 * EGroupware calendar: the header scales of the planner, and time along a planner row
 *
 * The header shows months, weeks, days and hours of the range (which of them, see plannerScales()),
 * or for the yearly planner (grouped by month) the first and last month of the range and the days
 * of the month 1 - 31.
 * Each scale is a row of cells; a cell spans a number of the scale's equal units (days, or hours
 * for the hour scale), so the scales line up with each other and with the events of the rows,
 * which are placed by plannerTimeToPosition().  With the weekend hidden, Saturdays and Sundays
 * take no units.
 *
 * Dates are "user time as UTC": the UTC fields of a Date are the user's wall clock.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {DAY_MINUTES, DAY_MS, DAY_NAMES, isWeekend, MONTH_NAMES, SHORT_DAY_NAMES, startOfDay, ymd} from "./dates";
import {
	plannerDayCells,
	plannerDayCount,
	plannerHourCells,
	PlannerScale,
	plannerScales,
	plannerTimeToPosition,
	plannerWeekCells,
	WeekStart
} from "./timeScale";
import {PlannerGrouping} from "./plannerGroups";
import {dayHolidays, Holiday} from "./holidays";

/** What clicking a header cell asks for */
export interface PlannerHeaderChange
{
	/** The range to show around the date: that day, its week or its month */
	plannerView? : "day" | "week" | "month";
	/** The yearly planner (grouped by month) */
	sortby? : PlannerGrouping;
	/** The day to show */
	date : Date;
}

/** One cell of a header scale */
export interface PlannerHeaderCell
{
	/** Number of the scale's units the cell spans */
	span : number;
	/** The text; a day of a long range has two lines, joined by "\n" */
	label : string;
	/** Clicking the text asks for this; null: not clickable */
	change : PlannerHeaderChange | null;
	/** Months: the year after the month's name, clicking it asks for the yearly planner */
	year? : { label : string, change : PlannerHeaderChange };
	/** What the cell stands for: the 1st of the month, the first day of the week, the day, the hour */
	date? : Date;
	/** Days: today, Saturday or Sunday, a holiday, a birthday (with icon: few days shown) */
	today? : boolean;
	weekend? : boolean;
	holiday? : boolean;
	birthday? : boolean;
	birthdayIcon? : boolean;
	/** Days: names of the holidays and birthdays, for the tooltip */
	title? : string;
}

/** One header scale */
export interface PlannerHeaderScale
{
	kind : PlannerScale | "title";
	/** Number of equal units the scale is divided into */
	units : number;
	cells : PlannerHeaderCell[];
	/** Also drawn as lines behind the rows */
	grid : boolean;
}

/** What the header needs to know */
export interface PlannerHeaderSettings
{
	/** First and last day of the range (any time of the day) */
	start : Date;
	end : Date;
	grouping : PlannerGrouping;
	showWeekend : boolean;
	/** First day of the week */
	weekStart : WeekStart | string;
	/** Hours as "01am" instead of "01" */
	twelveHour? : boolean;
	/** Today, midnight */
	today : Date;
	/** Holidays and birthdays of a day (Ymd) */
	holidays? : (day : string) => Holiday[];
}

/** Days from start counting toward units: all, or without Saturday and Sunday */
function unitDays(start : Date, days : number, showWeekend : boolean) : number
{
	return plannerDayCells(start, days, showWeekend).length;
}

/**
 * The header scales of a planner range
 *
 * @param settings
 * @param egw translates the names of months and days and "Week"
 */
export function plannerHeaderScales(settings : PlannerHeaderSettings, egw : any) : PlannerHeaderScale[]
{
	const start = startOfDay(settings.start);
	const end = startOfDay(settings.end ?? settings.start);
	if(settings.grouping === "month")
	{
		const title = egw.lang(MONTH_NAMES[start.getUTCMonth()]) + " " + start.getUTCFullYear() + " - " +
			egw.lang(MONTH_NAMES[end.getUTCMonth()]) + " " + end.getUTCFullYear();
		return [
			{kind: "title", units: 1, grid: false, cells: [{span: 1, label: title, change: null}]},
			{
				kind: "day_of_month", units: 31, grid: false,
				cells: Array.from({length: 31}, (_, i) => ({span: 1, label: String(i + 1), change: null}))
			}
		];
	}
	const days = plannerDayCount(start, end);
	// With the weekend hidden but every day a weekend day, the weekend is shown after all
	const showWeekend = settings.showWeekend || unitDays(start, days, false) === 0;
	const scales = plannerScales(settings.grouping, days);
	return scales.headers.map(kind =>
	{
		const grid = scales.grid.includes(kind);
		switch(kind)
		{
			case "months":
				return {kind, grid, units: unitDays(start, days, showWeekend), cells: monthCells(start, days, showWeekend, egw)};
			case "weeks":
				return {kind, grid, units: unitDays(start, days, showWeekend), cells: weekCells(start, days, showWeekend, egw, settings)};
			case "days":
			{
				const cells = dayCells(start, days, showWeekend, egw, settings);
				return {kind, grid, units: cells.length, cells};
			}
			case "hours":
			{
				const cells = hourCells(start, days, showWeekend, settings);
				return {kind, grid, units: cells.length, cells};
			}
		}
		return {kind, grid, units: 1, cells: []};
	});
}

/**
 * Months: one cell per month the range touches, spanning its days in the range.  The name of a
 * month with more than 10 days in the range is followed by the year, one with fewer than 5 days
 * has no text.
 */
function monthCells(start : Date, days : number, showWeekend : boolean, egw : any) : PlannerHeaderCell[]
{
	const cells : PlannerHeaderCell[] = [];
	let day = 0;
	while(day < days)
	{
		const first = new Date(start.getTime() + day * DAY_MS);
		const nextMonth = Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1);
		const inRange = Math.min(Math.round((nextMonth - first.getTime()) / DAY_MS), days - day);
		const monthStart = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1));
		const cell : PlannerHeaderCell = {
			span: unitDays(first, inRange, showWeekend),
			label: inRange < 5 ? "" : egw.lang(MONTH_NAMES[first.getUTCMonth()]),
			change: {plannerView: "month", date: monthStart},
			date: monthStart
		};
		if(inRange > 10)
		{
			cell.year = {label: String(first.getUTCFullYear()), change: {sortby: "month", date: new Date(monthStart.getTime())}};
		}
		cells.push(cell);
		day += inRange;
	}
	return cells.filter(cell => cell.span > 0);
}

/**
 * Weeks: one cell per week the range touches, "Week N", spanning its days in the range; a week
 * with only one day in the range keeps its place but has no text (unless the range is one day).
 */
function weekCells(start : Date, days : number, showWeekend : boolean, egw : any, settings : PlannerHeaderSettings) : PlannerHeaderCell[]
{
	const cells : PlannerHeaderCell[] = [];
	const weeks = plannerWeekCells(start, days, settings.weekStart);
	let day = 0;
	for(const week of weeks)
	{
		const from = Math.round(week.left / 100 * days);
		const length = Math.round(week.width / 100 * days);
		if(from > day)
		{
			// A one day stub before this week: no text
			cells.push({span: unitDays(new Date(start.getTime() + day * DAY_MS), from - day, showWeekend), label: "", change: null});
		}
		cells.push({
			span: unitDays(new Date(start.getTime() + from * DAY_MS), length, showWeekend),
			label: egw.lang("Week") + " " + week.week,
			change: {plannerView: "week", date: new Date(week.date.getTime())},
			date: new Date(week.date.getTime())
		});
		day = from + length;
	}
	if(day < days)
	{
		cells.push({span: unitDays(new Date(start.getTime() + day * DAY_MS), days - day, showWeekend), label: "", change: null});
	}
	return cells.filter(cell => cell.span > 0);
}

/**
 * Days: one cell per day shown.  Up to 3 days "Wednesday, 16. December", up to 7 "Wednesday 16",
 * more "We" and "16" on two lines.  Today, weekends, holidays and birthdays are marked (a
 * birthday with an icon when at most 21 days are shown), the names of holidays and birthdays are
 * the tooltip.
 */
function dayCells(start : Date, days : number, showWeekend : boolean, egw : any, settings : PlannerHeaderSettings) : PlannerHeaderCell[]
{
	const today = ymd(settings.today);
	return plannerDayCells(start, days, showWeekend).map(date =>
	{
		const name = egw.lang(DAY_NAMES[date.getUTCDay()]);
		const day = date.getUTCDate();
		let label : string;
		if(days <= 3)
		{
			label = name + ", " + day + ". " + egw.lang(MONTH_NAMES[date.getUTCMonth()]);
		}
		else if(days <= 7)
		{
			label = name + " " + day;
		}
		else
		{
			label = egw.lang(SHORT_DAY_NAMES[date.getUTCDay()]).substring(0, 2) + "\n" + day;
		}
		const list = dayHolidays(settings.holidays?.(ymd(date)));
		const birthday = list.birthdays.length > 0;
		return {
			span: 1,
			label,
			change: {plannerView: "day", date: new Date(date.getTime())},
			date: new Date(date.getTime()),
			today: ymd(date) === today,
			weekend: isWeekend(date),
			holiday: list.holidays.length > 0,
			birthday,
			birthdayIcon: birthday && days <= 21,
			title: list.names.join(",")
		};
	});
}

/**
 * Hours, for up to 7 days: cells of 1, 2, 3, 4, 6, 8 or 12 hours (see plannerHourCells()), "09"
 * or "09am"; with the weekend hidden the weekend's hours are left out.
 */
function hourCells(start : Date, days : number, showWeekend : boolean, settings : PlannerHeaderSettings) : PlannerHeaderCell[]
{
	return plannerHourCells(start, days, showWeekend, true).map(cell =>
	{
		const hour = cell.date.getUTCHours();
		const label = settings.twelveHour ?
					  String(hour % 12 || 12).padStart(2, "0") + (hour < 12 ? "am" : "pm") :
					  String(hour).padStart(2, "0");
		return {
			span: 1,
			label,
			change: {plannerView: "day", date: startOfDay(cell.date)},
			date: new Date(cell.date.getTime())
		};
	});
}

/* ------------------------------------------------------------------------------------------- */
/* Time along a row                                                                            */
/* ------------------------------------------------------------------------------------------- */

/** How a row maps time to positions */
export interface PlannerAxis
{
	/** First and last moment of the row */
	start : Date;
	end : Date;
	grouping : PlannerGrouping;
	showWeekend : boolean;
}

/** Length of a row grouped by month: 31 days */
const MONTH_ROW_MS = 31 * DAY_MS;

/** Saturdays and Sundays take no space in the row */
function hidesWeekend(axis : PlannerAxis) : boolean
{
	if(axis.grouping === "month" || axis.showWeekend)
	{
		return false;
	}
	return plannerDayCells(startOfDay(axis.start), plannerDayCount(axis.start, axis.end), false).length > 0;
}

/**
 * Position of a time in a row, in percent of the row (see plannerTimeToPosition())
 */
export function plannerPosition(time : Date, axis : PlannerAxis) : number
{
	return plannerTimeToPosition(time, axis.start, axis.end, {
		groupBy: axis.grouping === "month" ? "month" : axis.grouping,
		showWeekend: !hidesWeekend(axis)
	});
}

/**
 * The time at a position of a row, the inverse of plannerPosition(): not rounded, within the row.
 *
 * - Grouped by month: 31 days from the row's start; positions after the month's end give its end.
 * - Weekend hidden: the days shown share the row equally; the position picks the day and the
 *   time within it.
 * - Otherwise linear over the row.
 *
 * @param fraction position as a fraction of the row's width (0 = left edge, 1 = right edge)
 * @return minutes from the row's start
 */
export function plannerMinuteAt(fraction : number, axis : PlannerAxis) : number
{
	const f = Math.min(Math.max(fraction, 0), 1);
	const length = (axis.end.getTime() - axis.start.getTime()) / 60000;
	if(axis.grouping === "month")
	{
		return Math.min(f * MONTH_ROW_MS / 60000, length);
	}
	if(hidesWeekend(axis))
	{
		const visible = plannerDayCells(startOfDay(axis.start), plannerDayCount(axis.start, axis.end), false);
		const index = Math.min(Math.floor(f * visible.length), visible.length - 1);
		const minutes = (f * visible.length - index) * DAY_MINUTES;
		return Math.min((visible[index].getTime() - axis.start.getTime()) / 60000 + minutes, length);
	}
	return f * length;
}
