/*
 * EGroupware calendar: dragging events and dropping events or other entries on a time grid
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import type {ReactiveController} from "lit";
import {EgwActionObject} from "../../../api/js/egw_action/EgwActionObject";
import type {CalendarEvent} from "../CalendarEvent/CalendarEvent";
import type {CalendarDayColumn, CalendarDayMarker} from "../CalendarDayColumn/CalendarDayColumn";
import type {CalendarTimegrid} from "../CalendarTimegrid/CalendarTimegrid";
import type {CalendarSlot} from "../CalendarView/CalendarView";
import type {CalendarEventChangeDetail} from "../CalendarView/CalendarView";
import {EventRecord} from "../eventInfo";
import {DAY_MS, startOfDay, toEventDate} from "../layout/dates";
import {CalendarActionController, CalendarContainerAOI} from "./CalendarActionController";
import {dispatchEventChange, dispatchEventCreate, recordDays, recordDuration} from "../interactions/calendarDefaultActions";
import {PLACE_TAGS, placeMinutes} from "../interactions/placeTime";
import {_egw_active_menu} from "../../../api/js/egw_action/egw_menu";

/** Ids of the drop and drag actions the views add to their action manager */
export const DROP_LINK = "egw_link_drop";
export const DROP_INVITE = "invite";
export const DROP_CHANGE_PARTICIPANT = "change_participant";
export const DRAG_LINK = "egw_link_drag";

/** What the user may close the menu of a drop with, see CalendarDropController.checkAsking() */
const ASKING_EVENTS = ["pointerdown", "click", "keydown"];
/** How long after those the menu is looked at, in ms: it has opened or closed by then */
const ASKING_CHECK_MS = 100;
/**
 * The marker goes away this long (ms) after the last dragover over the view, should the drag
 * leave or end unnoticed.  Longer than the time between two dragover events of a pointer held
 * still (several 100 ms), or the marker flickers.
 */
const MARKER_LINGER_MS = 1500;

/** The drop controller of each view, for the shared action handlers */
const controllers = new WeakMap<HTMLElement, CalendarDropController>();

/** The element being dragged with egw_action, shared by all drag and drop implementations */
function draggedNode() : HTMLElement | null
{
	return (<any>window).__egwActionDnDState?.draggedNode ?? null;
}

const isCalendarEvent = (node : any) : node is CalendarEvent => node?.localName === "calendar-event";

/**
 * The day column (or planner row) an element is shown in, and the view that column is in
 */
function placeOf(element : HTMLElement) : { column : CalendarDayColumn | null, view : HTMLElement | null }
{
	const column = <CalendarDayColumn>(<ShadowRoot>element?.getRootNode?.())?.host ?? null;
	const view = <HTMLElement>(<ShadowRoot>column?.getRootNode?.())?.host ?? null;
	return {
		column: PLACE_TAGS.includes(column?.localName) ? column : null,
		view
	};
}

/**
 * Where a dragged event goes when dropped on a slot, as `et2-event-change` (action `move`)
 * describes it
 *
 * - On the all-day area: whole day from midnight, as many days as the event's length rounds to
 *   (at least one), and non-blocking.  An InfoLog entry gets one day (86399 s).
 * - A whole-day event of one day (or InfoLog entry) on a time slot of a day: a timed event
 *   starting there, with the default length (the server makes it blocking).
 * - A whole-day calendar event of several days on a time slot of a day: stays whole day with its
 *   days, starting on the slot's day.
 * - A whole-day calendar event on a day of a list or along a planner row: stays whole day, on the
 *   slot's day.
 * - In a list (no time scale): the slot's day, the event's own time of day.
 * - Otherwise: starts at the slot, with its length (the default length when it has none).
 *
 * The day is always the day of the slot's `start`, the time under the pointer.  The slot's `date`
 * is not used: for a planner row it is the row's first day, wherever along the row the pointer is.
 *
 * This is for a drop that moves the event in time.  A drop on a column or planner row of an owner
 * who does not take part in the event moves nothing in time: it offers "Invite" and "Move to"
 * (see CalendarDropController.inviteEnabled()), which change the participants only, wherever along
 * the column or row the event is dropped.
 *
 * The length never comes out zero or negative.
 *
 * @param record the event's record
 * @param slot where it is dropped
 * @param defaultLength minutes of a new event (preference "defaultlength")
 */
