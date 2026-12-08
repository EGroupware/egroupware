<?php
/**
 * EGroupware Calendar: what another user's grants allow on their events
 *
 * @link https://www.egroupware.org
 * @package calendar
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Calendar\Access;

require_once __DIR__.'/../../../api/tests/LoggedInTest.php';
require_once __DIR__.'/../../../api/tests/AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;

/**
 * One test per grant of the owner to the actor (or to a group of the actor): every operation of the actor on
 * the owner's events, through calendar_bo / calendar_boupdate and the calendar_uiforms ajax endpoints, checked
 * against the database.
 *
 * Owner and actor are fresh accounts in test groups only (not in Default), so no grant of the instance reaches
 * them; in the admin row the actor also has the run right for admin, and no grant. Fixtures: public and private
 * events of the owner, with the owner as only participant, in the category "Test" (#30), notifications skipped. An endpoint that gets an event the actor can not read refuses
 * it (no PHP error).
 * Events are purged in tearDown(), the accounts are deleted with their data.
 */
class EventGrantsTest extends LoggedInTest
{
	use AclFixtureTrait;

	const APP = 'calendar';
	const TEST_CAT = 30;

	/** @var int[] events to purge */
	protected $ids = [];

	/** @var int[] accounts whose own events are purged too (an endpoint may create one) */
	protected $actors = [];

