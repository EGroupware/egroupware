/*
 * EGroupware calendar: the rows of time grids of a view
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import {html, PropertyValues} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {repeat} from "lit/directives/repeat.js";
import {styleMap} from "lit/directives/style-map.js";
import {HasSlotController} from "../../../api/js/etemplate/Et2Widget/slot";
import "../CalendarTimegrid/CalendarTimegrid";
import {rowRange} from "../CalendarTimegrid/CalendarTimegrid";
import type {CalendarTimegrid, CalendarTimegridValue} from "../CalendarTimegrid/CalendarTimegrid";
import {SortableController} from "../controllers/SortableController";
import {VisibleSizeController} from "../controllers/VisibleSizeController";
import {dispatchReorder} from "../interactions/calendarDefaultActions";
import {ymd} from "../layout/dates";
import type {WholeDayOnTop} from "../layout/dayLanes";
import {TIMEGRID_SQUEEZED_LINE, timegridMode} from "../layout/timeScale";
import {CalendarView, normalizeOwner, referenceMonth, todayDate, toViewDate} from "../CalendarView/CalendarView";
import styles from "./CalendarStack.styles";
import {styleList} from "../../../api/js/etemplate/Et2Widget/Et2Widget";

/** One row: a time grid's id, range and owner */
export interface CalendarStackRow extends CalendarTimegridValue
{
	id : string;
}

/**
 * @summary The rows of a calendar view, one time grid each (weeks of a month, or owners of a
 * week), sized together.
 *
 * `value` is the list of rows, each with the id, range and owner of one `calendar-timegrid`; the
 * rows are kept by id, so a row that stays (also when it moves) keeps its time grid, its day
 * columns and its scroll position.  Granularity, weekend, working hours, read-only, `wholeDay` and
 * the event filters are set on the stack and passed to every row, as are the server's `actions`,
 * which the rows use for their events' context menus.
 *
 * Sizing: the stack fills the height it is given and decides for all rows together.
 * - Fit: every row gets an equal share, and scrolls inside to show the whole day.
 * - Fixed (attribute `fixed`): when a row does not get the height of its header plus four fifths
 *   of a text line per working time row, all rows are cut to the working hours, each at least as
 *   high as its share and as its header plus a full line per working time row; the stack scrolls
 *   instead.  The rows' headers stay in view while it scrolls.  A fixed row is so always clearly
 *   higher than its share: rows that almost fit are squeezed a little, not scrolled a little.
 * - List (granularity 0): equal shares, never fixed.
 * The choice is made again when the stack or a row's header changes size, and when rows,
 * granularity or working hours change; never while the stack is not visible (eg. a hidden tab),
 * and once it is visible again.  Switching to fixed changes nothing the choice is based on, so it
 * does not flip back and forth.
 *
 * Printing: while the page is printed the rows are always fixed (not in list mode), so every row
 * prints its day titles and its working hours whatever was scrolled to on screen, with the events
 * outside of them as the indicators above and below.  beforePrint() / afterPrint() do that for
 * eTemplate's print, the window's `beforeprint` / `afterprint` for the browser's own.
 *
 * With several rows of weeks, the stack scrolls for each new range once: a range moved by a few
 * weeks to the weeks that came in (its start or its end), any other range to its start, and then
 * today's row into view when it is in the range.
 *
 * `et2-change` and `et2-event-change` from the rows reach the stack, which calls its `onchange` /
 * `oneventChange` with the row they came from as the widget.
 *
 * With one row per owner (every row has a single, different owner), dragging a row by its header
 * (the owner's name or the week number) to another place asks for that order of the owners
 * (`et2-reorder`, `kind` "rows"); the stack does not change its rows itself.
 *
 * @slot header - Above the rows.
 * @slot footer - Below the rows.
 *
 * @event {CustomEvent<CalendarChangeDetail>} et2-change - From a row: its week number, owner name or a
 *    day's title was clicked.
 * @event {CustomEvent<CalendarEventChangeDetail>} et2-event-change - From a row.
 * @event {CustomEvent<CalendarEventCreateDetail>} et2-event-create - From a row.
 * @event {CustomEvent<CalendarReorderDetail>} et2-reorder - The owners' rows were reordered (`kind`
 *    "rows").
 *
 * @csspart base - The stack.
 * @csspart rows - The element holding the rows; it scrolls when the rows are fixed.
 * @csspart row - Each time grid (its parts are forwarded with the prefix `row-`, eg. `row-corner`).
 */
