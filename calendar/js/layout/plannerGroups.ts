/**
 * EGroupware calendar: the rows of the planner and which events go into which row
 *
 * The planner shows one row per owner (grouped by user), per month (grouped by month, the
 * yearly planner) or per category.  Each way of grouping is a strategy of plain data: the rows it
 * offers for a range and its settings, the rows an event belongs in, and what a new event asked
 * for in a row, or an event dropped on it, gets from the row.
 *
 * Dates are "user time as UTC": the UTC fields of a Date are the user's wall clock.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {categoryIds} from "../eventInfo";
import type {EventRecord, OptionEntry} from "../eventInfo";
import {endOfDay, MONTH_NAMES, startOfDay, toEventDate} from "./dates";

/** The ways the planner groups its rows */
export type PlannerGrouping = "user" | "month" | "category";

/**
 * How a group_by value groups the planner: "user" and "month" as named, anything else (the
 * default 0, "category", a category id) by category
 */
export function plannerGrouping(groupBy : any) : PlannerGrouping
{
	const value = String(groupBy ?? "");
	return value === "user" || value === "month" ? value : "category";
}

/**
 * One row of the planner
 */
export interface PlannerRow
{
	/** Key of the row: the owner id, "YYYY-MM" (month counted from 0) or the category id ("" for none) */
	id : string;
	/** The row's title */
	label : string;
	/** First moment of the row (00:00 of its first day) */
	start : Date;
	/** Last moment of the row (23:59:59 of its last day) */
	end : Date;
	/** Owners an event asked for in the row, or dropped on it, gets; empty: the planner's owners */
	owner : string[];
	/** Category an event asked for in the row gets; "" for none */
	category : string;
	/** The row is the current user's */
	current : boolean;
	/** A category row whose category has sub-categories */
	hasChildren : boolean;
	/**
	 * What clicking the row's title asks for (detail of the planner's `et2-change`), null when the
	 * title is not clickable
	 */
	change : PlannerRowChange | null;
	/** Data attributes of the row for outside code: participants / owner, cat_id / main / has_children, or date / sortby */
	data : { [name : string] : string };
}

/** What clicking a row's title asks for */
export interface PlannerRowChange
{
	/** The owners to show */
	owner? : string[];
	/** The categories to show */
	category? : string[];
	/** How to group the rows */
	sortby? : PlannerGrouping;
	/** The day to show from */
	date? : Date;
}

/**
 * What the groupings need to know besides the events
 */
export interface PlannerGroupContext
{
	/** First and last moment of the planner's range */
	start : Date;
	end : Date;
	/** The owners shown, string ids */
	owner : string[];
	/** The current user's account id */
	currentUser : string;
	/** The owners that can be chosen: groups and resource lists carry their members in `resources` */
	ownerOptions? : OptionEntry[] | null;
	/**
	 * Members of a group (negative id) the owner options do not list, as looked up; null while
	 * they are not known
	 */
	groupMembers? : (id : string) => string[] | null;
	/** Name of an owner for display */
	ownerName : (id : string) => string;
	/** The participant status filter ("accepted", "owner", ...; "" for the default) */
	statusFilter? : string;
	/** The calendar's categories: top level ones, each with its sub-categories in `children` */
	categories? : OptionEntry[] | null;
	/** The categories chosen; empty or absent: all, with a row for events without category */
	categoryFilter? : string[];
}

/** The rows of a grouping, and what is still missing to complete them */
export interface PlannerRowsResult
{
	rows : PlannerRow[];
	/** Groups whose members are not known (grouping by user): look them up and group again */
	missingGroups : string[];
	/** Chosen categories not found in the category list (grouping by category) */
	missingCategories : string[];
}

/**
 * A way of grouping the planner
 */
export interface PlannerGrouper
{
	/** Title above the row titles, untranslated */
	title : string;

	/** The rows for the range and settings; egw translates the labels of the rows */
	rows(context : PlannerGroupContext, egw : any) : PlannerRowsResult;

