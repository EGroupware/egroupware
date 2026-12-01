<?php
/**
 * Adding an exception to a recurring event must keep the occurrences of the event which are in the past
 *
 * When the number of exceptions of a series changes, all its stored occurrences but the first one are removed
 * and written again. They have to be written again from the start of the series on, also if the series is
 * updated without its start and end, as it is done after one occurrence got moved by drag and drop or got
 * changed by an invitation: there only the new exception is added to the series, as it was read.
 *
 * @link http://www.egroupware.org
 * @package calendar
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\calendar;

require_once realpath(__DIR__.'/../../api/tests/AppTest.php');	// Application test base

use EGroupware\Api;

class RecurrenceExceptionKeepsPastTest extends \EGroupware\Api\AppTest
{
	/**
	 * Weeks the series starts before today
	 */
	const WEEKS_AGO = 10;

	/**
	 * @var \calendar_boupdate
	 */
	protected $bo;
	protected $event_ids = [];

	protected function setUp() : void
	{
		parent::setUp();
		$this->bo = new \calendar_boupdate();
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

		parent::tearDown();
	}

	/**
	 * Kind of event, and whether the series is updated with or without its start and end
	 */
	public static function updates() : array
	{
		return [
			'timed, without start and end'     => [false, false],
			'whole day, without start and end' => [true, false],
			'timed, with start and end'        => [false, true],
			'whole day, with start and end'    => [true, true],
		];
	}

	/**
	 * Setup: a weekly series without end, which started 10 weeks ago. Its occurrence 3 weeks after the start,
	 * so one in the past, is made an exception, then the one 2 weeks from now. Each time the series is read,
	 * the exception added and the series updated: either without start, end and alarms, as it is done after
	 * moving an occurrence by drag and drop, or with them, as the edit dialog does.
	 *
	 * Passes if after each update the series has the same stored occurrences as before, the first one being
	 * the start of the series, and if exactly the occurrences made an exception are marked as exception.
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('updates')]
	public function testAddingExceptionKeepsPastOccurrences(bool $whole_day, bool $with_start)
	{
		$start = new Api\DateTime('-'.self::WEEKS_AGO.' weeks', Api\DateTime::$user_timezone);
		$start->setTime($whole_day ? 0 : 10, 0, 0);
		$end = clone $start;
		$end->setTime($whole_day ? 23 : 11, $whole_day ? 59 : 0, $whole_day ? 59 : 0);

		$id = $this->bo->save([
			'title'          => 'Weekly series started '.self::WEEKS_AGO.' weeks ago'.($whole_day ? ', whole day' : ''),
			'owner'          => $GLOBALS['egw_info']['user']['account_id'],
			'start'          => clone $start,
			'end'            => $end,
			'tzid'           => Api\DateTime::$user_timezone->getName(),
			'whole_day'      => $whole_day,
			'non_blocking'   => 1,
			'recur_type'     => MCAL_RECUR_WEEKLY,
			'recur_interval' => 1,
			'recur_data'     => 1 << (int)$start->format('w'),	// weekday of the start
			'participants'   => [
				$GLOBALS['egw_info']['user']['account_id'] => 'A',
			],
		]);
		$this->assertGreaterThan(0, $id, 'Event got saved');
		$this->event_ids[] = $id;

		$before = $this->storedOccurrences($id);
		// 10 weeks in the past, plus the ones up to the horizont, which is at least a month ahead
		$this->assertGreaterThan(self::WEEKS_AGO + 2, count($before), 'Series has occurrences in past and future');
		$this->assertSame([], array_keys(array_filter($before)), 'No exceptions yet');
		$first = array_key_first($before);

		$exceptions = [];
		foreach(['+3 weeks' => 'in the past', '+'.(self::WEEKS_AGO + 2).' weeks' => 'in the future'] as $offset => $when)
		{
			$exception = (clone $start)->modify($offset);
			$exceptions[] = $exception->format('Y-m-d');

			$series = $this->bo->read($id);
			$series['recur_exception'][] = clone $exception;
			if (!$with_start)
			{
				unset($series['start'], $series['end'], $series['alarm']);
			}
			$this->assertNotEmpty($this->bo->update($series, true), 'Series got updated');

			$after = $this->storedOccurrences($id);
			$this->assertSame($first, array_key_first($after),
				"First occurrence is the start of the series, after adding an exception $when");
			$this->assertSame([], array_values(array_diff(array_keys($before), array_keys($after))),
				"Occurrences missing after adding an exception $when");
			$this->assertSame([], array_values(array_diff(array_keys($after), array_keys($before))),
				"Occurrences added by adding an exception $when");
			$this->assertSame($exceptions, array_keys(array_filter($after)),
				"Occurrences marked as exception, after adding one $when");
		}
	}

	/**
	 * Days of all occurrences of an event as stored, and whether they are marked as exception
	 *
	 * @param int $id
	 * @return bool[] "Y-m-d" of the start in user-time (the date as it is for a whole-day event, which is
	 * 	stored at midnight server-time of its date) => true if marked as exception, sorted by start
	 */
	protected function storedOccurrences(int $id) : array
	{
		$whole_day = null;
		$occurrences = [];
		foreach($this->bo->so->db->select('egw_cal_dates', 'cal_start,cal_end,recur_exception', ['cal_id' => $id],
			__LINE__, __FILE__, false, 'ORDER BY cal_start', 'calendar') as $row)
		{
			$whole_day ??= ($row['cal_end'] - $row['cal_start']) % 86400 == 86399;
			$time = new Api\DateTime((int)$row['cal_start'], Api\DateTime::$server_timezone);
			if (!$whole_day) $time->setUser();
			$occurrences[$time->format('Y-m-d')] = (bool)$row['recur_exception'];
		}
		return $occurrences;
	}
}
