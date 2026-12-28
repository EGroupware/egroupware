<?php
/**
 * EGroupware Api: Support for Jmap e.g. Stalwart mail-server
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @author Ralf Becker <rb-AT-egroupware.org>
 * @copyright (c) 2025 by Ralf Becker <rb-AT-egroupware.org>
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

namespace EGroupware\Api\Mail\Imap;

use EGroupware\Api;
use EGroupware\Api\Mail;
use EGroupware\SwoolePush\Tokens;
use EGroupware\Api\Mail\Jmap\Imap as JmapImap;
use EGroupware\Api\Mail\Jmap\Http as JmapHttp;
use EGroupware\Api\Mail\Jmap\Mailbox as JmapMailbox;
use EGroupware\Api\Mail\Smtp\Stalwart;

/**
 * Manages connection to Jmap e.g. Stalwart mail-server
 *
 * Currently, JMAP is only partially used:
 * - Push notifications
 * - Sieve script access
 * --> everything else still uses an IMAP connection
 *
 * @ToDo replace everything with JMAP no longer using / extending IMAP
 */
class Jmap extends Mail\Imap
{
	/**
	 * Label shown in EMailAdmin
	 */
	const DESCRIPTION = 'Stalwart/JMAP';
	/**
	 * Capabilities of this class (pipe-separated): default, sieve, admin, logintypeemail
	 */
	const CAPABILITIES = 'default|sieve|timedsieve|admin|logintypeemail';

	/**
	 * Class used to implement Sieve implement the Sieve\Logic
	 */
	const SIEVE_CLASS = Mail\Sieve\Jmap::class;

	/**
	 * prefix for groupnames, when using groups in ACL Management
	 */
	const ACL_GROUP_PREFIX = '$';

	/**
	 * Port _connect()'s rescue (see its own docblock) retries on, when acc_imap_port turns out
	 * not to be a real IMAP port - the standard implicit-TLS IMAP port, since every backend this
	 * rescue is meant to help (eg. Stalwart) that genuinely also runs real IMAP runs it here.
	 */
	const RESCUE_IMAP_PORT = 993;

	// mailbox delimiter
	var $mailboxDelimiter = '.';

	// mailbox prefix
	var $mailboxPrefix = '';

	/**
	 * @var int accountId of Stalwart (not EGroupware!), stored in session, see __construct()
	 */
	protected $jmap_accountId;
	/**
	 * @var string states of Stalwart, stored in session
	 */
	protected $jmap_states;
	/**
	 * @var bool set (by Stalwart::login() only) around its deliberate real-IMAP-login fallback
	 *  attempt, so _connect()'s rescue (see its own docblock) never substitutes a guessed port
	 *  for THAT one call - a login's success/failure must only ever depend on the account's
	 *  actual configured port/credentials, never a guess.
	 */
	protected $allowRawImapConnect = false;
	/**
	 * @var string current folder, stored in session and updated by self::enablePush() (called
	 *  from mail_ui::ajax_enablePush(), triggered client-side by mail/js/jmap.ts)
	 */
	protected $current_folder;

	/**
	 * To enable deleting of a mailbox user_home has to be set and be writable by webserver
	 *
	 * Supported placeholders are:
	 * - %d domain
	 * - %u username part of email
	 * - %s email address
	 *
	 * @var string
	 */
	var $user_home;	// = '/var/dovecot/imap/%d/%u';

	/**
	 * Constructor
	 *
	 * @param array $params
	 * @param bool|int|string $_adminConnection create admin connection if true or account_id or imap username
	 * @param int $_timeout =null timeout in secs, if none given fmail pref or default of 20 is used
	 * @return void
	 */
	public function __construct(array $params, $_adminConnection=false, $_timeout=null)
	{
		parent::__construct($params, $_adminConnection, $_timeout);

		$this->jmap_accountId = Api\Cache::getSession(__CLASS__, 'accountId:'.$this->acc_id);
		$this->jmap_states = Api\Cache::getSession(__CLASS__, 'states:'.$this->acc_id);
		$this->current_folder = Api\Cache::getSession(__CLASS__, 'currentFolder:'.$this->acc_id);
	}

	/**
	 * Separator for Stalwart master user: <username>%<master>
	 */
	const MASTER_SEPARATOR = '%';

	/**
	 * Ensure we use an admin connection
	 *
	 * Prefixes adminUsername with real username (separated by an asterisk)
	 *
	 * @param string $_username =true create an admin connection for given user or $this->acc_imap_username
	 */
	function adminConnection($_username=true)
	{
		// generate admin user name of $username
		if (($pos = strpos($this->acc_imap_admin_username, self::MASTER_SEPARATOR)) !== false)	// remove evtl. set username
		{
			$this->params['acc_imap_admin_username'] = substr($this->acc_imap_admin_username, $pos+1);
		}
		$this->params['acc_imap_admin_username'] = (is_string($_username) ? $_username : $this->acc_imap_username).
			self::MASTER_SEPARATOR.$this->params['acc_imap_admin_username'];

		parent::adminConnection($_username);
	}

	/**
	 * JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]): master/admin-user
	 * credential checking (Dovecot's "user%master" login syntax, see adminConnection() above) is
	 * a classic-IMAP-protocol concept - without this override, checkAdminConnection() falls
	 * through to the inherited Mail\Imap implementation, which unconditionally builds a raw
	 * Horde_Imap_Client_Socket against acc_imap_host/acc_imap_port. For a JMAP account those hold
	 * the JMAP(S) endpoint (eg. port 443), not a real IMAP port, so the check always speaks the
	 * wrong protocol and fails confusingly - found live 2026-09-01, also observed to abort the
	 * whole account save (S/MIME key storage included) until admin_mail::edit()'s own
	 * try/catch around this call was separately broadened to \Throwable.
	 *
	 * Checks the credentials via JMAP instead (the actual protocol/port this account uses), the
	 * same way real usage already authenticates admin credentials to sync account information
	 * with Stalwart. Merely authenticating as the admin username's OWN mailbox would only prove
	 * the credentials are valid, not that they carry master/impersonation rights - ordinary,
	 * non-master credentials would pass that check too. Instead, this authenticates as a
	 * DIFFERENT mailbox (the account's own configured username, or the one explicitly given via
	 * $_username) using the exact "<impersonated-user>%<admin-username>" master-login syntax
	 * adminConnection() already builds for real usage - only genuine master credentials can
	 * authenticate as a mailbox other than their own, so a successful connection here confirms
	 * both validity AND admin rights in one round trip.
	 *
	 * @param string|bool $_username =true impersonate this mailbox, or $this->acc_imap_username
	 *  if true (matches the base class' own contract)
	 * @throws Api\Exception no username available to check admin rights against
	 * @throws Api\Exception\Http authentication failed (wrong credentials, or valid credentials
	 *  without master/impersonation rights)
	 */
	public function checkAdminConnection($_username=true)
	{
		if (!$this->acc_imap_administration)
		{
			return;
		}
		$impersonate = is_string($_username) ? $_username : $this->acc_imap_username;
		if (empty($impersonate))
		{
			throw new Api\Exception(lang('No username to check admin credentials against.'));
		}
		$verify = ((int)$this->acc_imap_ssl & Mail\Account::VERIFY_MASK) !== Mail\Account::VERIFY_DISABLED;
		$accountId = null;
		if (Api\Jmap::isApiKey($this->acc_imap_admin_password))
		{
			// an API key (of a tenant admin) can not impersonate a user, we can only check that the key is valid
			new JmapHttp($this->jmapUrl(), '', $this->acc_imap_admin_password, $accountId, $verify);
			return;
		}
		$adminUsername = $impersonate.self::MASTER_SEPARATOR.$this->acc_imap_admin_username;
		// constructing JmapHttp already performs the real JMAP session bootstrap (an authenticated
		// HTTP request) - nothing further needs to be called to complete the check, and there's no
		// session state worth persisting for this one-off attempt (unlike jmapClient()'s cached
		// $this->jmap, $accountId here is a throwaway local)
		new JmapHttp($this->jmapUrl(), $adminUsername, $this->acc_imap_admin_password, $accountId, $verify);
	}

	/**
	 * Create mailbox string from given mailbox-name and user-name
	 *
	 * Admin connection in Dovecot is always for a given user, we can simply use INBOX here.
	 *
	 * @param string $_username
	 * @param string $_folderName =''
	 * @return string utf-7 encoded (done in getMailboxName)
	 */
	function getUserMailboxString($_username, $_folderName='')
	{
		unset($_username);	// not used, but required by function signature

		$mailboxString = 'INBOX';

		if (!empty($_folderName))
		{
			$nameSpaces = $this->getNameSpaceArray();
			$mailboxString .= $nameSpaces['others'][0]['delimiter'] . $_folderName;
		}
		return $mailboxString;
	}

	/**
	 * Updates an account
	 *
	 * @param array $_hookValues only value for key 'account_lid' and 'new_passwd' is used
	 */
	function addAccount($_hookValues)
	{
		$ret = $this->updateAccount($_hookValues);
		// ticket #127441: new users on a shared/multi-user JMAP/Stalwart account used to get their
		// standard folders (Sent/Drafts/Templates/Trash/Junk) auto-created on first use - re-added
		// here specifically (not in updateAccount(), which ALSO runs on every *edit* of an existing
		// user - that would re-check folder existence on every LDAP/UCS sync edit, the exact
		// "constant checking" cost this must avoid) - this only runs once, exactly when the user is
		// newly added. createMissingAutoFolders() deliberately bypasses the JMAP-FALLTHROUGH-GUARD
		// in Api\Mail::_getSpecialUseFolder() - see that method's own docblock for why it's safe.
		try
		{
			$profileID = $this->ImapServerId;
			Mail::getInstance(false, $profileID, false, $this)->createMissingAutoFolders();
		}
		catch (\Throwable $e)
		{
			// never stall/abort account creation over a broken mail-server connection
			error_log(__METHOD__.' failed to auto-create standard folders: '.$e->getMessage());
		}
		return $ret;
	}

	/**
	 * Delete an account
	 *
	 * @param array $_hookValues only value for key 'account_lid' is used
	 */
	function deleteAccount($_hookValues)
	{
		return false;
	}

	/**
	 * Delete multiple (user-)mailboxes via a wildcard, eg. '%' for whole domain
	 *
	 * Domain is the configured domain and it uses the Cyrus admin user
	 *
	 * @return string $username='%' username containing wildcards, default '%' for all users of a domain
	 * @return int|boolean number of deleted mailboxes on success or false on error
	 */
	function deleteUsers($username='%')
	{
		return false;
	}

	/**
	 * returns information about a user
	 * currently only supported information is the current quota
	 *
	 * JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]): the previous
	 * implementation called getStorageQuotaRoot('INBOX'), the raw-IMAP QUOTA extension, against
	 * acc_imap_host/acc_imap_port - for a JMAP account those are the JMAP(S) endpoint, not a
	 * real IMAP port, so it hung for the full connect/read timeout instead of failing fast
	 * (found live 2026-09-01: opening the account-edit wizard for a JMAP account took ~30s for
	 * exactly this reason, since admin_mail::edit() unconditionally calls
	 * Mail\Account::getUserData() on every open, admin-configured or not).
	 *
	 * Uses the real JMAP Quota type (RFC 9425, Mail\Jmap\Quota, already exposed via
	 * jmapClient()->getQuota()) via this account's own already-established JMAP connection
	 * instead - $_username is unused: unlike the classic-IMAP master-login path this overrides,
	 * a JMAP session always reports the quota for whichever account it authenticated as (this
	 * account's own configured username). Fetching a DIFFERENT ($_username) user's quota via a
	 * separate master-login JMAP connection isn't implemented - no reported need for it, and the
	 * classic-IMAP path being replaced here never worked reliably for that case either (it hit
	 * this exact same protocol-mismatch hang before even getting that far).
	 *
	 * @param string $_username unused, see above
	 * @return array userdata, empty if the server doesn't advertise the quota capability or has
	 *  no storage ("octets") quota configured
	 */
	function getUserData($_username)
	{
		unset($_username);
		try
		{
			$storage = current(array_filter($this->jmapClient()->getQuota() ?: [],
				static fn($q) => ($q['resourceType'] ?? null) === 'octets')) ?: null;
		}
		catch (\Throwable $e)
		{
			return array();
		}
		if (!$storage)
		{
			return array();
		}
		// RFC 9425 "used"/"hardLimit" are in bytes - QMAX/USED (the classic IMAP shape this
		// replaces) are in KB, keep that same unit for callers
		return array(
			'quotaLimit' => (int)(($storage['hardLimit'] ?? 0) / 1024),
			'quotaUsed' => (int)(($storage['used'] ?? 0) / 1024),
		);
	}

	/**
	 * Set information about a user
	 * currently only supported information is the current quota
	 *
	 * Dovecot gets quota from it's user-db, but cant set it --> ignored
	 *
	 * @param string $_username
	 * @param int $_quota
	 * @return boolean
	 */
	function setUserData($_username, $_quota)
	{
		unset($_username); unset($_quota);	// not used, but required by function signature

		return true;
	}

