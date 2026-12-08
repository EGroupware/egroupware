<?php
/**
 * EGroupware Timesheet: what another user's grants allow on their entries over REST
 *
 * @link https://www.egroupware.org
 * @package timesheet
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Timesheet\Access;

require_once __DIR__.'/../../../api/tests/RestBase.php';

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\RestBase;
use GuzzleHttp\Exception\ConnectException;
use GuzzleHttp\RequestOptions;

/**
 * One test per grant of the owner to the actor (or to a group of the actor): every REST operation of the actor
 * on the owner's timesheet (/groupdav.php/<owner>/timesheet/), checked against the database.
 *
 * Owner and actor are fresh users per test (primary group NoGroup, not in Default, so no grant of the instance
 * reaches them; checked in each test), with the groupdav and timesheet run rights, except where the row says
 * otherwise. The owner creates its entry over REST in its own collection. REST needs the timesheet run right,
 * also for the actor's own collection; being admin gives no access to other users' entries.
 *
 * Entries are deleted in tearDown(), the groups too; the users with their data after the class.
 *
 * Integration test: needs the web server at EGW_URL (see doc/phpunit.xml), skipped if it is not reachable.
 */
class TimesheetGrantsRestTest extends RestBase
{
	const APP = 'timesheet';

	/** @var string unique prefix of the titles of this class's entries */
	protected static $tag;

	/** @var int[] account_ids of the users of the current test, to close their sessions */
	protected $users = [];

	/** @var int[] groups of the current test */
	protected $groups = [];

	public static function setUpBeforeClass() : void
	{
		parent::setUpBeforeClass();
		static::$tag = 'acltest_'.bin2hex(random_bytes(3));
	}

	protected function setUp() : void
	{
		parent::setUp();
		try
		{
			$this->getClient([])->get($this->url('/'));
		}
		catch (ConnectException $e)
		{
			$this->markTestSkipped('web server not reachable at '.$this->url('/').': '.$e->getMessage());
		}
	}

	protected function tearDown() : void
	{
		$db = $GLOBALS['egw']->db ?? null;
		if ($db)
		{
			foreach($db->select('egw_timesheet', 'ts_id', "ts_title LIKE '".static::$tag."%'", __LINE__, __FILE__)->GetAll() as $row)
			{
				$id = (int)$row['ts_id'];
				Api\Link::unlink(0, self::APP, $id, '', '', '', false);
				$db->delete('egw_timesheet_extra', ['ts_id' => $id], __LINE__, __FILE__);
				$db->delete('egw_timesheet', ['ts_id' => $id], __LINE__, __FILE__);
				$db->delete('egw_history_log', ['history_appname' => self::APP, 'history_record_id' => $id], __LINE__, __FILE__);
			}
			foreach($this->groups as $group)
			{
				$db->delete(Acl::TABLE, ['acl_location' => (string)$group], __LINE__, __FILE__);
				$db->delete(Acl::TABLE, ['acl_account' => $group], __LINE__, __FILE__);
				Api\Accounts::getInstance()->delete($group);
			}
			// REST requests leave pseudo sessions open, which count as concurrent users until they time out
			if ($this->users)
			{
				$db->update(Api\Session::ACCESS_LOG_TABLE, ['lo' => time()],
					['account_id' => $this->users, 'lo' => null], __LINE__, __FILE__);
			}
		}
		$this->groups = $this->users = [];
		parent::tearDown();
	}

	/**
	 * Create a fresh user with the groupdav run right (and the timesheet one, if $timesheet_run)
	 *
	 * @return array [account_lid, account_id]
	 */
	protected function user(bool $timesheet_run=true) : array
	{
		$lid = 'acltest_'.bin2hex(random_bytes(4));
		$data = [];
		$id = self::createUser($lid, $data);
		if ($timesheet_run)
		{
			self::addAcl(self::APP, 'run', $id);
		}
		$memberships = array_map('intval', array_keys((array)Api\Accounts::getInstance()->memberships($id)));
		$this->assertNotContains((int)Api\Accounts::getInstance()->name2id('Default'), $memberships,
			"$lid must not be in Default");
		$this->users[] = $id;
		return [$lid, $id];
	}

	/**
	 * Send a REST request as $lid
	 *
	 * @return array [HTTP status, decoded JSON body]
	 */
	protected function rest(string $lid, string $method, string $path, ?array $data=null) : array
	{
		$options = [RequestOptions::HEADERS => $this->jsonHeaders()];
		if (isset($data))
		{
			$options[RequestOptions::BODY] = $this->jsonBody($data);
		}
		$response = $this->getClient($lid)->request($method, $this->url($path), $options);
		return [$response->getStatusCode(), $this->jsonDecode($response)];
	}

	protected function dbRow(int $id)
	{
		return $GLOBALS['egw']->db->select('egw_timesheet', 'ts_id,ts_owner,ts_title,ts_status', ['ts_id' => $id],
			__LINE__, __FILE__)->fetch();
	}

	/**
	 * Owners of the stored entries with the given title
	 *
	 * @return int[]
	 */
	protected function owners(string $title) : array
	{
		return array_map('intval', array_column($GLOBALS['egw']->db->select('egw_timesheet', 'ts_owner',
			['ts_title' => $title], __LINE__, __FILE__)->GetAll(), 'ts_owner'));
	}

