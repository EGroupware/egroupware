/**
 * The scenarios of the scan: the same five generic ones for every app, plus the ones of single apps
 *
 *  - list refresh:  refresh the app's list (Et2Nextmatch.refresh()), wait until its rows are back
 *  - filter toggle: search the list for SEARCH, then restore the search it had
 *  - scroll:        scroll the list to its end in SCROLL_STEPS steps, each waiting for the rows, and
 *                   back to the top
 *  - app switch:    switch to another app and back
 *  - popups:        open the app's add popup and its edit popup of the list's first entry, wait
 *                   until they are rendered, close them without touching anything
 *
 * Calendar has one more per view other than its list (APP_SCENARIO_KINDS): show the view, go to its
 * next period and back, return to the list. The planner is scanned grouped by user, by category
 * and as a year grouped by month.
 * ProjectManager has one per view other than its project list: the elements and the prices of the
 * first seeded project (its lists: shown, refreshed, left for the project list again) and its
 * Gantt chart (shown until its tasks are drawn, left again).
 * Apps without a list or entries get what they have instead: home reloads each of its portlets,
 * preferences shows each tab of its settings and returns to the first, status fetches and renders
 * its lists of users again.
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
/** the scenarios only one app has, after its generic ones */
export const APP_SCENARIO_KINDS : {[app : string] : readonly string[]} = {
	calendar: Object.keys(calendarViews()),
	projectmanager: ['elements list', 'price list', 'gantt chart'],
	home: ['portlet reload'],
	preferences: ['tab switch'],
	status: ['user list refresh'],
};
export type ScenarioKind = typeof SCENARIO_KINDS[number] | string;

/** every scenario kind there is, generic or of one app */
export function allScenarioKinds() : string[]
{
	return [...SCENARIO_KINDS, ...Object.values(APP_SCENARIO_KINDS).flat()];
}

