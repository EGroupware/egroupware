<?php
/**
 * Placeholder preview only merges entries of applications the user may run
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage etemplate
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Etemplate\Widget;

require_once __DIR__ . '/../../LoggedInTest.php';

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;

/**
 * Placeholder::ajax_fill_placeholders() merges a placeholder with an entry the client names, for
 * the placeholder dialog's preview.  It refuses an application the user has no run rights for;
 * the user's own contact ("user") needs none.
 *
 * Run rights come from the session's application list, which the test takes addressbook out of
 * and restores afterwards.
 */
class PlaceholderFillRightsTest extends LoggedInTest
{
	protected $had_addressbook;

	protected function setUp() : void
	{
		$this->had_addressbook = $GLOBALS['egw_info']['user']['apps']['addressbook'] ?? null;
		$this->assertNotEmpty($this->had_addressbook, 'the test user needs addressbook');
		$this->assertNotEmpty($GLOBALS['egw_info']['user']['person_id'], 'the test user needs a contact');
	}

	protected function tearDown() : void
	{
		if ($this->had_addressbook !== null) $GLOBALS['egw_info']['user']['apps']['addressbook'] = $this->had_addressbook;
		// ajax_fill_placeholders() writes to the Json\Response singleton
		Api\Json\Response::get()->initResponseArray();
	}

	/**
	 * @return array [merged text, message or null]
	 */
	protected function fill(string $content, array $entry) : array
	{
		Api\Json\Response::get()->initResponseArray();
		(new Placeholder())->ajax_fill_placeholders($content, $entry);
		$data = '';
		$message = null;
		foreach(Api\Json\Response::get()->initResponseArray() as $response)
		{
			if ($response['type'] === 'data') $data = (string)$response['data'];
			if ($response['type'] === 'message') $message = $response['data']['message'] ?? $response['data'];
		}
		return [$data, $message];
	}

	public function testMergesEntryOfAppTheUserRuns()
	{
		[$merged] = $this->fill('{{n_fn}}', ['app' => 'addressbook', 'id' => $GLOBALS['egw_info']['user']['person_id']]);
		$this->assertNotSame('', trim($merged), 'own contact merged through addressbook');
	}

	public function testRefusesAppTheUserMayNotRun()
	{
		unset($GLOBALS['egw_info']['user']['apps']['addressbook']);
		[$merged, $message] = $this->fill('{{n_fn}}', ['app' => 'addressbook', 'id' => $GLOBALS['egw_info']['user']['person_id']]);
		$this->assertSame('', $merged, 'nothing merged without run rights');
		$this->assertNotEmpty($message, 'the user is told why');
	}

	public function testOwnContactNeedsNoRights()
	{
		unset($GLOBALS['egw_info']['user']['apps']['addressbook']);
		[$merged] = $this->fill('{{n_fn}}', ['app' => 'user', 'id' => '']);
		$this->assertNotSame('', trim($merged), 'the user\'s own contact is always merged');
	}
}
