<?php
/**
 * EGroupware Mail: AttachmentJmap::unpackWinmailToBlobs()
 *
 * @link https://www.egroupware.org
 * @package mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

use EGroupware\Api\Mail;
use EGroupware\Api\Mail\RowIdParts;
use EGroupware\Api\Mail\Jmap\Imap as JmapImap;
use EGroupware\Mail\Ui\AttachmentJmap;
use PHPUnit\Framework\TestCase;

/**
 * Forwarding a mail with a winmail.dat inline attached the raw winmail.dat, because a forward
 * carries the original's attachments by their blobId and the files inside a winmail.dat have
 * none. unpackWinmailToBlobs() unpacks it and uploads each file as a blob of its own.
 *
 * The winmail.dat comes from an "upload:<token>" blob, which fetchBlobBytes() reads without any
 * mail server; the upload itself is stubbed to the same local blob store, as it needs the account.
 */
class UnpackWinmailToBlobsTest extends TestCase
{
	private const SAMPLE = __DIR__.'/e2e/samples/tnef-winmail-attachments.eml';

	private array $tokens = [];

	protected function tearDown() : void
	{
		foreach ($this->tokens as $token)
		{
			@unlink(JmapImap::uploadPath($token));
		}
		foreach (UnpackWinmailToBlobsTestAttachmentJmap::$uploaded as $blobId)
		{
			@unlink(JmapImap::uploadPath(substr($blobId, strlen('upload:'))));
		}
		UnpackWinmailToBlobsTestAttachmentJmap::$uploaded = [];
		UnpackWinmailToBlobsTestAttachmentJmap::$failUpload = false;
	}

	private function uploadFixture(string $bytes) : string
	{
		$this->tokens[] = $token = bin2hex(random_bytes(16));
		file_put_contents(JmapImap::uploadPath($token), $bytes);
		return 'upload:'.$token;
	}

	private function sampleWinmail() : string
	{
		foreach (\Horde_Mime_Part::parseMessage(file_get_contents(self::SAMPLE))->partIterator() as $part)
		{
			if ($part->getType() === 'application/ms-tnef') return $part->getContents();
		}
		$this->fail('the sample has no winmail.dat');
	}

	private function idParts() : RowIdParts
	{
		return new RowIdParts(['profileID' => '1'], fn() => ['folder' => 'INBOX', 'msgUID' => '1']);
	}

	public function testEveryFileBecomesABlobOfItsOwnWithNameTypeAndSize()
	{
		$winmailBlobId = $this->uploadFixture($this->sampleWinmail());

		$files = UnpackWinmailToBlobsTestAttachmentJmap::unpackWinmailToBlobs('mail::1::x::1', $winmailBlobId, $this->idParts());

		$this->assertIsArray($files);
		$this->assertSame(['notes.txt', 'order.csv'], array_column($files, 'name'),
			'the files of the winmail.dat, without the RTF copy of the body');
		$this->assertSame(['text/plain', 'text/csv'], array_column($files, 'type'));
		foreach ($files as $file)
		{
			$bytes = AttachmentJmap::fetchBlobBytes('1', $file['blobId']);
			$this->assertNotNull($bytes, $file['name'].' must be downloadable by its new blobId');
			$this->assertSame(strlen($bytes), $file['size']);
		}
	}

	public function testNotUnpackableReturnsNull()
	{
		$blobId = $this->uploadFixture('no TNEF at all');

		$this->assertNull(UnpackWinmailToBlobsTestAttachmentJmap::unpackWinmailToBlobs('mail::1::x::1', $blobId, $this->idParts()));
		$this->assertSame([], UnpackWinmailToBlobsTestAttachmentJmap::$uploaded);
	}

	public function testAFailedUploadReturnsNullToKeepTheWinmailDat()
	{
		$winmailBlobId = $this->uploadFixture($this->sampleWinmail());
		UnpackWinmailToBlobsTestAttachmentJmap::$failUpload = true;

		$this->assertNull(UnpackWinmailToBlobsTestAttachmentJmap::unpackWinmailToBlobs('mail::1::x::1', $winmailBlobId, $this->idParts()));
	}
}

/**
 * Uploads into the local blob store instead of the account's mail server
 */
class UnpackWinmailToBlobsTestAttachmentJmap extends AttachmentJmap
{
	public static array $uploaded = [];
	public static bool $failUpload = false;

	public static function uploadBlobBytes(string $acc_id, string $bytes, string $type='application/octet-stream') : ?string
	{
		if (self::$failUpload)
		{
			return null;
		}
		return self::$uploaded[] = JmapImap::uploadBytes($bytes, $type)['blobId'];
	}
}
