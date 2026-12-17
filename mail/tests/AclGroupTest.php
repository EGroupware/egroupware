<?php

/**
 * Test groups in mail_acl: identifier mapping and the admin guard of ajax_setGroupAclMode()
 *
 * @link http://www.egroupware.org
 * @package mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Mail;

require_once __DIR__.'/../../api/tests/LoggedInTest.php';

use EGroupware\Api;

/**
 * Test-only subclass exposing aclIdentifier() with a stubbed Imap object
 */
class GroupTestableAcl extends \mail_acl
{
	public function usableFor(int $group_id) : array
	{
		return $this->groupAclUsable(null, $group_id);
	}

	public function identifierFor($acc_id, Api\Mail\Imap $imap)
	{
		$this->imap = $imap;
		return $this->aclIdentifier($acc_id);
	}
}

/**
 * Setup: mail_acl subclass, an Imap mock whose getMailBoxUserName() returns a fixed map, no IMAP/JMAP connection.
 * Pass: account_ids get mapped, free entries are kept, an unusable group (null identifier) is refused,
 * and ajax_setGroupAclMode() refuses non-admins before touching any account.
 */
class AclGroupTest extends Api\LoggedInTest
{
	protected $admin_apps_backup;

	protected $selection_backup;
	protected $hidden_group;

	protected function setUp() : void
	{
		parent::setUp();
		$this->admin_apps_backup = $GLOBALS['egw_info']['user']['apps']['admin'] ?? null;
		$this->selection_backup = $GLOBALS['egw_info']['user']['preferences']['common']['account_selection'] ?? null;
	}

	protected function tearDown() : void
	{
		if ($this->admin_apps_backup === null)
		{
			unset($GLOBALS['egw_info']['user']['apps']['admin']);
		}
		else
		{
			$GLOBALS['egw_info']['user']['apps']['admin'] = $this->admin_apps_backup;
		}
		$GLOBALS['egw_info']['user']['preferences']['common']['account_selection'] = $this->selection_backup;
		if ($this->hidden_group)
		{
			$GLOBALS['egw']->accounts->delete($this->hidden_group);
		}
		parent::tearDown();
	}

	private function imap(array $map) : Api\Mail\Imap
	{
		$imap = $this->createStub(Api\Mail\Imap::class);
		$imap->method('getMailBoxUserName')->willReturnCallback(fn($id) => $map[$id] ?? null);
		return $imap;
	}

	public function testAccountIdsGetMapped() : void
	{
		$imap = $this->imap(['5' => 'user@example.org', '-7' => 'noreply-team@example.org']);
		$acl = new GroupTestableAcl();
		$this->assertSame('user@example.org', $acl->identifierFor('5', $imap));
		// the account select may submit an array
		$this->assertSame('noreply-team@example.org', $acl->identifierFor(['-7'], $imap));
	}

	public function testFreeEntryIsKept() : void
	{
		$this->assertSame('other@example.org', (new GroupTestableAcl())->identifierFor('other@example.org', $this->imap([])));
	}

	public function testUnusableGroupIsRefused() : void
	{
		$this->expectException(Api\Exception\WrongUserinput::class);
		(new GroupTestableAcl())->identifierFor('-7', $this->imap([]));
	}

	public function testSetGroupAclModeRequiresAdmin() : void
	{
		unset($GLOBALS['egw_info']['user']['apps']['admin']);

		$this->expectException(Api\Exception\NoPermission\Admin::class);
		(new GroupTestableAcl())->ajax_setGroupAclMode(1, -7);
	}

	/**
	 * ajax_groupAclUsable() for a non-admin: only usable and name, email and sync mode are for the admin-only dialog
	 * (no Stalwart backend passed, the group "Default" every user sees with account_selection "selectbox")
	 */
	public function testNonAdminGetsOnlyUsableAndName() : void
	{
		$default = (int)$GLOBALS['egw']->accounts->name2id('Default', 'account_lid', 'g');
		$this->assertLessThan(0, $default);

		$GLOBALS['egw_info']['user']['apps']['admin'] = ['enabled' => true];
		$this->assertEqualsCanonicalizing(['usable', 'name', 'mode', 'has_email'], array_keys((new GroupTestableAcl())->usableFor($default)), 'admin');

		unset($GLOBALS['egw_info']['user']['apps']['admin']);
		$GLOBALS['egw_info']['user']['preferences']['common']['account_selection'] = 'selectbox';
		$state = (new GroupTestableAcl())->usableFor($default);
		$this->assertEqualsCanonicalizing(['usable', 'name'], array_keys($state));
		$this->assertSame('Default', $state['name']);
	}

	/**
	 * A group hidden from non-admins is answered like an invalid group, the admin still gets it
	 */
	public function testNonAdminCanNotQueryAHiddenGroup() : void
	{
		$this->asAdmin(function()
		{
			if (($id = $GLOBALS['egw']->accounts->name2id('Acl Group Test Hidden', 'account_lid', 'g')))
			{
				$GLOBALS['egw']->accounts->delete($id);
			}
			$command = new \admin_cmd_edit_group(false, ['account_lid' => 'Acl Group Test Hidden', 'hidden' => true,
				'account_members' => [$GLOBALS['egw_info']['user']['account_id']]]);
			$command->comment = 'Needed for unit test '.$this->name();
			$command->run();
			$this->hidden_group = (int)$command->account;
		});
		$this->assertLessThan(0, $this->hidden_group);
		$GLOBALS['egw_info']['user']['apps']['admin'] = ['enabled' => true];
		$this->assertSame('Acl Group Test Hidden', (new GroupTestableAcl())->usableFor($this->hidden_group)['name'], 'admin');

		unset($GLOBALS['egw_info']['user']['apps']['admin']);
		$GLOBALS['egw_info']['user']['preferences']['common']['account_selection'] = 'selectbox';
		$this->expectException(Api\Exception\WrongParameter::class);
		$this->expectExceptionMessage("Invalid group #$this->hidden_group!");
		(new GroupTestableAcl())->usableFor($this->hidden_group);
	}

	/**
	 * account_selection "none" makes the account select read-only, so no group is answered
	 */
	public function testNonAdminWithoutAccountSelectionIsRefused() : void
	{
		$default = (int)$GLOBALS['egw']->accounts->name2id('Default', 'account_lid', 'g');
		unset($GLOBALS['egw_info']['user']['apps']['admin']);
		$GLOBALS['egw_info']['user']['preferences']['common']['account_selection'] = 'none';
		$this->expectException(Api\Exception\WrongParameter::class);
		(new GroupTestableAcl())->usableFor($default);
	}
}
