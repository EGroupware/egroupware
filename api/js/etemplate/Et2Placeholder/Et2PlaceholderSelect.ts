/**
 * EGroupware eTemplate2 - Placeholder select WebComponent
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package etemplate
 * @subpackage api
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import {css, html, LitElement, nothing, render, TemplateResult} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {Et2Widget} from "../Et2Widget/Et2Widget";
import {Et2Dialog} from "../Et2Dialog/Et2Dialog";
import type {Et2Tree, TreeItemData} from "../Et2Tree/Et2Tree";
import type {Et2Textbox} from "../Et2Textbox/Et2Textbox";
import type {Et2LinkEntry} from "../Et2Link/Et2LinkEntry";
import type {Et2Description} from "../Et2Description/Et2Description";

/** Placeholders as the server sends them: app => group => (subgroup =>) list of placeholders */
export type PlaceholderList = { [app : string] : { [group : string] : any } };

/** One placeholder of the list */
export type PlaceholderInfo = {
	/** Placeholder text, eg. "{{n_fn}}" */
	value : string,
	label : string,
	/** Set for fields that take a format */
	type? : "date" | "number",
	/** Application it belongs to */
	app : string,
	/** Translated application, group(s) and label, for showing where it is */
	path : string[]
};

/** A node of the placeholder tree, before it is filtered */
type PlaceholderNode = {
	id : string,
	label : string,
	placeholder? : PlaceholderInfo,
	children? : PlaceholderNode[],
	/** Top level only: the application */
	app? : string
};

/** An entry of the help menu, which rewrites the placeholder */
export type PlaceholderTransform = {
	id : string,
	/** Menu label, translated */
	label : string,
	/** The new placeholder for the given field name */
	apply : (field : string) => string,
	/** Text of the result to select, so the user can type over it */
	select? : string,
	/** Put the cursor before the closing }} */
	cursorAtEnd? : boolean,
	/** Code shown in the menu */
	code : string
};

/**
 * @summary A dialog to choose a merge placeholder, eg. `{{n_fn}}`, to insert
 *
 * Et2PlaceholderSelect opens a dialog to choose a merge placeholder and fires `et2-insert` with
 * the chosen text.
 *
 * It shows nothing itself: create it, then call `show()`.  Collabora uses it to insert
 * placeholders into a document:
 *
 * ```ts
 * const selector = <Et2PlaceholderSelect>loadWebComponent("et2-placeholder-select", {}, this.et2);
 * selector.addEventListener("et2-insert", (event : CustomEvent) => this.insert_text(event.detail.text));
 * selector.show();
 * ```
 *
 * Give it the template as parent, as above: `egw()` then is the template's application, so
 * the dialog finds that application's translations.  The element does not need to be in the
 * document.
 *
 * The dialog shows the placeholders as a tree of application, group and placeholder, which a
 * search filters.  The chosen placeholder can be edited, and its ? menu rewrites it with a
 * command (eg. `{{NELF role}}`) or, for date and number fields, a format.  Picking an entry
 * shows the placeholder merged with it.  The dialog stays open, so several placeholders can be
 * inserted one after the other.
 *
 * The placeholders come from `Placeholder::ajax_get_placeholders` once, and are kept for every
 * later dialog.
 *
 * @event et2-insert - The user inserts a text: `event.detail.text` is the placeholder, or the
 * 	placeholder merged with the chosen entry.  It does not bubble.
 */
@customElement("et2-placeholder-select")
export class Et2PlaceholderSelect extends Et2Widget(LitElement)
{
	static get styles()
	{
		return [
			...(super.styles ? (Array.isArray(super.styles) ? super.styles : [super.styles]) : []),
			css`
				:host {
					display: none;
				}
			`
		];
	}

	/**
	 * Placeholders offered, shared by every dialog of the same class.
	 *
	 * The base class fills it from the server the first time a dialog opens; a subclass with a
	 * fixed list sets its own, so it never asks the server.
	 */
	static placeholders : PlaceholderList | null = null;

	/** Server method listing the placeholders */
	static readonly LIST_URL = "EGroupware\\Api\\Etemplate\\Widget\\Placeholder::ajax_get_placeholders";

	/** Server method merging a placeholder with an entry */
	static readonly FILL_URL = "EGroupware\\Api\\Etemplate\\Widget\\Placeholder::ajax_fill_placeholders";

