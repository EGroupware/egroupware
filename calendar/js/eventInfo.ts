/**
 * What a calendar event shows and decides, computed from its record
 *
 * Plain functions over one event record, as the calendar keeps it in the data cache under
 * calendar::<row_id>, plus explicit settings.  Nothing here touches the DOM, a widget or the global
 * egw object: functions that translate or look up an application's icon do so with the egw object
 * passed to them (as `egw`, only its lang() and link_get_registry() are used).  Time and date
 * formatting is passed in as the date widget's formatTime() / formatDate(), so this module does not
 * load the widget; the current user and the category options are passed in, too.  No function
 * writes into the record it is given; where a changed record is the result, a new object is
 * returned.
 *
 * Times in records are "user time as UTC": 09:00 for the user is 09:00Z, whatever the timezone of
 * the browser, so all date arithmetic here uses the UTC getters.
 *
 * What an event shows can depend on the day it is shown in: a day column shows the part of a
 * longer event that falls on its day.  That part is a DayPlacement, as dayLanes() returns it for
 * each event, and is passed to the functions that need it as their last argument.  Without one
 * they use eventPlacement(), the event as a whole.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {DayPlacement, isMidnightTo2359, isWholeDayOnTop} from "./layout/dayLanes";
import {parseEventDate, ymd} from "./layout/dates";
import type {SelectOption} from "../../api/js/etemplate/Et2Select/FindSelectOptions";

export {parseEventDate} from "./layout/dates";
export type {DayPlacement} from "./layout/dayLanes";

/**
 * An event record as the server sends it (calendar_ui::to_client()): a calendar event, or an entry
 * of an integrating application shown in the calendar.  Every field has one type; any field may
 * come from either kind of entry.
 *
 * DateValue is the type of `start` and `end`: a string as sent, a Date in the copy the event
 * display works with (ShownEventRecord, see checkEventValues()).
 */
export interface EventRecord<DateValue extends string | Date = string>
{
	/* Identity */

	/** The entry's id: a calendar event's number, or application name and id of another entry */
	id : string;
	/** "calendar" or the name of the integrating application the entry belongs to */
	app : string;
	/** The entry's id in its application; an occurrence of a series adds ":<start as Unix timestamp>" */
	app_id : string;
	/** The id the entry is shown and cached under: `id`, an occurrence of a series adds ":<start as Unix timestamp>" */
	row_id : string;
	/** Account id of the owner, "" for none */
	owner : string;
	/** Classes of the event box, space separated each with a trailing space (eg. "rowNoEdit "); may be "" */
	class : string;

	/* Time */

	/** Start, user time: a "YYYY-MM-DDTHH:MM:SSZ" string as sent, see DateValue */
	start : DateValue;
	/** End, user time: a "YYYY-MM-DDTHH:MM:SSZ" string as sent, see DateValue */
	end : DateValue;
	/** Day of the start, Ymd */
	date : string;
	/** A whole-day event */
	whole_day : boolean;
	/** Shown in the all-day area above the day; set by the server for some views and by checkEventValues() */
	whole_day_on_top? : boolean;
	/** How the event repeats, 0 when it does not */
	recur_type : number;
	/** Start of the occurrence of a series, as `start` is sent */
	recur_date? : string | null;

	/* Content */

	title : string;
	description : string;
	location : string;
	/** Comma separated category ids, "" for none */
	category : string;
	/** Priority, 3 is high */
	priority : number;

	/* Participants */

	/** Participant uid => status (eg. "A", "U", "A2CHAIR"); an entry without any may carry an empty list */
	participants : { [uid : string] : string };
	/** Names of the participants (HTML) by the name of their type, accounts under "" */
	participant_types : { [type : string] : string[] };

	/* Access */

	/** Does not block the participants' time */
	non_blocking : boolean;
	/** Not marked private by its owner */
	public : boolean;
	/** The user may not see the details */
	is_private : boolean;

	/* Further fields some entries carry */

