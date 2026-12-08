<?php
/**
 * EGroupware Preferences: a user can not take over another user's category through the categories list
 *
 * @link https://www.egroupware.org
 * @package preferences
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Preferences\Access;

require_once __DIR__.'/../../../api/tests/LoggedInTest.php';
require_once __DIR__.'/../../../api/tests/AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;

/**
 * The "owner" action of the categories list (preferences_categories_ui::action(), from admin_categories) is for
 * admins only: a non-admin adding himself as owner of another user's private category is refused.
 *
 * Owner and actor are fresh accounts in test groups only, with the Addressbook run right only. The fixture is a
 * private addressbook category of the owner, created as the owner and deleted in tearDown().
 */
class CategoryOwnerActionTest extends LoggedInTest
{
	use AclFixtureTrait;

	/** @var int[] categories to delete */
	protected $cat_ids = [];

	protected function tearDown() : void
	{
		try
		{
			foreach($this->cat_ids as $cat_id)
			{
				$GLOBALS['egw']->db->delete('egw_categories', ['cat_id' => $cat_id], __LINE__, __FILE__);
				Api\Categories::invalidate_cache($cat_id);
			}
			$this->cat_ids = [];
		}
		finally
		{
			try
			{
				$this->restoreAclFixtures();
			}
			finally
			{
				parent::tearDown();
			}
		}
	}

	protected function catRow(int $cat_id)
	{
		return $GLOBALS['egw']->db->select('egw_categories', 'cat_owner,cat_access,cat_name', ['cat_id' => $cat_id], __LINE__, __FILE__)->fetch();
	}

	/**
	 * Owner and actor, and a private addressbook category of the owner
	 *
	 * @return array [$owner, $actor, $cat_id]
	 */
	protected function fixture() : array
	{
		$owner = $this->createTestAccount();
		$actor = $this->createTestAccount();
		$this->isolateTestAccount($owner, [$this->createTestGroup([$owner])], ['addressbook']);
		$this->isolateTestAccount($actor, [$this->createTestGroup([$actor])], ['addressbook']);

		$cat_id = (int)$this->asTestAccount($owner, fn() => (new Api\Categories($owner, 'addressbook'))->add([
			'name' => 'acltest_cat_'.bin2hex(random_bytes(3)), 'access' => 'private', 'description' => 'test fixture']));
		$this->assertNotEmpty($cat_id, 'could not create the category');
		$this->cat_ids[] = $cat_id;
		$this->assertSame((string)$owner, $this->catRow($cat_id)['cat_owner']);
		return [$owner, $actor, $cat_id];
	}

	/**
	 * Run an action of the categories list on one category, as the list submits it
	 */
	protected static function listAction($ui, string $action, int $cat_id) : bool
	{
		$success = $failed = 0;
		$msg = '';
		return $ui->action($action, [$cat_id], false, $success, $failed, $msg,
			['appname' => 'addressbook', 'col_filter' => [], 'filter' => '']);
	}

	public function testNonAdminCanNotAddHimselfAsOwnerOfPrivateCategory()
	{
		[$owner, $actor, $cat_id] = $this->fixture();

		$this->asTestAccount($actor, function() use ($actor, $cat_id)
		{
			$this->assertArrayNotHasKey('admin', $GLOBALS['egw_info']['user']['apps'], 'the actor must not be an admin');
			$this->assertFalse(self::listAction(new \preferences_categories_ui(), 'owner_add_'.$actor, $cat_id));
		});
		$this->assertSame((string)$owner, $this->catRow($cat_id)['cat_owner'], 'the owner must be unchanged');
	}

	public function testNonAdminCanNotDeleteOtherUsersCategory()
	{
		[, $actor, $cat_id] = $this->fixture();

		$this->asTestAccount($actor, function() use ($cat_id)
		{
			$this->assertFalse(self::listAction(new \preferences_categories_ui(), 'delete', $cat_id));
		});
		$this->assertNotEmpty($this->catRow($cat_id), 'the category must not be deleted');
	}

	public function testAdminCanChangeOwner()
	{
		[, , $cat_id] = $this->fixture();

		$this->asAdmin(function() use ($cat_id)
		{
			$this->assertTrue(self::listAction(new \admin_categories(), 'owner_add_'.Api\Categories::GLOBAL_ACCOUNT, $cat_id));
		});
		$this->assertSame((string)Api\Categories::GLOBAL_ACCOUNT, $this->catRow($cat_id)['cat_owner']);
	}
}