	protected static function newEntry(string $title) : array
	{
		return ['@type' => 'timesheet', 'title' => $title, 'start' => gmdate('Y-m-d\TH:i:s\Z'), 'duration' => 15];
	}

	public static function grantProvider() : array
	{
		$R = Acl::READ; $A = Acl::ADD; $E = Acl::EDIT; $D = Acl::DELETE;
		$none = ['get' => false, 'list' => false, 'patch' => false, 'post' => false, 'delete' => false,
			'post_own' => true];
		$read = ['get' => true, 'list' => true] + $none;
		$add = ['post' => true];
		// EDIT also allows creating entries owned by the grantor (as the edit dialog offers every EDIT grantor as owner)
		$edit = ['patch' => true, 'post' => true];
		$delete = ['delete' => true];
		return [
			'nothing'           => ['actor', 0, $none],
			'READ'              => ['actor', $R, $read],
			'READ+ADD'          => ['actor', $R|$A, $add + $read],
			'READ+EDIT'         => ['actor', $R|$E, $edit + $read],
			'READ+DELETE'       => ['actor', $R|$D, $delete + $read],
			'all'               => ['actor', $R|$A|$E|$D, $add + $edit + $delete + $read],
			'group READ'        => ['group', $R, $read],
			'group READ+EDIT'   => ['group', $R|$E, $edit + $read],
			// REST checks the run right itself: nothing, not even the actor's own collection
			'no run right'      => ['norun', $R|$E, ['post_own' => false] + $none],
			'admin, no grant'   => ['admin', 0, $none],
		];
	}

	/**
	 * @param string $grantee 'actor', 'group' (a group whose only member is the actor), 'norun' (actor without
	 *  the timesheet run right) or 'admin' (actor with the admin run right)
	 * @param int $rights granted by the owner
	 * @param array $expected operation => allowed
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('grantProvider')]
	public function testGrant(string $grantee, int $rights, array $expected)
	{
		$tag = static::$tag.'_'.bin2hex(random_bytes(2));
		[$owner_lid, $owner] = $this->user();
		[$actor_lid, $actor] = $this->user($grantee !== 'norun');

		[$status] = $this->rest($owner_lid, 'POST', "/$owner_lid/timesheet/", self::newEntry("$tag entry"));
		$this->assertSame(201, $status, 'owner creates its entry');
		$entry = (int)$GLOBALS['egw']->db->select('egw_timesheet', 'ts_id', ['ts_title' => "$tag entry"],
			__LINE__, __FILE__)->fetchColumn();
		$this->assertGreaterThan(0, $entry);

		$grant_to = $actor;
		if ($grantee === 'group')
		{
			$accounts = Api\Accounts::getInstance();
			$group_lid = 'acltest_'.bin2hex(random_bytes(4));
			$group = ['account_type' => 'g', 'account_lid' => $group_lid, 'account_members' => [$actor]];
			$this->groups[] = $grant_to = (int)$accounts->save($group);
			$this->assertLessThan(0, $grant_to, 'group created');
			$accounts->set_memberships(array_merge(array_keys((array)$accounts->memberships($actor)), [$grant_to]), $actor);
			$this->assertArrayHasKey($grant_to, (array)$accounts->memberships($actor), 'actor in the group');
		}
		if ($grantee === 'admin')
		{
			self::addAcl('admin', 'run', $actor);
		}
		if ($rights)
		{
			// location is the grantee, account the grantor
			self::addAcl(self::APP, $grant_to, $owner, $rights);
		}

		$actual = [];
		[$status, $body] = $this->rest($actor_lid, 'GET', "/$owner_lid/timesheet/$entry");
		$actual['get'] = $status === 200 && (int)($body['id'] ?? 0) === $entry;

		[$status, $body] = $this->rest($actor_lid, 'GET', "/$owner_lid/timesheet/");
		$actual['list'] = $status === 200 && array_filter(array_keys($body['responses'] ?? []),
			static fn($path) => substr($path, -strlen("/timesheet/$entry")) === "/timesheet/$entry") !== [];

		$this->rest($actor_lid, 'PATCH', "/$owner_lid/timesheet/$entry", ['title' => "$tag entry patched"]);
		$actual['patch'] = $this->dbRow($entry)['ts_title'] === "$tag entry patched";

		[$status] = $this->rest($actor_lid, 'POST', "/$owner_lid/timesheet/", self::newEntry("$tag created for owner"));
		$owners = $this->owners("$tag created for owner");
		$this->assertContains($owners, [[], [$owner]], 'an entry created in the owner\'s collection belongs to the owner');
		$actual['post'] = $owners === [$owner];
		if (!$actual['post'])
		{
			$this->assertSame(403, $status, 'refused POST');
		}

		[$status] = $this->rest($actor_lid, 'POST', "/$actor_lid/timesheet/", self::newEntry("$tag own"));
		$owners = $this->owners("$tag own");
		$this->assertContains($owners, [[], [$actor]]);
		$actual['post_own'] = $owners === [$actor];
		if (!$actual['post_own'])
		{
			$this->assertSame(403, $status, 'refused POST');
		}

		$this->rest($actor_lid, 'DELETE', "/$owner_lid/timesheet/$entry");
		$row = $this->dbRow($entry);
		$actual['delete'] = !$row || (int)$row['ts_status'] === \timesheet_bo::DELETED_STATUS;

		ksort($expected);
		ksort($actual);
		$this->assertSame($expected, $actual);
	}
}
