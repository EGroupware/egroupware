<?php
/**
 * EGroupware Api: entry-share rights come from the share links opened in the session
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage link
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Link;

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\LoggedInTest;

require_once realpath(__DIR__.'/../LoggedInTest.php');
require_once realpath(__DIR__.'/../AclFixtureTrait.php');

/**
 * Entry-share rights come from the share links the session opened ($GLOBALS['egw']->sharing). Apps add
 * Sharing::session_rights() in their per-entry check, here Contacts::check_perms().
 *
 * Fixture: a fresh test account owns contacts X and Y; the current user has no grant on its addressbook.
 * Opening a link is simulated by putting the share object into $GLOBALS['egw']->sharing, as Sharing::login() does.
 */
class SharingSessionRightsTest extends LoggedInTest
{
	use Api\AclFixtureTrait;

	protected $owner;
	protected $contacts = [];
	protected $share_ids = [];
	protected $sharing_backup;

	protected function setUp() : void
	{
		parent::setUp();
		if ($this->name() !== 'testGplShareGrantsNothing' && !class_exists(\EGroupware\Stylite\Link\Sharing::class))
		{
			$this->markTestSkipped('Sharing entries is EPL only (stylite)');
		}
		$this->sharing_backup = $GLOBALS['egw']->sharing ?? null;
		unset($GLOBALS['egw']->sharing);

		$this->owner = $this->createTestAccount();
		foreach(['X', 'Y'] as $k)
		{
			$GLOBALS['egw']->db->insert('egw_addressbook', [
				'contact_owner' => $this->owner, 'contact_private' => 0, 'contact_tid' => 'n',
				'n_family' => "phpunit share $k", 'n_fn' => "phpunit share $k",
				'contact_created' => time(), 'contact_creator' => $this->owner, 'contact_modified' => time(),
			], false, __LINE__, __FILE__, 'api');
			$this->contacts[$k] = (int)$GLOBALS['egw']->db->get_last_insert_id('egw_addressbook', 'contact_id');
		}
	}

	protected function tearDown() : void
	{
		if (isset($this->sharing_backup))
		{
			$GLOBALS['egw']->sharing = $this->sharing_backup;
		}
		else
		{
			unset($GLOBALS['egw']->sharing);
		}
		foreach($this->share_ids as $id)
		{
			$GLOBALS['egw']->db->delete('egw_sharing', ['share_id' => $id], __LINE__, __FILE__);
		}
		foreach($this->contacts as $id)
		{
			$GLOBALS['egw']->db->delete('egw_addressbook', ['contact_id' => $id], __LINE__, __FILE__, 'api');
		}
		$this->restoreAclFixtures();
		parent::tearDown();
	}

	/**
	 * Create a share row for $app::$id and "open" its link in this session
	 */
	protected function openShare(string $app, int $id, bool $writable = false, ?string $expires = null, bool $files = false) : int
	{
		$token = bin2hex(random_bytes(12));
		$GLOBALS['egw']->db->insert('egw_sharing', [
			'share_token' => $token, 'share_path' => "$app::$id", 'share_owner' => $this->owner,
			'share_writable' => ($writable ? 1 : 0) | ($files ? Sharing::SHARE_FILES : 0), 'share_expires' => $expires,
			'share_created' => new Api\DateTime('now'), 'share_modified' => new Api\DateTime('now'),
		], false, __LINE__, __FILE__, 'api');
		$share_id = (int)$GLOBALS['egw']->db->get_last_insert_id('egw_sharing', 'share_id');
		$this->share_ids[] = $share_id;
		$share = $GLOBALS['egw']->db->select('egw_sharing', '*', ['share_id' => $share_id], __LINE__, __FILE__)->fetch();
		$sharing = $GLOBALS['egw']->sharing ?? [];	// asAdmin() in the fixture setup may have replaced $GLOBALS['egw']
		$sharing[$token] = Api\Sharing::factory($share);
		$GLOBALS['egw']->sharing = $sharing;
		return $share_id;
	}

