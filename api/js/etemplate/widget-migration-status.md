# Legacy Widget → Webcomponent Migration Status

Generated 2026-09-02, last checked against the code 2026-12-18, after the barcode, entry, script and placeholder conversions and the removal of `et2_widget_description.ts`. Snapshot of every legacy `et2_widget_*.ts` / `et2_extension_*.ts` file
(under `api/js/etemplate/` and the app-specific `*/js/et2_widget_*.ts` files), matched against
the current set of Lit-based `Et2*` webcomponents (`api/js/etemplate/Et2*/`, registered as
`et2-*` custom elements).

## How to read the "State" column

| State | Meaning |
|---|---|
| **1a – shim** | A webcomponent exists. The `et2_*.ts` file's class is trivial — it only extends/re-exports the webcomponent for backwards compatibility (old `type="..."`/class-name still resolves, but there's no real legacy code left to remove other than the file itself). |
| **1a – generated** | Same as 1a-shim, but the file itself has been deleted (2026-09-03). The trivial re-export is synthesized at build/type-check/test time from a single manifest — see [`rollup-legacy-widget-shim.mjs`](./rollup-legacy-widget-shim.mjs) (wired into `rollup.config.mjs`), a `.d.ts` in [`legacy-shims/`](./legacy-shims/) for `tsc`/IDEs (only where a real consumer still imports the class by name - `toolbar`/`portlet` needed none), and [`webtest-legacy-widget-shim.mjs`](./webtest-legacy-widget-shim.mjs) (wired into `web-test-runner.config.mjs`) for the browser-test dev server. `et2_widget_dialog.ts` stayed a real 1a-shim file — it has actual behaviour beyond a bare re-export. |
| **1b – kept for a dependent** | A webcomponent exists, but the legacy file still holds real implementation code, because at least one *other still-legacy* file imports/extends it. |
| **1c – orphaned legacy** | A webcomponent exists (as a fully independent re-implementation), the legacy file still holds real implementation code, but nothing else in the legacy tree imports it any more — only `etemplate2.ts`'s bulk bundle import keeps it alive/registered. Safe-ish to remove once nothing renders `type="<old-name>"` any more. |
| **2 – not migrated** | No webcomponent equivalent exists yet. |
| **n/a – infrastructure** | Not a widget itself (base class, controller, interface, free-function helper). Listed for completeness with a note on what still depends on it. |

Widget-type resolution ([`et2_createWidget()`](./et2_core_widget.ts)) prefers the legacy
`et2_registry` entry over a same-named webcomponent when both exist for a given `type=` — so a
webcomponent's existence does **not** by itself mean the legacy path is dead; it only becomes
dead once the legacy type name is removed from the `et2_register_widget()` call (see the
`button`/`old-button` pattern below, which is already prepared for that cutover).

