# Session handling: non-blocking sessions + Redis Sentinel migration

## Status: Phase 1 done and pushed (2026-08-24/25), plus a same-class bug found and fixed 2026-08-26 (see "Phase 1 follow-up fix" below). Phase 2 (Redis Sentinel session backend): design complete; both sides written and tested against local Redis (2026-08-25) - `swoolepush`'s multi-backend dispatcher + `Session\Redis` backend (its own separate repo), and the main app's `Api\Session\Redis` write-side handler + `Cache.php`'s real-time-patch wiring. **Live-verified 2026-08-25 against ralf's real dev install** (`boulder.egroupware.org`, temporarily wired via `header.inc.php`) - a real login + follow-up request round-trip works end-to-end through the new handler. **Ralf ran it all day 2026-08-26 on his dev box with zero issues found.** A real local Redis Sentinel cluster (master+replica+3 sentinels) was built and verified end-to-end 2026-08-26, including a live failover - see "Local Sentinel cluster" below. Nothing committed anywhere yet - ralf asked to hold until fully done.

Ralf asked to (1) stop PHP's default session-file locking from serializing concurrent AJAX
requests from the same browser tab, (2) understand why a 2022 attempt at this broke Collabora
editing, and (3) migrate SaaS hosting's session backend from 2x memcached to the new Redis
Sentinel cluster, to survive K8s node reboots and (if feasible) support partial-field writes
instead of full-document rewrites. Phase 1 covers (1)+(2) for the existing file/memcached-native
backends; Phase 2 covers (3), and turned out to unlock a cleaner solution to (1) as well, for
Redis-backed installs specifically.

## Phase 1 (done, commits `c5eb6b9cc1`, `0cec64f766`, `cc2a706581`, `7f428a4ea0`)

- `json.php` now closes the session right after `header.inc.php`'s bootstrap (`verify_session()`
  included) instead of holding it for the whole request - concurrent AJAX requests from one
  browser tab no longer serialize behind each other's full duration.
