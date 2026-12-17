/*
 * EGroupware calendar event web component
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import {html, LitElement, nothing, PropertyValues, render} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {classMap} from "lit/directives/class-map.js";
import {styleMap} from "lit/directives/style-map.js";
import {Et2Widget, styleList} from "../../../api/js/etemplate/Et2Widget/Et2Widget";
import {HasSlotController} from "../../../api/js/etemplate/Et2Widget/slot";
import {EgwActionObject} from "../../../api/js/egw_action/EgwActionObject";
import {egwIsMobile} from "../../../api/js/egw_action/egw_action_common";
import {formatTime} from "../../../api/js/etemplate/Et2Date/Et2Date";
import "../../../api/js/etemplate/Et2Image/Et2Image";
import "@shoelace-style/shoelace/dist/components/spinner/spinner.js";
import {
	checkEventValues, DayPlacement, dataAttributes, eventBody, eventClasses, eventIcons, eventId, eventPlacement,
	EVENT_UID_PREFIX, EventRecord, OptionEntry, ShownEventRecord, TooltipInfo, tooltipInfo, timespanText
} from "../eventInfo";
import {PromptCallback, recurPrompt, seriesSplitPrompt} from "../eventPrompts";
import styles from "./CalendarEvent.styles";
import {CategoryStylesheetController} from "./CategoryStylesheetController";
import {categoryOptionsNow, loadCategoryOptions} from "./categoryOptions";
import {EventDataController} from "./EventDataController";
import {EventTooltipController} from "./EventTooltipController";
import {iconTemplate, tooltipTemplate, tooltipText} from "./eventTooltip";
import {SmallEventController} from "./SmallEventController";

/**
 * Where an event is shown, which decides how it is placed and what it shows
 *
 * - `day`: in a day column, positioned by time (`--start`, `--end`, `--lane`, `--lanes`)
 * - `all-day`: in the all-day area above a day, one line
 * - `list`: an entry of a day shown as a list, one line with title and start time
 * - `planner`: in a planner row, positioned along the row (`--left`, `--width`, `--lane`, `--lanes`)
 */
export type CalendarEventLayout = "day" | "all-day" | "list" | "planner";

/**
 * What a view gives its events so their actions (context menu, drag and drop) work
 *
 * The view owns the action manager and listens for the DOM events itself.  An event creates its
 * action object, id `calendar::<row_id>`, inside `objectManager` only when asked for it
 * (ensureActionObject(), typically from the view's findActionTarget()), and removes it when it is
 * disconnected, its id changes or its record was deleted.  Elements showing the same record share
 * its object, which points at the element asked last; only that element removes it.  The object is told to leave the DOM events to `objectManager`
 * (findActionTargetHandler), so it binds no listeners of its own; `objectManager`'s interface
 * widget is expected to implement findActionTarget().
 */
export interface CalendarEventActionHost
{
	/** The view's container object, which the events' action objects are created in */
	readonly objectManager : EgwActionObject;

	/** Ids of the actions an event is linked to */
	actionLinks(event : CalendarEvent) : string[];
}

/** Detail of et2-event-update */
export interface CalendarEventUpdateDetail
{
	/** The new record, a copy of the cached one; null when the event was deleted */
	value : EventRecord | null;
	/** The record shown so far */
	previous : EventRecord | null;
}

