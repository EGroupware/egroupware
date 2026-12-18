/**
 * EGroupware eTemplate2 - Entry WebComponent: show a field of an entry
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import {css, html, LitElement, nothing} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {Et2Widget} from "../Et2Widget/Et2Widget";
import {et2_createWidget} from "../et2_core_widget";

/**
 * @summary Shows one field of an entry (a contact, an InfoLog, a tracker ticket, ...), usually of another entry than
 * the one being edited.
 *
 * The server (`Etemplate\Widget\Entry` and its subclasses) reads the entry the `value` attribute, or else the `id`,
 * points at, and puts it into the content as `~<id>`.  For the field it also tells which widget shows it, eg. a date
 * for a birthday or an account for the owner, as a modification of `~<id>[<field>]`.  This element creates that
 * widget as its child and gives it the field's value.  Without a modification the field is shown as a label.
 *
 * - `compare`: show "X" if the field equals this value, nothing otherwise
 * - `alternate_fields`: colon separated fields of the current content, the first non-empty one is shown, or with
 *   `field="sum"` all of them are added up, a field prefixed with "-" is subtracted.  A sum is shown with `precision`
 *   decimals and the user's decimal separator.
 * - `regex` and `regex_replace` modify the value on the server.
 *
 * Templates use the tags `entry`, `contact-value`, `contact-account`, `contact-template`, `infolog-value`,
 * `tracker-value` and `records-value`: the server serves them prefixed with `et2-`, and converts the legacy
 * `options="field,compare,alternate_fields"` into those attributes.
 *
 * @slot - The widget showing the field, created by the element itself
 * @csspart label - The label
 * @csspart label-after - Part of a label after a "%s", which places the field inside the label
 */
@customElement("et2-entry")
export class Et2Entry extends Et2Widget(LitElement)
{
	/**
	 * Prefix of the content the server puts the entry into, so it does not overwrite the value of a widget
	 * with the same id
	 */
	static readonly PREFIX = "~";

	static get styles()
	{
		return [
			...(super.styles || []),
			css`
				:host {
					display: inline-flex;
					flex-wrap: wrap;
					align-items: baseline;
					gap: var(--sl-spacing-x-small);
				}

				:host([hidden]) {
					display: none;
				}
			`
		];
	}

	/**
	 * Field of the entry to show, or "sum" to add up the alternate fields
	 */
	@property({type: String})
	field : string = "";

	/**
	 * If set, the field is compared with it and an "X" is shown on equality, nothing otherwise
	 */
	@property({type: String})
	compare : string;

	/**
	 * Colon (:) separated list of alternative fields.  The first non-empty one is used if the field is empty,
	 * with `field="sum"` they are added up, a field prefixed with "-" is subtracted.
	 */
	@property({type: String})
	alternateFields : string;

	/**
	 * Number of decimals of a sum of the alternate fields
	 */
	@property({type: Number})
	precision : number = 2;

	/**
	 * Used only on the server, in a preg_replace() with regexReplace to modify the value
	 */
	@property({type: String})
	regex : string;

	/**
	 * Used only on the server, in a preg_replace() with regex to modify the value
	 */
	@property({type: String})
	regexReplace : string;

	/**
	 * Name of the content holding the id of the entry, if it is not the id of this widget.
	 * Can also be the entry itself.
	 */
	@property()
	value : string | { [field : string] : any };

	/**
	 * The field is shown, not edited
	 */
	@property({type: Boolean})
	readonly : boolean = true;

	/**
	 * Widget showing the field
	 */
	protected _widget : HTMLElement & { [key : string] : any } = null;

	/**
	 * Id of the field's widget: where the server puts the field's value and its modifications
	 */
	get fieldId() : string
	{
		const id = this.id || "";
		return (id.startsWith(Et2Entry.PREFIX) ? id : Et2Entry.PREFIX + id) + (this.field ? "[" + this.field + "]" : "");
	}

