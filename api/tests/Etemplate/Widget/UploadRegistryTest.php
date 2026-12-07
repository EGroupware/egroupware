<?php
/**
 * EGroupware Api: File::remember_upload() / was_uploaded() keep the uploads of a session
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage etemplate
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Etemplate\Widget;

require_once __DIR__.'/../../LoggedInTest.php';

use EGroupware\Api\LoggedInTest;

/**
 * Endpoints taking a temp name from the client accept only names File::process_uploaded_file() registered for the
 * same session. Files uploaded at the same time are registered by concurrent requests, so each must be kept on its
 * own (a list in the session lost all but the last one), and one session must not see another's uploads.
 *
 * No files are created: the registry only stores names.
 */
class UploadRegistryTest extends LoggedInTest
{
	protected $origSessionid;

	protected function setUp() : void
	{
		parent::setUp();
		$this->origSessionid = $GLOBALS['egw']->session->sessionid;
	}

	protected function tearDown() : void
	{
		$GLOBALS['egw']->session->sessionid = $this->origSessionid;
		parent::tearDown();
	}

	protected static function uniqueName(string $what) : string
	{
		return 'phpunit_registry_'.$what.'_'.bin2hex(random_bytes(6));
	}

	public function testEveryUploadIsKept()
	{
		$names = [self::uniqueName('a'), self::uniqueName('b'), self::uniqueName('c')];
		foreach($names as $name)
		{
			File::remember_upload($name);
		}
		foreach($names as $name)
		{
			$this->assertTrue(File::was_uploaded($name), "upload $name must be known");
		}
		$this->assertTrue(File::was_uploaded('../../'.$names[0]), 'the name is compared without any directory');
		$this->assertFalse(File::was_uploaded(self::uniqueName('other')), 'a name never uploaded is not known');
	}

	public function testUploadsAreKeptPerSession()
	{
		File::remember_upload($name = self::uniqueName('session'));

		$GLOBALS['egw']->session->sessionid = 'phpunit-other-session-'.bin2hex(random_bytes(6));
		$this->assertFalse(File::was_uploaded($name), 'another session must not see the upload');

		$GLOBALS['egw']->session->sessionid = '';
		$this->assertFalse(File::was_uploaded($name), 'without a session nothing counts as uploaded');
		File::remember_upload($sessionless = self::uniqueName('sessionless'));
		$this->assertFalse(File::was_uploaded($sessionless));

		$GLOBALS['egw']->session->sessionid = $this->origSessionid;
		$this->assertTrue(File::was_uploaded($name), 'the own session still sees it');
	}
}
