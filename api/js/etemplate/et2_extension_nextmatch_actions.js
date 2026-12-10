/**
 * EGroupware eTemplate2 - compatibility stub for app code and templates written for the old nextmatch
 *
 * Nextmatch actions are run by `Et2Nextmatch`'s action controller. This module only keeps the old
 * globals and exports working for apps that still use them:
 * - `nm_action` (eg. `'onExecute' => 'javaScript:nm_action'`) hands the action to the nextmatch it
 *   belongs to, see `Et2Nextmatch.runAction()`
 * - `fetchAll()`, `doLongTask()` and `nm_compare_field()` for app code that calls them
 * - `nm_open_popup()`, `nm_submit_popup()`, `nm_hide_popup()` and the `nm_popup_action` /
 *   `nm_popup_ids` globals for action popups that are still a plain `class="action_popup"` box
 *   instead of an `<et2-dialog>`: such a box is turned into a dialog when its action runs
 * - `nm_activate_link()`
 *
 * New code should use `Et2Nextmatch` (`executeAction()`, `runAction()`, `fetchAllIds()`) and real
 * `<et2-dialog>` popups.
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package etemplate
 * @subpackage api
 * @link https://www.egroupware.org
 */

/**
 * Find the nextmatch an action belongs to: it is set on the actions by the nextmatch's action controller
 *
 * @param {EgwAction} _action
 * @returns {Et2Nextmatch|null}
 */
function actionNextmatch(_action)
{
	for(let action = _action; action; action = action.parent)
	{
		if(action.data?.nextmatch)
		{
			return action.data.nextmatch;
		}
	}
	return null;
}

/**
 * Run a nextmatch action, as the nextmatch it belongs to would have
 *
 * An action outside of any nextmatch (eg. in a tree) only gets its url opened: in a popup of the
 * action's size, or in the given target.
 *
 * @param {EgwAction} _action
 * @param {EgwActionObject[]} _senders selected rows
 * @param {object} _target
 * @param {{ids: string[], all: boolean}} [_ids] rows to run it on, default the nextmatch's selection
 * @deprecated give the action no onExecute, or call Et2Nextmatch.runAction()
 */
export function nm_action(_action, _senders, _target, _ids)
{
	const nm = actionNextmatch(_action);
	if(nm && typeof nm.runAction === "function")
	{
		return nm.runAction(_action, _senders || [], _target,
			_ids ? {ids: _ids.ids || [], all: _ids.all === true} : undefined);
	}
	const url = _action.data?.url;
	if(!url)
	{
		egw().debug("warn", "nm_action(): no nextmatch and no url for action", _action);
		return;
	}
	const ids = (_ids?.ids || (_senders || []).map(sender => sender.id)).map(id => String(id).split("::").pop());
	egw().open_link(url.replace(/(\$|%24)id/, encodeURIComponent(ids.join(","))),
		_action.data.target || (_action.data.nm_action === "popup" ? "_blank" : _target),
		_action.data.width ? _action.data.width + "x" + _action.data.height : false);
}

/**
 * Fetch all IDs to the client side, user wants to do something with them...
 *
 * Hands over to the nextmatch's own fetchAllIds(); the callback gets the ids without their "app::" prefix.
 * Returns false, and does not call the callback, unless "select all" is active.
 *
 * @param {string[]} ids Array of selected IDs
 * @param {Et2Nextmatch} nextmatch
 * @param {function} callback Callback function
 * @returns {Boolean}
 * @deprecated use Et2Nextmatch.fetchAllIds()
 */
export function fetchAll(ids, nextmatch, callback)
{
	if(!nextmatch || typeof nextmatch.fetchAllIds !== "function" || !nextmatch.getSelection().all)
	{
		return false;
	}
	nextmatch.fetchAllIds().then(
		idsArr => callback.call(this, idsArr.map(id => String(id).split("::").pop())),
		// canceled by the user: callback is not called
		() => {}
	);
	return true;
}

/**
 * Fetch all IDs and run a long task.
 *
 * @param {String[]} idsArr Array of IDs
 * @param {boolean} all True if all IDs are selected.  They'll have to be fetched if missing.
 * @param {EgwAction} _action
 * @param {Et2Nextmatch} nextmatch
 * @returns {Boolean} false if nothing was done, as only one row is selected and the action has egw_open
 * @deprecated use Et2Nextmatch.executeAction() with nmAction "long_task"
 */
export function doLongTask(idsArr, all, _action, nextmatch)
{
	if(!all && idsArr.length <= 1 && typeof _action.data.egw_open !== "undefined")
	{
		return false;
	}
	const run = ids => window.Et2Dialog.long_task(null, _action.data.message || _action.caption,
		_action.data.title, _action.data.menuaction, ids);
	if(!all || !fetchAll(idsArr, nextmatch, run))
	{
		run(idsArr);
	}
	return true;
}

/**
 * Callback to check if a certain field (_action.data.fieldId) is (not) equal to given value (_action.data.fieldValue)
 *
 * If field is not found, we return false too!
 *
 * @param _action egwAction object, we use _action.data.fieldId to check agains _action.data.fieldValue
 * @param _senders array of egwActionObject objects
 * @param _target egwActionObject object, get's called for every object in _senders
 * @returns boolean true if field found and has specified value, false otherwise
 */
