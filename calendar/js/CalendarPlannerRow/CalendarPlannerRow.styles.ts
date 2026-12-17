/**
 * Styles of calendar-planner_row
 *
 * The row is an item of the planner's grid spanning both its columns, and takes them over
 * (subgrid): the title in the first, the events' area in the second.  The events' area is one
 * line of events (`--planner-line-height`) high per lane, at least one; the events are placed in it
 * by their custom properties (see calendar-event, layout "planner").  The days of a yearly planner
 * row are a grid of 31 columns behind the events.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {css} from "lit";

export default css`
	:host {
		display: grid;
		grid-column: 1 / -1;
		grid-template-columns: subgrid;
		position: relative;
		z-index: 2;
		min-width: 0;
		/* A hairline, as the planner's --planner-border */
		border-top: var(--planner-border, 1px solid var(--sl-color-neutral-400));
	}

	:host([hidden]) {
		display: none;
	}

	:host([current]) {
		background-color: var(--planner-current-background, color-mix(in srgb, var(--sl-color-neutral-1000, black) 5%, transparent));
	}

	:host(:hover) {
		background-color: var(--planner-hover-background, color-mix(in srgb, var(--sl-color-primary-400) 20%, transparent));
	}

	/* The title stays in view when the planner scrolls sideways */
	.row__label {
		position: sticky;
		left: 0;
		z-index: 25;
		box-sizing: border-box;
		min-width: 0;
		padding: 0 0.2em 0 1.4em;
		line-height: var(--planner-line-height, 1.6em);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		border-right: var(--planner-border, 1px solid var(--sl-color-neutral-400));
		background-color: var(--planner-label-background, var(--sl-color-neutral-0));
	}

	:host([current]) .row__label {
		background-image: linear-gradient(var(--planner-current-background, color-mix(in srgb, var(--sl-color-neutral-1000, black) 5%, transparent)) 0 0);
	}

	.row__label.et2_clickable {
		cursor: pointer;
	}

	.row__label.et2_clickable:hover {
		text-decoration: underline;
	}

	/* A category with sub-categories: clicking its title shows them */
	:host([has-children]) .row__label::before {
		content: "\\25B6";
		display: inline-block;
		width: 1.2em;
		margin-left: -1.2em;
		font-size: 0.8em;
	}

	.row__events {
		position: relative;
		min-width: 0;
		/* Nothing placed in it (a marker's label at its end) makes the planner wider */
		overflow-x: clip;
		height: calc(var(--lanes, 1) * var(--planner-line-height, 1.6em));
	}

	/* Days of a yearly planner row, behind the events */
	.row__days {
		/* Fills the events' area behind the events, which are placed absolutely in it */
		position: absolute;
		inset: 0;
		display: grid;
		grid-template-columns: repeat(31, minmax(0, 1fr));
		pointer-events: none;
	}

	.row__day {
		grid-row: 1;
	}

	.row__day--weekend {
		background-color: var(--planner-weekend-background, var(--sl-color-neutral-200));
	}

	.row__day--holiday,
	.row__day--birthday {
		background-color: var(--planner-holiday-background, color-mix(in srgb, var(--sl-color-primary-300) 50%, transparent));
		/* Takes the pointer, to show its name (title) on hover; what the pointer does there still
		   reaches the row */
		pointer-events: auto;
	}

	.row__day--today {
		/* A tint of the theme's colour for today: the full colour would cover a whole month row */
		background-color: color-mix(in srgb, var(--current-day-color, var(--sl-color-success-500)) 25%, transparent);
	}

	/* Days the month does not have */
	.row__day--missing {
		margin: 0.1em 0;
		/* A hairline: one CSS pixel whatever the font size */
		border: 1px dashed var(--sl-color-neutral-500);
		border-right: none;
		background-color: var(--sl-color-neutral-0);
	}

	calendar-event {
		min-width: 0.3em;
	}

	/* The highlighted time span */
	.row__marker {
		/* Placed by time like the events, over them */
		position: absolute;
		top: 0;
		bottom: 0;
		left: calc(var(--marker-left, 0) * 1%);
		width: calc(var(--marker-width, 0) * 1%);
		/* A marker of no length (a point in time) still shows as a line of two screen pixels */
		min-width: 2px;
		z-index: 30;
		pointer-events: none;
		background-color: var(--planner-marker-background, color-mix(in srgb, var(--sl-color-primary-700) 25%, transparent));
	}

	.row__marker--hover {
		background-color: var(--planner-hover-marker-background, color-mix(in srgb, var(--sl-color-primary-700) 10%, transparent));
		/* A hairline: one CSS pixel whatever the font size */
		border-left: 1px dotted var(--sl-color-neutral-700);
	}

	.row__marker-label {
		/* The time span's text, beside the marker's right edge, wherever that is */
		position: absolute;
		left: 100%;
		bottom: 0;
		padding: 0 0.2em;
		white-space: nowrap;
		font-size: 0.85em;
		line-height: 1.2;
		background-color: color-mix(in srgb, var(--sl-color-neutral-0) 80%, transparent);
	}

	/* Near the row's end: before the marker's right edge, so it stays in the row */
	.row__marker--label-before .row__marker-label {
		left: auto;
		right: 0;
	}

	.row__marker-label:empty {
		display: none;
	}

	@media print {
		:host(:hover) {
			background-color: transparent;
		}

		.row__marker {
			display: none;
		}
	}
`;
