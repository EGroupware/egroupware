/*
 * EGroupware calendar: changing the end of an event by dragging its bottom edge
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import type {ReactiveController} from "lit";
import interact from "@interactjs/interactjs";
import type {CalendarEvent} from "../CalendarEvent/CalendarEvent";
import type {CalendarTimegrid} from "../CalendarTimegrid/CalendarTimegrid";
import type {CalendarEventChangeDetail} from "../CalendarView/CalendarView";
import type {EventRecord} from "../eventInfo";
import {toEventDate} from "../layout/dates";
import {dispatchEventChange} from "../interactions/calendarDefaultActions";
import {CalendarPlace, PLACE_TAGS, placeMinutes, showResizeEnd} from "../interactions/placeTime";

interface Resize
{
	event : CalendarEvent;
	column : CalendarPlace;
	/** Copy of the record when the resize started */
	record : EventRecord;
	/** Start and end shown, minutes from the day's midnight (from the planner row's start) */
	start : number;
	end : number;
	/** The end before the resize, minutes */
	originalEnd : number;
	interaction : any;
}

/** After a resize, a click this soon (ms) is the end of the resize, not a click on the event */
const CLICK_AFTER_MS = 400;

/**
 * Dragging the bottom edge of an event (its `resize-handle`) to another time changes its end; in
 * a planner (a view whose `resizeEdge` is "right") the right edge of an event of a row
 *
 * interact.js is set up once, on the view, when it is connected; it decides on each press whether
 * the press is on the handle of an event that may be resized: an event its day column marked
 * `resizable` (placed by time, ending on that day, not whole day), not read-only, not `rowNoEdit`
 * and not being saved.  Nothing is set up per event.
 *
 * While dragging, the event's end follows the pointer, snapped to the time slots and at least one
 * slot after its start (and not after the end of the day, or of the planner row), and the marker
 * shows the new times.  The end is taken from the pointer position and the day column's (row's)
 * geometry.  The record is not changed: the event element shows the new end through its
 * `--resize-end` (in a planner row `--resize-width`), until its record changes (the saved event
 * arrives); it is taken away when the resize ends without a change or is cancelled (Escape, or
 * "Cancel" in a question).
 *
 * Releasing at another end asks whether to change the occurrence or the series for a recurring
 * event, then dispatches `et2-event-change` with action `resize` (see CalendarView for what
 * happens then).  The click that follows the release does not open the event.
 *
 * While the handle is pressed the event is not draggable, so the browser does not start moving
 * it instead.  interact.js and all listeners are released when the view is disconnected.
 */
export class EventResizeController implements ReactiveController
{
	private host : CalendarTimegrid;
	private interactable : any = null;
	private resize : Resize | null = null;
	/** Event made not draggable while its handle is pressed */
	private pressed : CalendarEvent | null = null;
	private ignoreClickUntil = 0;

	constructor(host : CalendarTimegrid)
	{
		this.host = host;
		host.addController(this);
		this.handlePointerDown = this.handlePointerDown.bind(this);
		this.handlePointerUp = this.handlePointerUp.bind(this);
		this.handleClick = this.handleClick.bind(this);
		this.handleKey = this.handleKey.bind(this);
	}

	/** A resize is in progress */
	get active() : boolean
	{
		return !!this.resize;
	}

	/** interact.js is set up on the view */
	get bound() : boolean
	{
		return !!this.interactable && interact.isSet(this.host);
	}

	hostConnected()
	{
		this.host.addEventListener("pointerdown", this.handlePointerDown, true);
		this.host.addEventListener("click", this.handleClick, true);
		const edges = (<any>this.host).resizeEdge === "right" ? {right: true} : {bottom: true};
		this.interactable = interact(this.host)
			.resizable({
				edges,
				listeners: {
					start: (e) => this.start(e),
					move: (e) => this.move(e),
					end: (e) => this.end(e)
				}
			})
			.actionChecker((pointer, event, action) => this.handleOf(event) ? {name: "resize", edges} : null)
			.styleCursor(false);
	}

	hostDisconnected()
	{
		this.host.removeEventListener("pointerdown", this.handlePointerDown, true);
		this.host.removeEventListener("click", this.handleClick, true);
		this.cancel();
		this.restoreDraggable();
		this.interactable?.unset();
		this.interactable = null;
	}

	/**
	 * The event whose resize handle a DOM event happened on, if it may be resized now
	 */
	private handleOf(event : Event) : CalendarEvent | null
	{
		if(this.host.readonly || this.host.disabled || this.host.list)
		{
			return null;
		}
		const path = event?.composedPath?.() ?? [];
		if(!(<HTMLElement>path[0])?.classList?.contains("event__resize"))
		{
			return null;
		}
		const calendarEvent = <CalendarEvent>path.find(n => (<HTMLElement>n).localName === "calendar-event");
		if(!calendarEvent || !calendarEvent.resizable || calendarEvent.readonly || calendarEvent.loading ||
			calendarEvent.classList.contains("rowNoEdit") || !calendarEvent.value)
		{
			return null;
		}
		return calendarEvent;
	}

	private columnOf(calendarEvent : CalendarEvent, path : EventTarget[]) : CalendarPlace | null
	{
		return <CalendarPlace>path.slice(path.indexOf(calendarEvent)).find(n => PLACE_TAGS.includes((<HTMLElement>n).localName)) ?? null;
	}

	private handlePointerDown(event : PointerEvent)
	{
		const calendarEvent = this.handleOf(event);
		if(calendarEvent)
		{
			this.restoreDraggable();
			this.pressed = calendarEvent;
			calendarEvent.draggable = false;
			window.addEventListener("pointerup", this.handlePointerUp, true);
			window.addEventListener("pointercancel", this.handlePointerUp, true);
		}
	}

