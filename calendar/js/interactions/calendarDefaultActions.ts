/*
 * EGroupware calendar: what a view does with a change of an event, or a request for a new one,
 * when no handler did it
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */

import {Et2Dialog} from "../../../api/js/etemplate/Et2Dialog/Et2Dialog";
import type {
	CalendarEventChangeDetail,
	CalendarEventCreateDetail,
	CalendarReorderDetail
} from "../CalendarView/CalendarView";
import {seriesSplitPrompt} from "../eventPrompts";
import {AnyEventRecord, EVENT_UID_PREFIX, eventId, isRecurring} from "../eventInfo";
import {startOfDay, toEventDate, ymd} from "../layout/dates";

/** What the default actions need from the view */
export interface CalendarActionView extends HTMLElement
{
	egw() : any;
	getInstanceManager?() : any;
}

/** One day in seconds */
const DAY_S = 86400;

/** The element that shows the event, if it can show that it is being saved */
type LoadingElement = HTMLElement & { loading? : boolean };

/** Options of a default action */
export interface DefaultActionOptions
{
	/** Called when the change is not saved after all (the user cancelled a question, the request failed) */
	cancelled? : () => void;
}

/**
 * Dispatch `et2-event-change` from the view and, unless a listener cancelled it, save the change
 *
 * @return true when the change is being saved by the view, false when a listener took it over
 */
export function dispatchEventChange(view : CalendarActionView, detail : CalendarEventChangeDetail, options : DefaultActionOptions = {}) : boolean
{
	const event = new CustomEvent<CalendarEventChangeDetail>("et2-event-change", {
		bubbles: true,
		composed: true,
		cancelable: true,
		detail
	});
	if(!view.dispatchEvent(event))
	{
		return false;
	}
	saveEventChange(view, detail, options);
	return true;
}

/**
 * Dispatch `et2-event-create` from the view and, unless a listener cancelled it, open the dialog for
 * a new event
 *
 * @return true when the view opened the dialog
 */
export function dispatchEventCreate(view : CalendarActionView, detail : CalendarEventCreateDetail) : boolean
{
	const event = new CustomEvent<CalendarEventCreateDetail>("et2-event-create", {
		bubbles: true,
		composed: true,
		cancelable: true,
		detail
	});
	if(!view.dispatchEvent(event))
	{
		return false;
	}
	openNewEvent(view, detail);
	return true;
}

/**
 * Dispatch `et2-reorder` from the view.  There is no default: the owners of the view are the
 * application's to change.
 */
export function dispatchReorder(view : HTMLElement, detail : CalendarReorderDetail)
{
	view.dispatchEvent(new CustomEvent<CalendarReorderDetail>("et2-reorder", {
		bubbles: true,
		composed: true,
		detail
	}));
}

/**
 * Length of a record in seconds, end - start; 0 when start or end can not be read
 */
export function recordDuration(record : AnyEventRecord) : number
{
	const start = toEventDate(record?.start);
	const end = toEventDate(record?.end);
	const duration = (end.getTime() - start.getTime()) / 1000;
	return isNaN(duration) ? 0 : duration;
}

/**
 * Whole days a record covers, at least one: its length rounded to days
 */
export function recordDays(record : AnyEventRecord) : number
{
	return Math.max(1, Math.round(recordDuration(record) / DAY_S));
}

/**
 * The duration to send to the server's move request
 *
 * - An event dropped on the all-day area is to become whole day and non-blocking, which the
 *   server does for the duration "whole_day": it then makes the event as many whole days long as
 *   its stored length rounds to, and at least one.
 * - A move that leaves the event timed, or leaves it whole day: none.  The server then keeps the
 *   event's length and leaves it blocking or non-blocking as it is; for a length it would make
 *   the event blocking.
 * - Otherwise (a whole-day event moved to a time, a resize) the new length in seconds.
 */
export function moveDuration(detail : CalendarEventChangeDetail) : number | string | null
{
	if(detail.nonBlocking)
	{
		return "whole_day";
	}
	if(detail.action === "move" && !!detail.wholeDay === !!detail.value?.whole_day)
	{
		return null;
	}
	return detail.duration;
}

/**
 * Save a change of an event on the server, as `et2-event-change` describes it
 *
 * - move and resize: `calendar.calendar_uiforms.ajax_moveEvent` with the occurrence (exception) or
 *   series id, the event's owner, the new start, the target owners, the duration (only where the
 *   length changes, see moveDuration()) and, for a series,
 *   the start of the changed occurrence; a series first asks whether to split it, and nothing is
 *   saved without OK.  An integrated InfoLog entry is moved with
 *   `stylite_infolog_calendar_integration::ajax_moveInfologEvent`.
 * - invite and change_participant: `calendar.calendar_uiforms.ajax_invite` with the id, the target
 *   owners to add and, for change_participant, the source owners to remove.
 * - link: `<app>.etemplate_widget_link.ajax_link.etemplate` and the message "Linked".
 *
 * The event element shows it is loading until the server answered.  `options.cancelled` is called
 * when the request failed, the series question was not confirmed, or the server answered a move
 * or resize of a calendar event without sending a new record of it (it saved nothing).
 */
