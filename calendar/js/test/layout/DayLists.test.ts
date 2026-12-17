import {assert} from "@open-wc/testing";
import {checkEventValues} from "../../eventInfo";
import {daywiseCacheId, daywiseListChanges, ownerCheck, OwnerCheckSettings, sameDayCheck, statusCheck} from "../../layout/dayLists";
import {CURRENT_USER, EVENTS, GROUP_MEMBERS, OWNER_OPTIONS, PSEUDO_EVENTS} from "../fixtures/events";

/**
 * Contract: the functions of layout/dayLists.ts decide which calendar an event belongs in: the
 * owner check (does it belong to the calendar of this owner, which may be a user, a group, a list
 * or a resource), the status filter check (does it pass the filter there), and the same-day check
 * (is a changed record still for its day column or planner row), with the day list changes for a
 * record that moved to another day.
 *
 * Why it matters: day columns and planner rows decide with these functions which events they
 * show and which day lists they update, so a difference changes what users see in their calendar.
 *
 * Setup: records from fixtures/events.ts as the event draws them (checked, on the day
 * 2026-12-15); current user 5; owner options OWNER_OPTIONS (none where a case says so); group
 * members from GROUP_MEMBERS; status filter "default".  The owners are the ones of OWNERS below:
 * a single owner is an id (a string, or in one case a number), several are a list.
 *
 * Pass criteria: every table row equals the result; no function changes the record it is given.
 *
 * Environment: no network.
 */

/** Whose calendar an event is checked against: the owner of the day column or planner row it would be put in */
const OWNERS : { [name : string] : any } = {
	'me': '5',
	'me as number': 5,
	'other user': '7',
	'third user': '8',
	'me and other': ['5', '7'],
	'other and third': ['7', '8'],
	'group with me': '-12',
	'group without me': '-13',
	'group with me, in a list': ['-12'],
	'resource': 'r3',
	'list': 'l9',
	'nobody': '',
	'empty list': []
};

/**
 * The owners (names of OWNERS) an event belongs to, with the filter "default" (and with the
 * owner not counting), with the filter "owner", and when the event's owner counts as a participant
 */
