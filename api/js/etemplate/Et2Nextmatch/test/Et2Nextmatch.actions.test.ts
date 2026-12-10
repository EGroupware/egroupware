import {assert} from "@open-wc/testing";
import {Et2Nextmatch} from "../Et2Nextmatch";
import {Et2NextmatchActionController, resolveActionApiGetters} from "../Et2NextmatchActionController";
import {EgwPopupActionImplementation} from "../../../egw_action/EgwPopupActionImplementation";
import {egw_getActionManager, egw_getObjectManager} from "../../../egw_action/egw_action";
import {Et2Dialog} from "../../Et2Dialog/Et2Dialog";
import * as sinon from "sinon";
import {assertNoElement} from "../../test/assertDom";

const egwStub = {
	lang: (label : string) => label,
	image: () => "",
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	preference: (_key? : string) => null,
	set_preference: () => {},
	app_name: () => "addressbook",
	link: (url : string) => url,
	uid: () => "nm-test-id",
	debug: () => {}
};
window.egw = function() { return egwStub; } as any;
Object.assign(window.egw, egwStub);

let resizeObserverErrorHandler : ((event : ErrorEvent) => void) | null = null;
let resizeObserverRejectionHandler : ((event : PromiseRejectionEvent) => void) | null = null;
let originalResizeObserver : typeof window.ResizeObserver | undefined;
let originalWindowOnError : OnErrorEventHandler | null = null;

type FakeAction = {
	id : string;
	type : string;
	data : Record<string, any>;
	execute : (senders : any[], target? : any) => any;
};

const makeFakeRowObject = (overrides : Record<string, any> = {}) =>
{
	const rowObject : any = {
		id: "",
		iface: {
			getDOMNode: () => null
		},
		parent: {
			updateSelectedChildren: () => {},
			updateFocusedChild: () => {}
		},
		updateActionLinks: () => {},
		executeActionImplementation: () => true,
		forceSelection: () => {},
		setSelected: () => {},
		setFocused: () => {},
		setAOI(nextAoi : any)
		{
			this.iface = nextAoi;
		},
		unregisterActions: () => {},
		getContainerRoot: () => ({
			getSelectedObjects: () => [],
			setAllSelected: () => {}
		})
	};
	return Object.assign(rowObject, overrides);
};

const makeFakeObjectManager = (factory? : (rowId : string, aoi : any) => any) =>
({
	flags: 0,
	addObject: (rowId : string, aoi : any) =>
	{
		const rowObject = factory?.(rowId, aoi) || makeFakeRowObject({id: rowId});
		rowObject.id = rowId;
		rowObject.iface = aoi;
		return rowObject;
	},
	setAOI: () => {},
	updateActionLinks: () => {},
	unregisterActions: () => {}
});

const waitForDatagridRows = async(datagrid : any, expectedCount : number) =>
{
	for(let i = 0; i < 20; i++)
	{
		if((datagrid?.rows?.length || 0) >= expectedCount)
		{
			return;
		}
		await Promise.resolve();
		await datagrid?.updateComplete;
	}
};

// This helper will hang to the mocha timeout if ever run against a hidden/
// backgrounded tab - a CDP-controlled tab can report document.hidden === true
// while still accepting clicks, which pauses rAF entirely and can look exactly
// like a real stuck-UI bug. Not a risk under CI as configured (Playwright runs
// with concurrency: 1, genuinely foregrounded), but if this "hangs" locally,
// check document.visibilityState/document.hidden on the tab before assuming a
// product regression - this fooled a debugging session twice (see the
// Et2Datagrid/Et2Nextmatch test-timing audit's methodology note).
const waitForRenderedDatagridRow = async(datagrid : HTMLElement & { updateComplete? : Promise<unknown> }, rowId : string) : Promise<HTMLElement | null> =>
{
	for(let i = 0; i < 20; i++)
	{
		const row = datagrid?.shadowRoot?.querySelector(`[data-row-id='${rowId}']`) as HTMLElement | null;
		if(row)
		{
			return row;
		}
		await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		await datagrid?.updateComplete;
	}
	return null;
};

const getRenderableRootRows = async(
	el : Et2Nextmatch,
	rows : Array<Record<string, any>> = [{id: "addressbook::root", title: "Root"}]
) : Promise<HTMLElement> =>
{
	const rootGrid = el.shadowRoot!.querySelector("et2-datagrid") as any;
	rootGrid.configurationLoading = false;
	if(!rootGrid.columns?.length)
	{
		rootGrid.columns = [{key: "title", title: "Title"}];
	}
	if((rootGrid.rows?.length || 0) === 0)
	{
		rootGrid.setInitialRows(rows);
	}
	await rootGrid.updateComplete;
	return rootGrid.shadowRoot!.getElementById("rows") as HTMLElement;
};

const appendSyntheticDatagridRow = (datagrid : HTMLElement, rowId : string) : HTMLElement =>
{
	const shadowRoot = datagrid.shadowRoot ?? (datagrid as any).createRenderRoot();
	let rowsBody = shadowRoot.getElementById("rows") as HTMLElement | null;
	if(!rowsBody)
	{
		rowsBody = document.createElement("tbody");
		rowsBody.id = "rows";
		shadowRoot.append(rowsBody);
	}
	const row = document.createElement("tr");
	row.setAttribute("data-row-id", rowId);
	rowsBody.append(row);
	return row;
};

const makeSyntheticChildGrid = async(
	rootRows : HTMLElement,
	rowId : string,
	parentRowId : string = "parent",
	selectionMode : "single" | "multiple" = "multiple"
) =>
{
	await customElements.whenDefined("et2-datagrid");
	const childGrid = document.createElement("et2-datagrid") as any;
	childGrid.parentRowId = parentRowId;
	childGrid.selectionMode = selectionMode;
	childGrid.autoActivateFirstRow = false;
	(rootRows.getRootNode() as ShadowRoot).append(childGrid);
	await Promise.resolve();
	const row = appendSyntheticDatagridRow(childGrid, rowId);
	return {childGrid, row};
};

const syntheticRowsBody = (grid : HTMLElement) : HTMLElement =>
	grid.shadowRoot!.getElementById("rows") as HTMLElement;

const selectSyntheticGridRow = (
	el : Et2Nextmatch,
	rootGrid : any,
	grid : any,
	rowId : string,
	replaceSelection : boolean = false
) =>
{
	grid.selectedRowIds = new Set([rowId]);
	(el as any)._handleSelectionChanged({
		detail: {
			selectedRowIds: [rowId],
			activeRowId: rowId,
			allSelected: false,
			replaceSelection
		},
		composedPath: () => grid === rootGrid ? [rootGrid] : [grid, rootGrid]
	});
};

const activateSyntheticGridRow = (el : Et2Nextmatch, rootGrid : any, grid : any, rowId : string) =>
{
	grid.activeRowId = rowId;
	(el as any)._handleActiveRowChanged({
		detail: {activeRowId: rowId},
		composedPath: () => grid === rootGrid ? [rootGrid] : [grid, rootGrid]
	});
};

