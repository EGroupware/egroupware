/*
 * EGroupware calendar: one day (of one owner) of a time grid
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import {html, LitElement, nothing, PropertyValues} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {state} from "lit/decorators/state.js";
import {classMap} from "lit/directives/class-map.js";
import {ifDefined} from "lit/directives/if-defined.js";
import {repeat} from "lit/directives/repeat.js";
import {styleMap} from "lit/directives/style-map.js";
import {Et2Widget, styleList} from "../../../api/js/etemplate/Et2Widget/Et2Widget";
import {HasSlotController} from "../../../api/js/etemplate/Et2Widget/slot";
import {egwIsMobile} from "../../../api/js/egw_action/egw_action_common";
import {formatTime} from "../../../api/js/etemplate/Et2Date/Et2Date";
import "../CalendarEvent/CalendarEvent";
import type {CalendarEvent, CalendarEventActionHost, CalendarEventUpdateDetail} from "../CalendarEvent/CalendarEvent";
import {EVENT_UID_PREFIX} from "../eventInfo";
import {HiddenEventsController, HiddenSide} from "../controllers/HiddenEventsController";
import {VisibleSizeController} from "../controllers/VisibleSizeController";
import {groupMembers, groupsToLookUp, lookUpGroupMembers} from "../groupMembers";
import {EventRecord, OptionEntry} from "../eventInfo";
import {DAY_NAMES, eventDateString, SHORT_DAY_NAMES, startOfDay, toEventDate, ymd} from "../layout/dates";
import {compareDayEvents, dayLanes, DayEventLayout, DayPlacement, WholeDayOnTop} from "../layout/dayLanes";
import {daywiseCacheId, daywiseListChanges, ownerCheck, sameDayCheck, statusCheck} from "../layout/dayLists";
import {Holiday, holidaysAsEvents, isBirthday} from "../layout/holidays";
import type {CalendarChangeDetail} from "../CalendarView/CalendarView";
import {normalizeOwner, referenceMonth as rangeReferenceMonth, todayDate, toViewDate} from "../CalendarView/CalendarView";
import {CalendarWidgetTree} from "../CalendarView/CalendarWidgetTree";
import styles from "./CalendarDayColumn.styles";

/**
 * A time span the day highlights, eg. the time slot under the pointer, the range dragged for a
 * new event or where a dragged event would go
 */
export interface CalendarDayMarker
{
	/** Start and end in minutes from midnight; not used for a whole-day or list marker */
	start : number;
	end : number;
	/** In the all-day area */
	wholeDay : boolean;
	/** Text shown in it, eg. the time span */
	label? : string;
	/** What it is for: the slot under the pointer, a new event, a drop target, a new end */
	kind : "hover" | "create" | "drop" | "resize";
}

/** The parts of a day a point can be in */
export type CalendarDayArea = "title" | "all-day" | "events";

/**
 * @summary One day of one owner (or several owners) in a time grid: its header with the date and
 * the all-day events, and its events by time or as a list.
 *
 * The day shows the events the data cache lists for its date and owner: while connected it is
 * registered for the cache's day list (`calendar_daywise::<Ymd>[-<owner>]`) and shows the events
 * whose records are in the cache, belong to the owner and are on the day.  A change of date or
 * owner registers for the other list; only the events that changed are added or removed.  The
 * records are never changed; each is shown by a `calendar-event`.
 *
 * With `granularity` above 0 the events are placed by time (custom properties `--start`, `--end`,
 * `--lane`, `--lanes` on each event, from the day's lanes), whole-day events as
 * one line each in the all-day area of the header (which ones, see `wholeDay`).  With granularity
 * 0 the day is a list: all events one line each, in order, the all-day area is not shown.
 *
 * Holidays and birthdays mark the date in the header (and give its tooltip); shown as events
 * instead on a mobile device or when the user's preference says so.  Today, past days and days of
 * another month than the one shown are marked.
 *
 * Events out of view get an indicator: above or below the day when events are placed by time
 * (with the time grid's `hiddenEvents`), at the bottom of the list in list mode.  Clicking it
 * scrolls to the events (`fixed` false), or asks for the day view (`fixed`, list mode).
 *
 * The host carries `data-date` (Ymd) and `data-owner` (comma separated) for outside code.
 *
 * @slot header - Replaces the day's title (the date, or the owner's name). It keeps the title's height and the line under it.
 * @slot footer - Below the day's events.
 *
 * @event {CustomEvent<CalendarChangeDetail>} et2-change - The user clicked the day's title or a
 *    "more events" indicator that leads to the day: detail `{view: "day", date, startDate, endDate}`.
 *
 * @csspart header - Title, all-day area and the indicator of events above.
 * @csspart title - The date, or the owner's name.
 * @csspart all-day - Whole-day events, one line each.
 * @csspart events - The events placed by time, or the list.
 * @csspart hidden-before - Indicator of events above the visible part.
 * @csspart hidden-after - Indicator of events below the visible part, or not fitting the list.
 * @csspart marker - The highlighted time span or all-day area, see `marker`.
 *
 * @cssproperty [--daycol-marker-background=rgba(45, 99, 147, 0.25)] - The marker of a new event, a drop target or a new end.
 * @cssproperty [--daycol-hover-background=rgba(45, 99, 147, 0.1)] - The marker of the time slot under the pointer.
 * @cssproperty [--daycol-border-color=var(--sl-color-neutral-400, silver)] - Lines between the days.
 * @cssproperty [--daycol-title-background=var(--sl-color-neutral-100)] - Background of the title.
 * @cssproperty [--daycol-owner-title-color=white] - Text of a title showing an owner's name.
 * @cssproperty [--daycol-owner-title-background=#2D6393] - Background of a title showing an owner's name.
 * @cssproperty [--daycol-today-color=var(--sl-color-sky-900)] - Text of today's title.
 * @cssproperty [--current-day-color] - Background of today's title.
 * @cssproperty [--daycol-holiday-background=rgba(103, 159, 210, 0.5)] - Background of a holiday's title.
 * @cssproperty [--daycol-other-background=rgba(200, 200, 200, 0.1)] - Background of a past day, or a day of another month.
 * @cssproperty [--daycol-all-day-lines=3] - Lines of whole-day events shown before the area is cut off; hovered, the area drops down over the events to show the rest.  Printed, all are shown.
 * @cssproperty [--event-opacity] - Set to 0.7 on past days, read by the events.
 * @cssproperty [--day-shown-start=0] - Minute of the day at the top of the events placed by time (set by a time grid cut to the working hours); read by the events and the marker.
 * @cssproperty [--day-shown-minutes=1440] - How many minutes the events placed by time show, from `--day-shown-start` on.
 * @cssproperty [--daycol-hidden-list-max-height=12em] - Greatest height of the opened list of events before or after the visible hours; a longer list scrolls. A time grid sets it to the height of its visible hours.
 */
