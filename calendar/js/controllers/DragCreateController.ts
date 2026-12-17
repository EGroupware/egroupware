/*
 * EGroupware calendar: asking for a new event by clicking or dragging on empty time
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import type {ReactiveController} from "lit";
import type {CalendarTimegrid} from "../CalendarTimegrid/CalendarTimegrid";
import type {CalendarSlot} from "../CalendarView/CalendarView";
import type {CalendarDayMarker} from "../CalendarDayColumn/CalendarDayColumn";
import type {CalendarEventCreateDetail} from "../CalendarView/CalendarView";
import {dispatchEventCreate} from "../interactions/calendarDefaultActions";
import {snapPlaceMinute} from "../interactions/placeTime";

/** Pointer movement (px) that makes a press a drag */
const DRAG_DISTANCE = 4;
/** A second press within this time (ms) on the same slot as a new event is not another one */
const REPEAT_MS = 500;

/** Elements of the view a press there never creates an event from */
const NOT_EMPTY = ["calendar-event", "daycol__hidden", "daycol__title", "timegrid__corner", "timegrid__owner", "row__label"];

interface Press
{
	pointerId : number;
	touch : boolean;
	x : number;
	y : number;
	slot : CalendarSlot;
	/** Slot start (minutes) under the pointer now */
	current : number | null;
	dragged : boolean;
}

/**
 * A press on empty time of a time grid (or of a planner row) asks for a new event
 *
 * - A click on a time slot asks for an event starting there, with the user's default length
 *   (preference "defaultlength", 60 minutes when not set).
 * - A click in the all-day area asks for a non-blocking whole-day event of that day.
 * - A click on an empty part of a day shown as a list asks for an event that day at the start of
 *   the working day.
 * - Pressing on a time slot and dragging (mouse or pen) up or down the same day highlights the
 *   range (the marker, with its times); releasing asks for an event of that range, at least one
 *   time slot long.  Escape or a cancelled pointer drops it.
 *
 * Not from an event, the day's title, a "more events" indicator, the week number or the owner's
 * name; not with another than the main button; not when the view is read-only or disabled.  A
 * second press on the same slot right after (a double click) asks for nothing more.  On touch only
 * a tap asks for an event; moving the finger scrolls.
 *
 * Without a press the mouse highlights the slot it is over (marker kind "hover").
 *
 * The time comes from the pointer position and the day column's own geometry
 * (CalendarTimegrid.slotAt()), never from what is under the pointer.  In a planner the slot is a
 * time of a row, its minutes counted from the row's start (CalendarPlanner.slotAt()), and dragging
 * runs along the row; the category of a category row goes with the request.  The request is the
 * view's `et2-event-create`, see CalendarView.
 */
export class DragCreateController implements ReactiveController
{
	private host : CalendarTimegrid;
	private press : Press | null = null;
	private last : { key : string, time : number } | null = null;

	constructor(host : CalendarTimegrid)
	{
		this.host = host;
		host.addController(this);
		this.handlePointerDown = this.handlePointerDown.bind(this);
		this.handlePointerMove = this.handlePointerMove.bind(this);
		this.handlePointerUp = this.handlePointerUp.bind(this);
		this.handlePointerLeave = this.handlePointerLeave.bind(this);
		this.handleReleasedOutside = this.handleReleasedOutside.bind(this);
		this.cancel = this.cancel.bind(this);
		this.handleKey = this.handleKey.bind(this);
	}

	hostConnected()
	{
		this.host.addEventListener("pointerdown", this.handlePointerDown);
		this.host.addEventListener("pointermove", this.handlePointerMove);
		this.host.addEventListener("pointerup", this.handlePointerUp);
		this.host.addEventListener("pointercancel", this.cancel);
		this.host.addEventListener("pointerleave", this.handlePointerLeave);
	}

