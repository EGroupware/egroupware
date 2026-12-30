import {assert, fixture, html} from "@open-wc/testing";
import "../Et2Tree";
// Et2Tree only imports SlTreeItem as a type, so esbuild drops shoelace's side-effect registration
// from this bundle and the <sl-tree> in its shadow root would never upgrade - register both here,
// the way the rollup bundle ends up doing for a real page
import "@shoelace-style/shoelace/dist/components/tree/tree.js";
import "@shoelace-style/shoelace/dist/components/tree-item/tree-item.js";

window.egw = {
	ajaxUrl: (url) => url,
	decodePath: (_path : string) => _path,
	image: () => "data:image/svg+xml;base64,",
	preference: i => "",
	tooltipUnbind: () => {},
	webserverUrl: ""
};

/**
 * Regression coverage for a second half of the same bug class as Et2TreeApplyOpenStateStaleCache's
 * own ticket #126411 fix, found live 2026-12-30 (mail's pin-a-shared-mailbox-as-its-own-account
 * feature, doc/ai/projects/mail-pin-shared-mailbox-toplevel.md): a top-level node that the user
 * just expanded, but whose lazy-load resolves with ZERO children (eg. a shared mailbox that
 * genuinely has no subfolders), must end up both visually AND persistently closed again - not
 * silently reopened the instant its own resolution finishes.
 *
 * handleItemLazyLoad()'s own self-correction already set `parentNode.open = false` on an empty
 * result, right before this SAME resolution handler calls applyOpenState() (cascading the restore
 * to any sibling that might have newly arrived) - but before this fix, that cascade read
 * loadOpenIds()'s cached _openIds snapshot, which still had this exact node's id in it from the
 * optimistic save handleItemExpand() already made when the user clicked to expand it (before
 * anyone knew it would turn out empty). applyOpenState() then immediately re-set `open = 1` on
 * the very node the self-correction had JUST closed, in the same resolution tick - and since
 * nothing ever told _openIds/the persisted preference otherwise, the same stale "open" entry would
 * reopen it again on every future reload too.
 */
describe("Et2Tree - handleItemLazyLoad() empty result stays closed (openStatePreference)", () =>
{
	let originalPreference;

	beforeEach(() =>
	{
		originalPreference = window.egw.preference;
	});

	afterEach(() =>
	{
		window.egw.preference = originalPreference;
	});

	it("does not get reopened by its own trailing applyOpenState() cascade when the fetch comes back empty", async() =>
	{
		const savedPreference = {value: JSON.stringify(["accountA", "accountB"])};
		//@ts-ignore
		window.egw.preference = (name : string, app : string) =>
			(app === "mail" && name === "ExpandedFolders") ? savedPreference.value : "";

		const tree : any = await fixture(html`<et2-tree></et2-tree>`);
		tree.openStatePreference = "mail.ExpandedFolders";
		// accountB: the user already expanded it (handleItemExpand()'s own optimistic open=1 +
		// saveOpenState(), both already reflected here) - its own fetch (autoloading) comes back
		// with zero children, the exact "shared mailbox with no subfolders" case.
		tree._selectOptions = [
			{id: "accountA", value: "accountA", text: "A", children: [{id: "a1", value: "a1"}], open: 1, hasChildren: true},
			{id: "accountB", value: "accountB", text: "B", children: [], open: 1, hasChildren: true},
		];
		tree.autoloading = async() => ({children: []});

		const fakeEvent = {stopPropagation : () => {}, target : {value : "accountB", id : "accountB"}};
		(tree as any).handleItemLazyLoad(fakeEvent);
		await tree.lazyLoading;

		const accountB = tree._selectOptions.find((o : any) => o.id === "accountB");
		assert.notOk(accountB.open, "an empty lazy-load result must leave the node closed, not reopened by the trailing applyOpenState() cascade");
		assert.notOk(accountB.hasChildren, "an empty result must also clear hasChildren, so no dangling expand arrow is left");

		// a LATER, unrelated applyOpenState() re-run (another sibling's own lazy-load resolving)
		// must not revive it either - the persisted/cached open-ids must have been corrected too,
		// not just the in-memory node object touched once inline.
		tree.applyOpenState();
		assert.notOk(accountB.open, "a later, unrelated applyOpenState() re-run must not reopen it from a stale cached snapshot");
	});
});