export function moveDetail(record : EventRecord, slot : CalendarSlot, defaultLength = 60) : CalendarEventChangeDetail
{
	const day = startOfDay(slot.start).getTime();
	const start = toEventDate(record.start);
	const length = recordDuration(record);
	const infolog = record.app === "infolog";
	// A planner row's slot is a time along the row (its column has a length), not a time of a day
	const alongRow = typeof (<any>slot.column)?.maxMinute === "number";
	let begin : number;
	let duration : number;
	let wholeDay = false;
	let nonBlocking = false;
	if(slot.wholeDay)
	{
		begin = day;
		duration = infolog ? DAY_MS / 1000 - 1 : recordDays(record) * DAY_MS / 1000 - 1;
		wholeDay = nonBlocking = true;
	}
	else if(record.whole_day && !infolog && (slot.minute === null || alongRow || recordDays(record) > 1))
	{
		begin = day;
		duration = recordDays(record) * DAY_MS / 1000 - 1;
		wholeDay = true;
	}
	else if(record.whole_day)
	{
		begin = slot.start.getTime();
		duration = defaultLength * 60;
	}
	else if(slot.minute === null)
	{
		begin = day + (isNaN(start.getTime()) ? 0 : (start.getTime() % DAY_MS + DAY_MS) % DAY_MS);
		duration = length > 0 ? length : defaultLength * 60;
	}
	else
	{
		begin = slot.start.getTime();
		duration = length > 0 ? length : defaultLength * 60;
	}
	return {
		action: "move",
		value: {...record},
		start: new Date(begin),
		end: new Date(begin + duration * 1000),
		duration,
		wholeDay,
		nonBlocking,
		date: new Date(day),
		targetOwner: [...slot.owner]
	};
}

/**
 * Drag and drop of a time grid, through egw_action
 *
 * The view's events are dragged with the drag action `egw_link_drag` (drag types "link" and
 * "calendar"); the view takes drops with `egw_link_drop` ("Create link"), `invite` ("Invite") and
 * `change_participant` ("Move to").  The actions are added to the view's action manager once, when
 * the calendar has links (link registry "query", no "title"); a read-only view gets none and
 * takes no drops.  One action object of the view (not a container) registers the drag and drop
 * handling on the view's scrolling part; the events' own objects bind nothing.
 *
 * Dragging an event:
 * - The drag image is a small box with the event's title (the event itself is not copied: a copy
 *   of a web component is empty).  It is not under the pointer, so it takes no drops.
 * - While over a time grid, the day column under the pointer shows where the event would go
 *   (marker kind "drop", with the new times).
 * - Over a column of an owner who is not a participant of the event (and not the column or, with
 *   one column for all owners, the view it came from) "Invite" and "Move to" are offered instead
 *   of moving; this is decided for the column under the pointer on every dragover and on drop.
 * - Dropped elsewhere: moved to that time, day or all-day area (see moveDetail()), after asking
 *   whether to change the occurrence or the series of a recurring event.  Dropped where it was:
 *   nothing.  Events that may not be edited (`rowNoEdit`) are neither moved nor invited.
 * - The result is `et2-event-change` (action `move`, `invite` or `change_participant`), see
 *   CalendarView for what happens then.  The dragged event stays in its column until its record
 *   changes.
 *
 * Entries of other applications (and files of the file manager, as app "link"):
 * - dropped on an event: linked to it (`et2-event-change`, action `link`);
 * - dropped on empty time or the all-day area: a new event there, linked to them
 *   (`et2-event-create`).
 *
 * The place is taken from the pointer position and the day columns' geometry
 * (CalendarTimegrid.slotAt()), never from what is under the pointer.  Files dragged from the
 * desktop are not taken.
 *
 * In a planner the places are its rows (CalendarPlanner.slotAt(): the time along the row).  Rows
 * of one owner each (grouped by user, the view's `ownerRows`) are treated like columns of one
 * owner each: "Invite" and "Move to" are offered over the row of an owner who is not a
 * participant.  A new event asked for in a category row gets the row's category.
 */
export class CalendarDropController implements ReactiveController
{
	private host : CalendarTimegrid;
	private actions : CalendarActionController;
	/** The view's own action object, registered for drag and drop */
	private object : EgwActionObject | null = null;
	/** The element the object's drag and drop handling is registered on */
	private node : (HTMLElement & { findActionTarget? : Function }) | null = null;
	private offChange : (() => void) | null = null;
	private markerTimer : number | null = null;
	/** The marker shown is that of an event over a place whose owner would be invited */
	private inviteMarked = false;
	/**
	 * The marker is kept after the drop, while the user is asked what to do: by the menu
	 * ("Invite" / "Move to") or by the question about a series
	 */
	private asking : "menu" | "prompt" | null = null;

