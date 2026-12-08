# Testing Guidelines

## General expectations

* Run the most relevant tests for the files you changed.
* Prefer targeted tests first, then broader suites when practical.
* Do not claim tests passed unless they were actually run.
* If tests cannot be run, explain why and identify the risk area.
* Avoid unrelated formatting or snapshot churn.
* Treat test execution as a completion gate: after code edits, run tests first, then report results.
* Do not infer test status from other commands (lint, setup checks, or unrelated failures). Determine status from the
  actual test command(s).
* When adding or modifying tests, document what the test is proving and how pass/fail is determined.

## Required post-change workflow

After editing code, follow this order:

1. Identify the smallest relevant automated test(s) for the changed behavior.
2. Run those test command(s).
3. If blocked (environment, missing service, permissions, etc.), record the exact blocker and command.
4. If there is no direct automated coverage for the changed area, state that explicitly and run the closest relevant
   tests available.
5. For user-facing changes (UI, templates, CSS, client-side behaviour), verify the change in a browser too - see
   "Verify user-facing changes in the browser" below.
6. Report results in the final response using the format below (`Tests run` / `Verified in browser` / `Not run`).

When no direct tests exist, avoid claiming full verification; call out residual risk and suggest the most relevant
manual check or follow-up test.

## Test documentation expectations

When writing or changing tests, include concise documentation (usually in test docblocks/comments) covering:

1. The behaviour/contract under test.
2. The setup strategy (how the scenario is constructed).
3. The pass criteria (exactly what must be true for success).
4. Any environment-sensitive constraints (for example, recurrence horizon or timezone assumptions) that could affect
   reliability.

This should be specific enough that a reviewer can tell whether a failure indicates a product bug, a test bug, or an
environment issue.

For sync-focused tests (for example CalDAV/iCal), document state transitions explicitly (`new`, `update`, `removal`)
and define pass criteria for each state.

## PHP tests

PHPUnit configuration lives at: `doc/phpunit.xml`
Run PHPUnit with that config:

`vendor/bin/phpunit -c doc/phpunit.xml`

For targeted tests, prefer running the smallest relevant test file or suite when possible:

`vendor/bin/phpunit -c doc/phpunit.xml path/to/TestFile.php`

For many tests we contact the server. Override the base EGroupware URL per environment instead of editing committed
config:

`EGW_URL="http://your-host/egroupware" vendor/bin/phpunit -c doc/phpunit.xml calendar/tests/CalDAV/YourTest.php`

To run the suite the way CI does, on a freshly installed test instance in Docker with its own database, from a
checkout no other EGroupware runs from (a git worktree):

`doc/docker/ci/phpunit.sh all` (whole suite), `doc/docker/ci/phpunit.sh phpunit --filter YourTest` (again, on the
instance that is up), `doc/docker/ci/phpunit.sh down` (remove it). The script's header lists its steps and settings.

* Tests that extend EGroupware\Api\LoggedInTest will run tests as the logged-in 'demo' user configured in `phpunit.xml`.
* Ask if you don't know the proper host.
* Make sure tests clean up after themselves, even if they fail.

### Developer installs: run PHPUnit inside the Docker container, not on the host

All developer installations are Docker-based. The host machine normally has PHP installed too, but it can NOT be
used to run these tests directly: `header.inc.php`'s db_host (eg. `db`) is a Docker-internal hostname the host
cannot resolve, and the host's copy of the source tree is not guaranteed to be the exact same paths the container
uses. Running `vendor/bin/phpunit` natively on the host hangs instead of failing cleanly - always run it inside the
already-installed, already-running app container instead:

`docker exec -u www-data egroupware bash -c "cd /var/www/egroupware && vendor/bin/phpunit -c doc/phpunit.xml path/to/YourTest.php"`

