import {html, LitElement, nothing, PropertyValues} from "lit";
import type {NextmatchInterface} from "./NextmatchInterfaces";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {state} from "lit/decorators/state.js";
import {Et2Widget, loadWebComponent} from "../Et2Widget/Et2Widget";
import {Et2Datagrid, type Et2DatagridRowsSnapshot} from "../Et2Datagrid/Et2Datagrid";
import {
	Et2DatagridColumn,
	type Et2DatagridColumnResetDetail,
	Et2DatagridDataProvider,
	Et2DatagridExpandedRowContext,
	Et2DatagridExpansionConfig,
	Et2DatagridRowCustomizeContext,
	Et2DatagridTemplateData,
	Et2DatagridUpdateType,
	Et2DatagridUpdateTypes,
	Et2DatagridView
} from "../Et2Datagrid/Et2Datagrid.types";
import {type Et2DatagridColumnSelectionItem, Et2DatagridColumnState} from "../Et2Datagrid/Et2DatagridColumnState";
import {Et2RowProvider} from "../Et2Datagrid/Et2RowProvider";
import {Et2NextmatchDataProvider} from "./Et2NextmatchDataProvider";
import {EgwAction} from "../../egw_action/EgwAction";
import type {EgwActionObject} from "../../egw_action/EgwActionObject";
import {Et2Filterbox} from "../Et2Filterbox/Et2Filterbox";
import {Et2FilterDrawerController, filterDrawerStyles} from "../Et2Filterbox/Et2FilterDrawerController";
import {et2_readonlysArrayMgr} from "../et2_core_arrayMgr";
import {Et2Template} from "../Et2Template/Et2Template";
import {Et2Dialog} from "../Et2Dialog/Et2Dialog";
import {Et2NextmatchActionController} from "./Et2NextmatchActionController";
import {Et2NextmatchAutoRefresh} from "./Et2NextmatchAutoRefresh";
import {Et2LazyLoadController} from "../Et2Widget/Et2LazyLoadController";
import {Et2VfsUpload} from "../Et2Vfs/Et2VfsUpload";
import {
	applyLegacyNextmatchColumnPreferences,
	datagridColumnPreferenceValue,
	type Et2NextmatchResolvedColumn,
	legacyColumnSelectionCsv,
	mapLegacyVisibleKeysToCurrentColumns,
	legacyVisibleCustomfieldNames,
	applyLegacyCustomfieldVisibility,
	showAllCustomfields,
	visibleCustomfieldKeys,
	applyDefaultColumns
} from "./Et2NextmatchColumnPreferences";
import "./Headers/Header";
import "./Headers/SortableHeader";
import "./Headers/CustomfieldsHeader";
import {
	ET2_NEXTMATCH_FILTER_EVENT,
	ET2_NEXTMATCH_SORT_EVENT,
	Et2NextmatchFilterEventDetail,
	Et2NextmatchSortEventDetail
} from "./Headers/events";
import styles from "./Et2Nextmatch.styles";
import rowStyles from "./Et2Nextmatch.row.styles";
import {et2_IInput} from "../et2_core_interfaces";
import {styleMap} from "lit/directives/style-map.js";
import {ref} from "lit/directives/ref.js";

const LETTERSEARCH_SELECTION_ID = "~search_letter~";

type Et2NextmatchPrintState = {
	columns : Et2DatagridColumn[];
	/** Custom field visibility of each customfields header before printing, which setColumns() does not restore */
	customfields : Array<[any, Record<string, boolean>]>;
	orientationStyle : HTMLStyleElement;
};

/** Print options to use instead of asking, see Et2Nextmatch.printOptions */
export type Et2NextmatchPrintOptions = {
	/** "all" for every column the column selection offers, or the column keys to print in that order */
	columns? : "all" | string[];
	/** Maximum number of rows to print */
	rowCount? : number;
	orientation? : "portrait" | "landscape";
};

/**
 * @summary Nextmatch shows entries with filtering and context menus.
 *
 * Et2Nextmatch uses Et2Datagrid to show application entries using a row template.
 * Rows must be read-only, we do not allow inputs in the rows.
 *
 * @event et2-loading-start - Re-emitted from the inner datagrid when row fetching starts.
 * @event et2-loading-done - Re-emitted from the inner datagrid when all fetches complete.
 * @event et2-loading-error - Re-emitted from the inner datagrid when a fetch fails.
 * @event {CustomEvent<{total: string, nextmatch: Et2Nextmatch}>} et2-search-result - Legacy-compatible event emitted after fetch completion.
 * @event {CustomEvent<{selectedRowIds?: string[], activeRowId?: string, allSelected?: boolean, replaceSelection?: boolean}>} et2-selection-changed - Re-emitted from the inner datagrid when row selection changes.
 * @event {CustomEvent<{activeRowId?: string, activeRowIndex?: number}>} et2-active-row-changed - Re-emitted from the inner datagrid when active row focus changes.
 * @event {CustomEvent<{columns: Et2DatagridColumn[]}>} et2-columns-changed - Re-emitted from the inner datagrid when columns change.
 * @event {CustomEvent<{oldFilters: Record<string, any>, activeFilters: Record<string, any>, nm: Et2Nextmatch}>} et2-filter - Cancelable event emitted before active filters are applied.
 * @event {CustomEvent<{rowUid: string, files: File[]}>} et2-filedrop - Native OS file drop onto a row (or empty area). `rowUid` is "" when dropped outside any row. Cancelable: call `event.preventDefault()` in a listener to suppress the framework default (upload + link into the row's VFS link dir) and handle it yourself (e.g. filemanager uploads into the row's folder).
 * @event {CustomEvent<{rowIds: string[], previousRowId: string|null, nextRowId: string|null}>} et2-rows-deleted - Emitted after displayed rows are deleted.  The neighbour ids are captured before deletion for application-specific selection policy.
 * @event refresh - Legacy compatibility event emitted after refresh requests are processed.
 *
 * @slot header - Optional content rendered above the datagrid.
 * @slot footer - Optional content rendered below the datagrid.
 * @slot columns - Slotted column definition used to derive datagrid columns when `template` is not set.
 * @slot row - Slotted row template used to render each datagrid row when `template` is not set.
 * @slot loader - Optional slotted loader content shown while rows are loading.
 * @slot noResults - Optional slotted empty-state content replacing default no-results alert.
 *
 * @csspart header - Wrapper for top header slot content rendered above the grid.
 * @csspart grid - Internal `et2-datagrid` element.
 * @csspart subgrid - Expanded child `et2-datagrid` rendered for expandable rows.
 * @csspart footer - Wrapper for bottom slot content rendered below the grid.
 * @cssproperty [--row-height=3em] - Forwarded to internal datagrid row-height estimate.
 * @cssproperty [--row-cell-max-height=20lh] - Forwarded to internal datagrid row cell max height.  Warning: large values can cause performance problems, see Et2Datagrid.
 * @cssproperty [--meta-column-width=max(var(--sl-spacing-large), 6px)] - Width of leading metadata indicator/expander column.
 */
@customElement("et2-nextmatch")
export class Et2Nextmatch extends Et2Widget(LitElement) implements et2_IInput, NextmatchInterface
{
	/**
	 * Compose Nextmatch host styles from shared Et2Widget styles and local layout styles.
	 */
	static get styles()
	{
		return [
			super.styles,
			filterDrawerStyles,
			styles
		];
	}

	/**
	 * Defaults for settings that nextmatch expects even when the server does not provide them.
	 */
	private static readonly DEFAULT_SETTINGS : Record<string, any> = {action_var: "action"};

	/**
	 * Content from `$content[nm]` contains both nextmatch configuration
	 * and arbitrary app state. Only keep documented nextmatch settings here so
	 * `settings` remains useful for action/filter behaviour without retaining
	 * unrelated content payloads. Active fetch state like `col_filter`,
	 * `searchletter`, `filter`, `filter2`, `cat_id` and `search` is intentionally
	 * omitted and normalized into `_filters` instead - see `FILTER_VALUE_SETTINGS`.
	 */
	private static readonly ALLOWED_SETTINGS : Set<string> = new Set([
		"action_var",
		"actions",
		"columnselection_pref",
		"columns_forced",
		"dataStorePrefix",
		"default_cols",
		"disable_autorefresh",
		"extra_attributes",
		"filter_template",
		"is_parent",
		"is_parent_value",
		"lettersearch",
		"no_columnselection",
		"order",
		"parent_id",
		"placeholder",
		"placeholder_actions",
		"return",
		"row_id",
		"row_modified",
		"rows",
		"select_all",
		"selectcols",
		"selected",
		"sort",
		"start",
		"template",
		"total",
		"view"
	]);

	/**
	 * Simple current-filter-value settings that must land in `_filters` (read by
	 * `Et2NextmatchDataProvider._currentFilters()` for every fetch/push-refresh check), not just
	 * in `settings`. Without this, a filter active from persisted page-load state - rather than
	 * changed via its header control in the current session - is silently missing from the
	 * filters sent with a push/refresh check, so the server has no way to exclude a row that
	 * shouldn't match it. `col_filter` and `searchletter` get the same treatment above, via
	 * dedicated setters.
	 */
	private static readonly FILTER_VALUE_SETTINGS : readonly string[] = ["filter", "filter2", "cat_id", "search"];

	/**
	 * Legacy filter controls use patterned keys such as `filter_label`,
	 * `filter2_no_lang`, and `cat_id_placeholder`. Allow these suffixes for
	 * `filter`, `filter2`, `cat`, and `cat_id` while still rejecting unknown
	 * app-specific content keys.
	 */
	private static readonly ALLOWED_SETTING_SUFFIXES : Set<string> = new Set([
		"aria_label",
		"help",
		"label",
		"no_lang",
		"onchange",
		"placeholder",
		"statustext",
		"widget"
	]);

	/**
	 * Deduplicates deprecation warnings so each legacy API warns only once per session.
	 */
	private static _deprecationWarnings : Set<string> = new Set();

	/** Initial rows data. Can be set directly or via setRows(). */
	@property({type: Array})
	rows : any[] = [];

	/**
	 * Non-row scalars (eg. header totals) found mixed into the initial `rows` attribute,
	 * set aside by transformAttributes() for firstUpdated() to apply once ready.
	 * firstUpdated() is the only reader and nulls it out once applied, so it never
	 * outlives the first update - it does not need clearing anywhere else.
	 */
	private _initialAdditionalData : Record<string, any> | null = null;

	/**
	 * Legacy XET selection handler.  This intentionally does not use the DOM
	 * `onselect` property, whose native Event callback signature conflicts with
	 * nextmatch's legacy `(selectedRowIds, nextmatch)` contract.
	 */
	@property({type: Function, attribute: false})
	legacyOnselect : ((selectedRowIds : string[], nextmatch : Et2Nextmatch) => unknown) | null = null;

	/**
	 * XET file-drop handler.  Return `false` to cancel the framework's
	 * default upload-and-link action
	 */
	@property({type: Function, attribute: false})
	onfiledrop : ((rowUid : string, files : File[]) => unknown) | null = null;

	/**
	 * Template name used to resolve columns and row layout.
	 *
	 * This uses a custom accessor instead of Lit's generated setter so template
	 * changes can mark configuration loading synchronously before the next render.
	 * Without that early flag, the child datagrid can render once with no
	 * template data and log a false missing-template warning during initial load.
	 */
	@property({type: String})
	set template(value : string)
	{
		const oldValue = this.template;
		const nextValue = value || "";
		if(nextValue === oldValue)
		{
			return;
		}
		this._template = nextValue;
		this._templateLoading = true;
		this.requestUpdate("template", oldValue);
	}

	get template() : string
	{
		return this._template;
	}

	/** Optional custom preference name for persisted datagrid column settings. */
	@property({type: String, attribute: "column-preference-name"})
	columnPreferenceName : string = "";

	/**
	 * Print with these options instead of showing the print dialog, eg. to always print a list the same way
	 *
	 * Options left out default to the dialog's defaults: the saved print columns (or the visible ones),
	 * up to 100 rows, portrait.  Nothing is saved as print preference.
	 */
	@property({type: Object, attribute: false})
	printOptions : Et2NextmatchPrintOptions | null = null;

	/**
	 * Optional name for the autorefresh interval preference (`nextmatch-<name>-autorefresh`),
	 * default the row template's. For a nextmatch that switches row templates, and with
	 * them its column preference, but should keep one interval - Mail's vertical and
	 * horizontal layouts.
	 */
	@property({type: String})
	autorefreshPreference : string = "";

	/**
	 * App that owns this nextmatch's rows - used for sort/refresh/lettersearch preference
	 * persistence, row-stylesheet loading and legacy action-manager registration (see
	 * `_getAppName()`). Set this explicitly when a nextmatch is embedded in another app's
	 * page (eg. InfoLog's CRM view inside addressbook) and the owning app can't be inferred
	 * from `template`. Leave unset to fall back to `_getAppName()`'s own resolution.
	 */
	@property({type: String, attribute: "app"})
	appName : string = "";

	private _view : Et2DatagridView = "row";

	/**
	 * Visual layout mode for the inner datagrid. Row is the default.
	 */
	@property({type: String, reflect: true})
	set view(value : Et2DatagridView | string)
	{
		const oldValue = this._view;
		const nextValue = this._normalizeView(value);
		if(nextValue === oldValue)
		{
			return;
		}
		this._view = nextValue;
		this.requestUpdate("view", oldValue);
	}

	get view() : Et2DatagridView
	{
		return this._view;
	}

	/** Optional filter template source (template name, .xet URL, or template element). */
	@property({attribute: false})
	filterTemplate : string | Et2Template | HTMLElement | null = null;

	/**
	 * Show A-Z letter search controls for filtering by leading character.
	 * Users can still turn it off in column selection preferences
	 */
	@property({type: Boolean})
	lettersearch : boolean = false;

	/**
	 * Actual letter-search bar visibility. `lettersearch` remains the settings
	 * capability flag, while this tracks the user-controlled chooser state.
	 */
	private _lettersearchVisible : boolean = true;

	/**
	 * Defer the initial row fetch until this nextmatch is actually being displayed,
	 * instead of loading immediately on connect.  "Displayed" means nothing up the tree
	 * hides it - an inactive `<et2-tab-panel>` (which is `display: none`), an app view
	 * toggled off, a widget still carrying `disabled`/`hidden` - so an app that ships an
	 * empty list and shows it on demand never asks the server for rows nobody looks at.
	 *
	 * Only affects the client-side `reload()` fallback in firstUpdated() - template/column
	 * parsing and any server-preloaded rows/total are unaffected, so headers still render.
	 * That means an app using this must also stop its own server side from shipping rows
	 * (`'num_rows' => 0`), or the preloaded-rows branch runs and there is nothing left to
	 * defer.  Has no effect on a nextmatch that is displayed straight away.
	 */
	@property({type: Boolean})
	lazy : boolean = false;

	/**
	 * Field / column that holds Modified date for entries.
	 * Used for smart refresh.
	 *
	 * @type {string}
	 */
	@property({attribute: false})
	modifiedDateField : string = "";

	/**
	 * Optional override for empty-state headline text.
	 */
	@property({type: String})
	placeholder : string = "";

	/**
	 * Optional list of action ids allowed for placeholder context menu.
	 */
	@property({attribute: false, type: Array})
	placeholderActions : string[] = [];

	/**
	 * Optional list of custom filter attributes that should round-trip through nextmatch fetches.
	 */
	@property({attribute: false, type: Array})
	extraAttributes : string[] = [];

	/**
	 * Server-only. Name of the column to sort by initially, if the user has no
	 * stored sort preference yet and the app didn't set one in PHP. Given
	 * directly on the widget in the template, eg. `<nextmatch order="tr_modified" sort="DESC"/>`.
	 * If omitted, falls back to the `row_modified` field (sorted newest first)
	 * when the app has one set. Read via `$this->attrs['order']` in
	 * `Nextmatch.php` - not a reactive client property, has no effect once the
	 * widget is running in the browser.
	 */
	order? : string;

	/**
	 * Server-only. Direction ('ASC'|'DESC') paired with `order` above. Defaults
	 * to 'ASC' if `order` is given without it.
	 */
	sort? : string;

	/**
	 * Additional nextmatch settings
	 *
	 * Additional customized settings for applications that can't follow the defaults.
	 * Keep this available for action handlers that still use `nextmatch..settings`,
	 * especially the server-defined action variable used by submit actions.
	 */
	@property({attribute: false, type: Object})
	set settings(value : Record<string, any> | string | null | undefined)
	{
		const oldValue = this.settings;
		const settings = this._settingsObject(value);
		delete settings.rows;
		this._normalizeTotalSetting(settings);
		if(typeof settings.view !== "undefined")
		{
			settings.view = this._normalizeView(settings.view);
			this.view = settings.view;
			this._filters.view = settings.view;
		}
		if(typeof settings.col_filter !== "undefined")
		{
			this._setColFilterFilter(settings.col_filter);
			delete settings.col_filter;
		}
		if(typeof settings.searchletter !== "undefined")
		{
			this._setSearchletterFilter(settings.searchletter);
			delete settings.searchletter;
		}
		for(const key of Et2Nextmatch.FILTER_VALUE_SETTINGS)
		{
			this._seedFilterValueSetting(settings, key);
		}
		// Apps still drive the persisted column-preference key through the legacy
		// `columnselection_pref` setting (e.g. to vary it per filter state). Keep that
		// working by forwarding it to the modern `columnPreferenceName` property, which
		// is what Et2Datagrid actually uses for column load/save.
		if(settings.columnselection_pref)
		{
			this._warnDeprecatedOnce(
				"columnselection_pref",
				"Et2Nextmatch settings.columnselection_pref is deprecated, set the `columnPreferenceName` property instead"
			);
			this.columnPreferenceName = String(settings.columnselection_pref);
		}
		this._settings = {
			...Et2Nextmatch.DEFAULT_SETTINGS,
			...settings
		};
		this.requestUpdate("settings", oldValue);
	}

	get settings() : Record<string, any>
	{
		return this._settings;
	}

	/**
	 * Prepared row template and metadata currently bound into the datagrid.
	 */
	@state()
	private _templateData : Et2DatagridTemplateData | null = null;

	private _template : string = "";

	/**
	 * True while a named template is being resolved asynchronously.
	 */
	@state()
	private _templateLoading : boolean = true;

	@state()
	private _rowStylesheets : CSSStyleSheet[] = [rowStyles.styleSheet!];
	private _additionalRowStylesheets : CSSStyleSheet[] = [];

	@state()
	private _hasPlaceholderActions : boolean = false;

	/**
	 * Monotonic token used to ignore stale async template-load completions.
	 */
	private _templateLoadToken : number = 0;

	/**
	 * Template name currently associated with `_templateLoadPromise`.
	 */
	private _templateLoadingName : string | null = null;

	/**
	 * Shared in-flight promise for the current named-template resolution.
	 */
	private _templateLoadPromise : Promise<void> | null = null;

	/**
	 * Builds datagrid row/column configuration from template names or slots.
	 */
	private _rowProvider : Et2RowProvider;