	/**
	 * The DOM event is one of the drop target's (dragenter, dragover, dragleave, drop)
	 */
	static isDropEvent(event : Event) : boolean
	{
		return ["dragenter", "dragover", "dragleave", "drop"].includes(event?.type);
	}

	/**
	 * The drop controller of a view
	 */
	static forView(view : HTMLElement) : CalendarDropController | null
	{
		return controllers.get(view) ?? null;
	}

	constructor(host : CalendarTimegrid, actions : CalendarActionController)
	{
		this.host = host;
		this.actions = actions;
		host.addController(this);
		this.handleDragStart = this.handleDragStart.bind(this);
		this.handleDragOver = this.handleDragOver.bind(this);
		this.handleDragLeave = this.handleDragLeave.bind(this);
		this.clearMarker = this.clearMarker.bind(this);
		this.handleDrop = this.handleDrop.bind(this);
		this.checkAsking = this.checkAsking.bind(this);
	}

	/** The view takes drops: its action object is registered */
	get registered() : boolean
	{
		return !!this.object && !!this.node;
	}

	/** The view's own action object, if registered */
	get actionObject() : EgwActionObject | null
	{
		return this.object;
	}

	hostConnected()
	{
		controllers.set(this.host, this);
		this.offChange = this.actions.onChange(() => this.attach(true));
		this.host.addEventListener("dragover", this.handleDragOver);
		this.host.addEventListener("dragleave", this.handleDragLeave);
		this.host.addEventListener("drop", this.handleDrop);
	}

	hostUpdated()
	{
		this.attach();
	}

	hostDisconnected()
	{
		this.offChange?.();
		this.offChange = null;
		this.host.removeEventListener("dragover", this.handleDragOver);
		this.host.removeEventListener("dragleave", this.handleDragLeave);
		this.host.removeEventListener("drop", this.handleDrop);
		this.detach();
		this.answered();
		controllers.delete(this.host);
	}

	/**
	 * The calendar has links: without, there is no drag and drop (as for other applications)
	 */
	private linksAvailable() : boolean
	{
		const egw = this.host.egw();
		return !!egw?.link_get_registry?.("calendar", "query") && !egw.link_get_registry("calendar", "title");
	}

	/**
	 * Register the view's action object, or take it away when the view is read-only
	 *
	 * @param force register anew, eg. after the actions changed
	 */
	private attach(force = false)
	{
		const node = this.host.scrollElement;
		if(!this.host.isConnected || this.host.readonly || !node || !this.linksAvailable())
		{
			this.detach();
			return;
		}
		const container = this.actions.objectManager;
		if(!force && this.object && this.node === node && this.object.parent === container &&
			container.children.includes(this.object))
		{
			return;
		}
		this.detach();
		const manager = this.actions.actionManager;
		if(!manager)
		{
			return;
		}
		ensureActions(manager, this.host.egw());
		this.node = node;
		// The drag and drop implementations ask the element they are bound to for the real target
		this.node.findActionTarget = (event : Event) => this.host.findActionTarget(event);
		// Before the drag implementation's listener: drags of anything but an event stop here
		node.addEventListener("dragstart", this.handleDragStart);
		this.object = new EgwActionObject(container.id + "-drop", container, new CalendarContainerAOI(node, this.host), manager);
		this.actions.insertObject(this.object);
		this.object.updateActionLinks(this.links(manager));
	}

	private detach()
	{
		if(this.object)
		{
			this.actions.removeObject(this.object);
			this.object = null;
		}
		if(this.node)
		{
			this.node.removeEventListener("dragstart", this.handleDragStart);
			delete this.node.findActionTarget;
			this.node = null;
		}
	}

	/**
	 * Ids of the actions the view's object is linked to: the drop actions of the manager (the
	 * calendar's own and any the server sent) and the drag action
	 */
	private links(manager : any) : string[]
	{
		const ids = (manager.children ?? []).filter(action => action.type === "drop").map(action => action.id);
		if(manager.getActionById(DRAG_LINK, 1))
		{
			ids.push(DRAG_LINK);
		}
		return ids;
	}

