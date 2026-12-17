/**
 * EGroupware eTemplate2 - Barcode WebComponent
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {html, LitElement, nothing, PropertyValues, svg} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {styleMap} from "lit/directives/style-map.js";
import "@shoelace-style/shoelace/dist/components/qr-code/qr-code.js";
import {Et2Widget} from "../Et2Widget/Et2Widget";
import {encodeBarcode, EncodedBarcode} from "./barcodeEncoders";
import styles from "./Et2Barcode.styles";

/**
 * @summary Shows a text as a barcode: a Data Matrix, a QR code, or one of several linear barcodes.
 *
 * The value is the text to encode, `codeType` the kind of barcode:
 * - `datamatrix` (default): two-dimensional, any text in ISO 8859-1
 * - `qr`: QR code, any text, `size` pixels wide and high with `errorCorrection` L, M, Q or H
 * - `code128`: printable ASCII
 * - `code39`, `code93`: upper case letters, digits and `-. $/+%`
 * - `code11`: digits and `-`
 * - `codabar` (also `codebar`): digits and `-$:/.+`
 * - `ean8`, `ean13`, `upc`: 7, 12 or 11 digits, the check digit is added
 * - `std25`, `int25`, `msi`: digits, a check digit is added
 *
 * A value the type can not encode shows nothing. The encoded text, with any check digit, is shown below.
 * The barcode is drawn as SVG, a QR code by Shoelace's QR code on a canvas; `format` is accepted for
 * templates written for the old widget, which could also draw with CSS, canvas or bitmap, and ignored.
 * A QR code can not use the CSS properties for its colours, only `bgColor` and `barColor`.
 *
 * Templates may still use the bare `<barcode>` tag: the server serves it as `<et2-barcode>`.
 *
 * @csspart base - The wrapper around the barcode and its text.
 * @csspart image - The SVG of the barcode, or the `sl-qr-code` of a QR code.
 * @csspart text - The human readable text below the barcode.
 *
 * @cssproperty --background-color - Background of the barcode, white by default.
 * @cssproperty --bar-color - Colour of the bars and the text, black by default.
 */
@customElement("et2-barcode")
export class Et2Barcode extends Et2Widget(LitElement)
{
	static get styles()
	{
		return [
			...super.styles,
			styles
		];
	}

	/**
	 * Text to encode
	 */
	@property({type: String})
	value : string = "";

	/**
	 * Kind of barcode, eg. "datamatrix", "qr", "code128" or "ean13".  Templates may call it `code_type`.
	 */
	@property({type: String})
	codeType : string = "datamatrix";

	/**
	 * Background colour, sets --background-color
	 */
	@property({type: String})
	bgColor : string = "";

	/**
	 * Colour of the bars, sets --bar-color
	 */
	@property({type: String})
	barColor : string = "";

	/**
	 * Ignored, the barcode is always drawn as SVG
	 */
	@property({type: String})
	format : string = "svg";

	/**
	 * Width of the narrowest bar of a linear barcode, in pixels
	 */
	@property({type: Number})
	barWidth : number = 1;

	/**
	 * Height of a linear barcode, in pixels
	 */
	@property({type: Number})
	barHeight : number = 50;

	/**
	 * Size of one cell of a Data Matrix, in pixels
	 */
	@property({type: Number})
	moduleSize : number = 5;

	/**
	 * Width and height of a QR code, in pixels
	 */
	@property({type: Number})
	size : number = 128;

	/**
	 * Error correction of a QR code: "L" (7%), "M" (15%), "Q" (25%) or "H" (30% of the code may be damaged)
	 */
	@property({type: String})
	errorCorrection : "L" | "M" | "Q" | "H" = "H";

	/**
	 * Rectangular instead of square Data Matrix, for short texts only
	 */
	@property({type: Boolean})
	rectangular : boolean = false;

	/**
	 * Do not show the encoded text below the barcode
	 */
	@property({type: Boolean})
	noText : boolean = false;

	/**
	 * The modules of the current value, null if it can not be encoded
	 */
	protected encoded : EncodedBarcode | null = null;

	set_value(_value : string | number)
	{
		this.value = _value === null || typeof _value === "undefined" ? "" : String(_value);
	}

	get_value() : string
	{
		return this.value;
	}

	willUpdate(changedProperties : PropertyValues)
	{
		super.willUpdate(changedProperties);

		if(changedProperties.has("value") || changedProperties.has("codeType") || changedProperties.has("rectangular"))
		{
			this.encoded = this.isQrCode ? null : encodeBarcode(String(this.value ?? ""), this.codeType || "datamatrix",
				{rectangular: this.rectangular});
		}
	}

	/**
	 * A size in pixels: positive numbers only, otherwise the default
	 */
	private pixels(_value : number | string, _default : number) : number
	{
		const size = parseFloat(String(_value));
		return size > 0 ? size : _default;
	}

	/**
	 * One rectangle per run of bars in a row
	 */
	private bars(_rows : string[], _width : number, _height : number)
	{
		const bars = [];
		_rows.forEach((row, y) =>
		{
			for(const run of row.matchAll(/1+/g))
			{
				bars.push(svg`<rect x=${run.index * _width} y=${y * _height} width=${run[0].length * _width}
					height=${_height}></rect>`);
			}
		});
		return bars;
	}

	/**
	 * Is it a QR code, which Shoelace's QR code draws instead of our own encoders
	 */
	get isQrCode() : boolean
	{
		return (this.codeType || "").toLowerCase() == "qr";
	}

	/**
	 * A QR code, with its text below
	 */
	protected renderQrCode()
	{
		const value = String(this.value ?? "");
		if(!value)
		{
			return nothing;
		}
		const colors = {
			"--background-color": this.bgColor || undefined,
			"--bar-color": this.barColor || undefined
		};
		const errorCorrection = ["L", "M", "Q", "H"].includes(String(this.errorCorrection).toUpperCase()) ?
								String(this.errorCorrection).toUpperCase() : "H";
		return html`
			<div class="barcode" part="base" style=${styleMap(colors)}>
				<sl-qr-code class="barcode__image" part="image" exportparts="base:qr-code"
							value=${value} size=${this.pixels(this.size, 128)}
							fill=${this.barColor || "black"} background=${this.bgColor || "white"}
							error-correction=${errorCorrection}
				></sl-qr-code>
				${this.noText ? nothing : html`<span class="barcode__text" part="text">${value}</span>`}
			</div>
		`;
	}

	render()
	{
		if(this.isQrCode)
		{
			return this.renderQrCode();
		}
		if(!this.encoded)
		{
			return nothing;
		}
		const {rows, text, twoDimensional} = this.encoded;
		const width = twoDimensional ? this.pixels(this.moduleSize, 5) : this.pixels(this.barWidth, 1);
		const height = twoDimensional ? width : this.pixels(this.barHeight, 50);
		const columns = rows[0].length;

		const colors = {
			"--background-color": this.bgColor || undefined,
			"--bar-color": this.barColor || undefined
		};
		return html`
			<div class="barcode" part="base" style=${styleMap(colors)}>
				<svg class="barcode__image" part="image" role="img" aria-label=${text}
					 xmlns="http://www.w3.org/2000/svg" width=${columns * width} height=${rows.length * height}
					 viewBox="0 0 ${columns * width} ${rows.length * height}"
				>${this.bars(rows, width, height)}</svg>
				${this.noText ? nothing : html`<span class="barcode__text" part="text">${text}</span>`}
			</div>
		`;
	}
}
