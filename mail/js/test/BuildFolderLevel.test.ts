import {assert} from "@open-wc/testing";
import {buildErrorNode, buildFolderLevel, JmapMailboxNode} from "../folderTree";

/**
 * Test buildFolderLevel() - converts one level's worth of JMAP Mailbox objects (already fetched
 * via MailJmap.getMailboxChildren()) into Et2Tree's node shape for mail's lazy per-level
 * folder-tree loading (see doc/ai/projects/mail-folder-tree-jmap.md).
 *
 * Pure data transform, no DOM/network involved - only minimal egw.image()/lang() stubs are needed.
 */

const egw = {
	image: (name : string, app? : string) => `https://example.com/${app}/${name}.svg`,
	lang: (key : string) => `translated(${key})`,
};

function mailbox(overrides : Partial<JmapMailboxNode>) : JmapMailboxNode
{
	return {
		id: "jmap-opaque-id",
		name: "Folder",
		parentId: null,
		isSubscribed: true,
		role: null,
		hasChildren: undefined,
		...overrides,
	};
}

/** build() wraps buildFolderLevel() with a fixed profileID/parentPath, since most tests here
 *  only care about the per-mailbox fields, not the id-construction itself (that's covered by
 *  its own describe() block below). Defaults isTopLevel:true - most of these tests are exactly
 *  about the top-level role-based icon/label behaviour; its own describe() block below covers
 *  the isTopLevel:false restriction specifically. */
function build(mailboxes : JmapMailboxNode[], options : { subscribedOnly? : boolean, isTopLevel? : boolean } = {})
{
	return buildFolderLevel(mailboxes, "42", "", {isTopLevel: true, ...options}, egw);
}