	/** Instructions for placeholders, commands and formats */
	static readonly HELP_URL = "https://github.com/EGroupware/egroupware/blob/master/doc/document-merge.md";

	/** Template of the dialog */
	protected static readonly TEMPLATE : string = "/api/templates/default/insert_merge_placeholder.xet";

	/** Applications in the list that are not applications, so have no translations or entries */
	protected static readonly NON_APPS = ["user", "general"];

	/** Wait this long after typing before merging the preview, in ms */
	protected static readonly PREVIEW_DELAY = 400;
	/** Wait for a pause in typing before searching, ms */
	protected static readonly SEARCH_DELAY = 250;

	/**
	 * Entry to preview the placeholders with, eg. `{app: "addressbook", id: "5"}`
	 *
	 * It is chosen while the placeholders of its application are shown.
	 */
	@property({type: Object, attribute: "preview-entry"})
	previewEntry : { app : string, id : string } | null = null;

	/**
	 * Title of the dialog, it is translated
	 */
	@property({type: String, attribute: "dialog-title"})
	dialogTitle = "Insert Placeholder";

	/**
	 * Only offer the placeholders of these applications, eg. `apps="addressbook"`
	 *
	 * Comma-separated in the attribute.  The current user's placeholders are "user", the general
	 * ones (dates, links, ...) "general".  Empty offers every application.
	 */
	@property({
		converter: {
			fromAttribute: (value : string) => (value ?? "").split(/[,\s]+/).filter(Boolean),
			toAttribute: (value : string[]) => (value ?? []).join(",")
		}
	})
	apps : string[] = [];

	/**
	 * No "Insert merged text" button, only the placeholder is inserted
	 *
	 * For a caller that wants the placeholder itself, eg. to put it in a template of its own.
	 */
	@property({type: Boolean, attribute: "no-merged-text"})
	noMergedText = false;

	/** The dialog, while it is open */
	dialog : Et2Dialog | null = null;

	/** Counts preview requests, so only the answer to the latest one is shown */
	protected _previewRequest = 0;

	/** Timer of a preview waiting for the user to stop typing */
	protected _previewTimer : ReturnType<typeof setTimeout> | null = null;

	/** Placeholder text the dialog's Insert button inserts */
	protected _value = "";

	/** Merged text of the latest preview, "" if there is none */
	protected _merged = "";

	/** The placeholder tree, unfiltered */
	protected _tree : PlaceholderNode[] = [];
	/** The placeholders this dialog offers, see `apps` */
	protected _offered : PlaceholderList | null = null;

	/** Groups of the tree by id, to give the tree a group's placeholders when it's opened */
	protected _groups = new Map<string, PlaceholderNode>();
	protected _searchTimer : ReturnType<typeof setTimeout>;
	/** Counts filterTree() calls, an older one doesn't overwrite a newer one's result */
	protected _filterRequest = 0;

	/** Placeholders by tree id */
	protected _byId = new Map<string, PlaceholderInfo>();

	/** Placeholders by their text, to recognise one the user typed */
	protected _byValue = new Map<string, PlaceholderInfo>();

	/** The placeholder chosen in the tree */
	protected _selected : PlaceholderInfo | null = null;

	/** The last change made through the help menu, as long as the text was not changed since */
	protected _transformed : { text : string, description : string } | null = null;

	get value() : string
	{
		return this._value;
	}

	set value(new_value : string)
	{
		this._value = new_value ?? "";
	}

	/** Placeholders of this element's class, see the static `placeholders` */
	protected get placeholders() : PlaceholderList | null
	{
		return (<typeof Et2PlaceholderSelect>this.constructor).placeholders;
	}

	protected set placeholders(placeholders : PlaceholderList | null)
	{
		(<typeof Et2PlaceholderSelect>this.constructor).placeholders = placeholders;
	}

	disconnectedCallback()
	{
		super.disconnectedCallback();
		this.close();
	}

