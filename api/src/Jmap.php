<?php
/**
 * EGroupware Api: generic real-JMAP-over-HTTP session
 *
 * @link https://www.egroupware.org
 * @package api
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

namespace EGroupware\Api;

use EGroupware\Api\CalDAV\RestClientTrait;

/**
 * Real JMAP-over-HTTP session (RFC 8620 Core) - data-type-agnostic transport, session bootstrap
 * and OAuth handling, plus the Core-layer operations that turn out to have nothing mail-specific
 * about them: blob upload/download (RFC 8620 §6), PushSubscription CRUD, and the generic
 * "/changes"-based sync mechanism. Everything RFC 8621 (Mail)-specific lives in `Api\Mail\Jmap`
 * instead - see doc/ai/projects/mail-jmap-imap-inversion.md.
 *
 * Absorbed from the former `Api\Mail\Jmap` client class (api/src/Mail/Jmap.php) - that class's
 * mail-specific sentinel-hostname resolution and Mailbox/Email convenience methods now live in
 * `Api\Mail\Jmap\Http` and `Api\Mail\Jmap`'s per-type classes instead.
 *
 * Named `Jmap` directly under `Api\`, not `Api\Jmap\Http` - matching this codebase's own
 * `Api\Storage`/`Api\Storage\Base` convention: the concrete, actually-used class lives where you
 * look first, the abstract base (`Jmap\Base`) one level down instead (ralf, 2026-08-27).
 *
 * @property-read string $accountId JMAP accountId set during bootstrap / constructor
 * @property-read array $capabilities JMAP capabilities
 * @property-read array $accountCapabilities JMAP accountCapabilities of $this->accountId
 * @property-read array<string,array> $sharedAccounts non-personal accounts from the Session's own
 *  accounts map (accountId => raw account object) - mailboxes someone else shared with us
 * @property-read string $apiUrl e.g. "https://example.org:443/jmap/"
 * @property-read string $downloadUrl e.g. "https://example.org:443/jmap/download/{accountId}/{blobId}/{name}?accept={type}"
 * @property-read string $uploadUrl e.g. "https://example.org:443/jmap/upload/{accountId}/"
 * @property-read string $eventSourceUrl e.g. "https://example.org:443/jmap/eventsource/?types={types}&closeafter={closeafter}&ping={ping}"
 */
class Jmap extends Jmap\Base
{
	use RestClientTrait {
		api as protected httpApi;
	}

	/**
	 * Seconds to wait for the TCP/TLS connect phase of a JMAP HTTP call, before giving up -
	 * deliberately short: without this, curl's own compiled-in default (commonly ~75-300s,
	 * confirmed live 2026-08-26 against an unreachable host) made the mail wizard's JMAP
	 * auto-detection step (admin_mail::tryJmap()) hang far longer than the comparable IMAP/TCP
	 * probes it falls back to on failure. 5s matches ralf's own guidance: this only bounds the
	 * TCP/TLS *handshake*, not the whole request - a handshake that hasn't completed by then
	 * essentially never will, whereas a slow-but-reachable real JMAP server answering an actual
	 * method call afterwards is completely unaffected (no timeout on that phase at all).
	 */
	const CONNECT_TIMEOUT = 5;

	protected string $url;
	protected string $user;
	protected string $secret;
	protected array $well_known;

	/**
	 * Authorization header to send, indexed by hostname (or, before bootstrap resolves a bare
	 * service-name into a full URL, by that raw value) - a single session can talk to more than
	 * one host (eg. the JMAP host and a different OAuth provider host).
	 *
	 * @var array
	 */
	protected array $authorization = [];

	protected string $accountId;
	protected array $capabilities;
	protected array $accountCapabilities;

	/**
	 * Non-personal accounts from the Session's own `accounts` map (accountId => raw account
	 * object, same shape as the Session response: 'name', 'isPersonal'=false, 'isReadOnly',
	 * 'accountCapabilities') - mailboxes someone else shared with us (RFC 9670 "JMAP for
	 * Sharing"), confirmed live (2026-10-29, ticket #126691 follow-up,
	 * doc/ai/projects/mail-jmap-shared-mailboxes.md) to already appear here from existing
	 * Mailbox.shareWith ACL grants alone - no separate discovery/subscribe step needed.
	 * bootstrap() used to discard every entry but the first isPersonal one; kept here instead so
	 * Api\Mail\Imap\Jmap::getNameSpaceArray() can populate its 'others' key from real data.
	 *
	 * @var array<string,array>
	 */
	protected array $sharedAccounts = [];

	protected string $apiUrl;
	protected string $downloadUrl;
	protected string $uploadUrl;
	protected string $eventSourceUrl;

	/**
	 * @var string|null path to log to, or null to disable logging
	 */
	protected ?string $log = null;

	/**
	 * Verify the server's TLS certificate - curl (used for all JMAP HTTP calls) verifies by
	 * default already, so this is only ever an opt-OUT, never an opt-in.
	 *
	 * @var bool
	 */
	protected bool $verify = true;