- Root cause of the 2022 Collabora breakage (`fe4d0dbbe3`, reverted 3 days later by
  `49ac54b365`): `Session::update_dla()` wrote the timeout timestamp raw into `$_SESSION`,
  bypassing that attempt's write-tracking buffer entirely, because `read_and_close` closed the
  session *before* `verify()`/`update_dla()` even ran - so the timeout stopped advancing and
  `verify()`'s own timeout check eventually killed the session mid-edit. Fixed this time by
  closing *after* full bootstrap completes instead of via `read_and_close` mode, so
  `update_dla()`'s write always happens on a normally-open session - no special-casing needed.
  A dropped `ini_set('session.use_cookies', 0)` (WOPI's cookie-less session reattachment) was
  the second, unrelated 2022 regression; already back in `Session::init_handler()` today, pinned
  by `SessionInitHandlerTest.php`.
- `Api\Cache::setSession()`/`getSession()`/`unsetSession()` buffer writes made while the session
  is closed (`Cache::$closed_session_writes`), replayed by `Cache::flush_session_writes()`
  (registered via `Egw::on_shutdown()`, runs in the "session"-named shutdown-callback pass). The
  deprecated by-reference `getSession()` pattern still works via a snapshot-diff closure for
  third-party/uninverted call sites; new code should read once and call `setSession()` explicitly.

### Phase 1 follow-up fix: `flush_session_writes()` was silently dropping writes for json.php requests

Found live 2026-08-26 via production error-log spam
(`Cache::flush_session_writes() headers already sent, can NOT reopen session to write: ...`).
**My first fix (`5b49bcd89f`) was ineffective** - I diagnosed the `headers_sent()` bail-out as too
narrow (assuming headers are only ever sent early via the rare
`importexport_import_ui::feedback()`'s explicit `fastcgi_finish_request()`), and "fixed" it by
dropping the bail-out and disabling `session.use_cookies`/`session_cache_limiter()` before
reopening. That does nothing: **PHP's `session_start()` unconditionally refuses to (re)start a
session once headers/output have already been sent, full stop, regardless of `use_cookies`.**
Worse, removing the bail-out also removed its `error_log()` call, so the exact same data loss
continued afterward with no diagnostic trace at all.

**The real bug**, found and correctly fixed by Nathan the same day (`3208b8528d`):
`Egw::__destruct()` called `Json\Response::sendResult()` (which flushes real output) *before*
running the "session"-named shutdown callbacks, including `flush_session_writes()`. So for
essentially every json.php AJAX request with any buffered write - not just the narrow
`feedback()` case - the session was already un-reopenable by the time the flush callback ran.
The actual fix reorders `Egw::__destruct()` to run "session"-named shutdown callbacks *before*
`Json\Response::sendResult()`, so `flush_session_writes()` now genuinely runs pre-headers-sent for
the normal case. The `use_cookies`/`cache_limiter` disabling from my attempt stayed in as
defense-in-depth for the one case that *does* need a real post-flush reopen
(`importexport_import_ui::feedback()`'s pattern).

Lesson for future edits here: I had documented (including in `json.php`'s own comment) that the
shutdown-callback pass runs "right before the response is flushed to the client" without ever
tracing the actual call order in `Egw::__destruct()` to confirm it - pre-*session-close* and
pre-*response-send* are two different points in that sequence, and conflating them is exactly
what caused this. Verify against the real code, not a prior comment.
- `api/src/loader.php`'s session-cache write (`EGW_INFO_CACHE`/`EGW_OBJECT_CACHE`, previously
  unconditional on every request) is now change-tracked - skipped when nothing changed.
- 8 of the 10 in-repo deprecated-fallback `getSession()` call sites migrated to the explicit
  pattern (`calendar_timezones`, `Auth::check_password_change()`, `mail_zpush::$profileID`,
  `Mail\Imap::$supports_keywords`, `Mail\Imap\Jmap`'s 3 properties). `Accounts::$cache` stays on
  the fallback deliberately - see "Deferred: Accounts.php" below.
- Live-verified against a real Collabora WOPI round-trip and a reproducible concurrency test (5
  concurrent `api/avatar.php` requests racing a slow AJAX call): went from non-deterministically
  blocking (~400ms) to consistently <50ms every run.

### Deferred: `Accounts.php`

`Api\Accounts::$cache` was assessed and **deliberately left on the deprecated fallback** -
`self::$use_session_cache = ($backend !== 'sql')`, so the session-binding branch never engages
for the common SQL-backend case (confirmed: even the `ads.test` domain's `account_repository` is
`sql`, `auth_type=ads` only affects login authentication, not account storage/caching - so there
is no real backend available in this dev environment to test the risky branch against at all).
3 real mutation sites (`search()`, `name2id()`, `split_accounts()`) plus 2 reset sites need
handling, and one pre-existing dormant bug (`split_accounts()`'s `isset($cache)` check, which
PHP's reference-to-nonexistent-array-key auto-vivification makes false far more often than the
code seems to intend) would need to be preserved exactly, not "fixed" alongside the migration.
Given all new installs use periodic LDAP/AD->SQL import rather than a live LDAP/ADS/Univention
backend, ralf decided this isn't worth the risk for the payoff (2026-08-25).

## Phase 2: Redis Sentinel session backend - design complete, not implemented

### Why the backend needs custom code on **two** independent surfaces, not one

1. **The main app** (`Api\Session`) - currently 100% `php.ini` config
   (`session.save_handler=files`), zero EGroupware code wraps it.
2. **`swoolepush`** - `swoolepush/src/Session.php` is a small dispatcher
   (`swoolepush/src/Session/Backend.php` interface, `Files.php`/`Memcached.php` implementations)
   that validates a WebSocket handshake's `sessionid` cookie via a lightweight, no-EGroupware-
   bootstrap readonly check (`server.php`'s `'open'` handler: `new SwoolePush\Session($sessionid);
   $session->exists()`), purely from `session.save_handler`. It throws
   `RuntimeException("Not implemented session.save_handler=$handler!")` for anything it doesn't
   recognize - so switching the main app to `redis` would reject every push connection unless
   this dispatcher also learns a `Session\Redis` backend.

Both need Sentinel-aware master discovery and a Redis client; the design below is shared between
them.

### Redis Sentinel is not solvable with the native `session.save_handler=redis`

Confirmed via phpredis GitHub issues/discussions: the built-in redis session handler has **no
Sentinel failover support** - only a fixed host, or a static `failover=` peer list, neither of
which is Sentinel-based master discovery. phpredis does ship a `RedisSentinel` class (since
5.2.0) with `getMasterAddrByName()`/`slaves()`, which is the building block for hand-rolled
discovery - this is what the custom handler uses.

(The chart's dormant `haproxy.enabled: false` option - "Automatically proxies to Redis master" -
would let the *native* handler work unmodified by hiding Sentinel behind a stable endpoint. Not
chosen for the main app, since a custom handler is needed anyway for patch-writes; worth
remembering as a fallback if the custom handler ever proves troublesome.)

### Storage layout: one Redis **Hash** per session, not a JSON document

Key `sess:$sessionid`, one field per `"$app:$location"` (matching
`$_SESSION[EGW_APPSESSION_VAR][$app][$location]`), value = the same PHP-`serialize()`'d blob
already stored today. `Cache::setSession($app, $location, $data)` -> one `HSET` on that key.

Redis 8.8 (the production version, `redis:8.8.0-alpine` per `k8s-farm/stalwart/redis-values.yaml`)
ships the ReJSON module bundled (confirmed live: `MODULE LIST` shows `ReJSON` alongside
`search`/`timeseries`/`bf`/`vectorset` - Redis 8 merged these into core, no separate
"redis-stack" image needed), so a JSON-document design (`JSON.SET key '$.path' value` for
per-field patches) is genuinely available and was tested. **Decided against it**:
- `JSON.SET` on a nested path silently no-ops (`false`, no error) if the parent object doesn't
  exist yet - confirmed live. Since `Cache::setSession()` is called for arbitrary,
  dynamically-first-seen `$app` values, a nested `$.app.location` design would silently drop the
  very first write for any new app key. A flat top-level path (`$["app:location"]`) sidesteps
  this (also confirmed live: works first-try), but at that point it's not using any JSON-specific
  capability - just a JSON object as a hash with extra steps.
- PHP's `serialize()` output isn't guaranteed valid UTF-8 (arbitrary binary), and `json_encode()`
  fails outright on invalid UTF-8 - would need base64 (~33% size overhead) to store existing
  session values safely inside JSON strings. A plain Hash keeps values as opaque bytes, exactly
  like today, zero re-encoding risk.

A Hash gets identical per-field patch semantics with none of that risk. (Minor point in JSON's
favor: `JSON.GET` is more readable for manual ops/debugging than `HGETALL` of serialized blobs -
not enough to outweigh the above.)

### Reads and writes both go through the Sentinel-appointed master - no replica reads

The original research's "read from replicas" stretch goal is **not** part of this design.
Redis's replication is asynchronous, so a replica can lag behind the master by anywhere from
sub-millisecond to much more under load. That's a real correctness risk for this workload
specifically, not theoretical:
- `swoolepush`'s whole job is validating a session **immediately** after it was created (browser
  logs in, opens the WebSocket within moments) - a lagging-replica read would see "session
  doesn't exist" for a session that does, on the master.
- `login.php` already has an existing, deliberate fix for exactly this class of race:
  `login.php:305-306` calls `$GLOBALS['egw']->session->commit_session()` **before**
  `Egw::redirect_link()`, with the comment "committing the session, before redirecting might fix
  race-condition in session creation" - i.e. block until the write is confirmed, *then* respond,
  so the browser's next request (following the redirect) is guaranteed to read a backend that
  already has the data. This only continues to work if (a) the custom handler's `write()` is
  genuinely synchronous/blocking (waits for the master's ack, no pipelining-without-waiting, no
  deferred/background flush) and (b) the next read hits the *same* node the write went to - i.e.
  master-only reads. `register_session()` (login's session-creation code) writes straight to
  `$_SESSION`, not through `Cache::setSession()`, so it's unaffected by the real-time-write
  feature below either way - it's covered end-to-end by the one synchronous `write()` call
  `commit_session()` triggers, same as today.

Given Redis is nowhere near a throughput bottleneck for session traffic the way a full SQL query
load might be, there's little to gain from replica reads and a concrete correctness risk to
avoid. Revisit only with a specific design (e.g. `WAIT` after writes, or only routing
reads-known-to-be-old to replicas) if it's ever actually needed.

### No session locking needed - and why

PHP's native session lock exists to protect exactly one pattern: read the whole document, mutate
in memory, write the whole document back. Two concurrent requests each doing that race to
last-write-wins on the *entire* document, silently erasing each other's unrelated changes -
hence PHP serializing all requests sharing a session via an exclusive lock.

Once every write is a field-scoped `HSET`, that failure mode doesn't exist: two concurrent
requests patching different fields never touch each other's data, however much they overlap in
time. Two requests patching the *same* field just resolve to last-write-wins on that one field -
already how `session_dla` (touched on nearly every authenticated request) implicitly behaves
today, harmlessly. So the custom handler's `open()`/`close()` can be true no-ops with respect to
locking - there's nothing to protect.

Consequence: Phase 1's whole "close early, buffer writes outside `$_SESSION`, reopen and reapply
at shutdown" machinery exists specifically to survive the *native* lock. A Redis-backed session
using this handler never holds that lock in the first place, so it never needs the early-close
dance either. That machinery stays necessary for file-based (default/on-prem) installs - Redis-
backed SaaS installs get a more direct benefit than what Phase 1 built for everyone else.

### Removing locking exposed a latent `update_lastlogin()` race (found+fixed 2026-08-26, not committed)

Removing the native lock isn't free: it was also incidentally serializing something Redis's
no-locking design doesn't. EGroupware creates a **deterministic pseudo-session-id** for *DAV/
eSync Basic-Auth requests (`Session::create()` ~line 630, `md5(user:passwd)`) specifically so
repeated stateless requests with the same credentials share one session instead of creating a
new one each time. Under the old native handler, that shared session id meant concurrent same-
credential *DAV requests were also serialized by the native session-file lock - a side effect,
not a documented guarantee, but real code depended on it. `Session::create()` does a
SELECT-then-UPDATE on `egw_accounts.account_lastlogin*` inside a transaction
(`Accounts::update_lastlogin()`); with the native lock gone (dev-box only, via the Redis handler),
two truly concurrent CalDAV requests from the same client hit this race for real, surfacing as a
genuine MariaDB 1020 error (`Record has changed since last read in table 'egw_accounts'`), found
live via a real CalDAV client against the dev box.

Fixed in `api/src/Accounts/Sql.php`/`Accounts.php` (uncommitted - ralf wants more laptop testing
first): `update_lastlogin()` simplified from SELECT-then-UPDATE (returning the previous login
time) to a plain atomic `UPDATE ... SET account_lastlogin=..., account_lastloginfrom=...` with no
return value - both real call sites (`Session.php`, `index_sso.php`) already discarded the return
value, so nothing downstream depended on it.

### `write()`: diff-based, so "full write at creation, patches after" is emergent, not special-cased

The handler's `SessionHandlerInterface::write($id, $data)` (PHP's contract is always
whole-blob - there is no "write only this key" hook at that layer) diffs the incoming, freshly
re-serialized `$_SESSION` against the last snapshot it handed back (from `read()`, or its own
last `write()`), and only emits `HSET`/`HDEL` for the fields that actually differ. At session
creation there is no prior snapshot (`read()` returned nothing), so *everything* differs -
naturally producing a bulk write (one `hMSet()`/burst of `HSET`s) without any "am I creating or
updating?" branch in the code. Every write after that only patches what changed. This also means
Phase 1's write-tracking (`Cache::$closed_session_writes`, already tracking exactly which
`$app`/`$location` pairs were touched per request) composes for free with this handler - no
changes needed to `Cache.php` itself.

Because `write()` can be invoked more than once per request (Phase 1's early-close pattern can
trigger `session_write_close()` twice), the handler must update its own "last known state"
snapshot after *every* `write()`, not just diff against the original `read()`.

### Real-time writes (decided 2026-08-25): `Cache::setSession()` patches immediately, not at shutdown

Rather than batching every `Cache::setSession()` call until the end-of-request `write()` diff,
the handler exposes a `patch($app, $location, $data)` method that `Cache::setSession()` calls
directly (when it detects the active handler supports it), firing the `HSET` right away -
visible to other concurrent requests sooner, and safer against losing an update if the process
dies mid-request. `patch()` must also update the handler's own snapshot for that field, so the
end-of-request diff doesn't redundantly re-send it (harmless if it did - `HSET` is idempotent -
just wasted work).

Anything that mutates `$_SESSION` directly (bypassing `Cache::setSession()` - this does exist in
the codebase) is still only caught by the diff-based `write()` at end of request, same as before.
So there end up being two callers into the same underlying "patch this field" primitive: the
real-time one from `Cache::setSession()`, and the end-of-request diff as a catch-all.

### `Api\Session\Redis` - written and tested (2026-08-25), main-app write-side handler

`api/src/Session/Redis.php` implements `\SessionHandlerInterface` plus a new
`Api\Session\PatchableHandler` interface (`api/src/Session/PatchableHandler.php`, just one
method: `patch($app, $location, $data)`, `$data === null` meaning delete). `Api\Cache` gained a
`self::$patchable_session_handler` static (set via `Cache::setPatchableSessionHandler($handler)`)
and now calls `$handler?->patch(...)` right alongside every direct `$_SESSION[...]=...` write in
`setSession()`/`unsetSession()` (both the normal and the `SESSION_EXPIRATION_PREFIX` branches) -
this is the actual real-time-write wiring the previous section only described in the abstract.

**Field layout, concretely**: every top-level `$_SESSION` key becomes one Hash field named after
itself (`egw_session`, `egw_info_cache`, `egw_object_cache`, `egw_session_encrypted`), **except**
`egw_app_session` (`Session::EGW_APPSESSION_VAR`), which gets one level flatter -
`$_SESSION[EGW_APPSESSION_VAR][$app][$location]` becomes a field named `"app:$app:$location"`
(the `SESSION_EXPIRATION_PREFIX` mechanism `Cache.php` already uses for per-key expiry falls out
of this for free, since `"*expiration*$app"` is just another `$app`-shaped string to this scheme,
no special-casing needed). `flatten()`/`unflatten()` are the two private methods doing this
translation, used by both `read()` (unflatten) and `write()` (flatten, then diff).

**The `read()`/`session_encode()` bridge - a real, tested subtlety.** `session_encode()`/
`session_decode()` are the standard way to convert between `$_SESSION`-the-array and
`session.serialize_handler`-encoded bytes (there's no pure "encode this array" function - they
only ever operate on the live `$_SESSION` global), and `read()` swaps `$_SESSION` in
temporarily to use `session_encode()` this way. Confirmed live, two things worth remembering:
- `session_encode()`/`session_decode()` **require an active session** (`session_status() ===
  PHP_SESSION_ACTIVE`) to do anything at all - called with no active session, both just warn and
  return `false`/fail silently. This looked like it might be a problem for `read()` (doesn't PHP
  call a handler's `read()` callback *during* the process of becoming active, ie. before
  `session_status()` flips?) - **tested end-to-end via a real `session_set_save_handler()` +
  `session_start()` + mutate + `session_write_close()` + reopen cycle, and it works correctly** -
  by the point PHP invokes a custom handler's `read()`, its internal state is already far enough
  along for `session_encode()` to succeed inside it.
- Separately (a bug in this project's *test* code, not in `Redis.php`): `session_decode()`
  silently no-ops (returns `true` but leaves `$_SESSION` untouched) if `$_SESSION` was set to
  `null` rather than `[]` beforehand - cost an hour of confusion before being traced to that one
  line. Worth remembering for any other code that manually round-trips through
  `session_encode()`/`session_decode()`.
- Empirically, this round-trips correctly through the **default `session.serialize_handler=php`**
  handler (its pipe-delimited wire format, `key1|serialized-value1key2|...`) without issue -
  the earlier `php_serialize` recommendation still stands as the simpler, more robust choice
  (plain `serialize($_SESSION)` semantics, no custom parser), but `php` works fine too if ever
  needed; this isn't a hard blocker either way.

**Tested** (`api/tests/Session/RedisHandlerTest.php`, skips cleanly if `redis-research` isn't
reachable): write-then-read round-trips through Redis (via a second, freshly-constructed handler
instance, proving it's not just in-process state); `write()`'s diff only sends changed fields and
correctly `HDEL`s removed ones; `patch()` persists immediately without needing `write()` at all;
`Cache::setSession()`/`unsetSession()` correctly trigger real-time `patch()`/`patch(null)`; `destroy()`
removes the whole key. Also verified through PHP's **real** session lifecycle directly (a
throwaway script, not a permanent test - `session_set_save_handler(new Redis())` +
`session_start()` + mutate + `session_write_close()` + reopen), confirming the unit-style test
coverage isn't hiding a lifecycle-integration gap. Full `api/tests` "Api" testsuite run alongside
this (351 tests) shows zero regressions - the only failures/errors present are the same
pre-existing `Vfs\*` filesystem-permission issues this dev box already has, unrelated to any of
this project's changes.

**Not committed** - same as the `swoolepush` work below, ralf asked to hold every commit here
until this project is fully done.

### Live-verified against ralf's real dev install (2026-08-25)

Wired temporarily into `header.inc.php` (the per-install config file - `/var/lib/egroupware/
header.inc.php`, symlinked from the repo root, itself a real file at `/opt/local/var/egroupware/
header.inc.php` on ralf's host, **not tracked in any repo** - so this wiring lives only on this
dev box, isn't part of "not committed anywhere" above because there's nowhere to commit it):
```php
ini_set('session.serialize_handler', 'php_serialize');
ini_set('session.save_path', 'redis-research:6379');
require_once(EGW_SERVER_ROOT.'/api/src/Session/PatchableHandler.php');
require_once(EGW_SERVER_ROOT.'/api/src/Session/Redis.php');
$GLOBALS['egw_redis_session_handler'] = new EGroupware\Api\Session\Redis();
session_set_save_handler($GLOBALS['egw_redis_session_handler'], true);
// ... after require_once(loader.php), once the composer autoloader is definitely active:
EGroupware\Api\Cache::setPatchableSessionHandler($GLOBALS['egw_redis_session_handler']);
```
Two real things found and fixed getting this far:
- **`Cache.php` cannot be `require_once`'d this early** - it references its own `Cache\Apcu`/etc.
  provider subclasses, which need the composer autoloader (not set up yet at this point in
  `header.inc.php`) to resolve. Fix: don't require `Cache.php` (or call
  `Cache::setPatchableSessionHandler()`) until *after* `require_once(.../api/src/loader.php)` has
  fully run - `session_set_save_handler()` itself has no such constraint (only needs
  `PatchableHandler.php`/`Redis.php`, explicitly required, no autoloader dependency), so it stays
  where it was, only the `Cache` registration moved later.
- **`ext-redis` wasn't loaded for the php-fpm SAPI** even after installing the package - CLI picks
  up a newly-installed extension immediately (fresh process every invocation), but the already-
  running php-fpm master/workers had it compiled in only at their own startup. Fixed with a
  graceful reload (`kill -USR2 1` inside the container - the same "PID 1 is the FPM master, USR2
  reloads workers without dropping connections" mechanism `api/src/loader.php`'s own comments
  already reference for DB-password recovery after an FPM restart).

**End-to-end test performed** (`curl`, not a real browser - cookie jar across 3 requests):
fetch `login.php` (anonymous session created) -> POST real credentials (`$EGW_NONADMIN_USER`) to
`login.php` (302 redirect - login succeeded) -> `GET index.php` reusing the rotated post-login
session cookie (200, page body contains the logged-in username). Inspected the real session
Hash in Redis directly and found exactly what's expected: `egw_session` with the real
`session_lid`/`session_ip`/`session_logintime`, `egw_info_cache` (loader.php's whole-blob cache,
correctly stored as one field), and 19 `app:$app:$location` fields spanning real framework usage
(`EGroupware\Api\Db`, `EGroupware\Api\Auth`, `EGroupware\Api\Framework`, `EGroupware\Api\Link`,
`sqlfs`, `calendar`, `importexport`, `EGroupware\Api\Framework\Ajax`, `preferences`, `api`,
`login`, `phpgwapi`) - far more subsystem coverage than the unit tests alone exercised. TTL
correctly set to ~14358s (matching the ~4h `session.gc_maxlifetime` fallback). Also confirmed
session-id rotation on login (a security measure unrelated to this project - EGroupware
regenerates the session id on privilege escalation) is transparently handled: the old pre-login
session key was simply abandoned (left to expire via its own TTL, not explicitly cleaned up -
matches file-based sessions' existing behavior, not a new gap this project introduces).

The `header.inc.php` wiring itself is **not** a stopgap needing a "proper" site-config-flag
replacement, per ralf (2026-08-25) - editing a tree's own `header.inc.php` per-install/per-tree is
the actual intended rollout mechanism for both the dev box and hosting's test-tree, see the
section below. Ralf then ran this handler on his dev box for a full day (2026-08-26) doing real
work and found nothing broken.

### Concurrency/session-handler benchmark log (2026-08-26, not committed)

Built specifically to A/B the file/memcached handler against the Redis handler with real numbers
instead of guessing, per ralf's request. `Api\Session::$session_start_time` (public static float,
set the instant `session_start()` returns inside `verify()`) isolates the session-storage-lock
wait from general bootstrap cost. `json.php`'s new `json_benchmark_log()` writes one line per
request (`session_wait_ms`, `processing_ms`, `total_ms`, pid, session-id fragment, app,
menuaction) when `$GLOBALS['json_benchmark_log']` is set to a writable file path in
`header.inc.php` - deliberately a **bare global**, not `$GLOBALS['egw_info']['server'][...]`,
because that key gets wholesale-overwritten by `loader.php`'s per-session `egw_info` cache restore
(`loader.php:62`) on every request after the first, which silently ate the first attempt at this.
`session_wait_ms` is the number to compare between handlers: request-start
(`$_SERVER['REQUEST_TIME_FLOAT']`) to the moment the session actually became available - this is
exactly where the native file lock would show up as a stall, and exactly what the Redis handler's
no-locking design should eliminate. To reconstruct a whole page load's timeline (eg. "F5 on Mail
took 10s total"), take the last request's `t_start+total_ms` minus the first request's `t_start`
across the batch of requests that one page load fired.

This tool immediately found a real, unrelated bug: `mail.mail_ui.index` logged
`processing_ms=23283.5` with `session_wait_ms=12.9` on one reload - not a locking issue at all,
a real synchronous-processing one. Traced to `mail_tree::getAccountsRootNode()` calling
`Mail\Account::is_imap()` (a live, uncached `$imap->login()`) for *every* configured mail account
on every index load, just to build the folder-tree's account list. Independently found and fixed
the same day by a concurrent session - see `project_mail_reload_performance_fix` memory
(`b53a8e4d86`, pushed, 22.6s→~1s). Ralf's preferred long-term shape (client-side lazy
connectivity check when a tree node actually opens, not a server-side cache, since users only
reload occasionally) is likely still open beyond that patch - out of scope for this project.

### Local Sentinel cluster built and verified (2026-08-26)

A real 5-container topology (1 master + 1 replica + 3 sentinels, `redis:8.8.0-alpine` - the exact
version production uses) was stood up via `docker compose` on the existing `dev_default` network,
to actually exercise `resolveMaster()`'s Sentinel-discovery code path rather than only the
direct-connect one. The compose file itself lived in a session scratchpad directory and does not
persist - recreate it from these notes if needed:
- Services: `redis-sentinel-master` (`redis-server --port 6379`), `redis-sentinel-replica`
  (`redis-server --port 6379 --replicaof redis-sentinel-master 6379`), `redis-sentinel-1/2/3`
  (`redis-sentinel`, quorum 2, monitoring group name `mymaster`).
- **Two real gotchas**: (1) Redis Sentinel refuses to resolve hostnames in the `sentinel monitor`
  line unless `sentinel resolve-hostnames yes` is explicitly set (off by default - historically
  IP-only) - without it, sentinel fatal-errors at startup against a container name
  ("Can't resolve instance hostname"). (2) unlike plain `redis-server`, `redis-sentinel` requires
  a real, writable config-file path as an argument even when every other setting comes via CLI
  flags ("Sentinel needs config file on disk to save state") - worked around with
  `touch /tmp/sentinel.conf &&` before the `redis-sentinel` invocation in each sentinel's command.
- **Verified against `Api\Session\Redis::resolveMaster()` directly** (via reflection, from inside
  the `egroupware` container): correct master discovery through all 3 sentinels; triggered a real
  `SENTINEL failover mymaster`, confirmed the promoted replica had the pre-failover data intact,
  and confirmed `resolveMaster()` picked up the new master automatically on the next call with no
  code changes needed; also did a full write/read round-trip through the real handler (two
  separate PHP processes, to rule out any single-process state leakage) using the connection
  string `redis-sentinel-1:26379,redis-sentinel-2:26379,redis-sentinel-3:26379/mymaster` - data
  written by process 1 was correctly read back by process 2.
- **Not yet done**: pointing the dev-box `header.inc.php` at this Sentinel connection string and
  testing it live through the browser (currently still wired to direct-connect
  `redis-research:6379`) - planned for the next session.

### `swoolepush` is its own separate repo, with a private "farm" overlay

`swoolepush/` (gitignored from the main `egroupware` repo's perspective) is actually its own
independent, separately-versioned **public** repo, `github.com/EGroupware/swoolepush.git`. On top
of that public tree, the production "farm" deployment (checked out separately, eg.
`epl-trunk/swoolepush`) carries its own additional, non-public patch commits - confirmed 2026-08-25
via a commit ralf pasted in (`ee7c5f4`, "Farm: bearer token for push and other push related
changes on the farm"): it hardcodes a real `Credentials::$bearer_token` default and passes explicit
memcached path/handler args straight into `server.php`'s `new Session($sessionid, ...)` call,
rather than relying on `ini_get()` auto-detection. Any change here needs to keep working with (or
ideally let the farm simplify away) that overlay - see the multi-backend config below, designed so
the farm's path-hardcoding could move into `config.inc.php` instead of staying a `server.php` patch.

### `swoolepush`'s multi-backend dispatcher (implemented 2026-08-25, in `swoolepush`'s own repo - not committed yet, ralf asked to hold until fully done)

Ralf asked for the push server to check more than one backend, in order, before giving up on a
session-id - so a new backend (redis) can run alongside the current one (memcache) for a subset
of accounts/instances on the master-based test-tree, to validate it in production without
disturbing everyone else, before switching all accounts over.

`Session` (`swoolepush/src/Session.php`) changed from holding one `Backend` instance to an
ordered array of them - `exists()`/`open()` try each in turn, returning on the first one that
finds the session; only if **every** configured backend fails (not found, or errors out - eg. a
whole memcached cluster down) is the session-id treated as invalid. A backend erroring is logged
and treated the same as "not found there", not re-thrown - staying available if one backend is
down is the whole point of having more than one.

Configured via two new optional `config.inc.php` variables (same lazy-`include`-once mechanism
`Credentials::getBearerToken()` already uses for `$bearer_token`):
```php
$session_backends = ['memcache', 'redis'];   // try order
$session_paths = [                            // optional, per-backend connection info, keyed by name
    'memcache' => 'memcached-0.memcached:11211,memcached-1.memcached:11211',
    'redis'    => 'sentinel-0.redis:26379,sentinel-1.redis:26379/mymaster',
];
```
Falls back to today's single-handler behavior (`ini_get('session.save_handler')`) if
`$session_backends` isn't set - existing installs/the farm's current `server.php` patch keep
working unchanged. `$session_paths`'s real-looking example values above match the farm's actual
memcached path format (K8s StatefulSet pod DNS, `memcached-0.memcached:11211,...` - from the
pasted farm commit), not a placeholder.

Manually verified (in the `egroupware-push` container, against `swoolepush`'s own vendored
autoloader): default construction unaffected when no config is set; explicit multi-backend
construction where the first backend's path is bad/missing falls through to the second without
throwing; `config.inc.php`-driven `$session_backends`/`$session_paths` loads and applies
correctly. No dedicated automated test suite exists for `swoolepush` (just a manual `test.php`) -
this was checked with throwaway scratch scripts, deleted after.

### `Session\Redis` backend class - written and tested against local Redis (2026-08-25)

Implements the existing `Session\Backend` interface (`exists()`/`open()`), same shape as
`Session\Memcached`/`Session\Files`. `$path` selects the mode: a plain `"host:port"` connects
directly (used for local testing against the single `redis-research` container, per ralf's
explicit call to test the basic mechanics that way rather than needing a local Sentinel setup);
`"sentinel1:26379[,sentinel2:26379]/mastergroupname"` discovers the current master via
`RedisSentinel::getMasterAddrByName()`, trying each listed sentinel in turn. Carries forward
`Memcached.php`'s production hardening: reconnect-on-failure path, and a "backend unreachable too
long -> `exit(1)` to force a K8s restart" tripwire (`Session\Memcached::BACKEND_DOWN_TIMEOUT`).

**Deliberately has no knowledge of `Api\Session`'s field-naming scheme** (how it would flatten
`$_SESSION[EGW_APPSESSION_VAR][$app][$location]` into Hash fields) - confirmed nothing in
`swoolepush` ever reads `open()`'s returned array beyond `exists()`'s own `!== null` check
(`server.php` only ever calls `->exists()`), so exact reconstruction of the live nested
`$_SESSION` shape isn't needed. `open()` just `unserialize()`s every Hash field and sets it as a
flat top-level `$_SESSION` key, regardless of what naming scheme the (not yet built) main-app
write-side handler ends up using for those field names - keeping `swoolepush` exactly as
structure-agnostic about EGroupware's session internals as `Files`/`Memcached` already are via
their plain `session_decode()`.

**One real bug found and fixed while testing**: `RedisSentinel`'s constructor in this phpredis
version (6.3.0) takes a single options array (`new RedisSentinel(['host' => ..., 'port' => ...,
'connectTimeout' => ...])`), not the older positional `(host, port, timeout)` signature some
documentation/examples show - would have fataled (`ArgumentCountError`) the first time Sentinel
mode was actually exercised.

Verified live against the local `redis-research` container (direct-connect mode; no local
Sentinel set up per ralf's preference - Sentinel-mode's discovery-and-error path was verified
separately, by pointing it at a genuinely unreachable host and confirming it fails cleanly):
session found via direct-connect returns `true`; a nonexistent session-id returns `false`; a
multi-backend construction with a broken first backend (`files` pointed at a bad path) correctly
falls through to the working second (`redis`) backend. Scratch test scripts, deleted after.
**Not committed to `swoolepush`'s repo yet** - ralf asked to hold all commits there until this
work is fully done.

**Coroutine-safety, confirmed empirically against a local Redis (no production cluster touched):**
- `Swoole\Coroutine\Redis` (the old dedicated coroutine client class) is **not compiled into**
  the deployed swoole build (`egroupware-push`, swoole 6.2.2) - `class_exists` is false.
- The modern pattern, `Swoole\Runtime::enableCoroutine()`, transparently hooks plain phpredis
  calls to be non-blocking under Swoole's coroutine scheduler. Verified live: 10 concurrent
  coroutines each issuing a 1-second blocking `BLPOP` finished in ~1.03-1.08s total (not ~10s)
  under both `SWOOLE_HOOK_ALL` and the much narrower `SWOOLE_HOOK_TCP` alone. **`SWOOLE_HOOK_TCP`
  is sufficient** - use that, not `SWOOLE_HOOK_ALL`, to avoid affecting unrelated blocking I/O
  (file access, curl, etc.) elsewhere in `server.php`/`PushServer.php`. This is a new mechanism
  for this codebase (the existing `Memcached` backend manages its own async I/O via
  `easyswoole/memcache-pool` instead of runtime hooking) - needs its own call to
  `Swoole\Runtime::enableCoroutine(SWOOLE_HOOK_TCP)` once at server bootstrap.

### Client library: phpredis (ext-redis), not Predis or Relay

- phpredis (C extension): ~2-6x faster than Predis for basic ops (multiple independent
  benchmarks), has `RedisSentinel` built in.
- Predis (pure PHP, no extension): only wins when extensions can't be installed at all - not our
  situation.
- Relay (newer C extension, phpredis-compatible, adds an in-memory cache layer + compression):
  the caching layer targets repeated reads of the same hot keys - doesn't clearly help session
  data, which is written far more than re-read by the same process. Extra operational surface
  (separate PECL extension, less ubiquitous) for speculative benefit on this workload - skip
  unless a real benchmark says otherwise.

**Deployment state, confirmed by checking both containers directly (2026-08-25):**
- `egroupware-push` already has `ext-redis` (phpredis 6.3.0) and `ext-swoole` (6.2.2) - nothing
  to install there.
- `egroupware` (main php-fpm container) does **not** have `ext-redis` - needs adding to
  `doc/docker/fpm/Dockerfile` before the main-app handler can be used.

### Local test environment (per ralf's explicit preference: local Redis, not the production cluster)

A `redis-research` container (`public.ecr.aws/docker/library/redis:8.8.0-alpine`, matching
production's exact image/tag, on the `dev_default` docker network) was used for all validation
above - hash-patch mechanics, the JSON auto-vivification footgun, and the Swoole coroutine-hook
test. No production cluster access was used. A local Sentinel setup (multi-node, to test the
`RedisSentinel` master-discovery/reconnect path for real) is deliberately deferred - "only if
really necessary" - until the single-instance mechanics above are solid.

### Production topology facts (from `/Users/ralf/k8s-farm/stalwart/redis-values.yaml`)

- Chart: `dandydev/redis-ha`, image `redis:8.8.0-alpine`, `replicas: 3`, `masterGroupName:
  mymaster`, Sentinel port `26379`, Redis port `6379`, Sentinel `quorum: 2`.
- `auth: false` today (no `requirepass`) - simplifies the client connection code for now, but
  don't hardcode that assumption; it may change.
- `haproxy.enabled: false` - the dormant "native handler could work unmodified" fallback
  mentioned above.
- Real connection-string shape (from the farm's `server.php` patch, K8s StatefulSet pod DNS):
  `memcached-0.memcached:11211,memcached-1.memcached:11211` - a Sentinel/Redis equivalent would
  look like `sentinel-0.redis:26379,sentinel-1.redis:26379/mymaster`.

### `session.serialize_handler`: production uses `igbinary` - **drop it for redis-backed sessions**

Discovered 2026-08-25 via the same pasted farm commit: `server.php` sets
`ini_set('session.serialize_handler', 'igbinary')`, so the *value* PHP's session engine hands a
`SessionHandlerInterface::write()` (and expects back from `read()`) is igbinary-encoded, not plain
`serialize()`. This only matters at the outer whole-session-blob boundary PHP itself manages -
`write()` never actually needs to decode that blob (it can read the live `$_SESSION` superglobal
array directly instead, which is already a plain PHP array regardless of encoding), but `read()`
does need to hand back a properly-encoded string for PHP to correctly repopulate `$_SESSION` -
which means bridging through `$_SESSION` + `session_encode()`/`session_decode()` (the standard
trick every custom PHP session handler uses to get from "I have an array" to "PHP wants
serialize_handler-encoded bytes"), rather than assuming a fixed wire format.

**Ralf's call (2026-08-25): drop `igbinary` for redis-backed sessions** - not worth the extra
indirection for a custom handler that's already doing its own per-field encoding (each Hash
field's value is independently `serialize()`'d by *our* handler regardless of the session-wide
serialize_handler - that part was never affected by igbinary either way, since nothing outside
our own handler ever reads those individual field values). Recommendation for whatever replaces
it: use `session.serialize_handler=php_serialize` specifically (not the bare PHP default `'php'`,
which uses its own idiosyncratic pipe-delimited wire format, `key|serialized-value...`) - the
`php_serialize` handler is just `serialize($_SESSION)`/`unserialize()` on the whole array, which
plays trivially with the `$_SESSION`-bridging trick above, no format-specific parsing needed. Only
needs to change for whichever installs actually switch to the redis-backed handler - file/memcached
-backed installs elsewhere are unaffected and can keep `igbinary` or whatever they use today.

## Production rollout mechanism: per-tree `header.inc.php`, confirmed (2026-08-25)

This is how the "test on a subset of accounts/instances before switching everyone" goal (the
whole reason `swoolepush`'s multi-backend dispatcher exists) is actually meant to work on the
hosting side too, confirmed by ralf: the **same `header.inc.php` wiring just proven on this dev
box** gets applied to a single tree in hosting (eg. the master-based test-tree) - not a
site-configuration flag baked into tracked application code. Since `header.inc.php` is already
per-install/per-tree (never shared across tenants), this scopes the new handler to exactly one
tree with zero changes to shared code, and reverting one tree back to memcached is just editing
that one tree's `header.inc.php` back - the same low-risk shape as the dev-box test above, just
pointed at the real Sentinel cluster (`$session_backends`-style host/port, not `redis-research`)
instead of the local single instance. No separate "site config switch in tracked code" work is
needed for this to be viable in production - it was speculative in the "Still open" note above
right after the dev-box test; now confirmed as the actual intended mechanism, not just a stopgap.

## Not yet done (tracked here, not silently skipped)

- `Api\Session\Redis` (main app) has now been verified against a real local Sentinel cluster,
  including a live failover - see "Local Sentinel cluster built and verified" above. Still open:
  wiring ralf's dev-box `header.inc.php` to the Sentinel connection string (currently
  direct-connect) and testing it live through the browser, and `swoolepush`'s `Session\Redis`
  (read-only) hasn't been re-tested against this Sentinel cluster specifically yet (only against
  a deliberately-unreachable host, proving the error path, and direct-connect mode).
- `session_set_save_handler()` isn't wired into the real bootstrap (`Session::init_handler()`/
  `header.inc.php`) - `Api\Session\Redis` is only reachable by constructing/registering it
  explicitly (tests, throwaway scripts), not via any real site-configuration switch yet.
- `ext-redis` needs adding to the main app's Docker image(s) - ralf confirmed (2026-08-25) he'll
  add it to the developer image and the hosting-farm image himself; only temporarily/manually
  installed in the running dev container so far, for testing.
- Replica-read support: explicitly decided against for now (see above), not merely deferred by
  oversight.
- Whether other session-creation-adjacent flows (app-password/token login, OAuth, 2FA
  completion) have the same explicit "commit before responding" protection `login.php` does -
  not audited; `login.php`'s existing fix was found while investigating this specific question,
  not as part of a full sweep.
- HAProxy-in-front-of-Sentinel (native-handler-can-work-unmodified) alternative - not prototyped,
  still just a noted fallback option.

## Testing (once implementation starts)

- A regression test proving `commit_session()`'s synchronous-write guarantee holds: after
  `commit_session()` returns, a *fresh* connection/read (not relying on any in-process state)
  must see the just-written data - guards against the handler ever becoming accidentally
  async/deferred and silently reintroducing the `login.php` race this design relies on staying
  fixed.
- Hash-patch mutation tests mirroring the `getSession()`-migration tests already added this
  session (`AuthPasswordChangeSessionTest.php`, `TimezonesSessionCacheTest.php`,
  `ImapSupportsKeywordsSessionTest.php`, `JmapSessionPersistenceTest.php`) - assert a `patch()`
  call lands the right `HSET`, and that `write()`'s diff only touches fields that actually
  changed.
- `swoolepush` side: an integration-style test against a local Redis (real Hash reads, not
  mocked) proving `Session\Redis::exists()`/`open()` correctly reconstruct `$_SESSION` from the
  Hash.