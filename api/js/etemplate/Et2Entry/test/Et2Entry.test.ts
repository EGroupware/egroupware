/**
 * Tests for Et2Entry (`et2-entry` and its legacy tags `et2-contact-value`, `et2-infolog-value`, ...)
 *
 * The server loads the entry into the content as `~<id>` and sends the widget type for a field as a
 * modification of `~<id>[<field>]`.  Each test builds the element the way eTemplate does - create it, give it
 * real array managers with what the server would have sent, apply the template's attributes - and then lets it
 * create the field's widget, as loading it from the template does.
 *
 * Covered: which widget shows the field (default label, a type from the modifications, readonly variant), where
 * the value comes from (own content, the entry named by the value attribute, an entry object), compare,
 * alternate fields (first non-empty, sum, subtraction, precision, the user's decimal separator), the label, and
 * that every legacy tag is an Et2Entry.
 */
import {assert, elementUpdated, fixture, html} from "@open-wc/testing";
import {et2_arrayMgr, et2_readonlysArrayMgr} from "../../et2_core_arrayMgr";
import "../../Et2Description/Et2Description";
import "../../Et2Date/Et2DateReadonly";
import "../Et2Entry";
import {Et2Entry} from "../Et2Entry";

let preferences : { [name : string] : any } = {};

// Stub global egw
// @ts-ignore
const egw = {
	debug: () => {},
	lang: i => i + "",
	preference: (name : string) => preferences[name],
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	webserverUrl: ""
};
window.egw = function() {return egw};
Object.assign(window.egw, egw);

/**
 * Content of a contact being edited, plus the entry the server loaded for it
 */
const CONTENT = {
	contact_id: 5,
	"~contact_id": {n_fn: "Test Person", bday: "1995-07-28", email: "test@example.invalid", org_name: "Test Org"},
	"~other": {n_fn: "Other Person"},
	chrgs1: "1.5",
	chrgs2: "2.25",
	empty: ""
};

/**
 * Create an entry element the way eTemplate does and let it create its field's widget
 */
async function entry(tag : string, attrs : { [name : string] : any }, modifications : object = {},
					 content : object = CONTENT) : Promise<Et2Entry & any>
{
	const element = <Et2Entry & any>document.createElement(tag);
	element.setArrayMgr("content", new et2_arrayMgr(content));
	element.setArrayMgr("modifications", new et2_arrayMgr(modifications));
	element.setArrayMgr("readonlys", new et2_readonlysArrayMgr({}));
	element.transformAttributes(attrs);
	await fixture(html`
        <div></div>`).then(div => div.append(element));
	element.loadFromXML();
	await elementUpdated(element);
	return element;
}

/** The widget showing the field */
const field = (element : any) : any => element.querySelector(":scope > *");

/** Text the field's widget shows */
const shown = async(element : any) : Promise<string> =>
{
	const widget = field(element);
	await elementUpdated(widget);
	return (widget.shadowRoot?.textContent || widget.textContent || "").trim();
};

