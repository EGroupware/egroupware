<?php
/**
 * EGroupware Calendar: owner search of a non-admin with the account selection "groupmembers"
 *
 * @link https://www.egroupware.org
 * @package calendar
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Calendar;

require_once realpath(__DIR__.'/../../api/tests/LoggedInTest.php');

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;

/**
 * A non-admin user with the account_selection preference "groupmembers" is the only member of one
 * group, which is not Default, and the group grants READ on its calendar to itself. The user types
 * the group's name into the calendar owner select, which searches with checkgrants, as the sidebox does.
 *
 * The group is found. A group marked "Group hidden from non-admins" is not, even for its own members.
 */
class OwnerSearchGroupmembersTest extends LoggedInTest
{
	protected $user_id;
	protected $group_id;
	protected $lid;
	protected $password;
	protected $group_lid;

	protected function setUp() : void
	{
		parent::setUp();
		require_once EGW_SERVER_ROOT.'/admin/inc/class.admin_cmd_edit_user.inc.php';
		require_once EGW_SERVER_ROOT.'/admin/inc/class.admin_cmd_edit_group.inc.php';
		require_once EGW_SERVER_ROOT.'/admin/inc/class.admin_cmd_delete_account.inc.php';

		if (Api\Accounts::getInstance()->config['account_repository'] !== 'sql')
		{
			$this->markTestSkipped('creates accounts in SQL');
		}
		$suffix = bin2hex(random_bytes(3));
		$this->lid = 'ownsrch_'.$suffix;
		$this->group_lid = 'OwnSrchGrp'.$suffix;
		$this->password = 'Own-Srch-'.bin2hex(random_bytes(8));

		$this->asAdmin(function()
		{
			// a group needs a member when created, so the admin is in it until the test user exists
			$group = new \admin_cmd_edit_group(false, [
				'account_lid'     => $this->group_lid,
				'account_members' => [$GLOBALS['egw_info']['user']['account_id']],
			]);
			$group->run();
			$this->group_id = (int)$group->account;
			$GLOBALS['egw']->acl->add_repository('calendar', 'run', $this->group_id, 1);

			$user = new \admin_cmd_edit_user(false, [
				'account_lid'           => $this->lid,
				'account_firstname'     => 'Owner',
				'account_lastname'      => 'Search',
				'account_passwd'        => $this->password,
				'account_passwd_2'      => $this->password,
				'account_primary_group' => $this->group_id,
				'account_groups'        => [$this->group_id],
			]);
			$user->comment = 'Needed for unit test '.$this->name();
			$user->run();
			$this->user_id = (int)$user->account;

			(new \admin_cmd_edit_group($this->group_id, [
				'account_lid'     => $this->group_lid,
				'account_members' => [$this->user_id],
			]))->run();

			// the group grants READ on its calendar to the group
			$GLOBALS['egw']->acl->add_repository('calendar', $this->group_id, $this->group_id, Api\Acl::READ);

			$prefs = new Api\Preferences($this->user_id);
			$prefs->read_repository();
			$prefs->add('common', 'account_selection', 'groupmembers', 'user');
			$prefs->save_repository(true, 'user');
		});
	}

	protected function tearDown() : void
	{
		$this->asAdmin(function()
		{
			if ($this->group_id)
			{
				$GLOBALS['egw']->acl->delete_repository('phpgwapi', 'hidden', $this->group_id);
				$GLOBALS['egw']->acl->delete_repository('calendar', $this->group_id, $this->group_id);
				$GLOBALS['egw']->acl->delete_repository('calendar', 'run', $this->group_id);
			}
			if ($this->user_id)
			{
				(new \admin_cmd_delete_account($this->user_id, null, true))->run();
			}
			if ($this->group_id)
			{
				(new \admin_cmd_delete_account($this->group_id, null, false))->run();
			}
		});
		parent::tearDown();
	}

	public function testOwnGroupFound()
	{
		$this->assertContains((string)$this->group_id, $this->searchAsTestUser(strtolower($this->group_lid)),
			'a non-admin with account selection "groupmembers" must find their own group');
	}

	public function testHiddenOwnGroupNotFound()
	{
		// the checkbox "Group hidden from non-admins" of the group edit dialog
		$this->asAdmin(function()
		{
			(new \admin_cmd_edit_group($this->group_id, [
				'account_lid' => $this->group_lid,
				'hidden'      => true,
			]))->run();
		});

		$this->assertNotContains((string)$this->group_id, $this->searchAsTestUser(strtolower($this->group_lid)),
			'a group hidden from non-admins must not be found, even by its own members');
	}

	/**
	 * Run the calendar owner search as the test user, as the owner select sends it
	 *
	 * @param string $search_text
	 * @return string[] ids of all options found
	 */
	protected function searchAsTestUser(string $search_text) : array
	{
		$this->switchUser($this->lid, $this->password);
		try
		{
			$this->assertEmpty($GLOBALS['egw_info']['user']['apps']['admin'] ?? null, 'the test user must not be an admin');
			$this->assertEquals('groupmembers', $GLOBALS['egw_info']['user']['preferences']['common']['account_selection']);

			$_REQUEST['checkgrants'] = 'true';
			Api\Json\Response::get()->initResponseArray();
			\calendar_owner_etemplate_widget::ajax_search($search_text, ['checkgrants' => true]);
			$response = Api\Json\Response::get()->initResponseArray();
		}
		finally
		{
			unset($_REQUEST['checkgrants']);
			$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
		}

		$ids = [];
		foreach($response as $part)
		{
			foreach((array)($part['data'] ?? []) as $section)
			{
				foreach((array)($section['value'] ?? []) as $option)
				{
					$ids[] = (string)($option['value'] ?? '');
				}
			}
		}
		return $ids;
	}
}
