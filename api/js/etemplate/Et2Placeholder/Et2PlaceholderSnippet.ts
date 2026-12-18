/**
 * EGroupware eTemplate2 - Placeholder snippet WebComponent
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package etemplate
 * @subpackage api
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import {html, render} from "lit";
import {classMap} from "lit/directives/class-map.js";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {Et2PlaceholderSelect, PlaceholderList} from "./Et2PlaceholderSelect";
import {Et2Dialog} from "../Et2Dialog/Et2Dialog";
import type {Et2LinkEntry} from "../Et2Link/Et2LinkEntry";

/** One address format of the dialog */
type SnippetFormat = {
	/** Placeholder text, eg. "{{n_fn}}\n{{email}}" */
	placeholder : string,
	/** Translated label */
	label : string,
	/** Merged with the chosen contact, without blank lines; "" if it has no data, null while there is no contact */
	merged : string | null,
	/** Index in the user's own formats, undefined for a built-in one */
	own? : number
};

/** A format of the user's own, as it is stored in the preference */
type OwnFormat = {
	label : string,
	placeholder : string
};

/** The format being edited */
type FormatEdit = OwnFormat & {
	/** Index in the user's own formats, null for a new one */
	own : number | null,
	/** Merged with the chosen contact, null while there is none */
	merged : string | null
};

/**
 * @summary A dialog to insert a contact's address, in one of several formats
 *
 * Et2PlaceholderSnippet opens a dialog to insert a contact's address and fires `et2-insert` with
 * the address.
 *
 * The user picks a contact, the dialog shows the address in every format, and the user picks
 * the one to insert.  Use it like `Et2PlaceholderSelect`:
 *
 * ```ts
 * const selector = <Et2PlaceholderSnippet>loadWebComponent("et2-placeholder-snippet", {}, this.et2);
 * selector.addEventListener("et2-insert", (event : CustomEvent) => this.insert_text(event.detail.text));
 * selector.show();
 * ```
 *
 * The built-in formats are fixed, so it never asks the server for the list of placeholders.  Their
 * labels come from addressbook's translations.  The user can add formats of their own, which are
 * kept in addressbook's preference `placeholder_snippets`.
 *
 * @event et2-insert - The user inserts an address: `event.detail.text` is the chosen format
 * 	merged with the chosen contact.  It does not bubble.
 */
@customElement("et2-placeholder-snippet")
export class Et2PlaceholderSnippet extends Et2PlaceholderSelect
{
	/**
	 * The formats: app => group => placeholder text => label
	 *
	 * Only addressbook has any.
	 */
	static placeholders : PlaceholderList = {
		"addressbook": {
			"addresses": {
				"{{org_name}}\n{{n_fn}}\n{{adr_one_street}}{{NELF adr_one_street2}}\n{{adr_one_formatted}}": "Business address",
				"{{n_fn}}\n{{adr_two_street}}{{NELF adr_two_street2}}\n{{adr_two_formatted}}": "Home address",
				"{{n_fn}}\n{{email}}\n{{tel_work}}": "Name, email, phone"
			}
		}
	};

	/** Template of the dialog */
	protected static readonly TEMPLATE : string = "/api/templates/default/placeholder_snippet.xet";

	/** Browser storage of the format the user chose last, by its placeholder text */
	static readonly STORAGE_KEY = "egw_placeholder_snippet_format";

	/** Addressbook preference with the user's own formats */
	static readonly PREFERENCE = "placeholder_snippets";

	/**
	 * Title of the dialog, it is translated
	 */
	@property({type: String, attribute: "dialog-title"})
	dialogTitle = "Insert address";

	/** The user's own formats */
	protected _own : OwnFormat[] = [];

	/** The format being edited, null while the editor is closed */
	protected _editing : FormatEdit | null = null;

	/** Timer of an editor preview waiting for the user to stop typing */
	protected _editTimer : ReturnType<typeof setTimeout>;

	/** The placeholder dialog opened from the editor */
	protected _picker : Et2PlaceholderSelect | null = null;

	/** The formats, with the chosen contact's address in them */
	protected _formats : SnippetFormat[] = [];

	/** Index of the chosen format */
	protected _chosen = 0;

	/**
	 * The dialog's buttons, by id: Insert and Cancel, or Save and Cancel while a format is edited
	 *
	 * The ids stay the same, see onDialogButton() for what they do while editing.  Cancel in the
	 * editor only closes the editor.
	 */
	protected dialogButtons(editing : boolean)
	{
		return [
			editing ? {label: this.egw().lang("Save"), id: "insert", image: "save", default: true} :
			{label: this.egw().lang("Insert"), id: "insert", image: "export", default: true},
			{label: this.egw().lang("Cancel"), id: "cancel", image: "cancel"}
		];
	}

