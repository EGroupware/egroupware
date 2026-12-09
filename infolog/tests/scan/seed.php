<?php
/**
 * InfoLog: seed data for the browser leak and error scan
 *
 * Gives the list enough rows that it scrolls: tasks, phone calls and notes owned by the test user.
 * Run by api/tests/scan/seed.php in a session of the scan's test user, which provides $scan (the
 * user, the number of rows wanted, titles, and the loop creating the missing rows). Idempotent: only
 * rows missing from the wanted number are created, nothing is changed or deleted.
 *
 * @link https://www.egroupware.org
 * @package infolog
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api;

/** @var object $scan */
(static function(object $scan) : void
{
	$infolog = new infolog_bo();
	$scan->seed('infolog', $scan->seeded('egw_infolog', 'info_subject', 'info_owner'), $scan->rows,
		static function(int $n) use ($infolog, $scan)
		{
			$entry = [
				'info_type'    => ['task', 'phone', 'note'][$n % 3],
				'info_subject' => $scan->title($n, $scan->words[$n % 10]),
				'info_des'     => "Seeded for the browser leak scan, entry $n",
				'info_owner'   => $scan->account_id,
				'info_status'  => 'not-started',
				'info_responsible' => [],
			];
			if (!$infolog->write($entry, true, true, true, true)) throw new Exception("infolog: can not save entry $n");
		});
})($scan);
