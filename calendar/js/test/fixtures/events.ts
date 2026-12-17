/**
 * Event records for the calendar event tests: its text, icons, classes, attributes, tooltip, and
 * the decisions taken from it (does it belong to this owner, does it pass this status filter, is
 * it part of a series).
 *
 * The records have the shape the server sends to the calendar client.  Times are "user time as
 * UTC": 09:00 for the user is 09:00Z here, whatever the user's timezone.  An empty description or
 * location arrives as a single space, as the server sends it.
 *
 * Plain data: the tests build their expectations from the values written out in them, not from
 * these records.
 */

import type {EventRecord} from "../../eventInfo";

/**
 * An event record; two records also carry the minutes a day column places the part of the event it
 * shows in, see 'continues from yesterday, as placed in a day'
 */
export interface EventFixture extends EventRecord
{
	start_m? : number;
	end_m? : number;
}

/** The day every single day record is on, a Tuesday */
export const EVENT_DAY = '2026-12-15';
const D = EVENT_DAY + 'T';

/** The account the records are looked at as: "me" in the names of the cases */
export const CURRENT_USER = 5;

/** 2026-12-15 09:00 as a timestamp, the occurrence the recurring records are for */
const OCCURRENCE = 1797325200;

/** The occurrence as the records carry it in recur_date */
const OCCURRENCE_DATE = D + '09:00:00Z';

let next_id = 100;

/**
 * A calendar event the way the server sends it, accepted by the current user as only participant.
 * extra replaces or adds fields.
 */
const ev = (title : string, start : string, end : string, extra : Partial<EventFixture> = {}) : EventFixture =>
{
	const id = '' + (next_id++);
	return {
		id: id,
		row_id: id,
		app: 'calendar',
		app_id: id,
		title: title,
		description: ' ',
		location: ' ',
		start: start + 'Z',
		end: end + 'Z',
		date: start.substring(0, 10).replace(/-/g, ''),
		owner: String(CURRENT_USER),
		participants: {'5': 'A'},
		participant_types: {'': ['Me Myself']},
		category: '',
		public: true,
		is_private: false,
		priority: 2,
		non_blocking: false,
		whole_day: false,
		recur_type: 0,
		class: '',
		...extra
	};
};

/** Me and one colleague, with my status; the colleague has accepted */
const withMe = (status : string, label : string) => ({
	participants: {'5': status, '7': 'A'},
	participant_types: {'': ['Me Myself (' + label + ')', 'Other User']}
});

/**
 * Event records.  The key is the name of the case.
 */
