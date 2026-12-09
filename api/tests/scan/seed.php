<?php
/**
 * Browser leak and error scan: seed data and preferences of the scan's test user
 *
 * The apps seed themselves: every app the test user may run and that has a tests/scan/seed.php (eg.
 * calendar/tests/scan/seed.php) gets it run here, in a session of the test user. Such a file gives
 * its app enough rows that its list scrolls and a refresh renders a full page, creates what the
 * app's own scenarios (tests/scan/scenarios.mts beside it) open, and sets the preferences they rely
 * on. It has $scan to work with:
 *
 *     $scan->account_id                  the test user
 *     $scan->rows                        how many rows a list should get
 *     $scan->prefix                      what the title of every seeded row starts with: "Scan seed"
 *     $scan->title(int $n, string $what) title of seeded row n: "Scan seed 007 <what>"
 *     $scan->words                       ten words to vary titles with: $scan->words[$n % 10]
 *     $scan->seeded($table, $title_column, $owner_column)  how many seeded rows the user has in a table
 *     $scan->seed(string $what, int $have, int $want, callable $create)
 *                                        calls $create(int $n) for every missing row n, reports the result
 *     $scan->preferences(string $app, array $values)
 *                                        sets preferences of the test user for an app
 *
 * Such a file has to be idempotent: seeded rows are recognised by their title, only the missing
 * ones are created, nothing is changed or deleted, so this can be run any number of times. It throws
 * an Exception if it can not seed.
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

$words = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet'];

// The apps seed themselves: their own tests/scan/seed.php, see the head of this file
$scan = new class($account_id, $rows, $words)
{
	public readonly string $prefix;

	public function __construct(public readonly int $account_id, public readonly int $rows, public readonly array $words)
	{
		$this->prefix = SEED_PREFIX;
	}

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

	public function preferences(string $app, array $values) : void
	{
		$prefs = new Api\Preferences($this->account_id);
		$prefs->read_repository(false);
		foreach($values as $name => $value)
		{
			$prefs->add($app, $name, $value, 'user');
		}
		$prefs->save_repository(false, 'user');
		echo "$app preferences: ".implode(', ', array_keys($values))."\n";
	}
};
foreach (array_keys($apps) as $app)
{
	if (file_exists($file = EGW_SERVER_ROOT."/$app/tests/scan/seed.php") && realpath($file) !== __FILE__)
	{
		(static function(string $file, object $scan) { require $file; })($file, $scan);
	}
}
