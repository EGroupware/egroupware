/**
 * EGroupware eTemplate2 - Progress bar WebComponent
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {css, html, LitElement, PropertyValues} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {Et2Widget} from "../Et2Widget/Et2Widget";
import {et2_IDetachedDOM} from "../et2_core_interfaces";

/**
 * @summary A small read-only bar showing a percentage, eg. how far a task is completed.
 *
 * The value is a number between 0 and `max` (default 100); a trailing "%" is ignored, so a
 * completion value like "40%" works as it is.  The bar has no visible text: its tooltip is the
 * `label`, or the percentage when there is no label.
 *
 * With an `href` the bar is clickable and opens the link through egw.open_link(), using
 * `extra_link_target` and `extra_link_popup` like other linking widgets.
 *
 * Templates may still use the bare `<progress>` tag: the server serves it as `<et2-progress>`.
 *
 * @csspart base - The progress bar.
 * @csspart indicator - The filled part of the bar.
 *
 * @cssproperty [--height=0.75em] - Height of the bar.
 * @cssproperty [--indicator-color=var(--sl-color-primary-600)] - Color of the filled part.
 * @cssproperty [--track-shadow=none] - Shadow of the bar's track, eg. `inset var(--sl-shadow-small)`.
 */
@customElement("et2-progress")
export class Et2Progress extends Et2Widget(LitElement) implements et2_IDetachedDOM
{
	static get styles()
	{
		return [
			...super.styles,
			css`
				:host {
					--height: 0.75em;
					--indicator-color: var(--sl-color-primary-600);
					display: block;
					min-width: 2em;
				}

				:host([href]) {
					cursor: pointer;
				}

				.progress {
					--height: inherit;
					--indicator-color: inherit;
				}

				/* Shoelace gives the track an inset shadow, a theme can bring it back with --track-shadow */
				.progress::part(base) {
					box-shadow: var(--track-shadow, none);
				}
			`
		];
	}

	/**
	 * Current value, between 0 and `max`
	 */
	@property({type: Number, noAccessor: true})
	set value(_value : number | string)
	{
		const oldValue = this._value;
		const parsed = parseFloat(String(_value ?? ""));
		this._value = isNaN(parsed) ? 0 : parsed;
		this.requestUpdate("value", oldValue);
	}

	get value() : number
	{
		return this._value;
	}

	/**
	 * Value of a full bar
	 */
	@property({type: Number})
	max : number = 100;

	/**
	 * Link to open on click, empty for none
	 */
	@property({type: String, reflect: true})
	href : string = "";

	/**
	 * Target to open href in, eg. "_blank"
	 */
	@property({type: String})
	extraLinkTarget : string = "_self";

	/**
	 * Popup size to open href in, eg. "640x480"
	 */
	@property({type: String})
	extraLinkPopup : string = "";

	private _value : number = 0;

	/**
	 * Value as percentage of max, limited to 0 - 100
	 */
	get percentage() : number
	{
		const max = Number(this.max) || 100;
		return Math.round(Math.min(100, Math.max(0, this._value / max * 100)));
	}

	set_value(_value : number | string)
	{
		this.value = _value;
	}

	willUpdate(changedProperties : PropertyValues)
	{
		super.willUpdate(changedProperties);

		// tooltip: the label, or the percentage without one
		if(changedProperties.has("value") || changedProperties.has("max") || changedProperties.has("label"))
		{
			this.title = this.label || (this.percentage + "%");
		}
	}

	_handleClick(_ev : MouseEvent) : boolean
	{
		const result = super._handleClick(_ev);
		if(result !== false && !_ev.defaultPrevented && this.href)
		{
			this.egw().open_link(this.href, this.extraLinkTarget, this.extraLinkPopup);
			_ev.preventDefault();
		}
		return result;
	}

	/*
	 * et2_IDetachedDOM - row virtualization support
	 */
	getDetachedAttributes(_attrs : string[])
	{
		_attrs.push("value", "label", "href", "class");
	}

	getDetachedNodes() : HTMLElement[]
	{
		return [this];
	}

	setDetachedAttributes(_nodes : HTMLElement[], _values : object)
	{
		for(const key in _values)
		{
			if(typeof _values[key] !== "undefined")
			{
				this[key] = _values[key];
			}
		}
	}

	render()
	{
		return html`
			<sl-progress-bar
				class="progress"
				part="base"
				exportparts="indicator"
				value=${this.percentage}
				label=${this.title}
			></sl-progress-bar>
		`;
	}
}
