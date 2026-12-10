<?php
/**
 * EGroupware Api: Test Mail\Smtp\Stalwart::pickLocale()
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api\Mail\Smtp\Stalwart;
use PHPUnit\Framework\TestCase;

/**
 * Found with ticket #129471: language "en" and country "DE" gave the locale "en-DE", which Stalwart rejects (it only
 * knows a fixed set of tags like "en-US", "de-DE"), so every save of a user needed a failing request plus a retry.
 */
class StalwartPickLocaleTest extends TestCase
{
	public function testLanguageAndCountryAreCombined()
	{
		$this->assertSame('en-US', Stalwart::pickLocale('en', 'US', null));
		$this->assertSame('de-AT', Stalwart::pickLocale('de', 'AT', 'de-DE'));
		$this->assertSame('de-DE', Stalwart::pickLocale('de', 'DE', null));
	}

	public function testCountryOfLanguageWinsOverCommonCountry()
	{
		$this->assertSame('pt-BR', Stalwart::pickLocale('pt-br', 'PT', null));
	}

	public function testRejectedCombinationFallsBackToCurrentLocaleOfSameLanguage()
	{
		$this->assertSame('en-US', Stalwart::pickLocale('en', 'DE', 'en-US', ['en-DE']));
	}

	public function testRejectedCombinationIgnoresCurrentLocaleOfOtherLanguage()
	{
		// current is German, user changed to English: language's own country is tried next
		$this->assertSame('en-US', Stalwart::pickLocale('en', 'DE', 'de-DE', ['en-DE']));
		// everything rejected: keep what the account has
		$this->assertSame('de-DE', Stalwart::pickLocale('en', 'DE', 'de-DE', ['en-DE', 'en-US']));
	}

	public function testNothingLeftGivesCurrentOrEnUs()
	{
		$this->assertSame('de-AT', Stalwart::pickLocale('xx', 'YY', 'de-AT', ['xx-YY', 'xx-XX']));
		$this->assertSame('en-US', Stalwart::pickLocale('xx', 'YY', null, ['xx-YY', 'xx-XX']));
	}

	public function testMissingCountryUsesLanguage()
	{
		$this->assertSame('fr-FR', Stalwart::pickLocale('fr', null, null));
	}
}
