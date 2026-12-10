/**
 * Leak loop runner: repeat a scenario and measure memory every few iterations
 *
 *     const scenario : Scenario = {
 *         name: 'addressbook list refresh',
 *         setup: d => d.goto('http://nginx/egroupware/index.php?menuaction=addressbook.addressbook_ui.index'),
 *         iterate: d => d.evaluate(() => new Promise(resolve => { ...refresh, resolve when rendered... })),
 *     };
 *     const result = await checkScenario(driver, scenario, thresholdsFor(file, scenario.name, driver.browser));
 *     if (!result.verdict.pass) ...
 *
 * runScenario() runs setup, the warm-up iterations (not measured, so caches fill), measures, then
 * runs the iterations, measuring after every measureEvery of them, and finally teardown.
 * checkScenario() adds the pass rule (pass-rule.mts): a failing scenario is run again with twice
 * the iterations, and only fails if the rerun confirms the leak.
 */
import type {Driver, Measurement, ScanError} from './driver.mts';
import {sleep} from './driver.mts';
import {confirm, judge} from './pass-rule.mts';
import type {Verdict} from './pass-rule.mts';

export interface Scenario
{
	/** unique, also the key in the thresholds file */
	name : string;
	/** get to the starting state, eg. load an app; runs before warm-up */
	setup? : (driver : Driver) => Promise<unknown>;
	/**
	 * one iteration: must leave the page and the data as it found them, and must not keep
	 * references to page objects (see Driver)
	 *
	 * @param iteration counts from 1 for the measured iterations, from 1 - warmup for warm-up
	 */
	iterate : (driver : Driver, iteration : number) => Promise<unknown>;
	/** runs after the last measurement, also when an iteration failed */
	teardown? : (driver : Driver) => Promise<unknown>;
	/** iterations before the first measurement, default 3; set it above the size of any capped cache */
	warmup? : number;
	/** measured iterations, default 20 */
	iterations? : number;
	/** measure after every that many iterations, default 5 */
	measureEvery? : number;
	/**
	 * ms to wait before each measurement, default 0
	 *
	 * Scenarios closing popups in EGroupware need 30000: the framework prunes its list of closed
	 * popups only every 10 seconds, until then they count as leaked windows.
	 */
	settleMs? : number;
	/**
	 * ms an iteration may take, default 180000: after that it fails with a timeout
	 *
	 * Chromium's driver waits for a page script as long as it takes, so a page stuck in a loop
	 * would otherwise stall the whole run.
	 */
	iterationTimeoutMs? : number;
}

export interface Point
{
	/** measured iterations done before this measurement, 0 right after warm-up */
	iteration : number;
	values : Measurement;
	/** how long the measurement took */
	measureMs : number;
}

export interface Series
{
	scenario : string;
	browser : string;
	version : string;
	warmup : number;
	iterations : number;
	measureEvery : number;
	points : Point[];
	/** errors collected during the run (Driver.takeErrors()), including anything not taken before */
	errors : ScanError[];
	/** time spent in iterate(), warm-up included, and the whole run */
	iterateMs : number;
	durationMs : number;
}

export interface ScenarioResult
{
	/** the final verdict: the first run's if it passed, else the confirmation's */
	verdict : Verdict;
	first : Series;
	firstVerdict : Verdict;
	/** present when the first run failed and confirm was not switched off */
	rerun? : Series;
}

/** run a scenario once and return its measurements */
export async function runScenario(driver : Driver, scenario : Scenario, options : {iterations? : number} = {}) : Promise<Series>
{
	const started = Date.now();
	const warmup = scenario.warmup ?? 3;
	const iterations = options.iterations ?? scenario.iterations ?? 20;
	const every = scenario.measureEvery ?? 5;
	const points : Point[] = [];
	let iterateMs = 0;
	const step = async(i : number) =>
	{
		const t = Date.now();
		const limit = scenario.iterationTimeoutMs ?? 180_000;
		let timer : ReturnType<typeof setTimeout> | undefined;
		try
		{
			await Promise.race([
				scenario.iterate(driver, i),
				new Promise((_, reject) => timer = setTimeout(() => reject(new Error(`timed out after ${limit} ms`)), limit)),
			]);
		}
		catch (e)
		{
			throw new Error(`${scenario.name}: iteration ${i} failed: ${(e as Error).message}`, {cause: e});
		}
		finally
		{
			clearTimeout(timer);
		}
		iterateMs += Date.now() - t;
	};
	const measure = async(iteration : number) =>
	{
		if (scenario.settleMs) await sleep(scenario.settleMs);
		const t = Date.now();
		const values = await driver.measure();
		points.push({iteration, values, measureMs: Date.now() - t});
	};
	try
	{
		await scenario.setup?.(driver);
		for (let i = 1 - warmup; i <= 0; i++) await step(i);
		await measure(0);
		for (let i = 1; i <= iterations; i++)
		{
			await step(i);
			if (i % every === 0 || i === iterations) await measure(i);
		}
	}
	finally
	{
		await scenario.teardown?.(driver);
	}
	return {
		scenario: scenario.name, browser: driver.browser, version: driver.version, warmup, iterations, measureEvery: every,
		points, errors: await driver.takeErrors(), iterateMs, durationMs: Date.now() - started,
	};
}

/**
 * run a scenario, judge it, and if it fails, run it again with twice the iterations to confirm
 *
 * @param thresholds per-iteration thresholds by metric, see thresholdsFor()
 * @param options.confirm false: no rerun, the first verdict is final
 */
export async function checkScenario(driver : Driver, scenario : Scenario, thresholds : Record<string, number>,
	options : {confirm? : boolean} = {}) : Promise<ScenarioResult>
{
	const first = await runScenario(driver, scenario);
	const firstVerdict = judge(first, thresholds);
	if (firstVerdict.pass || options.confirm === false) return {verdict: firstVerdict, first, firstVerdict};
	const rerun = await runScenario(driver, scenario, {iterations: 2 * first.iterations});
	return {verdict: confirm(firstVerdict, judge(rerun, thresholds)), first, firstVerdict, rerun};
}
