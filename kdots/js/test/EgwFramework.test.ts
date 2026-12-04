import {assert, fixture, html} from "@open-wc/testing";
import * as sinon from "sinon";
import {setupEgwFrameworkTests} from "./EgwFrameworkTestSetup"
import '../EgwFramework';
import {EgwFramework} from '../EgwFramework';
import {EgwFrameworkApp} from '../EgwFrameworkApp';
import * as egwGlobal from "../../../api/js/jsapi/egw_global";
// egw_global.js hands out the egw it saw when it was first imported.  Its .d.ts only
// declares globals, so the export has to be reached without types.
const egw = (<any>egwGlobal).egw;

// Create common stubs that will be used across tests.  Callable, because the widgets an app pulls
// in reach their own instance through egw(appname) rather than the global object.
const egwStub : any = function() { return egwStub; };
Object.assign(egwStub, {
	// Stand-in for egw's window, not the real one: framework has to start out unclaimed for each
	// test, and top/self being undefined (ie. equal) is what marks this as the top-level window
	window: {
		opener: null,
		egw_ready: Promise.resolve(),
		framework: null,
		document: document
	},
	lang: sinon.stub().callsFake(t => t),
	// read in EgwFramework's constructor, so it has to be here before the first fixture()
	getSessionItem: sinon.stub().returns(null),
	setSessionItem: sinon.stub(),
	preference: sinon.stub().resolves(""),
	set_preference: sinon.stub(),
	add_timer: sinon.stub(),
	link_quick_add: sinon.stub(),
	onLogout_timer: sinon.stub().resolves(),
	open_link: sinon.stub(),
	open: sinon.stub(),
	openPopup: sinon.stub(),
	openDialog: sinon.stub(),
	jsonq: sinon.stub().resolves(undefined),
	jsonEncode: sinon.stub().callsFake(v => JSON.stringify(v)),
	app: sinon.stub().returns(null),
	app_name: sinon.stub().returns("api"),
	config: sinon.stub().returns(null),
	debug: sinon.stub(),
	webserverUrl: "",
	user: sinon.stub().returns({preferences: {}}),
	debug_level: sinon.stub().returns(0),
	link_get_registry: sinon.stub().returns(null),
	tooltipBind: sinon.stub(),
	tooltipUnbind: sinon.stub(),
	image: sinon.stub().returns(""),
	registerJSONPlugin: sinon.stub()
});