describe("Et2Entry", () =>
{
	beforeEach(() =>
	{
		preferences = {};
	});

	it("registers every legacy tag as an Et2Entry", () =>
	{
		for(const tag of ["et2-entry", "et2-contact-value", "et2-contact-account", "et2-contact-template",
			"et2-infolog-value", "et2-tracker-value", "et2-records-value"])
		{
			assert.instanceOf(document.createElement(tag), Et2Entry, tag);
		}
	});

	describe("field widget", () =>
	{
		it("shows a field without modifications as a label, with the field's value", async() =>
		{
			const element = await entry("et2-contact-value", {id: "contact_id", field: "n_fn"});

			assert.equal(field(element).localName, "et2-label");
			assert.equal(field(element).id, "~contact_id[n_fn]");
			assert.equal(field(element).value, "Test Person");
		});

		it("uses the widget type the server sent for the field, readonly by default", async() =>
		{
			const element = await entry("et2-contact-value", {id: "contact_id", field: "bday"},
				{"~contact_id[bday]": {type: "date"}});

			assert.equal(field(element).localName, "et2-date_ro", "legacy type 'date' should become et2-date, readonly");
			assert.equal(field(element).value, "1995-07-28");
		});

		it("stays readonly when loaded from a template without readonly, editable only if it says so", async() =>
		{
			const xml = (attrs : string) => new DOMParser().parseFromString("<et2-contact-value " + attrs + "/>", "text/xml").documentElement;
			for(const [attrs, tag] of [["", "et2-date_ro"], ['readonly="false"', "et2-date"]])
			{
				const element = <any>document.createElement("et2-contact-value");
				element.setArrayMgr("content", new et2_arrayMgr(CONTENT));
				element.setArrayMgr("modifications", new et2_arrayMgr({"~contact_id[bday]": {type: "date"}}));
				element.setArrayMgr("readonlys", new et2_readonlysArrayMgr({}));
				element.transformAttributes({id: "contact_id", field: "bday"});
				// what loadWebComponent() sets from empty readonlys and a not readonly parent
				element.readonly = false;
				element.loadFromXML(xml(attrs));

				assert.equal(field(element).localName, tag, attrs || "no readonly attribute");
			}
		});

		it("does not prefix an id that already has the prefix", async() =>
		{
			const element = await entry("et2-entry", {id: "~contact_id", field: "org_name"});

			assert.equal(field(element).id, "~contact_id[org_name]");
			assert.equal(field(element).value, "Test Org");
		});

		it("takes the entry named by the value attribute, if its own content has nothing", async() =>
		{
			const element = await entry("et2-contact-value", {id: "widget", value: "other", field: "n_fn"});

			assert.equal(field(element).id, "~widget[n_fn]");
			assert.equal(field(element).value, "Other Person");
		});

		it("takes the field from an entry object given as value", async() =>
		{
			const element = await entry("et2-entry", {id: "widget", field: "n_fn"});
			element.value = {n_fn: "Given Person"};
			element.loadField();
			await elementUpdated(element);

			assert.equal(field(element).value, "Given Person");
			assert.lengthOf(element.querySelectorAll(":scope > *"), 1, "reloading should replace the field's widget");
		});

		it("shows nothing for an entry that was not found", async() =>
		{
			const element = await entry("et2-contact-value", {id: "no_value", field: "email"});

			assert.equal(field(element).localName, "et2-label");
			assert.equal(await shown(element), "");
		});
	});

	describe("compare", () =>
	{
		it("shows X if the field equals compare", async() =>
		{
			const element = await entry("et2-contact-value", {id: "contact_id", field: "n_fn", compare: "Test Person"});

			assert.equal(field(element).value, "X");
		});

		it("shows nothing if the field differs from compare", async() =>
		{
			const element = await entry("et2-contact-value", {id: "contact_id", field: "n_fn", compare: "Somebody"});

			assert.equal(field(element).value, "");
		});
	});

	describe("alternate fields", () =>
	{
		it("shows the first non-empty alternate field", async() =>
		{
			const element = await entry("et2-infolog-value", {id: "info_id", alternate_fields: "empty:chrgs2:chrgs1"});

			assert.equal(field(element).value, "2.25");
		});

		it("adds them up for field sum, with 2 decimals by default", async() =>
		{
			const element = await entry("et2-infolog-value", {id: "info_id", field: "sum", alternateFields: "chrgs1:chrgs2"});

			assert.equal(field(element).value, "3.75");
		});

		it("subtracts a field prefixed with -", async() =>
		{
			const element = await entry("et2-infolog-value", {id: "info_id", field: "sum", alternateFields: "chrgs1:-chrgs2"});

			assert.equal(field(element).value, "-0.75");
		});

		it("counts an empty or missing field as 0", async() =>
		{
			const element = await entry("et2-infolog-value", {id: "info_id", field: "sum", alternateFields: "chrgs1:empty:missing"});

			assert.equal(field(element).value, "1.50");
		});

		it("rounds to precision", async() =>
		{
			const element = await entry("et2-infolog-value", {
				id: "info_id", field: "sum", alternateFields: "chrgs1:chrgs2", precision: "1"
			});

			assert.equal(field(element).value, "3.8");
		});

		it("rounds to precision 0", async() =>
		{
			const element = await entry("et2-infolog-value", {
				id: "info_id", field: "sum", alternateFields: "chrgs1:chrgs2", precision: "0"
			});

			assert.equal(field(element).value, "4");
		});

		it("uses the decimal separator of the user's number format", async() =>
		{
			preferences.number_format = ",.";
			const element = await entry("et2-infolog-value", {id: "info_id", field: "sum", alternateFields: "chrgs1:chrgs2"});

			assert.equal(field(element).value, "3,75");
		});
	});

	describe("label", () =>
	{
		it("shows the label before the field", async() =>
		{
			const element = await entry("et2-contact-value", {id: "contact_id", field: "n_fn", label: "Name:"});

			assert.equal(element.shadowRoot.querySelector("[part=label]")?.textContent, "Name:");
		});

		it("places the field at a %s in the label", async() =>
		{
			const element = await entry("et2-contact-value", {id: "contact_id", field: "n_fn", label: "Name %s here"});

			assert.equal(element.shadowRoot.querySelector("[part=label]")?.textContent, "Name ");
			assert.equal(element.shadowRoot.querySelector("[part=label-after]")?.textContent, " here");
		});
	});
});
