/**
 * Build one level's worth of Et2Tree node data from JMAP Mailbox objects - the client-side
 * counterpart of mail_tree.inc.php's getTree()/setOutStructure(), for the lazy per-level
 * folder-tree loading path (see doc/ai/projects/mail-folder-tree-jmap.md).
 *
 * A standalone module (not a MailApp method) so it stays trivially unit-testable - same
 * reasoning as attachmentIndex.ts.
 *
 * Field names match the base Etemplate Tree widget's own constants (Api\Etemplate\Widget\Tree::
 * VALUE/LABEL/TITLE/CHILDREN/AUTOLOAD_CHILDREN - `value`/`label`/`title`/`children`/`hasChildren`),
 * not a mail-specific convention - mail/src/Tree.php (which used to redefine these as `id`/`text`/
 * `tooltip`/`item`/`child`) was removed 2026-09-08 so mail_tree.inc.php and this file both use the
 * same constants every other app's tree-building code already does. Et2Tree.ts's
 * _optionTemplate()/getLabel()/hasChildren()/etc. all still support the old mail-specific naming
 * too (several callers elsewhere still use it), so this is purely a naming alignment, not a
 * behavior change.
 *
 * @link https://www.egroupware.org
 * @author EGroupware GmbH [info@egroupware.org]
 * @copyright (c) 2026 by EGroupware GmbH <info-AT-egroupware.org>
 * @package mail
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

/** One node as returned by JmapShim::mailboxGet()/Api\Mail\Jmap's Mailbox/get (real JMAP) */
export interface JmapMailboxNode
{
	id : string;
	name : string;
	parentId : string | null;
	sortOrder? : number;
	isSubscribed : boolean;
	totalEmails? : number;
	unreadEmails? : number;
	role : string | null;
	hasChildren? : boolean;
	/**
	 * Only ever computed for a namespace-root candidate (see isNamespaceRootName()) when
	 * subscribedOnly is in effect - see buildFolderLevel()'s isVisibleNamespaceRoot() for why
	 * hasChildren alone isn't enough there. Undefined for every other node, and for a namespace
	 * root on the local shim (JmapShim.php pre-filters those server-side instead, see
	 * namespaceRootsMissingFrom()) - undefined is deliberately treated as "trust it", not "false".
	 */
	hasSubscribedChildren? : boolean;
	/**
	 * Whether ACL (folder access-rights) editing is available for this account - only ever set on
	 * the account's own top-level INBOX entry (ACL editing is an account-level feature, never
	 * per-folder), see MailJmap.resolveAclCapable()/JmapShim::mailboxNode()'s "Set Acl capability
	 * for INBOX" precedent. Undefined everywhere else.
	 */
	aclCapable? : boolean;
	/**
	 * Whether this IS the shared/other-users namespace root itself - server-computed (JmapShim::
	 * mailboxNode()'s own isBareNamespaceRoot(), via the account's real advertised NAMESPACE prefix
	 * when it has one) so isNamespaceRootMailbox() below doesn't have to guess from the literal
	 * mailbox name alone. Undefined for every other node, and for every real-JMAP/Stalwart mailbox
	 * (no such concept there at all) - isNamespaceRootMailbox() falls back to isNamespaceRootName()
	 * in both cases.
	 */
	isNamespaceRoot? : boolean;
	/**
	 * Explicitly non-selectable regardless of isNamespaceRoot - unlike that field, setting this
	 * does NOT opt into isVisibleNamespaceRoot()'s "must not be a dead end" visibility rule, so a
	 * synthetic placeholder node (eg. one entry per JMAP account shared with us, see
	 * MailJmap.getMailboxChildren()'s shared-accounts handling) can be shown with hasChildren:false
	 * without being filtered out the way an empty namespace root deliberately is. Undefined
	 * (falsy) for every ordinary mailbox.
	 */
	noSelect? : boolean;
	/**
	 * Real IMAP \Noselect LIST attribute (JmapShim::mailboxNode()) - false for a container that
	 * isn't itself a real mailbox (eg. a Stalwart-IMAP shared account's bare "user/<name>@<domain>"
	 * owner node, whose actual Inbox is the separate "INBOX" child beneath it) even though it's
	 * NOT the synthetic namespace root itself (isNamespaceRootMailbox() is false for it - only the
	 * literal "user"/"shared" root matches that). Undefined (trust it selectable) for every real-
	 * JMAP/Stalwart mailbox, which has no such concept at all.
	 */
	isSelectable? : boolean;
}