	/**
	 * Translates current filter/template state into datagrid fetch requests.
	 */
	private _dataProvider : Et2NextmatchDataProvider;
	/** Lazily-created child providers keyed by normalized parent row id. */
	private _childDataProviders : Map<string, Et2DatagridDataProvider> = new Map();
	/** Loaded row snapshots for virtualized child grids, keyed by normalized parent row id. */
	private _childGridRowsSnapshots : Map<string, Et2DatagridRowsSnapshot> = new Map();
	/** Tracks expanded subgrids that have already triggered their initial load. */
	private _initializedSubgrids : WeakSet<Et2Datagrid> = new WeakSet();
	/** Controlled expansion state shared with the root datagrid. */
	private _expandedRowIds : Set<string> = new Set();
	/** Controlled expansion state for each rendered child grid, keyed by its parent row id. */
	private _expandedRowIdsByParent : Map<string, Set<string>> = new Map();
	/** Selection state per parent/child grid, merged for legacy action handling. */
	private _selectionByGridId : Map<string, { selectedRowIds : string[]; allSelected : boolean }> = new Map();
	/** One shared empty list: a fresh [] on every render would count as a changed `columns` for the grid. */
	private static readonly NO_COLUMNS : Et2DatagridColumn[] = [];

	/** Current datagrid column state after user preference/resizing changes. */
	private _datagridColumns : Et2DatagridColumn[] | null = null;
	/** Temporary runtime state which must be removed after the browser print dialog closes. */
	private _printState : Et2NextmatchPrintState | null = null;
	/**
	 * Resolves once template columns are first derived (in _applyTemplateData),
	 * so consumers can await columns without polling.  Deliberately NOT tied to
	 * updateComplete: gating Lit readiness on this stalls etemplate2's load.
	 */
	private _resolveColumnsReady : () => void = () => {};
	private _columnsReady : Promise<void> = new Promise((resolve) => { this._resolveColumnsReady = resolve; });
	/** Frozen column snapshots for already-open child grids. */
	private _subgridColumnSnapshots : Map<string, {
		columns : Et2DatagridColumn[];
	}> = new Map();

	/**
	 * Watches slot content so slot-driven templates can be reparsed on changes.
	 */
	private _slotObserver : MutationObserver | null = null;

	/**
	 * Shared in-flight promise for slot-based template parsing.
	 */
	private _slotApplyInFlight : Promise<void> | null = null;

	/**
	 * Tracks which legacy column-preference keys were already migrated once.
	 */
	private _legacyColumnPreferenceApplied : Set<string> = new Set();
	/** Visible column keys requested before template columns are available. */
	private _pendingVisibleColumnKeys : string[] | null = null;

	/**
	 * Active nextmatch filter payload for fetching data.
	 */
	private _filters : Record<string, any> = {col_filter: {}};

	/**
	 * Reentrancy guard for applyFilters() - see its own docblock for why this exists.
	 */
	private _applyingFilters = false;

	/**
	 * Lazily created shared filterbox instance attached near the host app shell.
	 */
	private _filterbox : Et2Filterbox | null = null;

	/**
	 * The filterbox found no filter slot above us (eg. we are in a popup, not in an egw-app), so it
	 * lives in our own drawer, opened from the datagrid's column action.
	 */
	@state()
	private _ownFilterDrawer : boolean = false;

	private _filterDrawer = new Et2FilterDrawerController(this, {
		ignore: ["sort", "view"],
		part: "filter",
		clear: () => this.applyFilters(this._filterDrawer.blank(this._filters))
	});

	/**
	 * Bridges selection, context actions, and drag/drop into the egw_action system.
	 */
	private _actionController : Et2NextmatchActionController;

	/**
	 * Background autorefresh poll - see `Et2NextmatchAutoRefresh` for the design
	 * rationale (interval source, why a tick is a full reload, visibility pausing).
	 */
	private _autoRefresh : Et2NextmatchAutoRefresh;

	/**
	 * Tells us when this nextmatch is actually being displayed, for `lazy` - see
	 * `_whenLazyVisible()`.  Constructed unconditionally (it is one IntersectionObserver
	 * either way), since `lazy` can be set after construction.
	 */
	private _lazyVisible : Et2LazyLoadController;

	/**
	 * Row element currently highlighted as a native file drop target, so we can
	 * move/clear the highlight without thrashing during dragover.
	 */
	private _dropHoverRow : HTMLElement | null = null;

	/**
	 * Count of in-flight OS-file dragenter/leave pairs.  Used to tell an OS
	 * file drag from an action-framework drag, and to keep the highlight while
	 * moving across child elements.  `dataTransfer.files` is empty during
	 * dragover (only populated on drop), so we detect via the `Files` type.
	 */
	private _osFileDragDepth = 0;

	/**
	 * Backing store for the public `settings` property.
	 */
	private _settings : Record<string, any> = {...Et2Nextmatch.DEFAULT_SETTINGS};

	/**
	 * Resolve the internal datagrid instance from shadow DOM.
	 * This is centralized so future render structure changes only need one update.
	 */
	private get _datagrid() : Et2Datagrid | null
	{
		return this.shadowRoot?.querySelector("et2-datagrid") as Et2Datagrid | null;
	}

	/**
	 * Extend the normal widget-tree lookup with the datagrid, e.g. header widgets built from
	 * the row template (like a sum in a column header) are Et2Datagrid's children, not ours.
	 */
	getWidgetById(_id : string)
	{
		return super.getWidgetById(_id) ?? this._datagrid?.getWidgetById(_id) ?? null;
	}

	/**
	 * Current column definitions passed through to the datagrid.
	 * Before a real template is parsed this can come from a placeholder templateData.
	 */
	private get _currentColumns() : Et2DatagridColumn[]
	{
		return this._datagridColumns || this._templateData?.columns || Et2Nextmatch.NO_COLUMNS;
	}

	/**
	 * Resolve a column's `disabled` expression against our content, eg. `@no_customfields`.
	 *
	 * Bound as a field so it can be handed to Et2DatagridColumnState as a plain callback.
	 * Without it every expression counts as "not disabled" and conditional columns leak into
	 * places that are supposed to skip them.
	 */
	private _parseColumnBooleanExpression = (expression : string) : boolean =>
	{
		const mgr = this.getArrayMgr("content");
		return !!mgr?.parseBoolExpression(expression);
	};

	/**
	 * Re-evaluate conditional column visibility against the current content.
	 *
	 * A row template can hide a column with an expression, eg. infolog's
	 * `<column disabled="@no_customfields"/>`, and the server supplies the flag it reads
	 * among the non-numeric keys of the rows response.  Those keys are written straight into
	 * the content array manager, which is not reactive, so the datagrid has to be told that
	 * the answer may have changed.
	 */
	public refreshColumnVisibility()
	{
		this._datagrid?.refreshColumnVisibility();
	}

	/**
	 * Resolves once the template columns have been derived, so consumers (e.g.
	 * filemanager tile view) can await visible columns without polling:
	 *     await nm.whenColumnsReady(); // getValue().selectcols is now populated
	 * This is a side-channel promise, independent of updateComplete, so awaiting
	 * it never blocks or stalls etemplate2's load.
	 */
	public whenColumnsReady() : Promise<void>
	{
		return this._columnsReady;
	}

	/**
	 * Native OS file drops onto a row are surfaced as the `et2-filedrop` event
	 * (`detail: { rowUid: string; files: File[] }`), dispatched on this element
	 * with `bubbles`/`composed` so apps can listen on the widget's DOM node.
	 * `rowUid` is "" when the drop landed outside any row, so the listener can
	 * fall back to the current directory.  Apps do not need to call a setter — a
	 * standard addEventListener is enough, matching the rest of the nextmatch event API.
	 */

	/**
	 * True when the drag carries OS files (as opposed to an action-framework
	 * row drag).  Note `dataTransfer.files` is empty during dragover — only the
	 * `Files` type is exposed — so we test the types, not the file list.
	 */
	private _isOsFileDrag(event : DragEvent) : boolean
	{
		return !!event.dataTransfer?.types?.includes?.("Files");
	}

	/**
	 * Allow a drop only for OS file drags; action-framework drags (no files)
	 * are left to the action system untouched.  Highlights the row under the
	 * pointer as the drop target.  Must run in the capture phase so the action
	 * controller does not swallow the drag first.
	 */
	private _handleFileDragOver = (event : DragEvent) : void =>
	{
		if(!this._isOsFileDrag(event)) return;
		// preventDefault() is what makes the browser accept the drop.
		event.preventDefault();
		const row = this._findDropRowElement(event);
		if(row && row !== this._dropHoverRow)
		{
			this._clearDropHover();
			row.classList.add("drop-hover");
			this._dropHoverRow = row;
		}
	};

	/**
	 * Track OS-file dragenter so we can clear the highlight when the drag
	 * truly leaves the nextmatch (not just moves between child elements).
	 */
	private _handleFileDragEnter = (event : DragEvent) : void =>
	{
		if(this._isOsFileDrag(event)) this._osFileDragDepth++;
	};

	/**
	 * Clear the drop-target highlight when the OS-file drag leaves the
	 * nextmatch entirely (dragleave fires on every child boundary, so we count
	 * enter/leave pairs).
	 */
	private _handleFileDragLeave = (event : DragEvent) : void =>
	{
		if(!this._isOsFileDrag(event)) return;
		this._osFileDragDepth = Math.max(0, this._osFileDragDepth - 1);
		if(this._osFileDragDepth === 0) this._clearDropHover();
	};

	private _clearDropHover() : void
	{
		this._dropHoverRow?.classList.remove("drop-hover");
		this._dropHoverRow = null;
	};

	/**
	 * Emit an `et2-filedrop` event for native OS file drops onto a row, then
	 * apply the framework default (upload + link to the row, gated on the link
	 * registry) unless a consumer cancels it with `event.preventDefault()`.
	 *
	 * The default mirrors the legacy nextmatch `handle_drop`: dropping a file on
	 * a row uploads into that entry's VFS link directory, linking the file to
	 * the entry.  Apps that need different behaviour (e.g. filemanager uploads
	 * into the row's folder instead of linking) listen for `et2-filedrop` and
	 * call `preventDefault()` to suppress the framework default.
	 */
	private _handleFileDrop = async (event : DragEvent) : Promise<void> =>
	{
		const files = event.dataTransfer?.files;
		if(!files || files.length === 0) return;
		event.preventDefault();
		event.stopPropagation();
		const rowElement = this._findDropRowElement(event);
		const rowUid = rowElement?.getAttribute("data-row-id") || "";
		this._clearDropHover();
		this._osFileDragDepth = 0;

		const dropEvent = new CustomEvent("et2-filedrop", {
			detail: {rowUid, files: Array.from(files)},
			bubbles: true,
			composed: true,
			cancelable: true
		});
		this.dispatchEvent(dropEvent);

		// Consumer cancelled (e.g. filemanager's folder upload) -> no default.
		if(dropEvent.defaultPrevented) return;

		await this._defaultFileDrop(rowUid, Array.from(files));
	};

	/**
	 * Framework default for a native OS file drop: upload the files into the
	 * target row's VFS link directory, linking them to that entry.  Only runs
	 * when the app is linkable (`link_get_registry`) and we have a row UID.
	 */
	private async _defaultFileDrop(rowUid : string, files : File[]) : Promise<void>
	{
		if(!rowUid) return;

		const split = rowUid.split("::");
		const to_app = split.shift() || "";
		const to_id = split.join("::");

		// Respect link system settings: only link when the app is registered.
		if(!this.egw().link_get_registry?.(to_app)) return;

		const path = `/apps/${to_app}/${to_id}/`;
		const link = <Et2VfsUpload>loadWebComponent("et2-vfs-upload", {path, multiple: true}, this);
		this.appendChild(link);
		await link.updateComplete;
		files.forEach(file => link.addFile(file));

		// Report results through the standard message bar, typed to upload
		// status.  We listen to the widget's per-file `et2-file-complete` event
		// (dispatched on both success and error) rather than the batch `change`,
		// because `change` fires only after the file is removed from the list
		// and can no longer be inspected.
		let done = 0;
		const total = files.length;
		link.addEventListener("et2-file-complete", (e : CustomEvent) =>
		{
			this.refresh(rowUid, Et2DatagridUpdateTypes.UPDATE_IN_PLACE);

			const file = e.detail?.file;
			const warning = file?.warning;
			if(!e.detail?.success || warning)
			{
				this.egw().message(warning ?? this.egw().lang("Failed to upload %1", file?.fileName ?? ""), "error");
			}
			else
			{
				this.egw().link_title(to_app, to_id, (title) =>
				{
					this.egw().message(this.egw().lang("%1 linked to %2", file?.fileName ?? "", title || rowUid), "success");
				});
			}

			if(++done >= total)
			{
				link.remove();
			}
		});
	}


	private _findDropRowElement(event : DragEvent) : HTMLElement | null
	{
		for(const target of (event.composedPath?.() ?? []))
		{
			if(target instanceof HTMLElement)
			{
				const row = target.closest?.("[data-row-id]") as HTMLElement | null;
				if(row) return row;
			}
		}
		return null;
	}

	constructor()
	{
		super();
		// Keep a runtime reference so module import stays
		void Et2Datagrid;
		if(!this._filters.col_filter || typeof this._filters.col_filter !== "object")
		{
			this._filters.col_filter = {};
		}
		/**
		 * Build helper collaborators once.
		 * They are stateful and reused for the lifetime of the component.
		 */
		this._rowProvider = new Et2RowProvider(this as any);
		this._dataProvider = new Et2NextmatchDataProvider(this as any);
		this._actionController = new Et2NextmatchActionController(this as any);
		this._autoRefresh = new Et2NextmatchAutoRefresh(this);
		this._lazyVisible = new Et2LazyLoadController(this);
	}

	/**
	 * Attach observers once the host is connected.
	 */
	connectedCallback()
	{
		super.connectedCallback();
		this._initSlotObserver();
		this.addEventListener(ET2_NEXTMATCH_SORT_EVENT, this._handleHeaderSortEvent as EventListener);
		this.addEventListener(ET2_NEXTMATCH_FILTER_EVENT, this._handleHeaderFilterEvent as EventListener);
		this.addEventListener("et2-loading-done", this._handleLoadingDone as EventListener);
		this.addEventListener("et2-selection-changed", this._handleSelectionChanged as EventListener);
		this.addEventListener("et2-selection-changed", this._handleLegacyOnselect as EventListener);
		this.addEventListener("et2-filedrop", this._handleLegacyOnfiledrop as EventListener);
		this.addEventListener("et2-active-row-changed", this._handleActiveRowChanged as EventListener);
		this.addEventListener("et2-columns-changed", this._handleDatagridColumnsChanged as EventListener);
		this.addEventListener("et2-column-selection-items", this._handleColumnSelectionItems as EventListener);
		this.addEventListener("et2-column-selection-apply", this._handleColumnSelectionApply as EventListener);
		this.addEventListener("et2-column-selection-reset", this._handleColumnSelectionReset as EventListener);
		this.addEventListener("contextmenu", this._handleContextMenu as EventListener, true);
		this.addEventListener("dblclick", this._handleDoubleClick as EventListener, true);
		this.addEventListener("keydown", this._handleActionShortcut as EventListener, true);
		this.addEventListener("keydown", this._handleKeydown as EventListener);
		this.addEventListener("pointerdown", this._handlePointerDown as EventListener);
		this.addEventListener("pointermove", this._handlePointerMove as EventListener);
		this.addEventListener("pointerup", this._cancelLongPress as EventListener);
		this.addEventListener("pointercancel", this._cancelLongPress as EventListener);
		this.addEventListener("et2-datagrid-enter-expanded-row", this._handleEnterExpandedRow as EventListener);
		this.addEventListener("et2-datagrid-leave-child-grid", this._handleLeaveChildGrid as EventListener);
		this.addEventListener("dragstart", this._handleDragStartCapture as EventListener, true);
		this.addEventListener("dragend", this._cancelLongPress as EventListener, true);
		// Native OS file drops (upload).  Distinct from action-framework drags,
		// which are handled by the action controller.  Captured in the capture
		// phase so the action controller does not swallow the OS file drag.
		this.addEventListener("dragenter", this._handleFileDragEnter as EventListener, true);
		this.addEventListener("dragover", this._handleFileDragOver as EventListener, true);
		this.addEventListener("drop", this._handleFileDrop as EventListener, true);
		this.addEventListener("dragleave", this._handleFileDragLeave as EventListener, true);
	}

	/**
	 * Disconnect observers to avoid stale slot reactions after the widget is detached.
	 */
	disconnectedCallback()
	{
		this._slotObserver?.disconnect();
		this._slotObserver = null;
		this._filterbox?.remove();
		this._filterbox = null;
		this._ownFilterDrawer = false;
		this.removeEventListener(ET2_NEXTMATCH_SORT_EVENT, this._handleHeaderSortEvent as EventListener);
		this.removeEventListener(ET2_NEXTMATCH_FILTER_EVENT, this._handleHeaderFilterEvent as EventListener);
		this.removeEventListener("et2-loading-done", this._handleLoadingDone as EventListener);
		this.removeEventListener("et2-selection-changed", this._handleSelectionChanged as EventListener);
		this.removeEventListener("et2-selection-changed", this._handleLegacyOnselect as EventListener);
		this.removeEventListener("et2-filedrop", this._handleLegacyOnfiledrop as EventListener);
		this.removeEventListener("et2-active-row-changed", this._handleActiveRowChanged as EventListener);
		this.removeEventListener("et2-columns-changed", this._handleDatagridColumnsChanged as EventListener);
		this.removeEventListener("et2-column-selection-items", this._handleColumnSelectionItems as EventListener);
		this.removeEventListener("et2-column-selection-apply", this._handleColumnSelectionApply as EventListener);
		this.removeEventListener("et2-column-selection-reset", this._handleColumnSelectionReset as EventListener);
		this.removeEventListener("contextmenu", this._handleContextMenu as EventListener, true);
		this.removeEventListener("dblclick", this._handleDoubleClick as EventListener, true);
		this.removeEventListener("keydown", this._handleActionShortcut as EventListener, true);
		this.removeEventListener("keydown", this._handleKeydown as EventListener);
		this.removeEventListener("pointerdown", this._handlePointerDown as EventListener);
		this.removeEventListener("pointermove", this._handlePointerMove as EventListener);
		this.removeEventListener("pointerup", this._cancelLongPress as EventListener);
		this.removeEventListener("pointercancel", this._cancelLongPress as EventListener);
		this.removeEventListener("et2-datagrid-enter-expanded-row", this._handleEnterExpandedRow as EventListener);
		this.removeEventListener("et2-datagrid-leave-child-grid", this._handleLeaveChildGrid as EventListener);
		this.removeEventListener("dragstart", this._handleDragStartCapture as EventListener, true);
		this.removeEventListener("dragend", this._cancelLongPress as EventListener, true);
		this.removeEventListener("dragenter", this._handleFileDragEnter as EventListener, true);
		this.removeEventListener("dragover", this._handleFileDragOver as EventListener, true);
		this.removeEventListener("drop", this._handleFileDrop as EventListener, true);
		this.removeEventListener("dragleave", this._handleFileDragLeave as EventListener, true);
		super.disconnectedCallback();
	}

