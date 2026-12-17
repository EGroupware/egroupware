/**
 * The reactive controllers of the calendar views: VisibleSizeController, HiddenEventsController
 * and CalendarActionController
 *
 * Contract:
 * - VisibleSizeController reports a size only while its target has one (not in a hidden tab), once
 *   per frame for all changes, also for other observed elements, and lets go of its observer when
 *   the host is disconnected.
 * - HiddenEventsController reports elements that left the root's visible part above ("before") or
 *   below ("after"), and when they are back (null); one observer per root, rebuilt when the root
 *   changes, released when the host is disconnected; elements without a box are not reported.
 * - CalendarActionController creates the view's container object in the application's object
 *   manager only when asked, finds the event of a DOM event, works without any actions set, and
 *   removes its container when the host is disconnected.
 *
 * Why it matters: the views lay out, show "more events" indicators and open context menus through
 * these; an observer left behind keeps a closed view alive, a size reported while hidden lays a
 * view out for zero height.
 *
 * Setup: a small LitElement host per test.  For the action controller the stand-in egw of
 * calendarViewHarness.
 */
import {assert, fixture, html as testHtml} from "@open-wc/testing";
import {html, LitElement} from "lit";
import {frames, resetHarness, stubEgw, unstubEgw, until} from "./calendarViewHarness";
import {VisibleSizeController} from "../controllers/VisibleSizeController";
import {HiddenEventsController, HiddenSide} from "../controllers/HiddenEventsController";
import {CalendarActionController} from "../controllers/CalendarActionController";
import {egw_getObjectManager} from "../../../api/js/egw_action/egw_action";

class SizeHost extends LitElement
{
	calls : { width : number, height : number }[] = [];
	size = new VisibleSizeController(this, {
		target: () => this.shadowRoot?.querySelector(".box"),
		callback: (size) => this.calls.push(size)
	});

	render()
	{
		return html`<div class="box" style="height: 100%"></div>`;
	}
}

customElements.define("test-size-host", SizeHost);

class HiddenHost extends LitElement
{
	reports : [HiddenSide | null, string][] = [];
	watcher = new HiddenEventsController(this, {root: () => this.shadowRoot?.querySelector(".root")});

	render()
	{
		return html`
			<div class="root" style="height: 5em; overflow: auto">
				${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(i => html`<div class="item" id="i${i}" style="height: 2em">${i}</div>`)}
			</div>`;
	}

	watch()
	{
		this.shadowRoot.querySelectorAll(".item").forEach(item =>
			this.watcher.observe(item, (side, element) => this.reports.push([side, element.id])));
	}
}

customElements.define("test-hidden-host", HiddenHost);

class ActionHost extends LitElement
{
	readonly = false;
	actions = new CalendarActionController(<any>this);

	render()
	{
		return html`<div class="inner"><slot></slot></div>`;
	}
}

customElements.define("test-action-host", ActionHost);

