<?php
/**
 * A whole-day event is on the same date(s) for every user, whatever timezone the event or the user has
 *
 * A whole-day event is on a date, not at a time: an event on the 30th in timezone Europe/Berlin is on the
 * 30th for a user in Europe/Bucharest or America/Edmonton too, from 00:00:00 to 23:59:59 of that day in
 * their own time. It must not be converted like a point in time, which would make it start a day early or
 * end a day late for users in another timezone than the event.
 *
 * @link http://www.egroupware.org
 * @package calendar
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\calendar;

require_once realpath(__DIR__.'/../../api/tests/AppTest.php');	// Application test base

use EGroupware\Api;

class WholeDayOtherTimezoneTest extends \EGroupware\Api\AppTest
{
	/**
	 * @var \calendar_boupdate
	 */
	protected $bo;
	protected $event_ids = [];
	protected static $orig_date_tz;

	public static function setUpBeforeClass() : void
	{
		parent::setUpBeforeClass();
		self::$orig_date_tz = date_default_timezone_get();
	}

	public static function tearDownAfterClass() : void
	{
		date_default_timezone_set(self::$orig_date_tz);
		parent::tearDownAfterClass();
	}

	protected function tearDown() : void
	{
		foreach(array_unique($this->event_ids) as $id)
		{
			// twice, as the first one only marks the event deleted, if the deleted ones are kept
			$this->bo->delete($id, 0, true);
			$this->bo->delete($id, 0, true);
		}
		$this->bo = null;

		// restore the timezone of the test user
		$GLOBALS['egw']->preferences->__construct($GLOBALS['egw_info']['user']['account_id']);
		$GLOBALS['egw_info']['user']['preferences'] = $GLOBALS['egw']->preferences->read_repository(false);
		Api\DateTime::init();

		parent::tearDown();
	}

	/**
	 * Timezone of the event and of the user reading it, each for a single and a weekly recurring event.
	 * The server is always UTC.
	 */
	public static function timezones() : array
	{
		$cases = [];
		foreach([
			'user one hour ahead of the event' => ['Europe/Berlin', 'Europe/Bucharest'],
			'user far behind the event'        => ['Europe/Berlin', 'America/Edmonton'],
			'user far ahead of the event'      => ['America/Edmonton', 'Europe/Berlin'],
			'event far ahead of the server'    => ['Pacific/Auckland', 'Europe/Berlin'],
			'user in the event timezone'       => ['Europe/Berlin', 'Europe/Berlin'],
		] as $label => [$event_tz, $user_tz])
		{
			$cases[$label.', single event'] = [$event_tz, $user_tz, false];
			$cases[$label.', weekly event'] = [$event_tz, $user_tz, true];
		}
		return $cases;
	}

	/**
	 * Reading and searching a whole-day event gives the day it is on, in the time of the user
	 *
	 * Setup: a one-day whole-day event on the coming Monday with the given event timezone is saved by a user
	 * with the given timezone, optional recurring weekly with an end of the recurrence 3 weeks later. It is then read, and its day, the day
	 * before and the day after are searched like the day view does.
	 *
	 * Passes if the event read starts at 00:00:00 and ends at 23:59:59 of that Monday in user-time, if the
	 * search for the Monday gives exactly one occurrence with the same start and end, and if neither the
	 * search for the Sunday nor the one for the Tuesday gives an occurrence touching that day.
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('timezones')]
	public function testEventIsOnItsDayInUserTime(string $event_tz, string $user_tz, bool $recurring)
	{
		$monday = $this->saveMondayEvent($event_tz, $user_tz, $recurring);
		$id = end($this->event_ids);

		$event = $this->bo->read([$id])[$id];
		$this->assertTrue((bool)$event['whole_day'], 'Event is a whole-day event');
		$this->assertSame($monday.' 00:00:00 '.$user_tz, $event['start']->format('Y-m-d H:i:s e'), 'Start of the event read');
		$this->assertSame($monday.' 23:59:59 '.$user_tz, $event['end']->format('Y-m-d H:i:s e'), 'End of the event read');

		$this->assertSame([$monday.' 00:00:00 - '.$monday.' 23:59:59 '.$user_tz], $this->searchDay($id, $monday),
			'Occurrences found for the Monday');
		foreach(['-1 day' => 'Sunday', '+1 day' => 'Tuesday'] as $offset => $name)
		{
			$day = (new Api\DateTime($monday, Api\DateTime::$user_timezone))->modify($offset)->format('Y-m-d');
			foreach($this->searchDay($id, $day) as $found)
			{
				$this->assertStringNotContainsString($day, $found, "Occurrence found for the $name is not on it");
			}
		}
	}

	/**
	 * Saving a whole-day event again as it was read does not move or lengthen it
	 *
	 * Setup: the same event as above is read and updated without any change, twice.
	 *
	 * Passes if the start and end of every stored occurrence are the same as before, and the event read again
	 * is still on the Monday only.
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('timezones')]
	public function testSavingAgainKeepsTheDay(string $event_tz, string $user_tz, bool $recurring)
	{
		$monday = $this->saveMondayEvent($event_tz, $user_tz, $recurring);
		$id = end($this->event_ids);
		$before = $this->storedOccurrences($id);
		$this->assertNotEmpty($before, 'Event has stored occurrences');

		for($n = 1; $n <= 2; ++$n)
		{
			$event = $this->bo->read([$id])[$id];
			$this->assertNotEmpty($this->bo->update($event, true, true, false, true, $messages, true), "Update #$n");
			$this->assertSame($before, $this->storedOccurrences($id), "Stored occurrences after update #$n");
		}
		$event = $this->bo->read([$id])[$id];
		$this->assertSame($monday.' 00:00:00', $event['start']->format('Y-m-d H:i:s'), 'Start after the updates');
		$this->assertSame($monday.' 23:59:59', $event['end']->format('Y-m-d H:i:s'), 'End after the updates');
	}

	/**
	 * Set the timezone of the user, with the server being in UTC, and save a whole-day event on the coming Monday
	 *
	 * @param string $event_tz timezone of the event
	 * @param string $user_tz timezone of the user
	 * @param bool $recurring true: weekly, with an end of the recurrence 3 weeks later
	 * @return string "Y-m-d" of the Monday
	 */
	protected function saveMondayEvent(string $event_tz, string $user_tz, bool $recurring) : string
	{
		$GLOBALS['egw_info']['server']['server_timezone'] = 'UTC';
		$GLOBALS['egw_info']['user']['preferences']['common']['tz'] = $user_tz;
		date_default_timezone_set('UTC');
		Api\DateTime::init();
		$this->bo = new \calendar_boupdate();

		$start = new Api\DateTime('next monday', Api\DateTime::$user_timezone);
		$start->setTime(0, 0, 0);
		$end = clone $start;
		$end->setTime(23, 59, 59);

		$event = [
			'title'        => "Whole day in $event_tz for a user in $user_tz",
			'owner'        => $GLOBALS['egw_info']['user']['account_id'],
			'start'        => clone $start,
			'end'          => $end,
			'tzid'         => $event_tz,
			'whole_day'    => true,
			'non_blocking' => 1,
			'participants' => [
				$GLOBALS['egw_info']['user']['account_id'] => 'A',
			],
		];
		if ($recurring)
		{
			$event += [
				'recur_type'     => MCAL_RECUR_WEEKLY,
				'recur_interval' => 1,
				'recur_data'     => MCAL_M_MONDAY,
				'recur_enddate'  => (clone $start)->modify('+21 days'),
			];
		}
		$id = $this->bo->save($event);
		$this->assertGreaterThan(0, $id, 'Event got saved');
		$this->event_ids[] = $id;

		return $start->format('Y-m-d');
	}

	/**
	 * Start and end of all occurrences of an event as stored, which is in server-time
	 *
	 * @param int $id
	 * @return string[] "Y-m-d H:i:s - Y-m-d H:i:s", sorted by start
	 */
	protected function storedOccurrences(int $id) : array
	{
		$occurrences = [];
		foreach($this->bo->so->db->select('egw_cal_dates', 'cal_start,cal_end', ['cal_id' => $id],
			__LINE__, __FILE__, false, 'ORDER BY cal_start', 'calendar') as $row)
		{
			$occurrences[] = (new Api\DateTime((int)$row['cal_start'], Api\DateTime::$server_timezone))->format('Y-m-d H:i:s').' - '.
				(new Api\DateTime((int)$row['cal_end'], Api\DateTime::$server_timezone))->format('Y-m-d H:i:s');
		}
		return $occurrences;
	}

	/**
	 * Search one day like the day view does
	 *
	 * @param int $id
	 * @param string $day "Y-m-d" in user-time
	 * @return string[] "Y-m-d H:i:s - Y-m-d H:i:s timezone" of each occurrence of the event found
	 */
	protected function searchDay(int $id, string $day) : array
	{
		$found = [];
		foreach($this->bo->search([
			'start'    => new Api\DateTime($day.' 00:00:00', Api\DateTime::$user_timezone),
			'end'      => new Api\DateTime($day.' 23:59:59', Api\DateTime::$user_timezone),
			'users'    => [$GLOBALS['egw_info']['user']['account_id']],
			'offset'   => 0,
			'num_rows' => 999,
			'order'    => 'cal_start ASC',
		]) ?: [] as $event)
		{
			if ((int)$event['id'] !== $id) continue;

			$found[] = $event['start']->format('Y-m-d H:i:s').' - '.$event['end']->format('Y-m-d H:i:s e');
		}
		return $found;
	}
}
