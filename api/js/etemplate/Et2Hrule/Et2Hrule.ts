/**
 * EGroupware eTemplate2 - Horizontal rule WebComponent
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {css, html, LitElement, nothing} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {Et2Widget} from "../Et2Widget/Et2Widget";

/**
 * @summary A horizontal line separating parts of a template.
 *
 * With a `label` the text sits in the middle of the line.
 *
 * Templates may still use the bare `<hrule>` tag: the server serves it as `<et2-hrule>`.
 *
 * @csspart base - The wrapper holding the line(s) and the label.
 * @csspart label - The label text.
 *
 * @cssproperty [--color=var(--sl-color-neutral-300)] - Color of the line.
 * @cssproperty [--width=var(--sl-panel-border-width)] - Thickness of the line, 0 for none.
 * @cssproperty [--spacing=var(--sl-spacing-small)] - Space above and below the line.
 */
@customElement("et2-hrule")
export class Et2Hrule extends Et2Widget(LitElement)
{
	static get styles()
	{
		return [
			...super.styles,
			css`
				:host {
					--color: var(--sl-color-neutral-300, silver);
					--width: var(--sl-panel-border-width, thin);
					--spacing: var(--sl-spacing-small, 0.5em);
					display: block;
				}

				.hrule {
					display: flex;
					align-items: center;
					gap: var(--sl-spacing-small);
					margin: var(--spacing) 0;
				}

				.hrule::before, .hrule::after {
					content: "";
					flex: 1 1 auto;
					border-top: var(--width) solid var(--color);
				}

				/* without a label one line is enough */
				.hrule:not(.hrule--has-label)::after {
					display: none;
				}

				.hrule__label {
					flex: 0 0 auto;
					color: var(--sl-color-neutral-600);
				}
			`
		];
	}

	connectedCallback()
	{
		super.connectedCallback();
		this.setAttribute("role", "separator");
	}

	render()
	{
		return html`
			<div class="hrule ${this.label ? "hrule--has-label" : ""}" part="base">
				${this.label ? html`<span class="hrule__label" part="label">${this.label}</span>` : nothing}
			</div>
		`;
	}
}
