/*
 * EGroupware calendar: the actions (context menu) of a view's events, handled by the view
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import type {ReactiveController, ReactiveControllerHost} from "lit";
// egw_action first: it loads the action classes in the order they need
import {egw_getActionManager, egw_getObjectManager} from "../../../api/js/egw_action/egw_action";
import {EgwActionObject} from "../../../api/js/egw_action/EgwActionObject";
import type {EgwActionObjectInterface} from "../../../api/js/egw_action/EgwActionObjectInterface";
import {egwSetBit} from "../../../api/js/egw_action/egw_action_common";
import {
	EGW_AO_EXEC_SELECTED,
	EGW_AO_EXEC_THIS,
	EGW_AO_FLAG_IS_CONTAINER,
	EGW_AO_STATE_VISIBLE
} from "../../../api/js/egw_action/egw_action_constants";
import type {CalendarEvent, CalendarEventActionHost} from "../CalendarEvent/CalendarEvent";

/** What the controller needs from the view it works for */
export interface CalendarActionHostElement extends ReactiveControllerHost, HTMLElement
{
	readonly : boolean;
	egw() : any;
	getInstanceManager() : any;
	getParent() : any;
	/** The place (time slot, all-day area, day) at a point of the view, null outside of one */
	slotAt?(clientX : number, clientY : number) : any;
}

/** Touch held this long (ms) without moving opens the context menu; as in the lists (nextmatch) */
const LONG_PRESS_MS = 550;
/** Moving further than this (px) is no long press; as in the lists (nextmatch) */
const LONG_PRESS_MOVE = 8;

/**
 * Interface of an object of the view itself: its node is the view (or an element of it), its
 * widget the view, and the view resolves the real target of a DOM event (findActionTarget()), so
 * the events' objects bind nothing.
 */
export class CalendarContainerAOI implements EgwActionObjectInterface
{
	_state = EGW_AO_STATE_VISIBLE;
	handlers = {} as any;
	stateChangeCallback : Function = null;
	stateChangeContext : any = null;
	reconnectActionsCallback : Function = null;
	reconnectActionsContext : any = null;

	constructor(private node : HTMLElement, private widget : HTMLElement = node)
	{
	}

	setStateChangeCallback(_callback : Function, _context : any)
	{
		this.stateChangeCallback = _callback;
		this.stateChangeContext = _context;
	}

	setReconnectActionsCallback(_callback : Function, _context : any)
	{
		this.reconnectActionsCallback = _callback;
		this.reconnectActionsContext = _context;
	}

	reconnectActions()
	{
		this.reconnectActionsCallback?.call(this.reconnectActionsContext);
	}

	updateState(_stateBit : number, _set : boolean, _shiftState : boolean)
	{
		const state = egwSetBit(this._state, _stateBit, _set);
		this._state = this.stateChangeCallback ? this.stateChangeCallback.call(this.stateChangeContext, state, _stateBit, _shiftState) : state;
	}

	getDOMNode() : HTMLElement
	{
		return this.node;
	}

	getWidget() : HTMLElement
	{
		return this.widget;
	}

	setState(_state : number)
	{
		this._state = _state;
	}

	getState() : number
	{
		return this._state;
	}

	triggerEvent(_event : any, _data? : any) : boolean
	{
		return false;
	}

	makeVisible()
	{
	}
}

/**
 * An object of the view (its container, and the object of the menu on empty space).  It registers
 * no action implementation of its own: the context menu is opened by the controller, and drag and
 * drop is registered by an object of its own (see CalendarDropController), so nothing binds the
 * view twice.
 */
class CalendarContainerObject extends EgwActionObject
{
	registerActions()
	{
	}
}

let containerCount = 0;

