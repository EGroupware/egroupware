/*
 * EGroupware calendar: the planner, events along time in rows per owner, month or category
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import {html, nothing, PropertyValues} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {state} from "lit/decorators/state.js";
import {classMap} from "lit/directives/class-map.js";
import {repeat} from "lit/directives/repeat.js";
import {styleMap} from "lit/directives/style-map.js";
import type {EgwActionObject} from "../../../api/js/egw_action/EgwActionObject";
import "../CalendarPlannerRow/CalendarPlannerRow";
import type {CalendarPlannerRow} from "../CalendarPlannerRow/CalendarPlannerRow";
import type {CalendarEvent, CalendarEventUpdateDetail} from "../CalendarEvent/CalendarEvent";
import type {CalendarDayMarker} from "../CalendarDayColumn/CalendarDayColumn";
import type {CalendarSlot} from "../CalendarView/CalendarView";
import {EVENT_UID_PREFIX} from "../eventInfo";
import {loadCategoryOptions} from "../CalendarEvent/categoryOptions";
import {CalendarActionController} from "../controllers/CalendarActionController";
import {CalendarDropController} from "../controllers/CalendarDropController";
import {DragCreateController} from "../controllers/DragCreateController";
import {EventResizeController} from "../controllers/EventResizeController";
import {EventRecord, OptionEntry} from "../eventInfo";
import {DAY_MS, endOfDay, SHORT_DAY_NAMES, startOfDay, toEventDate, ymd} from "../layout/dates";
import {daywiseCacheId, daywiseListChanges} from "../layout/dayLists";
import {
	categoryFilterIds,
	groupPlannerEvents,
	PlannerGroupContext,
	PlannerGrouper,
	plannerGrouper,
	PlannerGrouping,
	plannerGrouping,
	PlannerRow,
	PlannerRowChange
} from "../layout/plannerGroups";
import {
	PlannerHeaderCell,
	PlannerHeaderChange,
	PlannerHeaderScale,
	plannerHeaderScales,
	plannerPosition
} from "../layout/plannerHeaders";
import {HolidaysByDay} from "../layout/holidays";
import {formatTime} from "../../../api/js/etemplate/Et2Date/Et2Date";
import {CalendarView, todayDate} from "../CalendarView/CalendarView";
import styles from "./CalendarPlanner.styles";
import {styleList} from "../../../api/js/etemplate/Et2Widget/Et2Widget";

/** How far a record is in being prepared (see CalendarView.prepareEvent) */
type Prepared = "ready" | "hidden" | "waiting";

/**
 * @summary The planner: events along time, in one row per owner, per month or per category.
 *
 * Shows the days from `startDate` to `endDate`.  `groupBy` decides the rows (see
 * plannerGroups.ts): "user" one row per owner of `owner` (a group or resource list stands for its
 * members), "month" twelve rows, one per month from the month of `startDate` (the yearly planner),
 * anything else (0, "category", a category id) one row per category (`category` chooses them).
 * The header shows months, weeks, days and hours as fit the length of the range; today, weekends,
 * holidays and birthdays are marked in it, weekends and holidays also behind the rows, whose lines
 * run down to the planner's bottom.  The header and the row titles stay in view when the planner
 * scrolls.
 *
 * The events come from the data cache: the planner registers for the day lists of all its owners
 * together (`calendar_daywise::<Ymd>-<owner,owner>`) of every day of the range, and reads the
 * events' records (`calendar::<id>`).  An event's change reaches its element; when it changed day,
 * the day lists are stored anew; the rows are grouped anew either way.  Rows whose events did not
 * change keep everything.  set_value() puts a list of events into the cache.
 *
 * Interaction (not when read-only):
 * - Click on an event opens it (after `onclick` did not return false).
 * - Press on empty space of a row and drag along it: a new event for that time, for the row's owner
 *   (and category); a click asks for one with the default length.  `et2-event-create`.
 * - Drag an event's right edge: a new end.  Drag an event: a new time, or (rows per owner) another
 *   owner's row offers "Invite" and "Move to".  `et2-event-change`, saved unless cancelled.
 * - Context menu on events, and on empty space of a row with "Add" only; slotAt() gives the place.
 * - Click on a header cell or a row's title: `et2-change` asking for another range, grouping,
 *   owner or category.
 *
 * Positions are snapped to `granularity` minutes; without a `granularity` attribute the planner takes
 * the user's interval preference.
 *
 * Template attributes: `start_date`, `end_date`, `owner`, `group_by`, `show_weekend`, `filter`
 * (or `status_filter`), `cat_id`, `hide_empty`, `readonly`, `onchange`, `onevent_change`.  The
 * set_*() methods of the same names are for code that sets them by name.
 *
 * @event {CustomEvent<CalendarChangeDetail>} et2-change - A header cell or row title was clicked: the
 *    detail asks for another planner range around `date` (`plannerView`), another grouping (`sortby`),
 *    an owner or a category.
 * @event {CustomEvent<CalendarEventChangeDetail>} et2-event-change - An event was moved, resized,
 *    or an owner invited (cancelable: the default saves the change).
 * @event {CustomEvent<CalendarEventCreateDetail>} et2-event-create - A new event was asked for
 *    (cancelable: the default opens the dialog).
 *
 * @csspart base - The planner.
 * @csspart scroll - The part that scrolls.
 * @csspart corner - The title above the row titles.
 * @csspart header - The header scales.
 * @csspart scale - Each header scale; also named after its kind: months, weeks, days, hours, day_of_month, title.
 * @csspart scale-cell - Each cell of a header scale; also `today`, `weekend`, `holiday`, `birthday` for days.
 * @csspart row - Each calendar-planner_row.
 * @csspart now - The line at the current time.
 * @csspart loading - The spinner while loading.
 *
 * @cssproperty [--planner-label-width=min(12em, 30cqw)] - Width of the row titles.
 * @cssproperty [--planner-time-min-width] - The time part never gets narrower; the planner scrolls sideways instead.  Default: as wide as the header's texts need (eg. 1.6em per hour shown).
 * @cssproperty [--planner-line-height=1.6em] - Height of one line of events.
 * @cssproperty [--planner-header-background=var(--sl-color-neutral-100)] - Background of the header.
 * @cssproperty [--planner-weekend-background=var(--sl-color-neutral-200)] - Weekend days in the header and behind the rows (where the default is 60 % of it).  Set on the planner, it also reaches the rows.
 * @cssproperty [--planner-holiday-background=50 % of --sl-color-primary-300] - Holidays in the header and behind the rows (where the default is 30 %).  Set on the planner, it also reaches the rows.
 */
