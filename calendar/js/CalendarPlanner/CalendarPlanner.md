The planner view of the calendar: one row per user, per category or per month, with the time running from left to
right. The calendar's `planner.xet` template uses it; it creates a `calendar-planner_row` for each row, which shows the
row's events as `calendar-event`s. Range, owners, granularity and the handlers come from the base class CalendarView,
whose `CalendarView.md` describes the events' details and what the view does by default.

## Rows

`group_by` decides what a row is:

- `user`: one row per owner. A group or a resource with members gets one row per member that is not an owner already.
  "0" is the current user. Rows are sorted by their title; the current user's row is tinted. An event is in the row of
  every participant whose status passes the status filter (`filter`). With the filter "owner" an owner's row gets only
  the events the owner takes part in.
- `month`: twelve rows, one per month from the start's month on, each 31 days wide. The days a month does not have are
  shown dashed. An event is in every month it touches. InfoLog entries are left out.
- `category` (or `0`, empty, or a category id): without a category filter (`cat_id`) a row without category ("none")
  and one per top-level category; with the filter one row for each chosen category and each of its direct
  sub-categories. An event is in the row of its category, or of the nearest shown parent category. A category with
  sub-categories is marked with an arrow.

`hide_empty` leaves out the rows without events (not the months of the yearly planner, which are all shown). A row keeps
its element while it stays, also when the planner is given new data.

## Header

The header's scales depend on the length of the range:

| Range | Scales |
| --- | --- |
| `group_by="month"` | the year range ("January 2026 - December 2026"), the days 1 to 31 |
| up to 7 days | month, week, days (with weekday and date), hours |
| up to about 3 months | month(s) with the year when more than 10 days, weeks, days (2 lines: weekday, date) |
| longer | months, weeks |

Today is marked in the header, holidays and weekends in the header and as columns behind the rows; a birthday shows a
cake icon and the names in the cell's tooltip. `show_weekend` false leaves the weekends out (the remaining days share
the width), unless every day of the range is on a weekend. A red line shows the current time while it is in the range.

## Clicks and `et2-change`

Clicking a header cell (not when read-only) asks for another view with `et2-change`:

| Clicked | Detail |
| --- | --- |
| a month | `{plannerView: "month", date}` |
| the year of a month | `{sortby: "month", date}` (the planner by month for that year) |
| a week | `{plannerView: "week", date}` |
| a day or an hour | `{plannerView: "day", date}` |

Clicking a row's title asks for `{owner: [id]}` (user rows), `{category: [id]}` (category rows) or
`{date, sortby: "user"}` (month rows: the planner by user for that month). The row without category asks for nothing.

## Pointer

Events are placed by their time; overlapping events go below each other, and a row is as high as its events need.

- Click or drag on empty space in a row: `et2-event-create` with the slot's start, end, owner and, in a category row,
  `category`. While dragging, a marker shows the range with its times.
- Drag an event's right edge: changes its end, `et2-event-change` with action `resize`. Only for events with a time
  that end within the row.
- Drag an event to another place: `et2-event-change` with action `move`. The event starts where the pointer is, not
  where the event's start was. Dropped on another user's row, the menu offers to move it there or to invite that user.
- Hover over empty space: a marker with the time under the pointer; for ranges longer than a day it also shows the
  day.

Read-only planners do none of these, but still open events.

## Examples

### A week of three users

In a template the planner only needs its id and handlers, as in the calendar's `planner.xet`; the application sets
range, owners and grouping. The planner fills the height it is given.

```xml
<calendar-planner id="planner" onchange="app.calendar.view_change"/>
```

```ts
planner.startDate = "20261214";
planner.endDate = "20261220";
planner.owner = "5,6,7";
planner.groupBy = "user";
```

### The yearly planner

```ts
planner.startDate = "20260101";
planner.endDate = "20261231";
planner.groupBy = "month";
```

### Events given with the value

The planner reads its events from the egw data cache, one list per day for all its owners together (as the time grid
does), and updates when the cache does. `set_value()` with a list of events, or an object with `id`, `start_date`,
`end_date` and `owner`, puts the given events into the cache first; a day list the cache has already is kept. Members
of groups are looked up once, the categories when grouping by category without `categories` given, the holidays once
per year.

```ts
planner.set_value({
	id: "planner", start_date: "20261214", end_date: "20261220", owner: "5",
	0: {id: "100", row_id: "100", app: "calendar", app_id: "100", title: "Meeting",
		start: "2026-12-15T09:00:00Z", end: "2026-12-15T10:00:00Z", owner: 5, participants: {5: "A"}}
});
```

### Styling the rows

The custom properties of `calendar-planner_row` can be set on the planner; they reach its rows:

```css
calendar-planner {
	--planner-label-width: 15em;
	--planner-line-height: 2em;
	--planner-current-background: var(--sl-color-primary-50);
}
```
