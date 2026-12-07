<?php
/**
 * EGroupware Api: IMAP support using Horde_Imap_Client
 *
 * @link http://www.stylite.de
 * @package api
 * @subpackage mail
 * @author Ralf Becker <rb@stylite.de>
 * @author Stylite AG <info@stylite.de>
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @version $Id$
 */

namespace EGroupware\Api\Mail;

use EGroupware\Api;

use EGroupware\SwoolePush\Tokens;
use EGroupware\Api\Mail\Jmap\Imap as JmapImap;
use Horde_Imap_Client;
use Horde_Imap_Client_Socket;
use Horde_Imap_Client_Cache_Backend_Cache;
use Horde_Imap_Client_Mailbox_List;

/**
 * This class holds all information about the imap connection.
 * This is the base class for all other imap classes.
 *
 * @property-read integer $ImapServerId acc_id of mail account (alias for acc_id)
 * @property-read boolean $enableSieve sieve enabled (alias for acc_sieve_enabled)
 * @property-read int $acc_id id
 * @property-read string $acc_name description / display name
 * @property-read string $acc_imap_host imap hostname
 * @property-read int $acc_imap_ssl 0=none, 1=starttls, 2=tls, 3=ssl, &8=validate certificate
 * @property-read int $acc_imap_port imap port, default 143 or for ssl 993
 * @property-read string $acc_imap_username
 * @property-read string $acc_imap_password
 * @property-read boolean $acc_sieve_enabled sieve enabled
 * @property-read string $acc_sieve_host possible sieve hostname, default imap_host
 * @property-read int $acc_sieve_ssl 0=none, 1=starttls, 2=tls, 3=ssl, &8=validate certificate
 * @property-read int $acc_sieve_port sieve port, default 4190, old non-ssl port 2000 or ssl 5190
 * @property-read string $acc_folder_sent sent folder
 * @property-read string $acc_folder_trash trash folder
 * @property-read string $acc_folder_draft draft folder
 * @property-read string $acc_folder_template template folder
 * @property-read string $acc_folder_junk junk/spam folder
 * @property-read string $acc_imap_type imap class to use, default Imap
 * @property-read string $acc_imap_logintype how to construct login-name standard, vmailmgr, admin, uidNumber, domain/username
 * @property-read string $acc_domain domain name
 * @property-read boolean $acc_imap_administration enable administration
 * @property-read string $acc_imap_admin_username
 * @property-read string $acc_imap_admin_password
 * @property-read string $acc_oauth_username
 * @property-read string $acc_oauth_access_token
 * @property-read boolean $acc_further_identities are non-admin users allowed to create further identities
 * @property-read boolean $acc_user_editable are non-admin users allowed to edit this account, if it is for them
 * @property-read array $params parameters passed to constructor (all above as array)
 * @property-read boolean|int|string $isAdminConnection admin connection if true or account_id or imap username
 *
 * Proxies Sieve calls to Mail\Sieve\Logic trait (used by Mail\Sieve\ManageSieve or Mail\Sieve\Jmap)
 * to allow IMAP plugins to also manage Sieve connection.
 *
 * @method installScript
 * @method getScript
 * @method setEmailNotification
 * @method getEmailNotification
 * @method setRules
 * @method getRules
 * @method retrieveRules
 * @method getVacation
 * @method setVacation
 * @method getExtensions
 * @method hasExtension
 */
class Imap extends Horde_Imap_Client_Socket implements Imap\PushIface
{
	/**
	 * Default parameters for Horde_Imap_Client constructor
	 *
	 * @var array
	 */
	static public $default_params = array(
		//'debug' => '/var/lib/egroupware/imap.log', // uncomment to log communication with IMAP server
		//'debug_literal' => true,    // uncomment to log mail contents returned by IMAP server
		'cache' => true,              // default caching via Cache / Api\Cache
	);

	/**
	 * Label shown in EMailAdmin
	 */
	const DESCRIPTION = 'standard IMAP server';

	/**
	 * Capabilities of this class (pipe-separated): default, sieve, admin, logintypeemail
	 */
	const CAPABILITIES = 'default|sieve';

	/**
	 * does the server with the serverID support keywords
	 * this information is filled/provided by examineMailbox
	 *
	 * init_static references this to a session-variable, so it persists
	 *
	 * @var array of boolean for each known serverID
	 */
	static $supports_keywords;

	/**
	 * is the mbstring extension available
	 *
	 * @var boolean
	 */
	protected $mbAvailable;

	/**
	 * Login type: 'uid', 'vmailmgr', 'uidNumber', 'email', 'domain/username'
	 *
	 * @var string
	 */
	protected $imapLoginType;

	/**
	 * a debug switch
	 */
	public $debug = false;

	/**
	 * Sieve available
	 *
	 * @var boolean
	 */
	protected $enableSieve = false;

	/**
	 * @var string|null
	 */
	protected $loginType;

	/**
	 * Connection is an admin connection
	 *
	 * @var boolean|int|string $isAdminConnection admin connection if true or account_id or imap username
	 */
	protected $isAdminConnection = false;

	/**
	 * Domain name
	 *
	 * @var string
	 */
	protected $domainName;

	/**
	 * Parameters passed to constructor from Account
	 *
	 * @var array
	 */
	protected $params = array();

	/**
	 * Construtor
	 *
	 * @param array $params
	 * @param bool|int|string $_adminConnection create admin connection if true or account_id or imap username
	 * @param int $_timeout =null timeout in secs, if none given fmail pref or default of 20 is used
	 * @return void
	 */
	function __construct(array $params, $_adminConnection=false, $_timeout=null)
	{
		if (function_exists('mb_convert_encoding'))
		{
			$this->mbAvailable = true;
		}
		$this->params = $params;
		$this->isAdminConnection = $_adminConnection;
		$this->enableSieve = (bool)$this->params['acc_sieve_enabled'];
		$this->loginType = $this->params['acc_imap_logintype'] ?? null;
		$this->domainName = $this->params['acc_domain'] ?? null;

		if (is_null($_timeout)) $_timeout = $this->params['acc_imap_timeout']??self::getTimeOut ();

		// Horde use locale for translation of error messages
		// need to set LC_CTYPE for charachter classification (eg. Umlauts)
		Api\Preferences::setlocale(LC_CTYPE);
		Api\Preferences::setlocale(LC_MESSAGES);

		// some plugins need extra measures to switch to an admin connection (eg. Dovecot constructs a special admin user name)
		$username = $_adminConnection;
		if (!is_bool($username) && is_numeric($username))
		{
			$username = $this->getMailBoxUserName($username);
		}
		if ($_adminConnection) $this->adminConnection($username);
		$parent_params = array(
			'username' => $this->params[$_adminConnection ? 'acc_imap_admin_username' : 'acc_imap_username'],
			'password' => $this->params[$_adminConnection ? 'acc_imap_admin_password' : 'acc_imap_password'],
			'hostspec' => $this->params['acc_imap_host'],
			'port' => $this->params['acc_imap_port'],
			'secure' => Account::ssl2secure($this->params['acc_imap_ssl']),
			// (int) cast: sslContext()'s $ssl param is int-typed - acc_imap_ssl can legitimately
			// be the literal string 'no' (the "no encryption" sentinel), which throws a TypeError
			// at this call boundary otherwise (found live 2026-09-03 for the acc_smtp_ssl
			// equivalent in Mail\Account::smtpServer()/smtpTransport(), same root cause)
			'context' => Account::sslContext((int)$this->params['acc_imap_ssl']),
			'timeout' => $_timeout,
		)+self::$default_params;

		// if we have an OAuth access-token for the user, pass it to the imap-client
		if (!$_adminConnection && !empty($this->params['acc_oauth_access_token']) && $parent_params['username'] === $this->params['acc_oauth_username'])
		{
			$parent_params['xoauth2_token'] = new \Horde_Imap_Client_Password_Xoauth2($parent_params['username'], $this->acc_oauth_access_token);
		}

		if ($parent_params['cache'] === true)
		{
			$parent_params['cache'] = array(
				'backend' => new Horde_Imap_Client_Cache_Backend_Cache(array(
					'cacheob' => new Cache(),
				)),
			);
			$config = Api\Config::read('mail');
			// fix for Dovecot private seen flags: we must NOT allow Horde to cache flags (otherwise Seen does NOT change!)
			if (!empty($config['disable_caching']))
			{
				$parent_params['cache']['fields'] = [
					'envelope'  => Horde_Imap_Client::FETCH_ENVELOPE,
					'flags'     => Horde_Imap_Client::FETCH_FLAGS,
					'headers'   => Horde_Imap_Client::FETCH_HEADERS,
					'imapdate'  => Horde_Imap_Client::FETCH_IMAPDATE,
					'size'      => Horde_Imap_Client::FETCH_SIZE,
					'structure' => Horde_Imap_Client::FETCH_STRUCTURE
				];
				foreach((array)$config['disable_caching'] as $disable)
				{
					unset($parent_params['cache']['fields'][$disable]);
				}
			}
		}
		// uncomment to enable imap log for a single user
		//if ($GLOBALS['egw_info']['user']['account_lid'] === 'username') $parent_params['debug'] = '/var/lib/egroupware/'.$_SERVER['HTTP_HOST'].'/imap.log';

		// switch to allow to disable some capabilites known to be troublesome
		switch (strtolower(trim($this->params['acc_imap_host'])))
		{
			case 'imap.yandex.ru':
			case 'imap.yandex.com':
				// imap.yandex.com - reports BINARY (server side decoding) but does not decode but
				// returns undecoded bodyParts AND reports an encoding for the returned part.
				// expected behavior would be: if server side decoding succeeds , horde should
				// either report 7bit or 8bit when calling getBodyPartDecode. if it fails or BINARY
				// is not supported NULL is expected on getBodyPartDecode
				// yandex.com does not succeed in decoding but getBodyPartDecode is reported as 7bit/8bit
				// as we have no way to tell this apart we ignore BINARY this affects
				// Horde_Imap_Client_Fetch_Query::bodyPart for its fetch parameter decode=true is ignored
				// (other functionality depending on BINARY is, of cause, affected too)
				$parent_params['capability_ignore']= array_merge((array)$parent_params['capability_ignore'],array('BINARY'));
				break;
		}
		parent::__construct($parent_params);
	}