	/** A holiday or birthday the day column shows as an event, see CalendarDayColumn */
	readonly_holiday? : boolean;
	/** Icons (HTML) an integrating application gives its entry, shown instead of the application's icon */
	icons? : string[] | null;
	/** Alarms by id; an event without any may carry an empty list */
	alarm? : { [id : string] : unknown } | unknown[];
	/** Room of the event's video conference */
	"##videoconference"? : string;

	/** Custom fields ("#name"), fields of integrating applications and any other field */
	[field : string] : unknown;
}

/** An event record as the event display works with it: start and end as Date, see checkEventValues() */
export type ShownEventRecord = EventRecord<Date>;

/** An event record with start and end either as sent or as Date */
export type AnyEventRecord = EventRecord | ShownEventRecord;

/**
 * A select option of the category or owner lists: a select widget's option, with what the
 * calendar's own lists add to it
 */
export interface OptionEntry extends Omit<SelectOption, "children">
{
	children? : OptionEntry[];
	/** Members of a group, list or grouped resource */
	resources? : string[];

	[key : string] : any;
}

/** egw.data uid prefix of calendar events: an event's record is stored under this and its row_id */
export const EVENT_UID_PREFIX = "calendar::";

/** Class for an event every participant has accepted (or that has no participant status) */
export const ALL_ACCEPTED = 'calendar_calEventAllAccepted';
/** Class for an event every participant has answered, at least one not with "accepted" */
export const ALL_ANSWERED = 'calendar_calEventAllAnswered';
/** Class for an event at least one participant has not answered yet */
export const SOME_UNKNOWN = 'calendar_calEventSomeUnknown';

/** Title of the questions asked before a series is edited or split, passed as is (not translated) */
export const SERIES_PROMPT_TITLE = 'This event is part of a series';

/* ------------------------------------------------------------------------------------------- */
/* Dates                                                                                       */
/* ------------------------------------------------------------------------------------------- */

/**
 * The record as the event display works with it: a new object with
 *
 * - `start` and `end` as Date (strings are converted with toDate; Dates are copied)
 * - `whole_day_on_top` for an event from 00:00 to 23:59: the decision of isWholeDayOnTop().
 *   Other events keep the record's own `whole_day_on_top` (left out when the record has none).
 *
 * Minutes and the multi-day flag are not stored in the record: see eventPlacement().
 *
 * start and end must be set; a record without them throws.
 *
 * @param event the record, not changed
 * @param toDate converts start and end, parseEventDate() if not given
 */
export function checkEventValues(event : AnyEventRecord, toDate : (value : string) => Date = parseEventDate) : ShownEventRecord
{
	const toShown = (value : string | Date) : Date => value instanceof Date ? new Date(value.getTime()) : toDate(value);
	const checked : ShownEventRecord = {...event, start: toShown(event.start), end: toShown(event.end)};

	if(isMidnightTo2359(checked.start, checked.end))
	{
		checked.whole_day_on_top = isWholeDayOnTop(event, checked.start, checked.end);
	}
	return checked;
}

/**
 * The placement of an event shown as a whole, outside a day column (eg. in a planner row or a
 * list): the event's own times
 *
 * - `start_m` / `end_m`: the time of day of start and of end, in minutes from their own midnight,
 *   so a multi-day event can end "before" it starts (14:00 - 11:00)
 * - `multiday`: start and end are on different days
 * - `whole_day_on_top`: isWholeDayOnTop()
 *
 * start and end are read as they are in the record (Dates, see checkEventValues()); one that is
 * not a Date gives NaN minutes and no multi-day flag.  Nothing of the record is changed.
 */
export function eventPlacement(event : AnyEventRecord) : DayPlacement
{
	const start : Date = event.start instanceof Date ? event.start : new Date(NaN);
	const end : Date = event.end instanceof Date ? event.end : new Date(NaN);
	const valid = !isNaN(start.getTime()) && !isNaN(end.getTime());
	return {
		start_m: start.getUTCHours() * 60 + start.getUTCMinutes(),
		end_m: end.getUTCHours() * 60 + end.getUTCMinutes(),
		multiday: valid && ymd(start) !== ymd(end),
		whole_day_on_top: isWholeDayOnTop(event, start, end)
	};
}