export function nm_compare_field(_action, _senders, _target)
{
	let value;
	const field = document.getElementById(_action.data.fieldId);
	if(field)
	{
		value = field.value;
	}
	else
	{
		const widget = actionNextmatch(_action)?.getWidgetById(_action.data.fieldId);
		if(!widget)
		{
			return false;
		}
		value = widget.value ?? widget.getValue?.();
	}
	if(_action.data.fieldValue.substr(0, 1) == '!')
	{
		return value != _action.data.fieldValue.substr(1);
	}
	return value == _action.data.fieldValue;
}

window.nm_action = nm_action;
window.fetchAll = fetchAll;
window.doLongTask = doLongTask;
window.nm_compare_field = nm_compare_field;
window.nm_popup_action = null;
window.nm_popup_ids = null;

/**
 * Open popup for a certain action requiring further input
 *
 * The popup is the element whose id is the action id plus "_popup". An `<et2-dialog>` is just shown;
 * a plain box is turned into a dialog, with its buttons in the footer. Clicking one of them sets the
 * `nm_popup_action` / `nm_popup_ids` globals before running its own onclick, which usually calls
 * `nm_submit_popup(this)`.
 *
 * @param {EgwAction} _action
 * @param {string[]|EgwActionObject[]} _selected selected row ids, or the selected rows
 */
export function nm_open_popup(_action, _selected)
{
	const nm = actionNextmatch(_action);
	if(nm)
	{
		_action.data.nextmatch = nm;
	}
	const uid = nm?.getInstanceManager().uniqueId || "";
	const action = _action;
	const selected = _selected;

	const popup = (nm?.getInstanceManager().DOMContainer || document.body).querySelector("et2-dialog[id*='" + _action.id + "_popup']") ||
		document.body.querySelector("#" + uid + "_" + _action.id + "_popup") ||
		document.body.querySelector("[id*='" + _action.id + "_popup']");
	if(popup && popup instanceof window.Et2Dialog)
	{
		window.nm_popup_action = _action;
		window.nm_popup_ids = _selected;
		popup.show();
	}
	else if(popup)
	{
		const dialog = new window.Et2Dialog(nm?.egw());
		dialog.destroyOnClose = false;
		dialog.id = popup.id;
		popup.removeAttribute("id");
		// Remove class that hides
		popup.classList.remove("prompt");
		popup.classList.remove("action_popup");

		// Set title
		const title = popup.querySelector(".promptheader");
		if(title)
		{
			title.slot = "label";
			dialog.appendChild(title);
		}
		popup.slot = "";

		dialog.addEventListener("close", () =>
		{
			window.nm_popup_action = null;
		});
		// Move buttons
		popup.querySelectorAll('et2-button').forEach((button, index) =>
		{
			button.slot = "footer";
			if(index == 0)
			{
				button.variant = "primary";
			}
			const button_click = button.onclick;
			button.onclick = (e) =>
			{
				window.nm_popup_action = button_click ? action : null;
				window.nm_popup_ids = selected;
				dialog.hide();

				return button_click?.apply(button, e.currentTarget);
			};
			dialog.appendChild(button);
		});
		dialog.appendChild(popup);
		dialog.requestUpdate();

		(nm ? nm.getInstanceManager().DOMContainer : document.body).appendChild(dialog);
	}
}

/**
 * Submit a popup action: runs the action of the open popup as a submit, with the clicked button
 *
 * Must be global, as it's used as onclick action!
 *
 * @param {HTMLElement} button the clicked button
 */
window.nm_submit_popup = function(button)
{
	const action = window.nm_popup_action;
	if(!action)
	{
		return;
	}
	button.clicked = true;

	const selected = window.nm_popup_ids || [];
	const ids = selected.map(id => typeof id === "object" ? id?.id : id).filter(Boolean);
	const senders = selected.filter(sender => typeof sender === "object");

	// the action's nm_action is open_popup, which would only open the popup again
	const nm_action_mode = action.data.nm_action;
	action.data.nm_action = "submit";
	try
	{
		nm_action(action, senders, button, {ids, all: false});
	}
	finally
	{
		action.data.nm_action = nm_action_mode;
	}
	window.nm_hide_popup(button, null);
}

/**
 * Hide popup
 *
 * Must be global, as it's used as onclick action!
 *
 * @param {HTMLElement} element a button in the popup, its id up to "[" is the popup's id without "_popup"
 * @param {string} div_id id of the popup, if known
 * @returns {Boolean}
 */
window.nm_hide_popup = function(element, div_id)
{
	const prefix = element.id.substring(0, element.id.indexOf('['));
	const popup = div_id ? document.getElementById(div_id) :
		document.querySelector("#" + prefix + "_popup") || document.querySelector("[id*='" + prefix + "_popup']");
	popup?.close?.();
	window.nm_popup_action = null;
	window.nm_popup_ids = null;

	return false;
};

/**
 * Activate/click first link in row
 *
 * @param {egwAction} _action
 * @param {array} _senders of egwActionObject
 */
window.nm_activate_link = function(_action, _senders)
{
	_senders[0].iface.getDOMNode().querySelector('.et2_clickable').dispatchEvent(new Event('click'));
};