	/**
	 * Same as openShare(), but stores share_path as "/apps/$app/$id" - the form
	 * Storage\Merge's "-files_only" share variant uses, see Link\Sharing::parse_path()
	 */
	protected function openShareApps(string $app, int $id, bool $writable = false, ?string $expires = null, bool $files = false) : int
	{
		$token = bin2hex(random_bytes(12));
		$GLOBALS['egw']->db->insert('egw_sharing', [
			'share_token' => $token, 'share_path' => "/apps/$app/$id", 'share_owner' => $this->owner,
			'share_writable' => ($writable ? 1 : 0) | ($files ? Sharing::SHARE_FILES : 0), 'share_expires' => $expires,
			'share_created' => new Api\DateTime('now'), 'share_modified' => new Api\DateTime('now'),
		], false, __LINE__, __FILE__, 'api');
		$share_id = (int)$GLOBALS['egw']->db->get_last_insert_id('egw_sharing', 'share_id');
		$this->share_ids[] = $share_id;
		$share = $GLOBALS['egw']->db->select('egw_sharing', '*', ['share_id' => $share_id], __LINE__, __FILE__)->fetch();
		$sharing = $GLOBALS['egw']->sharing ?? [];
		$sharing[$token] = Api\Sharing::factory($share);
		$GLOBALS['egw']->sharing = $sharing;
		return $share_id;
	}

	protected function canRead(int $contact_id) : bool
	{
		return (bool)(new Api\Contacts())->check_perms(Acl::READ, $contact_id, false, null, 0);
	}

	/**
	 * Sharing entries is EPL only: the GPL share class, used without stylite, grants nothing
	 */
	public function testGplShareGrantsNothing()
	{
		$share_id = $this->openShare('addressbook', $this->contacts['Y'], true);
		$share = $GLOBALS['egw']->db->select('egw_sharing', '*', ['share_id' => $share_id], __LINE__, __FILE__)->fetch();
		// the class Api\Sharing::factory() picks without stylite (its constructor is protected)
		$gpl = (new \ReflectionClass(Sharing::class))->newInstanceWithoutConstructor();
		(new \ReflectionProperty(Api\Sharing::class, 'share'))->setValue($gpl, $share);
		$GLOBALS['egw']->sharing = [$share['share_token'] => $gpl];

		$this->assertSame(0, Sharing::session_rights('addressbook', $this->contacts['Y']));
		$this->assertFalse($this->canRead($this->contacts['Y']));
	}

	public function testNoLinkGivesNothing()
	{
		$this->assertFalse((bool)(Sharing::session_rights('addressbook', $this->contacts['X']) & Acl::READ));
		$this->assertFalse($this->canRead($this->contacts['X']), 'control: no grant on the owner');
	}

	public function testLinkOpensOnlyItsOwnEntry()
	{
		$this->openShare('addressbook', $this->contacts['Y']);

		$this->assertTrue((bool)(Sharing::session_rights('addressbook', $this->contacts['Y']) & Acl::READ));
		$this->assertFalse((bool)(Sharing::session_rights('addressbook', $this->contacts['Y']) & Acl::EDIT), 'read-only link');
		$this->assertTrue($this->canRead($this->contacts['Y']));
		$this->assertFalse($this->canRead($this->contacts['X']), "Y's link must not open X");
		$this->assertFalse((bool)(Sharing::session_rights('infolog', $this->contacts['Y']) & Acl::READ), 'same id, other app');
	}

	public function testWritableLinkGivesEdit()
	{
		$this->openShare('addressbook', $this->contacts['Y'], true);
		$this->assertTrue((bool)(Sharing::session_rights('addressbook', $this->contacts['Y']) & Acl::EDIT));
		$this->assertFalse((bool)(Sharing::session_rights('addressbook', $this->contacts['Y']) & Acl::DELETE));
	}

	public function testExpiredLinkGivesNothing()
	{
		$share_id = $this->openShare('addressbook', $this->contacts['Y']);
		$this->assertTrue($this->canRead($this->contacts['Y']), 'control');

		$GLOBALS['egw']->db->update('egw_sharing', ['share_expires' => new Api\DateTime('-1 day')],
			['share_id' => $share_id], __LINE__, __FILE__);
		$this->assertFalse($this->canRead($this->contacts['Y']));
	}

