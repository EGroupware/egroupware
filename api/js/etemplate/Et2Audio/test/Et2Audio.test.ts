/**
 * Test file for Etemplate webComponent Audio
 */
import {assert, elementUpdated, fixture, html} from "@open-wc/testing";
import {et2_arrayMgr} from "../../et2_core_arrayMgr";
import "../Et2Audio";
import type {Et2Audio} from "../Et2Audio";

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

// tiny, empty wav files: real sources, without a request the test server can only answer with 404
const WAV = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
const SOUND = WAV + "#sound", VOICEMAIL = WAV + "#voicemail", ONE = WAV + "#one", TWO = WAV + "#two";

describe("Et2Audio", () =>
{
	it("renders a native audio element with controls", async() =>
	{
		const element = await fixture<Et2Audio>(html`<et2-audio src=${SOUND}></et2-audio>`);

		const audio = element.audio;
		assert.instanceOf(audio, HTMLAudioElement);
		assert.isTrue(audio.hasAttribute("controls"));
		assert.isFalse(audio.hasAttribute("autoplay"));
		assert.equal(audio.getAttribute("src"), SOUND);
		assert.equal(audio.getAttribute("preload"), "auto");
	});

	it("passes the boolean options to the audio element", async() =>
	{
		const element = await fixture<Et2Audio>(html`
            <et2-audio src=${SOUND} noControls autoplay loop muted preload="none"></et2-audio>`);

		const audio = element.audio;
		assert.isFalse(audio.hasAttribute("controls"));
		assert.isTrue(audio.hasAttribute("autoplay"));
		assert.isTrue(audio.hasAttribute("loop"));
		assert.isTrue(audio.muted);
		assert.equal(audio.getAttribute("preload"), "none");
	});

	it("takes src from the content and autoplay from a template attribute", async() =>
	{
		const element = <Et2Audio>document.createElement("et2-audio");
		element.setArrayMgr("content", new et2_arrayMgr({src: VOICEMAIL}));
		element.transformAttributes({src: "@src", autoplay: "true"});
		document.body.append(element);
		await elementUpdated(element);

		assert.equal(element.audio.getAttribute("src"), VOICEMAIL);
		assert.isTrue(element.audio.hasAttribute("autoplay"));
		element.remove();
	});

	it("changes the source with set_src()", async() =>
	{
		const element = await fixture<Et2Audio>(html`<et2-audio src=${ONE}></et2-audio>`);
		element.set_src(TWO);
		await elementUpdated(element);

		assert.equal(element.audio.getAttribute("src"), TWO);
	});

	it("seeks and reports the current time", async() =>
	{
		const element = await fixture<Et2Audio>(html`<et2-audio></et2-audio>`);

		assert.equal(element.currentTime(), 0);
		// no source loaded: the browser keeps the position, but must not throw
		element.seek(0);
		element.pause();
	});
});