	/**
	 * Open the dialog
	 *
	 * Loads the placeholders first, if they are not loaded yet.  If they cannot be loaded the
	 * user gets an error message and there is no dialog.
	 *
	 * @return resolves once the dialog's template is loaded, to false if there is no dialog
	 */
	async show() : Promise<boolean>
	{
		this.close();

		const placeholders = this.offered(await this.loadPlaceholders());
		if(!placeholders)
		{
			return false;
		}
		this._offered = placeholders;
		const dialog = this.dialog = this.createDialog(placeholders);
		const template_loaded = new Promise<void>(resolve =>
		{
			dialog.addEventListener("load", () => resolve(), {once: true});
		});
		dialog.addEventListener("close", (event) =>
		{
			if(event.target === dialog && this.dialog === dialog)
			{
				this.dialog = null;
				clearTimeout(this._previewTimer);
				clearTimeout(this._searchTimer);
			}
		});
		document.body.appendChild(dialog);
		await template_loaded;
		await this.onTemplateLoad();
		return true;
	}

	/**
	 * Close the dialog, if it is open
	 */
	close()
	{
		clearTimeout(this._previewTimer);
		clearTimeout(this._searchTimer);
		this.dialog?.close();
		this.dialog = null;
	}

	/**
	 * The placeholders of the applications in `apps`, or all of them if it's empty
	 *
	 * @return null if none is left, the user is told so
	 */
	protected offered(placeholders : PlaceholderList | null) : PlaceholderList | null
	{
		if(!placeholders || !this.apps?.length)
		{
			return placeholders;
		}
		const offered = Object.fromEntries(Object.entries(placeholders).filter(([app]) => this.apps.includes(app)));
		if(!Object.keys(offered).length)
		{
			this.egw().message(this.egw().lang("No placeholders found"), "error");
			return null;
		}
		return offered;
	}

	/**
	 * Get the placeholders, from the server if they are not loaded yet
	 *
	 * Clears the (page blocking) loading prompt on every way out, and tells the user what went
	 * wrong: otherwise the user is left with an overlay, or nothing at all, and no idea why.
	 *
	 * @return the placeholders, or null if there are none
	 */
	protected async loadPlaceholders() : Promise<PlaceholderList | null>
	{
		if(this.placeholders !== null)
		{
			return this.placeholders;
		}
		const failed = (message : string) =>
		{
			this.egw().message(message, "error");
			return null;
		};

		this.egw().loading_prompt("placeholder_select", true, "", "body");
		let list;
		try
		{
			list = await this.egw().request((<typeof Et2PlaceholderSelect>this.constructor).LIST_URL, []);
		}
		catch(err)
		{
			// The request itself failed: network, server error, ...
			console.error("Could not load placeholders", err);
			return failed(this.egw().lang("Error loading placeholders"));
		}
		finally
		{
			this.egw().loading_prompt("placeholder_select", false);
		}
		if(list && typeof list === "object" && list.message)
		{
			return failed(list.message);
		}
		if(!list || typeof list !== "object" || Object.keys(list).length === 0)
		{
			// Nothing to show
			return failed(this.egw().lang("No placeholders found"));
		}
		this.placeholders = list;
		return list;
	}

	/**
	 * Build the dialog for the given placeholders
	 */
	protected createDialog(placeholders : PlaceholderList) : Et2Dialog
	{
		const apps = Object.keys(placeholders).filter(app => !this.isNonApp(app));
		const dialog = new Et2Dialog(this.egw());
		dialog.transformAttributes({
			callback: (button_id) => this.onDialogButton(button_id),
			title: this.egw().lang(this.dialogTitle),
			buttons: [
				{label: this.egw().lang("Insert placeholder"), id: "insert_placeholder", image: "export"},
				...(this.noMergedText ? [] : [{label: this.egw().lang("Insert merged text"), id: "insert_content"}]),
				{label: this.egw().lang("Close"), id: "cancel", image: "cancel"}
			],
			value: {
				content: {entry: {app: apps[0] ?? ""}},
				modifications: {
					entry: {
						application_list: apps
					}
				}
			},
			template: this.egw().webserverUrl + (<typeof Et2PlaceholderSelect>this.constructor).TEMPLATE,
			resizable: true,
			width: ""
		});
		return dialog;
	}

	/**
	 * A dialog button was clicked
	 *
	 * The insert buttons keep the dialog open, so the user can insert more.
	 *
	 * @return true to close the dialog, false to keep it open
	 */
	protected onDialogButton(button_id : string) : boolean
	{
		switch(button_id)
		{
			case "insert_placeholder":
				if(this.value.trim())
				{
					this.insert(this.value);
				}
				return false;
			case "insert_content":
				if(this._merged)
				{
					this.insert(this._merged);
				}
				return false;
		}
		return true;
	}