	/**
	 * Ensure we use an admin connection
	 *
	 * Plugins can overwrite it to eg. construct a special admin user name
	 *
	 * @param string $_username =true create an admin connection for given user or $this->acc_imap_username
	 */
	function adminConnection($_username=true)
	{
		if ($this->isAdminConnection !== $_username)
		{
			$this->logout();

			$this->__construct($this->params, $_username);
			$this->acc_imap_username = $_username;
		}
	}

	/**
	 * Check admin credentials and connection (if supported)
	 *
	 * @param string $_username =null create an admin connection for given user or $this->acc_imap_username
	 * @throws \Horde_IMAP_Client_Exception
	 */
	public function checkAdminConnection($_username=true)
	{
		if ($this->acc_imap_administration)
		{
			$this->adminConnection($_username);
			$this->login();
		}
	}

	/**
	 * Methods to run on successful login
	 *
	 * @var array
	 */
	protected $run_on_login=array();

	/**
	 * Run given function on successful login
	 *
	 * @param callable $func
	 * @param array $params =array()
	 */
	public function runOnLogin($func, array $params=array())
	{
		$this->run_on_login[] = array($func, $params);
	}

	/**
	 * Login to the IMAP server.
	 *
	 * @throws \Horde_Imap_Client_Exception
	 */
	public function login()
	{
		parent::login();

		// one-time silent certificate-verification upgrade for an account still in
		// VERIFY_UNDECIDED state (see Account::resolveVerification()'s docblock) - a cheap
		// no-op once decided, so this runs on every real login without extra cost afterward.
		// is_numeric() guard: synthetic non-DB accounts (eg. tracker_mailhandler's
		// 'tracker_'.$queue pseudo acc_id) have nothing to persist against, so skip them.
		if ($this->acc_id && is_numeric($this->acc_id) &&
			(((int)$this->acc_imap_ssl & Account::VERIFY_MASK) === Account::VERIFY_UNDECIDED))
		{
			$this->params['acc_imap_ssl'] = Account::resolveVerification((int)$this->acc_id, 'acc_imap_ssl',
				(int)$this->acc_imap_ssl, $this->acc_imap_host, (int)$this->acc_imap_port,
				Account::ssl2secure($this->acc_imap_ssl), "a1 STARTTLS\r\n");
		}

		foreach($this->run_on_login as $key => $data)
		{
			call_user_func_array($data[0], $data[1]);

			unset($this->run_on_login[$key]);
		}
	}

	/**
	 * Allow read access to former public attributes
	 *
	 * @param string $name
	 * @return mixed null for an unknown attribute
	 */
	public function __get($name)
	{
		switch($name)
		{
			case 'acc_imap_administration':
				return !empty($this->params['acc_imap_admin_username']);

			case 'acc_id':	// to not get an exception, if account is not yet stored, just return null
			case 'ImapServerId':
				return $this->params['acc_id'];

			case 'enableSieve':
				return (bool)$this->params['acc_sieve_enabled'];

			default:
				// allow readonly access to all class attributes
				if (isset($this->$name))
				{
					return $this->$name;
				}
				if (array_key_exists($name,$this->params))
				{
					return $this->params[$name];
				}
				if ($this->getParam($name))
				{
					return $this->getParam($name);
				}
				// calling Horde_Imap_Client's __get() method available since 2.24.1
				return parent::__get($name);
		}
	}

	/**
	 * opens a connection to a imap server
	 *
	 * @param bool $_adminConnection create admin connection if true
	 * @param int $_timeout =null timeout in secs, if none given fmail pref or default of 20 is used
	 * @deprecated allready called by constructor automatic, parameters must be passed to constructor!
	 * @throws Api\Exception\WrongParameter
	 */
	function openConnection($_adminConnection=false, $_timeout=null)
	{
		unset($_timeout);	// not used
		if ($_adminConnection !== $this->params['adminConnection'])
		{
			throw new Api\Exception\WrongParameter('need to set parameters on calling Account->imapServer()!');
		}
	}

	/**
	 * getTimeOut
	 *
	 * @param string _use decide if the use is for IMAP or SIEVE, by now only the default differs
	 * @return int - timeout (either set or default 20/10)
	 */
	static function getTimeOut($_use='IMAP')
	{
		return $_use == 'SIEVE' ? 10 : 20; // this is the default value
	}

	/**
	 * Return description for EMailAdmin
	 *
	 * @return string
	 */
	public static function description()
	{
		return static::DESCRIPTION;
	}

	/**
	 * adds a account on the imap server
	 *
	 * @param array $_hookValues
	 * @return bool true on success, false on failure
	 */
	function addAccount($_hookValues)
	{
		unset($_hookValues);	// not used
		return true;
	}

	/**
	 * updates a account on the imap server
	 *
	 * @param array $_hookValues
	 * @return bool true on success, false on failure
	 */
	function updateAccount($_hookValues)
	{
		unset($_hookValues);	// not used
		return true;
	}

	/**
	 * deletes a account on the imap server
	 *
	 * @param array $_hookValues
	 * @return bool true on success, false on failure
	 */
	function deleteAccount($_hookValues)
	{
		unset($_hookValues);	// not used
		return true;
	}

	function disconnect()
	{

	}

	/**
	 * converts a foldername from current system charset to UTF7
	 *
	 * @param string $_folderName
	 * @return string the encoded foldername
	 */
	function encodeFolderName($_folderName)
	{
		if($this->mbAvailable) {
			return mb_convert_encoding($_folderName, "UTF7-IMAP", Api\Translation::charset());
		}

		// if not
		// we can encode only from ISO 8859-1
		return function_exists('imap_utf7_encode') ? imap_utf7_encode($_folderName) : $_folderName;
	}

	/**
	 * getMailbox
	 *
	 * @param string $mailbox
	 * @return mixed mailbox object/string (string if not found by listMailboxes but existing)
	 */
	function getMailbox($mailbox)
	{
		$mailboxes = $this->listMailboxes($mailbox,Horde_Imap_Client::MBOX_ALL);
		if (empty($mailboxes)) $mailboxes = $this->listMailboxes($mailbox,Horde_Imap_Client::MBOX_UNSUBSCRIBED);
		//error_log(__METHOD__.__LINE__.'->'.$mailbox.'/'.array2string($mailboxes));
		$mboxes = new Horde_Imap_Client_Mailbox_List($mailboxes);
		//_debug_array($mboxes->count());
		foreach ($mboxes->getIterator() as $k =>$box)
		{
			//error_log(__METHOD__.__LINE__.'->'.$k);
			if ($k!='user' && $k != '' && $k==$mailbox) return $box['mailbox']; //_debug_array(array($k => $client->status($k)));
		}
		// DIAGNOSTIC-LOGGING (ticket #124401): no exact-name match found above - falling through to
		// mailboxExist()'s own open-attempt probe, whose real failure reason is otherwise silently
		// discarded (see that method's own DIAGNOSTIC-LOGGING comment). Log here too so a `false`
		// return (mailbox genuinely not found/openable) is visible even without correlating both
		// methods' log lines.
		if (!($exists = $this->mailboxExist($mailbox)))
		{
			error_log(__METHOD__.' ('.__LINE__.') '.'no exact listMailboxes() match AND mailboxExist() '.
				'is false for mailbox='.array2string($mailbox).' on ImapServerId='.array2string($this->ImapServerId ?? null).
				' - returning false (caller may then pass this false straight into openMailbox(), '.
				'which coerces it to an empty-string mailbox)');
		}
		return ($exists ? $mailbox : false);
	}

