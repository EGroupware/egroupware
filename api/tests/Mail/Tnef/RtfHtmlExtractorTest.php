<?php
/**
 * EGroupware API: tests for Api\Mail\Tnef\RtfHtmlExtractor
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

use EGroupware\Api\Mail\Tnef\RtfHtmlExtractor;

/**
 * Ticket #129011: Outlook/M365 messages whose real HTML body only exists inside a winmail.dat's
 * compressed RTF, encapsulated per [MS-OXRTFEX]. These fixtures are hand-built, minimal RTF
 * documents following that spec's own shape (not real customer content, which is confidential and
 * explicitly flagged "not for tests" in the ticket) - each one exercises one specific mechanism of
 * the de-encapsulation algorithm in isolation.
 *
 * Fixtures are assembled via BS (a literal backslash character, chr(92)) rather than writing "\"
 * directly in PHP string literals - this file's own RTF control words (eg. "\htmltag", "荤")
 * must never be mistaken for a PHP/JSON escape sequence by any tooling that touches this file.
 */
class RtfHtmlExtractorTest extends \PHPUnit\Framework\TestCase
{
	private const BS = "\x5c"; // a single literal backslash character

	public function testNotEncapsulatedHtmlReturnsNullWithoutAttemptingToParse()
	{
		$bs = self::BS;
		// a perfectly ordinary, genuinely-RTF (not html-encapsulated) document - no \fromhtml1
		$rtf = '{'.$bs.'rtf1'.$bs.'ansi'.$bs.'deff0{'.$bs.'fonttbl{'.$bs.'f0'.$bs.'froman Times New Roman;}}'
			.$bs.'f0'.$bs.'fs24 Just a letter.}';

		$this->assertFalse(RtfHtmlExtractor::isEncapsulatedHtml($rtf));
		$this->assertNull(RtfHtmlExtractor::extractHtml($rtf));
	}

	public function testBasicHtmltagAndPlainTextContent()
	{
		$bs = self::BS;
		$rtf = '{'.$bs.'rtf1'.$bs.'ansi'.$bs.'ansicpg1252'.$bs.'fromhtml1 '.$bs.'deff0{'.$bs.'fonttbl{'.$bs.'f0'.$bs.'fswiss Arial;}}'
			.'{'.$bs.'*'.$bs.'generator Test;}'
			.$bs.'htmlrtf '.$bs.'pard'.$bs.'plain'.$bs.'f0'.$bs.'fs22'.$bs.'htmlrtf0 '
			.'{'.$bs.'*'.$bs.'htmltag64 <html>}{'.$bs.'*'.$bs.'htmltag <body>}{'.$bs.'*'.$bs.'htmltag <p>}'
			.'Hello '
			.'{'.$bs.'*'.$bs.'htmltag <b>}'
			.$bs.'htmlrtf '.$bs.'b '.$bs.'htmlrtf0 '
			.'World'
			.$bs.'htmlrtf '.$bs.'b0 '.$bs.'htmlrtf0 '
			.'{'.$bs.'*'.$bs.'htmltag </b>}!'
			.'{'.$bs.'*'.$bs.'htmltag </p>}{'.$bs.'*'.$bs.'htmltag </body>}{'.$bs.'*'.$bs.'htmltag </html>}'
			.'}';

		$this->assertTrue(RtfHtmlExtractor::isEncapsulatedHtml($rtf));
		$html = RtfHtmlExtractor::extractHtml($rtf);

		$this->assertSame('<html><body><p>Hello <b>World</b>!</p></body></html>', $html,
			'RTF-only presentation (\pard\plain\f0\fs22 etc.) must be dropped, htmltag literal text and real text content kept');
	}

	public function testHtmlrtfStateRestoresAfterNestedGroupCloses()
	{
		$bs = self::BS;
		// an RTF-only sub-group (eg. a \*\pn list-numbering destination Word sometimes wraps
		// mid-paragraph) must not leak its own content, AND must not permanently flip the
		// enclosing group's htmlrtf state once it closes
		$rtf = '{'.$bs.'rtf1'.$bs.'ansi'.$bs.'fromhtml1 '
			.'{'.$bs.'*'.$bs.'htmltag <p>}'
			.'Before '
			.$bs.'htmlrtf {'.$bs.'*'.$bs.'pn'.$bs.'pnlvlbody RTF-ONLY-JUNK}'.$bs.'htmlrtf0 '
			.'After'
			.'{'.$bs.'*'.$bs.'htmltag </p>}'
			.'}';

		$html = RtfHtmlExtractor::extractHtml($rtf);

		$this->assertSame('<p>Before After</p>', $html);
	}

