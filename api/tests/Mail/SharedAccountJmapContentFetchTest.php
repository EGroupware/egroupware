<?php
/**
 * EGroupware API: tests for the shared/delegated-account accountId threading into Api\Mail's
 * JMAP-native content-fetch fast paths
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License
 */

use EGroupware\Api\Mail;
use PHPUnit\Framework\TestCase;

/**
 * Ticket #128551: converting a shared-mailbox email ("user/<other>/<folder>") to an InfoLog/
 * Tracker/Calendar entry crashed with "Mailbox '...' not found", because
 * mail_integration::get_integrate_data() called Api\Mail::reopen($mailbox) unconditionally -
 * which, for a JMAP/Stalwart account, tries to resolve a bare shared-folder name within the
 * VIEWER's own JMAP account and throws when it isn't found there (Mail\Imap\Jmap::openMailbox()).
 *
 * Two independent fixes, both covered here:
 *  1) reopen() is now a no-op for a JMAP account (same JMAP-FALLTHROUGH-GUARD convention as
 *     openConnection()) - there's nothing to "select", every JMAP call addresses its target by
 *     mailboxId explicitly.
 *  2) getMessageHeader()/getMessageBody()/getMessageAttachments()/getAttachment()/
 *     getMessageRawBody() each gained a trailing $_accountId parameter, threaded into their
 *     jmapGetXxx() JMAP-native fast paths' Email/get + blob-download calls - without it, a shared
 *     account's Email id is looked up under the VIEWER's own accountId and simply isn't found
 *     there (a JMAP Email id is only unique within its own account).
 *
 * DB-free bare TestCase, same anonymous-subclass pattern as JmapCrossAccountTransferTest (Mail's
 * real constructor is never invoked) - a fake jmapClient() records which accountId each call
 * received.
 */
class SharedAccountJmapContentFetchTest extends TestCase
{
	private function mailInstance() : Mail
	{
		return new class extends Mail
		{
			public function __construct()
			{
			}
		};
	}

	/** @return object records every emailGet()/downloadBlob() call's accountId argument */
	private function fakeJmapClient(array $email, string $blobBody = "Subject: test\r\n\r\nBody\r\n") : object
	{
		return new class($email, $blobBody) {
			public array $emailGetCalls = [];
			public array $downloadBlobCalls = [];
			private array $email;
			private string $blobBody;
			public function __construct(array $email, string $blobBody)
			{
				$this->email = $email;
				$this->blobBody = $blobBody;
			}
			public function emailGet(string $id, array $properties, bool $fetchAllBodyValues = true, ?string $accountId = null) : array
			{
				$this->emailGetCalls[] = ['id' => $id, 'accountId' => $accountId];
				return $this->email;
			}
			public function downloadBlob(string $blobId, string $name = 'blob', string $type = 'application/octet-stream', ?string $accountId = null) : string
			{
				$this->downloadBlobCalls[] = ['blobId' => $blobId, 'accountId' => $accountId];
				return $this->blobBody;
			}
		};
	}

	/** A real-JMAP account stand-in - jmapClient() overridden to return the fake above. */
	private function fakeJmapAccount(object $jmapClient) : Mail\Imap\Jmap
	{
		return new class($jmapClient) extends Mail\Imap\Jmap
		{
			private object $fakeClient;
			public function __construct(object $fakeClient)
			{
				$this->fakeClient = $fakeClient;
			}
			public function jmapClient()
			{
				return $this->fakeClient;
			}
		};
	}

	public function testReopenIsANoOpForAJmapAccountEvenForAForeignSharedFolderName()
	{
		$mail = $this->mailInstance();
		// deliberately has no openMailbox()/folderIsSelectable-compatible behaviour behind it -
		// if reopen() ever called into it for a JMAP account, this would fatal, not just assert wrong
		$mail->icServer = new class extends Mail\Imap\Jmap
		{
			public function __construct() {}
			public function openMailbox($mailbox, $mode = \Horde_Imap_Client::OPEN_AUTO)
			{
				throw new \Horde_Imap_Client_Exception("Mailbox '$mailbox' not found");
			}
		};

		$mail->reopen('user/othername/Kundenkontakt');
		$this->addToCounterExceptionNotThrown();
	}

	/** phpunit has no "assert nothing thrown" primitive beyond simply not catching - this just documents intent */
	private function addToCounterExceptionNotThrown() : void
	{
		$this->assertTrue(true);
	}

