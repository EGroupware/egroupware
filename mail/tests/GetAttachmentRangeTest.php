<?php
/**
 * EGroupware Mail: tests for MessageDisplayHandler::resolveRange()
 *
 * @link http://www.egroupware.org
 * @package mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Mail\Ui\AttachmentJmap;
use EGroupware\Mail\Ui\MessageDisplayHandler;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * Contract: how getAttachment() answers an HTTP Range request header (RFC 9110 §14.1.2).
 *
 * Reported for Chrome: an .mp4 attachment played from the mail preview could not be seeked,
 * every click on the timeline was ignored. Chrome only seeks in a media element
 * if the server answers its Range requests with a 206 partial response,
 * getAttachment() always sent the whole attachment with a 200.
 *
 * getAttachment() itself ends in echo+exit() and can't be unit tested directly,
 * so this covers the extracted, pure range decision: no setup, no server needed.
 * Pass: the exact [first, last] byte pair (206), false (416) or null (ignore header, 200).
 */
class GetAttachmentRangeTest extends TestCase
{
	public static function ranges() : array
	{
		return [
			'no header' => [null, 1000, null],
			'open ended from start (what a <video> sends first)' => ['bytes=0-', 1000, [0, 999]],
			'open ended from offset (a seek)' => ['bytes=400-', 1000, [400, 999]],
			'closed range' => ['bytes=100-199', 1000, [100, 199]],
			'end beyond size is clamped' => ['bytes=900-5000', 1000, [900, 999]],
			'suffix range' => ['bytes=-100', 1000, [900, 999]],
			'suffix longer than content' => ['bytes=-5000', 1000, [0, 999]],
			'start beyond size' => ['bytes=1000-', 1000, false],
			'empty suffix' => ['bytes=-0', 1000, false],
			'empty content' => ['bytes=0-', 0, false],
			'last before first is ignored' => ['bytes=200-100', 1000, null],
			'multiple ranges are ignored' => ['bytes=0-99,200-299', 1000, null],
			'other unit is ignored' => ['items=0-5', 1000, null],
			'no numbers at all' => ['bytes=-', 1000, null],
		];
	}

	#[DataProvider('ranges')]
	public function testResolveRange(?string $header, int $size, $expected) : void
	{
		$this->assertSame($expected, MessageDisplayHandler::resolveRange($header, $size));
	}

	/**
	 * Contract of AttachmentJmap::limitRange(): which part of the attachment is fetched from the mail
	 * server for a Range request, when the server is able to deliver just a part (real JMAP account).
	 *
	 * A player seeking asks for "everything from position X" (open end), but reads only a bit of it:
	 * the answer has to be limited, or every seek to the start would again fetch (nearly) everything.
	 * Requests it can not limit safely (suffix, multiple ranges, invalid) must return null,
	 * so getAttachment() uses its regular whole-attachment path, covered by testResolveRange() above.
	 */
	public static function limits() : array
	{
		return [
			'open end is limited' => ['bytes=1000-', 100, [1000, 1099]],
			'open end from the start' => ['bytes=0-', 100, [0, 99]],
			'closed range smaller than the limit is kept' => ['bytes=1000-1009', 100, [1000, 1009]],
			'closed range bigger than the limit is limited' => ['bytes=1000-9999', 100, [1000, 1099]],
			'suffix range' => ['bytes=-500', 100, null],
			'multiple ranges' => ['bytes=0-99,200-299', 100, null],
			'last before first' => ['bytes=200-100', 100, null],
			'other unit' => ['items=0-5', 100, null],
		];
	}

	#[DataProvider('limits')]
	public function testLimitRange(string $header, int $max, ?array $expected) : void
	{
		$this->assertSame($expected, AttachmentJmap::limitRange($header, $max));
	}
}
