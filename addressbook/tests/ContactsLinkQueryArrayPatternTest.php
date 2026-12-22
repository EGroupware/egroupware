<?php
/**
 * EGroupware Addressbook: regression test for Contacts::link_query() rejecting an array pattern
 *
 * @link https://www.egroupware.org
 * @package addressbook
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

require_once __DIR__.'/../../api/tests/LoggedInTest.php';

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;

/**
 * Contacts::link_query() (the "Link to ..." widget's search box, reached via Api\Link::query())
 * special-cased `is_array($pattern) ? $pattern['search'] : $pattern`, then let that value's own
 * KEYS reach Storage\Base::parse_search() as search columns with no further ACL check. A
 * non-admin choosing those keys themselves could search by an arbitrary, possibly cross-table
 * (joined) column - eg. addressbook's own join of egw_accounts for the owner name lets a
 * non-admin probe egw_accounts.account_pwd's hash byte by byte via the boolean search-match
 * side-channel (discovered live by an external reporter, Amir).
 *
 * Fix: an array pattern (or its 'search' entry) that isn't itself a plain string is coerced to
 * '' before it ever reaches search() - same as a client simply not searching at all.
 */
class ContactsLinkQueryArrayPatternTest extends LoggedInTest
{
	private array $contact_ids = [];

	protected function tearDown() : void
	{
		$bo = new Api\Contacts();
		foreach ($this->contact_ids as $id)
		{
			$bo->delete($id);
		}
		$this->contact_ids = [];
		parent::tearDown();
	}

	private function saveContact(array $data = []) : int
	{
		$bo = new Api\Contacts();
		$id = $bo->save(array_merge([
			'n_family' => 'ContactsLinkQueryArrayPatternTest-'.uniqid(),
		], $data));
		$this->assertNotFalse($id, 'saving the fixture contact failed');
		$this->contact_ids[] = $id;
		return $id;
	}

	public function testMaliciousArrayPatternDoesNotNarrowOrThrow()
	{
		$id = $this->saveContact();

		$bo = new Api\Contacts();
		$options = array();
		$baseline = $bo->link_query('', $options);
		$this->assertArrayHasKey($id, $baseline, 'the fixture contact must be found by an unfiltered search');

		$bo = new Api\Contacts();
		$options = array();
		$result = $bo->link_query(array(
			'egw_accounts.account_pwd' => '{crypt}*',
		), $options);

		$this->assertSame(array_keys($baseline), array_keys($result),
			'a malicious array pattern must be neutralized into an unfiltered search ("" pattern), '.
			'never used as column=>value search criteria');
	}

	public function testMaliciousSearchKeyedArrayPatternDoesNotNarrowOrThrow()
	{
		$id = $this->saveContact();

		$bo = new Api\Contacts();
		$options = array();
		$baseline = $bo->link_query('', $options);
		$this->assertArrayHasKey($id, $baseline, 'the fixture contact must be found by an unfiltered search');

		$bo = new Api\Contacts();
		$options = array();
		$result = $bo->link_query(array(
			'search' => array('egw_accounts.account_pwd' => '{crypt}*'),
		), $options);

		$this->assertSame(array_keys($baseline), array_keys($result),
			'a malicious ["search" => [...]] pattern must be neutralized into an unfiltered search, '.
			'never used as column=>value search criteria');
	}
}
