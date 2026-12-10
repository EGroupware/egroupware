#!/usr/bin/env -S node --no-warnings
/**
 * Scan report: judge a run of run.mts, write its results and summary, exit 1 if it failed
 *
 *     api/tests/scan/report.mts <dir>/<browser>.raw.json [--php-log <file>] [--shutdown-log <file>] [--json <file>] [--summary <file>]
 *
 * Reads the raw results of one browser's run and the egroupware container's log of the same time
 * (`docker compose logs --timestamps`, ci.sh passes it), then:
 *
 *  - takes every PHP error of the log (php-fpm's "PHP message:" lines, a stack trace joined to the
 *    message it belongs to) and attributes it to the scenario whose time window it falls in
 *  - takes every message the run added to EGroupware's on-shutdown.log (--shutdown-log), where PHP
 *    logs once a request's response is sent
 *  - matches every browser and PHP error against allowlist.json, every failed or broken scenario
 *    against expected-failures.json
 *  - writes the results (default <dir>/<browser>.json: the raw results plus PHP errors and the
 *    classification) and a Markdown summary for $GITHUB_STEP_SUMMARY (default <dir>/<browser>.md)
 *  - exits 1 if a scenario failed or broke without being expected to, or an error is not
 *    allowlisted; 0 otherwise
 *
 * Both files list their entries with "reviewed": false prominently: those were added without a
 * developer's review and must be looked at.
 *
 * allowlist.json, one entry per known error:
 *
 *     {"pattern": "<regular expression>", "kind": "console|pageerror|http|requestfailed|php" (optional),
 *      "browser": "firefox|chromium" (optional), "reason": "...", "reviewed": false,
 *      "temporary": true (optional)}
 *
 * The pattern is matched against "<kind>: <message> <url>". An entry marked temporary is for an
 * error that is going to go away, eg. diagnostic logging: a complete run without a hit for it fails,
 * so the entry gets removed and does not stay to hide the same message coming back. expected-failures.json, one entry per
 * known leak or broken scenario:
 *
 *     {"scenario": "<app> <kind>", "browser": "firefox|chromium" (optional),
 *      "verdict": "fail|error" (optional, default both), "reason": "...", "reviewed": false}
 */
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import type {ScanError} from './driver.mts';
import type {RunResults, ScenarioRecord} from './run.mts';

const HERE = dirname(fileURLToPath(import.meta.url));

export interface AllowEntry
{
	pattern : string;
	kind? : ScanError['kind'] | 'php';
	browser? : string;
	reason : string;
	reviewed : boolean;
}

export interface ExpectedFailure
{
	scenario : string;
	browser? : string;
	verdict? : 'fail' | 'error';
	reason : string;
	reviewed : boolean;
	/** the error is going to go away: a complete run without a hit fails, see the head of this file */
	temporary? : boolean;
}

/** an error of the run, browser or PHP, with where it happened and whether it is allowlisted */
export interface ReportedError
{
	kind : ScanError['kind'] | 'php';
	message : string;
	url? : string;
	time : string;
	/** scenario name, or "startup" (login, probing the apps) or "outside scenarios" */
	where : string;
	/** index of the allowlist entry it matches */
	allowed? : number;
}

interface PhpError
{
	time : string;
	message : string;
}

/**
 * the PHP errors in a `docker compose logs --timestamps egroupware` output
 *
 * php-fpm writes what PHP logs as "NOTICE: PHP message: <text>", one line each, a stack trace as
 * further lines ("#0 ...", "File: ...", "# Instance=...") of the same moment: those are joined to
 * the message before them.
 */