	/**
	 * mailboxExists
	 *
	 * @param string $mailbox
	 * @return boolean
	 */
	function mailboxExist($mailbox)
	{
		try
		{
			//error_log(__METHOD__.__LINE__.':'.$mailbox);
			$currentMailbox = $this->currentMailbox();
		}
		catch(\Exception $e)
		{
			//error_log(__METHOD__.__LINE__.' failed detecting currentMailbox:'.$currentMailbox.':'.$e->getMessage());
			$currentMailbox=null;
			unset($e);
		}
		try
		{
			//error_log(__METHOD__.__LINE__.':'.$mailbox);
			$this->openMailbox($mailbox);
			$returnvalue=true;
		}
		catch(\Exception $e)
		{
			// DIAGNOSTIC-LOGGING (ticket #124401): this openMailbox() probe's real exception used to
			// be silently discarded here - the only trace of a real failure (auth, permissions, a
			// genuinely non-existent folder, a transient server issue, ...) was this method quietly
			// returning false, which callers like getMailbox() then also treat as "false", eventually
			// reaching Api\Mail::moveMessages()'s cross-account branch as an opaque, generic
			// "Could not open mailbox \"\"." (the SECOND, unrelated openMailbox(false) call that
			// follows). Logging the real exception here is the only way to see what actually went
			// wrong on the customer's own external IMAP server.
			error_log(__METHOD__.' ('.__LINE__.') '.'openMailbox('.array2string($mailbox).') failed on '.
				'ImapServerId='.array2string($this->ImapServerId ?? null).': '.get_class($e).': '.$e->getMessage());
			unset($e);
			$returnvalue=false;
		}
		if (!empty($currentMailbox) && $currentMailbox['mailbox'] != $mailbox)
		{
			try
			{
				//error_log(__METHOD__.__LINE__.':'.$currentMailbox .'<->'.$mailbox);
				$this->openMailbox($currentMailbox['mailbox']);
			}
			catch(\Exception $e)
			{
				//error_log(__METHOD__.__LINE__.' failed reopening:'.$currentMailbox.':'.$e->getMessage());
				unset($e);
			}
		}
		return $returnvalue;
	}

	/**
	 * Translate an EGroupware-canonical "/"-joined folder path to this connection's real IMAP
	 * mailbox name (JMAP-CANONICAL-PATH-FIX, see doc/ai memory project_mail_canonical_path_delimiter_fix):
	 * every folder id / row-id folder-segment handed to the client (Mail\Jmap\Imap::canonicalPath(),
	 * used for both real-JMAP and classic/shim-backed accounts alike) always uses "/" regardless of
	 * this account's real IMAP hierarchy delimiter (which can be "." or something else entirely -
	 * confirmed live via ticket #124401, a customer whose external IMAP server uses "."). Existing
	 * callers throughout Api\Mail/mail_ui pass such a canonical path straight into a raw IMAP call
	 * (openMailbox() etc.) with no translation, which fails outright for any non-"/"-delimited
	 * server. Translating here, once, at the connection-object level, fixes every current and
	 * future caller transparently, without touching any of them.
	 *
	 * Idempotent/safe to call on an already-real name: Jmap\Imap::hordeMailbox()'s own
	 * str_replace('/', $delimiter, $path) is a no-op whenever $delimiter is '/' or $path contains no
	 * '/' at all - so this never needs to distinguish "already real" from "still canonical" callers.
	 *
	 * @param mixed $mailbox string, array of strings, or anything else (Horde_Imap_Client_Mailbox
	 *  object, null, '*' wildcard, ...) - non-strings and empty strings pass through unchanged
	 * @return mixed same shape as $mailbox
	 */
	private function realMailboxName($mailbox)
	{
		if (is_array($mailbox))
		{
			return array_map([$this, 'realMailboxName'], $mailbox);
		}
		if (!is_string($mailbox) || $mailbox === '')
		{
			return $mailbox;
		}
		return JmapImap::hordeMailbox($this, $mailbox);
	}

	/**
	 * @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName()
	 *
	 * A shared/other-user's bare owner directory ("user/<name>", or Stalwart-IMAP's own
	 * "user/<name>@<domain>") is often \Noselect-only on the real server - a pure navigation
	 * container, that owner's real Inbox being the separate "<owner>/INBOX" mailbox one level
	 * further down (JmapShim::isBareSharedOwnerPath()'s own docblock) - but NOT every server
	 * follows that convention (this install's own classic Dovecot shared-namespace setup exposes
	 * the bare owner path itself as directly selectable, equal to that user's own Inbox already).
	 * Found live 2026-12-07 (ralf, a Stalwart-via-IMAP account), via TWO independent call chains
	 * hitting the exact same NONEXISTENT - the folder tree's own Email/query (clicking that
	 * account's bare row) AND, separately, AttachmentHandler::resolveAttachmentsBlock() ->
	 * Api\Mail::getMessageAttachments() -> getStructure() -> fetch() - confirming this needs to
	 * live HERE, the one choke point every classic-path caller (search/fetch/store/...) already
	 * funnels through, not duplicated per call site. Reactive only: this never rewrites $mailbox
	 * pre-emptively, only retries once after an actual NONEXISTENT from THIS specific server - so
	 * a server whose bare owner path genuinely IS that user's own Inbox never even reaches the
	 * catch block, let alone the retry.
	 */
	public function openMailbox($mailbox, $mode = Horde_Imap_Client::OPEN_AUTO)
	{
		try
		{
			return $this->parentOpenMailbox($this->realMailboxName($mailbox), $mode);
		}
		catch (\Horde_Imap_Client_Exception_ServerResponse $e)
		{
			if ($e->getCode() !== \Horde_Imap_Client_Exception::NONEXISTENT || !is_string($mailbox))
			{
				throw $e;
			}
			$canonical = JmapImap::canonicalPath($this, $mailbox);
			if (!JmapImap::isBareSharedOwnerPath($this, $canonical))
			{
				throw $e;
			}
			return $this->parentOpenMailbox($this->realMailboxName($canonical.'/INBOX'), $mode);
		}
	}

