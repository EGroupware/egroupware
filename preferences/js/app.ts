/**
 * EGroupware Preferences
 *
 * @link https://www.egroupware.org
 * @author Ralf Becker <rb-At-egroupware.org>
 * @package preferences
 */

import {EgwApp} from '../../api/js/jsapi/egw_app';
import type {Et2Button} from "../../api/js/etemplate/Et2Button/Et2Button";
import type {Et2VfsSelectButton} from "../../api/js/etemplate/Et2Vfs/Et2VfsSelectButton";
import type {Et2Hidden} from "../../api/js/etemplate/Et2Textbox/Et2Hidden";
import type {Et2FileItem} from "../../api/js/etemplate/Et2File/Et2FileItem";
import type {Et2Description} from "../../api/js/etemplate/Et2Description/Et2Description";
import {Et2Dialog} from "../../api/js/etemplate/Et2Dialog/Et2Dialog";
// app is an ambient global (declare global {} in egw_global.d.ts, unconditionally included
// via tsconfig's "**/*.d.ts") - no import needed or possible.

/**
 * JavaScript for Preferences
 *
 * @augments EgwApp
 */
export class PreferencesApp extends EgwApp
{
	/**
	 * Constructor
	 *
	 */
	constructor()
	{
		// call parent
		super("preferences");
	}

	/**
	 * This function is called when the etemplate2 object is loaded
	 * and ready.  If you must store a reference to the et2 object,
	 * make sure to clean it up in destroy().
	 *
	 * @param et2 etemplate2 Newly ready object
	 * @param name
	 */
	et2_ready(et2, name)
	{
		// call parent
		super.et2_ready(et2, name);

		if (name === "preferences.settings")
		{
			// closing the item of a vfs_file or vfs_dir preference removes the file or directory
			this.et2.getDOMNode().addEventListener("sl-after-hide", this.vfsFileRemoved);
		}
	}

	/**
	 * A file or directory got picked with the filemanager button of a vfs_file or vfs_dir preference: set it as value
	 *
	 * @param {Event} _ev
	 * @param {Et2VfsSelectButton} _picker
	 */
	vfsSelected(_ev : Event, _picker : Et2VfsSelectButton)
	{
		const selected = Object.values(_picker.value || []);
		const path = typeof selected[0] === "object" ? (selected[0] as any)?.path : selected[0];
		if (!path) return;

		const row = _picker.parentElement;
		const input = <Et2Hidden>row?.querySelector("et2-hidden");
		if (!input) return;

		input.value = path;
		input.dispatchEvent(new Event("change", {bubbles: true}));

		// show the picked file by its name, a directory by its path, as its name alone is ambiguous
		const item = <Et2FileItem>row.querySelector("et2-file-item.prefFileItem");
		const name = <Et2Description>item?.querySelector("et2-description");
		if (item && name)
		{
			name.value = _picker.mode === "select-dir" ? path : path.split("/").pop();
			item.statustext = path;
			item.hidden = false;
		}
	}

	/**
	 * The file or directory of a vfs_file or vfs_dir preference got removed: clear its value
	 *
	 * @param {Event} _ev sl-after-hide of the file item
	 */
	protected vfsFileRemoved(_ev : Event)
	{
		const item = <Et2FileItem>_ev.target;
		if (item?.localName !== "et2-file-item" || !item.classList.contains("prefFileItem") || item.disabled) return;

		const input = <Et2Hidden>item.parentElement?.querySelector("et2-hidden");
		if (input && input.value)
		{
			input.value = "";
			input.dispatchEvent(new Event("change", {bubbles: true}));
		}
	}

	addToken(_ev : PointerEvent, _button : Et2Button)
	{
		this.openDialog('preferences.EGroupware\\Preferences\\Token.edit');
	}

	editToken(_action, _selection)
	{
		this.openDialog('preferences.EGroupware\\Preferences\\Token.edit&token_id='+_selection[0].id.split('::')[1]);
	}

	refreshToken(_msg, _type)
	{
		this.et2.getWidgetById('token').refresh();	// refresh token NM
		this.egw.refresh(_msg, _type);
	}
}

app.classes.preferences = PreferencesApp;