	/**
	 * Whether api() must reject a connection resolving to a private/reserved IP (RestClientTrait::
	 * checkPublicIP()) - false (the default, every existing caller) because the one real-JMAP
	 * server this codebase talks to (Stalwart) is routinely run on-premise on the customer's own
	 * network (eg. this codebase's own Docker bundle, where the account's host is literally the
	 * "mail" container's Docker-internal service name/IP) - a generic SSRF guard would break that
	 * completely normal topology. Only ever passed true by admin_mail::jmapClient() (GHSA-633g...
	 * follow-up: mail_wizard "extends admin_mail to allow non-admins to use it" - a non-admin
	 * self-configuring their OWN account must not be able to point this codebase's server at an
	 * arbitrary attacker-chosen host/IP the way a trusted admin configuring the shared account for
	 * everyone can) - set once, before bootstrap() runs, never changed after construction.
	 *
	 * @var bool
	 */
	protected bool $only_public = false;

	/**
	 * Capability URNs to declare in every JMAP call's "using" - data-type-specific (eg. Mail
	 * needs urn:ietf:params:jmap:mail), so passed in by whichever app constructs this session
	 * rather than hardcoded here.
	 *
	 * @var string[]
	 */
	protected array $using;

	/**
	 * Prefix of the secret of Stalwart API keys
	 */
	const API_KEY_PREFIX = 'API_';

	/**
	 * Check if given secret is a Stalwart API key, which can be used as Bearer token instead of username and password
	 *
	 * @param ?string $secret
	 * @return bool
	 */
	public static function isApiKey(?string $secret) : bool
	{
		return is_string($secret) && str_starts_with($secret, self::API_KEY_PREFIX);
	}

	/**
	 * Constructor
	 *
	 * @param string $url JMAP url, or hostname to bootstrap via "https://$host/.well-known/jmap"
	 * @param string $user username, empty to use an API key given as $secret as Bearer token
	 * @param string $secret password or API key (see isApiKey())
	 * @param string[] $using capability URNs to declare in every call, eg. Api\Mail\Jmap\Http::JMAP_MAIL
	 * @param string|null &$accountId jmap accountId
	 * @param bool $verify =true false: disable TLS certificate verification for this connection -
	 *  never pass false as a blanket default
	 * @param bool $only_public =false true: reject this session's connections to a private/reserved
	 *  IP (see $only_public's own docblock) - never pass true as a blanket default
	 */
	public function __construct(string $url, string $user, string $secret, array $using, ?string &$accountId=null, bool $verify=true, bool $only_public=false)
	{
		$this->url = $url;
		$this->user = $user;
		$this->secret = $secret;
		$this->using = $using;
		$this->verify = $verify;
		$this->only_public = $only_public;

		// an API key is only used as Bearer token, if the caller explicitly passes an empty username: otherwise code
		// logging in a user with a password would silently authenticate as the key's owner (eg. "user*admin" logins)
		$authorization = 'Authorization: '.($user === '' && self::isApiKey($secret) ? 'Bearer '.$secret :
			'Basic '.base64_encode($user.':'.$secret));

		if (!preg_match('#^https?://#', $this->url))
		{
			$this->authorization[$this->url] = $authorization;

			$this->url = $this->bootstrapCached(true, $accountId);
		}
		else
		{
			$this->authorization[parse_url($this->url, PHP_URL_HOST)] = $authorization;

			$this->bootstrapCached(false, $accountId);
			// bootstrap() populates $this->apiUrl from the session document but (for this
			// $use_well_known=false branch) does NOT update $this->url itself - jmapCall()
			// posts to $this->url directly, so leaving it as the bare host/scheme would send
			// every JMAP method call to the server's ROOT instead of its actual JMAP API
			// endpoint (found live 2026-08-24).
			if ($this->apiUrl)
			{
				$this->url = $this->apiUrl;
			}
		}
		$this->accountId = $accountId;
	}

	/**
	 * Make an API call to given URL
	 *
	 * Authorization is added from $this->authorization, indexed by host-name of $url
	 *
	 * @param string $url either path (starting with / and prepending global $base_url) or full URL
	 * @param string $method
	 * @param string|array|resource $body for GET&DELETE this is added as query and must not be a resource/file-handle
	 * @param array $header
	 * @param array|null $response_header associative array of response headers, key 0 has HTTP status
	 * @param int $follow how many redirects to follow, default 3, can be set to 0 to NOT follow
	 * @return array|string array of decoded JSON or string body
	 * @throws \JsonException for invalid JSON
	 * @throws Exception\Http with code=0: opening http connection, code=HTTP status, if status is NOT 2xx
	 */
	function api(string $url, string $method='GET', $body='', array $header=['Content-Type: application/json'], ?array &$response_header=null, int $follow=3)
	{
		// Stalwart (v0.16.8) chokes on escaped slashes in method names like 'SieveScript/get'
		if (is_array($body))
		{
			$body = json_encode($body, JSON_UNESCAPED_SLASHES|JSON_PRETTY_PRINT);

			if (!array_filter($header, fn ($value) => str_starts_with($value, 'Content-Type:')))
			{
				$header[] = 'Content-Type: application/json';
			}
		}
		if (($auth = $this->authorization[parse_url($url, PHP_URL_HOST) ?: $url] ?? null) !== null)
		{
			$header[] = $auth;
		}
		if (!$this->log)
		{
			return $this->httpApi($url, $method, $body, $header, $response_header, $follow, only_public: $this->only_public, verify_peer: $this->verify, connect_timeout: self::CONNECT_TIMEOUT);
		}
		// logging request and response
		file_put_contents($this->log, date('Y-m-d H:i:s O')." $method $url\n".implode("\n", $header)."\n\n".$body."\n\n", FILE_APPEND);

		try {
			$response = $this->httpApi($url, $method, $body, $header, $response_header, $follow, only_public: $this->only_public, verify_peer: $this->verify, connect_timeout: self::CONNECT_TIMEOUT);

			file_put_contents($this->log, date('Y-m-d H:i:s O').' '.
				implode("\n", array_map(fn($value, $key) => $key === 0 ? $value : "$key: $value", array_values($response_header), array_keys($response_header)))."\n\n".
					(is_scalar($response) ? $response : json_encode($response, JSON_UNESCAPED_SLASHES|JSON_PRETTY_PRINT))."\n\n", FILE_APPEND);

			return $response;
		}
		catch (\Throwable $e) {
			file_put_contents($this->log, date('Y-m-d H:i:s O').' '.$e->getMessage()."\n\n".$e->getTraceAsString()."\n\n", FILE_APPEND);

			if ($e instanceof Exception\Http)
			{
				file_put_contents($this->log,
					implode("\n", array_map(fn($value, $key) => $key === 0 ? $value : "$key: $value", array_values($e->response_headers), array_keys($e->response_headers)))."\n\n".
					(is_scalar($e->response) ? $e->response : json_encode($e->response, JSON_UNESCAPED_SLASHES|JSON_PRETTY_PRINT))."\n\n", FILE_APPEND);
			}
			throw $e;
		}
	}

