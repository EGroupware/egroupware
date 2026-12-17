/*
 * EGroupware calendar: reordering a view's columns or rows by dragging them, with SortableJS
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import type {ReactiveController, ReactiveControllerHost} from "lit";
import Sortable from "sortablejs/modular/sortable.complete.esm.js";

/** What the controller is told by its host */
export interface SortableOptions
{
	/** The element whose children are sorted; inside the host's shadow root (not the root itself) */
	element : () => HTMLElement | null;
	/** Selector of the children that can be dragged */
	draggable : string;
	/** Selector of the part to drag them by; may be inside the children's shadow roots */
	handle : string;
	/** Main direction of the list */
	direction : "horizontal" | "vertical";
	/** Whether sorting is possible now; checked after every update of the host */
	enabled : () => boolean;
	/** The dragged child passed another one: the elements in their order while dragging */
	moved? : (items : HTMLElement[]) => void;
	/**
	 * A child was dropped at another place.  The elements are back in their order before the drag
	 * (the host renders them in the new order once its data says so).
	 */
	sorted : (items : HTMLElement[], oldIndex : number, newIndex : number) => void;
}

/**
 * Lets the user reorder the children of an element of the host by dragging them by a handle
 *
 * SortableJS moves the dragged element in the DOM while dragging.  When it is dropped the element
 * is put back where it was, so the DOM stays in the order the host rendered, and the host is told
 * the new order; changing the order is up to whoever owns the data.
 *
 * A drag of a child (a native drag) never reaches the host's other drag and drop handling: the
 * `dragstart` stops at the sorted element.
 *
 * Sortable is set up while `enabled()` says so, after an update of the host, and destroyed when
 * it no longer does or the host is disconnected.
 */
export class SortableController implements ReactiveController
{
	private host : ReactiveControllerHost & HTMLElement;
	private options : SortableOptions;
	private sortable : Sortable | null = null;
	private element : HTMLElement | null = null;
	/** The element after the dragged one when the drag started, to put it back */
	private nextSibling : Node | null = null;

	constructor(host : ReactiveControllerHost & HTMLElement, options : SortableOptions)
	{
		this.host = host;
		this.options = options;
		host.addController(this);
		this.handleDragStart = this.handleDragStart.bind(this);
	}

	/** Sortable is set up */
	get active() : boolean
	{
		return !!this.sortable;
	}

	hostUpdated()
	{
		const element = this.host.isConnected && this.options.enabled() ? this.options.element() : null;
		if(element === this.element)
		{
			return;
		}
		this.destroy();
		if(element)
		{
			this.create(element);
		}
	}

	hostDisconnected()
	{
		this.destroy();
	}

	private create(element : HTMLElement)
	{
		this.element = element;
		element.addEventListener("dragstart", this.handleDragStart);
		this.sortable = Sortable.create(element, {
			draggable: this.options.draggable,
			handle: this.options.handle,
			direction: this.options.direction,
			animation: 100,
			ghostClass: "calendar-sortable-ghost",
			onStart: (event) =>
			{
				this.nextSibling = event.item.nextSibling;
			},
			onChange: () =>
			{
				this.options.moved?.(this.items());
			},
			onEnd: (event) =>
			{
				const item = event.item;
				const oldIndex = event.oldDraggableIndex;
				const newIndex = event.newDraggableIndex;
				// Back where it was: the host's rendering decides the order
				if(item.parentNode === element)
				{
					element.insertBefore(item, this.nextSibling && this.nextSibling.parentNode === element ? this.nextSibling : null);
				}
				this.nextSibling = null;
				const items = this.items();
				if(typeof oldIndex === "number" && typeof newIndex === "number" && oldIndex !== newIndex)
				{
					this.options.sorted(items, oldIndex, newIndex);
				}
				else
				{
					this.options.moved?.(items);
				}
			}
		});
	}

	private destroy()
	{
		this.element?.removeEventListener("dragstart", this.handleDragStart);
		this.sortable?.destroy();
		this.sortable = null;
		this.element = null;
		this.nextSibling = null;
	}

	/** The sortable children, in DOM order */
	private items() : HTMLElement[]
	{
		return <HTMLElement[]>Array.from(this.element?.children ?? []).filter(child => child.matches(this.options.draggable));
	}

	/**
	 * A child is dragged (not something inside it, eg. an event): keep the drag to the sorting
	 */
	private handleDragStart(event : DragEvent)
	{
		const source = <HTMLElement>event.composedPath()[0];
		if(source?.parentNode === this.element && source.matches?.(this.options.draggable))
		{
			event.stopPropagation();
		}
	}
}