	/**
	 * Build the dialog: Insert closes it, as an address is inserted once
	 */
	protected createDialog(placeholders : PlaceholderList) : Et2Dialog
	{
		const dialog = new Et2Dialog(this.egw());
		dialog.transformAttributes({
			callback: (button_id) => this.onDialogButton(button_id),
			title: this.egw().lang(this.dialogTitle),
			buttons: this.dialogButtons(false),
			value: {content: {entry: ""}},
			template: this.egw().webserverUrl + (<typeof Et2PlaceholderSnippet>this.constructor).TEMPLATE,
			resizable: true,
			width: ""
		});
		// The placeholder dialog of the editor goes with it
		dialog.addEventListener("close", (event) =>
		{
			if(event.target === dialog)
			{
				this.closePicker();
			}
		});
		// Escape in the editor closes the editor, not the dialog with a half-done format
		dialog.addEventListener("sl-request-close", (event : CustomEvent) =>
		{
			if(event.target === dialog && this._editing && event.detail?.source === "keyboard")
			{
				event.preventDefault();
				this.cancelEdit();
			}
		});
		return dialog;
	}

	/**
	 * Insert inserts the chosen format, once there is a contact
	 *
	 * @return true to close the dialog, false to keep it open
	 */
	protected onDialogButton(button_id : string) : boolean
	{
		if(this._editing)
		{
			// Save and Cancel of the editor: the dialog stays open
			if(button_id === "insert")
			{
				this.saveEdit();
			}
			else if(button_id === "cancel")
			{
				this.cancelEdit();
			}
			else
			{
				return true;
			}
			return false;
		}
		if(button_id !== "insert")
		{
			return true;
		}
		if(!this.value)
		{
			// No contact yet
			this.getDialogWidget<Et2LinkEntry>("entry")?._searchNode?.focus();
			return false;
		}
		this.insert(this.value);
		return true;
	}

	/**
	 * The dialog's template is loaded: show the formats, and wait for a contact
	 */
	protected async onTemplateLoad()
	{
		const entry = this.getDialogWidget<Et2LinkEntry>("entry");
		entry.addEventListener("change", () => this.updatePreview());

		// The format labels are addressbook's
		await this.appEgw("addressbook");
		this._own = Et2PlaceholderSnippet.ownFormats(
			await this.egw().preference(Et2PlaceholderSnippet.PREFERENCE, "addressbook", true));
		this._editing = null;
		this.buildFormats();
		this._chosen = Math.max(0, this._formats.findIndex(format => format.placeholder === this.storedFormat()));
		this.renderFormats();
		await entry.updateComplete;
		entry._searchNode?.focus();
	}

	/**
	 * The user's own formats from the preference, leaving out anything that isn't one
	 */
	static ownFormats(preference : any) : OwnFormat[]
	{
		return (Array.isArray(preference) ? preference : Object.values(preference ?? {}))
			.filter(format => format && typeof format.label === "string" && typeof format.placeholder === "string" &&
				format.placeholder.trim())
			.map(format => ({label: format.label, placeholder: format.placeholder}));
	}

	/**
	 * The built-in formats, then the user's own
	 */
	protected buildFormats()
	{
		const lang = this.langFor("addressbook");
		const snippets = this.placeholders?.addressbook?.addresses ?? {};
		this._formats = [
			...Object.keys(snippets).map(placeholder => ({placeholder, label: lang(snippets[placeholder]), merged: null})),
			...this._own.map((format, own) => ({...format, merged: null, own}))
		];
	}

	/** The chosen contact's id, or "" */
	protected contactId() : string
	{
		const entry_value = <any>this.getDialogWidget<Et2LinkEntry>("entry")?.value;
		return (entry_value && typeof entry_value === "object" ? entry_value.id : entry_value) ?? "";
	}

	/**
	 * Merge a format with a contact, without blank lines
	 *
	 * @return "" if there is nothing, or it could not be merged
	 */
	protected merge(placeholder : string, contact_id : string) : Promise<string>
	{
		return this.egw().request((<typeof Et2PlaceholderSnippet>this.constructor).FILL_URL,
			[placeholder, {app: "addressbook", id: contact_id}]
		).then(content => Et2PlaceholderSnippet.cleanAddress(content), err =>
		{
			console.error("Could not merge placeholder", placeholder, contact_id, err);
			return "";
		});
	}