	/**
	 * Get JMAP apiUrl from /.well-known/jmap and fill $this->well_known for later reference
	 *
	 * @param bool $use_well_known true: request https://$host/.well-known/jmap, false: $url/
	 * @param string|null $accountId
	 * @return string
	 * @throws Exception
	 * @throws \JsonException
	 */
	public function bootstrap(bool $use_well_known=true, ?string &$accountId=null) : string
	{
		$url = $this->url;
		if (!preg_match('#^https?://#', $url))
		{
			$url = 'https://'.$url;
		}
		else
		{
			$url = preg_replace('#^(https?://[^/]+)(/.*)$#', '$1', $url);
		}
		$response = $this->api($url.'/.well-known/jmap');

		$this->sharedAccounts = [];
		foreach($response['accounts'] ?? [] as $id => $account)
		{
			if ($account['isPersonal'])
			{
				$accountId = $id;
				$this->accountCapabilities = $account['accountCapabilities'] ?? [];
			}
			else
			{
				$this->sharedAccounts[$id] = $account;
			}
		}
		$this->capabilities = $response['capabilities'] ?? [];
		$this->apiUrl = $response['apiUrl'] ?? null;
		$this->downloadUrl = $response['downloadUrl'] ?? null;
		$this->uploadUrl = $response['uploadUrl'] ?? null;
		$this->eventSourceUrl = $response['eventSourceUrl'] ?? null;

		return !$use_well_known ? $this->url : $this->apiUrl ?? throw new Exception("$this->url is NOT a JMAP server!");
	}

	/**
	 * How long we cache bootstrap()'s /.well-known/jmap discovery result (seconds) - avoids a full
	 * extra authenticated HTTP round-trip (TCP+TLS handshake included) on every JMAP session
	 * construction, which otherwise happens fresh on every stateless PHP request touching a real
	 * JMAP account (eg. opening a mail attachment). The cache key is derived from the credential
	 * itself (see bootstrapCacheKey()), so a password/API-key change is NOT masked by this cache at
	 * all - only a server-side URL/config change without a credential change is delayed by up to
	 * this long. 12h (one working day) rather than something shorter: nothing about this discovery
	 * response (URLs, capabilities) is expected to change during a session, ralf 2026-11-17.
	 */
	const BOOTSTRAP_CACHE_TTL = 12*3600;

	/**
	 * Cache-key for bootstrapCached(): keyed on url+user+secret, NOT just url+user - for the API-key
	 * auth path (isApiKey()) $user is empty for every tenant/admin key against the same host, so
	 * keying on the username alone would let one admin's cached bootstrap data (accountId,
	 * capabilities) leak to a different admin on a cache hit. Including the secret (immediately
	 * one-way-hashed away by the outer md5()) fixes that, and as a bonus busts the cache immediately
	 * on a credential rotation, instead of waiting out the TTL.
	 *
	 * @return string
	 */
	protected function bootstrapCacheKey() : string
	{
		return md5($this->url.'|'.$this->user.'|'.$this->secret);
	}

