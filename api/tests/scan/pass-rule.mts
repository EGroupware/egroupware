/**
 * Pass rule for leak loops: does a measurement series show a leak?
 *
 * Pure functions, no browser: selftest/pass-rule-check.mts checks them on hand-written series.
 *
 * A series is the measurements of one scenario run: the first right after warm-up (iteration 0),
 * then one every few iterations up to the last. Each metric is judged by its kind:
 *
 *  - count metrics (detachedWindows in Firefox, documents in Chromium) fail on any increase: the
 *    last measurement is above the first
 *  - size metrics (orphanKB and domKB in Firefox, nodes and listeners in Chromium) fail on sustained growth:
 *    the run is split at the measurement nearest to its middle; the growth per iteration of the
 *    second half must be at least half that of the first half, and above the metric's threshold.
 *    A cache that fills in the first half and then stays flat passes.
 *  - everything else (heapKB, activeKB, detachedKB) is recorded, never fails
 *
 * A failing scenario is run again with twice the iterations (confirm()). Leaked windows have zero
 * tolerance: a count metric is confirmed whenever it fails the rule again in the rerun, even if it
 * did not grow more (one window kept for good, +1 in both runs, is a leak). A size metric is
 * confirmed when it fails the rule again and its second half's growth is at least ROUGHLY_DOUBLES
 * times what it was in the first run: a real leak roughly doubles, noise does not. Only confirmed
 * metrics fail the scenario.
 */
import {readFileSync} from 'node:fs';
import type {BrowserName} from './driver.mts';

export type MetricKind = 'count' | 'size' | 'record';

/** kind of each metric a driver measures, see Measurement in driver.mts */
export const METRIC_KINDS : Record<string, MetricKind> = {
	detachedWindows: 'count',
	documents: 'count',
	orphanKB: 'size',
	domKB: 'size',
	nodes: 'size',
	listeners: 'size',
	heapKB: 'record',
	activeKB: 'record',
	detachedKB: 'record',
};

/** a size metric's rerun with twice the iterations must show at least this many times the growth */
export const ROUGHLY_DOUBLES = 1.5;

/** a measurement series, as runScenario() returns it */
export interface SeriesLike
{
	points : {iteration : number, values : Record<string, number>}[];
}

export interface MetricVerdict
{
	metric : string;
	kind : MetricKind;
	values : number[];
	/** last minus first */
	growth : number;
	/** growth from the first measurement to the middle one, and from there to the last */
	firstHalf : number;
	secondHalf : number;
	/** growth per iteration of the first and second half */
	firstRate : number;
	secondRate : number;
	/** per iteration, size metrics only */
	threshold? : number;
	fail : boolean;
	/** for a failed metric of a confirmation run: whether the rerun confirmed it */
	confirmed? : boolean;
	reason : string;
}

export interface Verdict
{
	pass : boolean;
	metrics : MetricVerdict[];
}

/**
 * Thresholds file: per-iteration growth a size metric may show, by scenario and browser
 *
 *     {
 *         "default": {"firefox": {"orphanKB": 16, "domKB": 1.25}, "chromium": {"nodes": 10, "listeners": 5}},
 *         "scenarios": {"addressbook list refresh": {"firefox": {"orphanKB": 40}}}
 *     }
 *
 * A scenario's entry overrides the default per metric. Keys starting with "_" are comments.
 */
export interface ThresholdFile
{
	default? : Partial<Record<BrowserName, Record<string, number>>>;
	scenarios? : Record<string, Partial<Record<BrowserName, Record<string, number>>>>;
}

export function loadThresholds(path : string) : ThresholdFile
{
	return JSON.parse(readFileSync(path, 'utf8'));
}

/** the thresholds of one scenario in one browser, by metric */
export function thresholdsFor(file : ThresholdFile, scenario : string, browser : BrowserName) : Record<string, number>
{
	return {...file.default?.[browser], ...file.scenarios?.[scenario]?.[browser]};
}

/** a number rounded to 2 decimals, for a reason text */
function n(value : number) : string
{
	return String(Math.round(value * 100) / 100);
}

