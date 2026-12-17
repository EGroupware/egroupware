/*
 * EGroupware calendar: days side by side with a time scale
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
import {HasSlotController} from "../../../api/js/etemplate/Et2Widget/slot";
import {formatTime} from "../../../api/js/etemplate/Et2Date/Et2Date";
import type {EgwActionObject} from "../../../api/js/egw_action/EgwActionObject";
import type {FindActionTarget} from "../../../api/js/etemplate/FindActionTarget";
import "../CalendarDayColumn/CalendarDayColumn";
import type {CalendarEvent} from "../CalendarEvent/CalendarEvent";
import type {CalendarDayColumn, CalendarDayMarker} from "../CalendarDayColumn/CalendarDayColumn";
import {EVENT_UID_PREFIX} from "../eventInfo";
import {CalendarActionController} from "../controllers/CalendarActionController";
import {CalendarDropController} from "../controllers/CalendarDropController";
import {DragCreateController} from "../controllers/DragCreateController";
import {EventResizeController} from "../controllers/EventResizeController";
import {HiddenEventsController} from "../controllers/HiddenEventsController";
import {SortableController} from "../controllers/SortableController";
import {VisibleSizeController} from "../controllers/VisibleSizeController";
import {dispatchReorder} from "../interactions/calendarDefaultActions";
import {ymd} from "../layout/dates";
import {consolidateFrom, daywiseCacheId} from "../layout/dayLists";
import type {WholeDayOnTop} from "../layout/dayLanes";
import {dayList, dayScaleMetrics, dayScaleRows, dayTimeFromPosition, weekNumber} from "../layout/timeScale";
import {CalendarView, nowMinutes, referenceMonth, todayDate} from "../CalendarView/CalendarView";
import type {CalendarSlot} from "../CalendarView/CalendarView";
import styles from "./CalendarTimegrid.styles";
import {styleList} from "../../../api/js/etemplate/Et2Widget/Et2Widget";

/** A row of the view: the time grid's range and owners, as the application gives it */
export interface CalendarTimegridValue
{
	/** Widget id of the time grid */
	id? : string;
	start_date? : Date | string;
	end_date? : Date | string;
	owner? : string | number | (string | number)[];
	/** Events of a day, by Ymd, when no range is given: the range is taken from the days */
	[day : string] : any;
}

/**
 * First and last day of a row: its start_date and end_date, or without them the first and last of
 * its keys that are days (Ymd); null when it has neither
 */
export function rowRange(value : CalendarTimegridValue | null | undefined) : { start : Date | string, end : Date | string } | null
{
	if(!value || typeof value !== "object")
	{
		return null;
	}
	if(value.start_date || value.end_date)
	{
		const start = value.start_date || value.end_date;
		return {start, end: value.end_date || start};
	}
	const days = Object.keys(value).filter(k => /^\d{8}$/.test(k)).sort();
	return days.length ? {start: days[0], end: days[days.length - 1]} : null;
}

/** One day column: its date and owners */
interface DayColumnSpec
{
	key : string;
	date : Date;
	owner : string[];
	label : string;
}