export interface BuildFolderLevelOptions
{
	/** drop mailboxes with isSubscribed:false from this level */
	subscribedOnly? : boolean;
	/**
	 * classic mail_tree.inc.php only ever special-cases folder icons/names (Trash, Sent,
	 * Templates, ...) at the account root or INBOX's own direct children - never at any deeper
	 * level, even for a folder that happens to carry a matching name/role. Defaults to false
	 * (safe default for callers that don't pass it, eg. tests) - MailApp.buildFolderLevelData()
	 * always computes and passes this explicitly.
	 */
	isTopLevel? : boolean;
}

/**
 * mail's tree-node id ("profileID::canonical/path", stored under `value` - Api\Etemplate\Widget\
 * Tree::ID) is a different scheme from the raw JMAP Mailbox id (base64(path) for the local shim,
 * an opaque server-assigned string for real JMAP/Stalwart) - it's what the rest of the app
 * (changeFolder(), NextMatch's selectedFolder filter, MailJmap.getRows()'s own folder-path
 * parsing) already expects. Every node keeps its raw JMAP id too (under `jmapId`), purely so a
 * *later* expand of that same node can pass it straight back as getMailboxChildren()'s parentId
 * without having to re-derive it - Stalwart's opaque ids in particular can't be reconstructed from
 * a path at all.
 */
export interface FolderTreeNode
{
	value : string;
	jmapId : string;
	label : string;
	title : string;
	checked : boolean;
	hasChildren : boolean;
	children : any[];
	badge? : number;
	im0 : string;
	im1 : string;
	im2 : string;
	/** only ever set true - see buildNode()'s INBOX auto-open comment; omitted (not false)
	 *  otherwise, so it never fights Et2Tree.ts's own openStatePreference-driven state */
	open? : true;
	/**
	 * `acl` only ever set on the account's own top-level INBOX node - MailApp.aclEnabled() (mail/js/
	 * app.ts) reads node.data.acl to decide whether to show the "Edit folder ACL" tree action,
	 * matching classic mail_tree.inc.php's exact node shape (its own "Set Acl capability for
	 * INBOX" comment) so that method needed no changes at all for the JMAP-native tree.
	 *
	 * `noSelect` only ever set true on a namespace-root node (see icons()'s isNamespaceRoot
	 * param) - classic mail_tree.inc.php marked the same nodes via a dedicated
	 * folderNoSelectClosed/folderNoSelectOpen icon, which MailApp.changeFolder() (mail/js/app.ts)
	 * used to detect and block selection of; the JMAP-native tree instead keeps the "people" icon
	 * for these nodes (ralf's explicit ask) and signals non-selectability via this flag instead, so
	 * changeFolder() reads node.data.noSelect rather than guessing from the icon name.
	 */
	data? : {acl? : boolean, noSelect? : boolean};
}

// role -> bootstrap-icon name, i.e. the RIGHT-hand (already-translated) side of Api\Image::find()'s
// $global2bootstrap map (api/src/Image.php) - eg. 'dhtmlxtree/MailFolderTrash' => 'trash' there,
// used here as just 'trash' directly, skipping the legacy "dhtmlxtree/" alias indirection that
// classic mail_tree.inc.php still goes through for historical reasons. "templates"/"outbox" are
// EGroupware-specific extensions (see roleFor()'s docblock, mail/src/JmapShim.php): neither has
// an IMAP SPECIAL-USE attribute or a JMAP role at all - JmapShim resolves them server-side via the
// account's own acc_folder_template/acc_folder_outbox config, and for a real JMAP server
// (Stalwart, no equivalent mechanism) MailJmap.getMailboxChildren() (mail/js/jmap.ts) matches by
// the account's own configured folder name (from the JMAP bootstrap payload) before this shape
// even reaches buildNode() - so `mailbox.role` is already correctly set by the time it gets here
// for both backends, no name-guessing needed in this shared code.
const ROLE_ICON_NAMES : Record<string, string> = {
	trash: 'trash',
	sent: 'send',
	drafts: 'pencil-square',
	junk: 'exclamation-octagon',
	templates: 'file-earmark-text',
	outbox: 'upload',
	archive: 'archive',
};