	/**
	 * Updates an account
	 *
	 * @param array $_hookValues only value for key 'account_lid' and 'new_passwd' is used
	 */
	function updateAccount($_hookValues)
	{
		unset($_hookValues);	// not used, but required by function signature

		if(!$this->acc_imap_administration)
		{
			return false;
		}
		// mailbox get's automatic created with full rights for user
		return true;
	}
	/**
	 * Generate token / user-information for push to be stored by Dovecot
	 *
	 * The user information has the form "$account_id::$acc_id;$token@$host"
	 *
	 * @param null $account_id
	 * @param string $token =null default push token of instance ($account_id=='0') or user
	 * @return string
	 * @throws Api\Exception\AssertionFailed
	 */
	protected function pushToken($account_id=null, $token=null)
	{
		if (!isset($token)) $token = ((string)$account_id === '0' ? Tokens::instance() : Tokens::user($account_id));

		return $GLOBALS['egw_info']['user']['account_id'].'::'.$this->acc_id.';'.
			$token . '@' . Api\Header\Http::host();
	}

	/**
	 * @var Api\Mail\Jmap\Http
	 */
	protected $jmap;

	/**
	 * Create or return a unique client id for push notifications
	 *
	 * @param int $acc_id
	 * @param int $account_id
	 * @param bool $create =false true: create a new client id if not found in cache, else return null
	 * @return array|string with values for keys "client_id", "acc_id", "account_id" and "sessionid" or just the client id as string
	 */
	protected static function jmapClientId(int $acc_id, int $account_id, bool $create = false)
	{
		if (!($ret = Api\Cache::getTree(__CLASS__, $location = $GLOBALS['egw_info']['server']['install_id'].'::'.$acc_id.':'.$account_id)) && $create ||
			// if we have a real user-session, update the sessionid, it might have changed, but keep client_id
			!empty($GLOBALS['egw']->session->sessionid) && !empty($GLOBALS['egw']->session->account_id) && $ret['sessionid'] !== $GLOBALS['egw']->session->sessionid)
		{
			Api\Cache::setTree(__CLASS__, $location, $ret = [
				'client_id' => $ret['client_id'] ?? Api\CalDAV::_new_uuid(),
				'acc_id' => $acc_id,
				'account_id' => $account_id,
				// we store the sessionid to be able to get the user-password, if needed
				'sessionid' => $GLOBALS['egw']->session->sessionid,
			]);
		}
		return $ret;
	}

	/**
	 * Return Jmap client
	 *
	 * @return JmapHttp
	 */
	public function jmapClient()
	{
		if (!isset($this->jmap))
		{
			$ssl = (int)$this->acc_imap_ssl;
			$undecided = ($ssl & Mail\Account::VERIFY_MASK) === Mail\Account::VERIFY_UNDECIDED;
			// curl (used for all JMAP HTTP calls, see RestClientTrait) verifies by default
			// already - unlike IMAP/SMTP/Sieve, an UNDECIDED account gets a real strict attempt
			// first, not an unverified one, so there's no separate raw-socket probe needed here
			$verify = $undecided || ($ssl & Mail\Account::VERIFY_MASK) === Mail\Account::VERIFY_ENABLED;
			// an admin/impersonation connection has no password of its own cached for the
			// impersonated user - adminConnection() already baked the master-login string
			// ("<impersonated>%<admin-username>") into acc_imap_admin_username, so use that
			// pair instead, the same credentials checkAdminConnection() authenticates with
			$username = $this->isAdminConnection ? $this->acc_imap_admin_username : $this->acc_imap_username;
			$secret = $this->isAdminConnection ? $this->acc_imap_admin_password : $this->acc_imap_password;
			if ($this->isAdminConnection && Api\Jmap::isApiKey($secret))
			{
				// would NOT act as the impersonated user, but on the mailbox of the key's owner
				throw new Api\Exception('Admin access to a user\'s mailbox is not possible with an API key (no impersonation)');
			}
			try {
				$this->jmap = new JmapHttp($this->jmapUrl(), $username, $secret, $this->jmap_accountId, $verify, $this->acc_id ?: null);
				if ($undecided && $this->acc_id)
				{
					// the strict connection just succeeded - verification confirmed possible
					Mail\Account::persistVerification($this->acc_id, 'acc_imap_ssl',
						($ssl & ~Mail\Account::VERIFY_MASK) | Mail\Account::VERIFY_ENABLED);
				}
			}
			catch (Api\Exception\Http $e) {
				// only a plausible certificate-verification failure on a still-undecided
				// account gets the fallback retry - any other failure (wrong credentials, host
				// down, ...) must still surface normally
				if (!$undecided || !preg_match('/certificate|ssl|tls/i', $e->getMessage()))
				{
					throw $e;
				}
				$this->jmap = new JmapHttp($this->jmapUrl(), $username, $secret, $this->jmap_accountId, false, $this->acc_id ?: null);
				if ($this->acc_id)
				{
					Mail\Account::persistVerification($this->acc_id, 'acc_imap_ssl',
						($ssl & ~Mail\Account::VERIFY_MASK) | Mail\Account::VERIFY_DISABLED);
				}
			}
			// $this->jmap_accountId is passed as Mail\Jmap::__construct()'s by-reference $accountId
			// param, so bootstrap() resolving it (when it was previously empty) already mutated it
			// in-place above - it's no longer a live session reference itself, so persist explicitly
			$this->persist_jmap_state();
		}
		return $this->jmap;
	}

	/**
	 * Bootstrap payload for browser clients that want to talk JMAP, routed through our own
	 * server-side auth-swapping proxy (api/src/Mail/Jmap/Proxy.php, mail/jmap.php) instead of
	 * directly to the real server.
	 *
	 * Unlike Stalwart::jmapBootstrap() (which prefers handing the client a short-lived
	 * Bearer access-token, never the real credential), this base class has no token mechanism
	 * at all - this account's stored credential (password or app-password alike) might be the
	 * user's own, real, long-lived account password for a plain JMAP server, which must never
	 * reach client-side JS. The proxy keeps that credential server-side and swaps it in after
	 * checking the EGroupware session/account ownership, same as it already does for Stalwart
	 * accounts that can't obtain a token (eg. an app-password, see Stalwart::jmapBootstrap()).
	 *
	 * @return array|null null if not eligible (admin/master connection) or genuinely unreachable,
	 *  otherwise values for keys "sessionUrl", "accountId", "access_token", "expires_in"
	 */
	public function jmapBootstrap() : ?array
	{
		if ($this->isAdminConnection)
		{
			return null;
		}
		try
		{
			$jmap = $this->jmapClient();	// already resolves whatever credential is stored
			return [
				'sessionUrl' => Api\Framework::link('/mail/jmap.php').'?accountId='.urlencode((string)$this->acc_id),
				'accountId' => $jmap->accountId,
				// dummy - auth from browser to our own proxy is the session cookie, same
				// convention as Mail\Ui\ProfileHandler::localBootstrap()'s own placeholder
				'access_token' => 'no-token-required',
				'expires_in' => 3600,
			];
		}
		catch (\Throwable $e)
		{
			error_log(__METHOD__.'() failed to bootstrap a JMAP connection for acc_id='.$this->acc_id.
				': '.get_class($e).': '.$e->getMessage());
			return null;	// genuinely unreachable / wrong credentials
		}
	}

	/**
	 * Persist $jmap_accountId/$jmap_states/$current_folder (mutated in-place, no longer live
	 * session references) back to the session
	 */
	private function persist_jmap_state()
	{
		Api\Cache::setSession(__CLASS__, 'accountId:'.$this->acc_id, $this->jmap_accountId);
		Api\Cache::setSession(__CLASS__, 'states:'.$this->acc_id, $this->jmap_states);
		Api\Cache::setSession(__CLASS__, 'currentFolder:'.$this->acc_id, $this->current_folder);
	}

	/**
	 * Build the JMAP endpoint URL from acc_imap_host/acc_imap_ssl/acc_imap_port
	 *
	 * acc_imap_host is stored as a bare hostname - Mail\Jmap otherwise always defaults to
	 * https, so an explicit "JMAP (http)" protocol choice (Mail\Account::JMAP_HTTP) needs the
	 * scheme spelled out here to actually take effect for real (not just wizard-time) usage.
	 *
	 * @return string
	 */
	protected function jmapUrl() : string
	{
		return Mail\Account::jmapUrl($this->acc_imap_host, (int)$this->acc_imap_port, (int)$this->acc_imap_ssl);
	}

	/**
	 * JMAP-native S/MIME resolution for Stalwart - fetches the raw message via a real JMAP Blob
	 * download (Mail\Jmap::downloadBlob(), the Email's own top-level blobId) instead of an IMAP
	 * FETCH, decrypts/verifies via the existing Mail\Smime::resolveMessage() (shared with
	 * JmapShim's local-shim equivalent), and renders via JmapImap::structureToHtml() - no
	 * mail_ui/Api\Mail\Imap IMAP connection involved at all for this path.
	 *
	 * @param string $emailId JMAP Email id
	 * @param string $topLevelType see Mail\Smime::resolveMessage()
	 * @param string $fromAddress
	 * @param string $htmlOptions
	 * @param string $passphrase
	 * @param string $rowId this message's own row id - only needed to build
	 *  JmapImap::smimeAttachments()'s own blobIds (see its docblock for why), never touched for
	 *  anything else here
	 * @param ?string $accountId real owning JMAP accountId, when this message came from a
	 *  mail:share-shared mailbox (ticket #129111, case 1 - see Imap\Jmap::splitRowID()'s own
	 *  docblock) - null (the default: "my own account") for every other, non-shared row
	 * @return array{body: string, smime: ?array, attachments: array} sanitized HTML body, the
	 *  decrypt/verify metadata (Mail\Smime::resolveMessage()'s 'X-EGroupware-Smime' convention) for
	 *  the caller to push to the client (app.mail.setSmimeFlags) - never sent to the client itself -
	 *  and the DECRYPTED message's own real attachments (see JmapImap::smimeAttachments()'s own
	 *  docblock for why these were missing entirely before 2026-09-22, ticket #124661)
	 * @throws Mail\Smime\PassphraseMissing
	 * @throws Api\Exception
	 */
	public function resolveSmimeJmap(string $emailId, string $topLevelType, string $fromAddress,
		string $htmlOptions='', string $passphrase='', string $rowId='', ?string $accountId=null) : array
	{
		$client = $this->jmapClient();
		$email = $client->emailGet($emailId, ['blobId'], true, $accountId);
		$raw = $client->downloadBlob($email['blobId'], 'message.eml', 'message/rfc822', $accountId);
		$structure = Mail\Smime::resolveMessage($this->acc_id, $raw, $topLevelType, $passphrase, $fromAddress);
		return [
			'body' => JmapImap::structureToHtml($structure, $htmlOptions),
			'smime' => $structure->getMetadata('X-EGroupware-Smime'),
			'attachments' => JmapImap::smimeAttachments($structure, $rowId, $topLevelType, $fromAddress),
		];
	}

	/**
	 * JMAP-native TNEF resolution for Stalwart, for the case where the *entire* message is a
	 * TNEF/winmail.dat blob (see JmapImap::resolveTnef()'s docblock - same scope, IMAP shim
	 * equivalent). Downloads that one part's blob (its blobId, from the same "attachments" JMAP
	 * already returned) instead of an IMAP FETCH, decodes via the existing (now static, since it
	 * never touched $this/IMAP) Mail::tnef_decoder().
	 *
	 * @param string $emailId JMAP Email id
	 * @param string $partId the whole-message TNEF part's JMAP partId
	 * @param string $htmlOptions
	 * @param ?string $accountId real owning JMAP accountId for a mail:share-shared mailbox row -
	 *  see resolveSmimeJmap()'s own docblock (ticket #129111, case 1)
	 * @return string sanitized HTML body
	 * @throws Api\Exception part not found, or TNEF decoding failed
	 */
	public function resolveTnefJmap(string $emailId, string $partId, string $htmlOptions='', ?string $accountId=null) : string
	{
		$client = $this->jmapClient();
		$email = $client->emailGet($emailId, ['attachments'], true, $accountId);
		$attachment = current(array_filter($email['attachments'] ?? [], static fn($a) => ($a['partId'] ?? null) === $partId)) ?: null;
		if (!$attachment)
		{
			throw new Api\Exception("Part '$partId' not found on Email '$emailId'");
		}
		$raw = $client->downloadBlob($attachment['blobId'], $attachment['name'] ?? 'winmail.dat', $attachment['type'] ?? 'application/ms-tnef', $accountId);
		$decoded = Mail::tnef_decoder($raw);
		if (!$decoded)
		{
			throw new Api\Exception('Could not decode TNEF data');
		}
		// ticket #129011: recover Outlook/M365's real HTML body from the TNEF's own RTF, when
		// present - see JmapImap::recoverTnefHtmlBody()'s own docblock
		return JmapImap::structureToHtml(JmapImap::recoverTnefHtmlBody($decoded), $htmlOptions);
	}

