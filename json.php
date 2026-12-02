<?php
/**
 * EGroupware - general JSON handler for EGroupware
 *
 * @link http://www.egroupware.org
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage ajax
 * @author Andreas Stoeckel <as@stylite.de>
 */

use EGroupware\Api;
use EGroupware\Api\Egw;
use EGroupware\Api\Json;

/**
 * callback if the session-check fails, redirects to login.php, if no valid basic auth credentials given
 *
 * @param array &$anon_account anon account_info with keys 'login', 'passwd' and optional 'passwd_type'
 * @return boolean|string true if we allow anon access and anon_account is set, a sessionid or false otherwise
 */
function login_redirect(&$anon_account)
{
	// allow to make json calls via basic auth
	if (!empty($_SERVER['PHP_AUTH_USER']) && !empty($_SERVER['PHP_AUTH_PW']) &&
		($session_id = Api\Header\Authenticate::autocreate_session_callback($anon_account)))
	{
		return $session_id;
	}
	Json\Request::isJSONRequest(true);	// because Api\Json\Request::parseRequest() is not (yet) called
	$response = Json\Response::get();
	$response->apply('framework.callOnLogout');
	$response->redirect($GLOBALS['egw_info']['server']['webserver_url'].'/login.php?cd=10', true);

	// under PHP 8 the destructor is called to late and the response is not send
	$GLOBALS['egw']->__destruct();
	exit();
}

/**
 * Exception handler for xajax, return the message (and trace, if enabled) as alert() to the user
 *
 * Does NOT return!
 *
 * @param Exception|Error $e
 */
function ajax_exception_handler($e)
{
	// handle redirects without logging
	if (is_a($e, 'EGroupware\\Api\\Exception\\Redirect'))
	{
		Egw::redirect($e->url, $e->app);
	}
	// logging all exceptions to the error_log
	$message = null;
	if (function_exists('_egw_log_exception'))
	{
		_egw_log_exception($e,$message);
	}
	$response = Json\Response::get();
	$message .= ($message ? "\n\n" : '').$e->getMessage();

	$message .= "\n\n".$e->getFile().' ('.$e->getLine().')';
	// only show trace (incl. function arguments) if explicitly enabled, eg. on a development system
	if ($GLOBALS['egw_info']['server']['exception_show_trace'])
	{
		$message .= "\n\n".$e->getTraceAsString();
	}
	$response->message($message, 'error');

	// under PHP 8 the destructor is called to late and the response is not send
	$GLOBALS['egw']->__destruct();
	exit;
}

/**
 * Write one line to the opt-in json.php benchmark log, if $GLOBALS['json_benchmark_log'] is set
 * to a writable file path (set it in header.inc.php - deliberately a bare global, NOT under
 * $GLOBALS['egw_info']['server'], since that gets wholesale-overwritten from loader.php's
 * per-session egw_info cache on any request after the first, see loader.php:62).
 *
 * @param float $t_start request start, from $_SERVER['REQUEST_TIME_FLOAT']
 */
function json_benchmark_log($t_start)
{
	if (empty($GLOBALS['json_benchmark_log'])) return;

	$t_session = Api\Session::$session_start_time ?? $t_start;
	$t_end = microtime(true);
	$line = sprintf("%s.%06d pid=%d sess=%s app=%s menuaction=%s session_wait_ms=%.1f processing_ms=%.1f total_ms=%.1f\n",
		date('Y-m-d\TH:i:s', (int)$t_start), ($t_start - floor($t_start)) * 1e6,
		getmypid(),
		substr($GLOBALS['egw']->session->sessionid ?? '', 0, 8),
		$GLOBALS['egw_info']['flags']['currentapp'] ?? '',
		$_GET['menuaction'] ?? '',
		($t_session - $t_start) * 1000,
		($t_end - $t_session) * 1000,
		($t_end - $t_start) * 1000
	);
	file_put_contents($GLOBALS['json_benchmark_log'], $line, FILE_APPEND | LOCK_EX);
}

// set our own exception handler, to not get the html from eGW's default one
set_exception_handler('ajax_exception_handler');

// Concurrency/session-handler benchmark log, disabled unless header.inc.php sets
// $GLOBALS['json_benchmark_log'] to a writable file path. One line per
// request, with absolute high-precision timestamps (to reconstruct which requests overlapped,
// eg. as a Gantt-style timeline of one page's F5 reload) plus derived phase durations:
// - session_wait_ms: request start to Api\Session::$session_start_time, ie. the moment
//   session_start() inside Session::verify() actually returned. This is where PHP's native
//   session-file locking blocks a request behind another concurrent one carrying the same
//   session cookie - the number to compare between the default file/memcached handler and a
//   non-locking handler like Session\Redis.
// - processing_ms: session_start_time to just before Egw::__destruct() - everything after the
//   session became available (menuaction handler, template processing, response encoding).
// - total_ms: request start to just before Egw::__destruct().
// To get the overall "F5 reload took Ns" figure, take the last request's t_start+total_ms minus
// the first request's t_start across the batch of requests one page load fired.
// $_SERVER['REQUEST_TIME_FLOAT'] is set by PHP itself before any of our code runs, so it's used
// as request-start instead of taking our own microtime(true) here.
$json_benchmark_t0 = $_SERVER['REQUEST_TIME_FLOAT'];