/**
 * @param role
 * @param isNamespaceRoot the shared/other-users namespace root ("user"/"shared" - see
 *  buildFolderLevel()'s own isVisibleNamespaceRoot()) gets its own icon regardless of role (it
 *  never has one anyway - it's a structural navigation doorway, not a real mailbox)
 * @param egw only .image(name, app) is used, kept minimal so callers/tests don't need a full
 *  egw instance (same pattern attachmentIndex.ts's renderAttachmentIndex() uses)
 */
function icons(role : string | null, isNamespaceRoot : boolean, egw : { image(name : string, app? : string) : string })
{
	if (role === 'inbox')
	{
		const home = egw.image('download', 'mail');
		return {im0: home, im1: home, im2: home};
	}
	if (isNamespaceRoot)
	{
		const people = egw.image('people', 'mail');
		return {im0: people, im1: people, im2: people};
	}
	const roleIcon = role && ROLE_ICON_NAMES[role] ? egw.image(ROLE_ICON_NAMES[role], 'mail') : null;
	if (roleIcon)
	{
		return {im0: roleIcon, im1: roleIcon, im2: roleIcon};
	}
	return {
		im0: egw.image('folder2', 'mail'),
		im1: egw.image('folder2-open', 'mail'),
		im2: egw.image('folder2', 'mail'),
	};
}

type Egw = { image(name : string, app? : string) : string, lang(key : string) : string };

// role -> lang() key for special-folder label translation, matching classic mail_tree.inc.php's
// own lang($key)/lang($folderName) calls (setOutStructure()) - a JMAP-native server may return an
// already-localized/custom Mailbox.name (this project's own Stalwart test account happens to
// store German names directly), but JmapShim (the local plain-IMAP shim) always reports the
// server's own literal English IMAP name, which was never translated without this.
const ROLE_LABEL_KEYS : Record<string, string> = {
	inbox: 'INBOX', trash: 'Trash', sent: 'Sent', drafts: 'Drafts', junk: 'Junk',
	templates: 'Templates', outbox: 'Outbox', archive: 'Archive',
};

// Fixed top-level display order (ralf's explicit spec, confirmed independent of the folder's
// actual name/translation): INBOX, then these special-role folders in this exact sequence, then
// every other folder alphabetically, then the shared/other-users namespace root last.
const TOP_LEVEL_SORT_ORDER : Record<string, number> = {
	inbox: 0, drafts: 1, templates: 2, sent: 3, trash: 4, junk: 5, outbox: 6,
};

// the shared/other-users namespace root ("user" on Dovecot/JmapShim's local shim, "shared" on a
// real JMAP server like Stalwart) is a structural navigation doorway, not a real mailbox - it
// never has a role, is matched purely by its literal (untranslated) name, same convention used
// throughout this file (sortTopLevel(), buildFolderLevel()'s own visibility exemption, buildNode()'s
// icon choice)
export function isNamespaceRootName(name : string) : boolean
{
	return ['user', 'shared'].includes((name || '').toLowerCase());
}

/**
 * Whether `mailbox` IS the shared/other-users namespace root itself - prefers the server-computed
 * `isNamespaceRoot` field (JmapShim only, see JmapMailboxNode's own docblock) when present, falling
 * back to the literal-name heuristic above otherwise (every real-JMAP/Stalwart mailbox, which never
 * sets that field at all). Found live 2026-10-12 (Stefan Unverricht, a real customer's own Cyrus
 * `altnamespace`-style install): isNamespaceRootName()'s literal "user"/"shared" match alone never
 * recognized a server whose real NAMESPACE prefix is something else entirely (eg. "Other Users"),
 * sorting it alphabetically instead of always last (sortTopLevel()).
 */
export function isNamespaceRootMailbox(mailbox : JmapMailboxNode) : boolean
{
	return mailbox.isNamespaceRoot ?? isNamespaceRootName(mailbox.name);
}

/**
 * Whether `path` IS, exactly, a shared/other-user's own bare owner directory ("user/<name>", or
 * Stalwart-IMAP's "user/<name>@<domain>") - one level IN from the bare "user"/"shared" namespace
 * root itself (isNamespaceRootName()). PHP counterpart: JmapShim::isBareSharedOwnerPath() (see its
 * own docblock on why a server whose bare owner path IS directly selectable, eg. this install's
 * classic Dovecot shared-namespace setup, must be completely unaffected by anything gated on
 * this) - used here purely for DISPLAY: exempting this node from the ordinary `isSelectable`-
 * driven noSelect marking (clicking it must still work, since the server transparently falls back
 * to that owner's own INBOX - see withSharedOwnerInboxFallback()), and folding its own INBOX
 * child into this single row instead of showing both (found live 2026-12-07, ralf: "while case
 * 1.+2. is as expected, 3. is NOT" - a merged single clickable row, same UX as every other case).
 */
