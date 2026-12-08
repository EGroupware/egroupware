/**
 * Mail end-to-end: every sample email, over JMAP and IMAP, as a user sees and handles it
 *
 * For each mail/tests/e2e/samples/<name>.eml (+ <name>.json saying what a correct display shows)
 * and each protocol project from playwright.config.ts:
 *
 *  - preview / popup: the message selected in the list, or opened in its own window, shows the
 *    expected From, To, Cc, Bcc, subject, date and body, lists every attachment with its name and
 *    MIME type, Download returns exactly the expected bytes, an attached message opens and shows
 *    what it must in turn, and no attachment is an undecoded winmail.dat (TNEF)
 *  - source: "View > Source" shows the message as stored
 *  - reply, reply_all, forwardinline, forwardasattach: the action opens compose with the expected
 *    recipients, subject, attachments and quoted body; the test sends it to the test mailbox and
 *    checks the received mail in the preview, the popup and its source, like the sample itself -
 *    then, for E2E_DEPTH > 1, does every action again on that mail ("forwardasattach > reply")
 *
 * What a reply or forward must show is derived from the sample's .json, see derive.ts. Everything
 * goes through the UI the way a user would click it. A sample's "knownFailures" mark a case that is
 * broken today: it still runs, and the test turns red once it starts to pass.
 *
 * Run via mail/tests/e2e/ci.sh test, see there.
 */
