<?php
/**
 * EGroupware Filemanager: a share created on a client request belongs to the current user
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
 * Api\Sharing::ajax_create() returns an existing identical share of the current user, or creates one. The extra
 * values the client sends can not make it return another user's share: a "share_owner" among them still gives
 * the current user's own share, never the token of the owner's writable share of the same directory.
 * A writable share the actor creates of a directory they may only read does not let anyone write through it:
 * a WebDAV PUT through its link is refused (the owner's writable share, the control, takes one).
 *
 * Owner and actor are fresh isolated accounts. The owner's directory is readable for the actor (extended ACL),
 * not writable, and the owner has a writable share of it, created the same way.
 * Shares and files are removed in tearDown(), the accounts are deleted with their data.
 */
class ShareCreateOwnerTest extends LoggedInTest
{
	use AclFixtureTrait;

	/** @var string[] VFS paths to remove */
	protected $paths = [];

	/** @var string directory whose shares to delete */
	protected $shared_dir;

	protected function tearDown() : void
	{
		try
		{
			if ($this->shared_dir)
			{
				$GLOBALS['egw']->db->delete(Api\Sharing::TABLE, ['share_path' => Vfs::PREFIX.$this->shared_dir], __LINE__, __FILE__);
			}
			$this->shared_dir = null;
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
	 * Call ajax_create() for a writable share of a directory, return the token of the link it answers with
	 */
	protected static function ajaxCreate(string $dir, array $extra) : ?string
	{
		Api\Json\Response::get()->initResponseArray();
		Api\Sharing::ajax_create('shareFilemanager', $dir, true, false, $extra);
		foreach(Api\Json\Response::get()->returnResult() as $chunk)
		{
			if (($chunk['type'] ?? null) === 'data' && !empty($chunk['data']['share_link']))
			{
				// the link has no host on the command line: take the part after share.php
				return preg_match('|/share\.php/([^/?#]+)|', $chunk['data']['share_link'], $matches) ? $matches[1] : null;
			}
		}
		return null;
	}

	/**
	 * Owner of a share token, from the database
	 */
	protected static function tokenOwner(?string $token) : ?int
	{
		$owner = $token ? $GLOBALS['egw']->db->select(Api\Sharing::TABLE, 'share_owner', ['share_token' => $token],
			__LINE__, __FILE__)->fetchColumn() : false;
		return $owner === false ? null : (int)$owner;
	}

	/**
	 * Owner's directory readable for the actor, with a writable share of the owner
	 *
	 * @return array [owner, actor, directory, token of the owner's share]
	 */
	protected function fixture() : array
	{
		$owner = $this->createTestAccount();
		$actor = $this->createTestAccount();
		$this->isolateTestAccount($owner, [$this->createTestGroup([$owner])], ['filemanager']);
		$this->isolateTestAccount($actor, [$this->createTestGroup([$actor])], ['filemanager']);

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

		$dir = $this->shared_dir = "$home/shared_".bin2hex(random_bytes(3));
		$token = $this->asTestAccount($owner, function() use ($dir, $actor)
		{
			$this->assertTrue(Vfs::mkdir($dir, 0700));
			$this->paths[] = $dir;
			$this->assertNotFalse(file_put_contents(Vfs::PREFIX."$dir/note.txt", 'shared note'));
			$this->assertTrue((bool)Vfs::eacl($dir, Vfs::READABLE|Vfs::EXECUTABLE, $actor), 'extended ACL for the actor');
			return self::ajaxCreate($dir, []);
		});
		$this->assertSame($owner, self::tokenOwner($token), "the owner's writable share");
		return [$owner, $actor, $dir, $token];
	}

	public function testClientShareOwnerDoesNotReturnOwnersShare()
	{
		[$owner, $actor, $dir, $owner_token] = $this->fixture();

		$token = $this->asTestAccount($actor, function() use ($dir, $owner)
		{
			Vfs::clearstatcache();
			$this->assertTrue(Vfs::is_readable($dir), 'the actor can read the directory');
			$this->assertFalse(Vfs::is_writable($dir), 'the actor can not write the directory');
			return self::ajaxCreate($dir, ['share_owner' => $owner]);
		});

		$this->assertNotSame($owner_token, $token, "the owner's writable token");
		$this->assertSame($actor, self::tokenOwner($token), 'the share answered belongs to the actor');
	}

	/**
	 * WebDAV PUT of a small text file through a share link, anonymously, as a client of share.php would
	 *
	 * @return int HTTP status, 0 without a response
	 */
	protected static function putThroughShare(string $token, string $name, string $content) : int
	{
		$base = rtrim(getenv('EGW_URL') ?: '', '/');
		$curl = curl_init("$base/share.php/$token/".rawurlencode($name));
		curl_setopt_array($curl, [
			CURLOPT_CUSTOMREQUEST  => 'PUT',
			CURLOPT_POSTFIELDS     => $content,
			CURLOPT_HTTPHEADER     => ['Content-Type: text/plain', 'User-Agent: davfs2/1.5'],
			CURLOPT_RETURNTRANSFER => true,
			CURLOPT_TIMEOUT        => 15,
		]);
		curl_exec($curl);
		$status = (int)curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
		curl_close($curl);
		return $status;
	}

	protected static function fileContent(string $path)
	{
		$was_root = Vfs::$is_root;
		Vfs::$is_root = true;
		try
		{
			Vfs::clearstatcache();
			return @file_get_contents(Vfs::PREFIX.$path);
		}
		finally
		{
			Vfs::$is_root = $was_root;
		}
	}

	public function testWritableShareOfReadonlyDirectoryTakesNoWrites()
	{
		if (!getenv('EGW_URL'))
		{
			$this->markTestSkipped('needs a webserver: set EGW_URL');
		}
		[, $actor, $dir, $owner_token] = $this->fixture();

		$token = $this->asTestAccount($actor, fn() => self::ajaxCreate($dir, []));
		$this->assertSame($actor, self::tokenOwner($token));

		$tag = bin2hex(random_bytes(3));
		$control = self::putThroughShare($owner_token, "owner-$tag.txt", "owner $tag");
		if (!$control)
		{
			$this->markTestSkipped('no webserver answers at EGW_URL='.getenv('EGW_URL'));
		}
		$this->paths[] = "$dir/owner-$tag.txt";
		$this->assertSame("owner $tag", self::fileContent("$dir/owner-$tag.txt"),
			"control: a PUT through the owner's writable share writes the file (HTTP $control)");

		$status = self::putThroughShare($token, "actor-$tag.txt", "actor $tag");
		$this->paths[] = "$dir/actor-$tag.txt";
		$this->assertGreaterThanOrEqual(400, $status, 'the PUT through the actor\'s share is refused');
		$this->assertFalse(self::fileContent("$dir/actor-$tag.txt"),
			"a PUT through the actor's share of a directory they may only read must not write (HTTP $status)");
		$this->assertSame('shared note', self::fileContent("$dir/note.txt"), 'the existing file is unchanged');
	}

	public function testPlainCallCreatesOwnShare()
	{
		[, $actor, $dir, $owner_token] = $this->fixture();

		$token = $this->asTestAccount($actor, fn() => self::ajaxCreate($dir, []));

		$this->assertNotSame($owner_token, $token);
		$this->assertSame($actor, self::tokenOwner($token));
	}
}
