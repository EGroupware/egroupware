import {css, html, LitElement} from "lit";
import {property} from "lit/decorators/property.js";
import {Et2Widget} from "../../Et2Widget/Et2Widget";
import {customElement} from "lit/decorators/custom-element.js";

/**
 * @summary Plain nextmatch header caption.
 *
 * @category data-grid
 * @csspart base - Header caption element.
 * @csspart label - Header label text.
 */
@customElement("et2-nextmatch-header")
export class Et2NextmatchHeader extends Et2Widget(LitElement)
{
	static get styles()
	{
		return [
			super.styles,
			css`
				:host {
					display: inline-block;
					width: fit-content;
				}

				.label {
					display: inline-block;
				}

				.label.et2_label_empty {
					min-width: 0.5em;
				}
			`
		];
	}

	/**
	 * Header caption text.
	 */
	@property({type: String})
	label : string = "";

	/**
	 * Legacy compatibility wrapper.
	 * Legacy code paths can call `set_label()` directly.
	 */
	set_label(value : string)
	{
		this.label = value || "";
	}

	/**
	 * Render plain caption text and keep the legacy empty-label class behavior.
	 */
	render()
	{
		return html`
			<span class="label ${this.label ? "" : "et2_label_empty"}" part="base label">${this.label || ""}</span>
		`;
	}
}
