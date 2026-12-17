/**
 * Date ranges, owners, categories and events for the planner tests: which scales (months, weeks,
 * days, hours) a range gets and what they show, which rows each way of grouping (by user, by
 * month, by category) offers, and which events land in which row.
 *
 * Times are "user time as UTC", the form the calendar client keeps them in: 09:00 for the user is
 * 09:00Z here, whatever the user's timezone.
 *
 * Plain data, no imports: the tests write their expectations out, they do not derive them from
 * these data.
 */

export interface PlannerRange
{
	/** First day shown, 00:00:00 */
	start : string;
	/** Last day shown, 23:59:59 */
	end : string;
}

const range = (from : string, to : string = from) : PlannerRange =>
	({start: from + 'T00:00:00Z', end: to + 'T23:59:59Z'});

/**
 * The moment the tests take as "now": a Wednesday noon, inside most of the December ranges, so
 * the day scale has a today to mark.
 */
export const NOW = '2026-12-16T12:00:00Z';

/**
 * Ranges the planner is shown for.  The key is the name of the case.
 *
 * The lengths either side of 6, 7, 60 and 120 days are where the scales shown change.
 */
export const RANGES : { [name : string] : PlannerRange } = {
	'1 day': range('2026-12-16'),
	'2 days': range('2026-12-16', '2026-12-17'),
	'3 days': range('2026-12-15', '2026-12-17'),
	'4 days, Friday to Monday': range('2026-12-18', '2026-12-21'),
	'5 days': range('2026-12-14', '2026-12-18'),
	'6 days': range('2026-12-14', '2026-12-19'),
	'1 week': range('2026-12-14', '2026-12-20'),
	'1 week, starting on the 31st': range('2026-08-31', '2026-09-06'),
	'8 days': range('2026-12-14', '2026-12-21'),
	'2 weeks': range('2026-12-14', '2026-12-27'),
	'2 weeks, starting mid-week': range('2026-12-10', '2026-12-23'),
	'3 weeks over the year end': range('2026-12-21', '2027-01-10'),
	'February': range('2026-02-01', '2026-02-28'),
	'1 month': range('2026-12-01', '2026-12-31'),
	'6 weeks': range('2026-11-30', '2027-01-10'),
	'59 days': range('2026-11-01', '2026-12-29'),
	'60 days': range('2026-11-01', '2026-12-30'),
	'3 months': range('2026-10-01', '2026-12-31'),
	'119 days': range('2026-09-01', '2026-12-28'),
	'120 days': range('2026-09-01', '2026-12-29'),
	'1 year': range('2026-01-01', '2026-12-31')
};

/**
 * Holidays and birthdays by year, then day (Ymd), in the form the server reports them: an entry
 * with a birthyear is a birthday, any other a holiday.
 */
export const HOLIDAYS : { [year : number] : { [day : string] : { name : string, birthyear? : number }[] } } = {
	2026: {
		'20261215': [{name: 'Anna Admin', birthyear: 1980}],
		'20261224': [{name: 'Bert Baker', birthyear: 1975}, {name: 'Christmas Eve'}],
		'20261225': [{name: 'Christmas Day'}],
		'20261226': [{name: 'Boxing Day'}]
	},
	2027: {
		'20270101': [{name: 'New Year'}]
	}
};

/** The user looking at the planner */
export const CURRENT_USER = 5;

/** Accounts the client knows by name: users, and one group */
export const ACCOUNTS : { value : number, label : string }[] = [
	{value: 5, label: 'Anna Admin'},
	{value: 6, label: 'Bert Baker'},
	{value: 7, label: 'Cleo Clark'},
	{value: 8, label: 'Dora Dent'},
	{value: -3, label: 'Team'}
];

/**
 * What the calendar's owner selection offers: accounts, a group with its members, a group whose
 * members are not known, and a resource.
 */
