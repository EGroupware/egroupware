<?php
/**
 * EGroupware Timesheet: what another user's grants allow on their entries
 *
 * @link https://www.egroupware.org
 * @package timesheet
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Timesheet\Access;

require_once __DIR__.'/../../../api/tests/LoggedInTest.php';
require_once __DIR__.'/../../../api/tests/AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;

/**
 * One test per grant of the owner to the actor (or to a group of the actor): every operation of the actor on
 * the owner's entries through timesheet_bo, checked against the database. Being admin gives no access to
 * other users' entries (row "admin, no grant").
 *
 * Owner and actor are fresh accounts in test groups only (not in Default), so no grant of the instance reaches
 * them. Fixtures: an entry of the owner, a deleted entry of the owner (to undelete) and an own entry of the
 * actor (to hand over to the owner). Deleting keeps the entry with the deleted status (config "history").
 * Entries are purged in tearDown(), the accounts are deleted with their data.
 *
 * testPurgeRefusedWhileHistoryIsOn(): with the history on, a deleted entry can only be purged by an admin,
 * not even by its owner.
 */
class TimesheetGrantsTest extends LoggedInTest
{
	use AclFixtureTrait;

	const APP = 'timesheet';

	/** @var int[] entries to purge */
	protected $ids = [];

	/** @var string unique prefix of the titles of this test's entries */
	protected $tag;

	protected function setUp() : void
	{
		parent::setUp();
		$this->tag = 'acltest_'.bin2hex(random_bytes(3));
	}