/**
 * @summary One calendar event: time, title, description and status, coloured by its category.
 *
 * The event shows the record in `value` and never changes it, for the part of the event its parent
 * shows (`placement`, eg. one day of an event of several days).
 * The event does not position itself: its parent sets custom properties on it (see the
 * `--start` ... `--lanes` entries below) and `layout` says which of them apply.
 *
 * The host carries what other code matches on: the classes `calendar_calEvent`, the server's
 * classes (eg. `rowNoEdit`, `rowNoDelete`), `cat_<id>` of each category and the status classes (eg.
 * `calendar_calEventAllAccepted`, `calendar_calEventUnknown`), while classes added by other code
 * are kept; the attributes `data-id`, `data-app`, `data-app_id`,
 * `data-start`, `data-owner`, `data-full_day`, `data-recur_type`, `data-resize` and
 * `data-priority`; and the id `event_<row_id>`.  It is focusable (`tabindex="0"`, `role="article"`)
 * and named for assistive technology by the text of its tooltip.  The tooltip is built when the
 * pointer first enters the event.
 *
 * While connected, the event is registered for its record in the egw.data cache
 * (`calendar::<row_id>`), so changes made elsewhere reach it, see `et2-event-update`.
 *
 * @slot prefix - Before the title line.
 * @slot suffix - After the title line.
 * @slot icons - Added after the event's own icons.
 * @slot - Added after the event's body (title and description).
 *
 * @event {CustomEvent<CalendarEventUpdateDetail>} et2-event-update - The event's record changed in the data cache,
 *    or was deleted (`value` null).  Cancel it to keep the event from showing the new record (eg. because its parent
 *    takes it out); otherwise the event shows the new record, or hides itself when it was deleted.
 *
 * @csspart base - The event box.
 * @csspart header - The title line: time span (and the title, when the event is small).
 * @csspart title - The title, in the title line and in the body.
 * @csspart icons - The icons, hidden by default (the tooltip shows them).
 * @csspart body - Title, description and the default slot.
 * @csspart resize-handle - The handle for dragging the end, when `resizable`.
 *
 * @cssproperty --start - Set by a day column: start, a number of minutes from the day's midnight (0 - 1440).
 * @cssproperty --end - Set by a day column: end, a number of minutes from the day's midnight (0 - 1440).
 * @cssproperty --resize-end - Set by the view while the end is dragged, and until the new record arrives: the end shown instead of --end.
 * @cssproperty --resize-label - Set by the view while the end is dragged: the new time as a CSS string, shown in place of the event's own time.
 * @cssproperty [--day-shown-start=0] - Inherited from a time grid cut to the working hours: the minute of the day at the top of the day column.
 * @cssproperty [--day-shown-minutes=1440] - Inherited from a time grid cut to the working hours: how many minutes the day column shows.
 * @cssproperty --lane - Set by a day column or planner row: which of the lanes overlapping events share the event is in, a number from 0. Lanes lie across the time axis: side by side in a day column, one below the other in a planner row.
 * @cssproperty --lanes - Set by a day column or planner row: the number of lanes.
 * @cssproperty --left - Set by a planner row: where the event starts along the row, a number in percent of the row (0 - 100). A planner row gives the position as well as the time, since with the weekend hidden the position does not follow from the time.
 * @cssproperty --width - Set by a planner row: the event's length along the row, a number in percent of the row.
 * @cssproperty --resize-width - Set by a planner row while the end is dragged, and until the new record arrives: the length shown instead of --width.
 * @cssproperty [--event-gutter-start=6%] - Space left free in a day column before the events.
 * @cssproperty [--event-gutter-end=2%] - Space left free in a day column after the events.
 * @cssproperty [--event-first-lane-end=30%] - Space after the first of several overlapping events.
 * @cssproperty --category-color - Border colour, set by the category stylesheet for the event's category (which colours the background by its cat_<id> class).
 * @cssproperty [--event-background-color=var(--primary-background-color)] - Background of an event without category.
 * @cssproperty --event-color - Text colour; inherited when not set.
 * @cssproperty [--event-overlay-color=rgba(255, 255, 255, 0.8)] - Background of title line and body over the category colour.
 * @cssproperty [--event-unknown-color=white] - Border and body of an event the user has not answered.
 * @cssproperty [--event-priority-color=red] - Title of a high priority event.
 * @cssproperty [--event-opacity=0.85] - Opacity of the event.
 * @cssproperty [--event-filter=none] - CSS filter of the event, eg. for dark mode.
 */
@customElement("calendar-event")
export class CalendarEvent extends Et2Widget(LitElement)
{
	static get styles()
	{
		return [
			...styleList(super.styles),
			styles
		];
	}

	/**
	 * The event's record, as the calendar keeps it in the data cache.  Never changed by the event.
	 */
	@property({type: Object, attribute: false})
	value : EventRecord | null = null;

	/**
	 * The part of the event shown, as dayLanes() gives it for a day.  Without it the event is
	 * shown as a whole (its own start and end).
	 */
	@property({type: Object, attribute: false})
	placement : DayPlacement | null = null;

	/**
	 * Where the event is shown: `day` (in a day column), `all-day`, `list` or `planner`
	 */
	@property({type: String, reflect: true})
	layout : CalendarEventLayout = "day";

	/**
	 * The entry takes no actions at all here: no context menu, no drag, no resize.  Set for
	 * entries that are no events (holidays, birthdays) and for the events of a view that is
	 * read-only as a whole; not for an event the user may not edit, which keeps the actions its
	 * `rowNoEdit` / `rowNoDelete` / `rowNoView` classes leave it.
	 */
	@property({type: Boolean, reflect: true})
	readonly = false;

