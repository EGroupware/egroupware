#!/usr/bin/env -S node --no-warnings
/**
 * Scan runner: every app the test user has, times every generic scenario, in one browser
 *
 *     api/tests/scan/run.mts <firefox|chromium> [--apps a,b] [--scenarios "list refresh,popups"]
 *         [--iterations n] [--warmup n] [--no-confirm] [--out dir]
 *
 * Runs in the browser container (api/tests/scan/ci.sh scan), against EGroupware at $EGW_CI_URL
 * (default http://nginx/egroupware/) as $EGW_CI_USER with $EGW_CI_PASSWORD:
 *
 *  1. logs in, reads the apps from the framework (discoverApps()) and what each offers (probeApp())
 *  2. runs each scenario of scenarios.mts for each app through checkScenario(): warm-up, measured
 *     iterations, the pass rule, and the confirmation rerun of a failing scenario. A scenario
 *     expected-failures.json lists as failing in this browser runs without the rerun (it would
 *     only double its time). A scenario that throws is recorded as "error"; a browser that is gone
 *     breaks the run off.
 *  3. writes <out>/<browser>.raw.json after every scenario: per scenario its verdict, the
 *     measurement series, the errors the browser reported, its time window; plus the browser
 *     version, the commit ($SCAN_COMMIT) and the apps not covered, with the reason.
 *
 * report.mts then adds the PHP errors of the run, applies allowlist.json and expected-failures.json,
 * writes the results and the summary, and decides whether the run fails. This script only exits
 * non-zero if it could not run at all (eg. the login failed).
 *
 * Filters, also by environment: SCAN_APPS (comma separated app names), SCAN_SCENARIOS (comma
 * separated scenario kinds, see SCENARIO_KINDS). SCAN_SWITCH_TO names the app the app switch goes
 * to (default preferences, for preferences itself home). Thresholds come from thresholds.json.
 */
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {launch} from './driver.mts';
import type {BrowserName, Driver, ScanError} from './driver.mts';
import {discoverApps, login, probeApp, reloadFramework} from './egw.mts';
import type {AppProbe} from './egw.mts';
import {checkScenario} from './loop.mts';
import type {Scenario, ScenarioResult} from './loop.mts';
import {loadThresholds, thresholdsFor} from './pass-rule.mts';
import {SCENARIO_KINDS, allScenarioKinds, appScenarioKinds, scenarioFor, scenarioName} from './scenarios.mts';
import type {ScenarioKind} from './scenarios.mts';
import type {ExpectedFailure} from './report.mts';

const HERE = dirname(fileURLToPath(import.meta.url));

/** apps this version of the scan does not cover, with the reason the report gives */
export const NOT_COVERED : Record<string, string> = {
	mail: 'not covered: the scan\'s stack has no mail server (mail scenarios are a later step)',
	aitools: 'not covered: left out on purpose, it has no page of its own to visit (its index.php does not exist)',
	rag: 'not covered: left out on purpose, its list is not seeded',
	rocketchat: 'not covered: left out on purpose, it only shows a Rocket.Chat server, which the instance does not run',
};

export interface ScenarioRecord
{
	app : string;
	kind : ScenarioKind;
	name : string;
	/** pass / fail by the pass rule (after the confirmation rerun), error: it threw, skipped: does not apply */
	verdict : 'pass' | 'fail' | 'error' | 'skipped';
	/** why it was skipped, or the error it threw */
	reason? : string;
	thresholds? : Record<string, number>;
	result? : ScenarioResult;
	/** what the browser reported from the start of the scenario to its end */
	errors : ScanError[];
	/** the list's rows before and after, a change means the scenario changed data */
	totalBefore? : number;
	totalAfter? : number;
	startedAt : string;
	endedAt : string;
	durationMs : number;
}

export interface RunResults
{
	browser : BrowserName;
	version : string;
	commit : string;
	url : string;
	user : string;
	startedAt : string;
	endedAt? : string;
	durationMs? : number;
	/** the apps visited and what the scan found in each */
	apps : AppProbe[];
	/** the user's apps the scan does not visit, with the reason */
	notCovered : {app : string, reason : string}[];
	/** the run was limited to some apps or scenarios (--apps, --scenarios) */
	partial? : boolean;
	/** errors reported while logging in and looking at the apps, before the first scenario */
	startupErrors : ScanError[];
	scenarios : ScenarioRecord[];
	/** set when the run itself broke off */
	fatal? : string;
}

