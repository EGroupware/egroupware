#!/usr/bin/env -S node --no-warnings
/**
 * Markdown summary of a mail end-to-end run, for the GitHub job summary
 *
 *     mail/tests/e2e/summary.mts test-results/mail-e2e.json >> "$GITHUB_STEP_SUMMARY"
 *
 * Reads Playwright's JSON report (playwright.config.ts writes it on CI) and lists the counts, then
 * how many tests did not run when the run stopped early (globalTimeout), and the failed and flaky
 * tests by sample: each distinct error once, with every protocol and test it
 * occurred in, so a sample that fails the same way across the whole matrix is one entry. Timeouts -
 * a test that ran out of time, or an action / wait that never finished - are marked "timeout:"; an
 * assertion that timed out with a wrong value is a wrong value, not a timeout.
 *
 * The workflow passes E2E_REPORT_URL (the uploaded HTML report) and E2E_LOG_URL (the job log) to
 * link them at the end.
 *
 * With --text it writes the same as plain text for the job log, starting with a link to the run's
 * page (E2E_RUN_URL), where the Markdown version is shown.
 */
import {existsSync, readFileSync} from 'node:fs';

interface PwError { message? : string }
interface Result { status : string; retry : number; errors? : PwError[] }
interface Test { projectName : string; status : 'expected' | 'unexpected' | 'flaky' | 'skipped'; results : Result[] }
interface Spec { title : string; tests : Test[] }
interface Suite { title : string; specs? : Spec[]; suites? : Suite[] }

interface Row
{
	sample : string;
	/** test title within the sample: "preview", "forwardasattach > reply", ... */
	test : string;
	project : string;
	status : Test['status'];
	/** skipped as the run stopped before it (globalTimeout) or during it: "interrupted" */
	notRun : boolean;
	timedOut : boolean;
	errors : string[];
}

const args = process.argv.slice(2);
const asText = args.includes('--text');
const file = args.find(a => a !== '--text');
if (!file || !existsSync(file))
{
	console.log('### Mail end-to-end functional testing\n\nNo test results: the run stopped before Playwright wrote its report, see the log.');
	process.exit(0);
}
const report = JSON.parse(readFileSync(file, 'utf-8'));

