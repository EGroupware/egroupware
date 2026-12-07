<?php
/**
 * EGroupware filemanager: the upload action stores only temp files uploaded in this session
 *
 * @link https://www.egroupware.org
 * @package filemanager
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Filemanager;

use EGroupware\Api;
use EGroupware\Api\Etemplate\Widget\File;
use EGroupware\Api\LoggedInTest;
use EGroupware\Api\Vfs;

require_once realpath(__DIR__ . '/../../api/tests/LoggedInTest.php');

/**
 * filemanager_ui::ajax_action('upload') gets the temp names of the uploaded files from the client and copies them
 * into the target directory. Names not uploaded in this session (File::process_uploaded_file() registers each
 * upload) are left out.
 *
 * Fixtures: two files in temp_dir (one registered as uploaded, one not) and a directory in the test user's home,
 * all removed again. handle_upload_action() is called directly, the exec id check of ajax_action() is not part of this.
 */
class UploadActionRegistryTest extends LoggedInTest
{
	/** @var string[] temp files created */
	protected $files = [];
	/** @var string VFS directory the files are uploaded to */
	protected $dir;

	protected function setUp() : void
	{
		parent::setUp();
		$this->dir = '/home/'.$GLOBALS['egw_info']['user']['account_lid'].'/UploadActionRegistryTest-'.bin2hex(random_bytes(4));
		$this->assertTrue(Vfs::mkdir($this->dir), 'could not create the target directory');
	}

	protected function tearDown() : void
	{
		foreach($this->files as $path)
		{
			if (file_exists($path)) unlink($path);
		}
		if ($this->dir && Vfs::file_exists($this->dir))
		{
			Vfs::remove($this->dir);
		}
		parent::tearDown();
	}

	protected function tempFile(bool $uploaded) : string
	{
		$path = tempnam($GLOBALS['egw_info']['server']['temp_dir'], 'phpunit_upload_');
		file_put_contents($path, 'phpunit');
		$this->files[] = $path;
		if ($uploaded)
		{
			File::remember_upload(basename($path));
		}
		return basename($path);
	}

	public function testUploadStoresOnlyUploadedFiles()
	{
		$uploaded = $this->tempFile(true);
		$other = $this->tempFile(false);

		$arr = ['msg' => '', 'action' => 'upload', 'errs' => 0, 'dirs' => 0, 'files' => 0];
		$method = new \ReflectionMethod(\filemanager_ui::class, 'handle_upload_action');
		$method->setAccessible(true);
		$method->invokeArgs(null, ['upload', [
			$other    => ['name' => 'other.txt', 'type' => 'text/plain'],
			$uploaded => ['name' => 'uploaded.txt', 'type' => 'text/plain'],
		], $this->dir, null, &$arr]);

		$this->assertTrue(Vfs::file_exists($this->dir.'/uploaded.txt'), 'the file uploaded in this session must be stored');
		$this->assertFalse(Vfs::file_exists($this->dir.'/other.txt'), 'a file not uploaded in this session must not be stored');
		$this->assertSame(1, $arr['files']);
		$this->assertSame([$uploaded], array_keys($arr['uploaded']), 'only the stored file is reported back');
	}
}
