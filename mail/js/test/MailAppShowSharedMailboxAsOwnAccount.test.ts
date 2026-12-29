import {assert} from "@open-wc/testing";
// both of these have to come before "../app" - see MailAppImportStub's own docblock
import "./MailAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import {MailApp} from "../app";

/**
 * Coverage for doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 2: the "Show as own
 * account" tree action (isBareSharedOwnerNode()'s gating + showSharedMailboxAsOwnAccount()'s own
 * preference-write/tree-patch), following the same Object.create(MailApp.prototype) + fake
 * egw/et2 convention MailAppFolderQuickAction.test.ts already established for isolated MailApp
 * method tests.
 */

function nodeOf(value : string, children : any[] = []) : any
{
	return {value, label : value, children};
}

/** Mirrors Et2Tree.getNode()'s own recursive search by `.value` (see _search()'s own docblock). */
function findNode(id : string, list : any[]) : any
{
	for (const node of list)
	{
		if (node.value === id) return node;
		const found = node.children?.length ? findNode(id, node.children) : null;
		if (found) return found;
	}
	return null;
}

function createMailApp(initialPinned : string[] = [])
{
	const prefs : Record<string, any> = {pinnedSharedMailboxes : initialPinned};
	const infoNode = nodeOf('89::user/info');
	const birgitNode = nodeOf('89::user/birgit');
	const userNode = nodeOf('89::user', [infoNode, birgitNode]);
	const inboxNode = nodeOf('89::INBOX');
	const accountRoot = nodeOf('89', [inboxNode, userNode]);
	const refreshItemCalls : {id : string, data : any}[] = [];

	const ftree : any = {
		select_options : [accountRoot],
		getNode : (id : string) => findNode(id, ftree.select_options),
		getLabel : (id : string) => findNode(id, ftree.select_options)?.label ?? null,
		refreshItem : (id : string, data : any) => { refreshItemCalls.push({id, data}); return Promise.resolve(); },
	};

	const app = Object.create(MailApp.prototype) as any;
	Object.assign(app, {
		nm_index : 'nm',
		egw : {
			lang : (s : string, ...args : string[]) => [s, ...args].join(' '),
			preference : (key : string) => prefs[key],
			set_preference : (_app : string, key : string, value : any) => void (prefs[key] = value),
			message : () => {},
		},
		et2 : {
			getWidgetById : (id : string) => id === 'nm[foldertree]' ? ftree : null,
		},
	});
	return {app, prefs, ftree, accountRoot, userNode, infoNode, birgitNode, refreshItemCalls};
}

describe("MailApp.isBareSharedOwnerNode()", () =>
{
	const {app} = createMailApp();

	it("is true for a shared account's own bare owner node", () =>
	{
		assert.isTrue(app.isBareSharedOwnerNode(null, [{id : "89::user/info"}]));
	});

	it("is false for the 'user' namespace root itself", () =>
	{
		assert.isFalse(app.isBareSharedOwnerNode(null, [{id : "89::user"}]));
	});

	it("is false for a real folder nested inside a shared account", () =>
	{
		assert.isFalse(app.isBareSharedOwnerNode(null, [{id : "89::user/info/Archive"}]));
	});

	it("is false for a bare account-root node (no '::' at all)", () =>
	{
		assert.isFalse(app.isBareSharedOwnerNode(null, [{id : "89"}]));
	});

	it("is false for one of the viewer's own ordinary folders", () =>
	{
		assert.isFalse(app.isBareSharedOwnerNode(null, [{id : "89::INBOX"}]));
	});
});

describe("MailApp.showSharedMailboxAsOwnAccount()", () =>
{
	it("adds the clicked node's own value as a pinned tuple - identical to the preference's own tuple shape", () =>
	{
		const {app, prefs} = createMailApp();

		app.showSharedMailboxAsOwnAccount(null, [{id : "89::user/info"}]);

		assert.deepEqual(prefs.pinnedSharedMailboxes, ["89::user/info"]);
	});

	it("does nothing (no duplicate, no tree mutation) if already pinned", () =>
	{
		const {app, prefs, ftree} = createMailApp(["89::user/info"]);
		const before = ftree.select_options.length;

		app.showSharedMailboxAsOwnAccount(null, [{id : "89::user/info"}]);

		assert.deepEqual(prefs.pinnedSharedMailboxes, ["89::user/info"]);
		assert.equal(ftree.select_options.length, before);
	});

	it("does nothing when 'all' already covers every share", () =>
	{
		const {app, prefs} = createMailApp(["all"]);

		app.showSharedMailboxAsOwnAccount(null, [{id : "89::user/info"}]);

		assert.deepEqual(prefs.pinnedSharedMailboxes, ["all"]);
	});

	it("removes the nested copy but keeps 'user' when another non-pinned share remains", () =>
	{
		const {app, userNode, ftree} = createMailApp();

		app.showSharedMailboxAsOwnAccount(null, [{id : "89::user/info"}]);

		assert.deepEqual(userNode.children.map((n : any) => n.value), ["89::user/birgit"]);
		assert.isTrue(ftree.select_options.some((n : any) => n.value === "89"), "the account root itself is untouched");
	});

	it("removes 'user' entirely once its last non-pinned child is pinned away", () =>
	{
		// birgit already pinned in an earlier call: per Phase 1's own filtering, a real tree
		// never nests an already-pinned entry under "user" in the first place - so the fixture's
		// "user" node already only has 'info' left under it, matching that invariant.
		const {app, accountRoot, userNode, infoNode} = createMailApp(["89::user/birgit"]);
		userNode.children = [infoNode];

		app.showSharedMailboxAsOwnAccount(null, [{id : "89::user/info"}]);

		assert.deepEqual(accountRoot.children.map((n : any) => n.value), ["89::INBOX"],
			"'user' had only one non-pinned child left (info) - pinning it away empties 'user', so it must disappear too");
	});

	it("appends a new top-level root whose value is byte-identical to the nested node it replaces", () =>
	{
		const {app, ftree} = createMailApp();

		app.showSharedMailboxAsOwnAccount(null, [{id : "89::user/info"}]);

		const newRoot = ftree.select_options.find((n : any) => n !== undefined && n.value === "89::user/info");
		assert.exists(newRoot, "the pinned node must now also exist as a top-level entry");
		assert.deepEqual(newRoot.children, [], "a fresh top-level root starts with no eagerly-loaded children");
	});

	it("patches the tree via refreshItem() rather than requiring a full reload", () =>
	{
		const {app, refreshItemCalls} = createMailApp();

		app.showSharedMailboxAsOwnAccount(null, [{id : "89::user/info"}]);

		assert.isTrue(refreshItemCalls.some((c) => c.id === "89::user"));
	});
});