	public function testDeletedLinkGivesNothingAndOtherLinkOfSameEntryKeepsWorking()
	{
		$first = $this->openShare('addressbook', $this->contacts['Y']);
		$this->openShare('addressbook', $this->contacts['Y']);

		Api\Sharing::delete($first);
		$this->assertTrue($this->canRead($this->contacts['Y']), 'second link of Y still open');

		$GLOBALS['egw']->sharing = array_slice($GLOBALS['egw']->sharing, 0, 1, true);	// only the deleted one
		$this->assertFalse($this->canRead($this->contacts['Y']));
	}

	public function testOnlyTheSessionUsersRights()
	{
		$this->openShare('addressbook', $this->contacts['Y']);

		$this->assertFalse((bool)(new Api\Contacts())->check_perms(Acl::READ, $this->contacts['Y'], false,
			$this->otherAccountIdNotOwner(), 0), 'check for another user must not use the session links');
	}

	/**
	 * ACL rows on the location "A<id>", which entry shares used to store, are not used any more
	 */
	public function testStoredEntryAclRowsGrantNothing()
	{
		$this->setAcl('addressbook', 'A'.$this->contacts['X'], $GLOBALS['egw_info']['user']['account_id'], Acl::READ|Acl::EDIT);
		$this->assertFalse($this->canRead($this->contacts['X']));
	}

	/**
	 * Access to the entry's files in the /apps file storage, as filemanager, WebDAV and the link list check it
	 */
	protected function filesAccess(int $contact_id, int $check) : bool
	{
		$wrapper = new Api\Vfs\Links\StreamWrapper();
		return (bool)$wrapper->check_extended_acl(Api\Vfs\Links\StreamWrapper::PREFIX.'/apps/addressbook/'.$contact_id, $check);
	}

	/**
	 * A link shared without the entry's files opens the entry, not its files: also when the entry was checked before
	 * in the same request, and also for a writable link, which still allows to add links to the entry
	 */
	public function testEntryOnlyLinkOpensNoFiles()
	{
		$this->openShare('addressbook', $this->contacts['Y'], true);

		$this->assertTrue($this->canRead($this->contacts['Y']), 'the entry');
		$this->assertTrue(Api\Link::file_access('addressbook', $this->contacts['Y'], Acl::EDIT), 'entry level, eg. adding a link');
		$this->assertFalse($this->filesAccess($this->contacts['Y'], Api\Vfs::READABLE), 'files not shared: no read');
		$this->assertFalse($this->filesAccess($this->contacts['Y'], Api\Vfs::WRITABLE), 'files not shared: no write');
		$this->assertTrue(Api\Link::file_access('addressbook', $this->contacts['Y'], Acl::READ), 'entry level again');
	}

	public function testLinkWithFilesOpensFiles()
	{
		$this->openShare('addressbook', $this->contacts['Y'], false, null, true);
		$this->assertTrue($this->filesAccess($this->contacts['Y'], Api\Vfs::READABLE));
		$this->assertFalse($this->filesAccess($this->contacts['Y'], Api\Vfs::WRITABLE), 'read-only link');
		$this->assertFalse($this->filesAccess($this->contacts['X'], Api\Vfs::READABLE), 'other entry');

		$this->openShare('addressbook', $this->contacts['X'], true, null, true);
		$this->assertTrue($this->filesAccess($this->contacts['X'], Api\Vfs::WRITABLE), 'writable link with files');
	}

	/**
	 * A share stored as "/apps/<app>/<id>" (Storage\Merge's "-files_only" variant, eg. a tracker
	 * notification attachment link) must grant the same rights as the equivalent "<app>::<id>" share
	 */
	public function testAppsPathFormatOpensEntrySameAsDoubleColon()
	{
		$this->openShareApps('addressbook', $this->contacts['Y']);

		$this->assertTrue((bool)(Sharing::session_rights('addressbook', $this->contacts['Y']) & Acl::READ));
		$this->assertTrue($this->canRead($this->contacts['Y']));
		$this->assertFalse($this->canRead($this->contacts['X']), "Y's link must not open X");
	}

	/**
	 * Same as testLinkWithFilesOpensFiles(), but for the "/apps/<app>/<id>" path format
	 */
	public function testAppsPathFormatWithFilesOpensFiles()
	{
		$this->openShareApps('addressbook', $this->contacts['Y'], false, null, true);

		$this->assertTrue($this->filesAccess($this->contacts['Y'], Api\Vfs::READABLE));
		$this->assertFalse($this->filesAccess($this->contacts['Y'], Api\Vfs::WRITABLE), 'read-only link');
		$this->assertFalse($this->filesAccess($this->contacts['X'], Api\Vfs::READABLE), 'other entry');
	}