const OWNER_CHECKS : { event : string, default : string[], ownerFilter : string[], ownerCounts : string[] }[] = [
	{
		event: 'plain timed',
		default: ['me', 'me as number', 'me and other', 'group with me', 'group with me, in a list', 'nobody', 'empty list'],
		ownerFilter: ['me', 'me as number', 'me and other', 'group with me', 'group with me, in a list', 'nobody', 'empty list'],
		ownerCounts: ['me', 'me as number', 'me and other', 'group with me', 'group with me, in a list', 'nobody', 'empty list']
	},
	{
		event: 'me rejected',
		default: ['me', 'me as number', 'other user', 'me and other', 'other and third', 'group with me', 'group with me, in a list', 'list', 'nobody', 'empty list'],
		ownerFilter: ['me', 'me as number', 'other user', 'me and other', 'other and third', 'group with me', 'group with me, in a list', 'list', 'nobody', 'empty list'],
		ownerCounts: ['me', 'me as number', 'other user', 'me and other', 'other and third', 'group with me', 'group with me, in a list', 'list', 'nobody', 'empty list']
	},
	{
		event: 'not a participant, my event',
		default: ['me as number', 'other user', 'third user', 'me and other', 'other and third', 'group with me', 'group without me', 'group with me, in a list', 'list', 'nobody', 'empty list'],
		ownerFilter: ['me', 'me as number', 'other user', 'third user', 'me and other', 'other and third', 'group with me', 'group without me', 'group with me, in a list', 'list', 'nobody', 'empty list'],
		ownerCounts: ['me', 'me as number', 'other user', 'third user', 'me and other', 'other and third', 'group with me', 'group without me', 'group with me, in a list', 'list', 'nobody', 'empty list']
	},
	{
		event: 'not a participant, not my event',
		default: ['me as number', 'other user', 'third user', 'me and other', 'other and third', 'group with me', 'group without me', 'group with me, in a list', 'list', 'nobody', 'empty list'],
		ownerFilter: ['me as number', 'other user', 'third user', 'me and other', 'other and third', 'group with me', 'group without me', 'group with me, in a list', 'list', 'nobody', 'empty list'],
		ownerCounts: ['me as number', 'other user', 'third user', 'me and other', 'other and third', 'group with me', 'group without me', 'group with me, in a list', 'list', 'nobody', 'empty list']
	},
	{
		event: 'several participants and roles',
		default: ['me', 'me as number', 'other user', 'third user', 'me and other', 'other and third', 'group with me', 'group without me', 'group with me, in a list', 'resource', 'list', 'nobody', 'empty list'],
		ownerFilter: ['me', 'me as number', 'other user', 'third user', 'me and other', 'other and third', 'group with me', 'group without me', 'group with me, in a list', 'resource', 'list', 'nobody', 'empty list'],
		ownerCounts: ['me', 'me as number', 'other user', 'third user', 'me and other', 'other and third', 'group with me', 'group without me', 'group with me, in a list', 'resource', 'list', 'nobody', 'empty list']
	},
	{
		event: 'group invited',
		default: ['me', 'me as number', 'other user', 'me and other', 'other and third', 'group with me', 'group with me, in a list', 'list', 'nobody', 'empty list'],
		ownerFilter: ['me', 'me as number', 'other user', 'me and other', 'other and third', 'group with me', 'group with me, in a list', 'list', 'nobody', 'empty list'],
		ownerCounts: ['me', 'me as number', 'other user', 'me and other', 'other and third', 'group with me', 'group with me, in a list', 'list', 'nobody', 'empty list']
	},
	{
		event: 'unlisted group invited',
		default: ['me', 'me as number', 'me and other', 'group with me', 'group without me', 'group with me, in a list', 'nobody', 'empty list'],
		ownerFilter: ['me', 'me as number', 'other user', 'me and other', 'other and third', 'group with me', 'group without me', 'group with me, in a list', 'list', 'nobody', 'empty list'],
		ownerCounts: ['me', 'me as number', 'other user', 'me and other', 'other and third', 'group with me', 'group without me', 'group with me, in a list', 'list', 'nobody', 'empty list']
	},
	{
		event: 'only a resource',
		default: ['me as number', 'resource', 'nobody', 'empty list'],
		ownerFilter: ['me', 'me as number', 'me and other', 'group with me', 'group with me, in a list', 'resource', 'nobody', 'empty list'],
		ownerCounts: ['me', 'me as number', 'me and other', 'group with me', 'group with me, in a list', 'resource', 'nobody', 'empty list']
	},
	{
		event: 'only a contact',
		default: ['me as number', 'list', 'nobody', 'empty list'],
		ownerFilter: ['me', 'me as number', 'me and other', 'group with me', 'group with me, in a list', 'list', 'nobody', 'empty list'],
		ownerCounts: ['me', 'me as number', 'me and other', 'group with me', 'group with me, in a list', 'list', 'nobody', 'empty list']
	},
	{
		event: 'no participants',
		default: ['me as number', 'nobody', 'empty list'],
		ownerFilter: ['me', 'me as number', 'me and other', 'group with me', 'group with me, in a list', 'nobody', 'empty list'],
		ownerCounts: ['me', 'me as number', 'me and other', 'group with me', 'group with me, in a list', 'nobody', 'empty list']
	}
];

/** The status filters of the calendar, and one that does not exist */
const STATUS_FILTERS = [
	'all', 'default', 'accepted', 'unknown', 'tentative', 'delegated', 'rejected', 'owner', 'hideprivate',
	'showonlypublic', 'no-enum-groups', 'not-unknown', 'deleted', 'no such filter'
];