@customElement("calendar-planner")
export class CalendarPlanner extends CalendarView
{
	static get styles()
	{
		return [
			...styleList(super.styles),
			styles
		];
	}

	/**
	 * How the rows are grouped: "user", "month", or by category (0, "category" or a category id),
	 * attribute `group_by`
	 */
	@property({attribute: "group_by"})
	groupBy : string | number = 0;

	/** Leave out rows without events (not the months of the yearly planner), attribute `hide_empty` */
	@property({type: Boolean, attribute: "hide_empty"})
	hideEmpty = false;

	/**
	 * The categories shown when grouped by category: an id, a comma separated list or a list;
	 * empty: all top level ones and a row for events without category.  Attribute `cat_id`.
	 */
	@property({attribute: "cat_id"})
	category : string | number | (string | number)[] | null = null;

	/** `category` under the name the template attribute `cat_id` is set as */
	set catId(value : string | number | (string | number)[] | null)
	{
		this.category = value;
	}

	get catId() : string | number | (string | number)[] | null
	{
		return this.category;
	}

	/**
	 * The calendar's categories, top level ones with their sub-categories in `children`; not set:
	 * loaded with the category selection's options
	 */
	@property({attribute: false})
	categories : OptionEntry[] | null = null;

	/**
	 * Events to show, as set_value() takes them; read back as given
	 */
	@property({attribute: false})
	value : EventRecord[] | { [key : string] : any } | null = null;

	/** The participant status filter, the same as `statusFilter` (attribute `filter`) */
	@property({type: String, attribute: "filter", noAccessor: true})
	set filter(value : string)
	{
		this.statusFilter = value ?? "";
	}

	get filter() : string
	{
		return this.statusFilter;
	}

	/** The rows shown */
	@state()
	private _rows : PlannerRow[] = [];

	/** The events of each row */
	@state()
	private _rowEvents = new Map<string, EventRecord[]>();

	@state()
	private _loadedCategories : OptionEntry[] | null = null;

	@state()
	private _holidays : HolidaysByDay = {};

	/** Position of the current time, percent of the time part; null when not shown */
	@state()
	private _now : number | null = null;

	/** The highlighted time span and the id of its row */
	@state()
	private _marker : { key : string, marker : CalendarDayMarker } | null = null;

	/** Rows or events have to be worked out again */
	private _dirty = true;
	/** Day lists registered for: cache id => callback */
	private _registered = new Map<string, (ids : string[] | null) => void>();
	/** The day lists, by cache id */
	private _dayLists = new Map<string, string[]>();
	/** Members of groups the owner options do not list, as looked up */
	private _groupMembers = new Map<string, string[]>();
	private _groupRequests = new Set<string>();
	/** How far each record is prepared */
	private _prepared = new WeakMap<EventRecord, Prepared>();
	/** Years whose holidays are loaded or being loaded */
	private _holidayYears = new Set<number>();
	/** The value whose events were last put into the cache */
	private _storedValue : any = null;
	private _nowTimer : number | null = null;
	private _categoryRequest = false;

	private _actions = new CalendarActionController(<any>this);
	private _create = new DragCreateController(<any>this);
	private _resize = new EventResizeController(<any>this);
	private _drop = new CalendarDropController(<any>this, this._actions);

