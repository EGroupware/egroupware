<?php
/**
 * EGroupware InfoLog: what another user's grants allow on their entries through the REST API
 *
 * @link https://www.egroupware.org
 * @package infolog
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Infolog\Access;

require_once __DIR__.'/../../../api/tests/RestBase.php';

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\RestBase;
use GuzzleHttp\Client;
use GuzzleHttp\Exception\TransferException;
use GuzzleHttp\RequestOptions;

/**
 * One test per grant of the owner to the actor (or to a group of the actor), plus an actor without the InfoLog
 * run right and an actor who is admin but holds no grant: the actor's REST requests on the owner's entries,
 * checked against the database.
 *
 * Owner and actor are fresh accounts per test. Their only group is NoGroup (which holds no InfoLog grant, checked
 * in the test), plus a fresh group of the actor for the group rows, so no grant of the instance (eg. to Default)
 * reaches them. The owner creates a public and a private entry through REST, plus a second public entry for the
 * DELETE, so the other operations are not affected by it.
 * Entries are purged in tearDown(), the groups and accounts in tearDownAfterClass().
 * Skipped if the web server (EGW_URL) is not reachable.
 */
class InfologGrantsRestTest extends RestBase
{
	const APP = 'infolog';

	/**
	 * No debugger cookie: requests must not wait for an IDE
	 */
	protected $client_options = [
		RequestOptions::HTTP_ERRORS => false,
		RequestOptions::CONNECT_TIMEOUT => 5,
		RequestOptions::TIMEOUT => 20,
	];

	/** @var ?string reason the server is not usable, false: not checked yet */
	protected static $unreachable = false;

	/** @var int[] account_lid => account_id of the accounts of this class */
	protected static $account_ids = [];

	/** @var int[] groups to delete */
	protected static $group_ids = [];

	/** @var int[] owners whose entries to purge */
	protected $owners = [];

	protected function setUp() : void
	{
		parent::setUp();
		if (self::$unreachable === false)
		{
			try
			{
				$status = (new Client($this->client_options))->get($this->url('/'))->getStatusCode();
				self::$unreachable = in_array($status, [401, 207, 200]) ? null : "{$this->url('/')} answered HTTP $status";
			}
			catch (TransferException $e)
			{
				self::$unreachable = $this->url('/').': '.$e->getMessage();
			}
		}
		if (self::$unreachable)
		{
			$this->markTestSkipped('web server not reachable (set EGW_URL): '.self::$unreachable);
		}
	}

	protected function tearDown() : void
	{
		try
		{
			if ($this->owners && ($db = $this->db()))
			{
				$ids = array_map('intval', array_column($db->select('egw_infolog', 'info_id',
					['info_owner' => $this->owners], __LINE__, __FILE__, false, '', self::APP)->GetAll(), 'info_id'));
				if ($ids)
				{
					foreach(['egw_infolog_users', 'egw_infolog_extra', 'egw_infolog'] as $table)
					{
						$db->delete($table, ['info_id' => $ids], __LINE__, __FILE__, self::APP);
					}
					$db->delete('egw_history_log', ['history_appname' => self::APP, 'history_record_id' => $ids],
						__LINE__, __FILE__);
				}
			}
		}
		finally
		{
			$this->owners = [];
			parent::tearDown();
		}
	}

	public static function tearDownAfterClass() : void
	{
		try
		{
			if (self::$group_ids && ($db = $GLOBALS['egw_setup']->db ?? null))
			{
				foreach(self::$group_ids as $group)
				{
					$db->delete(Acl::TABLE, ['acl_account' => $group], __LINE__, __FILE__);
					$db->delete(Acl::TABLE, ['acl_location' => (string)$group], __LINE__, __FILE__);
					$GLOBALS['egw_setup']->accounts->delete($group);
				}
			}
		}
		finally
		{
			self::$group_ids = [];
			self::$account_ids = [];
			parent::tearDownAfterClass();
		}
	}

	protected function db()
	{
		return $GLOBALS['egw_setup']->db ?? null;
	}

