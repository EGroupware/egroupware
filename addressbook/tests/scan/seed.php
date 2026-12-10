<?php
/**
 * Addressbook: seed data for the browser leak and error scan
 *
 * Gives the contact list enough rows that it scrolls: contacts owned by the test user.
 * Run by api/tests/scan/seed.php in a session of the scan's test user, which provides $scan (the
 * user, the number of rows wanted, titles, and the loop creating the missing rows). Idempotent: only
 * rows missing from the wanted number are created, nothing is changed or deleted.
 *
 * @link https://www.egroupware.org
 * @package addressbook
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api;

/** @var object $scan */
(static function(object $scan) : void
{
	$contacts = new Api\Contacts();
	$scan->seed('addressbook', $scan->seeded('egw_addressbook', 'n_family', 'contact_owner'), $scan->rows,
		static function(int $n) use ($contacts, $scan)
		{
			$contact = [
				'owner'    => $scan->account_id,
				'tid'      => 'n',
				'n_given'  => ucfirst($scan->words[$n % 10]),
				'n_family' => sprintf('%s %03d', $scan->prefix, $n),
				'org_name' => 'Scan seed org '.($n % 20),
				'email'    => "seed$n@example.invalid",
				'tel_work' => sprintf('+1 555 01%03d', $n),
			];
			if (!$contacts->save($contact, true)) throw new Exception("addressbook: can not save contact $n: ".$contacts->error);
		});
})($scan);
