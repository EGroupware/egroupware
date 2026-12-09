<?php
/**
 * Home: seed data for the browser leak and error scan
 *
 * Gives the test user's Home a portlet with a list in it: InfoLog's entries, which infolog seeds.
 * Home's own scenario (scenarios.mts beside this file) reloads every portlet, a portlet with a list
 * is the one with most to rebuild and to let go of.
 *
 * Run by api/tests/scan/seed.php in a session of the scan's test user, which provides $scan (the
 * user and a method to set its preferences). Idempotent: the portlet is a preference of the user,
 * setting it again changes nothing.
 *
 * @link https://www.egroupware.org
 * @package home
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

/** @var object $scan */
(static function(object $scan) : void
{
	if (empty($GLOBALS['egw_info']['user']['apps']['infolog']))
	{
		throw new Exception('home: the test user can not run infolog, whose list the portlet shows');
	}
	// a portlet is a preference named by its id
	$id = 'portlet_scan_seed_infolog';
	$scan->preferences('home', [$id => [
		'id'       => $id,
		'class'    => 'infolog_favorite_portlet',
		'appname'  => 'infolog',
		'favorite' => 'blank',
		'row'      => 1,
		'col'      => 1,
		'width'    => 8,
		'height'   => 6,
	]]);
})($scan);