	/**
	 * The drop target of a drag and drop event: the view's object, or for entries of other
	 * applications over an event, that event's object (to link to it).  The drop actions are
	 * enabled for the column under the pointer.
	 */
	findDropTarget(event : DragEvent) : { target : HTMLElement | null, action : EgwActionObject | null }
	{
		if(!this.object || !this.node)
		{
			return {target: null, action: null};
		}
		const dragged = draggedNode();
		const slot = this.host.slotAt(event.clientX, event.clientY);
		this.enableFor(dragged, slot);
		if(dragged && !isCalendarEvent(dragged))
		{
			const found = this.actions.findActionTarget(event);
			if(found.action)
			{
				return found;
			}
		}
		return {target: this.node, action: this.object};
	}

	/**
	 * Enable "Invite" and "Move to", or moving, for the dragged element over a slot
	 */
	private enableFor(dragged : HTMLElement | null, slot : CalendarSlot | null)
	{
		const event = isCalendarEvent(dragged) ? dragged : null;
		const noEdit = !!event?.classList.contains("rowNoEdit");
		const invite = !!event && !noEdit && this.inviteEnabled(event, slot);
		const set = (id : string, enabled : boolean) =>
		{
			const link = this.object?.getActionLink(id);
			if(link)
			{
				link.enabled = enabled;
			}
		};
		set(DROP_INVITE, invite);
		set(DROP_CHANGE_PARTICIPANT, invite);
		set(DROP_LINK, !invite && !noEdit);
	}

	/**
	 * "Invite" / "Move to" are offered for an event over a slot: the owners of the slot's column
	 * are not participants, and the event does not come from that column (one column per owner) or
	 * this view (one column for all owners)
	 */
	inviteEnabled(event : CalendarEvent, slot : CalendarSlot | null) : boolean
	{
		const record = event?.value;
		if(!slot || !record?.participants || record.app && record.app !== "calendar")
		{
			return false;
		}
		const participants = Object.keys(record.participants);
		if(slot.owner.some(owner => participants.includes(String(owner))))
		{
			return false;
		}
		const from = placeOf(event);
		return this.ownerPlaces() ? from.column !== slot.column : from.view !== this.host;
	}

	/** Every column (planner row) of the view has an owner of its own */
	private ownerPlaces() : boolean
	{
		return !!this.host.dailyOwner || !!(<any>this.host).ownerRows;
	}

	/**
	 * Stop drags of anything in the view but an event (eg. an image of a read-only event): they
	 * are not the calendar's to start
	 */
	private handleDragStart(event : DragEvent)
	{
		const calendarEvent = <CalendarEvent>event.composedPath().find(isCalendarEvent);
		if(!calendarEvent?.draggable)
		{
			event.preventDefault();
			event.stopImmediatePropagation();
			return;
		}
		calendarEvent.dragging = true;
		// Its tooltip would cover where it is dragged to
		this.host.egw()?.tooltipCancel?.();
		calendarEvent.addEventListener("dragend", () =>
		{
			calendarEvent.dragging = false;
			this.clearMarker();
		}, {once: true});
	}

	/**
	 * The drag left the view for another element (not just one of its parts for another): no
	 * marker.  Where it went is not always told; then the marker goes when it lingered.
	 */
	private handleDragLeave(event : DragEvent)
	{
		const to = <Node | null>event.relatedTarget;
		if(to && to !== this.host && !this.host.contains(to))
		{
			this.clearMarker();
		}
	}

	/**
	 * Show where the dragged element would go
	 */
	private handleDragOver(event : DragEvent)
	{
		const dragged = draggedNode();
		if(!dragged || !this.object)
		{
			return;
		}
		const slot = this.host.slotAt(event.clientX, event.clientY);
		const invited = slot && isCalendarEvent(dragged) && dragged.value && !dragged.classList.contains("rowNoEdit") &&
			this.inviteEnabled(dragged, slot) ? this.inviteMarker(dragged.value, slot) : null;
		const marker = invited?.marker ?? (slot ? this.markerFor(dragged, slot) : null);
		this.stopAsking();
		this.inviteMarked = !!invited;
		this.host.setMarker(invited?.column ?? slot?.column ?? null, marker);
		if(this.markerTimer !== null)
		{
			window.clearTimeout(this.markerTimer);
		}
		this.markerTimer = window.setTimeout(this.clearMarker, MARKER_LINGER_MS);
	}