export function isBareOwnerPath(path : string) : boolean
{
	const parts = (path || '').split('/');
	return parts.length === 2 && parts[1] !== '' && isNamespaceRootName(parts[0]);
}

/**
 * Sort a level's sibling JMAP Mailbox nodes into TOP_LEVEL_SORT_ORDER's fixed sequence:
 * INBOX/Drafts/Templates/Sent/Trash/Junk/Outbox in that exact order, then every other folder
 * alphabetically by name, then the shared/other-users namespace root ("user" on Dovecot/JmapShim's
 * local shim, "shared" on a real JMAP server like Stalwart) always last - ralf's explicit spec.
 * Not scoped to any particular depth: used for the account's own top level/INBOX's own children
 * (MailJmap.getMailboxChildren()) and equally for any shared/other-user mailbox's own special-
 * folder set nested deeper in the tree, wherever the server actually tagged a sibling with a role
 * (see buildNode()'s own docblock on why a role at any depth is trustworthy). Mutates `list`
 * in place.
 */
export function sortTopLevel(list : JmapMailboxNode[]) : void
{
	const priority = (m : JmapMailboxNode) : number =>
	{
		if (m.role && m.role in TOP_LEVEL_SORT_ORDER) return TOP_LEVEL_SORT_ORDER[m.role];
		if (isNamespaceRootMailbox(m)) return 8;
		return 7;
	};
	list.sort((a, b) =>
	{
		const pa = priority(a), pb = priority(b);
		return pa !== pb ? pa - pb : (pa === 7 ? (a.name || '').localeCompare(b.name || '') : 0);
	});
}

/**
 * Build one FolderTreeNode, used by buildFolderLevel() for one level at a time. `children`/
 * `hasChildren` are left at their lazy-loading defaults (empty/"assume expandable", see
 * buildFolderLevel()'s docblock).
 *
 * @param mailbox
 * @param profileID owning mail account's profile id
 * @param path this node's own canonical "/"-joined path (already including its own name)
 * @param egw only .image(name, app) is used, kept minimal so callers/tests don't need a full
 *  egw instance (same pattern attachmentIndex.ts's renderAttachmentIndex() uses)
 * @param isTopLevel only gates the auto-open behaviour below (the current account's OWN INBOX
 *  should auto-expand, not every shared/other-user mailbox's own INBOX nested somewhere in the
 *  tree) - label/icon treatment uses mailbox.role unconditionally regardless of depth (see below).
 */
