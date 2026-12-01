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
 * For classes extending LoggedInTest (for asAdmin()). Call restoreAclFixtures() from tearDown().
 */
trait AclFixtureTrait
{
	/** @var int[] test accounts created by this test */
	private $test_account_ids = [];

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
			$command->run();
			$account_id = (int)$command->account;
		});
		if (!$account_id)
		{
			$this->fail('could not create a test account');
		}
		return $this->test_account_ids[] = $account_id;
	}

	/**
	 * Delete the test accounts of this test, with their data
	 */
	private function deleteTestAccounts() : void
	{
		if (!$this->test_account_ids) return;
		require_once EGW_SERVER_ROOT.'/admin/inc/class.admin_cmd_delete_account.inc.php';
		$ids = $this->test_account_ids;
		$this->test_account_ids = [];
		$this->asAdmin(function() use ($ids)
		{
			foreach($ids as $id)
			{
				(new \admin_cmd_delete_account($id, null, true))->run();
			}
		});
	}
}
