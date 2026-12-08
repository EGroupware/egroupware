<?php
/**
 * EGroupware Api: the WebDAV request-log viewer shows a non-admin only the logs of his own login
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage webdav
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Access;

require_once __DIR__.'/../LoggedInTest.php';
require_once __DIR__.'/../AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;

/**
 * Api\WebDAV\Hooks::logViewer() accepts for a non-admin only files below <app>/<own login>/: a directory whose
 * name merely starts with the login (the log directory of eg. "bobby" for "bob") is refused.
 *
 * The actor is a fresh account in a test group only, with the CalDAV/CardDAV run right only. The control opens a
 * log file in the actor's own log directory, created by the test in files_dir and removed afterwards.
 */
class LogViewerLoginPrefixTest extends LoggedInTest
{
	use AclFixtureTrait;

	/** @var string[] files and directories to remove, in this order */
	protected $remove = [];

	protected function tearDown() : void
	{
		try
		{
			foreach($this->remove as $path)
			{
				is_dir($path) ? @rmdir($path) : @unlink($path);
			}
			$this->remove = [];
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
	 * @return array [$actor, $lid]
	 */
	protected function actor() : array
	{
		$actor = $this->createTestAccount();
		$this->isolateTestAccount($actor, [$this->createTestGroup([$actor])], ['groupdav']);
		return [$actor, Api\Accounts::id2name($actor)];
	}

	/**
	 * Open the viewer for a file: true if accepted, false if refused as not the user's log
	 *
	 * Rendering the page may fail outside a full request: that is no refusal. The page is not printed.
	 */
	protected static function openViewer(string $filename) : bool
	{
		$_GET['filename'] = $filename;
		// the framework header closes one output buffer and the page flushes the next one
		$level = ob_get_level();
		ob_start();
		ob_start();
		ob_start();
		try
		{
			Api\WebDAV\Hooks::logViewer('groupdav');
		}
		catch (Api\Exception\WrongParameter|\InvalidArgumentException $e)
		{
			return false;
		}
		catch (\Throwable $e)
		{
			// rendering outside a full request, after the checks
		}
		finally
		{
			while (ob_get_level() > $level) ob_end_clean();
			while (ob_get_level() < $level) ob_start();
			unset($_GET['filename']);
		}
		return true;
	}

	public function testLogOfLoginStartingWithOwnLoginIsRefused()
	{
		[$actor, $lid] = $this->actor();

		$accepted = $this->asTestAccount($actor, function() use ($lid)
		{
			$this->assertArrayNotHasKey('admin', $GLOBALS['egw_info']['user']['apps'], 'the actor must not be an admin');
			return self::openViewer("groupdav/{$lid}X/x.log");
		});
		$this->assertFalse($accepted);
	}

	public function testOwnLogIsAccepted()
	{
		[$actor, $lid] = $this->actor();
		$base = Api\Config::read('phpgwapi')['files_dir'].'/groupdav';
		$dir = "$base/$lid";
		if (!is_dir($base))
		{
			mkdir($base, 0700);
			array_unshift($this->remove, $base);
		}
		mkdir($dir, 0700);
		file_put_contents("$dir/x.log", "GET /groupdav.php/ HTTP/1.1\n");
		array_unshift($this->remove, "$dir/x.log", $dir);

		$accepted = $this->asTestAccount($actor, fn() => self::openViewer("groupdav/$lid/x.log"));
		$this->assertTrue($accepted);
	}
}