	transformAttributes(attrs)
	{
		// `onselect` is a native HTMLElement property.  Move the legacy XET
		// handler before the generic transformer resolves Function properties.
		if(typeof attrs.onselect !== "undefined")
		{
			attrs.legacyOnselect = attrs.onselect;
			delete attrs.onselect;
		}

		// Process 'settings' into properties
		// We're before namespace creation here, so use attrs.id
		const attrSettings = this._settingsObject(attrs.settings);
		const contentSettings = this._settingsObject(this.getArrayMgr("content").getEntry(attrs.id || 'nm'));
		for(const sourceSettings of [contentSettings, attrSettings])
		{
			this._normalizeTotalSetting(sourceSettings);
			if(typeof sourceSettings.view !== "undefined")
			{
				sourceSettings.view = this._normalizeView(sourceSettings.view);
				this._filters.view = sourceSettings.view;
			}
			if(typeof sourceSettings.col_filter !== "undefined")
			{
				this._setColFilterFilter(sourceSettings.col_filter);
				delete sourceSettings.col_filter;
			}
			if(typeof sourceSettings.searchletter !== "undefined")
			{
				this._setSearchletterFilter(sourceSettings.searchletter);
				delete sourceSettings.searchletter;
			}
			for(const key of Et2Nextmatch.FILTER_VALUE_SETTINGS)
			{
				this._seedFilterValueSetting(sourceSettings, key);
			}
		}
		const settings = this._filterAllowedSettings(contentSettings);
		const mergedSettings = {
			...settings,
			...attrSettings
		};
		if(Object.keys(mergedSettings).length > 0)
		{
			const retainedSettings = {...mergedSettings};
			// Rows and actions are initialized through their own attributes.
			delete retainedSettings.rows;
			delete retainedSettings.actions;
			attrs.settings = retainedSettings;
			Object.assign(attrs, contentSettings);
		}
		if(typeof attrs.searchletter !== "undefined")
		{
			this._setSearchletterFilter(attrs.searchletter);
			delete attrs.searchletter;
		}
		if(typeof attrs.col_filter !== "undefined")
		{
			this._setColFilterFilter(attrs.col_filter);
			delete attrs.col_filter;
		}
		for(const key of Et2Nextmatch.FILTER_VALUE_SETTINGS)
		{
			this._seedFilterValueSetting(attrs, key);
		}
		// Normalize legacy snake_case settings to modern Et2Nextmatch properties.
		for(const [modernKey, legacyKey] of [
			["placeholderActions", "placeholder_actions"],
			["extraAttributes", "extra_attributes"]
		] as const)
		{
			const value = attrs[modernKey] ?? attrs[legacyKey];
			if(typeof value !== "undefined")
			{
				attrs[modernKey] = this._toStringArray(value);
				delete attrs[legacyKey];
			}
		}
		if(typeof attrs.lettersearch !== "undefined")
		{
			attrs.lettersearch = !!attrs.lettersearch;
		}
		if(typeof attrs.view !== "undefined")
		{
			attrs.view = this._normalizeView(attrs.view);
		}
		const rowsSource = typeof attrs.rows !== "undefined" ? attrs.rows : this.getAttribute("rows");
		if(typeof rowsSource === "string")
		{
			try
			{
				attrs.rows = JSON.parse(rowsSource);
			}
			catch(e)
			{
			}
		}
		// The server encodes rows keyed by row id (eg. ts_id), not by a clean 0-based sequence,
		// so PHP's json_encode emits a JSON object (`{"1": {...}, "3": {...}}`) rather than an
		// array whenever a row is ever deleted/skipped - JSON.parse then hands back a plain
		// object, not an array. firstUpdated()'s `this.rows.length` check requires a real array
		// to correctly skip the initial reload when rows were already provided; normalize here
		// rather than downstream, since every other consumer of `rows` also assumes a real array.
		if(attrs.rows && typeof attrs.rows === "object" && !Array.isArray(attrs.rows))
		{
			// Some apps' get_rows callbacks mix UI metadata into the same $rows array as real
			// per-record data, for the legacy row template to consume - string-keyed scalars
			// (timesheet's 'ownerClass'/'pm_integration') but also string-keyed arrays and
			// objects (addressbook's 'customfields'). Only integer-keyed entries are records:
			// that is exactly how the server itself tells the two apart when answering a
			// refresh (`is_int($n)` in Etemplate\Widget\Nextmatch::ajax_get_rows()), and how
			// Et2NextmatchDataProvider.processAdditionalData() picks the metadata back out of
			// a refresh response. Splitting on the key rather than on the value's type matters:
			// a string-keyed array kept as a "row" has no row_id field, so it ends up in the
			// datagrid under its own array index as a blank, unselectable row - and if a real
			// record happens to carry that same id, the real one is then silently dropped as a
			// duplicate and leaves an unfillable placeholder row (reported live 2026-09-17 in
			// addressbook, whose get_rows always sends 'customfields').
			//
			// The metadata is how a refresh sends eg. header totals (timesheet's quantity/price
			// sums) via processAdditionalData() - stash it so firstUpdated() can apply it the
			// same way once the initial rows are set up, instead of just dropping it here. Only
			// worth stashing before firstUpdated() has run: that's the only place
			// _initialAdditionalData is ever read, and it clears the field once applied -
			// collecting more here after that would just leak, unread.
			const rowEntries = Object.entries(attrs.rows as Record<string, any>);
			const isRecordKey = (key : string) => /^\d+$/.test(key);
			if(!this.hasUpdated)
			{
				const additionalData : Record<string, any> = {};
				for(const [key, value] of rowEntries)
				{
					if(!isRecordKey(key))
					{
						additionalData[key] = value;
					}
				}
				if(Object.keys(additionalData).length)
				{
					this._initialAdditionalData = {...(this._initialAdditionalData || {}), ...additionalData};
				}
			}
			attrs.rows = rowEntries
				.filter(([key, row]) => isRecordKey(key) && row && typeof row === "object")
				.map(([, row]) => row);
		}
		super.transformAttributes(attrs);
	}

	/**
	 * Normalize legacy string/object settings into a plain object.
	 */
	private _settingsObject(value : Record<string, any> | string | null | undefined) : Record<string, any>
	{
		return value && typeof value === "object" && !Array.isArray(value) ? {...value} : {};
	}

	private _normalizeTotalSetting(settings : Record<string, any>)
	{
		if(typeof settings.total === "string")
		{
			settings.total = Number(settings.total);
		}
	}

	private _normalizeView(value : string | null | undefined) : Et2DatagridView
	{
		return String(value || "").trim().toLowerCase() === "tile" ? "tile" : "row";
	}

	private _filterAllowedSettings(settings : Record<string, any>) : Record<string, any>
	{
		const allowed : Record<string, any> = {};
		for(const [key, value] of Object.entries(settings))
		{
			if(this._isAllowedSetting(key))
			{
				allowed[key] = value;
			}
		}
		return allowed;
	}

	private _isAllowedSetting(key : string) : boolean
	{
		if(Et2Nextmatch.ALLOWED_SETTINGS.has(key))
		{
			return true;
		}
		const match = key.match(/^(filter2?|cat(?:_id)?)_(.+)$/);
		return !!match && Et2Nextmatch.ALLOWED_SETTING_SUFFIXES.has(match[2]);
	}

	/**
	 * Normalize legacy settings-provided letter search into the active filters.
	 */
	private _setSearchletterFilter(value : any)
	{
		this._filters.searchletter = value && value != "false" ? value : false;
	}

	/**
	 * Normalize legacy settings-provided column filters into the active fetch filters.
	 */
	private _setColFilterFilter(value : any)
	{
		this._filters.col_filter = value && typeof value === "object" && !Array.isArray(value) ? {...value} : {};
	}

	/**
	 * Copy one of `FILTER_VALUE_SETTINGS` out of a settings/attrs source object and into
	 * `_filters`, deleting it from the source so it isn't left duplicated between `settings`
	 * and `_filters` (matching how `col_filter`/`searchletter` are handled above).
	 */
	private _seedFilterValueSetting(source : Record<string, any>, key : string)
	{
		if(typeof source[key] === "undefined")
		{
			return;
		}
		this._filters[key] = source[key];
		delete source[key];
	}

	/**
	 * Initialize legacy nextmatch actions through the action controller.
	 */
	protected _initActions(actions : EgwAction[] | { [id : string] : object })
	{
		this._actionController.initActions(actions);
		this._syncPlaceholderActionAvailability();
	}

	private _syncPlaceholderActionAvailability()
	{
		this._hasPlaceholderActions = this._actionController.hasPlaceholderActions();
	}

	/**
	 * Expose row-target resolution to the legacy action framework's AOI bridge.
	 */
	findActionTarget(event : Event)
	{
		return this._actionController.findActionTarget(event);
	}

	/**
	 * Resolves once `firstUpdated()` has applied the template and seeded sort settings -
	 * deliberately NOT once initial rows have loaded.
	 *
	 * Row loading (`_datagrid.reload()`) and the row stylesheet fetch happen after this
	 * resolves and are intentionally excluded: they're a network round-trip, and nothing
	 * that reacts to overall readiness (focus management, `resize()`, the "load" event)
	 * should be held up waiting for rows to arrive.
	 */
	private _resolveFirstUpdatedComplete : () => void = () => {};
	private _firstUpdatedComplete : Promise<void> = new Promise((resolve) =>
	{
		this._resolveFirstUpdatedComplete = resolve;
	});

	async getUpdateComplete() : Promise<boolean>
	{
		const result = await super.getUpdateComplete();
		await this._firstUpdatedComplete;
		return result;
	}

	/**
	 * Initialize the widget from attributes/template and trigger first load.
	 * We prefer showing provided rows immediately to keep first paint fast.
	 */
	async firstUpdated(changedProperties : PropertyValues)
	{
		super.firstUpdated(changedProperties);
		this._actionController.setPlaceholderActions(this.placeholderActions);
		this._syncPlaceholderActionAvailability();
		this._initializeExtraAttributeFilters();

		try
		{
			// Seed sort from already-known `settings` (populated from attrs/content well
			// before firstUpdated() runs) before awaiting anything below. This needs no
			// template/row data, so there's no reason to delay it
			this._initializeSettingsSort();
		}
		finally
		{
			// Resolve as soon as the minimum is ready, not waiting for template/row loading below.
			this._resolveFirstUpdatedComplete();
		}

		// Everything from here we don't wait for, it will finish on its own.  If needed, you can wait for
		// whenColumnsReady() or listen for the appropriate event.
		if(this.template)
		{
			await this._applyTemplateFromName(this.template);
		}
		else
		{
			await this._applyTemplateFromSlots();
		}
		// Sync any sort headers that just rendered with the sort state seeded above.
		this._updateSortHeaderState();

		// A server-provided settings.total (even 0) means the initial exec already carried
		// the authoritative row count - a genuinely empty result must not be confused with
		// "no data was sent yet" (this.rows.length is 0 either way), or the empty-result
		// case falls through to a redundant client fetch that can race/disagree with the
		// filters the server actually used.
		if(this.rows.length || typeof this.settings?.total === "number")
		{
			this._dataProvider.storeRows(this.rows);
			this._applySettingsTotalToDatagrid();
			this._datagrid?.setInitialRows(this.rows);
			// No need to keep them
			this.rows = [];
		}
		else
		{
			await this._whenLazyVisible();
			await this._datagrid?.reload();
		}
		if(this._initialAdditionalData)
		{
			// Header widgets (eg. sum totals) are built from templateData/columns on the
			// datagrid's own update cycle, which hasn't necessarily run yet at this point.
			await this._datagrid?.updateComplete;
			this._dataProvider.processAdditionalData(this._initialAdditionalData);
			this._initialAdditionalData = null;
		}
	}

	/**
	 * Resolve immediately unless `lazy` is set and this nextmatch is not currently being
	 * displayed - in that case, resolve once it is.  Deferring like this is what keeps an
	 * unopened list free: a nextmatch nobody has looked at never asks the server for rows.
	 *
	 * The "is it displayed" question is `Et2LazyLoadController`'s, not ours: it answers it
	 * from the element itself (`checkVisibility()`), which covers `display: none` anywhere
	 * up the tree without this widget having to know what put it there.  An inactive
	 * `<et2-tab-panel>` is exactly that case (Shoelace gives it `display: none` unless
	 * `[active]`), so a tab panel needs no special handling here - an earlier version
	 * listened for the enclosing `<et2-tabbox>`'s `sl-tab-show` and so covered only tabs.
	 * Being scrolled out of view deliberately does NOT count as hidden, same as it doesn't
	 * for `Et2NextmatchAutoRefresh`: that is a viewport question, not a rendering one.
	 */
	private async _whenLazyVisible() : Promise<void>
	{
		if(!this.lazy)
		{
			return;
		}
		return this._lazyVisible.whenReady;
	}

	/**
	 * React to template changes after initial render.
	 * Template source is mutually exclusive: explicit template name wins over slots.
	 */
	willUpdate(changedProperties : PropertyValues)
	{
		super.willUpdate(changedProperties);
		if(changedProperties.has("settings") || changedProperties.has("lettersearch"))
		{
			this._lettersearchVisible = !this.lettersearch ||
				!!this.egw().preference(this._lettersearchPreferenceKey, this.egw().app_name());
		}
		if(this.lettersearch && !this._lettersearchVisible && this._filters.searchletter)
		{
			this._filters.searchletter = false;
		}
	}

	/**
	 * React to template changes after initial render.
	 * Template source is mutually exclusive: explicit template name wins over slots.
	 */
	updated(changedProperties : PropertyValues)
	{
		super.updated(changedProperties);
		if(changedProperties.has("template"))
		{
			if(this.template)
			{
				this._applyTemplateFromName(this.template);
			}
			else
			{
				this._applyTemplateFromSlots();
			}
		}
		if(changedProperties.has("filterTemplate"))
		{
			this._applyFilterTemplate(this.filterTemplate);
		}
		if(changedProperties.has("placeholderActions"))
		{
			this._actionController.setPlaceholderActions(this.placeholderActions);
			this._syncPlaceholderActionAvailability();
		}
		this._actionController.syncDragDropRegistration();
	}

	/**
	 * Force namespace creation for nested widgets.
	 * Nextmatch behaves as a container and must always scope children.
	 */
	_createNamespace() : boolean
	{
		return true;
	}

	/**
	 * Return the current selection tracked by the action controller.
	 */
	getSelection() : { ids : string[]; all : boolean }
	{
		return this._actionController.getSelection();
	}

	/**
	 * Execute a registered nextmatch action against the supplied or current selection.
	 */
	executeAction(
		actionId : string,
		selection : { ids? : string[]; all? : boolean } = this.getSelection(),
		options? : { nmAction? : string }
	) : boolean
	{
		return this._actionController.executeAction(actionId, selection, options);
	}

	/**
	 * Run an action object of this nextmatch the way a context-menu click would
	 *
	 * Use it when you already hold the action, eg. in a handler that does its own work first and then
	 * hands the action on; with only an action id, use executeAction().
	 *
	 * @param action an action of this nextmatch
	 * @param senders the selected action objects, used for their ids when nothing is selected in the list
	 * @param target the action target, if any
	 * @param selection the rows to run it on, default the current selection
	 */
	runAction(action : EgwAction, senders : EgwActionObject[] = [], target : any = null,
		selection? : { ids : string[]; all : boolean }) : boolean | void
	{
		return this._actionController.runAction(action, senders, target, selection ?? this.getSelection());
	}

	/**
	 * Fetch matching ids up to the requested maximum, showing a cancelable wait dialog.
	 */
	async fetchAllIds(pageSize : number = 200, maxRows : number = Number.POSITIVE_INFINITY) : Promise<string[]>
	{
		// An action handler run by executeWithCompleteSelection() gets the ids collected for it,
		// instead of fetching them all over again
		if(this._collectedProviderIds && maxRows === Number.POSITIVE_INFINITY)
		{
			return [...this._collectedProviderIds];
		}
		return this.fetchIdRange(0, maxRows, pageSize);
	}

	/**
	 * Fetch the provider ids of `count` rows from row `start` on, behind a cancelable wait dialog.
	 *
	 * Rows the grid has fetched already are taken from it; only the gaps between them are
	 * requested, one page at a time. If there are no gaps, there is no request and no dialog.
	 *
	 * Rejects with an AbortError if the user cancels; no further page is requested then.
	 */
	async fetchIdRange(start : number, count : number = Number.POSITIVE_INFINITY, pageSize : number = 200) : Promise<string[]>
	{
		const allLoaded = this._loadedProviderIds(start, count);
		if(allLoaded)
		{
			return allLoaded;
		}
		// Rows not loaded are holes in this sparse array - always index it, never every()/map() it
		const loaded = this._datagrid?.getLoadedRowIds?.() || [];
		const total = this._datagrid?.total;
		let end = typeof total === "number" && total >= 0 ? Math.min(total, start + count) : start + count;
		const ids : string[] = [];
		let offset = start;
		let cancelled = false;
		const dialog = Et2Dialog.show_dialog(
			() =>
			{
				cancelled = true;
			},
			this.egw().lang("Loading"),
			this.egw().lang("please wait..."),
			{},
			[{
				"button_id": Et2Dialog.CANCEL_BUTTON,
				label: this.egw().lang("Cancel"),
				id: "dialog[cancel]",
				image: "cancel"
			}],
			Et2Dialog.INFORMATION_MESSAGE,
			undefined,
			this.egw()
		);
		try
		{
			while(offset < end)
			{
				// take what the grid has already
				while(offset < end && loaded[offset])
				{
					ids.push(this._dataProvider.toProviderRowId(loaded[offset++]));
				}
				if(offset >= end)
				{
					break;
				}
				// request the gap up to the next loaded row, at most a page of it
				let gapEnd = offset;
				while(gapEnd < end && gapEnd - offset < pageSize && !loaded[gapEnd])
				{
					gapEnd++;
				}
				if(cancelled)
				{
					throw new DOMException("Canceled", "AbortError");
				}
				const page = await this._dataProvider.fetchPage(offset, gapEnd - offset);
				if(cancelled)
				{
					throw new DOMException("Canceled", "AbortError");
				}
				if(page.rows.length === 0)
				{
					// A lying/broken `total` that never shrinks toward ids.length would
					// otherwise loop forever here; an empty page is a more reliable
					// end-of-data signal than a server-reported count.
					break;
				}
				ids.push(...page.rows.map((row) => this._dataProvider.toProviderRowId(row.id)));
				if(typeof page.total === "number")
				{
					end = Math.min(page.total, start + count);
				}
				offset += page.rows.length;
			}
			return Array.from(new Set(ids));
		}
		finally
		{
			dialog.destroy();
		}
	}

	/**
	 * Provider ids of `count` rows from row `start` on, if the grid has fetched them all
	 * already, otherwise null.
	 */
	private _loadedProviderIds(start : number, count : number) : string[] | null
	{
		const total = this._datagrid?.total;
		if(typeof total !== "number" || total < 0)
		{
			return null;
		}
		const end = Math.min(total, start + count);
		// Index loop, not every()/map(): rows not loaded are holes in this array, which those skip
		const loaded = this._datagrid.getLoadedRowIds?.() || [];
		const ids : string[] = [];
		for(let index = start; index < end; index++)
		{
			if(!loaded[index])
			{
				return null;
			}
			ids.push(this._dataProvider.toProviderRowId(loaded[index]));
		}
		return ids;
	}

	/** Provider row ids collected for the action handler running right now, see executeWithCompleteSelection() */
	private _collectedProviderIds : string[] | null = null;

	/**
	 * True if the action senders are not the complete selection: "select all" is active, a
	 * shift range holds rows that were not fetched, or the senders are a stale part of the
	 * selection - a context menu keeps the senders from when it was opened, and rows arriving
	 * later in a shift range join the selection after that.
	 */
	selectionIncomplete(senders? : { id : string }[]) : boolean
	{
		const selection = this.getSelection();
		if(this._datagrid?.pendingSelectionRange || selection.all)
		{
			return true;
		}
		if(!senders || senders.length >= selection.ids.length)
		{
			return false;
		}
		const selected = new Set(selection.ids);
		return senders.every((sender) => selected.has(sender?.id));
	}

