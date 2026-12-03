<?php
/**
 * EGroupware Api: Jmap::parseRangeResponse() - evaluating the answer to a ranged Blob download
 *
 * @link https://www.egroupware.org
 * @package api
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api;

use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * Contract: Jmap::downloadBlobRange() asks the server for bytes $start to $end of a blob,
 * parseRangeResponse() turns its answer into the bytes actually available,
 * their position and the size of the whole blob - or throws if the answer can not be trusted.
 *
 * Needed to seek in a big video attachment without fetching it completely for every request,
 * mail's getAttachment passes position and size on to the browser in its own Content-Range header,
 * a wrong one makes the player request or show garbage.
 *
 * Setup: pure function, response headers are given in the shape RestClientTrait::api() returns them
 * (key 0 the status line, lowercased header names), no server needed.
 * Pass: the exact result array, or an Exception for an unusable response.
 */
class JmapRangeResponseTest extends TestCase
{
	const CONTENT = '0123456789';

	public static function usable() : array
	{
		return [
			'206 with exactly the requested range' => [
				['HTTP/1.1 206 Partial Content', 'content-range' => 'bytes 2-5/10'], '2345', 2, 5,
				['bytes' => '2345', 'start' => 2, 'end' => 5, 'size' => 10],
			],
			'206 shorter than requested, as the blob ends' => [
				['HTTP/2 206', 'content-range' => 'bytes 6-9/10'], '6789', 6, 100,
				['bytes' => '6789', 'start' => 6, 'end' => 9, 'size' => 10],
			],
			'200 with the whole content: range is cut locally' => [
				['HTTP/1.1 200 OK'], self::CONTENT, 2, 5,
				['bytes' => '2345', 'start' => 2, 'end' => 5, 'size' => 10],
			],
			'200 with the whole content, range beyond the end' => [
				['HTTP/1.1 200 OK'], self::CONTENT, 8, 100,
				['bytes' => '89', 'start' => 8, 'end' => 9, 'size' => 10],
			],
		];
	}

	#[DataProvider('usable')]
	public function testUsableResponse(array $header, string $body, int $start, int $end, array $expected) : void
	{
		$this->assertSame($expected, Jmap::parseRangeResponse($header, $body, $start, $end));
	}

	public static function unusable() : array
	{
		return [
			'206 without Content-Range' => [['HTTP/1.1 206 Partial Content'], '2345', 2, 5],
			'206 for a different start' => [['HTTP/1.1 206 Partial Content', 'content-range' => 'bytes 0-3/10'], '0123', 2, 5],
			'206 with more than requested' => [['HTTP/1.1 206 Partial Content', 'content-range' => 'bytes 2-7/10'], '234567', 2, 5],
			'206 with unknown size' => [['HTTP/1.1 206 Partial Content', 'content-range' => 'bytes 2-5/*'], '2345', 2, 5],
			'206 with body not matching Content-Range' => [['HTTP/1.1 206 Partial Content', 'content-range' => 'bytes 2-5/10'], '23', 2, 5],
			'200 with start beyond the content' => [['HTTP/1.1 200 OK'], self::CONTENT, 10, 20],
		];
	}

	#[DataProvider('unusable')]
	public function testUnusableResponseThrows(array $header, string $body, int $start, int $end) : void
	{
		$this->expectException(Exception::class);
		Jmap::parseRangeResponse($header, $body, $start, $end);
	}
}