	/**
	 * Selected, as the view's selection says
	 */
	@property({type: Boolean, reflect: true})
	selected = false;

	/**
	 * Being dragged; shown at 0.7 opacity
	 */
	@property({type: Boolean, reflect: true})
	dragging = false;

	/**
	 * Being resized; shown at 0.7 opacity
	 */
	@property({type: Boolean, reflect: true})
	resizing = false;

	/**
	 * A change of the event is being saved: a spinner is shown, and no resize handle
	 */
	@property({type: Boolean, reflect: true})
	loading = false;

	/**
	 * Its parent lets the user drag the bottom edge (the right edge in a planner row) to change the
	 * end: the event shows a handle there (part `resize-handle`), unless it is read-only or may not
	 * be edited (`rowNoEdit`).  The resizing itself is done by the view.
	 */
	@property({type: Boolean, reflect: true})
	resizable = false;

	/**
	 * Shown on a mobile device (set from the device when the event is created): no tooltip
	 */
	@property({type: Boolean, reflect: true})
	mobile = false;

	/**
	 * State, set by the event: in a day column, there is room for fewer than 4 lines of text.
	 * The title line then shows the title (1 line) or time and title (2 or 3 lines).
	 */
	@property({type: Boolean, reflect: true})
	small = false;

	/**
	 * State, set by the event: the lines of text there is room for in a day column, attribute
	 * `visible-lines`; not set elsewhere
	 */
	@property({type: Number, reflect: true, attribute: "visible-lines"})
	visibleLines : number | null = null;

	/**
	 * State, set from the value, attribute `private`: the event is private, either marked private
	 * by its owner or not readable for the user
	 */
	@property({type: Boolean, reflect: true, attribute: "private"})
	isPrivate = false;

	/**
	 * Where the event's action object goes, see CalendarEventActionHost.  Without it the event has
	 * no actions; `actions` as other widgets take them is not used.
	 */
	@property({type: Object, attribute: false})
	actionHost : CalendarEventActionHost | null = null;

	/** The value as displayed: dates as Date objects (a copy, see checkEventValues()) */
	private _event : ShownEventRecord | null = null;
	/** The placement displayed */
	private _placement : DayPlacement | null = null;
	/** Classes and data attributes put on the host for the current value, to take off for the next */
	private _hostClasses : string[] = [];
	private _hostData : string[] = [];
	private _actionObject : EgwActionObject | null = null;
	/** Hidden because the record was deleted from the data cache */
	private _hiddenAsDeleted = false;

	private _slots = new HasSlotController(this, "prefix", "suffix", "icons", "[default]");
	private _data = new EventDataController(this, record => this._recordChanged(record));
	private _tooltip = new EventTooltipController(this, () => this._tooltipContent());
	private _small = new SmallEventController(this,
		() => this.layout === "day" && !!this._event && !this._placement?.whole_day_on_top,
		() => this._lineHeight()
	);
	private _categoryStylesheet = new CategoryStylesheetController(this);

	constructor()
	{
		super();
		this.mobile = !!egwIsMobile();
	}

	connectedCallback()
	{
		super.connectedCallback();
		this.tabIndex = 0;
		if(!this.hasAttribute("role"))
		{
			this.setAttribute("role", "article");
		}
		// The accessible name needs the category names
		if(!categoryOptionsNow(this.egw()))
		{
			loadCategoryOptions(this.egw()).then(() =>
			{
				if(this.isConnected)
				{
					this.requestUpdate();
				}
			});
		}
	}

	disconnectedCallback()
	{
		super.disconnectedCallback();
		this._removeActionObject();
	}