	/**
	 * Same as bootstrap(), but caches its result across requests (Cache::INSTANCE) for
	 * BOOTSTRAP_CACHE_TTL seconds, keyed by bootstrapCacheKey() - see that constant's docblock.
	 *
	 * bootstrap() itself is deliberately left untouched (and always re-fetches when called
	 * directly) - some tests rely on that; this wrapper is the only caller that benefits from
	 * caching, and every real constructor call site goes through it.
	 *
	 * Deliberately NOT using Cache::getInstance()'s callback form: Cache::getCache()'s INSTANCE/TREE
	 * branch catches \Throwable around the callback to release its lock, but then re-throws into an
	 * outer catch(Exception $e) (Api\Exception, which Exception\Http extends) that SWALLOWS it and
	 * returns null - so a connection/TLS/protocol failure from bootstrap() would silently come back
	 * as $data===null instead of propagating, masking the real error. The plain get/miss/set form
	 * below (same idiom oauthClientId() already uses in this file) calls bootstrap() directly, so
	 * any exception it throws propagates completely normally.
	 *
	 * @param bool $use_well_known true: request https://$host/.well-known/jmap, false: $url/
	 * @param string|null &$accountId
	 * @return string
	 */
	protected function bootstrapCached(bool $use_well_known, ?string &$accountId) : string
	{
		if (($snapshot = Cache::getInstance(__CLASS__, $this->bootstrapCacheKey())))
		{
			$accountId = $snapshot['accountId'];
			$this->accountCapabilities = $snapshot['accountCapabilities'];
			$this->sharedAccounts = $snapshot['sharedAccounts'];
			$this->capabilities = $snapshot['capabilities'];
			if (isset($snapshot['apiUrl'])) $this->apiUrl = $snapshot['apiUrl'];
			if (isset($snapshot['downloadUrl'])) $this->downloadUrl = $snapshot['downloadUrl'];
			if (isset($snapshot['uploadUrl'])) $this->uploadUrl = $snapshot['uploadUrl'];
			if (isset($snapshot['eventSourceUrl'])) $this->eventSourceUrl = $snapshot['eventSourceUrl'];

			return $snapshot['url'];
		}

		$url = $this->bootstrap($use_well_known, $accountId);

		Cache::setInstance(__CLASS__, $this->bootstrapCacheKey(), [
			'accountId' => $accountId,
			'accountCapabilities' => $this->accountCapabilities ?? [],
			'sharedAccounts' => $this->sharedAccounts,
			'capabilities' => $this->capabilities ?? [],
			'apiUrl' => $this->apiUrl ?? null,
			'downloadUrl' => $this->downloadUrl ?? null,
			'uploadUrl' => $this->uploadUrl ?? null,
			'eventSourceUrl' => $this->eventSourceUrl ?? null,
			'url' => $url,
		], self::BOOTSTRAP_CACHE_TTL);

		return $url;
	}

	/**
	 * Redirect URI of our dynamically registered OAuth client
	 *
	 * Never dereferenced, only compared between the authorization and token calls. Stalwart 1.0
	 * accepts anonymous client registration only for a loopback address or a private-use scheme
	 * containing a dot (RFC 8252), so an https URL is refused.
	 */
	const OAUTH_REDIRECT_URI = 'org.egroupware.stalwart:/oauth';

	/**
	 * Scopes our dynamically registered OAuth client may request
	 *
	 * Stalwart 1.0 refuses a scope the client did not declare at registration (invalid_scope).
	 */
	const OAUTH_SCOPE = 'urn:ietf:params:oauth:scope:mail urn:ietf:params:oauth:scope:contacts '.
		'urn:ietf:params:oauth:scope:calendars urn:ietf:params:oauth:scope:files offline_access';

	/**
	 * How long we cache the client_id of the dynamically registered OAuth client (seconds)
	 */
	const OAUTH_CLIENT_ID_TTL = 30*24*3600;

	/**
	 * Switch authentication from Basic username/password to a Bearer access-token
	 *
	 * @param string $token
	 */
	public function setBearerToken(string $token)
	{
		$this->authorization[parse_url($this->url, PHP_URL_HOST) ?: $this->url] = 'Authorization: Bearer '.$token;
	}

	/**
	 * Authenticate directly with $username/$password against Stalwart's own OAuth server to
	 * obtain an access- and refresh-token, without any browser or user interaction.
	 *
	 * Stalwart does not implement the OAuth2 "password" grant (RFC 6749 §4.3). We instead
	 * replicate what Stalwart's own login page does: POST credentials plus the OAuth
	 * authorization request (as "query", with PKCE and consent) to /api/auth (the single,
	 * unavoidable bcrypt check) to get the redirect-URL carrying a one-time authorization code,
	 * then exchange that code for tokens at the regular /auth/token endpoint using the
	 * "authorization_code" grant - all server-side, no redirect or user interaction required.
	 *
	 * Since Stalwart 1.0 only accepts known clients, we use an anonymously registered (RFC 7591)
	 * public client, see oauthClientId().
	 *
	 * @link https://github.com/stalwartlabs/stalwart/blob/main/crates/http/src/auth/oauth/auth.rs
	 * @param string $username
	 * @param string $password
	 * @return array|null null if NOT a Stalwart server, wrong credentials, or MFA is required,
	 *  otherwise values for keys "access_token", "refresh_token", "expires_in"
	 */
	public function passwordGrant(string $username, string $password, bool $retry=true) : ?array
	{
		try {
			$client_id = $this->oauthClientId();
			// PKCE (S256) is mandatory for the public client we registered
			$verifier = self::base64Url(random_bytes(32));
			$state = bin2hex(random_bytes(16));

			// consent is a mandatory step for every non-WebUI client, we are the user's own server-side agent
			$response = $this->api($this->oauthBaseUrl().'/api/auth', 'POST', [
				'type' => 'authCode',
				'accountName' => $username,
				'accountSecret' => $password,
				'consent' => true,
				'query' => http_build_query([
					'response_type' => 'code',
					'client_id' => $client_id,
					'redirect_uri' => self::OAUTH_REDIRECT_URI,
					'code_challenge' => self::base64Url(hash('sha256', $verifier, true)),
					'code_challenge_method' => 'S256',
					'state' => $state,
					'scope' => self::OAUTH_SCOPE,
				]),
			]);
			$type = $response['type'] ?? null;
			$params = [];
			if ($type === 'authenticated' && !empty($response['location']))
			{
				// the authorization code is returned in the redirect-URL, we do NOT follow
				parse_str((string)parse_url($response['location'], PHP_URL_QUERY), $params);

				if (!empty($params['code']) && ($params['state'] ?? null) === $state)
				{
					return $this->exchangeToken('authorization_code', [
						'code' => $params['code'],
						'redirect_uri' => self::OAUTH_REDIRECT_URI,
						'code_verifier' => $verifier,
					], $client_id);
				}
				return null;
			}
			// our cached client_id is no longer accepted (e.g. server's encryption-key changed):
			// register a new one and try once more, but NOT for wrong credentials (type=failure)
			if ($retry && $type !== 'failure' && $type !== 'mfaRequired')
			{
				if ($type === 'redirect' && !empty($response['location']))
				{
					parse_str((string)parse_url($response['location'], PHP_URL_QUERY), $params);
				}
				if ($type === 'invalid' || in_array($params['error'] ?? null, ['invalid_client', 'invalid_scope'], true))
				{
					Cache::unsetInstance(__CLASS__, $this->oauthClientIdCacheKey());
					return $this->passwordGrant($username, $password, false);
				}
			}
			return null;	// wrong credentials, MFA required, or request not accepted
		}
		catch (\Throwable $e) {
			return null;	// not a Stalwart server, network- or other error
		}
	}

