<?php
/**
 * EGroupware API: regression lock for the egroupware/compress fork's own ticket #129011 additions
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

/**
 * Ticket #129011, steps 2+3: the egroupware/compress fork (vendor/egroupware/compress, a separate
 * git repo/release, not this main repo - see that repo's own CHANGELOG for the release this
 * shipped in) gained two previously-ignored MAPI properties: Horde_Compress_Tnef_File::$contentId
 * (PidTagAttachContentId, for resolving an HTML body's own cid: references) and
 * Horde_Compress_Tnef_MessageData::$html (PidTagHtml, the TNEF's own direct HTML body, when
 * present instead of/alongside a compressed RTF one).
 *
 * This main repo's own egroupware/compress has no working local test harness (its Horde_Test
 * bootstrap dependency isn't installed here) - this test exercises those two fork classes directly
 * through THIS repo's own autoloader instead, locking in the exact wiring Api\Mail::tnef_decoder()
 * (api/src/Mail.php) and JmapImap::recoverTnefHtmlBody() rely on: that setMapiAttribute() actually
 * populates these properties, not just that the constants exist.
 */
class CompressForkContentIdAndHtmlTest extends \PHPUnit\Framework\TestCase
{
	/**
	 * Horde_Compress_Tnef_Object's own constructor just stores whatever $logger it's given as
	 * $this->_logger (vendor/egroupware/compress/lib/Horde/Compress/Tnef/Object.php) - neither
	 * setMapiAttribute() method under test here ever calls it, so null is enough; a real decode
	 * run always supplies $this->_logger from Horde_Compress_Tnef's own constructor instead.
	 */
	public function testFileSetMapiAttributeCapturesContentId()
	{
		$file = new \Horde_Compress_Tnef_File(null);

		$file->setMapiAttribute(\Horde_Compress_Tnef::MAPI_STRING, \Horde_Compress_Tnef::MAPI_ATTACH_CONTENT_ID, "logo1\0");

		$this->assertSame('logo1', $file->contentId, 'the trailing NUL terminator real MAPI string values carry must not leak into the stored id');
	}

	public function testFileToArrayIncludesContentId()
	{
		$file = new \Horde_Compress_Tnef_File(null);
		$file->setMapiAttribute(\Horde_Compress_Tnef::MAPI_STRING, \Horde_Compress_Tnef::MAPI_ATTACH_CONTENT_ID, 'logo1');

		$array = $file->toArray();

		$this->assertArrayHasKey('contentId', $array);
		$this->assertSame('logo1', $array['contentId']);
	}

	public function testFileContentIdIsNullWhenNeverSet()
	{
		$file = new \Horde_Compress_Tnef_File(null);

		$this->assertNull($file->toArray()['contentId']);
	}

	public function testMessageDataSetMapiAttributeCapturesHtml()
	{
		$messageData = new \Horde_Compress_Tnef_MessageData(null);

		$messageData->setMapiAttribute(\Horde_Compress_Tnef::MAPI_STRING, \Horde_Compress_Tnef::MAPI_TAG_HTML,
			'<html><body>Direct HTML</body></html>');

		$this->assertSame('<html><body>Direct HTML</body></html>', $messageData->html);
	}

	public function testMessageDataExistingSubjectCaptureIsUnaffected()
	{
		// regression lock for the missing `break;` this change had to add right before its own
		// new case - a fall-through bug here would silently also run the html-setting code for
		// subject/from/fromName attributes
		$messageData = new \Horde_Compress_Tnef_MessageData(null);

		$messageData->setMapiAttribute(\Horde_Compress_Tnef::MAPI_STRING, \Horde_Compress_Tnef::MAPI_SENT_REP_NAME, 'Someone');

		$this->assertSame('Someone', $messageData->fromName);
		$this->assertNull($messageData->html, 'setting fromName must never also set html via fall-through');
	}
}
