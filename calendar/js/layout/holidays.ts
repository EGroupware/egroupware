/*
 * Egroupware
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @link https://www.egroupware.org
 */

/**
 * What a holiday entry means: egw.holidays(year) gives, per day (Ymd), a list of entries; an entry
 * with a birthyear is a birthday, any other a holiday.  These functions tell the two apart, split
 * one day's list, and read whether the user shows holidays and birthdays as events.
 *
 * Plain functions over the entries; holidaysAsEvents() reads its preference from the egw object it
 * is given.  No function changes the entries or lists it is given.
 */

/** A holiday or birthday of a day, as egw.holidays() gives it */
export interface Holiday
{
	name : string;
	/** Set for a birthday */
	birthyear? : number | string;
}

/** Holidays and birthdays by day (Ymd), as egw.holidays() gives them */
export type HolidaysByDay = { [day : string] : Holiday[] };

/**
 * Is the entry a birthday?  Yes when its birthyear is set to anything, including 0 or ""; only an
 * entry without a birthyear is a holiday.
 *
 * @param entry
 */
export function isBirthday(entry : Holiday) : boolean
{
	return typeof entry.birthyear !== "undefined";
}

/**
 * One day's list split into holidays and birthdays, each in the list's order, and the names of all
 * entries in the list's order.  null or undefined counts as an empty list.
 *
 * @param list
 */
export function dayHolidays(list : Holiday[] | null | undefined) : { holidays : Holiday[], birthdays : Holiday[], names : string[] }
{
	const holidays : Holiday[] = [];
	const birthdays : Holiday[] = [];
	const names : string[] = [];
	for(const entry of list ?? [])
	{
		(isBirthday(entry) ? birthdays : holidays).push(entry);
		names.push(entry.name);
	}
	return {holidays, birthdays, names};
}

/**
 * Whether holidays and birthdays are shown as events, from the calendar preference
 * birthdays_as_events: a comma separated string or a list containing "holiday" and/or
 * "birthday"; true means holidays only.  On mobile both are always shown as events.
 *
 * @param egw the egw object to read the preference from
 * @param mobile
 */
export function holidaysAsEvents(egw : any, mobile = false) : { holidays : boolean, birthdays : boolean }
{
	const pref = egw?.preference?.("birthdays_as_events", "calendar");
	const list = typeof pref === "string" ? pref.split(",") : (Array.isArray(pref) ? pref : []);
	return {
		holidays: mobile || pref === true || list.includes("holiday"),
		birthdays: mobile || list.includes("birthday")
	};
}
