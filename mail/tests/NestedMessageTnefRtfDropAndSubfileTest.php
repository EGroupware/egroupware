<?php
/**
 * EGroupware API: Mail::getMessageAttachments()/getAttachment() - a nested message/rfc822's OWN
 * winmail.dat (TNEF), for a local-shim/classic-IMAP account
 *
 * @link http://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api;

use PHPUnit\Framework\TestCase;

/**
 * Ticket #129301 (ralf, live, 2026-12-04): the real-JMAP/Stalwart side of viewing a forward-as-
 * attachment .eml with its own embedded winmail.dat was fixed in commit 06f54f8a73 - but a
 * local-shim/classic-IMAP account (e.g. my.egroupware.org) hits a DIFFERENT, eager code path for
 * the exact same shape (AttachmentJmap::resolveAttachmentsJmap() always falls through to
 * Api\Mail::getMessageAttachments() for a local-shim account's partID/nested-message case, since
 * the client-side JMAP metadata fetch is deliberately skipped there - see
 * MailJmap.fetchAttachmentsMetadataForPart()'s own docblock), which never got the equivalent
 * fixes:
 *
 * 1. getMessageAttachments() unpacks a nested message's own winmail.dat eagerly, server-side, and
 *    merges EVERY unpacked sub-file unconditionally - including the TNEF decoder's synthetic
 *    "Untitled.rtf" copy of the mail body (mirrored client-side by mail/js/tnef.ts's
 *    dropRtfBody(), which never gets a chance to run here: by the time this result reaches the
 *    client there's no raw winmail.dat entry left to trigger it). Reported live as "the
 *    attached/forwarded mail contains one additional / excess attachment 'Untitled.rtf'".
 * 2. getAttachment()'s compound-partID fast path (ticket #125561, re-parses INTO a base64-wrapped
 *    message/rfc822 part Dovecot itself can't address) completely ignored $_winmail_nr/TNEF
 *    decoding - it returned the raw winmail.dat CONTAINER's own bytes for every click, regardless
 *    of which unpacked sub-file was actually requested. Reported live as "the attachment download
 *    is NOT working, red (X) for images, winmail.dat instead of the PDF's".
 *
 * This fixture reproduces a message/rfc822 attachment whose own body embeds a real winmail.dat
 * (the same fixture TnefSubfileBlobBasedFingerprintTest.php uses for the already-fixed real-JMAP
 * side), without a real IMAP server - same fake-icServer pattern as
 * GetMessageAttachmentsRfc822ReparseTest.php.
 */
class NestedMessageTnefRtfDropAndSubfileTest extends TestCase
{
	private const FIXTURE = __DIR__.'/../../vendor/egroupware/compress/test/Horde/Compress/fixtures/winmail2.dat';

	private function nestedMessageRaw() : string
	{
		if (!is_file(self::FIXTURE))
		{
			$this->markTestSkipped('winmail2.dat fixture not present (vendor/ not installed?)');
		}
		$winmailBytes = file_get_contents(self::FIXTURE);
		return "Subject: WG: Test\r\n".
			"From: Clemens Voigt <clemens.voigt@example.invalid>\r\n".
			"Content-Type: multipart/mixed; boundary=\"BOUND\"\r\n".
			"\r\n".
			"--BOUND\r\n".
			"Content-Type: text/plain\r\n".
			"\r\n".
			"Hello\r\n".
			"--BOUND\r\n".
			"Content-Type: application/ms-tnef; name=\"winmail.dat\"\r\n".
			"Content-Disposition: attachment; filename=\"winmail.dat\"\r\n".
			"Content-Transfer-Encoding: base64\r\n".
			"\r\n".
			chunk_split(base64_encode($winmailBytes))."\r\n".
			"--BOUND--\r\n";
	}

	/**
	 * Dovecot's own degenerate view of the wrapper, same shape GetMessageAttachmentsRfc822ReparseTest
	 * uses - the real nested structure only ever comes from re-parsing the raw, decoded bytes.
	 */
	private function degenerateOuterStructure() : array
	{
		$emptyChild = new \Horde_Mime_Part();
		$emptyChild->setType('text/plain');

		$wrapper = new \Horde_Mime_Part();
		$wrapper->setType('message/rfc822');
		$wrapper->setDisposition('attachment');
		$wrapper->setDispositionParameter('filename', 'forwarded.eml');
		$wrapper[] = $emptyChild;

		$plainBody = new \Horde_Mime_Part();
		$plainBody->setType('text/plain');
		$plainBody->setContents('some outer text');

		$outer = new \Horde_Mime_Part();
		$outer->setType('multipart/mixed');
		$outer[] = $plainBody;
		$outer[] = $wrapper;
		$outer->buildMimeIds();

		return [$outer, $wrapper->getMimeId()];
	}