	/**
	 * Get client_id of our OAuth client, registering it first (anonymously, RFC 7591) if necessary
	 *
	 * Stalwart 1.0 only accepts registered clients. A dynamically registered one is stateless:
	 * the client_id is an encrypted blob, nothing is stored on the server, and it stays valid
	 * until the server's encryption-key changes. We therefore cache one per JMAP host.
	 *
	 * @return string
	 * @throws \Throwable if registration fails, eg. NOT a Stalwart server
	 */
	protected function oauthClientId() : string
	{
		if (($client_id = Cache::getInstance(__CLASS__, $this->oauthClientIdCacheKey())))
		{
			return $client_id;
		}
		$response = $this->api($this->oauthBaseUrl().'/auth/register', 'POST', [
			'client_name' => 'EGroupware',
			'redirect_uris' => [self::OAUTH_REDIRECT_URI],
			'grant_types' => ['authorization_code', 'refresh_token'],
			'response_types' => ['code'],
			'token_endpoint_auth_method' => 'none',
			'scope' => self::OAUTH_SCOPE,
		]);
		if (empty($response['client_id']) || !is_string($response['client_id']))
		{
			throw new Exception($this->oauthBaseUrl().' did not return a client_id');
		}
		Cache::setInstance(__CLASS__, $this->oauthClientIdCacheKey(), $response['client_id'], self::OAUTH_CLIENT_ID_TTL);

		return $response['client_id'];
	}

	/**
	 * Cache-key of the OAuth client_id: one per JMAP host (and instance, as we use the instance cache)
	 *
	 * @return string
	 */
	protected function oauthClientIdCacheKey() : string
	{
		return 'oauth_client_id:'.(parse_url($this->oauthBaseUrl(), PHP_URL_HOST) ?: $this->oauthBaseUrl());
	}

	/**
	 * Base64 URL-safe encoding without padding (RFC 7636 appendix A)
	 *
	 * @param string $binary
	 * @return string
	 */
	protected static function base64Url(string $binary) : string
	{
		return rtrim(strtr(base64_encode($binary), '+/', '-_'), '=');
	}

	/**
	 * Use a refresh-token to get a new access-token (and possibly a new refresh-token)
	 *
	 * @param string $refresh_token
	 * @return array|null null if refresh failed (token revoked or expired), otherwise values
	 *  for keys "access_token", "refresh_token", "expires_in"
	 */
	public function refreshToken(string $refresh_token) : ?array
	{
		try {
			// a refresh-token is bound to the client_id it was issued to: without a cached one
			// (e.g. cache flushed) it can't be valid anymore, caller falls back to passwordGrant()
			if (!($client_id = Cache::getInstance(__CLASS__, $this->oauthClientIdCacheKey())))
			{
				return null;
			}
			return $this->exchangeToken('refresh_token', [
				'refresh_token' => $refresh_token,
			], $client_id);
		}
		catch (\Throwable $e) {
			return null;
		}
	}

