/**
 * EGroupware eTemplate2 - Script WebComponent
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package etemplate
 * @subpackage api
 * @link https://www.egroupware.org
 */

import {Et2Widget} from "../Et2Widget/Et2Widget";
import {css, html, LitElement} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {trustedScript} from "../../jsapi/egw_trusted_types";
import {resolveEt2StylesSrc} from "../Et2Styles/Et2Styles";

/**
 * Et2Script runs JavaScript once: the script in its text content, and the file named by `src`.
 *
 * It is meant for customisations, not for regular EGroupware code.
 *
 * A real HTML `<script>` element would break the Content-Security-Policy, so the code runs
 * through `new Function()` with `window` as `this` and this element as `widget`, so
 * `widget.getInstanceManager().widgetContainer` is the template. Functions meant to be
 * global must be assigned to window (`window.some_func = function() {...}`), a plain
 * `function some_func() {...}` stays local to the script.
 *
 * The text runs while the template is being built, as soon as it is loaded, so it runs
 * before the template's `load` event and can register a listener for it. It runs only
 * once per element. Errors are logged, they do not stop the template.
 *
 * Only a template runs it: `loadFromXML()` is the only caller of `execute()`. An
 * `et2-script` that reaches the page as HTML (innerHTML, a mail body, an HTML field)
 * never runs, otherwise injected HTML could run code past the Content-Security-Policy,
 * which blocks injected `<script>` but has to allow `new Function()`.
 *
 * `src` loads a file, typically a customisation kept in the VFS, eg.
 * `src="/webdav.php/etemplates/infolog/js/custom.js"`. A path starting with `/` is
 * relative to the EGroupware root, any other path is relative to the template. Only
 * files from EGroupware's own server are run, a redirect to another server fails. The
 * file runs once the template has loaded, after its `load` event, so all the template's
 * widgets exist.
 *
 * The text is XML inside a .xet file: write `&amp;&amp;` and `&lt;`, or avoid them.
 */
@customElement("et2-script")
export class Et2Script extends Et2Widget(LitElement)
{
	/**
	 * URL of a script file to load and run once, in addition to the text content
	 */
	@property({type: String})
	src = "";

	/** Set once the script has run, so it never runs twice: resolves once the src file has run */
	private _executed : Promise<void> = null;

	static get styles()
	{
		return [
			...(super.styles ? (Array.isArray(super.styles) ? super.styles : [super.styles]) : []),
			css`
				:host {
					display: none;
				}
			`
		];
	}

	/**
	 * Load the text from the template, then run it right away
	 *
	 * This is the only place the script runs, see the class comment.
	 *
	 * @param _node xml node
	 */
	loadFromXML(_node)
	{
		super.loadFromXML(_node);
		this.execute();
	}

	/**
	 * Run the text content and load the src file, unless that has already happened or
	 * there is nothing to run yet
	 *
	 * @return Resolves once the src file has run, or right away without one
	 */
	execute() : Promise<void>
	{
		const script = (this.textContent || "").trim();
		if(this._executed || !script && !this.src)
		{
			return this._executed ?? Promise.resolve();
		}
		if(script)
		{
			this._run(script);
		}
		this._executed = this.src ? this._load(this.src) : Promise.resolve();
		return this._executed;
	}

	/**
	 * Fetch the file and run it, if it comes from our own server
	 */
	protected async _load(src : string) : Promise<void>
	{
		const url = resolveEt2StylesSrc(src, this.egw(), this._templateUrl());
		if(new URL(url, window.location.href).origin !== window.location.origin)
		{
			this._log('Not loading script from another server: ', url);
			return;
		}
		try
		{
			// same-origin: a redirect to another server fails instead of running its code
			const response = await fetch(url, {mode: "same-origin", credentials: "same-origin"});
			if(!response.ok)
			{
				throw new Error(response.status + " " + response.statusText);
			}
			const script = await response.text();
			await this._templateLoaded();
			this._run(script, url);
		}
		catch(e)
		{
			this._log('Error loading script: ', url, e);
		}
	}

	/**
	 * Resolves once our template has loaded, right away if it has or there is none
	 */
	protected _templateLoaded() : Promise<void>
	{
		const et2 = this.getInstanceManager?.();
		if(!et2 || et2.isReady || !et2.DOMContainer)
		{
			return Promise.resolve();
		}
		return new Promise(resolve =>
		{
			const container = et2.DOMContainer;
			const loaded = (event : CustomEvent) =>
			{
				// A nested template's load event bubbles up to us too
				if(event.detail === et2)
				{
					container.removeEventListener("load", loaded);
					resolve();
				}
			};
			container.addEventListener("load", loaded);
		});
	}

	/**
	 * Run code with window as this and this element as widget, logging instead of throwing
	 */
	protected _run(script : string, source : string = script)
	{
		try
		{
			const func = new Function("widget", trustedScript(script));
			func.call(window, this);
		}
		catch(e)
		{
			this._log('Error while executing script: ', source, e);
		}
	}

	protected _log(...args)
	{
		(this.egw?.() ?? window.egw)?.debug('error', ...args);
	}

	/**
	 * URL of the containing template, so a relative src is resolved beside it
	 */
	protected _templateUrl() : string
	{
		let parent : any = this.closest?.("et2-template") ?? this.getParent?.();
		while(parent)
		{
			if(typeof parent.getUrl == "function")
			{
				return parent.getUrl() || "";
			}
			parent = typeof parent.getParent == "function" ? parent.getParent() : null;
		}
		return "";
	}

	render()
	{
		return html``;
	}
}
