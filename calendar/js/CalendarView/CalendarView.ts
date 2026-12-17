/*
 * EGroupware calendar: base class of the calendar views
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import {html, LitElement, nothing, PropertyValues} from "lit";
import {property} from "lit/decorators/property.js";
import {Et2Widget, styleList} from "../../../api/js/etemplate/Et2Widget/Et2Widget";
import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";
import type {EventRecord, OptionEntry} from "../eventInfo";
import type {CalendarDayColumn} from "../CalendarDayColumn/CalendarDayColumn";
import type {CalendarPlannerRow} from "../CalendarPlannerRow/CalendarPlannerRow";
import {parseEventDate, startOfDay, ymd} from "../layout/dates";
import {fromYmd} from "../layout/timeScale";
import {CalendarWidgetTree} from "./CalendarWidgetTree";
import styles from "./CalendarView.styles";

/**
 * Detail of `et2-change`: the range the user asked for by clicking a day, week or owner header.
 * Only the fields that change are given.
 */
export interface CalendarChangeDetail
{
	/** The view to change to, `day` or `week` */
	view? : "day" | "week";
	/** Planner: the range to show around `date` (that day, its week or its month), staying in the planner */
	plannerView? : "day" | "week" | "month";
	/** Planner: how to group the rows, `user`, `month` (the yearly planner) or `category` */
	sortby? : "user" | "month" | "category";
	/** Planner: the categories to show (a category row's title was clicked) */
	category? : string[];
	/** The day to show (the first day of a week) */
	date? : Date;
	/** First and last day of the range asked for */
	startDate? : Date;
	endDate? : Date;
	/** The owners to show */
	owner? : string[];
}

/**
 * What the user did to an event:
 * - `move`: dragged to another time, day or owner (or to the all-day area)
 * - `resize`: dragged its bottom edge to another end
 * - `invite`: dropped on an owner who is not a participant, and chose "Invite"
 * - `change_participant`: as `invite`, but chose "Move to": the owners it came from are removed
 * - `link`: entries of other applications were dropped on it
 */
export type CalendarEventChangeAction = "move" | "resize" | "invite" | "change_participant" | "link";

/**
 * A place in a view the pointer is over: a time slot of a day column, its all-day area, a day of a
 * list, or a time of a planner row.  What slotAt() of a time grid and of a planner answer.
 */
export interface CalendarSlot
{
	/** The day column or planner row */
	column : CalendarDayColumn | CalendarPlannerRow;
	/** Its position among the view's day columns or rows */
	index : number;
	/**
	 * The day of the day column, midnight user time; for a planner row its first day, wherever
	 * along the row the place is (the day of the place itself is that of `start`)
	 */
	date : Date;
	/** The owners of the column or row */
	owner : string[];
	/** In the all-day area of a day column's header */
	wholeDay : boolean;
	/**
	 * Start of the time slot in minutes: from midnight in a day column, from the row's start in a
	 * planner row; null in the all-day area and in a list
	 */
	minute : number | null;
	/** The time of the slot (midnight of the day in the all-day area and in a list) */
	start : Date;
	/** Category a new event asked for there gets (a planner row of a category); none in a time grid */
	category? : string;
}

/**
 * Detail of `et2-event-change`, dispatched when the user changes an event in the view
 *
 * The record in `value` is a copy; the cached record is not changed.  Dates are user time (their
 * UTC fields are the user's wall clock), as the calendar keeps them.
 */
export interface CalendarEventChangeDetail
{
	/** The calendar-event that was changed */
	event? : HTMLElement;
	/** What was done, see CalendarEventChangeAction */
	action? : CalendarEventChangeAction;
	/** Copy of the event's record, as shown when the change started */
	value? : EventRecord;
	/** New start (move, resize; the start of the occurrence for invite and change_participant) */
	start? : Date;
	/** New end (move, resize) */
	end? : Date;
	/** New length in seconds, end - start (move, resize) */
	duration? : number;
	/** The event is a whole-day event afterwards (move) */
	wholeDay? : boolean;
	/** Dropped on the all-day area: the event is to be whole day and not blocking time (move) */
	nonBlocking? : boolean;
	/** The day it was dropped on, midnight (move, invite, change_participant) */
	date? : Date;
	/** Owners of the column or row the event came from */
	sourceOwner? : string[];
	/** Owners of the column or row it was dropped on (move, invite, change_participant) */
	targetOwner? : string[];
	/** Entries dropped on the event, to link to it (link) */
	links? : { app : string, id : string }[];
	/**
	 * The answer to the question whether to change the occurrence or the series: "exception",
	 * "series", or "single" for an event that does not repeat
	 */
	button? : string;
	[name : string] : any;
}

