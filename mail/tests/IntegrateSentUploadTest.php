<?php
/**
 * EGroupware Mail: saving a sent mail to an app takes only temp files uploaded in this session
 *
 * @link https://www.egroupware.org
 * @package mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api;
use EGroupware\Api\Etemplate\Widget\File;
use EGroupware\Mail\Compose;

require_once realpath(__DIR__.'/../../api/tests/LoggedInTest.php');

/**
 * Compose::ajax_integrateSent() gets the attachments of the sent mail from the client. An attachment given as
 * temp name (a classic upload never sent to the JMAP server) is only taken, if File::process_uploaded_file()
 * registered it in this session.
 *
 * Fixtures: two files in temp_dir (one registered as uploaded, one not), removed again. resolveJmapAttachmentsToFiles()
 * is called directly, on a Compose created without its constructor (the temp-name branch needs no mail account).
 */
class IntegrateSentUploadTest extends Api\LoggedInTest
{
	/** @var string[] temp files created */
	protected $files = [];

	protected function tearDown() : void
	{
		foreach($this->files as $path)
		{
			if (file_exists($path)) unlink($path);
		}
		parent::tearDown();
	}

	protected function tempFile(bool $uploaded) : string
	{
		$this->files[] = $path = tempnam($GLOBALS['egw_info']['server']['temp_dir'], 'phpunit_sent_');
		if ($uploaded)
		{
			File::remember_upload($path);
		}
		return basename($path);
	}

	public function testOnlyUploadedTempFilesAreTaken()
	{
		$uploaded = $this->tempFile(true);
		$other = $this->tempFile(false);

		$compose = (new \ReflectionClass(Compose::class))->newInstanceWithoutConstructor();
		$method = new \ReflectionMethod(Compose::class, 'resolveJmapAttachmentsToFiles');
		$method->setAccessible(true);
		$resolved = @$method->invoke($compose, [
			['tmp_name' => $other, 'name' => 'other.txt', 'type' => 'text/plain'],
			['tmp_name' => $uploaded, 'name' => 'uploaded.txt', 'type' => 'text/plain'],
		], 0);

		$this->assertSame([$GLOBALS['egw_info']['server']['temp_dir'].'/'.$uploaded], array_column($resolved, 'file'),
			'only the file uploaded in this session is taken');
	}
}
