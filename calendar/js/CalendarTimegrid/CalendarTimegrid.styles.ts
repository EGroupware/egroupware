/**
 * Styles of calendar-timegrid
 *
 * The time grid is a flex column: owner name, then the part that scrolls.  The scrolling part
 * gets its height from the time grid, never from its content, and holds one CSS grid: the header
 * row (corner and the day columns' headers, which are sticky) and the body row (time scale behind,
 * day columns on top).  The grid's height is a share of the scrolling part's (a percentage), so
 * that the body row is `--timegrid-scale` times the visible height below the header (the
 * scrolling part's height less `--timegrid-header-height`): the working hours plus one hour fill
 * what is visible.  A percentage, not container units: in a size container the browser works out
 * the styles of everything inside again on every change, here those of all events.
 *
 * Fixed (the container's rows do not fit): the scrolling part is sized by its content, so it has
 * nothing to scroll.  It hides its overflow all the same (instead of clipping it), which keeps it
 * the scrolling container that its sticky parts stick to, below the owner's name: the day headers,
 * and time and title of events that start before the working hours.  The body row is the rest of
 * the time grid's height, at least one line per working time row, and shows the working hours
 * only: the time scale has only their rows, and `--day-shown-start` / `--day-shown-minutes` tell
 * the day columns and their events which minutes the body row shows.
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
		flex: 1 1 0;
		height: 100%;
		min-height: 0;
		overflow: hidden;
		page-break-inside: avoid;
		/* A hairline: one CSS pixel whatever the font size */
		--timegrid-border: 1px solid var(--timegrid-border-color, var(--sl-color-neutral-400, silver));
	}

	.timegrid {
		flex: 1 1 auto;
		display: flex;
		flex-direction: column;
		min-height: 0;
		position: relative;
		--timegrid-labels: var(--timegrid-labels-width, 4.2em);
	}

	.timegrid--twelve-hour {
		--timegrid-labels: var(--timegrid-labels-width, 4.7em);
	}

	/* The owner's name above the days */
	.timegrid__owner {
		flex: 0 0 auto;
		margin-left: var(--timegrid-labels);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		text-align: center;
		color: var(--timegrid-owner-color, white);
		background-color: var(--timegrid-owner-background, #2D6393);
	}

	/* The larger text is the name's, so the bar's margin is the time scale's width (both in em) */
	.timegrid__owner-name {
		font-size: 1.15em;
		line-height: 1.5;
	}

	.timegrid__owner.et2_clickable {
		cursor: pointer;
	}

	.timegrid__scroll {
		flex: 1 1 0;
		min-height: 0;
		position: relative;
		overflow-x: hidden;
		overflow-y: auto;
		line-height: 1.2;
		scroll-padding-top: var(--timegrid-header-height, 0px);
		cursor: default;
		/* Pressing and dragging creates, resizes and moves events instead of selecting text */
		-webkit-user-select: none;
		user-select: none;
	}

	/* Measures --timegrid-line-height */
	.timegrid__line {
		/* A probe that is read, not shown: it must not take part in the layout */
		position: absolute;
		width: 0;
		height: var(--timegrid-line-height, 1lh);
		visibility: hidden;
		pointer-events: none;
	}

	.timegrid__grid {
		position: relative;
		display: grid;
		grid-template-columns: [labels] var(--timegrid-labels) repeat(var(--timegrid-columns, 1), minmax(0, 1fr));
		/* Header, plus --timegrid-scale times what the scrolling part shows below the header */
		height: calc(var(--timegrid-header-height, 0px) + var(--timegrid-scale, 1) * max(0px, 100% - var(--timegrid-header-height, 0px)));
		grid-template-rows: [header] auto [body] minmax(0, 1fr);
	}

	/* Week number, above the time scale */
	.timegrid__corner {
		grid-column: labels;
		grid-row: header;
		position: sticky;
		top: 0;
		z-index: 31;
		min-height: 1ex;
		font-size: 1.15em;
		line-height: 1.9;
		text-align: center;
		white-space: nowrap;
		overflow: hidden;
		border-bottom: var(--timegrid-border);
		/* Its line lies on the line of the first time row below it, not above it as a second one */
		margin-bottom: -1px;
		background-color: var(--daycol-header-background, var(--sl-color-neutral-0, white));
	}

	.timegrid__corner.et2_clickable {
		cursor: pointer;
	}

	/* Time scale: one row per time slot, all across, the time at the left.  The rows share the
	   body row evenly; a row cut by the end of what is shown is shorter (a smaller flex-grow).
	   The days are above it (transparent), so its shading and hour lines run through them. */
	.timegrid__rows {
		grid-column: 1 / -1;
		grid-row: body;
		display: flex;
		flex-direction: column;
		min-height: 0;
		overflow: hidden;
	}

	.timegrid__row {
		flex: 1 1 0;
		min-height: 0;
		box-sizing: border-box;
	}

	.timegrid__row:not(.timegrid__row--work) {
		background-color: var(--timegrid-off-hours-background, color-mix(in srgb, var(--sl-color-neutral-500, grey) 10%, transparent));
	}

	.timegrid__time {
		box-sizing: border-box;
		width: var(--timegrid-labels);
		height: 100%;
		padding-left: 0.4em;
		font-size: 0.75em;
		line-height: 1.3;
		text-align: left;
		white-space: nowrap;
		overflow: hidden;
	}

	/* A line at each full hour, across the time scale and all days */
	.timegrid__row--hour {
		border-top: var(--timegrid-border);
	}

	/* Each day spans header and body row; its own rows line up with them */
	calendar-daycol {
		grid-row: header / span 2;
		grid-template-rows: subgrid;
		height: auto;
		/* No layer of its own (no z-index): its title, which stays in view while scrolling, has to
		   be over the line of the current time, and its events under it */
	}

	/* Cut to the working hours, the opened list of events outside them may be as high as they are */
	:host([fixed]) calendar-daycol {
		--daycol-hidden-list-max-height: calc(var(--timegrid-working-rows, 0) * var(--timegrid-line-height, 1lh));
	}

	/* The current time: the track covers today's column in the body row, its first row reaches
	   from the top of what is shown down to the current minute, the line is its second row */
	.timegrid__now-track {
		grid-row: body;
		display: grid;
		grid-template-rows: calc((var(--now, 0) - var(--day-shown-start, 0)) / var(--day-shown-minutes, 1440) * 100%) auto;
		/* Over the events, under the day titles and all-day events that stay in view while scrolling */
		z-index: 20;
		pointer-events: none;
	}

	.timegrid__now {
		grid-row: 2;
		height: 0.15em;
		background: var(--timegrid-now-color, var(--sl-color-danger-600, red));
	}

	/*
	 * Fixed: cut to the working hours, as high as needed: its share of the container, or the header
	 * plus one line per working time row
	 */
	:host([fixed]) {
		flex: 0 0 auto;
		height: auto;
		min-height: calc(100% / var(--calendar-rows, 1));
	}

	/* Nothing to scroll (sized by its content), but the scrolling container sticky parts stick to */
	:host([fixed]) .timegrid__scroll {
		flex: 1 0 auto;
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}

	:host([fixed]) .timegrid__grid {
		flex: 1 0 auto;
		height: auto;
		grid-template-rows: [header] auto [body] minmax(calc(var(--timegrid-working-rows, 0) * var(--timegrid-line-height, 1lh)), 1fr);
		/* Events before and after the working hours reach out of the body row */
		overflow: clip;
	}

	/*
	 * List: no time scale, no scrolling.  Among other rows (the weeks of a month) it takes its
	 * share of the height, but not less than a few entries need: then the rows' container scrolls.
	 */
	:host([list]) {
		flex: 1 0 var(--timegrid-list-min-height, 8em);
		height: auto;
	}

	:host([list]) .timegrid__scroll {
		overflow: hidden;
	}

	:host([list]) .timegrid__corner {
		min-height: 1em;
		line-height: 1.5;
	}

	@media print {
		/* On paper the time grid takes the width of the page, and cut to the working hours (as the
		   container prints it) most of a page's height.  A length, not a share of the page: a
		   printed page has no height to take a share of.  18cm fits A4 and Letter, landscape, with
		   the browser's margins, headers and footers. */
		:host([fixed]) {
			min-height: 18cm;
		}

		.timegrid__scroll {
			overflow-y: hidden;
		}

		/* A list is as high as its longest day, so every event is printed.  Rows that do not fit
		   the page go to the next one, a row is not split. */
		:host([list]) {
			flex: 0 0 auto;
			min-height: var(--timegrid-list-min-height, 8em);
			overflow: visible;
		}

		:host([list]) .timegrid__scroll {
			flex: 1 0 auto;
			overflow: visible;
		}

		:host([list]) .timegrid__grid {
			height: auto;
			grid-template-rows: [header] auto [body] auto;
		}
	}
`;