export function saveEventChange(view : CalendarActionView, detail : CalendarEventChangeDetail, options : DefaultActionOptions = {})
{
	const egw = view.egw();
	const record = detail.value;
	if(!record || typeof egw?.request !== "function")
	{
		return;
	}
	const element = <LoadingElement>detail.event;
	const loading = (on : boolean) =>
	{
		if(element && "loading" in element)
		{
			element.loading = on;
		}
	};
	// The event's record in the data store: the server sends a new one with its answer when it
	// saved (or removed) the event
	const stored = () => record.row_id && typeof egw.dataGetUIDdata === "function" ?
						 egw.dataGetUIDdata(EVENT_UID_PREFIX + record.row_id)?.data : undefined;
	const before = stored();
	const done = () => loading(false);
	const moved = () =>
	{
		loading(false);
		if(before && stored() === before)
		{
			// Answered without a new record: nothing was saved (eg. the event is gone, or may not
			// be changed), so what the view shows of the change is taken back
			options.cancelled?.();
		}
	};
	const failed = () =>
	{
		loading(false);
		options.cancelled?.();
	};
	const id = detail.button === "series" ? record.id : (record.app_id ?? record.id);
	const send = () =>
	{
		loading(true);
		egw.request("calendar.calendar_uiforms.ajax_moveEvent", [
			id,
			record.owner,
			detail.start,
			detail.targetOwner?.length ? detail.targetOwner : record.owner,
			moveDuration(detail),
			detail.button === "series" ? (record.recur_date ?? record.start) : null
		]).then(moved, failed);
	};

	switch(detail.action)
	{
		case "move":
		case "resize":
			if(record.app === "infolog")
			{
				loading(true);
				egw.request("stylite_infolog_calendar_integration::ajax_moveInfologEvent",
					[record.app_id, detail.start, detail.duration]).then(done, failed);
				return;
			}
			if(detail.button === "series" && isRecurring(record))
			{
				seriesSplitPrompt.call(view, record, toEventDate(record.start), (button) =>
				{
					if(button == Et2Dialog.OK_BUTTON)
					{
						send();
					}
					else
					{
						options.cancelled?.();
					}
				});
				return;
			}
			send();
			return;

		case "invite":
		case "change_participant":
			loading(true);
			egw.request("calendar.calendar_uiforms.ajax_invite", [
				id,
				detail.targetOwner ?? [],
				detail.action === "change_participant" ? (detail.sourceOwner ?? []) : []
			]).then(done, done);
			return;

		case "link":
			if(!detail.links?.length)
			{
				return;
			}
			egw.request((egw.app_name?.() || "calendar") + ".etemplate_widget_link.ajax_link.etemplate", [
				"calendar", eventId(record), detail.links, view.getInstanceManager?.()?.etemplate_exec_id
			]).then((result) =>
			{
				if(result)
				{
					egw.message?.(egw.lang("Linked"));
				}
			});
			return;
	}
}

/**
 * The parameters of the dialog for a new event, from `et2-event-create`
 *
 * A click on a time slot gives day, hour and minute (the dialog adds the default length); a
 * click in a list gives the day and the start of the working day; a drag gives start and end; the
 * all-day area gives the day from 00:00 to 23:59, non-blocking when clicked.  The owners are
 * those of the column, the category (`cat_id`) that of a planner row.  Dropped entries are added as links (the link registry's add_app and
 * add_id parameters).
 */
export function newEventOptions(egw : any, detail : CalendarEventCreateDetail) : { [name : string] : any }
{
	const options : { [name : string] : any } = {};
	const start = detail.start;
	if(detail.wholeDay)
	{
		const end = new Date(detail.end.getTime());
		end.setUTCHours(23, 59, 0, 0);
		options.start = startOfDay(start).toJSON();
		options.end = end.toJSON();
		if(detail.nonBlocking)
		{
			options.non_blocking = true;
		}
	}
	else if(detail.dragged)
	{
		options.start = start.toJSON();
		options.end = detail.end.toJSON();
	}
	else
	{
		options.date = ymd(start);
		options.hour = start.getUTCHours();
		options.minute = start.getUTCMinutes();
	}
	if(detail.owner?.length)
	{
		options.owner = detail.owner.join(",");
	}
	if(detail.category)
	{
		options.cat_id = detail.category;
	}
	if(detail.links?.length)
	{
		const registry = egw?.link_get_registry?.("calendar") || {};
		const add_app = registry.add_app || "link_app";
		const add_id = registry.add_id || "link_id";
		options[add_app] = detail.links.map(link => link.app);
		options[add_id] = detail.links.map(link => link.id);
	}
	return options;
}

/**
 * Open the dialog for a new event, as `et2-event-create` describes it: through the calendar
 * application's add(), else the edit view
 */
export function openNewEvent(view : CalendarActionView, detail : CalendarEventCreateDetail)
{
	const egw = view.egw();
	const options = newEventOptions(egw, detail);
	const calendar = view.getInstanceManager?.()?.app_obj?.calendar ?? (<any>window).app?.calendar;
	if(typeof calendar?.add === "function")
	{
		calendar.add(options);
	}
	else
	{
		egw?.open?.(null, "calendar", "edit", options);
	}
}
