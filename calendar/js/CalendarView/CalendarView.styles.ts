/**
 * Styles shared by the calendar views (time grid, row stack)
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
		position: relative;
		box-sizing: border-box;
		-webkit-touch-callout: none;
		user-select: none;
	}

	:host([hidden]) {
		display: none;
	}

	/* Covers the view while it is loading */
	.view__loading {
		/* An overlay over the whole view while it loads */
		position: absolute;
		inset: 0;
		z-index: 60;
		display: flex;
		align-items: center;
		justify-content: center;
		background-color: var(--calendar-loading-background, color-mix(in srgb, var(--sl-color-neutral-100, #e6e6e6) 60%, transparent));
		font-size: 2em;
	}
`;