export function parsePhpLog(log : string) : PhpError[]
{
	const errors : PhpError[] = [];
	for (const line of log.split('\n'))
	{
		const match = line.match(/^(?:\S+\s+\|\s+)?(\d{4}-\d\d-\d\dT[\d:.]+Z)\s.*?PHP message:\s?(.*)$/) ??
			line.match(/^(?:\S+\s+\|\s+)?(\d{4}-\d\d-\d\dT[\d:.]+Z)\s.*?(PHP (?:Fatal error|Warning|Parse error|Deprecated|Notice):.*)$/);
		if (!match) continue;
		const [, time, text] = match;
		const last = errors[errors.length - 1];
		if (last && /^(#\d+ |#\d+ \{main\}|File: |# Instance=|Stack trace:|\s)/.test(text) &&
			Math.abs(Date.parse(time) - Date.parse(last.time)) < 1_000)
		{
			last.message += '\n' + text;
			continue;
		}
		errors.push({time, message: text.trim()});
	}
	return errors;
}

/**
 * the messages of (a part of) EGroupware's on-shutdown.log, which gets what PHP logs once a request's
 * response is sent
 *
 * PHP starts every message with "[<date and time>] "; lines without it (a stack trace) belong to the
 * message before them. The time is in the server's time zone and format, and kept as written.
 */
export function parseShutdownLog(log : string) : PhpError[]
{
	const errors : PhpError[] = [];
	for (const line of log.split('\n'))
	{
		const match = line.match(/^\[([^\]]+)\] (.*)$/);
		if (match) errors.push({time: match[1], message: match[2].trim()});
		else if (line.trim() && errors.length) errors[errors.length - 1].message += '\n' + line;
		else if (line.trim()) errors.push({time: '', message: line.trim()});
	}
	return errors;
}

/** the allowlist entry an error matches, or undefined */
export function allowedBy(error : {kind : string, message : string, url? : string}, browser : string, allowlist : AllowEntry[]) : number | undefined
{
	const text = `${error.kind}: ${error.message} ${error.url ?? ''}`;
	const index = allowlist.findIndex(entry => (!entry.kind || entry.kind === error.kind) &&
		(!entry.browser || entry.browser === browser) && new RegExp(entry.pattern).test(text));
	return index < 0 ? undefined : index;
}

/** the expected-failures entry of a failed or broken scenario, or undefined */
export function expectedBy(record : ScenarioRecord, browser : string, expected : ExpectedFailure[]) : number | undefined
{
	const index = expected.findIndex(entry => entry.scenario === record.name && (!entry.browser || entry.browser === browser) &&
		(!entry.verdict || entry.verdict === record.verdict));
	return index < 0 ? undefined : index;
}

function readJson<T>(path : string, fallback : T) : T
{
	return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback;
}

/** a message shortened to its first line and at most max characters, for the summary */
function short(text : string, max = 200) : string
{
	const first = text.split('\n')[0].replaceAll('|', '\\|');
	return first.length > max ? first.slice(0, max - 1) + '…' : first;
}

