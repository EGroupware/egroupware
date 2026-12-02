<?php
/**
 * EGroupware API: tests for Jmap\Imap::recoverTnefHtmlBody()
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

use EGroupware\Api\Mail;
use EGroupware\Api\Mail\Jmap\Imap as JmapImap;

/**
 * Ticket #129011: recoverTnefHtmlBody() post-processes Api\Mail::tnef_decoder()'s own multipart/
 * mixed return value, replacing the "Untitled.rtf" body file with the real HTML recovered from it
 * (RtfHtmlExtractor, tested on its own in RtfHtmlExtractorTest), whenever that's possible - and
 * leaving everything completely untouched otherwise.
 */
class RecoverTnefHtmlBodyTest extends \PHPUnit\Framework\TestCase
{
	private const BS = "\x5c";

	private function encapsulatedHtmlRtf(string $htmlBody) : string
	{
		$bs = self::BS;
		return '{'.$bs.'rtf1'.$bs.'ansi'.$bs.'fromhtml1 {'.$bs.'*'.$bs.'htmltag <html><body>}'
			.$htmlBody
			.'{'.$bs.'*'.$bs.'htmltag </body></html>}}';
	}

	private function part(string $type, string $name, string $contents) : \Horde_Mime_Part
	{
		$part = new \Horde_Mime_Part();
		$part->setType($type);
		$part->setName($name);
		$part->setContents($contents);
		return $part;
	}

	public function testReplacesTheRtfBodyFileWithRecoveredHtml()
	{
		$structure = new \Horde_Mime_Part();
		$structure->setType('multipart/mixed');
		$structure->addPart($this->part('application/rtf', 'Untitled.rtf', $this->encapsulatedHtmlRtf('Hello World')));
		$structure->addPart($this->part('image/png', 'logo.png', 'fake-png-bytes'));
		$structure->buildMimeIds();

		$result = JmapImap::recoverTnefHtmlBody($structure);

		$this->assertSame('multipart/mixed', $result->getType());
		$parts = array_values($result->getParts());
		$this->assertCount(2, $parts, 'the RTF body file must be replaced, not just added alongside');
		$this->assertSame('text/html', $parts[0]->getType(), 'the recovered HTML must be the FIRST part, so findBody(\'html\') picks it up');
		$this->assertSame('<html><body>Hello World</body></html>', $parts[0]->getContents());
		$this->assertSame('image/png', $parts[1]->getType(), 'every other unpacked file is kept completely unchanged');
		$this->assertSame('logo.png', $parts[1]->getName());
	}

	public function testStructureToHtmlThenPicksUpTheRecoveredHtmlAsTheBody()
	{
		$structure = new \Horde_Mime_Part();
		$structure->setType('multipart/mixed');
		$structure->addPart($this->part('application/rtf', 'Untitled.rtf', $this->encapsulatedHtmlRtf('<p>Real body</p>')));
		$structure->buildMimeIds();

		$html = JmapImap::structureToHtml(JmapImap::recoverTnefHtmlBody($structure));

		$this->assertStringContainsString('Real body', $html);
	}

	public function testLeavesStructureCompletelyUnchangedWhenNoRtfBodyFilePresent()
	{
		$structure = new \Horde_Mime_Part();
		$structure->setType('multipart/mixed');
		$structure->addPart($this->part('application/pdf', 'invoice.pdf', 'fake-pdf-bytes'));
		$structure->buildMimeIds();

		$result = JmapImap::recoverTnefHtmlBody($structure);

		$this->assertSame($structure, $result, 'nothing to recover - must return the exact same object, not a rebuild');
	}

	public function testLeavesStructureUnchangedWhenTheRtfIsGenuineRtfNotEncapsulatedHtml()
	{
		$bs = self::BS;
		$genuineRtf = '{'.$bs.'rtf1'.$bs.'ansi'.$bs.'deff0 Just a real letter, no HTML involved.}';
		$structure = new \Horde_Mime_Part();
		$structure->setType('multipart/mixed');
		$structure->addPart($this->part('application/rtf', 'Untitled.rtf', $genuineRtf));
		$structure->buildMimeIds();

		$result = JmapImap::recoverTnefHtmlBody($structure);

		$this->assertSame($structure, $result);
	}