describe("buildFolderLevel()", () =>
{
	it("maps a plain mailbox to the base Etemplate Tree field names (label/title/children)", () =>
	{
		const [node] = build([mailbox({name: "Inbox"})]);

		assert.equal(node.label, "Inbox");
		assert.equal(node.title, "", "no role - tooltip would equal the label, so it's omitted");
		assert.deepEqual(node.children, []);
	});

	it("sets checked from isSubscribed", () =>
	{
		const [subscribed] = build([mailbox({isSubscribed: true})]);
		const [unsubscribed] = build([mailbox({isSubscribed: false})]);

		assert.isTrue(subscribed.checked);
		assert.isFalse(unsubscribed.checked);
	});

	it("filters out unsubscribed mailboxes when subscribedOnly is set", () =>
	{
		const nodes = build([
			mailbox({name: "a", isSubscribed: true}),
			mailbox({name: "b", isSubscribed: false}),
		], {subscribedOnly: true});

		assert.equal(nodes.length, 1);
		assert.equal(nodes[0].label, "a");
	});

	it("keeps unsubscribed mailboxes when subscribedOnly is not set", () =>
	{
		const nodes = build([
			mailbox({name: "a", isSubscribed: true}),
			mailbox({name: "b", isSubscribed: false}),
		], {subscribedOnly: false});

		assert.equal(nodes.length, 2);
	});

	/**
	 * Every IMAP/JMAP account has exactly one INBOX, which must always be shown regardless of its
	 * own subscription state (ralf, 2026-10-29: some real-world accounts never report INBOX itself
	 * as subscribed, only its special-use siblings) - MailJmap.getRootFolders() already fetches and
	 * injects an unsubscribed INBOX into `top` for exactly this reason, but without this exemption
	 * it was filtered straight back out here (isSubscribed:false, and hasSubscribedChildren is
	 * never computed for it since it's injected after the rest of the level's own resolution
	 * already ran) - live-reported as "Inbox is still missing" even after the carets themselves
	 * were fixed.
	 */
	it("never filters out the account's own top-level INBOX even when unsubscribed", () =>
	{
		const nodes = build([
			mailbox({name: "INBOX", role: "inbox", isSubscribed: false}),
			mailbox({name: "Drafts", role: "drafts", isSubscribed: false}),
		], {subscribedOnly: true});

		assert.deepEqual(nodes.map((n) => n.label), ["translated(INBOX)"]);
	});

	it("does not exempt a role=inbox mailbox at a deeper level (isTopLevel:false)", () =>
	{
		const nodes = buildFolderLevel([
			mailbox({name: "INBOX", role: "inbox", isSubscribed: false}),
		], "42", "user/someone", {subscribedOnly: true, isTopLevel: false}, egw);

		assert.equal(nodes.length, 0, "a nested INBOX-like node is not the account's own top-level INBOX");
	});

	/**
	 * The shared/other-users namespace root ("user"/"shared") is a structural navigation doorway,
	 * essentially never itself isSubscribed - subscribedOnly must never hide it, since JmapShim
	 * already only reports it here when it has real accessible children (see
	 * JmapShim::namespaceRootsMissingFrom()'s own docblock). Real regression found live: acc_id=42's
	 * "user" sibling of INBOX still disappeared after the server-side fix, because this client-side
	 * filter had the exact same gap.
	 */
	it("never filters out the namespace root even when unsubscribed", () =>
	{
		const nodes = build([
			mailbox({name: "INBOX", role: "inbox", isSubscribed: true}),
			mailbox({name: "user", isSubscribed: false}),
			mailbox({name: "Sent", role: "sent", isSubscribed: false}),
		], {subscribedOnly: true});

		assert.deepEqual(nodes.map((n) => n.label), ["translated(INBOX)", "user"]);
	});

	/**
	 * Belt-and-braces: the namespace-root subscribedOnly exemption above must not resurrect a
	 * namespace root with no children at all (hasChildren === false) - an always-visible-but-empty
	 * "user"/"shared" entry is exactly the confusing dead end this whole exemption must avoid.
	 */
	it("still filters out an unsubscribed namespace root with no children", () =>
	{
		const nodes = build([
			mailbox({name: "INBOX", role: "inbox", isSubscribed: true}),
			mailbox({name: "user", isSubscribed: false, hasChildren: false}),
		], {subscribedOnly: true});

		assert.deepEqual(nodes.map((n) => n.label), ["translated(INBOX)"]);
	});

	/**
	 * Generalization of the namespace-root exemption above (ticket #124701 / a colleague's
	 * "Munser" report): ANY unsubscribed mailbox, not just "user"/"shared" by name, must still
	 * show if the server explicitly says something further beneath it is findable in
	 * "subscribed only" mode (Api\Mail\Jmap\Imap::mailboxNode()'s hasSubscribedChildren) - eg. a
	 * specific other user's own folder under "user", itself never individually subscribed, with
	 * only a deeply-nested descendant actually subscribed.
	 */
	it("keeps an arbitrary unsubscribed mailbox when the server says it has subscribed children", () =>
	{
		const nodes = build([
			mailbox({name: "INBOX", role: "inbox", isSubscribed: true}),
			mailbox({name: "otherperson", isSubscribed: false, hasSubscribedChildren: true}),
		], {subscribedOnly: true});

		assert.deepEqual(nodes.map((n) => n.label), ["translated(INBOX)", "otherperson"]);
	});

	/**
	 * hasSubscribedChildren undefined (never computed - real JMAP/Stalwart, or an ordinary
	 * mailbox the shim never needed to check) must NOT be treated as an automatic pass for a
	 * regular (non-namespace-root) mailbox - unlike the namespace-root case, where undefined is
	 * deliberately trusted. Otherwise every real-JMAP mailbox with an unknown hasChildren hint
	 * would bypass subscribedOnly filtering entirely.
	 */
	it("still filters out an arbitrary unsubscribed mailbox when hasSubscribedChildren is unset", () =>
	{
		const nodes = build([
			mailbox({name: "INBOX", role: "inbox", isSubscribed: true}),
			mailbox({name: "otherperson", isSubscribed: false}),
		], {subscribedOnly: true});

		assert.deepEqual(nodes.map((n) => n.label), ["translated(INBOX)"]);
	});

	it("marks hasChildren=true when the mailbox's own hasChildren is true", () =>
	{
		const [node] = build([mailbox({hasChildren: true})]);
		assert.isTrue(node.hasChildren);
	});

	it("marks hasChildren=true when the mailbox's own hasChildren is unknown (real JMAP has no such hint)", () =>
	{
		const [node] = build([mailbox({hasChildren: undefined})]);
		assert.isTrue(node.hasChildren, "a guaranteed-leaf folder just briefly shows an expand affordance that Et2Tree's own lazy-load self-corrects on first (empty) expand");
	});

	it("marks hasChildren=false only when the mailbox's own hasChildren is explicitly false", () =>
	{
		const [node] = build([mailbox({hasChildren: false})]);
		assert.isFalse(node.hasChildren);
	});

	it("sets a badge from unreadEmails, and omits it when zero", () =>
	{
		const [withUnread] = build([mailbox({unreadEmails: 5})]);
		const [noUnread] = build([mailbox({unreadEmails: 0})]);

		assert.equal(withUnread.badge, 5);
		assert.isUndefined(noUnread.badge);
	});

	it("uses the inbox icon for role=inbox", () =>
	{
		const [node] = build([mailbox({role: "inbox"})]);
		assert.include(node.im0, "download");
	});

	/**
	 * An open mail account's INBOX should always auto-expand alongside it if it has children,
	 * regardless of whether "profileID::INBOX" happens to also be in the persisted expand-state
	 * set - every Dovecot/IMAP account has an INBOX and (per ralf) it always has children in
	 * practice, so this shouldn't need a manual re-expand click every time.
	 */
	it("auto-opens INBOX when it has children, but not otherwise", () =>
	{
		const [withChildren] = build([mailbox({role: "inbox", hasChildren: true})]);
		const [unknownChildren] = build([mailbox({role: "inbox", hasChildren: undefined})]);
		const [noChildren] = build([mailbox({role: "inbox", hasChildren: false})]);

		assert.isTrue(withChildren.open);
		assert.isTrue(unknownChildren.open, "hasChildren unknown (real JMAP) still assumes expandable, same as `hasChildren`");
		assert.isUndefined(noChildren.open);
	});

	it("does not auto-open a non-inbox folder, even one with children", () =>
	{
		const [trash] = build([mailbox({role: "trash", hasChildren: true})]);
		const [plain] = build([mailbox({role: null, hasChildren: true})]);

		assert.isUndefined(trash.open);
		assert.isUndefined(plain.open);
	});

	it("does not auto-open INBOX at a deeper level (isTopLevel:false)", () =>
	{
		const [node] = buildFolderLevel([mailbox({role: "inbox", hasChildren: true, name: "INBOX"})],
			"42", "Archives/2020", {isTopLevel: false}, egw);

		assert.isUndefined(node.open);
	});

	/**
	 * Uses the RESOLVED bootstrap-icon name directly (the right-hand side of Api\Image::find()'s
	 * $global2bootstrap map, api/src/Image.php - eg. "dhtmlxtree/MailFolderTrash" => "trash"),
	 * not the legacy "dhtmlxtree/..." alias classic mail_tree.inc.php still goes through.
	 */
	it("uses the matching special-folder icon for trash/sent/drafts/junk/templates/outbox/archive roles", () =>
	{
		const [trash] = build([mailbox({role: "trash"})]);
		const [sent] = build([mailbox({role: "sent"})]);
		const [drafts] = build([mailbox({role: "drafts"})]);
		const [junk] = build([mailbox({role: "junk"})]);
		const [templates] = build([mailbox({role: "templates"})]);
		const [outbox] = build([mailbox({role: "outbox"})]);
		const [archive] = build([mailbox({role: "archive"})]);

		assert.include(trash.im0, "trash");
		assert.include(sent.im0, "send");
		assert.include(drafts.im0, "pencil-square");
		assert.include(junk.im0, "exclamation-octagon");
		assert.include(templates.im0, "file-earmark-text");
		assert.include(outbox.im0, "upload");
		assert.include(archive.im0, "archive");
	});

	it("uses the people icon for the shared/other-users namespace root ('user'/'shared'), regardless of case", () =>
	{
		const [user] = build([mailbox({name: "user", role: null})]);
		const [shared] = build([mailbox({name: "Shared", role: null})]);
		const [notARoot] = build([mailbox({name: "username", role: null})]);

		assert.include(user.im0, "people");
		assert.include(shared.im0, "people");
		assert.notInclude(notARoot.im0, "people", "must match the literal namespace-root name only, not a substring/prefix");
	});

	/**
	 * Regression test: a namespace root keeps its "people" icon (ralf's explicit ask, see above),
	 * so MailApp.changeFolder() (mail/js/app.ts) can no longer detect non-selectability from the
	 * icon name the way it does for classic mail_tree.inc.php's server-rendered NoSelect icon.
	 * data.noSelect is the JMAP-native tree's own signal for that instead - without it,
	 * changeFolder() treats a namespace root as a real, selectable mailbox and applies it as
	 * selectedFolder, which is what triggered the original freeze this test guards against.
	 */
	it("flags a namespace root as data.noSelect, but never a regular folder", () =>
	{
		const [user] = build([mailbox({name: "user", role: null})]);
		const [notARoot] = build([mailbox({name: "username", role: null})]);
		const [inbox] = build([mailbox({role: "inbox"})]);

		assert.isTrue(user.data?.noSelect);
		assert.isUndefined(notARoot.data?.noSelect);
		assert.isUndefined(inbox.data?.noSelect);
	});


	/**
	 * Classic mail_tree.inc.php always substituted the UI-language lang() translation for a
	 * role-identifiable special folder, discarding the account's own real IMAP/JMAP name - not a
	 * preference, a guarantee that eg. Trash reads the same across every account regardless of
	 * what that particular account's server happens to literally call it (some accounts' real
	 * folder names are already in the UI language, some aren't - passing the raw name through
	 * unconditionally, as buildNode() briefly did, showed inconsistent per-account translation).
	 */
	it("translates the label for role-identifiable special folders, discarding the raw name", () =>
	{
		const [inbox] = build([mailbox({role: "inbox", name: "Posteingang"})]);
		const [trash] = build([mailbox({role: "trash", name: "Papierkorb"})]);
		const [templates] = build([mailbox({role: "templates", name: "Vorlagen"})]);

		assert.equal(inbox.label, "translated(INBOX)");
		assert.equal(trash.label, "translated(Trash)");
		assert.equal(templates.label, "translated(Templates)");
	});

	/**
	 * Classic mail_tree.inc.php's own tooltip for a role-identifiable folder was the untranslated
	 * canonical key (eg. "Trash"), not the lang()-translated label ("Papierkorb") - a fixed,
	 * language-independent reference to what the folder actually is. INBOX was the one exception:
	 * its tooltip was translated too, same as its label.
	 */
	it("uses the untranslated role key as tooltip when it differs from the translated label", () =>
	{
		const [trash] = build([mailbox({role: "trash", name: "Papierkorb"})]);

		assert.equal(trash.title, "Trash", "must be the raw canonical key, not translated(Trash)");
	});

	it("omits the tooltip (empty string) whenever it would be identical to the label", () =>
	{
		const [plain] = build([mailbox({role: null, name: "Projects"})]);

		assert.equal(plain.label, "Projects");
		assert.equal(plain.title, "", "raw name already equals the label - no point duplicating it");
	});

	it("keeps the raw name for a folder with no role at all", () =>
	{
		const [plain] = build([mailbox({role: null, name: "Projects"})]);

		assert.equal(plain.label, "Projects");
	});

	it("translates the label for an archive-role folder too, discarding the raw name", () =>
	{
		const [archive] = build([mailbox({role: "archive", name: "Archives"})]);

		assert.equal(archive.label, "translated(Archive)");
	});

	it("falls back to the generic folder icon for a plain (non-special) folder", () =>
	{
		const [node] = build([mailbox({role: null})]);
		assert.include(node.im0, "folder2");
		assert.include(node.im1, "folder2-open");
	});

	it("returns an empty array for an empty/missing input", () =>
	{
		assert.deepEqual(build([]), []);
		assert.deepEqual(buildFolderLevel(undefined as any, "42", "", {}, egw), []);
	});

	/**
	 * Classic mail_tree.inc.php only ever special-cased folder icons/names at the top level
	 * because ITS OWN role detection (an expensive IMAP attribute lookup) was only ever computed
	 * there - not because a deeper role was meaningless. JMAP has no such limitation: a real or
	 * shim-reported role is trustworthy at any depth (eg. a shared/other-user mailbox's own
	 * INBOX/Trash, several levels deep under "Shared Folders"), so label/icon treatment now
	 * applies regardless of isTopLevel. Only the INBOX auto-open behaviour stays isTopLevel-gated
	 * (see the "does not auto-open INBOX at a deeper level" test above) - the current account's
	 * own INBOX should auto-expand, not every shared mailbox's own INBOX nested in the tree.
	 */
	describe("isTopLevel:false - label/icon treatment still applies, only auto-open stays gated", () =>
	{
		it("still translates the label and uses the role icon for trash/inbox", () =>
		{
			const [trash] = buildFolderLevel([mailbox({role: "trash", name: "Trash"})], "42", "Archives/2020", {isTopLevel: false}, egw);
			const [inbox] = buildFolderLevel([mailbox({role: "inbox", name: "INBOX"})], "42", "Archives/2020", {isTopLevel: false}, egw);

			assert.equal(trash.label, "translated(Trash)");
			assert.include(trash.im0, "trash");
			assert.include(inbox.im0, "download", "still uses the inbox/home icon");
			assert.isUndefined(inbox.open, "must not auto-open - that's still isTopLevel-gated");
		});
	});

	/**
	 * Regression coverage for a real bug found live 2026-09-14 (ralf, relaying a real user's
	 * report + screenshot): autoloaded subfolders showed in the server's own arbitrary order, not
	 * alphabetical-with-special-folders-first. sortTopLevel() already existed and was designed to
	 * work "not scoped to any particular depth", but got silently disconnected from
	 * buildFolderLevel() during a later refactor (c0505f2dd5) that removed the only OTHER function
	 * that called it - no test here ever asserted anything about order, so nothing caught the gap.
	 */
	describe("sort order", () =>
	{
		it("alphabetizes plain subfolders with no role at all", () =>
		{
			const nodes = build([
				mailbox({name: "Zebra"}), mailbox({name: "apple"}), mailbox({name: "Mango"}),
			]);

			assert.deepEqual(nodes.map((n) => n.label), ["apple", "Mango", "Zebra"]);
		});

		it("puts special (role-tagged) folders first in a fixed order, everything else alphabetical after", () =>
		{
			const nodes = build([
				mailbox({name: "Zebra"}), mailbox({name: "Trash", role: "trash"}),
				mailbox({name: "apple"}), mailbox({name: "Sent", role: "sent"}),
				mailbox({name: "INBOX", role: "inbox"}),
			]);

			assert.deepEqual(nodes.map((n) => n.label),
				["translated(INBOX)", "translated(Sent)", "translated(Trash)", "apple", "Zebra"]);
		});

		it("always sorts the shared/other-users namespace root last, even alphabetically ahead of everything else", () =>
		{
			const nodes = build([
				mailbox({name: "Zebra"}), mailbox({name: "user", hasChildren: true}), mailbox({name: "apple"}),
			]);

			assert.deepEqual(nodes.map((n) => n.label), ["apple", "Zebra", "user"]);
		});

		/**
		 * Found live 2026-10-12 (Stefan Unverricht, a real customer's own Cyrus `altnamespace`-style
		 * install): the server's real "Other Users" NAMESPACE prefix isn't literally "user", so the
		 * old name-only check never recognized it as the namespace root at all - sorted alphabetically
		 * (between "Kalender-Prob" and "RA Ablage" in his own screenshot) instead of always last.
		 * JmapShim::mailboxNode() now computes isNamespaceRoot server-side from the account's real
		 * advertised NAMESPACE prefix - this is the client side of that same fix.
		 */
		it("sorts a differently-named namespace root last too, when the server flags it via isNamespaceRoot", () =>
		{
			const nodes = build([
				mailbox({name: "Zebra"}),
				mailbox({name: "Other Users", hasChildren: true, isNamespaceRoot: true}),
				mailbox({name: "apple"}),
			]);

			assert.deepEqual(nodes.map((n) => n.label), ["apple", "Zebra", "Other Users"]);
		});

		it("still sorts a same-named ('Other Users') folder alphabetically when the server does NOT flag it as a namespace root", () =>
		{
			const nodes = build([
				mailbox({name: "Zebra"}), mailbox({name: "Other Users"}), mailbox({name: "apple"}),
			]);

			assert.deepEqual(nodes.map((n) => n.label), ["apple", "Other Users", "Zebra"]);
		});
	});
});