describe("calendar view controllers", () =>
{
	describe("VisibleSizeController", () =>
	{
		it("reports the target's size once it has one, and changes once per frame", async() =>
		{
			const container = await fixture<HTMLElement>(testHtml`
				<div style="width: 20em; height: 10em"><test-size-host style="display: block; height: 100%"></test-size-host></div>`);
			const host = <SizeHost>container.firstElementChild;
			await until(() => host.calls.length > 0);
			assert.isTrue(host.size.visible);
			assert.lengthOf(host.calls, 1);
			assert.isAbove(host.calls[0].height, 0);
			container.style.height = "12em";
			await frames(1);
			container.style.height = "14em";
			await frames(3);
			assert.isAtMost(host.calls.length, 3);
			assert.approximately(host.calls[host.calls.length - 1].height, host.getBoundingClientRect().height, 1);
		});

		it("reports nothing while not displayed, and resolves whenVisible() when shown", async() =>
		{
			const container = await fixture<HTMLElement>(testHtml`
				<div style="display: none; height: 10em"><test-size-host style="display: block; height: 100%"></test-size-host></div>`);
			const host = <SizeHost>container.firstElementChild;
			let shown = false;
			host.size.whenVisible().then(() => shown = true);
			await frames(3);
			assert.isFalse(host.size.visible);
			assert.lengthOf(host.calls, 0);
			assert.isFalse(shown);
			container.style.display = "block";
			assert.isTrue(await until(() => shown && host.calls.length === 1));
		});

		it("reports changes of other observed elements", async() =>
		{
			const container = await fixture<HTMLElement>(testHtml`
				<div style="height: 10em"><test-size-host style="display: block; height: 100%"></test-size-host><div class="other" style="height: 1em"></div></div>`);
			const host = <SizeHost>container.firstElementChild;
			await until(() => host.calls.length > 0);
			const other = <HTMLElement>container.querySelector(".other");
			host.size.observe(other);
			await frames(2);
			const before = host.calls.length;
			other.style.height = "3em";
			assert.isTrue(await until(() => host.calls.length > before));
			assert.approximately(host.size.sizeOf(other).height, other.getBoundingClientRect().height, 1);
		});

		it("lets go of its observer when the host is disconnected", async() =>
		{
			const container = await fixture<HTMLElement>(testHtml`
				<div style="height: 10em"><test-size-host style="display: block; height: 100%"></test-size-host></div>`);
			const host = <SizeHost>container.firstElementChild;
			await until(() => host.calls.length > 0);
			host.remove();
			assert.isNull((<any>host.size).observer);
			assert.isFalse(host.size.visible);
			container.style.height = "20em";
			await frames(3);
			assert.lengthOf(host.calls, 1);
		});
	});

	describe("HiddenEventsController", () =>
	{
		it("reports elements below and above the visible part, and when they are back", async() =>
		{
			const host = await fixture<HiddenHost>(testHtml`<test-hidden-host></test-hidden-host>`);
			host.watch();
			await frames(3);
			const after = host.reports.filter(([side]) => side === "after").map(([, id]) => id);
			assert.includeMembers(after, ["i5", "i9"]);
			assert.notInclude(after, "i0");
			assert.strictEqual(host.watcher.sideOf(host.shadowRoot.querySelector("#i9")), "after");

			host.reports = [];
			host.shadowRoot.querySelector(".root").scrollTop = 10000;
			await frames(3);
			const back = host.reports.filter(([side]) => side === null).map(([, id]) => id);
			const before = host.reports.filter(([side]) => side === "before").map(([, id]) => id);
			assert.include(back, "i9");
			assert.include(before, "i0");
		});

		it("does not report elements without a box", async() =>
		{
			const host = await fixture<HiddenHost>(testHtml`<test-hidden-host></test-hidden-host>`);
			(<HTMLElement>host.shadowRoot.querySelector("#i9")).style.display = "none";
			host.watch();
			await frames(3);
			assert.notInclude(host.reports.map(([, id]) => id), "i9");
		});

		it("is released when the host is disconnected", async() =>
		{
			const host = await fixture<HiddenHost>(testHtml`<test-hidden-host></test-hidden-host>`);
			host.watch();
			await frames(2);
			assert.strictEqual(host.watcher.size, 10);
			host.remove();
			assert.strictEqual(host.watcher.size, 0);
			assert.isNull((<any>host.watcher).observer);
		});
	});

	describe("CalendarActionController", () =>
	{
		before(async() => await stubEgw());
		after(() => unstubEgw());
		beforeEach(() => resetHarness());

		it("creates its container only when asked, works without actions, and removes it on disconnect", async() =>
		{
			const host = await fixture<ActionHost>(testHtml`<test-action-host id="ctl_view"></test-action-host>`);
			const manager = egw_getObjectManager("calendar", true, 1);
			assert.isNull(manager.getObjectById("ctl_view", 1), "nothing before it is asked for");
			const container = host.actions.objectManager;
			assert.strictEqual(container.id, "ctl_view");
			assert.isTrue(manager.getObjectById("ctl_view", 1) === container, "in the application's object manager");
			assert.deepEqual(host.actions.actionLinks(<any>null), [], "no actions set: no links");
			host.remove();
			assert.isNull(manager.getObjectById("ctl_view", 1));
		});

		it("finds no target outside events, and opens no menu there", async() =>
		{
			const host = await fixture<ActionHost>(testHtml`<test-action-host id="ctl_view2"><span>x</span></test-action-host>`);
			let found = null;
			host.addEventListener("contextmenu", (e) => found = host.actions.findActionTarget(e), {capture: true, once: true});
			const event = new MouseEvent("contextmenu", {bubbles: true, composed: true, cancelable: true});
			host.querySelector("span").dispatchEvent(event);
			assert.isNull(found.target);
			assert.isNull(found.action);
			assert.isFalse(event.defaultPrevented, "the browser's menu stays");
		});
	});
});