	/**
	 * Fire `et2-insert` with the text to insert: the placeholder, or the merged text
	 *
	 * The event does not bubble, listen on the element.
	 */
	insert(text : string)
	{
		this.dispatchEvent(new CustomEvent("et2-insert", {detail: {text}}));
	}

	/** A widget of the dialog's template */
	protected getDialogWidget<T = any>(id : string) : T
	{
		return <T><unknown>this.dialog?.eTemplate?.widgetContainer?.getDOMWidgetById(id);
	}

	/**
	 * The dialog's template is loaded: fill the tree, add the help menu and bind the handlers
	 */
	protected async onTemplateLoad()
	{
		const tree = this.getDialogWidget<Et2Tree>("placeholder_tree");
		const search = this.getDialogWidget<Et2Textbox>("search");
		const placeholder = this.getDialogWidget<Et2Textbox>("placeholder");
		const entry = this.getDialogWidget<Et2LinkEntry>("entry");

		// The group labels come from the applications' translations
		const placeholders = this._offered ?? this.placeholders;
		await Promise.all(Object.keys(placeholders).map(app => this.appEgw(app)));
		this.buildTree(placeholders);

		tree.addEventListener("change", () => this.select(this._byId.get(<string>tree.value)));
		tree.addEventListener("dblclick", (event) =>
		{
			const item = <HTMLElement>event.composedPath().find(node => (<HTMLElement>node).localName === "sl-tree-item");
			if(item && this._byId.get(item.id) && this._byId.get(item.id) === this._selected)
			{
				this.insert(this.value);
			}
		});
		search.addEventListener("sl-input", () => this.search(<string>search.value));
		search.addEventListener("sl-clear", () => this.search(""));
		placeholder.addEventListener("sl-input", () => this.onPlaceholderEdit());
		entry.addEventListener("change", () => this.updatePreview());

		const menu = document.createElement("span");
		menu.slot = "suffix";
		placeholder.append(menu);

		await this.filterTree("");
		const first = this._byId.keys().next().value;
		if(first)
		{
			tree.value = first;
			this.select(this._byId.get(first));
		}
		else
		{
			this.renderHelpMenu();
			this.updateHelpText();
		}
	}

	/**
	 * Build the placeholder tree, and the lookups by tree id and by placeholder
	 */
	protected buildTree(placeholders : PlaceholderList)
	{
		let counter = 0;
		this._byId.clear();
		this._byValue.clear();

		const isLeaf = (item) => item && typeof item === "object" && typeof item.value === "string" && typeof item.label !== "undefined";
		const build = (app : string, items : object, path : string[]) : PlaceholderNode[] =>
		{
			const lang = this.langFor(app);
			const nodes = [];
			for(const [key, item] of Object.entries(items ?? {}))
			{
				if(!item || typeof item !== "object")
				{
					continue;
				}
				const id = "placeholder_" + (++counter);
				if(isLeaf(item))
				{
					const info : PlaceholderInfo = {
						value: item.value,
						label: "" + item.label,
						type: item.type,
						app: app,
						path: [...path, "" + item.label]
					};
					this._byId.set(id, info);
					if(!this._byValue.has(info.value))
					{
						this._byValue.set(info.value, info);
					}
					nodes.push({id, label: info.label, placeholder: info});
					continue;
				}
				// Keys of a list are just positions, only a group of its own has a label
				const label = isNaN(<any>key) ? lang(key) : "";
				const children = build(app, item, label ? [...path, label] : path);
				if(!children.length)
				{
					continue;
				}
				if(label)
				{
					nodes.push({id, label, children});
				}
				else
				{
					nodes.push(...children);
				}
			}
			return nodes;
		};
		this._tree = Object.keys(placeholders).map(app =>
		{
			const label = this.egw().lang(app);
			return {id: "placeholder_app_" + app, label, app, children: build(app, placeholders[app], [label])};
		}).filter(node => node.children.length);
		this._groups.clear();
		const index = (node : PlaceholderNode) =>
		{
			if(node.children)
			{
				this._groups.set(node.id, node);
				node.children.forEach(index);
			}
		};
		this._tree.forEach(index);
	}

