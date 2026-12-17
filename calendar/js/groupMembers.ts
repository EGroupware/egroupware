/**
 * EGroupware - Calendar - members of the groups that take part in events
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @link https://www.egroupware.org
 */

import type {OptionEntry} from "./eventInfo";

/** Members of a group, keyed by account id */
export type GroupMembers = { [account_id : string] : unknown };

/** Groups looked up so far, for every view of the page; a group without members or whose lookup failed has {} */
const known = new Map<string, GroupMembers>();
/** Lookups under way, by group */
const requests = new Map<string, Promise<void>>();

/**
 * The groups among an event's participants whose members a view cannot tell: groups (negative
 * ids) that the owner options do not list with their members, and that were not looked up yet
 *
 * @param participants the event's participants, keyed by id
 * @param ownerOptions the owners that can be chosen; groups carry their members in `resources`
 */
export function groupsToLookUp(participants : { [id : string] : unknown } | unknown[] | null | undefined,
	ownerOptions? : OptionEntry[] | null) : string[]
{
	if(!participants || Array.isArray(participants))
	{
		return [];
	}
	return Object.keys(participants).filter(id =>
		parseInt(id) < 0 && !known.has(id) && !ownerOptions?.find(option => option.value === id)?.resources
	);
}

/**
 * The members of a group that was looked up, null for one that was not (yet)
 */
export function groupMembers(group : string) : GroupMembers | null
{
	return known.get(group) ?? null;
}

/**
 * Look up the members of groups; they are kept for the life of the page
 *
 * Asks the account data of the given egw object, which answers from what the server sent along
 * with the events when it can.  A group whose lookup fails counts as having no members.
 *
 * @param egw
 * @param groups group ids
 * @return resolves when all of them are known; undefined when they all are already
 */
export function lookUpGroupMembers(egw : any, groups : string[]) : Promise<unknown> | undefined
{
	const waits : Promise<void>[] = [];
	for(const group of groups)
	{
		if(known.has(group))
		{
			continue;
		}
		if(!requests.has(group))
		{
			const request = Promise.resolve()
				.then(() => typeof egw?.accountData === "function" ? egw.accountData(parseInt(group), "account_id", true) : null)
				.then((members : GroupMembers | null) => members ?? {}, () => ({}))
				.then((members : GroupMembers) =>
				{
					known.set(group, members);
					requests.delete(group);
				});
			requests.set(group, request);
		}
		waits.push(requests.get(group));
	}
	return waits.length ? Promise.all(waits) : undefined;
}

/**
 * Forget the groups looked up so far (for tests)
 */
export function forgetGroupMembers()
{
	known.clear();
	requests.clear();
}
