/**
 * Styles of calendar-stack
 *
 * The rows element is a flex column of the height the stack is given.  Fit: every row takes an
 * equal share (the time grid's own flex: 1 1 0).  List: an equal share too, but no less than a
 * few entries need (the time grid's --timegrid-list-min-height).  Fixed: the time grids take at
 * least their share (min-height from --calendar-rows) or what they need.  Rows that do not fit
 * scroll in the rows element.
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
		height: 100%;
		min-height: 0;
	}

	.stack {
		flex: 1 1 auto;
		display: flex;
		flex-direction: column;
		min-height: 0;
		position: relative;
	}

	/* Scrolls when the rows do not fit: fixed rows, and list rows at their smallest */
	.stack__rows {
		flex: 1 1 0;
		display: flex;
		flex-direction: column;
		min-height: 0;
		overflow-x: hidden;
		overflow-y: auto;
	}

	/* A row's grid header is the handle to sort rows */
	.stack__rows calendar-timegrid {
		/* A hairline: one CSS pixel whatever the font size */
		border-bottom: 1px solid var(--sl-color-neutral-400, silver);
	}

	@media print {
		.stack__rows {
			overflow: visible;
		}

		/* Don't split a week across pages */
		.stack__rows calendar-timegrid {
			page-break-inside: avoid;
			break-inside: avoid;
		}
	}
`;
