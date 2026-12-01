<?php
/**
 * EGroupware Api: marking a contact deleted needs the DELETE right, whoever saves it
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
 * A contact of type "D" is a deleted one. Saving a contact with that type, eg. through the list's
 * "Type" action, must need the same DELETE right as deleting it - EDIT alone is not enough.
 *
 * The contact is in another user's addressbook, and that user grants the test user EDIT, with
 * or without DELETE.
 */
class ContactsMarkDeletedRightsTest extends \EGroupware\Api\AppTest
{
	use AclFixtureTrait;

	protected $owner;
	protected $contact_id;

	protected function setUp() : void
	{
		parent::setUp();
		$this->owner = $this->otherAccountId();
		$contact = [
			'n_family' => 'ContactsMarkDeletedRightsTest',
			'owner'    => $this->owner,
		];
		$this->contact_id = (int)(new Contacts())->save($contact, true);	// ignore ACL: it is the other user's
		$this->assertNotEmpty($this->contact_id, 'could not create the test contact');
	}

	protected function tearDown() : void
	{
		$this->restoreAclFixtures();
		$this->purgeFixtureContacts($this->contact_id ? [$this->contact_id] : []);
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

	protected function tid() : ?string
	{
		return $GLOBALS['egw']->db->select('egw_addressbook', 'contact_tid',
			['contact_id' => $this->contact_id], __LINE__, __FILE__, false, '', 'addressbook')->fetchColumn() ?: null;
	}

	/**
	 * Contacts for the test user, after the owner granted the given rights
	 */
	protected function grantedContacts(int $rights) : Contacts
	{
		$this->grantToCurrentUser('addressbook', $this->owner, $rights);
		return new Contacts();	// reads the grants
	}

	public function testMarkingDeletedNeedsDeleteRight()
	{
		$contacts = $this->grantedContacts(Acl::READ|Acl::EDIT);
		$contact = $contacts->read($this->contact_id);
		$this->assertNotEmpty($contact, 'fixture: the granted contact must be readable');
		$contact['tid'] = Contacts::DELETED_TYPE;

		$this->assertFalse($contacts->save($contact), 'EDIT alone must not mark a contact deleted');
		$this->assertSame('n', $this->tid());
	}

	public function testEditingWithoutDeleteRightStillWorks()
	{
		$contacts = $this->grantedContacts(Acl::READ|Acl::EDIT);
		$contact = $contacts->read($this->contact_id);
		$contact['n_given'] = 'Changed';

		$this->assertNotEmpty($contacts->save($contact), 'EDIT must still save other changes');
		$this->assertSame('n', $this->tid());
	}

	public function testMarkingDeletedWithDeleteRightWorks()
	{
		$contacts = $this->grantedContacts(Acl::READ|Acl::EDIT|Acl::DELETE);
		$contact = $contacts->read($this->contact_id);
		$contact['tid'] = Contacts::DELETED_TYPE;

		$this->assertNotEmpty($contacts->save($contact));
		$this->assertSame(Contacts::DELETED_TYPE, $this->tid());
	}
}