**Do not drop the `-u www-data`.** `docker exec` defaults to uid 0, and anything the suite then writes to the
VFS lands in the shared `files_dir` owned by root instead of by the webserver - including the
`sqlfs/<nn>/<nn>/` hash directories, which are created once and then reused by every later file whose `fs_id`
falls in that range. One root-owned hash-dir the webserver cannot write to breaks every subsequent upload on
the whole instance, surfacing only as "Error copying uploaded file to VFS!" with nothing in the logs. The
tests pass either way, so this stays invisible until someone tries to upload a file.

(container name may differ per install - check `docker ps`). This works because that container already has a fully
configured, installed EGroupware instance with a working DB connection; `doc/phpunit_bootstrap.php` just connects
into it rather than provisioning a new one.

**Run one PHPUnit invocation at a time.** `doc/phpunit_bootstrap.php` unconditionally shells out to
`doc/rpm-build/post_install.php --install-update-app <app>` for every fixture app under
`api/tests/fixtures/apps/`, on every single run. That script's `--setup-cmd-database sub_command=create_db` step is
not safe for concurrent execution - running several `phpunit` invocations in parallel against the same container
races multiple installs against each other and can hang for an extremely long time (looks identical to `create_db`
processes accumulating in `ps aux` inside the container, each with a different randomly-generated `db_pass`). If
that happens, kill the stray `setup-cli.php`/`post_install.php` processes inside the container and retry
sequentially.

**If that same fixture-app install step is slow or fails even run alone**, it is very likely because
`post_install.php` defaults to checking domain `'default'` in the real `header.inc.php`'s `$GLOBALS['egw_domain']`
array - and that literal key usually does not exist (domains are keyed by their real name). Discover the real
default domain by reading `header.inc.php` directly (`grep "\$GLOBALS\['egw_domain'\]\[" header.inc.php` - the first
entry is conventionally the default one), then pass it via the `EGW_POST_INSTALL` environment variable, which
`post_install.php` parses as extra CLI args:

`docker exec -u www-data -e EGW_POST_INSTALL="--domain your.real.domain" egroupware bash -c "cd /var/www/egroupware && vendor/bin/phpunit -c doc/phpunit.xml path/to/YourTest.php"`

This is a per-dev-box environment detail (not committed anywhere), so it is worth asking the developer once and
remembering it for the rest of the session rather than rediscovering it every time.

**CI is different and does not need any of the above.** `.github/workflows/testing.yml` spins up a brand-new
container/DB and runs the full installer from scratch on every run, since nothing persists between CI runs - there
is no pre-existing install to connect into, no stray domain-mismatch to work around, and no risk of colliding with
another concurrent test run.

### Admin-only functionality: dedicated admin test account

`demo` (the suite-wide default session, `$GLOBALS['EGW_USER']`/`['EGW_PASSWORD']`, normalized by
`doc/phpunit_bootstrap.php` from `EGW_NONADMIN_USER`/`EGW_NONADMIN_PASSWORD` in `phpunit.xml`,
default `demo`/`guest`) is intentionally a **non-admin** account. Do not grant it admin rights to
make an admin-only test pass - many other tests rely on `demo` genuinely lacking admin rights
(broken-ACL-check regression tests, permission-boundary tests, etc.), and would silently stop
testing anything if `demo` became an admin.

On an install where `demo` has a real, working mailbox (eg. a shared/"Everyone" mail account like
`acc_id=1`, which has no separate mail-password and forwards the current session password straight
through as the IMAP/SMTP/JMAP credential - see `doc/ai/projects/mail-wizard-jmap-oauth.md`), its
login password doubles as its live mail password. Override both via environment on such installs:
`EGW_NONADMIN_USER="..." EGW_NONADMIN_PASSWORD="..." vendor/bin/phpunit -c doc/phpunit.xml`.

Instead, `phpunit.xml` points admin-only tests at `sysop` - the real admin account every EGroupware
install already creates during setup, not a separate test-only account:

```xml
<var name="EGW_ADMIN_USER" value="sysop" />
<env name="EGW_ADMIN_PASSWORD" value=""/>
```

