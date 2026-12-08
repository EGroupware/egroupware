import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import {Et2Nextmatch} from "../Et2Nextmatch";

/**
 * Contract under test:
 * - A hard reload arms Et2NextmatchDataProvider's fresh-known-uids override through
 *   `Et2Nextmatch._armForceFreshKnownUids()`, which watches the datagrid's
 *   `et2-loading-done` / `et2-loading-error` / `et2-loading-start` events and turns the
 *   override off FORCE_FRESH_KNOWN_UIDS_IDLE_MS after the grid last went idle.
 * - Arming again before that happened (hard reloads in quick succession) must not stack
 *   listeners: the datagrid carries at most one set of the three listeners, and they are all
 *   removed once the override is turned off.
 *
 * Setup strategy:
 * - Render a real `et2-nextmatch`, but point its `_datagrid` at a plain stand-in element
 *   whose add/removeEventListener keep a live set of the (type, listener) pairs added for the
 *   three loading events. The stand-in keeps the live grid's own loading events and timers
 *   out of the picture, so only the events the test dispatches reach the listeners.
 * - Stub the data provider's `setForceFreshKnownUids()` to record the override state.
 * - Stub window.setTimeout/clearTimeout so timers with the idle delay
 *   (FORCE_FRESH_KNOWN_UIDS_IDLE_MS) are held in a map instead of being scheduled; the test
 *   fires them itself ("the idle timeout elapsed"). All other timers go to the real
 *   functions. A sinon fake clock is deliberately not used: ticking it runs every other
 *   component's timers too, and a self-rescheduling one makes the tick never return.
 *
 * Pass criteria:
 * - After arming three times in a row (each time while the previous arm is still active),
 *   exactly three loading listeners (one per event type) are attached, and one dispatched
 *   `et2-loading-done` leaves exactly one pending turn-off.
 * - `et2-loading-start` cancels a pending turn-off, so the override stays on; after the next
 *   idle event and its timeout the override is off, turned off exactly once, and no loading
 *   listener is left on the datagrid.
 */

const egwStub = {
	lang: (label : string) => label,
	image: () => "",
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	preference: (_key? : string) => null as any,
	set_preference: () => {},
	app_name: () => "addressbook",
	link: (url : string) => url,
	uid: () => "nm-force-fresh-test",
	debug: () => {}
};
window.egw = function() { return egwStub; } as any;
Object.assign(window.egw, egwStub);

const LOADING_EVENTS = ["et2-loading-done", "et2-loading-error", "et2-loading-start"];
/** Et2Nextmatch.FORCE_FRESH_KNOWN_UIDS_IDLE_MS */
const IDLE_MS = (Et2Nextmatch as any).FORCE_FRESH_KNOWN_UIDS_IDLE_MS as number;