	public function testGetMessageHeaderThreadsTheSharedAccountIdIntoEmailGetAndDownloadBlob()
	{
		$mail = $this->mailInstance();
		$jmap = $this->fakeJmapClient(['blobId' => 'blob-1'], "Subject: Hi\r\n\r\nBody\r\n");
		$mail->icServer = $this->fakeJmapAccount($jmap);

		$headers = $mail->getMessageHeader('email-id-1', '', true, false, 'user/othername/INBOX', 'shared-acc-id');

		$this->assertSame('Hi', $headers['SUBJECT']);
		$this->assertSame('shared-acc-id', $jmap->emailGetCalls[0]['accountId']);
		$this->assertSame('shared-acc-id', $jmap->downloadBlobCalls[0]['accountId']);
	}

	public function testGetMessageHeaderDefaultsToNullAccountIdWhenNotGiven()
	{
		$mail = $this->mailInstance();
		$jmap = $this->fakeJmapClient(['blobId' => 'blob-1']);
		$mail->icServer = $this->fakeJmapAccount($jmap);

		$mail->getMessageHeader('email-id-1', '', true, false, 'INBOX');

		$this->assertNull($jmap->emailGetCalls[0]['accountId']);
		$this->assertNull($jmap->downloadBlobCalls[0]['accountId']);
	}

	public function testGetMessageBodyThreadsTheSharedAccountIdIntoEmailGet()
	{
		$mail = $this->mailInstance();
		$jmap = $this->fakeJmapClient([
			'bodyStructure' => ['type' => 'text/plain', 'partId' => '1'],
			'textBody' => [['partId' => '1', 'type' => 'text/plain']],
			'htmlBody' => [],
			'bodyValues' => ['1' => ['value' => 'plain body']],
		]);
		$mail->icServer = $this->fakeJmapAccount($jmap);

		$calendarPart = null;
		$bodyParts = $mail->getMessageBody('email-id-1', 'only_if_no_text', null, null, false, 'user/othername/INBOX', $calendarPart, true, 'shared-acc-id');

		$this->assertSame('plain body', $bodyParts[0]['body']);
		$this->assertSame('shared-acc-id', $jmap->emailGetCalls[0]['accountId']);
	}

	public function testGetMessageAttachmentsThreadsTheSharedAccountIdIntoEmailGet()
	{
		$mail = $this->mailInstance();
		$jmap = $this->fakeJmapClient(['attachments' => []]);
		$mail->icServer = $this->fakeJmapAccount($jmap);

		$attachments = $mail->getMessageAttachments('email-id-1', null, null, true, false, true, 'user/othername/INBOX', 'shared-acc-id');

		$this->assertSame([], $attachments);
		$this->assertSame('shared-acc-id', $jmap->emailGetCalls[0]['accountId']);
	}

	public function testGetAttachmentThreadsTheSharedAccountIdIntoEmailGetAndDownloadBlob()
	{
		$mail = $this->mailInstance();
		$jmap = $this->fakeJmapClient([
			'attachments' => [['partId' => '2', 'blobId' => 'blob-2', 'name' => 'file.pdf', 'type' => 'application/pdf']],
		], 'raw pdf bytes');
		$mail->icServer = $this->fakeJmapAccount($jmap);

		$attachment = $mail->getAttachment('email-id-1', '2', 0, false, false, null, 'shared-acc-id');

		$this->assertSame('raw pdf bytes', $attachment['attachment']);
		$this->assertSame('shared-acc-id', $jmap->emailGetCalls[0]['accountId']);
		$this->assertSame('shared-acc-id', $jmap->downloadBlobCalls[0]['accountId']);
	}

	public function testGetMessageRawBodyThreadsTheSharedAccountIdIntoEmailGetAndDownloadBlob()
	{
		$mail = $this->mailInstance();
		$jmap = $this->fakeJmapClient(['blobId' => 'blob-3'], "Subject: raw\r\n\r\nRaw body\r\n");
		$mail->icServer = $this->fakeJmapAccount($jmap);

		$raw = $mail->getMessageRawBody('email-id-1', '', 'user/othername/INBOX', false, 'shared-acc-id');

		$this->assertStringContainsString('Raw body', $raw);
		$this->assertSame('shared-acc-id', $jmap->emailGetCalls[0]['accountId']);
		$this->assertSame('shared-acc-id', $jmap->downloadBlobCalls[0]['accountId']);
	}
}