export const EVENTS : { [name : string] : EventFixture } = {
	// Time and length
	'plain timed': ev('Meeting', D + '09:00:00', D + '10:00:00', {description: 'Weekly status', location: 'Room 1'}),
	'5 minutes': ev('Reminder', D + '10:00:00', D + '10:05:00'),
	'15 minutes': ev('Standup', D + '10:00:00', D + '10:15:00'),
	'30 minutes': ev('Call', D + '10:00:00', D + '10:30:00'),
	'90 minutes': ev('Workshop', D + '10:00:00', D + '11:30:00'),
	'zero length': ev('Point', D + '10:00:00', D + '10:00:00'),
	'just after midnight': ev('Night', D + '00:00:00', D + '00:30:00'),
	'around noon': ev('Lunch', D + '11:30:00', D + '12:30:00'),
	'afternoon': ev('Review', D + '13:15:00', D + '17:45:00'),
	'whole day': ev('Away', D + '00:00:00', D + '23:59:00', {whole_day: true}),
	'whole day, non-blocking': ev('Trade fair', D + '00:00:00', D + '23:59:00', {whole_day: true, non_blocking: true}),
	'timed, non-blocking': ev('Optional talk', D + '15:00:00', D + '16:00:00', {non_blocking: true}),
	'multi-day timed': ev('Conference', D + '14:00:00', '2026-12-17T11:00:00'),
	'multi-day whole day': ev('Holiday', D + '00:00:00', '2026-12-17T23:59:00', {whole_day: true}),
	'multi-day whole day, non-blocking': ev('School break', D + '00:00:00', '2026-12-17T23:59:00', {
		whole_day: true,
		non_blocking: true
	}),
	'over midnight': ev('Night shift', D + '22:00:00', '2026-12-16T06:00:00'),
	// What a day column sets on the part of a longer event it shows: minutes from midnight of that day
	'continues from yesterday, as placed in a day': ev('Night shift, 2nd day', '2026-12-14T22:00:00', D + '06:00:00', {
		start_m: 0,
		end_m: 360
	}),
	'continues past midnight, as placed in a day': ev('Late', D + '00:00:00', '2026-12-16T01:00:00', {
		start_m: 0,
		end_m: 1500
	}),

	// Privacy
	'private, readable': ev('Dentist', D + '09:00:00', D + '10:00:00', {public: false}),
	'private, not readable': ev('private', D + '09:00:00', D + '10:00:00', {
		public: false,
		is_private: true,
		owner: '7',
		participants: {'7': 'A'},
		participant_types: {'': ['Other User']},
		class: 'rowNoEdit rowNoDelete rowNoView '
	}),
	'private, not readable, with everything': ev('private', D + '09:00:00', D + '10:00:00', {
		public: false,
		is_private: true,
		owner: '7',
		participants: {'7': 'A', '5': 'U'},
		participant_types: {'': ['Other User', 'Me Myself']},
		class: 'rowNoEdit rowNoDelete rowNoView ',
		priority: 3,
		recur_type: 1,
		row_id: '129:' + OCCURRENCE,
		app_id: '129:' + OCCURRENCE,
		recur_date: OCCURRENCE_DATE,
		alarm: {'cal:129:0': {offset: 900, all: true}},
		non_blocking: true,
		category: '10'
	}),

	// My own status
	'me accepted': ev('Accepted', D + '09:00:00', D + '10:00:00', withMe('A', 'accepted')),
	'me rejected': ev('Rejected', D + '09:00:00', D + '10:00:00', withMe('R', 'rejected')),
	'me tentative': ev('Tentative', D + '09:00:00', D + '10:00:00', withMe('T', 'tentative')),
	'me unknown': ev('No answer yet', D + '09:00:00', D + '10:00:00', withMe('U', 'no response')),
	'me delegated': ev('Delegated', D + '09:00:00', D + '10:00:00', withMe('D', 'delegated')),
	'me unknown, only participant': ev('Invitation', D + '09:00:00', D + '10:00:00', {participants: {'5': 'U'}}),
	'me accepted with quantity and role': ev('Chairing', D + '09:00:00', D + '10:00:00', {
		participants: {'5': 'A2CHAIR', '7': 'A'},
		participant_types: {'': ['Me Myself (2) (accepted, chair)', 'Other User']}
	}),

	// Other participants
	'other unknown, me accepted': ev('Waiting for answer', D + '09:00:00', D + '10:00:00', {
		participants: {'5': 'A', '7': 'U'},
		participant_types: {'': ['Me Myself', 'Other User (no response)']}
	}),
	'other rejected, me accepted': ev('One declined', D + '09:00:00', D + '10:00:00', {
		participants: {'5': 'A', '7': 'R'},
		participant_types: {'': ['Me Myself', 'Other User (rejected)']}
	}),
	'not a participant, my event': ev('Organised for others', D + '09:00:00', D + '10:00:00', {
		participants: {'7': 'A', '8': 'T'},
		participant_types: {'': ['Other User', 'Third User (tentative)']}
	}),
	'not a participant, not my event': ev('Colleagues only', D + '09:00:00', D + '10:00:00', {
		owner: '7',
		participants: {'7': 'A', '8': 'A'},
		participant_types: {'': ['Other User', 'Third User']},
		class: 'rowNoEdit rowNoDelete '
	}),
	'several participants and roles': ev('Project kick-off', D + '09:00:00', D + '12:00:00', {
		participants: {
			'5': 'ACHAIR',
			'7': 'TOPT-PARTICIPANT',
			'8': 'R',
			'9': 'D',
			'-12': 'U',
			'r3': 'A2',
			'c44': 'U',
			'ejane@example.org': 'UNON-PARTICIPANT'
		},
		participant_types: {
			'': ['Me Myself (accepted, chair)', 'Other User (tentative, optional)', 'Third User (rejected)',
				'Fourth User (delegated)', 'Sales group (no response)'],
			'Resources': ['Meeting room (2)'],
			'Addressbook': ['Contact, Carl (no response)'],
			'email': ['jane@example.org (no response, non-participant)']
		},
		location: 'Meeting room'
	}),
	'group invited': ev('Team meeting', D + '09:00:00', D + '10:00:00', {
		owner: '7',
		participants: {'-12': 'U'},
		participant_types: {'': ['Sales group (no response)']}
	}),
	'unlisted group invited': ev('Other team meeting', D + '09:00:00', D + '10:00:00', {
		owner: '7',
		participants: {'-20': 'U'},
		participant_types: {'': ['Support group (no response)']}
	}),
	'only a resource': ev('Room blocked', D + '09:00:00', D + '10:00:00', {
		participants: {'r3': 'A'},
		participant_types: {'Resources': ['Meeting room']}
	}),
	'only a contact': ev('Customer visit', D + '09:00:00', D + '10:00:00', {
		participants: {'c44': 'U'},
		participant_types: {'Addressbook': ['Contact, Carl (no response)']}
	}),
	'no participants': ev('Nobody', D + '09:00:00', D + '10:00:00', {participants: {}, participant_types: {}}),

	// Recurrence
	'series occurrence': ev('Weekly', D + '09:00:00', D + '10:00:00', {
		id: '300',
		row_id: '300:' + OCCURRENCE,
		app_id: '300:' + OCCURRENCE,
		recur_type: 2,
		recur_date: OCCURRENCE_DATE,
		recure: 'Weekly on Tuesday'
	}),
	'series occurrence, whole day': ev('Yearly', D + '00:00:00', D + '23:59:00', {
		id: '301',
		row_id: '301:' + (OCCURRENCE - 9 * 3600),
		app_id: '301:' + (OCCURRENCE - 9 * 3600),
		whole_day: true,
		recur_type: 6,
		recur_date: D + '00:00:00Z'
	}),
	'exception of a series': ev('Weekly, moved', D + '11:00:00', D + '12:00:00', {
		id: '303',
		row_id: '303',
		app_id: '303',
		recur_type: 0,
		reference: 300,
		recurrence: OCCURRENCE
	}),
	'single, no row id': ev('Single', D + '09:00:00', D + '10:00:00', {id: '304', row_id: undefined, app_id: '304'}),

	// Alarm, priority
	'with alarm': ev('Alarmed', D + '09:00:00', D + '10:00:00', {
		alarm: {'cal:310:0': {id: 'cal:310:0', offset: 900, time: OCCURRENCE - 900, owner: 5, all: false}}
	}),
	'with empty alarm list': ev('No alarm', D + '09:00:00', D + '10:00:00', {alarm: []}),
	'high priority': ev('Urgent', D + '09:00:00', D + '10:00:00', {priority: 3}),
	'low priority': ev('Whenever', D + '09:00:00', D + '10:00:00', {priority: 1}),
	'everything at once': ev('All flags', D + '09:00:00', D + '10:00:00', {
		id: '320',
		row_id: '320:' + OCCURRENCE,
		app_id: '320:' + OCCURRENCE,
		recur_type: 2,
		recur_date: OCCURRENCE_DATE,
		public: false,
		priority: 3,
		non_blocking: true,
		alarm: {'cal:320:0': {offset: 900}},
		participants: {'5': 'U', '7': 'A', 'r3': 'A'},
		participant_types: {'': ['Me Myself (no response)', 'Other User'], 'Resources': ['Meeting room']},
		'##videoconference': 'room-320',
		category: '10,12',
		description: 'Everything set',
		location: 'Room 1'
	}),

	// Categories.  10 has a colour, 11 an icon, 12 is a sub-category of 11 with an icon, 99 is not known
	'one category': ev('Categorised', D + '09:00:00', D + '10:00:00', {category: '10'}),
	'category with icon': ev('Travelling', D + '09:00:00', D + '10:00:00', {category: '11'}),
	'several categories': ev('Flight to customer', D + '09:00:00', D + '10:00:00', {category: '10,12'}),
	'category 0': ev('Category zero', D + '09:00:00', D + '10:00:00', {category: '0'}),
	'unknown category': ev('Category gone', D + '09:00:00', D + '10:00:00', {category: '99'}),

	// Entries of other applications
	'infolog entry': ev('Call customer', D + '09:00:00', D + '10:00:00', {
		id: 'infolog123',
		row_id: 'infolog123',
		app: 'infolog',
		app_id: '123',
		participants: {'5': ''},
		class: 'rowNoEdit '
	}),
	'infolog entry with its own icons': ev('Write offer', D + '09:00:00', D + '10:00:00', {
		id: 'infolog124',
		row_id: 'infolog124',
		app: 'infolog',
		app_id: '124',
		participants: {'5': ''},
		icons: ['<et2-image src="infolog/task" label="task"></et2-image>', '<et2-image src="infolog/ongoing" label="ongoing"></et2-image>'],
		class: 'rowNoEdit rowNoDelete'
	}),
	'entry of an application without icon': ev('Booked time', D + '09:00:00', D + '10:00:00', {
		id: 'timesheet55',
		row_id: 'timesheet55',
		app: 'timesheet',
		app_id: '55',
		participants: {'5': ''},
		class: 'rowNoEdit '
	}),
	'no application given': ev('No app', D + '09:00:00', D + '10:00:00', {app: undefined}),

	// Text
	'long title and location': ev(
		'Quarterly planning and budget review for all departments including the regional offices, with a guest speaker from head office',
		D + '09:00:00', D + '10:00:00', {
			location: 'Conference centre, building 4, third floor, large auditorium at the end of the east corridor behind the cafeteria',
			description: 'Please read the documents beforehand.\nBring your own figures.\n\nLunch is provided.'
		}),
	'html special characters': ev('<b>Q&A</b> "quoted" \'single\' <script>alert(1)</script>', D + '09:00:00', D + '10:00:00', {
		description: '<i>Agenda</i> & "notes" <script>alert(2)</script>',
		location: 'Room <1> & "2"',
		participant_types: {'': ['Me &amp; Myself']}
	}),
	'links in description and location': ev('With links', D + '09:00:00', D + '10:00:00', {
		description: 'See https://example.org/agenda?a=1&b=2 or mail to jane@example.org',
		location: 'https://example.org/room'
	}),
	'empty description and location': ev('Empty strings', D + '09:00:00', D + '10:00:00', {description: '', location: ''}),
	'video conference': ev('Video call', D + '09:00:00', D + '10:00:00', {'##videoconference': 'room-abc'}),
	'video conference with location': ev('Hybrid "meeting"', D + '09:00:00', D + '10:00:00', {
		'##videoconference': 'room-def',
		location: 'Room 1'
	}),

	// Deleted
	'deleted': ev('Cancelled', D + '09:00:00', D + '10:00:00', {deleted: 1797000000, class: 'rowDeleted rowInactive '})
};