	/**
	 * The field is created once the attributes are set, from the template or from the attributes object
	 */
	loadFromXML(_node? : Element)
	{
		if(_node)
		{
			super.loadFromXML(_node);
			// loadWebComponent() set readonly from the readonlys and the parent, which are false unless set,
			// but the field is shown, not edited, unless the template says otherwise
			if(!_node.hasAttribute("readonly"))
			{
				this.readonly = true;
			}
		}
		this.loadField();
	}

	/**
	 * Create the widget for the field and set its value
	 */
	loadField()
	{
		if(this._widget)
		{
			this._widget.remove();
			const children = <any[]>this.getChildren();
			if(children.indexOf(this._widget) >= 0)
			{
				children.splice(children.indexOf(this._widget), 1);
			}
			this._widget = null;
		}

		const fieldId = this.fieldId;
		const modifications = this.field ? <any>this.getArrayMgr("modifications")?.getEntry(fieldId) : null;
		const type = modifications?.type || "label";

		// et2_createWidget() maps the legacy type names the server sends, eg. "date" or "select-account",
		// to their web components; the widget gets the other modifications itself, from its id
		this._widget = <any>et2_createWidget(type, {id: fieldId, readonly: this.readonly}, this);
		this.requestUpdate();
		if(!this._widget)
		{
			return;
		}

		// If value is not set, the widget took its value from the content by itself
		const content = this.getArrayMgr("content");
		let value : any = content?.getEntry(fieldId);
		if(typeof this.value === "string" && this.value)
		{
			value = value || (<any>this.getRoot())?.getArrayMgr("content")?.getEntry(
				Et2Entry.PREFIX + this.value + "[" + this.field + "]");
			this._setFieldValue(value);
		}
		else if(this.field && this.value && typeof this.value === "object" && this.value[this.field])
		{
			value = this.value[this.field];
			this._setFieldValue(value);
		}
		if(this.compare)
		{
			value = value == this.compare ? "X" : "";
			this._setFieldValue(value);
		}
		if(this.alternateFields)
		{
			this._alternateFields(content);
		}
	}

	/**
	 * Show the first non-empty alternate field, or with field "sum" the sum of all of them
	 */
	protected _alternateFields(content)
	{
		let sum = 0;
		for(const field of this.alternateFields.split(":"))
		{
			const negate = field[0] === "-";
			const value = content?.getEntry(negate ? field.substring(1) : field);
			const number = parseFloat(value);
			sum += isNaN(number) ? 0 : number * (negate ? -1 : 1);
			if(value && this.field !== "sum")
			{
				this._setFieldValue(value);
				return;
			}
		}
		if(this.field === "sum")
		{
			let shown = String(sum);
			if(typeof this.precision === "number" && !isNaN(this.precision))
			{
				shown = sum.toFixed(this.precision);
			}
			// use decimal separator from user prefs
			const format = <string>this.egw()?.preference("number_format");
			const separator = format ? format[0] : ".";
			if(separator && separator !== ".")
			{
				shown = shown.replace(".", separator);
			}
			this._setFieldValue(shown);
		}
	}

	protected _setFieldValue(value : any)
	{
		if(typeof this._widget.set_value === "function")
		{
			this._widget.set_value(value);
		}
		else
		{
			this._widget.value = value;
		}
	}

	render()
	{
		// A whole template is shown without label, which holds the name of the template for contact-template
		const label = this._widget?.localName === "et2-template" ? "" : (this.label || "");
		if(!label)
		{
			return html`<slot></slot>`;
		}
		const [before, ...after] = label.split("%s");
		return html`
			${before ? html`<span part="label">${before}</span>` : nothing}
			<slot></slot>
			${after.length && after.join("%s") ? html`<span part="label-after">${after.join("%s")}</span>` : nothing}
		`;
	}
}

/**
 * Each of the legacy tags needs its own class to be registered
 */
for(const tag of ["et2-contact-value", "et2-contact-account", "et2-contact-template", "et2-infolog-value",
	"et2-tracker-value", "et2-records-value"])
{
	if(!customElements.get(tag))
	{
		customElements.define(tag, class extends Et2Entry {});
	}
}
