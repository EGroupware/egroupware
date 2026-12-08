<?php
/**
 * EGroupware Api: a user can not share or store temp_dir files that are not his own uploads
 *
 * @link https://www.egroupware.org
 * @package api
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Access;

require_once __DIR__.'/../LoggedInTest.php';
require_once __DIR__.'/../AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;
use EGroupware\Api\Vfs;
use EGroupware\Api\Etemplate\Widget\File;

/**
 * temp_dir holds the uploads of all users (eg. mail attachments). From the client, Api\Sharing::ajax_create()
 * shares no file or directory in temp_dir, and Vfs::ajax_vfsSelect_storeFile() stores only files uploaded in the
 * user's session. The server itself still shares a temp file through Vfs\Sharing::create() (mail attachments sent
 * as link).
 *
 * The actor is a fresh account in a test group only, with the Filemanager run right only. The temp files, made by
 * the test, stand for another user's uploads. Temp files, VFS files and shares are removed in tearDown().
 */
class TempFileChannelsTest extends LoggedInTest
{
	use AclFixtureTrait;

	/** @var string[] temp_dir files and directories to remove, in this order */
	protected $temp = [];

	/** @var string[] VFS paths to remove */
	protected $vfs = [];

	/** @var int[] accounts whose shares are removed */
	protected $share_owners = [];

	protected function tearDown() : void
	{
		try
		{
			foreach($this->temp as $path)
			{
				is_dir($path) ? @rmdir($path) : @unlink($path);
			}
			$is_root = Vfs::$is_root;
			Vfs::$is_root = true;
			try
			{
				foreach($this->vfs as $path)
				{
					if (Vfs::file_exists($path)) Vfs::remove($path);
				}
			}
			finally
			{
				Vfs::$is_root = $is_root;
			}
			if ($this->share_owners)
			{
				$GLOBALS['egw']->db->delete('egw_sharing', ['share_owner' => $this->share_owners], __LINE__, __FILE__);
			}
			$this->temp = $this->vfs = $this->share_owners = [];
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

	/**
	 * The actor, with an existing home directory
	 *
	 * @return array [$actor, $home]
	 */
	protected function actor() : array
	{
		$actor = $this->createTestAccount();
		$this->isolateTestAccount($actor, [$this->createTestGroup([$actor])], ['filemanager']);
		$this->share_owners[] = $actor;
		$home = '/home/'.Api\Accounts::id2name($actor);
		if (!Vfs::file_exists($home))
		{
			$is_root = Vfs::$is_root;
			Vfs::$is_root = true;
			try
			{
				Vfs::mkdir($home, 0700, 0);
				Vfs::chown($home, $actor);
				Vfs::chmod($home, 0700);
			}
			finally
			{
				Vfs::$is_root = $is_root;
			}
			$this->vfs[] = $home;
		}
		return [$actor, $home];
	}

	/**
	 * A file in temp_dir, 0600, not registered as an upload
	 */
	protected function tempFile(string $content) : string
	{
		$this->temp[] = $path = tempnam($GLOBALS['egw_info']['server']['temp_dir'], 'acltest_');
		file_put_contents($path, $content);
		chmod($path, 0600);
		return $path;
	}

	protected static function sharesOf(int $account_id) : array
	{
		return $GLOBALS['egw']->db->select('egw_sharing', 'share_id,share_path', ['share_owner' => $account_id],
			__LINE__, __FILE__)->GetAll();
	}

	/**
	 * Share a path as the client does: true if a share was created, false if refused
	 */
	protected static function shareFromClient(string $path) : bool
	{
		Api\Json\Response::get()->initResponseArray();
		try
		{
			Api\Sharing::ajax_create('shareFilemanager', $path, false, false, []);
		}
		catch (Api\Exception\NoPermission $e)
		{
			return false;
		}
		return true;
	}

	public function testTempFileIsNotSharedFromClient()
	{
		[$actor] = $this->actor();
		$file = $this->tempFile('acltest temp file');

		$created = $this->asTestAccount($actor, fn() => self::shareFromClient($file));
		$this->assertFalse($created);
		$this->assertSame([], self::sharesOf($actor));
	}

	public function testTempDirectoryIsNotSharedFromClient()
	{
		[$actor] = $this->actor();
		$dir = $GLOBALS['egw_info']['server']['temp_dir'].'/acltest_'.bin2hex(random_bytes(4));
		mkdir($dir, 0700);
		file_put_contents("$dir/inner.txt", 'acltest temp dir');
		array_unshift($this->temp, "$dir/inner.txt", $dir);

		$created = $this->asTestAccount($actor, fn() => self::shareFromClient($dir));
		$this->assertFalse($created);
		$this->assertSame([], self::sharesOf($actor));
	}

	public function testTempFileNotUploadedIsNotStored()
	{
		[$actor, $home] = $this->actor();
		$file = $this->tempFile('acltest not uploaded');
		$this->vfs[] = $target = "$home/acltest_stored.txt";

		$this->asTestAccount($actor, function() use ($file, $home)
		{
			Api\Json\Response::get()->initResponseArray();
			Api\Etemplate\Widget\Vfs::ajax_vfsSelect_storeFile([basename($file) => ['name' => 'acltest_stored.txt']], $home);
		});
		$is_root = Vfs::$is_root;
		Vfs::$is_root = true;
		try
		{
			$stored = Vfs::file_exists($target);
		}
		finally
		{
			Vfs::$is_root = $is_root;
		}
		$this->assertFalse($stored, 'the temp file must not be stored');
		$this->assertFileExists($file, 'the temp file must be left in place');
	}

	public function testOwnUploadIsStored()
	{
		[$actor, $home] = $this->actor();
		$file = $this->tempFile('acltest own upload');
		$this->vfs[] = $target = "$home/acltest_uploaded.txt";

		$content = $this->asTestAccount($actor, function() use ($file, $home, $target)
		{
			File::remember_upload(basename($file));
			Api\Json\Response::get()->initResponseArray();
			Api\Etemplate\Widget\Vfs::ajax_vfsSelect_storeFile([basename($file) => ['name' => 'acltest_uploaded.txt']], $home);
			return @file_get_contents(Vfs::PREFIX.$target);
		});
		$this->assertSame('acltest own upload', $content);
	}

	public function testServerStillSharesTempFile()
	{
		[$actor] = $this->actor();
		$file = $this->tempFile('acltest attachment');

		$share = $this->asTestAccount($actor, fn() => Vfs\Sharing::create('', $file, Vfs\Sharing::LINK, 'acltest_attachment.txt', []));
		$this->assertNotEmpty($share['share_token'] ?? null, 'the server must share the temp file');
		$this->assertContains((int)$share['share_id'], array_map('intval', array_column(self::sharesOf($actor), 'share_id')));
	}
}
