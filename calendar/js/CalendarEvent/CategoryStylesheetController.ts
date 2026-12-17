/**
 * Gives a shadow root the category stylesheets of the page
 *
 * The server sends the category colours as stylesheets (api/categories.php), one for the global
 * categories (app=phpgw) and one per app, which the page includes with <link>s.  An event can
 * carry a global category or one of the calendar, so it needs every one of them.  A document
 * stylesheet does not reach into a shadow root, so this controller adopts the same sheets, in the
 * order of the page, into its host's shadow root.  The sheets are loaded once per page with
 * loadStylesheet() and shared by every host; a host connected after they have loaded adopts them
 * at once, before its first paint.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import type {ReactiveController, ReactiveElement} from "lit";
import {loadStylesheet} from "../../../api/js/etemplate/Et2Widget/cssTools";

/** The loaded sheets (empty: there are none or none could be loaded), undefined while not loaded */
let loadedSheets : CSSStyleSheet[] | undefined = undefined;
/** The URLs loadedSheets / the pending load are for, joined with a space */
let loadedKey : string | null = null;
let pending : Promise<CSSStyleSheet[]> | null = null;

export class CategoryStylesheetController implements ReactiveController
{
	/**
	 * URL(s) of the category stylesheets.  null: take them from the page's <link>s to
	 * api/categories.php (each URL carries a cache buster).
	 */
	static url : string | string[] | null = null;

	private host : ReactiveElement;
	/** The sheets adopted into the host's shadow root */
	private adopted : CSSStyleSheet[] = [];

	constructor(host : ReactiveElement)
	{
		(this.host = host).addController(this);
	}

	/**
	 * The URLs of the category stylesheets, in the order of the page; empty when it has none
	 */
	static stylesheetUrls(doc : Document = document) : string[]
	{
		const url = CategoryStylesheetController.url;
		if(url)
		{
			return Array.isArray(url) ? url : [url];
		}
		return Array.from(doc.querySelectorAll<HTMLLinkElement>('link[href*="/categories.php"]'))
			.map(link => link.href);
	}

	/**
	 * Start loading the stylesheets, if they are not loaded or loading already
	 *
	 * Called by every host when it connects.  Calling it earlier, eg. when the view that shows
	 * events is loaded, has the sheets ready when the first event appears.
	 *
	 * @return the sheets once loaded, an empty list when there are none
	 */
	static load(doc : Document = document) : Promise<CSSStyleSheet[]>
	{
		const urls = CategoryStylesheetController.stylesheetUrls(doc);
		const key = urls.join(" ");
		if(key === loadedKey && pending)
		{
			return pending;
		}
		loadedKey = key;
		loadedSheets = undefined;
		const request = pending = Promise.all(urls.map(url => loadStylesheet(url).catch(() => null)))
			.then(sheets =>
			{
				const loaded = sheets.filter(Boolean);
				if(pending === request)
				{
					loadedSheets = loaded;
				}
				return loaded;
			});
		return request;
	}

	/**
	 * The sheets, if they have been loaded for the current URLs
	 */
	static get sheets() : CSSStyleSheet[] | undefined
	{
		return loadedKey === CategoryStylesheetController.stylesheetUrls().join(" ") ? loadedSheets : undefined;
	}

	hostConnected()
	{
		const sheets = CategoryStylesheetController.sheets;
		if(sheets !== undefined)
		{
			this.adopt(sheets);
			return;
		}
		CategoryStylesheetController.load().then(loaded => this.adopt(loaded));
	}

	/**
	 * Add the sheets to the host's shadow root, after the host's own styles, in place of sheets
	 * adopted before (eg. from before the categories changed and the page got new URLs)
	 */
	private adopt(sheets : CSSStyleSheet[])
	{
		const root = this.host.shadowRoot;
		if(!root || !this.host.isConnected ||
			sheets.length === this.adopted.length && sheets.every((s, i) => s === this.adopted[i]) ||
			// Overtaken by a newer load
			sheets !== CategoryStylesheetController.sheets)
		{
			return;
		}
		root.adoptedStyleSheets = [...root.adoptedStyleSheets.filter(s => !this.adopted.includes(s)), ...sheets];
		this.adopted = sheets;
	}
}
