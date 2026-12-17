/**
 * Shared set-up for the tests of the calendar views (stack, time grid, day column, controllers)
 *
 * A stand-in egw object on both bindings code reaches it by (window.egw and the egw_global
 * export): translation returns the phrase with %1... replaced, "24" hour times, current user 5,
 * working day 9 - 17, weeks starting on Monday, preferences settable per test (`prefs`).
 * egw.data is a store kept here; registrations are recorded so tests can check they are given up.
 * egw.holidays() answers from `holidays`.  egw.accounts() knows the users of OWNERS.
 *
 * Event records are built with event(); store() puts records and the day list for an owner into
 * the store, as the application's data fetch does.
 */
import "./CalendarAppImportStub";
import type {EventRecord} from "../eventInfo";

export const CURRENT_USER = "5";

/** Users with names: the current user and two others */
export const OWNERS : { [id : string] : string } = {"5": "Demo User", "6": "Second User", "7": "Third User"};

const globals : any = window;

export const dataStore = new Map<string, any>();
export const dataCallbacks = new Map<string, { callback : Function, context : any }[]>();
/** Every registration and unregistration, in order: [action, uid] */
export const dataLog : [string, string][] = [];
/** Holidays by Ymd, as egw.holidays() gives them */
export const holidays : { [ymd : string] : { name : string, birthyear? : number }[] } = {};
/** Preferences, by name, on top of the defaults */
export const prefs : { [name : string] : any } = {};
/** Server requests made: [method, params] */
export const requests : [string, any][] = [];

/** Category options, as the select option cache has them: none */
const selectCache = {"ET2-SELECT-CAT_RO_true,,calendar,calendar": []};

const defaultPrefs = {
	timeformat: "24", dateformat: "Y-m-d", workdaystarts: "9", workdayends: "17", weekdaystarts: "Monday",
	day_consolidate: "6", week_consolidate: "4", interval: "30"
};

export const stubs = {
	lang: (text : string, ...args : any[]) => args.reduce((t, arg, i) => t.replace("%" + (i + 1), arg), text),
	image: (name : string, app? : string) => "images/" + (app ? app + "/" : "") + name,
	user: (field : string) => field === "account_id" ? parseInt(CURRENT_USER) : field === "apps" ? {} : null,
	preference: (name : string) => name in prefs ? prefs[name] : (defaultPrefs[name] ?? null),
	link_get_registry: () => undefined,
	tooltipBind: () => {},
	tooltipUnbind: () => {},
	tooltipCancel: () => {},
	debug: () => {},
	getCache: (name : string) => name === "Et2Select" ? selectCache : {},
	json: () => { throw new Error("no server requests expected"); },
	request: (method : string, params : any) =>
	{
		requests.push([method, params]);
		return Promise.resolve(OWNERS[params?.[0]] ?? "Owner " + params?.[0]);
	},
	accounts: () => Promise.resolve(Object.entries(OWNERS).map(([value, label]) => ({value, label}))),
	holidays: (year : number) => Promise.resolve(holidays),
	dataHasUID: (uid : string) => dataStore.has(uid),
	dataGetUIDdata: (uid : string) => dataStore.has(uid) ? {data: dataStore.get(uid)} : null,
	dataStoreUID: (uid : string, data : any) =>
	{
		dataStore.set(uid, data);
		(dataCallbacks.get(uid) || []).slice().forEach(c => c.callback.call(c.context, data, uid));
	},
	dataRegisterUID: (uid : string, callback : Function, context : any) =>
	{
		dataLog.push(["register", uid]);
		dataCallbacks.set(uid, [...(dataCallbacks.get(uid) || []), {callback, context}]);
		if(dataStore.has(uid))
		{
			callback.call(context, dataStore.get(uid), uid);
		}
	},
	dataUnregisterUID: (uid : string, callback : Function, context : any) =>
	{
		dataLog.push(["unregister", uid]);
		dataCallbacks.set(uid, (dataCallbacks.get(uid) || []).filter(c =>
			!((!callback || c.callback === callback) && (!context || c.context === context))));
	}
};

const restore : (() => void)[] = [];

/** Put the stubs in place */
export async function stubEgw()
{
	const moduleEgw = (await import("/api/js/jsapi/egw_global.js" as any)).egw;
	for(const egw of new Set([globals.egw, moduleEgw].filter(Boolean)))
	{
		for(const [name, fn] of Object.entries(stubs))
		{
			const had = Object.prototype.hasOwnProperty.call(egw, name);
			const old = egw[name];
			egw[name] = fn;
			restore.push(() => { had ? egw[name] = old : delete egw[name]; });
		}
	}
}

