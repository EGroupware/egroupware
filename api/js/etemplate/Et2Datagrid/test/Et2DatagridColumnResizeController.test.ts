import {assert, fixture, html} from "@open-wc/testing";
import {LitElement} from "lit";
import interact from "@interactjs/interactjs";
import {Et2DatagridColumnResizeController} from "../Et2DatagridColumnResizeController";

/**
 * Contract: the column resize handles of a grid are bound to interact.js only while the grid is in
 * the document.
 *
 * Why it matters: interact.js keeps every bound element in a global list until it is unset. A
 * handle bound while its grid is out of the document keeps the grid, its rows and everything
 * referenced from there alive for as long as the page lives, eg. a list in a portlet whose content
 * is reloaded.
 *
 * Setup: a minimal Lit host rendering two handles in its shadow root, with the one method the
 * controller asks besides the handles (`_isColumnResizeDisabled()`). Whether a handle is bound is
 * read from interact.js itself (`interact.isSet()`).
 */
class TestResizeHost extends LitElement
{
	resizeController = new Et2DatagridColumnResizeController(<any>this);

	_isColumnResizeDisabled()
	{
		return false;
	}

	render()
	{
		return html`
            <div class="dg-col-resize-handle" data-column-index="0"></div>
            <div class="dg-col-resize-handle" data-column-index="1"></div>`;
	}
}

customElements.define("test-datagrid-resize-host", TestResizeHost);

function handles(host : TestResizeHost) : HTMLElement[]
{
	return Array.from(host.shadowRoot.querySelectorAll(".dg-col-resize-handle"));
}

describe("Et2DatagridColumnResizeController", () =>
{
	it("binds the handles of a grid in the document", async() =>
	{
		const host = <TestResizeHost>await fixture(html`<test-datagrid-resize-host></test-datagrid-resize-host>`);
		await host.updateComplete;

		assert.equal(handles(host).length, 2);
		assert.isTrue(handles(host).every(handle => interact.isSet(handle)), "handles not bound");
	});

	it("leaves no handle bound once the grid is removed", async() =>
	{
		const host = <TestResizeHost>await fixture(html`<test-datagrid-resize-host></test-datagrid-resize-host>`);
		await host.updateComplete;
		const removed = handles(host);

		host.remove();
		// removing requests a render, which must not bind them again
		await host.updateComplete;
		await host.updateComplete;

		assert.isFalse(removed.some(handle => interact.isSet(handle)), "a handle of the removed grid is still bound");
	});

	it("binds the handles again when the grid is put back into the document", async() =>
	{
		const host = <TestResizeHost>await fixture(html`<test-datagrid-resize-host></test-datagrid-resize-host>`);
		await host.updateComplete;
		const parent = host.parentElement;

		host.remove();
		await host.updateComplete;
		parent.append(host);
		await host.updateComplete;

		assert.isTrue(handles(host).every(handle => interact.isSet(handle)), "handles not bound again");
		host.remove();
		await host.updateComplete;
	});
});
