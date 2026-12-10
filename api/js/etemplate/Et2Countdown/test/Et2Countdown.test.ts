/**
 * Test file for Etemplate webComponent Countdown
 */
import {assert, elementUpdated, fixture, html} from "@open-wc/testing";
import * as sinon from "sinon";
import {et2_arrayMgr} from "../../et2_core_arrayMgr";
import "../Et2Countdown";
import type {Et2Countdown} from "../Et2Countdown";

// Stub global egw
// @ts-ignore
const egw = {
	debug: () => {},
	lang: i => i + "",
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	webserverUrl: ""
};
window.egw = function() {return egw};
Object.assign(window.egw, egw);

/**
 * Text shown for each visible unit
 */
function units(element : Et2Countdown) : string[]
{
	return Array.from(element.shadowRoot.querySelectorAll("[part~=unit]")).map(u => u.textContent.trim());
}

describe("Et2Countdown", () =>
{
	let clock : sinon.SinonFakeTimers;

	beforeEach(() =>
	{
		clock = sinon.useFakeTimers({now: new Date("2026-12-10T12:00:00Z"), toFake: ["Date", "setInterval", "clearInterval"]});
	});
	afterEach(() =>
	{
		clock.restore();
	});

	it("shows nothing without a value", async() =>
	{
		const element = await fixture<Et2Countdown>(html`<et2-countdown></et2-countdown>`);

		assert.deepEqual(units(element), []);
	});

	it("shows the time left, without leading empty units", async() =>
	{
		const element = await fixture<Et2Countdown>(html`<et2-countdown></et2-countdown>`);
		element.set_value(2 * 3600 + 5 * 60 + 7);
		await elementUpdated(element);

		assert.deepEqual(units(element), ["2h", "5m", "7s"]);

		clock.tick(8000);
		await elementUpdated(element);
		assert.deepEqual(units(element), ["2h", "4m", "59s"]);
	});

	it("shows the empty units and the whole words when asked", async() =>
	{
		const element = await fixture<Et2Countdown>(html`<et2-countdown showEmpties format="l"></et2-countdown>`);
		element.value = 65;
		await elementUpdated(element);

		assert.deepEqual(units(element), ["0 days", "0 hours", "1 minutes", "5 seconds"]);
	});

	it("limits the units shown to precision", async() =>
	{
		const element = await fixture<Et2Countdown>(html`<et2-countdown precision="2"></et2-countdown>`);
		element.value = 3 * 86400 + 4 * 3600 + 5 * 60;
		await elementUpdated(element);

		assert.deepEqual(units(element), ["3d", "4h"]);
	});

	it("runs onFinish once, when the countdown reaches zero", async() =>
	{
		const element = await fixture<Et2Countdown>(html`<et2-countdown></et2-countdown>`);
		const onFinish = sinon.spy();
		element.onFinish = onFinish;
		element.value = 3;

		clock.tick(2000);
		assert.isTrue(onFinish.notCalled);
		clock.tick(1000);
		assert.isTrue(onFinish.calledOnce);
		clock.tick(5000);
		assert.isTrue(onFinish.calledOnce, "not again");
	});

	it("runs onFinish for a countdown of zero, eg. a meeting that already started", async() =>
	{
		const element = await fixture<Et2Countdown>(html`<et2-countdown></et2-countdown>`);
		const onFinish = sinon.spy();
		element.onFinish = onFinish;
		element.value = 0;

		clock.tick(1000);
		assert.isTrue(onFinish.calledOnce);
	});

	it("runs onAlarm at every alarm, once", async() =>
	{
		const element = await fixture<Et2Countdown>(html`<et2-countdown></et2-countdown>`);
		const onAlarm = sinon.spy();
		element.onAlarm = onAlarm;
		// the way smallpart sets them: the seconds as index and value of a sparse array
		const alarms = [];
		alarms[8] = 8;
		alarms[5] = 5;
		element.alarm = alarms;
		element.value = 10;

		clock.tick(1000);   // 9 left
		assert.isTrue(onAlarm.notCalled);
		clock.tick(1000);   // 8 left
		assert.equal(onAlarm.callCount, 1);
		clock.tick(3000);   // 5 left
		assert.equal(onAlarm.callCount, 2);
		clock.tick(1000);
		assert.equal(onAlarm.callCount, 2);

		element.alarm = [];
		element.value = 10;
		clock.tick(10000);
		assert.equal(onAlarm.callCount, 2, "no alarms after they were reset");
	});

	it("does not miss an alarm when the timer skips a second", async() =>
	{
		const element = await fixture<Et2Countdown>(html`<et2-countdown></et2-countdown>`);
		const onAlarm = sinon.spy();
		element.onAlarm = onAlarm;
		element.alarm = 7;
		element.value = 10;

		clock.tick(1000);   // 9 left
		// a busy browser runs the next tick late
		clock.setSystemTime(Date.now() + 1500);
		clock.tick(1000);   // 6.5 left: 7 was skipped
		assert.equal(onAlarm.callCount, 1);
	});

	it("stop() ends the countdown without onFinish, set_value() starts it again", async() =>
	{
		const element = await fixture<Et2Countdown>(html`<et2-countdown></et2-countdown>`);
		const onFinish = sinon.spy();
		element.onFinish = onFinish;
		element.value = 2;

		element.stop();
		clock.tick(5000);
		assert.isTrue(onFinish.notCalled);

		element.set_value(1);
		clock.tick(1000);
		assert.isTrue(onFinish.calledOnce);
	});

	it("compiles onFinish and alarm from template attributes", async() =>
	{
		const element = <Et2Countdown>document.createElement("et2-countdown");
		document.body.append(element);
		element.setArrayMgr("content", new et2_arrayMgr({countdown: 3, preparation: 2}));
		(<any>window).countdownTest = {finished: sinon.spy(), alarm: sinon.spy()};
		element.transformAttributes({
			id: "countdown",
			onFinish: "window.countdownTest.finished(widget)",
			alarm: "@preparation",
			onAlarm: "window.countdownTest.alarm()"
		});

		clock.tick(1000);
		assert.isTrue((<any>window).countdownTest.alarm.calledOnce, "alarm with 2 seconds left");
		clock.tick(2000);
		assert.isTrue((<any>window).countdownTest.finished.calledOnceWith(element), "onFinish with the widget");

		element.remove();
		delete (<any>window).countdownTest;
	});

	it("stops counting when removed, and goes on when added again", async() =>
	{
		const element = await fixture<Et2Countdown>(html`<et2-countdown></et2-countdown>`);
		const onFinish = sinon.spy();
		element.onFinish = onFinish;
		element.value = 2;
		const parent = element.parentElement;

		element.remove();
		clock.tick(5000);
		assert.isTrue(onFinish.notCalled, "no callback while not in the document");

		parent.append(element);
		clock.tick(1000);
		assert.isTrue(onFinish.calledOnce, "the time ran out while it was away");
	});
});
