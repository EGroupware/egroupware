/**
 * The generic scenarios of the scan: the same five for every app
 *
 *  - list refresh:  refresh the app's list (Et2Nextmatch.refresh()), wait until its rows are back
 *  - filter toggle: search the list for SEARCH, then restore the search it had
 *  - scroll:        scroll the list to its end in SCROLL_STEPS steps, each waiting for the rows, and
 *                   back to the top
 *  - app switch:    switch to another app and back
 *  - popups:        open the app's add popup and its edit popup of the list's first entry, wait
 *                   until they are rendered, close them without touching anything
 *
 * None of them changes data: they only read, and popups are closed without saving. Each restores
 * what it changed in the app (search, scroll position, active app) by the end of an iteration.
 * Each starts by loading the framework again, so scenarios do not affect each other.
 *
 * scenarioFor() returns the scenario for an app, or why it does not apply (no list, no popup), as
 * probeApp() found the app.
 */
import type {Driver} from './driver.mts';
import {inPage, openAndClosePopup, openApp, reloadFramework} from './egw.mts';
import type {AppProbe} from './egw.mts';
import type {Scenario} from './loop.mts';

export const SCENARIO_KINDS = ['list refresh', 'filter toggle', 'scroll', 'app switch', 'popups'] as const;
export type ScenarioKind = typeof SCENARIO_KINDS[number];

/** search text of the filter toggle: matches the few seeded rows numbered ...001 (seed.php) */
export const SEARCH = '001';
/** steps to scroll a list to its end */
export const SCROLL_STEPS = 5;
/**
 * ms to wait before measuring after popups were closed: the framework drops closed popups from its
 * list only every 10 seconds, until then they count as leaked windows
 */
export const POPUP_SETTLE_MS = 30_000;

export interface ScenarioOptions
{
	/** the app the app switch goes to and comes back from */
	switchTo : string;
	/** EGroupware's URL, eg. http://nginx/egroupware/ */
	url : string;
	/** overrides of the loop's defaults, eg. fewer iterations for a quick run */
	warmup? : number;
	iterations? : number;
	measureEvery? : number;
}

/** name of a scenario of an app, also its key in the thresholds and expected-failures files */
export function scenarioName(app : string, kind : ScenarioKind) : string
{
	return `${app} ${kind}`;
}

/** the scenario of one kind for an app, or the reason it does not apply */
export function scenarioFor(kind : ScenarioKind, probe : AppProbe, options : ScenarioOptions) : Scenario | {skip : string}
{
	const app = probe.app;
	const base = {
		name: scenarioName(app, kind),
		// every scenario starts from a freshly loaded framework: what an earlier scenario left
		// behind (eg. growth it found) neither adds to its measurements nor slows it down
		setup: async(d : Driver) =>
		{
			await reloadFramework(d, options.url);
			await openApp(d, app);
		},
		...(options.warmup !== undefined ? {warmup: options.warmup} : {}),
		...(options.iterations !== undefined ? {iterations: options.iterations} : {}),
		...(options.measureEvery !== undefined ? {measureEvery: options.measureEvery} : {}),
	};
	if (['list refresh', 'filter toggle', 'scroll'].includes(kind) && !probe.list)
	{
		return {skip: probe.listReason ?? 'no list'};
	}
	switch (kind)
	{
		case 'list refresh':
			return {...base, iterate: d => d.evaluate(inPage(async(app : string, h) =>
			{
				h.list(app).refresh();
				await h.idle(app);
			}), app)};

		case 'filter toggle':
			return {...base, iterate: d => d.evaluate(inPage(async({app, search} : {app : string, search : string}, h) =>
			{
				const before = h.list(app).activeFilters.search ?? '';
				h.list(app).applyFilters({search});
				await h.idle(app);
				h.list(app).applyFilters({search: before});
				await h.idle(app);
			}), {app, search: SEARCH})};

		case 'scroll':
			return {...base, iterate: d => d.evaluate(inPage(async({app, steps} : {app : string, steps : number}, h) =>
			{
				const body = h.listBody(h.list(app));
				if (!body) throw new Error(`${app}: no scrolling body in the list`);
				for (let step = 1; step <= steps; step++)
				{
					body.scrollTop = Math.ceil(body.scrollHeight * step / steps);
					await h.delay(100);
					await h.idle(app);
				}
				const end = Date.now() + 30_000;
				while (!h.list(app).getLoadedRowIds()[h.list(app).totalCount - 1])
				{
					if (Date.now() > end) throw new Error(`${app}: the list's last row did not load after scrolling to the end`);
					body.scrollTop = body.scrollHeight;
					await h.delay(200);
				}
				// back to the top; the grid may pin itself to the end again while rows still change
				// height (it follows the end of a growing list), so set it until it stays
				for (let tries = 0; tries < 5 && (tries === 0 || body.scrollTop > 0); tries++)
				{
					body.scrollTop = 0;
					await h.delay(100);
					await h.idle(app);
				}
			}), {app, steps: SCROLL_STEPS})};

		case 'app switch':
			return {...base, iterate: d => d.evaluate(inPage(async({app, other} : {app : string, other : string}, h) =>
			{
				await h.activate(other);
				await h.activate(app);
			}), {app, other: options.switchTo})};

		case 'popups':
		{
			const targets = [probe.add, probe.edit].filter(target => target !== undefined);
			if (!targets.length) return {skip: `add: ${probe.addReason}; edit: ${probe.editReason}`};
			return {...base, settleMs: POPUP_SETTLE_MS, iterate: async d =>
			{
				for (const target of targets) await openAndClosePopup(d, app, target);
			}};
		}
	}
}
