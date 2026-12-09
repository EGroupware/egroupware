import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import "./CalendarAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import {egw_registeredShortcuts, egw_shortcutIdx} from "../../../api/js/egw_action/egw_keymanager";
import {EGW_KEY_PAGE_DOWN, EGW_KEY_PAGE_UP} from "../../../api/js/egw_action/egw_action_constants";
import type {CalendarApp} from "../app";

/** See ComposeMeetingMail.test.ts for why app.ts is imported through its explicit source path. */
const APP_SOURCE = '/calendar/js/app.ts';

/**
 * Contract: CalendarApp._bindViewNavigation() / _unbindViewNavigation() - the PageUp / PageDown
 * shortcuts and the swipe that move the current view - belong to the main window's app.calendar only.
 *
 * Why it matters: the keyboard manager keeps one global handler per key. A private CalendarApp
 * (eg. of a calendar portlet on Home) must neither take the keys over nor remove them when it is
 * destroyed, or the main calendar loses its keys.
 *
 * Setup: bare Object.create(CalendarApp.prototype) objects with the few fields the methods read,
 * one of them set as window.app.calendar; a stub framework whose active app can be switched;
 * _scroll_animate is a sinon stub. The real keyboard manager's shortcut table is inspected.
 *
 * Pass criteria: only app.calendar registers the keys and binds the swipe; a private object's
 * unbind leaves both in place, the owner's removes them; the key handlers move the view only while
 * calendar is the active app, outside the list view and outside a dialog, and return false
 * otherwise; a horizontal swipe moves the view only when it starts in the current view and not on
 * an event or something scrolling horizontally, a one finger vertical swipe never.
 *
 * Environment: no network.
 */
