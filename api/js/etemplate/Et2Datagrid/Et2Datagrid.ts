import {html, LitElement, nothing, PropertyValues, TemplateResult} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {state} from "lit/decorators/state.js";
import {unsafeHTML} from "lit/directives/unsafe-html.js";
import shoelace from "../Styles/shoelace";
import {et2_warnLegacyEventHandler, Et2Widget} from "../Et2Widget/Et2Widget";
import {Et2Template} from "../Et2Template/Et2Template";
import {Et2Dialog} from "../Et2Dialog/Et2Dialog";
import styles from "./Et2Datagrid.styles";
import {virtualize, virtualizerRef} from "@lit-labs/virtualizer/virtualize.js";
import {FlowLayout} from "@lit-labs/virtualizer/layouts/flow.js";
import {grid} from "@lit-labs/virtualizer/layouts/grid.js";
import {
	Et2DatagridColumn,
	type Et2DatagridColumnResetDetail,
	Et2DatagridDataProvider,
	Et2DatagridExpansionConfig,
	Et2DatagridPageResult,
	Et2DatagridRefreshResult,
	Et2DatagridRow,
	Et2DatagridRowCustomizer,
	Et2DatagridSelectionMode,
	Et2DatagridTemplateData,
	Et2DatagridUpdateType,
	Et2DatagridUpdateTypes,
	Et2DatagridView
} from "./Et2Datagrid.types";
import {Et2DatagridColumnManager} from "./Et2DatagridColumnManager";
import type {Et2DatagridColumnSelectionItem} from "./Et2DatagridColumnState";
import {Et2DatagridColumnState} from "./Et2DatagridColumnState";
import {Et2DatagridColumnResizeController} from "./Et2DatagridColumnResizeController";
import {Et2DatagridPrintController} from "./Et2DatagridPrintController";
import {Et2DatagridRequestQueue} from "./Et2DatagridRequestQueue";
import {Et2DatagridSelectionController} from "./Et2DatagridSelectionController";
import {Et2DatagridSwipeController} from "./Et2DatagridSwipeController";
import {Et2DatagridRowRenderer} from "./Et2DatagridRowRenderer";
import {styleMap} from "lit/directives/style-map.js";
import {et2_compileLegacyJS} from "../et2_core_legacyJSFunctions";
import {et2_form_name} from "../et2_core_common";

export interface Et2DatagridCustomfieldColumnState
{
	customfields : Record<string, any>;
	visibility : Record<string, boolean> | null;
	visibleFieldNames : string[];
}

type Et2DatagridRenderItem =
	| { type : "row"; rowIndex : number }
	| { type : "expanded"; rowIndex : number; parentRowId : string };

export type Et2DatagridRowsSnapshot = {
	rowsByIndex : Array<Et2DatagridRow | null>;
	total : number | null;
	displayedRowIds : string[];
	hasFetchedOnce : boolean;
};

const DEFAULT_TILE_LAYOUT = {
	// @lit-labs/virtualizer parses grid itemSize, gap and padding as pixel numbers internally.
	// Keep these defaults in px so spacing does not collapse when passed through the grid layout.
	width: "150px",
	height: "120px",
	gap: "4px",
	padding: "4px"
} as const;
type Et2DatagridVirtualItem = number | Et2DatagridRenderItem;
type Et2DatagridRowHeightSource = "default" | "template" | "css" | "parent" | "measured" | "api";

/** Items handed to the virtualizer while print rows are shown, so it renders nothing and fetches nothing */
const NO_VIRTUAL_ITEMS : Et2DatagridVirtualItem[] = [];

/**
 * Fixed-pitch flow layout with sparse overrides for expanded branches.
 *
 * All ordinary rows use `_itemSize.height`; only expanded virtual items are
 * recorded. This keeps an offscreen branch from changing FlowLayout's average
 * item size and therefore the parent scrollbar extent.
 */
class Et2DatagridSparseFlowLayout extends FlowLayout
{
	expandedItemHeights : Map<number, number> = new Map();

	private _heights() : Map<number, number>
	{
		return this.expandedItemHeights instanceof Map ? this.expandedItemHeights : new Map();
	}

	private _rowHeight() : number
	{
		return Math.max(1, this._itemSize?.height || 1);
	}

	_getSize(index : number) : number
	{
		return this._heights().get(index) ?? this._rowHeight();
	}

	_getAverageSize() : number
	{
		return this._rowHeight();
	}

	_getPosition(index : number) : number
	{
		const rowHeight = this._rowHeight();
		let position = index * rowHeight;
		for(const [expandedIndex, expandedHeight] of this._heights())
		{
			if(expandedIndex >= index)
			{
				continue;
			}
			position += expandedHeight - rowHeight;
		}
		return position;
	}

	_calculateAnchor(lower : number, upper : number) : number
	{
		if(!this.items.length)
		{
			return 0;
		}
		const target = Math.max(0, (lower + upper) / 2);
		let low = 0;
		let high = this.items.length - 1;
		while(low < high)
		{
			const middle = Math.floor((low + high + 1) / 2);
			if(this._getPosition(middle) <= target)
			{
				low = middle;
			}
			else
			{
				high = middle - 1;
			}
		}
		return low;
	}

	/**
	 * FlowLayout's default error correction compares positions to `index ×
	 * averageSize`. Sparse branch positions are already exact, so that comparison
	 * would incorrectly shift the physical range by every expanded-height delta.
	 */
	_calculateError() : number
	{
		return 0;
	}

	/**
	 * A virtualizer host with no children can report a zero-height clipping
	 * rectangle. FlowLayout normally clears its range in that case, which leaves
	 * this tbody empty forever. Render one initial overhang instead so Lit can
	 * apply the known scroll extent and ResizeObserver can establish the real
	 * viewport on the next pass.
	 */
	_getActiveItems()
	{
		if(this.items.length && this._viewDim1 === 0)
		{
			// FlowLayout keeps the raw viewport dimensions private. This temporary
			// bootstrap override is required only until its first ResizeObserver pass.
			const internalLayout = this as any;
			const viewportSize = internalLayout._viewportSize[this._sizeDim];
			internalLayout._viewportSize[this._sizeDim] = Math.min(this._scrollSize, this._overhang);
			super._getActiveItems();
			internalLayout._viewportSize[this._sizeDim] = viewportSize;
			return;
		}
		super._getActiveItems();
	}

	_updateScrollSize()
	{
		const rowHeight = this._rowHeight();
		let height = this.items.length * rowHeight;
		for(const [expandedIndex, expandedHeight] of this._heights())
		{
			if(expandedIndex < this.items.length)
			{
				height += expandedHeight - rowHeight;
			}
		}
		(this as any)._scrollSize = Math.max(1, height);
	}

	notifyExpandedItemHeightChanged()
	{
		this._scheduleReflow();
	}
}

/**
 * @summary Virtualized data grid for infinite rows with column sizing, selection, and lazy paging.
 *
 * @event et2-loading-start - Fired when one or more row fetch requests are dispatched.
 * @event et2-loading-done - Fired when row data is ready: after all in-flight fetches complete, or after setInitialRows() seeds preloaded rows.
 * @event et2-loading-error - Fired when a row fetch request fails.
 * @event et2-selection-changed - Fired when row selection changes.
 * @event et2-active-row-changed - Fired when keyboard or pointer navigation changes the active row.
 * @event et2-columns-changed - Fired when column order, width, or visibility changes.
 * @event et2-datagrid-filters - Fired when "Filters" is chosen from the header's column action (see `filterAction`).
 *
 * @slot header - Header content used when no column definitions are available.
 * @slot noResults - Optional empty-state content shown when there are no rows.
 * @slot expand-icon - Optional icon shown for collapsed expandable rows.
 * @slot collapse-icon - Optional icon shown for expanded rows.
 *
 * @csspart base - Root wrapper around the grid header and body.
 * @csspart header - Visible column header row container.
 * @csspart body - Scrollable container for state content and table.
 * @csspart state - State message container (loading, empty, template missing, or fetch error).
 * @csspart state-action-menu - Empty-state action menu button.
 * @csspart resize-helper - Helper bar shown while resizing a column.
 * @csspart table - Internal table element with ARIA grid semantics.
 * @csspart rows - Table body that hosts virtualized row content.
 * @csspart meta-column - Leading header column used for row metadata indicators.
 * @csspart row-meta - Leading per-row metadata cell (column 0), customizable by consumers.
 * @csspart row-expander - Expand/collapse button rendered in the row metadata cell.
 * @csspart row-expander-icon - Icon wrapper inside the row expander button.
 * @csspart expanded-row - Cell containing consumer-provided expanded row content.
 * @csspart column - A visible header column wrapper.
 * @csspart column-selection - Column selection action container in the header.
 * @csspart column-selection-indicator - Dot on the column selection action while `filterActive` is set.
 *
 * @cssproperty [--row-height=44px] - Estimated row height used for spacer rendering.
 * @cssproperty [--row-cell-max-height=20lh] - Maximum height for individual row cells; taller content is clipped. Set to `none` for unlimited. Warning: large values, or `none`, let one row be many screens tall, which makes the list slow and can make it request far more pages than it shows.
 * @cssproperty [--meta-column-width=0px] - Width of leading metadata column; expandable grids calculate a width large enough for the expander when it is not supplied.
 * @cssproperty [--row-expander-size=var(--sl-spacing-large)] - Width and height of the row expand/collapse button.
 * @cssproperty [--row-expander-icon-size=0.5em] - Size of the default CSS triangle expander icon.
 * @cssproperty [--column-sizes] - Internal: automatically calculated grid-template column tracks for header and body rows.
 * @cssproperty [--column-count=1] - Internal: automatically calculated visible column count; `1` is only the CSS fallback.
 * @cssproperty [--scrollbar-space=0px] - Internal: automatically calculated header space reserved for body scrollbar alignment.
 * @cssproperty [--column-selection-width=16px] - Internal: automatically calculated width of the header column-selection action.
 * @cssproperty [--embedded-virtualized-height=auto] - Internal: automatically synchronized reserved height for an embedded virtualized grid with no own scrollbar.
 */
@customElement("et2-datagrid")
export class Et2Datagrid extends Et2Widget(LitElement)
{

	/**
	 * Compose datagrid styles from shared shoelace/widget styles and local datagrid CSS.
	 */
	static get styles()
	{
		return [
			shoelace,
			super.styles,
			styles
		];
	}

	/**
	 * True while a fetch cycle is active, including initial and incremental page loads.
	 */
	@state()
	loading : boolean = false;

	/**
	 * Guard flag used to prevent overlapping `fetchPage()` calls.
	 */
	@state()
	fetching : boolean = false;

	/**
	 * Total row count reported by provider, or `null` when unknown.
	 */
	@state()
	total : number | null = null;

	/**
	 * Rows currently materialized in the DOM/in-memory list.
	 */
	@state()
	rows : Et2DatagridRow[] = [];

	@state()
	_rowsByIndex : Array<Et2DatagridRow | null> = [];

	private _rowRenderVersionById : Map<string, number> = new Map();
	private static _browserScrollbarSpacePx : number | null = null;
	/**
	 * Quiet period before treating shared-scroll layout as settled. 200ms is an
	 * empirically chosen debounce that has worked well for wheel and drag
	 * scrolling: short enough to repair a dropped child range promptly, while
	 * avoiding a corrective layout during the same scroll gesture.
	 */
	private static readonly _embeddedScrollSettleDelayMs : number = 200;
	/**
	 * button_id of the column dialog's "Reset to default" button, see resetColumnPreferences()
	 */
	static readonly RESET_COLUMNS_BUTTON : number = 20;
	private _virtualIndexes : number[] = [];
	private _virtualIndexesCount : number = -1;
	private _virtualItems : Et2DatagridVirtualItem[] = [];
	private _virtualItemsSignature : string = "";
	private _expandedVirtualItemHeights : Map<number, number> = new Map();
	private _expandedRowHeightByParentRowId : Map<string, number> = new Map();
	_rowHeightPx : number = 44;
	_rowHeightLocked : boolean = false;
	private _rowHeightSource : Et2DatagridRowHeightSource = "default";
	// Grids with expansion/subgrids need a deterministic row pitch. Once their
	// first upgraded row batch establishes a height, keep it stable until
	// rows/template reset so later pages and expansions do not move the scrollbar.
	private _rowHeightSettled : boolean = false;
	private _embeddedRowHeightSettled : boolean = false;
	// Whether _updateMeasuredAverageRowHeight() has measured any real rendered row
	// for the current query yet - see _requestChunkForRowIndex()'s use of this to
	// defer requesting rows beyond the first page until the pre-measurement height
	// guess (_rowHeightPx's "default" 44px) has had a chance to be corrected.
	private _hasMeasuredRowHeightSinceReload : boolean = false;
	/**
	 * Watches the currently-measured rows for a real, browser-detected size
	 * change after the settle loop has already committed a height - see
	 * _observeRowHeightStability().
	 */
	private _rowHeightResizeObserver : ResizeObserver | null = null;
	/** Notices the grid scrolling into view so a stale zero-height virtualizer viewport can re-measure */
	private _viewportEntryObserver : IntersectionObserver | null = null;
	/**
	 * True only after a real quiet period (no ResizeObserver-detected resize
	 * for ROW_HEIGHT_STABLE_DEBOUNCE_MS) since the last one - a stricter,
	 * debounced companion to _hasMeasuredRowHeightSinceReload's one-shot
	 * "measured at least once" signal. See _markRowHeightUnstable().
	 */
	private _rowHeightStableSinceReload : boolean = false;
	private _rowHeightStableTimer : number | null = null;
	/**
	 * True while _requestChunkForRowIndex() has actually turned a request away over
	 * _rowHeightStableSinceReload. Only then does the debounce below owe anyone a re-render -
	 * see _markRowHeightUnstable().
	 */
	private _chunkDeferredForRowHeight : boolean = false;
	/** Debounce window for _rowHeightStableSinceReload - see _markRowHeightUnstable(). */
	private static readonly ROW_HEIGHT_STABLE_DEBOUNCE_MS = 150;
	/**
	 * Last-resort bound on _rowHeightStableSinceReload, for the genuine
	 * "this grid will never drive a real measurement" case (hidden grid,
	 * zero matching rows, ...) - see _clearRows()'s fallback timer. A real
	 * settle+debounce cycle normally resolves in well under a second (a few
	 * settle passes at most, each ~2 rAFs, plus one debounce window), so
	 * this is generous on purpose: it must not be anywhere near fast enough
	 * to race the real confirmation, only to backstop cases that never
	 * produce one at all.
	 */
	private static readonly ROW_HEIGHT_STABLE_FALLBACK_MS = 2000;
	/**
	 * Marks a virtualizer instance whose layout pass we already wrapped, so repeated
	 * renders don't stack wrappers on top of each other - see
	 * _guardVirtualizerLayoutWhileHidden(). A symbol rather than a property name: it
	 * lives on somebody else's object, where a plain name could collide with theirs.
	 */
	private static readonly HIDDEN_LAYOUT_GUARD = Symbol("et2-hidden-layout-guard");
	/**
	 * Marks a rows element, and each virtualizer instance on it, that
	 * _guardSupersededVirtualizerNotifications() has already wrapped. A symbol for the
	 * same reason as HIDDEN_LAYOUT_GUARD.
	 */
	private static readonly SUPERSEDED_NOTIFY_GUARD = Symbol("et2-superseded-notify-guard");
	/**
	 * Holds, on a virtualizer's row ResizeObserver, the set of rows it watches - see
	 * _unobserveRemovedVirtualizerRows(). A symbol for the same reason as HIDDEN_LAYOUT_GUARD.
	 */
	private static readonly VIRTUALIZER_CHILD_OBSERVATIONS = Symbol("et2-virtualizer-child-observations");
	/** Incremented on every _clearRows() - guards that flag's bounded fallback timer below. */
	private _rowsClearEpoch : number = 0;
	_sparseVirtualizerLayoutActive : boolean = false;
	private _sparseVirtualizerLayoutFrame : number | null = null;
	private _measuredRowHeightByRowId : Map<string, number> = new Map();
	_embeddedVirtualizedHeightSyncPendingAfterRowUpgrade : boolean = false;
	private _embeddedVirtualizedMeasuredRowHeightPx : number | null = null;
	private _embeddedVirtualizedHostHeight : string | null = null;
	private _embeddedVirtualizedHeightFrame : number | null = null;
	private _embeddedVirtualizedHeightSyncPassesRemaining : number = 0;
	private _embeddedParentScrollOffsetTop : number | null = null;
	private _embeddedChildGridResizeObserver : ResizeObserver | null = null;
	private _embeddedChildGridObserverSyncFrame : number | null = null;
	private _remeasuredEmbeddedChildGridsThisFrame : WeakSet<Et2Datagrid> = new WeakSet();
	private _embeddedChildScrollSyncFrame : number | null = null;
	private _embeddedChildScrollSettleTimer : number | null = null;
	private _embeddedSelfScrollSyncFrame : number | null = null;
	private _rowsMinHeightFrame : number | null = null;
	/**
	 * Scroll extent an expanded branch needs, in px, rendered as a spacer rather than
	 * written onto the virtualizer's own element. See _expandedBranchSpacerTemplate().
	 */
	@state()
	private _expandedBranchReservePx : number = 0;
	private _virtualizerLayoutSyncFrame : number | null = null;
	private _reconnectStuckVirtualizerScheduled : boolean = false;
	private _templateHandlerListeners : Map<string, EventListener> = new Map();
	private _templateHandlerCache : Map<string, Function | false> = new Map();
	_rowTemplateHandlerCache : WeakMap<HTMLElement, Map<string, Function | false>> = new WeakMap();
	private _loggedExpansionRowHeightWarning : boolean = false;

	/**
	 * Live header widget instances built from raw (named-template) XML, keyed by column key.
	 * A template/columns rebuild re-supplies raw XML for the same key, so we update the
	 * existing instance in place instead of creating a new child and orphaning the old one -
	 * otherwise getWidgetById() could keep returning a stale, disconnected header widget.
	 */
	private _headerWidgetsByKey : Map<string, HTMLElement> = new Map();

	/**
	 * rowTemplateId of the templateData that last populated _headerWidgetsByKey - used to tell
	 * "same template, columns rebuilt" (reuse) apart from "different template entirely" (discard).
	 * A template may legitimately have no id, so a separate "seeded" flag (not the id itself)
	 * marks whether there's a previous run to compare against.
	 */
	private _headerWidgetsSeeded : boolean = false;
	private _lastHeaderRowTemplateId : string | undefined = undefined;

	/**
	 * Error state set when the latest fetch failed.
	 */
	@state()
	fetchFailed : boolean = false;

	/**
	 * Optional provider error message shown in error state.
	 */
	@state()
	fetchErrorMessage : string = "";

	/**
	 * Tracks whether at least one fetch finished (success or error) for empty-state messaging.
	 */
	@state()
	private _hasFetchedOnce : boolean = false;

	/**
	 * Visible column configuration, including sizing and optional hide expressions.
	 */
	@property({attribute: false})
	columns : Et2DatagridColumn[] = [];

	/**
	 * Paging adapter used by infinite scroll to fetch additional rows from the server.
	 */
	@property({attribute: false})
	dataProvider : Et2DatagridDataProvider | null = null;

	/**
	 * Optional hook invoked for each realized row to customize row/meta-cell presentation.
	 */
	@property({attribute: false})
	rowCustomizer : Et2DatagridRowCustomizer | null = null;

	/**
	 * Prepared template and metadata used to render each row.
	 */
	@property({attribute: false})
	templateData : Et2DatagridTemplateData | null = null;

	/**
	 * Visual layout mode. Row is the default table layout.
	 */
	@property({type: String, reflect: true})
	view : Et2DatagridView = "row";

	@property({type: Array, attribute: false})
	rowStylesheets : CSSStyleSheet[] = [];

	/**
	 * Maximum number of rows requested per page load.
	 */
	@property({type: Number})
	pageSize : number = 50;

	/**
	 * Row selection behavior: `none`, `single`, or `multiple`.
	 */
	@property({type: String, attribute: "selection-mode"})
	selectionMode : Et2DatagridSelectionMode = "multiple";

	/**
	 * Hide the column chooser action in the header when true.
	 */
	@property({type: Boolean})
	noColumnSelection : boolean = false;

	/**
	 * Turn the header's column action into a ⋮ menu offering "Filters" next to "Select columns".
	 *
	 * For an owner that keeps its filters out of sight and has nowhere else to put a button for
	 * them, eg. Et2Nextmatch in a popup or Et2Historylog (see Et2FilterDrawerController).  Choosing
	 * it fires `et2-datagrid-filters`; the datagrid itself knows nothing about filters.  With
	 * `noColumnSelection` the menu offers only "Filters".
	 */
	@property({type: Boolean})
	filterAction : boolean = false;

	/**
	 * Mark the header's column action while the owner's filters are set, so a filtered list can be
	 * told apart without opening the menu.  Only shown together with `filterAction`.
	 */
	@property({type: Boolean})
	filterActive : boolean = false;

	/**
	 * Disable loading and saving column preferences. Useful for child grids whose
	 * columns are owned by a parent grid.
	 */
	@property({type: Boolean})
	noColumnPersistence : boolean = false;

	/**
	 * Disable interactive column resizing for grids whose column sizing is owned
	 * by another component.
	 */
	@property({type: Boolean})
	noColumnResize : boolean = false;

	/**
	 * Hide only the visible header row. The table `<thead>` remains rendered for
	 * accessibility and sizing semantics.
	 */
	@property({type: Boolean, attribute: "no-visible-header"})
	noVisibleHeader : boolean = false;

	/**
	 * Let `--column-sizes` inherit from the host instead of computing it from
	 * local columns. Used by child grids whose visual tracks are owned by a
	 * parent grid, while local columns still define cell order/visibility.
	 */
	@property({type: Boolean, attribute: "inherit-column-sizes"})
	inheritColumnSizes : boolean = false;

	/**
	 * Let the grid grow to fit its rows instead of creating its own scroll body.
	 * Used for expanded child grids so the parent grid remains the only vertical
	 * scroller.
	 */
	@property({type: Boolean, attribute: "auto-height", reflect: true})
	autoHeight : boolean = false;

	/**
	 * Render as an embedded virtualized grid inside an ancestor scrollport.
	 *
	 * Unlike simple auto-height, this mode keeps lazy paging but does not create
	 * an independent scrollport. It starts with one loading row, then keeps the
	 * host, root CSS variable, and virtualizer body height synchronized to the
	 * larger of the virtualizer estimate and the actual rendered row stack.
	 */
	@property({type: Boolean, attribute: "embedded-virtualized", reflect: true})
	embeddedVirtualized : boolean = false;

	/**
	 * Reflects whether CSS rows need a fixed height: either an explicit row-height
	 * contract or an embedded subgrid's reserved virtualizer pitch. Fixed-height
	 * rows clip cell content to keep visual rows aligned with virtualizer math.
	 */
	@property({type: Boolean, attribute: "fixed-row-height", reflect: true})
	fixedRowHeight : boolean = false;

	/**
	 * Current row-height estimate used by virtualized layout and propagated to
	 * embedded child grids. Fixed template heights remain authoritative.
	 */
	get rowHeightEstimatePx() : number
	{
		return this._effectiveRowHeightPx();
	}

	/**
	 * Apply a parent row-height estimate as a floor for this grid. A locked
	 * embedded child keeps the inherited pitch; fixed-height row templates do
	 * not accept parent estimates.
	 */
	setRowHeightEstimate(rowHeightPx : number, lockToParent : boolean = false)
	{
		if(this._rowHeightSource === "template")
		{
			return;
		}
		const rowHeight = Math.ceil(Number(rowHeightPx) || 0);
		if(rowHeight <= 0)
		{
			return;
		}
		if(lockToParent)
		{
			this._setRowHeight(rowHeight, "parent");
			this._rowHeightLocked = true;
			this._rowHeightSettled = true;
			this._embeddedRowHeightSettled = true;
			this.fixedRowHeight = true;
		}
		else if(rowHeight <= this._rowHeightPx + 1)
		{
			return;
		}
		else
		{
			this._setRowHeight(rowHeight, "api");
		}
		this.requestUpdate();
		if(this.embeddedVirtualized)
		{
			this._scheduleEmbeddedVirtualizedHeightSync();
		}
		this._syncEmbeddedChildGridRowHeightEstimates();
	}

	/** Re-read a consumer-provided `--row-height` after dynamic CSS changes. */
	refreshRowHeightFromCss()
	{
		if(this._rowHeightSource !== "template")
		{
			if(this.style.getPropertyValue("--row-height") === `${this._rowHeightPx}px`)
			{
				this.style.removeProperty("--row-height");
			}
			this._rowHeightSource = "default";
		}
		this._syncTemplateRowHeightHint(true);
		this._syncFixedRowHeightMode();
		this._scheduleSparseVirtualizerLayoutActivation();
		this._scheduleVirtualizerLayoutSync();
		if(this.embeddedVirtualized)
		{
			this._scheduleEmbeddedVirtualizedHeightSync();
		}
		this._syncEmbeddedChildGridRowHeightEstimates();
	}

	/**
	 * Automatically mark the first loaded row active. Subgrids disable this so
	 * simply expanding a row does not create multiple active rows.
	 */
	@property({type: Boolean})
	autoActivateFirstRow : boolean = true;

	/**
	 * Parent row id when this grid is rendered as expanded child content.
	 */
	@property({attribute: false})
	parentRowId : string = "";

	/**
	 * Optional generic expanded-row hooks supplied by consumers such as Et2Nextmatch.
	 */
	@property({attribute: false})
	expansionConfig : Et2DatagridExpansionConfig | null = null;

	/**
	 * External loading flag for configuration/template setup before first data render.
	 */
	@property({type: Boolean, attribute: "configuration-loading"})
	configurationLoading : boolean = false;

	/**
	 * Optional replacement for the default empty-state headline text.
	 * Keeps default empty-state template structure while allowing Nextmatch-level customization.
	 */
	@property({type: String, attribute: "empty-state-text"})
	emptyStateText : string = "";

	/**
	 * Show an empty-state action menu button. The button dispatches a composed
	 * contextmenu event from the empty row so owners can use their normal row
	 * action-menu routing.
	 */
	@property({type: Boolean, attribute: "empty-state-action-menu"})
	emptyStateActionMenu : boolean = false;

	/**
	 * Optional explicit preference key for persisted column state.
	 * When omitted, datagrid derives key from owner component + row template id.
	 */
	@property({type: String, attribute: "column-preference-name"})
	columnPreferenceName : string = "";

	/** Set of row ids already added, used to avoid duplicate render on incremental fetches. */
	private displayedRowIds : Set<string> = new Set();
	/**
	 * Row ids explicitly deleted client-side. An `add`/`update` refresh whose request
	 * started before a delete (eg. a push notification's own row fetch, slow over a
	 * bad connection) can still resolve *after* that delete has already removed the
	 * row - _removeRowsById() clears the id from displayedRowIds, so without this set
	 * the late response looks exactly like a legitimately new row and gets re-inserted
	 * (see _applyRefreshedRows()'s ADD/UPDATE branches). Bounded by
	 * MAX_DELETED_ROW_IDS and cleared entirely on the next full reload (_clearRows()).
	 */
	private _deletedRowIds : Set<string> = new Set();
	private static readonly MAX_DELETED_ROW_IDS = 200;
	/**
	 * Fetching rows after a client-side delete. The caller may remove rows here before
	 * the server has processed the delete (mail does), so for a short time pages can
	 * still be answered from before it. Such an outdated page has its rows at the
	 * indexes they had before the delete: merging it would put rows in the wrong place
	 * and leave the indexes behind the delete empty.
	 *
	 * A page is taken as outdated if it contains a row deleted here, or reports the
	 * total from before the delete (_deleteRefillOutdatedTotals). It is dropped and
	 * asked for again: at once the first time, as the server had the time that answer
	 * took, then after a delay that doubles each time, starting at
	 * _deleteRefillBackoffMs. Each delay starts when the previous answer arrived, so a
	 * slow server gets fewer requests, not more. The same happens for a page that did
	 * not look outdated but left indexes empty.
	 *
	 * All of this ends DELETE_REFILL_WINDOW_MS after the delete, from then on pages
	 * are merged as they come, and with a full reload (_clearRows()).
	 */
	private _deleteRefillDeadline : number = 0;
	private _deleteRefillAttempt : number = 0;
	private _deleteRefillTimer : number | null = null;
	private _deleteRefillOutdatedTotals : Set<number> = new Set();
	private static readonly DELETE_REFILL_WINDOW_MS = 20000;
	/** Delay before the second retry, doubled for each one after it. Internal and adjustable so tests do not have to wait. */
	_deleteRefillBackoffMs : number = 500;
	private _initialExportParts : string[] = [];
	private _scrollListener : (() => void) | null = null;
	private _scrollListenerBody : HTMLElement | null = null;
	private _bodyScrollVersion : number = 0;
	private _lastBodyScrollAt : number = 0;
	/** True while the body is scrolled to its own end - see _keepBottomPinned(). */
	private _bodyPinnedToEnd : boolean = false;
	/**
	 * Result size when the scroll landed at the end, so a list that gains *rows* does not
	 * drag the reader along. Deliberately `total` and not the virtual row count, which
	 * also counts placeholders still being fetched and therefore moves throughout a
	 * normal load - live-observed releasing the pin seconds after it was set.
	 */
	private _bodyPinnedToEndRowCount : number | null = -1;
	/** Scroll range when the scroll landed at the end - see _noteBottomPin(). */
	private _bodyPinnedToEndScrollHeight : number = -1;
	/** Set when a new query starts; consumed once its first rows have rendered - see _resetVirtualizerRowMetrics(). */
	private _rowMetricsResetPending : boolean = false;
	/** Notices the reserved row extent growing under a user parked at the bottom. */
	private _bottomPinResizeObserver : ResizeObserver | null = null;
	private _bottomPinObservedBody : HTMLElement | null = null;
	/**
	 * How close to the end still counts as "at the end". Both scrollTop and the
	 * reserved extent are fractional, and a browser's own clamp lands a hair short of
	 * the arithmetic maximum often enough that an exact comparison never matches.
	 */
	private static readonly BOTTOM_PIN_EPSILON_PX = 2;
	private _deferredEmbeddedRemeasureTimer : number | null = null;
	private _deferredEmbeddedRemeasureChildGrids : Set<Et2Datagrid> = new Set();
	private _completedRequestKeys : Set<string> = new Set();
	_requestDispatchDelayMs : number = 100;
	/** Stable source-order keys from template parsing; used to map row cells after column reordering. */
	private _sourceColumnKeys : string[] = [];
	_restoreFocusAfterRender : boolean = false;
	private _lastPointerToggleSelect : boolean = false;
	/** Row a swipe just toggled - the trailing click for the same gesture must not also replace the selection. */
	private _suppressNextClickRowId : string | null = null;
	_columnManager : Et2DatagridColumnManager = new Et2DatagridColumnManager();
	private _columnState : Et2DatagridColumnState = new Et2DatagridColumnState();
	private _columnResize : Et2DatagridColumnResizeController = new Et2DatagridColumnResizeController(this);
	private readonly _printController : Et2DatagridPrintController = new Et2DatagridPrintController(this);
	private readonly _requestQueue : Et2DatagridRequestQueue = new Et2DatagridRequestQueue(this);
	private readonly _selection : Et2DatagridSelectionController = new Et2DatagridSelectionController(this);
	private readonly _swipe : Et2DatagridSwipeController = new Et2DatagridSwipeController(this);
	private readonly _rowRenderer : Et2DatagridRowRenderer = new Et2DatagridRowRenderer(this);

	/** Live reference to the pending-upgrade queue; see Et2DatagridRowRenderer. */
	private get _rowUpgradeQueue() : HTMLElement[]
	{
		return this._rowRenderer.rowUpgradeQueue;
	}

	private get _rowUpgradeObservedRowsBody() : HTMLElement | null
	{
		return this._rowRenderer.rowUpgradeObservedRowsBody;
	}

	private get _rowUpgradeObserver() : MutationObserver | null
	{
		return this._rowRenderer.rowUpgradeObserver;
	}

	get selectedRowIds() : Set<string>
	{
		return this._selection.selectedRowIds;
	}

	set selectedRowIds(value : Set<string>)
	{
		this._selection.selectedRowIds = value;
	}

	get allSelected() : boolean
	{
		return this._selection.allSelected;
	}

	set allSelected(value : boolean)
	{
		this._selection.allSelected = value;
	}

	private get anchorRowIndex() : number
	{
		return this._selection.anchorRowIndex;
	}

	private set anchorRowIndex(value : number)
	{
		this._selection.anchorRowIndex = value;
	}

	get activeRowIndex() : number
	{
		return this._selection.activeRowIndex;
	}

	set activeRowIndex(value : number)
	{
		this._selection.activeRowIndex = value;
	}

	get activeRowId() : string | null
	{
		return this._selection.activeRowId;
	}

	set activeRowId(value : string | null)
	{
		this._selection.activeRowId = value;
	}
	/** Rows temporarily rendered in full for print output; see Et2DatagridPrintController. */
	get _printRows() : Et2DatagridRow[] | null
	{
		return this._printController.rows;
	}
	private _scrollbarSpacePx : number = 0;
	private _internalExpandedRowIds : Set<string> = new Set();
	private _loadedColumnPreferenceKey : string | null = null;
	private _postRenderStructureSyncNeeded : boolean = false;
	private _loggedMissingTemplateWarning : boolean = false;


