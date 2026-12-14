<?php
/**
 * EGroupware API: Mail::tnef_decoder() gives a winmail.dat file without its own MIME tag a type
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

use EGroupware\Api\Mail;

/**
 * Outlook often stores a file in a winmail.dat without its MIME type (no PR_ATTACH_MIME_TAG):
 * the TNEF reader then reports an empty type and subtype, and tnef_decoder() joined them to "/",
 * which Horde_Mime_Part::setType() turns into "x-/". Such a file has to get the type its name
 * stands for, like one typed application/octet-stream already did.
 *
 * The winmail.dat is the one of the mail end-to-end suite's sample, whose two files carry no
 * MIME tag.
 */
class TnefDecoderMimeTypeTest extends \PHPUnit\Framework\TestCase
{
	private const SAMPLE = __DIR__.'/../../../../mail/tests/e2e/samples/tnef-winmail-attachments.eml';

	private function winmailBytes() : string
	{
		$message = \Horde_Mime_Part::parseMessage(file_get_contents(self::SAMPLE));
		foreach ($message->partIterator() as $part)
		{
			if ($part->getType() === 'application/ms-tnef')
			{
				return $part->getContents();
			}
		}
		$this->fail('the sample has no winmail.dat');
	}

	public function testFilesWithoutMimeTagGetTheTypeOfTheirName()
	{
		$decoded = Mail::tnef_decoder($this->winmailBytes());
		$this->assertInstanceOf(\Horde_Mime_Part::class, $decoded);

		$types = [];
		foreach ($decoded->getParts() as $part)
		{
			$types[Mail::attachmentName($part)] = $part->getType();
		}
		$this->assertSame('text/plain', $types['notes.txt'] ?? null, 'got '.json_encode($types));
		$this->assertSame('text/csv', $types['order.csv'] ?? null, 'got '.json_encode($types));
	}
}
