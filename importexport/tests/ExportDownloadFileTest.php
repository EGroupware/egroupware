<?php
/**
 * EGroupware importexport: the export download serves only files exported in this session
 *
 * @link https://www.egroupware.org
 * @package importexport
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Importexport;

use EGroupware\Api;

require_once realpath(__DIR__.'/../../api/tests/LoggedInTest.php');

/**
 * importexport_export_ui::download() takes the file name from the URL. It must only serve (and then delete) a file the
 * export wrote for this session - which records it in the session - never any other file in temp_dir.
 */
class ExportDownloadFileTest extends Api\LoggedInTest
{
	/** @var string[] files created by the test */
	protected $files = [];

	protected function tearDown() : void
	{
		foreach($this->files as $path)
		{
			if (file_exists($path)) unlink($path);
			Api\Cache::unsetSession('importexport', $path);
		}
		parent::tearDown();
	}

	protected function tempFile(string $prefix) : string
	{
		$path = tempnam($GLOBALS['egw_info']['server']['temp_dir'], $prefix);
		file_put_contents($path, 'phpunit');
		return $this->files[] = $path;
	}

	public function testFileExportedInThisSessionIsServed()
	{
		$path = $this->tempFile('export');
		// what the export does for the file it writes
		Api\Cache::setSession('importexport', $path, 'utf-8');

		$this->assertSame($path, \importexport_export_ui::export_file(basename($path)));
	}

	public function testOtherFileInTempDirIsNotServed()
	{
		$path = $this->tempFile('phpunit_other_');

		$this->assertNull(\importexport_export_ui::export_file(basename($path)),
			'a file in temp_dir not exported in this session must not be downloadable');
	}

	public function testPathTraversalAndMissingFileAreNotServed()
	{
		$this->assertNull(\importexport_export_ui::export_file('../'.basename(__FILE__)));
		$this->assertNull(\importexport_export_ui::export_file(''));

		$path = $this->tempFile('export');
		Api\Cache::setSession('importexport', $path, 'utf-8');
		unlink($path);
		$this->assertNull(\importexport_export_ui::export_file(basename($path)), 'a removed export is not served');
	}
}
