/**
 * Styles of calendar-event
 *
 * The host is the positioned box: its layout attribute chooses how it is placed (absolutely in a day
 * column or planner row from custom properties its parent sets, inline in the all-day area, as a
 * line in a list).  Text that does not fit an event in a day column is cut to whole lines and ends
 * in an ellipsis (line clamp, from the `--event-visible-lines` the event sets on its base).  Everything visible is drawn by the base element (.event) and its header and
 * body.
 *
 * Several colours and the opacity are read from custom properties with a fallback instead of being
 * declared on :host, so they can be set on any ancestor - a day column for its past days, the page
 * for dark mode - and reach the event through the shadow roots in between.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {css} from "lit";

export default css`
	:host {
		display: block;
		box-sizing: border-box;
		min-width: 0.4em;
		/* It is important there are no CSS transitions, they break resizing */
		transition: none !important;
		touch-action: none;
	}

	:host([hidden]) {
		display: none;
	}

	:host(:focus-visible) {
		outline: var(--sl-focus-ring);
		outline-offset: var(--sl-focus-ring-offset);
	}

	/*
	 * Placement
	 */

	/* In a day column: --start / --end are minutes from the day's midnight; the column shows
	   --day-shown-minutes from --day-shown-start on (the whole day by default).  Overlapping events
	   share the width in --lanes lanes; the first of several keeps more of it, so they overlap.
	   Absolute: overlapping boxes placed by minute; as grid items (a row per minute, or all in one
	   cell) the same placement took 35% to 2 times as long to lay out. */
	:host([layout="day"]) {
		position: absolute;
		top: calc((var(--start, 0) - var(--day-shown-start, 0)) / var(--day-shown-minutes, 1440) * 100%);
		height: calc((var(--resize-end, var(--end, 0)) - var(--start, 0)) / var(--day-shown-minutes, 1440) * 100%);
		min-height: 1.2em;
		left: calc(var(--event-gutter-start, 6%) + (100% - var(--event-gutter-start, 6%)) * var(--lane, 0) / var(--lanes, 1));
		right: calc(var(--event-gutter-end, 2%) + (var(--event-first-lane-end, 30%) - var(--event-gutter-end, 2%)) * (1 - min(var(--lane, 0), 1)) * min(var(--lanes, 1) - 1, 1));
		z-index: calc(20 + var(--lane, 0));
	}

	/* In a planner row: --left / --width are percent of the row (numbers), --lane of --lanes the lane it is in.
	   Absolute: events of a lane may overlap along the time axis, like in a day column. */
	:host([layout="planner"]) {
		position: absolute;
		left: calc(var(--left, 0) * 1%);
		width: calc(var(--resize-width, var(--width, 0)) * 1%);
		top: calc(var(--lane, 0) / var(--lanes, 1) * 100%);
		height: calc(100% / var(--lanes, 1));
		/* A gap above and below, so events of the same time in lanes below each other stay apart */
		padding-block: 0.1em;
		z-index: 20;
	}

	/* In the all-day area above the day: one line, as many per line as fit */
	:host([layout="all-day"]) {
		position: static;
		display: inline-block;
		white-space: nowrap;
		flex: 1 1 auto;
	}

	/* An entry of a list, not sized by time */
	:host([layout="list"]) {
		position: relative;
		height: 1.2em;
	}

	/*
	 * The event box
	 */

	.event {
		position: relative;
		box-sizing: border-box;
		height: 100%;
		min-height: 1.2em;
		overflow: hidden;
		/* The category colour shows in this strip */
		padding-left: 0.5em;
		line-height: 1em;
		color: var(--event-color);
		filter: var(--event-filter, none);
		opacity: var(--event-opacity, 0.85);
		border-color: var(--category-color, var(--event-background-color, var(--primary-background-color, #808080)));
		background-color: var(--event-background-color, var(--primary-background-color, #808080));
	}

	:host(:not(.rowNoView)) .event:hover {
		cursor: pointer;
	}

	:host([readonly]) .event:hover {
		cursor: default;
	}

	:host([loading]) .event {
		cursor: progress;
	}

	/* Bottom edge to drag for a new end */
	.event__resize {
		/* A handle over the bottom of the text */
		position: absolute;
		left: 0;
		right: 0;
		bottom: 0;
		height: 0.5em;
		cursor: ns-resize;
		touch-action: none;
		z-index: 1;
	}

	/* In a planner row the right edge gives the new end; on a narrow event (eg. an hour of a
	   week) at most a third of it, so the event can still be taken by its middle to move it */
	:host([layout="planner"]) .event__resize {
		top: 0;
		left: auto;
		width: min(0.5em, 33%);
		height: auto;
		cursor: ew-resize;
	}

	:host(.rowNoEdit) .event__resize,
	:host([loading]) .event__resize {
		display: none;
	}

	/* Being dragged or resized */
	:host([dragging]),
	:host([resizing]) {
		opacity: 0.7;
	}

	/* While the end is dragged the view gives the new time (--resize-label), shown in place of
	   the record's */
	:host([resizing]) .event__timespan {
		position: relative;
		visibility: hidden;
	}

	:host([resizing]) .event__timespan::before {
		content: var(--resize-label, none);
		position: absolute;
		top: 0;
		left: 0;
		visibility: visible;
		white-space: nowrap;
	}

	.event__loading {
		/* A spinner over the middle of the event */
		position: absolute;
		inset: 0;
		margin: auto;
		font-size: 1em;
	}

	/* The user has not answered the invitation */
	:host(.calendar_calEventUnknown) .event {
		border-color: var(--event-unknown-color, white);
	}

	:host(.calendar_calEventUnknown) .event__body {
		background-color: var(--event-unknown-color, white) !important;
	}

	/* All participants answered, not all accepted */
	:host(.calendar_calEventAllAnswered) .event {
		background-image: linear-gradient(transparent 50%, rgba(255, 255, 255, 0.8) 50%);
		background-repeat: repeat-y;
		background-size: 0.5em 0.15em;
	}

	/* Some participants did not answer */
	:host(.calendar_calEventSomeUnknown:not(.calendar_calEventUnknown)) .event {
		background-image: linear-gradient(transparent 50%, rgba(255, 255, 255, 0.5) 50%);
		background-repeat: repeat-y;
		background-size: 0.5em 0.4em;
	}

	/* Birthday icon */
	:host(.calendar_calBirthday) .event::before {
		/* An icon over the right end, the text keeps its place */
		position: absolute;
		right: 1em;
		font-family: bootstrap-icons;
		content: "\\f6ed";
	}

	/*
	 * Header: time span (title and icons hidden)
	 */

	.event__header {
		position: relative;
		text-align: left;
		padding-left: 0.15em;
		min-height: 1em;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		background-color: var(--event-overlay-color, rgba(255, 255, 255, 0.8));
	}

	.event__title {
		font-weight: bold;
		font-size: 100%;
		display: inline;
	}

	.event__header .event__title {
		display: none;
	}

	:host([data-priority="3"]) .event__title {
		color: var(--event-priority-color, var(--sl-color-danger-600, red));
	}

	.event__icons {
		float: right;
		/* Icons are shown in the tooltip, not in the event */
		display: none;
	}

	.event__icons et2-image, .event__icons img {
		height: 1em;
	}

	/*
	 * Body: title, description
	 */

	.event__body {
		padding: 0 0.25em;
		height: 99%;
		white-space: normal;
		overflow: hidden;
		background-color: var(--event-overlay-color, rgba(255, 255, 255, 0.8));
	}

	.event__description {
		white-space: pre-wrap;
		margin: 0;
	}

	/* Title and description; a box of its own only where it is cut to lines */
	.event__text {
		display: contents;
	}

	/* More text than fits in a day column: cut to the lines below the title line, the last one
	   ending in an ellipsis */
	:host([layout="day"]:not([small])[visible-lines]) .event__text {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: calc(var(--event-visible-lines) - 1);
		line-clamp: calc(var(--event-visible-lines) - 1);
		overflow: hidden;
	}

	/* Header and body: a box of their own only where they stay in view together (below) */
	.event__content {
		display: contents;
	}

	/*
	 * Day column: an event whose top is scrolled out of view keeps its time and title at the top of
	 * what is visible of it, under the sticky day headers (--timegrid-header-height).  Header and
	 * body are one sticky box, placed by the browser while scrolling: nothing has to watch the
	 * scrolling.  The light overlay behind the text is drawn by the event itself, over the whole
	 * event but the strip in the category colour, wherever the box is.  The event clips instead of
	 * hiding its overflow, which would make it a scrolling container of its own the box would stick
	 * to; flow-root keeps it a block formatting context, as hidden made it.
	 */

	:host([layout="day"]:not([small])) .event {
		display: flow-root;
		overflow: clip;
		/* Its own layer: the overlay is drawn over the event's background, under the text */
		isolation: isolate;
	}

	:host([layout="day"]:not([small])) .event::after {
		/* The overlay, behind the text wherever the sticky box is: absolute, as it covers the
		   event independent of the box */
		content: "";
		position: absolute;
		inset: 0 0 0 0.5em;
		z-index: -1;
		background-color: var(--event-overlay-color, rgba(255, 255, 255, 0.8));
	}

	:host([layout="day"].calendar_calEventUnknown:not([small])) .event::after {
		background-color: var(--event-unknown-color, white);
	}

	/* As high as the time and a line of the title: the rest of the text hangs out of it, so the box
	   can move down the whole event however much text there is, the text cut off at its end.
	   It stops a little below the day headers (--event-sticky-gap): the day draws a line there
	   for events above what is shown, which would cross the time otherwise. */
	:host([layout="day"]:not([small])) .event__content {
		display: block;
		position: sticky;
		top: calc(var(--timegrid-header-height, 0px) + var(--event-sticky-gap, 0.4em));
		height: 2em;
	}

	:host([layout="day"]:not([small])) :is(.event__header, .event__body) {
		background: none;
	}

	:host([layout="day"]:not([small])) .event__body {
		height: auto;
	}

	.event__start {
		display: none;
	}

	:host(:is([layout="day"], [layout="all-day"])) .event__body--small {
		font-size: 95%;
	}

	/*
	 * Too small for everything: the header shows the title (1 line) or time and title (2, 3 lines),
	 * the body is pushed out of sight
	 */

	:host([layout="day"][small][visible-lines="1"]) .event__timespan {
		display: none;
	}

	:host([layout="day"][small]:is([visible-lines="2"], [visible-lines="3"])) .event__timespan {
		display: inline;
	}

	:host([layout="day"][small]:is([visible-lines="1"], [visible-lines="2"], [visible-lines="3"])) .event__header .event__title {
		display: inline;
	}

	:host([layout="day"][small]) .event__body {
		padding-top: 4em;
	}

	/*
	 * All-day area: body only, on one line
	 */

	:host([layout="all-day"]) .event__header {
		display: none;
	}

	/* The body covers the event to its bottom edge: the category colour shows in the strip at the
	   start only, not as a line under the title */
	:host([layout="all-day"]) .event {
		display: flex;
	}

	:host([layout="all-day"]) .event__body {
		flex: 1 1 auto;
		min-width: 0;
		height: auto;
		align-content: center;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	:host([layout="all-day"].calendar_calBirthday) .event__body {
		padding-right: 3em;
	}

	/*
	 * List: one line with title and start time
	 */

	:host([layout="list"]) .event {
		border: none;
		border-radius: 0;
		padding-left: 0.5em;
	}

	:host([layout="list"]) .event__header {
		display: none !important;
	}

	:host([layout="list"]) .event__title {
		font-weight: normal;
		display: inline-block;
		white-space: nowrap;
		flex: 1 1;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	:host([layout="list"]) .event__body {
		overflow: hidden;
		border: none;
		background: white !important;
		height: 100%;
		padding-left: 0.5em;
		display: flex;
	}

	:host([layout="list"]) .event__start {
		display: inline-block;
		text-align: right;
		padding-right: 0.1em;
		opacity: 0.8;
		font-size: 90%;
		flex: 0 0 auto;
	}

	:host([layout="list"]) .event__description {
		display: none;
	}

	/*
	 * Planner row: the header shows the title (not bold) and no time
	 */

	:host([layout="planner"]) .event__header {
		height: 100%;
		padding-top: 0.15em;
	}

	:host([layout="planner"]) .event__timespan {
		display: none;
	}

	:host([layout="planner"]) .event__header .event__title {
		display: inline;
		font-weight: normal;
	}

	/*
	 * Print
	 */

	@media print {
		.event {
			opacity: 1;
			filter: opacity(0.85);
			/* Hairline */
			border: 1px solid;
			border-color: var(--category-color, var(--event-background-color, var(--primary-background-color, #808080)));
		}

		/* Times and whole-day titles bold, for better visibility */
		.event__header,
		:host([layout="all-day"]) .event__body--small {
			font-weight: bold;
		}
	}
`;
