<?php
/**
 * EGroupware Filemanager: WebDAV requests a visitor of a hidden-upload share may make
 *
 * @link https://www.egroupware.org
 * @package filemanager
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Filemanager\Access;

require_once __DIR__.'/../../../api/tests/LoggedInTest.php';

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;

/**
 * A hidden-upload share lets anonymous visitors upload into its Upload directory, which holds the uploads of all
 * visitors: over WebDAV they may upload there (PUT, OPTIONS, LOCK), but neither list, read nor delete anything in
 * it, under any letter case of its name. A PROPFIND without depth limit would list it from above, so it is refused
 * everywhere. The rest of the share stays readable as usual.
 *
 * Checks HiddenUploadSharing::webdav_allowed() directly, the decision share.php applies to every WebDAV request;
 * no share is stored.
 */
class HiddenUploadWebdavTest extends LoggedInTest
{
	/** @var string|null Depth header of the request, restored after the test */
	protected $depth;

	protected function setUp() : void
	{
		parent::setUp();
		if (!class_exists(Api\Vfs\HiddenUploadSharing::class))
		{
			$this->markTestSkipped('no hidden-upload shares in this installation');
		}
		$this->depth = $_SERVER['HTTP_DEPTH'] ?? null;
	}

	protected function tearDown() : void
	{
		if ($this->depth === null)
		{
			unset($_SERVER['HTTP_DEPTH']);
		}
		else
		{
			$_SERVER['HTTP_DEPTH'] = $this->depth;
		}
		parent::tearDown();
	}

	public function testUploadDirectoryAcceptsUploadsOnly()
	{
		$share = Api\Sharing::factory([
			'share_path'     => Api\Vfs::PREFIX.'/home/someone/collect',
			'share_writable' => Api\Vfs\HiddenUploadSharing::HIDDEN_UPLOAD,
		]);
		$this->assertInstanceOf(Api\Vfs\HiddenUploadSharing::class, $share);
		$allowed = new \ReflectionMethod($share, 'webdav_allowed');

		// [method, path inside the share, Depth header or null for none]
		$requests = [
			'PROPFIND /Upload'              => ['PROPFIND', '/Upload', '1'],
			'PROPFIND /Upload/'             => ['PROPFIND', '/Upload/', '1'],
			'PROPFIND /Upload/file depth 0' => ['PROPFIND', '/Upload/file.txt', '0'],
			'PROPFIND /upload/'             => ['PROPFIND', '/upload/', '1'],
			'PROPFIND /UPLOAD'              => ['PROPFIND', '/UPLOAD', '1'],
			'GET /Upload/file'              => ['GET', '/Upload/file.txt', null],
			'get /uPLoad/file'              => ['get', '/uPLoad/file.txt', null],
			'DELETE /Upload/file'           => ['DELETE', '/Upload/file.txt', null],
			'DELETE /upload/file'           => ['DELETE', '/upload/file.txt', null],
			'MOVE /Upload/file'             => ['MOVE', '/Upload/file.txt', null],
			'PUT /Upload/file'              => ['PUT', '/Upload/file.txt', null],
			'OPTIONS /Upload/'              => ['OPTIONS', '/Upload/', null],
			'LOCK /Upload/file'             => ['LOCK', '/Upload/file.txt', null],
			'PROPFIND / depth infinity'     => ['PROPFIND', '/', 'infinity'],
			'PROPFIND / without depth'      => ['PROPFIND', '/', null],
			'PROPFIND / depth 1'            => ['PROPFIND', '/', '1'],
			'GET /visible.txt'              => ['GET', '/visible.txt', null],
		];
		$expected = [
			'PROPFIND /Upload'              => false,
			'PROPFIND /Upload/'             => false,
			'PROPFIND /Upload/file depth 0' => false,
			'PROPFIND /upload/'             => false,
			'PROPFIND /UPLOAD'              => false,
			'GET /Upload/file'              => false,
			'get /uPLoad/file'              => false,
			'DELETE /Upload/file'           => false,
			'DELETE /upload/file'           => false,
			'MOVE /Upload/file'             => false,
			'PUT /Upload/file'              => true,
			'OPTIONS /Upload/'              => true,
			'LOCK /Upload/file'             => true,
			'PROPFIND / depth infinity'     => false,
			'PROPFIND / without depth'      => false,
			'PROPFIND / depth 1'            => true,
			'GET /visible.txt'              => true,
		];

		$actual = [];
		foreach($requests as $name => [$method, $path, $depth])
		{
			if ($depth === null)
			{
				unset($_SERVER['HTTP_DEPTH']);
			}
			else
			{
				$_SERVER['HTTP_DEPTH'] = $depth;
			}
			$actual[$name] = $allowed->invoke($share, $method, $path);
		}
		ksort($expected);
		ksort($actual);
		$this->assertSame($expected, $actual);
	}
}
