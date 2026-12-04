import {assert} from "@open-wc/testing";
// both of these have to come before "../app" - see MailAppImportStub's own docblock
import "./MailAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import {MailApp} from "../app";

/**
 * Contract: a label's color only reaches the list's stylesheet as a hex color.
 *
 * Why: the color is set on a mail category, which other users than the one who set it can see,
 * and MailApp.updateCustomLabelStylesheet() writes it into CSS rules of the message list.
 * Any other text could add CSS of its own there - declarations, or nested rules loading an
 * external URL depending on what a row shows.
 *
 * Setup: a MailApp without constructor, its labels given directly, a fake nm taking the stylesheet.
 */
function stylesheetFor(labels : Record<string, { name : string, color : any }>) : string[]
{
	let sheet : CSSStyleSheet | null = null;
	const app = Object.create(MailApp.prototype) as MailApp;
	Object.assign(app, {
		nm : {addRowStylesheet : (style : CSSStyleSheet) => sheet = style},
		getAllLabels : () => labels,
	});

	app.updateCustomLabelStylesheet();

	return Array.from(sheet!.cssRules).map((rule) => rule.cssText);
}

describe("MailApp - label colors in the list's stylesheet", () =>
{
	it("writes a hex color for the label's dots and its row border", () =>
	{
		const rules = stylesheetFor({Work : {name : "Work", color : "#4615E7"}});

		assert.lengthOf(rules, 2);
		assert.include(rules.join("\n"), "--cat-Work-color: #4615E7");
		assert.include(rules.join("\n"), "--mail-left-border-color: #4615E7");
	});

	it("writes nothing for a color that is anything else", () =>
	{
		const rules = stylesheetFor({
			declaration : {name : "x", color : "red; background: url(https://example.org/)"},
			nested : {name : "x", color : '#fff; tr[data-row-id^="1"] { background: url(https://example.org/1) }'},
			closing : {name : "x", color : "#fff}"},
			named : {name : "x", color : "red"},
			none : {name : "x", color : ""},
			missing : {name : "x", color : undefined},
		});

		assert.deepEqual(rules, []);
	});

	it("cssColor() accepts the hex notations only", () =>
	{
		["#abc", "#abcd", "#4615E7", "#4615e780", " #4615E7 "].forEach((color) =>
			assert.equal(MailApp.cssColor(color), color.trim()));
		["#12", "#12345", "#ggg", "4615E7", "rgb(1,2,3)", "var(--x)", null, 7, {}].forEach((color) =>
			assert.equal(MailApp.cssColor(color), "", String(color)));
	});
});
