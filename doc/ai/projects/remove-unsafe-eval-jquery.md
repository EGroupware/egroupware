# Removing `script-src 'unsafe-eval'` - Trusted Types, innerHTML enforcement, and jQuery

## Goal

Remove `'unsafe-eval'` from `script-src` in `api/src/Header/ContentSecurityPolicy.php` entirely.
`'unsafe-eval'` permits `eval()`/`new Function()` for any string from any caller. Full removal needs
Trusted Types enforcement (`require-trusted-types-for 'script'`), which also gates every
`innerHTML`/`outerHTML`/`document.write()`/`insertAdjacentHTML()` write app-wide - and that is where
jQuery becomes the blocker.

## Status: Phase 1 done (master and 26), Phase 2 not started

### Phase 1 - eval narrowed to our own call sites (done)

`api/js/jsapi/egw_trusted_types.ts` exports `trustedScript(code)`, a wrapper around the Trusted Types
policy `egw-legacy-eval` (identity passthrough in browsers without Trusted Types). Every first-party
`new Function()` call goes through it - currently 6 sites:

1. `api/js/etemplate/et2_core_legacyJSFunctions.ts` - legacy onchange/onclick attribute compiler
2. `api/js/etemplate/et2_widget_script.ts` - the `<script>` customisation widget
3. `api/js/jsapi/egw_json.ts` - the JSON-response "script" plugin
4. `api/js/jsapi/egw_open.ts` - `open_link()`'s `javascript:` href handling
5-6. `notifications/js/app.ts` - two action-execution call sites

There is no other first-party `eval()`/`new Function()`. Any new one must go through `trustedScript()`.

The CSP's `script-src` carries `'unsafe-eval'` and `'trusted-types-eval'` side by side: browsers
without Trusted Types fall back to `'unsafe-eval'`, browsers with it block any unwrapped eval. A
`trusted-types` policy-name allowlist is declared: `egw-legacy-eval`, `lit-html`, `dompurify`,
`'allow-duplicates'` (lit-html and DOMPurify create their own named policies on load, and the
multi-bundle structure runs lit-html's `createPolicy('lit-html', ...)` more than once per document).

**`require-trusted-types-for 'script'` - the directive that actually enforces anything - is NOT
enabled.** Enabling it breaks jQuery's internal `innerHTML` writes and `offline.min.js`
(`TypeError: ... This document requires 'TrustedHTML' assignment`).

### Phase 2 - enable enforcement (`require-trusted-types-for 'script'`) - not started

Enforcement requires a `TrustedHTML` object, not a plain string, at every DOM-XSS sink, including
third-party code. Current first-party sinks (excluding tests, vendor, node_modules):

#### `innerHTML =` / `+=` - 23 sites

**Static / developer-controlled markup** - rewrite to `textContent`/`createElement()`/Lit templates,
or cover with a passthrough policy:

- `calendar/js/et2_widget_planner.ts:1861`, `calendar/js/et2_widget_timegrid.ts:462,466` - drag-n-drop
  time counters
- `aiassistant/js/app.ts:356,821,844` - typing dots, AI button, menu items
- `mail/js/app.ts:10326` - attachments block title

**User/attacker-influenceable content** - pre-existing XSS exposure independent of CSP; needs real
sanitizing (DOMPurify is bundled, see `notifications/js/app.ts` `sanitizeMessage()` for the pattern):

- `aiassistant/js/app.ts:197,210,254,278,281` - AI/tool output
- `schulmanager/js/app.ts:266,267,1001` - server row data
- `admin/js/app.ts:560` - server-rendered container content
- `api/js/jsapi/egw_open.ts:894` - parsed popup response
- `api/js/etemplate/Et2Ai/Et2Ai.ts:679` - template string
- `api/js/etemplate/Layout/Et2AppBox/Et2AppBox.ts:254`, `kdots/js/EgwFrameworkApp.ts:426` - loaded
  app/template HTML
- `mail/js/jmap.ts:6497` - email HTML parsed into an inert `<template>` to strip external content
- `mail/js/compose.ts:3118` - compose body rewritten after signature stripping

**Already sanitized:** `notifications/js/app.ts:125` (DOMPurify; still a raw-string sink, needs a
`TrustedHTML` once enforced).

#### Other sinks

- `document.write()`: `mail/js/app.ts:6757,6812` (print-preview popups, escaped), `api/js/jsapi/egw_json.ts:1161`
- `insertAdjacentHTML()`: `mail/js/app.ts:4731`, `api/js/jsapi/egw_tooltip.ts:343`,
  `collabora/js/app.ts:542`
- `.outerHTML =`: none

#### jQuery `.html()` - 7 call sites

All in the calendar et2 widgets: `calendar/js/et2_widget_event.ts` (4), `et2_widget_daycol.ts`,
`et2_widget_planner.ts`, `et2_widget_timegrid.ts`. Content is mostly static
date/time labels, but the `innerHTML` write happens inside jQuery, so the string cannot be wrapped at
the call site.

#### jQuery and `offline.min.js` - not fixable at our call sites

jQuery's internals and `api/js/offline/offline.min.js` are third-party. Under enforcement they only
keep working with a specially-named **`'default'`** Trusted Types policy, which the browser invokes for
any unwrapped sink write.

**That `'default'` policy must implement only `createHTML()`, never `createScript()`** - a default
`createScript()` would auto-wrap any string passed to `eval()`/`new Function()` and undo Phase 1.

A bare `'default'` `createHTML()` passthrough (~10 lines) would unblock enforcement mechanically but
adds almost no hardening for the sites it covers. Doing it properly also means sanitizing the
user-influenceable sites above.

#### jQuery version

jQuery is **1.12.4** (`bower-asset/jquery` `^1.12.4` in `composer.json`). jQuery 4.0 is
Trusted-Types-aware, but 1.12 -> 4.0 drops APIs this codebase still uses (`.bind()`/`.unbind()`/
`.delegate()`, `jQuery.parseJSON`, AJAX/deferred changes). **Not an option** - it conflicts with the
direction of removing jQuery rather than investing in it (see `jquery-removal-inventory.md`).

## The real long-term fix: jQuery stops being loaded by default

jQuery is not a separate `<script>`: `api/js/jsapi/egw_modules.js` imports
`api/js/jquery/jquery.noconflict.js` into the core bundle loaded on every page, because Tier 1 of
`jquery-removal-inventory.md` (the et2 widget core, and the calendar et2 widgets -
`et2_widget_view/planner/planner_row/daycol/timegrid/event.ts`) still depends on it synchronously.
That is why a `'default'` policy currently has to cover jQuery at all.

Once Tier 1 is off jQuery, jQuery no longer needs to load on every page. Then:

- Enforcement no longer needs to account for jQuery's internals - only what a given page loads.
- The same precondition unblocks the inventory's "lazy-load `jQuery` proxy" idea.
- `offline.min.js` remains the one third-party exception needing a narrow accommodation (or
  replacement/removal - not investigated).

So Phase 2 is blocked on Tier 1 of the jQuery removal. Until then, a `'default'` `createHTML()`-only
policy is the pragmatic interim path if enforcement is wanted sooner.

## See also

- `jquery-removal-inventory.md` - Tier 1-4 jQuery usage inventory; Tier 1 blocks Phase 2.
- `jsapi-modernization.md` - why jQuery removal in `api/js/etemplate`/`api/js/jsapi` was postponed.
- `doc/ai/modernization.md` - standing rules: no new jQuery, no new raw-string HTML sinks.
