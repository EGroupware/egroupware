<?php
/**
 * EGroupware InfoLog: what another user's grants allow on their entries
 *
 * @link https://www.egroupware.org
 * @package infolog
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Infolog\Access;

require_once __DIR__.'/../../../api/tests/LoggedInTest.php';
require_once __DIR__.'/../../../api/tests/AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;

/**
 * One test per grant of the owner to the actor (or to a group of the actor), plus an actor who is admin but
 * holds no grant: every operation of the actor on the owner's entries, checked against the database.
 *
 * Owner, actor and a bystander are fresh accounts in test groups only (not in Default), so no grant of the
 * instance reaches them. Fixtures: a public and a private entry of the owner, a private entry of the bystander
 * (who grants nothing, so it is never readable for the actor: parent of sub-entries), and an own entry of the
 * actor, to re-parent.
 * Entries are purged in tearDown(), the accounts are deleted with their data.
 */
class InfologGrantsTest extends LoggedInTest
{
	use AclFixtureTrait;

	const APP = 'infolog';

	/** @var int[] entries to purge */
	protected $ids = [];

	protected function tearDown() : void
	{
		$ids = array_unique($this->ids);
		$this->ids = [];
		try
		{
			$db = $GLOBALS['egw']->db;
			if ($ids)
			{
				foreach($db->select('egw_infolog', 'info_id', ['info_id_parent' => $ids], __LINE__, __FILE__) as $row)
				{
					$ids[] = (int)$row['info_id'];
				}
			}
			foreach(array_unique($ids) as $id)
			{
				Api\Link::unlink(0, self::APP, $id, '', '', '', false);
				foreach(['egw_infolog_users', 'egw_infolog_extra', 'egw_infolog'] as $table)
				{
					$db->delete($table, ['info_id' => $id], __LINE__, __FILE__, self::APP);
				}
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
		return $GLOBALS['egw']->db->select('egw_infolog', 'info_id,info_owner,info_subject,info_access,info_status,info_id_parent',
			['info_id' => $id], __LINE__, __FILE__)->fetch();
	}

	/**
	 * Create an entry of the current user
	 */
	protected function make(string $subject, array $extra = []) : int
	{
		$info = $extra + ['info_subject' => $subject, 'info_des' => "description of $subject", 'info_type' => 'task',
			'info_status' => 'ongoing', 'info_owner' => $GLOBALS['egw_info']['user']['account_id'], 'info_access' => 'public'];
		$id = (new \infolog_bo())->write($info, true, true, true, true);
		$this->assertNotEmpty($id, "could not create $subject");
		return $this->ids[] = (int)$id;
	}

	/**
	 * Ids of the entries with this subject, also remembered for the purge
	 */
	protected function entriesWithSubject(string $subject) : array
	{
		$rows = $GLOBALS['egw']->db->select('egw_infolog', 'info_id,info_owner,info_id_parent', ['info_subject' => $subject],
			__LINE__, __FILE__)->GetAll();
		foreach($rows as $row)
		{
			$this->ids[] = (int)$row['info_id'];
		}
		return $rows;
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
			'create_for' => false, 'sub_of_unreadable' => false, 'reparent_under_unreadable' => false,
			'update' => false, 'make_public' => false, 'delete' => false,
		];
		$read = ['list' => true, 'read' => true, 'link_title' => true] + $none;
		$add = ['create_for' => true];
		// EDIT also allows creating entries owned by the grantor (infolog_bo::write() takes EDIT or ADD)
		$edit = ['update' => true, 'create_for' => true];
		$delete = ['delete' => true];
		$private = ['list_private' => true, 'read_private' => true, 'make_public' => true];
		return [
			'nothing'          => ['actor', 0, $none],
			'READ'             => ['actor', $R, $read],
			'READ+ADD'         => ['actor', $R|$A, $add + $read],
			'READ+EDIT'        => ['actor', $R|$E, $edit + $read],
			'READ+DELETE'      => ['actor', $R|$D, $delete + $read],
			'all but PRIVAT'   => ['actor', $R|$A|$E|$D, $add + $edit + $delete + $read],
			'all with PRIVAT'  => ['actor', $R|$A|$E|$D|$P, $private + $add + $edit + $delete + $read],
			'group READ'       => ['group', $R, $read],
			'group READ+EDIT'  => ['group', $R|$E, $edit + $read],
			'group READ+DELETE' => ['group', $R|$D, $delete + $read],
			// admin rights give no access to other users' entries
			'admin, no grant'  => ['admin', 0, $none],
		];
	}

	/**
	 * @param string $grantee 'actor' or 'group' (a group whose only member is the actor), or 'admin' (the actor
	 *  gets no grant, but the run right of the admin app)
	 * @param int $rights granted by the owner
	 * @param array $expected operation => allowed
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('grantProvider')]
	public function testGrant(string $grantee, int $rights, array $expected)
	{
		$tag = 'acltest_'.bin2hex(random_bytes(3));
		$owner = $this->createTestAccount();
		$actor = $this->createTestAccount();
		$bystander = $this->createTestAccount();
		$actor_group = $this->createTestGroup([$actor]);
		$other_group = $this->createTestGroup([$owner, $bystander]);
		$this->isolateTestAccount($owner, [$other_group], [self::APP]);
		$this->isolateTestAccount($bystander, [$other_group], [self::APP]);
		$this->isolateTestAccount($actor, [$actor_group], $grantee === 'admin' ? [self::APP, 'admin'] : [self::APP]);

		[$public, $private] = $this->asTestAccount($owner, fn() => [
			$this->make("$tag public"),
			$this->make("$tag private", ['info_access' => 'private']),
		]);
		// the bystander grants nothing: never readable for the actor
		$unreadable = $this->asTestAccount($bystander, fn() => $this->make("$tag unreadable", ['info_access' => 'private']));
		$this->assertSame('private', $this->dbRow($private)['info_access'], 'the private fixture must be stored private');
		$own = $this->asTestAccount($actor, fn() => $this->make("$tag own"));

		if ($rights)
		{
			$this->setAcl(self::APP, $grantee === 'group' ? $actor_group : $actor, $owner, $rights);
		}
		if ($grantee === 'admin')
		{
			$this->assertTrue($this->asTestAccount($actor, fn() => !empty($GLOBALS['egw_info']['user']['apps']['admin'])),
				'the actor must be admin');
		}

		$actual = $this->asTestAccount($actor, function() use ($owner, $actor, $tag, $public, $private, $unreadable, $own)
		{
			$list = function() use ($owner)
			{
				$query = ['start' => 0, 'num_rows' => 100, 'filter' => '', 'col_filter' => ['info_owner' => $owner],
					'order' => 'info_id', 'sort' => 'DESC'];
				return array_map('intval', array_keys((array)(new \infolog_bo())->search($query)));
			};
			$actual = [];
			$actual['list'] = self::attempt(fn() => in_array($public, $list()));
			$actual['list_private'] = self::attempt(fn() => in_array($private, $list()));
			$actual['read'] = self::attempt(fn() => (new \infolog_bo())->read($public));
			$actual['read_private'] = self::attempt(fn() => (new \infolog_bo())->read($private));
			$actual['link_title'] = self::attempt(fn() => Api\Link::title(self::APP, $public));

			$actual['create_for'] = self::attempt(function() use ($owner, $tag)
			{
				$info = ['info_subject' => "$tag created for owner", 'info_type' => 'task', 'info_owner' => $owner, 'info_status' => 'ongoing'];
				(new \infolog_bo())->write($info, true, true, true, true);
				return in_array($owner, array_map('intval', array_column($this->entriesWithSubject("$tag created for owner"), 'info_owner')));
			});
			$actual['sub_of_unreadable'] = self::attempt(function() use ($actor, $tag, $unreadable)
			{
				$info = ['info_subject' => "$tag sub-entry", 'info_type' => 'task', 'info_owner' => $actor,
					'info_id_parent' => $unreadable, 'info_status' => 'ongoing'];
				(new \infolog_bo())->write($info, true, true, true, true);
				return in_array($unreadable, array_map('intval', array_column($this->entriesWithSubject("$tag sub-entry"), 'info_id_parent')));
			});
			// an existing own entry moved under a parent the actor can not read
			$actual['reparent_under_unreadable'] = self::attempt(function() use ($own, $unreadable)
			{
				$bo = new \infolog_bo();
				$info = $bo->read($own);
				$info['info_id_parent'] = $unreadable;
				$bo->write($info, true, true, true, true);
				return (int)$this->dbRow($own)['info_id_parent'] === $unreadable;
			});
			$actual['update'] = self::attempt(function() use ($public, $tag)
			{
				$bo = new \infolog_bo();
				$info = $bo->read($public) ?: ['info_id' => $public];
				$info['info_subject'] = "$tag public updated";
				$bo->write($info, true, true, true, true);
				return $this->dbRow($public)['info_subject'] === "$tag public updated";
			});
			$actual['make_public'] = self::attempt(function() use ($private)
			{
				$bo = new \infolog_bo();
				$info = $bo->read($private) ?: ['info_id' => $private];
				$info['info_access'] = 'public';
				$bo->write($info, true, true, true, true);
				return $this->dbRow($private)['info_access'] === 'public';
			});
			$actual['delete'] = self::attempt(function() use ($public)
			{
				(new \infolog_bo())->delete($public, false, false, true);
				$row = $this->dbRow($public);
				return !$row || $row['info_status'] === 'deleted';
			});
			return $actual;
		});

		ksort($expected);
		ksort($actual);
		$this->assertSame($expected, $actual);
	}

	/**
	 * The actor, or a group of the actor, is made responsible for one private entry of the owner, but holds no grant
	 *
	 * Being made responsible shares that one entry: the actor reads and lists it and may change its status, without
	 * a PRIVAT grant. The owner's other private entry stays hidden, and the delegated entry can not be made public,
	 * as info_access is not among the fields a responsible user may change.
	 *
	 * @param string $responsible 'actor', or 'group' (a group whose only member is the actor)
	 */
	#[\PHPUnit\Framework\Attributes\TestWith(['actor'])]
	#[\PHPUnit\Framework\Attributes\TestWith(['group'])]
	public function testResponsibleForPrivateEntry(string $responsible)
	{
		$tag = 'acltest_'.bin2hex(random_bytes(3));
		$owner = $this->createTestAccount();
		$actor = $this->createTestAccount();
		$actor_group = $this->createTestGroup([$actor]);
		$owner_group = $this->createTestGroup([$owner]);
		$this->isolateTestAccount($owner, [$owner_group], [self::APP]);
		$this->isolateTestAccount($actor, [$actor_group], [self::APP]);

		[$delegated, $other] = $this->asTestAccount($owner, fn() => [
			$this->make("$tag delegated", ['info_access' => 'private',
				'info_responsible' => [$responsible === 'group' ? $actor_group : $actor]]),
			$this->make("$tag other private", ['info_access' => 'private']),
		]);
		$this->assertSame('private', $this->dbRow($delegated)['info_access'], 'the delegated fixture must be stored private');

		$actual = $this->asTestAccount($actor, function() use ($owner, $delegated, $other)
		{
			$list = function() use ($owner)
			{
				$query = ['start' => 0, 'num_rows' => 100, 'filter' => '', 'col_filter' => ['info_owner' => $owner],
					'order' => 'info_id', 'sort' => 'DESC'];
				return array_map('intval', array_keys((array)(new \infolog_bo())->search($query)));
			};
			$actual = [];
			$actual['list_delegated'] = self::attempt(fn() => in_array($delegated, $list()));
			$actual['read_delegated'] = self::attempt(fn() => (new \infolog_bo())->read($delegated));
			$actual['list_other_private'] = self::attempt(fn() => in_array($other, $list()));
			$actual['read_other_private'] = self::attempt(fn() => (new \infolog_bo())->read($other));
			$actual['set_status'] = self::attempt(function() use ($delegated)
			{
				$bo = new \infolog_bo();
				$info = $bo->read($delegated) ?: ['info_id' => $delegated];
				$info['info_status'] = 'done';
				$bo->write($info, true, true, true, true);
				return $this->dbRow($delegated)['info_status'] === 'done';
			});
			$actual['make_public'] = self::attempt(function() use ($delegated)
			{
				$bo = new \infolog_bo();
				$info = $bo->read($delegated) ?: ['info_id' => $delegated];
				$info['info_access'] = 'public';
				$bo->write($info, true, true, true, true);
				return $this->dbRow($delegated)['info_access'] === 'public';
			});
			return $actual;
		});

		$expected = [
			'list_delegated' => true, 'read_delegated' => true, 'set_status' => true,
			'list_other_private' => false, 'read_other_private' => false, 'make_public' => false,
		];
		ksort($expected);
		ksort($actual);
		$this->assertSame($expected, $actual);
	}
}
