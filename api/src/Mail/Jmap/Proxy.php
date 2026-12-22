<?php
/**
 * EGroupware Api: server-side JMAP-over-HTTP auth-swapping proxy
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

namespace EGroupware\Api\Mail\Jmap;

use EGroupware\Api;
use EGroupware\Api\Mail\Account;
use EGroupware\Api\Mail\Imap\Jmap as ImapJmap;

/**
 * Forwards a browser's JMAP traffic (mail/jmap.php) to a real native-JMAP mail server (eg.
 * Stalwart), authenticating with whatever credential is actually stored for the account (a real
 * password or an app-password alike) instead of a client-exposable Bearer token - used whenever
 * Mail\Imap\Jmap::jmapBootstrap()/Mail\Imap\Stalwart::jmapBootstrap() can't hand the client a
 * token at all (see those methods' own docblocks for why).
 *
 * Deliberately a thin forwarding controller, not a session implementation of its own (unlike
 * Mail\Jmap\Imap, the raw-IMAP shim this class is a sibling of): every method here resolves the
 * account's own already-working JMAP session (Mail\Imap\Jmap::jmapClient()) and relays the
 * request/response through it essentially unchanged - no JMAP semantics are reimplemented here.
 *
 * $accountId everywhere below is EGroupware's own acc_id (same meaning mail/jmap.php's existing
 * "accountId" query parameter already has for the local shim) - NEVER the real server's own
 * opaque JMAP accountId, which only ever matters for the download/upload URL templates'
 * "{accountId}" placeholder and is exposed under the distinct name "jmapAccountId" instead, so the
 * two meanings never collide in one query string.
 */
class Proxy
{
	/**
	 * Resolve $accountId to its already-working native-JMAP server object, strictly scoped to the
	 * CURRENTLY LOGGED IN user - same ACL-scoping mechanism Mail\Jmap\Imap::imapServer() already
	 * relies on for the local shim (Account::read() without a $called_for override restricts to
	 * the current user's own account memberships, throwing Api\Exception\NotFound otherwise).
	 *
	 * @param string $accountId
	 * @return ImapJmap
	 * @throws Api\Exception\NotFound $accountId isn't valid for the current session's user
	 * @throws Api\Exception $accountId is valid, but not actually a native-JMAP account (eg. a
	 *  stale sessionUrl outliving an admin reconfiguring the account - not expected in normal use)
	 */
	private static function jmapServer(string $accountId) : ImapJmap
	{
		$imapServer = Account::read((int)$accountId)->imapServer();
		if (!($imapServer instanceof ImapJmap))
		{
			throw new Api\Exception("Account $accountId is not a native-JMAP account");
		}
		return $imapServer;
	}

	/**
	 * @param string $accountId
	 * @return Http the account's already-working JMAP session (Basic-Auth, or Bearer if a token
	 *  happens to be available too - both forward identically through jmapCall()/api())
	 */
	private static function jmapClient(string $accountId) : Http
	{
		return self::jmapServer($accountId)->jmapClient();
	}

	/**
	 * Session discovery document (RFC 8620 §2) - the real server's own document, rewritten by
	 * rewriteSession() below.
	 *
	 * @param string $accountId
	 * @return array
	 */
	public static function session(string $accountId) : array
	{
		$jmap = self::jmapClient($accountId);
		$real = (array)$jmap->api($jmap->sessionUrl());

		return self::rewriteSession($real, Api\Framework::getUrl(Api\Framework::link('/mail/jmap.php')), $accountId);
	}

	/**
	 * Pure rewrite of a real JMAP session document into one that routes the client back through
	 * us - only apiUrl/downloadUrl/uploadUrl are rewritten and eventSourceUrl/the websocket
	 * capability dropped (push already works independently, see Mail\Imap\Jmap::jmapBootstrap()'s
	 * own docblock; omitting these is what keeps JamWebSocketClient from ever attempting a
	 * WebSocket to the real server). Everything else (capabilities, accounts, primaryAccounts,
	 * username, state) is passed through verbatim - not sensitive, already exposed to the client
	 * in the direct-Bearer-token bootstrap case too. Split out (no live connection involved) so
	 * it's unit-testable via ReflectionMethod, same reasoning as Mail\Imap\Jmap::rescuePortFor().
	 *
	 * @param array $real the real server's own decoded session document
	 * @param string $url our own mail/jmap.php URL (see Api\Framework::getUrl()'s own absolute-URL
	 *  reasoning, documented at Mail\Jmap\Imap::session())
	 * @param string $accountId EGroupware acc_id
	 * @return array
	 */
	private static function rewriteSession(array $real, string $url, string $accountId) : array
	{
		$real['apiUrl'] = $url.'?accountId='.urlencode($accountId);
		$real['downloadUrl'] = $url.'?download=1&accountId='.urlencode($accountId).
			'&jmapAccountId={accountId}&blobId={blobId}&type={type}&name={name}';
		$real['uploadUrl'] = $url.'?upload=1&accountId='.urlencode($accountId).'&jmapAccountId={accountId}';
		unset($real['eventSourceUrl']);
		if (isset($real['capabilities']) && is_array($real['capabilities']))
		{
			unset($real['capabilities']['urn:ietf:params:jmap:websocket']);
		}
		return $real;
	}

