/**
 * Driver for stock Firefox, driven and measured over Marionette
 *
 * Firefox is started with its own new profile and Marionette on a port of its own:
 *
 *     firefox --marionette --headless --new-instance --no-remote --profile <dir>
 *
 * with MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1 in its environment, which allows scripts in the privileged
 * "chrome" context. That context is used to force garbage collection and read the memory reporter
 * (the numbers about:memory shows), and to collect errors (see errorSupport below).
 *
 * The driver refuses a Marionette port that is already in use and checks the profile of the
 * Firefox it connected to, so it can never drive or measure another Firefox running on the same
 * machine. close() kills the browser's whole process group and removes the profile; so does the
 * exit of the Node process, if close() was not reached.
 *
 * Playwright's own Firefox build can not be used: it opens no Marionette port.
 */
import {spawn} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';
import {existsSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {connectMarionette} from './marionette.mts';
import type {MarionetteClient} from './marionette.mts';
import {pollPage, sleep, unwrapResult, wrapForPage} from './driver.mts';
import type {Driver, DriverOptions, ErrorSupport, Measurement, PageFunction, ScanError, WaitOptions, WindowOption} from './driver.mts';

/** Firefox processes started and not yet closed, killed when Node exits */
const running = new Map<number, string>();
let exitHandler = false;

function killOnExit(pid : number, profile : string)
{
	running.set(pid, profile);
	if (exitHandler) return;
	exitHandler = true;
	process.on('exit', () =>
	{
		for (const [pid, profile] of running)
		{
			try { process.kill(-pid, 'SIGKILL'); } catch (e) { /* already gone */ }
			try { rmSync(profile, {recursive: true, force: true}); } catch (e) { /* best effort */ }
		}
	});
	// without a handler, a signal ends Node without running the exit handlers
	for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
	{
		if (!process.listenerCount(signal)) process.once(signal, () => process.exit(128 + (signal === 'SIGINT' ? 2 : signal === 'SIGTERM' ? 15 : 1)));
	}
}

function portInUse(port : number) : Promise<boolean>
{
	return new Promise(resolve =>
	{
		const server = net.createServer();
		server.once('error', () => resolve(true));
		server.listen(port, '127.0.0.1', () => server.close(() => resolve(false)));
	});
}

/**
 * privileged script collecting errors into Services.__egwScan.errors
 *
 * - script errors (uncaught exceptions, unhandled rejections, other non-warning errors of web
 *   content): content processes forward them to the console service of the parent process
 * - console.error() and failed console.assert(): only seen in the content process that logged
 *   them, so a process script loaded into every content process forwards them, as strings
 * - requests: every HTTP channel ends in the parent process; those of a tab or popup (they have a
 *   browsing context, the browser's own background requests do not) are checked for a network
 *   error or a status of 400 or above. A redirect is no error: its channel ends with
 *   NS_BINDING_REDIRECTED and the request continues in a new channel.
 */
const COLLECT_ERRORS = `
	if (Services.__egwScan) return true;
	const scan = Services.__egwScan = {errors: []};
	const privileged = url => /^(chrome|resource|moz-extension|jar|about):/.test(url || '');
	const push = (kind, message, url) =>
	{
		if (scan.errors.length < 10000) scan.errors.push({kind, message, url: url || undefined, time: new Date().toISOString()});
	};
	scan.consoleListener = {observe(message)
	{
		if (!(message instanceof Ci.nsIScriptError) || message.isFromChromeContext) return;
		if (message.flags & (Ci.nsIScriptError.warningFlag | Ci.nsIScriptError.infoFlag)) return;
		if (privileged(message.sourceName)) return;
		const where = message.sourceName ? ' (' + message.sourceName + ':' + message.lineNumber + ')' : '';
		push('pageerror', (message.category === 'content javascript' ? '' : message.category + ': ') + message.errorMessage + where, message.sourceName);
	}};
	Services.console.registerListener(scan.consoleListener);
	Services.ppmm.addMessageListener('egw-scan:console', message =>
	{
		if (!privileged(message.data.url)) push('console', message.data.message, message.data.url);
	});
	Services.ppmm.loadProcessScript('data:,' + encodeURIComponent(\`
		Cc['@mozilla.org/consoleAPI-storage;1'].getService(Ci.nsIConsoleAPIStorage).addLogEventListener(event =>
		{
			event = event.wrappedJSObject || event;
			if (event.level !== 'error' && event.level !== 'assert') return;
			const text = (event.arguments || []).map(arg =>
			{
				try { return typeof arg === 'string' ? arg : String(arg) + (arg && arg.stack ? '\\\\n' + arg.stack : ''); }
				catch (e) { return '?'; }
			}).join(' ');
			Services.cpmm.sendAsyncMessage('egw-scan:console', {message: (event.level === 'assert' ? 'Assertion failed: ' : '') + text, url: event.filename});
		}, Services.scriptSecurityManager.getSystemPrincipal());
	\`), true);
	scan.httpObserver = {observe(subject)
	{
		let channel;
		try { channel = subject.QueryInterface(Ci.nsIHttpChannel); } catch (e) { return; }
		const url = channel.URI.spec;
		if (!channel.loadInfo || !channel.loadInfo.browsingContextID || privileged(url)) return;
		// a redirect ends the first channel with NS_BINDING_REDIRECTED: the request goes on in a new one
		if (!Components.isSuccessCode(channel.status) && channel.status !== Cr.NS_BINDING_REDIRECTED)
		{
			const name = Object.keys(Cr).find(key => Cr[key] === channel.status) || '0x' + channel.status.toString(16);
			push('requestfailed', channel.requestMethod + ' ' + url + ' ' + name, url);
			return;
		}
		let status = 0;
		try { status = channel.responseStatus; } catch (e) { return; }
		if (status >= 400) push('http', channel.requestMethod + ' ' + url + ' ' + status + ' ' + channel.responseStatusText, url);
	}};
	Services.obs.addObserver(scan.httpObserver, 'http-on-stop-request');
	return true;
`;

/** force GC and cycle collection in every process, twice: what about:memory's "Minimize memory usage" does */
const MINIMIZE = `
	const done = arguments[arguments.length - 1];
	const manager = Cc['@mozilla.org/memory-reporter-manager;1'].getService(Ci.nsIMemoryReporterManager);
	Services.obs.notifyObservers(null, 'child-mmu-request');
	manager.minimizeMemoryUsage(() => done(true));
`;

/** the memory reports of windows whose path contains arguments[0], as [process, path, bytes] */
const WINDOW_REPORTS = `
	const [needle, done] = arguments;
	const rows = [];
	const manager = Cc['@mozilla.org/memory-reporter-manager;1'].getService(Ci.nsIMemoryReporterManager);
	manager.getReports((process, path, kind, units, amount) =>
	{
		if (path.startsWith('explicit/window-objects/') && path.includes(needle)) rows.push([process, path, amount]);
	}, null, () => done(rows), null, false);
`;

/** report paths of the nodes in a window's document, see summariseReports() */
const ATTACHED_NODES = /\/dom\/(element|text|cdata|comment)-nodes$/;

/**
 * Turn Firefox's window memory reports into a Measurement
 *
 * Paths look like explicit/window-objects/top(<url>, id=N)/active/window(<url>)/dom/orphan-nodes
 * or explicit/window-objects/top(none)/detached/window(<url>)/..., with "/" in URLs written as "\".
 * Two windows with the same URL report the same paths, each once: the number of detached windows of
 * a URL is how often its most frequent path occurs (per process, as the same URL in two processes
 * are two windows).
 *
 * domKB sums the open windows' dom/element-nodes, dom/text-nodes, dom/cdata-nodes and
 * dom/comment-nodes: the bytes of the nodes in their documents, open and closed shadow trees and
 * iframes included. Nodes out of the document are in dom/orphan-nodes instead, so this is the size
 * of the attached DOM. It is exact to the byte and does not move without a DOM change: in Firefox
 * 161 an empty comment node is 128 bytes, an element without attributes 144, a text node 128 with
 * one character, 144 with ten and 240 with a hundred.
 */
export function summariseReports(rows : [string, string, number][]) : Measurement
{
	let orphan = 0, active = 0, detached = 0, dom = 0;
	const occurrences = new Map<string, Map<string, number>>();
	for (const [process, path, amount] of rows)
	{
		const window = path.match(/\/detached\/(window\(.*?\))\//);
		if (window)
		{
			detached += amount;
			const key = process + '|' + window[1];
			const paths = occurrences.get(key) ?? new Map<string, number>();
			paths.set(path, (paths.get(path) ?? 0) + 1);
			occurrences.set(key, paths);
			continue;
		}
		active += amount;
		if (path.endsWith('/dom/orphan-nodes')) orphan += amount;
		else if (ATTACHED_NODES.test(path)) dom += amount;
	}
	let windows = 0;
	for (const paths of occurrences.values()) windows += Math.max(...paths.values());
	return {
		orphanKB: Math.round(orphan / 1024),
		domKB: Math.round(dom / 1024),
		detachedWindows: windows,
		detachedKB: Math.round(detached / 1024),
		activeKB: Math.round(active / 1024),
	};
}

export class FirefoxDriver implements Driver
{
	readonly browser = 'firefox';
	readonly version : string;
	/**
	 * Everything is collected but failed requests carry Firefox's error name (NS_ERROR_...), not
	 * Chromium's (net::ERR_...), and console.error() arguments arrive as strings.
	 */
	readonly errorSupport : ErrorSupport = {console: true, pageerror: true, http: true, requestfailed: true};

	private marionette : MarionetteClient;
	private child : ChildProcess;
	private profile : string;
	private needle? : string;
	private mainWindow : string;
	private currentWindow : string;
	/** Marionette has one current window and context: run one operation at a time */
	private queue : Promise<unknown> = Promise.resolve();
	private closed = false;

	private constructor(marionette : MarionetteClient, child : ChildProcess, profile : string, version : string,
		mainWindow : string, needle? : string)
	{
		this.marionette = marionette;
		this.child = child;
		this.profile = profile;
		this.version = version;
		this.mainWindow = this.currentWindow = mainWindow;
		this.needle = needle;
	}

	static async launch(options : DriverOptions = {}) : Promise<FirefoxDriver>
	{
		const binary = options.firefoxBinary || process.env.SCAN_FIREFOX_BIN || 'firefox';
		const port = options.marionettePort || Number(process.env.SCAN_MARIONETTE_PORT) || 2840;
		const snapDir = join(process.env.HOME || tmpdir(), 'snap/firefox/common');
		const profile = resolve(options.firefoxProfile || process.env.SCAN_FIREFOX_PROFILE ||
			join(existsSync(snapDir) ? snapDir : tmpdir(), `egw-scan-${process.pid}-${port}`));
		const headless = options.headless ?? !process.env.SCAN_HEADED;

		if (await portInUse(port))
		{
			throw new Error(`Marionette port ${port} is in use, probably by another Firefox: choose another (SCAN_MARIONETTE_PORT)`);
		}
		if (existsSync(profile))
		{
			throw new Error(`Firefox profile ${profile} exists: the driver creates and removes its own, give a new path`);
		}
		mkdirSync(profile, {recursive: true});
		writeFileSync(join(profile, 'user.js'), [
			['marionette.port', port],
			// popups opened by scripts, not only by clicks
			['dom.disable_open_during_load', false],
			['browser.shell.checkDefaultBrowser', false],
			['browser.startup.page', 0],
			['datareporting.policy.dataSubmissionEnabled', false],
			['toolkit.telemetry.reportingpolicy.firstRun', false],
			['browser.sessionstore.resume_from_crash', false],
		].map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});\n`).join(''));

		const child = spawn(binary, ['--marionette', '--new-instance', '--no-remote', '--profile', profile,
			...(headless ? ['--headless'] : [])], {
			env: {...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1'},
			stdio: ['ignore', 'ignore', 'pipe'],
			// own process group: close() kills content processes and wrappers too
			detached: true,
		});
		let stderr = '';
		child.stderr!.on('data', data => stderr = (stderr + data).slice(-4000));
		const exited = new Promise<never>((_, reject) => child.once('exit', code =>
			reject(new Error(`Firefox (${binary}) exited with ${code} before Marionette answered:\n${stderr}`))));
		const spawned = new Promise<void>((resolve, reject) =>
		{
			child.once('spawn', resolve);
			child.once('error', reject);
		});
		try
		{
			await spawned;
		}
		catch (e)
		{
			rmSync(profile, {recursive: true, force: true});
			throw new Error(`can not start Firefox (${binary}): ${(e as Error).message}`);
		}
		killOnExit(child.pid!, profile);

		let marionette : MarionetteClient | undefined;
		try
		{
			marionette = await Promise.race([connectMarionette(port, 90_000), exited]);
			const session = await marionette.send('WebDriver:NewSession', {capabilities: {alwaysMatch: {
				timeouts: {script: 300_000, pageLoad: 120_000, implicit: 0},
			}}});
			const capabilities = session.capabilities;
			if (resolve(capabilities['moz:profile'] || '') !== profile)
			{
				throw new Error(`Marionette on port ${port} belongs to a Firefox with profile ${capabilities['moz:profile']}, not ours`);
			}
			// Marionette ignores the timeouts of the new-session capabilities (scripts still time out after 30 s)
			await marionette.send('WebDriver:SetTimeouts', {script: 300_000, pageLoad: 120_000, implicit: 0});
			const main = (await marionette.send('WebDriver:GetWindowHandle')).value;
			const driver = new FirefoxDriver(marionette, child, profile, capabilities.browserVersion, main, options.hostNeedle);
			await marionette.setContext('chrome');
			await marionette.execute(COLLECT_ERRORS);
			await marionette.setContext('content');
			return driver;
		}
		catch (e)
		{
			marionette?.close();
			await FirefoxDriver.kill(child, profile);
			throw e;
		}
	}

	private static async kill(child : ChildProcess, profile : string)
	{
		const gone = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() :
			new Promise<void>(resolve => child.once('exit', () => resolve()));
		try { process.kill(-child.pid!, 'SIGTERM'); } catch (e) { /* already gone */ }
		if (await Promise.race([gone.then(() => true), sleep(5_000).then(() => false)]) === false)
		{
			try { process.kill(-child.pid!, 'SIGKILL'); } catch (e) { /* already gone */ }
			await Promise.race([gone, sleep(2_000)]);
		}
		// content processes may still be writing for a moment
		for (let i = 0; i < 5; i++)
		{
			try
			{
				rmSync(profile, {recursive: true, force: true});
				break;
			}
			catch (e)
			{
				await sleep(500);
			}
		}
		running.delete(child.pid!);
	}

	/** run operations one after the other, as Marionette has a single current window and context */
	private serial<T>(operation : () => Promise<T>) : Promise<T>
	{
		const result = this.queue.then(operation);
		this.queue = result.catch(() => undefined);
		return result;
	}

	private async switchTo(handle : string)
	{
		if (handle === this.currentWindow) return;
		// focus: false, so a page does not see blur / focus events the user would not cause
		await this.marionette.send('WebDriver:SwitchToWindow', {handle, focus: false});
		this.currentWindow = handle;
	}

	/** run operation with window as Marionette's current window, then return to the main window */
	private inWindow<T>(window : string | undefined, operation : () => Promise<T>) : Promise<T>
	{
		return this.serial(async() =>
		{
			await this.switchTo(window || this.mainWindow);
			try
			{
				return await operation();
			}
			finally
			{
				if (this.currentWindow !== this.mainWindow)
				{
					// the window may have closed itself, Marionette still switches back
					await this.switchTo(this.mainWindow).catch(() => undefined);
				}
			}
		});
	}

	async goto(url : string) : Promise<void>
	{
		this.needle ??= new URL(url).host;
		await this.inWindow(undefined, () => this.marionette.send('WebDriver:Navigate', {url}));
	}

	evaluate<R = unknown, A = unknown>(fn : PageFunction<A, R>, arg? : A, options : WindowOption = {}) : Promise<R>
	{
		return this.inWindow(options.window, async() => unwrapResult<R>(await this.marionette.executeAsync(
			`const done = arguments[arguments.length - 1]; ${wrapForPage(fn as PageFunction<unknown, unknown>, arg)}.then(done);`),
			'evaluate'));
	}

	click(selector : string, options : WindowOption = {}) : Promise<void>
	{
		return this.inWindow(options.window, async() =>
		{
			const found = await this.marionette.send('WebDriver:FindElement', {using: 'css selector', value: selector});
			const reference = found.value ?? found;
			await this.marionette.send('WebDriver:ElementClick', {id: Object.values(reference)[0]});
		});
	}

	waitFor<R = unknown, A = unknown>(fn : PageFunction<A, R>, arg? : A, options : WaitOptions = {}) : Promise<R>
	{
		return pollPage<R>(this, fn, arg, options);
	}

	popups() : Promise<string[]>
	{
		return this.serial(async() =>
		{
			const handles = await this.marionette.send('WebDriver:GetWindowHandles');
			return (Array.isArray(handles) ? handles : handles.value).filter((handle : string) => handle !== this.mainWindow);
		});
	}

	async openPopup(trigger : () => Promise<unknown>, options : {timeout? : number} = {}) : Promise<string>
	{
		const before = new Set(await this.popups());
		await trigger();
		const end = Date.now() + (options.timeout ?? 15_000);
		for (;;)
		{
			const opened = (await this.popups()).find(handle => !before.has(handle));
			if (opened) return opened;
			if (Date.now() > end) throw new Error('openPopup: no new window opened');
			await sleep(100);
		}
	}

	async closePopup(handle : string, options : {via? : 'script' | 'driver', timeout? : number} = {}) : Promise<void>
	{
		if (options.via === 'driver')
		{
			await this.inWindow(handle, () => this.marionette.send('WebDriver:CloseWindow'));
		}
		else
		{
			// closing after the script returned, so Marionette gets its answer first
			await this.evaluate(() => { setTimeout(() => window.close(), 0); }, undefined, {window: handle});
		}
		const end = Date.now() + (options.timeout ?? 15_000);
		while ((await this.popups()).includes(handle))
		{
			if (Date.now() > end) throw new Error(`closePopup: window ${handle} still open`);
			await sleep(100);
		}
	}

	measure() : Promise<Measurement>
	{
		if (!this.needle) throw new Error('measure: no host needle, call goto() first or pass hostNeedle');
		const needle = this.needle.replaceAll('/', '\\');
		return this.inWindow(undefined, async() =>
		{
			// never switch windows while in the chrome context: content scripts then run in the browser window
			await this.marionette.setContext('chrome');
			try
			{
				await this.marionette.executeAsync(MINIMIZE);
				await sleep(1_500);
				await this.marionette.executeAsync(MINIMIZE);
				await sleep(1_500);
				return summariseReports(await this.marionette.executeAsync(WINDOW_REPORTS, [needle]));
			}
			finally
			{
				await this.marionette.setContext('content');
			}
		});
	}

	takeErrors() : Promise<ScanError[]>
	{
		return this.serial(async() =>
		{
			await this.marionette.setContext('chrome');
			try
			{
				return await this.marionette.execute('return Services.__egwScan.errors.splice(0);');
			}
			finally
			{
				await this.marionette.setContext('content');
			}
		});
	}

	async close() : Promise<void>
	{
		if (this.closed) return;
		this.closed = true;
		this.marionette.close();
		await FirefoxDriver.kill(this.child, this.profile);
	}
}
