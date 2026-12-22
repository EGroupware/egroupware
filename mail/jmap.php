<?php
/**
 * EGroupware Mail: local JMAP server for plain IMAP accounts - HTTP entrypoint
 *
 * Thin front-controller: boots EGroupware (same technique as json.php), then hands the
 * request straight to EGroupware\Api\Mail\Jmap\Imap. See that class's docblock for the actual
 * design/scope of this local JMAP shim.
 *
 * @link https://www.egroupware.org
 * @author Ralf Becker <rb-AT-egroupware.org>
 * @copyright (c) 2026 by EGroupware GmbH <info-AT-egroupware.org>
 * @package mail
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

// transparent output-compression turns the (pre)view GET response chunked, ie. no Content-Length -
// browsers won't cache a response without one (same reasoning/fix as api/images.php)
ini_set('zlib.output_compression', 0);

/**
 * Called by Api\Egw::verify_session(), if there's no valid EGroupware session
 *
 * We're an API endpoint consumed by fetch(), not a page navigation, so we
 * answer with a JMAP-shaped 401 instead of the usual HTML redirect to login.
 *
 * @param mixed &$account unused, required by the autocreate_session_callback signature
 */
function mail_jmap_unauthorized(&$account)
{
	unset($account);
	http_response_code(401);
	header('Content-Type: application/json; charset=utf-8');
	echo json_encode(['type' => 'urn:ietf:params:jmap:error:notAuthorized'], JSON_UNESCAPED_SLASHES);
	exit;
}

$GLOBALS['egw_info'] = array(
	'flags' => array(
		'disable_Template_class' => true,
		'noheader' => true,
		'currentapp' => 'mail',
		'autocreate_session_callback' => 'mail_jmap_unauthorized',
		'no_exception_handler' => true,
		// without this, Api\Session::cache_control() (called right before session_start(), see
		// Session.php) defaults to session_cache_limiter('nocache') - which sends Pragma: no-cache
		// and an already-expired Expires header at session-start time, before our own GET branch's
		// Cache-Control/ETag headers below even run. header() only replaces a header of the same
		// name, so that stale Pragma/Expires would otherwise linger and force revalidation on every
		// request - same reasoning/fix as api/images.php's 'nocachecontrol' => true.
		'nocachecontrol' => true,
	),
);
// the client may already have given up before we even boot EGroupware (slow session/DB startup) -
// cheapest possible place to notice and skip the whole bootstrap
if (connection_aborted()) exit;
include(dirname(__DIR__).'/header.inc.php');
if (connection_aborted()) exit;

// release session, as this endpoint is stateless (stores nothing in $_SESSION) and it
// blocks parallel requests otherwise - same pattern as api/avatar.php, api/images.php, ...
$GLOBALS['egw']->session->commit_session();

use EGroupware\Api\Session;
use EGroupware\Api\Mail\Account;
use EGroupware\Api\Mail\Imap\Jmap as ImapJmap;
use EGroupware\Api\Mail\Jmap\Imap as JmapImap;
use EGroupware\Api\Mail\Jmap\Proxy;
use EGroupware\Api\Exception\Http as JmapHttpError;

/**
 * Whether $accountId should be served by the auth-swapping Proxy (a genuine native-JMAP account,
 * eg. Stalwart, whose jmapBootstrap() couldn't hand the client a Bearer token at all - see
 * Mail\Imap\Jmap::jmapBootstrap()/Mail\Imap\Stalwart::jmapBootstrap()) instead of our own local
 * raw-IMAP shim (JmapImap). "0" is the in-file demo/test fixture (Account::read('0') would throw)
 * - always the shim, never the proxy.
 *
 * @param string $accountId
 * @return bool
 */
function mail_jmap_use_proxy(string $accountId) : bool
{
	return $accountId !== '0' && $accountId !== '' &&
		(Account::read((int)$accountId)->imapServer() instanceof ImapJmap);
}

/**
 * Relay a genuine HTTP/JMAP error from the real server (reached via Proxy) to the browser with
 * its real status code and body - never swallowed into a generic 500, so the client sees what
 * actually happened, same as if it had talked to that server directly.
 *
 * @param JmapHttpError $e
 */
function mail_jmap_relay_http_error(JmapHttpError $e) : void
{
	http_response_code($e->getCode() ?: 502);
	header('Content-Type: '.(($e->response_headers['content-type'] ?? null) ?: 'application/json; charset=utf-8'));
	echo $e->response ?? json_encode(['type' => 'serverFail', 'description' => $e->getMessage()], JSON_UNESCAPED_SLASHES);
}