@customElement("calendar-stack")
export class CalendarStack extends CalendarView
{
	static get styles()
	{
		return [
			...styleList(super.styles),
			styles
		];
	}

	/**
	 * The rows, each `{id, start_date, end_date, owner}`, or without range `{id, owner, <Ymd>:
	 * [events]...}` (the days and their events, see calendar-timegrid); see set_value()
	 */
	@property({attribute: false})
	value : CalendarStackRow[] = [];

	/**
	 * State: the rows are cut to the working hours and the stack scrolls, attribute `fixed`
	 */
	@property({type: Boolean, reflect: true})
	fixed = false;

	/**
	 * Show the day titles in the first row only (every row shows the same days, eg. a week with
	 * one row per owner), attribute `hide-day-titles`
	 */
	@property({type: Boolean, reflect: true, attribute: "hide-day-titles"})
	hideDayTitles = false;

	/**
	 * Which whole-day events go to the all-day area of each day, passed to every row:
	 * `non-blocking` ones only, `all`, `all-but-own` (all except those the user takes part in) or `none`
	 */
	@property({type: String, attribute: "whole-day"})
	wholeDay : WholeDayOnTop = "non-blocking";

	/** The page is being printed: the rows are fixed */
	private _printing = false;
	/** Range (and today) the rows were last scrolled for, see _scrollToRange() */
	private _scrolledTo = "";
	/** Starts of the weeks shown when the rows were last scrolled */
	private _shownStarts : number[] = [];
	/** Scroll positions of the rows by id, kept over a render that may move them */
	private _scrollPositions = new Map<string, number>();
	private _slots = new HasSlotController(<any>this, "header", "footer");
	private _size = new VisibleSizeController(this, {
		target: () => this.rowsElement,
		callback: () => this._chooseMode()
	});
	private _sortRows = new SortableController(this, {
		element: () => this.rowsElement,
		draggable: "calendar-timegrid",
		handle: ".timegrid__owner, .timegrid__corner",
		direction: "vertical",
		enabled: () => !this.readonly && this._ownerRows() !== null,
		sorted: (items, oldIndex, newIndex) => this._rowsSorted(oldIndex, newIndex)
	});

	/**
	 * Set the rows, as the template loader does with the content: a list, or an object of rows
	 * (eg. indexed from 0 or 1).  Entries that are not rows are left out.
	 */
	set_value(value : CalendarStackRow[] | { [index : string] : CalendarStackRow })
	{
		const rows = Array.isArray(value) ? value : (value && typeof value === "object" ? Object.values(value) : []);
		this.value = rows.filter(row => row && typeof row === "object" && row.id);
	}

	/**
	 * The time grids, in display order
	 */
	get timegrids() : CalendarTimegrid[]
	{
		return Array.from(this.shadowRoot?.querySelectorAll<CalendarTimegrid>("calendar-timegrid") ?? []);
	}

	/**
	 * The element holding the rows
	 */
	get rowsElement() : HTMLElement | null
	{
		return this.shadowRoot?.querySelector(".stack__rows") ?? null;
	}

	/**
	 * The owner of each row, when every row has a single owner and no two the same; else null
	 */
	private _ownerRows() : string[] | null
	{
		const rows = this.value || [];
		if(rows.length < 2)
		{
			return null;
		}
		const owners = rows.map(row => normalizeOwner(row.owner ?? this.owner, this.currentUser()));
		if(owners.some(owner => owner.length !== 1))
		{
			return null;
		}
		const ids = owners.map(owner => owner[0]);
		return new Set(ids).size === ids.length ? ids : null;
	}

	/**
	 * A row was dropped at another place: tell the new order of the owners
	 */
	private _rowsSorted(oldIndex : number, newIndex : number)
	{
		const owners = this._ownerRows();
		if(!owners)
		{
			return;
		}
		const [moved] = owners.splice(oldIndex, 1);
		owners.splice(newIndex, 0, moved);
		dispatchReorder(this, {kind: "rows", owner: owners, item: [moved], oldIndex, newIndex});
	}

