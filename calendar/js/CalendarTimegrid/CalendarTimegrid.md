Days side by side with a time scale on the left: one row of `calendar-stack` (the day and week view, a week of a month
view, an owner of a multi-owner week). It creates a `calendar-daycol` per day, which shows that day's events. Range,
owners, granularity and the handlers come from the base class CalendarView, whose `CalendarView.md` describes the
events' details and what the view does by default.

The time grid fills the height its container gives it. On its own it fits the working hours plus one hour into that
height and scrolls the rest of the day; `calendar-stack` sets `fixed` on all its rows when they do not fit, and then
scrolls them itself.

## Examples

### A week

`set_value()` takes the range and owner, as the template loader gives them. A range alone brings no events: each day
column shows what the egw.data cache holds for its day (the list `calendar_daywise::<Ymd>`, with `-<owner>` appended
when owners are shown separately, and the records `calendar::<row_id>` it names), and shows them as soon as they are
put there. The time grid asks no server. In the calendar application `app.calendar` fetches the events of the shown
range and fills the cache; anything else using a time grid fills it itself, or passes the events with the value as in
the next example.

```html
<div style="display: flex; flex-direction: column; height: 40em">
	<calendar-timegrid></calendar-timegrid>
</div>
<script>
	document.querySelector("calendar-timegrid").set_value({id: "week", start_date: "20261214", end_date: "20261220", owner: "5"});
</script>
```

### Days with their events

Without `start_date` and `end_date` the keys of the value are days (Ymd) holding their events. The range goes from the
first to the last day, and the events are put into the data cache, where the day columns read them:

```ts
timegrid.set_value({
	id: "week",
	owner: "5",
	"20261215": [{id: "100", row_id: "100", app: "calendar", app_id: "100", title: "Meeting",
		start: "2026-12-15T09:00:00Z", end: "2026-12-15T10:00:00Z", owner: 5, participants: {5: "A"}}],
	"20261216": []
});
```

### One day, one column per owner

A single day with several owners shows a column per owner, titled with the owner's name, as long as there are fewer
owners than the user's "day_consolidate" preference. The columns can be dragged by their titles into another order:

```ts
timegrid.startDate = timegrid.endDate = "20261215";
timegrid.owner = ["5", "6", "7"];
timegrid.addEventListener("et2-reorder", (event) => timegrid.owner = event.detail.owner);
```

### A list instead of a time scale

With granularity 0 each day is a list of its events, in the order of their start, with the events that do not fit
counted in a line at the bottom. Which days are shown and where their events come from is the same as with a time
scale: the range and owner of the value, and the egw.data cache, see "A week" above.

```html
<calendar-timegrid granularity="0"></calendar-timegrid>
<script>
	document.querySelector("calendar-timegrid").set_value({id: "week", start_date: "20261214", end_date: "20261220", owner: "5"});
</script>
```

### Clicks on an event

`onclick` is called with the DOM event and the time grid before an event is opened; returning false keeps it closed:

```ts
timegrid.onclick = (event, widget) =>
{
	const calendarEvent = event.composedPath().find(node => node.localName === "calendar-event");
	console.log(calendarEvent?.value?.title);
	return false;
};
```
