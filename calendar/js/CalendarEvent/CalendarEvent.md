One calendar event: time, title, description and status, coloured by its category. The calendar's views show their
events with it: `calendar-daycol` in a day column, its all-day area or a list, `calendar-planner_row` along a planner
row. The view creates the events, places them and handles dragging and resizing; the event shows its record and keeps
it up to date from the data cache.

```html
<calendar-event></calendar-event>
<script>
	document.querySelector("calendar-event").value = {
		id: "100", row_id: "100", app: "calendar", app_id: "100",
		title: "Meeting", description: "Weekly status", location: "Room 1",
		start: "2026-12-15T09:00:00Z", end: "2026-12-15T10:00:00Z",
		owner: 5, participants: {5: "A"}, participant_types: {"": ["Me Myself"]}
	};
</script>
```

## Examples

### In a day column

In a day column (`layout="day"`, the default) the event is positioned absolutely, by time: `--start` and `--end` in
minutes from the day's midnight, in a column that is the whole day high. Overlapping events share the width in lanes,
side by side: `--lanes` is the number of lanes, `--lane` the event's lane, from 0. Of several overlapping events the
first spans from 6% to 70% of the column, the others start at 6% + 94% × lane / lanes and end at 98%, drawn above the
first; `--event-gutter-start`, `--event-gutter-end` and `--event-first-lane-end` change the 6%, 2% and 30%.

```html
<div style="position: relative; height: 72em">
	<calendar-event style="--start: 570; --end: 660; --lane: 0; --lanes: 2"></calendar-event>
	<calendar-event style="--start: 570; --end: 600; --lane: 1; --lanes: 2"></calendar-event>
</div>
```

When there is room for fewer than four lines of text, the event sets `small` and `visible-lines`, and shows the title
(one line) or time and title (two or three lines) instead of time and body. With more room, title and description are
cut to the lines below the time, the last one ending in an ellipsis when there is more. An event that is not small and
whose top is scrolled out of view keeps time and title at the top of what is visible of it, below the time grid's
sticky day headers (`--timegrid-header-height`); header and body are one sticky box for that, the rest of the text is
cut off at the event's end.

### In a planner row

In a planner row (`layout="planner"`) `--left` and `--width` place the event along the row, in percent of the row.
`--lane` of `--lanes` is the lane it is in, as in a day column, only that the lanes of a row lie one below the
other. The row also sets `--start` and `--end`, minutes from the row's start, which resizing reads. The event shows its
title only and renders no more than that, as a planner shows many events at once: of its parts only `base`, `header`,
`title` and `resize-handle`, no time span, body or icons.

```html
<div style="position: relative; height: 4em">
	<calendar-event layout="planner" style="--left: 25; --width: 25; --lane: 1; --lanes: 2"></calendar-event>
</div>
```

### All-day area and list

`layout="all-day"` shows the event inline on one line, for the area above the events of a day. `layout="list"` shows a
line (1.2em high) with title and start time, for a day shown as a list.

```html
<div style="display: flex">
	<calendar-event layout="all-day"></calendar-event>
</div>
<calendar-event layout="list"></calendar-event>
```

### Part of an event

An event of several days is shown in each day it touches. The view passes the part it shows as `placement`
(`start_m` / `end_m`: minutes from midnight of the shown day, `multiday`, `whole_day_on_top`), and the event shows the
times of that part.

```ts
event.placement = {start_m: 22 * 60, end_m: 24 * 60, multiday: true, whole_day_on_top: false};
```

### Extra content

Content can be added before and after the title line, after the icons and after the body. The slots are always there,
hidden while empty.

```html
<calendar-event>
	<sl-icon slot="prefix" name="pin"></sl-icon>
	<span>Added after the description</span>
</calendar-event>
```

### Changes of the record

While connected, the event is registered for its record in the egw.data cache (`calendar::<row_id>`), and stores the
record there if the cache does not have it. A change in the cache fires `et2-event-update` with the new record (a copy,
null when deleted) as `value` and the one shown so far as `previous`. If no listener cancels it, the event shows the
new record, or hides itself when the record was deleted (a new `value` from the parent shows it again). Registering
does not count as a change: the event keeps the value its parent gave it, also when that is a changed copy of the
cached record, and when the element is moved.