	willUpdate(changedProperties : PropertyValues)
	{
		super.willUpdate(changedProperties);

		if(changedProperties.has("value") && this._hiddenAsDeleted)
		{
			// A new record shows again what the deleted one hid
			this._hiddenAsDeleted = false;
			this.hidden = false;
		}
		if(changedProperties.has("value") && changedProperties.get("value") !== undefined)
		{
			// A new record: the end shown comes from it again
			this.style.removeProperty("--resize-end");
			this.style.removeProperty("--resize-width");
		}
		if(changedProperties.has("value") || changedProperties.has("placement"))
		{
			this._event = this._checkedValue();
			this._placement = this._event ? (this.placement ?? eventPlacement(this._event)) : null;
			this._updateHost();
			this._tooltip.invalidate();
			this._data.sync();
		}
		if((changedProperties.has("resizing") || changedProperties.has("dragging")) && (this.resizing || this.dragging))
		{
			// No tooltip over an event being dragged or resized, however the pointer moves over it
			this._tooltip.hide();
		}
		if(changedProperties.has("readonly") && this.readonly)
		{
			this._removeActionObject();
		}
		if(changedProperties.has("readonly") || changedProperties.has("actionHost"))
		{
			// Dragged (moved, linked) through the view's actions
			this.draggable = !!this.actionHost && !this.readonly;
		}
		// Accessible name, also when the category names arrived
		this.setAttribute("aria-label", this._accessibleName());
	}

	updated(changedProperties : PropertyValues)
	{
		super.updated(changedProperties);
		if(changedProperties.has("value") || changedProperties.has("placement") || changedProperties.has("layout"))
		{
			this._small.update();
		}
	}

	/**
	 * The value with dates as Date objects, or null when there is none or it has no start / end
	 */
	private _checkedValue() : ShownEventRecord | null
	{
		if(!this.value)
		{
			return null;
		}
		try
		{
			return checkEventValues(this.value);
		}
		catch(e)
		{
			this.egw().debug("warn", "calendar-event: cannot show", this.value, e);
			return null;
		}
	}

	/**
	 * Classes, data attributes and id of the host from the current value.  What the previous value
	 * put there and the current one does not is taken off again; classes added by others stay.
	 */
	private _updateHost()
	{
		const event = this._event;
		const classes = event ? eventClasses(event, this._currentUser()) : ["calendar_calEvent"];
		this.classList.remove(...this._hostClasses.filter(c => !classes.includes(c)));
		this.classList.add(...classes);
		this._hostClasses = classes;

		const data = event ? dataAttributes(event) : {};
		for(const name of this._hostData)
		{
			if(!(name in data))
			{
				this.removeAttribute("data-" + name);
			}
		}
		for(const [name, value] of Object.entries(data))
		{
			this.setAttribute("data-" + name, value);
		}
		this._hostData = Object.keys(data);

		this.isPrivate = !!event && (event.is_private || !event.public);

		const id = event ? "event_" + eventId(event) : "";
		if(this.id !== id)
		{
			this.id = id;
		}
		if(this._actionObject && this._actionObject.id !== this._actionObjectId())
		{
			this._removeActionObject();
		}
	}

	/**
	 * The record changed in the data cache: let the parent decide, then show it
	 */
	private _recordChanged(record : EventRecord | null)
	{
		const event = new CustomEvent<CalendarEventUpdateDetail>("et2-event-update", {
			bubbles: true,
			composed: true,
			cancelable: true,
			detail: {value: record ? {...record} : null, previous: this.value}
		});
		if(!this.dispatchEvent(event))
		{
			return;
		}
		if(record === null)
		{
			this.hidden = this._hiddenAsDeleted = true;
			this._removeActionObject();
			return;
		}
		this.value = event.detail.value;
	}

	private _currentUser() : string | number
	{
		return this.egw().user?.("account_id");
	}

	private _tooltipInfo(categories : OptionEntry[] = categoryOptionsNow(this.egw()) || []) : TooltipInfo | null
	{
		return this._event ? tooltipInfo(this._event, this.egw(), {
			currentUser: this._currentUser(),
			categories,
			formatTime
		}, this._placement) : null;
	}

	/**
	 * The accessible name: the tooltip's text, or the title for an event without a tooltip
	 */
	private _accessibleName() : string
	{
		const info = this._tooltipInfo();
		if(info)
		{
			return tooltipText(info, this.egw());
		}
		return this._event?.title ?? "";
	}

