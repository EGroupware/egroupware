/**
 * Test file for Etemplate webComponent Progress
 */
import {assert, elementUpdated, fixture, html} from "@open-wc/testing";
import * as sinon from "sinon";
import "@shoelace-style/shoelace/dist/components/progress-bar/progress-bar.js";
import {et2_arrayMgr} from "../../et2_core_arrayMgr";
import "../Et2Progress";
import type {Et2Progress} from "../Et2Progress";

// Stub global egw
// @ts-ignore
const egw = {
	debug: () => {},
	lang: i => i + "",
	link: i => i,
	open_link: () => {},
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	webserverUrl: ""
};
window.egw = function() {return egw};
Object.assign(window.egw, egw);

describe("Et2Progress", () =>
{
	afterEach(() => sinon.restore());

	it("shows the value as percentage on the bar and in the tooltip", async() =>
	{
		const element = await fixture<Et2Progress>(html`<et2-progress></et2-progress>`);
		element.set_value(40);
		await elementUpdated(element);

		const bar = element.shadowRoot.querySelector("sl-progress-bar");
		assert.equal(bar.getAttribute("value"), "40");
		assert.equal(element.title, "40%");
	});

	it("accepts a value with a trailing % and a max", async() =>
	{
		const element = await fixture<Et2Progress>(html`<et2-progress max="200"></et2-progress>`);
		element.value = "50%";
		await elementUpdated(element);

		assert.equal(element.percentage, 25);
		assert.equal(element.title, "25%");
	});

	it("keeps the bar between 0 and 100%", async() =>
	{
		const element = await fixture<Et2Progress>(html`<et2-progress></et2-progress>`);
		element.value = 150;
		assert.equal(element.percentage, 100);
		element.value = -5;
		assert.equal(element.percentage, 0);
		element.value = "";
		assert.equal(element.percentage, 0);
	});

	it("has no track shadow, unless --track-shadow sets one", async() =>
	{
		const container = await fixture<HTMLElement>(html`
            <div>
                <et2-progress value="50"></et2-progress>
                <et2-progress value="50" style="--track-shadow: inset 0 0.1em 0.2em rgb(255, 0, 0)"></et2-progress>
            </div>`);
		const [plain, shadowed] = Array.from(container.querySelectorAll<Et2Progress>("et2-progress"));
		await elementUpdated(plain);
		await elementUpdated(shadowed);
		const track = (p : Et2Progress) =>
		{
			const bar = p.shadowRoot.querySelector("sl-progress-bar");
			return getComputedStyle(bar.shadowRoot.querySelector("[part~=base]")).boxShadow;
		};

		assert.equal(track(plain), "none");
		assert.include(track(shadowed), "rgb(255, 0, 0)");
	});

	it("uses the label as tooltip", async() =>
	{
		const element = await fixture<Et2Progress>(html`<et2-progress label="1 GB of 4 GB"></et2-progress>`);
		element.value = 25;
		await elementUpdated(element);

		assert.equal(element.title, "1 GB of 4 GB");
	});

	it("takes value and label from the content, like a template does", async() =>
	{
		const element = <Et2Progress>document.createElement("et2-progress");
		element.setArrayMgr("content", new et2_arrayMgr({quota: "1 GB of 4 GB", percent: 25}));
		element.transformAttributes({value: "@percent", label: "@quota"});
		document.body.append(element);
		await elementUpdated(element);

		assert.equal(element.percentage, 25);
		assert.equal(element.title, "1 GB of 4 GB");
		element.remove();
	});

	it("opens its href on click, once", async() =>
	{
		const open = sinon.spy(<any>window.egw, "open_link");
		const element = await fixture<Et2Progress>(html`
            <et2-progress href="/index.php?menuaction=test" extraLinkTarget="_blank"></et2-progress>`);

		element.click();

		assert.isTrue(open.calledOnceWith("/index.php?menuaction=test", "_blank", ""));
	});

	it("does not open anything without href", async() =>
	{
		const open = sinon.spy(<any>window.egw, "open_link");
		const element = await fixture<Et2Progress>(html`<et2-progress></et2-progress>`);

		element.click();

		assert.isTrue(open.notCalled);
	});

	it("runs an onclick handler, which can stop the link", async() =>
	{
		const open = sinon.spy(<any>window.egw, "open_link");
		const element = await fixture<Et2Progress>(html`<et2-progress href="/index.php"></et2-progress>`);
		const onclick = sinon.stub().returns(false);
		element.onclick = onclick;

		element.click();

		assert.isTrue(onclick.calledOnce);
		assert.isTrue(open.notCalled);
	});
});