	/**
	 * The actions changed: the rows link them anew
	 */
	protected _link_actions(actions)
	{
		this.timegrids.forEach(timegrid => (<any>timegrid)._link_actions(actions));
	}

	willUpdate(changedProperties : PropertyValues)
	{
		super.willUpdate(changedProperties);
		if(changedProperties.has("value") && this.hasUpdated)
		{
			// A row Lit moves loses its scroll position
			this._scrollPositions.clear();
			for(const timegrid of this.timegrids)
			{
				const scroll = timegrid.scrollElement;
				if(scroll)
				{
					this._scrollPositions.set(timegrid.id, scroll.scrollTop);
				}
			}
		}
		if(changedProperties.has("granularity") && !(this.granularity > 0))
		{
			this.fixed = false;
		}
	}

	async updated(changedProperties : PropertyValues)
	{
		super.updated(changedProperties);
		const timegrids = this.timegrids;
		if(this._scrollPositions.size)
		{
			for(const timegrid of timegrids)
			{
				const top = this._scrollPositions.get(timegrid.id);
				const scroll = timegrid.scrollElement;
				if(top !== undefined && scroll && scroll.scrollTop !== top)
				{
					scroll.scrollTop = top;
				}
			}
			this._scrollPositions.clear();
		}

		// Header heights are part of the choice
		const headers = new Set(timegrids.flatMap(timegrid => timegrid.headerElements));
		this._size.observed.forEach(element => headers.has(<HTMLElement>element) || this._size.unobserve(element));
		headers.forEach(header => this._size.observe(header));

		if(["value", "granularity", "dayStart", "dayEnd", "showWeekend"].some(p => changedProperties.has(p)))
		{
			await Promise.all(timegrids.map(timegrid => timegrid.updateComplete));
			// Headers may have appeared only now
			timegrids.flatMap(timegrid => timegrid.headerElements).forEach(header => this._size.observe(header));
			this._chooseMode();
			this._scrollToRange();
		}
	}

	connectedCallback()
	{
		super.connectedCallback();
		window.addEventListener("beforeprint", this._handleBeforePrint);
		window.addEventListener("afterprint", this._handleAfterPrint);
	}

	disconnectedCallback()
	{
		super.disconnectedCallback();
		window.removeEventListener("beforeprint", this._handleBeforePrint);
		window.removeEventListener("afterprint", this._handleAfterPrint);
	}

	private _handleBeforePrint = () =>
	{
		this._setPrinting(true);
		this._renderNow();
	};

	private _handleAfterPrint = () =>
	{
		this._setPrinting(false);
	};

	/**
	 * Render the stack, its rows and their days at once.  The browser takes the page for print
	 * as soon as the `beforeprint` listeners return, and when a script called window.print() it
	 * does so before any update that is only scheduled gets to run.
	 */
	private _renderNow()
	{
		this.performUpdate();
		for(const timegrid of this.timegrids)
		{
			(<any>timegrid).performUpdate();
			timegrid.dayColumns.forEach(column => (<any>column).performUpdate());
		}
	}

	/**
	 * The page is about to be printed: fix the rows
	 *
	 * @return resolves when the rows are rendered for print
	 */
	beforePrint() : Promise<unknown>
	{
		this._setPrinting(true);
		return this.updateComplete.then(() => Promise.all(this.timegrids.map(timegrid => timegrid.updateComplete)));
	}

	/**
	 * Printing is over: the rows are sized for the screen again
	 */
	afterPrint()
	{
		this._setPrinting(false);
	}

	private _setPrinting(printing : boolean)
	{
		if(this._printing === printing)
		{
			return;
		}
		this._printing = printing;
		this._chooseMode();
	}

	/**
	 * Fit or fixed, from the rows' header heights and the height available; always fixed while
	 * the page is printed
	 */
	private _chooseMode()
	{
		const rows = this.rowsElement;
		if(!this._size.visible || !rows)
		{
			return;
		}
		const timegrids = this.timegrids;
		if(!timegrids.length || !(this.granularity > 0))
		{
			this.fixed = false;
			return;
		}
		if(this._printing)
		{
			this.fixed = true;
			return;
		}
		const {mode} = timegridMode(
			{dayStart: this.workdayStart, dayEnd: this.workdayEnd, granularity: this.granularity},
			timegrids.map(timegrid => timegrid.headerHeight),
			rows.clientHeight,
			timegrids[0].lineHeight * TIMEGRID_SQUEEZED_LINE
		);
		this.fixed = mode === "fixed";
	}