	/**
	 * Run an action handler with every selected row as its senders.
	 *
	 * The grid only renders the rows in view, so the senders an action is triggered with are
	 * the rendered rows only. With "select all" or a shift range over rows that were never
	 * fetched, handlers working from their senders silently left out all the other rows.
	 * This fetches the missing ids first (fetchIdRange()), so no handler has to care.
	 *
	 * While ids have to be fetched, the user gets fetchIdRange()'s "Loading, please wait" dialog
	 * telling them why the action does not happen yet. Resolves without calling `run` if they
	 * cancel it.
	 */
	async executeWithCompleteSelection(run : (senders : EgwActionObject[]) => any) : Promise<void>
	{
		let providerIds : string[] | null = null;
		try
		{
			const range = this._datagrid?.pendingSelectionRange;
			if(range)
			{
				// take over from the grid's prefetch: fetchIdRange() picks up the rows it already got
				this._datagrid.stopSelectionPrefetch();
				const rangeIds = await this.fetchIdRange(range.start, range.end - range.start + 1);
				this._datagrid.completePendingSelectionRange(rangeIds.map((id) => this._dataProvider.normalizeRowId(id, true)));
			}
			if(this.getSelection().all)
			{
				// no request and no dialog if every row is fetched already
				providerIds = await this.fetchAllIds();
			}
		}
		catch(e)
		{
			if((e as DOMException)?.name === "AbortError")
			{
				return;
			}
			throw e;
		}
		const rowIds = providerIds ?
					   providerIds.map((id) => this._dataProvider.normalizeRowId(id, true)) :
					   this.getSelection().ids;
		const senders = this._actionController.actionObjectsForRows(rowIds);
		this._collectedProviderIds = providerIds;
		try
		{
			run(senders);
		}
		finally
		{
			this._collectedProviderIds = null;
		}
	}

	/**
	 * Prepare the current nextmatch for browser printing.
	 *
	 * The existing XET dialog supplies print-only columns, row count, and page
	 * orientation, unless `printOptions` presets them.  Column/orientation choices
	 * default from `_printPreferenceKey`
	 * (falling back to legacy Nextmatch's `<pref>_print`/`<pref>_print_orientation`
	 * preferences if that's all that exists), and are saved back only to
	 * `_printPreferenceKey` - see that getter for why the legacy keys are never written.
	 */
	async beforePrint() : Promise<void>
	{
		if(this._printState)
		{
			return;
		}
		await this.updateComplete;
		const grid = this._datagrid;
		if(!grid)
		{
			return;
		}
		grid.rememberScrollForPrint();

		const columnState = new Et2DatagridColumnState();
		const columns = columnState.toSelectionItems(this._currentColumns, this._parseColumnBooleanExpression);
		const total = Math.max(0, grid.total ?? grid.rows.length);
		const app = this._getAppName();
		const printDefaults = this._resolvePrintPreferenceDefaults(app);
		// The chooser lists each custom field under its column, so those ids are valid defaults too
		const offeredIds = new Set(columns.flatMap((column) => [column.id, ...(column.customFields || []).map((field) => field.id)]));
		const mappedDefaultIds = (printDefaults.columns || [])
			.map((key) => columnState.encodeSelectionId(key))
			.filter((id) => offeredIds.has(id));
		const defaultColumnIds = mappedDefaultIds.length
			? mappedDefaultIds
			: columns.flatMap((column) => [
				...(column.visibility ? [column.id] : []),
				...(column.customFields || []).filter((field) => field.visibility).map((field) => field.id)
			]);

		let selectedColumns : string[];
		let requestedRows : number;
		let orientation : "portrait" | "landscape";
		if(this.printOptions)
		{
			const options = this.printOptions;
			selectedColumns = (options.columns === "all" ? columns.map((column) => column.id) :
				options.columns?.length ? options.columns : defaultColumnIds)
				.map((column) => String(column).split("___").join(" "))
				.filter(Boolean);
			requestedRows = Math.min(total, Math.max(0, options.rowCount ?? 100));
			orientation = options.orientation === "landscape" ? "landscape" : "portrait";
		}
		else
		{
			const dialog = new Et2Dialog(this.egw());
			dialog.transformAttributes({
				title: this.egw().lang("Print"),
				template: this.egw().link(this.egw().webserverUrl + "/api/templates/default/nm_print_dialog.xet"),
				buttons: Et2Dialog.BUTTONS_OK_CANCEL,
				isModal: true,
				value: {
					content: {
						row_count: Math.min(100, total),
						columns: defaultColumnIds,
						orientation: printDefaults.orientation ?? false
					},
					modifications: {columns: {columns}}
				}
			});
			document.body.append(dialog);
			const [button, value] = await dialog.getComplete();
			if(button !== Et2Dialog.OK_BUTTON)
			{
				// EgwFrameworkApp treats an undefined rejection as an aborted print.
				// Defined errors are handled there and would still open browser print.
				return Promise.reject();
			}

			selectedColumns = ((value as any)?.columns || [])
				.map((column : unknown) => String(column).split("___").join(" "))
				.filter(Boolean);
			requestedRows = Math.min(total, Math.max(0, parseInt((value as any)?.row_count, 10) || 0));
			orientation = (value as any)?.orientation ? "landscape" : "portrait";

			const printKey = this._printPreferenceKey;
			if(printKey)
			{
				try
				{
					this.egw().set_preference(app, printKey, {columns: selectedColumns, orientation});
				}
				catch(e)
				{
				}
			}
		}
		const originalColumns = this._currentColumns.map((column) => ({...column}));
		// The copies above share their header with the live column, and choosing custom fields changes it
		const customfields : Array<[any, Record<string, boolean>]> = originalColumns
			.map((column) => <any>column.header)
			.filter((header) => typeof header?.getCustomfieldVisibility === "function")
			.map((header) => [header, {...header.getCustomfieldVisibility()}]);

		try
		{
			let printColumns = selectedColumns.length
				// Custom fields not chosen are not printed, even those the grid shows right now
				? new Et2DatagridColumnState().applySelectionOrder(originalColumns, selectedColumns, this._parseColumnBooleanExpression, true)
				: originalColumns.filter((column) => !column.hidden);
			this.setColumns(printColumns);
			this.classList.add("print", orientation);
			const orientationStyle = document.createElement("style");
			orientationStyle.media = "print";
			orientationStyle.textContent = `@page { size: ${orientation}; }`;
			document.head.append(orientationStyle);
			this._printState = {columns: originalColumns, customfields, orientationStyle};

			let rowIds = grid.rows.map((row) => row.id);
			if(requestedRows > rowIds.length)
			{
				rowIds = await this.fetchAllIds(200, requestedRows);
			}
			// setPrintRows() can now take a while for a large row count (waiting for
			// images to load and layout to settle - see Et2Datagrid.setPrintRows()),
			// with no dialog of its own the way fetchAllIds() has. Without this, a
			// large print request looks like the UI hung.
			this.egw().loading_prompt("nextmatch-print", true, this.egw().lang("please wait..."), this);
			try
			{
				await grid.setPrintRows(rowIds.slice(0, requestedRows));
			}
			finally
			{
				this.egw().loading_prompt("nextmatch-print", false);
			}
		}
		catch(error)
		{
			this.afterPrint();
			throw error;
		}
	}

	/** Restore normal columns and virtualized rendering after browser printing. */
	afterPrint() : void
	{
		const state = this._printState;
		this._datagrid?.clearPrintRows();
		this.classList.remove("print", "portrait", "landscape");
		if(!state)
		{
			return;
		}
		state.orientationStyle.remove();
		this._printState = null;
		this.setColumns(state.columns);
		state.customfields.forEach(([header, visibility]) => header.setCustomfieldVisibility(visibility));
	}

	selectSingleRow(rowId : string)
	{
		(this._findGridContainingRow(rowId) || this._datagrid)?.selectSingleRow(rowId);
	}

	/** Focus a displayed row and scroll it into view. */
	focusRowById(rowId : string)
	{
		(this._findGridContainingRow(rowId) || this._datagrid)?.focusRowById(rowId);
	}

	/**
	 * Id of whichever row - in the parent grid or an expanded child grid - keyboard/pointer
	 * navigation currently considers active.  `_syncActiveGrid` guarantees at most one grid
	 * has a non-null active row at a time, so the first match found is authoritative.
	 */
	getActiveRowId() : string | null
	{
		return this._datagrid?.getActiveRowId() ||
			this._childGrids().map((grid) => grid.getActiveRowId()).find((rowId) => !!rowId) ||
			null;
	}

	/** Clear the displayed selection without exposing the action controller. */
	clearSelection()
	{
		this._childGrids().forEach((grid) => grid.clearSelection());
		this._datagrid?.clearSelection();
	}

	/**
	 * Forget the keyboard/pointer active row (the one drawn with a focus frame).
	 *
	 * A reload keeps the active row by id, which is right when the same query is refetched. When
	 * the caller switches to a different data set (eg. mail changing folder), call this right
	 * before applyFilters(), so the old id does not come back as a frame on a row that is not
	 * selected. The datagrid picks a new active row once the new rows arrive.
	 */
	clearActiveRow()
	{
		this._childGrids().forEach((grid) => grid.clearActiveRow());
		this._datagrid?.clearActiveRow();
	}

	selectAllRows()
	{
		this._datagrid?.selectAllRows();
	}

	/**
	 * Open the column selection dialog from outside the datagrid header.
	 */
	async openColumnSelection(event? : Event) : Promise<void>
	{
		event?.preventDefault();
		await this.updateComplete;
		await this._datagrid?.openColumnSelection(event);
	}

	/**
	 * Public API to override visible columns programmatically.
	 * Accepts legacy string arrays and normalizes them for datagrid consumption.
	 */
	setColumns(columns : Array<string | Et2DatagridColumn>)
	{
		const currentColumns = this._currentColumns.length ? this._currentColumns : this._datagrid?.columns || [];
		const requestedKeys = (columns || []).filter((column) => typeof column === "string") as string[];
		const hasOnlyStringColumns = requestedKeys.length === (columns || []).length;
		// Favorites and app states from before the columns were converted name columns that no longer exist,
		// eg. each custom field on its own.  Show the column that took their place.
		const mappedKeys = hasOnlyStringColumns && currentColumns.length
			? mapLegacyVisibleKeysToCurrentColumns(requestedKeys, currentColumns) : [];
		if(hasOnlyStringColumns && requestedKeys.length && currentColumns.length && !mappedKeys.length)
		{
			// None of them is a column here, showing none at all is never what was meant
			return;
		}
		const stringColumns = mappedKeys.length ? mappedKeys : requestedKeys;
		if(hasOnlyStringColumns)
		{
			this._pendingVisibleColumnKeys = stringColumns.map((column) => String(column));
		}
		else
		{
			this._pendingVisibleColumnKeys = null;
		}
		const nextColumns = hasOnlyStringColumns && currentColumns.length
			? this._applyVisibleColumnKeys(currentColumns, stringColumns)
			: (columns || []).map((column, index) =>
				typeof column === "string" ? {key: "col" + index, title: column} : column
			);
		this._datagridColumns = nextColumns.map((column) => ({...column}));
		this._subgridColumnSnapshots.clear();
		if(!this._templateData)
		{
			this._templateData = {
				rowTemplate: null,
				rowTemplateXml: null,
				rowTemplateAttrMap: {},
				loaderTemplate: null,
				columns: nextColumns
			};
		}
		if(this._datagrid)
		{
			// Explicit override (favorites, app state restore) - must reach the
			// datagrid without the next update cycle merging the persisted
			// column preference back over this selection.
			this._datagrid.applyExternalColumns(nextColumns.map((column) => ({...column})));
			this._datagrid.requestUpdate();
		}
		if(hasOnlyStringColumns)
		{
			// ... and only the custom fields they listed, all of them if the column is shown without any
			const resolvedColumns = <Et2NextmatchResolvedColumn[]>(this._datagrid?.columns ?? nextColumns);
			const customfieldNames = legacyVisibleCustomfieldNames(requestedKeys);
			if(customfieldNames.length)
			{
				applyLegacyCustomfieldVisibility(resolvedColumns, customfieldNames);
			}
			else if(stringColumns.includes("customfields"))
			{
				showAllCustomfields(resolvedColumns);
			}
		}
		this.dispatchEvent(new CustomEvent("et2-columns-changed", {
			detail: {columns: nextColumns},
			bubbles: true,
			composed: true
		}));
		this.requestUpdate();
	}

	/**
	 * Show the given custom fields in the customfields column, leaving the visibility of the others as it is
	 *
	 * @param names custom field names, without the `#`
	 */
	showCustomfields(names : string[])
	{
		const column = <Et2NextmatchResolvedColumn | undefined>(this._datagrid?.columns ?? [])
			.find((c) => String(c.key) === "customfields");
		const header = column?.header as any;
		if(!column || typeof header?.setCustomfieldVisibility !== "function")
		{
			return;
		}
		const visibility = {...header.getCustomfieldVisibility()};
		const known = names.filter((name) => name in visibility);
		if(!known.length || known.every((name) => visibility[name] === true))
		{
			return;
		}
		known.forEach((name) => visibility[name] = true);
		header.setCustomfieldVisibility(visibility);
		column.customFields = Object.keys(visibility).filter((name) => visibility[name] === true);
		this._datagrid?.requestUpdate();
		this.dispatchEvent(new CustomEvent("et2-columns-changed", {
			detail: {columns: this._datagrid?.columns},
			bubbles: true,
			composed: true
		}));
	}

	/**
	 * Apply a visible-column key list to the current template columns.
	 */
	private _applyVisibleColumnKeys(columns : Et2DatagridColumn[], visibleKeys : string[]) : Et2DatagridColumn[]
	{
		const selected = new Set((visibleKeys || []).map((key) => String(key)));
		return (columns || []).map((column) => ({
			...column,
			hidden: !selected.has(String(column.key || ""))
		}));
	}

	/**
	 * Public API to inject already-fetched rows.
	 * This bypasses first server fetch and is used for fast preloaded lists.
	 */
	setRows(rows : any[])
	{
		this.rows = rows || [];
		this._dataProvider?.clearInitialRowRegistrations?.();
		this._dataProvider.storeRows(this.rows);
		this._applySettingsTotalToDatagrid();
		this._datagrid?.setInitialRows(this.rows);
	}

	/**
	 * Apply the server-provided total before initial rows emit loading-done.
	 * Initial rows are only the preloaded page, not necessarily the full result.
	 */
	private _applySettingsTotalToDatagrid()
	{
		if(this._datagrid && typeof this.settings?.total === "number")
		{
			this._datagrid.total = this.settings.total;
		}
	}

	/**
	 * Nextmatch value used by submits, favourites, and app state.
	 */
	get value() : Record<string, any>
	{
		const value = {
			...this._filters
		};
		// A column the row template disabled for this content (eg. `disabled="@no_customfields"`)
		// is not rendered, so reporting it as selected would save it into favourites and app
		// state as a visible column.
		const selectcols = new Et2DatagridColumnState()
			.visibleColumns(this._currentColumns, this._parseColumnBooleanExpression)
			.flatMap((column) => [String(column.key || ""), ...visibleCustomfieldKeys(column)])
			.filter(Boolean);
		if(this.lettersearch && this._lettersearchVisible)
		{
			selectcols.push("lettersearch");
		}
		if(selectcols.length)
		{
			value["selectcols"] = selectcols;
		}
		return {
			...value,
			...(this._actionController.getActionSubmitValue() || {})
		};
	}

	/**
	 * Get the total number of rows
	 *
	 * @return {number}
	 */
	get totalCount() : number
	{
		return this._datagrid?.total ?? 0;
	}

	/**
	 * True while rows are being fetched, so callers can avoid acting on row indexes
	 * that are about to change.
	 */
	get isLoading() : boolean
	{
		return this._datagrid?.loading ?? false;
	}

	/**
	 * Find the row containing a DOM node, eg. the target of a click on a widget inside a row.
	 *
	 * Rows live in the datagrid's shadow DOM and row widgets have shadow roots of their own,
	 * so neither `closest()` nor `contains()` gets there from an event target on its own -
	 * this walks the composed tree, through shadow hosts, up to this nextmatch.
	 *
	 * `depth` is 0 for a row of this nextmatch's own grid and counts up for each level of
	 * expanded child grid the row sits in, so a caller can tell a top-level row from one in
	 * an expanded branch.
	 *
	 * @param node DOM node inside the row
	 * @return row's datastore id and depth, or null if the node is not inside one of our rows
	 */
	getRowByNode(node : Node | null) : { id : string, depth : number } | null
	{
		let current : Node | null = node;
		let rowElement : HTMLElement | null = null;
		let gridCount = 0;
		while(current && current !== this)
		{
			if(current instanceof HTMLElement)
			{
				if(!rowElement)
				{
					if(current.hasAttribute("data-row-id"))
					{
						rowElement = current;
					}
				}
				else if(current.localName === "et2-datagrid")
				{
					gridCount++;
				}
			}
			current = current.parentNode ?? (<ShadowRoot>current).host ?? null;
		}
		if(current !== this || !rowElement)
		{
			return null;
		}
		return {
			id: rowElement.getAttribute("data-row-id") || "",
			// The row's own grid is one of the crossed grids, so it does not count as depth
			depth: Math.max(0, gridCount - 1)
		};
	}

	/**
	 * Datastore row id for every row index, with `null` for indexes not currently loaded.
	 *
	 * Row content itself stays in egw's UID cache (`egw.dataGetUIDdata()`); this is the
	 * index -> uid mapping needed to walk the result set in server order.
	 */
	getLoadedRowIds() : (string | null)[]
	{
		return this._datagrid?.getLoadedRowIds() ?? [];
	}

	/**
	 * Load rows `start`..`end` (inclusive) without moving the grid, resolving once they
	 * are available.  For consumers that page through the result set independently of
	 * what the user has scrolled to, eg. filemanager's image gallery.
	 */
	async loadRowRange(start : number, end : number) : Promise<void>
	{
		await this._datagrid?.loadRowRange(start, end);
	}

	/**
	 * et2_IInput implementation used by eTemplate submit value collection.
	 */
	getValue() : Record<string, any>
	{
		return this.value;
	}

	isDirty() : boolean
	{
		return false;
	}

	resetDirty()
	{
	}

	isValid() : boolean
	{
		return true;
	}

	/**
	 * Legacy visible-column setter used by favorites and app state restore.
	 * @deprecated Use `setColumns()` instead.
	 */
	set_columns(column_list : string[], _trigger_update = false)
	{
		this._warnDeprecatedOnce("set_columns", "Et2Nextmatch.set_columns() is deprecated, use `setColumns()` instead");
		const requestedColumns = this._toStringArray(column_list);
		if(!requestedColumns.length)
		{
			return;
		}
		const currentColumns = this._currentColumns;
		if(!currentColumns.length)
		{
			return;
		}
		this.setColumns(requestedColumns);
	}

