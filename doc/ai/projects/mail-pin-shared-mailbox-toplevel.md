# Mail: pin a JMAP shared mailbox / Stalwart group-mailbox as its own top-level account

## Status: Phase 1+2+3 implemented (2026-12-29); pending live verification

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

## Phase 3 - sending as the pinned mailbox's own identity - DONE, code-complete (not yet live-verified)

The bigger, higher-risk half of the ask (requirement 2) - its own phase rather than folded into
Phase 1, since it touches real send/submission semantics, not just tree display. Implemented
2026-12-29 per Ralf's explicit go-ahead ("after that you can start implementing it"), following a
deep-dive into how mail identities/signatures are administered today (see "Identity/signature
architecture findings" below) - unit-tested end to end (1463/1463 `mail` jstest group, zero
regressions), but **not yet live-verified** against a real Stalwart account - see "Open items" below,
unchanged in substance from the original plan.

**No new ACL mechanism needed**: `maySubmit` already maps to the classic IMAP `'p'` (post) right
(`api/src/Mail/Imap/Jmap.php:688`, `JMAP_RIGHT_TO_IMAP`), already bundled into the existing ACL
dialog's "post"/"write"/"write & delete"/"all" presets (`mail/inc/class.mail_acl.inc.php:91-95`) -
a mailbox owner can already grant it via the existing, unmodified ACL UI; `GROUP_SYNC_MAILBOX` group
mailboxes already grant it unconditionally to every member (`MAILBOX_RIGHTS_FULL_MEMBER`,
`Stalwart.php`). This phase only needed to *use* that right, not create a way to grant it.

**"From" identity now backed by a REAL, persisted `egw_ea_identities` row, per Ralf's own follow-up
ask (2026-12-30, see below)** - originally this was purely client-side synthetic (no new DB row at
all, no admin way to configure name/signature); superseded by `Mail\Account::groupIdentity()` (see
"Identity/signature architecture findings" below for the full story, including why a group's own
"E-Mail" admin field could NOT be used to find it). `MailJmap.getPinnedSharedMailboxIdentities
(profileID)` (`jmap.ts`) builds one entry per currently-pinned shared account, reading that account's
own address straight from the already-open JMAP session (`session.accounts[accountId].name` -
deliberately NOT Stalwart's native `Identity/get` any more, since a `GROUP_SYNC_MAILBOX` account can
return `accountNotSupportedByMethod` there entirely, which used to hide it from the From dropdown
completely), then calling the new `EGroupware\Mail\Ui::ajax_groupIdentity(email)` (-> `Mail\Account::
groupIdentity()`) to get-or-create the real identity, appended by `getIdentities()` to the account's
own shim-sourced list. Each identity's `id` still embeds the foreign accountId the exact same way
every other shared-mailbox id in `jmap.ts` already does (`SHARED_ACCOUNTS_ROOT_ID + accountId +
SHARED_ACCOUNT_SEP + 'identity'` - a fixed literal suffix now, there's no real per-mailbox "native
identity id" left to embed), decoded back out via the existing `decodeSharedMailboxId()` - so
`resolveComposeContext()` still recovers the target accountId purely from the chosen `ident_id`
string, with **no extra lookup and no loss of its own `getIdentities()`/mailbox-batch parallelism**.
The compose window's own "Von" `mailaccount` select (`mail/js/compose.ts`,
`augmentMailaccountOptions()`) is now also taught to append these as real, pickable options - it's
server-rendered PHP with no idea a shared mailbox can be pinned at all, so without this the identity
existed server-side but had no way to actually be *selected* from the compose UI.

**Submission targets the foreign account's own Drafts/Sent/Identity, not the primary account's**:
`resolveComposeContext()` computes `targetAccountId = decodeSharedMailboxId(identId)?.accountId ??
token.accountId` up front, then uses it (instead of `token.accountId`) for the `Mailbox.query`/`get`
batch, `Identity.get` (`submissionIdentityId` matching, unchanged logic - Stalwart validates
`EmailSubmission.set`'s `identityId` against **its own native Identity objects for the submitting
account**, `jmap.ts:9411+`), and the returned `sentId`/`draftsId`. `token.sentFolder` (the viewer's
own `acc_folder_sent` override) is now only applied when `targetAccountId === token.accountId` - it's
a config field of the viewer's own primary account, never the foreign one (this was an open item
below, now settled: a foreign target just uses its plain `role === 'sent'` mailbox).
`sendNewEmail()`/`saveDraft()` thread this same `targetAccountId` through every one of their own
`Email.set`/`EmailSubmission.set`/`purgeStaleEmailSubmissions()`/`fetchEmailKeywords()`/
`copyEmailCrossAccount()` calls, and the existing `foreignExtraFolders` "which account does this
extra filing folder belong to" check (`owner.accountId === targetAccountId`) now compares against
the actual target instead of always the primary account.

