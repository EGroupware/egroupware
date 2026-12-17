/**
 * The calendar's categories, as the event shows them in its tooltip and accessible name
 *
 * Read from the select option cache every time, the cache a category select box of the calendar
 * fills with the same request.  When categories change, the server invalidates that cache, and
 * the next read requests them again.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {StaticOptions} from "../../../api/js/etemplate/Et2Select/StaticOptions";
import type {OptionEntry} from "../eventInfo";

/** Options of the select-cat request: categories of the calendar, with their icons and children */
const CATEGORY_OPTIONS = "true,,calendar,calendar";
/** Node name the request is cached for */
const CACHE_NODE = "ET2-SELECT-CAT_RO";

/**
 * The categories, if the cache has them; null while they have not arrived or were invalidated
 *
 * @param egw the egw object whose cache to read
 */
export function categoryOptionsNow(egw : any) : OptionEntry[] | null
{
	const cached = egw?.getCache?.("Et2Select")?.[CACHE_NODE + "_" + CATEGORY_OPTIONS];
	return Array.isArray(cached) ? cached : null;
}

/**
 * The categories, requested if the cache does not have them
 *
 * @param egw the egw object to read and request them with
 */
export function loadCategoryOptions(egw : any) : Promise<OptionEntry[]>
{
	const cached = categoryOptionsNow(egw);
	if(cached)
	{
		return Promise.resolve(cached);
	}
	const result = <Promise<OptionEntry[]>>StaticOptions.cached_server_side(<any>{
		nodeName: CACHE_NODE,
		egw: () => egw
	}, "select-cat", CATEGORY_OPTIONS, true);
	return Promise.resolve(result)
		.then(list => Array.isArray(list) ? list : [])
		.catch(() => []);
}
