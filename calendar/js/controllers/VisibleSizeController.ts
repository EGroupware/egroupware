/*
 * EGroupware calendar: reports when a view has a real size, and when it changes
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import type {ReactiveController, ReactiveControllerHost} from "lit";

/** Width and height of an element's border box, in px */
export interface VisibleSize
{
	width : number;
	height : number;
}

export interface VisibleSizeOptions
{
	/**
	 * The element whose size decides whether the host is visible.  Called after every update of
	 * the host, so it may return an element of the host's shadow root that is not rendered yet.
	 * Default: the host.
	 */
	target? : () => Element | null | undefined;
	/**
	 * Called when the target has a real size (not 0 in either direction) and it, or one of the
	 * elements added with observe(), changed size; also once when the target gets a real size
	 * after having none (eg. its tab is shown).  Never called while the target has no size.
	 *
	 * @param size size of the target
	 * @param entries the observer entries of this round, for the target and the other elements
	 */
	callback? : (size : VisibleSize, entries : ResizeObserverEntry[]) => void;
}

/**
 * Tells its host when it has a real size, and when that size or the size of other elements
 * changes.
 *
 * One ResizeObserver watches the target and any other element added with observe().  An element
 * that is not displayed (a hidden tab, a disabled row) reports a size of 0; while the target's
 * size is 0 the host is "not visible": `visible` is false and the callback is not called, so the
 * host does no layout work it would have to redo.  Work that has to wait for a real size awaits
 * whenVisible().
 *
 * The callback is called in the frame after the sizes changed, once for all changes until then:
 * what it changes in the layout is then measured in the next round, instead of being reported as
 * a resize loop.
 *
 * Everything is released when the host is disconnected.  Promises of whenVisible() that are
 * still waiting then stay waiting, and are kept until the host is visible after being connected
 * again.
 */
export class VisibleSizeController implements ReactiveController
{
	/** The target had a real size when it was last measured */
	visible = false;
	/** Last measured size of the target */
	width = 0;
	height = 0;

	private host : ReactiveControllerHost & Element;
	private options : VisibleSizeOptions;
	private observer : ResizeObserver | null = null;
	private target : Element | null = null;
	/** Elements added with observe(), kept so they are observed again after a reconnect */
	private others = new Set<Element>();
	private sizes = new WeakMap<Element, VisibleSize>();
	private waiting : (() => void)[] = [];
	/** Entries collected for the next callback */
	private pending : ResizeObserverEntry[] = [];
	private scheduled : number | null = null;
	private scheduledByTimeout = false;

	constructor(host : ReactiveControllerHost & Element, options : VisibleSizeOptions = {})
	{
		this.host = host;
		this.options = options;
		host.addController(this);
	}

	hostConnected()
	{
		this.observer = new ResizeObserver(entries => this.resized(entries));
		this.bindTarget();
		this.others.forEach(element => this.observer.observe(element));
	}

	hostUpdated()
	{
		this.bindTarget();
	}

	hostDisconnected()
	{
		this.observer?.disconnect();
		this.observer = null;
		this.cancel();
		this.target = null;
		this.visible = false;
	}

	/**
	 * Also watch the size of another element (eg. a header whose height changes the layout)
	 */
	observe(element : Element)
	{
		if(!element || this.others.has(element))
		{
			return;
		}
		this.others.add(element);
		this.observer?.observe(element);
	}

	/**
	 * Stop watching an element added with observe()
	 */
	unobserve(element : Element)
	{
		if(!this.others.delete(element))
		{
			return;
		}
		if(element !== this.target)
		{
			this.observer?.unobserve(element);
		}
	}

	/**
	 * The elements added with observe()
	 */
	get observed() : Element[]
	{
		return [...this.others];
	}

	/**
	 * Last size measured of the target or an element added with observe(), undefined before the
	 * first measurement
	 */
	sizeOf(element : Element) : VisibleSize | undefined
	{
		return this.sizes.get(element);
	}

	/**
	 * Resolves once the target has a real size: at once when it has one now
	 */
	whenVisible() : Promise<void>
	{
		if(this.visible)
		{
			return Promise.resolve();
		}
		return new Promise(resolve => this.waiting.push(resolve));
	}

	private bindTarget()
	{
		const target = (this.options.target ? this.options.target() : this.host) ?? null;
		if(target === this.target || !this.observer)
		{
			return;
		}
		if(this.target && !this.others.has(this.target))
		{
			this.observer.unobserve(this.target);
		}
		this.target = target;
		if(target)
		{
			this.observer.observe(target);
		}
	}

	private resized(entries : ResizeObserverEntry[])
	{
		for(const entry of entries)
		{
			const box = entry.borderBoxSize?.[0];
			this.sizes.set(entry.target, {
				width: box ? box.inlineSize : entry.contentRect.width,
				height: box ? box.blockSize : entry.contentRect.height
			});
		}
		const size = this.target ? this.sizes.get(this.target) : undefined;
		if(size)
		{
			this.width = size.width;
			this.height = size.height;
		}
		this.visible = !!this.target?.isConnected && this.width > 0 && this.height > 0;
		if(!this.visible)
		{
			return;
		}
		const waiting = this.waiting;
		this.waiting = [];
		waiting.forEach(resolve => resolve());
		if(this.options.callback)
		{
			this.pending.push(...entries);
			this.schedule();
		}
	}

	/**
	 * Call the callback in the next frame (a timeout in a hidden document, which has no frames)
	 */
	private schedule()
	{
		if(this.scheduled !== null)
		{
			return;
		}
		const run = () =>
		{
			this.scheduled = null;
			const entries = this.pending;
			this.pending = [];
			if(this.visible && this.observer)
			{
				this.options.callback({width: this.width, height: this.height}, entries);
			}
		};
		this.scheduledByTimeout = document.visibilityState === "hidden";
		this.scheduled = this.scheduledByTimeout ? window.setTimeout(run) : window.requestAnimationFrame(run);
	}

	private cancel()
	{
		if(this.scheduled !== null)
		{
			this.scheduledByTimeout ? window.clearTimeout(this.scheduled) : window.cancelAnimationFrame(this.scheduled);
			this.scheduled = null;
		}
		this.pending = [];
	}
}