	private handlePointerUp()
	{
		if(!this.resize)
		{
			this.restoreDraggable();
		}
	}

	private restoreDraggable()
	{
		window.removeEventListener("pointerup", this.handlePointerUp, true);
		window.removeEventListener("pointercancel", this.handlePointerUp, true);
		const pressed = this.pressed;
		this.pressed = null;
		if(pressed)
		{
			pressed.draggable = !!pressed.actionHost && !pressed.readonly;
		}
	}

	private start(e : any)
	{
		const path = e.composedPath?.() ?? e.target?.composedPath?.() ?? [];
		const calendarEvent = this.pressed ?? this.handleOf(e);
		const column = calendarEvent ? this.columnOf(calendarEvent, calendarEvent.isConnected ? this.pathOf(calendarEvent) : path) : null;
		if(!calendarEvent || !column)
		{
			e.interaction?.stop();
			return;
		}
		const start = parseFloat(calendarEvent.style.getPropertyValue("--start")) || 0;
		const end = parseFloat(calendarEvent.style.getPropertyValue("--resize-end")) ||
			parseFloat(calendarEvent.style.getPropertyValue("--end")) || start;
		this.resize = {
			event: calendarEvent,
			column,
			record: {...calendarEvent.value},
			start,
			end,
			originalEnd: end,
			interaction: e.interaction
		};
		calendarEvent.resizing = true;
		// Its tooltip would cover the end being dragged
		this.host.egw()?.tooltipCancel?.();
		window.addEventListener("keydown", this.handleKey, true);
		this.move(e);
	}

	/** The event's ancestors up to the view, as a composed path */
	private pathOf(element : HTMLElement) : EventTarget[]
	{
		const path : EventTarget[] = [];
		let node : Node = element;
		while(node && node !== this.host)
		{
			path.push(node);
			node = node.parentNode instanceof ShadowRoot ? node.parentNode.host : node.parentNode;
		}
		return path;
	}

	/**
	 * The end at the pointer: the nearest slot boundary, at least one slot after the start and not
	 * after the end of the day (the planner row)
	 */
	private endAt(clientX : number, clientY : number) : number | null
	{
		const resize = this.resize;
		const minute = resize?.column.minuteAt(clientY, clientX);
		if(minute === null || minute === undefined)
		{
			return null;
		}
		const granularity = this.host.granularity || 30;
		return Math.min(Math.max(Math.round(minute / granularity) * granularity, resize.start + granularity), placeMinutes(resize.column));
	}

	private move(e : any)
	{
		const resize = this.resize;
		const end = resize ? this.endAt(e.clientX ?? e.client?.x, e.clientY ?? e.client?.y) : null;
		if(!resize || end === null)
		{
			return;
		}
		resize.end = end;
		showResizeEnd(resize.column, resize.event, end);
		const label = this.host.timeLabel(resize.start, resize.column) + " - " + this.host.timeLabel(end, resize.column);
		// The event shows it in place of its own time
		resize.event.style.setProperty("--resize-label", JSON.stringify(label));
		this.host.setMarker(resize.column, {start: resize.start, end, wholeDay: false, kind: "resize", label});
	}

	private end(e : any)
	{
		const resize = this.resize;
		this.resize = null;
		window.removeEventListener("keydown", this.handleKey, true);
		this.restoreDraggable();
		if(!resize)
		{
			return;
		}
		resize.event.resizing = false;
		resize.event.style.removeProperty("--resize-label");
		this.host.setMarker(null, null);
		this.ignoreClickUntil = Date.now() + CLICK_AFTER_MS;
		if(resize.end === resize.originalEnd)
		{
			this.restore(resize);
			return;
		}
		const calendarEvent = resize.event;
		const day = resize.column.date.getTime();
		const start = toEventDate(resize.record.start);
		const end = new Date(day + resize.end * 60000);
		calendarEvent.recurPrompt((button) =>
		{
			if(button === "cancel" || !button)
			{
				this.restore(resize);
				return;
			}
			const detail : CalendarEventChangeDetail = {
				event: calendarEvent,
				action: "resize",
				value: resize.record,
				start,
				end,
				duration: Math.round((end.getTime() - start.getTime()) / 1000),
				wholeDay: false,
				date: new Date(day),
				sourceOwner: [...resize.column.owner],
				targetOwner: [...resize.column.owner],
				button: String(button)
			};
			dispatchEventChange(this.host, detail, {cancelled: () => this.restore(resize)});
		});
	}

	/** Show the event as it was */
	private restore(resize : Resize)
	{
		showResizeEnd(resize.column, resize.event, null);
	}

	/**
	 * Stop a resize in progress without a change
	 */
	cancel()
	{
		const resize = this.resize;
		this.resize = null;
		window.removeEventListener("keydown", this.handleKey, true);
		if(!resize)
		{
			return;
		}
		resize.event.resizing = false;
		resize.event.style.removeProperty("--resize-label");
		this.restore(resize);
		this.host.setMarker(null, null);
		this.ignoreClickUntil = Date.now() + CLICK_AFTER_MS;
		try
		{
			resize.interaction?.stop();
		}
		catch(e)
		{
			// Already stopped
		}
	}

	private handleKey(event : KeyboardEvent)
	{
		if(event.key === "Escape" && this.resize)
		{
			event.stopPropagation();
			this.cancel();
		}
	}

	/** The click ending a resize does not open the event */
	private handleClick(event : MouseEvent)
	{
		if(Date.now() < this.ignoreClickUntil)
		{
			this.ignoreClickUntil = 0;
			event.stopImmediatePropagation();
			event.preventDefault();
		}
	}
}
