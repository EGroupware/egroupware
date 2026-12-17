/**
 * Tells an event in a day column how many lines of text it has room for
 *
 * One ResizeObserver, shared by all events, reports each event's height.  From it and the event's
 * line height the controller works out the number of visible lines and whether the event is
 * "small" (fewer than 4 lines), and sets both on the host, which reflects them as attributes for
 * its styles.  Only the event's own size counts, so the state is right as soon as the event gets a
 * real size: an event laid out while hidden (height 0) keeps its last state until then.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import type {ReactiveController, ReactiveControllerHost} from "lit";

/** Fewer lines than this and an event is small */
export const SMALL_EVENT_LINES = 4;

/** What the controller needs from its host */
export interface SmallEventHost extends ReactiveControllerHost, HTMLElement
{
	/** Fewer than SMALL_EVENT_LINES lines fit */
	small : boolean;
	/** Lines that fit, null when not measured or not applicable */
	visibleLines : number | null;
}

const controllers = new WeakMap<Element, SmallEventController>();
let observer : ResizeObserver | null = null;

function sharedObserver() : ResizeObserver
{
	if(!observer)
	{
		observer = new ResizeObserver(entries =>
		{
			for(const entry of entries)
			{
				controllers.get(entry.target)?.measured(entry.contentRect.height);
			}
		});
	}
	return observer;
}

export class SmallEventController implements ReactiveController
{
	private host : SmallEventHost;
	/** Is the measurement wanted for the host as it is now (eg. in a day column, not on top) */
	private applies : () => boolean;
	/** Height of one line of the host's text, in px */
	private lineHeight : () => number;
	/** Last height reported, 0 while none or hidden */
	private height = 0;

	constructor(host : SmallEventHost, applies : () => boolean, lineHeight : () => number)
	{
		this.host = host;
		this.applies = applies;
		this.lineHeight = lineHeight;
		host.addController(this);
	}

	hostConnected()
	{
		controllers.set(this.host, this);
		sharedObserver().observe(this.host);
	}

	hostDisconnected()
	{
		observer?.unobserve(this.host);
		controllers.delete(this.host);
	}

	/**
	 * A new height was reported; 0 (hidden, not laid out) keeps the state as it is
	 */
	measured(height : number)
	{
		if(height > 0)
		{
			this.height = height;
			this.update();
		}
	}

	/**
	 * Work out the state again, eg. after the host changed where it is shown
	 */
	update()
	{
		let small = false;
		let lines : number | null = null;
		if(this.applies() && this.height > 0)
		{
			const line_height = this.lineHeight();
			lines = line_height > 0 ? Math.max(1, Math.floor(this.height / line_height)) : 1;
			small = lines < SMALL_EVENT_LINES;
		}
		if(this.host.small !== small)
		{
			this.host.small = small;
		}
		if(this.host.visibleLines !== lines)
		{
			this.host.visibleLines = lines;
		}
	}
}
