One day of a `calendar-timegrid`, for one or more owners: its title, the all-day area and the events placed by time, or
the day's events as a list. The time grid creates one per day (or per owner of a single day), sets its date, owners and
settings, and sizes and scrolls it; each event is a `calendar-event`.

The day does not fetch anything: it shows what the data cache lists for its date and owner, and follows changes of the
list and of the records. Holidays and birthdays mark the title; with the user's preference "birthdays_as_events" (and
on a mobile device) they are shown as read-only events instead.

## Examples

### A day of the data cache

Set `date` and `owner`; while connected the day registers for the cache's list of that day and owner
(`calendar_daywise::<Ymd>[-<owner>]`) and shows the events of that list whose records are cached, belong to the owner
(the checks of `layout/dayLists.ts`) and are on that day.

```html
<div style="height: 40em">
	<calendar-daycol></calendar-daycol>
</div>
<script>
	const day = document.querySelector("calendar-daycol");
	day.date = "20261215";
	day.owner = "5";
</script>
```

### Events set directly

`events` can also be set, eg. for a day that is not registered. The records are never changed.

```ts
day.events = [{id: "100", row_id: "100", app: "calendar", app_id: "100", title: "Meeting",
	start: "2026-12-15T09:00:00Z", end: "2026-12-15T10:00:00Z", owner: 5, participants: {5: "A"}}];
```

### Whole-day events

`whole-day` decides which whole-day events go to the all-day area above the events instead of being placed by time:
only the non-blocking ones (default), all, all except the current user's own, or none (the all-day area stays empty).

```html
<calendar-daycol whole-day="all-but-own"></calendar-daycol>
```

### Part of the day

A time grid cut to the working hours sets `--day-shown-start` and `--day-shown-minutes` (minutes of the day, inherited
by the events): the events part then shows only those minutes, and events before or after are outside it. Events out
of view are shown as a bar at the top or bottom of the day, with the event's title, or "x event(s)", on hover.

```css
calendar-daycol {
	--day-shown-start: 480;
	--day-shown-minutes: 600;
}
```

### Highlighting a time span

The views set `marker` to show the slot under the pointer, a range being dragged for a new event, where a dragged
event would go, or the new end of an event being resized. It is drawn in the all-day area when `wholeDay` is set, else
over the events.

```ts
day.marker = {start: 9 * 60, end: 10 * 60, wholeDay: false, label: "09:00 - 10:00", kind: "create"};
```
