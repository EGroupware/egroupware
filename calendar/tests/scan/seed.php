<?php
/**
 * Calendar: seed data for the browser leak and error scan
 *
 * Gives the test user one to three events a day around today, so the day, week and month views, the
 * planner and the list all have some, and makes calendar open with its list: the list is what the
 * generic list scenarios need visible, the views are shown by scenarios.mts beside this file.
 * Run by api/tests/scan/seed.php in a session of the scan's test user, which provides $scan (the
 * user, the number of rows wanted, titles, and the loop creating the missing rows). Idempotent: only
 * rows missing from the wanted number are created, nothing is changed or deleted.
 *
 * @link https://www.egroupware.org
 * @package calendar
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api;

/** @var object $scan */
(static function(object $scan) : void
{
	// the view calendar was last in is kept in saved_states, defaultcalendar is used without one
	$scan->preferences('calendar', ['defaultcalendar' => 'listview', 'saved_states' => ['view' => 'listview']]);

	$calendar = new calendar_boupdate();
	$monday = new Api\DateTime('monday this week 08:00');
	$scan->seed('calendar', $scan->seeded('egw_cal', 'cal_title', 'cal_owner'), $scan->rows,
		static function(int $n) use ($calendar, $scan, $monday)
		{
			$start = clone $monday;
			$start->modify(sprintf('%+d days %+d hours', intdiv($n, 3) - intdiv($scan->rows, 6), 2 * ($n % 3)));
			$end = clone $start;
			$end->modify('+1 hour');
			$event = [
				'title'        => $scan->title($n, $scan->words[$n % 10]),
				'description'  => "Seeded for the browser leak scan, event $n",
				'start'        => $start,
				'end'          => $end,
				'owner'        => $scan->account_id,
				'participants' => [$scan->account_id => 'A'],
				'priority'     => 2,
				'public'       => 1,
			];
			$messages = null;
			if (!$calendar->update($event, true, true, false, true, $messages, true))
			{
				throw new Exception("calendar: can not save event $n: ".implode(', ', (array)$messages));
			}
		});
})($scan);