describe("buildFolderLevel() id construction", () =>
{
	it("builds a top-level id as 'profileID::name', keeping the raw jmapId separately", () =>
	{
		const [node] = buildFolderLevel([mailbox({id: "opaque-1", name: "Sent"})], "42", "", {}, egw);

		assert.equal(node.value, "42::Sent");
		assert.equal(node.jmapId, "opaque-1");
	});

	it("joins onto parentPath with '/' for a nested level", () =>
	{
		const [node] = buildFolderLevel([mailbox({id: "opaque-2", name: "2026"})], "42", "INBOX/Project", {}, egw);

		assert.equal(node.value, "42::INBOX/Project/2026");
	});

	it("never derives id from the (possibly opaque, real-JMAP) jmapId - only from profileID+parentPath+name", () =>
	{
		// a real JMAP (Stalwart) mailbox id is an opaque server-assigned string, not
		// reconstructable into a path at all - the tree-facing id must never depend on it
		const [node] = buildFolderLevel([mailbox({id: "aBcD123", name: "Projects"})], "7", "INBOX", {}, egw);

		assert.equal(node.value, "7::INBOX/Projects");
		assert.equal(node.jmapId, "aBcD123");
	});
});

/**
 * ticket: a shared/other-user's own bare owner directory ("user/<name>", or Stalwart-IMAP's
 * "user/<name>@<domain>") must behave as ONE merged, directly-clickable row showing that user's
 * Inbox - same UX as case 1/2 (Dovecot-shim, real JMAP) - not a dead-end \Noselect container with
 * a separate, redundant "Inbox" child the user has to expand into first (found live 2026-12-07,
 * ralf: "while case 1.+2. is as expected, 3. is NOT" / "the unnecessary/extra Inbox node").
 */