**Attachments/inline images, uploaded under the wrong account, are copied across (RFC 8620 §5.6
`Blob/copy`)**: a file attached during compose is always uploaded under the profile's own PRIMARY
account (`uploadAttachment()`), independent of which identity gets chosen later - `sendNewEmail()`/
`saveDraft()` now call a new `copyAttachmentsToAccount()` (one `Blob/copy` round trip, remapping
every attachment's `blobId`) whenever `targetAccountId !== token.accountId`, throwing a clear error
if Stalwart couldn't copy one. Inline images sidestep this entirely instead -
`resolveOutgoingInlineImages()` now takes an explicit `accountId` and uploads directly under the
target account, since those blobs are freshly created at send time anyway.

**S/MIME is explicitly blocked when sending as a pinned identity** (new restriction, not in the
original sketch): S/MIME signing is tied to the EGroupware account's own stored certificate
(`smimeEncryptBody()`'s own `@param profileID` docblock - the credential lookup is keyed by acc_id,
not accountId), and there is no certificate - or any other admin-configurable identity data at all -
for a pinned shared mailbox. Silently signing with the *viewer's own* certificate while the message
claims a different From address would be a genuine spoofing-flavoured bug, not a missing feature, so
`sendNewEmail()` now throws a clear `JmapUserError` up front instead.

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
  members too (expected, since it's just an ordinary message in a shared mailbox).
- The `Blob/copy` attachment-remapping step above, end to end, against real Stalwart - unit-tested
  with a fake client only so far.

## Identity/signature architecture findings (2026-12-29, Ralf's own follow-up question)

Researched while designing Phase 3's synthetic identity, and directly motivated a separate, already
-applied fix (see below) - not itself part of the pinned-mailbox feature, but the same investigation:

- Mail identities (`egw_ea_identities`, `Mail\Account::identities()`/`save_identity()`) are scoped
  to a real `Mail\Account` row (`acc_id`) - **a Stalwart group-mailbox has no such row today**, so
  there was no EGroupware-native place for an admin to configure a default "From name / signature"
  for one at all. **DONE (2026-12-30), per Ralf's explicit follow-up ask**: `Mail\Account::
  groupIdentity($email)` (`api/src/Mail/Account.php`) - prefers an identity an admin/user already
  created for this exact email (found by `ident_email`, never duplicated), else auto-creates one
  scoped to the group's own NEGATIVE account id (`egw_ea_identities.acc_id` has no FK to
  `egw_ea_accounts`, confirmed via its schema - `save_identity()`'s own `acc_id` guard was loosened
  from `> 0` to `empty()` for exactly this), reusing every existing admin/user identity-editing UI
  for free. No default-signature *template* exists to copy for this (or any brand-new personal
  mailbox either - confirmed by reading `save_identity()`/`admin_mail.inc.php::add()`: a fresh
  identity's signature just starts empty) - "created from the default signature, like any other
  mailbox" means exactly that normal empty starting state, nothing more.
  Finding the group FROM its email turned out to be the hard part: `Api\Accounts::name2id($email,
  'account_email', 'g')` looks right but isn't - that case always queries the CONTACTS table, and a
  group has no addressbook contact; the group's own `egw_mailaccounts` "E-Mail" admin field isn't
  it either, because `Stalwart::group()`'s own `emailAddress` is explicitly commented out ("is
  server-set by name and domainId") - a `GROUP_SYNC_MAILBOX`'s REAL address is always
  `name2stalwart($account_lid).'@'.$domain`, independent of whatever was typed into that field
  (found live testing against this session's own `claude_test_group_mailbox` test group, whose
  admin-typed email never matched its real Stalwart address at all). `Stalwart::
  groupByAclIdentifier($email)` already does the correct reverse lookup (a `name2stalwart()` scan
  over every group) - reused directly via `admin_cmd_edit_group::stalwartSmtp()`'s own "find a
  multi-user Stalwart-backed mail account" pattern, rather than duplicating either.
  The identity editor currently has no *listing* path for a group's own identity though (every
  existing enumeration, `Account::identities()` included, inner-JOINs against `egw_ea_accounts`,
  which a group has no row in) - the row can be created and read by email, but an admin wanting to
  edit its realname/signature afterward has no UI to find it in yet; flagged to Ralf as a smaller,
  separate follow-up, not blocking this one.
- Placeholder resolution (`Account::replace_placeholders()`) already merges against the
  **currently logged-in user's own contact**, not the mail account's owner - so a shared mailbox
  having no addressbook entry of its own was never actually a problem for its signature placeholders.
- The real spoofing risk flagged by Ralf wasn't a pinned-mailbox concern at all, but the inverse:
  **`Mail\Account::save_identity()` (`api/src/Mail/Account.php:1280-1311`) does zero validation of
  `ident_email`** - a user can type any address into their own personal account's identity. For a
  genuine Stalwart/real-JMAP account this is *mostly* harmless in practice: the interactive compose
  path (`resolveComposeContext()`) always re-resolves against Stalwart's own native `Identity/get`
  and hard-fails with "No matching mail server identity found" if there's no match - but the admin's
  **`acc_further_identities` setting** (`admin/inc/class.admin_mail.inc.php`) still let an admin pick
  "1 = allow users to create further identities" (arbitrary free text) for a Stalwart-backed account,
  which can only ever end in that same user-visible send-time error, never a working identity. Fixed
  (`admin/inc/class.admin_mail.inc.php`, right after the `acc_further_identities` select's own
  `sel_options` assignment): option `1` is now removed from the select whenever
  `acc_imap_type` is a `Mail\Imap\Jmap` (or `Stalwart`) account, downgrading a stale already-saved
  `1` to `0` ("forbid") so the select never renders/submits a now-invalid value - leaving only
  `0` (forbid) and `2` (aliases only, which Stalwart *does* already recognize) selectable. Classic
  IMAP-shim accounts are untouched - they have no native-identity validation at all, so "arbitrary"
  remains a meaningful (if still unvalidated) admin choice there.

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
