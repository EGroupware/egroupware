# Mail: pin a JMAP shared mailbox / Stalwart group-mailbox as its own top-level account

## Status: Phase 1+2 implemented (2026-12-29); Phase 3 awaiting Birgit's review

Ralf's feature request (2026-12-29): let a user optionally **pin** a specific JMAP shared mailbox -
or all of them at once - so it displays as its own top-level account section in the folder tree,
instead of only reachable nested under their own account's "user/" branch. Separately, support
**sending mail as that pinned mailbox's own identity**, using the JMAP `maySubmit` ACL right. This
continues directly from [[mail-jmap-shared-mailboxes]] (the "Other users" namespace browsing
feature, Phases 1-4, 2026-11-10) and was first floated as an idea, not yet asked to be implemented,
on 2026-12-07 (see that session's own project memory, "pin shared mailbox as toplevel").

Requirements, as given:
1. A JMAP shared mailbox - and specifically a Stalwart "group mailbox" (`GROUP_SYNC_MAILBOX`, see
   [[project_stalwart_group_sync_modes]]) - can be displayed as an extra, separate mail account, if
   the user opts in.
2. This must include sending with the group-folder's own identity.
3. Once a shared mailbox is pinned as its own top-level account, it must no longer also appear
   nested under the viewer's own "user/" branch - and if that removes every entry from "user", the
   (now-empty) "user" node itself must not be shown either, same as the already-existing "nothing
   shared at all" case.
4. The preference controlling which mailboxes get pinned must support an explicit `"all"` value,
   so a user doesn't have to list every shared mailbox individually.
5. Ideally this feature lives entirely in the folder-tree layer: a pinned top-level node's own
   identifying value should be byte-identical to the nested node's value it replaces (same
   `profileID::user/<name>/<subpath>` id), not a new, separate kind of mail account.

## Why this is architecturally cheap (confirmed by reading the code, not assumed)

A folder-tree node's **value** (`profileID + '::' + path`, `mail/js/folderTree.ts`'s `buildNode()`)
is fully self-contained and decoupled from its displayed **label** - a node nested at
`profileID::user/<name>/<rest>` already carries everything `getRows()`/every row-action/
`resolveMailboxOwner()` need to work correctly, regardless of where in the VISIBLE tree it is
rendered. The lazy-expand continuation for such a node is driven entirely by its own `jmapId`
(`SHARED_ACCOUNTS_ROOT_ID + accountId + SHARED_ACCOUNT_SEP + mailboxId`, `mail/js/jmap.ts:691-720`),
resolved by `getMailboxChildren()`'s dispatch (`jmap.ts:~2255`) purely from the id string itself, not
from tree position. **So a node promoted to a top-level root, reusing the exact same `value`/`jmapId`
`getSharedAccountPlaceholders()` already builds for the nested case, needs zero changes to
selection, row-listing, or lazy-loading** - confirmed by `Et2Tree`'s reactive `select_options`
property (`api/js/etemplate/Et2Tree/Et2Tree.ts:1790`, a plain settable array with a custom setter),
which already supports appending new top-level root nodes after initial render with no new widget
capability needed (unlike the `autoloading`-callback/`openStatePreference` features
[[mail-folder-tree-jmap]] had to add).

Stalwart's "group mailbox" sync mode (`GROUP_SYNC_MAILBOX`, `api/src/Mail/Smtp/Stalwart.php:773+`)
needs **no special-casing at all**: it's just an ordinary `Mailbox.shareWith` ACL grant to a real
Stalwart `Group` principal, already surfaced by `sharedAccountEntries()` exactly like a
person-to-person share (confirmed live, [[project_stalwart_group_sync_modes]]). Classic IMAP-shim
accounts have no `session.accounts`/shared-mailbox concept at all, so this whole feature is
naturally real-JMAP(Stalwart)-only, matching Ralf's own framing of the request.

## Phase 1 - pin preference + top-level display (the core ask, client-side only) - DONE (21dcb9c4e2)

**New preference**: `mail.pinnedSharedMailboxes`, a plain JSON array of strings, each either the
literal `"all"` or a tuple string `"<profileID>::user/<ownerName>"` - **deliberately the exact same
string shape as the tree node's own `value`** (requirement 5 above). Checking "is this entry
pinned": `prefArray.includes('all') || prefArray.includes(profileID + '::user/' + ownerName)` - same
`array_intersect`-with-a-sentinel trick `importexport_definitions_bo.inc.php::is_permitted()`
already uses for its own list-or-`'all'` preference, adapted to a plain JS array (no PHP
preference-UI entry needed at all, see Phase 2).