/**
 * A birthday or holiday shown as an event, as the day column makes it: no application id and no
 * description, start and end at midnight of the day, no participants, owned by the column's
 * owners
 */
const pseudo = (name : string, owner : string, className : string) : EventFixture => ({
	id: encodeURIComponent(name),
	row_id: encodeURIComponent(name),
	app: 'calendar',
	app_id: '',
	title: name,
	description: '',
	location: '',
	start: D + '00:00:00Z',
	end: D + '00:00:00Z',
	date: '20261215',
	owner: owner,
	participants: {},
	participant_types: {},
	category: '',
	public: true,
	is_private: false,
	priority: 0,
	non_blocking: false,
	whole_day: true,
	whole_day_on_top: true,
	recur_type: 0,
	class: className,
	readonly_holiday: true
});

/** Birthdays and holidays shown as events.  These are made up by the day column, not sent by the server. */
export const PSEUDO_EVENTS : { [name : string] : EventFixture } = {
	'birthday': pseudo('Jane Doe', '5', 'calendar_calBirthday'),
	'holiday': pseudo('Founding day', '5,7', 'calendar_calHoliday')
};

/**
 * Pairs of records drawn one after the other by the same event, to see that nothing of the first
 * is left over in the second: [first, second], both names from EVENTS.
 */
