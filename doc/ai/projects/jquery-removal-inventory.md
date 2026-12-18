# jQuery removal — usage inventory

Every file that still uses the `jQuery` identifier, across the main repo and the app repos checked
out next to it. This codebase always calls it `jQuery`, never `$`. Checked 2026-12-11 by grepping
`*.js`/`*.ts`/`*.tsx`/`*.php`/`*.xet`, leaving out `node_modules/`, `vendor/`, minified files and
build output.

Scope: only code that survives the move to web components. Legacy `et2_*` widgets and `app_base.js`
are replaced, not converted; `egw_app.ts` is not planned. They are listed so the counts add up.

Tier 1 is also the precondition for `remove-unsafe-eval-jquery.md`'s Phase 2 (real Trusted Types
enforcement): jQuery is bundled into the core bundle loaded on every page because Tier 1 still calls
it synchronously.

## Tier 1 — Heavy usage (widgets, framework core)

Not simple swaps: the widget/framework layer itself, with many call sites. Needs a rewrite, not a
find/replace.

| App | Repo | Files | What |
|---|---|---|---|
| **api** | main | 16 | Legacy widgets `et2_core_{baseWidget,common,DOMWidget,editableWidget,inputWidget,valueWidget,widget}.ts` (7) and `et2_widget_{box,grid,radiobox,video}.ts` (4), replaced by web components, not converted (`et2_widget_barcode.ts` was replaced by `Et2Barcode` on 2026-12-17, `et2_widget_entry.ts` by `Et2Entry` the same day, and `et2_widget_description.ts` was deleted the same day once Kanban's board editor, its last user, switched to `et2-description`). Also `egw_app.ts` (not planned), `app_base.js` (replaced by `EgwApp`), `egw_utils.ts`'s `getHiddenDimensions()` (only the legacy calendar timegrid called it; since the calendar views are web components nothing but its own test does), `egw_global.js`'s re-export of `window.jQuery`, and `egw.js`'s `globalEval` override (keeps jQuery from running scripts in inserted HTML; it goes when jQuery does). |
| **calendar** | main | 0 | Done: the legacy widgets `et2_widget_{view,planner,planner_row,daycol,timegrid,event}.ts` were replaced by web components (`calendar/js/README.md`) and deleted; `calendar/js` has no jQuery left. |
| **smallpart** | separate | 12 | Legacy widgets `et2_widget_{color_radiobox,comment,videobar,videooverlay,videooverlay_slider_controller}.ts` and the 7 question-type overlay plugins `overlay_plugins/et2_smallpart_question_*.ts`. |

**Subtotal: 28 files.**

## Tier 2 — Some usage, easy to replace

A few one-liners in code that is otherwise jQuery-free.

| App | Repo | Files | What |
|---|---|---|---|
| **smallpart** | separate | 1 | `doc/ManualVideos/index.php`: a 4-line inline script that toggles a help section (`.on('click')`, `.text()`, `.toggle()`). |

**Subtotal: 1 file.**

## Tier 3 — False positives

Grep hit, but no real jQuery usage. Kept here so a future scan doesn't re-flag them.

**Mentions only** (comments or message text, no call):

| File | Note |
|---|---|
| `api/js/jsapi/egw_calendar.ts` | alert text ("jQueryUI datepicker is no longer supported") |
| `api/js/jsapi/egw_json.ts`, `api/js/jsapi/egw_open.ts` | inside disabled code blocks |
| `api/src/Json/Msg.php`, `api/templates/default/historylog.rows.xet` | comments |
| `api/js/egw_action/{EgwAction,egwDragActionImplementation,egw_keymanager}.ts`, `api/js/etemplate/{et2_core_interfaces,et2_core_xml}.ts`, `api/js/etemplate/Et2Html/Et2Html.ts`, `api/js/etemplate/Et2Historylog/Et2Historylog.row.styles.ts`, `api/js/jsapi/{egw_links,egw_message,egw_ready,egw_trusted_types}.ts`, `api/js/login.js`, `api/src/Header/ContentSecurityPolicy.php` | comments |
| `js/app.ts` of admin, calendar, importexport, notifications, policy, projectmanager, rocketchat, smallpart; `kdots/js/EgwFrameworkApp.ts`; `mail/js/compose.ts` | comments |

**Untracked build leftovers** (old compiled `.js` next to the `.ts` source, not in git):
`addressbook/js/app.js`, `admin/js/app.js`, `importexport/js/app.js`, `resources/js/app.js`,
`calendar/js/{app,View,et2_widget_view,et2_widget_daycol,et2_widget_event,et2_widget_planner,et2_widget_planner_row,et2_widget_timegrid}.js`.

A `jQuery` grep hit is not proof of use: check whether the line is a comment, and when an app has
both `app.js` and `app.ts`, check `git ls-files` on the `.js`.

## Reference only (not part of the tiers)

### Vendor library code

jQuery itself or its plugins, not usage sites. Removing these means dropping the dependency.

- `api/js/jquery/jquery.noconflict.js`
- `api/js/jquery/mousewheel/mousewheel.js`
- `stylite/js/report/jqplot.js`, `stylite/js/report/jqplot.pieRenderer.js` *(separate repo)*

### Test copies and stubs

- Copies of jQuery/jQuery UI used by old tests: `api/js/etemplate/test/jquery.js`,
  `api/js/egw_action/test/js/jquery.js`, `api/js/egw_action/test/js/jquery-ui.js`.
- Stubs that set `window.jQuery` so app modules import in tests: `*/js/test/*AppImportStub.ts` in
  addressbook, calendar, collabora, filemanager, infolog, mail, projectmanager and stylite;
  `api/js/jsapi/test/EgwCalendar.test.ts`.

## Future idea — lazy-load `jQuery` proxy

Not started, blocked on Tier 1. `window.jQuery` could become a `Proxy` that first only logs access
to the real, eagerly loaded library, and later loads it on first real access. Tier 1 calls jQuery
synchronously on nearly every page (including inline template handlers), and an on-demand load is
async, so there is nothing to defer until Tier 1 is gone from the normal render path.