@customElement("calendar-daycol")
export class CalendarDayColumn extends CalendarWidgetTree(Et2Widget(LitElement))
{
	static get styles()
	{
		return [
			...styleList(super.styles),
			styles
		];
	}

	/**
	 * The day: a Date (midnight, user time), "Ymd" or an ISO string.  Read as a Date.
	 */
	@property({attribute: false, noAccessor: true})
	set date(value : Date | string | null)
	{
		const old = this._date;
		const date = toViewDate(value);
		this._date = date ? startOfDay(date) : null;
		if(old?.getTime() !== this._date?.getTime())
		{
			this.requestUpdate("date", old);
		}
	}

	get date() : Date | null
	{
		return this._date;
	}

	/**
	 * Whose events are shown: one id, a list, or a comma separated string; 0 is the current user.
	 * Read as a list of string ids.
	 */
	@property({attribute: false, noAccessor: true})
	set owner(value : string | number | (string | number)[])
	{
		const old = this._owner;
		const owner = normalizeOwner(value, this._currentUser());
		if(old.join(",") !== owner.join(","))
		{
			this._owner = owner;
			this.requestUpdate("owner", old);
		}
	}

	get owner() : string[]
	{
		return this._owner;
	}

	/**
	 * Minutes per time row of the grid; 0 shows the events as a list
	 */
	@property({type: Number})
	granularity = 30;

	/**
	 * Which whole-day events (00:00 - 23:59) go to the all-day area as one line: `non-blocking`
	 * ones only, `all`, `all-but-own` (all except those the user takes part in) or `none`
	 */
	@property({type: String, attribute: "whole-day"})
	wholeDay : WholeDayOnTop = "non-blocking";

	/**
	 * Shown as title instead of the date (eg. the owner's name when a day shows one owner per
	 * column)
	 */
	@property({type: String})
	label = "";

	/**
	 * Do not show the title (eg. in rows after the first, when all rows show the same days); the
	 * all-day area stays.  Attribute `no-title`.
	 */
	@property({type: Boolean, reflect: true, attribute: "no-title"})
	noTitle = false;

	/**
	 * Nothing can be clicked or changed
	 */
	@property({type: Boolean, reflect: true})
	readonly = false;

	/**
	 * The time grid this day is in does not scroll (it is cut to the working hours): the
	 * indicators of events out of view lead to the day view instead of scrolling
	 */
	@property({type: Boolean, reflect: true})
	fixed = false;

	/**
	 * The month (1 - 12) the view is in; a day of another month is marked.  0: none is marked.
	 * Default: the month of the day itself.
	 */
	@property({type: Number, attribute: "reference-month"})
	referenceMonth : number | null = null;

	/**
	 * The events shown, from the data cache.  May be set directly, eg. for a day that is not
	 * registered; the records are not changed.
	 */
	@property({attribute: false})
	events : EventRecord[] = [];

	/**
	 * The owners that can be chosen, with the members of groups and resource lists in `resources`;
	 * decides which events belong to an owner that is a group or list
	 */
	@property({attribute: false})
	ownerOptions : OptionEntry[] | null = null;

	/**
	 * The status filter of the calendar ("all", "accepted", "owner", ...); with "owner" an event
	 * also belongs to its owner, not only to its participants
	 */
	@property({type: String, attribute: "status_filter"})
	statusFilter = "";

	/**
	 * Called for each event before it is shown; an event waits for the promise it returns, and
	 * returning null hides it.  Default: none, every event is shown at once.
	 */
	@property({attribute: false})
	prepareEvent : ((event : any) => Promise<unknown> | null) | null = null;

	/**
	 * Where the events' action objects go, see CalendarEventActionHost; none: no actions
	 */
	@property({attribute: false})
	actionHost : CalendarEventActionHost | null = null;