/* ------------------------------------------------------------------------------------------- */
/* Identity and recurrence                                                                     */
/* ------------------------------------------------------------------------------------------- */

/**
 * The id the event is shown under: `row_id`, or without one `id`, followed by ":<recur_date>" for
 * a recurring event.  The event's element id and action object id are built from it
 * ("event_<id>", "calendar::<id>").
 */
export function eventId(event : AnyEventRecord) : string
{
	return event.row_id ? event.row_id : event.id + (event.recur_type ? ':' + event.recur_date : '');
}

/** The event repeats: its `recur_type` is not 0 */
export function isRecurring(event : AnyEventRecord) : boolean
{
	return !!event?.recur_type;
}

/**
 * An application id split into the entry's id and the occurrence: "300:1797325200" gives
 * {id: "300", recurrence: 1797325200}; an id without a numeric ":<timestamp>" part gives just
 * {id}.  Recurring calendar events carry the occurrence's start (Unix timestamp, seconds) this
 * way; entries of other applications do not.
 */
export function parseAppId(app_id : string) : { id : string, recurrence? : number }
{
	const match = app_id.match(/^(.*):(\d+)$/);
	return match ? {id: match[1], recurrence: parseInt(match[2])} : {id: app_id};
}

/**
 * The event is one occurrence of a series: it repeats and its `row_id` (or `app_id`) carries the
 * occurrence.  An exception moved out of a series is a single event with `reference` set, not an
 * occurrence.
 */
export function isSeriesOccurrence(event : AnyEventRecord) : boolean
{
	return isRecurring(event) && typeof parseAppId(event.row_id || event.app_id).recurrence !== 'undefined';
}

/* ------------------------------------------------------------------------------------------- */
/* Participant status                                                                          */
/* ------------------------------------------------------------------------------------------- */

/**
 * The status letter of a combined participant status: "A2CHAIR" (status, quantity, role) gives
 * "A".  true means unknown and gives "U".  One-letter strings and other values (false, null,
 * undefined, numbers) are returned unchanged.
 */
export function splitStatus(status : any) : any
{
	if(typeof status === 'string' && status.length > 1 && /^.([0-9]*)(.*)$/i.test(status))
	{
		return status[0];
	}
	if(status === true)
	{
		return 'U';
	}
	return status;
}

/**
 * The class for the answers of all participants:
 * SOME_UNKNOWN as soon as one participant has status U, otherwise ALL_ANSWERED if one has any
 * status other than A or "" (entries of applications without a status), otherwise ALL_ACCEPTED.
 *
 * participants is the record's map uid => status.
 */
export function statusClass(participants : EventRecord["participants"]) : string
{
	let status_class = ALL_ACCEPTED;
	for(const id in participants)
	{
		switch(splitStatus(participants[id]))
		{
			case 'A':
			case '':
				break;
			case 'U':
				return SOME_UNKNOWN;
			default:
				status_class = ALL_ANSWERED;
				break;
		}
	}
	return status_class;
}

/**
 * The first character of the given user's own participant status, or undefined when the user is
 * not directly a participant (membership through a group does not count)
 */
export function ownStatus(event : AnyEventRecord, currentUser : string | number) : string | undefined
{
	const status = event.participants[currentUser];
	return status ? status[0] : undefined;
}

/** The given user is a participant and has not answered yet */
export function isUnansweredBy(event : AnyEventRecord, currentUser : string | number) : boolean
{
	return ownStatus(event, currentUser) === 'U';
}

/** Participant counts for the summary line */
export interface ParticipantSummary
{
	/** Number of participants, also those whose status is not counted below */
	total : number;
	/** Counts per status, always in the order A, R, T, U, D; statuses with no participant are left out */
	counts : { status : 'A' | 'R' | 'T' | 'U' | 'D', count : number, label : string }[];
}

