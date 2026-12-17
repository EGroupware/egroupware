/**
 * Test file for Etemplate webComponent Barcode
 */
import {assert, elementUpdated, fixture, html} from "@open-wc/testing";
import {et2_arrayMgr} from "../../et2_core_arrayMgr";
import {encodeBarcode} from "../barcodeEncoders";
import "../Et2Barcode";
import type {Et2Barcode} from "../Et2Barcode";

// Stub global egw
// @ts-ignore
const egw = {
	debug: () => {},
	lang: i => i + "",
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	webserverUrl: ""
};
window.egw = function() {return egw};
Object.assign(window.egw, egw);

/**
 * Decode the modules of an EAN 13 (without quiet zone) back to its digits, independent of the encoder's tables
 */
function decodeEan13(_modules : string) : string
{
	// L, G and R patterns of the digits 0-9
	const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
	const G = L.map(p => p.split("").reverse().map(b => b == "1" ? "0" : "1").join(""));
	const R = L.map(p => p.split("").map(b => b == "1" ? "0" : "1").join(""));
	const parity = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

	assert.equal(_modules.length, 95);
	assert.equal(_modules.substring(0, 3), "101");
	assert.equal(_modules.substring(45, 50), "01010");
	assert.equal(_modules.substring(92), "101");
	let left = "", sequence = "";
	for(let i = 0; i < 6; i++)
	{
		const pattern = _modules.substring(3 + 7 * i, 10 + 7 * i);
		const l = L.indexOf(pattern);
		left += l >= 0 ? l : G.indexOf(pattern);
		sequence += l >= 0 ? "L" : "G";
	}
	let right = "";
	for(let i = 0; i < 6; i++)
	{
		right += R.indexOf(_modules.substring(50 + 7 * i, 57 + 7 * i));
	}
	return parity.indexOf(sequence) + left + right;
}