	/** Ids of the rows an event belongs in, each once, in the rows' order */
	group(event : EventRecord, rows : PlannerRow[], context : PlannerGroupContext) : string[];
}

/** The planner's range as a row's range: from 00:00 of the first to 23:59:59 of the last day */
function rangeOf(context : PlannerGroupContext) : { start : Date, end : Date }
{
	return {start: startOfDay(context.start), end: endOfDay(context.end ?? context.start)};
}

/* ------------------------------------------------------------------------------------------- */
/* By user                                                                                     */
/* ------------------------------------------------------------------------------------------- */

/**
 * The participant status letters an event is shown for in a participant's row, per filter
 */
export function plannerStatusLetters(filter : string | undefined) : string[]
{
	switch(filter)
	{
		case "unknown":
			return ["U", "G"];
		case "accepted":
			return ["A"];
		case "tentative":
			return ["T"];
		case "rejected":
			return ["R"];
		case "delegated":
			return ["D"];
		case "all":
			return ["U", "A", "T", "D", "G", "R"];
		default:
			return ["U", "A", "T", "D", "G"];
	}
}

/** The option of an owner id, if the options list it */
function optionOf(context : PlannerGroupContext, id : string) : OptionEntry | undefined
{
	return (context.ownerOptions || []).find(option => String(option?.value) === id);
}

/** Members of a group or resource list: from its option, else as looked up; null when unknown */
function membersOf(context : PlannerGroupContext, id : string) : string[] | null
{
	const resources = optionOf(context, id)?.resources;
	if(Array.isArray(resources))
	{
		return resources.map(member => String(member));
	}
	return context.groupMembers?.(id) ?? null;
}

/**
 * Grouped by user: one row per owner, a group or resource list stands for its members.
 *
 * Rows: every owner shown, sorted by name; a group or list with known members is a row for each
 * member instead (each owner once), a group whose members are not known yet has no row and is
 * reported in `missingGroups`.  Each row spans the planner's range, for its owner; its title asks
 * for that owner alone.
 *
 * Events: an event is in the row of each participant whose status passes the status filter (see
 * plannerStatusLetters(); a participant without status always passes).  A group participant
 * counts for each of its members who is not a participant in their own right, with the group's
 * status; a group whose members are not known counts for nobody.  With the filter "owner" an
 * event is also in its owner's row when the owner is a participant, whatever the owner's status.
 */
export const userGrouper : PlannerGrouper = {
	title: "User",

	rows(context)
	{
		const {start, end} = rangeOf(context);
		const rows : PlannerRow[] = [];
		const missingGroups : string[] = [];
		const added = new Set<string>();
		const add = (id : string) =>
		{
			if(added.has(id))
			{
				return;
			}
			added.add(id);
			rows.push({
				id,
				label: context.ownerName(id) ?? "",
				start: new Date(start.getTime()),
				end: new Date(end.getTime()),
				owner: [id],
				category: "",
				current: id === String(context.currentUser),
				hasChildren: false,
				change: {owner: [id]},
				data: {participants: id, owner: id}
			});
		};
		for(const owner of context.owner)
		{
			const id = String(owner === "0" ? context.currentUser : owner);
			const members = membersOf(context, id);
			if(members)
			{
				members.forEach(add);
			}
			else if(parseInt(id) < 0)
			{
				missingGroups.push(id);
			}
			else
			{
				add(id);
			}
		}
		rows.sort((a, b) => a.label.localeCompare(b.label));
		return {rows, missingGroups, missingCategories: []};
	},

	group(event, rows, context)
	{
		const show = plannerStatusLetters(context.statusFilter);
		const participants = event.participants;
		const found = new Set<string>();
		const add = (user : string, status : string) =>
		{
			if(!rows.some(row => row.id === user))
			{
				return;
			}
			if(!status || show.includes(status.substring(0, 1)))
			{
				found.add(user);
			}
		};
		for(const [user, status] of Object.entries(participants))
		{
			if(parseInt(user) < 0)
			{
				for(const member of membersOf(context, user) ?? [])
				{
					if(!(member in participants))
					{
						add(member, status);
					}
				}
				continue;
			}
			add(user, status);
		}
		if(context.statusFilter === "owner" && event.owner in participants && rows.some(row => row.id === event.owner))
		{
			found.add(event.owner);
		}
		return rows.filter(row => found.has(row.id)).map(row => row.id);
	}
};

