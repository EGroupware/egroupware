<?php
/**
 * Browser leak and error scan: seed data and preferences of the scan's test user
 *
 * Gives every app the scan visits enough rows that its list scrolls and a refresh renders a full
 * page: contacts, InfoLog entries, calendar events, timesheets, resources and files, all owned by
 * the test user, and sets the preferences the scan relies on (no "start your working time" dialog
 * over the page after login).
 *
 * Apps seed themselves: an app's own tests/scan/seed.php (eg. tracker/tests/scan/seed.php) is run
 * for every app the test user may run, after the apps seeded here. It runs in the test user's
 * session, with $scan to work with:
 *
 *     $scan->account_id                  the test user
 *     $scan->rows                        how many rows a list should get
 *     $scan->title(int $n, string $what) title of seeded row n: "Scan seed 007 <what>"
 *     $scan->words                       ten words to vary titles with: $scan->words[$n % 10]
 *     $scan->seeded($table, $title_column, $owner_column)  how many seeded rows the user has in a table
 *     $scan->seed(string $what, int $have, int $want, callable $create)
 *                                        calls $create(int $n) for every missing row n, reports the result
 *
 * Such a file has to be idempotent as this one is, and throws an Exception if it can not seed.
 *
 * Idempotent: seeded rows are recognised by their title (SEED_PREFIX), only the missing ones are
 * created, nothing is changed or deleted. Run it any number of times.
 *
 * Run inside the egroupware container (api/tests/scan/ci.sh seed), logged in as the test user:
 *
 *     EGW_CI_USER=scan EGW_CI_PASSWORD=... php api/tests/scan/seed.php
 *
 * SCAN_SEED_ROWS sets the number of rows per app (default 300).
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api;
use EGroupware\Api\Vfs;

if (PHP_SAPI !== 'cli')
{
	die('<h1>'.basename(__FILE__).' must NOT be called as web-page --> exiting !!!</h1>');
}

const SEED_PREFIX = 'Scan seed';

$user = getenv('EGW_CI_USER') ?: throw new Exception('EGW_CI_USER missing');
$password = getenv('EGW_CI_PASSWORD') ?: throw new Exception('EGW_CI_PASSWORD missing');
$rows = (int)(getenv('SCAN_SEED_ROWS') ?: 300);

// a session of the test user, so everything is created with its rights and owned by it
$_REQUEST['domain'] = 'default';
$GLOBALS['egw_login_data'] = ['login' => $user, 'passwd' => $password, 'passwd_type' => 'text'];
$GLOBALS['egw_info'] = ['flags' => [
	'currentapp' => 'api',
	'noheader' => true,
	'no_exception_handler' => 'cli',
	'autocreate_session_callback' => static function(&$account)
	{
		$account = $GLOBALS['egw_login_data'];
		if (!($sessionid = $GLOBALS['egw']->session->create($account)))
		{
			throw new Exception("Can not log in as {$account['login']}: ".$GLOBALS['egw']->session->reason);
		}
		return $sessionid;
	},
]];
require dirname(__DIR__, 3).'/header.inc.php';

$account_id = (int)$GLOBALS['egw_info']['user']['account_id'];
$db = $GLOBALS['egw']->db;
$apps = $GLOBALS['egw_info']['user']['apps'] ?? [];

/** number of seeded rows already in a table */
function seeded(string $table, string $title_column, string $owner_column, int $owner) : int
{
	return (int)$GLOBALS['egw']->db->select($table, 'COUNT(*)', [
		Api\Db\SqlFragment::raw($title_column.' LIKE '.$GLOBALS['egw']->db->quote(SEED_PREFIX.' %')),
		$owner_column => $owner,
	], __LINE__, __FILE__)->fetchColumn();
}

/** create the missing rows of one app: $create(int $n) is called for each missing number n (1-based) */
function seed(string $what, int $have, int $want, callable $create) : void
{
	for ($n = $have + 1; $n <= $want; $n++)
	{
		$create($n);
	}
	echo "$what: ".max($have, $want)." seeded rows (".max(0, $want - $have)." created)\n";
}

$title = static fn(int $n, string $what) => sprintf('%s %03d %s', SEED_PREFIX, $n, $what);
$words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet'];

// Preferences: no dialog asking to start the working time over every page after login
$prefs = new Api\Preferences($account_id);
$prefs->read_repository(false);
$prefs->add('timesheet', 'workingtime_session', 'no', 'user');
// ... and calendar opens with its list instead of a day or week view: the list is what the list scenarios need
// visible (the view calendar was last in is kept in saved_states, defaultcalendar is used without one)
$prefs->add('calendar', 'defaultcalendar', 'listview', 'user');
$prefs->add('calendar', 'saved_states', ['view' => 'listview'], 'user');
$prefs->save_repository(false, 'user');
echo "preferences: timesheet workingtime_session=no, calendar opens with its list\n";

if (isset($apps['addressbook']))
{
	$contacts = new Api\Contacts();
	seed('addressbook', seeded('egw_addressbook', 'n_family', 'contact_owner', $account_id), $rows,
		static function(int $n) use ($contacts, $account_id, $words)
		{
			$contact = [
				'owner'    => $account_id,
				'tid'      => 'n',
				'n_given'  => ucfirst($words[$n % 10]),
				'n_family' => sprintf('%s %03d', SEED_PREFIX, $n),
				'org_name' => 'Scan seed org '.($n % 20),
				'email'    => "seed$n@example.invalid",
				'tel_work' => sprintf('+1 555 01%03d', $n),
			];
			if (!$contacts->save($contact, true)) throw new Exception("addressbook: can not save contact $n: ".$contacts->error);
		});
}