describe("buildFolderLevel() shared-owner bare-path merge (ticket, 2026-12-07)", () =>
{
	it("does not mark a bare owner path noSelect even when isSelectable is false", () =>
	{
		const [owner] = buildFolderLevel(
			[mailbox({name: "userA@example.com", role: null, isSelectable: false})],
			"42", "user", {isTopLevel: false}, egw);

		assert.isUndefined(owner.data?.noSelect);
	});

	it("still marks an ordinary (non-owner) isSelectable:false mailbox noSelect", () =>
	{
		const [node] = buildFolderLevel(
			[mailbox({name: "SomeContainer", role: null, isSelectable: false})],
			"42", "INBOX", {isTopLevel: false}, egw);

		assert.isTrue(node.data?.noSelect);
	});

	it("hides the redundant Inbox child when listing a bare owner path's own children", () =>
	{
		const children = buildFolderLevel(
			[
				mailbox({name: "INBOX", role: "inbox"}),
				mailbox({name: "otherFolder", role: null}),
			],
			"42", "user/userA@example.com", {isTopLevel: false}, egw);

		assert.deepEqual(children.map((n) => n.label), ["otherFolder"]);
	});

	it("keeps a role:'inbox' child visible at any other (non-bare-owner) level", () =>
	{
		const children = buildFolderLevel(
			[
				mailbox({name: "INBOX", role: "inbox"}),
				mailbox({name: "otherFolder", role: null}),
			],
			"42", "user/userA@example.com/Archive", {isTopLevel: false}, egw);

		assert.sameMembers(children.map((n) => n.label), ["translated(INBOX)", "otherFolder"]);
	});
});

