#!/usr/bin/env -S node --no-warnings
/**
 * Checks of the pass rule (pass-rule.mts) on hand-written series, no browser needed
 *
 *     api/tests/scan/selftest/pass-rule-check.mts
 *
 * Also run by selftest.mts before the browser checks.
 */
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {confirm, judge, thresholdsFor} from '../pass-rule.mts';
import type {SeriesLike, Verdict} from '../pass-rule.mts';

/** a series of one metric, measured every `every` iterations starting at iteration 0 */
function series(metric : string, values : number[], every = 5) : SeriesLike
{
	return {points: values.map((value, i) => ({iteration: i * every, values: {[metric]: value}}))};
}

/** a linear series of `measurements` points, growing by `perIteration`, plus a fixed noise pattern */
function linear(metric : string, perIteration : number, iterations : number, every = 5, noise : number[] = [0]) : SeriesLike
{
	const values : number[] = [];
	for (let i = 0; i <= iterations; i += every) values.push(1000 + perIteration * i + noise[values.length % noise.length]);
	return series(metric, values, every);
}

function failed(verdict : Verdict) : string[]
{
	return verdict.metrics.filter(m => m.fail).map(m => m.metric);
}

const THRESHOLDS = {orphanKB: 16, nodes: 50, listeners: 5};

