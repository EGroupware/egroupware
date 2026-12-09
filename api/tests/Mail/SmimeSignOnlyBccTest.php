<?php
/**
 * EGroupware Api: Bcc of a sign-only S/MIME message sent via JMAP compose
 *
 * @link http://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License Version 2+
 */

namespace EGroupware\Api\Mail;

require_once realpath(__DIR__.'/../LoggedInTest.php');

use EGroupware\Api;

/**
 * Regression test: a sign-only S/MIME message with a Bcc recipient,
 * sent from JMAP compose, was never delivered to the Bcc recipient,
 * and the Sent copy had no Bcc either.
 *
 * For TYPE_SIGN, Jmap\Imap::smimeEncryptEmailProperties() returns the whole raw message,
 * which the client stores via Email/import and submits without an explicit envelope -
 * so the Bcc header of that raw message is the only place the Bcc recipients survive.
 *
 * Same fixture approach as SmimeResolveMessageTest: the S/MIME credential for acc_id=1
 * is scoped to the test user's own account_id, the sender's certificate lives on a
 * throw-away contact, both are removed again in tearDown().
 */
class SmimeSignOnlyBccTest extends Api\LoggedInTest
{
	private const ACC_ID = 1;
	private const DN = [
		'countryName' => 'DE', 'stateOrProvinceName' => 'Berlin', 'localityName' => 'Berlin',
		'organizationName' => 'EGroupware', 'commonName' => 'PHPUnit SignOnlyBcc',
		'emailAddress' => 'phpunit-signonly-bcc@example.org',
	];
	private const PASSPHRASE = 'correct horse battery staple';

	private ?int $contactId = null;

	protected function setUp() : void
	{
		parent::setUp();
		Api\Cache::unsetSession('mail', 'smime_passphrase');
	}

	protected function tearDown() : void
	{
		Credentials::delete(self::ACC_ID, $GLOBALS['egw_info']['user']['account_id'], Credentials::SMIME);
		if ($this->contactId)
		{
			(new \addressbook_bo())->delete($this->contactId);
		}
		Api\Cache::unsetSession('mail', 'smime_passphrase');
		unset($_SESSION[Api\Session::EGW_APPSESSION_VAR]['mail']['smime_passphrase']);
		parent::tearDown();
	}

	public function testSignOnlyRawMessageKeepsBccRecipients()
	{
		$generated = (new Smime())->generate_certificate(self::DN, null, self::PASSPHRASE, 30);
		$p12 = Smime::build_pkcs12($generated['privkey'], $generated['cert'], self::PASSPHRASE, self::PASSPHRASE);
		Credentials::write(self::ACC_ID, self::DN['emailAddress'], $p12, Credentials::SMIME,
			$GLOBALS['egw_info']['user']['account_id']);

		$AB = new \addressbook_bo();
		$contact = [
			'n_given' => 'PHPUnit', 'n_family' => 'SignOnlyBcc',
			'email' => self::DN['emailAddress'],
			'owner' => $GLOBALS['egw_info']['user']['account_id'],
		];
		$this->contactId = (int)$AB->save($contact);
		$this->assertNotEmpty($this->contactId, 'test contact could not be created');
		$AB->set_smime_keys([self::DN['emailAddress'] => $generated['cert']]);

		$result = Jmap\Imap::smimeEncryptEmailProperties((string)self::ACC_ID, [
			'from' => [['email' => self::DN['emailAddress']]],
			'to' => [['email' => 'to@example.org']],
			'bcc' => [['email' => 'bcc@example.org']],
			'subject' => 'PHPUnit sign-only Bcc',
			'bodyValues' => ['1' => ['value' => "plain text body\n"]],
			'textBody' => [['partId' => '1', 'type' => 'text/plain']],
		], Smime::TYPE_SIGN, self::PASSPHRASE);

		$this->assertTrue($result['whole'] ?? false, 'TYPE_SIGN must return the whole raw message');
		[$headerBlock] = preg_split("/\r?\n\r?\n/", $result['raw'], 2);
		$this->assertMatchesRegularExpression('/^Bcc:.*bcc@example\.org/mi', $headerBlock,
			'Bcc recipient missing from the raw message - it gets neither delivered nor stored in Sent');
		$this->assertEquals('multipart/signed',
			strtolower(\Horde_Mime_Part::parseMessage($result['raw'])->getType()));
	}
}