describe("Barcode encoders", () =>
{
	it("encodes an EAN 13 with its check digit", () =>
	{
		const encoded = encodeBarcode("400638133393", "ean13");
		assert.equal(encoded.text, "4006381333931");
		assert.isFalse(encoded.twoDimensional);
		assert.lengthOf(encoded.rows, 1);
		// 10 modules of quiet zone on either side
		assert.match(encoded.rows[0], /^0{10}1.*1(0{10})$/);
		assert.equal(decodeEan13(encoded.rows[0].slice(10, -10)), "4006381333931");
	});

	it("encodes Code 128 between its start and stop symbols", () =>
	{
		const START_B = "11010010000", START_C = "11010011100", STOP = "1100011101011";

		// start B, 7 characters, check symbol, stop with its termination bar
		const text = encodeBarcode("PJJ123C", "code128").rows[0].slice(10, -10);
		assert.equal(text.substring(0, 11), START_B);
		assert.equal(text.slice(-13), STOP);
		assert.lengthOf(text, 11 * 9 + 13);

		// start C, 3 pairs of digits, check symbol, stop
		const digits = encodeBarcode("123456", "code128").rows[0].slice(10, -10);
		assert.equal(digits.substring(0, 11), START_C);
		assert.lengthOf(digits, 11 * 5 + 13);

		// a run of 4 digits at the end switches to code set C: start B, "A", code C, 2 pairs, check, stop
		assert.lengthOf(encodeBarcode("A1234", "code128").rows[0].slice(10, -10), 11 * 6 + 13);
	});

	it("packs digits in Code 128 code set C", () =>
	{
		const digits = encodeBarcode("123456", "code128").rows[0];
		const letters = encodeBarcode("ABCDEF", "code128").rows[0];
		// start C + 3 pairs + check + stop is shorter than start B + 6 characters + check + stop
		assert.isBelow(digits.length, letters.length);
	});

	it("adds check digits where the type has one", () =>
	{
		assert.equal(encodeBarcode("1234567", "ean8").text, "12345670");
		assert.equal(encodeBarcode("03600029145", "upc").text, "036000291452");
		assert.equal(encodeBarcode("1234567", "int25").text, "12345670");
		assert.equal(encodeBarcode("1234", "msi").text, "12344");
	});

	it("draws the MSI check digit it shows", () =>
	{
		const withCheck = encodeBarcode("1234", "msi").rows[0];
		// start, 5 digits of 12 modules, stop and the quiet zones
		assert.lengthOf(withCheck, 20 + 3 + 5 * 12 + 4);
	});

	it("rejects characters the type can not encode", () =>
	{
		assert.isNull(encodeBarcode("12AB", "ean13"));
		assert.isNull(encodeBarcode("123", "ean13"));
		assert.isNull(encodeBarcode("abc", "int25"));
		assert.isNull(encodeBarcode("a*b", "code39"));
		assert.isNull(encodeBarcode("ä", "code128"));
		assert.isNull(encodeBarcode("x", "code11"));
		assert.isNull(encodeBarcode("x", "unknown"));
		assert.isNull(encodeBarcode("", "datamatrix"));
	});

	it("encodes every linear type", () =>
	{
		for(const type of ["codabar", "codebar", "code11", "code39", "code93", "code128", "std25", "int25", "msi"])
		{
			const encoded = encodeBarcode("12345", type);
			assert.isNotNull(encoded, type);
			assert.match(encoded.rows[0], /^[01]+$/, type);
		}
	});

	it("encodes a Data Matrix with its finder pattern", () =>
	{
		const encoded = encodeBarcode("EGroupware", "datamatrix");
		assert.isTrue(encoded.twoDimensional);
		// 10 characters fit the 16x16 symbol (12 data codewords), plus a quiet module around it
		assert.lengthOf(encoded.rows, 18);
		const symbol = encoded.rows.slice(1, -1).map(row => row.slice(1, -1));
		symbol.forEach(row => assert.lengthOf(row, 16));
		// solid left edge and bottom row, alternating top row and right edge
		symbol.forEach(row => assert.equal(row[0], "1"));
		assert.equal(symbol[15], "1".repeat(16));
		assert.equal(symbol[0], "10".repeat(8));
		assert.equal(symbol.map(row => row[15]).join(""), "01".repeat(8));
	});

	it("makes rectangular and multi-region Data Matrix symbols", () =>
	{
		const rectangular = encodeBarcode("12345678", "datamatrix", {rectangular: true});
		// 4 codewords fit the 8x18 symbol
		assert.lengthOf(rectangular.rows, 10);
		assert.lengthOf(rectangular.rows[0], 20);

		// 100 characters need the 2x2 region 40x40 symbol (114 data codewords)
		const large = encodeBarcode("x".repeat(100), "datamatrix");
		assert.lengthOf(large.rows, 42);
		// the regions are split by a solid row and an alternating row
		const symbol = large.rows.slice(1, -1).map(row => row.slice(1, -1));
		assert.equal(symbol[19], "1".repeat(40));
		assert.equal(symbol[20], "10".repeat(20));

		assert.isNull(encodeBarcode("x".repeat(60), "datamatrix", {rectangular: true}));
	});
});