/**
 * The action host of a calendar view: one action object for the whole view, and the context menu
 * of its events.
 *
 * The view's container object is created under the application's object manager (inside the
 * template instance's object, when there is one), with the id of the view, and uses the action
 * manager of the view or of its nearest ancestor that has actions, else the application's.  Its
 * node is the view, which resolves DOM events to the event they happened on (findActionTarget()).
 * An event creates its own action object only when it is acted on (CalendarEvent.ensureActionObject()),
 * so nothing is linked when the view is rendered.
 *
 * The controller opens the context menu: on `contextmenu` (right click, the menu key) and on a
 * touch held still, for the event the DOM event happened on.  On empty space of a day (the view's
 * slotAt() finds a place there) it opens the menu of an object of the view's own, linked to the
 * menu actions the events have: the actions decide themselves whether they apply without an event
 * (eg. "Add" at the time clicked).  Events that are read-only, or a read-only view, get no
 * menu.
 *
 * Everything (container object, the events' objects in it, listeners) is released when the view
 * is disconnected.
 */
export class CalendarActionController implements ReactiveController, CalendarEventActionHost
{
	private host : CalendarActionHostElement;
	private container : EgwActionObject | null = null;
	private fallbackId = "calendar_view_" + (++containerCount);
	private longPress : { timer : number, x : number, y : number, event : PointerEvent } | null = null;
	/** Objects in the container that are not events, kept when the actions are linked anew */
	private kept = new Set<EgwActionObject>();
	/** Object of the menu on empty space, made when that menu is first opened */
	private emptyObject : EgwActionObject | null = null;
	/** Called when the container was made anew or its actions linked anew */
	private changeListeners = new Set<() => void>();

	constructor(host : CalendarActionHostElement)
	{
		this.host = host;
		host.addController(this);
	}

	hostConnected()
	{
		this.host.addEventListener("contextmenu", this.handleContextMenu);
		this.host.addEventListener("pointerdown", this.handlePointerDown);
	}

	hostDisconnected()
	{
		this.host.removeEventListener("contextmenu", this.handleContextMenu);
		this.host.removeEventListener("pointerdown", this.handlePointerDown);
		this.cancelLongPress();
		this.release();
	}

	/**
	 * The view's container object, which the events' action objects are created in
	 */
	get objectManager() : EgwActionObject
	{
		return this.ensureContainer();
	}

	/**
	 * Ids of the actions an event is linked to: the first level actions of the container's action
	 * manager
	 */
	actionLinks(event : CalendarEvent) : string[]
	{
		const manager = this.ensureContainer()?.manager;
		return (manager?.children ?? []).map(action => action.id);
	}

	/**
	 * The actions changed: link the container and the events' objects anew, with the action
	 * manager found now
	 */
	relink()
	{
		if(!this.container)
		{
			return;
		}
		const manager = this.findActionManager();
		if(manager !== this.container.manager)
		{
			this.release();
			this.ensureContainer();
			this.changeListeners.forEach(callback => callback());
			return;
		}
		this.container.unregisterActions();
		this.container.updateActionLinks([]);
		for(const child of [...this.container.children])
		{
			if(this.kept.has(child))
			{
				continue;
			}
			const node = child.iface?.getDOMNode?.() as CalendarEvent;
			if(node?.isConnected && typeof node.ensureActionObject === "function")
			{
				node.ensureActionObject();
			}
			else
			{
				child.remove();
			}
		}
		this.changeListeners.forEach(callback => callback());
	}

	/**
	 * Add an object of the view's own (not an event) to the container; it is kept when the
	 * actions are linked anew, and removed with the container
	 */
	insertObject(object : EgwActionObject) : EgwActionObject
	{
		const container = this.ensureContainer();
		this.kept.add(object);
		return container.insertObject(false, object);
	}

	/**
	 * Take an object added with insertObject() out of the container again
	 */
	removeObject(object : EgwActionObject)
	{
		this.kept.delete(object);
		if(object.parent?.children.includes(object))
		{
			object.unregisterActions();
			object.remove();
		}
	}

	/**
	 * Call back when the container is made anew (another action manager) or its actions are linked
	 * anew, so objects added with insertObject() can be checked
	 *
	 * @return a function that removes the callback
	 */
	onChange(callback : () => void) : () => void
	{
		this.changeListeners.add(callback);
		return () => this.changeListeners.delete(callback);
	}

