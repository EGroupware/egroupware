<?php
/**
 * Timesheet: seed data for the browser leak and error scan
 *
 * Gives the list enough rows that it scrolls: timesheets of the test user, and switches off the dialog
 * asking to start the working time, which would otherwise lie over every page after login.
 * Run by api/tests/scan/seed.php in a session of the scan's test user, which provides $scan (the
 * user, the number of rows wanted, titles, and the loop creating the missing rows). Idempotent: only
 * rows missing from the wanted number are created, nothing is changed or deleted.
 *
 * @link https://www.egroupware.org
 * @package timesheet
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api;

/** @var object $scan */
(static function(object $scan) : void
{
	$scan->preferences('timesheet', ['workingtime_session' => 'no']);

	$scan->seed('timesheet', $scan->seeded('egw_timesheet', 'ts_title', 'ts_owner'), $scan->rows,
		static function(int $n) use ($scan)
		{
			// a new object each: save() merges into the object's current data
			$timesheet = new timesheet_bo();
			$start = new Api\DateTime(sprintf('today 09:00 -%d days', intdiv($n, 4)));
			$error = $timesheet->save([
				'ts_title'    => $scan->title($n, $scan->words[$n % 10]),
				'ts_description' => "Seeded for the browser leak scan, timesheet $n",
				'ts_start'    => $start->format('ts'),
				'ts_duration' => 30 + 15 * ($n % 4),
				'ts_quantity' => (30 + 15 * ($n % 4)) / 60,
				'ts_owner'    => $scan->account_id,
			]);
			if ($error) throw new Exception("timesheet: can not save timesheet $n: $error");
		});
})($scan);