/**
 * @summary Days side by side, with a time scale on the left; or, with granularity 0, each day's
 * events as a list.
 *
 * The time grid shows the days from `startDate` to `endDate` (at most 15, without Saturday and
 * Sunday when `showWeekend` is off), one `calendar-daycol` each, for the owners in `owner`.  A
 * single day with several owners (fewer than the "day_consolidate" preference, 6 by default)
 * shows one column per owner instead, each titled with the owner's name.
 *
 * The header row has the week number (or the owner's name, when a single other user's calendar
 * is shown) and the days' headers.  Clicking the week number asks for the week view, the owner's
 * name for that owner alone, a day's title for that day (`et2-change`).  Clicking an event opens
 * it, after `onclick` (called with the DOM event and the time grid) did not return false.
 *
 * Sizing: the time grid fills the height its container gives it.  The time scale is sized so the
 * working hours plus one hour fill the visible part below the header, and the view is scrolled
 * to the start of the working day when it is first laid out and when the time scale changes
 * (granularity, working hours, `fixed`); a resize keeps the hour at the top.  With `fixed` (set
 * by the container when its rows do not fit) the time grid is at least as high as its header plus
 * one line per time row of the working hours, does not scroll and shows the working hours only;
 * the day titles then stay in view while the container scrolls.  With granularity 0 (`list`)
 * there is no time scale and no "now" line.
 *
 * Actions: the time grid is the action host of its events (one action object for the view, the
 * events' objects created when they are acted on) and opens their context menu.  The actions are
 * the time grid's `actions`, or those of the nearest ancestor that has them.
 *
 * Pointer interactions (none when read-only):
 * - A click on empty time, the all-day area or an empty list asks for a new event there; pressing
 *   on empty time and dragging asks for one with the dragged range, shown with its times while
 *   dragging (`et2-event-create`).  The slot under the mouse is highlighted.
 * - Dragging the bottom edge of an event that ends on its day changes its end, in steps of the
 *   granularity (`et2-event-change`, action `resize`).
 * - Escape cancels a drag for a new event or a new end.
 * - Events are dragged with the calendar's drag and drop actions: to another time, day, row or the
 *   all-day area (`move`), to an owner who is not a participant ("Invite" / "Move to"), or to other
 *   applications; entries of other applications dropped on an event are linked to it, dropped on
 *   empty time they open a new event linked to them.  Where the event would go is highlighted with
 *   its new time.
 * - With one column per owner, dragging an owner's title reorders the columns (`et2-reorder`).
 * Changes and new events are saved or opened by the view, unless a listener cancels the event, see
 * CalendarView.
 *
 * @slot corner - Replaces the week number (or owner name) in the corner above the time scale.
 * @slot header - Above the time grid.
 * @slot footer - Below the time grid.
 *
 * @event {CustomEvent<CalendarChangeDetail>} et2-change - The user clicked the week number (detail
 *    `{view: "week", date, startDate, endDate, owner}`), the owner's name (`{owner}`) or a day's
 *    title (`{view: "day", date, startDate, endDate}`).
 * @event {CustomEvent<CalendarEventChangeDetail>} et2-event-change - An event was moved, resized,
 *    an owner invited or the event moved to an owner, or entries linked to it.
 * @event {CustomEvent<CalendarEventCreateDetail>} et2-event-create - The user asked for a new event.
 * @event {CustomEvent<CalendarReorderDetail>} et2-reorder - The owners' columns were reordered
 *    (`kind` "columns").
 *
 * @csspart base - The time grid.
 * @csspart owner - The owner's name above the days, when one other user's calendar is shown.
 * @csspart corner - Cell above the time scale, with the week number.
 * @csspart scroll - The part below the header row that scrolls.
 * @csspart time-labels - The time scale.
 * @csspart time-label - One time of the time scale.
 * @csspart now - The line at the current time.
 * @csspart day - Each day column (forwarded: day-header, day-title, day-all-day, day-events,
 *    day-hidden-before, day-hidden-after, day-marker).
 *
 * @cssproperty [--timegrid-labels-width=4.2em] - Width of the time scale (4.7em with 12 hour times).
 * @cssproperty [--timegrid-line-height=1lh] - Lowest height of one time row; a row of time grids is cut to the working hours when this does not fit.
 * @cssproperty [--timegrid-border-color=var(--sl-color-neutral-400, silver)] - Lines of the grid.
 * @cssproperty [--timegrid-off-hours-background=10 % of --sl-color-neutral-500] - Background of the hours outside the working day.
 * @cssproperty [--timegrid-now-color=red] - The line at the current time.
 * @cssproperty [--timegrid-owner-color=white] - Text of the owner's name.
 * @cssproperty [--timegrid-owner-background=#2D6393] - Background of the owner's name.
 * @cssproperty [--timegrid-list-min-height=8em] - Smallest height of a time grid shown as a list (no time scale) among other rows; below it the rows scroll.
 */
@customElement("calendar-timegrid")
export class CalendarTimegrid extends CalendarView implements FindActionTarget
{
	static get styles()
	{
		return [
			...styleList(super.styles),
			styles
		];
	}

	/**
	 * Range, owners and optionally the events of the days, see CalendarTimegridValue and set_value().
	 * Set as a property (eg. by calendar-stack), a value without range is taken as days as
	 * set_value() does; id, owner and range are then the properties' own.
	 */
	@property({attribute: false})
	value : CalendarTimegridValue | null = null;

	/** The value whose days were last put into the data cache */
	private _storedValue : CalendarTimegridValue | null = null;

	/**
	 * Cut to the working hours and as high as needed (set by the container), attribute `fixed`
	 */
	@property({type: Boolean, reflect: true})
	fixed = false;

	/**
	 * State: list mode (granularity 0), attribute `list`
	 */
	@property({type: Boolean, reflect: true})
	list = false;

	/**
	 * State: one column per owner for a single day, attribute `daily-owner`
	 */
	@property({type: Boolean, reflect: true, attribute: "daily-owner"})
	dailyOwner = false;