	/**
	 * JMAP-native "bare" resolution for Stalwart - counterpart of JmapImap::resolveBare() (see
	 * specialCaseType()'s own docblock for the shape this handles: a message whose ENTIRE content
	 * is one bare application/pdf or image part, ticket #125171). No decrypt/decode step needed -
	 * downloads the whole raw message (same as resolveSmimeJmap() above) and hands it to
	 * structureToHtml(), which already renders this exact shape.
	 *
	 * @param string $emailId JMAP Email id
	 * @param string $htmlOptions
	 * @param ?string $accountId real owning JMAP accountId for a mail:share-shared mailbox row -
	 *  see resolveSmimeJmap()'s own docblock (ticket #129111, case 1)
	 * @return string sanitized HTML body
	 */
	public function resolveBareJmap(string $emailId, string $htmlOptions='', ?string $accountId=null) : string
	{
		$client = $this->jmapClient();
		$email = $client->emailGet($emailId, ['blobId'], true, $accountId);
		$raw = $client->downloadBlob($email['blobId'], 'message.eml', 'message/rfc822', $accountId);
		return JmapImap::structureToHtml(\Horde_Mime_Part::parseMessage($raw), $htmlOptions);
	}

	/**
	 * JMAP-native meeting-invite (inline text/calendar part) resolution for Stalwart - counterpart
	 * of the classic path's own $calendar_part handling in
	 * MessageDisplayHandler::get_load_email_data() (ticket #127361, 2026-11-04: that classic path
	 * does a raw IMAP FETCH via Mail::getStructure()/getMessageBody()/fetchPartContents(), none of
	 * which are overridden here, so for a JMAP-only/Stalwart account it tried real IMAP against
	 * what is actually a JMAPS endpoint on port 443 - "Mail server closed the connection
	 * unexpectedly"). Downloads just the invite part's own JMAP blob (no full raw-message download
	 * needed, unlike resolveSmimeJmap()/resolveBareJmap() above - the part's blobId is already in
	 * Email/get's bodyStructure response).
	 *
	 * The VCALENDAR's own METHOD property (REQUEST/REPLY/CANCEL/...) is extracted from the ICS text
	 * itself rather than read as a MIME Content-Type parameter - RFC 8621's EmailBodyPart shape has
	 * no generic Content-Type-parameter field to read "method=..." from directly (only charset/
	 * name/disposition/cid/language/location are exposed, see RFC 8621 §4.1.4), while RFC 5546
	 * requires a scheduling message's top-level METHOD: property to match it, so the two are
	 * interchangeable in practice.
	 *
	 * @param string $emailId JMAP Email id
	 * @param string $partId the invite's own JMAP partId (JmapImap::findInlineCalendarPart())
	 * @param ?string $accountId real owning JMAP accountId for a mail:share-shared mailbox row -
	 *  see resolveSmimeJmap()'s own docblock (ticket #129111, case 1)
	 * @return array{charset: string, attachment: string, method: ?string} same shape
	 *  MessageDisplayHandler's classic path caches to the 'calendar'/'ical' session slot for
	 *  calendar_uiforms::meeting() to consume
	 * @throws Api\Exception part not found
	 */
	public function resolveCalendarJmap(string $emailId, string $partId, ?string $accountId=null) : array
	{
		$client = $this->jmapClient();
		$email = $client->emailGet($emailId, ['bodyStructure'], true, $accountId);
		$part = JmapImap::findInlineCalendarPart($email['bodyStructure'] ?? []);
		if (!$part || ($part['partId'] ?? null) !== $partId)
		{
			throw new Api\Exception("Calendar part '$partId' not found on Email '$emailId'");
		}
		$raw = $client->downloadBlob($part['blobId'], 'invite.ics', 'text/calendar', $accountId);
		return [
			'charset' => $part['charset'] ?: 'utf-8',
			'attachment' => $raw,
			'method' => preg_match('/^METHOD:(.+)$/mi', $raw, $matches) ? trim($matches[1]) : null,
		];
	}

	/**
	 * MailboxRights (RFC 8621 §2 "myRights", writable per-principal via the mail:share
	 * extension's "shareWith") mapped to RFC 4314 IMAP ACL letters, so the existing ACL UI
	 * (mail_acl.inc.php/acl.xet) keeps working unchanged against JMAP-native (Stalwart)
	 * accounts too - see doc/ai memory "mail-jmap-acl-plan" for the full mapping rationale.
	 *
	 * JMAP has no separate rename vs delete mailbox right (both collapse onto 'x'), and no
	 * lookup-only right (mayReadItems covers both IMAP 'l' and 'r') - real granularity losses
	 * vs IMAP, not implementation gaps.
	 *
	 * @link https://www.rfc-editor.org/rfc/rfc8621#section-2 MailboxRights
	 * @link https://www.rfc-editor.org/rfc/rfc4314#section-2.1 IMAP ACL rights
	 */
	const JMAP_RIGHT_TO_IMAP = [
		'mayReadItems'   => 'lr',
		'mayAddItems'    => 'i',
		'mayRemoveItems' => 'te',
		'maySetSeen'     => 's',
		'maySetKeywords' => 'w',
		'mayCreateChild' => 'k',
		'mayRename'      => 'x',
		'mayDelete'      => 'x',
		'maySubmit'      => 'p',
		'mayShare'       => 'a',
	];

	/**
	 * Whether this account's Stalwart/JMAP session advertises the mail:share capability
	 * (draft-ietf-jmap-mail-sharing) - if not, ACL falls back to classic IMAP
	 * GETACL/SETACL/DELETEACL (eg. older Stalwart versions without the extension enabled).
	 *
	 * @return bool
	 */
	public function mailShareSupported() : bool
	{
		return array_key_exists(JmapHttp::JMAP_MAIL_SHARE, $this->jmapClient()->accountCapabilities ?? []);
	}

	/**
	 * Whether this server ties the IMAP ACL rights 's' (Seen) and 'w' (Write) together as a
	 * single underlying right - confirmed true for Stalwart (Mauro, 2026-11-11: a single
	 * "modify items" bit backs both 's' and 'w', deliberate and RFC 4314-compliant, advertised
	 * via LISTRIGHTS tying them into one optional-rights group - not a bug, won't change). Only
	 * asserted for Stalwart itself (detected via the 'urn:stalwart:jmap' capability, same idiom
	 * as mailShareSupported()'s accountCapabilities check - confirmed live on boulder.egroupware.org
	 * that 'urn:stalwart:jmap' is account-scoped, not session-scoped, despite Smtp\Stalwart.php's
	 * admin provisioning calls always listing it alongside JMAP_CORE) - a different mail:share
	 * -capable JMAP server is not assumed to behave the same way.
	 *
	 * @return bool
	 */
	public function seenWriteTied() : bool
	{
		return array_key_exists(Stalwart::USING_STALWART, $this->jmapClient()->accountCapabilities ?? []);
	}

	/**
	 * @param array $rights MailboxRights, eg. from Mailbox/get's myRights or a shareWith entry
	 * @return string RFC 4314 IMAP ACL letters
	 */
	protected function jmapRightsToImap(array $rights) : string
	{
		$letters = '';
		foreach (self::JMAP_RIGHT_TO_IMAP as $right => $imapLetters)
		{
			if (!empty($rights[$right]))
			{
				$letters .= $imapLetters;
			}
		}
		return $letters;
	}

	/**
	 * @param string $imapRights RFC 4314 IMAP ACL letters
	 * @return array full MailboxRights object (every key set true/false, as required for a
	 *  shareWith entry - JMAP has no "add"/"remove" patch semantics for individual rights)
	 */
	protected function imapRightsToJmap(string $imapRights) : array
	{
		$letters = str_split($imapRights);
		$rights = [];
		foreach (self::JMAP_RIGHT_TO_IMAP as $right => $imapLetters)
		{
			$rights[$right] = (bool)array_intersect(str_split($imapLetters), $letters);
		}
		return $rights;
	}

	/**
	 * Email address of the owner of this mailbox: the JMAP accountId of an account IS the Principal id of its owner
	 *
	 * Stalwart refuses every change of a Mailbox's shareWith that names the owner itself ("An object cannot be shared
	 * with the principal that owns it"), so callers (mail_acl.inc.php) need to know who the owner is, to show that
	 * row read-only, and setACL()/deleteACL() skip it.
	 *
	 * @return ?string null if unknown (or no mail:share support)
	 */
	public function jmapOwnerEmail() : ?string
	{
		try
		{
			$accountId = $this->jmapClient()->accountId;
			return $accountId ? $this->jmapPrincipalEmail((string)$accountId) : null;
		}
		catch (\Throwable $e)
		{
			return null;
		}
	}

	/**
	 * Patch entries removing the owner's own entry from a Mailbox's shareWith, if it is stored there
	 *
	 * Mailboxes migrated from Dovecot can have an entry for their owner (Dovecot's ACL lists it). Stalwart refuses
	 * any change of such a mailbox's shareWith, even one of another user, with "An object cannot be shared with the
	 * principal that owns it" (invalidProperties, ticket #130321). The owner always has all rights, so removing that
	 * entry in the same Mailbox/set does no harm and makes the change valid.
	 *
	 * @param Mail\Jmap\Http $client
	 * @param string $mailboxId
	 * @return array patch to merge into the Mailbox/set update, empty if there is no owner entry
	 */
	protected function ownerShareWithRemoval($client, string $mailboxId) : array
	{
		$ownerId = (string)$client->accountId;
		if ($ownerId === '')
		{
			return [];
		}
		$response = $client->jmapCall([
			['Mailbox/get', [
				'accountId' => $client->accountId,
				'ids' => [$mailboxId],
				'properties' => ['shareWith'],
			], '0'],
		], JmapHttp::JMAP_MAIL);
		$shareWith = (array)($response['methodResponses'][0][1]['list'][0]['shareWith'] ?? []);
		return array_key_exists($ownerId, $shareWith) ? ['shareWith/'.$ownerId => null] : [];
	}

	/**
	 * Resolve a JMAP Principal id to its email address (the identifier mail_acl.inc.php /
	 * getMailBoxUserName() otherwise use for this account, which uses loginType 'email')
	 *
	 * @ToDo verify the exact Principal object shape (property name(s)) against a live Stalwart
	 *  session - spec reading alone wasn't enough to confirm this, see doc/ai memory
	 *  "mail-jmap-acl-plan"
	 * @param string $principalId
	 * @return ?string null if not found
	 */
	protected function jmapPrincipalEmail(string $principalId) : ?string
	{
		static $cache = [];
		if (!array_key_exists($principalId, $cache))
		{
			$response = $this->jmapClient()->jmapCall([
				['Principal/get', [
					'ids' => [$principalId],
					'properties' => ['email'],
				], '0'],
			], [JmapHttp::JMAP_CORE, JmapHttp::JMAP_PRINCIPALS]);
			if (($response['methodResponses'][0][0] ?? null) === 'error')
			{
				// a real JMAP protocol error (eg. "forbidden") is NOT the same as "no such
				// principal" - surfacing it as a plain null here previously made it
				// indistinguishable from a genuine not-found, hiding the actual cause
				throw new \Horde_Imap_Client_Exception('Principal/get failed: '.
					json_encode($response['methodResponses'][0][1]));
			}
			$cache[$principalId] = $response['methodResponses'][0][1]['list'][0]['email'] ?? null;
		}
		return $cache[$principalId];
	}

	/**
	 * Resolve an email address to its JMAP Principal id (shareWith's key, NOT the IMAP
	 * username/email itself)
	 *
	 * @ToDo verify the exact Principal/query filter shape against a live Stalwart session -
	 *  spec reading alone wasn't enough to confirm this, see doc/ai memory "mail-jmap-acl-plan"
	 * @param string $email
	 * @return ?string null if not found
	 */
	protected function jmapPrincipalId(string $email) : ?string
	{
		static $cache = [];
		if (!array_key_exists($email, $cache))
		{
			$response = $this->jmapClient()->jmapCall([
				['Principal/query', [
					'filter' => ['email' => $email],
				], '0'],
			], [JmapHttp::JMAP_CORE, JmapHttp::JMAP_PRINCIPALS]);
			if (($response['methodResponses'][0][0] ?? null) === 'error')
			{
				// a real JMAP protocol error (eg. "forbidden") is NOT the same as "no such
				// principal" - surfacing it as a plain null here previously made it
				// indistinguishable from a genuine not-found, hiding the actual cause (eg.
				// Stalwart's "The administrator has disabled directory queries")
				throw new \Horde_Imap_Client_Exception('Principal/query failed: '.
					json_encode($response['methodResponses'][0][1]));
			}
			$cache[$email] = $response['methodResponses'][0][1]['ids'][0] ?? null;
		}
		return $cache[$email];
	}