	/**
	 * Search the placeholders once the user stops typing
	 *
	 * Redrawing the tree takes a moment, so the search field shows a spinner until it's done.
	 */
	protected search(text : string)
	{
		clearTimeout(this._searchTimer);
		this.setSearching(true);
		this._searchTimer = setTimeout(() =>
		{
			// Let the spinner show before the tree is redrawn
			requestAnimationFrame(() => setTimeout(async() =>
			{
				await this.filterTree(text);
				await this.getDialogWidget<Et2Tree>("placeholder_tree")?.updateComplete;
				this.setSearching(false);
			}));
		}, (<typeof Et2PlaceholderSelect>this.constructor).SEARCH_DELAY);
	}

	/**
	 * Show or hide the spinner in the search field
	 */
	protected setSearching(searching : boolean)
	{
		const search = this.getDialogWidget<HTMLElement>("search");
		if(!search)
		{
			return;
		}
		let spinner = search.querySelector(":scope > sl-spinner.placeholder-select__searching");
		if(searching && !spinner)
		{
			spinner = document.createElement("sl-spinner");
			spinner.className = "placeholder-select__searching";
			spinner.slot = "suffix";
			search.append(spinner);
		}
		else if(!searching)
		{
			spinner?.remove();
		}
		search.toggleAttribute("aria-busy", searching);
	}

	/**
	 * Show the placeholders matching the search in the tree
	 *
	 * Every word of the search has to be in the placeholder, its label or its groups.  Groups with
	 * a match are opened, without a search only the first application is.  A closed group is
	 * given to the tree without its placeholders, the tree asks for them (lazy load) once the
	 * group is opened, so only what can be seen is drawn.
	 *
	 * The tree is emptied before it gets the new options: updating rows the tree already has into
	 * a large result costs it ten times as long as drawing them afresh.
	 *
	 * @return resolves once the tree has the new options
	 */
	async filterTree(search : string) : Promise<void>
	{
		const tree = this.getDialogWidget<Et2Tree>("placeholder_tree");
		if(!tree)
		{
			return;
		}
		const words = (search ?? "").toLowerCase().split(/\s+/).filter(word => word);
		const options = this._tree.map((node, index) => this.treeOption(node, words, !!words.length || index === 0))
			.filter(node => node);
		const request = ++this._filterRequest;
		if(tree.select_options?.length)
		{
			tree.select_options = [];
			await tree.updateComplete;
			if(request !== this._filterRequest)
			{
				// A newer search took over
				return;
			}
		}
		tree.select_options = options.length ? options : [<TreeItemData><unknown>{
			value: "placeholder_none", label: this.egw().lang("No placeholder matches"), unselectable: true
		}];
		// Set after the options, the tree would otherwise ask for its top level
		tree.autoloading = (item : TreeItemData) =>
		{
			const group = this._groups.get(<string>(item?.value ?? item?.id));
			return Promise.resolve({
				children: (group?.children ?? []).map(child => this.treeOption(child, words, false)).filter(child => child)
			});
		};
		// A new result starts at its top
		tree.scrollTop = 0;
	}

	/**
	 * The tree's option for a node, or null if nothing in it matches the search
	 *
	 * @param node
	 * @param words every one has to match
	 * @param open open a group, with its children; a closed group gets its children when it's opened
	 */
	protected treeOption(node : PlaceholderNode, words : string[], open : boolean) : TreeItemData | null
	{
		if(node.placeholder)
		{
			return this.nodeMatches(node, words) ? <TreeItemData><unknown>{
				value: node.id,
				label: node.label,
				tooltip: node.placeholder.value
			} : null;
		}
		if(!this.nodeMatches(node, words))
		{
			return null;
		}
		const option = {
			value: node.id,
			label: node.label,
			unselectable: true,
			open: open ? 1 : 0,
			...(node.app ? {icon: this.appIcon(node.app)} : {})
		};
		if(!open)
		{
			return <TreeItemData><unknown>{...option, hasChildren: true};
		}
		return <TreeItemData><unknown>{
			...option,
			children: node.children.map(child => this.treeOption(child, words, !!words.length)).filter(child => child)
		};
	}

	/**
	 * Does the node, or anything in it, match every word?
	 */
	protected nodeMatches(node : PlaceholderNode, words : string[]) : boolean
	{
		if(node.placeholder)
		{
			const text = [node.placeholder.value, ...node.placeholder.path].join(" ").toLowerCase();
			return words.every(word => text.includes(word));
		}
		return !words.length || node.children.some(child => this.nodeMatches(child, words));
	}