export const OWNER_OPTIONS : { value : string, label : string, resources? : string[] }[] = [
	{value: '5', label: 'Anna Admin'},
	{value: '6', label: 'Bert Baker'},
	{value: '7', label: 'Cleo Clark'},
	{value: '8', label: 'Dora Dent'},
	{value: '-3', label: 'Team', resources: ['5', '6', '8']},
	{value: '-4', label: 'Group without known members'},
	{value: 'r5', label: 'Beamer'}
];

/**
 * Owners the planner is asked to show, one list per case.
 */
export const OWNER_SETS : { [name : string] : (string | number)[] } = {
	'one user': ['5'],
	'users, in reverse name order': ['7', '6', '5'],
	'users as numbers': [5, 6],
	'same user twice': ['6', '6'],
	'current user as 0': ['0'],
	'group': ['-3'],
	'users, group and resource': ['7', '-3', 'r5', '6'],
	'group without known members': ['5', '-4'],
	'resource only': ['r5'],
	'unknown user and resource': ['99', 'r99']
};

/** The owner list the events are grouped for */
export const GROUPING_OWNERS = 'users, group and resource';

/** Participant status filters of the planner; '' is the default */
export const FILTERS = ['', 'default', 'unknown', 'accepted', 'tentative', 'rejected', 'delegated', 'all', 'owner'];

export interface FixtureCategory
{
	value : string;
	label : string;
	/** Id of the top level category this one belongs to, its own id for a top level category */
	main : number;
	children? : FixtureCategory[];
}

/**
 * Calendar categories as the server lists them: top level categories, each with its
 * sub-categories nested as children.
 */
export const CATEGORIES : FixtureCategory[] = [
	{
		value: '10', label: 'Projects', main: 10, children: [
			{value: '11', label: 'Project A', main: 10},
			{
				value: '12', label: 'Project B', main: 10, children: [
					{value: '13', label: 'Project B, phase 1', main: 10}
				]
			}
		]
	},
	{value: '20', label: 'Private', main: 20},
	{value: '30', label: 'Travel', main: 30}
];

/**
 * Category filters of the calendar, one per case: nothing chosen in its different spellings, one
 * or several categories, as text and as list.
 */
export const CATEGORY_FILTERS : { [name : string] : any } = {
	'none chosen (empty)': '',
	'none chosen (0)': '0',
	'none chosen (number 0)': 0,
	'none chosen (not set)': undefined,
	'category with sub-categories': '10',
	'category without sub-categories': '20',
	'two categories': '20,30',
	'two categories as list': ['30', '10'],
	'sub-category': '12',
	'unknown category': '99'
};

/** Category filters the events are grouped for */
export const GROUPING_CATEGORY_FILTERS = ['none chosen (empty)', 'category with sub-categories', 'two categories', 'sub-category'];

export interface PlannerEvent
{
	title : string;
	start : string;
	end : string;
	/** Account id of the owner */
	owner : string;
	/** Participant id => status: first letter is the status (A, U, T, R, D, G), a role may follow */
	participants : { [id : string] : string };
	/** Category ids, comma separated */
	category? : string;
	whole_day? : boolean;
	/** Application the entry comes from, for entries other applications show in the calendar */
	app? : string;
}

const ev = (title : string, start : string, end : string, owner : string, participants : { [id : string] : string },
			category : string = '', extra : Partial<PlannerEvent> = {}
) : PlannerEvent =>
	({title, start: start + 'Z', end: end + 'Z', owner, participants, category, ...extra});

/**
 * The events every grouping is given.
 */