// Blob download (RFC 8620 §6.2): plain GET matching the "downloadUrl" template from session()
// below, not part of the regular JSON method-call dispatch (jmap-jam calls this separately, see
// JmapImap::download()'s docblock).
if ($_SERVER['REQUEST_METHOD'] !== 'POST' && isset($_GET['download']))
{
	try
	{
		$accountId = (string)($_GET['accountId'] ?? '');
		if (mail_jmap_use_proxy($accountId))
		{
			Proxy::download($accountId, (string)($_GET['jmapAccountId'] ?? ''), (string)($_GET['blobId'] ?? ''),
				(string)($_GET['name'] ?? 'download'), (string)($_GET['type'] ?? 'application/octet-stream'));
		}
		else
		{
			JmapImap::download($accountId, (string)($_GET['blobId'] ?? ''),
				(string)($_GET['name'] ?? 'download'), (string)($_GET['type'] ?? 'application/octet-stream'));
		}
	}
	catch (JmapHttpError $e)
	{
		mail_jmap_relay_http_error($e);
	}
	catch (\Throwable $e)
	{
		http_response_code(404);
	}
	exit;
}

// Blob upload (RFC 8620 §6.3): POST of raw bytes matching the "uploadUrl" template from session()
// below - jmap-jam substitutes {accountId} into the query string before POSTing, so this is a POST
// with a non-JSON (raw binary) body, handled separately from the JSON method-call dispatch below.
if ($_SERVER['REQUEST_METHOD'] === 'POST' && isset($_GET['upload']))
{
	header('Content-Type: application/json; charset=utf-8');
	try
	{
		$accountId = (string)($_GET['accountId'] ?? '');
		if (mail_jmap_use_proxy($accountId))
		{
			Proxy::upload($accountId);
		}
		else
		{
			JmapImap::upload($accountId);
		}
	}
	catch (JmapHttpError $e)
	{
		mail_jmap_relay_http_error($e);
	}
	catch (\Throwable $e)
	{
		http_response_code(500);
		echo json_encode(['type' => 'serverFail', 'description' => $e->getMessage()], JSON_UNESCAPED_SLASHES);
	}
	exit;
}

header('Content-Type: application/json; charset=utf-8');

