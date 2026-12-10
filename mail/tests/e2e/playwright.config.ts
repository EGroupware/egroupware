/**
 * Playwright config for the mail end-to-end tests
 *
 * Runs inside the browser container of the test instance (doc/docker/ci/docker-compose.browser.yml), started by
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
		// EGroupware runs on https, the test stack on plain http: browsers offer some APIs only to a
		// secure origin (eg. crypto.randomUUID() for an inline image's Content-ID), so that the tests
		// run the same code as users do, treat the test stack as one. Only the full Chromium honours
		// this switch, not Playwright's default headless shell: see the projects' channel.
		launchOptions: {args: [`--unsafely-treat-insecure-origin-as-secure=${new URL(baseURL).origin}`]},
	},
	projects: ['jmap', 'imap'].map(protocol => ({
		name: protocol,
		// full Chromium in headless mode, see launchOptions
		use: {...devices['Desktop Chrome'], channel: 'chromium', viewport: {width: 1400, height: 900}, protocol},
	})),
});
