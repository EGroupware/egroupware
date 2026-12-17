/**
 * The tooltip of an event, built when the pointer first enters the event
 *
 * Nothing is built while the event is only shown: on the first mouseenter the host's content
 * function builds the tooltip, which is then bound with egw.tooltipBind() (it stays open while the
 * pointer moves onto it), and the mouseenter is repeated so it shows for the hover in progress.
 * After a change of the event, invalidate() unbinds it and the next hover builds it again.
 * Devices without hover (mobile) get no tooltip.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import type {ReactiveController, ReactiveControllerHost} from "lit";

/** What the controller needs from its host */
export interface EventTooltipHost extends ReactiveControllerHost, HTMLElement
{
	/** Shown on a mobile device: no tooltip */
	mobile : boolean;
	/** Being dragged: no tooltip meanwhile */
	dragging? : boolean;
	/** Its end is being dragged: no tooltip meanwhile */
	resizing? : boolean;

	egw() : any;
}

export class EventTooltipController implements ReactiveController
{
	private host : EventTooltipHost;
	private content : () => Promise<Node | null>;
	/** The tooltip is bound to the host */
	private bound = false;
	/** Counts builds, so a build that was overtaken by a change is dropped */
	private generation = 0;
	private building = false;
	/** The pointer is over the host */
	private inside = false;

	/**
	 * @param host
	 * @param content builds the tooltip's content; null for an event without a tooltip
	 */
	constructor(host : EventTooltipHost, content : () => Promise<Node | null>)
	{
		this.host = host;
		this.content = content;
		host.addController(this);
	}

	/** The tooltip has been built and bound */
	get isBound() : boolean
	{
		return this.bound;
	}

	hostConnected()
	{
		this.host.addEventListener("mouseenter", this.handleEnter);
		this.host.addEventListener("mouseleave", this.handleLeave);
	}

	hostDisconnected()
	{
		this.host.removeEventListener("mouseenter", this.handleEnter);
		this.host.removeEventListener("mouseleave", this.handleLeave);
		this.invalidate();
		this.inside = false;
	}

	/**
	 * Forget the tooltip: the event changed, the next hover builds it again
	 */
	invalidate()
	{
		this.generation++;
		this.building = false;
		if(this.bound)
		{
			this.host.egw().tooltipUnbind(this.host);
			this.bound = false;
		}
	}

	/**
	 * Take the tooltip away, shown or about to be: the event is being dragged or resized.  The
	 * next hover after that builds it again.
	 */
	hide()
	{
		this.invalidate();
		this.host.egw()?.tooltipCancel?.();
	}

	private handleLeave = () =>
	{
		this.inside = false;
	};

	private handleEnter = async(event : MouseEvent) =>
	{
		this.inside = true;
		if(this.bound || this.building || this.host.mobile || this.host.dragging || this.host.resizing)
		{
			return;
		}
		this.building = true;
		const generation = this.generation;
		let content : Node | null = null;
		try
		{
			content = await this.content();
		}
		finally
		{
			if(generation === this.generation)
			{
				this.building = false;
			}
		}
		if(generation !== this.generation || !this.host.isConnected || !content || this.host.dragging || this.host.resizing)
		{
			return;
		}
		this.host.egw().tooltipBind(this.host, content, true, {hideonhover: false});
		this.bound = true;

		// Show it for the hover that is still going on
		if(this.inside)
		{
			this.host.dispatchEvent(new MouseEvent("mouseenter", {clientX: event.clientX, clientY: event.clientY}));
		}
	};
}