	/**
	 * Thin wrapper around parent::openMailbox(), extracted purely so openMailbox()'s own
	 * NONEXISTENT-retry logic above can be unit-tested without a real IMAP connection (PHPUnit
	 * can mock this method while leaving openMailbox() itself real - same pattern
	 * ImapListSubscribedMailboxesCyrusWorkaroundTest uses for listMailboxes()/getMailboxes()).
	 */
	protected function parentOpenMailbox($mailbox, $mode)
	{
		return parent::openMailbox($mailbox, $mode);
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName() */
	public function listMailboxes($pattern, $mode = Horde_Imap_Client::MBOX_ALL, array $options = array())
	{
		return parent::listMailboxes($this->realMailboxName($pattern), $mode, $options);
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName() */
	public function fetch($mailbox, $query, array $options = array())
	{
		return parent::fetch($this->realMailboxName($mailbox), $query, $options);
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName() */
	public function append($mailbox, $data, array $options = array())
	{
		return parent::append($this->realMailboxName($mailbox), $data, $options);
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName() */
	public function copy($source, $dest, array $options = array())
	{
		return parent::copy($this->realMailboxName($source), $this->realMailboxName($dest), $options);
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName() */
	public function expunge($mailbox, array $options = array())
	{
		return parent::expunge($this->realMailboxName($mailbox), $options);
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName() */
	public function status($mailbox, $flags = Horde_Imap_Client::STATUS_ALL, array $opts = array())
	{
		return parent::status($this->realMailboxName($mailbox), $flags, $opts);
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName() */
	public function store($mailbox, array $options = array())
	{
		return parent::store($this->realMailboxName($mailbox), $options);
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName() */
	public function deleteMailbox($mailbox)
	{
		return parent::deleteMailbox($this->realMailboxName($mailbox));
	}

	/**
	 * Re-implements Horde's own DELETE-fails-so-expunge-and-retry recovery (Horde_Imap_Client_
	 * Socket::_deleteMailbox(), vendor/egroupware/imap-client/lib/Horde/Imap/Client/Socket.php)
	 * ONLY to stop it discarding the original, more informative DELETE failure when that recovery
	 * attempt ALSO fails - Horde's own version throws the recovery attempt's exception in that
	 * case (typically the opaque "Could not open mailbox ..." from its own openMailbox() call
	 * inside expunge()), completely hiding why the server refused the DELETE in the first place.
	 * Found live via ticket #126321: a real customer's DELETE was refused by the server for a
	 * reason specific to that mailbox (confirmed independently via doveadm - a duplicate mailbox
	 * on their own install), and the only error ever surfaced was the unhelpful "Could not open
	 * mailbox", a dead end for diagnosing the actual cause.
	 */
	protected function _deleteMailbox(\Horde_Imap_Client_Mailbox $mailbox)
	{
		if ($mailbox->equals($this->_selected))
		{
			$this->close();
		}
		$cmd = $this->_command('DELETE')->add($this->_getMboxFormatOb($mailbox));
		try
		{
			$this->_sendCmd($cmd);
		}
		catch (\Horde_Imap_Client_Exception $original)
		{
			try
			{
				$this->expunge($mailbox, ['delete' => true]);
				$this->_sendCmd($cmd);
			}
			catch (\Horde_Imap_Client_Exception $e)
			{
				throw $original;
			}
		}
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName() */
	public function createMailbox($mailbox, array $opts = array())
	{
		return parent::createMailbox($this->realMailboxName($mailbox), $opts);
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName() */
	public function renameMailbox($old, $new)
	{
		return parent::renameMailbox($this->realMailboxName($old), $this->realMailboxName($new));
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName() */
	public function search($mailbox, $query = null, array $options = array())
	{
		return parent::search($this->realMailboxName($mailbox), $query, $options);
	}

	/**
	 * @inheritdoc JMAP-CANONICAL-PATH-FIX, see realMailboxName() - found live (a real customer,
	 * 2026-10-09, help.egroupware.org): unlike openMailbox()/fetch()/etc. above, the ACL methods
	 * were never given this same translation when the fix was first added, so mail_acl's own
	 * getACL()/setACL()/deleteACL() calls (mail/inc/class.mail_acl.inc.php) sent the canonical
	 * "/"-path straight to Horde's raw GETACL/SETACL/DELETEACL commands, failing outright against
	 * any non-"/"-delimited server ("Die Zugriffsrechte konnten auf dem IMAP Server nicht gelesen
	 * werden!" / PHP error "mail_acl::getACL Could not get ACL rights ... IMAP error reported by
	 * server") - the exact same bug class ticket #124401 already fixed for every other mailbox-
	 * addressing method, just missed for this one family.
	 */
	public function getACL($mailbox)
	{
		return parent::getACL($this->realMailboxName($mailbox));
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see getACL()'s own comment above */
	public function setACL($mailbox, $identifier, $options)
	{
		return parent::setACL($this->realMailboxName($mailbox), $identifier, $options);
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see getACL()'s own comment above */
	public function deleteACL($mailbox, $identifier)
	{
		return parent::deleteACL($this->realMailboxName($mailbox), $identifier);
	}

	/** @inheritdoc JMAP-CANONICAL-PATH-FIX, see getACL()'s own comment above */
	public function getMyACLRights($mailbox)
	{
		return parent::getMyACLRights($this->realMailboxName($mailbox));
	}

	/**
	 * getSpecialUseFolders
	 *
	 * @return ?string current mailbox, or if none check on INBOX, and return upon existance
	 */
	function getCurrentMailbox()
	{
		try
		{
			$mailbox = $this->currentMailbox();
		}
		catch(\Exception $e)
		{
			error_log(__METHOD__.' ('.__LINE__.') failed fetching currentMailbox:'.$e->getMessage());
			//throw new egw_exception(__METHOD__.' ('.__LINE__.") failed to ".__METHOD__." :".$e->getMessage());
			unset($e);
		}
		if (!empty($mailbox)) return $mailbox['mailbox'];
		if (empty($mailbox) && $this->mailboxExist('INBOX')) return 'INBOX';
		return null;
	}

	/**
	 * getSpecialUseFolders
	 *
	 * @return array with special use folders
	 */
	function getSpecialUseFolders()
	{
		$mailboxes = $this->getMailboxes('',0,true);
		$suF = array();
		foreach ($mailboxes as $box)
		{
			if ($box['MAILBOX']!='user' && $box['MAILBOX'] != '')
			{
				//error_log(__METHOD__.__LINE__.$k.'->'.array2string($box));
				if (isset($box['ATTRIBUTES'])&&!empty($box['ATTRIBUTES'])&&
					stripos(strtolower(array2string($box['ATTRIBUTES'])),'\noselect')=== false&&
					stripos(strtolower(array2string($box['ATTRIBUTES'])),'\nonexistent')=== false)
				{
					$suF[$box['MAILBOX']] = $box;
				}
			}
		}
		return $suF;
	}

	/**
	 * getMailboxCounters
	 *
	 * @param array|string $mailbox
	 * @param bool $getModSeq true: query highestmodseq (returned in uppercase!)
	 * @return array|false with counters
	 */
	function getMailboxCounters($mailbox, bool $getModSeq=false)
	{
		try
		{
			$status = $this->status($mailbox, Horde_Imap_Client::STATUS_ALL | ($getModSeq ? Horde_Imap_Client::STATUS_HIGHESTMODSEQ : 0));
			foreach ($status as $key => $v)
			{
				$_status[strtoupper($key)]=$v;
			}
			return $_status;
		}
		catch (\Exception $e)
		{
			unset($e);
			return false;
		}
	}

	/**
	 * Attribute returned for Horde_Imap_Client::MBOX_ALL_SUBSCRIBED if mailbox is subscribed
	 */
	const SUBSCRIBED_ATTRIBUTE = '\\subscribed';

	/**
	 * getStatus
	 *
	 * @param string $mailbox
	 * @param bool $ignoreStatusCache ignore the cache used for counters
	 * @param bool $getModSeq true: return highestmodseq with key "modseq"
	 * @return array with counters
	 */
	function getStatus($mailbox, $ignoreStatusCache=false, bool $getModSeq=false)
	{
		$mailboxes = $this->listMailboxes($mailbox,Horde_Imap_Client::MBOX_ALL_SUBSCRIBED, array(
				'attributes'=>true,
				'children'=>true, //child info
				'delimiter'=>true,
				'special_use'=>true,
			));

		$flags = Horde_Imap_Client::STATUS_ALL;
		if ($ignoreStatusCache) $flags |= Horde_Imap_Client::STATUS_FORCE_REFRESH;
		if ($getModSeq) $flags |= Horde_Imap_Client::STATUS_HIGHESTMODSEQ;

		$mboxes = new Horde_Imap_Client_Mailbox_List($mailboxes);
		//error_log(__METHOD__.__LINE__.array2string($mboxes->count()));
		foreach ($mboxes->getIterator() as $k =>$box)
		{
			if ($k!='user' && $k != '' && $k==$mailbox)
			{
				if (stripos(array2string($box['attributes']),'\noselect')=== false)
				{
					$status = $this->status($k, $flags);
					foreach ($status as $key => $v)
					{
						$_status[strtoupper($key)]=$v;
					}
					$_status['HIERACHY_DELIMITER'] = $_status['delimiter'] = ($box['delimiter']?$box['delimiter']:$this->getDelimiter('personal'));
					$_status['ATTRIBUTES'] = $box['attributes'];
					$_status['SUBSCRIBED'] = in_array(self::SUBSCRIBED_ATTRIBUTE, $box['attributes']);
					//error_log(__METHOD__.__LINE__.$k.'->'.array2string($_status));
					return $_status;
				}
				else
				{
					return false;
				}
			}
		}
		return false;
	}

	/**
	 * Returns an array containing the names of the selected mailboxes
	 *
	 * @param   string  $reference          base mailbox to start the search (default is current mailbox)
	 * @param   string  $restriction_search false or 0 means return all mailboxes
	 *                                      true or 1 return only the mailbox that contains that exact name
	 *                                      2 return all mailboxes in that hierarchy level
	 * @param   string  $returnAttributes   true means return an assoc array containing mailbox names and mailbox attributes
	 *                                      false - the default - means return an array of mailboxes with only selected attributes like delimiter
	 *
	 * @return  mixed   array of mailboxes
	 */
	function getMailboxes($reference = ''  , $restriction_search = 0, $returnAttributes = false)
	{
		if ( is_bool($restriction_search) ){
			$restriction_search = (int) $restriction_search;
		}
		$mailbox = '';
		if ( is_int( $restriction_search ) ){
			switch ( $restriction_search ) {
			case 0:
				$searchstring = $reference."*";
				break;
			case 1:
				$mailbox = $searchstring = $reference;
				//$reference = '%';
				break;
			case 2:
				$searchstring = $reference."%";
				break;
			}
		}else{
			if ( is_string( $restriction_search ) ){
				$mailbox = $searchstring = $restriction_search;
			}
		}
		//error_log(__METHOD__.__LINE__.array2string($mailbox));
		//if (is_array($mailbox))error_log(__METHOD__.__LINE__.function_backtrace());
		$options = array(
				'attributes'=>true,
				'children'=>true, //child info
				'delimiter'=>true,
				'special_use'=>true,
				'sort'=>true,
			);
		if ($returnAttributes==false)
		{
			unset($options['attributes']);
			unset($options['children']);
			unset($options['special_use']);
		}
		// use Horde_Imap_Client::MBOX_ALL_SUBSCRIBED to get all mailboxes in a single imap command
		// unfortunatly this fails for some Cyrus servers ...
		$need_cyrus_workaround = Api\Cache::getInstance(__CLASS__, 'cyrus-workaround-'.$this->acc_imap_host);
		$ret = [];
		if (!$need_cyrus_workaround && ($mailboxes = $this->listMailboxes($searchstring,Horde_Imap_Client::MBOX_ALL_SUBSCRIBED, $options)))
		{
			//$mboxes = new Horde_Imap_Client_Mailbox_List($mailboxes);
			//_debug_array($mboxes->count());
			foreach ((array)$mailboxes as $k => $box)
			{
				//error_log(__METHOD__.__LINE__.' Box:'.$k.'->'.array2string($box));
				$ret[$k] = [
					'MAILBOX' => $k,
					'ATTRIBUTES' => $box['attributes'],
					'delimiter' => $box['delimiter'] ? $box['delimiter'] : $this->getDelimiter('personal'),
					'SUBSCRIBED' => in_array(self::SUBSCRIBED_ATTRIBUTE, $box['attributes'] ?? []),
				];
			}
		}
		else
		{
			// remember that server needs the workaround
			if (!$need_cyrus_workaround) Api\Cache::setInstance(__CLASS__, 'cyrus-workaround-'.$this->acc_imap_host, true);

			$mailboxes = $this->listMailboxes($searchstring, Horde_Imap_Client::MBOX_ALL, $options);
			//$mboxes = new Horde_Imap_Client_Mailbox_List($mailboxes);
			//_debug_array($mboxes->count());
			foreach ((array)$mailboxes as $k => $box)
			{
				//error_log(__METHOD__.__LINE__.' Box:'.$k.'->'.array2string($box));
				$ret[$k] = array('MAILBOX' => $k, 'ATTRIBUTES' => $box['attributes'], 'delimiter' => ($box['delimiter'] ? $box['delimiter'] : $this->getDelimiter('personal')), 'SUBSCRIBED' => true);
			}
			// for unknown reasons on ALL, UNSUBSCRIBED are not returned
			//always fetch unsubscribed, think about only fetching it when $options['attributes'] is set
			//but then allMailboxes are not all, ....
			//if (!empty($mailbox) && !isset($ret[$mailbox]))
			{
				$unsub_mailboxes = $this->listMailboxes($searchstring, Horde_Imap_Client::MBOX_UNSUBSCRIBED, $options);
				//$mboxes = new Horde_Imap_Client_Mailbox_List($mailboxes);
				//_debug_array($mboxes->count());
				//error_log(__METHOD__.__LINE__.' '.$mailbox.':'.count((array)$mailboxes).'->'.function_backtrace());
				foreach ((array)$unsub_mailboxes as $k => $box)
				{
					//error_log(__METHOD__.__LINE__.' Box:'.$k.' already In?'.array_key_exists($k,$boxexists).'->'.array2string($box));
					if (!array_key_exists($k, $ret))
					{
						$ret[$k] = array('MAILBOX' => $k, 'ATTRIBUTES' => $box['attributes'], 'delimiter' => ($box['delimiter'] ? $box['delimiter'] : $this->getDelimiter('personal')), 'SUBSCRIBED' => false);
					}
					else
					{
						$ret[$k]['SUBSCRIBED'] = false;
					}
				}
			}
		}
		return $ret;
	}

	/**
	 * Returns an array containing the names of the subscribed selected mailboxes
	 *
	 * @param   string  $reference          base mailbox to start the search
	 * @param   string  $restriction_search false or 0 means return all mailboxes
	 *                                      true or 1 return only the mailbox that contains that exact name
	 *                                      2 return all mailboxes in that hierarchy level
	 * @param   string  $returnAttributes   true means return an assoc array containing mailbox names and mailbox attributes
	 *                                      false - the default - means return an array of mailboxes with only selected attributes like delimiter
	 *
	 * @return  ?array   array of mailboxes or null
	 */
	function listSubscribedMailboxes($reference = ''  , $restriction_search = 0, $returnAttributes = false)
	{
		if ( is_bool($restriction_search) ){
			$restriction_search = (int) $restriction_search;
		}
		$mailbox = '';
		if ( is_int( $restriction_search ) ){
			switch ( $restriction_search ) {
			case 0:
				$searchstring = $reference."*";
				break;
			case 1:
				$mailbox = $searchstring = $reference;
				//$reference = '%';
				break;
			case 2:
				$searchstring = $reference."%";
				break;
			}
		}else{
			if ( is_string( $restriction_search ) ){
				$mailbox = $searchstring = $restriction_search;
			}
		}
		//error_log(__METHOD__.__LINE__.$mailbox);
		$options = array(
				'attributes'=>true,
				'children'=>true, //child info
				'delimiter'=>true,
				'special_use'=>true,
				'sort'=>true,
			);
		if ($returnAttributes==false)
		{
			unset($options['attributes']);
			unset($options['children']);
			unset($options['special_use']);
		}
		// Horde_Imap_Client::MBOX_SUBSCRIBED_EXISTS's own LIST-EXTENDED "(SUBSCRIBED)" selection
		// option - unfortunately fails for some Cyrus servers, the exact same documented defect
		// getMailboxes()'s own MBOX_ALL_SUBSCRIBED guard already protects against, just never
		// given to THIS method - found live 2026-10-12 (Stefan Unverricht, a real customer's own
		// large Cyrus install): the ACL dialog's folder search (mail/src/Compose.php's
		// ajax_searchFolder(), the sole caller of Mail::getFolderObjects(subscribedOnly:true),
		// which in turn relies entirely on this method) silently returned zero results for every
		// search term, language-independent, because this call came back completely empty with
		// no fallback of any kind - leaving getFolderObjects() with nothing but the synthetic
		// INBOX entry to search against. Reuses the SAME per-host cache flag getMailboxes() sets/
		// checks (identical underlying server defect), and reuses getMailboxes()'s OWN already-
		// guarded ALL+UNSUBSCRIBED fallback (filtered to subscribed only) rather than duplicating
		// that logic here.
		$need_cyrus_workaround = Api\Cache::getInstance(__CLASS__, 'cyrus-workaround-'.$this->acc_imap_host);
		$mailboxes = $need_cyrus_workaround ? [] :
			(array)$this->listMailboxes($searchstring, Horde_Imap_Client::MBOX_SUBSCRIBED_EXISTS, $options);
		if (empty($mailboxes))
		{
			if (!$need_cyrus_workaround)
			{
				Api\Cache::setInstance(__CLASS__, 'cyrus-workaround-'.$this->acc_imap_host, true);
			}
			$mailboxes = array_filter($this->getMailboxes($reference, $restriction_search, true),
				static fn($box) => $box['SUBSCRIBED']);
		}
		foreach ($mailboxes as $k =>$box)
		{
			//error_log(__METHOD__.__LINE__.' Searched for:'.$mailbox.' got Box:'.$k.'->'.array2string($box).function_backtrace());
			if ($returnAttributes==false)
			{
				$ret[]=$k;
			}
			else
			{
				// $box's own shape differs depending on which branch above produced it - Horde's
				// raw listMailboxes() result uses lower-case 'attributes', getMailboxes()'s own
				// already-transformed fallback result uses 'ATTRIBUTES'
				$ret[$k]=array('MAILBOX'=>$k,'ATTRIBUTES'=>$box['attributes'] ?? $box['ATTRIBUTES'] ?? [],'delimiter'=>($box['delimiter']?:$this->getDelimiter('personal')),'SUBSCRIBED'=>true);
			}
		}
		return $ret ?? null;
	}

	/**
	 * Returns an array containing the names of the selected unsubscribed mailboxes
	 *
	 * @param   string  $reference          base mailbox to start the search
	 * @param   string  $restriction_search false or 0 means return all mailboxes
	 *                                      true or 1 return only the mailbox that contains that exact name
	 *                                      2 return all mailboxes in that hierarchy level
	 *
	 * @return  mixed   array of mailboxes
	 */
	function listUnSubscribedMailboxes($reference = ''  , $restriction_search = 0)
	{
		if ( is_bool($restriction_search) ){
			$restriction_search = (int) $restriction_search;
		}

		if ( is_int( $restriction_search ) ){
			switch ( $restriction_search ) {
			case 0:
				$mailbox = $reference."*";
				break;
			case 1:
				$mailbox = $reference;
				$reference = '%';
				break;
			case 2:
				$mailbox = "%";
				break;
			}
		}else{
			if ( is_string( $restriction_search ) ){
				$mailbox = $restriction_search;
			}
		}
		//error_log(__METHOD__.__LINE__.$mailbox);
		$options = array(
			'sort'=>true,
			//'flat'=>true,
		);
		$mailboxes = $this->listMailboxes($mailbox,Horde_Imap_Client::MBOX_SUBSCRIBED_EXISTS, $options);
		foreach ($mailboxes as $box)
		{
			//error_log(__METHOD__.__LINE__.' Box:'.$k.'->'.array2string($box['mailbox']->utf8));
			$sret[]=$box['mailbox']->utf8;
		}
		$unsubscribed = $this->listMailboxes($mailbox,Horde_Imap_Client::MBOX_UNSUBSCRIBED, $options);
		foreach ($unsubscribed as $box)
		{
			//error_log(__METHOD__.__LINE__.' Box:'.$k.'->'.array2string($box['mailbox']->utf8));
			if (!in_array($box['mailbox']->utf8,$sret) && $box['mailbox']->utf8!='INBOX') $ret[]=$box['mailbox']->utf8;
		}
		return $ret;
	}

	/**
	 * examineMailbox
	 *
	 * @param string $mailbox
	 * @param int $flags =null default Horde_Imap_Client::STATUS_ALL | Horde_Imap_Client::STATUS_FLAGS | Horde_Imap_Client::STATUS_PERMFLAGS
	 * @return array of counters for mailbox
	 */
	function examineMailbox($mailbox, $flags=null)
	{
		if ($mailbox=='') return false;
		$mailboxes = $this->listMailboxes($mailbox);

		if (is_null($flags)) $flags = Horde_Imap_Client::STATUS_ALL | Horde_Imap_Client::STATUS_FLAGS | Horde_Imap_Client::STATUS_PERMFLAGS;

		$mboxes = new Horde_Imap_Client_Mailbox_List($mailboxes);
		//_debug_array($mboxes->count());
		foreach ($mboxes->getIterator() as $k => $box)
		{
			//error_log(__METHOD__.__LINE__.array2string($box));
			unset($box);
			if ($k!='user' && $k != '' && $k==$mailbox)
			{
				$status = $this->status($k, $flags);
				//error_log(__METHOD__.__LINE__.array2string($status));
				foreach ($status as $key => $v)
				{
					$_status[strtoupper($key)]=$v;
				}
				if ($flags & (Horde_Imap_Client::STATUS_FLAGS|Horde_Imap_Client::STATUS_PERMFLAGS))
				{
					self::$supports_keywords[$this->ImapServerId] = stripos(implode('', $status['flags']), '$label') !== false ||
						in_array('\\*', $status['permflags']);	// arbitrary keyswords also allow keywords
					self::persist_supports_keywords();
				}
				return $_status;
			}
		}
		return false;
	}

	/**
	 * returns the supported capabilities of the imap server
	 * return false if the imap server does not support capabilities
	 *
	 * @deprecated use capability()
	 * @return array the supported capabilites
	 */
	function getCapabilities()
	{
		$cap = $this->capability();
		foreach ($cap as $c => $v)
		{
			if (is_array($v))
			{
				foreach ($v as $v)
				{
					$cap[$c.'='.$v] = true;
				}
			}
		}
		return $cap;
	}

	/**
	 * Query a single capability
	 *
	 * @param string $capability
	 * @return boolean
	 */
	function hasCapability($capability)
	{
		if ($capability=='SUPPORTS_KEYWORDS')
		{
			// if pseudo-flag is not set, call examineMailbox now to set it (no STATUS_ALL = counters necessary)
			if (!isset(self::$supports_keywords[$this->ImapServerId]))
			{
				try
				{
					$this->examineMailbox('INBOX', Horde_Imap_Client::STATUS_FLAGS|Horde_Imap_Client::STATUS_PERMFLAGS);
				}
				catch (\Exception $e)
				{
					error_log(__METHOD__.__LINE__.' (examineServer for detection) '.$capability.'->'.array2string(self::$supports_keywords).' failed '.function_backtrace());
					self::$supports_keywords[$this->ImapServerId]=false;
					self::persist_supports_keywords();
				}
			}
			//error_log(__METHOD__.__LINE__.' '.$capability.'->'.array2string(self::$supports_keywords).' '.function_backtrace());
			return self::$supports_keywords[$this->ImapServerId];
		}
		try
		{
			$cap = $this->capability();
		}
		catch (\Exception $e)
		{
			if ($this->debug) error_log(__METHOD__.__LINE__.' error querying for capability:'.$capability.' ->'.$e->getMessage());
			return false;
		}
		if (!is_array($cap))
		{
			error_log(__METHOD__.__LINE__.' error querying for capability:'.$capability.' Expected array but got->'.array2string($cap));
			return false;
		}
		foreach ($cap as $c => $v)
		{
			if (is_array($v))
			{
				foreach ($v as $v)
				{
					$cap[$c.'='.$v] = true;
				}
			}
		}
		//error_log(__METHOD__.__LINE__.$capability.'->'.array2string($cap));
		if (isset($cap[$capability]) && $cap[$capability])
		{
			return true;
		}
		else
		{
			return false;
		}
	}

	/**
	 * getFolderPrefixFromNamespace, wrapper to extract the folder prefix from folder compared to given namespace array
	 *
	 * @var array $_nameSpace
	 * @var string $_folderName
	 * @return string the prefix (may be an empty string)
	 */
	static function getFolderPrefixFromNamespace($_nameSpace, $_folderName)
	{
		foreach($_nameSpace as &$singleNameSpace)
		{
			if (substr($_folderName,0,strlen($singleNameSpace['prefix'])) == $singleNameSpace['prefix']) return $singleNameSpace['prefix'];
		}
		return "";
	}

	/**
	 * getMailBoxesRecursive
	 *
	 * function to retrieve mailboxes recursively from given mailbox
	 * @param string $_mailbox
	 * @param string $delimiter
	 * @param string $prefix
	 * @param string $reclevel = 0, counter to keep track of the current recursionlevel
	 * @return array of mailboxes
	 */
	function getMailBoxesRecursive($_mailbox, $delimiter, $prefix, $reclevel=0)
	{
		if ($reclevel > 25) {
			error_log( __METHOD__." Recursion Level Exeeded ($reclevel) while looking up $_mailbox$delimiter ");
			return array();
		}
		$reclevel++;
		// clean up double delimiters
		$mailbox = preg_replace('~'.($delimiter == '.' ? "\\".$delimiter:$delimiter).'+~s',$delimiter,$_mailbox);
		//get that mailbox in question
		$mbx = $this->getMailboxes($mailbox,1,true);
		$mbxkeys = array_keys($mbx);

		// Example: Array([INBOX/GaGa] => Array([MAILBOX] => INBOX/GaGa[ATTRIBUTES] => Array([0] => \\unmarked)[delimiter] => /))
		if (is_array($mbx[$mbxkeys[0]]["ATTRIBUTES"]) && (in_array('\HasChildren',$mbx[$mbxkeys[0]]["ATTRIBUTES"]) || in_array('\Haschildren',$mbx[$mbxkeys[0]]["ATTRIBUTES"]) || in_array('\haschildren',$mbx[$mbxkeys[0]]["ATTRIBUTES"])))
		{
			$buff = $this->getMailboxes($mbx[$mbxkeys[0]]['MAILBOX'].($mbx[$mbxkeys[0]]['MAILBOX'] == $prefix ? '':$delimiter),2,false);
			$allMailboxes = array();
			foreach ($buff as $mbxname) {
				$mbxname = preg_replace('~'.($delimiter == '.' ? "\\".$delimiter:$delimiter).'+~s',$delimiter,$mbxname['MAILBOX']);
				#echo "About to recur in level $reclevel:".$mbxname."<br>";
				if ( $mbxname != $mbx[$mbxkeys[0]]['MAILBOX'] && $mbxname != $prefix  && $mbxname != $mbx[$mbxkeys[0]]['MAILBOX'].$delimiter)
				{
					$allMailboxes = array_merge($allMailboxes, self::getMailBoxesRecursive($mbxname, $delimiter, $prefix, $reclevel));
				}
			}
			if (!(in_array('\NoSelect',$mbx[$mbxkeys[0]]["ATTRIBUTES"]) || in_array('\Noselect',$mbx[$mbxkeys[0]]["ATTRIBUTES"]) || in_array('\noselect',$mbx[$mbxkeys[0]]["ATTRIBUTES"]))) $allMailboxes[] = $mbx[$mbxkeys[0]]['MAILBOX'];
			return $allMailboxes;
		}
		else
		{
			return array($mailbox);
		}
	}

	/**
	 * getNameSpace, fetch the namespace from icServer
	 *
	 * 	Note: a IMAPServer may present several namespaces under each key;
	 *			so we return an array of namespacearrays for our needs
	 *
	 * @return array array(prefix_present=>mixed (bool/string) ,prefix=>string,delimiter=>string,type=>string (personal|others|shared))
	 */
	function getNameSpace()
	{
		static $nameSpace=null;
		$foldersNameSpace = array();
		$delimiter = $this->getDelimiter();
		if (empty($delimiter)) $delimiter='/';
		if (is_null($nameSpace)) $nameSpace = $this->getNameSpaceArray();
		if (is_array($nameSpace)) {
			foreach($nameSpace as $type => $singleNameSpaceArray)
			{
				foreach ($singleNameSpaceArray as $singleNameSpace)
				{
					$_foldersNameSpace = array();
					if($type == 'personal' && $singleNameSpace['name'] == '#mh/' && ($this->folderExists('Mail')||$this->folderExists('INBOX')))
					{
						$_foldersNameSpace['prefix_present'] = 'forced';
						// uw-imap server with mailbox prefix or dovecot maybe
						$_foldersNameSpace['prefix'] = ($this->folderExists('Mail')?'Mail':(!empty($singleNameSpace['name'])?$singleNameSpace['name']:''));
					}
					elseif($type == 'personal' && ($singleNameSpace['name'] == '#mh/') && $this->folderExists('mail'))
					{
						$_foldersNameSpace['prefix_present'] = 'forced';
						// uw-imap server with mailbox prefix or dovecot maybe
						$_foldersNameSpace['prefix'] = 'mail';
					} else {
						$_foldersNameSpace['prefix_present'] = !empty($singleNameSpace['name']);
						$_foldersNameSpace['prefix'] = $singleNameSpace['name'];
					}
					$_foldersNameSpace['delimiter'] = ($singleNameSpace['delimiter']?$singleNameSpace['delimiter']:$delimiter);
					$_foldersNameSpace['type'] = $type;
					$foldersNameSpace[] =$_foldersNameSpace;
				}
			}
		}
		return $foldersNameSpace;
	}

	/**
	 * return the delimiter used by the current imap server
	 * @param mixed _type (1=personal, 2=user/other, 3=shared)
	 * @return string the delimimiter
	 */
	function getDelimiter($_type=1)
	{
		switch ($_type)
		{
			case 'user':
			case 'other':
			case 2:
				$type=2;
				break;
			case 'shared':
			case '':
			case 3:
				$type=3;
				break;
			case 'personal':
			case 1:
			default:
				$type=1;
		}
		$namespaces = $this->getNamespaces();
		foreach ($namespaces as $nsp)
		{
			if ($nsp['type']==$type && $nsp['delimiter']) return $nsp['delimiter'];
		}
		return "/";
	}

	/**
	 * Check if IMAP server supports group ACL, can be overwritten in extending classes
	 *
	 * If group ACL is supported getMailBoxUserName and getMailBoxAccountId should be
	 * modified too, to return correct values for groups.
	 *
	 * @return boolean true if group ACL is supported, false if not
	 */
	function supportsGroupAcl()
	{
		return false;
	}

	/**
	 * get the effective Username for the Mailbox, as it is depending on the loginType
	 *
	 * @param string|int $_username account_id or account_lid
	 * @return string the effective username to be used to access the Mailbox
	 */
	function getMailBoxUserName($_username)
	{
		if (is_numeric($_username))
		{
			$_username = $GLOBALS['egw']->accounts->id2name($accountID=$_username);
		}
		else
		{
			$accountID = $GLOBALS['egw']->accounts->name2id($_username);
		}
		switch ($this->loginType)
		{
			case 'email':
				$_username = $GLOBALS['egw']->accounts->id2name($accountID,'account_email');
				break;

			case 'vmailmgr':
				$_username .= '@'.$this->domainName;
				break;

			case 'uidNumber':
				$_username = 'u'.$accountID;
				break;

			case 'domain/username':
				$_username = $this->acc_domain.'/'.$_username;
				break;

			default:
				if (empty($this->loginType))
				{
					// try to figure out by params['acc_imap_username']
					list($lusername,$domain) = explode('@',$this->params['acc_imap_username'],2);
					if (strpos($_username,'@')===false && !empty($domain) && !empty($lusername))
					{
						$_username = $_username.'@'.$domain;
					}
				}
		}
		return strtolower($_username);
	}

	/**
	 * Get account_id from a mailbox username
	 *
	 * @param string $_username
	 * @return int|boolean account_id of user or false if no matching user found
	 */
	function getMailBoxAccountId($_username)
	{
		switch ($this->loginType)
		{
			case 'email':
				$account_id = $GLOBALS['egw']->accounts->name2id($_username, 'account_email');
				break;

			case 'uidNumber':
				$account_id = (int)substr($_username, 1);
				break;

			case 'vmailmgr':
				// symmetric to getMailBoxUserName()'s own 'vmailmgr' case, which appends
				// '@'.$this->domainName to build the effective username (eg. Stalwart's primary
				// "lid@domain" address, the account_imap_logintype shown as "username@domainname"
				// in the admin UI) - strip that same suffix back off before matching account_lid,
				// or an identifier this very login type constructs (and that Stalwart reports
				// back unchanged as a shareWith entry's own email, see
				// Imap\Jmap::jmapPrincipalEmail()) never resolves back to the account that
				// created it, always falling back to an unresolved "#<identifier>" display
				$suffix = '@'.$this->domainName;
				if (!empty($this->domainName) && strcasecmp(substr($_username, -strlen($suffix)), $suffix) === 0)
				{
					$_username = substr($_username, 0, -strlen($suffix));
				}
				$account_id = $GLOBALS['egw']->accounts->name2id($_username, 'account_lid');
				break;

			default:
				$account_id = $GLOBALS['egw']->accounts->name2id($_username, 'account_lid');
		}
		return $account_id;
	}

	/**
	 * Create mailbox string from given mailbox-name and user-name
	 *
	 * @param string $_folderName=''
	 * @return string utf-7 encoded (done in getMailboxName)
	 */
	function getUserMailboxString($_username, $_folderName='')
	{
		$nameSpaces = $this->getNameSpaceArray();

		if(!isset($nameSpaces['others'])) {
			return false;
		}

		$username = $this->getMailBoxUserName($_username);
		if($this->loginType == 'vmailmgr' || $this->loginType == 'uidNumber') {
			$username .= '@'. $this->domainName;
		}

		$mailboxString = $nameSpaces['others'][0]['name'] . $username . (!empty($_folderName) ? ($nameSpaces['others'][0]['delimiter']?$nameSpaces['others'][0]['delimiter']:'/') . $_folderName : '');

		return $mailboxString;
	}

	/**
	 * get list of namespaces
	 *	Note: a IMAPServer may present several namespaces under each key
	 * @return array with keys 'personal', 'shared' and 'others' and value array with values for keys 'name' and 'delimiter'
	 */
	function getNameSpaceArray()
	{
		static $types = array(
			Horde_Imap_Client::NS_PERSONAL => 'personal',
			Horde_Imap_Client::NS_OTHER    => 'others',
			Horde_Imap_Client::NS_SHARED   => 'shared'
		);
		//error_log(__METHOD__.__LINE__.array2string($types));
		$result = array();
		foreach($this->getNamespaces() as $data)
		{
			//error_log(__METHOD__.__LINE__.array2string($data));
			if (isset($types[$data['type']]))
			{
				$result[$types[$data['type']]][] = array(
					'type' => $types[$data['type']],
					'name' => $data['name'],
					'prefix' => $data['name'],
					'prefix_present' => !empty($data['name']),
					'delimiter' => ($data['delimiter']?$data['delimiter']:'/'),
				);
			}
		}
		//error_log(__METHOD__."() returning ".array2string($result));
		return $result;
	}

	/**
	 * return the quota for the current user
	 *
	 * @param string $mailboxName
	 * @return mixed the quota for the current user -> array with all available Quota Information, or false
	 */
	function getStorageQuotaRoot($mailboxName)
	{
		$storageQuota = $this->getQuotaRoot($mailboxName);
		foreach ($storageQuota as $qInfo)
		{
			if ($qInfo['storage'])
			{
				return array('USED'=>$qInfo['storage']['usage'],'QMAX'=>$qInfo['storage']['limit']);
			}
		}
		return false;
	}

	/**
	 * return the quota for another user
	 * used by admin connections only
	 *
	 * @param string $_username
	 * @param string $_what - what to retrieve either limit/QMAX, usage/USED or ALL is supported
	 * @return int|array|boolean the quota for specified user (by what) or array with values for "limit" and "usage", or false
	 */
	function getQuotaByUser($_username, $_what='QMAX')
	{
		$mailboxName = $this->getUserMailboxString($_username);
		$storageQuota = $this->getQuotaRoot($mailboxName);
		//error_log(__METHOD__.' Username:'.$_username.' Mailbox:'.$mailboxName.' getQuotaRoot('.$_what.'):'.array2string($storageQuota));

		if (is_array($storageQuota) && isset($storageQuota[$mailboxName]) && is_array($storageQuota[$mailboxName]) &&
			isset($storageQuota[$mailboxName]['storage']) && is_array($storageQuota[$mailboxName]['storage']))
		{
			switch($_what)
			{
				case 'QMAX':
					$_what = 'limit';
					break;
				case 'USED':
					$_what = 'usage';
				case 'ALL':
					return $storageQuota[$mailboxName]['storage'];
			}
			return isset($storageQuota[$mailboxName]['storage'][$_what]) ? (int)$storageQuota[$mailboxName]['storage'][$_what] : false;
		}

		return false;
	}

	/**
	 * returns information about a user
	 *
	 * Only a stub, as admin connection requires, which is only supported for Cyrus
	 *
	 * @param string $_username
	 * @return array userdata
	 */
	function getUserData($_username)
	{
		unset($_username);	// not used
		return array();
	}

	/**
	 * set userdata
	 *
	 * @param string $_username username of the user
	 * @param int $_quota quota in bytes
	 * @return bool true on success, false on failure
	 */
	function setUserData($_username, $_quota)
	{
		unset($_username, $_quota);	// not used
		return true;
	}

	/**
	 * check if imap server supports given capability
	 *
	 * @param string $_capability the capability to check for
	 * @return bool true if capability is supported, false if not
	 */
	function supportsCapability($_capability)
	{
		return $this->hasCapability($_capability);
	}

	/**
	 * Instance of Sieve
	 *
	 * @var Sieve\Logic
	 */
	private $sieve;
	/**
	 * Class used to implement Sieve implement the Sieve\Logic
	 */
	const SIEVE_CLASS = Sieve\ManageSieve::class;


	public $scriptName;
	public $error;

	/**
	 * Proxy former felamimail bosieve methods to internal Sieve instance
	 *
	 * @param string $name
	 * @param ?array $params
	 * @throws Api\Exception\WrongParameter
	 */
	public function __call($name, ?array $params=null)
	{
		if ($this->debug) error_log(__METHOD__.'->'.$name.' with params:'.array2string($params));
		switch($name)
		{
			case 'installScript':
			case 'getScript':
			case 'setEmailNotification':
			case 'getEmailNotification':
			case 'setRules':
			case 'getRules':
			case 'retrieveRules':
			case 'getVacation':
			case 'setVacation':
			case 'getExtensions':
			case 'hasExtension':
				if (is_null($this->sieve))
				{
					$this->sieve = new (static::SIEVE_CLASS)($this);
					$this->error =& $this->sieve->error;
				}
				$ret = call_user_func_array(array($this->sieve,$name),$params);
				//error_log(__CLASS__.'->'.$name.'('.array2string($params).') returns '.array2string($ret));
				return $ret;
		}
		throw new Api\Exception\WrongParameter("No method '$name' implemented!");
	}

	/**
	 * Set vacation message for given user
	 *
	 * @param int|string $_euser numeric account_id or imap username
	 * @param array $_vacation
	 * @param string $_scriptName =null
	 * @return boolean
	 */
	public function setVacationUser($_euser, array $_vacation, $_scriptName=null)
	{
		if ($this->debug) error_log(__METHOD__.' User:'.array2string($_euser).' Scriptname:'.array2string($_scriptName).' VacationMessage:'.array2string($_vacation));

		if (is_numeric($_euser))
		{
			$_euser = $this->getMailBoxUserName($_euser);
		}
		if (is_null($this->sieve) || $this->isAdminConnection !== $_euser)
		{
			$this->adminConnection($_euser);
			$this->sieve = $this->newSieveConnection($_euser, $_scriptName);
			$this->scriptName =& $this->sieve->scriptName;
			$this->error =& $this->sieve->error;
		}
		return $this->setVacation($_vacation, $_scriptName);
	}

	/**
	 * Construct static::SIEVE_CLASS for setVacationUser()/getVacationUser() - NOT the same
	 * constructor shape for every SIEVE_CLASS:
	 * - Sieve\ManageSieve speaks a wholly separate per-connection protocol with its own
	 *   impersonation handshake, so its constructor genuinely needs `$_euser` as its own 2nd
	 *   positional arg.
	 * - Sieve\Jmap only ever accepts `($params, ?string $accountId=null)` - passing $_euser
	 *   (a resolved mailbox USERNAME string) positionally there silently lands in $accountId
	 *   instead (PHP drops extra/mismatched positional args rather than erroring), pointing
	 *   EVERY SieveScript JMAP call at a bogus "account" that Stalwart happily treats as real
	 *   but empty, auto-creating a fresh, throwaway script there each time (Script::
	 *   retrieveRules()'s own "doesn't exist yet" fallback) - every re-open of the admin "edit
	 *   vacation notice" dialog read back an empty vacation array (defaulting the status
	 *   dropdown to "Active") regardless of what had actually been saved moments before. The
	 *   REAL script (under this account's own correct, already-impersonated accountId) was
	 *   written correctly the whole time via whichever OTHER already-constructed connection the
	 *   same request's hasExtension()/__call() calls happened to reuse, so server-side vacation
	 *   behaviour was never actually wrong, only the admin dialog's own re-display of it after a
	 *   reopen. Found live 2026-11-25 (ralf): "whenever I open it, it says Active, I deactivate
	 *   it and reopen it, and it's again Active" (admin only - the non-admin "edit my own
	 *   vacation notice" path never goes through setVacationUser()/getVacationUser() at all, see
	 *   mail_sieve::getVacation()'s own is_admin_vac branch).
	 *
	 * adminConnection($_euser) (called by both callers just above) already re-establishes the
	 * correctly-impersonated underlying JMAP session for this euser (master-login) - Sieve\Jmap
	 * just needs to default its own accountId from that session ($this->jmap->accountId) instead
	 * of having it overridden with the euser string, exactly like the generic __call() proxy
	 * above already does for every other Sieve method.
	 *
	 * @param string $_euser
	 * @param ?string $_scriptName
	 * @return Sieve\Connection
	 */
	private function newSieveConnection($_euser, $_scriptName)
	{
		return is_a(static::SIEVE_CLASS, Sieve\Jmap::class, true) ?
			new (static::SIEVE_CLASS)($this) :
			new (static::SIEVE_CLASS)($this, $_euser, $_scriptName);
	}

	/**
	 * Get vacation message for given user
	 *
	 * @param int|string $_euser nummeric account_id or imap username
	 * @param string $_scriptName =null
	 * @throws Exception on connection error or authentication failure
	 * @return array
	 */
	public function getVacationUser($_euser, $_scriptName=null)
	{
		if ($this->debug) error_log(__METHOD__.' User:'.array2string($_euser));

		if (is_numeric($_euser))
		{
			$_euser = $this->getMailBoxUserName($_euser);
		}
		if (is_null($this->sieve) || $this->isAdminConnection !== $_euser)
		{
			$this->adminConnection($_euser);
			$this->sieve = $this->newSieveConnection($_euser, $_scriptName);
			$this->error =& $this->sieve->error;
			$this->scriptName =& $this->sieve->scriptName;
		}
		return $this->sieve->getVacation();
	}

	/**
	 * Effective user (authorization id) for ManageSieve in an admin connection
	 *
	 * Plugins, which already put the user into the admin user-name (eg. Dovecot's "user*admin"),
	 * overwrite it to return null, as sending both makes the server reject the authentication.
	 *
	 * @return ?string
	 */
	public function sieveEffectiveUser() : ?string
	{
		return $this->acc_imap_username;
	}

	/**
	 * Return fields or tabs which should be readonly in UI for given imap implementation
	 *
	 * @return array fieldname => true pairs or 'tabs' => array(tabname => true)
	 */
	public static function getUIreadonlys()
	{
		return array();
	}

	/**
	 * @var array IMAP servers supporting push
	 */
	protected static $hosts_with_push = [];

	/**
	 * Init static variables
	 *
	 * @param ?array $config the mail app's own config (Api\Config::read('mail')) - only read from
	 *  the DB here if not already given, so merely autoloading this class (this file's own
	 *  trailing Imap::init_static() call below, triggered just by referencing Mail\Imap or any
	 *  subclass, e.g. Mail\Imap\Jmap) doesn't itself require a live DB connection when nothing
	 *  actually needs $hosts_with_push populated from real config yet - eg. a PHPUnit test
	 *  exercising pure logic on a Mail\Imap subclass, no DB session at all (see
	 *  [[feedback_bare_testcase_poisons_account_db]] and admin_mail.inc.php's
	 *  normalizeAccountType()'s own identical "merely autoloading Mail\Imap eagerly touches the
	 *  DB" workaround comment - this fixes the root cause instead of working around it again)
	 */
	public static function init_static(?array $config=null)
	{
		self::$supports_keywords = Api\Cache::getSession (__CLASS__, 'supports_keywords');

		// hosts from header.inc.php
		self::$hosts_with_push = $GLOBALS['egw_info']['server']['imap_hosts_with_push'] ?? [];
		// plus hosts from mail site config
		$config ??= isset($GLOBALS['egw']->db) ? Api\Config::read('mail') : [];
		foreach(!empty($config['imap_hosts_with_push']) ? preg_split('/[, ]+/', $config['imap_hosts_with_push']) : [] as $host)
		{
			self::$hosts_with_push[] = $host;
		}
	}

	/**
	 * Persist self::$supports_keywords (mutated in-place, no longer a live session reference) back to the session
	 */
	private static function persist_supports_keywords()
	{
		Api\Cache::setSession(__CLASS__, 'supports_keywords', self::$supports_keywords);
	}

	/**
	 * Metadata name to enable push notifications in Dovecot
	 */
	const METADATA_NAME = '/private/vendor/vendor.dovecot/http-notify';
	const METADATA_MAILBOX = '';
	const METADATA_PREFIX = 'user=';
	const METADATA_SEPARATOR = ';;';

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
	 * Enable push notifications for the current connection and given account_id
	 *
	 * @param ?int $account_id =null 0=everyone on the instance
	 * @param ?string $acc_id_folder current acc_id and folder, ::-delimited
	 * @return bool true on success, false on failure
	 */
	function enablePush(?int $account_id=null, ?string $acc_id_folder=null)
	{
		if (!class_exists(Tokens::class))
		{
			return false;
		}
		try {
			$metadata = ($m = $this->getMetadata(self::METADATA_MAILBOX, [self::METADATA_NAME])[self::METADATA_MAILBOX][self::METADATA_NAME]) ?
				explode(self::METADATA_SEPARATOR, substr($m, strlen(self::METADATA_PREFIX))) : [];
			$my_token = $this->pushToken($account_id);
			$my_token_preg = '/^'.$this->pushToken($account_id, '[^@]+').'$/';
			foreach($metadata as $key => $token)
			{
				// token already registered --> we're done
				if ($token === $my_token) return true;

				// check old/expired token registered --> remove it
				if (preg_match($my_token_preg, $token))
				{
					unset($metadata[$key]);
					break;
				}
			}
			// add my token and send it to Dovecot
			$metadata[] = $my_token;
			$this->setMetadata(self::METADATA_MAILBOX, [
				self::METADATA_NAME => self::METADATA_PREFIX.implode(self::METADATA_SEPARATOR, $metadata),
			]);
		}
		catch (\Horde_Imap_Client_Exception $e) {
			if (Api\Json\Response::isJSONResponse())
			{
				// report error to user once per session
				Api\Cache::getSession(__CLASS__, __FUNCTION__, static function() use ($e)
				{
					Api\Json\Response::get()->message(lang("Error enabling push")."\n".
						$e->getMessage().(!empty($e->details) ? "\n".$e->details : ''), 'error');
					return false;
				});
			}
			_egw_log_exception($e);
			return false;
		}
		return true;
	}

	/**
	 * Check if push is available / configured for the given server
	 *
	 * @return bool
	 */
	function pushAvailable()
	{
		return self::$hosts_with_push && (in_array($this->acc_imap_host, self::$hosts_with_push) ||
			in_array($this->acc_imap_host.':'.$this->acc_imap_port, self::$hosts_with_push));
	}

	/**
	 * Resolve the folder+uid tail of a row-id (see Api\Mail::splitRowID(), the caller) into
	 * a real folder name and message UID.
	 *
	 * Base implementation for plain IMAP: rows are already classic-shaped (base64-encoded
	 * folder, numeric IMAP UID) - this is also exactly what rows sourced from mail/jmap.php's
	 * local JMAP shim (for plain IMAP accounts) look like, so no further translation is needed.
	 * Imap\Jmap overrides this for Stalwart's own opaque JMAP ids.
	 *
	 * @param string $folder base64-encoded folder name, or '' if not present in the row-id
	 * @param string $uid message UID, or '' if not present in the row-id
	 * @return RowIdParts with values for keys "folder", "msgUID", "folderID", "emailID", "is_jmap" -
	 *  already cheap here (no IMAP call), but kept as the same lazy-capable type Imap\Jmap::
	 *  splitRowID() returns so Api\Mail::splitRowID() can treat both uniformly
	 */
	public function splitRowID(string $folder, string $uid) : RowIdParts
	{
		return new RowIdParts(['folderID' => null, 'emailID' => null, 'is_jmap' => false], fn() => [
			'folder' => $folder !== '' ? base64_decode($folder) : null,
			'msgUID' => $uid !== '' ? $uid : null,
		]);
	}
}
Imap::init_static();