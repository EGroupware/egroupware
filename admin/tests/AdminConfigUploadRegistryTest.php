<?php

/**
 * admin_config::ajax_upload_anon_images() stores only temp files uploaded in this session
 *
 * @link https://www.egroupware.org
 * @package admin
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

// test base providing common stuff
require_once __DIR__.'/CommandBase.php';

use EGroupware\Api;
use EGroupware\Api\Etemplate\Widget\File;

/**
 * The site configuration's login images are uploaded with a file widget; ajax_upload_anon_images() then gets the
 * temp name from the client and moves that file into files_dir/anon-images. A name not uploaded in this session
 * (File::process_uploaded_file() registers each upload) is not moved.
 *
 * Fixtures: two files in temp_dir, one registered as uploaded in the admin session, and the image it becomes in
 * anon-images, all removed again.
 */
class AdminConfigUploadRegistryTest extends CommandBase
{
	/** @var string[] files created */
	protected $files = [];

	protected function tearDown() : void
	{
		foreach($this->files as $path)
		{
			if (file_exists($path)) unlink($path);
		}
		Api\Json\Response::get()->initResponseArray();
		parent::tearDown();
	}

	public function testOnlyUploadedFileIsMovedToAnonImages()
	{
		$this->asAdmin(function()
		{
			$temp_dir = $GLOBALS['egw_info']['server']['temp_dir'];
			$anon_images = $GLOBALS['egw_info']['server']['files_dir'].'/anon-images';

			foreach(['other' => false, 'uploaded' => true] as $what => $uploaded)
			{
				$this->files[] = $tmp = tempnam($temp_dir, 'phpunit_upload_');
				file_put_contents($tmp, 'phpunit');
				if ($uploaded)
				{
					File::remember_upload(basename($tmp));
				}
				$this->files[] = $destination = $anon_images.'/AdminConfigUploadRegistryTest-'.$what.'-'.bin2hex(random_bytes(4)).'.png';

				Api\Json\Response::get()->initResponseArray();
				(new \admin_config())->ajax_upload_anon_images([basename($tmp) => ['name' => basename($destination), 'type' => 'image/png']], []);
				Api\Json\Response::get()->initResponseArray();

				if ($uploaded)
				{
					$this->assertFileExists($destination, 'the file uploaded in this session must be stored');
					$this->assertFileDoesNotExist($tmp);
				}
				else
				{
					$this->assertFileDoesNotExist($destination, 'a file not uploaded in this session must not be stored');
					$this->assertFileExists($tmp, 'a file not uploaded in this session must stay where it is');
				}
			}
		});
	}
}
