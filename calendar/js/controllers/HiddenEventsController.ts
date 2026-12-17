/*
 * EGroupware calendar: which events are out of view in a scroll container
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import type {ReactiveController, ReactiveControllerHost} from "lit";

/** Where an event out of view is: above (`before`) or below (`after`) the visible part */
export type HiddenSide = "before" | "after";

/** Told when an element goes out of view (with the side) or comes back into view (null) */
export type HiddenCallback = (side : HiddenSide | null, element : Element) => void;

export interface HiddenEventsOptions
{
	/**
	 * The scroll container, or the box that clips the events.  Called after every update of the
	 * host; when it returns another element than before, the observer is made anew.
	 */
	root : () => Element | null | undefined;
	/**
	 * Margin of the root as IntersectionObserver takes it, eg. "-2em 0px 0px 0px" when a sticky
	 * header covers the top of the root.  Called with root() after every update of the host, so
	 * it must not measure anything; a changed value makes the observer anew.  Null while the
	 * margin is not known yet: nothing is observed until it is (call update() then).  Default: no
	 * margin.
	 */
	rootMargin? : () => string | null;
	/**
	 * True: an element counts as visible only when it is entirely inside the root (less the
	 * margin); a partly visible one is out of view, on the side it is cut.  Default: partly
	 * visible counts as visible.
	 */
	whole? : boolean;
}

/**
 * Reports which elements (events) are completely out of the visible part of one scroll
 * container, and on which side.
 *
 * One IntersectionObserver per controller, ie. per scroll container.  Elements are added with
 * observe() together with a callback, which is called when the element goes completely out of
 * view and when it comes back; an element that is partly visible counts as visible (with the option
 * `whole`: as out of view).  Nothing has
 * to be checked on scrolling or resizing: the observer reports changes by itself.
 *
 * All elements and the observer are let go when the host is disconnected; whoever added
 * elements adds them again when connected again.
 */
export class HiddenEventsController implements ReactiveController
{
	private host : ReactiveControllerHost;
	private options : HiddenEventsOptions;
	private observer : IntersectionObserver | null = null;
	private root : Element | null = null;
	private margin = "";
	private callbacks = new Map<Element, HiddenCallback>();
	private sides = new Map<Element, HiddenSide | null>();

	constructor(host : ReactiveControllerHost, options : HiddenEventsOptions)
	{
		this.host = host;
		this.options = options;
		host.addController(this);
	}

	hostConnected()
	{
		this.update();
	}

	hostUpdated()
	{
		this.update();
	}

	hostDisconnected()
	{
		this.observer?.disconnect();
		this.observer = null;
		this.root = null;
		this.callbacks.clear();
		this.sides.clear();
	}

	/**
	 * Report when an element goes out of view and comes back
	 */
	observe(element : Element, callback : HiddenCallback)
	{
		if(!element)
		{
			return;
		}
		const known = this.callbacks.has(element);
		this.callbacks.set(element, callback);
		if(!known)
		{
			this.observer?.observe(element);
		}
	}

	/**
	 * Stop reporting on an element
	 */
	unobserve(element : Element)
	{
		if(this.callbacks.delete(element))
		{
			this.sides.delete(element);
			this.observer?.unobserve(element);
		}
	}

	/**
	 * Where an element is out of view, as last reported; null when it is (partly) visible or not
	 * reported yet
	 */
	sideOf(element : Element) : HiddenSide | null
	{
		return this.sides.get(element) ?? null;
	}

	/** Number of elements observed */
	get size() : number
	{
		return this.callbacks.size;
	}

	/**
	 * Make the observer anew when root or margin changed; called after every update of the host,
	 * and by the host when the margin it gives changed without an update
	 */
	update()
	{
		let root = this.options.root() ?? null;
		let margin = "";
		if(root && this.options.rootMargin)
		{
			const wanted = this.options.rootMargin();
			if(wanted === null)
			{
				// Not known yet: as without a root
				root = null;
			}
			else
			{
				margin = wanted;
			}
		}
		if(root === this.root && margin === this.margin && (this.observer || !root))
		{
			return;
		}
		this.observer?.disconnect();
		this.observer = null;
		this.root = root;
		this.margin = margin;
		// The sides last reported are kept: the new observer's first report is compared with them
		if(!root)
		{
			return;
		}
		this.observer = new IntersectionObserver(entries => this.changed(entries), {
			root,
			rootMargin: margin || "0px",
			threshold: this.options.whole ? 1 : 0
		});
		this.callbacks.forEach((callback, element) => this.observer.observe(element));
	}

	private changed(entries : IntersectionObserverEntry[])
	{
		for(const entry of entries)
		{
			const callback = this.callbacks.get(entry.target);
			if(!callback)
			{
				continue;
			}
			let side : HiddenSide | null = null;
			// An element without a box (not displayed) is not out of view, it is not there
			const box = entry.boundingClientRect;
			const out = this.options.whole ? entry.intersectionRatio < 1 : !entry.isIntersecting;
			if(out && entry.rootBounds && (box.width > 0 || box.height > 0))
			{
				side = box.top < entry.rootBounds.top ? "before" : "after";
			}
			if((this.sides.get(entry.target) ?? null) === side)
			{
				continue;
			}
			this.sides.set(entry.target, side);
			callback(side, entry.target);
		}
	}
}
