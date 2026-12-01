<?php
/**
 * EGroupware Api: Test Mail\Smtp\Stalwart::stalwartSecret(), the conversion of EGroupware password hashes to secrets Stalwart verifies
 *
 * The formats were tested against Stalwart 1.2.1 on 2026-12-01 (temporary account, login with the known password).
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api\Mail\Smtp\Stalwart;
use PHPUnit\Framework\TestCase;

class StalwartSecretTest extends TestCase
{
	public function testSupportedFormatsAreKept() : void
	{
		foreach (['{crypt}$2y$10$abcdefghijklmnopqrstuu', '{CRYPT}$6$salt$hash', '$2y$10$abcdefghijklmnopqrstuu',
			'{md5}ZZ/mU7TLoE1pGv6e9WBHEw==', '{MD5}ZZ/mU7TLoE1pGv6e9WBHEw==', '{sha}qUqP5cyxm6YcTAhz05Hph5gvu9M=',
			'{ssha}c2FsdHNhbHRzYWx0c2FsdHNhbHQ=', '{sha256}abc=', '{ssha256}abc=', '{sha512}abc=', '{SSHA512}abc='] as $hash)
		{
			$this->assertSame($hash, Stalwart::stalwartSecret($hash), $hash);
		}
	}

	public function testBareMd5IsConvertedToBase64WithPrefix() : void
	{
		$this->assertSame('{md5}'.base64_encode(md5('Test-pw-1', true)), Stalwart::stalwartSecret(md5('Test-pw-1')));
		$this->assertSame('{md5}'.base64_encode(md5('Test-pw-1', true)), Stalwart::stalwartSecret(strtoupper(md5('Test-pw-1'))));
	}

	public function testUnsupportedFormatsGiveNull() : void
	{
		foreach (['', null, '{plain}secret', '{PLAIN}secret', '{smd5}abc=', '{md5}'.md5('x'), 'plaintext', '{unknown}abc'] as $hash)
		{
			$this->assertNull(Stalwart::stalwartSecret($hash), (string)$hash);
		}
	}
}
