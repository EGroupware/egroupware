import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import {tapAndSwipe} from "../tapandswipe";

/**
 * Contract: tapAndSwipe listens for 'scroll' on the elements a touch goes through only while that
 * touch lasts, with one listener per element, and destroy() leaves no listener of it behind.
 *
 * Why it matters: the elements a touch goes through include long-lived ones (body, html, the
 * framework's own elements). A listener left on one of them keeps the tapAndSwipe object, its
 * callbacks and its element reachable for as long as that ancestor lives.
 *
 * Setup: a small tree (scroller > bound element > child) in document.body. Touches are plain
 * bubbling, composed Events with `touches` / `changedTouches` defined on them, as desktop browsers
 * do not all offer a TouchEvent constructor. addEventListener / removeEventListener of EventTarget
 * are wrapped to keep a ledger of the live 'scroll' listeners per element, counting a repeated
 * identical listener once, as the browser does.
 *
 * Pass criteria: during a touch every element on its path has exactly one 'scroll' listener,
 * however many touches started; after touchend, touchcancel or destroy() the ledger is empty; and
 * tap, swipe and the "scrolled, so no swipe" detection give the same callbacks as always.
 *
 * Environment: no network. Fake timers, as a tap is reported 100ms after its touchend.
 */
describe('tapAndSwipe', () =>
{
	let scroller : HTMLElement;
	let element : HTMLElement;
	let child : HTMLElement;
	let clock : sinon.SinonFakeTimers;
	let instance : tapAndSwipe;
	// live 'scroll' listeners per element
	let ledger : Map<EventTarget, Set<any>>;
	// every addEventListener('scroll', ...) call, including ones the browser ignores as repeated
	let addCalls : number;
	let originalAdd : typeof EventTarget.prototype.addEventListener;
	let originalRemove : typeof EventTarget.prototype.removeEventListener;

	const touch = (type : string, target : Element, x : number, y : number, fingers = 1) =>
	{
		const event = new Event(type, {bubbles: true, composed: true, cancelable: true});
		const point = {pageX: x, pageY: y, clientX: x, clientY: y, target: target};
		Object.defineProperty(event, 'changedTouches', {value: [point]});
		Object.defineProperty(event, 'touches', {value: type == 'touchstart' ? new Array(fingers).fill(point) : []});
		target.dispatchEvent(event);
		return event;
	};
	const liveListeners = () => Array.from(ledger.values()).reduce((sum, set) => sum + set.size, 0);

	beforeEach(() =>
	{
		scroller = document.createElement('div');
		scroller.style.cssText = 'height: 5em; overflow: auto;';
		element = document.createElement('div');
		element.style.cssText = 'height: 50em;';
		child = document.createElement('span');
		child.textContent = 'touch me';
		element.append(child);
		scroller.append(element);
		document.body.append(scroller);

		ledger = new Map();
		addCalls = 0;
		originalAdd = EventTarget.prototype.addEventListener;
		originalRemove = EventTarget.prototype.removeEventListener;
		EventTarget.prototype.addEventListener = function(type, listener, ...rest)
		{
			if(type == 'scroll')
			{
				addCalls++;
				if(!ledger.has(this))
				{
					ledger.set(this, new Set());
				}
				ledger.get(this).add(listener);
			}
			return originalAdd.call(this, type, listener, ...rest);
		};
		EventTarget.prototype.removeEventListener = function(type, listener, ...rest)
		{
			if(type == 'scroll' && ledger.get(this)?.delete(listener) && !ledger.get(this).size)
			{
				ledger.delete(this);
			}
			return originalRemove.call(this, type, listener, ...rest);
		};
		clock = sinon.useFakeTimers();
	});

	afterEach(() =>
	{
		clock.restore();
		instance?.destroy();
		instance = null;
		EventTarget.prototype.addEventListener = originalAdd;
		EventTarget.prototype.removeEventListener = originalRemove;
		scroller.remove();
	});

	it('listens for scroll once per element on the path of a touch, up to <html>', () =>
	{
		instance = new tapAndSwipe(element);
		touch('touchstart', child, 10, 10);

		for(const node of [child, element, scroller, document.body, document.documentElement])
		{
			assert.equal(ledger.get(node)?.size, 1, 'expected one scroll listener on ' + node.nodeName);
		}
		assert.equal(liveListeners(), 5, 'scroll listeners on something off the path of the touch');
	});

	it('does not add more scroll listeners for further touches starting before the first ended', () =>
	{
		instance = new tapAndSwipe(element);
		touch('touchstart', child, 10, 10);
		touch('touchstart', child, 20, 10, 2);
		touch('touchstart', child, 30, 10, 3);

		assert.equal(liveListeners(), 5, 'scroll listeners piled up over three touches');
	});

	it('has no scroll listener left after each of many touches ended', () =>
	{
		instance = new tapAndSwipe(element);
		for(let i = 0; i < 10; i++)
		{
			touch('touchstart', child, 10, 10);
			touch('touchend', child, 10, 10);
			assert.equal(liveListeners(), 0, 'scroll listeners left after touch ' + (i + 1));
		}
		assert.isAbove(addCalls, 0, 'the touches never listened for scroll, so this proves nothing');
	});

	it('has no scroll listener left after a cancelled touch', () =>
	{
		instance = new tapAndSwipe(element);
		touch('touchstart', child, 10, 10);
		touch('touchcancel', child, 10, 10);

		assert.equal(liveListeners(), 0, 'scroll listeners left after touchcancel');
	});

	it('destroy() during a touch removes its scroll listeners, also from body and <html>', () =>
	{
		instance = new tapAndSwipe(element);
		touch('touchstart', child, 10, 10);
		instance.destroy();

		assert.isFalse(ledger.has(document.body), 'scroll listener left on body');
		assert.isFalse(ledger.has(document.documentElement), 'scroll listener left on <html>');
		assert.equal(liveListeners(), 0, 'scroll listeners left after destroy()');

		// and the touch listeners are gone too: a new touch does nothing
		touch('touchstart', child, 10, 10);
		assert.equal(liveListeners(), 0, 'destroyed object still reacts to touchstart');
	});

	it('reports a tap, and a swipe with its direction, distance and number of fingers', () =>
	{
		const tap = sinon.stub();
		const swipe = sinon.stub();
		instance = new tapAndSwipe(element, {tap, swipe});

		touch('touchstart', child, 10, 10);
		touch('touchend', child, 10, 10);
		clock.tick(100);
		assert.equal(tap.callCount, 1, 'tap not reported');
		assert.equal(swipe.callCount, 0, 'tap reported as swipe');

		touch('touchstart', child, 300, 10, 2);
		touch('touchend', child, 50, 10);
		clock.tick(100);
		assert.equal(swipe.callCount, 1, 'swipe not reported');
		assert.deepEqual(swipe.firstCall.args.slice(1), ['left', 250, 2]);
		assert.equal(tap.callCount, 1, 'swipe reported as tap');

		touch('touchstart', child, 10, 10);
		touch('touchend', child, 10, 300);
		assert.deepEqual(swipe.secondCall?.args.slice(1), ['down', 290, 1]);
	});

	it('reports no swipe for a touch that scrolled something inside its element', () =>
	{
		const swipe = sinon.stub();
		// bound to the scroller's parent, so the scroller is inside the bound element
		instance = new tapAndSwipe(document.body, {swipe});
		scroller.scrollTop = 20;
		assert.equal(scroller.scrollTop, 20, 'fixture does not scroll, so this proves nothing');

		touch('touchstart', child, 10, 300);
		scroller.scrollTop = 200;
		touch('touchend', child, 10, 10);
		assert.equal(swipe.callCount, 0, 'swipe reported though the touch scrolled');

		// same movement without scrolling is a swipe
		touch('touchstart', child, 10, 300);
		touch('touchend', child, 10, 10);
		assert.equal(swipe.callCount, 1, 'swipe not reported for a touch that did not scroll');
	});
});
