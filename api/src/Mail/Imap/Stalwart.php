<?php
/**
 * EGroupware Api: Stalwart mail-server using OAuth token instead of password authentication
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @author Ralf Becker <rb-AT-egroupware.org>
 * @copyright (c) 2026 by Ralf Becker <rb-AT-egroupware.org>
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

namespace EGroupware\Api\Mail\Imap;

use EGroupware\Api;

/**
 * Stalwart mail-server, authenticating with a short-lived OAuth access-token instead of
 * checking the (bcrypt, therefore expensive) password on every single IMAP or JMAP request.
 *
 * We authenticate once with username/password (see Mail\Jmap::passwordGrant()) to obtain an
 * access- and refresh-token, cache both, and use the access-token (refreshing it as needed)
 * for further IMAP (XOAUTH2) and JMAP (Bearer) requests. Falls back transparently to regular
 * password authentication, if no token could be obtained, e.g. because the account has MFA
 * enabled, or requireClientRegistration is set on the Stalwart server.
 *
 * Non-user (admin/master) connections keep using the password directly, same as regular
 * OAuth accounts in Mail\Imap, as the master-user login trick (self::MASTER_SEPARATOR) has
 * no equivalent in Stalwart's token based authentication.
 */
class Stalwart extends Jmap
{
	/**
	 * Label shown in EMailAdmin
	 */
	const DESCRIPTION = 'Stalwart/JMAP (token auth)';

	/**
	 * Give cached access-tokens some margin before their real expiry
	 */
	const TOKEN_EXPIRY_MARGIN = 60;

	/**
	 * How long to keep a refresh-token cached, before requiring a fresh password login
	 */
	const REFRESH_TOKEN_TTL = 30*24*60*60;	// 30 days

	/**
	 * How long to remember that a password-grant failed, before trying it again
	 *
	 * Without this, every single request with no cached access-token (eg. an app-password,
	 * which Stalwart's /api/auth login endpoint always rejects by design, or MFA required)
	 * hits that endpoint again - the same bcrypt-checked login Stalwart's own brute-force
	 * protection counts failed attempts against. Found live 2026-12-18 (Birgit,
	 * bb-trunk.egroupware.de): an app-password that authenticated fine directly via IMAP
	 * stopped working entirely (IMAP and JMAP both) after a few webmail reloads, each of
	 * which re-attempted and failed this password-grant.
	 */
	const PASSWORD_GRANT_FAILURE_TTL = 300;	// 5 minutes

	/**
	 * Reimplemented to authenticate via a Stalwart OAuth access-token instead of the plain
	 * password, to avoid the cost of an extra bcrypt check on every connection.
	 *
	 * @throws \Horde_Imap_Client_Exception
	 */
	public function login()
	{
		if (!$this->isAdminConnection && ($access_token = $this->accessToken()))
		{
			$this->setParam('xoauth2_token',
				new \Horde_Imap_Client_Password_Xoauth2($this->acc_imap_username, $access_token));

			// JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]):
			// a successful JMAP access-token grant already proves this account's credentials
			// and connectivity - calling parent::login() (real Horde raw IMAP socket) on top of
			// that falls through to Horde_Imap_Client_Socket, which for an account whose
			// acc_imap_port is actually Stalwart's JMAP(S)/admin endpoint (not a real IMAP port,
			// eg. a wizard-created pure-JMAP account) completes the TCP/TLS handshake fine, then
			// hangs waiting for an IMAP greeting banner the peer never sends, until the
			// connection's read-timeout (default 20s, Account::imapServer()) expires. Confirmed
			// live 2026-08-26 against acc_id=1 (acc_imap_port=443): added ~20s to every
			// mail_ui::index() reload via is_imap()'s connectivity check. Returning here skips
			// that real socket attempt (and Mail\Imap::login()'s cert-verification-upgrade/
			// run_on_login extras) whenever JMAP itself already proved login works; only an
			// account whose JMAP token grant fails (eg. MFA required) still falls through to the
			// real IMAP login below, same as before this fix.
			return;
		}
		// _connect()'s own rescue (api/src/Mail/Imap/Jmap.php) would otherwise treat this
		// deliberate real-IMAP-login attempt the same as any other accidental fallthrough and
		// substitute a guessed port for it - a login's outcome must only ever depend on the
		// account's actual configured port/credentials, never a guess
		$this->allowRawImapConnect = true;
		try
		{
			parent::login();
		}
		finally
		{
			$this->allowRawImapConnect = false;
		}
	}

