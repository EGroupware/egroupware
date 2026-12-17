/**
 * calendar-event, the web component of one calendar event
 *
 * Contract: for the event records of fixtures/events.ts, the component shows the host's
 * classes, data attributes, id and accessible name, the time span, title, start time, description
 * and icons, written out in the table below - and it reflects its state on the host, always
 * renders its slots, builds its tooltip on the first hover only, keeps its own registration in the
 * egw.data cache, follows changes there without leftover classes, never writes into the record it
 * is given, is focusable with an accessible name, knows when it is small, takes its position from
 * custom properties, colours itself from the category stylesheet and creates its action object
 * only when asked.
 *
 * Why it matters: the day columns, the timegrid and the planner are built from this element;
 * what users read of their calendar is what it shows, and what other calendar code matches on is
 * what it puts on its host.
 *
 * Setup: the egw object is stubbed on both bindings that code reaches it by (window.egw and the
 * egw_global export): translation returns the phrase with %1... replaced, "24" hour times and
 * "Y-m-d" dates, current user 5 without the mail application, image(name, app) is
 * "images/<app>/<name>", infolog registers the icon "infolog/status-icon", the calendar's
 * categories are CATEGORIES (in the select option cache).  egw.data is a store kept in the test,
 * egw.tooltipBind() / tooltipUnbind() only record their calls.  The category stylesheet is a blob
 * with the rules the server sends for category 10.  Records are prepared like the day column
 * does: given their column's day (2026-12-15), the fixture's start_m / end_m passed as placement.
 *
 * Birthdays and holidays are checked on their own: named by their title, no icons, no participant
 * status.
 *
 * Environment: no server.
 */
import {assert, elementUpdated, fixture, html, nextFrame, oneEvent} from "@open-wc/testing";
import "./CalendarAppImportStub";
import {CATEGORIES, CURRENT_USER, EventFixture, EVENTS, PSEUDO_EVENTS, REDRAWS} from "./fixtures/events";
import {checkEventValues, DayPlacement, eventClasses, eventPlacement, EventRecord} from "../eventInfo";
import {CalendarEvent} from "../CalendarEvent/CalendarEvent";
import {CategoryStylesheetController} from "../CalendarEvent/CategoryStylesheetController";
// After the component: it loads the action framework in the order it needs
import {EgwActionObjectManager} from "../../../api/js/egw_action/EgwActionObjectManager";
import {EgwActionManager} from "../../../api/js/egw_action/EgwActionManager";

const globals : any = window;

/* ---------------- egw stub ---------------- */

const tooltipCalls : { bind : any[][], unbind : any[] } = {bind: [], unbind: []};
const dataStore = new Map<string, any>();
const dataCallbacks = new Map<string, { callback : Function, context : any }[]>();
const selectCache = {'ET2-SELECT-CAT_RO_true,,calendar,calendar': CATEGORIES};

const stubs = {
	lang: (text : string, ...args : any[]) => args.reduce((t, arg, i) => t.replace('%' + (i + 1), arg), text),
	image: (name : string, app? : string) => 'images/' + (app ? app + '/' : '') + name,
	user: (field : string) => field === 'account_id' ? CURRENT_USER : field === 'apps' ? {} : null,
	preference: (name : string) => ({timeformat: '24', dateformat: 'Y-m-d'})[name] ?? null,
	link_get_registry: (app : string, field : string) => app === 'infolog' && field === 'icon' ? 'infolog/status-icon' : undefined,
	tooltipBind: (...args : any[]) => { tooltipCalls.bind.push(args); },
	tooltipUnbind: (elem : any) => { tooltipCalls.unbind.push(elem); },
	debug: () => {},
	getCache: (name : string) => name === 'Et2Select' ? selectCache : {},
	json: () => { throw new Error('no server requests expected'); },
	dataHasUID: (uid : string) => dataStore.has(uid),
	dataGetUIDdata: (uid : string) => dataStore.has(uid) ? {data: dataStore.get(uid)} : null,
	dataStoreUID: (uid : string, data : any) =>
	{
		dataStore.set(uid, data);
		(dataCallbacks.get(uid) || []).slice().forEach(c => c.callback.call(c.context, data, uid));
	},
	dataRegisterUID: (uid : string, callback : Function, context : any) =>
	{
		dataCallbacks.set(uid, [...(dataCallbacks.get(uid) || []), {callback, context}]);
		if(dataStore.has(uid))
		{
			callback.call(context, dataStore.get(uid), uid);
		}
	},
	dataUnregisterUID: (uid : string, callback : Function, context : any) =>
	{
		dataCallbacks.set(uid, (dataCallbacks.get(uid) || []).filter(c =>
			!((!callback || c.callback === callback) && (!context || c.context === context))));
	}
};

const restore : (() => void)[] = [];

async function stubEgw()
{
	const moduleEgw = (await import('/api/js/jsapi/egw_global.js' as any)).egw;
	for(const egw of new Set([globals.egw, moduleEgw].filter(Boolean)))
	{
		for(const [name, fn] of Object.entries(stubs))
		{
			const had = Object.prototype.hasOwnProperty.call(egw, name);
			const old = egw[name];
			egw[name] = fn;
			restore.push(() => { had ? egw[name] = old : delete egw[name]; });
		}
	}
}

/* ---------------- records ---------------- */

const copy = (record : EventFixture) : EventFixture => JSON.parse(JSON.stringify(record));

/** A record as its day column gives it to the event: a copy, with the column's day */
function record(name : string) : EventRecord
{
	const {start_m, end_m, ...rest} = copy(EVENTS[name] ?? PSEUDO_EVENTS[name]);
	return {...rest, date: '20261215'};
}

/** The placement the record is drawn with: the fixture's minutes where it has them */
function placed(name : string) : DayPlacement
{
	const placement = eventPlacement(checkEventValues(record(name)));
	const fixture = EVENTS[name];
	return fixture && typeof fixture.start_m !== 'undefined' ? {...placement, start_m: fixture.start_m, end_m: fixture.end_m} : placement;
}

async function show(value : EventRecord, placement? : DayPlacement, extra = html``) : Promise<CalendarEvent>
{
	const el = await fixture<CalendarEvent>(html`
		<calendar-event .value=${value} .placement=${placement ?? null}>${extra}</calendar-event>`);
	await el.updateComplete;
	return el;
}

/** Text of an element, with runs of white space as one space */
const text = (node : Node | null) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** et2-image icons as [src, label] */
const iconList = (root : ParentNode) => Array.from(root.querySelectorAll<HTMLElement>('et2-image'))
	.map(img => [img.getAttribute('src'), img.getAttribute('label')]);

