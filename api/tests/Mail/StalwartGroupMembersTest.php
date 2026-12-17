<?php
/**
 * EGroupware Api: Test Mail\Smtp\Stalwart syncs the members submitted with a group, not the stored ones
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Mail;

require_once realpath(__DIR__.'/../LoggedInTest.php');

use EGroupware\Api;

/**
 * admin_cmd_edit_group runs the addgroup/editgroup hook BEFORE it stores the members, so a new group's
 * distribution list was created without recipients, and a changed one got the old members.
 *
 * Setup: Smtp\Stalwart without its constructor (no server), recording what groupMembers() returns while
 * applyGroupSyncMode() runs; the database writes of updateGroup() go to a dummy.
 * The members are the current user (active) and a not existing account id.
 * Pass: the submitted, active members are used while the hook runs, the stored ones without submitted members and afterwards.
 */
class StalwartGroupMembersTest extends Api\LoggedInTest
{
	private function stalwart() : Smtp\Stalwart
	{
		return new class extends Smtp\Stalwart
		{
			public ?array $members = null;
			public function __construct()
			{
				$this->db = new class {
					public function insert(...$args) {}
					public function delete(...$args) {}
				};
			}
			public function groupSyncMode(int $account_id, ?string $account_email=null, bool $store_default=true) : string { return self::GROUP_SYNC_LIST; }
			public function groupAliases(int $account_id) : array { return []; }
			protected function applyGroupSyncMode(int $account_id, string $account_lid, ?string $account_email, string $mode, string $old_mode, array $aliases=[]) : void
			{
				$this->members = $this->groupMembers($account_id);
			}
			public function membersForTest(int $account_id) : array { return $this->groupMembers($account_id); }
		};
	}

	public function testSubmittedMembersAreUsedWhileTheHookRuns() : void
	{
		$group_id = (int)Api\Accounts::getInstance()->name2id('Default', 'account_lid', 'g') ?: -1;
		$user_id = (int)$GLOBALS['egw_info']['user']['account_id'];
		$stalwart = $this->stalwart();

		$stalwart->updateGroup(['account_id' => $group_id, 'account_lid' => 'Default', 'account_email' => 'default@example.org',
			'account_members' => [(string)$user_id, 999999999]]);

		$this->assertSame([$user_id], $stalwart->members, 'only the submitted, existing and active members');
		$this->assertSame(Api\Accounts::getInstance()->members($group_id, true) ?: [], $stalwart->membersForTest($group_id),
			'after the hook the stored members again');
	}

	public function testStoredMembersWithoutSubmittedOnes() : void
	{
		$group_id = (int)Api\Accounts::getInstance()->name2id('Default', 'account_lid', 'g') ?: -1;
		$stalwart = $this->stalwart();

		$stalwart->updateGroup(['account_id' => $group_id, 'account_lid' => 'Default', 'account_email' => 'default@example.org']);

		$this->assertSame(Api\Accounts::getInstance()->members($group_id, true) ?: [], $stalwart->members);
	}
}