const checks : [string, () => void][] = [
	['flat passes', () =>
	{
		assert.equal(judge(series('orphanKB', [100, 100, 100, 100, 100]), THRESHOLDS).pass, true);
	}],
	['a cache filling in the first half, then flat, passes', () =>
	{
		const verdict = judge(series('orphanKB', [100, 2000, 2600, 2600, 2601]), THRESHOLDS);
		assert.equal(verdict.pass, true, verdict.metrics[0].reason);
		assert.match(verdict.metrics[0].reason, /not sustained/);
	}],
	['linear growth above the threshold fails', () =>
	{
		const verdict = judge(linear('orphanKB', 100, 20), THRESHOLDS);
		assert.deepEqual(failed(verdict), ['orphanKB']);
		assert.equal(verdict.metrics[0].secondRate, 100);
	}],
	['linear growth below the threshold passes', () =>
	{
		assert.equal(judge(linear('nodes', 40, 20), THRESHOLDS).pass, true);
	}],
	['noise around a flat line passes', () =>
	{
		assert.equal(judge(series('nodes', [1000, 1012, 994, 1009, 1003]), THRESHOLDS).pass, true);
		assert.equal(judge(series('nodes', [1000, 990, 1000, 1150, 1015]), THRESHOLDS).pass, true);
		assert.equal(judge(series('listeners', [20, 23, 19, 25, 21]), THRESHOLDS).pass, true);
	}],
	['a step in the first half, then flat, passes', () =>
	{
		assert.equal(judge(series('nodes', [100, 100, 3000, 3000, 3000]), THRESHOLDS).pass, true);
		assert.equal(judge(series('nodes', [100, 3000, 3000, 3000, 3000]), THRESHOLDS).pass, true);
	}],
	['a step in the second half fails the first run, but is not confirmed by a flat rerun', () =>
	{
		const first = judge(series('nodes', [100, 100, 100, 3000, 3000]), THRESHOLDS);
		assert.deepEqual(failed(first), ['nodes']);
		const final = confirm(first, judge(series('nodes', [3000, 3000, 3001, 3000, 3000, 3002, 3000, 3000, 3000]), THRESHOLDS));
		assert.equal(final.pass, true);
	}],
	['growth starting late fails', () =>
	{
		assert.deepEqual(failed(judge(series('orphanKB', [0, 0, 0, 500, 1000]), THRESHOLDS)), ['orphanKB']);
	}],
	['growth slowing to less than half in the second half passes', () =>
	{
		// 200/iteration, then 60/iteration: a cache still filling, more slowly
		assert.equal(judge(series('orphanKB', [0, 1000, 2000, 2300, 2600]), THRESHOLDS).pass, true);
	}],
	['a count increasing at all fails', () =>
	{
		assert.deepEqual(failed(judge(series('documents', [1, 1, 2, 2, 2]), THRESHOLDS)), ['documents']);
		assert.deepEqual(failed(judge(series('detachedWindows', [0, 0, 0, 0, 1]), THRESHOLDS)), ['detachedWindows']);
	}],
	['a count back to where it started passes', () =>
	{
		assert.equal(judge(series('documents', [1, 2, 1, 3, 1]), THRESHOLDS).pass, true);
	}],
	['JS heap and other recorded metrics never fail', () =>
	{
		const verdict = judge(linear('heapKB', 5000, 20), THRESHOLDS);
		assert.equal(verdict.pass, true);
		assert.equal(verdict.metrics[0].kind, 'record');
		assert.equal(judge(linear('activeKB', 5000, 20), {}).pass, true);
	}],
	['a size metric without a threshold fails on any sustained growth', () =>
	{
		assert.equal(judge(linear('nodes', 1, 20), {}).pass, false);
	}],
	['uneven measurement points: the middle is the point nearest the middle', () =>
	{
		// iterations 0, 5, 10, 15, 20, 22: the middle is iteration 10
		const verdict = judge({points: [0, 5, 10, 15, 20, 22].map(i => ({iteration: i, values: {nodes: 1000 + (i > 10 ? 100 * (i - 10) : 0)}}))}, THRESHOLDS);
		assert.equal(verdict.metrics[0].firstHalf, 0);
		assert.equal(verdict.metrics[0].secondHalf, 1200);
		assert.equal(verdict.pass, false);
	}],
	['a linear leak is confirmed by the rerun with twice the iterations', () =>
	{
		const first = judge(linear('orphanKB', 100, 20, 5, [0, 30, -20]), THRESHOLDS);
		const final = confirm(first, judge(linear('orphanKB', 100, 40, 5, [10, -30, 0, 20]), THRESHOLDS));
		assert.equal(final.pass, false);
		assert.equal(final.metrics[0].confirmed, true);
	}],
	['a leaked window per iteration is confirmed', () =>
	{
		const first = judge(series('detachedWindows', [0, 5, 10, 15, 20]), THRESHOLDS);
		const final = confirm(first, judge(series('detachedWindows', [0, 5, 10, 15, 20, 25, 30, 35, 40]), THRESHOLDS));
		assert.equal(final.pass, false);
	}],
	['a fixed number of kept windows is confirmed: counts have zero tolerance', () =>
	{
		const first = judge(series('detachedWindows', [0, 1, 1, 1, 1]), THRESHOLDS);
		assert.equal(first.pass, false);
		const final = confirm(first, judge(series('detachedWindows', [0, 1, 1, 1, 1, 1, 1, 1, 1]), THRESHOLDS));
		assert.equal(final.pass, false);
		assert.equal(final.metrics[0].confirmed, true);
	}],
	['a count that fails the first run but not the rerun is not confirmed', () =>
	{
		const first = judge(series('documents', [3, 3, 3, 3, 4]), THRESHOLDS);
		assert.equal(first.pass, false);
		const final = confirm(first, judge(series('documents', [4, 4, 4, 4, 4, 4, 4, 4, 4]), THRESHOLDS));
		assert.equal(final.pass, true);
		assert.equal(final.metrics[0].confirmed, false);
	}],
	['noise above the threshold once is not confirmed by a quiet rerun', () =>
	{
		const first = judge(series('nodes', [1000, 990, 1000, 1700, 1600]), THRESHOLDS);
		assert.equal(first.pass, false);
		const final = confirm(first, judge(series('nodes', [1600, 1590, 1620, 1610, 1600, 1605, 1630, 1600, 1640]), THRESHOLDS));
		assert.equal(final.pass, true);
	}],
	['a metric failing only in the rerun does not fail the scenario', () =>
	{
		const first = judge({points: [0, 5, 10, 15, 20].map(i => ({iteration: i, values: {nodes: 1000 + 100 * i, listeners: 10}}))}, THRESHOLDS);
		const rerun = judge({points: [0, 5, 10, 15, 20, 25, 30, 35, 40].map(i => ({iteration: i, values: {nodes: 1000, listeners: 10 + 10 * i}}))}, THRESHOLDS);
		const final = confirm(first, rerun);
		assert.equal(final.pass, true);
		assert.equal(final.metrics.find(m => m.metric === 'listeners')!.confirmed, false);
	}],
	['thresholds: a scenario overrides the default per metric and browser', () =>
	{
		const file = {
			default: {firefox: {orphanKB: 16}, chromium: {nodes: 50, listeners: 5}},
			scenarios: {'list refresh': {chromium: {nodes: 200}}},
		};
		assert.deepEqual(thresholdsFor(file, 'list refresh', 'chromium'), {nodes: 200, listeners: 5});
		assert.deepEqual(thresholdsFor(file, 'list refresh', 'firefox'), {orphanKB: 16});
		assert.deepEqual(thresholdsFor(file, 'other', 'chromium'), {nodes: 50, listeners: 5});
	}],
	['domKB (Firefox attached DOM, whole KB) is a size metric: 50 comment nodes per iteration fail, a few nodes pass', () =>
	{
		// 50 empty comment nodes of 128 bytes per iteration: 6.25 KB, rounded to whole KB per measurement
		const leak = judge(series('domKB', [0, 5, 10, 15, 20].map(i => 3000 + Math.round(i * 6.25))), {domKB: 1.25});
		assert.equal(leak.metrics[0].kind, 'size');
		assert.deepEqual(failed(leak), ['domKB']);
		// 8 nodes of 144 bytes per iteration stay below the floor of about 10 nodes
		assert.equal(judge(series('domKB', [0, 5, 10, 15, 20].map(i => 3000 + Math.round(i * 8 * 144 / 1024))), {domKB: 1.25}).pass, true);
	}],
	['fewer than 3 measurements can not be judged', () =>
	{
		assert.throws(() => judge(series('nodes', [1, 2])), /at least 3/);
	}],
];

/** run all checks, print one line each, return the number of failures */
export function runPassRuleChecks() : number
{
	let failures = 0;
	for (const [name, check] of checks)
	{
		try
		{
			check();
			console.log(`ok    pass rule: ${name}`);
		}
		catch (e)
		{
			failures++;
			console.log(`FAIL  pass rule: ${name}\n      ${(e as Error).message.replaceAll('\n', '\n      ')}`);
		}
	}
	return failures;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
{
	process.exitCode = runPassRuleChecks() ? 1 : 0;
}
