<?php
/**
 * EGroupware Api: Test Mail\Hooks reporting what the mail server refused, and being off under PHPUnit
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Mail;

use PHPUnit\Framework\TestCase;

/**
 * The plugin hooks must not abort saving an account, so they only collect the exceptions of eg. Smtp\Stalwart,
 * for the admin group dialog to show them via Hooks::errors().
 *
 * Setup: the collected messages and Smtp\Stalwart::$warnings are set directly, no mail account or server is involved.
 * Pass: errors() returns both, without duplicates, and returns nothing on the next call.
 */
class HooksTest extends TestCase
{
	protected function tearDown() : void
	{
		Hooks::errors();
	}

	public function testErrorsReturnsAndClearsFailedHooksAndStalwartWarnings() : void
	{
		(fn() => self::$errors = ['Could not create group', 'Could not create group'])->bindTo(null, Hooks::class)();
		Smtp\Stalwart::$warnings = ['Alias skipped.'];

		$this->assertSame(['Could not create group', 'Alias skipped.'], Hooks::errors());
		$this->assertSame([], Hooks::errors());
		$this->assertSame([], Smtp\Stalwart::$warnings);
	}

	/**
	 * doc/phpunit_bootstrap.php switches the plugin hooks off, so tests adding users or groups never reach a real mail server.
	 *
	 * Pass: the switch is on, and a hook returns before it searches the mail accounts -
	 * there is no EGroupware environment / database in this test, so reaching Account::search() would fail.
	 */
	public function testPluginHooksAreSkippedUnderPhpunit() : void
	{
		$this->assertTrue(Hooks::$skipPluginHooks, 'doc/phpunit_bootstrap.php must set Mail\Hooks::$skipPluginHooks');

		Hooks::updategroup(['account_id' => -1, 'account_lid' => 'test']);
		$this->assertSame([], Hooks::errors());
	}
}
