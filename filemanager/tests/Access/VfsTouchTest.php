<?php
/**
 * EGroupware Filemanager: Vfs::touch() needs the right to change the file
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
 * Vfs::touch() (also used by WebDAV PROPPATCH of getlastmodified) sets modification time and "modified by" of a
 * file, or creates a missing file. Both are changes: a file the user may only read keeps its time and modifier,
 * and no file is created in a directory the user can not write.
 *
 * Actor and bystander are fresh accounts, isolated in a test group whose group directory (mode 0770) they share.
 * The bystander's file there is mode 0640: the actor can read it, but not write it.
 * Files and directories are removed in tearDown(), the accounts are deleted with their data.
 */
class VfsTouchTest extends LoggedInTest
{
	use AclFixtureTrait;

	/** a timestamp no fixture has by itself */
	const TIME = 978350400;	// 2001-01-01 12:00 UTC

	/** @var string[] VFS paths to remove */
	protected $paths = [];

	protected function tearDown() : void
	{
		try
		{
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
	 * Create a directory as root with the given owner, group and mode
	 */
	protected function makeDir(string $path, int $owner, int $group, int $mode) : string
	{
		self::asRoot(function() use ($path, $owner, $group, $mode)
		{
			if (!Vfs::file_exists($path))
			{
				$this->assertTrue(Vfs::mkdir($path, $mode, STREAM_MKDIR_RECURSIVE), "could not create $path");
				$this->paths[] = $path;
			}
			Vfs::chown($path, $owner);
			Vfs::chgrp($path, abs($group));
			Vfs::chmod($path, $mode);
		});
		return $path;
	}

	/**
	 * Row of a file in egw_sqlfs, read as root
	 */
	protected function sqlfsRow(string $path) : ?array
	{
		$stat = self::asRoot(function() use ($path)
		{
			Vfs::clearstatcache();
			return Vfs::stat($path);
		});
		if (!$stat) return null;
		return $GLOBALS['egw']->db->select('egw_sqlfs', 'fs_modified,fs_modifier', ['fs_id' => $stat['ino']],
			__LINE__, __FILE__)->fetch() ?: null;
	}

	/**
	 * Actor and bystander in a group with a group directory
	 *
	 * @return array [actor, bystander, group directory]
	 */
	protected function fixture() : array
	{
		$actor = $this->createTestAccount();
		$bystander = $this->createTestAccount();
		$group = $this->createTestGroup([$actor, $bystander]);
		$this->isolateTestAccount($actor, [$group], ['filemanager']);
		$this->isolateTestAccount($bystander, [$group], ['filemanager']);
		$dir = $this->makeDir('/home/'.Api\Accounts::id2name($group), 0, $group, 0770);
		return [$actor, $bystander, $dir];
	}

	public function testTouchOfReadOnlyFileIsRefused()
	{
		[$actor, $bystander, $dir] = $this->fixture();
		$file = "$dir/readonly_".bin2hex(random_bytes(3)).'.txt';
		$this->asTestAccount($bystander, function() use ($file)
		{
			$this->assertNotFalse(file_put_contents(Vfs::PREFIX.$file, 'readable for the group'));
			$this->assertTrue(Vfs::chmod($file, 0640));
		});
		$this->paths[] = $file;
		$before = $this->sqlfsRow($file);
		$this->assertNotNull($before);

		$touched = $this->asTestAccount($actor, function() use ($file)
		{
			Vfs::clearstatcache();
			$this->assertTrue(Vfs::is_readable($file), 'the actor can read the file');
			$this->assertFalse(Vfs::is_writable($file), 'the actor can not write the file');
			return @Vfs::touch($file, self::TIME);
		});

		$this->assertFalse($touched);
		$this->assertSame($before, $this->sqlfsRow($file), 'modification time and modifier stay unchanged');
	}

	public function testTouchDoesNotCreateFileInUnreadableHome()
	{
		[$actor, $bystander] = $this->fixture();
		$home = $this->makeDir('/home/'.Api\Accounts::id2name($bystander), $bystander, 0, 0700);
		$file = "$home/new_".bin2hex(random_bytes(3)).'.txt';
		$this->paths[] = $file;

		$touched = $this->asTestAccount($actor, function() use ($home, $file)
		{
			Vfs::clearstatcache();
			$this->assertFalse(Vfs::is_readable($home), 'the actor can not read the home directory');
			return @Vfs::touch($file, self::TIME);
		});

		$this->assertFalse($touched);
		$this->assertNull($this->sqlfsRow($file), 'no file is created');
	}

	public function testTouchOfOwnFileSetsModificationTime()
	{
		[$actor, , $dir] = $this->fixture();
		$file = "$dir/own_".bin2hex(random_bytes(3)).'.txt';
		$this->paths[] = $file;

		$touched = $this->asTestAccount($actor, function() use ($file)
		{
			$this->assertNotFalse(file_put_contents(Vfs::PREFIX.$file, 'own file'));
			return Vfs::touch($file, self::TIME);
		});

		$this->assertTrue($touched);
		$row = $this->sqlfsRow($file);
		// Sqlfs stores the time formatted with date()
		$this->assertSame(date('Y-m-d H:i:s', self::TIME), $row['fs_modified'], 'modification time set');
		$this->assertSame($actor, (int)$row['fs_modifier']);
	}
}
