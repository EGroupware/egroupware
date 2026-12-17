import {assert} from "@open-wc/testing";
import "./CalendarAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import {CATEGORIES, CURRENT_USER, EVENTS, PSEUDO_EVENTS} from "./fixtures/events";
import {
	checkEventValues, dataAttributes, DayPlacement, editRequest, eventBody, eventClasses, EventIcon, eventIcons, eventId,
	eventPlacement, isRecurring, isSeriesOccurrence, parseAppId, parseEventDate, participantSummary, participantSummaryText,
	recurPromptInfo, seriesSplitPromptInfo, ShownEventRecord, splitStatus, statusClass, timespanText, tooltipInfo
} from "../eventInfo";
import {dayLanes} from "../layout/dayLanes";

/**
 * Contract: the functions of eventInfo.ts work out what the calendar event shows from an event
 * record: its time span, status class, participant summary, icons, the event box's classes,
 * attributes and content, the tooltip, the status letter, and the series questions with what each
 * answer opens.  The owner, status filter and same-day checks are in layout/DayLists.test.ts.
 *
 * Why it matters: the calendar event component draws from these functions, so a difference is a
 * change users will see.
 *
 * Setup: the functions get their environment as parameters: an egw object stub whose lang()
 * returns the phrase with %1... replaced, whose image(name, app) is "images/<app>/<name>" and
 * whose link registry gives infolog the icon "infolog/status-icon"; times and dates are formatted
 * with Et2Date's formatTime() / formatDate() with "24" (or "12") and "Y-m-d" given as options;
 * current user 5; categories CATEGORIES.  Records come from fixtures/events.ts, on 2026-12-15, and
 * go through checkEventValues() first.  Two records carry start_m / end_m, the minutes a day
 * column gives the part of the event it shows; those are passed as the placement argument, every
 * other record gets eventPlacement().  The tables below list the expected values written out.
 *
 * Pass criteria: values equal the expected ones exactly, and no function changes the record it
 * is given.
 *
 * Environment: no network.  The series split question is asked for 2001 and 2099 with "today"
 * fixed at 2026-12-15 09:00.
 */

/** Placement of the cases: name, start minute, end minute, multi-day, whole_day_on_top of the checked record (null: not set) */
const PLACEMENTS : [string, number, number, boolean, boolean | null][] = [
	['plain timed', 540, 600, false, null],
	['5 minutes', 600, 605, false, null],
	['zero length', 600, 600, false, null],
	['just after midnight', 0, 30, false, null],
	['afternoon', 795, 1065, false, null],
	['whole day', 0, 1439, false, false],
	['whole day, non-blocking', 0, 1439, false, true],
	['timed, non-blocking', 900, 960, false, null],
	['multi-day timed', 840, 660, true, null],
	['multi-day whole day', 0, 1439, true, false],
	['multi-day whole day, non-blocking', 0, 1439, true, true],
	['over midnight', 1320, 360, true, null],
	['continues from yesterday, as placed in a day', 0, 360, true, null],
	['continues past midnight, as placed in a day', 0, 1500, true, null],
	['series occurrence, whole day', 0, 1439, false, false]
];

/** Time span as 24 hour and as 12 hour text: name, 24 hour, 12 hour */
const TIMESPANS : [string, string, string][] = [
	['plain timed', '09:00 - 10:00: 1h', '9:00 am - 10:00 am: 1h'],
	['5 minutes', '10:00 - 10:05: 0h5', '10:00 am - 10:05 am: 0h5'],
	['90 minutes', '10:00 - 11:30: 1h30', '10:00 am - 11:30 am: 1h30'],
	['zero length', '10:00 - 10:00: 0h', '10:00 am - 10:00 am: 0h'],
	['just after midnight', '00:00 - 00:30: 0h30', '12:00 am - 12:30 am: 0h30'],
	['around noon', '11:30 - 12:30: 1h', '11:30 am - 12:30 pm: 1h'],
	['afternoon', '13:15 - 17:45: 4h30', '1:15 pm - 5:45 pm: 4h30'],
	['whole day', 'Whole day', 'Whole day'],
	['multi-day timed', '14:00 - 11:00: 45h', '2:00 pm - 11:00 am: 45h'],
	['multi-day whole day', 'Whole day', 'Whole day'],
	['over midnight', '22:00 - 06:00: 8h', '10:00 pm - 6:00 am: 8h'],
	['continues from yesterday, as placed in a day', '22:00 - 06:00: 8h', '10:00 pm - 6:00 am: 8h'],
	['continues past midnight, as placed in a day', '00:00 - 01:00', '12:00 am - 1:00 am'],
	['series occurrence, whole day', 'Whole day', 'Whole day']
];