	/**
	 * JMAP-native getACL() - Mailbox myRights/shareWith instead of IMAP GETACL, for accounts
	 * whose session advertises mail:share. Returns false (no ACL info available) otherwise -
	 * NOT a fall back to the classic IMAP implementation: Stalwart is JMAP-only, with no real
	 * IMAP connection ever behind it, so that fallback could only ever hang/timeout.
	 *
	 * Unlike classic IMAP GETACL, shareWith never contains the mailbox owner's own entry (JMAP
	 * has no concept of an explicit owner ACL row) - mail_acl.inc.php's owner-readonly handling
	 * simply finds no matching row, which is a UI nuance (no owner row shown), not a functional
	 * break.
	 *
	 * @param mixed $mailbox a mailbox, string (UTF-8)
	 * @return \Horde_Imap_Client_Data_Acl[]|false identifiers (emails) as keys - same shape
	 *  parent::getACL() returns, so mail_acl.inc.php needs no changes to consume either
	 */
	public function getACL($mailbox)
	{
		if (!$this->mailShareSupported())
		{
			// Stalwart is JMAP-only - there is no real IMAP connection to fall back to, ever
			// (unlike JmapShim, which wraps an actual IMAP server). parent::getACL() would
			// raw-socket-connect to a JMAP(S)-only endpoint via openMailbox(), unguarded on this
			// class (see project_jmap_imap_fallthrough_cleanup) - found live (ticket #124351
			// follow-up): this hung the ACL dialog for ~20s before finally failing with Horde's
			// generic "Error when communicating with the mail server", instead of failing fast.
			return false;
		}
		$client = $this->jmapClient();
		if (!($mailboxId = $client->getMailboxId((string)$mailbox)))
		{
			return false;
		}
		$response = $client->jmapCall([
			['Mailbox/get', [
				'accountId' => $client->accountId,
				'ids' => [$mailboxId],
				'properties' => ['myRights', 'shareWith'],
			], '0'],
		], JmapHttp::JMAP_MAIL);
		if (!($mbox = $response['methodResponses'][0][1]['list'][0] ?? null))
		{
			return false;
		}
		$acls = [];
		foreach ((array)($mbox['shareWith'] ?? []) as $principalId => $rights)
		{
			if (($email = $this->jmapPrincipalEmail($principalId)))
			{
				$acls[$email] = new \Horde_Imap_Client_Data_Acl($this->jmapRightsToImap($rights));
			}
		}
		// the owner always has all rights: list him even if Stalwart does not store an entry (or we remove it, see
		// ownerShareWithRemoval()), so the ACL dialog shows the same read-only owner row either way
		if (($ownerEmail = $this->jmapOwnerEmail()) && !array_key_exists($ownerEmail, $acls))
		{
			$acls[$ownerEmail] = new \Horde_Imap_Client_Data_Acl('lrswipkxtecda');
		}
		return $acls;
	}

	/**
	 * List every mailbox in this account as flat "path => translated label" pairs, eg.
	 * "INBOX/Trash" => "INBOX/Papierkorb" - JMAP-native (one batched Mailbox/query + Mailbox/get
	 * call via Mail\Jmap\Mailbox::listAllPaths(), independently unit-tested there against a fake
	 * JMAP session), for server-side folder search/enumeration on an account with no real IMAP
	 * connection behind it (a plain Horde_Imap_Client_Socket listMailboxes()/
	 * listSubscribedMailboxes() call - what getFolderObjects() and getSubfolders() both ultimately
	 * rely on - throws for this class, see project_jmap_imap_fallthrough_cleanup).
	 *
	 * Used by mail_acl.inc.php's folder search (ticket #124351/#124711 follow-up) - that class must
	 * never hand real IMAP/JMAP credentials to client-side JS (it can run in an admin-impersonation
	 * context, see doc/ai/projects/mail-folder-tree-jmap.md's "hard constraint"), so this stays a
	 * server-side JMAP HTTP call via the already-server-side $this->jmapClient(), not a reuse of
	 * the client-side MailJmap.getAllMailboxes()/buildMailboxPaths() this mirrors.
	 *
	 * @return array path => translated label
	 */
	public function listMailboxPaths() : array
	{
		return (new JmapMailbox($this->jmapClient()))->listAllPaths();
	}

	/**
	 * JMAP-native listSubscribedMailboxes() - Mailbox isSubscribed property instead of IMAP
	 * LIST/LSUB, for an account with no real IMAP connection behind it. parent::
	 * listSubscribedMailboxes() is un-overridden on this class and falls through to
	 * Horde_Imap_Client_Socket's raw listMailboxes() via a real socket connect - the same
	 * fallthrough class as getACL()/listMailboxPaths() above (see
	 * project_jmap_imap_fallthrough_cleanup).
	 *
	 * Found live (ticket #126691 follow-up, 2026-10-29, right after migrating egroupware.org to
	 * Stalwart): mail/src/Ui.php's subscription() calls this unconditionally to seed/diff the
	 * subscribe popup; its catch-block never set $subscribed on this throw, crashing
	 * array_map() right after with "Argument #2 ($array) must be of type array, null given".
	 * This override removes the throw at the source; Ui.php also gets a defensive default as a
	 * general safety net, not a fix for this specific cause.
	 *
	 * @param string $reference unused - no IMAP hierarchy-reference concept over JMAP
	 * @param mixed $restriction_search unused - always returns every subscribed mailbox
	 * @param bool $returnAttributes true: assoc array mailbox-path => attributes (only
	 *  SUBSCRIBED is meaningful - JMAP has no delimiter/ATTRIBUTES equivalent); false: plain
	 *  list of paths - same contract shape as parent::listSubscribedMailboxes()
	 * @return array mailbox path (canonical '/'-delimited, matching listMailboxPaths())
	 */
	public function listSubscribedMailboxes($reference = '', $restriction_search = 0, $returnAttributes = false)
	{
		$paths = (new JmapMailbox($this->jmapClient()))->listAllPaths(null, true);
		if (!$returnAttributes)
		{
			return array_keys($paths);
		}
		$ret = [];
		foreach (array_keys($paths) as $path)
		{
			$ret[$path] = ['MAILBOX' => $path, 'ATTRIBUTES' => [], 'delimiter' => '/', 'SUBSCRIBED' => true];
		}
		return $ret;
	}

	/**
	 * JMAP-native subscribeMailbox() - Mailbox/set isSubscribed instead of IMAP SUBSCRIBE/
	 * UNSUBSCRIBE, for an account with no real IMAP connection behind it (same fallthrough
	 * class as listSubscribedMailboxes() above / getACL()/setACL() below). Unlike sharing,
	 * subscription is a plain RFC 8621 Mailbox property - no mailShareSupported() capability
	 * check needed.
	 *
	 * @param mixed $mailbox a mailbox path (canonical '/'-delimited, matching listMailboxPaths())
	 * @param bool $subscribe true (default) = subscribe, false = unsubscribe
	 * @throws \Horde_Imap_Client_Exception mailbox not found, or on any JMAP error
	 */
	public function subscribeMailbox($mailbox, $subscribe = true)
	{
		$client = $this->jmapClient();
		if (!($mailboxId = $client->getMailboxId((string)$mailbox)))
		{
			throw new \Horde_Imap_Client_Exception("Mailbox '$mailbox' not found");
		}
		$response = $client->jmapCall([
			['Mailbox/set', [
				'accountId' => $client->accountId,
				'update' => [
					$mailboxId => ['isSubscribed' => (bool)$subscribe],
				],
			], '0'],
		], JmapHttp::JMAP_MAIL);
		if (!empty($response['methodResponses'][0][1]['notUpdated'][$mailboxId]))
		{
			throw new \Horde_Imap_Client_Exception('Mailbox/set isSubscribed failed: '.
				json_encode($response['methodResponses'][0][1]['notUpdated'][$mailboxId]));
		}
	}

	/**
	 * JMAP-native listMailboxes() - Mailbox/query+get (via Jmap\Mailbox::listAll(), see there)
	 * instead of IMAP LIST, for an account with no real IMAP connection behind it (same
	 * fallthrough class as getACL()/listSubscribedMailboxes() above - see
	 * project_jmap_imap_fallthrough_cleanup). Api\Mail\Imap::getMailboxes() (not overridden -
	 * calls this) is the real consumer; mail_zpush's getFolderObjects()/getFolderStatus() both go
	 * through it - the latter is what AlterPingChanges() (ActiveSync's "Ping" mechanism) needs,
	 * whose unguarded fallthrough caused the live outage this whole fix traces back to (see
	 * doc/ai/projects/mail-zpush-jmap-folders.md).
	 *
	 * JMAP has no hierarchical wildcard search - $pattern is interpreted as either an exact
	 * mailbox path (no trailing wildcard), a path prefix matching every descendant at any depth
	 * (trailing '*', stripped before matching - eg. Mail\Imap::getMailboxes()'s
	 * $restriction_search=0), or a path prefix matching only its IMMEDIATE children (trailing
	 * '%', same real-IMAP-LIST one-level semantics - eg. getMailboxes()'s $restriction_search=2,
	 * which Mail\Imap::getMailBoxesRecursive() uses to discover one level of children at a time
	 * as it walks down the tree) - covers all real call shapes in this codebase. Getting '%'
	 * wrong (ie. treating it the same as '*') would make getMailBoxesRecursive() pull in whole
	 * subtrees at once instead of one level, causing duplicate entries as it then redundantly
	 * recurses into already-returned grandchildren too.
	 *
	 * @param mixed $pattern string or array of strings (only the first is used - no real caller
	 *  here passes more than one)
	 * @param int $mode unused - JMAP exposes one set of mailboxes per account, there's no
	 *  analogue to IMAP's "all" vs "subscribed only" LIST variants at this level (a caller
	 *  needing subscribed-only uses listSubscribedMailboxes() instead)
	 * @param array $options 'attributes'/'children'/'special_use'/'sort'/'status' unused -
	 *  attributes are always included, status is not computed here (see status() below)
	 * @return array path => ['attributes' => string[], 'delimiter' => '/', 'mailbox' =>
	 *  \Horde_Imap_Client_Mailbox] - same contract shape as parent::listMailboxes(), now also
	 *  including '\HasChildren'/'\HasNoChildren' (see below)
	 */
	public function listMailboxes($pattern, $mode = \Horde_Imap_Client::MBOX_ALL, array $options = array())
	{
		$pattern = (string)(is_array($pattern) ? reset($pattern) : $pattern);
		$oneLevel = substr($pattern, -1) === '%';
		$isPrefix = $pattern === '' || $oneLevel || substr($pattern, -1) === '*';
		$prefix = $isPrefix ? rtrim($pattern, '*%') : $pattern;

		$all = (new JmapMailbox($this->jmapClient()))->listAll();
		// a mailbox "has children" iff some other mailbox's parentId points at it - needed so
		// Mail\Imap::getMailBoxesRecursive() (eg. mail_acl::getSubfolders(), the recursive ACL
		// grant/revoke long task's folder-enumeration step) actually recurses: without a
		// '\HasChildren' attribute here it always treated every JMAP mailbox as a leaf and
		// silently stopped after the root folder (found live 2026-11-09, recursive ACL grant
		// on a folder with real subfolders only ever touched that one folder - see
		// [[project_jmap_imap_fallthrough_cleanup]])
		$parentIds = array_flip(array_filter(array_column($all, 'parentId')));

		$ret = [];
		foreach ($all as $path => $mailbox)
		{
			if ($isPrefix)
			{
				if (strpos($path, $prefix) !== 0 ||
					($oneLevel && strpos(substr($path, strlen($prefix)), '/') !== false))
				{
					continue;
				}
			}
			elseif ($path !== $pattern)
			{
				continue;
			}
			$attributes = !empty($mailbox['isSubscribed']) ? [self::SUBSCRIBED_ATTRIBUTE] : [];
			$attributes[] = isset($parentIds[$mailbox['id']]) ? '\HasChildren' : '\HasNoChildren';
			$ret[$path] = [
				'attributes' => $attributes,
				'delimiter' => '/',
				'mailbox' => \Horde_Imap_Client_Mailbox::get($path),
			];
		}
		return $ret;
	}

	/**
	 * Recurse from a mailbox name down through its children - overridden only to special-case the
	 * account root ('INBOX', the sentinel getUserMailboxString() always returns when called with
	 * no folder name - see its own docblock): on Stalwart, Sent/Trash/Drafts/Junk/Templates/... are
	 * TOP-LEVEL siblings of INBOX, not its children (unlike classic/Dovecot, where they were nested
	 * under INBOX, eg. INBOX.Sent - recursing from INBOX there already covered the whole account).
	 * Without this, mail_acl's "recursive / incl. subfolders" option starting from the account root
	 * only ever touched INBOX itself (parent::getMailBoxesRecursive() correctly finds INBOX has no
	 * JMAP children at all and stops there - not a bug in that method, just the real Stalwart tree
	 * shape), and mail_acl::ajax_folders()'s folder-picker (same getSubfolders() call, same 'INBOX'
	 * default when nothing is selected yet) listed nothing below the root either. Found live
	 * 2026-11-25 (Nordenham/Birgit: setting ACLs recursively on INBOX for a function mailbox left
	 * Sent/Trash/Drafts/Junk/Templates completely untouched).
	 *
	 * Only the TOP-level call needs this - JmapMailbox::listAll() is already scoped to this
	 * session's own accountId alone (never a mail:share-shared account's mailboxes), so no extra
	 * filtering is needed to keep shared-account folders out of this expansion. Every deeper
	 * recursion step (reclevel>0) is unchanged: parent::getMailBoxesRecursive()'s own per-level
	 * walk already works correctly via this class's listMailboxes() override (the 2026-11-09 fix
	 * this method's own docblock references), it just never got a chance to start walking from
	 * anywhere but INBOX itself before.
	 *
	 * @inheritDoc
	 */
	function getMailBoxesRecursive($_mailbox, $delimiter, $prefix, $reclevel=0)
	{
		if ($_mailbox !== 'INBOX' || $reclevel !== 0)
		{
			return parent::getMailBoxesRecursive($_mailbox, $delimiter, $prefix, $reclevel);
		}
		$allMailboxes = [];
		foreach ((new JmapMailbox($this->jmapClient()))->listAll() as $path => $mailbox)
		{
			if (($mailbox['parentId'] ?? '') === '')
			{
				$allMailboxes = array_merge($allMailboxes, parent::getMailBoxesRecursive($path, $delimiter, $prefix, 1));
			}
		}
		return $allMailboxes;
	}

