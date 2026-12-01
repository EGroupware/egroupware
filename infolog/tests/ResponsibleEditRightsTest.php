<?php
/**
 * InfoLog: the responsible's right to change the status comes from who was responsible before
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
 * Without the EDIT right, infolog_bo::write() still lets a responsible user change the status and
 * the other "responsible_edit" fields. Who counts as responsible must be read from the stored
 * entry: taking it from the submitted values let any reader make themselves responsible and
 * change the entry in the same write.
 *
 * The entries belong to another user, who grants the test user READ only.
 */
class ResponsibleEditRightsTest extends \EGroupware\Api\AppTest
{
	use AclFixtureTrait;

	protected $info_ids = [];
	protected $owner;

	protected function setUp() : void
	{
		parent::setUp();
		$this->owner = $this->otherAccountId();
		$this->grantToCurrentUser('infolog', $this->owner, Acl::READ);
	}

	protected function tearDown() : void
	{
		$this->restoreAclFixtures();
		// the entries are the other user's, so remove the fixture rows directly
		foreach(['egw_infolog', 'egw_infolog_users'] as $table)
		{
			if ($this->info_ids) $GLOBALS['egw']->db->delete($table, ['info_id' => $this->info_ids], __LINE__, __FILE__, 'infolog');
		}
		$this->info_ids = [];
		parent::tearDown();
	}

	protected function makeInfolog(array $responsible) : int
	{
		$info = [
			'info_type'        => 'task',
			'info_subject'     => 'ResponsibleEditRightsTest '.$this->name(),
			'info_status'      => 'not-started',
			'info_responsible' => $responsible,
			'info_owner'       => $this->owner,
		];
		// ignore ACL: the entry is the other user's
		$id = (new \infolog_bo())->write($info, true, true, true, true, false, null, true);
		$this->assertNotEmpty($id, 'could not create the test entry');
		return $this->info_ids[] = (int)$id;
	}

	protected function storedStatus(int $id) : string
	{
		return (string)$GLOBALS['egw']->db->select('egw_infolog', 'info_status', ['info_id' => $id],
			__LINE__, __FILE__, false, '', 'infolog')->fetchColumn();
	}

	public function testMakingYourselfResponsibleDoesNotGrantTheStatusChange()
	{
		$id = $this->makeInfolog([]);
		$bo = new \infolog_bo();	// reads the grants
		$info = $bo->read($id);
		$this->assertNotEmpty($info, 'fixture: the granted entry must be readable');
		$this->assertFalse($bo->check_access($info, Acl::EDIT), 'fixture: the test user must not edit it');
		$info['info_responsible'] = [$GLOBALS['egw_info']['user']['account_id']];
		$info['info_status'] = 'ongoing';

		$this->assertFalse((bool)$bo->write($info, true, true, true, true));
		$this->assertSame('not-started', $this->storedStatus($id));
	}

	public function testResponsibleCanStillChangeTheStatus()
	{
		$id = $this->makeInfolog([$GLOBALS['egw_info']['user']['account_id']]);
		$bo = new \infolog_bo();	// reads the grants
		$info = $bo->read($id);
		$info['info_status'] = 'ongoing';

		$this->assertNotEmpty($bo->write($info, true, true, true, true));
		$this->assertSame('ongoing', $this->storedStatus($id));
	}
}