	/**
	 * Icon for an application at the top of the tree
	 *
	 * An application's own navbar icon; for the current user and the general placeholders a
	 * Bootstrap icon, which et2-image takes by its bare name.
	 */
	protected appIcon(app : string) : string
	{
		switch(app)
		{
			case "user":
				return "person-circle";
			case "general":
				return "braces";
			default:
				return app + "/navbar";
		}
	}

	/**
	 * A placeholder was chosen in the tree: edit it, and preview it
	 */
	protected select(placeholder : PlaceholderInfo | undefined)
	{
		if(!placeholder)
		{
			return;
		}
		const previous = this._selected;
		this._selected = placeholder;
		this._transformed = null;
		this.value = placeholder.value;
		const textbox = this.getDialogWidget<Et2Textbox>("placeholder");
		if(textbox)
		{
			textbox.value = placeholder.value;
		}
		if(previous?.app !== placeholder.app)
		{
			this.setEntryApp(placeholder.app);
		}
		this.renderHelpMenu();
		this.updateHelpText();
		this.updatePreview();
	}

	/**
	 * Point the entry search at the placeholder's application
	 *
	 * The current user's placeholders preview with the user's own contact, filemanager's can't
	 * be previewed, and the general ones work with any entry, so that stays.
	 */
	protected setEntryApp(app : string)
	{
		const entry = this.getDialogWidget<Et2LinkEntry>("entry");
		if(!entry)
		{
			return;
		}
		if(["user", "filemanager"].includes(app))
		{
			entry.disabled = true;
			entry.value = <any>{app: "user", id: "", query: ""};
		}
		else if(app == "general")
		{
			entry.disabled = false;
		}
		else
		{
			entry.disabled = false;
			const id = this.previewEntry?.app === app ? this.previewEntry.id ?? "" : "";
			entry.value = <any>{app: app, id: id, query: ""};
		}
	}

	/**
	 * The user changed the placeholder text
	 */
	protected onPlaceholderEdit()
	{
		this.value = <string>this.getDialogWidget<Et2Textbox>("placeholder").value;
		this.updateHelpText();
		clearTimeout(this._previewTimer);
		this._previewTimer = setTimeout(() => this.updatePreview(), (<typeof Et2PlaceholderSelect>this.constructor).PREVIEW_DELAY);
	}

	/**
	 * Describe the placeholder below its text: where it is from, or that the user changed it
	 */
	protected updateHelpText()
	{
		const help = this.getDialogWidget<Et2Description>("placeholder_help");
		if(help)
		{
			help.value = this.describe(this.value);
		}
	}

	/**
	 * What the given placeholder text is
	 *
	 * @return "Empty", the path of a placeholder of the list, or "Custom", with what the help menu
	 *	did to it as long as it was not changed further
	 */
	describe(text : string) : string
	{
		text = (text ?? "").trim();
		if(!text)
		{
			return this.egw().lang("Empty");
		}
		const known = this._byValue.get(text);
		if(known)
		{
			return known.path.join(" › ");
		}
		if(this._transformed && this._transformed.text === text)
		{
			return this.egw().lang("Custom") + ": " + this._transformed.description;
		}
		return this.egw().lang("Custom");
	}

	/**
	 * Merge the placeholder with the chosen entry, and show it
	 */
	protected updatePreview()
	{
		clearTimeout(this._previewTimer);
		const entry = this.getDialogWidget<Et2LinkEntry>("entry");
		const preview = this.getDialogWidget<Et2Description>("preview_content");
		const placeholder = this.value.trim();
		const entry_value = <any>entry?.value;
		const has_entry = entry_value && (typeof entry_value !== "object" || entry_value.id || entry_value.app === "user");

		this._merged = "";
		if(placeholder && has_entry)
		{
			this.fillPreview(placeholder, entry_value, preview).then(merged =>
			{
				if(merged !== null)
				{
					this._merged = merged;
				}
			});
		}
		else
		{
			// Drop the answer to an earlier request
			this._previewRequest++;
			this.showPreview(null, placeholder ? this.egw().lang("Choose an entry to see the merged text") : "");
		}
	}

