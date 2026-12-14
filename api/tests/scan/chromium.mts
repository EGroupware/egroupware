/**
 * Driver for Playwright's Chromium, measured through a DevTools protocol session
 *
 * Measurement: HeapProfiler.collectGarbage three times, then Memory.getDOMCounters (documents,
 * nodes, JS event listeners) and Runtime.getHeapUsage. The counters are those of the main page's
 * renderer process, which a popup opened by the page shares.
 *
 * Errors come from Playwright's events on the browser context, so popups are covered too:
 * console.error() and failed console.assert(), uncaught exceptions and unhandled rejections,
 * requests that failed and responses with a status of 400 or above. Chromium also logs every
 * failed request to the console ("Failed to load resource: ..."): those console messages are
 * dropped, as the request itself is reported.
 */
import {chromium} from 'playwright';
import type {Browser, BrowserContext, CDPSession, Page, Request} from 'playwright';
import {ALL_ERRORS, pollPage, sleep, unwrapResult, wrapForPage} from './driver.mts';
import type {Driver, DriverOptions, ErrorSupport, Measurement, PageFunction, ScanError, WaitOptions, WindowOption} from './driver.mts';

/**
 * init script for every page of the context: console methods get strings only
 *
 * The DevTools protocol keeps every object logged while a console listener is attached; logging a
 * string keeps nothing.
 */
function stringifyConsole()
{
	const toText = (arg : unknown) =>
	{
		if (arg === null || (typeof arg !== 'object' && typeof arg !== 'function')) return arg;
		try
		{
			if (arg instanceof Error) return String(arg) + (arg.stack ? '\n' + arg.stack : '');
			if (arg instanceof Node) return '<' + arg.nodeName.toLowerCase() + '>';
			return JSON.stringify(arg) ?? String(arg);
		}
		catch (e)
		{
			return String(arg);
		}
	};
	const methods = ['log', 'info', 'debug', 'warn', 'error', 'trace', 'dir', 'dirxml', 'table', 'group',
		'groupCollapsed', 'timeLog', 'count', 'countReset', 'time', 'timeEnd'];
	for (const method of methods)
	{
		const original = (console as any)[method];
		if (typeof original !== 'function') continue;
		(console as any)[method] = function(...args : unknown[]) { return original.apply(console, args.map(toText)); };
	}
	const assert = console.assert;
	console.assert = function(condition : unknown, ...args : unknown[]) { return assert.call(console, condition, ...args.map(toText)); };
}

export class ChromiumDriver implements Driver
{
	readonly browser = 'chromium';
	readonly version : string;
	readonly errorSupport : ErrorSupport = {...ALL_ERRORS};

	private browserInstance : Browser;
	private context : BrowserContext;
	private page : Page;
	private cdp : CDPSession;
	private errors : ScanError[] = [];
	/** open popups by handle; a closed one is removed, so no closed page is kept */
	private windows = new Map<string, Page>();
	private lastHandle = 0;
	private closed = false;

	private constructor(browser : Browser, context : BrowserContext, page : Page, cdp : CDPSession)
	{
		this.browserInstance = browser;
		this.context = context;
		this.page = page;
		this.cdp = cdp;
		this.version = browser.version();
	}

	static async launch(options : DriverOptions = {}) : Promise<ChromiumDriver>
	{
		const browser = await chromium.launch({headless: options.headless ?? !process.env.SCAN_HEADED});
		try
		{
			const context = await browser.newContext({viewport: {width: 1400, height: 900}});
			if (options.stringifyConsole ?? true) await context.addInitScript(stringifyConsole);
			const page = await context.newPage();
			const cdp = await context.newCDPSession(page);
			await cdp.send('HeapProfiler.enable');
			const driver = new ChromiumDriver(browser, context, page, cdp);
			driver.listen();
			return driver;
		}
		catch (e)
		{
			await browser.close();
			throw e;
		}
	}