/** The filters (of STATUS_FILTERS) an event passes, seen from the calendar of an owner (of OWNERS): event, owner, filters passed */
const STATUS_CHECKS : [string, string, string[]][] = [
	['me accepted', 'me', ['all', 'default', 'accepted', 'owner', 'hideprivate', 'showonlypublic', 'no-enum-groups', 'not-unknown', 'no such filter']],
	['me rejected', 'me', ['all', 'rejected', 'owner', 'hideprivate', 'showonlypublic', 'no-enum-groups', 'not-unknown', 'no such filter']],
	['me rejected', 'group with me', ['all', 'default', 'accepted', 'rejected', 'owner', 'hideprivate', 'showonlypublic', 'not-unknown', 'no such filter']],
	['me rejected', 'other user', ['all', 'default', 'accepted', 'owner', 'hideprivate', 'showonlypublic', 'no-enum-groups', 'not-unknown', 'no such filter']],
	['me tentative', 'me', ['all', 'default', 'tentative', 'owner', 'hideprivate', 'showonlypublic', 'no-enum-groups', 'not-unknown', 'no such filter']],
	['me unknown', 'me', ['all', 'default', 'unknown', 'owner', 'hideprivate', 'showonlypublic', 'no-enum-groups', 'no such filter']],
	['me delegated', 'me', ['all', 'default', 'delegated', 'owner', 'hideprivate', 'showonlypublic', 'no-enum-groups', 'not-unknown', 'no such filter']],
	['me accepted with quantity and role', 'me', ['all', 'default', 'accepted', 'owner', 'hideprivate', 'showonlypublic', 'no-enum-groups', 'not-unknown', 'no such filter']],
	['not a participant, my event', 'me', ['all', 'default', 'owner', 'hideprivate', 'showonlypublic', 'not-unknown', 'no such filter']],
	['several participants and roles', 'other user', ['all', 'default', 'tentative', 'owner', 'hideprivate', 'showonlypublic', 'no-enum-groups', 'not-unknown', 'no such filter']],
	['several participants and roles', 'group with me', ['all', 'default', 'unknown', 'owner', 'hideprivate', 'showonlypublic', 'no-enum-groups', 'no such filter']],
	['group invited', 'me', ['all', 'default', 'owner', 'hideprivate', 'showonlypublic', 'not-unknown', 'no such filter']],
	['group invited', 'group with me', ['all', 'default', 'unknown', 'owner', 'hideprivate', 'showonlypublic', 'no-enum-groups', 'no such filter']],
	['only a resource', 'me', ['all', 'default', 'owner', 'hideprivate', 'showonlypublic', 'not-unknown', 'no such filter']],
	['private, readable', 'me', ['all', 'default', 'accepted', 'owner', 'hideprivate', 'no-enum-groups', 'not-unknown', 'no such filter']],
	['private, readable', 'other user', ['all', 'default', 'owner', 'hideprivate', 'not-unknown', 'no such filter']],
	['deleted', 'me', ['all', 'default', 'accepted', 'owner', 'hideprivate', 'showonlypublic', 'no-enum-groups', 'not-unknown', 'deleted', 'no such filter']],
	['infolog entry', 'me', ['all', 'default', 'owner', 'hideprivate', 'showonlypublic', 'not-unknown', 'no such filter']],
	['me accepted', 'me as number', []],
	['me accepted', 'nobody', []]
];

/**
 * Whether a changed record is still for its place, for an event shown on 2026-12-15: per place,
 * the answer for the unchanged record, for one that starts a day earlier, for one moved three days
 * later, and for a deleted one
 */