/**
 * ticket: a shared/other-user's own bare owner row's label shouldn't carry "@<domain>" clutter
 * (Stalwart-IMAP's own naming convention includes it) when every sibling owner at this level has
 * a distinct local part - same display convention the real-JMAP shared-accounts section already
 * uses (MailJmap.sharedAccountEntries(), mail/js/jmap.ts) - found live 2026-12-07, ralf: "still
 * carries the domain-part of the account". The underlying path/id stays the full, untouched real
 * name regardless (ralf's own point: "the ID really reflects the whole state/path", independent
 * of the label) - only buildNode()'s own `label` is ever affected.
 */
describe("buildFolderLevel() shared-owner domain-stripped label (ticket, 2026-12-07)", () =>
{
	it("strips the domain from a bare owner row's label, keeping the full name as its id/tooltip", () =>
	{
		const [owner] = buildFolderLevel(
			[mailbox({name: "userA@example.com", role: null})],
			"42", "user", {isTopLevel: false}, egw);

		assert.equal(owner.label, "userA");
		assert.equal(owner.value, "42::user/userA@example.com", "id/path keeps the full, untouched real name");
		assert.equal(owner.title, "userA@example.com", "tooltip shows the full address");
	});

	it("keeps both full when two owners' local parts collide", () =>
	{
		const children = buildFolderLevel(
			[
				mailbox({name: "userA@example.com", role: null}),
				mailbox({name: "userA@other.example.com", role: null}),
			],
			"42", "user", {isTopLevel: false}, egw);

		assert.sameMembers(children.map((n) => n.label), ["userA@example.com", "userA@other.example.com"]);
	});

	it("does not strip a subfolder's own name one level deeper", () =>
	{
		const [child] = buildFolderLevel(
			[mailbox({name: "otherFolder", role: null})],
			"42", "user/userA@example.com", {isTopLevel: false}, egw);

		assert.equal(child.label, "otherFolder");
	});

	it("does not strip a name with no '@' at all (case 1/2's bare username)", () =>
	{
		const [owner] = buildFolderLevel(
			[mailbox({name: "userA", role: null})],
			"42", "user", {isTopLevel: false}, egw);

		assert.equal(owner.label, "userA");
	});
});

describe("buildErrorNode()", () =>
{
	it("puts the error message into both label and title", () =>
	{
		const node = buildErrorNode("42", "INBOX/Project", "Server unreachable", egw);

		assert.equal(node.label, "Server unreachable");
		assert.equal(node.title, "Server unreachable");
	});

	it("builds its id from profileID + parentPath, falling back to INBOX at the top level", () =>
	{
		const nested = buildErrorNode("42", "INBOX/Project", "boom", egw);
		const topLevel = buildErrorNode("42", "", "boom", egw);

		assert.equal(nested.value, "42::INBOX/Project");
		assert.equal(topLevel.value, "42::INBOX");
	});

	it("is never checked, never expandable, and has no children", () =>
	{
		const node = buildErrorNode("42", "", "boom", egw);

		assert.isFalse(node.checked);
		assert.isFalse(node.hasChildren);
		assert.deepEqual(node.children, []);
	});

	it("uses the no-select icon variant, same as classic's treeLeafNoConnectionArray()", () =>
	{
		const node = buildErrorNode("42", "", "boom", egw);

		assert.include(node.im0, "folderNoSelectClosed");
		assert.include(node.im1, "folderNoSelectOpen");
		assert.include(node.im2, "folderNoSelectClosed");
	});
});