	/**
	 * Call the server's /auth/token endpoint
	 *
	 * @param string $grant_type "authorization_code" or "refresh_token"
	 * @param array $params grant-specific parameters
	 * @param string $client_id our OAuth client_id, see oauthClientId()
	 * @return array|null null on error (RFC 6749 §5.2), otherwise values for keys
	 *  "access_token", "token_type", "expires_in", "refresh_token", "scope"
	 */
	protected function exchangeToken(string $grant_type, array $params, string $client_id) : ?array
	{
		// our client is public (token_endpoint_auth_method=none): Stalwart 1.0 treats the user's
		// Basic/Bearer Authorization header, which api() adds for this host, as (invalid) client
		// authentication and answers invalid_request, so it must NOT be sent to the token endpoint
		$host = parse_url($this->oauthBaseUrl(), PHP_URL_HOST) ?: $this->oauthBaseUrl();
		$authorization = $this->authorization[$host] ?? null;
		unset($this->authorization[$host]);
		try {
			$response = $this->api($this->oauthBaseUrl().'/auth/token', 'POST',
				http_build_query(['grant_type' => $grant_type, 'client_id' => $client_id]+$params),
				['Content-Type: application/x-www-form-urlencoded']);
		}
		finally {
			if ($authorization !== null)
			{
				$this->authorization[$host] = $authorization;
			}
		}
		return isset($response['access_token']) ? $response : null;
	}

	/**
	 * Get scheme+host of the JMAP server, to build OAuth endpoint URLs from
	 *
	 * @return string e.g. "https://example.org:443"
	 */
	protected function oauthBaseUrl() : string
	{
		return preg_replace('#^(https?://[^/]+)(/.*)$#', '$1', $this->apiUrl ?: $this->url);
	}

	/**
	 * Get the JMAP session-discovery URL (RFC 8620 .well-known/jmap)
	 *
	 * Used by clients (e.g. the browser via jmap-jam) that need to bootstrap their own JMAP
	 * session, given only a bearer access-token, without ever seeing the password.
	 *
	 * @return string e.g. "https://example.org/.well-known/jmap"
	 */
	public function sessionUrl() : string
	{
		return $this->oauthBaseUrl().'/.well-known/jmap';
	}

	/**
	 * Simple JSON path implementation
	 *
	 * @param array $value
	 * @param string $path
	 * @return null|mixed null if value not found, or value at $path
	 */
	protected static function jsonPath(array $value, string $path)
	{
		if ($path[0] !== '/')
		{
			return null;
		}
		foreach(explode('/', substr($path, 1)) as $component)
		{
			if (!isset($value[$component]))
			{
				return null;
			}
			$value = $value[$component];
		}
		return $value;
	}

	/**
	 * JMAP core
	 */
	const JMAP_CORE = "urn:ietf:params:jmap:core";

	/**
	 * Make a JMAP call - emulating multiple methodCalls with single calls and resolving references
	 *
	 * This fixes what seems to be a bug in Stalwart 0.11.x reference implementation
	 *
	 * @link https://github.com/stalwartlabs/mail-server/discussions/1508
	 * @param array $methodCalls [string $method, array $args, string $id][]
	 * @param string|array|null $using capability URNs, defaults to $this->using
	 * @param bool $emulate true: emulate multiple methodCalls, false: send them in one call to the server
	 * @return array response
	 */
	public function jmapCall(array $methodCalls, string|array|null $using=null, bool $emulate=false)
	{
		$using ??= $this->using;

		// some basic checks
		foreach($methodCalls as $n => &$call)
		{
			if (!is_array($call) || count($call) !== 3 ||
				!is_string($call[0]) || !is_array($call[1]) || !is_string($call[2]))
			{
				throw new \InvalidArgumentException("Invalid method call #$n: ".json_encode($call, JSON_UNESCAPED_SLASHES));
			}
		}
		if (!$emulate || count($methodCalls) === 1)
		{
			return $this->api($this->url, 'POST', [
				'using' => (array)$using,
				'methodCalls' => $methodCalls,
			]);
		}
		$responses = [];
		foreach($methodCalls as $methodCall)
		{
			foreach($methodCall[1] as $name => $value)
			{
				if ($name[0] === '#')
				{
					unset($methodCall[1][$name]);
					$name = substr($name, 1);
					if (count($reference = array_values(array_filter($responses, function($response) use ($value) {
						return $response[2] === $value['resultOf'];
					}))) !== 1 || $reference[0][0] !== $value['name'] ||
						!isset($value['path']) || !is_array($reference[0][1] ?? null) ||
						($methodCall[1][$name] = self::jsonPath($reference[0][1], $value['path'])) === null)
					{
						$responses[] = ['error', [
							'type' => 'invalidResultReference',
							'description' => 'Failed to evaluate '.json_encode($value).' result reference.',
						], $methodCall[2]];
						continue 2;
					}
					// no need to run a call with ids === [], it will always return an empty list
					// more importantly, it might not have updatedProperties and therefore generate a reference error
					if ($name === 'ids' && !count($methodCall[1][$name]))
					{
						$responses[] = [$methodCall[0], ['list' => [], 'notFound' => []], $methodCall[2]];
						continue 2;
					}
				}
			}
			$responses[] = ($response = $this->jmapCall([$methodCall], $using, false))['methodResponses'][0];
		}
		return [
			'methodResponses' => $responses,
			'sessionState' => $response['sessionState'] ?? null,
		];
	}

	/**
	 * @inheritDoc
	 *
	 * Wraps a single method call in jmapCall()'s batch shape and unwraps the one response.
	 */
	public function call(string $method, array $args) : array
	{
		$response = $this->jmapCall([[$method, $args, '0']]);
		return $response['methodResponses'][0][1] ?? throw new Exception(__METHOD__.": no response for $method: ".json_encode($response));
	}

