<?php
/**
 * EGroupware Addressbook: an entry-share link of a private contact, opened by a logged-in user
 *
 * @link https://www.egroupware.org
 * @package addressbook
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Addressbook\Access;

require_once __DIR__.'/../../../api/tests/LoggedInTest.php';
require_once __DIR__.'/../../../api/tests/AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;

/**
 * A logged-in user who opens an entry-share link gets the link's rights on that entry for the session, also on a
 * private contact the own grants do not open; other private contacts of the same owner stay closed.
 *
 * Owner and actor are fresh accounts in test groups only (not in Default). The owner grants the actor READ without
 * PRIVAT and shares one of two private contacts read-only. Opening the link is simulated by putting the share object
 * into $GLOBALS['egw']->sharing, as the share login does. Sharing entries is EPL only (stylite).
 */
class ContactEntryShareTest extends LoggedInTest
{
	use AclFixtureTrait;

	const APP = 'addressbook';

	/** @var int[] contacts to purge, with their shares */
	protected $ids = [];

	protected function setUp() : void
	{
		parent::setUp();
		if (!class_exists(\EGroupware\Stylite\Link\Sharing::class))
		{
			$this->markTestSkipped('Sharing entries is EPL only (stylite)');
		}
	}

	protected function tearDown() : void
	{
		$ids = array_unique($this->ids);
		$this->ids = [];
		try
		{
			$db = $GLOBALS['egw']->db;
			foreach($ids as $id)
			{
				$db->delete('egw_sharing', ['share_path' => self::APP."::$id"], __LINE__, __FILE__);
				Api\Link::unlink(0, self::APP, $id, '', '', '', false);
				foreach(['egw_addressbook_shared', 'egw_addressbook_extra', 'egw_addressbook2list', 'egw_addressbook'] as $table)
				{
					$db->delete($table, ['contact_id' => $id], __LINE__, __FILE__, self::APP);
				}
				$db->delete('egw_rag', ['rag_app' => self::APP, 'rag_app_id' => $id], __LINE__, __FILE__);
				$db->delete('egw_rag_fulltext', ['ft_app' => self::APP, 'ft_app_id' => $id], __LINE__, __FILE__);
				(new Api\Storage\History(self::APP))->delete($id);
			}
		}
		finally
		{
			$this->restoreAclFixtures();
			parent::tearDown();
		}
	}

	/**
	 * Create a private contact of the current user
	 */
	protected function makePrivate(string $name) : int
	{
		$bo = new \addressbook_bo();
		$contact = ['n_family' => $name, 'n_given' => 'ACL', 'owner' => $GLOBALS['egw_info']['user']['account_id'], 'private' => 1];
		$id = $bo->save($contact);
		$this->assertNotEmpty($id, "could not create $name: ".$bo->error);
		return $this->ids[] = (int)$id;
	}

	protected static function canRead(int $id) : bool
	{
		try
		{
			return (bool)(new \addressbook_bo())->read($id);
		}
		catch (Api\Exception\NoPermission $e)
		{
			return false;
		}
	}

	public function testLinkOpensSharedPrivateContactOnly()
	{
		$tag = 'acltest_'.bin2hex(random_bytes(3));
		$owner = $this->createTestAccount();
		$actor = $this->createTestAccount();
		$owner_group = $this->createTestGroup([$owner]);
		$actor_group = $this->createTestGroup([$actor]);
		$this->isolateTestAccount($owner, [$owner_group], [self::APP]);
		$this->isolateTestAccount($actor, [$actor_group], [self::APP]);

		[$shared, $other, $share] = $this->asTestAccount($owner, function() use ($tag)
		{
			$shared = $this->makePrivate("$tag shared");
			$other = $this->makePrivate("$tag other");
			$share = Api\Link\Sharing::create('', self::APP."::$shared", Api\Link\Sharing::READONLY, "$tag shared", []);
			return [$shared, $other, $share];
		});
		$this->assertNotEmpty($share['share_token'] ?? null, 'the owner shares its private contact');
		$this->setAcl(self::APP, $actor, $owner, Acl::READ);	// no PRIVAT

		$actual = $this->asTestAccount($actor, function() use ($shared, $other, $share)
		{
			$backup = $GLOBALS['egw']->sharing ?? null;
			unset($GLOBALS['egw']->sharing);
			try
			{
				$actual = ['before_link' => self::canRead($shared)];
				$row = $GLOBALS['egw']->db->select('egw_sharing', '*', ['share_id' => $share['share_id']], __LINE__, __FILE__)->fetch();
				$GLOBALS['egw']->sharing = [$row['share_token'] => Api\Sharing::factory($row)];
				$actual['shared_after_link'] = self::canRead($shared);
				$actual['other_after_link'] = self::canRead($other);
				return $actual;
			}
			finally
			{
				if (isset($backup))
				{
					$GLOBALS['egw']->sharing = $backup;
				}
				else
				{
					unset($GLOBALS['egw']->sharing);
				}
			}
		});
		$this->assertSame(['before_link' => false, 'shared_after_link' => true, 'other_after_link' => false], $actual);
	}
}
