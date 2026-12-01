<?php
/**
 * A whole-day event recurring on certain weekdays has to recur on exactly those weekdays
 *
 * A whole-day event is on a date, not at a time, so its occurrences are stored at midnight server time of
 * that date, whatever the timezone of the event, the user or the server is. Calculating the occurrences
 * must therefore not treat the start as a point in time: a Thursday in a timezone behind the server is still
 * a Thursday, though midnight server time of that date is Wednesday evening there, and the other way around
 * for a timezone ahead of the server.
 *
 * @link http://www.egroupware.org
 * @package calendar
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\calendar;

require_once realpath(__DIR__.'/../../api/tests/AppTest.php');	// Application test base

use EGroupware\Api;

class WholeDayWeekdayRecurrenceTest extends \EGroupware\Api\AppTest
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
	 * Timezones of user and event (the same one) to run each test with, the server is always UTC:
	 * one behind the server, one ahead of it, one far ahead and the one of the server itself
	 */
	public static function timezones() : array
	{
		return [
			'behind the server'    => ['America/Edmonton'],
			'ahead of the server'  => ['Europe/Berlin'],
			'far ahead'            => ['Pacific/Auckland'],
			'same as the server'   => ['UTC'],
		];
	}

	/**
	 * Occurrences written when the event is saved are on the weekdays of the event, and the views get them
	 *
	 * Setup: a whole-day event without end of its recurrence, weekly on Thursday and Friday, starting on the
	 * coming Thursday in user-time. The stored occurrences up to the horizont are read back from the database.
	 * Then the day of the 3rd Thursday, Friday and Saturday is searched like the day view does, and its week
	 * like the week view does.
	 *
	 * Passes if every stored occurrence is a Thursday or a Friday and both days have (nearly) the same number
	 * of them, if the search for the Thursday and for the Friday each gives the occurrence starting that day,
	 * the search for the Saturday none starting on it, and the search for the week exactly these two.
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('timezones')]
	public function testSavedOccurrencesAreOnTheirWeekdays(string $timezone)
	{
		$start = $this->saveThursdayFridayEvent($timezone);
		$id = end($this->event_ids);

		$this->assertOnlyThursdaysAndFridays($id);

		$thursday = (clone $start)->modify('+14 days');
		foreach(['Thu' => true, 'Fri' => true, 'Sat' => false] as $weekday => $expected)
		{
			$day = (clone $thursday)->modify('+'.array_search($weekday, ['Thu', 'Fri', 'Sat']).' days');
			$this->assertSame($expected ? [$day->format('Y-m-d')] : [],
				$this->startsWithin($id, $day, $day, true),
				"Occurrences starting on the searched $weekday ".$day->format('Y-m-d'));
		}
		$monday = (clone $thursday)->modify('-3 days');
		$sunday = (clone $thursday)->modify('+3 days');
		$this->assertSame([$thursday->format('Y-m-d'), (clone $thursday)->modify('+1 day')->format('Y-m-d')],
			$this->startsWithin($id, $monday, $sunday),
			'Occurrences in the week '.$monday->format('Y-m-d').' to '.$sunday->format('Y-m-d'));
	}

	/**
	 * Occurrences added later, as when the horizont is moved, are on the weekdays of the event too
	 *
	 * Setup: the same event as above is read again, as moving the horizont reads it, and its occurrences
	 * are set again from the 2nd one on. The occurrences are already there, so setting them again must not
	 * add any, wrong ones would show up as additional occurrences on another weekday.
	 *
	 * Passes if the stored occurrences are the same as before, and all of them a Thursday or a Friday.
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('timezones')]
	public function testOccurrencesSetAgainStayOnTheirWeekdays(string $timezone)
	{
		$start = $this->saveThursdayFridayEvent($timezone);
		$id = end($this->event_ids);
		$before = $this->storedOccurrences($id);

		$event = $this->bo->read([$id])[$id];
		$this->bo->set_recurrences($event, (clone $start)->modify('+1 second'));

		$this->assertOnlyThursdaysAndFridays($id);
		$this->assertSame($before, $this->storedOccurrences($id), 'Occurrences after setting them again');
	}

	/**
	 * Set the timezone of the user, with the server being in UTC, and save the event
	 *
	 * @param string $timezone of user and event
	 * @return Api\DateTime start of the event: midnight of the coming Thursday in user-time
	 */
	protected function saveThursdayFridayEvent(string $timezone) : Api\DateTime
	{
		$GLOBALS['egw_info']['server']['server_timezone'] = 'UTC';
		$GLOBALS['egw_info']['user']['preferences']['common']['tz'] = $timezone;
		date_default_timezone_set('UTC');
		Api\DateTime::init();
		$this->bo = new \calendar_boupdate();

		$start = new Api\DateTime('next thursday', Api\DateTime::$user_timezone);
		$start->setTime(0, 0, 0);
		$end = clone $start;
		$end->setTime(23, 59, 59);

		$id = $this->bo->save([
			'title'          => 'Whole day Thursday and Friday in '.$timezone,
			'owner'          => $GLOBALS['egw_info']['user']['account_id'],
			'start'          => clone $start,
			'end'            => $end,
			'tzid'           => $timezone,
			'whole_day'      => true,
			'non_blocking'   => 1,
			'recur_type'     => MCAL_RECUR_WEEKLY,
			'recur_interval' => 1,
			'recur_data'     => MCAL_M_THURSDAY | MCAL_M_FRIDAY,
			'participants'   => [
				$GLOBALS['egw_info']['user']['account_id'] => 'A',
			],
		]);
		$this->assertGreaterThan(0, $id, 'Event got saved');
		$this->event_ids[] = $id;

		return $start;
	}

	/**
	 * Dates of all occurrences of an event as stored, which is midnight in server-time
	 *
	 * @param int $id
	 * @return string[] "D Y-m-d H:i" in server-time, sorted
	 */
	protected function storedOccurrences(int $id) : array
	{
		$occurrences = [];
		foreach($this->bo->so->db->select('egw_cal_dates', 'cal_start', ['cal_id' => $id],
			__LINE__, __FILE__, false, 'ORDER BY cal_start', 'calendar') as $row)
		{
			$occurrences[] = (new Api\DateTime((int)$row['cal_start'], Api\DateTime::$server_timezone))->format('D Y-m-d H:i');
		}
		return $occurrences;
	}

	/**
	 * Assert an event has only occurrences on Thursday and Friday, and as many of the one as of the other
	 *
	 * @param int $id
	 */
	protected function assertOnlyThursdaysAndFridays(int $id) : void
	{
		$weekdays = [];
		foreach($this->storedOccurrences($id) as $occurrence)
		{
			$weekday = substr($occurrence, 0, 3);
			$weekdays[$weekday] = ($weekdays[$weekday] ?? 0) + 1;
			$this->assertStringEndsWith(' 00:00', $occurrence, 'Occurrence is stored at midnight');
		}
		ksort($weekdays);
		$this->assertSame(['Fri', 'Thu'], array_keys($weekdays),
			'Weekdays of the stored occurrences: '.json_encode($weekdays));
		// how many depends on the horizont of the installation, which is at least a month ahead
		$this->assertGreaterThanOrEqual(3, $weekdays['Thu'], 'There are occurrences up to the horizont');
		// the horizont can be between the Thursday and the Friday of the last week
		$this->assertLessThanOrEqual(1, abs($weekdays['Thu'] - $weekdays['Fri']),
			'As many Thursdays as Fridays: '.json_encode($weekdays));
	}

	/**
	 * Search a range of days like the views do and return the days the found occurrences of an event start
	 *
	 * @param int $id
	 * @param Api\DateTime $first first day in user-time
	 * @param Api\DateTime $last last day in user-time
	 * @param bool $only_first_day true: return only occurrences starting on $first, others are filed under
	 * 	another day by the views and therefore not shown for the searched one
	 * @return string[] "Y-m-d" of the start of each occurrence in user-time, sorted
	 */
	protected function startsWithin(int $id, Api\DateTime $first, Api\DateTime $last, bool $only_first_day = false) : array
	{
		$end = clone $last;
		$end->setTime(23, 59, 59);
		$starts = [];
		foreach($this->bo->search([
			'start'    => (clone $first)->setTime(0, 0, 0),
			'end'      => $end,
			'users'    => [$GLOBALS['egw_info']['user']['account_id']],
			'offset'   => 0,
			'num_rows' => 999,
			'order'    => 'cal_start ASC',
		]) ?: [] as $event)
		{
			if ((int)$event['id'] !== $id) continue;

			$this->assertLessThan($event['end'], $event['start'], 'Occurrence starts before it ends');
			$this->assertSame($event['start']->format('Y-m-d'), $event['end']->format('Y-m-d'), 'Occurrence is a single day');
			$starts[] = $event['start']->format('Y-m-d');
		}
		sort($starts);

		return $only_first_day ? array_values(array_intersect($starts, [$first->format('Y-m-d')])) : $starts;
	}
}