	/**
	 * Create a fresh account, only member of NoGroup, with the run rights of the DAV apps
	 */
	protected function account() : string
	{
		$lid = 'acltest_'.bin2hex(random_bytes(4));
		$data = ['password' => 'Acl-Rest-'.bin2hex(random_bytes(8))];
		self::$account_ids[$lid] = (int)self::createUser($lid, $data);
		$this->assertGreaterThan(0, self::$account_ids[$lid], "could not create $lid");
		return $lid;
	}

	/**
	 * Create a fresh group with the actor as its only member
	 */
	protected function group(int $member) : int
	{
		$lid = 'acltest_g'.bin2hex(random_bytes(4));
		$group = (int)$GLOBALS['egw_setup']->add_account($lid, 'Acltest', 'Group', '', false);
		$this->assertLessThan(0, $group, "could not create group $lid");
		self::$group_ids[] = $group;
		$accounts = $GLOBALS['egw_setup']->accounts;
		$accounts->set_memberships(array_merge($accounts->memberships($member, true), [$group]), $member);
		return $group;
	}

	/**
	 * Groups of an account, from the database
	 */
	protected function memberships(int $account) : array
	{
		$groups = array_map('intval', array_column($this->db()->select(Acl::TABLE, 'acl_location',
			['acl_appname' => 'phpgw_group', 'acl_account' => $account], __LINE__, __FILE__)->GetAll(), 'acl_location'));
		sort($groups);
		return $groups;
	}

	/**
	 * A REST request, the pseudo session of the Basic-auth login is closed afterwards
	 *
	 * @return array [status, body]
	 */
	protected function request(string $user, string $method, string $path, ?array $json = null) : array
	{
		$options = [RequestOptions::HEADERS => $this->jsonHeaders()];
		if (isset($json))
		{
			$options[RequestOptions::BODY] = $this->jsonBody($json);
		}
		try
		{
			$response = $this->getClient($user)->request($method, $this->url($path), $options);
			return [$response->getStatusCode(), (string)$response->getBody()];
		}
		finally
		{
			$this->db()->update(Api\Session::ACCESS_LOG_TABLE, ['lo' => time()],
				['account_id' => self::$account_ids[$user], 'lo' => null], __LINE__, __FILE__);
		}
	}

	protected function dbRow(int $id)
	{
		return $this->db()->select('egw_infolog', 'info_id,info_owner,info_subject,info_access,info_status',
			['info_id' => $id], __LINE__, __FILE__, false, '', self::APP)->fetch();
	}

	/**
	 * Create an entry of the owner through REST
	 */
	protected function make(string $owner, string $subject, string $privacy) : int
	{
		[$status, $body] = $this->request($owner, 'POST', $this->collectionUrl(self::APP, $owner), [
			'@type' => 'Task', 'title' => $subject, 'description' => "secret description of $subject", 'privacy' => $privacy,
		]);
		$this->assertContains($status, [200, 201], "could not create $subject: $status $body");
		$id = (int)$this->db()->select('egw_infolog', 'info_id', ['info_subject' => $subject], __LINE__, __FILE__,
			false, '', self::APP)->fetchColumn();
		$this->assertGreaterThan(0, $id, "$subject not stored");
		$this->assertSame($privacy, $this->dbRow($id)['info_access'], "$subject must be stored $privacy");
		return $id;
	}

	public static function grantProvider() : array
	{
		$R = Acl::READ; $A = Acl::ADD; $E = Acl::EDIT; $D = Acl::DELETE; $P = Acl::PRIVAT;
		$none = ['get' => false, 'get_private' => false, 'patch' => false, 'post' => false, 'delete' => false];
		$read = ['get' => true] + $none;
		// EDIT also allows creating entries owned by the grantor (infolog_bo::write() takes EDIT or ADD)
		$edit = ['patch' => true, 'post' => true];
		$delete = ['delete' => true];
		return [
			'nothing'          => ['actor', 0, $none],
			'READ'             => ['actor', $R, $read],
			'READ+ADD'         => ['actor', $R|$A, ['post' => true] + $read],
			'READ+EDIT'        => ['actor', $R|$E, $edit + $read],
			'READ+DELETE'      => ['actor', $R|$D, $delete + $read],
			'all but PRIVAT'   => ['actor', $R|$A|$E|$D, $delete + $edit + $read],
			'all with PRIVAT'  => ['actor', $R|$A|$E|$D|$P, ['get_private' => true] + $delete + $edit + $read],
			'group READ'       => ['group', $R, $read],
			'group READ+EDIT'  => ['group', $R|$E, $edit + $read],
			'group READ+DELETE' => ['group', $R|$D, $delete + $read],
			// the grant does not open the REST API without the run right of the app
			'no run right'     => ['norun', $R|$E, $none],
			// admin rights give no access to other users' entries
			'admin, no grant'  => ['admin', 0, $none],
		];
	}

