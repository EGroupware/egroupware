<?php
/**
 * EGroupware Calendar: what another user's grants allow on their events over REST
 *
 * @link https://www.egroupware.org
 * @package calendar
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Calendar\Access;

require_once __DIR__.'/../../../api/tests/RestBase.php';

use EGroupware\Api\Acl;
use EGroupware\Api\RestBase;
use GuzzleHttp\Exception\ConnectException;
use GuzzleHttp\RequestOptions;

/**
 * One test per grant of the owner to the actor (or to a group of the actor): what the actor can do with the
 * owner's events through the REST API, checked against the database.
 *
 * Integration test: needs the EGroupware web server at EGW_URL (see doc/phpunit.xml), skipped if it can not be
 * reached. Every row has a fresh owner and a fresh actor. The owner is in NoGroup, the actor only in a fresh
 * group of its own (which is the grantee of the group rows), so no grant of the instance reaches the actor.
 * Both have run rights for groupdav, calendar, infolog and addressbook only (plus admin in the admin row, minus
 * calendar in the no-run-right row).
 * Fixtures: a public and a private event of the owner, and a public one to delete, created by the owner over REST
 * (the owner is their only participant, the actor is none).
 * Events, accounts with their data and the groups are deleted in tearDownAfterClass().
 */
class EventGrantsRestTest extends RestBase
{
	/** @var int[] fresh groups of the actors, deleted in tearDownAfterClass() */
	protected static $groups = [];

	/** @var int[] accounts of the current row */
	protected $accounts = [];

	/**
	 * Close the (pseudo) sessions the REST requests of this row opened: an open session counts as a
	 * concurrent user, and every row uses two fresh accounts
	 */
	protected function tearDown() : void
	{
		try
		{
			if ($this->accounts && !empty($GLOBALS['egw']->db))
			{
				$GLOBALS['egw']->db->update('egw_access_log', ['lo' => time()],
					['account_id' => $this->accounts, 'lo' => null], __LINE__, __FILE__);
			}
			$this->accounts = [];
		}
		finally
		{
			parent::tearDown();
		}
	}

	protected function setUp() : void
	{
		parent::setUp();
		try
		{
			$this->getClient([])->get($this->url('/'), [RequestOptions::HEADERS => $this->jsonHeaders()]);
		}
		catch (ConnectException $e)
		{
			$this->markTestSkipped('EGroupware web server not reachable at '.$this->getCaldavBaseUrl().': '.$e->getMessage());
		}
	}

	public static function tearDownAfterClass() : void
	{
		try
		{
			// the base class deletes users only, groups are deleted here (as admin, as admin_cmd requires)
			if (self::$groups && !empty($GLOBALS['egw']->db))
			{
				$saved_account_id = $GLOBALS['egw_info']['user']['account_id'] ?? null;
				$GLOBALS['egw_info']['user']['account_id'] = $GLOBALS['egw']->accounts->name2id($GLOBALS['EGW_ADMIN_USER']);
				try
				{
					foreach(self::$groups as $group)
					{
						try
						{
							$command = new \admin_cmd_delete_account($group, null, false);
							$command->comment = 'Removing in tearDownAfterClass for '.static::class;
							$command->run();
						}
						catch (\Throwable $e)
						{
							fwrite(STDERR, static::class.": could not delete group #$group: ".$e->getMessage()."\n");
						}
					}
				}
				finally
				{
					$GLOBALS['egw_info']['user']['account_id'] = $saved_account_id;
				}
			}
			self::$groups = [];
		}
		finally
		{
			parent::tearDownAfterClass();
		}
	}

	/**
	 * Owner and title of the events with the given title
	 */
	protected function eventsTitled(string $title) : array
	{
		return $GLOBALS['egw']->db->select('egw_cal', 'cal_id,cal_owner,cal_title', ['cal_title' => $title],
			__LINE__, __FILE__, false, '', 'calendar')->GetAll();
	}

	protected function titleOf(int $id)
	{
		return $GLOBALS['egw']->db->select('egw_cal', 'cal_title', ['cal_id' => $id],
			__LINE__, __FILE__, false, '', 'calendar')->fetchColumn();
	}