	/**
	 * Refresh given rows for specified change
	 *
	 * Change type parameters allows for quicker refresh then complete server side reload:
	 * - update: request modified data from given rows.  May be moved.
	 * - update-in-place: update row, but do NOT move it, or refresh if uid does not exist
	 * - edit: rows changed, but sorting may be affected.  Full reload.
	 * - delete: just delete the given rows clientside (no server interaction neccessary)
	 * - add: put the new row in at the top, unless app says otherwise
	 *
	 * What actually happens also depends on a general preference "lazy-update":
	 *	default/lazy:
	 *  - add always on top
	 *	- updates on top, if sorted by last modified, otherwise update-in-place
	 *	- update-in-place is always in place!
	 *
	 *	exact:
	 *	- add and update on top if sorted by last modified, otherwise full refresh
	 *	- update-in-place is always in place!
	 *
	 * Nextmatch checks the application callback nm_refresh_index, which has a default implementation
	 * in egw_app.nm_refresh_index().
	 *
	 * @param {string[]|string} _row_ids rows to refresh
	 * @param {?string} _type "update-in-place", "update", "edit", "delete" or "add"
	 *
	 * @see jsapi.egw_refresh()
	 * @see egw_app.nm_refresh_index()
	 * @fires refresh
	 */
	refresh(_row_ids : string[] | string, _type? : Et2DatagridUpdateType)
	{
		// Framework trying to refresh, but nextmatch not fully initialized
		if(!this._datagrid || !this._dataProvider)
		{
			return;
		}
		// No specific rows, just refresh everything
		if(typeof _row_ids == "undefined" || _row_ids === null)
		{
			// applyFilters() will dispatch events as appropriate
			this.applyFilters();

			// Trigger an event so Mail app code can act on it - only Mail listens for this
			this.dispatchEvent(new CustomEvent("refresh", {
				composed: true,
				bubbles: true,
			}));

			return;
		}

		// Make sure we're dealing with arrays
		_row_ids = this._toStringArray(_row_ids);

		// Make some changes in what we're doing based on preference
		let update_pref = this.egw().preference("lazy-update") || 'lazy';
		if(_type == Et2DatagridUpdateTypes.UPDATE && !this._isSortedByModified())
		{
			_type = update_pref == "lazy" ? Et2DatagridUpdateTypes.UPDATE_IN_PLACE : Et2DatagridUpdateTypes.EDIT;
		}
		else if(update_pref == "exact" && _type == Et2DatagridUpdateTypes.ADD && !this._isSortedByModified())
		{
			_type = Et2DatagridUpdateTypes.EDIT;
		}
		if(_type == Et2DatagridUpdateTypes.ADD && !(update_pref == "lazy" || update_pref == "exact" && this._isSortedByModified()))
		{
			_type = Et2DatagridUpdateTypes.EDIT;
		}
		if(typeof _type == 'undefined')
		{
			_type = Et2DatagridUpdateTypes.EDIT;
		}
		// Note: no further "exact" + not-sorted-by-modified override here - the branches above
		// already convert "update"/"add" to "edit" for that combination. An unconditional
		// override here would also clobber "delete" and "update-in-place", both documented as
		// unconditional regardless of preference/sort.

		this._datagrid.refresh(_row_ids, _type).then(() =>
		{
			// Trigger an event so Mail app code can act on it - only Mail listens for this
			this.dispatchEvent(new CustomEvent("refresh", {
				composed: true,
				bubbles: true
			}));
		});
	}

	/** Pending "turn the fresh-known-uids override back off" timer - see _armForceFreshKnownUids(). */
	private _forceFreshKnownUidsIdleTimer : number | null = null;

	/**
	 * How long to keep Et2NextmatchDataProvider's fresh-known-uids override on after the
	 * datagrid last went idle, before assuming a hard reload's page-discovery is done.
	 *
	 * Empirically chosen: Et2Datagrid discovers it needs another page only after measuring
	 * how the previous one rendered (a real layout/paint round-trip, not a fixed constant),
	 * so a plain "reset on first et2-loading-done" can fire in the gap between two pages of
	 * the very same reload.
	 */
	private static readonly FORCE_FRESH_KNOWN_UIDS_IDLE_MS = 1500;

	/**
	 * Removes the datagrid listeners and pending idle timer of the currently armed
	 * fresh-known-uids override - see _armForceFreshKnownUids(). Null while nothing is armed.
	 */
	private _forceFreshKnownUidsCleanup : (() => void) | null = null;

	/**
	 * Turn on Et2NextmatchDataProvider.setForceFreshKnownUids() for a hard reload and keep
	 * it on for as many rounds of page-discovery as the reload's viewport-fill needs, not
	 * just its first fetch.
	 *
	 * `et2-loading-done` fires whenever nothing is currently in flight - which can happen
	 * *between* two pages of the same reload, once page N has landed but before the
	 * datagrid has re-measured and decided it still needs page N+1 to fill the viewport.
	 * Debouncing the actual turn-off (any `et2-loading-start` cancels a pending one) lets
	 * the override survive that gap instead of leaving the next page to fall back to the
	 * stale cache again. The override is turned off FORCE_FRESH_KNOWN_UIDS_IDLE_MS after the
	 * datagrid last went idle (`et2-loading-done` or `et2-loading-error`).
	 *
	 * At most one set of these listeners is attached at a time: arming again while a previous
	 * arm is still active (eg. another hard reload inside the idle window) first removes that
	 * arm's listeners and pending timer, then keeps the override on and starts watching anew.
	 * The listeners are removed again together with turning the override off.
	 */
	private _armForceFreshKnownUids() : void
	{
		this._forceFreshKnownUidsCleanup?.();
		this._dataProvider?.setForceFreshKnownUids?.(true);
		if(this._forceFreshKnownUidsIdleTimer !== null)
		{
			window.clearTimeout(this._forceFreshKnownUidsIdleTimer);
			this._forceFreshKnownUidsIdleTimer = null;
		}
		// Remember the grid the listeners go on, so they are removed from that same element
		const grid = this._datagrid;
		const cleanup = () =>
		{
			grid?.removeEventListener("et2-loading-done", scheduleOff);
			grid?.removeEventListener("et2-loading-error", scheduleOff);
			grid?.removeEventListener("et2-loading-start", cancelOff);
			if(this._forceFreshKnownUidsIdleTimer !== null)
			{
				window.clearTimeout(this._forceFreshKnownUidsIdleTimer);
				this._forceFreshKnownUidsIdleTimer = null;
			}
			if(this._forceFreshKnownUidsCleanup === cleanup)
			{
				this._forceFreshKnownUidsCleanup = null;
			}
		};
		const scheduleOff = () =>
		{
			if(this._forceFreshKnownUidsIdleTimer !== null)
			{
				window.clearTimeout(this._forceFreshKnownUidsIdleTimer);
			}
			this._forceFreshKnownUidsIdleTimer = window.setTimeout(() =>
			{
				this._forceFreshKnownUidsIdleTimer = null;
				this._dataProvider?.setForceFreshKnownUids?.(false);
				cleanup();
			}, Et2Nextmatch.FORCE_FRESH_KNOWN_UIDS_IDLE_MS);
		};
		const cancelOff = () =>
		{
			if(this._forceFreshKnownUidsIdleTimer !== null)
			{
				window.clearTimeout(this._forceFreshKnownUidsIdleTimer);
				this._forceFreshKnownUidsIdleTimer = null;
			}
		};
		grid?.addEventListener("et2-loading-done", scheduleOff);
		grid?.addEventListener("et2-loading-error", scheduleOff);
		grid?.addEventListener("et2-loading-start", cancelOff);
		this._forceFreshKnownUidsCleanup = cleanup;
	}

	/**
	 * Adopt an additional runtime stylesheet into the main and child datagrid row shadow roots.
	 * The stylesheet is retained when template row styles are synchronized again.
	 */
	addRowStylesheet(style : CSSStyleSheet) : void
	{
		if(this._additionalRowStylesheets.includes(style))
		{
			return;
		}
		this._additionalRowStylesheets = [...this._additionalRowStylesheets, style];
		this._syncDatagridRowStylesheets();
	}

	/**
	 * Refresh rows in an expanded child grid without refreshing the root grid.
	 *
	 * @param parentRowId Parent row id whose expanded child grid owns the rows
	 * @param rowIds Row id(s) to refresh inside the child grid
	 * @param type Refresh type
	 * @return true when a rendered child grid was found and refreshed
	 */
	async refreshChildRows(
		parentRowId : string,
		rowIds : string[] | string,
		type : Et2DatagridUpdateType = Et2DatagridUpdateTypes.EDIT
	) : Promise<boolean>
	{
		if(!this._datagrid || !this._dataProvider)
		{
			return false;
		}
		const childGrid = this._findChildGridForParent(parentRowId);
		if(!childGrid)
		{
			return false;
		}
		const rows = this._toStringArray(rowIds);
		if(!rows.length)
		{
			return false;
		}

		await childGrid.refresh(rows, type);
		this.dispatchEvent(new CustomEvent("refresh", {
			composed: true,
			bubbles: true
		}));
		return true;
	}

	/**
	 * Create/attach filterbox once and return it.
	 *
	 * It goes into the nearest ancestor offering a filter slot - egw-app's filter drawer.  Without
	 * one, eg. in a popup, it goes into our own drawer instead, and the datagrid's column action
	 * gets a "Filters" entry to open it, since a popup has no header to put a filter button in.
	 */
	private _ensureFilterbox() : Et2Filterbox
	{
		if(this._filterbox)
		{
			return this._filterbox;
		}
		this._filterbox = <Et2Filterbox><unknown>loadWebComponent("et2-filterbox", {
			exportparts: "filters",
			slot: "filter",
			autoapply: true,
			originalWidgets: this.egw().preference("keep_nm_header", "common") || "replace"
		}, this);
		this._filterbox.nextmatch = <any>this;

		const root = this.getRootNode() as ShadowRoot | Document;
		let host : HTMLElement | null = root instanceof ShadowRoot ? root.host as HTMLElement : this.parentElement;
		let filterParent : HTMLElement | null = host;
		while(filterParent)
		{
			if(filterParent.shadowRoot?.querySelector("slot[name='filter']"))
			{
				break;
			}
			filterParent = filterParent.parentElement;
		}
		filterParent = filterParent || <HTMLElement>host?.closest("egw-app") || null;
		if(filterParent)
		{
			filterParent.append(this._filterbox);
			return this._filterbox;
		}
		// Filters are a view control, not form data: they stay usable in a read-only popup.  The
		// popup's readonlys (eg. `__ALL__`) would otherwise reach the filter template, as an empty
		// perspective falls back to its parent's data, and turn the filters into labels.  An
		// unparented, empty manager answers "editable" for them.
		this._filterbox.readonly = false;
		const readonlys = new et2_readonlysArrayMgr({});
		readonlys.perspectiveData.owner = <any>this._filterbox;
		this._filterbox.setArrayMgr("readonlys", readonlys);
		this.append(this._filterbox);
		this._ownFilterDrawer = true;
		return this._filterbox;
	}

	/**
	 * Our own filter drawer, when the filterbox could not go into an egw-app's (see
	 * _ensureFilterbox()).  Same name as egw-app's.
	 */
	public get filtersDrawer() : any
	{
		return this._ownFilterDrawer ? this._filterDrawer.drawer : null;
	}

	/**
	 * Are any filters set, for the mark on the datagrid's column action?
	 *
	 * Deliberately simple: an app tab asks the app's getFilterInfo(), which knows which of its
	 * filters always carry a default, but a popup has no app tab to ask.  Sort and view are not
	 * filters; anything else that holds a value is.
	 */
	private _hasActiveFilters() : boolean
	{
		return this._filterDrawer.isActive(this._filters);
	}

	/**
	 * Apply current `filterTemplate` source to the shared filterbox instance.
	 */
	private _applyFilterTemplate(template : string | Et2Template | HTMLElement | null)
	{
		if(!template && !this._filterbox)
		{
			return;
		}
		const filterbox = this._ensureFilterbox();
		if(typeof (filterbox as any).setFilterTemplate === "function")
		{
			filterbox.setFilterTemplate(template);
		}
		else
		{
			// Compatibility fallback for stale generated JS not yet rebuilt.
			(filterbox as any).filterTemplate = template;
		}
	}

	/**
	 * Active filter snapshot used by header/filter integrations and action URL expansion.
	 * Use applyFilters() to update filter state.
	 */
	get activeFilters() : Record<string, any>
	{
		return this._filterSnapshot(this._filters);
	}

	/**
	 * Build a stable copy of filters for change comparison.
	 */
	private _filterSnapshot(filters : Record<string, any>) : Record<string, any>
	{
		return Object.entries(filters || {}).reduce((snapshot, [key, value]) =>
		{
			snapshot[key] = this._filterSnapshotValue(value);
			return snapshot;
		}, {} as Record<string, any>);
	}

	/**
	 * Normalize nested filter values for stable comparison.
	 */
	private _filterSnapshotValue(value : any) : any
	{
		if(Array.isArray(value))
		{
			return value.map((entry) => this._filterSnapshotValue(entry));
		}
		if(value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype)
		{
			return this._filterSnapshot(value);
		}
		return value;
	}

	/**
	 * True if a col_filter value should be treated as "not set" - empty string/null/undefined,
	 * an empty array (a multi-select column filter with nothing chosen), or a link-entry style
	 * `{app, id}` value with no id (Et2LinkEntry reports this shape as "cleared" while still
	 * remembering which app was last chosen, so this treats that shape as no filter here rather
	 * than in the widget itself - if filtering by app alone is ever implemented, it'll need its
	 * own explicit representation instead of relying on Et2LinkEntry's current "cleared" shape).
	 */
	private _isEmptyFilterValue(value : any) : boolean
	{
		if(!value)
		{
			return true;
		}
		if(Array.isArray(value))
		{
			return value.length === 0;
		}
		return typeof value === "object" && "app" in value && "id" in value && !value.id;
	}

	/**
	 * Compare two col_filter values for equality.
	 *
	 * Widgets like multi-selects and link-entries hand back a fresh array/object instance
	 * on every read, so comparing with `!==` never stabilizes and applyFilters() sees
	 * "changed" forever even though nothing meaningful did - which, since anything that
	 * reads filters back out of a nextmatch and re-applies them (eg. Et2Filterbox syncing
	 * with its widgets) keeps reacting to that "change", turns into an endless reload loop.
	 */
	private _filterValuesEqual(a : any, b : any) : boolean
	{
		if(a === b)
		{
			return true;
		}
		if(this._isEmptyFilterValue(a) && this._isEmptyFilterValue(b))
		{
			return true;
		}
		if(typeof a === "object" && typeof b === "object" && a !== null && b !== null)
		{
			return JSON.stringify(a) === JSON.stringify(b);
		}
		return false;
	}

	/**
	 * Legacy-compatible filter application entry point.
	 * Merges updates into `activeFilters`, emits cancelable `et2-filter`, and reloads rows by default.
	 *
	 * Reentrancy: dispatching `et2-filter` below runs listeners (eg. Et2Filterbox) synchronously,
	 * which can update a filter widget's `.value` to match the just-applied state - if that
	 * widget's own value setter unconditionally re-fires a "change" event on a purely
	 * programmatic set (found live in Et2Date: flatpickr's clear() defaults triggerChangeEvent
	 * to true, unlike setDate()), the bubbled "change" reaches Et2Filterbox's own change handler,
	 * which calls back into this same method - before this call has returned. Without a guard,
	 * that's an unbounded synchronous loop that freezes the tab (reproduced live via mail's
	 * folder-filter date field, and reportedly also seen from filemanager's nextmatch). The
	 * _applyingFilters guard breaks it at the very first reentry - other widgets could have the
	 * same one-sided trigger-on-clear bug we haven't found yet.
	 */
	applyFilters(set? : Record<string, any>, options? : { reload? : boolean, clearActions? : boolean })
	{
		if(this._applyingFilters)
		{
			this.egw().debug("warn", "Et2Nextmatch.applyFilters() called reentrantly while already applying - ignoring to avoid an infinite loop", set);
			return false;
		}
		let changed = typeof set == "undefined";
		if(!this._filters || typeof this._filters !== "object")
		{
			this._filters = {col_filter: {}};
		}
		if(!this._filters.col_filter || typeof this._filters.col_filter !== "object")
		{
			this._filters.col_filter = {};
		}
		// Snapshot before the full-reset branch below can replace this._filters wholesale -
		// otherwise a "clear everything" call (set == {}) would report itself as its own
		// oldFilters, and anything diffing oldFilters vs activeFilters (eg. egw_app.ts's
		// nmFilterChange()) would see no keys to reset (col_filter is empty both times) and
		// never notice that eg. `filter`/`cat_id` used to hold a value.
		const previousFilters = {
			...this._filters,
			col_filter: {...(this._filters.col_filter || {})},
			sort: this._filters.sort ? {...this._filters.sort} : undefined
		};
		if(typeof set !== "undefined" && typeof set === "object" && Object.keys(set).length === 0)
		{
			// Explicitly blank every previously-active top-level key (not just drop them) -
			// the server merges the filters it receives into its own session-stored copy
			// (Nextmatch::ajax_get_rows(): `array_merge($value, $filters)`), so a key that's
			// simply missing from the request is left holding its last known value there,
			// not cleared. Only col_filter gets this for free, since it's always sent as its
			// own (here empty) sub-array.
			const blanked : Record<string, any> = {col_filter: {}};
			for(const key of Object.keys(previousFilters))
			{
				if(key !== "col_filter" && key !== "sort")
				{
					blanked[key] = "";
				}
			}
			this._filters = blanked;
			changed = true;
		}
		const activeFilters = this._filters;

		if(typeof set === "object" && set !== null)
		{
			for(const key of Object.keys(set))
			{
				if(key === "col_filter")
				{
					const colFilter = set.col_filter;
					if(colFilter === undefined || colFilter === null)
					{
						if(Object.keys(activeFilters.col_filter || {}).length)
						{
							changed = true;
						}
						activeFilters.col_filter = {};
						continue;
					}
					for(const columnId of Object.keys(colFilter))
					{
						const nextValue = colFilter[columnId];
						if(!this._filterValuesEqual(activeFilters.col_filter[columnId], nextValue))
						{
							changed = true;
							if(!this._isEmptyFilterValue(nextValue))
							{
								activeFilters.col_filter[columnId] = nextValue;
							}
							else
							{
								delete activeFilters.col_filter[columnId];
							}
						}
					}
					continue;
				}
				// An explicit "" for a key we hold no value for is not "no change": the server keeps its own
				// session copy of the filters (eg. an organisation view it opened itself) and only an
				// explicitly sent empty value clears that.  Once stored here, the same "" compares equal.
				const explicitClear = set[key] === "" && !(key in activeFilters);
				if(explicitClear || !this._filterValuesEqual(activeFilters[key], set[key]))
				{
					activeFilters[key] = set[key];
					changed = true;
				}
			}
		}
		if(!changed)
		{
			return false;
		}

		this._applyingFilters = true;
		try
		{
			const changeEvent = new CustomEvent("et2-filter", {
				bubbles: true,
				cancelable: true,
				detail: {
					oldFilters: previousFilters,
					activeFilters,
					nm: this
				}
			});
			this.dispatchEvent(changeEvent);
			if(changeEvent.defaultPrevented)
			{
				return false;
			}
			const eventFilters = changeEvent.detail?.activeFilters;
			if(eventFilters && typeof eventFilters === "object" && eventFilters !== this._filters)
			{
				this._filters = eventFilters;
			}
			if(!this._filters.col_filter || typeof this._filters.col_filter !== "object")
			{
				this._filters.col_filter = {};
			}
			this.egw().debug("info", "Changed nm filters", this._filters);

			this._updateSortHeaderState();
			// _filters is not reactive, but the "filters are set" mark on our drawer's menu entry
			// and the active letter in the A-Z letter search bar are rendered from it
			if(this._ownFilterDrawer || this.lettersearch || previousFilters.searchletter !== this._filters.searchletter)
			{
				this.requestUpdate();
			}
			if(options?.clearActions !== false)
			{
				this._actionController.clearRowActionObjects();
			}
			this._dataProvider?.clearInitialRowRegistrations?.();
			// Keep the root expansion ids so matching parent rows stay open after the
			// reload, but discard every child-level cache. Child providers inherit the
			// active filters, and a snapshot keyed only by parent row id is no longer
			// valid once those filters change.
			if(this._clearExpandedChildBranches())
			{
				this.requestUpdate();
			}
			// A bare refresh()/applyFilters() call (no `set`) is an explicit hard reload -
			// make every page fetched during it tell the server it knows nothing, so the
			// server can't omit "unchanged" rows the UI just cleared and has nothing to
			// fall back on for (see Et2NextmatchDataProvider.setForceFreshKnownUids()). A
			// filter-driven call keeps the cheaper cache-reuse behaviour, since it's
			// already fetching a different query.
			const isHardReload = set === undefined;
			if(options?.reload !== false)
			{
				if(isHardReload)
				{
					this._armForceFreshKnownUids();
				}
				else
				{
					// Changed filters are a different result set - show it from the first row,
					// not wherever the previous one was scrolled to. A hard reload refetches the
					// same query (eg. autorefresh, or re-clicking mail's current folder) and keeps
					// the position.
					this._datagrid?.scrollToTop();
				}
				this._datagrid?.reload();
			}
			else if(isHardReload)
			{
				this._dataProvider?.setForceFreshKnownUids?.(false);
			}

			return true;
		}
		finally
		{
			this._applyingFilters = false;
		}
	}