	/** Events are resized at their right edge */
	readonly resizeEdge = "right";

	/** Never a list: events are always placed by time */
	readonly list = false;
	/** The only actions the menu on empty space of a row offers */
	readonly emptyMenuActions = ["add"];

	/** Not one column per owner; see `ownerRows` */
	readonly dailyOwner = false;

	constructor()
	{
		super();
		this._handleEventUpdate = this._handleEventUpdate.bind(this);
		this._handleRowTitle = this._handleRowTitle.bind(this);
		this.addEventListener("et2-event-update", this._handleEventUpdate);
		this.addEventListener("et2-planner-row-title", this._handleRowTitle);
	}

	connectedCallback()
	{
		super.connectedCallback();
		if(!this.hasAttribute("granularity"))
		{
			this.granularity = parseInt("" + this.egw()?.preference?.("interval", "calendar")) || 30;
		}
		this._updateNow();
		if(this.hasUpdated)
		{
			// Back in the document: register again
			this.requestUpdate("owner");
		}
	}

	disconnectedCallback()
	{
		super.disconnectedCallback();
		this._unregisterAll();
		this._stopNowTimer();
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Template setters                                                                         */
	/* ---------------------------------------------------------------------------------------- */

	/**
	 * Show a list of events (or an object of them, eg. keyed by index): they are put into the data
	 * cache, with the day lists of the owners for the days of the range they touch.  A value with
	 * `start_date`, `end_date` or `owner` sets them too.
	 */
	set_value(value : EventRecord[] | { [key : string] : any } | null)
	{
		if(!value || typeof value !== "object")
		{
			return;
		}
		if(!Array.isArray(value))
		{
			const {id, start_date, end_date, owner} = value;
			if(id && typeof id === "string")
			{
				this.id = id;
			}
			if(start_date)
			{
				this.startDate = start_date;
			}
			if(end_date)
			{
				this.endDate = end_date;
			}
			if(owner !== undefined && owner !== null && owner !== "")
			{
				this.owner = owner;
			}
		}
		this.value = value;
	}

	set_start_date(value : Date | string)
	{
		this.startDate = value;
	}

	set_end_date(value : Date | string)
	{
		this.endDate = value;
	}

	set_owner(value : string | number | (string | number)[])
	{
		this.owner = value;
	}

	set_group_by(value : string | number)
	{
		this.groupBy = value ?? 0;
	}

	set_show_weekend(value : any)
	{
		this.showWeekend = !!value && value !== "0" && value !== "false";
	}

	set_hide_empty(value : any)
	{
		this.hideEmpty = !!value && value !== "0" && value !== "false";
	}

	set_filter(value : string)
	{
		this.filter = value;
	}

	set_cat_id(value : any)
	{
		this.category = value;
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Public API                                                                               */
	/* ---------------------------------------------------------------------------------------- */

	/** How the rows are grouped */
	get grouping() : PlannerGrouping
	{
		return plannerGrouping(this.groupBy);
	}

	/** Rows per owner: each row has an owner of its own (dropping on another owner's row invites) */
	get ownerRows() : boolean
	{
		return this.grouping === "user";
	}

	/** The chosen categories, as a list of ids */
	get categoryFilter() : string[]
	{
		return categoryFilterIds(this.category);
	}

	/** The rows shown, in order (copies) */
	get rows() : PlannerRow[]
	{
		return this._rows.map(row => ({...row}));
	}

	/** The row elements, in display order */
	get rowElements() : CalendarPlannerRow[]
	{
		return Array.from(this.shadowRoot?.querySelectorAll("calendar-planner_row") ?? []);
	}

	/** The events of a row (the records from the cache, never changed) */
	eventsOf(rowId : string) : EventRecord[]
	{
		return [...(this._rowEvents.get(String(rowId)) ?? [])];
	}

	/** The part that scrolls */
	get scrollElement() : HTMLElement | null
	{
		return this.shadowRoot?.querySelector(".planner__scroll") ?? null;
	}

	/**
	 * The place at a point (client coordinates): the row under it and the time along it.  Its
	 * `date` is the row's first day, `minute` the time in minutes from it (snapped to
	 * `granularity`), `start` the time itself; `owner` the row's owner (or the planner's), and
	 * `category` the category of a category row.  Null over the header, the row titles, below the
	 * rows, or before layout.
	 *
	 * @param column take this row, wherever the point is up or down
	 */
	slotAt(clientX : number, clientY : number, column? : CalendarPlannerRow) : CalendarSlot | null
	{
		const rows = this.rowElements;
		const scroll = this.scrollElement?.getBoundingClientRect();
		const header = this.shadowRoot?.querySelector<HTMLElement>(".planner__header")?.getBoundingClientRect();
		if(!scroll || clientY < scroll.top || clientY > scroll.bottom || clientX < scroll.left || clientX > scroll.right ||
			!column && header && clientY < header.bottom)
		{
			return null;
		}
		const index = column ? rows.indexOf(column) : rows.findIndex(row =>
		{
			const rect = row.getBoundingClientRect();
			return clientY >= rect.top && clientY < rect.bottom;
		});
		const found = rows[index];
		const area = found?.shadowRoot?.querySelector<HTMLElement>(".row__events")?.getBoundingClientRect();
		if(!found?.date || !area || !column && clientX < area.left)
		{
			return null;
		}
		const exact = found.minuteAt(clientY, clientX);
		if(exact === null)
		{
			return null;
		}
		const minute = found.snapMinute(exact);
		const date = found.date;
		const slot : CalendarSlot = {
			column: found,
			index,
			date,
			owner: [...found.owner],
			wholeDay: false,
			minute,
			start: new Date(date.getTime() + minute * 60000)
		};
		if(found.category)
		{
			slot.category = found.category;
		}
		return slot;
	}

	/** The highlighted time span, if any: the marker and its row */
	get marker() : { column : CalendarPlannerRow, marker : CalendarDayMarker } | null
	{
		const column = this._marker ? this.rowElements.find(r => r.dataset.rowId === this._marker.key) : null;
		return column ? {column, marker: this._marker.marker} : null;
	}

	/**
	 * Highlight a time span of a row (minutes from the row's start); without row or marker nothing
	 * is highlighted.  The span under the mouse (kind "hover") shows its time.
	 */
	setMarker(column : HTMLElement | null, marker : CalendarDayMarker | null)
	{
		const key = column?.dataset?.rowId;
		let next = column && marker && key !== undefined ? {key, marker} : null;
		if(next && next.marker.kind === "hover" && !next.marker.label)
		{
			next = {key, marker: {...marker, label: this.timeLabel(marker.start, column)}};
		}
		const current = this._marker;
		if(!next && !current || next && current && next.key === current.key &&
			JSON.stringify(next.marker) === JSON.stringify(current.marker))
		{
			return;
		}
		this._marker = next;
	}

	/**
	 * A time of a row for display: the time of day when the planner shows one day, else also the
	 * day ("Wed 16 09:30")
	 *
	 * @param minute minutes from the row's start
	 * @param column the row
	 */
	timeLabel(minute : number, column? : HTMLElement) : string
	{
		const start = (<CalendarPlannerRow>column)?.date ?? this.startDate;
		if(!start)
		{
			return "";
		}
		const time = new Date(start.getTime() + Math.round(minute) * 60000);
		const label = formatTime(time).trim();
		const days = this.startDate && this.endDate ? Math.round((this.endDate.getTime() - this.startDate.getTime()) / DAY_MS) + 1 : 1;
		if(days <= 1 && this.grouping !== "month")
		{
			return label;
		}
		const egw = this.egw();
		return egw.lang(SHORT_DAY_NAMES[time.getUTCDay()]) + " " + time.getUTCDate() + " " + label;
	}

	/**
	 * The event a DOM event happened on, and its action object; for drag and drop events the drop
	 * target
	 */
	findActionTarget(event : Event) : { target : HTMLElement, action : EgwActionObject }
	{
		if(CalendarDropController.isDropEvent(event))
		{
			return <any>this._drop.findDropTarget(<DragEvent>event);
		}
		return <any>this._actions.findActionTarget(event);
	}

	/** The actions changed: link them anew */
	protected _link_actions(actions)
	{
		this._actions.relink();
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Data                                                                                     */
	/* ---------------------------------------------------------------------------------------- */

	/** The days of the range (the twelve months when grouped by month) */
	private _rangeDays() : Date[]
	{
		const start = this.startDate;
		if(!start)
		{
			return [];
		}
		let end = this.endDate ?? start;
		if(this.grouping === "month")
		{
			end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 12, 0));
		}
		const days : Date[] = [];
		for(let time = start.getTime(); time <= end.getTime() && days.length < 400; time += DAY_MS)
		{
			days.push(new Date(time));
		}
		return days;
	}

	/** Cache id of the day list of a day, for all owners together */
	private _cacheId(day : Date | string) : string
	{
		return daywiseCacheId(day, this.owner, this.currentUser());
	}

	/**
	 * Register for the day lists of the range, giving up those not needed any more
	 */
	private _register()
	{
		const egw = this.egw();
		const wanted = new Set(this.isConnected && egw ? this._rangeDays().map(day => this._cacheId(day)) : []);
		for(const [id, callback] of this._registered)
		{
			if(!wanted.has(id))
			{
				egw?.dataUnregisterUID(id, callback, this);
				this._registered.delete(id);
				this._dayLists.delete(id);
			}
		}
		const exec = this.getInstanceManager()?.etemplate_exec_id;
		for(const id of wanted)
		{
			if(this._registered.has(id))
			{
				continue;
			}
			const callback = (ids : string[] | null) =>
			{
				this._dayLists.set(id, Array.isArray(ids) ? [...ids] : []);
				this._changed();
			};
			this._registered.set(id, callback);
			egw.dataRegisterUID(id, callback, this, exec, this.id);
		}
		this._changed();
	}

	private _unregisterAll()
	{
		const egw = this.egw();
		for(const [id, callback] of this._registered)
		{
			egw?.dataUnregisterUID(id, callback, this);
		}
		this._registered.clear();
		this._dayLists.clear();
	}

	/** Something the rows depend on changed: work them out again */
	private _changed()
	{
		this._dirty = true;
		this.requestUpdate();
	}

	protected ownerNamesChanged()
	{
		this._changed();
	}

	/**
	 * Put the events of the value into the data cache, with the day lists of the days of the
	 * range they touch; once per value.  A day list the cache has already is kept: the calendar
	 * shares these lists, and a value (eg. of a home page favourite) may be filtered differently.
	 */
	private _storeValue()
	{
		const value = this.value;
		if(!value || value === this._storedValue || !this.startDate)
		{
			return;
		}
		this._storedValue = value;
		const egw = this.egw();
		const records = (Array.isArray(value) ? value : Object.values(value))
			.filter(record => record && typeof record === "object" && record.row_id && record.start && record.end);
		const lists = new Map<string, string[]>(this._rangeDays().map(day => [ymd(day), []]));
		for(const record of records)
		{
			egw.dataStoreUID(EVENT_UID_PREFIX + record.row_id, {...record});
			const start = toEventDate(record.start);
			const end = toEventDate(record.end);
			for(let time = startOfDay(start).getTime(); time <= end.getTime(); time += DAY_MS)
			{
				// An end at midnight is not on that day
				if(time === end.getTime() && time > start.getTime())
				{
					break;
				}
				lists.get(ymd(new Date(time)))?.push(String(record.row_id));
			}
		}
		for(const [day, list] of lists)
		{
			const id = this._cacheId(day);
			if(!egw.dataHasUID(id))
			{
				egw.dataStoreUID(id, list);
			}
		}
	}

	/**
	 * The records of the day lists, each once, in day order; prepared, not hidden, and within the
	 * range (a day list may still name an event that was moved out of it)
	 */
	private _records() : EventRecord[]
	{
		const egw = this.egw();
		const seen = new Set<string>();
		const records : EventRecord[] = [];
		const days = this._rangeDays();
		const first = days[0]?.getTime() ?? 0;
		const end = (days[days.length - 1]?.getTime() ?? 0) + DAY_MS;
		const inRange = (record : EventRecord) =>
		{
			const start = toEventDate(record.start).getTime();
			const stop = toEventDate(record.end).getTime();
			return start < end && (stop > first || stop === start && start >= first);
		};
		for(const day of days)
		{
			for(const id of this._dayLists.get(this._cacheId(day)) ?? [])
			{
				if(seen.has(String(id)))
				{
					continue;
				}
				seen.add(String(id));
				const record = egw.dataGetUIDdata(EVENT_UID_PREFIX + id)?.data;
				if(record && inRange(record) && this._prepare(record) === "ready")
				{
					records.push(record);
				}
			}
		}
		return records;
	}

	/**
	 * Prepare a record once (see CalendarView.prepareEvent): ready, hidden, or waiting for it, then
	 * the rows are worked out again
	 */
	private _prepare(record : EventRecord) : Prepared
	{
		if(!this.prepareEvent)
		{
			return "ready";
		}
		const known = this._prepared.get(record);
		if(known)
		{
			return known;
		}
		const wait = this.prepareEvent(record);
		if(wait === null)
		{
			this._prepared.set(record, "hidden");
			return "hidden";
		}
		if(wait && typeof (<any>wait).then === "function")
		{
			this._prepared.set(record, "waiting");
			wait.then(() => this._prepared.set(record, "ready"), () => this._prepared.set(record, "hidden"))
				.then(() => this._changed());
			return "waiting";
		}
		this._prepared.set(record, "ready");
		return "ready";
	}

	/** What the groupings need to know */
	private _context() : PlannerGroupContext
	{
		const days = this._rangeDays();
		return {
			start: days[0] ?? new Date(0),
			end: new Date((days[days.length - 1] ?? new Date(0)).getTime() + DAY_MS - 1000),
			owner: this.owner,
			currentUser: this.currentUser(),
			ownerOptions: this.effectiveOwnerOptions(),
			groupMembers: (id) => this._groupMembers.get(id) ?? null,
			ownerName: (id) => this.ownerName(id),
			statusFilter: this.statusFilter,
			categories: this.categories ?? this._loadedCategories,
			categoryFilter: this.categoryFilter
		};
	}

	/**
	 * Work out the rows and their events.  A row whose events are the same keeps its list, so it
	 * is not updated.
	 */
	private _group()
	{
		this._dirty = false;
		const grouper : PlannerGrouper = plannerGrouper(this.grouping);
		const context = this._context();
		const result = grouper.rows(context, this.egw());
		result.missingGroups.forEach(id => this._lookupGroup(id));
		const grouped = groupPlannerEvents(grouper, this._records(), result.rows, context);
		const events = new Map<string, EventRecord[]>();
		for(const [id, list] of grouped)
		{
			const old = this._rowEvents.get(id);
			events.set(id, old && old.length === list.length && old.every((record, i) => record === list[i]) ? old : list);
		}
		// The months of the yearly planner are all shown, with or without events
		const rows = this.hideEmpty && this.grouping !== "month" ? result.rows.filter(row => events.get(row.id)?.length) : result.rows;
		// Keep the row objects that did not change, so their rows are not updated
		this._rows = rows.map(row =>
		{
			const old = this._rows.find(r => r.id === row.id);
			return old && JSON.stringify(old) === JSON.stringify(row) ? old : row;
		});
		this._rowEvents = events;
	}

	/**
	 * Look up the members of a group the owner options do not list; the rows are grouped again
	 * when they arrive.  A group whose lookup fails or that has no members shows nobody.
	 */
	private async _lookupGroup(id : string)
	{
		if(this._groupRequests.has(id) || this._groupMembers.has(id))
		{
			return;
		}
		this._groupRequests.add(id);
		let members : string[] = [];
		try
		{
			const egw = this.egw();
			const data = typeof egw?.accountData === "function" ? await egw.accountData(parseInt(id), "account_fullname", true) : null;
			members = Object.keys(data ?? {}).filter(member => member !== id);
		}
		catch(e)
		{
			members = [];
		}
		this._groupMembers.set(id, members);
		this._groupRequests.delete(id);
		this._changed();
	}

	/** Load the category list, when none is given */
	private _loadCategories()
	{
		if(this.categories || this._loadedCategories || this._categoryRequest || this.grouping !== "category")
		{
			return;
		}
		this._categoryRequest = true;
		loadCategoryOptions(this.egw()).then(list =>
		{
			this._loadedCategories = Array.isArray(list) ? list : [];
			this._changed();
		}, () =>
		{
			this._loadedCategories = [];
		});
	}

	/** Load the holidays of the years of the range */
	private _loadHolidays()
	{
		const egw = this.egw();
		if(typeof egw?.holidays !== "function")
		{
			return;
		}
		const years = new Set(this._rangeDays().map(day => day.getUTCFullYear()));
		for(const year of years)
		{
			if(this._holidayYears.has(year))
			{
				continue;
			}
			this._holidayYears.add(year);
			Promise.resolve(egw.holidays(year)).then(list =>
			{
				if(list && typeof list === "object")
				{
					this._holidays = {...this._holidays, ...list};
				}
			}, () => {});
		}
	}

	/**
	 * An event's record changed in the cache.  When it moved to another day the day lists of all
	 * owners are stored anew; the rows are worked out again (it may belong in other rows now).
	 */
	private _handleEventUpdate(event : CustomEvent<CalendarEventUpdateDetail>)
	{
		const current = event.detail?.previous;
		const incoming = event.detail?.value;
		if(!current || current.readonly_holiday)
		{
			return;
		}
		if(incoming && incoming.date !== current.date)
		{
			const egw = this.egw();
			const changes = daywiseListChanges(incoming, current, this.owner, this.currentUser(),
				id => egw.dataGetUIDdata(id)?.data);
			for(const [id, list] of Object.entries(changes))
			{
				if(id)
				{
					egw.dataStoreUID(id, list);
				}
			}
		}
		this._changed();
	}

	willUpdate(changedProperties : PropertyValues)
	{
		super.willUpdate(changedProperties);
		if(["startDate", "endDate", "groupBy", "owner"].some(p => changedProperties.has(p)) || changedProperties.has("value"))
		{
			this._storeValue();
		}
		if(["startDate", "endDate", "groupBy", "owner", "showWeekend", "statusFilter", "category", "categories",
			"ownerOptions", "hideEmpty", "prepareEvent", "_loadedCategories"].some(p => changedProperties.has(p)))
		{
			this._dirty = true;
		}
		if(changedProperties.has("prepareEvent"))
		{
			this._prepared = new WeakMap();
		}
		if(["startDate", "endDate", "groupBy", "owner"].some(p => changedProperties.has(p)) || !this.hasUpdated)
		{
			// Day lists already in the cache arrive at once, and are grouped in this update
			this._register();
			this._loadHolidays();
		}
		if(this._dirty)
		{
			this._group();
		}
		if(["startDate", "endDate", "groupBy", "showWeekend"].some(p => changedProperties.has(p)))
		{
			this._updateNow();
		}
	}

	updated(changedProperties : PropertyValues)
	{
		super.updated(changedProperties);
		if(changedProperties.has("groupBy") || changedProperties.has("categories") || changedProperties.size && !this._categoryRequest)
		{
			this._loadCategories();
		}
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Now line                                                                                 */
	/* ---------------------------------------------------------------------------------------- */

	private _updateNow()
	{
		this._stopNowTimer();
		const start = this.startDate;
		const end = this.endDate ?? start;
		const now = new Date();
		const user = new Date(todayDate(now).getTime() + (now.getHours() * 60 + now.getMinutes()) * 60000);
		// The end date is any time of the last day: the row ends with that day
		const last = end ? endOfDay(end) : null;
		const shown = this.isConnected && start && last && this.grouping !== "month" && user >= start && user <= last;
		this._now = shown ? plannerPosition(user, {start, end: last, grouping: this.grouping, showWeekend: this.showWeekend}) : null;
		if(shown)
		{
			this._nowTimer = window.setTimeout(() => this._updateNow(), (60 - now.getSeconds()) * 1000);
		}
	}

	private _stopNowTimer()
	{
		if(this._nowTimer !== null)
		{
			window.clearTimeout(this._nowTimer);
			this._nowTimer = null;
		}
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Interaction                                                                              */
	/* ---------------------------------------------------------------------------------------- */

	/**
	 * A click on an event opens it, after the `onclick` handler (called with the DOM event and the
	 * planner) did not return false.  Clicks elsewhere do not call `onclick`.
	 */
	_handleClick(event : MouseEvent) : boolean
	{
		if(this.readonly || this.disabled)
		{
			return true;
		}
		const path = event.composedPath();
		const calendarEvent = <CalendarEvent>path.find(n => (<HTMLElement>n).localName === "calendar-event");
		if(!calendarEvent || path.indexOf(calendarEvent) > path.indexOf(this))
		{
			return true;
		}
		let result = true;
		if(typeof this.onclick === "function")
		{
			result = this.onclick.call(this, event, this) !== false;
		}
		event.stopImmediatePropagation();
		if(result && !calendarEvent.readonly && !calendarEvent.classList.contains("rowNoView") && calendarEvent.value)
		{
			calendarEvent.recurPrompt();
			return false;
		}
		return result;
	}

	/** A header cell was clicked */
	private _headerClick(event : MouseEvent, change : PlannerHeaderChange | null)
	{
		if(!change || this.readonly)
		{
			return;
		}
		event.stopPropagation();
		this.dispatchChange({
			...(change.plannerView ? {plannerView: change.plannerView} : {}),
			...(change.sortby ? {sortby: change.sortby} : {}),
			date: new Date(change.date.getTime())
		});
	}

	/** A row's title was clicked */
	private _handleRowTitle(event : CustomEvent<PlannerRowChange>)
	{
		event.stopPropagation();
		const change = event.detail ?? {};
		this.dispatchChange({
			...(change.owner ? {owner: [...change.owner]} : {}),
			...(change.category ? {category: [...change.category]} : {}),
			...(change.sortby ? {sortby: change.sortby} : {}),
			...(change.date ? {date: new Date(change.date.getTime())} : {})
		});
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Rendering                                                                                */
	/* ---------------------------------------------------------------------------------------- */

	private _scales() : PlannerHeaderScale[]
	{
		const egw = this.egw();
		if(!this.startDate)
		{
			return [];
		}
		return plannerHeaderScales({
			start: this.startDate,
			end: this.endDate ?? this.startDate,
			grouping: this.grouping,
			showWeekend: this.showWeekend,
			weekStart: "" + (egw?.preference?.("weekdaystarts", "calendar") || "Monday"),
			twelveHour: egw?.preference?.("timeformat") == "12",
			today: todayDate(),
			holidays: (day) => this._holidays[day] ?? []
		}, egw);
	}

	/**
	 * Width the time part needs so the header's texts can be read, in em: the scale with the most
	 * cells, times the width one of its cells needs
	 */
	private _minTimeWidth(scales : PlannerHeaderScale[]) : number
	{
		const days = this.startDate && this.endDate ? Math.round((this.endDate.getTime() - this.startDate.getTime()) / DAY_MS) + 1 : 1;
		const cellWidth = {
			months: 5, weeks: 4.5, hours: 1.6, day_of_month: 1.4, title: 0,
			days: days <= 3 ? 12 : (days <= 7 ? 7 : 1.6)
		};
		return Math.max(0, ...scales.map(scale => scale.cells.filter(c => c.label).length * (cellWidth[scale.kind] ?? 0)));
	}

	private _cellTemplate(scale : PlannerHeaderScale, cell : PlannerHeaderCell)
	{
		const clickable = !!cell.change && !this.readonly;
		const flags = ["today", "weekend", "holiday", "birthday"].filter(flag => cell[flag]);
		const lines = cell.label.split("\n");
		return html`
			<div part=${["scale-cell", ...flags].join(" ")}
				 class=${classMap({
					 planner__cell: true,
					 "planner__cell--today": !!cell.today,
					 "planner__cell--weekend": !!cell.weekend,
					 "planner__cell--holiday": !!cell.holiday,
					 "planner__cell--birthday": !!cell.birthday
				 })}
				 role="columnheader"
				 style=${styleMap({"grid-column": "span " + cell.span})}
				 title=${cell.title || nothing}
				 data-date=${cell.date ? cell.date.toJSON() : nothing}
			>
				<span class="planner__text">
					<span class=${classMap({planner__label: true, et2_clickable: clickable, et2_link: clickable})}
						  @click=${(e : MouseEvent) => this._headerClick(e, cell.change)}
					>${lines.map((line, i) => i ? html`<br/>${line}` : line)}</span>
					${cell.year ? html`<span class=${classMap({planner__label: true, et2_clickable: !this.readonly, et2_link: !this.readonly})}
											 @click=${(e : MouseEvent) => this._headerClick(e, cell.year.change)}
					>${cell.year.label}</span>` : nothing}
					${cell.birthdayIcon ? html`<sl-icon name="cake2" class="planner__birthday" aria-hidden="true"></sl-icon>` : nothing}
				</span>
			</div>`;
	}

	/**
	 * Behind the rows, down to the planner's bottom: the lines of the scales that have them,
	 * weekends and holidays (by day), and the current time.  Today is marked in the header only.
	 */
	private _backgroundTemplate(scales : PlannerHeaderScale[], rowCount : number)
	{
		return html`
			<div class="planner__background" aria-hidden="true"
				 style=${styleMap({"grid-row": "2 / -1"})}
			>
				${scales.filter(scale => scale.grid || scale.kind === "day_of_month").map(scale => html`
					<div class=${"planner__layer planner__layer--" + scale.kind}
						 style=${styleMap({"--units": String(scale.units)})}
					>
						${scale.cells.map(cell => html`
							<div class=${classMap({
								planner__column: true,
								"planner__column--weekend": !!cell.weekend,
								"planner__column--holiday": !!(cell.holiday || cell.birthday)
							})}
								 style=${styleMap({"grid-column": "span " + cell.span})}
							></div>`)}
					</div>`)}
				${this._now === null ? nothing : html`
					<div class="planner__layer planner__now-track" style=${styleMap({"--now": String(this._now)})}>
						<div part="now" class="planner__now calendar_now"></div>
					</div>`}
			</div>`;
	}

	private _rowTemplate(row : PlannerRow, index : number)
	{
		const marker = this._marker?.key === row.id ? this._marker.marker : null;
		return html`
			<calendar-planner_row
					part="row"
					style=${styleMap({"grid-row": String(index + 2)})}
					data-row-id=${row.id}
					.startDate=${row.start}
					.endDate=${row.end}
					.owner=${row.owner.length ? row.owner : this.owner}
					.category=${row.category}
					.label=${row.label}
					.titleChange=${row.change}
					.rowData=${row.data}
					.events=${this._rowEvents.get(row.id) ?? []}
					.groupBy=${this.grouping}
					.showWeekend=${this.showWeekend}
					.granularity=${this.granularity > 0 ? this.granularity : 30}
					.readonly=${this.readonly}
					.resizableEvents=${!this.readonly}
					.actionHost=${this.readonly ? null : this._actions}
					.marker=${marker}
					.holidays=${this.grouping === "month" ? this._holidays : null}
					.today=${this.grouping === "month" ? todayDate() : null}
					.current=${row.current}
					.hasChildren=${row.hasChildren}
			></calendar-planner_row>`;
	}

	render()
	{
		const scales = this._scales();
		const egw = this.egw();
		const title = egw?.lang?.(plannerGrouper(this.grouping).title) ?? "";
		const rows = this._rows;
		return html`
			<div part="base" class=${classMap({planner: true, ["planner--" + this.grouping]: true})}
				 role="grid" aria-rowcount=${rows.length + 1}
			>
				<div part="scroll" class="planner__scroll">
					<div class="planner__grid" style=${styleMap({
						"--planner-time-needed": this._minTimeWidth(scales) + "em",
						"--planner-row-count": String(Math.max(rows.length, 1))
					})}>
						<div part="corner" class="planner__corner" role="columnheader">${title}</div>
						<div part="header" class="planner__header" role="row">
							${scales.map(scale => html`
								<div part=${"scale " + scale.kind} class=${"planner__scale planner__scale--" + scale.kind}
									 style=${styleMap({"--units": String(scale.units)})}
								>
									${scale.cells.map(cell => this._cellTemplate(scale, cell))}
								</div>`)}
						</div>
						${this._backgroundTemplate(scales, rows.length)}
						${repeat(rows, row => row.id, (row, index) => this._rowTemplate(row, index))}
						<div class="planner__label-filler" aria-hidden="true"></div>
					</div>
				</div>
				${this.loadingTemplate()}
			</div>`;
	}
}

declare global
{
	interface HTMLElementTagNameMap
	{
		"calendar-planner" : CalendarPlanner;
	}
}
