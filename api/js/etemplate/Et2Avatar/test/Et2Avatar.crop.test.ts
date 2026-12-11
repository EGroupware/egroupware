import {assert, fixture, html} from "@open-wc/testing";
import "../Et2Avatar";
import type {Et2Avatar} from "../Et2Avatar";
import {cropperStyles} from "../cropperStyles";

/**
 * Contract: an <et2-avatar crop> (the one in the edit avatar dialog) crops its image with a square
 * crop box that starts out as large as the image allows, can rotate and reset, and picks up a
 * replacement image in the same cropper.  An avatar without crop carries neither a cropper nor
 * the cropper styles.
 *
 * Images are generated in the test as data URLs, so no network is involved:
 *   - QUAD: 400x240, red / blue on top, green / yellow below (left / right)
 *   - SQUARE: 300x300, plain purple
 * The cropped canvas is in image pixels, so its size and corner colours do not depend on how
 * large the avatar is drawn.
 *
 * Environment: no real egw - the widget only needs the stubbed entry points below.
 */

const egwStub = {
	lang: i => i === null || typeof i === "undefined" ? "" : String(i),
	preference: () => null,
	webserverUrl: "",
	debug: () => {},
	ajaxUrl: url => url,
	decodePath: url => url,
	link: l => l,
	image: () => "",
	request: () => Promise.resolve({}),
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	getSessionItem: () => null,
	setSessionItem: () => {},
	removeSessionItem: () => {},
	window: window
};
// @ts-ignore - the widget reads the global egw as well as its own this.egw()
window.egw = egwStub;

function makeImage(width : number, height : number, quarters : string[]) : string
{
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext("2d");
	const w = width / 2, h = height / 2;
	[[0, 0], [w, 0], [0, h], [w, h]].forEach(([x, y], i) =>
	{
		ctx.fillStyle = quarters[i];
		ctx.fillRect(x, y, w, h);
	});
	return canvas.toDataURL("image/png");
}

const QUAD = makeImage(400, 240, ["#ff0000", "#0000ff", "#00ff00", "#ffff00"]);
const SQUARE = makeImage(300, 300, ["#800080", "#800080", "#800080", "#800080"]);

/** Colour name of the pixel a little inside the canvas' top-left corner */
function topLeft(canvas : HTMLCanvasElement) : string
{
	const [r, g, b] = canvas.getContext("2d").getImageData(3, 3, 1, 1).data;
	const names = {red: [255, 0, 0], blue: [0, 0, 255], green: [0, 255, 0], yellow: [255, 255, 0], purple: [128, 0, 128]};
	for(const [name, [nr, ng, nb]] of Object.entries(names))
	{
		if(Math.abs(r - nr) < 40 && Math.abs(g - ng) < 40 && Math.abs(b - nb) < 40)
		{
			return name;
		}
	}
	return `rgb(${r},${g},${b})`;
}

function hasCropperStyles(avatar : Et2Avatar) : boolean
{
	return avatar.shadowRoot.adoptedStyleSheets.includes(cropperStyles.styleSheet);
}

async function cropping(image : string) : Promise<Et2Avatar>
{
	const avatar = <Et2Avatar>await fixture(html`
        <et2-avatar crop shape="square" size="8em" .image=${image}></et2-avatar>`);
	await avatar.updateComplete;
	await avatar.cropperComplete;
	return avatar;
}

describe("Et2Avatar cropping", () =>
{
	it("an avatar without crop has no cropper and no cropper styles", async() =>
	{
		const avatar = <Et2Avatar>await fixture(html`
            <et2-avatar .image=${QUAD}></et2-avatar>`);
		await avatar.updateComplete;
		await avatar.cropperComplete;

		assert.isNull(avatar.shadowRoot.querySelector(".cropper-container"));
		assert.isFalse(hasCropperStyles(avatar));
		assert.isNull(avatar.getCroppedCanvas());
	});

	it("crops a square as large as the image allows", async() =>
	{
		const avatar = await cropping(QUAD);

		assert.isNotNull(avatar.shadowRoot.querySelector(".cropper-container"));
		assert.isTrue(hasCropperStyles(avatar));
		const canvas = avatar.getCroppedCanvas();
		assert.closeTo(canvas.width, 240, 2);
		assert.closeTo(canvas.height, 240, 2);
		// centred on the 400px wide image, so it starts in the red quarter
		assert.equal(topLeft(canvas), "red");
	});

	it("rotates both ways and resets", async() =>
	{
		const avatar = await cropping(QUAD);

		avatar.rotateCrop(90);
		const right = avatar.getCroppedCanvas();
		assert.equal(topLeft(right), "green", "turned clockwise, the bottom-left quarter is top-left");
		assert.closeTo(right.width, right.height, 2, "crop stays square");

		avatar.rotateCrop(-180);
		assert.equal(topLeft(avatar.getCroppedCanvas()), "blue", "turned anticlockwise, the top-right quarter is top-left");

		avatar.resetCrop();
		const reset = avatar.getCroppedCanvas();
		assert.equal(topLeft(reset), "red");
		assert.closeTo(reset.width, 240, 2);
	});

	it("replaces the image in the same cropper", async() =>
	{
		const avatar = await cropping(QUAD);

		avatar.image = SQUARE;
		await avatar.updateComplete;
		await avatar.cropperComplete;

		assert.equal(avatar.shadowRoot.querySelectorAll(".cropper-container").length, 1);
		const canvas = avatar.getCroppedCanvas();
		assert.equal(topLeft(canvas), "purple");
		assert.closeTo(canvas.width, 300, 2);
		assert.closeTo(canvas.height, 300, 2);
	});

	it("starts a square crop once an image arrives (no photo yet, then an upload)", async() =>
	{
		const avatar = await cropping("");
		assert.isNull(avatar.getCroppedCanvas());

		avatar.image = QUAD;
		await avatar.updateComplete;
		await avatar.cropperComplete;

		const canvas = avatar.getCroppedCanvas();
		assert.closeTo(canvas.width, 240, 2);
		assert.closeTo(canvas.height, 240, 2);
	});

	it("stops cropping when crop is switched off", async() =>
	{
		const avatar = await cropping(QUAD);

		avatar.crop = false;
		await avatar.updateComplete;
		await avatar.cropperComplete;

		assert.isNull(avatar.shadowRoot.querySelector(".cropper-container"));
		assert.isNull(avatar.getCroppedCanvas());
	});
});