describe("Et2Barcode", () =>
{
	it("draws a Data Matrix by default", async() =>
	{
		const element = await fixture<Et2Barcode>(html`<et2-barcode value="EGroupware"></et2-barcode>`);

		const image = element.shadowRoot.querySelector("svg");
		assert.instanceOf(image, SVGSVGElement);
		// 18 modules of 5 pixels
		assert.equal(image.getAttribute("width"), "90");
		assert.equal(image.getAttribute("height"), "90");
		assert.equal(image.getAttribute("aria-label"), "EGroupware");
		assert.isAbove(image.querySelectorAll("rect").length, 0);
		assert.equal(element.shadowRoot.querySelector("[part=text]").textContent, "EGroupware");
	});

	it("draws one rectangle per bar of a linear barcode", async() =>
	{
		const element = await fixture<Et2Barcode>(html`
            <et2-barcode value="400638133393" codeType="ean13" barWidth="2" barHeight="40"></et2-barcode>`);

		const image = element.shadowRoot.querySelector("svg");
		// 95 modules and 20 of quiet zone, 2 pixels each
		assert.equal(image.getAttribute("width"), "230");
		assert.equal(image.getAttribute("height"), "40");
		// EAN 13 has 30 bars: 3 guards of 2 and 1 of 2, plus 2 per digit
		assert.lengthOf(image.querySelectorAll("rect"), 30);
		const first = image.querySelector("rect");
		assert.equal(first.getAttribute("x"), "20");
		assert.equal(first.getAttribute("width"), "2");
		assert.equal(element.shadowRoot.querySelector("[part=text]").textContent, "4006381333931");
	});

	it("shows nothing for a value the type can not encode", async() =>
	{
		const element = await fixture<Et2Barcode>(html`<et2-barcode value="no digits" codeType="ean13"></et2-barcode>`);
		assert.isNull(element.shadowRoot.querySelector("svg"));

		element.set_value("400638133393");
		await elementUpdated(element);
		assert.isNotNull(element.shadowRoot.querySelector("svg"));

		element.set_value("");
		await elementUpdated(element);
		assert.isNull(element.shadowRoot.querySelector("svg"));
	});

	it("sets the colours and hides the text", async() =>
	{
		const element = await fixture<Et2Barcode>(html`
            <et2-barcode value="12345" codeType="code39" bgColor="#ffffcc" barColor="#003366" noText></et2-barcode>`);

		const base = <HTMLElement>element.shadowRoot.querySelector("[part=base]");
		assert.equal(base.style.getPropertyValue("--background-color"), "#ffffcc");
		assert.equal(base.style.getPropertyValue("--bar-color"), "#003366");
		assert.equal(getComputedStyle(element.shadowRoot.querySelector("rect")).fill, "rgb(0, 51, 102)");
		assert.isNull(element.shadowRoot.querySelector("[part=text]"));
	});

	it("draws a QR code with Shoelace's QR code", async() =>
	{
		const element = await fixture<Et2Barcode>(html`
            <et2-barcode value="https://www.egroupware.org/" codeType="qr" size="100" errorCorrection="m"
                         barColor="#003366"></et2-barcode>`);
		const qr = <HTMLElement & {value : string, size : number, fill : string, background : string, errorCorrection : string, updateComplete : Promise<boolean>}>
			element.shadowRoot.querySelector("sl-qr-code");
		assert.isNotNull(qr);
		await qr.updateComplete;

		assert.equal(qr.value, "https://www.egroupware.org/");
		assert.equal(qr.size, 100);
		assert.equal(qr.fill, "#003366");
		assert.equal(qr.background, "white");
		assert.equal(qr.errorCorrection, "M");
		assert.isNull(element.shadowRoot.querySelector("svg"));
		assert.equal(element.shadowRoot.querySelector("[part=text]").textContent, "https://www.egroupware.org/");

		// the canvas is drawn, at twice the size for high density screens
		const canvas = qr.shadowRoot.querySelector("canvas");
		assert.equal(canvas.width, 200);
		const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
		let dark = 0;
		for(let i = 0; i < pixels.length; i += 4)
		{
			dark += pixels[i] < 128 ? 1 : 0;
		}
		assert.isAbove(dark, 0);
	});

	it("shows no QR code without a value, and falls back to error correction H", async() =>
	{
		const element = await fixture<Et2Barcode>(html`<et2-barcode codeType="QR" errorCorrection="x"></et2-barcode>`);
		assert.isNull(element.shadowRoot.querySelector("sl-qr-code"));

		element.set_value("EGroupware");
		await elementUpdated(element);
		const qr = <HTMLElement & {errorCorrection : string, size : number}>element.shadowRoot.querySelector("sl-qr-code");
		assert.equal(qr.errorCorrection, "H");
		assert.equal(qr.size, 128);
	});

	it("takes the value from the content and the legacy attributes from a template", async() =>
	{
		const element = <Et2Barcode>document.createElement("et2-barcode");
		element.id = "code";
		element.setArrayMgr("content", new et2_arrayMgr({code: 4006381333931}));
		element.transformAttributes({id: "code", code_type: "code128", format: "css", barWidth: "3", barHeight: "20"});
		document.body.append(element);
		await elementUpdated(element);

		assert.equal(element.codeType, "code128");
		assert.equal(element.get_value(), "4006381333931");
		const image = element.shadowRoot.querySelector("svg");
		assert.equal(image.getAttribute("height"), "20");
		assert.equal(Number(image.getAttribute("width")) % 3, 0);
		element.remove();
	});
});