/**
 * What the component shows for some records of fixtures/events.ts: the host's classes and data
 * attributes (the host also has tabindex 0), its id and accessible name, the time span, the title
 * in the title line, the body (the title alone for a small body, else title, start time and
 * description) and the icons as [image url, label]
 */
const SHOWN : {
	name : string, classes : string[], attributes : { [name : string] : string }, id : string, label : string,
	timespan : string, title : string, body : string | { title : string, start : string, description : string | null },
	icons : string[][]
}[] = [
	{
		name: 'plain timed',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '100', app: 'calendar', app_id: '100', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_100',
		label: '09:00 - 10:00: 1h, Meeting, Weekly status, Time: 09:00 - 10:00: 1h, Location: Room 1, Category:, Participants: Me Myself',
		timespan: '09:00 - 10:00: 1h',
		title: 'Meeting',
		body: {title: 'Meeting', start: '09:00', description: 'Weekly status'},
		icons: [['images/calendar/single', 'single participant']]
	},
	{
		name: 'whole day',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'true', id: '109', app: 'calendar', app_id: '109', start: '2026-12-15T00:00:00.000Z', owner: '5', recur_type: '0', resize: 'WD', priority: '2'},
		id: 'event_109',
		label: 'Whole day, Away, Time: Whole day, Location:, Category:, Participants: Me Myself',
		timespan: 'Whole day',
		title: 'Away',
		body: {title: 'Away', start: '00:00', description: null},
		icons: [['images/calendar/single', 'single participant']]
	},
	{
		name: 'whole day, non-blocking',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'true', id: '110', app: 'calendar', app_id: '110', start: '2026-12-15T00:00:00.000Z', owner: '5', recur_type: '0', resize: 'WD', priority: '2'},
		id: 'event_110',
		label: 'Whole day, Trade fair, Time: Whole day, Location:, Category:, Participants: Me Myself',
		timespan: 'Whole day',
		title: 'Trade fair',
		body: 'Trade fair',
		icons: [['images/calendar/single', 'single participant'], ['images/calendar/nonblocking', 'non blocking']]
	},
	{
		name: 'multi-day timed',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '112', app: 'calendar', app_id: '112', start: '2026-12-15T14:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_112',
		label: '14:00 - 11:00: 45h, Conference, Start: 2026-12-15 14:00 End: 2026-12-17 11:00, Location:, Category:, Participants: Me Myself',
		timespan: '14:00 - 11:00: 45h',
		title: 'Conference',
		body: {title: 'Conference', start: '14:00', description: null},
		icons: [['images/calendar/single', 'single participant']]
	},
	{
		name: 'continues from yesterday, as placed in a day',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '116', app: 'calendar', app_id: '116', start: '2026-12-14T22:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_116',
		label: '22:00 - 06:00: 8h, Night shift, 2nd day, Start: 2026-12-14 22:00 End: 2026-12-15 06:00, Location:, Category:, Participants: Me Myself',
		timespan: '22:00 - 06:00: 8h',
		title: 'Night shift, 2nd day',
		body: {title: 'Night shift, 2nd day', start: '22:00', description: null},
		icons: [['images/calendar/single', 'single participant']]
	},
	{
		name: 'private, not readable',
		classes: ['calendar_calEvent', 'rowNoEdit', 'rowNoDelete', 'rowNoView', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '119', app: 'calendar', app_id: '119', start: '2026-12-15T09:00:00.000Z', owner: '7', recur_type: '0', resize: '', priority: '2'},
		id: 'event_119',
		label: '09:00 - 10:00: 1h, private, Time: 09:00 - 10:00: 1h, Location:, Category:, Participants: Other User',
		timespan: '09:00 - 10:00: 1h',
		title: 'private',
		body: {title: 'private', start: '09:00', description: null},
		icons: [['images/calendar/private', 'private event']]
	},
	{
		name: 'private, not readable, with everything',
		classes: ['calendar_calEvent', 'rowNoEdit', 'rowNoDelete', 'rowNoView', 'cat_10', 'calendar_calEventUnknown', 'calendar_calEventSomeUnknown'],
		attributes: {full_day: 'false', id: '120', app: 'calendar', app_id: '129:1797325200', start: '2026-12-15T09:00:00.000Z', owner: '7', recur_type: '1', resize: 'S', priority: '3'},
		id: 'event_129:1797325200',
		label: '09:00 - 10:00: 1h, private, Time: 09:00 - 10:00: 1h, Location:, Category: Customer, Participants: Other User, Me Myself, 2 Participants: 1 accepted, 1 unknown',
		timespan: '09:00 - 10:00: 1h',
		title: 'private',
		body: {title: 'private', start: '09:00', description: null},
		icons: [['images/calendar/private', 'private event'], ['images/calendar/nonblocking', 'non blocking']]
	},
	{
		name: 'me unknown',
		classes: ['calendar_calEvent', 'calendar_calEventUnknown', 'calendar_calEventSomeUnknown'],
		attributes: {full_day: 'false', id: '124', app: 'calendar', app_id: '124', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_124',
		label: '09:00 - 10:00: 1h, No answer yet, Time: 09:00 - 10:00: 1h, Location:, Category:, Participants: Me Myself (no response), Other User, 2 Participants: 1 accepted, 1 unknown',
		timespan: '09:00 - 10:00: 1h',
		title: 'No answer yet',
		body: {title: 'No answer yet', start: '09:00', description: null},
		icons: [['images/calendar/users', 'multiple participants'], ['images/calendar/needs-action', 'Needs action']]
	},
	{
		name: 'several participants and roles',
		classes: ['calendar_calEvent', 'calendar_calEventSomeUnknown'],
		attributes: {full_day: 'false', id: '132', app: 'calendar', app_id: '132', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_132',
		label: '09:00 - 12:00: 3h, Project kick-off, Time: 09:00 - 12:00: 3h, Location: Meeting room, Category:, Participants: Me Myself (accepted, chair), Other User (tentative, optional), Third User (rejected), Fourth User (delegated), Sales group (no response), Resources: Meeting room (2), Addressbook: Contact, Carl (no response), email: jane@example.org (no response, non-participant), 8 Participants: 2 accepted, 1 rejected, 1 tentative, 3 unknown, 1 delegated',
		timespan: '09:00 - 12:00: 3h',
		title: 'Project kick-off',
		body: {title: 'Project kick-off', start: '09:00', description: null},
		icons: [['images/calendar/users', 'multiple participants']]
	},
	{
		name: 'series occurrence',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '300', app: 'calendar', app_id: '300:1797325200', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '2', resize: 'S', priority: '2'},
		id: 'event_300:1797325200',
		label: '09:00 - 10:00: 1h, Weekly, Time: 09:00 - 10:00: 1h, Location:, Category:, Participants: Me Myself',
		timespan: '09:00 - 10:00: 1h',
		title: 'Weekly',
		body: {title: 'Weekly', start: '09:00', description: null},
		icons: [['images/calendar/recur', 'recurring event'], ['images/calendar/single', 'single participant']]
	},
	{
		name: 'series occurrence, whole day',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'true', id: '301', app: 'calendar', app_id: '301:1797292800', start: '2026-12-15T00:00:00.000Z', owner: '5', recur_type: '6', resize: 'WD', priority: '2'},
		id: 'event_301:1797292800',
		label: 'Whole day, Yearly, Time: Whole day, Location:, Category:, Participants: Me Myself',
		timespan: 'Whole day',
		title: 'Yearly',
		body: {title: 'Yearly', start: '00:00', description: null},
		icons: [['images/calendar/recur', 'recurring event'], ['images/calendar/single', 'single participant']]
	},
	{
		name: 'infolog entry',
		classes: ['calendar_calEvent', 'rowNoEdit', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: 'infolog123', app: 'infolog', app_id: '123', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_infolog123',
		label: '09:00 - 10:00: 1h, Call customer, Time: 09:00 - 10:00: 1h, Location:, Category:, Participants: Me Myself',
		timespan: '09:00 - 10:00: 1h',
		title: 'Call customer',
		body: {title: 'Call customer', start: '09:00', description: null},
		icons: [['images/infolog/status-icon', 'infolog'], ['images/calendar/single', 'single participant']]
	},
	{
		name: 'infolog entry with its own icons',
		classes: ['calendar_calEvent', 'rowNoEdit', 'rowNoDelete', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: 'infolog124', app: 'infolog', app_id: '124', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_infolog124',
		label: '09:00 - 10:00: 1h, Write offer, Time: 09:00 - 10:00: 1h, Location:, Category:, Participants: Me Myself',
		timespan: '09:00 - 10:00: 1h',
		title: 'Write offer',
		body: {title: 'Write offer', start: '09:00', description: null},
		icons: [['infolog/task', 'task'], ['infolog/ongoing', 'ongoing'], ['images/calendar/single', 'single participant']]
	},
	{
		name: 'everything at once',
		classes: ['calendar_calEvent', 'cat_10', 'cat_12', 'calendar_calEventUnknown', 'calendar_calEventSomeUnknown'],
		attributes: {full_day: 'false', id: '320', app: 'calendar', app_id: '320:1797325200', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '2', resize: 'S', priority: '3'},
		id: 'event_320:1797325200',
		label: '09:00 - 10:00: 1h, All flags, Everything set, Time: 09:00 - 10:00: 1h, Location: Room 1, Video conference, Category: Customer, Flight <intl>, Participants: Me Myself (no response), Other User, Resources: Meeting room, 3 Participants: 2 accepted, 1 unknown',
		timespan: '09:00 - 10:00: 1h',
		title: 'All flags',
		body: {title: 'All flags', start: '09:00', description: 'Everything set'},
		icons: [['images/calendar/prio_high', 'high priority'], ['images/calendar/private', 'private event'], ['images/calendar/recur', 'recurring event'], ['images/calendar/users', 'multiple participants'], ['images/notification_message', 'alarm'], ['images/calendar/needs-action', 'Needs action'], ['images/calendar/videoconference', 'video conference'], ['images/calendar/nonblocking', 'non blocking']]
	},
	{
		name: 'several categories',
		classes: ['calendar_calEvent', 'cat_10', 'cat_12', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '149', app: 'calendar', app_id: '149', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_149',
		label: '09:00 - 10:00: 1h, Flight to customer, Time: 09:00 - 10:00: 1h, Location:, Category: Customer, Flight <intl>, Participants: Me Myself',
		timespan: '09:00 - 10:00: 1h',
		title: 'Flight to customer',
		body: {title: 'Flight to customer', start: '09:00', description: null},
		icons: [['images/calendar/single', 'single participant']]
	},
	{
		name: 'html special characters',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '157', app: 'calendar', app_id: '157', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_157',
		label: '09:00 - 10:00: 1h, <b>Q&A</b> "quoted" \'single\' <script>alert(1)</script>, <i>Agenda</i> & "notes" <script>alert(2)</script>, Time: 09:00 - 10:00: 1h, Location: Room <1> & "2", Category:, Participants: Me & Myself',
		timespan: '09:00 - 10:00: 1h',
		title: '<b>Q&A</b> "quoted" \'single\' <script>alert(1)</script>',
		body: {title: '<b>Q&A</b> "quoted" \'single\' <script>alert(1)</script>', start: '09:00', description: '<i>Agenda</i> & "notes" <script>alert(2)</script>'},
		icons: [['images/calendar/single', 'single participant']]
	},
	{
		name: 'empty description and location',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '159', app: 'calendar', app_id: '159', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_159',
		label: '09:00 - 10:00: 1h, Empty strings, Time: 09:00 - 10:00: 1h, Category:, Participants: Me Myself',
		timespan: '09:00 - 10:00: 1h',
		title: 'Empty strings',
		body: {title: 'Empty strings', start: '09:00', description: null},
		icons: [['images/calendar/single', 'single participant']]
	},
	{
		name: 'video conference',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '160', app: 'calendar', app_id: '160', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_160',
		label: '09:00 - 10:00: 1h, Video call, Time: 09:00 - 10:00: 1h, Location:, Video conference, Category:, Participants: Me Myself',
		timespan: '09:00 - 10:00: 1h',
		title: 'Video call',
		body: {title: 'Video call', start: '09:00', description: null},
		icons: [['images/calendar/single', 'single participant'], ['images/calendar/videoconference', 'video conference']]
	},
	{
		name: 'deleted',
		classes: ['calendar_calEvent', 'rowDeleted', 'rowInactive', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '162', app: 'calendar', app_id: '162', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_162',
		label: '09:00 - 10:00: 1h, Cancelled, Time: 09:00 - 10:00: 1h, Location:, Category:, Participants: Me Myself',
		timespan: '09:00 - 10:00: 1h',
		title: 'Cancelled',
		body: {title: 'Cancelled', start: '09:00', description: null},
		icons: [['images/calendar/single', 'single participant']]
	},
	{
		name: 'no application given',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '155', app: 'calendar', app_id: '155', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '2'},
		id: 'event_155',
		label: '09:00 - 10:00: 1h, No app, Time: 09:00 - 10:00: 1h, Location:, Category:, Participants: Me Myself',
		timespan: '09:00 - 10:00: 1h',
		title: 'No app',
		body: {title: 'No app', start: '09:00', description: null},
		icons: [['images/undefined/navbar', ''], ['images/calendar/single', 'single participant']]
	},
	{
		name: 'high priority',
		classes: ['calendar_calEvent', 'calendar_calEventAllAccepted'],
		attributes: {full_day: 'false', id: '144', app: 'calendar', app_id: '144', start: '2026-12-15T09:00:00.000Z', owner: '5', recur_type: '0', resize: '', priority: '3'},
		id: 'event_144',
		label: '09:00 - 10:00: 1h, Urgent, Time: 09:00 - 10:00: 1h, Location:, Category:, Participants: Me Myself',
		timespan: '09:00 - 10:00: 1h',
		title: 'Urgent',
		body: {title: 'Urgent', start: '09:00', description: null},
		icons: [['images/calendar/prio_high', 'high priority'], ['images/calendar/single', 'single participant']]
	}
];

describe('calendar-event', () =>
{
	before(async function()
	{
		this.timeout(30000);
		await stubEgw();
		const css = '.cat_10 {--category-color: rgb(170, 0, 0);} :host(.cat_10) {--category-color: rgb(170, 0, 0);} ' +
			'div.cat_10, span.cat_10 {background-color: rgb(170, 0, 0);}';
		CategoryStylesheetController.url = URL.createObjectURL(new Blob([css], {type: 'text/css'}));
	});

	after(() =>
	{
		restore.reverse().forEach(undo => undo());
		CategoryStylesheetController.url = null;
	});

	beforeEach(() =>
	{
		tooltipCalls.bind = [];
		tooltipCalls.unbind = [];
		dataStore.clear();
		dataCallbacks.clear();
	});

	it('is the custom element calendar-event', () =>
	{
		assert.strictEqual(customElements.get('calendar-event'), CalendarEvent);
		assert.instanceOf(document.createElement('calendar-event'), CalendarEvent);
	});

	describe('shows', () =>
	{
		for(const {name, classes, attributes, id, label, timespan, title, body, icons} of SHOWN)
		{
			describe(name, () =>
			{
				let el : CalendarEvent;

				before(async function()
				{
					this.timeout(10000);
					el = await show(record(name), placed(name));
					// The accessible name needs the category names, which arrive asynchronously
					await new Promise(resolve => setTimeout(resolve));
					await el.updateComplete;
				});

				it('classes, data attributes, tabindex and id of the host', () =>
				{
					assert.deepEqual(Array.from(el.classList), classes);
					assert.deepEqual(Object.fromEntries(Array.from(el.attributes)
						.filter(a => a.name.startsWith('data-'))
						.map(a => [a.name.substring(5), a.value])), attributes);
					assert.strictEqual(el.getAttribute('tabindex'), '0');
					assert.strictEqual(el.id, id);
				});

				it('accessible name: the tooltip text, or the title of an event without tooltip', () =>
				{
					assert.strictEqual(el.getAttribute('aria-label'), label);
				});

				it('time span and title in the title line', () =>
				{
					assert.strictEqual(text(el.shadowRoot.querySelector('.event__header .event__timespan')), timespan);
					assert.strictEqual(text(el.shadowRoot.querySelector('.event__header .event__title')), title);
				});

				it('body', () =>
				{
					const root = el.shadowRoot;
					const small = root.querySelector('.event__body').classList.contains('event__body--small');
					assert.strictEqual(small, typeof body === 'string');
					assert.deepEqual(small ? text(root.querySelector('.event__body')) : {
						title: text(root.querySelectorAll('.event__title')[1]),
						start: text(root.querySelector('.event__start')),
						description: root.querySelector('.event__description') ? text(root.querySelector('.event__description')) : null
					}, body);
				});

				it('icons', () =>
				{
					assert.deepEqual(iconList(el.shadowRoot.querySelector('.event__icons')), icons);
				});
			});
		}

		it('accessible name: its pieces are separated', async() =>
		{
			const el = await show(record('plain timed'));
			const label = el.getAttribute('aria-label');
			assert.match(label, /^09:00 - 10:00: 1h, Meeting, /);
			assert.match(label, /, Time: 09:00 - 10:00: 1h, Location: Room 1, /);
			assert.match(label, /, Participants: \S/);
			assert.notMatch(label, /, ,|,,|, $/, 'an empty piece leaves no separator behind');
		});
	});

	it('shows a birthday or holiday as the day column makes it: named by its title, no icons, no status', async() =>
	{
		for(const name of Object.keys(PSEUDO_EVENTS))
		{
			const el = await show(record(name), placed(name));
			assert.deepEqual(Array.from(el.classList), ['calendar_calEvent', PSEUDO_EVENTS[name].class, 'calendar_calEventAllAccepted'], name);
			assert.strictEqual(el.id, 'event_' + PSEUDO_EVENTS[name].row_id, name);
			assert.strictEqual(el.getAttribute('aria-label'), PSEUDO_EVENTS[name].title, name);
			assert.strictEqual(el.getAttribute('data-full_day'), 'true', name);
			assert.isFalse(el.hasAttribute('private'), name);
			assert.strictEqual(text(el.shadowRoot.querySelector('.event__header .event__timespan')), '00:00 - 00:00: 0h', name);
			assert.lengthOf(iconList(el.shadowRoot.querySelector('.event__icons')), 0, name);
			assert.isTrue(el.shadowRoot.querySelector('.event__body').classList.contains('event__body--small'), name);
		}
	});

	it('reflects its state on the host', async() =>
	{
		const el = await show(record('private, readable'));
		assert.isTrue(el.hasAttribute('private'), 'private event');
		assert.equal(el.getAttribute('layout'), 'day');
		for(const [property, attribute] of [['readonly', 'readonly'], ['selected', 'selected'], ['dragging', 'dragging'],
			['resizing', 'resizing'], ['loading', 'loading']])
		{
			assert.isFalse(el.hasAttribute(attribute), attribute + ' not set');
			el[property] = true;
			await el.updateComplete;
			assert.isTrue(el.hasAttribute(attribute), attribute + ' reflected');
		}
		assert.exists(el.shadowRoot.querySelector('sl-spinner'), 'loading shows a spinner');
		el.layout = 'planner';
		await el.updateComplete;
		assert.equal(el.getAttribute('layout'), 'planner');

		el.value = record('plain timed');
		await el.updateComplete;
		assert.isFalse(el.hasAttribute('private'), 'not private any more');
	});

	it('always renders its slots, hidden while empty', async() =>
	{
		const el = await show(record('plain timed'));
		for(const name of ['prefix', 'suffix', 'icons', ''])
		{
			const slot = el.shadowRoot.querySelector(name ? `slot[name="${name}"]` : 'slot:not([name])');
			assert.exists(slot, `slot "${name}"`);
			assert.isTrue(slot.hasAttribute('hidden'), `empty slot "${name}" is hidden`);
		}
		const filled = await show(record('plain timed'), undefined, html`<span slot="prefix">P</span><b>more</b>`);
		assert.isFalse(filled.shadowRoot.querySelector('slot[name="prefix"]').hasAttribute('hidden'));
		assert.isFalse(filled.shadowRoot.querySelector('slot:not([name])').hasAttribute('hidden'));
		assert.isTrue(filled.shadowRoot.querySelector('slot[name="suffix"]').hasAttribute('hidden'));

		const empty = await fixture<CalendarEvent>(html`<calendar-event></calendar-event>`);
		assert.exists(empty.shadowRoot.querySelector('slot[name="icons"]'), 'slots without a value too');
	});

	it('in a planner row renders the title line only, with its parts, handle and tooltip', async() =>
	{
		const el = await show(record('everything at once'));
		el.layout = 'planner';
		el.resizable = true;
		await el.updateComplete;
		const root = el.shadowRoot;
		assert.deepEqual(Array.from(root.querySelectorAll('[part]')).map(n => n.getAttribute('part')),
			['base', 'header', 'title', 'resize-handle']);
		assert.equal(text(root.querySelector('.event__header .event__title')), record('everything at once').title);
		for(const selector of ['.event__timespan', '.event__body', '.event__icons'])
		{
			assert.isNull(root.querySelector(selector), selector + ' not rendered');
		}
		// Its slots are there, hidden while empty, so content added later shows
		assert.lengthOf(root.querySelectorAll('slot'), 4);
		assert.lengthOf(root.querySelectorAll('slot[hidden]'), 4, 'empty slots are hidden');
		assert.isAtMost(root.querySelectorAll('*').length + 1, 11, 'elements of the event, host included');
		assert.include(el.className, 'calendar_calEvent', 'host classes as in the other layouts');
		assert.isTrue(el.hasAttribute('aria-label'));

		el.dispatchEvent(new MouseEvent('mouseenter', {clientX: 5, clientY: 5}));
		await new Promise(resolve => setTimeout(resolve, 20));
		assert.lengthOf(tooltipCalls.bind, 1, 'tooltip built on hover');

		const filled = await show(record('plain timed'), undefined, html`<span slot="prefix">P</span><b>more</b>`);
		filled.layout = 'planner';
		await filled.updateComplete;
		assert.isFalse(filled.shadowRoot.querySelector('slot[name="prefix"]').hasAttribute('hidden'), 'a slot with content shows');
		assert.isFalse(filled.shadowRoot.querySelector('slot:not([name])').hasAttribute('hidden'));
		assert.isTrue(filled.shadowRoot.querySelector('slot[name="suffix"]').hasAttribute('hidden'), 'an empty one is hidden');

		// Back in a day column the full event is there again
		el.layout = 'day';
		await el.updateComplete;
		assert.exists(root.querySelector('.event__timespan'));
		assert.exists(root.querySelector('.event__body'));
	});

	describe('tooltip', () =>
	{
		const hover = async(el : HTMLElement) =>
		{
			el.dispatchEvent(new MouseEvent('mouseenter', {clientX: 5, clientY: 5}));
			await new Promise(resolve => setTimeout(resolve, 20));
		};

		it('is built on the first hover only, and again after a change', async() =>
		{
			const el = await show(record('links in description and location'));
			assert.lengthOf(tooltipCalls.bind, 0, 'nothing built before a hover');
			await hover(el);
			assert.lengthOf(tooltipCalls.bind, 1, 'built on the first hover');
			const [elem, content, isHtml, options] = tooltipCalls.bind[0];
			assert.strictEqual(elem, el);
			assert.isTrue(isHtml);
			assert.deepEqual(options, {hideonhover: false});
			assert.instanceOf(content, HTMLElement);
			assert.include(content.className, 'calendar_calEventTooltip');
			assert.equal(text(content.querySelector('h1')), 'With links');
			const links = Array.from(<NodeListOf<HTMLAnchorElement>>content.querySelectorAll('a')).map(a => [a.getAttribute('href'), a.getAttribute('target')]);
			assert.deepEqual(links, [
				['https://example.org/agenda?a=1&b=2', '_blank'], ['mailto:jane@example.org', null], ['https://example.org/room', '_blank']
			], 'links activated');

			await hover(el);
			assert.lengthOf(tooltipCalls.bind, 1, 'not built again');

			el.value = record('plain timed');
			await el.updateComplete;
			assert.include(tooltipCalls.unbind, el, 'old tooltip unbound after a change');
			await hover(el);
			assert.lengthOf(tooltipCalls.bind, 2, 'built again on the next hover');
		});

		it('is taken away while the event is resized or dragged, and not built by a hover meanwhile', async() =>
		{
			for(const state of ['resizing', 'dragging'])
			{
				tooltipCalls.bind = [];
				tooltipCalls.unbind = [];
				const el = await show(record('plain timed'));
				await hover(el);
				assert.lengthOf(tooltipCalls.bind, 1, 'built on hover');

				el[state] = true;
				await el.updateComplete;
				assert.include(tooltipCalls.unbind, el, 'unbound when ' + state);
				await hover(el);
				assert.lengthOf(tooltipCalls.bind, 1, 'built while ' + state);

				el[state] = false;
				await el.updateComplete;
				await hover(el);
				assert.lengthOf(tooltipCalls.bind, 2, 'not built again after ' + state);
			}
		});

		it('escapes the record\'s text and shows categories', async() =>
		{
			const el = await show(record('html special characters'));
			await hover(el);
			const content = tooltipCalls.bind[0][1];
			assert.notExists(content.querySelector('script'));
			assert.include(text(content.querySelector('h1')), '<b>Q&A</b>');

			const categorised = await show(record('several categories'));
			await hover(categorised);
			const second = tooltipCalls.bind[1][1];
			assert.include(text(second), 'Category: Customer, Flight <intl>');
			assert.deepEqual(Array.from((<NodeListOf<HTMLElement>>second.querySelectorAll('.calendar_calEventCategoryIcons et2-image'))).map(i => i.getAttribute('src')), ['flight.svg']);
		});

		it('does not show the whitespace of its markup in a box that keeps line breaks', async() =>
		{
			const el = await show(record('plain timed'));
			await hover(el);
			const content = <HTMLElement>tooltipCalls.bind[0][1];
			// The page's tooltip box keeps the line breaks of plain text tooltips
			const box = document.createElement('div');
			box.style.cssText = 'white-space: pre-wrap; width: 20em;';
			box.append(content);
			document.body.append(box);
			try
			{
				const time = <HTMLElement>content.querySelector('.calendar_calEventLabel').parentElement;
				const line = parseFloat(getComputedStyle(time).fontSize) * 1.5;
				assert.isBelow(time.getBoundingClientRect().height, line, 'the time is one line');
			}
			finally
			{
				box.remove();
			}
		});

		it('is not built for an event without application id, nor on a mobile device', async() =>
		{
			const birthday = await show(record('birthday'));
			await hover(birthday);
			const mobile = await fixture<CalendarEvent>(html`<calendar-event mobile .value=${record('plain timed')}></calendar-event>`);
			await hover(mobile);
			assert.lengthOf(tooltipCalls.bind, 0);
		});
	});

	describe('data cache', () =>
	{
		it('registers for its record while connected, and stores a record the cache does not have', async() =>
		{
			const value = record('plain timed');
			const el = await show(value);
			const uid = 'calendar::' + value.row_id;
			assert.lengthOf(dataCallbacks.get(uid) || [], 1, 'registered');
			assert.strictEqual(dataStore.get(uid), value, 'stored');

			el.value = record('series occurrence');
			await el.updateComplete;
			assert.lengthOf(dataCallbacks.get(uid), 0, 'old registration removed');
			assert.lengthOf(dataCallbacks.get('calendar::' + EVENTS['series occurrence'].row_id), 1, 'new one');

			el.remove();
			assert.lengthOf(dataCallbacks.get('calendar::' + EVENTS['series occurrence'].row_id), 0, 'unregistered when removed');
		});

		it('follows a change in the cache, without classes of the record before', async() =>
		{
			const before = record('private, not readable');
			const uid = 'calendar::' + before.row_id;
			dataStore.set(uid, before);
			const el = await show(before);
			assert.isTrue(el.classList.contains('rowNoEdit'));
			el.classList.add('added_by_someone_else');

			// The same event, changed by its owner
			const after = {...record('plain timed'), id: before.id, row_id: before.row_id, app_id: before.app_id};
			setTimeout(() => stubs.dataStoreUID(uid, after));
			const event = await oneEvent(el, 'et2-event-update');
			assert.deepEqual(event.detail.value, after);
			assert.strictEqual(event.detail.previous, before);
			await el.updateComplete;

			assert.deepEqual(el.value, after);
			assert.notStrictEqual(el.value, after, 'shows a copy of the cached record');
			const expected = eventClasses(checkEventValues(after), CURRENT_USER);
			assert.deepEqual(Array.from(el.classList).filter(c => c !== 'added_by_someone_else'), expected);
			assert.isTrue(el.classList.contains('added_by_someone_else'), 'classes of others stay');
			assert.equal(text(el.shadowRoot.querySelector('.event__body .event__title')), 'Meeting');
		});

		it('leaves the record alone when the update is cancelled, and hides when deleted', async() =>
		{
			const value = record('plain timed');
			const el = await show(value);
			const cancel = (e : Event) => e.preventDefault();
			el.addEventListener('et2-event-update', cancel);
			stubs.dataStoreUID('calendar::100', record('me rejected'));
			await el.updateComplete;
			assert.strictEqual(el.value, value, 'cancelled');
			el.removeEventListener('et2-event-update', cancel);

			stubs.dataStoreUID('calendar::100', null);
			await el.updateComplete;
			assert.isTrue(el.hidden, 'deleted');

			el.value = record('plain timed');
			await el.updateComplete;
			assert.isFalse(el.hidden, 'shown again with a new value from its parent');
		});

		it('keeps the value its parent gave it when it is connected, also a changed copy of the cached record', async() =>
		{
			const cached = record('plain timed');
			dataStore.set('calendar::100', cached);
			let updates = 0;
			const count = () => updates++;
			document.addEventListener('et2-event-update', count);
			try
			{
				// The parent passes a copy with its own day
				const copy = {...cached, date: '20261216'};
				const el = await show(copy);
				assert.strictEqual(el.value, copy, 'first connect');
				assert.equal(updates, 0, 'no update on registration');

				// One real update, then the element is moved (disconnected and connected again)
				stubs.dataStoreUID('calendar::100', {...cached, title: 'Changed'});
				await el.updateComplete;
				assert.equal(updates, 1);
				const shown = el.value;
				const parent = el.parentElement;
				el.remove();
				parent.append(el);
				await el.updateComplete;
				assert.equal(updates, 1, 'no update on reconnect');
				assert.strictEqual(el.value, shown, 'value kept on reconnect');

			}
			finally
			{
				document.removeEventListener('et2-event-update', count);
			}
		});
	});

	it('shows a new record as if it were the first, with no classes of the record before', async() =>
	{
		for(const [first, second] of REDRAWS)
		{
			const el = await show(record(first), placed(first));
			el.value = record(second);
			el.placement = placed(second);
			await el.updateComplete;
			const fresh = await show(record(second), placed(second));
			const name = first + ', then ' + second;
			assert.deepEqual(
				{classes: Array.from(el.classList), private: el.hasAttribute('private'), title: text(el.shadowRoot.querySelector('.event__body'))},
				{classes: Array.from(fresh.classList), private: false, title: text(fresh.shadowRoot.querySelector('.event__body'))},
				name);
		}
		// The server's classes of a record the user may not edit do not stay on the next one
		const el = await show(record('private, not readable'));
		assert.include(Array.from(el.classList), 'rowNoEdit');
		el.value = record('plain timed');
		await el.updateComplete;
		assert.notInclude(Array.from(el.classList), 'rowNoEdit');
	});

	it('never writes into the record it is given', async() =>
	{
		for(const name of ['plain timed', 'whole day, non-blocking', 'everything at once', 'multi-day timed', 'birthday'])
		{
			const value = record(name);
			const frozen = JSON.stringify(value);
			const el = await show(value, placed(name));
			el.layout = 'planner';
			el.dispatchEvent(new MouseEvent('mouseenter'));
			await new Promise(resolve => setTimeout(resolve, 10));
			assert.equal(JSON.stringify(value), frozen, name);
		}
	});

	it('is focusable and has an accessible name', async() =>
	{
		const el = await show(record('plain timed'));
		assert.equal(el.getAttribute('tabindex'), '0');
		assert.equal(el.getAttribute('role'), 'article');
		el.focus();
		assert.strictEqual(document.activeElement, el);
		assert.match(el.getAttribute('aria-label'), /^09:00 - 10:00: 1h, Meeting/);
	});

	describe('placed by custom properties', () =>
	{
		it('in a day column, from minutes and lanes', async() =>
		{
			const column = await fixture<HTMLElement>(html`
				<div style="position: relative; height: 1440px; width: 1000px">
					<calendar-event style="--start: 540; --end: 600; --lane: 0; --lanes: 1" .value=${record('plain timed')}></calendar-event>
					<calendar-event style="--start: 600; --end: 690; --lane: 0; --lanes: 2" .value=${record('90 minutes')}></calendar-event>
					<calendar-event style="--start: 600; --end: 630; --lane: 1; --lanes: 2" .value=${record('30 minutes')}></calendar-event>
				</div>`);
			const [single, first, second] = Array.from(column.querySelectorAll('calendar-event'));
			await (<CalendarEvent>second).updateComplete;
			const box = (el : Element) =>
			{
				const style = getComputedStyle(el);
				// Whole pixels: browsers round percentages differently
				const px = (value : string) => Math.round(parseFloat(value)) + 'px';
				return [px(style.top), px(style.height), px(style.left), px(style.right), style.zIndex];
			};
			assert.deepEqual(box(single), ['540px', '60px', '60px', '20px', '20']);
			assert.deepEqual(box(first), ['600px', '90px', '60px', '300px', '20']);
			assert.deepEqual(box(second), ['600px', '30px', '530px', '20px', '21']);
		});

		it('in a day column that shows only some minutes of the day, relative to them', async() =>
		{
			// 9:00 - 17:00 in 480px: one px per minute, from 9:00
			const column = await fixture<HTMLElement>(html`
				<div style="position: relative; height: 480px; width: 1000px; --day-shown-start: 540; --day-shown-minutes: 480">
					<calendar-event style="--start: 600; --end: 660; --lane: 0; --lanes: 1" .value=${record('plain timed')}></calendar-event>
					<calendar-event style="--start: 360; --end: 420; --lane: 0; --lanes: 1" .value=${record('plain timed')}></calendar-event>
				</div>`);
			const [ten, six] = Array.from(column.querySelectorAll('calendar-event'));
			const top = column.getBoundingClientRect().top;
			assert.approximately(ten.getBoundingClientRect().top - top, 60, 0.5);
			assert.approximately(ten.getBoundingClientRect().height, 60, 0.5);
			assert.approximately(six.getBoundingClientRect().bottom - top, -120, 0.5);
		});

		it('in a planner row, from a position along the row and lanes', async() =>
		{
			const row = await fixture<HTMLElement>(html`
				<div style="position: relative; height: 40px; width: 1000px">
					<calendar-event layout="planner" style="--left: 25; --width: 50; --lane: 1; --lanes: 2"
									.value=${record('multi-day timed')}></calendar-event>
				</div>`);
			const style = getComputedStyle(row.querySelector('calendar-event'));
			assert.deepEqual([style.left, style.width, style.top, style.height], ['250px', '500px', '20px', '20px']);
		});
	});

	describe('small state', () =>
	{
		const sized = async(height : string, name = 'plain timed', layout = 'day') =>
		{
			const column = await fixture<HTMLElement>(html`
				<div style="position: relative; height: ${height}; width: 300px; font-size: 16px">
					<calendar-event layout=${layout} style="--start: 0; --end: 1440" .value=${record(name)}
									.placement=${placed(name)}></calendar-event>
				</div>`);
			const el = <CalendarEvent>column.querySelector('calendar-event');
			await el.updateComplete;
			// ResizeObserver reports after layout
			await nextFrame();
			await nextFrame();
			await el.updateComplete;
			return el;
		};

		it('is set from the lines that fit', async() =>
		{
			const one = await sized('20px');
			assert.isTrue(one.small);
			assert.equal(one.getAttribute('visible-lines'), '1');
			const three = await sized('50px');
			assert.isTrue(three.hasAttribute('small'));
			assert.equal(three.getAttribute('visible-lines'), '3');
			const tall = await sized('200px');
			assert.isFalse(tall.hasAttribute('small'));
			assert.equal(tall.getAttribute('visible-lines'), '12');
		});

		it('follows a change of size', async() =>
		{
			const el = await sized('200px');
			el.parentElement.style.height = '20px';
			await nextFrame();
			await nextFrame();
			await el.updateComplete;
			assert.isTrue(el.small);
		});

		it('cuts a text longer than the event to whole lines below the title line, ending in an ellipsis', async() =>
		{
			const long = {...record('plain timed'), description: Array(60).fill('word').join(' ')};
			const column = await fixture<HTMLElement>(html`
				<div style="position: relative; height: 100px; width: 200px; font-size: 16px">
					<calendar-event style="--start: 0; --end: 1440" .value=${long}></calendar-event>
				</div>`);
			const el = <CalendarEvent>column.querySelector('calendar-event');
			await el.updateComplete;
			await nextFrame();
			await nextFrame();
			await el.updateComplete;
			const lines = el.visibleLines;
			assert.isAtLeast(lines, 4);
			const text = el.shadowRoot.querySelector<HTMLElement>('.event__text');
			const line = parseFloat(getComputedStyle(text).lineHeight);
			const box = text.getBoundingClientRect();
			// All lines but the title line, whole, inside the event
			assert.approximately(box.height, (lines - 1) * line, 1);
			assert.isAtMost(box.bottom, el.getBoundingClientRect().bottom + 0.5);
			assert.equal(getComputedStyle(text).webkitLineClamp, String(lines - 1));
		});

		it('does not cut a text that fits', async() =>
		{
			const short = {...record('plain timed'), description: 'Short'};
			const column = await fixture<HTMLElement>(html`
				<div style="position: relative; height: 200px; width: 200px; font-size: 16px">
					<calendar-event style="--start: 0; --end: 1440" .value=${short}></calendar-event>
				</div>`);
			const el = <CalendarEvent>column.querySelector('calendar-event');
			await el.updateComplete;
			await nextFrame();
			await nextFrame();
			const text = el.shadowRoot.querySelector<HTMLElement>('.event__text');
			assert.isBelow(text.getBoundingClientRect().height, (el.visibleLines - 1) * parseFloat(getComputedStyle(text).lineHeight) - 1);
		});

		it('is never set in a planner row or for an event on top of the day', async() =>
		{
			assert.isFalse((await sized('20px', 'plain timed', 'planner')).small);
			assert.isFalse((await sized('20px', 'whole day, non-blocking')).small);
		});
	});

	it('takes its colour from the category stylesheet, loaded once', async() =>
	{
		const el = await show(record('one category'));
		const other = await show(record('several categories'));
		await CategoryStylesheetController.load();
		await nextFrame();
		const base = el.shadowRoot.querySelector('.event');
		assert.equal(getComputedStyle(base).backgroundColor, 'rgb(170, 0, 0)');
		assert.isTrue(base.classList.contains('cat_10'));
		const sheets = (e : CalendarEvent) => e.shadowRoot.adoptedStyleSheets;
		assert.strictEqual(sheets(el)[sheets(el).length - 1], sheets(other)[sheets(other).length - 1], 'one shared sheet');

		const plain = await show(record('plain timed'));
		assert.notEqual(getComputedStyle(plain.shadowRoot.querySelector('.event')).backgroundColor, 'rgb(170, 0, 0)');
	});

	it('takes the colour of a global category from the global sheet, next to the calendar one', async() =>
	{
		const single = CategoryStylesheetController.url;
		const sheet = (css : string) => URL.createObjectURL(new Blob([css], {type: 'text/css'}));
		// The global categories' sheet has the event's category, the calendar's sheet another one
		CategoryStylesheetController.url = [
			sheet(':host(.cat_10) {--category-color: rgb(0, 0, 170);} div.cat_10 {background-color: rgb(0, 0, 170);}'),
			sheet(':host(.cat_99) {--category-color: rgb(0, 170, 0);}')
		];
		try
		{
			await CategoryStylesheetController.load();
			const el = await show(record('one category'));
			await nextFrame();
			assert.equal(getComputedStyle(el.shadowRoot.querySelector('.event')).backgroundColor, 'rgb(0, 0, 170)');
			assert.lengthOf(CategoryStylesheetController.sheets, 2, 'both sheets adopted');
		}
		finally
		{
			CategoryStylesheetController.url = single;
			await CategoryStylesheetController.load();
		}
	});

	describe('actions', () =>
	{
		const actionHost = () =>
		{
			const manager = new EgwActionManager();
			manager.updateActions({open: {caption: 'Open'}, copy: {caption: 'Copy'}}, 'calendar');
			const objectManager = new EgwActionObjectManager('calendar_test_view', manager);
			return {objectManager, actionLinks: () => ['open', 'copy']};
		};

		it('creates its action object in the view\'s object manager only when asked', async() =>
		{
			const host = actionHost();
			const el = await show(record('series occurrence'));
			el.actionHost = host;
			await el.updateComplete;
			assert.isNull(el.actionObject, 'nothing created at render');
			assert.lengthOf(host.objectManager.children, 0);

			const object = el.ensureActionObject();
			assert.equal(object.id, 'calendar::300:1797325200');
			assert.strictEqual(object.parent, host.objectManager);
			assert.strictEqual(object.findActionTargetHandler, host.objectManager, 'leaves DOM events to the view');
			assert.strictEqual(object.iface.getDOMNode(), el);
			assert.strictEqual(el.ensureActionObject(), object, 'created once');

			el.remove();
			assert.lengthOf(host.objectManager.children, 0, 'removed with the event');
		});

		it('shares one object between elements of the same record, removed only by the element it points at', async() =>
		{
			const host = actionHost();
			const outer = await fixture<HTMLElement>(html`
				<div>
					<calendar-event .actionHost=${host} .value=${record('multi-day timed')}></calendar-event>
					<calendar-event .actionHost=${host} .value=${record('multi-day timed')}></calendar-event>
				</div>`);
			const [first, second] = <CalendarEvent[]>Array.from(outer.querySelectorAll('calendar-event'));
			await second.updateComplete;

			const object = first.ensureActionObject();
			assert.strictEqual(second.ensureActionObject(), object, 'one object per record');
			assert.lengthOf(host.objectManager.children, 1);
			assert.strictEqual(object.iface.getDOMNode(), second, 'points at the element asked last');

			first.remove();
			assert.lengthOf(host.objectManager.children, 1, 'not removed by the element it does not point at');
			assert.strictEqual(first.actionObject, null);

			outer.append(first);
			await first.updateComplete;
			assert.strictEqual(first.ensureActionObject(), object, 'taken over again');
			second.remove();
			assert.lengthOf(host.objectManager.children, 1, 'still there for the first');
			first.remove();
			assert.lengthOf(host.objectManager.children, 0, 'removed by the element it points at');

			// An object that was removed is not used again
			outer.append(first);
			await first.updateComplete;
			const renewed = first.ensureActionObject();
			assert.notStrictEqual(renewed, object);
			assert.include(host.objectManager.children, renewed);
		});

		it('removes its object when the record is deleted', async() =>
		{
			const host = actionHost();
			const el = await show(record('plain timed'));
			el.actionHost = host;
			el.ensureActionObject();
			stubs.dataStoreUID('calendar::100', null);
			assert.lengthOf(host.objectManager.children, 0);
			assert.isNull(el.actionObject);
		});

		it('takes no actions through the widget\'s actions', async() =>
		{
			const el = await show(record('plain timed'));
			el.actions = {open: {caption: 'Open'}};
			await el.updateComplete;
			assert.isNull(el.actionObject);
			assert.isNull(el.ensureActionObject());
		});

		it('has none when read-only or without action host', async() =>
		{
			const el = await show(record('plain timed'));
			assert.isNull(el.ensureActionObject(), 'no action host');
			el.actionHost = actionHost();
			el.readonly = true;
			await el.updateComplete;
			assert.isNull(el.ensureActionObject(), 'read-only');
		});
	});

	it('opens a single event without asking, and does nothing without a value', async() =>
	{
		const el = await show(record('plain timed'));
		const answers = [];
		el.recurPrompt((button, data) => answers.push([button, data.app_id]));
		assert.deepEqual(answers, [['single', '100']]);

		const empty = await fixture<CalendarEvent>(html`<calendar-event></calendar-event>`);
		empty.recurPrompt((button) => answers.push([button]));
		empty.seriesSplitPrompt((button) => answers.push([button]));
		assert.lengthOf(answers, 1);
	});

	it('is as high in a list as its box', async() =>
	{
		const el = await fixture<CalendarEvent>(html`<calendar-event layout="list" .value=${record('plain timed')}></calendar-event>`);
		assert.equal(el.getBoundingClientRect().height, el.shadowRoot.querySelector('.event').getBoundingClientRect().height);
	});

	it('runs a custom onclick handler alone', async() =>
	{
		const outer = await fixture<HTMLElement>(html`<div><calendar-event .value=${record('plain timed')}></calendar-event></div>`);
		const el = <CalendarEvent>outer.firstElementChild;
		let handled = null, bubbled = false;
		outer.addEventListener('click', () => bubbled = true);
		el.onclick = (event, widget) => { handled = widget; return false; };
		await elementUpdated(el);
		el.click();
		assert.strictEqual(handled, el);
		assert.isFalse(bubbled);
	});
});
