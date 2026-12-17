/**
 * Questions the calendar asks before a recurring event is edited
 *
 * recurPrompt(): edit this occurrence as an exception, or the whole series?  Asked before an
 * event is opened, moved, deleted or its status changed.
 * seriesSplitPrompt(): really change the start of a series?  Asked before the start or duration of
 * a whole series is changed, which ends the series and starts a new one.
 *
 * What is asked and what an answer opens comes from eventInfo.ts (recurPromptInfo(),
 * seriesSplitPromptInfo(), which show nothing); this module shows the dialog and calls the handler,
 * and is what code that needs the user's answer calls.
 *
 * The egw object used for translation, the dialog and opening the edit view: with an object
 * carrying `egw` (an egw object, or a function returning one) as `this`, that one; otherwise the
 * calendar egw of the opener window, or of this window when there is no opener or it can not be
 * reached.  The handler is called with the same `this` the question was asked with.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {Et2Dialog} from "../../api/js/etemplate/Et2Dialog/Et2Dialog";
import {formatDate} from "../../api/js/etemplate/Et2Date/Et2Date";
import {
	AnyEventRecord,
	editRequest,
	recurPromptInfo,
	SeriesPrompt,
	seriesSplitPromptInfo
} from "./eventInfo";

/**
 * Handler for the answer to a question
 *
 * @param button_id the answer: exception, series or cancel for recurPrompt() (single for an event
 *	that does not repeat); Et2Dialog.OK_BUTTON or Et2Dialog.CANCEL_BUTTON for seriesSplitPrompt()
 * @param event_data the event record the question was asked for
 */
export type PromptCallback = (button_id : string | number, event_data : AnyEventRecord) => any;

/** The egw object to ask with, see the module description */
function promptEgw(context : any) : any
{
	// window.opener can be from a different origin, then reading its egw throws
	try
	{
		return context?.egw ? (typeof context.egw == 'function' ? context.egw() : context.egw) :
			window.opener && typeof window.opener.egw != 'undefined' ? window.opener.egw('calendar') : window.egw('calendar');
	}
	catch(e)
	{
		return window.egw('calendar');
	}
}

/** The Et2Dialog message type for a question's type */
const dialogType = (prompt : SeriesPrompt) => prompt.type === 'warning' ? Et2Dialog.WARNING_MESSAGE : Et2Dialog.QUESTION_MESSAGE;

/**
 * Ask before a recurring event is edited: as an exception (this occurrence only), or the whole
 * series?  Then the callback is called with the answer.
 *
 * For a recurring event (non-zero recur_type) a question dialog titled "This event is part of a
 * series" is shown, with the event's title (or "private" for a private event the user may not
 * see) and the buttons "Edit exception" (id exception, default), "Edit series" (series) and
 * "Cancel" (cancel).  For any other event nothing is asked and the callback is called at once
 * with "single".
 *
 * Without a callback the answer opens the edit view with egw.open(app_id, app || 'calendar',
 * 'edit', params): params are extraData's fields plus `date`, the event's start as ISO string
 * (or as it is when start is not a Date), and exception = '1' for "exception".  "cancel" opens
 * nothing.  What is opened is decided when the question is asked.
 *
 * @param eventData event record: app_id, start, recur_type, title, is_private, app
 * @param callback called with the answer and eventData
 * @param extraData further parameters for the edit view opened without a callback
 */
export function recurPrompt(this : any, eventData : AnyEventRecord, callback? : PromptCallback, extraData? : { [name : string] : any })
{
	const egw = promptEgw(this);
	const that = this;

	if(typeof callback != 'function')
	{
		const requests = {
			exception: editRequest(eventData, 'exception', extraData),
			series: editRequest(eventData, 'series', extraData),
			single: editRequest(eventData, 'single', extraData)
		};
		callback = function(button_id)
		{
			const request = requests[button_id];
			if(request)
			{
				egw.open(request.id, request.app, 'edit', request.params);
			}
		};
	}

	const prompt = recurPromptInfo(eventData, egw);
	if(prompt)
	{
		Et2Dialog.show_dialog(
			function(button_id)
			{
				callback.call(that, button_id, eventData);
			},
			prompt.message, prompt.title, {}, prompt.buttons, dialogType(prompt), "", egw
		);
	}
	else
	{
		callback.call(this, 'single', eventData);
	}
}

/**
 * Ask before the start or duration of a whole series is changed: the series is ended and a new
 * one with the changes created.  Then the callback is called with the answer.
 *
 * For a recurring event (non-zero recur_type) a warning dialog titled "This event is part of a
 * series" with OK / Cancel is shown, with the event's title (or "private" for a private event the
 * user may not see) and the date the series will end: "today" when the occurrence is before now,
 * otherwise the occurrence's date in the user's date format.  For any other event nothing is
 * asked and the callback is not called.
 *
 * @param eventData event record: recur_type, title, is_private
 * @param instanceDate the changed occurrence, user time: a Date, or a string read with new Date()
 * @param callback called with the answer (Et2Dialog.OK_BUTTON or CANCEL_BUTTON) and eventData
 */
export function seriesSplitPrompt(this : any, eventData : AnyEventRecord, instanceDate : Date | string, callback : PromptCallback)
{
	const egw = promptEgw(this);
	const that = this;

	// Now as user time, like the record's dates: the browser's local date and hour (minutes left
	// out) as UTC
	const now = new Date();
	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), -now.getTimezoneOffset(), now.getSeconds());

	const prompt = seriesSplitPromptInfo(eventData, typeof instanceDate == 'string' ? new Date(instanceDate) : instanceDate, egw, {formatDate, today});
	if(prompt)
	{
		Et2Dialog.show_dialog(
			function(button_id)
			{
				callback.call(that, button_id, eventData);
			},
			prompt.message, prompt.title, {}, Et2Dialog.BUTTONS_OK_CANCEL, dialogType(prompt)
		);
	}
}