const SAME_DAY_CHECKS : { event : string, places : { [place : string] : boolean[] } }[] = [
	{
		event: 'plain timed',
		places: {
			'day column 20261214': [true, false, false, false],
			'day column 20261215': [true, true, false, false],
			'day column 20261216': [true, false, false, false],
			'day column 20261218': [true, false, false, false],
			'day column 20261215 of third user': [false, false, false, false],
			'planner row': [true, false, false, false]
		}
	},
	{
		event: 'multi-day timed',
		places: {
			'day column 20261214': [true, false, false, false],
			'day column 20261215': [true, true, false, false],
			'day column 20261216': [true, true, false, false],
			'day column 20261218': [true, false, false, false],
			'day column 20261215 of third user': [false, false, false, false],
			'planner row': [true, false, false, false]
		}
	},
	{
		event: 'over midnight',
		places: {
			'day column 20261214': [true, false, false, false],
			'day column 20261215': [true, true, false, false],
			'day column 20261216': [true, true, false, false],
			'day column 20261218': [true, false, false, false],
			'day column 20261215 of third user': [false, false, false, false],
			'planner row': [true, false, false, false]
		}
	},
	{
		event: 'not a participant, not my event',
		places: {
			'day column 20261214': [false, false, false, false],
			'day column 20261215': [false, false, false, false],
			'day column 20261216': [false, false, false, false],
			'day column 20261218': [false, false, false, false],
			'day column 20261215 of third user': [true, true, false, false],
			'planner row': [false, false, false, false]
		}
	}
];