	public function testHexEscapedCp1252Character()
	{
		$bs = self::BS;
		// \'e4 is 'ä' in windows-1252
		$rtf = '{'.$bs.'rtf1'.$bs.'ansi'.$bs.'fromhtml1 {'.$bs.'*'.$bs.'htmltag <p>}Stra'
			.$bs."'dfe und B".$bs."'e4r{".$bs.'*'.$bs.'htmltag </p>}}';

		$html = RtfHtmlExtractor::extractHtml($rtf);

		$this->assertSame('<p>Straße und Bär</p>', $html);
	}

	public function testUnicodeEscapeSkipsItsOwnFallbackCharacter()
	{
		$bs = self::BS;
		// 荤 is the Euro sign (U+20AC); \uc1 (the default) means exactly ONE fallback
		// character follows for non-Unicode-aware readers - here a literal '?' - which must be
		// swallowed, not duplicated into the output
		$rtf = '{'.$bs.'rtf1'.$bs.'ansi'.$bs.'fromhtml1 {'.$bs.'*'.$bs.'htmltag <p>}'
			.$bs.'u8364 ?{'.$bs.'*'.$bs.'htmltag </p>}}';

		$html = RtfHtmlExtractor::extractHtml($rtf);

		$this->assertSame('<p>'."\xE2\x82\xAC".'</p>', $html);
	}

	public function testUcZeroMeansNoFallbackCharacterToSkip()
	{
		$bs = self::BS;
		$rtf = '{'.$bs.'rtf1'.$bs.'ansi'.$bs.'fromhtml1 {'.$bs.'*'.$bs.'htmltag <p>}'
			.$bs.'uc0'.$bs.'u8364 next{'.$bs.'*'.$bs.'htmltag </p>}}';

		$html = RtfHtmlExtractor::extractHtml($rtf);

		$this->assertSame('<p>'."\xE2\x82\xAC".'next</p>', $html,
			'\uc0 means zero fallback characters follow - "next" must NOT be swallowed');
	}

	public function testUnrecognizedIgnorableDestinationIsFullySkipped()
	{
		$bs = self::BS;
		$rtf = '{'.$bs.'rtf1'.$bs.'ansi'.$bs.'fromhtml1 {'.$bs.'*'.$bs.'htmltag <p>}Keep'
			.'{'.$bs.'*'.$bs.'mysteryDestination this must not appear in the output}'
			.'This too{'.$bs.'*'.$bs.'htmltag </p>}}';

		$html = RtfHtmlExtractor::extractHtml($rtf);

		$this->assertSame('<p>KeepThis too</p>', $html);
	}

	public function testKnownSkipDestinationWithoutIgnorableMarkerIsStillSkipped()
	{
		$bs = self::BS;
		// some generators write {\fonttbl ...} without the \* prefix, relying on every RTF
		// reader already knowing to treat it specially
		$rtf = '{'.$bs.'rtf1'.$bs.'ansi'.$bs.'fromhtml1 {'.$bs.'fonttbl{'.$bs.'f0'.$bs.'froman Times New Roman;}}'
			.'{'.$bs.'*'.$bs.'htmltag <p>}Real content{'.$bs.'*'.$bs.'htmltag </p>}}';

		$html = RtfHtmlExtractor::extractHtml($rtf);

		$this->assertSame('<p>Real content</p>', $html);
	}

	public function testNonBreakingSpaceAndHyphen()
	{
		$bs = self::BS;
		$rtf = '{'.$bs.'rtf1'.$bs.'ansi'.$bs.'fromhtml1 {'.$bs.'*'.$bs.'htmltag <p>}a'
			.$bs.'~b'.$bs.'_c{'.$bs.'*'.$bs.'htmltag </p>}}';

		$html = RtfHtmlExtractor::extractHtml($rtf);

		$this->assertSame('<p>a'."\xC2\xA0".'b'."\xE2\x80\x90".'c</p>', $html);
	}

	public function testEscapedLiteralBraceAndBackslashCharacters()
	{
		$bs = self::BS;
		// a literal '{', '}' or '\' in the ORIGINAL html text (rare, but valid) must survive
		// RTF's own escaping of those same characters
		$rtf = '{'.$bs.'rtf1'.$bs.'ansi'.$bs.'fromhtml1 {'.$bs.'*'.$bs.'htmltag <p>}a'
			.$bs.'{b'.$bs.'}c'.$bs.$bs.'d{'.$bs.'*'.$bs.'htmltag </p>}}';

		$html = RtfHtmlExtractor::extractHtml($rtf);

		$this->assertSame('<p>a{b}c'.$bs.'d</p>', $html);
	}
}
