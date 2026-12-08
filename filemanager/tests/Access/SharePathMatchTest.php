<?php
/**
 * EGroupware Filemanager: renaming or removing a path changes only the shares of that path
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
 * When a file or directory is renamed or removed, the shares of exactly that path (and, for a directory, of the
 * paths below it) follow it or are deleted. Names are matched literally: "_" matches no other character and a
 * name is no prefix of longer names, so renaming or removing one's own entries leaves other users' shares alone.
 *
 * Actor and bystander are fresh accounts, isolated in a test group whose group directory (mode 0770) both can
 * write. The bystander shares files and a directory there; the actor renames and removes entries of its own.
 * That a share follows its own file (rename) and goes with it (delete) is covered by the Api sharing hook tests.
 * Shares, files and directories are removed in tearDown(), the accounts are deleted with their data.
 */
class SharePathMatchTest extends LoggedInTest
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
			self::asRoot(function()
			{
				foreach(array_reverse($this->paths) as $path)
				{
					if (Vfs::file_exists($path)) Vfs::remove($path);
				}
			});
			$this->paths = [];
		}
		finally
		{
			$this->restoreAclFixtures();
			parent::tearDown();
		}
	}

	protected static function asRoot(callable $callback)
	{
		$was_root = Vfs::$is_root;
		Vfs::$is_root = true;
		try
		{
			return $callback();
		}
		finally
		{
			Vfs::$is_root = $was_root;
		}
	}

	/**
	 * Actor and bystander in a group with a group directory, and shares of the bystander there
	 *
	 * @param string[] $files names of files the bystander creates and shares
	 * @param string[] $dirs names of directories (with a file) the bystander creates and shares
	 * @return array [actor, group directory, name => share_id]
	 */
	protected function fixture(array $files, array $dirs) : array
	{
		$actor = $this->createTestAccount();
		$bystander = $this->createTestAccount();
		$group = $this->createTestGroup([$actor, $bystander]);
		$this->isolateTestAccount($actor, [$group], ['filemanager']);
		$this->isolateTestAccount($bystander, [$group], ['filemanager']);

		$dir = '/home/'.Api\Accounts::id2name($group);
		self::asRoot(function() use ($dir, $group)
		{
			if (!Vfs::file_exists($dir))
			{
				$this->assertTrue(Vfs::mkdir($dir, 0770, STREAM_MKDIR_RECURSIVE), "could not create $dir");
				$this->paths[] = $dir;
			}
			Vfs::chown($dir, 0);
			Vfs::chgrp($dir, abs($group));
			Vfs::chmod($dir, 0770);
		});

		$shares = $this->asTestAccount($bystander, function() use ($dir, $files, $dirs)
		{
			$shares = [];
			foreach($files as $name)
			{
				$this->assertNotFalse(file_put_contents(Vfs::PREFIX."$dir/$name", "bystander's $name"));
				$this->paths[] = "$dir/$name";
				$shares[$name] = $this->share_ids[] = (int)Vfs\Sharing::create('', "$dir/$name", Vfs\Sharing::READONLY, $name, [])['share_id'];
			}
			foreach($dirs as $name)
			{
				$this->assertTrue(Vfs::mkdir("$dir/$name", 0770));
				$this->paths[] = "$dir/$name";
				$this->assertNotFalse(file_put_contents(Vfs::PREFIX."$dir/$name/in.txt", "bystander's file in $name"));
				$shares[$name] = $this->share_ids[] = (int)Vfs\Sharing::create('', "$dir/$name", Vfs\Sharing::READONLY, $name, [])['share_id'];
			}
			return $shares;
		});
		$this->assertSame(array_merge($files, $dirs), array_keys(array_filter($shares)), 'shares created');
		return [$actor, $dir, $shares];
	}

	/**
	 * share_path of the given shares, null for a deleted share
	 *
	 * @param int[] $shares name => share_id
	 * @return array name => share_path or null
	 */
	protected function sharePaths(array $shares) : array
	{
		$paths = [];
		foreach($shares as $name => $id)
		{
			$paths[$name] = $GLOBALS['egw']->db->select(Api\Sharing::TABLE, 'share_path', ['share_id' => $id],
				__LINE__, __FILE__)->fetchColumn() ?: null;
		}
		return $paths;
	}

	public function testRenameOfUnderscoreNameDoesNotMoveOtherShares()
	{
		$tag = bin2hex(random_bytes(3));
		$target = "report_$tag.txt";
		[$actor, $dir, $shares] = $this->fixture([$target, "budget_$tag.txt"], ["sub_$tag"]);
		$before = $this->sharePaths($shares);

		// "_" as often as the bystander's file name is long: as SQL LIKE pattern it would match that name
		$wildcard = "$dir/".str_repeat('_', strlen($target));
		$renamed = "$dir/renamed_$tag.txt";
		$this->paths[] = $wildcard;
		$this->paths[] = $renamed;
		$this->asTestAccount($actor, function() use ($wildcard, $renamed)
		{
			$this->assertNotFalse(file_put_contents(Vfs::PREFIX.$wildcard, "actor's file"));
			$this->assertTrue(Vfs::rename($wildcard, $renamed), 'the actor renames its own file');
		});

		$this->assertSame($before, $this->sharePaths($shares));
	}

	public function testRmdirOfUnderscoreDirDoesNotDeleteOtherShares()
	{
		$tag = bin2hex(random_bytes(3));
		[$actor, $dir, $shares] = $this->fixture(["report_$tag.txt"], ["sub_$tag"]);
		$before = $this->sharePaths($shares);

		$this->paths[] = "$dir/_";
		$this->asTestAccount($actor, function() use ($dir)
		{
			$this->assertTrue(Vfs::mkdir("$dir/_", 0770));
			$this->assertTrue(Vfs::rmdir("$dir/_"), 'the actor removes its own directory');
		});

		$this->assertSame($before, $this->sharePaths($shares));
	}

	public function testRmdirOfPrefixNameDoesNotDeleteSharesOfLongerNames()
	{
		$tag = bin2hex(random_bytes(3));
		[$actor, $dir, $shares] = $this->fixture(["report_$tag.txt"], ["report_$tag"]);
		$before = $this->sharePaths($shares);

		$this->paths[] = "$dir/rep";
		$this->asTestAccount($actor, function() use ($dir)
		{
			$this->assertTrue(Vfs::mkdir("$dir/rep", 0770));
			$this->assertTrue(Vfs::rmdir("$dir/rep"), 'the actor removes its own directory');
		});

		$this->assertSame($before, $this->sharePaths($shares));
	}
}