	/**
	 * Show the merged text, and a note for the user under it
	 *
	 * @param merged what merging gives, "" is shown as "" so it's clear the document gets nothing;
	 *	null if there is no merged text to show (no entry chosen, or merging failed)
	 * @param note for the user only, eg. why there is nothing
	 */
	protected showPreview(merged : string | null, note : string)
	{
		const preview = this.getDialogWidget<Et2Description>("preview_content");
		const preview_note = this.getDialogWidget<Et2Description>("preview_note");
		if(preview)
		{
			preview.value = merged === null ? "" : (merged || '""');
			preview.classList.toggle("placeholder-select__merged--empty", merged === "");
		}
		if(preview_note)
		{
			preview_note.value = note;
		}
	}

	/**
	 * Ask the server to merge the placeholder with the entry, and show the result
	 *
	 * The preview always says something: the merged text, "" when merging gives nothing (that is
	 * what the document will get), and a note for the user why there is nothing.  An empty
	 * preview looks like the dialog does not work.
	 * An answer that arrives after a newer request was made is dropped.
	 *
	 * @param placeholder placeholder text to merge, eg. "{{n_fn}}"
	 * @param entry entry to merge with, {app: ..., id: ...}
	 * @param preview widget showing the result, if any
	 * @return resolves to the merged text, "" if there is none, or null if a newer request replaced it
	 */
	protected async fillPreview(placeholder : string, entry : { app : string, id : string | object }, preview? : Et2Description) : Promise<string | null>
	{
		const request = ++this._previewRequest;
		let merged : string | null = "";
		let note = "";
		try
		{
			const content = await this.egw().request((<typeof Et2PlaceholderSelect>this.constructor).FILL_URL, [placeholder, entry]);
			merged = content && ("" + content).trim() ? "" + content : "";
			note = merged ? "" : this.egw().lang("No data for the selected entry");
		}
		catch(err)
		{
			console.error("Could not merge placeholder", placeholder, entry, err);
			merged = null;
			note = this.egw().lang("Error merging placeholder");
		}
		if(request !== this._previewRequest)
		{
			return null;
		}
		if(preview)
		{
			this.showPreview(merged, note);
		}
		return merged ?? "";
	}

	/**
	 * The commands, and the formats for the chosen placeholder's type, of the help menu
	 */
	transforms() : { commands : PlaceholderTransform[], formats : PlaceholderTransform[] }
	{
		const lang = (phrase : string) => this.egw().lang(phrase);
		const commands : PlaceholderTransform[] = [
			{
				id: "nelf", code: "NELF", label: lang("Only if not empty, on a new line"),
				apply: field => `{{NELF ${field}}}`
			},
			{
				id: "nenvlf", code: "NENVLF", label: lang("New line only if not empty"),
				apply: field => `{{NENVLF ${field}}}`
			},
			{
				id: "if_empty", code: "IF ~EMPTY~", label: lang("Write a text if not empty"),
				apply: field => `{{IF ${field}~EMPTY~~${lang("text")}}}`, select: lang("text")
			},
			{
				id: "if_value", code: "IF ~…~…~…", label: lang("If it contains … write … else …"),
				apply: field => `{{IF ${field}~${lang("value")}~${lang("then")}~${lang("else")}}}`, select: lang("value")
			}
		];
		const format = (id : string, code : string, label : string, cursorAtEnd = false) : PlaceholderTransform =>
			({id, code, label, cursorAtEnd, apply: (field : string) => `{{${field}${code}}}`});
		let formats : PlaceholderTransform[] = [];
		switch(this._selected?.type)
		{
			case "date":
				formats = [
					format("date", "/date", lang("Date only")),
					format("time", "/time", lang("Time only")),
					format("dmy", ":d.m.Y", "19.05.2026"),
					format("mdy", ":m/d/Y", "05/19/2026"),
					format("long", ":l, F j, Y", "Tuesday, May 19, 2026"),
					format("hi", ":H:i", "14:05"),
					format("own", ":", lang("Own format"), true)
				];
				break;
			case "number":
				formats = [
					format("2", ":2", lang("2 decimal places")),
					format("2de", ":2,.", "1.234,56"),
					format("2en", ":2.,", "1,234.56")
				];
				break;
		}
		return {commands, formats};
	}

	/**
	 * Field name of a placeholder, eg. "n_fn" for "{{n_fn}}"
	 */
	protected fieldName(placeholder : string) : string
	{
		return (placeholder ?? "").replace(/^\{\{|}}$/g, "").replace(/^\$\$|\$\$$/g, "");
	}

