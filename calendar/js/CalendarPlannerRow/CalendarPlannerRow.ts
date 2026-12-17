/*
 * EGroupware calendar: one row of the planner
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
import {classMap} from "lit/directives/class-map.js";
import {repeat} from "lit/directives/repeat.js";
import {styleMap} from "lit/directives/style-map.js";
import {Et2Widget, styleList} from "../../../api/js/etemplate/Et2Widget/Et2Widget";
import "../CalendarEvent/CalendarEvent";
import type {CalendarEvent, CalendarEventActionHost} from "../CalendarEvent/CalendarEvent";
import type {CalendarDayMarker} from "../CalendarDayColumn/CalendarDayColumn";
import type {EventRecord} from "../eventInfo";
import {DAY_MS, endOfDay, isWeekend, startOfDay, toEventDate, ymd} from "../layout/dates";
import {plannerLanes} from "../layout/plannerLanes";
import type {PlannerGrouping} from "../layout/plannerGroups";
import {PlannerAxis, plannerMinuteAt, plannerPosition} from "../layout/plannerHeaders";
import {dayHolidays, HolidaysByDay} from "../layout/holidays";
import {normalizeOwner, toViewDate} from "../CalendarView/CalendarView";
import {CalendarWidgetTree} from "../CalendarView/CalendarWidgetTree";
import styles from "./CalendarPlannerRow.styles";

/** One event of the row, placed */
interface PlacedEvent
{
	record : EventRecord;
	lane : number;
	/** Percent of the row */
	left : number;
	width : number;
	/** Minutes from the row's start */
	start : number;
	end : number;
}

/**
 * @summary One row of the planner: its title, and its events along the time of the row, stacked
 * in as many lanes as they need.
 *
 * The row shows the records in `events` (the planner gives them; the row registers for nothing
 * but its events' own records, which they do themselves) between `startDate` 00:00 and `endDate`
 * 23:59:59.  Events are placed along the row by time (custom properties `--left` / `--width` in
 * percent, `--lane` / `--lanes`, and `--start` / `--end` in minutes from the row's start); events
 * that overlap go into separate lanes, whole-day events take the top lanes.  The row is one line
 * high per lane, at least one.  With the weekend hidden, Saturdays and Sundays take no
 * space and events lying on a weekend only (within the row) are not shown.  A row of the yearly planner (`groupBy`
 * "month") is 31 days long whatever its month: days the month does not have are greyed, weekends,
 * holidays, birthdays and today are marked.
 *
 * When `events` changes, events that stay keep their element.
 *
 * Time and place: minuteAt() gives the time at a point of the row, in minutes from its start;
 * `date` and `owner` say what a new event asked for in the row, or an event dropped on it, gets.
 * The view uses them; the row itself handles no pointer input but the click on its title.
 *
 * @event {CustomEvent<PlannerRowChange>} et2-planner-row-title - The title was clicked (only
 *    when `titleChange` is set); the planner turns it into its `et2-change`.
 *
 * @csspart label - The row's title.
 * @csspart events - The events' area.
 * @csspart event - Each calendar-event.
 * @csspart marker - The highlighted time span, see `marker`.
 * @csspart day - Each day of a yearly planner row, and the part after the month's last day.
 *
 * @cssproperty [--planner-line-height=1.6em] - Height of one line of events.
 * @cssproperty [--planner-label-background=var(--sl-color-neutral-0)] - Background of the title, which stays in view when the planner scrolls sideways.
 * @cssproperty [--planner-current-background=5 % of --sl-color-neutral-1000] - Background of the current user's row.
 * @cssproperty [--planner-hover-background=20 % of --sl-color-primary-400] - Background of the row under the pointer.
 * @cssproperty [--planner-weekend-background=var(--sl-color-neutral-200)] - Weekend days of a yearly planner row.
 * @cssproperty [--planner-holiday-background=50 % of --sl-color-primary-300] - Holidays of a yearly planner row.
 * @cssproperty [--planner-marker-background=25 % of --sl-color-primary-700] - The marker of a new event, a drop target or a new end.
 * @cssproperty [--planner-hover-marker-background=10 % of --sl-color-primary-700] - The marker of the time under the pointer.
 */
@customElement("calendar-planner_row")
export class CalendarPlannerRow extends CalendarWidgetTree(Et2Widget(LitElement))
{
	static get styles()
	{
		return [
			...styleList(super.styles),
			styles
		];
	}

	/**
	 * First day of the row: a Date (user time), "Ymd" or an ISO string; the row starts at its 00:00.
	 * Read as a Date.
	 */
	@property({attribute: false, noAccessor: true})
	set startDate(value : Date | string | null)
	{
		const old = this._start;
		const date = toViewDate(value);
		this._start = date ? startOfDay(date) : null;
		if(old?.getTime() !== this._start?.getTime())
		{
			this.requestUpdate("startDate", old);
		}
	}

