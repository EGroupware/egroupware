/*
 * EGroupware calendar: widget tree membership of components rendered into a shadow root
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import type {LitElement} from "lit";

type Constructor<T = {}> = new (...args : any[]) => T;

/** What the mixin needs from the class it is mixed into: an Et2Widget */
interface TreeWidget extends LitElement
{
	getChildren() : any[];
	getParent() : any;
}

/**
 * Makes a widget rendered by another widget's template, into that widget's shadow root, a child
 * of it in the eTemplate widget tree.
 *
 * Such a widget is not in the tree by itself: the template that renders it does not call
 * setParent() / addChild(), which would move it into the parent's light DOM.  While connected,
 * this mixin sets the shadow root's host as the widget's parent and adds the widget to the host's
 * children; on disconnect both are undone.  With that getParent(), getInstanceManager(),
 * getArrayMgr(), egw() and iterateOver() work as for any other widget of the template.
 *
 * The host's children are kept in the order the widgets connected, not in document order; code
 * that needs them in display order reads the host's own list of them.
 *
 * Nothing happens for a widget that is not inside a shadow root, or whose host is not a widget.
 */
export const CalendarWidgetTree = <T extends Constructor<TreeWidget>>(superClass : T) =>
{
	class CalendarWidgetTreeClass extends superClass
	{
		/** The host this widget added itself to, while connected */
		private _treeHost : TreeWidget | null = null;

		connectedCallback()
		{
			const host = (this.getRootNode() as ShadowRoot)?.host as unknown as TreeWidget;
			if(host && host !== <any>this && typeof host.getChildren === "function" && this._treeHost !== host)
			{
				this._treeHost = host;
				(<any>this)._parent = host;
				const children = host.getChildren();
				if(!children.includes(this))
				{
					children.push(this);
				}
			}
			super.connectedCallback();
		}

		disconnectedCallback()
		{
			super.disconnectedCallback();
			const host = this._treeHost;
			this._treeHost = null;
			if(!host)
			{
				return;
			}
			const children = host.getChildren();
			const index = children.indexOf(this);
			if(index >= 0)
			{
				children.splice(index, 1);
			}
			if((<any>this)._parent === host)
			{
				(<any>this)._parent = null;
			}
		}
	}

	return CalendarWidgetTreeClass as unknown as T;
};
