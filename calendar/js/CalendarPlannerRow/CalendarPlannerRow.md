One row of a `calendar-planner`: its title at the left and its events along the time of the row, stacked in as many
lanes as they need. The planner makes its rows and gives each its range, events and settings; a row is not used on its
own, and handles no pointer input itself but the click on its title. The planner does the rest with the row's help.

## Examples

### A row and its events

Range, owner and events are properties only; `label` and the settings are attributes as well. `events` is the list of
records to show; when it changes, events that stay keep their element. Events with a time that end within the row get
a handle on their right edge (with `resizable-events`, and unless `readonly`) for changing the end.

```html
<calendar-planner_row label="Demo User" resizable-events></calendar-planner_row>
```

```ts
const row = document.querySelector("calendar-planner_row");
row.startDate = "20261214";
row.endDate = "20261220";
row.owner = "5";
row.events = [{id: "100", row_id: "100", app: "calendar", app_id: "100", title: "Meeting",
	start: "2026-12-15T09:00:00Z", end: "2026-12-15T10:00:00Z", owner: 5, participants: {5: "A"}}];
```

### A row of the yearly planner

With `group-by="month"` the row is 31 days long whatever its month: the days the month does not have are greyed and
dashed, and weekends, `holidays`, birthdays and `today` are marked on the row itself.

```html
<calendar-planner_row group-by="month" label="February 2026"></calendar-planner_row>
<script>
	const row = document.querySelector("calendar-planner_row");
	row.startDate = "20260201";
	row.endDate = "20260228";
	row.holidays = {"20260214": [{name: "Valentine's Day"}]};
</script>
```

### A clickable title

With `titleChange` set (and not read-only) a click on the title sends `et2-planner-row-title` with `titleChange` as
detail, which the planner turns into its `et2-change`:

```ts
row.titleChange = {owner: ["5"]};
row.addEventListener("et2-planner-row-title", (event) => console.log("show", event.detail));
```

### Time and position

The planner's controllers work out times from the pointer with the row: `minuteAt(clientY, clientX)` gives the time at
a point in minutes from the row's start, `snapMinute()` rounds it down to `granularity`, and `positionOf(time)`
(percent of the row) and `pointAt(time)` (a client point) go the other way. `date`, `owner` and `category` say what a
new event asked for in the row, or an event dropped on it, gets.

```ts
const minute = row.snapMinute(row.minuteAt(event.clientY, event.clientX) ?? 0);
row.marker = {start: minute, end: minute + row.granularity, wholeDay: false, kind: "hover"};
```