function buildNode(mailbox : JmapMailboxNode, profileID : string, path : string, egw : Egw, isTopLevel : boolean,
	ownerLabel? : string) : FolderTreeNode
{
	// A mailbox nested inside a shared/other-user's own namespace (eg. "Shared Folders/name@
	// example.com/INBOX") still has its own genuine special-folder set - the server (real JMAP or
	// JmapShim's roleFor()) already scopes `.role` correctly to the actual special mailbox
	// regardless of depth, it's a per-mailbox protocol semantic, not something scoped to "top of
	// MY OWN account" - classic mail_tree.inc.php only ever special-cased icons/names at the
	// account root or INBOX's own direct children because ITS OWN role detection (an expensive
	// IMAP attribute lookup) was only ever computed there in the first place, not because a
	// deeper role was meaningless; JMAP has no such limitation, role is already known for every
	// mailbox in the same response.
	const role = mailbox.role;
	const roleLabelKey = role ? ROLE_LABEL_KEYS[role] : undefined;
	// classic mail_tree.inc.php always substituted the UI-language translation for a
	// role-identifiable special folder, discarding whatever the account's own real IMAP/JMAP
	// name was - not just a preference, a guarantee that eg. Trash reads the same across every
	// account regardless of what that account's server happens to literally call it
	const label = roleLabelKey ? egw.lang(roleLabelKey) : (ownerLabel ?? mailbox.name);
	// classic mail_tree.inc.php's own tooltip for a role-identifiable folder was the untranslated
	// canonical key (eg. "Trash", not "Papierkorb") - a fixed, language-independent reference to
	// what this folder actually is, regardless of the UI's current language. Only shown when it
	// actually differs from the (possibly translated) label - an identical tooltip is a pointless
	// duplicate, and Et2Tree's own _optionTemplate() already treats an empty string as "no
	// tooltip" (`title=${selectOption.tooltip || selectOption.title || nothing}`). Unaffected by
	// ownerLabel: tooltipCandidate still falls back to the untouched mailbox.name, which already
	// differs from a domain-stripped label - showing the full address as the tooltip, same
	// reasoning as every other "shortened label, full tooltip" case here.
	const tooltipCandidate = roleLabelKey ?? mailbox.name;
	const tooltip = tooltipCandidate !== label ? tooltipCandidate : '';
	const isNamespaceRoot = isNamespaceRootMailbox(mailbox);
	return {
		value: profileID + '::' + path,
		jmapId: mailbox.id,
		label,
		title: tooltip,
		checked: !!mailbox.isSubscribed,
		hasChildren: mailbox.hasChildren !== false,
		children: [],
		// unread count, same information mail_tree.inc.php's classic setOutStructure()
		// showed via a "(n)" label suffix + bold style - a badge is Et2Tree's more modern
		// equivalent (_optionTemplate() already renders selectOption.badge as an sl-badge)
		...(mailbox.unreadEmails ? {badge: mailbox.unreadEmails} : {}),
		// an open mail account's INBOX should always auto-expand alongside it if it has children
		// (ralf's explicit ask) - regardless of whether "profileID::INBOX" happens to also be in
		// the persisted expand-state set (Et2Tree.ts's openStatePreference), since every Dovecot/
		// IMAP account has an INBOX and (per ralf) it always has children in practice. Only ever
		// `true`, never `false` - omitting it otherwise means this can't fight a `true` a later
		// openStatePreference restore pass sets for a NON-inbox node. Gated on isTopLevel (unlike
		// the label/icon above) - only the CURRENT account's own INBOX auto-expands, not every
		// shared/other-user mailbox's own INBOX.
		...(role === 'inbox' && isTopLevel && mailbox.hasChildren !== false ? {open: true} : {}),
		// see FolderTreeNode's own docblock on `data` - only ever set on the account's own
		// top-level INBOX, gated on isTopLevel same as `open` above (a shared/other-user
		// mailbox's own nested INBOX is never what aclEnabled() looks up)
		...(role === 'inbox' && isTopLevel ? {data: {acl: !!mailbox.aclCapable}} : {}),
		// a bare shared-owner path (isBareOwnerPath()) is deliberately exempted even when the real
		// server reports it \Noselect (isSelectable:false) - the server transparently falls back
		// to that owner's own INBOX when this row is actually opened (JmapShim::
		// withSharedOwnerInboxFallback()), so it must stay clickable, not blocked here
		...(isNamespaceRoot || mailbox.noSelect || (mailbox.isSelectable === false && !isBareOwnerPath(path)) ?
			{data: {noSelect: true}} : {}),
		...icons(role, isNamespaceRoot, egw),
	};
}

/**
 * Convert one level's worth of sibling JMAP Mailbox nodes (already fetched via
 * MailJmap.getMailboxChildren()) into mail's Et2Tree node shape.
 *
 * Unlike classic mail_tree.inc.php's ancestor-chain-preserving subscribed-folder filtering (it
 * builds the whole visible tree in one pass, so it must keep an unsubscribed ancestor visible
 * if any of its descendants are subscribed), this filters each level independently as it's
 * lazily fetched - an unsubscribed folder simply isn't shown, along with everything under it,
 * consistent with what "only show subscribed folders" means one level at a time. This is a
 * deliberate scope difference, not an oversight: with lazy per-level loading there's no cheap
 * way to know in advance whether a deeply-nested descendant several levels down is subscribed
 * without eagerly fetching the whole subtree first - exactly what this feature exists to avoid.
 *
 * `hasChildren` (Et2Tree's lazy/expandable flag) is set whenever the JMAP mailbox's own
 * `hasChildren` is true *or unknown* (undefined) - real JMAP (Stalwart) has no "has children" hint
 * at all, so every non-leaf-role mailbox must default to "assume expandable"; Et2Tree's own
 * handleItemLazyLoad() already self-corrects (clears the flag) if a first expand comes back with
 * zero children.
 *
 * @param mailboxes one level's worth of sibling Mailbox nodes
 * @param profileID owning mail account's profile id
 * @param parentPath the expanded parent's own canonical "/"-joined path, '' for the top level -
 *  used to build each child's tree-facing id (see FolderTreeNode's docblock)
 * @param options
 * @param egw only .image(name, app) is used
 * @return Et2Tree node data (base Api\Etemplate\Widget\Tree field names - see FolderTreeNode)
 */
