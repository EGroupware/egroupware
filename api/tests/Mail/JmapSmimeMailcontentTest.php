<?php
/**
 * EGroupware Api: Mail::get_mailcontent() for an S/MIME message of a JMAP-only account
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License
 */

namespace EGroupware\Api\Mail;

require_once realpath(__DIR__.'/../LoggedInTest.php');

use EGroupware\Api;

/**
 * Converting an encrypted mail of a JMAP-only (eg. Stalwart) account into an InfoLog
 * (mail_integration -> Mail::get_mailcontent()) must work without any IMAP connection: such a
 * server has no IMAP listener to answer it ("Mail server closed the connection unexpectedly").
 *
 * The JMAP account is a stand-in whose jmapClient() returns a fake serving one raw message, and
 * whose every IMAP-level entry point fails the test. Decrypting needs a real stored S/MIME
 * credential (Smime::get_acc_smime() reads it for the account), written for the current test
 * user only and removed again in tearDown().
 */
class JmapSmimeMailcontentTest extends Api\LoggedInTest
{
	private const ACC_ID = 1;
	private const DN = [
		'countryName' => 'DE', 'stateOrProvinceName' => 'Berlin', 'localityName' => 'Berlin',
		'organizationName' => 'EGroupware', 'commonName' => 'PHPUnit JMAP S/MIME mailcontent',
		'emailAddress' => 'phpunit-jmap-smime@example.org',
	];
	private const PASSPHRASE = 'correct horse battery staple';
	private const ATTACHMENT = "attachment payload\nsecond line\n";

	/** @var string[] temp. files get_mailcontent() created */
	private array $tmpFiles = [];

	protected function tearDown() : void
	{
		Credentials::delete(self::ACC_ID, $GLOBALS['egw_info']['user']['account_id'], Credentials::SMIME);
		Api\Cache::unsetSession('mail', 'smime_passphrase');
		unset($_SESSION[Api\Session::EGW_APPSESSION_VAR]['mail']['smime_passphrase']);
		foreach ($this->tmpFiles as $file)
		{
			if (is_file($file)) unlink($file);
		}
		parent::tearDown();
	}

	/** Stores a passphrase protected S/MIME credential for acc_id=1 and the current user, returns its cert */
	private function storeCredential() : string
	{
		$generated = (new Smime())->generate_certificate(self::DN, null, self::PASSPHRASE, 30);
		$p12 = Smime::build_pkcs12($generated['privkey'], $generated['cert'], self::PASSPHRASE, self::PASSPHRASE);
		Credentials::write(self::ACC_ID, self::DN['emailAddress'], $p12, Credentials::SMIME,
			$GLOBALS['egw_info']['user']['account_id']);
		return $generated['cert'];
	}

	/** Raw bytes of a message with a text body and a text attachment, encrypted to $cert */
	private function buildEncryptedMessage(string $cert) : string
	{
		// built directly, not via Api\Mailer: that needs a mail account the test user may not have
		$body = new \Horde_Mime_Part();
		$body->setType('text/plain');
		$body->setCharset('utf-8');
		$body->setContents("secret body text\n");
		$attachment = new \Horde_Mime_Part();
		$attachment->setType('text/plain');
		$attachment->setName('notes.txt');
		$attachment->setDisposition('attachment');
		$attachment->setContents(self::ATTACHMENT);
		$mixed = new \Horde_Mime_Part();
		$mixed->setType('multipart/mixed');
		$mixed[] = $body;
		$mixed[] = $attachment;

		$encrypted = (new Smime())->encryptMIMEPart($mixed, ['type' => 'message', 'pubkey' => $cert]);

		return "From: Sender <".self::DN['emailAddress'].">\r\nTo: ".self::DN['emailAddress']."\r\n".
			"Subject: PHPUnit JMAP S/MIME mailcontent\r\nDate: Tue, 15 Dec 2026 12:00:00 +0000\r\n".
			"MIME-Version: 1.0\r\n".$encrypted->toString(['headers' => true, 'canonical' => true]);
	}

	/** A plain (not S/MIME) message with a text body and no attachments */
	private function buildPlainMessage() : string
	{
		return "From: Sender <".self::DN['emailAddress'].">\r\nTo: ".self::DN['emailAddress']."\r\n".
			"Subject: PHPUnit JMAP plain mailcontent\r\nDate: Tue, 15 Dec 2026 12:00:00 +0000\r\n".
			"Content-Type: text/plain; charset=utf-8\r\n\r\nplain body text\r\n";
	}