describe("Et2Nextmatch fresh-known-uids override arming", () =>
{
	let el : Et2Nextmatch;
	let grid : HTMLElement;
	let attached : Set<string>;
	let listenerIds : Map<any, number>;
	let overrideState : boolean[];
	let idleTimers : Map<number, () => void>;

	beforeEach(async() =>
	{
		el = new Et2Nextmatch();
		document.body.append(el);
		await el.updateComplete;

		// Stand-in for the datagrid; reload() is what the nextmatch's own first update still calls
		grid = Object.assign(document.createElement("div"), {reload: async() => {}});
		Object.defineProperty(el, "_datagrid", {get: () => grid, configurable: true});

		// Track the live set of loading listeners on the datagrid by (type, listener identity)
		attached = new Set();
		listenerIds = new Map();
		const idOf = (fn : any) =>
		{
			if(!listenerIds.has(fn))
			{
				listenerIds.set(fn, listenerIds.size);
			}
			return listenerIds.get(fn);
		};
		const originalAdd = grid.addEventListener.bind(grid);
		const originalRemove = grid.removeEventListener.bind(grid);
		sinon.stub(grid, "addEventListener").callsFake((type : string, fn : any, options? : any) =>
		{
			if(LOADING_EVENTS.includes(type))
			{
				attached.add(type + "#" + idOf(fn));
			}
			return originalAdd(type, fn, options);
		});
		sinon.stub(grid, "removeEventListener").callsFake((type : string, fn : any, options? : any) =>
		{
			if(LOADING_EVENTS.includes(type))
			{
				attached.delete(type + "#" + idOf(fn));
			}
			return originalRemove(type, fn, options);
		});

		overrideState = [];
		const provider = (el as any)._dataProvider;
		sinon.stub(provider, "setForceFreshKnownUids").callsFake((force : boolean) => {overrideState.push(force);});

		// Hold back the nextmatch's idle timers (the only ones using the idle delay) so the test
		// decides when they fire; every other timer passes through to the real ones
		idleTimers = new Map();
		const realSetTimeout = window.setTimeout.bind(window);
		const realClearTimeout = window.clearTimeout.bind(window);
		let nextId = -1;
		sinon.stub(window, "setTimeout").callsFake(((fn : Function, delay? : number, ...args : any[]) =>
		{
			if(delay !== IDLE_MS)
			{
				return realSetTimeout(fn as TimerHandler, delay, ...args);
			}
			const id = nextId--;
			idleTimers.set(id, () => fn(...args));
			return id;
		}) as any);
		sinon.stub(window, "clearTimeout").callsFake(((id? : number) =>
		{
			if(!idleTimers.delete(id))
			{
				realClearTimeout(id);
			}
		}) as any);
	});

	afterEach(() =>
	{
		sinon.restore();
		delete (el as any)._datagrid;
		el.remove();
	});

	/** Let every pending idle timeout elapse */
	function elapseIdleTimeouts()
	{
		const pending = [...idleTimers.values()];
		idleTimers.clear();
		pending.forEach(fn => fn());
	}

	it("keeps a single set of loading listeners when armed repeatedly, and removes it once the override is off", () =>
	{
		(el as any)._armForceFreshKnownUids();
		grid.dispatchEvent(new Event("et2-loading-done"));
		(el as any)._armForceFreshKnownUids();
		grid.dispatchEvent(new Event("et2-loading-done"));
		(el as any)._armForceFreshKnownUids();

		assert.equal(attached.size, LOADING_EVENTS.length,
			"exactly one listener per loading event type should be attached after re-arming: " + [...attached].join(", "));
		assert.equal(idleTimers.size, 0, "re-arming should cancel the previous arm's pending turn-off");
		assert.equal(overrideState[overrideState.length - 1], true, "override should be on after arming");

		// One idle event leaves exactly one pending turn-off, not one per earlier arm
		grid.dispatchEvent(new Event("et2-loading-done"));
		assert.equal(idleTimers.size, 1, "a single et2-loading-done should leave a single pending turn-off");

		// A new page starting inside the idle window keeps the override on
		grid.dispatchEvent(new Event("et2-loading-start"));
		assert.equal(idleTimers.size, 0, "et2-loading-start should cancel the pending turn-off");
		elapseIdleTimeouts();
		assert.equal(overrideState[overrideState.length - 1], true, "override should stay on while a page is loading");
		assert.equal(attached.size, LOADING_EVENTS.length, "listeners stay attached while the override is on");

		// Going idle again turns it off once the idle timeout elapsed, and releases the listeners
		grid.dispatchEvent(new Event("et2-loading-done"));
		assert.equal(overrideState[overrideState.length - 1], true, "override should still be on before the idle timeout");
		elapseIdleTimeouts();
		assert.equal(overrideState[overrideState.length - 1], false, "override should be off after the idle timeout");
		assert.equal(attached.size, 0, "no loading listener should be left on the datagrid: " + [...attached].join(", "));
		assert.equal(overrideState.filter(f => f === false).length, 1, "override should be turned off exactly once");

		// Later loading events no longer touch the override
		grid.dispatchEvent(new Event("et2-loading-done"));
		assert.equal(idleTimers.size, 0, "no turn-off should be scheduled once disarmed");
	});

	it("turns the override off after an et2-loading-error went idle", () =>
	{
		(el as any)._armForceFreshKnownUids();
		grid.dispatchEvent(new Event("et2-loading-error"));
		elapseIdleTimeouts();

		assert.deepEqual(overrideState, [true, false]);
		assert.equal(attached.size, 0, "no loading listener should be left on the datagrid");
	});
});
