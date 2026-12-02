<?php
/**
 * EGroupware Mail: tests for AttachmentJmap::resolveWinmailBodyJmap()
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
 * Ticket #129011 (nested-TNEF follow-up): end-to-end regression check, through the REAL
 * fetchBlobBytes()/Mail::tnef_decoder() plumbing resolveWinmailJmap() already exercises (see
 * ResolveWinmailJmapFastPathTest's own docblock for why this real fixture + "upload:<token>"
 * staging is the only portable way to reach this from an automated test), that a real-world,
 * genuinely-RTF (not html-encapsulated) winmail.dat correctly yields null - no recovery attempted,
 * no error either. The actual HTML-recovery LOGIC itself (the "something WAS recovered" case) is
 * already thoroughly unit-tested directly against JmapImap::recoverTnefHtmlBody() in
 * api/tests/Mail/Tnef/RecoverTnefHtmlBodyTest.php, bypassing the TNEF binary-format layer entirely
 * (Horde_Compress_Tnef has no encoder to build a synthetic binary fixture with - only a decoder).
 */
class ResolveWinmailBodyJmapTest extends \EGroupware\Api\AppTest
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

	/**
	 * @see ResolveWinmailJmapFastPathTest's own docblock for why this synthetic RowIdParts is
	 * needed - Mail::splitRowID()'s real resolution unconditionally tries to connect to whatever
	 * account profileID it decodes, which this sandboxed test environment has no network path to
	 * (confirmed live: "Could not resolve host: jmap" - see [[feedback_docker_no_network_path_to_boulder_stalwart]])
	 */
	private function idParts() : RowIdParts
	{
		return new RowIdParts(
			['profileID' => '1', 'folderID' => null, 'emailID' => null, 'is_jmap' => true, 'accountId' => null],
			fn() => ['folder' => null, 'msgUID' => null]
		);
	}

	public function testRealWorldNonHtmlFixtureYieldsNull()
	{
		$result = AttachmentJmap::resolveWinmailBodyJmap('mail::1::1::INBOX::4711', 'upload:'.$this->uploadToken, $this->idParts());

		$this->assertNull($result, 'this fixture\'s RTF is genuine RTF, not RTF-encapsulated HTML - nothing to recover');
	}

	public function testUnknownBlobIdYieldsNullNotAnException()
	{
		$result = AttachmentJmap::resolveWinmailBodyJmap('mail::1::1::INBOX::4711', 'upload:nonexistent-token-xyz', $this->idParts());

		$this->assertNull($result);
	}
}