**Filtering the nested "user" branch** (`mail/js/jmap.ts`): `sharedAccountEntries(profileID)` stays
unchanged (still the single source of truth for "what's shared with me"); `injectSharedAccountsRoot()`
and `getSharedAccountPlaceholders()` both need a new filter step subtracting the pinned subset before
their existing "is this list non-empty" checks - so an account whose shares are ALL pinned away (or
whose user has set `"all"`) sees the "user" root disappear entirely, the exact same "no empty/dead
root" rule `injectSharedAccountsRoot()` already enforces for "nothing shared at all" (requirement 3),
just applied post-filter instead of pre-filter.

**Building the new top-level root(s)**: a new method, e.g. `MailJmap.getPinnedSharedAccountRoots
(profileID)`, filters `sharedAccountEntries()` down to the pinned subset (or all of it, for `"all"`)
and returns one root node per match, reusing `getSharedAccountPlaceholders()`'s own node shape
(`value`/`id`: `profileID::user/<name>`, `jmapId`: `SHARED_ACCOUNTS_ROOT_ID + accountId +
SHARED_ACCOUNT_SEP`) - only the label changes (something like "Shared: info@egroupware.org", exact
wording TBD during implementation) and it's placed as a true tree ROOT, not nested. Wire-up in
`mail/js/app.ts`: right after `this.tree_wdg` is assigned in `et2_ready()`'s `'mail.index'` case
(`app.ts:571`), kick off an async pass over every configured account that resolves
`getPinnedSharedAccountRoots()` once its JMAP session is available, then append the results in one
batch via `this.tree_wdg.select_options = [...this.tree_wdg.select_options, ...newRoots]` (one
reassignment, not one per account, to avoid flicker). This is the one genuinely new piece of client
logic in this phase - everything else is filtering/reusing existing node-building functions.

**Test coverage**: extend `mail/js/test/MailJmapSharedAccountsNamespaceRoot.test.ts` (or a sibling)
with cases for: a pinned entry removed from the nested list, the "user" root disappearing once every
share is pinned, `"all"` pinning every current share without needing them listed individually, and a
revoked share's pinned tuple producing no top-level root (same "must still resolve via
`resolveSharedAccountId()`" safety `injectSharedAccountsRoot()` already relies on). Add a
`BuildFolderLevel.test.ts`-style unit test for the new root-node builder itself.

## Phase 2 - "Show as own account" tree action + minimal pin/unpin preference - DONE (d4f293bfce)

Revised, simpler design (ralf, 2026-12-29), replacing the original sketch above: **adding** a pin
is the tree's own job, not the preference page's - a new context-menu action, "Show as own
account", shown only on a shared mailbox's own bare `"<profileID>::user/<name>"` node
(`MailApp.isBareSharedOwnerNode()`, gated via the already-exported `isBareOwnerPath()`). Its handler
(`MailApp.showSharedMailboxAsOwnAccount()`) adds that node's own `value` - already the exact tuple
string the preference stores - to `pinnedSharedMailboxes`, then patches the already-rendered tree
directly (removes the nested copy from "user"'s own children, dropping "user" entirely if that was
its last non-pinned entry; appends a plain clone of the clicked node as a new top-level root) - no
new JMAP fetch needed at all, since the clicked node already carries everything (value/jmapId) its
top-level copy needs.

This sidesteps the original Phase 2 sketch's own problem entirely: the preference page never needs
to enumerate "everything currently shared" (no live JMAP session dependency at preference-render
time) because it only ever needs to show what's **already** pinned, to allow removing it, plus the
fixed `"all"` sentinel - adding an arbitrary new one is deliberately not offered there, that's the
tree action's job. `mail_hooks::settings()` (PHP) builds `select_options` fresh on each render
straight from the user's own already-stored `pinnedSharedMailboxes` array (mirroring the existing
`toggledOnActions`/`contactLabel` taglist prefs' own "`select_options` built dynamically before the
array literal" pattern) - each tuple's display label is derived from the tuple string itself (the
part after the last `/`), no JMAP round-trip needed server-side either. `type: 'taglist'` with
`allowFreeEntries: false` (same as those two precedents) enforces "remove or pick 'all', never add
an arbitrary one" at the widget level, not just as a convention.

## Phase 3 - sending as the pinned mailbox's own identity (larger, separate increment)

This is explicitly the bigger, higher-risk half of the ask (requirement 2) - its own phase rather
than folded into Phase 1, since it touches real send/submission semantics, not just tree display.
**Asking Birgit to look this phase (and the "hide empty 'user' node" behaviour in Phase 1 above)
over before implementation starts**, per Ralf.

**No new ACL mechanism needed**: `maySubmit` already maps to the classic IMAP `'p'` (post) right
(`api/src/Mail/Imap/Jmap.php:688`, `JMAP_RIGHT_TO_IMAP`), already bundled into the existing ACL
dialog's "post"/"write"/"write & delete"/"all" presets (`mail/inc/class.mail_acl.inc.php:91-95`) -
a mailbox owner can already grant it via the existing, unmodified ACL UI; `GROUP_SYNC_MAILBOX` group
mailboxes already grant it unconditionally to every member (`MAILBOX_RIGHTS_FULL_MEMBER`,
`Stalwart.php`). This phase only needs to *use* that right, not create a way to grant it.