/** Take the stubs away again */
export function unstubEgw()
{
	restore.reverse().forEach(undo => undo());
	restore.length = 0;
}

/** Empty the store, logs, holidays and preferences */
export function resetHarness()
{
	dataStore.clear();
	dataCallbacks.clear();
	dataLog.length = 0;
	requests.length = 0;
	Object.keys(holidays).forEach(k => delete holidays[k]);
	Object.keys(prefs).forEach(k => delete prefs[k]);
}

/** Number of callbacks registered for a uid */
export const registrations = (uid : string) => (dataCallbacks.get(uid) || []).length;

let nextId = 100;

/**
 * An event record as the server sends it: times "user time as UTC", the day it is listed under,
 * the current user as participant unless given, public, blocking, not repeating
 */
export function event(title : string, day : string, start : string, end : string, extra : Partial<EventRecord> = {}) : EventRecord
{
	const id = extra.id ?? String(nextId++);
	return {
		id,
		row_id: extra.row_id ?? id,
		app: "calendar",
		app_id: id,
		title,
		description: " ",
		location: " ",
		start: `${day.substring(0, 4)}-${day.substring(4, 6)}-${day.substring(6, 8)}T${start}:00Z`,
		end: `${day.substring(0, 4)}-${day.substring(4, 6)}-${day.substring(6, 8)}T${end}:00Z`,
		date: day,
		owner: CURRENT_USER,
		participants: {[CURRENT_USER]: "A"},
		participant_types: {"": [OWNERS[CURRENT_USER]]},
		category: "",
		class: "",
		whole_day: false,
		non_blocking: false,
		public: true,
		is_private: false,
		priority: 2,
		recur_type: 0,
		...extra
	};
}

/** A whole-day event (00:00 - 23:59) */
export function wholeDay(title : string, day : string, extra : Partial<EventRecord> = {}) : EventRecord
{
	return event(title, day, "00:00", "23:59", {whole_day: true, ...extra});
}

/** The day list cache id, as the day columns register it */
export function daywiseId(day : string, owner : string | string[] = CURRENT_USER) : string
{
	const id = Array.isArray(owner) ? owner.join(",") : owner;
	return "calendar_daywise::" + day + (id && id !== CURRENT_USER && id !== "0" ? "-" + id : "");
}

/**
 * Store records and the day list of their day for an owner (default: the current user)
 */
export function store(day : string, records : any[], owner : string | string[] = CURRENT_USER)
{
	for(const record of records)
	{
		stubs.dataStoreUID("calendar::" + record.row_id, record);
	}
	stubs.dataStoreUID(daywiseId(day, owner), records.map(r => r.row_id));
}

/** Ymd of a Date's UTC fields */
export const ymdOf = (date : Date) => date.toISOString().substring(0, 10).replace(/-/g, "");

/** Today's Ymd from the browser's local date, as the views mark today */
export function todayYmd() : string
{
	const now = new Date();
	return ymdOf(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
}

/** Ymd of the Monday of the week of a Ymd */
export function mondayOf(day : string) : string
{
	const date = new Date(Date.UTC(parseInt(day.substring(0, 4)), parseInt(day.substring(4, 6)) - 1, parseInt(day.substring(6, 8))));
	date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
	return ymdOf(date);
}

/** Ymd a number of days after a Ymd */
export function addDays(day : string, days : number) : string
{
	const date = new Date(Date.UTC(parseInt(day.substring(0, 4)), parseInt(day.substring(4, 6)) - 1, parseInt(day.substring(6, 8))));
	date.setUTCDate(date.getUTCDate() + days);
	return ymdOf(date);
}

/** Wait for n animation frames (layout, ResizeObserver and IntersectionObserver rounds) */
export async function frames(n = 2)
{
	for(let i = 0; i < n; i++)
	{
		await new Promise(resolve => requestAnimationFrame(() => resolve(null)));
	}
}

/** Wait until a condition holds, checking each frame, at most `max` frames */
export async function until(condition : () => boolean, max = 60) : Promise<boolean>
{
	for(let i = 0; i < max; i++)
	{
		if(condition())
		{
			return true;
		}
		await frames(1);
	}
	return condition();
}

/** Text of an element, with runs of white space as one space */
export const text = (node : Node | null) => (node?.textContent ?? "").replace(/\s+/g, " ").trim();
