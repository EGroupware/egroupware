<?php
/**
 * Filemanager: seed data for the browser leak and error scan
 *
 * Gives the file list enough rows that it scrolls: text files in the test user's home directory, where
 * filemanager opens.
 * Run by api/tests/scan/seed.php in a session of the scan's test user, which provides $scan (the
 * user, the number of rows wanted, titles, and the loop creating the missing rows). Idempotent: only
 * rows missing from the wanted number are created, nothing is changed or deleted.
 *
 * @link https://www.egroupware.org
 * @package filemanager
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api;

/** @var object $scan */
(static function(object $scan) : void
{
	$home = '/home/'.$GLOBALS['egw_info']['user']['account_lid'];
	$have = count(array_filter(Api\Vfs::scandir($home) ?: [], static fn($name) => str_starts_with($name, 'scan-seed-')));
	$scan->seed('filemanager', $have, $scan->rows, static function(int $n) use ($home)
	{
		$path = sprintf('%s/scan-seed-%03d.txt', $home, $n);
		if (!Api\Vfs::file_exists($path) && file_put_contents(Api\Vfs::PREFIX.$path, "Seeded for the browser leak scan, file $n\n") === false)
		{
			throw new Exception("filemanager: can not write $path");
		}
	});
})($scan);