	private markerFor(dragged : HTMLElement, slot : CalendarSlot) : CalendarDayMarker | null
	{
		const granularity = this.host.granularity;
		if(!isCalendarEvent(dragged) || !dragged.value)
		{
			return slot.wholeDay || slot.minute === null ?
				   {start: 0, end: 0, wholeDay: slot.wholeDay, kind: "drop"} :
				   {start: slot.minute, end: slot.minute + granularity, wholeDay: false, kind: "drop"};
		}
		if(dragged.classList.contains("rowNoEdit"))
		{
			return null;
		}
		const length = placeMinutes(<any>slot.column);
		const detail = moveDetail(dragged.value, slot, this.defaultLength());
		if(slot.wholeDay || slot.minute === null || detail.wholeDay && typeof (<any>slot.column).maxMinute !== "number")
		{
			return {start: 0, end: 1440, wholeDay: !!slot.wholeDay, kind: "drop"};
		}
		const start = (detail.start.getTime() - slot.date.getTime()) / 60000;
		const end = Math.min(start + detail.duration / 60, length);
		return {
			start, end, wholeDay: false, kind: "drop",
			label: this.host.timeLabel(start, slot.column) + " - " + this.host.timeLabel(end, slot.column)
		};
	}

	/**
	 * The marker for an event over a place whose owner would be invited: the event's own time,
	 * wherever in the place the pointer is, since the drop changes the participants and not the
	 * time.  Among day columns it is in the column of the event's day; when the view does not show
	 * that day (or that time, along a planner row), the whole place under the pointer is marked.
	 * It says nothing of what the drop does: that is asked after the drop.
	 */
	private inviteMarker(record : EventRecord, slot : CalendarSlot) : { column : HTMLElement, marker : CalendarDayMarker }
	{
		const whole = {
			column: <HTMLElement>slot.column,
			marker: <CalendarDayMarker>{start: 0, end: placeMinutes(<any>slot.column), wholeDay: slot.wholeDay, kind: "drop"}
		};
		const eventStart = toEventDate(record.start).getTime();
		const alongRow = typeof (<any>slot.column)?.maxMinute === "number";
		let column : any = slot.column;
		if(!alongRow)
		{
			const day = Math.floor(eventStart / DAY_MS);
			const onDay = (c : any) => c?.date && Math.floor(c.date.getTime() / DAY_MS) === day;
			column = onDay(column) ? column : ((<any>this.host).dayColumns ?? []).find(onDay);
		}
		if(!column?.date)
		{
			return whole;
		}
		if(record.whole_day && !alongRow)
		{
			return {column, marker: {start: 0, end: 1440, wholeDay: true, kind: "drop"}};
		}
		const length = placeMinutes(column);
		const start = Math.max((eventStart - column.date.getTime()) / 60000, 0);
		const end = Math.min((eventStart - column.date.getTime()) / 60000 + recordDuration(record) / 60, length);
		if(end <= start)
		{
			return whole;
		}
		return {
			column,
			marker: {
				start, end, wholeDay: false, kind: "drop",
				label: this.host.timeLabel(start, column) + " - " + this.host.timeLabel(end, column)
			}
		};
	}

	/**
	 * Dropped: the marker goes, but that of an event dropped on another owner stays while the user
	 * is asked what to do with it
	 */
	private handleDrop()
	{
		if(!this.inviteMarked || this.host.marker?.marker.kind !== "drop")
		{
			this.clearMarker();
			return;
		}
		if(this.markerTimer !== null)
		{
			window.clearTimeout(this.markerTimer);
			this.markerTimer = null;
		}
		this.asking = "menu";
		for(const type of ASKING_EVENTS)
		{
			document.addEventListener(type, this.checkAsking, true);
		}
		this.checkAsking();
	}

	/**
	 * While the menu of the drop is asked: when it is closed without a choice (a choice calls
	 * inviteDrop()), the marker goes.  Looked at a moment after anything the user does, and after
	 * the drop, since the menu opens and closes by itself.
	 */
	private checkAsking()
	{
		window.setTimeout(() =>
		{
			if(this.asking === "menu" && !_egw_active_menu)
			{
				this.answered();
			}
		}, ASKING_CHECK_MS);
	}

	/** Nothing is asked any more; the marker is no longer kept */
	private stopAsking()
	{
		if(this.asking)
		{
			for(const type of ASKING_EVENTS)
			{
				document.removeEventListener(type, this.checkAsking, true);
			}
		}
		this.asking = null;
	}