	/**
	 * The contact changed: merge every format with it
	 *
	 * Once they are merged, the chosen format gets the focus, so the user can go on with the
	 * keyboard: arrow keys to choose, Enter to insert.
	 */
	protected updatePreview()
	{
		const contact_id = this.contactId();
		const request = ++this._previewRequest;

		this._formats.forEach(format => format.merged = null);
		this.value = "";
		this.renderFormats();
		this.updateEditPreview();
		if(!contact_id)
		{
			return;
		}
		Promise.all(this._formats.map(format => this.merge(format.placeholder, contact_id).then(merged =>
		{
			if(request !== this._previewRequest)
			{
				return;
			}
			format.merged = merged;
			// Stay with the chosen format, unless it has nothing for this contact
			const chosen = this._formats[this._chosen]?.merged === "" ?
						   this._formats.findIndex(format => format.merged) : this._chosen;
			this.choose(chosen < 0 ? this._chosen : chosen, false);
		}))).then(() =>
		{
			if(request === this._previewRequest)
			{
				this.growIfNeeded();
			}
			// Only take the focus from the contact search, not from wherever the user went meanwhile
			const entry = this.getDialogWidget<Et2LinkEntry>("entry");
			if(request === this._previewRequest && !this._editing && entry?.matches(":focus-within"))
			{
				this.focusCard(this._chosen);
			}
		});
	}

	/** Give a format's card the focus */
	protected focusCard(index : number)
	{
		this.getDialogWidget<HTMLElement>("formats")?.querySelectorAll<HTMLElement>(".placeholder-snippet__card")[index]?.focus();
	}

	/**
	 * An address without blank lines, and without line breaks at its start or end
	 *
	 * The formats are fixed lines, so a contact without eg. a company or a phone number would get
	 * an empty line.  An address never wants one.
	 */
	static cleanAddress(merged : any) : string
	{
		return ("" + (merged ?? "")).split(/\r?\n/)
			.filter(line => line.trim())
			.join("\n");
	}

	/**
	 * Placeholder text of the format the user chose last, if any
	 */
	protected storedFormat() : string | null
	{
		try
		{
			return window.localStorage.getItem(Et2PlaceholderSnippet.STORAGE_KEY);
		}
		catch(e)
		{
			return null;
		}
	}

	/**
	 * Choose a format: it is what Insert inserts
	 *
	 * @param index
	 * @param remember the user chose it: open with it next time
	 */
	choose(index : number, remember = true)
	{
		if(this._formats[index]?.merged === "")
		{
			// Nothing to insert
			return;
		}
		this._chosen = index;
		this.value = this._formats[index]?.merged ?? "";
		if(remember && this._formats[index])
		{
			try
			{
				window.localStorage.setItem(Et2PlaceholderSnippet.STORAGE_KEY, this._formats[index].placeholder);
			}
			catch(e)
			{
				// Not remembered, nothing else is lost
			}
		}
		this.renderFormats();
	}