	/**
	 * End-to-end regression check against a REAL TNEF fixture (shared with
	 * ResolveWinmailJmapFastPathTest - see that test's own docblock for provenance): its
	 * "Untitled.rtf" is genuine RTF (confirmed: contains no \fromhtml1), so recoverTnefHtmlBody()
	 * must leave the whole decoded structure untouched - this message's "Test Meeting"
	 * text/calendar part and its RTF fallback must survive this change exactly as before it existed.
	 */
	public function testRealWorldNonHtmlTnefFixtureIsUnaffected()
	{
		$fixture = __DIR__.'/../../../../vendor/egroupware/compress/test/Horde/Compress/fixtures/winmail2.dat';
		$decoded = Mail::tnef_decoder(file_get_contents($fixture));
		$this->assertNotFalse($decoded, 'fixture must still decode at all');

		$result = JmapImap::recoverTnefHtmlBody($decoded);

		$this->assertSame($decoded, $result);
		$names = array_map(static fn($p) => $p->getName(), $result->getParts());
		$this->assertContains('Untitled.rtf', $names, 'the RTF body file must still be present - not recovered-as-html, not dropped');
	}

	/**
	 * Mail::tnef_decoder() stashes Horde_Compress_Tnef_MessageData::$html (the TNEF's own direct
	 * PidTagHtml, via the egroupware/compress fork) as this 'tnef_html' metadata key - the rarer,
	 * but lossless-by-construction shape some senders use instead of RTF-encapsulated HTML.
	 */
	public function testPrefersDirectPrHtmlMetadataOverRtfDeEncapsulation()
	{
		$structure = new \Horde_Mime_Part();
		$structure->setType('multipart/mixed');
		$structure->setMetadata('tnef_html', '<p>Direct PR_HTML content</p>');
		// deliberately DIFFERENT content in the RTF, to prove it's not what wins
		$structure->addPart($this->part('application/rtf', 'Untitled.rtf', $this->encapsulatedHtmlRtf('RTF-recovered content')));
		$structure->buildMimeIds();

		$result = JmapImap::recoverTnefHtmlBody($structure);

		$parts = array_values($result->getParts());
		$this->assertSame('<p>Direct PR_HTML content</p>', $parts[0]->getContents());
		$this->assertCount(1, $parts, 'the now-redundant RTF body file is still dropped, same as the RTF-recovery path');
	}

	public function testUsesDirectPrHtmlMetadataWhenNoRtfPartAtAll()
	{
		$structure = new \Horde_Mime_Part();
		$structure->setType('multipart/mixed');
		$structure->setMetadata('tnef_html', '<p>Direct PR_HTML, no RTF body at all</p>');
		$structure->addPart($this->part('application/pdf', 'invoice.pdf', 'fake-pdf-bytes'));
		$structure->buildMimeIds();

		$result = JmapImap::recoverTnefHtmlBody($structure);

		$parts = array_values($result->getParts());
		$this->assertSame('text/html', $parts[0]->getType());
		$this->assertSame('application/pdf', $parts[1]->getType(), 'a real attachment is kept either way');
	}

	/**
	 * Mail::tnef_decoder() now sets Content-ID on each unpacked file from
	 * Horde_Compress_Tnef_File::$contentId (the egroupware/compress fork) - recoverTnefHtmlBody()
	 * carries every non-RTF part over unchanged, so structureToHtml()'s own pre-existing
	 * inlineCidImages() mechanism picks this up for free, with no extra wiring needed here: an
	 * inline image referenced by cid: in the recovered body resolves to a data: URI, the same way
	 * it already does for an ordinary (non-TNEF) HTML message.
	 */
	public function testContentIdSurvivesForInlineImageResolution()
	{
		$structure = new \Horde_Mime_Part();
		$structure->setType('multipart/mixed');
		$structure->addPart($this->part('application/rtf', 'Untitled.rtf',
			$this->encapsulatedHtmlRtf('<img src="cid:logo1">')));
		$image = $this->part('image/png', 'logo.png', 'fake-png-bytes');
		$image->setContentId('logo1');
		$structure->addPart($image);
		$structure->buildMimeIds();

		$html = JmapImap::structureToHtml(JmapImap::recoverTnefHtmlBody($structure));

		$this->assertStringContainsString('data:image/png;base64,'.base64_encode('fake-png-bytes'), $html);
		$this->assertStringNotContainsString('cid:logo1', $html);
	}
}