	/**
	 * Number of time grids shown together (the container's rows).  With several, the week number
	 * is shown instead of a single owner's name.
	 */
	@property({type: Number, attribute: "row-count"})
	rowCount = 1;

	/**
	 * Hide the day titles, keeping the all-day events (rows after the first, when every row shows
	 * the same days), attribute `hide-day-titles`
	 */
	@property({type: Boolean, reflect: true, attribute: "hide-day-titles"})
	hideDayTitles = false;

	/**
	 * The month (1 - 12) the whole view is in, for marking days of other months.  Default: from
	 * the time grid's own range.
	 */
	@property({type: Number, attribute: "reference-month"})
	referenceMonth : number | null = null;

	/**
	 * Which whole-day events go to the all-day area of each day: `non-blocking` ones only, `all`,
	 * `all-but-own` (all except those the user takes part in) or `none`
	 */
	@property({type: String, attribute: "whole-day"})
	wholeDay : WholeDayOnTop = "non-blocking";

	/** The days shown */
	@state()
	private _days : Date[] = [];

	/** Height of the header row, as last measured, in px */
	@state()
	private _headerHeight = 0;

	/** Minutes of the current time, while today is shown */
	@state()
	private _now : number | null = null;

	/** The highlighted time span and the key of its column */
	@state()
	private _marker : { key : string, marker : CalendarDayMarker } | null = null;

	private _columns : DayColumnSpec[] = [];
	private _nowTimer : number | null = null;
	/** Settings the scroll position was last set for */
	private _scrollKey = "";
	/** Minute at the top of the visible part, kept over a resize */
	private _topMinute : number | null = null;
	/** Height of the time rows when _topMinute was taken */
	private _topMinuteHeight = 0;
	/** Owner was given as a single id, not as a list */
	private _singleOwner = false;

	private _slots = new HasSlotController(<any>this, "corner", "header", "footer");
	private _actions = new CalendarActionController(<any>this);
	private _hidden = new HiddenEventsController(this, {
		root: () => this.list ? null : this.scrollElement,
		// Events under the sticky header are out of view; an IntersectionObserver margin takes whole
		// px only, so the header's height is rounded up.  One more px at top and bottom: an event
		// that only touches the visible part (eg. it ends where the scrolled-to working day starts)
		// counts as intersecting for the observer, but nothing of it can be seen
		rootMargin: () => `-${Math.ceil(this._headerHeight) + 1}px 0px -1px 0px`
	});
	private _size = new VisibleSizeController(this, {
		target: () => this.scrollElement,
		callback: () => this._resized()
	});
	private _create = new DragCreateController(this);
	private _resize = new EventResizeController(this);
	private _drop = new CalendarDropController(this, this._actions);
	private _sortColumns = new SortableController(this, {
		element: () => this.shadowRoot?.querySelector<HTMLElement>(".timegrid__grid"),
		draggable: "calendar-daycol",
		handle: ".daycol__title",
		direction: "horizontal",
		enabled: () => this.dailyOwner && !this.readonly && this._columns.length > 1,
		moved: (items) => this._placeColumns(items),
		sorted: (items, oldIndex, newIndex) => this._columnsSorted(items, oldIndex, newIndex)
	});

	constructor()
	{
		super();
		this._handleScroll = this._handleScroll.bind(this);
	}

	connectedCallback()
	{
		super.connectedCallback();
		this._updateNow();
	}

	disconnectedCallback()
	{
		super.disconnectedCallback();
		this._stopNowTimer();
		// The scroll settings are kept: moved elsewhere (eg. rows reordered), it scrolls back to
		// the minute it showed once it is laid out again
	}

	/**
	 * Whose calendars are shown: a single id, a list or a comma separated string; 0 means the
	 * current user.  Read as a list of string ids.  Whether a single id or a list was given decides
	 * between week number and owner name in the corner.
	 */
	set owner(value : string | number | (string | number)[])
	{
		this._singleOwner = !Array.isArray(value) && !(typeof value === "string" && value.includes(","));
		super.owner = value;
	}

	get owner() : string[]
	{
		return super.owner;
	}