/* ------------------------------------------------------------------------------------------- */
/* By month                                                                                    */
/* ------------------------------------------------------------------------------------------- */

/** Key of a month row: "YYYY-MM", with the month counted from 0 */
export function monthKey(date : Date) : string
{
	return date.getUTCFullYear() + "-" + String(date.getUTCMonth()).padStart(2, "0");
}

/**
 * Grouped by month (the yearly planner): twelve rows, one per month from the month of the start.
 *
 * Rows: "Month Year", each from the first to the last day of its month (shown on a scale of 31
 * days, see plannerTimeToPosition()); the title asks for that month grouped by user.  Events: an
 * event is in the row of every month from the one it starts in to the one it ends in (an end at
 * 00:00 of the 1st counts for that month).  InfoLog entries are not shown.
 */
export const monthGrouper : PlannerGrouper = {
	title: "Month",

	rows(context, egw)
	{
		const rows : PlannerRow[] = [];
		const first = startOfDay(context.start);
		for(let i = 0; i < 12; i++)
		{
			const start = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + i, 1));
			const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1) - 1000);
			rows.push({
				id: monthKey(start),
				label: egw.lang(MONTH_NAMES[start.getUTCMonth()]) + " " + start.getUTCFullYear(),
				start,
				end,
				owner: [],
				category: "",
				current: false,
				hasChildren: false,
				change: {date: new Date(start.getTime()), sortby: "user"},
				data: {date: start.toJSON(), sortby: "user"}
			});
		}
		return {rows, missingGroups: [], missingCategories: []};
	},

	group(event, rows)
	{
		if(!event || event.app === "infolog")
		{
			return [];
		}
		const start = toEventDate(event.start);
		const end = toEventDate(event.end);
		if(isNaN(start.getTime()) || isNaN(end.getTime()))
		{
			return [];
		}
		const from = monthKey(start);
		const to = monthKey(end);
		return rows.filter(row => row.id >= from && row.id <= to).map(row => row.id);
	}
};

/* ------------------------------------------------------------------------------------------- */
/* By category                                                                                 */
/* ------------------------------------------------------------------------------------------- */

/** A category option and the ids of the categories it is a sub-category of, nearest last */
interface CategoryNode
{
	option : OptionEntry;
	ancestors : string[];
}

/** All categories of the list, sub-categories included, by id */
function categoryIndex(categories : OptionEntry[] | null | undefined) : Map<string, CategoryNode>
{
	const index = new Map<string, CategoryNode>();
	const walk = (options : any, ancestors : string[]) =>
	{
		for(const option of Array.isArray(options) ? options : [])
		{
			if(!option || option.value === undefined || option.value === null)
			{
				continue;
			}
			const id = String(option.value);
			if(!index.has(id))
			{
				index.set(id, {option, ancestors});
			}
			walk(option.children, [...ancestors, id]);
		}
	};
	walk(categories, []);
	return index;
}

/** The sub-categories of a category option, those with an id */
function childrenOf(option : OptionEntry) : OptionEntry[]
{
	return (Array.isArray(option?.children) ? option.children : []).filter(child => child && child.value !== undefined && child.value !== null);
}

/** The chosen categories as a list of ids, nothing for none ("", 0, empty list) */
export function categoryFilterIds(filter : any) : string[]
{
	if(filter === null || filter === undefined)
	{
		return [];
	}
	const list = Array.isArray(filter) ? filter : String(filter).split(",");
	return list.map(id => String(id).trim()).filter(id => id !== "" && id !== "0");
}

