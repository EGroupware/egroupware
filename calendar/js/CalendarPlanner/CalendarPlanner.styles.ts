/**
 * Styles of calendar-planner
 *
 * The planner is a flex column whose scrolling part holds one CSS grid of two columns: the row
 * titles (`--planner-label-width`) and the time part (at least as wide as the header's texts need,
 * else the planner scrolls sideways).  The first grid row is the header: the title corner and the
 * header scales, sticky at the top; the corner and the row titles are also sticky at the left.
 * Each further grid row is a calendar-planner_row, which takes over both columns (subgrid).  A last
 * grid row takes the height the rows leave, so the lines behind the rows and the titles' column
 * run down to the planner's bottom.
 *
 * Each header scale is a grid of `--units` equal columns (days, or hours); its cells span as many
 * as they cover.  The background behind the rows takes the time column of all rows, and stacks
 * one layer per scale that draws lines (all in the same grid cell), plus the current time.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {css} from "lit";

export default css`
	:host {
		display: flex;
		flex-direction: column;
		flex: 1 1 auto;
		height: 100%;
		min-height: 0;
		overflow: hidden;
		/* A hairline: one CSS pixel whatever the font size */
		--planner-border: 1px solid var(--planner-border-color, var(--sl-color-neutral-400));
	}

	.planner {
		flex: 1 1 auto;
		display: flex;
		flex-direction: column;
		min-height: 0;
		position: relative;
	}

	.planner__scroll {
		flex: 1 1 0;
		min-height: 0;
		overflow: auto;
		/* The row titles' width is a share of what is visible (cqw), not of the whole grid */
		container-type: inline-size;
		line-height: 1.2;
		cursor: default;
		/* Pressing and dragging creates, resizes and moves events instead of selecting text */
		-webkit-user-select: none;
		user-select: none;
	}

	.planner__grid {
		display: grid;
		/* The time part is at least as wide as the header's texts need (--planner-time-needed, set
		   from the number of cells), the planner scrolls sideways when it does not fit */
		grid-template-columns: [labels] var(--planner-label-width, min(12em, 30cqw)) [time] minmax(var(--planner-time-min-width, var(--planner-time-needed, 20em)), 1fr);
		/* The header, the rows (--planner-row-count, at least 1) and what is left of the height */
		grid-template-rows: auto repeat(var(--planner-row-count, 1), auto) minmax(0, 1fr);
		/* As wide as its columns need when they do not fit, so the sticky corner has room to stick */
		width: max-content;
		min-width: 100%;
		min-height: 100%;
		align-content: start;
	}

	/* Title above the row titles */
	.planner__corner {
		grid-column: labels;
		grid-row: 1;
		position: sticky;
		top: 0;
		left: 0;
		z-index: 41;
		display: flex;
		align-items: flex-end;
		padding: 0 0.3em 0.2em;
		font-weight: bold;
		border-right: var(--planner-border);
		border-bottom: var(--planner-border);
		background-color: var(--planner-header-background, var(--sl-color-neutral-100));
	}

	.planner__header {
		grid-column: time;
		grid-row: 1;
		position: sticky;
		top: 0;
		z-index: 40;
		min-width: 0;
		border-bottom: var(--planner-border);
		background-color: var(--planner-header-background, var(--sl-color-neutral-100));
	}

	.planner__scale {
		display: grid;
		grid-template-columns: repeat(var(--units, 1), minmax(0, 1fr));
	}

	.planner__cell {
		display: flex;
		justify-content: center;
		min-width: 0;
		padding: 0.1em 0;
		white-space: nowrap;
		text-align: center;
		box-sizing: border-box;
		border-left: var(--planner-border);
	}

	/* What a cell shows: its text, the year of a month, a birthday's icon */
	.planner__text {
		display: flex;
		align-items: baseline;
		gap: 0.3em;
		min-width: 0;
	}

	.planner__label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* Names of months and weeks stay in view beside the row titles when the planner scrolls
	   sideways, as long as their cell is */
	.planner__scale--months .planner__text,
	.planner__scale--weeks .planner__text,
	.planner__scale--title .planner__text {
		position: sticky;
		left: calc(var(--planner-label-width, min(12em, 30cqw)) + 0.3em);
		right: 0.3em;
	}

	.planner__cell:first-child {
		border-left: none;
	}

	.planner__scale + .planner__scale .planner__cell {
		border-top: var(--planner-border);
	}

	.planner__scale--months .planner__cell,
	.planner__scale--title .planner__cell {
		font-weight: bold;
	}

	.planner__scale--hours .planner__cell,
	.planner__scale--day_of_month .planner__cell {
		font-size: 0.85em;
	}

	.planner__cell--weekend {
		background-color: var(--planner-weekend-background, var(--sl-color-neutral-200));
	}

	.planner__cell--holiday,
	.planner__cell--birthday {
		background-color: var(--planner-holiday-background, color-mix(in srgb, var(--sl-color-primary-300) 50%, transparent));
	}

	.planner__cell--today {
		color: var(--sl-color-sky-900);
		background-color: var(--current-day-color, var(--sl-color-warning-100));
		font-weight: var(--sl-font-weight-bold, bold);
	}

	.planner__label.et2_clickable {
		cursor: pointer;
	}

	.planner__label.et2_clickable:hover {
		text-decoration: underline;
	}

	.planner__birthday {
		flex: none;
		align-self: center;
	}

	/* Behind the rows: lines, marked days, the current time */
	.planner__background {
		grid-column: time;
		display: grid;
		grid-template: minmax(0, 1fr) / minmax(0, 1fr);
		min-width: 0;
		pointer-events: none;
	}

	.planner__layer {
		grid-area: 1 / 1;
		display: grid;
		grid-template-columns: repeat(var(--units, 1), minmax(0, 1fr));
		min-width: 0;
	}

	.planner__column {
		/* A hairline: one CSS pixel whatever the font size */
		border-left: 1px dotted var(--sl-color-neutral-300);
	}

	.planner__column:first-child {
		border-left: none;
	}

	.planner__layer--weeks .planner__column {
		border-left: var(--planner-border);
	}

	.planner__column--weekend {
		background-color: var(--planner-weekend-background, color-mix(in srgb, var(--sl-color-neutral-200) 60%, transparent));
	}

	.planner__column--holiday {
		background-color: var(--planner-holiday-background, color-mix(in srgb, var(--sl-color-primary-300) 30%, transparent));
	}

	/* The titles' column below the last row */
	.planner__label-filler {
		grid-column: labels;
		grid-row: -2 / -1;
		position: sticky;
		left: 0;
		z-index: 25;
		border-right: var(--planner-border);
		background-color: var(--planner-label-background, var(--sl-color-neutral-0));
	}

	/* The current time: a line at --now percent of the time part */
	.planner__now-track {
		display: block;
		z-index: 1;
	}

	.planner__now {
		height: 100%;
		width: 0;
		margin-left: calc(var(--now, 0) * 1%);
		/* Two screen pixels: a line, not a column, at any font size, as in the other views */
		border-left: 2px solid var(--planner-now-color, var(--sl-color-danger-600));
	}

	calendar-planner_row {
		/* Over the background */
		z-index: 2;
	}

	@media print {
		:host {
			height: auto;
			overflow: visible;
		}

		.planner__scroll {
			overflow: visible;
		}

		.planner__corner,
		.planner__label-filler,
		.planner__header,
		calendar-planner_row::part(label) {
			position: static;
		}

		.planner__now-track {
			display: none;
		}
	}
`;