export function buildFolderLevel(mailboxes : JmapMailboxNode[], profileID : string, parentPath : string,
	options : BuildFolderLevelOptions = {}, egw : Egw) : FolderTreeNode[]
{
	// the shared/other-users namespace root ("user" on Dovecot/JmapShim's local shim, "shared" on
	// a real JMAP server like Stalwart) is a structural navigation doorway, not an individually-
	// subscribable mailbox in the normal sense - it's essentially never itself isSubscribed, so
	// the plain isSubscribed filter below would otherwise hide the only way into that whole
	// namespace even when it's genuinely non-empty. An always-visible-but-empty root is exactly as
	// confusing a dead end as a missing one though (ralf's report), so this is its OWN check,
	// never just "not filtered" - gated on hasChildren !== false unconditionally (an empty root
	// must never show, even with subscribedOnly off - eg. the "show all folders" preference or the
	// subscription dialog's own explicit override, see subscriptionLoad()), and additionally on
	// hasSubscribedChildren !== false when subscribedOnly is on. undefined is deliberately treated
	// as "trust it" here (unchanged from before) - the shim only ever OMITS this field entirely for
	// an already-non-empty namespace root it already verified server-side (see
	// unsubscribedPassthroughsMissingFrom()'s own docblock), and real JMAP has no namespace-root
	// concept at all, so this branch never even applies there.
	const isVisibleNamespaceRoot = (mailbox : JmapMailboxNode) =>
		isNamespaceRootMailbox(mailbox) && mailbox.hasChildren !== false &&
		(!options.subscribedOnly || mailbox.hasSubscribedChildren !== false);
	// IMAP lets an accessible folder be a child of one this user can't see/subscribe to at all -
	// not just the namespace root above (the ORIGINAL, narrower version of this same idea), but at
	// ANY depth and ANY name: eg. a specific other user's own folder is itself usually not
	// individually subscribable unless something under it is explicitly granted (ticket #124701 /
	// a colleague's report: no subfolders showed under "user" unless the Inbox itself was also
	// subscribed - one level higher than this exact same gap). Such a folder still needs to show,
	// purely as a structural passthrough, whenever something further beneath it is findable in
	// "subscribed only" mode - server-computed (Api\Mail\Jmap\Imap::mailboxNode()'s
	// hasSubscribedChildren, mirroring unsubscribedPassthroughsMissingFrom()'s own check exactly),
	// but unlike the namespace-root case above, this requires hasSubscribedChildren === true
	// explicitly, not just "not false" - undefined here means "no extra info was computed" (every
	// ordinary unsubscribed mailbox, and every real-JMAP/Stalwart one), which must still fall
	// through to the strict isSubscribed check below, not be waved through by default.
	const isVisiblePassthrough = (mailbox : JmapMailboxNode) =>
		mailbox.hasChildren !== false && mailbox.hasSubscribedChildren === true;
	// mail/js/app.ts has ~10 call sites that hardcode `profileID + '::INBOX'` (canonical uppercase,
	// matching the IMAP protocol's own case-insensitive special mailbox name) to find/select/
	// default to the account's own INBOX node - JmapShim's local shim already canonicalizes to
	// this exact literal server-side (JmapShim::mailboxNode()'s "Set Acl capability for INBOX"
	// neighbourhood: `'name' => $path === 'INBOX' ? 'INBOX' : $leafName`), but real JMAP/Stalwart's
	// own Mailbox.name comes back as whatever display casing the server uses (eg. "Inbox") -
	// without this, the account's own INBOX tree node id would be "profileID::Inbox" for a real
	// JMAP account, silently breaking every one of those lookups (ralf's report: the ACL tree
	// action's own node.data lookup, mail/js/app.ts's aclEnabled(), was the first one caught, but
	// buildRootFolderData()'s INBOX-children-preload optimization matches the exact same
	// pattern and would have silently stopped working for Stalwart too).
	const pathSegment = (mailbox : JmapMailboxNode) => mailbox.role === 'inbox' ? 'INBOX' : mailbox.name;
	// Every IMAP/JMAP account has exactly one INBOX, which must always be shown regardless of its
	// own subscription state (ralf, 2026-10-29: "IMAP spec says Inbox should always be shown,
	// independent if it's really subscribed or not" - some real-world accounts never report INBOX
	// itself as \Subscribed, only its special-use siblings). MailJmap.getRootFolders() already
	// fetches and injects an unsubscribed INBOX into `top` for exactly this reason (see its own
	// docblock) - but without this check it was being filtered straight back out here: its
	// isSubscribed is false (that's the whole point) and hasSubscribedChildren is never computed
	// for it (injected after resolveHasChildren() already ran over the rest of `top`), so
	// isVisiblePassthrough() never waves it through either. Same "a direct fetch looked correct,
	// the UI-level re-filter was the real remaining culprit" pattern as the shared-mailbox
	// isSubscribed fixes documented above - gated on isTopLevel to match every other role==='inbox'
	// special-case in this file (the `open`/`data` handling above), since that's the only depth a
	// real INBOX can ever appear at.
	const isAlwaysVisibleInbox = (mailbox : JmapMailboxNode) => options.isTopLevel && mailbox.role === 'inbox';
	// A shared/other-user's bare owner row (isBareOwnerPath()) IS that user's own Inbox already
	// (buildNode()'s isBareOwnerPath() exemption keeps it directly clickable) - its own real
	// "INBOX" child would otherwise show as a redundant, separately-clickable duplicate of the
	// very row the user just expanded (found live 2026-12-07, ralf: "the unnecessary/extra Inbox
	// node"). Every OTHER real child (eg. a genuinely different shared folder) still shows
	// normally - this only ever drops the exact role==='inbox' entry at this one level.
	const parentIsBareOwner = isBareOwnerPath(parentPath);
	const filtered = (mailboxes || [])
		.filter((mailbox) => !(parentIsBareOwner && mailbox.role === 'inbox'))
		.filter((mailbox) => isNamespaceRootMailbox(mailbox) ? isVisibleNamespaceRoot(mailbox) :
			(isAlwaysVisibleInbox(mailbox) || !options.subscribedOnly || mailbox.isSubscribed ||
				isVisiblePassthrough(mailbox)));
	// Found live 2026-09-14 (ralf, relaying a real user's report): autoloaded subfolders showed
	// in the server's own arbitrary order, not alphabetical-with-special-folders-first. sortTopLevel()
	// (see its own docblock - "not scoped to any particular depth") was extracted specifically so
	// both this lazy per-level build AND the (since-removed, c0505f2dd5) eager whole-tree build would
	// call it - but only the eager build ever actually did; this one never did, so the extraction
	// silently orphaned it here from day one. No test caught it - BuildFolderLevel.test.ts has never
	// asserted anything about sort order. Unconditional (not gated on "does this level contain a
	// role-tagged mailbox", unlike the old eager build's own version of this call): sortTopLevel()
	// already alphabetizes correctly even when NO sibling has a role (every mailbox gets the same
	// priority bucket in that case, see its own comparator), so the gate was never actually needed.
	sortTopLevel(filtered);
	// A shared/other-user's own bare owner row ("user/<name>@<domain>") shows its real IMAP/JMAP
	// name untouched by default - Stalwart-IMAP's naming convention includes the domain ("name@
	// example.com"), unlike the real-JMAP shared-accounts section's own
	// MailJmap.sharedAccountEntries() (mail/js/jmap.ts), which strips it for exactly this reason
	// ("every shared account here is already on the same mail server/domain in practice, so the
	// full address is just noise in the tree" - ralf, 2026-10-29) - same display convention,
	// applied here too (found live 2026-12-07, ralf: "still carries the domain-part of the
	// account"). Only ever computed at the level directly under the namespace root (where owner
	// rows themselves live, not their own subfolders, which keep their real names) - a collision
	// (two owners sharing the same local part before '@') keeps BOTH full, same tie-break as
	// sharedAccountEntries()'s own duplicate handling.
	const ownerLabels = new Map<JmapMailboxNode, string>();
	if (isNamespaceRootName(parentPath))
	{
		const shortNames = new Map<JmapMailboxNode, string>();
		const counts : Record<string, number> = {};
		for (const mailbox of filtered)
		{
			if (isNamespaceRootMailbox(mailbox))
			{
				continue;
			}
			const at = mailbox.name.indexOf('@');
			const short = at > 0 ? mailbox.name.slice(0, at) : mailbox.name;
			shortNames.set(mailbox, short);
			counts[short] = (counts[short] || 0) + 1;
		}
		shortNames.forEach((short, mailbox) =>
		{
			if (counts[short] === 1)
			{
				ownerLabels.set(mailbox, short);
			}
		});
	}
	return filtered.map((mailbox) => buildNode(mailbox, profileID, parentPath ? parentPath + '/' + pathSegment(mailbox) : pathSegment(mailbox), egw,
		!!options.isTopLevel, ownerLabels.get(mailbox)));
}

