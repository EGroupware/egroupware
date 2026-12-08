#!/usr/bin/env -S node --no-warnings
/**
 * Self-test of the scan harness: does it find known leaks, and only those?
 *
 *     api/tests/scan/selftest/selftest.mts [firefox|chromium ...]    # default: both
 *     SCAN_SELFTEST_ONLY=popup api/tests/scan/selftest/selftest.mts   # scenarios whose name contains "popup"
 *
 * First checks the pass rule on hand-written series (pass-rule-check.mts), then serves the fixture
 * pages in www/ and runs each scenario below through the real drivers, loop runner and pass rule,
 * including the confirmation rerun, and compares the verdict with what each browser must give:
 *
 *  - clean churn of rows, driven by clicks: passes
 *  - a cache filling to a cap, then flat: passes
 *  - detached rows logged to the console: passes (the DevTools protocol keeps logged objects,
 *    unless the driver turns them into strings)
 *  - detached rows held from JS: fails in both browsers
 *  - 50 empty comment nodes left in the document per iteration: fails in both browsers (domKB in
 *    Firefox, nodes in Chromium), with the scan's own floors for those metrics; replacing the
 *    previous 50 instead passes
 *  - a closed popup pinned by an object the opener keeps: fails in both browsers; a cleanly closed
 *    popup passes. Every popup has the same URL, as EGroupware's do.
 *  - rows kept by a ResizeObserver: fails in Firefox, passes in Chromium (which does not have that leak)
 *  - error collection: each error kind the driver claims to collect is reported, and the clean
 *    scenarios report no error at all
 *
 * Prints the measurements and timings, exits with 1 if anything differs from the expectation.
 * Firefox options (binary, profile, Marionette port) come from the environment, see firefox.mts.
 */
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {launch} from '../driver.mts';
import type {BrowserName, Driver, ScanError} from '../driver.mts';
import {checkScenario} from '../loop.mts';
import type {Scenario, ScenarioResult} from '../loop.mts';
import {loadThresholds, thresholdsFor} from '../pass-rule.mts';
import {runPassRuleChecks} from './pass-rule-check.mts';
import {refusedUrl, serveDirectory} from './server.mts';

const HERE = dirname(fileURLToPath(import.meta.url));

interface Case
{
	scenario : Scenario;
	/** the metrics that must fail (confirmed) per browser; empty: must pass */
	fails : Record<BrowserName, string[]>;
}

/** a scenario on the fixture page: load it, then call one of its functions per iteration */
function fixture(base : string, name : string, iterate : Scenario['iterate'], extra : Partial<Scenario> = {}) : Scenario
{
	return {name, setup: d => d.goto(base + 'fixture.html'), iterate, ...extra};
}

/** open the popup from the page, wait until it loaded, optionally pin it, close it from inside */
async function popupIteration(d : Driver, pin : boolean)
{
	const popup = await d.openPopup(() => d.evaluate(() => { window.open('popup.html', '_blank', 'width=400,height=300'); }));
	await d.waitFor(() => typeof (window as any).makeObject === 'function' && document.readyState === 'complete', undefined, {window: popup});
	if (pin) await d.evaluate(() => { (window.opener as any).pinned.push((window as any).makeObject()); }, undefined, {window: popup});
	await d.closePopup(popup);
}

function cases(base : string) : Case[]
{
	const none = {firefox: [], chromium: []};
	return [
		{scenario: fixture(base, 'clean churn', async(d, i) =>
		{
			const before = await d.evaluate(() => (window as any).churned);
			await d.click('#churn');
			await d.waitFor((n : number) => (window as any).churned > n, before);
		}), fails: none},
		{scenario: fixture(base, 'capped cache', d => d.evaluate(() => (window as any).cacheBatch(8))), fails: none},
		{scenario: fixture(base, 'console logging', d => d.evaluate(() => (window as any).logRows(50))), fails: none},
		{scenario: fixture(base, 'detached rows held', d => d.evaluate(() => (window as any).holdDetached(200))),
			fails: {firefox: ['orphanKB'], chromium: ['nodes']}},
		{scenario: fixture(base, 'popup closed cleanly', d => popupIteration(d, false), {settleMs: 2_000}), fails: none},
		{scenario: fixture(base, 'popup pinned by opener', d => popupIteration(d, true), {settleMs: 2_000}),
			fails: {firefox: ['detachedWindows'], chromium: ['documents']}},
		{scenario: fixture(base, 'attached comments replaced', d => d.evaluate(() => (window as any).commentMarkers(50, true))), fails: none},
		{scenario: fixture(base, 'attached comments kept', d => d.evaluate(() => (window as any).commentMarkers(50, false))),
			fails: {firefox: ['domKB'], chromium: ['nodes']}},
		{scenario: fixture(base, 'rows kept by ResizeObserver', d => d.evaluate(() => (window as any).observedRows(300))),
			fails: {firefox: ['orphanKB'], chromium: []}},
	];
}