describe('EgwFramework', () =>
{
	setupEgwFrameworkTests();
	let element : EgwFramework;
	let sandbox : sinon.SinonSandbox;

	beforeEach(async() =>
	{
		sandbox = sinon.createSandbox();
		// EgwFramework makes itself the global framework on connect, so each test has to start
		// without the previous one's element still sitting there
		egwStub.window.framework = null;
		egwStub.registerJSONPlugin.resetHistory();
		// EgwFramework reaches egw two different ways: window.egw of the moment (get egw()) and
		// the binding egw_global.js captured when it was first imported (its constructor).  Those
		// are not the same object under the test runner, so both have to be stubbed.
		(window as any).egw = egwStub;
		Object.assign(egw, egwStub);

		element = await fixture(html`
            <egw-framework>
                <div slot="header">Header content</div>
                <div slot="status">Status content</div>
            </egw-framework>
		`);
	});

	afterEach(() =>
	{
		sandbox.restore();
	});

	// Make sure it works
	it("renders", async() =>
	{
		assert.ok(element);
		assert.instanceOf(element, EgwFramework);
	});

	it('has correct default properties', () =>
	{
		assert.equal(element.layout, 'default');
		assert.isArray(element.applicationList);
		assert.isEmpty(element.applicationList);
	});

	it('loads an app correctly', async() =>
	{
		// Setup test data
		const testApp = {
			name: 'test-app',
			internalName: 'test',
			url: 'https://test.app',
			title: 'Test App',
			icon: 'https://test.app/icon.png',
			status: '1',
			openOnce: '',
			features: {}
		};
		element.applicationList = [testApp];

		// Test loading the app
		const app = element.loadApp('test-app', true);

		assert.instanceOf(app, EgwFrameworkApp);
		assert.equal(app.getAttribute('name'), 'test');
		assert.equal(app.getAttribute('id'), 'test-app');
		assert.equal(app.url, 'https://test.app');
		assert.equal(app.title, 'Test App');
		assert.isTrue(app.hasAttribute('active'));
	});

	it('handles message plugin registration', async() =>
	{
		await element.getEgwComplete();

		assert.isTrue(egwStub.registerJSONPlugin.calledOnce);

		// Get the handler function that was registered
		const handler = egwStub.registerJSONPlugin.firstCall.args[0];

		// Test successful message handling
		assert.isTrue(handler('message', {
			data: {
				message: 'test message',
				type: 'info'
			}
		}));

		// Test error handling
		assert.throws(() =>
		{
			handler('message', {data: {}});
		}, 'Invalid parameters');
	});

	it('loads hidden apps on first update', async() =>
	{
		const hiddenApp = {
			name: 'status',
			status: '5',
			url: 'https://test.app/status',
			icon: '',
			title: 'Status',
			openOnce: '',
			features: {}
		};
		// firstUpdated() is what loads them, so the list has to be there before the element
		// connects, and the shared fixture has already been through its first update.  A second
		// framework in the same page needs the unclaimed-framework and initial-loader starting
		// state the first one consumed.
		egwStub.window.framework = null;
		document.body.insertAdjacentHTML("afterbegin", '<div id="egw_fw_firstload"></div>');
		const hidden = <EgwFramework>document.createElement("egw-framework");
		hidden.applicationList = [hiddenApp];
		document.body.append(hidden);
		await hidden.updateComplete;

		const app = hidden.querySelector('egw-app[name="status"]');
		assert.exists(app);
		assert.equal(app.getAttribute('id'), 'status');
		hidden.remove();
	});

	// FIXME: appending a bare egw-app here never finishes its update and the whole test file times
	// out - unlike loadApp()'s own append, which 'loads an app correctly' above exercises fine.
	// Whatever the app is waiting for, this stubbed-out framework never provides it.
	it.skip('gets application by name', () =>
	{
		const app = document.createElement('egw-app');
		app.setAttribute('name', 'test-app');
		element.appendChild(app);

		const found = element.getApplicationByName('test-app');
		assert.equal(found, app);
	});

	it('properly handles menuaction generation', () =>
	{
		const result = element.getMenuaction(
			'test',
			'menuaction=app.handler.method',
			'home'
		);

		// leading app must be the target app of the menuaction, not the hosting tab ('home')
		assert.equal(
			result,
			'app.kdots_framework.test.template.app.handler.method'
		);
	});

	it('falls back to given appName when there is no target menuaction', () =>
	{
		const result = element.getMenuaction('test', null, 'home');

		assert.equal(
			result,
			'home.kdots_framework.test.template'
		);
	});

	describe('restoreTabApps()', () =>
	{
		const tab = (name, internalName) => ({name, internalName, active: false});

		it('drops stored entry-tabs of apps the user has no run-rights for, and writes the pruned list back', async() =>
		{
			await element.getEgwComplete();
			const stored = {
				'addressbook-MTI=': tab('addressbook-MTI=', 'addressbook'),
				'admin-MTI=': tab('admin-MTI=', 'admin'),
				'constructor-MTI=': tab('constructor-MTI=', 'constructor'),
				'toString-MTI=': tab('toString-MTI=', undefined),
			};
			// "__proto__" can only get in through JSON.parse(), an object literal would set the prototype
			const json = JSON.stringify(stored).replace(/^\{/, '{"__proto__":{"name":"__proto__","internalName":"__proto__"},');
			// the global egw is shared by every test, put back what this one replaces
			const replaced = {getSessionItem: sinon.stub().returns(json), setSessionItem: sinon.stub(),
				user: sinon.stub().callsFake(field => field === 'apps' ? {addressbook: {}} : undefined)};
			const originals = {window: {}, bound: {}};
			for(const key of Object.keys(replaced))
			{
				originals.window[key] = egwStub[key];
				originals.bound[key] = egw[key];
			}
			Object.assign(egwStub, replaced);
			Object.assign(egw, replaced);
			(element as any)._tabApps = {};
			try
			{
				(element as any).restoreTabApps();
			}
			finally
			{
				Object.assign(egwStub, originals.window);
				Object.assign(egw, originals.bound);
			}
			const setSessionItem = replaced.setSessionItem;

			assert.deepEqual(Object.keys((element as any)._tabApps), ['addressbook-MTI=']);
			assert.isTrue(setSessionItem.calledOnce, "the refused tabs were not written back");
			assert.deepEqual(Object.keys(JSON.parse(setSessionItem.firstCall.args[2])), ['addressbook-MTI=']);
		});
	});

	describe('openPopup() in same-window mode', () =>
	{
		// The "open popups in the same window" preference and a narrow (mobile) viewport share one
		// branch, and the preference is the half a test can set.
		beforeEach(() =>
		{
			egwStub.preference.resolves("same_window");
			egwStub.openPopup.resetHistory();
			egwStub.openDialog.resetHistory();
			// openPopup() writes .framework onto whatever window it got back
			egwStub.openPopup.returns({});
		});

		it('opens a url without a menuaction in a real window', async() =>
		{
			// openDialog() used to get the whole url as its "menuaction", and the file never opened
			await element.openPopup('/webdav.php/home/someone/report.html', 800, 1024, '_blank',
				undefined, true, undefined, window);

			assert.isTrue(egwStub.openDialog.notCalled, 'openDialog() was handed a non-menuaction url');
			assert.isTrue(egwStub.openPopup.calledOnce);
			assert.equal(egwStub.openPopup.firstCall.args[0], '/webdav.php/home/someone/report.html');
		});

		it('opens a menuaction url as a dialog', async() =>
		{
			// An app has to be active: openPopup() puts the dialog inside it
			element.applicationList = [{
				name: 'test-app', internalName: 'test', url: 'https://test.app', title: 'Test App',
				icon: '', status: '1', openOnce: '', features: {}
			}];
			element.loadApp('test-app', true);
			const dialog = <any>document.createElement('div');
			dialog.updateComplete = Promise.resolve();
			egwStub.openDialog.resolves(dialog);

			await element.openPopup('/index.php?menuaction=app.handler.method', 800, 1024, '_blank',
				undefined, true, undefined, window);

			assert.isTrue(egwStub.openPopup.notCalled, 'a menuaction url should not need a window');
			assert.isTrue(egwStub.openDialog.calledOnceWith('app.handler.method'));
			assert.isTrue(dialog.classList.contains('egw-popup'));
		});
	});

	describe('openPopup() in same-window mode, with a stand-in dialog', () =>
	{
		const URL = '/index.php?menuaction=app.handler.method';
		const SIZE_KEY = 'egw_skeleton_size:app.handler.method';
		let css : HTMLStyleElement;
		let request : {promise : Promise<any>, resolve : Function, reject : Function};

		const standIn = () => document.querySelector('et2-dialog.egw-dialog-skeleton');
		const open = () => element.openPopup(URL, 800, 1024, '_blank', undefined, true, undefined, window);

		beforeEach(() =>
		{
			css = document.createElement('style');
			css.id = 'egw-skeleton-css';
			document.head.append(css);
			window.localStorage.setItem(SIZE_KEY, JSON.stringify({width: 600, height: 500}));
			egwStub.preference.resolves('same_window');
			egwStub.openDialog.resetHistory();
			request = <any>{};
			request.promise = new Promise((resolve, reject) => Object.assign(request, {resolve, reject}));
			egwStub.openDialog.returns(request.promise);
			element.applicationList = [{
				name: 'test-app', internalName: 'test', url: 'https://test.app', title: 'Test App',
				icon: '', status: '1', openOnce: '', features: {}
			}];
			element.loadApp('test-app', true);
		});
		afterEach(() =>
		{
			css.remove();
			window.localStorage.removeItem(SIZE_KEY);
			document.querySelectorAll('et2-dialog.egw-dialog-skeleton').forEach(e => e.remove());
		});

		it('draws the stand-in while the request is on its way, and hides the real dialog until it is handed over', async() =>
		{
			const opened = open();
			// the stand-in is there before the server has answered
			await new Promise(resolve => setTimeout(resolve, 20));
			assert.exists(standIn(), 'no stand-in while the request is pending');

			const dialog = <any>document.createElement('et2-dialog');
			request.resolve(dialog);
			await opened;
			document.body.append(dialog);
			await dialog.updateComplete;

			assert.isTrue(dialog.classList.contains('egw-popup'));
			// display:contents: what is hidden is the dialog's base part
			assert.equal(getComputedStyle(dialog.shadowRoot.querySelector('.dialog')).opacity, '0',
				'the real dialog must stay hidden until it has settled');
			dialog.remove();
			assert.exists(standIn());
		});

		it('takes the stand-in away when the request fails', async() =>
		{
			const opened = open();
			await new Promise(resolve => setTimeout(resolve, 20));
			assert.exists(standIn());

			request.reject(new Error('server said no'));
			let failed = false;
			await opened.catch(() => failed = true);

			assert.isTrue(failed, 'the error is still reported');
			assert.notExists(standIn());
		});

		it('takes the stand-in away when what comes back is not a dialog', async() =>
		{
			const opened = open();
			await new Promise(resolve => setTimeout(resolve, 20));

			request.resolve(<any>{classList: {add: sinon.stub()}});
			await opened.catch(() => {});

			assert.notExists(standIn());
		});

		it('draws none for a form it has not seen yet', async() =>
		{
			window.localStorage.removeItem(SIZE_KEY);
			const opened = open();
			await new Promise(resolve => setTimeout(resolve, 20));
			assert.notExists(standIn());

			const dialog = <any>document.createElement('et2-dialog');
			request.resolve(dialog);
			await opened;
			document.body.append(dialog);
			await dialog.updateComplete;
			assert.notEqual(getComputedStyle(dialog.shadowRoot.querySelector('.dialog')).opacity, '0',
				'without a stand-in the dialog is shown as before');
			dialog.remove();
		});
	});

	describe('print() of a popup window', () =>
	{
		// Popups share the main window's framework and call framework.print(window).  A same-origin
		// iframe stands in for the popup: a real Window that is not egw's window.
		let iframe : HTMLIFrameElement;
		let popup : any;
		let et2 : any;
		let widget : any;
		let deferred : {promise : Promise<void>, resolve : Function, reject : Function};

		beforeEach(async() =>
		{
			iframe = document.createElement('iframe');
			document.body.append(iframe);
			popup = iframe.contentWindow;
			popup.document.body.innerHTML = '<form id="app-edit" class="et2_container">Popup content</form>';
			popup.print = sinon.stub();

			deferred = <any>{};
			deferred.promise = new Promise((resolve, reject) => Object.assign(deferred, {resolve, reject}));
			widget = {afterPrint: sinon.stub()};
			et2 = {
				print: sinon.stub().returns([deferred.promise]),
				widgetContainer: {iterateOver: (callback, context) => callback.call(context, widget)}
			};
			popup.etemplate2 = {getById: sinon.stub().callsFake(id => id === 'app-edit' ? et2 : null)};
		});

		afterEach(() =>
		{
			iframe.remove();
		});

		// print() schedules the actual window.print() and the afterPrint() reset with the popup's
		// own timeouts.  Wait on the popup's timer queue too: timers of two windows have no order
		// between them, and under load Firefox ran this window's 0ms timeout before the popup's.
		const settle = (ms = 0) => new Promise(resolve => popup.setTimeout(resolve, ms));

		it('prepares the popup\'s etemplates, prints the popup once they are ready, then resets them', async() =>
		{
			const printed = element.print(popup);
			await settle();
			assert.isTrue(et2.print.calledOnce, "popup's etemplate was not asked to prepare for printing");
			assert.isTrue(popup.print.notCalled, 'popup was printed before its etemplate was ready');

			deferred.resolve();
			await printed;
			await settle();
			assert.isTrue(popup.print.calledOnce, 'popup was not printed');
			assert.isTrue(widget.afterPrint.notCalled, "popup's widgets were reset before printing");

			popup.dispatchEvent(new Event('afterprint'));
			await settle(150);
			assert.isTrue(widget.afterPrint.calledOnce, "popup's widgets were not reset after printing");
		});

		it('does not print the popup when preparing was canceled', async() =>
		{
			const printed = element.print(popup);
			deferred.reject();
			await printed;
			await settle(150);
			assert.isTrue(popup.print.notCalled, 'popup was printed although a print dialog was canceled');
			assert.isTrue(widget.afterPrint.calledOnce, "popup's widgets were not reset after canceling");
		});

		it('still prints the popup when a widget fails to prepare', async() =>
		{
			et2.print = sinon.stub().throws(new TypeError('broken beforePrint()'));
			await element.print(popup);
			await settle();
			assert.isTrue(popup.print.calledOnce, 'a widget failing to prepare stopped the popup from printing');

			popup.dispatchEvent(new Event('afterprint'));
			await settle(150);
			assert.isTrue(widget.afterPrint.calledOnce, "popup's widgets were not reset after printing");
		});

		it('prints the active application when given an event instead of a window', async() =>
		{
			// The header print button passes its click event
			await element.print(<any>new MouseEvent('click'));
			assert.isTrue(et2.print.notCalled, 'popup was prepared for printing without being asked to');
			assert.isTrue(popup.print.notCalled, 'popup was printed without being asked to');
		});
	});

	describe('message() from a popup', () =>
	{
		// A window of its own: the popup's document creates the alert, as it does for real
		const fakePopup = () =>
		{
			const created = [];
			const listeners : {[type : string] : Function} = {};
			const popup : any = {
				created,
				listeners,
				document: {
					createElement: () =>
					{
						const alert : any = document.createElement("div");
						alert.updateComplete = Promise.resolve(alert);
						alert.hide = sinon.stub();
						alert.restartAutoHide = sinon.stub();
						alert.toast = sinon.stub();
						created.push(alert);
						return alert;
					},
					body: {append: sinon.stub()}
				},
				addEventListener: (type : string, handler : Function) => { listeners[type] = handler; }
			};
			return popup;
		};

		it("shows the same message only once when it is reported several times at once", async() =>
		{
			// eg. apply in a popup reporting its message via refresh_opener() AND message() in the same response
			const popup = fakePopup();
			popup.document.body.append = (alert : HTMLElement) => document.body.append(alert);

			await Promise.all([
				element.message("Event saved.", "success", null, true, null, popup),
				element.message("Event saved.", "success", null, true, null, popup),
				element.message("Event saved.", "success", null, true, null, popup),
			]);

			assert.equal(popup.created.length, 1, "the same message was stacked");
			assert.equal(popup.created[0].restartAutoHide.callCount, 2, "the repeats did not restart the countdown");
			popup.created[0].remove();
		});

		it("forgets the alert when the popup goes away", async() =>
		{
			// Left in the framework's list, the alert keeps the whole closed popup alive in the main window
			const popup = fakePopup();
			await element.message("Draft saved", "success", null, true, null, popup);
			assert.isDefined((<any>element)._messages["Draft saved"], "alert was not tracked while the popup is open");

			popup.listeners.pagehide();

			assert.isUndefined((<any>element)._messages["Draft saved"], "alert of the closed popup is still referenced");
		});

		it("does not reuse the alert of a popup that is gone for the same message", async() =>
		{
			const popup = fakePopup();
			await element.message("Draft saved", "success", null, true, null, popup);
			const first = popup.created[0];

			// Popup is gone without its alert ever having been hidden: not attached to a document any more
			await element.message("Draft saved", "success", null, true, null, popup);

			assert.equal(popup.created.length, 2, "the stale alert was reused instead of showing the message again");
			assert.isTrue(first.restartAutoHide.notCalled, "countdown of an alert nobody can see was restarted");
			assert.notStrictEqual((<any>element)._messages["Draft saved"], first);
		});
	});
});
