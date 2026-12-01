<?php
/**
 * EGroupware Api: a token revoked by someone else can only be re-activated by an admin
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

class TokenReactivateRevokedTest extends LoggedInTest
{
	protected $token;

	protected $had_admin;

	protected function setUp() : void
	{
		parent::setUp();
		$this->had_admin = $GLOBALS['egw_info']['user']['apps']['admin'] ?? null;

		$token_bo = new Token();
		$content = $token_bo->init() + ['new_token' => true];
		$content['account_id'] = $GLOBALS['egw_info']['user']['account_id'];
		$content['token_remark'] = 'phpunit reactivate test';
		$token_bo->save($content);
		$this->token = $token_bo->data;
	}

	protected function tearDown() : void
	{
		$GLOBALS['egw_info']['user']['apps']['admin'] = true;
		try
		{
			if (!empty($this->token['token_id']))
			{
				(new Token())->delete(['token_id' => $this->token['token_id']]);
			}
		}
		finally
		{
			$this->setAdmin($this->had_admin);
		}
		parent::tearDown();
	}

	protected function setAdmin($value) : void
	{
		if ($value === null)
		{
			unset($GLOBALS['egw_info']['user']['apps']['admin']);
		}
		else
		{
			$GLOBALS['egw_info']['user']['apps']['admin'] = $value;
		}
	}

	/**
	 * Revoke the test token as if done by the given account
	 */
	protected function revokeAs(int $account_id) : void
	{
		$GLOBALS['egw']->db->update(Token::TABLE, [
			'token_revoked'    => time(),
			'token_revoked_by' => $account_id,
		], ['token_id' => $this->token['token_id']], __LINE__, __FILE__, Token::APP);
	}

	protected function isRevoked() : bool
	{
		return (bool)$GLOBALS['egw']->db->select(Token::TABLE, 'token_revoked',
			['token_id' => $this->token['token_id']], __LINE__, __FILE__, false, '', Token::APP)->fetchColumn();
	}

	public function testUserCannotReactivateTokenRevokedBySomeoneElse()
	{
		$this->revokeAs(999999);
		$this->setAdmin(null);

		try
		{
			Token::revoke($this->token['token_id'], false);
			$this->fail('a non-admin re-activated a token an admin revoked');
		}
		catch (Api\Exception\NoPermission\Admin $e)
		{
			// expected
		}
		$this->assertTrue($this->isRevoked(), 'the token must stay revoked');
	}

	public function testUserCanReactivateTokenTheyRevokedThemselves()
	{
		$this->revokeAs($GLOBALS['egw_info']['user']['account_id']);
		$this->setAdmin(null);

		Token::revoke($this->token['token_id'], false);

		$this->assertFalse($this->isRevoked());
	}

	public function testAdminCanReactivateTokenRevokedBySomeoneElse()
	{
		$this->revokeAs(999999);
		$this->setAdmin(true);

		Token::revoke($this->token['token_id'], false);

		$this->assertFalse($this->isRevoked());
	}
}