function seconds(ms : number) : string
{
	return ms >= 120_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 1000)} s`;
}

/** the measurements of the failing (or every non-recorded) metric of a scenario, for the summary */
function numbers(record : ScenarioRecord) : string
{
	const result = record.result;
	if (!result) return '';
	const metrics = result.verdict.metrics.filter(m => m.kind !== 'record');
	const shown = metrics.some(m => m.fail) ? metrics.filter(m => m.fail) : metrics;
	return shown.map(m =>
	{
		const first = result.firstVerdict.metrics.find(f => f.metric === m.metric);
		const series = (first && result.rerun ? `${first.values.join(' ')} / rerun ${m.values.join(' ')}` : m.values.join(' '));
		return `${m.metric}: ${series}` + (m.kind === 'size' ? ` (${Math.round(m.secondRate * 10) / 10}/it, max ${m.threshold})` : '');
	}).join('<br>');
}

async function main()
{
	const {values, positionals} = parseArgs({allowPositionals: true, options: {
		'php-log': {type: 'string'},
		'shutdown-log': {type: 'string'},
		json: {type: 'string'},
		summary: {type: 'string'},
		allowlist: {type: 'string'},
		expected: {type: 'string'},
	}});
	const rawFile = positionals[0];
	if (!rawFile) throw new Error('usage: report.mts <browser>.raw.json [--php-log file] [--shutdown-log file] [--json file] [--summary file]');
	const raw : RunResults = JSON.parse(readFileSync(rawFile, 'utf8'));
	const browser = raw.browser;
	const allowlist : AllowEntry[] = readJson(values.allowlist || join(HERE, 'allowlist.json'), {errors: []}).errors;
	const expected : ExpectedFailure[] = readJson(values.expected || join(HERE, 'expected-failures.json'), {failures: []}).failures;
	const base = rawFile.replace(/\.raw\.json$/, '');

	// every error of the run, with where it happened
	const errors : ReportedError[] = [];
	const add = (error : Omit<ReportedError, 'allowed'>) => errors.push({...error, allowed: allowedBy(error, browser, allowlist)});
	for (const error of raw.startupErrors) add({...error, where: 'startup'});
	for (const record of raw.scenarios) for (const error of record.errors) add({...error, where: record.name});
	const phpLog = values['php-log'] && existsSync(values['php-log']) ? readFileSync(values['php-log'], 'utf8') : undefined;
	const runStart = Date.parse(raw.startedAt), runEnd = Date.parse(raw.endedAt ?? new Date().toISOString());
	for (const php of phpLog ? parsePhpLog(phpLog) : [])
	{
		const t = Date.parse(php.time);
		if (t < runStart - 5_000 || t > runEnd + 5_000) continue;
		const record = raw.scenarios.find(r => t >= Date.parse(r.startedAt) && t <= Date.parse(r.endedAt));
		const first = raw.scenarios[0] ? Date.parse(raw.scenarios[0].startedAt) : runEnd;
		add({kind: 'php', message: php.message, time: php.time, where: record?.name ?? (t < first ? 'startup' : 'outside scenarios')});
	}
	// ci.sh passes only what the scan added to on-shutdown.log, so all of it belongs to the run
	const shutdownLog = values['shutdown-log'] && existsSync(values['shutdown-log']) ? readFileSync(values['shutdown-log'], 'utf8') : undefined;
	for (const php of shutdownLog ? parseShutdownLog(shutdownLog) : [])
	{
		add({kind: 'php', message: php.message, time: php.time, where: 'after a response (on-shutdown.log)'});
	}

	// scenario outcomes
	const outcomes = raw.scenarios.map(record =>
	{
		const failed = record.verdict === 'fail' || record.verdict === 'error';
		const expectedIndex = failed ? expectedBy(record, browser, expected) : undefined;
		const stillExpected = expected.findIndex(entry => entry.scenario === record.name && (!entry.browser || entry.browser === browser));
		return {record, failed, expectedIndex, unexpectedPass: !failed && record.verdict !== 'skipped' && stillExpected >= 0 ? stillExpected : undefined};
	});
	const newFailures = outcomes.filter(o => o.failed && o.expectedIndex === undefined);
	const newErrors = errors.filter(e => e.allowed === undefined);
	const dataChanged = raw.scenarios.filter(r => r.totalAfter !== undefined && r.totalBefore !== r.totalAfter);
	// temporary entries the run could have hit, but did not: only a complete run tells, with the PHP log for PHP's
	const gone = raw.fatal || raw.partial ? [] : allowlist.filter((entry, index) => entry.temporary &&
		(!entry.browser || entry.browser === browser) && (entry.kind !== 'php' || phpLog) &&
		!errors.some(e => e.allowed === index));
	const pass = !raw.fatal && !newFailures.length && !newErrors.length && !gone.length;

	const json = values.json || `${base}.json`;
	writeFileSync(json, JSON.stringify({...raw, pass, errors, phpLog: !!phpLog,
		outcomes: outcomes.map(o => ({scenario: o.record.name, verdict: o.record.verdict, expected: o.expectedIndex, unexpectedPass: o.unexpectedPass})),
		allowlist, expected}, null, '\t'));

	// Markdown summary
	const md : string[] = [];
	const status = (record : ScenarioRecord, expectedIndex? : number) => record.verdict === 'pass' ? 'pass' : record.verdict === 'skipped' ? 'n/a' :
		expectedIndex !== undefined ? `${record.verdict} (expected)` : `**${record.verdict.toUpperCase()}**`;
	md.push(`## Leak and error scan: ${browser} ${raw.version} ${pass ? 'passed' : '**FAILED**'}`, '');
	md.push(`Commit ${raw.commit}, ${raw.scenarios.filter(r => r.verdict !== 'skipped').length} scenarios run in ${seconds(raw.durationMs ?? 0)}` +
		`, PHP log ${phpLog ? 'checked' : '**not available**'}.`, '');
	if (raw.fatal) md.push('**The run broke off:**', '', '```', raw.fatal, '```', '');
	if (gone.length)
	{
		md.push('### Temporary allowlist entries to remove', '',
			'No error of this run matched them: what they were added for is gone. Remove them from allowlist.json.', '');
		for (const entry of gone) md.push(`- \`${short(entry.pattern, 120)}\`: ${entry.reason}`);
		md.push('');
	}
	const unreviewedAllow = allowlist.map((entry, index) => ({entry, index, hits: errors.filter(e => e.allowed === index).length})).filter(a => !a.entry.reviewed);
	const unreviewedExpected = expected.map((entry, index) => ({entry, index})).filter(e => !e.entry.reviewed);
	if (unreviewedAllow.length || unreviewedExpected.length)
	{
		md.push(`### Unreviewed entries: ${unreviewedAllow.length} allowlisted errors, ${unreviewedExpected.length} expected failures`, '',
			'Added without a developer\'s review: each hides a problem from the scan until it is looked at.', '');
		for (const {entry, hits} of unreviewedAllow) md.push(`- allowlist${entry.kind ? ` (${entry.kind})` : ''}: \`${short(entry.pattern, 120)}\`, ${hits} hits this run: ${entry.reason}`);
		// entries sharing a reason (one cause, several scenarios) are listed once
		const byReason = new Map<string, ExpectedFailure[]>();
		for (const {entry} of unreviewedExpected) byReason.set(entry.reason, [...(byReason.get(entry.reason) ?? []), entry]);
		for (const [reason, entries] of byReason)
		{
			md.push(`- expected failure: ${entries.map(entry => entry.scenario + (entry.browser ? ` (${entry.browser})` : '')).join(', ')}: ${reason}`);
		}
		md.push('');
	}
	if (newFailures.length || newErrors.length)
	{
		md.push('### New problems', '');
		for (const {record} of newFailures)
		{
			md.push(`- **${record.name}** ${record.verdict}: ${record.reason ? short(record.reason, 300) : ''}${numbers(record).replaceAll('<br>', '; ')}`);
		}
		const grouped = new Map<string, ReportedError[]>();
		for (const error of newErrors)
		{
			const key = `${error.kind}: ${short(error.message.replace(/\d+/g, 'N'), 160)}`;
			grouped.set(key, [...(grouped.get(key) ?? []), error]);
		}
		for (const [, list] of grouped)
		{
			const where = [...new Set(list.map(e => e.where))];
			md.push(`- ${list[0].kind} x${list.length} in ${where.slice(0, 4).join(', ')}${where.length > 4 ? ', ...' : ''}: \`${short(list[0].message)}\``);
		}
		md.push('');
	}
	md.push('### Scenarios', '', '| App | Scenario | Verdict | Numbers | Errors | Time |', '|---|---|---|---|---|---|');
	for (const {record, expectedIndex} of outcomes)
	{
		const own = errors.filter(e => e.where === record.name);
		const errorText = own.length ? `${own.filter(e => e.allowed === undefined).length} new, ${own.filter(e => e.allowed !== undefined).length} allowed` : '';
		md.push(`| ${record.app} | ${record.kind} | ${status(record, expectedIndex)} | ` +
			`${record.verdict === 'skipped' || record.verdict === 'error' ? short(record.reason ?? '', 160) : numbers(record)} | ${errorText} | ${seconds(record.durationMs)} |`);
	}
	md.push('');
	if (raw.notCovered.length)
	{
		md.push('### Not covered', '');
		for (const {app, reason} of raw.notCovered) md.push(`- ${app}: ${reason}`);
		md.push('');
	}
	const unexpected = outcomes.filter(o => o.unexpectedPass !== undefined);
	if (unexpected.length)
	{
		md.push('### Expected failures that passed', '', 'Remove their entries if they keep passing:', '');
		for (const {record} of unexpected) md.push(`- ${record.name}`);
		md.push('');
	}
	if (dataChanged.length)
	{
		md.push('### Scenarios that changed the list', '');
		for (const record of dataChanged) md.push(`- ${record.name}: ${record.totalBefore} rows before, ${record.totalAfter} after`);
		md.push('');
	}
	const unused = allowlist.map((entry, index) => ({entry, hits: errors.filter(e => e.allowed === index).length})).filter(a => !a.hits);
	if (unused.length)
	{
		md.push('### Allowlist entries without a hit in this run', '');
		for (const {entry} of unused) md.push(`- \`${short(entry.pattern, 120)}\`: ${entry.reason}`);
		md.push('');
	}
	const summary = values.summary || `${base}.md`;
	writeFileSync(summary, md.join('\n'));
	console.log(md.join('\n'));
	process.exitCode = pass ? 0 : 1;
}

await main();
