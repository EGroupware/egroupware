/**
 * Browser driver interface of the leak and error scan
 *
 * A scenario is written once against this interface and runs in both browsers:
 *
 *  - Chromium through Playwright, measured through a DevTools protocol session (chromium.mts)
 *  - stock Firefox through Marionette, measured with Firefox's own memory reporter (firefox.mts)
 *
 * Everything that crosses into the page is JSON: the argument of evaluate() is serialised, the
 * page's result is JSON.stringify()ed in the page and parsed here. That way the harness never holds
 * a reference to a window, element or other page object, which would keep it alive and fake a leak.
 * Windows are named by string handles for the same reason.
 *
 *     const d = await launch('firefox');
 *     try
 *     {
 *         await d.goto('http://nginx/egroupware/');
 *         await d.evaluate(() => app.addressbook.nm.refresh());
 *         const popup = await d.openPopup(() => d.click('et2-button#add'));
 *         await d.waitFor(() => document.readyState === 'complete', undefined, {window: popup});
 *         await d.closePopup(popup);
 *         console.log(await d.measure(), await d.takeErrors());
 *     }
 *     finally
 *     {
 *         await d.close();
 *     }
 */

export type BrowserName = 'firefox' | 'chromium';

/**
 * Memory figures after forced garbage collection, by metric name
 *
 * Firefox (only windows whose URL contains the host needle):
 *  - orphanKB: DOM nodes out of the document but still referenced, in the open windows
 *  - domKB: DOM nodes in the documents of the open windows (shadow trees and iframes included):
 *    the attached DOM, in bytes, as Firefox has no node count; one node is 128 to 144 bytes
 *  - detachedWindows: closed windows that are still alive
 *  - detachedKB: size of those
 *  - activeKB: size of the open windows
 *
 * Chromium (the renderer process of the main page, which popups opened by it share):
 *  - documents: live documents, including closed but retained ones
 *  - nodes: live DOM nodes, attached or not (so it covers both orphanKB and domKB of Firefox)
 *  - listeners: JS event listeners
 *  - heapKB: used JS heap
 */
export type Measurement = Record<string, number>;

/** something the browser or the server reported while a scenario ran */
export interface ScanError
{
	/**
	 * console: console.error() in a page
	 * pageerror: uncaught exception or unhandled promise rejection
	 * http: a response with status 400 or above
	 * requestfailed: a request that got no response (refused, aborted, DNS, ...)
	 */
	kind : 'console' | 'pageerror' | 'http' | 'requestfailed';
	message : string;
	/** the page, script or request URL, where the browser tells */
	url? : string;
	/** when it was collected, ISO 8601 */
	time : string;
}

/** which error kinds a driver collects: an error of a kind not collected is never reported */
export type ErrorSupport = Record<ScanError['kind'], boolean>;

/** a function run in the page with one JSON argument, or the source of an expression (see evaluate()) */
export type PageFunction<A, R> = ((arg : A) => R | Promise<R>) | string;

export interface WindowOption
{
	/** window handle from openPopup() / popups(), default the main window */
	window? : string;
}

export interface WaitOptions extends WindowOption
{
	/** ms, default 30000 */
	timeout? : number;
	/** ms between two tries, default 250 */
	interval? : number;
}

export interface Driver
{
	readonly browser : BrowserName;
	/** browser version, eg. "161.0.1" */
	readonly version : string;
	/** what takeErrors() can report in this browser */
	readonly errorSupport : ErrorSupport;

	/**
	 * load a URL in the main window and wait for its load event
	 *
	 * The first goto() also sets the host needle (host and port of the URL), unless the driver was
	 * given one: Firefox's measurement only counts windows whose URL contains it.
	 */
	goto(url : string) : Promise<void>;

	/**
	 * run code in a window and return its JSON result
	 *
	 * fn is a function, called with arg, or a string, evaluated as an expression: if that gives a
	 * function, it is called with arg. A returned promise is waited for. The result is passed through
	 * JSON, so return plain data, never a DOM node or window; undefined comes back as undefined.
	 * A function is sent as its source: it can not use variables of the calling Node script, pass
	 * them in arg.
	 */
	evaluate<R = unknown, A = unknown>(fn : PageFunction<A, R>, arg? : A, options? : WindowOption) : Promise<R>;

	/**
	 * click the first element matching a CSS selector, with real (trusted) input events
	 *
	 * Use plain CSS matching in the light DOM: Firefox does not look into shadow roots. For anything
	 * else use evaluate().
	 */
	click(selector : string, options? : WindowOption) : Promise<void>;

	/** evaluate fn until it returns something truthy, and return that; throws after the timeout */
	waitFor<R = unknown, A = unknown>(fn : PageFunction<A, R>, arg? : A, options? : WaitOptions) : Promise<R>;

	/** handles of the open windows other than the main window */
	popups() : Promise<string[]>;

	/**
	 * run what opens a popup (eg. a click) and return the handle of the window it opened
	 *
	 * Throws if no new window shows up within the timeout (ms, default 15000).
	 */
	openPopup(trigger : () => Promise<unknown>, options? : {timeout? : number}) : Promise<string>;

