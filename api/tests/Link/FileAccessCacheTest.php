<?php
/**
 * EGroupware Api: test the per-request cache of Link::file_access()
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Link;

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;

require_once realpath(__DIR__.'/../LoggedInTest.php');
require_once realpath(__DIR__.'/../AclFixtureTrait.php');

/**
 * Link::file_access() caches its verdicts per app:id, so the order of checks must not change them
 *
 * A failed check only proves the user lacks the right asked for. A user who may read but not edit
 * an entry fails an Acl::EDIT check, and a following Acl::READ check of the same entry must still
 * be granted - eg. a writable share of an entry is refused, a read-only one is not.
 *
 * The entry is a contact owned by a fresh test account, which grants the current user Acl::READ
 * on its addressbook through a real ACL row.
 */
class FileAccessCacheTest extends LoggedInTest
{
	use AclFixtureTrait;

	/**
	 * contact_ids created by this test, to delete in tearDown
	 *
	 * @var int[]
	 */
	protected $contacts = [];

	protected function tearDown() : void
	{
		$ab = new Api\Contacts();
		foreach($this->contacts as $id)
		{
			$ab->delete($id, true, null, true);
		}
		$this->contacts = [];

		$this->restoreAclFixtures();
		$this->coldCaches();

		parent::tearDown();
	}

	/**
	 * Drop every cached verdict and bo-object, so the next check reads the grants afresh
	 */
	protected function coldCaches() : void
	{
		Api\Cache::setSession(Api\Link::class, 'link_file_access_cache', null);
		Api\Link::init_static(true);
	}

	/**
	 * Create a contact of a fresh test account, which grants the current user $rights on its addressbook
	 *
	 * @param int $rights
	 * @return int contact_id
	 */
	protected function makeContactOfOtherUser(int $rights) : int
	{
		$owner = $this->otherAccountId();
		$contact = [
			'owner'    => $owner,
			'private'  => 0,
			'n_family' => 'FileAccessCache',
			'n_given'  => 'Test',
			'org_name' => 'test #'.$this->name(),
		];
		$ab = new Api\Contacts();
		$this->assertNotEmpty($id = $ab->save($contact, true), 'could not create contact fixture');
		$this->contacts[] = $id = is_array($id) ? $contact['id'] : $id;

		$this->grantToCurrentUser('addressbook', $owner, $rights);
		$this->coldCaches();

		return (int)$id;
	}

	/**
	 * The reported case: a failed EDIT check must not deny the READ check that follows it
	 */
	public function testReadGrantedAfterFailedEdit()
	{
		$id = $this->makeContactOfOtherUser(Acl::READ);

		$this->assertFalse(Api\Link::file_access('addressbook', $id, Acl::EDIT),
			'fixture: the current user must not be able to edit the contact');
		$this->assertTrue(Api\Link::file_access('addressbook', $id, Acl::READ),
			'a failed EDIT check must not make a READ check of the same entry fail');
	}

	/**
	 * ... the same with the READ check answered from the session cache of an earlier request
	 */
	public function testReadGrantedAfterFailedEditInEarlierRequest()
	{
		$id = $this->makeContactOfOtherUser(Acl::READ);

		$this->assertFalse(Api\Link::file_access('addressbook', $id, Acl::EDIT));
		Api\Link::save_session_cache();
		Api\Link::init_static(true);

		$this->assertTrue(Api\Link::file_access('addressbook', $id, Acl::READ),
			'a failed EDIT check must not persist as a READ denial');
	}

	/**
	 * Both orders have to give the same verdicts as asking each on its own
	 */
	public function testVerdictsDoNotDependOnOrder()
	{
		$id = $this->makeContactOfOtherUser(Acl::READ);

		$this->assertTrue(Api\Link::file_access('addressbook', $id, Acl::READ));
		$this->assertFalse(Api\Link::file_access('addressbook', $id, Acl::EDIT),
			'a cached READ grant must not be taken for an EDIT grant');
		$this->assertTrue(Api\Link::file_access('addressbook', $id, Acl::READ));
	}

	/**
	 * A user with EDIT gets READ too, from the cache of the EDIT check
	 */
	public function testEditGrantImpliesRead()
	{
		$id = $this->makeContactOfOtherUser(Acl::READ|Acl::EDIT);

		$this->assertTrue(Api\Link::file_access('addressbook', $id, Acl::EDIT));
		$this->assertTrue(Api\Link::file_access('addressbook', $id, Acl::READ));
	}

	/**
	 * A failed READ check still denies everything, also any later EDIT check
	 */
	public function testReadDenialDeniesEdit()
	{
		$id = $this->makeContactOfOtherUser(0);

		$this->assertFalse(Api\Link::file_access('addressbook', $id, Acl::READ),
			'fixture: the current user must not be able to read the contact');
		$this->assertFalse(Api\Link::file_access('addressbook', $id, Acl::EDIT));
		$this->assertFalse(Api\Link::file_access('addressbook', $id, Acl::READ));
	}

	/**
	 * A verdict primed by file_access_multiple() must not deny READ after a failed EDIT either
	 */
	public function testPrimedEntryReadGrantedAfterFailedEdit()
	{
		$id = $this->makeContactOfOtherUser(Acl::READ);

		Api\Link::file_access_multiple('addressbook', [$id]);
		$this->assertFalse(Api\Link::file_access('addressbook', $id, Acl::EDIT));
		$this->assertTrue(Api\Link::file_access('addressbook', $id, Acl::READ));
	}
}
