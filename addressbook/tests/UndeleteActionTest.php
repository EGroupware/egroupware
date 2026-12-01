<?php
/**
 * Test the addressbook list's Un-delete action
 *
 * @link https://www.egroupware.org
 * @package addressbook
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Addressbook;

use EGroupware\Api\LoggedInTest;

require_once realpath(__DIR__ . '/../../api/tests/LoggedInTest.php');

/**
 * Un-delete is always part of the addressbook list's actions, as the action list is not refreshed
 * when the list's type filter changes. It is hidden on every row but a deleted contact the user
 * may edit, and action() only recovers a contact that is actually deleted: on any other contact
 * it would set the type to "n" and so lose the contact's own type.
 */
class UndeleteActionTest extends LoggedInTest
{
	/** @var \addressbook_ui */
	protected $ui;
	/** @var \addressbook_bo */
	protected $bo;
	protected $contact_id;

	protected function setUp() : void
	{
		$this->ui = new \addressbook_ui();
		$this->bo = new \addressbook_bo();
	}

	protected function tearDown() : void
	{
		if ($this->contact_id)
		{
			$this->bo->delete($this->contact_id);
			$this->bo->delete($this->contact_id, true, null, true);	// purge: skip the admin-only purge rule
			$this->contact_id = null;
		}
	}

	protected function makeContact(string $tid) : int
	{
		$contact = [
			'n_family' => 'UndeleteActionTest',
			'n_given'  => 'Temporary',
			'owner'    => $GLOBALS['egw_info']['user']['account_id'],
			'tid'      => $tid,
		];
		$this->contact_id = $this->bo->save($contact);
		$this->assertNotFalse($this->contact_id, 'could not create the test contact');
		return $this->contact_id;
	}

	protected function runAction(string $action) : array
	{
		$success = $failed = 0;
		$action_msg = $msg = $error_msg = null;
		$this->ui->action($action, [$this->contact_id], false, $success, $failed, $action_msg,
			'index', $msg, [], $error_msg);
		return ['success' => $success, 'failed' => $failed];
	}

	protected function tid() : ?string
	{
		return $GLOBALS['egw']->db->select('egw_addressbook', 'contact_tid',
			['contact_id' => $this->contact_id], __LINE__, __FILE__, false, '', 'addressbook')->fetchColumn() ?: null;
	}

	public function testUndeleteIsAlwaysAnActionButHiddenWhenDisabled()
	{
		foreach([null, 'n', 'D'] as $tid_filter)
		{
			$actions = $this->ui->get_actions($tid_filter);
			$this->assertArrayHasKey('undelete', $actions, "no Un-delete with type filter '$tid_filter'");
			$this->assertSame('rowNoUndelete', $actions['undelete']['disableClass']);
			$this->assertTrue($actions['undelete']['hideOnDisabled']);
		}
	}

	public function testUndeleteRecoversADeletedContact()
	{
		$this->makeContact('D');
		$result = $this->runAction('undelete');

		$this->assertSame(1, $result['success']);
		$this->assertSame('n', $this->tid());
	}

	public function testUndeleteLeavesAContactThatIsNotDeleted()
	{
		$tid = array_key_first(array_diff_key($this->ui->content_types, ['n' => 1, 'D' => 1])) ?? 'n';
		$this->makeContact($tid);
		$result = $this->runAction('undelete');

		$this->assertSame(1, $result['failed']);
		$this->assertSame($tid, $this->tid(), 'un-delete must not change the type of a contact that is not deleted');
	}
}