	/**
	 * Show the help menu in the placeholder field: commands, formats for the chosen placeholder,
	 * and a link to the instructions
	 */
	protected renderHelpMenu()
	{
		const container = this.getDialogWidget<Et2Textbox>("placeholder")?.querySelector(":scope > [slot=suffix]");
		if(!container)
		{
			return;
		}
		const {commands, formats} = this.transforms();
		const disabled = !this._selected;
		const item = (transform : PlaceholderTransform) : TemplateResult => html`
			<sl-menu-item value=${transform.id} ?disabled=${disabled}>
				${transform.label}
				<code slot="suffix" style="font-size: var(--sl-font-size-x-small); color: var(--sl-color-neutral-500);">${transform.code}</code>
			</sl-menu-item>`;
		render(html`
			<sl-dropdown hoist placement="bottom-end" @sl-select=${(event) => this.onHelpMenu(event.detail.item.value)}>
				<sl-icon-button slot="trigger" name="question-circle" label=${this.egw().lang("Commands and formats")}></sl-icon-button>
				<sl-menu>
					<sl-menu-label>${this.egw().lang("Commands")}</sl-menu-label>
					${commands.map(item)}
					${formats.length ? html`
						<sl-divider></sl-divider>
						<sl-menu-label>${this.egw().lang("Format")}</sl-menu-label>
						${formats.map(item)}
					` : nothing}
					<sl-divider></sl-divider>
					<sl-menu-item value="help">${this.egw().lang("More about placeholders")}</sl-menu-item>
				</sl-menu>
			</sl-dropdown>`, <HTMLElement>container);
	}

	/**
	 * An entry of the help menu was chosen: rewrite the placeholder, or open the instructions
	 */
	protected onHelpMenu(id : string)
	{
		if(id === "help")
		{
			window.open((<typeof Et2PlaceholderSelect>this.constructor).HELP_URL, "_blank", "noopener");
			return;
		}
		const {commands, formats} = this.transforms();
		const transform = [...commands, ...formats].find(t => t.id === id);
		if(transform && this._selected)
		{
			this.applyTransform(transform);
		}
	}

	/**
	 * Rewrite the chosen placeholder with a command or format of the help menu
	 */
	applyTransform(transform : PlaceholderTransform)
	{
		const text = transform.apply(this.fieldName(this._selected.value));
		this._transformed = {text, description: this._selected.label + " (" + transform.label + ")"};
		this.value = text;
		this.updateHelpText();
		this.updatePreview();

		const textbox = this.getDialogWidget<Et2Textbox>("placeholder");
		if(!textbox)
		{
			return;
		}
		textbox.value = text;
		textbox.updateComplete.then(() =>
		{
			if(!transform.select && !transform.cursorAtEnd)
			{
				return;
			}
			let start = text.length - 2, end = start;
			if(transform.select && text.lastIndexOf(transform.select) >= 0)
			{
				start = text.lastIndexOf(transform.select);
				end = start + transform.select.length;
			}
			textbox.focus();
			(<any>textbox).setSelectionRange(start, end);
		});
	}

	/**
	 * Is it something in the list that is not an application?
	 */
	protected isNonApp(app : string) : boolean
	{
		return (<typeof Et2PlaceholderSelect>this.constructor).NON_APPS.includes(app);
	}

	/**
	 * The egw object of the given application, or ours for something that is not an application
	 *
	 * Another application's translations go into its own egw object, not into ours: loading them
	 * into ours would put them before our application's translations (eg. Collabora's).
	 */
	protected egwFor(app : string) : IegwAppLocal
	{
		const egw_function = (<any>window).egw;
		if(!app || this.isNonApp(app) || typeof egw_function !== "function")
		{
			return this.egw();
		}
		return <IegwAppLocal>egw_function(app, this.egw().window ?? window);
	}

	/**
	 * The egw object of the given application, once its translations are loaded
	 */
	protected appEgw(app : string) : Promise<IegwAppLocal>
	{
		const app_egw = this.egwFor(app);
		if(app_egw === this.egw())
		{
			return Promise.resolve(app_egw);
		}
		return new Promise(resolve =>
		{
			app_egw.langRequireApp(app_egw.window ?? window, app, () => resolve(app_egw));
		});
	}

	/**
	 * Translate with the application's translations, as far as they are loaded, see appEgw()
	 */
	protected langFor(app : string) : (phrase : string) => string
	{
		const app_egw = this.egwFor(app);
		return (phrase) => app_egw.lang(phrase);
	}
}
