<?php
/**
 * Mail end-to-end tests: give each test user its mail account
 *
 * Two EGroupware users read the same Stalwart mailbox: "<prefix>jmap" through Imap\Stalwart (the
 * browser talks JMAP to Stalwart, proxied by nginx under the same origin) and "<prefix>imap" through
 * plain Imap on port 143 (the browser talks to EGroupware's own JMAP layer over IMAP). As each user's
 * only account it is also their default, so the tests never switch profiles.
 *
 * Run inside the egroupware container by ci.sh, with E2E_USER_PREFIX, E2E_MAIL_USER and
 * E2E_MAIL_PASSWORD in the environment. Replaces any account it created before.
 *
 * @link https://www.egroupware.org
 * @package mail
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api;
use EGroupware\Api\Mail;

if (PHP_SAPI !== 'cli')
{
	die('<h1>'.basename(__FILE__).' must NOT be called as web-page --> exiting !!!</h1>');
}
$GLOBALS['egw_info'] = ['flags' => ['currentapp' => 'login', 'noheader' => true]];
require dirname(__DIR__, 3).'/header.inc.php';

$prefix = getenv('E2E_USER_PREFIX') ?: 'e2e';
$mail_user = getenv('E2E_MAIL_USER') ?: throw new Exception('E2E_MAIL_USER missing');
$mail_password = getenv('E2E_MAIL_PASSWORD') ?: throw new Exception('E2E_MAIL_PASSWORD missing');

$protocols = [
	'jmap' => [
		'acc_imap_type' => Mail\Imap\Stalwart::class,
		// "nginx", not "stalwart": that name is a sentinel Account::jmapUrl() passes through unchanged
		'acc_imap_host' => 'nginx',
		'acc_imap_port' => 80,
		'acc_imap_ssl'  => Mail\Account::JMAP_HTTP,
		'acc_smtp_host' => 'nginx',
		'acc_smtp_port' => 80,
		'acc_smtp_ssl'  => Mail\Account::JMAP_HTTP,
	],
	'imap' => [
		'acc_imap_type' => Mail\Imap::class,
		'acc_imap_host' => 'stalwart',
		'acc_imap_port' => 143,
		'acc_imap_ssl'  => Mail\Account::SSL_NONE,
		'acc_smtp_host' => 'stalwart',
		'acc_smtp_port' => 587,
		'acc_smtp_ssl'  => Mail\Account::SSL_NONE,
	],
];

foreach ($protocols as $proto => $settings)
{
	$account_lid = $prefix.$proto;
	if (!($account_id = $GLOBALS['egw']->accounts->name2id($account_lid, 'account_lid', 'u')))
	{
		throw new Exception("User $account_lid does not exist, run ci.sh users");
	}
	// Account::write() records the current user as modifier
	$GLOBALS['egw_info']['user']['account_id'] = $account_id;
	$GLOBALS['egw_info']['user']['account_lid'] = $account_lid;

	$acc_name = "E2E $proto";
	foreach (Mail\Account::search($account_id, false) as $acc_id => $acc)
	{
		if ($acc->acc_name === $acc_name)
		{
			Mail\Account::delete($acc_id);
		}
	}
	$acc = Mail\Account::write($settings + [
		'acc_name'          => $acc_name,
		'acc_smtp_type'     => Mail\Smtp::class,
		'acc_imap_username' => $mail_user,
		'acc_imap_password' => $mail_password,
		'acc_smtp_auth_session' => false,
		'acc_smtp_username' => $mail_user,
		'acc_smtp_password' => $mail_password,
		'acc_user_editable' => false,
		'acc_further_identities' => false,
		'account_id'        => $account_id,
		'ident_realname'    => "E2E $proto",
		'ident_email'       => $mail_user,
	]);
	// make it the active account, in case the user had another one before
	// Preferences::save_repository() only stores them, if the CURRENT user's ACL does not make them
	// session-only - and in a CLI script without a user it does
	$GLOBALS['egw']->acl = new Api\Acl($account_id);
	$prefs = new Api\Preferences($account_id);
	$prefs->read_repository(false);
	$prefs->add('mail', 'ActiveProfileID', $acc['acc_id'], 'user');
	// no "Do you want to start your working time?" dialog over the mail UI after login
	$prefs->add('timesheet', 'workingtime_session', 'no', 'user');
	// the tests search the list for a mail, and wait for a sent one by searching again until it
	// arrived: no filter drawer opening on the empty result, over the preview the test checks next
	$prefs->add('common', 'filters_auto_open', '0', 'user');
	$prefs->save_repository(false, 'user');
	echo "$account_lid: mail account #$acc[acc_id] ($proto)\n";
}

