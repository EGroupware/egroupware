# Browser leak and error scan: harness

Measures whether a scenario - something a user does over and over, like refreshing a list or
opening and closing a popup - makes the browser's memory keep growing, and collects the errors the
browser reports meanwhile. It runs the same scenario in stock Firefox and in Playwright's Chromium,
each measured with the browser's own accounting after forced garbage collection.

The harness is generic; on top of it the scan runs EGroupware's generic scenarios against every
app of a freshly installed instance, once a week in CI (`.github/workflows/weekly-scan.yml`) and
the same way locally (`ci.sh`). See "Run the scan" below.

## Why it exists, and why it is built this way

Users who keep EGroupware open for days, mostly in Firefox, report memory growing until the tab is
unusable. Such a leak is invisible to unit and component tests and was only ever diagnosed by hand,
after the report. The scan is the automated "everything is still good" check above those tests: only
a new leak or a new error turns it red.

- **Both browsers, every run.** Each finds leaks the other does not have or cannot see. Rows kept
  alive by a `ResizeObserver` leak in Firefox only (about 6 MB of orphan nodes per addressbook list
  refresh with the fix for it reverted, while Chromium stayed flat). Comment nodes piling up inside
  a list were first found by Chromium's node count.
- **Stock Firefox, not Playwright's.** Playwright's patched Firefox opens no Marionette port, and the
  privileged memory reporter is only reachable through Marionette. Stock Firefox is also what users
  run. The browser image (`doc/docker/ci/browser/Dockerfile`) installs Mozilla's current release, so
  the version changes under the scan; every result records it.
- **The browser's own accounting after forced garbage collection**, not `WeakRef` probes or heap
  snapshots: both gave false positives and false negatives in the manual investigations.
- **Headless, in a container**, so a local run and CI are the same. Headless pages are visible and
  focused and run `requestAnimationFrame` in both browsers; no X server is needed.
- **One job and one instance per browser in CI**: they must not share CPU while measuring, or a user.
- **Generic scenarios from the running instance**, so a new app with a list or a popup is covered
  without writing anything.
- **Errors ride on the same visits.** The leak scenarios already open every app, list and popup, so
  there is no separate crawl.

## Files