/** Status class (without the calendar_calEvent prefix) and participant summary text of the cases */
const STATUS : [string, string, string][] = [
	['plain timed', 'AllAccepted', ''],
	['me accepted', 'AllAccepted', '2 Participants: 2 accepted'],
	['me rejected', 'AllAnswered', '2 Participants: 1 accepted, 1 rejected'],
	['me tentative', 'AllAnswered', '2 Participants: 1 accepted, 1 tentative'],
	['me unknown', 'SomeUnknown', '2 Participants: 1 accepted, 1 unknown'],
	['me delegated', 'AllAnswered', '2 Participants: 1 accepted, 1 delegated'],
	['me unknown, only participant', 'SomeUnknown', ''],
	['me accepted with quantity and role', 'AllAccepted', '2 Participants: 2 accepted'],
	['other unknown, me accepted', 'SomeUnknown', '2 Participants: 1 accepted, 1 unknown'],
	['other rejected, me accepted', 'AllAnswered', '2 Participants: 1 accepted, 1 rejected'],
	['not a participant, my event', 'AllAnswered', '2 Participants: 1 accepted, 1 tentative'],
	['not a participant, not my event', 'AllAccepted', '2 Participants: 2 accepted'],
	['several participants and roles', 'SomeUnknown', '8 Participants: 2 accepted, 1 rejected, 1 tentative, 3 unknown, 1 delegated'],
	['group invited', 'SomeUnknown', ''],
	['only a resource', 'AllAccepted', ''],
	['only a contact', 'SomeUnknown', ''],
	['no participants', 'AllAccepted', ''],
	['everything at once', 'SomeUnknown', '3 Participants: 2 accepted, 1 unknown'],
	['private, not readable, with everything', 'SomeUnknown', '2 Participants: 1 accepted, 1 unknown']
];

/** Icons of the cases as "<image url>: <label>", or the html the server sent */
const ICONS : [string, string[]][] = [
	['plain timed', ['images/calendar/single: single participant']],
	['whole day', ['images/calendar/single: single participant']],
	['whole day, non-blocking', ['images/calendar/single: single participant', 'images/calendar/nonblocking: non blocking']],
	['timed, non-blocking', ['images/calendar/single: single participant', 'images/calendar/nonblocking: non blocking']],
	['multi-day timed', ['images/calendar/single: single participant']],
	['private, readable', ['images/calendar/private: private event', 'images/calendar/single: single participant']],
	['private, not readable', ['images/calendar/private: private event']],
	['private, not readable, with everything', ['images/calendar/private: private event', 'images/calendar/nonblocking: non blocking']],
	['me unknown', ['images/calendar/users: multiple participants', 'images/calendar/needs-action: Needs action']],
	['me unknown, only participant', ['images/calendar/single: single participant', 'images/calendar/needs-action: Needs action']],
	['group invited', ['images/calendar/single: single participant']],
	['only a resource', []],
	['only a contact', []],
	['no participants', []],
	['series occurrence', ['images/calendar/recur: recurring event', 'images/calendar/single: single participant']],
	['series occurrence, whole day', ['images/calendar/recur: recurring event', 'images/calendar/single: single participant']],
	['exception of a series', ['images/calendar/single: single participant']],
	['single, no row id', ['images/calendar/single: single participant']],
	['with alarm', ['images/calendar/single: single participant', 'images/notification_message: alarm']],
	['with empty alarm list', ['images/calendar/single: single participant']],
	['high priority', ['images/calendar/prio_high: high priority', 'images/calendar/single: single participant']],
	['low priority', ['images/calendar/single: single participant']],
	['everything at once', ['images/calendar/prio_high: high priority', 'images/calendar/private: private event', 'images/calendar/recur: recurring event', 'images/calendar/users: multiple participants', 'images/notification_message: alarm', 'images/calendar/needs-action: Needs action', 'images/calendar/videoconference: video conference', 'images/calendar/nonblocking: non blocking']],
	['infolog entry', ['images/infolog/status-icon: infolog', 'images/calendar/single: single participant']],
	['infolog entry with its own icons', ['<et2-image src="infolog/task" label="task"></et2-image>', '<et2-image src="infolog/ongoing" label="ongoing"></et2-image>', 'images/calendar/single: single participant']],
	['entry of an application without icon', ['images/timesheet/navbar: timesheet', 'images/calendar/single: single participant']],
	['no application given', ['images/undefined/navbar: undefined', 'images/calendar/single: single participant']],
	['video conference', ['images/calendar/single: single participant', 'images/calendar/videoconference: video conference']],
	['video conference with location', ['images/calendar/single: single participant', 'images/calendar/videoconference: video conference']],
	['deleted', ['images/calendar/single: single participant']]
];

