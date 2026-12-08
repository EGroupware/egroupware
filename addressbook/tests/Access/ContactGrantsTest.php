<?php
/**
 * EGroupware Addressbook: what another user's grants allow on their contacts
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
 * One test per grant of the owner to the actor (or to a group of the actor): every operation of the actor on
 * the owner's contacts, checked against the database; the admin run right without a grant allows nothing.
 * Plus the owner filters of the contact search, which must not widen what the grants allow.
 *
 * Owner, actor and a bystander are fresh accounts in test groups only (not in Default), so no grant of the
 * instance reaches them. Fixtures: a public and a private contact of the owner, made by the owner.
 * Contacts are purged in tearDown(), the accounts are deleted with their data.
 */
class ContactGrantsTest extends LoggedInTest
{
	use AclFixtureTrait;

	const APP = 'addressbook';

	/** @var int[] contacts to purge */
	protected $ids = [];

	protected function tearDown() : void
	{
		$ids = array_unique($this->ids);
		$this->ids = [];
		try
		{
			$db = $GLOBALS['egw']->db;
			foreach($ids as $id)
			{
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

	protected function dbRow(int $id)
	{
		return $GLOBALS['egw']->db->select('egw_addressbook', 'contact_id,contact_owner,n_family,contact_private,contact_tid',
			['contact_id' => $id], __LINE__, __FILE__)->fetch();
	}

	/**
	 * Create a contact of the current user
	 */
	protected function make(string $name, array $extra = []) : int
	{
		$bo = new \addressbook_bo();
		$contact = $extra + ['n_family' => $name, 'n_given' => 'ACL', 'owner' => $GLOBALS['egw_info']['user']['account_id'],
			'email' => strtolower(str_replace(' ', '.', $name)).'@example.invalid'];
		$id = $bo->save($contact);
		$this->assertNotEmpty($id, "could not create $name: ".$bo->error);
		return $this->ids[] = (int)$id;
	}

	/**
	 * Ids of the contacts with this family name, also remembered for the purge
	 */
	protected function contactsNamed(string $name) : array
	{
		$rows = $GLOBALS['egw']->db->select('egw_addressbook', 'contact_id,contact_owner', ['n_family' => $name],
			__LINE__, __FILE__)->GetAll();
		foreach($rows as $row)
		{
			$this->ids[] = (int)$row['contact_id'];
		}
		return $rows;
	}

	/**
	 * Ids the current user finds with this search filter
	 */
	protected static function search(array $filter) : array
	{
		return array_map('intval', array_column((array)(new \addressbook_bo())->search('', ['id'], '', '', '', false, 'AND', false, $filter), 'id'));
	}

	/**
	 * Ids the current user finds through the link widget's search, with this filter
	 */
	protected static function linkSearch(string $pattern, array $filter) : array
	{
		Api\Json\Response::get()->initResponseArray();
		Api\Etemplate\Widget\Link::ajax_link_search(self::APP, '', $pattern, ['filter' => $filter]);
		$ids = [];
		foreach((array)Api\Json\Response::get()->returnResult() as $chunk)
		{
			if (($chunk['type'] ?? null) !== 'data') continue;
			foreach((array)$chunk['data'] as $row)
			{
				if (is_array($row) && isset($row['value'])) $ids[] = (int)$row['value'];
			}
		}
		return $ids;
	}

	/**
	 * Run an operation: true if it did what it tried, false if refused (NoPermission counts as refused)
	 */
	protected static function attempt(callable $operation) : bool
	{
		try
		{
			return (bool)$operation();
		}
		catch (Api\Exception\NoPermission $e)
		{
			return false;
		}
	}

	public static function grantProvider() : array
	{
		$R = Acl::READ; $A = Acl::ADD; $E = Acl::EDIT; $D = Acl::DELETE; $P = Acl::PRIVAT;
		$none = [
			'list' => false, 'list_private' => false, 'read' => false, 'read_private' => false, 'link_title' => false,
			'create_for' => false, 'update' => false, 'make_public' => false, 'delete' => false,
		];
		$read = ['list' => true, 'read' => true, 'link_title' => true] + $none;
		$add = ['create_for' => true];
		$edit = ['update' => true];
		// DELETE alone deletes: deleting marks the stored contact deleted, no EDIT needed
		$delete = ['delete' => true];
		// making a private contact public needs PRIVAT besides EDIT
		$private = ['list_private' => true, 'read_private' => true, 'make_public' => true];
		return [
			'nothing'           => ['actor', 0, $none],
			'READ'              => ['actor', $R, $read],
			'READ+ADD'          => ['actor', $R|$A, $add + $read],
			'READ+EDIT'         => ['actor', $R|$E, $edit + $read],
			'READ+DELETE'       => ['actor', $R|$D, $delete + $read],
			'all but PRIVAT'    => ['actor', $R|$A|$E|$D, $add + $edit + $delete + $read],
			'all with PRIVAT'   => ['actor', $R|$A|$E|$D|$P, $private + $add + $edit + $delete + $read],
			'group READ'        => ['group', $R, $read],
			'group READ+EDIT'   => ['group', $R|$E, $edit + $read],
			'group READ+DELETE' => ['group', $R|$D, $delete + $read],
			// the admin run right does not replace a grant of the owner
			'admin, no grant'   => ['admin', 0, $none],
		];
	}

	/**
	 * @param string $grantee 'actor', 'group' (a group whose only member is the actor) or 'admin' (the actor, also
	 *   holding the admin run right)
	 * @param int $rights granted by the owner
	 * @param array $expected operation => allowed
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('grantProvider')]
	public function testGrant(string $grantee, int $rights, array $expected)
	{
		$tag = 'acltest_'.bin2hex(random_bytes(3));
		$owner = $this->createTestAccount();
		$actor = $this->createTestAccount();
		$actor_group = $this->createTestGroup([$actor]);
		$owner_group = $this->createTestGroup([$owner]);
		$this->isolateTestAccount($owner, [$owner_group], [self::APP]);
		$this->isolateTestAccount($actor, [$actor_group], $grantee === 'admin' ? [self::APP, 'admin'] : [self::APP]);

		[$public, $private] = $this->asTestAccount($owner, fn() => [
			$this->make("$tag public"),
			$this->make("$tag private", ['private' => 1]),
		]);
		$this->assertSame(1, (int)$this->dbRow($private)['contact_private'], 'the private fixture must be stored private');

		if ($rights)
		{
			$this->setAcl(self::APP, $grantee === 'group' ? $actor_group : $actor, $owner, $rights);
		}

		$actual = $this->asTestAccount($actor, function() use ($owner, $tag, $public, $private)
		{
			$actual = [];
			$actual['list'] = self::attempt(fn() => in_array($public, self::search(['owner' => $owner])));
			$actual['list_private'] = self::attempt(fn() => in_array($private, self::search(['owner' => $owner])));
			$actual['read'] = self::attempt(fn() => (new \addressbook_bo())->read($public));
			$actual['read_private'] = self::attempt(fn() => (new \addressbook_bo())->read($private));
			$actual['link_title'] = self::attempt(fn() => Api\Link::title(self::APP, $public));

			$actual['create_for'] = self::attempt(function() use ($owner, $tag)
			{
				$contact = ['n_family' => "$tag created for owner", 'owner' => $owner];
				(new \addressbook_bo())->save($contact);
				return in_array($owner, array_map('intval', array_column($this->contactsNamed("$tag created for owner"), 'contact_owner')));
			});
			$actual['update'] = self::attempt(function() use ($public, $owner, $tag)
			{
				$bo = new \addressbook_bo();
				$contact = $bo->read($public) ?: ['id' => $public, 'owner' => $owner];
				$contact['n_family'] = "$tag public updated";
				$bo->save($contact);
				return $this->dbRow($public)['n_family'] === "$tag public updated";
			});
			// the submitted contact claims to be public: the stored, private one counts
			$actual['make_public'] = self::attempt(function() use ($private, $owner)
			{
				$bo = new \addressbook_bo();
				$contact = $bo->read($private) ?: ['id' => $private, 'owner' => $owner];
				$contact['private'] = 0;
				$bo->save($contact);
				return (int)$this->dbRow($private)['contact_private'] === 0;
			});
			$actual['delete'] = self::attempt(function() use ($public)
			{
				(new \addressbook_bo())->delete($public);
				$row = $this->dbRow($public);
				return !$row || $row['contact_tid'] === Api\Contacts::DELETED_TYPE;
			});
			return $actual;
		});

		ksort($expected);
		ksort($actual);
		$this->assertSame($expected, $actual);
	}

	/**
	 * An owner filter naming a readable addressbook and one without a grant returns only the readable one's
	 * contacts: through the contact search and through the link widget's search.
	 *
	 * The bystander grants the actor READ, the owner grants nothing.
	 */
	public function testOwnerFilterWithUngrantedAddressbookReturnsNothingOfIt()
	{
		$tag = 'acltest_'.bin2hex(random_bytes(3));
		$owner = $this->createTestAccount();
		$bystander = $this->createTestAccount();
		$actor = $this->createTestAccount();
		$actor_group = $this->createTestGroup([$actor]);
		$other_group = $this->createTestGroup([$owner, $bystander]);
		$this->isolateTestAccount($owner, [$other_group], [self::APP]);
		$this->isolateTestAccount($bystander, [$other_group], [self::APP]);
		$this->isolateTestAccount($actor, [$actor_group], [self::APP]);

		$owners = $this->asTestAccount($owner, fn() => $this->make("$tag owner"));
		$bystanders = $this->asTestAccount($bystander, fn() => $this->make("$tag bystander"));
		$this->setAcl(self::APP, $actor, $bystander, Acl::READ);

		[$search, $link_search] = $this->asTestAccount($actor, fn() => [
			self::search(['owner' => [$bystander, $owner]]),
			self::linkSearch($tag, ['owner' => [$bystander, $owner]]),
		]);
		$this->assertContains($bystanders, $search, 'control: the granted addressbook');
		$this->assertNotContains($owners, $search);
		$this->assertContains($bystanders, $link_search, 'control: the granted addressbook');
		$this->assertNotContains($owners, $link_search);
	}

	/**
	 * The "shared by" filter returns another user's shared contacts, public or private, only as far as the grants
	 * allow: nothing to an actor without any grant. The user who shared them lists them all, also when holding only
	 * the right to share into that addressbook.
	 */
	public function testSharedByFilterNeedsGrants()
	{
		$tag = 'acltest_'.bin2hex(random_bytes(3));
		$owner = $this->createTestAccount();
		$bystander = $this->createTestAccount();
		$actor = $this->createTestAccount();
		$actor_group = $this->createTestGroup([$actor]);
		$other_group = $this->createTestGroup([$owner, $bystander]);
		$this->isolateTestAccount($owner, [$other_group], [self::APP]);
		$this->isolateTestAccount($bystander, [$other_group], [self::APP]);
		$this->isolateTestAccount($actor, [$actor_group], [self::APP]);

		// the bystander lets the owner share contacts into its addressbook (and read it, to save the share)
		$this->setAcl(self::APP, $owner, $bystander, Acl::READ|Acl::CUSTOM1);
		$shared = [['shared_with' => $bystander, 'shared_by' => $owner, 'shared_writable' => 0]];
		[$public, $private] = $this->asTestAccount($owner, fn() => [
			$this->make("$tag shared public", ['shared' => $shared]),
			$this->make("$tag shared private", ['private' => 1, 'shared' => $shared]),
		]);
		$this->assertEquals(2, $GLOBALS['egw']->db->select('egw_addressbook_shared', 'COUNT(*)',
			['contact_id' => [$public, $private], 'shared_with' => $bystander, 'shared_deleted' => null], __LINE__, __FILE__)->fetchColumn(),
			'both fixtures must be shared into the bystander addressbook');
		$this->setAcl(self::APP, $owner, $bystander, Acl::CUSTOM1);

		[$search, $link_search] = $this->asTestAccount($actor, fn() => [
			self::search(['shared_by' => $owner]),
			self::linkSearch($tag, ['shared_by' => $owner]),
		]);
		$this->assertSame([], array_intersect([$public, $private], $search), 'contact search');
		$this->assertSame([], array_intersect([$public, $private], $link_search), 'link search');

		$own = $this->asTestAccount($owner, fn() => self::search(['shared_by' => $owner, 'owner' => $bystander]));
		$this->assertContains($public, $own, 'control: the owner lists its shares');
		$this->assertContains($private, $own, 'control: the owner lists its shares');
	}
}