	/**
	 * Rows of weeks, when their range changed: show what is new.  A range moved by a few weeks
	 * (most of its weeks were shown before) is scrolled to the weeks that came in, at its start or
	 * its end.  Any other range is shown from its start, with today brought into view when it is
	 * in it.  Once per range.
	 */
	private async _scrollToRange()
	{
		const starts = [...new Set(this.value.map(row => toViewDate(rowRange(row)?.start)?.getTime()).filter(t => typeof t === "number"))]
			.sort((a, b) => a - b);
		const range = this._range();
		if(starts.length < 2 || !range)
		{
			this._scrolledTo = "";
			this._shownStarts = [];
			return;
		}
		const today = ymd(todayDate());
		const key = ymd(range.start) + "|" + ymd(range.end) + "|" + today;
		if(this._scrolledTo === key)
		{
			return;
		}
		const before = new Set(this._shownStarts);
		await this._size.whenVisible();
		const rows = this.rowsElement;
		if(!rows || !this.isConnected)
		{
			return;
		}
		this._scrolledTo = key;
		this._shownStarts = starts;

		const kept = starts.filter(start => before.has(start)).length;
		if(kept && kept * 2 > starts.length && kept < starts.length)
		{
			// Moved by a few weeks: the new ones are at one end
			rows.scrollTop = before.has(starts[0]) ? rows.scrollHeight : 0;
			return;
		}
		rows.scrollTop = 0;
		if(today >= ymd(range.start) && today <= ymd(range.end))
		{
			this.timegrids.flatMap(timegrid => timegrid.dayColumns).find(column => column.dataset.date === today)
				?.scrollIntoView({block: "nearest"});
		}
	}

	/**
	 * First and last day of all rows
	 */
	private _range() : { start : Date, end : Date } | null
	{
		let start : Date | null = null, end : Date | null = null;
		for(const row of this.value)
		{
			const range = rowRange(row);
			const row_start = toViewDate(range?.start);
			const row_end = toViewDate(range?.end) ?? row_start;
			if(row_start && (!start || row_start < start))
			{
				start = row_start;
			}
			if(row_end && (!end || row_end > end))
			{
				end = row_end;
			}
		}
		return start && end ? {start, end} : null;
	}

	render()
	{
		const rows = this.value || [];
		const range = this._range();
		const month = range ? referenceMonth(range.start, range.end) : null;
		const ownerOptions = this.effectiveOwnerOptions();
		return html`
			<div part="base" class="stack">
				<slot name="header" ?hidden=${!this._slots.test("header")}></slot>
				<div part="rows" class="stack__rows" role="presentation"
					 style=${styleMap({"--calendar-rows": String(Math.max(rows.length, 1))})}
				>
					${repeat(rows, row => row.id, (row, index) => html`
						<calendar-timegrid
								part="row"
								exportparts="base:row-base,owner:row-owner,corner:row-corner,scroll:row-scroll,time-labels:row-time-labels,time-label:row-time-label,now:row-now,day:row-day,day-header:row-day-header,day-title:row-day-title,day-all-day:row-day-all-day,day-events:row-day-events,day-hidden-before:row-day-hidden-before,day-hidden-after:row-day-hidden-after,day-marker:row-day-marker"
								.id=${row.id}
								.owner=${row.owner ?? this.owner}
								.startDate=${row.start_date ?? null}
								.endDate=${row.end_date ?? null}
								.value=${row}
								.granularity=${this.granularity}
								.showWeekend=${this.showWeekend}
								.dayStart=${this.dayStart}
								.dayEnd=${this.dayEnd}
								.readonly=${this.readonly}
								.ownerOptions=${ownerOptions}
								.statusFilter=${this.statusFilter}
								.prepareEvent=${this.prepareEvent}
								.wholeDay=${this.wholeDay}
								.fixed=${this.fixed}
								.rowCount=${rows.length}
								.referenceMonth=${month}
								.hideDayTitles=${this.hideDayTitles && index > 0}
						></calendar-timegrid>`)}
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
		"calendar-stack" : CalendarStack;
	}
}
