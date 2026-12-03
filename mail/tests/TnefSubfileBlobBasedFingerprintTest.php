<?php
/**
 * EGroupware Mail: AttachmentJmap::resolveWinmailJmap()'s $partID/$blobId fast path produces a
 * blobId-based "is_winmail" fingerprint for a real-JMAP (Stalwart) row, and
 * AttachmentJmap::fetchTnefSubfileBytes() can actually resolve it
 *
 * @link https://www.egroupware.org
 * @package mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

use EGroupware\Api\Mail\RowIdParts;
use EGroupware\Api\Mail\Jmap\Imap as JmapImap;
use EGroupware\Mail\Ui\AttachmentJmap;

require_once realpath(__DIR__.'/../../api/tests/AppTest.php');

/**
 * Found live 2026-12-03 (ralf, a nordenham.de forward-as-attachment, part of ticket #125561's
 * follow-up chain): once a nested message/rfc822 sub-part's own winmail.dat finally got unpacked
 * at all (a separate, now-fixed client-side wiring gap), clicking one of the unpacked files came
 * back a broken/red-X image. Root cause: ResolveWinmailJmapFastPathTest already proved the
 * uid-based "is_winmail" fingerprint (<uid>@<partID>@<mimeId>) works correctly for a plain-IMAP
 * row (ticket #99311) - but for a real-JMAP (Stalwart) row, $uid there is either null (a nested
 * sub-part has no real IMAP UID at all) or a Stalwart opaque emailID substituted by
 * tnefFingerprintUid() (not a real numeric IMAP UID either); Api\Mail::getAttachment() can't
 * resolve either one via classic IMAP, so the per-file download Link::set_data() token
 * createAttachmentBlock() built from it NEVER actually worked for ANY Stalwart row's winmail.dat -
 * nested or top-level - only never noticed before because nested TNEF unpacking didn't exist yet.
 *
 * Fixed by threading the winmail.dat's own blobId through as a "blob:<blobId>@<mimeId>"
 * fingerprint instead, for a real-JMAP row only (the plain-IMAP/local-shim fast path - eg. the
 * preview pane - keeps its own already-working uid-based fingerprint, see
 * ResolveWinmailJmapFastPathTest, still passing unchanged) - createAttachmentBlock() routes that
 * sentinel to the new, blobId-based fetchTnefSubfileBytes() instead of the classic
 * Api\Mail::getAttachmentAccount().
 *
 * Same "upload:<token>" zero-network fixture trick as ResolveWinmailJmapFastPathTest - see its own
 * docblock for why and for the account-resolution wall this sidesteps (is_jmap=true here, is_jmap
 * is a cheap flag already present on $idParts, not a real account lookup, so no DB/IMAP access is
 * needed to prove the Stalwart branch either).
 */
class TnefSubfileBlobBasedFingerprintTest extends \EGroupware\Api\AppTest
{
	private const FIXTURE = __DIR__.'/../../vendor/egroupware/compress/test/Horde/Compress/fixtures/winmail2.dat';

	private string $uploadPath;
	private string $uploadToken;

	protected function setUp() : void
	{
		if (!is_file(self::FIXTURE))
		{
			$this->markTestSkipped('winmail2.dat fixture not present (vendor/ not installed?)');
		}
		$this->uploadToken = bin2hex(random_bytes(16));
		$this->uploadPath = JmapImap::uploadPath($this->uploadToken);
		copy(self::FIXTURE, $this->uploadPath);
	}

	protected function tearDown() : void
	{
		if (is_file($this->uploadPath))
		{
			unlink($this->uploadPath);
		}
	}

	private function stalwartIdParts() : RowIdParts
	{
		return new RowIdParts(
			['profileID' => '89', 'folderID' => null, 'emailID' => 'some-opaque-id', 'is_jmap' => true],
			fn() => ['folder' => null, 'msgUID' => null]
		);
	}

	public function testFastPathUsesABlobBasedFingerprintForARealJmapRow()
	{
		$attachments = AttachmentJmap::resolveWinmailJmap(
			'mail::89::89::a::emailid', '2', 'upload:'.$this->uploadToken, $this->stalwartIdParts()
		);

		$this->assertIsArray($attachments);
		$this->assertCount(2, $attachments, 'the fixture decodes to the invite plus an rtf fallback body');
		$this->assertSame('blob:upload:'.$this->uploadToken.'@0', $attachments[0]['winmailFlag'],
			'a real-JMAP row must get a blobId-based fingerprint - the uid-based one (ticket #99311\'s '.
			'own fix) never actually works here: there is no real IMAP UID to match against');
	}

	public function testFetchTnefSubfileBytesResolvesTheSameFingerprintBackToTheRightSubfile()
	{
		// the fingerprint's own "blob:<blobId>@<mimeId>" shape, as createAttachmentBlock() would
		// parse it when routing a click to fetchTnefSubfileBytes()
		$bytes = AttachmentJmap::fetchTnefSubfileBytes('89', 'upload:'.$this->uploadToken, '0');

		$this->assertNotNull($bytes, 'must re-resolve the winmail.dat blob and extract mimeId 0 (the invite)');
		$this->assertStringContainsString('Test Meeting', $bytes,
			'must be the actual decoded sub-file content, not the raw still-encoded winmail.dat');
	}

	public function testFetchTnefSubfileBytesReturnsNullForAnUnknownMimeId()
	{
		$bytes = AttachmentJmap::fetchTnefSubfileBytes('89', 'upload:'.$this->uploadToken, '99');

		$this->assertNull($bytes);
	}

	public function testFetchTnefSubfileBytesReturnsNullForAVanishedBlob()
	{
		$bytes = AttachmentJmap::fetchTnefSubfileBytes('89', 'upload:'.bin2hex(random_bytes(16)), '0');

		$this->assertNull($bytes);
	}
}
