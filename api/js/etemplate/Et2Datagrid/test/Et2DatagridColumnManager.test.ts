import {assert} from "@open-wc/testing";
import {
	Et2DatagridColumnManager,
	Et2DatagridColumnResizeDragState
} from "../Et2DatagridColumnManager.ts";
import {Et2DatagridColumn} from "../Et2Datagrid.types.ts";

describe("Et2DatagridColumnManager", () =>
{
	/**
	 * Contract under test:
	 * - Grid track string normalizes relative and pixel widths consistently.
	 *
	 * Setup strategy:
	 * - Build track widths from percentage, pixel, and unitless+minWidth columns.
	 *
	 * Pass criteria:
	 * - Relative widths render as `fr`, pixel widths stay `px`, and minWidth is normalized.
	 */
	it("normalizes relative and pixel track widths", () =>
	{
		const manager = new Et2DatagridColumnManager();
		const trackString = manager.columnWidths([
			{key: "a", title: "A", width: "30%"},
			{key: "b", title: "B", width: "240px"},
			{key: "c", title: "C", width: "120", minWidth: "90"}
		] as Et2DatagridColumn[]);

		assert.include(trackString, "30fr", "percentage widths should normalize to fr grid tracks");
		assert.include(trackString, "240px", "pixel widths should stay pixel");
		assert.include(trackString, "minmax(90px, 120px)", "unitless minWidth should normalize to px");
	});

	/**
	 * Contract under test:
	 * - Decimal width definitions are accepted by width normalization.
	 *
	 * Setup strategy:
	 * - Normalize decimal `px`, `%`, `fr`, and unitless width strings.
	 *
	 * Pass criteria:
	 * - Relative decimals keep relative tracks and pixel decimals keep pixel tracks.
	 */
	it("normalizes decimal width inputs without falling back to auto", () =>
	{
		const manager = new Et2DatagridColumnManager();
		assert.equal(manager.normalizeColumnWidth("10.5px"), "10.5px", "decimal pixel widths should be preserved");
		assert.equal(manager.normalizeColumnWidth("12.5%"), "12.5fr", "decimal percentage widths should normalize to fr");
		assert.equal(manager.normalizeColumnWidth("2.2fr"), "2.2fr", "decimal fr widths should be preserved");
		assert.equal(manager.normalizeColumnWidth("44.5"), "44.5px", "unitless decimal widths should normalize to px");
		assert.equal(manager.normalizeColumnWidth("6em"), "6em", "em widths should keep their unit, not become px");
		assert.equal(manager.normalizeColumnWidth("4.5em"), "4.5em", "decimal em widths should keep their unit");
	});

	/**
	 * Contract under test:
	 * - Unset column widths normalize to a content-independent track, not `auto`.
	 *
	 * Setup strategy:
	 * - Normalize an empty/undefined width string.
	 *
	 * Pass criteria:
	 * - Result is `1fr`. `auto` tracks resolve against each grid instance's own
	 *   content, so the header row and every body row (separate grid contexts
	 *   sharing the same --column-sizes value) can disagree on an auto column's
	 *   width and drift out of alignment; `1fr` resolves identically everywhere.
	 */
	it("normalizes unset width to 1fr instead of auto", () =>
	{
		const manager = new Et2DatagridColumnManager();
		assert.equal(manager.normalizeColumnWidth(undefined), "1fr", "unset width should not fall back to auto");
		assert.equal(manager.normalizeColumnWidth(""), "1fr", "empty width should not fall back to auto");
	});

	/**
	 * Contract under test:
	 * - `columnLengthToPx` resolves `em` lengths against the caller's root
	 *   font-size instead of silently treating them as unparseable.
	 *
	 * Setup strategy:
	 * - Convert an `em` minWidth with the default 16px factor and an explicit
	 *   custom factor.
	 *
	 * Pass criteria:
	 * - Result scales with the font-size factor. Default-minWidth floors
	 *   (Et2RowProvider's date/date-time/other em values) are authored in
	 *   `em` specifically so they match the CSS `minmax()` floor; if this
	 *   conversion silently returned null (as it did before `em` support was
	 *   added), interactive resize would fall back to a trivial ~1px/16px
	 *   floor instead of the intended one, and the resize-limit indicator
	 *   would only appear once a column was already far too narrow.
	 */
	/**
	 * Contract under test:
	 * - An em width counts towards the fixed width at the datagrid's font-size, not as its bare number.
	 *
	 * Pass criteria:
	 * - 6em at 14px plus 10px gives 94px fixed width; the fr column only adds relative units.
	 */
	it("counts em widths as fixed width at the given font-size", () =>
	{
		const manager = new Et2DatagridColumnManager();
		const metrics = manager.visibleColumnWidthMetrics([
			{key: "a", width: "6em"} as Et2DatagridColumn,
			{key: "b", width: "10px"} as Et2DatagridColumn,
			{key: "c", width: "2fr"} as Et2DatagridColumn
		], 500, 14);
		assert.equal(metrics.fixedWidthPx, 94, "6em at 14px should count as 84px");
		assert.equal(metrics.relativeWidthUnits, 2, "only the fr column is relative");
	});

	it("resolves em minWidth lengths using the root font-size factor", () =>
	{
		const manager = new Et2DatagridColumnManager();
		assert.equal(manager.columnLengthToPx("3em", 1000, 1000, 1), 48, "3em should resolve to 48px at the default 16px root font-size");
		assert.equal(manager.columnLengthToPx("3em", 1000, 1000, 1, 20), 60, "3em should scale with a custom root font-size factor");
		assert.notEqual(manager.columnLengthToPx("3em", 1000, 1000, 1), null, "em lengths should not be treated as unparseable");
	});

	/**
	 * Contract under test:
	 * - Growing a column steals width proportionally from eligible right-side donors.
	 *
	 * Setup strategy:
	 * - Resize first column wider with two equal pixel donors to the right.
	 *
	 * Pass criteria:
	 * - Resized column grows to target; donors shrink evenly.
	 */
	it("distributes growth stealing across all right-side donor columns", () =>
	{
		const manager = new Et2DatagridColumnManager();
		const columns : Et2DatagridColumn[] = [
			{key: "a", title: "A", width: "100px"},
			{key: "b", title: "B", width: "100px"},
			{key: "c", title: "C", width: "100px"}
		];
		const drag : Et2DatagridColumnResizeDragState = {
			columnIndex: 0,
			columnKey: "a",
			startWidthPx: 100,
			currentWidthPx: 140,
			totalVisibleWidthPx: 300,
			fixedWidthPx: 300,
			relativeWidthUnits: 0,
			minWidthPx: 16,
			maxWidthPx: 1000,
			widthKind: "pixel",
			widthUnit: "px"
		};

		const committed = manager.commitResize(columns, columns, drag, 16);
		assert.isNotNull(committed, "resize should commit");
		assert.equal(committed!.columns[0].width, "140px", "resized column should grow to target");
		assert.equal(committed!.columns[1].width, "80px", "first right donor should share shrink");
		assert.equal(committed!.columns[2].width, "80px", "second right donor should share shrink");
	});

	/**
	 * Contract under test:
	 * - Rightmost growth is allowed without donor redistribution.
	 *
	 * Setup strategy:
	 * - Resize last column wider where no right-side donors exist.
	 *
	 * Pass criteria:
	 * - Target column grows; unaffected columns stay unchanged.
	 */
	it("allows rightmost column growth when there are no right-side donors", () =>
	{
		const manager = new Et2DatagridColumnManager();
		const columns : Et2DatagridColumn[] = [
			{key: "a", title: "A", width: "100px"},
			{key: "b", title: "B", width: "100px"}
		];
		const drag : Et2DatagridColumnResizeDragState = {
			columnIndex: 1,
			columnKey: "b",
			startWidthPx: 100,
			currentWidthPx: 160,
			totalVisibleWidthPx: 200,
			fixedWidthPx: 200,
			relativeWidthUnits: 0,
			minWidthPx: 16,
			maxWidthPx: 1000,
			widthKind: "pixel",
			widthUnit: "px"
		};

		const committed = manager.commitResize(columns, columns, drag, 16);
		assert.isNotNull(committed, "resize should commit");
		assert.equal(committed!.columns[1].width, "160px", "rightmost column should grow without donors");
		assert.equal(committed!.columns[0].width, "100px", "left column should remain unchanged");
	});

	/**
	 * Contract under test:
	 * - Resize commit is rejected when drag metadata does not match target column identity.
	 *
	 * Setup strategy:
	 * - Use a drag state with mismatched `columnKey` for the indexed column.
	 *
	 * Pass criteria:
	 * - `commitResize()` returns `null`.
	 */
	it("returns null when drag key does not match target column", () =>
	{
		const manager = new Et2DatagridColumnManager();
		const columns : Et2DatagridColumn[] = [
			{key: "a", title: "A", width: "100px"},
			{key: "b", title: "B", width: "100px"}
		];
		const drag : Et2DatagridColumnResizeDragState = {
			columnIndex: 1,
			columnKey: "wrong-key",
			startWidthPx: 100,
			currentWidthPx: 130,
			totalVisibleWidthPx: 200,
			fixedWidthPx: 200,
			relativeWidthUnits: 0,
			minWidthPx: 16,
			maxWidthPx: 1000,
			widthKind: "pixel",
			widthUnit: "px"
		};

		const committed = manager.commitResize(columns, columns, drag, 16);
		assert.isNull(committed, "resize should be rejected when drag key does not match indexed column");
	});

	/**
	 * Contract under test:
	 * - Resized widths are clamped to drag min/max boundaries.
	 *
	 * Setup strategy:
	 * - Perform one undersized shrink and one oversized growth using the same base columns.
	 *
	 * Pass criteria:
	 * - Shrink result equals min bound; growth result equals max bound.
	 */
	it("clamps resized column width to drag min/max bounds", () =>
	{
		const manager = new Et2DatagridColumnManager();
		const columns : Et2DatagridColumn[] = [
			{key: "a", title: "A", width: "100px"},
			{key: "b", title: "B", width: "100px"}
		];

		const shrinkDrag : Et2DatagridColumnResizeDragState = {
			columnIndex: 0,
			columnKey: "a",
			startWidthPx: 100,
			currentWidthPx: 5,
			totalVisibleWidthPx: 200,
			fixedWidthPx: 200,
			relativeWidthUnits: 0,
			minWidthPx: 40,
			maxWidthPx: 1000,
			widthKind: "pixel",
			widthUnit: "px"
		};
		const shrunk = manager.commitResize(columns, columns, shrinkDrag, 16);
		assert.isNotNull(shrunk, "shrink resize should commit");
		assert.equal(shrunk!.columns[0].width, "40px", "shrink should clamp at minWidthPx");

		const growDrag : Et2DatagridColumnResizeDragState = {
			...shrinkDrag,
			currentWidthPx: 9999,
			maxWidthPx: 130
		};
		const grown = manager.commitResize(columns, columns, growDrag, 16);
		assert.isNotNull(grown, "grow resize should commit");
		assert.equal(grown!.columns[0].width, "130px", "growth should clamp at maxWidthPx");
	});

	/**
	 * Contract under test:
	 * - Relative-unit columns preserve relative units after resize and donor redistribution.
	 *
	 * Setup strategy:
	 * - Resize an `fr` column in a mixed `fr`/`px` set.
	 *
	 * Pass criteria:
	 * - Resized relative column and relative donor remain `fr`; pixel donor remains `px`.
	 */
	it("preserves relative units when resizing relative columns and donors", () =>
	{
		const manager = new Et2DatagridColumnManager();
		const columns : Et2DatagridColumn[] = [
			{key: "a", title: "A", width: "1fr"},
			{key: "b", title: "B", width: "1fr"},
			{key: "c", title: "C", width: "100px"}
		];
		const drag : Et2DatagridColumnResizeDragState = {
			columnIndex: 0,
			columnKey: "a",
			startWidthPx: 100,
			currentWidthPx: 160,
			totalVisibleWidthPx: 300,
			fixedWidthPx: 100,
			relativeWidthUnits: 2,
			minWidthPx: 16,
			maxWidthPx: 1000,
			widthKind: "relative",
			widthUnit: "fr"
		};

		const committed = manager.commitResize(columns, columns, drag, 16);
		assert.isNotNull(committed, "relative resize should commit");
		assert.match(String(committed!.columns[0].width), /fr$/, "resized relative column should remain fr");
		assert.match(String(committed!.columns[1].width), /fr$/, "relative donor should remain fr");
		assert.match(String(committed!.columns[2].width), /px$/, "pixel donor should remain px");
	});

	/**
	 * Contract under test:
	 * - Percentage columns keep percentage units after resize.
	 *
	 * Setup strategy:
	 * - Resize a percentage column to a width that would otherwise be computed in pixels.
	 *
	 * Pass criteria:
	 * - Resized percentage column persists rounded `%`, not `px` or `auto`.
	 */
	it("preserves percentage units after resize", () =>
	{
		const manager = new Et2DatagridColumnManager();
		const columns : Et2DatagridColumn[] = [
			{key: "a", title: "A", width: "33%"},
			{key: "b", title: "B", width: "67%"}
		];
		const drag : Et2DatagridColumnResizeDragState = {
			columnIndex: 0,
			columnKey: "a",
			startWidthPx: 100,
			currentWidthPx: 125,
			totalVisibleWidthPx: 300,
			fixedWidthPx: 0,
			relativeWidthUnits: 100,
			minWidthPx: 16,
			maxWidthPx: 1000,
			widthKind: "relative",
			widthUnit: "%"
		};

		const committed = manager.commitResize(columns, columns, drag, 16);
		assert.isNotNull(committed, "percentage resize should commit");
		assert.match(String(committed!.columns[0].width), /%$/, "resized percentage column should remain percentage");
		assert.notEqual(committed!.columns[0].width, "auto", "resized percentage column should not become auto");
		assert.notMatch(String(committed!.columns[0].width), /px$/, "resized percentage column should not become pixels");
		assert.equal(
			committed!.columns[0].width,
			"42%",
			"persisted percentage width should be rounded but keep its unit"
		);
	});

	/**
	 * Contract under test:
	 * - Proportional `fr` columns keep `fr` units after resize.
	 *
	 * Setup strategy:
	 * - Resize an `fr` column using pixel drag math.
	 *
	 * Pass criteria:
	 * - Resized proportional column persists rounded `fr`, not `px` or `auto`.
	 */
	it("preserves fr units after resize", () =>
	{
		const manager = new Et2DatagridColumnManager();
		const columns : Et2DatagridColumn[] = [
			{key: "a", title: "A", width: "1fr"},
			{key: "b", title: "B", width: "2fr"}
		];
		const drag : Et2DatagridColumnResizeDragState = {
			columnIndex: 0,
			columnKey: "a",
			startWidthPx: 100,
			currentWidthPx: 150,
			totalVisibleWidthPx: 300,
			fixedWidthPx: 0,
			relativeWidthUnits: 3,
			minWidthPx: 16,
			maxWidthPx: 1000,
			widthKind: "relative",
			widthUnit: "fr"
		};

		const committed = manager.commitResize(columns, columns, drag, 16);
		assert.isNotNull(committed, "fr resize should commit");
		assert.match(String(committed!.columns[0].width), /fr$/, "resized fr column should remain fr");
		assert.notEqual(committed!.columns[0].width, "auto", "resized fr column should not become auto");
		assert.notMatch(String(committed!.columns[0].width), /px$/, "resized fr column should not become pixels");
	});
});
