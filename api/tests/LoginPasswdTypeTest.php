<?php
/**
 * EGroupware Api: login.php must not let the client choose the password comparison type
 *
 * @link http://www.egroupware.org
 * @package api
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Tests;

require_once __DIR__.'/LoggedInTest.php';

use EGroupware\Api\LoggedInTest;
use GuzzleHttp\Client;
use GuzzleHttp\RequestOptions;
use GuzzleHttp\Cookie\CookieJar;

/**
 * The login form itself always submits passwd_type=text - any other value posted to login.php
 * must be ignored, not passed on to the auth backend.
 */
class LoginPasswdTypeTest extends LoggedInTest
{
	/**
	 * @var int[] accounts created by this test, removed again in tearDown
	 */
	protected $accounts = [];

	protected function tearDown() : void
	{
		foreach ($this->accounts as $account_id)
		{
			$GLOBALS['egw']->accounts->delete($account_id);
		}
		$this->accounts = [];
		parent::tearDown();
	}

	private function egwUrl() : string
	{
		$egw_url = getenv('EGW_URL') ?: ($_ENV['EGW_URL'] ?? null) ?: ($GLOBALS['EGW_URL'] ?? null) ?:
			'http://localhost/egroupware';
		return rtrim($egw_url, '/');
	}

	/**
	 * Create a normal, Default-group member account with a known password, able to actually log
	 * in over HTTP - returns [login, password, stored value]
	 *
	 * @return array{0: string, 1: string, 2: string}
	 */
	private function createAccount() : array
	{
		$lid = 'pwdtype'.uniqid();
		$password = 'correct-horse-'.uniqid();
		$default_group = $GLOBALS['egw']->accounts->name2id('Default', 'account_lid', 'g');
		$data = [
			'account_lid' => $lid,
			'account_type' => 'u',
			'account_firstname' => 'Test',
			'account_lastname' => 'Passwd type',
			'account_email' => $lid.'@example.invalid',
			'account_status' => 'A',
			'account_passwd' => $password,
			'account_primary_group' => $default_group,
			'account_expires' => -1,	// -1 = never expires; unset/0 reads as already expired
		];
		$account_id = $GLOBALS['egw']->accounts->save($data);
		$this->assertNotEmpty($account_id, 'could not create account '.$lid);
		$this->accounts[] = $account_id;

		$row = $GLOBALS['egw']->db->select('egw_accounts', 'account_pwd', ['account_lid' => $lid], __LINE__, __FILE__)->fetch();
		$this->assertNotEmpty($row['account_pwd'] ?? null, 'account was stored without a stored value');

		return [$lid, $password, (string)$row['account_pwd']];
	}

	/**
	 * A failed login still gets HTTP 401 and a (session-less) sessionid cookie, so success must be
	 * judged by the response actually reaching the logged-in app, not by cookie presence alone -
	 * same criterion LogoutRedirectXssTest::httpLogin() uses
	 */
	private function postLogin(string $login, string $passwd, ?string $passwd_type) : bool
	{
		$jar = new CookieJar();
		$client = new Client([
			RequestOptions::HTTP_ERRORS => false,
			RequestOptions::ALLOW_REDIRECTS => true,
			RequestOptions::CONNECT_TIMEOUT => 5,
			RequestOptions::TIMEOUT => 10,
			RequestOptions::COOKIES => $jar,
		]);
		$form = ['login' => $login, 'passwd' => $passwd, 'submitit' => 'Login'];
		if (isset($passwd_type))
		{
			$form['passwd_type'] = $passwd_type;
		}
		$response = $client->post($this->egwUrl().'/login.php', [
			RequestOptions::FORM_PARAMS => $form,
		]);
		$body = (string)$response->getBody();
		return $response->getStatusCode() === 200 && !str_contains($body, 'name="passwd"') &&
			!str_contains($body, '[Login]');
	}

	/**
	 * A non-text passwd_type posted by the client must be ignored, not passed on to the auth
	 * backend - login.php must use its own fixed type
	 */
	public function testNonTextPasswdTypeIsIgnored()
	{
		[$lid, , $stored] = $this->createAccount();

		$logged_in = $this->postLogin($lid, $stored, 'crypted');
		$this->assertFalse($logged_in, 'a non-text passwd_type was not ignored');
	}

	/**
	 * Same kind of account, real password, no passwd_type override: must still log in - proves the
	 * fix didn't break ordinary login
	 */
	public function testRealPasswordStillLogsIn()
	{
		[$lid, $password] = $this->createAccount();

		$logged_in = $this->postLogin($lid, $password, 'text');
		$this->assertTrue($logged_in, 'the real password, sent as passwd_type=text, failed to log in');
	}
}