/**
 * Build a single error leaf for a folder-tree level that failed to load via JMAP with a real,
 * user-facing error (see MailJmap's JmapUserError) - the client-side counterpart of
 * mail_tree.inc.php's treeLeafNoConnectionArray(), used the same way: puts the error text directly
 * into the visible label/tooltip, using the same "no-select" icon variant classic already uses
 * (mail_tree.inc.php:112-114) rather than an ordinary folder icon, so it reads as an error, not a
 * normal (empty) folder.
 *
 * @param profileID owning mail account's profile id
 * @param parentPath the level that failed to load, '' for the top level
 * @param message human-readable error text (MailJmap's JmapUserError#message)
 * @param egw only .image(name, app) is used
 */
/**
 * Build every mailbox's own canonical "/"-joined path and search/display label from a FLAT list
 * of ALL of an account's mailboxes (see MailJmap.getAllMailboxes()) - the one-shot, whole-account
 * counterpart of buildFolderLevel()'s per-level pathSegment()/label logic, used by the FOLDER/
 * folder et2-select fields' client-side search (MailApp.searchFolder(), wired via
 * searchUrl="app.mail.searchFolder") since a folder-name search needs the whole hierarchy up
 * front, unlike the tree's own lazy per-level loading.
 *
 * Path segments and role-label translation exactly match buildFolderLevel()/buildNode() (INBOX's
 * canonical uppercase name, ROLE_LABEL_KEYS translation for a role-identifiable folder), so a
 * search result's value lines up with the same tree node id buildFolderLevel() would have
 * produced for the same mailbox.
 *
 * @param mailboxes every mailbox belonging to one account, in any order (a parent may appear
 *  after its own children in the list - resolved via an id->mailbox map, not list order)
 * @param egw only .lang() is used
 * @return Map from mailbox id to its {path, label} - path is the full "/"-joined canonical path
 *  (eg. "INBOX/Projects/2026"), label is the same shape but with each role-identifiable segment
 *  translated (matching classic getFolderObjects()'s own displayName). A namespace root (see
 *  isNamespaceRootName()) gets an entry like any other mailbox - excluding it, if desired, is
 *  left to the caller, same as buildFolderLevel()'s own namespace-root visibility check being a
 *  separate concern from path-building.
 */