**The `api/etemplate.php` preprocessor** rewrites many legacy tag names to their `et2-*`
webcomponent equivalent server-side, before the browser (and `et2_createWidget()`) ever sees them
— see `ADD_ET2_PREFIX_LEGACY_REGEXP` and `ADD_ET2_PREFIX_REGEXP` (`box`/`hbox`/`vbox`/`vfs-select`).
Both are now **unconditional** — `<overlay legacy="true">`, which used to skip the second one, was
removed 2026-09-03. `api/templates/default/show_replacements.xet` was the last live template using
it, and turned out
to need zero XET changes to drop it, since the thing it was actually protecting
(`old-box`'s auto-repeat, see below) was never affected by the flag in the first place — `old-box`
was, and still is, unconditionally excluded from both regexes regardless. When a type is on one of
these lists, its legacy `et2_registry` entry is provably unreachable at runtime and it can be
treated the same as a 1a case, **provided none of its aliases are an `old-*` cutover-staging name**
— those are deliberately excluded from the rewrite (an explicit "give me the old behaviour" escape
hatch) and some are genuinely still used (`old-box` in 4 templates; `old-int` was in smallpart until 2026-09-03), which
is why `box`/`number` stay real legacy files despite their base names being auto-rewritten
everywhere else. `old-hbox`, unlike `old-box`/`old-int`, had zero usage anywhere and `et2_hbox` had
no auto-repeat-style special case — with `legacy="true"` gone repo-wide, `hbox` became fully
unreachable and was moved to the 1a-generated treatment (2026-09-03, see table above).
**Also note:** a plain `grep -r` in this checkout silently skips every
`.gitignore`d app directory (`smallpart/`, `kanban/`, `tracker/`, `stylite/`, `rocketchat/`,
`records/`, `projectmanager/`, and more) even though they're present on disk — any "0 usage"
claim in this doc was re-verified with `find ... | xargs grep`, which doesn't have that blind
spot; anyone re-running these checks should do the same, and also exclude `*.old.xet` backup
files (created by this file's own `--in-place` CLI conversion mode, never live-served).
**Also note (2026-09-03):** "is `<X>` preprocessor-rewritten" is not the same question as "is
`et2_registry["X"]` reachable" — `Et2Widget.createElementFromNode()`
(`Et2Widget/Et2Widget.ts:979-980`) lets a widget's `type=` **attribute** win over its tag name
when picking a constructor, so `type="X"` on some *other*, already-`et2-`-prefixed tag (most
commonly `<et2-textbox type="integer">`) reaches `et2_registry["X"]` exactly like a bare `<X>`
tag would, without ever touching the bare-tag rewrite regex. Found via `int`/`integer`/`float`
(fixed, see below); worth re-checking for any other "unreachable" claim in this doc that was only
verified against bare tag names.

---

## Core widgets — `api/js/etemplate/`

| Widget type(s) | File(s) | Webcomponent exists? | State | Notes / evidence |
|---|---|---|---|---|
| `audio` | *(deleted, no `.d.ts`)* | Yes (`et2-audio`) | 1a-generated | Was: legacy impl. Replaced 2026-12-10 by `Et2Audio` (`Et2Audio/Et2Audio.ts`), a wrapper around a native `<audio>` with `play()`/`pause()`/`seek()`/`currentTime()`. The legacy `controls` option became `noControls` (no template used it). Live-checked via `audio_player.xet` as Expose opens it, and stylite's `voicemail.xet` in a dialog set up as stylite's `app.ts` does (with a local mp3). |
| `barcode` | *(deleted, no `.d.ts`)* | Yes (`et2-barcode`) | 1a-generated | Was: legacy impl around the vendored `jquery-barcode.js` plugin, which nothing had loaded since the TypeScript conversion, so it drew nothing. Replaced 2026-12-17 by `Et2Barcode` (`Et2Barcode/Et2Barcode.ts`): the plugin's encoders ported to TypeScript (`Et2Barcode/barcodeEncoders.ts`, output compared with the plugin's on random values of every type) and drawn as SVG; the plugin was deleted. Keeps `code_type` (`codeType`), `bgColor`, `barColor`, `barWidth`, `barHeight`; `format` is accepted and ignored (always SVG); new `moduleSize`, `rectangular`, `noText`, and QR codes (`codeType="qr"`, never supported by the plugin) through Shoelace's `sl-qr-code`, with `size` and `errorCorrection`. Three differences from the plugin: MSI bars now carry the check digit the text shows, Code 128 also packs a trailing run of 4-5 digits, and a Data Matrix needing the 144x144 size (more than 1304 codewords) shows nothing instead of a broken symbol. The legacy `codebar` constant works as an alias of `codabar`. Bare `<barcode>` is preprocessor-rewritten via `ADD_ET2_PREFIX_LEGACY_REGEXP`; no template in any repo uses it. |
| `countdown` | *(deleted, no `.d.ts`)* | Yes (`et2-countdown`) | 1a-generated | Was: legacy impl. Replaced 2026-12-10 by `Et2Countdown` (`Et2Countdown/Et2Countdown.ts`) with `onFinish`, `alarm`, `onAlarm`, `precision`, `format` and a new `stop()`; `hideEmpties` became `showEmpties`. Server side `Countdown.php` stays, now also registered as `et2-countdown`. `smallpart/js/app.ts` moved from the legacy internals to `alarm`/`onAlarm`/`stop()`. Live-checked in status's video-conference room, and on smallpart's student page by setting short values on its two countdowns: the test timer's alarms fired and its end reached `student_testFinished()`, the not-yet-available countdown submitted the page. |
| `entry`, `contact-value`, `contact-account`, `contact-template`, `infolog-value`, `tracker-value`, `records-value` | *(deleted, no `.d.ts`)* | Yes (`et2-entry`, `et2-contact-value`, ...) | 1a-generated | Was: legacy impl creating the field's widget with `et2_createWidget()`. Replaced 2026-12-17 by `Et2Entry` (`Et2Entry/Et2Entry.ts`), registered under each tag with an `et2-` prefix (a subclass per tag). The server side (`Etemplate\Widget\Entry`, `Contact`, `infolog_widget`, `tracker_widget`, `records_widget`) is unchanged and keeps parsing the bare tags. The field's widget type still comes from the server as a legacy name (`label`, `date`, `select-account`, `template`, ...) in the modifications of `~<id>[<field>]`; `Et2Entry` creates it through `et2_createWidget()`, whose `et2-<name>` fallback is the one place mapping those names. Bare tags are preprocessor-rewritten via `ADD_ET2_PREFIX_LEGACY_REGEXP`, and their legacy `options="field,compare,alternate_fields"` through the preprocessor's legacy-options table. Only test templates in our repos use them, customer customisations do. A sum of `alternate_fields` now counts an empty field as 0 instead of showing NaN. |
| `grid` | `et2_widget_grid.ts` | No | 2-not-migrated | Full legacy layout-grid impl (~1264 lines); `et2-datagrid` is unrelated (nextmatch row rendering, not the `<grid>` layout widget). |
| `historylog` | *(deleted, no `.d.ts`)* | Yes (`et2-historylog`) | 1a-generated | Was: real impl (744 lines). Converted to `Et2Historylog` (`Et2Historylog/Et2Historylog.ts`, renders through `Et2Datagrid`) 2026-09-18; legacy file deleted the same day. Bare `<historylog>` (24 live templates) is preprocessor-rewritten unconditionally via `ADD_ET2_PREFIX_LEGACY_REGEXP`. Nothing imports the legacy class by name, so no `.d.ts` was needed. |
| `hrule` | *(deleted, no `.d.ts`)* | Yes (`et2-hrule`) | 1a-generated | Was: small legacy impl. Replaced 2026-12-10 by `Et2Hrule` (`Et2Hrule/Et2Hrule.ts`), a themed line with an optional centred label. Live-checked on the About popup and in smallpart's material editor. |
| `html` | `legacy-shims/et2_widget_html.d.ts` (generated) | Yes (`et2-html`) | 1a-generated | Was: real impl (dozens of live templates - `mail/display.xet`, `infolog/index.xet`, `tracker/edit.xet`, ...). **Implemented 2026-09-04**: built a real `Et2Html` webcomponent (`Et2Html/Et2Html.ts`) - renders into the light DOM (`createRenderRoot()` returns `this`, same technique as `Et2Image`/`Et2VfsMime`/`Et2Customfields`) so arbitrary provided HTML/CSS inherits normal page styling rather than being shadow-DOM-isolated; replicates legacy's embedded-`<script>` execution (lit's `unsafeHTML()` inserts scripts inertly like plain `innerHTML` - each `<script>` element is recreated after render to force execution, verified by a real test); implements `et2_IDetachedDOM` and a `set_value()` alias for legacy content-array binding. Preprocessor: added `html` to `ADD_ET2_PREFIX_LEGACY_REGEXP` (was never in *any* rewrite list before, unlike `int`/`textbox`/etc. - not a blind spot, just never migrated). Real-consumer sweep found `mail/js/app.ts`'s dead `getMsg()` reaching into the legacy-only `.htmlNode` property (fixed to use `.value`; the method itself has zero real callers anywhere, matching this session's other "already-dead" patterns) - live-verified message-body/list rendering shows no other consumer relies on `.htmlNode`. Live-verified the widget itself works correctly (a real `id="css"` field in tracker rendering server-injected CSS, no console errors beyond the same generic "legacy grid could not handle adding child" warning already seen for other migrated widgets in this session). **Follow-up resolved 2026-09-04**: the flagged caveat turned out to be a real, live-confirmed break, not just a theoretical risk - SmallPart's "Add text" video-overlay feature threw `TypeError: Illegal constructor` (a registered custom element can only be constructed via `document.createElement()`, never legacy `et2_createWidget()`'s bare `new`). Fixed by converting `et2_smallpart_overlay_html(_editor)` to real `customElements.define()`'d webcomponents extending `Et2Html`/`Et2HtmlArea` - see `smallpart` repo commit "Fix HTML overlay editor: convert to real webcomponents" for full detail (also fixed a second bug found along the way: `Et2Widget.destroy()` doesn't reciprocally remove itself from its parent's children array, leaking stale editor references on every save/cancel/delete). Live-verified end-to-end: create → type → save (real server round-trip) → render. |
| `placeholder-select` | *(deleted, no `.d.ts`)* | Yes (`et2-placeholder-select`) | 1a-generated | Was: legacy impl, a dialog to insert merge placeholders, opened by Collabora's "Insert placeholder" button (no template used the tag). Replaced 2026-12-18 by `Et2PlaceholderSelect` (`Et2Placeholder/Et2PlaceholderSelect.ts`), also a dialog, opened with `show()` (the legacy widget opened itself when loaded): a searchable `et2-tree` of the placeholders, an editable placeholder field with a menu of one-click commands (NELF, NENVLF, IF) and, for date and number fields, formats, plus a link to `doc/document-merge.md`; a preview with a chosen entry; insert the placeholder or the merged text, the dialog stays open. The legacy `insert_callback` is replaced by an `et2-insert` event (`event.detail.text`, does not bubble). New attributes: `apps` limits the tree to some applications' placeholders, `no-merged-text` leaves out the merged-text button, `preview-entry` presets the preview entry. The server now marks date and number placeholders with a `type` (`Merge::get_field_types()`). Other apps' translations load into their own `egw` instance, so the opener's (Collabora's) translations survive. Live-checked from Collabora. |
| `placeholder-snippet` | *(deleted, no `.d.ts`)* | Yes (`et2-placeholder-snippet`) | 1a-generated | Was: legacy impl, subclass of `et2_placeholder_select` in the same file, opened by Collabora's "Insert address" button. Replaced 2026-12-18 by `Et2PlaceholderSnippet` (`Et2Placeholder/Et2PlaceholderSnippet.ts`, extends `Et2PlaceholderSelect`): choose a contact, then one of three address formats shown merged as cards, inserted through the same `et2-insert` event. Blank lines are dropped from the merged address, formats without data for the contact are disabled, the cards are a radiogroup (arrow keys, Enter inserts, focus moves to them once merged), and the last chosen format is remembered in localStorage. Users can add, edit and delete formats of their own (addressbook preference `placeholder_snippets`); the editor's "Insert placeholder" opens `et2-placeholder-select` beside the dialog, limited to addressbook and previewing with the chosen contact. Live-checked from Collabora. |
| `progress` | *(deleted, no `.d.ts`)* | Yes (`et2-progress`) | 1a-generated | Was: legacy impl. Replaced 2026-12-10 by `Et2Progress` (`Et2Progress/Et2Progress.ts`), built on Shoelace's progress bar: `value` up to `max` (default 100), the label is the tooltip, `href` opens a link. Since the switch to `Et2Nextmatch` a bare `<progress>` in list rows had been rendering as the browser's native bar; tracker and projectmanager's width workarounds for that were dropped, and mail's quota colours now set the new bar's colour property. No track shadow, except in the glassy theme (`--track-shadow`). Live-checked in tracker and InfoLog lists, the mail quota, the long-task dialog and InfoLog's clickable link-portlet bar. |
| `radio` | `et2_widget_radiobox.ts` | No | 2-not-migrated | Real impl, no `et2-radio` tag. |
| `radio_ro` | `et2_widget_radiobox.ts` | No | 2-not-migrated | Real impl, no `et2-radio_ro` tag. |
| `script` | *(deleted, no `.d.ts`)* | Yes (`et2-script`) | 1a-generated | Was: small real impl, a CSP-safe inline-script executor via `new Function()`. Replaced 2026-12-18 by `Et2Script` (`Et2Script/Et2Script.ts`): runs its text once with `window` as `this`, from `loadFromXML()`, so it still runs while the template is being built and before the template's `load` event (the `infolog.edit.Bewerbung` customisation listens for that event). Unlike most components it never runs from `connectedCallback()`: an `et2-script` that reaches the page as HTML (innerHTML, mail body, HTML field) must not run code past the CSP. New `src` attribute: fetches a same-origin file (`mode: "same-origin"`, so a redirect off-site fails; eg. a customisation's `/webdav.php/etemplates/<app>/js/custom.js`) and runs it once the template has loaded (after its `load` event, so every widget exists); text and file get the `et2-script` as `widget`. Replaces the `fetch()` + `new Function()` boilerplate customer templates carried. Bare `<script>` is preprocessor-rewritten via `ADD_ET2_PREFIX_LEGACY_REGEXP`; used by customer customisations (InfoLog and Timesheet edit templates) and Collabora's config templates. |
| `vfs` | *(deleted, no `.d.ts`)* | Yes (`et2-vfs-path`, `readonly="true"`) | 1a-generated | Was: real impl (clickable path breadcrumb bound to a stat-array value, apps/-path link-title lookup, default-action row wiring, `et2_IDetachedDOM`). **Implemented 2026-09-04**: rather than a new dedicated webcomponent, extended the existing `Et2VfsPath` (`Et2Vfs/Et2VfsPath.ts` - the editable path input already used standalone, eg. `filemanager.index.app-toolbar`) since its `readonly` mode already rendered the same clickable breadcrumb, including the apps/templates special-casing + async `link_title()` lookup, essentially unchanged from legacy. Added: a `fileInfo` property (sibling to `value`, which stays a plain path string for the class's own rendering) holding the full stat-array/row-value when `set_value()`/`setValue()` is given one - needed since real consumers (eg. `filemanager.ts`'s `select_clicked(event, widget)`) read `widget.value.is_dir`/`.path`/`.name`, updated to `widget.fileInfo.*`; `et2_IDetachedDOM` (getDetachedAttributes/getDetachedNodes/setDetachedAttributes) for nextmatch/datagrid row virtualization parity; a `set_value()` alias (legacy convention, needed for `Et2Widget.transformAttributes()`'s content-array auto-population, which specifically looks for that name); default click-to-open behaviour (`egw().open()`) when `readonly` and no explicit `onclick` is set, matching legacy's fallback - deliberately dropped the default-action/row-action-manager wiring (Enter-key trigger) as out of scope, per explicit direction (only the "editable" complexity needed avoiding, not the click-to-open one). New preprocessor block (`api/etemplate.php`, dedicated regex since it's a tag+attribute rewrite, not a simple prefix) converts bare `<vfs ...>` to `<et2-vfs-path readonly="true" ...>`. Live-verified: toolbar's existing editable use unaffected (`readonly=false`, untouched code path); a synthetic readonly instance renders the breadcrumb, keeps `fileInfo` correctly split from `value`, doesn't mutate `value` on click, and calls `egw().open()` with the right path/mime for both a directory segment and the final file segment. Real usages found: `filemanager/{config,select}.xet`, `ranking/templates/{default,mobile}/result.route.xet`, `stylite/templates/default/filemanager.file.versions.xet` (all `id="$row"`/`id="${row}"` nextmatch-row bindings); `api/templates/default/vfsSelectUI.xet` turned out to be dead code (no PHP controller or JS app object exists for it, only the `.xet`+`.old.xet` pair) - left as-is, harmless either way. `et2_widget_vfs.ts`'s own `et2_vfsUpload._addFile()` had an internal, easy-to-miss programmatic dependency (`et2_createWidget('vfs', ...)`, the exact same class of bug as the button/buttononly case) - fixed to create `'vfs-path'` instead. Also fixed `et2_vfsUpload.getDOMNode()`'s row-lookup, which read `sender.value.path` - now checks `sender.fileInfo` first, since a readonly `Et2VfsPath`'s own `getValue()`/`value` no longer carry the full object. |
| `video` | `et2_widget_video.ts` | No | 2-not-migrated | Real impl; uses the unrelated `multi-video`/`pdf-player` custom elements internally as helpers, but there is no `et2-video` widget-type replacement. |
| `button`, `buttononly`, `old-button`, `old-buttononly` | `legacy-shims/et2_widget_button.d.ts` (generated) | Yes (`et2-button`) | 1a-generated | Was: real, 460-line impl. **Checked 2026-09-04**: `button`/`buttononly` (plus `timestamper`/`button-timestamp`/`dropdown_button`) are unconditionally preprocessor-rewritten by a *third*, separately-located `api/etemplate.php` block (~line 452, found by grepping the raw string "button" - the two named `ADD_ET2_PREFIX*` constants don't cover it), so bare `<button>`/`<buttononly>` tags in templates were already never reaching the legacy class. `background_image` is resolved server-side too (picks `et2-button-icon` instead when appropriate, then strips the attribute) - not a client-side gap. `ro_image` has zero client-side implementation anywhere (`Et2Button`/`Et2ButtonIcon`), but its only two real usages repo-wide are a test fixture and the deprecated `etemplate` demo app - assessed as a narrow, accepted gap, not a blocker. `old-button`/`old-buttononly` had zero usage anywhere (unlike `old-box`/`old-int`). No inheritance dependents (`extends et2_button` : none). Two genuine runtime blockers found and fixed: `et2_extension_nextmatch.ts`'s and `smallpart/js/et2_widget_cl_measurement_L.ts`'s `et2_createWidget("buttononly", {...})` calls (no `et2-buttononly` custom element exists for `et2_createWidget()`'s registry-miss fallback to find) - both changed to `et2_createWidget("button", {..., noSubmit: true})`; `et2_widget_itempicker.ts`'s `this.button_action.click = fn` override (worked on legacy et2_button only because its own click wiring dynamically re-reads `this.click` on every native click; `Et2Button`/`ButtonMixin` has no such indirection, so the override would silently never fire) - changed to `addEventListener("click", fn)`, which works for either implementation. `tracker/js/app.ts`'s `iterateOver(..., et2_button)` instanceof-filter (looking for an "expand button") already matches nothing in production - `tracker/templates/default/escalations.xet` has no such button, and even if it did, real widgets are instances of `Et2Button` directly, never of the never-instantiated shim subclass - left as-is, not this deletion's concern to fix (same pattern as `et2_selectbox`'s already-shimmed equivalent filter in the same file). Live-verified against a real form (InfoLog edit: Save/Apply/Cancel/Delete all render as real `Et2Button`/`ET2-BUTTON`, Save round-trips a real `et2_process` POST, the delete confirmation dialog's Yes/No buttons work, deletion succeeds). Deleted 2026-09-04. |
| `file` | `legacy-shims/et2_widget_file.d.ts` (generated) | Yes (`et2-file`) | 1a-generated | Was: real, ~780-line impl (Resumable.js chunked upload, drag-and-drop, progress UI, mime/size validation). **Checked 2026-09-04**: `mail/js/compose.ts`, `et2_extension_customfields.ts`, `Et2Link/Et2LinkTo.ts` all turned out to be false positives (comment/CSS-class-string/CSS-selector, not real imports - the `Et2LinkTo.ts` `::slotted(.et2_file)` rule was already dead before this change too, since `Et2File` never applied that class). `filemanager/js/filemanager.ts`'s real `iterateOver(..., et2_file)` instanceof-filter already matches nothing (same already-dead pattern as other widgets' filters this session - `<file>` is unconditionally preprocessor-rewritten, and modern `Et2File` doesn't implement the legacy-only `remove_file()` this filter's callback calls). Full parity check (fork, this session) confirmed `Et2File`/`Et2File.ts` (940 lines) covers every real legacy behaviour, and found one genuine pre-existing gap: `handleBrowseFileClick()` only checked `disabled`, never `readonly` (legacy's `set_readonly()` explicitly unbound the browse click) - **fixed 2026-09-04**, also found and closed the same gap for drag-and-drop (`resumableFileAdded()`, which Resumable wires up via `assignDrop()` with no readonly check of its own). Deleted alongside `et2_widget_vfs.ts`'s `et2_vfsUpload` (see `vfs-upload` below), which was the only remaining dependent. |
| `textbox` | `legacy-shims/et2_widget_textbox.d.ts` (generated) | Yes (`et2-textbox`) | 1a-generated | Was: real, large impl. `et2_widget_number.ts` (formerly a dependent) was deleted 2026-09-03. Checked every app-level importer found earlier (`stylite`, `ranking`, `smallpart`, `filemanager`, `timesheet`): all were either false positives (CSS class strings, an unrelated same-named property in `et2_extension_nextmatch.ts`, comment-only mentions), `import type`-only, or (ranking) a real import used solely in TS casts - Babel-erasable either way. The one non-erasable usage, `filemanager/js/filemanager.ts`'s `iterateOver(..., et2_textbox)` instanceof-filter in the old `select_clicked()` handler, already matches nothing: the live `select.xet` declares that `id="path"` field as `<et2-vfs-path>`, not a textbox, and the very next line's plain `getWidgetById("path")` fallback is what actually does the work. Bare `<textbox>` was already preprocessor-rewritten unconditionally (like `int`/`integer`/`float`), no `type="textbox"` attribute-blind-spot instance exists anywhere, and nothing external still `extends et2_textbox` (that was `et2_number`, now gone). Deleted 2026-09-03. |
| `hidden` | `legacy-shims/et2_widget_textbox.d.ts` (generated) | Yes (`et2-hidden`) | 1a-generated | **Fixed 2026-09-03**: `<et2-textbox type="hidden">` still built (and merely CSS-hid) a full Shoelace `sl-input` - wasteful and never intended, same underlying issue as `int`/`integer`/`float` misusing `et2-textbox`. Added a genuine `Et2Hidden` webcomponent (`Et2Textbox/Et2Hidden.ts`, `Et2InputWidget(LitElement)` - no label/help-text/form-control chrome, just a real `<input type="hidden">` in its shadow DOM) and taught the preprocessor to rewrite both the bare `<hidden>` tag (added to `ADD_ET2_PREFIX_LEGACY_REGEXP`) and `<et2-textbox type="hidden">` (new dedicated regex pass, alongside the `int`/`integer`/`float` one) to it. Deleted alongside `textbox`/`textbox_ro`/`searchbox` 2026-09-03. |
| `textbox_ro` | `legacy-shims/et2_widget_textbox.d.ts` (generated) | Yes (`et2-textbox_ro`) | 1a-generated | Was: imported by legacy `et2_widget_number.ts` (`et2_number_ro extends et2_textbox_ro`), which was deleted 2026-09-03. Bare `<textbox_ro>` isn't a real tag (readonly is driven by the `readonly` attribute, not a separate tag name) and no `type="textbox_ro"` instance exists anywhere. Deleted alongside `textbox`. |
| `vfs-size` | *(deleted, no `.d.ts`)* | Yes (`et2-vfs-size`) | 1a-generated | Was: `et2_vfsSize extends et2_description`, real impl. `Et2VfsSize` (`Et2Vfs/Et2VfsSize.ts`) already existed independently (Shoelace `sl-format-bytes`-based, already live/tested in `mail`/`filemanager`) - the only blocker was `et2_widget_file.ts:617`'s `et2_vfsSize.prototype.human_size(...)` static-method call (a pre-existing `// TODO: Stop using et2_vfsSize` already flagged this in `Et2File.ts`, where the equivalent warning message had been silently disabled for the same reason). **Fixed 2026-09-04**: extracted the same algorithm as a standalone `humanFileSize()` export from `Et2VfsSize.ts`, used by both `et2_widget_file.ts` and `Et2File.ts` (which also got its disabled "file too large" warning restored). Considered rebuilding `Et2VfsSize` to extend `Et2Description` instead (matching legacy's inheritance, gaining `et2_IDetachedDOM` "for free") but decided to leave the working, tested, already-live component as-is. Deleted 2026-09-04. |
| `vbox`, `box`, `old-box` | `et2_widget_box.ts` | Yes (`et2-box`, `et2-vbox`) | 1c-orphaned | `et2_box` real impl; `et2-box`/`et2-vbox` (`Layout/Et2Box/Et2Box.ts`) are independent - **but not a full replacement**, see "`old-box` auto-repeat" below. `box`/`vbox` are preprocessor-rewritten almost everywhere, but `old-box` (the explicit legacy escape hatch, never rewritten) is genuinely used in 4 live templates incl. `home/templates/default/index.xet` — file must stay. |
| `hbox`, `old-hbox` | `legacy-shims/et2_widget_hbox.d.ts` (generated) | Yes (`et2-hbox`) | 1a-generated | Was: real impl (`Layout/Et2Box/Et2Box.ts`'s `Et2HBox` is independent, including its align-cell behaviour - via CSS `:host([align])`/`::slotted([align])` selectors instead of JS-computed wrapper divs). `hbox` was previously blocked by `smallpart/templates/default/student.index.xet`'s `<overlay legacy="true">`; once that was gone (2026-09-03, see above) no other blocker remained: `old-hbox` had zero usage anywhere, and unlike `old-box`, `et2_hbox` has no `getType()`-branching special case at all. Deleted 2026-09-03; only real consumer (`smallpart/js/et2_widget_videooverlay.ts`) used it as a type annotation/cast only. |
| `htmlarea_ro` | *(deleted, no `.d.ts`)* | Yes (`et2-htmlarea_ro`) | 1a-generated | Was: same class as `html` (`et2_register_widget(et2_html, ["html","htmlarea_ro"])`), `Et2HtmlAreaReadonly` already independent. **Checked 2026-09-04**: already fully unreachable *before* this deletion too - no bare `<htmlarea_ro>` tag or `type="htmlarea_ro"`/`type="htmlarea"` attribute anywhere in any `.xet`, and no programmatic `et2_createWidget('htmlarea'|'htmlarea_ro', ...)` call anywhere in the codebase (the only way the old `et2_registry["htmlarea_ro"]` redirect could ever have been reached, since `<htmlarea>` itself is unconditionally preprocessor-rewritten). Deleted alongside `html`. |
| `iframe` | `legacy-shims/et2_widget_iframe.d.ts` (generated) | Yes (`et2-iframe`) | 1a-generated | Was: real impl (191 lines). **Fixed 2026-09-03**: was genuinely just forgotten - added to `ADD_ET2_PREFIX_LEGACY_REGEXP`, and `Et2Iframe/Et2Iframe` was missing from `etemplate2.ts`'s webcomponent bulk-import (so `customElements.define("et2-iframe", ...)` never ran). Giving it its first live traffic surfaced two real bugs, fixed along the way: `Et2Iframe.ts` called a non-existent `.attribute()` DOM method (should be `.setAttribute()`) and wrote to the deprecated `.options` getter instead of its own reactive properties, and a third one found live-testing admin (`Et2Iframe.__getIframeNode()` crashing when called before the component's first render, from `transformAttributes()` during initial widget-tree construction). `mail/js/app.ts`'s body-loading code (`loadMessageBody`/`preparePrint`/mailvelope integration, ~8 call sites) assumed `widget.getDOMNode()`/`document.querySelector()` reach a real `<iframe>` directly, which doesn't hold once the real iframe lives inside `Et2Iframe`'s shadow root - centralized into a `getBodyIframe()`/`realIframeNode()` helper. Live-verified against a real HTML newsletter body and admin. Deleted 2026-09-03 - no `old-iframe` escape hatch existed, and its only real consumers (`calendar/js/app.ts`, `smallpart/js/app.ts`) used `import type` only. |
| `int`, `integer`, `float`, `old-int` | `legacy-shims/et2_widget_number.d.ts` (generated) | Yes (`et2-number`) | 1a-generated | Was: real impl (`et2_number extends et2_textbox`, min/max/step/precision/validator/`createInputWidget`). `old-int` was live in `smallpart/templates/default/student.index.xet`, fixed 2026-09-03 - zero usage anywhere after. Bare `<int>`/`<integer>`/`<float>` were already preprocessor-rewritten unconditionally, but that check missed a second path: `Et2Widget.createElementFromNode()` (`Et2Widget/Et2Widget.ts:979-980`) lets a `type=` **attribute** win over the tag name, so both `<et2-textbox type="integer">` (~30 templates, incl. `calendar/templates/default/edit.xet`'s `quantity` field) and a redundant leftover `type="float"` on an already-`<et2-number>` tag (7 instances, schulmanager/stylite) still routed to legacy `et2_number` via `et2_registry`. **Fixed and deleted 2026-09-03**: two new preprocessor passes strip/rewrite both cases (`api/etemplate.php`, next to the bare-tag rewrite). With all escape hatches closed and no remaining real (non-type-only) consumer, deleted; `calendar/js/app.ts`'s `import type` updated to the shim path. |
| `int_ro`, `integer_ro`, `float_ro` | `legacy-shims/et2_widget_number.d.ts` (generated) | Yes (`et2-number_ro`) | 1a-generated | Was: readonly variant of the above, same file. Deleted alongside it 2026-09-03. |
| `portlet` | *(deleted, no `.d.ts`)* | Yes (`et2-portlet`) | 1a-generated | Was: `et2_widget_portlet.ts`, real impl (435 lines). Zero live `.xet` usage anywhere (only hit was a stale `.old.xet` backup) and not preprocessor-rewritten either — genuinely dead. Deleted 2026-09-03. Nothing ever imported the class by name (only `etemplate2.ts`'s bulk-import side effect, also removed), so no `.d.ts` was needed. |
| `searchbox` | `legacy-shims/et2_widget_textbox.d.ts` (generated) | Yes (`et2-searchbox`) | 1a-generated | Was: `et2_searchbox extends et2_textbox`, real impl; `Et2Searchbox extends Et2Textbox` (webcomponent) fully independent. `et2_extension_nextmatch.ts`'s `this.et2_searchbox` property was a same-named-property false positive, not a real reference to this class. Bare `<searchbox>` was already preprocessor-rewritten unconditionally. Deleted alongside `textbox`. |
| `toolbar` | *(deleted, no `.d.ts`)* | Yes (`et2-toolbar`) | 1a-generated | Was: `et2_widget_toolbar.ts`, real 911-line impl. `toolbar` is preprocessor-rewritten unconditionally (8 live `.xet` files), no `old-toolbar` escape hatch exists. Deleted 2026-09-03. Nothing imported the class by name, so no `.d.ts` was needed. |
| `vfs-mode` | *(deleted, no `.d.ts`)* | Yes (`et2-vfs-mode`) | 1a-generated | Was: real impl (permission-string rendering, `text_mode()`). **Fixed 2026-09-03**: `vfs-mode` wasn't in `ADD_ET2_PREFIX_LEGACY_REGEXP` (unlike sibling `vfs-upload`) despite live usage (`filemanager/templates/default/home.rows.xet`) - same forgotten-entry pattern as `iframe`, fixed by adding it to the rewrite list, giving `Et2VfsMode` its first real traffic. **Deleted 2026-09-04**: zero external importers of the class by name anywhere (only a doc-comment mention in `Et2VfsMode.ts` itself, which already claims full port parity including sticky-bit handling) - now that the bare-tag rewrite is unconditional, nothing keeps the legacy class alive. |
| `vfs-upload` | *(deleted, no `.d.ts`)* | Yes (`et2-vfs-upload`) | 1a-generated | Was: `et2_vfsUpload extends et2_file` (legacy), real impl. **2026-09-04**: `_addFile()`'s own internal `et2_createWidget('vfs', ...)` call (a real, easy-to-miss programmatic dependency on the now-deleted `vfs` type) had to be fixed to `'vfs-path'` when `vfs` was deleted - same class of bug as the button/buttononly `et2_createWidget()` call sites. **Deleted 2026-09-04**: zero external importers of the legacy class by name anywhere; `Et2VfsUpload extends Et2File` (`Et2Vfs/Et2VfsUpload.ts`, 169 lines, already tested) is a full, independent replacement - actually *more* feature-complete than legacy (adds overwrite/rename/ask conflict-resolution UI legacy never had). Deleting this class removed the last `extends et2_file` anywhere in the codebase, which is what freed `et2_widget_file.ts`/`file` too (see above) - `et2_widget_vfs.ts` itself is now gone entirely, since nothing else in it (`et2_vfsName`/`et2_vfsMime`/`et2_vfsUid`/`et2_vfsGid` were all already pure `@deprecated` type re-exports with zero external importers) needed to stay. |
| `checkbox` | `legacy-shims/et2_widget_checkbox.d.ts` (generated) | Yes (`et2-checkbox`) | 1a-generated | Was: entire file `class et2_checkbox extends Et2Checkbox {}`, marked `@deprecated`. |
| `date`, `date_ro`, `date_duration`, `date_duration_ro`, `date_range` | `legacy-shims/et2_widget_date.d.ts` (generated) | Yes (`et2-date`, `et2-date_ro`, `et2-date-duration`, `et2-date-duration_ro`, `et2-date-range`) | 1a-generated | Was: trivial `@deprecated` subclasses of `Et2Date/*`. |
| `dialog`, `legacy_dialog` | `et2_widget_dialog.ts` | Yes (`et2-dialog`, `legacy-dialog`) | 1a-shim | File's own doc comment: "Just a stub that wraps Et2Dialog"; only compat glue remains. Kept as a real file — has actual behaviour (custom constructor, attribute-registry generation, its own `customElements.define`), not a bare re-export. |
| `diff` | `legacy-shims/et2_widget_diff.d.ts` (generated) | Yes (`et2-diff`) | 1a-generated | Was: entire file `class et2_diff extends Et2Diff {}`. |
| `—` (no `et2_register_widget` call) | `legacy-shims/et2_widget_htmlarea.d.ts` (generated) | Yes (`et2-htmlarea`) | 1a-generated | Was: `class et2_htmlarea extends Et2HtmlArea {}`. |
| `—` (no `et2_register_widget` call) | `legacy-shims/et2_widget_image.d.ts` (generated) | Yes (`et2-image`, `et2-appicon`, `et2-avatar`, `et2-lavatar`) | 1a-generated | Was: pure `@deprecated` type re-exports to `Et2Image`, `Et2AppIcon`, `Et2Avatar`, `Et2LAvatar`. |
| `—` (no `et2_register_widget` call) | `legacy-shims/et2_widget_link.d.ts` (generated) | Yes (`et2-link`, `et2-link-to`, `et2-link-apps`, `et2-link-entry`, `et2-link-entry_ro`, `et2-link-string`) | 1a-generated | Was: pure `@deprecated` type re-exports to the `Et2Link/*` family. |
| `—` (type alias, no `et2_register_widget` call) | `legacy-shims/et2_widget_selectAccount.d.ts` (generated) | Yes (`et2-select-account`, `et2-select-account_ro`) | 1a-generated | Was: pure `@deprecated` type re-exports. |
| `—` (no `et2_register_widget` call) | `legacy-shims/et2_widget_selectbox.d.ts` (generated) | Yes (`et2-select`, `et2-select_ro`) | 1a-generated | Was: `class et2_selectbox extends Et2Select {}` + a type re-export for the readonly variant. |
| `—` (type alias, no `et2_register_widget` call) | `legacy-shims/et2_widget_tabs.d.ts` (generated) | Yes (`et2-tabbox`, `et2-tab`, `et2-tab-panel`) | 1a-generated | Was: pure `@deprecated` type re-export. |
| `—` (type aliases, no `et2_register_widget` call) | `legacy-shims/et2_widget_taglist.d.ts` (generated) | Yes (`et2-select`, `et2-select-account`, `et2-email-tag`, `et2-category-tag`, `et2-thumbnail-tag`, `et2-select-state`) | 1a-generated | Was: 6 pure `@deprecated` type re-exports (account/email/category/thumbnail/state taglist variants). |
| `—` (no `et2_register_widget` call) | `legacy-shims/et2_widget_template.d.ts` (generated) | Yes (`et2-template`) | 1a-generated | Was: `class et2_template extends Et2Template {}`, empty body. |

### Nextmatch / customfields family

The legacy nextmatch was removed 2026-12-10 (a2e781df0c "Api: remove the legacy nextmatch widget, its
dataview stack and the legacy=\"true\" opt-out"). `api/etemplate.php`'s `convertNextmatch()` turns every
`<nextmatch>` into `<et2-nextmatch>` (a `legacy="true"` is now just dropped), so none of these legacy
type names is registered any more.

| Widget type(s) | File(s) | Webcomponent exists? | State | Notes / evidence |
|---|---|---|---|---|
| `nextmatch` | `et2_extension_nextmatch.ts` (now a compatibility stub) | Yes (`et2-nextmatch`) | 1a-generated | `Et2Nextmatch` (Et2Datagrid/Et2RowProvider/Et2NextmatchDataProvider/Et2NextmatchActionController) is the only implementation. The file is kept as a hand-written stub, not a generated shim: `et2_nextmatch.ADD`/`UPDATE`/... refresh constants plus an `et2_nextmatch` type alias of `Et2Nextmatch`, so external apps that import it still build. Nothing creates an `et2_nextmatch`. |
| `nextmatch-header`, `nextmatch-sortheader`, `nextmatch-customfields` | *(deleted with the legacy nextmatch)* | Yes (`et2-nextmatch-header`, `et2-nextmatch-sortheader`, `et2-nextmatch-header-customfields`) | 1a-generated | Headers now talk to the list only through their sort/filter events; `setNextmatch()` and the `et2_INextmatchHeader`/`-Sortable` interfaces are gone. |
| `customfields`, `customfields-list`, `customfields-filters` | *(deleted: `et2_extension_customfields.ts`)* | Yes (`et2-customfields`, `et2-customfields-list`, `et2-customfields-filters`) | 1a-generated | Converted 2026-09-17 (960eaac439), when the type names stopped being registered; the file survived only as the base class of the legacy `et2_nextmatch_customfields` and was deleted with it. Bare tags are rewritten by `ADD_ET2_PREFIX_REGEXP`. |
| `nextmatch_header_bar` | *(deleted with the legacy nextmatch)* | No (absorbed) | 1a-generated | Never had its own webcomponent; its job is part of `Et2Nextmatch`'s own layout. |
| `—` (no `et2_register_widget` call) | `et2_extension_nextmatch_actions.js` | n/a | n/a-infrastructure (shared) | Compatibility stub since 2026-12-10: the old globals (`nm_action`, `fetchAll`, `nm_open_popup`, `nm_submit_popup`, ...) hand over to `Et2Nextmatch`, for external apps and templates. Our code only uses `nm_open_popup()`, from `Et2NextmatchActionController`, for box popups. |

---

## Removed as unused (no conversion needed)

Checked 2026-12-10 against every `.xet` (incl. gitignored app repos, excluding `*.old.xet`), every
`et2_createWidget()`/class import, the `api/etemplate.php` rewrites and the customfield widget
mapper. Templates customised on a customer system under the VFS `/etemplates` mount can't be
checked from the repo.

| Type | Removed | Why it was unused |
|---|---|---|
| `itempicker` | `et2_widget_itempicker.ts`, `et2_extension_itempicker_actions.ts` (038f2ad93d) | Its only template, Filemanager's merge tab, had been hidden since 2013. |
| `radiogroup` | `et2_radioGroup` class in `et2_widget_radiobox.ts` | No template uses `<radiogroup>`; its only creator was the legacy customfields widget, whose types are no longer registered (radio customfields now map to `et2-select`). `radio`/`radio_ro` stay. |
| `details` | `et2_details` class in `et2_widget_box.ts` | `api/etemplate.php` rewrites every `<details>` to `<et2-details>`, and nothing created it programmatically. The `.et2_details` CSS rules were left alone. |
| `ajax_select`, `ajax_select_ro` | `et2_widget_ajaxSelect.ts`, server `AjaxSelect.php` (7699202ec9; records dadec99) | No template or code created it. The only route in was the "Search" custom-field type, which had no source for its options and hadn't been offered by the generic custom-field admin since 23.1.20240905; Records' "Search" field type was removed along with it. |

**Unused in the repo but deliberately kept** (decided 2026-12-10): `barcode` (paid-for feature; converted
to `et2-barcode` 2026-12-17), and `entry`/`contact-*`/`*-value` (used by customer template customisations;
converted to `Et2Entry` 2026-12-17).

---

## `old-box` auto-repeat — a real feature gap, not just an unconverted template

Checked 2026-09-03 whether `Et2Box`/`Et2HBox`/`Et2VBox` (`Layout/Et2Box/Et2Box.ts`) have any
equivalent to `et2_box`'s `type="old-box"` auto-repeat feature, before considering `box`/`hbox`
for the same generated-shim treatment as the 1a batch. They don't, confirmed at two levels:

- **`Et2Box.ts` itself**: a plain `<slot>`-based flex wrapper. No `loadFromXML` override, no
  array-manager awareness, no repeat/loop logic of any kind.
- **The base `Et2Widget.loadFromXML()`** (`Et2Widget/Et2Widget.ts:932`, what `et2-box`/`et2-vbox`
  and plain `box`/`vbox` all actually run) - a plain linear loop that creates each child element
  exactly once. No `$`-in-id detection, no array-manager row-switching.

So the mechanism (`et2_widget_box.ts:56-125`) only exists inside `et2_box`'s own
`type === "old-box"` special case: the *last* direct child whose `id` contains `$` **and** whose
tag is `box`/`grid`/`et2-box`/a registered custom element is treated as a repeat template — for
every remaining content-array row beyond the widget's other static children, every array manager's
"current row" is pointed at that index and a fresh copy of the template child is instantiated.
Converting `old-box` to `et2-box` without this would not degrade gracefully - the templated child
would render **once**, with a literal unexpanded `${row}`-style id and no row data, silently
dropping the rest of the list.

**Where it's genuinely used** (the *only* thing keeping `et2_widget_box.ts` alive - `box`/`vbox`
themselves are preprocessor-rewritten everywhere else):

| Template | Repeated child |
|---|---|
| `home/templates/default/index.xet` (`id="portlets"`) | `<et2-portlet id="$row_cont[id]" .../>` — the home page's portlet list. Source has its own comment: `<!-- Box wrapper needed to get box to auto-repeat -->`. |
| `api/templates/default/show_replacements.xet` (3x: `placeholders`, `common`, `user`) | Now `<et2-box id="${row}"><et2-template template="..."></et2-template></et2-box>` — one repeat group per placeholder category. Was still `<box id="${row}">` (and the file still had `<overlay legacy="true">`) as of this section being written; both were dropped the same day, live-verified via addressbook's "Show replacements" dialog before and after - see the `api/etemplate.php` preprocessor note above. Confirms the repeat mechanism doesn't care whether the repeated child ends up a legacy `et2_box` or a real `Et2Box` instance. |
| `stylite/templates/default/link_search.search.xet` (`id="apps"`) | `<et2-box id="${row}"><template id="@app" .../></et2-box>` — one box per app in the link-search dialog. |

`timesheet/templates/default/timer.xet`'s two `old-box` usages (`specific_timer`, `overall_timer`)
are self-closing with no children at all - they use `old-box` as a plain leaf widget, unrelated to
auto-repeat.

**Likely correct migration path** (not attempted - real template-redesign work, left as a future
project): this framework's actual modern answer to "repeat N widgets from content-array data" is
`<grid>` (native per-row content-array iteration) or `<et2-nextmatch>`/`<et2-datagrid>` for richer
cases, not `<box>`. `old-box`'s auto-repeat looks like a lightweight workaround for cases where a
full `<grid>` felt like overkill. Adding repeat support to `Et2Box` itself would mean baking this
legacy, array-manager-specific mechanism into a generic layout primitive - the more likely fix is
converting these three templates' repeat groups to use `<grid>` (or equivalent) instead.

---

## App-specific widgets

Apps do define their own webcomponents next to their legacy widgets (as of 2026-12-11: 12 in
`smallpart/js`, 5 `et2-portlet-*` in `home/js`, 3 in `calendar/js`, 1 in `projectmanager/js`;
none in `kanban`; the calendar's view components since then), and some of them replace a legacy
type below: `et2-smallpart-comment`, `projectmanager-gantt` and the calendar's views.
For the rest, neither an app webcomponent nor a shared `Et2*` one has absorbed the type.

| Widget type(s) | File(s) | Webcomponent exists? | State | Notes / evidence |
|---|---|---|---|---|
| `calendar-daycol`, `calendar-timegrid` | *(deleted)* | Yes (`calendar-daycol`, `calendar-timegrid`, `calendar/js/CalendarDayColumn/`, `calendar/js/CalendarTimegrid/`) | 1a-generated | Lit components of the same tags. No template uses them: `view.xet` uses `calendar-stack` (`calendar/js/CalendarStack/`), which makes one time grid per row, each with its day columns. |
| `calendar-event` | *(deleted)* | Yes (`calendar-event`, `calendar/js/CalendarEvent/CalendarEvent.ts`) | 1a-generated | Lit component of the same tag, created by the views. |
| `calendar-planner`, `calendar-planner_row` | *(deleted)* | Yes (`calendar/js/CalendarPlanner/CalendarPlanner.ts`, `calendar/js/CalendarPlannerRow/CalendarPlannerRow.ts`) | 1a-generated | Lit components of the same tags; `planner.xet` uses `calendar-planner`, which makes its rows. |
| `kanban-board` | `kanban/js/et2_widget_kanban_board.ts` | No | 2-not-migrated | No matching tag. |
| `kanban-card` | `kanban/js/et2_widget_kanban_card.ts` | No | 2-not-migrated | No matching tag. |
| `gantt`, `projectmanager-gantt` | *(deleted, no `.d.ts`)* | Yes (`projectmanager-gantt`, `projectmanager/js/Et2Gantt/Et2Gantt.ts`) | 1a-generated | Was: legacy impl wrapping `dhtmlx-gantt` 6.3.7 with jQuery. Replaced 2026-12-11 by `Et2Gantt` (projectmanager 38a9a1e, stylite ade4660); the chart still renders in light DOM through the library's global `gantt` object. `gantt.xet` is the only template and uses the new tag; bare `gantt` is gone. |
| `smallpart-cl-measurement-L` | `smallpart/js/et2_widget_cl_measurement_L.ts` | No | 2-not-migrated | No matching tag. |
| `smallpart-color-radiobox` | `smallpart/js/et2_widget_color_radiobox.ts` | No | 2-not-migrated | No matching tag. |
| `smallpart-comment` | `smallpart/js/et2_widget_comment.ts` | Yes (`et2-smallpart-comment`, `smallpart/js/SmallPartComment.ts`) | 1c-orphaned | The legacy file still registers `smallpart-comment`, but no live template uses that tag (`student.index.xet`/`comment.rows.xet` use `et2-smallpart-comment`) and no code creates it or imports the class. |
| `smallpart-videobar` | `smallpart/js/et2_widget_videobar.ts` | No | 2-not-migrated | No matching tag (`multi-video` custom element is an unrelated video-conferencing element, not a widget-type replacement). |
| `smallpart-videooverlay` | `smallpart/js/et2_widget_videooverlay.ts` | No | 2-not-migrated | No matching tag. |
| `smallpart-videooverlay-slider-controller` | `smallpart/js/et2_widget_videooverlay_slider_controller.ts` | No | 2-not-migrated | No matching tag. |
| `—` (no `et2_register_widget` call) | `smallpart/js/et2_videooverlay_interface.ts` | n/a | n/a-infrastructure | Defines `OverlayElement`/`PlayerMode` types and the `et2_IOverlayElement` interface. Still imported by `et2_widget_videooverlay.ts`, `et2_widget_videooverlay_slider_controller.ts`, and all of `smallpart/js/overlay_plugins/*`. |

`stylite/docker/{src,dist}/kanban/js/et2_widget_kanban_board.ts` and `et2_widget_kanban_card.ts`
are byte-identical mirrors of `kanban/js/*` (build/vendor copies) — not separate widgets.

---

## Framework infrastructure (not itemized as widgets)

These files are the base architecture every legacy widget above still extends, or the low-level
grid-rendering engine legacy nextmatch is built on. They are not "a widget type" on their own, so
they aren't given 1a/1b/1c/2 states, but they cannot be removed until **all** legacy widgets that
depend on them (i.e. everything marked 1b/1c/2 above) are gone:

- **`et2_core_widget.ts`, `et2_core_baseWidget.ts`, `et2_core_DOMWidget.ts`,
  `et2_core_inputWidget.ts`, `et2_core_valueWidget.ts`, `et2_core_editableWidget.ts`,
  `et2_core_arrayMgr.ts`, `et2_core_common.ts`, `et2_core_inheritance.ts`,
  `et2_core_interfaces.ts`, `et2_core_legacyJSFunctions.ts`,
  `et2_core_phpExpressionCompiler.ts`, `et2_core_xml.ts`** — base classes / template-parsing
  infrastructure for the whole legacy widget tree.
- **`et2_dataview*.ts`** (13 files, the legacy nextmatch/grid rendering engine) — deleted
  2026-12-10 with the legacy nextmatch (a2e781df0c). The webcomponent-side files that still imported
  parts of it (`Et2Datagrid`, `Et2NextmatchActionController`) were moved off it in the same change.

---

## Summary

| State | Count (rows) |
|---|---|
| 1a — shim | 1 |
| 1a — generated | 43 |
| 1b — kept for a dependent | 0 |
| 1c — orphaned legacy | 2 |
| 2 — not yet migrated | 17 |
| n/a — infrastructure | 4 |

Rows count distinct widget-type groupings, not files (a few files register several types with
different states, e.g. `et2_widget_html.ts`, `et2_widget_number.ts`, `et2_widget_vfs.ts`).

**Reading the numbers:** roughly a third of catalogued legacy widget types (`radio`,
`grid`, `video`, plus the calendar/kanban/
projectmanager app-specific set and all smallpart widgets except the comment) still have **no**
webcomponent at all. The 1c group is down to
`box`/`old-box` (kept alive by `old-box`'s auto-repeat, see below) and smallpart's `smallpart-comment`.
Unused-but-kept by decision: the `entry`/`*-value` family and `barcode` (see "Removed as unused"), both
converted.

---

## Deleted `et2_widget_*.ts` files (search landed you here for a reason)

If you searched for one of these filenames and found no file - it's not missing, it was
deliberately deleted as part of the "1a — generated" cleanup (2026-09-03). It still "exists" at
build/type-check/test time:

- **`rollup.config.mjs`** synthesizes the trivial `class et2_X extends Et2Y {}` re-export on the fly
  via [`rollup-legacy-widget-shim.mjs`](./rollup-legacy-widget-shim.mjs)'s `SHIM_MANIFEST`, for any
  real code that still imports the old name (`api/js/etemplate/et2_extension_nextmatch.ts`,
  `filemanager/js/filemanager.ts`, `calendar/js/app.ts`, etc.).
- **`web-test-runner.config.mjs`** does the same for browser tests, via
  [`webtest-legacy-widget-shim.mjs`](./webtest-legacy-widget-shim.mjs) (same manifest, different
  plugin API - a dev-server `resolveImport`/`serve` hook instead of rollup's `resolveId`/`load`).
- A same-named **`.d.ts` file** under [`legacy-shims/`](./legacy-shims/) (a real file, still on
  disk) gives `tsc`/IDEs a real declaration to resolve - every real consumer's import path was
  updated to `.../legacy-shims/et2_widget_checkbox` etc. so it still type-checks. The `.d.ts`
  itself re-exports from the real webcomponent using a `../` prefix, since it now lives one
  directory deeper than the widget it replaces.

`et2_widget_toolbar.ts` and `et2_widget_portlet.ts` (and later `et2_widget_historylog.ts` and `et2_widget_description.ts`) are the
exceptions: nothing ever imported those classes by name (only `etemplate2.ts`'s bulk `import './et2_widget_toolbar'` side-effect
line, now deleted along with the file), so they needed no manifest entry, no shim, and no `.d.ts` -
they're just gone, with `Et2Toolbar`/`Et2Portlet` staying registered via their own real, unrelated
importers (`etemplate2.ts` directly imports `Et2Toolbar`; `home/js/Et2Portlet*.ts` import
`Et2Portlet`).

| Deleted file | Legacy type(s) it provided | Replaced by |
|---|---|---|
| `et2_widget_button.ts` | `button`, `buttononly`, `old-button`, `old-buttononly` | `Et2Button` (`Et2Button/Et2Button.ts`) |
| `et2_widget_checkbox.ts` | `checkbox` | `Et2Checkbox` (`Et2Checkbox/Et2Checkbox.ts`) |
| `et2_widget_date.ts` | `date`, `date_ro`, `date_duration`, `date_duration_ro`, `date_range` | `Et2Date/*` |
| `et2_widget_file.ts` | `file` | `Et2File` (`Et2File/Et2File.ts`) |
| `et2_widget_diff.ts` | `diff` | `Et2Diff` (`Et2Diff/Et2Diff.ts`) |
| `et2_widget_historylog.ts` | `historylog` | `Et2Historylog` (`Et2Historylog/Et2Historylog.ts`) |
| `et2_widget_ajaxSelect.ts` | `ajax_select`, `ajax_select_ro` | nothing - removed as unused (custom fields of type "Search" went with it) |
| `et2_extension_customfields.ts` | (base class only since 2026-09-17) | `Et2Customfields` family (`Et2Customfields/*.ts`) |
| `et2_extension_itempicker_actions.ts` | (helper, no widget) | nothing - removed with `itempicker` |
| `et2_extension_nextmatch_controller.ts`, `et2_extension_nextmatch_rowProvider.ts`, `et2_dataview*.ts` | (legacy nextmatch internals) | `Et2Datagrid`/`Et2RowProvider`/`Et2NextmatchDataProvider` |
| `et2_widget_audio.ts` | `audio` | `Et2Audio` (`Et2Audio/Et2Audio.ts`) |
| `et2_widget_barcode.ts` | `barcode` | `Et2Barcode` (`Et2Barcode/Et2Barcode.ts`) |
| `et2_widget_entry.ts` | `entry`, `contact-value`, `contact-account`, `contact-template`, `infolog-value`, `tracker-value`, `records-value` | `Et2Entry` (`Et2Entry/Et2Entry.ts`) |
| `et2_widget_script.ts` | `script` | `Et2Script` (`Et2Script/Et2Script.ts`) |
| `et2_widget_placeholder.ts` | `placeholder-select`, `placeholder-snippet` | `Et2PlaceholderSelect`, `Et2PlaceholderSnippet` (`Et2Placeholder/`) |
| `et2_widget_description.ts` | (base class only, no `et2_register_widget`) | `Et2Description` (`Et2Description/Et2Description.ts`); its last user, the app label in Kanban's board editor, switched to `et2-description` 2026-12-17 |
| `calendar/js/et2_widget_view.ts`, `et2_widget_timegrid.ts`, `et2_widget_daycol.ts`, `et2_widget_event.ts`, `et2_widget_planner.ts`, `et2_widget_planner_row.ts` | `calendar-timegrid`, `calendar-daycol`, `calendar-event`, `calendar-planner`, `calendar-planner_row` (and their base class `et2_calendar_view`) | Lit components of the same tags, plus `calendar-stack`; the views (`calendar-stack`, `calendar-timegrid`, `calendar-planner`) share the base `CalendarView` (`calendar/js/CalendarView/`); see `calendar/js/README.md` |
| `et2_widget_countdown.ts` | `countdown` | `Et2Countdown` (`Et2Countdown/Et2Countdown.ts`) |
| `et2_widget_hbox.ts` | `hbox`, `old-hbox` | `Et2HBox` (`Layout/Et2Box/Et2Box.ts`) |
| `et2_widget_html.ts` | `html`, `htmlarea_ro` | `Et2Html` (`Et2Html/Et2Html.ts`, new webcomponent) |
| `et2_widget_htmlarea.ts` | (subclass only, no `et2_register_widget`) | `Et2HtmlArea` (`Et2HtmlArea/Et2HtmlArea.ts`) |
| `et2_widget_hrule.ts` | `hrule` | `Et2Hrule` (`Et2Hrule/Et2Hrule.ts`) |
| `et2_widget_iframe.ts` | `iframe` | `Et2Iframe` (`Et2Iframe/Et2Iframe.ts`) |
| `et2_widget_image.ts` | (type re-exports only) | `Et2Image`, `Et2AppIcon`, `Et2Avatar`, `Et2LAvatar` |
| `et2_widget_link.ts` | (type re-exports + `et2_link_list` class) | `Et2Link/*` family |
| `et2_widget_itempicker.ts` | `itempicker` | nothing - removed as unused |
| `et2_widget_number.ts` | `int`, `integer`, `float`, `old-int`, `int_ro`, `integer_ro`, `float_ro` | `Et2Number`, `Et2NumberReadonly` (`Et2Textbox/Et2Number*.ts`) |
| `et2_widget_progress.ts` | `progress` | `Et2Progress` (`Et2Progress/Et2Progress.ts`) |
| `et2_widget_portlet.ts` | `portlet` | `Et2Portlet` (`Et2Portlet/Et2Portlet.ts`) |
| `et2_widget_selectAccount.ts` | (type re-exports only) | `Et2SelectAccount`, `Et2SelectAccountReadonly` |
| `et2_widget_selectbox.ts` | (subclass + type re-export) | `Et2Select`, `Et2SelectReadonly` |
| `et2_widget_tabs.ts` | (type re-export only) | `Et2Tabs` (`Layout/Et2Tabs/Et2Tabs.ts`) |
| `et2_widget_taglist.ts` | (type re-exports only) | `Et2Select`, `Et2SelectAccount`, `Et2Email`, `Et2SelectCategory`, `Et2SelectThumbnail`, `Et2SelectState` |
| `et2_widget_template.ts` | (subclass only, no `et2_register_widget`) | `Et2Template` (`Et2Template/Et2Template.ts`) |
| `et2_widget_textbox.ts` | `textbox`, `hidden`, `textbox_ro`, `searchbox` | `Et2Textbox`, `Et2Hidden`, `Et2TextboxReadonly`, `Et2Searchbox` (`Et2Textbox/*.ts`) |
| `et2_widget_toolbar.ts` | `toolbar` | `Et2Toolbar` (`Et2Toolbar/Et2Toolbar.ts`) |
| `et2_widget_vfs.ts` | `vfs`, `vfs-size`, `vfs-mode`, `vfs-upload` (plus `vfs-name`/`vfs-mime`/`vfs-uid`/`vfs-gid` type re-exports, no `et2_register_widget`) | `Et2VfsPath` (readonly mode, for `vfs`), `Et2VfsSize`, `Et2VfsMode`, `Et2VfsUpload` (`Et2Vfs/*.ts`) |

`et2_widget_dialog.ts` looks like it should be on this list too, but **isn't** - it stayed a real
file (still 1a-shim, not 1a-generated) because it has actual behaviour beyond a bare re-export
(custom constructor, attribute-registry generation, its own `customElements.define`).

**Checked 2026-09-03 who still needs it:** no core/default app does any more. `policy`,
`addressbook` and `admin` are all already migrated to `Et2Dialog` directly; `home/js/app.ts`'s
only match was dead code inside a commented-out block. The remaining real (non-type-only)
consumers are all outside the default app set: `smallpart`, `ranking`, `profitbricks` (separate,
gitignored repos - invisible to a plain `grep -r`, see the blind-spot note above) and
`schulmanager` (in-repo but not a default app). This file is now purely a third-party
compatibility shim, not something any app we maintain here still needs.