/** The host classes and data attributes of the cases (for the user 5), in order */
const BOXES : { name : string, classes : string[], attributes : { [name : string] : string } }[] = [
	{
		name: 'plain timed',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '100', app: 'calendar', app_id: '100', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'whole day',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'true', id: '109', app: 'calendar', app_id: '109', start: '2026-12-15T00:00:00.000Z', owner: '5', recur_type: '0', resize: 'WD', priority: '2'}
	},
	{
		name: 'multi-day timed',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '112', app: 'calendar', app_id: '112', start: '2026-12-15T14:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'private, not readable',
		classes: ['calendar_calEvent', 'rowNoEdit', 'rowNoDelete', 'rowNoView', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '119', app: 'calendar', app_id: '119', start: '2026-12-15T09:00:00.000Z', owner: '7', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'private, not readable, with everything',
		classes: ['calendar_calEvent', 'rowNoEdit', 'rowNoDelete', 'rowNoView', 'cat_10', 'calendar_calEventUnknown', 'calendar_calEventSomeUnknown'],
		attributes: {full_day: 'false', id: '120', app: 'calendar', app_id: '129:1797325200', start: '2026-12-15T09:00:00.000Z', owner: '7', recur_type: '1', resize: 'S', priority: '3'}
	},
	{
		name: 'me rejected',
		classes: ['calendar_calEvent', 'calendar_calEventAllAnswered'],
		attributes: {full_day: 'false', id: '122', app: 'calendar', app_id: '122', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'me unknown',
		classes: ['calendar_calEvent', 'calendar_calEventUnknown', 'calendar_calEventSomeUnknown'],
		attributes: {full_day: 'false', id: '124', app: 'calendar', app_id: '124', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'not a participant, not my event',
		classes: ['calendar_calEvent', 'rowNoEdit', 'rowNoDelete', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '131', app: 'calendar', app_id: '131', start: '2026-12-15T09:00:00.000Z', owner: '7', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'series occurrence',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '300', app: 'calendar', app_id: '300:1797325200', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '2', resize: 'S', priority: '2'}
	},
	{
		name: 'series occurrence, whole day',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'true', id: '301', app: 'calendar', app_id: '301:1797292800', start: '2026-12-15T00:00:00.000Z', owner: '5', recur_type: '6', resize: 'WD', priority: '2'}
	},
	{
		name: 'exception of a series',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '303', app: 'calendar', app_id: '303', start: '2026-12-15T11:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'infolog entry',
		classes: ['calendar_calEvent', 'rowNoEdit', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: 'infolog123', app: 'infolog', app_id: '123', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'one category',
		classes: ['calendar_calEvent', 'cat_10', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '147', app: 'calendar', app_id: '147', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'several categories',
		classes: ['calendar_calEvent', 'cat_10', 'cat_12', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '149', app: 'calendar', app_id: '149', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'category 0',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '150', app: 'calendar', app_id: '150', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'unknown category',
		classes: ['calendar_calEvent', 'cat_99', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '151', app: 'calendar', app_id: '151', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'deleted',
		classes: ['calendar_calEvent', 'rowDeleted', 'rowInactive', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '162', app: 'calendar', app_id: '162', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'}
	},
	{
		name: 'everything at once',
		classes: ['calendar_calEvent', 'cat_10', 'cat_12', 'calendar_calEventUnknown', 'calendar_calEventSomeUnknown'],
		attributes: {full_day: 'false', id: '320', app: 'calendar', app_id: '320:1797325200', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '2', resize: 'S', priority: '3'}
	},
	{
		name: 'high priority',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '144', app: 'calendar', app_id: '144', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '3'}
	},
	{
		name: 'no application given',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '155', app: 'calendar', app_id: '155', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'}
	}
];

/** The body of the event box: name, then small, title, start time and description */
const BODIES : [string, { small : boolean, title : string, startTime : string | null, description : string | null }][] = [
	['plain timed', {small: false, title: 'Meeting', startTime: '09:00', description: 'Weekly status'}],
	['whole day', {small: false, title: 'Away', startTime: '00:00', description: null}],
	['whole day, non-blocking', {small: true, title: 'Trade fair', startTime: null, description: null}],
	['multi-day timed', {small: false, title: 'Conference', startTime: '14:00', description: null}],
	['continues past midnight, as placed in a day', {small: false, title: 'Late', startTime: '00:00', description: null}],
	['empty description and location', {small: false, title: 'Empty strings', startTime: '09:00', description: null}],
	['html special characters', {small: false, title: '<b>Q&A</b> "quoted" \'single\' <script>alert(1)</script>', startTime: '09:00', description: '<i>Agenda</i> & "notes" <script>alert(2)</script>'}],
	['long title and location', {small: false, title: 'Quarterly planning and budget review for all departments including the regional offices, with a guest speaker from head office', startTime: '09:00', description: 'Please read the documents beforehand.\nBring your own figures.\n\nLunch is provided.'}]
];

/** The status letter taken from a combined participant status value */
const STATUS_LETTERS : [any, any][] = [
	['A', 'A'],
	['R', 'R'],
	['T', 'T'],
	['U', 'U'],
	['D', 'D'],
	['', ''],
	['A2', 'A'],
	['ACHAIR', 'A'],
	['A2CHAIR', 'A'],
	['UOPT-PARTICIPANT', 'U'],
	['X', 'X'],
	[true, 'U'],
	[false, false],
	[null, null]
];

/** The tooltip of 'plain timed', everything shown */
const TOOLTIP_PLAIN = {
		statusClass: 'calendar_calEventAllAccepted',
		serverClass: '',
		timespan: '09:00 - 10:00: 1h',
		icons: [{image: 'single', app: 'calendar', label: 'single participant'}],
		title: 'Meeting',
		description: 'Weekly status',
		times: {multiday: false, timespan: '09:00 - 10:00: 1h', start: null, end: null},
		location: 'Room 1',
		videoconference: null,
		videoconferenceOnNewLine: false,
		categories: [],
		categoryText: '',
		participants: [{type: '', names: ['Me Myself']}],
		summary: null
	};

/** What the tooltip of other cases shows, only the parts the case is about */
const TOOLTIPS : { name : string, shows : { [part : string] : any } }[] = [
	{
		name: 'multi-day timed',
		shows: {
			timespan: '14:00 - 11:00: 45h',
			times: {
				multiday: true,
				timespan: null,
				start: '2026-12-15T14:00:00.000Z',
				end: '2026-12-17T11:00:00.000Z'
			}
		}
	},
	{
		name: 'whole day, non-blocking',
		shows: {
			timespan: 'Whole day',
			icons: [
				{image: 'single', app: 'calendar', label: 'single participant'},
				{image: 'nonblocking', app: 'calendar', label: 'non blocking'}
			],
			times: {multiday: false, timespan: 'Whole day', start: null, end: null}
		}
	},
	{
		name: 'several participants and roles',
		shows: {
			statusClass: 'calendar_calEventSomeUnknown',
			icons: [{image: 'users', app: 'calendar', label: 'multiple participants'}],
			location: 'Meeting room',
			participants: [
				{
					type: '',
					names: [
						'Me Myself (accepted, chair)',
						'Other User (tentative, optional)',
						'Third User (rejected)',
						'Fourth User (delegated)',
						'Sales group (no response)'
					]
				},
				{type: 'Resources', names: ['Meeting room (2)']},
				{type: 'Addressbook', names: ['Contact, Carl (no response)']},
				{type: 'email', names: ['jane@example.org (no response, non-participant)']}
			],
			summary: {
				total: 8,
				counts: [
					{status: 'A', count: 2, label: 'accepted'},
					{status: 'R', count: 1, label: 'rejected'},
					{status: 'T', count: 1, label: 'tentative'},
					{status: 'U', count: 3, label: 'unknown'},
					{status: 'D', count: 1, label: 'delegated'}
				]
			}
		}
	},
	{
		name: 'video conference',
		shows: {
			icons: [
				{image: 'single', app: 'calendar', label: 'single participant'},
				{image: 'videoconference', app: 'calendar', label: 'video conference'}
			],
			location: ' ',
			videoconference: {
				room: 'room-abc',
				id: '160',
				app_id: '160',
				title: 'Video call',
				start: '2026-12-15T09:00:00.000Z',
				end: '2026-12-15T10:00:00.000Z'
			},
			videoconferenceOnNewLine: false
		}
	},
	{
		name: 'video conference with location',
		shows: {
			location: 'Room 1',
			videoconference: {
				room: 'room-def',
				id: '161',
				app_id: '161',
				title: 'Hybrid "meeting"',
				start: '2026-12-15T09:00:00.000Z',
				end: '2026-12-15T10:00:00.000Z'
			},
			videoconferenceOnNewLine: true
		}
	},
	{
		name: 'one category',
		shows: {categories: [{value: '10', label: 'Customer'}], categoryText: 'Customer'}
	},
	{
		name: 'category with icon',
		shows: {categories: [{value: '11', label: 'Travel', icon: 'travel.svg'}], categoryText: 'Travel'}
	},
	{
		name: 'several categories',
		shows: {
			categories: [
				{value: '10', label: 'Customer'},
				{value: '12', label: 'Flight <intl>', icon: 'flight.svg'}
			],
			categoryText: 'Customer, Flight <intl>'
		}
	},
	{
		name: 'category 0',
		shows: {categories: [{value: '0', label: ''}], categoryText: null}
	},
	{
		name: 'unknown category',
		shows: {categories: [{value: '99', label: ''}], categoryText: null}
	},
	{
		name: 'html special characters',
		shows: {
			title: '<b>Q&A</b> "quoted" \'single\' <script>alert(1)</script>',
			description: '<i>Agenda</i> & "notes" <script>alert(2)</script>',
			location: 'Room <1> & "2"',
			participants: [{type: '', names: ['Me &amp; Myself']}]
		}
	},
	{
		name: 'empty description and location',
		shows: {description: '', location: null}
	},
	{
		name: 'infolog entry with its own icons',
		shows: {
			icons: [
				{html: '<et2-image src="infolog/task" label="task"></et2-image>'},
				{html: '<et2-image src="infolog/ongoing" label="ongoing"></et2-image>'},
				{image: 'single', app: 'calendar', label: 'single participant'}
			]
		}
	},
	{
		name: 'me unknown',
		shows: {
			statusClass: 'calendar_calEventSomeUnknown',
			icons: [
				{image: 'users', app: 'calendar', label: 'multiple participants'},
				{image: 'needs-action', app: 'calendar', label: 'Needs action'}
			]
		}
	},
	{
		name: 'private, not readable',
		shows: {
			title: 'private',
			serverClass: 'rowNoEdit rowNoDelete rowNoView ',
			icons: [{image: 'private', app: 'calendar', label: 'private event'}],
			participants: [{type: '', names: ['Other User']}]
		}
	}
];

/** Dialog buttons of the question asked before a series is opened */
const SERIES_BUTTONS = [
	{label: 'Edit exception', id: 'exception', class: 'ui-priority-primary', default: true, image: 'edit'},
	{label: 'Edit series', id: 'series', image: 'recur'},
	{label: 'Cancel', id: 'cancel', image: 'cancel'}
];

/** One icon as "<image url>: <label>", server icons as sent; URL and label come from the egw object given */
function iconText(icon : EventIcon, egw : any) : string
{
	return 'html' in icon ? icon.html : egw.image(icon.image, icon.app) + ': ' + egw.lang(icon.label);
}

describe('eventInfo', () =>
{
	let formatTime, formatDate;

	let timeformat = '24';
	const lang = (text : string, ...args : any[]) => args.reduce((t, arg, i) => t.replace('%' + (i + 1), arg), text);
	const image = (name : string, app? : string) => 'images/' + (app ? app + '/' : '') + name;
	const egw_stub = {
		lang,
		image,
		link_get_registry: (app : string, what : string) => app === 'infolog' && what === 'icon' ? 'infolog/status-icon' : undefined
	};
	const time = (date : any) => formatTime(date, {timeFormat: timeformat});
	const settings = () => ({currentUser: CURRENT_USER, categories: CATEGORIES, formatTime: time});

	before(async function()
	{
		this.timeout(30000);
		({formatTime, formatDate} = await import('/api/js/etemplate/Et2Date/Et2Date.ts' as any));
	});

	const copy = (record : any) => JSON.parse(JSON.stringify(record));

	/** A record as the event draws it: checked and with the day of its column (2026-12-15) */
	function prepared(name : string) : ShownEventRecord
	{
		const {start_m, end_m, ...record} = copy(EVENTS[name] ?? PSEUDO_EVENTS[name]);
		return {...checkEventValues(record), date: '20261215'};
	}

	/** The placement the record is drawn with: the fixture's start_m / end_m over eventPlacement() for the two records that carry them */
	function placed(name : string) : DayPlacement
	{
		const placement = eventPlacement(prepared(name));
		const fixture = EVENTS[name];
		return fixture && typeof fixture.start_m !== 'undefined' ? {...placement, start_m: fixture.start_m, end_m: fixture.end_m} : placement;
	}

	describe('placement', () =>
	{
		for(const [name, start_m, end_m, multiday, top] of PLACEMENTS)
		{
			it(`gives ${name} the minutes ${start_m} - ${end_m}${multiday ? ', multi-day' : ''}`, () =>
			{
				const placement = placed(name);
				assert.deepEqual([placement.start_m, placement.end_m, placement.multiday], [start_m, end_m, multiday]);
				assert.strictEqual(prepared(name).whole_day_on_top ?? null, top);
			});
		}
	});

	describe('time span', () =>
	{
		for(const [name, hours24, hours12] of TIMESPANS)
		{
			it(`shows ${name} as "${hours24}", or "${hours12}" in the 12 hour format`, () =>
			{
				timeformat = '24';
				assert.strictEqual(timespanText(prepared(name), egw_stub, time, placed(name)), hours24);
				timeformat = '12';
				try
				{
					assert.strictEqual(timespanText(prepared(name), egw_stub, time, placed(name)), hours12);
				}
				finally
				{
					timeformat = '24';
				}
			});
		}
	});

	describe('participants', () =>
	{
		for(const [name, status, summary] of STATUS)
		{
			it(`${name}: status class ${status}${summary ? ', "' + summary + '"' : ', no summary'}`, () =>
			{
				const record = prepared(name);
				assert.strictEqual(statusClass(record.participants), 'calendar_calEvent' + status);
				assert.strictEqual(participantSummaryText(participantSummary(record.participants), egw_stub), summary);
			});
		}

		it('takes the status letter from a combined status value', () =>
		{
			for(const [value, letter] of STATUS_LETTERS)
			{
				assert.strictEqual(splitStatus(value), letter, JSON.stringify(value));
			}
		});
	});

	describe('icons', () =>
	{
		for(const [name, icons] of ICONS)
		{
			it(`shows for ${name}: ${icons.length ? icons.map(i => i.replace(/^.*: /, '')).join(', ') : 'none'}`, () =>
			{
				assert.deepEqual(eventIcons(prepared(name), egw_stub, CURRENT_USER).map(icon => iconText(icon, egw_stub)), icons);
			});
		}
	});

	describe('classes and data attributes of the event box', () =>
	{
		for(const {name, classes, attributes} of BOXES)
		{
			it(`${name}: ${classes.join(' ')}`, () =>
			{
				const record = prepared(name);
				assert.deepEqual(eventClasses(record, CURRENT_USER), classes);
				assert.deepEqual(dataAttributes(record), attributes);
			});
		}
	});

	describe('body of the event box', () =>
	{
		for(const [name, expected] of BODIES)
		{
			it(`${name}: ${expected.small ? 'only the title' : 'title, start time' + (expected.description ? ' and description' : '')}`, () =>
			{
				assert.deepEqual(eventBody(prepared(name), time, placed(name)), expected);
			});
		}
	});

	describe('tooltip', () =>
	{
		const info = (name : string) => JSON.parse(JSON.stringify(tooltipInfo(prepared(name), egw_stub, settings(), placed(name))));

		it('shows everything of a plain event', () =>
		{
			assert.deepEqual(info('plain timed'), TOOLTIP_PLAIN);
		});

		for(const {name, shows} of TOOLTIPS)
		{
			it(`shows for ${name}: ${Object.keys(shows).join(', ')}`, () =>
			{
				const actual = info(name);
				assert.deepEqual(Object.fromEntries(Object.keys(shows).map(part => [part, actual[part]])), shows);
			});
		}

		it('has no tooltip for a record without app_id, such as the placeholder shown while dragging', () =>
		{
			assert.isNull(tooltipInfo({...prepared('plain timed'), app_id: ''}, egw_stub, settings()));
		});
	});

	describe('questions about a series', () =>
	{
		const SPLIT_TEXT = 'Do you really want to change the start of this series? If you do, the original series will be ' +
			'terminated as of %1 and a new series for the future reflecting your changes will be created.';
		const splitSettings = {formatDate: (d : Date) => formatDate(d, {dateFormat: 'Y-m-d'}), today: new Date('2026-12-15T09:00:00Z')};

		it('asks nothing for an event that does not repeat, and not for an exception', () =>
		{
			for(const name of ['plain timed', 'exception of a series', 'infolog entry'])
			{
				assert.isNull(recurPromptInfo(prepared(name), egw_stub), name);
				assert.isNull(seriesSplitPromptInfo(prepared(name), '2099-03-04T09:00:00Z', egw_stub, splitSettings), name);
			}
		});

		it('asks whether to edit an occurrence as an exception or the whole series', () =>
		{
			assert.deepEqual(recurPromptInfo(prepared('series occurrence'), egw_stub), {
				title: 'This event is part of a series',
				message: 'Weekly\nDo you want to edit this event as an exception or the whole series?',
				type: 'question',
				buttons: SERIES_BUTTONS
			});
		});

		it('names an event the user may not see "private"', () =>
		{
			const record = prepared('private, not readable, with everything');
			assert.strictEqual(recurPromptInfo(record, egw_stub).message, 'private\nDo you want to edit this event as an exception or the whole series?');
			assert.strictEqual(seriesSplitPromptInfo(record, '2099-03-04T09:00:00Z', egw_stub, splitSettings).message.split('\n')[0], 'private');
		});

		it('says the series ends as of the date of an occurrence in the future', () =>
		{
			assert.deepEqual(seriesSplitPromptInfo(prepared('series occurrence'), '2099-03-04T09:00:00Z', egw_stub, splitSettings), {
				title: 'This event is part of a series',
				message: 'Weekly\n' + SPLIT_TEXT.replace('%1', '2099-03-04'),
				type: 'warning',
				buttons: 'ok_cancel'
			});
		});

		it('says the series ends as of today for an occurrence in the past', () =>
		{
			assert.strictEqual(seriesSplitPromptInfo(prepared('series occurrence'), '2001-03-04T09:00:00Z', egw_stub, splitSettings).message,
				'Weekly\n' + SPLIT_TEXT.replace('%1', 'today'));
		});

		const occurrence = '300:1797325200', date = '2026-12-15T09:00:00.000Z';
		const REQUESTS : [string, string, any][] = [
			['plain timed', 'single', {id: '100', app: 'calendar', params: {date}}],
			['exception of a series', 'single', {id: '303', app: 'calendar', params: {date: '2026-12-15T11:00:00.000Z'}}],
			['infolog entry', 'single', {id: '123', app: 'infolog', params: {date}}],
			['series occurrence', 'exception', {id: occurrence, app: 'calendar', params: {date, exception: '1'}}],
			['series occurrence', 'series', {id: occurrence, app: 'calendar', params: {date}}],
			['series occurrence', 'single', {id: occurrence, app: 'calendar', params: {date}}],
			['series occurrence', 'cancel', null],
			['series occurrence', 'something else', null]
		];
		for(const [name, button, expected] of REQUESTS)
		{
			it(`opens ${expected ? expected.app + ' ' + expected.id + (expected.params.exception ? ' as an exception' : '') : 'nothing'} for ${name}, answer "${button}"`, () =>
			{
				assert.deepEqual(editRequest(prepared(name), button), expected);
			});
		}

		it('adds the caller\'s extra parameters and leaves them alone', () =>
		{
			const extra = {extra: 'data'};
			const request = editRequest(prepared('series occurrence'), 'exception', extra);
			assert.deepEqual(extra, {extra: 'data'});
			assert.deepEqual(request, {id: occurrence, app: 'calendar', params: {extra: 'data', date, exception: '1'}});
		});
	});

	it('does not change the record it is given', () =>
	{
		for(const name of [...Object.keys(EVENTS), ...Object.keys(PSEUDO_EVENTS)])
		{
			const record = copy(EVENTS[name] ?? PSEUDO_EVENTS[name]);
			const placement = placed(name);
			const before = JSON.stringify(record);
			const checked = checkEventValues(record);
			assert.equal(JSON.stringify(record), before, `checkEventValues: ${name}`);
			const frozen = JSON.stringify(checked);
			timespanText(checked, egw_stub, time, placement);
			eventClasses(checked, CURRENT_USER);
			dataAttributes(checked);
			eventIcons(checked, egw_stub, CURRENT_USER);
			eventBody(checked, time, placement);
			tooltipInfo(checked, egw_stub, settings(), placement);
			eventPlacement(checked);
			editRequest(checked, 'exception', {extra: 'data'});
			assert.equal(JSON.stringify(checked), frozen, `other functions: ${name}`);
		}
	});

	it('shows a birthday or holiday as the day column makes it: no participants, no icons, no tooltip', () =>
	{
		for(const name of Object.keys(PSEUDO_EVENTS))
		{
			const event = prepared(name);
			const placement = placed(name);
			assert.equal(timespanText(event, egw_stub, time, placement), '00:00 - 00:00: 0h', name);
			assert.equal(statusClass(event.participants), 'calendar_calEventAllAccepted', name);
			assert.isNull(participantSummary(event.participants), name);
			assert.deepEqual(eventIcons(event, egw_stub, CURRENT_USER), [], name);
			// Icons that are not a list (the server's answer for a moved InfoLog entry) are none
			assert.deepEqual(eventIcons(<any>{...event, icons: "infolog:task"}, egw_stub, CURRENT_USER), [], name);
			assert.isNull(tooltipInfo(event, egw_stub, settings(), placement), name);
			assert.isTrue(eventBody(event, time, placement).small, name);
			assert.deepEqual(eventClasses(event, CURRENT_USER),
				['calendar_calEvent', PSEUDO_EVENTS[name].class, 'calendar_calEventAllAccepted'], name);
		}
	});

		it('reads dates the way the server sends them', () =>
	{
		assert.isUndefined(parseEventDate(''));
		assert.isUndefined(parseEventDate(0));
		assert.equal(parseEventDate('20261215').toJSON(), '2026-12-15T00:00:00.000Z');
		assert.equal(parseEventDate('2026-12-15T09:00:00Z').toJSON(), '2026-12-15T09:00:00.000Z');
		assert.equal(parseEventDate(1797325200).toJSON(), '2026-12-15T09:00:00.000Z');
		assert.equal(parseEventDate('1797325200').toJSON(), '2026-12-15T09:00:00.000Z');
		assert.equal(parseEventDate({date: '20261215'}).toJSON(), '2026-12-15T00:00:00.000Z');
		assert.equal(parseEventDate('+60', new Date('2026-12-15T09:00:00Z')).toJSON(), '2026-12-15T09:01:00.000Z');
		const date = new Date('2026-12-15T09:00:00Z');
		assert.notStrictEqual(parseEventDate(date), date, 'a Date is copied');
	});

	it('reads an ISO time without a zone as user time, and needs "now" for relative values', () =>
	{
		assert.equal(parseEventDate('2026-12-15T09:00:00').toJSON(), '2026-12-15T09:00:00.000Z');
		assert.equal(parseEventDate('2026-12-15T09:00:00.250').toJSON(), '2026-12-15T09:00:00.250Z');
		assert.equal(parseEventDate('2026-12-15T09:00:00+01:00').toJSON(), '2026-12-15T08:00:00.000Z');
		assert.equal(parseEventDate('-3600', new Date('2026-12-15T09:00:00Z')).toJSON(), '2026-12-15T08:00:00.000Z');
		assert.throws(() => parseEventDate('+60'), RangeError);
		assert.throws(() => parseEventDate({date: '-60'}), RangeError);
	});

	it('asks about splitting a series with "today" as the caller gives it', () =>
	{
		const ask = (today : string) => seriesSplitPromptInfo(prepared('series occurrence'), '2026-12-15T09:00:00', egw_stub, {
			formatDate: d => d.toJSON().substring(0, 10), today: new Date(today)
		}).message;
		assert.include(ask('2026-12-15T09:00:01Z'), 'as of today', 'occurrence one second before today');
		assert.include(ask('2026-12-15T09:00:00Z'), 'as of 2026-12-15', 'occurrence at today, zone-less string read as user time');
	});

	describe('an event from 00:00 to 01:00 the next day, placed by dayLanes()', () =>
	{
		const record = () => checkEventValues({
			...copy(EVENTS['plain timed']), title: 'Late', start: '2026-12-15T00:00:00Z', end: '2026-12-16T01:00:00Z'
		});
		const place = (day : string) =>
		{
			const [[layout]] = dayLanes([record()], new Date(day + 'T00:00:00Z')).lanes;
			return layout;
		};

		it('is clipped to 00:00 - 23:59 on its first day and shows "Whole day" there', () =>
		{
			const layout = place('2026-12-15');
			assert.deepInclude(layout, {start_m: 0, end_m: 1439, multiday: true, whole_day_on_top: false});
			assert.equal(timespanText(record(), egw_stub, time, layout), 'Whole day');
			const body = eventBody(record(), time, layout);
			assert.isFalse(body.small);
			assert.equal(body.startTime, '00:00');
			const info = tooltipInfo(record(), egw_stub, settings(), layout);
			assert.equal(info.timespan, 'Whole day');
			assert.isTrue(info.times.multiday);
		});

		it('shows start, end and the whole duration on its second day', () =>
		{
			const layout = place('2026-12-16');
			assert.deepInclude(layout, {start_m: 0, end_m: 60, multiday: true});
			assert.equal(timespanText(record(), egw_stub, time, layout), '00:00 - 01:00: 25h');
		});

		it('shows start, end and duration when placed as a whole', () =>
		{
			assert.deepEqual(eventPlacement(record()), {start_m: 0, end_m: 60, multiday: true, whole_day_on_top: false});
			assert.equal(timespanText(record(), egw_stub, time), '00:00 - 01:00: 25h');
		});
	});

	it('tells series occurrences and application ids apart', () =>
	{
		assert.deepEqual(parseAppId('300:1797325200'), {id: '300', recurrence: 1797325200});
		assert.deepEqual(parseAppId('123'), {id: '123'});
		assert.isTrue(isRecurring(EVENTS['series occurrence']));
		assert.isFalse(isRecurring(EVENTS['exception of a series']));
		assert.isTrue(isSeriesOccurrence(EVENTS['series occurrence']));
		assert.isTrue(isSeriesOccurrence({...EVENTS['series occurrence'], row_id: ''}), 'occurrence from app_id');
		assert.isFalse(isSeriesOccurrence(EVENTS['exception of a series']));
		assert.isFalse(isSeriesOccurrence(EVENTS['plain timed']));
		assert.equal(eventId(EVENTS['series occurrence']), '300:1797325200');
		assert.equal(eventId(EVENTS['single, no row id']), '304');
	});
});