	/**
	 * The event a DOM event happened on, and its action object (created now if needed)
	 *
	 * Used by the action implementations (through the view) to find the real target of a DOM
	 * event the view received.
	 */
	findActionTarget(event : Event) : { target : HTMLElement | null, action : EgwActionObject | null }
	{
		const target = this.eventIn(event);
		const action = target && !target.readonly && !target.hidden && !this.host.readonly ? target.ensureActionObject() : null;
		return {target: action ? target : null, action};
	}

	/**
	 * Open the context menu for the event the DOM event happened on, or for the view when it
	 * happened on empty space of a day
	 *
	 * @return true when a menu was opened
	 */
	openContextMenu(event : MouseEvent | PointerEvent) : boolean
	{
		const {target, action} = this.findActionTarget(event);
		if(!action)
		{
			return this.openEmptyMenu(event);
		}
		const rect = target.getBoundingClientRect();
		const x = typeof event.clientX === "number" && (event.clientX || event.clientY) ? event.clientX : rect.left + rect.width / 2;
		const y = typeof event.clientY === "number" && (event.clientX || event.clientY) ? event.clientY : rect.top + rect.height / 2;
		const doc = target.ownerDocument;
		return !!action.executeActionImplementation({
			event,
			posx: x + (doc.defaultView?.scrollX ?? 0),
			posy: y + (doc.defaultView?.scrollY ?? 0),
			target,
			innerText: this.shownText(target)
		}, "popup", EGW_AO_EXEC_SELECTED);
	}

	/**
	 * The text an event shows (time and title, as rendered), for "Copy ..." of the menu; its
	 * accessible name when it shows none
	 */
	private shownText(target : HTMLElement) : string
	{
		const shown = Array.from(target.shadowRoot?.children ?? [])
			.map(child => (<HTMLElement>child).innerText ?? "").join(" ").replace(/\s+/g, " ").trim();
		return shown || target.getAttribute("aria-label") || target.textContent || "";
	}

	/**
	 * Open the menu of empty space of a day, for a DOM event there.  Its object is one of the
	 * view's own in the container (the container itself takes no part in a menu), its widget the
	 * view; the actions get the DOM event in the menu context, to find the place from (slotAt()).
	 * It offers the view's menu actions, or only those the view names in `emptyMenuActions`.
	 */
	private openEmptyMenu(event : MouseEvent | PointerEvent) : boolean
	{
		if(this.host.readonly || typeof this.host.slotAt !== "function" || !(event.clientX || event.clientY) ||
			this.eventIn(event) || !this.host.slotAt(event.clientX, event.clientY))
		{
			return false;
		}
		const container = this.ensureContainer();
		if(!this.emptyObject || this.emptyObject.parent !== container || !container.children.includes(this.emptyObject))
		{
			this.emptyObject = this.insertObject(new CalendarContainerObject(
				container.id + ":empty", container, new CalendarContainerAOI(this.host), container.manager
			));
		}
		// Menu entries only: with drag actions the menu would offer to copy the empty space
		const only : string[] | undefined = (<any>this.host).emptyMenuActions;
		this.emptyObject.updateActionLinks((container.manager?.children ?? [])
			.filter(action => action.type === "popup" && (!only || only.includes(action.id)))
			.map(action => action.id));
		const doc = this.host.ownerDocument;
		// Only the empty space: an event selected before is not what this menu is for
		container.getContainerRoot().setAllSelected(false);
		return !!this.emptyObject.executeActionImplementation({
			event,
			posx: event.clientX + (doc.defaultView?.scrollX ?? 0),
			posy: event.clientY + (doc.defaultView?.scrollY ?? 0),
			target: this.host,
			innerText: ""
		}, "popup", EGW_AO_EXEC_THIS);
	}