	/**
	 * Set range, owners and the events of the days, as the template loader does with the content
	 *
	 * Without start_date and end_date the keys of the value are taken as days (Ymd) holding that
	 * day's events: the range goes from the first to the last day, and the events are put into the
	 * data cache, with the day lists for the owners, where the days read them from.
	 */
	set_value(value : CalendarTimegridValue)
	{
		if(!value || typeof value !== "object")
		{
			return;
		}
		const {id, start_date, end_date, owner, ...days} = value;
		if(id)
		{
			this.id = id;
		}
		if(owner !== undefined && owner !== null)
		{
			this.owner = owner;
		}
		if(start_date || end_date)
		{
			if(start_date)
			{
				this.startDate = start_date;
			}
			if(end_date)
			{
				this.endDate = end_date;
			}
		}
		else
		{
			this._storeDays(value);
		}
		this.value = value;
	}

	/**
	 * Take the range from the days of a value without range, and put their events into the data
	 * cache; once per value
	 */
	private _storeDays(value : CalendarTimegridValue)
	{
		if(value === this._storedValue)
		{
			return;
		}
		this._storedValue = value;
		const range = rowRange(value);
		if(!range)
		{
			return;
		}
		const {id, start_date, end_date, owner, ...days} = value;
		const keys = Object.keys(days).filter(k => /^\d{8}$/.test(k)).sort();
		this.startDate = range.start;
		this.endDate = range.end;
		const egw = this.egw();
		const owners = this.owner.length ? this.owner : [this.currentUser()];
		const consolidated = this._isConsolidated(owners, keys.length === 1 ? "day" : "week");
		for(const day of keys)
		{
			const list = [];
			for(const event of (Array.isArray(days[day]) ? days[day] : Object.values(days[day] || {})))
			{
				if(!event?.row_id)
				{
					continue;
				}
				list.push(event.row_id);
				egw.dataStoreUID(EVENT_UID_PREFIX + event.row_id, {...event});
			}
			for(const owner of consolidated ? [owners] : owners)
			{
				egw.dataStoreUID(daywiseCacheId(day, owner, this.currentUser()), list);
			}
		}
	}

