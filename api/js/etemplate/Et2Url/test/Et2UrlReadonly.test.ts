/**
 * EGroupware eTemplate2 - Readonly URL widget tests
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @link https://www.egroupware.org
 */

import {assert, fixture, html} from "@open-wc/testing";
import {Et2UrlReadonly} from "../Et2UrlReadonly";

const egw = {
	debug: () => {},
	lang: value => value,
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	preference: () => ""
};

window.egw = function() { return egw; } as any;
Object.assign(window.egw, egw);
window.egwIsMobile = () => false;

describe("Et2UrlReadonly", () =>
{
	/**
	 * Contract: a label and a value are both shown, the label as a field label.
	 * Setup: a readonly url with a label, as an edit template rendered readonly has.
	 * Pass: the label is a <label>, the value is in the shown value slot, and no link uses the label as its text.
	 */
	it("shows label and value", async() =>
	{
		const element = await fixture<Et2UrlReadonly>(html`
            <et2-url_ro label="Website" value="https://www.egroupware.org"></et2-url_ro>
		`);
		assert.instanceOf(element, Et2UrlReadonly);

		const shadow = element.shadowRoot;
		assert.equal(shadow.querySelector("label")?.textContent, "Website");
		assert.isNotNull(shadow.querySelector('slot[part="form-control-value"]'), "value slot is rendered");
		assert.isNull(shadow.querySelector("a"), "label is not used as link text");
		assert.include(element.textContent, "https://www.egroupware.org");
	});

	/**
	 * Contract: labelAsLink uses the label as the link text, with the value as where it goes.
	 * Pass: a single link with the label as text and the value as href.
	 */
	it("uses the label as link text with labelAsLink", async() =>
	{
		const element = await fixture<Et2UrlReadonly>(html`
            <et2-url_ro label="EGroupware" value="https://www.egroupware.org" labelAsLink></et2-url_ro>
		`);
		assert.instanceOf(element, Et2UrlReadonly);

		const link = element.shadowRoot.querySelector("a");
		assert.isNotNull(link, "label is rendered as a link");
		assert.equal(link.textContent, "EGroupware");
		assert.equal(link.getAttribute("href"), "https://www.egroupware.org");
	});
});