	protected function tearDown() : void
	{
		try
		{
			$db = $GLOBALS['egw']->db;
			$ids = $this->ids;
			foreach($db->select('egw_timesheet', 'ts_id', "ts_title LIKE '".$this->tag."%'", __LINE__, __FILE__) as $row)
			{
				$ids[] = (int)$row['ts_id'];
			}
			$this->ids = [];
			foreach(array_unique($ids) as $id)
			{
				Api\Link::unlink(0, self::APP, $id, '', '', '', false);
				$db->delete('egw_timesheet_extra', ['ts_id' => $id], __LINE__, __FILE__);
				$db->delete('egw_timesheet', ['ts_id' => $id], __LINE__, __FILE__);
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
		return $GLOBALS['egw']->db->select('egw_timesheet', 'ts_id,ts_owner,ts_title,ts_status', ['ts_id' => $id],
			__LINE__, __FILE__)->fetch();
	}

	/**
	 * Create an entry of the current user
	 */
	protected function make(string $title) : int
	{
		$bo = new \timesheet_bo();
		$err = $bo->save([
			'ts_title'    => $title,
			'ts_start'    => time() - 3600,
			'ts_duration' => 30,
			'ts_quantity' => 0.5,
			'ts_owner'    => $GLOBALS['egw_info']['user']['account_id'],
			'ts_status'   => 1,
		]);
		$this->assertEquals(0, $err, "could not create $title");
		return $this->ids[] = (int)$bo->data['ts_id'];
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
		$R = Acl::READ; $A = Acl::ADD; $E = Acl::EDIT; $D = Acl::DELETE;
		$none = [
			'list' => false, 'read' => false, 'link_title' => false, 'file_access_read' => false,
			'file_access_edit' => false, 'create_for' => false, 'move_to_owner' => false, 'update' => false,
			'undelete' => false, 'delete' => false,
		];
		$read = ['list' => true, 'read' => true, 'link_title' => true, 'file_access_read' => true] + $none;
		$add = ['create_for' => true, 'move_to_owner' => true];
		// EDIT also allows entries owned by the grantor: the edit dialog offers every EDIT grantor as owner
		$edit = ['update' => true, 'undelete' => true, 'file_access_edit' => true] + $add;
		$delete = ['delete' => true];
		return [
			'nothing'         => ['actor', 0, $none],
			'READ'            => ['actor', $R, $read],
			'READ+ADD'        => ['actor', $R|$A, $add + $read],
			'READ+EDIT'       => ['actor', $R|$E, $edit + $read],
			'READ+DELETE'     => ['actor', $R|$D, $delete + $read],
			'all'             => ['actor', $R|$A|$E|$D, $add + $edit + $delete + $read],
			'group READ'      => ['group', $R, $read],
			'group READ+EDIT' => ['group', $R|$E, $edit + $read],
			// being admin gives no access to other users' entries
			'admin, no grant' => ['admin', 0, $none],
		];
	}

	/**
	 * @param string $grantee 'actor', 'group' (a group whose only member is the actor) or 'admin' (the actor with
	 *  the admin run right)
	 * @param int $rights granted by the owner
	 * @param array $expected operation => allowed
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('grantProvider')]
	public function testGrant(string $grantee, int $rights, array $expected)
	{
		$tag = $this->tag;
		$this->setConfig(self::APP, 'history', 'history');
		$owner = $this->createTestAccount();
		$actor = $this->createTestAccount();
		$actor_group = $this->createTestGroup([$actor]);
		$owner_group = $this->createTestGroup([$owner]);
		$this->isolateTestAccount($owner, [$owner_group], [self::APP]);
		$this->isolateTestAccount($actor, [$actor_group], $grantee === 'admin' ? [self::APP, 'admin'] : [self::APP]);

		[$entry, $deleted] = $this->asTestAccount($owner, function() use ($tag)
		{
			$entry = $this->make("$tag entry");
			$deleted = $this->make("$tag deleted");
			$this->assertTrue((bool)(new \timesheet_bo())->delete($deleted), 'owner deletes the fixture');
			return [$entry, $deleted];
		});
		$this->assertEquals(\timesheet_bo::DELETED_STATUS, $this->dbRow($deleted)['ts_status'], 'the deleted fixture must be kept as deleted');
		$own = $this->asTestAccount($actor, fn() => $this->make("$tag own"));

		if ($rights)
		{
			$this->setAcl(self::APP, $grantee === 'group' ? $actor_group : $actor, $owner, $rights);
		}

		$actual = $this->asTestAccount($actor, function() use ($grantee, $owner, $tag, $entry, $deleted, $own)
		{
			if ($grantee === 'admin')
			{
				$this->assertArrayHasKey('admin', $GLOBALS['egw_info']['user']['apps'], 'the actor is admin');
			}
			$actual = [];
			$actual['list'] = self::attempt(function() use ($owner, $entry)
			{
				$rows = (new \timesheet_bo())->search(['ts_id' => $entry], false, '', '', '', false, 'AND', false,
					['ts_owner' => $owner]);
				return in_array($entry, array_map('intval', array_column((array)$rows, 'ts_id')), true);
			});
			$actual['read'] = self::attempt(fn() => (new \timesheet_bo())->read($entry));
			$actual['link_title'] = self::attempt(fn() => (new \timesheet_bo())->link_title($entry));
			$actual['file_access_read'] = self::attempt(fn() => (new \timesheet_bo())->file_access($entry, Acl::READ));
			$actual['file_access_edit'] = self::attempt(fn() => (new \timesheet_bo())->file_access($entry, Acl::EDIT));

			$actual['create_for'] = self::attempt(function() use ($owner, $tag)
			{
				(new \timesheet_bo())->save(['ts_title' => "$tag created for owner", 'ts_owner' => $owner,
					'ts_start' => time(), 'ts_duration' => 15, 'ts_quantity' => 0.25]);
				return (bool)$GLOBALS['egw']->db->select('egw_timesheet', 'COUNT(*)',
					['ts_title' => "$tag created for owner", 'ts_owner' => $owner], __LINE__, __FILE__)->fetchColumn();
			});
			// the actor's own entry handed over to the owner
			$actual['move_to_owner'] = self::attempt(function() use ($own, $owner)
			{
				$bo = new \timesheet_bo();
				$bo->read($own);
				$bo->save(['ts_owner' => $owner]);
				return (int)$this->dbRow($own)['ts_owner'] === $owner;
			});
			// the way the edit dialog does it: read, then save
			$actual['update'] = self::attempt(function() use ($entry, $tag)
			{
				$bo = new \timesheet_bo();
				$bo->data = $bo->read($entry) ?: ['ts_id' => $entry];
				$bo->save(['ts_title' => "$tag entry updated"]);
				return $this->dbRow($entry)['ts_title'] === "$tag entry updated";
			});
			// the way the "undelete" action does it
			$actual['undelete'] = self::attempt(function() use ($deleted)
			{
				(new \timesheet_bo())->set_status($deleted, '');
				return (int)$this->dbRow($deleted)['ts_status'] !== \timesheet_bo::DELETED_STATUS;
			});
			$actual['delete'] = self::attempt(function() use ($entry)
			{
				(new \timesheet_bo())->delete($entry);
				$row = $this->dbRow($entry);
				return !$row || (int)$row['ts_status'] === \timesheet_bo::DELETED_STATUS;
			});
			return $actual;
		});

		ksort($expected);
		ksort($actual);
		$this->assertSame($expected, $actual);
	}

	/**
	 * With the history on, deleting an already deleted entry (purging it) is refused for its owner; with the
	 * history off the owner purges it
	 */
	public function testPurgeRefusedWhileHistoryIsOn()
	{
		$this->setConfig(self::APP, 'history', 'history');
		$owner = $this->createTestAccount();
		$owner_group = $this->createTestGroup([$owner]);
		$this->isolateTestAccount($owner, [$owner_group], [self::APP]);

		$deleted = $this->asTestAccount($owner, function()
		{
			$id = $this->make("$this->tag deleted");
			$this->assertTrue((bool)(new \timesheet_bo())->delete($id), 'owner deletes the entry');
			$this->assertEquals(\timesheet_bo::DELETED_STATUS, $this->dbRow($id)['ts_status'], 'kept as deleted');

			$this->assertFalse((bool)(new \timesheet_bo())->delete($id), 'purge must be refused while the history is on');
			return $id;
		});
		$this->assertNotFalse($this->dbRow($deleted), 'the deleted entry must still be there');

		// control: without the history the owner purges it
		$this->setConfig(self::APP, 'history', '');
		$this->asTestAccount($owner, fn() => (new \timesheet_bo())->delete($deleted));
		$this->assertFalse($this->dbRow($deleted), 'without the history the owner purges the deleted entry');
	}
}