/** calendar's view scenarios: the part of calendar's state that shows the view */
function calendarViews() : {[kind : string] : {[state : string] : string}}
{
	return {
		'day view': {view: 'day'},
		'week view': {view: 'week'},
		'month view': {view: 'month'},
		'planner by user': {view: 'planner', sortby: 'user'},
		'planner by category': {view: 'planner', sortby: 'category'},
		'planner by month': {view: 'planner', sortby: 'month'},
	};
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
	if (app === 'calendar' && calendarViews()[kind])
	{
		const show = (d : Driver, state : {[name : string] : string | number}) => d.evaluate(inPage(async(state : {[name : string] : string | number}, h) =>
		{
			const calendar = (window as any).app.calendar;
			// calendar is done when it neither changes its state nor waits for events, stable for 300 ms
			const settled = async() =>
			{
				const end = Date.now() + 60_000;
				await h.delay(100);
				for (let stable = 0; stable < 3; await h.delay(100))
				{
					stable = calendar.state_update_in_progress || calendar._queries_in_progress.length ? 0 : stable + 1;
					if (Date.now() > end) throw new Error('calendar still loading after 60000 ms');
				}
				await h.idle('calendar');
			};
			// a number moves the shown view by that many of its periods, as its next and previous buttons do
			if (typeof state.move === 'number')
			{
				const view = (window as any).app.classes.calendar.views[calendar.state.view];
				state = {date: calendar.date.toString(view.scroll(state.move))};
			}
			calendar.update_state(state);
			await settled();
			const shown = Object.entries(state).filter(([name, value]) => name !== 'date' && calendar.state[name] !== value);
			if (shown.length) throw new Error(`calendar did not change to ${JSON.stringify(state)}: ${JSON.stringify(calendar.state)}`);
		}), state);
		const list = {view: 'listview'};
		return {
			...base,
			setup: async(d : Driver) =>
			{
				await base.setup(d);
				await show(d, list);
			},
			iterate: async d =>
			{
				await show(d, calendarViews()[kind]);
				await show(d, {move: 1});
				await show(d, {move: -1});
				await show(d, list);
			},
			// also when an iteration failed: calendar opens with the view it was last in, the list scenarios need its list
			teardown: (d : Driver) => show(d, list),
		};
	}
	if (app === 'projectmanager' && APP_SCENARIO_KINDS.projectmanager.includes(kind))
	{
		const view = ({'elements list': 'elements', 'price list': 'prices', 'gantt chart': 'gantt'} as {[kind : string] : string})[kind];
		// show a view of ProjectManager for a project and wait until it is loaded; a list is refreshed once more
		const show = (d : Driver, view : string, refresh = false) => d.evaluate(inPage(async({view, refresh, search} : {view : string, refresh : boolean, search : string}, h) =>
		{
			const w = window as any;
			const pm = w.app.projectmanager;
			// the project the seed gave elements and prices: the first seeded one
			if (!w.scanProject)
			{
				const found = await w.egw.request('EGroupware\\Api\\Etemplate\\Widget\\Link::ajax_link_search',
					['projectmanager', '', search, {num_rows: 1}]);
				// the result lists {value: id, label: title} under their index, next to "total", the number of matches
				const first : any = Object.entries(found ?? {}).find(([key]) => key !== 'total')?.[1];
				w.scanProject = parseInt(first?.value ?? first?.id);
				if (!w.scanProject) throw new Error(`projectmanager: no project "${search}", is the instance seeded?`);
			}
			const template = pm.views[view]?.etemplate;
			if (!template) throw new Error(`projectmanager: its ${view} view is not loaded`);
			const loaded = async() =>
			{
				const end = Date.now() + 60_000;
				await h.delay(100);
				for (let stable = 0; stable < 3; await h.delay(100))
				{
					const nm = template.widgetContainer.getWidgetById('nm');
					const gantt = view === 'gantt' ? template.widgetContainer.getWidgetById('gantt')?.gantt : null;
					const busy = view === 'gantt' ? !gantt?.getTaskCount?.() :
						nm && view !== 'list' && (nm.isLoading || (nm.totalCount > 0 && !nm.getLoadedRowIds().some((id : any) => id)));
					stable = busy ? 0 : stable + 1;
					if (Date.now() > end) throw new Error(`projectmanager: its ${view} view still loading after 60000 ms`);
				}
				await h.idle('projectmanager');
			};
			pm.show(view, view === 'list' ? undefined : w.scanProject);
			await loaded();
			if (pm.view !== view) throw new Error(`projectmanager did not show its ${view} view, but ${pm.view}`);
			if (refresh)
			{
				const nm = template.widgetContainer.getWidgetById('nm');
				if (!nm.totalCount) throw new Error(`projectmanager: its ${view} view has no rows, is the instance seeded?`);
				nm.refresh();
				await loaded();
			}
		}), {view, refresh, search: 'Scan seed 001'});
		return {
			...base,
			iterate: async d =>
			{
				await show(d, view, view !== 'gantt');
				await show(d, 'list');
			},
			// also when an iteration failed: the other scenarios start from the project list
			teardown: (d : Driver) => show(d, 'list'),
		};
	}
	if (app === 'home' && kind === 'portlet reload')
	{
		return {...base, iterate: d => d.evaluate(inPage(async(app : string, h) =>
		{
			const portlets = [...h.appElement(app).querySelectorAll('*')].filter((node : any) => node.localName.startsWith('et2-portlet'));
			if (!portlets.length) throw new Error('home: no portlet to reload');
			// what the portlet's own reload does: the server answers with the portlet's content
			for (const portlet of portlets) await (portlet as any).update_settings('~reload~');
			await h.idle(app);
		}), app)};
	}
	if (app === 'preferences' && kind === 'tab switch')
	{
		return {...base, iterate: d => d.evaluate(inPage(async(app : string, h) =>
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
		}), app)};
	}
	if (app === 'status' && kind === 'user list refresh')
	{
		return {...base, iterate: d => d.evaluate(inPage(async(app : string, h) =>
		{
			const w = window as any;
			// what the app's refresh() does, without its timer: fetch both lists and render them
			const data = await w.egw.request('EGroupware\\Status\\Ui::ajax_refresh', []);
			if (!data || !w.app.status?.et2) throw new Error('status: nothing to refresh, the app or its data is missing');
			w.app.status.updateContent(data.fav, data.list);
			await h.delay(100);
			await h.idle(app);
		}), app)};
	}
	if (APP_SCENARIO_KINDS[app]?.includes(kind) || !(SCENARIO_KINDS as readonly string[]).includes(kind))
	{
		return {skip: `not a scenario of ${app}`};
	}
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