function list(value : string | undefined) : string[] | undefined
{
	const items = value?.split(',').map(item => item.trim()).filter(Boolean);
	return items?.length ? items : undefined;
}

async function listTotal(d : Driver, app : string) : Promise<number | undefined>
{
	return d.evaluate(app =>
	{
		const nm = (document.querySelector(`egw-app[id="${app}"]`) as any)?.nextmatch;
		return nm?.totalCount;
	}, app).catch(() => undefined);
}

async function main()
{
	const {values, positionals} = parseArgs({allowPositionals: true, options: {
		apps: {type: 'string'},
		scenarios: {type: 'string'},
		iterations: {type: 'string'},
		warmup: {type: 'string'},
		'measure-every': {type: 'string'},
		'no-confirm': {type: 'boolean'},
		out: {type: 'string'},
	}});
	const browser = positionals[0] as BrowserName;
	if (browser !== 'firefox' && browser !== 'chromium')
	{
		console.error('usage: run.mts <firefox|chromium> [--apps a,b] [--scenarios kind,kind] [--iterations n] [--warmup n] [--no-confirm] [--out dir]');
		process.exit(2);
	}
	const base = process.env.EGW_CI_URL || 'http://nginx/egroupware/';
	const user = process.env.EGW_CI_USER, password = process.env.EGW_CI_PASSWORD;
	if (!user || !password) throw new Error('EGW_CI_USER and EGW_CI_PASSWORD are needed (ci.sh passes them)');
	const appFilter = list(values.apps ?? process.env.SCAN_APPS);
	// without a filter every app runs the generic scenarios, then its own
	const filter = list(values.scenarios ?? process.env.SCAN_SCENARIOS);
	const unknown = (filter ?? []).filter(kind => !allScenarioKinds().includes(kind));
	if (unknown.length) throw new Error(`unknown scenarios: ${unknown.join(', ')}, known: ${allScenarioKinds().join(', ')}`);
	const kindsOf = (app : string) : ScenarioKind[] => [...SCENARIO_KINDS, ...appScenarioKinds(app)]
		.filter(kind => !filter || filter.includes(kind));
	const out = values.out || 'test-results/scan';
	mkdirSync(out, {recursive: true});
	const file = join(out, `${browser}.raw.json`);
	const thresholds = loadThresholds(join(HERE, 'thresholds.json'));
	const expected : ExpectedFailure[] = JSON.parse(readFileSync(join(HERE, 'expected-failures.json'), 'utf8')).failures;
	const number = (value? : string) => value === undefined ? undefined : Number(value);
	const loopOptions = {iterations: number(values.iterations), warmup: number(values.warmup), measureEvery: number(values['measure-every'])};

	const started = Date.now();
	const d = await launch(browser);
	const results : RunResults = {
		browser, version: d.version, commit: process.env.SCAN_COMMIT || 'unknown', url: base, user,
		startedAt: new Date(started).toISOString(), apps: [], notCovered: [], startupErrors: [], scenarios: [],
		partial: !!(appFilter || filter),
	};
	const save = () =>
	{
		results.endedAt = new Date().toISOString();
		results.durationMs = Date.now() - started;
		writeFileSync(file, JSON.stringify(results, null, '\t'));
	};
	console.log(`${browser} ${d.version}, ${base} as ${user}, commit ${results.commit}`);
	try
	{
		await login(d, base, user, password);
		const {apps, noTab} = await discoverApps(d);
		for (const app of noTab) results.notCovered.push({app, reason: 'no tab of its own in the framework (nothing to visit)'});
		const visit = apps.filter(app =>
		{
			if (NOT_COVERED[app.name])
			{
				results.notCovered.push({app: app.name, reason: NOT_COVERED[app.name]});
				return false;
			}
			if (appFilter && !appFilter.includes(app.name))
			{
				results.notCovered.push({app: app.name, reason: 'left out by the app filter (--apps / SCAN_APPS) of this run'});
				return false;
			}
			return true;
		});
		const names = apps.map(app => app.name);
		for (const app of visit)
		{
			try
			{
				const probe = await probeApp(d, app.name);
				results.apps.push(probe);
				console.log(`${app.name}: ${probe.list ? `list with ${probe.total} rows` : `no list (${probe.listReason})`}, ` +
					`add ${probe.add ? 'popup' : `- (${probe.addReason})`}, edit ${probe.edit ? `popup of ${probe.edit.id}` : `- (${probe.editReason})`}`);
			}
			catch (e)
			{
				results.apps.push({app: app.name, list: false, listReason: `probing the app failed: ${(e as Error).message}`,
					addReason: 'probing the app failed', editReason: 'probing the app failed'});
				console.log(`${app.name}: probing failed: ${(e as Error).message}`);
				await reloadFramework(d, base);
			}
		}
		results.startupErrors = await d.takeErrors();
		save();

		for (const probe of results.apps)
		{
			const switchTo = process.env.SCAN_SWITCH_TO && process.env.SCAN_SWITCH_TO !== probe.app ? process.env.SCAN_SWITCH_TO :
				probe.app !== 'preferences' && names.includes('preferences') ? 'preferences' :
				names.find(name => name !== probe.app && name === 'home') ?? names.find(name => name !== probe.app)!;
			for (const kind of kindsOf(probe.app))
			{
				const t = Date.now();
				const record : ScenarioRecord = {app: probe.app, kind, name: scenarioName(probe.app, kind), verdict: 'skipped',
					errors: [], startedAt: new Date(t).toISOString(), endedAt: '', durationMs: 0};
				const scenario = scenarioFor(kind, probe, {switchTo, url: base, ...loopOptions});
				// a known failure needs no confirmation: its rerun would only double its time
				const known = expected.some(entry => entry.scenario === record.name && (!entry.browser || entry.browser === browser) &&
					entry.verdict !== 'error');
				if ('skip' in scenario)
				{
					record.reason = scenario.skip;
				}
				else if ('error' in scenario)
				{
					record.verdict = 'error';
					record.reason = scenario.error;
				}
				else
				{
					record.thresholds = thresholdsFor(thresholds, scenario.name, browser);
					record.totalBefore = probe.list ? probe.total : undefined;
					try
					{
						record.result = await checkScenario(d, scenario as Scenario, record.thresholds, {confirm: !values['no-confirm'] && !known});
						record.verdict = record.result.verdict.pass ? 'pass' : 'fail';
						record.errors = [...record.result.first.errors, ...(record.result.rerun?.errors ?? [])];
						if (probe.list) record.totalAfter = await listTotal(d, probe.app);
					}
					catch (e)
					{
						record.verdict = 'error';
						record.reason = (e as Error).message;
						record.errors = await d.takeErrors().catch(() => []);
						// a browser that is gone (crashed, killed) breaks the whole run off, see the catch below
						await reloadFramework(d, base).catch(error =>
						{
							record.endedAt = new Date().toISOString();
							record.durationMs = Date.now() - t;
							results.scenarios.push(record);
							throw new Error(`reloading EGroupware after "${record.name}" broke failed too: ${error.message}`, {cause: error});
						});
						// what reloading caused (eg. requests aborted by leaving the page) belongs to this scenario too
						record.errors.push(...await d.takeErrors().catch(() => []));
					}
				}
				record.endedAt = new Date().toISOString();
				record.durationMs = Date.now() - t;
				results.scenarios.push(record);
				save();
				const metrics = record.result?.verdict.metrics.filter(m => m.kind !== 'record')
					.map(m => `${m.metric} ${m.values.join('>')}${m.fail ? ' FAIL' : ''}`).join(', ');
				console.log(`${record.verdict.padEnd(7)} ${record.name} (${Math.round(record.durationMs / 1000)} s)` +
					(record.reason ? `: ${record.reason}` : '') + (metrics ? `: ${metrics}` : '') +
					(record.errors.length ? `, ${record.errors.length} errors` : '') +
					(record.result?.rerun ? ', after rerun' : '') +
					(record.totalBefore !== record.totalAfter && record.totalAfter !== undefined ? `, list rows ${record.totalBefore} -> ${record.totalAfter}` : ''));
			}
		}
	}
	catch (e)
	{
		results.fatal = (e as Error).stack || String(e);
		console.error(`scan broke off: ${results.fatal}`);
		process.exitCode = 1;
	}
	finally
	{
		save();
		await d.close();
	}
	console.log(`${browser}: ${results.scenarios.length} scenarios in ${Math.round((results.durationMs ?? 0) / 60_000)} min, ${file}`);
}

await main();