	/**
	 * A fake list-looking SVG that looks like the grid is working
	 */
	private _et2LoadingTemplate() : TemplateResult
	{
		// Use a fake list loader
		return  html`
			<svg viewBox="0 0 100 100" width="100%" height="100%" preserveAspectRatio="none"
				 xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
					<style>
						.dg-loader__header {
							fill: var(--sl-color-neutral-100, #e8e8e8);
						}

						.dg-loader__body {
							fill: var(--sl-color-neutral-0, #ffffff);
						}

						.dg-loader__line {
							stroke: var(--sl-color-neutral-200, rgba(0, 0, 0, 0.08));
							stroke-width: 0.15;
							vector-effect: non-scaling-stroke;
						}
					</style>

				<!-- Wipe animation
				<defs>
					<linearGradient id="shimmer" x1="-1" y1="0" x2="0" y2="0">
						<stop offset="0%" stop-color="transparent"></stop>
						<stop offset="35%" stop-color="transparent"></stop>
						<stop offset="50%" stop-color="var(--sl-color-gray-50)"
							  stop-opacity="0.45"></stop>
						<stop offset="65%" stop-color="transparent"></stop>
						<stop offset="100%" stop-color="transparent"></stop>

						<animateTransform attributeName="gradientTransform" type="translate" from="-1 0" to="2 0"
										  dur="2.2s" repeatCount="indefinite"></animateTransform>
					</linearGradient>
				</defs>
				-->

				<!-- background -->
				<rect class="dg-loader__body" width="100%" height="100%"></rect>

				<!-- header -->
				<rect class="dg-loader__header" width="100%" height="6.5%"></rect>

				<!-- 15 row separators -->
				<g class="dg-loader__line">
					<line x1="0%" y1="12.9%" x2="100%" y2="12.9%"></line>
					<line x1="0%" y1="19.3%" x2="100%" y2="19.3%"></line>
					<line x1="0%" y1="25.7%" x2="100%" y2="25.7%"></line>
					<line x1="0%" y1="32.1%" x2="100%" y2="32.1%"></line>
					<line x1="0%" y1="38.5%" x2="100%" y2="38.5%"></line>
					<line x1="0%" y1="44.9%" x2="100%" y2="44.9%"></line>
					<line x1="0%" y1="51.3%" x2="100%" y2="51.3%"></line>
					<line x1="0%" y1="57.7%" x2="100%" y2="57.7%"></line>
					<line x1="0%" y1="64.1%" x2="100%" y2="64.1%"></line>
					<line x1="0%" y1="70.5%" x2="100%" y2="70.5%"></line>
					<line x1="0%" y1="76.9%" x2="100%" y2="76.9%"></line>
					<line x1="0%" y1="83.3%" x2="100%" y2="83.3%"></line>
					<line x1="0%" y1="89.7%" x2="100%" y2="89.7%"></line>
					<line x1="0%" y1="96.1%" x2="100%" y2="96.1%"></line>
				</g>

				<!-- shimmer overlay -->
				<rect x="0" y="6.5%" width="100%" height="93.5%" fill="url(#shimmer)"></rect>
			</svg>
		`;
	}

	/**
	 * Reuse Et2Template error visuals for consistency with the rest of eTemplate.
	 */
	private _et2ErrorTemplate(errorMessage : string) : TemplateResult
	{
		return Et2Template.prototype.errorTemplate.call(this as unknown as Et2Template, errorMessage);
	}


	/**
	 * Convenience accessor for table body element.
	 */
	get _rowsBody() : HTMLElement | null
	{
		return this.shadowRoot?.getElementById("rows") ?? null;
	}

	/**
	 * The container of the print rows, only there while printing.
	 */
	get _printRowsBody() : HTMLElement | null
	{
		return this.shadowRoot?.getElementById("print-rows") ?? null;
	}

	/**
	 * Convenience accessor for scroll container.
	 */
	get _body() : HTMLElement | null
	{
		return this.shadowRoot?.querySelector(".dg-body") as HTMLElement | null;
	}

	/**
	 * Convenience accessor for focus fallback target that keeps keydown events routed to the grid.
	 */
	get _gridTable() : HTMLElement | null
	{
		return this.shadowRoot?.querySelector("[role='grid']") as HTMLElement | null;
	}

	private get _virtualize()
	{
		return this._rowsBody?.[virtualizerRef];
	}

	/**
	 * Bind event handlers once so add/remove listeners and template callbacks keep stable references.
	 */
	constructor()
	{
		super();
		this._scrollbarSpacePx = this._browserScrollbarSpace();
		this._handleTableClick = this._handleTableClick.bind(this);
		this._handleTablePointerDown = this._handleTablePointerDown.bind(this);
		this._handleTablePointerUp = this._handleTablePointerUp.bind(this);
		this._handleTablePointerCancel = this._handleTablePointerCancel.bind(this);
		this._handleTableKeydown = this._handleTableKeydown.bind(this);
		this._scrollListener = () =>
		{
			this._bodyScrollVersion++;
			this._lastBodyScrollAt = performance.now();
			this._noteBottomPin();
			this._maybePrefetchOnScroll();
			this._scheduleEmbeddedChildScrollSync(this._body);
		};
	}

	connectedCallback()
	{
		super.connectedCallback();
		this._observeViewportEntry();
		this._syncTemplateRowHeightHint();
		this._syncTemplateHandlerListeners();
		this.addEventListener("et2-embedded-height", this._handleEmbeddedHeightEvent as EventListener);
		this.shadowRoot?.addEventListener("scroll", this._dropStaleVirtualizerAnchor, {capture: true, passive: true});
		this._reconnectStuckVirtualizer();
	}

	/**
	 * A caller reparenting an ancestor of this element (eg. an anonymous filemanager
	 * share moving its containing form) can leave the virtualizer's AsyncDirective
	 * disconnected without this host ever receiving a matching reconnect - confirmed
	 * live against a real anonymous filemanager share. The virtualizer's own
	 * _connected flag (and the ResizeObserver it tore down in disconnected()) never
	 * come back on their own, so every later data arrival is silently dropped by
	 * _updateLayout()'s `this._layout && this._connected` guard, and #rows stays
	 * empty forever - not fixable by a window resize, since the virtualizer is
	 * asleep rather than mismeasuring. Detect that specific stuck state and wake it
	 * back up directly. Checked from both connectedCallback() (a real host
	 * disconnect/reconnect) and updated() (the confirmed failure path: the stuck
	 * disconnect happens at the directive/part level, without this host ever
	 * reconnecting again, so connectedCallback() alone never gets another chance).
	 *
	 * Deferred to a microtask: calling virtualizer.connected() synchronously from
	 * inside updated() re-enters the virtualizer's own update cascade while Lit is
	 * still mid-commit, which can leave it perpetually scheduling another update
	 * instead of settling. requestAnimationFrame would also defer past that, but a
	 * backgrounded/non-rendering tab can leave it unfired indefinitely (confirmed
	 * live); a microtask always runs promptly regardless of tab visibility.
	 */
	private _reconnectStuckVirtualizer() : void
	{
		if(this._reconnectStuckVirtualizerScheduled)
		{
			return;
		}
		this._reconnectStuckVirtualizerScheduled = true;
		// A microtask, not requestAnimationFrame: this only needs to happen after the
		// current synchronous update finishes (to avoid re-entering the virtualizer's
		// own update cascade while Lit is still mid-commit - see class doc above). A
		// rAF callback can go unfired indefinitely in a backgrounded/non-rendering tab
		// (confirmed live: zero rAF callbacks fired for several seconds on a real
		// anonymous-share tab), which a microtask is never subject to.
		void Promise.resolve().then(() =>
		{
			this._reconnectStuckVirtualizerScheduled = false;
			const virtualizer = this._virtualize as any;
			if(this.isConnected && virtualizer?._connected === false && typeof virtualizer.connected === "function")
			{
				virtualizer.connected();
			}
		});
	}

	/**
	 * Forget the row the virtualizer's layout is still arranging around when the body is scrolled.
	 *
	 * A flow layout keeps its anchor row from one layout pass to the next for as long as the
	 * rendered range keeps changing, so the rows stay put while their sizes settle. A scroll
	 * that arrives meanwhile makes that anchor wrong: the layout still arranges the rows around
	 * it, finds them outside the new viewport, moves its own scroll position back towards the
	 * anchor and asks the virtualizer to scroll there. That request never reaches the body: the
	 * virtualizer is connected while the rendered template is still a detached fragment, takes
	 * the <table> for its scroller, and the table does not scroll. The layout is then left with
	 * another scroll position than the body has. After a jump to the end of a long list that
	 * means the last rows are neither rendered nor requested, the bottom of the list stays
	 * empty, and nothing triggers another pass because the body is already at its end.
	 *
	 * Without an anchor the next pass picks one inside the range that is now visible, so there
	 * is nothing to correct. A pinned row sets its anchor again in every pass, and is not
	 * affected.
	 *
	 * Listens in the capture phase on the shadow root: the virtualizer handles the body's scroll
	 * event itself and lays out in that handler, so the anchor has to be gone before any
	 * listener on the body runs. A scroll the virtualizer made itself to correct the position
	 * is left alone, it belongs to the pass that owns the anchor; that only counts when the
	 * body is the element the virtualizer scrolls.
	 */
	private _dropStaleVirtualizerAnchor = (event : Event) : void =>
	{
		if(event.target !== this._body)
		{
			return;
		}
		const virtualizer = this._virtualize as any;
		const layout = virtualizer?._layout;
		if(!layout || !("_anchorIdx" in layout))
		{
			return;
		}
		const scroller = virtualizer._scrollerController;
		if(scroller?.correctingScrollError && scroller.element === this._body)
		{
			return;
		}
		layout._anchorIdx = null;
		layout._anchorPos = null;
	};

	/**
	 * Re-measure when the grid is scrolled into view inside somebody else's scroll container.
	 *
	 * The virtualizer sizes its viewport in `_updateView()` by intersecting the host's bounds with
	 * the window and with the clipping ancestors it captured when it connected. A grid that is below
	 * the fold at first render therefore measures a viewport of zero height and renders no rows -
	 * correct, until it scrolls into view. To notice that it has, the virtualizer listens for
	 * `scroll` on `window` and on those same clipping ancestors, and nothing else.
	 *
	 * That is the gap: a page that scrolls an inner element rather than the window - Home, whose
	 * portlets are stacked inside `#home-index_home-index` - fires neither. The scroll container is
	 * not a clipping ancestor of the grid (those stop at the datagrid's own `.dg-root`), so the
	 * grid is never told it became visible, keeps the stale zero-height viewport, and stays blank
	 * for as long as the page is open.
	 *
	 * An IntersectionObserver against the real viewport sees the element arrive however the page
	 * scrolled, so one nudge on the way in is enough. It is deliberately skipped unless the cached
	 * measurement really is stale, both to keep normal scrolling free and to avoid re-entering the
	 * virtualizer's update cascade for no reason - same restraint as the embedded-grid integration
	 * further down.
	 */
	private _observeViewportEntry() : void
	{
		if(this._viewportEntryObserver || typeof IntersectionObserver === "undefined")
		{
			return;
		}
		this._viewportEntryObserver = new IntersectionObserver(entries =>
		{
			if(!entries.some(entry => entry.isIntersecting))
			{
				return;
			}
			const virtualizer = this._virtualize as any;
			if(this._printRows || !virtualizer?._connected ||
				typeof virtualizer._hostElementSizeChanged !== "function" ||
				(virtualizer._layout?._viewportSize?.height ?? 0) > 0)
			{
				return;
			}
			virtualizer._hostElementSizeChanged();
		});
		this._viewportEntryObserver.observe(this);
	}

	/**
	 * Stop the virtualizer throwing its rendered rows away while nobody is looking at the grid.
	 *
	 * An EGroupware application tab that is not the active one is `display: none`, and so are an
	 * inactive tab panel, an app view that has been switched away from, and a collapsed section -
	 * everything inside them has no box at all. The virtualizer re-measures its host against the
	 * window on every layout pass, so a grid in one of those computes a zero-height viewport,
	 * concludes that not a single row is visible any more, and removes them all from the DOM.
	 * That measurement is not wrong, just meaningless - nobody can see the grid - but the cost
	 * arrives later: coming back re-measures a real viewport and rebuilds the entire visible
	 * range from scratch, re-running the row-upgrade queue over every row, only to end up
	 * showing exactly what was already there. Measured live on addressbook (62 rows, ~12 columns):
	 * 144 nodes torn down on the way out, 4974 re-added in 21 batches over 3.4s on the way back,
	 * without a single row being re-fetched from the server.
	 *
	 * So skip the layout pass outright while the host has no box, instead of letting it act on
	 * numbers that describe nothing but "not rendered". An element hidden by `display: none` (its
	 * own or any ancestor's), or not in the document, has no client rects; one that is merely
	 * zero-height, scrolled out of view, clipped, or `visibility: hidden` still has one - so this
	 * catches only the genuinely unrendered case and leaves every real measurement alone.
	 * Becoming visible again resizes the host from nothing back to its real size, which the
	 * virtualizer's own ResizeObserver reports, so the skipped pass happens then - and with the
	 * range never collapsed, it finds nothing to rebuild.
	 *
	 * Patching the instance is deliberate. The collapse happens inside the virtualizer's own
	 * scheduling with no hook to opt out of, and every way into a layout pass (host resize,
	 * scroll, items changed) is equally pointless while hidden, so guarding the one method they
	 * all funnel through covers them together. Idempotent via a marker on the instance, and
	 * re-applied from updated() because a later render can hand us a new virtualizer.
	 *
	 * Row measurement is guarded alongside it, for the same reason and against a subtler failure:
	 * the virtualizer watches its rendered rows with a second ResizeObserver, which reports every
	 * one of them shrinking to zero on the way out. Those measurements are held and handed to the
	 * layout on its *next* pass - which, with the layout pass itself skipped while hidden, is the
	 * first one after the grid comes back. The layout then believes half its rows are 0px tall,
	 * renders a range several times too large for a frame, and only settles once they re-measure:
	 * live-observed as 34 of 66 cached row heights going to zero (average 80px -> 37px) and the
	 * range jumping 32..65 -> 5..113 -> 32..64, ~4800 nodes of churn. A row that is not being
	 * rendered has no height worth recording, so don't record one.
	 *
	 * It has to be the measuring step that is guarded, not the observer callback that leads to
	 * it: that callback is bound once when the virtualizer constructs its ResizeObserver, so the
	 * observer keeps calling the original no matter what the instance property says afterwards.
	 * Skipping the measurement leaves the rows marked as still needing one, and the size read is
	 * taken live when that finally happens, so nothing is lost by deferring it to the way back in.
	 */
	private _guardVirtualizerLayoutWhileHidden() : void
	{
		const virtualizer = this._virtualize as any;
		if(!virtualizer || virtualizer[Et2Datagrid.HIDDEN_LAYOUT_GUARD] ||
			typeof virtualizer._updateLayout !== "function")
		{
			return;
		}
		virtualizer[Et2Datagrid.HIDDEN_LAYOUT_GUARD] = true;
		const notRendered = function(this : any) : boolean
		{
			const host = this._hostElement;
			return !!host && typeof host.getClientRects === "function" && host.getClientRects().length === 0;
		};
		for(const method of ["_updateLayout", "_measureChildren"])
		{
			if(typeof virtualizer[method] !== "function")
			{
				continue;
			}
			const original = virtualizer[method];
			virtualizer[method] = function(...args : any[])
			{
				if(notRendered.call(this))
				{
					return;
				}
				return original.apply(this, args);
			};
		}
	}

	/**
	 * Stop the virtualizer's row ResizeObserver from keeping rows that already left the grid.
	 *
	 * @lit-labs/virtualizer observes every row it lays out (`_childrenRO.observe(child)` on each
	 * DOM update) and never unobserves one - it only disconnects the whole observer when the
	 * virtualizer itself disconnects. In Firefox an observation holds its target strongly, so every
	 * row the grid ever rendered, with all its widgets, stays in memory for as long as the grid is
	 * connected: each refresh, scroll or push update adds the rows it replaced. A mail list open
	 * for days grew to gigabytes of detached rows this way.
	 *
	 * So the observer's observe() is wrapped to remember what it watches, and once per batch of
	 * observe() calls (a microtask later, after the DOM update that made them) every remembered row
	 * that is no longer a child of the virtualizer's host is unobserved and forgotten. A row that
	 * comes back is simply observed again by the virtualizer's next update.
	 *
	 * The virtualizer builds a new observer whenever it (re)connects, so this runs from updated()
	 * and wraps each observer once (marked with VIRTUALIZER_CHILD_OBSERVATIONS); the rows such an
	 * observer already watches when it is wrapped are seeded into its set.
	 */
	private _unobserveRemovedVirtualizerRows() : void
	{
		const virtualizer = this._virtualize as any;
		const observer = virtualizer?._childrenRO as any;
		if(!observer || observer[Et2Datagrid.VIRTUALIZER_CHILD_OBSERVATIONS] || typeof observer.observe !== "function")
		{
			return;
		}
		const host : Element | null = virtualizer._hostElement ?? null;
		const observed = new Set<Element>(host ? Array.from(host.children) : []);
		observer[Et2Datagrid.VIRTUALIZER_CHILD_OBSERVATIONS] = observed;
		const originalObserve = observer.observe;
		const originalUnobserve = observer.unobserve;
		let sweepQueued = false;
		const sweep = () =>
		{
			sweepQueued = false;
			for(const element of observed)
			{
				if(element.parentNode !== host)
				{
					originalUnobserve.call(observer, element);
					observed.delete(element);
				}
			}
		};
		observer.observe = function(target : Element, options? : ResizeObserverOptions)
		{
			observed.add(target);
			if(!sweepQueued)
			{
				sweepQueued = true;
				queueMicrotask(sweep);
			}
			return originalObserve.call(this, target, options);
		};
		observer.unobserve = function(target : Element)
		{
			observed.delete(target);
			return originalUnobserve.call(this, target);
		};
	}

	/**
	 * Stop a virtualizer that has already been replaced from changing which rows are shown.
	 *
	 * The virtualize() directive cannot change an existing virtualizer's layout type, so a layout
	 * swap (a fixed-row-height grid moving from the bootstrap FlowLayout to
	 * Et2DatagridSparseFlowLayout, see _scheduleSparseVirtualizerLayoutActivation()) builds a new
	 * virtualizer. Its compatibility check is async, so two renders landing before it resolves both
	 * see the old instance and both build a replacement, the second disconnecting the first. The
	 * first has already queued a DOM update, and @lit-labs/virtualizer runs it anyway: detached,
	 * it computes an empty range and announces it on the same rows element the live virtualizer
	 * uses. The directive renders the last range it heard, so the grid goes empty, permanently -
	 * the live virtualizer never re-announces a range it believes is unchanged. Happens whenever
	 * the machine is busy enough for the two renders to overlap.
	 *
	 * The directive only listens for these events; it cannot tell which virtualizer sent one. The
	 * virtualizer can: the one the rows element currently points at (virtualizerRef) is live, any
	 * other has been replaced. So each instance's range and visibility announcements are dropped
	 * once it is no longer the rows element's current one. That is deliberately "replaced", not
	 * "disconnected": a disconnected but still current virtualizer is the stuck state
	 * _reconnectStuckVirtualizer() wakes back up, and its announcements must keep working.
	 *
	 * Wrapping has to happen as each instance is created, not from updated(): the short-lived one
	 * is built and replaced within a single render and never becomes current at a point this grid
	 * could look. Every virtualizer assigns itself to virtualizerRef on its rows element in its
	 * constructor, so an accessor there sees each one. Installed once per rows element (a view
	 * switch renders a new one), wrapping whatever instance is already on it.
	 */
	private _guardSupersededVirtualizerNotifications() : void
	{
		const rows = this._rowsBody as any;
		const guard = Et2Datagrid.SUPERSEDED_NOTIFY_GUARD;
		if(!rows || rows[guard])
		{
			return;
		}
		rows[guard] = true;
		const wrap = (virtualizer : any) =>
		{
			if(!virtualizer || virtualizer[guard])
			{
				return;
			}
			virtualizer[guard] = true;
			for(const method of ["_notifyRange", "_notifyVisibility"])
			{
				const original = virtualizer[method];
				if(typeof original !== "function")
				{
					continue;
				}
				virtualizer[method] = function(...args : any[])
				{
					if(rows[virtualizerRef] !== this)
					{
						return;
					}
					return original.apply(this, args);
				};
			}
		};
		let current = rows[virtualizerRef];
		wrap(current);
		Object.defineProperty(rows, virtualizerRef, {
			configurable: true,
			get: () => current,
			set: (virtualizer) =>
			{
				current = virtualizer;
				wrap(virtualizer);
			}
		});
	}

	/**
	 * Is this grid actually being rendered right now?
	 *
	 * A rendered element always has at least one client rect; one hidden by `display: none` (on
	 * itself or any ancestor), or not in the document at all, never does. `offsetParent` is not
	 * usable for this - it is also null for a perfectly visible `position: fixed` element.
	 */
	private _isRendered() : boolean
	{
		return typeof this.getClientRects !== "function" || this.getClientRects().length > 0;
	}

	/**
	 * Disconnect DOM listeners and queued async work when component is detached.
	 */
	disconnectedCallback()
	{
		this._abandonDeleteRefillRetry();
		this._selection.stopPrefetch();
		this._syncTemplateHandlerListeners(new Set());
		this.removeEventListener("et2-embedded-height", this._handleEmbeddedHeightEvent as EventListener);
		this.shadowRoot?.removeEventListener("scroll", this._dropStaleVirtualizerAnchor, {capture: true});
		this._rowRenderer.dispose();
		this._embeddedVirtualizedHeightSyncPendingAfterRowUpgrade = false;
		if(this._scrollListenerBody && this._scrollListener)
		{
			this._scrollListenerBody.removeEventListener("scroll", this._scrollListener);
			this._scrollListenerBody = null;
		}
		if(this._embeddedVirtualizedHeightFrame !== null)
		{
			cancelAnimationFrame(this._embeddedVirtualizedHeightFrame);
			this._embeddedVirtualizedHeightFrame = null;
		}
		this._embeddedVirtualizedHeightSyncPassesRemaining = 0;
		this._embeddedChildGridResizeObserver?.disconnect();
		this._embeddedChildGridResizeObserver = null;
		this._rowHeightResizeObserver?.disconnect();
		this._rowHeightResizeObserver = null;
		this._bottomPinResizeObserver?.disconnect();
		this._bottomPinResizeObserver = null;
		this._bottomPinObservedBody = null;
		this._bodyPinnedToEnd = false;
		this._bodyPinnedToEndRowCount = -1;
		this._bodyPinnedToEndScrollHeight = -1;
		this._viewportEntryObserver?.disconnect();
		this._viewportEntryObserver = null;
		if(this._rowHeightStableTimer !== null)
		{
			window.clearTimeout(this._rowHeightStableTimer);
			this._rowHeightStableTimer = null;
		}
		if(this._embeddedChildGridObserverSyncFrame !== null)
		{
			cancelAnimationFrame(this._embeddedChildGridObserverSyncFrame);
			this._embeddedChildGridObserverSyncFrame = null;
		}
		if(this._embeddedChildScrollSyncFrame !== null)
		{
			cancelAnimationFrame(this._embeddedChildScrollSyncFrame);
			this._embeddedChildScrollSyncFrame = null;
		}
		if(this._embeddedChildScrollSettleTimer !== null)
		{
			clearTimeout(this._embeddedChildScrollSettleTimer);
			this._embeddedChildScrollSettleTimer = null;
		}
		if(this._embeddedSelfScrollSyncFrame !== null)
		{
			cancelAnimationFrame(this._embeddedSelfScrollSyncFrame);
			this._embeddedSelfScrollSyncFrame = null;
		}
		if(this._deferredEmbeddedRemeasureTimer !== null)
		{
			clearTimeout(this._deferredEmbeddedRemeasureTimer);
			this._deferredEmbeddedRemeasureTimer = null;
		}
		this._deferredEmbeddedRemeasureChildGrids.clear();
		if(this._rowsMinHeightFrame !== null)
		{
			cancelAnimationFrame(this._rowsMinHeightFrame);
			this._rowsMinHeightFrame = null;
		}
		if(this._virtualizerLayoutSyncFrame !== null)
		{
			cancelAnimationFrame(this._virtualizerLayoutSyncFrame);
			this._virtualizerLayoutSyncFrame = null;
		}
		if(this._sparseVirtualizerLayoutFrame !== null)
		{
			cancelAnimationFrame(this._sparseVirtualizerLayoutFrame);
			this._sparseVirtualizerLayoutFrame = null;
		}
		this._requestQueue.dispose();
		super.disconnectedCallback();

		// Lit disconnects the virtualizer only if it considers the virtualize() directive connected,
		// which it does not after _reconnectStuckVirtualizer() woke the virtualizer up. One still
		// connected here would keep its scroll listeners on the window and on the ancestors it was
		// connected in, and with them this grid and everything around it, once the grid is gone.
		// connectedCallback() connects it again when the grid comes back.
		const virtualizer = this._virtualize as any;
		if(virtualizer?._connected && typeof virtualizer.disconnected === "function")
		{
			virtualizer.disconnected();
		}
	}

	/**
	 * Finish one-time setup after first paint.
	 */
	firstUpdated(changedProperties : PropertyValues)
	{
		super.firstUpdated(changedProperties);
		this._syncDomEventTargets();
		this._scheduleSparseVirtualizerLayoutActivation();
	}

	/**
	 * Apply structure-affecting state before render so Lit can absorb it in the current cycle.
	 */
	willUpdate(changedProperties : PropertyValues)
	{
		super.willUpdate(changedProperties);
		if(this.hasAttribute("exportparts") && this._initialExportParts.length == 0)
		{
			this._initialExportParts = this.getAttribute("exportparts")?.split(",").map(p => p.trim());
		}
		if(
			changedProperties.has("templateData") ||
			changedProperties.has("view") ||
			changedProperties.has("columnPreferenceName") ||
			changedProperties.has("noColumnPersistence") ||
			changedProperties.has("noVisibleHeader")
		)
		{
			this._loadedColumnPreferenceKey = null;
		}
		this.classList.toggle("dg-has-expanders", !!this.expansionConfig);
		if(changedProperties.has("expansionConfig"))
		{
			this._syncFixedRowHeightMode();
		}
		const columnsBeforePreferenceLoad = this.columns;
		if(
			changedProperties.has("templateData") ||
			changedProperties.has("view") ||
			changedProperties.has("columns") ||
			changedProperties.has("columnPreferenceName") ||
			changedProperties.has("noColumnPersistence") ||
			changedProperties.has("noVisibleHeader")
		)
		{
			this._loadColumnPreferencesIfNeeded();
		}
		const columnsChanged = changedProperties.has("columns") || this.columns !== columnsBeforePreferenceLoad;
		const structureChanged = changedProperties.has("templateData") || changedProperties.has("view") || columnsChanged;
		if(changedProperties.has("templateData"))
		{
			this._syncTemplateRowHeightHint();
			this._templateHandlerCache.clear();
			this._rowTemplateHandlerCache = new WeakMap();
			this._syncTemplateHandlerListeners();
			// Capture source cell->column mapping before user reorders columns.
			this._sourceColumnKeys = (this.templateData?.sourceColumns || this.templateData?.columns || this.columns || []).map((column) => String(column.key));

			// A genuinely different row template (e.g. a different sub-type in InfoLog) means
			// any cached header widgets belong to the old template and must not be reused just
			// because a column happens to share a key - discard and rebuild from scratch. A
			// same-template rebuild (column order/visibility/width change) keeps the cache so
			// _prepareHeaderNode() below can update existing header widgets in place.
			const rowTemplateId = this.templateData?.rowTemplateId;
			if(this._headerWidgetsSeeded && rowTemplateId !== this._lastHeaderRowTemplateId)
			{
				for(const widget of this._headerWidgetsByKey.values())
				{
					try { (widget as any)?.destroy?.(); } catch(e) {}
					try { widget?.remove(); } catch(e) {}
				}
				this._headerWidgetsByKey.clear();
			}
			this._headerWidgetsSeeded = true;
			this._lastHeaderRowTemplateId = rowTemplateId;
		}
		if(structureChanged)
		{
			this._prepareVisibleHeaders();
			this._updateExportParts();
			this._reconcileRowRenderState(false);
			this._postRenderStructureSyncNeeded = true;
		}
		if(columnsChanged)
		{
			this._rebuildCustomfieldColumnStateCache();
		}
	}

	/**
	 * Attach one capturing listener per event type used by the row template.
	 * Row widgets are virtualized, so binding handlers on the grid keeps listener
	 * count independent from both the number of rows and their redraws.
	 */
	private _syncTemplateHandlerListeners(eventTypes? : Set<string>)
	{
		const required = eventTypes ?? new Set(
			Object.values(this.templateData?.rowTemplateHandlerMap || {})
				.flatMap((handlers) => Object.keys(handlers))
				.filter((attribute) => attribute.startsWith("on"))
				.map((attribute) => attribute.substring(2))
		);
		for(const [eventType, listener] of this._templateHandlerListeners)
		{
			if(!required.has(eventType))
			{
				this.removeEventListener(eventType, listener, true);
				this._templateHandlerListeners.delete(eventType);
			}
		}
		for(const eventType of required)
		{
			if(this._templateHandlerListeners.has(eventType))
			{
				continue;
			}
			const listener = (event : Event) => this._handleTemplateHandlerEvent(event);
			this.addEventListener(eventType, listener, true);
			this._templateHandlerListeners.set(eventType, listener);
		}
	}

	private _handleTemplateHandlerEvent(event : Event)
	{
		const handlerMap = this.templateData?.rowTemplateHandlerMap || {};
		for(const node of event.composedPath())
		{
			if(node === this)
			{
				break;
			}
			if(!(node instanceof HTMLElement))
			{
				continue;
			}
			if(node.hasAttribute("data-et2nm-id"))
			{
				const id = node.getAttribute("data-et2nm-id")!;
				const source = handlerMap[id]?.["on" + event.type];
				if(source)
				{
					const rowElement = node.closest?.("[data-row-index]") as HTMLElement | null;
					const rowIndex = parseInt(rowElement?.getAttribute("data-row-index") || "-1", 10);
					const row = rowIndex >= 0 ? this._rowsByIndex[rowIndex] : null;
					const handlerSource = row
						? String(this._resolveRowExpression(source, this._rowDataFor(row), String(row.id ?? rowIndex)).value)
						: source;
					const handler = this._templateHandler(node, id, event.type, handlerSource, source.includes("$") || source.includes("@"));
					const result = handler && handler(event, node);
					if(result === false)
					{
						event.preventDefault();
						event.stopPropagation();
						return;
					}
					if(event.cancelBubble)
					{
						return;
					}
				}
			}
			if(node.hasAttribute("data-row-id"))
			{
				return;
			}
		}
	}

	private _templateHandler(widget : HTMLElement, id : string, eventType : string, source : string, rowScoped : boolean = false) : Function | false
	{
		const hasRowContext = rowScoped || source.includes("$") || source.includes("@");
		const handlerKey = id + ":on" + eventType;
		let handlers : Map<string, Function | false>;
		if(hasRowContext)
		{
			const rowHandlers = this._rowTemplateHandlerCache.get(widget);
			if(rowHandlers)
			{
				handlers = rowHandlers;
			}
			else
			{
				handlers = new Map();
				this._rowTemplateHandlerCache.set(widget, handlers);
			}
		}
		else
		{
			handlers = this._templateHandlerCache;
		}
		let handler : Function | false;
		if(handlers.has(handlerKey))
		{
			handler = handlers.get(handlerKey)!;
		}
		else
		{
			et2_warnLegacyEventHandler(widget, source);
			handler = et2_compileLegacyJS(source, widget as any, widget as any);
			handlers.set(handlerKey, handler);
		}
		return handler;
	}