function categoryRow(option : OptionEntry, label : string, range : { start : Date, end : Date }) : PlannerRow
{
	const id = String(option.value);
	const main = String((<any>option).main ?? "") === id;
	const hasChildren = childrenOf(option).length > 0;
	const data : { [name : string] : string } = {cat_id: id, main: String(main)};
	if(hasChildren)
	{
		data.has_children = "true";
	}
	return {
		id,
		label,
		start: new Date(range.start.getTime()),
		end: new Date(range.end.getTime()),
		owner: [],
		category: id,
		current: false,
		hasChildren,
		change: {category: [id]},
		data
	};
}

/**
 * Grouped by category: one row per category.
 *
 * Rows: without chosen categories a row "none" (events without category; its title does not
 * ask for anything) and one per top level category.  With chosen categories, each chosen category
 * followed by its direct sub-categories; a chosen category the list does not have is reported in
 * `missingCategories`.  A row's title asks for that category (its sub-categories become rows).
 *
 * Events: an event is in the row of each of its categories, or of the nearest category shown that
 * the category is a sub-category of; each row once.  An event without category is in the "none"
 * row.
 */
export const categoryGrouper : PlannerGrouper = {
	title: "Category",

	rows(context, egw)
	{
		const range = rangeOf(context);
		const filter = context.categoryFilter ?? [];
		const index = categoryIndex(context.categories);
		const rows : PlannerRow[] = [];
		const missingCategories : string[] = [];
		if(!filter.length)
		{
			rows.push({
				id: "",
				label: egw.lang("none"),
				start: new Date(range.start.getTime()),
				end: new Date(range.end.getTime()),
				owner: [],
				category: "",
				current: false,
				hasChildren: false,
				change: null,
				data: {cat_id: "", main: "true"}
			});
			for(const option of Array.isArray(context.categories) ? context.categories : [])
			{
				if(option && option.value !== undefined && option.value !== null)
				{
					rows.push(categoryRow(option, option.label ?? String(option.value), range));
				}
			}
			return {rows, missingGroups: [], missingCategories};
		}
		const added = new Set<string>();
		const add = (option : OptionEntry) =>
		{
			const id = String(option.value);
			if(!added.has(id))
			{
				added.add(id);
				rows.push(categoryRow(option, option.label ?? id, range));
			}
		};
		for(const id of filter)
		{
			const node = index.get(id);
			if(!node)
			{
				missingCategories.push(id);
				continue;
			}
			add(node.option);
			childrenOf(node.option).forEach(add);
		}
		return {rows, missingGroups: [], missingCategories};
	},

	group(event, rows, context)
	{
		const index = categoryIndex(context.categories);
		const shown = new Set(rows.map(row => row.id));
		const found = new Set<string>();
		const ids = categoryIds(event);
		for(const raw of ids.length ? ids : [""])
		{
			const id = raw.trim() === "0" ? "" : raw.trim();
			if(shown.has(id))
			{
				found.add(id);
				continue;
			}
			const ancestors = index.get(id)?.ancestors ?? [];
			const nearest = [...ancestors].reverse().find(ancestor => shown.has(ancestor));
			if(nearest !== undefined)
			{
				found.add(nearest);
			}
		}
		return rows.filter(row => found.has(row.id)).map(row => row.id);
	}
};

/** The strategy of a grouping */
export function plannerGrouper(grouping : PlannerGrouping) : PlannerGrouper
{
	switch(grouping)
	{
		case "user":
			return userGrouper;
		case "month":
			return monthGrouper;
		default:
			return categoryGrouper;
	}
}

/* ------------------------------------------------------------------------------------------- */
/* Grouping events                                                                             */
/* ------------------------------------------------------------------------------------------- */

/**
 * Put events into rows: the events of each row id, in the order given, each once per row.
 * Events in no row are left out.
 */
export function groupPlannerEvents(grouper : PlannerGrouper, events : EventRecord[], rows : PlannerRow[],
								   context : PlannerGroupContext) : Map<string, EventRecord[]>
{
	const result = new Map<string, EventRecord[]>(rows.map(row => [row.id, []]));
	for(const event of events)
	{
		for(const id of grouper.group(event, rows, context))
		{
			const list = result.get(id);
			if(list && !list.includes(event))
			{
				list.push(event);
			}
		}
	}
	return result;
}
