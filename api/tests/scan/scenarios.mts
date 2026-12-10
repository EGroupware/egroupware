/**
 * The scenarios of the scan: the same five generic ones for every app, plus the ones apps bring themselves
 *
 *  - list refresh:  refresh the app's list (Et2Nextmatch.refresh()), wait until its rows are back
 *  - filter toggle: search the list for SEARCH, then restore the search it had
 *  - scroll:        scroll the list to its end in SCROLL_STEPS steps, each waiting for the rows, and
 *                   back to the top
 *  - app switch:    switch to another app and back
 *  - popups:        open the app's add popup and its edit popup of the list's first entry, wait
 *                   until they are rendered, close them without touching anything
 *
 * An app adds scenarios of its own, for what the generic ones do not reach (views other than its list,
 * an app without a list), in <app>/tests/scan/scenarios.mts, next to the seed.php creating the rows
 * they need. The file exports them by kind:
 *
 *     import {inPage} from '../../../api/tests/scan/egw.mts';
 *     import type {AppScenarios} from '../../../api/tests/scan/scenarios.mts';
 *
 *     export const scenarios : AppScenarios = {
 *         'portlet reload': {iterate: d => d.evaluate(inPage(async(app : string, h) => { ... }), 'home')},
 *     };
 *
 * They run for that app after its generic ones, named "<app> <kind>" like those. Each starts like a
 * generic one, with the framework loaded again and the app open; its own setup runs after that. A
 * scenario that does not find what its app's seed.php creates throws: with the scenario there, missing
 * rows are an error, not a reason to skip.
 *
 * None of them changes data: they only read, and popups are closed without saving. Each restores
 * what it changed in the app (search, scroll position, active app) by the end of an iteration.
 * Each starts by loading the framework again, so scenarios do not affect each other.
 *
 * scenarioFor() returns the scenario for an app, or why it does not apply (no list, no popup), as
 * probeApp() found the app. An empty list is no reason to skip for an app with a seed.php: it is an
 * error then.
 */
import {existsSync, readdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {Driver} from './driver.mts';
import {inPage, openAndClosePopup, openApp, reloadFramework} from './egw.mts';
import type {AppProbe} from './egw.mts';
import type {Scenario} from './loop.mts';

export const SCENARIO_KINDS = ['list refresh', 'filter toggle', 'scroll', 'app switch', 'popups'] as const;
export type ScenarioKind = typeof SCENARIO_KINDS[number] | string;

/** a scenario an app brings itself: what it does, the scan adds its name, the start and the loop's options */
export interface AppScenario
{
	/** runs before warm-up, after the framework was loaded again and the app opened */
	setup? : (driver : Driver) => Promise<unknown>;
	/** one iteration: must leave the page and the data as it found them */
	iterate : (driver : Driver, iteration : number) => Promise<unknown>;
	/** runs after the last measurement, also when an iteration failed */
	teardown? : (driver : Driver) => Promise<unknown>;
	/** ms to wait before measuring, for what is only released after a while */
	settleMs? : number;
}
/** the scenarios of one app by kind, the export "scenarios" of its tests/scan/scenarios.mts */
export type AppScenarios = {[kind : string] : AppScenario};

/** EGroupware's directory, the apps are its sub-directories */
const ROOT = resolve(import.meta.dirname, '../../..');

/** the scenarios the apps bring themselves: app => kind => scenario */
export const APP_SCENARIOS : {[app : string] : AppScenarios} = {};
for (const app of readdirSync(ROOT).sort())
{
	const file = join(ROOT, app, 'tests/scan/scenarios.mts');
	if (app === 'api' || !existsSync(file)) continue;
	const scenarios = (await import(pathToFileURL(file).href)).scenarios;
	if (!scenarios || typeof scenarios !== 'object') throw new Error(`${file} does not export "scenarios"`);
	for (const [kind, scenario] of Object.entries(scenarios as AppScenarios))
	{
		if ((SCENARIO_KINDS as readonly string[]).includes(kind)) throw new Error(`${file}: "${kind}" is a generic scenario`);
		if (typeof scenario?.iterate !== 'function') throw new Error(`${file}: scenario "${kind}" has no iterate()`);
	}
	APP_SCENARIOS[app] = scenarios;
}

/** the kinds of scenarios an app brings itself, in the order they run */
export function appScenarioKinds(app : string) : string[]
{
	return Object.keys(APP_SCENARIOS[app] ?? {});
}

/** every scenario kind there is, generic or of one app */
export function allScenarioKinds() : string[]
{
	return [...SCENARIO_KINDS, ...Object.keys(APP_SCENARIOS).flatMap(appScenarioKinds)];
}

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

/** the reason probeApp() gives for a list without rows */
const EMPTY_LIST = 'the list is empty';

/**
 * The scenario of one kind for an app, or the reason it does not apply (skip), or why it can not run
 * though it should (error)
 */
export function scenarioFor(kind : ScenarioKind, probe : AppProbe, options : ScenarioOptions) : Scenario | {skip : string} | {error : string}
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
	const own = APP_SCENARIOS[app]?.[kind];
	if (own)
	{
		return {
			...base,
			...own,
			setup: async(d : Driver) =>
			{
				await base.setup(d);
				await own.setup?.(d);
			},
		};
	}
	if (!(SCENARIO_KINDS as readonly string[]).includes(kind))
	{
		return {skip: `not a scenario of ${app}`};
	}
	if (['list refresh', 'filter toggle', 'scroll'].includes(kind) && !probe.list)
	{
		// an app that seeds its list has rows: without them its seed or its list is broken
		if (probe.listReason === EMPTY_LIST && existsSync(join(ROOT, app, 'tests/scan/seed.php')))
		{
			return {error: `${app}: the list is empty, though ${app}/tests/scan/seed.php seeds it`};
		}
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