`sysop`'s password is generated fresh per install (in Docker installs, written to
`/var/lib/egroupware/egroupware-docker-install.log`), so it can't be committed to `phpunit.xml`.
It must be supplied via environment instead: `EGW_ADMIN_PASSWORD="..." vendor/bin/phpunit -c
doc/phpunit.xml`. `doc/phpunit_bootstrap.php` normalizes `getenv('EGW_ADMIN_PASSWORD')`/`$_ENV` into
`$GLOBALS['EGW_ADMIN_PASSWORD']`, so test code keeps reading it like any other `phpunit.xml` `<var>`.
CI extracts `sysop`'s password from the install log (as `SYSOP_PASS`, already used elsewhere in the
workflow to provision `EGW_TEST_USER`) and passes it straight through as `EGW_ADMIN_PASSWORD`.

Locally, prefer a git-ignored `doc/phpunit.local.php` over an environment variable - an IDE
regenerates a temporary run configuration on every run, so per-configuration environment variables
do not survive:

```php
<?php
return ['EGW_ADMIN_PASSWORD' => '...'];  // add any other per-install setting the same way
```

`doc/phpunit_bootstrap.php` reads it early, and only for names the real environment does not already
provide - so it applies however the suite is started (IDE, CLI, `docker exec`), while CI's explicit
environment still wins. Write it without the password passing through your shell history with:

```bash
printf "<?php\nreturn ['EGW_ADMIN_PASSWORD' => '%s'];\n" "$(docker exec egroupware awk \
  '/EGroupware username: sysop/{f=1;next} f&&/password:/{sub(/^[^:]*:[[:space:]]*/,"");print;exit}' \
  /var/lib/egroupware/egroupware-docker-install.log)" > doc/phpunit.local.php
```

Leaving it unset is not harmless: every admin test then logs in as `sysop` with an empty password,
and once `num_unsuccessful_id` failures land inside `block_time` minutes the account blocks itself.
Later tests fail with "blocked, too many attempts", and a blocked `setUpBeforeClass()` aborts its
whole class, so tests silently stop running rather than failing individually.

**A previous version of this used a dedicated `demoadmin` test account instead of `sysop`.** That
collided with `demo` in several apps' generous name-matching lookups - eg.
`calendar_import_csv::parse_participants()` resolves a bare name like "demo" via
`importexport_helper_functions::account_name2id()`, which falls back to an `addressbook_bo::search()`
using a `%`-wildcard `LIKE` across `org_name,n_family,n_given,cat_id,contact_email`. `demo`'s email
(`demo@example.org`) and `demoadmin`'s (`demoadmin@example.invalid`) both match `LIKE '%demo%'`, and
with two candidates the wrong one (sorted by surname) could win - causing `calendar`, `infolog`, and
`projectmanager` tests that resolve participants/project-contacts by name to silently look up the
wrong account. Any future dedicated test account name must avoid being a prefix/substring of `demo`
(or of any other real account name) for the same reason.

**Why this exists:** `admin/inc/class.admin_cmd.inc.php::_check_admin()` (called by
`admin_cmd_edit_user`, `admin_cmd_edit_group`, `admin_cmd_delete_account`, `admin_cmd_account_app`,
`admin_cmd_change_pw` - but NOT `admin_cmd_acl`, `admin_cmd_config`, or `admin_cmd_edit_preferences`,
which never call it) verifies that whoever is logged in when the command object is *constructed*
(`$this->creator`, captured in the constructor) is a real admin, and throws
`Api\Exception\NoPermission\Admin` otherwise. Before 2026-08-15 this check had a `&&`/`||` logic bug
that made it a silent no-op for the common zero-argument call shape; once fixed, any test that
constructs one of the affected `admin_cmd_*` classes while logged in as `demo` now genuinely fails.

**How to use it**, in any test extending `LoggedInTest` (directly or via `AppTest`/`WidgetBaseTest`/
`CommandBase`/etc.):

