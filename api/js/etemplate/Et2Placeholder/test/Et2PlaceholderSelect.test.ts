import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import {Et2PlaceholderSelect, PlaceholderList} from "../Et2PlaceholderSelect";
import {Et2PlaceholderSnippet} from "../Et2PlaceholderSnippet";
import {Et2Dialog} from "../../Et2Dialog/Et2Dialog";

/** Placeholders the way the server sends them: lists, groups of groups, and typed fields */
const LIST : PlaceholderList = {
	addressbook: {
		contact: [
			{value: "{{n_fn}}", label: "Full name"},
			{value: "{{email}}", label: "Email"},
			{value: "{{bday}}", label: "Birthday", type: "date"}
		],
		phones: {
			work: [{value: "{{tel_work}}", label: "Business phone"}]
		}
	},
	infolog: {
		entry: [
			{value: "{{info_subject}}", label: "Subject"},
			{value: "{{info_price}}", label: "Price", type: "number"},
			{value: "{{email}}", label: "Contact email"}
		]
	},
	user: {
		user: [{value: "{{user/n_fn}}", label: "Your name"}]
	}
};

/** Stands in for a widget of the dialog's template */
function fakeWidget(value : any = "")
{
	const el = <any>document.createElement("div");
	el.value = value;
	el.helpText = "";
	el.disabled = false;
	el.updateComplete = Promise.resolve();
	el.setSelectionRange = sinon.spy();
	return el;
}

