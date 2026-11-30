<?php
/**
 * EGroupware Filemanager: regression test for Jobs requiring admin rights
 *
 * @link https://www.egroupware.org
 * @package filemanager
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Filemanager;

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;

require_once realpath(__DIR__ . '/../../api/tests/LoggedInTest.php');

/**
 * Jobs::__construct() must enforce admin rights itself, the same way its sibling
 * filemanager_admin does.
 */
class JobsAdminAccessTest extends LoggedInTest
{
	public function testConstructorRejectsNonAdmin()
	{
		$this->assertArrayNotHasKey('admin', $GLOBALS['egw_info']['user']['apps'],
			'This test requires a non-admin session to be meaningful');

		$this->expectException(Api\Exception\NoPermission\Admin::class);
		new Jobs();
	}

	public function testConstructorAllowsAdmin()
	{
		$this->asAdmin(function()
		{
			new Jobs();
		});
		$this->addToAssertionCount(1);
	}
}