	/**
	 * Build the tooltip, for the tooltip controller
	 */
	private async _tooltipContent() : Promise<Node | null>
	{
		const categories = await loadCategoryOptions(this.egw());
		// The accessible name, too, may have been made without them
		this.requestUpdate();
		await this.updateComplete;
		const info = this._tooltipInfo(categories);
		if(!info)
		{
			return null;
		}
		const base = this.shadowRoot?.querySelector<HTMLElement>(".event");
		const header = this.shadowRoot?.querySelector<HTMLElement>(".event__header");
		const style = base ? getComputedStyle(base) : null;
		const container = document.createElement("div");
		render(tooltipTemplate(info, this.egw(), {
			colors: {
				background: style?.backgroundColor ?? "",
				border: style?.borderTopColor ?? "",
				header: header ? getComputedStyle(header).color : ""
			},
			openMailto: (href) => this._openMailto(href),
			joinVideoconference: (conference) =>
			{
				const data = this.egw().dataGetUIDdata?.(EVENT_UID_PREFIX + conference.app_id)?.data;
				(<any>window).app?.calendar?.joinVideoConference(conference.room, data || conference);
			}
		}), container);
		return container.firstElementChild;
	}

	/**
	 * Open a mail address in the mail application, if the user has it and wants it
	 */
	private _openMailto(href : string) : boolean
	{
		const egw = this.egw();
		const apps = egw.user?.("apps") || {};
		if((apps.mail || apps.felamimail) && egw.preference("force_mailto", "addressbook") != "1")
		{
			egw.open_link(href);
			return true;
		}
		return false;
	}

	/** Height of one line of the event's text, in px */
	private _lineHeight() : number
	{
		const base = this.shadowRoot?.querySelector(".event");
		if(!base)
		{
			return 0;
		}
		const style = getComputedStyle(base);
		const line_height = parseFloat(style.lineHeight);
		return isNaN(line_height) ? parseFloat(style.fontSize) * 1.2 : line_height;
	}