	/**
	 * Seed additional custom attributes into active filters to preserve legacy request payloads.
	 */
	private _initializeExtraAttributeFilters()
	{
		for(const attribute of this.extraAttributes || [])
		{
			if(!attribute || typeof this._filters[attribute] !== "undefined")
			{
				continue;
			}
			const value = (this as any)[attribute];
			if(typeof value !== "undefined")
			{
				this._filters[attribute] = value;
			}
		}
	}

	/**
	 * Seed the default sort settings into active filters for the first load
	 * and header state reflection.
	 */
	private _initializeSettingsSort()
	{
		if(this._filters.sort || !this.settings.order || !this.settings.sort)
		{
			return;
		}
		this.sortBy(
			String(this.settings.order),
			String(this.settings.sort).toUpperCase() === "ASC",
			false
		);
	}

	/**
	 * Normalize CSV/array/string values into a compact array of string ids.
	 */
	private _toStringArray(value : unknown) : string[]
	{
		if(Array.isArray(value))
		{
			return value.map((item) => String(item || "").trim()).filter(Boolean);
		}
		if(typeof value === "string")
		{
			return value.split(",").map((item) => item.trim()).filter(Boolean);
		}
		else if (typeof value === "number")
		{
			return [value+""];
		}
		return [];
	}

	/**
	 * Legacy-compatible sorting helper used by sort headers and filterbox.
	 */
	sortBy(id : string, asc? : boolean, update : boolean = true)
	{
		if(!id)
		{
			return;
		}
		if(typeof asc === "undefined")
		{
			const filters = this._filters;
			if(filters.sort?.id === id)
			{
				asc = !filters.sort.asc;
			}
			else
			{
				asc = true;
			}
		}
		if(update !== false)
		{
			this.applyFilters({sort: {id, asc}});
		}
		else
		{
			this._filters.sort = {id, asc};
			this._updateSortHeaderState();
		}
	}

	resetSort()
	{
		if(typeof this._filters.sort !== "undefined")
		{
			this.applyFilters({sort: undefined});
		}
	}

	/**
	 * Change the row template
	 * @param {string} template_name
	 * @deprecated Set `.template` instead, wait for updateComplete
	 */
	set_template(template_name : string)
	{
		this.template = template_name;
		this._warnDeprecatedOnce("set_template", "Et2Nextmatch.set_template is deprecated, use `nm.template='...'`");
		return this._applyTemplateFromName(template_name).then(() => this.updateComplete);
	}

	/**
	 * Switch between row and tile layout.
	 */
	async setView(view : Et2DatagridView, templateName? : string)
	{
		const nextView = this._normalizeView(view);
		if(templateName && templateName !== this.template)
		{
			this.template = templateName;
			await this._applyTemplateFromName(templateName);
		}
		this.view = nextView;
		return this.updateComplete;
	}

	/**
	 * Switch between row and tile layout.
	 * @deprecated Use `setView()` instead.
	 */
	set_view(view : Et2DatagridView)
	{
		this._warnDeprecatedOnce("set_view", "Et2Nextmatch.set_view is deprecated, use `nm.setView(...)`");
		return this.setView(view);
	}

	/**
	 * Collapse all currently expanded child grids and forget their cached layout snapshots.
	 */
	collapseExpandedRows()
	{
		if(
			!this._expandedRowIds.size &&
			!this._expandedRowIdsByParent.size &&
			!this._subgridColumnSnapshots.size &&
			!this._childDataProviders.size &&
			!this._childGridRowsSnapshots.size
		)
		{
			return false;
		}
		this._clearExpandedBranches();
		this.requestUpdate();
		return true;
	}

	/**
	 * Emit one deprecation warning per legacy API name.
	 */
	private _warnDeprecatedOnce(method : string, message : string)
	{
		if(Et2Nextmatch._deprecationWarnings.has(method))
		{
			return;
		}
		Et2Nextmatch._deprecationWarnings.add(method);
		console.warn(message);
	}

	/**
	 * Watch slot mutations and re-resolve template data when no explicit template name is set.
	 * We observe child-list changes because slotted template content can be added dynamically.
	 */
	private _initSlotObserver()
	{
		this._slotObserver?.disconnect();
		this._slotObserver = new MutationObserver((records) =>
		{
			if(!this.template && this._hasAddedTemplateSlotNode(records))
			{
				this._applyTemplateFromSlots();
			}
		});
		this._slotObserver.observe(this, {
			childList: true,
			subtree: true
		});
	}

	/**
	 * Return true only when an added node has one of the template-input slots.
	 */
	private _hasAddedTemplateSlotNode(records : MutationRecord[]) : boolean
	{
		for(const record of records)
		{
			if(record.type !== "childList")
			{
				continue;
			}
			for(const node of Array.from(record.addedNodes))
			{
				if(!(node instanceof Element))
				{
					continue;
				}
				const slotName = String(node.getAttribute("slot") || "").trim();
				if(["header", "columns", "row", "loader", "noResults"].includes(slotName))
				{
					return true;
				}
			}
		}
		return false;
	}

	/**
	 * Resolve row/column configuration from a named Et2Template.
	 * Concurrent calls are de-duplicated for the same template and guarded by token checks.
	 */
	private async _applyTemplateFromName(templateName : string)
	{
		if(this._templateLoading && this._templateLoadingName === templateName && this._templateLoadPromise)
		{
			return this._templateLoadPromise;
		}

		const token = ++this._templateLoadToken;
		this._templateLoading = true;
		this._templateLoadingName = templateName;
		this._resetColumnsReady();

		const loadPromise = (async() =>
		{
			try
			{
				// Row provider performs async XML/template resolution; token guards prevent stale writes.
				const templateData = await this._rowProvider.fromTemplate(templateName);
				if(token !== this._templateLoadToken)
				{
					return;
				}
				if(!templateData)
				{
					this._templateData = null;
					return;
				}
				this._applyTemplateData(templateData);
			}
			finally
			{
				// Keep loading indicator tied to the most recent request only.
				if(token === this._templateLoadToken)
				{
					this._templateLoading = false;
					this._templateLoadingName = null;
				}
			}
		})().finally(() =>
		{
			// Clear in-flight handle only for the active token to avoid dropping newer promises.
			if(token === this._templateLoadToken)
			{
				this._templateLoadPromise = null;
			}
		});

		this._templateLoadPromise = loadPromise;
		return loadPromise;
	}

	/**
	 * Resolve row/column configuration from slotted markup.
	 * Wait for slotted children to finish upgrades before parsing.
	 */
	private async _applyTemplateFromSlots() : Promise<void>
	{
		if(this._slotApplyInFlight)
		{
			return this._slotApplyInFlight;
		}
		const token = ++this._templateLoadToken;
		const previousTemplateData = this._templateData;
		this._resetColumnsReady();
		this._slotApplyInFlight = (async() =>
		{
			await this._waitForSlottedTemplateChildrenReady();
			const templateData = await this._rowProvider.fromSlots();
			if(token !== this._templateLoadToken)
			{
				return;
			}
			this._templateLoading = false;
			if(!templateData)
			{
				if(this._templateData === previousTemplateData)
				{
					this._templateData = null;
				}
				return;
			}
			this._applyTemplateData(templateData);
		})().finally(() =>
		{
			this._slotApplyInFlight = null;
		});
		return this._slotApplyInFlight;
	}

	/**
	 * Wait for slotted template nodes and their descendants to finish update cycles before parsing.
	 */
	private async _waitForSlottedTemplateChildrenReady() : Promise<void>
	{
		const slotNodes = Array.from(this.querySelectorAll("[slot='columns'], [slot='row'], [slot='loader']")) as Element[];
		if(!slotNodes.length)
		{
			return;
		}
		const waitables : Promise<any>[] = [];
		for(const node of slotNodes)
		{
			const withUpdateComplete = node as any;
			if(withUpdateComplete?.updateComplete && typeof withUpdateComplete.updateComplete.then === "function")
			{
				waitables.push(withUpdateComplete.updateComplete);
			}
			for(const child of Array.from(node.querySelectorAll("*")))
			{
				const updatable = child as any;
				if(updatable?.updateComplete && typeof updatable.updateComplete.then === "function")
				{
					waitables.push(updatable.updateComplete);
				}
			}
		}
		if(waitables.length)
		{
			await Promise.allSettled(waitables);
		}
	}

	/**
	 * Apply resolved template data and normalize final column source.
	 * If no columns were parsed we keep externally-set columns as fallback.
	 */
	private _applyTemplateData(templateData : Et2DatagridTemplateData)
	{
		this._datagridColumns = null;
		this._subgridColumnSnapshots.clear();
		// The app's default_cols are part of the default: what shows without a column preference of the
		// user, and what resetting the columns goes back to (Et2Datagrid falls back to sourceColumns for both)
		const columns = applyDefaultColumns(templateData.columns?.length ? templateData.columns : [], this._settings?.default_cols);
		let nextColumns = this._applyLegacyNextmatchColumnPreferences(columns || [], templateData);
		if(this._pendingVisibleColumnKeys?.length)
		{
			nextColumns = this._applyVisibleColumnKeys(nextColumns, this._pendingVisibleColumnKeys);
		}
		this._templateData = {
			...templateData,
			sourceColumns: templateData.sourceColumns?.length ? applyDefaultColumns(templateData.sourceColumns, this._settings?.default_cols) : columns,
			columns: nextColumns
		};
		this._syncDatagridRowStylesheets();
		// Columns now exist (getValue().selectcols is populated) - let consumers proceed.
		this._resolveColumnsReady();
	}

	private _effectiveView() : Et2DatagridView
	{
		if(this.view === "tile")
		{
			return "tile";
		}
		return this._templateData?.view === "tile" &&
			(!this._templateData.rowTemplateId || this._templateData.rowTemplateId === this.template)
		       ? "tile"
		       : "row";
	}

	private _resetColumnsReady()
	{
		this._resolveColumnsReady();
		this._columnsReady = new Promise((resolve) =>
		{
			this._resolveColumnsReady = resolve;
		});
	}

	/**
	 * Apply legacy Nextmatch column preferences once per row-template id.
	 *
	 * Legacy keys:
	 * - `nextmatch-<row_ID>` -> CSV of visible column keys
	 * - `nextmatch-<row_ID>-size` -> JSON/object map `{ column_key: size }`
	 *
	 * This migration is legacy Nextmatch-specific compatibility behaviour
	 *
	 * TODO: When things stabilize, we can delete the old preferences
	 */
	private _applyLegacyNextmatchColumnPreferences(
		columns : Et2DatagridColumn[],
		templateData : Et2DatagridTemplateData
	) : Et2DatagridColumn[]
	{
		const rowTemplateId = String(templateData?.rowTemplateId || "").trim();
		// without header cells there is no column state to migrate, see Et2DatagridTemplateData.noHeader
		if(!rowTemplateId || !columns.length || templateData?.noHeader)
		{
			return columns;
		}
		const preferenceBase = `nextmatch-${rowTemplateId}`;
		if(this._legacyColumnPreferenceApplied.has(preferenceBase))
		{
			return columns;
		}
		this._legacyColumnPreferenceApplied.add(preferenceBase);

		const app = String(this.getInstanceManager()?.app || this.egw()?.app_name?.() || "").trim();
		if(!app)
		{
			return columns;
		}

		const legacy = this._legacyColumnPreferences(rowTemplateId, app);
		if(!legacy)
		{
			return columns;
		}

		const nextColumns = applyLegacyNextmatchColumnPreferences(columns, legacy.visibility, legacy.sizes);
		this._seedDatagridColumnPreferencesFromLegacy(rowTemplateId, app, nextColumns, legacy.sizes);

		return Et2Nextmatch._withoutCustomFields(nextColumns);
	}

	/**
	 * The legacy column preferences (`nextmatch-<row_ID>` CSV, `nextmatch-<row_ID>-size`), as effective now
	 *
	 * @return null if there are none, or the visibility preference is not the legacy CSV
	 */
	private _legacyColumnPreferences(rowTemplateId : string, app : string) : { visibility : any, sizes : any } | null
	{
		const preferenceBase = `nextmatch-${rowTemplateId}`;
		let visibility : any = null;
		let sizes : any = null;
		try
		{
			visibility = this.egw().preference(preferenceBase, app);
			sizes = this.egw().preference(`${preferenceBase}-size`, app);
		}
		catch(e)
		{
			return null;
		}

		const hasLegacyVisibility = typeof visibility === "string" &&
			!visibility.trim().startsWith("[") &&
			!visibility.trim().startsWith("{") &&
			!!visibility.trim();
		const hasLegacySizes = (typeof sizes === "string" && !!sizes.trim()) ||
			(!!sizes && typeof sizes === "object" && !!Object.keys(sizes).length);
		return hasLegacyVisibility || hasLegacySizes ? {visibility, sizes} : null;
	}

	/**
	 * Datagrid columns don't carry the customFields the legacy preferences resolved, see Et2NextmatchResolvedColumn
	 */
	private static _withoutCustomFields(columns : Et2NextmatchResolvedColumn[]) : Et2DatagridColumn[]
	{
		return columns.map((column) =>
		{
			if(!column.customFields)
			{
				return column;
			}
			const {customFields: _customFields, ...datagridColumn} = column;
			return datagridColumn;
		});
	}

	/**
	 * Store legacy Nextmatch preferences in Datagrid's structured preference
	 * shape, so Datagrid receives a single resolved source of truth.
	 *
	 * This is only a migration seed. Once the datagrid has stored its own
	 * preference, for example after a column resize, that newer preference wins.
	 *
	 * @param storedSizes the legacy size preference: only the widths it holds are stored, see
	 * 	datagridColumnPreferenceValue()
	 */
	private _seedDatagridColumnPreferencesFromLegacy(
		rowTemplateId : string,
		app : string,
		columns : Et2NextmatchResolvedColumn[],
		storedSizes? : any
	)
	{
		const key = String(this.columnPreferenceName || "").trim() || `nextmatch-${rowTemplateId}-prefs`;
		try
		{
			if(this.egw().preference(key, app))
			{
				return;
			}
		}
		catch(e)
		{
			return;
		}
		const value = datagridColumnPreferenceValue(columns, storedSizes);
		try
		{
			this.egw().set_preference(app, key, value);
		}
		catch(e)
		{
		}
	}

	/**
	 * Is this nextmatch currently sorted by "modified" date
	 *
	 * This is decided by the row_modified options passed from the server and the current sort order
	 */
	private _isSortedByModified()
	{
		let sort = this._filters.sort || "";
		return sort?.id && sort.id == this.modifiedDateField && sort.asc == false;
	}

	/**
	 * Nextmatch-specific row metadata styling hook.
	 * Maps category classes to a style-ready `--category-color` on datagrid meta cell.
	 */
	private _customizeDatagridRow = (context : Et2DatagridRowCustomizeContext) =>
	{
		const categoryClass = Array.from(context.rowElement.classList).find((name) => /^cat_\d+$/.test(name));
		if(categoryClass)
		{
			const categoryId = categoryClass.slice(4);
			context.metaCell.style.setProperty("--category-color", `var(--cat-${categoryId}-color)`);
		}
		else
		{
			context.metaCell.style.removeProperty("--category-color");
		}
		context.metaCell.setAttribute(
			"part",
			context.rowElement.classList.contains("row_category")
			? "row-meta row-meta-category"
			: "row-meta"
		);
	};

	private _syncDatagridRowStylesheets()
	{
		const templateRowStylesheets = this._templateData?.rowStylesheets || [];
		this._rowStylesheets = [
			rowStyles.styleSheet!,
			...templateRowStylesheets,
			...this._additionalRowStylesheets
		];
		const datagrid = this._datagrid;
		if(datagrid)
		{
			datagrid.rowStylesheets = this._rowStylesheets;
		}
	}

	/**
	 * Build the generic datagrid expansion bridge from Nextmatch hierarchy settings.
	 */
	private _datagridExpansionConfig() : Et2DatagridExpansionConfig
	{
		// render() binds this to the grid, and Lit re-sets the property whenever the object
		// differs, which re-renders every row of the grid.  Hand out the same object until
		// the expanded set itself is replaced.
		if(this._expansionConfigCache?.ids !== this._expandedRowIds)
		{
			this._expansionConfigCache = {
				ids: this._expandedRowIds,
				config: this._expansionConfigForSet(this._expandedRowIds, (expandedRowIds) =>
				{
					this._applyExpandedRowIds("", expandedRowIds);
				})
			};
		}
		return this._expansionConfigCache.config;
	}

	private _expansionConfigCache : { ids : Set<string>, config : Et2DatagridExpansionConfig } | null = null;

	/**
	 * Build the reusable expansion bridge for one grid level.
	 */
	private _expansionConfigForSet(
		currentExpandedRowIds : Set<string>,
		onChanged : (expandedRowIds : Set<string>) => void
	) : Et2DatagridExpansionConfig
	{
		return {
			isExpandable: (row) => this._isExpandableNextmatchRow(row?.data),
			renderExpandedContent: (context) => this._renderExpandedNextmatchGrid(context),
			rendersSubgrid: true,
			expandedRowIds: currentExpandedRowIds,
			onExpandedRowIdsChanged: onChanged
		};
	}

	/**
	 * Build the same expansion bridge for a child grid, with only expansion state
	 * scoped to the child grid's parent row.
	 */
	private _childDatagridExpansionConfig(parentRowId : string) : Et2DatagridExpansionConfig
	{
		const state = this._childExpandedRowIds(parentRowId);
		return this._expansionConfigForSet(state, (expandedRowIds) =>
		{
			this._applyExpandedRowIds(parentRowId, expandedRowIds);
		});
	}

	/**
	 * Resolve controlled expansion state for one child grid.
	 */
	private _childExpandedRowIds(parentRowId : string) : Set<string>
	{
		if(!this._expandedRowIdsByParent.has(parentRowId))
		{
			this._expandedRowIdsByParent.set(parentRowId, new Set());
		}
		return this._expandedRowIdsByParent.get(parentRowId)!;
	}

	/**
	 * Replace one level's expanded ids and prune snapshots/state for collapsed descendants.
	 */
	private _applyExpandedRowIds(parentRowId : string, expandedRowIds : Set<string>)
	{
		const previousExpandedRowIds = parentRowId ? this._childExpandedRowIds(parentRowId) : this._expandedRowIds;
		for(const expandedRowId of previousExpandedRowIds)
		{
			if(!expandedRowIds.has(expandedRowId))
			{
				this._forgetExpandedBranch(expandedRowId);
			}
		}
		if(parentRowId)
		{
			this._expandedRowIdsByParent.set(parentRowId, new Set(expandedRowIds));
		}
		else
		{
			this._expandedRowIds = new Set(expandedRowIds);
		}
		this.requestUpdate();
	}