	private listen()
	{
		const push = (kind : ScanError['kind'], message : string, url? : string) =>
		{
			if (this.errors.length < 10_000) this.errors.push({kind, message, url, time: new Date().toISOString()});
		};
		this.context.on('console', message =>
		{
			if (message.type() !== 'error' && message.type() !== 'assert') return;
			if (message.text().startsWith('Failed to load resource:')) return;
			const location = message.location();
			push('console', message.text(), location.url || message.page()?.url());
		});
		this.context.on('weberror', error =>
		{
			const e = error.error();
			push('pageerror', e.stack || e.message, error.page()?.url());
		});
		// Chromium ends every HEAD request it got a response for as net::ERR_ABORTED (DevTools' loadingFailed with
		// canceled: true, not loadingFinished), while the page's fetch() resolves normally.  Such a HEAD request is
		// not reported as failed: an error status of its response is reported by the response handler below.
		const answered = new WeakSet<Request>();
		this.context.on('requestfailed', request =>
		{
			if (request.method() === 'HEAD' && answered.has(request)) return;
			push('requestfailed', `${request.method()} ${request.url()} ${request.failure()?.errorText}`, request.url());
		});
		this.context.on('response', response =>
		{
			answered.add(response.request());
			if (response.status() >= 400)
			{
				push('http', `${response.request().method()} ${response.url()} ${response.status()} ${response.statusText()}`, response.url());
			}
		});
		this.context.on('page', page =>
		{
			if (page === this.page) return;
			const handle = 'popup-' + ++this.lastHandle;
			this.windows.set(handle, page);
			page.once('close', () => this.windows.delete(handle));
		});
	}

	private target(window? : string) : Page
	{
		if (!window) return this.page;
		const page = this.windows.get(window);
		if (!page) throw new Error(`window ${window} is not open`);
		return page;
	}

	async goto(url : string) : Promise<void>
	{
		await this.page.goto(url, {waitUntil: 'load'});
	}

	async evaluate<R = unknown, A = unknown>(fn : PageFunction<A, R>, arg? : A, options : WindowOption = {}) : Promise<R>
	{
		return unwrapResult<R>(await this.target(options.window).evaluate(wrapForPage(fn as PageFunction<unknown, unknown>, arg)), 'evaluate');
	}

	async click(selector : string, options : WindowOption = {}) : Promise<void>
	{
		await this.target(options.window).locator(selector).first().click();
	}

	waitFor<R = unknown, A = unknown>(fn : PageFunction<A, R>, arg? : A, options : WaitOptions = {}) : Promise<R>
	{
		return pollPage<R>(this, fn, arg, options);
	}

	async popups() : Promise<string[]>
	{
		return [...this.windows.keys()];
	}

	async openPopup(trigger : () => Promise<unknown>, options : {timeout? : number} = {}) : Promise<string>
	{
		const before = new Set(this.windows.keys());
		await trigger();
		const end = Date.now() + (options.timeout ?? 15_000);
		for (;;)
		{
			const opened = [...this.windows.keys()].find(handle => !before.has(handle));
			if (opened) return opened;
			if (Date.now() > end) throw new Error('openPopup: no new window opened');
			await sleep(100);
		}
	}

	async closePopup(handle : string, options : {via? : 'script' | 'driver', timeout? : number} = {}) : Promise<void>
	{
		const page = this.target(handle);
		if (options.via === 'driver')
		{
			await page.close();
		}
		else
		{
			await this.evaluate(() => { setTimeout(() => window.close(), 0); }, undefined, {window: handle});
		}
		const end = Date.now() + (options.timeout ?? 15_000);
		while (this.windows.has(handle))
		{
			if (Date.now() > end) throw new Error(`closePopup: window ${handle} still open`);
			await sleep(100);
		}
	}

	async measure() : Promise<Measurement>
	{
		for (let i = 0; i < 3; i++) await this.cdp.send('HeapProfiler.collectGarbage');
		const counters = await this.cdp.send('Memory.getDOMCounters');
		const heap = await this.cdp.send('Runtime.getHeapUsage');
		return {
			documents: counters.documents,
			nodes: counters.nodes,
			listeners: counters.jsEventListeners,
			heapKB: Math.round(heap.usedSize / 1024),
		};
	}

	async takeErrors() : Promise<ScanError[]>
	{
		return this.errors.splice(0);
	}

	async close() : Promise<void>
	{
		if (this.closed) return;
		this.closed = true;
		await this.browserInstance.close();
	}
}