describe("Et2PlaceholderSelect", () =>
{
	let egw;
	let egw_stub;
	let widgets : { [id : string] : any };
	let element : Et2PlaceholderSelect;

	beforeEach(() =>
	{
		egw = {
			lang: (phrase : string) => phrase,
			request: sinon.stub().resolves(""),
			message: sinon.spy(),
			loading_prompt: sinon.spy(),
			langRequireApp: sinon.spy(),
			debug: () => {},
			tooltipUnbind: () => {},
			webserverUrl: "",
			window: window
		};
		// @ts-ignore
		egw_stub = sinon.stub(Et2PlaceholderSelect.prototype, "egw").returns(egw);
		Et2PlaceholderSelect.placeholders = null;

		widgets = {
			placeholder_tree: fakeWidget(),
			search: fakeWidget(),
			placeholder: fakeWidget(),
			placeholder_help: fakeWidget(),
			entry: fakeWidget({app: "addressbook", id: ""}),
			preview_content: fakeWidget(),
			preview_note: fakeWidget()
		};
		element = <Et2PlaceholderSelect>document.createElement("et2-placeholder-select");
		// @ts-ignore protected
		sinon.stub(element, "getDialogWidget").callsFake((id : string) => widgets[id]);
	});

	afterEach(() =>
	{
		egw_stub.restore();
		Et2PlaceholderSelect.placeholders = null;
	});

	/** Set the dialog up as if its template had just loaded */
	async function loaded(list = LIST)
	{
		Et2PlaceholderSelect.placeholders = list;
		// @ts-ignore protected
		sinon.stub(element, "appEgw").resolves(egw);
		// @ts-ignore protected
		await element.onTemplateLoad();
	}

	/** Labels of the tree's options, nested; a closed group still to load its children ends in "…" */
	function labels(options : any[]) : any[]
	{
		return options.map(o => o.children ? [o.label, labels(o.children)] : (o.hasChildren ? o.label + "…" : o.label));
	}

	/** Open a closed group, as the tree does: ask for its children */
	async function expand(option : any)
	{
		Object.assign(option, await widgets.placeholder_tree.autoloading(option), {open: 1});
		return option;
	}

	it("is defined and shows nothing", () =>
	{
		assert.instanceOf(element, Et2PlaceholderSelect);
		assert.instanceOf(document.createElement("et2-placeholder-snippet"), Et2PlaceholderSnippet);
	});

	it("fires et2-insert with the text, without bubbling", () =>
	{
		const callback = sinon.spy();
		const outside = sinon.spy();
		document.body.addEventListener("et2-insert", outside);
		document.body.append(element);
		try
		{
			element.addEventListener("et2-insert", (event : CustomEvent) => callback(event.detail.text));
			element.insert("{{n_fn}}");
			assert.isTrue(callback.calledOnceWith("{{n_fn}}"));
			assert.isTrue(outside.notCalled);
		}
		finally
		{
			document.body.removeEventListener("et2-insert", outside);
			element.remove();
		}
	});

	it("previews with previewEntry while its application's placeholders are shown", async() =>
	{
		element.previewEntry = {app: "addressbook", id: "5"};
		await loaded();
		assert.deepEqual(widgets.entry.value, {app: "addressbook", id: "5", query: ""});
		// @ts-ignore protected
		element.setEntryApp("infolog");
		assert.deepEqual(widgets.entry.value, {app: "infolog", id: "", query: ""});
	});

	describe("limiting the applications", () =>
	{
		it("offers only the applications in apps", () =>
		{
			element.setAttribute("apps", "addressbook, user");
			assert.deepEqual(element.apps, ["addressbook", "user"]);
			// @ts-ignore protected
			assert.deepEqual(Object.keys(element.offered(LIST)), ["addressbook", "user"]);
			element.apps = [];
			// @ts-ignore protected
			assert.equal(element.offered(LIST), LIST, "empty offers all");
		});

		it("tells the user when none of the applications has placeholders", () =>
		{
			element.apps = ["calendar"];
			// @ts-ignore protected
			assert.isNull(element.offered(LIST));
			assert.isTrue(egw.message.calledWith("No placeholders found", "error"));
		});

		it("shows only the offered applications in the tree", async() =>
		{
			// @ts-ignore protected
			element._offered = {addressbook: LIST.addressbook};
			await loaded();
			assert.deepEqual(widgets.placeholder_tree.select_options.map(o => o.label), ["addressbook"]);
		});

		it("has no merged-text button when it only inserts placeholders", () =>
		{
			const attributes = sinon.spy(Et2Dialog.prototype, "transformAttributes");
			try
			{
				// @ts-ignore protected
				element.createDialog(LIST);
				element.noMergedText = true;
				// @ts-ignore protected
				element.createDialog(LIST);
				const ids = (call) => call.args[0].buttons.map(button => button.id);
				assert.include(ids(attributes.firstCall), "insert_content");
				assert.notInclude(ids(attributes.secondCall), "insert_content");
				assert.include(ids(attributes.secondCall), "insert_placeholder");
			}
			finally
			{
				attributes.restore();
			}
		});
	});

	describe("loading the placeholders", () =>
	{
		it("asks the server once, and keeps them", async() =>
		{
			egw.request.resolves(LIST);
			// @ts-ignore protected
			assert.deepEqual(await element.loadPlaceholders(), LIST);
			// @ts-ignore protected
			await element.loadPlaceholders();
			assert.equal(egw.request.callCount, 1);
			assert.isTrue(egw.loading_prompt.calledWith("placeholder_select", false));
		});

		it("tells the user when the request fails, and clears the loading prompt", async() =>
		{
			egw.request.rejects(new Error("network"));
			sinon.stub(console, "error");
			try
			{
				// @ts-ignore protected
				assert.isNull(await element.loadPlaceholders());
			}
			finally
			{
				(<any>console.error).restore();
			}
			assert.isTrue(egw.message.calledWith("Error loading placeholders", "error"));
			assert.isTrue(egw.loading_prompt.calledWith("placeholder_select", false));
			assert.isNull(Et2PlaceholderSelect.placeholders);
		});

		it("tells the user when there are none", async() =>
		{
			egw.request.resolves([]);
			// @ts-ignore protected
			assert.isNull(await element.loadPlaceholders());
			assert.isTrue(egw.message.calledWith("No placeholders found", "error"));
		});

		it("does not show a dialog without placeholders", async() =>
		{
			egw.request.resolves({message: "Not allowed"});
			assert.isFalse(await element.show());
			assert.isNull(element.dialog);
			assert.isTrue(egw.message.calledWith("Not allowed", "error"));
		});
	});

	describe("the tree", () =>
	{
		it("shows application, group and placeholder, with only the first application open", async() =>
		{
			await loaded();
			const options = widgets.placeholder_tree.select_options;
			assert.deepEqual(labels(options), [
				["addressbook", ["contact…", "phones…"]],
				"infolog…",
				"user…"
			], "a closed group comes without its children");
			assert.equal(options[0].open, 1);
			assert.equal(options[1].open, 0);
			assert.isTrue(options[0].unselectable, "groups can't be chosen");

			await expand(options[0].children[0]);
			await expand(options[0].children[1]);
			await expand(await expand(options[1]).then(infolog => infolog.children[0]));
			assert.deepEqual(labels(options), [
				["addressbook", [
					["contact", ["Full name", "Email", "Birthday"]],
					["phones", ["work…"]]
				]],
				["infolog", [["entry", ["Subject", "Price", "Contact email"]]]],
				"user…"
			], "an opened group gets its children, its own groups closed");
			assert.equal(options[0].children[0].children[0].tooltip, "{{n_fn}}");
		});

		it("shows each application's icon", async() =>
		{
			await loaded();
			assert.deepEqual(widgets.placeholder_tree.select_options.map(o => o.icon),
				["addressbook/navbar", "infolog/navbar", "person-circle"]);
			assert.isUndefined(widgets.placeholder_tree.select_options[0].children[0].icon, "only applications have one");
		});

		it("waits for a pause in typing, and shows it is searching", async() =>
		{
			await loaded();
			const filter = sinon.spy(element, "filterTree");
			// @ts-ignore protected
			element.search("e");
			// @ts-ignore protected
			element.search("em");
			assert.isNotNull(widgets.search.querySelector("sl-spinner"), "searching");
			assert.isTrue(widgets.search.hasAttribute("aria-busy"));
			assert.equal(filter.callCount, 0, "not while typing");

			// @ts-ignore protected static
			await new Promise(resolve => setTimeout(resolve, Et2PlaceholderSelect.SEARCH_DELAY + 150));
			assert.isTrue(filter.calledOnceWith("em"));
			assert.isNull(widgets.search.querySelector("sl-spinner"), "done searching");
			assert.isFalse(widgets.search.hasAttribute("aria-busy"));
		});

		it("filters by label, placeholder and group, and opens the matches", async() =>
		{
			await loaded();
			await element.filterTree("email");
			assert.deepEqual(labels(widgets.placeholder_tree.select_options), [
				["addressbook", [["contact", ["Email"]]]],
				["infolog", [["entry", ["Contact email"]]]]
			]);
			assert.equal(widgets.placeholder_tree.select_options[1].open, 1);

			await element.filterTree("phones tel_");
			assert.deepEqual(labels(widgets.placeholder_tree.select_options), [
				["addressbook", [["phones", [["work", ["Business phone"]]]]]]
			]);
		});

		it("empties the tree before giving it new options, and keeps the newest search", async() =>
		{
			await loaded();
			const tree = widgets.placeholder_tree;
			const given = [];
			let options = tree.select_options;
			let answer : () => void;
			Object.defineProperty(tree, "select_options", {
				get: () => options,
				set: (value) => { given.push(labels(value)); options = value; }
			});
			tree.updateComplete = new Promise<void>(resolve => answer = resolve);

			const older = element.filterTree("email");
			const newer = element.filterTree("your");
			answer();
			await Promise.all([older, newer]);
			assert.deepEqual(given, [[], [["user", [["user", ["Your name"]]]]]],
				"emptied, then only the newest search's result");
		});

		it("says so when nothing matches", async() =>
		{
			await loaded();
			await element.filterTree("nothing like this");
			assert.deepEqual(labels(widgets.placeholder_tree.select_options), ["No placeholder matches"]);
		});

		it("starts with the first placeholder chosen", async() =>
		{
			await loaded();
			assert.equal(widgets.placeholder.value, "{{n_fn}}");
			assert.equal(element.value, "{{n_fn}}");
			assert.equal(widgets.placeholder_help.value, "addressbook › contact › Full name");
		});

		it("chooses the placeholder picked in the tree, and points the entry at its application", async() =>
		{
			await loaded();
			const infolog = await expand(widgets.placeholder_tree.select_options[1]);
			const id = (await expand(infolog.children[0])).children[1].value;
			widgets.placeholder_tree.value = id;
			widgets.placeholder_tree.dispatchEvent(new Event("change"));

			assert.equal(element.value, "{{info_price}}");
			assert.equal(widgets.placeholder.value, "{{info_price}}");
			assert.deepEqual(widgets.entry.value, {app: "infolog", id: "", query: ""});
			assert.isFalse(widgets.entry.disabled);
		});

		it("previews the current user's placeholders with the user's own contact", async() =>
		{
			await loaded();
			await element.filterTree("your");
			widgets.placeholder_tree.value = widgets.placeholder_tree.select_options[0].children[0].children[0].value;
			widgets.placeholder_tree.dispatchEvent(new Event("change"));

			assert.isTrue(widgets.entry.disabled);
			assert.deepEqual(widgets.entry.value, {app: "user", id: "", query: ""});
			assert.isTrue(egw.request.calledWith(Et2PlaceholderSelect.FILL_URL, ["{{user/n_fn}}", widgets.entry.value]));
		});
	});

	describe("editing the placeholder", () =>
	{
		it("says when it is custom or empty, and recognises a placeholder of the list", async() =>
		{
			await loaded();
			assert.equal(element.describe(""), "Empty");
			assert.equal(element.describe("{{n_fn}} {{email}}"), "Custom");
			assert.equal(element.describe(" {{info_subject}} "), "infolog › entry › Subject");
		});

		it("updates the help text while typing", async() =>
		{
			await loaded();
			widgets.placeholder.value = "{{n_fn}}!";
			widgets.placeholder.dispatchEvent(new Event("sl-input"));
			assert.equal(element.value, "{{n_fn}}!");
			assert.equal(widgets.placeholder_help.value, "Custom");

			widgets.placeholder.value = "";
			widgets.placeholder.dispatchEvent(new Event("sl-input"));
			assert.equal(widgets.placeholder_help.value, "Empty");
		});

		it("offers commands for every placeholder, formats only for dates and numbers", async() =>
		{
			await loaded();
			let {commands, formats} = element.transforms();
			assert.deepEqual(commands.map(c => c.id), ["nelf", "nenvlf", "if_empty", "if_value"]);
			assert.isEmpty(formats);

			await element.filterTree("birthday");
			widgets.placeholder_tree.value = widgets.placeholder_tree.select_options[0].children[0].children[0].value;
			widgets.placeholder_tree.dispatchEvent(new Event("change"));
			({formats} = element.transforms());
			assert.includeMembers(formats.map(f => f.apply("bday")), ["{{bday/date}}", "{{bday/time}}", "{{bday:d.m.Y}}"]);

			await element.filterTree("price");
			widgets.placeholder_tree.value = widgets.placeholder_tree.select_options[0].children[0].children[0].value;
			widgets.placeholder_tree.dispatchEvent(new Event("change"));
			({formats} = element.transforms());
			assert.deepEqual(formats.map(f => f.apply("info_price")), ["{{info_price:2}}", "{{info_price:2,.}}", "{{info_price:2.,}}"]);
		});

		it("rewrites the placeholder with a command, and says so until it is changed further", async() =>
		{
			await loaded();
			const nelf = element.transforms().commands.find(c => c.id === "nelf");
			element.applyTransform(nelf);
			assert.equal(widgets.placeholder.value, "{{NELF n_fn}}");
			assert.equal(element.value, "{{NELF n_fn}}");
			assert.equal(widgets.placeholder_help.value, "Custom: Full name (Only if not empty, on a new line)");

			widgets.placeholder.value = "{{NELF n_fn}} ";
			widgets.placeholder.dispatchEvent(new Event("sl-input"));
			assert.equal(widgets.placeholder_help.value, "Custom: Full name (Only if not empty, on a new line)",
				"surrounding space does not count");
			widgets.placeholder.value = "{{NELF n_fn}}x";
			widgets.placeholder.dispatchEvent(new Event("sl-input"));
			assert.equal(widgets.placeholder_help.value, "Custom");
		});

		it("selects the text to type over after a command", async() =>
		{
			await loaded();
			element.applyTransform(element.transforms().commands.find(c => c.id === "if_empty"));
			await widgets.placeholder.updateComplete;
			await Promise.resolve();
			const text = "{{IF n_fn~EMPTY~~text}}";
			assert.equal(widgets.placeholder.value, text);
			assert.isTrue(widgets.placeholder.setSelectionRange.calledWith(text.indexOf("text"), text.indexOf("text") + 4));
		});

		it("adds the help menu to the placeholder field", async() =>
		{
			await loaded();
			const menu = widgets.placeholder.querySelector(":scope > [slot=suffix] sl-dropdown");
			assert.exists(menu);
			assert.exists(menu.querySelector("sl-menu-item[value=help]"));
			assert.lengthOf(menu.querySelectorAll("sl-menu-item[value=nelf]"), 1);
		});
	});

	describe("the preview", () =>
	{
		it("waits for an entry", async() =>
		{
			await loaded();
			assert.equal(widgets.preview_content.value, "");
			assert.equal(widgets.preview_note.value, "Choose an entry to see the merged text");
			assert.isFalse(egw.request.calledWith(Et2PlaceholderSelect.FILL_URL));
		});

		it("merges the edited placeholder with the entry", async() =>
		{
			await loaded();
			egw.request.resolves("Jane Doe");
			widgets.entry.value = {app: "addressbook", id: "7"};
			widgets.entry.dispatchEvent(new Event("change"));
			await new Promise(resolve => setTimeout(resolve));

			assert.isTrue(egw.request.calledWith(Et2PlaceholderSelect.FILL_URL, ["{{n_fn}}", {app: "addressbook", id: "7"}]));
			assert.equal(widgets.preview_content.value, "Jane Doe");
			assert.equal(widgets.preview_note.value, "");
			assert.isFalse(widgets.preview_content.classList.contains("placeholder-select__merged--empty"));
		});

		it("shows that merging gives nothing, and tells the user why", async() =>
		{
			await loaded();
			egw.request.resolves("  ");
			widgets.entry.value = {app: "addressbook", id: "7"};
			widgets.entry.dispatchEvent(new Event("change"));
			await new Promise(resolve => setTimeout(resolve));
			assert.equal(widgets.preview_content.value, '""', "the document gets an empty text");
			assert.isTrue(widgets.preview_content.classList.contains("placeholder-select__merged--empty"));
			assert.equal(widgets.preview_note.value, "No data for the selected entry");
		});

		it("says when merging fails, without pretending it is empty", async() =>
		{
			await loaded();
			egw.request.rejects(new Error("server"));
			sinon.stub(console, "error");
			try
			{
				widgets.entry.value = {app: "addressbook", id: "7"};
				widgets.entry.dispatchEvent(new Event("change"));
				await new Promise(resolve => setTimeout(resolve));
			}
			finally
			{
				(<any>console.error).restore();
			}
			assert.equal(widgets.preview_content.value, "");
			assert.equal(widgets.preview_note.value, "Error merging placeholder");
		});

		it("drops an answer that arrives after a newer request", async() =>
		{
			await loaded();
			let first;
			egw.request.onFirstCall().returns(new Promise(resolve => first = resolve));
			egw.request.onSecondCall().resolves("second");
			widgets.entry.value = {app: "addressbook", id: "7"};
			widgets.entry.dispatchEvent(new Event("change"));
			widgets.entry.dispatchEvent(new Event("change"));
			await new Promise(resolve => setTimeout(resolve));
			first("first");
			await new Promise(resolve => setTimeout(resolve));
			assert.equal(widgets.preview_content.value, "second");
		});
	});

	describe("inserting", () =>
	{
		it("inserts the placeholder or the merged text, and stays open", async() =>
		{
			const callback = sinon.spy();
			element.addEventListener("et2-insert", (event : CustomEvent) => callback(event.detail.text));
			await loaded();
			egw.request.resolves("Jane Doe");
			widgets.entry.value = {app: "addressbook", id: "7"};
			widgets.entry.dispatchEvent(new Event("change"));
			await new Promise(resolve => setTimeout(resolve));

			// @ts-ignore protected
			assert.isFalse(element.onDialogButton("insert_placeholder"));
			// @ts-ignore protected
			assert.isFalse(element.onDialogButton("insert_content"));
			assert.deepEqual(callback.args, [["{{n_fn}}"], ["Jane Doe"]]);
			// @ts-ignore protected
			assert.isTrue(element.onDialogButton("cancel"));
		});

		it("inserts nothing for an empty placeholder or a missing preview", async() =>
		{
			const callback = sinon.spy();
			element.addEventListener("et2-insert", (event : CustomEvent) => callback(event.detail.text));
			await loaded();
			element.value = " ";
			// @ts-ignore protected
			element.onDialogButton("insert_placeholder");
			// @ts-ignore protected
			element.onDialogButton("insert_content");
			assert.isTrue(callback.notCalled);
		});
	});

	describe("translations", () =>
	{
		let window_egw;

		beforeEach(() =>
		{
			window_egw = (<any>window).egw;
		});

		afterEach(() =>
		{
			(<any>window).egw = window_egw;
		});

		it("loads another application's translations into that application's egw, not into ours", async() =>
		{
			const app_egw = {
				window: window,
				lang: (phrase) => "[calendar] " + phrase,
				langRequireApp: sinon.stub().callsArg(2)
			};
			(<any>window).egw = sinon.stub().returns(app_egw);

			// @ts-ignore protected
			assert.strictEqual(await element.appEgw("calendar"), app_egw);
			assert.isTrue(app_egw.langRequireApp.calledWith(window, "calendar"));
			assert.isTrue(egw.langRequireApp.notCalled, "our own egw keeps its translations");
			// @ts-ignore protected
			assert.equal(element.langFor("calendar")("Event"), "[calendar] Event");
			// @ts-ignore protected
			assert.strictEqual(await element.appEgw("general"), egw, "not an application");
		});
	});
});

