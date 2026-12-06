<?php
/**
 * EGroupware InfoLog: regression test for write() of a group-owned type with only ADD rights
 *
 * @link https://www.egroupware.org
 * @package infolog
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Infolog;

require_once realpath(__DIR__ . '/../../api/tests/AppTest.php');
require_once realpath(__DIR__ . '/../../api/tests/AclFixtureTrait.php');

use EGroupware\Api\Acl;
use EGroupware\Api\AclFixtureTrait;

/**
 * Ticket #129401: creating an entry of a type whose owner is a group, granted only ADD (no READ, no
 * PRIVAT) from that group, started failing with 403 after the 2026-12-01 fix for the private-entry
 * access check (f67d430f7c / ad7ea5b934) started comparing the group owner's own PRIVAT grant
 * instead of the submitting user's. write() only sets info_access='public' for a group-owned type
 * *after* running the ADD check, so the ADD check itself still saw a (missing) info_access and
 * required PRIVAT from the group. Fixed by setting info_access='public' before that check.
 */
class GroupOwnerAddAccessTest extends \EGroupware\Api\AppTest
{
	use AclFixtureTrait;

	protected $group;
	protected $info_ids = [];

	protected function setUp() : void
	{
		parent::setUp();
		$this->group = (int)$GLOBALS['egw']->accounts->name2id('Default', 'account_lid', 'g');
		$this->assertNotEmpty($this->group, 'fixture: the Default group must exist');
	}

	protected function tearDown() : void
	{
		$this->restoreAclFixtures();
		if ($this->info_ids)
		{
			foreach(['egw_infolog', 'egw_infolog_users'] as $table)
			{
				$GLOBALS['egw']->db->delete($table, ['info_id' => $this->info_ids], __LINE__, __FILE__, 'infolog');
			}
		}
		$this->info_ids = [];
		parent::tearDown();
	}

	public function testAddOnlyGrantFromGroupOwnerIsSufficient()
	{
		// only ADD, deliberately no READ, no PRIVAT, no EDIT
		$this->grantToCurrentUser('infolog', $this->group, Acl::ADD);

		$bo = new \infolog_bo();
		$bo->group_owners['test_group_owned_type'] = $this->group;

		$info = [
			'info_type'    => 'test_group_owned_type',
			'info_subject' => 'GroupOwnerAddAccessTest '.$this->name(),
			// no info_access, no info_owner - same as a real client (eg. a REST/GroupDAV submitter) would send
		];
		$id = $bo->write($info);
		$this->assertNotFalse($id, 'write() must succeed with only ADD granted from the group owner');
		$this->info_ids[] = (int)$id;

		$row = $GLOBALS['egw']->db->select('egw_infolog', 'info_owner,info_access', ['info_id' => $id],
			__LINE__, __FILE__, false, '', 'infolog')->fetch();
		$this->assertSame($this->group, (int)$row['info_owner']);
		$this->assertSame('public', $row['info_access']);
	}

	public function testNoGrantFromGroupOwnerIsStillRejected()
	{
		// explicitly remove any grant from the group, so the write() must still fail closed
		$this->grantToCurrentUser('infolog', $this->group, 0);

		$bo = new \infolog_bo();
		$bo->group_owners['test_group_owned_type'] = $this->group;

		$info = [
			'info_type'    => 'test_group_owned_type',
			'info_subject' => 'GroupOwnerAddAccessTest '.$this->name(),
		];
		$this->assertFalse($bo->write($info), 'write() must still fail without any grant from the group owner');
	}
}