**Synthetic "From" identity, client-side only, no new `egw_ea_identities` row** (per requirement 5 -
no real `Mail\Account`/identity DB row for a pinned mailbox): `MailJmap.getIdentities(profileID)`
gains one extra synthetic entry per currently-pinned shared mailbox (built from
`sharedAccountEntries()` + the pin preference, tagged e.g. `{sharedAccountId: '<real foreign
accountId>'}` so the send path can recognize it), appended the same way
`getSharedAccountPlaceholders()` is already a purely-synthetic, never-persisted construct.

**Submission must target the foreign account's own Drafts/Sent/Identity, not the primary account's**:
confirmed by reading `resolveComposeContext()` (`jmap.ts:9258`) in full - today it unconditionally
resolves `draftsId`/`sentId` via `Mailbox.get({accountId: token.accountId, ...})` and
`submissionIdentityId` by matching the chosen EGroupware identity's email against
`Identity.get({accountId: token.accountId})` (Stalwart validates `EmailSubmission.set`'s `identityId`
against **its own native Identity objects for the submitting account** - a comment at `jmap.ts:9343`
already documents this exact gotcha for the primary-account case). For a pinned-mailbox identity,
every one of these needs the **foreign** accountId instead:
- `resolveComposeContext()` gains an optional target-accountId override (derived from the selected
  identity's `sharedAccountId` tag), falling back to `token.accountId` when absent - unchanged
  behavior for every existing caller.
- `draftsId`/`sentId` resolved via the same `Mailbox.get({accountId: <foreign>, ...})` shape already
  used (today, for a *different* purpose) by `sendNewEmail()`'s own `foreignExtraFolders` handling
  (`jmap.ts:~8560-8580`, via `resolveMailboxOwner()`/`mailboxId()`), which already proves fetching
  mailbox metadata for a foreign accountId over the same session works safely with no new credential
  exposure (RFC 8620 multi-account - same point [[mail-jmap-shared-mailboxes]] already makes).
- `submissionIdentityId` resolved via `Identity.get({accountId: <foreign>})` instead of the primary
  account's, matched by email the same way.
- `EmailSubmission.set`'s own `accountId` argument (`jmap.ts:8591`) becomes the foreign accountId;
  the draft `Email/set create` similarly needs to create the message under the foreign account's own
  Drafts mailbox, not the primary account's.

**Open items to verify live before considering this phase done** (per this project's own
established verification discipline - do not assume, confirm against a real Stalwart
account/ACL-shared mailbox with `maySubmit` granted):
- That a plain personal ACL share (not just `GROUP_SYNC_MAILBOX`) granting `'p'` via the existing
  ACL dialog actually lets `EmailSubmission.set({accountId: <foreign>, ...})` succeed end-to-end for
  a non-owner member - the Phase B group-mailbox work only live-verified `maySubmit` via the
  group-sync path, never a plain person-to-person share.
- That a foreign account genuinely exposes its own `Identity.get` entries to a non-owner member with
  only `maySubmit` (not `mayShare`/owner) rights - not yet confirmed for this specific rights
  combination.
- Whether the created draft/sent copy under the foreign account is visible to the *other* mailbox
  members too (expected, since it's just an ordinary message in a shared mailbox), and whether the
  Sent folder resolution (`resolveSentFolderId()`) needs the foreign account's own `token.sentFolder`
  override concept, or just its plain `role === 'sent'` mailbox (likely the latter, since
  `token.sentFolder` is a config field of the viewer's OWN account, not the foreign one).

## Verification plan (end to end, once implemented)

1. `mail` jstest group full run (currently 1433/1433) + `tsc --noEmit` diffed against baseline, no new
   errors, after each phase.
2. Live, against boulder.egroupware.org's real Stalwart (per project convention - local docker cannot
   reach it, see memory `feedback_docker_no_network_path_to_boulder_stalwart`): pin a real shared
   mailbox (and, separately, the `"all"` mode), confirm it appears as a top-level root, its nested
   "user" entry disappears, unpinning restores the nested view, and a revoked share's stale pinned
   tuple produces no dead top-level node.
3. For Phase 3: grant `'p'` via the existing ACL dialog on a disposable shared mailbox, pin it,
   compose+send a real message "as" it, confirm the envelope/From and the message landing in that
   mailbox's own Sent folder (not the viewer's own), and that other members of that mailbox see it.

## Related

- [[mail-jmap-shared-mailboxes]] - the "Other users" namespace browsing feature this builds on.
- [[mail-folder-tree-jmap]] - the client-side JMAP folder-tree migration whose node-value/lazy-load
  mechanics this feature reuses unchanged.
