/*
 * Egroupware
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @link https://www.egroupware.org
 */

/**
 * Date values of the calendar: reading the forms event records carry, and the day helpers every
 * layout shares.
 *
 * Dates are "user time as UTC": 09:00 for the user is 09:00Z, whatever the timezone of the user or
 * of the browser, so only the UTC fields of a Date are read.  Nothing here reads the clock or a
 * global: a value relative to "now" needs the caller's now.
 */

/** Milliseconds in one day of user time */
export const DAY_MS = 24 * 3600 * 1000;

/** Minutes in one day of user time */
export const DAY_MINUTES = 24 * 60;

/** English names of the months, January first: the keys of their translations */
export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
	"October", "November", "December"];

/** English names of the days, Sunday first (as Date.getUTCDay() counts): the keys of their translations */
export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * Short English names of the days, Sunday first: the first three letters of DAY_NAMES, the keys
 * of the translations of the short names
 */
export const SHORT_DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * A date as event records carry it: a Date, a Ymd string, an ISO string, a Unix timestamp in
 * seconds (number or string of digits), or an object with a `date` field holding one of these
 */
export type CalendarDateValue = Date | string | number | { date : any };

/** ISO 8601 date and time, optionally with milliseconds and a zone (Z or an offset) */
const ISO_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{3})?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * Turn a date value of an event record into a Date
 *
 * - null, undefined, "" and 0 give undefined
 * - a Date gives a copy
 * - "Ymd" (8 characters, e.g. "20261215") gives 00:00 of that day
 * - an ISO timestamp ("2026-12-15T09:00:00Z", also with milliseconds or an offset) gives that
 *   moment; without a zone it is read as UTC, ie. as user time
 * - a number, or a string of digits, is a Unix timestamp in seconds
 * - an object with a `date` field is converted from that field
 * - any other object with valueOf() is returned as it is
 * - a string starting with + or - is that many seconds after (before) `now`; without `now` such a
 *   value throws a RangeError instead of reading the clock
 * - any other string gives an invalid Date
 *
 * @param value
 * @param now the time "+n" / "-n" values count from, user time
 */
export function parseEventDate(value : any, now? : Date) : Date | undefined
{
	if(value === null || value === "" || value === undefined || value === 0)
	{
		return undefined;
	}
	if(value instanceof Date)
	{
		return new Date(value.getTime());
	}
	if(typeof value === "string" && value.length == 8)
	{
		return new Date(Date.UTC(parseInt(value.substring(0, 4)), parseInt(value.substring(4, 6)) - 1, parseInt(value.substring(6, 8))));
	}
	if(typeof value == 'string')
	{
		const iso = value.match(ISO_DATE_TIME);
		if(iso)
		{
			return new Date(iso[7] ? value : value + 'Z');
		}
	}
	if(typeof value == 'number' || typeof value == 'string' && !isNaN(<any>value) && value[0] != '+' && value[0] != '-')
	{
		return new Date((typeof value == "number" ? value : parseInt(value)) * 1000);
	}
	if(typeof value == 'object' && typeof value.date !== "undefined")
	{
		return parseEventDate(value.date, now);
	}
	if(typeof value == 'object' && typeof value.valueOf !== "undefined")
	{
		return value;
	}
	if(typeof value == 'string' && (value[0] == '+' || value[0] == '-'))
	{
		if(!now)
		{
			throw new RangeError('A relative date value ("' + value + '") needs the time it counts from');
		}
		return new Date(now.getTime() + 1000 * parseInt(value));
	}
	return new Date(NaN);
}

/**
 * A date value as a new Date for date arithmetic: parseEventDate(), with values it gives nothing
 * for (null, undefined, "", 0) as an invalid Date, and an object it returns as it is turned into a
 * Date from its valueOf()
 */
export function toEventDate(value : any) : Date
{
	return new Date(Number(parseEventDate(value) ?? NaN));
}

/**
 * Format a date as event records carry their start and end: "YYYY-MM-DDTHH:MM:SSZ" of its UTC
 * fields (eg. "2026-12-15T09:00:00Z"), without milliseconds
 */
export function eventDateString(date : Date) : string
{
	return date.toISOString().substring(0, 19) + 'Z';
}

/**
 * Format a date as Ymd (eg. "20261215"), from its UTC fields
 *
 * This is the form day columns and the per-day event lists are keyed by.
 */
export function ymd(date : Date) : string
{
	return String(date.getUTCFullYear()).padStart(4, '0') +
		String(date.getUTCMonth() + 1).padStart(2, '0') +
		String(date.getUTCDate()).padStart(2, '0');
}

/**
 * Midnight of a date's day, user time (UTC), as a new Date; an invalid Date gives an invalid Date
 */
export function startOfDay(date : Date) : Date
{
	return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/**
 * The last second (23:59:59) of a date's day, user time (UTC), as a new Date; an invalid Date
 * gives an invalid Date
 */
export function endOfDay(date : Date) : Date
{
	return new Date(startOfDay(date).getTime() + DAY_MS - 1000);
}

/**
 * True for Saturday and Sunday (UTC day of week)
 */
export function isWeekend(date : Date) : boolean
{
	const day = date.getUTCDay();
	return day === 0 || day === 6;
}
