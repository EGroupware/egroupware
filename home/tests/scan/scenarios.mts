/**
 * Home: scenarios of its own for the browser leak and error scan
 *
 * Home has no list of its own, its portlets hold its content: every portlet is reloaded, as its own
 * reload does.
 *
 * Loaded by api/tests/scan/scenarios.mts, which describes what such a file exports and how its
 * scenarios are run.
 *
 * @link https://www.egroupware.org
 * @package home
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */
import {inPage} from '../../../api/tests/scan/egw.mts';
import type {AppScenarios} from '../../../api/tests/scan/scenarios.mts';

export const scenarios : AppScenarios = {
	'portlet reload': {iterate: d => d.evaluate(inPage(async(app : string, h) =>
	{
		const portlets = [...h.appElement(app).querySelectorAll('*')].filter((node : any) => node.localName.startsWith('et2-portlet'));
		if (!portlets.length) throw new Error('home: no portlet to reload');
		// what the portlet's own reload does: the server answers with the portlet's content
		for (const portlet of portlets) await (portlet as any).update_settings('~reload~');
		await h.idle(app);
	}), 'home')},
};