const SUMMARY_LABELS = {A: 'accepted', R: 'rejected', T: 'tentative', U: 'unknown', D: 'delegated'};

/**
 * Counts of participants by status, for events with two or more participants (null otherwise).
 * The first character of each status is counted; empty statuses and other letters are in the
 * total only.  `label` is the untranslated name of the status.
 */
export function participantSummary(participants : EventRecord["participants"]) : ParticipantSummary | null
{
	const ids = Object.keys(participants);
	if(ids.length < 2)
	{
		return null;
	}
	const counts = {A: 0, R: 0, T: 0, U: 0, D: 0};
	for(const id of ids)
	{
		const letter = participants[id].substring(0, 1);
		if(letter && Object.prototype.hasOwnProperty.call(counts, letter))
		{
			counts[letter]++;
		}
	}
	return {
		total: ids.length,
		counts: Object.keys(counts).filter(status => counts[status] > 0)
			.map(status => ({status: <any>status, count: counts[status], label: SUMMARY_LABELS[status]}))
	};
}

/**
 * The summary as one line, e.g. "3 Participants: 2 accepted, 1 unknown"; "" for no summary.
 * A summary without counts still gives "<n> Participants: ".
 *
 * @param summary
 * @param egw translates the phrases
 */
export function participantSummaryText(summary : ParticipantSummary | null, egw : any) : string
{
	if(!summary)
	{
		return '';
	}
	return summary.total + ' ' + egw.lang('Participants') + ': ' +
		summary.counts.map(c => c.count + ' ' + egw.lang(c.label)).join(', ');
}

/* ------------------------------------------------------------------------------------------- */
/* Flags, classes, attributes                                                                  */
/* ------------------------------------------------------------------------------------------- */

/** The category ids of an event, from its comma separated `category` */
export function categoryIds(event : AnyEventRecord) : string[]
{
	return event.category ? event.category.split(',') : [];
}

/**
 * The classes of the event box, in this order and without duplicates:
 * calendar_calEvent; the server's classes from `class` (permissions such as rowNoEdit, or
 * calendar_calBirthday...); cat_<id> for each category, unless `category` is empty or '0';
 * calendar_calEventUnknown when the current user has not answered; the status class
 * (statusClass()).
 */
export function eventClasses(event : AnyEventRecord, currentUser : string | number) : string[]
{
	const classes : string[] = [];
	const add = (name : string) =>
	{
		if(name && !classes.includes(name))
		{
			classes.push(name);
		}
	};
	add('calendar_calEvent');
	event.class.split(/\s+/).forEach(add);
	if(event.category && event.category != '0')
	{
		categoryIds(event).forEach(id => add('cat_' + id));
	}
	if(isUnansweredBy(event, currentUser))
	{
		add('calendar_calEventUnknown');
	}
	add(statusClass(event.participants));
	return classes;
}

/**
 * The basic data the event box exposes as data-* attributes, in this order, keys without the
 * "data-" prefix: full_day, id, app (calendar when not set), app_id, start (ISO string), owner,
 * recur_type, resize, priority.  Fields that are null or undefined are left out.
 *
 * resize is "WD" for a whole-day event (also a recurring one), "S" for another recurring event and
 * "" otherwise.
 */
export function dataAttributes(event : ShownEventRecord) : { [name : string] : string }
{
	const pairs : [string, unknown][] = [
		['full_day', event.whole_day],
		['id', event.id],
		['app', event.app || 'calendar'],
		['app_id', event.app_id],
		['start', event.start.toJSON()],
		['owner', event.owner],
		['recur_type', event.recur_type],
		['resize', event.whole_day ? 'WD' : '' + (event.recur_type ? 'S' : '')],
		['priority', event.priority]
	];
	const attributes = {};
	for(const [name, value] of pairs)
	{
		if(value !== null && value !== undefined)
		{
			attributes[name] = '' + value;
		}
	}
	return attributes;
}