	/**
	 * Pure URI-template substitution (RFC 8620 §6, the same %-less substitution jmap-jam itself
	 * uses) - rawurlencode()s each value. Split out purely for unit-testability.
	 *
	 * @param string $template eg. "https://host/path?blobId={blobId}"
	 * @param array<string,string> $values placeholder name (without braces) => raw value
	 * @return string
	 */
	private static function substituteTemplate(string $template, array $values) : string
	{
		$pairs = [];
		foreach ($values as $name => $value)
		{
			$pairs['{'.$name.'}'] = rawurlencode($value);
		}
		return strtr($template, $pairs);
	}

	/**
	 * JSON method-call dispatch (RFC 8620 §3.3) - forwarded essentially verbatim.
	 *
	 * Deliberately NOT a raw-bytes passthrough (bypassing jmapCall()'s own JSON decode/re-encode):
	 * nothing in mail/js/jmap.ts ever sends the optional "createdIds" top-level field jmapCall()'s
	 * request shape doesn't carry, so in this codebase's actual usage jmapCall() is already
	 * byte-for-byte equivalent to what the browser would have sent the real server directly - a
	 * future "we need createdIds" feature should revisit this.
	 *
	 * @param string $accountId
	 * @param array $methodCalls [string $method, array $args, string $id][]
	 * @param string|array|null $using
	 * @return array the real server's own decoded response, unmodified
	 * @throws \InvalidArgumentException malformed $methodCalls (jmapCall()'s own validation)
	 * @throws Api\Exception\Http a genuine non-2xx from the real server
	 */
	public static function dispatch(string $accountId, array $methodCalls, $using=null) : array
	{
		return self::jmapClient($accountId)->jmapCall($methodCalls, $using);
	}

	/**
	 * Blob download (RFC 8620 §6.2) - relays the REAL response headers (Content-Type/Disposition/
	 * Length) back to the browser, not synthetic ones (unlike the local shim's own download(),
	 * which has no real response to draw them from, only the caller-supplied $name/$type).
	 *
	 * @param string $accountId EGroupware acc_id
	 * @param string $jmapAccountId the real server's own opaque accountId (NOT EGroupware's)
	 * @param string $blobId
	 * @param string $name fallback Content-Disposition filename, only if the real response has none
	 * @param string $type fallback Content-Type, only if the real response has none
	 */
	public static function download(string $accountId, string $jmapAccountId, string $blobId, string $name, string $type) : void
	{
		$jmap = self::jmapClient($accountId);
		$url = self::substituteTemplate($jmap->downloadUrl, [
			'accountId' => $jmapAccountId,
			'blobId' => $blobId,
			'type' => $type,
			'name' => $name,
		]);
		$response_header = [];
		$bytes = (string)$jmap->api($url, 'GET', '', ['Accept: */*'], $response_header);

		header('Content-Type: '.($response_header['content-type'] ?? $type));
		header('Content-Disposition: '.($response_header['content-disposition'] ?? 'inline; filename="'.addslashes($name).'"'));
		header('Content-Length: '.($response_header['content-length'] ?? strlen($bytes)));
		echo $bytes;
	}

	/**
	 * Blob upload (RFC 8620 §6.3) - raw bytes forwarded verbatim, real response relayed verbatim
	 * (not just the blobId the convenience uploadBlob() client helper would extract).
	 *
	 * @param string $accountId
	 */
	public static function upload(string $accountId) : void
	{
		$jmapAccountId = (string)($_GET['jmapAccountId'] ?? '');
		$type = $_SERVER['CONTENT_TYPE'] ?? 'application/octet-stream';
		$bytes = file_get_contents('php://input');

		// same defense-in-depth as Mail\Jmap\Imap::upload()'s own CONTENT_LENGTH sanity check:
		// past PHP's own post_max_size, file_get_contents('php://input') silently reads
		// empty/truncated rather than throwing
		$contentLength = $_SERVER['CONTENT_LENGTH'] ?? null;
		if ($contentLength !== null && ctype_digit((string)$contentLength) && strlen($bytes) !== (int)$contentLength)
		{
			http_response_code(400);
			echo json_encode([
				'type' => 'urn:ietf:params:jmap:error:limit',
				'status' => 400,
				'detail' => 'The uploaded file is larger than the server is willing to process.',
				'limit' => 'maxSizeUpload',
			], JSON_UNESCAPED_SLASHES);
			return;
		}

		$jmap = self::jmapClient($accountId);
		$url = self::substituteTemplate($jmap->uploadUrl, ['accountId' => $jmapAccountId]);
		echo json_encode($jmap->api($url, 'POST', $bytes, ['Content-Type: '.$type]), JSON_UNESCAPED_SLASHES);
	}
}