try {
	if (!isset($_GET['menuaction']))
	{
		throw new InvalidArgumentException('Missing menuaction GET parameter', 998);
	}
	if (strpos($_GET['menuaction'],'::') !== false && strpos($_GET['menuaction'],'.') === false)	// static method name app_something::method
	{
		@list($className,$functionName,$handler) = explode('::',$_GET['menuaction'])+[2 => null];

		if (substr($className, 0, 11) == 'EGroupware\\')
		{
			list(,$appName) = explode('\\', strtolower($className));
		}
		else
		{
			list($appName) = explode('_',$className);
		}
	}
	else
	{
		@list($appName, $className, $functionName, $handler) = explode('.', $_GET['menuaction'])+[null, null, null, null];
	}
	//error_log("json.php: appName=$appName, className=$className, functionName=$functionName, handler=$handler");

	$GLOBALS['egw_info'] = array(
		'flags' => array(
			'currentapp'			=> $appName,
			'noheader'		=> True,
			'disable_Template_class'	=> True,
			'autocreate_session_callback' => 'login_redirect',
			'no_exception_handler' => true,	// we already installed our own
			// only log ajax requests which represent former GET requests or submits
			// cuts down updates to egw_access_log table
			'no_dla_update' => !preg_match('/(Etemplate::ajax_process_content|\.jdots_framework\.ajax_exec\.template)/', $_GET['menuaction']),
		)
	);
	include_once('./header.inc.php');

	// Close the session as early as possible, so it does not block other concurrent json.php
	// requests carrying the same session cookie for their full duration (PHP's default session
	// locking otherwise serializes them). Anything written to the session-cache after this point
	// (Api\Cache::setSession()/getSession()/unsetSession()) is captured by Cache's closed-session
	// write buffer and re-applied by Cache::flush_session_writes(), registered below to run right
	// before the response is flushed to the client (Egw::__destruct()'s pre-close callback pass).
	Egw::on_shutdown([Api\Cache::class, 'flush_session_writes']);
	$GLOBALS['egw']->session->commit_session();

	//Create a new json handler
	$json = new Json\Request();

	// check if we have a real json request
	if (strpos($_SERVER['CONTENT_TYPE'], 'application/json') === 0)
	{
		$json->parseRequest($_GET['menuaction'], file_get_contents('php://input'));
	}
	// json_data is only accepted via POST now (GET/$_REQUEST no longer read), except this one
	// read-only, side-effect-free call, which deliberately uses GET so browsers can revalidate
	// it via ETag/304 (see Framework::ajax_get_preference()).
	elseif ($className === 'EGroupware\\Api\\Framework' && $functionName === 'ajax_get_preference')
	{
		$json->parseRequest($_GET['menuaction'], $_GET['json_data'] ?? '');
	}
	else
	{
		// fail loud, not silently, if json_data still arrives via GET somewhere we missed
		if (isset($_GET['json_data']))
		{
			error_log('json.php: rejected json_data sent via GET from IP '.$_SERVER['REMOTE_ADDR'].
				' to '.$_SERVER['REQUEST_METHOD'].' '.$_SERVER['REQUEST_URI']);
			throw new InvalidArgumentException('json_data must be sent via POST, not GET', 997);
		}
		$json->parseRequest($_GET['menuaction'], $_POST['json_data'] ?? '');
	}
	Json\Response::get();

	json_benchmark_log($json_benchmark_t0);

	// run egw destructor now explicit, in case a (notification) email is send via Egw::on_shutdown(),
	// as stream-wrappers used by Horde Smtp fail when PHP is already in destruction
	$GLOBALS['egw']->__destruct();
}
// missing menuaction GET parameter or request:parameters object or unparsable JSON
catch (\InvalidArgumentException $e) {
	if (isset($json)) $json->isJSONRequest(false);	// no regular json request processing

	// give a proper HTTP status 400 Bad Request with some JSON payload explaining the problem
	http_response_code(400);
	header('Content-Type: application/json');
	echo json_encode(array('error' => $e->getMessage(), 'errno' => $e->getCode()));
}
// other exceptions are handled by our ajax_exception_handler sending them back as alerts to client-side