describe("Et2Nextmatch action setup", () =>
{
	before(() =>
	{
		// This stub does NOT fully disable virtualizer/layout behavior for every
		// real Et2Nextmatch/Et2Datagrid mounted in this file (several `it`s below
		// do `document.body.append(el)` and `await el.updateComplete`):
		// @lit-labs/virtualizer captures `window.ResizeObserver` into a
		// module-scoped variable when IT is first imported, which - like every
		// import - happens once, before any test file's before() hook runs. So a
		// virtualizer's own internal resize observers stay real here, same
		// import-order situation as Et2Datagrid.test.ts's identical stub (see the
		// comment at its install site). What this stub DOES reliably neuter is
		// Et2Datagrid's own `_embeddedChildGridResizeObserver`
		// (Et2Datagrid.ts, constructed fresh at runtime, reads
		// `window.ResizeObserver` live) - the mechanism that auto-resyncs an
		// embedded child grid's reserved height when it resizes. Et2Datagrid.test.ts's
		// own embedded-height tests don't lean on that live callback either; they
		// drive `_scheduleVirtualizerLayoutSync()`/`_syncEmbeddedVirtualizedHostHeight()`
		// directly for the same reason. So: virtualizer range/layout regressions
		// are not blocked here by design, but embedded child-height
		// auto-resync-on-resize regressions are, and belong in
		// Et2Datagrid.test.ts (driven manually, as it already does).
		originalResizeObserver = window.ResizeObserver;
		class ResizeObserverStub
		{
			observe() {}
			unobserve() {}
			disconnect() {}
		}
		window.ResizeObserver = ResizeObserverStub as any;
		originalWindowOnError = window.onerror;

		resizeObserverErrorHandler = (event : ErrorEvent) =>
		{
			const message = String(event?.message || "");
			if(message.includes("ResizeObserver loop completed with undelivered notifications"))
			{
				event.preventDefault();
				event.stopImmediatePropagation?.();
			}
		};
		window.addEventListener("error", resizeObserverErrorHandler, true);
		window.onerror = (message, source, lineno, colno, error) =>
		{
			const text = String(message || error?.message || "");
			if(text.includes("ResizeObserver loop completed with undelivered notifications"))
			{
				return true;
			}
			if(typeof originalWindowOnError === "function")
			{
				return originalWindowOnError.call(window, message, source, lineno, colno, error);
			}
			return false;
		};
		resizeObserverRejectionHandler = (event : PromiseRejectionEvent) =>
		{
			const message = String((event?.reason && (event.reason.message || event.reason)) || "");
			if(message.includes("ResizeObserver loop completed with undelivered notifications"))
			{
				event.preventDefault();
			}
		};
		window.addEventListener("unhandledrejection", resizeObserverRejectionHandler, true);
	});

	after(() =>
	{
		if(resizeObserverErrorHandler)
		{
			window.removeEventListener("error", resizeObserverErrorHandler, true);
			resizeObserverErrorHandler = null;
		}
		if(resizeObserverRejectionHandler)
		{
			window.removeEventListener("unhandledrejection", resizeObserverRejectionHandler, true);
			resizeObserverRejectionHandler = null;
		}
		if(originalResizeObserver)
		{
			window.ResizeObserver = originalResizeObserver;
		}
		window.onerror = originalWindowOnError;
	});

	/**
	 * Contract under test:
	 * - Nextmatch action definitions are retained and linked to a row only when actions are triggered.
	 *
	 * Setup strategy:
	 * - Stub action/object manager APIs with deterministic fakes.
	 * - Configure one popup action.
	 * - Trigger context menu on one row.
	 *
	 * Pass criteria:
	 * - Row action object receives `updateActionLinks()` containing the popup action id.
	 */
	it("links popup action onto row object when context menu is requested", async() =>
	{
		const linkedActions : string[] = [];
		const fakeActionManager = {
			children: [] as FakeAction[],
			data: {},
			getActionById: () => null,
			addAction: () => fakeActionManager,
			updateActions: (actions : Record<string, any>) =>
			{
				fakeActionManager.children = Object.entries(actions).map(([id, action]) =>
				{
					const onExecute = action.onExecute;
					return {
						id,
						type: action.type || "popup",
						data: action.data || {},
						execute: (senders, target) => onExecute?.(action, senders, target)
					};
				});
			},
			setDefaultExecute: () => {}
		};
		const controller : any = new Et2NextmatchActionController({
			id: "nm_actions",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = fakeActionManager;
		controller.objectManager = makeFakeObjectManager((rowId) => makeFakeRowObject({
			id: rowId,
			updateActionLinks: (links : string[]) => linkedActions.splice(0, linkedActions.length, ...links)
		}));

		controller.initActions({
			open: {
				type: "popup",
				caption: "Open"
			}
		});
		const row = document.createElement("div");
		row.setAttribute("data-row-id", "row::1");
		controller.findEventRow = () => ({rowId: "row::1", rowElement: row});
		controller.triggerPopupForRow(new MouseEvent("contextmenu", {bubbles: true, composed: true, cancelable: true}));

		assert.deepEqual(linkedActions, ["open"], "popup action id should be linked to row action object");
	});

	/**
	 * Contract under test:
	 * - Recycled datagrid rows do not leave action objects holding detached DOM nodes.
	 *
	 * Setup strategy:
	 * - Create a row action object through the normal popup-target path, for a row that is
	 *   then detached and never selected again.
	 * - Reconcile the selection, which is the single point where row action objects are
	 *   created, so pruning them there keeps their number bounded.
	 *
	 * Pass criteria:
	 * - The detached row action object is removed during that reconciliation.
	 */
	it("prunes detached row action objects while reconciling the selection", () =>
	{
		const removeDetached = sinon.spy();
		const controller : any = new Et2NextmatchActionController({
			id: "nm_actions_cleanup",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = {
			children: [],
			data: {},
			getActionById: () => null,
			addAction: () => controller.actionManager,
			updateActions: () => {},
			setDefaultExecute: () => {}
		};
		controller.objectManager = makeFakeObjectManager((rowId) => makeFakeRowObject({
			id: rowId,
			remove: removeDetached
		}));

		const rowsBody = document.createElement("div");
		document.body.append(rowsBody);
		controller.getRowsBodies = () => [rowsBody];

		const row = document.createElement("div");
		row.setAttribute("data-row-id", "row::detached");
		rowsBody.append(row);
		controller.findEventRow = () => ({rowId: "row::detached", rowElement: row});
		controller.triggerPopupForRow(new MouseEvent("contextmenu", {bubbles: true, composed: true, cancelable: true}));
		row.remove();

		const nextRow = document.createElement("div");
		nextRow.setAttribute("data-row-id", "row::next");
		rowsBody.append(nextRow);
		try
		{
			controller.handleSelectionChanged({selectedRowIds: ["row::next"], activeRowId: "row::next"});
			assert.isTrue(removeDetached.calledOnce, "detached row action object should be removed");
			assert.isFalse(controller.rowActionObjects.has("row::detached"), "detached action object should leave the map");
			assert.isTrue(controller.rowActionObjects.has("row::next"), "the rendered selected row keeps its action object");
		}
		finally
		{
			rowsBody.remove();
		}
	});

	/**
	 * Contract under test:
	 * - A keyboard shortcut still acts on the selection after the datagrid re-stamped its
	 *   rows (an in-place refresh, a push update, an autorefresh tick, a virtualization
	 *   swap).  Every other path into an action - context menu, default action, drag -
	 *   carries the live row element in its event and re-binds on the way through; a
	 *   shortcut has no such element, so it can only use the action objects that already
	 *   exist.  Those are bound to one physical row element and get pruned once that
	 *   element leaves the document, which left the action framework seeing an empty
	 *   selection while the grid still showed selected, highlighted rows - and the
	 *   shortcut silently did nothing.
	 *
	 * Setup strategy:
	 * - Materialize a row action object for a selected row through the popup-target path,
	 *   then replace that row's DOM node with a fresh one carrying the same row id, the
	 *   way a re-render does.
	 *
	 * Pass criteria:
	 * - The shortcut executes, and the row action object is bound to the replacement node.
	 */
	it("re-materializes selection action objects for a shortcut after rows are re-stamped", () =>
	{
		const controller : any = new Et2NextmatchActionController({
			id: "nm_actions_restamp",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = {
			children: [{
				id: "delete",
				shortcut: {keyCode: 46, shift: false, ctrl: false, alt: false}
			}],
			data: {},
			getActionById: () => null,
			addAction: () => controller.actionManager,
			updateActions: () => {},
			setDefaultExecute: () => {}
		};
		const execute = sinon.stub().returns(true);
		controller.objectManager = Object.assign(makeFakeObjectManager(), {executeActionImplementation: execute});

		const rowsBody = document.createElement("div");
		document.body.append(rowsBody);
		controller.getRowsBodies = () => [rowsBody];
		Object.assign(controller.host, {getActiveRowId: () => "row::1", selectSingleRow: sinon.stub()});

		const row = document.createElement("div");
		row.setAttribute("data-row-id", "row::1");
		rowsBody.append(row);
		controller.findEventRow = () => ({rowId: "row::1", rowElement: row});
		controller.triggerPopupForRow(new MouseEvent("contextmenu", {bubbles: true, composed: true, cancelable: true}));
		controller.selectedRowIds = ["row::1"];
		assert.isTrue(controller.rowActionObjects.has("row::1"), "row action object should exist before the re-render");

		// What a re-render does: the row node in the document is a different element
		// than the one the action object was bound to, even though the row id is the same.
		row.remove();
		const restampedRow = document.createElement("div");
		restampedRow.setAttribute("data-row-id", "row::1");
		rowsBody.append(restampedRow);

		const deleteEvent = new KeyboardEvent("keydown", {key: "Delete"});
		Object.defineProperty(deleteEvent, "keyCode", {value: 46});
		try
		{
			assert.isTrue(controller.handleShortcut(deleteEvent), "shortcut should still run after rows were re-stamped");
			assert.isTrue(execute.calledOnce, "shortcut should reach the action object manager");
			assert.strictEqual(controller.rowActionObjects.get("row::1")?.iface?.getDOMNode?.(), restampedRow,
				"row action object should be re-bound to the row element now in the document");
		}
		finally
		{
			rowsBody.remove();
		}
	});

	/**
	 * Contract under test:
	 * - A shortcut declared by a nextmatch action is executed before datagrid key handling.
	 *
	 * Setup strategy:
	 * - Provide a Delete action and an action-object manager spy to the controller.
	 *
	 * Pass criteria:
	 * - Delete is forwarded with its matching shortcut data; an unmatched Ctrl+A is ignored.
	 */
	it("forwards matching action shortcuts to the action object manager", () =>
	{
		const controller : any = new Et2NextmatchActionController({} as any);
		const execute = sinon.stub().callsFake((context) => context.keyEvent.keyCode === 46);
		controller.actionManager = {
			children: [{
				id: "delete",
				shortcut: {keyCode: 46, shift: false, ctrl: false, alt: false}
			}]
		};
		controller.objectManager = {executeActionImplementation: execute};

		const deleteEvent = new KeyboardEvent("keydown", {key: "Delete"});
		Object.defineProperty(deleteEvent, "keyCode", {value: 46});
		assert.isTrue(controller.handleShortcut(deleteEvent), "Delete shortcut should be handled");
		assert.isTrue(execute.calledOnce, "matching shortcut should execute through the action manager");
		assert.deepInclude(execute.firstCall.args[0].keyEvent, {keyCode: 46, ctrl: false}, "shortcut data should preserve key and modifiers");
		const selectAllEvent = new KeyboardEvent("keydown", {key: "a", ctrlKey: true});
		Object.defineProperty(selectAllEvent, "keyCode", {value: 65});
		assert.isFalse(controller.handleShortcut(selectAllEvent), "unmatched shortcut should remain available to other handlers");
	});

	/**
	 * Contract under test:
	 * - A shortcut runs against the selection only. The active (focused) row is not
	 *   folded into it: a ctrl-click that deselects a row leaves that row active, and
	 *   Delete must then act on the rows still selected, not on the deselected one.
	 *
	 * Setup strategy:
	 * - Provide a Delete action and a host stub exposing getActiveRowId()/selectSingleRow().
	 * - Exercise: active row deselected out of a multi-selection, active row with an
	 *   empty selection, and "all rows" selected.
	 *
	 * Pass criteria:
	 * - selectSingleRow() is never called, and the shortcut still executes.
	 */
	it("runs a shortcut on the selection without pulling in the unselected active row", () =>
	{
		const controller : any = new Et2NextmatchActionController({} as any);
		controller.actionManager = {
			children: [{
				id: "delete",
				shortcut: {keyCode: 46, shift: false, ctrl: false, alt: false}
			}]
		};
		controller.objectManager = {executeActionImplementation: sinon.stub().returns(true)};
		controller.materializeVisibleSelectedRows = sinon.stub();

		const deleteEvent = () =>
		{
			const event = new KeyboardEvent("keydown", {key: "Delete"});
			Object.defineProperty(event, "keyCode", {value: 46});
			return event;
		};

		const cases = [
			{label: "row-2 ctrl-click deselected out of row-0..row-4", selected: ["row-0", "row-4"], all: false},
			{label: "only selected row deselected", selected: [], all: false},
			{label: "select all", selected: [], all: true}
		];
		for(const c of cases)
		{
			controller.host = {getActiveRowId: () => "row-2", selectSingleRow: sinon.stub()};
			controller.selectedRowIds = c.selected;
			controller.allSelected = c.all;
			controller.objectManager.executeActionImplementation.resetHistory();
			controller.handleShortcut(deleteEvent());
			assert.isFalse(controller.host.selectSingleRow.called, `${c.label}: selection must not collapse to the active row`);
			assert.isTrue(controller.objectManager.executeActionImplementation.calledOnce, `${c.label}: shortcut should still execute`);
		}
	});

	/**
	 * Contract under test:
	 * - Selecting a popup action executes the configured handler with the selected row object.
	 *
	 * Setup strategy:
	 * - Use fake action/object managers that model popup execution.
	 * - Configure one popup action with spy-like capture.
	 * - Trigger context menu on one row.
	 *
	 * Pass criteria:
	 * - Handler runs once and receives sender row id matching the triggered row.
	 */
	it("executes popup handler with the selected row sender", async() =>
	{
		const executedRowIds : string[] = [];
		const fakeActionManager = {
			children: [] as FakeAction[],
			data: {},
			getActionById: () => null,
			addAction: () => fakeActionManager,
			updateActions: (actions : Record<string, any>) =>
			{
				fakeActionManager.children = Object.entries(actions).map(([id, action]) => ({
					id,
					type: action.type || "popup",
					data: action.data || {},
					execute: (_senders, _target) => action.onExecute?.(action, _senders, _target)
				}));
			},
			setDefaultExecute: () => {}
		};
		const controller : any = new Et2NextmatchActionController({
			id: "nm_actions_execute",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = fakeActionManager;
		controller.objectManager = makeFakeObjectManager((rowId) =>
		{
			const rowObject = makeFakeRowObject({
				id: rowId,
				links: [] as string[],
				parent: {
					updateSelectedChildren: (child : any, selected : boolean) =>
					{
						if(selected) selectedRows.add(child);
						else selectedRows.delete(child);
					},
					updateFocusedChild: () => {}
				}
			});
			rowObject.updateActionLinks = function(links : string[])
			{
				this.links = links;
			};
			rowObject.executeActionImplementation = function()
			{
				const actionId = this.links[0];
				const action = fakeActionManager.children.find((child) => child.id === actionId);
				if(!action)
				{
					return false;
				}
				action.execute([this], this);
				return true;
			};
			return rowObject;
		});

		controller.initActions({
			open: {
				type: "popup",
				caption: "Open",
				onExecute: (_action, senders) => executedRowIds.push(senders?.[0]?.id || "")
			}
		});

		const row = document.createElement("div");
		row.setAttribute("data-row-id", "row::7");
		controller.findEventRow = () => ({rowId: "row::7", rowElement: row});
		controller.triggerPopupForRow(new MouseEvent("contextmenu", {bubbles: true, composed: true, cancelable: true}));

		assert.deepEqual(executedRowIds, ["row::7"], "popup handler should receive selected sender row");
	});

	/**
	 * Contract under test:
	 * - Opening a context menu on one of several Nextmatch-selected rows must
	 *   synchronize those row objects before popup execution.
	 *
	 * Setup strategy:
	 * - Keep two row ids in the Nextmatch selection model while only the context
	 *   row remains rendered.
	 * - Open a popup on one of the rendered rows.
	 *
	 * Pass criteria:
	 * - Popup execution receives both selected row objects, not only the context
	 *   row that caused lazy action-object creation.
	 */
	it("passes all selected rows to popup actions opened from a selected row", () =>
	{
		const executedRowIds : string[] = [];
		const rowObjects = new Map<string, any>();
		const rows = document.createElement("tbody");
		for(const rowId of ["addressbook::1"])
		{
			const row = document.createElement("tr");
			row.setAttribute("data-row-id", rowId);
			rows.append(row);
		}
		const fakeActionManager = {
			children: [] as FakeAction[],
			data: {},
			getActionById: () => null,
			addAction: () => fakeActionManager,
			updateActions: (actions : Record<string, any>) =>
			{
				fakeActionManager.children = Object.entries(actions).map(([id, action]) => ({
					id,
					type: action.type || "popup",
					data: action.data || {},
					execute: (senders, target) => action.onExecute?.(action, senders, target)
				}));
			},
			setDefaultExecute: () => {}
		};
		const controller : any = new Et2NextmatchActionController({
			id: "nm_popup_multi_selection",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = fakeActionManager;
		controller.getRowsBodies = () => [rows];
		controller.objectManager = makeFakeObjectManager((rowId) =>
		{
			const rowObject = makeFakeRowObject({id: rowId, links: [] as string[]});
			rowObject.forceSelection = () => rowObject._actionSelected = true;
			rowObject.updateActionLinks = function(links : string[]) { this.links = links; };
			rowObject.executeActionImplementation = function()
			{
				const action = fakeActionManager.children.find((candidate) => candidate.id === this.links[0]);
				const selected = Array.from(rowObjects.values()).filter((candidate) => candidate._actionSelected);
				action?.execute(selected, this);
				return !!action;
			};
			rowObjects.set(rowId, rowObject);
			return rowObject;
		});
		controller.initActions({
			archive: {
				type: "popup",
				onExecute: (_action, senders) => executedRowIds.push(...senders.map((sender) => sender.id))
			}
		});
		controller.selectedRowIds = ["addressbook::1", "addressbook::2"];
		const contextRow = rows.querySelector("[data-row-id='addressbook::1']") as HTMLElement;
		controller.findEventRow = () => ({rowId: "addressbook::1", rowElement: contextRow});

		controller.triggerPopupForRow(new MouseEvent("contextmenu", {bubbles: true, composed: true, cancelable: true}));

		assert.equal(rowObjects.size, 2, "selection synchronization should materialize the rendered and virtualized selected rows");
		assert.sameMembers(executedRowIds, ["addressbook::1", "addressbook::2"], "popup action should receive every selected row");
	});

	/**
	 * Contract under test:
	 * - The Nextmatch action bridge forwards every selected row object supplied
	 *   by the action framework to the configured action execution path.
	 *
	 * Setup strategy:
	 * - Register a default action executor through the controller's normal
	 *   action-manager initialization.
	 * - Invoke it with two selected source row objects and one target row.
	 *
	 * Pass criteria:
	 * - The bridge receives the complete ordered sender list and the target
	 *   unchanged; action-framework selection/visibility logic is not tested.
	 */
	it("forwards every selected row to the action execution bridge", () =>
	{
		let defaultExecute : Function | null = null;
		const controller : any = new Et2NextmatchActionController({
			id: "nm_action_multi_sender",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = {
			data: {},
			getActionById: () => null,
			addAction: () => controller.actionManager,
			updateActions: () => {},
			setDefaultExecute: (handler : Function) => defaultExecute = handler
		};
		const executeNextmatchAction = sinon.stub(controller, "executeNextmatchAction");
		controller.initActions({archive: {data: {nm_action: "submit"}}});

		const sources = [makeFakeRowObject({id: "addressbook::1"}), makeFakeRowObject({id: "addressbook::2"})];
		const target = makeFakeRowObject({id: "addressbook::target"});
		defaultExecute!({id: "archive", data: {nm_action: "submit"}}, sources, target);

		assert.strictEqual(executeNextmatchAction.firstCall.args[1], sources, "all selected source rows should be forwarded together");
		assert.strictEqual(executeNextmatchAction.firstCall.args[2], target, "action target should be forwarded unchanged");
	});

	/**
	 * Contract under test:
	 * - A select-all selection reaches the Nextmatch submit bridge as the legacy
	 *   `select_all` flag rather than an incomplete list of rendered ids.
	 *
	 * Setup strategy:
	 * - Execute a submit action with an empty id list and `all: true`.
	 *
	 * Pass criteria:
	 * - The submitted Nextmatch value marks `select_all` true.
	 */
	it("submits select-all actions as a complete result-set selection", () =>
	{
		const el = new Et2Nextmatch();
		const submit = sinon.spy();
		el.setInstanceManager({submit, DOMContainer: document.body, app: "addressbook"} as any);
		const action : any = {id: "archive", data: {nm_action: "submit"}};
		const controller : any = (el as any)._actionController;
		controller.actionManager = {
			getActionById: (id : string) => id === "archive" ? action : null,
			getActionsByAttr: () => []
		};

		el.executeAction("archive", {ids: [], all: true});

		assert.isTrue(submit.calledOnce, "select-all action should submit through the instance manager");
		assert.isTrue(el.value.select_all, "submit payload should represent all matching rows");
		assert.deepEqual(el.value.selected, [], "select-all should not be reduced to rendered row ids");
	});

	/**
	 * Contract under test:
	 * - The action-system select-all entry delegates selection to Nextmatch rather
	 *   than selecting only currently materialized action objects.
	 *
	 * Setup strategy:
	 * - Provide a minimal select-all action and capture its registered callback.
	 *
	 * Pass criteria:
	 * - Running the callback calls the host's public select-all bridge once.
	 */
	it("routes the select-all action through Nextmatch", () =>
	{
		let selectAllHandler : Function | null = null;
		const host : any = {
			id: "nm_select_all_action",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"}),
			selectAllRows: sinon.spy()
		};
		const selectAllAction = {set_onExecute: (handler : Function) => selectAllHandler = handler};
		const controller : any = new Et2NextmatchActionController(host);
		controller.actionManager = {
			data: {},
			getActionById: (id : string) => id === "select_all" ? selectAllAction : null,
			addAction: () => controller.actionManager,
			updateActions: () => {},
			setDefaultExecute: () => {}
		};

		controller.initActions({});
		selectAllHandler!();

		assert.isTrue(host.selectAllRows.calledOnce, "select-all action should delegate to the Nextmatch selection bridge");
	});

	/**
	 * Contract under test:
	 * - Nextmatch action managers are scoped by eTemplate instance before widget id.
	 *
	 * Setup strategy:
	 * - Initialize two controllers with the same app and Nextmatch id but different instance ids.
	 * - Do not pre-create the instance action managers.
	 *
	 * Pass criteria:
	 * - Each controller creates a separate instance action manager, then a separate Nextmatch action manager under it.
	 */
	it("creates an eTemplate instance action manager before resolving duplicate nextmatch ids", () =>
	{
		const appName = `addressbook_nextmatch_scope_${Date.now()}`;
		const nextmatchId = "nm";
		const appActionManager = egw_getActionManager(appName, true, 1);
		const makeHost = (instanceId : string) => ({
			id: nextmatchId,
			egw: () => ({
				...egwStub,
				app_name: () => appName
			}),
			getInstanceManager: () => ({
				app: appName,
				uniqueId: instanceId
			})
		});
		const firstController : any = new Et2NextmatchActionController(makeHost("template_one") as any);
		const secondController : any = new Et2NextmatchActionController(makeHost("template_two") as any);

		firstController.ensureActionManagers();
		secondController.ensureActionManagers();

		const instanceOne = appActionManager.getActionById("template_one", 1);
		const instanceTwo = appActionManager.getActionById("template_two", 1);

		assert.notStrictEqual(firstController.actionManager, secondController.actionManager, "duplicate Nextmatch ids should not share one action manager");
		assert.isOk(instanceOne, "first eTemplate instance action manager should be created");
		assert.isOk(instanceTwo, "second eTemplate instance action manager should be created");
		assert.strictEqual(firstController.actionManager, instanceOne.getActionById(nextmatchId, 1), "first Nextmatch manager should be under the first instance");
		assert.strictEqual(secondController.actionManager, instanceTwo.getActionById(nextmatchId, 1), "second Nextmatch manager should be under the second instance");
	});

	it("removes a stale widget action object before creating delegated row object manager", () =>
	{
		const appName = `addressbook_nextmatch_object_${Date.now()}`;
		const nextmatchId = "nm_stale_object";
		const appObjectManager = egw_getObjectManager(appName, true, 1);
		const staleObject = appObjectManager.addObject(nextmatchId);
		const unregisterActions = sinon.spy(staleObject, "unregisterActions");
		const controller : any = new Et2NextmatchActionController({
			id: nextmatchId,
			egw: () => ({
				...egwStub,
				app_name: () => appName
			}),
			getInstanceManager: () => ({
				app: appName,
				uniqueId: `template_${Date.now()}`
			})
		} as any);

		controller.ensureActionManagers();

		const matchingObjects = appObjectManager.children.filter((child : any) => child.id === nextmatchId);
		assert.isTrue(unregisterActions.calledOnce, "stale host-bound object should unregister its action listeners");
		assert.lengthOf(matchingObjects, 1, "only the delegated object manager should remain for the Nextmatch id");
		assert.strictEqual(matchingObjects[0], controller.objectManager, "remaining object should be the controller's delegated object manager");
	});

	/**
	 * Contract under test:
	 * - Et2NextmatchActionController only materializes EgwActionObject "children" for rows that
	 *   are currently selected (lazy/virtualized selection), so children.length always equals
	 *   selectedChildren.length whenever any selection exists. The inherited
	 *   EgwActionObject.getAllSelected() compares exactly those two counts, so without a fix it
	 *   would wrongly report "all selected" the moment any subset of rows is selected - most
	 *   easily triggered right after a fresh load/reload when a shift-click selects a few of many
	 *   rows. Mail's delete handler trusts this flag to decide between per-message delete and a
	 *   destructive whole-folder delete, so a false positive here is safety-critical.
	 *
	 * Setup strategy:
	 * - Build a real objectManager via ensureActionManagers(), then reproduce the exact trap
	 *   condition by materializing 3 selected child action objects (children.length ===
	 *   selectedChildren.length === 3) while the controller's authoritative allSelected flag is
	 *   false, mirroring a 3-row shift-click out of a much larger folder.
	 *
	 * Pass criteria:
	 * - objectManager.getAllSelected() must follow controller.allSelected (false here), not the
	 *   trivially-equal children/selectedChildren counts.
	 */
	it("does not report all-selected from partial selection materialized after reload", () =>
	{
		const appName = `mail_nextmatch_allselected_${Date.now()}`;
		const controller : any = new Et2NextmatchActionController({
			id: "nm",
			egw: () => ({
				...egwStub,
				app_name: () => appName
			}),
			getInstanceManager: () => ({
				app: appName,
				uniqueId: `template_${Date.now()}`
			})
		} as any);

		controller.ensureActionManagers();
		controller.allSelected = false;

		for(const rowId of ["row1", "row2", "row3"])
		{
			const rowObject = controller.objectManager.addObject(rowId);
			rowObject.setSelected(true);
		}

		assert.strictEqual(controller.objectManager.children.length, 3, "sanity: only the selected rows were materialized as children");
		assert.strictEqual(controller.objectManager.selectedChildren.length, 3, "sanity: children/selectedChildren counts are trivially equal");
		assert.isFalse(controller.objectManager.getAllSelected(), "partial selection must not be reported as all-selected merely because every materialized child is selected");

		controller.allSelected = true;
		assert.isTrue(controller.objectManager.getAllSelected(), "a real select-all must still be reported once the controller's authoritative flag is set");
	});

	/**
	 * Contract under test:
	 * - Et2Nextmatch action registration attaches the owning nextmatch pointer
	 *   on every action, including nested child actions.
	 *
	 * Setup strategy:
	 * - Use a fake action manager that builds a parent action with one child.
	 * - Initialize actions through the controller.
	 *
	 * Pass criteria:
	 * - Parent and child action data both contain the owning nextmatch instance.
	 */
	it("annotates registered actions and children with the owning nextmatch", () =>
	{
		const host = {
			id: "nm_annotate",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any;
		const fakeActionManager = {
			children: [] as any[],
			data: {},
			getActionById: () => null,
			updateActions: () =>
			{
				fakeActionManager.children = [{
					id: "parent",
					data: {},
					children: {
						child: {
							id: "child",
							data: {}
						}
					}
				}];
			},
			setDefaultExecute: () => {}
		};
		const controller : any = new Et2NextmatchActionController(host);
		controller.actionManager = fakeActionManager;
		controller.objectManager = makeFakeObjectManager();

		controller.initActions({parent: {caption: "Parent"}});

		assert.strictEqual(fakeActionManager.children[0].data.nextmatch, host, "parent action should reference nextmatch");
		assert.strictEqual(fakeActionManager.children[0].children.child.data.nextmatch, host, "child action should reference nextmatch");
	});

	/**
	 * Contract under test:
	 * - Controller submit actions provide selected ids, select_all, checkboxes,
	 *   active filters and the configured action variable from Et2Nextmatch.settings.
	 *
	 * Setup strategy:
	 * - Execute the controller submit path against a real Et2Nextmatch.
	 * - Stub the instance manager submit path.
	 *
	 * Pass criteria:
	 * - Submit is called once.
	 * - The generated nextmatch value includes the controller submit payload.
	 */
	it("supports submit actions through Et2Nextmatch settings action_var", () =>
	{
		const el = new Et2Nextmatch();
		el.id = "nm";
		const submit = sinon.spy();
		const postSubmit = sinon.spy();
		el.settings = {action_var: "nm_action_id"};
		el.setInstanceManager({
			submit,
			postSubmit,
			DOMContainer: document.body,
			app: "addressbook",
			uniqueId: "nm_submit_uid"
		} as any);
		el.applyFilters({filter: "open"}, {reload: false});
		const controller : any = (el as any)._actionController;
		controller.actionManager = {
			getActionsByAttr: () => []
		};

		const action : any = {
			id: "archive",
			caption: "Archive",
			data: {
				nm_action: "submit",
				extra_payload: "kept"
			}
		};

		controller.executeNextmatchAction(action, [], null, {ids: ["addressbook::7"], all: false});
		const value = el.value;

		assert.isTrue(submit.calledOnce, "submit action should use the instance manager submit path");
		assert.isFalse(postSubmit.called, "regular submit should not use postSubmit");
		assert.deepEqual(value.selected, ["7"], "selected ids should be converted back to provider ids");
		assert.equal(value.select_all, false, "select_all flag should be included");
		assert.equal(value.filter, "open", "active filters should be included");
		assert.equal(value.extra_payload, "kept", "action data should be included");
		assert.equal(value.nm_action_id, "archive", "configured action_var should receive the action id");
		assert.notProperty(value, "nextmatch", "nextmatch object should not be submitted");
	});

	it("does not overwrite structured datagrid column preferences with legacy migration data", () =>
	{
		const originalPreference = egwStub.preference;
		const originalSetPreference = egwStub.set_preference;
		const setPreference = sinon.spy();
		egwStub.preference = (key : string) => key === "nextmatch-addressbook.index.rows-prefs"
			? [{key: "name", width: "220px", hidden: false}]
			: null;
		egwStub.set_preference = setPreference;

		try
		{
			const el : any = new Et2Nextmatch();
			el._seedDatagridColumnPreferencesFromLegacy(
				"addressbook.index.rows",
				"addressbook",
				[{key: "name", title: "Name", width: "120px"}]
			);

			assert.isFalse(setPreference.called, "existing structured datagrid preference should take precedence");
		}
		finally
		{
			egwStub.preference = originalPreference;
			egwStub.set_preference = originalSetPreference;
		}
	});

	/**
	 * Contract under test:
	 * - Child rows rendered inside expanded child datagrids are equivalent to top-level rows for action materialization.
	 *
	 * Setup strategy:
	 * - Render a real Et2Nextmatch and append a child datagrid inside the root datagrid shadow rows.
	 * - Select a child row id through the action controller selection bridge.
	 *
	 * Pass criteria:
	 * - The action object manager receives an object for the child row id.
	 * - The action object interface points at the child datagrid row element.
	 */
	it("materializes selected child datagrid rows as action objects", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const rootRows = await getRenderableRootRows(el);
		const {childGrid, row: childRow} = await makeSyntheticChildGrid(rootRows, "addressbook::child-1");

		const materialized : any[] = [];
		const controller = (el as any)._actionController as Et2NextmatchActionController;
		(controller as any).actionManager = {children: []};
		(controller as any).objectManager = makeFakeObjectManager((rowId, aoi) =>
		{
			const rowObject = makeFakeRowObject({id: rowId, iface: aoi});
			materialized.push({rowId, rowObject});
			return rowObject;
		});
		(controller as any).getRowsBodies = () => [syntheticRowsBody(childGrid)];

		controller.handleSelectionChanged({
			selectedRowIds: ["addressbook::child-1"],
			activeRowId: "addressbook::child-1",
			allSelected: false
		});

		assert.deepEqual(materialized.map((entry) => entry.rowId), ["addressbook::child-1"]);
		assert.strictEqual(
			materialized[0].rowObject.iface.getDOMNode(),
			childRow,
			"child row action object should bind to the child datagrid row element"
		);

		el.remove();
	});

	/**
	 * Contract under test:
	 * - Context/action target lookup finds rows inside expanded child datagrids.
	 *
	 * Setup strategy:
	 * - Render a real Et2Nextmatch and append a child datagrid inside the root
	 *   datagrid rows area.
	 * - Dispatch a composed context event from the rendered child row.
	 *
	 * Pass criteria:
	 * - The action target is the child row element.
	 * - The materialized action object id is the child row id.
	 */
	it("resolves child datagrid rows as action targets", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const rootRows = await getRenderableRootRows(el);
		const {childGrid, row: childRow} = await makeSyntheticChildGrid(rootRows, "addressbook::child-context");

		const materialized : any[] = [];
		const controller = (el as any)._actionController as Et2NextmatchActionController;
		(controller as any).actionManager = {children: []};
		(controller as any).objectManager = makeFakeObjectManager((rowId, aoi) =>
		{
			const rowObject = makeFakeRowObject({id: rowId, iface: aoi});
			materialized.push({rowId, rowObject});
			return rowObject;
		});
		(controller as any).getRowsBodies = () => [syntheticRowsBody(childGrid)];

		const event = new MouseEvent("contextmenu", {bubbles: true, cancelable: true, composed: true});
		Object.defineProperty(event, "composedPath", {
			value: () => [childRow],
			configurable: true
		});
		const target = controller.findActionTarget(event);

		assert.strictEqual(target.target, childRow, "action target should be the child row element");
		assert.equal(target.action?.id, "addressbook::child-context", "action object should use the child row id");
		assert.deepEqual(materialized.map((entry) => entry.rowId), ["addressbook::child-context"]);

		el.remove();
	});

	/**
	 * Contract under test:
	 * - Multi-select state is aggregated across multiple child grids instead of
	 *   being replaced by the most recently changed child grid.
	 *
	 * Setup strategy:
	 * - Render a Nextmatch with two child datagrids inside the root grid.
	 * - Select one row in each child grid through their public selection API.
	 *
	 * Pass criteria:
	 * - Et2Nextmatch.getSelection() returns both selected child row ids.
	 */
	it("aggregates selected rows from multiple child datagrids", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const rootRows = await getRenderableRootRows(el);
		const makeChildGrid = async(rowId : string, parentRowId : string) =>
		{
			const {childGrid} = await makeSyntheticChildGrid(rootRows, rowId, parentRowId);
			return childGrid;
		};

		const firstChild = await makeChildGrid("addressbook::child-a", "parent-a");
		const secondChild = await makeChildGrid("addressbook::child-b", "parent-b");

		const rootGrid = el.shadowRoot!.querySelector("et2-datagrid") as any;
		selectSyntheticGridRow(el, rootGrid, firstChild, "addressbook::child-a");
		selectSyntheticGridRow(el, rootGrid, secondChild, "addressbook::child-b");

		assert.sameMembers(
			el.getSelection().ids,
			["addressbook::child-a", "addressbook::child-b"],
			"selection should include rows selected in both child grids"
		);

		el.remove();
	});

	it("clears parent and sibling selections when a single-select child grid selects a row", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const rootGrid = el.shadowRoot!.querySelector("et2-datagrid") as any;
		const rootRows = await getRenderableRootRows(el, [{id: "addressbook::parent", title: "Parent"}]);
		const makeChildGrid = async(rowId : string, parentRowId : string, selectionMode : "single" | "multiple" = "multiple") =>
		{
			const {childGrid} = await makeSyntheticChildGrid(rootRows, rowId, parentRowId, selectionMode);
			return childGrid;
		};

		const firstChild = await makeChildGrid("addressbook::child-a", "parent-a");
		const secondChild = await makeChildGrid("addressbook::child-b", "parent-b", "single");
		(el as any)._childGrids = () => [firstChild, secondChild];
		selectSyntheticGridRow(el, rootGrid, rootGrid, "addressbook::parent");
		selectSyntheticGridRow(el, rootGrid, firstChild, "addressbook::child-a");
		selectSyntheticGridRow(el, rootGrid, secondChild, "addressbook::child-b");

		assert.deepEqual(el.getSelection().ids, ["addressbook::child-b"], "single-select child should be the only selected grid");
		assert.deepEqual(Array.from((rootGrid as any).selectedRowIds), [], "parent grid selection should be cleared");
		assert.deepEqual(Array.from((firstChild as any).selectedRowIds), [], "sibling child selection should be cleared");

		el.remove();
	});

	it("clears parent and child selections on plain pointer replacement", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const rootGrid = el.shadowRoot!.querySelector("et2-datagrid") as any;
		const rootRows = await getRenderableRootRows(el, [{id: "addressbook::parent", title: "Parent"}]);
		const {childGrid} = await makeSyntheticChildGrid(rootRows, "addressbook::child", "parent");
		(el as any)._childGrids = () => [childGrid];

		selectSyntheticGridRow(el, rootGrid, rootGrid, "addressbook::parent");
		selectSyntheticGridRow(el, rootGrid, childGrid, "addressbook::child");
		assert.sameMembers(
			el.getSelection().ids,
			["addressbook::parent", "addressbook::child"],
			"programmatic selection can still aggregate across grids"
		);

		selectSyntheticGridRow(el, rootGrid, rootGrid, "addressbook::parent", true);
		assert.deepEqual(el.getSelection().ids, ["addressbook::parent"], "plain parent click should clear child selection");
		assert.deepEqual(Array.from((childGrid as any).selectedRowIds), [], "child grid DOM selection should be cleared");

		selectSyntheticGridRow(el, rootGrid, childGrid, "addressbook::child");
		assert.sameMembers(
			el.getSelection().ids,
			["addressbook::parent", "addressbook::child"],
			"setup should restore both selections before testing child click"
		);

		selectSyntheticGridRow(el, rootGrid, childGrid, "addressbook::child", true);
		assert.deepEqual(el.getSelection().ids, ["addressbook::child"], "plain child click should clear parent selection");
		assert.deepEqual(Array.from((rootGrid as any).selectedRowIds), [], "parent grid DOM selection should be cleared");

		el.remove();
	});

	it("submits selected rows aggregated from multiple child datagrids", async() =>
	{
		const el = new Et2Nextmatch();
		el.id = "nm";
		const submit = sinon.spy();
		el.setInstanceManager({
			submit,
			DOMContainer: document.body,
			app: "addressbook",
			uniqueId: "nm_child_selection_submit_uid"
		} as any);
		document.body.append(el);
		await el.updateComplete;

		const action : any = {
			id: "view_org",
			data: {}
		};
		const controller : any = (el as any)._actionController;
		controller.actionManager = {
			getActionById: (id) => id === "view_org" ? action : null,
			getActionsByAttr: () => []
		};
		const rootGrid = el.shadowRoot!.querySelector("et2-datagrid") as any;
		const rootRows = await getRenderableRootRows(el);
		const makeChildGrid = async(rowId : string, parentRowId : string) =>
		{
			const {childGrid} = await makeSyntheticChildGrid(rootRows, rowId, parentRowId);
			return childGrid;
		};

		const firstChild = await makeChildGrid("addressbook::child-a", "parent-a");
		const secondChild = await makeChildGrid("addressbook::child-b", "parent-b");
		selectSyntheticGridRow(el, rootGrid, firstChild, "addressbook::child-a");
		selectSyntheticGridRow(el, rootGrid, secondChild, "addressbook::child-b");
		el.executeAction("view_org", undefined, {nmAction: "submit"});

		assert.isTrue(submit.calledOnce, "submit action should submit the instance manager");
		assert.sameMembers(el.value.selected, ["child-a", "child-b"], "submit payload should include selected rows from both child grids");

		el.remove();
	});

	it("keeps only one active row across parent and child datagrids", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const rootGrid = el.shadowRoot!.querySelector("et2-datagrid") as any;
		const rootRows = await getRenderableRootRows(el, [{id: "addressbook::parent", title: "Parent"}]);
		const makeChildGrid = async(rowId : string, parentRowId : string) =>
		{
			const {childGrid} = await makeSyntheticChildGrid(rootRows, rowId, parentRowId);
			return childGrid;
		};

		const firstChild = await makeChildGrid("addressbook::child-a", "parent-a");
		const secondChild = await makeChildGrid("addressbook::child-b", "parent-b");
		(el as any)._childGrids = () => [firstChild, secondChild];
		activateSyntheticGridRow(el, rootGrid, rootGrid, "addressbook::parent");
		activateSyntheticGridRow(el, rootGrid, firstChild, "addressbook::child-a");
		activateSyntheticGridRow(el, rootGrid, secondChild, "addressbook::child-b");

		assert.isNull((rootGrid as any).activeRowId, "parent active row should be cleared when child grid becomes active");
		assert.isNull((firstChild as any).activeRowId, "sibling child active row should be cleared");
		assert.equal((secondChild as any).activeRowId, "addressbook::child-b", "latest active child grid should keep active row");

		el.remove();
	});

	it("can execute a plain action through the controller submit path", () =>
	{
		const el = new Et2Nextmatch();
		el.id = "nm";
		const submit = sinon.spy();
		el.setInstanceManager({
			submit,
			DOMContainer: document.body,
			app: "addressbook",
			uniqueId: "nm_view_org_uid"
		} as any);
		const action : any = {
			id: "view_org",
			data: {}
		};
		const controller : any = (el as any)._actionController;
		controller.actionManager = {
			getActionById: (id) => id === "view_org" ? action : null,
			getActionsByAttr: () => []
		};

		const handled = el.executeAction("view_org", {ids: ["org_name:Example"], all: false}, {nmAction: "submit"});
		const value = el.value;

		assert.isTrue(handled, "existing action should be handled");
		assert.isTrue(submit.calledOnce, "forced submit action should submit the instance manager");
		assert.deepEqual(value.selected, ["org_name:Example"], "selected ids should be submitted");
		assert.equal(value.action, "view_org", "default action_var should receive the action id");
		assert.notProperty(action.data, "nm_action", "temporary nm_action should not remain on action data");
	});

	it("executes actions against the current selection when selection is omitted", () =>
	{
		const el = new Et2Nextmatch();
		el.id = "nm";
		const submit = sinon.spy();
		el.setInstanceManager({
			submit,
			DOMContainer: document.body,
			app: "addressbook",
			uniqueId: "nm_current_selection_uid"
		} as any);
		const action : any = {
			id: "view_org",
			data: {}
		};
		const controller : any = (el as any)._actionController;
		controller.actionManager = {
			getActionById: (id) => id === "view_org" ? action : null,
			getActionsByAttr: () => []
		};
		sinon.stub(el, "getSelection").returns({ids: ["addressbook::99"], all: false});

		el.executeAction("view_org", undefined, {nmAction: "submit"});

		assert.deepEqual(el.value.selected, ["99"], "omitted selection should use the nextmatch current selection");
	});

	/**
	 * Contract under test:
	 * - Several apps (eg. tracker, infolog) still declare an "open_popup" action's popup as a
	 *   plain, CSS-toggled element (`<et2-box id="foo_popup" class="action_popup prompt">`) left
	 *   over from the legacy `<nextmatch>` widget, instead of a real `<et2-dialog>`.
	 * - openActionPopup() must upgrade that element into a real dialog and open it - like
	 *   nm_open_popup() already does for the few actions whose onExecute calls it directly -
	 *   instead of failing to find a dialog API on it and silently falling through to a real
	 *   form submit.
	 *
	 * Setup strategy:
	 * - Build a minimal non-dialog popup element (plain box, ".promptheader" title, one
	 *   "et2-button" child) named "<action id>_popup", matching the affected templates.
	 * - Execute the action as "open_popup".
	 *
	 * Pass criteria:
	 * - The instance manager's submit() is never called.
	 * - The popup element is upgraded in place into an Et2Dialog and shown.
	 */
	it("upgrades a legacy non-dialog action popup instead of falling through to submit", () =>
	{
		const el = new Et2Nextmatch();
		el.id = "nm";
		const submit = sinon.spy();
		el.setInstanceManager({
			submit,
			DOMContainer: document.body,
			app: "tracker",
			uniqueId: "nm_legacy_popup_uid"
		} as any);

		const popup = document.createElement("div");
		popup.id = "admin_popup";
		popup.className = "action_popup prompt";
		const header = document.createElement("div");
		header.className = "promptheader";
		popup.append(header);
		popup.append(document.createElement("et2-button"));
		document.body.append(popup);

		const action : any = {id: "admin", data: {}};
		const controller : any = (el as any)._actionController;
		controller.actionManager = {
			getActionById: (id) => id === "admin" ? action : null,
			getActionsByAttr: () => []
		};

		try
		{
			const handled = el.executeAction("admin", {ids: ["tracker::10"], all: false}, {nmAction: "open_popup"});

			assert.isTrue(handled, "open_popup action should report itself as handled");
			assert.isFalse(submit.called, "a legacy non-dialog popup must not fall through to a real submit");

			const upgraded = document.body.querySelector("#admin_popup");
			assert.instanceOf(upgraded, Et2Dialog, "plain popup element should be upgraded into a real dialog");
			assert.isTrue((upgraded as any).open, "upgraded dialog should be shown");
		}
		finally
		{
			document.body.querySelector("#admin_popup")?.remove();
		}
	});

	/**
	 * Contract under test:
	 * - The global nm_action() kept for old app code (eg. 'onExecute' => 'javaScript:nm_action')
	 *   hands the action to the nextmatch it belongs to - found through `data.nextmatch` on the
	 *   action or one of its parents - which runs it with the ids nm_action() was given.
	 *
	 * Setup strategy:
	 * - A child action whose parent carries the nextmatch, run as "submit" through window.nm_action.
	 *
	 * Pass criteria:
	 * - The instance manager submits, with the given ids and the child action's id.
	 */
	it("runs the global nm_action() through the nextmatch the action belongs to", () =>
	{
		const el = new Et2Nextmatch();
		el.id = "nm";
		const submit = sinon.spy();
		el.setInstanceManager({
			submit,
			DOMContainer: document.body,
			app: "addressbook",
			uniqueId: "nm_global_action_uid"
		} as any);
		(el as any)._actionController.actionManager = {getActionsByAttr: () => []};
		const parent : any = {id: "menu", data: {nextmatch: el}};
		const action : any = {id: "archive", parent, data: {nm_action: "submit"}};

		(<any>window).nm_action(action, [], null, {ids: ["addressbook::5"], all: false});

		assert.isTrue(submit.calledOnce, "nm_action() should submit through the nextmatch");
		assert.deepEqual(el.value.selected, ["5"], "the ids given to nm_action() should be submitted");
		assert.equal(el.value.action, "archive", "the action id should be submitted");
	});

	/**
	 * Contract under test:
	 * - A button in a plain action popup box (upgraded to a dialog at runtime) calls
	 *   nm_submit_popup(this), which submits the popup's action for the rows the popup was opened
	 *   for - not open the popup again, which is what its nm_action "open_popup" alone would do.
	 *
	 * Setup strategy:
	 * - A plain "<action>_popup" box with one button whose onclick is nm_submit_popup(this); open it
	 *   through the action, then click the button.
	 *
	 * Pass criteria:
	 * - The instance manager submits once, with the popup's rows and action, and the action's own
	 *   nm_action is unchanged afterwards.
	 */
	it("submits a legacy action popup through nm_submit_popup()", async() =>
	{
		const el = new Et2Nextmatch();
		el.id = "nm";
		const submit = sinon.spy();
		el.setInstanceManager({
			submit,
			DOMContainer: document.body,
			app: "tracker",
			uniqueId: "nm_legacy_submit_uid"
		} as any);

		const popup = document.createElement("div");
		popup.id = "assign_popup";
		popup.className = "action_popup prompt";
		// a function, as loading a template compiles an onclick attribute into one
		const button = document.createElement("et2-button");
		button.id = "assign_action[ok]";
		button.onclick = function() { return (<any>window).nm_submit_popup(this); };
		popup.append(button);
		document.body.append(popup);

		const action : any = {id: "assign", data: {}};
		const controller : any = (el as any)._actionController;
		controller.actionManager = {
			getActionById: (id) => id === "assign" ? action : null,
			getActionsByAttr: () => []
		};

		try
		{
			action.data.nm_action = "open_popup";
			el.executeAction("assign", {ids: ["tracker::10"], all: false});
			assert.isFalse(submit.called, "opening the popup must not submit");

			await (<any>button).updateComplete;
			button.click();

			assert.isTrue(submit.calledOnce, "the popup's button should submit the action");
			assert.deepEqual(el.value.selected, ["10"], "the popup's rows should be submitted");
			assert.equal(el.value.action, "assign", "the popup's action should be submitted");
			assert.equal(action.data.nm_action, "open_popup", "the action's nm_action should be restored");
		}
		finally
		{
			document.body.querySelector("#assign_popup")?.remove();
		}
	});

	/**
	 * Contract under test:
	 * - Nextmatch action manager wiring must work without relying on window global action getter functions.
	 *
	 * Setup strategy:
	 * - Explicitly clear `window.egw_getActionManager` and `window.egw_getObjectManager`.
	 * - Use the component's normal action setup and trigger context menu on a row.
	 *
	 * Pass criteria:
	 * - Contextmenu path still resolves row and marks it selected.
	 */
	it("falls back to window action getters when module getters are missing", async() =>
	{
		const windowActionGetter = () => ({source: "window-action"});
		const windowObjectGetter = () => ({source: "window-object"});
		const resolved = resolveActionApiGetters(
			{egw_getActionManager: null, egw_getObjectManager: null},
			{egw_getActionManager: windowActionGetter, egw_getObjectManager: windowObjectGetter}
		);

		assert.strictEqual(resolved.getActionManager, windowActionGetter, "window action getter should be used when module getter is null");
		assert.strictEqual(resolved.getObjectManager, windowObjectGetter, "window object getter should be used when module getter is null");
	});

	/**
	 * Contract under test:
	 * - Holding Ctrl while right-clicking bypasses nextmatch custom popup interception.
	 *
	 * Setup strategy:
	 * - Stub placeholder and row popup controller methods.
	 * - Dispatch cancelable `contextmenu` with `ctrlKey=true` from a row node.
	 *
	 * Pass criteria:
	 * - Event is not prevented.
	 * - Neither placeholder nor row popup controller path is invoked.
	 */
	it("skips custom context popup handling when ctrl key is pressed", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const triggerPlaceholderPopup = sinon.stub((el as any)._actionController, "triggerPlaceholderPopup").returns(true);
		const triggerPopupForRow = sinon.stub((el as any)._actionController, "triggerPopupForRow").returns(true);

		const row = document.createElement("div");
		row.setAttribute("data-row-id", "row::ctrl");
		el.shadowRoot?.append(row);

		const event = new MouseEvent("contextmenu", {
			bubbles: true,
			composed: true,
			cancelable: true,
			ctrlKey: true
		});
		row.dispatchEvent(event);

		assert.isFalse(event.defaultPrevented, "native menu should not be prevented when ctrl is held");
		assert.isFalse(triggerPlaceholderPopup.called, "placeholder popup should not be called with ctrl key");
		assert.isFalse(triggerPopupForRow.called, "row popup should not be called with ctrl key");

		triggerPlaceholderPopup.restore();
		triggerPopupForRow.restore();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Right-clicking a visible row after the addressbook named row template
	 *   has loaded and the grid has been scrolled must not surface the datagrid
	 *   missing-template warning.
	 *
	 * Setup strategy:
	 * - Configure the same named template used by addressbook `index.xet`.
	 * - Resolve template data and preload enough rows for a visible grid.
	 * - Dispatch scroll and then a composed contextmenu event from a rendered row.
	 *
	 * Pass criteria:
	 * - Rows are rendered before the contextmenu event.
	 * - Row context-menu handling is invoked.
	 * - `Et2Datagrid: No row template configured` is not logged.
	 */
	it("does not warn about missing row template when right-clicking a visible row after scroll", async() =>
	{
		const el = new Et2Nextmatch();
		el.setAttribute("template", "addressbook.index.rows");
		el.rows = [{
			id: "addressbook::1",
			data: {name: "Contact 1"}
		}];
		const rowTemplate = document.createElement("template");
		rowTemplate.innerHTML = `
			<tr>
				<td data-col-key="name"><span data-name="name"></span></td>
			</tr>
		`;
		const fromTemplate = sinon.stub((el as any)._rowProvider, "fromTemplate").resolves({
			rowTemplateId: "addressbook.index.rows",
			rowTemplate,
			rowTemplateXml: null,
			rowTemplateAttrMap: {},
			loaderTemplate: null,
			columns: [{key: "name", title: "Name"}]
		});
		let debug : sinon.SinonSpy | null = null;
		let triggerPopupForRow : sinon.SinonStub | null = null;
		try
		{
			debug = sinon.spy(egwStub, "debug");
			document.body.append(el);
			await el.updateComplete;
			await el.updateComplete;

			const datagrid = el.shadowRoot?.querySelector("et2-datagrid") as HTMLElement & { updateComplete? : Promise<unknown> };
			await datagrid?.updateComplete;
			await waitForDatagridRows(datagrid, 1);
			assert.isTrue(!!(datagrid as any)?.templateData?.rowTemplate, "row template should be loaded before right-click");
			assert.equal((datagrid as any)?.rows?.length, 1, "datagrid should have row data before right-click");

			const body = datagrid?.shadowRoot?.querySelector(".dg-body") as HTMLElement | null;
			body!.scrollTop = 120;
			body!.dispatchEvent(new Event("scroll", {bubbles: true, composed: true}));

			const row = await waitForRenderedDatagridRow(datagrid, "addressbook::1");
			assert.isNotNull(row, "a row should be visible before right-click");

			triggerPopupForRow = sinon.stub((el as any)._actionController, "triggerPopupForRow").returns(true);
			const event = new MouseEvent("contextmenu", {bubbles: true, cancelable: true, composed: true});
			row!.dispatchEvent(event);

			assert.isTrue(triggerPopupForRow.calledOnce, "right-click should use row popup handling");
			assert.isTrue(event.defaultPrevented, "row context menu should be intercepted");
			assert.isFalse(debug!.getCalls().some((call) =>
					(call.args as any[])[0] === "warn" && (call.args as any[])[1] === "Et2Datagrid: No row template configured"),
				"missing-template warning should not be logged after rows are visible");
		}
		finally
		{
			triggerPopupForRow?.restore();
			debug?.restore();
			fromTemplate.restore();
			el.remove();
		}
	});

	/**
	 * Contract under test:
	 * - Right-clicking a row while the addressbook named row template is still
	 *   loading must not surface the datagrid missing-template warning.
	 *
	 * Setup strategy:
	 * - Configure the same named template used by addressbook `index.xet`.
	 * - Keep row-template resolution pending during first render.
	 * - Dispatch a composed contextmenu event from a datagrid row.
	 *
	 * Pass criteria:
	 * - Row context-menu handling is invoked.
	 * - `Et2Datagrid: No row template configured` is not logged before template
	 *   resolution completes.
	 */
	it("does not warn about missing row template when right-clicking a row during initial template load", async() =>
	{
		const el = new Et2Nextmatch();
		el.setAttribute("template", "addressbook.index.rows");
		let resolveTemplate : (value : any) => void = () => {};
		const templatePromise = new Promise((resolve) =>
		{
			resolveTemplate = resolve;
		});
		const fromTemplate = sinon.stub((el as any)._rowProvider, "fromTemplate").returns(templatePromise);
		let debug : sinon.SinonSpy | null = null;
		let triggerPopupForRow : sinon.SinonStub | null = null;
		try
		{
			debug = sinon.spy(egwStub, "debug");
			document.body.append(el);
			await el.updateComplete;

			const datagrid = el.shadowRoot?.querySelector("et2-datagrid") as HTMLElement & { updateComplete? : Promise<unknown> };
			await datagrid?.updateComplete;

			const row = document.createElement("tr");
			row.setAttribute("data-row-id", "addressbook::1");
			datagrid?.shadowRoot?.append(row);
			triggerPopupForRow = sinon.stub((el as any)._actionController, "triggerPopupForRow").returns(true);
			const event = new MouseEvent("contextmenu", {bubbles: true, cancelable: true, composed: true});
			row.dispatchEvent(event);

			assert.isTrue(triggerPopupForRow.calledOnce, "right-click should use row popup handling");
			assert.isTrue(event.defaultPrevented, "row context menu should be intercepted");
			assert.isFalse(debug!.getCalls().some((call) =>
					(call.args as any[])[0] === "warn" && (call.args as any[])[1] === "Et2Datagrid: No row template configured"),
				"missing-template warning should not be logged while row template is loading");
		}
		finally
		{
			resolveTemplate(null);
			await Promise.resolve();
			triggerPopupForRow?.restore();
			debug?.restore();
			fromTemplate.restore();
			el.remove();
		}
	});

	/**
	 * Contract under test:
	 * - Right-clicking the last visible row after scrolling must not throw when
	 *   the datagrid's virtualized row index cache contains unloaded gaps.
	 *
	 * Setup strategy:
	 * - Render a Nextmatch with a child datagrid.
	 * - Emulate sparse datagrid row state with only the last row loaded.
	 * - Dispatch contextmenu from that last row.
	 *
	 * Pass criteria:
	 * - Contextmenu handling does not throw while selecting the action row.
	 * - The last row is selected through the datagrid.
	 */
	it("selects sparse last row without throwing when right-clicked", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const datagrid = el.shadowRoot?.querySelector("et2-datagrid") as any;
		datagrid.rows = [{id: "addressbook::last", data: {label: "Last row"}}];
		datagrid._rowsByIndex = [
			undefined,
			undefined,
			{id: "addressbook::last", data: {label: "Last row"}}
		];
		const row = document.createElement("tr");
		row.setAttribute("data-row-id", "addressbook::last");
		datagrid.shadowRoot?.append(row);
		const controller : any = (el as any)._actionController;
		const fakeRowObject = {
			forceSelection: sinon.spy(),
			setSelected: sinon.spy(),
			setFocused: sinon.spy(),
			executeActionImplementation: sinon.stub().returns(true)
		};
		const ensureRowActionObject = sinon.stub(controller, "ensureRowActionObject").returns(fakeRowObject);

		const event = new MouseEvent("contextmenu", {bubbles: true, cancelable: true, composed: true});
		assert.doesNotThrow(() => row.dispatchEvent(event),
			"right-click on sparse last row should not throw while selecting it");
		assert.deepEqual(Array.from(datagrid.selectedRowIds), ["addressbook::last"], "last row should be selected");
		assert.equal(datagrid.activeRowIndex, 2, "selection should use sparse row index");
		assert.isTrue(fakeRowObject.forceSelection.calledOnce, "action row should still be force-selected");

		ensureRowActionObject.restore();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Row popup flow does not re-select rows that are already selected.
	 *
	 * Setup strategy:
	 * - Stub row lookup/object creation and mark requested row as pre-selected.
	 * - Spy on host `selectSingleRow()` and trigger row popup execution.
	 *
	 * Pass criteria:
	 * - `selectSingleRow()` is not called for an already-selected row.
	 * - Row object selection focus path still executes.
	 */
	it("does not call selectSingleRow when context row is already selected", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;
		const controller : any = (el as any)._actionController;
		const row = document.createElement("div");
		row.setAttribute("data-row-id", "row::same");
		const fakeRowObject = {
			forceSelection: sinon.spy(),
			setSelected: sinon.spy(),
			setFocused: sinon.spy(),
			executeActionImplementation: sinon.stub().returns(true)
		};

		const findEventRow = sinon.stub(controller, "findEventRow").returns({rowId: "row::same", rowElement: row});
		const ensureRowActionObject = sinon.stub(controller, "ensureRowActionObject").returns(fakeRowObject);
		const selectSingleRow = sinon.spy(el, "selectSingleRow");

		controller.selectedRowIds = ["row::same"];
		controller.allSelected = false;
		controller.triggerPopupForRow(new MouseEvent("contextmenu", {bubbles: true, composed: true, cancelable: true}));

		assert.isFalse(selectSingleRow.called, "already-selected row should not be selected again");
		assert.isTrue(fakeRowObject.forceSelection.calledOnce, "row forceSelection should still run");

		findEventRow.restore();
		ensureRowActionObject.restore();
		selectSingleRow.restore();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Double-click on a row executes the default popup action instead of selecting row text.
	 *
	 * Setup strategy:
	 * - Render a lightweight row in the component shadow root.
	 * - Stub row default-action trigger on the action controller.
	 * - Dispatch cancelable `dblclick` from row text.
	 *
	 * Pass criteria:
	 * - Controller default-action path is invoked once.
	 * - Browser default is prevented for the double-click.
	 */
	it("routes row double-click to the default action handler", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		const row = document.createElement("div");
		row.setAttribute("data-row-id", "row::dbl");
		const text = document.createElement("span");
		text.textContent = "Double click me";
		row.append(text);
		el.shadowRoot?.append(row);

		const triggerDefaultActionForRow = sinon.stub((el as any)._actionController, "triggerDefaultActionForRow").returns(true);
		const event = new MouseEvent("dblclick", {
			bubbles: true,
			composed: true,
			cancelable: true,
			button: 0
		});
		text.dispatchEvent(event);

		assert.isTrue(triggerDefaultActionForRow.calledOnce, "double-click should execute row default action");
		assert.isTrue(event.defaultPrevented, "double-click should suppress native text-selection behavior");

		triggerDefaultActionForRow.restore();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Mobile default-click-to-open must not accumulate duplicate listeners on
	 *   the shared rows container as new virtualized rows are materialized.
	 *
	 * Background:
	 * - Nextmatch rows are virtualized: ensureRowActionObject() creates a
	 *   brand-new action-object interface (AOI) for every distinct row the
	 *   first time it's selected/clicked. Each row's EgwActionObject points
	 *   findActionTargetHandler at the shared objectManager, whose own AOI
	 *   (dragDropAOI) already registers directly on the shared rows container
	 *   (see syncDragDropRegistration()). EgwPopupActionImplementation.
	 *   registerAction() now refuses to bind anything for a delegate whose own
	 *   DOM node differs from that parent node - matching how
	 *   egwDragActionImplementation/EgwDropActionImplementation already behave -
	 *   so no row ever adds its own copy of the listener. Before that fix, the
	 *   "already delegated" check was tracked per-row-AOI rather than per-
	 *   parent-node, so every newly materialized row believed it was first and
	 *   permanently added another 'click' listener (mobile binds via
	 *   addEventListener, not desktop's idempotent property assignment),
	 *   opening one dialog per distinct row ever materialized in the session.
	 *
	 * Setup strategy:
	 * - Build a real controller against a real rows container and register a
	 *   real popup action, so the real egw_action registration path runs.
	 * - Force window.egwIsMobile() to report true, matching the reported
	 *   platform.
	 * - Materialize several distinct rows the same way selection/keyboard
	 *   navigation/taps do, via the controller's own row-materialization entry
	 *   point.
	 *
	 * Pass criteria:
	 * - No additional 'click' listener is added to the shared rows container
	 *   beyond the one binding the container already owns.
	 */
	it("does not accumulate duplicate default-click listeners on the shared rows container as rows are materialized (mobile)", () =>
	{
		const originalIsMobile = window.egwIsMobile;
		(window as any).egwIsMobile = () => true;

		const rows = document.createElement("tbody");
		rows.id = "rows";
		document.body.append(rows);

		const controller : any = new Et2NextmatchActionController({
			id: `nm_mobile_click_dedup_${Date.now()}`,
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.getRowsBody = () => rows;

		try
		{
			controller.initActions({
				open: {type: "popup", caption: "Open"}
			});

			const addEventListenerSpy = sinon.spy(rows, "addEventListener");

			for(const rowId of ["row::a", "row::b", "row::c"])
			{
				const rowElement = document.createElement("tr");
				rowElement.setAttribute("data-row-id", rowId);
				rows.append(rowElement);
				controller.ensureRowActionObject(rowId, rowElement);
			}

			const newClickBindings = addEventListenerSpy.getCalls().filter((call : any) => call.args[0] === "click");
			assert.lengthOf(newClickBindings, 0, "materializing new virtualized rows must not add duplicate default-click listeners on the shared rows container");

			addEventListenerSpy.restore();
		}
		finally
		{
			(window as any).egwIsMobile = originalIsMobile;
			rows.remove();
		}
	});

	/**
	 * Contract under test:
	 * - EgwPopupActionImplementation.registerAction() must never bind a listener
	 *   for a delegate whose own DOM node differs from its parent's node,
	 *   matching egwDragActionImplementation/EgwDropActionImplementation's
	 *   existing `node !== parentNode -> return false` guard.
	 *
	 * Background:
	 * - This is the framework-level fix underlying the Nextmatch regression
	 *   test above: a widget with many distinct children (e.g. Nextmatch's
	 *   virtualized rows) delegates action-target resolution to a shared
	 *   parent via findActionTargetHandler. The parent registers its own real
	 *   listener directly; children must never add their own copy, regardless
	 *   of how many distinct child AOIs ever call registerAction.
	 *
	 * Setup strategy:
	 * - A parent node with its own AOI/context (node === parentNode) and three
	 *   distinct child AOIs/contexts that each delegate to that same parent.
	 *
	 * Pass criteria:
	 * - Only the parent's own registerAction() call binds a real listener;
	 *   every child call returns false and adds nothing to the DOM.
	 */
	it("never binds a listener for a delegate whose node differs from its parent's node", () =>
	{
		const popup : any = new EgwPopupActionImplementation();
		const parentNode = document.createElement("div");
		document.body.append(parentNode);
		(parentNode as any).findActionTarget = () => ({target: null, action: null});

		// The parent's AOI needs getWidget() (read by registerAction() to resolve parentNode
		// via _context.findActionTargetHandler.iface.getWidget()) in addition to getDOMNode()
		// (read for its own direct registration) - matching Et2NextmatchDragDropAOI/
		// EgwDragDropShoelaceTree, which implement both against the same underlying node.
		const parentAoi : any = {getDOMNode: () => parentNode, getWidget: () => parentNode};
		const parentContext : any = {iface: parentAoi, manager: {getActionsByAttr: () => []}};
		const addEventListenerSpy = sinon.spy(parentNode, "addEventListener");

		try
		{
			// Parent registers itself directly (no findActionTargetHandler of its own) -
			// mirrors Et2NextmatchActionController's objectManager / Et2Tree's widget_object.
			const parentRegistered = popup.registerAction(parentAoi, sinon.spy(), parentContext);
			assert.isTrue(parentRegistered, "the parent's own direct registration should succeed");

			for(const id of ["child::a", "child::b", "child::c"])
			{
				const childNode = document.createElement("div");
				const childAoi : any = {getDOMNode: () => childNode};
				const childContext : any = {
					iface: childAoi,
					manager: {getActionsByAttr: () => []},
					// Points at the parent's own EgwActionObject-like context (which has .iface),
					// not directly at its AOI - matching how Et2NextmatchActionController sets
					// rowObject.findActionTargetHandler = this.objectManager (not = dragDropAOI).
					findActionTargetHandler: parentContext
				};
				const childRegistered = popup.registerAction(childAoi, sinon.spy(), childContext);
				assert.isFalse(childRegistered, `delegate ${id} must not bind its own listener onto the shared parent`);
			}

			const clickBindings = addEventListenerSpy.getCalls().filter((call : any) => call.args[0] === "click" || call.args[0] === "contextmenu");
			assert.lengthOf(clickBindings, 1, "only the parent's own registration should ever bind a real listener on the shared node");
		}
		finally
		{
			addEventListenerSpy.restore();
			parentNode.remove();
		}
	});

	/**
	 * Contract under test:
	 * - registerAction() -> unregisterAction() -> registerAction() on the same
	 *   node/AOI must leave exactly one live default-click binding, not two.
	 *
	 * Background:
	 * - registerAction() used to bookkeep a bogus {type:'contextmenu',
	 *   listener:_callback} entry that never matched the real 'click'/
	 *   'ondblclick' binding _registerDefault() actually created, so
	 *   unregisterAction() could never remove it. Any widget that re-registers
	 *   on the same node/AOI (Et2NextmatchActionController.
	 *   syncDragDropRegistration(), called on every render; Et2Tree's
	 *   _link_actions(); calendar's et2_widget_timegrid on window resize; any
	 *   Et2Widget re-running set_actions()) would accumulate one more listener
	 *   per re-registration on mobile, firing the default action once per
	 *   accumulated listener.
	 *
	 * Pass criteria:
	 * - After register -> unregister -> register, exactly one real 'click'
	 *   entry is tracked, and a single dispatched click fires the callback
	 *   exactly once.
	 */
	it("leaves exactly one live default-click binding after register/unregister/register (mobile)", () =>
	{
		const originalIsMobile = window.egwIsMobile;
		(window as any).egwIsMobile = () => true;

		const popup : any = new EgwPopupActionImplementation();
		const node = document.createElement("div");
		document.body.append(node);

		const aoi : any = {getDOMNode: () => node};
		const context : any = {iface: aoi, manager: {getActionsByAttr: () => []}};
		const callback = sinon.spy();

		try
		{
			popup.registerAction(aoi, callback, context);
			popup.unregisterAction(aoi);
			popup.registerAction(aoi, callback, context);

			const clickEntries = aoi.handlers["popup"].filter((h : any) => h.type === "click");
			assert.lengthOf(clickEntries, 1, "exactly one real click binding should be tracked after re-registration");

			node.dispatchEvent(new MouseEvent("click", {bubbles: true, cancelable: true}));

			assert.equal(callback.callCount, 1, "default action should fire exactly once per click, not once per stale accumulated listener");
		}
		finally
		{
			(window as any).egwIsMobile = originalIsMobile;
			node.remove();
		}
	});

	/**
	 * Contract under test:
	 * - unregisterAction() must clear a desktop default-dblclick binding by
	 *   nulling the `ondblclick` property, since removeEventListener() cannot
	 *   undo a plain property assignment.
	 *
	 * Pass criteria:
	 * - After register, node.ondblclick is a function; after unregister, it's
	 *   null; after re-registering, invoking it fires the callback exactly once.
	 */
	it("clears the ondblclick property binding on unregister (desktop)", () =>
	{
		const popup : any = new EgwPopupActionImplementation();
		const node = document.createElement("div");
		document.body.append(node);

		const aoi : any = {getDOMNode: () => node};
		const context : any = {iface: aoi, manager: {getActionsByAttr: () => []}};
		const callback = sinon.spy();

		try
		{
			popup.registerAction(aoi, callback, context);
			assert.isFunction(node.ondblclick, "default double-click handler should be bound");

			popup.unregisterAction(aoi);
			assert.isNull(node.ondblclick, "unregisterAction should null out the ondblclick property binding");

			popup.registerAction(aoi, callback, context);
			(node.ondblclick as Function)(new MouseEvent("dblclick", {bubbles: true, cancelable: true}));
			assert.equal(callback.callCount, 1, "default action should fire exactly once after re-registration");
		}
		finally
		{
			node.remove();
		}
	});

	/**
	 * Contract under test:
	 * - unregisterAction() must dispose the tapAndSwipe instance _registerContext()
	 *   creates for long-press/tap-and-hold context menu support, not just remove
	 *   the synthetic 'tapandhold' event listener.
	 *
	 * Background:
	 * - _handleTapHold() creates a `new tapAndSwipe(_node, {...})` on every
	 *   registration. tapAndSwipe's constructor binds its own internal
	 *   touchstart/touchend/touchmove/touchcancel listeners directly on the node
	 *   to detect the gesture. Without disposing the instance on unregister,
	 *   every re-registration cycle (e.g. Et2NextmatchActionController.
	 *   syncDragDropRegistration(), called on every render) would leak another
	 *   full instance's worth of touch listeners - each one independently
	 *   detecting the same real gesture and firing its own stale callback,
	 *   the same class of bug as the default-click handler, just for long-press.
	 *
	 * Setup strategy:
	 * - Track net add/remove counts per touch event type across several
	 *   register/unregister cycles on the same node/AOI.
	 *
	 * Pass criteria:
	 * - touchstart/touchend/touchmove/touchcancel all net to zero after each
	 *   full register+unregister cycle - nothing is left bound.
	 */
	it("disposes the tapAndSwipe instance on unregister instead of leaking its touch listeners", () =>
	{
		const popup : any = new EgwPopupActionImplementation();
		const node = document.createElement("div");
		document.body.append(node);

		const aoi : any = {getDOMNode: () => node};
		const context : any = {iface: aoi, manager: {getActionsByAttr: () => []}};
		const callback = sinon.spy();

		const net : Record<string, number> = {};
		const addOrig = node.addEventListener.bind(node);
		const removeOrig = node.removeEventListener.bind(node);
		node.addEventListener = ((type : string, listener : any, opts? : any) =>
		{
			net[type] = (net[type] || 0) + 1;
			return addOrig(type, listener, opts);
		}) as any;
		node.removeEventListener = ((type : string, listener : any, opts? : any) =>
		{
			net[type] = (net[type] || 0) - 1;
			return removeOrig(type, listener, opts);
		}) as any;

		try
		{
			for(let i = 0; i < 4; i++)
			{
				popup.registerAction(aoi, callback, context);
				popup.unregisterAction(aoi);
			}

			for(const type of ["touchstart", "touchend", "touchmove", "touchcancel"])
			{
				assert.equal(net[type], 0, `${type} listeners must not accumulate across repeated register/unregister cycles`);
			}
		}
		finally
		{
			node.remove();
		}
	});

	/**
	 * Contract under test:
	 * - Long-press on touch/pen triggers context popup after delay.
	 *
	 * Setup strategy:
	 * - Use controller in isolation with Sinon fake timers.
	 * - Stub `triggerPopupForRow()` and send touch `pointerdown`.
	 *
	 * Pass criteria:
	 * - Advancing fake clock beyond threshold invokes popup trigger once.
	 */
	it("opens row popup via long-press without waiting in real time", async() =>
	{
		const controller : any = new Et2NextmatchActionController({} as any);
		const clock = sinon.useFakeTimers();
		const triggerPopupForRow = sinon.stub(controller, "triggerPopupForRow").returns(true);
		const event = new PointerEvent("pointerdown", {
			pointerId: 1,
			pointerType: "touch",
			clientX: 12,
			clientY: 22
		});

		try
		{
			controller.handlePointerDown(event);
			clock.tick(560);
			assert.isTrue(triggerPopupForRow.calledOnce, "long-press should trigger popup action");
		}
		finally
		{
			triggerPopupForRow.restore();
			clock.restore();
		}
	});

	/**
	 * Contract under test:
	 * - Mouse-triggered row popup uses pointer coordinates instead of row center.
	 *
	 * Setup strategy:
	 * - Stub row lookup/object creation on the action controller.
	 * - Dispatch `contextmenu` carrying client coordinates.
	 *
	 * Pass criteria:
	 * - Popup implementation receives the original mouse x/y values.
	 */
	it("opens row popup at the mouse cursor position", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;
		const controller : any = (el as any)._actionController;
		const row = document.createElement("div");
		row.setAttribute("data-row-id", "row::cursor");
		const fakeRowObject = {
			forceSelection: sinon.spy(),
			executeActionImplementation: sinon.stub().returns(true)
		};

		sinon.stub(controller, "findEventRow").returns({rowId: "row::cursor", rowElement: row});
		sinon.stub(controller, "ensureRowActionObject").returns(fakeRowObject);

		controller.triggerPopupForRow(new MouseEvent("contextmenu", {
			bubbles: true,
			composed: true,
			cancelable: true,
			clientX: 123,
			clientY: 234
		}));

		const context = fakeRowObject.executeActionImplementation.firstCall.args[0];
		assert.instanceOf(context.event, MouseEvent, "popup context should keep the source mouse event");
		assert.equal(context.posx, 123, "popup should use mouse X for placement");
		assert.equal(context.posy, 234, "popup should use mouse Y for placement");
		assert.equal(context.innerText, "", "popup context should still include row text");

		(controller.findEventRow as sinon.SinonStub).restore();
		(controller.ensureRowActionObject as sinon.SinonStub).restore();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Delegated row popup actions execute on the row object.
	 * - Popup context still exposes the clicked widget as the clipboard/text target.
	 *
	 * Setup strategy:
	 * - Create a row with a child custom element representing a rendered widget.
	 * - Dispatch the contextmenu from the widget while stubbing row/action lookup.
	 *
	 * Pass criteria:
	 * - The popup context target is the widget.
	 * - Context text comes from the widget, not the whole row.
	 */
	it("uses the clicked widget as row popup context target", async() =>
	{
		const el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;
		const controller : any = (el as any)._actionController;
		const row = document.createElement("tr");
		row.setAttribute("data-row-id", "row::clipboard");
		const otherCell = document.createElement("td");
		otherCell.textContent = "Other row text";
		const cell = document.createElement("td");
		const widget = document.createElement("et2-label");
		widget.textContent = "Specific widget text";
		cell.append(widget);
		row.append(otherCell, cell);
		document.body.append(row);
		const fakeRowObject = {
			forceSelection: sinon.spy(),
			executeActionImplementation: sinon.stub().returns(true)
		};

		sinon.stub(controller, "findEventRow").returns({rowId: "row::clipboard", rowElement: row});
		sinon.stub(controller, "ensureRowActionObject").returns(fakeRowObject);

		widget.addEventListener("contextmenu", (event) => controller.triggerPopupForRow(event), {once: true});
		widget.dispatchEvent(new MouseEvent("contextmenu", {
			bubbles: true,
			composed: true,
			cancelable: true,
			clientX: 12,
			clientY: 34
		}));

		const context = fakeRowObject.executeActionImplementation.firstCall.args[0];
		assert.strictEqual(context.target, widget, "popup context should target the clicked widget");
		assert.equal(context.innerText, "Specific widget text", "popup context text should come from the clicked widget");

		(controller.findEventRow as sinon.SinonStub).restore();
		(controller.ensureRowActionObject as sinon.SinonStub).restore();
		row.remove();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Moving pointer beyond movement threshold cancels pending long-press popup.
	 *
	 * Setup strategy:
	 * - Start long-press timer on touch `pointerdown`.
	 * - Send `pointermove` exceeding threshold and advance fake clock.
	 *
	 * Pass criteria:
	 * - Popup trigger is not called after timer duration.
	 */
	it("cancels long-press popup when pointer moves beyond threshold", async() =>
	{
		const controller : any = new Et2NextmatchActionController({} as any);
		const clock = sinon.useFakeTimers();
		const triggerPopupForRow = sinon.stub(controller, "triggerPopupForRow").returns(true);

		try
		{
			controller.handlePointerDown(new PointerEvent("pointerdown", {
				pointerId: 7,
				pointerType: "touch",
				clientX: 10,
				clientY: 10
			}));
			controller.handlePointerMove(new PointerEvent("pointermove", {
				pointerId: 7,
				pointerType: "touch",
				clientX: 25,
				clientY: 10
			}));
			clock.tick(560);
			assert.isFalse(triggerPopupForRow.called, "popup should not open after movement cancels long-press");
		}
		finally
		{
			triggerPopupForRow.restore();
			clock.restore();
		}
	});

	/**
	 * Contract under test:
	 * - Nextmatch shared popup menu is created once and then reused.
	 *
	 * Setup strategy:
	 * - Instantiate popup implementation with deterministic `_buildMenu` stub.
	 * - Execute popup twice in row context on same manager data.
	 *
	 * Pass criteria:
	 * - `_buildMenu()` runs once.
	 * - Built menu is persisted in manager data for reuse.
	 */
	it("reuses nextmatch popup menu after first execution instead of building again", () =>
	{
		const popup : any = new EgwPopupActionImplementation();
		popup.auto_paste = false;
		const menu = {
			showAt: sinon.spy(),
			applyContext: sinon.spy(),
			remove: sinon.spy()
		};
		const buildMenu = sinon.stub(popup, "_buildMenu").returns(menu);
		const selected = [{parent: {manager: {data: {}}}}] as any;
		const context = {posx: 10, posy: 20, event: new MouseEvent("contextmenu")} as any;

		popup.executeImplementation(context, selected, {}, null);
		popup.executeImplementation(context, selected, {}, null);

		assert.equal(buildMenu.callCount, 1, "menu should be built once and reused");
		assert.strictEqual(selected[0].parent.manager.data.menu, menu, "reused menu should be stored on manager data");
		buildMenu.restore();
	});

	/**
	 * Contract under test:
	 * - Legacy async prebuild path is not used for web-component `et2-nextmatch`.
	 *
	 * Setup strategy:
	 * - Call `_registerContext()` with `data.nextmatch` set to `et2-nextmatch` element.
	 * - Stub `_buildMenu()` and advance fake timers.
	 *
	 * Pass criteria:
	 * - `_buildMenu()` is never called by prebuild timeout.
	 * - No cached menu placeholder is written to manager data.
	 */
	it("does not prebuild legacy popup menu for Et2Nextmatch context registration", () =>
	{
		const popup : any = new EgwPopupActionImplementation();
		const clock = sinon.useFakeTimers();
		const buildMenu = sinon.stub(popup, "_buildMenu");
		const context = {
			actionLinks: {open: true},
			parent: {
				manager: {
					data: {
						nextmatch: document.createElement("et2-nextmatch")
					}
				}
			}
		} as any;

		try
		{
			popup._registerContext(document.createElement("div"), () => {}, context);
			clock.tick(1);
			assert.isFalse(buildMenu.called, "Et2Nextmatch should not trigger legacy async prebuild");
			assert.isUndefined(context.parent.manager.data.menu, "no prebuilt menu placeholder should be created");
		}
		finally
		{
			buildMenu.restore();
			clock.restore();
		}
	});

	/**
	 * Contract under test:
	 * - Placeholder popup uses full action-link map and context visibility flags.
	 *
	 * Setup strategy:
	 * - Stub controller action manager with two actions (`open`, `add`).
	 * - Force placeholder resolver to allow only `add`.
	 * - Capture links passed to placeholder object `updateActionLinks()`.
	 *
	 * Pass criteria:
	 * - Full action list is passed.
	 * - Non-placeholder actions are marked `visible=false` / `enabled=false`.
	 * - Allowed placeholder actions are marked `visible=true` / `enabled=true`.
	 */
	it("uses full link map with visibility flags for placeholder popup context", async() =>
	{
		const el = new Et2Nextmatch();
		el.id = "nm_placeholder_links";
		document.body.append(el);
		await el.updateComplete;
		const controller : any = (el as any)._actionController;
		const updates : any[] = [];
		const placeholderObject = {
			updateActionLinks: (links) => updates.push(links),
			forceSelection: () => {},
			executeActionImplementation: () => true
		};
		controller.actionManager = {
			children: [{id: "open"}, {id: "add"}]
		};
		controller.objectManager = makeFakeObjectManager();
		const resolvePlaceholderActionLinks = sinon.stub(controller, "_resolvePlaceholderActionLinks").returns(["add"]);
		const ensurePlaceholderActionObject = sinon.stub(controller, "ensurePlaceholderActionObject").returns(placeholderObject);

		const state = document.createElement("div");
		state.className = "dg-state";
		document.body.append(state);
		const event = new MouseEvent("contextmenu", {bubbles: true, cancelable: true, composed: true, clientX: 10, clientY: 10});
		controller.triggerPlaceholderPopup(event, ["add"], state);

		assert.deepEqual(updates[0], [
			{actionId: "open", enabled: false, visible: false},
			{actionId: "add", enabled: true, visible: true}
		], "placeholder popup should keep full action map and only enable/show allowed entries");

		resolvePlaceholderActionLinks.restore();
		ensurePlaceholderActionObject.restore();
		state.remove();
		el.remove();
	});

	/**
	 * Contract under test:
	 * - Placeholder actions can target child menu entries such as InfoLog's
	 *   top-level `add` action containing a `new` child.
	 *
	 * Setup strategy:
	 * - Configure a minimal action tree with `add -> new` and unrelated `open`.
	 * - Resolve placeholder links for `new`, then build the placeholder context
	 *   link map.
	 *
	 * Pass criteria:
	 * - `new` resolves as an available placeholder action.
	 * - The top-level `add` branch is visible/enabled so the context menu can
	 *   reach `new`.
	 * - Unrelated actions stay hidden/disabled.
	 */
	it("allows placeholder actions configured as child menu ids", () =>
	{
		const controller : any = new Et2NextmatchActionController({
			id: "nm_placeholder_child_action",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "infolog"})
		} as any);
		const add : any = {id: "add", type: "popup", children: []};
		const newAction : any = {id: "new", type: "popup", parent: add, children: []};
		add.children = [newAction];
		const open : any = {id: "open", type: "popup", children: []};
		const actions = {add, new: newAction, open};
		controller.getActionLinks = () => ["open", "add"];
		controller.actionManager = {
			children: [open, add],
			getActionById: (id : string) => actions[id]
		};
		controller.setPlaceholderActions(["new"]);

		const resolved = controller._resolvePlaceholderActionLinks(["new"]);
		const contextLinks = controller._getPlaceholderContextLinks(resolved);

		assert.deepEqual(resolved, ["new"], "child placeholder action id should resolve from the action tree");
		assert.isTrue(controller.hasPlaceholderActions(), "child placeholder action should count as an available placeholder action");
		assert.deepEqual(contextLinks, [
			{actionId: "open", enabled: false, visible: false},
			{actionId: "add", enabled: true, visible: true}
		], "placeholder context should expose the parent branch for the allowed child action only");
	});

	/**
	 * Contract under test:
	 * - Placeholder actions are not rendered as inline no-results buttons.
	 *
	 * Setup strategy:
	 * - Configure placeholder actions.
	 * - Stub inline action resolution so the test fails if render tries to use
	 *   the old inline-button path.
	 *
	 * Pass criteria:
	 * - Nextmatch does not ask for inline placeholder actions during render.
	 * - No default content is slotted into datagrid's `noResults` slot.
	 */
	it("does not render placeholder actions as inline no-results buttons", async() =>
	{
		const el = new Et2Nextmatch();
		el.id = "nm_no_inline_placeholder_actions";
		el.placeholderActions = ["add", "import_csv"];
		document.body.append(el);
		await el.updateComplete;
		const controller : any = (el as any)._actionController;
		const getInlinePlaceholderActions = sinon.stub(controller, "getInlinePlaceholderActions").throws(new Error("inline placeholder actions should not be resolved"));

		el.requestUpdate();
		await el.updateComplete;

		const datagrid = el.shadowRoot!.querySelector("et2-datagrid") as HTMLElement | null;
		assert.isFalse(getInlinePlaceholderActions.called, "render should not resolve placeholder actions for inline buttons");
		assertNoElement(datagrid?.querySelector("[slot='noResults']"), "Nextmatch should leave default no-results rendering to Datagrid");

		getInlinePlaceholderActions.restore();
		el.remove();
	});

	it("binds delegated drag target resolution on the datagrid rows container", () =>
	{
		const host = document.createElement("div");
		const hostShadow = host.attachShadow({mode: "open"});
		const datagrid = document.createElement("et2-datagrid");
		const datagridShadow = datagrid.attachShadow({mode: "open"});
		const rows = document.createElement("tbody");
		rows.id = "rows";
		const row = document.createElement("tr");
		row.setAttribute("data-row-id", "row::drag");
		rows.append(row);
		datagridShadow.append(rows);
		hostShadow.append(datagrid);

		const controller : any = new Et2NextmatchActionController({
			id: "nm_drag_rows",
			shadowRoot: hostShadow,
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = {
			children: [{id: "egw_link_drag", type: "drag"}]
		};
		controller.objectManager = {
			flags: 0,
			setAOI: sinon.spy(),
			updateActionLinks: sinon.spy()
		};

		controller.syncDragDropRegistration();

		assert.isFunction((rows as any).findActionTarget, "rows container should expose findActionTarget for drag/drop");
	});

	/**
	 * Contract under test:
	 * - Dragging a selected row still has that selection to drag after the datagrid
	 *   re-stamped its rows.
	 *
	 * Why it matters: egwDragActionImplementation's dragstart resolves the dragged row
	 * through findActionTarget() - which rebuilds from the live element and was never the
	 * problem - but then collects what to drag from the object manager's selected
	 * children.  When a re-render pruned those, the drag started with nothing selected and
	 * silently did nothing; in Filemanager it aborted outright for lack of transfer data.
	 * The other drag tests here all run against a DOM that never churns, so none of them
	 * saw it.
	 *
	 * Setup strategy:
	 * - Select a rendered row, then replace its element with a fresh one carrying the same
	 *   row id, the way a re-render does, and resolve the drag target from the new element.
	 *
	 * Pass criteria:
	 * - The drag target resolves to an action object bound to the row now in the document,
	 *   and that object still reports the selection.
	 */
	it("keeps a selected row draggable after its row element is re-stamped", () =>
	{
		const controller : any = new Et2NextmatchActionController({
			id: "nm_drag_restamp",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = {children: [{id: "egw_link_drag", type: "drag"}]};
		// What the drag implementation reaches for once dragstart has resolved its row.
		// ensureRowActionObject() installs its own setSelected/getSelected on each object,
		// so read selection back through those rather than recording it in the factory.
		const selectedObjects = () => Array.from(controller.rowActionObjects.values()).filter((o : any) => o.getSelected?.());
		controller.objectManager = makeFakeObjectManager((rowId : string) => makeFakeRowObject({
			id: rowId,
			getContainerRoot: () => ({getSelectedObjects: selectedObjects, setAllSelected: () => {}})
		}));

		const rowsBody = document.createElement("div");
		document.body.append(rowsBody);
		controller.getRowsBodies = () => [rowsBody];
		controller.getRowsBody = () => rowsBody;

		const row = document.createElement("tr");
		row.setAttribute("data-row-id", "addressbook::7");
		rowsBody.append(row);
		controller.handleSelectionChanged({selectedRowIds: ["addressbook::7"], activeRowId: "addressbook::7"});
		assert.lengthOf(selectedObjects(), 1, "the selected row should be draggable to begin with");

		row.remove();
		const restampedRow = document.createElement("tr");
		restampedRow.setAttribute("data-row-id", "addressbook::7");
		rowsBody.append(restampedRow);
		// Prune through a caller that does not reconcile the selection afterwards - the
		// shape of the original bug, where pruning ran on its own during rendering.
		controller.syncDragDropRegistration();

		try
		{
			const target = controller.findActionTarget({composedPath: () => [restampedRow]} as any);
			assert.strictEqual(target.target, restampedRow, "the drag should resolve the row now in the document");
			assert.strictEqual(target.action?.iface?.getDOMNode?.(), restampedRow,
				"its action object should be bound to that element, not the replaced one");
			assert.lengthOf(target.action.getContainerRoot().getSelectedObjects(), 1,
				"dragstart must still find the selection to drag");
		}
		finally
		{
			rowsBody.remove();
		}
	});

	/**
	 * Contract under test:
	 * - A selected row that virtualization has scrolled out of the DOM is still part of
	 *   what an action or a drag carries.
	 *
	 * Why it matters: selecting rows, scrolling on, and then dragging or acting on the
	 * selection is ordinary use, and the row that is no longer rendered has no element to
	 * rebuild its action object from. materializeVisibleSelectedRows() covers this with a
	 * detached proxy row, but pruning runs from the render path too, where nothing
	 * re-creates one - so the off-screen rows could silently drop out of the selection the
	 * action framework sees while the grid still counted them.
	 *
	 * Setup strategy:
	 * - Select two rendered rows, remove one from the DOM the way the virtualizer does,
	 *   then prune through a caller that does not reconcile the selection afterwards.
	 *
	 * Pass criteria:
	 * - Both rows are still in the selection the drag would carry.
	 */
	it("keeps a selected row that scrolled out of the DOM in the action selection", () =>
	{
		const controller : any = new Et2NextmatchActionController({
			id: "nm_offscreen_selection",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = {children: [{id: "egw_link_drag", type: "drag"}]};
		const selectedObjects = () => Array.from(controller.rowActionObjects.values()).filter((o : any) => o.getSelected?.());
		controller.objectManager = makeFakeObjectManager((rowId : string) => makeFakeRowObject({
			id: rowId,
			getContainerRoot: () => ({getSelectedObjects: selectedObjects, setAllSelected: () => {}})
		}));

		const rowsBody = document.createElement("div");
		document.body.append(rowsBody);
		controller.getRowsBodies = () => [rowsBody];
		controller.getRowsBody = () => rowsBody;

		const onScreen = document.createElement("tr");
		onScreen.setAttribute("data-row-id", "addressbook::1");
		const offScreen = document.createElement("tr");
		offScreen.setAttribute("data-row-id", "addressbook::2");
		rowsBody.append(onScreen, offScreen);
		controller.handleSelectionChanged({
			selectedRowIds: ["addressbook::1", "addressbook::2"],
			activeRowId: "addressbook::1"
		});
		assert.lengthOf(selectedObjects(), 2, "both selected rows should start out in the action selection");

		// The virtualizer recycles the second row out of the DOM as it scrolls away.
		offScreen.remove();
		controller.syncDragDropRegistration();

		try
		{
			const target = controller.findActionTarget({composedPath: () => [onScreen]} as any);
			assert.lengthOf(target.action.getContainerRoot().getSelectedObjects(), 2,
				"the row scrolled off screen must still be part of what the action carries");
		}
		finally
		{
			rowsBody.remove();
		}
	});

	it("normalizes bare row ids through the data provider for drag/drop target resolution", () =>
	{
		const row = document.createElement("tr");
		row.setAttribute("data-row-id", "7");
		let addedRowId = "";
		let fakeRowObject : any = null;
		const controller : any = new Et2NextmatchActionController({
			id: "nm_drag_target",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"}),
			_dataProvider: {
				normalizeRowId: (rowId : string, ensurePrefix : boolean) => ensurePrefix ? `addressbook::${rowId}` : rowId
			}
		} as any);
		controller.actionManager = {children: []};
		controller.objectManager = makeFakeObjectManager((rowId : string) =>
		{
			addedRowId = rowId;
			fakeRowObject = makeFakeRowObject({id: rowId, updateActionLinks: () => {}});
			return fakeRowObject;
		});

		const target = controller.findActionTarget({
			composedPath: () => [row]
		} as any);

		assert.equal(addedRowId, "addressbook::7", "row action objects should use normalized provider ids");
		assert.strictEqual(target.target, row, "resolved drag/drop target should be the matching rendered row");
		assert.strictEqual(target.action, fakeRowObject, "resolved drag/drop action should be the lazily created row action object");
	});

	it("resolves drag/drop rows from the datagrid shadow root when composedPath stops at tbody", () =>
	{
		const host = document.createElement("div");
		const hostShadow = host.attachShadow({mode: "open"});
		const datagrid = document.createElement("et2-datagrid");
		const datagridShadow = datagrid.attachShadow({mode: "open"});
		const rows = document.createElement("tbody");
		rows.id = "rows";
		const row = document.createElement("tr");
		row.setAttribute("data-row-id", "row::shadow");
		rows.append(row);
		datagridShadow.append(rows);
		hostShadow.append(datagrid);

		const controller : any = new Et2NextmatchActionController({
			id: "nm_shadow_drag_target",
			shadowRoot: hostShadow,
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = {children: []};
		controller.objectManager = makeFakeObjectManager(() => makeFakeRowObject({id: "row::shadow", updateActionLinks: () => {}}));
		controller.getDeepElementFromPoint = () => row;

		const target = controller.findActionTarget({
			composedPath: () => [rows],
			clientX: 12,
			clientY: 24
		} as any);

		assert.strictEqual(target.target, row, "shadow-root point lookup should recover the dragged row");
	});

	it("arms a nextmatch row as draggable on plain mouse pointerdown", () =>
	{
		const row = document.createElement("tr");
		row.setAttribute("data-row-id", "addressbook::1");
		const controller : any = new Et2NextmatchActionController({
			id: "nm_prepare_drag",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = {children: [{id: "egw_link_drag", type: "drag"}]};
		controller.findEventRow = () => ({rowId: "addressbook::1", rowElement: row});

		controller.handlePointerDown(new PointerEvent("pointerdown", {
			pointerType: "mouse",
			button: 0,
			bubbles: true
		}));

		assert.isTrue(row.draggable, "plain mouse pointerdown should arm the row as draggable before dragstart");
		controller.clearPreparedDragRow();
		assert.isFalse(row.draggable, "prepared row should be cleared after pointer cleanup");
	});

	/**
	 * A filemanager tile's et2-vfs-mime thumbnail is a native-draggable image.
	 * Simulate pointerdown on that image and resolve its containing tile row.
	 * Pass when the image's browser file drag is disabled while the row is armed
	 * for the normal Nextmatch drag action.
	 */
	it("uses the row drag for an et2-vfs-mime thumbnail", () =>
	{
		const row = document.createElement("div");
		row.setAttribute("data-row-id", "filemanager::/home/test.png");
		const mime = document.createElement("et2-vfs-mime");
		const thumbnail = document.createElement("img");
		mime.append(thumbnail);
		row.append(mime);
		const controller : any = new Et2NextmatchActionController({
			id: "nm_prepare_thumbnail_drag",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "filemanager"})
		} as any);
		controller.actionManager = {children: [{id: "egw_link_drag", type: "drag"}]};
		controller.findEventRow = () => ({rowId: "filemanager::/home/test.png", rowElement: row});

		controller.prepareDragRow({
			button: 0,
			ctrlKey: false,
			metaKey: false,
			shiftKey: false,
			altKey: false,
			target: thumbnail,
			composedPath: () => [thumbnail, mime, row]
		} as PointerEvent);

		assert.isFalse(thumbnail.draggable, "thumbnail should not start a browser-native image/file drag");
		assert.isTrue(row.draggable, "tile row should remain the Nextmatch drag source");
		controller.clearPreparedDragRow();
	});

	/**
	 * Filemanager's desktop drag-out builds its DownloadURL from the selected
	 * action object's row data.  Materialize a virtualized row through the
	 * controller and pass when its file metadata is exposed on that object.
	 */
	it("keeps file metadata on row action objects for desktop drag-out", () =>
	{
		const row = document.createElement("div");
		const fileData = {
			name: "test.png",
			mime: "image/png",
			download_url: "/webdav.php/home/test.png?download"
		};
		const controller : any = new Et2NextmatchActionController({
			id: "nm_drag_out_data",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "filemanager"}),
			_dataProvider: {getRowData: () => fileData}
		} as any);
		controller.actionManager = {children: []};
		controller.objectManager = makeFakeObjectManager();

		const rowObject = controller.ensureRowActionObject("filemanager::/home/test.png", row);

		assert.strictEqual(rowObject.data, fileData, "row action object should expose the data required for DownloadURL");
	});

	it("does not arm a nextmatch row as draggable without a drag action", () =>
	{
		const row = document.createElement("tr");
		row.setAttribute("data-row-id", "addressbook::1");
		const controller : any = new Et2NextmatchActionController({
			id: "nm_prepare_drag_none",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = {children: []};
		controller.findEventRow = () => ({rowId: "addressbook::1", rowElement: row});

		controller.handlePointerDown(new PointerEvent("pointerdown", {
			pointerType: "mouse",
			button: 0,
			bubbles: true
		}));

		assert.isFalse(row.draggable, "row should stay non-draggable when no drag action is linked");
	});

	it("does not auto-register drop support without a drop action", () =>
	{
		const host = document.createElement("div");
		const hostShadow = host.attachShadow({mode: "open"});
		const datagrid = document.createElement("et2-datagrid");
		const datagridShadow = datagrid.attachShadow({mode: "open"});
		const rows = document.createElement("tbody");
		rows.id = "rows";
		const row = document.createElement("tr");
		row.setAttribute("data-row-id", "row::drop");
		rows.append(row);
		datagridShadow.append(rows);
		hostShadow.append(datagrid);

		const addAction = sinon.spy();
		const objectManager = {
			flags: 0,
			setAOI: sinon.spy(),
			updateActionLinks: sinon.spy(),
			unregisterActions: sinon.spy()
		};
		const controller : any = new Et2NextmatchActionController({
			id: "nm_drop_none",
			shadowRoot: hostShadow,
			egw: () => ({
				...egwStub,
				link_get_registry: () => null
			}),
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = {
			children: [],
			getActionById: () => null,
			addAction
		};
		controller.objectManager = objectManager;

		controller.syncDragDropRegistration();

		assert.isTrue(objectManager.updateActionLinks.calledOnce, "rows container should still be synchronized with the action system");
		assert.deepEqual(objectManager.updateActionLinks.firstCall.args[0], [], "no drop links should be registered when no drop action exists");
		assert.isFalse(addAction.called, "controller should not synthesize drop actions when drop support is unavailable");
	});

	it("registers link drop support using app name when data store prefix is unset", () =>
	{
		const actions : Record<string, any> = {};
		const children : any[] = [];
		const actionManager = {
			children,
			getActionById: (id : string) => actions[id] || null,
			addAction: (type : string, id : string, caption : string, icon : string, onExecute : Function, allowOnMultiple : boolean) =>
			{
				const action : any = {
					id,
					type,
					caption,
					icon,
					onExecute,
					allowOnMultiple,
					acceptedTypes: type === "drop" ? ["default"] : undefined,
					set_group(group : string)
					{
						this.group = group;
					},
					set_dragType(dragType : string)
					{
						this.dragType = dragType;
					}
				};
				actions[id] = action;
				children.push(action);
				return action;
			}
		};
		const controller : any = new Et2NextmatchActionController({
			id: "nm_link_drop_app_fallback",
			egw: () => ({
				...egwStub,
				appName: "addressbook",
				link_get_registry: (app : string, type : string) => app === "addressbook" && type === "query" ? {} : null,
				user: (key : string) => key === "apps" ? {addressbook: {}, infolog: {}} : null
			}),
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.actionManager = actionManager;

		controller.initLinkDragDropActions();

		assert.exists(actions.egw_link_drop, "link drop action should be registered when the app supports link queries");
		assert.include(actions.egw_link_drop.acceptedTypes, "link");
		assert.notInclude(actions.egw_link_drop.acceptedTypes, "file", "link drop should not accept filemanager/file drop types");
		assert.strictEqual(actions.egw_link_drag.dragType, "link", "row drag action should advertise link drags");
	});

	it("unregisters drop handlers before rebinding the delegated rows AOI", () =>
	{
		const oldRows = document.createElement("tbody");
		const newRows = document.createElement("tbody");
		const events : Array<{event : string, node : HTMLElement | null}> = [];
		const controller : any = new Et2NextmatchActionController({
			id: "nm_drop_rebind",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.ensureActionManagers = () => {};
		controller.initLinkDragDropActions = () => {};
		controller.getRowsBody = () => newRows;
		controller.getActionLinks = () => [];
		controller.dragDropAOI = {
			node: oldRows,
			bindNode(node : HTMLElement | null)
			{
				events.push({event: "bind", node});
				this.node = node;
			}
		};
		controller.objectManager = {
			unregisterActions: () => events.push({event: "unregister", node: controller.dragDropAOI.node}),
			setAOI: () => {},
			updateActionLinks: () => {}
		};

		controller.syncDragDropRegistration();

		assert.deepEqual(events, [
			{event: "unregister", node: oldRows},
			{event: "bind", node: newRows}
		], "old row listeners must be unregistered before the AOI points at the new rows body");
	});

	it("does not link drag or drop actions to placeholder host context", () =>
	{
		const controller : any = new Et2NextmatchActionController({
			id: "nm_placeholder_context_links",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		const actions = {
			open: {id: "open", type: "popup"},
			egw_link_drop: {id: "egw_link_drop", type: "drop"},
			egw_link_drag: {id: "egw_link_drag", type: "drag"}
		};
		controller.getActionLinks = () => Object.keys(actions);
		controller.actionManager = {
			getActionById: (id : string) => actions[id]
		};

		assert.deepEqual(
			controller._getPlaceholderContextLinks(["open"]).map((link) => link.actionId),
			["open"],
			"placeholder host context should only link popup actions"
		);
	});

	/**
	 * Contract under test:
	 * - The Nextmatch link-drop adapter consumes every selected drag source and
	 *   the distinct target row supplied by the action framework.
	 *
	 * Setup strategy:
	 * - Register the controller's link-drop action with a minimal action manager.
	 * - Invoke its callback with two source rows and one target row.
	 *
	 * Pass criteria:
	 * - The link request targets the dropped-on row and contains both sources.
	 */
	it("passes all drag sources and the target row to the link-drop adapter", () =>
	{
		const sentRequests : any[] = [];
		const sendRequest = sinon.spy();
		const registeredActions = new Map<string, any>();
		const host : any = {
			id: "nm_link_drop",
			egw: () => ({
				...egwStub,
				link_get_registry: (_app : string, capability : string) => capability === "query",
				json: (...args : any[]) =>
				{
					sentRequests.push(args);
					return {sendRequest};
				}
			}),
			_dataProvider: {getDataStorePrefix: () => "addressbook"},
			refresh: () => {},
			// ajax_link() is passed the exec_id so the server can check the request against
			// the currently edited entry, see 27d552b103
			getInstanceManager: () => ({etemplate_exec_id: "test-exec-id"})
		};
		const controller : any = new Et2NextmatchActionController(host);
		controller.actionManager = {
			getActionById: (id : string) => registeredActions.get(id),
			addAction: (type : string, id : string, _caption : string, _icon : string, onExecute : Function) =>
			{
				const action = {type, id, onExecute, acceptedTypes: []};
				registeredActions.set(id, action);
				return action;
			}
		};

		controller.initLinkDragDropActions();
		registeredActions.get("egw_link_drop").onExecute(
			{},
			[{id: "addressbook::source-1"}, {id: "calendar::source-2"}],
			{id: "addressbook::target"}
		);

		assert.isTrue(sendRequest.calledOnce, "drop adapter should send one link request");
		assert.deepEqual(
			sentRequests[0][1],
			["addressbook", "target", [
				{app: "addressbook", id: "source-1"},
				{app: "calendar", id: "source-2"}
			], "test-exec-id"],
			"drop adapter should preserve both selected sources and the target row"
		);
	});

	it("materializes visible selected rows into action objects for multi-row drag helpers", () =>
	{
		const rows = document.createElement("tbody");
		const rowOne = document.createElement("tr");
		rowOne.setAttribute("data-row-id", "addressbook::1");
		const rowTwo = document.createElement("tr");
		rowTwo.setAttribute("data-row-id", "addressbook::2");
		rows.append(rowOne, rowTwo);

		const controller : any = new Et2NextmatchActionController({
			id: "nm_selection_materialize",
			egw: () => egwStub,
			getInstanceManager: () => ({app: "addressbook"})
		} as any);
		controller.getRowsBody = () => rows;
		const ensureRowActionObject = sinon.stub();
		controller.ensureRowActionObject = ensureRowActionObject.callsFake((rowId : string) => ({
			id: rowId,
			setSelected: sinon.spy(),
			setFocused: sinon.spy()
		}));

		controller.handleSelectionChanged({
			selectedRowIds: ["addressbook::1", "addressbook::2"],
			activeRowId: "addressbook::2",
			allSelected: false
		});

		assert.sameMembers(
			ensureRowActionObject.getCalls().map((call) => call.args[0]),
			["addressbook::1", "addressbook::2"],
			"visible selected rows should get action objects during selection sync"
		);
	});
});