```php
// admin_cmd_edit_user/_edit_group/etc. require the CURRENT session to be a real admin
$this->switchUser($GLOBALS['EGW_ADMIN_USER'], $GLOBALS['EGW_ADMIN_PASSWORD']);
$command = new \admin_cmd_edit_user(false, $account);
$command->comment = 'Needed for unit test ' . $this->getName();
$command->run();
$this->account_id = $command->account;
$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
```

Gotchas, all found the hard way while fixing the 2026-08-14/15 security-fix test fallout:

* **Capture session-derived values *before* switching.** If the affected call's arguments reference
  `$GLOBALS['egw_info']['user']['account_id']`/`account_lid'` (eg. adding the current test user to a
  new group's members), read that value into a local variable *before* calling `switchUser()` to the
  admin account - otherwise you silently capture the admin's id instead of the original session's.
* **A later `admin_cmd_acl`/`admin_cmd_config`/`admin_cmd_edit_preferences` call in the same method
  does NOT need admin rights** (unaffected classes) and, if it needs to act as/target the original
  session's account, should run *after* switching back - not swept into the same admin-session bracket
  "for safety."
* **Tests using `expectException()`**: wrap the `admin_cmd_*` construction+`run()` in `try { ... }
  finally { $this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']); }` so the session is
  restored even though the call is expected to throw - a plain sequential switch-back line never
  executes in that case, leaving the session stuck as admin for whatever test runs next.
* **Static contexts** (`setUpBeforeClass()`): `switchUser()` is an *instance* method, unavailable
  without `$this`. Replicate its body directly - `\EGroupware\Api\LoggedInTest::tearDownAfterClass();
  static::load_egw($user, $password);` - but use the **fully-qualified base class name**, never
  `self::tearDownAfterClass()`. If the test class itself overrides `tearDownAfterClass()` (common, for
  its own fixture cleanup), `self::` resolves to *that* override (compile-time binding to the class
  where the code is written), silently deleting whatever fixtures you just created instead of just
  logging out.

Before changing PHP behaviour:

* Check for existing tests covering the same app or API area.
* Look for similar test patterns before adding new ones.
* Prefer regression tests for bug fixes.
* Recommend creating tests before making changes when the area has no test coverage.
* Be careful with tests that depend on database state, setup state, user permissions, or external services.
* Make sure the test tests one thing only.
* Add clear fail messages into the assertion calls.
* Check for usable test base classes and helpers in api/tests to reduce code duplication and get a working EGroupware
  session.

### Access tests: prove that another user is refused

A test that runs as `demo` on `demo`'s own data proves a feature works, not that anybody else is kept out. `demo` is
in `Default` group, so instance-wide grants reach it, and such a test can't tell "allowed by a grant" from "allowed because
nothing checked". Add an access test when a change touches an endpoint (ajax, REST, menuaction, hook, nextmatch
action) or a BO method that reads or writes data of another user, or admin-only data. The test goes in
`<app>/tests/Access/`. It needs a negative case (another user or a non-admin is refused) and a positive control
(the same call succeeds with the right grant, so the refusal isn't just a broken call).

* **Fresh accounts, real grants.** Use `api/tests/AclFixtureTrait.php`: `createTestAccount()`/`createTestGroup()`,
  `isolateTestAccount()` (takes the account out of `Default` and gives it only the run rights you list), `setAcl()`
  for the grant, and `asTestAccount($id, fn)` to run the operation logged in as that account. Never stub the
  rights check. Never use `demo` or the admin account as "the other user". Call `restoreAclFixtures()` in
  `tearDown()`. REST tests extend `RestBase` and need `EGW_URL`.
* **Vary what the client controls,** not just the values the form sends: ids of other users' entries, owner,
  parent, queue/category, `selected` rows, and keys in extra/option arrays that get merged into a query or a record.
* **Test the BO, then every exit of the data.** The check belongs in the BO (`read()`, `save()`, `delete()`,
  `check_acl()`), so test it there. Then test each endpoint that reaches the data (ajax, REST, link title and link
  search, search filters, export, hooks that list entries): one that goes around the BO goes around the check.
* **On a change, check both sides:** that the user may modify the current value (owner, category, parent), and
  may assign the new one.
* **Assert the outcome in the database or the VFS,** not only the return value. A refused operation that still
  returns `true`, or a "refused" one that wrote anyway, both happen.
* **Paths and names matched as strings** (LIKE, regex, prefix, path joins): test a neighbour that shares the prefix
  (`bob` vs `bobby`, `dir` vs `dir2`), wildcard characters (`%`, `_`) and `../`.
* **Rights that end:** where a cache, an expiry date or a disabled account is involved, test a second user in the
  same request and the expired or disabled case.
* **Red check:** confirm the test fails with the fix reverted. A test that stays green without it proves nothing.

For several grants on one entry type, one data-provider row per grant (nothing, READ, READ+ADD, READ+EDIT,
READ+DELETE, PRIVAT, a group grant, admin without a grant) with the expected allowed/refused map per operation
keeps the matrix readable. `infolog/tests/Access/InfologGrantsTest.php` is the reference.

## Web component tests

Web component tests use `web-test-runner`.

Run the relevant web component tests with the project’s npm script when available:

* every group: `npm run jstest`
* one app: `npm run jstest -- --group api`
* one file or glob: `npm run jstest -- api/js/etemplate/MyWidget/test/MyWidget.test.ts`
* one browser: `JSTEST_BROWSERS=chromium npm run jstest` (default is `firefox,chromium`)
* one shard: `JSTEST_SHARD=1/2 npm run jstest` - every 2nd test file, ignored when explicit
  files/globs are given

CI runs one job per browser per shard, because the suite's time is per test *file* (each is its own
browser page) rather than per test: only ~105s of a ~334s full run is test code. Splitting across
runners therefore works, while raising `web-test-runner`'s own `concurrency` does not - it just
starves the real-timer tests. The measurements are in the launcher comment in
`web-test-runner.config.mjs`; read it before changing either.