/* ------------------------------------------------------------------------------------------- */
/* Text                                                                                        */
/* ------------------------------------------------------------------------------------------- */

/**
 * The time span of an event, from the minutes of its placement:
 *
 * - start_m 0 and end_m 1439 or more: "Whole day".  A day column clips an event to its day
 *   (dayLanes() ends it at 1439 at most), so an event from 00:00 that goes on past midnight shows
 *   "Whole day" in the column of its first day.  Only a placement whose end_m is above 1440
 *   (minutes counted on past the day's end) gives "start - end" without a duration instead.
 * - otherwise "start - end: duration", the duration in hours and minutes as "1h", "1h30", "0h5"
 *   (minutes not padded).  The duration is end_m - start_m, or for a multi-day placement the
 *   difference of the event's start and end.
 *
 * Start and end text are trimmed except the end in the second case.  Values that cannot be
 * computed come out as text: NaN minutes give "NaNh".
 *
 * @param event
 * @param egw translates "Whole day" and "h"
 * @param formatTime time of day in the user's format: the date widget's formatTime()
 * @param placement the part of the event shown, eventPlacement() if not given
 */
export function timespanText(event : ShownEventRecord, egw : any, formatTime : (date : Date) => string, placement : DayPlacement = eventPlacement(event)) : string
{
	const {start_m, end_m, multiday} = placement;
	if(start_m === 0 && end_m >= 24 * 60 - 1)
	{
		if(end_m > 24 * 60)
		{
			return formatTime(event.start).trim() + ' - ' + formatTime(event.end).trim();
		}
		return egw.lang('Whole day');
	}
	const minutes : number = multiday ?
							 (event.end.getTime() - event.start.getTime()) / 60000 :
							 (end_m - start_m);
	const duration = Math.floor(minutes / 60) + egw.lang('h') + (minutes % 60 ? minutes % 60 : '');
	return formatTime(event.start).trim() + ' - ' + formatTime(event.end) + ': ' + duration;
}

/** What the body of the event box shows */
export interface EventBody
{
	/** Compact body (class calendar_calEventBodySmall) showing only the title: whole_day_on_top of the placement */
	small : boolean;
	/** The title, as plain text */
	title : string;
	/** Start time, trimmed; null for a small body */
	startTime : string | null;
	/** The description when it is not blank, as plain text; null otherwise */
	description : string | null;
}

/**
 * The content of the event body
 *
 * @param event
 * @param formatTime time of day in the user's format: the date widget's formatTime()
 * @param placement the part of the event shown, eventPlacement() if not given
 */
export function eventBody(event : ShownEventRecord, formatTime : (date : Date) => string, placement : DayPlacement = eventPlacement(event)) : EventBody
{
	const small = !!placement.whole_day_on_top;
	return {
		small,
		title: event.title,
		startTime: small ? null : formatTime(event.start).trim(),
		description: !small && event.description.trim() ? event.description : null
	};
}

/* ------------------------------------------------------------------------------------------- */
/* Icons                                                                                       */
/* ------------------------------------------------------------------------------------------- */

/**
 * An icon of the event: either an image (name and application for the image function, label as
 * an untranslated phrase), or a piece of HTML the server sent as it is
 */
export type EventIcon = { image : string, app? : string, label : string } | { html : string };

const isNumeric = (value : any) => !isNaN(<any>value);

/**
 * The icons of an event, in display order.
 *
 * An event the user may not see (`is_private`) shows only "private event"; otherwise:
 * the server's own icons (`icons`, a list of HTML; anything else counts as none) or, for an entry of another application, that
 * application's icon (the icon it registers for its entries, egw.link_get_registry(app, "icon"),
 * else "<app>/navbar"; an entry without `app` counts as another application); high priority (priority 3); private flag (not `public`); recurring;
 * single participant (exactly one participant whose id is numeric, a user or group) or multiple
 * participants (any numeric id among several; resources, contacts and e-mail addresses give no
 * icon); alarm (an `alarm` with at least one entry); needs action (the current user has not
 * answered); video conference.
 * Last, for every event, private or not: non blocking.
 *
 * @param event
 * @param egw looks up the icons of other applications
 * @param currentUser account id of the user looking at the event
 */
