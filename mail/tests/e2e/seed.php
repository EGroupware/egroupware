<?php
/**
 * Mail end-to-end tests: (re)import every sample email into the test mailbox
 *
 * Empties the mailbox's INBOX, then imports each mail/tests/e2e/samples/*.eml unchanged via JMAP
 * (Blob upload + Email/import), so both test users - JMAP and IMAP - see byte-identical messages.
 *
 * Deliberately plain HTTP against Stalwart, not EGroupware's own mail classes: seeding must not
 * depend on the code under test.
 *
 * Run inside the egroupware container by ci.sh, with E2E_MAIL_USER and E2E_MAIL_PASSWORD set.
 *
 * @link https://www.egroupware.org
 * @package mail
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

if (PHP_SAPI !== 'cli')
{
	die('<h1>'.basename(__FILE__).' must NOT be called as web-page --> exiting !!!</h1>');
}

$user = getenv('E2E_MAIL_USER') ?: throw new Exception('E2E_MAIL_USER missing');
$password = getenv('E2E_MAIL_PASSWORD') ?: throw new Exception('E2E_MAIL_PASSWORD missing');
$base = getenv('E2E_STALWART_URL') ?: 'http://stalwart:8080';

// this empties the INBOX: only ever the test stack's own Stalwart and a mailbox on a domain reserved
// for testing (RFC 2606), never a real server or a real mailbox by accident
if (parse_url($base, PHP_URL_HOST) !== 'stalwart' ||
	!preg_match('/@(example\.(org|com|net)|[^@]+\.(example|invalid|test))$/i', $user))
{
	throw new Exception("Refusing to empty the INBOX of $user on $base: not the test stack's Stalwart and a test domain");
}

/**
 * HTTP request against Stalwart, authenticated as the test mailbox
 *
 * Session URLs (apiUrl, uploadUrl) carry Stalwart's public base URL, which is the nginx proxy -
 * rewritten to talk to Stalwart directly.
 */
function http(string $method, string $url, string $body = '', string $type = 'application/json') : array
{
	global $user, $password, $base;
	$url = preg_replace('#^https?://[^/]+#', $base, $url);
	$ch = curl_init($url);
	curl_setopt_array($ch, [
		CURLOPT_CUSTOMREQUEST  => $method,
		CURLOPT_USERPWD        => "$user:$password",
		CURLOPT_RETURNTRANSFER => true,
		CURLOPT_TIMEOUT        => 60,
		CURLOPT_HTTPHEADER     => ['Content-Type: '.$type],
	] + ($body !== '' ? [CURLOPT_POSTFIELDS => $body] : []));
	$response = curl_exec($ch);
	$status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
	if ($response === false || $status >= 300)
	{
		throw new Exception("$method $url: HTTP $status ".($response === false ? curl_error($ch) : $response));
	}
	return json_decode($response, true, 512, JSON_THROW_ON_ERROR);
}

function jmap(array $session, array $calls) : array
{
	$response = http('POST', $session['apiUrl'], json_encode([
		'using' => ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
		'methodCalls' => $calls,
	]));
	foreach ($response['methodResponses'] as [$name, $args])
	{
		if ($name === 'error' || !empty($args['notCreated']) || !empty($args['notDestroyed']))
		{
			throw new Exception('JMAP error: '.json_encode($response['methodResponses']));
		}
	}
	return $response['methodResponses'];
}

$session = http('GET', "$base/jmap/session");
$accountId = $session['primaryAccounts']['urn:ietf:params:jmap:mail'];

$inbox = jmap($session, [['Mailbox/query', ['accountId' => $accountId, 'filter' => ['role' => 'inbox']], 'q']])[0][1]['ids'][0]
	?? throw new Exception('No INBOX');

// start from an empty INBOX, so a removed or renamed sample does not linger
$existing = jmap($session, [['Email/query', ['accountId' => $accountId, 'filter' => ['inMailbox' => $inbox]], 'q']])[0][1]['ids'];
if ($existing)
{
	jmap($session, [['Email/set', ['accountId' => $accountId, 'destroy' => $existing], 'd']]);
}

$samples = glob(__DIR__.'/samples/*.eml');
sort($samples);
// one receivedAt per sample, a minute apart, so the list order is stable and matches the file order
$received = time() - count($samples) * 60;
foreach ($samples as $file)
{
	$upload = http('POST', str_replace('{accountId}', $accountId, $session['uploadUrl']),
		file_get_contents($file), 'message/rfc822');
	jmap($session, [['Email/import', [
		'accountId' => $accountId,
		'emails' => ['e' => [
			'blobId'     => $upload['blobId'],
			'mailboxIds' => [$inbox => true],
			'keywords'   => (object)[],
			'receivedAt' => gmdate('Y-m-d\TH:i:s\Z', $received += 60),
		]],
	], 'i']]);
	echo 'imported '.basename($file)."\n";
}
echo count($samples)." sample(s) in INBOX\n";
