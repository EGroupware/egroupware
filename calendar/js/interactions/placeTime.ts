/*
 * EGroupware calendar: time within a place of a view, for the interaction controllers
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import {DAY_MINUTES} from "../layout/dates";
import {dayTimeFromPosition} from "../layout/timeScale";

/**
 * A place of a view where events are placed by time: a day column (one day, time running down)
 * or a planner row (its range, time running along it).  Times are minutes from the place's
 * `date`.  A day column has none of the optional members; a planner row has them all.
 */
export interface CalendarPlace extends HTMLElement
{
	/** Start of the place, midnight */
	date : Date | null;
	/** Owners of the place */
	owner : string[];

	/** Minutes from `date` at a point (client coordinates), not rounded; null before layout */
	minuteAt(clientY : number, clientX? : number) : number | null;

	/** Round a time from minuteAt() to the start of its slot */
	snapMinute?(minute : number) : number;

	/** Length of the place in minutes (a day column: one day) */
	maxMinute? : number;

	/** Show an event of the place with another end while it is resized; null shows its own */
	showResizeEnd?(event : HTMLElement, end : number | null) : void;
}

/** Tags of the elements that are places */
export const PLACE_TAGS = ["calendar-daycol", "calendar-planner_row"];

/**
 * The start of the slot a time is in: the place's own rounding, else the time slot of the day
 */
export function snapPlaceMinute(place : CalendarPlace, minute : number, granularity : number) : number
{
	return typeof place?.snapMinute === "function" ? place.snapMinute(minute) : dayTimeFromPosition(minute, granularity, granularity);
}

/**
 * Length of a place in minutes: one day, unless it says otherwise
 */
export function placeMinutes(place : CalendarPlace | null | undefined) : number
{
	return typeof place?.maxMinute === "number" && place.maxMinute > 0 ? place.maxMinute : DAY_MINUTES;
}

/**
 * Show an event of a place with another end (minutes from the place's start), or with its own
 * (null): the place's own way, else `--resize-end`
 */
export function showResizeEnd(place : CalendarPlace | null | undefined, event : HTMLElement, end : number | null)
{
	if(typeof place?.showResizeEnd === "function")
	{
		place.showResizeEnd(event, end);
	}
	else if(end === null)
	{
		event.style.removeProperty("--resize-end");
	}
	else
	{
		event.style.setProperty("--resize-end", String(end));
	}
}
