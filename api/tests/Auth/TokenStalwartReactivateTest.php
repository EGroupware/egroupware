<?php
/**
 * EGroupware Api: Test that a Stalwart app-password row can never be reactivated once revoked
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage test
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Auth;

require_once __DIR__ . '/../LoggedInTest.php';

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;

/**
 * Stalwart's own AppPassword/set destroy is permanent - there is no "reactivate" operation on its
 * side, so Token::revoke($id, false) must refuse outright for a row whose token_hash is the
 * Stalwart sentinel (Token::STALWART_PREFIX), the same way Admin\Token's own "activate" nextmatch
 * action is disabled for these rows (see admin/src/Token.php's 'stalwart' CSS class).
 *
 * Fully network-free: the row is created and marked revoked directly via plain save() calls
 * (same established pattern as TokenSessionLimitsTest) with NEITHER 'new_token' nor
 * 'new_stalwart_token' set on the rewriting calls, so none of them ever reach Token::revoke()'s
 * own Stalwart-calling branch - only the reactivate-refusal guard itself (checked before any
 * Stalwart call) is under test here.
 */
class TokenStalwartReactivateTest extends LoggedInTest
{
	public function testReactivatingAStalwartRowThrows()
	{
		$account_id = $GLOBALS['egw_info']['user']['account_id'];

		$token_bo = new Token();
		$content = $token_bo->init() + ['new_token' => true];
		$content['account_id'] = $account_id;
		$content['token_remark'] = 'phpunit stalwart-reactivate test';
		$token_bo->save($content);
		$token_id = $token_bo->data['token_id'];

		try
		{
			// rewrite directly to "an already-revoked Stalwart row" - bypasses revoke()'s own
			// Stalwart-call branch entirely, since neither flag is set on this plain save()
			$token_bo->save([
				'token_hash' => Token::STALWART_PREFIX.'fake-app-password-id',
				'token_revoked' => $token_bo->now,
				'token_revoked_by' => $account_id,
			]);

			$this->expectException(Api\Exception::class);
			$this->expectExceptionMessage('cannot be reactivated');
			Token::revoke($token_id, false);
		}
		finally
		{
			// hard-delete the test row directly - Token::revoke() would try (and in this test
			// environment, likely fail) calling Stalwart again for this already-Stalwart-sentinel row
			(new Api\Storage\Base(Token::APP, Token::TABLE))->delete(['token_id' => $token_id]);
		}
	}
}