if (isset($apps['infolog']))
{
	$infolog = new infolog_bo();
	seed('infolog', seeded('egw_infolog', 'info_subject', 'info_owner', $account_id), $rows,
		static function(int $n) use ($infolog, $account_id, $title, $words)
		{
			$entry = [
				'info_type'    => ['task', 'phone', 'note'][$n % 3],
				'info_subject' => $title($n, $words[$n % 10]),
				'info_des'     => "Seeded for the browser leak scan, entry $n",
				'info_owner'   => $account_id,
				'info_status'  => 'not-started',
				'info_responsible' => [],
			];
			if (!$infolog->write($entry, true, true, true, true)) throw new Exception("infolog: can not save entry $n");
		});
}

if (isset($apps['calendar']))
{
	$calendar = new calendar_boupdate();
	// one to three events a day, around today, so day, week and month views and the list all have some
	$monday = new Api\DateTime('monday this week 08:00');
	seed('calendar', seeded('egw_cal', 'cal_title', 'cal_owner', $account_id), $rows,
		static function(int $n) use ($calendar, $account_id, $title, $words, $monday, $rows)
		{
			$start = clone $monday;
			$start->modify(sprintf('%+d days %+d hours', intdiv($n, 3) - intdiv($rows, 6), 2 * ($n % 3)));
			$end = clone $start;
			$end->modify('+1 hour');
			$event = [
				'title'        => $title($n, $words[$n % 10]),
				'description'  => "Seeded for the browser leak scan, event $n",
				'start'        => $start,
				'end'          => $end,
				'owner'        => $account_id,
				'participants' => [$account_id => 'A'],
				'priority'     => 2,
				'public'       => 1,
			];
			$messages = null;
			if (!$calendar->update($event, true, true, false, true, $messages, true))
			{
				throw new Exception("calendar: can not save event $n: ".implode(', ', (array)$messages));
			}
		});
}

if (isset($apps['timesheet']))
{
	seed('timesheet', seeded('egw_timesheet', 'ts_title', 'ts_owner', $account_id), $rows,
		static function(int $n) use ($account_id, $title, $words)
		{
			// a new object each: save() merges into the object's current data
			$timesheet = new timesheet_bo();
			$start = new Api\DateTime(sprintf('today 09:00 -%d days', intdiv($n, 4)));
			$error = $timesheet->save([
				'ts_title'    => $title($n, $words[$n % 10]),
				'ts_description' => "Seeded for the browser leak scan, timesheet $n",
				'ts_start'    => $start->format('ts'),
				'ts_duration' => 30 + 15 * ($n % 4),
				'ts_quantity' => (30 + 15 * ($n % 4)) / 60,
				'ts_owner'    => $account_id,
			]);
			if ($error) throw new Exception("timesheet: can not save timesheet $n: $error");
		});
}

if (isset($apps['resources']))
{
	$resources = new resources_bo();
	$cat_id = (int)$db->select('egw_categories', 'cat_id', ['cat_appname' => 'resources', 'cat_owner' => 0],
		__LINE__, __FILE__, 0, 'ORDER BY cat_id', false, 1)->fetchColumn();
	if (!$cat_id) throw new Exception('resources: no global resources category to put the resources in');
	seed('resources', (int)$db->select('egw_resources', 'COUNT(*)', [
			Api\Db\SqlFragment::raw('name LIKE '.$db->quote(SEED_PREFIX.' %')),
			'res_creator' => $account_id,
		], __LINE__, __FILE__)->fetchColumn(), $rows,
		static function(int $n) use ($resources, $cat_id, $title, $words)
		{
			$result = $resources->save([
				'name'          => $title($n, $words[$n % 10]),
				'short_description' => "Seeded for the browser leak scan, resource $n",
				'cat_id'        => $cat_id,
				'quantity'      => 1,
				'useable'       => 1,
				'bookable'      => true,
				'picture_src'   => 'gen_src',
			]);
			if (!is_numeric($result)) throw new Exception("resources: can not save resource $n: $result");
		});
}

if (isset($apps['filemanager']))
{
	// in the user's home directory, where filemanager opens
	$home = '/home/'.$GLOBALS['egw_info']['user']['account_lid'];
	$have = count(array_filter(Vfs::scandir($home) ?: [], static fn($name) => str_starts_with($name, 'scan-seed-')));
	seed('filemanager', $have, $rows, static function(int $n) use ($home)
	{
		$path = sprintf('%s/scan-seed-%03d.txt', $home, $n);
		if (!Vfs::file_exists($path) && file_put_contents(Vfs::PREFIX.$path, "Seeded for the browser leak scan, file $n\n") === false)
		{
			throw new Exception("filemanager: can not write $path");
		}
	});
}

// Apps seeding themselves: their own tests/scan/seed.php, see the head of this file
$scan = new class($account_id, $rows, $words)
{
	public function __construct(public readonly int $account_id, public readonly int $rows, public readonly array $words) {}

	public function title(int $n, string $what) : string
	{
		return sprintf('%s %03d %s', SEED_PREFIX, $n, $what);
	}

	public function seeded(string $table, string $title_column, string $owner_column) : int
	{
		return seeded($table, $title_column, $owner_column, $this->account_id);
	}

	public function seed(string $what, int $have, int $want, callable $create) : void
	{
		seed($what, $have, $want, $create);
	}
};
foreach (array_keys($apps) as $app)
{
	if (file_exists($file = EGW_SERVER_ROOT."/$app/tests/scan/seed.php") && realpath($file) !== __FILE__)
	{
		(static function(string $file, object $scan) { require $file; })($file, $scan);
	}
}
