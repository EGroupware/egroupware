import {assert, fixture, html} from "@open-wc/testing";
import {EgwMenuShoelace} from "../EgwMenuShoelace";
import {egwMenuItem} from "../egw_menu";
// the app registers et2-menu-item elsewhere, EgwMenuShoelace does not import it itself
import "../../etemplate/Et2MenuItem/Et2MenuItem";

/**
 * EgwMenuShoelace shows an action's hint - eg. why it is disabled - as the menu item's tooltip
 * (Et2Widget statustext) and accessible description.
 *
 * An action without a hint arrives with hint "" or false (EgwAction's default), which must not
 * produce an empty tooltip.
 */
describe("EgwMenuShoelace - action hints", () =>
{
	let bound : Map<Element, string>;

	beforeEach(() =>
	{
		bound = new Map();
		(<any>window).egw = {
			lang: (label : string) => label,
			image: () => "",
			tooltipBind: (element : Element, text : string) => bound.set(element, text),
			tooltipUnbind: (element : Element) => bound.delete(element),
		};
	});

	const item = (id : string, caption : string, hint : any, enabled = true) =>
	{
		const menuItem = new egwMenuItem(null, id, caption);
		menuItem.hint = hint;
		menuItem.enabled = enabled;
		return menuItem;
	};

	async function render(items : egwMenuItem[]) : Promise<EgwMenuShoelace>
	{
		const menu = new EgwMenuShoelace(items);
		const element = await fixture<EgwMenuShoelace>(html`${menu}`);
		await element.updateComplete;
		const menuItems = Array.from(element.shadowRoot.querySelectorAll("et2-menu-item"));
		await Promise.all(menuItems.map((i : any) => i.updateComplete));
		return element;
	}

	const menuItem = (menu : EgwMenuShoelace, id : string) : any =>
		menu.shadowRoot.querySelector(`[data-action-id='${id}']`);

	it("shows the hint of a disabled item as tooltip and accessible description", async() =>
	{
		const menu = await render([item("to_status_3", "Approved", "Only admins can edit this status", false)]);
		const element = menuItem(menu, "to_status_3");

		assert.isTrue(element.disabled, "the item stays disabled");
		assert.equal(element.statustext, "Only admins can edit this status");
		assert.equal(element.getAttribute("aria-description"), "Only admins can edit this status");
		assert.equal(bound.get(element), "Only admins can edit this status", "the tooltip is bound");
	});

	it("adds no tooltip for an item without a hint", async() =>
	{
		const menu = await render([item("empty", "Empty hint", ""), item("false", "Default hint", false)]);

		for(const id of ["empty", "false"])
		{
			const element = menuItem(menu, id);
			assert.notOk(element.statustext, `${id}: no statustext`);
			assert.isFalse(element.hasAttribute("aria-description"), `${id}: no aria-description`);
			assert.isFalse(bound.has(element), `${id}: no tooltip bound`);
		}
	});
});
