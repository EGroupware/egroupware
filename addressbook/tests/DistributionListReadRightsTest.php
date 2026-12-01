<?php
/**
 * EGroupware Api: only contacts the user may read are added to a distribution list
 *
 * @link https://www.egroupware.org
 * @package addressbook
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Addressbook;

require_once realpath(__DIR__.'/../../api/tests/AppTest.php');
require_once realpath(__DIR__.'/../../api/tests/AclFixtureTrait.php');

use EGroupware\Api\Acl;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\Contacts;

/**
 * Contacts::add2list() needs the EDIT right on the list, and adds only the contacts the user may
 * read - a list must not take in contact ids from addressbooks the user has no access to.
 */
class DistributionListReadRightsTest extends \EGroupware\Api\AppTest
{
	use AclFixtureTrait;

	protected $contacts;
	protected $contact_ids = [];
	protected $list_id;

	protected function setUp() : void
	{
		parent::setUp();
		$this->contacts = new Contacts();
	}

	protected function tearDown() : void
	{
		$this->restoreAclFixtures();
		if ($this->list_id) (new Contacts())->delete_list($this->list_id);
		$this->purgeFixtureContacts($this->contact_ids);
		parent::tearDown();
	}

	/**
	 * Remove fixture contacts directly: they belong to another user, so the test user may not
	 */
	protected function purgeFixtureContacts(array $ids) : void
	{
		if (!$ids) return;
		foreach(['egw_addressbook_extra', 'egw_addressbook2list', 'egw_addressbook'] as $table)
		{
			$GLOBALS['egw']->db->delete($table, ['contact_id' => $ids], __LINE__, __FILE__, 'addressbook');
		}
	}

	protected function makeContact(int $owner) : int
	{
		$contact = ['n_family' => 'DistributionListReadRightsTest', 'owner' => $owner];
		$id = $this->contacts->save($contact, true);	// ignore ACL: the other owner's one is not ours
		$this->assertNotEmpty($id, 'could not create the test contact');
		return $this->contact_ids[] = (int)$id;
	}

	protected function members() : array
	{
		$lists = $this->contacts->read_distributionlist($this->contact_ids);
		$members = [];
		foreach($lists as $contact_id => $contact_lists)
		{
			if (isset($contact_lists[$this->list_id])) $members[] = (int)$contact_id;
		}
		sort($members);
		return $members;
	}

	/**
	 * The other user's contact, with the given grant to the test user, and a list of the test user
	 */
	protected function fixture(int $rights) : array
	{
		$owner = $this->otherAccountId();
		$this->grantToCurrentUser('addressbook', $owner, $rights);
		$mine = $this->makeContact($GLOBALS['egw_info']['user']['account_id']);
		$foreign = $this->makeContact($owner);
		$this->contacts = new Contacts();	// reads the grants

		$this->list_id = $this->contacts->add_list('DistributionListReadRightsTest '.bin2hex(random_bytes(3)),
			$GLOBALS['egw_info']['user']['account_id']);
		$this->assertNotEmpty($this->list_id, 'could not create the test list');
		return [$mine, $foreign];
	}

	public function testUnreadableContactIsNotAdded()
	{
		[$mine, $foreign] = $this->fixture(0);	// the other user grants nothing
		$this->assertFalse((bool)$this->contacts->check_perms(Acl::READ, $foreign),
			'fixture: the foreign contact must not be readable');

		$this->contacts->add2list([$mine, $foreign], $this->list_id);

		$this->assertSame([$mine], $this->members(), 'only the readable contact may be added');
	}

	public function testGrantedContactIsAdded()
	{
		[$mine, $foreign] = $this->fixture(Acl::READ);

		$this->contacts->add2list([$mine, $foreign], $this->list_id);

		$expected = [$mine, $foreign];
		sort($expected);
		$this->assertSame($expected, $this->members(), 'a contact the user may read is added');
	}
}
