/**
 * Test file for the invoker button that Et2InvokerMixin adds (Et2Url, Et2UrlEmail, Et2UrlPhone,
 * Et2UrlFax and Et2Password)
 */
import {assert, elementUpdated, fixture, html} from '@open-wc/testing';
import {Et2UrlFax} from "../Et2UrlFax";
import "../Et2UrlFax";
import * as sinon from "sinon";

let imageUrl : string | null = null;
const egw = {
	debug: () => {},
	lang: i => i,
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	preference: () => null,
	image: () => imageUrl,
};
window.egw = function() { return egw; } as any;
Object.assign(window.egw, egw);
// @ts-ignore
window.egwIsMobile = () => false;

let element : Et2UrlFax;

async function before()
{
	element = await fixture<Et2UrlFax>(html`
        <et2-url-fax></et2-url-fax>
	`);
	sinon.stub(element, "egw").returns(egw);
	await elementUpdated(element);
	return element;
}

describe("Invoker button", () =>
{
	beforeEach(async() =>
	{
		imageUrl = null;
		await before();
	});

	it("shows a textual label as text", async() =>
	{
		// @ts-ignore protected
		element._invokerLabel = "<b>x</b>";
		await elementUpdated(element);
		// @ts-ignore protected
		const invoker = element._invokerNode;
		assert.equal(invoker.textContent, "<b>x</b>");
		assert.isNull(invoker.querySelector("b"));
	});

	it("shows an image url as one et2-image, whatever characters the url contains", async() =>
	{
		// Characters a VFS file or directory name may contain unencoded
		imageUrl = "/egroupware/webdav.php/images/a><b/id=injected>/x'y=z/@.svg";
		// @ts-ignore protected
		element._invokerLabel = "@ ";
		await elementUpdated(element);
		// @ts-ignore protected
		const invoker = element._invokerNode;
		assert.isNull(invoker.querySelector("#injected"));
		assert.equal(invoker.children.length, 1);
		assert.equal(invoker.firstElementChild?.localName, "et2-image");
		assert.equal(invoker.firstElementChild?.getAttribute("src"), imageUrl);
	});
});