export const REDRAWS : [string, string][] = [
	['private, not readable', 'plain timed'],
	['deleted', 'plain timed'],
	['several categories', 'one category'],
	['me unknown', 'me accepted'],
	['whole day, non-blocking', 'plain timed'],
	['everything at once', 'plain timed']
];

/**
 * Categories the calendar knows: value, label, and optional colour, icon and sub-categories
 */
export const CATEGORIES = [
	{value: '10', label: 'Customer', color: '#aa0000'},
	{
		value: '11', label: 'Travel', icon: 'travel.svg', children: [
			{value: '12', label: 'Flight <intl>', icon: 'flight.svg'}
		]
	}
];

/**
 * The calendars that can be chosen to look at.  A group or list carries its members as resources.
 */
export const OWNER_OPTIONS = [
	{value: '5', label: 'Me Myself'},
	{value: '7', label: 'Other User'},
	{value: '8', label: 'Third User'},
	{value: '-12', label: 'Sales group', resources: ['5', '7']},
	{value: '-13', label: 'Board', resources: ['8', '9']},
	{value: 'r3', label: 'Meeting room'},
	{value: 'l9', label: 'Distribution list', resources: ['c44', '7']}
];

/** Members of groups that are not among OWNER_OPTIONS, as an account lookup returns them */
export const GROUP_MEMBERS = {
	'-20': {'5': 'Me Myself', '9': 'Fourth User'}
};