A parent that takes the event out itself cancels the update:

```ts
column.addEventListener("et2-event-update", (e) =>
{
	if(e.detail.value && !isOnThisDay(e.detail.value))
	{
		e.preventDefault();
		e.target.remove();
	}
});
```

### Changing an event from code

An event never changes its record and never talks to the server: it shows what is in the egw.data cache. Code that
wants to change an event has three ways, depending on what should happen:

- **Change it as the user would** (announce it, then save it): call `dispatchEventChange(view, detail)` of
  `calendar/js/interactions/calendarDefaultActions.ts`, with the view the event is in. It dispatches
  `et2-event-change` from the view and, unless a listener cancelled it, saves the change with `saveEventChange()`:
  the event shows `loading`, the server is asked, and its answer puts the new record into the cache.
  `saveEventChange(view, detail)` alone saves without announcing. The detail is the one of `et2-event-change` (see
  `CalendarView.md`): `action`, `value` (the record), and for a move or resize `start` and `duration`.
- **Ask the server yourself**: any request the server answers with the event's new record (as the calendar's own
  `calendar.calendar_uiforms.ajax_moveEvent` or `ajax_status` do) updates every element showing that event, through
  the cache.
- **Change only what is shown**: `egw.dataStoreUID("calendar::" + row_id, record)` with a new record object. Nothing
  is saved.

Dispatching an `et2-event-change` event by hand saves nothing: saving is not a listener of that event, it is what
`dispatchEventChange()` does after dispatching it.

```ts
import {dispatchEventChange} from "../interactions/calendarDefaultActions";

// Move the event to 14:00 of the same day, keeping its length
const record = calendarEvent.value;
const start = new Date(record.start);
start.setUTCHours(14, 0, 0, 0);
dispatchEventChange(view, {
	event: calendarEvent,
	action: "move",
	value: {...record},
	start,
	duration: (new Date(record.end).getTime() - new Date(record.start).getTime()) / 1000,
	button: "single"
});
```

### Actions

The view owns the action manager and gives its events an `actionHost`:

```ts
event.actionHost = {
	objectManager: viewObjectManager,  // container object; its widget implements findActionTarget()
	actionLinks: (event) => ["open", "copy", "delete"]
};
```

The event creates its action object `calendar::<row_id>` in `objectManager` only when asked, with
`ensureActionObject()` (typically from the view's `findActionTarget()`), and removes it when it is disconnected or its
record was deleted. The object leaves the DOM events to `objectManager`. Elements showing the same record (an event of
several days in two day columns) share its object: it points at the element asked last, and only that element removes
it. A read-only event, or one without action host, has no action object.

An event with an action host that is not read-only is `draggable`; the view's drag and drop actions move it. With
`resizable` it shows a handle at its bottom edge (in a planner row at its right edge); while the end is dragged the
view sets `--resize-end` (in a planner row `--resize-width`), which the event shows instead of `--end` (`--width`) until
its record changes.

## Tooltip

The tooltip is shown in the document body with the classes `calendar_calEventTooltip`, `calendar_calEventHeaderSmall`
and `calendar_calEventBody`, which the calendar's stylesheet styles. It shows time, title, description, location and
video conference, categories and participants; URLs and mail addresses are links. After a change of the record it is
built again on the next hover. There is no tooltip on a mobile device (`mobile`), nor for an event without application
id (birthdays, holidays).

## Category colours

The event adopts the page's category stylesheet (`api/categories.php`) into its shadow root, so `cat_<id>` on the host
gives it the category's colour. The stylesheet is loaded once for all events, when the first one is connected; to have
it ready before, call `CategoryStylesheetController.load()` when the view loads. When the page's stylesheet URL changes
(the categories changed), events connected afterwards adopt the new sheet in place of the old one.

## Fixture page

`calendar/js/test/CalendarEventFixturePage.test.ts` draws events in a day column, the all-day area, a list and planner
rows, at the default and at a phone's width. Run

```
npx web-test-runner calendar/js/test/CalendarEventFixturePage.test.ts --manual
```

and open the printed URL (http://localhost:8000/), then the test file in the list. The browser caches the modules:
after a change, reload without cache (eg. with the developer tools open and caching disabled).
