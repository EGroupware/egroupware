<?php
/**
 * EGroupware Api: test fixtures for ACL rows and config values, restored after the test
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage test
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api;

/**
 * Set real ACL rows, config values and test accounts for a test, and remove them again
 *
 * Rights are tested through the real grants rather than by stubbing the check that reads them,
 * so a test proves what a user with those grants can do. ACL rows and config values are written
 * directly, as fixtures: no admin login is needed, and nothing checks whether the current user
 * may grant them. Other users are fresh non-admin test accounts, created through the admin
 * command as admin and deleted with their data afterwards.
 *
 * A test that checks what one user may do with another user's data logs in as a test account with
 * asTestAccount(). isolateTestAccount() takes an account out of Default into test groups only, so
 * no grant or run right of the instance reaches it: only what the test sets counts.
 *
 * For classes extending LoggedInTest (for asAdmin()). Call restoreAclFixtures() from tearDown().
 */
trait AclFixtureTrait
{
	/** @var int[] test accounts created by this test */
	private $test_account_ids = [];

	/** @var int[] test groups created by this test (negative ids) */
	private $test_group_ids = [];

	/** @var array[] account_id => ['lid' => ..., 'password' => ...] of the test accounts */
	private $test_account_logins = [];

	/** @var array[] original ACL rows, [app, location, account, rights|null] */
	private $acl_originals = [];

	/** @var array[] original config values, [app, name, value] */
	private $config_originals = [];

	/**
	 * Set one ACL row, remembering what it was
	 *
	 * For grants, the location is the grantee and the account the grantor - eg. account 5 granting
	 * the current user READ on its addressbook: setAcl('addressbook', $current_user, 5, Acl::READ).
	 *
	 * @param string $app
	 * @param string|int $location
	 * @param int $account
	 * @param int $rights 0 to remove the row
	 */
	protected function setAcl(string $app, $location, int $account, int $rights) : void
	{
		$where = ['acl_appname' => $app, 'acl_location' => (string)$location, 'acl_account' => $account];
		$original = $GLOBALS['egw']->db->select(Acl::TABLE, 'acl_rights', $where, __LINE__, __FILE__)->fetchColumn();
		$this->acl_originals[] = [$app, (string)$location, $account, $original === false ? null : (int)$original];

		$GLOBALS['egw']->db->delete(Acl::TABLE, $where, __LINE__, __FILE__);
		if ($rights)
		{
			$GLOBALS['egw']->db->insert(Acl::TABLE, ['acl_rights' => $rights], $where, __LINE__, __FILE__);
		}
	}

	/**
	 * Grant the current user rights on another account's data of an app
	 */
	protected function grantToCurrentUser(string $app, int $grantor, int $rights) : void
	{
		$this->setAcl($app, $GLOBALS['egw_info']['user']['account_id'], $grantor, $rights);
	}

	/**
	 * Set a config value of an app, remembering what it was
	 */
	protected function setConfig(string $app, string $name, $value) : void
	{
		$this->config_originals[] = [$app, $name, Config::read($app)[$name] ?? null];
		Config::save_value($name, $value, $app);
	}

	/**
	 * Put back every ACL row and config value set by this test, newest first, and delete its test accounts
	 */
	protected function restoreAclFixtures() : void
	{
		foreach(array_reverse($this->acl_originals) as [$app, $location, $account, $rights])
		{
			$where = ['acl_appname' => $app, 'acl_location' => $location, 'acl_account' => $account];
			$GLOBALS['egw']->db->delete(Acl::TABLE, $where, __LINE__, __FILE__);
			if ($rights !== null)
			{
				$GLOBALS['egw']->db->insert(Acl::TABLE, ['acl_rights' => $rights], $where, __LINE__, __FILE__);
			}
		}
		$this->acl_originals = [];

		foreach(array_reverse($this->config_originals) as [$app, $name, $value])
		{
			Config::save_value($name, $value, $app);
		}
		$this->config_originals = [];

		$this->deleteTestAccounts();
	}

	/**
	 * Another user: a fresh non-admin test account, created once per test and deleted afterwards
	 */
	protected function otherAccountId() : int
	{
		return $this->test_account_ids[0] ?? $this->createTestAccount();
	}

	/**
	 * Create a non-admin test account, deleted again by restoreAclFixtures()
	 *
	 * @return int account_id
	 */
	protected function createTestAccount() : int
	{
		require_once EGW_SERVER_ROOT.'/admin/inc/class.admin_cmd_edit_user.inc.php';
		$lid = 'acltest_'.bin2hex(random_bytes(4));
		$password = 'Acl-Test-'.bin2hex(random_bytes(8));
		$account_id = null;
		$this->asAdmin(function() use ($lid, $password, &$account_id)
		{
			$command = new \admin_cmd_edit_user(false, [
				'account_lid'       => $lid,
				'account_firstname' => 'ACL',
				'account_lastname'  => 'Test',
				'account_passwd'    => $password,
				'account_passwd_2'  => $password,
			]);
			$command->comment = 'Needed for unit test '.$this->name();
			try
			{
				$command->run();
				$account_id = (int)$command->account;
			}
			catch (\Exception $e)
			{
				// the command can fail to save after the account was created (admin commands saved at the same time
				// by another process): use the account, so it is deleted again
				$account_id = (int)$GLOBALS['egw']->accounts->name2id($lid);
				if (!$account_id) throw $e;
			}
		});
		if (!$account_id)
		{
			$this->fail('could not create a test account');
		}
		$this->test_account_logins[$account_id] = ['lid' => $lid, 'password' => $password];
		return $this->test_account_ids[] = $account_id;
	}

