The base class of the calendar views `calendar-stack`, `calendar-timegrid` and `calendar-planner`: date range, owners,
granularity, weekend, working hours, the event filters, and the handlers the application gives a view. It registers no
element of its own and is not used on its own. Its properties and events are documented on their declarations in
`CalendarView.ts`; this page describes how the views pass the user's changes on.

## Handlers

`onchange(event, widget)` is called for every `et2-change` from inside the view (the user clicked a week number, an
owner, a day title, a planner header cell or row title). `event.detail` has what was asked for (see below), `widget` is
the view the event came from (eg. the row of a stack).

`oneventChange(event, widget, button)` is called for every `et2-event-change`: `widget` is the calendar-event that was
changed, `button` the answer to the series question. Returning false does the same as `event.preventDefault()`.

In a template the attributes `onchange` and `onevent_change` set them.

## Events of the user's changes

All are `CustomEvent`s dispatched from the view the user acted in (from a row of a stack they pass the stack), bubbling
and composed. `et2-event-change` and `et2-event-create` are cancelable: unless a listener calls `preventDefault()` the
view does the default given below. Dates are `Date`s of user time as UTC (as the records' times), owners lists of ids
as strings. The records in the details are copies; the cached records are never changed.

The events tell what the user did; the default is done by the code that dispatched the event, not by a listener. So
dispatching one of these events by hand does nothing but call the listeners. To make a change from code, with its
default, call `dispatchEventChange(view, detail)` or `openNewEvent(view, detail)` of
`calendar/js/interactions/calendarDefaultActions.ts`; "Changing an event from code" in `CalendarEvent.md` has an example.

### et2-change

```ts
interface CalendarChangeDetail
{
	view? : "day" | "week";     // the view to change to
	plannerView? : "day" | "week" | "month";  // planner: the range around date, staying in the planner
	sortby? : "user" | "month" | "category";  // planner: how to group the rows
	category? : string[];       // planner: the categories to show
	date? : Date;               // the day to show (the first day of a week)
	startDate? : Date;          // first and last day of the range asked for
	endDate? : Date;
	owner? : string[];          // the owners to show
}
```

Only the fields that change are given. There is no default: the view shows what it is given, and the application's
`onchange` handler (`app.calendar.view_change` in the calendar's templates) changes the state.

### et2-event-change

```ts
interface CalendarEventChangeDetail
{
	event? : HTMLElement;       // the calendar-event element
	action? : "move" | "resize" | "invite" | "change_participant" | "link";
	value? : EventRecord;       // copy of the event's record, as shown when the change started
	start? : Date;              // new start (move, resize), the occurrence's start (invite, change_participant)
	end? : Date;                // new end (move, resize)
	duration? : number;         // new length in seconds, end - start (move, resize)
	wholeDay? : boolean;        // move: the event is whole day afterwards
	nonBlocking? : boolean;     // move: dropped on the all-day area, the event is to be non-blocking
	date? : Date;               // midnight of the day it was dropped on (move, invite, change_participant)
	sourceOwner? : string[];    // owners of the column or row it came from
	targetOwner? : string[];    // owners of the column or row it was dropped on
	links? : {app : string, id : string}[];  // link: the dropped entries
	button? : string;           // answer to the series question: "exception", "series",
	                            //   or "single" for an event that does not repeat
}
```

- `move`: an event was dragged to another time, day, all-day area or owner's column or row. Default:
  `calendar.calendar_uiforms.ajax_moveEvent(id, owner, start, targetOwner, duration, occurrence)`. For `button`
  "series" id is the series id and occurrence the start of the changed occurrence, and a series is first asked whether
  to split it (nothing is saved without OK); otherwise id is the event's own id and occurrence null. duration is
  "whole_day" when `nonBlocking`, null for a move that leaves the event timed or leaves it whole day (the server
  keeps its length and whether it blocks; given a length it makes the event blocking), else the seconds. InfoLog entries: `stylite_infolog_calendar_integration::ajax_moveInfologEvent(app_id, start, duration)`.
- `resize`: the end of an event was dragged; `start` is the event's start. Default as for `move`.
- `invite` / `change_participant`: an event was dropped on a column or row of owners who do not take part in it, and
  "Invite" or "Move to" chosen. Default: `calendar.calendar_uiforms.ajax_invite(id, targetOwner, sourceOwner)`, with
  an empty list instead of sourceOwner for `invite`.
- `link`: entries of another application were dropped on the event. Default:
  `<app>.etemplate_widget_link.ajax_link.etemplate("calendar", id, links, exec_id)` and the message "Linked".

The event shows it is loading while the default saves. When nothing was saved (the series question was not confirmed,
the request failed, or the server sent no new record), a resized event shows its old end again. The saved records
reach the views through the data cache.

### et2-event-create

```ts
interface CalendarEventCreateDetail
{
	start : Date;               // midnight for a whole-day event
	end : Date;                 // 23:59 of the last day for a whole-day event
	owner : string[];           // owners of the column or row
	wholeDay : boolean;         // asked for in the all-day area
	nonBlocking? : boolean;     // all-day area clicked: non-blocking
	dragged : boolean;          // a range was dragged; false for a click, where the end is a suggestion
	dayOnly? : boolean;         // a list (no time scale): only the day was chosen
	links? : {app : string, id : string}[];  // entries of other applications dropped there
	category? : string;         // planner: category of the row
}
```

A click on empty time (the slot, the default length), a press dragged over a range, a click on the all-day area or an
empty list, or entries of another application dropped on empty time. Default: `app.calendar.add(options)` (else the
edit view) with `{date, hour, minute}`, `{start, end}` or `{start, end, non_blocking}`, `owner` comma separated,
`cat_id` from `category`, and the links as the link registry's `add_app` / `add_id` parameters (`link_app`,
`link_id`).

### et2-reorder

```ts
interface CalendarReorderDetail
{
	kind : "columns" | "rows";  // a day's owner columns, or a stack's owner rows
	owner : string[];           // all owners in the new order
	item : string[];            // the owner(s) dragged
	oldIndex : number;
	newIndex : number;
}
```

Not cancelable, there is no default: the view keeps showing its owners in their order until its `owner` (or a stack's
rows) change.

## Examples

### Following the user's navigation

```ts
const view = document.querySelector("calendar-stack");
view.onchange = (event, widget) => console.log("show", event.detail);
```

### Saving a change yourself

A listener that saves the change itself cancels the event, so the view does not save it as well:

```ts
view.addEventListener("et2-event-change", (event : CustomEvent<CalendarEventChangeDetail>) =>
{
	if(event.detail.action === "link")
	{
		event.preventDefault();
		linkEntries(event.detail.value, event.detail.links);
	}
});
```