/** index of the point nearest the middle of the run (the earlier one on a tie), never the first or last */
function middle(iterations : number[]) : number
{
	const target = (iterations[0] + iterations[iterations.length - 1]) / 2;
	let best = 1;
	for (let i = 1; i < iterations.length - 1; i++)
	{
		if (Math.abs(iterations[i] - target) < Math.abs(iterations[best] - target)) best = i;
	}
	return best;
}

/**
 * judge a series with the given per-iteration thresholds (by metric)
 *
 * A size metric without a threshold fails on any sustained growth.
 */
export function judge(series : SeriesLike, thresholds : Record<string, number> = {}) : Verdict
{
	const points = [...series.points].sort((a, b) => a.iteration - b.iteration);
	if (points.length < 3) throw new Error(`judge: need at least 3 measurements, got ${points.length}`);
	const iterations = points.map(p => p.iteration);
	const mid = middle(iterations);
	const last = points.length - 1;
	const metrics : MetricVerdict[] = [];
	const names = [...new Set(points.flatMap(p => Object.keys(p.values)))];
	for (const metric of names)
	{
		const values = points.map(p => p.values[metric]);
		if (values.some(v => typeof v !== 'number' || isNaN(v))) throw new Error(`judge: ${metric} is missing in some measurements`);
		const kind = METRIC_KINDS[metric] ?? 'record';
		const firstHalf = values[mid] - values[0];
		const secondHalf = values[last] - values[mid];
		const firstRate = firstHalf / (iterations[mid] - iterations[0]);
		const secondRate = secondHalf / (iterations[last] - iterations[mid]);
		const verdict : MetricVerdict = {metric, kind, values, growth: values[last] - values[0], firstHalf, secondHalf,
			firstRate, secondRate, fail: false, reason: 'recorded only'};
		if (kind === 'count')
		{
			verdict.fail = verdict.growth > 0;
			verdict.reason = verdict.fail ? `increased by ${n(verdict.growth)}` : 'no increase';
		}
		else if (kind === 'size')
		{
			const threshold = verdict.threshold = thresholds[metric] ?? 0;
			const sustained = secondRate >= firstRate / 2;
			verdict.fail = sustained && secondRate > threshold;
			verdict.reason = !sustained ? `growth not sustained: ${n(secondRate)}/iteration in the second half, ${n(firstRate)} in the first` :
				`${n(secondRate)}/iteration in the second half, threshold ${n(threshold)}` + (verdict.fail ? '' : ', below');
		}
		metrics.push(verdict);
	}
	return {pass: !metrics.some(m => m.fail), metrics};
}

/**
 * the final verdict of a failed run, given the verdict of its rerun with twice the iterations
 *
 * The rerun's metrics are returned; those that failed in the first run get confirmed set: a count
 * when it fails again at all, a size when it fails again and its second half grew at least
 * ROUGHLY_DOUBLES times as much as in the first run. Metrics that fail only in the rerun are
 * reported as failed but unconfirmed and do not fail it.
 */
export function confirm(first : Verdict, rerun : Verdict) : Verdict
{
	const metrics = rerun.metrics.map(again =>
	{
		const before = first.metrics.find(m => m.metric === again.metric);
		if (!before?.fail) return {...again, confirmed: again.fail ? false : undefined,
			reason: again.fail ? again.reason + ' (only in the rerun: not confirmed)' : again.reason};
		if (again.kind === 'count')
		{
			return {...again, confirmed: again.fail, reason: `${again.reason} in the rerun with twice the iterations` +
				(again.fail ? ': leak confirmed (counts have zero tolerance)' : ': not confirmed')};
		}
		const ratio = again.secondHalf / before.secondHalf;
		const confirmed = again.fail && ratio >= ROUGHLY_DOUBLES;
		return {...again, confirmed, reason: `${again.reason}; rerun with twice the iterations grew ${n(ratio)} times as much` +
			(confirmed ? ': leak confirmed' : `: not confirmed (needs ${ROUGHLY_DOUBLES} times and failing again)`)};
	});
	return {pass: !metrics.some(m => m.confirmed), metrics};
}