	hostDisconnected()
	{
		this.host.removeEventListener("pointerdown", this.handlePointerDown);
		this.host.removeEventListener("pointermove", this.handlePointerMove);
		this.host.removeEventListener("pointerup", this.handlePointerUp);
		this.host.removeEventListener("pointercancel", this.cancel);
		this.host.removeEventListener("pointerleave", this.handlePointerLeave);
		this.cancel();
	}

	/** A press is in progress */
	get active() : boolean
	{
		return !!this.press;
	}

	/**
	 * The empty slot a pointer event is on, or null when no event may be asked for there
	 */
	private emptySlot(event : PointerEvent) : CalendarSlot | null
	{
		if(this.host.readonly || this.host.disabled)
		{
			return null;
		}
		for(const node of event.composedPath())
		{
			if(node === this.host)
			{
				break;
			}
			const element = <HTMLElement>node;
			if(element.localName === "calendar-event" || NOT_EMPTY.some(c => element.classList?.contains(c)))
			{
				return null;
			}
		}
		return this.host.slotAt(event.clientX, event.clientY);
	}

	private handlePointerDown(event : PointerEvent)
	{
		this.cancel();
		if(event.button !== 0 || !event.isPrimary)
		{
			return;
		}
		const slot = this.emptySlot(event);
		if(!slot)
		{
			return;
		}
		const touch = event.pointerType === "touch";
		this.press = {
			pointerId: event.pointerId,
			touch,
			x: event.clientX,
			y: event.clientY,
			slot,
			current: slot.minute,
			dragged: false
		};
		if(!touch && slot.minute !== null)
		{
			try
			{
				this.host.setPointerCapture(event.pointerId);
			}
			catch(e)
			{
				// Not an active pointer (eg. a synthetic event): moves still reach the view while over it
			}
		}
		window.addEventListener("keydown", this.handleKey, true);
		window.addEventListener("pointerup", this.handleReleasedOutside, true);
		window.addEventListener("pointercancel", this.handleReleasedOutside, true);
		this.host.setMarker(null, null);
	}

	/**
	 * The pressed pointer was released: outside the view that ends the press without asking for
	 * an event.  A press on a slot without a time (all-day area, list) does not capture the
	 * pointer, so the view itself does not hear of a release outside it.
	 */
	private handleReleasedOutside(event : PointerEvent)
	{
		if(this.press && event.pointerId === this.press.pointerId && !event.composedPath().includes(this.host))
		{
			this.cancel();
		}
	}

	private handlePointerMove(event : PointerEvent)
	{
		const press = this.press;
		if(!press)
		{
			this.hover(event);
			return;
		}
		if(event.pointerId !== press.pointerId)
		{
			return;
		}
		const distance = Math.hypot(event.clientX - press.x, event.clientY - press.y);
		if(press.touch)
		{
			if(distance > 2 * DRAG_DISTANCE)
			{
				// Scrolling
				this.cancel();
			}
			return;
		}
		if(press.slot.minute === null)
		{
			// All-day area and lists: a click only
			return;
		}
		const exact = press.slot.column.minuteAt(event.clientY, event.clientX);
		if(exact === null)
		{
			return;
		}
		const granularity = this.host.granularity;
		const current = snapPlaceMinute(press.slot.column, exact, granularity);
		if(!press.dragged && current === press.slot.minute && distance < DRAG_DISTANCE)
		{
			return;
		}
		press.dragged = true;
		press.current = current;
		const start = Math.min(press.slot.minute, current);
		const end = Math.max(press.slot.minute, current) + granularity;
		this.host.setMarker(press.slot.column, {
			start, end, wholeDay: false, kind: "create",
			label: this.host.timeLabel(start, press.slot.column) + " - " + this.host.timeLabel(end, press.slot.column)
		});
	}