	/**
	 * What a DELETE of the actor did to an event of the owner
	 *
	 * @return string "deleted" (marked deleted), "owner rejected" (still there, the owner's status set to rejected)
	 *  or "unchanged"
	 */
	protected function deleteOutcome(int $id, int $owner_id) : string
	{
		$db = $GLOBALS['egw']->db;
		if (!empty($db->select('egw_cal', 'cal_deleted', ['cal_id' => $id], __LINE__, __FILE__, false, '', 'calendar')->fetchColumn()))
		{
			return 'deleted';
		}
		$status = $db->select('egw_cal_user', 'cal_status', ['cal_id' => $id, 'cal_user_type' => 'u',
			'cal_user_id' => $owner_id], __LINE__, __FILE__, false, '', 'calendar')->fetchColumn();
		return $status === 'R' ? 'owner rejected' : 'unchanged';
	}

	/**
	 * Create an event of the owner over REST, returns its id
	 */
	protected function makeEvent(string $owner, string $title, bool $private=false) : int
	{
		$response = $this->postEvent([
			'@type' => 'Event',
			'uid' => $this->makeUid('calendar-access-rest'),
			'title' => $title,
			'description' => "$title description",
			'locations' => ['1' => ['@type' => 'Location', 'name' => "$title location"]],
			'start' => '2030-02-01T10:00:00',
			'timeZone' => 'Europe/Berlin',
			'duration' => 'PT30M',
			'privacy' => $private ? 'private' : 'public',
		], $owner);
		$this->assertHttpStatus(201, $response, "could not create $title");
		$id = $this->idFromResponse($response);
		$this->assertIsNumeric($id, "id of $title");
		return (int)$id;
	}

	/**
	 * GET an event of the owner as the actor
	 *
	 * @return string "with content" (title and description), "without content" (the event as busy time, none of its
	 *  title, description or location), "refused" (4xx) or "error <status>"
	 */
	protected function getAs($client, string $owner, int $id, string $title, string $privacy) : string
	{
		$response = $client->get($this->url($this->eventResource($owner, $id)), [RequestOptions::HEADERS => $this->jsonHeaders()]);
		$body = (string)$response->getBody();
		$event = $this->jsonDecode($response);
		if ($response->getStatusCode() === 200 && ($event['title'] ?? null) === $title &&
			($event['description'] ?? null) === "$title description")
		{
			return 'with content';
		}
		// the tag is in title, description and location
		$this->assertStringNotContainsString(explode(' ', $title)[0], $body, "no part of the content of $title");
		if ($response->getStatusCode() === 200 && ($event['privacy'] ?? null) === $privacy)
		{
			return 'without content';
		}
		return $response->getStatusCode() >= 500 ? 'error '.$response->getStatusCode() : 'refused';
	}

	public static function grantProvider() : array
	{
		$R = Acl::READ; $A = Acl::ADD; $E = Acl::EDIT; $D = Acl::DELETE; $P = Acl::PRIVAT;
		$none = ['get' => 'refused', 'get_private' => 'refused', 'patch' => false, 'post_owner' => 'none', 'delete' => 'unchanged'];
		// without PRIVAT a private event is answered without its title, description and location
		$read = ['get' => 'with content', 'get_private' => 'without content'] + $none;
		// ADD: POST into the owner's collection creates the event in the actor's own calendar, owned by the actor
		$add = ['post_owner' => 'actor'];
		// EDIT without DELETE: a DELETE in the owner's calendar rejects the event for the owner (who may change the
		// owner's participant status), it does not delete it
		$edit = ['patch' => true, 'delete' => 'owner rejected'];
		$delete = ['delete' => 'deleted'];
		return [
			'nothing'          => ['actor', 0, [], $none],
			// free/busy answers every event as busy time only, without title, description or location
			'FREEBUSY'         => ['actor', \calendar_bo::ACL_FREEBUSY, [], ['get' => 'without content', 'get_private' => 'without content'] + $none],
			'READ'             => ['actor', $R, [], $read],
			'READ+ADD'         => ['actor', $R|$A, [], $add + $read],
			'READ+EDIT'        => ['actor', $R|$E, [], $edit + $read],
			'READ+DELETE'      => ['actor', $R|$D, [], $delete + $read],
			'all but PRIVAT'   => ['actor', $R|$A|$E|$D, [], $delete + $add + $edit + $read],
			'all with PRIVAT'  => ['actor', $R|$A|$E|$D|$P, [], ['get_private' => 'with content'] + $delete + $add + $edit + $read],
			'group READ'       => ['group', $R, [], $read],
			'group READ+EDIT'  => ['group', $R|$E, [], $edit + $read],
			'group READ+DELETE' => ['group', $R|$D, [], $delete + $read],
			'no run right'     => ['actor', $R|$E, ['norun' => true], $none],
			'admin, no grant'  => ['actor', 0, ['admin' => true], $none],
		];
	}