import {createHash, randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {Browser, BrowserContext, Download, expect, FrameLocator, Locator, Page, Request, test as base} from 'playwright/test';
import {Action, ACTIONS, address, composeExpect, ComposeExpect, MAILBOX, receivedExpect} from './derive';
import {knownFailure, MailExpect, Protocol, Sample, samples} from './samples';

/** like expect.soft, with .poll() too */
const soft = expect.configure({soft: true});

/** how many actions deep the reply/forward tests go: 1 = act on the sample, 2 = also on that result, ... */
const DEPTH = Math.max(1, Number(process.env.E2E_DEPTH || 1));

const test = base.extend<{mail : Page}, {protocol : Protocol, session : BrowserContext}>({
	protocol: ['jmap', {option: true, scope: 'worker'}],

	// one login per worker: EGroupware rate-limits logins per IP
	session: [async({browser, protocol}, use) =>
	{
		const context = await login(browser, protocol);
		await use(context);
		await context.close();
	}, {scope: 'worker'}],

	// the mail app, freshly loaded for each test
	mail: async({session}, use) =>
	{
		const page = await session.newPage();
		await page.goto('index.php?menuaction=mail.mail_ui.index&ajax=true');
		await expect(page.locator('et2-nextmatch')).toBeVisible();
		await use(page);
		for (const p of session.pages()) await p.close({runBeforeUnload: false});
	},
});

async function login(browser : Browser, protocol : Protocol) : Promise<BrowserContext>
{
	const context = await browser.newContext({acceptDownloads: true});
	const page = await context.newPage();
	await page.goto('login.php');
	await page.fill('input[name=login]', (process.env.E2E_USER_PREFIX || 'e2e') + protocol);
	await page.fill('input[name=passwd]', process.env.E2E_PASSWORD || '');
	await Promise.all([page.waitForURL(/index\.php/), page.press('input[name=passwd]', 'Enter')]);
	await page.close();
	return context;
}

/** the message's row in the list */
function messageRow(page : Page, subject : string) : Locator
{
	return page.locator('et2-datagrid').getByText(subject, {exact: true}).filter({visible: true}).first();
}

/**
 * search the list for a text, as a user does with the search box in the list's header, or clear
 * the search with ''; only changes and reloads the list if the search is different
 */
async function searchList(page : Page, text : string)
{
	const search = page.locator('et2-searchbox').filter({visible: true}).first().locator('input');
	if (await search.inputValue() === text) return;
	await search.fill(text);
	await search.press('Enter');
	await page.waitForTimeout(1_500);
}

/**
 * select a message in the list, the way a user finds it: search for it
 *
 * The list holds every mail the tests sent too, which pushes the samples, the oldest mails, ever
 * further down: search, so the list holds just that mail and the few others that match, however
 * many are in the INBOX. A mail a test sent carries a unique tag in its subject ("[e2e 9eaea0]"):
 * search for the tag, and search again until it arrived. A sample is found by its subject, which
 * no other sample has, searched as a phrase.
 */
async function selectMessage(page : Page, subject : string)
{
	const row = messageRow(page, subject);
	// quoted, the subject is searched as a phrase: its words alone ("E2E", "with") match most mails
	const search = subject.match(/\[e2e ([0-9a-f]+)\]/)?.[1] ?? `"${subject}"`;
	await expect.poll(async() =>
	{
		if (await row.isVisible()) return true;
		// a search for the same text again does not reload: clear it first
		await searchList(page, '');
		await searchList(page, search);
		return row.isVisible();
	}, {message: `message "${subject}" in the list`, timeout: 60_000, intervals: [1_000]}).toBe(true);
	await row.click();
}

/** pick an entry of the list's context menu (by action id), opened on the given message */
async function contextMenu(page : Page, subject : string, parent : string, id : string)
{
	const items = page.locator('egw-menu-shoelace et2-menu-item');
	const item = async(want : string) =>
	{
		const ids = await items.evaluateAll(els => els.map(e => (e as any).value?.id));
		expect(ids, `context menu entry "${want}"`).toContain(want);
		return items.nth(ids.indexOf(want));
	};
	// the submenu opens on hover, sometimes only once the menu is opened again
	await expect(async() =>
	{
		await page.keyboard.press('Escape');
		await messageRow(page, subject).click({button: 'right'});
		await (await item(parent)).hover();
		await expect(await item(id)).toBeVisible({timeout: 2_000});
	}).toPass({timeout: 20_000});
	await (await item(id)).click();
}

// ----------------------------------------------------------------------------------------------
// Checking a displayed mail
// ----------------------------------------------------------------------------------------------

type Shown = {subject? : string, from : string[], to : string[], cc : string[], bcc : string[], date? : string | number};

/** the headers the preview pane or popup shows (the visible ones: empty address lines are hidden) */
function shownHeaders(page : Page) : Promise<Shown>
{
	return page.evaluate(() =>
	{
		const visible = (e : Element) => e.getClientRects().length > 0 && !!e.closest('.mailPreviewHeaders');
		const widget = (sel : string) => [...document.querySelectorAll(sel)].find(visible) as any;
		const emails = (id : string) => widget(`et2-email[id$=${id}]`)?.value ?? [];
		return {
			subject: widget('et2-description[id$=subject]')?.value,
			from: emails('fromaddress'),
			to: emails('toaddress'),
			cc: emails('ccaddress'),
			bcc: emails('bccaddress'),
			// preview pane: et2-date-time_ro, popup: et2-date-time-today
			date: widget('et2-date-time_ro[id$=date], et2-date-time[id$=date], et2-date-time-today[id$=date]')?.value,
		};
	});
}

/** addresses shown match the expected ones: same addresses, and each expected name is shown */
function checkAddresses(what : string, shown : string[], expected : string[] | undefined)
{
	if (expected === undefined) return;
	expect.soft(shown.map(address).sort(), what).toEqual(expected.map(address).sort());
	for (const e of expected)
	{
		const name = e.match(/^(.*?)\s*<[^>]+>\s*$/)?.[1]?.replace(/^"|"$/g, '');
		if (!name) continue;
		expect.soft(shown.find(s => address(s) === address(e)) ?? '', `${what}: name of ${address(e)}`).toContain(name);
	}
}

function dateMs(value : string | number | undefined) : number
{
	if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
	if (value && /^\d+$/.test(value)) return dateMs(Number(value));
	return value ? Date.parse(value) : NaN;
}

async function checkHeaders(page : Page, mail : MailExpect)
{
	// wait for the message to be rendered: the subject is set last
	await expect.poll(async() => (await shownHeaders(page)).subject, {message: 'subject'}).toBe(mail.subject);
	const shown = await shownHeaders(page);
	checkAddresses('From', shown.from, mail.from);
	checkAddresses('To', shown.to, mail.to);
	checkAddresses('Cc', shown.cc, mail.cc);
	checkAddresses('Bcc', shown.bcc, mail.bcc);
	const date = dateMs(shown.date);
	if ((mail.date || mail.sentAfter) && isNaN(date))
	{
		expect.soft(shown.date, 'date shown').toBeTruthy();
	}
	else if (mail.date)
	{
		expect.soft(new Date(date).toISOString(), 'date').toBe(new Date(mail.date).toISOString());
	}
	else if (mail.sentAfter)
	{
		expect.soft(date, 'date: when the test sent it').toBeGreaterThanOrEqual(mail.sentAfter - 120_000);
	}
}

/** check the displayed body: expected text, nothing that must not show, inline images loaded */
async function checkBody(body : FrameLocator, mail : MailExpect)
{
	const text = body.locator('body');
	// only the first text waits for the body to load: once it has, a missing text is not going to
	// show up, and waiting the full timeout for each one runs a broken mail into the test's timeout
	let timeout : number | undefined;
	for (const expected of mail.body.contains ?? [])
	{
		await expect.soft(text, 'body text').toContainText(expected, {timeout});
		timeout = 2_000;
	}
	for (const unexpected of mail.body.notContains ?? [])
	{
		await expect.soft(text, 'body text').not.toContainText(unexpected);
	}
	if (mail.body.inlineImages !== undefined)
	{
		// loaded = decoded with a real size, a broken or blocked image has naturalWidth 0
		await soft.poll(() => text.evaluate(b => [...b.ownerDocument.images].filter(i => i.complete && i.naturalWidth > 0).length),
			{message: 'inline images loaded'}).toBe(mail.body.inlineImages);
	}
}

/** an attachment that is an Outlook TNEF archive a user can do nothing with */
function isTnef(name : string, type : string) : boolean
{
	return /^winmail\.dat$/i.test(name.trim()) || /ms-tnef/i.test(type);
}

/**
 * check the attachment list: names, MIME types, no winmail.dat, that "Download" from each one's
 * action menu returns the expected file, and that an attached message shows what it must
 *
 * @param area the et2-details holding the message's attachment list (preview pane or popup)
 * @param strictClick report a Download menu item a user can not click (something covers it)
 */
async function checkAttachments(page : Page, area : Locator, mail : MailExpect, strictClick : boolean, depth : number)
{
	const rows = area.locator('.attachmentRow:has(et2-dropdown-button)');
	if (!mail.attachments.length)
	{
		await expect.soft(area, 'no attachments').toBeHidden();
		return;
	}
	// without its list hover() would wait for the whole test's timeout, and the retry again
	await expect.soft(area, 'attachment list shown').toBeVisible();
	if (!await area.isVisible()) return;
	await openAttachmentList(page, area);
	await expect.soft(rows, 'number of attachments').toHaveCount(mail.attachments.length);
	const listed = await rows.locator('et2-description-expose').evaluateAll(els => els.map(e => ({name: (e as any).value as string, type: (e as any).mime as string})));
	for (const l of listed)
	{
		expect.soft(isTnef(l.name, l.type), `attachment "${l.name}" (${l.type}) is an undecoded winmail.dat`).toBe(false);
	}
	expect.soft(listed.map(l => l.name).sort(), 'attachment names').toEqual(mail.attachments.map(a => a.name).sort());

	for (const attachment of mail.attachments)
	{
		const shown = listed.find(l => l.name === attachment.name);
		if (!shown) continue;
		if (attachment.type)
		{
			expect.soft(shown.type, `MIME type of "${attachment.name}"`).toBe(attachment.type);
		}
		const row = rows.filter({has: page.locator('et2-description-expose').getByText(attachment.name, {exact: true})}).first();
		if (attachment.download)
		{
			await checkDownload(page, area, row, attachment.name, attachment.download, strictClick);
		}
		if (attachment.message)
		{
			// open the attached message by clicking its name, like a user does
			await openAttachmentList(page, area);
			const [popup] = await Promise.all([
				page.context().waitForEvent('page', {timeout: 30_000}).catch(() =>
				{
					throw new Error(`clicking the attached message "${attachment.name}" did not open it within 30s`);
				}),
				userClick(row.locator('et2-description-expose a'), `name of the attached message "${attachment.name}"`, strictClick)]);
			await test.step(`attached message "${attachment.name}"`, () => checkPopupPage(popup, attachment.message!, strictClick, depth + 1));
			await popup.close({runBeforeUnload: false});
		}
	}
}

/**
 * open the attachment list, which opens on hover, and wait until it has finished opening
 *
 * The list opens on mouseover and closes on any mouseout that leaves it, eg. when a menu of it
 * closes. hover() does not move a mouse that is already where it hovers, so there would be no
 * mouseover to open a list that closed under the mouse: moving away first makes one. Until its
 * opening animation is finished, the rows are not yet on top of what the list covers.
 */
async function openAttachmentList(page : Page, area : Locator)
{
	await page.mouse.move(0, 0);
	await area.hover({timeout: 15_000});
	await expect(area, 'attachment list opens on hover').toHaveAttribute('open', {timeout: 5_000});
	await area.evaluate((el : Element) => Promise.all([...el.getAnimations({subtree: true}),
		...el.shadowRoot?.getAnimations() ?? []].map(animation => animation.finished)));
}

/**
 * click like a user, who can only click what is on top
 *
 * If something covers the element, report that as its own failure (Playwright's message names the
 * covering element), then click it directly, so the test still checks what the click does.
 *
 * @param report false: do not report it (it is reported by another test already)
 */
async function userClick(target : Locator, what : string, report : boolean)
{
	const clicked = await target.click({timeout: 5_000}).then(() => true, (e : Error) =>
	{
		if (report)
		{
			expect.soft(false, `${what} not clickable: ${e.message.split('\n')
				.find(line => line.includes('intercepts pointer events'))?.trim() ?? e.message.split('\n')[0]}`).toBe(true);
		}
		return false;
	});
	if (!clicked)
	{
		await target.dispatchEvent('click');
	}
}

async function checkDownload(page : Page, area : Locator, row : Locator, name : string,
	expected : {filename? : string, sha256? : string}, strictClick : boolean)
{
	await openAttachmentList(page, area);
	const actions = row.locator('et2-dropdown-button');
	await userClick(actions.locator('sl-button[part=trigger]'), `action menu of "${name}"`, strictClick);
	const downloading = anyDownload(page.context());
	await userClick(actions.locator('sl-menu-item[value=downloadOneAsFile]'), `"Download" of "${name}"`, strictClick);
	const download = await downloading.catch(e => e as Error);
	if (download instanceof Error)
	{
		expect.soft(false, `"Download" of "${name}": ${download.message}`).toBe(true);
		return;
	}
	if (expected.filename)
	{
		expect.soft(download.suggestedFilename(), 'downloaded filename').toBe(expected.filename);
	}
	if (expected.sha256)
	{
		const bytes = readFileSync(await download.path());
		expect.soft(createHash('sha256').update(bytes).digest('hex'), `downloaded bytes of "${name}"`).toBe(expected.sha256);
	}
}

/**
 * next download in any window of the session: a download started from a popup may be handed to
 * the main window, or to a window opened just for it
 */
function anyDownload(context : BrowserContext, timeout = 10_000) : Promise<Download>
{
	return new Promise((resolve, reject) =>
	{
		const onDownload = (download : Download) => { cleanup(); resolve(download); };
		const watch = (p : Page) => p.on('download', onDownload);
		const cleanup = () =>
		{
			clearTimeout(timer);
			context.off('page', watch);
			context.pages().forEach(p => p.off('download', onDownload));
		};
		const timer = setTimeout(() => { cleanup(); reject(new Error('no download started within '+timeout/1000+'s')); }, timeout);
		context.pages().forEach(watch);
		context.on('page', watch);
	});
}

/** the mail selected in the list, as the preview pane shows it */
async function checkPreview(page : Page, mail : MailExpect, strictClick : boolean)
{
	await test.step('preview', async() =>
	{
		await checkHeaders(page, mail);
		await checkBody(page.frameLocator('et2-iframe[id$=messageIFRAME] iframe'), mail);
		await checkAttachments(page, page.locator('et2-details.attachments').filter({visible: true}).first(), mail, strictClick, 0);
	});
}

/** a display popup (a message, or an attached message) */
async function checkPopupPage(popup : Page, mail : MailExpect, strictClick : boolean, depth = 0)
{
	await popup.waitForLoadState();
	await checkHeaders(popup, mail);
	await checkBody(popup.frameLocator('et2-iframe[id$=mailDisplayBodySrc] iframe'), mail);
	await checkAttachments(popup, popup.locator('et2-details.attachments').first(), mail, strictClick, depth);
}

/** the message opened from the list in its own window */
async function checkPopup(page : Page, mail : MailExpect, strictClick : boolean)
{
	await test.step('popup', async() =>
	{
		const [popup] = await Promise.all([page.context().waitForEvent('page'), messageRow(page, mail.subject).dblclick()]);
		await checkPopupPage(popup, mail, strictClick);
		await popup.close({runBeforeUnload: false});
	});
}

/** "View > Source" of the message */
async function checkSource(page : Page, mail : MailExpect)
{
	await test.step('source', async() =>
	{
		const [source] = await Promise.all([page.context().waitForEvent('page'),
			contextMenu(page, mail.subject, 'view', 'mailsource')]);
		const text = source.locator('body');
		await expect(text, 'source shown').not.toBeEmpty();
		const shown = (await text.innerText()).split(/\r?\n/).map(line => line.trim());
		const missing = (mail.source ?? []).filter(line => !shown.some(s => s.includes(line)));
		expect.soft(missing, 'lines missing from the source').toEqual([]);
		await source.close({runBeforeUnload: false});
	});
}

// ----------------------------------------------------------------------------------------------
// Reply and forward
// ----------------------------------------------------------------------------------------------

/**
 * What happened since a compose window was opened: the requests of the whole session (compose
 * sends through the main window's egw, so most of its requests are not its own), pending or not,
 * the JMAP errors in their responses, and the compose window's console errors - to explain a Send
 * that never closes the window. Each test worker has its own browser context, so these are only
 * this test's requests.
 */
class ComposeWatcher
{
	private readonly started = Date.now();
	private readonly requests = new Map<Request, {at : number, what : string, done? : string}>();
	readonly jmapErrors : string[] = [];
	readonly consoleErrors : string[] = [];
	page? : Page;

	constructor(private readonly context : BrowserContext)
	{
		context.on('request', this.onRequest);
		context.on('requestfinished', this.onFinished);
		context.on('requestfailed', this.onFailed);
	}

	private onRequest = (request : Request) =>
	{
		const url = request.url();
		if (!/json\.php|jmap\.php|compose|index\.php/.test(url)) return;
		const menuaction = decodeURIComponent(url.match(/menuaction=([^&]+)/)?.[1] ?? '').replace(/^.*[.:\\]/, '');
		const methods = [...(request.postData() ?? decodeURIComponent(url)).matchAll(/"((?:Email|Mailbox|Identity|EmailSubmission|Thread|SearchSnippet|Blob)\/\w+)"/g)].map(m => m[1]);
		this.requests.set(request, {at: Date.now(), what: `${request.method()} ${url.replace(/^.*\/egroupware\//, '').replace(/\?.*$/, '')}` +
			(menuaction ? ` ${menuaction}` : '') + (methods.length ? ` [${[...new Set(methods)].join(', ')}]` : '')});
	};

	private onFinished = async(request : Request) =>
	{
		const entry = this.requests.get(request);
		if (!entry) return;
		const response = await request.response().catch(() => null);
		entry.done = `${response?.status() ?? '?'} after ${((Date.now() - entry.at) / 1000).toFixed(1)}s`;
		if (!/jmap\.php/.test(request.url())) return;
		try
		{
			// JMAP method errors: ["error", {type, description}, callId] in an otherwise 200 response
			const body = await response?.json();
			const calls = new Map((JSON.parse(request.postData() ?? '{}').methodCalls ?? []).map((c : any[]) => [c[2], c[0]]));
			for (const [name, args, id] of body?.methodResponses ?? [])
			{
				const some = (o : any) => !!o && Object.keys(o).length > 0;
				if (name === 'error' || some(args?.notCreated) || some(args?.notUpdated) || some(args?.notDestroyed) || args?.notFound?.length)
				{
					this.jmapErrors.push(`${calls.get(id) ?? id}: ${JSON.stringify(name === 'error' ? args :
						{notFound: args.notFound, notCreated: args.notCreated, notUpdated: args.notUpdated}).slice(0, 300)}`);
				}
			}
		}
		catch (e) { /* not JSON */ }
	};

	private onFailed = (request : Request) =>
	{
		const entry = this.requests.get(request);
		if (entry) entry.done = `FAILED ${request.failure()?.errorText ?? ''}`;
	};

	private watched : [Page, string, (m : any) => void, (e : Error) => void][] = [];

	/**
	 * start watching the console of the compose window, once it is known, and of the window it was
	 * opened from, where it shows its messages
	 */
	attach(page : Page, opener? : Page)
	{
		this.page = page;
		for (const [p, label] of [[page, ''], ...(opener ? [[opener, 'main window ']] : [])] as [Page, string][])
		{
			const onConsole = (m : any) =>
			{
				if (/error|warning/.test(m.type()) && !/trusted-types|Legacy widget|Cannot translate/.test(m.text()))
				{
					this.consoleErrors.push(`${label}${m.type()}: ${m.text().slice(0, 300)}`);
				}
			};
			const onError = (e : Error) => this.consoleErrors.push(`${label}pageerror: ${e.message.slice(0, 300)}`);
			p.on('console', onConsole);
			p.on('pageerror', onError);
			this.watched.push([p, label, onConsole, onError]);
		}
	}

	stop()
	{
		this.context.off('request', this.onRequest);
		this.context.off('requestfinished', this.onFinished);
		this.context.off('requestfailed', this.onFailed);
		this.watched.forEach(([p, , c, e]) => { p.off('console', c); p.off('pageerror', e); });
		this.watched = [];
	}

	/** the requests in order, with their offset from opening and outcome */
	requestLog() : string[]
	{
		return [...this.requests.values()].map(r => `+${((r.at - this.started) / 1000).toFixed(1)}s ${r.what} -> ${r.done ?? 'STILL PENDING'}`);
	}

	/** mark a moment in the request log, eg. the Send click */
	mark(what : string)
	{
		this.requests.set({} as Request, {at: Date.now(), what: `--- ${what}`, done: '-'});
	}

	/** what compose did: JMAP errors, messages and console errors, and every request */
	composeLog() : string[]
	{
		return [
			`JMAP errors: ${this.jmapErrors.join(' | ') || 'none'}`,
			`messages and console: ${this.consoleErrors.join(' | ') || 'no errors'}`,
			'requests since opening:',
			...this.requestLog(),
		];
	}
}

/**
 * log each message EGroupware shows (egw.message(): errors, "sent", ...) to the page's console,
 * where a ComposeWatcher picks it up: compose shows its messages in the window it was opened from,
 * and they are gone again before anyone looks
 */
async function logShownMessages(page : Page)
{
	await page.evaluate(() =>
	{
		if ((window as any).e2eLogsMessages) return;
		(window as any).e2eLogsMessages = true;
		new MutationObserver(records => records.forEach(r => r.addedNodes.forEach((n : any) =>
		{
			if (n.localName === 'egw-message') setTimeout(() => console.warn(`egw-message ${n.type ?? ''}: ${n.message ?? n.textContent}`.trim()), 0);
		}))).observe(document.body, {childList: true, subtree: true});
	}).catch(() => { /* page gone */ });
}

const composeWatchers = new WeakMap<Page, ComposeWatcher>();

/** open compose for an action on a message, from the list's context menu */
async function startAction(page : Page, mail : MailExpect, action : Action) : Promise<Page>
{
	const parent = action.startsWith('reply') ? 'replies' : 'forward';
	const watcher = new ComposeWatcher(page.context());
	const [compose] = await Promise.all([page.context().waitForEvent('page'), contextMenu(page, mail.subject, parent, action)]);
	watcher.attach(compose, page);
	composeWatchers.set(compose, watcher);
	await logShownMessages(page);
	// sendToMailbox() stops it once it checked the mail went out: what happens after compose
	// closed matters too. This is for a test that fails before it sends.
	compose.on('close', () => setTimeout(() => watcher.stop(), 90_000));
	await compose.waitForLoadState();
	return compose;
}

/**
 * why a Send did not close the compose window: what it shows (messages, spinner, dialogs, the
 * button's state) and what it did (requests, JMAP errors, console), attached in full to the test
 */
async function sendDiagnostics(compose : Page) : Promise<string>
{
	const shown = await compose.evaluate(() =>
	{
		const send = document.querySelector('et2-button[id$=_send]') as any;
		return {
			messages: [...document.querySelectorAll('egw-message')].map((m : any) => `${m.type ?? ''}: ${m.message ?? m.textContent}`.trim()),
			spinner: [...document.querySelectorAll('.egw-loading-prompt-container')].map(e => (e as HTMLElement).innerText.trim() || 'spinner'),
			dialogs: [...document.querySelectorAll('et2-dialog')].filter((d : any) => d.open !== false)
				.map((d : any) => `${d.title ?? ''}: ${(d.message ?? d.innerText ?? '').toString().slice(0, 200)}`),
			sendButton: send ? `disabled=${!!send.disabled} readonly=${!!send.readonly} hidden=${!!send.hidden}` : 'not found',
		};
	}).catch(e => ({error: (e as Error).message}));
	return [`shown: ${JSON.stringify(shown)}`, ...composeWatchers.get(compose)?.composeLog() ?? ['(compose not watched)']].join('\n');
}

/**
 * JMAP request straight to Stalwart as the test mailbox, past EGroupware: to tell what really
 * happened to a sent mail, independent of what the code under test shows
 */
async function mailboxJmap(methodCalls : any[][]) : Promise<any[][]>
{
	const user = process.env.E2E_MAIL_USER, password = process.env.E2E_MAIL_PASSWORD;
	if (!user || !password) throw new Error('E2E_MAIL_USER and E2E_MAIL_PASSWORD are needed to check delivery (mail/tests/e2e/ci.sh passes them)');
	const auth = 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');
	const base = new URL(process.env.E2E_BASE_URL ?? 'http://nginx/egroupware/').origin;
	const session = await (await fetch(`${base}/jmap/session`, {headers: {Authorization: auth}})).json();
	const accountId = session.primaryAccounts['urn:ietf:params:jmap:mail'];
	const response = await fetch(`${base}/jmap/`, {method: 'POST', headers: {Authorization: auth, 'Content-Type': 'application/json'},
		body: JSON.stringify({using: ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
			methodCalls: methodCalls.map(([name, args, id]) => [name, {accountId, ...args}, id])})});
	return (await response.json()).methodResponses;
}

/** the names of the mailboxes holding a message with exactly this subject, eg. ["Drafts"], [] if none */
async function mailboxesOf(subject : string) : Promise<string[]>
{
	const tag = subject.match(/\[e2e ([0-9a-f]+)\]/)?.[1] ?? subject;
	const [, [, emails], [, mailboxes]] = await mailboxJmap([
		['Email/query', {filter: {subject: tag}}, 'q'],
		['Email/get', {'#ids': {resultOf: 'q', name: 'Email/query', path: '/ids'}, properties: ['subject', 'mailboxIds']}, 'g'],
		['Mailbox/get', {properties: ['name', 'role']}, 'm'],
	]);
	const names = new Map((mailboxes.list as any[]).map(m => [m.id, m.role === 'inbox' ? 'INBOX' : m.name]));
	return (emails.list as any[]).filter(e => e.subject === subject)
		.flatMap(e => Object.keys(e.mailboxIds).map(id => names.get(id) ?? id));
}

/**
 * that a mail whose compose window closed on Send really went out: it arrives in the INBOX (the
 * test sends to its own mailbox). Otherwise the test fails here, saying where the mail is instead
 * (eg. only in Drafts: never sent, although compose closed as if it was) and what compose did.
 */
async function checkDelivered(subject : string, watcher? : ComposeWatcher)
{
	let where : string[] = [];
	const deadline = Date.now() + 45_000;
	while (!(where = await mailboxesOf(subject).catch(e => [`(check failed: ${e.message})`])).includes('INBOX') && Date.now() < deadline)
	{
		await new Promise(resolve => setTimeout(resolve, 1_000));
	}
	if (where.includes('INBOX')) return;
	const diagnostics = [
		`in the mailbox: ${where.length ? where.join(', ') : 'nowhere'}`,
		...watcher?.composeLog() ?? ['(compose not watched)'],
	].join('\n');
	await test.info().attach('send diagnostics', {body: diagnostics, contentType: 'text/plain'});
	throw new Error(`Sent mail "${subject}" was not delivered within 45s, although compose closed: ` +
		`${where.includes('Drafts') ? 'it is only in Drafts, it was never sent' : where.length ? `it is only in ${where.join(', ')}` : 'it is nowhere in the mailbox'}\n` +
		diagnostics);
}

/** compose body text, from the HTML editor or the plain-text one, whichever is in use */
async function composeBodyText(compose : Page) : Promise<string>
{
	const html = compose.locator('et2-htmlarea iframe');
	if (await html.count() && await html.isVisible())
	{
		return compose.frameLocator('et2-htmlarea iframe').locator('body').innerText();
	}
	return compose.locator('et2-textarea textarea').inputValue();
}

async function checkCompose(compose : Page, expected : ComposeExpect)
{
	await test.step('compose', async() =>
	{
		const subject = compose.locator('et2-textbox[id$=subject]');
		await expect.poll(() => subject.evaluate(e => (e as any).value), {message: 'compose subject'}).toBe(expected.subject);
		if (expected.recipients)
		{
			const recipients = await compose.evaluate(() => ['to', 'cc'].flatMap(id =>
				(document.querySelector(`et2-email[id$=_${id}]`) as any)?.value ?? []));
			expect.soft(recipients.map(address).sort(), 'compose To + Cc').toEqual([...expected.recipients].sort());
		}
		const attachments = await compose.evaluate(() => [...new Set([...document.querySelectorAll('et2-details.attachments et2-description')]
			.filter(e => /\[name\]$/.test(e.id)).map(e => (e as any).value as string).filter(v => v))]);
		for (const name of attachments)
		{
			expect.soft(isTnef(name, ''), `compose attachment "${name}" is an undecoded winmail.dat`).toBe(false);
		}
		expect.soft(attachments.sort(), 'compose attachments').toEqual([...expected.attachments].sort());
		// spaces collapsed, as the displayed body's text is: a plain-text mail's column alignment
		// ("Liste:    testliste@...") is kept in the compose editor, but not in a sample's expectations
		const collapse = (text : string) => text.replace(/[ \t\u00a0]+/g, ' ');
		// only the first text waits for the editor to fill, see checkBody()
		let timeout : number | undefined;
		for (const text of expected.bodyContains)
		{
			await soft.poll(async() => collapse(await composeBodyText(compose)), {message: 'compose body', timeout}).toContain(collapse(text));
			timeout = 2_000;
		}
	});
}

/**
 * send the compose window's mail to the test mailbox
 *
 * Whatever recipients the action filled in are checked by then and replaced, nothing leaves the
 * test server. `tag` is appended to the subject, to find exactly this mail in the shared mailbox.
 *
 * Once compose closed, the mail must arrive in the INBOX (checkDelivered()): a window closing is
 * no proof the mail went out.
 *
 * @return the subject it was sent with
 */
async function sendToMailbox(compose : Page, tag : string) : Promise<string>
{
	const watcher = composeWatchers.get(compose);
	try
	{
		return await sendAndClose(compose, tag, watcher);
	}
	finally
	{
		watcher?.stop();
	}
}

async function sendAndClose(compose : Page, tag : string, watcher? : ComposeWatcher) : Promise<string>
{
	await compose.evaluate(mailbox =>
	{
		for (const [id, value] of [['to', [mailbox]], ['cc', []], ['bcc', []]] as const)
		{
			const widget = document.querySelector(`et2-email[id$=_${id}]`) as any;
			if (widget) widget.value = value;
		}
	}, MAILBOX);
	const input = compose.locator('et2-textbox[id$=subject] input');
	const subject = (await input.inputValue()) + tag;
	await input.fill(subject);
	const closed = compose.waitForEvent('close', {timeout: 30_000});
	const send = compose.locator('et2-button[id$=_send]');
	watcher?.mark('Send clicked');
	// The button's own "Send" tooltip can end up on top of it and take the click. That is not what
	// these tests are about: click the button directly then.
	await send.click({timeout: 5_000}).catch(async() =>
	{
		// the click may have gone through after all: do not send twice
		await compose.waitForTimeout(2_000);
		if (!compose.isClosed()) await send.dispatchEvent('click');
	});
	await closed.catch(async(e : Error) =>
	{
		const diagnostics = await sendDiagnostics(compose);
		await test.info().attach('send diagnostics', {body: diagnostics, contentType: 'text/plain'});
		// first lines end up in the job summary: what the window showed and the JMAP errors
		throw new Error(`Send did not close the compose window within 30s (${e.message.split('\n')[0]})\n` + diagnostics);
	});
	watcher?.mark('compose closed');
	await checkDelivered(subject, watcher);
	return subject;
}

function markKnownFailure(sample : Sample, protocol : Protocol, title : string)
{
	const reason = knownFailure(sample, protocol, title);
	test.fail(!!reason, reason);
}

/** every sequence of actions up to DEPTH long */
function actionPaths(depth : number) : Action[][]
{
	if (depth === 0) return [];
	const shorter = actionPaths(depth - 1);
	return [...ACTIONS.map(a => [a]), ...shorter.filter(p => p.length === depth - 1).flatMap(p => ACTIONS.map(a => [...p, a]))];
}

/**
 * extra time a mail's checks take beyond a small one's: every attachment is downloaded and every
 * attached message opened, with its own attachments - a big forward chain takes minutes
 */
function extraTime(mail : MailExpect) : number
{
	return (mail.attachments ?? []).reduce((ms, a) => ms + 5_000 + (a.message ? 20_000 + extraTime(a.message) : 0), 0);
}

for (const sample of samples)
{
	const extra = extraTime(sample);
	test.describe(sample.name, () =>
	{
		test('preview', async({mail, protocol}) =>
		{
			test.setTimeout(120_000 + extra);
			markKnownFailure(sample, protocol, 'preview');
			await selectMessage(mail, sample.subject);
			await checkPreview(mail, sample, true);
		});

		test('popup', async({mail, protocol}) =>
		{
			test.setTimeout(120_000 + extra);
			markKnownFailure(sample, protocol, 'popup');
			await selectMessage(mail, sample.subject);
			await checkPopup(mail, sample, true);
		});

		test('source', async({mail, protocol}) =>
		{
			markKnownFailure(sample, protocol, 'source');
			await selectMessage(mail, sample.subject);
			await checkSource(mail, sample);
		});

		for (const path of actionPaths(DEPTH))
		{
			const title = path.join(' > ');
			test(title, async({mail, protocol}) =>
			{
				// each level checks compose and the received mail in preview and popup
				test.setTimeout(30_000 + (75_000 + 3 * extra) * path.length);
				markKnownFailure(sample, protocol, title);
				const tag = ` [e2e ${randomBytes(3).toString('hex')}]`;
				let current : MailExpect = sample;
				for (const [level, action] of path.entries())
				{
					await test.step(`${level + 1}: ${action} of "${current.subject}"`, async() =>
					{
						await selectMessage(mail, current.subject);
						const compose = await startAction(mail, current, action);
						await checkCompose(compose, composeExpect(action, current));
						const sentAfter = Date.now();
						const subject = await sendToMailbox(compose, level ? '' : tag);
						current = receivedExpect(action, current, subject, sentAfter);
					});
					await test.step(`received "${current.subject}"`, async() =>
					{
						// the Download menu is checked for being clickable in the sample's own tests
						await selectMessage(mail, current.subject);
						await checkPreview(mail, current, false);
						await checkPopup(mail, current, false);
						await checkSource(mail, current);
					});
				}
			});
		}
	});
}
