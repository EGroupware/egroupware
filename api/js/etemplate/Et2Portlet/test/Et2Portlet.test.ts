/**
 * Tests for Et2Portlet (`et2-portlet`): releasing a portlet that is removed from the page
 *
 * A portlet's content is an etemplate loaded into the portlet element (after a reload) or into a
 * form that is a direct child of it (as loaded with the page). etemplate2 keeps every loaded
 * etemplate in a global registry until it is cleared, and interact.js keeps every element set up
 * for moving and resizing until it is unset. Both would keep a removed portlet alive.
 *
 * Behaviour under test:
 * - removing the portlet clears the etemplates loaded into it or into its direct children, and
 *   unsets its interact.js set-up
 * - moving the portlet (re-parenting it within the same task) keeps both
 * - an etemplate registered under the same DOM id for another element is not cleared
 *
 * Setup strategy:
 * Real etemplate2 objects, which are not loaded, registered by hand the way loading registers
 * them; their clear() then does its real work (empty the container, leave the registry).
 * Assertions compare in JS and assert booleans or counts, never DOM nodes.
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @link https://www.egroupware.org
 */
import {assert, fixture, html} from "@open-wc/testing";
// Home's app first, as on the page: Et2Portlet and the portlets of Home import each other
import "../../../../../home/js/app";
import interact from "@interactjs/interactjs";
import {etemplate2} from "../../etemplate2";
import {Et2Portlet} from "../Et2Portlet";

const TEMPLATE = "test.portlet_content";

/** register a not loaded etemplate2 for a container, as loading one does */
function register(container : HTMLElement) : etemplate2
{
	const et = new etemplate2(container);
	const registry = (<any>etemplate2)._byTemplate;
	(registry[TEMPLATE] = registry[TEMPLATE] || []).push(et);
	return et;
}

function registered(et : etemplate2) : boolean
{
	return etemplate2.getByTemplate(TEMPLATE).includes(et);
}

/** wait longer than the task in which a moved portlet connects again */
function nextTask() : Promise<void>
{
	return new Promise(resolve => setTimeout(resolve, 20));
}

describe("Et2Portlet removal", () =>
{
	let host : HTMLElement;
	let portlet : Et2Portlet;
	let form : HTMLFormElement;

	beforeEach(async() =>
	{
		host = await fixture(html`
            <div style="display: grid; grid-auto-columns: 10em; grid-auto-rows: 10em; gap: 0.5em;">
                <et2-portlet id="home-index_portlets_portlet_1">
                    <form id="portlet_1"></form>
                </et2-portlet>
            </div>`);
		portlet = <Et2Portlet>host.querySelector("et2-portlet");
		form = <HTMLFormElement>portlet.querySelector("form");
		await portlet.updateComplete;
		// set up for moving & resizing once connected and rendered
		await nextTask();
	});

	afterEach(() =>
	{
		delete (<any>etemplate2)._byTemplate[TEMPLATE];
	});

	it("is set up for moving and resizing while on the page", () =>
	{
		assert.isTrue(interact.isSet(portlet), "interact.js set-up");
	});

	it("clears its content and unsets interact.js once removed", async() =>
	{
		const own = register(portlet);
		const inForm = register(form);
		form.append(document.createElement("span"));

		portlet.remove();
		await nextTask();

		assert.isFalse(registered(own), "etemplate loaded into the portlet is still registered");
		assert.isFalse(registered(inForm), "etemplate loaded into the portlet's form is still registered");
		assert.equal(form.childElementCount, 0, "content of the form was not cleared");
		assert.isFalse(interact.isSet(portlet), "interact.js still keeps the portlet");
	});

	it("keeps its content when moved", async() =>
	{
		const own = register(portlet);
		const inForm = register(form);
		const other = document.createElement("div");
		host.append(other);

		other.append(portlet);
		await nextTask();

		assert.isTrue(portlet.isConnected, "portlet is on the page");
		assert.isTrue(registered(own), "etemplate loaded into the portlet was cleared");
		assert.isTrue(registered(inForm), "etemplate loaded into the portlet's form was cleared");
		assert.isTrue(interact.isSet(portlet), "interact.js set-up was dropped");
	});

	it("does not clear another element's etemplate with the same DOM id", async() =>
	{
		const elsewhere = document.createElement("div");
		elsewhere.id = portlet.getAttribute("id");
		const other = register(elsewhere);

		portlet.remove();
		await nextTask();

		assert.isTrue(registered(other), "etemplate of another element was cleared");
	});
});
