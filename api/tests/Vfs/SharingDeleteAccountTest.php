<?php
/**
 * EGroupware Api: deleting an account deletes its shares
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage vfs
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Vfs;

require_once __DIR__.'/../LoggedInTest.php';
require_once __DIR__.'/../AclFixtureTrait.php';

use EGroupware\Api;

/**
 * Api\Vfs\Hooks::deleteAccount() deletes every share of the deleted account (file and entry shares),
 * whether its files are deleted or given to a new owner. Shares of other users stay.
 *
 * The shares are inserted as fixture rows: deleting them must not depend on the shared path.
 */
class SharingDeleteAccountTest extends Api\LoggedInTest
{
	use Api\AclFixtureTrait;

	/** @var int[] share_ids inserted by this test, removed in tearDown() if still there */
	protected $share_ids = [];

	protected function tearDown() : void
	{
		if ($this->share_ids)
		{
			$GLOBALS['egw']->db->delete(Api\Sharing::TABLE, ['share_id' => $this->share_ids], __LINE__, __FILE__);
		}
		$this->restoreAclFixtures();
		parent::tearDown();
	}

	/**
	 * Insert a share row of the given owner
	 */
	protected function addShare(int $owner, string $path) : int
	{
		$db = $GLOBALS['egw']->db;
		$db->insert(Api\Sharing::TABLE, [
			'share_token'    => Api\Sharing::token(),
			'share_path'     => $path,
			'share_owner'    => $owner,
			'share_writable' => 0,
			'share_created'  => new Api\DateTime('now'),
			'share_modified' => new Api\DateTime('now'),
		], false, __LINE__, __FILE__);
		return $this->share_ids[] = (int)$db->get_last_insert_id(Api\Sharing::TABLE, 'share_id');
	}

	protected function shareExists(int $share_id) : bool
	{
		return (bool)$GLOBALS['egw']->db->select(Api\Sharing::TABLE, 'COUNT(*)', ['share_id' => $share_id],
			__LINE__, __FILE__)->fetchColumn();
	}

	protected function deleteAccount(int $account_id, ?int $new_owner) : void
	{
		require_once EGW_SERVER_ROOT.'/admin/inc/class.admin_cmd_delete_account.inc.php';
		$this->asAdmin(function() use ($account_id, $new_owner)
		{
			(new \admin_cmd_delete_account($account_id, $new_owner, true))->run();
		});
		// already deleted: restoreAclFixtures() must not delete it again
		$this->test_account_ids = array_values(array_diff($this->test_account_ids, [$account_id]));
	}

	public static function newOwnerProvider() : array
	{
		return [
			'files deleted'          => [false],
			'files go to new owner'  => [true],
		];
	}

	/**
	 * @dataProvider newOwnerProvider
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('newOwnerProvider')]
	public function testDeletingAnAccountDeletesItsShares(bool $with_new_owner)
	{
		$deleted = $this->createTestAccount();
		$other = $this->createTestAccount();
		$lid = Api\Accounts::id2name($deleted);

		$file_share = $this->addShare($deleted, Api\Vfs::PREFIX."/home/$lid/shared.txt");
		$entry_share = $this->addShare($deleted, 'addressbook::'.random_int(100000, 999999));
		$others_share = $this->addShare($other, Api\Vfs::PREFIX.'/home/'.Api\Accounts::id2name($other).'/shared.txt');

		$this->deleteAccount($deleted, $with_new_owner ? $other : null);

		$this->assertFalse($this->shareExists($file_share), 'file share of the deleted account must be deleted');
		$this->assertFalse($this->shareExists($entry_share), 'entry share of the deleted account must be deleted');
		$this->assertTrue($this->shareExists($others_share), 'share of another user must stay');
	}
}
