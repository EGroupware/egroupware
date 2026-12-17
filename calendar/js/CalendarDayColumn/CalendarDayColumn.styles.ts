/**
 * Styles of calendar-daycol
 *
 * The host is a grid of two rows, header and events.  Inside a time grid the time grid makes the
 * host a subgrid spanning its header and body rows, so the headers of all days are as high as the
 * highest and the events part is as high as the time grid's day; the header is sticky, so it stays
 * at the top while the day scrolls.  On its own the host fills its container.
 *
 * Events placed by time are positioned by calendar-event itself from the custom properties the day
 * sets on each; the events part only has to be their containing block.  The events part shows the
 * minutes from `--day-shown-start` on, `--day-shown-minutes` of them (the whole day by default; a
 * time grid cut to the working hours sets them).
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
		grid-template-rows: auto minmax(0, 1fr);
		height: 100%;
		min-width: 0;
		position: relative;
		box-sizing: border-box;
		/* Lines between the days are hairlines: one CSS pixel whatever the font size */
		border-left: 1px solid var(--daycol-border-color, var(--sl-color-neutral-400, silver));
		transition: none;
	}

	:host([hidden]) {
		display: none;
	}

	/* Past days and days of another month: a bit darker, past days' events dimmed */
	:host([past]),
	:host([different-month]) {
		/* A tint of the theme's neutral colour, so it also darkens in a dark theme */
		background-color: var(--daycol-other-background, color-mix(in srgb, var(--sl-color-neutral-400, silver) 10%, transparent));
	}

	:host([past][different-month]) {
		background-color: var(--daycol-past-other-background, color-mix(in srgb, var(--sl-color-neutral-400, silver) 18%, transparent));
	}

	:host([past]) {
		--event-opacity: 0.7;
	}

	/*
	 * Header
	 */

	.daycol__header {
		position: sticky;
		top: 0;
		z-index: 30;
		display: flex;
		flex-direction: column;
		min-width: 0;
		min-height: 2em;
		padding-bottom: 2ex;
		box-sizing: border-box;
		/* No border of its own: the day's border at its start separates it from the day before */
		background-color: var(--daycol-header-background, var(--sl-color-neutral-0, white));
		white-space: initial;
		line-height: 1.2;
		container: daycol-header / inline-size;
	}

	.daycol__title {
		font-size: 1.15em;
		line-height: 1.9;
		text-align: center;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		/* Hairline */
		border-bottom: 1px solid var(--daycol-border-color, var(--sl-color-neutral-400, silver));
		background-color: var(--daycol-title-background, var(--sl-color-neutral-100));
		position: relative;
	}

	:host([no-title]) .daycol__title {
		display: none;
	}

	/* Content given in place of the title keeps the title's height and the line under it, so the
	   day lines up with its neighbours */
	.daycol__header-slot--filled {
		display: block;
		box-sizing: border-box;
		min-height: calc(1.15em * 1.9 + 1px);
		overflow: hidden;
		/* Hairline */
		border-bottom: 1px solid var(--daycol-border-color, var(--sl-color-neutral-400, silver));
	}

	:host([list]) .daycol__header-slot--filled {
		border: none;
	}

	:host([no-title]) .daycol__header {
		min-height: 0.5em;
	}

	.daycol__title.et2_clickable {
		cursor: pointer;
	}

	:host([different-month]) .daycol__header > * {
		color: var(--daycol-other-month-color, var(--sl-color-neutral-600, #6a6a6a));
	}

	:host([past]) .daycol__header > * {
		opacity: 0.7;
	}

	/* Showing an owner's name instead of the date */
	.daycol__title--owner {
		color: var(--daycol-owner-title-color, white);
		background: var(--daycol-owner-title-background, #2D6393);
	}

	.daycol__title--today {
		color: var(--daycol-today-color, var(--sl-color-sky-900));
		font-weight: var(--sl-font-weight-bold, bold);
		background-color: var(--current-day-color);
	}

	.daycol__title--holiday {
		background-color: var(--daycol-holiday-background, rgba(103, 159, 210, 0.5));
	}

	.daycol__title--birthday::before {
		/* An icon over the right end of the title, which keeps its date centred */
		position: absolute;
		right: 1em;
		font-family: bootstrap-icons;
		content: "\\f6ed";
	}

	/* Long day name, short day name or only the date, as the day's width allows */
	.daycol__long-date,
	.daycol__short-date {
		padding-right: 1ex;
	}

	.daycol__short-date {
		display: none;
	}

	@container daycol-header (max-width: 9em) {
		.daycol__long-date {
			display: none;
		}

		.daycol__short-date {
			display: inline;
		}
	}

	@container daycol-header (max-width: 4.5em) {
		.daycol__short-date {
			display: none;
		}
	}

	/* Whole-day events, as many lines as allowed, the rest shown on hover */
	.daycol__all-day {
		display: flex;
		flex-wrap: wrap;
		flex-direction: row;
		align-items: flex-start;
		width: 100%;
		max-height: calc(var(--daycol-all-day-lines, 3) * 1.4em);
		overflow: hidden;
	}

	.daycol__all-day--overflown:hover {
		max-height: none;
		overflow: visible;
		/* Drops down over the events below, the header keeps its height */
		position: absolute;
		top: 100%;
		background-color: var(--daycol-all-day-expanded-background, var(--sl-color-neutral-100, #f0f0f0));
		z-index: 50;
		padding-bottom: 2ex;
	}

	.daycol__all-day--overflown:not(:hover)::after {
		content: "\\02026";
		line-height: 0.5em;
		height: 1em;
		/* Drawn over the last line that is cut off */
		position: absolute;
		bottom: 0;
		left: 0;
		right: 0;
		text-align: center;
	}

	/*
	 * Events
	 */

	.daycol__events {
		position: relative;
		/* Its events stack among themselves (higher with every lane), never over the header */
		isolation: isolate;
		min-height: 0;
		box-sizing: border-box;
	}

	/* Placed by time: the events part is the whole day; the indicator of events below sits at its end
	   and sticks to the bottom of what is visible */
	.daycol__grid {
		display: flex;
		flex-direction: column;
		justify-content: flex-end;
	}

	/* As a list */
	:host([list]) .daycol__header {
		min-height: initial;
		padding-bottom: 0;
	}

	:host([list]) .daycol__title {
		border: none;
	}

	:host([list]) .daycol__all-day {
		display: none;
	}

	.daycol__list {
		display: flex;
		flex-direction: column;
		overflow: hidden;
		padding-bottom: 1.5em;
	}

	.daycol__list calendar-event {
		flex: 0 0 auto;
	}

	/* Listed under "x event(s)": not shown cut by it (it keeps its place, so it is still measured) */
	.daycol__list calendar-event[out-of-view] {
		visibility: hidden;
	}

	/*
	 * Marker: the time slot under the pointer, a new event being dragged, where a dragged event
	 * would go, a new end.  It never takes the pointer.
	 */
	.daycol__marker {
		/* Drawn over the events, at the time it marks: placed like the events */
		position: absolute;
		left: 0;
		right: 0;
		top: calc((var(--marker-start, 0) - var(--day-shown-start, 0)) / var(--day-shown-minutes, 1440) * 100%);
		height: calc((var(--marker-end, 0) - var(--marker-start, 0)) / var(--day-shown-minutes, 1440) * 100%);
		min-height: 1em;
		box-sizing: border-box;
		z-index: 40;
		pointer-events: none;
		overflow: hidden;
		padding: 0 0.2em;
		font-size: 0.85em;
		line-height: 1.2;
		white-space: nowrap;
		text-overflow: ellipsis;
		/* Hairline */
		border: 1px dashed var(--daycol-border-color, var(--sl-color-neutral-400, silver));
		background-color: var(--daycol-marker-background, rgba(45, 99, 147, 0.25));
	}

	.daycol__marker--hover {
		border-style: none;
		background-color: var(--daycol-hover-background, rgba(45, 99, 147, 0.1));
	}

	/* A new end: the event itself shows its new length and time, nothing is drawn over it */
	.daycol__marker--resize {
		display: none;
	}

	/* At the bottom of the header, below the all-day events, in its padding */
	.daycol__marker--whole-day {
		top: auto;
		bottom: 0;
		height: 2ex;
		min-height: 0;
	}

	/* The whole list */
	.daycol__marker--list {
		top: 0;
		bottom: 0;
		height: auto;
	}

	/*
	 * Indicators of events out of view.  Each keeps its place while nothing is out of view (not
	 * visible then), so one that comes or goes changes no layout.
	 */

	.daycol__indicator:not(.daycol__hidden) {
		visibility: hidden;
	}

	/* What a closed indicator says cannot be seen: no layout for it until it is opened */
	.daycol__indicator:not(:hover) .daycol__hidden-text {
		display: none;
	}

	.daycol__indicator {
		width: 80%;
		box-sizing: border-box;
		border-radius: 0.4em;
		border: 0.4em solid var(--hidden-color, currentColor);
		border-left: 0;
		border-right: 0;
		overflow: hidden;
		z-index: 40;
		cursor: pointer;
		font-size: 0.9em;
		line-height: 1.2;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.daycol__indicator--before {
		/* Hangs from the header over the top of the events, the header keeps its height: absolute,
		   so opening it on hover moves nothing.  Closed it is its bottom border only. */
		position: absolute;
		left: 10%;
		top: 100%;
		height: 0;
		border-top: none;
	}

	/* Open: as high as its text (a title, a count, or the list of a day cut to the working hours) */
	.daycol__indicator--before:hover {
		height: auto;
		/* A long list scrolls; a time grid gives the height of its visible hours */
		max-height: var(--daycol-hidden-list-max-height, 12em);
		overflow-y: auto;
		padding: 0 var(--sl-spacing-2x-small, 0.25em);
		border-top-left-radius: 0;
		border-top-right-radius: 0;
		background-color: var(--sl-color-neutral-0, white);
	}

	.daycol__indicator--after {
		position: sticky;
		bottom: 0;
		margin: 0 auto;
		flex: 0 0 auto;
		border-bottom: none;
		height: 0.4em;
	}

	.daycol__indicator--after:hover {
		height: auto;
		min-height: 1.4em;
		/* A long list scrolls; a time grid gives the height of its visible hours */
		max-height: var(--daycol-hidden-list-max-height, 12em);
		overflow-y: auto;
		background-color: var(--sl-color-neutral-0, white);
	}

	/* Cut to the working hours: the events part is what is visible, the indicator stays at its end
	   (sticky would follow the scrolling container outside the time grid instead); relative only
	   to be drawn above the events */
	:host([fixed]) .daycol__indicator--after {
		position: relative;
	}

	.daycol__hidden-list {
		display: none;
	}

	:host([fixed]) .daycol__indicator:hover .daycol__hidden-list,
	:host([list]) .daycol__indicator:hover .daycol__hidden-list {
		display: block;
	}

	/* In a list: "x event(s)" at the bottom, the events on hover */
	:host([list]) .daycol__indicator--after {
		/* Drawn over the last line of the list (the list's bottom padding), whatever is cut off */
		position: absolute;
		bottom: 0;
		left: 0;
		width: 100%;
		height: 1.5em;
		margin: 0;
		border: none;
		border-radius: 0;
		padding-left: 1em;
		background: var(--sl-color-neutral-0, white);
	}

	:host([list]) .daycol__indicator--after:hover {
		height: auto;
		max-height: 100%;
		overflow: auto;
	}

	:host([list]) .daycol__indicator--after:hover .daycol__hidden-label {
		display: none;
	}

	.daycol__hidden-entry {
		border-left: 0.4em solid var(--hidden-color, transparent);
		padding-left: 0.3em;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.daycol__hidden-time {
		opacity: 0.8;
		font-size: 90%;
		padding-right: 0.3em;
	}

	@media print {
		.daycol__indicator {
			display: none;
		}

		/* All whole-day events, however many: nothing can be hovered on paper */
		.daycol__all-day {
			max-height: none;
			overflow: visible;
		}

		.daycol__all-day--overflown:not(:hover)::after {
			display: none;
		}

		/* A list prints every event: the day is as high as its events, none is cut off */
		.daycol__list {
			/* Downwards only: a long title is still cut at the day's width */
			overflow-x: clip;
			overflow-y: visible;
			padding-bottom: 0.3em;
		}

		/* Without this the day would get as wide as its longest title */
		.daycol__events {
			min-width: 0;
		}

		.daycol__list calendar-event[out-of-view] {
			visibility: visible;
		}

		.daycol__header {
			position: static;
		}
	}
`;
