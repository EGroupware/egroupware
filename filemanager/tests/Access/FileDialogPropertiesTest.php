<?php
/**
 * EGroupware Filemanager: the file dialog shows properties only of files the user may read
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
 * The properties of a file (comment, custom fields) need read rights, like its content: the file dialog
 * (filemanager_ui::file()) of a file the user can see in a directory listing, but not read, has no comment.
 *
 * Actor and bystander are fresh accounts, isolated in a test group whose group directory (mode 0770) both can
 * read. The bystander's file there is mode 0600 with a comment; the actor's own file has one too.
 * The test checks the content the dialog sends to the client (the et2_load response of the template).
 * Files and directories are removed in tearDown(), the accounts are deleted with their data.
 */
class FileDialogPropertiesTest extends LoggedInTest
{
	use AclFixtureTrait;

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
		return [$actor, $bystander, $dir];
	}

	/**
	 * Create a file of the current user with a comment
	 */
	protected function fileWithComment(string $path, int $mode, string $comment) : void
	{
		$this->assertNotFalse(file_put_contents(Vfs::PREFIX.$path, 'content of '.basename($path)));
		$this->paths[] = $path;
		$this->assertTrue(Vfs::chmod($path, $mode));
		$this->assertTrue((bool)Vfs::proppatch($path, [['name' => 'comment', 'ns' => Vfs::DEFAULT_PROP_NAMESPACE, 'val' => $comment]]));
	}

	/**
	 * Content the file dialog of a path sends to the client
	 */
	protected function fileDialogContent(string $path) : array
	{
		$response = new \ReflectionProperty(Api\Etemplate\Widget::class, 'response');
		$get = $_GET;
		Api\Json\Response::get()->initResponseArray();
		// answer like an ajax request: the template's data then goes into the response, not into printed html
		$response->setValue(null, Api\Json\Response::get());
		try
		{
			$_GET = ['path' => $path];
			(new \filemanager_ui())->file();
		}
		finally
		{
			$response->setValue(null, null);
			$_GET = $get;
		}
		foreach(Api\Json\Response::get()->returnResult() as $chunk)
		{
			if (($chunk['type'] ?? null) === 'et2_load')
			{
				return $chunk['data']['data']['content'];
			}
		}
		$this->fail('the file dialog sent no template');
	}

	public function testUnreadableFileShowsNoComment()
	{
		[$actor, $bystander, $dir] = $this->fixture();
		$tag = bin2hex(random_bytes(3));
		$file = "$dir/private_$tag.txt";
		$this->asTestAccount($bystander, fn() => $this->fileWithComment($file, 0600, "private comment $tag"));

		$content = $this->asTestAccount($actor, function() use ($file)
		{
			Vfs::clearstatcache();
			$this->assertFalse(Vfs::is_readable($file), 'the actor can not read the file');
			return $this->fileDialogContent($file);
		});

		$this->assertSame(basename($file), $content['name'], 'the dialog shows the file');
		$this->assertStringNotContainsString("private comment $tag", json_encode($content));
	}

	public function testOwnFileShowsComment()
	{
		[$actor, , $dir] = $this->fixture();
		$tag = bin2hex(random_bytes(3));
		$file = "$dir/own_$tag.txt";

		$content = $this->asTestAccount($actor, function() use ($file, $tag)
		{
			$this->fileWithComment($file, 0600, "own comment $tag");
			return $this->fileDialogContent($file);
		});

		$this->assertSame("own comment $tag", $content['comment'] ?? null);
	}
}
