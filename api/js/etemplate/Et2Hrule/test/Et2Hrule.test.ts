/**
 * Test file for Etemplate webComponent Hrule
 */
import {assert, elementUpdated, fixture, html} from "@open-wc/testing";
import "../Et2Hrule";
import type {Et2Hrule} from "../Et2Hrule";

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

describe("Et2Hrule", () =>
{
	it("draws a line and is a separator", async() =>
	{
		const element = await fixture<Et2Hrule>(html`<et2-hrule></et2-hrule>`);

		assert.equal(element.getAttribute("role"), "separator");
		const base = element.shadowRoot.querySelector<HTMLElement>("[part=base]");
		const line = getComputedStyle(base, "::before");
		assert.notEqual(line.borderTopStyle, "none", "the line is drawn");
		assert.isNull(element.shadowRoot.querySelector("[part=label]"), "no label without one set");
	});

	it("shows a label in the line", async() =>
	{
		const element = await fixture<Et2Hrule>(html`<et2-hrule label="Address"></et2-hrule>`);

		assert.equal(element.shadowRoot.querySelector("[part=label]")?.textContent, "Address");
		const base = element.shadowRoot.querySelector<HTMLElement>("[part=base]");
		assert.notEqual(getComputedStyle(base, "::after").display, "none", "a line on both sides of the label");
	});

	it("takes the full width of its container", async() =>
	{
		const container = await fixture<HTMLElement>(html`<div style="width: 20em"><et2-hrule></et2-hrule></div>`);
		const element = <Et2Hrule>container.querySelector("et2-hrule");
		await elementUpdated(element);

		assert.equal(element.offsetWidth, container.offsetWidth);
	});
});