/**
 * Detail of `et2-event-create`, dispatched when the user asks for a new event by clicking or
 * dragging on empty time, the all-day area or an empty list, or by dropping entries of other
 * applications there
 */
export interface CalendarEventCreateDetail
{
	/** Start, user time; midnight for a whole-day event */
	start : Date;
	/** End, user time; 23:59 of the last day for a whole-day event */
	end : Date;
	/** Owners of the column or row the event is asked for */
	owner : string[];
	/** Asked for in the all-day area: a whole-day event */
	wholeDay : boolean;
	/** A whole-day event asked for by clicking the all-day area does not block time */
	nonBlocking? : boolean;
	/** True when a range was dragged; false for a click, where the end is a suggestion */
	dragged : boolean;
	/** The view has no time scale (list): only the day was chosen */
	dayOnly? : boolean;
	/** Entries dropped there, to link to the new event */
	links? : { app : string, id : string }[];
	/** Category of the planner row the event is asked for in */
	category? : string;
}

/**
 * Detail of `et2-reorder`: the user dragged an owner's column (single day, one column per owner)
 * or row (one row per owner) to another place.  The view does not change its owners itself.
 */
export interface CalendarReorderDetail
{
	/** What was moved: a day column or a row */
	kind : "columns" | "rows";
	/** All owners, in the new order */
	owner : string[];
	/** The owners of the column or row that was moved */
	item : string[];
	/** Position before and after the move */
	oldIndex : number;
	newIndex : number;
}

/**
 * A view's date as a Date: Date objects are copied, "Ymd" strings are midnight of that day,
 * ISO strings without zone are user time, numbers are Unix timestamps in seconds.  Anything
 * empty or unreadable gives null.
 */
export function toViewDate(value : any) : Date | null
{
	if(typeof value === "string" && /^\d{8}$/.test(value))
	{
		return fromYmd(value);
	}
	const date = parseEventDate(value);
	return date && !isNaN(date.getTime()) ? date : null;
}

/**
 * The owners as a list of string ids: "0" or 0 is the current user, a comma separated string is
 * split, a single id becomes a list of one.  Empty or missing gives an empty list.
 */
export function normalizeOwner(owner : any, currentUser : string | number) : string[]
{
	if(owner === null || owner === undefined || owner === "")
	{
		return [];
	}
	if(owner == "0")
	{
		return [String(currentUser)];
	}
	const list = Array.isArray(owner) ? owner : (typeof owner === "string" ? owner.split(",") : [owner]);
	return list.filter(id => id !== null && id !== undefined && id !== "").map(id => String(id));
}

/**
 * Midnight of today, from the browser's local date, as user time (UTC)
 */