	/**
	 * JMAP-native status() - one Mailbox/get call instead of IMAP STATUS, for an account with no
	 * real IMAP connection behind it. Api\Mail\Imap::getStatus()/getMailboxCounters() (neither
	 * overridden - both call this) are the real consumers, via Api\Mail::getFolderStatus() ->
	 * AlterPingChanges() - see listMailboxes() above for why that chain matters.
	 *
	 * JMAP has no 1:1 equivalent for several of these - see doc/ai/projects/
	 * mail-zpush-jmap-folders.md's "UID/UIDVALIDITY/HIGHESTMODSEQ semantic gap" section for why
	 * the synthesized values below are good enough for mail_zpush's actual use (pure
	 * change-detection between polls, never real UID arithmetic) without claiming real IMAP UID
	 * semantics:
	 *  - messages/unseen: real values (Mailbox totalEmails/unreadEmails)
	 *  - recent: always 0 (IMAP4rev2 itself drops RECENT; Stalwart's own real IMAP always
	 *    returns 0 too, confirmed live)
	 *  - uidnext: synthetic (totalEmails+1) - changes whenever the message count grows
	 *  - uidvalidity: synthetic but STABLE per mailbox (derived from the mailboxId) - correct
	 *    IMAP semantics only require this to change if the mailbox were recreated, which this
	 *    satisfies (mailboxId is itself stable for the mailbox's lifetime)
	 *  - highestmodseq: always 0 ("CONDSTORE not available", same as any real server without it)
	 *
	 * @param mixed $mailbox a single mailbox path (UTF-8) - array input (Horde's multi-mailbox
	 *  mode) is not supported, no real caller here ever passes one
	 * @param int $flags bitmask - only distinguishes whether HIGHESTMODSEQ was requested, every
	 *  other STATUS_* value is always included (cheap from one Mailbox/get call, unlike real IMAP
	 *  where some counters can cost a separate round-trip)
	 * @param array $opts unused
	 * @return array ['messages'=>int,'recent'=>int,'uidnext'=>int,'uidvalidity'=>int,
	 *  'unseen'=>int,'highestmodseq'?=>int] - same contract shape as parent::status() for a
	 *  single mailbox
	 * @throws \Horde_Imap_Client_Exception mailbox not found, multiple mailboxes requested, or
	 *  on any JMAP error
	 */
	public function status($mailbox, $flags = \Horde_Imap_Client::STATUS_ALL, array $opts = array())
	{
		if (is_array($mailbox))
		{
			throw new \Horde_Imap_Client_Exception(__METHOD__.'() does not support multiple mailboxes over JMAP');
		}
		$client = $this->jmapClient();
		if (!($mailboxId = $client->getMailboxId((string)$mailbox)))
		{
			throw new \Horde_Imap_Client_Exception("Mailbox '$mailbox' not found");
		}
		$response = $client->jmapCall([
			['Mailbox/get', [
				'accountId' => $client->accountId,
				'ids' => [$mailboxId],
				'properties' => ['totalEmails', 'unreadEmails'],
			], '0'],
		], JmapHttp::JMAP_MAIL);
		if (!($mbox = $response['methodResponses'][0][1]['list'][0] ?? null))
		{
			throw new \Horde_Imap_Client_Exception("Mailbox '$mailbox' not found");
		}
		$ret = [
			'messages' => (int)$mbox['totalEmails'],
			'recent' => 0,
			'uidnext' => (int)$mbox['totalEmails'] + 1,
			'uidvalidity' => abs(crc32($mailboxId)),
			'unseen' => (int)$mbox['unreadEmails'],
		];
		if ($flags & \Horde_Imap_Client::STATUS_HIGHESTMODSEQ)
		{
			$ret['highestmodseq'] = 0;
		}
		if ($flags & (\Horde_Imap_Client::STATUS_FLAGS|\Horde_Imap_Client::STATUS_PERMFLAGS))
		{
			// JMAP keywords are arbitrary strings, no server-side restriction (unlike classic
			// IMAP, which needs a dedicated extension for custom keywords) - mirror that via
			// Horde's own "\*" permanent-flag wildcard, so a generic caller going through
			// Api\Mail\Imap::examineMailbox() (eg. Api\Mail::getSortedList(), called from
			// mail_zpush for ActiveSync) sees custom-keyword support as always available,
			// instead of missing these two keys entirely (examineMailbox() unconditionally
			// does implode('', $status['flags']), which TypeErrors on a missing/null value).
			$ret['flags'] = [];
			$ret['permflags'] = ['\\*'];
		}
		return $ret;
	}

	/**
	 * JMAP-native openMailbox() - just a mailboxId-existence check, for an account with no real
	 * IMAP connection/selected-mailbox session state behind it - every JMAP call already
	 * addresses its target by mailboxId explicitly, so there's nothing to "select". Same
	 * treatment openConnection() above already gets (see its own JMAP-FALLTHROUGH-GUARD comment,
	 * project_jmap_imap_fallthrough_cleanup). currentMailbox() (inherited, unoverridden) then
	 * correctly keeps returning null - fine, nothing in Api\Mail/mail_zpush depends on it
	 * reflecting a real "currently open" mailbox for a JMAP account.
	 *
	 * Api\Mail\Imap::mailboxExist() (not overridden - calls this as its existence probe) and
	 * mail_zpush's reopen() (direct call) are the real consumers.
	 *
	 * @param mixed $mailbox a mailbox path (UTF-8)
	 * @param int $mode unused
	 * @throws \Horde_Imap_Client_Exception mailbox not found
	 */
	public function openMailbox($mailbox, $mode = \Horde_Imap_Client::OPEN_AUTO)
	{
		if (!$this->jmapClient()->getMailboxId((string)$mailbox))
		{
			throw new \Horde_Imap_Client_Exception("Mailbox '$mailbox' not found");
		}
	}

	/**
	 * Split a canonical '/'-delimited mailbox path into its parent path (may be '') and leaf
	 * name - shared by createMailbox()/renameMailbox() below.
	 *
	 * @param string $path
	 * @return string[] [$parentPath, $name]
	 */
	private function _splitMailboxPath(string $path) : array
	{
		$pos = strrpos($path, '/');
		return $pos === false ? ['', $path] : [substr($path, 0, $pos), substr($path, $pos + 1)];
	}

	/**
	 * JMAP-native createMailbox() - Mailbox/set create instead of IMAP CREATE, for an account
	 * with no real IMAP connection behind it. Api\Mail::createFolder() (not overridden - calls
	 * this, then separately calls the already-JMAP-native subscribeMailbox()) is the real
	 * consumer.
	 *
	 * @param mixed $mailbox a mailbox path (UTF-8) to create
	 * @param array $opts 'special_use' (string[], eg. ['\Sent']) - mapped to the JMAP Mailbox
	 *  'role' property (first recognised value only - JMAP has one role per mailbox, IMAP can in
	 *  theory advertise several special-use attributes on one mailbox)
	 * @throws \Horde_Imap_Client_Exception parent mailbox not found, or on any JMAP error
	 */
	public function createMailbox($mailbox, array $opts = array())
	{
		[$parentPath, $name] = $this->_splitMailboxPath((string)$mailbox);
		$client = $this->jmapClient();
		$parentId = null;
		if ($parentPath !== '' && !($parentId = $client->getMailboxId($parentPath)))
		{
			throw new \Horde_Imap_Client_Exception("Mailbox '$parentPath' not found");
		}
		$create = ['name' => $name, 'parentId' => $parentId];
		static $roles = ['\\sent' => 'sent', '\\drafts' => 'drafts', '\\trash' => 'trash',
			'\\junk' => 'junk', '\\archive' => 'archive', '\\all' => 'all', '\\flagged' => 'flagged'];
		foreach ((array)($opts['special_use'] ?? []) as $use)
		{
			if (isset($roles[strtolower($use)]))
			{
				$create['role'] = $roles[strtolower($use)];
				break;
			}
		}
		$response = $client->jmapCall([
			['Mailbox/set', [
				'accountId' => $client->accountId,
				'create' => ['0' => $create],
			], '0'],
		], JmapHttp::JMAP_MAIL);
		if (!empty($response['methodResponses'][0][1]['notCreated']['0']))
		{
			throw new \Horde_Imap_Client_Exception('Mailbox/set create failed: '.
				json_encode($response['methodResponses'][0][1]['notCreated']['0']));
		}
	}

	/**
	 * JMAP-native renameMailbox() - Mailbox/set update (name+parentId) instead of IMAP RENAME,
	 * for an account with no real IMAP connection behind it. Api\Mail::renameFolder() (not
	 * overridden - calls this) is the real consumer.
	 *
	 * @param mixed $old the mailbox's current path (UTF-8)
	 * @param mixed $new its new path (UTF-8) - may change the leaf name, the parent, or both
	 * @throws \Horde_Imap_Client_Exception mailbox/new parent not found, or on any JMAP error
	 */
	public function renameMailbox($old, $new)
	{
		$client = $this->jmapClient();
		if (!($mailboxId = $client->getMailboxId((string)$old)))
		{
			throw new \Horde_Imap_Client_Exception("Mailbox '$old' not found");
		}
		[$newParentPath, $newName] = $this->_splitMailboxPath((string)$new);
		$newParentId = null;
		if ($newParentPath !== '' && !($newParentId = $client->getMailboxId($newParentPath)))
		{
			throw new \Horde_Imap_Client_Exception("Mailbox '$newParentPath' not found");
		}
		$response = $client->jmapCall([
			['Mailbox/set', [
				'accountId' => $client->accountId,
				'update' => [
					$mailboxId => ['name' => $newName, 'parentId' => $newParentId],
				],
			], '0'],
		], JmapHttp::JMAP_MAIL);
		if (!empty($response['methodResponses'][0][1]['notUpdated'][$mailboxId]))
		{
			throw new \Horde_Imap_Client_Exception('Mailbox/set rename failed: '.
				json_encode($response['methodResponses'][0][1]['notUpdated'][$mailboxId]));
		}
	}

	/**
	 * JMAP-native deleteMailbox() - Mailbox/set destroy instead of IMAP DELETE, for an account
	 * with no real IMAP connection behind it. Api\Mail::deleteFolder() (not overridden - calls
	 * this, after separately calling the already-JMAP-native subscribeMailbox($mailbox, false))
	 * is the real consumer.
	 *
	 * @param mixed $mailbox a mailbox path (UTF-8) to delete
	 * @throws \Horde_Imap_Client_Exception mailbox not found, or on any JMAP error
	 */
	public function deleteMailbox($mailbox)
	{
		$client = $this->jmapClient();
		if (!($mailboxId = $client->getMailboxId((string)$mailbox)))
		{
			throw new \Horde_Imap_Client_Exception("Mailbox '$mailbox' not found");
		}
		$response = $client->jmapCall([
			['Mailbox/set', [
				'accountId' => $client->accountId,
				'destroy' => [$mailboxId],
			], '0'],
		], JmapHttp::JMAP_MAIL);
		if (!empty($response['methodResponses'][0][1]['notDestroyed'][$mailboxId]))
		{
			throw new \Horde_Imap_Client_Exception('Mailbox/set destroy failed: '.
				json_encode($response['methodResponses'][0][1]['notDestroyed'][$mailboxId]));
		}
	}