export function buildMailboxPaths(mailboxes : JmapMailboxNode[], egw : { lang(key : string) : string }) : Map<string, { path : string, label : string }>
{
	const byId = new Map(mailboxes.map((m) => [m.id, m]));
	const pathSegment = (mailbox : JmapMailboxNode) => mailbox.role === 'inbox' ? 'INBOX' : mailbox.name;
	const labelSegment = (mailbox : JmapMailboxNode) =>
	{
		const roleLabelKey = mailbox.role ? ROLE_LABEL_KEYS[mailbox.role] : undefined;
		return roleLabelKey ? egw.lang(roleLabelKey) : mailbox.name;
	};
	const resolved = new Map<string, { path : string, label : string }>();
	const resolve = (mailbox : JmapMailboxNode) : { path : string, label : string } =>
	{
		const cached = resolved.get(mailbox.id);
		if (cached) return cached;
		const parent = mailbox.parentId ? byId.get(mailbox.parentId) : undefined;
		const parentResolved = parent ? resolve(parent) : null;
		const result = {
			path: parentResolved ? parentResolved.path + '/' + pathSegment(mailbox) : pathSegment(mailbox),
			label: parentResolved ? parentResolved.label + '/' + labelSegment(mailbox) : labelSegment(mailbox),
		};
		resolved.set(mailbox.id, result);
		return result;
	};
	mailboxes.forEach(resolve);
	return resolved;
}

export function buildErrorNode(profileID : string, parentPath : string, message : string, egw : Egw) : FolderTreeNode
{
	return {
		value: profileID + '::' + (parentPath || 'INBOX'),
		jmapId: '',
		label: message,
		title: message,
		checked: false,
		hasChildren: false,
		children: [],
		im0: egw.image('folderNoSelectClosed', 'mail'),
		im1: egw.image('folderNoSelectOpen', 'mail'),
		im2: egw.image('folderNoSelectClosed', 'mail'),
	};
}