	/**
	 * Drop cached state owned by a collapsed expanded row and its descendants.
	 */
	private _forgetExpandedBranch(parentRowId : string)
	{
		const childExpandedRowIds = this._expandedRowIdsByParent.get(parentRowId);
		// Delete before recursing: if server hierarchy data contains a cycle (a row
		// listing itself, or A->B->A), the entry is already gone by the time the
		// recursion could loop back to it, so it terminates instead of recursing forever.
		this._expandedRowIdsByParent.delete(parentRowId);
		if(childExpandedRowIds)
		{
			for(const childRowId of childExpandedRowIds)
			{
				this._forgetExpandedBranch(childRowId);
			}
		}
		this._subgridColumnSnapshots.delete(parentRowId);
		this._childDataProviders.delete(parentRowId);
		this._childGridRowsSnapshots.delete(parentRowId);
		// Release this branch's rows from egw's central cache - otherwise they stay
		// pinned by their keep-alive listener (see Et2NextmatchDataProvider) for the
		// rest of the page's life, since a full releaseRetainedRows() only happens on
		// an actual query change, not on a plain row collapse.
		const childBranchKey = typeof this._dataProvider.toProviderRowId === "function"
		                        ? this._dataProvider.toProviderRowId(parentRowId)
		                        : parentRowId;
		this._dataProvider.releaseRetainedRowsForBranch(childBranchKey);
	}

	/**
	 * Drop all expanded-row state and child-grid caches.
	 */
	private _clearExpandedBranches()
	{
		this._expandedRowIds.clear();
		this._clearExpandedChildBranches();
	}

	/**
	 * Forget state below the root expansion level while retaining root rows that
	 * should remain expanded. Used when a root query changes: a surviving parent
	 * row may still be valid, but its child provider and cached rows must be
	 * recreated under the new filters.
	 */
	private _clearExpandedChildBranches() : boolean
	{
		const hasChildState = this._expandedRowIdsByParent.size > 0 ||
		                      this._subgridColumnSnapshots.size > 0 ||
		                      this._childDataProviders.size > 0 ||
		                      this._childGridRowsSnapshots.size > 0;
		this._expandedRowIdsByParent.clear();
		this._subgridColumnSnapshots.clear();
		this._childDataProviders.clear();
		this._childGridRowsSnapshots.clear();
		// A surviving DOM child grid needs another initial load after its provider
		// and snapshot were discarded. WeakSet has no clear(), so replace it.
		this._initializedSubgrids = new WeakSet();
		return hasChildState;
	}

	/**
	 * Determine whether a Nextmatch row should show a child-grid expander.
	 */
	private _isExpandableNextmatchRow(rowData : Record<string, any> | null | undefined) : boolean
	{
		if(!rowData)
		{
			return false;
		}
		const isParentField = this._settings?.is_parent;
		if(isParentField && Object.prototype.hasOwnProperty.call(rowData, isParentField))
		{
			const value = rowData[isParentField];
			const expected = this._settings?.is_parent_value;
			return expected !== undefined && expected !== null
			       ? String(value) === String(expected)
			       : this._isTruthyNextmatchParentValue(value);
		}
		return rowData.is_parent === true;
	}

	/**
	 * Apply legacy truthiness for configured parent-row marker values.
	 */
	private _isTruthyNextmatchParentValue(value : any) : boolean
	{
		return value !== undefined && value !== null && value !== false && value !== 0 && value !== "0" && value !== "";
	}

	/**
	 * Render the nested datagrid used for one expanded Nextmatch parent row.
	 */
	private _renderExpandedNextmatchGrid(context : Et2DatagridExpandedRowContext)
	{
		const parentRowId = String(context.row.id || "");
		const childProvider = this._childDataProvider(parentRowId);
		const childParentRowId = typeof this._dataProvider.toProviderRowId === "function"
		                         ? this._dataProvider.toProviderRowId(parentRowId)
		                         : parentRowId;
		const columnSnapshot = this._subgridColumnSnapshot(parentRowId);

		return html`
            <et2-datagrid
                    class="nextmatch-subgrid"
                    part="subgrid"
                    embedded-virtualized
                    ._parent=${this}
                    .columns=${columnSnapshot.columns}
                    .templateData=${this._templateData}
                    .rowCustomizer=${this._customizeDatagridRow}
					.rowStylesheets=${this._rowStylesheets}
					.dataProvider=${childProvider}
					.expansionConfig=${this._childDatagridExpansionConfig(parentRowId)}
					.parentRowId=${childParentRowId}
					.noVisibleHeader=${true}
					.noColumnSelection=${true}
                    .inheritColumnSizes=${true}
                    .autoActivateFirstRow=${false}
                    .configurationLoading=${this._templateLoading}
                    .emptyStateText=${this.egw().lang("No visible children")}
                    selection-mode="multiple"
                    style=${styleMap({
                        "--meta-column-width": "6px"
                    })}
                    ${ref(this._loadExpandedGrid)}
            ></et2-datagrid>
		`;
	}

	/**
	 * Freeze child columns when a row expands so later parent column updates do
	 * not change the child grid mid-render.
	 */
	private _subgridColumnSnapshot(
		parentRowId : string
	) : { columns : Et2DatagridColumn[] }
	{
		if(!this._subgridColumnSnapshots.has(parentRowId))
		{
			this._subgridColumnSnapshots.set(parentRowId, {
				columns: (this._currentColumns || []).map((column) => ({...column}))
			});
		}
		return this._subgridColumnSnapshots.get(parentRowId)!;
	}

	/**
	 * Reuse one child data provider per parent row.
	 */
	private _childDataProvider(parentRowId : string) : Et2DatagridDataProvider
	{
		if(!this._childDataProviders.has(parentRowId))
		{
			this._childDataProviders.set(parentRowId, this._dataProvider.createChildProvider(parentRowId));
		}
		return this._childDataProviders.get(parentRowId)!;
	}

	/**
	 * Trigger the first child-grid load after Lit has connected the expanded grid.
	 */
	private _loadExpandedGrid = (element ? : Element) =>
	{
		if(!(element instanceof Et2Datagrid) || this._templateLoading)
		{
			return;
		}
		if(this._initializedSubgrids.has(element))
		{
			return;
		}
		this._initializedSubgrids.add(element);
		const parentRowId = this._dataProvider.normalizeRowId(String(element.parentRowId || ""), true);
		const snapshot = this._childGridRowsSnapshots.get(parentRowId);
		if(snapshot)
		{
			element.restoreRowsSnapshot(snapshot);
			return;
		}
		void element.updateComplete.then(() =>
		{
			if(element.isConnected)
			{
				element.reload();
			}
		});
	};