	/**
	 * Convert legacy row syntax to the compact form used by direct row
	 * hydration.  This mirrors Et2RowProvider's preparation-time conversion so
	 * manually supplied template data remains compatible too.
	 */
	private _canonicalRowExpression(value : string) : string
	{
		let normalized = value;
		normalized = normalized.replace(/\$row_cont((?:\[[^\]]+\])+)/g, (_match, fields) =>
			"$[" + fields.slice(1, -1).split("][").join(".") + "]"
		);
		normalized = normalized.replace(/\$\{row\}((?:\[[^\]]+\])+)/g, (_match, fields) =>
			"$[" + fields.slice(1, -1).split("][").join(".") + "]"
		);
		normalized = normalized.replace(/\{\$row\}((?:\[[^\]]+\])+)/g, (_match, fields) =>
			"$[" + fields.slice(1, -1).split("][").join(".") + "]"
		);
		normalized = normalized.replace(/\$row\.([a-zA-Z0-9_.]+)/g, (_match, field) => "$[" + field + "]");
		normalized = normalized.replace(/\$\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, (_match, token) => token === "row" ? "${row}" : "$" + token);
		return normalized;
	}

	/**
	 * Resolve row tokens without opening an ArrayMgr perspective.  Non-row
	 * tokens such as $cont and @labels are deliberately left for the widget's
	 * normal content manager.
	 *
	 * All tokens are resolved in a single pass: a value put in for one token is row
	 * data, and is not scanned again for the next one.
	 *
	 * literal is true when only row tokens were in the expression, so the resolved
	 * value is final: it holds row data, eg. an email body with a "$" in it, and must
	 * not be expanded again by the content manager.
	 */
	_resolveRowExpression(value : string, rowData : any, rowId : string) : {value : any; rowValue? : any; fallback : boolean; field? : string; literal : boolean}
	{
		const normalized = this._canonicalRowExpression(value);
		const exact = normalized.match(/^\$\[([^\]]+)\]$/) || normalized.match(/^\$([a-zA-Z_][a-zA-Z0-9_]*)$/);
		if(exact && !["row", "row_cont", "cont", "_cont"].includes(exact[1]))
		{
			const field = exact[1];
			const rowValue = this._getFieldValue(rowData, field) ?? "";
			return {value: rowValue, rowValue, fallback: false, field, literal: true};
		}
		if(normalized === "$row" || normalized === "${row}")
		{
			return {value: rowId, rowValue: rowId, fallback: false, literal: true};
		}

		// An "@name"/"@@name" reference reads the content array, not the row - "@@name" the
		// template root, which is how a row template tests a value belonging to the whole entry
		// (eg. tracker's comment rows switching on the ticket's tr_edit_mode). This resolver only
		// understands "$" row references, and would hand the expression on as a plain string: for
		// a Boolean attribute both "@@x=y" and "!@@x=y" are then truthy, so both branches of a
		// disabled=/hidden= pair take effect. Defer those to the array manager, which resolves
		// them through parseBoolExpression().
		let fallback = /\$row_cont|\$\{row\}\[|\{\$row\}\[|@/.test(normalized);
		let rowTokens = 0;
		let rest = "";
		let restFrom = 0;
		const resolved = normalized.replace(/\$\[([^\]]+)\]|\$([a-zA-Z_][a-zA-Z0-9_]*)\b/g, (match, path, name, offset) =>
		{
			if(name && ["row_cont", "cont", "_cont"].includes(name))
			{
				return match;
			}
			rowTokens++;
			rest += normalized.substring(restFrom, offset);
			restFrom = offset + match.length;
			if(name === "row")
			{
				return rowId;
			}
			return String(this._getFieldValue(rowData, path ?? name) ?? "");
		});
		rest += normalized.substring(restFrom);
		return {value: resolved, fallback, literal: rowTokens > 0 && !fallback && !/[$@]/.test(rest)};
	}

	_rowAttributePropertyType(element : any, attribute : string) : any
	{
		const property = element.constructor?.getPropertyOptions?.(attribute === "select_options" || attribute.indexOf("_") === -1
			? attribute
			: attribute.replace(/_([a-z])/g, (_match, letter) => letter.toUpperCase()));
		return typeof property === "object" ? property?.type : property;
	}

	_directBooleanRowValue(value : string, rowData : any, rowId : string) : boolean | undefined
	{
		const normalized = this._canonicalRowExpression(value);
		const match = normalized.match(/^(!)?(?:\$\[([^\]]+)\]|\$([a-zA-Z_][a-zA-Z0-9_]*))$/);
		if(!match || ["row_cont", "cont", "_cont"].includes(match[3]))
		{
			return undefined;
		}
		const raw = match[2] ? this._getFieldValue(rowData, match[2]) : match[3] === "row" ? rowId : this._getFieldValue(rowData, match[3]);
		const truthy = !(raw === false || raw === null || typeof raw === "undefined" || raw === "" || raw === 0 || raw === "0" || raw === "false");
		return match[1] ? !truthy : truthy;
	}

	/**
	 * Re-render physical row DOM when structure-defining inputs change.
	 * We rebuild rows here because template/column changes alter generated markup.
	 */
	updated(changedProperties : PropertyValues)
	{
		super.updated(changedProperties);
		this._reconnectStuckVirtualizer();
		this._guardVirtualizerLayoutWhileHidden();
		this._guardSupersededVirtualizerNotifications();
		this._unobserveRemovedVirtualizerRows();

		// Include new row stylesheet(s)
		if(changedProperties.has("rowStylesheets"))
		{
			this.shadowRoot!.adoptedStyleSheets = [
				...(this.constructor as typeof Et2Datagrid).elementStyles.map(s => s instanceof CSSStyleSheet ? s : s.styleSheet),
				...this.rowStylesheets
			];
		}
		if(this._postRenderStructureSyncNeeded)
		{
			this._ensureTableColSizes();
			this._applyColumnVisibilityToRenderedRows();
			this._postRenderStructureSyncNeeded = false;
		}
		this._syncDomEventTargets();
		if(this._rowMetricsResetPending && changedProperties.has("rows") && this.rows.length > 0)
		{
			// The new query's rows are on screen now, so every measurement from here on
			// describes them. An empty `rows` is just _clearRows() itself passing through
			// and is not yet the replacement, hence the length check.
			this._rowMetricsResetPending = false;
			this._resetVirtualizerRowMetrics();
		}
		if(changedProperties.has("rows") || changedProperties.has("expansionConfig"))
		{
			this._scheduleEmbeddedChildGridObserverSync();
		}
		this._upgradeRenderedRows();
		// Re-target the current rows on every render, not only right after a row-upgrade
		// batch or a settle: rows can be swapped for freshly stamped DOM nodes (the
		// outerHTML round-trip that keeps hydrated widgets across re-renders replaces the
		// element identity), which would otherwise leave a ResizeObserver watching nodes
		// that already left the document and can never resize again. _observeRowHeightStability()
		// is cheap to call redundantly: it no-ops once row height is locked/fixed, and
		// leaves an existing observation alone when there is nothing new to measure yet.
		this._observeRowHeightStability();
		if(this._restoreFocusAfterRender && this.activeRowIndex >= 0)
		{
			this._focusRowByIndex(this.activeRowIndex, 10);
		}
		this._syncEmbeddedVirtualizedHostHeight();
		if(this.embeddedVirtualized)
		{
			const scrollport = this._scrollportForEmbeddedSelf();
			this._syncEmbeddedParentScrollOffset(scrollport);
			this._syncEmbeddedVirtualizerScrollport(scrollport);
		}
		if(
			!this.embeddedVirtualized &&
			!this._isTileView() &&
			(
				changedProperties.has("view") ||
				changedProperties.has("templateData")
			)
		)
		{
			// Row/tile switches replace #rows. Seed row height before the
			// virtualizer's scheduled layout reads the new empty tbody as a
			// zero-height viewport and decides there is no visible range.
			this._syncRowsMinHeight();
			this._scheduleVirtualizerLayoutSync();
		}
	}

	/**
	 * The virtualizer reserves tbody height from row estimates before row widgets
	 * finish upgrading. Re-measure after layout settles and keep tbody tall enough
	 * for the actual rendered row stack so the last realized rows are not clipped.
	 */
	_scheduleRowsMinHeightSync()
	{
		if(this._rowsMinHeightFrame !== null)
		{
			return;
		}
		this._rowsMinHeightFrame = requestAnimationFrame(() =>
		{
			this._rowsMinHeightFrame = null;
			this._syncRowsMinHeight();
		});
	}

	/**
	 * Correct the virtualizer spacer upward when upgraded rows are taller than
	 * the estimate used for tbody height. Height remains virtualizer-owned; this
	 * method only supplies a min-height floor.
	 */
	_syncRowsMinHeight()
	{
		// The virtualized rows are hidden and empty while print rows are shown: nothing to size
		if(this._printRows)
		{
			return;
		}
		if(this.embeddedVirtualized)
		{
			return;
		}
		const rowsBody = this._rowsBody as HTMLElement | null;
		if(!rowsBody)
		{
			return;
		}
		// @lit-labs/virtualizer publishes its scroll extent by writing `min-height` on its
		// host element - it only uses `height` when the host is itself the scroll port, which
		// this tbody is not (.dg-body scrolls). Reading `style.height` therefore never found
		// anything, so the rendered-row fallback below replaced the full virtual extent with
		// the height of just the realized rows on every scroll step - collapsing .dg-body's
		// scrollHeight to roughly scrollTop + viewport and making the scrollbar jump. Reading
		// the layout's own scroll size instead keeps this method the upward-only floor its
		// name promises. Undocumented internals, hence the guards.
		const virtualizerScrollSize = (<any>this._virtualize)?._layout?._scrollSize;
		const virtualizerHeight = Number.isFinite(virtualizerScrollSize) ? Math.max(0, virtualizerScrollSize) : 0;
		const deterministicVirtualHeight = this._usesFixedVirtualizerRowHeight()
		                                  ? this._fixedVirtualItemsHeight()
		                                  : 0;
		const renderedRowsHeight = deterministicVirtualHeight > 0 ? 0 : this._embeddedVirtualizedRenderedRowsHeight();
		// On a freshly recreated row tbody there may be no rendered rows and no
		// virtualizer-owned height yet. Use the existing row-height estimate once
		// so the first layout pass has a concrete viewport to render into.
		const estimatedVirtualizerHeight = virtualizerHeight || renderedRowsHeight
		                                  ? 0
		                                  : this._virtualRowCount() * this.rowHeightEstimatePx;
		// Deliberately no expanded-branch term: that reservation is the spacer's job
		// now (see _syncRowsMinHeightForExpandedRow()). Including it here wrote it back
		// onto the property the virtualizer also owns, which is what made the extent
		// depend on write order.
		const height = Math.max(
			virtualizerHeight || 0,
			deterministicVirtualHeight,
			renderedRowsHeight || 0,
			estimatedVirtualizerHeight || 0
		);
		const value = height > 0 ? `${Math.ceil(height)}px` : "";
		if(rowsBody.style.minHeight !== value)
		{
			rowsBody.style.minHeight = value;
		}
	}

	/**
	 * Exact parent scroll extent for fixed-pitch virtual rows. Expanded branches
	 * are sparse overrides; realized DOM rows must not influence this value.
	 */
	private _fixedVirtualItemsHeight() : number
	{
		const rowHeight = this.rowHeightEstimatePx;
		const items = this._getVirtualItems(this._virtualRowCount());
		let height = items.length * rowHeight;
		for(const item of items)
		{
			if(typeof item === "number" || item.type !== "expanded")
			{
				continue;
			}
			height += Math.max(0, (this._expandedRowHeightByParentRowId.get(item.parentRowId) || rowHeight) - rowHeight);
		}
		return Math.ceil(height);
	}

	/**
	 * Preserve expanded branch height while a virtualized expanded row is
	 * recycled out of DOM. Lit Virtualizer still counts the expanded row as one
	 * normal estimated item, so add only the measured extra height.
	 */
	private _cachedExpandedRowsMinHeightFloor(baseHeight : number) : number
	{
		if(!this._expandedRowHeightByParentRowId.size)
		{
			return 0;
		}
		const expandedRowIds = this._expandedRowIds();
		const rowHeight = this.rowHeightEstimatePx;
		let extraHeight = 0;
		for(const [parentRowId, height] of this._expandedRowHeightByParentRowId)
		{
			if(expandedRowIds.has(parentRowId))
			{
				extraHeight += Math.max(0, height - rowHeight);
			}
		}
		return extraHeight > 0 ? baseHeight + extraHeight : 0;
	}

	/**
	 * Ask the virtualizer for one more layout pass after structural row-host
	 * sizing changes. This mirrors the resize/scroll callback users triggered
	 * manually by nudging the scroll position, but keeps it scoped to view /
	 * template switches and does not schedule a Lit render.
	 *
	 * Also forces the layout module to fully reflow, not just `_hostElementSizeChanged()` -
	 * without it, several rapid row-count-shrinking reloads can leave the virtualizer's
	 * rendered range past the real row count, showing unresolvable placeholder rows. Both
	 * calls reach into undocumented `@lit-labs/virtualizer` internals, hence the feature checks.
	 */
	_scheduleVirtualizerLayoutSync()
	{
		if(this._virtualizerLayoutSyncFrame !== null)
		{
			return;
		}
		this._virtualizerLayoutSyncFrame = requestAnimationFrame(() =>
		{
			this._virtualizerLayoutSyncFrame = null;
			const virtualizer = this._rowsBody?.[virtualizerRef] as any;
			if(typeof virtualizer?._hostElementSizeChanged === "function")
			{
				virtualizer._hostElementSizeChanged();
			}
			const layout = virtualizer?._layout;
			if(typeof layout?._scheduleLayoutUpdate === "function" && typeof layout?.reflowIfNeeded === "function")
			{
				layout._scheduleLayoutUpdate();
				layout.reflowIfNeeded();
			}
		});
	}

	/**
	 * Remember whether this scroll came to rest at the very end of the list.
	 *
	 * Only a real scroll sets this. A list that fits its own viewport is trivially
	 * "at the end" with nothing to scroll, which says nothing about intent, so a
	 * zero-length scroll range never counts.
	 */
	private _noteBottomPin()
	{
		const body = this._body;
		if(!body)
		{
			this._bodyPinnedToEnd = false;
			this._bodyPinnedToEndRowCount = -1;
			this._bodyPinnedToEndScrollHeight = -1;
			return;
		}
		if(this._bodyPinnedToEnd && body.scrollHeight !== this._bodyPinnedToEndScrollHeight)
		{
			// The scroll range itself changed. A scroll event that arrives with it is the
			// range moving under the reader - the browser clamping, or the virtualizer
			// correcting the difference between where it guessed the rows were and where
			// they really are - not the reader choosing to leave the bottom. Reading it as
			// a choice is what kept the pin from surviving the very correction it exists
			// to undo. Keep the pin and re-assert it against the new range instead.
			this._bodyPinnedToEndScrollHeight = body.scrollHeight;
			this._keepBottomPinned();
			return;
		}
		const max = body.scrollHeight - body.clientHeight;
		this._bodyPinnedToEnd = max > 0 && body.scrollTop >= max - Et2Datagrid.BOTTOM_PIN_EPSILON_PX;
		this._bodyPinnedToEndRowCount = this._bodyPinnedToEnd ? this.total : -1;
		this._bodyPinnedToEndScrollHeight = this._bodyPinnedToEnd ? body.scrollHeight : -1;
	}

	/**
	 * Hold the bottom of the list still for someone who has scrolled to it.
	 *
	 * The reserved extent is the row count times the average height of the rows
	 * measured so far, so it keeps changing while rows are still being measured.
	 * When it grows, the browser leaves scrollTop where it was - which is no longer
	 * the end - so the list silently gains room below the reader and the next render
	 * shifts content under them: the reported "the view jumps and several more
	 * entries appear". Scrolling to the end is an unambiguous statement that the last
	 * row belongs at the bottom, whatever the rows turn out to measure, so put it
	 * back there.
	 *
	 * Deliberately limited to an unchanged result size: rows arriving from a push or an
	 * autorefresh also lengthen the list, and dragging someone to the end of content
	 * they have not seen is not what reaching the bottom asked for.
	 */
	private _keepBottomPinned()
	{
		const body = this._body;
		if(!this._bodyPinnedToEnd || !body || this._printRows)
		{
			return;
		}
		if(this.total !== this._bodyPinnedToEndRowCount)
		{
			this._bodyPinnedToEnd = false;
			return;
		}
		const max = body.scrollHeight - body.clientHeight;
		this._bodyPinnedToEndScrollHeight = body.scrollHeight;
		if(max > 0 && body.scrollTop < max - Et2Datagrid.BOTTOM_PIN_EPSILON_PX)
		{
			// Assigning scrollTop fires "scroll", so _noteBottomPin() re-runs and finds
			// the body at the end again - the flag stays true and this does not re-fire
			// for the same growth.
			body.scrollTop = max;
		}
	}

	/**
	 * Watch the reserved row extent so _keepBottomPinned() sees it grow.
	 *
	 * The extent reaches the DOM as a min-height on the row body, written both by the
	 * virtualizer itself and by _syncRowsMinHeight(). Observing the element covers
	 * both rather than trying to hook every writer.
	 *
	 * Only while the grid is in the document: disconnectedCallback() ends the observation, and
	 * one started by a render after that would never end. In Firefox an observation holds its
	 * target strongly, which would keep the removed grid with its rows alive. The first render
	 * after the grid is connected again observes it again.
	 */
	private _observeBottomPin()
	{
		const rowsBody = this._rowsBody as HTMLElement | null;
		if(!rowsBody || !this.isConnected || this.embeddedVirtualized || this._bottomPinObservedBody === rowsBody)
		{
			return;
		}
		if(!this._bottomPinResizeObserver)
		{
			this._bottomPinResizeObserver = new ResizeObserver(() => this._keepBottomPinned());
		}
		else
		{
			this._bottomPinResizeObserver.disconnect();
		}
		this._bottomPinResizeObserver.observe(rowsBody);
		this._bottomPinObservedBody = rowsBody;
	}

	/**
	 * Drop the virtualizer's per-row height measurements.
	 *
	 * FlowLayout caches measured row heights by *index*, and discards them only when
	 * the viewport width changes. A new query reuses those same indices for entirely
	 * different rows, so without this the scroll extent for the new result is derived
	 * from the previous result's row heights - live-observed reserving 96px for 258px
	 * of real content right after a 259-row result was filtered down to 2, with 78
	 * measurements from the old query still in the cache.
	 *
	 * Called once the replacement rows have rendered rather than when the query starts
	 * - see _clearRows(), which only arms it.
	 *
	 * Only the size cache is dropped: `_physicalItems` holds stale positions too, but
	 * the virtualizer rebuilds those from the new range on its next pass.
	 */
	private _resetVirtualizerRowMetrics()
	{
		// Undocumented `@lit-labs/virtualizer` internals, hence the feature checks -
		// the same guarded reach as _scheduleVirtualizerLayoutSync().
		const layout = (<any>this._virtualize)?._layout;
		if(typeof layout?._metricsCache?.clear !== "function")
		{
			return;
		}
		layout._metricsCache.clear();
		if(typeof layout._scheduleReflow === "function")
		{
			layout._scheduleReflow();
		}
	}

	/**
	 * Replace the bootstrap FlowLayout only after it has rendered the tbody once.
	 * A new virtualizer uses its host bounds to determine its viewport; replacing
	 * it while an empty tbody has no bounds creates a zero-viewport feedback loop
	 * that clears every virtual row.
	 */
	private _scheduleSparseVirtualizerLayoutActivation()
	{
		if(this._sparseVirtualizerLayoutActive || this._sparseVirtualizerLayoutFrame !== null || !this._usesFixedVirtualizerRowHeight())
		{
			return;
		}
		this._sparseVirtualizerLayoutFrame = requestAnimationFrame(() =>
		{
			this._sparseVirtualizerLayoutFrame = null;
			if(!this.isConnected || this._sparseVirtualizerLayoutActive || !this._usesFixedVirtualizerRowHeight())
			{
				return;
			}
			this._syncRowsMinHeight();
			this._sparseVirtualizerLayoutActive = true;
			this.requestUpdate();
			this._scheduleVirtualizerLayoutSync();
		});
	}

	/**
	 * Keep an embedded virtualized grid's host height aligned with its tbody.
	 *
	 * Embedded grids do not own a scrollport, so the parent grid needs the child
	 * host to reserve exactly the height occupied by virtualized child rows.
	 */
	private _syncEmbeddedVirtualizedHostHeight()
	{
		if(!this.embeddedVirtualized)
		{
			if(this._embeddedVirtualizedHostHeight !== null)
			{
				this.style.height = "";
			}
			this._embeddedVirtualizedHostHeight = null;
			if(this._embeddedVirtualizedHeightFrame !== null)
			{
				cancelAnimationFrame(this._embeddedVirtualizedHeightFrame);
				this._embeddedVirtualizedHeightFrame = null;
			}
			this._embeddedVirtualizedHeightSyncPassesRemaining = 0;
			return;
		}
		this._embeddedVirtualizedMeasuredRowHeightPx = this._measureEmbeddedVirtualizedRowHeight();
		const height = this._embeddedVirtualizedContentHeight() ?? this._embeddedVirtualizedLoadingHeight();
		if(!height || this._embeddedVirtualizedHostHeight === height)
		{
			return;
		}
		this._applyEmbeddedVirtualizedHostHeight(height);
	}

	/**
	 * Observe direct embedded child grids hosted by this grid's expanded rows.
	 * This replaces the previous per-rendered-row observer and keeps height
	 * remeasurement scoped to the immediate parent/child grid boundary.
	 */
	private _syncEmbeddedChildGridObservers()
	{
		if(!this._embeddedChildGridResizeObserver)
		{
			this._embeddedChildGridResizeObserver = new ResizeObserver((entries) =>
			{
				for(const entry of entries)
				{
					const childGrid = entry.target;
					if(childGrid instanceof Et2Datagrid)
					{
						this._remeasureObservedEmbeddedChildGrid(childGrid);
					}
				}
			});
		}
		this._embeddedChildGridResizeObserver.disconnect();
		for(const childGrid of this._directEmbeddedChildGrids())
		{
			childGrid.setRowHeightEstimate(this.rowHeightEstimatePx, childGrid.embeddedVirtualized);
			const scrollport = this._scrollportForEmbeddedChild(childGrid);
			const logicalOffsetTop = this._embeddedChildLogicalScrollOffsetTop(childGrid);
			if(logicalOffsetTop !== null)
			{
				childGrid._embeddedParentScrollOffsetTop = logicalOffsetTop;
			}
			else
			{
				childGrid._syncEmbeddedParentScrollOffset(scrollport);
			}
			childGrid._syncEmbeddedVirtualizerScrollport(scrollport);
			if(scrollport)
			{
				childGrid._handleEmbeddedParentScroll(scrollport);
			}
			this._embeddedChildGridResizeObserver.observe(childGrid);
		}
	}

	/**
	 * Expanded-row content is stamped by Lit/virtualizer across frame
	 * boundaries. Re-sync once after render so newly upgraded/recycled embedded
	 * child grids receive parent scroll and row-height state.
	 */
	private _scheduleEmbeddedChildGridObserverSync()
	{
		if(this._embeddedChildGridObserverSyncFrame !== null)
		{
			return;
		}
		this._embeddedChildGridObserverSyncFrame = requestAnimationFrame(() =>
		{
			this._embeddedChildGridObserverSyncFrame = null;
			if(this.isConnected)
			{
				this._syncEmbeddedChildGridObservers();
			}
		});
	}

	/**
	 * Push this grid's current row-height estimate into direct embedded child
	 * grids. Child grids treat the value as a floor unless their row template
	 * declares a fixed height.
	 */
	private _syncEmbeddedChildGridRowHeightEstimates()
	{
		for(const childGrid of this._directEmbeddedChildGrids())
		{
			childGrid.setRowHeightEstimate(this.rowHeightEstimatePx, childGrid.embeddedVirtualized);
		}
	}

	/**
	 * Return child datagrids directly hosted by this grid's expanded rows.
	 */
	private _directEmbeddedChildGrids() : Et2Datagrid[]
	{
		const expandedRows = Array.from(this.shadowRoot?.querySelectorAll("tr[data-dg-expanded-row]") || []) as HTMLElement[];
		return expandedRows
			.map((expandedRow) => expandedRow.querySelector("et2-datagrid"))
			.filter((grid) : grid is Et2Datagrid => grid instanceof Et2Datagrid);
	}

	/**
	 * Remeasure from ResizeObserver only when the child was not already handled
	 * by its explicit height event in the same frame.
	 */
	private _remeasureObservedEmbeddedChildGrid(childGrid : Et2Datagrid) : boolean
	{
		if(this._remeasuredEmbeddedChildGridsThisFrame.has(childGrid))
		{
			return false;
		}
		return this._remeasureDirectEmbeddedChildGrid(childGrid);
	}

	/**
	 * Return true while the owning body is actively scrolling. Parent virtualizer
	 * size corrections during this window change its internal scroll math and
	 * visibly move the scrollbar.
	 */
	private _isBodyScrollActive() : boolean
	{
		return this._lastBodyScrollAt > 0 && performance.now() - this._lastBodyScrollAt < Et2Datagrid._embeddedScrollSettleDelayMs;
	}

	/**
	 * Defer parent virtualizer remeasurement until scroll settles. The expanded
	 * row's explicit height has already been synced, so this only delays the
	 * virtualizer's private layout correction.
	 */
	private _deferEmbeddedChildGridRemeasure(childGrid : Et2Datagrid)
	{
		this._deferredEmbeddedRemeasureChildGrids.add(childGrid);
		if(this._deferredEmbeddedRemeasureTimer !== null)
		{
			return;
		}
		this._deferredEmbeddedRemeasureTimer = window.setTimeout(() =>
		{
			this._deferredEmbeddedRemeasureTimer = null;
			if(this._isBodyScrollActive())
			{
				this._deferEmbeddedChildGridRemeasure(childGrid);
				return;
			}
			const childGrids = Array.from(this._deferredEmbeddedRemeasureChildGrids);
			this._deferredEmbeddedRemeasureChildGrids.clear();
			for(const deferredChildGrid of childGrids)
			{
				this._remeasureDirectEmbeddedChildGrid(deferredChildGrid, true);
			}
		}, Et2Datagrid._embeddedScrollSettleDelayMs);
	}

	/**
	 * Find the nearest ancestor that owns vertical scrolling, crossing shadow
	 * roots as required by recursively embedded grids.
	 */
	private _nearestScrollableAncestor(node : HTMLElement | null) : HTMLElement | null
	{
		while(node)
		{
			if(getComputedStyle(node).overflow !== "visible")
			{
				return node;
			}
			const parent = node.parentElement;
			if(parent)
			{
				node = parent;
				continue;
			}
			const root = node.getRootNode();
			node = root instanceof ShadowRoot ? root.host as HTMLElement : null;
		}
		return null;
	}

	/**
	 * Find the real scrollport shared by an embedded child grid. Nested embedded
	 * grids can have visible-overflow grid bodies between themselves and the root
	 * scroll body, so resolve this from DOM/style.
	 */
	private _scrollportForEmbeddedChild(childGrid : Et2Datagrid) : HTMLElement | null
	{
		return this._nearestScrollableAncestor(childGrid.parentElement as HTMLElement | null);
	}

	/**
	 * Resolve this embedded grid's external scrollport. Embedded grids keep
	 * their own body overflow visible, so late page loads must re-run layout
	 * against the ancestor that owns scrolling.
	 */
	private _scrollportForEmbeddedSelf() : HTMLElement | null
	{
		if(!this.embeddedVirtualized)
		{
			return null;
		}
		return this._nearestScrollableAncestor(this.parentElement as HTMLElement | null);
	}

	/**
	 * Private @lit-labs/virtualizer integration boundary for embedded grids.
	 *
	 * The library has no public API for changing a virtualizer's clipping
	 * scrollport. Embedded grids therefore require these compatible internals:
	 * `_clippingAncestors`, `_correctScrollError`, and `_updateView`. Keep all
	 * such integration here so a library upgrade has one small compatibility
	 * surface to verify rather than private-property writes spread across layout.
	 */
	private _syncEmbeddedVirtualizerScrollport(scrollport : HTMLElement | null)
	{
		if(!this.embeddedVirtualized || !scrollport)
		{
			return;
		}
		const virtualizer = this._virtualize as any;
		if(!virtualizer)
		{
			return;
		}
		virtualizer._clippingAncestors = [scrollport];
		if(!virtualizer._et2EmbeddedScrollErrorPatched)
		{
			// The parent owns this scrollport. A child layout may reflow its local
			// range, but must never correct the shared scroll position.
			virtualizer._correctScrollError = () => {};
			virtualizer._et2EmbeddedScrollErrorPatched = true;
		}
		if(!virtualizer._et2EmbeddedUpdateViewPatched && typeof virtualizer._updateView === "function")
		{
			const originalUpdateView = virtualizer._updateView.bind(virtualizer);
			virtualizer._updateView = () =>
			{
				originalUpdateView();
				this._syncEmbeddedVirtualizerViewport(scrollport, virtualizer);
			};
			virtualizer._et2EmbeddedUpdateViewPatched = true;
		}
	}

	/**
	 * Complete the private virtualizer integration by restoring the child grid's
	 * logical viewport after every internal view update. The virtualizer measures
	 * a deeply nested host from its recycled physical DOM position, which is not
	 * its position in the shared root scrollport. Also provide a real viewport
	 * fallback when all clipping ancestors temporarily report zero height for an
	 * offscreen nested branch.
	 */
	private _syncEmbeddedVirtualizerViewport(scrollport : HTMLElement, virtualizer : any = this._virtualize)
	{
		const logicalOffsetTop = this._embeddedParentScrollOffsetTop;
		const layout = virtualizer?._layout;
		if(logicalOffsetTop === null || !layout)
		{
			return;
		}
		const viewportSize = layout.viewportSize || {width: 0, height: 0};
		const localScrollTop = Math.max(0, scrollport.scrollTop - logicalOffsetTop);
		if(!(viewportSize.height > 0))
		{
			const size = {
				...viewportSize,
				height: Math.max(1, scrollport.clientHeight)
			};
			layout.viewportSize = size;
		}
		const viewportScroll = layout.viewportScroll || {top: 0, left: 0};
		const scroll = {
			...viewportScroll,
			top: localScrollTop
		};
		layout.viewportScroll = scroll;
		if(layout.offsetWithinScroller)
		{
			layout.offsetWithinScroller = {
				...layout.offsetWithinScroller,
				top: logicalOffsetTop
			};
		}
		// Virtualizer calls `reflowIfNeeded()` immediately after `_updateView()`.
		// Mark the corrected logical viewport pending so that existing normal pass
		// performs it once, rather than forcing a second reflow from this callback.
		layout._scheduleReflow?.();
	}

	/**
	 * Cache this embedded grid's absolute offset inside the parent scrollport.
	 * Parent virtualizer recycling can keep the DOM node near the viewport while
	 * its logical content position is much farther down the scroll range, so
	 * scroll math cannot depend only on current bounding rects.
	 */
	private _syncEmbeddedParentScrollOffset(scrollport : HTMLElement | null)
	{
		if(!this.embeddedVirtualized || !scrollport)
		{
			return;
		}
		const scrollportRect = scrollport.getBoundingClientRect();
		const ownRect = this.getBoundingClientRect();
		const offsetTop = Math.max(0, scrollport.scrollTop + ownRect.top - scrollportRect.top);
		if(this._embeddedParentScrollOffsetTop === null || scrollport.scrollTop <= offsetTop + scrollport.clientHeight)
		{
			this._embeddedParentScrollOffsetTop = offsetTop;
		}
	}

	/**
	 * Calculate a direct child grid's logical top in the shared parent scroll
	 * range. This avoids using recycled DOM rects from the parent virtualizer.
	 *
	 * Invariants: virtual item order matches the current expansion state; the
	 * sparse layout's expanded-item map contains the direct-child reservations;
	 * and an embedded parent offset is already relative to the same scrollport.
	 * If sparse layout is unavailable, the fallback reconstructs that same order
	 * from the settled normal-row pitch and cached expanded-row heights.
	 */
	private _embeddedChildLogicalScrollOffsetTop(childGrid : Et2Datagrid) : number | null
	{
		const expandedRow = childGrid.closest("tr[data-dg-expanded-row]") as HTMLElement | null;
		if(!expandedRow || expandedRow.getRootNode() !== this.shadowRoot)
		{
			return null;
		}
		const parentRowId = expandedRow.getAttribute("data-parent-row-id") || "";
		if(!parentRowId)
		{
			return null;
		}
		const virtualItems = this._getVirtualItems(this._virtualRowCount());
		const expandedItemIndex = virtualItems.findIndex((item) =>
			typeof item !== "number" && item.type === "expanded" && item.parentRowId === parentRowId
		);
		const layout = this._virtualize?._layout;
		// The sparse layout is the source of truth for the parent expanded row's
		// rendered position. Reconstructing that position from row indexes and
		// cached branch heights can become stale while multiple nested expansions
		// are recycled, leaving a child virtualizer to render the wrong window.
		if(expandedItemIndex >= 0 && layout instanceof Et2DatagridSparseFlowLayout)
		{
			return (this.embeddedVirtualized ? this._embeddedParentScrollOffsetTop || 0 : 0) + layout._getPosition(expandedItemIndex);
		}
		const parentIndex = this._rowsByIndex.findIndex((row) => row ? this._rowExpansionId(row) === parentRowId : false);
		if(parentIndex < 0)
		{
			return null;
		}
		const rowHeight = this.rowHeightEstimatePx;
		let offsetTop = (this.embeddedVirtualized ? this._embeddedParentScrollOffsetTop || 0 : 0) + ((parentIndex + 1) * rowHeight);
		const expandedRowIds = this._expandedRowIds();
		for(let index = 0; index < parentIndex; index++)
		{
			const row = this._rowsByIndex[index];
			if(!row)
			{
				continue;
			}
			const rowId = this._rowExpansionId(row);
			if(expandedRowIds.has(rowId))
			{
				offsetTop += Math.max(0, (this._expandedRowHeightByParentRowId.get(rowId) || 0) - rowHeight);
			}
		}
		return offsetTop;
	}

	/**
	 * Propagate parent scroll movement to embedded descendants whose virtualizer
	 * uses the same ancestor scrollport.
	 */
	private _notifyEmbeddedChildGridsOfParentScroll(scrollport : HTMLElement | null)
	{
		if(!scrollport)
		{
			return;
		}
		for(const childGrid of this._directEmbeddedChildGrids())
		{
			const logicalOffsetTop = this._embeddedChildLogicalScrollOffsetTop(childGrid);
			if(logicalOffsetTop !== null)
			{
				childGrid._embeddedParentScrollOffsetTop = logicalOffsetTop;
			}
			childGrid._handleEmbeddedParentScroll(scrollport);
		}
	}

	/**
	 * Defer embedded child scroll sync until the parent virtualizer has applied
	 * its own scroll-position layout update.
	 */
	private _scheduleEmbeddedChildScrollSync(scrollport : HTMLElement | null)
	{
		if(!scrollport)
		{
			return;
		}
		// Rapid scroll events can coalesce while a nested virtualizer is applying
		// an earlier range. Do a final normal layout pass when scrolling stops so
		// the last shared-scroll position cannot leave a child range incomplete.
		if(this._embeddedChildScrollSettleTimer !== null)
		{
			clearTimeout(this._embeddedChildScrollSettleTimer);
		}
		this._embeddedChildScrollSettleTimer = window.setTimeout(() =>
		{
			this._embeddedChildScrollSettleTimer = null;
			if(this.isConnected)
			{
				this._notifyEmbeddedChildGridsOfParentScroll(scrollport);
			}
		}, Et2Datagrid._embeddedScrollSettleDelayMs);
		if(this._embeddedChildScrollSyncFrame !== null)
		{
			return;
		}
		this._embeddedChildScrollSyncFrame = requestAnimationFrame(() =>
		{
			this._embeddedChildScrollSyncFrame = null;
			this._notifyEmbeddedChildGridsOfParentScroll(scrollport);
		});
	}

	/**
	 * Re-sync this embedded grid after data for the current parent-scroll range
	 * arrives. Without this, a fetched later page can remain invisible until the
	 * next user scroll event.
	 */
	private _scheduleEmbeddedSelfScrollSync(force : boolean = false)
	{
		if(!this.embeddedVirtualized || this._embeddedSelfScrollSyncFrame !== null)
		{
			return;
		}
		if(!force && !this._hasRenderedMaterializedPlaceholder())
		{
			return;
		}
		this._embeddedSelfScrollSyncFrame = requestAnimationFrame(() =>
		{
			this._embeddedSelfScrollSyncFrame = null;
			const scrollport = this._scrollportForEmbeddedSelf();
			if(scrollport)
			{
				this._handleEmbeddedParentScroll(scrollport);
			}
		});
	}

	/**
	 * Return true only when a currently rendered placeholder now has backing row
	 * data. This keeps post-fetch self-sync bounded to placeholder replacement
	 * and prevents recursive fetch/layout cascades.
	 */
	private _hasRenderedMaterializedPlaceholder() : boolean
	{
		for(const placeholder of Array.from(this._rowsBody?.querySelectorAll("[data-et2dg-placeholder][data-row-index]") || []) as HTMLElement[])
		{
			const rowIndex = parseInt(placeholder.getAttribute("data-row-index") || "-1", 10);
			if(rowIndex >= 0 && !!this._rowsByIndex[rowIndex])
			{
				return true;
			}
		}
		return false;
	}

	/**
	 * Check whether a fetched absolute row range intersects this embedded grid's
	 * current parent-scroll viewport.
	 */
	private _embeddedFetchedRangeOverlapsViewport(start : number, requestedCount : number) : boolean
	{
		if(!this.embeddedVirtualized || requestedCount <= 0)
		{
			return false;
		}
		const scrollport = this._scrollportForEmbeddedSelf();
		const rowsBody = this._rowsBody;
		if(!scrollport || !rowsBody)
		{
			return false;
		}
		const rowHeight = Math.max(this.rowHeightEstimatePx, this._embeddedVirtualizedMeasuredRowHeightPx || 0, 1);
		const viewportTop = this._embeddedParentScrollOffsetTop !== null
		                    ? Math.max(0, scrollport.scrollTop - this._embeddedParentScrollOffsetTop)
		                    : rowsBody.scrollTop;
		const firstVisible = Math.max(0, Math.floor(viewportTop / rowHeight) - this.pageSize);
		const lastVisible = Math.ceil((viewportTop + scrollport.clientHeight) / rowHeight) + this.pageSize;
		const requestEnd = start + requestedCount;
		return start < lastVisible && requestEnd > firstVisible;
	}

	/**
	 * Embedded row grids are driven by an ancestor scrollport. Queue provider
	 * chunks from that shared scroll position directly, so loading does not
	 * depend on the virtualizer first stamping placeholder rows for the range.
	 */
	private _requestEmbeddedVisibleChunks(scrollport : HTMLElement)
	{
		if(!this.embeddedVirtualized || !this.dataProvider || this._isTileView())
		{
			return;
		}
		const rowCount = this._virtualRowCount();
		if(rowCount <= 0)
		{
			return;
		}
		const rowHeight = Math.max(this.rowHeightEstimatePx, this._embeddedVirtualizedMeasuredRowHeightPx || 0, 1);
		const localScrollTop = this._embeddedParentScrollOffsetTop !== null
		                       ? Math.max(0, scrollport.scrollTop - this._embeddedParentScrollOffsetTop)
		                       : (this._rowsBody?.scrollTop || 0);
		const firstVisible = Math.max(0, Math.floor(localScrollTop / rowHeight));
		const lastVisible = Math.min(rowCount - 1, Math.ceil((localScrollTop + scrollport.clientHeight) / rowHeight));
		this._requestChunkForRowIndex(firstVisible);
		this._requestChunkForRowIndex(lastVisible);
	}

	/**
	 * Embedded row grids use the ancestor scrollport. On ancestor scroll, fetch
	 * the visible chunks and reflow this grid's virtualizer against that same
	 * scrollport; never mutate the child tbody's own scroll position.
	 */
	private _handleEmbeddedParentScroll(scrollport : HTMLElement)
	{
		if(!this.isConnected)
		{
			return;
		}
		if(this._embeddedParentScrollOffsetTop === null)
		{
			this._syncEmbeddedParentScrollOffset(scrollport);
		}
		this._syncEmbeddedVirtualizerScrollport(scrollport);
		this._requestEmbeddedVisibleChunks(scrollport);
		const virtualizer = this._virtualize as any;
		if(typeof virtualizer?._updateLayout === "function")
		{
			virtualizer._updateLayout();
		}
		else if(typeof virtualizer?._handleScrollEvent === "function")
		{
			virtualizer._handleScrollEvent();
		}
		this._notifyEmbeddedChildGridsOfParentScroll(scrollport);
	}

	/**
	 * The virtualizer may write tbody height after Lit's `updated()` callback.
	 * Re-check on the next animation frame so the host and exposed CSS variable
	 * follow the final row layout instead of an early estimate.
	 */
	_scheduleEmbeddedVirtualizedHeightSync = () =>
	{
		if(this._rowRenderer.hasPendingWork)
		{
			this._embeddedVirtualizedHeightSyncPendingAfterRowUpgrade = true;
			return;
		}
		const fullRenderHeight = this._embeddedFullRenderContentHeight();
		this._embeddedVirtualizedHeightSyncPassesRemaining = Math.max(
			this._embeddedVirtualizedHeightSyncPassesRemaining,
			fullRenderHeight > 0 ? 1 : 3
		);
		if(this._embeddedVirtualizedHeightFrame !== null)
		{
			return;
		}
		this._embeddedVirtualizedHeightFrame = requestAnimationFrame(() => this._runEmbeddedVirtualizedHeightSyncPass());
	};

	/**
	 * Run a bounded settle pass for embedded height. Nested row widgets can
	 * upgrade over consecutive frames, so one post-update measurement is not
	 * enough to keep parent reservations accurate.
	 */
	private _runEmbeddedVirtualizedHeightSyncPass()
	{
		this._embeddedVirtualizedHeightFrame = null;
		if(!this.embeddedVirtualized)
		{
			this._embeddedVirtualizedHeightSyncPassesRemaining = 0;
			return;
		}
		this._embeddedVirtualizedMeasuredRowHeightPx = this._measureEmbeddedVirtualizedRowHeight();
		const height = this._embeddedVirtualizedContentHeight();
		if(height && this._embeddedVirtualizedHostHeight !== height)
		{
			this._applyEmbeddedVirtualizedHostHeight(height);
		}
		this._embeddedVirtualizedHeightSyncPassesRemaining--;
		if(this._embeddedVirtualizedHeightSyncPassesRemaining > 0)
		{
			this._embeddedVirtualizedHeightFrame = requestAnimationFrame(() => this._runEmbeddedVirtualizedHeightSyncPass());
		}
	}

	/**
	 * Apply the embedded host height and ask the parent virtualizer to remeasure
	 * the expanded row that contains this child grid.
	 */
	private _applyEmbeddedVirtualizedHostHeight(height : string)
	{
		if(this._embeddedVirtualizedHostHeight === height && this.style.height === height)
		{
			return;
		}
		this.style.height = height;
		this._embeddedVirtualizedHostHeight = height;
		this.shadowRoot?.querySelector<HTMLElement>(".dg-root")?.style.setProperty("--embedded-virtualized-height", height);
		this._notifyParentVirtualizerOfEmbeddedHeightChange(height);
	}

	/**
	 * Dispatch a composed event so the direct parent grid can remeasure the
	 * expanded row that hosts this embedded grid.
	 */
	private _notifyParentVirtualizerOfEmbeddedHeightChange(height : string)
	{
		this.dispatchEvent(new CustomEvent("et2-embedded-height", {
			bubbles: true,
			composed: true,
			detail: {
				height: parseFloat(height) || 0
			}
		}));
	}

	/**
	 * Handle height changes from a direct embedded child grid only. Descendant
	 * events are ignored here and handled by their nearest parent grid.
	 */
	private _handleEmbeddedHeightEvent = (event : CustomEvent<{ height? : number }>) =>
	{
		const childGrid = event.composedPath?.()[0] as EventTarget | null;
		if(!(childGrid instanceof Et2Datagrid) || childGrid === this)
		{
			return;
		}
		// Establish that this really is our direct child before touching it or the
		// event. The event is composed and bubbles, so a descendant's report passes
		// through here too; forcing our pitch onto a grandchild would overwrite the
		// pitch its own parent gave it.
		if(!this._expandedRowForDirectChildGrid(childGrid))
		{
			return;
		}
		// Ours to handle, so it stops here whatever we conclude about the height -
		// otherwise an ancestor picks it up and treats our child as its own.
		event.stopPropagation();
		// The parent pitch is authoritative once it has settled. Lock the child
		// before its reported total is converted into an expanded-row height.
		childGrid.setRowHeightEstimate(this.rowHeightEstimatePx, childGrid.embeddedVirtualized);
		// The child emits this after applying the same value to its host, so it is
		// the authoritative reservation for this event. Observer/deferred paths
		// still derive height from the child when no event value is available.
		const reportedHeight = Number(event.detail?.height);
		this._remeasureDirectEmbeddedChildGrid(
			childGrid,
			false,
			Number.isFinite(reportedHeight) && reportedHeight > 0 ? reportedHeight : undefined
		);
		// Unconditional, and deliberately not gated on the remeasure above reporting a
		// change. That reports whether *this child's* height moved, but our own
		// reserved height covers our rows plus every branch we host, so it is stale as
		// soon as a descendant grew - even when this child's own number is unchanged
		// because it had already applied it. Skipping the recompute here is what left a
		// middle grid reporting its pre-expansion height to its parent indefinitely.
		if(this.embeddedVirtualized)
		{
			this._scheduleEmbeddedVirtualizedHeightSync();
		}
	};

	/**
	 * The expanded row hosting `childGrid`, but only when this grid is its *direct*
	 * parent - the row has to belong to this grid's own shadow root. A deeper
	 * descendant's row belongs to some intermediate grid's root instead, and is that
	 * grid's business, not ours.
	 */
	private _expandedRowForDirectChildGrid(childGrid : Et2Datagrid) : HTMLElement | null
	{
		const expandedRow = childGrid.closest("tr[data-dg-expanded-row]") as HTMLElement | null;
		return expandedRow && expandedRow.getRootNode() === this.shadowRoot ? expandedRow : null;
	}

	/**
	 * Remeasure the expanded row containing one direct child grid.
	 *
	 * @lit-labs/virtualizer has no public "remeasure this child" API for the
	 * virtualize() directive. Keep the private `_childrenSizeChanged` call
	 * contained here so the rest of the recursive height flow uses DOM events.
	 */
	private _remeasureDirectEmbeddedChildGrid(
		childGrid : Et2Datagrid,
		forceVirtualizerRemeasure : boolean = false,
		reportedHeight? : number
	) : boolean
	{
		const expandedRow = this._expandedRowForDirectChildGrid(childGrid);
		if(!expandedRow)
		{
			return false;
		}
		const heightChanged = this._syncExpandedRowHeightFromChildGrid(expandedRow, childGrid, reportedHeight);
		if(!heightChanged && !forceVirtualizerRemeasure)
		{
			return false;
		}
		const virtualizer = this._virtualize as any;
		if(!virtualizer || typeof virtualizer._childrenSizeChanged !== "function")
		{
			if(this.embeddedVirtualized)
			{
				this._scheduleEmbeddedVirtualizedHeightSync();
			}
			return true;
		}
		if(!forceVirtualizerRemeasure && this._isBodyScrollActive())
		{
			this._deferEmbeddedChildGridRemeasure(childGrid);
			return true;
		}
		virtualizer._childrenSizeChanged([{
			target: expandedRow,
			contentRect: {
				...expandedRow.getBoundingClientRect(),
				height: parseFloat(expandedRow.style.height || expandedRow.style.minHeight || "") || expandedRow.getBoundingClientRect().height
			}
		}]);
		this._remeasuredEmbeddedChildGridsThisFrame.add(childGrid);
		requestAnimationFrame(() =>
		{
			this._remeasuredEmbeddedChildGridsThisFrame.delete(childGrid);
		});
		return true;
	}

	/**
	 * Make the expanded-row host contribute the embedded child's full reserved
	 * height to parent virtualizer measurement. Grid/table layout can otherwise
	 * measure only the rendered child-row stack while the child host itself has a
	 * much larger virtualized height.
	 */
	private _syncExpandedRowHeightFromChildGrid(
		expandedRow : HTMLElement,
		childGrid : Et2Datagrid,
		reportedHeight? : number
	) : boolean
	{
		// Once the parent pitch and child total are known, branch height is pure
		// data: it must never depend on which child rows happen to be realized at
		// the current scroll position.
		const childHeight = reportedHeight ?? (childGrid._usesFixedVirtualizerRowHeight() &&
		                                    childGrid.embeddedVirtualized &&
		                                    childGrid.total !== null
			? childGrid._fixedVirtualItemsHeight()
			: Math.ceil(
				childGrid._embeddedFullRenderContentHeight() ||
				parseFloat(childGrid.style.height || "") ||
				childGrid.getBoundingClientRect().height ||
				0
			));
		if(childHeight <= 0)
		{
			return false;
		}
		const value = `${childHeight}px`;
		const parentRowId = expandedRow.getAttribute("data-parent-row-id") || "";
		const syncedHeight = parseFloat(expandedRow.getAttribute("data-dg-synced-child-height") || "") || 0;
		if(Math.abs(syncedHeight - childHeight) <= 1)
		{
			return false;
		}
		if(parentRowId)
		{
			this._expandedRowHeightByParentRowId.set(parentRowId, childHeight);
			this._syncExpandedVirtualItemHeight(parentRowId, childHeight);
		}
		expandedRow.setAttribute("data-dg-synced-child-height", String(childHeight));
		expandedRow.style.height = value;
		expandedRow.style.minHeight = value;
		const expandedCell = expandedRow.querySelector<HTMLElement>(".dg-expanded-cell");
		const expandedContent = expandedRow.querySelector<HTMLElement>(".dg-expanded-content");
		expandedCell?.style.setProperty("height", value);
		expandedCell?.style.setProperty("min-height", value);
		expandedContent?.style.setProperty("height", value);
		expandedContent?.style.setProperty("min-height", value);
		this._syncRowsMinHeightForExpandedRow();
		return true;
	}

	private _syncExpandedVirtualItemHeight(parentRowId : string, height : number)
	{
		const virtualItemIndex = this._getVirtualItems(this._virtualRowCount()).findIndex((item) =>
			typeof item !== "number" && item.type === "expanded" && item.parentRowId === parentRowId
		);
		if(virtualItemIndex < 0)
		{
			return;
		}
		this._expandedVirtualItemHeights.set(virtualItemIndex, height);
		const layout = this._virtualize?._layout;
		if(layout instanceof Et2DatagridSparseFlowLayout)
		{
			layout.notifyExpandedItemHeightChanged();
		}
	}

	/**
	 * Resolve the full normal-flow embedded content height. Used while embedded
	 * self-virtualization is disabled so the parent reserves the child rows plus
	 * spacer ranges instead of the child's currently painted bounding box.
	 */
	private _embeddedFullRenderContentHeight() : number
	{
		if(!this.embeddedVirtualized || this._isTileView())
		{
			return 0;
		}
		const rowsBody = this._rowsBody as HTMLElement | null;
		const styleHeight = parseFloat(rowsBody?.style.height || rowsBody?.style.minHeight || "") || 0;
		const rowHeight = Math.max(this.rowHeightEstimatePx, this._embeddedVirtualizedMeasuredRowHeightPx || 0, 1);
		if(this.total !== null && (this._usesFixedVirtualizerRowHeight() || this._expandedRowHeightByParentRowId.size > 0))
		{
			return this._fixedVirtualItemsHeight();
		}
		const rowSlots = this.total !== null ? Math.max(0, this.total) : this._virtualRowCount();
		const baseRowsHeight = rowSlots * rowHeight;
		const reservedRowsHeight = Math.max(
			baseRowsHeight,
			this._cachedExpandedRowsMinHeightFloor(baseRowsHeight)
		);
		return Math.ceil(this.total !== null ? reservedRowsHeight : Math.max(styleHeight, reservedRowsHeight));
	}

	/**
	 * Keep the parent virtualizer host tall enough for a large embedded branch
	 * even if the virtualizer rewrites its own explicit height during relayout.
	 */
	private _syncRowsMinHeightForExpandedRow()
	{
		const rowsBody = this._rowsBody;
		if(!rowsBody)
		{
			return;
		}
		// Computed from data only - row count x pitch plus each open branch's measured
		// extra. Deliberately not seeded from #rows' current height/min-height as it
		// used to be: that property is written by the virtualizer too, so reading it
		// back both made the result depend on write order and double-counted the branch
		// (measured 1916px where the true extent was 1628px).
		const requiredHeight = Math.ceil(
			this._cachedExpandedRowsMinHeightFloor(this._virtualRowCount() * this.rowHeightEstimatePx)
		);
		if(!this.embeddedVirtualized)
		{
			// Published as state and bound onto the <table> in render(). The old code
			// wrote it onto #rows.style.min-height - the one property @lit-labs/virtualizer
			// also owns, and the virtualizer counts an expanded row as a single ordinary
			// item, so whichever wrote last decided the scroll extent. Observed
			// oscillating 658 -> 917 -> 695 -> 1916 -> 1657 across one expansion, and
			// landing low often enough to leave filemanager with no scrollbar and rows
			// drawn over each other. The table is in flow, is not sized by the
			// virtualizer, and has no other writer, so the scrollport extent becomes
			// max(natural table height, this floor) with one owner for each term.
			if(this._expandedBranchReservePx !== requiredHeight)
			{
				this._expandedBranchReservePx = requiredHeight;
			}
			return;
		}
		// An embedded grid's extent is dictated by the host height its parent applies
		// (see _embeddedVirtualizedContentHeight(), which already includes this same
		// branch floor), so it keeps the existing floor write rather than growing
		// itself - a floor of its own would fight that height and add an inner
		// scrollbar.
		const currentMinHeight = parseFloat(rowsBody.style.minHeight || "") || 0;
		if(requiredHeight > currentMinHeight)
		{
			rowsBody.style.minHeight = `${requiredHeight}px`;
		}
	}

	/** Scroll extent an open branch needs, as a floor for the row table. */
	private _expandedBranchTableStyles() : Record<string, string | undefined>
	{
		return {
			minHeight: !this.embeddedVirtualized && !this._printRows && this._expandedBranchReservePx > 0
					   ? `${this._expandedBranchReservePx}px`
					   : undefined
		};
	}

	/**
	 * Restore scrollTop after Lit virtualizer has had a chance to settle layout.
	 */
	private _restoreBodyScrollTopAfterLayout(
		scrollTop : number | null,
		scrollVersion : number = this._bodyScrollVersion
	)
	{
		if(scrollTop === null)
		{
			return;
		}
		requestAnimationFrame(() =>
		{
			requestAnimationFrame(() =>
			{
				const body = this._body;
				if(this._bodyScrollVersion !== scrollVersion)
				{
					return;
				}
				if(body && body.scrollTop > scrollTop + 1)
				{
					return;
				}
				if(body && Math.abs(body.scrollTop - scrollTop) > 1)
				{
					body.scrollTop = scrollTop;
				}
			});
		});
	}

	/**
	 * Read the virtualizer-owned tbody height when it has written a concrete pixel value.
	 */
	private _embeddedVirtualizedVirtualizerHeight() : string | null
	{
		const rowsBody = this._rowsBody as HTMLElement | null;
		const height = rowsBody?.style.height || rowsBody?.style.minHeight || "";
		return /^\d+(\.\d+)?px$/.test(height) && parseFloat(height) > 0 ? height : null;
	}

	/**
	 * Resolve the post-load embedded height. The virtualizer spacer is the base,
	 * but the measured row stack wins when multi-line rows exceed the estimate.
	 * When correcting upward, update tbody too so all height owners agree.
	 */
	private _embeddedVirtualizedContentHeight() : string | null
	{
		const rowsBody = this._rowsBody as HTMLElement | null;
		const fullRenderHeight = this._embeddedFullRenderContentHeight();
		if(fullRenderHeight > 0)
		{
			const value = `${Math.ceil(fullRenderHeight)}px`;
			if(rowsBody)
			{
				if(rowsBody.style.height !== value)
				{
					rowsBody.style.height = value;
				}
				if(rowsBody.style.minHeight !== value)
				{
					rowsBody.style.minHeight = value;
				}
			}
			return value;
		}
		const virtualizerHeight = this._embeddedVirtualizedVirtualizerHeight();
		const renderedRowsHeight = this._embeddedVirtualizedRenderedRowsHeight();
		const rowHeight = Math.max(
			this._embeddedVirtualizedMeasuredRowHeightPx || 0,
			this.rowHeightEstimatePx
		);
		const reservedRowsHeight = this._virtualRowCount() * rowHeight;
		const virtualizerHeightPx = virtualizerHeight ? parseFloat(virtualizerHeight) : 0;
		const canShrinkStaleVirtualizerHeight = this.total !== null && this.rows.length >= this.total;
		const effectiveVirtualizerHeight = canShrinkStaleVirtualizerHeight && reservedRowsHeight > 0
		                                  ? Math.min(virtualizerHeightPx, reservedRowsHeight)
		                                  : virtualizerHeightPx;
		const baseHeight = Math.max(
			effectiveVirtualizerHeight,
			reservedRowsHeight || 0
		);
		const height = Math.max(
			effectiveVirtualizerHeight,
			renderedRowsHeight || 0,
			reservedRowsHeight || 0,
			this._cachedExpandedRowsMinHeightFloor(baseHeight)
		);
		if(!height)
		{
			return null;
		}
		const value = `${Math.ceil(height)}px`;
		if(rowsBody && Math.abs(height - virtualizerHeightPx) > 1)
		{
			rowsBody.style.height = value;
		}
		return value;
	}

	/**
	 * Calculate the actual rendered row stack height. This can exceed the
	 * virtualizer spacer when rows contain multi-line content, so embedded grids
	 * use it to correct the reserved height and prevent clipping.
	 */
	private _embeddedVirtualizedRenderedRowsHeight() : number | null
	{
		const rowsBody = this._rowsBody as HTMLElement | null;
		if(!rowsBody)
		{
			return null;
		}
		const rows = this._embeddedVirtualizedRenderedRows();
		if(!rows.length)
		{
			return null;
		}
		const bodyRect = rowsBody.getBoundingClientRect();
		const rowBounds = rows
			.map((row) => row.getBoundingClientRect())
			.filter((rect) => Number.isFinite(rect.top) && Number.isFinite(rect.bottom) && rect.height > 0);
		if(!rowBounds.length)
		{
			return null;
		}
		const top = Math.min(...rowBounds.map((rect) => rect.top));
		const bottom = Math.max(...rowBounds.map((rect) => rect.bottom));
		return Math.ceil(bottom - Math.min(top, bodyRect.top));
	}

	/**
	 * Return realized data rows that contribute to embedded grid height.
	 */
	private _embeddedVirtualizedRenderedRows() : HTMLElement[]
	{
		const rowsBody = this._rowsBody as HTMLElement | null;
		if(this._isTileView())
		{
			return this._renderedDataRowElements(rowsBody);
		}
		return Array.from(rowsBody?.querySelectorAll(":scope > tr[data-row-id]:not([data-et2dg-placeholder])") || []) as HTMLElement[];
	}

	/**
	 * Measure currently realized rows into the per-row sample map and return the
	 * running average, without committing it as the row height.
	 *
	 * Split out from _updateMeasuredAverageRowHeight() so the settle pass can check
	 * whether row heights have stopped moving *before* anything acts on a value -
	 * for an embedded grid the commit half latches a fixed pitch that can never be
	 * revised, so it must not run on rows that are still growing. Returns null when
	 * there is nothing to measure, or when the height is already fixed and further
	 * sampling would be pointless.
	 */
	_sampleRenderedRowHeightAverage() : number | null
	{
		if(this._rowHeightLocked || this._usesFixedVirtualizerRowHeight())
		{
			return null;
		}
		for(const row of this._measurableRenderedRows())
		{
			const rowId = row.getAttribute("data-row-id") || "";
			const height = Math.ceil(row.getBoundingClientRect().height);
			if(rowId && Number.isFinite(height) && height > 0)
			{
				this._measuredRowHeightByRowId.set(rowId, height);
			}
		}
		if(!this._measuredRowHeightByRowId.size)
		{
			return null;
		}
		const heights = Array.from(this._measuredRowHeightByRowId.values());
		return Math.ceil(heights.reduce((sum, height) => sum + height, 0) / heights.length);
	}

	/**
	 * Re-verify row height with the browser's own change detection instead of
	 * a fixed frame count, after the settle loop
	 * (Et2DatagridRowRenderer.scheduleRowsUpgradedSettle()) has already
	 * committed one - that loop's 2-consecutive-frame-pair convergence check
	 * can commit on a row that reads stable for those two samples but hasn't
	 * actually finished growing (eg. a further reflow after widget
	 * attachment, font metrics resolving late) - live-observed on timesheet:
	 * `_hasMeasuredRowHeightSinceReload` true, `_rowHeightPx` stuck at the
	 * 44px default, true value 33px reached only after settle had already
	 * concluded.
	 *
	 * Watching for a *later* resize alone isn't enough to fix
	 * `_requestChunkForRowIndex()`'s deferral guard, though: that guard's
	 * existing one-shot `_hasMeasuredRowHeightSinceReload` flag flips true as
	 * soon as the (possibly still-wrong) settle commits, synchronously in
	 * the same render pass - well before any ResizeObserver callback could
	 * possibly fire (those are always deferred past the current
	 * layout/paint). So a wrong decision can already be made and dispatched
	 * before this observer ever gets a chance to correct the stored value.
	 * `_markRowHeightUnstable()` provides the actual fix that guard needs: a
	 * separate, debounced `_rowHeightStableSinceReload` flag that only
	 * becomes true after a real quiet *period* (no resize for
	 * ROW_HEIGHT_STABLE_DEBOUNCE_MS) rather than a single matching sample -
	 * genuine quiescence, not a coincidence of timing.
	 *
	 * Re-observes the current row set every time a settle completes, since
	 * the previously-observed rows may have been replaced (new page,
	 * different rows recycled into the same DOM nodes).
	 */
	_observeRowHeightStability() : void
	{
		// Print rows are not virtualized and their height is not an estimate for anything
		if(this._printRows)
		{
			return;
		}
		if(this._rowHeightLocked || this._usesFixedVirtualizerRowHeight())
		{
			this._rowHeightResizeObserver?.disconnect();
			if(this._rowHeightStableTimer !== null)
			{
				window.clearTimeout(this._rowHeightStableTimer);
				this._rowHeightStableTimer = null;
			}
			return;
		}
		if(!this._isRendered())
		{
			// Nothing about a grid that isn't being rendered can be measured, so re-arming
			// here would only ask the browser to tell us again that its rows are 0px tall.
			// It would also spin: re-observing delivers one callback per row immediately,
			// which marks the height unstable, which re-renders, which lands back here -
			// a cycle that only ends when a real measurement settles it, and none can
			// arrive while hidden. Leave the existing observation in place instead: the
			// rows are still there (see _guardVirtualizerLayoutWhileHidden()), so growing
			// back to their real height on the way in is itself the resize that restarts
			// this.
			return;
		}
		const measurable = this._measurableRenderedRows();
		if(measurable.length === 0)
		{
			// Nothing measurable right now - eg. the virtualizer's visible range has
			// moved past the rows a caller upgraded moments ago, before this could be
			// called for them (upgradeRenderedRows() -> processRowUpgradeQueue() calls
			// this as soon as a batch finishes, but the settle loop also calls it once
			// convergence completes, which can run after that range has moved on).
			// Leave whatever is currently observed alone rather than tearing it down for
			// nothing: a real, already-armed observation is strictly more useful than an
			// empty one, and the next genuinely measurable batch will re-arm this anyway.
			return;
		}
		if(!this._rowHeightResizeObserver)
		{
			this._rowHeightResizeObserver = new ResizeObserver(() => this._markRowHeightUnstable());
		}
		else
		{
			this._rowHeightResizeObserver.disconnect();
		}
		for(const row of measurable)
		{
			this._rowHeightResizeObserver.observe(row);
		}
		// observe() itself delivers one initial callback per newly-observed
		// element (per the ResizeObserver spec), so the debounce below always
		// (re)starts from here too - nothing extra to kick off manually.
	}

	/**
	 * Mark row height as not-yet-confirmed-stable and (re)start a short
	 * debounce: only once this fires *without* another resize in the
	 * meantime does `_rowHeightStableSinceReload` flip true and
	 * `_requestChunkForRowIndex()`'s deferral lift. A one-shot "has it been
	 * measured at least once" flag isn't enough here - see
	 * `_observeRowHeightStability()`'s docblock - genuine quiescence needs a
	 * quiet *period*, not a single sample.
	 */
	private _markRowHeightUnstable() : void
	{
		this._rowHeightStableSinceReload = false;
		if(this._rowHeightStableTimer !== null)
		{
			window.clearTimeout(this._rowHeightStableTimer);
		}
		this._rowHeightStableTimer = window.setTimeout(() =>
		{
			this._rowHeightStableTimer = null;
			this._rowHeightStableSinceReload = true;
			this._updateMeasuredAverageRowHeight();
			// Re-render only if this debounce actually blocked a chunk request, which
			// _requestChunkForRowIndex() relies on being retried once the guess is
			// corrected. Doing it unconditionally re-rendered the rows every time,
			// _observeRowHeightStability() re-observed them, and observe() delivers an
			// immediate callback per newly observed element (per spec) - which lands back
			// in _markRowHeightUnstable() through the ResizeObserver and re-arms this
			// debounce. Nothing in that path compared the new measurement against the old,
			// so a settled grid re-rendered every ROW_HEIGHT_STABLE_DEBOUNCE_MS forever
			// with no user input: seen live as a saturated core on an idle tab, pinned by
			// Et2Datagrid.idleSettle.test.ts. _updateMeasuredAverageRowHeight() still asks
			// for its own update whenever the measurement genuinely changed anything.
			if(this._chunkDeferredForRowHeight)
			{
				this._chunkDeferredForRowHeight = false;
				this.requestUpdate();
			}
		}, Et2Datagrid.ROW_HEIGHT_STABLE_DEBOUNCE_MS);
	}

	/**
	 * Update sampled row-height average from the currently realized, upgraded
	 * data rows. Samples are retained by row id so scrolling through mixed-height
	 * rows converges instead of replacing the estimate with only the current
	 * viewport slice.
	 *
	 * This is the committing half: it applies the measurement as the row height and,
	 * for an embedded grid, latches that pitch permanently. Call it only once row
	 * heights have stopped changing - see _sampleRenderedRowHeightAverage() and
	 * Et2DatagridRowRenderer.scheduleRowsUpgradedSettle().
	 */
	_updateMeasuredAverageRowHeight() : number | null
	{
		if(this._rowHeightLocked)
		{
			return this._rowHeightPx;
		}
		if(this._usesFixedVirtualizerRowHeight())
		{
			return this._rowHeightPx;
		}
		const average = this._sampleRenderedRowHeightAverage();
		if(average === null)
		{
			// Nothing is currently rendered/measurable. That is only safe to treat as
			// vacuously stable when real row data already exists for this query but simply
			// isn't in the measurable range right now - eg. an embedded grid's ancestor
			// scrolled it past the only rows that were ever upgraded, before either this
			// settled or a resize could be observed (see _observeRowHeightStability()).
			// There is no risk of committing on a row that is still growing when there is
			// no row at all to measure.
			//
			// It is NOT safe when this.rows is still empty: right after reload() calls
			// _clearRows(), a settle scheduled *before* that clear (its own 2-rAF chain
			// already in flight when the reload happened) can finish here with nothing to
			// sample simply because the fetch for the new query hasn't landed yet - not
			// because nothing will ever be measurable. Rushing _rowHeightStableSinceReload
			// true in that case defeats the deferral guard for real content that is
			// already on its way, live-observed to let a stale, too-large pre-fetch guess
			// through and re-trigger the exact spurious second-page request this
			// mechanism exists to prevent.
			if(this.rows.length > 0)
			{
				this._rowHeightStableSinceReload = true;
				if(this._rowHeightStableTimer !== null)
				{
					window.clearTimeout(this._rowHeightStableTimer);
					this._rowHeightStableTimer = null;
				}
			}
			return null;
		}
		// First real measurement for this query - see _requestChunkForRowIndex(), which
		// defers requesting any page beyond the first until this flips true, so the
		// virtualizer's range is computed from real row heights rather than the
		// pre-measurement 44px guess (which can be smaller or larger than reality
		// depending on the app/row content, and either way can misjudge how many rows
		// are actually needed to fill the viewport).
		const isFirstMeasurement = average > 0 && !this._hasMeasuredRowHeightSinceReload;
		if(average > 0)
		{
			this._hasMeasuredRowHeightSinceReload = true;
		}
		const shouldSettle = average > 0 && this.embeddedVirtualized;
		const rowHeightChanged = Math.abs(average - this._rowHeightPx) > 1;
		// The first upgraded batch establishes the fixed pitch for an expandable
		// grid. Afterwards widgets can be refreshed without asking Lit to recreate
		// the virtualizer range again: the pitch is already deterministic, and an
		// extra render can replace freshly realized rows after the upgrade observer
		// has run.
		const needsLayoutUpdate = rowHeightChanged || (shouldSettle && !this._rowHeightSettled);
		if(!this._rowHeightLocked && average > 0 && needsLayoutUpdate)
		{
			this._setRowHeight(average, "measured");
			this._syncEmbeddedChildGridRowHeightEstimates();
			// Changing to the sparse layout recreates Lit's virtualizer. Seed the
			// current tbody before that swap: an empty grid host otherwise clips its
			// own viewport to zero, clears its range, and can never render a row to
			// recover a height from.
			this._syncRowsMinHeight();
			this.requestUpdate();
			this._scheduleVirtualizerLayoutSync();
			if(this.embeddedVirtualized)
			{
				this._embeddedRowHeightSettled = true;
				this._scheduleEmbeddedVirtualizedHeightSync();
			}
		}
		else if(isFirstMeasurement)
		{
			// The guess turned out accurate enough that no layout change is needed, but
			// any row beyond the first page was deferred until this measurement (see
			// _requestChunkForRowIndex()) - force one more render pass so the
			// virtualizer re-evaluates those rows now that it's safe to fetch them.
			this.requestUpdate();
		}
		if(average > 0)
		{
			if(shouldSettle)
			{
				this._rowHeightSettled = true;
				this._embeddedRowHeightSettled = true;
				this._syncFixedRowHeightMode();
				this._scheduleSparseVirtualizerLayoutActivation();
				this._logExpansionRowHeightWarning();
			}
		}
		return average;
	}

	/**
	 * Return realized data rows that should contribute to row-height sampling.
	 */
	private _measurableRenderedRows() : HTMLElement[]
	{
		const rowsBody = this._rowsBody as HTMLElement | null;
		if(this._isTileView())
		{
			return this._renderedDataRowElements(rowsBody);
		}
		const candidates = Array.from(rowsBody?.querySelectorAll(":scope > tr[data-row-id]:not([data-et2dg-placeholder]):not(.dg-row-placeholder)") || []) as HTMLElement[];
		// A realized row (has a real data-row-id, isn't a placeholder) can still
		// be waiting in the row-upgrade queue - its cells may not hold their real
		// widget content yet, only whatever the row starts out as before
		// processRowUpgradeQueue() reaches it. Sampling that row's height reads
		// pre-hydration content, not the row's true rendered height - live
		// observed to converge the settle loop (two-consecutive-samples-agree)
		// on a value that later turns out wrong once the row actually upgrades,
		// permanently marking row-height "measured" for the reload/query the
		// wrong value came from (see _updateMeasuredAverageRowHeight()). Only
		// count a row once its own data-et2dg-upgraded-for attribute confirms
		// processRowUpgradeQueue() has actually run for it.
		return candidates.filter((row) =>
		{
			const rowId = row.getAttribute("data-row-id") || "";
			return !!rowId && row.getAttribute("data-et2dg-upgraded-for") === this._rowUpgradeSignature(rowId);
		});
	}

	/**
	 * Measure realized child rows so the loading fallback can reuse the sampled
	 * upgraded average row height.
	 */
	private _measureEmbeddedVirtualizedRowHeight() : number | null
	{
		if(this._rowHeightLocked || this._usesFixedVirtualizerRowHeight() || this._embeddedRowHeightSettled)
		{
			return this._rowHeightPx;
		}
		const sampledHeights = Array.from(this._measuredRowHeightByRowId.values()).filter((height) => Number.isFinite(height) && height > 0);
		if(sampledHeights.length)
		{
			return Math.ceil(sampledHeights.reduce((sum, height) => sum + height, 0) / sampledHeights.length);
		}
		const rows = this._measurableRenderedRows();
		const measuredHeights = rows
			.map((row) => Math.ceil(row.getBoundingClientRect().height))
			.filter((height) => Number.isFinite(height) && height > 0);
		if(!measuredHeights.length)
		{
			return null;
		}
		return Math.ceil(measuredHeights.reduce((sum, height) => sum + height, 0) / measuredHeights.length);
	}

	/**
	 * Resolve owning component prefix for generated preference keys.
	 */
	private _columnPreferenceOwnerPrefix() : string | null
	{
		const rootHost = (this.getRootNode() as ShadowRoot)?.host as HTMLElement | undefined;
		const ownerTag = String(rootHost?.localName || "").toLowerCase();
		if(ownerTag.startsWith("et2-") && ownerTag !== "et2-datagrid")
		{
			return ownerTag.replace(/^et2-/, "");
		}
		return null;
	}

	/**
	 * Resolve source row-template id used in generated preference keys.
	 */
	private _columnPreferenceTemplateId() : string | null
	{
		const fromTemplateData = String(this.templateData?.rowTemplateId || "").trim();
		if(fromTemplateData)
		{
			return fromTemplateData;
		}
		const fromTemplateXml = String(this.templateData?.rowTemplateXml?.getAttribute?.("id") || this.templateData?.rowTemplateXml?.id || "").trim();
		if(fromTemplateXml)
		{
			return fromTemplateXml;
		}
		const fromParentTemplate = String((this as any)._parent?.template || "").trim();
		return fromParentTemplate || null;
	}

	/**
	 * Resolve final preference key (custom override or generated default).
	 */
	private _columnPreferenceName() : string | null
	{
		const customKey = String(this.columnPreferenceName || "").trim();
		if(customKey)
		{
			return customKey;
		}
		const ownerPrefix = this._columnPreferenceOwnerPrefix();
		const rowTemplateId = this._columnPreferenceTemplateId();
		if(!ownerPrefix || !rowTemplateId)
		{
			return null;
		}
		return `${ownerPrefix}-${rowTemplateId}-prefs`;
	}

	/**
	 * Check whether column preference load/save should be skipped for this grid.
	 */
	private _isColumnPersistenceDisabled() : boolean
	{
		return this.noColumnPersistence || this.noVisibleHeader || !!this.templateData?.noHeader;
	}

	/**
	 * Apply columns provided by an external caller (Et2Nextmatch.setColumns()/
	 * set_columns(), e.g. favorites or app state restore).
	 *
	 * Marks the current columnPreferenceName key as already loaded so the
	 * willUpdate cycle this triggers doesn't immediately merge the persisted
	 * (or template-default) column state back over the caller's explicit
	 * selection - this path is an override, not a preference change, and
	 * must not read from or write to the stored preference.
	 */
	applyExternalColumns(columns : Et2DatagridColumn[])
	{
		this.columns = columns;
		this._loadedColumnPreferenceKey = this._columnPreferenceName();
	}

	/**
	 * Check whether interactive column resizing should be disabled for this grid.
	 */
	_isColumnResizeDisabled() : boolean
	{
		return this.noColumnResize || this.noVisibleHeader;
	}

	/**
	 * Apply persisted column state once per resolved key.
	 */
	private _loadColumnPreferencesIfNeeded()
	{
		if(this._isColumnPersistenceDisabled())
		{
			this._loadedColumnPreferenceKey = this._columnPreferenceName();
			return;
		}
		if(!this.columns?.length)
		{
			return;
		}
		const key = this._columnPreferenceName();
		const app = this.getInstanceManager?.()?.app || this.egw()?.app_name?.();
		if(!key || !app || this._loadedColumnPreferenceKey === key)
		{
			return;
		}
		let stored = null;
		try
		{
			stored = this.egw()?.preference?.(key, app);
		}
		catch(e)
		{
			this._loadedColumnPreferenceKey = key;
			return;
		}
		this._loadedColumnPreferenceKey = key;
		if(!stored)
		{
			// No preference saved under this key - fall through with empty
			// entries so the merge below resets columns to default visibility,
			// rather than inheriting `hidden` left over from a different key.
			stored = [];
		}
		if(typeof stored === "string")
		{
			try
			{
				stored = JSON.parse(stored);
			}
			catch(e)
			{
				return;
			}
		}
		const rawEntries = Array.isArray(stored?.columns) ? stored.columns : stored;
		const entries = Array.isArray(rawEntries)
			? rawEntries
			: rawEntries && typeof rawEntries === "object"
				? Object.keys(rawEntries)
					.sort((left, right) =>
					{
						const leftNum = Number(left);
						const rightNum = Number(right);
						if(Number.isFinite(leftNum) && Number.isFinite(rightNum))
						{
							return leftNum - rightNum;
						}
						return left.localeCompare(right);
					})
					.map((key) => rawEntries[key])
				: [];
		const orderByKey = new Map<string, number>();
		const byKey = new Map<string, { width? : string; hidden? : boolean; customFields? : string[] }>();
		const templateDefaultHiddenByKey = new Map<string, boolean>();
		for(const column of (this.templateData?.sourceColumns || this.templateData?.columns || this.columns || []))
		{
			templateDefaultHiddenByKey.set(String(column.key), !!column.hidden);
		}
		const normalizeVisibleCustomfields = (source : any) : string[] | undefined =>
		{
			if(Array.isArray(source))
			{
				return source
					.map((name) => String(name || "").trim())
					.filter(Boolean);
			}
			return undefined;
		};
		for(let i = 0; i < entries.length; i++)
		{
			const entry = entries[i];
			const keyValue = String(entry?.key || "");
			if(!keyValue)
			{
				continue;
			}
			orderByKey.set(keyValue, i);
			byKey.set(keyValue, {
				width: typeof entry?.width === "string" ? entry.width : undefined,
				hidden: typeof entry?.hidden === "boolean" ? entry.hidden : undefined,
				customFields: normalizeVisibleCustomfields(entry?.customFields)
			});
		}
		const nextColumns = [...this.columns].sort((left, right) =>
		{
			const leftIndex = orderByKey.get(String(left.key));
			const rightIndex = orderByKey.get(String(right.key));
			if(typeof leftIndex === "number" && typeof rightIndex === "number")
			{
				return leftIndex - rightIndex;
			}
			if(typeof leftIndex === "number")
			{
				return -1;
			}
			if(typeof rightIndex === "number")
			{
				return 1;
			}
			return 0;
		}).map((column) =>
		{
			const persisted = byKey.get(String(column.key));
			if(!persisted)
			{
				// Not mentioned by this preference - fall back to the template's
				// authored default rather than inheriting a `hidden` left over
				// from a previously loaded columnPreferenceName.
				const templateHidden = templateDefaultHiddenByKey.get(String(column.key)) ?? false;
				return column.hidden !== templateHidden ? {...column, hidden: templateHidden} : column;
			}
			const header = column.header as any;
			if(persisted.customFields)
			{
				this._applyCustomfieldPreferenceToHeader(header, persisted.customFields);
			}
			return {
				...column,
				width: persisted.width ?? column.width,
				hidden: typeof persisted.hidden === "boolean" ? persisted.hidden : column.hidden
			};
		});
		this.columns = nextColumns;
		this.dispatchEvent(new CustomEvent("et2-columns-changed", {
			detail: {columns: this.columns},
			bubbles: true,
			composed: true
		}));
	}

	private _applyCustomfieldPreferenceToHeader(
		header : any,
		customFields : string[]
	)
	{
		if(!header)
		{
			return;
		}
		if(typeof header.setCustomfieldVisibility === "function")
		{
			header.setCustomfieldVisibility(customFields.reduce((fields, name) =>
			{
				fields[name] = true;
				return fields;
			}, {} as Record<string, boolean>));
			return;
		}
		header.setAttribute?.("fields", customFields.join(","));
	}


	/**
	 * Current column state in the shape read back by `_loadColumnPreferencesIfNeeded()`,
	 * plus the preference key/app it belongs under. Shared by the regular per-user save
	 * (`_persistColumnPreferences()`) and the admin save-as-default/force/reset action
	 * (`_maybeSaveColumnSelectionAsAdminDefault()`) so both write the exact key/shape the
	 * loader actually reads - there is no other, legacy-compatible column format.
	 */
	private _columnPreferenceKeyValue() : { key : string, app : string, value : any[] } | null
	{
		if(this._isColumnPersistenceDisabled())
		{
			return null;
		}
		const key = this._columnPreferenceName();
		const app = this.getInstanceManager?.()?.app || this.egw()?.app_name?.();
		if(!key || !app)
		{
			return null;
		}
		const value = (this.columns || []).map((column) => ({
			key: String(column.key),
			width: typeof column.width === "string" ? column.width : undefined,
			hidden: !!column.hidden,
			/**
			 * Persist only selected customfield names for clarity and compactness.
			 */
			customFields: (() =>
			{
				const header = column.header as any;
				if(typeof header?.getCustomfieldVisibility !== "function")
				{
					return undefined;
				}
				const visibility = header.getCustomfieldVisibility();
				if(!visibility || typeof visibility !== "object")
				{
					return undefined;
				}
				return Object.keys(visibility).filter((name) => visibility[name] === true);
			})()
		}));
		return {key, app, value};
	}

	/**
	 * Persist current column state for later restore.
	 */
	_persistColumnPreferences()
	{
		const kv = this._columnPreferenceKeyValue();
		if(!kv)
		{
			return;
		}
		try
		{
			this.egw()?.set_preference?.(kv.app, kv.key, kv.value);
		}
		catch(e)
		{
		}
	}

	/**
	 * Request one page from provider and merge rows preserving uniqueness.
	 */
	private async _fetchPage(start : number, requestedCount : number = 0, requestKey : string = "")
	{
		if(!this.dataProvider)
		{
			if(requestKey)
			{
				this._requestQueue.forgetRequest(requestKey);
			}
			this._syncLoadingFromInFlight();
			return;
		}

		// Capture the query this request was issued for. A response that arrives after
		// the query has since changed (the user switched mail folders, or any other
		// filter change, while this fetch was still in flight) must be detected and
		// discarded here instead of being merged into what is by then a different
		// query's grid.
		const dispatchQuerySignature = this.dataProvider?.getQuerySignature?.() || "";
		let stale = false;
		let discarded = false;
		let fetchPromise : (Promise<Et2DatagridPageResult> & { abort? : () => void }) | undefined;

		try
		{
			fetchPromise = this.dataProvider.fetchPage(start, requestedCount || this.pageSize) as any;
			this._requestQueue.trackFetch(fetchPromise);

			const response = await fetchPromise;
			stale = (this.dataProvider?.getQuerySignature?.() || "") !== dispatchQuerySignature;
			if(stale)
			{
				console.warn("Stale fetch discarded",{fetched: dispatchQuerySignature, current: this.dataProvider?.getQuerySignature?.() || ""});
				return;
			}
			this.fetchFailed = false;
			this.fetchErrorMessage = "";
			this._hasFetchedOnce = true;
			if(this._isPageOutdatedByDelete(response) && this._retryDeleteRefill())
			{
				// Dropped, but still marked as fetched below: the retry forgets that
				// again when it is due, until then the page must not be requested
				return;
			}
			if(typeof response.total !== "undefined")
			{
				this.total = response.total ?? null;
			}

			for(let rowOffset = 0; rowOffset < (response.rows || []).length; rowOffset++)
			{
				const row = response.rows[rowOffset];
				// A row deleted client-side can still be in a page the server answered
				// before it processed that delete, once such pages are no longer dropped
				// (see _deleteRefillDeadline).
				if(this.displayedRowIds.has(row.id) || this._deletedRowIds.has(row.id))
				{
					continue;
				}
				this.displayedRowIds.add(row.id);
				const index = start + rowOffset;
				this._rowsByIndex[index] = this.dataProvider?.getRowData ? {id: row.id} : row;
			}
			this.rows = this._rowsByIndex.filter(Boolean) as Et2DatagridRow[];
			this._selection.addFetchedRows(start, (response.rows || []).length);
			this._retryDeleteRefillIfPageLeftGap(start, (response.rows || []).length);
		}
		catch(e)
		{
			if(fetchPromise && this._requestQueue.isTrackedFetch(fetchPromise))
			{
				this.fetchFailed = true;
				this._hasFetchedOnce = true;
				// Store message so state template can surface meaningful diagnostics.
				this.fetchErrorMessage = e?.message || "";
			}
			else
			{
				// Already removed by a deliberate "give up" (see Et2DatagridRequestQueue)
				// - discard silently.  Leave fetchFailed/fetchErrorMessage untouched, and
				// don't let requestKey be marked completed below, so this range is retried
				// whenever it's next requested.
				discarded = true;
			}
		}
		finally
		{
			if(fetchPromise)
			{
				this._requestQueue.untrackFetch(fetchPromise);
			}
			if(requestedCount > 0)
			{
				this._requestQueue.releasePlaceholder(requestedCount);
			}
			if(requestKey)
			{
				// A discarded stale/given-up response must NOT be marked completed - it
				// never contributed rows to the (now current) query, so a later request for
				// the same requestKey (e.g. switching back to this folder) must still fetch it.
				if(!this.fetchFailed && !stale && !discarded)
				{
					this._completedRequestKeys.add(requestKey);
				}
				this._requestQueue.forgetRequest(requestKey);
			}
			this._syncLoadingFromInFlight();
			if(this.fetchFailed)
			{
				this.dispatchEvent(new CustomEvent("et2-loading-error", {bubbles: true, composed: true}));
			}
			else if(!this.fetching)
			{
				this.dispatchEvent(new CustomEvent("et2-loading-done", {bubbles: true, composed: true}));
			}
			this._reconcileRowRenderState();
			// Not just for embedded grids - any fetch can shrink the row count.
			this._scheduleVirtualizerLayoutSync();
			if(this.embeddedVirtualized)
			{
				this._scheduleEmbeddedVirtualizedHeightSync();
				void this.updateComplete.then(() =>
				{
					if(this.isConnected)
					{
						this._scheduleEmbeddedSelfScrollSync(
							this._embeddedFetchedRangeOverlapsViewport(start, requestedCount)
						);
					}
				});
			}
		}
	}

	/**
	 * Whether the server answered this page before it processed a client-side delete,
	 * see _deleteRefillDeadline.
	 */
	private _isPageOutdatedByDelete(response : Et2DatagridPageResult) : boolean
	{
		if(Date.now() >= this._deleteRefillDeadline)
		{
			return false;
		}
		if(typeof response.total === "number" && this._deleteRefillOutdatedTotals.has(response.total))
		{
			return true;
		}
		return (response.rows || []).some((row) => this._deletedRowIds.has(row.id));
	}

	/**
	 * After a client-side delete, ask again for a page that was merged but left some of
	 * the indexes it has rows for empty - see _deleteRefillDeadline.
	 */
	private _retryDeleteRefillIfPageLeftGap(start : number, rowCount : number) : void
	{
		if(Date.now() >= this._deleteRefillDeadline)
		{
			return;
		}
		for(let index = start; index < start + rowCount; index++)
		{
			if(!this._rowsByIndex[index])
			{
				this._retryDeleteRefill();
				return;
			}
		}
	}

	/**
	 * Have the rows missing behind a client-side delete requested again, at once the
	 * first time and then with a growing delay - see _deleteRefillDeadline.
	 *
	 * @return false if no retry is waiting or was started, because the next one would be
	 * 	later than the retry window allows
	 */
	private _retryDeleteRefill() : boolean
	{
		if(this._deleteRefillTimer !== null)
		{
			return true;
		}
		const delay = this._deleteRefillAttempt === 0 ? 0 :
		              this._deleteRefillBackoffMs * 2 ** (this._deleteRefillAttempt - 1);
		if(Date.now() + delay > this._deleteRefillDeadline)
		{
			return false;
		}
		this._deleteRefillAttempt++;
		this._deleteRefillTimer = window.setTimeout(() =>
		{
			this._deleteRefillTimer = null;
			// Rows still missing are requested again as soon as they are next needed,
			// which for the ones on screen is the render requested here
			this._completedRequestKeys.clear();
			this.requestUpdate();
		}, delay);
		return true;
	}

	/**
	 * Stop treating pages as outdated by a client-side delete and stop retrying them,
	 * see _deleteRefillDeadline.
	 */
	private _abandonDeleteRefillRetry() : void
	{
		if(this._deleteRefillTimer !== null)
		{
			window.clearTimeout(this._deleteRefillTimer);
			this._deleteRefillTimer = null;
		}
		this._deleteRefillAttempt = 0;
		this._deleteRefillDeadline = 0;
		this._deleteRefillOutdatedTotals.clear();
	}

	/**
	 * Clear rendered rows and related in-memory row id tracking.
	 */
	private _clearRows()
	{
		this._abandonDeleteRefillRetry();
		this.rows = [];
		this._rowsByIndex = [];
		this._rowRenderVersionById.clear();
		this.displayedRowIds.clear();
		this._deletedRowIds.clear();
		this._completedRequestKeys.clear();
		this._expandedRowHeightByParentRowId.clear();
		this._expandedVirtualItemHeights.clear();
		this._expandedBranchReservePx = 0;
		this._virtualItems = [];
		this._virtualItemsSignature = "";
		this._measuredRowHeightByRowId.clear();
		this._rowHeightSettled = false;
		this._embeddedRowHeightSettled = false;
		this._hasMeasuredRowHeightSinceReload = false;
		this._rowHeightStableSinceReload = false;
		// A deferral recorded for the old result set says nothing about the new one.
		this._chunkDeferredForRowHeight = false;
		this._rowHeightResizeObserver?.disconnect();
		if(this._rowHeightStableTimer !== null)
		{
			window.clearTimeout(this._rowHeightStableTimer);
			this._rowHeightStableTimer = null;
		}
		this._sparseVirtualizerLayoutActive = false;
		if(this._deferredEmbeddedRemeasureTimer !== null)
		{
			clearTimeout(this._deferredEmbeddedRemeasureTimer);
			this._deferredEmbeddedRemeasureTimer = null;
		}
		this._deferredEmbeddedRemeasureChildGrids.clear();
		this._requestQueue.clear();
		this._clearRowUpgradeQueue();
		// Deliberately only armed here, not done here: the previous query's rows stay in
		// the DOM until its replacement arrives, and the virtualizer goes on measuring
		// them the whole time - live-observed refilling a cache cleared at this point
		// with 100 entries for a result that turned out to hold 2 rows.
		this._rowMetricsResetPending = true;
		// A new result set has its own end; whatever the reader had reached in the old
		// one says nothing about where they want to be in this one.
		this._bodyPinnedToEnd = false;
		this._bodyPinnedToEndRowCount = -1;
		this._bodyPinnedToEndScrollHeight = -1;
		// Safety net for _requestChunkForRowIndex()'s deferral: some paths never
		// drive a real row through _updateMeasuredAverageRowHeight() (a hidden grid,
		// zero matching rows, a data provider that skips the normal upgrade-queue
		// render path). Don't let those block chunk requests past the first page
		// forever - after a couple of frames (real measurement's normal timing, via
		// scheduleRowsUpgradedSettle()'s own 2-rAF chain, gets priority if it lands
		// first), fall back to treating the guess as good enough. Guarded by the
		// epoch so a fallback armed for an earlier reload can't fire after a newer
		// one has already cleared rows again.
		//
		// Deliberately does NOT also force _rowHeightStableSinceReload true here:
		// that flag has its own, longer fallback below
		// (ROW_HEIGHT_STABLE_FALLBACK_MS) rather than sharing this one. A normal
		// grid's settle process runs on this exact same ~2-rAF timescale, so
		// tying the stricter flag to this fast a fallback made it a coin flip
		// which one won - live-observed to let this fallback fire first and
		// permanently skip the real, debounced confirmation _rowHeightStableSinceReload
		// exists to provide, defeating its whole purpose.
		const epoch = ++this._rowsClearEpoch;
		requestAnimationFrame(() => requestAnimationFrame(() =>
		{
			if(epoch === this._rowsClearEpoch && !this._hasMeasuredRowHeightSinceReload)
			{
				this._hasMeasuredRowHeightSinceReload = true;
				this.requestUpdate();
			}
		}));
		// _rowHeightStableSinceReload's own, much longer fallback: only for the
		// genuine "this grid will never drive a real measurement" case (same
		// examples as above) - a real settle+debounce cycle normally resolves
		// in well under a second, so this is a last resort, not a race
		// participant.
		window.setTimeout(() =>
		{
			if(epoch === this._rowsClearEpoch && !this._rowHeightStableSinceReload)
			{
				this._rowHeightStableSinceReload = true;
				this.requestUpdate();
			}
		}, Et2Datagrid.ROW_HEIGHT_STABLE_FALLBACK_MS);
	}

	/**
	 * Keep loading flags consistent with in-flight request count.
	 */
	private _syncLoadingFromInFlight()
	{
		const hasInFlight = this._requestQueue.inFlightCount > 0;
		this.fetching = hasInFlight;
		this.loading = hasInFlight;
	}

	/**
	 * Debounce queued-request processing so fast scrolling can coalesce bursts.
	 */
	private _scheduleQueuedRequestProcessing()
	{
		this._requestQueue.scheduleProcessing((start, requestedCount, requestKey) => this._dispatchQueuedRequest(start, requestedCount, requestKey));
	}

	/**
	 * Dispatch all currently queued chunk requests in FIFO snapshot order, bypassing
	 * the debounce timer.
	 */
	private _processQueuedRequests()
	{
		this._requestQueue.flush((start, requestedCount, requestKey) => this._dispatchQueuedRequest(start, requestedCount, requestKey));
		this._reconcileRowRenderState();
	}

	private _dispatchQueuedRequest(start : number, requestedCount : number, requestKey : string)
	{
		this.fetching = true;
		this.loading = true;
		this.dispatchEvent(new CustomEvent("et2-loading-start", {bubbles: true, composed: true}));
		this._fetchPage(start, requestedCount, requestKey);
	}

	/**
	 * Check whether at least one row in a chunk has not been materialized yet.
	 */
	private _hasMissingRowsInChunk(start : number) : boolean
	{
		if(this.total === null)
		{
			return !this._rowsByIndex[start];
		}
		const end = Math.min(this.total, start + this.pageSize);
		for(let index = start; index < end; index++)
		{
			if(!this._rowsByIndex[index])
			{
				return true;
			}
		}
		return false;
	}

	/**
	 * Reconcile grid-level row render state with current data.
	 * Ensures an initial active row exists once rows are available, optionally
	 * scheduling a Lit render cycle when this runs outside the normal lifecycle.
	 */
	private _reconcileRowRenderState(requestRender : boolean = true)
	{
		this._pruneLoadedNonExpandableExpandedRows();
		if(this.autoActivateFirstRow && this.activeRowIndex < 0 && this.rows.length)
		{
			// Keep keyboard navigation usable as soon as first row appears.
			this.activeRowIndex = 0;
			this.activeRowId = this.rows[0].id;
			this.anchorRowIndex = 0;
		}
		if(requestRender)
		{
			this.requestUpdate();
		}
	}

	/**
	 * Collapse expanded rows that become non-expandable after refreshed data loads.
	 */
	private _pruneLoadedNonExpandableExpandedRows()
	{
		if(!this.expansionConfig)
		{
			return;
		}
		const expandedRowIds = this._expandedRowIds();
		if(!expandedRowIds.size)
		{
			return;
		}
		const nextExpandedRowIds = new Set(expandedRowIds);
		for(let rowIndex = 0; rowIndex < this._rowsByIndex.length; rowIndex++)
		{
			const row = this._rowsByIndex[rowIndex];
			if(!row)
			{
				continue;
			}
			const rowId = this._rowExpansionId(row);
			if(nextExpandedRowIds.has(rowId) && !this._isRowExpandable(row, rowIndex))
			{
				nextExpandedRowIds.delete(rowId);
			}
		}
		if(nextExpandedRowIds.size === expandedRowIds.size)
		{
			return;
		}
		for(const rowId of expandedRowIds)
		{
			if(!nextExpandedRowIds.has(rowId))
			{
				this._expandedRowHeightByParentRowId.delete(rowId);
			}
		}
		if(this.expansionConfig.onExpandedRowIdsChanged)
		{
			this.expansionConfig.onExpandedRowIdsChanged(nextExpandedRowIds);
		}
		else if(this.expansionConfig.expandedRowIds)
		{
			this.expansionConfig.expandedRowIds.clear();
			nextExpandedRowIds.forEach((id) => this.expansionConfig!.expandedRowIds!.add(id));
		}
		else
		{
			this._internalExpandedRowIds = nextExpandedRowIds;
		}
	}

	/**
	 * Determine initial row height from template hints (`height`, `min-height`, inline style).
	 */
	private _resolveTemplateRowHeightPx() : number | null
	{
		const template = this.templateData?.rowTemplate;
		const row = template?.content?.firstElementChild as HTMLElement | null;
		const candidate =
			row?.style?.height ||
			row?.style?.minHeight ||
			row?.getAttribute?.("height") ||
			row?.getAttribute?.("data-row-height") ||
			null;
		if(!candidate)
		{
			return null;
		}
		return this._lengthToPx(candidate);
	}

	private _resolveExternalCssRowHeightPx() : number | null
	{
		const candidate = this.style.getPropertyValue("--row-height") || getComputedStyle(this).getPropertyValue("--row-height");
		return candidate ? this._lengthToPx(candidate.trim()) : null;
	}

	/**
	 * Keep the virtualizer's numeric pitch current. Only explicit and embedded
	 * fixed-height contracts are reflected into CSS; a measured main-row average
	 * is an estimate, not a minimum visual row height.
	 */
	private _setRowHeight(rowHeight : number, source : Et2DatagridRowHeightSource)
	{
		const previousRowHeight = this._rowHeightPx;
		this._rowHeightPx = rowHeight;
		this._rowHeightSource = source;
		if(source === "template" || source === "parent" || source === "api")
		{
			this.style.setProperty("--row-height", `${rowHeight}px`);
		}
		else if(source === "default" && this.style.getPropertyValue("--row-height") === `${previousRowHeight}px`)
		{
			this.style.removeProperty("--row-height");
		}
	}

	/**
	 * Resolve the row-height estimate shared by CSS, virtualizer reservations,
	 * and embedded child grids.
	 */
	private _effectiveRowHeightPx() : number
	{
		return Math.max(
			this._rowHeightPx || 0,
			this._resolveTemplateRowHeightPx() || 0,
			this._lengthToPx("2em") || 1
		);
	}

	/**
	 * Only embedded subgrids need a fixed virtualizer pitch for their reserved
	 * height. Main grids keep Lit's variable-height layout so their rows can grow
	 * with content. An explicit row height remains fixed anywhere it is used.
	 */
	private _usesFixedVirtualizerRowHeight() : boolean
	{
		return this._rowHeightLocked ||
		       (this.embeddedVirtualized && this._embeddedRowHeightSettled);
	}

	private _syncFixedRowHeightMode()
	{
		// A root grid with expandable rows needs a stable virtualizer pitch, but
		// its normal rows must still grow with their content. Only embedded grids
		// need CSS-level clipping to match their reserved subgrid height. An
		// explicit template/CSS/parent height remains an intentional fixed-row
		// contract regardless of where the grid is rendered.
		const fixed = this._rowHeightLocked ||
		              (this.embeddedVirtualized && this._embeddedRowHeightSettled);
		if(this.fixedRowHeight !== fixed)
		{
			this.fixedRowHeight = fixed;
			this.requestUpdate();
		}
	}

	private _logExpansionRowHeightWarning()
	{
		if(!this.expansionConfig?.rendersSubgrid || this._rowHeightSource === "template" || this._rowHeightSource === "css" || this._rowHeightSource === "parent" || this._loggedExpansionRowHeightWarning)
		{
			return;
		}
		this._loggedExpansionRowHeightWarning = true;
		this.egw().debug(
			"warn",
			"Et2Datagrid expansion uses a fixed row height measured from the first rendered batch. Set an explicit row template height or --row-height for deterministic layout."
		);
	}

	/**
	 * Treat row-template height hints as authoritative. When present, skip
	 * sampled row-height averaging while still allowing row-upgrade events to
	 * fire after widgets settle.
	 */
	private _syncTemplateRowHeightHint(refreshCss : boolean = false)
	{
		const templateRowHeight = this._resolveTemplateRowHeightPx();
		const cssRowHeight = templateRowHeight || (!refreshCss && this._rowHeightSource !== "default" && this._rowHeightSource !== "css")
		                     ? null
		                     : this._resolveExternalCssRowHeightPx();
		const rowHeight = templateRowHeight || cssRowHeight;
		if(rowHeight && rowHeight > 0)
		{
			this._setRowHeight(rowHeight, templateRowHeight ? "template" : "css");
			this._rowHeightLocked = true;
			this._rowHeightSettled = true;
			this._embeddedRowHeightSettled = true;
			this.fixedRowHeight = true;
			this._measuredRowHeightByRowId.clear();
			this._syncEmbeddedChildGridRowHeightEstimates();
			return;
		}
		if(this._rowHeightSource === "template" || this._rowHeightSource === "css" || refreshCss)
		{
			this._rowHeightLocked = false;
			this._rowHeightSettled = false;
			this._embeddedRowHeightSettled = false;
			this.fixedRowHeight = false;
			this._setRowHeight(44, "default");
		}
	}

	/**
	 * Convert simple CSS lengths to pixels for row-height calculation.
	 */
	private _lengthToPx(length : string) : number | null
	{
		const value = String(length || "").trim().toLowerCase();
		if(!value)
		{
			return null;
		}
		if(/^\d+(\.\d+)?$/.test(value))
		{
			return parseFloat(value);
		}
		if(value.endsWith("px"))
		{
			return parseFloat(value);
		}
		if(value.endsWith("rem"))
		{
			return parseFloat(value) * parseFloat(getComputedStyle(document.documentElement).fontSize || "16");
		}
		if(value.endsWith("em"))
		{
			const base = parseFloat(getComputedStyle(this).fontSize || "16");
			return parseFloat(value) * base;
		}
		return null;
	}

	/**
	 * Prefetch when user is close to the end so additional rows appear without a visible wait at bottom.
	 */
	private _maybePrefetchOnScroll()
	{
		this._restoreRowFocusAfterScroll();
		if(this._requestQueue.queuedCount)
		{
			this._scheduleQueuedRequestProcessing();
		}
	}

	/**
	 * Keep keyboard navigation working when browser focus jumps to page container during mouse-wheel scrolling.
	 */
	private _restoreRowFocusAfterScroll()
	{
		if(this.activeRowIndex < 0)
		{
			return;
		}
		const shadowActive = this.shadowRoot?.activeElement as HTMLElement | null;
		if(shadowActive)
		{
			return;
		}
		const active = document.activeElement as HTMLElement | null;
		const tag = active?.tagName?.toLowerCase?.() || "";
		if(active && active !== document.body && active !== this && tag !== "egw-app")
		{
			return;
		}
		this._focusRowByIndex(this.activeRowIndex, 2, false);
	}

	/**
	 * Build one row element from prepared template data or fallback plain cells.
	 */
	private _buildRowElement(row : Et2DatagridRow, rowIndex : number) : HTMLElement | null
	{
		return this._rowRenderer.buildRowElement(row, rowIndex);
	}

	/**
	 * Resolve the expansion state set, using consumer-owned state when provided.
	 */
	private _expandedRowIds() : Set<string>
	{
		return this.expansionConfig?.expandedRowIds ?? this._internalExpandedRowIds;
	}

	/**
	 * Normalize a data row id for use as a stable expansion key.
	 */
	_rowExpansionId(row : Et2DatagridRow) : string
	{
		return this._dataStoreRowIdFor(row.id);
	}

	/**
	 * Ask the consumer expansion hook whether a realized data row can expand.
	 */
	_isRowExpandable(row : Et2DatagridRow, rowIndex : number) : boolean
	{
		if(!this.expansionConfig?.isExpandable)
		{
			return false;
		}
		try
		{
			return !!this.expansionConfig.isExpandable(this._rowForCallback(row), rowIndex);
		}
		catch(e)
		{
			this.egw()?.debug?.("error", "Et2Datagrid: expansion isExpandable hook failed", e);
			return false;
		}
	}

	/**
	 * Check whether a data row currently has an expanded detail row.
	 */
	_isRowExpanded(row : Et2DatagridRow) : boolean
	{
		return this._expandedRowIds().has(this._rowExpansionId(row));
	}

	/**
	 * Update expansion state through the controlled callback or local fallback state.
	 */
	_setRowExpanded(row : Et2DatagridRow, expanded : boolean)
	{
		const scrollTop = expanded ? null : this._body?.scrollTop ?? null;
		const scrollVersion = this._bodyScrollVersion;
		const rowId = this._rowExpansionId(row);
		const nextExpandedRowIds = new Set(this._expandedRowIds());
		if(expanded)
		{
			nextExpandedRowIds.add(rowId);
		}
		else
		{
			nextExpandedRowIds.delete(rowId);
			this._expandedRowHeightByParentRowId.delete(rowId);
		}
		if(this.expansionConfig?.onExpandedRowIdsChanged)
		{
			this.expansionConfig.onExpandedRowIdsChanged(nextExpandedRowIds);
		}
		else if(this.expansionConfig?.expandedRowIds)
		{
			this.expansionConfig.expandedRowIds.clear();
			nextExpandedRowIds.forEach((id) => this.expansionConfig!.expandedRowIds!.add(id));
		}
		else
		{
			this._internalExpandedRowIds = nextExpandedRowIds;
		}
		this.requestUpdate();
		if(!expanded)
		{
			this._restoreBodyScrollTopAfterLayout(scrollTop, scrollVersion);
		}
	}

	/**
	 * Synchronize the expander button and row ARIA state for one rendered row.
	 */
	_syncRowExpander(
		rowElement : HTMLElement,
		metaCell : HTMLTableCellElement,
		row : Et2DatagridRow,
		rowIndex : number
	)
	{
		const existing = metaCell.querySelector(":scope > .dg-row-expander") as HTMLButtonElement | null;
		if(!this._isRowExpandable(row, rowIndex))
		{
			existing?.remove();
			metaCell.setAttribute("aria-hidden", "true");
			rowElement.removeAttribute("aria-expanded");
			return;
		}
		const expanded = this._isRowExpanded(row);
		const expander = existing ?? document.createElement("button");
		if(!existing)
		{
			expander.type = "button";
			expander.className = "dg-row-expander";
			expander.setAttribute("part", "row-expander");
			expander.setAttribute("data-dg-row-expander", "1");
			const icon = document.createElement("span");
			icon.className = "dg-row-expander__icon";
			icon.setAttribute("part", "row-expander-icon");
			icon.setAttribute("aria-hidden", "true");
			for(const name of ["expand-icon", "collapse-icon"])
			{
				const slot = document.createElement("slot");
				slot.name = name;
				const chevron = document.createElement("span");
				chevron.className = "dg-row-expander__chevron";
				slot.appendChild(chevron);
				icon.appendChild(slot);
			}
			expander.appendChild(icon);
			metaCell.insertBefore(expander, metaCell.firstChild);
		}
		metaCell.removeAttribute("aria-hidden");
		expander.classList.toggle("dg-row-expander--expanded", expanded);
		expander.setAttribute("aria-expanded", String(expanded));
		expander.setAttribute("aria-label", this.egw().lang(expanded ? "Collapse row" : "Expand row"));
		rowElement.setAttribute("aria-expanded", String(expanded));
	}

	/**
	 * Observe row DOM churn to upgrade widgets and recover row focus after virtualization swaps.
	 */
	private _initRowUpgradeObserver()
	{
		this._rowRenderer.initRowUpgradeObserver();
	}

	/**
	 * Keep imperative listeners/observers attached to the current rendered nodes.
	 * Row and tile modes render different #rows elements, so firstUpdated() alone
	 * is not enough after a view switch.
	 */
	private _syncDomEventTargets()
	{
		const body = this._body;
		if(this._scrollListenerBody !== body && this._scrollListener)
		{
			this._scrollListenerBody?.removeEventListener("scroll", this._scrollListener);
			this._scrollListenerBody = null;
			if(body)
			{
				body.addEventListener("scroll", this._scrollListener, {passive: true});
				this._scrollListenerBody = body;
			}
		}
		this._initRowUpgradeObserver();
		this._observeBottomPin();
		this._syncEmbeddedChildGridObservers();
	}

	/**
	 * Render one virtual item by absolute data row index, using placeholder+fetch when data is missing.
	 */
	private _renderVirtualRow = (
		item : Et2DatagridRenderItem | number | undefined,
		rowStyleOrIndex? : Record<string, string | undefined> | number,
		requestMissingChunk : boolean = true
	) : TemplateResult =>
	{
		const rowStyle = typeof rowStyleOrIndex === "object" && rowStyleOrIndex !== null ? rowStyleOrIndex : undefined;
		// Lit Virtualizer can deliver one stale range slot after an expansion
		// changes the virtual item count. Render that slot as its absolute-index
		// placeholder instead of throwing and aborting the whole range update.
		if(typeof item === "undefined")
		{
			item = typeof rowStyleOrIndex === "number" ? rowStyleOrIndex : 0;
		}
		if(typeof item === "number")
		{
			item = {type: "row", rowIndex: item};
		}
		if(item.type === "expanded")
		{
			return this._renderExpandedRow(item, rowStyle);
		}
		const rowIndex = item.rowIndex;
		const row = this._printRows?.[rowIndex] || this._rowsByIndex[rowIndex];
		if(row)
		{
			const rowElement = this._buildRowElement(row, rowIndex);
			for(const [name, value] of Object.entries(rowStyle || {}))
			{
				if(value)
				{
					rowElement?.style.setProperty(name, value);
				}
			}
			return html`${unsafeHTML(rowElement?.outerHTML || "")}`;
		}
		if(requestMissingChunk)
		{
			this._requestChunkForRowIndex(rowIndex);
		}
		const placeholderRowId = `placeholder:${rowIndex}`;
		if(this._isTileView())
		{
			return html`
                <div
                        class="dg-row-placeholder dg-tile-placeholder"
                        data-et2dg-placeholder="1"
                        data-row-index=${String(rowIndex)}
                        data-row-id=${placeholderRowId}
                        role="row"
                        aria-rowindex=${String(rowIndex + 1)}
                        aria-selected="false"
                        tabindex=${rowIndex === this.activeRowIndex ? "0" : "-1"}
                >
                    ${this.templateData?.loaderTemplate ? html`${unsafeHTML(this._loaderHtml())}` : html`
                        <sl-skeleton effect="sheen" style="width:100%;height:100%"></sl-skeleton>`}
                </div>
			`;
		}
		return html`
            <tr
                    class="dg-row-placeholder"
                    data-et2dg-placeholder="1"
                    data-row-index=${String(rowIndex)}
                    data-row-id=${placeholderRowId}
                    role="row"
                    aria-rowindex=${String(rowIndex + 1)}
                    aria-selected="false"
                    tabindex=${rowIndex === this.activeRowIndex ? "0" : "-1"}
                    style=${styleMap(rowStyle || {})}
            >
                <td data-dg-meta-cell="1" part="row-meta" aria-hidden="true"></td>
                <td class="dg-placeholder-cell">
                    ${this.templateData?.loaderTemplate ? html`${unsafeHTML(this._loaderHtml())}` : html`
                        <sl-skeleton effect="sheen" style="width:100%"></sl-skeleton>`}
                </td>
            </tr>
		`;
	};

	/**
	 * Render the extra virtual item that hosts consumer-provided expanded content.
	 */
	private _renderExpandedRow(
		item : Extract<Et2DatagridRenderItem, { type : "expanded" }>,
		rowStyle : Record<string, string | undefined> = {}
	) : TemplateResult
	{
		const row = this._rowsByIndex[item.rowIndex];
		if(!row || !this.expansionConfig?.renderExpandedContent)
		{
			return html``;
		}
		const visibleColumns = this._visibleColumns();
		const columnSizes = this._columnManager.columnWidths(visibleColumns);
		const metaColumnWidth = this._effectiveMetaColumnWidth();
		const content = this.expansionConfig.renderExpandedContent({
			row: this._rowForCallback(row),
			rowIndex: item.rowIndex,
			parentGrid: this,
			columnSizes,
			metaColumnWidth
		});
		const cachedHeight = this._expandedRowHeightByParentRowId.get(item.parentRowId);
		const cachedHeightValue = cachedHeight && cachedHeight > 0 ? `${Math.ceil(cachedHeight)}px` : undefined;
		const cachedHeightStyle = {height: cachedHeightValue, minHeight: cachedHeightValue};
		// Declare the parent's settled pitch before consumer content is stamped.
		// Embedded child grids inherit and lock this value during connection, before
		// their first render or data request can produce a competing measurement.
		const expandedContentStyle = {
			...cachedHeightStyle,
			"--row-height": `${this.rowHeightEstimatePx}px`
		};
		return html`
            <tr
                    class="dg-row-expanded"
                    data-dg-expanded-row="1"
                    data-parent-row-id=${item.parentRowId}
                    role="row"
                    aria-selected="false"
                    tabindex="-1"
                    style=${styleMap({...rowStyle, ...cachedHeightStyle})}
            >
                <td class="dg-expanded-cell" part="expanded-row" role="gridcell" style=${styleMap(cachedHeightStyle)}>
                    <div class="dg-expanded-content" part="expanded-row-content" style=${styleMap(expandedContentStyle)}>
                        ${content as any}
                    </div>
                </td>
            </tr>
		`;
	}

	/**
	 * Ensure the chunk owning `rowIndex` is queued for loading when rendered as a placeholder.
	 */
	private _requestChunkForRowIndex(rowIndex : number)
	{
		if(!this.dataProvider || this.fetchFailed || rowIndex < 0)
		{
			return;
		}
		if(this.total !== null && rowIndex >= this.total)
		{
			return;
		}
		const chunkStart = Math.floor(rowIndex / this.pageSize) * this.pageSize;
		if(chunkStart > 0 && this._bodyScrollVersion === 0 && !this._rowHeightStableSinceReload && !this._usesFixedVirtualizerRowHeight())
		{
			// The virtualizer's range before any real row has been measured is based on
			// _rowHeightPx's pre-measurement guess, which can overstate how many rows
			// are actually needed to fill the viewport - eg. a reload's first render
			// pass can ask for a second page here purely because the guess was smaller
			// than the row content actually turns out to be, when the real (larger)
			// measured height would have made the first page alone sufficient. Defer
			// anything past the first page until row height has held steady for a real
			// quiet period (_rowHeightStableSinceReload - stricter than merely "measured
			// once", see _markRowHeightUnstable()/_observeRowHeightStability()) - that
			// debounce forces a re-render once it elapses, which re-evaluates this same
			// row and requests it for real if still needed once the guess is corrected.
			// Skip the wait entirely when the row height is already authoritative
			// (locked, or an embedded grid whose pitch already settled) - there is no
			// guess to correct, so deferring here would just block a legitimate request
			// forever whenever this grid never itself calls _updateMeasuredAverageRowHeight().
			// Also skip it once the user has genuinely scrolled (_bodyScrollVersion > 0):
			// that's a real request for a real row the user is asking to see, not the
			// virtualizer's own initial-load over-guess, so it must not wait on settling.
			//
			// Remember that a request was actually turned away: _markRowHeightUnstable()'s
			// debounce owes a re-render only to a caller it blocked, not on every expiry.
			this._chunkDeferredForRowHeight = true;
			return;
		}
		this._queueChunkRequest(chunkStart);
	}

	/**
	 * Queue the page starting at `chunkStart` unless it is already loaded, already
	 * queued/in flight, or already known to be complete.
	 *
	 * @returns true if a request was actually queued
	 */
	private _queueChunkRequest(chunkStart : number, bulk : boolean = false) : boolean
	{
		if(!this._hasMissingRowsInChunk(chunkStart))
		{
			return false;
		}
		const requestedCount = this.total !== null
		                       ? Math.max(0, Math.min(this.pageSize, this.total - chunkStart))
		                       : this.pageSize;
		if(requestedCount <= 0)
		{
			return false;
		}
		const requestKey = this._requestQueue.requestKey(chunkStart, requestedCount);
		if(this._completedRequestKeys.has(requestKey) || this._requestQueue.isPendingOrQueued(requestKey))
		{
			return false;
		}
		this._requestQueue.queueRequest(chunkStart, requestedCount, requestKey, bulk);
		this._scheduleQueuedRequestProcessing();
		return true;
	}

	/**
	 * Maintain stable render items for virtualize() without confusing data row indexes
	 * with extra expansion rows.
	 */
	private _getVirtualIndexes(rowCount : number) : number[]
	{
		if(this._virtualIndexesCount !== rowCount)
		{
			this._virtualIndexes = Array.from({length: rowCount}, (_v, index) => index);
			this._virtualIndexesCount = rowCount;
		}
		return this._virtualIndexes;
	}

	/**
	 * Build virtualizer items, inserting expanded rows immediately after parents.
	 */
	private _getVirtualItems(rowCount : number) : Et2DatagridVirtualItem[]
	{
		if(this._isTileView())
		{
			return this._getVirtualIndexes(rowCount);
		}
		const expandedSignature = Array.from(this._expandedRowIds()).sort().join(",");
		if(!expandedSignature)
		{
			// The last expanded row just closed (or none ever opened). The per-item height
			// map is handed to the sparse layout by reference, so entries kept from the
			// previous expansion would still be added to its scroll extent and shift every
			// row after that index far down, leaving the grid blank. Drop them, forget the
			// cached item list so a later expansion rebuilds, and have the layout reflow.
			if(this._expandedVirtualItemHeights.size)
			{
				this._expandedVirtualItemHeights.clear();
				this._virtualItems = [];
				this._virtualItemsSignature = "";
				// A plain reflow request is not enough: the layout only recomputes its
				// scroll extent on a layout update.
				this._scheduleVirtualizerLayoutSync();
			}
			return this._getVirtualIndexes(rowCount);
		}
		const querySignature = this.dataProvider?.getQuerySignature?.() || "";
		const columnSignature = this._columnManager.columnWidths(this._visibleColumns());
		const rowSignature = this._rowsByIndex
			.slice(0, rowCount)
			.map((row) => row ? String(row.id) : "")
			.join("|");
		const signature = `${rowCount}:${rowSignature}:${expandedSignature}:${querySignature}:${columnSignature}`;
		if(this._virtualItemsSignature === signature)
		{
			return this._virtualItems;
		}
		const items : Et2DatagridVirtualItem[] = [];
		for(let rowIndex = 0; rowIndex < rowCount; rowIndex++)
		{
			items.push(rowIndex);
			const row = this._rowsByIndex[rowIndex];
			if(row && this._isRowExpanded(row) && this._isRowExpandable(row, rowIndex))
			{
				items.push({
					type: "expanded",
					rowIndex,
					parentRowId: this._rowExpansionId(row)
				});
			}
		}
		this._virtualItems = items;
		this._virtualItemsSignature = signature;
		this._expandedVirtualItemHeights.clear();
		items.forEach((item, index) =>
		{
			if(typeof item !== "number" && item.type === "expanded")
			{
				const height = this._expandedRowHeightByParentRowId.get(item.parentRowId);
				if(height)
				{
					this._expandedVirtualItemHeights.set(index, height);
				}
			}
		});
		return this._virtualItems;
	}

	/**
	 * Resolve the number of data-row slots exposed to the virtualizer.
	 */
	private _virtualRowCount() : number
	{
		if(this._isEmbeddedInitialLoading())
		{
			return 1;
		}
		// Pending pages reserve slots through their extent. Adding their count to
		// `_rowsByIndex.length` counts a page still pending below that length twice (the
		// tail page landed first after a jump to the end), showing placeholders past the
		// end. Top-level grids only: an embedded child's parent reservation currently
		// relies on the height change when that over-count drops away, and does not
		// arrive without it.
		const materializedCount = Math.max(
			this._rowsByIndex.length + (this.embeddedVirtualized ? this._requestQueue.pendingPlaceholderCount : 0),
			this.rows.length,
			this._requestQueue.pendingPlaceholderExtent
		);
		return this.total === null ? materializedCount : Math.max(this.total, materializedCount);
	}

	/**
	 * Embedded child grids intentionally expose only one loader row until their
	 * first data page materializes, even when the provider reports a larger total.
	 */
	_isEmbeddedInitialLoading() : boolean
	{
		return this.embeddedVirtualized && this.rows.length === 0 && this._rowsByIndex.every((row) => row === null);
	}

	/**
	 * Before the first child page arrives, embedded grids should show only a
	 * single loading row. Once rows render, `_embeddedVirtualizedContentHeight()`
	 * takes over with measured content.
	 */
	private _embeddedVirtualizedLoadingHeight() : string | null
	{
		if(!this.embeddedVirtualized)
		{
			return null;
		}
		const rowHeight = Math.max(
			this.rowHeightEstimatePx,
			this._embeddedVirtualizedMeasuredRowHeightPx || 0
		);
		return `${rowHeight}px`;
	}

	/**
	 * Provide stable keys for realized rows, expanded rows, and deterministic placeholders.
	 */
	private _virtualRowKey = (item : Et2DatagridVirtualItem | undefined, itemIndex : number = 0) : string =>
	{
		const structureSignature = this._rowRenderStructureSignature();
		// `rangeChanged` can be queued with the previous item count while an
		// expand/collapse render has already supplied the shorter item array.
		// Keep the keyed repeat stable for that one stale slot; the next layout
		// pass replaces it with the current item at this absolute index.
		if(typeof item === "undefined")
		{
			const querySignature = this.dataProvider?.getQuerySignature?.() || "";
			return `${structureSignature}:placeholder:${querySignature}:${itemIndex}`;
		}
		if(typeof item === "number")
		{
			const row = this._rowsByIndex[item];
			if(row)
			{
				const rowId = String(row.id ?? item);
				const version = this._rowRenderVersionById.get(rowId) || 0;
				const expandedState = this._expandedRowIds().size ? `:${this._isRowExpanded(row) ? "expanded" : "collapsed"}` : "";
				return `${structureSignature}:${this._dataStoreRowIdFor(rowId)}:${version}${expandedState}`;
			}
			const querySignature = this.dataProvider?.getQuerySignature?.() || "";
			return `${structureSignature}:placeholder:${querySignature}:${item}`;
		}
		if(item.type === "expanded")
		{
			const querySignature = this.dataProvider?.getQuerySignature?.() || "";
			const columnSignature = this._columnManager.columnWidths(this._visibleColumns());
			return `${structureSignature}:expanded:${item.parentRowId}:${querySignature}:${columnSignature}`;
		}
		const rowIndex = item.rowIndex;
		const row = this._rowsByIndex[rowIndex];
		if(row)
		{
			const rowId = String(row.id ?? rowIndex);
			const version = this._rowRenderVersionById.get(rowId) || 0;
			const expandedState = this._isRowExpanded(row) ? "expanded" : "collapsed";
			return `${structureSignature}:${this._dataStoreRowIdFor(rowId)}:${version}:${expandedState}`;
		}
		const querySignature = this.dataProvider?.getQuerySignature?.() || "";
		return `${structureSignature}:placeholder:${querySignature}:${rowIndex}`;
	};

	private _rowRenderStructureSignature() : string
	{
		return [
			this.view,
			this.templateData?.rowTemplateId || "",
			this.templateData?.view || ""
		].join(":");
	}

	_rowUpgradeSignature(dataRowId : string) : string
	{
		return `${this._rowRenderStructureSignature()}:${dataRowId}`;
	}

	/**
	 * Find the currently realized DOM row for a provider row id.
	 */
	_findRenderedRowElement(rowId : string) : HTMLElement | null
	{
		const dataStoreRowId = this._dataStoreRowIdFor(rowId);
		return this._rowsBody?.querySelector(`[data-row-id="${CSS.escape(dataStoreRowId)}"]`) as HTMLElement | null;
	}

	private _upgradeRenderedRows()
	{
		this._rowRenderer.upgradeRenderedRows();
	}

	private _clearRowUpgradeQueue()
	{
		this._rowRenderer.clearRowUpgradeQueue();
	}

	private _scheduleRenderedRowPulse(rowIds : string[])
	{
		this._rowRenderer.scheduleRenderedRowPulse(rowIds);
	}

	private _clearRefreshPulseTimers()
	{
		this._rowRenderer.clearRefreshPulseTimers();
	}

	private _processRowUpgradeQueue()
	{
		this._rowRenderer.processRowUpgradeQueue();
	}

	private _scheduleRowsUpgradedSettle()
	{
		this._rowRenderer.scheduleRowsUpgradedSettle();
	}

	/**
	 * Normalize arbitrary row identifiers for `data-row-id` usage.
	 */
	_dataStoreRowIdFor(rowId : string | number, ensurePrefix : boolean = false) : string
	{
		return this.dataProvider.normalizeRowId(rowId, ensurePrefix);
	}

	/**
	 * Return direct rendered tile rows/items from the virtualizer host.
	 */
	_renderedDataRowElements(rowsBody : HTMLElement | null) : HTMLElement[]
	{
		return Array.from(rowsBody?.children || [])
			.filter((element) =>
				element instanceof HTMLElement &&
				element.hasAttribute("data-row-id") &&
				!element.hasAttribute("data-et2dg-placeholder")
			) as HTMLElement[];
	}

	/**
	 * Strip known datastore prefix from `data-row-id` to recover provider row id.
	 */
	private _rowIdFromDataStoreRowId(dataStoreRowId : string) : string
	{
		return this.dataProvider.toProviderRowId(dataStoreRowId);
	}

	private _applyRowElementAttributes(rowRoot : HTMLElement, rowData : any, rowIndex : number) : boolean
	{
		return this._rowRenderer.applyRowElementAttributes(rowRoot, rowData, rowIndex);
	}

	private _applyCustomfieldRowState(element : any, rowData : any)
	{
		this._rowRenderer.applyCustomfieldRowState(element, rowData);
	}

	private _rebuildCustomfieldColumnStateCache()
	{
		this._rowRenderer.rebuildCustomfieldColumnStateCache();
	}

	/**
	 * Resolve stable row id from common fields with fallback index.
	 */
	_rowIdFor(row : any, fallbackIndex : number) : string
	{
		const providerRowIdForData = (this.dataProvider as any)?.rowIdForData;
		if(typeof providerRowIdForData === "function")
		{
			return String(providerRowIdForData.call(this.dataProvider, row, fallbackIndex));
		}
		return String(row?.uid ?? row?.id ?? row?.row_id ?? fallbackIndex);
	}

	/**
	 * Resolve row payload from the provider.  Datagrid keeps row identity and
	 * index state; data ownership remains with the provider / datastore.
	 */
	_rowDataFor(row : Et2DatagridRow | string | null | undefined) : any
	{
		if(!row)
		{
			return null;
		}
		const rowId = typeof row === "string" ? row : row.id;
		const providerRowData = this.dataProvider?.getRowData?.(rowId);
		if(typeof providerRowData !== "undefined" && providerRowData !== null)
		{
			return providerRowData;
		}
		return typeof row === "string" ? null : row.data ?? null;
	}

	/**
	 * Build the row shape expected by customization / expansion callbacks
	 * without storing that data in the datagrid's row indexes.
	 */
	private _rowForCallback(row : Et2DatagridRow) : Et2DatagridRow
	{
		return {
			id: row.id,
			data: this._rowDataFor(row)
		};
	}

	/**
	 * Resolve a field value, including dot-path lookup.
	 */
	_getFieldValue(row : any, key : string)
	{
		if(!row || !key)
		{
			return "";
		}
		if(key.indexOf(".") > -1)
		{
			return key.split(".").reduce((acc, part) => acc && typeof acc[part] !== "undefined" ? acc[part] : "", row);
		}
		return typeof row[key] !== "undefined" ? row[key] : "";
	}

	/**
	 * Evaluate a Nextmatch boolean expression against current row/content context.
	 *
	 * Why this helper exists:
	 * Column state logic is centralized in `Et2DatagridColumnState`, but expression
	 * parsing still depends on the widget runtime (`getArrayMgr("content")`).
	 */
	private _parseColumnBooleanExpression(expression : string) : boolean
	{
		const mgr = this.getArrayMgr && this.getArrayMgr("content");
		if(mgr && typeof mgr.parseBoolExpression === "function")
		{
			return !!mgr.parseBoolExpression(expression);
		}
		return false;
	}

	/**
	 * Evaluate whether a column should be hidden (supports boolean and expression strings).
	 */
	_isColumnHidden(column : Et2DatagridColumn) : boolean
	{
		return this._columnState.isColumnHidden(column, this._parseColumnBooleanExpression.bind(this));
	}

	/**
	 * Evaluate whether a column is disabled (not user-selectable in column chooser).
	 */
	private _isColumnDisabled(column : Et2DatagridColumn) : boolean
	{
		return this._columnState.isColumnDisabled(column, this._parseColumnBooleanExpression.bind(this));
	}

	/**
	 * Build aggregate width metrics for visible columns.
	 */
	_visibleColumnWidthMetrics(visibleColumns : Et2DatagridColumn[]) : {
		totalVisibleWidthPx : number;
		fixedWidthPx : number;
		relativeWidthUnits : number;
	}
	{
		const headerColumns = Array.from(this.shadowRoot?.querySelectorAll(".dg-header .dg-col") || []) as HTMLElement[];
		const totalVisibleWidthPx = headerColumns.reduce((sum, element) => sum + element.getBoundingClientRect().width, 0);
		return this._columnManager.visibleColumnWidthMetrics(visibleColumns, totalVisibleWidthPx, this._columnResizeFloorPx());
	}

	/**
	 * Hard lower bound for interactive column resizing/stealing.
	 * This does not change configured minWidth semantics.
	 */
	_columnResizeFloorPx() : number
	{
		const fontSizePx = parseFloat(getComputedStyle(this).fontSize || "16");
		return Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : 16;
	}

	/**
	 * Measure platform scrollbar width once so columns do not resize as rows
	 * cross the vertical overflow threshold.
	 */
	private _browserScrollbarSpace() : number
	{
		if(Et2Datagrid._browserScrollbarSpacePx !== null)
		{
			return Et2Datagrid._browserScrollbarSpacePx;
		}
		const measurementRoot = document.body || document.documentElement;
		if(!measurementRoot)
		{
			return 0;
		}
		const container = document.createElement("div");
		container.style.position = "absolute";
		container.style.top = "-9999px";
		container.style.width = "100px";
		container.style.height = "100px";
		container.style.overflow = "scroll";
		container.style.visibility = "hidden";
		measurementRoot.appendChild(container);

		const gutter = container.offsetWidth - container.clientWidth;
		container.remove();

		Et2Datagrid._browserScrollbarSpacePx = Number.isFinite(gutter) && gutter > 0 ? gutter : 0;
		return Et2Datagrid._browserScrollbarSpacePx;
	}

	/**
	 * Resolve the leading metadata column width, reserving expander space when needed.
	 */
	private _effectiveMetaColumnWidth() : string
	{
		const configured = getComputedStyle(this).getPropertyValue("--meta-column-width").trim();
		if(configured)
		{
			return configured;
		}
		return this.expansionConfig ? "calc(var(--row-expander-size, 20px) + var(--sl-spacing-2x-small))" : "0px";
	}

	/**
	 * Keep table columns aligned with currently visible columns.
	 */
	private _ensureTableColSizes()
	{
		const visibleColumns = this._visibleColumns();
		if(this._body)
		{
			this._body.style["--column-sizes"] = this._columnManager.columnWidths(visibleColumns);
		}
	}

	/**
	 * Gather all exportparts from row contents so they can be passed up outside the shadowRoot
	 *
	 * @private
	 */
	private _updateExportParts()
	{
		const childParts = Array.from(this.templateData?.rowTemplate?.content?.querySelectorAll("[exportparts]") ?? [])
			.map(e =>
			{
				return e.getAttribute("exportparts")
					.split(",")
					.map(p => p.trim().split(":").pop())
					.filter(p => p);
			})
		this.setAttribute("exportparts", [...this._initialExportParts, ...childParts].join(", "));
	}

	/**
	 * Return columns that should be rendered, based on hidden/disabled state.
	 */
	_visibleColumns() : Et2DatagridColumn[]
	{
		return this._columnState.visibleColumns(this.columns || [], this._parseColumnBooleanExpression.bind(this));
	}

	/**
	 * Re-evaluate column visibility after the content arrayMgr changed.
	 *
	 * A column's `disabled` may be an eTemplate expression (eg. `disabled="@no_customfields"`)
	 * that is resolved against `getArrayMgr("content")` at render time.  That array manager is
	 * plain data, not a reactive property, so writing a new value into it leaves the rendered
	 * header and rows showing whatever the last render decided.  Whoever changes the content
	 * has to say so by calling this.
	 *
	 * Does nothing unless some column actually has an expression to re-evaluate, so callers
	 * can fire it on every content update without forcing a render on the common case.
	 */
	refreshColumnVisibility()
	{
		const hasExpression = (this.columns || []).some(
			(column) => typeof column.disabled === "string" && column.disabled.trim() !== ""
		);
		if(!hasExpression)
		{
			return;
		}
		this.requestUpdate();
		this.updateComplete.then(() => this._applyColumnVisibilityToRenderedRows());
	}

	/**
	 * Toggle visibility for already-rendered cells without waiting for virtualizer to recycle rows.
	 */
	private _applyColumnVisibilityToRenderedRows()
	{
		if(this._isTileView())
		{
			return;
		}
		const rows = Array.from(this._rowsBody?.querySelectorAll(":scope > *") || []) as HTMLElement[];
		if(!rows.length || !this.columns?.length)
		{
			return;
		}
		for(const row of rows)
		{
			this._applyColumnLayoutToRowElement(row);
			const rowIndex = parseInt(row.getAttribute("data-row-index") || "-1", 10);
			const rowData = rowIndex >= 0 ? this._rowDataFor(this._rowsByIndex[rowIndex]) : null;
			row.querySelectorAll("et2-customfields-list").forEach((element) =>
			{
				this._applyCustomfieldRowState(element as any, rowData);
			});
		}
	}

	/**
	 * Align one row's cells with current column order + visibility.
	 */
	_applyColumnLayoutToRowElement(row : HTMLElement)
	{
		if(this._isTileView())
		{
			return;
		}
		if(row.classList.contains("dg-row-placeholder"))
		{
			return;
		}
		const allCells = Array.from(row.children) as HTMLElement[];
		const metaCell = allCells.find((cell) => cell.getAttribute("data-dg-meta-cell") === "1") as HTMLElement | undefined;
		const cells = allCells.filter((cell) => cell.getAttribute("data-dg-meta-cell") !== "1");
		if(!cells.length)
		{
			return;
		}
		const sourceKeys = this._sourceColumnKeys.length
		                   ? this._sourceColumnKeys
		                   : (this.columns || []).map((column) => String(column.key));
		cells.forEach((cell, cellIndex) =>
		{
			const fallbackKey = sourceKeys[cellIndex] ?? "";
			const key = cell.getAttribute("data-col-key") || fallbackKey;
			if(key)
			{
				cell.setAttribute("data-col-key", key);
			}
		});
		const keyToCells = new Map<string, HTMLElement[]>();
		for(const cell of cells)
		{
			const key = cell.getAttribute("data-col-key") || "";
			if(!keyToCells.has(key))
			{
				keyToCells.set(key, []);
			}
			keyToCells.get(key)!.push(cell);
		}
		const orderedCells : HTMLElement[] = [];
		const usedCells = new Set<HTMLElement>();
		for(const column of this.columns || [])
		{
			const key = String(column.key);
			const columnCells = keyToCells.get(key);
			if(!columnCells?.length)
			{
				continue;
			}
			for(const cell of columnCells)
			{
				usedCells.add(cell);
				if(this._isColumnHidden(column))
				{
					cell.remove();
					continue;
				}
				orderedCells.push(cell);
			}
		}
		// Drop unmatched cells for performance; row rebuild on column changes
		// restores them when needed.
		for(const cell of cells)
		{
			if(usedCells.has(cell))
			{
				continue;
			}
			cell.remove();
		}
		for(const cell of orderedCells)
		{
			row.appendChild(cell);
		}
		if(metaCell)
		{
			row.insertBefore(metaCell, row.firstChild);
		}
	}

	/**
	 * Handle pointer row activation + selection.
	 */
	private _handleTableClick(event : MouseEvent)
	{
		if(this._handleRowExpanderClick(event))
		{
			return;
		}
		if(this._isInteractiveRowEventTarget(event))
		{
			return;
		}
		const target = event.target as HTMLElement | null;
		const row = target?.closest("[data-row-id]") as HTMLElement | null;
		if(!row)
		{
			return;
		}
		const rowIndex = parseInt(row.getAttribute("data-row-index") || "-1", 10);
		if(rowIndex < 0)
		{
			return;
		}
		const rowData = this._rowsByIndex[rowIndex];
		if(!rowData)
		{
			return;
		}
		const rowId = rowData.id;
		if(this._suppressNextClickRowId === rowId)
		{
			this._suppressNextClickRowId = null;
			return;
		}
		this._moveActiveRow(rowIndex, true);
		const toggleFromPointer = this._lastPointerToggleSelect;
		this._lastPointerToggleSelect = false;
		this._updateSelectionFromPointer(rowId, rowIndex, event, toggleFromPointer);
	}

	/**
	 * Capture pointer modifier state before click handlers normalize selection.
	 */
	private _handleTablePointerDown(event : PointerEvent)
	{
		this._suppressNextClickRowId = null;
		this._swipe.handlePointerDown(event);
		if(this._isRowExpanderEventTarget(event))
		{
			this._lastPointerToggleSelect = false;
			return;
		}
		if(this._isInteractiveRowEventTarget(event))
		{
			this._lastPointerToggleSelect = false;
			return;
		}
		this._lastPointerToggleSelect = !!(event.ctrlKey || event.metaKey || event.getModifierState?.("Control") || event.getModifierState?.("Meta"));
	}

	/**
	 * Mobile swipe-to-mark/unmark gesture end - see Et2DatagridSwipeController.
	 */
	private _handleTablePointerUp(event : PointerEvent)
	{
		this._suppressNextClickRowId = this._swipe.handlePointerUp(event);
	}

	/**
	 * Mobile swipe-to-mark/unmark gesture abort - see Et2DatagridSwipeController.
	 */
	private _handleTablePointerCancel(event : PointerEvent)
	{
		this._swipe.handlePointerCancel(event);
	}

	/**
	 * Detect row clicks that should be left to links or legacy clickable widgets.
	 */
	_isInteractiveRowEventTarget(event : Event) : boolean
	{
		const path = event.composedPath?.() || [];
		let rowElement : HTMLElement | null = null;
		for(const node of path)
		{
			if(node instanceof HTMLElement && node.closest?.("[data-row-id]"))
			{
				rowElement = node.closest("[data-row-id]") as HTMLElement;
				break;
			}
		}
		if(!rowElement)
		{
			return false;
		}

		const interactiveSelector = [
			"a[href]",
			"[role='link']",
			".et2_clickable"
		].join(",");
		for(const node of path)
		{
			if(node === rowElement)
			{
				return false;
			}
			if(node instanceof HTMLElement && node.matches?.(interactiveSelector))
			{
				return true;
			}
		}
		return false;
	}

	/**
	 * Detect whether an event originated from a row expander control.
	 */
	_isRowExpanderEventTarget(event : Event) : boolean
	{
		const target = event.target as HTMLElement | null;
		return !!target?.closest?.(".dg-row-expander");
	}

	/**
	 * Toggle expansion from pointer activation without also selecting the row.
	 */
	private _handleRowExpanderClick(event : MouseEvent) : boolean
	{
		const expander = (event.target as HTMLElement | null)?.closest?.(".dg-row-expander") as HTMLElement | null;
		if(!expander)
		{
			return false;
		}
		event.preventDefault();
		event.stopPropagation();
		this._toggleRowExpansionFromElement(expander);
		return true;
	}

	/**
	 * Toggle expansion from keyboard activation on the expander button.
	 */
	_handleRowExpanderKeydown(event : KeyboardEvent) : boolean
	{
		const expander = (event.target as HTMLElement | null)?.closest?.(".dg-row-expander") as HTMLElement | null;
		if(!expander || !["Enter", " ", "Spacebar"].includes(event.key))
		{
			return false;
		}
		event.preventDefault();
		event.stopPropagation();
		this._toggleRowExpansionFromElement(expander);
		return true;
	}

	/**
	 * Resolve the owning data row for an expander element and flip its state.
	 */
	private _toggleRowExpansionFromElement(expander : HTMLElement)
	{
		const rowElement = expander.closest("[data-row-index]") as HTMLElement | null;
		const rowIndex = parseInt(rowElement?.getAttribute("data-row-index") || "-1", 10);
		const row = rowIndex >= 0 ? this._rowsByIndex[rowIndex] : null;
		if(!row || !this._isRowExpandable(row, rowIndex))
		{
			return;
		}
		this._setRowExpanded(row, !this._isRowExpanded(row));
	}

	/**
	 * Handle keyboard navigation and selection interactions.
	 */
	private _handleTableKeydown(event : KeyboardEvent)
	{
		this._selection.handleTableKeydown(event);
	}

	/**
	 * Check whether a data row index currently has a realized DOM row.
	 */
	private _isRowIndexRendered(index : number) : boolean
	{
		return this._selection.isRowIndexRendered(index);
	}

	/**
	 * Check whether any data rows are currently realized in the DOM.
	 */
	private _hasRenderedRows() : boolean
	{
		return this._selection.hasRenderedRows();
	}

	/**
	 * Open the column selection dialog.
	 *
	 * This is public so containers can expose the same column chooser outside the
	 * datagrid header.
	 */
	async openColumnSelection(event? : Event) : Promise<void>
	{
		event?.preventDefault();
		if(this.noColumnSelection || this._isColumnPersistenceDisabled())
		{
			return;
		}
		const columns = this._columnState.toSelectionItems(
			this.columns || [],
			this._parseColumnBooleanExpression.bind(this)
		);
		// `nm_column_selection.xet` can carry other widgets besides the column
		// list (eg. Et2Nextmatch's autorefresh select) - listeners fill in `content`
		// to seed those by widget id, `modifications` to eg. disable them, and
		// `sel_options` to populate a select's options, rather than Et2Datagrid
		// needing to know about each one, so the template can grow new fields
		// without changes here.
		const itemsDetail : { columns : Et2DatagridColumnSelectionItem[], content : Record<string, any>, modifications : Record<string, any>, sel_options : Record<string, any> } = {
			columns,
			content: {},
			sel_options: {},
			modifications: {}
		};
		this.dispatchEvent(new CustomEvent<{ columns : Et2DatagridColumnSelectionItem[], content : Record<string, any>, modifications : Record<string, any>, sel_options : Record<string, any> }>("et2-column-selection-items", {
			detail: itemsDetail,
			bubbles: true,
			composed: true
		}));

		// nothing to reset without a column preference, see resetColumnPreferences()
		const canReset = !this._isColumnPersistenceDisabled() && !!this._columnPreferenceName();
		const dialog = new Et2Dialog(this.egw());
		dialog.transformAttributes({
			title: this.egw().lang("Select columns"),
			template: this.egw().link(this.egw().webserverUrl + "/api/templates/default/nm_column_selection.xet"),
			buttons: [
				{button_id: Et2Dialog.OK_BUTTON, label: this.egw().lang("ok"), id: "dialog[ok]", image: "check", default: true},
				...(canReset ? [{
					button_id: Et2Datagrid.RESET_COLUMNS_BUTTON,
					label: this.egw().lang("Reset to default"),
					id: "dialog[reset]",
					image: "arrow-counterclockwise",
					// until we know the admin did not force the columns, see _enableResetColumnsButton()
					disabled: true
				}] : []),
				{button_id: Et2Dialog.CANCEL_BUTTON, label: this.egw().lang("cancel"), id: "dialog[cancel]", image: "cancel", align: "right"}
			],
			isModal: true,
			value: {
				content: itemsDetail.content,
				sel_options: itemsDetail.sel_options,
				modifications: {
					...itemsDetail.modifications,
					columns: {
						columns: columns
					}
				}
			}
		});
		document.body.appendChild(dialog);
		if(canReset)
		{
			void this._enableResetColumnsButton(dialog);
		}
		const [buttonId, value] = await dialog.getComplete();
		if(buttonId === Et2Datagrid.RESET_COLUMNS_BUTTON)
		{
			// the user's own layout is gone for good, so ask first
			const [confirmed] = await Et2Dialog.show_dialog(null,
				this.egw().lang("Reset this list to its default layout? Your own settings for it will be lost."),
				this.egw().lang("Reset to default"), null, Et2Dialog.BUTTONS_YES_NO, Et2Dialog.QUESTION_MESSAGE,
				undefined, this.egw()).getComplete();
			if(confirmed === Et2Dialog.YES_BUTTON)
			{
				await this.resetColumnPreferences();
			}
			return;
		}
		if(buttonId !== Et2Dialog.OK_BUTTON)
		{
			return;
		}
		const selectedOrder = ((value as any)?.columns || [])
			.map((value) => this._columnState.decodeSelectionId(String(value)));
		// `values` carries everything else the template returned (by widget id),
		// unfiltered - same reasoning as `content` above, listeners pick out
		// whatever fields they care about. `adminPrefs` is a third by-widget-id bucket,
		// this time for listeners to contribute their own preference-key/value pair to
		// `_maybeSaveColumnSelectionAsAdminDefault()`'s bundle below (eg. Et2NextmatchAutoRefresh
		// adds its autorefresh interval) - same reasoning as `et2-column-selection-items`'
		// `content`/`modifications`/`sel_options`.
		const applyDetail : { selectedOrder : string[], values : Record<string, any>, adminPrefs : Record<string, any> } = {
			selectedOrder,
			values: (value as any) || {},
			adminPrefs: {}
		};
		this.dispatchEvent(new CustomEvent<{ selectedOrder : string[], values : Record<string, any>, adminPrefs : Record<string, any> }>("et2-column-selection-apply", {
			detail: applyDetail,
			bubbles: true,
			composed: true
		}));
		this.columns = this._columnState.applySelectionOrder(
			this.columns || [],
			applyDetail.selectedOrder,
			this._parseColumnBooleanExpression.bind(this)
		);
		this._rebuildCustomfieldColumnStateCache();
		// Apply track sizes and current rendered-row cell visibility immediately.
		this._ensureTableColSizes();
		this._applyColumnVisibilityToRenderedRows();
		this.requestUpdate();
		this.dispatchEvent(new CustomEvent("et2-columns-changed", {
			detail: {columns: this.columns},
			bubbles: true,
			composed: true
		}));
		this._persistColumnPreferences();
		this._maybeSaveColumnSelectionAsAdminDefault(applyDetail);
	}

	/**
	 * Enable the column dialog's "Reset to default" button, or remove it if the admin forced the columns
	 *
	 * The dialog opens without waiting for the server's answer, with the button disabled.
	 * The dialog renders its buttons once, on its first update, so this changes the rendered button.
	 * (Not `hidden`: et2-button's own display wins over the [hidden] attribute.)
	 */
	private async _enableResetColumnsButton(dialog : Et2Dialog) : Promise<void>
	{
		const forced = await this._columnsForced();
		await dialog.updateComplete;
		const button = dialog.querySelector(`et2-button[button_id="${Et2Datagrid.RESET_COLUMNS_BUTTON}"]`) as HTMLElement & { disabled : boolean } | null;
		if(!button)
		{
			return;
		}
		if(forced)
		{
			// a forced preference wins over the user's own value, so there is nothing to reset
			button.remove();
		}
		else
		{
			button.disabled = false;
		}
	}

	/**
	 * Has the admin forced the columns of this list?
	 *
	 * Only the server knows: the preferences we have are the effective ones, without their level.
	 * The row template's name is the one a legacy (CSV) column preference was forced under.
	 */
	private async _columnsForced() : Promise<boolean>
	{
		const app = this.getInstanceManager?.()?.app || this.egw()?.app_name?.();
		const rowTemplateId = this._columnPreferenceTemplateId();
		const names = [this._columnPreferenceName(), rowTemplateId && `nextmatch-${rowTemplateId}`].filter(Boolean);
		try
		{
			return !!await this.egw().request("EGroupware\\Api\\Framework::ajax_preference_forced", [app, names]);
		}
		catch(e)
		{
			return false;
		}
	}

	/**
	 * Give up the user's own column layout and show the default again
	 *
	 * Deletes only the user's own value of the column preference: the effective value then falls back,
	 * server-side, to the group's, the admin's default or the forced one (Api\Preferences::delete()),
	 * and if there is none of those, to the columns as the template has them.
	 *
	 * Listeners of the "et2-column-selection-reset" event add their own preferences of the same view
	 * to `detail.prefs` (eg. Et2Nextmatch its letter search), and can wait for `detail.reloaded` to
	 * read their now effective value.
	 */
	async resetColumnPreferences() : Promise<void>
	{
		const key = this._columnPreferenceName();
		const app = this.getInstanceManager?.()?.app || this.egw()?.app_name?.();
		if(this._isColumnPersistenceDisabled() || !key || !app)
		{
			return;
		}
		let reloaded : () => void;
		const detail : Et2DatagridColumnResetDetail = {
			prefs: [{app, name: key}],
			reloaded: new Promise<void>((resolve) => reloaded = resolve)
		};
		this.dispatchEvent(new CustomEvent("et2-column-selection-reset", {detail, bubbles: true, composed: true}));
		try
		{
			await this._deleteOwnPreferences(detail.prefs);
			this._resetColumnsToEffectivePreference(key, app, detail.defaultColumns);
		}
		catch(e)
		{
			// Whatever got deleted is deleted, the columns stay as they are until the next load
			this.egw().message(String(e?.message || e), "error");
		}
		finally
		{
			reloaded();
		}
	}

	/**
	 * Delete the user's own value of the given preferences and load the now effective ones of their apps
	 *
	 * Not egw().set_preference(): it skips the request if the cached value is already empty, and only
	 * drops the cached value, instead of giving us the group's or default one.
	 */
	private async _deleteOwnPreferences(prefs : { app : string, name : string }[]) : Promise<void>
	{
		const apps = new Set<string>();
		// One after the other: each request rewrites the user's whole row of the app, so parallel ones
		// would put back what the others deleted.
		for(const {app, name} of prefs)
		{
			apps.add(app);
			await this.egw().request("EGroupware\\Api\\Framework::ajax_set_preference", [app, name, ""]);
		}
		// The response calls egw.set_preferences() with the app's now effective preferences
		await Promise.all([...apps].map((app) =>
			this.egw().request("EGroupware\\Api\\Framework::ajax_get_preference", [app])));
	}

	/**
	 * Show the columns as the effective column preference has them, with nothing left of the user's own
	 *
	 * @param defaultColumns see Et2DatagridColumnResetDetail.defaultColumns
	 */
	private _resetColumnsToEffectivePreference(key : string, app : string, defaultColumns? : Et2DatagridColumnResetDetail["defaultColumns"])
	{
		// Start from the template's columns: a column the default does not mention keeps its place,
		// width and custom fields there, not the ones the user gave it
		const source = this.templateData?.sourceColumns || this.templateData?.columns || [];
		const sourceIndex = new Map<string, number>(source.map((column, index) => [String(column.key), index]));
		const templateColumns = [...(this.columns || [])]
			.sort((left, right) =>
				(sourceIndex.get(String(left.key)) ?? Number.MAX_SAFE_INTEGER) -
				(sourceIndex.get(String(right.key)) ?? Number.MAX_SAFE_INTEGER))
			.map((column) =>
			{
				(column.header as any)?.resetCustomfieldVisibility?.();
				const templateColumn = source[sourceIndex.get(String(column.key)) ?? -1];
				return templateColumn ? {...column, width: templateColumn.width, hidden: !!templateColumn.hidden} : column;
			});
		if(!this.egw()?.preference?.(key, app) && defaultColumns)
		{
			// No column preference left: the default may be one a listener keeps in a form of its own
			this.columns = defaultColumns(templateColumns);
			this._loadedColumnPreferenceKey = key;
			this.dispatchEvent(new CustomEvent("et2-columns-changed", {
				detail: {columns: this.columns},
				bubbles: true,
				composed: true
			}));
		}
		else
		{
			// ... or apply the now effective preference over them
			this.columns = templateColumns;
			this._loadedColumnPreferenceKey = null;
			this._loadColumnPreferencesIfNeeded();
		}
		this._rebuildCustomfieldColumnStateCache();
		this._ensureTableColSizes();
		this._applyColumnVisibilityToRenderedRows();
		this.requestUpdate();
	}

	/**
	 * Admin-only "save as default/force/reset" action from the column-selection dialog's
	 * `default_preference` select - fires only when the admin actually picked something,
	 * not on every regular save (unlike the legacy dialog's equivalent, which re-saved the
	 * admin's own column selection as their personal preference on every submit regardless).
	 * Bundles this grid's own column-preference key/value with whatever other listeners
	 * (eg. Et2NextmatchAutoRefresh's autorefresh interval) added to `adminPrefs` during the
	 * `et2-column-selection-apply` dispatch above, and hands them to the server as one
	 * exec_id-scoped, admin-gated action - `egw().set_preference()` (used for the regular
	 * per-user save just above) has no concept of preference level (user/default/forced),
	 * so this can't reuse it. Must use this grid's own current column-preference key/value,
	 * not the legacy 'nextmatch-<pref>' string format `Nextmatch::validate()`'s dead
	 * equivalent block wrote - that key is never read back by `_loadColumnPreferencesIfNeeded()`.
	 */
	private _maybeSaveColumnSelectionAsAdminDefault(applyDetail : { values : Record<string, any>, adminPrefs : Record<string, any> })
	{
		const action = applyDetail.values?.default_preference;
		if(!action)
		{
			return;
		}
		const owner = ((this.getRootNode() as ShadowRoot)?.host as any) || this;
		const execId = owner.getInstanceManager?.()?.etemplate_exec_id;
		// full name of the owner: its id inside the namespaces it sits in, eg. "box[nm]"
		const formName = et2_form_name(...(owner.getPath?.() ?? []), owner.id || owner.getAttribute?.("id") || "");
		if(!execId || !formName)
		{
			return;
		}
		const prefs : Record<string, any> = {...applyDetail.adminPrefs};
		const columnsKV = this._columnPreferenceKeyValue();
		if(columnsKV)
		{
			prefs[columnsKV.key] = columnsKV.value;
		}
		if(!Object.keys(prefs).length)
		{
			return;
		}
		this.egw().json(
			"EGroupware\\Api\\Etemplate\\Widget\\Nextmatch::ajax_set_admin_default",
			[execId, formName, prefs, String(action)],
			null, this, true, this
		).sendRequest();
	}

	/**
	 * Handle column selection action from the header button.
	 */
	protected async _handleColumnSelectionClick(event : MouseEvent) : Promise<void>
	{
		await this.openColumnSelection(event);
	}

	/**
	 * Handle a choice from the header's column action menu (only rendered with `filterAction`).
	 */
	private _handleColumnActionSelect(event : CustomEvent) : void
	{
		// Ours alone - nothing above the datagrid should mistake it for one of its own menus.  Stopped
		// on the dropdown, not the menu: the dropdown closes itself on the same event.
		event.stopPropagation();
		switch(event.detail?.item?.value)
		{
			case "columns":
				void this.openColumnSelection();
				break;
			case "filters":
				this.dispatchEvent(new CustomEvent("et2-datagrid-filters"));
				break;
		}
	}

	/**
	 * The header's column action: a button opening the column selection, or - with
	 * `filterAction` - a menu offering both that and the owner's filters.
	 */
	private _columnSelectionTemplate() : TemplateResult | typeof nothing
	{
		if(this.noColumnSelection && !this.filterAction)
		{
			return nothing;
		}
		const columnsLabel = this.egw().lang("select columns");
		if(!this.filterAction)
		{
			return html`
                <div class="dg-colselection" part="column-selection">
                    <et2-button-icon image="list-task" label=${columnsLabel}
                                     @click=${this._handleColumnSelectionClick}
                                     noSubmit
                    ></et2-button-icon>
                </div>
			`;
		}
		const filtersLabel = this.egw().lang("Filters");
		return html`
            <div class="dg-colselection" part="column-selection">
                <sl-dropdown placement="bottom-end" hoist @sl-select=${this._handleColumnActionSelect}>
                    <et2-button-icon slot="trigger" image="three-dots-vertical" noSubmit
                                     label=${this.noColumnSelection ? filtersLabel : this.egw().lang("Columns and filters")}
                    ></et2-button-icon>
                    <sl-menu>
                        ${this.noColumnSelection ? nothing : html`
                            <sl-menu-item value="columns">
                                <sl-icon slot="prefix" name="list-task"></sl-icon>
                                ${columnsLabel}
                            </sl-menu-item>
                        `}
                        <sl-menu-item value="filters">
                            <sl-icon slot="prefix" name=${this.filterActive ? "filter-circle-fill" : "filter-circle"}></sl-icon>
                            ${filtersLabel}
                        </sl-menu-item>
                    </sl-menu>
                </sl-dropdown>
                ${this.filterActive ? html`
                    <span class="dg-colselection__indicator" part="column-selection-indicator"></span>
                ` : nothing}
            </div>
		`;
	}

	/**
	 * Ask the owner widget to open its normal context menu from the empty row.
	 */
	private _handleEmptyStateActionMenuClick(event : MouseEvent)
	{
		event.preventDefault();
		event.stopPropagation();
		const target = event.currentTarget as HTMLElement | null;
		const row = target?.closest?.(".dg-empty-row") as HTMLElement | null;
		(row || target || this).dispatchEvent(new MouseEvent("contextmenu", {
			bubbles: true,
			cancelable: true,
			clientX: event.clientX,
			clientY: event.clientY,
			composed: true
		}));
	}

	private _toggleSelectionOnActiveRow()
	{
		this._selection.toggleSelectionOnActiveRow();
	}

	_updateSelectionFromPointer(rowId : string, rowIndex : number, event : MouseEvent, toggleFromPointer : boolean = false)
	{
		this._selection.updateSelectionFromPointer(rowId, rowIndex, event, toggleFromPointer);
	}

	_moveActiveRow(index : number, focus : boolean)
	{
		this._selection.moveActiveRow(index, focus);
	}

	_focusRowByIndex(index : number, retries : number = 0, allowScroll : boolean = true)
	{
		this._selection.focusRowByIndex(index, retries, allowScroll);
	}

	focusFirstRow()
	{
		if(!this._rowsByIndex.length)
		{
			return;
		}
		this._moveActiveRow(0, true);
	}

	focusRowById(rowId : string)
	{
		const rowIndex = this._rowsByIndex.findIndex((row) => row?.id === rowId);
		if(rowIndex < 0)
		{
			return;
		}
		this._moveActiveRow(rowIndex, true);
	}

	/**
	 * Read-only accessor for the row keyboard/pointer navigation currently considers
	 * "active" (focused). Callers that need to reconcile focus against selection -
	 * e.g. before executing a keyboard shortcut - use this instead of reaching into
	 * the private `activeRowIndex`/`activeRowId` bookkeeping directly.
	 */
	getActiveRowId() : string | null
	{
		return this.activeRowId;
	}

	clearActiveRow()
	{
		this.activeRowIndex = -1;
		this.activeRowId = null;
		this._syncRowAccessibilityState();
		this.requestUpdate();
	}

	/**
	 * Scroll the grid body back to the first row.
	 *
	 * reload() keeps the scroll position, which is right when the same query is refetched, but
	 * not when the caller switches to a different data set (eg. changed filters).
	 */
	scrollToTop()
	{
		const body = this._body;
		if(body)
		{
			body.scrollTop = 0;
		}
	}

	clearSelection(emitSelectionChanged : boolean = true)
	{
		if(!this.selectedRowIds.size && !this.allSelected)
		{
			return;
		}
		this.selectedRowIds.clear();
		this.allSelected = false;
		this._syncRowAccessibilityState();
		this.requestUpdate();
		if(emitSelectionChanged)
		{
			this._emitSelectionChanged();
		}
	}

	/**
	 * Re-stamp selection/active/accessibility state onto the rows currently in the DOM.
	 *
	 * Not private: the row renderer's mutation observer calls this the moment a row node is
	 * (re)mounted, which is the only point where a freshly stamped row and the current
	 * selection can be reconciled without waiting a frame.
	 */
	_syncRowAccessibilityState()
	{
		this._selection.syncRowAccessibilityState();
	}

	private _emitSelectionChanged(replaceSelection : boolean = false)
	{
		this._selection.emitSelectionChanged(replaceSelection);
	}

	/**
	 * Seed datagrid with preloaded rows and skip initial fetch.
	 */
	setInitialRows(rows : any[])
	{
		const mappedRows = (rows || []).map((row, index) => ({
			id: this._rowIdFor(row, index),
			...(this.dataProvider?.getRowData ? {} : {data: row})
		}));
		this._clearRows();
		this.selectedRowIds.clear();
		this.allSelected = false;
		this.anchorRowIndex = -1;
		this.activeRowIndex = -1;
		this.activeRowId = null;
		this.rows = mappedRows;
		this._rowsByIndex = mappedRows.slice();
		this.loading = false;
		this.fetching = false;
		this.displayedRowIds = new Set(mappedRows.map((row) => row.id));
		this._pruneLoadedNonExpandableExpandedRows();
		this.requestUpdate();
		// Symmetric with the fetch path (see et2-loading-done above): preloaded
		// rows are "loaded" too, so consumers (search-result total, drag/drop
		// registration) get the same signal regardless of load path.
		this.dispatchEvent(new CustomEvent("et2-loading-done", {bubbles: true, composed: true}));
	}

	/**
	 * Set up for printing, for a grid whose owner does not do it itself
	 *
	 * Virtualization only renders the rows in the viewport, so print every row instead: load
	 * them all and render them without virtualization.  An owner that prepares printing itself
	 * (Et2Nextmatch picks the rows and columns) has called setPrintRows() already - leave that
	 * alone.  Not reached by etemplate2.print(), the grid lives in its owner's shadow DOM: an
	 * owner with an Et2LazyLoadController gets it called from there.
	 *
	 * @return resolves once the rows are rendered
	 */
	async beforePrint() : Promise<void>
	{
		if(this._printRows)
		{
			return;
		}
		// A (re)load still on its way has no total yet - wait for its first page to know how many
		if(this.total === null)
		{
			await this.loadRowRange(0, this.pageSize - 1);
		}
		if(typeof this.total === "number" && this.total > 0)
		{
			await this.loadRowRange(0, this.total - 1);
		}
		this._printingSelf = true;
		await this.setPrintRows(this.getLoadedRowIds().filter(Boolean));
	}

	/**
	 * Reset after printing, if beforePrint() set up the print rows
	 */
	afterPrint() : void
	{
		if(this._printingSelf)
		{
			this._printingSelf = false;
			this.clearPrintRows();
		}
	}

	/** beforePrint() rendered the print rows, not the owner */
	private _printingSelf = false;

	/**
	 * Render already-fetched rows without virtualization for print output.
	 * The caller owns fetching and must call clearPrintRows() after printing.
	 */
	async setPrintRows(rowIds : string[]) : Promise<void>
	{
		await this._printController.setPrintRows(rowIds);
	}

	/**
	 * Wait for the batched row-upgrade queue to fully drain for print rows.
	 *
	 * Child-widget attributes (eg. an avatar's `fname`/`lname`, or its `image` src)
	 * are resolved from `$row_cont[...]` template placeholders by a frame-throttled
	 * queue (`_processRowUpgradeQueue`) designed to keep normal scrolling responsive -
	 * by design it only processes a small batch per animation frame. A large print
	 * job can need many frames to fully drain, so this explicitly waits for that
	 * queue to empty rather than assuming any fixed delay covers it.
	 */
	async _waitForRowUpgradesToFinish(maxWaitMs = 15000) : Promise<void>
	{
		this._upgradeRenderedRows();
		const start = performance.now();
		while(this._rowRenderer.hasPendingWork && performance.now() - start < maxWaitMs)
		{
			await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
		}
	}

	/** Reserve the full rendered row extent for print fragmentation. */
	public syncPrintFlowHeight() : void
	{
		this._printController.syncPrintFlowHeight();
	}

	/**
	 * Note the scroll position before print preparation changes the layout, for clearPrintRows() to restore.
	 */
	rememberScrollForPrint() : void
	{
		this._printController.rememberScrollPosition();
	}

	/** Restore normal virtualized row rendering after printing. */
	clearPrintRows() : void
	{
		this._printController.clearPrintRows();
	}

	/**
	 * Select exactly one row by id and synchronize visual/accessibility state.
	 */
	selectSingleRow(rowId : string)
	{
		if(!rowId || this.selectionMode === "none")
		{
			return;
		}
		const rowIndex = this._rowsByIndex.findIndex((row) => row?.id === rowId);
		if(rowIndex < 0)
		{
			return;
		}
		this.selectedRowIds = new Set([rowId]);
		this.allSelected = false;
		this.activeRowIndex = rowIndex;
		this.activeRowId = rowId;
		this.anchorRowIndex = rowIndex;
		this._syncRowAccessibilityState();
		this._emitSelectionChanged();
	}

	/**
	 * Reset all grid runtime state including selection and fetch markers.
	 */
	clear()
	{
		this._requestQueue.clear();
		this._clearRows();
		this.total = null;
		this.loading = false;
		this.fetching = false;
		this.fetchFailed = false;
		this.fetchErrorMessage = "";
		this._hasFetchedOnce = false;
		this.selectedRowIds.clear();
		this.allSelected = false;
		this.anchorRowIndex = -1;
		this.activeRowIndex = -1;
		this.activeRowId = null;
	}

	/**
	 * Clear current rows and load from first page.
	 */
	async reload() : Promise<void>
	{
		this._requestQueue.clear();
		this._clearRows();
		// A fetch dispatched for the *previous* query can still be in flight when reload()
		// is called again (eg. two filter changes in quick succession). Its own
		// stale-signature check in _fetchPage() discards that response once it lands, but
		// until then it kept `this.fetching` true - and loadMore() below refuses to queue
		// anything while fetching, silently dropping *this* reload's own request. With
		// nothing left afterwards to trigger a retry, the grid was stuck on `total: null`
		// permanently. Forgetting about that in-flight key (the old fetch settles on its
		// own and self-discards via the signature check) lets this reload's loadMore()
		// call actually dispatch.
		this._requestQueue.clearInFlight();
		this._syncLoadingFromInFlight();
		this.total = null;
		this.fetchFailed = false;
		this.fetchErrorMessage = "";
		this._hasFetchedOnce = false;
		this.allSelected = false;
		await this.loadMore();
	}

	/**
	 * Capture loaded row slots so a virtualized embedded grid can be restored
	 * immediately if its host expanded row is recycled and later rendered again.
	 */
	rowsSnapshot() : Et2DatagridRowsSnapshot
	{
		return {
			rowsByIndex: this._rowsByIndex.slice(),
			total: this.total,
			displayedRowIds: Array.from(this.displayedRowIds),
			hasFetchedOnce: this._hasFetchedOnce
		};
	}

	/**
	 * Restore row data for a recycled embedded child grid without changing its
	 * selection or expansion state. Request/loading/error state is deliberately
	 * transient and is reset rather than restored from the snapshot.
	 */
	restoreRowsSnapshot(snapshot : Et2DatagridRowsSnapshot)
	{
		this._requestQueue.clear();
		this._clearRows();
		this._rowsByIndex = snapshot.rowsByIndex.slice();
		this.rows = this._rowsByIndex.filter(Boolean) as Et2DatagridRow[];
		this.total = snapshot.total;
		this.displayedRowIds = new Set(snapshot.displayedRowIds);
		this._hasFetchedOnce = snapshot.hasFetchedOnce;
		this.loading = false;
		this.fetching = false;
		this.fetchFailed = false;
		this.fetchErrorMessage = "";
		this.requestUpdate();
		this.dispatchEvent(new CustomEvent("et2-loading-done", {bubbles: true, composed: true}));
	}

	/**
	 * Apply a targeted row refresh without forcing a full grid reload.
	 *
	 * The provider decides which rows changed or disappeared; the datagrid only updates
	 * rows it already has materialized locally. `edit` is the exception - see below.
	 */
	async refresh(row_ids : string[], type : Et2DatagridUpdateType) : Promise<void>
	{
		if(!this.dataProvider || this.fetchFailed)
		{
			return;
		}
		if(type === Et2DatagridUpdateTypes.DELETE)
		{
			// Delete is the one case we can satisfy entirely client-side.
			const deletedRowIds = this._normalizeRefreshRowIds(row_ids);
			const neighbours = this.getNeighbours(deletedRowIds);
			// _removeRowsById() silently drops removed ids from selectedRowIds without
			// telling anyone - capture whether a selected/active row is being removed so
			// listeners (e.g. mail's onselect-driven preview pane) can be notified below.
			const selectionAffected = deletedRowIds.some((id) => this.selectedRowIds.has(id) || id === this.activeRowId);
			if(this._removeRowsById(deletedRowIds) > 0)
			{
				this.rows = this._rowsByIndex.filter(Boolean) as Et2DatagridRow[];
				this._finalizeRefreshedRows();
				if(selectionAffected)
				{
					this._emitSelectionChanged();
				}
				this.dispatchEvent(new CustomEvent("et2-rows-deleted", {
					detail: {
						rowIds: deletedRowIds,
						previousRowId: neighbours.previousRowId,
						nextRowId: neighbours.nextRowId
					},
					bubbles: true,
					composed: true
				}));
			}
			return;
		}
		if(type === Et2DatagridUpdateTypes.EDIT)
		{
			// An edit can change the fields a filter checks (eg. a status change matching the
			// active status filter) and can move the row to a new sorted position - both
			// unknown client-side, so always fall back to a full reload rather than a targeted
			// single-row refresh.
			await this.reload();
			return;
		}
		try
		{
			const response = await this.dataProvider.refresh(row_ids, type);
			const changedRows = this._applyRefreshedRows(response, type);
			if(changedRows)
			{
				this._finalizeRefreshedRows();
			}
			await this._refreshEmbeddedChildGrids(row_ids, type);
		}
		catch(e)
		{
			this.egw().debug("error", e.message);
		}
	}

	/**
	 * Pass a targeted refresh on to expanded child grids that render one of the rows
	 *
	 * Refreshing stores the new row data centrally, but each grid only re-renders the rows it holds
	 * itself, so a row shown inside an expanded child grid stays stale unless that grid is told.
	 * Only grids that currently render a row are asked: refreshing `add` or `update` in a grid
	 * that does not have the row yet would insert it there.
	 */
	private async _refreshEmbeddedChildGrids(row_ids : string[], type : Et2DatagridUpdateType) : Promise<void>
	{
		const rowIds = this._normalizeRefreshRowIds(row_ids);
		await Promise.all(this._directEmbeddedChildGrids().map((childGrid) =>
		{
			const rendered = rowIds.filter((rowId) =>
				!!childGrid.shadowRoot?.querySelector(`[data-row-id='${CSS.escape(rowId)}']`));
			return rendered.length ? childGrid.refresh(rendered, type) : undefined;
		}));
	}

	/**
	 * Normalize refresh ids to the same datastore uid format used internally by rendered rows.
	 */
	private _normalizeRefreshRowIds(rowIds : string[]) : string[]
	{
		return Array.from(new Set((rowIds || []).map((rowId) =>
		{
			return this._dataStoreRowIdFor(rowId, true);
		}).filter(Boolean)));
	}

	/**
	 * Merge provider refresh results into the currently loaded row set.
	 *
	 * Refresh updates replace loaded rows in place. `add` refreshes may also prepend newly
	 * visible rows because Nextmatch semantics place new rows at the top of the grid.
	 *
	 * `update` only ever reaches here when the grid IS sorted by the modified-date field -
	 * `Et2Nextmatch.refresh()` converts it to `update-in-place` or `edit` otherwise - so a
	 * matched row is moved to the top (same as `add`) rather than updated at its old index.
	 *
	 * `edit` never reaches here - `refresh()` always routes it to a full `reload()` instead,
	 * since an edit can change the fields a filter checks and can move the row to a new sorted
	 * position, neither of which is knowable client-side from a targeted single-row refresh.
	 */
	private _applyRefreshedRows(result : Et2DatagridRefreshResult, type : Et2DatagridUpdateType) : boolean
	{
		let changed = false;
		const rowsById = new Map((result?.rows || []).map((row) => [row.id, row] as const));
		const insertedRows : Et2DatagridRow[] = [];
		const pulsedRowIds : string[] = [];
		if(rowsById.size)
		{
			if(type === Et2DatagridUpdateTypes.UPDATE)
			{
				const movedRowIds = new Set(rowsById.keys());
				this._rowsByIndex = this._rowsByIndex.filter((row) => !row || !movedRowIds.has(row.id));
				// Drop any row already deleted client-side - this response's request may have
				// started before that delete and only resolved after it (see _deletedRowIds).
				const topRows = (result.rows || [])
					.filter((row) => !this._deletedRowIds.has(row.id))
					.map((row) => this.dataProvider?.getRowData ? {id: row.id} : row);
				this._rowsByIndex.unshift(...topRows);
				topRows.forEach((row) =>
				{
					if(!this.displayedRowIds.has(row.id))
					{
						if(this.total !== null)
						{
							this.total += 1;
						}
						if(this.anchorRowIndex >= 0)
						{
							this.anchorRowIndex += 1;
						}
					}
					this.displayedRowIds.add(row.id);
					this._rowRenderVersionById.set(row.id, (this._rowRenderVersionById.get(row.id) || 0) + 1);
				});
				pulsedRowIds.push(...topRows.map((row) => row.id));
				changed = true;
			}
			else
			{
				for(let index = 0; index < this._rowsByIndex.length; index++)
				{
					const currentRow = this._rowsByIndex[index];
					if(!currentRow)
					{
						continue;
					}
					const refreshedRow = rowsById.get(currentRow.id);
					if(!refreshedRow)
					{
						continue;
					}
					// Preserve the row's current visual position; data was refreshed in the provider/datastore.
					this._rowsByIndex[index] = this.dataProvider?.getRowData ? {id: refreshedRow.id} : refreshedRow;
					this.displayedRowIds.add(refreshedRow.id);
					this._rowRenderVersionById.set(refreshedRow.id, (this._rowRenderVersionById.get(refreshedRow.id) || 0) + 1);
					pulsedRowIds.push(refreshedRow.id);
					changed = true;
				}
			}
			if(type === Et2DatagridUpdateTypes.ADD)
			{
				for(const row of result.rows || [])
				{
					// The second check catches a response whose request started before a
					// delete of this same row and only resolved after it - without it, the
					// row would look exactly like a legitimately new one and get resurrected
					// (see _deletedRowIds).
					if(this.displayedRowIds.has(row.id) || this._deletedRowIds.has(row.id))
					{
						continue;
					}
					insertedRows.push(this.dataProvider?.getRowData ? {id: row.id} : row);
				}
				if(insertedRows.length)
				{
					this._rowsByIndex.unshift(...insertedRows);
					insertedRows.forEach((row) =>
					{
						this.displayedRowIds.add(row.id);
						this._rowRenderVersionById.set(row.id, (this._rowRenderVersionById.get(row.id) || 0) + 1);
					});
					pulsedRowIds.push(...insertedRows.map((row) => row.id));
					if(this.total !== null)
					{
						this.total += insertedRows.length;
					}
					if(this.anchorRowIndex >= 0)
					{
						this.anchorRowIndex += insertedRows.length;
					}
					changed = true;
				}
			}
		}
		if(this._removeRowsById(result?.removedRowIds || []) > 0)
		{
			changed = true;
		}
		if(changed)
		{
			this.rows = this._rowsByIndex.filter(Boolean) as Et2DatagridRow[];
			this._scheduleRenderedRowPulse(pulsedRowIds);
		}
		return changed;
	}

	/**
	 * Remove loaded rows by datastore uid and keep local row/selection counts consistent.
	 */
	private _removeRowsById(rowIds : string[]) : number
	{
		const ids = new Set((rowIds || []).filter(Boolean));
		if(!ids.size)
		{
			return 0;
		}
		let removedCount = 0;
		for(let index = this._rowsByIndex.length - 1; index >= 0; index--)
		{
			const row = this._rowsByIndex[index];
			if(!row || !ids.has(row.id))
			{
				continue;
			}
			// Remove from all local row/selection indexes before the next render pass.
			this._rowsByIndex.splice(index, 1);
			this.displayedRowIds.delete(row.id);
			this._rowRenderVersionById.delete(row.id);
			this.selectedRowIds.delete(row.id);
			this._markRowIdDeleted(row.id);
			removedCount++;
		}
		if(removedCount > 0)
		{
			// The server may not have processed this delete yet: until it has, its pages
			// still report the current total and are retried, see _deleteRefillDeadline.
			// A retry series still running for an earlier delete starts over.
			if(this._deleteRefillTimer !== null)
			{
				window.clearTimeout(this._deleteRefillTimer);
				this._deleteRefillTimer = null;
			}
			this._deleteRefillAttempt = 0;
			if(Date.now() >= this._deleteRefillDeadline)
			{
				this._deleteRefillOutdatedTotals.clear();
			}
			if(this.total !== null)
			{
				this._deleteRefillOutdatedTotals.add(this.total);
			}
			this._deleteRefillDeadline = Date.now() + Et2Datagrid.DELETE_REFILL_WINDOW_MS;
			// The rows after a removed one moved up, so the end of the loaded range is now
			// empty. Those indexes belong to pages already fetched once - forget that, or
			// they are never requested again and stay loading placeholders.
			this._completedRequestKeys.clear();
		}
		if(removedCount > 0 && this.total !== null)
		{
			this.total = Math.max(0, this.total - removedCount);
		}
		return removedCount;
	}

	/**
	 * Remember a row id was explicitly deleted, evicting the oldest entry first if
	 * MAX_DELETED_ROW_IDS is exceeded - a late refresh response arriving further behind
	 * a delete than that (in number of other deletes since, not just elapsed time) isn't
	 * realistic to guard against, and the whole set is cleared on the next full reload
	 * anyway (_clearRows()), so nothing is lost long-term by evicting the oldest here.
	 */
	private _markRowIdDeleted(rowId : string) : void
	{
		this._deletedRowIds.add(rowId);
		if(this._deletedRowIds.size > Et2Datagrid.MAX_DELETED_ROW_IDS)
		{
			const oldest = this._deletedRowIds.values().next().value;
			if(oldest !== undefined)
			{
				this._deletedRowIds.delete(oldest);
			}
		}
	}

	/**
	 * Find the closest displayed rows before and after the supplied rows.  This
	 * is useful for application-specific selection policies and other operations
	 * that need to preserve a user's position without exposing the grid's row
	 * collection.
	 */
	getNeighbours(rowIds : string[]) : {previousRowId : string | null; nextRowId : string | null}
	{
		const deleted = new Set(rowIds);
		const indexes = this._rowsByIndex.reduce((result, row, index) =>
		{
			if(row && deleted.has(row.id))
			{
				result.push(index);
			}
			return result;
		}, [] as number[]);
		if(!indexes.length)
		{
			return {previousRowId: null, nextRowId: null};
		}

		const rowBefore = (start : number, step : number) : string | null =>
		{
			for(let index = start; index >= 0 && index < this._rowsByIndex.length; index += step)
			{
				const row = this._rowsByIndex[index];
				if(row && !deleted.has(row.id))
				{
					return row.id;
				}
			}
			return null;
		};

		return {
			previousRowId: rowBefore(Math.min(...indexes) - 1, -1),
			nextRowId: rowBefore(Math.max(...indexes) + 1, 1)
		};
	}

	/**
	 * Reconcile selection, active row, and accessibility state after local row updates/removals.
	 */
	private _finalizeRefreshedRows()
	{
		if(this.activeRowId)
		{
			const activeIndex = this._rowsByIndex.findIndex((row) => row?.id === this.activeRowId);
			if(activeIndex >= 0)
			{
				this.activeRowIndex = activeIndex;
			}
			else if(this._rowsByIndex.length)
			{
				// Active row disappeared; clamp to a nearby surviving row.
				this.activeRowIndex = Math.min(Math.max(this.activeRowIndex, 0), this._rowsByIndex.length - 1);
				this.activeRowId = this._rowsByIndex[this.activeRowIndex]?.id ?? null;
			}
			else
			{
				this.activeRowIndex = -1;
				this.activeRowId = null;
			}
		}
		if(this.anchorRowIndex >= this._rowsByIndex.length)
		{
			this.anchorRowIndex = this._rowsByIndex.length ? this._rowsByIndex.length - 1 : -1;
		}
		this._reconcileRowRenderState();
		// Rows whose render version just bumped get a fresh DOM node once the virtualizer's own
		// layout pass mounts it - a separate, later async cycle than Lit's updateComplete (the
		// version is part of the row's stable key, so the virtualizer treats it as a new node).
		// Wait for that pass before syncing selection/accessibility classes, or they land on the
		// outgoing node instead of the one that actually stays.
		void Promise.resolve(this._virtualize?.layoutComplete ?? this.updateComplete)
			.then(() => this._syncRowAccessibilityState());
	}

	selectAllRows()
	{
		if(this.selectionMode !== "multiple")
		{
			return;
		}
		this.allSelected = true;
		this.selectedRowIds = new Set(this.rows.map((row) => row.id));
		this._syncRowAccessibilityState();
		this._emitSelectionChanged();
	}

	/**
	 * Datastore row id for every row index, with `null` for indexes that are not
	 * currently loaded.
	 *
	 * The grid keeps only ids in memory (row content lives in egw's UID cache), so this
	 * is the index -> uid mapping a consumer needs to walk the result set in server order
	 * rather than in the arbitrary order rows happen to have been materialized.
	 */
	getLoadedRowIds() : (string | null)[]
	{
		return this._rowsByIndex.map((row) => row?.id ?? null);
	}

	/**
	 * Load every row in the inclusive index range `start`..`end`.
	 *
	 * Ordinary paging is driven by the virtualizer rendering a placeholder for a row the
	 * user scrolled to.  This is for the opposite case: a consumer that needs rows the
	 * user is *not* looking at - filemanager's image gallery pages through the whole
	 * result set while the grid itself stays where it is.
	 *
	 * Resolves once the range is complete, or once fetching stops making progress
	 * (fetch error, or nothing further arrives within the timeout), so a caller can
	 * always await it exactly once instead of polling.
	 */
	async loadRowRange(start : number, end : number) : Promise<void>
	{
		if(!this.dataProvider || this.fetchFailed)
		{
			return;
		}
		const first = Math.max(0, Math.floor(start));
		const last = Math.floor(this.total !== null ? Math.min(end, this.total - 1) : end);
		if(last < first)
		{
			return;
		}
		const rangeLoaded = () =>
		{
			for(let index = first; index <= last; index++)
			{
				if(!this._rowsByIndex[index])
				{
					return false;
				}
			}
			return true;
		};
		const deadline = Date.now() + Et2Datagrid._loadRowRangeTimeoutMs;
		while(!rangeLoaded() && Date.now() < deadline)
		{
			let queued = false;
			const firstChunk = Math.floor(first / this.pageSize) * this.pageSize;
			for(let chunkStart = firstChunk; chunkStart <= last; chunkStart += this.pageSize)
			{
				queued = this._queueChunkRequest(chunkStart, true) || queued;
			}
			// pendingPlaceholderCount, not `loading`: a request queued moments ago (by us or
			// by the virtualizer) is only dispatched after the queue's debounce, so `loading`
			// is still false while it is very much still coming.
			if(!queued && !this.loading && this._requestQueue.pendingPlaceholderCount === 0)
			{
				// Nothing left to ask for and nothing in flight: whatever is still missing
				// is not coming (eg. the server returned a short page), so stop rather than
				// spin until the deadline.
				return;
			}
			if(!await this._whenFetchSettles(deadline))
			{
				return;
			}
		}
	}

	/**
	 * Shift range of the current selection that still holds rows not fetched yet, or null.
	 *
	 * Those rows have no id until fetched, so anything acting on the selection has to fetch
	 * them first and hand them to completePendingSelectionRange(), or it only gets part of it.
	 */
	get pendingSelectionRange() : { start : number, end : number } | null
	{
		return this._selection.pendingRange;
	}

	/** Add the ids fetched for pendingSelectionRange to the selection */
	completePendingSelectionRange(ids : string[])
	{
		this._selection.completePendingRange(ids);
	}

	/**
	 * Stop prefetching the rows of pendingSelectionRange (started shortly after the shift+click),
	 * eg. when an action fetches the rest itself and would otherwise request the same pages.
	 */
	stopSelectionPrefetch()
	{
		this._selection.stopPrefetch();
	}

	/** How long loadRowRange() waits for the rows it asked for before giving up. */
	private static readonly _loadRowRangeTimeoutMs : number = 30000;

	/**
	 * Resolve on the next `et2-loading-done`, or false if fetching failed or `deadline`
	 * passed first.
	 */
	private _whenFetchSettles(deadline : number) : Promise<boolean>
	{
		return new Promise<boolean>((resolve) =>
		{
			let timer = 0;
			const finish = (settled : boolean) =>
			{
				window.clearTimeout(timer);
				this.removeEventListener("et2-loading-done", onDone);
				this.removeEventListener("et2-loading-error", onError);
				resolve(settled);
			};
			const onDone = () => finish(true);
			const onError = () => finish(false);
			this.addEventListener("et2-loading-done", onDone);
			this.addEventListener("et2-loading-error", onError);
			timer = window.setTimeout(() => finish(false), Math.max(0, deadline - Date.now()));
		});
	}

	/**
	 * Trigger next page load when allowed by current state.
	 */
	loadMore()
	{
		if(!this.dataProvider || this.fetchFailed)
		{
			return;
		}
		if(this.fetching)
		{
			return;
		}
		const start = 0;
		if(this.total !== null && start >= this.total)
		{
			return;
		}
		this._queueChunkRequest(start);
	}

	/**
	 * Extract template-provided loader content for state rendering.
	 */
	private _loaderHtml() : string
	{
		const loaderTemplate = this.templateData?.loaderTemplate;
		if(!loaderTemplate)
		{
			return "";
		}
		return loaderTemplate.innerHTML || "";
	}

	/**
	 * Extract template-provided no-results content for state rendering.
	 */
	private _noResultsHtml() : string
	{
		const noResultsTemplate = this.templateData?.noResultsTemplate;
		if(!noResultsTemplate)
		{
			return "";
		}
		return noResultsTemplate.innerHTML || "";
	}


	/**
	 * Resolve high-level visual state (loading, error, missing template, empty).
	 */
	private _stateTemplate() : TemplateResult | null
	{
		const hasTemplate = !!this.templateData?.rowTemplate || this.columns.length > 0;
		const hasRows = this.rows.length > 0 || this._requestQueue.pendingPlaceholderCount > 0 || (this.total !== null && this.total > 0);
		const initialLoading = this.configurationLoading || (this.fetching && !hasRows);
		const noTemplate = !this.configurationLoading && !hasTemplate;
		const fetchFailed = this.fetchFailed;
		const noRows = !hasRows && !this.fetching && !fetchFailed && !noTemplate;

		if(initialLoading)
		{
			return html`
                <div class="dg-state dg-state--loading" part="state">
					${!this.configurationLoading && this.templateData?.loaderTemplate
			          ? html`${unsafeHTML(this._loaderHtml())}`
			          : this._et2LoadingTemplate()}
				</div>
			`;
		}
		if(fetchFailed)
		{
			const message = this.fetchErrorMessage || this.egw().lang("Unable to load rows. Please try again.");
			return html`
                <div class="dg-state dg-state--error" part="state">${this._et2ErrorTemplate(message)}</div>`;
		}
		if(noTemplate)
		{
			if(!this._loggedMissingTemplateWarning)
			{
				this._loggedMissingTemplateWarning = true;
				this.egw()?.debug?.("warn", "Et2Datagrid: No row template configured", {
					templateData: !!this.templateData,
					rowTemplate: !!this.templateData?.rowTemplate,
					columnCount: this.columns?.length || 0
				});
			}
			return html`
				<div class="dg-state" part="state">
					<sl-alert variant="primary" open>
						<sl-icon slot="icon" name="layout-text-window-reverse"></sl-icon>
						<strong>${this.egw().lang("No row template configured")}</strong><br/>
                        ${this.egw().lang("Set a template or provide row/columns slots.")}
					</sl-alert>
				</div>
			`;
		}
		if(noRows)
		{
			const emptyStateText = this.emptyStateText || this.egw().lang("No entries to display");
			if(this.templateData?.noResultsTemplate)
			{
				return html`
					<div class="dg-state dg-state--empty" part="state">
						${unsafeHTML(this._noResultsHtml())}
					</div>
				`;
			}
			return html`
				<div class="dg-state dg-state--empty" part="state">
					<slot name="noResults">
						<div class="dg-empty-row" role="row">
							<div class="dg-empty-cell" role="gridcell">
								${emptyStateText}
							</div>
							${this.emptyStateActionMenu ? html`
								<et2-button-icon
										class="dg-empty-action-menu"
										part="state-action-menu"
										image="three-dots-vertical"
										label=${this.egw().lang("Actions")}
										noSubmit
										@click=${this._handleEmptyStateActionMenuClick}
								></et2-button-icon>
							` : nothing}
						</div>
					</slot>
				</div>
			`;
		}
		this._loggedMissingTemplateWarning = false;
		return null;
	}

	_isTileView() : boolean
	{
		return this.view === "tile";
	}

	/**
	 * @lit-labs/virtualizer's FlowLayout defaults to a fixed 1000px prefetch
	 * overhang on top of the visible viewport when deciding how many
	 * row-indices to materialize. For small, uniform rows that alone can push
	 * past a page's worth of rows with no row-height estimate ever being
	 * wrong - eg. a 780px viewport with 33px rows needs (780+1000)/33 ≈ 54
	 * rows, exceeding a 50-row initial page - forcing an avoidable second
	 * fetch immediately on load.
	 *
	 * Only applied before the user has actually scrolled this grid
	 * (`_bodyScrollVersion === 0`, incremented solely by the real "scroll"
	 * listener) - a flat reduction here regressed a real scroll/hydration
	 * test (Et2Datagrid.test.ts "hydrates newly realized rows..."), which
	 * scrolls a considerable distance in one jump and depends on the
	 * library's original large overhang to bring the destination row into
	 * range in a single step. That's a materially different situation from
	 * the initial-load-with-no-interaction-yet case this exists to fix, so
	 * the reduction only applies pre-scroll; once real scrolling starts,
	 * this reverts to the library's own default so prefetch-ahead behavior
	 * stays exactly as tested.
	 *
	 * Budgeted at half a page's worth of rows (viewport + overhang), rather
	 * than shaving just one or two rows off a full page as earlier attempts
	 * here did. Those narrower margins were live-observed to still land on
	 * chunk `pageSize` (eg. row 50 of a 50-row page) even once
	 * `rowHeightEstimatePx` had genuinely settled to the correct value: the
	 * virtualizer's own internal average row size and viewport dimension
	 * (FlowLayout's `_metricsCache`/`_viewDim1`) are measured from actual
	 * rendered geometry and can differ from `rowHeightEstimatePx` and
	 * `this._body.clientHeight` by enough (a couple of percent each) to
	 * close a one-or-two-row gap - there is no exact row count that is
	 * guaranteed safe against that drift, only a comfortably wide one. Half a
	 * page still gives meaningful prefetch-ahead buffer while leaving enough
	 * slack that this measurement drift cannot push the real range into the
	 * next chunk. Requires `rowHeightEstimatePx` to actually be correct -
	 * see _measurableRenderedRows()'s upgraded-row filter for a bug that let
	 * it stay stuck at the pre-measurement default even after being marked
	 * "measured".
	 */
	private _tableOverhangPx() : number
	{
		if(this._bodyScrollVersion > 0)
		{
			return 1000;
		}
		const viewportPx = this._body?.clientHeight || 0;
		if(!(viewportPx > 0))
		{
			return 1000;
		}
		// Never more than the library's own default.  The overhang is pixels but is filled with
		// whatever rows are rendered at the time, and until the first page arrives that is 35px
		// placeholders, not real rows: half a page of 3800px rows (a long description) is ~95000px,
		// ~2700 placeholders, each asking for its page.  A row cap bounds the estimate, not that.
		return Math.min(1000, Math.max(0, Math.floor(this.pageSize / 2) * this.rowHeightEstimatePx - viewportPx));
	}

	private _tileLayoutConfig()
	{
		const layout = this.templateData?.tileLayout || {};
		const defaultWidth = this._lengthToPx(DEFAULT_TILE_LAYOUT.width) || 150;
		const defaultHeight = this._lengthToPx(DEFAULT_TILE_LAYOUT.height) || 120;
		const width = this._lengthToPx(layout.width || DEFAULT_TILE_LAYOUT.width) || defaultWidth;
		const height = this._lengthToPx(layout.height || DEFAULT_TILE_LAYOUT.height) || defaultHeight;
		return grid(<any>{
			itemSize: {
				width: `${width}px`,
				height: `${height}px`
			},
			gap: layout.gap || DEFAULT_TILE_LAYOUT.gap,
			padding: layout.padding || DEFAULT_TILE_LAYOUT.padding,
			flex: {preserve: "height"},
			justify: "start"
		});
	}

	/**
	 * Keep a fixed implicit pitch for normal rows and sparse, explicit branch
	 * heights for expanded items. This avoids FlowLayout's average-based scroll
	 * estimates while retaining normal DOM recycling.
	 */
	private _tableLayoutConfig()
	{
		if(!this._usesFixedVirtualizerRowHeight() || !this._sparseVirtualizerLayoutActive)
		{
			return undefined;
		}
		const rowHeight = Math.max(1, this.rowHeightEstimatePx);
		// @lit-labs/virtualizer does not expose a public type for custom FlowLayout
		// configuration. Keep this cast localized until that integration is typed.
		return <any>{
			type: Et2DatagridSparseFlowLayout,
			_itemSize: {
				width: 100,
				height: rowHeight
			},
			// Lit needs a measurement callback to initialize its viewport and keep
			// ResizeObserver delivery active. The sparse layout ignores Flow's
			// resulting averages; this supplies only stable row measurements.
			_measureChildren: (element : Element) =>
			{
				const rect = element.getBoundingClientRect();
				return {
					width: rect.width,
					height: element.classList.contains("dg-row-expanded") ? rect.height : rowHeight,
					marginTop: 0,
					marginRight: 0,
					marginBottom: 0,
					marginLeft: 0
				};
			},
			expandedItemHeights: this._expandedVirtualItemHeights
		};
	}

	/**
	 * Render the visible column header row (or fallback header slot).
	 */
	protected _headerTemplate(visibleColumns:Et2DatagridColumn[])
	{
		const columnsHeaders = html`
            ${visibleColumns.map((column, visibleIndex) =>
            {
                const columnIndex = this.columns.indexOf(column);
                return html`
                    <div class="dg-col ${visibleIndex === 0 ? "dg-col--lead" : ""}" part="column"
						 role="columnheader" title=${column.title}
                         data-column-key=${column.key}>
                        <div class="dg-col-inner">
					${column.header ?? column.title}
                        </div>
                        ${this._isColumnResizeDisabled() ? nothing : html`
                            <div
                                    class="dg-col-resize-handle"
                                    data-column-index=${String(columnIndex)}
                                    role="separator"
                                    aria-orientation="vertical"
                                    aria-label=${this.egw().lang("Resize column")}
                            ></div>
                        `}
                    </div>
                `
            })}
			${this._columnSelectionTemplate()}
		`;
		return html`
            <div class="dg-header" part="header" role="rowgroup">
				${visibleColumns.length > 0 ? columnsHeaders : 	html`<slot name="header"></slot>`}
			</div>
		`;
	}

	/**
	 * Normalize visible custom header nodes once after structure changes.
	 * Template parsing can provide non-HTMLElement XML nodes, so this phase also
	 * normalizes them to real HTML elements before datagrid renders headers.
	 */
	private _prepareVisibleHeaders()
	{
		const seenKeys = new Set<string>();
		for(const column of this.columns || [])
		{
			const key = String(column.key || "");
			if(key)
			{
				seenKeys.add(key);
			}
			const prepared = this._prepareHeaderNode(column.header, key);
			if(prepared && prepared !== column.header)
			{
				column.header = prepared;
			}
		}

		// Drop cached widgets for columns that are no longer present (removed, not just rebuilt).
		for(const key of Array.from(this._headerWidgetsByKey.keys()))
		{
			if(!seenKeys.has(key))
			{
				const stale = this._headerWidgetsByKey.get(key);
				this._headerWidgetsByKey.delete(key);
				try { (stale as any)?.destroy?.(); } catch(e) {}
				try { stale?.remove(); } catch(e) {}
			}
		}
	}

	/**
	 * Ensure headers use the widget creation pipeline when coming from XML nodes.
	 *
	 * A named row template is re-parsed from raw XML on every reload/swap (e.g. InfoLog
	 * switching row templates by type), so the same column key keeps arriving as a fresh,
	 * not-yet-upgraded XML Element. Reuse and update the existing header widget for that key
	 * in place instead of creating another one - otherwise the old instance is never removed
	 * from `_children` and getWidgetById() can keep returning it instead of the current header.
	 */
	private _prepareHeaderNode(header? : Element, key? : string) : Element | null
	{
		if(!header)
		{
			return null;
		}
		if(header instanceof HTMLElement)
		{
			// Slot-sourced (or already-prepared) header - already the live widget/DOM node.
			if(key)
			{
				this._headerWidgetsByKey.set(key, header);
			}
			return header;
		}
		// Legacy widget snuck in?
		const domNode = (header as any).getDOMNode?.(this);
		if(domNode instanceof HTMLElement)
		{
			if(key)
			{
				this._headerWidgetsByKey.set(key, domNode);
			}
			return domNode;
		}

		const tag = header.tagName?.toLowerCase();
		const existing = key ? this._headerWidgetsByKey.get(key) : undefined;
		if(existing && existing.tagName?.toLowerCase() === tag)
		{
			this._updateHeaderWidgetFromXml(existing, header);
			return existing;
		}
		if(existing)
		{
			// Column kept its key but changed widget type - drop the old instance.
			this._headerWidgetsByKey.delete(key);
			try { (existing as any).destroy?.(); } catch(e) {}
			try { existing.remove(); } catch(e) {}
		}

		const created = this.createElementFromNode(header, tag) as unknown as HTMLElement;
		if(key)
		{
			this._headerWidgetsByKey.set(key, created);
		}
		return created;
	}

	/**
	 * Re-apply a fresh XML header node's attributes/content onto an existing header widget.
	 */
	private _updateHeaderWidgetFromXml(widget : HTMLElement, header : Element)
	{
		const attrs = {};
		header.getAttributeNames().forEach(attribute =>
		{
			attrs[attribute] = header.getAttribute(attribute);
		});
		delete (attrs as any).id;

		const widgetAny = widget as any;
		const children = widgetAny.getChildren?.() ?? [];
		for(let i = children.length - 1; i >= 0; i--)
		{
			try { children[i].destroy?.(); } catch(e) {}
			try { children[i].remove?.(); } catch(e) {}
		}
		widgetAny._children?.splice(0, widgetAny._children.length);

		widgetAny.transformAttributes?.(attrs);
		widgetAny.loadFromXML?.(header);
	}

	/**
	 * A non-visible header for accessibility at the top of the table
	 *
	 * @param {Et2DatagridColumn[]} visibleColumns
	 * @return {TemplateResult<1>}
	 * @private
	 */
	private _accessibleHeaderTemplate(visibleColumns:Et2DatagridColumn[])
	{
		return html`
			<td aria-hidden="true"></td>
			${visibleColumns.map((column) => {
			return html`
				<td>
					<div data-id=${column.key}>
						${column.title}
					</div>
				</td>`
		})}`;
	}

	/**
	 * Render datagrid chrome, state messages, and row table.
	 */
	render()
	{
		const visibleColumns = this._visibleColumns();
		const isTileView = this._isTileView();
		const headerTemplate = this.noVisibleHeader || isTileView ? nothing : this._headerTemplate(visibleColumns);
		const stateTemplate = this._stateTemplate();
		const styles = {
			'--column-count' : visibleColumns.length,
			'--column-sizes': this.inheritColumnSizes ? "inherit" : this._columnManager.columnWidths(visibleColumns),
			'--scrollbar-space': `${this._scrollbarSpacePx}px`,
			// A measured main-row pitch is only virtualizer state. Publish the value
			// to row templates only when CSS must enforce a fixed-height contract.
			'--row-height': this._usesFixedVirtualizerRowHeight() ? `${this.rowHeightEstimatePx}px` : undefined,
			'--embedded-virtualized-height': this._embeddedVirtualizedHostHeight ?? undefined
		}
		const rowCount = this._virtualRowCount();
		const embeddedRowCount = this.embeddedVirtualized && !isTileView && this.total !== null ? Math.max(0, this.total) : rowCount;
		// The virtualizer stays attached while printing, but with nothing to render: the print rows
		// are in their own container, whose size would otherwise be taken for the viewport
		const virtualItems = this._printRows ? NO_VIRTUAL_ITEMS : this._getVirtualItems(embeddedRowCount);
		if(isTileView)
		{
			return html`
	            <div class="dg-root" part="base" style=${styleMap(styles)}>
					<!-- Visible header for users -->
					${headerTemplate}
	                ${this._columnResize.helperLeftPx === null || this._columnResize.helperWidthPx === null ? nothing : html`
	                    <div class="dg-resize-helper" part="resize-helper" style=${styleMap({
	                        left: `${this._columnResize.helperLeftPx}px`,
	                        width: `${this._columnResize.helperWidthPx}px`
	                    })}></div>
	                `}

                <div class="dg-body" part="body">
						${stateTemplate}
	                    <div
	                            id="rows"
	                            class="dg-tile-grid"
	                            part="rows"
	                            role="grid"
	                            tabindex="-1"
	                            aria-label=${this.getAttribute("aria-label") || this.getAttribute("label") || "Data grid"}
	                            aria-multiselectable=${String(this.selectionMode === "multiple")}
	                            aria-colcount=${String(1)}
	                            aria-rowcount=${String(this.total ?? this.rows.length)}
	                            ?hidden=${!!stateTemplate}
	                            @keydown=${this._handleTableKeydown}
	                            @pointerdown=${this._handleTablePointerDown}
	                            @pointerup=${this._handleTablePointerUp}
	                            @pointercancel=${this._handleTablePointerCancel}
	                            @click=${this._handleTableClick}
	                    >
	                        ${virtualize({
		                            items: virtualItems,
		                            keyFunction: this._virtualRowKey,
		                            renderItem: this._renderVirtualRow,
		                            layout: this._tileLayoutConfig()
		                        })}
	                    </div>
	                    ${this._printRows ? html`
	                        <div
	                                id="print-rows"
	                                data-lazy-load-ready
	                                class="dg-tile-grid"
	                                part="rows print-rows"
	                                role="grid"
	                                aria-label=${this.getAttribute("aria-label") || this.getAttribute("label") || "Data grid"}
	                        >
	                            ${this._printRows.map((_row, index) => this._renderVirtualRow(index, undefined, false))}
	                        </div>
	                    ` : nothing}
					</div>
				</div>
			`;
		}
		const tableLayout = this._tableLayoutConfig();
		const tableVirtualizerConfig : any = {
			items: virtualItems,
			keyFunction: this._virtualRowKey,
			renderItem: this._renderVirtualRow
		};
		if(tableLayout)
		{
			tableVirtualizerConfig.layout = tableLayout;
		}
		else if(!this.embeddedVirtualized)
		{
			// Top-level grids only - embedded child grids have their own,
			// separately-timing-sensitive settle/reservation dance (see
			// _isEmbeddedInitialLoading()/_virtualRowCount()) that a changed
			// overhang here was observed to disturb, even though this config
			// object has no direct relationship to that logic. No `type` here
			// uses the library's own default FlowLayout, just with a smaller
			// overhang than its 1000px default - see _tableOverhangPx().
			tableVirtualizerConfig.layout = {_overhang: this._tableOverhangPx()};
		}
		return html`
            <div class="dg-root" part="base" style=${styleMap(styles)}>
				<!-- Visible header for users -->
				${headerTemplate}
                ${this._columnResize.helperLeftPx === null || this._columnResize.helperWidthPx === null ? nothing : html`
                    <div class="dg-resize-helper" part="resize-helper" style=${styleMap({
                        left: `${this._columnResize.helperLeftPx}px`,
                        width: `${this._columnResize.helperWidthPx}px`
                    })}></div>
                `}

	                <div class="dg-body" part="body">
					${stateTemplate}
					<table
						part="table"
						role="grid"
						tabindex="-1"
						style=${styleMap(this._expandedBranchTableStyles())}
						aria-label=${this.getAttribute("aria-label") || this.getAttribute("label") || "Data grid"}
						aria-multiselectable=${String(this.selectionMode === "multiple")}
						aria-colcount=${String((visibleColumns.length || this.columns.length || 1) + 1)}
						aria-rowcount=${String(this.total ?? this.rows.length)}
						?hidden=${!!stateTemplate}
						@keydown=${this._handleTableKeydown}
						@pointerdown=${this._handleTablePointerDown}
						@pointerup=${this._handleTablePointerUp}
						@pointercancel=${this._handleTablePointerCancel}
						@click=${this._handleTableClick}
					>
						<!-- Accessible / sizing header -->
						<thead>
							${this._accessibleHeaderTemplate(visibleColumns)}
						</thead>
						<tbody id="rows" part="rows" role="rowgroup">
							${virtualize(tableVirtualizerConfig)}
						</tbody>
						${this._printRows ? html`
							<tbody id="print-rows" data-lazy-load-ready part="rows print-rows" role="rowgroup">
								${this._printRows.map((_row, index) => this._renderVirtualRow(index, undefined, false))}
							</tbody>
						` : nothing}
					</table>
				</div>
			</div>
		`;
	}
}