	/**
	 * One view for all owners, or one per owner, as the user's preferences say
	 */
	private _isConsolidated(owners : string[], view : "day" | "week") : boolean
	{
		return !(owners.length > 1 && owners.length < consolidateFrom(this.egw(), view));
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Public API                                                                               */
	/* ---------------------------------------------------------------------------------------- */

	/**
	 * The day columns, in display order
	 */
	get dayColumns() : CalendarDayColumn[]
	{
		return Array.from(this.shadowRoot?.querySelectorAll("calendar-daycol") ?? []);
	}

	/**
	 * The dates shown, in order (copies)
	 */
	get days() : Date[]
	{
		return this._days.map(d => new Date(d.getTime()));
	}

	/**
	 * The part that scrolls (the days below the header row)
	 */
	get scrollElement() : HTMLElement | null
	{
		return this.shadowRoot?.querySelector(".timegrid__scroll") ?? null;
	}

	/**
	 * The elements of the header: their height plus one line per working time row is the height
	 * the time grid needs to show the working hours
	 */
	get headerElements() : HTMLElement[]
	{
		return <HTMLElement[]>[
			this.shadowRoot?.querySelector(".timegrid__owner"),
			this.shadowRoot?.querySelector(".timegrid__corner")
		].filter(Boolean);
	}

	/**
	 * Height of the header (owner name and header row), in px
	 */
	get headerHeight() : number
	{
		return this.headerElements.reduce((sum, e) => sum + e.offsetHeight, 0);
	}

	/**
	 * Lowest height of one time row (--timegrid-line-height), in px
	 */
	get lineHeight() : number
	{
		return this.shadowRoot?.querySelector<HTMLElement>(".timegrid__line")?.offsetHeight || 0;
	}

	/**
	 * Height needed to show the header and the working hours with one line per time row, in px
	 */
	get neededHeight() : number
	{
		const rows = this.granularity > 0 ? (this.workdayEnd - this.workdayStart) * 60 / this.granularity : 0;
		return this.headerHeight + rows * this.lineHeight;
	}

	/**
	 * Minute of the day at the top of the visible part, null in list mode or before layout
	 */
	get scrollMinute() : number | null
	{
		const rows = this._rowsElement();
		const scroll = this.scrollElement;
		if(this.list || !rows || !scroll || !rows.offsetHeight)
		{
			return null;
		}
		return scroll.scrollTop / rows.offsetHeight * 1440;
	}

	/**
	 * Scroll so a minute of the day is at the top of the visible part (below the header)
	 */
	scrollToMinute(minute : number)
	{
		const rows = this._rowsElement();
		const scroll = this.scrollElement;
		if(this.list || !rows || !scroll)
		{
			return;
		}
		scroll.scrollTop = minute / 1440 * rows.offsetHeight;
		this._topMinute = minute;
		this._topMinuteHeight = rows.offsetHeight;
	}

	/**
	 * The place in the time grid at a point (client coordinates), from the day columns' own
	 * geometry: the column across, then its all-day area or the time slot (granularity rows from
	 * midnight) at that height.  Null outside the days, over a day's title, or before layout.
	 *
	 * @param column take this column, wherever the point is across
	 */
	slotAt(clientX : number, clientY : number, column? : CalendarDayColumn) : CalendarSlot | null
	{
		const columns = this.dayColumns;
		const scroll = this.scrollElement?.getBoundingClientRect();
		if(!scroll || clientY < scroll.top || clientY > scroll.bottom)
		{
			return null;
		}
		const index = column ? columns.indexOf(column) : columns.findIndex(c =>
		{
			const rect = c.getBoundingClientRect();
			return clientX >= rect.left && clientX < rect.right;
		});
		const found = columns[index];
		const area = found?.areaAt(clientY);
		if(!found?.date || !area || area === "title")
		{
			return null;
		}
		const date = new Date(found.date.getTime());
		const wholeDay = area === "all-day" && !this.list;
		let minute : number | null = null;
		if(!wholeDay && !this.list)
		{
			const exact = found.minuteAt(clientY);
			minute = exact === null ? null : dayTimeFromPosition(exact, this.granularity, this.granularity);
		}
		return {
			column: found,
			index,
			date,
			owner: [...found.owner],
			wholeDay,
			minute,
			start: new Date(date.getTime() + (minute ?? 0) * 60000)
		};
	}

	/**
	 * The highlighted time span, if any: the marker and its column
	 */
	get marker() : { column : CalendarDayColumn, marker : CalendarDayMarker } | null
	{
		const column = this._marker ? this.dayColumns.find(c => c.id === this._marker.key) : null;
		return column ? {column, marker: this._marker.marker} : null;
	}

	/**
	 * Highlight a time span (or the all-day area) of a day column; without column or marker
	 * nothing is highlighted
	 */
	setMarker(column : HTMLElement | null, marker : CalendarDayMarker | null)
	{
		const next = column && marker ? {key: column.id, marker} : null;
		const current = this._marker;
		if(!next && !current || next && current && next.key === current.key &&
			JSON.stringify(next.marker) === JSON.stringify(current.marker))
		{
			return;
		}
		this._marker = next;
	}

	/**
	 * A time of day as the time scale shows it, eg. "09:30"
	 *
	 * @param minute minutes from midnight
	 * @param column the day column the time is in (not needed: every day starts at midnight)
	 */
	timeLabel(minute : number, column? : HTMLElement) : string
	{
		return this._timeLabel(Math.round(minute) % 1440).trim();
	}

	/**
	 * The event a DOM event happened on, and its action object; see CalendarActionController.
	 * For drag and drop events, the drop target, see CalendarDropController.
	 */
	findActionTarget(event : Event) : { target : HTMLElement, action : EgwActionObject }
	{
		if(CalendarDropController.isDropEvent(event))
		{
			return <any>this._drop.findDropTarget(<DragEvent>event);
		}
		return <any>this._actions.findActionTarget(event);
	}

	/**
	 * The actions changed: link them anew
	 */
	protected _link_actions(actions)
	{
		this._actions.relink();
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Layout                                                                                   */
	/* ---------------------------------------------------------------------------------------- */

	willUpdate(changedProperties : PropertyValues)
	{
		super.willUpdate(changedProperties);
		// A value set as a property: its days give the range (changes the range before it is used)
		if(changedProperties.has("value") && this.value && !this.value.start_date && !this.value.end_date)
		{
			this._storeDays(this.value);
		}
		if(changedProperties.has("granularity"))
		{
			this.list = !(this.granularity > 0);
		}
		if(["startDate", "endDate", "showWeekend"].some(p => changedProperties.has(p)))
		{
			const start = this.startDate;
			this._days = start ? dayList(start, this.endDate ?? start, this.showWeekend) : [];
		}
		const max = consolidateFrom(this.egw(), "day");
		this.dailyOwner = this._days.length === 1 && this.owner.length > 1 && this.owner.length < max;
		this._columns = this._computeColumns();
		if(["startDate", "endDate", "showWeekend", "granularity"].some(p => changedProperties.has(p)))
		{
			this._updateNow();
		}
		this.classList.toggle("calendar_calTimeGridList", this.list);
		this.classList.toggle("calendar_calTimeGridFixed", this.fixed);
	}

	private _computeColumns() : DayColumnSpec[]
	{
		if(this.dailyOwner)
		{
			const date = this._days[0];
			return this.owner.map(owner => ({
				key: ymd(date) + "-" + owner,
				date,
				owner: [owner],
				label: this.ownerName(owner)
			}));
		}
		const single = this._days.length === 1;
		return this._days.map(date => ({
			key: ymd(date),
			date,
			owner: this.owner,
			label: single ? this.owner.map(o => this.ownerName(o)).join(", ") : ""
		}));
	}

	updated(changedProperties : PropertyValues)
	{
		super.updated(changedProperties);
		// Header elements are observed for their height; one gone (eg. the owner's name) is let go
		const headers = new Set<Element>(this.headerElements);
		this._size.observed.forEach(element => headers.has(element) || this._size.unobserve(element));
		headers.forEach(element => this._size.observe(<HTMLElement>element));
		this._checkScroll();
	}

	private _rowsElement() : HTMLElement | null
	{
		return this.shadowRoot?.querySelector(".timegrid__rows") ?? null;
	}

	/**
	 * A size changed (only called while visible): header height, scroll position
	 */
	private _resized()
	{
		const corner = this.shadowRoot?.querySelector<HTMLElement>(".timegrid__corner");
		// Not offsetHeight: rounded, the body row would start up to half a px off
		const height = corner?.getBoundingClientRect().height ?? 0;
		if(height && Math.abs(height - this._headerHeight) >= 0.5)
		{
			// The body row is sized from it: scroll once it is rendered with the new height
			this._headerHeight = height;
			this.updateComplete.then(() => this._checkScroll(true));
			return;
		}
		this._checkScroll(true);
	}

	/**
	 * The minutes of the day the body row shows: the whole day, or with `fixed` the working hours
	 */
	private _shown() : { start : number, minutes : number }
	{
		if(!this.fixed || this.list)
		{
			return {start: 0, minutes: 1440};
		}
		const start = Math.min(Math.max(this.workdayStart * 60, 0), 1440 - this.granularity);
		return {start, minutes: Math.min(Math.max((this.workdayEnd - this.workdayStart) * 60, this.granularity), 1440 - start)};
	}

	/**
	 * Scroll to the start of the working day the first time the time grid is laid out, and when
	 * the time scale changed; keep the minute at the top otherwise
	 */
	private _checkScroll(resized = false)
	{
		if(!this._size.visible || this.list || !this._headerHeight || !this._rowsElement()?.offsetHeight)
		{
			return;
		}
		const key = [this.granularity, this.workdayStart, this.workdayEnd, this.fixed].join("|");
		if(key !== this._scrollKey)
		{
			this._scrollKey = key;
			this.scrollToMinute(this.workdayStart * 60);
		}
		else if(resized && this._topMinute !== null)
		{
			this.scrollToMinute(this._topMinute);
		}
	}

	/**
	 * Remember the minute at the top when the user scrolled
	 *
	 * When the time rows change their height the browser moves the scroll position itself, to a
	 * minute of its own choice, and sends a scroll event as well.  That one is not taken: the rows
	 * no longer have the height the remembered minute was taken at, and the minute is put back at
	 * the top once the new size is known (_checkScroll()).
	 */
	private _handleScroll()
	{
		const minute = this.scrollMinute;
		const height = this._rowsElement()?.offsetHeight ?? 0;
		if(minute === null || this._topMinute !== null && height !== this._topMinuteHeight)
		{
			return;
		}
		this._topMinute = minute;
		this._topMinuteHeight = height;
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Now line                                                                                 */
	/* ---------------------------------------------------------------------------------------- */

	private _updateNow()
	{
		this._stopNowTimer();
		const today = ymd(todayDate());
		const shown = this.isConnected && !this.list && this._days.some(d => ymd(d) === today);
		this._now = shown ? nowMinutes() : null;
		if(shown)
		{
			const now = new Date();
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
	 * time grid) did not return false.  Clicks elsewhere do not call `onclick`.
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

	private _handleCornerClick(event : MouseEvent)
	{
		if(this.readonly || !this.startDate)
		{
			return;
		}
		event.stopPropagation();
		const start = new Date(this.startDate.getTime());
		this.dispatchChange({
			view: "week",
			date: start,
			startDate: new Date(start.getTime()),
			endDate: this.endDate ? new Date(this.endDate.getTime()) : new Date(start.getTime()),
			owner: [...this.owner]
		});
	}

	/**
	 * While an owner's column is dragged: place the columns in the order of the elements
	 */
	private _placeColumns(items : HTMLElement[])
	{
		items.forEach((item, index) => item.style.setProperty("grid-column", String(index + 2)));
	}

	/**
	 * An owner's column was dropped at another place: the elements are back in their order, tell
	 * the new order of the owners
	 */
	private _columnsSorted(items : HTMLElement[], oldIndex : number, newIndex : number)
	{
		this._placeColumns(items);
		const owners = this._columns.map(c => c.owner[0]);
		const [moved] = owners.splice(oldIndex, 1);
		owners.splice(newIndex, 0, moved);
		dispatchReorder(this, {
			kind: "columns",
			owner: owners,
			item: [moved],
			oldIndex,
			newIndex
		});
	}

	private _handleOwnerClick(event : MouseEvent)
	{
		if(this.readonly || this.owner.length !== 1)
		{
			return;
		}
		event.stopPropagation();
		this.dispatchChange({owner: [...this.owner]});
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Rendering                                                                                */
	/* ---------------------------------------------------------------------------------------- */

	/**
	 * What the header shows: the week number in the corner, the owner's name above the days, or
	 * both (a row of one owner that shows the days' titles)
	 */
	private _headerLabels() : { week : string, owner : string }
	{
		const owner = this.owner;
		const me = this.currentUser();
		const week = this.startDate ?
					 this.egw().lang("wk") + " " + weekNumber(this.startDate, "" + (this.egw()?.preference?.("weekdaystarts", "calendar") || "Monday")) :
					 "";
		if(owner.length !== 1)
		{
			// One column per owner of a single day: the columns carry the names, the corner stays empty
			return {week: this.dailyOwner ? "" : week, owner: ""};
		}
		if(this._singleOwner && owner[0] == me && this.rowCount === 1)
		{
			// The user's own calendar alone: the week number
			return {week, owner: ""};
		}
		if(this._singleOwner)
		{
			// A row for one owner: the owner's name, in one row of several the user's own too (a
			// resource always); the week number next to the days' titles, where they are shown
			if(isNaN(<any>owner[0]) || this._days.length !== 1)
			{
				return {week: this.hideDayTitles ? "" : week, owner: this.ownerName(owner[0])};
			}
			return {week, owner: ""};
		}
		// A list of one: the user's own calendar, or one of several rows - the week number
		if(this.rowCount !== 1 || owner[0] == me || this._days.length === 1)
		{
			return {week, owner: ""};
		}
		return {week: "", owner: this.ownerName(owner[0])};
	}

	private _timeLabel(minute : number) : string
	{
		const date = new Date(Date.UTC(2000, 0, 1, Math.floor(minute / 60), minute % 60));
		let label = formatTime(date);
		if(this.egw()?.preference?.("timeformat") == "12" && minute < 600)
		{
			label = "  " + label;
		}
		return label;
	}

	private _rowsTemplate()
	{
		if(this.list)
		{
			return nothing;
		}
		const shown = this._shown();
		const end = shown.start + shown.minutes;
		const granularity = this.granularity;
		// The rows of the minutes shown; one cut by the start or end of them is as much shorter
		const rows = dayScaleRows({dayStart: this.workdayStart, dayEnd: this.workdayEnd, granularity})
			.filter(row => row.minute + granularity > shown.start && row.minute < end)
			.map(row => ({...row, share: (Math.min(row.minute + granularity, end) - Math.max(row.minute, shown.start)) / granularity}));
		return html`
			<div class="timegrid__rows" part="time-labels" aria-hidden="true">
				${rows.map(row => html`
					<div class=${classMap({
						timegrid__row: true,
						"timegrid__row--work": row.workingHours,
						"timegrid__row--hour": row.minuteOfHour === 0 && row.minute >= shown.start
					})}
						 style=${styleMap(row.share < 1 ? {"flex-grow": String(row.share)} : {})}
					>
						${row.minute < shown.start ? nothing : html`
							<div part="time-label" class="timegrid__time et2_clickable"
								 data-hour=${row.hour} data-minute=${row.minuteOfHour}
							>${row.label ? this._timeLabel(row.minute) : ""}</div>`}
					</div>`)}
			</div>`;
	}

	private _nowTemplate()
	{
		if(this._now === null || this.list)
		{
			return nothing;
		}
		const today = ymd(todayDate());
		const index = this._columns.findIndex(c => ymd(c.date) === today);
		if(index < 0)
		{
			return nothing;
		}
		const shown = this._shown();
		if(this._now < shown.start || this._now > shown.start + shown.minutes)
		{
			return nothing;
		}
		const span = this.dailyOwner ? this._columns.length : 1;
		return html`
			<div class="timegrid__now-track"
				 style=${styleMap({
					 "grid-column": `${index + 2} / span ${span}`,
					 "--now": String(this._now)
				 })}
			>
				<div part="now" class="timegrid__now calendar_now"></div>
			</div>`;
	}

	/**
	 * Height of the whole day as a multiple of the visible height below the header: the working
	 * hours plus one hour fill it.  1 in list mode and with `fixed`, where the body row is what is
	 * visible.
	 */
	private _scale() : number
	{
		if(this.list || this.fixed)
		{
			return 1;
		}
		const settings = {dayStart: this.workdayStart, dayEnd: this.workdayEnd, granularity: this.granularity};
		return dayScaleMetrics(settings, 1).scale;
	}

	render()
	{
		const labels = this._headerLabels();
		const scale = this._scale();
		const shown = this._shown();
		const workingRows = this.list ? 0 : (this.workdayEnd - this.workdayStart) * 60 / this.granularity;
		const month = this.referenceMonth ?? referenceMonth(this._days[0] ?? null, this._days[this._days.length - 1] ?? null);
		const twelve = this.egw()?.preference?.("timeformat") == "12";
		const actionHost = this.readonly ? null : this._actions;
		return html`
			<div part="base" class=${classMap({timegrid: true, "timegrid--twelve-hour": twelve})}
				 role="grid" aria-readonly=${this.readonly ? "true" : "false"}
				 aria-label=${[labels.owner, labels.week].filter(Boolean).join(" ")}
			>
				<slot name="header" ?hidden=${!this._slots.test("header")}></slot>
				${labels.owner ? html`
					<div part="owner" class=${classMap({timegrid__owner: true, et2_clickable: this.owner.length === 1 && !this.readonly})}
						 @click=${this._handleOwnerClick}
					><span class="timegrid__owner-name">${labels.owner}</span></div>` : nothing}
				<div part="scroll" class="timegrid__scroll"
					 style=${styleMap({
						 // Measured: the body row is sized from the height below the header, which
						 // depends on the whole-day events and stays in the scrolling part (sticky)
						 "--timegrid-header-height": this._headerHeight + "px",
						 "--timegrid-scale": String(scale),
						 "--day-shown-start": String(shown.start),
						 "--day-shown-minutes": String(shown.minutes),
						 "--timegrid-working-rows": String(workingRows),
						 "--timegrid-columns": String(Math.max(this._columns.length, 1))
					 })}
					 @scroll=${this._handleScroll}
				>
					<div class="timegrid__line" aria-hidden="true"></div>
					<div class="timegrid__grid" role="row">
						<div part="corner" class=${classMap({timegrid__corner: true, et2_clickable: !!labels.week && !this.readonly})}
							 role="rowheader"
							 data-date=${this.startDate ? ymd(this.startDate) : ""} data-owner=${this.owner.join(",")}
							 @click=${this._handleCornerClick}
						>
							<slot name="corner">${labels.week}</slot>
						</div>
						${this._rowsTemplate()}
						${repeat(this._columns, c => c.key, (c, index) => html`
							<calendar-daycol
									part="day"
									style=${styleMap({"grid-column": String(index + 2)})}
									exportparts="header:day-header,title:day-title,all-day:day-all-day,events:day-events,hidden-before:day-hidden-before,hidden-after:day-hidden-after,marker:day-marker"
									role="gridcell"
									.id=${c.key}
									.date=${c.date}
									.owner=${c.owner}
									.label=${c.label}
									.granularity=${this.granularity}
									.wholeDay=${this.wholeDay}
									.readonly=${this.readonly}
									.fixed=${this.fixed}
									.referenceMonth=${month}
									.ownerOptions=${this.effectiveOwnerOptions()}
									.statusFilter=${this.statusFilter}
									.prepareEvent=${this.prepareEvent}
									.actionHost=${actionHost}
									.hiddenEvents=${this.list ? null : this._hidden}
									.resizableEvents=${!this.readonly && !this.list}
									.marker=${this._marker?.key === c.key ? this._marker.marker : null}
									?no-title=${this.hideDayTitles}
							></calendar-daycol>`)}
						${this._nowTemplate()}
					</div>
				</div>
				<slot name="footer" ?hidden=${!this._slots.test("footer")}></slot>
				${this.loadingTemplate()}
			</div>`;
	}
}

declare global
{
	interface HTMLElementTagNameMap
	{
		"calendar-timegrid" : CalendarTimegrid;
	}
}
