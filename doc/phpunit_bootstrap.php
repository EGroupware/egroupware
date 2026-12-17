<?php
/**
 * Run before PHPUnit starts - common stuff for _all_ tests, like getting
 * the autoloader.
 * This file is automatically run once before starting.
 *
 * @link http://www.egroupware.org
 * @author Nathan Gray
 * @package
 * @copyright (c) 2017  Nathan Gray
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

// PHP's CLI SAPI permanently blocks every later session.* ini_set()/session_name()/session_id()/
// session_start() call for the rest of the process the first time ANY warning (anywhere - eg. a
// vendor dependency's own deprecation notice, triggered by just loading the composer autoloader
// below) reaches real output - an undocumented quirk, unrelated to display_errors/error_reporting
// (verified: still happens with both off). An active output buffer at that exact moment defers it
// indefinitely, and output_buffering is the one setting that does that - but it's PHP_INI_PERDIR,
// fixable only at process startup (a real php.ini/conf.d file, or a -d flag), never via ini_set()
// from here: by the time this file's first line runs, the autoloader below has typically already
// triggered one such warning. So: if it's not already on, transparently re-exec this exact phpunit
// invocation with that one flag added, before anything else gets a chance to run. Found 2026-11-24
// chasing CacheSessionWriteTrackingTest flakiness (Cache::flush_session_writes()'s session_start()
// reopen landing after the lockout had already tripped).
if (!ini_get('output_buffering') && !getenv('EGW_PHPUNIT_OB_REEXEC'))
{
	putenv('EGW_PHPUNIT_OB_REEXEC=1');
	$cmd = array_merge([PHP_BINARY, '-d', 'output_buffering=On'], $_SERVER['argv']);
	passthru(implode(' ', array_map('escapeshellarg', $cmd)), $exit_code);
	exit($exit_code);
}

// autoloader & check_load_extension
require_once realpath(__DIR__.'/../api/src/loader/common.php');

// backward compatibility with PHPunit 5.7
if (!class_exists('\PHPUnit\Framework\TestCase') && class_exists('\PHPUnit_Framework_TestCase'))
{
    class_alias('\PHPUnit_Framework_TestCase', '\PHPUnit\Framework\TestCase');
    class_alias('\PHPUnit_Framework_ExpectationFailedException', '\PHPUnit\Framework\ExpectationFailedException');
}

// Needed to let Cache work
$GLOBALS['egw_info']['server']['temp_dir'] = '/tmp';
$GLOBALS['egw_info']['server']['install_id'] = 'PHPUnit test';
// Per-install settings that must not be committed, above all EGW_ADMIN_PASSWORD (see below).
// A git-ignored doc/phpunit.local.php returning ['NAME' => 'value', ...] is read here so those
// settings apply to every way the suite gets started - IDE, CLI, docker exec - instead of having
// to be re-entered as an environment variable per run configuration. The real environment always
// wins, so CI, which passes them in explicitly, is unaffected.
if (file_exists($local_settings = __DIR__.'/phpunit.local.php'))
{
	foreach((array)include $local_settings as $name => $value)
	{
		if (getenv($name) === false && !isset($_ENV[$name]))
		{
			$GLOBALS[$name] = $value;
		}
	}
}
// In CI/testing, align server webserver_url with EGW_URL when provided.
if (($egw_url = getenv('EGW_URL') ?: ($_ENV['EGW_URL'] ?? null) ?: ($GLOBALS['EGW_URL'] ?? null)))
{
	$path = parse_url($egw_url, PHP_URL_PATH);
	$GLOBALS['egw_info']['server']['webserver_url'] = $path ?: $egw_url;
}
// EGW_ADMIN_PASSWORD (for the "sysop" account, see doc/phpunit.xml) is generated fresh per
// install and supplied via environment or phpunit.local.php above, not committed - normalize
// into $GLOBALS so test code can keep reading $GLOBALS['EGW_ADMIN_PASSWORD'] like the other
// phpunit.xml <var> entries.
if (($egw_admin_password = getenv('EGW_ADMIN_PASSWORD') ?: ($_ENV['EGW_ADMIN_PASSWORD'] ?? null)))
{
	$GLOBALS['EGW_ADMIN_PASSWORD'] = $egw_admin_password;
}
// EGW_NONADMIN_USER/EGW_NONADMIN_PASSWORD (see doc/phpunit.xml) default to "demo"/"guest" for
// a fresh install, but are overridable via environment on installs where "demo" has a real
// mailbox and its login password doubles as its live mail password (see doc/phpunit.xml
// comment) - normalize into $GLOBALS['EGW_USER']/['EGW_PASSWORD'], the names the rest of the
// test suite (organizerLid(), LoggedInTest, etc.) already reads.
$GLOBALS['EGW_USER'] = getenv('EGW_NONADMIN_USER') ?: ($_ENV['EGW_NONADMIN_USER'] ?? null) ?: 'demo';
$GLOBALS['EGW_PASSWORD'] = getenv('EGW_NONADMIN_PASSWORD') ?: ($_ENV['EGW_NONADMIN_PASSWORD'] ?? null) ?: 'guest';
// Optional CI-only switch to disable custom push backends (eg. swoolepush)
// during PHPUnit runs to avoid network retries/backoff impacting runtime.
if ((string)getenv('EGW_DISABLE_PUSH_BACKENDS') === '1')
{
	\EGroupware\Api\Hooks::disable('push-backends');
}
// setting a working session.save_path
if (ini_get('session.save_handler') === 'files' && !is_writable(ini_get('session.save_path')) &&
	is_dir('/tmp') && is_writable('/tmp'))
{
	ini_set('session.save_path','/tmp');	// regular users may have no rights to apache's session dir
}
// set domain from doc/phpunit.xml
if (!isset($_SERVER['HTTP_HOST']) && $GLOBALS['EGW_DOMAIN'] !== 'default')
{
	$_SERVER['HTTP_HOST'] = $GLOBALS['EGW_DOMAIN'];
}

// tests add, change and delete users and groups:
// the mail hooks must not sync them to the real mail server of a managed mail account (eg. Stalwart)
EGroupware\Api\Mail\Hooks::$skipPluginHooks = true;

// Symlink api/src/fixtures/apps/* to root
// Fixture app install should not try to control host webserver services in CI/CLI.
putenv('EGW_START_WEBSERVER=');
foreach(scandir($path=__DIR__.'/../api/tests/fixtures/apps') as $app)
{
	if (is_dir($path.'/'.$app) && @file_exists($path.'/'.$app.'/setup/setup.inc.php')/* &&
		readlink(__DIR__.'/../'.$app) !== 'api/tests/fixtures/apps/'.$app*/)
	{
		@unlink(__DIR__.'/../'.$app);
		symlink('api/tests/fixtures/apps/'.$app, __DIR__.'/../'.$app);
		// install fixture app
		shell_exec(PHP_BINARY.' '.__DIR__.'/rpm-build/post_install.php --install-update-app '.$app);
	}
}