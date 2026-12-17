/*
 * Egroupware
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @link https://www.egroupware.org
 */

/**
 * Which calendar an event belongs in: whether it belongs to the calendar of an owner, whether it
 * passes the status filter there, whether a changed record is still for the day column or planner
 * row it is shown in, the per day and owner lists of event ids kept in the data cache, and from
 * how many owners a day or week view shows them together in one calendar.
 *
 * Plain functions over event records, as the calendar keeps them in the data cache under
 * calendar::<row_id>, plus explicit settings: the owner options, group members and the current
 * user are passed in; consolidateFrom() reads its preference from the egw object it is given.  No
 * function writes into the record it is given.
 */

import {splitStatus} from "../eventInfo";
import type {AnyEventRecord, OptionEntry} from "../eventInfo";
import {toEventDate, ymd} from "./dates";

/** What decides whether an event belongs to the calendar of an owner */
export interface OwnerCheckSettings
{
	/**
	 * The owners that can be chosen (the sidebox owner options); groups, lists and grouped
	 * resources carry their members in `resources`.  null or undefined when there are none, then
	 * every event belongs to an owner that has participants.
	 */
	ownerOptions? : OptionEntry[] | null;
	/**
	 * Members of a group that is not among ownerOptions, as an object keyed by account id; must
	 * answer at once (members it cannot give right away are not counted)
	 */
	groupMembers? : (group : string) => { [account_id : string] : any } | null | undefined;
	/** Also count the event's owner, not only its participants */
	ownerToo? : boolean;
	/** The current status filter; when ownerToo is not given, filter "owner" means ownerToo */
	statusFilter? : string;
}

/**
 * Does an event belong in the calendar of an owner (a day column's or planner row's owner)?
 *
 * Yes when one of the event's participants is one of the owners.  Owners that are groups or lists
 * (non-numeric or negative ids found in ownerOptions with members) count through their members;
 * participants that are groups count through their members (ownerOptions, else groupMembers).
 * With ownerToo, the event's owner also counts.
 *
 * Always yes when the event has no participants (as the short record of a push message can), or
 * owner is not set, empty, or has no length (a number); also yes when there are no ownerOptions.
 * A single owner is compared loosely (5 == "5"); owners in a list strictly, so numbers in a list do
 * not match the string ids of participants.
 *
 * @param event
 * @param owner a single owner id or a list of them
 * @param settings
 */
export function ownerCheck(event : Pick<AnyEventRecord, "owner"> & Partial<Pick<AnyEventRecord, "participants">>, owner : any,
	settings : OwnerCheckSettings = {}) : boolean
{
	const options : any = settings.ownerOptions ?? null;
	let owner_too = settings.ownerToo;
	if(typeof owner_too === 'undefined' && settings.statusFilter)
	{
		owner_too = settings.statusFilter === 'owner';
	}
	let owner_match = true;
	let parent_owner : any[];
	if(event.participants && typeof owner != 'undefined' && owner.length > 0)
	{
		parent_owner = typeof owner !== 'object' ? [owner] : [...owner];
		owner_match = false;
		if(!options)
		{
			owner_match = true;
		}
		const length = parent_owner.length;
		for(let i = 0; i < length; i++)
		{
			const current = parent_owner[i];
			if((isNaN(current) || current < 0) && options && typeof options.find == "function")
			{
				const resource = options.find(element => element.value == current) || {};
				if(resource && resource.resources)
				{
					parent_owner.splice(i, 1);
					i--;
					parent_owner = parent_owner.concat(resource.resources);
				}
			}
		}
		let participants = Object.keys(event.participants);
		for(let i = 0; i < participants.length; i++)
		{
			const id = participants[i];
			if(parseInt(id) < 0)
			{
				let resource;
				if(options && options.find && (resource = options.find(element => element.value === id)) && resource.resources)
				{
					participants = participants.concat(resource.resources);
				}
				else
				{
					const members = settings.groupMembers?.(id);
					if(members)
					{
						participants = participants.concat(Object.keys(members));
					}
				}
			}
			if(owner == id || parent_owner.indexOf(id) >= 0)
			{
				owner_match = true;
				break;
			}
		}
	}
	if(owner_too && !owner_match)
	{
		owner_match = (owner == event.owner || parent_owner.indexOf(event.owner) >= 0);
	}
	return owner_match;
}

/**
 * Does an event pass the status filter, seen from the calendar it is shown in?
 *
 * owner is the shown calendar's owner (not the event's): a string id, or a list of ids of which
 * one passing is enough.  No owner or no event fails; a number or an empty list fails too.
 *
 * - filter "owner": an event owned by the shown owner passes (loose comparison)
 * - filter "no-enum-groups": the shown owner must be a participant
 * - a shown owner that is a group or grouped resource (non-numeric or negative id found in
 *   ownerOptions) is judged by its members that are participants.  With filter "owner" and no
 *   member participating, the event passes unless its owner is the first entry of the member
 *   list: an owner that is no member at all passes too.
 * - then the shown owner's status letter decides: "all" and unknown filters (and "owner",
 *   "no-enum-groups", "hideprivate") pass; "default" fails rejected; "accepted", "unknown",
 *   "tentative", "delegated", "rejected" pass only that status; "not-unknown" fails unanswered;
 *   "showonlypublic" passes `public` events; "deleted" returns the `deleted` value itself (a
 *   timestamp or a falsy value).  A shown owner that is not a participant has no status.
 */