	/**
	 * With a custom onclick handler, the click is handled by it alone and goes no further
	 */
	_handleClick(_ev : MouseEvent) : boolean
	{
		const result = super._handleClick(_ev);
		if(typeof this.onclick == "function")
		{
			_ev.stopImmediatePropagation();
		}
		return result;
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Actions                                                                                  */
	/* ---------------------------------------------------------------------------------------- */

	private _actionObjectId() : string
	{
		return this._event ? EVENT_UID_PREFIX + eventId(this._event) : "";
	}

	/**
	 * The event's action object, if it has one
	 */
	get actionObject() : EgwActionObject | null
	{
		return this._actionObject;
	}

	/**
	 * The event's action object, created if it does not exist yet
	 *
	 * Created inside the action host's object manager, with id `calendar::<row_id>`, and linked to
	 * the host's action links.  Elements showing the same record (eg. one event of several days in
	 * two day columns) share the record's object: it is pointed at the element asked last, which is
	 * the one being acted on.
	 *
	 * null for an event without action host and for one whose `readonly` property is set: that is
	 * an entry that is no event (a holiday or birthday) or an event in a view that is read-only as
	 * a whole.  An event the user may not edit is not read-only in that sense: it has its object,
	 * and the server's `rowNoEdit` / `rowNoDelete` / `rowNoView` classes on it decide which of
	 * the actions are offered (eg. adding a linked entry, the file manager, the clipboard,
	 * export or inserting in a document stay available).
	 */
	ensureActionObject() : EgwActionObject | null
	{
		const container = this.actionHost?.objectManager;
		if(this.readonly || !this._event || !this.isConnected || !container)
		{
			return null;
		}
		const id = this._actionObjectId();
		let object = this._actionObject;
		if(object && (object.id !== id || !container.children.includes(object)))
		{
			this._removeActionObject();
			object = null;
		}
		object = object || container.getObjectById(id, 1);
		if(object)
		{
			if(object.iface?.getDOMNode?.() !== this)
			{
				object.setAOI(this.createWidgetObjectInterface());
			}
		}
		else
		{
			object = container.insertObject(false, new EgwActionObject(id, container, this.createWidgetObjectInterface(), container.manager));
		}
		object.findActionTargetHandler = container;
		object.unregisterActions();
		object.updateActionLinks(this.actionHost.actionLinks(this));
		this._actionObject = object;
		return object;
	}

	/**
	 * Actions are not linked through the widget's `actions`: the action host gives them
	 */
	protected _link_actions(actions)
	{
	}

	/**
	 * Let go of the action object.  It is removed from its container only while it points at this
	 * element: another element showing the same record may have taken it over.
	 */
	private _removeActionObject()
	{
		const object = this._actionObject;
		this._actionObject = null;
		if(!object || object.iface?.getDOMNode?.() !== this || !object.parent?.children.includes(object))
		{
			return;
		}
		object.remove();
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Public methods                                                                           */
	/* ---------------------------------------------------------------------------------------- */

	/**
	 * Ask whether to edit this occurrence or the whole series, if the event repeats, then call
	 * the callback with the answer (or open the edit view without a callback).  Nothing happens
	 * without a value.
	 *
	 * @param callback called with the button ("exception", "series", "single" or "cancel") and the record
	 * @param extraData further parameters for the edit view
	 */
	recurPrompt(callback? : PromptCallback, extraData? : { [name : string] : any })
	{
		if(this._event)
		{
			recurPrompt.call(this, this._event, callback, extraData);
		}
	}

	/**
	 * Ask whether to end the series and start a new one, if the event repeats, then call the
	 * callback with the answer.  Nothing is asked and the callback is not called for a single event.
	 *
	 * @param callback called with the button and the record
	 */
	seriesSplitPrompt(callback : PromptCallback)
	{
		if(this._event)
		{
			seriesSplitPrompt.call(this, this._event, this._event.start, callback);
		}
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Rendering                                                                                */
	/* ---------------------------------------------------------------------------------------- */

	private _iconsTemplate()
	{
		const egw = this.egw();
		return eventIcons(this._event, egw, this._currentUser()).map(icon => iconTemplate(icon, egw));
	}

	private _bodyTemplate()
	{
		const body = eventBody(this._event, formatTime, this._placement);
		const title = body.title ?? "";
		return html`
			<div part="body" class=${classMap({event__body: true, "event__body--small": body.small})}>
				${body.small ? title : html`
					<div class="event__text">
						<span part="title" class="event__title">${title}</span>
						<span class="event__start">${body.startTime}</span>
						${body.description !== null ? html`<p class="event__description">${body.description}</p>` : nothing}
					</div>`}
				<slot ?hidden=${!this._slots.test("[default]")}></slot>
			</div>`;
	}

	/**
	 * In a planner row the event shows its title only: no time span, no body and no icons (which
	 * no layout shows)
	 */
	private _plannerTemplate(categories : string[])
	{
		const event = this._event;
		return html`
			<div part="base" class=${classMap({event: true, ...Object.fromEntries(categories.map(c => [c, true]))})}>
				<slot name="prefix" ?hidden=${!this._slots.test("prefix")}></slot>
				<div part="header" class="event__header">
					${event ? html`<span part="title" class="event__title">${event.title ?? ""}</span>` : nothing}
					<slot name="icons" ?hidden=${!this._slots.test("icons")}></slot>
				</div>
				<slot name="suffix" ?hidden=${!this._slots.test("suffix")}></slot>
				<slot ?hidden=${!this._slots.test("[default]")}></slot>
				${this.loading ? html`<sl-spinner class="event__loading"></sl-spinner>` : nothing}
				${this.resizable && !this.readonly ? html`
					<div part="resize-handle" class="event__resize" aria-hidden="true"></div>` : nothing}
			</div>
		`;
	}

	render()
	{
		const event = this._event;
		const categories = event ? eventClasses(event, this._currentUser()).filter(c => c.startsWith("cat_")) : [];
		if(this.layout === "planner")
		{
			return this._plannerTemplate(categories);
		}
		return html`
			<div part="base" class=${classMap({event: true, ...Object.fromEntries(categories.map(c => [c, true]))})}
				 style=${styleMap(this.visibleLines ? {"--event-visible-lines": String(this.visibleLines)} : {})}
			>
				<slot name="prefix" ?hidden=${!this._slots.test("prefix")}></slot>
				<div class="event__content">
					<div part="header" class="event__header">
						${event ? html`
							<span class="event__timespan">${timespanText(event, this.egw(), formatTime, this._placement)}<br></span>
							<span part="title" class="event__title">${event.title ?? ""}</span>` : nothing}
						<div part="icons" class="event__icons">
							${event ? this._iconsTemplate() : nothing}
							<slot name="icons" ?hidden=${!this._slots.test("icons")}></slot>
						</div>
					</div>
					<slot name="suffix" ?hidden=${!this._slots.test("suffix")}></slot>
					${event ? this._bodyTemplate() : html`
						<div part="body" class="event__body">
							<slot ?hidden=${!this._slots.test("[default]")}></slot>
						</div>`}
				</div>
				${this.loading ? html`<sl-spinner class="event__loading"></sl-spinner>` : nothing}
				${this.resizable && !this.readonly ? html`
					<div part="resize-handle" class="event__resize" aria-hidden="true"></div>` : nothing}
			</div>
		`;
	}
}