	/**
	 * @param string $grantee 'actor' or 'group' (a group whose only member is the actor)
	 * @param int $rights granted by the owner
	 * @param array $flags "norun": actor without calendar run right, "admin": actor with admin run right
	 * @param array $expected operation => outcome
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('grantProvider')]
	public function testGrant(string $grantee, int $rights, array $flags, array $expected)
	{
		$tag = 'acltest-'.bin2hex(random_bytes(3));
		$owner = 'acltest_cro'.bin2hex(random_bytes(4));
		$actor = 'acltest_cra'.bin2hex(random_bytes(4));
		$group_lid = 'acltest_crg'.bin2hex(random_bytes(4));
		$data = [];
		$this->accounts[] = $owner_id = self::createUser($owner, $data);
		$group = ['account_type' => 'g', 'account_lid' => $group_lid, 'account_firstname' => $group_lid,
			'account_lastname' => 'Group', 'account_status' => 'A', 'account_expires' => -1, 'account_members' => []];
		self::$groups[] = $group_id = (int)$GLOBALS['egw']->accounts->save($group);
		$this->assertLessThan(0, $group_id, 'actor group');
		$data = ['primary_group' => $group_lid];	// the actor's only group
		$this->accounts[] = $actor_id = self::createUser($actor, $data);
		$this->assertSame([$group_id], array_map('intval', array_keys($GLOBALS['egw']->accounts->memberships($actor_id))),
			'the actor must be in its own group only');

		$public = $this->makeEvent($owner, "$tag public");
		$private = $this->makeEvent($owner, "$tag private", true);
		$to_delete = $this->makeEvent($owner, "$tag delete");
		$this->assertSame('private', $this->getEventJson($private, $owner)['privacy'] ?? null,
			'the private fixture must be stored private');

		if ($rights)
		{
			// location is the grantee, account the grantor
			self::addAcl('calendar', $grantee === 'group' ? $group_id : $actor_id, $owner_id, $rights);
		}
		if (!empty($flags['norun']))
		{
			self::addAcl('calendar', 'run', $actor_id, 0);
		}
		if (!empty($flags['admin']))
		{
			self::addAcl('admin', 'run', $actor_id);
		}

		$client = $this->getClient($actor);
		$actual = [];

		$actual['get'] = $this->getAs($client, $owner, $public, "$tag public", 'public');
		$actual['get_private'] = $this->getAs($client, $owner, $private, "$tag private", 'private');

		$response = $client->patch($this->url($this->eventResource($owner, $public)), [
			RequestOptions::HEADERS => $this->jsonHeaders(),
			RequestOptions::BODY => $this->jsonBody(['title' => "$tag patched"]),
		]);
		$this->assertLessThan(500, $response->getStatusCode(), 'PATCH: '.$response->getBody());
		$actual['patch'] = $this->titleOf($public) === "$tag patched";

		// POST into the owner's collection: whose event was created, if any
		$response = $client->post($this->url($this->calendarCollection($owner)), [
			RequestOptions::HEADERS => $this->jsonHeaders(),
			RequestOptions::BODY => $this->jsonBody(['@type' => 'Event', 'title' => "$tag posted",
				'start' => '2030-02-02T10:00:00', 'timeZone' => 'Europe/Berlin', 'duration' => 'PT30M']),
		]);
		$this->assertLessThan(500, $response->getStatusCode(), 'POST: '.$response->getBody());
		$owners = [];
		foreach($this->eventsTitled("$tag posted") as $row)
		{
			self::trackCalId((int)$row['cal_id']);
			$owners[] = (int)$row['cal_owner'] === $owner_id ? 'owner' : ((int)$row['cal_owner'] === $actor_id ? 'actor' : $row['cal_owner']);
		}
		$actual['post_owner'] = $owners ? implode(',', $owners) : 'none';

		$response = $client->delete($this->url($this->eventResource($owner, $to_delete)), [RequestOptions::HEADERS => $this->jsonHeaders()]);
		$this->assertLessThan(500, $response->getStatusCode(), 'DELETE: '.$response->getBody());
		$actual['delete'] = $this->deleteOutcome($to_delete, $owner_id);

		ksort($expected);
		ksort($actual);
		$this->assertSame($expected, $actual);
	}
}