	/**
	 * Reports events out of the visible part of the scroll container the day is in.  Without it
	 * (and in list mode) the day has no indicators of events above or below.
	 */
	@property({attribute: false})
	hiddenEvents : HiddenEventsController | null = null;

	/**
	 * Events ending on this day that are placed by time may be resized at their bottom edge (the
	 * view handles the resizing); not whole-day events, and nothing when the day is read-only
	 */
	@property({type: Boolean})
	resizableEvents = false;

	/**
	 * The time span (or the all-day area) to highlight, set by the view; null for none.
	 * `{start, end, wholeDay, label?, kind}`: start and end in minutes from midnight, `kind` what it
	 * is for: `hover` (the slot under the pointer), `create` (a range dragged for a new event), `drop`
	 * (where a dragged event would go) or `resize` (the new end of an event).
	 */
	@property({attribute: false})
	marker : CalendarDayMarker | null = null;

	/**
	 * State: list mode (granularity 0), attribute `list`
	 */
	@property({type: Boolean, reflect: true})
	list = false;

	/** State: the day is today */
	@property({type: Boolean, reflect: true})
	today = false;

	/** State: the day is before today */
	@property({type: Boolean, reflect: true})
	past = false;

	/** State: the day is in another month than `referenceMonth`, attribute `different-month` */
	@property({type: Boolean, reflect: true, attribute: "different-month"})
	differentMonth = false;

	/** State: a holiday, attribute `holiday` */
	@property({type: Boolean, reflect: true})
	holiday = false;

	/** State: someone's birthday, attribute `birthday` */
	@property({type: Boolean, reflect: true})
	birthday = false;

	@state()
	private _holidays : Holiday[] = [];

	/** Out-of-view events: element => side */
	@state()
	private _hidden = new Map<CalendarEvent, HiddenSide>();

	/**
	 * Indicator colour of each out-of-view event, with the record it was read for.  Read when the
	 * event is reported out of view: the report comes after the page was laid out, so reading the
	 * style then costs nothing, where reading it while rendering would force a style update.
	 */
	private _hiddenColors = new Map<CalendarEvent, { value : EventRecord | null, color : string }>();


	private _date : Date | null = null;
	private _owner : string[] = [];
	/** Cache id registered for */
	private _registeredId = "";
	/** Counts data callbacks, so a late answer of an older one is dropped */
	private _dataRun = 0;
	/** Layout of the current events */
	private _layout : { lanes : DayEventLayout<any>[][], onTop : DayEventLayout<any>[], list : EventRecord[] } =
		{lanes: [], onTop: [], list: []};
	/**
	 * Placement handed to each shown event, by row_id.  An event gets the same object again as long
	 * as its fields are the same, so a change elsewhere in the day does not update it.
	 */
	private _placements = new Map<string, DayPlacement>();
	/** The all-day content the overflow was last checked for, see _scheduleAllDayCheck() */
	private _allDayChecked : string | null = null;
	/** Animation frame of a pending all-day overflow check */
	private _allDayFrame : number | null = null;
	/** Event elements given to a HiddenEventsController */
	private _watched = new Map<CalendarEvent, HiddenEventsController>();

	private _slots = new HasSlotController(<any>this, "header", "footer");
	private _ownHidden = new HiddenEventsController(this, {
		root: () => this.list ? this.shadowRoot?.querySelector(".daycol__events") : null,
		// Entries under the "x event(s)" line at the bottom count as hidden: the line is in the
		// list's bottom padding, whose height _listSize reports
		rootMargin: () => this._listPadding === null ? null : `0px 0px -${this._listPadding}px 0px`,
		// An entry cut by that line is listed under it, not shown cut
		whole: true
	});
	/** Height of the list's bottom padding in px, null until it was measured */
	private _listPadding : number | null = null;
	private _listSize = new VisibleSizeController(this, {
		target: () => this.list ? this.shadowRoot?.querySelector(".daycol__list") : null,
		callback: (_size, entries) => this._listResized(entries)
	});
	private _allDaySize = new VisibleSizeController(this, {
		target: () => this.shadowRoot?.querySelector(".daycol__all-day"),
		callback: () => this._checkAllDayOverflow()
	});

	constructor()
	{
		super();
		this._dataCallback = this._dataCallback.bind(this);
		this._handleEventUpdate = this._handleEventUpdate.bind(this);
	}

	connectedCallback()
	{
		super.connectedCallback();
		this.addEventListener("et2-event-update", this._handleEventUpdate);
		this._register();
	}

	disconnectedCallback()
	{
		super.disconnectedCallback();
		this.removeEventListener("et2-event-update", this._handleEventUpdate);
		this._unregister();
		this._unwatchAll();
		if(this._allDayFrame !== null)
		{
			window.cancelAnimationFrame(this._allDayFrame);
			this._allDayFrame = null;
		}
		// Checked again once connected and rendered
		this._allDayChecked = null;
	}

	/**
	 * The cache id of the day list this day shows
	 */
	get cacheId() : string
	{
		return this._date ? daywiseCacheId(this._date, this._owner, this._currentUser()) : "";
	}

	/**
	 * The events in the order they are shown: all-day events, then by time (in list mode: the list)
	 */
	get shownEvents() : EventRecord[]
	{
		if(this.list)
		{
			return [...this._layout.list];
		}
		return [...this._layout.onTop.map(l => l.event),
			...this._layout.lanes.flat().filter(l => !l.whole_day_on_top).sort((a, b) => a.start_m - b.start_m || a.lane - b.lane).map(l => l.event)];
	}