// Cacheable GET dispatch: same method-call shape as the POST branch below, but methodCalls/using
// arrive PHP http_build_query()-style (plain $_GET bracket-array params, see mail/js/jmap.ts's
// phpBuildQuery()) instead of a JSON-encoded POST body - no json_decode() needed here, PHP already
// parsed the nested array for us. "using" is accepted for parity but, same as the POST branch,
// never read - this shim doesn't validate against it. This lets the browser's own HTTP cache
// handle repeat requests instead of us keeping anything in server-side memory (a permanent leak
// across requests). Only ever sent by mail/js/jmap.ts for the local shim's (pre)view body fetch -
// real JMAP servers require POST (RFC 8620 §3.3), so a real Stalwart account never reaches this -
// a proxied native-JMAP account's own apiUrl is never advertised with this GET convention either
// (Proxy::session() only ever builds the plain POST-only apiUrl JmapImap::session() itself uses
// for the local shim), so this branch always means JmapImap, never Proxy.
//
// The ETag is a weak validator over the raw query string, not the response: for this shim, the
// response is a pure function of the request args (an IMAP UID/part's content is immutable once
// fetched), so a matching If-None-Match answers 304 before doing any IMAP work at all, not just
// before re-sending bytes already in the browser's cache.
if ($_SERVER['REQUEST_METHOD'] !== 'POST' && isset($_GET['methodCalls']))
{
	$etag = '"'.sha1($_SERVER['QUERY_STRING']).'"';
	// Cache-Control/ETag are deliberately sent ONLY once we know the response is genuinely valid
	// (below, right before echo'ing a confirmed-good $content) - NOT unconditionally up front like
	// this used to. A client can only ever present an If-None-Match matching THIS etag if it
	// already received a previously cached SUCCESSFUL response for the exact same query string, so
	// answering 304 straight away here (before redoing any IMAP work) stays safe even though the
	// headers below aren't sent yet at this point.
	if (trim($_SERVER['HTTP_IF_NONE_MATCH'] ?? '') === $etag)
	{
		// same helper api/categories.php uses - a plain header('Cache-Control: ...') only sets that
		// one header, but browsers also expect a matching Expires header (this session was already
		// started with the 'private_no_expire' limiter, from the 'nocachecontrol' flag above, so
		// this call's $expire/$private mismatch against that is what makes it actually send the
		// headers - see Session::cache_control()'s "session already started" branch)
		Session::cache_control(864000, true);
		header('ETag: '.$etag);
		http_response_code(304);
		exit;
	}
	// CSRF guard (GHSA-633g-x4qg-3xq3): this GET branch exists only so the browser's HTTP cache
	// can serve repeat (pre)view-body fetches (see emailGetViaCacheableGet() in mail/js/jmap.ts,
	// the only caller) - a plain cross-site GET still carries the session cookie (SameSite=Lax
	// allows it on a top-level navigation), so without this check any JMAP write method
	// (Mailbox/set, Email/set, ...) reachable via dispatch() could be triggered from another
	// origin. Reject anything that isn't the documented cacheable read before doing any IMAP
	// work, same as a real JMAP server requiring POST (RFC 8620 §3.3) for everything else.
	foreach ((array)$_GET['methodCalls'] as $call)
	{
		if ((((array)$call)[0] ?? null) !== 'Email/get')
		{
			http_response_code(405);
			header('Allow: POST');
			echo json_encode(['type' => 'serverFail', 'description' => 'Only Email/get is allowed via GET'], JSON_UNESCAPED_SLASHES);
			exit;
		}
	}
	ob_start();
	try
	{
		// JSON_THROW_ON_ERROR (same as this file's POST-branch json_decode() already uses) - a
		// bare json_encode() failing (eg. a stray invalid-utf8 byte anywhere in the tree) returns
		// `false` rather than throwing, which fell straight through the catch below entirely before
		// 2026-09-18: silently echo'ing an empty body while STILL sending a 10-day Cache-Control+
		// ETag as if it had succeeded. The browser then cached that empty response under this exact
		// query string for the next 10 days, permanently masking even an already-fixed server-side
		// bug behind a stale, unrecoverable empty result - found live (ralf): forwarding a real
		// message kept failing with "Unexpected end of JSON input" long after the actual root cause
		// (Api\Mail\Jmap\Imap::fetchBodyValue(), see its own docblock) was already fixed and
		// deployed, purely because the browser never asked the server again.
		$content = json_encode([
			'methodResponses' => JmapImap::dispatch((array)$_GET['methodCalls']),
			'sessionState' => '0',
		], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
	}
	catch (\Throwable $e)
	{
		ob_end_clean();
		// deliberately NO Cache-Control/ETag here - never let an error response get stuck in the
		// browser's HTTP cache, see the docblock above
		http_response_code(500);
		echo json_encode(['type' => 'serverFail', 'description' => $e->getMessage()], JSON_UNESCAPED_SLASHES);
		exit;
	}
	// discard the (empty, since $content was built without echo'ing) buffer - kept only so a stray
	// direct-output warning/notice during dispatch() above would have shown up if we'd echoed it
	ob_end_clean();

	Session::cache_control(864000, true);
	header('ETag: '.$etag);

	// we run our own gzip compression, to set a correct Content-Length of the encoded content
	if (in_array('gzip', explode(',', $_SERVER['HTTP_ACCEPT_ENCODING'] ?? '')) && function_exists('gzencode'))
	{
		$content = gzencode($content);
		header('Content-Encoding: gzip');
	}

	header('Content-Length: '.bytes($content));
	echo $content;
	exit;
}

$accountId = (string)($_GET['accountId'] ?? '');
$useProxy = false;	// only ever flips true once mail_jmap_use_proxy() below actually confirms it -
	// runDeferredWork()'s own guard further down relies on this safe default if an exception is
	// thrown before that confirmation even runs
try
{
	$useProxy = mail_jmap_use_proxy($accountId);
	if ($_SERVER['REQUEST_METHOD'] === 'POST')
	{
		$request = json_decode(file_get_contents('php://input'), true, 512, JSON_THROW_ON_ERROR);
		$methodCalls = (array)($request['methodCalls'] ?? []);
		// Proxy::dispatch() returns the real server's OWN already-shaped {methodResponses,
		// sessionState,...} response object verbatim - unlike JmapImap::dispatch() (just the
		// array of method-response triples), it must NOT be wrapped again here.
		echo json_encode($useProxy ? Proxy::dispatch($accountId, $methodCalls, $request['using'] ?? null) : [
			'methodResponses' => JmapImap::dispatch($methodCalls),
			'sessionState' => '0',
		], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
	}
	else
	{
		echo json_encode($useProxy ? Proxy::session($accountId) : JmapImap::session(),
			JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES);
	}
}
catch (JmapHttpError $e)
{
	mail_jmap_relay_http_error($e);
}
catch (\InvalidArgumentException $e)
{
	// malformed methodCalls shape, from Proxy::dispatch()->jmapCall()'s own validation
	http_response_code(400);
	echo json_encode(['type' => 'urn:ietf:params:jmap:error:notRequest', 'description' => $e->getMessage()],
		JSON_UNESCAPED_SLASHES);
}
catch (\EGroupware\Api\Exception\NotFound $e)
{
	http_response_code(404);
	echo json_encode(['type' => 'serverFail', 'description' => $e->getMessage()], JSON_UNESCAPED_SLASHES);
}
catch (\Throwable $e)
{
	http_response_code(500);
	echo json_encode(['type' => 'serverFail', 'description' => $e->getMessage()], JSON_UNESCAPED_SLASHES);
}
/**
 * Catch an otherwise-invisible fatal (eg. "Maximum execution time exceeded") during
 * JmapImap::runDeferredWork() - a real PHP fatal is NOT a catchable \Throwable (unlike a normal
 * Exception/Error), so runDeferredWork()'s own try/catch around each queued closure never sees
 * it at all; register_shutdown_function() + error_get_last() is the standard way to detect one
 * regardless. Found live 2026-09-07: a "delete all matching" batch of 354 messages never
 * completed and left zero trace anywhere (no exception in on-shutdown.log, no php-fpm pool log
 * entry, no client-visible rejection) - traced to exactly this: max_execution_time=90s (doc/
 * docker/fpm/Dockerfile) silently killing the deferred IMAP copy mid-flight. set_time_limit(0)
 * below removes that specific limit (safe here - fastcgi_finish_request() already happened, no
 * browser is waiting on this), but a production host can still enforce its own hard ceiling
 * (ralf: "on the hosting farm we still have a hard 300s limit for requests") that set_time_limit()
 * cannot override - this shutdown function is the backstop for that case (or any other fatal),
 * not a fix for it; a batch that's slow enough to hit a hard external limit will still need
 * chunking into multiple deferred passes, not attempted here.
 */
function mail_jmap_check_fatal_shutdown()
{
	$error = error_get_last();
	if ($error && in_array($error['type'], [E_ERROR, E_CORE_ERROR, E_COMPILE_ERROR, E_PARSE], true))
	{
		$message = 'Fatal error in deferred mail work: '.$error['message'].' ('.$error['file'].':'.$error['line'].')';
		error_log($message);
		try
		{
			(new \EGroupware\Api\Json\Push())->message(
				lang('A mail operation failed in the background - please check the current view is up to date'),
				'error'
			);
		}
		catch (\Throwable $push_e)
		{
			error_log('mail_jmap_check_fatal_shutdown(): also failed to push: '.$push_e->getMessage());
		}
	}
}

// the client already has its full response at this point - anything JmapImap::dispatch() (eg.
// EmailSubmission/set) queued via JmapImap::queueDeferredWork() (best-effort bookkeeping the user
// doesn't need to wait for - see that method's own docblock) runs AFTER this, not before, so a slow
// mail send doesn't keep the browser waiting on top of an already-successful send.
if (function_exists('fastcgi_finish_request'))
{
	fastcgi_finish_request();
	// same reasoning/fix as Egw::__destruct()'s own on-shutdown.log (api/src/Egw.php) - whatever
	// error_log() was pointed at before (syslog, php-fpm's own log, ...) is no longer somewhere we
	// can necessarily see once the fastcgi connection to the webserver is finished, so anything
	// runDeferredWork() below logs (its own try/catch around each queued closure, see that
	// method's docblock) needs an explicit, physical destination instead - found live 2026-09-07,
	// ralf: "the log neither contains an exception nor something with runDeferredWork" after a
	// deferred move silently failed.
	ini_set('error_log', dirname($GLOBALS['egw_info']['server']['files_dir']).'/on-shutdown.log');
	register_shutdown_function('mail_jmap_check_fatal_shutdown');
	// deferred work (IMAP moves/destroys, possibly hundreds of messages in one Horde command) runs
	// with no browser waiting on it any more - the classic max_execution_time is meant to bound a
	// user-facing request, not this background tail, see mail_jmap_check_fatal_shutdown()'s own
	// docblock for the still-real hosting-farm-level ceiling this can't remove.
	set_time_limit(0);
}
// Proxy::dispatch() is a synchronous forward with nothing to defer - this bookkeeping is
// specific to JmapImap's own raw-IMAP emulation
if (!$useProxy)
{
	JmapImap::runDeferredWork();
}
exit;