	/**
	 * Return Jmap client, using a Bearer access-token instead of Basic auth, if we have one
	 *
	 * @return Api\Mail\Jmap\Http
	 */
	public function jmapClient()
	{
		$jmap = parent::jmapClient();

		if (!$this->isAdminConnection && ($access_token = $this->accessToken()))
		{
			$jmap->setBearerToken($access_token);
		}
		return $jmap;
	}

	/**
	 * Get a valid access-token: cached one, or refreshed, or a fresh password login, in that
	 * order. Tokens are only cached (NOT stored in the credentials table), so a cache-flush
	 * just costs one extra password based login.
	 *
	 * Never throws: any failure (network, wrong credentials, MFA required, server does not
	 * support this login flow) results in null, so callers transparently fall back to using
	 * the plain password for authentication.
	 *
	 * @return string|null
	 */
	protected function accessToken() : ?string
	{
		try {
			$cache_key = $this->acc_id.':'.$this->acc_imap_username;

			if (($token = Api\Cache::getInstance(__CLASS__, 'access:'.$cache_key)))
			{
				return $token;
			}
			// already know it fails, don't hammer Stalwart's login endpoint again just yet
			if (Api\Cache::getInstance(__CLASS__, 'noauth:'.$cache_key))
			{
				return null;
			}
			$jmap = parent::jmapClient();

			if (($refresh_token = Api\Cache::getInstance(__CLASS__, 'refresh:'.$cache_key)) &&
				($response = $jmap->refreshToken($refresh_token)))
			{
				return $this->cacheToken($cache_key, $response);
			}
			if (($response = $jmap->passwordGrant($this->acc_imap_username, $this->acc_imap_password)))
			{
				return $this->cacheToken($cache_key, $response);
			}
			Api\Cache::setInstance(__CLASS__, 'noauth:'.$cache_key, true, self::PASSWORD_GRANT_FAILURE_TTL);
		}
		catch (\Throwable $e) {
			_egw_log_exception($e);
		}
		return null;
	}

	/**
	 * Forget the cached access- and refresh-tokens of a user, eg. after his password changed
	 *
	 * Stalwart invalidates the tokens of an account when its password changes, but we cache them instance-wide
	 * (keyed by acc_id and username, NOT by session or password) and use them without checking, so every request
	 * failed with a 401 until the cache got cleared (ticket #129471). Without a cached token the next login
	 * uses a new password grant.
	 *
	 * The username depends on acc_imap_logintype, so we drop the tokens of all usernames it could have produced.
	 *
	 * @param int $acc_id mail account id
	 * @param int $account_id EGroupware account id of the user, whose password changed
	 * @param ?string $acc_domain domain of the mail account
	 */
	public static function forgetTokens(int $acc_id, int $account_id, ?string $acc_domain=null) : void
	{
		$lid = Api\Accounts::id2name($account_id);
		$usernames = array_filter([
			$lid, Api\Accounts::id2name($account_id, 'account_email'),
			$acc_domain ? $lid.'@'.$acc_domain : null, $acc_domain ? 'u'.$account_id.'@'.$acc_domain : null,
			$acc_domain ? $acc_domain.'/'.$lid : null,
		]);
		foreach($usernames as $username)
		{
			foreach(['access', 'access_expires', 'refresh', 'noauth'] as $prefix)
			{
				Api\Cache::unsetInstance(__CLASS__, $prefix.':'.$acc_id.':'.$username);
			}
		}
	}

	/**
	 * Cache access- and refresh-token from a Stalwart /auth/token response
	 *
	 * @param string $cache_key
	 * @param array $response values for keys "access_token", "refresh_token", "expires_in"
	 * @return string access_token
	 */
	protected function cacheToken(string $cache_key, array $response) : string
	{
		$ttl = max(60, ($response['expires_in'] ?? 3600) - self::TOKEN_EXPIRY_MARGIN);

		Api\Cache::setInstance(__CLASS__, 'access:'.$cache_key, $response['access_token'], $ttl);
		// cached alongside the token (same TTL), so clients asking for a bootstrap payload
		// can report a remaining expires_in, without us storing the token twice
		Api\Cache::setInstance(__CLASS__, 'access_expires:'.$cache_key, time() + $ttl, $ttl);

		if (!empty($response['refresh_token']))
		{
			Api\Cache::setInstance(__CLASS__, 'refresh:'.$cache_key, $response['refresh_token'], self::REFRESH_TOKEN_TTL);
		}
		return $response['access_token'];
	}