export function statusCheck(event : AnyEventRecord, filter : string, owner : any, ownerOptions? : OptionEntry[] | null) : any
{
	if(!owner || !event)
	{
		return false;
	}
	if(typeof owner !== "string")
	{
		let pass = false;
		for(let j = 0; j < owner.length && pass == false; j++)
		{
			pass = pass || statusCheck(event, filter, owner[j], ownerOptions);
		}
		return pass;
	}

	if(filter == 'owner' && owner == event.owner)
	{
		return true;
	}

	const participant = event.participants[owner];
	if(!participant && filter === 'no-enum-groups')
	{
		return false;
	}

	const options : any = ownerOptions ?? null;
	if(!participant && (isNaN(parseInt(owner)) || parseInt(owner) < 0) && options && typeof options.find == "function")
	{
		const resource = options.find(element => element.value == owner) || {};
		const matching_participant = typeof resource.resources == "undefined" ?
									 resource :
									 resource.resources.filter(id => typeof event.participants[id] != "undefined");
		if(matching_participant.length > 0)
		{
			return statusCheck(event, filter, matching_participant, ownerOptions);
		}
		else if(filter == 'owner' && resource && resource.resources && resource.resources.indexOf(event.owner))
		{
			return true;
		}
	}

	const status = splitStatus(participant);
	switch(filter)
	{
		default:
		case 'all':
			return true;
		case 'default':
			return status !== 'R';
		case 'accepted':
			return status === 'A';
		case 'unknown':
			return status === 'U';
		case 'tentative':
			return status === 'T';
		case 'delegated':
			return status === 'D';
		case 'rejected':
			return status === 'R';
		case 'hideprivate':
			return true;
		case 'showonlypublic':
			return event.public;
		case 'not-unknown':
			return status !== 'U';
		case 'deleted':
			return event.deleted;
	}
}

/** Where an event is shown: the owner of the day column or planner row, and a day column's day */
export interface EventPlace
{
	owner : any;
	/** The day of a day column (00:00 UTC); not set for a planner row */
	day? : Date | null;
}

/**
 * Is a changed record still for the place the event is shown in?
 *
 * No for a deleted record (null) or when the event no longer belongs to the place's owner
 * (ownerCheck()).  Otherwise yes when the record's `date` equals the date of the record shown so
 * far, or, in a day column, when the column's day lies between the record's start and end (read
 * with parseEventDate()).
 *
 * @param incoming the changed record, null when it was deleted
 * @param current the record shown so far (its `date` is the day it is shown on)
 * @param place
 * @param settings for the owner check
 */
export function sameDayCheck(incoming : AnyEventRecord | null, current : AnyEventRecord, place : EventPlace, settings : OwnerCheckSettings = {}) : boolean
{
	if(incoming === null)
	{
		return false;
	}
	const owner_match = ownerCheck(incoming, place.owner, settings);
	if(owner_match && current?.date && incoming.date === current.date)
	{
		return true;
	}
	return !!(owner_match && place.day && place.day >= toEventDate(incoming.start) && place.day <= toEventDate(incoming.end));
}

/**
 * The number of owners from which a day or week view shows them together in one calendar,
 * instead of one calendar per owner: the preference "day_consolidate" (6 unless set) or
 * "week_consolidate" (4 unless set)
 *
 * @param egw
 * @param view "day" for the day view, "week" for the week and 4-day views
 */
export function consolidateFrom(egw : any, view : "day" | "week") : number
{
	return parseInt("" + egw?.preference?.(view + "_consolidate", "calendar")) || (view === "day" ? 6 : 4);
}

/**
 * The cache id of the list of event ids of one day and owner:
 * "calendar_daywise::<Ymd>" plus "-<owner>" unless the owner is empty, 0 or the current user.
 * date is "Ymd" or a Date (its UTC day).
 */
export function daywiseCacheId(date : string | Date, owner : any, currentUser : string | number) : string
{
	if(typeof date === 'object' && date)
	{
		date = ymd(date);
	}
	let _owner = (owner && owner.toString() != '0') ? owner.toString() : '';
	if(_owner == currentUser)
	{
		_owner = '';
	}
	return 'calendar_daywise::' + date + (_owner ? '-' + _owner : '');
}

/**
 * The day lists to store after a record moved to another day (sameDayCheck() said no): the
 * shown record's id leaves the list of its old day and the incoming id joins the list of the new
 * day.  Returns the new lists by cache id, nothing when old and new list are the same.
 *
 * - The old list is always returned, also when it was not known (then as an empty list); without
 *   a date of the shown record its cache id is "".
 * - Removing an id that is not in the old list removes the last id of that list instead.
 * - The new list is returned only when it is known (lookup gives a list), so an unloaded day stays
 *   unloaded.
 *
 * @param incoming the changed record
 * @param current the record shown so far
 * @param owner the place's owner
 * @param currentUser
 * @param lookup the stored list for a cache id, null or undefined when there is none
 */
export function daywiseListChanges(incoming : AnyEventRecord, current : AnyEventRecord, owner : any, currentUser : string | number,
								   lookup : (cache_id : string) => string[] | null | undefined) : { [cache_id : string] : string[] }
{
	const new_cache_id = daywiseCacheId(incoming.date, owner, currentUser);
	const old_cache_id = current?.date ? daywiseCacheId(current.date, owner, currentUser) : '';
	if(new_cache_id == old_cache_id)
	{
		return {};
	}
	const old_list = [...(lookup(old_cache_id) || [])];
	old_list.splice(old_list.indexOf(current?.row_id), 1);
	const changes = {[old_cache_id]: old_list};

	const known = lookup(new_cache_id);
	if(known)
	{
		const new_list = [...known];
		if(new_list.indexOf(incoming.row_id) < 0)
		{
			new_list.push(incoming.row_id);
		}
		changes[new_cache_id] = new_list;
	}
	return changes;
}