	/**
	 * close a popup and wait until it is gone
	 *
	 * By default the popup closes itself (window.close() in it), as when a user clicks its close
	 * button, so its own unload handling runs. via: 'driver' closes it from outside instead.
	 */
	closePopup(handle : string, options? : {via? : 'script' | 'driver', timeout? : number}) : Promise<void>;

	/**
	 * force garbage collection and return the browser's memory figures (see Measurement)
	 *
	 * Firefox needs 3.5 to 10 s for it (more with more memory in use), Chromium well under one.
	 */
	measure() : Promise<Measurement>;

	/** the errors collected since the last call, see errorSupport */
	takeErrors() : Promise<ScanError[]>;

	/** quit the browser and remove what the driver created (profile); safe to call twice */
	close() : Promise<void>;
}

export interface DriverOptions
{
	/** default true; env SCAN_HEADED=1 shows the browser */
	headless? : boolean;
	/**
	 * only count Firefox windows whose URL contains this, eg. "nginx" or "localhost:8080",
	 * default: host and port of the first goto()
	 */
	hostNeedle? : string;
	/**
	 * Chromium: pass only strings to the page's console (default true)
	 *
	 * With a console listener attached, the DevTools protocol keeps every object a page logs
	 * alive, which looks exactly like a leak. Each console method is wrapped to turn its arguments
	 * into strings (an Error into its stack) before logging them. Firefox keeps no logged objects
	 * without its developer tools open, so it needs nothing.
	 */
	stringifyConsole? : boolean;
	/** Firefox: binary, default env SCAN_FIREFOX_BIN or "firefox" */
	firefoxBinary? : string;
	/**
	 * Firefox: profile directory, created by the driver and removed by close(), so it must not
	 * exist. Default env SCAN_FIREFOX_PROFILE, else a new directory under ~/snap/firefox/common/
	 * if that exists (a snap Firefox can only read there), else under the system's temp directory.
	 */
	firefoxProfile? : string;
	/** Firefox: Marionette port, default env SCAN_MARIONETTE_PORT or 2840; must be free */
	marionettePort? : number;
}

/** start a browser and return its driver */
export async function launch(browser : BrowserName, options : DriverOptions = {}) : Promise<Driver>
{
	if (browser === 'firefox')
	{
		return (await import('./firefox.mts')).FirefoxDriver.launch(options);
	}
	return (await import('./chromium.mts')).ChromiumDriver.launch(options);
}

/**
 * page-side source running fn with arg and resolving to {value: <JSON>} or {error: <message>}
 *
 * Both drivers send this expression to the page; it never rejects, so a page error comes back as
 * data and is thrown here by unwrapResult().
 */
export function wrapForPage(fn : PageFunction<unknown, unknown>, arg : unknown) : string
{
	const source = typeof fn === 'function' ? fn.toString() : fn;
	const argJson = JSON.stringify(arg === undefined ? null : arg);
	return `(async() => {
		try
		{
			let value = (${source}\n);
			if (typeof value === 'function') value = value(JSON.parse(${JSON.stringify(argJson)}));
			value = await value;
			return {value: value === undefined ? undefined : JSON.stringify(value)};
		}
		catch (e)
		{
			return {error: String(e && e.stack ? (String(e.message || e) + '\\n' + e.stack) : e)};
		}
	})()`;
}

/** the value of a wrapForPage() result, or throw the page's error */
export function unwrapResult<R>(result : {value? : string, error? : string} | null | undefined, what : string) : R
{
	if (!result) throw new Error(`${what}: no result from the page`);
	if (result.error !== undefined) throw new Error(`${what} failed in the page: ${result.error}`);
	return result.value === undefined ? undefined as R : JSON.parse(result.value);
}

export function sleep(ms : number) : Promise<void>
{
	return new Promise(resolve => setTimeout(resolve, ms));
}

/** waitFor() on top of evaluate(), the same for both drivers */
export async function pollPage<R>(driver : Driver, fn : PageFunction<any, R>, arg : unknown, options : WaitOptions = {}) : Promise<R>
{
	const timeout = options.timeout ?? 30_000;
	const end = Date.now() + timeout;
	let lastError : unknown;
	for (;;)
	{
		try
		{
			const value = await driver.evaluate(fn, arg, {window: options.window});
			if (value) return value;
			lastError = undefined;
		}
		catch (e)
		{
			// eg. the page is just navigating: try again
			lastError = e;
		}
		if (Date.now() > end)
		{
			throw new Error(`waitFor: still false after ${timeout} ms: ${typeof fn === 'string' ? fn : fn.toString()}` +
				(lastError ? ` (last error: ${(lastError as Error).message})` : ''));
		}
		await sleep(options.interval ?? 250);
	}
}

/** the error kinds Chromium's driver collects, see chromium.mts and firefox.mts */
export const ALL_ERRORS : ErrorSupport = {console: true, pageerror: true, http: true, requestfailed: true};