	/**
	 * Download a Blob (RFC 8620 §6.2)
	 *
	 * @param string $blobId
	 * @param string $name suggested filename, substituted into the download URL only
	 * @param string $type expected mime-type, substituted into the download URL only
	 * @param string|null $accountId defaults to the session's own accountId - MUST be given
	 *  explicitly for a blobId belonging to a mail:share-shared account, as a Blob id is only
	 *  unique WITHIN its own account (no RFC 8620 global-id guarantee) - same reasoning as
	 *  Mail\Jmap\Email::emailGet()'s own $accountId param
	 * @return string raw bytes
	 * @throws Exception|Exception\Http
	 */
	public function downloadBlob(string $blobId, string $name='blob', string $type='application/octet-stream', ?string $accountId=null) : string
	{
		$url = strtr($this->downloadUrl, [
			'{accountId}' => rawurlencode($accountId ?: $this->accountId),
			'{blobId}' => rawurlencode($blobId),
			'{name}' => rawurlencode($name),
			'{type}' => rawurlencode($type),
		]);
		return (string)$this->api($url, 'GET', '', ['Accept: */*']);
	}

	/**
	 * Download only a byte-range of a Blob (RFC 8620 §6.2, with an HTTP Range request header)
	 *
	 * Allows to serve a seek in a big video attachment
	 * without fetching the whole blob for every single request.
	 *
	 * @param string $blobId
	 * @param int $start first byte wanted
	 * @param int $end last byte wanted (inclusive), the server returns less if the blob is shorter
	 * @param string $name suggested filename, substituted into the download URL only
	 * @param string $type expected mime-type, substituted into the download URL only
	 * @param string|null $accountId see downloadBlob()
	 * @return array{bytes: string, start: int, end: int, size: int} see parseRangeResponse()
	 * @throws Exception|Exception\Http
	 */
	public function downloadBlobRange(string $blobId, int $start, int $end, string $name='blob', string $type='application/octet-stream', ?string $accountId=null) : array
	{
		$url = strtr($this->downloadUrl, [
			'{accountId}' => rawurlencode($accountId ?: $this->accountId),
			'{blobId}' => rawurlencode($blobId),
			'{name}' => rawurlencode($name),
			'{type}' => rawurlencode($type),
		]);
		$response_header = [];
		$body = (string)$this->api($url, 'GET', '', ['Accept: */*', 'Range: bytes='.$start.'-'.$end], $response_header);

		return self::parseRangeResponse($response_header, $body, $start, $end);
	}

	/**
	 * Evaluate the response to a single-range request for the bytes $start to $end
	 *
	 * A server not supporting ranges answers with a 200 and the whole content,
	 * from which the requested range is cut here, so the caller never has to care.
	 *
	 * @param array $response_header as returned by api(): key 0 has the HTTP status, others are lowercased header names
	 * @param string $body
	 * @param int $start first byte requested
	 * @param int $end last byte requested (inclusive)
	 * @return array{bytes: string, start: int, end: int, size: int} the bytes actually available,
	 *  their first and last (inclusive) position and the size of the whole content
	 * @throws Exception if the response does not contain (the start of) the requested range
	 */
	public static function parseRangeResponse(array $response_header, string $body, int $start, int $end) : array
	{
		[, $status] = explode(' ', (string)($response_header[0] ?? ''), 3)+[null, null];
		if ((int)$status !== 206)
		{
			$size = strlen($body);
			if ($start >= $size || $end < $start)
			{
				throw new Exception("Range $start-$end not available in content of $size bytes");
			}
			$end = min($end, $size - 1);
			return ['bytes' => substr($body, $start, $end - $start + 1), 'start' => $start, 'end' => $end, 'size' => $size];
		}
		if (!preg_match('#^bytes (\d+)-(\d+)/(\d+)$#', trim((string)($response_header['content-range'] ?? '')), $matches) ||
			(int)$matches[1] !== $start || (int)$matches[2] < $start || (int)$matches[2] > $end ||
			strlen($body) !== (int)$matches[2] - $start + 1 || (int)$matches[3] <= (int)$matches[2])
		{
			throw new Exception("Unusable response to range request $start-$end: ".($response_header['content-range'] ?? 'no Content-Range header'));
		}
		return ['bytes' => $body, 'start' => $start, 'end' => (int)$matches[2], 'size' => (int)$matches[3]];
	}

	/**
	 * Blob upload (RFC 8620 §6.3) - POST raw bytes, get back a blobId
	 *
	 * @param string $raw
	 * @param string $type mime-type, e.g. "message/rfc822"
	 * @return string new blobId
	 * @throws Exception|Exception\Http
	 */
	public function uploadBlob(string $raw, string $type='message/rfc822') : string
	{
		$url = strtr($this->uploadUrl, ['{accountId}' => rawurlencode($this->accountId)]);
		$response = $this->api($url, 'POST', $raw, ['Content-Type: '.$type]);
		return (is_array($response) ? $response['blobId'] ?? null : null) ??
			throw new Exception('Blob upload failed: '.json_encode($response));
	}