	/**
	 * Mail instance for a JMAP-only account serving $raw as Email "email-1" (constructor bypassed)
	 *
	 * @param string $raw
	 * @param array $bodyStructure JMAP bodyStructure of $raw
	 * @param array $extra further Email properties, eg. textBody/bodyValues for a plain message
	 */
	private function jmapMail(string $raw, array $bodyStructure, array $extra=[]) : Api\Mail
	{
		$client = new class($raw, $bodyStructure + ['partId' => null], $extra)
		{
			public function __construct(private string $raw, private array $bodyStructure, private array $extra) {}

			public function emailGet(string $id, array $properties, bool $fetchAllBodyValues = true, ?string $accountId = null) : array
			{
				return [
					'id' => $id,
					'blobId' => 'blob-1',
					'bodyStructure' => $this->bodyStructure,
					'from' => [['email' => JmapSmimeMailcontentTest::senderEmail()]],
					'attachments' => [],
				] + $this->extra;
			}

			public function downloadBlob(string $blobId, string $name = 'blob', string $type = 'application/octet-stream', ?string $accountId = null) : string
			{
				return $this->raw;
			}
		};
		$icServer = new class($client) extends Imap\Jmap
		{
			public function __construct(private object $client) {}

			public function jmapClient()
			{
				return $this->client;
			}

			// every IMAP-level entry point: a JMAP-only server has nothing to answer them
			public function fetch($mailbox, $query, array $options = array())
			{
				throw new \LogicException('IMAP FETCH used for a JMAP account');
			}

			public function search($mailbox, $query = null, array $opts = array())
			{
				throw new \LogicException('IMAP SEARCH used for a JMAP account');
			}

			protected function _connect()
			{
				throw new \LogicException('IMAP connection opened for a JMAP account');
			}
		};
		$mail = new class extends Api\Mail
		{
			public function __construct() {}

			function isSentFolder($_folderName, $_checkexistance=TRUE, $_exactMatch=false)
			{
				return false;
			}
		};
		$mail->icServer = $icServer;
		$mail->profileID = self::ACC_ID;
		return $mail;
	}

	public static function senderEmail() : string
	{
		return self::DN['emailAddress'];
	}

	/** Remembers the temp. files of returned attachments for tearDown() */
	private function rememberTmpFiles(array $content) : void
	{
		foreach ($content['attachments'] ?? [] as $attachment)
		{
			if (!empty($attachment['tmp_name'])) $this->tmpFiles[] = $attachment['tmp_name'];
		}
	}

	/**
	 * Decrypted body and the real attachment, not the undecrypted smime.p7m, without IMAP
	 */
	public function testEncryptedMessageIsDecryptedWithoutImap()
	{
		$raw = $this->buildEncryptedMessage($this->storeCredential());
		Api\Cache::setSession('mail', 'smime_passphrase', self::PASSPHRASE);
		$mail = $this->jmapMail($raw, ['type' => 'application/pkcs7-mime', 'name' => 'smime.p7m']);

		// arguments as mail_integration::get_integrate_data() passes them
		$content = Api\Mail::get_mailcontent($mail, 'email-1', '', 'INBOX', null, true, true, false);
		$this->rememberTmpFiles($content);

		$this->assertSame('PHPUnit JMAP S/MIME mailcontent', $content['subject']);
		$this->assertStringContainsString('secret body text', $content['message']);
		$this->assertCount(1, $content['attachments'], 'exactly the one real attachment');
		$attachment = $content['attachments'][0];
		$this->assertSame('notes.txt', $attachment['name']);
		$this->assertSame('text/plain', $attachment['type']);
		$this->assertSame(self::ATTACHMENT, file_get_contents($attachment['tmp_name']));
		$this->assertSame(strlen(self::ATTACHMENT), $attachment['size']);
	}

	/**
	 * Without a cached passphrase the private key can not be used: PassphraseMissing, which
	 * mail_integration reports as "content seems to be encrypted", not an IMAP error
	 */
	public function testEncryptedMessageWithoutPassphraseThrowsPassphraseMissing()
	{
		$raw = $this->buildEncryptedMessage($this->storeCredential());
		$mail = $this->jmapMail($raw, ['type' => 'application/pkcs7-mime', 'name' => 'smime.p7m']);

		$this->expectException(Smime\PassphraseMissing::class);
		Api\Mail::get_mailcontent($mail, 'email-1', '', 'INBOX', null, true, true, false);
	}

	/**
	 * A message which is not S/MIME keeps using the regular JMAP-native body and attachment calls
	 */
	public function testPlainMessageKeepsRegularJmapPath()
	{
		$mail = $this->jmapMail($this->buildPlainMessage(), ['type' => 'text/plain', 'partId' => '1'], [
			'textBody' => [['partId' => '1', 'type' => 'text/plain']],
			'htmlBody' => [['partId' => '1', 'type' => 'text/plain']],
			'bodyValues' => ['1' => ['value' => "plain body text\n"]],
		]);

		$content = Api\Mail::get_mailcontent($mail, 'email-1', '', 'INBOX', null, true, true, false);
		$this->rememberTmpFiles($content);

		$this->assertSame('PHPUnit JMAP plain mailcontent', $content['subject']);
		$this->assertStringContainsString('plain body text', $content['message']);
		$this->assertSame([], $content['attachments']);
	}
}