	private handlePointerUp(event : PointerEvent)
	{
		const press = this.press;
		if(!press || event.pointerId !== press.pointerId)
		{
			return;
		}
		this.press = null;
		this.release(press);
		this.host.setMarker(null, null);
		const detail = this.request(press);
		const key = press.slot.column.id + "|" + press.slot.start.getTime() + "|" + press.slot.wholeDay;
		const now = Date.now();
		if(!press.dragged && this.last?.key === key && now - this.last.time < REPEAT_MS)
		{
			// The second click of a double click
			return;
		}
		this.last = {key, time: now};
		dispatchEventCreate(this.host, detail);
	}

	/**
	 * The new event asked for by a press
	 */
	private request(press : Press) : CalendarEventCreateDetail
	{
		const detail = this.requestOf(press);
		if(press.slot.category)
		{
			detail.category = press.slot.category;
		}
		return detail;
	}

	private requestOf(press : Press) : CalendarEventCreateDetail
	{
		const slot = press.slot;
		const day = slot.date.getTime();
		const owner = [...slot.owner];
		if(slot.wholeDay)
		{
			return {
				start: new Date(day),
				end: new Date(day + (23 * 60 + 59) * 60000),
				owner, wholeDay: true, nonBlocking: true, dragged: false
			};
		}
		if(slot.minute === null)
		{
			const start = new Date(day + this.host.workdayStart * 3600000);
			return {
				start,
				end: new Date(start.getTime() + this.defaultLength() * 60000),
				owner, wholeDay: false, dragged: false, dayOnly: true
			};
		}
		if(!press.dragged)
		{
			return {
				start: new Date(slot.start.getTime()),
				end: new Date(slot.start.getTime() + this.defaultLength() * 60000),
				owner, wholeDay: false, dragged: false
			};
		}
		const start = Math.min(slot.minute, press.current);
		const end = Math.max(slot.minute, press.current) + this.host.granularity;
		return {
			start: new Date(day + start * 60000),
			end: new Date(day + end * 60000),
			owner, wholeDay: false, dragged: true
		};
	}

	/** Default length of a new event, in minutes */
	private defaultLength() : number
	{
		return parseInt("" + this.host.egw()?.preference?.("defaultlength", "calendar")) || 60;
	}

	/**
	 * The mouse moved without a press: highlight the empty slot under it
	 */
	private hover(event : PointerEvent)
	{
		if(event.pointerType !== "mouse" || event.buttons || this.host.list)
		{
			return;
		}
		const slot = this.emptySlot(event);
		if(!slot)
		{
			this.clearHover();
			return;
		}
		const marker : CalendarDayMarker = slot.wholeDay ?
										   {start: 0, end: 0, wholeDay: true, kind: "hover"} :
										   {start: slot.minute, end: slot.minute + this.host.granularity, wholeDay: false, kind: "hover"};
		this.host.setMarker(slot.column, marker);
	}

	private clearHover()
	{
		if(this.host.marker?.marker.kind === "hover")
		{
			this.host.setMarker(null, null);
		}
	}

	private handlePointerLeave(event : PointerEvent)
	{
		if(!this.press)
		{
			this.clearHover();
		}
	}

	private handleKey(event : KeyboardEvent)
	{
		if(event.key === "Escape" && this.press)
		{
			event.stopPropagation();
			this.cancel();
		}
	}

	/**
	 * Drop the press in progress, asking for nothing
	 */
	cancel()
	{
		const press = this.press;
		this.press = null;
		window.removeEventListener("keydown", this.handleKey, true);
		window.removeEventListener("pointerup", this.handleReleasedOutside, true);
		window.removeEventListener("pointercancel", this.handleReleasedOutside, true);
		if(press)
		{
			this.release(press);
			this.host.setMarker(null, null);
		}
	}

	private release(press : Press)
	{
		window.removeEventListener("keydown", this.handleKey, true);
		window.removeEventListener("pointerup", this.handleReleasedOutside, true);
		window.removeEventListener("pointercancel", this.handleReleasedOutside, true);
		try
		{
			if(this.host.hasPointerCapture?.(press.pointerId))
			{
				this.host.releasePointerCapture(press.pointerId);
			}
		}
		catch(e)
		{
			// Already released
		}
	}
}