describe("Et2PlaceholderSnippet", () =>
{
	let egw;
	let egw_stub;
	let widgets : { [id : string] : any };
	let element : Et2PlaceholderSnippet;

	beforeEach(async() =>
	{
		window.localStorage.removeItem(Et2PlaceholderSnippet.STORAGE_KEY);
		egw = {
			lang: (phrase : string) => phrase,
			request: sinon.stub(),
			message: sinon.spy(),
			loading_prompt: sinon.spy(),
			preference: sinon.stub().resolves(undefined),
			set_preference: sinon.spy(),
			debug: () => {},
			tooltipUnbind: () => {},
			webserverUrl: "",
			window: window
		};
		// @ts-ignore
		egw_stub = sinon.stub(Et2PlaceholderSelect.prototype, "egw").returns(egw);
		widgets = {
			entry: Object.assign(fakeWidget(""), {_searchNode: {focus: sinon.spy()}}),
			formats: document.createElement("div")
		};
		element = <Et2PlaceholderSnippet>document.createElement("et2-placeholder-snippet");
		// @ts-ignore protected
		sinon.stub(element, "getDialogWidget").callsFake((id : string) => widgets[id]);
		// @ts-ignore protected
		sinon.stub(element, "appEgw").resolves(egw);
		// @ts-ignore protected
		await element.onTemplateLoad();
	});

	afterEach(() =>
	{
		egw_stub.restore();
		window.localStorage.removeItem(Et2PlaceholderSnippet.STORAGE_KEY);
	});

	/** Choose contact 7, merged by `merge(placeholder)` */
	async function pickContact(merge : (placeholder : string) => string)
	{
		egw.request.callsFake((url, [placeholder]) => Promise.resolve(merge(placeholder)));
		widgets.entry.value = "7";
		widgets.entry.dispatchEvent(new Event("change"));
		await new Promise(resolve => setTimeout(resolve));
	}

	function cards() : HTMLButtonElement[]
	{
		return Array.from(widgets.formats.querySelectorAll("button.placeholder-snippet__card"));
	}

	function cardLabels() : string[]
	{
		return cards().map(card => card.querySelector(".placeholder-snippet__label").textContent);
	}

	/** Open the dialog again, eg. with other own formats in the preference */
	async function reopen(own? : any)
	{
		egw.preference.resolves(own);
		widgets.formats = document.createElement("div");
		// @ts-ignore protected
		await element.onTemplateLoad();
	}

	/** Put the editor's name and text in */
	function type(label : string, text : string)
	{
		// @ts-ignore protected
		element.onEdit("label", label);
		// @ts-ignore protected
		element.onEdit("placeholder", text);
	}

	it("has its own formats, without asking the server", async() =>
	{
		// @ts-ignore protected
		assert.deepEqual(Object.keys(await element.loadPlaceholders()), ["addressbook"]);
		assert.isTrue(egw.request.notCalled);
		assert.equal(element.dialogTitle, "Insert address");
	});

	it("shows a card per format, waiting for a contact", () =>
	{
		assert.deepEqual(cards().map(card => card.querySelector(".placeholder-snippet__label").textContent),
			["Business address", "Home address", "Name, email, phone"]);
		assert.equal(cards()[0].getAttribute("aria-checked"), "true");
		assert.include(cards()[1].textContent, "Choose a contact to see the address");
		assert.isTrue(widgets.entry._searchNode.focus.called, "the contact comes first");
	});

	it("merges every format with the contact, and inserts the chosen one", async() =>
	{
		const callback = sinon.spy();
		element.addEventListener("et2-insert", (event : CustomEvent) => callback(event.detail.text));
		egw.request.callsFake((url, [placeholder]) => Promise.resolve(placeholder.includes("email") ? "Jane\njane@example.invalid" : "Jane\nSample Street"));
		widgets.entry.value = "7";
		widgets.entry.dispatchEvent(new Event("change"));
		await new Promise(resolve => setTimeout(resolve));

		assert.equal(egw.request.callCount, 3);
		assert.deepEqual(egw.request.firstCall.args[1][1], {app: "addressbook", id: "7"});
		assert.include(cards()[2].textContent, "jane@example.invalid");

		cards()[2].click();
		assert.equal(cards()[2].getAttribute("aria-checked"), "true");
		// @ts-ignore protected
		assert.isTrue(element.onDialogButton("insert"));
		assert.isTrue(callback.calledOnceWith("Jane\njane@example.invalid"));
	});

	it("drops blank lines from the addresses", async() =>
	{
		const callback = sinon.spy();
		element.addEventListener("et2-insert", (event : CustomEvent) => callback(event.detail.text));
		await pickContact(placeholder => placeholder.includes("email") ? "Jane\njane@example.invalid\n" :
										 "\nJane\n\nSample Street 1\r\n12345 Town");

		assert.equal(cards()[0].querySelector(".placeholder-snippet__merged").textContent, "Jane\nSample Street 1\n12345 Town");
		cards()[2].click();
		// @ts-ignore protected
		element.onDialogButton("insert");
		assert.isTrue(callback.calledOnceWith("Jane\njane@example.invalid"), "no line break at the end");
	});

	it("disables a format without data, and chooses one with data", async() =>
	{
		await pickContact(placeholder => placeholder.includes("org_name") ? "\n\n" : "Jane\nSample Street");

		assert.isTrue(cards()[0].disabled, "nothing to insert");
		assert.isFalse(cards()[1].disabled);
		assert.equal(cards()[1].getAttribute("aria-checked"), "true", "the first format with data");
		assert.equal(element.value, "Jane\nSample Street");

		element.choose(0);
		assert.equal(cards()[1].getAttribute("aria-checked"), "true", "an empty format cannot be chosen");
	});

	it("remembers the format the user chose", async() =>
	{
		cards()[2].click();
		widgets.formats = document.createElement("div");
		// @ts-ignore protected
		await element.onTemplateLoad();
		assert.equal(cards()[2].getAttribute("aria-checked"), "true");
	});

	it("chooses with arrow keys, skipping formats without data", async() =>
	{
		await pickContact(placeholder => placeholder.includes("adr_two") ? "" : "Jane");
		// Focus needs the cards in the document
		document.body.append(widgets.formats);
		const key = (index : number, key : string) =>
		{
			const event = new KeyboardEvent("keydown", {key, bubbles: true, cancelable: true});
			cards()[index].dispatchEvent(event);
			return event;
		};

		assert.deepEqual(cards().map(card => card.tabIndex), [0, -1, -1], "the cards are one tab stop");
		assert.isTrue(key(0, "ArrowRight").defaultPrevented);
		assert.equal(cards()[2].getAttribute("aria-checked"), "true", "Home address has no data");
		assert.equal(document.activeElement, cards()[2]);
		key(2, "ArrowRight");
		assert.equal(cards()[0].getAttribute("aria-checked"), "true", "wraps around");
		key(0, "ArrowUp");
		assert.equal(cards()[2].getAttribute("aria-checked"), "true");
		assert.isFalse(key(2, "Enter").defaultPrevented, "Enter is left to the dialog's default button");
		widgets.formats.remove();
	});

	it("gives the chosen format the focus once the contact's addresses are merged", async() =>
	{
		document.body.append(widgets.entry, widgets.formats);
		const search = document.createElement("input");
		widgets.entry.append(search);
		search.focus();
		try
		{
			await pickContact(() => "Jane");
			await new Promise(resolve => setTimeout(resolve));
			assert.equal(document.activeElement, cards()[0]);

			// Not when the user went somewhere else meanwhile
			const elsewhere = document.createElement("input");
			document.body.append(elsewhere);
			elsewhere.focus();
			await pickContact(() => "John");
			await new Promise(resolve => setTimeout(resolve));
			assert.equal(document.activeElement, elsewhere);
			elsewhere.remove();
		}
		finally
		{
			widgets.entry.remove();
			widgets.formats.remove();
		}
	});

	describe("own formats", () =>
	{
		it("shows the user's own formats after the built-in ones, with edit and delete", async() =>
		{
			await reopen([{label: "Short", placeholder: "{{n_fn}}"}, {label: "broken"}, null]);
			assert.deepEqual(cardLabels(), ["Business address", "Home address", "Name, email, phone", "Short"]);
			const slots = widgets.formats.querySelectorAll(".placeholder-snippet__slot");
			assert.isNull(slots[0].querySelector(".placeholder-snippet__actions"), "built-in formats are fixed");
			assert.equal(slots[3].querySelectorAll(".placeholder-snippet__actions et2-button-icon").length, 2);
			assert.isTrue(egw.preference.calledWith("placeholder_snippets", "addressbook", true));
		});

		it("adds a format: the editor, then the new card, chosen and stored", async() =>
		{
			await pickContact(placeholder => placeholder === "{{n_fn}} ({{email}})" ? "Jane (jane@example.invalid)" : "Jane");
			(<HTMLElement>widgets.formats.querySelector(".placeholder-snippet__add")).click();
			assert.exists(widgets.formats.querySelector(".placeholder-snippet__editor"));
			assert.lengthOf(cards(), 0, "the editor takes the cards' place");

			// @ts-ignore protected
			assert.isFalse(element.saveEdit(), "no name and no text yet");
			type("Short", "{{n_fn}} ({{email}})");
			// @ts-ignore protected
			element.updateEditPreview();
			await new Promise(resolve => setTimeout(resolve));
			assert.include(widgets.formats.querySelector(".placeholder-snippet__preview").textContent, "Jane (jane@example.invalid)");

			// @ts-ignore protected
			assert.isTrue(element.saveEdit());
			assert.isTrue(egw.set_preference.calledOnceWith("addressbook", "placeholder_snippets",
				[{label: "Short", placeholder: "{{n_fn}} ({{email}})"}]));
			assert.deepEqual(cardLabels().slice(-1), ["Short"]);
			assert.equal(cards()[3].getAttribute("aria-checked"), "true");
			await new Promise(resolve => setTimeout(resolve));
			assert.equal(element.value, "Jane (jane@example.invalid)");
		});

		it("saves, not inserts, when Insert is pressed in the editor", async() =>
		{
			const callback = sinon.spy();
			element.addEventListener("et2-insert", (event : CustomEvent) => callback(event.detail.text));
			await pickContact(() => "Jane");
			element.edit();
			type("Short", "{{n_fn}}");
			// @ts-ignore protected
			assert.isFalse(element.onDialogButton("insert"), "the dialog stays open");
			assert.isTrue(callback.notCalled);
			assert.isTrue(egw.set_preference.calledOnce);
			assert.lengthOf(cards(), 4);
		});

		it("turns Insert and Cancel into the editor's Save and Cancel", async() =>
		{
			// Stand-ins for the dialog's footer buttons, by the ids Et2Dialog gives them
			const button = (id) => ({label: "", image: "", getAttribute: (name) => name === "id" ? id : null});
			const insert = button("insert");
			const cancel = button("cancel");
			// @ts-ignore protected
			element.dialog = <any>{querySelectorAll: (selector) => selector === "et2-button[slot='footer']" ? [insert, cancel] : []};
			try
			{
				await pickContact(() => "Jane");
				element.edit();
				assert.deepEqual([insert.label, cancel.label], ["Save", "Cancel"]);
				assert.equal(insert.image, "save");
				assert.include(widgets.formats.querySelector(".placeholder-snippet__preview").textContent,
					"Type the format to see the chosen contact's address in it", "says what the preview is for");

				// @ts-ignore protected
				assert.isFalse(element.onDialogButton("cancel"), "Cancel only closes the editor");
				assert.notExists(widgets.formats.querySelector(".placeholder-snippet__editor"));
				assert.deepEqual([insert.label, insert.image], ["Insert", "export"]);
				assert.isTrue(egw.set_preference.notCalled);
				// @ts-ignore protected
				assert.isTrue(element.onDialogButton("cancel"), "and then closes the dialog");
			}
			finally
			{
				// @ts-ignore protected
				element.dialog = null;
			}
		});

		it("closes only the editor on Escape", () =>
		{
			const dialog = <any>document.createElement("div");
			dialog.querySelectorAll = () => [];
			// @ts-ignore protected
			sinon.stub(Et2Dialog.prototype, "transformAttributes");
			try
			{
				// @ts-ignore protected
				const real = element.createDialog({});
				// @ts-ignore protected
				element.dialog = real;
				const escape = () =>
				{
					const event = new CustomEvent("sl-request-close", {cancelable: true, detail: {source: "keyboard"}});
					real.dispatchEvent(event);
					return event.defaultPrevented;
				};
				assert.isFalse(escape(), "no editor: the dialog closes");
				element.edit();
				assert.isTrue(escape(), "the dialog stays");
				// @ts-ignore protected
				assert.isNull(element._editing);
			}
			finally
			{
				(<any>Et2Dialog.prototype.transformAttributes).restore();
				// @ts-ignore protected
				element.dialog = null;
			}
		});

		it("edits an own format, and cancelling changes nothing", async() =>
		{
			await reopen([{label: "Short", placeholder: "{{n_fn}}"}]);
			element.edit(0);
			type("Shorter", "{{n_given}}");
			element.cancelEdit();
			assert.deepEqual(cardLabels().slice(-1), ["Short"]);
			assert.isTrue(egw.set_preference.notCalled);

			element.edit(0);
			type("Shorter", "{{n_given}}");
			// @ts-ignore protected
			element.saveEdit();
			assert.isTrue(egw.set_preference.calledOnceWith("addressbook", "placeholder_snippets",
				[{label: "Shorter", placeholder: "{{n_given}}"}]));
			assert.deepEqual(cardLabels().slice(-1), ["Shorter"]);
		});

		it("deletes an own format once the user confirms", async() =>
		{
			const dialog = sinon.stub(Et2Dialog, "show_dialog");
			try
			{
				await reopen([{label: "Short", placeholder: "{{n_fn}}"}, {label: "Long", placeholder: "{{n_fn}}\n{{email}}"}]);
				element.deleteOwn(0);
				assert.isTrue(egw.set_preference.notCalled, "not before the user confirms");
				dialog.firstCall.args[0](Et2Dialog.NO_BUTTON);
				assert.isTrue(egw.set_preference.notCalled);
				dialog.firstCall.args[0](Et2Dialog.YES_BUTTON);
				assert.isTrue(egw.set_preference.calledOnceWith("addressbook", "placeholder_snippets",
					[{label: "Long", placeholder: "{{n_fn}}\n{{email}}"}]));
				assert.deepEqual(cardLabels().slice(-1), ["Long"]);

				element.deleteOwn(0);
				dialog.secondCall.args[0](Et2Dialog.YES_BUTTON);
				assert.isTrue(egw.set_preference.calledWith("addressbook", "placeholder_snippets", ""), "none left: unset");
			}
			finally
			{
				dialog.restore();
			}
		});

		it("picks a placeholder of addressbook only, and puts it where the cursor is", async() =>
		{
			element.edit();
			type("Short", "Dear ");
			const textarea = widgets.formats.querySelector(".placeholder-snippet__text");
			textarea.setRangeText = sinon.spy(function(text) { this.value += text; });
			textarea.value = "Dear ";
			widgets.entry.value = "7";
			const show = sinon.stub(Et2PlaceholderSelect.prototype, "show").resolves(false);
			try
			{
				await element.pickPlaceholder();
				const picker = <Et2PlaceholderSelect>show.firstCall.thisValue;
				assert.deepEqual(picker.apps, ["addressbook"]);
				assert.isTrue(picker.noMergedText);
				assert.deepEqual(picker.previewEntry, {app: "addressbook", id: "7"}, "previews with the chosen contact");
				assert.isFalse(picker.isConnected, "no dialog: removed again");

				picker.dispatchEvent(new CustomEvent("et2-insert", {detail: {text: "{{n_fn}}"}}));
				assert.isTrue(textarea.setRangeText.calledOnceWith("{{n_fn}}", undefined, undefined, "end"));
				// @ts-ignore protected
				assert.equal(element._editing.placeholder, "Dear {{n_fn}}");
			}
			finally
			{
				show.restore();
			}
		});
	});

	it("puts the placeholder dialog beside its own, and back again", () =>
	{
		const panel = (left : number, top : number, width : number) =>
		{
			const el = document.createElement("div");
			el.getBoundingClientRect = () => <DOMRect>{left, top, width, right: left + width};
			return el;
		};
		const mine = panel(400, 100, 300);
		const theirs = panel(300, 50, 500);
		// @ts-ignore protected
		element.dialog = <any>{panel: mine};
		document.body.append(mine);
		try
		{
			// @ts-ignore protected
			const restore = element.placeBeside(<any>{panel: theirs});
			const gap = parseFloat(getComputedStyle(document.documentElement).fontSize);
			const left = Math.max(0, (window.innerWidth - 800 - gap) / 2);
			assert.equal(parseFloat(mine.getAttribute("data-x")), left - 400);
			assert.equal(parseFloat(mine.getAttribute("data-y")), -50, "tops lined up");
			assert.equal(parseFloat(theirs.getAttribute("data-x")),
				Math.max(0, Math.min(left + 300 + gap, window.innerWidth - 500)) - 300);
			restore();
			assert.isNull(mine.getAttribute("data-x"));
			assert.equal(mine.style.transform, "");
		}
		finally
		{
			mine.remove();
			// @ts-ignore protected
			element.dialog = null;
		}
	});

	it("keeps the dialog open while there is no contact", () =>
	{
		const callback = sinon.spy();
		element.addEventListener("et2-insert", (event : CustomEvent) => callback(event.detail.text));
		// @ts-ignore protected
		assert.isFalse(element.onDialogButton("insert"));
		assert.isTrue(callback.notCalled);
		// @ts-ignore protected
		assert.isTrue(element.onDialogButton("cancel"));
	});
});