export function eventIcons(event : AnyEventRecord, egw : any, currentUser : string | number) : EventIcon[]
{
	const icons : EventIcon[] = [];
	if(event.is_private)
	{
		icons.push({image: 'private', app: 'calendar', label: 'private event'});
	}
	else
	{
		// A record may carry something else than the list (a moved InfoLog entry comes back with
		// a text): that is no list of icons
		if(Array.isArray(event.icons))
		{
			event.icons.forEach(html => icons.push({html: html}));
		}
		else if(event.app !== 'calendar')
		{
			icons.push({image: "" + (egw.link_get_registry?.(event.app, "icon") || (event.app + '/navbar')), label: event.app});
		}
		if(event.priority === 3)
		{
			icons.push({image: 'prio_high', app: 'calendar', label: 'high priority'});
		}
		if(!event.public)
		{
			icons.push({image: 'private', app: 'calendar', label: 'private event'});
		}
		if(event.recur_type)
		{
			icons.push({image: 'recur', app: 'calendar', label: 'recurring event'});
		}
		const participant_count = Object.keys(event.participants).length;
		let multiple = false;
		for(const uid in event.participants)
		{
			if(participant_count == 1 && isNumeric(uid))
			{
				icons.push({image: 'single', app: 'calendar', label: 'single participant'});
				break;
			}
			if(isNumeric(uid) && !multiple)
			{
				icons.push({image: 'users', app: 'calendar', label: 'multiple participants'});
				multiple = true;
			}
		}
		if(event.alarm && hasEntries(event.alarm))
		{
			icons.push({image: 'notification_message', label: 'alarm'});
		}
		if(isUnansweredBy(event, currentUser))
		{
			icons.push({image: 'needs-action', app: 'calendar', label: 'Needs action'});
		}
		if(event['##videoconference'])
		{
			icons.push({image: 'videoconference', app: 'calendar', label: 'video conference'});
		}
	}
	if(event.non_blocking)
	{
		icons.push({image: 'nonblocking', app: 'calendar', label: 'non blocking'});
	}
	return icons;
}

/** The object has at least one enumerable property */
function hasEntries(value : any) : boolean
{
	for(const _key in value)
	{
		return true;
	}
	return false;
}

/* ------------------------------------------------------------------------------------------- */
/* Tooltip                                                                                     */
/* ------------------------------------------------------------------------------------------- */

/**
 * A category of the event, as the tooltip shows it: its id as value, its label ("" for a category
 * that is not in the options) and icon
 */
export type CategoryInfo = Pick<OptionEntry, "value" | "label" | "icon">;

/** A video conference to join from the tooltip */
export interface VideoconferenceInfo
{
	room : string;
	id : string;
	app_id : string;
	title : string;
	start : Date;
	end : Date;
}

/** What the tooltip of an event shows, as data */
export interface TooltipInfo
{
	/** Status class (statusClass()) and the server's classes, for the tooltip's own colours and pattern */
	statusClass : string;
	serverClass : string;
	timespan : string;
	icons : EventIcon[];
	/** Plain text; the tooltip activates links in it */
	title : string;
	description : string;
	/**
	 * Single-day placements show "Time: <timespan>" (start and end null), multi-day placements start
	 * and end date with time (timespan null)
	 */
	times : { multiday : boolean, timespan : string | null, start : Date | null, end : Date | null };
	/**
	 * Text after "Location: " (links to be activated), or null when there is neither a location nor
	 * a video conference
	 */
	location : string | null;
	videoconference : VideoconferenceInfo | null;
	/** The video conference follows a line break: the location is not blank */
	videoconferenceOnNewLine : boolean;
	categories : CategoryInfo[];
	/**
	 * Text after "Category: ", or null when the line is not shown: the labels joined with ", ".
	 * Without any category the line is shown with "" (empty).  A single category that is not in the
	 * options hides the line; two or more that are all unknown show it as ", " (one separator less
	 * than there are categories).
	 */
	categoryText : string | null;
	/** Participants grouped by type: accounts (type "") first, then e.g. "Resources"; names are HTML */
	participants : { type : string, names : string[] }[];
	summary : ParticipantSummary | null;
}

