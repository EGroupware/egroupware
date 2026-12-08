<?php
/**
 * EGroupware Filemanager: shares of a deactivated or expired account open nothing
 *
 * @link https://www.egroupware.org
 * @package filemanager
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Filemanager\Access;

require_once __DIR__.'/../../../api/tests/LoggedInTest.php';
require_once __DIR__.'/../../../api/tests/AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;
use EGroupware\Api\Vfs;

/**
 * A share works only while its owner's account is active: once the account is deactivated or has expired,
 * its shares are answered like unknown tokens (404), as its login is refused.
 *
 * Checks Api\Sharing::check_token(), the check share.php runs (through create_session()) before it opens a
 * session for a token. The owner is a fresh account sharing a file of its home; only that account is deactivated
 * or expired. Files and shares are removed in tearDown(), the account is deleted with its data.
 */
class ShareOfInactiveOwnerTest extends LoggedInTest
{
	use AclFixtureTrait;

	/** @var string[] VFS paths to remove */
	protected $paths = [];

	/** @var int[] shares to delete */
	protected $share_ids = [];

	protected function tearDown() : void
	{
		try
		{
			if ($this->share_ids)
			{
				$GLOBALS['egw']->db->delete(Api\Sharing::TABLE, ['share_id' => $this->share_ids], __LINE__, __FILE__);
			}
			$this->share_ids = [];
			$was_root = Vfs::$is_root;
			Vfs::$is_root = true;
			try
			{
				foreach(array_reverse($this->paths) as $path)
				{
					if (Vfs::file_exists($path)) Vfs::remove($path);
				}
			}
			finally
			{
				Vfs::$is_root = $was_root;
			}
			$this->paths = [];
		}
		finally
		{
			$this->restoreAclFixtures();
			parent::tearDown();
		}
	}

	/**
	 * A fresh account with a read-only share of a file in its home
	 *
	 * @return array [account_id, share token]
	 */
	protected function ownerWithShare() : array
	{
		$owner = $this->createTestAccount();
		$group = $this->createTestGroup([$owner]);
		$this->isolateTestAccount($owner, [$group], ['filemanager']);

		$home = '/home/'.Api\Accounts::id2name($owner);
		$was_root = Vfs::$is_root;
		Vfs::$is_root = true;
		try
		{
			if (!Vfs::file_exists($home))
			{
				$this->assertTrue(Vfs::mkdir($home, 0700, STREAM_MKDIR_RECURSIVE), "could not create $home");
				$this->paths[] = $home;
			}
			Vfs::chown($home, $owner);
			Vfs::chmod($home, 0700);
		}
		finally
		{
			Vfs::$is_root = $was_root;
		}

		$share = $this->asTestAccount($owner, function() use ($home)
		{
			$file = "$home/shared_".bin2hex(random_bytes(3)).'.txt';
			$this->assertNotFalse(file_put_contents(Vfs::PREFIX.$file, 'shared content'));
			$this->paths[] = $file;
			return Vfs\Sharing::create('', $file, Vfs\Sharing::READONLY, basename($file), []);
		});
		$this->share_ids[] = (int)$share['share_id'];
		$this->assertNotEmpty($share['share_token']);
		return [$owner, $share['share_token']];
	}

	/**
	 * Change the owner's account in the database, as saving it deactivated in admin would (an empty status)
	 */
	protected function updateAccount(int $account_id, array $data) : void
	{
		$GLOBALS['egw']->db->update('egw_accounts', $data, ['account_id' => $account_id], __LINE__, __FILE__);
		Api\Accounts::cache_invalidate($account_id);
	}

	/**
	 * Check a token like share.php does: the share it opens, or null if the token is refused
	 */
	protected function checkToken(string $token) : ?array
	{
		$share = [];
		// a refused token prints its error message and throws
		ob_start();
		try
		{
			Api\Sharing::check_token(true, $share, $token, '');
		}
		catch (Api\Exception\NotFound $e)
		{
			return null;
		}
		finally
		{
			ob_end_clean();
		}
		return $share ?: null;
	}

	public function testShareOfDeactivatedOwnerIsRefused()
	{
		[$owner, $token] = $this->ownerWithShare();
		$this->updateAccount($owner, ['account_status' => '']);
		$this->assertFalse(Api\Accounts::is_active($owner), 'the owner is deactivated');

		$this->assertNull($this->checkToken($token));
	}

	public function testShareOfExpiredOwnerIsRefused()
	{
		[$owner, $token] = $this->ownerWithShare();
		$this->updateAccount($owner, ['account_expires' => time() - 3600]);
		$this->assertFalse(Api\Accounts::is_active($owner), 'the owner has expired');

		$this->assertNull($this->checkToken($token));
	}

	public function testShareOfActiveOwnerOpens()
	{
		[$owner, $token] = $this->ownerWithShare();

		$share = $this->checkToken($token);
		$this->assertSame($token, $share['share_token'] ?? null);
		$this->assertSame($owner, (int)$share['share_owner']);
	}
}
