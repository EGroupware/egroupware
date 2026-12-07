/**
 * Playwright config for the mail end-to-end tests
 *
 * Runs inside the playwright container of doc/docker/docker-compose.mail-e2e.yml, started by
 * mail/tests/e2e/ci.sh test, where EGroupware is http://nginx/egroupware/.
 *
 * One project per mail protocol: each logs in as its own test user, whose only mail account
 * reads the shared Stalwart mailbox via JMAP or via plain IMAP.
 */
import {defineConfig, devices} from 'playwright/test';

const baseURL = process.env.E2E_BASE_URL || 'http://nginx/egroupware/';

export default defineConfig({
	testDir: '.',
	testMatch: '*.spec.ts',
	outputDir: '../../../test-results/mail-e2e',
	// one EGroupware and one mail server: more workers mostly wait on each other
	workers: 3,
	fullyParallel: true,
	retries: process.env.CI ? 1 : 0,
	timeout: 60_000,
	// the whole run, in ms (0: no limit): the workflow sets it to what its job has left, so a run that
	// would be cancelled stops by itself first and still writes its reports
	globalTimeout: Number(process.env.E2E_GLOBAL_TIMEOUT) || 0,
	expect: {timeout: 15_000},
	reporter: process.env.CI ?
		[['list'], ['github'], ['html', {outputFolder: '../../../test-results/mail-e2e-report', open: 'never'}],
			// for the job summary, see summary.mts
			['json', {outputFile: '../../../test-results/mail-e2e.json'}]] :
		[['list']],
	use: {
		baseURL,
		viewport: {width: 1400, height: 900},
		// one trace per failed test (not again for its retry), DOM snapshots without the screenshot
		// filmstrip: a failed run uploads them, and they add up quickly
		trace: {mode: 'retain-on-first-failure', screenshots: false, snapshots: true, sources: true},
		screenshot: 'only-on-failure',
		acceptDownloads: true,
	},
	projects: ['jmap', 'imap'].map(protocol => ({
		name: protocol,
		use: {...devices['Desktop Chrome'], viewport: {width: 1400, height: 900}, protocol},
	})),
});