/** What the tooltip needs besides the record and the egw object */
export interface TooltipSettings
{
	/** Account id of the user looking at the event */
	currentUser : string | number;
	/** The calendar's categories, a tree of options (children); [] while they are not loaded */
	categories : OptionEntry[];
	/** Time of day in the user's format: the date widget's formatTime() */
	formatTime : (date : Date) => string;
}

/** Find a category option by value, also among children */
function findOption(options : OptionEntry[], value : string) : OptionEntry | undefined
{
	for(const option of options || [])
	{
		if(option.value == value)
		{
			return option;
		}
		const child = option.children && findOption(option.children, value);
		if(child)
		{
			return child;
		}
	}
	return undefined;
}

/**
 * The content of the tooltip of an event; null for an event without `app_id` (such as the
 * placeholder shown while dragging to create an event), which has no tooltip.
 *
 * The record should have been through checkEventValues().
 *
 * @param event
 * @param egw translates the time span and looks up the icons of other applications
 * @param settings
 * @param placement the part of the event shown, eventPlacement() if not given
 */
export function tooltipInfo(event : ShownEventRecord, egw : any, settings : TooltipSettings, placement? : DayPlacement) : TooltipInfo | null
{
	if(!event || !event.app_id)
	{
		return null;
	}
	placement = placement ?? eventPlacement(event);
	const timespan = timespanText(event, egw, settings.formatTime, placement);

	const categories : CategoryInfo[] = categoryIds(event).map(id =>
	{
		const option = findOption(settings.categories, id);
		const info : CategoryInfo = {value: id, label: option?.label || ""};
		if(option?.icon)
		{
			info.icon = option.icon;
		}
		return info;
	});
	let categoryText : string | null = '';
	if(event.category)
	{
		categoryText = categories.map(c => c.label).join(', ') || null;
	}

	const has_location = !!(event.location || event['##videoconference']);
	const videoconference : VideoconferenceInfo | null = event['##videoconference'] ? {
		room: event['##videoconference'],
		id: event.id,
		app_id: event.app_id,
		title: event.title,
		start: event.start,
		end: event.end
	} : null;

	const types = event.participant_types;
	const participants = [];
	if(types[''])
	{
		participants.push({type: '', names: [...types['']]});
	}
	for(const type in types)
	{
		if(type)
		{
			participants.push({type, names: [...types[type]]});
		}
	}

	return {
		statusClass: statusClass(event.participants),
		serverClass: event.class,
		timespan,
		icons: eventIcons(event, egw, settings.currentUser),
		title: event.title,
		description: event.description,
		times: placement.multiday ?
			   {multiday: true, timespan: null, start: parseEventDate(event.start), end: parseEventDate(event.end)} :
			   {multiday: false, timespan, start: null, end: null},
		location: has_location ? event.location : null,
		videoconference,
		videoconferenceOnNewLine: !!videoconference && !!event.location.trim(),
		categories,
		categoryText,
		participants,
		summary: participantSummary(event.participants)
	};
}

/* ------------------------------------------------------------------------------------------- */
/* Questions before editing a series                                                           */
/* ------------------------------------------------------------------------------------------- */

/** A question to show in a dialog */
export interface SeriesPrompt
{
	title : string;
	message : string;
	/** "question" or "warning" message */
	type : 'question' | 'warning';
	/** The buttons, or "ok_cancel" for the dialog's standard OK / Cancel pair */
	buttons : { label : string, id : string, image : string, class? : string, default? : boolean }[] | 'ok_cancel';
}

