<?php
/**
 * EGroupware Calendar: who may apply the changes of a meeting request to an existing event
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
 * calendar_uiforms::meeting() shows an iCal meeting request (REQUEST) for an existing event (same UID); its
 * "apply" button stores the request's changes into the event. That needs the EDIT right on the event, except
 * when the event has an external organizer (CHAIR with an email address) AND the mail came from that organizer:
 * then every participant applies the organizer's changes.
 *
 * The actor is a participant (status U) of the owner's event: they read it, but the owner grants nothing, so
 * they can not edit it. The submit is the content meeting() keeps in its request after showing a REQUEST with a
 * new title: the event, the existing event as "old", the external organizer, and whether the mail came from it.
 * Notifications are skipped for the fixtures; the apply itself sends none.
 * Events are purged in tearDown(), the accounts are deleted with their data.
 */
class MeetingRequestTest extends LoggedInTest
{
	use AclFixtureTrait;

	const APP = 'calendar';
	const TEST_CAT = 30;
	const EXTERN_CHAIR = 'eacltest-chair@example.invalid';

	/** @var int[] events to purge */
	protected $ids = [];

	/** @var int */
	protected $owner;

	/** @var int */
	protected $actor;

	protected function setUp() : void
	{
		parent::setUp();
		$this->owner = $this->createTestAccount();
		$this->actor = $this->createTestAccount();
		$group = $this->createTestGroup([$this->owner, $this->actor]);
		$this->isolateTestAccount($this->owner, [$group], [self::APP]);
		$this->isolateTestAccount($this->actor, [$group], [self::APP]);
	}

	protected function tearDown() : void
	{
		try
		{
			$db = $GLOBALS['egw']->db;
			foreach(array_unique($this->ids) as $id)
			{
				Api\Link::unlink(0, self::APP, $id, '', '', '', false);
				foreach(['egw_cal_user', 'egw_cal_dates', 'egw_cal_extra', 'egw_cal_repeats', 'egw_cal'] as $table)
				{
					$db->delete($table, ['cal_id' => $id], __LINE__, __FILE__, self::APP);
				}
				$db->delete('egw_async', "async_id LIKE 'cal:$id:%'", __LINE__, __FILE__);
				(new Api\Storage\History(self::APP))->delete($id);
			}
			$this->ids = [];
		}
		finally
		{
			$this->restoreAclFixtures();
			parent::tearDown();
		}
	}

	protected function title(int $id) : string
	{
		return (string)$GLOBALS['egw']->db->select('egw_cal', 'cal_title', ['cal_id' => $id],
			__LINE__, __FILE__, false, '', self::APP)->fetchColumn();
	}

	/**
	 * The owner's event with the actor as participant (status U), optionally with an external CHAIR
	 */
	protected function makeMeeting(string $title, bool $extern_chair) : int
	{
		return $this->asTestAccount($this->owner, function() use ($title, $extern_chair)
		{
			$start = mktime(10, 0, 0, 2, 10, 2027) + count($this->ids) * 3600;
			$participants = [$this->owner => 'A', $this->actor => 'U'];
			if ($extern_chair)
			{
				$participants[self::EXTERN_CHAIR] = \calendar_so::combine_status('A', 1, 'CHAIR');
			}
			$event = ['title' => $title, 'description' => "description of $title",
				'start' => new Api\DateTime($start), 'end' => new Api\DateTime($start + 1800),
				'owner' => $this->owner, 'participants' => $participants, 'public' => 1];
			$messages = null;
			$id = (new \calendar_boupdate())->update($event, true, true, false, true, $messages, true);
			$this->assertIsNumeric($id, "could not create $title");
			$this->ids[] = (int)$id;
			// a fixture category the test accounts could not pick themselves
			$GLOBALS['egw']->db->update('egw_cal', ['cal_category' => (string)self::TEST_CAT], ['cal_id' => $id],
				__LINE__, __FILE__, self::APP);
			return (int)$id;
		});
	}

	/**
	 * As the actor: press "apply" on a meeting request for the event that changes its title
	 *
	 * @return string title of the event in the database afterwards
	 */
	protected function applyRequest(int $id, string $new_title, bool $from_extern_organizer) : string
	{
		$this->asTestAccount($this->actor, function() use ($id, $new_title, $from_extern_organizer)
		{
			$existing = (new \calendar_bo())->read($id, null, false, 'ts');
			$this->assertIsArray($existing, 'the participant reads the event');
			$extern_organizer = array_filter($existing['participants'], static function($status, $uid)
			{
				\calendar_so::split_status($status, $quantity, $role);
				return $role === 'CHAIR' && is_string($uid) && in_array($uid[0], ['e', 'c']);
			}, ARRAY_FILTER_USE_BOTH);
			$content = ['title' => $new_title] + $existing + [
				'old' => $existing,
				'extern_organizer' => $extern_organizer,
				'from_extern_organizer' => $from_extern_organizer,
				'ics_method' => 'REQUEST',
				'button' => ['apply' => 'pressed'],
			];
			// the page rendered after the submit is not needed: the framework's header closes one output buffer and
			// the eTemplate flushes the next one, so the outer buffer discards what it gets
			$level = ob_get_level();
			ob_start(static fn() => '');
			ob_start();
			try
			{
				(new \calendar_uiforms())->meeting($content);
			}
			finally
			{
				while(ob_get_level() > $level)
				{
					ob_end_clean();
				}
			}
		});
		return $this->title($id);
	}

	public function testParticipantHasNoEditRight()
	{
		$tag = 'acltest_'.bin2hex(random_bytes(3));
		$id = $this->makeMeeting("$tag meeting", true);

		[$read, $edit] = $this->asTestAccount($this->actor, fn() => [
			(bool)(new \calendar_bo())->check_perms(Acl::READ, $id),
			(bool)(new \calendar_bo())->check_perms(Acl::EDIT, $id),
		]);
		$this->assertTrue($read, 'a participant reads the event');
		$this->assertFalse($edit, 'a participant without a grant can not edit the event');
	}

	public function testRequestWithoutExternalOrganizerNeedsEditRight()
	{
		$tag = 'acltest_'.bin2hex(random_bytes(3));
		$id = $this->makeMeeting("$tag internal", false);

		$this->assertSame("$tag internal", $this->applyRequest($id, "$tag changed", false));
	}

	public function testRequestNotFromExternalOrganizerNeedsEditRight()
	{
		$tag = 'acltest_'.bin2hex(random_bytes(3));
		$id = $this->makeMeeting("$tag external", true);

		$this->assertSame("$tag external", $this->applyRequest($id, "$tag changed", false));
	}

	public function testRequestFromExternalOrganizerIsApplied()
	{
		$tag = 'acltest_'.bin2hex(random_bytes(3));
		$id = $this->makeMeeting("$tag external", true);

		$this->assertSame("$tag changed by organizer", $this->applyRequest($id, "$tag changed by organizer", true));
	}
}
