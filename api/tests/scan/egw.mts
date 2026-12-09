/**
 * EGroupware helpers of the leak and error scan: log in, find the apps, their lists and popups
 *
 *     const d = await launch('firefox');
 *     await login(d, 'http://nginx/egroupware/', user, password);
 *     const {apps, noTab} = await discoverApps(d);
 *     for (const app of apps) console.log(await probeApp(d, app.name));
 *
 * Everything runs through Driver.evaluate(), so nothing here holds a page object. Code that runs in
 * the page gets the helpers of pageHelpers() as its second argument (see inPage()): they look the
 * framework, an app and its list up again on every call.
 *
 * The app's "list" is the Et2Nextmatch (<et2-nextmatch>) the framework's app element reports
 * (EgwFrameworkApp.nextmatch), and only when it is visible: calendar, for example, keeps the
 * nextmatch of its list view hidden behind its week view.
 */
import type {Driver} from './driver.mts';
import {sleep} from './driver.mts';

/** an app the framework shows as a tab, as discoverApps() finds it */
export interface AppInfo
{
	name : string;
	/** framework's status: 1 navbar app, 2 hidden from the navbar (eg. preferences), 5 background (status) */
	status : string;
	url : string;
}

/** what the scan can do in an app, as probeApp() finds it */
export interface AppProbe
{
	app : string;
	/** a visible list with rows */
	list : boolean;
	/** why there is no list, if there is none */
	listReason? : string;
	/** rows of the list */
	total? : number;
	/** egw.open() arguments of the add and edit popups, if the link registry has them */
	add? : PopupTarget;
	edit? : PopupTarget;
	/** why there is no add / edit popup */
	addReason? : string;
	editReason? : string;
}

export interface PopupTarget
{
	/** first argument of egw.open(): '' for add, the entry's id for edit */
	id : string;
	type : 'add' | 'edit';
}

/**
 * helpers available to page code run through inPage(), as its second argument
 *
 * Defined as one function so its source can be sent to the page; it must not use anything outside
 * itself.
 */
export function pageHelpers()
{
	const w = window as any;
	const delay = (ms : number) => new Promise(resolve => setTimeout(resolve, ms));
	const helpers = {
		delay,
		framework: () => w.framework ?? (typeof w.egw_getFramework === 'function' ? w.egw_getFramework() : null),
		/** the framework's element of an app */
		appElement: (app : string) => document.querySelector(`egw-app[id="${app}"]`) as any,
		/** the app's list (Et2Nextmatch), only if it is visible */
		list: (app : string) =>
		{
			const nm = helpers.appElement(app)?.nextmatch;
			if (!nm || nm.localName !== 'et2-nextmatch' || !nm.isConnected || !nm.getClientRects().length) return null;
			return nm;
		},
		/** the datagrid's scrolling body of a list */
		listBody: (nm : any) : HTMLElement | null => nm?._datagrid?._body ?? null,
		/**
		 * wait until the app is loaded and its list (if any) loads no more rows, stable for 300 ms
		 *
		 * Starts after a short delay, as a reload started just before sets its loading flag later.
		 */
		idle: async(app : string, timeout = 60_000) =>
		{
			const end = Date.now() + timeout;
			await delay(100);
			let stable = 0;
			while (stable < 3)
			{
				const element = helpers.appElement(app);
				const nm = helpers.list(app);
				const busy = !element || element.loading || (nm && (nm.isLoading || (nm.totalCount > 0 && !nm.getLoadedRowIds().some((id : any) => id))));
				stable = busy ? 0 : stable + 1;
				if (Date.now() > end) throw new Error(`${app} still loading after ${timeout} ms`);
				await delay(100);
			}
		},
		/** switch the framework to an app and wait until it is idle */
		activate: async(app : string) =>
		{
			await helpers.framework().setActiveApp(app);
			await helpers.idle(app);
		},
	};
	return helpers;
}

export type PageHelpers = ReturnType<typeof pageHelpers>;