/** The event's title, or the translated "private" for an event the user may not see */
const promptName = (event : AnyEventRecord, egw : any) => !event.is_private ? event.title : egw.lang('private');

/**
 * The question asked before a recurring event is opened: edit this occurrence as an exception, or
 * the whole series?  null for an event that does not repeat (it is opened as "single" at once).
 * Buttons: exception (default), series, cancel.
 *
 * Only describes the question and shows nothing; recurPrompt() of eventPrompts.ts asks the user.
 *
 * @param event
 * @param egw translates message and buttons
 */
export function recurPromptInfo(event : AnyEventRecord, egw : any) : SeriesPrompt | null
{
	if(!isRecurring(event))
	{
		return null;
	}
	return {
		title: SERIES_PROMPT_TITLE,
		message: promptName(event, egw) + "\n" + egw.lang("Do you want to edit this event as an exception or the whole series?"),
		type: 'question',
		buttons: [
			{label: egw.lang("Edit exception"), id: "exception", class: "ui-priority-primary", default: true, image: 'edit'},
			{label: egw.lang("Edit series"), id: "series", image: 'recur'},
			{label: egw.lang("Cancel"), id: "cancel", image: 'cancel'}
		]
	};
}

/** What to open to edit an event: id and application, and the parameters for the edit view */
export interface EditRequest
{
	id : string;
	app : string;
	params : { [name : string] : any };
}

/**
 * What the answer to the recur prompt opens: "exception" the occurrence as an exception
 * (exception=1), "series" and "single" the event; both with the occurrence's date (start as ISO
 * string, or the start value as it is when it is not a Date).  null for "cancel" or any other
 * answer.  The entry is opened in its own application (`app`, calendar when not set) with its
 * `app_id`.
 *
 * @param event
 * @param button the answer
 * @param extra further parameters for the edit view, copied (not changed)
 */
export function editRequest(event : AnyEventRecord, button : string, extra? : { [name : string] : any }) : EditRequest | null
{
	if(!['exception', 'series', 'single'].includes(button))
	{
		return null;
	}
	const params : { [name : string] : any } = {...(extra && typeof extra == 'object' ? extra : {})};
	params.date = event.start instanceof Date ? event.start.toJSON() : event.start;
	if(button === 'exception')
	{
		params.exception = '1';
	}
	return {id: event.app_id, app: event.app || 'calendar', params};
}

/** Formatting and time for the series split question */
export interface SplitPromptSettings
{
	/** Date in the user's format: the date widget's formatDate() */
	formatDate : (date : Date) => string;
	/** The current time in user time ("user time as UTC", like the record's dates) */
	today : Date;
}

/**
 * The question asked before the start or duration of a whole series is changed: the series will
 * end as of "today" (an occurrence before settings.today) or the occurrence's date, and a new one
 * start.  null for an event that does not repeat (nothing is asked).  OK / Cancel, warning.
 *
 * Only describes the question and shows nothing; seriesSplitPrompt() of eventPrompts.ts asks the
 * user.
 *
 * @param event
 * @param instanceDate the occurrence, user time: a Date, or a string read with parseEventDate()
 * @param egw translates the message
 * @param settings
 */
export function seriesSplitPromptInfo(event : AnyEventRecord, instanceDate : Date | string, egw : any, {formatDate, today} : SplitPromptSettings) : SeriesPrompt | null
{
	if(!isRecurring(event))
	{
		return null;
	}
	const instance = typeof instanceDate == 'string' ? parseEventDate(instanceDate) : instanceDate;
	const termination_date = instance < today ? egw.lang('today') : formatDate(instance);
	return {
		title: SERIES_PROMPT_TITLE,
		message: promptName(event, egw) + "\n" +
			egw.lang("Do you really want to change the start of this series? If you do, the original series will be terminated as of %1 and a new series for the future reflecting your changes will be created.", termination_date),
		type: 'warning',
		buttons: 'ok_cancel'
	};
}