	/**
	 * @param string $grantee 'actor', 'group' (a group whose only member is the actor), 'norun' (the actor, who
	 *  has no InfoLog run right) or 'admin' (the actor gets no grant, but the run right of the admin app)
	 * @param int $rights granted by the owner
	 * @param array $expected operation => allowed
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('grantProvider')]
	public function testGrant(string $grantee, int $rights, array $expected)
	{
		$tag = 'acltest_'.bin2hex(random_bytes(3));
		$owner = $this->account();
		$actor = $this->account();
		$owner_id = self::$account_ids[$owner];
		$actor_id = self::$account_ids[$actor];
		$this->owners = [$owner_id, $actor_id];

		// isolation: NoGroup only (plus the actor's own group), and NoGroup holds no InfoLog grant
		$no_group = (int)$GLOBALS['egw_setup']->accounts->name2id('NoGroup', 'account_lid', 'g');
		$this->assertLessThan(0, $no_group);
		$this->assertSame([], $this->db()->select(Acl::TABLE, 'acl_account', ['acl_appname' => self::APP,
			'acl_location' => (string)$no_group], __LINE__, __FILE__)->GetAll(), 'NoGroup must not hold InfoLog grants');
		$this->assertSame([$no_group], $this->memberships($owner_id));
		$actor_groups = [$no_group];
		if ($grantee === 'group')
		{
			$actor_groups[] = $group = $this->group($actor_id);
			sort($actor_groups);
		}
		$this->assertSame($actor_groups, $this->memberships($actor_id));

		$public = $this->make($owner, "$tag public", 'public');
		$private = $this->make($owner, "$tag private", 'private');
		$deletable = $this->make($owner, "$tag deletable", 'public');

		if ($rights)
		{
			self::addAcl(self::APP, (string)($grantee === 'group' ? $group : $actor_id), $owner_id, $rights);
		}
		if ($grantee === 'norun')
		{
			self::addAcl(self::APP, 'run', $actor_id, 0);
		}
		if ($grantee === 'admin')
		{
			self::addAcl('admin', 'run', $actor_id, 1);
		}

		$entry = fn(int $id) => '/'.$owner.'/'.self::APP.'/'.$id;
		$actual = [];
		[$status, $body] = $this->request($actor, 'GET', $entry($public));
		$actual['get'] = $status === 200 && strpos($body, "$tag public") !== false;
		[$status, $body] = $this->request($actor, 'GET', $entry($private));
		$actual['get_private'] = $status === 200 && strpos($body, 'secret description') !== false;

		$this->request($actor, 'PATCH', $entry($public), ['title' => "$tag public patched"]);
		$actual['patch'] = $this->dbRow($public)['info_subject'] === "$tag public patched";

		$this->request($actor, 'POST', $this->collectionUrl(self::APP, $owner), ['@type' => 'Task', 'title' => "$tag posted"]);
		$owners = array_map('intval', array_column($this->db()->select('egw_infolog', 'info_owner',
			['info_subject' => "$tag posted"], __LINE__, __FILE__, false, '', self::APP)->GetAll(), 'info_owner'));
		// created and owned by the owner, or nothing created at all
		$actual['post'] = $owners === [$owner_id] ?: ($owners ? 'created for '.implode(',', $owners) : false);

		$this->request($actor, 'DELETE', $entry($deletable));
		$row = $this->dbRow($deletable);
		// gone, or kept with status deleted (InfoLog's history keeps deleted entries)
		$actual['delete'] = !$row || $row['info_status'] === 'deleted';

		ksort($expected);
		ksort($actual);
		$this->assertSame($expected, $actual);
	}
}
