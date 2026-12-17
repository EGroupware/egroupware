The day, week, month and multi-week views of the calendar: rows of `calendar-timegrid`, one per week of a month or
multi-week view, or one per owner of a week view. The calendar's `view.xet` template uses it; the time grids, day
columns and events are created inside it. Range, owners, granularity and the handlers come from the base class
CalendarView, whose `CalendarView.md` describes the events' details and what the view does by default.

## Examples

### Rows of weeks

`value` is the list of rows, each with the id, range and owner of one time grid. The stack fills the height it is
given, so give its container one.

```html
<div style="display: flex; flex-direction: column; height: 40em">
	<calendar-stack></calendar-stack>
</div>
<script>
	document.querySelector("calendar-stack").value = [
		{id: "week1", start_date: "20261214", end_date: "20261220", owner: "5"},
		{id: "week2", start_date: "20261221", end_date: "20261227", owner: "5"}
	];
</script>
```

A row given again with the same id keeps its time grid, so the next `value` can share rows with the last one:

```ts
stack.value = [
	{id: "week2", start_date: "20261221", end_date: "20261227", owner: "5"},
	{id: "week3", start_date: "20261228", end_date: "20270103", owner: "5"}
];
```

### Rows of owners

A week with one row per owner shows the same days in every row: `hide-day-titles` leaves the day titles to the first
row. With every row a single, different owner the rows can be dragged into another order, which the stack only asks
for:

```html
<calendar-stack hide-day-titles></calendar-stack>
<script>
	const stack = document.querySelector("calendar-stack");
	const rows = (owners) => owners.map(owner => ({id: "owner" + owner, start_date: "20261214", end_date: "20261220", owner}));
	stack.value = rows(["5", "6", "7"]);
	stack.addEventListener("et2-reorder", (event) => stack.value = rows(event.detail.owner));
</script>
```

### Styling a row

The rows' parts are forwarded with the prefix `row-`:

```css
calendar-stack::part(row-corner) {
	font-weight: bold;
}
```
