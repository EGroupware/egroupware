<?php
/**
 * InfoLog: an entry-share link opened in the session grants access to that entry only
 *
 * @link https://www.egroupware.org
 * @package infolog
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Infolog;

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\LoggedInTest;

require_once realpath(__DIR__.'/../../api/tests/LoggedInTest.php');
require_once realpath(__DIR__.'/../../api/tests/AclFixtureTrait.php');

/**
 * infolog_bo::check_access() takes the rights to a shared entry from the share links opened in the session
 * (Api\Link\Sharing::session_rights()).
 *
 * Fixture: a fresh test account owns public entries X and Y; the current user has no grant on its InfoLog.
 * Opening a link is simulated by putting the share object into $GLOBALS['egw']->sharing, as Sharing::login() does.
 */
class EntryShareAccessTest extends LoggedInTest
{
	use Api\AclFixtureTrait;

	protected $owner;
	protected $entries = [];
	protected $share_ids = [];
	protected $sharing_backup;
	/** @var \infolog_bo */
	protected $bo;

	protected function setUp() : void
	{
		parent::setUp();
		if (!class_exists(\EGroupware\Stylite\Link\Sharing::class))
		{
			$this->markTestSkipped('Sharing entries is EPL only (stylite)');
		}
		$this->sharing_backup = $GLOBALS['egw']->sharing ?? null;
		unset($GLOBALS['egw']->sharing);

		$this->owner = $this->createTestAccount();
		foreach(['X', 'Y'] as $k)
		{
			$GLOBALS['egw']->db->insert('egw_infolog', [
				'info_owner' => $this->owner, 'info_access' => 'public', 'info_type' => 'task', 'info_status' => 'not-started',
				'info_subject' => "phpunit share $k", 'info_datemodified' => time(), 'info_created' => time(),
			], false, __LINE__, __FILE__, 'infolog');
			$this->entries[$k] = (int)$GLOBALS['egw']->db->get_last_insert_id('egw_infolog', 'info_id');
		}
		$this->bo = new \infolog_bo();
		$this->reset();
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
		foreach($this->entries as $id)
		{
			$GLOBALS['egw']->db->delete('egw_infolog', ['info_id' => $id], __LINE__, __FILE__, 'infolog');
		}
		$this->reset();
		$this->restoreAclFixtures();
		parent::tearDown();
	}

	/**
	 * Clear infolog_bo's access cache
	 *
	 * There is no infolog_bo when setUp() skipped the test before creating it, and tearDown() still runs then.
	 */
	protected function reset() : void
	{
		$this->bo?->init();
	}

	protected function openShare(int $info_id, bool $writable = false, bool $files = false) : int
	{
		$token = bin2hex(random_bytes(12));
		$GLOBALS['egw']->db->insert('egw_sharing', [
			'share_token' => $token, 'share_path' => "infolog::$info_id", 'share_owner' => $this->owner,
			'share_writable' => ($writable ? 1 : 0) | ($files ? Api\Link\Sharing::SHARE_FILES : 0),
			'share_created' => new Api\DateTime('now'), 'share_modified' => new Api\DateTime('now'),
		], false, __LINE__, __FILE__, 'api');
		$share_id = (int)$GLOBALS['egw']->db->get_last_insert_id('egw_sharing', 'share_id');
		$this->share_ids[] = $share_id;
		$share = $GLOBALS['egw']->db->select('egw_sharing', '*', ['share_id' => $share_id], __LINE__, __FILE__)->fetch();
		$sharing = $GLOBALS['egw']->sharing ?? [];
		$sharing[$token] = Api\Sharing::factory($share);
		$GLOBALS['egw']->sharing = $sharing;
		$this->reset();
		return $share_id;
	}

	protected function can(string $k, int $rights) : bool
	{
		return (bool)$this->bo->check_access($this->entries[$k], $rights);
	}

	public function testReadOnlyLinkOpensOnlyItsOwnEntry()
	{
		$this->assertFalse($this->can('Y', Acl::READ), 'control: no grant on the owner');

		$this->openShare($this->entries['Y']);
		$this->assertTrue($this->can('Y', Acl::READ));
		$this->assertFalse($this->can('Y', Acl::EDIT), 'read-only link');
		$this->assertFalse($this->can('Y', Acl::DELETE));
		$this->assertFalse($this->can('X', Acl::READ), "Y's link must not open X");
	}

	public function testWritableLinkGivesEdit()
	{
		$this->openShare($this->entries['Y'], true);
		$this->assertTrue($this->can('Y', Acl::EDIT));
		$this->assertFalse($this->can('Y', Acl::DELETE));
	}

	public function testExpiredLinkGivesNothing()
	{
		$share_id = $this->openShare($this->entries['Y']);
		$GLOBALS['egw']->db->update('egw_sharing', ['share_expires' => new Api\DateTime('-1 day')],
			['share_id' => $share_id], __LINE__, __FILE__);
		$this->reset();
		$this->assertFalse($this->can('Y', Acl::READ));
	}

	protected function filesAccess(string $k, int $check) : bool
	{
		$wrapper = new Api\Vfs\Links\StreamWrapper();
		return (bool)$wrapper->check_extended_acl(Api\Vfs\Links\StreamWrapper::PREFIX.'/apps/infolog/'.$this->entries[$k], $check);
	}

	/**
	 * The entry checked first must not make its files accessible (infolog_bo caches access per entry)
	 */
	public function testEntryOnlyLinkOpensNoFiles()
	{
		// Link::file_access() runs the hook on its own infolog_bo, whose constructor clears the access cache:
		// create it now, as in a request that used it before, so the cache of the entry check below survives
		$this->filesAccess('X', Api\Vfs::READABLE);
		$this->openShare($this->entries['Y'], true);
		$this->assertTrue($this->can('Y', Acl::READ));
		$this->assertTrue($this->can('Y', Acl::EDIT));
		$this->assertFalse($this->filesAccess('Y', Api\Vfs::READABLE), 'files not shared');
		$this->assertFalse($this->filesAccess('Y', Api\Vfs::WRITABLE), 'files not shared');

		$this->openShare($this->entries['X'], false, true);
		$this->assertTrue($this->can('X', Acl::READ));
		$this->assertTrue($this->filesAccess('X', Api\Vfs::READABLE), 'files shared');
		$this->assertFalse($this->filesAccess('X', Api\Vfs::WRITABLE), 'read-only link');
	}

	public function testNotForAnotherUser()
	{
		$this->openShare($this->entries['Y']);
		$this->assertFalse((bool)$this->bo->check_access($this->entries['Y'], Acl::READ, 0, $this->createTestAccount()));
	}
}