	/**
	 * Create a test group, deleted again by restoreAclFixtures()
	 *
	 * @param int[] $members account_ids
	 * @return int account_id of the group (negative)
	 */
	protected function createTestGroup(array $members = []) : int
	{
		require_once EGW_SERVER_ROOT.'/admin/inc/class.admin_cmd_edit_group.inc.php';
		$lid = 'acltest_g'.bin2hex(random_bytes(4));
		$group_id = null;
		$this->asAdmin(function() use ($lid, $members, &$group_id)
		{
			$command = new \admin_cmd_edit_group(false, [
				'account_lid'     => $lid,
				'account_members' => $members,
			]);
			$command->comment = 'Needed for unit test '.$this->name();
			try
			{
				$command->run();
				$group_id = (int)$command->account;
			}
			catch (\Exception $e)
			{
				// the command can fail to save after the account was created (admin commands saved at the same time
				// by another process): use the account, so it is deleted again
				$group_id = (int)$GLOBALS['egw']->accounts->name2id($lid);
				if (!$group_id) throw $e;
			}
		});
		if (!$group_id)
		{
			$this->fail('could not create a test group');
		}
		return $this->test_group_ids[] = $group_id;
	}

	/**
	 * Make a test account a member of the given test groups only, with run rights for the given apps only
	 *
	 * New accounts are members of Default, which grants run rights and often data rights of the instance
	 * (eg. a user granting Default READ on their InfoLog). Isolated, the account has only what the test sets.
	 * The first group becomes the primary group.
	 *
	 * @param int $account_id test account
	 * @param int[] $groups test groups (negative ids), at least one
	 * @param string[] $apps run rights, besides preferences and home
	 */
	protected function isolateTestAccount(int $account_id, array $groups, array $apps) : void
	{
		if (!$groups)
		{
			$this->fail('an isolated account needs a test group');
		}
		$accounts = $GLOBALS['egw']->accounts;
		$accounts->set_memberships($groups, $account_id);
		$GLOBALS['egw']->db->update('egw_accounts', ['account_primary_group' => reset($groups)],
			['account_id' => $account_id], __LINE__, __FILE__);
		// run rights of the account itself: removed with the account
		$GLOBALS['egw']->db->delete(Acl::TABLE, ['acl_location' => 'run', 'acl_account' => $account_id], __LINE__, __FILE__);
		foreach(array_unique(array_merge($apps, ['preferences', 'home'])) as $app)
		{
			$GLOBALS['egw']->db->insert(Acl::TABLE, ['acl_rights' => 1],
				['acl_appname' => $app, 'acl_location' => 'run', 'acl_account' => $account_id], __LINE__, __FILE__);
		}
		Accounts::cache_invalidate($account_id);
	}

	/**
	 * Login name and password of a test account, eg. to log in from another process
	 *
	 * @return array ['lid' => ..., 'password' => ...]
	 */
	protected function testAccountLogin(int $account_id) : array
	{
		if (!isset($this->test_account_logins[$account_id]))
		{
			$this->fail("#$account_id is not a test account of this test");
		}
		return $this->test_account_logins[$account_id];
	}

	/**
	 * Run a callback logged in as a test account, then always switch back to the test user
	 *
	 * The login is a new session, so the account's current grants, memberships and run rights apply.
	 * Objects that read grants in their constructor (eg. the bo classes of the apps) have to be created
	 * inside the callback.
	 *
	 * @param int $account_id test account created by createTestAccount()
	 * @param callable $callback
	 * @return mixed the callback's return value
	 */
	protected function asTestAccount(int $account_id, callable $callback)
	{
		['lid' => $lid, 'password' => $password] = $this->testAccountLogin($account_id);
		$this->switchUser($lid, $password);
		try
		{
			if ((int)$GLOBALS['egw_info']['user']['account_id'] !== $account_id)
			{
				$this->fail("login as test account #$account_id failed");
			}
			return $callback();
		}
		finally
		{
			$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
		}
	}

	/**
	 * Delete the test accounts of this test, with their data
	 */
	private function deleteTestAccounts() : void
	{
		if (!$this->test_account_ids && !$this->test_group_ids) return;
		require_once EGW_SERVER_ROOT.'/admin/inc/class.admin_cmd_delete_account.inc.php';
		// users first, then their groups
		$ids = array_merge($this->test_account_ids, $this->test_group_ids);
		$this->test_account_ids = $this->test_group_ids = $this->test_account_logins = [];
		$left = $this->asAdmin(function() use ($ids)
		{
			$left = [];
			foreach($ids as $id)
			{
				// admin commands saved at the same time by another process can fail to save: try again
				for($try = 1; $try <= 3; ++$try)
				{
					try
					{
						(new \admin_cmd_delete_account($id, null, $id > 0))->run();
					}
					catch (\Exception $e)
					{
						// checked below
					}
					Accounts::cache_invalidate($id);
					if (!$GLOBALS['egw']->accounts->exists($id)) break;
					usleep(100000 * $try);
				}
				if ($GLOBALS['egw']->accounts->exists($id))
				{
					$left[] = $id.(isset($e) ? ' ('.$e->getMessage().')' : '');
				}
				unset($e);
			}
			return $left;
		});
		if ($left)
		{
			throw new \Exception('test accounts not deleted: '.implode(', ', $left));
		}
	}
}
