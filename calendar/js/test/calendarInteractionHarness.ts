/**
 * Helpers for the pointer and drag and drop tests of the calendar views: points of a day column,
 * the element under a point (through shadow roots), and real PointerEvent / MouseEvent /
 * DragEvent sequences dispatched where a person's pointer would be.
 */
import type {CalendarDayColumn} from "../CalendarDayColumn/CalendarDayColumn";
import type {CalendarEvent} from "../CalendarEvent/CalendarEvent";

export interface Point
{
	x : number;
	y : number;
}

/** The innermost element at a point, looking into shadow roots */
export function deepElementAt(x : number, y : number) : Element
{
	let element : Element = document.elementFromPoint(x, y) ?? document.body;
	while(element?.shadowRoot)
	{
		const inner = element.shadowRoot.elementFromPoint(x, y);
		if(!inner || inner === element)
		{
			break;
		}
		element = inner;
	}
	return element;
}

/** The middle of a day column across, at a time of day (a little below, inside the slot) */
export function timePoint(column : CalendarDayColumn, minute : number) : Point
{
	const events = column.shadowRoot.querySelector<HTMLElement>(".daycol__events").getBoundingClientRect();
	const rect = column.getBoundingClientRect();
	return {x: Math.round(rect.left + rect.width / 2), y: events.top + events.height * minute / 1440 + 2};
}

/** A point of a day column's all-day area (below the title) */
export function allDayPoint(column : CalendarDayColumn) : Point
{
	const header = column.shadowRoot.querySelector<HTMLElement>(".daycol__header").getBoundingClientRect();
	const rect = column.getBoundingClientRect();
	return {x: Math.round(rect.left + rect.width / 2), y: header.bottom - 3};
}

/** A point of a day column's title */
export function titlePoint(column : CalendarDayColumn) : Point
{
	const title = column.shadowRoot.querySelector<HTMLElement>(".daycol__title").getBoundingClientRect();
	return {x: Math.round(title.left + title.width / 2), y: Math.round(title.top + title.height / 2)};
}

/** The middle of an event, or of its resize handle */
export function eventPoint(event : CalendarEvent, handle = false) : Point
{
	const element = handle ? event.shadowRoot.querySelector<HTMLElement>(".event__resize") : event;
	const rect = element.getBoundingClientRect();
	return {x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2)};
}

const base = (x : number, y : number, buttons : number) => ({
	bubbles: true, cancelable: true, composed: true, view: window,
	clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons
});

/** Dispatch a pointer event (mouse) at a point, on the element there or a given target */
export function pointer(type : string, point : Point, options : { target? : Element, buttons? : number, pointerType? : string } = {}) : PointerEvent
{
	const target = options.target ?? deepElementAt(point.x, point.y);
	const buttons = options.buttons ?? (type === "pointerdown" ? 1 : 0);
	const event = new PointerEvent(type, {
		...base(point.x, point.y, buttons),
		pointerId: 1, pointerType: options.pointerType ?? "mouse", isPrimary: true
	});
	target.dispatchEvent(event);
	return event;
}

/** Dispatch a mouse event at a point */
export function mouse(type : string, point : Point, target? : Element) : MouseEvent
{
	const event = new MouseEvent(type, base(point.x, point.y, type === "mousedown" ? 1 : 0));
	(target ?? deepElementAt(point.x, point.y)).dispatchEvent(event);
	return event;
}

/**
 * Press, move in steps and release the mouse, as a person does: pointer and mouse events on the
 * element under the pointer (or the captured target), then a click when released where pressed
 */
export async function pointerDrag(from : Point, to : Point, options : { steps? : number, release? : boolean, capture? : Element } = {})
{
	const down = deepElementAt(from.x, from.y);
	pointer("pointerdown", from, {target: down});
	mouse("mousedown", from, down);
	const steps = options.steps ?? 6;
	for(let i = 1; i <= steps; i++)
	{
		const p = {x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps};
		pointer("pointermove", p, {buttons: 1, target: options.capture ?? deepElementAt(p.x, p.y)});
		await new Promise(resolve => requestAnimationFrame(resolve));
	}
	if(options.release === false)
	{
		return;
	}
	const up = options.capture ?? deepElementAt(to.x, to.y);
	pointer("pointerup", to, {target: up, buttons: 0});
	mouse("mouseup", to, up);
	if(deepElementAt(to.x, to.y) === down || options.capture)
	{
		mouse("click", to, options.capture ?? down);
	}
}

