/**
 * Preferences: scenarios of its own for the browser leak and error scan
 *
 * Preferences has no list: every tab of its settings is shown, then the first one again.
 *
 * Loaded by api/tests/scan/scenarios.mts, which describes what such a file exports and how its
 * scenarios are run.
 *
 * @link https://www.egroupware.org
 * @package preferences
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */
import {inPage} from '../../../api/tests/scan/egw.mts';
import type {AppScenarios} from '../../../api/tests/scan/scenarios.mts';

export const scenarios : AppScenarios = {
	'tab switch': {iterate: d => d.evaluate(inPage(async(app : string, h) =>
	{
		const tabs = h.appElement(app).querySelector('et2-tabbox') as any;
		const panels = [...(tabs?.querySelectorAll('et2-tab') ?? [])].map((tab : any) => tab.panel).filter(panel => panel);
		if (panels.length < 2) throw new Error('preferences: no tabs to switch between');
		for (const panel of [...panels.slice(1), panels[0]])
		{
			tabs.show(panel);
			await tabs.updateComplete;
			await h.delay(100);
			if (tabs.querySelector('et2-tab[active]')?.panel !== panel) throw new Error(`preferences: tab ${panel} did not open`);
		}
		await h.idle(app);
	}), 'preferences')},
};