	/**
	 * Get PushSubscriptions
	 * @link https://github.com/jmapio/jmap/blob/master/spec/jmap/push.mdown
	 *
	 * @param string|null &$sessionState
	 * @return array {"list": [{"id": ..., "deviceClientId": ..., "verificationCode": ..., "expires": ..., "types": [...]}, ...], "notFound": []}
	 * @throws Exception on error
	 */
	public function getPushSubscriptions(?string &$sessionState=null)
	{
		$response = $this->jmapCall([[ "PushSubscription/get", [
            "ids" => null,
		], "0" ]]);
		$sessionState = $response['sessionState'] ?? null;
		return $response['methodResponses'][0][1] ?? throw new Exception(__METHOD__.': Unexpected response: '.json_encode($response));
	}

	const DATETIME_UTC_FORMAT = 'Y-m-d\\TH:i:s\\Z';

	/**
	 * Create a PushSubscription
	 * @link https://github.com/jmapio/jmap/blob/master/spec/jmap/push.mdown
	 *
	 * @param string $deviceClientId
	 * @param string $url
	 * @param array|null $types
	 * @param \DateTime|null $expires
	 * @param string|null &$sessionState
	 * @return array with values for keys "id", "keys", "expires"
	 * @throws Exception
	 */
	public function createPushSubscription(string $deviceClientId, string $url, ?array $types=null, ?\DateTime $expires=null, ?string &$sessionState=null)
	{
		$id = md5($deviceClientId.$url);
		$response = $this->jmapCall([[ "PushSubscription/set", [
			"create" => [
				$id => [
					'deviceClientId' => $deviceClientId,
					'url' => $url,
					'types' => $types,
					'expires' => $expires ? $expires->format(self::DATETIME_UTC_FORMAT) : null,
				],
			]
		], "0"]]);
		$sessionState = $response['sessionState'] ?? null;
		return $response['methodResponses'][0][1]['created'][$id] ?? throw new Exception(__METHOD__.': Unexpected response: '.json_encode($response));
	}

	/**
	 * Update push subscription
	 *
	 * @param string $pushSubscriptionId
	 * @param array $values
	 * @param string|null &$sessionState
	 * @return mixed
	 * @throws Exception
	 */
	public function updatePushSubscription(string $pushSubscriptionId, array $values, ?string &$sessionState=null)
	{
		$response = $this->jmapCall([[ "PushSubscription/set", [
			"update" => [
				$pushSubscriptionId => $values,
			]
		], "0"]]);
		$sessionState = $response['sessionState'] ?? null;
		return $response['methodResponses'][0][1] ?? throw new Exception(__METHOD__.': Unexpected response: '.json_encode($response));
	}

	/**
	 * Destroy a push subscription, so the JMAP server stops calling us
	 *
	 * @param string $pushSubscriptionId
	 * @param string|null &$sessionState
	 * @return array with values for keys "destroyed" and "notDestroyed"
	 * @throws Exception
	 */
	public function destroyPushSubscription(string $pushSubscriptionId, ?string &$sessionState=null)
	{
		$response = $this->jmapCall([[ "PushSubscription/set", [
			"destroy" => [$pushSubscriptionId],
		], "0"]]);
		$sessionState = $response['sessionState'] ?? null;
		return $response['methodResponses'][0][1] ?? throw new Exception(__METHOD__.': Unexpected response: '.json_encode($response));
	}

	/**
	 * Make some protected variable available readonly
	 *
	 * @param string $name
	 * @return mixed
	 */
	public function __get(string $name)
	{
		switch ($name)
		{
			case 'accountId':
				return $this->accountId;
			case 'accountCapabilities':
				return $this->accountCapabilities;
			case 'sharedAccounts':
				return $this->sharedAccounts;
			case 'capabilities':
				return $this->capabilities;
			case 'downloadUrl':
				return $this->downloadUrl;
			case 'uploadUrl':
				return $this->uploadUrl;
			default:
				return parent::__get($name);
		}
	}

	/**
	 * Base::__isset() only knows about $this->types (the lazy per-type accessor mechanism, eg.
	 * $session->mailbox) - completely unrelated to the read-only properties __get() above exposes.
	 * Without this override, `$jmap->accountCapabilities ?? []` (or any isset()/?? check on these
	 * properties) silently evaluated as "not set" via the inherited Base::__isset() and returned
	 * the fallback WITHOUT ever calling __get() - even right after bootstrap() had genuinely set
	 * the real property. Confirmed live (ticket #124351 follow-up): Mail\Imap\Jmap::
	 * mailShareSupported()'s `$this->jmapClient()->accountCapabilities ?? []` always saw "not set"
	 * this way, even immediately after a bootstrap() call that had just populated it with data
	 * that genuinely included mail:share - misdetecting real Stalwart accounts as not supporting
	 * mail sharing and falling through to a doomed classic-IMAP ACL attempt.
	 *
	 * isset($this->$name), not a blind `return true`: these are typed properties with no default,
	 * genuinely unset before bootstrap() runs - isset() on an uninitialized typed property
	 * correctly returns false without throwing (unlike a direct read), so this stays accurate for
	 * that case too.
	 *
	 * @param string $name
	 * @return bool
	 */
	public function __isset(string $name) : bool
	{
		switch ($name)
		{
			case 'accountId':
			case 'accountCapabilities':
			case 'sharedAccounts':
			case 'capabilities':
			case 'downloadUrl':
			case 'uploadUrl':
				return isset($this->$name);
			default:
				return parent::__isset($name);
		}
	}
}
