<?php
/**
 * EGroupware Api: only admins may purge a deleted contact, unless the site allows users to
 *
 * @link https://www.egroupware.org
 * @package addressbook
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Addressbook;

require_once realpath(__DIR__.'/../../api/tests/AppTest.php');

use EGroupware\Api\Acl;
use EGroupware\Api\Contacts;

/**
 * Contacts::delete() purges a contact that is already marked deleted, so the DELETE right on such
 * a contact depends on the "history" site configuration: '' and 'history' keep it for admins,
 * 'userpurge' lets users purge it too.
 */
class ContactsPurgeRightsTest extends \EGroupware\Api\AppTest
{
	protected $had_admin;

	protected function setUp() : void
	{
		parent::setUp();
		$this->had_admin = $GLOBALS['egw_info']['user']['apps']['admin'] ?? null;
	}

	protected function tearDown() : void
	{
		if ($this->had_admin === null)
		{
			unset($GLOBALS['egw_info']['user']['apps']['admin']);
		}
		else
		{
			$GLOBALS['egw_info']['user']['apps']['admin'] = $this->had_admin;
		}
		parent::tearDown();
	}

	protected function canDelete(string $history, bool $admin, string $tid) : bool
	{
		if ($admin)
		{
			$GLOBALS['egw_info']['user']['apps']['admin'] = true;
		}
		else
		{
			unset($GLOBALS['egw_info']['user']['apps']['admin']);
		}
		$contacts = new Contacts();
		$prop = (new \ReflectionClass($contacts))->getProperty('delete_history');
		$prop->setAccessible(true);
		$prop->setValue($contacts, $history);

		// a contact in the user's own addressbook: they have every right on it
		$contact = array(
			'id'      => 1,
			'owner'   => $GLOBALS['egw_info']['user']['account_id'],
			'tid'     => $tid,
			'private' => 0,
		);
		return (bool)$contacts->check_perms(Acl::DELETE, $contact);
	}

	public function testUserCannotPurgeWithHistory()
	{
		$this->assertFalse($this->canDelete('history', false, Contacts::DELETED_TYPE));
	}

	public function testUserCanPurgeWithUserpurge()
	{
		$this->assertTrue($this->canDelete('userpurge', false, Contacts::DELETED_TYPE));
	}

	public function testAdminCanPurgeWithHistory()
	{
		$this->assertTrue($this->canDelete('history', true, Contacts::DELETED_TYPE));
	}

	public function testUserCanStillDeleteANormalContact()
	{
		$this->assertTrue($this->canDelete('history', false, 'n'));
	}
}