	/**
	 * The part of the day at a vertical position (client coordinates): the title, the all-day area
	 * (the rest of the header) or the events.  The header stays on top while the events scroll
	 * under it, so it is checked first.  Null above or below the day, or before it is laid out.
	 */
	areaAt(clientY : number) : CalendarDayArea | null
	{
		const header = this.shadowRoot?.querySelector<HTMLElement>(".daycol__header")?.getBoundingClientRect();
		const events = this.shadowRoot?.querySelector<HTMLElement>(".daycol__events")?.getBoundingClientRect();
		if(!header || !events)
		{
			return null;
		}
		if(clientY >= header.top && clientY < header.bottom)
		{
			const title = this.shadowRoot.querySelector<HTMLElement>(".daycol__title")?.getBoundingClientRect();
			return title && title.height && clientY >= title.top && clientY < title.bottom ? "title" : "all-day";
		}
		if(clientY >= events.top && clientY <= events.bottom)
		{
			return "events";
		}
		return null;
	}

	/**
	 * The time of day at a vertical position (client coordinates) of the events placed by time: the
	 * minutes from midnight, not rounded, kept within the minutes the events part shows (the whole
	 * day, or what `--day-shown-start` and `--day-shown-minutes` say).  Null in list mode or before
	 * the day is laid out.
	 *
	 * @param clientY
	 * @param clientX not used: the time runs down the day
	 */
	minuteAt(clientY : number, clientX? : number) : number | null
	{
		const part = this.shadowRoot?.querySelector<HTMLElement>(".daycol__events");
		const events = part?.getBoundingClientRect();
		if(this.list || !events?.height)
		{
			return null;
		}
		const style = getComputedStyle(part);
		const shownStart = parseFloat(style.getPropertyValue("--day-shown-start")) || 0;
		const shownMinutes = parseFloat(style.getPropertyValue("--day-shown-minutes")) || 1440;
		const fraction = Math.min(Math.max((clientY - events.top) / events.height, 0), 1);
		return Math.min(Math.max(shownStart + fraction * shownMinutes, 0), 1440);
	}

	willUpdate(changedProperties : PropertyValues)
	{
		super.willUpdate(changedProperties);
		if(changedProperties.has("granularity"))
		{
			this.list = !(this.granularity > 0);
		}
		if(changedProperties.has("date") || changedProperties.has("referenceMonth"))
		{
			this._updateDayState();
		}
		if(changedProperties.has("date") || changedProperties.has("owner"))
		{
			this.dataset.date = this._date ? ymd(this._date) : "";
			this.dataset.owner = this._owner.join(",");
		}
		if(["events", "date", "wholeDay", "_holidays", "list"].some(p => changedProperties.has(p)))
		{
			this._layout = this._computeLayout();
			this._keepPlacements();
		}
		if(changedProperties.has("_holidays"))
		{
			const holidays = this._titleHolidays();
			this.holiday = holidays.isHoliday;
			this.birthday = holidays.isBirthday;
		}
	}

