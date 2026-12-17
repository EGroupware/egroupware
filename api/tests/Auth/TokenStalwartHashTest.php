<?php
/**
 * EGroupware Api: Test Auth\Token::isStalwartHash()/stalwartId() - the token_hash sentinel
 * encoding used for a Stalwart app-password row instead of a schema change (ralf's explicit
 * direction: "do NOT extend the schema, write it into the hash: as stalwart:<ID>")
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage auth
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api\Auth\Token;
use PHPUnit\Framework\TestCase;

class TokenStalwartHashTest extends TestCase
{
	public function testIsStalwartHashRecognisesTheSentinel()
	{
		$this->assertTrue(Token::isStalwartHash(Token::STALWART_PREFIX.'abc123'));
		$this->assertTrue(Token::isStalwartHash('stalwart:'));
	}

	public function testIsStalwartHashRejectsARealPasswordHash()
	{
		$this->assertFalse(Token::isStalwartHash(password_hash('whatever', PASSWORD_DEFAULT)));
		$this->assertFalse(Token::isStalwartHash(''));
		$this->assertFalse(Token::isStalwartHash(null));
	}

	public function testStalwartIdExtractsTheIdAfterThePrefix()
	{
		$this->assertSame('abc123', Token::stalwartId(Token::STALWART_PREFIX.'abc123'));
		$this->assertSame('', Token::stalwartId(Token::STALWART_PREFIX));
	}

	public function testStalwartIdReturnsNullForANonStalwartHash()
	{
		$this->assertNull(Token::stalwartId(password_hash('whatever', PASSWORD_DEFAULT)));
		$this->assertNull(Token::stalwartId(null));
	}

	/**
	 * Stalwart's own secret format ("app_...") must never be mistakeable for an EGroupware token
	 * by authenticate()'s TOKEN_REGEXP - the structural reason no extra guard is needed there
	 * (see Token::authenticate()'s own docblock reasoning, and the design decision in the Stalwart
	 * app-password feature's plan).
	 */
	public function testStalwartSecretFormatNeverMatchesTheTokenRegexp()
	{
		$this->assertFalse(Token::isToken('app_SomeRandomSecretValue123'));
	}

	/**
	 * password_verify() against our sentinel string must never succeed, and must never throw -
	 * the safety net behind "a Stalwart row can never authenticate as an EGroupware token" even
	 * if TOKEN_REGEXP somehow matched.
	 */
	public function testPasswordVerifyAgainstTheSentinelNeverSucceedsOrThrows()
	{
		$hash = Token::STALWART_PREFIX.'abc123';
		$this->assertFalse(@password_verify('anything', $hash));
	}
}