export function todayDate(now : Date = new Date()) : Date
{
	return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

/**
 * The minutes since midnight of the browser's local wall clock
 */
export function nowMinutes(now : Date = new Date()) : number
{
	return now.getHours() * 60 + now.getMinutes();
}

/**
 * The month (1 - 12) a range is "in": the month of today when today is in the range, otherwise
 * the month with the most days in the range; on a tie the one with the higher number.  0 without
 * a range.
 */
export function referenceMonth(start : Date | null, end : Date | null, today : Date = todayDate()) : number
{
	if(!start || !end || isNaN(start.getTime()) || isNaN(end.getTime()))
	{
		return 0;
	}
	const today_ymd = ymd(today);
	if(ymd(start) <= today_ymd && today_ymd <= ymd(end))
	{
		return today.getUTCMonth() + 1;
	}
	const days : number[] = [];
	const day = startOfDay(start);
	for(let n = 0; day <= end && n < 400; n++)
	{
		days[day.getUTCMonth() + 1] = (days[day.getUTCMonth() + 1] || 0) + 1;
		day.setUTCDate(day.getUTCDate() + 1);
	}
	let month = 0, most = 0;
	days.forEach((count, m) =>
	{
		if(count >= most)
		{
			most = count;
			month = m;
		}
	});
	return month || start.getUTCMonth() + 1;
}

/** Owner names already looked up, shared by all views: id => name */
const ownerNameCache = new Map<string, string>();
/** Owners whose name was looked up without an answer: not asked for again while the page lasts */
const ownerNameFailed = new Set<string>();
/** Owners being looked up on the server, with the views waiting for each name */
const ownerNameRequests = new Map<string, Set<{ ownerNamesChanged() : void }>>();

/**
 * @summary Base class of the calendar views: date range, owners, granularity and the handlers
 * the templates set.
 *
 * A view shows the days from `startDate` to `endDate` for the owners in `owner`.  It does not
 * load events itself: they come from the data cache, which the application fills.
 *
 * The template attributes `onchange` and `onevent_change` arrive as the function properties
 * `onchange` and `oneventChange`.  The view calls them itself, from listeners on its own
 * `et2-change` and `et2-event-change` events, with the event and the view (for `et2-change`: the
 * view the change came from, for `et2-event-change`: the changed calendar-event) as arguments;
 * `oneventChange` also gets the answer to the series question as third argument.  The events are
 * the API, the attributes a convenience on top of them.
 *
 * `et2-event-change` and `et2-event-create` are cancelable.  When nothing cancels them, the view
 * does the default after dispatching: it saves the change on the server (with the event shown as
 * loading meanwhile), or opens the dialog for a new event.  A handler that does this itself calls
 * `preventDefault()`; `oneventChange` returning false does the same.
 *
 * Inside a template the view is a widget of it, also when another view renders it into its
 * shadow root: getParent(), getInstanceManager(), egw() and iterateOver() work.
 *
 * @event {CustomEvent<CalendarChangeDetail>} et2-change - The user asked for another range or
 *    owner by clicking a day, week or owner header.  Never dispatched for a change made by code.
 * @event {CustomEvent<CalendarEventChangeDetail>} et2-event-change - The user changed an event in
 *    the view: moved, resized, invited an owner, moved it to an owner, or linked entries to it.
 * @event {CustomEvent<CalendarEventCreateDetail>} et2-event-create - The user asked for a new event.
 * @event {CustomEvent<CalendarReorderDetail>} et2-reorder - The user dragged an owner's column or row
 *    to another place.
 *
 * @cssproperty [--calendar-loading-background=rgba(230, 230, 230, 0.6)] - Covers the view while it is loading.
 */
export class CalendarView extends CalendarWidgetTree(Et2Widget(LitElement))
{
	static get styles()
	{
		return [
			...styleList(super.styles),
			styles
		];
	}

	/**
	 * First day shown: a Date (user time), "Ymd", an ISO string (without zone: user time) or a Unix
	 * timestamp in seconds.  Read as a Date.
	 */
	@property({attribute: false, noAccessor: true})
	set startDate(value : Date | string | null)
	{
		const old = this._startDate;
		this._startDate = toViewDate(value);
		this.requestUpdate("startDate", old);
	}

	get startDate() : Date | null
	{
		return this._startDate;
	}

	/**
	 * Last day shown, any time of that day: a Date (user time), "Ymd", an ISO string (without zone:
	 * user time) or a Unix timestamp in seconds.  Read as a Date.
	 */
	@property({attribute: false, noAccessor: true})
	set endDate(value : Date | string | null)
	{
		const old = this._endDate;
		this._endDate = toViewDate(value);
		this.requestUpdate("endDate", old);
	}

	get endDate() : Date | null
	{
		return this._endDate;
	}

	/**
	 * Whose calendars are shown: account ids (eg. 5), resource ids (eg. "r12"), or a mix.  Set as a
	 * single id, a list or a comma separated string; 0 means the current user.  Read as a list of
	 * string ids.
	 */
	@property({noAccessor: true})
	set owner(value : string | number | (string | number)[])
	{
		const old = this._owner;
		const owner = normalizeOwner(value, this.currentUser());
		if(old.join(",") === owner.join(","))
		{
			return;
		}
		this._owner = owner;
		this.requestUpdate("owner", old);
	}

	get owner() : string[]
	{
		return this._owner;
	}

	/**
	 * Minutes per time row; 0 shows each day's events as a list, without time scale
	 */
	@property({type: Number})
	granularity = 30;

	/**
	 * Show Saturdays and Sundays; off unless set (the calendar sets it from the user's choice)
	 */
	@property({type: Boolean, attribute: "show_weekend"})
	showWeekend = false;

	/**
	 * Hour the working day starts, 0 - 23; default from the user's preference (9)
	 */
	@property({type: Number, attribute: "day_start"})
	dayStart : number | null = null;

	/**
	 * Hour the working day ends, 1 - 24; default from the user's preference (17).  An end that is
	 * not after the start counts as the end of the day (24).
	 */
	@property({type: Number, attribute: "day_end"})
	dayEnd : number | null = null;

	/**
	 * Nothing in the view can be changed or clicked
	 */
	@property({type: Boolean, reflect: true})
	readonly = false;

	/**
	 * The view's data is being loaded; it is covered by a spinner meanwhile
	 */
	@property({type: Boolean, reflect: true})
	loading = false;

	/**
	 * The owners that can be chosen, with the members of groups and resource lists in
	 * `resources`; decides which events belong to an owner that is a group or list.  Default: the
	 * template's `owner` select options.
	 */
	@property({type: Array, attribute: false})
	ownerOptions : OptionEntry[] | null = null;

	/**
	 * The status filter of the calendar ("all", "accepted", "owner", ...); with "owner" an event
	 * also belongs to its owner, not only to its participants
	 */
	@property({type: String, attribute: "status_filter"})
	statusFilter = "";

	/**
	 * Called for each event before it is shown; an event waits for the promise it returns (eg.
	 * while the members of its group participants are fetched).  Returning null hides the event.
	 * Default: none, every event is shown at once.
	 */
	@property({attribute: false})
	prepareEvent : ((event : any) => Promise<unknown> | null) | null = null;

	/**
	 * Called with the `et2-change` event and the view it came from, see the class description
	 */
	@property({type: Function})
	onchange : any = null;

	/**
	 * Called with the `et2-event-change` event, the changed calendar-event and the answer to the
	 * series question, see the class description
	 */
	@property({type: Function})
	oneventChange : ((event : CustomEvent<CalendarEventChangeDetail>, widget : HTMLElement, button? : string) => any) | null = null;

	protected _startDate : Date | null = null;
	protected _endDate : Date | null = null;
	protected _owner : string[] = [];

	constructor()
	{
		super();
		// On the element itself: they go with it, and are called with it as `this`
		this.addEventListener("et2-change", this._handleChange);
		this.addEventListener("et2-event-change", this._handleEventChange);
	}

	/**
	 * Hour the working day starts, from the property or the preference: 0 - 23, 9 when neither
	 * gives a number
	 */
	get workdayStart() : number
	{
		const start = this._hour(this.dayStart, "workdaystarts", 9);
		return Math.min(Math.max(start, 0), 23);
	}

	/**
	 * Hour the working day ends, from the property or the preference: 1 - 24, 17 when neither
	 * gives a number.  Always after workdayStart: an end that is not means the end of the day.
	 */
	get workdayEnd() : number
	{
		const end = Math.min(Math.max(this._hour(this.dayEnd, "workdayends", 17), 0), 24);
		return end > this.workdayStart ? end : 24;
	}

	/**
	 * An hour of the working day: the property, else the calendar preference, else the fallback.
	 * 0 (midnight) is an hour like any other.
	 */
	private _hour(property : number | null, preference : string, fallback : number) : number
	{
		const hour = property ?? parseInt("" + this.egw()?.preference?.(preference, "calendar"));
		return typeof hour === "number" && !isNaN(hour) ? hour : fallback;
	}

	/**
	 * The current user's account id
	 */
	currentUser() : string
	{
		return String(this.egw()?.user?.("account_id") ?? "");
	}

	/**
	 * The owner options to check events against: the property, else the template's
	 */
	protected effectiveOwnerOptions() : OptionEntry[] | null
	{
		if(this.ownerOptions)
		{
			return this.ownerOptions;
		}
		try
		{
			const options = this.getArrayMgr("sel_options")?.getRoot()?.getEntry("owner");
			return Array.isArray(options) ? options : null;
		}
		catch(e)
		{
			return null;
		}
	}

	/**
	 * Name of an owner (account, group or resource) for display
	 *
	 * Looked up in the user's accounts, the owner options, and finally on the server; the view is
	 * updated when the name arrives (every view that asked for it while it was looked up).  Until
	 * then the answer is "?" for an owner not found, and stays so when the lookup found no name
	 * (that owner is not looked up again).  Names are cached for all views.
	 */
	ownerName(owner : string | number) : string
	{
		let id = String(owner ?? "");
		if(id === "0")
		{
			id = this.currentUser();
		}
		if(ownerNameCache.has(id))
		{
			return ownerNameCache.get(id);
		}
		const option = (this.effectiveOwnerOptions() || []).find(o => String(o.value) == id);
		if(option?.label && option.label !== id)
		{
			ownerNameCache.set(id, option.label);
			return option.label;
		}
		if(!ownerNameFailed.has(id))
		{
			this._lookupOwnerName(id);
		}
		return "?";
	}

	private async _lookupOwnerName(id : string)
	{
		if(ownerNameRequests.has(id))
		{
			// Asked for already, maybe by another view: told when it arrives
			ownerNameRequests.get(id).add(<any>this);
			return;
		}
		const waiting = new Set<{ ownerNamesChanged() : void }>([<any>this]);
		ownerNameRequests.set(id, waiting);
		const egw = this.egw();
		try
		{
			let label : string | undefined;
			if(!isNaN(<any>id) && typeof egw?.accounts === "function")
			{
				const accounts = await egw.accounts("both");
				label = (accounts || []).find(a => String(a.value) === id)?.label;
			}
			if(!label && typeof egw?.request === "function")
			{
				const data = await egw.request("calendar.calendar_owner_etemplate_widget.ajax_owner", [id]);
				label = typeof data === "string" ? data : (data?.[id]?.label ?? data?.label);
			}
			if(label)
			{
				ownerNameCache.set(id, label);
			}
		}
		catch(e)
		{
			egw?.debug?.("warn", "calendar: no name for owner " + id, e);
		}
		finally
		{
			ownerNameRequests.delete(id);
			if(!ownerNameCache.has(id))
			{
				ownerNameFailed.add(id);
			}
		}
		if(ownerNameCache.has(id))
		{
			waiting.forEach(view => view.ownerNamesChanged());
		}
	}

	/**
	 * Names of owners arrived: show them
	 */
	protected ownerNamesChanged()
	{
		this.requestUpdate();
	}

	/**
	 * Dispatch `et2-change` for a range the user asked for
	 */
	protected dispatchChange(detail : CalendarChangeDetail) : boolean
	{
		return this.dispatchEvent(new CustomEvent<CalendarChangeDetail>("et2-change", {
			bubbles: true,
			composed: true,
			cancelable: true,
			detail
		}));
	}

	/**
	 * The view an event came from: the first view in its path, this view if there is none before it
	 */
	protected viewOf(event : Event) : CalendarView
	{
		for(const node of event.composedPath())
		{
			if(node instanceof CalendarView)
			{
				return node;
			}
			if(node === this)
			{
				break;
			}
		}
		return this;
	}

	private _handleChange(event : CustomEvent<CalendarChangeDetail>)
	{
		if(typeof this.onchange === "function")
		{
			this.onchange.call(this, event, this.viewOf(event));
		}
	}

	private _handleEventChange(event : CustomEvent<CalendarEventChangeDetail>)
	{
		if(typeof this.oneventChange !== "function")
		{
			return;
		}
		const widget = event.detail?.event ??
			<HTMLElement>event.composedPath().find(n => (<HTMLElement>n).localName === "calendar-event") ??
			this.viewOf(event);
		if(this.oneventChange.call(this, event, widget, event.detail?.button) === false)
		{
			// The handler saved the change itself
			event.preventDefault();
		}
	}

	willUpdate(changedProperties : PropertyValues)
	{
		super.willUpdate(changedProperties);
		if(changedProperties.has("granularity"))
		{
			this.granularity = Math.max(0, Number(this.granularity) || 0);
		}
	}

	/**
	 * The spinner covering the view while it is loading
	 */
	protected loadingTemplate()
	{
		return this.loading ? html`
			<div class="view__loading" part="loading">
				<sl-spinner></sl-spinner>
			</div>` : nothing;
	}
}