	/** The user answered or cancelled: the marker goes */
	private answered()
	{
		this.stopAsking();
		this.clearMarker();
	}

	private clearMarker()
	{
		if(this.asking)
		{
			return;
		}
		this.inviteMarked = false;
		if(this.markerTimer !== null)
		{
			window.clearTimeout(this.markerTimer);
			this.markerTimer = null;
		}
		if(this.host.marker?.marker.kind === "drop")
		{
			this.host.setMarker(null, null);
		}
	}

	private defaultLength() : number
	{
		return parseInt("" + this.host.egw()?.preference?.("defaultlength", "calendar")) || 60;
	}

	/* ---------------------------------------------------------------------------------------- */
	/* Action handlers                                                                          */
	/* ---------------------------------------------------------------------------------------- */

	/**
	 * "Create link": move a dragged event, or link the dropped entries
	 */
	linkDrop(action : any, selected : any[], target : any)
	{
		this.clearMarker();
		const ui = action?.ui ?? {};
		const dragged = <HTMLElement>ui.draggable;
		const x = ui.position?.left, y = ui.position?.top;
		if(isCalendarEvent(dragged))
		{
			this.move(dragged, this.host.slotAt(x, y));
			return;
		}
		const links = (selected || []).filter(object => object?.id && !String(object.id).startsWith("calendar::"))
			.map(object =>
			{
				const [app, ...id] = String(object.id).split("::");
				return {app: app === "filemanager" ? "link" : app, id: id.join("::")};
			})
			.filter(link => link.app && link.id);
		if(!links.length)
		{
			return;
		}
		const targetEvent = target?.iface?.getWidget?.();
		if(isCalendarEvent(targetEvent) && targetEvent.value)
		{
			dispatchEventChange(this.host, {
				event: targetEvent,
				action: "link",
				value: {...targetEvent.value},
				links
			});
			return;
		}
		const slot = this.host.slotAt(x, y);
		if(!slot)
		{
			return;
		}
		const start = slot.wholeDay ? slot.date : slot.minute === null ?
																		new Date(slot.date.getTime() + this.host.workdayStart * 3600000) : slot.start;
		dispatchEventCreate(this.host, {
			start: new Date(start.getTime()),
			end: slot.wholeDay ? new Date(slot.date.getTime() + (23 * 60 + 59) * 60000) :
				 new Date(start.getTime() + this.defaultLength() * 60000),
			owner: [...slot.owner],
			wholeDay: slot.wholeDay,
			dragged: false,
			dayOnly: !slot.wholeDay && slot.minute === null,
			links,
			...(slot.category ? {category: slot.category} : {})
		});
	}

	/**
	 * "Invite" / "Move to": add the owners of the column under the drop to the event, for "Move
	 * to" also remove the owners of the column it came from
	 */
	inviteDrop(action : any, selected : any[], target : any)
	{
		const ui = action?.ui ?? {};
		const dragged = ui.draggable;
		const slot = this.host.slotAt(ui.position?.left, ui.position?.top);
		if(!isCalendarEvent(dragged) || !dragged.value || !slot || !this.inviteEnabled(dragged, slot))
		{
			this.answered();
			return;
		}
		// The marker stays until a question about a series is answered too
		if(this.asking)
		{
			this.asking = "prompt";
		}
		const record = {...dragged.value};
		const from = placeOf(dragged);
		dragged.recurPrompt((button) =>
		{
			this.answered();
			if(button === "cancel" || !button)
			{
				return;
			}
			dispatchEventChange(this.host, {
				event: dragged,
				action: action.id === DROP_CHANGE_PARTICIPANT ? "change_participant" : "invite",
				value: record,
				start: toEventDate(record.start),
				date: startOfDay(slot.start),
				sourceOwner: [...(from.column?.owner ?? [])],
				targetOwner: [...slot.owner],
				button: String(button)
			});
		});
	}

