<?php
/**
 * EGroupware Api: Test Mail\Account::globalStalwartAccountId() - the gate for the Stalwart
 * app-password feature (Admin/Preferences > Application passwords > "Stalwart direct access")
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api\Mail\Account;
use EGroupware\Api\Mail\Imap;

require_once realpath(__DIR__.'/../LoggedInTest.php');

/**
 * globalStalwartAccountId() is a thin wrapper around the exact same is_a()-against-acc_imap_type
 * idiom already duplicated in mail_hooks::csp_connect_src() and admin_mail::folder()/save() - no
 * dependency injection point exists to mock Account::search() itself (a real static DB query), so
 * this test runs against the test container's own DB and cross-checks the method's result against
 * an independent recomputation of the same logic, rather than hardcoding this environment's own
 * fixture account ids (which differ between environments - see feedback_docker_container_test_db_differs).
 */
class AccountGlobalStalwartTest extends \EGroupware\Api\LoggedInTest
{
	public function testAgreesWithAnIndependentRecomputation()
	{
		$expected = null;
		foreach (Account::search(0, 'params') as $acc_id => $params)
		{
			if (is_a($params['acc_imap_type'] ?? '', Imap\Stalwart::class, true))
			{
				$expected = (int)$acc_id;
				break;
			}
		}

		$this->assertSame($expected, Account::globalStalwartAccountId());
	}

	public function testReturnsNullOrAnInt()
	{
		$result = Account::globalStalwartAccountId();

		$this->assertTrue($result === null || is_int($result));
	}
}