/**
 * source of a page function that gets pageHelpers() as its second argument, for Driver.evaluate()
 *
 *     await d.evaluate(inPage((app, h) => h.list(app).refresh()), 'addressbook');
 */
export function inPage<A, R>(fn : (arg : A, h : PageHelpers) => R | Promise<R>) : string
{
	return `(arg => (${fn.toString()})(arg, (${pageHelpers.toString()})()))`;
}

/**
 * log in through the login page and wait until the framework is ready
 *
 * The password goes to the page as an argument of evaluate(), it is never logged.
 *
 * The language is given in the URL: without it the login page takes it from the Accept-Language header, which
 * Playwright's headless Chromium does not send (no locale set), so the page got an empty language and requested
 * offline-language-.css (404). A real browser always sends one.
 */
export async function login(d : Driver, base : string, user : string, password : string) : Promise<void>
{
	await d.goto(base + 'login.php?lang=en');
	await d.evaluate(({user, password}) =>
	{
		(document.querySelector('input[name=login]') as HTMLInputElement).value = user;
		(document.querySelector('input[name=passwd]') as HTMLInputElement).value = password;
		// after evaluate() returned: the form's submit navigates away
		setTimeout(() => (document.querySelector('input[name=submitit]') as HTMLInputElement).click(), 0);
	}, {user, password});
	try
	{
		await d.waitFor(() => !location.pathname.endsWith('/login.php'), undefined, {timeout: 60_000});
	}
	catch (e)
	{
		const message = await d.evaluate(() => document.querySelector('.message, .error')?.textContent?.trim()).catch(() => '');
		throw new Error(`login as ${user} failed, still on the login page${message ? ': ' + message : ''}`, {cause: e});
	}
	await waitForFramework(d);
}

/** wait until the framework has its app list and every pending JS is loaded */
export async function waitForFramework(d : Driver) : Promise<void>
{
	await d.waitFor(() =>
	{
		const w = window as any;
		return document.readyState === 'complete' && w.framework?.applicationList?.length > 0 && typeof w.egw?.link_get_registry === 'function';
	}, undefined, {timeout: 90_000});
	await d.evaluate(() => (window as any).egw_ready);
	// the framework loads the active app after the page's load event
	await sleep(2_000);
}

/** load the start page again, eg. after a scenario failed half way */
export async function reloadFramework(d : Driver, base : string) : Promise<void>
{
	for (const popup of await d.popups())
	{
		await d.closePopup(popup, {via: 'driver'}).catch(() => undefined);
	}
	await d.goto(base + 'index.php');
	await waitForFramework(d);
}

/**
 * the apps the framework shows as tabs, and the user's other apps (no tab of their own)
 *
 * Read from the running instance: the framework's application list and the user's run rights.
 */
export async function discoverApps(d : Driver) : Promise<{apps : AppInfo[], noTab : string[]}>
{
	return d.evaluate(() =>
	{
		const w = window as any;
		const apps = (w.framework.applicationList as any[])
			// "about" and similar entries are pages, not apps: they have no status
			.filter(app => app.status && typeof app.url === 'string' && app.url.includes('index.php'))
			.map(app => ({name: app.name as string, status: String(app.status), url: app.url as string}));
		const tabs = new Set(apps.map(app => app.name));
		const noTab = Object.keys(w.egw.user('apps') || {}).filter(app => !tabs.has(app) && app !== 'api');
		return {apps, noTab};
	});
}

/** switch to an app and wait until it and its list are loaded */
export async function openApp(d : Driver, app : string) : Promise<void>
{
	await d.evaluate(inPage((app : string, h) => h.activate(app)), app);
}

