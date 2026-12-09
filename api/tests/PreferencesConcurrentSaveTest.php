<?php
/**
 * EGroupware Api: Preferences::save_repository() with another request saving the same preferences
 *
 * @link http://www.egroupware.org
 * @package api
 * @subpackage preferences
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api;

require_once __DIR__.'/LoggedInTest.php';

/**
 * The preferences of one account for one application are a single row, which every save writes as a whole.
 * Two requests of the same user often save the same row at nearly the same time, eg. a list storing its
 * columns while the server stores the list's filter.  What is promised is this:
 *
 * - a save whose row was changed by another request in the meantime does not fail, and
 * - what this request set is stored: the later save wins.
 *
 * Setup: runs as the user the tests are logged in as, on MySQL / MariaDB only.  The other request is a second
 * database connection (a mysqli of its own, as a second Api\Db with the same settings would share the
 * connection of the first), which changes and commits the row from inside the save: the Preferences object
 * under test gets a database object that does so right before the row is written, after the transaction of
 * the save has read it.  On a database that refuses an update of a row changed since the transaction read it
 * (MariaDB with innodb_snapshot_isolation) this is the conflict; on others the save just overwrites.
 *
 * Pass criteria: no exception, and the row read back by the second connection holds what this request set.
 * Everything set here is unset again afterwards.
 */
class PreferencesConcurrentSaveTest extends LoggedInTest
{
	const APP = 'infolog';
	const MINE = 'phpunit_concurrent_mine';
	const THEIRS = 'phpunit_concurrent_theirs';

	/** @var \mysqli second connection, the other request */
	protected $other;

	protected function setUp() : void
	{
		parent::setUp();
		$db = $GLOBALS['egw']->db;
		if (!in_array($db->Type, ['mysql', 'mysqli', 'mariadb']))
		{
			$this->markTestSkipped('Needs MySQL or MariaDB for the second connection');
		}
		$this->other = new \mysqli($db->Host, $db->User, $db->Password, $db->Database, (int)$db->Port ?: null);
	}

	protected function tearDown() : void
	{
		$prefs = new Preferences($this->ownId());
		$prefs->read_repository(false);
		foreach([self::MINE, self::THEIRS] as $name)
		{
			$prefs->delete(self::APP, $name);
		}
		$prefs->save_repository();
		$this->other?->close();
		parent::tearDown();
	}

	protected function ownId() : int
	{
		return (int)$GLOBALS['egw_info']['user']['account_id'];
	}

	/**
	 * The stored row of the application, read from the database by the second connection
	 */
	protected function stored() : array
	{
		$select = $this->other->prepare('SELECT preference_value FROM '.Preferences::TABLE.
			' WHERE preference_owner=? AND preference_app=?');
		$select->execute([$this->ownId(), self::APP]);
		$value = $select->get_result()->fetch_column();

		return $value ? json_decode($value, true) : [];
	}

	/**
	 * The other request: change the stored row and commit
	 */
	protected function otherRequestSaves(callable $change) : void
	{
		$row = $this->stored();
		$change($row);
		$update = $this->other->prepare('UPDATE '.Preferences::TABLE.
			' SET preference_value=? WHERE preference_owner=? AND preference_app=?');
		$update->execute([json_encode($row), $this->ownId(), self::APP]);
	}

	/**
	 * A database object for the Preferences object under test: the given one, but the first time the row
	 * of the application is written, the transaction first reads it and then the other request saves
	 */
	protected function dbWithOtherRequest(Db $db, callable $other_request) : object
	{
		return new class($db, $other_request, self::APP)
		{
			private bool $done = false;

			function __construct(private Db $db, private $other_request, private string $app) {}

			function insert($table, $data, $where, ...$args)
			{
				if (!$this->done && ($where['preference_app'] ?? null) === $this->app)
				{
					$this->done = true;
					// the transaction of the save has seen the row, before the other request changes it
					$this->db->select($table, 'preference_value', $where, __LINE__, __FILE__)->fetchColumn();
					($this->other_request)();
				}
				return $this->db->insert($table, $data, $where, ...$args);
			}

			function __call($name, $args)
			{
				return $this->db->$name(...$args);
			}

			function __get($name)
			{
				return $this->db->$name;
			}
		};
	}

	public function testASaveDuringAnotherRequestsSaveStoresItsChange() : void
	{
		// this request: reads, changes ...
		$prefs = new Preferences($this->ownId());
		$prefs->read_repository(false);
		$prefs->add(self::APP, self::MINE, 'mine');

		// ... and saves, while the other request saves its change of the same row
		$prefs->db = $this->dbWithOtherRequest($prefs->db, function()
		{
			$this->otherRequestSaves(static function(array &$row)
			{
				$row[self::THEIRS] = 'theirs';
			});
		});
		$prefs->save_repository();

		$this->assertSame('mine', $this->stored()[self::MINE] ?? null, 'the change of this request is not stored');
	}

	public function testASaveWithoutAnotherRequestStoresItsChange() : void
	{
		$prefs = new Preferences($this->ownId());
		$prefs->read_repository(false);
		$prefs->add(self::APP, self::MINE, 'mine');
		$prefs->save_repository();

		$this->assertSame('mine', $this->stored()[self::MINE] ?? null);
	}
}
