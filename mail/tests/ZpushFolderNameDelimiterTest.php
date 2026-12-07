<?php
/**
 * EGroupware Mail: Test mail_zpush refuses a folder name containing a folder delimiter
 *
 * @link https://www.egroupware.org
 * @package mail
 * @subpackage test
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\mail;

require_once realpath(__DIR__.'/../../api/tests/LoggedInTest.php');

/**
 * A folder created or renamed from an ActiveSync device with the mail server's hierarchy
 * delimiter (or "/") in its name would become a subfolder below another folder, instead of a
 * folder of that name - mail_zpush::ChangeFolder() uses folderNameDelimiter() to refuse it.
 *
 * mail_zpush needs the z-push ActiveSync library and a mail account to construct a real
 * instance, so this calls the private static helper directly via Reflection.
 */
class ZpushFolderNameDelimiterTest extends \EGroupware\Api\LoggedInTest
{
	public function testFolderNameDelimiter()
	{
		$method = new \ReflectionMethod(\mail_zpush::class, 'folderNameDelimiter');
		$method->setAccessible(true);

		foreach ([
			'plain name' => ['Birgit Becker', '.', null],
			'server delimiter "."' => ['Birgit.Becker', '.', '.'],
			'"." is fine when the server uses "/"' => ['Birgit.Becker', '/', null],
			'"/" when the server uses "/"' => ['Birgit/Becker', '/', '/'],
			'"/" is refused whatever the server uses' => ['Birgit/Becker', '.', '/'],
			'no delimiter known' => ['Birgit.Becker', '', null],
		] as $case => [$name, $delimiter, $expected])
		{
			$this->assertSame($expected, $method->invoke(null, $name, $delimiter), $case);
		}
	}
}
