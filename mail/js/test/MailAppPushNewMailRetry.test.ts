import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
// both of these have to come before "../app" - see MailAppImportStub's own docblock
import "./MailAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import {MailApp} from "../app";
import {MailJmap} from "../jmap";

/**
 * A push about a new mail can arrive before the mail server shows the message to us, eg. when several mails are
 * delivered within a few seconds. The list then gets no row for it and nothing asks again.
 *
 * Only a mail a push announced AND the server answered not to have is asked for once more: MailApp.push() announces
 * it (MailJmap.expectNewMail()), the fetch reporting it missing schedules MailApp.retryMissingNewMail().
 */
const rowId = (uid : string) => '5::7::' + btoa('INBOX') + '::' + uid;

function createMailApp()
{
	const state = {selectedFolder: '7::INBOX'};
	const nm = {getValue: () => ({selectedFolder: state.selectedFolder}), refresh: sinon.spy()};
	const foldertree = {getValue: () => '7::INBOX', getNode: () => null};
	const jmap = {expectNewMail: sinon.spy()};
	const app = Object.create(MailApp.prototype) as MailApp;
	Object.defineProperty(app, 'jmap', {value: jmap});
	Object.assign(app, {
		appname: 'mail',
		egw: {preference: () => 'never'},
		et2: {getWidgetById: (id : string) => id === 'nm[foldertree]' ? foldertree : id === 'nm' ? nm : null},
		push_active: {},
	});
	return {app, nm, jmap, state};
}

/**
 * A MailJmap for profile "7", whose server only has the given emails
 */
function createJmap(emailIds : string[], fail = false)
{
	const app = {
		egw: {user: () => 5, lang: (label : string) => label, preference: () : any => null, message: () => {}},
		getCustomLabels: () => ({}),
		getRowLabelTags: () : any[] => [],
		retryMissingNewMail: sinon.spy(),
	};
	const jmap = new MailJmap(app as unknown as MailApp);
	(jmap as any).tokens['7'] = {
		sessionUrl: 'https://example.com', accountId: 'ca', access_token: 'tok',
		expires_at: Date.now() + 100000, isLocal: false, customLabels: {},
	};
	(jmap as any).clients['7'] = {
		requestMany: async(buildFn : (t : any) => any) =>
		{
			if (fail) throw new Error('network down');
			let ids : string[] = [];
			const result = buildFn({Email: {get: (args : any) : any => { ids = args.ids; return null; }}, Mailbox: {get: () : any => null}});
			if ('emails' in (result ?? {}))
			{
				return [{emails: {list: ids.filter(id => emailIds.includes(id)).map(id => ({
					id, subject: 's', keywords: {}, size: 1, receivedAt: '2026-01-01T00:00:00Z', sentAt: '2026-01-01T00:00:00Z',
					from: [], to: [], cc: [], bcc: [], hasAttachment: false,
				}))}}];
			}
			return [{mailbox: {list: [{role: null}]}}];
		},
	};
	return {jmap, retry: app.retryMissingNewMail};
}

describe("MailApp.push() - new mail", () =>
{
	const globals = <any>window;
	let hadFramework : boolean, oldEgw : any;

	beforeEach(() =>
	{
		// push() notifies about new mail through these globals
		hadFramework = 'egw_getFramework' in globals;
		oldEgw = globals.egw;
		if (!hadFramework) globals.egw_getFramework = () => null;
		globals.egw = Object.assign(oldEgw || {}, {lang: (phrase : string) => phrase});
	});
	afterEach(() =>
	{
		if (!hadFramework) delete globals.egw_getFramework;
		globals.egw = oldEgw;
	});

	it("announces the mail before fetching it, and schedules no retry itself", () =>
	{
		const clock = sinon.useFakeTimers();
		try
		{
			const {app, nm, jmap} = createMailApp();
			app.push(<any>{
				app: 'mail', id: rowId('42'), type: 'add',
				acl: {folder: 'INBOX', event: 'MessageNew', from: 'a@example.org', subject: 'Hi', snippet: ''}, account_id: 0
			});

			assert.deepEqual(jmap.expectNewMail.firstCall.args, [rowId('42'), '7::INBOX']);
			assert.isTrue(jmap.expectNewMail.calledBefore(nm.refresh));

			clock.tick(10 * MailApp.NEW_MAIL_RETRY_DELAY);
			assert.equal(nm.refresh.callCount, 1, "nothing asks again unless the server reported the mail missing");
		}
		finally
		{
			clock.restore();
		}
	});
});

describe("MailJmap - a row the server does not have", () =>
{
	it("is retried, if a push announced it as new mail - but only once", async() =>
	{
		const {jmap, retry} = createJmap([]);
		jmap.expectNewMail(rowId('42'), '7::INBOX');

		await (jmap as any).fetchRealRows([rowId('42')], false);
		assert.deepEqual(retry.args, [[rowId('42'), '7::INBOX']]);

		await (jmap as any).fetchRealRows([rowId('42')], false);
		assert.equal(retry.callCount, 1, "still missing on the retry: given up");
	});

	it("is not retried without a push announcing it, eg. a deleted mail's row", async() =>
	{
		const {jmap, retry} = createJmap([]);

		await (jmap as any).fetchRealRows([rowId('42')], false);
		assert.equal(retry.callCount, 0);
	});

	it("only the missing ones of several announced mails are retried", async() =>
	{
		const {jmap, retry} = createJmap(['42']);
		jmap.expectNewMail([rowId('42'), rowId('43')], '7::INBOX');

		const result = await (jmap as any).fetchRealRows([rowId('42'), rowId('43')], false);
		assert.lengthOf(result.order, 1);
		assert.deepEqual(retry.args, [[rowId('43'), '7::INBOX']]);
	});

	it("an announced mail the server returned is not retried when it is gone later", async() =>
	{
		const {jmap, retry} = createJmap(['42']);
		jmap.expectNewMail(rowId('42'), '7::INBOX');
		await (jmap as any).fetchRealRows([rowId('42')], false);

		const later = createJmap([]);
		(jmap as any).clients['7'] = (later.jmap as any).clients['7'];
		await (jmap as any).fetchRealRows([rowId('42')], false);
		assert.equal(retry.callCount, 0);
	});

	it("a failed request is no answer about the mail: no retry", async() =>
	{
		const {jmap, retry} = createJmap([], true);
		jmap.expectNewMail(rowId('42'), '7::INBOX');

		await (jmap as any).fetchRealRows([rowId('42')], false);
		assert.equal(retry.callCount, 0);
	});
});

describe("MailApp.retryMissingNewMail()", () =>
{
	let clock : sinon.SinonFakeTimers;

	beforeEach(() => clock = sinon.useFakeTimers());
	afterEach(() => clock.restore());

	it("asks for the mail again after the delay", () =>
	{
		const {app, nm} = createMailApp();
		app.retryMissingNewMail(rowId('42'), '7::INBOX');
		assert.equal(nm.refresh.callCount, 0);

		clock.tick(MailApp.NEW_MAIL_RETRY_DELAY);
		assert.deepEqual(nm.refresh.args, [[rowId('42'), 'add']]);
	});

	it("leaves the list alone once it displays another folder", () =>
	{
		const {app, nm, state} = createMailApp();
		app.retryMissingNewMail(rowId('42'), '7::INBOX');
		state.selectedFolder = '7::Archive';

		clock.tick(MailApp.NEW_MAIL_RETRY_DELAY);
		assert.equal(nm.refresh.callCount, 0);
	});
});