Note the `--group`. A **bare app name is not a group selector** - `@web/test-runner` declares its own
`files` option as the CLI's default (positional) option and merges CLI args over the config file, so
a bare `api` is taken as a *path* and the whole `api/` directory gets globbed: every `.php`, `.svg`,
`.xet` and `.map` under it is imported as a "test file", producing ~1100 `Could not import your test
module` errors. Those are tallied separately from the tests, so the pass/fail counts stay correct,
but a real failure is easy to lose in the noise. `web-test-runner.config.mjs` now throws a pointing
error rather than letting that happen.

### Every input widget's test file should call `inputBasicTests()`

Any widget built on the `Et2InputWidget` mixin (has a real, user-settable value) should call
`inputBasicTests()` from `api/js/etemplate/Et2InputWidget/test/InputBasicTests.ts` in its test
file - it's the shared contract covering readonly/disabled/hidden, round-trip values, required,
and the label/help-text/prefix/suffix `part=` convention (including `.et2-label-fixed`). A widget
with no real value but still worth checking for label handling (eg. a display-only widget) can
call `widgetSlotTests()` from `api/js/etemplate/Et2Widget/test/WidgetSlotTests.ts` directly instead.
See the docblocks in both files for the full contract and the options available (`expectedValue`,
`emptyValue`, `checkEmptyDisplay`, `skip`) for widgets whose value/rendering doesn't fit the
default assumptions - every `skip` needs a one-line comment at the call site explaining why.
`doc/ai/projects/input-widget-test-coverage.md` tracks the rollout and documents the gotchas found
along the way (nested custom elements that need an explicit registration import, Shoelace's
`assignedNodes()`/`{flatten: true}` behavior, etc.).

### Running the JS tests from a git worktree

A worktree only gets tracked files, so three things have to be provided before the tests can run.
Symlink rather than copy - the two directories are ~1GB together:

```
ln -sfn /path/to/main/node_modules node_modules   # running the build & test runner
ln -sfn /path/to/main/vendor       vendor         # served at /vendor/... by the test harness
cp -p   /path/to/main/header.inc.php .            # gitignored, so no worktree ever has one
```

Without `vendor` the failure is loud but misleading: ~336 tests fail with
`Failed to load /vendor/bower-asset/jquery/dist/jquery.min.js`, which looks like a code regression
rather than a missing directory.

The `node_modules` symlink only works when the worktree's branch has the same `package.json` as the
main checkout. A worktree of a release branch such as `26` needs its own install instead:
`npm ci --ignore-scripts` (a few seconds). Otherwise anything the branches pin differently fails to
resolve. For example, 26 still imports `@bundled-es-modules/pdfjs-dist`, which master replaced with
`pdfjs-dist`, so every app's tests die with `Failed to fetch dynamically imported module: .../app.ts`
while the api suites still pass. The missing package is named only in the test runner's own output
(`Error while transforming ...: Could not resolve import`), not in the browser error.

Both symlinks then show up as untracked, because `.gitignore` lists them with a trailing slash
(`/node_modules/`) which matches a directory but not a symlink. Add them to `info/exclude` - note
that git reads this from the **common** git dir, not the per-worktree one, so it goes in
`<main>/.git/info/exclude`, not `<main>/.git/worktrees/<name>/info/exclude`.

For targeted frontend work:

* Run tests close to the changed component first.
* Preserve existing test conventions.
* Avoid broad rewrites of tests unless the component behaviour changed significantly.

For writing/reviewing timing-sensitive tests around `Et2Datagrid`/`Et2Nextmatch`'s
`requestAnimationFrame`/`setTimeout`-driven virtualizer, scroll, and debounce behavior, see
`api/js/etemplate/Et2Datagrid/test/TestTimingNotes.md`.

## Browser / manual verification

### Verify user-facing changes in the browser

Passing unit tests, a clean type-check, or reading the code does not show that a user-facing change works. Before
claiming success on a change a user can see or click, exercise it in a real browser when one is available:

* Load the affected page on the dev instance, perform the user action the change is about, and check the visible
  result - not just that no error was thrown. Check the browser console for new errors.
* For a bug fix, first reproduce the symptom, then confirm it is gone. If it cannot be reproduced, say so rather than
  presenting the change as a fix.
* After changing JS/CSS/templates, hard-reload so a stale cached chunk or template is not what you are testing.
* Make sure the automation tab is visible and use a real mobile emulation where relevant (both described below).
* If no browser can be used (no dev instance, login needed, hidden tab you cannot focus), do not claim the change
  works. Say it was not verified in a browser, give the reason, and name the manual check the user should run.

### Mobile viewport

When a checklist or task calls for verifying UI behavior "at mobile viewport" or "on mobile":

* Shrinking a desktop browser window's width is **not** a mobile test, even at phone-sized dimensions (e.g.
  390-500px). EGroupware selects its mobile template/skin server-side based on the request's `User-Agent` header at
  page load — a plain window resize only changes the viewport of the already-rendered desktop template's CSS. The
  desktop layout was never designed to reflow that narrow, so a resized-but-not-emulated window can show rows/columns
  collapsing or content disappearing that has nothing to do with the real mobile template and does not reproduce for
  actual mobile users.
* To test mobile for real: use a tool that does full device emulation (mobile `User-Agent` override, touch input,
  device pixel ratio) — e.g. the Browser pane's `resize_window` with the `mobile` preset — **and then reload the
  page**, so the server-side template selection re-runs against the emulated user agent. A resize alone, without a
  reload, leaves the already-fetched desktop template in place.
* A window-resize-only pass (no UA emulation, no reload) is not sufficient evidence to mark a "mobile viewport"
  checklist item verified. If only that kind of check was possible, say so explicitly rather than reporting the item
  as covered.

### Hidden/backgrounded tabs produce fake UI bugs - always verify tab visibility

