import {html, LitElement, nothing, PropertyValues, TemplateResult} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {join} from "lit/directives/join.js";
import {property} from "lit/decorators/property.js";
import {SlAlert} from "@shoelace-style/shoelace";
import {egw} from "../../api/js/jsapi/egw_global";
import {Et2Checkbox} from "../../api/js/etemplate/Et2Checkbox/Et2Checkbox";
import {activateLinks} from "../../api/js/etemplate/ActivateLinksDirective";

/**
 * @summary System message
 *
 * @dependency sl-alert
 * @dependency sl-icon
 *
 * @slot - Content
 * @slot icon - An icon to show in the message
 *
 * @csspart base - Wraps it all.
 * @csspart icon -
 */
@customElement('egw-message')
export class EgwFrameworkMessage extends LitElement
{
	/**
	 * The type of message
	 * @type {  "help" | "info" | "error" | "warning" | "success"}
	 */
	@property()
	type: "help" | "info" | "error" | "warning" | "success" = "success";

	/**
	 * Message
	 *
	 * @type {string}
	 */
	@property()
	message: string = "";
	/**
	 * Enables a close button that allows the user to dismiss the message
	 * @type {boolean}
	 */
	@property()
	closable = true;

	/**
	 * Length of time, in milliseconds, before the message closes automatically.
	 * Success messages close in 5s, for other types the default is never close.
	 *
	 * Note EgwFramework.message()'s duration parameter is in *seconds* - it converts before
	 * setting this.
	 * @type {number}
	 */
	@property()
	duration: number = null;

	/**
	 * Unique string id (appname:id) in order to register the message as discardable.
	 * Discardable messages offer a checkbox to never be shown again.
	 * If no appname given, the id will be prefixed with current app. The discardID will be stored in local storage.
	 *
	 * @type {string}
	 */
	@property()
	discard: string = "";

	// Map types to icons
	private static ICON_MAP = {
		help: "question-circle",
		error: "exclamation-octagon",
		warning: "exclamation-triangle",
		success: "check2-circle",
		info: "info-circle",
	};

	// Map our message types to shoelace variants
	private static TYPE_MAP = {info: "success", warning: "warning", error: "danger"};

	private __alert: SlAlert;
	// Pending toast() while this message is shown as a toast, null otherwise
	private __toast: Promise<void> = null;