const plain = (text : string) => text.replace(/\x1b\[[0-9;]*m/g, '');
const escape = (text : string) => text.replace(/[<>&]/g, c => ({'<': '&lt;', '>': '&gt;', '&': '&amp;'}[c]!));

/** an error's first lines (assertion, expected, received), without stack and code frame, comparable across tests */
function normalise(message : string) : string
{
	return plain(message).split('\n')
		.filter(l => l.trim() && !/^\s+at /.test(l) && !/^\s*>?\s*\d+ \|/.test(l) && !/^\s*\|/.test(l))
		.slice(0, 12).join('\n')
		// the tag each test adds to the subject of what it sends
		.replace(/\[e2e [0-9a-f]+\]/g, '[e2e …]')
		.slice(0, 1500);
}

/** a hang: the test ran out of time, or an action / wait never finished (no expected / received) */
const isTimeout = (error : string) => /Test timeout of \d+ms exceeded|Timeout \d+ms exceeded/.test(error) && !/Expected/.test(error);

const rows : Row[] = [];
const walk = (suite : Suite, path : string[]) =>
{
	for (const spec of suite.specs ?? [])
	{
		for (const test of spec.tests)
		{
			const timedOut = test.results.some(r => r.status === 'timedOut');
			let errors = test.results.flatMap(r => (r.errors ?? []).map(e => normalise(e.message ?? '')));
			// once a test ran out of time, "page closed" is only the consequence
			if (timedOut) errors = errors.filter(e => !/has been closed/.test(e));
			rows.push({sample: path[0] ?? spec.title, test: path.length ? [...path.slice(1), spec.title].join(' › ') : '',
				project: test.projectName, status: test.status,
				notRun: test.status === 'skipped' && test.results.every(r => r.status === 'interrupted'), timedOut: timedOut || errors.some(isTimeout), errors});
		}
	}
	(suite.suites ?? []).forEach(s => walk(s, [...path, s.title].filter(t => t && !t.endsWith('.spec.ts'))));
};
(report.suites ?? []).forEach((s : Suite) => walk(s, []));

const count = (status : string) => rows.filter(r => r.status === status).length;
const timedOut = rows.filter(r => r.status === 'unexpected' && r.timedOut).length;
const notRun = rows.filter(r => r.notRun).length;
/** one line per failed or flaky sample, for the end of the text version */
const overview : string[] = [];
const lines = [
	'### Mail end-to-end functional testing',
	'',
	`**${count('expected')} passed**, **${count('unexpected')} failed**${timedOut ? ` (${timedOut} timed out)` : ''}, ` +
		`${count('flaky')} flaky, ${count('skipped') - notRun} skipped${notRun ? `, **${notRun} not run**` : ''}` +
		` (known failures listed in a sample's "knownFailures" count as passed)`,
	'',
];
if (notRun)
{
	lines.push(`**The run stopped before its end**: it ran out of the time the job had left (or was interrupted), ${notRun} tests did not run.`, '');
}
// errors outside any test: a broken config, a crashed worker, "No tests found"
if (report.errors?.length)
{
	lines.push('#### Errors outside the tests', '', '```', ...report.errors.map((e : PwError) => normalise(e.message ?? '')), '```', '');
}

/** "jmap: preview, popup · imap: preview" */
function cells(list : Row[]) : string
{
	const projects = [...new Set(list.map(r => r.project))];
	return projects.map(p => `${p}: ${[...new Set(list.filter(r => r.project === p).map(r => r.test))].join(', ')}`).join(' · ');
}

for (const [status, heading] of [['unexpected', 'Failed'], ['flaky', 'Flaky (passed on retry)']] as const)
{
	const failed = rows.filter(r => r.status === status);
	if (!failed.length) continue;
	lines.push(`#### ${heading}`, '');
	overview.push(`${heading}:`);
	for (const sample of [...new Set(failed.map(r => r.sample))])
	{
		const tests = failed.filter(r => r.sample === sample);
		// each distinct error once, with every test it occurred in
		const byError = new Map<string, Row[]>();
		for (const row of tests)
		{
			for (const error of new Set(row.errors.length ? row.errors : [row.timedOut ? 'Test timeout' : 'failed without an error message']))
			{
				byError.set(error, [...byError.get(error) ?? [], row]);
			}
		}
		const sampleTimeouts = tests.filter(r => r.timedOut).length;
		overview.push(`  ${sample}: ${tests.length} test${tests.length > 1 ? 's' : ''}${sampleTimeouts ? ` (${sampleTimeouts} timed out)` : ''}` +
			`, ${byError.size} error${byError.size > 1 ? 's' : ''} - ${cells(tests)}`);
		lines.push(`<details><summary><b>${escape(sample)}</b>: ${tests.length} test${tests.length > 1 ? 's' : ''}` +
			`${sampleTimeouts ? ` (${sampleTimeouts} timed out)` : ''}, ${byError.size} different error${byError.size > 1 ? 's' : ''}` +
			` - ${escape(cells(tests))}</summary>`, '');
		for (const [error, where] of byError)
		{
			const [first, ...rest] = error.split('\n');
			lines.push(`${isTimeout(error) ? 'timeout: ' : ''}**${escape(first.replace(/^(\w*Error): /, ''))}** - ${escape(cells(where))}`, '');
			if (rest.length) lines.push('```', ...rest, '```', '');
		}
		lines.push('</details>', '');
	}
}
// links the workflow passes in: the uploaded report (only uploaded when something failed) and the log
const reportUrl = process.env.E2E_REPORT_URL, logUrl = process.env.E2E_LOG_URL;
if (count('unexpected') || count('flaky') || notRun || report.errors?.length)
{
	lines.push(reportUrl ?
		`**[Download the report](${reportUrl})** with screenshots and a trace per failed test: unzip it, then \`npx playwright show-report <folder>\`.` :
		'Screenshots and traces: the `mail-e2e-report-…` artifact of this job (unzip, then `npx playwright show-report <folder>`).');
}
if (logUrl && !asText) lines.push('', `[Job log](${logUrl}), with the PHP errors of the run under "Container logs".`);
console.log(asText ? toText(lines) + overviewText() : lines.join('\n'));

/**
 * the text version's end: the job log opens scrolled to the end of the failed step, so the counts,
 * a line per failed sample and the links go there, below the details
 */
function overviewText() : string
{
	if (!overview.length && !notRun && !report.errors?.length) return '';
	return ['', '', '=== Overview (details above) ===', lines[2].replace(/\*\*/g, ''),
		...(notRun ? [lines[4].replace(/\*\*/g, '')] : []), ...overview,
		...(report.errors?.length ? ['Errors outside the tests: see above'] : []),
		...(process.env.E2E_RUN_URL ? [`Rendered summary: ${process.env.E2E_RUN_URL}`] : []),
		...(reportUrl ? [`Report with screenshots and traces: ${reportUrl}`] : []),
	].join('\n');
}

/** the Markdown above as plain text: no HTML, emphasis or headings, links as "text: url", code indented */
function toText(markdown : string[]) : string
{
	const text : string[] = [];
	if (process.env.E2E_RUN_URL) text.push(`The same, rendered: ${process.env.E2E_RUN_URL}`, '');
	let code = false;
	for (const line of markdown)
	{
		if (line.startsWith('```')) { code = !code; continue; }
		if (code) { text.push('    ' + line); continue; }
		text.push(line
			.replace(/<\/?(details|summary|b)>/g, '')
			.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1: $2')
			.replace(/\*\*/g, '')
			.replace(/^#+ /, '')
			.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
	}
	return text.join('\n').replace(/\n{3,}/g, '\n\n');
}