export const EVENTS : PlannerEvent[] = [
	ev('Anna alone', '2026-12-14T09:00:00', '2026-12-14T10:00:00', '5', {'5': 'A'}, '10'),
	ev('Anna chairs, Bert not answered', '2026-12-15T09:00:00', '2026-12-15T10:00:00', '5', {'5': 'ACHAIR', '6': 'U'}, '11'),
	ev('Anna accepted, Bert rejected', '2026-12-15T14:00:00', '2026-12-15T15:00:00', '5', {'5': 'A', '6': 'R'}, '20,30'),
	ev('Cleo tentative', '2026-12-16T09:00:00', '2026-12-16T10:00:00', '7', {'7': 'T'}),
	ev('Team invited, Bert accepted', '2026-12-16T11:00:00', '2026-12-16T12:00:00', '6', {'-3': 'U', '6': 'A'}, '13'),
	ev('Cleo with the beamer', '2026-12-17T09:00:00', '2026-12-17T10:00:00', '7', {'7': 'A', 'r5': 'A'}, '10,11'),
	ev('Dora delegated', '2026-12-17T13:00:00', '2026-12-17T14:00:00', '8', {'8': 'D'}, '30'),
	ev('Nobody shown', '2026-12-18T09:00:00', '2026-12-18T10:00:00', '9', {'9': 'A', 'c12': 'U'}, '99'),
	ev('Bert owns and rejected', '2026-12-18T11:00:00', '2026-12-18T12:00:00', '6', {'6': 'R', '5': 'A'}, '0'),
	// The server sends the owner as a string
	ev('Bert owns (number) and rejected', '2026-12-18T13:00:00', '2026-12-18T14:00:00', '6', {'6': 'R'}, '12'),
	ev('Anna invited through a group', '2026-12-21T09:00:00', '2026-12-21T10:00:00', '7', {'5': 'G'}, '20'),
	ev('Cleo without status', '2026-12-21T11:00:00', '2026-12-21T12:00:00', '7', {'7': ''}, '11,13'),
	ev('Holiday over new year', '2026-12-30T00:00:00', '2027-01-02T23:59:00', '5', {'5': 'A'}, '30', {whole_day: true}),
	ev('Project from October to December', '2026-10-15T08:00:00', '2026-12-15T17:00:00', '6', {'6': 'A', '5': 'T'}, '10'),
	ev('January kickoff', '2026-01-05T09:00:00', '2026-01-05T12:00:00', '5', {'5': 'A'}, '10'),
	ev('October workshop', '2026-10-05T09:00:00', '2026-10-06T17:00:00', '5', {'5': 'A'}, '11'),
	ev('November into December', '2026-11-30T00:00:00', '2026-12-01T23:59:00', '6', {'6': 'A'}, '', {whole_day: true}),
	ev('Ends at midnight of the next month', '2026-11-30T20:00:00', '2026-12-01T00:00:00', '7', {'7': 'A'}, '20'),
	ev('Task from InfoLog', '2026-12-16T15:00:00', '2026-12-16T16:00:00', '5', {'5': 'A'}, '10', {app: 'infolog'})
];

/**
 * Events grouped on their own, because each is one the grouping may not cope with: one failing
 * must not hide the others.  The key is the name of the case.
 */
export const ODD_EVENTS : { [name : string] : PlannerEvent } = {
	'group the owner selection does not know': ev('Other team', '2026-12-16T09:00:00', '2026-12-16T10:00:00', '5', {'-9': 'U'}, '10'),
	'group without known members': ev('Unknown members', '2026-12-16T09:00:00', '2026-12-16T10:00:00', '5', {'-4': 'U'}, '10'),
	'no participants': ev('Empty', '2026-12-16T09:00:00', '2026-12-16T10:00:00', '5', {}, '10'),
	'category not set': {...ev('No category field', '2026-12-16T09:00:00', '2026-12-16T10:00:00', '5', {'5': 'A'}), category: undefined},
	'before the first month shown': ev('Long ago', '2025-06-01T09:00:00', '2025-06-01T10:00:00', '5', {'5': 'A'}, '10'),
	'after the last month shown': ev('Far ahead', '2028-06-01T09:00:00', '2028-06-01T10:00:00', '5', {'5': 'A'}, '10'),
	'started before the first month shown': ev('Running', '2025-11-01T09:00:00', '2026-11-15T10:00:00', '5', {'5': 'A'}, '10')
};

/** Ranges the events are grouped by month for: the planner shows 12 months from the start */
export const MONTH_GROUPING_RANGES = ['1 year', '3 months', '1 month'];