	// Handle some HTML in the message, like links & newlines
	// You can create & toast the egw-message directly for more flexibility
	private HREF_REG = /<a href="([^"]+)">([^<]+)<\/a>/img;
	private NEWLINE_REG = /<\/?(?:p|br)\s*\/?>|\n+/ig;

	// Schemes an anchor in the message may have to be rendered as a link, see isAllowedHref()
	private static LINK_PROTOCOLS = ["http:", "https:", "mailto:"];

	/**
	 * Check if an href from an anchor in the message may be rendered as a link
	 *
	 * Only http:, https: and mailto: links are allowed.  A relative href resolves against the
	 * page, so it gets the page's own scheme and is allowed too.  The href is parsed the same way
	 * the browser would parse it for the link, so whitespace or letter case in the scheme make no
	 * difference.  An anchor whose href is not allowed is shown as plain text.
	 *
	 * @param {string} _href href attribute, entities already decoded
	 * @returns {boolean}
	 */
	public static isAllowedHref(_href : string) : boolean
	{
		try
		{
			return EgwFrameworkMessage.LINK_PROTOCOLS.includes(new URL(_href, document.baseURI).protocol);
		}
		catch(e)
		{
			// not parseable as URL
			return false;
		}
	}


	public willUpdate(changedProperties: PropertyValues<this>)
	{
		super.willUpdate(changedProperties);
		if (changedProperties.has("message"))
		{
			// Not innerHTML: see decodeEntities() for why this must stay free of HTML sinks
			this.message = EgwFrameworkMessage.decodeEntities(this.message);
		}
		// An empty type is not one of the declared values, and render() only applies the 5s
		// success default to "success" - so an empty type would give an sl-alert with no
		// duration at all, ie. a toast that never auto-closes.  Callers are allowed to pass
		// one (egw.message()'s _type defaults to ""), so normalise it here in the element
		// rather than relying on every call site to do it.
		if (!this.type)
		{
			this.type = EgwFrameworkMessage.detectType(this.message);
		}
	}

	/**
	 * Guess a message's type from its text: anything that looks like an error is an error,
	 * everything else is a success.
	 *
	 * @param {string} _message
	 * @returns {"error" | "success"}
	 */
	public static detectType(_message : string) : "error" | "success"
	{
		const error = typeof window.egw?.lang == "function" ? window.egw.lang('error') : 'error';
		return (_message ?? "").match(new RegExp('(error|' + error + ')', 'i')) ? 'error' : 'success';
	}

	// Named entities decodeEntities() knows: the ones translations and server messages use
	private static NAMED_ENTITIES : {[name : string] : string} = {
		amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
		AMP: "&", LT: "<", GT: ">", QUOT: '"',
	};

	/**
	 * Decode HTML entities in a message to plain text
	 *
	 * Messages arrive with entities, eg. translations stored as numeric character references or
	 * server text passed through htmlspecialchars().  Decodes decimal and hex character references
	 * and the named entities in NAMED_ENTITIES; any other "&name;" is left as it is.
	 *
	 * This is a string replacement on purpose.  Do NOT replace it with the usual browser trick of
	 * assigning the message to a detached <textarea>'s innerHTML and reading back its value, or with
	 * DOMParser.parseFromString(): both are Trusted Types sinks.  Once the Content-Security-Policy
	 * enforces Trusted Types (require-trusted-types-for 'script', needed to drop 'unsafe-eval'), a
	 * plain-string innerHTML assignment throws a TypeError and every framework message would fail.
	 * The textarea trick cannot inject anything, but enforcement blocks the sink regardless of what
	 * is written to it.
	 *
	 * The named-entity list is deliberately short.  Entities outside it (eg. &euml;, &auml;, &euro;)
	 * are shown literally, the same as the rest of the UI shows them, which renders labels as text.
	 * Translations should be stored as UTF-8, not as named entities.
	 *
	 * @param {string} _message
	 * @returns {string}
	 */
	public static decodeEntities(_message : string) : string
	{
		if (typeof _message !== "string" || _message.indexOf("&") === -1)
		{
			return _message;
		}
		return _message.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g, (entity, dec, hex, name) =>
		{
			if (name)
			{
				return EgwFrameworkMessage.NAMED_ENTITIES[name] ?? entity;
			}
			const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
			// NUL, surrogates and out of range code points become U+FFFD, as an HTML parser does
			return code > 0 && code <= 0x10FFFF && (code < 0xD800 || code > 0xDFFF) ?
				String.fromCodePoint(code) : "\uFFFD";
		});
	}

	/**
	 * Check if a message has been discarded
	 * @param {string} discardId
	 * @returns {boolean}
	 */
	public static isDiscarded(discardId: string): boolean
	{
		let discardAppName = "";
		if (discardId)
		{
			let discardID = discardId.split(':');
			if (discardID.length < 2)
			{
				discardId = window.egw.app_name() + ":" + discardID.pop();
			}
			discardAppName = discardID.length > 1 ? discardID[0] : window.egw.app_name();
		}

		const discarded = JSON.parse(window.egw.getLocalStorageItem(discardAppName, 'discardedMsgs'));
		if (Array.isArray(discarded))
		{
			return discarded.includes(discardId);
		}
		return false;
	};

	/**
	 * Display the alert as a toast notification
	 * The returned promise will resolve after the message is hidden.
	 *
	 * @returns {Promise<void>}
	 */
	public toast(): Promise<void>
	{
		// Already shown as a toast, eg. the framework returned this still showing message for a
		// repeated text and the caller toasts it again: sl-alert.toast() would register a second
		// sl-after-hide handler, and the second one throws removing the alert from the toast stack.
		if(this.__toast)
		{
			return this.__toast;
		}
		this.__alert = this.alert;
		this.updateComplete.then(() =>
		{
			this.remove();
		})
		this.__toast = this.alert.toast().finally(() =>
		{
			this.__toast = null;
		});
		return this.__toast;
	}

	/**
	 * Show the message
	 * @returns {() => Promise<void>}
	 */
	public show(): () => Promise<void>
	{
		return this.alert.show;
	}

	/**
	 * Hide the message
	 * @returns {Promise<void>}
	 */
	public hide(): Promise<void>
	{
		return this.alert.hide();
	}

	public close(): Promise<void>
	{
		return this.hide();
	}

	/**
	 * Restart the auto-close countdown, if this message auto-closes at all.
	 *
	 * Needed when the same message is shown again: sl-alert only arms auto-hide on the
	 * open false->true transition, and show() early-returns while it is already open, so a
	 * repeated message would otherwise inherit what is left of the first one's countdown.
	 *
	 * sl-alert marks restartAutoHide() private (it is not part of its documented API), hence
	 * the cast - and the guard, so a Shoelace rename degrades to "no re-arm" instead of throwing.
	 * It is a no-op for messages that never auto-close.
	 */
	public restartAutoHide(): void
	{
		const alert: any = this.alert;
		if (typeof alert?.restartAutoHide == "function")
		{
			alert.restartAutoHide();
		}
	}

	get alert(): SlAlert
	{
		return this.shadowRoot?.querySelector("sl-alert") as SlAlert ?? this.__alert;
	}

	get egw(): typeof egw
	{
		return window.egw
	}

	protected handleHide(e)
	{
		// Store user's discard choice, if it was offered
		const check = <Et2Checkbox>this.alert.querySelector("#discard");
		if (this.discard && check && check.value && !EgwFrameworkMessage.isDiscarded(this.discard))
		{
			const discardAppName = this.discard.split(":").shift();
			let discarded: string | string[] = this.egw.getLocalStorageItem(discardAppName, 'discardedMsgs');
			if (!discarded)
			{
				discarded = [this.discard];
			} else
			{
				discarded = <string[]>JSON.parse(discarded)
				discarded.push(this.discard);
			}
			this.egw.setLocalStorageItem(discardAppName, 'discardedMsgs', JSON.stringify(discarded));
		}
		this.updateComplete.then(() =>
		{
			this.dispatchEvent(new CustomEvent("sl-hide"));
		});
	}

	/* Handle newlines and links in the message */
	private _messageTemplate(_message: string)
	{
		let returnTemplate: TemplateResult;
		// Convert newlines to <br> tags
		const br2br = (str) =>
		{
			const split = (str ?? "").split(this.NEWLINE_REG).filter((s: string) => s.trim() !== "");
			return html`${join(split, html`<br>`)}`;
		}
		const matches = this.HREF_REG.exec(_message);
		// An anchor with a not allowed href is no link, it is shown as text by the else branch
		if (matches && EgwFrameworkMessage.isAllowedHref(matches[1]))
		{
			// Activate 1 anchor tag
			const parts = _message.split(matches[0]);
			const href = matches[1]; //html_entity_decode(matches[1]);
			returnTemplate = html`
                ${br2br(parts[0])}
                <a href="${matches[1]}"
                   target="${href.indexOf(this.egw.webserverUrl) != 0 ? '_blank' : "_self"}">${matches[2]}</a>
                ${br2br(parts[1])}`;
		} else
		{
			const parts = _message.split(this.NEWLINE_REG)
				.filter((s: string) => s.trim() !== "")
				.map((s: string) => activateLinks(s, '_self'));
			returnTemplate = html`${join(parts, html`<br>`)}`;
		}

		return returnTemplate;
	}

	render()
	{
		const icon = EgwFrameworkMessage.ICON_MAP[this.type] ?? "info-circle";
		const variant = EgwFrameworkMessage.TYPE_MAP[this.type] ?? "success";
		const duration = this.type == "success" && !this.duration ? 5000 : this.duration;

		// Handle anchor links in message
		const message = this._messageTemplate(this.message);

		let discard: symbol | TemplateResult = nothing;
		if (this.discard && EgwFrameworkMessage.isDiscarded(this.discard))
		{
			// Don't show discarded messages
			return nothing;
		} else if (this.discard)
		{
			discard = html`
                <et2-checkbox
                        id="discard"
                        label="${this.egw.lang("Don't show this again")}"
                ></et2-checkbox>
			`;
		}
		return html`
            <sl-alert
                    variant=${variant}
                    ?closable=${this.closable}
                    ?countdown=${duration > 5000}
                    duration=${duration || nothing}
                    @sl-hide=${this.handleHide}
            >
                <sl-icon name=${icon} slot="icon"></sl-icon>
                ${message}
                <slot></slot>
                ${discard}
            </sl-alert>
		`;
	}
}