describe('dayLists', () =>
{
	const ownerSettings = (extra : OwnerCheckSettings = {}) : OwnerCheckSettings => ({
		ownerOptions: OWNER_OPTIONS,
		groupMembers: id => GROUP_MEMBERS[id] || {},
		statusFilter: 'default',
		...extra
	});

	const copy = (value : any) => JSON.parse(JSON.stringify(value));

	/** A record as the event draws it: checked and on the day of its column (2026-12-15) */
	function prepared(name : string, day = '20261215')
	{
		const {start_m, end_m, ...record} = copy(EVENTS[name] ?? PSEUDO_EVENTS[name]);
		return {...checkEventValues(record), date: day};
	}

	describe('ownerCheck()', () =>
	{
		const passing = (event : string, extra : OwnerCheckSettings) => Object.keys(OWNERS).filter(name =>
			ownerCheck(prepared(event), copy({owner: OWNERS[name]}).owner, ownerSettings(extra)));

		for(const {event, default: byDefault, ownerFilter, ownerCounts} of OWNER_CHECKS)
		{
			it(`${event}: belongs to ${byDefault.length} of the ${Object.keys(OWNERS).length} owners`, () =>
			{
				assert.deepEqual(passing(event, {}), byDefault, 'default filter');
				assert.deepEqual(passing(event, {ownerToo: false}), byDefault, 'owner does not count');
			});

			it(`${event}: with the filter "owner" belongs to ${ownerFilter.length} owners, with its owner counting ${ownerCounts.length}`, () =>
			{
				assert.deepEqual(passing(event, {statusFilter: 'owner'}), ownerFilter, 'filter owner');
				assert.deepEqual(passing(event, {ownerToo: true}), ownerCounts, 'owner counts');
			});
		}

		it('belongs to every owner when there is no list of owner options', () =>
		{
			for(const event of OWNER_CHECKS.map(c => c.event))
			{
				for(const name of Object.keys(OWNERS))
				{
					assert.isTrue(ownerCheck(prepared(event), copy({owner: OWNERS[name]}).owner, ownerSettings({ownerOptions: null})), `${event}, ${name}`);
				}
			}
		});
	});

	describe('statusCheck()', () =>
	{
		for(const [event, owner, passes] of STATUS_CHECKS)
		{
			it(`${event}, seen from ${owner}: passes ${passes.filter(f => f !== 'no such filter').join(', ')}`, () =>
			{
				const passed = STATUS_FILTERS.filter(filter =>
					statusCheck(prepared(event), filter, copy({owner: OWNERS[owner]}).owner, OWNER_OPTIONS));
				assert.deepEqual(passed, STATUS_FILTERS.filter(f => passes.includes(f)));
			});
		}

		it('sees a group or list through its members who take part', () =>
		{
			const event = prepared('several participants and roles');
			// The Distribution list has the members c44 (no answer yet) and 7 (tentative), both taking part
			assert.isTrue(!!statusCheck(event, 'tentative', 'l9', OWNER_OPTIONS));
			assert.isTrue(!!statusCheck(event, 'unknown', 'l9', OWNER_OPTIONS));
			assert.isFalse(!!statusCheck(event, 'accepted', 'l9', OWNER_OPTIONS));
			// The Board has the members 8 (rejected) and 9 (delegated)
			assert.isTrue(!!statusCheck(event, 'rejected', '-13', OWNER_OPTIONS));
			assert.isTrue(!!statusCheck(event, 'delegated', '-13', OWNER_OPTIONS));
			assert.isFalse(!!statusCheck(event, 'accepted', '-13', OWNER_OPTIONS));
			// Seen from nobody, nothing passes
			assert.isFalse(statusCheck(event, 'all', '', OWNER_OPTIONS));
		});

		it('gives the deletion time as the answer of the filter "deleted"', () =>
		{
			assert.strictEqual(statusCheck(prepared('deleted'), 'deleted', '5', OWNER_OPTIONS), 1797000000);
			assert.isFalse(!!statusCheck(prepared('plain timed'), 'deleted', '5', OWNER_OPTIONS));
		});
	});

	describe('sameDayCheck()', () =>
	{
		const DAY_MS = 86400000;
		const CHANGES = ['unchanged', 'starts a day earlier', 'moved three days later', 'deleted'];

		/** The record shown on 2026-12-15 comes again unchanged, a day earlier, three days later or deleted */
		function incoming(name : string, change : string) : any
		{
			const record : any = prepared(name);
			switch(change)
			{
				case 'starts a day earlier':
					return {...record, start: new Date(record.start.valueOf() - DAY_MS), date: '20261214'};
				case 'moved three days later':
					return {
						...record,
						start: new Date(record.start.valueOf() + 3 * DAY_MS),
						end: new Date(record.end.valueOf() + 3 * DAY_MS),
						date: '20261218'
					};
				case 'deleted':
					return null;
			}
			return prepared(name);
		}

		const column = (day : string, owner = '' + CURRENT_USER) => ({
			owner,
			day: new Date(`${day.substring(0, 4)}-${day.substring(4, 6)}-${day.substring(6, 8)}T00:00:00Z`)
		});

		/** The place named in SAME_DAY_CHECKS */
		function place(name : string)
		{
			const match = name.match(/^day column (\d{8})( of third user)?$/);
			return match ? column(match[1], match[2] ? '8' : '' + CURRENT_USER) : {owner: '' + CURRENT_USER};
		}

		for(const {event, places} of SAME_DAY_CHECKS)
		{
			it(`${event}: stays in the places it belongs to`, () =>
			{
				for(const [name, answers] of Object.entries(places))
				{
					const actual = CHANGES.map(change => sameDayCheck(incoming(event, change), prepared(event), place(name), ownerSettings()));
					assert.deepEqual(actual, answers, name);
				}
			});
		}

		/** The day lists after a changed record: the store before has a list for each of three days */
		function listsAfter(change : string, owner = '' + CURRENT_USER, listed = true) : { [id : string] : string[] }
		{
			const current : any = prepared('plain timed');
			const suffix = owner === '' + CURRENT_USER ? '' : '-' + owner;
			const store = new Map<string, string[]>([
				['calendar_daywise::20261214' + suffix, ['4']],
				['calendar_daywise::20261215' + suffix, listed ? ['1', current.row_id, '2'] : ['1', '2']],
				['calendar_daywise::20261218' + suffix, ['3']]
			]);
			const changes = daywiseListChanges(incoming('plain timed', change), current, owner, CURRENT_USER, id => store.get(id));
			Object.entries(changes).forEach(([id, list]) => store.set(id, list));
			return Object.fromEntries(Array.from(store.entries()).sort());
		}

		it('names the list of a day and owner: the owner is left out when it is empty, 0 or the current user', () =>
		{
			assert.strictEqual(daywiseCacheId('20261215', '' + CURRENT_USER, CURRENT_USER), 'calendar_daywise::20261215');
			assert.strictEqual(daywiseCacheId('20261215', '', CURRENT_USER), 'calendar_daywise::20261215');
			assert.strictEqual(daywiseCacheId('20261215', 0, CURRENT_USER), 'calendar_daywise::20261215');
			assert.strictEqual(daywiseCacheId('20261215', '8', CURRENT_USER), 'calendar_daywise::20261215-8');
			assert.strictEqual(daywiseCacheId(new Date('2026-12-15T23:30:00Z'), '8', CURRENT_USER), 'calendar_daywise::20261215-8');
		});

		it('leaves a day that is not loaded unloaded, and gives the old list as empty when it is unknown', () =>
		{
			const current : any = prepared('plain timed');
			const changes = daywiseListChanges(incoming('plain timed', 'moved three days later'), current, '' + CURRENT_USER, CURRENT_USER, () => undefined);
			assert.deepEqual(changes, {'calendar_daywise::20261215': []});
		});

		it('does not add an id twice to the list of the new day', () =>
		{
			const current : any = prepared('plain timed');
			const lists : { [id : string] : string[] } = {'calendar_daywise::20261215': [current.row_id], 'calendar_daywise::20261218': ['3', current.row_id]};
			const changes = daywiseListChanges(incoming('plain timed', 'moved three days later'), current, '' + CURRENT_USER, CURRENT_USER, id => lists[id]);
			assert.deepEqual(changes, {'calendar_daywise::20261215': [], 'calendar_daywise::20261218': ['3', current.row_id]});
		});

		it('changes no list when the day stays the same, and has no old list for a record shown without a date', () =>
		{
			const current : any = prepared('plain timed');
			assert.deepEqual(daywiseListChanges(incoming('plain timed', 'moved three days later'), {...current, date: undefined}, '' + CURRENT_USER, CURRENT_USER,
				id => id === 'calendar_daywise::20261218' ? ['3'] : undefined), {'': [], 'calendar_daywise::20261218': ['3', current.row_id]});
			assert.deepEqual(daywiseListChanges(prepared('plain timed') as any, current, '' + CURRENT_USER, CURRENT_USER, () => ['1']), {});
		});

		it('moves the id to the list of the new day when a record moved three days later', () =>
		{
			assert.deepEqual(listsAfter('moved three days later'), {
				'calendar_daywise::20261214': ['4'],
				'calendar_daywise::20261215': ['1', '2'],
				'calendar_daywise::20261218': ['3', '100']
			});
		});

		it('moves the id to the list of the earlier day when a record starts a day earlier', () =>
		{
			assert.deepEqual(listsAfter('starts a day earlier'), {
				'calendar_daywise::20261214': ['4', '100'],
				'calendar_daywise::20261215': ['1', '2'],
				'calendar_daywise::20261218': ['3']
			});
		});

		it('keeps the lists of another owner apart, with the owner in the list id', () =>
		{
			assert.deepEqual(listsAfter('moved three days later', '8'), {
				'calendar_daywise::20261214-8': ['4'],
				'calendar_daywise::20261215-8': ['1', '2'],
				'calendar_daywise::20261218-8': ['3', '100']
			});
		});

		it('removes the last id of the old list when the moved record was not in it', () =>
		{
			assert.deepEqual(listsAfter('moved three days later', '' + CURRENT_USER, false), {
				'calendar_daywise::20261214': ['4'],
				'calendar_daywise::20261215': ['1'],
				'calendar_daywise::20261218': ['3', '100']
			});
		});
	});

	it('does not change the record it is given', () =>
	{
		for(const name of [...Object.keys(EVENTS), ...Object.keys(PSEUDO_EVENTS)])
		{
			const checked = checkEventValues(copy(EVENTS[name] ?? PSEUDO_EVENTS[name]));
			const frozen = JSON.stringify(checked);
			ownerCheck(checked, ['-12', '7'], ownerSettings({ownerToo: true}));
			statusCheck(checked, 'owner', ['-12', 'l9'], OWNER_OPTIONS);
			assert.equal(JSON.stringify(checked), frozen, `other functions: ${name}`);
		}
	});
});