	/**
	 * Groups can be used in ACLs, if they have a Group principal (sync mode acl or mailbox)
	 *
	 * Plain Jmap does not, as only Smtp\Stalwart knows how a group is synced.
	 *
	 * @return boolean
	 */
	function supportsGroupAcl()
	{
		return (bool)$this->stalwartSmtp();
	}

	/**
	 * Reimplemented to return the email of a group's principal, see Smtp\Stalwart::groupAclIdentifier()
	 *
	 * @param string|int $_username account_id or account_lid
	 * @return ?string null for a group without a principal (sync mode none or list)
	 */
	function getMailBoxUserName($_username)
	{
		if (is_numeric($_username) && $_username < 0 && ($smtp = $this->stalwartSmtp()))
		{
			return $smtp->groupAclIdentifier((int)$_username);
		}
		return parent::getMailBoxUserName($_username);
	}

	/**
	 * Reimplemented to also find groups by the email of their principal
	 *
	 * @param string $_username
	 * @return int|boolean
	 */
	function getMailBoxAccountId($_username)
	{
		if (!($account_id = parent::getMailBoxAccountId($_username)) && ($smtp = $this->stalwartSmtp()))
		{
			$account_id = $smtp->groupByAclIdentifier($_username) ?? false;
		}
		return $account_id;
	}

	/**
	 * Smtp\Stalwart of this account, which knows how groups are synced
	 *
	 * A personal account usually uses plain Smtp, then the managed account for all users on the same host is used.
	 *
	 * @return ?Api\Mail\Smtp\Stalwart null if there is none
	 */
	public function stalwartSmtp() : ?Api\Mail\Smtp\Stalwart
	{
		if (!isset($this->stalwartSmtp))
		{
			$this->stalwartSmtp = false;
			if (is_a($this->params['acc_smtp_type'] ?? '', Api\Mail\Smtp\Stalwart::class, true))
			{
				$this->stalwartSmtp = (new Api\Mail\Account($this->params))->smtpServer();
			}
			else
			{
				foreach (Api\Mail\Account::search(true, 'params') as $params)
				{
					if (is_a($params['acc_smtp_type'] ?? '', Api\Mail\Smtp\Stalwart::class, true) &&
						Api\Mail\Account::is_multiple($params) &&
						strcasecmp($params['acc_imap_host'] ?? '', $this->params['acc_imap_host'] ?? '') === 0)
					{
						$this->stalwartSmtp = (new Api\Mail\Account($params))->smtpServer();
						break;
					}
				}
			}
		}
		return $this->stalwartSmtp ?: null;
	}

	/**
	 * @var Api\Mail\Smtp\Stalwart|false|null false: account uses another SMTP class, null: not yet checked
	 */
	protected $stalwartSmtp;

	/**
	 * Bootstrap payload for browser clients that want to talk to Stalwart's JMAP API directly
	 *
	 * Never sends the refresh-token or password to the client: only a short-lived access-token
	 * plus the public session-discovery URL and JMAP accountId needed to use it. Callers are
	 * expected to re-request this shortly before expires_in elapses, instead of reacting to a
	 * 401, so the refresh-token stays server-side at all times.
	 *
	 * @return array|null null if not eligible (admin/master connection), a direct-Bearer-token
	 *  bootstrap if one is obtainable, otherwise the parent class' own proxied bootstrap (eg. an
	 *  app-password account - Stalwart permanently restricts those to Basic-Auth, so a token is
	 *  never obtainable for them, see accessToken()'s own docblock) - values for keys
	 *  "sessionUrl", "accountId", "access_token", "expires_in" either way
	 */
	public function jmapBootstrap() : ?array
	{
		if ($this->isAdminConnection)
		{
			return null;
		}
		if (!($access_token = $this->accessToken()))
		{
			// no token obtainable (permanently, for an app-password; or transiently, eg. MFA
			// pending) - the account's plain Basic-Auth JMAP connection still works (confirmed
			// live), so proxy real JMAP through our own backend instead of giving up entirely
			return parent::jmapBootstrap();
		}
		$cache_key = $this->acc_id.':'.$this->acc_imap_username;
		$jmap = parent::jmapClient();

		return [
			'sessionUrl' => $jmap->sessionUrl(),
			'accountId' => $jmap->accountId,
			'access_token' => $access_token,
			'expires_in' => max(0, (int)Api\Cache::getInstance(__CLASS__, 'access_expires:'.$cache_key) - time()),
		];
	}
}