/** A click (pointer, mouse and click events) at a point */
export function click(point : Point)
{
	const target = deepElementAt(point.x, point.y);
	pointer("pointerdown", point, {target});
	mouse("mousedown", point, target);
	pointer("pointerup", point, {target, buttons: 0});
	mouse("mouseup", point, target);
	mouse("click", point, target);
}

/**
 * Drag with HTML drag and drop events from a source element to a point: dragstart on the source,
 * dragenter / dragover on what is under the pointer on the way and at the end, drop where the last
 * dragover was accepted, dragend on the source.  With `start: false` the drag is one started
 * elsewhere (no dragstart / dragend), with `transfer` holding its data.
 *
 * @return whether it was dropped
 */
export async function htmlDrag(source : Element, from : Point, to : Point,
	options : { steps? : number, beforeDrop? : () => void | Promise<void>, transfer? : DataTransfer, start? : boolean } = {}) : Promise<{ started : boolean, dropped : boolean }>
{
	const steps = options.steps ?? 4;
	const transfer = options.transfer ?? new DataTransfer();
	const fire = (type : string, target : Element, p : Point) =>
	{
		const event = new DragEvent(type, {...base(p.x, p.y, type === "drop" || type === "dragend" ? 0 : 1), dataTransfer: transfer});
		target.dispatchEvent(event);
		return event;
	};
	if(options.start !== false)
	{
		pointer("pointerdown", from, {target: source});
		mouse("mousedown", from, source);
		const start = fire("dragstart", source, from);
		if(start.defaultPrevented)
		{
			return {started: false, dropped: false};
		}
	}
	let over : Element | null = null;
	let accepted = false;
	for(let i = 1; i <= steps; i++)
	{
		const p = {x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps};
		const target = deepElementAt(p.x, p.y);
		if(target !== over)
		{
			fire("dragenter", target, p);
			if(over)
			{
				fire("dragleave", over, p);
			}
			over = target;
		}
		accepted = fire("dragover", target, p).defaultPrevented;
		await new Promise(resolve => requestAnimationFrame(resolve));
	}
	await options.beforeDrop?.();
	const target = deepElementAt(to.x, to.y);
	if(accepted)
	{
		fire("drop", target, to);
	}
	if(options.start !== false)
	{
		fire("dragend", source, to);
	}
	// The drop actions run after a timeout
	await new Promise(resolve => setTimeout(resolve, 10));
	return {started: true, dropped: accepted};
}

/** Wait for the next macrotask (timeouts of 0 ms have run) */
export const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Set functions on the egw objects (window.egw and the module export) for a test
 *
 * @return a function putting the old ones back
 */
export async function patchEgw(functions : { [name : string] : Function }) : Promise<() => void>
{
	const moduleEgw = (await import("/api/js/jsapi/egw_global.js" as any)).egw;
	const undo : (() => void)[] = [];
	for(const egw of new Set([(<any>window).egw, moduleEgw].filter(Boolean)))
	{
		for(const [name, fn] of Object.entries(functions))
		{
			const had = Object.prototype.hasOwnProperty.call(egw, name);
			const old = egw[name];
			egw[name] = fn;
			undo.push(() => { had ? egw[name] = old : delete egw[name]; });
		}
	}
	return () => undo.reverse().forEach(u => u());
}

/** The link registry of a calendar that has links: query, no title, add_app / add_id */
export const linkRegistry = (app : string, name? : string) =>
{
	const registry = {query: "calendar.calendar_bo.link_query", add_app: "link_app", add_id: "link_id"};
	return name ? registry[name] : registry;
};
