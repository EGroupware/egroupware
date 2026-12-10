/**
 * Click handling of legacy et2_baseWidget widgets: a click on the widget's node runs its click() method,
 * and with it the onclick handler, with the widget as `this`
 */
import {assert} from "@open-wc/testing";
import {et2_baseWidget} from "../et2_core_baseWidget";
import {et2_progress} from "../et2_widget_progress";

// Links opened by progress widgets
let openedLinks : string[] = [];
const egwStub = {
	lang: (label : string) => label,
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	open_link: (href : string) => {openedLinks.push(href);}
};
window.egw = function() { return egwStub; } as any;
Object.assign(window.egw, egwStub);

/**
 * Minimal widget with a node of its own
 */
class ClickWidget extends et2_baseWidget
{
	constructor()
	{
		super(null, {id: "click_widget"});
		this.setDOMNode(document.createElement("span"));
	}
}

/**
 * Widget that binds click() itself and also adds it as listener, as calendar's day column does
 */
let boundClicks = 0;
class BoundClickWidget extends et2_baseWidget
{
	constructor()
	{
		super(null, {id: "bound_click_widget"});
		this.click = this.click.bind(this);
		this.setDOMNode(document.createElement("span"));
		this.node.addEventListener("click", this.click);
	}

	click(_ev)
	{
		boundClicks++;
		return true;
	}
}

describe("et2_baseWidget click", () =>
{
	let container : HTMLElement;
	let widgets : et2_baseWidget[];

	beforeEach(() =>
	{
		container = document.createElement("div");
		document.body.append(container);
		widgets = [];
		boundClicks = 0;
		openedLinks = [];
	});

	afterEach(() =>
	{
		widgets.forEach(widget => widget.destroy());
		container.remove();
	});

	function create<T extends et2_baseWidget>(_class : new() => T) : T
	{
		const widget = new _class();
		widgets.push(widget);
		container.append(widget.getDOMNode());
		return widget;
	}

	it("calls onclick with the widget as this and as second argument, the node as third", () =>
	{
		const widget = create(ClickWidget);
		const calls = [];
		widget.onclick = function(_ev, _widget, _node)
		{
			calls.push({self: this, widget: _widget, node: _node, type: _ev.type});
		};

		widget.getDOMNode().click();

		assert.equal(calls.length, 1, "onclick called once");
		assert.strictEqual(calls[0].self, widget, "this is the widget");
		assert.strictEqual(calls[0].widget, widget, "second argument is the widget");
		assert.strictEqual(calls[0].node, widget.getDOMNode(), "third argument is the node");
		assert.equal(calls[0].type, "click");
	});

	it("stops the event's default action and propagation when onclick returns false", () =>
	{
		const widget = create(ClickWidget);
		let bubbled = false;
		container.addEventListener("click", () => bubbled = true);
		widget.onclick = () => false;

		const event = new MouseEvent("click", {bubbles: true, cancelable: true});
		widget.getDOMNode().dispatchEvent(event);

		assert.isTrue(event.defaultPrevented, "default action prevented");
		assert.isFalse(bubbled, "propagation stopped");
	});

	it("lets the event go on when onclick returns anything else", () =>
	{
		const widget = create(ClickWidget);
		let bubbled = false;
		container.addEventListener("click", () => bubbled = true);
		widget.onclick = () => undefined;

		const event = new MouseEvent("click", {bubbles: true, cancelable: true});
		widget.getDOMNode().dispatchEvent(event);

		assert.isFalse(event.defaultPrevented);
		assert.isTrue(bubbled);
	});

	it("no longer calls onclick once detached from the DOM", () =>
	{
		const widget = create(ClickWidget);
		let calls = 0;
		widget.onclick = () => {calls++;};

		widget.detachFromDOM();
		widget.getDOMNode().click();

		assert.equal(calls, 0);
	});

	it("runs a click() the widget binds and adds itself only once per click", () =>
	{
		const widget = create(BoundClickWidget);

		widget.getDOMNode().click();

		assert.equal(boundClicks, 1);
	});

	it("opens the href of a progress bar once", () =>
	{
		const widget = new et2_progress(null, {id: "progress", href: "/index.php?menuaction=test"});
		widgets.push(widget);
		container.append(widget.getDOMNode());

		widget.getDOMNode().click();

		assert.deepEqual(openedLinks, ["/index.php?menuaction=test"]);
	});

	it("leaves opening the href to the link set_href() wraps a progress bar in", () =>
	{
		const widget = new et2_progress(null, {id: "progress"});
		widgets.push(widget);
		container.append(widget.getDOMNode());
		widget.isInTree = () => true;
		widget.set_href("/index.php?menuaction=test");
		const link = widget.getDOMNode().parentElement;
		assert.equal(link.tagName, "A", "wrapped in a link");
		// replace the link's own handler (it opens href through the egw object of its module) by a counter
		jQuery(link).off("click");
		let linkClicks = 0;
		link.addEventListener("click", (_ev) => {linkClicks++; _ev.preventDefault();});

		widget.getDOMNode().click();

		assert.deepEqual(openedLinks, [], "click() opens nothing itself");
		assert.equal(linkClicks, 1, "the click reaches the link");
	});
});
