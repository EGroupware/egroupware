<?php
/**
 * EGroupware Api: pending file links of a not yet saved entry are confined to own uploads and the VFS
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage etemplate
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Etemplate\Widget;

require_once __DIR__.'/../../LoggedInTest.php';

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;
use EGroupware\Api\Etemplate\Request;
use EGroupware\Api\Etemplate\Widget as BaseWidget;

/**
 * The link-to widget of a not yet saved entry keeps its file links in the browser, which sends them back on save
 * as ['app' => 'file', 'id' => ['tmp_name' => <path>, ...]] or ['app' => 'file', 'id' => <path>]. The app copies
 * that path into the entry. Link::validate() keeps a temp_dir file only if it was uploaded in this session, and
 * reads every other path through the VFS (vfs://default + path), so the user's VFS rights apply.
 *
 * Fixtures: two files in temp_dir (one registered as uploaded, one not), removed again. Nothing is linked here.
 */
class LinkPendingFileTest extends LoggedInTest
{
	/** @var \ReflectionProperty */
	protected $requestProperty;
	protected $origRequest;
	/** @var string[] temp files created */
	protected $files = [];

	protected function setUp() : void
	{
		parent::setUp();
		// validate()/is_readonly() use the protected static Widget::$request: a minimal stub, restored in tearDown()
		$this->requestProperty = new \ReflectionProperty(BaseWidget::class, 'request');
		$this->requestProperty->setAccessible(true);
		$this->origRequest = $this->requestProperty->getValue();
		$this->requestProperty->setValue(null, (new \ReflectionClass(Request::class))->newInstanceWithoutConstructor());
	}

	protected function tearDown() : void
	{
		$this->requestProperty->setValue(null, $this->origRequest);
		foreach($this->files as $path)
		{
			if (file_exists($path)) unlink($path);
		}
		parent::tearDown();
	}

	protected function tempFile(bool $uploaded) : string
	{
		$this->files[] = $path = tempnam($GLOBALS['egw_info']['server']['temp_dir'], 'phpunit_pending_');
		if ($uploaded)
		{
			File::remember_upload($path);
		}
		return $path;
	}

	/**
	 * Validate pending links as the browser sends them on save, return the validated ones by their name
	 */
	protected function validate(array $to_id) : array
	{
		$widget = new Link();
		$widget->id = 'link_to';
		$widget->type = 'link-to';
		$validated = [];
		@$widget->validate('', ['cont' => []], ['link_to' => ['to_app' => 'addressbook', 'to_id' => $to_id]], $validated);

		$result = [];
		foreach($validated['link_to']['to_id'] ?? [] as $link)
		{
			$result[is_array($link['id']) ? $link['id']['name'] : 'string'] = is_array($link['id']) ? $link['id']['tmp_name'] : $link['id'];
		}
		return $result;
	}

	protected static function pending(string $name, string $tmp_name) : array
	{
		return ['app' => Api\Link::VFS_APPNAME, 'id' => ['name' => $name, 'type' => 'text/plain', 'tmp_name' => $tmp_name]];
	}

	public function testTempFileOnlyIfUploadedInThisSession()
	{
		$uploaded = $this->tempFile(true);
		$other = $this->tempFile(false);

		$this->assertSame(['uploaded' => $uploaded], $this->validate([
			self::pending('uploaded', $uploaded),
			self::pending('other', $other),
		]), 'only the file uploaded in this session is kept, unchanged');
	}

	public function testOtherPathsAreReadThroughTheVfs()
	{
		$files_dir = $GLOBALS['egw_info']['server']['files_dir'];
		$this->assertSame([
			'local'      => 'vfs://default'.$files_dir.'/x.txt',
			'file_url'   => 'vfs://default'.$files_dir.'/x.txt',
			'php_filter' => 'vfs://default/resource='.$files_dir.'/x.txt',
			'mount_opts' => 'vfs://default'.$files_dir.'/x.txt',
			'sqlfs'      => 'vfs://default/home/someone/x.txt',
			'entry_copy' => 'vfs://default/apps/addressbook/1/x.txt',
			'vfs'        => 'vfs://default/home/someone/x.txt',
		], $this->validate([
			self::pending('local', $files_dir.'/x.txt'),
			self::pending('file_url', 'file://'.$files_dir.'/x.txt'),
			self::pending('php_filter', 'php://filter/resource='.$files_dir.'/x.txt'),
			self::pending('mount_opts', 'filesystem://default'.$files_dir.'/x.txt?user=0&mode=0777'),
			self::pending('sqlfs', 'sqlfs://root@default/home/someone/x.txt'),
			self::pending('entry_copy', 'links://default/apps/addressbook/1/x.txt'),
			self::pending('vfs', 'vfs://default/home/someone/x.txt'),
		]));
	}

	public function testPathAsIdIsReadThroughTheVfs()
	{
		$this->assertSame(['string' => 'vfs://default/etc/passwd'],
			$this->validate([['app' => Api\Link::VFS_APPNAME, 'id' => '/etc/passwd']]));
		$this->assertSame(['string' => 'vfs://default/home/someone/x.txt'],
			$this->validate([['app' => Api\Link::VFS_APPNAME, 'id' => 'vfs://default/home/someone/x.txt']]));
	}

	/**
	 * Vfs::resolve_url() appends a query to the URL of the mount (eg. mount options of filesystem://)
	 */
	public function testQueryAndFragmentAreDropped()
	{
		$this->assertSame([
			'path'   => 'vfs://default/mnt/x.txt',
			'vfs'    => 'vfs://default/mnt/x.txt',
			'string' => 'vfs://default/mnt/x.txt',
		], $this->validate([
			self::pending('path', '/mnt/x.txt?user=0&mode=0777#y'),
			self::pending('vfs', 'vfs://default/mnt/x.txt?user=0&mode=0777'),
			['app' => Api\Link::VFS_APPNAME, 'id' => '/mnt/x.txt?user=0'],
		]));
	}

	public function testOtherLinksAreUnchanged()
	{
		$entry = ['app' => 'addressbook', 'id' => (string)$GLOBALS['egw_info']['user']['person_id']];
		$widget = new Link();
		$widget->id = 'link_to';
		$widget->type = 'link-to';
		$validated = [];
		@$widget->validate('', ['cont' => []], ['link_to' => ['to_app' => 'addressbook', 'to_id' => [$entry]]], $validated);
		$this->assertSame([$entry], array_values($validated['link_to']['to_id']));
	}
}