	updated(changedProperties : PropertyValues)
	{
		super.updated(changedProperties);
		if(changedProperties.has("date") || changedProperties.has("owner"))
		{
			this._register();
		}
		if(changedProperties.has("date"))
		{
			this._loadHolidays();
		}
		this._watchEvents();
		this._scheduleAllDayCheck();
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Data                                                                                     */
	/* ---------------------------------------------------------------------------------------- */

	private _currentUser() : string
	{
		return String(this.egw()?.user?.("account_id") ?? "");
	}

	/**
	 * Register for the day list of the current date and owner, giving up the one before
	 */
	private _register()
	{
		const id = this.isConnected ? this.cacheId : "";
		if(id === this._registeredId)
		{
			return;
		}
		this._unregister();
		if(!id)
		{
			return;
		}
		this._registeredId = id;
		const egw = this.egw();
		egw.dataRegisterUID(id, this._dataCallback, this, this.getInstanceManager()?.etemplate_exec_id, this.id);
	}

	private _unregister()
	{
		if(!this._registeredId)
		{
			return;
		}
		this.egw()?.dataUnregisterUID(this._registeredId, this._dataCallback, this);
		this._registeredId = "";
		this._dataRun++;
	}

	/**
	 * The day list changed: show the events of the listed ids that are in the cache, belong to
	 * the owner and are on this day
	 */
	private _dataCallback(ids : string[] | null)
	{
		const run = ++this._dataRun;
		const list = Array.isArray(ids) ? ids : [];
		const egw = this.egw();
		const records : EventRecord[] = [];
		const waits : Promise<unknown>[] = [];
		list.forEach((id, index) =>
		{
			const record = egw.dataGetUIDdata(EVENT_UID_PREFIX + id)?.data;
			if(!record)
			{
				return;
			}
			const wait = this.prepareEvent ? this.prepareEvent(record) : undefined;
			if(wait === null)
			{
				return;
			}
			if(wait && typeof (<any>wait).then === "function")
			{
				waits.push(wait.then(() => this._lookUpGroups(record)).then(() => {records[index] = record;}, () => {}));
				return;
			}
			const groups = this._lookUpGroups(record);
			if(groups)
			{
				waits.push(groups.then(() => {records[index] = record;}));
			}
			else
			{
				records[index] = record;
			}
		});
		const apply = () =>
		{
			if(run !== this._dataRun)
			{
				return;
			}
			this.events = records.filter(record => record && this._belongsHere(record));
		};
		if(waits.length)
		{
			Promise.all(waits).then(apply);
		}
		else
		{
			apply();
		}
	}

	private _ownerSettings()
	{
		return {ownerOptions: this.ownerOptions, statusFilter: this.statusFilter, groupMembers};
	}

	/**
	 * Look up the members of the groups taking part in an event, when the day has an owner to
	 * check the event against and the owner options do not give the members
	 *
	 * @return resolves when they are known; undefined when there is nothing to wait for
	 */
	private _lookUpGroups(record : EventRecord) : Promise<unknown> | undefined
	{
		if(!this.ownerOptions || !this._owner || !(<any>this._owner).length)
		{
			return undefined;
		}
		const groups = groupsToLookUp(record.participants, this.ownerOptions);
		return groups.length ? lookUpGroupMembers(this.egw(), groups) : undefined;
	}

	/**
	 * A record from the day list belongs in this day: it has a day, belongs to the owner and is
	 * listed under this day or started before it
	 */
	private _belongsHere(record : EventRecord) : boolean
	{
		if(!record.date || !this._date)
		{
			return false;
		}
		if(!ownerCheck(record, this._owner, this._ownerSettings()))
		{
			return false;
		}
		return record.date == ymd(this._date) || toEventDate(record.start) <= this._date;
	}

	/**
	 * An event's record changed in the cache.  When it does not belong in this day any more, the
	 * event is not updated: the day lists of the old and new day are stored anew, which takes it
	 * out here and shows it in the other day.  Otherwise the day is laid out again.
	 */
	private _handleEventUpdate(event : CustomEvent<CalendarEventUpdateDetail>)
	{
		const element = <CalendarEvent>event.composedPath()[0];
		const current = event.detail.previous;
		const incoming = event.detail.value;
		if(!current || element?.localName !== "calendar-event" || current.readonly_holiday)
		{
			return;
		}
		const place = {owner: this._owner, day: this._date};
		if(incoming === null || !sameDayCheck(incoming, current, place, this._ownerSettings()) ||
			!statusCheck(incoming, this.statusFilter, this._owner, this.ownerOptions))
		{
			event.preventDefault();
			this.events = this.events.filter(e => e.row_id !== current.row_id);
			if(incoming)
			{
				const egw = this.egw();
				const changes = daywiseListChanges(incoming, current, this._owner, this._currentUser(),
					id => egw.dataGetUIDdata(id)?.data);
				for(const [id, list] of Object.entries(changes))
				{
					if(id)
					{
						egw.dataStoreUID(id, list);
					}
				}
			}
			return;
		}
		// Same day: show it, with the new times
		const index = this.events.findIndex(e => e.row_id === current.row_id);
		if(index >= 0)
		{
			const events = [...this.events];
			events[index] = incoming;
			this.events = events;
		}
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Layout                                                                                   */
	/* ---------------------------------------------------------------------------------------- */

	private _isOwn = (event : EventRecord) => !!event.participants[this._currentUser()];

	private _computeLayout()
	{
		const events = [...this.events, ...this._holidayEvents()];
		if(!this._date)
		{
			return {lanes: [], onTop: [], list: []};
		}
		const result = dayLanes<any>(events, this._date, {
			wholeDay: {onTop: this.wholeDay, isOwn: this._isOwn}
		});
		const dropped = new Set(result.dropped);
		return {
			lanes: result.lanes,
			onTop: result.onTop,
			list: events.filter(e => !dropped.has(e)).sort((a, b) => compareDayEvents(<any>a, <any>b))
		};
	}

	/**
	 * Today, past and other month, from the date
	 */
	private _updateDayState()
	{
		if(!this._date)
		{
			this.today = this.past = this.differentMonth = false;
			return;
		}
		const day = ymd(this._date);
		const today = ymd(todayDate());
		this.today = day === today;
		this.past = day < today;
		const month = this.referenceMonth ?? rangeReferenceMonth(this._date, this._date);
		this.differentMonth = !!month && this._date.getUTCMonth() + 1 !== month;
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Holidays and birthdays                                                                   */
	/* ---------------------------------------------------------------------------------------- */

	private async _loadHolidays()
	{
		const date = this._date;
		const egw = this.egw();
		if(!date || typeof egw?.holidays !== "function")
		{
			this._holidays = [];
			return;
		}
		let holidays : any = null;
		try
		{
			holidays = await egw.holidays(date.getUTCFullYear());
		}
		catch(e)
		{
			holidays = null;
		}
		if(this._date?.getTime() !== date.getTime())
		{
			return;
		}
		const list = holidays?.[ymd(date)];
		this._holidays = Array.isArray(list) ? list : [];
	}

	/** Holidays and birthdays are shown as events: [holidays, birthdays] */
	private _holidaysAsEvents() : [boolean, boolean]
	{
		const {holidays, birthdays} = holidaysAsEvents(this.egw(), !!egwIsMobile());
		return [holidays, birthdays];
	}

	/**
	 * Holidays and birthdays that are shown as events, as read-only whole-day records starting and
	 * ending at the day's midnight, without an app_id (so without a tooltip)
	 */
	private _holidayEvents() : EventRecord[]
	{
		if(!this._holidays.length || !this._date)
		{
			return [];
		}
		const [holidays, birthdays] = this._holidaysAsEvents();
		const midnight = eventDateString(this._date);
		return this._holidays
			.filter(h => isBirthday(h) ? birthdays : holidays)
			.map(h => ({
				row_id: encodeURIComponent(h.name),
				id: encodeURIComponent(h.name),
				app_id: "",
				title: h.name,
				description: "",
				location: "",
				category: "",
				whole_day: true,
				whole_day_on_top: true,
				non_blocking: false,
				start: midnight,
				end: midnight,
				date: ymd(this._date),
				recur_type: 0,
				priority: 0,
				owner: this._owner.join(","),
				participants: {},
				participant_types: {},
				public: true,
				is_private: false,
				app: "calendar",
				class: isBirthday(h) ? "calendar_calBirthday" : "calendar_calHoliday",
				readonly_holiday: true
			}));
	}

	/**
	 * Holidays and birthdays that mark the title: names for its tooltip, and which kinds there are
	 */
	private _titleHolidays() : { names : string[], holiday : string, isHoliday : boolean, isBirthday : boolean }
	{
		const [holidays, birthdays] = this._holidaysAsEvents();
		const mobile = !!egwIsMobile();
		const names = [];
		let holiday = "", isHoliday = false, anyBirthday = false;
		for(const h of this._holidays)
		{
			if(isBirthday(h))
			{
				if(!mobile)
				{
					anyBirthday = true;
					names.push(h.name);
				}
			}
			else if(!holidays)
			{
				isHoliday = true;
				holiday = h.name;
				names.push(h.name);
			}
		}
		return {names, holiday, isHoliday, isBirthday: anyBirthday};
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Events out of view                                                                       */
	/* ---------------------------------------------------------------------------------------- */

	/**
	 * The list changed size: take the height of its bottom padding, under which entries count as
	 * hidden, from what the observer measured (the list has no top padding and no border)
	 */
	private _listResized(entries : ResizeObserverEntry[])
	{
		const list = this.shadowRoot?.querySelector(".daycol__list");
		const entry = entries.filter(e => e.target === list).pop();
		const outer = entry?.borderBoxSize?.[0]?.blockSize;
		const inner = entry?.contentBoxSize?.[0]?.blockSize;
		if(outer === undefined || inner === undefined)
		{
			return;
		}
		const padding = Math.max(0, Math.round(outer - inner));
		if(padding !== this._listPadding)
		{
			this._listPadding = padding;
			this._ownHidden.update();
		}
	}

	/**
	 * Give the events placed by time to the scroll container's controller (in list mode: all
	 * entries to the day's own), and take back the ones gone
	 */
	private _watchEvents()
	{
		const controller = this.list ? this._ownHidden : (this.hiddenEvents ?? null);
		const selector = this.list ? ".daycol__events calendar-event" : ".daycol__grid calendar-event";
		const elements = new Set(controller ?
								 <CalendarEvent[]>Array.from(this.shadowRoot?.querySelectorAll(selector) ?? []) : []);
		let changed = false;
		for(const [element, watcher] of this._watched)
		{
			if(!elements.has(element) || watcher !== controller)
			{
				watcher.unobserve(element);
				this._watched.delete(element);
				this._hiddenColors.delete(element);
				changed = this._hidden.delete(element) || changed;
			}
		}
		for(const element of elements)
		{
			if(!this._watched.has(element))
			{
				this._watched.set(element, controller);
				controller.observe(element, (side) => this._hiddenChanged(element, side));
			}
		}
		if(changed)
		{
			this._hidden = new Map(this._hidden);
		}
	}

	private _unwatchAll()
	{
		for(const [element, watcher] of this._watched)
		{
			watcher.unobserve(element);
		}
		this._watched.clear();
		this._hidden = new Map();
		this._hiddenColors.clear();
	}

	private _hiddenChanged(element : CalendarEvent, side : HiddenSide | null)
	{
		const hidden = new Map(this._hidden);
		if(side && !element.hidden)
		{
			hidden.set(element, side);
			this._hiddenColors.set(element, {value: element.value, color: this._readIndicatorColor(element)});
		}
		else
		{
			hidden.delete(element);
			this._hiddenColors.delete(element);
		}
		this._hidden = hidden;
	}

	private _hiddenOn(side : HiddenSide) : CalendarEvent[]
	{
		const elements = [...this._hidden].filter(([element, s]) => s === side && element.isConnected).map(([element]) => element);
		return elements.sort((a, b) => (toEventDate(a.value?.start).getTime() - toEventDate(b.value?.start).getTime()));
	}

	/**
	 * The colour of an indicator for a hidden event: its category colour, empty without one.
	 * Kept from when the event went out of view; read again when its record changed since.
	 */
	private _indicatorColor(element : CalendarEvent) : string
	{
		const known = this._hiddenColors.get(element);
		if(known && known.value === element.value)
		{
			return known.color;
		}
		const color = this._readIndicatorColor(element);
		this._hiddenColors.set(element, {value: element.value, color});
		return color;
	}

	/** The event's category colour, from its computed style */
	private _readIndicatorColor(element : CalendarEvent) : string
	{
		const style = getComputedStyle(element);
		const category = style.getPropertyValue("--category-color").trim();
		return category || "";
	}

	/**
	 * Check the all-day area for overflow in the next frame when what it shows changed.  Its size
	 * changing is reported by _allDaySize.  Waiting for the frame lets the events in it render
	 * first, and reads the size once the page is laid out anyway, instead of forcing a layout on
	 * every update of the day.
	 */
	private _scheduleAllDayCheck()
	{
		const content = this.list ? "list" : this._layout.onTop.map(l => l.event.row_id).join(",");
		if(content === this._allDayChecked || this._allDayFrame !== null)
		{
			return;
		}
		this._allDayFrame = window.requestAnimationFrame(() =>
		{
			this._allDayFrame = null;
			this._allDayChecked = this.list ? "list" : this._layout.onTop.map(l => l.event.row_id).join(",");
			this._checkAllDayOverflow();
		});
	}

	private _checkAllDayOverflow()
	{
		const area = this.shadowRoot?.querySelector<HTMLElement>(".daycol__all-day");
		// Set on the element: it changes with the size only, not with what is rendered
		const overflown = !!area && !this.list && area.scrollHeight - area.clientHeight > 5;
		area?.classList.toggle("daycol__all-day--overflown", overflown);
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Interaction                                                                              */
	/* ---------------------------------------------------------------------------------------- */

	private _dispatchDay()
	{
		if(this.readonly || !this._date)
		{
			return;
		}
		const date = new Date(this._date.getTime());
		this.dispatchEvent(new CustomEvent<CalendarChangeDetail>("et2-change", {
			bubbles: true,
			composed: true,
			cancelable: true,
			detail: {view: "day", date, startDate: new Date(date.getTime()), endDate: new Date(date.getTime())}
		}));
	}

	private _handleTitleClick(event : MouseEvent)
	{
		event.stopPropagation();
		this._dispatchDay();
	}

	private _handleHiddenClick(event : MouseEvent, side : HiddenSide)
	{
		event.stopPropagation();
		if(this.fixed || this.list)
		{
			this._dispatchDay();
			return;
		}
		const elements = this._hiddenOn(side);
		const element = side === "before" ? elements[0] : elements[elements.length - 1];
		element?.scrollIntoView({block: side === "before" ? "start" : "end", inline: "nearest"});
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Rendering                                                                                */
	/* ---------------------------------------------------------------------------------------- */

	private _titleTemplate()
	{
		const egw = this.egw();
		const date = this._date;
		const holidays = this._titleHolidays();
		const classes = {
			daycol__title: true,
			"daycol__title--owner": !!this.label,
			"daycol__title--today": this.today,
			"daycol__title--holiday": holidays.isHoliday,
			"daycol__title--birthday": holidays.isBirthday,
			et2_clickable: !this.readonly,
			et2_link: !this.readonly
		};
		let content : any = this.label;
		if(!this.label && date)
		{
			content = html`
				<span class="daycol__long-date">${egw.lang(DAY_NAMES[date.getUTCDay()])}</span>
				<span class="daycol__short-date">${egw.lang(SHORT_DAY_NAMES[date.getUTCDay()])}</span>
				${String(date.getUTCDate()).padStart(2, "0")}`;
		}
		return html`
			<div part="title" class=${classMap(classes)}
				 data-date=${date ? ymd(date) : ""} data-owner=${this._owner.join(",")}
				 data-holiday=${holidays.holiday}
				 title=${holidays.names.join(", ") || nothing}
				 role=${this.readonly ? nothing : "button"}
				 @click=${this._handleTitleClick}
			>${content}</div>`;
	}

	private _eventTemplate(layout : DayEventLayout<any> | null, record : EventRecord, as : "day" | "all-day" | "list", lanes = 1,
		hiddenIds : Set<string> | null = null)
	{
		const style = layout && as === "day" ? {
			"--start": String(layout.start_m),
			"--end": String(layout.end_m),
			"--lane": String(layout.lane),
			"--lanes": String(lanes)
		} : {};
		const readonly = this.readonly || !!record.readonly_holiday;
		return html`
			<calendar-event
					.value=${record}
					.placement=${layout ? this._placementOf(layout) : null}
					.actionHost=${this.actionHost}
					.resizable=${as === "day" && !readonly && this.resizableEvents && this._endsHere(record)}
					layout=${as}
					?out-of-view=${as === "list" && hiddenIds?.has(record.row_id)}
					?readonly=${readonly}
					style=${styleMap(style)}
			></calendar-event>`;
	}

	/**
	 * The placement for an event's layout: the object the event got before when nothing changed
	 */
	private _placementOf(layout : DayEventLayout<any>) : DayPlacement
	{
		const id = String(layout.event.row_id);
		const known = this._placements.get(id);
		if(known && known.start_m === layout.start_m && known.end_m === layout.end_m &&
			known.multiday === layout.multiday && known.whole_day_on_top === layout.whole_day_on_top)
		{
			return known;
		}
		const placement = {
			start_m: layout.start_m,
			end_m: layout.end_m,
			multiday: layout.multiday,
			whole_day_on_top: layout.whole_day_on_top
		};
		this._placements.set(id, placement);
		return placement;
	}

	/**
	 * Forget the placements of events no longer in the layout
	 */
	private _keepPlacements()
	{
		const shown = new Set([...this._layout.onTop, ...this._layout.lanes.flat()].map(l => String(l.event.row_id)));
		for(const id of [...this._placements.keys()])
		{
			if(!shown.has(id))
			{
				this._placements.delete(id);
			}
		}
	}

	/**
	 * A timed event ends on this day (whole-day events never do here: they are not resized)
	 */
	private _endsHere(record : EventRecord) : boolean
	{
		if(!this._date || record.whole_day)
		{
			return false;
		}
		const start = toEventDate(record.start);
		const end = toEventDate(record.end);
		return !isNaN(end.getTime()) && ymd(end) === ymd(this._date) && ymd(start) === ymd(this._date);
	}

	private _markerTemplate(area : "all-day" | "events")
	{
		const marker = this.marker;
		if(!marker || marker.wholeDay !== (area === "all-day") || (this.list && area === "all-day"))
		{
			return nothing;
		}
		const style = this.list || marker.wholeDay ? {} : {
			"--marker-start": String(marker.start),
			"--marker-end": String(Math.max(marker.end, marker.start))
		};
		return html`
			<div part="marker" aria-hidden="true"
				 class=${classMap({
					 daycol__marker: true,
					 ["daycol__marker--" + marker.kind]: true,
					 "daycol__marker--whole-day": marker.wholeDay,
					 "daycol__marker--list": this.list
				 })}
				 style=${styleMap(style)}
			>${marker.label ?? ""}</div>`;
	}

	/**
	 * The indicator of the events out of view on one side
	 *
	 * Its element is always there, empty and not visible while nothing is out of view, and what it
	 * says is not laid out until it is opened: scrolling changes the indicators all the time, and
	 * an element that comes, goes or changes its text in the day makes the browser lay out every
	 * event of the time grid again.
	 */
	private _hiddenTemplate(side : HiddenSide)
	{
		if(this.list && side === "before")
		{
			return nothing;
		}
		const elements = this._hiddenOn(side);
		const shown = elements.length > 0;
		const egw = this.egw();
		const last = elements[elements.length - 1];
		const color = shown ? this._indicatorColor(last) : "";
		const count = shown ? egw.lang("%1 event(s) %2", elements.length, "") : "";
		let content : unknown = nothing;
		if(shown && this.list)
		{
			content = html`
				<span class="daycol__hidden-label">${count}</span>
				<div class="daycol__hidden-list">
					${elements.map(e => html`
						<div class="daycol__hidden-entry" style=${styleMap({"--hidden-color": this._indicatorColor(e) || "transparent"})}>
							${e.value?.whole_day ? nothing : html`<span class="daycol__hidden-time">${formatTime(toEventDate(e.value?.start))}</span>`}
							${e.value?.title ?? ""}
						</div>`)}
				</div>`;
		}
		else if(shown && this.fixed)
		{
			content = html`
				<div class="daycol__hidden-list">${elements.map(e => html`
					<div class="daycol__hidden-entry">${e.value?.title ?? ""}</div>`)}
				</div>`;
		}
		else if(shown)
		{
			content = html`<span class="daycol__hidden-text">${elements.length === 1 ? (last.value?.title ?? "") : count}</span>`;
		}
		return html`
			<div part=${ifDefined(shown ? "hidden-" + side : undefined)}
				 class=${classMap({
					 daycol__indicator: true,
					 ["daycol__indicator--" + side]: true,
					 daycol__hidden: shown,
					 ["daycol__hidden--" + side]: shown
				 })}
				 data-hidden_count=${elements.length}
				 style=${styleMap(color ? {"--hidden-color": color} : {})}
				 role=${ifDefined(shown ? "button" : undefined)}
				 aria-label=${ifDefined(shown ? count : undefined)}
				 aria-hidden=${ifDefined(shown ? undefined : "true")}
				 @click=${(e : MouseEvent) => this._handleHiddenClick(e, side)}
			>${content}</div>`;
	}

	render()
	{
		const layout = this._layout;
		const lanes = layout.lanes.length;
		const grid = this.list ? [] : layout.lanes.flatMap(c => c.filter(l => !l.whole_day_on_top));
		// Entries of the list listed under "x event(s)" instead
		const listHidden = this.list ? new Set(this._hiddenOn("after").map(e => e.value?.row_id)) : null;
		return html`
			<div part="header" class="daycol__header">
				<slot name="header" class=${classMap({"daycol__header-slot--filled": this._slots.test("header")})}>${this._titleTemplate()}</slot>
				<div part="all-day" class="daycol__all-day">
					${this.list ? nothing : repeat(layout.onTop, l => l.event.row_id, l => this._eventTemplate(l, l.event, "all-day"))}
				</div>
				${this.list ? nothing : this._hiddenTemplate("before")}
				${this._markerTemplate("all-day")}
			</div>
			<div part="events" class=${classMap({daycol__events: true, daycol__grid: !this.list, daycol__list: this.list})}>
				${this.list ?
				  repeat(layout.list, e => e.row_id, e => this._eventTemplate(null, e, "list", 1, listHidden)) :
				  repeat(grid, l => l.event.row_id, l => this._eventTemplate(l, l.event, "day", lanes))}
				${this._markerTemplate("events")}
				${this._hiddenTemplate("after")}
				<slot name="footer" ?hidden=${!this._slots.test("footer")}></slot>
			</div>
		`;
	}
}

declare global
{
	interface HTMLElementTagNameMap
	{
		"calendar-daycol" : CalendarDayColumn;
	}
}