	/**
	 * Arrow keys choose the next or previous format that has something to insert
	 *
	 * The cards are one stop for Tab: only the chosen one is in the tab order.  Enter on a card
	 * inserts it, through the dialog's default button.
	 */
	protected handleCardKey(event : KeyboardEvent, index : number)
	{
		const step = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1}[event.key];
		if(!step)
		{
			return;
		}
		event.preventDefault();
		const count = this._formats.length;
		for(let next = (index + step + count) % count; next !== index; next = (next + step + count) % count)
		{
			if(this._formats[next].merged !== "")
			{
				this.choose(next);
				this.focusCard(next);
				return;
			}
		}
	}

	/**
	 * Open the editor for a new format, or one of the user's own
	 */
	edit(own : number | null = null)
	{
		const format = own === null ? {label: "", placeholder: ""} : this._own[own];
		if(!format)
		{
			return;
		}
		this._editing = {...format, own, merged: null};
		this.setButtons();
		this.renderFormats();
		this.updateEditPreview();
		this.refit().then(() =>
		{
			this.getDialogWidget<HTMLElement>("formats")?.querySelector<HTMLElement>(".placeholder-snippet__name")?.focus();
		});
	}

	/**
	 * Fit the dialog to the editor, or to the cards again
	 *
	 * The dialog takes the size of its content once, when it opens, and keeps it.
	 */
	protected async refit()
	{
		const dialog = <any>this.dialog;
		const container = this.getDialogWidget<HTMLElement>("formats");
		if(!dialog || !container)
		{
			return;
		}
		await Promise.all(Array.from(container.querySelectorAll<any>("*"))
			.filter(widget => widget.updateComplete)
			.map(widget => widget.updateComplete));
		dialog.sizeIsSet = false;
		await dialog._setInitialSize?.();
	}

	/**
	 * Label the dialog's buttons for the editor, or for the cards
	 *
	 * The dialog draws its buttons once, so the buttons it has are changed.
	 */
	protected setButtons()
	{
		const buttons = this.dialog?.querySelectorAll<any>("et2-button[slot='footer']") ?? [];
		this.dialogButtons(!!this._editing).forEach(wanted =>
		{
			const button = Array.from(buttons).find(button => button.getAttribute("id") === wanted.id);
			if(button)
			{
				button.label = wanted.label;
				button.image = wanted.image;
			}
		});
	}

	/** Close the editor without saving */
	cancelEdit()
	{
		clearTimeout(this._editTimer);
		this.closePicker();
		this._editing = null;
		this.setButtons();
		this.renderFormats();
		this.focusCard(this._chosen);
		this.refit();
	}

	/**
	 * Save the format being edited in the preference, and choose it
	 *
	 * @return false if it has no name or no text yet, the field missing one gets the focus
	 */
	saveEdit() : boolean
	{
		const edit = this._editing;
		if(!edit)
		{
			return false;
		}
		const missing = !edit.label.trim() ? "name" : (!edit.placeholder.trim() ? "text" : null);
		if(missing)
		{
			this.getDialogWidget<HTMLElement>("formats")?.querySelector<HTMLElement>(".placeholder-snippet__" + missing)?.focus();
			return false;
		}
		clearTimeout(this._editTimer);
		this.closePicker();
		const format = {label: edit.label.trim(), placeholder: edit.placeholder};
		const own = edit.own ?? this._own.length;
		this._own = [...this._own];
		this._own[own] = format;
		this.storeOwn();
		this._editing = null;
		this.setButtons();
		this.buildFormats();
		const index = this._formats.findIndex(format => format.own === own);
		this.choose(index);
		this.updatePreview();
		this.focusCard(index);
		this.refit();
		return true;
	}

	/**
	 * Delete one of the user's own formats, once the user confirms it
	 */
	deleteOwn(own : number)
	{
		const format = this._own[own];
		if(!format)
		{
			return;
		}
		Et2Dialog.show_dialog((button) =>
		{
			if(button !== Et2Dialog.YES_BUTTON)
			{
				return;
			}
			const chosen = this._formats[this._chosen];
			this._own = this._own.filter((_, index) => index !== own);
			this.storeOwn();
			this.buildFormats();
			// Keep the chosen format, if it was not the deleted one
			this._chosen = Math.max(0, this._formats.findIndex(format => format.placeholder === chosen?.placeholder &&
				format.label === chosen?.label));
			this.updatePreview();
			this.focusCard(this._chosen);
		}, this.egw().lang("Delete %1?", format.label), this.egw().lang("Delete format"), {},
			Et2Dialog.BUTTONS_YES_NO, Et2Dialog.QUESTION_MESSAGE, undefined, this.egw());
	}

	/** Keep the user's own formats in the preference */
	protected storeOwn()
	{
		this.egw().set_preference("addressbook", Et2PlaceholderSnippet.PREFERENCE, this._own.length ? this._own : "");
	}

	/**
	 * The editor's name or text changed
	 */
	protected onEdit(field : "label" | "placeholder", value : string)
	{
		if(!this._editing)
		{
			return;
		}
		this._editing[field] = value;
		if(field === "placeholder")
		{
			clearTimeout(this._editTimer);
			this._editTimer = setTimeout(() => this.updateEditPreview(), (<typeof Et2PlaceholderSnippet>this.constructor).PREVIEW_DELAY);
		}
	}

	/**
	 * Merge the format being edited with the chosen contact
	 */
	protected updateEditPreview()
	{
		const edit = this._editing;
		if(!edit)
		{
			return;
		}
		const contact_id = this.contactId();
		edit.merged = null;
		if(!contact_id || !edit.placeholder.trim())
		{
			this.renderFormats();
			return;
		}
		const placeholder = edit.placeholder;
		this.merge(placeholder, contact_id).then(merged =>
		{
			if(this._editing === edit && edit.placeholder === placeholder && this.contactId() === contact_id)
			{
				edit.merged = merged;
				this.renderFormats();
				this.growIfNeeded();
			}
		});
	}

	/**
	 * Fit the dialog again if what it shows no longer fits into it
	 *
	 * The cards and the editor's preview have room for a few lines, a longer address, or an own
	 * format's card in another row, would make the dialog scroll.
	 */
	protected growIfNeeded()
	{
		const body = <HTMLElement>(<any>this.dialog)?.shadowRoot?.querySelector("[part=body]");
		if(body && body.scrollHeight > body.clientHeight)
		{
			this.refit();
		}
	}

	/**
	 * Open the placeholder dialog, offering addressbook's placeholders, to put one in the format
	 * where the cursor is
	 *
	 * It previews with the chosen contact, and opens beside this dialog, so the user sees the
	 * format change.
	 */
	async pickPlaceholder()
	{
		this.closePicker();
		const picker = this._picker = <Et2PlaceholderSelect>document.createElement("et2-placeholder-select");
		picker.apps = ["addressbook"];
		picker.noMergedText = true;
		const contact_id = this.contactId();
		picker.previewEntry = contact_id ? {app: "addressbook", id: contact_id} : null;
		picker.addEventListener("et2-insert", (event : CustomEvent) =>
		{
			const textarea = this.getDialogWidget<HTMLElement>("formats")?.querySelector<any>(".placeholder-snippet__text");
			if(!textarea || !this._editing)
			{
				return;
			}
			textarea.setRangeText(event.detail.text, undefined, undefined, "end");
			this.onEdit("placeholder", textarea.value);
		});
		document.body.append(picker);
		if(!await picker.show() || this._picker !== picker)
		{
			picker.remove();
			return;
		}
		// A centred dialog that grows moves left, so place it once it has its size
		await Et2PlaceholderSnippet.settled(<HTMLElement>(<any>picker.dialog)?.panel);
		if(this._picker !== picker)
		{
			return;
		}
		const restore = this.placeBeside(picker.dialog);
		picker.dialog.addEventListener("close", () =>
		{
			picker.remove();
			if(this._picker === picker)
			{
				this._picker = null;
			}
			restore();
		}, {once: true});
	}

	/** Close the placeholder dialog, if it is open */
	protected closePicker()
	{
		const picker = this._picker;
		this._picker = null;
		picker?.close();
		picker?.remove();
	}

	/**
	 * Put another dialog to the right of this one, both side by side in the middle of the window
	 *
	 * Dialogs are moved like the user drags them, by a translation of their panel, so the user
	 * can still drag them from there.  Without room for both, the other dialog keeps to the
	 * window's right edge and covers part of this one.
	 *
	 * @return puts this dialog back where it was
	 */
	protected placeBeside(other : Et2Dialog) : () => void
	{
		const mine = <HTMLElement>(<any>this.dialog)?.panel;
		const theirs = <HTMLElement>(<any>other)?.panel;
		if(!mine || !theirs)
		{
			return () => {};
		}
		const before = {x: mine.getAttribute("data-x"), y: mine.getAttribute("data-y"), transform: mine.style.transform};
		const a = mine.getBoundingClientRect();
		const b = theirs.getBoundingClientRect();
		const gap = parseFloat(getComputedStyle(document.documentElement).fontSize);
		const left = Math.max(0, (window.innerWidth - a.width - gap - b.width) / 2);
		const top = Math.min(a.top, b.top);
		Et2PlaceholderSnippet.moveBy(mine, left - a.left, top - a.top);
		Et2PlaceholderSnippet.moveBy(theirs, Math.max(0, Math.min(left + a.width + gap, window.innerWidth - b.width)) - b.left, top - b.top);
		return () =>
		{
			if(!mine.isConnected)
			{
				return;
			}
			mine.style.transform = before.transform;
			before.x === null ? mine.removeAttribute("data-x") : mine.setAttribute("data-x", before.x);
			before.y === null ? mine.removeAttribute("data-y") : mine.setAttribute("data-y", before.y);
		};
	}

	/**
	 * Wait until an element's size stays the same for a few frames, at most about half a second
	 *
	 * A frame is also over after 50ms, as a hidden tab gets no animation frames.
	 */
	protected static async settled(element : HTMLElement | null)
	{
		let last = "", stable = 0;
		for(let frames = 0; element && frames < 10 && stable < 3; frames++)
		{
			await new Promise(resolve =>
			{
				requestAnimationFrame(resolve);
				setTimeout(resolve, 50);
			});
			const rect = element.getBoundingClientRect();
			const size = rect.width + "x" + rect.height;
			stable = size === last ? stable + 1 : 0;
			last = size;
		}
	}

	/** Move a dialog's panel, the way dragging it does */
	protected static moveBy(panel : HTMLElement, dx : number, dy : number)
	{
		const x = (parseFloat(panel.getAttribute("data-x")) || 0) + dx;
		const y = (parseFloat(panel.getAttribute("data-y")) || 0) + dy;
		panel.style.transform = "translate(" + x + "px," + y + "px)";
		panel.setAttribute("data-x", "" + x);
		panel.setAttribute("data-y", "" + y);
	}

	/**
	 * Show one card per format, with the contact's address in it, or the editor
	 */
	protected renderFormats()
	{
		const container = this.getDialogWidget<HTMLElement>("formats");
		if(!container)
		{
			return;
		}
		const text = (merged : string | null) =>
			merged === null ? this.egw().lang("Choose a contact to see the address") :
			(merged || this.egw().lang("No data for the selected entry"));
		const lang = (phrase : string) => this.egw().lang(phrase);

		render(this._editing ? this.editorTemplate(text) : html`
			<div class="placeholder-snippet__row">
				<div class="placeholder-snippet__cards" role="radiogroup" aria-label=${lang("Format")}>
					${this._formats.map((format, index) => html`
						<div class="placeholder-snippet__slot">
							<button type="button" class="placeholder-snippet__card" role="radio"
									aria-checked=${index === this._chosen ? "true" : "false"}
									tabindex=${index === this._chosen ? 0 : -1}
									?disabled=${format.merged === ""}
									@click=${() => this.choose(index)}
									@keydown=${(event : KeyboardEvent) => this.handleCardKey(event, index)}
									@dblclick=${() =>
									{
										this.choose(index);
										if(this.value)
										{
											this.insert(this.value);
											this.close();
										}
									}}>
								<span class="placeholder-snippet__label">${format.label}</span>
								<span class=${classMap({
									"placeholder-snippet__merged": true,
									"placeholder-snippet__merged--empty": !format.merged
								})}>${text(format.merged)}</span>
							</button>
							${format.own === undefined ? "" : html`
								<div class="placeholder-snippet__actions">
									<et2-button-icon image="pencil" statustext=${lang("Edit format")} label=${lang("Edit format")} noSubmit
										@click=${() => this.edit(format.own)}></et2-button-icon>
									<et2-button-icon image="trash" statustext=${lang("Delete format")} label=${lang("Delete format")} noSubmit
										@click=${() => this.deleteOwn(format.own)}></et2-button-icon>
								</div>`}
						</div>`)}
				</div>
				<et2-button-icon class="placeholder-snippet__add" image="plus-circle" noSubmit
					statustext=${lang("Add a format")} label=${lang("Add a format")}
					@click=${() => this.edit()}></et2-button-icon>
			</div>`, container);
	}

	/**
	 * The editor of a format: its name, its text with the placeholders, and how it merges
	 */
	protected editorTemplate(text : (merged : string | null) => string)
	{
		const edit = this._editing;
		const lang = (phrase : string) => this.egw().lang(phrase);
		return html`
			<div class="placeholder-snippet__editor">
				<et2-textbox class="placeholder-snippet__name" label=${lang("Name")} .value=${edit.label}
					@sl-input=${(event) => this.onEdit("label", event.target.value)}></et2-textbox>
				<et2-textarea class="placeholder-snippet__text" label=${lang("Format")} rows="5" .value=${edit.placeholder}
					@sl-input=${(event) => this.onEdit("placeholder", event.target.value)}></et2-textarea>
				<div class="placeholder-snippet__field">
					<span></span>
					<div class="placeholder-snippet__editor-buttons">
						<et2-button image="braces" noSubmit label=${lang("Insert placeholder")}
							@click=${() => this.pickPlaceholder()}></et2-button>
					</div>
				</div>
				<div class="placeholder-snippet__field">
					<span class="placeholder-snippet__field-label" id="placeholder_snippet_preview">${lang("Preview")}</span>
					<div class="placeholder-snippet__preview" aria-labelledby="placeholder_snippet_preview">
						<span class=${classMap({
							"placeholder-snippet__merged": true,
							"placeholder-snippet__merged--empty": !edit.merged
						})}>${edit.placeholder.trim() || !this.contactId() ? text(edit.merged) :
							  lang("Type the format to see the chosen contact's address in it")}</span>
					</div>
				</div>
			</div>`;
	}
}