	private function fakeIcServer(\Horde_Mime_Part $outerStructure, string $wrapperPartId, string $nestedRaw) : \Horde_Imap_Client_Socket
	{
		$base64Wrapper = base64_encode($nestedRaw);
		$icServer = $this->createStub(\Horde_Imap_Client_Socket::class);
		$icServer->method('fetch')->willReturnCallback(
			function($mailbox, $query, $options) use ($outerStructure, $wrapperPartId, $base64Wrapper)
			{
				$results = new \Horde_Imap_Client_Fetch_Results();
				$fetch = new \Horde_Imap_Client_Data_Fetch();
				$fetch->setStructure($outerStructure);
				if ($query->contains(\Horde_Imap_Client::FETCH_BODYPART))
				{
					$fetch->setBodyPart($wrapperPartId, $base64Wrapper, '8bit');
					$fetch->setMimeHeader($wrapperPartId,
						"Content-Type: message/rfc822\r\nContent-Transfer-Encoding: base64\r\n\r\n");
				}
				$uid = null;
				foreach ($options['ids'] as $id)
				{
					$uid = $id;
					break;
				}
				$results[$uid] = $fetch;
				return $results;
			}
		);
		return $icServer;
	}

	private function mailWithFakeIcServer(\Horde_Imap_Client_Socket $icServer) : Mail
	{
		$mail = new class extends Mail {
			public function __construct()
			{
			}
		};
		$mail->icServer = $icServer;
		// getMessageAttachments()'s own internal re-fetch of the TNEF container (to decode it)
		// omits $_folder, falling back to sessionData['mailbox'] - set directly, same as a real
		// instance's constructor would, to avoid needing a getCurrentMailbox() stub too
		$mail->sessionData = ['mailbox' => 'INBOX'];
		return $mail;
	}

	/**
	 * The RTF body copy ("Untitled.rtf") must be dropped once there's at least one other file -
	 * only the real invite/calendar part must survive.
	 */
	public function testGetMessageAttachmentsDropsTheRtfBodyCopyFromANestedWinmail()
	{
		[$outerStructure, $wrapperPartId] = $this->degenerateOuterStructure();
		$mail = $this->mailWithFakeIcServer($this->fakeIcServer($outerStructure, $wrapperPartId, $this->nestedMessageRaw()));

		$attachments = $mail->getMessageAttachments('1', $wrapperPartId, null, false, false, true, 'INBOX');

		$this->assertCount(1, $attachments,
			'the TNEF decoder\'s synthetic "Untitled.rtf" body copy must be dropped once a real '.
			'file is also present - only the invite must remain');
		$this->assertSame('text/calendar', $attachments[0]['mimeType']);
		$this->assertStringStartsWith($wrapperPartId.':', $attachments[0]['partID'],
			'still the same compound partID scheme established by ticket #125561');
	}

	/**
	 * Clicking the surviving (non-RTF) unpacked sub-file must return ITS OWN decoded bytes, not
	 * the raw winmail.dat container - the exact "red X" / "winmail.dat instead of the PDF" bug.
	 */
	public function testGetAttachmentResolvesTheNestedTnefSubfileNotTheRawContainer()
	{
		[$outerStructure, $wrapperPartId] = $this->degenerateOuterStructure();
		$mail = $this->mailWithFakeIcServer($this->fakeIcServer($outerStructure, $wrapperPartId, $this->nestedMessageRaw()));

		$attachments = $mail->getMessageAttachments('1', $wrapperPartId, null, false, false, true, 'INBOX');
		$invite = $attachments[0];

		$result = $mail->getAttachment('1', $invite['partID'], $invite['is_winmail'], false, false, 'INBOX');

		$this->assertSame('text/calendar', $result['type']);
		$this->assertStringContainsString('Test Meeting', $result['attachment'],
			'must be the actual decoded invite bytes, not the still-encoded winmail.dat container '.
			'(ticket #129301: this previously came back as the raw winmail.dat, breaking every '.
			'unpacked sub-file\'s view/download for a nested message on a local-shim account)');
		$this->assertStringNotContainsString('TNEF', strtoupper($result['type']),
			'must never be the container\'s own application/ms-tnef type');
	}

	/**
	 * If the winmail.dat decodes to NOTHING but the RTF body (no other files at all), it must be
	 * kept - it may be the only copy of the body (mirrors mail/js/tnef.ts's dropRtfBody() guard).
	 */
	public function testRtfBodyIsKeptWhenItIsTheOnlyUnpackedFile()
	{
		$ref = new \ReflectionMethod(Mail::class, 'dropTnefRtfBody');
		$ref->setAccessible(true);

		$onlyRtf = [['name' => 'Untitled.rtf', 'mimeType' => 'application/rtf']];
		$this->assertSame($onlyRtf, $ref->invoke(null, $onlyRtf));
	}
}