	/**
	 * Move a dragged event to a slot, after asking about a series
	 */
	private move(dragged : CalendarEvent, slot : CalendarSlot | null)
	{
		if(!slot || !dragged.value || dragged.classList.contains("rowNoEdit") || this.inviteEnabled(dragged, slot))
		{
			return;
		}
		const detail = moveDetail(dragged.value, slot, this.defaultLength());
		const record = dragged.value;
		const from = placeOf(dragged);
		const unchanged = detail.start.getTime() === toEventDate(record.start).getTime() &&
			!!detail.wholeDay === !!record.whole_day &&
			// On the all-day area an event becomes non-blocking, unless it is already
			(!detail.nonBlocking || record.non_blocking) &&
			Math.abs(detail.duration - recordDuration(record)) < 60 &&
			(from.column === slot.column || from.view === this.host && !this.ownerPlaces());
		if(unchanged)
		{
			return;
		}
		dragged.recurPrompt((button) =>
		{
			if(button === "cancel" || !button)
			{
				return;
			}
			dispatchEventChange(this.host, {
				...detail,
				event: dragged,
				sourceOwner: [...(from.column?.owner ?? [])],
				button: String(button)
			});
		});
	}

	/**
	 * The drag image of an event: a box with its title, off screen (the browser takes a picture
	 * of it)
	 */
	dragHelper(selected : any[]) : HTMLElement
	{
		const element = selected?.[0]?.iface?.getWidget?.();
		const helper = document.createElement("div");
		helper.className = "calendar_d-n-d_helper";
		helper.textContent = (element?.value?.title ?? "") + (selected.length > 1 ? " (+" + (selected.length - 1) + ")" : "");
		Object.assign(helper.style, {
			position: "fixed",
			left: "-100em",
			top: "0",
			maxWidth: "20em",
			padding: "0.2em 0.5em",
			whiteSpace: "nowrap",
			overflow: "hidden",
			textOverflow: "ellipsis",
			border: "1px solid silver",
			backgroundColor: "white"
		});
		return helper;
	}
}

/** The view an action handler was called for: of the target object, or one of its parents */
function controllerOf(target : any) : CalendarDropController | null
{
	for(let object = target; object; object = object.parent)
	{
		const widget = object.iface?.getWidget?.();
		const controller = widget ? controllers.get(widget) : null;
		if(controller)
		{
			return controller;
		}
	}
	return null;
}

/** Marks the handlers set by the calendar views */
const HANDLER = Symbol("calendar view handler");

/**
 * Set a handler on an action; one that was there before (eg. of another widget sharing the
 * action manager) is still called for targets that are not a calendar view's
 */
function setHandler(action : any, handler : (action, selected, target) => any, forView : (target, selected) => boolean)
{
	const current = action.onExecute?.functionToPerform;
	if(current?.[HANDLER])
	{
		return;
	}
	const wrapped = function(_action, selected, target)
	{
		if(forView(target, selected) || typeof current !== "function")
		{
			return handler(_action, selected, target);
		}
		return current.apply(this, arguments);
	};
	wrapped[HANDLER] = true;
	action.set_onExecute(wrapped);
}

/**
 * Add the calendar's drag and drop actions to an action manager, once
 */
export function ensureActions(manager : any, egw : any)
{
	const lang = (text : string) => egw?.lang?.(text) ?? text;
	const image = (name : string) => egw?.image?.(name) ?? "";
	const drop = (id : string, caption : string, icon : string, types : string[]) =>
	{
		let action = manager.getActionById(id, 1);
		if(!action)
		{
			action = manager.addAction("drop", id, lang(caption), image(icon), null, true);
			action.acceptedTypes = types;
			action.hideOnDisabled = true;
		}
		return action;
	};
	const forView = (target) => !!controllerOf(target);
	setHandler(drop(DROP_LINK, "Create link", "link", ["default", "link"]),
		(action, selected, target) => controllerOf(target)?.linkDrop(action, selected, target), forView);
	setHandler(drop(DROP_CHANGE_PARTICIPANT, "Move to", "participant", ["calendar"]),
		(action, selected, target) => controllerOf(target)?.inviteDrop(action, selected, target), forView);
	setHandler(drop(DROP_INVITE, "Invite", "participant", ["calendar"]),
		(action, selected, target) => controllerOf(target)?.inviteDrop(action, selected, target), forView);

	let drag = manager.getActionById(DRAG_LINK, 1);
	if(!drag)
	{
		drag = manager.addAction("drag", DRAG_LINK, lang("link"), "link", null, true);
	}
	drag.set_dragType(["link", "calendar"]);
	const draggedFromView = (target, selected) => !!controllerOf(selected?.[0]);
	setHandler(drag, (action, selected) => controllerOf(selected?.[0])?.dragHelper(selected) ?? false, draggedFromView);
}
