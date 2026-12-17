# Calendar views

The day, week, month, multi-week and planner views of the calendar are Lit web components. `app.ts`
(`CalendarApp`) loads the view templates, keeps the calendar state (view, date, owners, filters),
fetches the events and tells the views what to show; the views draw the events and turn what the
user does into events of their own.

## Component tree

```
calendar-stack           CalendarStack/       view.xet: day, week, month, weekN; one row per week or owner
  calendar-timegrid      CalendarTimegrid/    one row: time scale, day titles, day columns
    calendar-daycol      CalendarDayColumn/   one day of one or more owners: all-day area, timed events
      calendar-event     CalendarEvent/       one event

calendar-planner         CalendarPlanner/     planner.xet: header scales, one row per user, month or category
  calendar-planner_row   CalendarPlannerRow/  one row: its events on lanes
    calendar-event       CalendarEvent/
```

Each element creates the next level in its shadow DOM; templates only use `calendar-stack` and
`calendar-planner`. The views (`calendar-stack`, `calendar-timegrid`, `calendar-planner`) share the
base `CalendarView` (`CalendarView/`): range, owners, granularity, weekend, working hours, and the
`onchange` / `oneventChange` handlers. `CalendarView/CalendarWidgetTree.ts` makes the elements inside
a shadow root part of the template's widget tree (`getParent()`, `getInstanceManager()`,
`getWidgetById()`, `iterateOver()`). The properties, events, slots, parts and custom properties of each
element are documented in its source (JSDoc, from which the documentation site lists them); the `.md` beside it says
what the element is for and shows examples. `CalendarView/CalendarView.md` describes the events' details and defaults.

The event records come from the egw data cache: `app.ts` fetches them with
`calendar_uiviews::ajax_get_rows` into one list per day and owner (`daywiseCacheId()`) and one record
per event (`calendar::<row_id>`); day columns and planner rows register for their lists, events for
their records, so a changed record redraws only what shows it.

Outside the views: `View.ts` (what each view shows for a state: range, owners, granularity),
`SidemenuDate.ts` (the date picker of the side menu), `CalendarOwner.ts` (the owner select),
`Et2PortletCalendar.ts` (the home portlet showing a calendar favourite).

## Pure modules

Plain functions over plain data, no DOM and no global `egw`. Functions that translate, look up images
or the link registry take the egw object to use as a parameter (components pass `this.egw()`, which
can be a popup's or the home page's own). Time and date formatting (the date widget's `formatTime()` /
`formatDate()`) and the current user are passed in, so these modules do not load the date widget.

| Module | What |
|---|---|
| `eventInfo.ts` | what an event shows and decides from its record: classes, icons, time span, tooltip content, status, the series questions |
| `eventPrompts.ts` | shows the series questions of `eventInfo.ts` as dialogs and calls the handler |
| `layout/dates.ts` | reading the dates records carry, day helpers |
| `layout/dayLanes.ts` | one day column: all-day area or timed, lanes, start and end minutes |
| `layout/dayLists.ts` | which calendar an event belongs in: owner and status filter checks, the same-day check, the per day and owner lists of event ids, how many owners are shown in one calendar |
| `layout/timeScale.ts` | the vertical day scale and the horizontal planner scale: time to position and back, ranges, week starts |
| `layout/plannerGroups.ts` | the planner's rows (by user, month or category) and which events go into which row |
| `layout/plannerHeaders.ts` | the planner's header scales (months, weeks, days, hours) |
| `layout/plannerLanes.ts` | one planner row: events stacked in as few lanes as their overlaps allow |

## Controllers

Lit `ReactiveController`s, kept by the element they are attached to: one attached to a view (time grid, day column,
planner, stack) is in `controllers/`, also when it acts on the events in that view (as `EventResizeController` does);
one attached to the `calendar-event` element itself is in `CalendarEvent/`.  Code that is no controller is not in
either folder for being used by one: see "Helpers" below.

| Controller | What |
|---|---|
| `CalendarActionController` | the egw action object of a view and of its events, and the context menu (also on empty time) |
| `CalendarDropController` | an event or entries of another app dropped on a day column, all-day area or planner row |
| `DragCreateController` | click or drag over empty time to create an event |
| `EventResizeController` | dragging the end of an event (interact.js) |
| `SortableController` | reordering day columns and week rows (SortableJS) |
| `HiddenEventsController` | which events are out of the visible part of a scroll container, and on which side |
| `VisibleSizeController` | tells the view when it has a real size and when sizes change (no layout work while hidden) |
| `CalendarEvent/EventDataController` | an event's record in the data cache |
| `CalendarEvent/EventTooltipController` | the event's tooltip (content in `eventTooltip.ts`) |
| `CalendarEvent/SmallEventController` | how much of an event fits its box |
| `CalendarEvent/CategoryStylesheetController` | the category colour stylesheets adopted into the shadow root (the app starts it too, so the colours are there before the first event) |

## Helpers

| File | What |
|---|---|
| `interactions/calendarDefaultActions.ts` | dispatches the events below and does their default |
| `interactions/placeTime.ts` | time at a position of a day column or planner row, for the drop, create and resize controllers |
| `groupMembers.ts` | looks up the members of groups taking part in events, for the owner check of `layout/dayLists.ts` |

## Events

All bubble and are composed; `CalendarView/CalendarView.md` has their details.

| Event | When | Default |
|---|---|---|
| `et2-change` | the user asked for another range, view or owner: a week number, day title, owner, planner header cell or planner row title clicked | none; the view's `onchange` handler gets it. The templates set `onchange="app.calendar.view_change"`, which updates the state |
| `et2-event-change` | an event was moved, resized, dropped on other owners (invite, change participant) or had entries of another app dropped on it | cancelable; saves the change, see below. The view's `oneventChange` handler gets it first |
| `et2-event-create` | empty time clicked or dragged over, the all-day area clicked, entries of another app dropped on empty time | cancelable; opens a new event with the time, owners and links (`app.calendar.add()`) |
| `et2-reorder` | the user dragged a day's owner columns or a stack's owner rows into another order | none; `app.ts` takes the order into its state and shows it (`owner_sort()`) |

## Where saving happens

The views save a change of an event themselves: `saveEventChange()` in
`interactions/calendarDefaultActions.ts`, called when no listener cancelled `et2-event-change`.
Whether a recurring event's occurrence or its series changes is asked before the event is
dispatched (its `button`); for a series moved or resized, `saveEventChange()` asks whether to split
it (`eventPrompts.ts`). Then it sends `calendar_uiforms::ajax_moveEvent` (move, resize),
`calendar_uiforms::ajax_invite` (invite, change participant), the link request (dropped entries), or
for InfoLog entries the integration's move request. The event shows it is loading meanwhile; when
nothing was saved (the series question not confirmed, the request failed, or the server sent no new record), a resized
event goes back to its old end. The server answers
with the changed records, which reach the views through the data cache. `app.ts` saves nothing for
the views.

## Tests

Browser tests (web-test-runner, Chromium) are `test/*.test.ts` and `test/layout/*.test.ts`:

```
JSTEST_BROWSERS=chromium npx web-test-runner --group calendar
JSTEST_BROWSERS=chromium npx web-test-runner calendar/js/test/CalendarStack.test.ts
```

`test/fixtures/` holds the event records (`events.ts`) and the planner's ranges, owners, categories
and events (`planner.ts`) that the tests share; the tests write their expected values out beside
the cases (`EventInfo`, `EventPrompts`, `PlannerLayout`, `CalendarEvent`, `CalendarDayColumn`,
`layout/*`).