Browser automation tools (Claude in Chrome, the Browser pane, CDP-driven tools generally) frequently keep their
controlled tab in a backgrounded state - `document.hidden === true` / `document.visibilityState === "hidden"` -
even while it still accepts clicks, JS execution, and screenshots. Chrome throttles or fully pauses several
browser-internal mechanisms for hidden tabs (`requestAnimationFrame` is paused entirely; `setTimeout` is
throttled/delayed), and this can produce convincing-looking "stuck" UI states that **do not reproduce on a
genuinely visible, focused tab** and are not real product bugs.

* **Before trusting any repro of a "stuck", "frozen", or "never resolves" UI symptom, check
  `document.hidden`/`document.visibilityState` on the automation tab first.** If it's hidden, the repro is not
  trustworthy evidence on its own - re-test on a tab you've confirmed is genuinely visible before concluding
  anything is (or isn't) broken.
* If you can't get a genuinely visible/focused tab through the automation tooling available to you, **say so and
  ask the user to focus a real browser tab and leave it focused** while you drive it, rather than proceeding on a
  hidden tab and reporting the result as verified. Don't silently accept a hidden tab as "good enough."
* `Et2Datagrid` (and its virtualized/scroll-driven rendering in general) is a repeat offender here: it has produced
  false leads from hidden-tab testing in more than one investigation - a fully-paused `requestAnimationFrame`-driven
  row-upgrade queue looking permanently stuck, and a `setTimeout`-based fetch-dispatch debounce appearing to
  "starve" forever - both looked identical to real bugs but did not reproduce once re-tested on a genuinely visible,
  focused tab. Treat any "stuck placeholder row" / "loading spinner never clears" report against this component with
  extra suspicion until visibility is confirmed - the underlying bug, if any, may be much narrower (or different)
  than what a hidden tab first suggests.

## Browser leak and error scan

`api/tests/scan/` repeats what users do all day (refresh a list, filter, scroll, switch apps, open and
close popups, plus each app's own scenarios) in stock Firefox and in Chromium on a freshly installed
test instance, and fails on memory that keeps growing or on any new browser or PHP error. It runs
weekly in CI (`.github/workflows/weekly-scan.yml`) and the same way locally.

- Run the affected scenarios after changing anything that lives as long as the window or is created
  and destroyed over and over: lists and their rows, popups, dialogs, listeners on `window` or
  `document`, observers, timers. Component tests do not see these leaks.
- From a git worktree, never from the checkout a development install runs from:
  `api/tests/scan/ci.sh build up install users seed`, then eg.
  `api/tests/scan/ci.sh scan firefox --apps infolog --scenarios "list refresh,popups"`, then `down`.
- An app gets its rows and its own scenarios from `<app>/tests/scan/seed.php` and `scenarios.mts`.
- `api/tests/scan/README.md` has the rest: the pass rule, what the scan can miss, how to investigate
  a failure, and the rules for writing a scenario.

## When changing setup or schema code

For changes involving setup, database schema, migrations, or upgrade paths:

* Check app-specific setup files.
* Confirm whether upgrade logic is required.
* Consider both new installs and existing installations.
* Mention any install/update paths that were not tested.

## When changing shared API code

Shared framework code can affect many apps.

For changes under `api/`:

* Search for callers before editing behaviour.
* Run the most relevant PHP tests.
* Consider whether calendar, addressbook, mail, filemanager, setup, or admin behaviour may be affected.
* Document any cross-app risk in the final summary.

## Final response format

When reporting test results, include:

```
Tests run:
- <command or summary>

Verified in browser:
- <what was exercised and what was observed> (omit for changes with no user-facing effect)

Not run:
- <reason, including any browser check that could not be done>
```

Examples:

```
Tests run:
- vendor/bin/phpunit -c doc/phpunit.xml calendar/tests/SomeTest.php

Not run:
- Full PHPUnit suite; targeted test covered the changed behaviour.
```

```
Tests run:
- npm test

Not run:
- PHP tests; change was limited to web components.
```