	/**
	 * JMAP-native setACL() - patches Mailbox shareWith[principalId] instead of IMAP SETACL, for
	 * accounts whose session advertises mail:share. Throws otherwise - NOT a fall back to the
	 * classic IMAP implementation: Stalwart is JMAP-only, with no real IMAP connection ever
	 * behind it, so that fallback could only ever hang/timeout.
	 *
	 * @param mixed $mailbox a mailbox, string (UTF-8)
	 * @param string $identifier the identifier to alter - an email address (UTF-8), resolved to
	 *  a Principal id via jmapPrincipalId()
	 * @param array $options see parent::setACL()
	 * @throws \Horde_Imap_Client_Exception mailbox/principal not found, or on any JMAP error
	 */
	public function setACL($mailbox, $identifier, $options)
	{
		if (!$this->mailShareSupported())
		{
			// see getACL()'s own comment - Stalwart has no real IMAP to fall back to, ever
			throw new \Horde_Imap_Client_Exception(
				'This account does not support mail sharing (mail:share capability not advertised)');
		}
		if (empty($options['rights']))
		{
			$this->deleteACL($mailbox, $identifier);
			return;
		}
		$client = $this->jmapClient();
		if (!($mailboxId = $client->getMailboxId((string)$mailbox)))
		{
			throw new \Horde_Imap_Client_Exception("Mailbox '$mailbox' not found");
		}
		if (!($principalId = $this->jmapPrincipalId($identifier)))
		{
			throw new \Horde_Imap_Client_Exception("No JMAP principal found for '$identifier'");
		}
		if ((string)$principalId === (string)$client->accountId)
		{
			return;	// the owner's own entry can not be changed, Stalwart refuses it: "An object cannot be shared with the principal that owns it"
		}
		$rights = ($options['rights'] instanceof \Horde_Imap_Client_Data_Acl)
			? $options['rights']
			: new \Horde_Imap_Client_Data_Acl(strval($options['rights']));
		$response = $client->jmapCall([
			['Mailbox/set', [
				'accountId' => $client->accountId,
				'update' => [
					$mailboxId => $this->ownerShareWithRemoval($client, $mailboxId) + [
						'shareWith/'.$principalId => $this->imapRightsToJmap(
							$rights->getString(\Horde_Imap_Client_Data_AclCommon::RFC_4314)),
					],
				],
			], '0'],
		], [...JmapHttp::JMAP_MAIL, JmapHttp::JMAP_MAIL_SHARE]);
		if (!empty($response['methodResponses'][0][1]['notUpdated'][$mailboxId]))
		{
			throw new \Horde_Imap_Client_Exception('Mailbox/set shareWith failed: '.
				json_encode($response['methodResponses'][0][1]['notUpdated'][$mailboxId]));
		}
	}

	/**
	 * JMAP-native deleteACL() - clears Mailbox shareWith[principalId] instead of IMAP DELETEACL,
	 * for accounts whose session advertises mail:share. Throws otherwise - NOT a fall back to
	 * the classic IMAP implementation: Stalwart is JMAP-only, with no real IMAP connection ever
	 * behind it, so that fallback could only ever hang/timeout.
	 *
	 * @param mixed $mailbox a mailbox, string (UTF-8)
	 * @param string $identifier the identifier to delete - an email address (UTF-8), resolved
	 *  to a Principal id via jmapPrincipalId()
	 * @throws \Horde_Imap_Client_Exception mailbox not found, or on any JMAP error
	 */
	public function deleteACL($mailbox, $identifier)
	{
		if (!$this->mailShareSupported())
		{
			// see getACL()'s own comment - Stalwart has no real IMAP to fall back to, ever
			throw new \Horde_Imap_Client_Exception(
				'This account does not support mail sharing (mail:share capability not advertised)');
		}
		$client = $this->jmapClient();
		if (!($mailboxId = $client->getMailboxId((string)$mailbox)))
		{
			throw new \Horde_Imap_Client_Exception("Mailbox '$mailbox' not found");
		}
		if (!($principalId = $this->jmapPrincipalId($identifier)))
		{
			return;	// nothing to delete
		}
		if ((string)$principalId === (string)$client->accountId)
		{
			return;	// the owner's own entry can not be removed, Stalwart refuses it, see setACL()
		}
		$response = $client->jmapCall([
			['Mailbox/set', [
				'accountId' => $client->accountId,
				'update' => [
					$mailboxId => $this->ownerShareWithRemoval($client, $mailboxId) + [
						'shareWith/'.$principalId => null,
					],
				],
			], '0'],
		], [...JmapHttp::JMAP_MAIL, JmapHttp::JMAP_MAIL_SHARE]);
		if (!empty($response['methodResponses'][0][1]['notUpdated'][$mailboxId]))
		{
			throw new \Horde_Imap_Client_Exception('Mailbox/set shareWith removal failed: '.
				json_encode($response['methodResponses'][0][1]['notUpdated'][$mailboxId]));
		}
	}

	/**
	 * JMAP push subscription types to request
	 */
	const SUBSCRIBTION_TYPES = ['Email', 'Mailbox'];

	/**
	 * Enable push notifications for the current connection and given account_id
	 *
	 * @param ?int $account_id =null 0=everyone on the instance
	 * @param ?string $acc_id_folder current acc_id and folder, ::-delimited
	 * @return bool true on success, false on failure
	 */
	function enablePush(?int $account_id=null, ?string $acc_id_folder=null)
	{
		try {
			if (!$this->jmap) $this->jmap = $this->jmapClient();
			$client_id = $this->jmapClientId($this->acc_id, $account_id ?: $GLOBALS['egw_info']['user']['account_id'], true)['client_id'];
			$expires = new Api\DateTime('+2days', new \DateTimeZone('UTC'));
			if (!($subscriptions=array_values(array_filter($this->jmap->getPushSubscriptions()['list']??[],
				static function(array $pushSubscription) use ($client_id)
			{
				return $pushSubscription['deviceClientId'] === $client_id;
			}))))
			{
				$url = Api\Framework::getUrl(Api\Framework::link('/api/jmapPush.php', [
					'acc_id' => $this->acc_id,
					'account_id' => $account_id ?: $GLOBALS['egw_info']['user']['account_id'],
				]));
				$subscription_id = $this->jmap->createPushSubscription($client_id, $url, self::SUBSCRIBTION_TYPES, $expires, $this->jmap_sessionState)['id'];
			}
			else
			{
				// Self-heal duplicates: PushSubscription/set's "create" has no server-side dedup on
				// deviceClientId - two enablePush() calls racing each other (eg. two tabs loading the
				// mail app within the same second) can each find zero matching subscriptions above and
				// each create their own, leaving duplicates that each independently deliver every
				// future push event to this one client, multiplying client-side notifications (found
				// live, 2026-10-29: "3 notifications per received mail" reported on
				// pole.egroupware.org). Keep whichever has the furthest-out expiry (the most recently
				// created/renewed one) and destroy the rest on every call, not just the first time one
				// is spotted - self-heals duplicates that accumulated before this fix existed too, not
				// only preventing new ones.
				usort($subscriptions, static fn($a, $b) => $b['expires'] <=> $a['expires']);
				$keep = array_shift($subscriptions);
				if ($subscriptions)
				{
					error_log(__METHOD__."() found ".(count($subscriptions)+1)." duplicate PushSubscriptions for ".
						"deviceClientId=$client_id, destroying ".count($subscriptions)." and keeping id={$keep['id']}");
				}
				foreach ($subscriptions as $duplicate)
				{
					try
					{
						$this->jmap->destroyPushSubscription($duplicate['id'], $this->jmap_sessionState);
					}
					catch (\Exception $e)
					{
						_egw_log_exception($e);
					}
				}
				// check the subscription is about to expire --> renew/extend it
				if ((new Api\DateTime($keep['expires'])) < (new Api\DateTime('+1day')))
				{
					$this->jmap->updatePushSubscription($keep['id'], [
						'expires' => $expires->format(JmapHttp::DATETIME_UTC_FORMAT),
					]);
				}
			}

			// get states to calculate changes
			$this->jmap_states[$this->jmap_accountId] = $this->jmap->getStates(
				$this->current_folder = explode('::', $acc_id_folder)[1] ?? 'INBOX',
				$this->jmap_accountId
			);
			$this->persist_jmap_state();
		}
		catch (\Exception $e) {
			_egw_log_exception($e);
			return false;
		}
		return true;
	}

