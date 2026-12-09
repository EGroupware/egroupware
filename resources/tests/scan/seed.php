<?php
/**
 * Resources: seed data for the browser leak and error scan
 *
 * Gives the list enough rows that it scrolls: resources created by the test user in the first global
 * resources category.
 * Run by api/tests/scan/seed.php in a session of the scan's test user, which provides $scan (the
 * user, the number of rows wanted, titles, and the loop creating the missing rows). Idempotent: only
 * rows missing from the wanted number are created, nothing is changed or deleted.
 *
 * @link https://www.egroupware.org
 * @package resources
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api;

/** @var object $scan */
(static function(object $scan) : void
{
	$db = $GLOBALS['egw']->db;
	$resources = new resources_bo();
	$cat_id = (int)$db->select('egw_categories', 'cat_id', ['cat_appname' => 'resources', 'cat_owner' => 0],
		__LINE__, __FILE__, 0, 'ORDER BY cat_id', false, 1)->fetchColumn();
	if (!$cat_id) throw new Exception('resources: no global resources category to put the resources in');
	$scan->seed('resources', (int)$db->select('egw_resources', 'COUNT(*)', [
			Api\Db\SqlFragment::raw('name LIKE '.$db->quote($scan->prefix.' %')),
			'res_creator' => $scan->account_id,
		], __LINE__, __FILE__)->fetchColumn(), $scan->rows,
		static function(int $n) use ($resources, $cat_id, $scan)
		{
			$result = $resources->save([
				'name'          => $scan->title($n, $scan->words[$n % 10]),
				'short_description' => "Seeded for the browser leak scan, resource $n",
				'cat_id'        => $cat_id,
				'quantity'      => 1,
				'useable'       => 1,
				'bookable'      => true,
				'picture_src'   => 'gen_src',
			]);
			if (!is_numeric($result)) throw new Exception("resources: can not save resource $n: $result");
		});
})($scan);