describe('CalendarApp PageUp / PageDown shortcuts and swipe', () =>
{
	let CalendarAppClass : typeof CalendarApp;
	let main : any;
	let other : any;
	let activeApp : string;
	let savedCalendar : any;
	let savedGetFramework : any;

	const UP = egw_shortcutIdx(EGW_KEY_PAGE_UP, false, false, false);
	const DOWN = egw_shortcutIdx(EGW_KEY_PAGE_DOWN, false, false, false);
	const press = (idx : string) => egw_registeredShortcuts[idx].handler.call(egw_registeredShortcuts[idx].context);

	const make = () =>
	{
		const app = Object.create(CalendarAppClass.prototype);
		Object.assign(app, {
			appname: 'calendar',
			state: {view: 'week'},
			egw: {is_popup: () => false},
			_scroll_animate: sinon.stub(),
		});
		return app;
	};

	before(async function()
	{
		this.timeout(10000);
		CalendarAppClass = (await import(APP_SOURCE)).CalendarApp;
	});

	beforeEach(() =>
	{
		const w = window as any;
		savedCalendar = w.app.calendar;
		savedGetFramework = w.egw_getFramework;
		activeApp = 'calendar';
		w.egw_getFramework = () => ({activeApp: {name: activeApp}});
		main = make();
		other = make();
		w.app.calendar = main;
	});

	afterEach(() =>
	{
		const w = window as any;
		main._unbindViewNavigation();
		other._unbindViewNavigation();
		w.app.calendar = savedCalendar;
		w.egw_getFramework = savedGetFramework;
	});

	it('registers only from app.calendar', () =>
	{
		other._bindViewNavigation();
		assert.isFalse(UP in egw_registeredShortcuts, 'a private CalendarApp registered PageUp');
		assert.isFalse(DOWN in egw_registeredShortcuts, 'a private CalendarApp registered PageDown');

		main._bindViewNavigation();
		assert.isTrue(egw_registeredShortcuts[UP]?.context === main, 'PageUp not registered for app.calendar');
		assert.isTrue(egw_registeredShortcuts[DOWN]?.context === main, 'PageDown not registered for app.calendar');
	});

	it('does not register from a popup', () =>
	{
		main.egw.is_popup = () => true;
		main._bindViewNavigation();
		assert.isFalse(UP in egw_registeredShortcuts);
	});

	it('a private CalendarApp does not take the keys over or remove them', () =>
	{
		main._bindViewNavigation();
		other._bindViewNavigation();
		other._unbindViewNavigation();
		assert.isTrue(egw_registeredShortcuts[UP]?.context === main, 'PageUp lost or taken over');
		assert.isTrue(egw_registeredShortcuts[DOWN]?.context === main, 'PageDown lost or taken over');

		main._unbindViewNavigation();
		assert.isFalse(UP in egw_registeredShortcuts, 'owner did not unregister PageUp');
		assert.isFalse(DOWN in egw_registeredShortcuts, 'owner did not unregister PageDown');
	});

	it('a new app.calendar registers again after the previous one unregistered, once', () =>
	{
		main._bindViewNavigation();
		main._unbindViewNavigation();
		const next = make();
		(window as any).app.calendar = next;
		next._bindViewNavigation();
		next._bindViewNavigation();
		assert.isTrue(egw_registeredShortcuts[UP]?.context === next);
		assert.isTrue(press(DOWN) === true);
		assert.equal(next._scroll_animate.callCount, 1, 'one press moved more than one step');
		next._unbindViewNavigation();
	});

	it('a held key moves the view once, each new press moves it again', () =>
	{
		main._bindViewNavigation();
		const release = (key : string) => window.dispatchEvent(new KeyboardEvent("keyup", {key: key, bubbles: true}));

		assert.isTrue(press(DOWN) === true);
		assert.isTrue(press(DOWN) === true, 'the repeat of a held key was not taken');
		assert.isTrue(press(DOWN) === true);
		assert.equal(main._scroll_animate.callCount, 1, 'a held key moved more than one step');

		release("PageUp");
		press(DOWN);
		assert.equal(main._scroll_animate.callCount, 1, 'releasing the other key ended the hold');

		release("PageDown");
		press(DOWN);
		release("PageDown");
		press(DOWN);
		assert.equal(main._scroll_animate.callCount, 3, 'a new press did not move');

		window.dispatchEvent(new Event("blur"));
		press(DOWN);
		assert.equal(main._scroll_animate.callCount, 4, 'a key held when the window lost focus stayed held');
		main._unbindViewNavigation();
	});

	it('moves the view only while calendar is active, outside the list view and dialogs', () =>
	{
		main._bindViewNavigation();

		assert.isTrue(press(DOWN) === true);
		assert.isTrue(press(UP) === true);
		assert.deepEqual(main._scroll_animate.args, [["down", 1], ["up", -1]]);
		main._scroll_animate.resetHistory();

		main.state.view = 'listview';
		assert.isTrue(press(DOWN) === false, 'list view: handler took the key');
		main.state.view = 'week';

		activeApp = 'addressbook';
		assert.isTrue(press(DOWN) === false, 'other app active: handler took the key');
		activeApp = 'calendar';

		// Focus inside a dialog: an element of an inert document, so the dialog is not upgraded
		const inert = new DOMParser().parseFromString('<et2-dialog><button></button></et2-dialog>', 'text/html');
		const button = inert.querySelector('button');
		Object.defineProperty(document, 'activeElement', {configurable: true, get: () => button});
		try
		{
			assert.isTrue(press(DOWN) === false, 'focus in a dialog: handler took the key');
		}
		finally
		{
			delete (document as any).activeElement;
		}

		assert.equal(main._scroll_animate.callCount, 0);
	});

	describe('swipe', () =>
	{
		let appElement : HTMLElement;
		let viewContainer : HTMLElement;
		let savedEtemplates : any;

		/** what tapAndSwipe passes to its swipe callback for a touch that started on target */
		const swipe = (app : any, target : Element, direction : string, fingers = 1) =>
		{
			const path : EventTarget[] = [];
			for(let node : Node = target; node; node = node.parentNode)
			{
				path.push(node);
			}
			path.push(window);
			app._swipe.options.swipe.call(app._swipe, {composedPath: () => path}, direction, 150, fingers);
		};

		beforeEach(() =>
		{
			appElement = document.createElement('div');
			viewContainer = document.createElement('div');
			viewContainer.innerHTML = '<div class="calendar_calTimeGrid"><span>day</span></div>';
			appElement.append(viewContainer);
			document.body.append(appElement);
			savedEtemplates = CalendarAppClass.views.week.etemplates;
			CalendarAppClass.views.week.etemplates = [{DOMContainer: viewContainer}];
		});

		afterEach(() =>
		{
			CalendarAppClass.views.week.etemplates = savedEtemplates;
			appElement.remove();
		});

		it('is bound only by app.calendar, and only unbound by it', () =>
		{
			const removeSpy = sinon.spy(appElement, 'removeEventListener');
			other._bindViewNavigation(appElement);
			assert.isTrue(other._swipe === null || other._swipe === undefined, 'a private CalendarApp bound a swipe');

			main._bindViewNavigation(appElement);
			main._bindViewNavigation(appElement);
			assert.isTrue(main._swipe?.element === appElement, 'app.calendar did not bind its swipe');
			const bound = main._swipe;

			other._unbindViewNavigation();
			assert.isTrue(main._swipe === bound, 'a private CalendarApp unbound the swipe');
			assert.equal(removeSpy.callCount, 0);

			main._unbindViewNavigation();
			assert.isTrue(main._swipe === null, 'owner did not unbind its swipe');
			assert.equal(removeSpy.callCount, 4, 'not all touch listeners removed');
		});

		it('a horizontal swipe on the view moves it, left forward and right back', () =>
		{
			main._bindViewNavigation(appElement);
			const day = viewContainer.querySelector('span');
			const grid = viewContainer.querySelector('.calendar_calTimeGrid');
			swipe(main, day, 'left');
			swipe(main, day, 'right');
			assert.equal(main._scroll_animate.callCount, 2);
			assert.isTrue(main._scroll_animate.thisValues.every(t => t === grid), 'not animated on the grid');
			assert.deepEqual(main._scroll_animate.args, [["right", 1], ["left", -1]]);
		});

		it('does not move the view for a one finger vertical swipe, outside the view, in list view, a dialog, on an event or in another app', () =>
		{
			main._bindViewNavigation(appElement);
			const day = viewContainer.querySelector('span');

			swipe(main, day, 'up');
			swipe(main, day, 'down');

			const outside = document.createElement('div');
			appElement.append(outside);
			swipe(main, outside, 'left');

			main.state.view = 'listview';
			swipe(main, day, 'left');
			main.state.view = 'week';

			activeApp = 'addressbook';
			swipe(main, day, 'left');
			activeApp = 'calendar';

			const dialog = document.createElement('sl-dialog');
			const inDialog = document.createElement('span');
			dialog.append(inDialog);
			viewContainer.append(dialog);
			swipe(main, inDialog, 'left');

			const calEvent = document.createElement('div');
			calEvent.className = 'calendar_calEvent';
			const eventText = document.createElement('span');
			calEvent.append(eventText);
			viewContainer.append(calEvent);
			swipe(main, eventText, 'left');

			assert.equal(main._scroll_animate.callCount, 0);

			swipe(main, day, 'up', 2);
			assert.equal(main._scroll_animate.callCount, 1, 'two finger vertical swipe did not move the view');
		});

		it('leaves a horizontal swipe to something that scrolls horizontally', () =>
		{
			main._bindViewNavigation(appElement);
			const scroller = document.createElement('div');
			scroller.style.cssText = 'overflow-x: auto; width: 5em;';
			scroller.innerHTML = '<div style="width: 50em">wide</div>';
			viewContainer.append(scroller);
			swipe(main, scroller.firstElementChild, 'left');
			assert.equal(main._scroll_animate.callCount, 0);
		});
	});
});