| File | What it does |
|---|---|
| `driver.mts` | The `Driver` interface scenarios are written against (goto, evaluate, click, waitFor, popups, measure, takeErrors), `launch(browser, options)`, and the shared types. |
| `chromium.mts` | Chromium through Playwright; measures documents, DOM nodes, event listeners and JS heap over a DevTools protocol session; collects errors from Playwright's events. |
| `firefox.mts` | Stock Firefox through Marionette; measures orphan nodes, the attached DOM, detached (closed but alive) windows and window sizes with Firefox's memory reporter; collects errors in the privileged context. |
| `marionette.mts` | Minimal Marionette client (Firefox's remote protocol), no dependency. |
| `loop.mts` | `runScenario()`: warm-up, iterations, a measurement every few; `checkScenario()`: plus the pass rule and the confirmation rerun. |
| `pass-rule.mts` | The pass rule as pure functions (`judge()`, `confirm()`), metric kinds, the thresholds file format. |
| `selftest/selftest.mts` | Proves the above find known leaks and only those, in both browsers. |
| `selftest/pass-rule-check.mts` | Checks the pass rule on hand-written series. |
| `selftest/server.mts` | Static server for the fixture pages. |
| `selftest/www/` | The fixture pages: one function per kind of iteration, clean or leaking. |
| `selftest/thresholds.json` | Thresholds of the self-test's scenarios. |
| `egw.mts` | EGroupware helpers: log in, wait for the framework, find the apps (from the framework), an app's list (its visible `Et2Nextmatch`) and its add and edit popups (from the link registry); page code helpers (`inPage()`). |
| `scenarios.mts` | The five generic scenarios per app (list refresh, filter toggle, scroll, app switch, popups); loads the scenarios apps bring themselves, `<app>/tests/scan/scenarios.mts`. |
| `run.mts` | Runner: all apps x scenarios in one browser, writes `<browser>.raw.json`. |
| `report.mts` | Adds the PHP errors of the run, applies the allowlist and expected failures, writes `<browser>.json` and the Markdown summary `<browser>.md`, exits 1 on anything new. |
| `seed.php` | Runs every installed app's own `<app>/tests/scan/seed.php` as the test user: rows for the app's list, what its own scenarios open, its preferences for the scan; idempotent. |
| `ci.sh` | Test instance (`doc/docker/ci/instance.sh`) plus the steps `users`, `seed`, `scan <browser>`, `all`. |
| `thresholds.json` | Per-iteration thresholds of the size metrics, per scenario and browser. |
| `allowlist.json` | Known errors: pattern, reason, `reviewed`, `temporary`. |
| `expected-failures.json` | Known leaks or broken scenarios: scenario, browser, reason, `reviewed`. |

## Run the self-test

Needs Node 22.18 or later, `npm ci` (Playwright and its Chromium) and a stock Firefox from Mozilla
(a snap works).

```bash
api/tests/scan/selftest/selftest.mts                 # pass rule, then Firefox and Chromium
api/tests/scan/selftest/selftest.mts chromium        # one browser
SCAN_SELFTEST_ONLY=popup api/tests/scan/selftest/selftest.mts firefox   # scenarios whose name contains "popup"
api/tests/scan/selftest/pass-rule-check.mts          # only the pass rule, a second
```

It prints every scenario's verdict, the reason per metric and all measurements, and exits with 1
if any verdict differs from the expected one. Chromium takes about a minute, Firefox about twelve:
each Firefox measurement takes 3.5 to 13 seconds.

Firefox settings, by environment variable (or option of `launch()`):

| Variable | Default |
|---|---|
| `SCAN_FIREFOX_BIN` | `firefox` |
| `SCAN_FIREFOX_PROFILE` | a new directory under `~/snap/firefox/common/` if that exists (a snap Firefox can read nothing else), else under the temp directory. Must not exist: the driver creates it and removes it on close. |
| `SCAN_MARIONETTE_PORT` | `2840`. Must be free: the driver refuses a port in use, so it never drives another Firefox. |
| `SCAN_HEADED=1` | shows the browsers instead of running headless |

The driver kills the browser it started (its whole process group) and removes the profile when it
is closed, when Node exits, and on Ctrl+C.

## Run the scan

Needs Docker; everything else runs in containers. From a git worktree or a second checkout, never
from the checkout a development install runs from (`instance.sh` refuses: it would replace that
install's `header.inc.php`), with JS and CSS built (`npm run build`, `npm run css`):

```bash
api/tests/scan/ci.sh all                       # instance up, install, user, seed, scan Firefox and Chromium
api/tests/scan/ci.sh up install users seed     # or step by step
api/tests/scan/ci.sh scan firefox              # one browser, all apps and scenarios
api/tests/scan/ci.sh scan chromium --apps addressbook,infolog --scenarios "list refresh,popups"
api/tests/scan/ci.sh scan chromium --iterations 4 --measure-every 2 --warmup 1 --no-confirm   # quick try-out
api/tests/scan/ci.sh down
```

The compose project is `egwscan` (`COMPOSE_PROJECT_NAME`), the test user `scan`. Results are in
`test-results/scan/`: `<browser>.json` (per scenario: verdict, measurement series, errors, time
window; browser version, commit), `<browser>.md` (the summary, also appended to
`$GITHUB_STEP_SUMMARY`), `<browser>-php.log` (the egroupware container's log of the run),
`<browser>-shutdown.log` (what the run added to the instance's `on-shutdown.log`).

What a run does:

- **Apps** come from the running instance: the framework's application list (every app with a
  tab), minus `mail`, which this version does not cover (no mail server in the stack), and the apps
  left out on purpose (`NOT_COVERED` in `run.mts`: aitools has no page of its own, rag's list is not
  seeded, rocketchat only shows a server the instance does not run). They and the user's apps without a tab (eg. groupdav, importexport) are listed as "not
  covered" in the summary, with the reason. `--apps` / `SCAN_APPS` and `--scenarios` / `SCAN_SCENARIOS` filter.
- **Scenarios** (`scenarios.mts`), 3 warm-up and 20 measured iterations each, a measurement every 5:
  - *list refresh*: `refresh()` of the app's list, wait until its rows are back
  - *filter toggle*: search the list for `001` (some seeded rows), then restore its search
  - *scroll*: scroll the list to its end in 5 steps, each waiting for the rows, and back to the top
  - *app switch*: to preferences (from preferences: home) and back
  - *popups*: open the add popup and the edit popup of the list's first entry with `egw.open()`,
    as the app's own links do, wait until rendered, close each from inside without touching
    anything. Measured 30 s after closing (see the rules below), only before a measurement.
  
  Each scenario starts from a freshly loaded framework (`index.php`, the app opened), so what one
  scenario left behind does not count against the next. An iteration taking more than 3 minutes
  makes the scenario an error.

  **Apps bring their own part**, in `<app>/tests/scan/`, in whichever repository the app lives:
  - `seed.php` creates the rows of the app's list and what its own scenarios open, and sets the
    preferences they rely on. The seed step runs it with `$scan` (the test user's `account_id`, the
    number of `rows`, and the helpers `title()`, `seeded()`, `seed()`, `preferences()`), see the
    docblock in `api/tests/scan/seed.php`.
  - `scenarios.mts` exports the app's own scenarios by kind (`export const scenarios : AppScenarios`,
    see the docblock in `api/tests/scan/scenarios.mts`). They run for that app after the generic
    ones:
    - *calendar*: day view, week view, month view, planner by user, by category and by month: show
      the view, move one step forward and back, return to the list (its seed makes the list
      calendar's start view, so the list scenarios run too)
    - *projectmanager*: elements list, price list and gantt chart of the first seeded project: show
      it, refresh it, return to the project list
    - *home*: portlet reload, every portlet reloads its content
    - *preferences*: tab switch, through all tabs of the settings and back to the first
    - *status*: user list refresh, fetch the lists again and redraw them

  Seed and scenarios of an app belong together: a scenario that does not find what the seed creates
  is an error, and so are the list scenarios of an app with a `seed.php` whose list is empty.

  An app without a visible list skips the list scenarios (home, preferences, status); one without a
  popup in its link registry skips the popup (calendar's add opens a dialog in the main window,
  filemanager has no add). An app without a `seed.php` and without rows in its list skips the list
  scenarios too. The summary says which scenarios were skipped and why. No scenario changes data; the summary lists any whose list changed its row count.
- **Errors**: everything `takeErrors()` reports during a scenario, plus every PHP error the
  egroupware container logged in its time window (php-fpm's `PHP message:` lines), plus every
  PHP error logged after a response was sent, which only reaches the instance's `on-shutdown.log`
  (reported without a scenario, as "after a response"). Errors before
  the first scenario (login, probing the apps) count as "startup".
- **Verdict**: the run fails on a confirmed leak, a scenario that broke (threw), or an error,
  unless `expected-failures.json` or `allowlist.json` lists it. Entries with `"reviewed": false`
  were added without a developer's review; the summary lists them first, with their hits. An
  allowlist entry with `"temporary": true` is for an error that is going to go away (eg. diagnostic
  logging): a complete run without a hit for it fails, until the entry is removed. A
  scenario `expected-failures.json` lists as failing in this browser runs without the confirmation
  rerun (it would only double its time); the summary lists it if it passed.

Run time on a developer machine (9 apps, 30 scenarios, both browsers at once): Chromium about
55 min, Firefox about 70 min. Most of it is the popups scenario (30 s wait before each measurement).

## Write a scenario

```ts
import {launch} from './driver.mts';
import {checkScenario, Scenario} from './loop.mts';
import {loadThresholds, thresholdsFor} from './pass-rule.mts';

const scenario : Scenario = {
	name: 'addressbook list refresh',
	setup: d => d.goto('http://nginx/egroupware/index.php?menuaction=addressbook.addressbook_ui.index'),
	iterate: d => d.evaluate(() => { /* refresh, resolve once rendered */ }),
	warmup: 3, iterations: 20, measureEvery: 5,
};
const d = await launch('firefox');
try
{
	const result = await checkScenario(d, scenario, thresholdsFor(loadThresholds('thresholds.json'), scenario.name, d.browser));
	console.log(result.verdict, result.first.errors);
}
finally
{
	await d.close();
}
```

Rules, each learned from a false result:

- Never keep a window or element reference, in the page or in the harness: an array of opened
  popups looks exactly like a leak. `evaluate()` passes JSON only; windows are string handles.
- An iteration must leave the data as it found it, or growth comes from a longer list.
- Set `warmup` above the size of any capped cache the scenario fills.
- Scenarios closing EGroupware popups need `settleMs: 30000`: the framework drops closed popups
  from its list only every 10 seconds.
- `click()` takes plain CSS in the light DOM (Firefox does not look into shadow roots); use
  `evaluate()` for anything else.
- In Chromium every console method of the page is wrapped to log strings only, as the DevTools
  protocol otherwise keeps every logged object alive (`stringifyConsole: false` turns it off).

## Pass rule

See the top of `pass-rule.mts`. In short: count metrics (`detachedWindows` in Firefox,
`documents` in Chromium) fail on any increase; size metrics (`orphanKB` and `domKB` in Firefox,
`nodes` and `listeners` in Chromium) fail when the second half of the run grows at least half as
fast as the first half and faster than the threshold per iteration; JS heap and window sizes are
recorded only.

Firefox has no DOM node count, so its nodes are judged in bytes, by the memory reporter:
`orphanKB` are nodes out of the document but still referenced, `domKB` the nodes in the documents of
the open windows (elements, text, comments; shadow trees, closed ones too, and iframes included).
One node is 128 to 144 bytes (an empty comment 128, an element without attributes 144, a text node
from 128 up with its text), so the `domKB` floor of 1.25 per iteration is about 10 nodes, as is
Chromium's `nodes` floor of 10. Chromium's `nodes` counts attached and detached nodes together.
`domKB` comes from the same memory report as the other Firefox metrics and adds no time.
A failing scenario runs again with twice the iterations. A count metric is confirmed whenever it
fails again at all (zero tolerance for leaked windows: one window kept in both runs fails); a size
metric is confirmed only if it fails again and its second half grows at least 1.5 times as much as
in the first run.

## Errors

`takeErrors()` returns what the browser reported since the last call: `console` (console.error,
failed console.assert), `pageerror` (uncaught exceptions, unhandled rejections), `http` (status 400
or above) and `requestfailed` (no response). Both browsers collect all four; `errorSupport` says so
per driver. Chromium's own "Failed to load resource" console messages are dropped, the request is
reported instead. In Firefox, console arguments arrive as strings and failed requests carry
Firefox's error name (`NS_ERROR_CONNECTION_REFUSED`) instead of Chromium's
(`net::ERR_CONNECTION_REFUSED`).

## What the scan can miss

- **A leak that grows in steps.** A size metric fails only when the second half of the run grows at
  least half as fast as the first. Growth that comes in a few jumps (eg. 26203, 26860, 28059, 28174,
  28830 nodes) can pass as a cache that filled, and so can a single step in 20 iterations, in the
  first run or in the confirmation rerun.
- **Growth exactly at the threshold.** A scenario leaking as many nodes per iteration as its
  threshold passes: this is why the floors in `thresholds.json` are low, a good build grows by 0.
- **Leaks that need a slower or a faster user.** The scan repeats an iteration about once a second.
  Listeners that were only kept when a list reloaded again within 1.5 s leaked on every iteration
  here and never in a slower probe; the opposite case would not show.
- **Firefox growth can be intermittent.** An element removed while it animates (a tooltip, popup or
  dropdown torn down mid-transition) can stay referenced by Firefox's animation bookkeeping and keep
  its subtree as orphan nodes in one run and not in the next.
- **What no scenario does.** Changing and saving an entry, dialogs in the main window, reloading the
  main window with a popup open, push and autorefresh over hours: see "Not built yet".

## When a scenario fails

1. **Run it alone**, with the stack of the failing run or a local one:
   `api/tests/scan/ci.sh scan firefox --apps addressbook --scenarios "list refresh"`. The summary
   gives the measurement series per metric; a real leak grows about linearly and doubles in the
   confirmation rerun.
2. **Use one browser at a time against one local stack.** Both logged in as the same user can
   collide on the user's preferences at startup (MariaDB error 1020 from `egw_preferences`), and the
   PHP errors of a time window may then belong to the other browser.
3. **Find what grows.**
   - Chromium `nodes`: count node types in the page with `evaluate()` before and after some
     iterations (eg. `#comment` children of a list's `tbody`). `nodes` counts attached and detached
     nodes together.
   - Chromium `listeners`: look for listeners added per action on long-living targets (`window`,
     `document`, the list widget) and removed by a timer or not at all.
   - Firefox `orphanKB`: set `MOZ_CC_LOG_DIRECTORY` in the environment Firefox starts in, and in the
     privileged context call `nsIMemoryInfoDumper.dumpGCAndCCLogsToFile(id, true, true)` once before
     and once after the growth. Compare the node descriptions tagged `(orphan)` in the two logs,
     then follow the edges backwards from a new orphan to what holds it, skipping
     `WeakRefObject::target` edges.
   - Firefox `detachedWindows` / Chromium `documents`: a closed popup something in the opener still
     references, eg. a toast message, a listener on the popup's document or an entry in a list of
     windows.
4. **Prove the cause** by reverting the suspected change, building, and running the scenario again:
   it has to fail without the fix and pass with it. After a build with a reverted file the `chunks/`
   directories keep that build's chunks next to the new ones; delete them before measuring the
   restored state.
5. **If it is not going to be fixed now**, list it in `expected-failures.json` (a leak or a broken
   scenario) or `allowlist.json` (an error), with the reason and `"reviewed": false` until a
   developer has checked the entry.

The scan's own check is the self-test (above): pages that leak in a known way have to fail, clean
ones have to pass. Run it after any change to the drivers, the loop or the pass rule.

## Dependencies the scan pinned

`package.json` overrides the lit-html nested under `@lit-labs/virtualizer` to 3.3.0. From 3.3.1 on
lit-html's keyed `repeat()` leaves one empty comment node behind for every item it replaces, which
grew every list by 50 to 480 nodes per refresh, filter change or scroll, and slowed scrolling until
the tab was unusable. A plain `repeat()` of 10 items with all keys replaced each round shows it
without EGroupware: 23, 33, 43, 53 comment nodes with 3.3.1, a constant 23 with 3.3.0. Before
removing the override, run the list scenarios in Chromium against the newer version.

## Not built yet

- **Mail**: the scan's stack has no mail server. The mail end-to-end tests' Stalwart overlay
  (`doc/docker/ci/docker-compose.mail-e2e.yml`) could provide one. Wanted scenarios: preview a run
  of messages (blob URLs, attachments; the preview keeps the blob URLs of the 10 most recent
  messages, so the warm-up has to be above 10), and compose, type, save a draft, close (messages
  pinning the popup).
- **Further scenarios from past incidents**: change a field in an edit popup, apply, close and
  revert the change (the save path and the push refresh back to the list); open and close a dialog
  in the main window; reload the main window with a popup open (old main windows kept alive by the
  popup's listeners).
- **A soak run**: a random walk over all scenarios for one or two hours with push and autorefresh
  running, a compressed week, reporting a trend before it fails anything. It needs a push server
  overlay for the instance (`EGW_CI_PUSH=1`), which no test stack has yet.
- **Telling whoever broke it.** A red weekly run names nobody. The idea: keep the last green commit
  per scenario (main repository and each app repository) as a run artifact; rerun a newly failing
  scenario at the current and at its last green commit (failing or passing at both means flaky or
  environmental, eg. a Firefox update, and blames nobody); bisect only that scenario over the range;
  then send one email per breakage to a tracker mail-import queue, which creates the ticket. What
  the tracker's mail import imposes: the sender has to match an account or the queue needs a default
  user; it never sets an assignee, so the author goes into the summary and body; a subject
  containing `#` and digits is taken as a comment on that ticket, so commit hashes and pull request
  numbers belong in the body; mail is one-way, the run never learns the ticket's number. GitHub
  issues are disabled on the main repository, and a failure status on the breaking commit would
  notify nobody.
- **A component test for the cheap half**: connect and disconnect every registered custom element
  repeatedly and assert that no listener or observer is left on `window` or `document`. It would
  catch one class of leak long before the weekly run.