	/**
	 * Callback for push subscriptions (/api/jmapPush.php)
	 *
	 * We're currently emulating IMAP/Dovecot push events.
	 *
	 * @return void
	 * @throws Api\Exception
	 * @throws \JsonException
	 */
	public static function pushCallback()
	{
		$data = json_decode(file_get_contents('php://input'), true, 10, JSON_THROW_ON_ERROR);
		if (!($client_data = self::jmapClientId($_GET['acc_id'], $_GET['account_id'])))
		{
			// unknown client (its cache entry is gone): there is no session to verify and nothing to unsubscribe with, so tell
			// Stalwart the callback is gone (410), instead of an exception, which ended in an error page for a request without
			// session (and a fatal TypeError in Auth::check_password_change() without user) on every push of a dead subscription
			error_log(__METHOD__."() unknown push client for acc_id=".(int)$_GET['acc_id'].', account_id='.(int)$_GET['account_id'].', answering 410 Gone');
			http_response_code(410);
			return;
		}
		if (empty($client_data['sessionid']))
		{
			throw new Api\Exception('No sessionid!');
		}
		// validating the session but must NOT check the IP, as call is from Stalwart not client/browser!
		unset($GLOBALS['egw_info']['server']['sessions_checkip']);
		if (!$GLOBALS['egw']->session->verify($client_data['sessionid']))
		{
			// session that registered this push has since expired - unsubscribe instead of erroring on
			// every future retry (Stalwart otherwise keeps calling us until the subscription itself
			// expires); best-effort only, quietly log instead of throwing to avoid error-log noise
			try
			{
				$jmap = Mail\Account::read($client_data['acc_id'], $client_data['account_id'])->imapServer()->jmapClient();
				$subscription = current(array_filter($jmap->getPushSubscriptions()['list'] ?? [],
					static fn($s) => $s['deviceClientId'] === $client_data['client_id'])) ?: null;
				if ($subscription)
				{
					$jmap->destroyPushSubscription($subscription['id']);
				}
				error_log(__METHOD__."() sessionid expired for acc_id={$client_data['acc_id']}, account_id={$client_data['account_id']}".
					($subscription ? ', unsubscribed push' : ', no matching subscription found'));
			}
			catch (\Exception $e)
			{
				error_log(__METHOD__."() sessionid expired for acc_id={$client_data['acc_id']}, account_id={$client_data['account_id']}".
					', failed to unsubscribe push: '.$e->getMessage());
			}
			return;
		}
		// finish the request towards the mail server but continue processing it
		if (function_exists('fastcgi_finish_request'))
		{
			fastcgi_finish_request();
		}
		$mail_account = Mail\Account::read($client_data['acc_id'], $client_data['account_id']);
		// go through imapServer()->jmapClient() (not a plain "new JmapHttp(...)"), so accounts using
		// Imap\Stalwart authenticate with a cached Bearer token instead of checking the password again
		$stalwart = $mail_account->imapServer();
		$jmap = $stalwart->jmapClient();
		$old_states = Api\Cache::getSession(__CLASS__, 'states:'.$mail_account->acc_id);
		$sessionState = Api\Cache::getSession(__CLASS__, 'sessionState:'.$mail_account->acc_id);
		// default to INBOX: no session cache yet (eg. Stalwart's very first push for a session
		// that hasn't opened a folder), $mailbox is not nullable - found live 2026-10-29 as a
		// TypeError flooding the log after bulk-resubscribing push on a domain migration
		$currentFolder = Api\Cache::getSession(__CLASS__, 'currentFolder:'.$mail_account->acc_id) ?? 'INBOX';
		//error_log(__METHOD__."() client_data=".json_encode($client_data).", old_states=".json_encode($old_states).", current_folder='$currentFolder', data=".json_encode($data));
		switch($data['@type'])
		{
			case 'PushVerification':
				$jmap->updatePushSubscription($data['pushSubscriptionId'], [
					'verificationCode' => $data['verificationCode'],
				], $sessionState);
				break;
			case 'StateChange':
				// new mail: EmailDelivery, Email, Mailbox, Thread
				// flag change: Email, Mailbox
				// change is an object with possible attributes: EMail, EmailDelivery, Mailbox, Thread, ...
				$new_states = $old_states;
				$push_payload = [];
				// Stalwart can bundle changes for MULTIPLE accountIds into a single StateChange push -
				// eg. the subscriber's own account plus a mail:share-shared account like birgit's
				// "user/birgit" - so $changes/$push_payload/$push used to be overwritten on every
				// iteration of this loop, meaning only the LAST account in the map ever actually got
				// pushed to the client; every other account's changes were fetched (silently advancing
				// its diff baseline, so they'd never be retried either) but never turned into a push at
				// all. Found live 2026-11-05: shared-account folders never got push updates, or only
				// sometimes, depending on how Stalwart happened to bundle the StateChange.
				foreach($data['changed'] as $accountId => $states)
				{
					$changes = $jmap->getChanges($accountId, array_combine(array_keys($states), array_map(static function($state, $name) use($old_states, $accountId)
					{
						return $old_states[$accountId][$name] ?? null;
					}, $states, array_keys($states))), $currentFolder, $sessionState);
					//error_log(__METHOD__."() data=".json_encode($data)." --> changes=".json_encode($changes));
					// Advance our own diff baseline for the NEXT push, mirroring persist_jmap_state()
					// and the client-side processWsPushStates() twin (mail/js/jmap.ts), which already
					// does this unconditionally. Without this, every future push round re-diffs from
					// this SAME old baseline instead of moving forward, re-surfacing already-handled
					// changes again and again - once Email/changes's maxChanges=30 cap is hit, the
					// window gets stuck there until something else (eg. a page reload) resets it.
					// Found live 2026-10-30: a JMAP folder's unread badge stuck one behind the true
					// count until reload, and repeat client notifications for already-seen mail.
					foreach (['Mailbox' => 'mailbox-changes', 'Email' => 'email-changes'] as $name => $changesKey)
					{
						if (isset($states[$name], $changes[$changesKey]['newState']))
						{
							$new_states[$accountId][$name] = $changes[$changesKey]['newState'];
						}
					}
					// NOTE: was previously checking non-existent "email-deleted"/"mailbox-deleted" keys
					// (typo for "-destroyed", itself gone now - see getChanges()) - always vacuously
					// true, so this never actually short-circuited anything; fixed to check the real
					// "destroyed" id lists too, now that they can produce a push on their own.
					if (empty($changes['email-created']['list']) && empty($changes['email-updated']['list']) && empty($changes['email-changes']['destroyed']) &&
						empty($changes['mailbox-created']['list']) && empty($changes['mailbox-updated']['list']) && empty($changes['mailbox-changes']['destroyed']))
					{
						continue;  // no change for THIS account, or nothing we're interested in
					}
					unset($push);
					foreach($changes as $type => $change)
					{
						if (empty($change['list'])) continue;
						[$what, $type] = explode('-', $type);   // "mailbox-created", "email-updated", ...
						foreach($change['list'] ?? [] as $i => $item)
						{
							if ($what !== 'email' && $what !== 'mailbox')
							{
								continue;
							}
							$folderId = $what === 'email' ? key($item['mailboxIds']) : $item['id'];
							try
							{
								// only needed for acl.folder (badge/special-folder use, see below) - the
								// row id itself uses $folderId directly, see $id below. $accountId: this
								// folderId may belong to a mail:share-shared account, not the subscriber's
								// own default one (see Mailbox::folderId2path()'s own docblock)
								$folder = $jmap->folderId2path($folderId, $accountId);
							}
							catch (\Horde_Imap_Client_Exception $e)
							{
								// the mailbox behind this push item's mailboxId/folderId is not (or no longer)
								// a real, selectable IMAP mailbox (eg. a JMAP-only virtual mailbox like Outbox,
								// or a genuine delete/rename race) - skip just this item, not the whole batch
								error_log(__METHOD__."() skipping $what-$type change[list][$i]=".json_encode($item).
									", folderId=$folderId: ".$e->getMessage());
								continue;
							}
							// native JMAP row-id shape (mail_ui::generateJmapRowID()): account::acc_id::
							// folderId::emailId - NOT the classic account::acc_id::base64(folder)::uid shape
							// - this is what NextMatch's nm.refresh() looks the row up by, and Stalwart rows
							// are cached client-side under the native JMAP shape (see
							// mail-jmap-modernization.md's "Row-id scheme"; mirrors MailJmap.
							// buildWsPushPayload()'s client-side equivalent of this same code)
							$id = $client_data['account_id'].'::'.$client_data['acc_id'].'::'.$folderId;
							// check if we can combine with the last change into a single push
							if (!isset($push) || !str_starts_with($push['id'], $id))
							{
								if (isset($push))
								{
									$push_payload[] = $push;
								}
								$push = [
									'app' => 'mail',
									'id' => $id,
									'acl' => [
										'folder' => $folder,
									]
								];
							}
						if ($what === 'email')
						{
							$push['id'] = $id.'::'.$item['id'];
							switch ($type)
							{
								case 'created':
									$push['type'] = 'add';
									$push['acl']['event'] = 'MessageNew';
									$push['acl']['from'] = empty($item['from'][0]['name']) ? $item['from'][0]['email'] :
										$item['from'][0]['name'] . ' <' . $item['from'][0]['email'] . '>';
									$push['acl']['subject'] = $item['subject'];
									$push['acl']['snippet'] = trim($item['preview']);
									break;
								case 'updated':
									$push['type'] = 'update';
									// as we can't figure out the old flags, we send a new event "Flags" with the currently set flags
									$push['acl']['event'] = 'Flags';
									$push['acl']['flags'] = array_keys($item['keywords'] ?? []);
									// Email/changes has no per-folder scope (mailboxIds is just a property of
									// the one Email object) - a plain "delete" in the UI is a MOVE to Trash,
									// not an Email/destroy, so JMAP reports it as this very "updated" case, not
									// "destroyed" below. $folderId/$folder above already point at the email's
									// CURRENT (post-move) mailbox only - a view still showing the folder it was
									// moved OUT OF never gets anything for it at all otherwise (found live,
									// 2026-11-05: folder unseen-count push updated fine, but the row itself
									// never disappeared from the source folder's open view). Send every mailbox
									// this email currently belongs to, so MailApp.push() (mail/js/app.ts) can
									// drop any OTHER cached copy of this row via the same wildcard egw.data
									// search buildEmailDeletePush()/the "destroyed" case below already use.
									$push['acl']['mailboxIds'] = array_keys($item['mailboxIds'] ?? []);
									break;
							}
						}
						else    // mailbox
						{
							switch ($type)
							{
								case 'created':
									$push['type'] = 'add';
									break;
								case 'updated':
									$push['type'] = 'update';
									$push['acl']['unseen'] = $item['unreadEmails'];
									break;
							}
						}
						//error_log(__METHOD__."() $what-$type change[list][$i]=".json_encode($item).' --> push='.json_encode($push));
					}
				}
				if (isset($push))
				{
					$push_payload[] = $push;
				}
				// "destroyed" ids come straight from the *-changes responses above (see
				// Api\Mail\Jmap::getChanges()'s own comments for why there's no "*-destroyed"
				// Foo/get call to loop over instead). A destroyed email's folder can never be
				// resolved via JMAP after the fact - MailApp.push() (mail/js/app.ts) resolves it
				// client-side instead, via a wildcard egw.data search (email ids are unique per
				// account), matching MailJmap.buildEmailDeletePush()'s WS-push equivalent.
				foreach($changes['email-changes']['destroyed'] ?? [] as $emailId)
				{
					$push_payload[] = [
						'app' => 'mail',
						'id' => $client_data['account_id'].'::'.$client_data['acc_id'].'::*::'.$emailId,
						'type' => 'delete',
						'acl' => [],
					];
				}
				// A destroyed mailbox's path, unlike an email's, is at least *sometimes* still
				// resolvable here (no per-client egw.data cache to fall back on server-side) -
				// try, and skip (same as any other stale-folder race) if it no longer resolves.
				foreach($changes['mailbox-changes']['destroyed'] ?? [] as $folderId)
				{
					try
					{
						$folder = $jmap->folderId2path($folderId, $accountId);
					}
					catch (\Horde_Imap_Client_Exception $e)
					{
						continue;
					}
					$push_payload[] = [
						'app' => 'mail',
						'id' => $client_data['account_id'].'::'.$client_data['acc_id'].'::'.$folderId,
						'type' => 'delete',
						'acl' => ['folder' => $folder],
					];
				}
			}	// end foreach($data['changed'] as $accountId => $states)
			Api\Cache::setSession(__CLASS__, 'states:'.$mail_account->acc_id, $new_states);
			if ($push_payload)
			{
				$push = new Api\Json\Push($client_data['account_id']);
				$push->call('egw.push', $push_payload);
			}
			break;
			case 'EmailDelivery':   // extension is not supported
			default:
				error_log(__METHOD__.' Unknown push type: '.json_encode($data));
		}
	}

	/**
	 * Reimplemented to push UIDs of deleted mails, as we can't get their UIDs after they have been deleted :(
	 *
	 * This will only help if the same user is logged in on multiple devices.
	 *
	 * @param string $mailbox
	 * @param array $options values for keys "add", "remove", "ids", see parent class
	 * @return \Horde_Imap_Client_Ids
	 * @return \Horde_Imap_Client_Ids
	 * @throws \Horde_Imap_Client_Exception
	 * @throws \Horde_Imap_Client_Exception_NoSupportExtension
	 */
	public function store($mailbox, array $options = array())
	{
		if (isset($options['add']) && $options['add'] == ['\\Deleted'] && is_a($options['ids'], \Horde_Imap_Client_Ids::class) &&
			($uids = $options['ids']->ids))
		{
			$push = new Api\Json\Push($GLOBALS['egw_info']['user']['account_id']);
			$push->apply('egw.push', [[
				'app' => 'mail',
				'id'  => array_map(function($uid) use($mailbox)
					{
						return $GLOBALS['egw_info']['user']['account_id'].'::'.$this->acc_id.'::'.base64_encode($mailbox).'::'.$uid;
					}, $uids),
				'type' => 'delete',
				'acl'  => [
					'folder' => $mailbox,
				],
			]]);
		}
		return parent::store($mailbox, $options);
	}

	/**
	 * Reimplemented to push UIDs of moved mails, as we can't get their UIDs after they have been moved :(
	 *
	 * This will only help if the same user is logged in on multiple devices.
	 *
	 * @param string $source
	 * @param string $dest
	 * @param array $options values for keys "move", "ids", see parent class
	 * @return \Horde_Imap_Client_Ids
	 * @return \Horde_Imap_Client_Ids
	 * @throws \Horde_Imap_Client_Exception
	 * @throws \Horde_Imap_Client_Exception_NoSupportExtension
	 */
	public function copy($source, $dest, array $options = array())
	{
		if (!empty($options['move']) && is_a($options['ids'], \Horde_Imap_Client_Ids::class) &&
			($uids = $options['ids']->ids))
		{
			$push = new Api\Json\Push($GLOBALS['egw_info']['user']['account_id']);
			$push->apply('egw.push', [[
				'app' => 'mail',
				'id'  => array_map(function($uid) use($source)
				{
					return $GLOBALS['egw_info']['user']['account_id'].'::'.$this->acc_id.'::'.base64_encode($source).'::'.$uid;
				}, $uids),
				'type' => 'delete',
				'acl' => [
					'folder' => $source,
				]
			]]);
		}
		return parent::copy($source, $dest, $options);
	}

	/**
	 * Convert Stalwart/JMAP ID to IMAP UID
	 *
	 * Using Message-ID indexing of headers to be switched on in Stalwart v0.16: Settings > Search in WebUI
	 *
	 * @param string $emailId JMAP ID
	 * @param string $messageId Message-ID header, used only if NO Horde_Imap_Client_Search_Query->emailIds()
	 * @param string $folderId
	 * @param string|null &$folder =null folder name on return
	 * @return ?int null if not found, OR if the underlying raw IMAP search itself fails - eg. a
	 *  real IMAP-protocol account (rare, but possible for a JMAP-native account that ALSO has a
	 *  plain-IMAP address per acc_imap_type's own history) whose connection genuinely can't be
	 *  established - matching this method's own documented "not found" contract for callers like
	 *  splitRowID() rather than propagating a fatal "Error when communicating with the mail
	 *  server" (found live 2026-08-27, a JMAP(S)-only account's ajax_flagMessages() hitting this
	 *  via splitRowID()'s emailID-only row-id resolution)
	 */
	protected function emailId2uid(string $emailId, string $messageId, string $folderId, ?string &$folder=null)
	{
		$query = new \Horde_Imap_Client_Search_Query();
		if (method_exists($query, 'emailIds'))
		{
			$query->emailIds($emailId);
		}
		else
		{
			$query->headerText('Message-ID', $messageId);
		}
		try
		{
			foreach($this->search($folder=$this->jmapClient()->folderId2path($folderId), $query) as $uid)
			{
				return (int)(string)$uid ?: null;    // casting direct to (int) does NOT work / gives always 1!
			}
		}
		catch (\Horde_Imap_Client_Exception $e)
		{
			unset($e);
			return null;
		}
		return null;
	}

	/**
	 * Resolve a JMAP Email.id to a real IMAP UID, given the folder as a real IMAP path (not a
	 * JMAP mailbox id, unlike emailId2uid()) - used by Api\Mail's JMAP-native method overrides
	 * (see Mail.php's jmapResolveUid()) when their JMAP-native attempt bails to the classic
	 * implementation for a reason unrelated to the id itself (a sub-part request, a text/calendar
	 * part, a TNEF attachment, ...) - the classic body needs a real UID to do anything useful
	 * with, since Horde_Imap_Client_Ids silently treats a non-numeric id as an empty id set
	 * rather than erroring, which would otherwise make the "fallback" silently return wrong
	 * (empty) data instead of a real fallback result.
	 *
	 * @param string $emailId
	 * @param string $folderPath real IMAP folder path e.g. "INBOX/Sent"
	 * @return ?int real IMAP UID, or null if not found, OR if the underlying raw IMAP search
	 *  itself fails - see emailId2uid()'s own docblock for why that's caught here too
	 */
	public function emailId2uidByPath(string $emailId, string $folderPath) : ?int
	{
		$query = new \Horde_Imap_Client_Search_Query();
		if (!method_exists($query, 'emailIds'))
		{
			return null;	// no Message-ID fallback available here (no $messageId at this point)
		}
		$query->emailIds($emailId);
		try
		{
			foreach ($this->search($folderPath, $query) as $uid)
			{
				return (int)(string)$uid ?: null;
			}
		}
		catch (\Horde_Imap_Client_Exception $e)
		{
			unset($e);
			return null;
		}
		return null;
	}

