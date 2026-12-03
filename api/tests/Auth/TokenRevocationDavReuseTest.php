<?php
/**
 * EGroupware Api: a revoked application-password token must stop working right away,
 * including over WebDAV/CalDAV/CardDAV
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage test
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Auth;

require_once __DIR__.'/../CalDAVTest.php';
require_once __DIR__.'/../LoggedInTest.php';

use EGroupware\Api\CalDAVTest;
use EGroupware\Api\LoggedInTest;
use GuzzleHttp\RequestOptions;

/**
 * Revoking a token must take effect on the very next request made with it.
 */
class TokenRevocationDavReuseTest extends CalDAVTest
{
	public static function setUpBeforeClass() : void
	{
		parent::setUpBeforeClass();
		LoggedInTest::load_egw($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD'], $GLOBALS['EGW_DOMAIN']);
	}

	public static function tearDownAfterClass() : void
	{
		parent::tearDownAfterClass();
		LoggedInTest::tearDownAfterClass();
	}

	public function testRevokedTokenStopsWorkingOnNextRequest()
	{
		$account_id = $GLOBALS['egw_info']['user']['account_id'];
		$user = $this->organizerLid();

		$token_bo = new Token();
		$content = $token_bo->init() + ['new_token' => true];
		$content['account_id'] = $account_id;
		$content['token_remark'] = 'phpunit DAV-revocation-reuse test';
		$token_bo->save($content);
		$token = $token_bo->data;
		$this->assertNotEmpty($token['token'], 'Token::save() did not generate a token string');

		$client = $this->getClient([RequestOptions::AUTH => [$user, $token['token']]]);
		$url = $this->url('/principals/users/'.$user.'/');

		try
		{
			for ($i = 1; $i <= 2; $i++)
			{
				$response = $client->request('PROPFIND', $url, [RequestOptions::HEADERS => ['Depth' => '0']]);
				$this->assertHttpStatus(207, $response, "request #$i with a still-valid token");
			}

			Token::revoke($token['token_id']);

			$response = $client->request('PROPFIND', $url, [RequestOptions::HEADERS => ['Depth' => '0']]);
			$this->assertHttpStatus(401, $response, 'a revoked token must not keep working');
		}
		finally
		{
			Token::revoke($token['token_id']);
		}
	}

	public function testDeletedTokenReturns401()
	{
		$account_id = $GLOBALS['egw_info']['user']['account_id'];
		$user = $this->organizerLid();

		$token_bo = new Token();
		$content = $token_bo->init() + ['new_token' => true];
		$content['account_id'] = $account_id;
		$content['token_remark'] = 'phpunit DAV-deleted-token test';
		$token_bo->save($content);
		$token = $token_bo->data;

		$client = $this->getClient([RequestOptions::AUTH => [$user, $token['token']]]);
		$url = $this->url('/principals/users/'.$user.'/');

		$response = $client->request('PROPFIND', $url, [RequestOptions::HEADERS => ['Depth' => '0']]);
		$this->assertHttpStatus(207, $response, 'warming the session with a still-valid token');

		$token_bo->delete(['token_id' => $token['token_id']]);

		$response = $client->request('PROPFIND', $url, [RequestOptions::HEADERS => ['Depth' => '0']]);
		$this->assertHttpStatus(401, $response, 'a deleted token must not keep working');
	}

	public function testRegeneratedTokenSecretStopsOldSecretFromWorking()
	{
		$account_id = $GLOBALS['egw_info']['user']['account_id'];
		$user = $this->organizerLid();

		$token_bo = new Token();
		$content = $token_bo->init() + ['new_token' => true];
		$content['account_id'] = $account_id;
		$content['token_remark'] = 'phpunit DAV-regenerated-secret test';
		$token_bo->save($content);
		$token = $token_bo->data;
		$url = $this->url('/principals/users/'.$user.'/');

		$old_client = $this->getClient([RequestOptions::AUTH => [$user, $token['token']]]);
		$response = $old_client->request('PROPFIND', $url, [RequestOptions::HEADERS => ['Depth' => '0']]);
		$this->assertHttpStatus(207, $response, 'warming the session with the original secret');

		try
		{
			$token_bo->save(['new_token' => true]);
			$new_token = $token_bo->data;
			$this->assertNotSame($token['token'], $new_token['token'],
				'regenerating the token did not produce a new secret');

			$response = $old_client->request('PROPFIND', $url, [RequestOptions::HEADERS => ['Depth' => '0']]);
			$this->assertHttpStatus(401, $response, 'a regenerated token must stop the old secret from working');

			$new_client = $this->getClient([RequestOptions::AUTH => [$user, $new_token['token']]]);
			$response = $new_client->request('PROPFIND', $url, [RequestOptions::HEADERS => ['Depth' => '0']]);
			$this->assertHttpStatus(207, $response, 'the regenerated secret must work');
		}
		finally
		{
			Token::revoke($token['token_id']);
		}
	}
}