	protected function tearDown() : void
	{
		try
		{
			$db = $GLOBALS['egw']->db;
			$ids = $this->ids;
			if ($this->actors)
			{
				foreach($db->select('egw_cal', 'cal_id', ['cal_owner' => $this->actors], __LINE__, __FILE__, false, '', self::APP) as $row)
				{
					$ids[] = (int)$row['cal_id'];
				}
			}
			$this->ids = $this->actors = [];
			foreach(array_unique($ids) as $id)
			{
				Api\Link::unlink(0, self::APP, $id, '', '', '', false);
				foreach(['egw_cal_user', 'egw_cal_dates', 'egw_cal_extra', 'egw_cal_repeats', 'egw_cal'] as $table)
				{
					$db->delete($table, ['cal_id' => $id], __LINE__, __FILE__, self::APP);
				}
				$db->delete('egw_async', "async_id LIKE 'cal:$id:%'", __LINE__, __FILE__);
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
		return $GLOBALS['egw']->db->select('egw_cal', 'cal_id,cal_owner,cal_title,cal_public,cal_deleted',
			['cal_id' => $id], __LINE__, __FILE__, false, '', self::APP)->fetch();
	}

	protected function startOf(int $id)
	{
		return $GLOBALS['egw']->db->select('egw_cal_dates', 'cal_start', ['cal_id' => $id],
			__LINE__, __FILE__, false, '', self::APP)->fetchColumn();
	}

	protected function isParticipant(int $id, int $account_id) : bool
	{
		return (bool)$GLOBALS['egw']->db->select('egw_cal_user', 'cal_status', ['cal_id' => $id,
			'cal_user_type' => 'u', 'cal_user_id' => $account_id], __LINE__, __FILE__, false, '', self::APP)->fetchColumn();
	}

	/**
	 * Create an event of the current user, the only participant
	 */
	protected function make(string $title, bool $public = true) : int
	{
		$me = (int)$GLOBALS['egw_info']['user']['account_id'];
		$start = mktime(10, 0, 0, 1, 15, 2027) + count($this->ids) * 3600;
		$event = ['title' => $title, 'description' => "description of $title",
			'start' => new Api\DateTime($start), 'end' => new Api\DateTime($start + 1800),
			'owner' => $me, 'participants' => [$me => 'A'], 'public' => (int)$public];
		$messages = null;
		$id = (new \calendar_boupdate())->update($event, true, true, false, true, $messages, true);
		$this->assertIsNumeric($id, "could not create $title");
		$this->ids[] = (int)$id;
		// a fixture category the test accounts could not pick themselves
		$GLOBALS['egw']->db->update('egw_cal', ['cal_category' => (string)self::TEST_CAT], ['cal_id' => $id],
			__LINE__, __FILE__, self::APP);
		return (int)$id;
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
			'list' => false, 'list_private_title' => false, 'read' => false, 'read_private' => false,
			'create_for' => false, 'update' => false, 'make_public' => false, 'delete' => false, 'ajax_delete' => false,
			'ajax_invite_self' => false, 'ajax_move' => false,
		];
		$read = ['list' => true, 'read' => true] + $none;
		$add = ['create_for' => true];
		// EDIT also allows creating events owned by the grantor
		$edit = ['update' => true, 'create_for' => true, 'ajax_invite_self' => true, 'ajax_move' => true];
		$delete = ['delete' => true, 'ajax_delete' => true];
		$private = ['list_private_title' => true, 'read_private' => true, 'make_public' => true];
		return [
			'nothing'          => ['actor', 0, $none],
			// free/busy lists the times as busy, without title
			'FREEBUSY'         => ['actor', \calendar_bo::ACL_FREEBUSY, $none],
			'READ'             => ['actor', $R, $read],
			'READ+ADD'         => ['actor', $R|$A, $add + $read],
			'READ+EDIT'        => ['actor', $R|$E, $edit + $read],
			'READ+DELETE'      => ['actor', $R|$D, $delete + $read],
			'all but PRIVAT'   => ['actor', $R|$A|$E|$D, $add + $edit + $delete + $read],
			'all with PRIVAT'  => ['actor', $R|$A|$E|$D|$P, $private + $add + $edit + $delete + $read],
			'group READ'       => ['group', $R, $read],
			'group READ+EDIT'  => ['group', $R|$E, $edit + $read],
			'group READ+DELETE' => ['group', $R|$D, $delete + $read],
			// admin rights do not open another user's calendar
			'admin, no grant'  => ['actor', 0, $none, true],
		];
	}

	/**
	 * @param string $grantee 'actor' or 'group' (a group whose only member is the actor)
	 * @param int $rights granted by the owner
	 * @param array $expected operation => allowed
	 * @param bool $admin true: the actor has the run right for admin
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('grantProvider')]
	public function testGrant(string $grantee, int $rights, array $expected, bool $admin = false)
	{
		$tag = 'acltest_'.bin2hex(random_bytes(3));
		$owner = $this->createTestAccount();
		$actor = $this->createTestAccount();
		$actor_group = $this->createTestGroup([$actor]);
		$owner_group = $this->createTestGroup([$owner]);
		$this->isolateTestAccount($owner, [$owner_group], [self::APP]);
		$this->isolateTestAccount($actor, [$actor_group], $admin ? [self::APP, 'admin'] : [self::APP]);
		$this->actors = [$actor];

		[$public, $private, $to_invite, $to_move, $to_delete, $to_ajax_delete] = $this->asTestAccount($owner, fn() => [
			$this->make("$tag public"),
			$this->make("$tag private", false),
			$this->make("$tag invite"),
			$this->make("$tag move"),
			$this->make("$tag delete"),
			$this->make("$tag ajax_delete"),
		]);
		$this->assertSame(0, (int)$this->dbRow($private)['cal_public'], 'the private fixture must be stored private');

		if ($rights)
		{
			$this->setAcl(self::APP, $grantee === 'group' ? $actor_group : $actor, $owner, $rights);
		}

		$actual = $this->asTestAccount($actor, function() use ($owner, $actor, $admin, $tag, $public, $private, $to_invite, $to_move, $to_delete, $to_ajax_delete)
		{
			$this->assertSame($admin, isset($GLOBALS['egw_info']['user']['apps']['admin']), 'admin run right of the actor');
			// title of each listed event of the owner
			$list = function() use ($owner)
			{
				$events = (new \calendar_bo())->search(['start' => mktime(0, 0, 0, 1, 1, 2027), 'end' => mktime(0, 0, 0, 3, 1, 2027),
					'users' => [$owner], 'enum_recuring' => false, 'daywise' => false]);
				return array_column(array_values((array)$events), 'title', 'id');
			};
			$actual = [];
			$actual['list'] = self::attempt(fn() => ($list()[$public] ?? null) === "$tag public");
			// without PRIVAT a private event is listed with its title cleared
			$actual['list_private_title'] = self::attempt(fn() => ($list()[$private] ?? null) === "$tag private");
			$actual['read'] = self::attempt(fn() => (new \calendar_bo())->read($public));
			$actual['read_private'] = self::attempt(fn() => ((new \calendar_bo())->read($private)['title'] ?? null) === "$tag private");

			$actual['create_for'] = self::attempt(function() use ($owner, $tag)
			{
				$start = mktime(9, 0, 0, 2, 1, 2027);
				$event = ['title' => "$tag created for owner", 'start' => new Api\DateTime($start),
					'end' => new Api\DateTime($start + 1800), 'owner' => $owner, 'participants' => [$owner => 'A'], 'public' => 1];
				$messages = null;
				(new \calendar_boupdate())->update($event, true, true, false, true, $messages, true);
				$rows = $GLOBALS['egw']->db->select('egw_cal', 'cal_id,cal_owner', ['cal_title' => "$tag created for owner"],
					__LINE__, __FILE__, false, '', self::APP)->GetAll();
				foreach($rows as $row)
				{
					$this->ids[] = (int)$row['cal_id'];
				}
				return in_array($owner, array_map('intval', array_column($rows, 'cal_owner')));
			});
			$actual['update'] = self::attempt(function() use ($public, $tag)
			{
				$bo = new \calendar_boupdate();
				$event = $bo->read($public) ?: ['id' => $public];
				$event['title'] = "$tag public updated";
				$messages = null;
				$bo->update($event, true, true, false, true, $messages, true);
				return $this->dbRow($public)['cal_title'] === "$tag public updated";
			});
			$actual['make_public'] = self::attempt(function() use ($private)
			{
				$bo = new \calendar_boupdate();
				$event = $bo->read($private) ?: ['id' => $private];
				$event['public'] = 1;
				$messages = null;
				$bo->update($event, true, true, false, true, $messages, true);
				return (int)$this->dbRow($private)['cal_public'] === 1;
			});
			$actual['ajax_invite_self'] = self::attempt(function() use ($to_invite, $actor)
			{
				Api\Json\Response::get()->initResponseArray();
				(new \calendar_uiforms())->ajax_invite((string)$to_invite, [$actor], []);
				return $this->isParticipant($to_invite, $actor);
			});
			// drag the event to another time; an unreadable event is refused with a message, not a PHP error
			$actual['ajax_move'] = self::attempt(function() use ($to_move, $owner)
			{
				$before = $this->startOf($to_move);
				Api\Json\Response::get()->initResponseArray();
				(new \calendar_uiforms())->ajax_moveEvent((string)$to_move, $owner, '2027-01-20T08:00:00Z', $owner);
				return $this->startOf($to_move) != $before;
			});
			$actual['delete'] = self::attempt(function() use ($to_delete)
			{
				(new \calendar_boupdate())->delete($to_delete, 0, false, true);
				// the first delete only marks the event deleted
				return !empty($this->dbRow($to_delete)['cal_deleted']);
			});
			$actual['ajax_delete'] = self::attempt(function() use ($to_ajax_delete)
			{
				Api\Json\Response::get()->initResponseArray();
				(new \calendar_uiforms())->ajax_delete((string)$to_ajax_delete);
				return !empty($this->dbRow($to_ajax_delete)['cal_deleted']);
			});
			return $actual;
		});

		// the outcomes above are only valid if no other process removed a fixture meanwhile
		foreach(compact('public', 'private', 'to_invite', 'to_move', 'to_delete', 'to_ajax_delete') as $name => $id)
		{
			$this->assertNotEmpty($this->dbRow($id), "fixture $name (#$id) was removed by something else than the test");
		}
		ksort($expected);
		ksort($actual);
		$this->assertSame($expected, $actual);
	}
}