	/**
	 * check_path() (used by the periodic cleanup of shares whose path no longer exists) must
	 * recognize the "/apps/<app>/<id>" path form too, not treat it as a dangling share
	 */
	public function testCheckPathRecognizesAppsPathFormat()
	{
		$share_id = $this->openShareApps('addressbook', $this->contacts['Y']);
		$share = $GLOBALS['egw']->db->select('egw_sharing', '*', ['share_id' => $share_id], __LINE__, __FILE__)->fetch();

		$check_path = new \ReflectionMethod(Sharing::class, 'check_path');
		$check_path->setAccessible(true);
		$this->assertTrue($check_path->invoke(null, $share), 'an existing entry must not be reported as a missing path');
	}

	/**
	 * after_login() must grant the entry's OWN app for the "/apps/<app>/<id>" path form, not a
	 * bogus app named after the whole path
	 */
	public function testAfterLoginGrantsRealAppForAppsPathFormat()
	{
		$share_id = $this->openShareApps('addressbook', $this->contacts['Y']);
		$share = $GLOBALS['egw']->db->select('egw_sharing', '*', ['share_id' => $share_id], __LINE__, __FILE__)->fetch();

		$apps_backup = $GLOBALS['egw_info']['user']['apps'];
		try
		{
			$after_login = new \ReflectionMethod(Sharing::class, 'after_login');
			$after_login->setAccessible(true);
			$after_login->invoke(null, $share);

			$this->assertArrayHasKey('addressbook', $GLOBALS['egw_info']['user']['apps']);
			$this->assertArrayNotHasKey('/apps/addressbook/'.$this->contacts['Y'], $GLOBALS['egw_info']['user']['apps']);
		}
		finally
		{
			$GLOBALS['egw_info']['user']['apps'] = $apps_backup;
		}
	}

	/**
	 * Creating a writable link needs edit rights
	 */
	public function testWritableLinkNeedsEditRights()
	{
		$this->grantToCurrentUser('addressbook', $this->owner, Acl::READ);
		$path = 'addressbook::'.$this->contacts['X'];

		// read-only first: a failed EDIT check is cached as "no access" for the rest of the request
		$share = Sharing::create('', $path, Sharing::READONLY, 'X', []);
		$this->share_ids[] = (int)$share['share_id'];
		$this->assertNotEmpty($share['share_token'], 'READ allows a read-only link');

		try
		{
			$share = Sharing::create('', $path, Sharing::WRITABLE, 'X', [], ['share_writable' => 1]);
			$this->share_ids[] = (int)$share['share_id'];
			$this->fail('a writable link must need EDIT rights');
		}
		catch (Api\Exception\NoPermission $e)
		{
			// expected
		}
	}

	/**
	 * An app without a "file_access" hook can not prove edit rights: a writable link only needs read access there
	 */
	public function testWritableLinkOfAppWithoutFileAccessHook()
	{
		$app = 'phpunitnohook';
		Api\Link::$app_register[$app] = ['title' => [self::class, 'fakeTitle']];
		try
		{
			$share = Sharing::create('', "$app::42", Sharing::WRITABLE, 'fake', [], ['share_writable' => 1]);
			$this->share_ids[] = (int)$share['share_id'];
			$this->assertNotEmpty($share['share_token'], 'writable link of an app without file_access hook');

			unset(Api\Link::$app_register[$app]['title']);	// no title: not even readable
			try
			{
				$share = Sharing::create('', "$app::43", Sharing::WRITABLE, 'fake', [], ['share_writable' => 1]);
				$this->share_ids[] = (int)$share['share_id'];
				$this->fail('an entry that is not even readable must not be shared');
			}
			catch (Api\Exception\NoPermission $e)
			{
				// expected
			}
		}
		finally
		{
			unset(Api\Link::$app_register[$app]);
		}
	}

	public static function fakeTitle($id)
	{
		return "fake $id";
	}

	protected function otherAccountIdNotOwner() : int
	{
		return $this->createTestAccount();
	}
}
