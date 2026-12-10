/**
 * EGroupware eTemplate2 - compatibility stub for app code written against the old nextmatch widget
 *
 * Lists are rendered by the `Et2Nextmatch` web component (`<et2-nextmatch>`). This module only keeps
 * `import {et2_nextmatch} from ".../et2_extension_nextmatch"` working in apps that still have it:
 * - `et2_nextmatch.ADD`, `.UPDATE`, ... are the refresh type strings `Et2Nextmatch.refresh()` takes
 * - as a type, `et2_nextmatch` is `Et2Nextmatch`, so `<et2_nextmatch>et2.getWidgetById("nm")` casts
 *   still type-check
 *
 * Nothing creates an `et2_nextmatch`, and there is no `<nextmatch>` widget behind it. New code should
 * use `Et2Nextmatch` and pass the refresh type as a string.
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package etemplate
 * @subpackage api
 * @link https://www.egroupware.org
 */

import type {Et2Nextmatch} from "./Et2Nextmatch/Et2Nextmatch";

/**
 * Refresh type constants, plus the `Et2Nextmatch` type for casts
 *
 * @deprecated use Et2Nextmatch, and the refresh type as a string
 */
export class et2_nextmatch
{
	public static readonly ADD = 'add';
	public static readonly UPDATE_IN_PLACE = 'update-in-place';
	public static readonly UPDATE = 'update';
	public static readonly EDIT = 'edit';
	public static readonly DELETE = 'delete';
}

// as a type, et2_nextmatch is an Et2Nextmatch
// eslint-disable-next-line @typescript-eslint/no-empty-interface
export interface et2_nextmatch extends Et2Nextmatch
{
}