/** one line per measurement: iteration and values */
function table(result : ScenarioResult) : string
{
	const runs = [result.first, ...(result.rerun ? [result.rerun] : [])];
	return runs.map((run, r) => `      ${r ? 'rerun' : 'run  '} ` + run.points.map(p =>
		`#${p.iteration} ` + Object.entries(p.values).map(([k, v]) => `${k}=${v}`).join(' ')).join('\n            ')).join('\n');
}

async function selftest(browser : BrowserName, base : string) : Promise<number>
{
	const started = Date.now();
	const thresholds = loadThresholds(join(HERE, 'thresholds.json'));
	const only = process.env.SCAN_SELFTEST_ONLY;
	let failures = 0;
	const fail = (message : string) =>
	{
		failures++;
		console.log(`FAIL  ${browser}: ${message}`);
	};
	const d = await launch(browser);
	const measureTimes : number[] = [];
	try
	{
		console.log(`\n${browser} ${d.version}`);
		for (const {scenario, fails} of cases(base))
		{
			if (only && !scenario.name.includes(only)) continue;
			const result = await checkScenario(d, scenario, thresholdsFor(thresholds, scenario.name, browser));
			measureTimes.push(...[result.first, ...(result.rerun ? [result.rerun] : [])].flatMap(s => s.points.map(p => p.measureMs)));
			const failed = result.verdict.metrics.filter(m => m.confirmed).map(m => m.metric).sort();
			const expected = [...fails[browser]].sort();
			const ok = JSON.stringify(failed) === JSON.stringify(expected);
			const errors = [...result.first.errors, ...(result.rerun?.errors ?? [])];
			const seconds = ((result.first.durationMs + (result.rerun?.durationMs ?? 0)) / 1000).toFixed(1);
			console.log(`${ok ? 'ok  ' : 'FAIL'}  ${browser}: ${scenario.name}: ${result.verdict.pass ? 'passes' : 'fails on ' + failed.join(', ')}` +
				`${result.rerun ? ' (after rerun)' : ''}, expected ${expected.length ? 'to fail on ' + expected.join(', ') : 'to pass'}, ${seconds} s`);
			for (const m of result.verdict.metrics.filter(m => m.kind !== 'record' || m.fail)) console.log(`      ${m.metric}: ${m.reason}`);
			console.log(table(result));
			if (!ok) failures++;
			if (errors.length) fail(`${scenario.name} reported errors: ${JSON.stringify(errors)}`);
		}
		if (!only || 'errors'.includes(only)) failures += await errorCheck(d, base, browser);
	}
	finally
	{
		await d.close();
	}
	const mean = measureTimes.length ? measureTimes.reduce((a, b) => a + b, 0) / measureTimes.length : 0;
	console.log(`${browser}: ${measureTimes.length} measurements, ${Math.round(mean)} ms each on average ` +
		`(min ${Math.min(...measureTimes)}, max ${Math.max(...measureTimes)}), self-test took ${((Date.now() - started) / 1000).toFixed(1)} s`);
	return failures;
}

/** every error kind the driver claims to collect shows up */
async function errorCheck(d : Driver, base : string, browser : BrowserName) : Promise<number>
{
	await d.goto(base + 'fixture.html');
	await d.takeErrors();
	await d.evaluate((url : string) => (window as any).makeErrors(url), await refusedUrl());
	const errors : ScanError[] = [];
	const wanted : [ScanError['kind'], RegExp][] = [
		['console', /scan-selftest console error/],
		['pageerror', /scan-selftest uncaught/],
		['pageerror', /scan-selftest rejection/],
		['http', /missing-file\.txt.*404/],
		['requestfailed', /\/refused/],
	];
	const end = Date.now() + 5_000;
	const missing = () => wanted.filter(([kind, text]) => d.errorSupport[kind] && !errors.some(e => e.kind === kind && text.test(e.message)));
	while (missing().length && Date.now() < end)
	{
		await new Promise(resolve => setTimeout(resolve, 250));
		errors.push(...await d.takeErrors());
	}
	const unsupported = Object.entries(d.errorSupport).filter(([, yes]) => !yes).map(([kind]) => kind);
	if (missing().length)
	{
		console.log(`FAIL  ${browser}: errors not reported: ${missing().map(([kind, text]) => kind + ' ' + text).join(', ')}\n      got ${JSON.stringify(errors)}`);
		return 1;
	}
	console.log(`ok    ${browser}: error collection reports ${[...new Set(wanted.map(([kind]) => kind))].filter(kind => d.errorSupport[kind]).join(', ')}` +
		(unsupported.length ? `; not collected in ${browser}: ${unsupported.join(', ')}` : ''));
	for (const e of errors) console.log(`      ${e.kind}: ${e.message.split('\n')[0]}`);
	return 0;
}

const browsers = (process.argv.slice(2).length ? process.argv.slice(2) : ['firefox', 'chromium']) as BrowserName[];
let failures = runPassRuleChecks();
const server = await serveDirectory(join(HERE, 'www'));
try
{
	for (const browser of browsers) failures += await selftest(browser, server.url);
}
finally
{
	await server.close();
}
console.log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exitCode = failures ? 1 : 0;
