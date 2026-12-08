<?php
/**
 * EGroupware Api: Test Mail\Smtp\Stalwart::plainAddresses()
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api\Mail\Smtp\Stalwart;
use PHPUnit\Framework\TestCase;

/**
 * Found at kurve-org.de (2026-12-08): aliases stored as "jsa gruppe <jsa@kurve-org.de>" were looked up with the
 * domain "kurve-org.de>" and skipped, so the alias never reached Stalwart.
 */
class StalwartPlainAddressesTest extends TestCase
{
	private function plain(array $addresses) : array
	{
		return (new ReflectionMethod(Stalwart::class, 'plainAddresses'))->invoke(null, $addresses);
	}

	public function testDisplayNameAndAngleBracketsAreRemoved()
	{
		$this->assertSame(['jsa@kurve-org.de'], $this->plain(['jsa gruppe <jsa@kurve-org.de>']));
	}

	public function testPlainAddressesStayAndDuplicatesAndEmptyEntriesGoAway()
	{
		$this->assertSame(['a@x.de', 'b@x.de'], $this->plain(['a@x.de', ' ', 'B <b@x.de>', 'b@x.de', '']));
	}
}