	/**
	 * Resolve the folder+uid tail of a row-id (see Api\Mail::splitRowID(), the caller).
	 *
	 * A numeric $uid means this row was produced by this account's classic ajax_get_rows()
	 * fallback (still real IMAP UIDs, same as any other IMAP account) - handle it exactly like
	 * the base class. Otherwise $uid is one of Stalwart's own opaque JMAP Email ids, resolved
	 * via emailId2uid().
	 *
	 * Known limitation, not a regression (this row-id shape isn't resolvable at all today): a
	 * bare row-id carries no Message-ID header value, so this only succeeds when the IMAP
	 * backend supports the EMAILID search extension - without it, emailId2uid()'s Message-ID
	 * fallback searches for an empty header and (safely) returns null, same "not found" handling
	 * every splitRowID() caller already has for a missing/stale row.
	 *
	 * @param string $folder JMAP Mailbox id, or '' if not present in the row-id
	 * @param string $uid JMAP Email id (or numeric IMAP UID for classic-fallback rows), or '' if not present
	 * @return RowIdParts with values for keys "folder", "msgUID", "folderID", "emailID", "is_jmap" -
	 *  "folder" is resolved eagerly (see below for why that's cheap); "msgUID" is still only
	 *  actually resolved (real IMAP EMAILID search via emailId2uid()) the first time it's read -
	 *  callers content with the opaque JMAP id (the overwhelming majority, see below) should read
	 *  "emailID" instead and never pay for that search at all
	 */
	public function splitRowID(string $folder, string $uid) : Mail\RowIdParts
	{
		if ($uid === '' || is_numeric($uid))
		{
			return parent::splitRowID($folder, $uid);
		}
		// 'folder' resolves via a single cached JMAP Mailbox/get round-trip
		// (Jmap\Mailbox::folderId2path(), memoized per folderId for the whole request) - genuinely
		// cheap, unlike 'msgUID's real raw IMAP EMAILID search below, so it's given eagerly here
		// (RowIdParts::offsetGet() prefers this eager value, never invoking the lazy resolver for
		// it). Found live 2026-11-04 (Birgit, ticket #127361/#127441 follow-up): opening a meeting
		// invite and converting a mail to InfoLog both "take a long time, like running into a
		// timeout, before doing the right thing" - MessageActionHandler::flagMessages()'s
		// automatic mark-as-read-on-open and mail_integration::get_integrate_data() each read
		// 'folder' just to pass it along to an already-JMAP-native call (reopen()/jmapFlagMessages())
		// that never even uses it, forcing the search's full raw-IMAP-connection timeout against
		// what is actually a JMAPS(443) endpoint for nothing.
		//
		// $folder may carry Api\Mail::SHARED_ACCOUNTS_ROOT_ID's encoding for a mail:share-shared
		// mailbox (written client-side, MailJmap.decodeSharedMailboxId()'s own docblock,
		// mail/js/jmap.ts) - folderId2path() MUST get the real owning accountId then, or it
		// resolves nothing (empty path), not an error (Mailbox::folderId2path()'s own docblock,
		// found live 2026-11-05 for push updates; found again live 2026-11-25, Nordenham, for this
		// exact row-id path: an empty/wrong 'folder' here is what MessageActionHandler reads for
		// every flag/delete toast and folder-status update on a shared mailbox's row).
		$shared = Mail::decodeSharedMailboxId($folder);
		return new Mail\RowIdParts(
			// 'accountId' (ticket #129111, case 1): the real JMAP accountId owning this row, when
			// it came from a mail:share-shared mailbox - MessageDisplayHandler's S/MIME/TNEF/bare
			// resolvers (tryJmapNativeSpecialCase()/resolveSpecialCaseBody()) need this passed
			// through to emailGet()/downloadBlob(), which otherwise default to the VIEWER's own
			// account and simply find nothing there, same root cause splitRowID() itself already
			// had to fix for 'folder' above.
			['folderID' => $folder, 'emailID' => $uid, 'is_jmap' => true, 'accountId' => $shared['accountId'] ?? null,
				'folder' => $this->jmapClient()->folderId2path($shared['mailboxId'] ?? $folder, $shared['accountId'] ?? null)],
			function() use ($folder, $uid)
		{
			$realFolder = null;
			$realUid = $this->emailId2uid($uid, '', $folder, $realFolder);
			return [
				// live report 2026-09-29 (ralf, copying an NDN from the real-JMAP/Stalwart test
				// account): a genuine JMAP-only account (eg. Stalwart) has no real IMAP EMAILID
				// search capability at all, so emailId2uid() always returns null here - every
				// caller reading 'msgUID' (MessageActionHandler::copyMessages()/flagMessages()/
				// deleteMessages()/sendMDN()/saveMessage(), each passing it straight into an
				// Api\Mail method with its own jmapXxx() fast path expecting a real JMAP id) used
				// to silently receive null/'' instead - fall back to the JMAP Email.id itself
				// (already known, no search needed) rather than leaving callers with nothing
				// usable; a caller that genuinely needs a real numeric IMAP UID for a JMAP-only
				// account has no way to get one regardless, same as before this fallback existed.
				'msgUID' => $realUid !== null ? (string)$realUid : $uid,
			];
		});
	}

	/**
	 * Check if push is available / configured for given server
	 *
	 * @return bool
	 */
	function pushAvailable()
	{
		return true;
	}

	/**
	 * Last-resort net for every remaining (and future, not-yet-found) raw-IMAP fallthrough site -
	 * see [[project_jmap_imap_fallthrough_cleanup]] for the ~16 individual methods already fixed
	 * one at a time as each was found live; this catches the rest at their one shared root
	 * instead. acc_imap_port for a JMAP-classed account is the JMAP(S) endpoint, not a real IMAP
	 * port, so any not-yet-JMAP-native method that falls through to Horde's real socket connect
	 * always failed here before this existed ("Error when communicating with the mail server"),
	 * exactly like getDelimiter() did (live report 2026-11-09, via mail_acl::getSubfolders() -
	 * the recursive-ACL-grant long task's folder-enumeration step).
	 *
	 * Deliberately does NOT try to work out *which* caller triggered this - not reliably
	 * determinable from here - except for the one call this codebase makes on purpose:
	 * Stalwart::login()'s own real-password-login fallback (used only once the OAuth/JMAP token
	 * grant has already failed, eg. because MFA is required) sets $allowRawImapConnect=true
	 * around its parent::login() call specifically so this override never substitutes a guessed
	 * port for it - a login's outcome must only ever depend on the account's actual configured
	 * port/credentials, never a guess; silently "rescuing" a failed login could plausibly bypass
	 * whatever the real IMAP listener's own auth policy (eg. MFA) is meant to be protecting. A
	 * genuinely dual-protocol account (acc_imap_port already a real IMAP port) is untouched
	 * either way - the rescue below only ever fires when the configured port is NOT one.
	 *
	 * For every other (accidental) case: logs the occurrence - WITH a backtrace, so the actual
	 * caller can be found afterwards and given a real JMAP-native implementation, the same
	 * discoverability goal as the JMAP-FALLTHROUGH-GUARD tag on the sites already fixed that way
	 * - then retries once on the standard IMAPS port. If that ALSO fails (eg. this backend
	 * genuinely has no real IMAP listener at all), the resulting exception is NOT caught here -
	 * it propagates exactly as it would have without this override, just with the rescue
	 * attempt now visible in the log instead of only reaching us via a user bug report.
	 */
	protected function _connect()
	{
		$configuredPort = (int)$this->getParam('port');
		$rescuePort = $this->allowRawImapConnect ? null : self::rescuePortFor($configuredPort);

		if ($rescuePort === null)
		{
			parent::_connect();
			return;
		}

		self::logRescue(sprintf(
			"raw IMAP connect for acc_id=%s attempted on port %d (this account's JMAP(S) endpoint, ".
				"not a real IMAP port) - retrying on %d.\n%s",
			$this->acc_id, $configuredPort, $rescuePort, (new \Exception())->getTraceAsString()
		));
		$this->setParam('port', $rescuePort);
		try
		{
			parent::_connect();
		}
		finally
		{
			$this->setParam('port', $configuredPort);
		}
	}

	/**
	 * Pure decision logic for _connect()'s rescue above, split out so it's unit-testable without
	 * a real socket (_connect() itself calls into Horde's real connection code, not mockable from
	 * a plain PHPUnit test).
	 *
	 * @param int $configuredPort
	 * @return int|null the port to retry on instead, or null if $configuredPort already looks
	 *  like a real IMAP port and should be used as-is, unrescued
	 */
	public static function rescuePortFor(int $configuredPort) : ?int
	{
		return in_array($configuredPort, [143, self::RESCUE_IMAP_PORT], true) ? null : self::RESCUE_IMAP_PORT;
	}

	/**
	 * Log a JMAP-FALLTHROUGH-RESCUE occurrence to its own file, instead of the general PHP
	 * error-log - mixed in with everything else PHP/EGroupware logs there, these would be
	 * impractical to ever go through for the later triage that's the whole point of logging them
	 * (same files_dir-based convention as eg. Auth::log()'s auth.log, not a hardcoded path).
	 *
	 * @param string $message
	 */
	protected static function logRescue(string $message)
	{
		if (($fp = fopen($GLOBALS['egw_info']['server']['files_dir'].'/jmap-imap-fallback.log', 'a')))
		{
			fwrite($fp, date('Y-m-d H:i:s: ').'JMAP-FALLTHROUGH-RESCUE: '.$message."\n");
			fclose($fp);
		}
		else
		{
			error_log('JMAP-FALLTHROUGH-RESCUE: '.$message);
		}
	}

	/**
	 * JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]):
	 * JMAP has no IMAP CAPABILITY concept - without this override, any hasCapability() call
	 * falls through to Horde_Imap_Client_Socket's raw-socket capability query (Mail\Imap::
	 * hasCapability() calls examineMailbox()/capability(), neither overridden here), which hangs
	 * for the full connect timeout against a JMAP(S) endpoint instead of a real IMAP server -
	 * found live 2026-08-24 (mail_ui::index()/get_actions()/get_tree_actions() all query
	 * 'SUPPORTS_KEYWORDS' unconditionally, several times, none of them JMAP-aware).
	 *
	 * @param string $capability
	 * @return bool
	 */
	function hasCapability($capability)
	{
		switch ($capability)
		{
			// JMAP natively supports arbitrary keywords/flags, unlike classic IMAP which needs
			// this specific extension
			case 'SUPPORTS_KEYWORDS':
				return true;
		}
		return false;
	}

	/**
	 * JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]):
	 * without this override, getDelimiter() (Mail\Imap::getDelimiter()) calls $this->getNamespaces()
	 * directly - Horde_Imap_Client_Base's own raw NAMESPACE command, NOT the getNameSpaceArray()
	 * override just below (a different method, same underlying problem) - which tries real IMAP
	 * protocol against what's actually the JMAP(S) endpoint for a JMAP account - found live
	 * 2026-11-09 via mail_acl::getSubfolders() (the new recursive-ACL-grant long task's folder
	 * enumeration step), "Error when communicating with the mail server" / raw socket read failure
	 * during _initCapability(). Same hardcoded '/' every namespace type already uses in
	 * getNameSpaceArray() below - RFC 8621 has no IMAP-NAMESPACE-equivalent concept, so there's no
	 * real per-namespace delimiter to ask the server for.
	 *
	 * @param mixed $_type unused, kept for signature compatibility
	 * @return string
	 */
	function getDelimiter($_type=1)
	{
		return '/';
	}

	/**
	 * JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]):
	 * without this override, getNameSpaceArray() falls through to Horde_Imap_Client_Socket's raw
	 * NAMESPACE command (getNamespaces()/_getNamespaces()), which tries real IMAP protocol against
	 * what's actually the JMAP(S) endpoint for a JMAP account - found live 2026-09-08 via
	 * mail_ui::importMessage()'s folder-picker (Compose::ajax_searchFolder() -> Api\Mail::
	 * getFolderObjects() -> _getNameSpaces()), "Mail server closed the connection unexpectedly."
	 * RFC 8621 has no IMAP-NAMESPACE-equivalent concept at all, so there's no real NAMESPACE reply
	 * to synthesize 'others' from the usual way.
	 *
	 * 'others' is populated instead (2026-10-29, ticket #126691 follow-up, see
	 * doc/ai/projects/mail-jmap-shared-mailboxes.md) whenever $this->jmapClient()->sharedAccounts
	 * is non-empty - mailboxes someone else shared with us (RFC 9670 "JMAP for Sharing"), confirmed
	 * live to already appear there from existing Mailbox.shareWith ACL grants alone, no separate
	 * discovery/subscribe step needed. The raw prefix name deliberately stays the classic "user"
	 * (ralf, 2026-10-29: keep migrations simple) - mail/js/folderTree.ts's isNamespaceRootName()
	 * already matches that literally, and the UI already translates it to "Other users" for
	 * display, so nothing client-side needs to change to recognize it.
	 *
	 * @return array
	 */
	function getNameSpaceArray()
	{
		$result = [
			'personal' => [[
				'type' => 'personal',
				'name' => '',
				'prefix' => '',
				'prefix_present' => false,
				'delimiter' => '/',
			]],
		];
		if ($this->jmapClient()->sharedAccounts)
		{
			$result['others'] = [[
				'type' => 'others',
				'name' => 'user/',
				'prefix' => 'user',
				'prefix_present' => true,
				'delimiter' => '/',
			]];
		}
		return $result;
	}
}