	/**
	 * Move keyboard focus from an expanded parent row into its child grid.
	 */
	private _handleEnterExpandedRow = (event : CustomEvent<{ parentRowId? : string }>) =>
	{
		const parentRowId = String(event.detail?.parentRowId || "");
		const childGrid = this._findChildGridForParent(parentRowId);
		if(!childGrid)
		{
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		childGrid.focusFirstRow?.();
	};

	/**
	 * Move keyboard focus from a child grid back to its parent row.
	 */
	private _handleLeaveChildGrid = (event : CustomEvent<{ parentRowId? : string }>) =>
	{
		const parentRowId = String(event.detail?.parentRowId || "");
		if(!parentRowId)
		{
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		const parentDataStoreRowId = this._dataProvider.normalizeRowId(parentRowId, true);
		const parentGrid = this._findGridContainingRow(parentDataStoreRowId) || this._datagrid;
		parentGrid?.focusRowById?.(parentDataStoreRowId);
	};

	/**
	 * Find the rendered child grid belonging to an expanded parent row.
	 */
	private _findChildGridForParent(parentRowId : string) : Et2Datagrid | null
	{
		const parentDataStoreRowId = this._dataProvider.normalizeRowId(parentRowId, true);
		for(const grid of this._renderedDatagrids())
		{
			const expandedRow = grid.shadowRoot?.querySelector(
				`[data-dg-expanded-row='1'][data-parent-row-id='${CSS.escape(parentDataStoreRowId)}']`
			) as HTMLElement | null;
			const childGrid = expandedRow?.querySelector("et2-datagrid") as Et2Datagrid | null;
			if(childGrid)
			{
				return childGrid;
			}
		}
		return null;
	}

	/**
	 * Find the parent or child grid that currently renders a row id.
	 */
	private _findGridContainingRow(rowId : string) : Et2Datagrid | null
	{
		const normalizedRowId = this._dataProvider.normalizeRowId(rowId, true);
		return this._renderedDatagrids().find((grid) =>
			!!grid.shadowRoot?.querySelector(`[data-row-id='${CSS.escape(normalizedRowId)}']`)
		) || null;
	}

	/**
	 * Return the root datagrid and every rendered child grid.
	 */
	private _renderedDatagrids() : Et2Datagrid[]
	{
		return [this._datagrid, ...this._childGrids()].filter((grid) : grid is Et2Datagrid => !!grid);
	}

	/**
	 * Keep slotted sort headers in sync with currently active sort filter.
	 */
	private _updateSortHeaderState()
	{
		const sort = this._filters.sort;
		const mode = sort?.asc === true ? "asc" : sort?.asc === false ? "desc" : "none";
		const roots = [this.shadowRoot, this._datagrid?.shadowRoot].filter(Boolean) as ShadowRoot[];
		const sortHeaders = roots.reduce((headers, root) =>
			headers.concat(Array.from(root.querySelectorAll("et2-nextmatch-sortheader"))), [] as Element[]
		);
		sortHeaders.forEach((header : any) =>
		{
			const headerId = String(header.id || header.getAttribute?.("id") || "");
			const headerMode = sort?.id && headerId === sort.id ? mode : "none";
			if(typeof header.setSortmode === "function")
			{
				header.setSortmode(headerMode);
			}
			else if(typeof header.set_sortmode === "function")
			{
				header.set_sortmode(headerMode);
			}
		});
	}

	/**
	 * Resolve app-name used for sort preference persistence.
	 *
	 * Preference order: the explicit `appName` property, then the app that owns this
	 * nextmatch's rows (the first segment of `template`, eg. "infolog" from
	 * "infolog.index.rows"), then the instance manager's `app` as a last resort.
	 *
	 * Server-side, the preference is always read back under the app resolved from
	 * `get_rows` (Nextmatch.php: `explode('.', $value['get_rows'])[0]`), which is the
	 * same owning app - not necessarily the surrounding page/tab's app. Views that embed
	 * one app's nextmatch inside another (eg. InfoLog's CRM view inside addressbook, which
	 * forces currentapp to "addressbook") would otherwise save the sort preference under
	 * the wrong namespace and never see it applied again. Set `appName` explicitly for
	 * cases where `template` doesn't carry the owning app as its first segment.
	 */
	_getAppName() : string
	{
		if(this.appName)
		{
			return this.appName;
		}
		const template = this.template;
		if(typeof template === "string" && template.includes("."))
		{
			return template.split(".")[0];
		}
		return String(this.getInstanceManager?.()?.app || this.egw()?.app_name?.() || "");
	}

	/**
	 * Apply sort event from header widget after event bubbling is complete.
	 */
	private _handleHeaderSortEvent = (event : CustomEvent<Et2NextmatchSortEventDetail>) =>
	{
		queueMicrotask(() =>
		{
			if(event.defaultPrevented)
			{
				return;
			}
			const detail = event.detail || <Et2NextmatchSortEventDetail>{};
			if(!detail.id)
			{
				return;
			}
			if(detail.clear)
			{
				if(detail.update === false)
				{
					this._filters.sort = undefined;
					this._updateSortHeaderState();
				}
				else
				{
					this.resetSort();
				}
			}
			else
			{
				this.sortBy(detail.id, detail.asc, detail.update);
			}
			const appName = this._getAppName();
			if(!appName || !this.template)
			{
				return;
			}
			try
			{
				this.egw().set_preference(appName, this.template + "_sort", this._filters.sort);
			}
			catch(e)
			{
			}
		});
	};

	/**
	 * Apply filter event from header widget after bubbling so listeners can cancel.
	 */
	private _handleHeaderFilterEvent = (event : CustomEvent<Et2NextmatchFilterEventDetail>) =>
	{
		queueMicrotask(() =>
		{
			if(event.defaultPrevented)
			{
				return;
			}
			const filters = event.detail?.filters;
			if(!filters)
			{
				return;
			}
			this.applyFilters(filters);
		});
	};

	/**
	 * Emit `et2-search-result` after datagrid finishes loading.
	 */
	private _handleLoadingDone = (event : Event) =>
	{
		const datagrid = this._datagrid;
		const sourceGrid = event.composedPath().find((target) => target instanceof Et2Datagrid) as Et2Datagrid | undefined;
		if(sourceGrid && sourceGrid !== datagrid && sourceGrid.parentRowId)
		{
			this._childGridRowsSnapshots.set(
				this._dataProvider.normalizeRowId(String(sourceGrid.parentRowId), true),
				sourceGrid.rowsSnapshot()
			);
		}
		if(!datagrid || !event.composedPath().includes(datagrid))
		{
			return;
		}
		this.dispatchEvent(new CustomEvent("et2-search-result", {
			detail: {
				total: String(datagrid.total ?? ""),
				nextmatch: this
			},
			bubbles: true
		}));
		this._actionController.syncDragDropRegistration();
		this._autoRefresh.restart();
	};

	/**
	 * Track column changes from the root datagrid so child grids inherit them.
	 */
	private _handleDatagridColumnsChanged = (event : CustomEvent<{ columns? : Et2DatagridColumn[] }>) =>
	{
		const datagrid = this._datagrid;
		const sourceGrid = this._eventSourceDatagrid(event);
		if(!datagrid || sourceGrid !== datagrid || !event.detail?.columns?.length)
		{
			return;
		}
		this._datagridColumns = event.detail.columns.map((column) => ({...column}));
		// Rows carry every column's data, but not necessarily the custom fields: apps may only send the ones
		// shown.  So custom fields shown now that were not before need the rows again - once the column
		// preference is saved, as some apps read the shown columns from there instead of the query.
		const shownCustomfields = Et2Nextmatch._shownCustomfields(this._datagridColumns);
		const customfieldsAdded = this._lastShownCustomfields !== null &&
			[...shownCustomfields].some((name) => !this._lastShownCustomfields.has(name));
		this._lastShownCustomfields = shownCustomfields;
		this._persistLegacyColumnSelection(this._datagridColumns, customfieldsAdded ? () => this.applyFilters() : undefined);
		this.requestUpdate();
	};

	/**
	 * Custom fields shown at the last columns change, null before the first one (the initial load)
	 */
	private _lastShownCustomfields : Set<string> | null = null;

	/**
	 * The custom fields the given columns show: "customfields" for the column itself plus its "#name"s
	 */
	private static _shownCustomfields(columns : Et2DatagridColumn[]) : Set<string>
	{
		const column = columns.find((column) => String(column.key) === "customfields" && !column.hidden);
		return new Set(column ? ["customfields", ...visibleCustomfieldKeys(column)] : []);
	}

	/**
	 * Write the legacy Nextmatch CSV-format column-visibility preference
	 * (`nextmatch-<rowTemplateId>`) for apps whose PHP still reads that key directly.
	 * This is legacy Nextmatch-specific compatibility behaviour, so it lives here
	 * rather than in the generic `Et2Datagrid`.
	 *
	 * Only for those apps, though: an app that sets `columnPreferenceName` at all (via
	 * the `columnselection_pref` setting above, or by assigning the property, as
	 * infolog's index does when its details filter switches between
	 * `nextmatch-infolog.index.rows` and the same name plus `-details`) has taken its
	 * column state somewhere of its own, and this row-template-keyed CSV is then not
	 * ours to write. Writing it anyway lands on whatever that app keeps under the plain
	 * row-template key - for infolog, the structured `{key, hidden, width, customFields}`
	 * preference Datagrid itself saves there, or the state its other mode saved - and
	 * the CSV cannot express everything that holds, so per-column widths and which
	 * individual custom fields are shown would silently disappear a page load later.
	 * Every app whose PHP still reads this CSV (calendar, filemanager, bookmarks,
	 * projectmanager, addressbook) leaves `columnPreferenceName` alone, so they all
	 * keep getting it; an app that wants both has to read the structured shape instead.
	 *
	 * `egw().set_preference()` is a no-op when the value hasn't changed, so calling
	 * this on every columns-changed event (including the initial load) is harmless.
	 *
	 * TODO: When things stabilize, we can delete the old preference.
	 *
	 * @param saved called once the preference is saved server-side, or right away if there is nothing to save
	 */
	private _persistLegacyColumnSelection(columns : Et2DatagridColumn[], saved? : () => void)
	{
		if(this._resettingColumns || this._datagrid?.noColumnPersistence || this._datagrid?.noVisibleHeader || this._templateData?.noHeader)
		{
			saved?.();
			return;
		}
		const rowTemplateId = String(this._templateData?.rowTemplateId || "").trim();
		const app = String(this.getInstanceManager()?.app || this.egw()?.app_name?.() || "").trim();
		if(!rowTemplateId || !app)
		{
			saved?.();
			return;
		}
		if(String(this.columnPreferenceName || "").trim())
		{
			// The app keeps its column state under its own key - the row-template-keyed
			// preference is not ours to write, and doing so overwrites what lives there
			saved?.();
			return;
		}
		const name = `nextmatch-${rowTemplateId}`;
		const csv = legacyColumnSelectionCsv(columns);
		// set_preference() calls back only for a value it actually sends
		if(saved && this.egw()?.preference?.(name, app) !== csv && this.egw()?.set_preference)
		{
			this.egw().set_preference(app, name, csv, saved);
			return;
		}
		this.egw()?.set_preference?.(app, name, csv);
		saved?.();
	}

	/**
	 * Add letter search as a pseudo-column in the root column chooser.
	 */
	private _handleColumnSelectionItems = (event : CustomEvent<{ columns : Et2DatagridColumnSelectionItem[], content? : Record<string, any>, modifications? : Record<string, any> }>) =>
	{
		if(this._eventSourceDatagrid(event) !== this._datagrid)
		{
			return;
		}
		if(event.detail.content)
		{
			this._autoRefresh.seedColumnSelection(event.detail.content, event.detail.modifications || {});
		}
		// Admin-only - it saves the current settings as the default/forced/reset value for
		// every user of the app, not just this user's own preference (matches legacy's dialog,
		// which gated the same select the same way).
		if(!this.egw().user?.('apps')?.admin && event.detail.modifications)
		{
			event.detail.modifications.default_preference = {hidden: true};
		}
		if(!this.lettersearch)
		{
			return;
		}
		const caption = this.egw().lang("Search letter");
		event.detail.columns.push({
			id: LETTERSEARCH_SELECTION_ID,
			title: caption,
			caption,
			widget: null,
			visibility: this.lettersearch && this._lettersearchVisible
		});
	};

	/**
	 * Consume the letter-search pseudo-column, and persist a changed autorefresh
	 * interval, before real grid columns are applied. Also contributes this widget's
	 * preference key/value pairs (autorefresh, lettersearch) into `adminPrefs`, the
	 * bucket `Et2Datagrid._maybeSaveColumnSelectionAsAdminDefault()` bundles into one
	 * admin save-as-default/force/reset action when `values.default_preference` is set -
	 * unconditional, since that method (not this one) decides whether it's actually used.
	 */
	private _handleColumnSelectionApply = (event : CustomEvent<{ selectedOrder : string[], values : Record<string, any>, adminPrefs? : Record<string, any> }>) =>
	{
		if(this._eventSourceDatagrid(event) !== this._datagrid)
		{
			return;
		}
		this._autoRefresh.applyColumnSelection(event.detail?.values, event.detail?.adminPrefs);
		if(!this.lettersearch)
		{
			return;
		}
		const selectedOrder = event.detail?.selectedOrder || [];
		const letterIndex = selectedOrder.indexOf(LETTERSEARCH_SELECTION_ID);
		const nextVisible = letterIndex >= 0;
		if(letterIndex >= 0)
		{
			selectedOrder.splice(letterIndex, 1);
		}
		this._lettersearchVisible = nextVisible;
		this.egw().set_preference(this.egw().app_name(), this._lettersearchPreferenceKey, nextVisible);
		if(event.detail?.adminPrefs)
		{
			event.detail.adminPrefs[this._lettersearchPreferenceKey] = nextVisible;
		}
		if(!nextVisible && this._filters.searchletter)
		{
			this.applyFilters({searchletter: false});
			return;
		}
		this.requestUpdate();
	};

	/**
	 * The user resets the columns to the default: the letter search, the autorefresh interval and the
	 * legacy column preferences of this list go back to the default too. The user's legacy ones would
	 * otherwise seed the old layout again on the next load (_applyLegacyNextmatchColumnPreferences()),
	 * and a default that exists in the legacy format only is what the reset has to show.
	 */
	private _handleColumnSelectionReset = (event : CustomEvent<Et2DatagridColumnResetDetail>) =>
	{
		if(this._eventSourceDatagrid(event) !== this._datagrid)
		{
			return;
		}
		const app = String(this.getInstanceManager()?.app || this.egw()?.app_name?.() || "").trim();
		const rowTemplateId = String(this._templateData?.rowTemplateId || "").trim();
		if(app && rowTemplateId)
		{
			event.detail.prefs.push({app, name: `nextmatch-${rowTemplateId}`}, {app, name: `nextmatch-${rowTemplateId}-size`});
			// A default (group, admin) can still be in the legacy format only - the page load applies it then
			event.detail.defaultColumns = (columns) =>
			{
				const legacy = this._legacyColumnPreferences(rowTemplateId, app);
				return legacy ? Et2Nextmatch._withoutCustomFields(
					applyLegacyNextmatchColumnPreferences(columns, legacy.visibility, legacy.sizes)) : columns;
			};
			// The reset columns are the default, not a choice of the user to store as their own legacy CSV
			this._resettingColumns = true;
		}
		this._autoRefresh.resetPreference(event.detail);
		if(this.lettersearch)
		{
			event.detail.prefs.push({app: this.egw().app_name(), name: this._lettersearchPreferenceKey});
		}
		event.detail.reloaded.then(() =>
		{
			this._resettingColumns = false;
			if(!this.lettersearch)
			{
				return;
			}
			this._lettersearchVisible = !!this.egw().preference(this._lettersearchPreferenceKey, this.egw().app_name());
			if(!this._lettersearchVisible && this._filters.searchletter)
			{
				this.applyFilters({searchletter: false});
				return;
			}
			this.requestUpdate();
		});
	};

	/**
	 * Set while a reset to the default columns runs, see _handleColumnSelectionReset()
	 */
	private _resettingColumns : boolean = false;

	private get _lettersearchPreferenceKey() : string
	{
		return `nextmatch-${this.settings.columnselection_pref || this.columnPreferenceName}-lettersearch`;
	}

	/**
	 * Print preference base the legacy nextmatch used, reproduced only far enough to
	 * find an existing value: it is the (oddly re-prefixed) base that `_print`/
	 * `_print_orientation` were appended to. Nothing writes to those keys anymore.
	 */
	private get _legacyPrintPreferenceBase() : string
	{
		let pref = String(this.columnPreferenceName || "").trim();
		if(!pref)
		{
			return "";
		}
		if(pref.indexOf("nextmatch") === 0)
		{
			pref = "nextmatch-" + pref;
		}
		return pref;
	}

	/**
	 * The one preference key this widget writes print column/orientation choices to.
	 *
	 * Legacy Nextmatch's `<pref>_print`/`<pref>_print_orientation` keys are only ever
	 * read (via `_resolvePrintPreferenceDefaults`) as a fallback default for users who
	 * haven't printed since upgrading - once this key has a value, it wins and the
	 * legacy keys are never consulted again, matching how column-visibility migration
	 * already works elsewhere in this file (`_seedDatagridColumnPreferencesFromLegacy`).
	 */
	private get _printPreferenceKey() : string
	{
		const rowTemplateId = String(this._templateData?.rowTemplateId || "").trim();
		const base = String(this.columnPreferenceName || "").trim() || (rowTemplateId ? `nextmatch-${rowTemplateId}` : "");
		return base ? `${base}-print-prefs` : "";
	}

	/**
	 * Resolve stored column/orientation defaults for the print dialog.
	 *
	 * `_printPreferenceKey` is authoritative once it holds a value. Until then, fall
	 * back to reading (never writing) legacy Nextmatch's print preferences, mapping
	 * its column-key CSV onto the current columns the same way general column-visibility
	 * migration does.
	 */
	private _resolvePrintPreferenceDefaults(app : string) : { columns : string[] | null, orientation : boolean | null }
	{
		const printKey = this._printPreferenceKey;
		try
		{
			const stored : any = printKey ? this.egw().preference(printKey, app) : null;
			if(stored && typeof stored === "object")
			{
				const columns = Array.isArray(stored.columns) ? stored.columns.map(String) : null;
				const orientation = typeof stored.orientation === "string" ? stored.orientation === "landscape" : null;
				if(columns || orientation !== null)
				{
					return {columns, orientation};
				}
			}
		}
		catch(e)
		{
		}

		const legacyBase = this._legacyPrintPreferenceBase;
		if(!legacyBase)
		{
			return {columns: null, orientation: null};
		}
		try
		{
			const legacyColumns : any = this.egw().preference(`${legacyBase}_print`, app);
			const legacyOrientation : any = this.egw().preference(`${legacyBase}_print_orientation`, app);
			const mappedKeys = Array.isArray(legacyColumns)
				? mapLegacyVisibleKeysToCurrentColumns(legacyColumns.map(String), this._currentColumns)
				: [];
			return {
				columns: mappedKeys.length ? mappedKeys : null,
				orientation: typeof legacyOrientation === "string" ? legacyOrientation === "landscape" : null
			};
		}
		catch(e)
		{
			return {columns: null, orientation: null};
		}
	}

	/**
	 * Merge selection events from parent and child grids for action state.
	 */
	private _handleSelectionChanged = (event : CustomEvent<{
		selectedRowIds? : string[];
		activeRowId? : string;
		allSelected? : boolean;
		replaceSelection? : boolean
	}>) =>
	{
		const datagrid = this._datagrid;
		if(!datagrid || !event.composedPath().includes(datagrid))
		{
			return;
		}
		const sourceGrid = this._eventSourceDatagrid(event) || datagrid;
		const gridId = this._selectionGridId(sourceGrid);
		if((sourceGrid.selectionMode === "single" || event.detail?.replaceSelection) && event.detail?.selectedRowIds?.length)
		{
			this._clearOtherGridSelections(sourceGrid);
		}
		this._selectionByGridId.set(gridId, {
			selectedRowIds: [...(event.detail?.selectedRowIds || [])],
			allSelected: !!event.detail?.allSelected
		});
		this._syncActiveGrid(sourceGrid);
		this._actionController.handleSelectionChanged(this._mergedSelectionDetail(event.detail || {}));
	};

	/**
	 * Invoke a legacy `onselect` XET handler after the current selection has
	 * been merged and passed to the action controller.
	 */
	private _handleLegacyOnselect = (event : CustomEvent) : void =>
	{
		const datagrid = this._datagrid;
		if(!datagrid || !event.composedPath().includes(datagrid))
		{
			return;
		}
		if(!event.defaultPrevented)
		{
			this.legacyOnselect?.call(this, this.getSelection().ids, this);
		}
	};

	/**
	 * Invoke a legacy `onfiledrop` XET handler.  Returning false cancels the
	 * same default action cancelled by preventDefault() on `et2-filedrop`.
	 */
	private _handleLegacyOnfiledrop = (event : CustomEvent<{rowUid : string; files : File[]}>) : void =>
	{
		if(this.onfiledrop?.call(this, event.detail.rowUid, event.detail.files) === false)
		{
			event.preventDefault();
		}
	};

	/**
	 * Keep only one active row visible across parent and child grids.
	 */
	private _handleActiveRowChanged = (event : CustomEvent<{ activeRowId? : string; activeRowIndex? : number }>) =>
	{
		const sourceGrid = this._eventSourceDatagrid(event);
		if(sourceGrid && (sourceGrid === this._datagrid || this._childGrids().includes(sourceGrid)))
		{
			this._syncActiveGrid(sourceGrid);
		}
	};

	/**
	 * Clear selection from all grids except the one that just selected a row.
	 */
	private _clearOtherGridSelections(sourceGrid : Et2Datagrid)
	{
		const grids = [
			this._datagrid,
			...this._childGrids()
		].filter((grid) : grid is Et2Datagrid => !!grid && grid !== sourceGrid);
		for(const grid of grids)
		{
			this._selectionByGridId.delete(this._selectionGridId(grid));
			grid.clearSelection?.(false);
		}
	}

	/**
	 * Resolve the datagrid instance that originated a composed event.
	 */
	private _eventSourceDatagrid(event : Event) : Et2Datagrid | null
	{
		return (event.composedPath?.() || []).find((target) => target instanceof Et2Datagrid) as Et2Datagrid | null;
	}

	/**
	 * Build a stable key for selection state in the parent grid or a child grid.
	 */
	private _selectionGridId(grid : Et2Datagrid) : string
	{
		return grid === this._datagrid ? "parent" : `child:${grid.parentRowId || ""}`;
	}

	/**
	 * Merge parent and child grid selections into the legacy Nextmatch detail shape.
	 */
	private _mergedSelectionDetail(detail : { activeRowId? : string; activeRowIndex? : number })
	{
		const selectedRowIds = Array.from(new Set(
			Array.from(this._selectionByGridId.values()).flatMap((selection) => selection.selectedRowIds)
		));
		const allSelected = Array.from(this._selectionByGridId.values()).some((selection) => selection.allSelected);
		return {
			...detail,
			selectedRowIds,
			allSelected
		};
	}

	/**
	 * Clear active-row state in sibling grids when another grid takes focus.
	 */
	private _syncActiveGrid(activeGrid : Et2Datagrid)
	{
		if(activeGrid !== this._datagrid)
		{
			this._datagrid?.clearActiveRow?.();
		}
		for(const childGrid of this._childGrids())
		{
			if(childGrid !== activeGrid)
			{
				childGrid.clearActiveRow?.();
			}
		}
	}

	/**
	 * Return all currently rendered child datagrids inside expanded rows.
	 */
	private _childGrids() : Et2Datagrid[]
	{
		const datagrid = this._datagrid;
		const childGrids : Et2Datagrid[] = [];
		const stack = datagrid ? [datagrid] : [];
		while(stack.length)
		{
			const grid = stack.shift()!;
			const directChildren = Array.from(grid.shadowRoot?.querySelectorAll("et2-datagrid") || []) as Et2Datagrid[];
			for(const childGrid of directChildren)
			{
				childGrids.push(childGrid);
				stack.push(childGrid);
			}
		}
		return childGrids;
	}

	/**
	 * Route context-menu requests to placeholder or row action popups.
	 */
	private _handleContextMenu = (event : MouseEvent) =>
	{
		// Developer abort context menu
		if(event.ctrlKey)
		{
			return;
		}
		const placeholderStateElement = this._getPlaceholderStateElement(event);
		const rowElement = this._getContextMenuRowElement(event);
		if(!placeholderStateElement && !rowElement)
		{
			return;
		}
		// Capture-phase intercept to ensure exactly one popup flow runs.
		event.preventDefault();
		event.stopPropagation();
		if(placeholderStateElement)
		{
			const configuredActions = this._actionController.getPlaceholderActionIds();
			if(this._actionController.triggerPlaceholderPopup(event, configuredActions, placeholderStateElement))
			{
				return;
			}
		}
		if(this._actionController.triggerPopupForRow(event))
		{
			return;
		}
	};

	/**
	 * Execute the default row action on non-interactive row double-click.
	 */
	private _handleDoubleClick = (event : MouseEvent) =>
	{
		if(event.defaultPrevented || event.button !== 0)
		{
			return;
		}
		if(this._isInteractiveRowEventTarget(event))
		{
			return;
		}
		const rowElement = this._getContextMenuRowElement(event);
		if(!rowElement)
		{
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		window.getSelection?.()?.removeAllRanges?.();
		this._actionController.triggerDefaultActionForRow(event);
	};

	/**
	 * Resolve row element for context-menu event from composed path.
	 */
	private _getContextMenuRowElement(event : MouseEvent) : HTMLElement | null
	{
		const path = event.composedPath?.() || [];
		for(const node of path)
		{
			if(node instanceof HTMLElement && node.closest?.("[data-row-id]"))
			{
				return node.closest("[data-row-id]") as HTMLElement;
			}
		}
		return null;
	}

	/**
	 * Detect row interactions that should remain native interactive element events.
	 */
	private _isInteractiveRowEventTarget(event : MouseEvent) : boolean
	{
		const rowElement = this._getContextMenuRowElement(event);
		if(!rowElement)
		{
			return false;
		}
		const interactiveSelector = [
			"a[href]",
			"[role='link']",
			".et2_clickable"
		].join(",");
		const path = event.composedPath?.() || [];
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
	 * True when interaction target belongs to datagrid empty-state placeholder container.
	 */
	private _getPlaceholderStateElement(event : MouseEvent) : HTMLElement | null
	{
		const path = event.composedPath?.() || [];
		for(const node of path)
		{
			if(node instanceof HTMLElement && node.classList.contains("dg-state"))
			{
				return node;
			}
		}
		return null;
	}

	/**
	 * Render A-Z letter controls when explicitly enabled or when a letter filter is currently active.
	 */
	private _renderLetterSearch()
	{
		const currentLetterValue = this._filters.searchletter || "";
		const currentLetter = typeof currentLetterValue === "string" ? currentLetterValue : "";
		if((!this.lettersearch && !currentLetter) || (this.lettersearch && !this._lettersearchVisible))
		{
			return null;
		}
		const letters = this.egw().lang("ABCDEFGHIJKLMNOPQRSTUVWXYZ").split("");
		return html`
            <div class="nextmatch_lettersearch">
                ${letters.map((letter) => html`
                    <button
                            type="button"
                            class=${`lettersearch ${letter === currentLetter ? "lettersearch_active" : ""}`}
                            @click=${() => this.applyFilters({searchletter: letter || false})}
                    >${letter}
                    </button>
                `)}
                <button
                        type="button"
                        class=${`lettersearch ${!currentLetter ? "lettersearch_active" : ""}`}
                        @click=${() => this.applyFilters({searchletter: false})}
                >${this.egw().lang("all")}
                </button>
            </div>
		`;
	}

	/**
	 * Open the row action popup from keyboard Enter.
	 */
	private _handleKeydown = (event : KeyboardEvent) =>
	{
		if(event.key !== "Enter")
		{
			return;
		}
		if(this._actionController.triggerPopupForRow(event))
		{
			event.preventDefault();
			event.stopPropagation();
		}
	};

	/**
	 * Let nextmatch action shortcuts run before the datagrid handles navigation
	 * keys and stops their propagation.
	 */
	private _handleActionShortcut = (event : KeyboardEvent) =>
	{
		if(this._actionController.handleShortcut(event))
		{
			event.preventDefault();
			event.stopPropagation();
		}
	};

	/**
	 * Forward pointerdown to the action controller for long-press/drag setup.
	 */
	private _handlePointerDown = (event : PointerEvent) =>
	{
		this._actionController.handlePointerDown(event);
	};

	/**
	 * Forward pointer movement to cancel long-press when needed.
	 */
	private _handlePointerMove = (event : PointerEvent) =>
	{
		this._actionController.handlePointerMove(event);
	};

	/**
	 * Reset any pending touch long-press state and clear rows that were armed for drag.
	 */
	private _cancelLongPress = (_event? : Event) =>
	{
		this._actionController.clearPreparedDragRow();
		this._actionController.cancelLongPress();
	};

	/**
	 * Prevent native drag-start from resize handles before the action controller sees it.
	 */
	private _handleDragStartCapture = (event : DragEvent) =>
	{
		if(!this._isColumnResizeDragStart(event))
		{
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		event.stopImmediatePropagation?.();
	};

	/**
	 * Check whether a dragstart belongs to the column resize handle.
	 */
	private _isColumnResizeDragStart(event : DragEvent) : boolean
	{
		const path = event.composedPath?.() || [];
		if(path.some((target) =>
			target instanceof HTMLElement &&
			!!target.closest?.(".dg-col-resize-handle")))
		{
			return true;
		}
		if(typeof event.clientX !== "number" || typeof event.clientY !== "number")
		{
			return false;
		}
		const deepTarget = this._deepElementFromPoint(this.shadowRoot, event.clientX, event.clientY);
		return !!deepTarget?.closest?.(".dg-col-resize-handle");
	}

	/**
	 * Resolve the deepest shadow-DOM element at a point.
	 */
	private _deepElementFromPoint(root : Document | ShadowRoot | null, x : number, y : number) : HTMLElement | null
	{
		let element = root?.elementFromPoint?.(x, y) as HTMLElement | null;
		let lastElement : HTMLElement | null = null;
		while(element && element !== lastElement)
		{
			lastElement = element;
			const next = element.shadowRoot?.elementFromPoint?.(x, y) as HTMLElement | null;
			if(!next || next === element)
			{
				break;
			}
			element = next;
		}
		return element;
	}

	/**
	 * Render the orchestration shell.
	 * We explicitly set `._parent` so Et2Datagrid can participate in Et2Widget array manager lookup.
	 */
	render()
	{
		const hasSlottedNoResults = !!this.querySelector("[slot='noResults']");
		const metaColumnWidth = "max(var(--sl-spacing-large), 6px)";
		const effectiveView = this._effectiveView();
		return html`
				<div part="header"><slot name="header"></slot></div>
                ${this._renderLetterSearch()}
				<et2-datagrid
                        part="grid"
                        exportparts="rows, row, header"
                        ._parent=${this}
                        .view=${effectiveView}
                        .columns=${this._currentColumns}
                        .templateData=${this._templateData}
                        .rowCustomizer=${this._customizeDatagridRow}
                        .rowStylesheets=${this._rowStylesheets}
                        .columnPreferenceName=${this.columnPreferenceName}
                        .dataProvider=${this._dataProvider}
                        .expansionConfig=${this._datagridExpansionConfig()}
                        .configurationLoading=${this._templateLoading}
                        .emptyStateText=${this.placeholder}
                        .emptyStateActionMenu=${this._hasPlaceholderActions}
                        .filterAction=${this._ownFilterDrawer}
                        .filterActive=${this._ownFilterDrawer && this._hasActiveFilters()}
                        @et2-datagrid-filters=${this._filterDrawer.toggle}
                        selection-mode="multiple"
                        style=${styleMap({"--meta-column-width": metaColumnWidth})}
                >
                    ${hasSlottedNoResults
                      ? html`
                                <slot name="noResults" slot="noResults"></slot>`
                      : null}
                </et2-datagrid>
                <div part="footer">
                    <slot name="footer"></slot>
                </div>
                ${this._ownFilterDrawer ? this._filterDrawer.render(html`<slot name="filter"></slot>`, this._hasActiveFilters()) : nothing}
		`;
	}
}