	get startDate() : Date | null
	{
		return this._start;
	}

	/**
	 * Last day of the row: the row ends at its 23:59:59.  Read as a Date (that moment).
	 */
	@property({attribute: false, noAccessor: true})
	set endDate(value : Date | string | null)
	{
		const old = this._end;
		const date = toViewDate(value);
		this._end = date ? endOfDay(date) : null;
		if(old?.getTime() !== this._end?.getTime())
		{
			this.requestUpdate("endDate", old);
		}
	}

	get endDate() : Date | null
	{
		return this._end;
	}

	/**
	 * Owners an event asked for in the row, or dropped on it, gets: a list, a single id or a
	 * comma separated string.  Read as a list of string ids.
	 */
	@property({attribute: false, noAccessor: true})
	set owner(value : string | number | (string | number)[])
	{
		const old = this._owner;
		const owner = normalizeOwner(value, String(this.egw()?.user?.("account_id") ?? ""));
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

	/** Category an event asked for in the row gets; "" for none */
	@property({type: String})
	category = "";

	/** The row's title */
	@property({type: String})
	label = "";

	/** What clicking the title asks for (see `et2-planner-row-title`); null: the title is not clickable */
	@property({attribute: false})
	titleChange : { [name : string] : any } | null = null;

	/**
	 * Data attributes for outside code that finds the row in the DOM (eg. participants and owner,
	 * cat_id, date and sortby), set as `data-*` on the row
	 */
	@property({attribute: false})
	rowData : { [name : string] : string } | null = null;

	/** The events of the row, records from the data cache; never changed */
	@property({attribute: false})
	events : EventRecord[] = [];

	/** How the planner is grouped: "month" rows are 31 days long */
	@property({type: String, attribute: "group-by"})
	groupBy : PlannerGrouping = "user";

	/** Show Saturdays and Sundays (not for rows grouped by month, which always do) */
	@property({type: Boolean, attribute: "show_weekend"})
	showWeekend = false;

	/** Minutes a time taken from a position snaps to */
	@property({type: Number})
	granularity = 30;

	/** Nothing can be clicked or changed */
	@property({type: Boolean, reflect: true})
	readonly = false;

	/** Events may be resized at their right edge (the view handles the resizing) */
	@property({type: Boolean, attribute: "resizable-events"})
	resizableEvents = false;

	/** Where the events' action objects go, see CalendarEventActionHost; none: no actions */
	@property({attribute: false})
	actionHost : CalendarEventActionHost | null = null;

	/**
	 * The time span to highlight, eg. while a new event is dragged out: `start` and `end` in
	 * minutes from the row's start, an optional `label`; null for none
	 */
	@property({attribute: false})
	marker : CalendarDayMarker | null = null;

	/** Holidays and birthdays by day (Ymd), marked in a row grouped by month */
	@property({attribute: false})
	holidays : HolidaysByDay | null = null;

	/** Today, midnight: marked in a row grouped by month */
	@property({attribute: false})
	today : Date | null = null;

	/** State: the current user's row */
	@property({type: Boolean, reflect: true})
	current = false;

	/** State: a category with sub-categories, its title marked with an arrow; attribute `has-children` */
	@property({type: Boolean, reflect: true, attribute: "has-children"})
	hasChildren = false;

	private _start : Date | null = null;
	private _end : Date | null = null;
	private _owner : string[] = [];
	private _placed : PlacedEvent[] = [];
	private _lanes = 1;

	/** First moment of the row, for the views' controllers (like a day column's date) */
	get date() : Date | null
	{
		return this._start ? new Date(this._start.getTime()) : null;
	}

	/** Length of the row in minutes: a time from a position is never later */
	get maxMinute() : number
	{
		return this._start && this._end ? Math.round((this._end.getTime() - this._start.getTime()) / 60000) : 0;
	}

	/** Number of lanes of events, at least 1 */
	get lanes() : number
	{
		return this._lanes;
	}

	/** The events' element of a record id, if shown */
	eventElement(rowId : string) : CalendarEvent | null
	{
		return <CalendarEvent>Array.from(this.shadowRoot?.querySelectorAll("calendar-event") ?? [])
			.find(e => String((<CalendarEvent>e).value?.row_id) === String(rowId)) ?? null;
	}

	private _axis() : PlannerAxis | null
	{
		return this._start && this._end ? {
			start: this._start,
			end: this._end,
			grouping: this.groupBy,
			showWeekend: this.showWeekend
		} : null;
	}

	/**
	 * Position of a time in the row, in percent
	 */
	positionOf(time : Date) : number
	{
		const axis = this._axis();
		return axis ? plannerPosition(time, axis) : 0;
	}

	/**
	 * The time at a point (client coordinates), in minutes from the row's start, not rounded;
	 * points left or right of the events' area give its start or end.  Null before layout, and
	 * over the days a month of a yearly planner does not have.
	 *
	 * @param clientY not used: the time runs along the row
	 * @param clientX
	 */
	minuteAt(clientY : number, clientX? : number) : number | null
	{
		const axis = this._axis();
		const area = this.shadowRoot?.querySelector<HTMLElement>(".row__events")?.getBoundingClientRect();
		if(!axis || !area?.width || clientX === undefined)
		{
			return null;
		}
		const fraction = (clientX - area.left) / area.width;
		if(this._afterRowEnd(fraction))
		{
			return null;
		}
		return plannerMinuteAt(fraction, axis);
	}

	/**
	 * A point of the events' area (0 - 1 of its width) lies after the row's last day: the days a
	 * month of a yearly planner does not have.  There is no time there.
	 */
	private _afterRowEnd(fraction : number) : boolean
	{
		if(this.groupBy !== "month" || !this._start || !this._end || fraction > 1)
		{
			return false;
		}
		// A month's row is 31 days wide
		const days = Math.round((this._end.getTime() + 1000 - this._start.getTime()) / DAY_MS);
		return days < 31 && fraction * 31 >= days;
	}

	/**
	 * A time from minuteAt() rounded down to the start of its slot (`granularity`), never so late
	 * that the slot would end after the row
	 */
	snapMinute(minute : number) : number
	{
		const granularity = this.granularity > 0 ? this.granularity : 30;
		const snapped = Math.floor(minute / granularity) * granularity;
		return Math.min(Math.max(snapped, 0), Math.max(this.maxMinute - granularity, 0));
	}

	/**
	 * The point of the row's events' area at a time: client x of the time, y of the middle
	 */
	pointAt(time : Date) : { x : number, y : number } | null
	{
		const area = this.shadowRoot?.querySelector<HTMLElement>(".row__events")?.getBoundingClientRect();
		if(!area?.width)
		{
			return null;
		}
		return {x: area.left + this.positionOf(time) / 100 * area.width, y: area.top + area.height / 2};
	}

	/**
	 * Show an event of the row with another end, while it is being resized; null shows its own
	 *
	 * @param event the event's element
	 * @param end minutes from the row's start
	 */
	showResizeEnd(event : HTMLElement, end : number | null)
	{
		if(end === null || !this._start)
		{
			event.style.removeProperty("--resize-width");
			return;
		}
		const start = parseFloat(event.style.getPropertyValue("--left")) || 0;
		const right = this.positionOf(new Date(this._start.getTime() + end * 60000));
		event.style.setProperty("--resize-width", String(Math.max(right - start, 0)));
	}

	willUpdate(changedProperties : PropertyValues)
	{
		super.willUpdate(changedProperties);
		if(["events", "startDate", "endDate", "groupBy", "showWeekend"].some(p => changedProperties.has(p)))
		{
			this._layout();
		}
		if(changedProperties.has("rowData"))
		{
			const old = <{ [name : string] : string }>changedProperties.get("rowData") ?? {};
			Object.keys(old).forEach(name => delete this.dataset[this._dataName(name)]);
			Object.entries(this.rowData ?? {}).forEach(([name, value]) => this.dataset[this._dataName(name)] = String(value));
		}
	}

	/** Name in `dataset` of a data attribute name (has_children => hasChildren) */
	private _dataName(name : string) : string
	{
		return name.replace(/[_-]([a-z])/g, (match, letter) => letter.toUpperCase());
	}

	/**
	 * Place the events: lanes from plannerLanes(), positions along the row
	 */
	private _layout()
	{
		const axis = this._axis();
		if(!axis)
		{
			this._placed = [];
			this._lanes = 1;
			return;
		}
		// An event with a length but no part on the row's shown time (eg. on its hidden weekend
		// and after its end) is not shown, it would be a sliver at the row's edge
		const records = (this.events || []).filter(record =>
		{
			if(!record || !record.start || !record.end)
			{
				return false;
			}
			const start = toEventDate(record.start);
			const end = toEventDate(record.end);
			return end.getTime() <= start.getTime() || this.positionOf(end) > this.positionOf(start);
		});
		const result = plannerLanes(<any[]>records, {hideWeekends: this.groupBy !== "month" && !this.showWeekend});
		const placed : PlacedEvent[] = [];
		result.lanes.forEach((lane, index) =>
		{
			for(const record of lane)
			{
				const start = toEventDate(record.start);
				const end = toEventDate(record.end);
				const left = this.positionOf(start);
				const right = this.positionOf(end);
				placed.push({
					record,
					lane: index,
					left,
					width: Math.max(right - left, 0),
					start: (start.getTime() - axis.start.getTime()) / 60000,
					end: (end.getTime() - axis.start.getTime()) / 60000
				});
			}
		});
		this._placed = placed;
		this._lanes = Math.max(result.lanes.length, 1);
	}

	/**
	 * An event may be resized in the row: a timed event ending inside the row
	 */
	private _resizable(item : PlacedEvent) : boolean
	{
		return this.resizableEvents && !this.readonly && !item.record.whole_day && item.end > item.start &&
			item.end <= this.maxMinute && item.start >= 0;
	}

	private _handleTitleClick(event : MouseEvent)
	{
		if(!this.titleChange || this.readonly)
		{
			return;
		}
		event.stopPropagation();
		this.dispatchEvent(new CustomEvent("et2-planner-row-title", {
			bubbles: true,
			composed: true,
			detail: {...this.titleChange}
		}));
	}

	/**
	 * The days of a row grouped by month: weekends, holidays, birthdays and today marked, the days
	 * after the month's last day greyed
	 */
	private _daysTemplate()
	{
		if(this.groupBy !== "month" || !this._start || !this._end)
		{
			return nothing;
		}
		const days = Math.round((this._end.getTime() + 1000 - this._start.getTime()) / DAY_MS);
		const today = this.today ? ymd(this.today) : "";
		const cells = [];
		for(let i = 0; i < days; i++)
		{
			const date = new Date(this._start.getTime() + i * DAY_MS);
			const day = ymd(date);
			const list = dayHolidays(this.holidays?.[day]);
			const classes = {
				row__day: true,
				"row__day--weekend": isWeekend(date),
				"row__day--holiday": list.holidays.length > 0,
				"row__day--birthday": list.birthdays.length > 0,
				"row__day--today": day === today
			};
			if(Object.values(classes).filter(Boolean).length > 1)
			{
				cells.push(html`
					<div part="day" class=${classMap(classes)} style=${styleMap({"grid-column": String(i + 1)})}
						 title=${list.names.join(", ") || nothing}
					></div>`);
			}
		}
		return html`
			<div class="row__days" aria-hidden="true">
				${cells}
				${days < 31 ? html`
					<div part="day" class="row__day row__day--missing" style=${styleMap({"grid-column": `${days + 1} / -1`})}></div>` : nothing}
			</div>`;
	}

	private _markerTemplate()
	{
		const marker = this.marker;
		if(!marker || !this._start)
		{
			return nothing;
		}
		const left = this.positionOf(new Date(this._start.getTime() + marker.start * 60000));
		const right = this.positionOf(new Date(this._start.getTime() + Math.max(marker.end, marker.start) * 60000));
		return html`
			<div part="marker" aria-hidden="true"
				 class=${classMap({
					 row__marker: true,
					 ["row__marker--" + marker.kind]: true,
					 // Near the row's end the label has no room after the marker
					 "row__marker--label-before": right > 85
				 })}
				 style=${styleMap({"--marker-left": String(left), "--marker-width": String(Math.max(right - left, 0))})}
			><span class="row__marker-label">${marker.label ?? ""}</span></div>`;
	}

	private _eventTemplate(item : PlacedEvent)
	{
		const readonly = this.readonly || !!item.record.readonly_holiday;
		return html`
			<calendar-event
					part="event"
					.value=${item.record}
					.actionHost=${this.actionHost}
					.resizable=${!readonly && this._resizable(item)}
					layout="planner"
					?readonly=${readonly}
					style=${styleMap({
						"--left": String(item.left),
						"--width": String(item.width),
						"--lane": String(item.lane),
						"--lanes": String(this._lanes),
						"--start": String(item.start),
						"--end": String(item.end)
					})}
			></calendar-event>`;
	}

	render()
	{
		const clickable = !!this.titleChange && !this.readonly;
		return html`
			<div part="label"
				 class=${classMap({row__label: true, et2_clickable: clickable, et2_link: clickable})}
				 role="rowheader"
				 title=${this.label}
				 @click=${this._handleTitleClick}
			>${this.label}</div>
			<div part="events" class="row__events" role="gridcell" style=${styleMap({"--lanes": String(this._lanes)})}>
				${this._daysTemplate()}
				${repeat(this._placed, item => item.record.row_id ?? item.record.id, item => this._eventTemplate(item))}
				${this._markerTemplate()}
			</div>`;
	}
}

declare global
{
	interface HTMLElementTagNameMap
	{
		"calendar-planner_row" : CalendarPlannerRow;
	}
}