/** what the scan can do in an app: its list, and its add and edit popups from the link registry */
export async function probeApp(d : Driver, app : string) : Promise<AppProbe>
{
	await openApp(d, app);
	return d.evaluate(inPage(async(app : string, h) =>
	{
		const w = window as any;
		const probe : any = {app, list: false};
		const nm = h.list(app);
		const hidden = h.appElement(app)?.nextmatch;
		// home has no list of its own: a list its start view shows is the one of a portlet
		if (app === 'home')
		{
			probe.listReason = 'no list of its own (its portlets may hold lists)';
		}
		else if (nm && nm.totalCount > 0)
		{
			probe.list = true;
			probe.total = nm.totalCount;
		}
		else
		{
			probe.listReason = nm ? 'the list is empty' : hidden ? 'its list is not visible in the app\'s start view' : 'no list (Et2Nextmatch) in the app\'s start view';
		}
		const registry = w.egw.link_get_registry(app) || {};
		// a popup is what egw.open() opens in a window of its own: the registry names its size. An add
		// running app code (javascript: or app.<app>.<method>) may open anything, eg. calendar's opens
		// a dialog in the main window: not a popup
		if (registry.add && registry.add_popup && typeof registry.add === 'object')
		{
			probe.add = {id: '', type: 'add'};
		}
		else
		{
			probe.addReason = !registry.add ? 'no add in the link registry' :
				typeof registry.add === 'string' ? 'add runs app code instead of opening a popup' : 'add does not open a popup';
		}
		// egw.open() falls back from edit to view if there is no edit
		const type = registry.edit ? 'edit' : 'view';
		if (!registry[type] || !registry[type + '_popup'])
		{
			probe.editReason = registry[type] ? `${type} does not open a popup` : 'no edit or view in the link registry';
		}
		else
		{
			// any row of the app's list, also a hidden one, else what the link search finds (the entry
			// pickers' search): eg. calendar's list may not have loaded behind its week view
			const uid = (hidden?.getLoadedRowIds?.() || []).find((id : any) => id);
			let id = uid ? String(uid).replace(new RegExp('^' + app + '::'), '') : undefined;
			if (!id)
			{
				const found = await w.egw.request('EGroupware\\Api\\Etemplate\\Widget\\Link::ajax_link_search',
					[app, '', 'seed', {num_rows: 1}]).catch(() => null);
				// the result lists {value: id, label: title} under their index, next to "total", the number of matches
				const first : any = Object.entries(found ?? {}).find(([key]) => key !== 'total')?.[1];
				id = first?.value ?? first?.id;
			}
			if (id)
			{
				probe.edit = {id: String(id), type: 'edit'};
			}
			else
			{
				probe.editReason = 'no entry to edit: neither its list nor the link search has one';
			}
		}
		return probe;
	}), app);
}

/**
 * open an app's add or edit popup, wait until its template is rendered, and close it again
 *
 * Opens it the way the app's own links do (egw.open()), never touches anything in it, and closes it
 * from inside (window.close()), as a user closing the window does.
 */
export async function openAndClosePopup(d : Driver, app : string, target : PopupTarget) : Promise<void>
{
	const popup = await d.openPopup(() => d.evaluate(({app, target}) =>
	{
		(window as any).egw.open(target.id, app, target.type);
	}, {app, target}), {timeout: 30_000});
	// A popup may load more than one document (eg. a redirect, or a reload of its own): wait for the
	// rendered template, and start over if the document goes away meanwhile
	for (let attempt = 1; ; attempt++)
	{
		try
		{
			await d.waitFor(() =>
			{
				const w = window as any;
				return location.href !== 'about:blank' && document.readyState === 'complete' && !!w.egw &&
					!!document.querySelector('et2-template, form[id^="eT_"], .et2_container');
			}, undefined, {window: popup, timeout: 60_000});
			// let the template finish rendering its widgets and loading their icons before it goes
			// away: until no request has finished for a second (at most 15 s), else closing aborts them
			await d.evaluate(async() =>
			{
				const end = Date.now() + 15_000;
				let count = -1;
				while (Date.now() < end)
				{
					const now = performance.getEntriesByType('resource').length;
					if (now === count) break;
					count = now;
					await new Promise(resolve => setTimeout(resolve, 1_000));
				}
			}, undefined, {window: popup});
			break;
		}
		catch (e)
		{
			if (attempt >= 3 || !/unloaded|destroyed|navigat|context/i.test((e as Error).message)) throw e;
		}
	}
	await d.closePopup(popup, {timeout: 30_000});
}
