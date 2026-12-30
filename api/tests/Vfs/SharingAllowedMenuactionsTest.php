<?php

/**
 * Regression test for Sharing::allowedMenuactions() / checkShareUrl()
 *
 * @link http://www.egroupware.org
 * @package api
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Vfs;

require_once __DIR__.'/../LoggedInTest.php';

use EGroupware\Api\LoggedInTest;

class SharingAllowedMenuactionsTest extends LoggedInTest
{
	/**
	 * Regression test for a "hidden upload" (and any writable) share's upload widget: its
	 * resumable-chunk pre-check call, File::ajax_test_chunk, must be allowed through the share
	 * session's own api-namespace allowlist, same as its ajax_upload/ajax_conflict_check/
	 * ajax_remove siblings.
	 */
	public function testHiddenUploadShareAllowsChunkTestCall()
	{
		$url = '/json.php?menuaction='.urlencode('EGroupware\\Api\\Etemplate\\Widget\\File::ajax_test_chunk');

		// must not throw - this is the whole regression
		HiddenUploadSharing::checkShareUrl($url);
		$this->addToAssertionCount(1);
	}

	/**
	 * Same for a plain writable folder share (Sharing::WRITABLE / stylite_sharing), which also
	 * inherits allowedMenuactions() from Vfs\Sharing without overriding it.
	 */
	public function testPlainShareAllowsChunkTestCall()
	{
		$url = '/json.php?menuaction='.urlencode('EGroupware\\Api\\Etemplate\\Widget\\File::ajax_test_chunk');

		Sharing::checkShareUrl($url);
		$this->addToAssertionCount(1);
	}

	/**
	 * Control: an unrelated api-namespace call outside the share's own view must still be rejected,
	 * proving the allowlist is not simply wide open.
	 */
	public function testUnrelatedApiCallIsStillRejected()
	{
		$url = '/json.php?menuaction='.urlencode('EGroupware\\Api\\Framework::ajax_check_update');

		$this->expectException(\EGroupware\Api\Exception\NoPermission::class);
		Sharing::checkShareUrl($url);
	}
}
