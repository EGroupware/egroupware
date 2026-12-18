import {assert, fixture, html} from "@open-wc/testing";
import * as sinon from "sinon";
import {Et2Script} from "../Et2Script";

describe("Et2Script", () =>
{
	let debug;
	let egw_stub;

	beforeEach(() =>
	{
		debug = sinon.spy();
		// @ts-ignore
		egw_stub = sinon.stub(Et2Script.prototype, "egw").returns({
			debug: debug,
			link: (url : string) => "/egroupware" + url,
			tooltipUnbind: () => {},
			window: window
		});
	});

	afterEach(() =>
	{
		egw_stub.restore();
		delete (<any>window).et2ScriptTest;
	});

	/** Build the element from a .xet-like XML node, the way a template does */
	function fromXML(xml : string) : Et2Script
	{
		const node = new DOMParser().parseFromString(xml, "text/xml").documentElement;
		const el = <Et2Script>document.createElement("et2-script");
		// loadWebComponent() sets the attributes before loading the children
		for(const attr of Array.from(node.attributes))
		{
			el.setAttribute(attr.name, attr.value);
		}
		el.loadFromXML(node);
		return el;
	}

	it("is defined", () =>
	{
		assert.instanceOf(document.createElement("et2-script"), Et2Script);
	});

	it("runs its text from a template before it is connected", () =>
	{
		const el = fromXML(`<et2-script>window.et2ScriptTest = (window.et2ScriptTest || 0) + 1;</et2-script>`);
		assert.isFalse(el.isConnected);
		assert.equal((<any>window).et2ScriptTest, 1);
	});

	it("does not run again when connected or moved", async() =>
	{
		const el = fromXML(`<et2-script>window.et2ScriptTest = (window.et2ScriptTest || 0) + 1;</et2-script>`);
		const container = await fixture(html`<div></div>`);
		container.append(el);
		el.remove();
		container.append(el);
		assert.equal((<any>window).et2ScriptTest, 1);
	});

	describe("only runs from a template", () =>
	{
		let fetchStub;

		beforeEach(() =>
		{
			fetchStub = sinon.stub(window, "fetch").resolves(new Response("window.et2ScriptTest = 'from src';"));
		});

		afterEach(() =>
		{
			fetchStub.restore();
		});

		it("does not run when inserted as HTML", async() =>
		{
			const div = await fixture(html`<div></div>`);
			div.innerHTML = `<et2-script src="/custom.js">window.et2ScriptTest = 'injected';</et2-script>`;
			await new Promise(r => setTimeout(r, 10));
			assert.isUndefined((<any>window).et2ScriptTest);
			assert.isFalse(fetchStub.called);
		});

		it("does not run when parsed from a whole HTML document", async() =>
		{
			const div = await fixture(html`<div></div>`);
			const doc = new DOMParser().parseFromString(
				`<body><et2-script src="/custom.js">window.et2ScriptTest = 'injected';</et2-script></body>`, "text/html");
			div.append(...Array.from(doc.body.childNodes));
			await new Promise(r => setTimeout(r, 10));
			assert.isUndefined((<any>window).et2ScriptTest);
			assert.isFalse(fetchStub.called);
		});

		it("does not run when created in a Lit template", async() =>
		{
			await fixture(html`<et2-script src="/custom.js">window.et2ScriptTest = 'injected';</et2-script>`);
			await new Promise(r => setTimeout(r, 10));
			assert.isUndefined((<any>window).et2ScriptTest);
			assert.isFalse(fetchStub.called);
		});

		it("does not run when its text or src is changed after loading", async() =>
		{
			const el = fromXML(`<et2-script>window.et2ScriptTest = 'template';</et2-script>`);
			const container = await fixture(html`<div></div>`);
			container.append(el);
			el.textContent = "window.et2ScriptTest = 'changed';";
			el.src = "/custom.js";
			await el.updateComplete;
			await el.execute();
			assert.equal((<any>window).et2ScriptTest, "template");
			assert.isFalse(fetchStub.called);
		});
	});

	it("runs with window as this", () =>
	{
		fromXML(`<et2-script>this.et2ScriptTest = this === window;</et2-script>`);
		assert.isTrue((<any>window).et2ScriptTest);
	});

	it("passes itself as widget", () =>
	{
		const el = fromXML(`<et2-script>window.et2ScriptTest = widget;</et2-script>`);
		assert.strictEqual((<any>window).et2ScriptTest, el);
	});

	it("decodes XML entities in the text", () =>
	{
		fromXML(`<et2-script>window.et2ScriptTest = (1 &lt; 2) &amp;&amp; "ok";</et2-script>`);
		assert.equal((<any>window).et2ScriptTest, "ok");
	});

	it("logs an error instead of throwing", () =>
	{
		assert.doesNotThrow(() => fromXML(`<et2-script>throw new Error("boom");</et2-script>`));
		assert.isTrue(debug.calledWith("error"));
	});

	it("does nothing without text", async() =>
	{
		const el = fromXML(`<et2-script>   </et2-script>`);
		await fixture(html`<div></div>`).then(c => c.append(el));
		assert.isFalse(debug.called);
	});

	it("is hidden", async() =>
	{
		const el = await fixture<Et2Script>(html`<et2-script>window.et2ScriptTest = 1;</et2-script>`);
		assert.equal(getComputedStyle(el).display, "none");
	});
	describe("src", () =>
	{
		let fetchStub;

		beforeEach(() =>
		{
			fetchStub = sinon.stub(window, "fetch").resolves(new Response(
				"window.et2ScriptTest = (window.et2ScriptTest || 0) + 1; window.et2ScriptThis = this === window;"
			));
		});

		afterEach(() =>
		{
			fetchStub.restore();
			delete (<any>window).et2ScriptThis;
		});

		it("loads and runs the file once", async() =>
		{
			const el = fromXML(`<et2-script src="/webdav.php/etemplates/infolog/js/custom.js"/>`);
			await el.execute();
			const container = await fixture(html`<div></div>`);
			container.append(el);
			await el.execute();
			assert.isTrue(fetchStub.calledOnceWith("/egroupware/webdav.php/etemplates/infolog/js/custom.js"));
			assert.equal((<any>window).et2ScriptTest, 1);
			assert.isTrue((<any>window).et2ScriptThis);
		});

		it("runs the text first, then the file", async() =>
		{
			const el = fromXML(`<et2-script src="/custom.js">window.et2ScriptTest = 10;</et2-script>`);
			assert.equal((<any>window).et2ScriptTest, 10);
			await el.execute();
			assert.equal((<any>window).et2ScriptTest, 11);
		});

		it("fetches same-origin only, so a redirect to another server fails", async() =>
		{
			const el = fromXML(`<et2-script src="/custom.js"/>`);
			await el.execute();
			assert.equal(fetchStub.firstCall.args[1]?.mode, "same-origin");
		});

		for(const src of ["javascript:window.et2ScriptTest='evil'", "data:text/javascript,window.et2ScriptTest='evil'",
			"//example.com/evil.js", "http://example.com/evil.js"])
		{
			it("does not run " + src.substring(0, 20), async() =>
			{
				const el = fromXML(`<et2-script src="${src}"/>`);
				await el.execute();
				const fetched = fetchStub.firstCall?.args[0];
				// only ever fetched, if at all, from this server
				assert.isTrue(!fetched || new URL(fetched, window.location.href).origin === window.location.origin,
					"fetched " + fetched);
				// the stub answers with its own code, the URL's own code must never run
				assert.notEqual((<any>window).et2ScriptTest, "evil");
			});
		}

		it("runs the file only once its template has loaded", async() =>
		{
			const container = document.createElement("div");
			const et2 = {isReady: false, DOMContainer: container};
			const managerStub = sinon.stub(Et2Script.prototype, "getInstanceManager").returns(et2);
			try
			{
				const el = fromXML(`<et2-script src="/custom.js"/>`);
				const done = el.execute();
				await new Promise(r => setTimeout(r, 10));
				assert.isUndefined((<any>window).et2ScriptTest, "ran before the template loaded");

				// A nested template's load does not count
				container.dispatchEvent(new CustomEvent("load", {detail: {}}));
				await new Promise(r => setTimeout(r, 10));
				assert.isUndefined((<any>window).et2ScriptTest, "ran on a nested template's load");

				et2.isReady = true;
				container.dispatchEvent(new CustomEvent("load", {detail: et2}));
				await done;
				assert.equal((<any>window).et2ScriptTest, 1);
			}
			finally
			{
				managerStub.restore();
			}
		});

		it("runs the file right away if its template has already loaded", async() =>
		{
			const managerStub = sinon.stub(Et2Script.prototype, "getInstanceManager")
				.returns({isReady: true, DOMContainer: document.createElement("div")});
			try
			{
				await fromXML(`<et2-script src="/custom.js"/>`).execute();
				assert.equal((<any>window).et2ScriptTest, 1);
			}
			finally
			{
				managerStub.restore();
			}
		});

		it("does not load from another server", async() =>
		{
			const el = document.createElement("et2-script") as Et2Script;
			el.src = "https://example.com/evil.js";
			await el.execute();
			assert.isFalse(fetchStub.called);
			assert.isUndefined((<any>window).et2ScriptTest);
			assert.isTrue(debug.calledWith("error"));
		});

		it("logs a missing file instead of throwing", async() =>
		{
			fetchStub.resolves(new Response("not found", {status: 404, statusText: "Not Found"}));
			const el = document.createElement("et2-script") as Et2Script;
			el.src = "/missing.js";
			await el.execute();
			assert.isUndefined((<any>window).et2ScriptTest);
			assert.isTrue(debug.calledWith("error"));
		});
	});
});