	/**
	 * The event of this view a DOM event happened on (a read-only or hidden one too): the first
	 * event in its path before the view, null when there is none
	 */
	private eventIn(event : Event) : CalendarEvent | null
	{
		for(const node of event.composedPath?.() ?? [])
		{
			if(node === this.host)
			{
				return null;
			}
			if(node instanceof HTMLElement && node.localName === "calendar-event")
			{
				return node as CalendarEvent;
			}
		}
		return null;
	}

	private handleContextMenu = (event : MouseEvent) =>
	{
		if(event.ctrlKey)
		{
			// Ctrl + right click: the browser's own menu
			return;
		}
		if(this.openContextMenu(event))
		{
			event.preventDefault();
			event.stopPropagation();
		}
	};

	private handlePointerDown = (event : PointerEvent) =>
	{
		this.cancelLongPress();
		const calendarEvent = event.pointerType === "touch" ? this.eventIn(event) : null;
		if(!calendarEvent || calendarEvent.readonly || calendarEvent.hidden)
		{
			return;
		}
		const timer = window.setTimeout(() =>
		{
			const pressed = this.longPress?.event;
			this.cancelLongPress();
			if(pressed)
			{
				this.openContextMenu(pressed);
			}
		}, LONG_PRESS_MS);
		this.longPress = {timer, x: event.clientX, y: event.clientY, event};
		this.host.addEventListener("pointerup", this.cancelLongPress);
		this.host.addEventListener("pointercancel", this.cancelLongPress);
		this.host.addEventListener("pointermove", this.handlePointerMove);
	};

	private handlePointerMove = (event : PointerEvent) =>
	{
		if(this.longPress && Math.hypot(event.clientX - this.longPress.x, event.clientY - this.longPress.y) > LONG_PRESS_MOVE)
		{
			this.cancelLongPress();
		}
	};

	private cancelLongPress = () =>
	{
		if(this.longPress)
		{
			window.clearTimeout(this.longPress.timer);
			this.longPress = null;
		}
		this.host.removeEventListener("pointerup", this.cancelLongPress);
		this.host.removeEventListener("pointercancel", this.cancelLongPress);
		this.host.removeEventListener("pointermove", this.handlePointerMove);
	};

	/**
	 * The action manager: the view's or its nearest ancestor's (Et2Widget `actions`), else the
	 * application's
	 */
	private findActionManager()
	{
		let widget : any = this.host;
		while(widget)
		{
			if(widget._actionManager)
			{
				return widget._actionManager;
			}
			widget = typeof widget.getParent === "function" ? widget.getParent() : null;
		}
		return egw_getActionManager(this.appName(), true, 1);
	}

	private appName() : string
	{
		return this.host.getInstanceManager?.()?.app || this.host.egw?.()?.app_name?.() || "calendar";
	}

	private ensureContainer() : EgwActionObject
	{
		const id = this.host.id || this.fallbackId;
		if(this.container && this.container.id === id && this.container.parent?.children.includes(this.container))
		{
			return this.container;
		}
		this.release();

		let parent = egw_getObjectManager(this.appName(), true, 1);
		const uid = this.host.getInstanceManager?.()?.uniqueId;
		if(uid)
		{
			parent = parent.getObjectById(uid, 1) || parent;
		}
		const existing = parent.getObjectById(id, 1);
		if(existing && existing !== parent && existing.iface?.getDOMNode?.() !== this.host)
		{
			// A view of the same id that is gone
			existing.remove();
		}
		const manager = this.findActionManager();
		this.container = parent.insertObject(false, new CalendarContainerObject(
			id, parent, new CalendarContainerAOI(this.host), manager, EGW_AO_FLAG_IS_CONTAINER
		));
		this.container.updateActionLinks([]);
		return this.container;
	}

	/**
	 * The action manager the view's container uses
	 */
	get actionManager()
	{
		return this.ensureContainer()?.manager ?? null;
	}

	/**
	 * Remove the container object and the objects in it
	 */
	private release()
	{
		const container = this.container;
		this.container = null;
		if(!container)
		{
			return;
		}
		for(const object of this.kept)
		{
			object.unregisterActions();
		}
		this.kept.clear();
		container.unregisterActions();
		container.remove();
	}
}
