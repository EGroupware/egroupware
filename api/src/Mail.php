<?php
/**
 * EGroupware - Mail - worker class
 *
 * @link http://www.egroupware.org
 * @package api
 * @subpackage amil
 * @author Stylite AG [info@stylite.de]
 * @copyright (c) 2013-2016 by Stylite AG <info-AT-stylite.de>
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @version $Id$
 */

namespace EGroupware\Api;

use Horde_Imap_Client;
use Horde_Imap_Client_Ids;
use Horde_Imap_Client_Fetch_Query;
use Horde_Imap_Client_Data_Fetch;
use Horde_Mime_Part;
use Horde_Imap_Client_Search_Query;
use Horde_Idna;
use Horde_Imap_Client_DateTime;
use Horde_Mime_Headers;
use Horde_Compress;
use Horde_Mime_Magic;
use Horde_Mail_Rfc822_List;
use Horde_Mime_Mdn;
use Horde_Translation;
use Horde_Translation_Handler_Gettext;

use tidy;
use function PHPUnit\Framework\isEmpty;

/**
 * Mail worker class
 *  -provides backend functionality for all classes in Mail
 *  -provides classes that may be used by other apps too
 *
 * @link https://github.com/horde/horde/blob/master/imp/lib/Contents.php
 */
class Mail
{
	/**
	 * the current selected user profile
	 * @var int
	 */
	var $profileID = 0;

	/**
	 * @var int
	 */
	var $accountid;

	/**
	 * @var array
	 */
	var $sessionData;

	/**
	 * @var Horde_Idna
	 */
	var $idna2;

	/**
	 * delimiter - used to separate acc_id from mailbox / folder-tree-structure
	 *
	 * @var string
	 */
	const DELIMITER = '::';

	/**
	 * Sentinel prefix for a shared-account row-id's folder/mailboxId segment - byte-identical to
	 * MailJmap.SHARED_ACCOUNTS_ROOT_ID (mail/js/jmap.ts), which is what actually writes this
	 * encoding into a row-id (getRows()'s own "browsing into a shared account" row-id scheme, see
	 * its own docblock). PHP never WRITES this encoding itself - this (and SHARED_ACCOUNT_SEP, and
	 * decodeSharedMailboxId() below) exist purely so PHP code that re-parses a row-id's folder/
	 * mailboxId segment (eg. AttachmentJmap::resolveAttachmentsJmap()) can recognize and decode one
	 * instead of silently treating the raw encoded string as a literal JMAP Mailbox id of ITS OWN
	 * account - which, for Email ids specifically, doesn't reliably fail (RFC 8621 gives no
	 * global-id guarantee - see MailJmap.rowAccountId()'s own docblock for the client-side half of
	 * this same bug class, found live 2026-11-08).
	 *
	 * \x01, NOT \0: an earlier version of this sentinel used NUL, which round-tripped fine through
	 * every plain-JS path but got silently mangled into U+FFFD by the datagrid's own selection
	 * tracking (confirmed live: an HTML string round-trip - outerHTML then re-parsed via innerHTML -
	 * replaces an embedded NUL with U+FFFD per the HTML5 tokenizer's "unexpected-null-character"
	 * rule, which singles out NUL and leaves every other C0 control byte alone). That broke every
	 * row ACTION (not viewing) on a shared-account row - eg. "mark unread" became a silent no-op,
	 * found live 2026-11-08 together with the bug above. See MailJmap.SHARED_ACCOUNTS_ROOT_ID's own
	 * docblock for the full story.
	 */
	const SHARED_ACCOUNTS_ROOT_ID = "\x01shared-accounts\x01";

	/** @see SHARED_ACCOUNTS_ROOT_ID */
	const SHARED_ACCOUNT_SEP = "\x02";

	/**
	 * Decode a row-id's folder/mailboxId segment (RowIdParts::$folderID, still raw/un-resolved) back
	 * into the real owning JMAP accountId + mailboxId - PHP counterpart of jmap.ts's own
	 * decodeSharedMailboxId(), see SHARED_ACCOUNTS_ROOT_ID's own docblock for why this exists.
	 *
	 * @param string|null $folderID RowIdParts::$folderID (or any other raw folder/mailboxId segment)
	 * @return array{accountId: string, mailboxId: string}|null null for an ordinary, non-prefixed
	 *  value - callers fall back to their own account/connection in that case
	 */
	public static function decodeSharedMailboxId(?string $folderID) : ?array
	{
		if ($folderID === null || !str_starts_with($folderID, self::SHARED_ACCOUNTS_ROOT_ID))
		{
			return null;
		}
		$rest = substr($folderID, strlen(self::SHARED_ACCOUNTS_ROOT_ID));
		$sepPos = strpos($rest, self::SHARED_ACCOUNT_SEP);
		if ($sepPos === false)
		{
			return null;
		}
		return ['accountId' => substr($rest, 0, $sepPos), 'mailboxId' => substr($rest, $sepPos + 1)];
	}

	/**
	 * Custom mail labels indexed by their action ID
	 *
	 * Fallback used by Mail\CustomLabels::getCustomLabels() when Categories aren't available -
	 * kept here (not moved with the rest of that group) since it's public API a deployment could
	 * conceivably set directly.
	 *
	 * @var array<string,array{name:string,color:string}>
	 */
	public static array $customLabels = array();
	public static ?array $customLabelsCache = null;

	/**
	 * the current display char set
	 * @var string
	 */
	static $displayCharset;
	static $activeFolderCache;
	static $folderStatusCache;
	static $supportsORinQuery;

	/**
	 * Active preferences
	 *
	 * @var array
	 */
	var $mailPreferences;

	/**
	 * active html Options
	 *
	 * @var array
	 */
	var $htmlOptions;

	/**
	 * Active mimeType
	 *
	 * @var string
	 */
	var $activeMimeType;

	/**
	 * Active incomming (IMAP) Server Object
	 *
	 * @var Mail\Imap
	 */
	var $icServer;

	/**
	 * Active outgoing (smtp) Server Object
	 *
	 * @var Mail\Smtp
	 */
	var $ogServer;

	/**
	 * errorMessage
	 *
	 * @var string $errorMessage
	 */
	var $errorMessage;

	/**
	 * switch to enable debug; sometimes debuging is quite handy, to see things. check with the error log to see results
	 * @var boolean
	 */
	static $debug = false; //true;
	static $debugTimes = false; //true;

	/**
	 * static used to hold the mail Config values
	 * @array
	 */
	static $mailConfig;

	/**
	 * static used to configure tidy - if tidy is loadable, this config is used with tidy to straighten out html, instead of using purifiers tidy mode
	 *
	 * @array
	 */
	static $tidy_config = array('clean'=>false,'output-html'=>true,'join-classes'=>true,'join-styles'=>true,'show-body-only'=>"auto",'word-2000'=>true,'wrap'=>0);

	/**
	 * static used to configure htmLawed, for use with emails
	 *
	 * @array
	 */
	static $htmLawed_config = array('comment'=>1, //remove comments
		'make_tag_strict' => 3, // 3 is a new own config value, to indicate that transformation is to be performed, but don't transform font as size transformation of numeric sizes to keywords alters the intended result too much
		'keep_bad'=>2, //remove tags but keep element content (4 and 6 keep element content only if text (pcdata) is valid in parent element as per specs, this may lead to textloss if balance is switched on)
		// we switch the balance off because of some broken html mails contents get removed like (td in table), and let browser deal with it
		'balance'=>0,//turn off tag-balancing (config['balance']=>0). That will not introduce any security risk; only standards-compliant tag nesting check/filtering will be turned off (basic tag-balance will remain; i.e., there won't be any unclosed tag, etc., after filtering)
		'direct_list_nest' => 1,
		'allow_for_inline' => array('table','div','li','p'),//block elements allowed for nesting when only inline is allowed; Example span does not allow block elements as table; table is the only element tested so far
		// tidy eats away even some wanted whitespace, so we switch it off;
		// we used it for its compacting and beautifying capabilities, which resulted in better html for further processing
		'tidy'=>0,
		'elements' => "* -script -meta -object",
		'deny_attribute' => 'on*',
		'schemes'=>'href: file, ftp, http, https, mailto, phone, tel; src: cid, data, file, ftp, http, https; *:file, http, https, cid, src',
		'hook_tag' =>"hl_email_tag_transform",
	);

	/**
	 * static used define abbrevations for common access rights
	 *
	 * @array
	 */
	static $aclShortCuts = array('' => array('label'=>'none','title'=>'The user has no rights whatsoever.'),
		'lrs'		=> array('label'=>'readable','title'=>'Allows a user to read the contents of the mailbox.'),
		'lprs'		=> array('label'=>'post','title'=>'Allows a user to read the mailbox and post to it through the delivery system by sending mail to the submission address of the mailbox.'),
		'ilprs'		=> array('label'=>'append','title'=>'Allows a user to read the mailbox and append messages to it, either via IMAP or through the delivery system.'),
		'cdilprsw'	=> array('label'=>'write','title'=>'Allows a user to read the maibox, post to it, append messages to it, and delete messages or the mailbox itself. The only right not given is the right to change the ACL of the mailbox.'),
		'acdilprsw'	=> array('label'=>'all','title'=>'The user has all possible rights on the mailbox. This is usually granted to users only on the mailboxes they own.'),
		'custom'	=> array('label'=>'custom','title'=>'User defined combination of rights for the ACL'),
	);

	/**
	 * Folders that get automatic created AND get translated to the users language
	 * their creation is also controlled by users mailpreferences. if set to none / dont use folder
	 * the folder will not be automatically created. This is controlled in Mail->getFolderObjects
	 * so changing names here, must include a change of keywords there as well. Since these
	 * foldernames are subject to translation, keep that in mind too, if you change names here.
	 * lang('Drafts'), lang('Templates'), lang('Sent'), lang('Trash'), lang('Junk'), lang('Outbox')
	 * ActiveSync:
	 *  Outbox is needed by Nokia Clients to be able to send Mails
	 * @var array
	 */
	static $autoFolders = array('Drafts', 'Templates', 'Sent', 'Trash', 'Junk', 'Outbox');

	/**
	 * Array to cache the specialUseFolders, if existing
	 * @var array
	 */
	static $specialUseFolders;

	/**
	 * Hold instances by profileID for getInstance() singleton
	 *
	 * @var array
	 */
	private static $instances = array();
	private static $profileDefunct = array();

	/**
	 * Singleton for Mail
	 *
	 * @param boolean $_restoreSession = true
	 * @param int $_profileID = 0
	 * @param boolean $_validate = true - flag wether the profileid should be validated or not, if validation is true, you may receive a profile
	 *                                  not matching the input profileID, if we can not find a profile matching the given ID
	 * @param boolean|Mail\Imap $_icServerObject - if object, return instance with object set as icServer
	 *												  immediately, if boolean === true use oldImapServer in constructor
	 * @param boolean $_reuseCache = null if null it is set to the value of $_restoreSession
	 * @param int|null $called_for =null can be set to a different account_id, to instanciate an acc_id not belonging to the current user
	 * @return Mail
	 */
	public static function getInstance($_restoreSession=true, &$_profileID=0, $_validate=true, $_oldImapServerObject=false, $_reuseCache=null, ?int $called_for=null)
	{
		//$_restoreSession=false;
		if (!isset($_reuseCache)) $_reuseCache = $_restoreSession;
		//error_log(__METHOD__.' ('.__LINE__.') '.' RestoreSession:'.$_restoreSession.' ProfileId:'.$_profileID.'/'.Mail\Account::get_default_acc_id().' for user:'.$GLOBALS['egw_info']['user']['account_lid'].' called from:'.function_backtrace());
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($_oldImapServerObject));
		self::$profileDefunct = Cache::getCache(Cache::INSTANCE,'email','profileDefunct'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),5*1);
		if (isset(self::$profileDefunct[$_profileID]) && strlen(self::$profileDefunct[$_profileID]))
		{
			throw new Exception(__METHOD__." failed to instanciate Mail for Profile #$_profileID Reason:".self::$profileDefunct[$_profileID]);
		}
		if ($_oldImapServerObject instanceof Mail\Imap)
		{
			if (!isset(self::$instances[$_profileID]))
			{
				self::$instances[$_profileID] = new Mail('utf-8',false,$_profileID,false,$_reuseCache);
			}
			self::$instances[$_profileID]->icServer = $_oldImapServerObject;
			self::$instances[$_profileID]->accountid= $_oldImapServerObject->ImapServerId;
			self::$instances[$_profileID]->profileID= $_oldImapServerObject->ImapServerId;
			self::$instances[$_profileID]->mailPreferences = $GLOBALS['egw_info']['user']['preferences']['mail'];
			self::$instances[$_profileID]->htmlOptions  = self::$instances[$_profileID]->mailPreferences['htmlOptions'];
			return self::$instances[$_profileID];
		}
		if ($_profileID == 0)
		{
			if (isset($GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID']) && !empty($GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID']))
			{
				$profileID = (int)$GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID'];
			}
			else
			{
				$profileID = Mail\Account::get_default_acc_id();
			}
			if ($profileID!=$_profileID) $_restoreSession==false;
			$_profileID=$profileID;
			if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '.' called with profileID==0 using '.$profileID.' instead->'.function_backtrace());
		}
		// no validation or restoreSession for old ImapServer Object, just fetch it and return it
		if ($_oldImapServerObject===true)
		{
			return new Mail('utf-8',false,$_profileID,true,$_reuseCache);
		}
		if ($_profileID != 0 && $_validate)
		{
			$profileID = self::validateProfileID($_profileID, $called_for);
			if ($profileID != $_profileID)
			{
				if (self::$debug)
				{
					error_log(__METHOD__.' ('.__LINE__.') '.' Validation of profile with ID:'.$_profileID.' failed. Using '.$profileID.' instead.');
					error_log(__METHOD__.' ('.__LINE__.') '.' # Instance='.$GLOBALS['egw_info']['user']['domain'].', User='.$GLOBALS['egw_info']['user']['account_lid']);
				}
				$_profileID = $profileID;
				//$GLOBALS['egw']->preferences->add('mail','ActiveProfileID',$_profileID,'user');
				// save prefs
				//$GLOBALS['egw']->preferences->save_repository(true);
			}
			//Cache::setSession('mail','activeProfileID',$_profileID);
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.' RestoreSession:'.$_restoreSession.' ProfileId:'.$_profileID.' called from:'.function_backtrace());
		if ($_profileID && (!isset(self::$instances[$_profileID]) || $_restoreSession===false))
		{
			self::$instances[$_profileID] = new Mail('utf-8', $_restoreSession, $_profileID,false, $_reuseCache, $called_for);
		}
		else
		{
			//refresh objects
			try
			{
				self::$instances[$_profileID]->icServer = Mail\Account::read($_profileID)->imapServer();
				self::$instances[$_profileID]->ogServer = Mail\Account::read($_profileID)->smtpServer();
				// TODO: merge mailprefs into userprefs, for easy treatment
				self::$instances[$_profileID]->mailPreferences = $GLOBALS['egw_info']['user']['preferences']['mail'];
				self::$instances[$_profileID]->htmlOptions  = self::$instances[$_profileID]->mailPreferences['htmlOptions'];
			} catch (\Exception $e)
			{
				$newprofileID = Mail\Account::get_default_acc_id();
				// try loading the default profile for the user
				error_log(__METHOD__.' ('.__LINE__.') '." Loading the Profile for ProfileID ".$_profileID.' failed for icServer; '.$e->getMessage().' Trigger new instance for Default-Profile '.$newprofileID.'. called from:'.function_backtrace());
				if ($newprofileID)
				{
					self::$instances[$newprofileID] = new Mail('utf-8',false,$newprofileID,false,$_reuseCache);
					$_profileID = $newprofileID;
				}
				else
				{
					throw new Exception(__METHOD__." failed to load the Profile for ProfileID for $_profileID with error:".$e->getMessage().($e->details?', '.$e->details:''));
				}
			}
			self::storeActiveProfileIDToPref(self::$instances[$_profileID]->icServer, $_profileID, $_validate );
		}
		self::$instances[$_profileID]->profileID = $_profileID;
		if (!isset(self::$instances[$_profileID]->idna2)) self::$instances[$_profileID]->idna2 = new Horde_Idna;
		//if ($_profileID==0); error_log(__METHOD__.' ('.__LINE__.') '.' RestoreSession:'.$_restoreSession.' ProfileId:'.$_profileID);
		if (!isset(self::$mailConfig)) self::$mailConfig = Config::read('mail');
		return self::$instances[$_profileID];
	}

	/**
	 * Split a mail row-id (see mail_ui::generateRowID()/generateJmapRowID()) into its parts,
	 * resolving the folder+uid tail into a real folder name and message UID.
	 *
	 * RowIDs come in two flavours, distinguished by whether the last segment is numeric:
	 * - classic IMAP rows: folder is base64-encoded, msgUID is a numeric IMAP UID - this is
	 *   also what rows from mail/jmap.php's local JMAP shim (plain IMAP accounts) look like
	 * - JMAP-sourced rows (see generateJmapRowID): folderID is a raw JMAP Mailbox id (NOT
	 *   base64-encoded), emailID is Stalwart's own opaque JMAP Email id (never purely numeric)
	 *
	 * The actual folder/uid resolution is delegated to the account's IMAP connection object
	 * (Imap::splitRowID()/Imap\Jmap::splitRowID() override) - polymorphism, instead of this
	 * method needing to know which backend classes exist. The connection itself comes from
	 * self::getInstance(), reusing whatever instance/connection is already cached for that
	 * profileID in this request rather than resolving a fresh one for every row.
	 *
	 * Note: like every other getInstance() caller, an invalid/inaccessible profileID does NOT
	 * throw here - validateProfileID() (called unconditionally by the Mail constructor) silently
	 * falls back to another of the *current user's own* valid accounts. That's existing,
	 * shared behaviour, not something specific to this method.
	 *
	 * @param string|null $rowID colon-separated string in the form [app::]accountID::profileID::folder::uid
	 * @return Mail\RowIdParts with values for keys "app", "accountID", "profileID", "folder",
	 *  "msgUID", "folderID", "emailID", "is_jmap" - behaves exactly like the plain array this used
	 *  to return (bracket read/write/isset/unset, foreach, count()), except "folder"/"msgUID" are
	 *  only actually resolved (which, for a Stalwart opaque-id row, means a real IMAP EMAILID
	 *  search) the first time either is read - see Mail\RowIdParts
	 */
	public static function splitRowID(?string $rowID) : Mail\RowIdParts
	{
		$res = $rowID ? explode(self::DELIMITER, $rowID) : [];
		// as a rowID is prefixed with "$app::", should be mail!
		if (count($res) === 4 && is_numeric($res[0]))
		{
			// we have an own created rowID; prepend app=mail
			array_unshift($res, 'mail');
		}
		$result = ['app' => $res[0] ?? null, 'accountID' => $res[1] ?? null, 'profileID' => $res[2] ?? null];

		if (!isset($res[2]))
		{
			return new Mail\RowIdParts($result + ['folderID' => null, 'emailID' => null, 'is_jmap' => false],
				fn() => ['folder' => null, 'msgUID' => null]);
		}
		$profileID = (int)$res[2];
		$mail = self::getInstance(true, $profileID, false);
		return $mail->icServer->splitRowID((string)($res[3] ?? ''), (string)($res[4] ?? ''))->withEager($result);
	}

	/**
	 * This method tries to fix alias address lacking domain part
	 * by trying to add domain part extracted from given reference address
	 *
	 * @param string $refrence email address to be used for domain extraction
	 * @param string $address alias address
	 *
	 * @return string returns alias address with appended default domain
	 */
	public static function fixInvalidAliasAddress($refrence, $address)
	{
		$parts = explode('@', $refrence);
		if (!strpos($address,'@') && !empty($parts[1])) $address .= '@'.$parts[1];
		return $address;
	}

	/**
	 * store given ProfileID to Session and pref
	 *
	 * @param int $_profileID = 0
	 * @param boolean $_testConnection = 0
	 * @return mixed $_profileID or false on failed ConnectionTest
	 */
	public static function storeActiveProfileIDToPref($_icServerObject, $_profileID=0, $_testConnection=true)
	{
		if (isset($GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID']) && !empty($GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID']))
		{
			$oldProfileID = (int)$GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID'];
		}
		// JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]): getCurrentMailbox()
		// -> mailboxExist() -> openMailbox() all fall through to Horde_Imap_Client_Socket methods
		// neither Imap\Jmap nor Imap\Stalwart override - for a JMAP account this is a REAL raw IMAP
		// socket attempt against acc_imap_host:acc_imap_port, which for Stalwart is a JMAP(S)
		// endpoint, not an IMAP server, hanging until a read/timeout error (found live 2026-09-09,
		// ralf: mail_ui::changeProfile() took ~20s switching TO a Stalwart account - same underlying
		// bug as openConnection()'s own guard just above, but this method has no such guard at all).
		// A successful JMAP access-token grant (Imap\Stalwart::login(), already run earlier in this
		// same request via Account::is_imap()) already proves connectivity - nothing meaningful for
		// a JMAP account to test here.
		if ($_testConnection && !($_icServerObject instanceof Mail\Imap\Jmap))
		{
			try
			{
				$_icServerObject->getCurrentMailbox();
			}
			catch (\Exception $e)
			{
				if ($_profileID != Mail\Account::get_default_acc_id()) $_profileID = Mail\Account::get_default_acc_id();
				error_log(__METHOD__.__LINE__.' '.$e->getMessage());
				return false;
			}
		}
		if ($oldProfileID != $_profileID)
		{
			if ($oldProfileID && $_profileID==0) $_profileID = $oldProfileID;
			$GLOBALS['egw']->preferences->add('mail','ActiveProfileID',$_profileID,'user');
			// save prefs
			$GLOBALS['egw']->preferences->save_repository(true);
			$GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID'] = $_profileID;
			Cache::setSession('mail','activeProfileID',$_profileID);
		}
		return $_profileID;
	}

	/**
	 * Validate given account acc_id to make sure account is valid for current user
	 *
	 * Validation checks:
	 * - non-empty imap-host
	 * - non-empty imap-username
	 *
	 * @param int $_acc_id = 0
	 * @param int|null $called_for =null can be set to a different account_id, to instanciate an acc_id not belonging to the current user
	 * @return int validated acc_id -> either acc_id given, or first valid one
	 */
	public static function validateProfileID($_acc_id=0, ?int $called_for=null)
	{
		if ($_acc_id)
		{
			try {
				$account = Mail\Account::read($_acc_id, $called_for);
				if ($account->is_imap())
				{
					// Account::read() only ever does its own (int)$acc_id cast for the SQL lookup,
					// so it tolerates (and finds a real account for) a garbage-suffixed id like
					// "9::INBOX/some-folder" (a stale legacy-format ActiveProfileID preference,
					// still handled elsewhere in restoreSessionData() below) - returning $_acc_id
					// unchanged here would hand that same garbage back to callers as if it were a
					// validated id, even though this method is documented (and by every caller
					// assumed) to return a clean int. Found live 2026-09-14 (ralf): a customer's
					// compose popup hung with acc_id=9::INBOX/006-IF-ORGA-LEITUNG in its url.
					return (int)$_acc_id;
				}
				if (self::$debug) error_log(__METHOD__."($_acc_id) account NOT valid, no imap-host!");
			}
			catch (\Exception $e) {
				unset($e);
				if (self::$debug) error_log(__METHOD__."($_acc_id) account NOT found!");
			}
		}
		// no account specified or specified account not found or not valid
		// --> search existing account for first valid one and return that
		foreach(Mail\Account::search($only_current_user=true, 'acc_imap_host') as $acc_id => $imap_host)
		{
			if (!empty($imap_host) && ($account = Mail\Account::read($acc_id)) && $account->is_imap())
			{
				if (self::$debug && $_acc_id) error_log(__METHOD__."($_acc_id) using $acc_id instead");
				return $acc_id;
			}
		}
		if (self::$debug) error_log(__METHOD__."($_acc_id) NO valid account found!");
		return 0;
	}


	/**
	 * Private constructor, use Mail::getInstance() instead
	 *
	 * @param string $_displayCharset = 'utf-8'
	 * @param boolean $_restoreSession = true
	 * @param int $_profileID = 0 if not numeric, we assume we only want an empty class object
	 * @param boolean|Mail\Imap $_oldImapServerObject = false
	 * @param boolean $_reuseCache = null if null it is set to the value of $_restoreSession
	 * @param int|null $called_for =null can be set to a different account_id, to instanciate an acc_id not belonging to the current user
	 */
	private function __construct($_displayCharset='utf-8',$_restoreSession=true, $_profileID=0, $_oldImapServerObject=false, $_reuseCache=null, ?int $called_for=null)
	{
		if (!isset($_reuseCache)) $_reuseCache = $_restoreSession;
		if (!empty($_displayCharset)) self::$displayCharset = $_displayCharset;
		// not numeric, we assume we only want an empty class object
		if (!is_numeric($_profileID)) return;
		if ($_restoreSession)
		{
			//error_log(__METHOD__." Session restore ".function_backtrace());
			$this->restoreSessionData();
		}
		else
		{
			$this->restoreSessionData();
			$this->sessionData = array();
		}
		if (!$_reuseCache) $this->forcePrefReload($_profileID,!$_reuseCache);
		try
		{
			$this->profileID = self::validateProfileID($_profileID, $called_for);
			$this->accountid	= $GLOBALS['egw_info']['user']['account_id'];

			//error_log(__METHOD__.' ('.__LINE__.') '." ProfileID ".$this->profileID.' called from:'.function_backtrace());
			$acc = Mail\Account::read($this->profileID, $called_for);
		}
		catch (\Exception $e)
		{
			throw new Exception(__METHOD__." failed to instanciate Mail for $_profileID / ".$this->profileID." with error:".$e->getMessage());
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($acc->imapServer()));
		$this->icServer = ($_oldImapServerObject?$acc->oldImapServer():$acc->imapServer());
		$this->ogServer = $acc->smtpServer();
		// TODO: merge mailprefs into userprefs, for easy treatment
		$this->mailPreferences = $GLOBALS['egw_info']['user']['preferences']['mail'];
		$this->htmlOptions  = $this->mailPreferences['htmlOptions'];
		if (isset($this->icServer->ImapServerId) && !empty($this->icServer->ImapServerId))
		{
			$_profileID = $this->profileID = $GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID'] = $this->icServer->ImapServerId;
		}

		if (!isset(self::$mailConfig)) self::$mailConfig = Config::read('mail');
	}

	/**
	 * trigger the force of the reload of the SessionData by resetting the session to an empty array
	 * @param int $_profile_id
	 * @param boolean $_resetFolderObjects
	 */
	public static function forcePrefReload($_profile_id=null,$_resetFolderObjects=true)
	{
		// unset the mail_preferences session object, to force the reload/rebuild
		Cache::setSession('mail','mail_preferences',serialize(array()));
		Cache::setSession('emailadmin','session_data',serialize(array()));
		if ($_resetFolderObjects) self::resetFolderObjectCache($_profile_id);
	}

	/**
	 * restore the SessionData
	 */
	function restoreSessionData()
	{
		$this->sessionData = array();
		self::$activeFolderCache = Cache::getCache(Cache::INSTANCE,'email','activeMailbox'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),60*60*10);
		if (!empty(self::$activeFolderCache[$this->profileID]))
		{
			foreach (self::$activeFolderCache[$this->profileID] as $key => $value)
			{
				$this->sessionData[$key] = $value;
			}
		}
		// set folder from preference
		if (empty($this->sessionData['mailbox']) && $this->profileID == (int)($GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID'] ?? null))
		{
			$this->sessionData['mailbox'] = explode('::', $GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID'])[1] ?? 'INBOX';
		}
	}

	/**
	 * unset certain CachedObjects for the given profile id, unsets the profile for default ID=0 as well
	 *
	 * 1) icServerIMAP_connectionError
	 * 2) icServerSIEVE_connectionError
	 * 3) INSTANCE OF MAIL_BO
	 * 4) HierarchyDelimiter
	 * 5) VacationNotice
	 *
	 * @param int $_profileID = null default profile of user as returned by getUserDefaultProfileID
	 * @return void
	 */
	static function unsetCachedObjects($_profileID=null)
	{
		if (!isset($_profileID)) $_profileID = Mail\Account::get_default_acc_id();
		if (is_array($_profileID) && $_profileID['account_id']) $account_id = $_profileID['account_id'];
		//error_log(__METHOD__.__LINE__.' called with ProfileID:'.array2string($_profileID).' from '.function_backtrace());
		if (!is_array($_profileID) && (is_numeric($_profileID) || !(stripos($_profileID,'tracker_')===false)))
		{
			self::resetConnectionErrorCache($_profileID);
			$rawHeadersCache = Cache::getCache(Cache::INSTANCE,'email','rawHeadersCache'.trim($account_id),$callback=null,$callback_params=array(),$expiration=60*60*1);
			if (isset($rawHeadersCache[$_profileID]))
			{
				unset($rawHeadersCache[$_profileID]);
				Cache::setCache(Cache::INSTANCE,'email','rawHeadersCache'.trim($account_id),$rawHeadersCache, $expiration=60*60*1);
			}
			$HierarchyDelimiterCache = Cache::getCache(Cache::INSTANCE,'email','HierarchyDelimiter'.trim($account_id),$callback=null,$callback_params=array(),$expiration=60*60*24*5);
			if (isset($HierarchyDelimiterCache[$_profileID]))
			{
				unset($HierarchyDelimiterCache[$_profileID]);
				Cache::setCache(Cache::INSTANCE,'email','HierarchyDelimiter'.trim($account_id),$HierarchyDelimiterCache, $expiration=60*60*24*5);
			}
			//reset folderObject cache, to trigger reload
			self::resetFolderObjectCache($_profileID);
			//reset counter of deleted messages per folder
			$eMailListContainsDeletedMessages = Cache::getCache(Cache::INSTANCE,'email','eMailListContainsDeletedMessages'.trim($account_id),$callback=null,$callback_params=array(),$expiration=60*60*1);
			if (isset($eMailListContainsDeletedMessages[$_profileID]))
			{
				unset($eMailListContainsDeletedMessages[$_profileID]);
				Cache::setCache(Cache::INSTANCE,'email','eMailListContainsDeletedMessages'.trim($account_id),$eMailListContainsDeletedMessages, $expiration=60*60*1);
			}
			$vacationCached = Cache::getCache(Cache::INSTANCE, 'email', 'vacationNotice'.trim($account_id),$callback=null,$callback_params=array(),$expiration=60*60*24*1);
			if (isset($vacationCached[$_profileID]))
			{
				unset($vacationCached[$_profileID]);
				Cache::setCache(Cache::INSTANCE,'email','vacationNotice'.trim($account_id),$vacationCached, $expiration=60*60*24*1);
			}

			if (isset(self::$instances[$_profileID])) unset(self::$instances[$_profileID]);
		}
		if (is_array($_profileID) && $_profileID['location'] == 'clear_cache')
		{
			// called via hook
			foreach($GLOBALS['egw']->accounts->search(array('type' => 'accounts','order' => 'account_lid')) as $account)
			{
				//error_log(__METHOD__.__LINE__.array2string($account));
				$account_id = $account['account_id'];
				$_profileID = null;
				self::resetConnectionErrorCache($_profileID,$account_id);
				self::resetFolderObjectCache($_profileID,$account_id);
				Cache::setCache(Cache::INSTANCE,'email','rawHeadersCache'.trim($account_id),array(), 60*60*1);
				Cache::setCache(Cache::INSTANCE,'email','HierarchyDelimiter'.trim($account_id),array(), 60*60*24*5);
				Cache::setCache(Cache::INSTANCE,'email','eMailListContainsDeletedMessages'.trim($account_id),array(), 60*60*1);
				Cache::setCache(Cache::INSTANCE,'email','vacationNotice'.trim($account_id),array(), 60*60*24*1);
			}
		}
	}

	/**
	 * resets the various cache objects where connection error Objects may be cached
	 *
	 * @param int $_ImapServerId the profileID to look for
	 * @param int $account_id the egw account to look for
	 */
	static function resetConnectionErrorCache($_ImapServerId=null,$account_id=null)
	{
		//error_log(__METHOD__.' ('.__LINE__.') '.' for Profile:'.array2string($_ImapServerId) .' for user:'.trim($account_id));
		if (!isset($account_id)) $account_id = $GLOBALS['egw_info']['user']['account_id'];
		if (is_array($_ImapServerId))
		{
			// called via hook
			$account_id = $_ImapServerId['account_id'];
			unset($_ImapServerId);
			$_ImapServerId = null;
		}
		if (!isset($_ImapServerId))
		{
			$isConError = array();
			$waitOnFailure = array();
		}
		else
		{
			$isConError = Cache::getCache(Cache::INSTANCE,'email','icServerSIEVE_connectionError'.trim($account_id));
			if (isset($isConError[$_ImapServerId]))
			{
				unset($isConError[$_ImapServerId]);
			}
			$waitOnFailure = Cache::getCache(Cache::INSTANCE,'email','ActiveSyncWaitOnFailure'.trim($account_id),null,array(),60*60*2);
			if (isset($waitOnFailure[$_ImapServerId]))
			{
				unset($waitOnFailure[$_ImapServerId]);
			}
		}
		Cache::setCache(Cache::INSTANCE,'email','icServerSIEVE_connectionError'.trim($account_id),$isConError,60*15);
		Cache::setCache(Cache::INSTANCE,'email','ActiveSyncWaitOnFailure'.trim($account_id),$waitOnFailure,60*60*2);
	}

	/**
	 * resets the various cache objects where Folder Objects may be cached
	 *
	 * @param int $_ImapServerId the profileID to look for
	 * @param int $account_id the egw account to look for
	 */
	static function resetFolderObjectCache($_ImapServerId=null,$account_id=null)
	{
		//error_log(__METHOD__.' ('.__LINE__.') '.' called for Profile:'.array2string($_ImapServerId).'->'.function_backtrace());
		if (!isset($account_id)) $account_id = $GLOBALS['egw_info']['user']['account_id'];
		// on [location] => verify_settings we coud either use [prefs] => Array([ActiveProfileID] => 9, .. as $_ImapServerId
		// or treat it as not given. we try that path
		if (!isset($_ImapServerId)||is_array($_ImapServerId))
		{
			$folders2return = array();
			$folderInfo = array();
			$folderBasicInfo = array();
			$_specialUseFolders = array();
		}
		else
		{
			$folders2return = Cache::getCache(Cache::INSTANCE,'email','folderObjects'.trim($account_id),null,array(),60*60*1);
			if (!empty($folders2return) && isset($folders2return[$_ImapServerId]))
			{
				unset($folders2return[$_ImapServerId]);
			}
			$folderInfo = Cache::getCache(Cache::INSTANCE,'email','icServerFolderExistsInfo'.trim($account_id),null,array(),60*60*5);
			if (!empty($folderInfo) && isset($folderInfo[$_ImapServerId]))
			{
				unset($folderInfo[$_ImapServerId]);
			}
			/*
			$lastFolderUsedForMove = Cache::getCache(Cache::INSTANCE,'email','lastFolderUsedForMove'.trim($account_id),null,array(),$expiration=60*60*1);
			if (isset($lastFolderUsedForMove[$_ImapServerId]))
			{
				unset($lastFolderUsedForMove[$_ImapServerId]);
			}
			*/
			$folderBasicInfo = Cache::getCache(Cache::INSTANCE,'email','folderBasicInfo'.trim($account_id),null,array(),60*60*1);
			if (!empty($folderBasicInfo) && isset($folderBasicInfo[$_ImapServerId]))
			{
				unset($folderBasicInfo[$_ImapServerId]);
			}
			$_specialUseFolders = Cache::getCache(Cache::INSTANCE,'email','specialUseFolders'.trim($account_id),null,array(),60*60*12);
			if (!empty($_specialUseFolders) && isset($_specialUseFolders[$_ImapServerId]))
			{
				unset($_specialUseFolders[$_ImapServerId]);
				self::$specialUseFolders=null;
			}
		}
		Cache::setCache(Cache::INSTANCE,'email','folderObjects'.trim($account_id),$folders2return, 60*60*1);
		Cache::setCache(Cache::INSTANCE,'email','icServerFolderExistsInfo'.trim($account_id),$folderInfo,60*60*5);
		//Cache::setCache(Cache::INSTANCE,'email','lastFolderUsedForMove'.trim($account_id),$lastFolderUsedForMove,$expiration=60*60*1);
		Cache::setCache(Cache::INSTANCE,'email','folderBasicInfo'.trim($account_id),$folderBasicInfo,60*60*1);
		Cache::setCache(Cache::INSTANCE,'email','specialUseFolders'.trim($account_id),$_specialUseFolders,60*60*12);
	}

	/**
	 * Get all identities of given mailaccount
	 *
	 * @param int|Mail\Account $account account-object or acc_id
	 * @return array - array(email=>realname)
	 */
	function getAccountIdentities($account)
	{
		if (!$account instanceof Mail\Account)
		{
			$account = Mail\Account::read($account);
		}
		$userEMailAdresses = array();
		foreach(Mail\Account::identities($account, true, 'params') as $ik => $ident) {
			//error_log(__METHOD__.' ('.__LINE__.') '.':'.$ik.'->'.array2string($ident));
			$identity = Mail\Account::read_identity($ik,true,null,$account);
			//error_log(__METHOD__.' ('.__LINE__.') '.':'.$ik.'->'.array2string($identity));
			// standardIdentity has ident_id==acc_id (as it is done within account->identities)
			if (empty($identity['ident_id'])) $identity['ident_id'] = $identity['acc_id'];
			if (!isset($userEMailAdresses[$identity['ident_id']]))
			{
				$userEMailAdresses[$identity['ident_id']] = array('acc_id'=>$identity['acc_id'],
																'ident_id'=>$identity['ident_id'],
																'ident_email'=>$identity['ident_email'],
																'ident_org'=>$identity['ident_org'],
																'ident_realname'=>$identity['ident_realname'],
																'ident_signature'=>$identity['ident_signature'],
																'ident_name'=>$identity['ident_name']);
			}
		}

		return $userEMailAdresses;
	}

	/**
	 * construct the string representing an Identity passed by $identity
	 *
	 * @var array/object $identity, identity object that holds realname, organization, emailaddress and signatureid
	 * @var boolean $fullString full or false=NamePart only is returned
	 * @return string - constructed of identity object data as defined in mailConfig
	 */
	static function generateIdentityString($identity, $fullString=true)
	{
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($identity));
		//if (!isset(self::$mailConfig)) self::$mailConfig = Config::read('mail');
		// not set? -> use default, means full display of all available data
		//if (!isset(self::$mailConfig['how2displayIdentities'])) self::$mailConfig['how2displayIdentities']='';
		$how2displayIdentities = '';
		switch ($how2displayIdentities)
		{
			case 'email';
				//$retData = str_replace('@',' ',$identity->emailAddress).($fullString===true?' <'.$identity->emailAddress.'>':'');
				$retData = $identity['ident_email'].($fullString===true?' <'.$identity['ident_email'].'>':'');
				break;
			case 'nameNemail';
				$retData = (!empty($identity['ident_realname'])?$identity['ident_realname']:substr_replace($identity['ident_email'],'',strpos($identity['ident_email'],'@'))).($fullString===true?' <'.$identity['ident_email'].'>':'');
				break;
			case 'orgNemail';
				$retData = (!empty($identity['ident_org'])?$identity['ident_org']:substr_replace($identity['ident_email'],'',0,strpos($identity['ident_email'],'@')+1)).($fullString===true?' <'.$identity['ident_email'].'>':'');
				break;
			default:
				$retData = $identity['ident_realname'].(!empty($identity['ident_org'])?' '.$identity['ident_org']:'').($fullString===true?' <'.$identity['ident_email'].'>':'');
		}
		return $retData;
	}

	/**
	 * closes a connection on the active Server ($this->icServer)
	 *
	 * @return void
	 */
	function closeConnection()
	{
		//if ($icServer->_connected) error_log(__METHOD__.' ('.__LINE__.') '.' disconnect from Server');
		//error_log(__METHOD__."() ".function_backtrace());
		$this->icServer->disconnect();
	}

	/**
	 * reopens a connection for the active Server ($this->icServer), and selects the folder given
	 *
	 * @param string $_foldername folder to open/select
	 * @return void
	 */
	function reopen($_foldername)
	{
		// JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]): every JMAP call
		// already addresses its target by mailboxId explicitly, so there's nothing here to
		// "select" (Imap\Jmap::openMailbox()'s own docblock). Worse, that existence check only
		// resolves $_foldername within the VIEWER's own JMAP account - for a bare folder name
		// belonging to a different, shared/delegated mailbox (eg. "user/othername/Kundenkontakt"'s
		// 'folder' part) it throws "Mailbox not found" even though the folder genuinely exists,
		// just not for this account (ticket #128551, mail_integration converting a shared-mailbox
		// email to InfoLog/Tracker/Calendar).
		if ($this->icServer instanceof Mail\Imap\Jmap)
		{
			return;
		}
		if (self::$debugTimes) $starttime = microtime (true);

		//error_log(__METHOD__.' ('.__LINE__.') '."('$_foldername') ".function_backtrace());
		// TODO: trying to reduce traffic to the IMAP Server here, introduces problems with fetching the bodies of
		// eMails when not in "current-Folder" (folder that is selected by UI)
		static $folderOpened;
		//if (empty($folderOpened) || $folderOpened!=$_foldername)
		//{
			//error_log( __METHOD__.' ('.__LINE__.') '." $_foldername ".function_backtrace());
			//error_log(__METHOD__.' ('.__LINE__.') '.' Connected with icServer for Profile:'.$this->profileID.'?'.print_r($this->icServer->_connected,true));
			if ($this->folderIsSelectable($_foldername)) {
				$this->icServer->openMailbox($_foldername);
			}
			$folderOpened = $_foldername;
		//}
		if (self::$debugTimes) self::logRunTimes($starttime,null,'Folder:'.$_foldername,__METHOD__.' ('.__LINE__.') ');
	}


	/**
	 * openConnection
	 *
	 * @param int $_icServerID = 0
	 * @throws Horde_Imap_Client_Exception on connection error or authentication failure
	 * @throws InvalidArgumentException on missing credentials
	 */
	function openConnection($_icServerID=0)
	{
		//error_log( "-------------------------->open connection ".function_backtrace());
		//error_log(__METHOD__.' ('.__LINE__.') '.' ->'.array2string($this->icServer));
		// JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]):
		// getCurrentMailbox()/examineMailbox()/getHierarchyDelimiter()/getSpecialUseFolders() all
		// call Horde_Imap_Client_Socket methods that neither Imap\Jmap nor Imap\Stalwart override -
		// for a JMAP account these fall through to a REAL raw IMAP socket attempt against
		// acc_imap_host:acc_imap_port, which for Stalwart is a JMAP(S) endpoint, not an IMAP
		// server, hanging until a read/timeout error (found live 2026-08-24 via the IMAP debug
		// log: "Connection to: imap://stalwart.egroupware.org:443/" ... "Slow Command: 20 seconds").
		// Folders are already fully client-side JMAP for these accounts, so there's nothing here
		// for a JMAP account to gain from opening a classic IMAP connection at all.
		if ($this->icServer instanceof Mail\Imap\Jmap)
		{
			return;
		}
		if (self::$debugTimes) $starttime = microtime (true);
		$mailbox=null;
		try
		{
			if(isset($this->sessionData['mailbox'])&&$this->folderExists($this->sessionData['mailbox'])) $mailbox = $this->sessionData['mailbox'];
			if (empty($mailbox)) $mailbox = $this->icServer->getCurrentMailbox();
/*
			if (isset(Mail\Imap::$supports_keywords[$_icServerID]))
			{
				$this->icServer->openMailbox($mailbox);
			}
			else
			{
				$this->icServer->examineMailbox($mailbox);
			}
*/
			// the above should detect if there is a known information about supporting KEYWORDS
			// but does not work as expected :-(
			$this->icServer->examineMailbox($mailbox);
			//error_log(__METHOD__." using existing Connection ProfileID:".$_icServerID.' Status:'.print_r($this->icServer->_connected,true));
			//error_log(__METHOD__.' ('.__LINE__.') '."->open connection for Server with profileID:".$_icServerID.function_backtrace());

			//make sure we are working with the correct hierarchyDelimiter on the current connection, calling getHierarchyDelimiter with false to reset the cache
			$this->getHierarchyDelimiter(false);
			self::$specialUseFolders = $this->getSpecialUseFolders();
		}
		catch (\Exception $e)
		{
			_egw_log_exception($e);
			throw new Exception(__METHOD__." failed to open connection on Profile to $_icServerID while trying to examine $mailbox: ".$e->getMessage().
				(!empty($e->details) ? ': '.$e->details : ''), 100, $e);
		}
		if (self::$debugTimes) self::logRunTimes($starttime,null,'ProfileID:'.$_icServerID,__METHOD__.' ('.__LINE__.') ');
	}

	/**
	 * getQuotaRoot
	 * return the qouta of the users INBOX
	 *
	 * @return mixed array/boolean
	 */
	function getQuotaRoot()
	{
		static $quota;
		if (isset($quota)) return $quota;
		if (isset(self::$profileDefunct[$this->profileID]) && strlen(self::$profileDefunct[$this->profileID]))
		{
			// something is wrong. Do not proceed. either no folder or profile is marked as defunct for this request
			return false;
		}
		try
		{
			$this->icServer->getCurrentMailbox();
			if(!$this->icServer->hasCapability('QUOTA')) {
				$quota = false;
				return false;
			}
			$quota = $this->icServer->getStorageQuotaRoot('INBOX');
		}
		catch (Exception $e)
		{
			//error_log(__METHOD__.array2string($e));
			//error_log(__METHOD__." failed to fetch quota on ".$this->profileID.' Reason:'.$e->getMessage().($e->details?', '.$e->details:'')/*.function_backtrace()*/);
			if ($e->getCode()==102)
			{
				self::$profileDefunct[$this->profileID]=$e->getMessage().($e->details?', '.$e->details:'');
				Cache::setCache(Cache::INSTANCE,'email','profileDefunct'.trim($GLOBALS['egw_info']['user']['account_id']),self::$profileDefunct, $expiration=5*1);
				throw new Exception(__METHOD__." failed to fetch quota on ".$this->profileID.' Reason:'.$e->getMessage().($e->details?', '.$e->details:''));
			}
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($quota));
		if(is_array($quota)) {
			$quota = array(
				'usage'	=> $quota['USED'],
				'limit'	=> $quota['QMAX'],
			);
		} else {
			$quota = false;
		}
		return $quota;
	}

	/**
	 * Fetch the namespace from icServer
	 *
	 * An IMAPServer may present several namespaces under each key:
	 * so we return an array of namespacearrays for our needs
	 *
	 * @return array array(prefix_present=>mixed (bool/string) ,prefix=>string,delimiter=>string,type=>string (personal|others|shared))
	 */
	function _getNameSpaces()
	{
		static $nameSpace = null;
		$foldersNameSpace = array();
		$delimiter = $this->getHierarchyDelimiter();
		// TODO: cache by $this->icServer->ImapServerId
		if (!isset($nameSpace)) $nameSpace = $this->icServer->getNameSpaceArray();
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($nameSpace));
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
				//echo "############## $type->".print_r($foldersNameSpace[$type],true)." ###################<br>";
			}
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($foldersNameSpace));
		return $foldersNameSpace;
	}

	/**
	 * Resolve the Trash or Junk folder of the SHARED (non-personal) account $folder lives under
	 * (eg. "user/othername/INBOX"), via that account's own IMAP SPECIAL-USE attribute (RFC 6154) -
	 * NOT this connection's own configured acc_folder_trash/acc_folder_junk preference
	 * (_getSpecialUseFolder()), which only ever describes the LOGGED-IN user's own account.
	 *
	 * Ticket #128801: "empty trash"/"empty junk", invoked anywhere under a shared mailbox's own
	 * tree branch, used to always purge the VIEWER's personal trash/junk instead of that shared
	 * account's own - _getSpecialUseFolder() has no concept of "which account the actually
	 * right-clicked folder belongs to" at all, it only ever resolves the current connection's own
	 * account-level preference. Classic-IMAP counterpart of MailJmap.findMailboxIdByRole()
	 * (mail/js/jmap.ts) - same intent (resolve a DIFFERENT account's own special-use folder by its
	 * server-side attribute/role, not a preference bound to the currently logged-in account), each
	 * using whichever mechanism its own backend actually offers for that (JMAP Mailbox role vs.
	 * classic IMAP LIST's SPECIAL-USE attributes).
	 *
	 * @param string $folder the actually right-clicked folder (mail/js/app.ts's
	 *  emptyTrash()/emptySpam(), threaded through unchanged since - a plain IMAP path, not
	 *  base64-encoded, same convention as $selectedFolder/Ui::$delimiter elsewhere in this class)
	 * @param string $attribute '\Trash' or '\Junk' (RFC 6154 SPECIAL-USE attribute, backslash
	 *  included, matching isSpecialUseTrashFolder()'s own convention)
	 * @return ?string the shared account's own Trash/Junk folder path, or null if $folder isn't
	 *  under any (non-personal) shared namespace, or that account has no such folder
	 */
	function resolveSharedSpecialUseFolder(string $folder, string $attribute) : ?string
	{
		foreach ($this->_getNameSpaces() as $namespace)
		{
			if ($namespace['type'] === 'personal' || empty($namespace['prefix']))
			{
				continue;
			}
			$delimiter = $namespace['delimiter'] ?: $this->getHierarchyDelimiter();
			// $folder (mail/js/app.ts's clickedFolder) is always the canonical, "/"-joined
			// EGroupware path - but $namespace['prefix'] is the RAW IMAP namespace prefix, using
			// THIS namespace's own real delimiter, which can differ from '/' and from the
			// 'personal' namespace's own delimiter (ticket #126231's own namespaceDelimiter() fix -
			// eg. a "user." shared-namespace prefix on a server whose personal delimiter is '/').
			// Canonicalize the prefix the same way before comparing, instead of assuming both
			// already use '/' - found live 2026-12-04, ticket #128801's own follow-up: this always
			// missed on such a server, silently falling through to the viewer's own trash/junk.
			// rtrim()+append is unconditional, not just for a non-'/' delimiter: found live
			// 2026-12-07/08 (ralf, Stalwart-via-IMAP) - that server reports this prefix as the
			// bare "user" (no trailing delimiter AT ALL), unlike Dovecot's "user." - using it
			// verbatim when the delimiter already IS '/' silently assumed a trailing delimiter
			// that wasn't there, making $rest start with a stray leading '/' and $owner resolve
			// to an empty string, exactly the same "falls through to the viewer's own trash/junk"
			// symptom as the original delimiter-mismatch bug, just for a different prefix shape.
			$canonicalPrefix = rtrim($delimiter === '/' ? $namespace['prefix'] :
				str_replace($delimiter, '/', $namespace['prefix']), '/').'/';
			if (strpos($folder, $canonicalPrefix) !== 0)
			{
				continue;
			}
			$rest = substr($folder, strlen($canonicalPrefix));
			$ownerEnd = strpos($rest, '/');
			$owner = $ownerEnd === false ? $rest : substr($rest, 0, $ownerEnd);
			if ($owner === '')
			{
				continue;
			}
			// same bare-prefix gotcha as $canonicalPrefix above: $namespace['prefix'] can't be
			// trusted to already end in $delimiter, so rtrim()+append it explicitly here too,
			// rather than assuming a trailing delimiter that may not be there.
			$reference = rtrim($namespace['prefix'], $delimiter).$delimiter.$owner.$delimiter;
			try
			{
				$mailboxes = $this->icServer->getMailboxes($reference, 0, true);
			}
			catch (\Exception $e)
			{
				return null;
			}
			foreach ((array)$mailboxes as $mailboxName => $box)
			{
				if (in_array(strtolower($attribute), array_map('strtolower', (array)($box['ATTRIBUTES'] ?? []))))
				{
					return $mailboxName;
				}
			}
			return null;	// matched the shared namespace, but it has no such special-use folder
		}
		return null;	// $folder is not under any shared namespace at all
	}

	/**
	 * Wrapper to extract the folder prefix from folder compared to given namespace array
	 *
	 * @param array $nameSpace
	 * @paam string $_folderName
	 * @return string the prefix (may be an empty string)
	 */
	function getFolderPrefixFromNamespace($nameSpace, $folderName)
	{
		foreach($nameSpace as &$singleNameSpace)
		{
			//if (substr($singleNameSpace['prefix'],0,strlen($folderName))==$folderName) return $singleNameSpace['prefix'];
			if (substr($folderName,0,strlen($singleNameSpace['prefix']))==$singleNameSpace['prefix']) return $singleNameSpace['prefix'];
		}
		return "";
	}

	/**
	 * getHierarchyDelimiter
	 *
	 * @var boolean $_useCache
	 * @return string the hierarchyDelimiter
	 */
	function getHierarchyDelimiter($_useCache=true)
	{
		// JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]):
		// JMAP has no IMAP-style hierarchy-delimiter concept (folder nesting is parentId
		// references, not delimited path strings) - '/' is already this method's own fallback
		// for every error case below, so returning it directly is consistent, and avoids
		// getCurrentMailbox() falling through to a raw IMAP connection attempt against a JMAP(S)
		// endpoint neither Imap\Jmap nor Imap\Stalwart guard against (found live 2026-08-24, same
		// root cause as openConnection()/_getSpecialUseFolder() above, this time reached via
		// FolderHandler::setFolderStatus()).
		if ($this->icServer instanceof Mail\Imap\Jmap)
		{
			return '/';
		}
		static $HierarchyDelimiter = null;
		if (!isset($HierarchyDelimiter)) $HierarchyDelimiter = Cache::getCache(Cache::INSTANCE,'email','HierarchyDelimiter'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),60*60*24*5);
		if ($_useCache===false) unset($HierarchyDelimiter[$this->icServer->ImapServerId]);
		if (isset($HierarchyDelimiter[$this->icServer->ImapServerId])&&!empty($HierarchyDelimiter[$this->icServer->ImapServerId]))
		{
			return $HierarchyDelimiter[$this->icServer->ImapServerId];
		}
		$HierarchyDelimiter[$this->icServer->ImapServerId] = '/';
		try
		{
			$this->icServer->getCurrentMailbox();
			$HierarchyDelimiter[$this->icServer->ImapServerId] = $this->icServer->getDelimiter();
		}
		catch(\Exception $e)
		{
			if ($e->getCode()==102)
			{
				self::$profileDefunct[$this->profileID]=$e->getMessage().($e->details?', '.$e->details:'');
				Cache::setCache(Cache::INSTANCE,'email','profileDefunct'.trim($GLOBALS['egw_info']['user']['account_id']),self::$profileDefunct, $expiration=5*1);
			}
			unset($e);
			$HierarchyDelimiter[$this->icServer->ImapServerId] = '/';
		}
		Cache::setCache(Cache::INSTANCE,'email','HierarchyDelimiter'.trim($GLOBALS['egw_info']['user']['account_id']),$HierarchyDelimiter, 60*60*24*5);
		return $HierarchyDelimiter[$this->icServer->ImapServerId];
	}

	/**
	 * getSpecialUseFolders
	 * @ToDo: could as well be static, when icServer is passed
	 * @return mixed null/array
	 */
	function getSpecialUseFolders()
	{
		//error_log(__METHOD__.' ('.__LINE__.') '.':'.$this->icServer->ImapServerId.' Connected:'.$this->icServer->_connected);
		static $_specialUseFolders = null;
		if (!isset($_specialUseFolders)||empty($_specialUseFolders)) $_specialUseFolders = Cache::getCache(Cache::INSTANCE,'email','specialUseFolders'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),60*60*24*5);
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($this->icServer->acc_folder_trash));
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($this->icServer->acc_folder_sent));
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($this->icServer->acc_folder_draft));
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($this->icServer->acc_folder_template));
		self::$specialUseFolders = $_specialUseFolders[$this->icServer->ImapServerId] ?? [];
		if (isset($_specialUseFolders[$this->icServer->ImapServerId]) && !empty($_specialUseFolders[$this->icServer->ImapServerId]))
			return $_specialUseFolders[$this->icServer->ImapServerId];
		$_specialUseFolders[$this->icServer->ImapServerId]=array();
		//if (!empty($this->icServer->acc_folder_trash) && !isset($_specialUseFolders[$this->icServer->ImapServerId][$this->icServer->acc_folder_trash]))
			$_specialUseFolders[$this->icServer->ImapServerId][$this->icServer->acc_folder_trash]='Trash';
		//if (!empty($this->icServer->acc_folder_draft) && !isset($_specialUseFolders[$this->icServer->ImapServerId][$this->icServer->acc_folder_draft]))
			$_specialUseFolders[$this->icServer->ImapServerId][$this->icServer->acc_folder_draft]='Drafts';
		//if (!empty($this->icServer->acc_folder_sent) && !isset($_specialUseFolders[$this->icServer->ImapServerId][$this->icServer->acc_folder_sent]))
			$_specialUseFolders[$this->icServer->ImapServerId][$this->icServer->acc_folder_sent]='Sent';
		//if (!empty($this->icServer->acc_folder_template) && !isset($_specialUseFolders[$this->icServer->ImapServerId][$this->icServer->acc_folder_template]))
			$_specialUseFolders[$this->icServer->ImapServerId][$this->icServer->acc_folder_template]='Templates';
		$_specialUseFolders[$this->icServer->ImapServerId][$this->icServer->acc_folder_junk]='Junk';
		$_specialUseFolders[$this->icServer->ImapServerId][$this->icServer->acc_folder_archive]='Archive';
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($_specialUseFolders));//.'<->'.array2string($this->icServer));
		self::$specialUseFolders = $_specialUseFolders[$this->icServer->ImapServerId];
		Cache::setCache(Cache::INSTANCE,'email','specialUseFolders'.trim($GLOBALS['egw_info']['user']['account_id']),$_specialUseFolders, 60*60*24*5);
		return $_specialUseFolders[$this->icServer->ImapServerId];
	}

	/**
	 * get IMAP folder status regarding NoSelect
	 *
	 * @param foldertoselect string the foldername
	 *
	 * @return boolean true or false regarding the noselect attribute
	 */
	function folderIsSelectable($folderToSelect)
	{
		$retval = true;
		if($folderToSelect && ($folderStatus = $this->getFolderStatus($folderToSelect,false,true))) {
			if (!empty($folderStatus['attributes']) && stripos(array2string($folderStatus['attributes']),'noselect')!==false)
			{
				$retval = false;
			}
		}
		return $retval;
	}

	/**
	 * get IMAP folder status, wrapper to store results within a single request
	 *
	 * returns an array information about the imap folder
	 *
	 * @param folderName string the foldername
	 * @param ignoreStatusCache bool ignore the cache used for counters
	 * @param bool $getModSeq true: query highestmodseq (returned in uppercase!)
	 * @return array
	 *
	 * @throws Exception
	 */
	function _getStatus($folderName,$ignoreStatusCache=false,bool $getModSeq=false)
	{
		static $folderStatus = null;
		if (!$ignoreStatusCache && isset($folderStatus[$this->icServer->ImapServerId][$folderName]))
		{
			//error_log(__METHOD__.' ('.__LINE__.') '.' Using cache for status on Server:'.$this->icServer->ImapServerId.' for folder:'.$folderName.'->'.array2string($folderStatus[$this->icServer->ImapServerId][$folderName]));
			return $folderStatus[$this->icServer->ImapServerId][$folderName];
		}
		try
		{
			$folderStatus[$this->icServer->ImapServerId][$folderName] = $this->icServer->getStatus($folderName,$ignoreStatusCache,$getModSeq);
		}
		catch (\Exception $e)
		{
			throw new Exception(__METHOD__.' ('.__LINE__.') '." failed for $folderName with error:".$e->getMessage().($e->details?', '.$e->details:''));
		}
		return $folderStatus[$this->icServer->ImapServerId][$folderName];
	}

	/**
	 * get IMAP folder status
	 *
	 * returns an array information about the imap folder, may be used as  wrapper to retrieve results from cache
	 *
	 * @param $_folderName string the foldername
	 * @param $ignoreStatusCache bool ignore the cache used for counters
	 * @param $basicInfoOnly bool retrieve only names and stuff returned by getMailboxes
	 * @param $fetchSubscribedInfo bool fetch Subscribed Info on folder
	 * @param bool $getModSeq true: return highestmodseq with key "highestmodseq"
	 * @return array|false
	 */
	function getFolderStatus($_folderName,$ignoreStatusCache=false,$basicInfoOnly=false,$fetchSubscribedInfo=true, bool $getModSeq=false)
	{
		if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '." called with:$_folderName,$ignoreStatusCache,$basicInfoOnly");
		if (!is_string($_folderName) || empty($_folderName)||(isset(self::$profileDefunct[$this->profileID]) && strlen(self::$profileDefunct[$this->profileID])))
		{
			// something is wrong. Do not proceed. either no folder or profile is marked as defunct for this request
			return false;
		}
		static $folderInfoCache = null; // reduce traffic on single request
		static $folderBasicInfo = null;
		if (isset($folderBasicInfo[$this->profileID]))
		{
			$folderInfoCache = $folderBasicInfo[$this->profileID];
		}
		if (isset($folderInfoCache[$_folderName]) && $ignoreStatusCache==false && $basicInfoOnly) return $folderInfoCache[$_folderName];
		$retValue = array();

		//error_log(__METHOD__.' ('.__LINE__.') '.$_folderName.' '.array2string(array_keys($folderInfoCache)));
		// does the folder exist???
		if (!isset($folderInfoCache) || !isset($folderInfoCache[$_folderName]))
		{
			try
			{
				$ret = $this->icServer->getMailboxes($_folderName, 1, true);
			}
			catch (\Exception $e)
			{
				//error_log(__METHOD__.array2string($e));
				//error_log(__METHOD__." failed to fetch Mailbox $_folderName on ".$this->profileID.' Reason:'.$e->getMessage().($e->details?', '.$e->details:'')/*.function_backtrace()*/);
				self::$profileDefunct[$this->profileID]=$e->getMessage().($e->details?', '.$e->details:'');
				Cache::setCache(Cache::INSTANCE,'email','profileDefunct'.trim($GLOBALS['egw_info']['user']['account_id']),self::$profileDefunct, $expiration=5*1);
				throw new Exception(__METHOD__." failed to fetch Mailbox $_folderName on ".$this->profileID.' Reason:'.$e->getMessage().($e->details?', '.$e->details:''));
			}
			//error_log(__METHOD__.' ('.__LINE__.') '.$_folderName.' '.array2string($ret));
			if (is_array($ret))
			{
				$retkeys = array_keys($ret);
				if ($retkeys[0]==$_folderName) $folderInfoCache[$_folderName] = $ret[$retkeys[0]];
			}
			else
			{
				$folderInfoCache[$_folderName]=false;
			}
		}
		$folderInfo = $folderInfoCache[$_folderName];
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($folderInfo).'->'.function_backtrace());
		if($ignoreStatusCache||!$folderInfo|| !is_array($folderInfo)) {
			try
			{
				$folderInfo = $this->_getStatus($_folderName,$ignoreStatusCache,$getModSeq);
			}
			catch (\Exception $e)
			{
				//error_log(__METHOD__.array2string($e));
				error_log(__METHOD__." failed to fetch status for $_folderName on ".$this->profileID.' Reason:'.$e->getMessage().($e->details?', '.$e->details:'')/*.function_backtrace()*/);
				self::$profileDefunct[$this->profileID]=$e->getMessage().($e->details?', '.$e->details:'');
				Cache::setCache(Cache::INSTANCE,'email','profileDefunct'.trim($GLOBALS['egw_info']['user']['account_id']),self::$profileDefunct, $expiration=5*1);
				//throw new Exception(__METHOD__." failed to fetch status for $_folderName on ".$this->profileID.' Reason:'.$e->getMessage().($e->details?', '.$e->details:''));
				$folderInfo=null;
			}
			if (!is_array($folderInfo))
			{
				return false;
			}
		}
		#if(!is_array($folderInfo)) {
		#	return false;
		#}
		$retValue['delimiter']		= (isset($folderInfo['HIERACHY_DELIMITER']) && $folderInfo['HIERACHY_DELIMITER']?$folderInfo['HIERACHY_DELIMITER']:$folderInfo['delimiter']);
		$retValue['attributes']		= (isset($folderInfo['ATTRIBUTES']) && $folderInfo['ATTRIBUTES']?$folderInfo['ATTRIBUTES']:$folderInfo['attributes']);
		$retValue['subscribed']     = $folderInfo['SUBSCRIBED'] ?? $folderInfo['subscribed'] ?? false;
		$shortNameParts			= explode($retValue['delimiter'], $_folderName);
		$retValue['shortName']		= array_pop($shortNameParts);
		$retValue['displayName']	= $_folderName;
		$retValue['shortDisplayName']	= $retValue['shortName'];
		if(strtoupper($retValue['shortName']) == 'INBOX') {
			$retValue['displayName']	= lang('INBOX');
			$retValue['shortDisplayName']	= lang('INBOX');
		}
		// translate the automatic Folders (Sent, Drafts, ...) like the INBOX
		elseif (in_array($retValue['shortName'],self::$autoFolders))
		{
			$retValue['displayName'] = $retValue['shortDisplayName'] = lang($retValue['shortName']);
		}
		if ($folderInfo) $folderBasicInfo[$this->profileID][$_folderName]=$retValue;
		//error_log(__METHOD__.' ('.__LINE__.') '.' '.$_folderName.array2string($retValue['attributes']));
		if ($getModSeq)
		{
			$retValue['highestmodseq'] = $folderInfo['HIGHESTMODSEQ'] ?? 0;
		}
		if ($basicInfoOnly || (isset($retValue['attributes']) && stripos(array2string($retValue['attributes']),'noselect')!==false))
		{
			return $retValue;
		}
		// fetch all in one go for one request, instead of querying them one by one
		// cache it for a minute 60*60*1
		// this should reduce communication to the imap server
		static $subscribedFolders = null;
		static $nameSpace = null;
		static $prefix = null;
		if (!isset($nameSpace) || empty($nameSpace[$this->profileID])) $nameSpace[$this->profileID] = $this->_getNameSpaces();
		if (!empty($nameSpace[$this->profileID]))
		{
			$nsNoPersonal=array();
			foreach($nameSpace[$this->profileID] as &$ns)
			{
				if ($ns['type']!='personal') $nsNoPersonal[]=$ns;
			}
			$nameSpace[$this->profileID]=$nsNoPersonal;
		}
		if (!isset($prefix) || empty($prefix[$this->profileID]) || empty($prefix[$this->profileID][$_folderName])) $prefix[$this->profileID][$_folderName] = $this->getFolderPrefixFromNamespace($nameSpace[$this->profileID], $_folderName);

		if ($fetchSubscribedInfo && !isset($subscribedFolders) || empty($subscribedFolders[$this->profileID]))
		{
			$subscribedFolders[$this->profileID] = $this->icServer->listSubscribedMailboxes();
		}

		if($fetchSubscribedInfo && is_array($subscribedFolders[$this->profileID]) && in_array($_folderName,$subscribedFolders[$this->profileID])) {
			$retValue['subscribed'] = true;
		}

		try
		{
			//$folderStatus = $this->_getStatus($_folderName,$ignoreStatusCache);
			$folderStatus = $this->getMailBoxCounters($_folderName,false, empty($retValue['highestmodseq']) && $getModSeq);
			$retValue['messages']		= $folderStatus['MESSAGES'];
			$retValue['recent']		= $folderStatus['RECENT'];
			$retValue['uidnext']		= $folderStatus['UIDNEXT'];
			$retValue['uidvalidity']	= $folderStatus['UIDVALIDITY'];
			$retValue['unseen']		= $folderStatus['UNSEEN'];
			if (empty($retValue['highestmodseq']) && $getModSeq)
			{
				$retValue['highestmodseq'] = $folderStatus['HIGHESTMODSEQ'];
			}
			if (//$retValue['unseen']==0 &&
				(isset($this->mailPreferences['trustServersUnseenInfo']) && // some servers dont serve the UNSEEN information
				$this->mailPreferences['trustServersUnseenInfo']==false) ||
				(isset($this->mailPreferences['trustServersUnseenInfo']) &&
				$this->mailPreferences['trustServersUnseenInfo']==2 &&
				$prefix[$this->profileID][$_folderName] != '' && stripos($_folderName,$prefix[$this->profileID][$_folderName]) !== false)
			)
			{
				//error_log(__METHOD__." returned folderStatus for Folder $_folderName:".print_r($prefix,true).' TS:'.$this->mailPreferences['trustServersUnseenInfo']);
				// we filter for the combined status of unseen and undeleted, as this is what we show in list
				try
				{
					$byUid=true;
					$_reverse=1;
					$sortResult = $this->getSortedList($_folderName, $_sort=0, $_reverse, array('status'=>array('UNSEEN','UNDELETED')),$byUid,false);
					$retValue['unseen'] = $sortResult['count'];
				}
				catch (\Exception $ee)
				{
					if (self::$debug) error_log(__METHOD__." could not fetch/calculate unseen counter for $_folderName Reason:'".$ee->getMessage()."' but requested.");
				}
			}
		}
		catch (\Exception $e)
		{
			if (self::$debug) error_log(__METHOD__." returned folderStatus for Folder $_folderName:".print_r($e->getMessage(),true));
		}

		return $retValue;
	}

	/**
	 * Convert Horde_Mime_Headers object to an associative array like Horde_Mime_Array::toArray()
	 *
	 * Catches Horde_Idna_Exception and returns raw header instead eg. for invalid domains like "test@-domain.com".
	 *
	 * @param Horde_Mime_Headers $headers
	 * @return array
	 */
	protected static function headers2array(Horde_Mime_Headers $headers)
	{
		try {
			$arr = $headers->toArray();
		}
		catch(\Throwable $e) {
			$arr = array();
			foreach($headers as $header)
			{
				try {
					$val = $header->sendEncode();
				} catch (\Throwable $e) {
					$val = (array)$header->value;
				}
				$arr[$header->name] = count($val) == 1 ? reset($val) : $val;
			}
		}
		return $arr;
	}

	/**
	 * getHeaders
	 *
	 * this function is a wrapper function for getSortedList and populates the resultList thereof with headerdata
	 *
	 * @param string $_folderName
	 * @param int $_startMessage
	 * @param int $_numberOfMessages number of messages to return
	 * @param array $_sort sort by criteria
	 * @param boolean $_reverse reverse sorting of the result array (may be switched, as it is passed to getSortedList by reference)
	 * @param array $_filter filter to apply to getSortedList
	 * @param mixed $_thisUIDOnly = null, if given fetch the headers of this uid only (either one, or array of uids)
	 * @param boolean $_cacheResult = true try touse the cache of getSortedList
	 * @param mixed $_fetchPreviews = false (boolean/int) fetch part of the body of the messages requested (if integer the number is assumed to be the number of chars to be returned for preview; if set to true 300 chars are returned (when available))
	 * @return array result as array(header=>array,total=>int,first=>int,last=>int)
	 */
	function getHeaders($_folderName, $_startMessage, $_numberOfMessages, $_sort, $_reverse, $_filter, $_thisUIDOnly=null, $_cacheResult=true, $_fetchPreviews=false)
	{
		if (($jmapResult = $this->jmapHeaders($_thisUIDOnly)) !== null)
		{
			return $jmapResult;
		}
		//self::$debug=true;
		if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '.function_backtrace());
		if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '."$_folderName,$_startMessage, $_numberOfMessages, $_sort, $_reverse, ".array2string($_filter).", $_thisUIDOnly");
		$reverse = (bool)$_reverse;
		// get the list of messages to fetch
		$this->reopen($_folderName);
		//$currentFolder = $this->icServer->getCurrentMailbox();
		//if ($currentFolder != $_folderName); $this->icServer->openMailbox($_folderName);
		$rByUid = true; // try searching by uid. this var will be passed by reference to getSortedList, and may be set to false, if UID retrieval fails
		#print "<pre>";
		#$this->icServer->setDebug(true);
		$total=0;
		if ($_thisUIDOnly === null)
		{
			if (($_startMessage || $_numberOfMessages) && !isset($_filter['range']))
			{
				// this will not work we must calculate the range we want to retieve as e.g.: 0:20 retirieves the first 20 mails and sorts them
				// if sort capability is applied to the range fetched, not sort first and fetch the range afterwards
				//$start = $_startMessage-1;
				//$end = $_startMessage-1+$_numberOfMessages;
				//$_filter['range'] ="$start:$end";
				//$_filter['range'] ="$_startMessage:*";
			}
			if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '."$_folderName, $_sort, $reverse, ".array2string($_filter).", $rByUid");
			if (self::$debug||self::$debugTimes) $starttime = microtime (true);
			//see this example below for a 12 week datefilter (since)
			//$_filter = array('status'=>array('UNDELETED'),'type'=>"SINCE",'string'=> date("d-M-Y", $starttime-(3600*24*7*12)));
			$_sortResult = $this->getSortedList($_folderName, $_sort, $reverse, $_filter, $rByUid, $_cacheResult);
			$sortResult = $_sortResult['match']->ids;
			//$modseq = $_sortResult['modseq'];
			//error_log(__METHOD__.' ('.__LINE__.') '.'Modsequence:'.$modseq);
			if (self::$debug||self::$debugTimes) self::logRunTimes($starttime,null,' call getSortedList for Folder:'.$_folderName.' Filter:'.array2string($_filter).' Ids:'.array2string($_thisUIDOnly),__METHOD__.' ('.__LINE__.') ');

			if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '.array2string($sortResult));
			#$this->icServer->setDebug(false);
			#print "</pre>";
			// nothing found
			if(!is_array($sortResult) || empty($sortResult)) {
				$retValue = array();
				$retValue['info']['total']	= 0;
				$retValue['info']['first']	= 0;
				$retValue['info']['last']	= 0;
				return $retValue;
			}

			$total = $_sortResult['count'];
			#_debug_array($sortResult);
			#_debug_array(array_slice($sortResult, -5, -2));
			//error_log("REVERSE: $reverse");
			if($reverse === true) {
				if  ($_startMessage<=$total)
				{
					$startMessage = $_startMessage-1;
				}
				else
				{
					//error_log(__METHOD__.' ('.__LINE__.') '.' Start:'.$_startMessage.' NumberOfMessages:'.$_numberOfMessages.' Total:'.$total);
					if ($_startMessage+$_numberOfMessages>$total)
					{
						$numberOfMessages = $total%$_numberOfMessages;
						//$numberOfMessages = abs($_startMessage-$total-1);
						if ($numberOfMessages>0 && $numberOfMessages<=$_numberOfMessages) $_numberOfMessages = $numberOfMessages;
						//error_log(__METHOD__.' ('.__LINE__.') '.' Start:'.$_startMessage.' NumberOfMessages:'.$_numberOfMessages.' Total:'.$total);
					}
					$startMessage=($total-$_numberOfMessages)-1;
					//$retValue['info']['first'] = $startMessage;
					//$retValue['info']['last'] = $total;

				}
				if ($startMessage+$_numberOfMessages>$total)
				{
					$_numberOfMessages = $_numberOfMessages-($total-($startMessage+$_numberOfMessages));
					//$retValue['info']['first'] = $startMessage;
					//$retValue['info']['last'] = $total;
				}
				if($startMessage > 0) {
					if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '.' StartMessage:'.(-($_numberOfMessages+$startMessage)).', '.-$startMessage.' Number of Messages:'.count($sortResult));
					$sortResult = array_slice($sortResult, -($_numberOfMessages+$startMessage), -$startMessage);
				} else {
					if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '.' StartMessage:'.(-($_numberOfMessages+($_startMessage-1))).', AllTheRest, Number of Messages:'.count($sortResult));
					$sortResult = array_slice($sortResult, -($_numberOfMessages+($_startMessage-1)));
				}
				$sortResult = array_reverse($sortResult);
			} else {
				if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '.' StartMessage:'.($_startMessage-1).', '.$_numberOfMessages.' Number of Messages:'.count($sortResult));
				$sortResult = array_slice($sortResult, $_startMessage-1, $_numberOfMessages);
			}
			if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '.array2string($sortResult));
		}
		else
		{
			$sortResult = (array)$_thisUIDOnly;
			// we must return a total: if we return only certain UIDs, the total is the number of UIDs given
			$total = count($sortResult);
		}


		// fetch the data for the selected messages
		if (self::$debug||self::$debugTimes) $starttime = microtime(true);
		try
		{
			$uidsToFetch = new Horde_Imap_Client_Ids();
			$uidsToFetch->add($sortResult);

			$fquery = new Horde_Imap_Client_Fetch_Query();

			// Pre-cache the headers we want, 'fetchHeaders' is a label into the cache
			$fquery->headers('fetchHeaders',array(
				'DISPOSITION-NOTIFICATION-TO','RETURN-RECEIPT-TO','X-CONFIRM-READING-TO',
				'DATE','SUBJECT','FROM','TO','CC','BCC','REPLY-TO',
				'X-PRIORITY'
			),array(
				// Cache headers, we'll look at them below
				'cache' => true,//$_cacheResult,
				// Set peek so messages are not flagged as read
				'peek' => true
			));
			$fquery->size();
			$fquery->structure();
			$fquery->flags();
			$fquery->imapDate();// needed to ensure getImapDate fetches the internaldate, not the current time
			// if $_fetchPreviews is activated fetch part of the messages too
			if ($_fetchPreviews) $fquery->fullText(array('peek'=>true,'length'=>((int)$_fetchPreviews<5000?5000:$_fetchPreviews),'start'=>0));
			$headersNew = $this->icServer->fetch($_folderName, $fquery, array(
				'ids' => $uidsToFetch,
			));
			//error_log(__METHOD__.' ('.__LINE__.') '.array2string($headersNew->ids()));
		}
		catch (\Exception $e)
		{
			$headersNew = array();
			$sortResult = array();
		}
		if (self::$debug||self::$debugTimes)
		{
			self::logRunTimes($starttime,null,'HordeFetch: for Folder:'.$_folderName.' Filter:'.array2string($_filter),__METHOD__.' ('.__LINE__.') ');
			if (self::$debug)
			{
				$queryString = implode(',', $sortResult);
				error_log(__METHOD__.' ('.__LINE__.') '.' Query:'.$queryString.' Result:'.array2string($headersNew));
			}
		}

		$cnt = 0;

		foreach((array)$sortResult as $uid) {
			$sortOrder[$uid] = $cnt++;
		}

		$count = 0;
		if (is_object($headersNew)) {
			if (self::$debug||self::$debugTimes) $starttime = microtime(true);
			foreach($headersNew->ids() as $id) {
				$_headerObject = $headersNew->get($id);
				//error_log(__METHOD__.' ('.__LINE__.') '.array2string($_headerObject));
				$headerObject = array();
				$bodyPreview = null;
				$uid = $headerObject['UID']= ($_headerObject->getUid()?$_headerObject->getUid():$id);
				$headerObject['MSG_NUM'] = $_headerObject->getSeq();
				$headerObject['SIZE'] = $_headerObject->getSize();
				$headerObject['INTERNALDATE'] = $_headerObject->getImapDate();

					// Get already cached headers, 'fetchHeaders' is a label matchimg above
				$headerForPrio = self::headers2array($_headerObject->getHeaders('fetchHeaders',Horde_Imap_Client_Data_Fetch::HEADER_PARSE));
				// Try to fetch header with key='' as some servers might have no fetchHeaders index. e.g. yandex.com
				if (empty($headerForPrio)) $headerForPrio = self::headers2array($_headerObject->getHeaders('',Horde_Imap_Client_Data_Fetch::HEADER_PARSE));
				//fetch the fullMsg part if all conditions match to be available in case $_headerObject->getHeaders returns
				//nothing worthwhile (as it does for googlemail accounts, when preview is switched on
				if ($_fetchPreviews)
				{
					// on enabled preview $bodyPreview is needed lateron. fetched here, for fallback-reasons
					// in case of failed Header-Retrieval
					$bodyPreview = $_headerObject->getFullMsg();
					if (empty($headerForPrio)||(is_array($headerForPrio)&&count($headerForPrio)===1&&$headerForPrio['']))
					{
						$length = strpos($bodyPreview, Horde_Mime_Part::RFC_EOL.Horde_Mime_Part::RFC_EOL);
						if ($length===false) $length = strlen($bodyPreview);
						$headerForPrio = self::headers2array(Horde_Mime_Headers::parseHeaders(substr($bodyPreview, 0,$length)));
					}
				}
				$headerForPrio = array_change_key_case($headerForPrio, CASE_UPPER);
				if (self::$debug) {
					error_log(__METHOD__.' ('.__LINE__.') '.array2string($_headerObject).'UID:'.$_headerObject->getUid().' Size:'.$_headerObject->getSize().' Date:'.$_headerObject->getImapDate().'/'.DateTime::to($_headerObject->getImapDate(),'Y-m-d H:i:s'));
					error_log(__METHOD__.' ('.__LINE__.') '.array2string($headerForPrio));
				}
				// message deleted from server but cache still reporting its existence ; may happen on QRESYNC with No permanent modsequences
				if (empty($headerForPrio))
				{
					$total--;
					continue;
				}
				if ( isset($headerForPrio['DISPOSITION-NOTIFICATION-TO']) ) {
					$headerObject['DISPOSITION-NOTIFICATION-TO'] = Mail\AddressList::decode_header(trim($headerForPrio['DISPOSITION-NOTIFICATION-TO']));
				} else if ( isset($headerForPrio['RETURN-RECEIPT-TO']) ) {
					$headerObject['DISPOSITION-NOTIFICATION-TO'] = Mail\AddressList::decode_header(trim($headerForPrio['RETURN-RECEIPT-TO']));
				} else if ( isset($headerForPrio['X-CONFIRM-READING-TO']) ) {
					$headerObject['DISPOSITION-NOTIFICATION-TO'] = Mail\AddressList::decode_header(trim($headerForPrio['X-CONFIRM-READING-TO']));
				} /*else $sent_not = "";*/
				//error_log(__METHOD__.' ('.__LINE__.') '.array2string($headerObject));
				$headerObject['DATE'] = $headerForPrio['DATE'];
				$headerObject['SUBJECT'] = is_array($headerForPrio['SUBJECT'] ?? null) ? $headerForPrio['SUBJECT'][0] : ($headerForPrio['SUBJECT']??null);
				$headerObject['FROM'] = (array)($headerForPrio['FROM']?:($headerForPrio['REPLY-TO']?:$headerForPrio['RETURN-PATH']));
				$headerObject['TO'] = (array)($headerForPrio['TO'] ?? []);
				$headerObject['CC'] = isset($headerForPrio['CC'])?(array)$headerForPrio['CC']:array();
				$headerObject['BCC'] = isset($headerForPrio['BCC'])?(array)$headerForPrio['BCC']:array();
				$headerObject['REPLY-TO'] = isset($headerForPrio['REPLY-TO'])?(array)$headerForPrio['REPLY-TO']:array();
				$headerObject['PRIORITY'] = $headerForPrio['X-PRIORITY']??null;
				foreach (array('FROM','TO','CC','BCC','REPLY-TO') as $key)
				{
					$address = array();
					foreach ($headerObject[$key] as $k => $ad)
					{
						//the commented section below IS a simplified version of the section "make sure ..."
						/*
						if (stripos($ad,'@')===false)
						{
							$remember=$k;
						}
						else
						{
							$address[] = (isset($remember)?$headerObject[$key][$remember].' ':'').$ad;
							$remember=null;
						}
						*/
						// make sure addresses are real emailaddresses one by one in the array as expected
						$rfcAddr = self::parseAddressList($ad); // does some fixing of known problems too
						foreach ($rfcAddr as $_rfcAddr)
						{
							if (!$_rfcAddr->valid)	continue; // skip. not a valid address
							$address[] = imap_rfc822_write_address($_rfcAddr->mailbox,$_rfcAddr->host,$_rfcAddr->personal);
						}
					}
					$headerObject[$key] = $address;
				}
				$headerObject['FLAGS'] = $_headerObject->getFlags();
				$headerObject['BODYPREVIEW']=null;
				// this section fetches part of the message-body (if enabled) for some kind of preview
				// if we fail to succeed, we fall back to the retrieval of the message-body with
				// fetchPartContents (see below, when we iterate over the structure to determine the
				// existance (and the details) for attachments)
				if ($_fetchPreviews)
				{
					// $bodyPreview is populated at the beginning of the loop, as it may be
					// needed to parse the Headers of the Message
					if (empty($bodyPreview)) $bodyPreview = $_headerObject->getFullMsg();
					//error_log(__METHOD__.' ('.__LINE__.') '.array2string($bodyPreview));
					$base = Horde_Mime_Part::parseMessage($bodyPreview);
					foreach($base->partIterator() as $part)
					{
						//error_log(__METHOD__.__LINE__.'Part:'.$part->getPrimaryType());
						if (empty($headerObject['BODYPREVIEW'])&&$part->getPrimaryType()== 'text')
						{
							$charset = $part->getContentTypeParameter('charset');
							$buffer = Mail\Html::convertHTMLToText($part->toString(array(
												'encode' => Horde_Mime_Part::ENCODE_BINARY,	// otherwise we cant recode charset
											)), $charset, 'utf-8');
							$headerObject['BODYPREVIEW']=trim(str_replace(array("\r\n","\r","\n"),' ',mb_substr(Translation::convert_jsonsafe($buffer),0,((int)$_fetchPreviews<300?300:$_fetchPreviews))));
						} elseif (empty($headerObject['BODYPREVIEW'])&&$part->getPrimaryType()== 'multipart')
						{
							//error_log(__METHOD__.' ('.__LINE__.') '.array2string($part));
						}
					}
					//error_log(__METHOD__.' ('.__LINE__.') '.array2string($headerObject['BODYPREVIEW']));
				}
				$mailStructureObject = $_headerObject->getStructure();
				//error_log(__METHOD__.' ('.__LINE__.') '.array2string($headerObject));
				//error_log(__METHOD__.' ('.__LINE__.') '.' MimeMap:'.array2string($mailStructureObject->contentTypeMap()));
				//foreach ($_headerObject->getStructure()->getParts() as $p => $part)
				$headerObject['ATTACHMENTS']=null;
				$skipParts=array();
				$messageMimeType='';
				foreach ($mailStructureObject->contentTypeMap() as $mime_id => $mime_type)
				{
					if ($mime_id==0 || $messageMimeType==='') $messageMimeType = $mime_type;
					$part = $mailStructureObject->getPart($mime_id);
					$partdisposition = $part->getDisposition();
					$partPrimaryType = $part->getPrimaryType();
					// this section fetches the body for the purpose of previewing a few lines
					// drawback here it is talking to the mailserver for each mail thus consuming
					// more time than expected; so we call this section only when there is no
					// bodypreview could be found (multipart/....)
					if ($_fetchPreviews && empty($headerObject['BODYPREVIEW'])&&($partPrimaryType == 'text') &&
						((intval($mime_id) === 1) || !$mime_id) &&
						($partdisposition !== 'attachment')) {
							$_structure=$part;
							try {
								$this->fetchPartContents($uid, $_structure, false,true);
								$headerObject['BODYPREVIEW']=trim(str_replace(array("\r\n","\r","\n"),' ',mb_substr(Mail\Html::convertHTMLToText($_structure->getContents()),0,((int)$_fetchPreviews<300?300:$_fetchPreviews))));
								$charSet = $part->getCharset();
								// check if client set a wrong charset and content is utf-8 --> use utf-8
								if (strtolower($charSet) !='utf-8' && preg_match('//u', $headerObject['BODYPREVIEW']))
								{
									$charSet = 'UTF-8';
								}
								// add line breaks to $bodyParts
								//error_log(__METHOD__.' ('.__LINE__.') '.' Charset:'.$bodyParts[$i]['charSet'].'->'.$bodyParts[$i]['body']);
								$headerObject['BODYPREVIEW']  = Translation::convert_jsonsafe($headerObject['BODYPREVIEW'], $charSet);
								//error_log(__METHOD__.__LINE__.$headerObject['BODYPREVIEW']);
							}
							catch (\Exception $e) {
								// mail probably has no text-part
							}
					}
					//error_log(__METHOD__.' ('.__LINE__.') '.' Uid:'.$uid.'->'.$mime_id.' Disp:'.$partdisposition.' Type:'.$partPrimaryType);
					$cid = $part->getContentId();
					if (empty($partdisposition) && $partPrimaryType != 'multipart' && $partPrimaryType != 'text')
					{
						// the presence of an cid does not necessarily indicate its inline. it may lack the needed
						// link to show the image. Considering this: we "list" everything that matches the above criteria
						// as attachment in order to not loose/miss information on our data
						$partdisposition='attachment';//($partPrimaryType == 'image'&&!empty($cid)?'inline':'attachment');
					}
					if ($mime_type=='message/rfc822')
					{
						//error_log(__METHOD__.' ('.__LINE__.') '.' Uid:'.$uid.'->'.$mime_id.':'.array2string($part->contentTypeMap()));
						foreach($part->contentTypeMap() as $sub_id => $sub_type) { if ($sub_id != $mime_id) $skipParts[$sub_id] = $sub_type;}
					}
					//error_log(__METHOD__.' ('.__LINE__.') '.' Uid:'.$uid.'->'.$mime_id.' Disp:'.$partdisposition.' Type:'.$partPrimaryType.' Skip:'.array2string($skipParts));
					if (array_key_exists($mime_id,$skipParts)) continue;
					if ($partdisposition=='attachment' ||
						($partdisposition=='inline'&&$partPrimaryType == 'image'&&$mime_type=='image/tiff') || // as we are not able to display tiffs
						($partdisposition=='inline'&&$partPrimaryType == 'image'&&empty($cid)) ||
						($partdisposition=='inline' && $partPrimaryType != 'image' && $partPrimaryType != 'multipart' && $partPrimaryType != 'text'))
					{
						$headerObject['ATTACHMENTS'][$mime_id]=$part->getAllDispositionParameters();
						$headerObject['ATTACHMENTS'][$mime_id]['mimeType']=$mime_type;
						$headerObject['ATTACHMENTS'][$mime_id]['uid']=$uid;
						$headerObject['ATTACHMENTS'][$mime_id]['cid'] = $cid;
						$headerObject['ATTACHMENTS'][$mime_id]['partID']=$mime_id;
						if (!isset($headerObject['ATTACHMENTS'][$mime_id]['name']))
						{
							$headerObject['ATTACHMENTS'][$mime_id]['name']= self::attachmentName($part);
						}
						if (!strcasecmp($headerObject['ATTACHMENTS'][$mime_id]['name'],'winmail.dat') ||
							$headerObject['ATTACHMENTS'][$mime_id]['mimeType']=='application/ms-tnef')
						{
							$headerObject['ATTACHMENTS'][$mime_id]['is_winmail'] = true;
						}
						//error_log(__METHOD__.' ('.__LINE__.') '.' PartDisposition:'.$mime_id.'->'.array2string($part->getName()));
						//error_log(__METHOD__.' ('.__LINE__.') '.' PartDisposition:'.$mime_id.'->'.array2string($part->getAllDispositionParameters()));
						//error_log(__METHOD__.' ('.__LINE__.') '.' Attachment:'.$mime_id.'->'.array2string($headerObject['ATTACHMENTS'][$mime_id]));
					}
				}
				//error_log(__METHOD__.' ('.__LINE__.') '.' FindBody (plain):'.array2string($mailStructureObject->findBody('plain')));
				//error_log(__METHOD__.' ('.__LINE__.') '.' FindBody (html):'.array2string($mailStructureObject->findBody('html')));
				//if($count == 0) error_log(__METHOD__.array2string($headerObject));
				if (empty($headerObject['UID'])) continue;
				//$uid = ($rByUid ? $headerObject['UID'] : $headerObject['MSG_NUM']);
				// make dates like "Mon, 23 Apr 2007 10:11:06 UT" working with strtotime
				if(substr($headerObject['DATE'],-2) === 'UT') {
					$headerObject['DATE'] .= 'C';
				}
				if(substr($headerObject['INTERNALDATE'],-2) === 'UT') {
					$headerObject['INTERNALDATE'] .= 'C';
				}
				//error_log(__METHOD__.' ('.__LINE__.') '.' '.$headerObject['SUBJECT'].'->'.$headerObject['DATE'].'<->'.$headerObject['INTERNALDATE'] .'#');
				//error_log(__METHOD__.' ('.__LINE__.') '.' '.$this->decode_subject($headerObject['SUBJECT']).'->'.$headerObject['DATE']);
				if (isset($headerObject['ATTACHMENTS']) && count($headerObject['ATTACHMENTS'])) foreach ($headerObject['ATTACHMENTS'] as &$a) { $retValue['header'][$sortOrder[$uid]]['attachments'][]=$a;}
				$retValue['header'][$sortOrder[$uid]]['subject']	= $this->decode_subject($headerObject['SUBJECT']);
				$retValue['header'][$sortOrder[$uid]]['size'] 		= $headerObject['SIZE'];
				$retValue['header'][$sortOrder[$uid]]['date']		= self::_strtotime(($headerObject['DATE']&&!($headerObject['DATE']=='NIL')?$headerObject['DATE']:$headerObject['INTERNALDATE']),'ts',true);
				$retValue['header'][$sortOrder[$uid]]['internaldate']= self::_strtotime($headerObject['INTERNALDATE'],'ts',true);
				$retValue['header'][$sortOrder[$uid]]['mimetype']	= $messageMimeType;
				$retValue['header'][$sortOrder[$uid]]['id']		= $headerObject['MSG_NUM'];
				$retValue['header'][$sortOrder[$uid]]['uid']		= $headerObject['UID'];
				$retValue['header'][$sortOrder[$uid]]['bodypreview']		= $headerObject['BODYPREVIEW'];
				$retValue['header'][$sortOrder[$uid]]['priority']		= ($headerObject['PRIORITY']?$headerObject['PRIORITY']:3);
				$retValue['header'][$sortOrder[$uid]]['smimeType']		= Mail\Smime::getSmimeType($mailStructureObject);
				//error_log(__METHOD__.' ('.__LINE__.') '.' '.array2string($retValue['header'][$sortOrder[$uid]]));
				if (isset($headerObject['DISPOSITION-NOTIFICATION-TO'])) $retValue['header'][$sortOrder[$uid]]['disposition-notification-to'] = $headerObject['DISPOSITION-NOTIFICATION-TO'];
				if (!empty($headerObject['FLAGS'])) {
					$retValue['header'][$sortOrder[$uid]] = array_merge($retValue['header'][$sortOrder[$uid]],self::prepareFlagsArray($headerObject));
				}
				//error_log(__METHOD__.' ('.__LINE__.') '.$headerObject['SUBJECT'].'->'.array2string($_headerObject->getEnvelope()->__get('from')));
				if(!empty($headerObject['FROM'][0])) {
					$retValue['header'][$sortOrder[$uid]]['sender_address'] = Mail\AddressList::decode_header($headerObject['FROM'][0],true);
					if (count($headerObject['FROM'])>1)
					{
						$ki=0;
						foreach($headerObject['FROM'] as $k => $add)
						{
							if ($k==0) continue;
							$retValue['header'][$sortOrder[$uid]]['additional_from_addresses'][$ki] = Mail\AddressList::decode_header($add,true);
							$ki++;
						}
					}
				}
				if(!empty($headerObject['REPLY-TO'][0])) {
					$retValue['header'][$sortOrder[$uid]]['reply_to_address'] = Mail\AddressList::decode_header($headerObject['REPLY-TO'][0],true);
				}
				if(!empty($headerObject['TO'][0])) {
					$retValue['header'][$sortOrder[$uid]]['to_address'] = Mail\AddressList::decode_header($headerObject['TO'][0],true);
					if (count($headerObject['TO'])>1)
					{
						$ki=0;
						foreach($headerObject['TO'] as $k => $add)
						{
							if ($k==0) continue;
							//error_log(__METHOD__.' ('.__LINE__.') '."-> $k:".array2string($add));
							$retValue['header'][$sortOrder[$uid]]['additional_to_addresses'][$ki] = Mail\AddressList::decode_header($add,true);
							//error_log(__METHOD__.' ('.__LINE__.') '.array2string($retValue['header'][$sortOrder[$uid]]['additional_to_addresses'][$ki]));
							$ki++;
						}
					}
				}
				if(!empty($headerObject['CC'])) {
					$ki=0;
					foreach($headerObject['CC'] as $k => $add)
					{
						//error_log(__METHOD__.' ('.__LINE__.') '."-> $k:".array2string($add));
						$retValue['header'][$sortOrder[$uid]]['cc_addresses'][$ki] = Mail\AddressList::decode_header($add,true);
						//error_log(__METHOD__.' ('.__LINE__.') '.array2string($retValue['header'][$sortOrder[$uid]]['additional_to_addresses'][$ki]));
						$ki++;
					}
				}
				if(!empty($headerObject['BCC'])) {
					$ki=0;
					foreach($headerObject['BCC'] as $k => $add)
					{
						//error_log(__METHOD__.' ('.__LINE__.') '."-> $k:".array2string($add));
						$retValue['header'][$sortOrder[$uid]]['bcc_addresses'][$ki] = Mail\AddressList::decode_header($add,true);
						//error_log(__METHOD__.' ('.__LINE__.') '.array2string($retValue['header'][$sortOrder[$uid]]['additional_to_addresses'][$ki]));
						$ki++;
					}
				}
				//error_log(__METHOD__.' ('.__LINE__.') '.array2string($retValue['header'][$sortOrder[$uid]]));

				$count++;
			}
			if (self::$debug||self::$debugTimes) self::logRunTimes($starttime,null,' fetching Headers and stuff for Folder:'.$_folderName,__METHOD__.' ('.__LINE__.') ');
			//self::$debug=false;
			// sort the messages to the requested displayorder
			if(is_array($retValue['header'])) {
				$countMessages = $total;
				if (isset($_filter['range'])) $countMessages = self::$folderStatusCache[$this->profileID][$_folderName]['messages'];
				ksort($retValue['header']);
				$retValue['info']['total']	= $total;
				//if ($_startMessage>$total) $_startMessage = $total-($count-1);
				$retValue['info']['first']	= $_startMessage;
				$retValue['info']['last']	= $_startMessage + $count - 1 ;
				return $retValue;
			} else {
				$retValue = array();
				$retValue['info']['total']	= 0;
				$retValue['info']['first']	= 0;
				$retValue['info']['last']	= 0;
				return $retValue;
			}
		} else {
			if ($headersNew == null && empty($_thisUIDOnly)) error_log(__METHOD__." -> retrieval of Message Details to Query $queryString failed: ".print_r($headersNew,TRUE));
			$retValue = array();
			$retValue['info']['total']  = 0;
			$retValue['info']['first']  = 0;
			$retValue['info']['last']   = 0;
			return $retValue;
		}
	}

	/**
	 * static function prepareFlagsArray
	 * prepare headerObject to return some standardized array to tell which flags are set for a message
	 * @param array $headerObject  - array to process, a full return array from icServer->getSummary
	 * @return array array of flags
	 */
	static function prepareFlagsArray($headerObject)
	{
		if (is_array($headerObject['FLAGS'])) $headerFlags = array_map('strtolower',$headerObject['FLAGS']);
		$retValue = array();
		$retValue['recent']		= in_array('\\recent', $headerFlags);
		$retValue['flagged']	= in_array('\\flagged', $headerFlags);
		$retValue['answered']	= in_array('\\answered', $headerFlags);
		$retValue['forwarded']   = in_array('$forwarded', $headerFlags);
		$retValue['deleted']	= in_array('\\deleted', $headerFlags);
		$retValue['seen']		= in_array('\\seen', $headerFlags);
		$retValue['draft']		= in_array('\\draft', $headerFlags);
		$retValue['mdnsent']	= in_array('$mdnsent', $headerFlags)||in_array('mdnsent', $headerFlags);
		$retValue['mdnnotsent']	= in_array('$mdnnotsent', $headerFlags)||in_array('mdnnotsent', $headerFlags);
		$retValue['label1']   = in_array('$label1', $headerFlags);
		$retValue['label2']   = in_array('$label2', $headerFlags);
		$retValue['label3']   = in_array('$label3', $headerFlags);
		$retValue['label4']   = in_array('$label4', $headerFlags);
		$retValue['label5']   = in_array('$label5', $headerFlags);
		$retValue['customFlag1'] = in_array('$customflag1', $headerFlags);
		$retValue['customFlag2'] = in_array('$customflag2', $headerFlags);
		$retValue['customFlag3'] = in_array('$customflag3', $headerFlags);
		$retValue['customFlag4'] = in_array('$customflag4', $headerFlags);
		$retValue['customFlag5'] = in_array('$customflag5', $headerFlags);
		$retValue['keywords'] = array();
		foreach (array_keys(Mail\CustomLabels::getCustomLabels()) as $id)
		{
			$keyword = Mail\CustomLabels::validateKeyword($id);
			if (in_array('$'.$keyword, $headerFlags))
			{
				$retValue['keywords'][$id] = true;
			}
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.$headerObject['SUBJECT'].':'.array2string($retValue));
		return $retValue;
	}

	/**
	 * JMAP keyword => real IMAP flag string, for building a prepareFlagsArray()-compatible
	 * 'FLAGS' list from a JMAP Email's keywords - mirrors JmapShim::importKeywordToFlag()'s
	 * mapping (kept separate rather than reusing that private method, to avoid a cross-class
	 * visibility change for this).
	 */
	private const JMAP_KEYWORD_TO_FLAG = [
		'$seen' => '\\Seen', '$answered' => '\\Answered', '$flagged' => '\\Flagged', '$draft' => '\\Draft',
		'$forwarded' => '$Forwarded', '$mdnsent' => 'MDNSent', '$mdnnotsent' => 'MDNnotSent',
	];

	/**
	 * $_flag (flagMessages()'s first param) => [JMAP keyword, set-or-unset]
	 */
	private const JMAP_FLAG_KEYWORDS = [
		'flagged' => ['$flagged', true],	// 'unflagged' is handled separately in jmapFlagMessages(), it also clears the custom flags
		'read' => ['$seen', true], 'seen' => ['$seen', true],
		'unread' => ['$seen', false], 'unseen' => ['$seen', false],
		'answered' => ['$answered', true], 'forwarded' => ['$forwarded', true],
		'mdnsent' => ['$mdnsent', true], 'mdnnotsent' => ['$mdnnotsent', true],
		'label1' => ['$label1', true], 'labelone' => ['$label1', true],
		'label2' => ['$label2', true], 'labeltwo' => ['$label2', true],
		'label3' => ['$label3', true], 'labelthree' => ['$label3', true],
		'label4' => ['$label4', true], 'labelfour' => ['$label4', true],
		'label5' => ['$label5', true], 'labelfive' => ['$label5', true],
	];

	/**
	 * Recognize a message-id (or list of them) as coming from a JMAP-native path (this class's
	 * own jmapSortedList()/jmapHeaders()) - a real JMAP Email.id is an opaque, non-numeric
	 * string, never a plain IMAP UID. Same "numeric = classic, opaque string = JMAP" dispatch
	 * Mail\Imap\Jmap::splitRowID() already uses.
	 *
	 * @param mixed $_messageUID
	 * @return string[]|null null = not JMAP-native (numeric UID(s), 'all', or a
	 *  Horde_Imap_Client_Ids object) - caller should use the classic path
	 */
	private function jmapMessageIds($_messageUID) : ?array
	{
		if (is_object($_messageUID) || $_messageUID === 'all' || $_messageUID === null || $_messageUID === '')
		{
			return null;
		}
		$ids = is_array($_messageUID) ? array_values($_messageUID) : [$_messageUID];
		foreach ($ids as $id)
		{
			if ($id === '' || $id === null || is_numeric($id))
			{
				return null;
			}
		}
		return $ids;
	}

	/**
	 * Resolve an opaque JMAP Email.id (or array of them) to real IMAP UID(s), for the classic
	 * fallback branch of a getMessageHeader()/getMessageRawHeader()/getMessageRawBody()/
	 * getMessageBody()/getMessageAttachments()/getAttachment()/getMessageEnvelope() call whose
	 * JMAP-native attempt bailed for a reason unrelated to the id itself (a sub-part request, a
	 * text/calendar part, a TNEF attachment, an unsupported $_htmlOptions, ...).
	 *
	 * Without this, the classic body would receive the same opaque id it was given -
	 * Horde_Imap_Client_Ids silently treats a non-numeric id as an empty id set rather than
	 * erroring, so the "fallback" would silently return wrong (empty) data instead of a real
	 * fallback result. Only ever does real IMAP work in this rare bail case - every other
	 * (successful JMAP, or already-classic-numeric) call path never reaches this.
	 *
	 * @param mixed $_uid single id, array of ids, or already non-JMAP (returned unchanged if so)
	 * @param string $_folder real IMAP folder path the message is in
	 * @return mixed same shape as $_uid, opaque ids replaced by their real UID where resolvable
	 */
	private function jmapResolveUid($_uid, string $_folder)
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || ($ids = $this->jmapMessageIds($_uid)) === null)
		{
			return $_uid;
		}
		$resolved = [];
		foreach ($ids as $id)
		{
			$uid = $this->icServer->emailId2uidByPath($id, $_folder);
			if ($uid !== null)
			{
				$resolved[] = $uid;
			}
		}
		if (!$resolved)
		{
			return $_uid;	// couldn't resolve anything - let classic's own not-found handling apply
		}
		return is_array($_uid) ? $resolved : $resolved[0];
	}

	/**
	 * Build a prepareFlagsArray()-compatible 'FLAGS' list from a JMAP Email's keywords object.
	 *
	 * @param array<string,bool> $keywords
	 * @return string[] real IMAP-style flag strings, e.g. ['\\Seen', '$label1']
	 */
	private function jmapFlagsFromKeywords(array $keywords) : array
	{
		$flags = [];
		foreach ($keywords as $keyword => $set)
		{
			if (!$set)
			{
				continue;
			}
			$keyword = strtolower($keyword);
			if (isset(self::JMAP_KEYWORD_TO_FLAG[$keyword]))
			{
				$flags[] = self::JMAP_KEYWORD_TO_FLAG[$keyword];
			}
			elseif (str_starts_with($keyword, '$label') || str_starts_with($keyword, '$customflag'))
			{
				$flags[] = $keyword;
			}
		}
		return $flags;
	}

	/**
	 * Translate getSortedList()'s $_sort param to a JMAP Email/query sort property - only the
	 * plain "by date" sort is supported, everything else (from/to/subject/size sort) falls back
	 * to the classic path.
	 *
	 * @param mixed $_sort
	 * @return ?string null = unsupported
	 */
	private function jmapSortProperty($_sort) : ?string
	{
		if (is_numeric($_sort))
		{
			return (int)$_sort === 0 ? 'sentAt' : null;
		}
		return strtoupper((string)$_sort) === 'DATE' ? 'sentAt' : null;
	}

	/**
	 * Translate a narrow subset of getSortedList()'s $_filter shape (status-keyword list + at
	 * most one TO/FROM/SUBJECT/BODY/TEXT text search, nothing else - no date ranges, no
	 * OR-combinations, no category filter) into JMAP FilterCondition objects.
	 *
	 * This deliberately does NOT attempt to cover createIMAPFilter()'s full filter language - it
	 * only needs to recognize tracker_mailhandler::check_mail()'s actual ['status' =>
	 * ['UNSEEN','UNDELETED'], 'type' => 'TO', 'string' => ...] shape (and similarly narrow
	 * shapes from other callers). Anything it doesn't recognize returns null so the caller falls
	 * back to the classic, fully-general IMAP search.
	 *
	 * @param array $_filter
	 * @return array[]|null null = not translatable
	 */
	private function jmapFilterConditions(array $_filter) : ?array
	{
		static $statusMap = [
			'SEEN' => ['hasKeyword' => '$seen'], 'UNSEEN' => ['notKeyword' => '$seen'],
			'ANSWERED' => ['hasKeyword' => '$answered'], 'UNANSWERED' => ['notKeyword' => '$answered'],
			'FLAGGED' => ['hasKeyword' => '$flagged'], 'UNFLAGGED' => ['notKeyword' => '$flagged'],
		];
		$conditions = [];
		foreach ((array)($_filter['status'] ?? []) as $status)
		{
			$status = is_string($status) ? strtoupper($status) : null;
			// no JMAP equivalent needed: Email/set destroy is immediate, nothing stays "\Deleted"
			if ($status === 'UNDELETED')
			{
				continue;
			}
			if ($status === null || !isset($statusMap[$status]))
			{
				return null;	// DELETED, a custom-label criterion, ... - not translated here
			}
			$conditions[] = $statusMap[$status];
		}
		if (!empty($_filter['string']))
		{
			static $fieldMap = ['TO' => 'to', 'FROM' => 'from', 'SUBJECT' => 'subject', 'BODY' => 'body', 'TEXT' => 'text'];
			$field = $fieldMap[strtoupper((string)($_filter['type'] ?? ''))] ?? null;
			if ($field === null)
			{
				return null;
			}
			$conditions[] = [$field => $_filter['string']];
		}
		foreach (array_keys($_filter) as $key)
		{
			if (!in_array($key, ['status', 'type', 'string'], true))
			{
				return null;	// range/date/cat_id/... not supported by this narrow translator
			}
		}
		return $conditions;
	}

	/**
	 * JMAP-native search/list for getSortedList()'s narrow, tracker-shaped subset of its filter
	 * language (see jmapFilterConditions()) - null (fall back to classic IMAP search) for
	 * anything outside that subset, a non-Stalwart connection, or on any JMAP failure.
	 *
	 * Unlike a numeric IMAP UID, the ids returned here are opaque JMAP Email.id strings - every
	 * downstream call using them (jmapHeaders(), jmapFlagMessages(), jmapDeleteMessages(), ...)
	 * recognizes that shape via jmapMessageIds() and stays JMAP-native too, with no UID
	 * translation ever happening (a real IMAP SEARCH would be needed for that translation - see
	 * the plan file for why doing it per-call would cost more than it saves).
	 *
	 * @return array{match:object,count:int}|null
	 */
	private function jmapSortedList($_folderName, $_sort, $_reverse, $_filter) : ?array
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || !is_array($_filter))
		{
			return null;
		}
		$conditions = $this->jmapFilterConditions($_filter);
		$sortProperty = $this->jmapSortProperty($_sort);
		if ($conditions === null || $sortProperty === null)
		{
			return null;
		}
		try
		{
			$ids = $this->icServer->jmapClient()->emailQuery($_folderName, $conditions, $sortProperty, !$_reverse);
			$match = new \stdClass();
			$match->ids = $ids;
			return ['match' => $match, 'count' => count($ids)];
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * JMAP-native header/flag fetch for getHeaders()'s "specific known id(s)" mode
	 * ($_thisUIDOnly set) - the shape tracker_mailhandler::process_message2() and
	 * mail_ui::displayMessage()'s meeting-invite path both use. Only a minimal field set is
	 * returned (subject, size, date, sender/to address, prepareFlagsArray()'s flag booleans) -
	 * enough for those callers, NOT a full replacement for the general listing branch
	 * ($_thisUIDOnly === null, used by mail_zpush/mail_hooks), which always stays classic.
	 *
	 * @return array{header:array[],info:array}|null
	 */
	private function jmapHeaders($_thisUIDOnly) : ?array
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || $_thisUIDOnly === null ||
			($ids = $this->jmapMessageIds($_thisUIDOnly)) === null)
		{
			return null;
		}
		try
		{
			$jmap = $this->icServer->jmapClient();
			$header = [];
			foreach (array_values($ids) as $i => $id)
			{
				$email = $jmap->emailGet($id, ['subject', 'keywords', 'size', 'receivedAt', 'from', 'to'], false);
				$row = self::prepareFlagsArray(['FLAGS' => $this->jmapFlagsFromKeywords($email['keywords'] ?? [])]);
				$row['uid'] = $id;
				$row['subject'] = $this->decode_subject($email['subject'] ?? '');
				$row['size'] = $email['size'] ?? null;
				$row['date'] = $row['internaldate'] = self::_strtotime($email['receivedAt'] ?? 'now', 'ts', true);
				$from = $email['from'][0] ?? null;
				if ($from)
				{
					$row['sender_address'] = empty($from['name']) ? $from['email'] : $from['name'].' <'.$from['email'].'>';
				}
				$to = $email['to'][0] ?? null;
				if ($to)
				{
					$row['to_address'] = empty($to['name']) ? $to['email'] : $to['name'].' <'.$to['email'].'>';
				}
				$header[$i] = $row;
			}
			return ['header' => $header, 'info' => ['total' => count($header), 'first' => 0, 'last' => count($header)]];
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * JMAP-native flag update via Email/set keywords patch - null (fall back to the classic
	 * per-UID IMAP STORE) for a non-Stalwart connection, a non-JMAP id (including 'all', which
	 * this doesn't attempt to translate to a JMAP-wide operation), or an unrecognized flag name.
	 *
	 * @param string|null $_folderID RowIdParts::$folderID (raw, un-resolved) of the row(s) being
	 *  flagged - decoded via Mail::decodeSharedMailboxId() to find the real owning accountId for a
	 *  mail:share-shared mailbox. A JMAP Email id is only unique WITHIN its own account (no RFC
	 *  8621 global-id guarantee), so without this, a shared mailbox's flag update either fails
	 *  with "Email/set update failed: {id:{type:notFound}}" (ticket Nordenham/irimod01, 2026-11-25)
	 *  or - worse - silently mutates an unrelated same-id message in the VIEWER's own account.
	 * @return bool|null null = not applicable, use the classic path
	 */
	private function jmapFlagMessages($_flag, $_messageUID, ?string $_folderID=null) : ?bool
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || ($ids = $this->jmapMessageIds($_messageUID)) === null)
		{
			return null;
		}
		$accountId = self::decodeSharedMailboxId($_folderID)['accountId'] ?? null;
		if ($_flag === 'unlabel')
		{
			$patch = [];
			foreach (['$label1', '$label2', '$label3', '$label4', '$label5'] as $keyword)
			{
				$patch['keywords/'.$keyword] = null;
			}
		}
		elseif ($_flag === 'unflagged')
		{
			// a colored custom flag implies $flagged, so clearing it must remove every colored keyword too
			$patch = [];
			foreach (['$flagged', '$customflag1', '$customflag2', '$customflag3', '$customflag4', '$customflag5'] as $keyword)
			{
				$patch['keywords/'.$keyword] = null;
			}
		}
		elseif (isset(self::JMAP_FLAG_KEYWORDS[$_flag]))
		{
			[$keyword, $set] = self::JMAP_FLAG_KEYWORDS[$_flag];
			$patch = ['keywords/'.$keyword => $set ? true : null];
		}
		else
		{
			return null;	// 'delete'/'undelete' (see jmapDeleteMessages()) or unrecognized - classic
		}
		try
		{
			$this->icServer->jmapClient()->emailSetKeywords($ids, $patch, $accountId);
			return true;
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return false;	// no classic fallback possible - $ids aren't real IMAP UIDs
		}
	}

	/**
	 * JMAP-native delete via Email/set (mailboxIds-move to Trash, or destroy for immediate
	 * removal) - null (fall back to the classic per-UID IMAP COPY+STORE+EXPUNGE) for a
	 * non-Stalwart connection or a non-JMAP id.
	 *
	 * @param string|null $_folderID RowIdParts::$folderID (raw, un-resolved) of the row(s) being
	 *  deleted - see jmapFlagMessages()'s own docblock for why this is needed for a mail:share-
	 *  shared mailbox. Non-null here always means a DIFFERENT (shared) account than the viewer's
	 *  own - see MailJmap.decodeSharedMailboxId()'s docblock (mail/js/jmap.ts): the client only
	 *  ever applies this encoding to a row that is NOT the viewer's own account.
	 * @return bool|null null = not applicable, use the classic path
	 */
	private function jmapDeleteMessages($_messageUID, $_folder, $_forceDeleteMethod, ?string $_folderID=null) : ?bool
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || ($ids = $this->jmapMessageIds($_messageUID)) === null)
		{
			return null;
		}
		$accountId = self::decodeSharedMailboxId($_folderID)['accountId'] ?? null;
		try
		{
			$deleteOptions = $_forceDeleteMethod !== 'no' && in_array($_forceDeleteMethod, ['move_to_trash', 'remove_immediately'], true)
				? $_forceDeleteMethod : ($this->mailPreferences['deleteOptions'] ?: 'move_to_trash');
			$trashFolder = $this->getTrashFolder();
			$jmap = $this->icServer->jmapClient();
			if ($deleteOptions === 'remove_immediately' ||
				(!empty($trashFolder) && strtolower((string)$_folder) === strtolower($trashFolder)))
			{
				$jmap->emailDestroy($ids, $accountId);
			}
			elseif (!empty($trashFolder))
			{
				if ($accountId !== null)
				{
					// shared mailbox -> the VIEWER's own Trash is always a cross-account move
					// (decodeSharedMailboxId() only ever returns non-null for a different account,
					// see this method's own docblock) - a plain Email/set mailboxIds patch can only
					// reference mailboxes within ONE account (RFC 8620 §1.2), so this needs
					// Email/copy (into the viewer's own Trash) + destroy-the-originals instead,
					// same split MailJmap.moveOrCopyIds() already does client-side (mail/js/jmap.ts)
					// - mirrored here for whatever reaches this PHP fallback path instead (eg.
					// "select all matching filter", or any JS-side failure/fallback).
					$targetMailboxId = $jmap->getMailboxId($trashFolder);
					if ($targetMailboxId === null)
					{
						return null;	// can't resolve own Trash - let classic try (will likely also fail)
					}
					$keywordsById = $jmap->emailKeywords($accountId, $ids);
					// copy first, destroy the originals only once every copy has succeeded - never
					// destroy-then-copy (same ordering MailJmap.moveOrCopyIds() uses, same residual
					// risk already accepted there: if destroy throws after a successful copy, eg.
					// the viewer losing "remove" rights on the shared mailbox mid-operation, the
					// caller's catch below reports failure even though a duplicate now exists in the
					// viewer's own Trash - preferred over the alternative (destroy-then-copy), which
					// could lose the message entirely on the same failure).
					$jmap->emailCopy($accountId, $ids, $targetMailboxId, $keywordsById);
					$jmap->emailDestroy($ids, $accountId);
				}
				else
				{
					$jmap->emailMove($ids, $trashFolder);
				}
			}
			else
			{
				return null;	// no trash folder known - handled classically (will likely also fail there)
			}
			return true;
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return false;	// no classic fallback possible - $ids aren't real IMAP UIDs
		}
	}

	/**
	 * JMAP-native move for moveMessages()'s same-account, real-move case (deleteAfterMove=true,
	 * no cross-account target) - reuses Api\Mail\Jmap::emailMove() (full mailboxIds replace).
	 * Copy-without-delete and cross-account moves are NOT translated here (both explicitly out
	 * of scope for this project - cross-account already needs fetch+append regardless of
	 * protocol, see [[mail-jmap-imap-shim]]) - null falls back to the classic implementation.
	 *
	 * @return bool|string[]|null null = not applicable, use the classic path
	 */
	private function jmapMoveMessages($_foldername, $_messageUID, $deleteAfterMove, $returnUIDs, $_sourceProfileID, $_targetProfileID)
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || !$deleteAfterMove ||
			($_sourceProfileID !== null && $_sourceProfileID !== $this->icServer->ImapServerId) ||
			($_targetProfileID !== null && $_targetProfileID !== $this->icServer->ImapServerId) ||
			($ids = $this->jmapMessageIds($_messageUID)) === null)
		{
			return null;
		}
		try
		{
			$this->icServer->jmapClient()->emailMove($ids, $_foldername);
			// a JMAP move keeps the same Email.id (unlike a real IMAP move, which always assigns a
			// new UID in the destination - see [[feedback-imap-uid-per-mailbox]]), so the "new" id
			// to hand back is simply the same one
			return $returnUIDs ? $ids : true;
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return false;	// no classic fallback possible - $ids aren't real IMAP UIDs
		}
	}

	/**
	 * Fetch the raw whole-message blob and slice it at the first blank line into header/body
	 * text - shared by the getMessageHeader()/getMessageRawHeader()/getMessageRawBody()
	 * JMAP-native paths below, mirroring the same technique MailJmap.fetchRawHeader() already
	 * uses client-side (mail/js/jmap.ts) for the "view header" feature.
	 *
	 * @return array{header:string,body:string}
	 * @throws Api\Exception
	 */
	private function jmapRawMessageParts(string $id, ?string $accountId=null) : array
	{
		$jmap = $this->icServer->jmapClient();
		$blobId = $jmap->emailGet($id, ['blobId'], false, $accountId)['blobId'] ??
			throw new Exception\AssertionFailed("Email '$id' has no blobId");
		$raw = $jmap->downloadBlob($blobId, 'message.eml', 'message/rfc822', $accountId);
		$pos = strpos($raw, "\r\n\r\n");
		$sepLen = 4;
		if ($pos === false)
		{
			$pos = strpos($raw, "\n\n");
			$sepLen = 2;
		}
		if ($pos === false)
		{
			return ['header' => $raw, 'body' => ''];
		}
		return ['header' => substr($raw, 0, $pos), 'body' => substr($raw, $pos + $sepLen)];
	}

	/**
	 * JMAP-native header fetch for getMessageHeader() - sub-part headers ($_partID set) are NOT
	 * translated here (JMAP's bodyStructure partId values aren't guaranteed to match the classic
	 * dotted IMAP mime-id scheme callers pass in) - null falls back to the classic path.
	 *
	 * @return array|Horde_Mime_Headers|null null = not applicable, use the classic path
	 */
	private function jmapGetMessageHeader($_uid, $_partID, $decode, ?string $accountId=null)
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || ($_partID !== null && $_partID !== '') ||
			($ids = $this->jmapMessageIds($_uid)) === null || count($ids) !== 1)
		{
			return null;
		}
		try
		{
			$headers = Horde_Mime_Headers::parseHeaders($this->jmapRawMessageParts($ids[0], $accountId)['header']);
			if ($decode === 'object')
			{
				$headers->setUserAgent('EGroupware API '.$GLOBALS['egw_info']['server']['versions']['phpgwapi']);
				return $headers;
			}
			$retValue = array_change_key_case($headers->toArray(), CASE_UPPER);
			if (is_array($retValue['SUBJECT'] ?? null))
			{
				$retValue['SUBJECT'] = $retValue['SUBJECT'][count($retValue['SUBJECT'])-1];
			}
			if ($decode)
			{
				foreach ($retValue as $key => $rvV)
				{
					$retValue[$key] = Mail\AddressList::decode_header($rvV, in_array($key, ['FROM', 'TO', 'CC', 'BCC', 'SENDER', 'REPLY-TO']));
				}
			}
			return $retValue;
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * JMAP-native envelope fetch for getMessageEnvelope() - built on top of jmapGetMessageHeader()
	 * rather than a separate JMAP call, reshaping into the address-array envelope shape, the same
	 * way the classic method's own $_useHeaderInsteadOfEnvelope=true branch already does
	 * ($env->$v->addresses and this reshaping both produce RFC822-formatted "Name <email>"
	 * strings, so both of getMessageEnvelope()'s classic branches are shape-compatible enough to
	 * unify into one JMAP path here, regardless of which one the caller asked for).
	 *
	 * @return array|null null = not applicable, use the classic path
	 */
	private function jmapGetMessageEnvelope($_uid, $_partID, $decode) : ?array
	{
		$headers = $this->jmapGetMessageHeader($_uid, $_partID, true);
		if (!is_array($headers))
		{
			return null;
		}
		$newData = [
			'DATE' => $headers['DATE'] ?? null,
			'SUBJECT' => $decode ? Mail\AddressList::decode_header($headers['SUBJECT'] ?? '') : ($headers['SUBJECT'] ?? null),
			'MESSAGE_ID' => $headers['MESSAGE-ID'] ?? null,
		];
		foreach (['IN-REPLY-TO', 'REFERENCES', 'THREAD-TOPIC', 'THREAD-INDEX', 'LIST-ID', 'SIZE'] as $key)
		{
			if (isset($headers[$key]))
			{
				$newData[$key] = $headers[$key];
			}
		}
		foreach (['FROM', 'TO', 'CC', 'BCC', 'SENDER', 'REPLY-TO'] as $recipientType)
		{
			if (isset($headers[$recipientType]))
			{
				foreach (self::parseAddressList($headers[$recipientType]) as $singleAddress)
				{
					$newData[$recipientType][] = $singleAddress->personal ?
						imap_rfc822_write_address($singleAddress->mailbox, $singleAddress->host, $singleAddress->personal) :
						($singleAddress->host ? $singleAddress->mailbox.'@'.$singleAddress->host : $singleAddress->mailbox);
				}
			}
			elseif ($recipientType === 'SENDER' || $recipientType === 'REPLY-TO')
			{
				$newData[$recipientType] = $newData['FROM'] ?? [];
			}
			else
			{
				$newData[$recipientType] = [];
			}
		}
		return $newData;
	}

	/**
	 * JMAP-native raw header fetch for getMessageRawHeader() - same $_partID scope-limit as
	 * jmapGetMessageHeader().
	 *
	 * @return string|null null = not applicable, use the classic path
	 */
	private function jmapGetMessageRawHeader($_uid, $_partID) : ?string
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || ($_partID !== null && $_partID !== '') ||
			($ids = $this->jmapMessageIds($_uid)) === null || count($ids) !== 1)
		{
			return null;
		}
		try
		{
			return $this->jmapRawMessageParts($ids[0])['header'];
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * JMAP-native raw whole-message fetch for getMessageRawBody() - only the "whole message,
	 * non-streamed" mode is translated ($_partID==='', $_stream===false, tracker's and
	 * mail_compose's actual usage) - a specific body part or a stream result fall back to the
	 * classic path.
	 *
	 * @return string|null null = not applicable, use the classic path
	 */
	private function jmapGetMessageRawBody($_uid, $_partID, $_stream, ?string $accountId=null) : ?string
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || $_stream || ($_partID !== null && $_partID !== '') ||
			($ids = $this->jmapMessageIds($_uid)) === null || count($ids) !== 1)
		{
			return null;
		}
		try
		{
			$jmap = $this->icServer->jmapClient();
			$blobId = $jmap->emailGet($ids[0], ['blobId'], false, $accountId)['blobId'] ??
				throw new Exception\AssertionFailed("Email '{$ids[0]}' has no blobId");
			return $jmap->downloadBlob($blobId, 'message.eml', 'message/rfc822', $accountId);
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * Recursively check a JMAP bodyStructure for a text/calendar part - getMessageBody()'s JMAP
	 * path doesn't populate $calendar_part (meeting-invite detection), so it bails to the classic
	 * path whenever one is present rather than silently dropping that feature.
	 *
	 * Mirrors getMultipartMixed()'s own "case 'calendar':" check (disposition/size), which only
	 * treats an INLINE text/calendar part as a meeting invite, NOT an attached .ics file - a plain
	 * attached calendar file (eg. a travel-booking confirmation's journey .ics) is just a regular
	 * attachment the JMAP path already handles fine, and forcing the far more expensive classic
	 * server round-trip for it was both pointless and the (unrelated) root cause of a real "502
	 * Bad Gateway" bug: the classic path's CSP header, unlike the JMAP path's client-side one, is a
	 * real HTTP response header, and a large per-user allowExternalDomains allowlist can make it
	 * exceed a simple reverse-proxy's default header buffer (ticket #126491).
	 */
	private function jmapHasCalendarPart(array $structure) : bool
	{
		if (($structure['type'] ?? null) === 'text/calendar' &&
			($structure['disposition'] ?? null) !== 'attachment' &&
			($structure['size'] ?? 0) > 0)
		{
			return true;
		}
		foreach ($structure['subParts'] ?? [] as $sub)
		{
			if ($this->jmapHasCalendarPart($sub))
			{
				return true;
			}
		}
		return false;
	}

	/**
	 * JMAP-native body fetch for getMessageBody()'s plain "give me the text/html body" case -
	 * built from Email/get's textBody/htmlBody/bodyValues (already flattened/decoded server-side
	 * by JMAP, no need to walk bodyStructure the way the classic multipart-type-switch does).
	 * Bails to classic for: a specific sub-part request, a caller-supplied $_structure (they
	 * already did their own IMAP fetch), any $_htmlOptions other than the two tracker/mail_compose
	 * actually use, a message with no text/html body at all (e.g. a bare pdf/image - the classic
	 * path's $output_no_body echo-and-exit special case isn't replicated here), or a message
	 * containing a text/calendar part (meeting invites stay on the classic $calendar_part path).
	 *
	 * @return array[]|null null = not applicable, use the classic path
	 */
	private function jmapGetMessageBody($_uid, $_htmlOptions, $_partID, $_structure, ?string $accountId=null) : ?array
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || $_structure !== null ||
			($_partID !== null && $_partID !== '') ||
			!in_array($_htmlOptions, ['always_display', 'only_if_no_text'], true) ||
			($ids = $this->jmapMessageIds($_uid)) === null || count($ids) !== 1)
		{
			return null;
		}
		try
		{
			$jmap = $this->icServer->jmapClient();
			$email = $jmap->emailGet($ids[0], ['bodyStructure', 'textBody', 'htmlBody', 'bodyValues'], true, $accountId);
			if ($this->jmapHasCalendarPart($email['bodyStructure'] ?? []))
			{
				return null;
			}
			$textPart = $email['textBody'][0] ?? null;
			$htmlPart = $email['htmlBody'][0] ?? null;
			$preferHtml = $_htmlOptions === 'always_display';
			$chosen = $preferHtml ? ($htmlPart ?? $textPart) : ($textPart ?? $htmlPart);
			if ($chosen === null)
			{
				return null;	// no text/html body at all - let classic handle its special-case output
			}
			$isHtml = $chosen === $htmlPart && ($chosen['type'] ?? '') === 'text/html';
			return [[
				'body' => $email['bodyValues'][$chosen['partId']]['value'] ?? '',
				'mimeType' => $isHtml ? 'text/html' : 'text/plain',
				'charSet' => 'utf-8',
			]];
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * Detect if a JMAP attachments list contains anything requiring TNEF/winmail.dat unpacking -
	 * getMessageAttachments()'s classic resolveTNEF logic isn't replicated here, so bail to
	 * classic whenever one is present rather than silently returning it unpacked.
	 */
	private function jmapHasTnefAttachment(array $attachments) : bool
	{
		foreach ($attachments as $attachment)
		{
			if (($attachment['type'] ?? '') === 'application/ms-tnef' || !strcasecmp($attachment['name'] ?? '', 'winmail.dat'))
			{
				return true;
			}
		}
		return false;
	}

	/**
	 * JMAP-native attachment listing for getMessageAttachments() - mirrors
	 * EGroupware\Mail\Ui\AttachmentJmap::jmapAttachmentsToLegacy()'s existing mapping (Tier 1 work) almost exactly, since
	 * JMAP's "attachments" property already gives a flat, pre-classified list - no bodyStructure
	 * walking needed. Bails to classic for: a specific sub-part request, a caller-supplied
	 * $_structure, $fetchTextCalendar (not implemented here), or any TNEF/winmail.dat attachment
	 * present (see jmapHasTnefAttachment()).
	 *
	 * @return array|null null = not applicable, use the classic path
	 */
	private function jmapGetMessageAttachments($_uid, $_partID, $_structure, $fetchEmbeddedImages, $fetchTextCalendar, $resolveTNEF, ?string $accountId=null) : ?array
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || $_structure !== null ||
			($_partID !== null && $_partID !== '') || $fetchTextCalendar ||
			($ids = $this->jmapMessageIds($_uid)) === null || count($ids) !== 1)
		{
			return null;
		}
		try
		{
			$jmap = $this->icServer->jmapClient();
			$attachments = $jmap->emailGet($ids[0], ['attachments'], false, $accountId)['attachments'] ?? [];
			if ($resolveTNEF && $this->jmapHasTnefAttachment($attachments))
			{
				return null;
			}
			$legacy = [];
			foreach ($attachments as $attachment)
			{
				if (!empty($attachment['cid']) && !$fetchEmbeddedImages)
				{
					continue;
				}
				$name = $attachment['name'] ?: '';
				if ($name === '')
				{
					$ext = MimeMagic::mime2ext($attachment['type'] ?? 'application/octet-stream');
					$name = (!empty($attachment['cid']) ? trim($attachment['cid'], '<>') :
						lang('unknown').'_Part'.$attachment['partId']).($ext ? '.'.$ext : '');
				}
				$entry = [
					'uid' => $ids[0],
					'partID' => $attachment['partId'],
					'mimeType' => $attachment['type'] ?? 'application/octet-stream',
					'name' => $name,
					'size' => $attachment['size'] ?? 0,
					'disposition' => $attachment['disposition'] ?? null,
				];
				if (!empty($attachment['cid']))
				{
					$entry['cid'] = $attachment['cid'];
				}
				$legacy[] = $entry;
			}
			return $legacy;
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * JMAP-native attachment content fetch for getAttachment()'s "array of
	 * type/charset/filename/attachment" mode (Mail::get_mailcontent()'s actual usage, called once
	 * per entry from jmapGetMessageAttachments()'s own listing) - object-returning mode
	 * ($_returnPart=true) and TNEF-decode mode ($_winmail_nr set) both stay classic.
	 *
	 * @return array|null null = not applicable, use the classic path
	 */
	private function jmapGetAttachment($_uid, $_partID, $_winmail_nr, $_returnPart, ?string $accountId=null) : ?array
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || $_returnPart || $_winmail_nr ||
			($ids = $this->jmapMessageIds($_uid)) === null || count($ids) !== 1)
		{
			return null;
		}
		try
		{
			$jmap = $this->icServer->jmapClient();
			$attachments = $jmap->emailGet($ids[0], ['attachments'], false, $accountId)['attachments'] ?? [];
			$part = null;
			foreach ($attachments as $attachment)
			{
				if ((string)($attachment['partId'] ?? '') === (string)$_partID)
				{
					$part = $attachment;
					break;
				}
			}
			if ($part === null || empty($part['blobId']))
			{
				return null;
			}
			$name = $part['name'] ?: '';
			if ($name === '')
			{
				$ext = MimeMagic::mime2ext($part['type'] ?? 'application/octet-stream');
				$name = (!empty($part['cid']) ? trim($part['cid'], '<>') :
					lang('unknown').'_Part'.$part['partId']).($ext ? '.'.$ext : '');
			}
			$type = $part['type'] ?? 'application/octet-stream';
			return [
				'type' => $type,
				'charset' => $part['charset'] ?? null,
				'filename' => $name,
				'attachment' => $jmap->downloadBlob($part['blobId'], $name, $type, $accountId),
			];
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * JMAP-native inline-image (cid:) attachment fetch for getAttachmentByCID() - matches JMAP's
	 * flat Email.attachments listing (which already carries 'cid'/'name'/'type', RFC 8621) using
	 * the exact same fuzzy cid/name matching (incl. the image-type-only restriction on the cid
	 * branch - a quirk of the classic bodyStructure-walking method's condition, replicated as-is,
	 * not "fixed") as the classic method it replaces. A sub-part-scoped request ($_part non-empty -
	 * used by Mail::get_mailcontent()'s embedded-attachment fallback, reached only when
	 * getAttachment() itself already bailed) stays classic, same bail rule as every other jmap*
	 * method here.
	 *
	 * @return Horde_Mime_Part|false|null null = not applicable, use classic; false = no match
	 *  found (matches classic's own not-found contract)
	 */
	private function jmapGetAttachmentByCID($_uid, $_cid, $_part, $_stream)
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || !empty($_part) || empty($_cid) ||
			($ids = $this->jmapMessageIds($_uid)) === null || count($ids) !== 1)
		{
			return null;
		}
		try
		{
			$jmap = $this->icServer->jmapClient();
			$attachments = $jmap->emailGet($ids[0], ['attachments'], false)['attachments'] ?? [];
			$match = null;
			foreach ($attachments as $attachment)
			{
				$cid = $attachment['cid'] ?? '';
				$name = $attachment['name'] ?? '';
				$type = $attachment['type'] ?? '';
				$cidMatch = $cid !== '' && !strncasecmp($type, 'image/', 6) &&
					(strpos($cid, $_cid) !== false || strpos($_cid, $cid) !== false);
				$nameMatch = $name !== '' && (strpos($name, $_cid) !== false || strpos($_cid, $name) !== false);
				if ($cidMatch || $nameMatch)
				{
					$match = $attachment;
					break;
				}
			}
			if ($match === null)
			{
				return false;
			}
			if (isset($_stream) && empty($match['blobId']))
			{
				return null;	// content was requested but JMAP can't supply it - let classic try
			}
			$name = $match['name'] ?: '';
			if ($name === '')
			{
				$ext = MimeMagic::mime2ext($match['type'] ?? 'application/octet-stream');
				$name = (!empty($match['cid']) ? trim($match['cid'], '<>') :
					lang('unknown').'_Part'.$match['partId']).($ext ? '.'.$ext : '');
			}
			$type = $match['type'] ?: 'application/octet-stream';
			$part = new Horde_Mime_Part();
			$part->setType($type);
			$part->setDispositionParameter('filename', $name);
			$part->setDisposition($match['disposition'] ?: 'inline');
			if (isset($_stream))
			{
				$part->setContents($jmap->downloadBlob($match['blobId'], $name, $type), ['encoding' => '8bit']);
			}
			if ($part->getType() === 'application/octet-stream')
			{
				$part->setType(MimeMagic::filename2mime($name));
			}
			return $part;
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * Explicit opt-in wrapper around getSortedList() for callers that can handle opaque JMAP
	 * Email.id strings coming back instead of real IMAP UIDs (i.e. callers that only pass the
	 * result on to getHeaders()'s single-id mode / flagMessages() / deleteMessages(), all of
	 * which recognize that shape themselves - see jmapMessageIds()).
	 *
	 * Deliberately NOT the default behaviour of getSortedList() itself: that method's return
	 * value already flows into several OTHER call sites (getHeaders()'s own general-listing
	 * branch, a few mail_ui.inc.php search features, this class's own deleted-message-count
	 * check) that assume a real numeric UID list and would break silently if fed opaque JMAP
	 * ids instead - auto-detecting by filter shape alone can't tell those callers apart from a
	 * caller like tracker_mailhandler::check_mail() that genuinely wants the JMAP-native id.
	 *
	 * @see getSortedList() for all parameters
	 */
	function jmapAwareSortedList($_folderName, $_sort, &$_reverse, $_filter, &$resultByUid=true, $setSession=true)
	{
		if (($jmapResult = $this->jmapSortedList($_folderName, $_sort, $_reverse, $_filter)) !== null)
		{
			return $jmapResult;
		}
		return $this->getSortedList($_folderName, $_sort, $_reverse, $_filter, $resultByUid, $setSession);
	}

	/**
	 * fetches a sorted list of messages from the imap server
	 * private function
	 *
	 * @todo implement sort based on Net_IMAP
	 * @param string $_folderName the name of the folder in which the messages get searched
	 * @param integer $_sort the primary sort key
	 * @param bool $_reverse sort the messages ascending or descending
	 * @param array $_filter the search filter
	 * @param bool $resultByUid if set to true, the result is to be returned by uid, if the server does not reply
	 * 			on a query for uids, the result may be returned by IDs only, this will be indicated by this param
	 * @param bool $setSession if set to true the session will be populated with the result of the query
	 * @return mixed bool/array false or array of ids
	 */
	function getSortedList($_folderName, $_sort, &$_reverse, $_filter, &$resultByUid=true, $setSession=true)
	{
		static $cachedFolderStatus = null;
		// in the past we needed examineMailbox to figure out if the server with the serverID support keywords
		// this information is filled/provided by examineMailbox; but caching within one request seems o.k.
		if (!isset($cachedFolderStatus) || !isset($cachedFolderStatus[$this->profileID][$_folderName]) )
		{
			$folderStatus = $cachedFolderStatus[$this->profileID][$_folderName] = $this->icServer->examineMailbox($_folderName);
		}
		else
		{
			$folderStatus = $cachedFolderStatus[$this->profileID][$_folderName];
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.' F:'.$_folderName.' S:'.array2string($folderStatus));
		//error_log(__METHOD__.' ('.__LINE__.') '.' Filter:'.array2string($_filter));
		$try2useCache = true;
		static $eMailListContainsDeletedMessages = null;
		if (!isset($eMailListContainsDeletedMessages)) $eMailListContainsDeletedMessages = Cache::getCache(Cache::INSTANCE,'email','eMailListContainsDeletedMessages'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),60*60*1)??[];
		// this indicates, that there is no Filter set, and the returned set/subset should not contain DELETED Messages, nor filtered for UNDELETED
		if ($setSession==true && ((strpos(array2string($_filter), 'UNDELETED') === false && strpos(array2string($_filter), 'DELETED') === false)))
		{
			if (self::$debugTimes) $starttime = microtime(true);
			if (!isset($eMailListContainsDeletedMessages) || empty($eMailListContainsDeletedMessages[$this->profileID]) || empty($eMailListContainsDeletedMessages[$this->profileID][$_folderName])) $eMailListContainsDeletedMessages = Cache::getCache(Cache::INSTANCE,'email','eMailListContainsDeletedMessages'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),60*60*1);
			$five=true;
			$dReverse=1;
			$deletedMessages = $this->getSortedList($_folderName, 0, $dReverse, array('status'=>array('DELETED')),$five,false);
			if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') Found DeletedMessages:'.array2string($eMailListContainsDeletedMessages));
			$eMailListContainsDeletedMessages[$this->profileID][$_folderName] =$deletedMessages['count'];
			Cache::setCache(Cache::INSTANCE,'email','eMailListContainsDeletedMessages'.trim($GLOBALS['egw_info']['user']['account_id']),$eMailListContainsDeletedMessages, 60*60*1);
			if (self::$debugTimes) self::logRunTimes($starttime,null,'setting eMailListContainsDeletedMessages for Profile:'.$this->profileID.' Folder:'.$_folderName.' to '.$eMailListContainsDeletedMessages[$this->profileID][$_folderName],__METHOD__.' ('.__LINE__.') ');			//error_log(__METHOD__.' ('.__LINE__.') '.' Profile:'.$this->profileID.' Folder:'.$_folderName.' -> EXISTS/SessStat:'.array2string($folderStatus['MESSAGES']).'/'.self::$folderStatusCache[$this->profileID][$_folderName]['messages'].' ListContDelMsg/SessDeleted:'.$eMailListContainsDeletedMessages[$this->profileID][$_folderName].'/'.self::$folderStatusCache[$this->profileID][$_folderName]['deleted']);
		}
		$try2useCache = false;
		//self::$supportsORinQuery[$this->profileID]=true;
		if (!isset(self::$supportsORinQuery) || !isset(self::$supportsORinQuery[$this->profileID]))
		{
			self::$supportsORinQuery = Cache::getCache(Cache::INSTANCE,'email','supportsORinQuery'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),60*60*10);
			if (!isset(self::$supportsORinQuery[$this->profileID])) self::$supportsORinQuery[$this->profileID]=true;
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($_filter).' SupportsOrInQuery:'.self::$supportsORinQuery[$this->profileID]);
		$filter = $this->createIMAPFilter($_folderName, $_filter,self::$supportsORinQuery[$this->profileID]);
		if (self::$debug)
		{
			$query_str = $filter->build();
			error_log(__METHOD__.' ('.__LINE__.') '.' '.$query_str['query']);
		}
		//_debug_array($filter);
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($filter).'#'.array2string($this->icServer->capability()));
		if($this->icServer->hasCapability('SORT')) {
			// when using an orQuery and we sort by date. sort seems to fail on certain servers => ZIMBRA with Horde_Imap_Client
			// thus we translate the search request from date to Horde_Imap_Client::SORT_SEQUENCE (which should be the same, if
			// there is no messing with the dates)
			//if (self::$supportsORinQuery[$this->profileID]&&$_sort=='date'&&$_filter['type']=='quick'&&!empty($_filter['string']))$_sort='INTERNALDATE';
			if (self::$debug) error_log(__METHOD__." Mailserver has SORT Capability, SortBy: ".array2string($_sort)." Reverse: $_reverse");
			$sortOrder = $this->_getSortString($_sort, $_reverse);
			if ($_reverse && in_array(Horde_Imap_Client::SORT_REVERSE,$sortOrder)) $_reverse=false; // as we reversed the result already
			if (self::$debug) error_log(__METHOD__." Mailserver runs SORT: SortBy:".array2string($_sort)."->".array2string($sortOrder)." Filter: ".array2string($filter));
			try
			{
				$sortResult = $this->icServer->search($_folderName, $filter, array(
					'sort' => $sortOrder,));

				// Attempt another search without sorting filter if first try failed with
				// no result, as may some servers do not coupe well with sort option
				// eventhough they claim to support SORT capability.
				if (!isset($sortResult['count'])) $sortResult = $this->icServer->search($_folderName, $filter);

			// if there is an Error, we assume that the server is not capable of sorting
			}
			catch(\Exception $e)
			{
				//error_log(__METHOD__.'('.__LINE__.'):'.$e->getMessage());
				$resultByUid = false;
				$sortOrder = array(Horde_Imap_Client::SORT_SEQUENCE);
				if ($_reverse) array_unshift($sortOrder,Horde_Imap_Client::SORT_REVERSE);
				try
				{
					$sortResult = $this->icServer->search($_folderName, $filter, array(
						'sort' => $sortOrder));
				}
				catch(\Exception $e)
				{
					error_log(__METHOD__.'('.__LINE__.'):'.$e->getMessage());
					$sortResult = self::$folderStatusCache[$this->profileID][$_folderName]['sortResult'];
				}
			}
			if (self::$debug) error_log(__METHOD__.print_r($sortResult,true));
		} else {
			if (self::$debug) error_log(__METHOD__." Mailserver has NO SORT Capability");
			//$sortOrder = array(Horde_Imap_Client::SORT_SEQUENCE);
			//if ($_reverse) array_unshift($sortOrder,Horde_Imap_Client::SORT_REVERSE);
			try
			{
				$sortResult = $this->icServer->search($_folderName, $filter, array()/*array(
					'sort' => $sortOrder)*/);
			}
			catch(\Exception $e)
			{
				//error_log(__METHOD__.'('.__LINE__.'):'.$e->getMessage());
				// possible error OR Query. But Horde gives no detailed Info :-(
				self::$supportsORinQuery[$this->profileID]=false;
				Cache::setCache(Cache::INSTANCE,'email','supportsORinQuery'.trim($GLOBALS['egw_info']['user']['account_id']),self::$supportsORinQuery,60*60*10);
				if (self::$debug) error_log(__METHOD__.__LINE__." Mailserver seems to have NO OR Capability for Search");
				$filter = $this->createIMAPFilter($_folderName, $_filter, self::$supportsORinQuery[$this->profileID]);
				try
				{
					$sortResult = $this->icServer->search($_folderName, $filter, array()/*array(
						'sort' => $sortOrder)*/);
				}
				catch(\Exception $e)
				{
				}
			}
			if(is_array($sortResult['match'])) {
					// not sure that this is going so succeed as $sortResult['match'] is a hordeObject
					sort($sortResult['match'], SORT_NUMERIC);
			}
			if (self::$debug) error_log(__METHOD__." using Filter:".print_r($filter,true)." ->".print_r($sortResult,true));
		}
		if ($setSession)
		{
			self::$folderStatusCache[$this->profileID][$_folderName]['uidValidity'] = $folderStatus['UIDVALIDITY'];
			self::$folderStatusCache[$this->profileID][$_folderName]['messages']	= $folderStatus['MESSAGES'];
			self::$folderStatusCache[$this->profileID][$_folderName]['deleted']	= $eMailListContainsDeletedMessages[$this->profileID][$_folderName] ?? [];
			self::$folderStatusCache[$this->profileID][$_folderName]['uidnext']	= $folderStatus['UIDNEXT'];
			self::$folderStatusCache[$this->profileID][$_folderName]['filter']	= $_filter;
			self::$folderStatusCache[$this->profileID][$_folderName]['sortResult'] = $sortResult;
			self::$folderStatusCache[$this->profileID][$_folderName]['sort']	= $_sort;
		}
		//error_log(__METHOD__." using Filter:".print_r($filter,true)." ->".print_r($sortResult,true));
		//_debug_array($sortResult['match']->ids);
		return $sortResult;
	}

	/**
	 * convert the sort value from the gui(integer) into a string
	 *
	 * @param mixed _sort the integer sort order / or a valid and handeled SORTSTRING (right now: UID/ARRIVAL/INTERNALDATE (->ARRIVAL))
	 * @param bool _reverse wether to add REVERSE to the Sort String or not
	 * @return the sort sequence for horde search
	 */
	function _getSortString($_sort, $_reverse=false)
	{
		$_reverse=false;
		if (is_numeric($_sort))
		{
			switch($_sort) {
				case 2:
					$retValue = array(Horde_Imap_Client::SORT_FROM);
					break;
				case 4:
					$retValue = array(Horde_Imap_Client::SORT_TO);
					break;
				case 3:
					$retValue = array(Horde_Imap_Client::SORT_SUBJECT);
					break;
				case 6:
					$retValue = array(Horde_Imap_Client::SORT_SIZE);
					break;
				case 0:
				default:
					$retValue = array(Horde_Imap_Client::SORT_DATE);
					//$retValue = 'ARRIVAL';
					break;
			}
		}
		else
		{
			switch(strtoupper($_sort)) {
				case 'FROMADDRESS':
					$retValue = array(Horde_Imap_Client::SORT_FROM);
					break;
				case 'TOADDRESS':
					$retValue = array(Horde_Imap_Client::SORT_TO);
					break;
				case 'SUBJECT':
					$retValue = array(Horde_Imap_Client::SORT_SUBJECT);
					break;
				case 'SIZE':
					$retValue = array(Horde_Imap_Client::SORT_SIZE);
					break;
				case 'ARRIVAL':
					$retValue = array(Horde_Imap_Client::SORT_ARRIVAL);
					break;
				case 'UID': // should be equivalent to INTERNALDATE, which is ARRIVAL, which should be highest (latest) uid should be newest date
				case 'INTERNALDATE':
					$retValue = array(Horde_Imap_Client::SORT_SEQUENCE);
					break;
				case 'DATE':
				default:
					$retValue = array(Horde_Imap_Client::SORT_DATE);
					break;
			}
		}
		if ($_reverse) array_unshift($retValue,Horde_Imap_Client::SORT_REVERSE);
		//error_log(__METHOD__.' ('.__LINE__.') '.' '.($_reverse?'REVERSE ':'').$_sort.'->'.$retValue);
		return $retValue;
	}

	/**
	 * this function creates an IMAP filter from the criterias given
	 *
	 * @param string $_folder used to determine the search to TO or FROM on QUICK Search wether it is a send-folder or not
	 * @param array $_criterias contains the search/filter criteria
	 * @param boolean $_supportsOrInQuery wether to use the OR Query on QuickSearch
	 * @return Horde_Imap_Client_Search_Query the IMAP filter
	 */
	function createIMAPFilter($_folder, $_criterias, $_supportsOrInQuery=true)
	{
		$imapFilter = new Horde_Imap_Client_Search_Query();
		$imapFilter->charset('UTF-8');

		//_debug_array($_criterias);
		if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '.' Criterias:'.(!is_array($_criterias)?" none -> returning":array2string($_criterias)));
		if((!is_array($_criterias) || $_criterias['status']=='any') &&
			(!isset($_criterias['string']) || empty($_criterias['string'])) &&
			(!isset($_criterias['range'])|| empty($_criterias['range']) ||
			( !empty($_criterias['range'])&& ($_criterias['range']!='BETWEEN' && empty($_criterias['date'])||
			($_criterias['range']=='BETWEEN' && empty($_criterias['since'])&& empty($_criterias['before']))))))
		{
			//error_log(__METHOD__.' ('.__LINE__.') returning early Criterias:'.print_r($_criterias, true));
			$imapFilter->flag('DELETED', $set=false);
			return $imapFilter;
		}
		$queryValid = false;
		// statusQuery MUST be placed first, as search for subject/mailbody and such is
		// depending on charset. flagSearch is not BUT messes the charset if called afterwards
		$statusQueryValid = false;
		$statusCriteria = $_criterias['status'] ?? array();
		if (is_array($statusCriteria) && array_key_exists('keyword', $statusCriteria))
		{
			$statusCriteria = array($statusCriteria);
		}
		foreach((array)$statusCriteria as $k => $criteria) {
			$imapStatusFilter = new Horde_Imap_Client_Search_Query();
			$imapStatusFilter->charset('UTF-8');
			$statusQueryValid = false;
			if ($labelSearch = Mail\CustomLabels::labelSearchFromStatus($criteria))
			{
				$imapStatusFilter->flag('$'.$labelSearch['keyword'], $labelSearch['set']);
				$queryValid = $statusQueryValid = true;
			}
			else
			{
				$criteria = strtoupper($criteria);
				switch ($criteria) {
				case 'ANSWERED':
				case 'DELETED':
				case 'FLAGGED':
				case 'RECENT':
				case 'SEEN':
					$imapStatusFilter->flag($criteria, $set=true);
					$queryValid = $statusQueryValid =true;
					break;
				// the colored custom flags of mail's app-header flag filter (mail_ui::CUSTOM_FLAGS),
				// stored as keywords the same way the labels above are
				case 'CUSTOMFLAG1':
				case 'CUSTOMFLAG2':
				case 'CUSTOMFLAG3':
				case 'CUSTOMFLAG4':
				case 'CUSTOMFLAG5':
					$imapStatusFilter->flag('$customflag'.substr($criteria, -1), $set=true);
					$queryValid = $statusQueryValid =true;
					break;
				case 'READ':
					$imapStatusFilter->flag('SEEN', $set=true);
					$queryValid = $statusQueryValid =true;
					break;
				case 'NEW':
					$imapStatusFilter->flag('RECENT', $set=true);
					$imapStatusFilter->flag('SEEN', $set=false);
					$queryValid = $statusQueryValid =true;
					break;
				case 'OLD':
					$imapStatusFilter->flag('RECENT', $set=false);
					$queryValid = $statusQueryValid =true;
					break;
// operate only on system flags
//        $systemflags = array(
//            'ANSWERED', 'DELETED', 'DRAFT', 'FLAGGED', 'RECENT', 'SEEN'
//        );
				case 'UNANSWERED':
					$imapStatusFilter->flag('ANSWERED', $set=false);
					$queryValid = $statusQueryValid =true;
					break;
				case 'UNDELETED':
					$imapFilter->flag('DELETED', $set=false);
					$queryValid = true;
					break;
				case 'UNFLAGGED':
					$imapStatusFilter->flag('FLAGGED', $set=false);
					$queryValid = $statusQueryValid =true;
					break;
				case 'UNREAD':
				case 'UNSEEN':
					$imapStatusFilter->flag('SEEN', $set=false);
					$queryValid = $statusQueryValid =true;
					break;
				default:
					$statusQueryValid = false;
				}
			}
			if ($statusQueryValid)
			{
				$imapFilter->andSearch($imapStatusFilter);
			}
		}


		//error_log(__METHOD__.' ('.__LINE__.') '.print_r($_criterias, true));
		$imapSearchFilter = new Horde_Imap_Client_Search_Query();
		$imapSearchFilter->charset('UTF-8');

		if(!empty($_criterias['string'])) {
			$criteria = strtoupper($_criterias['type']);
			switch ($criteria) {
				case 'BYDATE':
				case 'QUICK':
				case 'QUICKWITHCC':
					$imapSearchFilter = self::buildTokenizedSearch($_criterias['string'], static function($term, $not)
					{
						$q = new Horde_Imap_Client_Search_Query();
						$q->charset('UTF-8');
						$q->headerText('SUBJECT', $term, $not);
						return $q;
					});
					$imapFilter2 = self::buildTokenizedSearch($_criterias['string'], function($term, $not) use ($_folder)
					{
						$q = new Horde_Imap_Client_Search_Query();
						$q->charset('UTF-8');
						$q->headerText($this->isSentFolder($_folder) ? 'TO' : 'FROM', $term, $not);
						return $q;
					});
					if ($_supportsOrInQuery)
					{
						$imapSearchFilter->orSearch($imapFilter2);
					}
					else
					{
						$imapSearchFilter->andSearch($imapFilter2);
					}
					if ($_supportsOrInQuery && $criteria=='QUICKWITHCC')
					{
						$imapFilter3 = self::buildTokenizedSearch($_criterias['string'], static function($term, $not)
						{
							$q = new Horde_Imap_Client_Search_Query();
							$q->charset('UTF-8');
							$q->headerText('CC', $term, $not);
							return $q;
						});
						$imapSearchFilter->orSearch($imapFilter3);
					}
					$queryValid = true;
					break;
				case 'LARGER':
				case 'SMALLER':
					if (strlen(trim($_criterias['string'])) != strlen((float) trim($_criterias['string'])))
					{
						//examine string to evaluate size
						$unit = strtoupper(trim(substr(trim($_criterias['string']),strlen((float) trim($_criterias['string'])))));
						$multipleBy = array('KB'=>1024,'K'=>1024,
											'MB'=>1024*1000,'M'=>1024*1000,
											'GB'=>1024*1000*1000,'G'=>1024*1000*1000,
											'TB'=>1024*1000*1000*1000,'T'=>1024*1000*1000*1000);
						$numberinBytes=(float)$_criterias['string'];
						if (isset($multipleBy[$unit])) $numberinBytes=(float)$_criterias['string']*$multipleBy[$unit];
						//error_log(__METHOD__.__LINE__.'#'.$_criterias['string'].'->'.(float)$_criterias['string'].'#'.$unit.' ='.$numberinBytes);
						$_criterias['string']=$numberinBytes;
					}
					$imapSearchFilter->size( $_criterias['string'], ($criteria=='LARGER'?true:false), $not=false);
					$queryValid = true;
					break;
				case 'FROM':
				case 'TO':
				case 'CC':
				case 'BCC':
				case 'SUBJECT':
					$tokenized = self::buildTokenizedSearch($_criterias['string'], static function($term, $not) use ($criteria)
					{
						$q = new Horde_Imap_Client_Search_Query();
						$q->charset('UTF-8');
						$q->headerText($criteria, $term, $not);
						return $q;
					});
					if ($tokenized !== null) $imapSearchFilter->andSearch($tokenized);
					$queryValid = true;
					break;
				case 'BODY':
				case 'TEXT':
					$bodyOnly = ($criteria === 'BODY');
					$tokenized = self::buildTokenizedSearch($_criterias['string'], static function($term, $not) use ($bodyOnly)
					{
						$q = new Horde_Imap_Client_Search_Query();
						$q->charset('UTF-8');
						$q->text($term, $bodyOnly, $not);
						return $q;
					});
					if ($tokenized !== null) $imapSearchFilter->andSearch($tokenized);
					$queryValid = true;
					break;
				case 'SINCE':
					$imapSearchFilter->dateSearch(new DateTime($_criterias['string']), Horde_Imap_Client_Search_Query::DATE_SINCE, $header=true, $not=false);
					$queryValid = true;
					break;
				case 'BEFORE':
					$imapSearchFilter->dateSearch(new DateTime($_criterias['string']), Horde_Imap_Client_Search_Query::DATE_BEFORE, $header=true, $not=false);
					$queryValid = true;
					break;
				case 'ON':
					$imapSearchFilter->dateSearch(new DateTime($_criterias['string']), Horde_Imap_Client_Search_Query::DATE_ON, $header=true, $not=false);
					$queryValid = true;
					break;
			}
		}
		if ($statusQueryValid && !$queryValid) $queryValid=true;
		if ($queryValid) $imapFilter->andSearch($imapSearchFilter);

		if (isset($_criterias['range']) && !empty($_criterias['range']))
		{
			$rangeValid = false;
			$imapRangeFilter = new Horde_Imap_Client_Search_Query();
			$imapRangeFilter->charset('UTF-8');
			$criteria = strtoupper($_criterias['range']);
			if ($_criterias['range'] == "BETWEEN" && isset($_criterias['since']) && isset($_criterias['before']) && $_criterias['since']==$_criterias['before'])
			{
				$_criterias['date']=$_criterias['since'];
				unset($_criterias['since']);
				unset($_criterias['before']);
				$criteria=$_criterias['range']='ON';
			}
			switch ($criteria) {
				case 'BETWEEN':
					//try to be smart about missing
					//enddate
					if ($_criterias['since'])
					{
						$imapRangeFilter->dateSearch(new DateTime($_criterias['since']), Horde_Imap_Client_Search_Query::DATE_SINCE, $header=true, $not=false);
						$rangeValid = true;
					}
					//startdate
					if ($_criterias['before'])
					{
						$imapRangeFilter2 = new Horde_Imap_Client_Search_Query();
						$imapRangeFilter2->charset('UTF-8');
						//our before (startdate) is inklusive, as we work with "d-M-Y", we must add a day
						$_criterias['before'] = date("d-M-Y",DateTime::to($_criterias['before'],'ts')+(3600*24));
						$imapRangeFilter2->dateSearch(new DateTime($_criterias['before']), Horde_Imap_Client_Search_Query::DATE_BEFORE, $header=true, $not=false);
						$imapRangeFilter->andSearch($imapRangeFilter2);
						$rangeValid = true;
					}
					break;
				case 'SINCE'://enddate
					$imapRangeFilter->dateSearch(new DateTime(($_criterias['since']??$_criterias['date'])), Horde_Imap_Client_Search_Query::DATE_SINCE, $header=true, $not=false);
					$rangeValid = true;
					break;
				case 'BEFORE'://startdate
					//our before (startdate) is inklusive, as we work with "d-M-Y", we must add a day
					$_criterias['before'] = date("d-M-Y",DateTime::to(($_criterias['before']??$_criterias['date']),'ts')+(3600*24));
					$imapRangeFilter->dateSearch(new DateTime($_criterias['before']), Horde_Imap_Client_Search_Query::DATE_BEFORE, $header=true, $not=false);
					$rangeValid = true;
					break;
				case 'ON':
					$imapRangeFilter->dateSearch(new DateTime($_criterias['date']), Horde_Imap_Client_Search_Query::DATE_ON, $header=true, $not=false);
					$rangeValid = true;
					break;
			}
			if ($rangeValid && !$queryValid) $queryValid=true;
			if ($rangeValid) $imapFilter->andSearch($imapRangeFilter);
		}
		if (self::$debug)
		{
			//$imapFilter->charset('UTF-8');
			$query_str = $imapFilter->build();
			//error_log(__METHOD__.' ('.__LINE__.') '.' '.$query_str['query'].' created by Criterias:'.(!is_array($_criterias)?" none -> returning":array2string($_criterias)));
		}
		if($queryValid==false) {
			$imapFilter->flag('DELETED', $set=false);
			return $imapFilter;
		} else {
			return $imapFilter;
		}
	}

	/**
	 * Tokenize a free-text search string honouring the EGroupware search syntax,
	 * and combine per-token sub-queries returned by $factory into a single
	 * Horde_Imap_Client_Search_Query.
	 *
	 * Supported syntax (matches Addressbook/Calendar/InfoLog conventions):
	 *   foo bar       -> contains foo OR contains bar (default)
	 *   foo or bar    -> contains foo OR contains bar
	 *   foo and bar   -> contains foo AND contains bar
	 *   foo +bar      -> contains foo AND contains bar (required)
	 *   foo -bar      -> contains foo AND NOT contains bar (forbidden)
	 *   "foo bar"     -> single quoted phrase as one token (preserved verbatim)
	 *
	 * Each token is mapped to a Horde sub-query via $factory($term, $not),
	 * then sub-queries are AND/OR/NOT-combined according to the operator.
	 * The result is returned as a single composite Horde_Imap_Client_Search_Query
	 * suitable for passing to andSearch()/orSearch() of an outer query.
	 *
	 * @param string $string  Raw user input from the search field
	 * @param callable $factory  function(string $term, bool $not): Horde_Imap_Client_Search_Query
	 * @return Horde_Imap_Client_Search_Query|null  null when $string is empty
	 */
	protected static function buildTokenizedSearch($string, callable $factory)
	{
		$string = trim((string)$string);
		if ($string === '') return null;

		$tokens = self::parseSearchTokens($string);
		if (empty($tokens)) return null;

		// Classify tokens into items: ['op'=>'and|or', 'term'=>..., 'not'=>bool]
		$items = array();
		$nextOp = 'or';   // EGW default for whitespace-separated tokens
		foreach ($tokens as $tok)
		{
			$lower = strtolower($tok);
			if ($lower === 'and') { $nextOp = 'and'; continue; }
			if ($lower === 'or')  { $nextOp = 'or';  continue; }

			$negate = false;
			$term = $tok;
			if (strlen($tok) > 1)
			{
				if ($tok[0] === '+') { $term = substr($tok, 1); $nextOp = 'and'; }
				elseif ($tok[0] === '-') { $term = substr($tok, 1); $nextOp = 'and'; $negate = true; }
			}
			if ($term === '') continue;
			$items[] = array('op' => $nextOp, 'term' => $term, 'not' => $negate);
			$nextOp = 'or';   // reset to default for the next token
		}
		if (empty($items)) return null;

		// Single-token shortcut: return the factory output directly
		if (count($items) === 1)
		{
			return $factory($items[0]['term'], $items[0]['not']);
		}

		// Build composite query left-to-right
		$combined = $factory($items[0]['term'], $items[0]['not']);
		for ($i = 1, $n = count($items); $i < $n; $i++)
		{
			$sub = $factory($items[$i]['term'], $items[$i]['not']);
			if ($items[$i]['op'] === 'and') $combined->andSearch($sub);
			else $combined->orSearch($sub);
		}
		return $combined;
	}

	/**
	 * Split a search string into tokens, preserving quoted phrases as single tokens.
	 * Recognised quoting characters: " (double) and ' (single).
	 *
	 * @param string $string
	 * @return array list of token strings (without their surrounding quotes)
	 */
	protected static function parseSearchTokens($string)
	{
		$tokens = array();
		if (preg_match_all('/"([^"]*)"|\'([^\']*)\'|(\S+)/u', $string, $m, PREG_SET_ORDER))
		{
			foreach ($m as $match)
			{
				if (isset($match[1]) && $match[1] !== '') $tokens[] = $match[1];
				elseif (isset($match[2]) && $match[2] !== '') $tokens[] = $match[2];
				elseif (isset($match[3]) && $match[3] !== '') $tokens[] = $match[3];
			}
		}
		return $tokens;
	}

	/**
	 * decode subject
	 * if array given, note that only values will be converted
	 * @param  mixed $_string input to be converted, if array call decode_header recursively on each value
	 * @param  boolean $decode try decoding
	 * @return mixed - based on the input type
	 */
	function decode_subject($_string,$decode=true)
	{
		return Mail\AddressList::decode_subject($_string, $decode);
	}

	/**
	 * create a new folder under given parent folder
	 *
	 * @param string _parent the parent foldername
	 * @param string _folderName the new foldername
	 * @param string _error pass possible error back to caller
	 *
	 * @return mixed name of the newly created folder or false on error
	 */
	function createFolder($_parent, $_folderName, &$_error)
	{
		if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '."->"."$_parent, $_folderName called from:".function_backtrace());
		$parent		= $_parent;
		$folderName	= $_folderName;

		if(empty($parent)) {
			$newFolderName = $folderName;
		} else {
			$HierarchyDelimiter = $this->getHierarchyDelimiter();
			$newFolderName = $parent . $HierarchyDelimiter . $folderName;
		}
		if (empty($newFolderName)) return false;
		if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '.'->'.$newFolderName);
		if ($this->folderExists($newFolderName,true))
		{
			if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '." Folder $newFolderName already exists.");
			return $newFolderName;
		}
		try
		{
			$opts = array();
			// if new created folder is a specal-use-folder, mark it as such, so other clients know to use it too
			if (isset(self::$specialUseFolders[$newFolderName]))
			{
				$opts['special_use'] = self::$specialUseFolders[$newFolderName];
			}
			$this->icServer->createMailbox($newFolderName, $opts);
		}
		catch (\Exception $e)
		{
			$_error = lang('Could not create Folder %1 Reason: %2',$newFolderName,$e->getMessage());
			error_log(__METHOD__.' ('.__LINE__.') '.' create Folder '.$newFolderName.'->'.$e->getMessage().' ('.$e->details.') Namespace:'.array2string($this->icServer->getNameSpaces()).function_backtrace());
			return false;
		}
		try
		{
			$this->icServer->subscribeMailbox($newFolderName);
		}
		catch (\Exception $e)
		{
			error_log(__METHOD__.' ('.__LINE__.') '.' subscribe to new folder '.$newFolderName.'->'.$e->getMessage().' ('.$e->details);
			return false;
		}

		return $newFolderName;
	}

	/**
	 * rename a folder
	 *
	 * @param string _oldFolderName the old foldername
	 * @param string _parent the parent foldername
	 * @param string _folderName the new foldername
	 *
	 * @return mixed name of the newly created folder or false on error
	 * @throws Exception
	 */
	function renameFolder($_oldFolderName, $_parent, $_folderName)
	{
		$oldFolderName	= $_oldFolderName;
		$parent		= $_parent;
		$folderName	= $_folderName;

		if(empty($parent)) {
			$newFolderName = $folderName;
		} else {
			$HierarchyDelimiter = $this->getHierarchyDelimiter();
			$newFolderName = $parent . $HierarchyDelimiter . $folderName;
		}
		if (self::$debug) error_log("create folder: $newFolderName");
		try
		{
			$this->icServer->renameMailbox($oldFolderName, $newFolderName);
		}
		catch (\Exception $e)
		{
			throw new Exception(__METHOD__." failed for $oldFolderName (rename to: $newFolderName) with error:".$e->getMessage());;
		}
		// clear FolderExistsInfoCache
		Cache::setCache(Cache::INSTANCE,'email','icServerFolderExistsInfo'.trim($GLOBALS['egw_info']['user']['account_id']),null,60*60*5);

		return $newFolderName;

	}

	/**
	 * delete an existing folder
	 *
	 * @param string _folderName the name of the folder to be deleted
	 *
	 * @return bool true on success, PEAR Error on failure
	 * @throws Exception
	 */
	function deleteFolder($_folderName)
	{
		try
		{
			$this->icServer->subscribeMailbox($_folderName,false);
			$this->icServer->deleteMailbox($_folderName);
		}
		catch (\Exception $e)
		{
			throw new Exception("Deleting Folder $_folderName failed! Error:".$e->getMessage());;
		}
		// clear FolderExistsInfoCache
		Cache::setCache(Cache::INSTANCE,'email','icServerFolderExistsInfo'.trim($GLOBALS['egw_info']['user']['account_id']),null,60*60*5);

		return true;
	}

	/**
	 * get IMAP folder objects
	 *
	 * returns an array of IMAP folder objects. Put INBOX folder in first
	 * position. Preserves the folder seperator for later use. The returned
	 * array is indexed using the foldername. Use cachedObjects when retrieving subscribedFolders
	 *
	 * @param boolean _subscribedOnly  get subscribed or all folders
	 * @param boolean _getCounters   get get messages counters
	 * @param boolean _alwaysGetDefaultFolders  this triggers to ignore the possible notavailableautofolders - preference
	 *			as activeSync needs all folders like sent, trash, drafts, templates and outbox - if not present devices may crash
	 *			-> autoFolders should be created if needed / accessed (if possible and configured)
	 * @param boolean _useCacheIfPossible  - if set to false cache will be ignored and reinitialized
	 *
	 * @return array with folder objects. eg.: INBOX => {inbox object}
	 */
	function getFolderObjects($_subscribedOnly=false, $_getCounters=false, $_alwaysGetDefaultFolders=false,$_useCacheIfPossible=true)
	{
		if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '.' ServerID:'.$this->icServer->ImapServerId.", subscribedOnly:$_subscribedOnly, getCounters:$_getCounters, alwaysGetDefaultFolders:$_alwaysGetDefaultFolders, _useCacheIfPossible:$_useCacheIfPossible");
		if (self::$debugTimes) $starttime = microtime (true);
		static $folders2return;
		//$_subscribedOnly=false;
		// always use static on single request if info is available;
		// so if you require subscribed/unsubscribed results on a single request you MUST
		// set $_useCacheIfPossible to false !
		if ($_useCacheIfPossible && isset($folders2return[$this->icServer->ImapServerId]) && !empty($folders2return[$this->icServer->ImapServerId]))
		{
			if (self::$debugTimes) self::logRunTimes($starttime,null,'using static',__METHOD__.' ('.__LINE__.') ');
			return $folders2return[$this->icServer->ImapServerId];
		}

		if ($_subscribedOnly && $_getCounters===false)
		{
			if (!isset($folders2return)) $folders2return = Cache::getCache(Cache::INSTANCE,'email','folderObjects'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),60*60*1);
			if ($_useCacheIfPossible && isset($folders2return[$this->icServer->ImapServerId]) && !empty($folders2return[$this->icServer->ImapServerId]))
			{
				//error_log(__METHOD__.' ('.__LINE__.') '.' using Cached folderObjects'.array2string($folders2return[$this->icServer->ImapServerId]));
				if (self::$debugTimes) self::logRunTimes($starttime,null,'from Cache',__METHOD__.' ('.__LINE__.') ');
				return $folders2return[$this->icServer->ImapServerId];
			}
		}
		// use $folderBasicInfo for holding attributes and other basic folderinfo $folderBasicInfo[$this->icServer->ImapServerId]
		static $folderBasicInfo;
		if (!isset($folderBasicInfo)||!isset($folderBasicInfo[$this->icServer->ImapServerId])) $folderBasicInfo = Cache::getCache(Cache::INSTANCE,'email','folderBasicInfo'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),60*60*1);
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string(array_keys($folderBasicInfo[$this->icServer->ImapServerId])));

		$delimiter = $this->getHierarchyDelimiter();

		$inboxData = new \stdClass;
		$inboxData->name 		= 'INBOX';
		$inboxData->folderName		= 'INBOX';
		$inboxData->displayName		= lang('INBOX');
		$inboxData->delimiter 		= $delimiter;
		$inboxData->shortFolderName	= 'INBOX';
		$inboxData->shortDisplayName	= lang('INBOX');
		$inboxData->subscribed = true;
		if($_getCounters == true) {
			$inboxData->counter = $this->getMailBoxCounters('INBOX');
		}
		// force unsubscribed by preference showAllFoldersInFolderPane
		if ($_subscribedOnly == true &&
			isset($this->mailPreferences['showAllFoldersInFolderPane']) &&
			$this->mailPreferences['showAllFoldersInFolderPane']==1)
		{
			$_subscribedOnly = false;
		}
		$inboxFolderObject = array('INBOX' => $inboxData);

		//$nameSpace = $this->icServer->getNameSpaces();
		$nameSpace = $this->_getNameSpaces();
		$fetchedAllInOneGo = false;
		$subscribedFoldersForCache = $foldersNameSpace = array();
		//error_log(__METHOD__.__LINE__.array2string($nameSpace));
		if (is_array($nameSpace))
		{
			foreach($nameSpace as $k => $singleNameSpace) {
				$type = $singleNameSpace['type'];
				// the following line (assumption that for the same namespace the delimiter should be equal) may be wrong
				$foldersNameSpace[$type]['delimiter']  = $singleNameSpace['delimiter'];

				if(is_array($singleNameSpace)&&$fetchedAllInOneGo==false) {
					// fetch and sort the subscribed folders
					// we alway fetch the subscribed, as this provides the only way to tell
					// if a folder is subscribed or not
					if ($_subscribedOnly == true)
					{
						try
						{
							$subscribedMailboxes = $this->icServer->listSubscribedMailboxes('',0,true);
							if (!empty($subscribedMailboxes))
							{
								$fetchedAllInOneGo = true;
							}
							else
							{
								$subscribedMailboxes = $this->icServer->listSubscribedMailboxes($singleNameSpace['prefix'],0,true);
							}
						}
						// was catch(Exception $e) - EGroupware\Api\Exception in this namespace, which
						// never actually caught a real IMAP failure: listSubscribedMailboxes() falls
						// through to Horde_Imap_Client_Socket's raw LIST/LSUB command (unguarded on
						// Imap\Jmap/Stalwart - see project_jmap_imap_fallthrough_cleanup), throwing the
						// global-namespace Horde_Imap_Client_Exception, not an instance of THIS
						// namespace's Exception class - so the intended "skip this namespace" fail-soft
						// never actually fired for a JMAP account (found live 2026-09-08 via
						// Compose::ajax_searchFolder() on a Stalwart account). Same root cause already
						// documented+fixed once in this file (see importMessageToMergeAndSend()'s own
						// catch(\Throwable $e) comment).
						catch(\Throwable $e)
						{
							continue;
						}
						//echo "subscribedMailboxes";_debug_array($subscribedMailboxes);
						$subscribedFoldersPerNS = (!empty($subscribedMailboxes)?array_keys($subscribedMailboxes):array());
						//if (is_array($foldersNameSpace[$type]['subscribed'])) sort($foldersNameSpace[$type]['subscribed']);
						//_debug_array($foldersNameSpace);
						//error_log(__METHOD__.__LINE__.array2string($singleNameSpace).':#:'.array2string($subscribedFoldersPerNS));
						if (!empty($subscribedFoldersPerNS) && !empty($subscribedMailboxes))
						{
							//error_log(__METHOD__.' ('.__LINE__.') '." $type / subscribed:". array2string($subscribedMailboxes));
							foreach ($subscribedMailboxes as $k => $finfo)
							{
								//error_log(__METHOD__.__LINE__.$k.':#:'.array2string($finfo));
								$subscribedFoldersForCache[$this->icServer->ImapServerId][$k]=
								$folderBasicInfo[$this->icServer->ImapServerId][$k]=array(
									'MAILBOX'=>$finfo['MAILBOX'],
									'ATTRIBUTES'=>$finfo['ATTRIBUTES'],
									'delimiter'=>$finfo['delimiter'],//lowercase for some reason???
									'SUBSCRIBED'=>$finfo['SUBSCRIBED'],//seeded by getMailboxes
								);
								if (empty($foldersNameSpace[$type]['subscribed']) || !in_array($k,$foldersNameSpace[$type]['subscribed']))
								{
									$foldersNameSpace[$type]['subscribed'][] = $k;
								}
								if (empty($foldersNameSpace[$type]['all']) || !in_array($k,$foldersNameSpace[$type]['all']))
								{
									$foldersNameSpace[$type]['all'][] = $k;
								}
							}
						}
						//error_log(__METHOD__.' ('.__LINE__.') '.' '.$type.'->'.array2string($foldersNameSpace[$type]['subscribed']));
						if (!is_array($foldersNameSpace[$type]['all'])) $foldersNameSpace[$type]['all'] = array();
						if ($_subscribedOnly == true && !empty($foldersNameSpace[$type]['subscribed'])) {
							continue;
						}

					}

					// fetch and sort all folders
					//echo $type.'->'.$singleNameSpace['prefix'].'->'.($type=='shared'?0:2)."<br>";
					try
					{
						// calling with 2 lists all mailboxes on that level with fetches all
						// we switch to all, to avoid further calls for subsequent levels
						// that may produce problems, when encountering recursions probably
						// horde is handling that, so we do not; keep that in mind!
						//$allMailboxesExt = $this->icServer->getMailboxes($singleNameSpace['prefix'],2,true);
						$allMailboxesExt = $this->icServer->getMailboxes($singleNameSpace['prefix'],0,true);
					}
					catch (\Exception $e)
					{
						error_log(__METHOD__.' ('.__LINE__.') '.' Failed to retrieve all Boxes:'.$e->getMessage());
						$allMailboxesExt = array();
					}
					if (!is_array($allMailboxesExt))
					{
						//error_log(__METHOD__.' ('.__LINE__.') '.' Expected Array but got:'.array2string($allMailboxesExt). 'Type:'.$type.' Prefix:'.$singleNameSpace['prefix']);
						continue;
						//$allMailboxesExt=array();
					}

					//error_log(__METHOD__.' ('.__LINE__.') '.' '.$type.'->'.array2string($allMailboxesExt));
					foreach ($allMailboxesExt as $mbx) {
						if (!isset($folderBasicInfo[$this->icServer->ImapServerId][$mbx['MAILBOX']]))
						{
							$folderBasicInfo[$this->icServer->ImapServerId][$mbx['MAILBOX']]=array(
								'MAILBOX'=>$mbx['MAILBOX'],
								'ATTRIBUTES'=>$mbx['ATTRIBUTES'],
								'delimiter'=>$mbx['delimiter'],//lowercase for some reason???
								'SUBSCRIBED'=>$mbx['SUBSCRIBED'],//seeded by getMailboxes
							);
							if ($mbx['SUBSCRIBED'] && !isset($subscribedFoldersForCache[$this->icServer->ImapServerId][$mbx['MAILBOX']]))
							{
								$subscribedFoldersForCache[$this->icServer->ImapServerId][$mbx['MAILBOX']] = $folderBasicInfo[$this->icServer->ImapServerId][$mbx['MAILBOX']];
							}
						}
						if ($mbx['SUBSCRIBED'] && (empty($foldersNameSpace[$type]['subscribed']) || !in_array($mbx['MAILBOX'],$foldersNameSpace[$type]['subscribed'])))
						{
							$foldersNameSpace[$type]['subscribed'][] = $mbx['MAILBOX'];
						}
						//echo __METHOD__;_debug_array($mbx);
						//error_log(__METHOD__.' ('.__LINE__.') '.array2string($mbx));
						if (isset($allMailBoxesExtSorted[$mbx['MAILBOX']])||
							isset($allMailBoxesExtSorted[$mbx['MAILBOX'].$foldersNameSpace[$type]['delimiter']])||
							(substr($mbx['MAILBOX'],-1)==$foldersNameSpace[$type]['delimiter'] && isset($allMailBoxesExtSorted[substr($mbx['MAILBOX'],0,-1)]))
						) continue;

						//echo '#'.$mbx['MAILBOX'].':'.array2string($mbx)."#<br>";
						$allMailBoxesExtSorted[$mbx['MAILBOX']] = $mbx;
					}
					if (is_array($allMailBoxesExtSorted)) ksort($allMailBoxesExtSorted);
					//_debug_array(array_keys($allMailBoxesExtSorted));
					$allMailboxes = array();
					foreach ((array)$allMailBoxesExtSorted as $mbx) {
						if (!in_array($mbx['MAILBOX'],$allMailboxes)) $allMailboxes[] = $mbx['MAILBOX'];
						//echo "Result:";_debug_array($allMailboxes);
					}
					$foldersNameSpace[$type]['all'] = $allMailboxes;
					if (is_array($foldersNameSpace[$type]['all'])) sort($foldersNameSpace[$type]['all']);
				}
			}
		}
		//subscribed folders may be used in getFolderStatus
		Cache::setCache(Cache::INSTANCE,'email','subscribedFolders'.trim($GLOBALS['egw_info']['user']['account_id']),$subscribedFoldersForCache,$expiration=60*60*1);
		//echo "<br>FolderNameSpace To Process:";_debug_array($foldersNameSpace);
		$autoFolderObjects = $folders = array();
		$autofolder_exists = array();
		foreach( array('personal', 'others', 'shared') as $type) {
			if(isset($foldersNameSpace[$type])) {
				if($_subscribedOnly) {
					if( !empty($foldersNameSpace[$type]['subscribed']) ) $listOfFolders = $foldersNameSpace[$type]['subscribed'];
				} else {
					if( !empty($foldersNameSpace[$type]['all'])) $listOfFolders = $foldersNameSpace[$type]['all'];
				}
				foreach((array)$listOfFolders as $folderName) {
					//echo "<br>FolderToCheck:$folderName<br>";
					//error_log(__METHOD__.__LINE__.'#Delimiter:'.$delimiter.':#'.$folderName);
					if ($_subscribedOnly && empty($foldersNameSpace[$type]['all'])) continue;//when subscribedonly, we fetch all folders in one go.
					if($_subscribedOnly && !(in_array($folderName, $foldersNameSpace[$type]['all'])||in_array($folderName.$foldersNameSpace[$type]['delimiter'], $foldersNameSpace[$type]['all']))) {
						#echo "$folderName failed to be here <br>";
						continue;
					}
					if (isset($folders[$folderName])) continue;
					if (isset($autoFolderObjects[$folderName])) continue;
					if (empty($delimiter)||$delimiter != $foldersNameSpace[$type]['delimiter']) $delimiter = $foldersNameSpace[$type]['delimiter'];
					$folderParts = explode($delimiter, $folderName);
					$shortName = array_pop($folderParts);

					$folderObject = new \stdClass;
					$folderObject->delimiter	= $delimiter;
					$folderObject->folderName	= $folderName;
					$folderObject->shortFolderName	= $shortName;
					if(!$_subscribedOnly) {
						#echo $folderName."->".$type."<br>";
						#_debug_array($foldersNameSpace[$type]['subscribed']);
						$folderObject->subscribed = in_array($folderName, (array)$foldersNameSpace[$type]['subscribed']);
					}

					if($_getCounters == true) {
						//error_log(__METHOD__.' ('.__LINE__.') '.' getCounter forFolder:'.$folderName);
						$folderObject->counter = $this->getMailBoxCounters($folderName);
					}
					if(strtoupper($folderName) == 'INBOX') {
						$folderName = 'INBOX';
						$folderObject->folderName	= 'INBOX';
						$folderObject->shortFolderName	= 'INBOX';
						$folderObject->displayName	= lang('INBOX');
						$folderObject->shortDisplayName = lang('INBOX');
						$folderObject->subscribed	= true;
					// translate the automatic Folders (Sent, Drafts, ...) like the INBOX
					} elseif (in_array($shortName,self::$autoFolders)) {
						$tmpfolderparts = explode($delimiter,$folderObject->folderName);
						array_pop($tmpfolderparts);
						$folderObject->displayName = implode($delimiter,$tmpfolderparts).$delimiter.lang($shortName);
						$folderObject->shortDisplayName = lang($shortName);
						unset($tmpfolderparts);
					} else {
						$folderObject->displayName = $folderObject->folderName;
						$folderObject->shortDisplayName = $shortName;
					}
					//$folderName = $folderName;
					if (in_array($shortName,self::$autoFolders)&&Mail\FolderHelpers::searchValueInFolderObjects($shortName,$autoFolderObjects)===false) {
						$autoFolderObjects[$folderName] = $folderObject;
					} else {
						$folders[$folderName] = $folderObject;
					}
					//error_log(__METHOD__.' ('.__LINE__.') '.':'.$folderObject->folderName);
					if (!isset(self::$specialUseFolders)) $this->getSpecialUseFolders ();
					if (isset(self::$specialUseFolders[$folderName]))
					{
						$autofolder_exists[$folderName] = self::$specialUseFolders[$folderName];
					}
				}
			}
		}
		if (is_array($autoFolderObjects) && !empty($autoFolderObjects)) {
			uasort($autoFolderObjects, function($a, $b) {
				$pos1 = array_search(trim($a->shortFolderName), self::$autoFolders);
				$pos2 = array_search(trim($b->shortFolderName), self::$autoFolders);
				return $pos1 == $pos2 ? 0 : ($pos1 < $pos2 ? -1 : 1);
			});
		}
		// check if some standard folders are missing and need to be created
		if (count($autofolder_exists) < count(self::$autoFolders) && $this->check_create_autofolders($autofolder_exists))
		{
			// if new folders have been created, re-read folders ignoring the cache
			return $this->getFolderObjects($_subscribedOnly, $_getCounters, $_alwaysGetDefaultFolders, false);	// false = do NOT use cache
		}
		if (is_array($folders)) uasort($folders, fn($a, $b) => strcasecmp($a->displayName, $b->displayName));
		//$folders2return = array_merge($autoFolderObjects,$folders);
		//_debug_array($folders2return); #exit;
		$folders2return[$this->icServer->ImapServerId] = array_merge((array)$inboxFolderObject,(array)$autoFolderObjects,(array)$folders);
		if (($_subscribedOnly && $_getCounters===false) ||
			($_subscribedOnly == false && $_getCounters===false &&
			isset($this->mailPreferences['showAllFoldersInFolderPane']) &&
			$this->mailPreferences['showAllFoldersInFolderPane']==1))
		{
			Cache::setCache(Cache::INSTANCE,'email','folderObjects'.trim($GLOBALS['egw_info']['user']['account_id']),$folders2return,$expiration=60*60*1);
		}
		Cache::setCache(Cache::INSTANCE,'email','folderBasicInfo'.trim($GLOBALS['egw_info']['user']['account_id']),$folderBasicInfo,$expiration=60*60*1);
		if (self::$debugTimes) self::logRunTimes($starttime,null,function_backtrace(),__METHOD__.' ('.__LINE__.') ');
		return $folders2return[$this->icServer->ImapServerId];
	}


	/**
	 * Check if all automatic folders exist and create them if not
	 *
	 * @param array $autofolders_exists existing folders, no need to check their existance again
	 * @return int number of new folders created
	 */
	function check_create_autofolders(array $autofolders_exists=array())
	{
		$num_created = 0;
		foreach(self::$autoFolders as $folder)
		{
			$created = false;
			if (!in_array($folder, $autofolders_exists) && $this->_getSpecialUseFolder($folder, true, $created) &&
				$created && $folder != 'Outbox')
			{
				$num_created++;
			}
		}
		return $num_created;
	}

	/**
	 * Create missing standard/special-use folders for a (shared/multi-user) mail account
	 *
	 * ticket #127441: new EGroupware users on a shared/multi-user mail account used to get their
	 * standard folders (Sent/Drafts/Templates/Trash/Junk) auto-created on first use - lost at some
	 * point. This is the restored, re-added entry point - meant to be called exactly ONCE, right
	 * when a new user is added to such an account (Api\Mail\Hooks::addaccount() -> Account::
	 * is_multiple() already filters to exactly that case, skipping personal accounts), NOT on every
	 * login/request - see check_create_autofolders()'s own cheap count()-based self-throttling for
	 * why the hot-path case doesn't need this. Deliberately bypasses _getSpecialUseFolder()'s
	 * JMAP-FALLTHROUGH-GUARD (see that method's own docblock) - the underlying existence-check/
	 * create calls are actually JMAP-safe, the guard just isn't worth paying on every hot-path call.
	 *
	 * Unlike check_create_autofolders(), also covers 'Archive' - NOT auto-created with a guessed
	 * name when unconfigured (same as _getSpecialUseFolder()'s own 'Archive' branch, which only
	 * ever verifies/reports an explicitly configured acc_folder_archive) - an empty/unset Archive
	 * folder is silently skipped here, not an error.
	 *
	 * Never throws - a broken mail-server connection must not stall/abort the account-creation (or
	 * LDAP/UCS sync) transaction this gets called from; Hooks::run_plugin_hooks() already wraps its
	 * own callers in a try/catch too, this is a second layer so calling this directly is safe too.
	 *
	 * @return int number of newly created folders (0 on any failure)
	 */
	function createMissingAutoFolders() : int
	{
		$num_created = 0;
		foreach (array_merge(self::$autoFolders, ['Archive']) as $type)
		{
			try
			{
				$created = false;
				if ($this->_getSpecialUseFolder($type, true, $created, true) && $created && $type != 'Outbox')
				{
					$num_created++;
				}
			}
			catch (\Throwable $e)
			{
				error_log(__METHOD__." failed to create '$type' folder for profile {$this->profileID}: ".$e->getMessage());
			}
		}
		return $num_created;
	}

	/**
	 * getMailBoxCounters
	 *
	 * function to retrieve the counters for a given folder
	 * @param string $folderName
	 * @param boolean $_returnObject return the counters as object rather than an array
	 * @param bool $getModSeq true: query highestmodseq (returned in uppercase!)
	 * @return mixed false or array of counters array(MESSAGES,UNSEEN,RECENT,UIDNEXT,UIDVALIDITY) or object
	 */
	function getMailBoxCounters($folderName,$_returnObject=true, bool $getModSeq=false)
	{
		try
		{
			$folderStatus = $this->icServer->getMailboxCounters($folderName, $getModSeq);
			//error_log(__METHOD__.' ('.__LINE__.') '.$folderName.": FolderStatus:".array2string($folderStatus).function_backtrace());
		}
		catch (\Exception $e)
		{
			if (self::$debug) error_log(__METHOD__." returned FolderStatus for Folder $folderName:".$e->getMessage());
			return false;
		}
		if(is_array($folderStatus))
		{
			if (!$_returnObject)
			{
				return $folderStatus;
			}
			$status =  new \stdClass;
			$status->messages   = $folderStatus['MESSAGES'];
			$status->unseen     = $folderStatus['UNSEEN'];
			$status->recent     = $folderStatus['RECENT'];
			$status->uidnext        = $folderStatus['UIDNEXT'];
			$status->uidvalidity    = $folderStatus['UIDVALIDITY'];
			if ($getModSeq)
			{
				$status->highestmodseq    = $folderStatus['HIGHESTMODSEQ'];
			}
			return $status;
		}
		return false;
	}

	/**
	 * getMailBoxesRecursive
	 *
	 * function to retrieve mailboxes recursively from given mailbox
	 * @param string $_mailbox
	 * @param string $delimiter
	 * @param string $prefix
	 * @param string $reclevel 0, counter to keep track of the current recursionlevel
	 * @return array of mailboxes
	 */
	function getMailBoxesRecursive($_mailbox, $delimiter, $prefix, $reclevel=0)
	{
		#echo __METHOD__." retrieve SubFolders for $_mailbox$delimiter <br>";
		$maxreclevel=25;
		if ($reclevel > $maxreclevel) {
			error_log( __METHOD__." Recursion Level Exeeded ($reclevel) while looking up $_mailbox$delimiter ");
			return array();
		}
		$reclevel++;
		// clean up double delimiters
		$_mailbox = preg_replace('~'.($delimiter == '.' ? "\\".$delimiter:$delimiter).'+~s',$delimiter,$_mailbox);
		//get that mailbox in question
		$mbx = $this->icServer->getMailboxes($_mailbox,1,true);
		$mbxkeys = array_keys($mbx);
		#_debug_array($mbx);
//error_log(__METHOD__.' ('.__LINE__.') '.' Delimiter:'.array2string($delimiter));
//error_log(__METHOD__.' ('.__LINE__.') '.array2string($mbx));
		// Example: Array([INBOX/GaGa] => Array([MAILBOX] => INBOX/GaGa[ATTRIBUTES] => Array([0] => \\unmarked)[delimiter] => /))
		if (is_array($mbx[$mbxkeys[0]]["ATTRIBUTES"]) && (in_array('\HasChildren',$mbx[$mbxkeys[0]]["ATTRIBUTES"]) || in_array('\Haschildren',$mbx[$mbxkeys[0]]["ATTRIBUTES"]) || in_array('\haschildren',$mbx[$mbxkeys[0]]["ATTRIBUTES"]))) {
			// if there are children fetch them
			//echo $mbx[$mbxkeys[0]]['MAILBOX']."<br>";

			$buff = $this->icServer->getMailboxes($mbx[$mbxkeys[0]]['MAILBOX'].($mbx[$mbxkeys[0]]['MAILBOX'] == $prefix ? '':$delimiter),2,false);
			//$buff = $this->icServer->getMailboxes($mbx[$mbxkeys[0]]['MAILBOX'],2,false);
			//_debug_array($buff);
			$allMailboxes = array();
			foreach ($buff as $mbxname) {
//error_log(__METHOD__.' ('.__LINE__.') '.array2string($mbxname));
				$mbxname = preg_replace('~'.($delimiter == '.' ? "\\".$delimiter:$delimiter).'+~s',$delimiter,$mbxname['MAILBOX']);
				#echo "About to recur in level $reclevel:".$mbxname."<br>";
				if ( $mbxname != $mbx[$mbxkeys[0]]['MAILBOX'] && $mbxname != $prefix  && $mbxname != $mbx[$mbxkeys[0]]['MAILBOX'].$delimiter)
				{
					$allMailboxes = array_merge($allMailboxes, self::getMailBoxesRecursive($mbxname, $delimiter, $prefix, $reclevel));
				}
			}
			if (!(in_array('\NoSelect',$mbx[$mbxkeys[0]]["ATTRIBUTES"]) || in_array('\Noselect',$mbx[$mbxkeys[0]]["ATTRIBUTES"]) || in_array('\noselect',$mbx[$mbxkeys[0]]["ATTRIBUTES"]))) $allMailboxes[] = $mbx[$mbxkeys[0]]['MAILBOX'];
			return $allMailboxes;
		} else {
			return array($_mailbox);
		}
	}

	/**
	 * _getSpecialUseFolder
	 * abstraction layer for getDraftFolder, getTemplateFolder, getTrashFolder and getSentFolder
	 * @param string $_type the type to fetch (Drafts|Template|Trash|Sent)
	 * @param boolean $_checkexistance trigger check for existance
	 * @param boolean& $created =null on return true: if folder was just created, false if not
	 * @param boolean $_bypassJmapGuard =false true: skip the JMAP-FALLTHROUGH-GUARD below and run
	 *  the real existence-check/auto-create logic for a JMAP/Stalwart account too - safe to do
	 *  (folderExists()->mailboxExist()->openMailbox() and createFolder()->createMailbox()/
	 *  subscribeMailbox() are all already JMAP-native overrides on Mail\Imap\Jmap), the guard only
	 *  exists to skip a now-pointless existence re-check on every hot-path call (ticket #127441's
	 *  createMissingAutoFolders() is the one caller meant to pass true, exactly once per new user)
	 * @return mixed string or false
	 */
	function _getSpecialUseFolder($_type, $_checkexistance=TRUE, &$created=null, $_bypassJmapGuard=false)
	{
		static $types = array(
			'Drafts'   => array('profileKey'=>'acc_folder_draft','autoFolderName'=>'Drafts'),
			'Template' => array('profileKey'=>'acc_folder_template','autoFolderName'=>'Templates'),
			'Trash'    => array('profileKey'=>'acc_folder_trash','autoFolderName'=>'Trash'),
			'Sent'     => array('profileKey'=>'acc_folder_sent','autoFolderName'=>'Sent'),
			'Junk'     => array('profileKey'=>'acc_folder_junk','autoFolderName'=>'Junk'),
			'Outbox'   => array('profileKey'=>'acc_folder_outbox','autoFolderName'=>'Outbox'),
			'Archive'   => array('profileKey'=>'acc_folder_archive','autoFolderName'=>'Archive'),
		);
		if ($_type == 'Templates') $_type = 'Template';	// for some reason self::$autofolders uses 'Templates'!
		$created = false;
		if (!isset($types[$_type]))
		{
			error_log(__METHOD__.' ('.__LINE__.') '.' '.$_type.' not supported for '.__METHOD__);
			return false;
		}
		if (!isset(self::$specialUseFolders) || empty(self::$specialUseFolders)) self::$specialUseFolders = $this->getSpecialUseFolders();

		//highest precedence
		try
		{
			$_folderName = $this->icServer->{$types[$_type]['profileKey']};
		}
		catch (\Exception $e)
		{
			// we know that outbox is not supported, but we use this here, as we autocreate expected SpecialUseFolders in this function
			if ($_type != 'Outbox') error_log(__METHOD__.' ('.__LINE__.') '.' Failed to retrieve Folder for '.array2string($types[$_type]).":".$e->getMessage());
			$_folderName = false;
		}
		// JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]):
		// skips the existence-check/auto-create logic below for a JMAP/Stalwart account on every
		// hot-path call (compose/send/delete/...) - NOT because it's actually unsafe any more
		// (folderExists()->mailboxExist()->openMailbox() and createFolder()->createMailbox()/
		// subscribeMailbox() are all already JMAP-native overrides on Mail\Imap\Jmap, confirmed
		// 2026-11-04 while fixing ticket #127441 - this guard predates those overrides, back when
		// they really did fall through to a real raw IMAP login against acc_imap_host:acc_imap_port,
		// which for Stalwart is the JMAP(S) endpoint, eg. :443, not the IMAP one, eg. :993, hanging
		// or getting back a "400 Bad Request" from nginx), but because re-verifying on every single
		// call is pointless once the folder is known-good: special-use folders are already resolved
		// JMAP-natively at wizard time (admin_mail::jmapMailboxes()), so the configured name can
		// just be trusted on the hot path. $_bypassJmapGuard=true (createMissingAutoFolders(), run
		// ONCE per new user via the addaccount hook, not on every login) deliberately runs the real
		// check+create instead, to actually restore missing folders when they're not there yet.
		if ($this->icServer instanceof Mail\Imap\Jmap && !$_bypassJmapGuard)
		{
			return $_folderName ?: false;
		}
		// do not try to autocreate configured Archive-Folder. Return false if configured folder does not exist
		if ($_type == 'Archive') {
			if ($_folderName && $_checkexistance && strtolower($_folderName) !='none' && !$this->folderExists($_folderName,true)) {
				return false;
			} else {
				return $_folderName;
			}

		}
		// does the folder exist??? (is configured/preset, but non-existent)
		if ($_folderName && $_checkexistance && strtolower($_folderName) !='none' && !$this->folderExists($_folderName,true)) {
			try
			{
				$error = null;
				if (($_folderName = $this->createFolder('', $_folderName, $error))) $created = true;
				if ($error) error_log(__METHOD__.' ('.__LINE__.') '.' Failed to create Folder '.$_folderName." for $_type:".$error);
			}
			catch(Exception $e)
			{
				error_log(__METHOD__.' ('.__LINE__.') '.' Failed to create Folder '.$_folderName." for $_type:".$e->getMessage().':'.function_backtrace());
				$_folderName = false;
			}
		}
		// not sure yet if false is the correct behavior on none
		if ($_folderName =='none') return 'none' ; //false;
		//no (valid) folder found yet; try specialUseFolders
		if (empty($_folderName) && is_array(self::$specialUseFolders) && ($f = array_search($_type,self::$specialUseFolders))) $_folderName = $f;
		//no specialUseFolder; try some Defaults
		if (empty($_folderName) && isset($types[$_type]))
		{
			$nameSpace = $this->_getNameSpaces();
			$prefix='';
			foreach ($nameSpace as $nSp)
			{
				if ($nSp['type']=='personal')
				{
					//error_log(__METHOD__.__LINE__.array2string($nSp));
					$prefix = $nSp['prefix'];
					break;
				}
			}
			if ($this->folderExists($prefix.$types[$_type]['autoFolderName'],true))
			{
				$_folderName = $prefix.$types[$_type]['autoFolderName'];
			}
			else
			{
				try
				{
					$error = null;
					$this->createFolder('', $prefix.$types[$_type]['autoFolderName'],$error);
					$_folderName = $prefix.$types[$_type]['autoFolderName'];
					if ($error) error_log(__METHOD__.' ('.__LINE__.') '.' Failed to create Folder '.$_folderName." for $_type:".$error);
				}
				catch(Exception $e)
				{
					error_log(__METHOD__.' ('.__LINE__.') '.' Failed to create Folder '.$_folderName." for $_type:".$e->getMessage());
					$_folderName = false;
				}
			}
		}
		return $_folderName;
	}

	/**
	 * getFolderByType wrapper for _getSpecialUseFolder Type as param
	 * @param string $type foldertype to look for
	 * @param boolean $_checkexistance trigger check for existance
	 * @return mixed string or false
	 */
	function getFolderByType($type, $_checkexistance=false)
	{
		return $this->_getSpecialUseFolder($type, $_checkexistance);
	}

	/**
	 * getJunkFolder wrapper for _getSpecialUseFolder Type Junk
	 * @param boolean $_checkexistance trigger check for existance
	 * @return mixed string or false
	 */
	function getJunkFolder($_checkexistance=TRUE)
	{
		return $this->_getSpecialUseFolder('Junk', $_checkexistance);
	}

	/**
	 * getDraftFolder wrapper for _getSpecialUseFolder Type Drafts
	 * @param boolean $_checkexistance trigger check for existance
	 * @return mixed string or false
	 */
	function getDraftFolder($_checkexistance=TRUE)
	{
		return $this->_getSpecialUseFolder('Drafts', $_checkexistance);
	}

	/**
	 * getTemplateFolder wrapper for _getSpecialUseFolder Type Template
	 * @param boolean $_checkexistance trigger check for existance
	 * @return mixed string or false
	 */
	function getTemplateFolder($_checkexistance=TRUE)
	{
		return $this->_getSpecialUseFolder('Template', $_checkexistance);
	}

	/**
	 * getTrashFolder wrapper for _getSpecialUseFolder Type Trash
	 * @param boolean $_checkexistance trigger check for existance
	 * @return mixed string or false
	 */
	function getTrashFolder($_checkexistance=TRUE)
	{
		return $this->_getSpecialUseFolder('Trash', $_checkexistance);
	}

	/**
	 * Is $_folder marked by the IMAP server itself with the SPECIAL-USE \Trash attribute
	 *
	 * Ticket #126811 (2026-11-05, Gerald Franck / Birgit): an account can end up with two
	 * trash-like folders when the configured acc_folder_trash (checked by isTrashFolder())
	 * doesn't match the server's own \Trash-flagged mailbox (eg. a leftover provider-default
	 * "INBOX.Trash" next to a localized "INBOX.Papierkorb" actually used/displayed) -
	 * deleting from whichever one the user is actually looking at must still really delete
	 * the message, not silently re-file it into the other one, so callers deciding whether
	 * to force a real delete should check this in addition to isTrashFolder().
	 *
	 * @param string $_folder
	 * @return bool
	 */
	function isSpecialUseTrashFolder($_folder)
	{
		try
		{
			$attributes = $this->getFolderStatus($_folder, false, true)['attributes'] ?? [];
		}
		catch (\Exception $e)
		{
			return false;
		}
		return in_array('\\trash', array_map('strtolower', (array)$attributes));
	}

	/**
	 * getSentFolder wrapper for _getSpecialUseFolder Type Sent
	 * @param boolean $_checkexistance trigger check for existance
	 * @return mixed string or false
	 */
	function getSentFolder($_checkexistance=TRUE)
	{
		return $this->_getSpecialUseFolder('Sent', $_checkexistance);
	}

	/**
	 * getOutboxFolder wrapper for _getSpecialUseFolder Type Outbox
	 * @param boolean $_checkexistance trigger check for existance
	 * @return mixed string or false
	 */
	function getOutboxFolder($_checkexistance=TRUE)
	{
		return $this->_getSpecialUseFolder('Outbox', $_checkexistance);
	}

	/**
	 * getArchiveFolder wrapper for _getSpecialUseFolder Type Archive
	 * @param boolean $_checkexistance trigger check for existance . We do no autocreation for configured Archive folder
	 * @return mixed string or false
	 */
	function getArchiveFolder($_checkexistance=TRUE)
	{
		return $this->_getSpecialUseFolder('Archive', $_checkexistance);
	}

	/**
	 * Translate a possibly-canonical "/"-joined folder path back to this connection's real IMAP
	 * mailbox name, so isSentFolder()/isDraftFolder()/isTrashFolder()/isTemplateFolder()'s own
	 * plain string comparison against the account's raw configured special-use folder name
	 * (acc_folder_sent/_draft/_trash/_template, see _getSpecialUseFolder()) isn't fooled by a
	 * delimiter mismatch. Idempotent/safe on an already-real name (Mail\Jmap\Imap::hordeMailbox()'s
	 * own guarantee - a no-op whenever the real delimiter is "/" or the input has no "/" at all),
	 * so classic callers already passing a real name (mail_zpush, Send.php, Compose.php, ...) are
	 * unaffected.
	 *
	 * Found live (ticket #128991): opening a message from the Drafts folder failed to redirect to
	 * compose on a shim (local-JMAP, classic IMAP) account whose real IMAP hierarchy delimiter is
	 * "." - Ui::displayMessage()'s classic branch reads $hA['folder'] from the row-id, which is
	 * ALWAYS canonical "/"-joined for a shim account (Jmap\Imap::emailFromFetch()'s own
	 * canonicalPath() encoding, see [[project_mail_canonical_path_delimiter_fix]]) - comparing
	 * that against the raw "INBOX.Drafts" never matched ("INBOX/Drafts" is not a substring of
	 * "INBOX.Drafts" or vice versa). Worked by coincidence whenever the real delimiter is "/".
	 *
	 * @param string $_folderName
	 * @return string
	 */
	private function realFolderName(string $_folderName) : string
	{
		return $this->icServer instanceof \Horde_Imap_Client_Socket ?
			Mail\Jmap\Imap::hordeMailbox($this->icServer, $_folderName) : $_folderName;
	}

	/**
	 * isSentFolder is the given folder the sent folder or at least a subfolder of it
	 * @param string $_folderName folder to perform the check on
	 * @param boolean $_checkexistance trigger check for existance
	 * @param boolean $_exactMatch make the check more strict. return false if folder is subfolder only
	 * @return boolean
	 */
	function isSentFolder($_folderName, $_checkexistance=TRUE, $_exactMatch=false)
	{
		$sentFolder = $this->getSentFolder($_checkexistance);
		if(empty($sentFolder)) {
			return false;
		}
		$_folderName = $this->realFolderName($_folderName);
		// does the folder exist???
		if ($_checkexistance && !$this->folderExists($_folderName)) {
			return false;
		}

		if ($_exactMatch)
		{
			if(false !== stripos($_folderName, $sentFolder)&& strlen($_folderName)==strlen($sentFolder)) {
				return true;
			} else {
				return false;
			}
		} else {
			if(false !== stripos($_folderName, $sentFolder)) {
				return true;
			} else {
				return false;
			}
		}
	}

	/**
	 * checks if the Outbox folder exists and is part of the foldername to be checked
	 * @param string $_folderName folder to perform the check on
	 * @param boolean $_checkexistance trigger check for existance
	 * @param boolean $_exactMatch make the check more strict. return false if folder is subfolder only
	 * @return boolean
	 */
	function isOutbox($_folderName, $_checkexistance=TRUE, $_exactMatch=false)
	{
		if (stripos($_folderName, 'Outbox')===false) {
			return false;
		}
		// does the folder exist???
		if ($_checkexistance && $GLOBALS['egw_info']['user']['apps']['activesync'] && !$this->folderExists($_folderName)) {
			$outboxFolder = $this->getOutboxFolder($_checkexistance);
			if ($_exactMatch)
			{
				if(false !== stripos($_folderName, $outboxFolder)&& strlen($_folderName)==strlen($outboxFolder)) {
					return true;
				} else {
					return false;
				}
			} else {
				if(false !== stripos($_folderName, $outboxFolder)) {
					return true;
				} else {
					return false;
				}
			}
		}
		return true;
	}

	/**
	 * isDraftFolder is the given folder the sent folder or at least a subfolder of it
	 * @param string $_folderName folder to perform the check on
	 * @param boolean $_checkexistance trigger check for existance
	 * @param boolean $_exactMatch make the check more strict. return false if folder is subfolder only
	 * @return boolean
	 */
	function isDraftFolder($_folderName, $_checkexistance=TRUE, $_exactMatch=false)
	{
		$draftFolder = $this->getDraftFolder($_checkexistance);
		if(empty($draftFolder)) {
			return false;
		}
		$_folderName = $this->realFolderName($_folderName);
		// does the folder exist???
		if ($_checkexistance && !$this->folderExists($_folderName)) {
			return false;
		}
		if (is_a($_folderName,"Horde_Imap_Client_Mailbox")) $_folderName = $_folderName->utf8;
		if ($_exactMatch)
		{
			if(false !== stripos($_folderName, $draftFolder)&& strlen($_folderName)==strlen($draftFolder)) {
				return true;
			} else {
				return false;
			}
		} else {
			if(false !== stripos($_folderName, $draftFolder)) {
				return true;
			} else {
				return false;
			}
		}
	}

	/**
	 * isTrashFolder is the given folder the sent folder or at least a subfolder of it
	 * @param string $_folderName folder to perform the check on
	 * @param boolean $_checkexistance trigger check for existance
	 * @param boolean $_exactMatch make the check more strict. return false if folder is subfolder only
	 * @return boolean
	 */
	function isTrashFolder($_folderName, $_checkexistance=TRUE, $_exactMatch=false)
	{
		$trashFolder = $this->getTrashFolder($_checkexistance);
		if(empty($trashFolder)) {
			return false;
		}
		$_folderName = $this->realFolderName($_folderName);
		// does the folder exist???
		if ($_checkexistance && !$this->folderExists($_folderName)) {
			return false;
		}

		if ($_exactMatch)
		{
			if(false !== stripos($_folderName, $trashFolder)&& strlen($_folderName)==strlen($trashFolder)) {
				return true;
			} else {
				return false;
			}
		} else {
			if(false !== stripos($_folderName, $trashFolder)) {
				return true;
			} else {
				return false;
			}
		}
	}

	/**
	 * isTemplateFolder is the given folder the sent folder or at least a subfolder of it
	 * @param string $_folderName folder to perform the check on
	 * @param boolean $_checkexistance trigger check for existance
	 * @param boolean $_exactMatch make the check more strict. return false if folder is subfolder only
	 * @return boolean
	 */
	function isTemplateFolder($_folderName, $_checkexistance=TRUE, $_exactMatch=false)
	{
		$templateFolder = $this->getTemplateFolder($_checkexistance);
		if(empty($templateFolder)) {
			return false;
		}
		$_folderName = $this->realFolderName($_folderName);
		// does the folder exist???
		if ($_checkexistance && !$this->folderExists($_folderName)) {
			return false;
		}
		if ($_exactMatch)
		{
			if(false !== stripos($_folderName, $templateFolder)&& strlen($_folderName)==strlen($templateFolder)) {
				return true;
			} else {
				return false;
			}
		} else {
			if(false !== stripos($_folderName, $templateFolder)) {
				return true;
			} else {
				return false;
			}
		}
	}

	/**
	 * folderExists checks for existance of a given folder
	 * @param string $_folder folder to perform the check on
	 * @param boolean $_forceCheck trigger check for existance on icServer
	 * @return mixed string or false
	 */
	function folderExists($_folder, $_forceCheck=false)
	{
		static $folderInfo = null;
		$forceCheck = $_forceCheck;
		if (empty($_folder))
		{
			// this error is more or less without significance, unless we force the check
			if ($_forceCheck===true) error_log(__METHOD__.' ('.__LINE__.') '.' Called with empty Folder:'.$_folder.function_backtrace());
			return false;
		}
		// when check is not enforced , we assume a folder represented as Horde_Imap_Client_Mailbox as existing folder
		if (is_a($_folder,"Horde_Imap_Client_Mailbox")&&$_forceCheck===false) return true;
		if (is_a($_folder,"Horde_Imap_Client_Mailbox")) $_folder =  $_folder->utf8;
		// reduce traffic within the Instance per User; Expire every 5 hours
		//error_log(__METHOD__.' ('.__LINE__.') '.' Called with Folder:'.$_folder.function_backtrace());
		if (!isset($folderInfo)) $folderInfo = Cache::getCache(Cache::INSTANCE,'email','icServerFolderExistsInfo'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),$expiration=60*60*5) ?? [];
		//error_log(__METHOD__.' ('.__LINE__.') '.'Cached Info on Folder:'.$_folder.' for Profile:'.$this->profileID.($forceCheck?'(forcedCheck)':'').':'.array2string($folderInfo));
		if (!empty($folderInfo) && isset($folderInfo[$this->profileID]) && isset($folderInfo[$this->profileID][$_folder]) && $forceCheck===false)
		{
			//error_log(__METHOD__.' ('.__LINE__.') '.' Using cached Info on Folder:'.$_folder.' for Profile:'.$this->profileID);
			return $folderInfo[$this->profileID][$_folder];
		}
		else
		{
			if ($forceCheck === false)
			{
				//error_log(__METHOD__.' ('.__LINE__.') '.' No cached Info on Folder:'.$_folder.' for Profile:'.$this->profileID.' FolderExistsInfoCache:'.array2string($folderInfo[$this->profileID]));
				$forceCheck = true; // try to force the check, in case there is no connection, we may need that
			}
		}

		// does the folder exist???
		//error_log(__METHOD__."->Connected?".$this->icServer->_connected.", ".$_folder.", ".($forceCheck?' forceCheck activated':'dont check on server'));
		if ( $forceCheck || empty($folderInfo) || !isset($folderInfo[$this->profileID]) || !isset($folderInfo[$this->profileID][$_folder])) {
			//error_log(__METHOD__."->NotConnected and forceCheck with profile:".$this->profileID);
			//return false;
			//try to connect
			$folderInfo[$this->profileID] = array();
		}
		try
		{
			$folderInfo[$this->profileID][$_folder] = $this->icServer->mailboxExist($_folder);
		}
		catch (\Exception $e)
		{
			error_log(__METHOD__.__LINE__.$e->getMessage().($e->details?', '.$e->details:''));
			self::$profileDefunct[$this->profileID]=$e->getMessage().($e->details?', '.$e->details:'');
			$folderInfo[$this->profileID][$_folder] = false;
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.' Folder Exists:'.$folderInfo[$this->profileID][$_folder].function_backtrace());

		if(!empty($folderInfo) && isset($folderInfo[$this->profileID][$_folder]) &&
			$folderInfo[$this->profileID][$_folder] !== true)
		{
			$folderInfo[$this->profileID][$_folder] = false; // set to false, whatever it was (to have a valid returnvalue for the static return)
		}
		Cache::setCache(Cache::INSTANCE,'email','icServerFolderExistsInfo'.trim($GLOBALS['egw_info']['user']['account_id']),$folderInfo,$expiration=60*60*5);
		return (!empty($folderInfo) && isset($folderInfo[$this->profileID][$_folder]) ? $folderInfo[$this->profileID][$_folder] : false);
	}

	/**
	 * remove any messages which are marked as deleted or
	 * remove any messages from the trashfolder
	 *
	 * @param string _folderName the foldername
	 * @return nothing
	 */
	function compressFolder($_folderName = false)
	{
		$folderName	= $_folderName ?: $this->sessionData['mailbox'];
		$deleteOptions	= $GLOBALS['egw_info']['user']['preferences']['mail']['deleteOptions'];

		$this->icServer->openMailbox($folderName);

		if(($this->isTrashFolder($folderName, false, true) || $this->isSpecialUseTrashFolder($folderName)) && $deleteOptions == "move_to_trash") {
			$this->deleteMessages('all',$folderName,'remove_immediately');
		} else {
			$this->icServer->expunge($folderName);
		}
	}

	/**
	 * delete a Message
	 *
	 * @param mixed array/string _messageUID array of ids to flag, or 'all'
	 * @param string _folder foldername
	 * @param string _forceDeleteMethod - "no", or deleteMethod like 'move_to_trash',"remove_immediately"
	 * @param string|null $_folderID RowIdParts::$folderID (raw, un-resolved) - see
	 *  jmapDeleteMessages()'s own docblock; only needed for a mail:share-shared mailbox
	 *
	 * @return bool true, as we do not handle return values yet
	 * @throws Exception
	 */
	function deleteMessages($_messageUID, $_folder=NULL, $_forceDeleteMethod='no', ?string $_folderID=null)
	{
		if (($jmapResult = $this->jmapDeleteMessages($_messageUID, $_folder, $_forceDeleteMethod, $_folderID)) !== null)
		{
			return $jmapResult;
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.'->'.array2string($_messageUID).','.array2string($_folder).', '.$_forceDeleteMethod);
		$oldMailbox = '';
		if (empty($_folder) && !empty($this->sessionData['mailbox'])) $_folder = $this->sessionData['mailbox'];
		if (empty($_messageUID))
		{
			if (self::$debug) error_log(__METHOD__." no messages Message(s): ".implode(',',$_messageUID));
			return false;
		}
		elseif ($_messageUID==='all')
		{
			$_messageUID= null;
		}
		else
		{
			$uidsToDelete = new Horde_Imap_Client_Ids();
			if (!(is_object($_messageUID) || is_array($_messageUID))) $_messageUID = (array)$_messageUID;
			$uidsToDelete->add($_messageUID);
		}
		$deleteOptions = $_forceDeleteMethod; // use forceDeleteMethod if not "no", or unknown method
		if ($_forceDeleteMethod === 'no' || !in_array($_forceDeleteMethod,array('move_to_trash',"remove_immediately"))) $deleteOptions  = ($this->mailPreferences['deleteOptions']?:"move_to_trash");
		//error_log(__METHOD__.' ('.__LINE__.') '.'->'.array2string($_messageUID).','.$_folder.'/'.$this->sessionData['mailbox'].' Option:'.$deleteOptions);
		$trashFolder    = $this->getTrashFolder();
		$draftFolder	= $this->getDraftFolder(); //$GLOBALS['egw_info']['user']['preferences']['mail']['draftFolder'];
		$templateFolder = $this->getTemplateFolder(); //$GLOBALS['egw_info']['user']['preferences']['mail']['templateFolder'];
		if(($this->isTrashFolder($_folder, false, true) || $this->isSpecialUseTrashFolder($_folder)) && $deleteOptions == "move_to_trash") {
			$deleteOptions = "remove_immediately";
		}
		if($this->icServer->getCurrentMailbox() != $_folder) {
			$oldMailbox = $this->icServer->getCurrentMailbox();
			$this->icServer->openMailbox($_folder);
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.'->'.array2string($_messageUID).','.$_folder.'/'.$this->sessionData['mailbox'].' Option:'.$deleteOptions);
		$updateCache = false;
		switch($deleteOptions) {
			case "move_to_trash":
				//error_log(__METHOD__.' ('.__LINE__.') ');
				$updateCache = true;
				if(!empty($trashFolder)) {
					if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '.implode(' : ', $_messageUID));
					if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '."$trashFolder <= $_folder / ". $this->sessionData['mailbox']);
					// copy messages
					try
					{
						$this->icServer->copy($_folder, $trashFolder, array('ids'=>$uidsToDelete,'move'=>true));
					}
					catch (\Exception $e)
					{
						throw new Exception("Failed to move Messages (".array2string($uidsToDelete).") from Folder $_folder to $trashFolder Error:".$e->getMessage());
					}
				}
				break;

			case "remove_immediately":
				//error_log(__METHOD__.' ('.__LINE__.') ');
				$updateCache = true;
				if (!isset($_messageUID)) $_messageUID='all';
				if (is_object($_messageUID))
				{
					$this->flagMessages('delete', $_messageUID, $_folder);
				}
				else
				{
					foreach((array)$_messageUID as $key =>$uid)
					{
						//flag messages, that are flagged for deletion as seen too
						$this->flagMessages('delete', $uid, $_folder);
					}
				}
				$examineMailbox = $this->icServer->examineMailbox($_folder);
				// examine the folder and if there are messages then try to delete the messages finaly
				if (is_array($examineMailbox) && $examineMailbox['MESSAGES'] > 0) $this->icServer->expunge($_folder);
				break;
		}
		if($oldMailbox != '') {
			$this->icServer->openMailbox($oldMailbox);
		}

		return true;
	}

	/**
	 * flag a Message
	 *
	 * @param string _flag (readable name)
	 * @param mixed array/string _messageUID array of ids to flag, or 'all'
	 * @param string _folder foldername
	 * @param string|null $_folderID RowIdParts::$folderID (raw, un-resolved) - see
	 *  jmapFlagMessages()'s own docblock; only needed for a mail:share-shared mailbox
	 *
	 * @todo handle handle icserver->setFlags returnValue
	 *
	 * @return bool true, as we do not handle icserver->setFlags returnValue
	 */
	function flagMessages($_flag, $_messageUID, $_folder=NULL, ?string $_folderID=null)
	{
		if (($jmapResult = $this->jmapFlagMessages($_flag, $_messageUID, $_folderID)) !== null)
		{
			return $jmapResult;
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.'->' .$_flag." ".array2string($_messageUID).",$_folder /".$this->sessionData['mailbox']);
		if (empty($_messageUID))
		{
			if (self::$debug) error_log(__METHOD__." no messages Message(s): ".implode(',',$_messageUID));
			return false;
		}
		// JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]): jmapFlagMessages()
		// above already handles every JMAP-native id shape - reaching here on a JMAP icServer means
		// a numeric/classic-style $_messageUID that has no raw IMAP connection to fall back to
		// either (found live 2026-08-27: openMailbox() raw-socket-connecting to a JMAP(S)-only
		// endpoint, "Error when communicating with the mail server" - and worse, that failed Horde
		// connection attempt appears to poison the memoized Account::imapServer() instance for
		// unrelated LATER calls too, e.g. mail_compose's own Api\Mail::getInstance() failing right
		// after). No classic fallback possible here, same as jmapFlagMessages()'s own catch block.
		if ($this->icServer instanceof Mail\Imap\Jmap)
		{
			return false;
		}
		$this->icServer->openMailbox($_folder ?: $this->sessionData['mailbox']);
		$folder = $this->icServer->getCurrentMailbox();
		if (is_array($_messageUID)&& count($_messageUID)>50)
		{
			$count = $this->getMailBoxCounters($folder,true);
			if ($count->messages == count($_messageUID)) $_messageUID='all';
		}

		if ($_messageUID==='all')
		{
			$messageUIDs = array('all');
		}
		else
		{
			if (!(is_object($_messageUID) || is_array($_messageUID))) $_messageUID = (array)$_messageUID;
			$messageUIDs = array_chunk($_messageUID,50,true);
		}
		try
		{
			foreach($messageUIDs as &$uids)
			{
				if ($uids==='all')
				{
					$uidsToModify=null;
				}
				else
				{
					$uidsToModify = new Horde_Imap_Client_Ids();
					$uidsToModify->add($uids);
				}
				switch($_flag) {
					case "delete":
						$this->icServer->store($folder, array('add'=>array('\\Deleted'), 'ids'=> $uidsToModify));
						break;
					case "undelete":
						$this->icServer->store($folder, array('remove'=>array('\\Deleted'), 'ids'=> $uidsToModify));
						break;
					case "flagged":
						$this->icServer->store($folder, array('add'=>array('\\Flagged'), 'ids'=> $uidsToModify));
						break;
					case "read":
					case "seen":
						$this->icServer->store($folder, array('add'=>array('\\Seen'), 'ids'=> $uidsToModify));
						break;
					case "forwarded":
						$this->icServer->store($folder, array('add'=>array('$Forwarded'), 'ids'=> $uidsToModify));
						//fall through
					case "answered":
						$this->icServer->store($folder, array('add'=>array('\\Answered'), 'ids'=> $uidsToModify));
						break;
					case "unflagged":
						// a colored custom flag implies \Flagged, so clearing it must remove every colored keyword too
						$this->icServer->store($folder, array('remove'=>array('\\Flagged','$customflag1','$customflag2','$customflag3','$customflag4','$customflag5'), 'ids'=> $uidsToModify));
						break;
					case "unread":
					case "unseen":
						$this->icServer->store($folder, array('remove'=>array('\\Seen','\\Answered','$Forwarded'), 'ids'=> $uidsToModify));
						break;
					case "mdnsent":
						$this->icServer->store($folder, array('add'=>array('MDNSent'), 'ids'=> $uidsToModify));
						break;
					case "mdnnotsent":
						$this->icServer->store($folder, array('add'=>array('MDNnotSent'), 'ids'=> $uidsToModify));
						break;
					case "label1":
					case "labelone":
						$this->icServer->store($folder, array('add'=>array('$label1'), 'ids'=> $uidsToModify));
						break;
					case "label2":
					case "labeltwo":
						$this->icServer->store($folder, array('add'=>array('$label2'), 'ids'=> $uidsToModify));
						break;
					case "label3":
					case "labelthree":
						$this->icServer->store($folder, array('add'=>array('$label3'), 'ids'=> $uidsToModify));
						break;
					case "label4":
					case "labelfour":
						$this->icServer->store($folder, array('add'=>array('$label4'), 'ids'=> $uidsToModify));
						break;
					case "label5":
					case "labelfive":
						$this->icServer->store($folder, array('add'=>array('$label5'), 'ids'=> $uidsToModify));
						break;
					case "unlabel":
						$this->icServer->store($folder, array('remove'=>array('$label1'), 'ids'=> $uidsToModify));
						$this->icServer->store($folder, array('remove'=>array('$label2'), 'ids'=> $uidsToModify));
						$this->icServer->store($folder, array('remove'=>array('$label3'), 'ids'=> $uidsToModify));
						$this->icServer->store($folder, array('remove'=>array('$label4'), 'ids'=> $uidsToModify));
						$this->icServer->store($folder, array('remove'=>array('$label5'), 'ids'=> $uidsToModify));
						break;
				}
			}
		}
		catch(Exception $e)
		{
			error_log(__METHOD__.__LINE__.' Error, could not flag messages in folder '.$folder.' Reason:'.$e->getMessage());
		}
		if ($folder instanceof Horde_Imap_Client_Mailbox) $_folder = $folder->utf8;
		//error_log(__METHOD__.__LINE__.'#'.$this->icServer->ImapServerId.'#'.array2string($_folder).'#');
		if (isset(self::$folderStatusCache[$this->icServer->ImapServerId][($_folder??$this->sessionData['mailbox'])]['uidValidity']))
		{
			self::$folderStatusCache[$this->icServer->ImapServerId][($_folder??$this->sessionData['mailbox'])]['uidValidity'] = 0;
		}

		//error_log(__METHOD__.' ('.__LINE__.') '.'->' .$_flag." ".array2string($_messageUID).",".($_folder?$_folder:$this->sessionData['mailbox']));
		return true; // as we do not catch/examine setFlags returnValue
	}

	/**
	 * move Message(s)
	 *
	 * @param string _foldername target folder
	 * @param mixed array/string _messageUID array of ids to flag, or 'all'
	 * @param boolean $deleteAfterMove - decides if a mail is moved (true) or copied (false)
	 * @param string $currentFolder
	 * @param boolean $returnUIDs - control wether or not the action called should return the new uids
	 *						caveat: not all servers do support that
	 * @param int $_sourceProfileID - source profile ID, should be handed over, if not $this->icServer->ImapServerId is used
	 * @param int $_targetProfileID - target profile ID, should only be handed over when target server is different from source
	 *
	 * @return mixed/bool true,false or new uid
	 * @throws Exception
	 */
	function moveMessages($_foldername, $_messageUID, $deleteAfterMove=true, $currentFolder = Null, $returnUIDs = false, $_sourceProfileID = Null, $_targetProfileID = Null)
	{
		if (($jmapResult = $this->jmapMoveMessages($_foldername, $_messageUID, $deleteAfterMove, $returnUIDs, $_sourceProfileID, $_targetProfileID)) !== null)
		{
			return $jmapResult;
		}
		$source = Mail\Account::read(($_sourceProfileID?$_sourceProfileID:$this->icServer->ImapServerId))->imapServer();
		//$deleteOptions  = $GLOBALS['egw_info']["user"]["preferences"]["mail"]["deleteOptions"];
		if (empty($_messageUID))
		{
			if (self::$debug) error_log(__METHOD__." no Message(s): ".implode(',',$_messageUID));
			return false;
		}
		elseif ($_messageUID==='all')
		{
			//error_log(__METHOD__." all Message(s): ".implode(',',$_messageUID));
			$uidsToMove= null;
		}
		else
		{
			//error_log(__METHOD__." Message(s): ".implode(',',$_messageUID));
			$uidsToMove = new Horde_Imap_Client_Ids();
			if (!(is_object($_messageUID) || is_array($_messageUID))) $_messageUID = (array)$_messageUID;
			$uidsToMove->add($_messageUID);
		}
		$sourceFolder = (!empty($currentFolder)?$currentFolder: $this->sessionData['mailbox']);
		//error_log(__METHOD__.__LINE__."$_targetProfileID !== ".array2string($source->ImapServerId));
		if (isset($_targetProfileID) && $_targetProfileID !== $source->ImapServerId)
		{
			$target = Mail\Account::read($_targetProfileID)->imapServer();
			// forum/live report 2026-09-29 (ralf, copying an NDN from the real-JMAP/Stalwart test
			// account into a plain-IMAP one): a real-JMAP account (eg. Stalwart, whose
			// acc_imap_port is its JMAP(S) endpoint) has no real raw IMAP socket for the FETCH/
			// APPEND below to use at all - fetch/append via that account's own JMAP HTTP session
			// instead, for whichever side needs it. Deliberately kept server-side rather than
			// having the CLIENT download+reupload the message bytes (an earlier draft of this fix,
			// reverted): ralf, "copying/moving a possibly huge number of mails is probably the
			// only thing where doing that on the host is quicker (at least not slower) than doing
			// it on the client" - unlike same-account JMAP operations, a cross-account transfer's
			// bytes have to move host-to-host either way, and routing them through the browser
			// would only add a second hop, not remove one. $_messageUID==='all' (rare - the
			// client's own moveAllMatching()/copyAllMatching() always resolve a real id list
			// before calling this) still falls through to the classic branch below unchanged.
			if (($source instanceof Mail\Imap\Jmap || $target instanceof Mail\Imap\Jmap) && $_messageUID !== 'all')
			{
				return $this->jmapCrossAccountTransfer($source, $target, $sourceFolder, $_foldername,
					$_messageUID, $deleteAfterMove, $returnUIDs);
			}
			// DIAGNOSTIC-LOGGING (ticket #124401): this whole branch used to have NO try/catch at
			// all - any real failure (eg. the target-folder-resolution issue tracked in this ticket)
			// propagated as a raw, uncaught exception straight to the user instead of the graceful
			// message the same-account branch below already gives (see that branch's own
			// catch(\Throwable $e) comment for the identical, already-fixed sibling bug). Logging the
			// source/target profile+folder context here too, since a bare exception message alone
			// (eg. "Could not open mailbox \"\".") doesn't say which account/folder was involved.
			error_log(__METHOD__.' ('.__LINE__.') '.'cross-account move/copy: sourceProfileID='.
				array2string($_sourceProfileID).' sourceFolder='.array2string($sourceFolder).
				' targetProfileID='.array2string($_targetProfileID).' targetFolder='.array2string($_foldername).
				' deleteAfterMove='.array2string($deleteAfterMove));
			try
			{
				$sourceFolder = $source->getMailbox($sourceFolder);
				$source->openMailbox($sourceFolder);
				$uidsToFetch = new Horde_Imap_Client_Ids();
				$uidsToFetch->add($_messageUID);
				$fquery = new Horde_Imap_Client_Fetch_Query();
				$fquery->flags();
				$fquery->headerText(array('peek'=>true));
				$fquery->fullText(array('peek'=>true));
				$fquery->imapDate();
				$headersNew = $source->fetch($sourceFolder, $fquery, array(
					'ids' => $uidsToFetch,
				));

				//error_log(__METHOD__.' ('.__LINE__.') '.' Sourceserver:'.$source->ImapServerId.' mailheaders:'.array2string($headersNew));

				if (is_object($headersNew)) {
				$c=0;
				$retUid = new Horde_Imap_Client_Ids();
				// we copy chunks of 5 to avoid too much memory and/or server stress
				// some servers seem not to allow/support the appendig of multiple messages. so we are down to one
				foreach($headersNew as &$_headerObject) {
					$c++;
					$flags = $_headerObject->getFlags(); //unseen status seems to be lost when retrieving the full message
					$date = $_headerObject->getImapDate();
					$currentDate =  new Horde_Imap_Client_DateTime();
					// if the internal Date of the message equals the current date; try using the header date
					if ($date==$currentDate)
					{
						$headerForPrio = array_change_key_case($_headerObject->getHeaderText(0,Horde_Imap_Client_Data_Fetch::HEADER_PARSE)->toArray(), CASE_UPPER);
						//error_log(__METHOD__.__LINE__.'#'.array2string($date).'#'.array2string($currentDate).'#'.$headerForPrio['DATE']);
						$date = new Horde_Imap_Client_DateTime($headerForPrio['DATE']);
						//error_log(__METHOD__.__LINE__.'#'.array2string($date).'#'.array2string($currentDate).'#');
					}
					//error_log(__METHOD__.' ('.__LINE__.') '.array2string($_headerObject)));
					//error_log(__METHOD__.' ('.__LINE__.') '.array2string($flags));
					$body = $_headerObject->getFullMsg();
					$dataNflags[] = array('data'=>$body, 'flags'=>$flags, 'internaldate'=>$date);
					if ($c==1)
					{
						$target = Mail\Account::read($_targetProfileID)->imapServer();
						//error_log(__METHOD__.' ('.__LINE__.') '.' Sourceserver:'.$source->ImapServerId.' TargetServer:'.$_targetProfileID.' TargetFolderObject:'.array2string($_foldername));
						$foldername = $target->getMailbox($_foldername);
						// make sure the target folder is open and ready
						$target->openMailbox($foldername);
						$ret = $target->append($foldername,$dataNflags);
						$retUid->add($ret);
						unset($dataNflags);
						// sleep 500 miliseconds; AS some sERVERs seem not to be capable of the load this is
						// inflicting in them. they "reply" with an unspecific IMAP Error
						time_nanosleep(0,500000);
						$c=0;
					}
				}
				if (isset($dataNflags))
				{
					$target = Mail\Account::read($_targetProfileID)->imapServer();
					//error_log(__METHOD__.' ('.__LINE__.') '.' Sourceserver:'.$source->ImapServerId.' TargetServer:'.$_targetProfileID.' TargetFolderObject:'.array2string($foldername));
					$foldername = $target->getMailbox($_foldername);
					// make sure the target folder is open and ready
					$target->openMailbox($foldername);
					$ret = $target->append($foldername,$dataNflags);
					$retUid->add($ret);
					unset($dataNflags);
				}
				//error_log(__METHOD__.' ('.__LINE__.') '.array2string($retUid));
				// make sure we are back to source
				$source->openMailbox($sourceFolder);
				if ($deleteAfterMove)
				{
					$remember = $this->icServer;
					$this->icServer = $source;
					$this->deleteMessages($_messageUID, $sourceFolder, $_forceDeleteMethod='remove_immediately');
					$this->icServer = $remember;
				}
			}
			}
			catch (\Throwable $e)
			{
				error_log(__METHOD__.' ('.__LINE__.') '."Copying to Folder $_foldername failed! Error:".$e->getMessage());
				throw new Exception("Copying to Folder $_foldername failed! Error:".$e->getMessage());
			}
		}
		else
		{
			try
			{
				$retUid = $source->copy($sourceFolder, $_foldername, array('ids'=>$uidsToMove,'move'=>$deleteAfterMove));
			}
			// was catch(exception $e) - EGroupware\Api\Exception in this namespace (case-insensitive
			// class-name resolution), which never actually caught a real IMAP failure: copy() throws
			// the global-namespace Horde_Imap_Client_Exception, not an instance of THIS namespace's
			// Exception class - so a genuine IMAP error (timeout, "connection closed unexpectedly", ...)
			// propagated uncaught instead of the intended graceful error. Same root cause already
			// documented+fixed elsewhere in this file, see getFolderObjects()'s own catch(\Throwable $e) comment.
			catch (\Throwable $e)
			{
				error_log(__METHOD__.' ('.__LINE__.') '."Copying to Folder $_foldername failed! Error:".$e->getMessage());
				throw new Exception("Copying to Folder $_foldername failed! Error:".$e->getMessage());
			}
		}

		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($retUid));
		return ($returnUIDs ? $retUid : true);
	}

	/**
	 * JMAP-aware cross-account move/copy - moveMessages()'s own cross-account branch delegates
	 * here whenever either side is a real-JMAP account (see its own comment for why this stays
	 * server-side instead of routing message bytes through the client). Mirrors that branch's
	 * architecture exactly (fetch everything from the source, then append/import into the
	 * target, delete from the source afterward if requested), just fetching/appending via JMAP
	 * instead of a raw IMAP socket for whichever side needs it - a plain-IMAP leg still goes
	 * through the same real IMAP FETCH/APPEND as before.
	 *
	 * @param Mail\Imap $source already-resolved source imapServer()
	 * @param Mail\Imap $target already-resolved target imapServer()
	 * @param string $sourceFolder real IMAP folder path (only used for the plain-IMAP leg - a
	 *  real-JMAP leg needs no folder to FETCH, an Email.id is already globally unique)
	 * @param string $targetFolder real IMAP folder path / JMAP folder-path (each leg resolves it
	 *  its own way)
	 * @param mixed $ids explicit message id(s) - a real IMAP UID for a plain-IMAP source, or a
	 *  JMAP Email.id for a real-JMAP source (jmapMessageIds()'s own docblock: a JMAP-native
	 *  account's own "UID" already IS the opaque JMAP id, no separate resolution needed)
	 * @param bool $deleteAfterMove
	 * @param bool $returnUIDs
	 * @return bool|string[] new id(s) if $returnUIDs, else true
	 * @throws Exception on any failure
	 */
	private function jmapCrossAccountTransfer($source, $target, string $sourceFolder, string $targetFolder,
		$ids, bool $deleteAfterMove, bool $returnUIDs)
	{
		$ids = is_array($ids) || is_object($ids) ? array_values((array)$ids) : [$ids];
		try
		{
			$newIds = [];
			foreach ($ids as $id)
			{
				if ($source instanceof Mail\Imap\Jmap)
				{
					$sourceJmap = $source->jmapClient();
					$email = $sourceJmap->emailGet((string)$id, ['blobId', 'keywords', 'receivedAt'], false);
					$raw = $sourceJmap->downloadBlob($email['blobId'], 'message.eml', 'message/rfc822');
					$keywords = (array)($email['keywords'] ?? []);
					$receivedAt = $email['receivedAt'] ?? null;
				}
				else
				{
					$sourceMailbox = $source->getMailbox($sourceFolder);
					$source->openMailbox($sourceMailbox);
					$fquery = new Horde_Imap_Client_Fetch_Query();
					$fquery->flags();
					$fquery->fullText(['peek' => true]);
					$fquery->imapDate();
					$fetched = $source->fetch($sourceMailbox, $fquery, ['ids' => new Horde_Imap_Client_Ids([$id])]);
					$headerObject = current($fetched);
					if (!$headerObject)
					{
						throw new Exception("Message '$id' not found in '$sourceFolder'");
					}
					$raw = $headerObject->getFullMsg();
					$keywords = Mail\Jmap\Imap::flagsToKeywords($headerObject->getFlags());
					$receivedAt = Mail\Jmap\Imap::imapDate($headerObject->getImapDate());
				}

				if ($target instanceof Mail\Imap\Jmap)
				{
					$targetJmap = $target->jmapClient();
					$blobId = $targetJmap->uploadBlob($raw, 'message/rfc822');
					$newIds[] = $targetJmap->emailImport($blobId, $targetFolder, $keywords, $receivedAt);
				}
				else
				{
					$targetMailbox = $target->getMailbox($targetFolder);
					$target->openMailbox($targetMailbox);
					$data = ['data' => $raw, 'flags' => $this->jmapFlagsFromKeywords($keywords)];
					if ($receivedAt)
					{
						$data['internaldate'] = new Horde_Imap_Client_DateTime($receivedAt);
					}
					$ret = $target->append($targetMailbox, [$data]);
					// Horde_Imap_Client_Ids has a magic __get('ids') but no __isset(): isset($ret->ids)
					// is always false, so check the class and count instead
					$newUid = $ret instanceof Horde_Imap_Client_Ids && count($ret) ? (string)current($ret->ids) : null;
					if ($newUid === null)
					{
						// see Api\Mail\Jmap\Imap::appendRawMessage()'s identical last-resort fallback,
						// which can pick another message when appends to the same mailbox run concurrently
						$sorted = $target->search($targetMailbox, new Horde_Imap_Client_Search_Query(), [
							'sort' => [Horde_Imap_Client::SORT_REVERSE, Horde_Imap_Client::SORT_ARRIVAL],
						]);
						$newUid = (string)(array_values($sorted['match']->ids ?? [])[0] ?? '');
					}
					$newIds[] = $newUid;
				}
				// same pacing as the classic branch above - some servers can't handle the load of
				// back-to-back appends
				time_nanosleep(0, 500000);
			}
			if ($deleteAfterMove)
			{
				if ($source instanceof Mail\Imap\Jmap)
				{
					$source->jmapClient()->emailDestroy($ids);
				}
				else
				{
					$remember = $this->icServer;
					$this->icServer = $source;
					$this->deleteMessages($ids, $sourceFolder, $_forceDeleteMethod='remove_immediately');
					$this->icServer = $remember;
				}
			}
			return $returnUIDs ? $newIds : true;
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			$wrapped = new Exception("Copying to Folder $targetFolder failed! Error:".$e->getMessage());
			_egw_log_exception($wrapped);
			throw $wrapped;
		}
	}

	/**
	 * Parse dates, also handle wrong or unrecognized timezones, falling back to current time
	 *
	 * @param string $_date to be parsed/formatted
	 * @param string $format ='' if none is passed, use user prefs
	 * @param boolean|null $convert2usertime true: user-, false: server-timezone, null: as parsed
	 * @return string returns the date as it is parseable by strtotime, or current timestamp if everything fails
	 */
	static function _strtotime($_date='', $format='', $convert2usertime=null)
	{
		try {
			$date = new DateTime($_date);	// parse date & time including timezone (throws exception, if not parsable)
			if ($convert2usertime === true)
			{
				$date->setUser();   // convert to user-time
			}
			elseif ($convert2usertime === false)
			{
				$date->setServer(); // convert to server-time
			}
			$date2return = $date->format($format);
		}
		catch(\Exception $e)
		{
			unset($e);	// not used

			// remove last space-separated part and retry
			$parts = explode(' ',$_date);
			// try only 10 times to prevent of causing error by reaching
			// maximum function nesting level.
			if (count($parts) > 1 && count($parts)<10)
			{
				array_pop($parts);
				$date2return = self::_strtotime(implode(' ', $parts), $format, $convert2usertime);
			}
			else	// not last part, use current time
			{
				$date2return = DateTime::to('now', $format);
			}
		}
		//error_log(__METHOD__."(date=".json_encode($_date).", format='$format', convert2usertime=".json_encode($convert2usertime).") returning ".json_encode($date2return));
		return $date2return;
	}

	/**
	 * Header and Bodystructure stuff
	 */

	/**
	 * get part of the message, if its stucture is indicating its of multipart alternative style
	 * a wrapper for multipartmixed
	 * @param string/int $_uid the messageuid,
	 * @param Horde_Mime_Part $_structure structure for parsing
	 * @param string $_htmlMode how to display a message, html, plain text, ...
	 * @param boolean $_preserveSeen flag to preserve the seenflag by using body.peek
	 * @param Horde_Mime_Part& $partCalendar =null on return text/calendar part, if one was contained or false
	 * @return array containing the desired part
	 */
	function getMultipartAlternative($_uid, Horde_Mime_Part $_structure, $_htmlMode, $_preserveSeen = false, &$partCalendar=null)
	{
		// a multipart/alternative has exactly 2 parts (text and html  OR  text and something else)
		// sometimes there are 3 parts, when there is an ics/ical attached/included-> we want to show that
		// as attachment AND as abstracted ical information (we use our notification style here).
		$partText = $partCalendar = $partHTML = null;
		if (self::$debug) _debug_array(array("METHOD"=>__METHOD__,"LINE"=>__LINE__,"STRUCTURE"=>$_structure));
		//error_log(__METHOD__.' ('.__LINE__.') ');
		$ignore_first_part = true;
		foreach($_structure->contentTypeMap() as $mime_id => $mime_type)
		{
			//error_log(__METHOD__."($_uid, ".$_structure->getMimeId().") $mime_id: $mime_type"." ignoreFirstPart:".$ignore_first_part);
			if (self::$debug) echo __METHOD__."($_uid, partID=".$_structure->getMimeId().") $mime_id: $mime_type<br>";

			if ($ignore_first_part)
			{
				$ignore_first_part = false;
				continue;	// ignore multipart/alternative itself
			}

			$mimePart = $_structure->getPart($mime_id);

			switch($mimePart->getPrimaryType())
			{
				case 'text':
					switch($mimePart->getSubType())
					{
						case 'plain':
							if ($mimePart->getBytes() > 0) $partText = $mimePart;
							break;

						case 'html':
							if ($mimePart->getBytes() > 0)  $partHTML = $mimePart;
							break;

						case 'calendar':
							if ($mimePart->getBytes() > 0)  $partCalendar = $mimePart;
							break;
					}
					break;

				case 'multipart':
					switch($mimePart->getSubType())
					{
						case 'related':
						case 'mixed':
							if (count($mimePart->getParts()) > 1)
							{
								// in a multipart alternative we treat the multipart/related as html part
								if (self::$debug) error_log(__METHOD__." process MULTIPART/".$mimePart->getSubType()." with array as subparts");
								$partHTML = $mimePart;
								break 3; // GET OUT OF LOOP, will be processed according to type
							}
							break;
						case 'alternative':
							if (count($mimePart->getParts()) > 1)
							{
								//cascading multipartAlternative structure, assuming only the first one is to be used
								return $this->getMultipartAlternative($_uid, $mimePart, $_htmlMode, $_preserveSeen);
							}
					}
			}
		}

		switch($_htmlMode)
		{
			case 'html_only':
			case 'always_display':
				if ($partHTML)
				{
					switch($partHTML->getSubType())
					{
						case 'related':
							return $this->getMultipartRelated($_uid, $partHTML, $_htmlMode, $_preserveSeen);

						case 'mixed':
							return $this->getMultipartMixed($_uid, $partHTML, $_htmlMode, $_preserveSeen);

						default:
							return $this->getTextPart($_uid, $partHTML, $_htmlMode, $_preserveSeen);
					}
				}
				elseif ($partText && $_htmlMode=='always_display')
				{
					return $this->getTextPart($_uid, $partText, $_htmlMode, $_preserveSeen);
				}
				break;

			case 'only_if_no_text':
				if ($partText)
				{
					return $this->getTextPart($_uid, $partText, $_htmlMode, $_preserveSeen);
				}
				if ($partHTML)
				{
					if ($partHTML->getPrimaryType())
					{
						return $this->getMultipartRelated($_uid, $partHTML, $_htmlMode, $_preserveSeen);
					}
					return $this->getTextPart($_uid, $partHTML, 'always_display', $_preserveSeen);
				}
				break;

			default:
				if ($partText)
				{
					return $this->getTextPart($_uid, $partText, $_htmlMode, $_preserveSeen);
				}
				$bodyPart = array(
					'body'		=> lang("no plain text part found"),
					'mimeType'	=> 'text/plain',
					'charSet'	=> self::$displayCharset,
				);
				break;
		}
		return $bodyPart ?? null;
	}

	/**
	 * Get part of the message, if its stucture is indicating its of multipart mixed style
	 *
	 * @param int $_uid the messageuid,
	 * @param Horde_Mime_Part $_structure = '' if given use structure for parsing
	 * @param string $_htmlMode how to display a message, html, plain text, ...
	 * @param boolean $_preserveSeen flag to preserve the seenflag by using body.peek
	 * @param array& $skipParts - passed by reference to have control/knowledge which parts are already fetched
	 * @param Horde_Mime_Part& $partCalendar =null on return text/calendar part, if one was contained or false
	 * @return array containing the desired part
	 */
	function getMultipartMixed($_uid, Horde_Mime_Part $_structure, $_htmlMode, $_preserveSeen = false, &$skipParts=array(), &$partCalendar=null)
	{
		if (self::$debug) echo __METHOD__."$_uid, $_htmlMode<br>";
		$bodyPart = array();
		if (self::$debug) _debug_array($_structure);

		$ignore_first_part = true;
		//$skipParts = array();
		//error_log(__METHOD__.__LINE__.array2string($_structure->contentTypeMap()));
		foreach($_structure->contentTypeMap() as $mime_id => $mime_type)
		{
			//error_log(__METHOD__."($_uid, ".$_structure->getMimeId().") $mime_id: $mime_type");
			if (self::$debug) echo __METHOD__."($_uid, partID=".$_structure->getMimeId().") $mime_id: $mime_type<br>";
			if ($ignore_first_part)
			{
				$ignore_first_part = false;
				//error_log(__METHOD__."($_uid, ".$_structure->getMimeId().") SKIPPED FirstPart $mime_id: $mime_type");
				continue;	// ignore multipart/mixed itself
			}
			if (array_key_exists($mime_id,$skipParts))
			{
				//error_log(__METHOD__."($_uid, ".$_structure->getMimeId().") SKIPPED $mime_id: $mime_type");
				continue;
			}

			$part = $_structure->getPart($mime_id);

			switch($part->getPrimaryType())
			{
				case 'multipart':
					if ($part->getDisposition() == 'attachment') continue 2;	// +1 for switch
					switch($part->getSubType())
					{
						case 'alternative':
							return array($this->getMultipartAlternative($_uid, $part, $_htmlMode, $_preserveSeen, $partCalendar));

						case 'mixed':
						case 'signed':
							$bodyPart = array_merge($bodyPart, $this->getMultipartMixed($_uid, $part, $_htmlMode, $_preserveSeen, $skipParts, $partCalendar));
							break;

						case 'related':
							$bodyPart = array_merge($bodyPart, $this->getMultipartRelated($_uid, $part, $_htmlMode, $_preserveSeen, $partCalendar, $skipParts));
							break;
					}
					break;
				case 'application':
					switch($part->getSubType())
					{
						case 'pgp-encrypted':
							if (($part = $_structure->getPart($mime_id+1)) &&
								$part->getType() == 'application/octet-stream')
							{
								$this->fetchPartContents($_uid, $part);
								$skipParts[$mime_id]=$mime_type;
								$skipParts[$mime_id+1]=$part->getType();
								$bodyPart[] = array(
									'body'		=> $part->getContents(array(
										'stream' => false,
									)),
									'mimeType'  => 'text/plain',
									'charSet'	=> $_structure->getCharset(),
								);
							}
							break;
					}
					break;

				case 'text':
					switch($part->getSubType())
					{
						case 'calendar': // inline ics/ical files, NOT attached iCal files!
							if($part->getBytes() > 0 && $part->getDisposition() != 'attachment')
							{
								$partCalendar = $part;
							}
						// Fall through in case user has no calendar access
						case 'plain':
						case 'html':
							if($part->getDisposition() != 'attachment')
							{
								$bodyPart[] = $this->getTextPart($_uid, $part, $_htmlMode, $_preserveSeen);
								$skipParts[$mime_id] = $mime_type;
							}
							//error_log(__METHOD__.' ('.__LINE__.') '.' ->'.$part->type."/".$part->subType.' -> BodyPart:'.array2string($bodyPart[count($bodyPart)-1]));
							break;
					}
					break;

				case 'message':
					//skip attachments
					if($part->getSubType() == 'delivery-status' && $part->getDisposition() != 'attachment')
					{
						$bodyPart[] = $this->getTextPart($_uid, $part, $_htmlMode, $_preserveSeen);
						$skipParts[$mime_id]=$mime_type;
					}
					// do not descend into attached Messages
					if($part->getSubType() == 'rfc822' || $part->getDisposition() == 'attachment')
					{
						$skipParts[$mime_id.'.0'] = $mime_type;
						foreach($part->contentTypeMap() as $sub_id => $sub_type){ $skipParts[$sub_id] = $sub_type;}
						//error_log(__METHOD__.' ('.__LINE__.') '.' Uid:'.$_uid.' Part:'.$mime_id.':'.array2string($skipParts));
						//break 2;
					}
					break;

				default:
					// do nothing
					// the part is a attachment
			}
		}
		return $bodyPart;
	}

	/**
	 * getMultipartRelated
	 * get part of the message, if its stucture is indicating its of multipart related style
	 * a wrapper for multipartmixed
	 * @param string/int $_uid the messageuid,
	 * @param Horde_Mime_Part $_structure if given use structure for parsing
	 * @param string $_htmlMode how to display a message, html, plain text, ...
	 * @param boolean $_preserveSeen flag to preserve the seenflag by using body.peek
	 * @param Horde_Mime_Part& $partCalendar =null on return text/calendar part, if one was contained or false
	 * @param array& $skipParts - passed by reference to have control/knowledge which parts are already fetched
	 * @return array containing the desired part
	 */
	function getMultipartRelated($_uid, Horde_Mime_Part $_structure, $_htmlMode, $_preserveSeen=false, &$partCalendar=null, &$skipParts=array())
	{
		return $this->getMultipartMixed($_uid, $_structure, $_htmlMode, $_preserveSeen, $skipParts, $partCalendar);
	}

	/**
	 * Fetch a body part
	 *
	 * @param int $_uid
	 * @param string $_partID = null
	 * @param string $_folder = null
	 * @param boolean $_preserveSeen = false
	 * @param boolean $_stream = false true return a stream, false return string
	 * @param string &$_encoding = null on return: transfer encoding of returned part
	 * @param boolean $_tryDecodingServerside = true; wether to try to fetch Data with BINARY instead of BODY
	 * @return string|resource
	 */
	function getBodyPart($_uid, $_partID=null, $_folder=null, $_preserveSeen=false, $_stream=false, &$_encoding=null, $_tryDecodingServerside=true)
	{
		if (self::$debug) error_log( __METHOD__.__LINE__."(".array2string($_uid).", $_partID, $_folder, $_preserveSeen, $_stream, $_encoding, $_tryDecodingServerside)");

		if (empty($_folder))
		{
			$_folder = $this->sessionData['mailbox'] ?? $this->icServer->getCurrentMailbox();
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($_folder).'/'.$this->icServer->getCurrentMailbox().'/'. $this->sessionData['mailbox']);
		// querying contents of body part
		$uidsToFetch = new Horde_Imap_Client_Ids();
		if (!(is_object($_uid) || is_array($_uid))) $_uid = (array)$_uid;
		$uidsToFetch->add($_uid);

		$fquery = new Horde_Imap_Client_Fetch_Query();
		$fetchParams = array(
			'peek' => $_preserveSeen,
			'decode' => true,	// try decode on server, does NOT neccessary work
		);
		if ($_tryDecodingServerside===false)// || ($_tryDecodingServerside&&$this->isDraftFolder($_folder)))
		{
			$_tryDecodingServerside=false;
			$fetchParams = array(
				'peek' => $_preserveSeen,
			);
		}
		$fquery->bodyPart($_partID, $fetchParams);

		$part = $this->icServer->fetch($_folder, $fquery, array(
			'ids' => $uidsToFetch,
		))->first();
		$partToReturn = null;
		if ($part)
		{
			$_encoding = $part->getBodyPartDecode($_partID);
			//error_log(__METHOD__.__LINE__.':'.$_encoding.'#');
			$partToReturn = $part->getBodyPart($_partID, $_stream);
			//error_log(__METHOD__.__LINE__.':'.$partToReturn.'#');
		}
		// if we get an empty result, server may have trouble fetching data with UID FETCH $_uid (BINARY.PEEK[$_partID])
		// thus we trigger a second go with UID FETCH $_uid (BODY.PEEK[$_partID])
		if (empty($partToReturn)&&$_tryDecodingServerside===true)
		{
			error_log(__METHOD__.__LINE__.' failed to fetch bodyPart in  BINARY. Try BODY');
			try {
				$partToReturn = $this->getBodyPart($_uid, $_partID, $_folder, $_preserveSeen, $_stream, $_encoding, false);
			}
			catch(\Exception $e) {
				// mail probably has no text-body
			}
		}
		return $partToReturn ?: null;
	}

	/**
	 * Get Body from message
	 *
	 * @param int $_uid the messageuid
	 * @param Horde_Mime_Part $_structure = null if given use structure for parsing
	 * @param string $_htmlMode how to display a message: 'html_only', 'always_display', 'only_if_no_text' or ''
	 * @param boolean $_preserveSeen flag to preserve the seenflag by using body.peek
	 * @param boolean $_stream = false true return a stream, false return string
	 * @return array containing the desired text part, mimeType and charset
	 */
	function getTextPart($_uid, Horde_Mime_Part $_structure, $_htmlMode='', $_preserveSeen=false, $_stream=false)
	{
		//error_log(__METHOD__.' ('.__LINE__.') '.'->'.$_uid.':'.array2string($_structure).' '.function_backtrace());
		$bodyPart = array();
		if (self::$debug) _debug_array(array($_structure,function_backtrace()));

		if($_structure->getSubType() == 'html' && !in_array($_htmlMode, array('html_only', 'always_display', 'only_if_no_text')))
		{
			$bodyPart = array(
				'error'		=> 1,
				'body'		=> lang("displaying html messages is disabled"),
				'mimeType'	=> 'text/html',
				'charSet'	=> self::$displayCharset,
			);
		}
		elseif ($_structure->getSubType() == 'plain' && $_htmlMode == 'html_only')
		{
			$bodyPart = array(
				'error'		=> 1,
				'body'      => lang("displaying plain messages is disabled"),
				'mimeType'  => 'text/plain', // make sure we do not return mimeType text/html
				'charSet'   => self::$displayCharset,
			);
		}
		else
		{
			// Should not try to fetch if the content is already there (e.g. Smime encrypted message)
			try {
				if (empty($_structure->getContents())) $this->fetchPartContents($_uid, $_structure, $_stream, $_preserveSeen);

				$bodyPart = array(
					'body' => $_structure->getContents(array(
						'stream' => $_stream,
					)),
					'mimeType' => $_structure->getType() == 'text/html' ? 'text/html' : 'text/plain',
					'charSet' => $_structure->getCharset(),
				);
			}
			catch (\Exception $e) {
				$bodyPart = array(
					'error'		=> 1,
					'body'      => lang('Mail probably has no text-body').":\n\n".$e->getMessage(),
					'mimeType'  => 'text/plain', // make sure we do not return mimeType text/html
					'charSet'   => self::$displayCharset,
				);
			}
		}
		return $bodyPart;
	}

	/**
	 * Get Body of message
	 *
	 * @param int $_uid the messageuid,
	 * @param string $_htmlOptions how to display a message, html, plain text, ...
	 * @param string $_partID = null the partID, may be omitted
	 * @param ?Horde_Mime_Part $_structure = null if given use structure for parsing
	 * @param boolean $_preserveSeen flag to preserve the seenflag by using body.peek
	 * @param string $_folder folder to work on
	 * @param Horde_Mime_part& $calendar_part =null on return calendar-part or null, if there is none
	 * @param ?bool $output_no_body true: if we have no "real" body, but a PDF or image, output it to display, false: return empty body
	 * @return array containing the message body, mimeType and charset
	 */
	function getMessageBody($_uid, $_htmlOptions='', $_partID=null, ?Horde_Mime_Part $_structure=null, $_preserveSeen = false,
	                        $_folder = '', &$calendar_part=null, ?bool $output_no_body=true, ?string $_accountId=null)
	{
		if (($jmapResult = $this->jmapGetMessageBody($_uid, $_htmlOptions, $_partID, $_structure, $_accountId)) !== null)
		{
			return $jmapResult;
		}
		if (self::$debug) echo __METHOD__."$_uid, $_htmlOptions, $_partID<br>";
		if($_htmlOptions != '') {
			$this->htmlOptions = $_htmlOptions;
		}
		if (empty($_folder))
		{
			$_folder = $this->sessionData['mailbox'] ?? null;
		}
		if (empty($this->sessionData['mailbox']) && !empty($_folder))
		{
			$this->sessionData['mailbox'] = $_folder;
		}
		$_uid = $this->jmapResolveUid($_uid, $_folder ?: $this->icServer->getCurrentMailbox());

		if (!isset($_structure))
		{
			$_structure = $this->getStructure($_uid, $_partID, $_folder, $_preserveSeen);
		}
		if (!is_object($_structure))
		{
			return array(
				array(
					'error'		=> 1,
					'body'		=> 'Error: Could not fetch structure on mail:'.$_uid." as $_htmlOptions". 'for Mailprofile'.$this->icServer->ImapServerId.' User:'.$GLOBALS['egw_info']['user']['account_lid'],
					'mimeType'	=> 'text/plain',
					'charSet'	=> self::$displayCharset,
				)
			);
		}
		if (!empty($_partID))
		{
			$_structure->contentTypeMap();
			// resolvePart() (ticket #125561 follow-up) - a plain, non-compound $_partID behaves
			// identically to the old bare getPart($_partID) call this replaces (that's exactly
			// what resolvePart() itself does for that case); the difference only matters once
			// $_structure turns out to be a message/rfc822 part - see the re-parse below, and
			// resolvePart()'s own docblock for why Dovecot's own BODYSTRUCTURE for such a part's
			// nested content can't be trusted (found live 2026-09-29: a forwarded message's own
			// "view" popup showed a completely empty body instead of the carried message's real
			// one - case 'message'/'rfc822' below recursed into Dovecot's degenerate single-empty-
			// leaf structure for it).
			$_structure = $this->resolvePart($_uid, $_folder, $_structure, $_partID);
			if (!is_object($_structure))
			{
				return array(
					array(
						'error'		=> 1,
						'body'		=> 'Error: Could not fetch structure on mail:'.$_uid." as $_htmlOptions". 'for Mailprofile'.$this->icServer->ImapServerId.' User:'.$GLOBALS['egw_info']['user']['account_lid'],
						'mimeType'	=> 'text/plain',
						'charSet'	=> self::$displayCharset,
					)
				);
			}
			if ($_structure->getPrimaryType() === 'message')
			{
				$reparsed = $this->reparseMessagePart($_uid, $_folder, $_partID);
				if ($reparsed)
				{
					$_structure = $reparsed;
				}
			}
		}

		// if message is just a pdf, return it to browser to display
		if ($output_no_body && ($_structure->getType() === 'application/pdf' || $_structure->getPrimaryType() === 'image'))
		{
			header('Content-Type: '.$_structure->getType());
			// see BodyDecoding::decodeIfStillBase64()'s own docblock (ticket #125171 follow-up) -
			// a sender that declares Content-Type but omits Content-Transfer-Encoding entirely,
			// while still sending base64 TEXT as the body, would otherwise stream that literal
			// text to the browser instead of the real PDF/image bytes
			echo Mail\BodyDecoding::decodeIfStillBase64($this->getAttachment($_uid, $_partID ?? '1', 0, true, $_folder)->getContents());
			exit();
		}

		switch($_structure->getPrimaryType())
		{
			case 'application':
				return array(
					array(
						'body'		=> '',
						'mimeType'	=> 'text/plain',
						'charSet'	=> 'iso-8859-1',
					)
				);

			case 'multipart':
				switch($_structure->getSubType())
				{
					case 'alternative':
						$bodyParts = array($this->getMultipartAlternative($_uid, $_structure, $this->htmlOptions, $_preserveSeen, $calendar_part));
						break;

					case 'nil': // multipart with no Alternative
					case 'mixed':
					case 'report':
					case 'signed':
					case 'encrypted':
						$skipParts = array();
						$bodyParts = $this->getMultipartMixed($_uid, $_structure, $this->htmlOptions, $_preserveSeen, $skipParts, $calendar_part);
						break;

					case 'related':
						$bodyParts = $this->getMultipartRelated($_uid, $_structure, $this->htmlOptions, $_preserveSeen, $calendar_part);
						break;
				}
				return Mail\BodyDecoding::normalizeBodyParts($bodyParts);

			case 'video':
			case 'audio': // some servers send audiofiles and imagesfiles directly, without any stuff surround it
			case 'image': // they are displayed as Attachment NOT INLINE
				return array(
					array(
						'body'      => '',
						'mimeType'  => $_structure->getSubType(),
					),
				);

			case 'text':
				$bodyPart = array();
				if ($_structure->getDisposition() != 'attachment')
				{
					switch($_structure->getSubType())
					{
						case 'calendar':
							$calendar_part = $_structure;
							// fall through in case user has no calendar rights
						case 'html':
						case 'plain':
						default:
							$bodyPart = array($this->getTextPart($_uid, $_structure, $this->htmlOptions, $_preserveSeen));
					}
				} else {
					// what if the structure->disposition is attachment ,...
				}
				return Mail\BodyDecoding::normalizeBodyParts($bodyPart);

			case 'attachment':
			case 'message':
				switch($_structure->getSubType())
				{
					case 'rfc822':
						$newStructure = $_structure->getParts();
						if (self::$debug) {echo __METHOD__." Message -> RFC -> NewStructure:"; _debug_array($newStructure[0]);}
						return Mail\BodyDecoding::normalizeBodyParts($this->getMessageBody($_uid, $_htmlOptions, $newStructure[0]->getMimeId(), $newStructure[0], $_preserveSeen, $_folder));
				}
				break;

			default:
				if (self::$debug) _debug_array($_structure);
				return array(
					array(
						'body'		=> lang('The mimeparser can not parse this message.').$_structure->getType(),
						'mimeType'	=> 'text/plain',
						'charSet'	=> self::$displayCharset,
					)
				);
		}
	}

	/**
	 * getdisplayableBody - creates the bodypart of the email as textual representation
	 * @param object $mailClass the mailClass object to be used
	 * @param array $bodyParts  with the bodyparts
	 * @param boolean $preserveHTML  switch to preserve HTML
	 * @param boolean $useTidy  switch to use tidy
	 * @return string a preformatted string with the mails converted to text
	 */
	static function &getdisplayableBody(&$mailClass, $bodyParts, $preserveHTML = false,  $useTidy = true)
	{
		$message='';
		for($i=0, $cnt=count($bodyParts ?? []); $i < $cnt; $i++)
		{
			if (!isset($bodyParts[$i]['body'])) {
				$bodyParts[$i]['body'] = self::getdisplayableBody($mailClass, $bodyParts[$i], $preserveHTML, $useTidy);
				$message .= empty($bodyParts[$i]['body'])?'':$bodyParts[$i]['body'];
				continue;
			}
			if (isset($bodyParts[$i]['error'])) continue;
			if (empty($bodyParts[$i]['body'])) continue;
			// some characterreplacements, as they fail to translate
			$sar = array(
				'@(\x84|\x93|\x94)@',
				'@(\x96|\x97|\x1a)@',
				'@(\x82|\x91|\x92)@',
				'@(\x85)@',
				'@(\x86)@',
				'@(\x99)@',
				'@(\xae)@',
			);
			$rar = array(
				'"',
				'-',
				'\'',
				'...',
				'&',
				'(TM)',
				'(R)',
			);

			if(($bodyParts[$i]['mimeType'] == 'text/html' || $bodyParts[$i]['mimeType'] == 'text/plain') &&
				strtoupper($bodyParts[$i]['charSet']) != 'UTF-8')
			{
				$bodyParts[$i]['body'] = preg_replace($sar,$rar,$bodyParts[$i]['body']);
			}

			if ($bodyParts[$i]['charSet']===false) $bodyParts[$i]['charSet'] = Translation::detect_encoding($bodyParts[$i]['body']);
			// add line breaks to $bodyParts
			//error_log(__METHOD__.' ('.__LINE__.') '.' Charset:'.$bodyParts[$i]['charSet'].'->'.$bodyParts[$i]['body']);
			$newBody  = Translation::convert_jsonsafe($bodyParts[$i]['body'], $bodyParts[$i]['charSet']);
			//error_log(__METHOD__.' ('.__LINE__.') '.' MimeType:'.$bodyParts[$i]['mimeType'].'->'.$newBody);
			$mailClass->activeMimeType = 'text/plain';
			if ($bodyParts[$i]['mimeType'] == 'text/html') {
				$mailClass->activeMimeType = $bodyParts[$i]['mimeType'];
				if (!$preserveHTML)
				{
					$alreadyHtmlLawed=false;
					// as Translation::convert reduces \r\n to \n and purifier eats \n -> peplace it with a single space
					$newBody = str_replace("\n"," ",$newBody);
					// convert HTML to text, as we dont want HTML in infologs
					if ($useTidy && extension_loaded('tidy'))
					{
						$tidy = new tidy();
						$cleaned = $tidy->repairString($newBody, self::$tidy_config,'utf8');
						// Found errors. Strip it all so there's some output
						if($tidy->getStatus() == 2)
						{
							error_log(__METHOD__.' ('.__LINE__.') '.' ->'.$tidy->errorBuffer);
						}
						else
						{
							$newBody = $cleaned;
						}
						if (!$preserveHTML)
						{
							// filter only the 'body', as we only want that part, if we throw away the html
							$matches = array();
							preg_match('`(<htm.+?<body[^>]*>)(.+?)(</body>.*?</html>)`ims', $newBody, $matches);
							if ($matches[2])
							{
								$hasOther = true;
								$newBody = $matches[2];
							}
						}
					}
					else
					{
						// htmLawed filter only the 'body'
						$matches = array();
						preg_match('`(<htm.+?<body[^>]*>)(.+?)(</body>.*?</html>)`ims', $newBody, $matches);
						if ($matches[2])
						{
							$hasOther = true;
							$newBody = $matches[2];
						}
						$htmLawed = new Html\HtmLawed();
						// the next line should not be needed, but produces better results on HTML 2 Text conversion,
						// as we switched off HTMLaweds tidy functionality
						$newBody = str_replace(array('&amp;amp;','<DIV><BR></DIV>',"<DIV>&nbsp;</DIV>",'<div>&nbsp;</div>'),array('&amp;','<BR>','<BR>','<BR>'),$newBody);
						$newBody = $htmLawed->run($newBody,self::$htmLawed_config);
						if ($hasOther && $preserveHTML) $newBody = $matches[1]. $newBody. $matches[3];
						$alreadyHtmlLawed=true;
					}
					//error_log(__METHOD__.' ('.__LINE__.') '.' after purify:'.$newBody);
					if ($preserveHTML==false) $newBody = Mail\Html::convertHTMLToText($newBody,self::$displayCharset,true,true);
					//error_log(__METHOD__.' ('.__LINE__.') '.' after convertHTMLToText:'.$newBody);
					if ($preserveHTML==false) $newBody = nl2br($newBody); // we need this, as htmLawed removes \r\n
					Mail\BodyDecoding::getCleanHTML($newBody); // remove stuff we regard as unwanted
					if ($preserveHTML==false) $newBody = str_replace("<br />","\r\n",$newBody);
					//error_log(__METHOD__.' ('.__LINE__.') '.' after getClean:'.$newBody);
				}
				$message .= $newBody;
				continue;
			}
			//error_log(__METHOD__.' ('.__LINE__.') '.' Body(after specialchars):'.$newBody);
			//use Mail\Html::convertHTMLToText instead of strip_tags, (even message is plain text) as strip_tags eats away too much
			//$newBody = strip_tags($newBody); //we need to fix broken tags (or just stuff like "<800 USD/p" )
			$newBody = Mail\Html::convertHTMLToText($newBody,self::$displayCharset,false,false);
			//error_log(__METHOD__.' ('.__LINE__.') '.' Body(after strip tags):'.$newBody);
			$newBody = htmlspecialchars_decode($newBody,ENT_QUOTES);
			//error_log(__METHOD__.' ('.__LINE__.') '.' Body (after hmlspc_decode):'.$newBody);
			$message .= $newBody;
			//continue;
		}
		return $message;
	}

	/**
	 * getMessageEnvelope
	 * get parsed headers from message
	 * @param string/int $_uid the messageuid,
	 * @param string/int $_partID = '' , the partID, may be omitted
	 * @param boolean $decode flag to do the decoding on the fly
	 * @param string $_folder folder to work on
	 * @param boolean $_useHeaderInsteadOfEnvelope - force getMessageHeader method to be used for fetching Envelope Information
	 * @return array the message header
	 */
	function getMessageEnvelope($_uid, $_partID = '',$decode=false, $_folder='', $_useHeaderInsteadOfEnvelope=false)
	{
		if (($jmapResult = $this->jmapGetMessageEnvelope($_uid, $_partID, $decode)) !== null)
		{
			return $jmapResult;
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.":$_uid,$_partID,$decode,$_folder".function_backtrace());
		if (empty($_folder)) $_folder = $this->sessionData['mailbox'] ?? $this->icServer->getCurrentMailbox();
		$_uid = $this->jmapResolveUid($_uid, $_folder);
		//error_log(__METHOD__.' ('.__LINE__.') '.":$_uid,$_partID,$decode,$_folder");
		if((empty($_partID)||$_partID=='null')&&$_useHeaderInsteadOfEnvelope===false) {
			$uidsToFetch = new Horde_Imap_Client_Ids();
			if (!(is_object($_uid) || is_array($_uid))) $_uid = (array)$_uid;
			$uidsToFetch->add($_uid);

			$fquery = new Horde_Imap_Client_Fetch_Query();
			$envFields = new Horde_Mime_Headers();
			$fquery->envelope();
			$fquery->size();
			$headersNew = $this->icServer->fetch($_folder, $fquery, array(
				'ids' => $uidsToFetch,
			));
			if (is_object($headersNew)) {
				foreach($headersNew as &$_headerObject) {
					$env = $_headerObject->getEnvelope();
					//_debug_array($envFields->singleFields());
					$singleFields = $envFields->singleFields();
					foreach ($singleFields as &$v)
					{
						switch ($v)
						{
							case 'to':
							case 'reply-to':
							case 'from':
							case 'cc':
							case 'bcc':
							case 'sender':
								//error_log(__METHOD__.' ('.__LINE__.') '.$v.'->'.array2string($env->$v->addresses));
								$envelope[$v]=$env->$v->addresses;
								$address = array();
								if (!is_array($envelope[$v])) break;
								foreach ($envelope[$v] as $k => $ad)
								{
									if (stripos($ad,'@')===false)
									{
										$remember=$k;
									}
									else
									{
										$address[] = (isset($remember)?$envelope[$v][$remember].' ':'').$ad;
										$remember=null;
									}
								}
								$envelope[$v] = $address;
								break;
							case 'date':
								$envelope[$v]=DateTime::to($env->$v);
								break;
							default:
								$envelope[$v]=$env->$v;
						}
					}
					$envelope['size']=$_headerObject->getSize();
				}
			}
			$envelope = array_change_key_case($envelope,CASE_UPPER);
			//if ($decode) _debug_array($envelope);
			//error_log(__METHOD__.' ('.__LINE__.') '.array2string($envelope));
			if ($decode)
			{
				foreach ($envelope as $key => $rvV)
				{
					//try idn conversion only on 'FROM', 'TO', 'CC', 'BCC', 'SENDER', 'REPLY-TO'
					$envelope[$key]=Mail\AddressList::decode_header($rvV,in_array($key,array('FROM', 'TO', 'CC', 'BCC', 'SENDER', 'REPLY-TO')));
				}
			}
			return $envelope;
		} else {

			$headers = $this->getMessageHeader($_uid, $_partID, true,true,$_folder);

			//error_log(__METHOD__.' ('.__LINE__.') '.':'.array2string($headers));
			//_debug_array($headers);
			$newData = array(
				'DATE'		=> $headers['DATE'],
				'SUBJECT'	=> ($decode ? Mail\AddressList::decode_header($headers['SUBJECT']):$headers['SUBJECT']),
				'MESSAGE_ID'	=> $headers['MESSAGE-ID']
			);
			if (isset($headers['IN-REPLY-TO'])) $newData['IN-REPLY-TO'] = $headers['IN-REPLY-TO'];
			if (isset($headers['REFERENCES'])) $newData['REFERENCES'] = $headers['REFERENCES'];
			if (isset($headers['THREAD-TOPIC'])) $newData['THREAD-TOPIC'] = $headers['THREAD-TOPIC'];
			if (isset($headers['THREAD-INDEX'])) $newData['THREAD-INDEX'] = $headers['THREAD-INDEX'];
			if (isset($headers['LIST-ID'])) $newData['LIST-ID'] = $headers['LIST-ID'];
			if (isset($headers['SIZE'])) $newData['SIZE'] = $headers['SIZE'];
			//_debug_array($newData);
			$recepientList = array('FROM', 'TO', 'CC', 'BCC', 'SENDER', 'REPLY-TO');
			foreach($recepientList as $recepientType) {
				if(isset($headers[$recepientType])) {
					if ($decode) $headers[$recepientType] =  Mail\AddressList::decode_header($headers[$recepientType],true);
					//error_log(__METHOD__.__LINE__." ".$recepientType."->".array2string($headers[$recepientType]));
					foreach(self::parseAddressList($headers[$recepientType]) as $singleAddress) {
						$addressData = array(
							'PERSONAL_NAME'		=> $singleAddress->personal ? $singleAddress->personal : 'NIL',
							'AT_DOMAIN_LIST'	=> $singleAddress->adl ? $singleAddress->adl : 'NIL',
							'MAILBOX_NAME'		=> $singleAddress->mailbox ? $singleAddress->mailbox : 'NIL',
							'HOST_NAME'		=> $singleAddress->host ? $singleAddress->host : 'NIL',
							'EMAIL'			=> $singleAddress->host ? $singleAddress->mailbox.'@'.$singleAddress->host : $singleAddress->mailbox,
						);
						if($addressData['PERSONAL_NAME'] != 'NIL') {
							$addressData['RFC822_EMAIL'] = imap_rfc822_write_address($singleAddress->mailbox, $singleAddress->host, $singleAddress->personal);
						} else {
							$addressData['RFC822_EMAIL'] = 'NIL';
						}
						$newData[$recepientType][] = ($addressData['RFC822_EMAIL']!='NIL'?$addressData['RFC822_EMAIL']:$addressData['EMAIL']);//$addressData;
					}
				} else {
					if($recepientType == 'SENDER' || $recepientType == 'REPLY-TO') {
						$newData[$recepientType] = $newData['FROM'];
					} else {
						$newData[$recepientType] = array();
					}
				}
			}
			//if ($decode) _debug_array($newData);
			return $newData;
		}
	}

	/**
	 * Get parsed headers from message
	 *
	 * @param string/int $_uid the messageuid,
	 * @param string/int $_partID ='' , the partID, may be omitted
	 * @param boolean|string $decode flag to do the decoding on the fly or "object"
	 * @param boolean $preserveUnSeen flag to preserve the seen flag where applicable
	 * @param string $_folder folder to work on
	 * @return array|Horde_Mime_Headers message header as array or object
	 */
	function getMessageHeader($_uid, $_partID = '',$decode=false, $preserveUnSeen=false, $_folder='', ?string $_accountId=null)
	{
		if (($jmapResult = $this->jmapGetMessageHeader($_uid, $_partID, $decode, $_accountId)) !== null)
		{
			return $jmapResult;
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.':'.$_uid.', '.$_partID.', '.$decode.', '.$preserveUnSeen.', '.$_folder);
		if (empty($_folder)) $_folder = $this->sessionData['mailbox'] ?? $this->icServer->getCurrentMailbox();
		$_uid = $this->jmapResolveUid($_uid, $_folder);

		// Ticket #125561 follow-up: a real IMAP HEADER fetch for a message/rfc822 sub-part (eg.
		// "view an attached message" needing its OWN From/To/Subject) hits the exact same Dovecot
		// limitation getMessageAttachments() already had to work around (see resolvePart()'s/
		// reparseMessagePart()'s own docblocks) - Dovecot can't parse INTO a base64-wrapped
		// message/rfc822 part at all (illegal for that content-type per RFC 2046 [5.2.1]), so a
		// section-spec addressing ITS OWN header (".HEADER") comes back empty, not just its
		// BODYSTRUCTURE - found live 2026-09-29 (a real forwarded message's "view" popup showed
		// blank From/To/Subject instead of falling back to anything at all). Re-parsing this
		// part's own true, decoded bytes ourselves (exactly like getMessageAttachments() already
		// does) sidesteps this the same way, for any message/rfc822 partID - not just a broken
		// one, since it's strictly more reliable than the classic per-part IMAP fetch regardless.
		if ((string)$_partID !== '')
		{
			$outerStructure = $this->getStructure($_uid, null, $_folder, true);
			$target = $outerStructure ? $this->resolvePart($_uid, $_folder, $outerStructure, (string)$_partID) : null;
			if ($target && $target->getPrimaryType() === 'message')
			{
				$rawText = $this->fetchDecodedNestedMessageText($_uid, $_folder, (string)$_partID);
				$headerEnd = $rawText !== null ? strpos($rawText, "\r\n\r\n") : false;
				$headerText = $headerEnd !== false ? substr($rawText, 0, $headerEnd) : $rawText;
				if ($headerText !== null)
				{
					$headers = Horde_Mime_Headers::parseHeaders($headerText);
					if ($decode === 'object')
					{
						$headers->setUserAgent('EGroupware API '.$GLOBALS['egw_info']['server']['versions']['phpgwapi']);
						return $headers;
					}
					$retValue = array_change_key_case($headers->toArray(), CASE_UPPER);
					if (isset($retValue['SUBJECT']) && is_array($retValue['SUBJECT']))
					{
						$retValue['SUBJECT'] = $retValue['SUBJECT'][count($retValue['SUBJECT'])-1];
					}
					if ($decode)
					{
						foreach ($retValue as $key => $rvV)
						{
							$retValue[$key] = Mail\AddressList::decode_header($rvV, in_array($key, array('FROM', 'TO', 'CC', 'BCC', 'SENDER', 'REPLY-TO')));
						}
					}
					return $retValue;
				}
			}
		}

		$uidsToFetch = new Horde_Imap_Client_Ids();
		if (!(is_object($_uid) || is_array($_uid))) $_uid = (array)$_uid;
		$uidsToFetch->add($_uid);

		$fquery = new Horde_Imap_Client_Fetch_Query();
		if ($_partID != '')
		{
			$fquery->headerText(array('id'=>$_partID,'peek'=>$preserveUnSeen));
			$fquery->structure();
		}
		else
		{
			$fquery->headerText(array('peek'=>$preserveUnSeen));
			$fquery->structure();
		}
		$fquery->size();

		$headersNew = $this->icServer->fetch($_folder, $fquery, array(
			'ids' => $uidsToFetch,
		));
		if (is_object($headersNew)) {
			foreach($headersNew as $_fetchObject)
			{
				$headers = $_fetchObject->getHeaderText(0,Horde_Imap_Client_Data_Fetch::HEADER_PARSE);
				$mailStructureObject = $_fetchObject->getStructure();
				if ($_partID != '')
				{
					foreach ($mailStructureObject->contentTypeMap() as $mime_id => $mime_type)
					{
						if ($mime_id==$_partID)
						{
							//error_log(__METHOD__.' ('.__LINE__.') '."$mime_id == $_partID".array2string($_headerObject->getHeaderText($mime_id,Horde_Imap_Client_Data_Fetch::HEADER_PARSE)->toArray()));
							$headers = $_fetchObject->getHeaderText($mime_id,Horde_Imap_Client_Data_Fetch::HEADER_PARSE);
							break;
						}
					}
				}
				$size = $_fetchObject->getSize();
				//error_log(__METHOD__.__LINE__.'#'.$size);
			}
			if ($decode === 'object')
			{
				if (is_object($headers)) $headers->setUserAgent('EGroupware API '.$GLOBALS['egw_info']['server']['versions']['phpgwapi']);
				return $headers;
			}
			$retValue = is_object($headers) ? $headers->toArray():array();
			if ($size) $retValue['size'] = $size;
			$retValue['smimeType']		= Mail\Smime::getSmimeType($mailStructureObject);
		}
		$retValue = array_change_key_case($retValue,CASE_UPPER);
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($retValue));
		// if SUBJECT is an array, use thelast one, as we assume something with the unfolding for the subject did not work
		if (is_array($retValue['SUBJECT']))
		{
			$retValue['SUBJECT'] = $retValue['SUBJECT'][count($retValue['SUBJECT'])-1];
		}
		if ($decode)
		{
			foreach ($retValue as $key => $rvV)
			{
				//try idn conversion only on 'FROM', 'TO', 'CC', 'BCC', 'SENDER', 'REPLY-TO'
				$retValue[$key]=Mail\AddressList::decode_header($rvV,in_array($key,array('FROM', 'TO', 'CC', 'BCC', 'SENDER', 'REPLY-TO')));
			}
		}
		return $retValue;
	}

	/**
	 * getMessageRawHeader
	 * get messages raw header data
	 * @param string/int $_uid the messageuid,
	 * @param string/int $_partID = '' , the partID, may be omitted
	 * @param string $_folder folder to work on
	 * @return string the message header
	 */
	function getMessageRawHeader($_uid, $_partID = '', $_folder = '')
	{
		if (($jmapResult = $this->jmapGetMessageRawHeader($_uid, $_partID)) !== null)
		{
			return $jmapResult;
		}
		static $rawHeaders;
		if (empty($_folder)) $_folder = $this->sessionData['mailbox'] ?? $this->icServer->getCurrentMailbox();
		$_uid = $this->jmapResolveUid($_uid, $_folder);
		//error_log(__METHOD__.' ('.__LINE__.') '." Try Using Cache for raw Header $_uid, $_partID in Folder $_folder");

		// Ticket #125561 follow-up: "view source"/"view header" for a forwarded message/rfc822
		// sub-part showed the CONTAINING message's own raw header instead of the carried
		// message's own - same Dovecot limitation getMessageHeader()/getMessageAttachments()
		// already had to work around (see resolvePart()'s/reparseMessagePart()'s own docblocks),
		// found live 2026-09-29. Not cached (below) - a rarer path than the plain, no-partID case
		// this cache mainly exists for.
		if ((string)$_partID !== '')
		{
			$outerStructure = $this->getStructure($_uid, null, $_folder, true);
			$target = $outerStructure ? $this->resolvePart($_uid, $_folder, $outerStructure, (string)$_partID) : null;
			if ($target && $target->getPrimaryType() === 'message')
			{
				$rawText = $this->fetchDecodedNestedMessageText($_uid, $_folder, (string)$_partID);
				$headerEnd = $rawText !== null ? strpos($rawText, "\r\n\r\n") : false;
				if ($rawText !== null)
				{
					return $headerEnd !== false ? substr($rawText, 0, $headerEnd) : $rawText;
				}
			}
		}

		if (!isset($rawHeaders)||!is_array($rawHeaders)) $rawHeaders = Cache::getCache(Cache::INSTANCE,'email','rawHeadersCache'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),60*60*1);
		if (isset($rawHeaders[$this->icServer->ImapServerId][(string)$_folder][$_uid][(empty($_partID)?'NIL':$_partID)]))
		{
			//error_log(__METHOD__.' ('.__LINE__.') '." Using Cache for raw Header $_uid, $_partID in Folder $_folder");
			return $rawHeaders[$this->icServer->ImapServerId][(string)$_folder][$_uid][(empty($_partID)?'NIL':$_partID)];
		}
		$uidsToFetch = new Horde_Imap_Client_Ids();
		$uid = $_uid;
		if (!(is_object($_uid) || is_array($_uid))) $uid = (array)$_uid;
		$uidsToFetch->add($uid);

		$fquery = new Horde_Imap_Client_Fetch_Query();
		if ($_partID != '')
		{
			$fquery->headerText(array('id'=>$_partID,'peek'=>true));
			$fquery->structure();
		}
		else
		{
			$fquery->headerText(array('peek'=>true));
		}
		$headersNew = $this->icServer->fetch($_folder, $fquery, array(
			'ids' => $uidsToFetch,
		));
		if (is_object($headersNew)) {
			foreach($headersNew as &$_headerObject) {
				$retValue = $_headerObject->getHeaderText();
				if ($_partID != '')
				{
					$mailStructureObject = $_headerObject->getStructure();
					foreach ($mailStructureObject->contentTypeMap() as $mime_id => $mime_type)
					{
						if ($mime_id==$_partID)
						{
							$retValue = $_headerObject->getHeaderText($mime_id);
						}
					}
				}
			}
		}
		$rawHeaders[$this->icServer->ImapServerId][(string)$_folder][$_uid][(empty($_partID)?'NIL':$_partID)]=$retValue;
		Cache::setCache(Cache::INSTANCE,'email','rawHeadersCache'.trim($GLOBALS['egw_info']['user']['account_id']),$rawHeaders,60*60*1);
		return $retValue;
	}

	/**
	 * getMessageRawBody
	 * get the message raw body
	 * @param string/int $_uid the messageuid,
	 * @param string/int $_partID = '' , the partID, may be omitted
	 * @param string $_folder folder to work on
	 * @param boolean $_stream =false true: return a stream, false: return string, stream suppresses any caching
	 * @return ?string the message body or null if $_uid or $_partID not found
	 */
	function getMessageRawBody($_uid, $_partID = '', $_folder='', $_stream=false, ?string $_accountId=null)
	{
		if (($jmapResult = $this->jmapGetMessageRawBody($_uid, $_partID, $_stream, $_accountId)) !== null)
		{
			return $jmapResult;
		}
		static $rawBody;
		$body = null;
		if (empty($_folder)) $_folder = $this->sessionData['mailbox']?? $this->icServer->getCurrentMailbox();
		$_uid = $this->jmapResolveUid($_uid, $_folder);

		// Ticket #125561 follow-up: "view source" (MessageActionHandler::saveMessage()) for a
		// forwarded message/rfc822 sub-part showed the CONTAINING message's own raw bytes
		// instead of the carried message's own - same Dovecot limitation getMessageHeader()/
		// getMessageAttachments() already had to work around (see resolvePart()'s/
		// reparseMessagePart()'s own docblocks), found live 2026-09-29.
		if ((string)$_partID !== '')
		{
			$outerStructure = $this->getStructure($_uid, null, $_folder, true);
			$target = $outerStructure ? $this->resolvePart($_uid, $_folder, $outerStructure, (string)$_partID) : null;
			if ($target && $target->getPrimaryType() === 'message')
			{
				$rawText = $this->fetchDecodedNestedMessageText($_uid, $_folder, (string)$_partID);
				if ($rawText !== null)
				{
					if (!$_stream)
					{
						$rawBody[$this->icServer->ImapServerId][(string)$_folder][$_uid][(string)$_partID] = $rawText;
					}
					return $rawText;
				}
			}
		}

		$_uid = !(is_object($_uid) || is_array($_uid)) ? (array)$_uid : $_uid;

		if (!$_stream && isset($rawBody[$this->icServer->ImapServerId][(string)$_folder][$_uid[0]][(empty($_partID)?'NIL':$_partID)]))
		{
			//error_log(__METHOD__.' ('.__LINE__.') '." Using Cache for raw Body $_uid, $_partID in Folder $_folder");
			return $rawBody[$this->icServer->ImapServerId][(string)$_folder][$_uid[0]][(empty($_partID)?'NIL':$_partID)];
		}

		$uidsToFetch = new Horde_Imap_Client_Ids();

		$uidsToFetch->add($_uid);

		$fquery = new Horde_Imap_Client_Fetch_Query();
		$fquery->fullText(array('peek'=>true));
		if ($_partID != '')
		{
			$fquery->structure();
			$fquery->bodyPart($_partID,array('peek'=>true));
		}
		$headersNew = $this->icServer->fetch($_folder, $fquery, array(
			'ids' => $uidsToFetch,
		));
		if (is_object($headersNew)) {
			foreach($headersNew as &$_headerObject) {
				$body = $_headerObject->getFullMsg($_stream);
				if ($_partID != '')
				{
					$mailStructureObject = $_headerObject->getStructure();
					foreach ($mailStructureObject->contentTypeMap() as $mime_id => $mime_type)
					{
						if ($mime_id==$_partID)
						{
							$body = $_headerObject->getBodyPart($mime_id, $_stream);
						}
					}
				}
			}
		}

		if (!$_stream)
		{
			//error_log(__METHOD__.' ('.__LINE__.') '."[{$this->icServer->ImapServerId}][$_folder][$_uid][".(empty($_partID)?'NIL':$_partID)."]");
			$rawBody[$this->icServer->ImapServerId][(string)$_folder][$_uid[0]][(empty($_partID)?'NIL':$_partID)] = $body;
		}
		return $body;
	}

	/**
	 * Get structure of a mail or part of a mail
	 *
	 * @param int $_uid
	 * @param string $_partID = null
	 * @param string $_folder = null
	 * @param boolean $_preserveSeen = false flag to preserve the seenflag by using body.peek
	 * @param Horde_Imap_Client_Fetch_Query $fquery=null default query just structure
	 * @return Horde_Mime_Part
	 */
	function getStructure($_uid, $_partID=null, $_folder=null, $_preserveSeen=false)
	{
		if (self::$debug) error_log( __METHOD__.' ('.__LINE__.') '.":$_uid, $_partID");

		if (empty($_folder))
		{
			$_folder = $this->sessionData['mailbox'] ?? $this->icServer->getCurrentMailbox();
		}
		$uidsToFetch = new Horde_Imap_Client_Ids();

		$uidsToFetch->add($_uid);

		try
		{
			$_fquery = new Horde_Imap_Client_Fetch_Query();
	// not sure why Klaus add these, seem not necessary
	//		$fquery->envelope();
	//		$fquery->size();
			$_fquery->structure();
			if ($_partID) $_fquery->bodyPart($_partID, array('peek' => $_preserveSeen));

			$mail = $this->icServer->fetch($_folder, $_fquery, array(
				'ids' => $uidsToFetch,
			))->first();
			if (is_object($mail))
			{
				$structure = $mail->getStructure();
				$isSmime = Mail\Smime::isSmime(($mimeType = $structure->getType())) || Mail\Smime::isSmime(($protocol=$structure->getContentTypeParameter('protocol')));
				if ($isSmime && !class_exists('mail_zpush', false))
				{
					return $this->resolveSmimeMessage($structure, array(
						'uid' => $_uid,
						'mailbox' => $_folder,
						'mimeType' => Mail\Smime::isSmime($protocol) ? $protocol: $mimeType
					));
				}
				return $mail->getStructure();
			}
			else
			{
				return null;
			}
		}
		catch (Mail\Smime\PassphraseMissing $e)
		{
			// re-throw the exception to be caught on UI
			throw $e;
		}
		catch (Exception $e)
		{
			error_log(__METHOD__.' ('.__LINE__.') '.' Could not fetch structure on mail:'.$_uid.' Serverprofile->'.$this->icServer->ImapServerId.' Message:'.$e->getMessage().' Stack:'.function_backtrace());
			return null;
		}
	}

	/**
	 * Resolve a partID (plain, or compound - see reparseMessagePart()'s own docblock for why a
	 * compound one can exist at all) against $_outerStructure to the Horde_Mime_Part it
	 * addresses - re-parsing across any message/rfc822 boundary a compound partID crosses,
	 * instead of the plain array-access `$_outerStructure->getPart($_partID)` a bare (non-
	 * compound) partID would still get, unchanged from before.
	 *
	 * @param string $_uid
	 * @param string $_folder
	 * @param Horde_Mime_Part $_outerStructure the OUTER (real, IMAP-derived) message's own
	 *  structure - as returned by getStructure($_uid, null, $_folder, ...)
	 * @param string $_partID
	 * @return ?Horde_Mime_Part null if any segment fails to resolve
	 */
	private function resolvePart($_uid, $_folder, Horde_Mime_Part $_outerStructure, string $_partID) : ?Horde_Mime_Part
	{
		$lastColon = strrpos($_partID, ':');
		if ($lastColon === false)
		{
			return $_outerStructure->getPart($_partID);
		}
		$reparsed = $this->reparseMessagePart($_uid, $_folder, substr($_partID, 0, $lastColon));
		return $reparsed ? $reparsed->getPart(substr($_partID, $lastColon + 1)) : null;
	}

	/**
	 * Re-parse a message/rfc822 part's own carried message from its true, decoded bytes, instead
	 * of trusting the IMAP server's BODYSTRUCTURE for its nested content.
	 *
	 * Ticket #125561's own follow-up (a forwarded message with images, viewed via the "view"
	 * popup, showed no attachments of its own - just the same containing eml again, forever):
	 * Rfc822AttachmentPart (api/src/Mail/Jmap/Imap.php) declares Content-Transfer-Encoding:
	 * base64 for a forward-as-attachment's carried message (see its own docblock - RFC 2046
	 * [5.2.1] only permits 7bit/8bit/binary there; base64 was needed to sidestep a real-world
	 * delivery-path corruption bug that DID use one of those, found live the same day). Dovecot
	 * correctly refuses to decode that (illegal for that content-type) when building its own
	 * BODYSTRUCTURE for the embedded message, so the nested structure it reports for such a part
	 * collapses to a single degenerate, empty text/plain leaf instead of the real one - found
	 * live 2026-09-29 (a real image attachment inside the carried message vanished entirely, only
	 * Dovecot's own placeholder leaf was left to list).
	 *
	 * Horde_Mime_Part::parseMessage()'s own internal recursion for a message/rfc822 sub-part
	 * (its "case 'message':" branch) has the exact same blind spot for the opposite reason: it
	 * recurses using the raw, still-encoded $body text directly, not the part's own (correctly
	 * decoded, via setContents() already having applied its declared encoding) getContents() -
	 * so simply calling parseMessage() on an already-fetched outer structure doesn't help either.
	 * The only way to get the real nested structure is to fetch this part's own true decoded
	 * bytes ourselves (Imap::fetchRawPart() already does exactly that, for exactly this reason -
	 * see its own docblock) and hand THOSE to a fresh, top-level parseMessage() call - never
	 * relying on either's own automatic one-level-at-a-time recursion to do it for us.
	 *
	 * A compound $_wrapperPartID (colon-separated, eg. "2:1.2") addresses a message/rfc822
	 * wrapper living inside a PREVIOUSLY re-parsed one (a forward-as-attachment of a forward-as-
	 * attachment, arbitrarily deep) - its own raw bytes are already fully in memory at that point
	 * (this same method already re-parsed the outer one, and Horde_Mime_Part::setContents()
	 * during that parse already decoded this inner wrapper's own content correctly, exactly the
	 * same way it did for the outermost one against real IMAP-fetched bytes) - so no further IMAP
	 * round trip is needed, just resolvePart() + getContents() on the already-in-memory part.
	 *
	 * @param string $_uid
	 * @param string $_folder
	 * @param string $_wrapperPartID plain or compound - the message/rfc822 part whose OWN carried
	 *  message should be re-parsed
	 * @return ?Horde_Mime_Part null if the raw bytes couldn't be fetched/resolved at all
	 */
	private function reparseMessagePart($_uid, $_folder, string $_wrapperPartID) : ?Horde_Mime_Part
	{
		$raw = $this->fetchDecodedNestedMessageText($_uid, $_folder, $_wrapperPartID);
		return $raw !== null ? Horde_Mime_Part::parseMessage($raw, ['forcemime' => true]) : null;
	}

	/**
	 * Fetch a message/rfc822 wrapper part's own true, decoded raw bytes (headers + body of the
	 * message it carries) - the shared primitive reparseMessagePart() (full re-parse, for
	 * attachment listing) and getMessageHeader() (just the header block, for the "view" popup's
	 * envelope) both build on. See reparseMessagePart()'s own docblock for the full story on why
	 * this can't just be a normal IMAP fetch.
	 *
	 * @param string $_uid
	 * @param string $_folder
	 * @param string $_wrapperPartID plain or compound
	 * @return ?string null if the raw bytes couldn't be fetched/resolved at all
	 */
	private function fetchDecodedNestedMessageText($_uid, $_folder, string $_wrapperPartID) : ?string
	{
		$lastColon = strrpos($_wrapperPartID, ':');
		if ($lastColon === false)
		{
			return Mail\Jmap\Imap::fetchRawPart($this->icServer, $_folder, $_uid, $_wrapperPartID);
		}
		$outerStructure = $this->getStructure($_uid, null, $_folder, true);
		$wrapper = $outerStructure ? $this->resolvePart($_uid, $_folder, $outerStructure, $_wrapperPartID) : null;
		return $wrapper ? $wrapper->getContents() : null;
	}

	/**
	 * Parse the structure for attachments
	 *
	 * Returns not the attachments itself, but an array of information about the attachment
	 *
	 * @param int $_uid the messageuid,
	 * @param string $_partID = null , the partID, may be omitted
	 * @param ?Horde_Mime_Part $_structure = null if given use structure for parsing
	 * @param boolean $fetchEmbeddedImages = true,
	 * @param boolean $fetchTextCalendar = false,
	 * @param boolean $resolveTNEF = true
	 * @param string $_folder folder to work on
	 * @return array  an array of information about the attachment: array of array(name, size, mimeType, partID, encoding)
	 */
	function getMessageAttachments($_uid, $_partID=null, ?Horde_Mime_Part $_structure=null, $fetchEmbeddedImages=true, $fetchTextCalendar=false, $resolveTNEF=true, $_folder='', ?string $_accountId=null)
	{
		if (($jmapResult = $this->jmapGetMessageAttachments($_uid, $_partID, $_structure, $fetchEmbeddedImages, $fetchTextCalendar, $resolveTNEF, $_accountId)) !== null)
		{
			return $jmapResult;
		}
		if (self::$debug) error_log( __METHOD__.":$_uid, $_partID");
		if (empty($_folder)) $_folder = $this->sessionData['mailbox'] ?? $this->icServer->getCurrentMailbox();
		$_uid = $this->jmapResolveUid($_uid, $_folder);
		$attachments = array();
		if (!isset($_structure))
		{
			$_structure = $this->getStructure($_uid, $_partID,$_folder,true);
			//error_log(__METHOD__.' ('.__LINE__.') '.':'.print_r($_structure->contentTypeMap(),true));
		}
		if (!$_structure || !$_structure->contentTypeMap()) return array();
		$attachmentPartIdPrefix = '';
		if (!empty($_partID))
		{
			$_structure = $this->resolvePart($_uid, $_folder, $_structure, $_partID);
			if (!$_structure) return array();
			if ($_structure->getPrimaryType() === 'message')
			{
				$reparsed = $this->reparseMessagePart($_uid, $_folder, $_partID);
				if ($reparsed)
				{
					$_structure = $reparsed;
					// a compound partID prefix (ticket #125561) for every attachment found from
					// here on - see resolvePart()'s own docblock for why: Dovecot has no
					// visibility into this re-parsed tree at all, so a LATER view/download of one
					// of ITS OWN entries needs the wrapper's own real, IMAP-visible id alongside
					// the local (relative to this re-parsed root) one, to be resolvable again
					$attachmentPartIdPrefix = $_partID.':';
				}
			}
		}
		$skipParts = array();
		$tnefParts = array();
		$skip = 0;
		foreach($_structure->contentTypeMap() as $mime_id => $mime_type)
		{
			// skip multipart/encrypted incl. its two sub-parts, as we show 2. sub-part as body to be decrypted client-side
			if ($mime_type == 'multipart/encrypted')
			{
				$skip = 2;
				continue;
			}
			elseif($skip)
			{
				$skip--;
				continue;
			}
			$part = $_structure->getPart($mime_id);
			//error_log(__METHOD__.' ('.__LINE__.') '.':'.' Uid:'.$uid.' Part:'.$_partID.'->'.array2string($part->getMimeId()));
			//error_log(__METHOD__.' ('.__LINE__.') '.':'.' Uid:'.$uid.' Part:'.$_partID.'->'.$part->getPrimaryType().'/'.$part->getSubType().'->'.$part->getDisposition());
			//error_log(__METHOD__.' ('.__LINE__.') '.':'.' Uid:'.$uid.' Part:'.$_partID.'->'.array2string($part->getAllDispositionParameters()));
			//error_log(__METHOD__.' ('.__LINE__.') '.':'.' Uid:'.$uid.' Part:'.$_partID.'->'.array2string($part->getAllContentTypeParameters()));
			$partDisposition = $part->getDisposition();
			$partPrimaryType = $part->getPrimaryType();
			// we only want to retrieve the attachments of the current mail, not those of possible
			// attached mails - compares against $_structure's own (possibly re-parsed, see
			// resolvePart()'s docblock) root id, not the raw $_partID, so this self-reference
			// guard still works correctly once $_structure is a locally re-parsed tree, whose own
			// mime ids are no longer relative to $_partID at all
			if ($mime_type=='message/rfc822' && $_structure->getMimeId()!=$mime_id)
			{
				//error_log(__METHOD__.' ('.__LINE__.') '.' Uid:'.$uid.'->'.$mime_id.':'.array2string($part->contentTypeMap()));
				foreach($part->contentTypeMap() as $sub_id => $sub_type) {if ($sub_id != $mime_id) $skipParts[$sub_id] = $sub_type;}
			}
			if (empty($partDisposition) && $partPrimaryType != 'multipart' && $partPrimaryType != 'text')
			{
				// the absence of an partDisposition does not necessarily indicate there is no attachment. it may be an
				// attachment with no link to show the attachment inline.
				// Considering this: we "list" everything that matches the above criteria
				// as attachment in order to not loose/miss information on our data
				$partDisposition='attachment';
			}
			//error_log(__METHOD__.' ('.__LINE__.') '.' Uid:'.$uid.' Part:'.$_partID.'->'.$mime_id.':'.array2string($skipParts));
			if (array_key_exists($mime_id,$skipParts)) continue;

			if ($partDisposition == 'attachment' ||
				(($partDisposition == 'inline' || empty($partDisposition)) && $partPrimaryType == 'image' && $part->getContentId()=='') ||
				(($partDisposition == 'inline' || empty($partDisposition)) && $partPrimaryType != 'image' && $partPrimaryType != 'text' && $partPrimaryType != 'multipart') ||
				($mime_type=='image/tiff') || //always fetch. even if $fetchEmbeddedImages is false. as we cannot display tiffs
				($fetchEmbeddedImages && ($partDisposition == 'inline' || empty($partDisposition)) && $partPrimaryType == 'image') ||
				($fetchTextCalendar && $partPrimaryType == 'text' && $part->getSubType() == 'calendar'))
			{
				// if type is message/rfc822 and _partID is given, and MimeID equals the
				// (possibly re-parsed, see above) structure's own root, we attempt to fetch
				// "ourselves"
				if ($_structure->getMimeId()==$part->getMimeId() && $part->getPrimaryType()=='message') continue;
				$attachment = $part->getAllDispositionParameters();
				$attachment['disposition'] = $part->getDisposition();
				$attachment['mimeType'] = $mime_type;
				$attachment['uid'] = $_uid;
				$attachment['partID'] = $attachmentPartIdPrefix.$mime_id;
				if (empty($attachment['name']))
				{
					$attachment['name'] = self::attachmentName($part);
				}
				if ($fetchTextCalendar)
				{
					//error_log(__METHOD__.' ('.__LINE__.') '.array2string($part->getAllContentTypeParameters()));
					$method = $part->getContentTypeParameter('method');
					if ($method) $attachment['method'] = $method;
					if (!isset($attachment['name'])) $attachment['name'] = 'event.ics';
				}
				$attachment['size'] = $part->getBytes();
				if (($cid = $part->getContentId())) $attachment['cid'] = $cid;
				if (empty($attachment['name']))
				{
					$attachment['name'] = (isset($attachment['cid']) && !empty($attachment['cid']) ?
						$attachment['cid'] : lang("unknown").'_Uid'.$_uid.'_Part'.$mime_id).'.'.MimeMagic::mime2ext($mime_type);
				}
				//error_log(__METHOD__.' ('.__LINE__.') '.' Uid:'.$uid.' Part:'.$_partID.'->'.$mime_id.':'.array2string($attachment));
				//typical winmail.dat attachment is
				//Array([size] => 1462762[filename] => winmail.dat[mimeType] => application/ms-tnef[uid] => 100[partID] => 2[name] => winmail.dat)
				if ($resolveTNEF && ($attachment['mimeType']=='application/ms-tnef' || !strcasecmp($attachment['name'],'winmail.dat')))
				{
					$tnefParts[] = $attachment;
				}
				else
				{
					$attachments[] = $attachment;
				}
			}
		}
		if ($resolveTNEF && !empty($tnefParts))
		{
			//error_log(__METHOD__.__LINE__.array2string($tnefParts));
			foreach ($tnefParts as $k => $tnp)
			{
				$tnefResolved=false;
				$tnef_data = $this->getAttachment($tnp['uid'],$tnp['partID'],$k,false);
				$myTnef = $this->tnef_decoder($tnef_data['attachment']);
				//error_log(__METHOD__.__LINE__.array2string($myTnef->getParts()));
				// Note: MimeId starts with 0, almost always, we cannot use that as winmail_id
				// we need to build Something that meets the needs
				$unpacked = array();
				if ($myTnef)
				{
					foreach($myTnef->getParts() as $mime_id => $part)
					{
						$tnefResolved=true;
						$attachment = $part->getAllDispositionParameters();
						$attachment['disposition'] = $part->getDisposition();
						$attachment['mimeType'] = $part->getType();
						$attachment['uid'] = $tnp['uid'];
						$attachment['partID'] = $tnp['partID'];
						$attachment['is_winmail'] = $tnp['uid'].'@'.$tnp['partID'].'@'.$mime_id;
						if (empty($attachment['name']))
						{
							$attachment['name'] = self::attachmentName($part);
						}
						$attachment['size'] = $part->getBytes();
						if (($cid = $part->getContentId())) $attachment['cid'] = $cid;
						if (empty($attachment['name']))
						{
							$attachment['name'] = (!empty($attachment['cid']) ? $attachment['cid'] : lang("unknown").'_Uid'.$_uid.'_Part'.$mime_id).
								'.'.MimeMagic::mime2ext($attachment['mimeType']);
						}
						$unpacked[] = $attachment;
					}
				}
				if ($tnefResolved===false)
				{
					$attachments[]=$tnp;
				}
				else
				{
					array_push($attachments, ...self::dropTnefRtfBody($unpacked));
				}
			}
		}
		//error_log(__METHOD__.__LINE__.array2string($attachments));
		return $attachments;
	}

	/**
	 * Drop the RTF copy of the mail body from a TNEF-decoded winmail.dat's own unpacked files
	 *
	 * Outlook's TNEF always carries a "Untitled.rtf" copy of the mail body alongside the real
	 * attachments - it's not an attachment of the user, and the body is already shown. Mirrors
	 * mail/js/tnef.ts's dropRtfBody(), which the JMAP-native code path already applies client-side;
	 * this classic/eager-unpack path (getMessageAttachments(), ticket #129301) merges the unpacked
	 * files server-side before the client ever sees a raw winmail.dat entry to trigger that on.
	 *
	 * Only drops it if there ARE other files: a winmail.dat with nothing but that RTF might carry
	 * the only copy of the body.
	 *
	 * @param array $unpacked attachments as built from Horde_Mime_Part::getAllDispositionParameters()
	 * @return array
	 */
	private static function dropTnefRtfBody(array $unpacked) : array
	{
		if (count($unpacked) < 2)
		{
			return $unpacked;
		}
		$rest = array_values(array_filter($unpacked, static function(array $attachment)
		{
			$type = strtolower($attachment['mimeType'] ?? '');
			return strtolower($attachment['name'] ?? '') !== 'untitled.rtf' ||
				($type !== '' && !in_array($type, ['application/rtf', 'text/rtf', 'application/x-rtf'], true));
		}));
		return $rest ?: $unpacked;
	}

	/**
	 * Decode TNEF type attachment into Multipart/mixed attachment
	 *
	 * @param MIME object $data Mime part object
	 *
	 * @return boolean|Horde_Mime_part Multipart/Mixed part decoded attachments |
	 *	return false if there's no attachments or failure
	 */
	public static function tnef_decoder( $data )
	{
		foreach(array('Horde_Compress', 'Horde_Icalendar', 'Horde_Mapi') as $class)
		{
			if (!class_exists($class))
			{
				error_log(__METHOD__."() missing required PEAR package $class --> aborting");
				return false;
			}
		}
		$parts_obj = new Horde_Mime_part;
		$parts_obj->setType('multipart/mixed');

		$tnef_object = Horde_Compress::factory('tnef');
		try
		{
			$tnef_data = $tnef_object->decompress($data);
		}
		catch (Horde_Exception $ex)
		{
			error_log(__METHOD__."() ".$ex->getMessage().' --> aborting');
			_egw_log_exception($ex);
			return false;
		}
		if (is_array($tnef_data))
		{
			foreach ($tnef_data as &$data)
			{
				$tmp_part = new Horde_Mime_part;

				$tmp_part->setName($data['name']);
				$tmp_part->setContents($data['stream']);
				$tmp_part->setDescription($data['name']);

				// MAPI_ATTACH_MIME_TAG/MAPI_ATTACH_EXTENSION (Horde_Compress_Tnef_File's only source
				// for 'type'/'subtype', see its own setMapiAttribute()) are optional MAPI properties -
				// plenty of real Outlook-generated TNEFs (and this e2e suite's own synthetic
				// tnef-winmail-attachments sample) omit them entirely, leaving both null here. Building
				// "/" from that and handing it to setType() doesn't just fail to derive a type: Horde's
				// own Horde_Mime_Headers_ContentParam_ContentType::setContentParamValue() sees an empty
				// primary type, matches none of its known-type cases, and prepends "x-" for "any unknown
				// primary MIME type" - producing the literal, broken "x-/" (found via the
				// tnef-winmail-attachments e2e sample: every unpacked file showed that as its MIME
				// type). Falls through to the same filename-extension fallback already used for an
				// explicit-but-useless application/octet-stream|base64 tag.
				$type = (!empty($data['type']) && !empty($data['subtype'])) ? $data['type'].'/'.$data['subtype'] : '';
				if ($type === '' || in_array($type, array('application/octet-stream', 'application/base64')))
				{
					$type = Horde_Mime_Magic::filenameToMIME($data['name']);
				}
				$tmp_part->setType($type);
				// ticket #129011: resolve this attachment's own cid: references in a recovered TNEF
				// HTML body, instead of always listing it as a separate, regular attachment - see
				// Horde_Compress_Tnef_File::$contentId's own docblock (egroupware/compress)
				if (!empty($data['contentId']))
				{
					$tmp_part->setContentId($data['contentId']);
				}
				//error_log(__METHOD__.__LINE__.array2string($tmp_part));
				$parts_obj->addPart($tmp_part);
			}
			$parts_obj->buildMimeIds();
			// ticket #129011: the rarer of the two shapes a real-world Outlook/M365 message uses
			// for its HTML content - the TNEF carries the real HTML directly (PidTagHtml) instead
			// of (or in addition to) the compressed RTF body every message already gets unpacked
			// into a file above. Stashed as metadata (not a return-shape change, every existing
			// caller of this long-standing method is unaffected) for JmapImap::recoverTnefHtmlBody()
			// to prefer over RTF de-encapsulation when present.
			if (($html = $tnef_object->getMsgInfo()->html ?? null))
			{
				$parts_obj->setMetadata('tnef_html', $html);
			}
			return $parts_obj;
		}
		return false;
	}

	/**
	 * Get attachment data as string, to be used with Link::(get|set)_data()
	 *
	 * @param int $acc_id
	 * @param string $_mailbox
	 * @param int $_uid
	 * @param string $_partID
	 * @param int $_winmail_nr
	 * @return resource stream with attachment content
	 */
	public static function getAttachmentAccount($acc_id, $_mailbox, $_uid, $_partID, $_winmail_nr)
	{
		$bo = self::getInstance(false, $acc_id);

		$attachment = $bo->getAttachment($_uid, $_partID, $_winmail_nr, false, true, $_mailbox);

		return $attachment['attachment'];
	}

	/**
	 * Retrieve tnef attachments
	 *
	 * @param int $_uid the uid of the message
	 * @param string $_partID the id of the part, which holds the attachment
	 * @param boolean $_stream =false flag to indicate if the attachment is to be fetched or returned as filepointer
	 * @param string $_folder =null folder to use if not current folder
	 *
	 * @return array returns an array of all resolved embeded attachments from winmail.dat
	 */
	function getTnefAttachments ($_uid, $_partID, $_stream=false, $_folder=null)
	{
		$tnef_data = $this->getAttachment($_uid, $_partID,0,false, false , $_folder);
		$tnef_parts = $this->tnef_decoder($tnef_data['attachment']);
		$attachments = array();
		if ($tnef_parts)
		{
			foreach($tnef_parts->getParts() as $mime_id => $part)
			{

				$attachment = $part->getAllDispositionParameters();
				$attachment['mimeType'] = $part->getType();
				if (empty($attachment['filename']))
				{
					$attachment['filename'] = self::attachmentName($part);
				}
				if (($cid = $part->getContentId())) $attachment['cid'] = $cid;
				if (empty($attachment['filename']))
				{
					$attachment['filename'] = (!empty($attachment['cid']) ? $attachment['cid'] : lang("unknown").'_Uid'.$_uid.'_Part'.$mime_id).
						'.'.MimeMagic::mime2ext($attachment['mimeType']);
				}
				$attachment['attachment'] = $part->getContents(array('stream'=>$_stream));

				$attachments[$_uid.'@'.$_partID.'@'.$mime_id] = $attachment;
			}
		}
		if (!is_array($attachments)) return false;
		return $attachments;
	}

	/**
	 * Retrieve a attachment
	 *
	 * @param int $_uid the uid of the message
	 * @param string $_partID the id of the part, which holds the attachment
	 * @param int $_winmail_nr = 0 winmail.dat attachment nr.
	 * @param boolean $_returnPart =true flag to indicate if the attachment is to be returned as horde mime part object
	 * @param boolean $_stream =false flag to indicate if the attachment is to be fetched or returned as filepointer
	 * @param string $_folder =null folder to use if not current folder
	 *
	 * @return array
	 */
	function getAttachment($_uid, $_partID, $_winmail_nr=0, $_returnPart=true, $_stream=false, $_folder=null, ?string $_accountId=null)
	{
		if (($jmapResult = $this->jmapGetAttachment($_uid, $_partID, $_winmail_nr, $_returnPart, $_accountId)) !== null)
		{
			return $jmapResult;
		}
		//error_log(__METHOD__.__LINE__."Uid:$_uid, PartId:$_partID, WinMailNr:$_winmail_nr, ReturnPart:$_returnPart, Stream:$_stream, Folder:$_folder".function_backtrace());
		if (!isset($_folder)) $_folder = $this->sessionData['mailbox'] ?? $this->icServer->getCurrentMailbox();
		$_uid = $this->jmapResolveUid($_uid, $_folder);

		// Ticket #125561 follow-up: a compound partID (colon-separated, eg. "2:1.2") addresses a
		// part living inside a base64-wrapped message/rfc822 attachment - see resolvePart()'s/
		// reparseMessagePart()'s own docblocks for why Dovecot can't resolve into it via a normal
		// IMAP BODY[] fetch at all (a colon isn't even valid IMAP section-spec syntax).
		// getMessageAttachments() is what manufactures a compound partID in the first place (only
		// ever for an entry it found this same way), so this mirrors its own resolution exactly,
		// rather than ever reaching the normal per-part IMAP fetch below.
		if (str_contains($_partID, ':'))
		{
			$outerStructure = $this->getStructure($_uid, null, $_folder, true);
			$part = $outerStructure ? $this->resolvePart($_uid, $_folder, $outerStructure, $_partID) : null;
			if (!$part)
			{
				throw new Exception\WrongParameter("Error: Could not fetch attachment for Uid=".array2string($_uid).", PartId=$_partID, WinMailNr=$_winmail_nr, folder=$_folder");
			}
			if ($_returnPart)
			{
				return $part;
			}
			$filename = self::attachmentName($part);
			$attachmentData = array(
				'type' => $part->getType(),
				'charset' => $part->getContentTypeParameter('charset'),
				'filename' => $filename,
				'attachment' => $part->getContents(array(
					'stream' => $_stream && !($filename == 'winmail.dat' && $_winmail_nr)
				)),
			);
			if (strtolower($attachmentData['type']) == 'application/octet-stream')
			{
				$attachmentData['type'] = MimeMagic::filename2mime($attachmentData['filename']);
			}
			// same TNEF sub-file resolution as the non-compound case below - a nested
			// message/rfc822's own winmail.dat gets the SAME compound partID as its container
			// (getMessageAttachments()'s is_winmail "<uid>@<compound-partID>@<mimeId>"), so without
			// this a click on one of ITS unpacked sub-files (download or view) got back the raw
			// winmail.dat container itself instead of the requested sub-file (ticket #129301)
			if ($filename == 'winmail.dat' && $_winmail_nr)
			{
				$tnefResolved = false;
				$wantedPart = $_uid.'@'.$_partID;
				$myTnef = $this->tnef_decoder($attachmentData['attachment']);
				if ($myTnef)
				{
					foreach ($myTnef->getParts() as $mime_id => $tnefPart)
					{
						if ($_winmail_nr != $wantedPart.'@'.$mime_id) continue;
						$tnefResolved = true;
						$attachment = $tnefPart->getAllDispositionParameters();
						$attachment['mimeType'] = $tnefPart->getType();
						if (empty($attachment['filename'])) $attachment['filename'] = self::attachmentName($tnefPart);
						if (($cid = $tnefPart->getContentId())) $attachment['cid'] = $cid;
						if (empty($attachment['filename']))
						{
							$attachment['filename'] = (!empty($attachment['cid']) ?
								$attachment['cid'] : lang("unknown").'_Uid'.$_uid.'_Part'.$mime_id).'.'.MimeMagic::mime2ext($attachment['mimeType']);
						}
						$wmattach = $attachment;
						$wmattach['attachment'] = $tnefPart->getContents(array('stream' => $_stream));
					}
				}
				if ($tnefResolved)
				{
					$ext = MimeMagic::mime2ext($wmattach['mimeType']);
					if ($ext && stripos($wmattach['filename'], '.') === false && stripos($wmattach['filename'], $ext) === false)
					{
						$wmattach['filename'] = trim($wmattach['filename']).'.'.$ext;
					}
					$attachmentData = array(
						'type'       => $wmattach['mimeType'],
						'filename'   => $wmattach['filename'],
						'attachment' => $wmattach['attachment'],
					);
				}
			}
			return $attachmentData;
		}

		$uidsToFetch = new Horde_Imap_Client_Ids();
		if (!(is_object($_uid) || is_array($_uid))) $_uid = (array)$_uid;
		$uidsToFetch->add($_uid);

		$fquery = new Horde_Imap_Client_Fetch_Query();
		$fquery->structure();
		$fquery->bodyPart($_partID, array('peek'=>true));
		$headersNew = $this->icServer->fetch($_folder, $fquery, array(
			'ids' => $uidsToFetch,
		));
		if (is_object($headersNew)) {
			foreach($headersNew as $id=>$_headerObject) {
				$body = $_headerObject->getFullMsg();
				if ($_partID != '')
				{
					$mailStructureObject = $_headerObject->getStructure();
					if (!class_exists('mail_zpush', false) && (Mail\Smime::isSmime(($mimeType = $mailStructureObject->getType())) ||
							Mail\Smime::isSmime(($protocol=$mailStructureObject->getContentTypeParameter('protocol')))))
					{
						$mailStructureObject = $this->resolveSmimeMessage($mailStructureObject, array(
							'uid' => $_uid,
							'mailbox' => $_folder,
							'mimeType' => Mail\Smime::isSmime($protocol) ? $protocol : $mimeType

						));
					}
					$mailStructureObject->contentTypeMap();
					$part = $mailStructureObject->getPart($_partID);
					$partDisposition = ($part?$part->getDisposition():'failed');
					if ($partDisposition=='failed')
					{
						error_log(__METHOD__.'('.__LINE__.'):'.array2string($_uid).','.$_partID.' ID:'.$id.' HObject:'.array2string($_headerObject).' StructureObject:'.array2string($mailStructureObject->contentTypeMap()).'->'.function_backtrace());
					}
					// if $partDisposition is empty, we assume attachment, and hope that the function
					// itself is only triggered to fetch attachments
					if (empty($partDisposition)) $partDisposition='attachment';
					if ($part && ($partDisposition=='attachment' || $partDisposition=='inline' || ($part->getPrimaryType() == 'text' && $part->getSubType() == 'calendar')))
					{
						//$headerObject=$part->getAllDispositionParameters();//not used anywhere around here
						$structure_mime = $part->getType();
						$filename = self::attachmentName($part);
						$charset = $part->getContentTypeParameter('charset');
						//$structure_bytes = $part->getBytes(); $structure_partID=$part->getMimeId(); error_log(__METHOD__.__LINE__." fetchPartContents(".array2string($_uid).", $structure_partID, $_stream, $_preserveSeen,$structure_mime)" );
						if (empty($part->getContents())) $this->fetchPartContents($_uid, $part, $_stream, $_preserveSeen=true,$structure_mime);
						if ($_returnPart) return $part;
					}
				}
			}
		}
		if (!$part)
		{
			throw new Exception\WrongParameter("Error: Could not fetch attachment for Uid=".array2string($_uid).", PartId=$_partID, WinMailNr=$_winmail_nr, folder=$_folder");
		}
		$attachmentData = array(
			'type'		=> $structure_mime,
			'charset' => $charset,
			'filename'	=> $filename,
			'attachment'	=> $part->getContents(array(
				// tnef_decode needs strings not a stream
				'stream' => $_stream && !($filename == 'winmail.dat' && $_winmail_nr)
			)),
		);

		// try guessing the mimetype, if we get the application/octet-stream
		if (strtolower($attachmentData['type']) == 'application/octet-stream') $attachmentData['type'] = MimeMagic::filename2mime($attachmentData['filename']);
		# if the attachment holds a winmail number and is a winmail.dat then we have to handle that.
		if ( $filename == 'winmail.dat' && $_winmail_nr)
		{
			//by now _uid is of type array
			$tnefResolved=false;
			$wantedPart=$_uid[0].'@'.$_partID;
			$myTnef = $this->tnef_decoder($attachmentData['attachment']);
			//error_log(__METHOD__.__LINE__.array2string($myTnef->getParts()));
			// Note: MimeId starts with 0, almost always, we cannot use that as winmail_id
			// we need to build Something that meets the needs
			if ($myTnef)
			{
				foreach($myTnef->getParts() as $mime_id => $part)
				{
					$tnefResolved=true;
					$attachment = $part->getAllDispositionParameters();
					$attachment['mimeType'] = $part->getType();
					//error_log(__METHOD__.__LINE__.'#'.$mime_id.'#'.$filename.'#'.array2string($attachment));
					//error_log(__METHOD__.__LINE__." $_winmail_nr == $wantedPart@$mime_id");
					if ($_winmail_nr == $wantedPart.'@'.$mime_id)
					{
						//error_log(__METHOD__.__LINE__.'#'.$structure_mime.'#'.$filename.'#'.array2string($attachment));
						if (empty($attachment['filename'])) $attachment['filename'] = self::attachmentName($part);
						if (($cid = $part->getContentId())) $attachment['cid'] = $cid;
						if (empty($attachment['filename']))
						{
							$attachment['filename'] = (isset($attachment['cid']) && !empty($attachment['cid']) ?
								$attachment['cid']:lang("unknown").'_Uid'.$_uid.'_Part'.$mime_id).'.'.MimeMagic::mime2ext($attachment['mimeType']);
						}
						$wmattach = $attachment;
						$wmattach['attachment'] = $part->getContents(array('stream'=>$_stream));

					}
				}
			}
			if ($tnefResolved)
			{
				$ext = MimeMagic::mime2ext($wmattach['mimeType']);
				if ($ext && stripos($wmattach['filename'],'.')===false && stripos($wmattach['filename'],$ext)===false)
				{
					$wmattach['filename'] = trim($wmattach['filename']).'.'.$ext;
				}
				$attachmentData = array(
					'type'       => $wmattach['mimeType'],
					'filename'   => $wmattach['filename'],
					'attachment' => $wmattach['attachment'],
				);
			}
		}
		return $attachmentData;
	}

	/**
	 * Get or generate filename incl. extension for an attachment / mime-part
	 *
	 * We fall back to description parameter if no name parameter, and then to
	 * "attachment" or "forwarded" message.
	 *
	 * @param Horde_Mime_Part $part
	 * @return string
	 */
	public static function attachmentName(\Horde_Mime_Part $part)
	{
		$mime_type = strtolower($part->getType());
		$filename = trim($part->getName(true)) ?:
			 ($mime_type == "message/rfc822" ? lang('forwarded message') : lang('attachment'));

		// if we currently have an extension on the filename and mime-type is either "application/octet-stream" or matches the extension
		if (count($parts = explode('.', $filename)) >= 2 &&
			($mime_type == "application/octet-stream" ||
				in_array(array_pop($parts), MimeMagic::mime2extensions($mime_type))))
		{
			return $filename;   // --> use it
		}

		// add the matching extension for the mime-type to the filename, if it's not already set
		if (($ext = MimeMagic::mime2ext($mime_type)))
		{
			if (substr($filename, -strlen($ext)-1) === '_'.$ext)
			{
				$filename = substr($filename, 0, -strlen($ext)-1);
			}
			$filename .= '.'.$ext;
		}
		return $filename;
	}

	/**
	 * Fetch a specific attachment from a message by its cid
	 *
	 * this function is based on "Building A PHP-Based Mail Client"
	 * http://www.devshed.com
	 *
	 * @param string|int $_uid
	 * @param string $_cid
	 * @param string $_part
	 * @param boolean $_stream = null null do NOT fetch content, use fetchPartContents later
	 *	true:
	 * @return Horde_Mime_Part|false false on error / not found
	 */
	function getAttachmentByCID($_uid, $_cid, $_part, $_stream=null)
	{
		if (($jmapResult = $this->jmapGetAttachmentByCID($_uid, $_cid, $_part, $_stream)) !== null)
		{
			return $jmapResult;
		}
		// some static variables to avoid fetching the same mail multiple times
		static $uid=null, $part=null, $structure=null;
		//error_log(__METHOD__.' ('.__LINE__.') '.":$_uid, $_cid, $_part");

		if(empty($_cid)) return false;

		$_uid = $this->jmapResolveUid($_uid, $this->icServer->getCurrentMailbox());

		if ($_uid != $uid || $_part != $part)
		{
			$structure = $this->getStructure($uid=$_uid, $part=$_part);
		}
		if (!$structure) return false;

		/** @var Horde_Mime_Part */
		$attachment = null;
		foreach($structure->contentTypeMap() as $mime_id => $mime_type)
		{
			$part = $structure->getPart($mime_id);

			// the primary-type check must gate both the cid match and the name match below, not
			// just the first - group them so the image-type requirement always applies
			if ($part->getPrimaryType() == 'image' &&
				((($cid = $part->getContentId()) &&
				// RB: seem a bit fague to search for inclusion in both ways
				(strpos($cid, $_cid) !== false || strpos($_cid, $cid) !== false)) ||
				(($name = $part->getName()) &&
				(strpos($name, $_cid) !== false || strpos($_cid, $name) !== false))))
			{
				// if we have a direct match, dont search any further
				if ($cid == $_cid)
				{
					$attachment = $part;
				}
				// everything else we only consider after we checked all
				if (!isset($attachment)) $attachment = $part;
				// do we want content fetched, can be done later, if not needed
				if (isset($_stream) && empty($structure->getMetadata('X-EGroupware-Smime')))
				{
					$this->fetchPartContents($_uid, $attachment, $_stream);
				}
				if (isset($attachment)) break;
			}
		}
		// set name as filename, if not set
		if ($attachment && !$attachment->getDispositionParameter('filename'))
		{
			$attachment->setDispositionParameter('filename', self::attachmentName($attachment));
		}
		// guess type, if not set
		if ($attachment && $attachment->getType() == 'application/octet-stream')
		{
			$attachment->setType(MimeMagic::filename2mime($attachment->getDispositionParameter('filename')));
		}
		//error_log(__METHOD__."($_uid, '$_cid', '$_part') returning ".array2string($attachment));
		return $attachment;
	}

	/**
	 * Check if part is binary e.g. a PDF or an image and claims not to be transfer-encoded --> fix it
	 *
	 * This works under the assumption, that no one really sends binary data unencoded through mail!
	 * Therefore, we assume it must be already base64 encoded, just the header was forgotten.
	 *
	 * This violates the mime-rfc, which states explicit that no Content-Transfer-Encoding header means "binary"!
	 * Horde_Mime_Part does NOT allow to check if we have no Content-Transfer-Type header, or it has the value "binary".
	 *
	 * Another approach would be to check the data-stream, if it is really base64 encoded or not ...
	 *
	 * Some broken clients e.g. SAP Netweaver sends mails containing only a base64 decoded PDF, but set NO Content-Transfer-Type: base64.
	 *
	 * @param Horde_Mime_Part $part
	 * @return bool true: part needed fixing AND is base64 encoded, false: no need to fix the part
	 */
	public static function fixBinaryPart(Horde_Mime_Part $part)
	{
		// if we have no text body, but only a PDF or an image AND transfer-encoding is NOT base64,
		// set binary, as it's already base64 transfer-encoded but lacks the necessary header
		if (($part->getType() === 'application/pdf' || $part->getPrimaryType() === 'image') &&
			// hack to read protected $structure->_transfer_encoding
			!in_array(unserialize($part->serialize())[9],  ['base64', 'quoted-printable']))
		{
			$part->setTransferEncoding('binary', ['send' => true]);
			return true;
		}
		return false;
	}

	/**
	 * Fetch and add contents to a part
	 *
	 * To get contents you use $part->getContents();
	 *
	 * @param int $_uid
	 * @param ?Horde_Mime_Part $part
	 * @param boolean $_stream = false true return a stream, false a string
	 * @param boolean $_preserveSeen flag to preserve the seenflag by using body.peek
	 * @param string  $_mimetype to decide wether to try to fetch part as binary or not
	 * @return Horde_Mime_Part
	 */
	public function fetchPartContents($_uid, ?Horde_Mime_Part $part=null, $_stream=false, $_preserveSeen=false, $_mimetype=null)
	{
		if (!isset($part)) return null;//new Horde_Mime_Part;
		$encoding = null;
		$fetchAsBinary = true;
		if ($_mimetype && strtolower($_mimetype)=='message/rfc822') $fetchAsBinary = false;

		$need_base64 = self::fixBinaryPart($part);

		// we need to set content on structure to decode transfer encoding
		$part->setContents(
			$this->getBodyPart($_uid, $part->getMimeId(), null, $_preserveSeen, $_stream, $encoding, $fetchAsBinary),
				array('encoding' => $need_base64 ? 'base64' : (!$fetchAsBinary&&!$encoding?'8bit':$encoding)));

		return $part;
	}

	/**
	 * save a message in folder
	 *	throws exception on failure
	 * @todo set flags again
	 *
	 * @param string _folderName the foldername
	 * @param string|resource _header header part of message or resource with hole message
	 * @param string _body body part of message, only used if _header is NO resource
	 * @param string _flags = '\\Recent'the imap flags to set for the saved message
	 *
	 * @return int id of the message appended or exception
	 * @throws Exception\WrongUserinput
	 */
	function appendMessage($_folderName, $_header, $_body, $_flags='\\Recent')
	{
		if (!is_resource($_header))
		{
			if (stripos($_header,'message-id:')===false)
			{
				$_header = 'Message-ID: <'.self::getRandomString().'@localhost>'."\n".$_header;
			}
			//error_log(__METHOD__.' ('.__LINE__.') '."$_folderName, $_header, $_body, $_flags");
			$_header = ltrim(str_replace("\n","\r\n",$_header));
			$_header .= str_replace("\n","\r\n",$_body);
		}
		// JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]): the classic
		// icServer->append() below falls through to Horde_Imap_Client_Socket, unguarded for a
		// JMAP account (same bug class already fixed once at ImportHandler::importMessageToFolder()'s
		// own JMAP-FALLTHROUGH-GUARD - a JMAP account has no raw IMAP connection to append to in
		// the first place). Materialize via genuine Email/import (RFC 8621 §4.8) instead, uniformly
		// available for both Stalwart and the local shim via jmapClient() (found again live
		// 2026-09-07, this time via ajax_mergeSingle()'s save-as-draft branch - a different caller
		// of this same method; ImportHandler couldn't just call this method since it needed its own
		// copy of this fix before this one existed).
		if ($this->icServer instanceof Mail\Imap\Jmap)
		{
			$raw = is_resource($_header) ? stream_get_contents($_header) : $_header;
			try
			{
				$jmap = $this->icServer->jmapClient();
				$mailboxId = $jmap->mailbox->getMailboxId($_folderName);
				// TEMPORARY diagnostic instrumentation for ticket #128191 (a message physically
				// appended into an unrelated account's Sent folder, root cause not yet confirmed) -
				// logs WHO we're actually connected/impersonating as at the exact moment of a real
				// write, vs. which acc_id/folder it's targeted at, so the NEXT occurrence can be
				// pinned down from the log instead of reconstructed after the fact. Remove once the
				// root cause is confirmed (see doc/ai/projects/ or the ticket for status).
				error_log(__METHOD__."() TEMP-DIAG-128191 acc_id={$this->icServer->acc_id} ".
					"isAdminConnection=".array2string($this->icServer->isAdminConnection).' '.
					"acc_imap_username={$this->icServer->acc_imap_username} ".
					"account_id=".($GLOBALS['egw_info']['user']['account_id'] ?? 'none').' '.
					"folder=$_folderName mailboxId=".array2string($mailboxId).' '.
					"backtrace=".function_backtrace());
				if (!$mailboxId)
				{
					throw new Exception\WrongUserinput(lang("Destination Folder %1 does not exist.", $_folderName));
				}
				// map IMAP-style '\Flag' names (eg. '\Draft', '\Seen') to their JMAP keyword
				// equivalent ('$draft', '$seen') - '\Recent' is server-managed, has no JMAP
				// keyword, and is silently dropped, same as it's never a real settable flag on
				// the classic path either
				$keywords = [];
				foreach (is_array($_flags) ? $_flags : explode(',', (string)$_flags) as $flag)
				{
					if (($flag = trim($flag, " \t\\")) === '' || strcasecmp($flag, 'Recent') === 0)
					{
						continue;
					}
					$keywords['$'.strtolower($flag)] = true;
				}
				$blobId = $jmap->uploadBlob($raw, 'message/rfc822');
				return $jmap->emailImport($blobId, $_folderName, $keywords);
			}
			catch (Exception\WrongUserinput $e)
			{
				throw $e;
			}
			catch (\Throwable $e)
			{
				throw new Exception\WrongUserinput(lang("Could not append Message:").' '.$e->getMessage());
			}
		}
		// the recent flag is the default enforced here ; as we assume the _flags is always set,
		// we default it to hordes default (Recent) (, other wise we should not pass the parameter
		// for flags at all)
		if (empty($_flags)) $_flags = '\\Recent';
		//if (!is_array($_flags) && stripos($_flags,',')!==false) $_flags=explode(',',$_flags);
		//if (!is_array($_flags)) $_flags = (array) $_flags;
		try
		{
			$dataNflags = array();
			// both methods below are valid for appending a message to a mailbox.
			// the commented version fails in retrieving the uid of the created message if the server
			// is not returning the uid upon creation, as the method in append for detecting the uid
			// expects data to be a string. this string is parsed for message-id, and the mailbox
			// searched for the message-id then returning the uid found
			//$dataNflags[] = array('data'=>array(array('t'=>'text','v'=>"$header"."$body")), 'flags'=>array($_flags));
			$dataNflags[] = array('data' => $_header, 'flags'=>array($_flags));
			$messageid = $this->icServer->append($_folderName,$dataNflags);
		}
		catch (\Exception $e)
		{
			if (self::$debug) error_log("Could not append Message: ".$e->getMessage());
			throw new Exception\WrongUserinput(lang("Could not append Message:").' '.$e->getMessage().': '.$e->details);
			//return false;
		}
		//error_log(__METHOD__.' ('.__LINE__.') '.' appended UID:'.$messageid);
		//$messageid = true; // for debug reasons only
		if ($messageid === true || empty($messageid)) // try to figure out the message uid
		{
			$list = $this->getHeaders($_folderName, $_startMessage=1, 1, 'INTERNALDATE', true, array(),null, false);
			if ($list)
			{
				if (self::$debug) error_log(__METHOD__.' ('.__LINE__.') '.' MessageUid:'.$messageid.' but found:'.array2string($list));
				$messageid = $list['header'][0]['uid'];
			}
		}
		return $messageid;
	}

	/**
	 * Get a random string of 32 chars
	 *
	 * @return string
	 */
	static function getRandomString()
	{
		return Auth::randomstring(32);
	}

	/**
	 * functions to allow access to mails through other apps to fetch content
	 * used in infolog, tracker
	 */

	/**
	 * get_mailcontent - fetches the actual mailcontent, and returns it as well defined array
	 * @param object mailClass the mailClassobject to be used
	 * @param uid the uid of the email to be processed
	 * @param partid the partid of the email
	 * @param mailbox the mailbox, that holds the message
	 * @param preserveHTML flag to pass through to getdisplayableBody, null for both text and HTML
	 * @param addHeaderSection flag to be able to supress headersection
	 * @param includeAttachments flag to be able to supress possible attachments
	 * @param ?string $_accountId real owning JMAP accountId, when $uid/$mailbox belong to a
	 *  mail:share-shared mailbox (Api\Mail::splitRowID()'s 'accountId' - ticket #128551, same
	 *  reasoning as MessageDisplayHandler's own 'accountId' threading, ticket #129111 case 1):
	 *  without it, every JMAP-native fast path below defaults to the VIEWER's own JMAP account and
	 *  simply finds nothing there, since a JMAP Email id is only unique within its own account.
	 * @return array/bool with 'mailaddress'=>$mailaddress,
	 *				'subject'=>$subject,
	 *				'message'=>$message,
	 *				'attachments'=>$attachments,
	 *				'headers'=>$headers,; boolean false on failure
	 */
	static function get_mailcontent(&$mailClass, $uid, $partid='', $mailbox='', $preserveHTML = false, $addHeaderSection=true, $includeAttachments=true, $output_no_body=true, ?string $_accountId=null)
	{
			//echo __METHOD__." called for $uid,$partid <br>";
			$headers = $mailClass->getMessageHeader($uid,$partid,true,false,$mailbox,$_accountId);
			if (empty($headers)) return false;
			// S/MIME message of a JMAP-only account: body and attachments come from the decrypted
			// message, see jmapSmimeStructure()
			$smimeStructure = (string)$partid === '' ? $mailClass->jmapSmimeStructure($uid, $_accountId) : null;
			// dont force retrieval of the textpart, let mailClass preferences decide
			$calendar_part = null;  // not used, but required to specify $output_no_body
			$bodyParts = $smimeStructure ? self::structureBodyParts($smimeStructure, $preserveHTML?'always_display':'only_if_no_text') :
				$mailClass->getMessageBody($uid, $preserveHTML?'always_display':'only_if_no_text', $partid, null, false, $mailbox, $calendar_part, $output_no_body, $_accountId);
			if(!isset($preserveHTML))
			{
				try {
					$unusedCalPart = null;
					$html = static::getdisplayablebody(
						$mailClass,
						$smimeStructure ? self::structureBodyParts($smimeStructure, 'always_display') :
							$mailClass->getMessageBody($uid,'always_display',$partid,null,false,$mailbox,$unusedCalPart,true,$_accountId),
						true
					);
				}
				catch (\Exception $e) {
					// happens if there is no (text-)body / mail contains just a pdf or image
					$preserveHTML = false;
				}

			}
			// if we do not want HTML but there is no TextRepresentation with the message itself, try converting
			if ( !$preserveHTML && $bodyParts[0]['mimeType']=='text/html')
			{
				foreach($bodyParts as $i => $part)
				{
					if ($bodyParts[$i]['mimeType']=='text/html')
					{
						$bodyParts[$i]['body'] = Mail\Html::convertHTMLToText($bodyParts[$i]['body'],$bodyParts[$i]['charSet'],true,$stripalltags=true);
						$bodyParts[$i]['mimeType']='text/plain';
					}
				}
			}
			//error_log(array2string($bodyParts));
			if ($smimeStructure)
			{
				// already in their final form (contents written to tmp_name), skipped by the loop below
				$attachments = $includeAttachments ? self::structureAttachments($smimeStructure) : array();
			}
			else
			{
				$attachments = $includeAttachments?$mailClass->getMessageAttachments($uid,$partid,null,true,false,true,$mailbox,$_accountId):array();
			}

			if ($mailClass->isSentFolder($mailbox)) $mailaddress = $headers['TO'];
			elseif (isset($headers['FROM'])) $mailaddress = $headers['FROM'];
			elseif (isset($headers['SENDER'])) $mailaddress = $headers['SENDER'];
			if (isset($headers['CC'])) $mailaddress .= ','.$headers['CC'];
			//_debug_array(array($headers,$mailaddress));
			$subject = $headers['SUBJECT'];

			$message = self::getdisplayableBody($mailClass, $bodyParts, $preserveHTML);
			if ($preserveHTML && $mailClass->activeMimeType == 'text/plain') $message = '<pre>'.$message.'</pre>';
			$headdata = ($addHeaderSection ? self::createHeaderInfoSection($headers, '',$preserveHTML) : '');
			$message = $headdata.$message;
			//echo __METHOD__.'<br>';
			//_debug_array($attachments);
			if (is_array($attachments) && !$smimeStructure)
			{
				// For dealing with multiple files of the same name
				$dupe_count = $file_list = array();

				foreach ($attachments as $num => $attachment)
				{
					if ($attachment['mimeType'] == 'MESSAGE/RFC822')
					{
						//_debug_array($mailClass->getMessageHeader($uid, $attachment['partID']));
						//_debug_array($mailClass->getMessageBody($uid,'', $attachment['partID']));
						//_debug_array($mailClass->getMessageAttachments($uid, $attachment['partID']));
						$mailcontent = self::get_mailcontent($mailClass,$uid,$attachment['partID'],$mailbox,false,true,true,true,$_accountId);
						$headdata ='';
						if ($mailcontent['headers'])
						{
							$headdata = self::createHeaderInfoSection($mailcontent['headers'],'',$preserveHTML);
						}
						if ($mailcontent['message'])
						{
							$tempname =tempnam($GLOBALS['egw_info']['server']['temp_dir'],$GLOBALS['egw_info']['flags']['currentapp']."_");
							// may be linked to an entry: register it like an upload of this session
							Etemplate\Widget\File::remember_upload($tempname);
							$attachedMessages[] = array(
								'type' => 'TEXT/PLAIN',
								'name' => $mailcontent['subject'].'.txt',
								'tmp_name' => $tempname,
							);
							$tmpfile = fopen($tempname,'w');
							fwrite($tmpfile,$headdata.$mailcontent['message']);
							fclose($tmpfile);
						}
						foreach($mailcontent['attachments'] as &$tmpval)
						{
							$attachedMessages[] = $tmpval;
						}
						unset($attachments[$num]);
					}
					else
					{
						// $attachment['is_winmail'] (uid@partID@mimeId) is set for individual unpacked
						// TNEF/winmail.dat children - without it getAttachment() can't tell which
						// child to decode and returns the raw, still-packed winmail.dat bytes
						$attachments[$num] = array_merge($attachments[$num],$mailClass->getAttachment($uid, $attachment['partID'],$attachment['is_winmail'] ?? 0,false,false,null,$_accountId));

						if (empty($attachments[$num]['attachment'])&&$attachments[$num]['cid'])
						{
							$c = $mailClass->getAttachmentByCID($uid, $attachment['cid'], $attachment['partID'],true);
							$attachments[$num]['attachment'] = $c->getContents();
						}
						// no attempt to convert, if we dont know about the charset
						if (isset($attachments[$num]['charset'])&&!empty($attachments[$num]['charset'])) {
							// we do not try guessing the charset, if it is not set
							//if ($attachments[$num]['charset']===false) $attachments[$num]['charset'] = Translation::detect_encoding($attachments[$num]['attachment']);
							Translation::convert($attachments[$num]['attachment'],$attachments[$num]['charset']);
						}
						if(in_array($attachments[$num]['name'], $file_list))
						{
							$dupe_count[$attachments[$num]['name']]++;
							$attachments[$num]['name'] = pathinfo($attachments[$num]['name'], PATHINFO_FILENAME) .
								' ('.($dupe_count[$attachments[$num]['name']] + 1).')' . '.' .
								pathinfo($attachments[$num]['name'], PATHINFO_EXTENSION);
						}
						$attachments[$num]['type'] = $attachments[$num]['mimeType'];
						$attachments[$num]['tmp_name'] = tempnam($GLOBALS['egw_info']['server']['temp_dir'],$GLOBALS['egw_info']['flags']['currentapp']."_");
						// may be linked to an entry: register it like an upload of this session
						Etemplate\Widget\File::remember_upload($attachments[$num]['tmp_name']);
						$tmpfile = fopen($attachments[$num]['tmp_name'],'w');
						fwrite($tmpfile,$attachments[$num]['attachment']);
						fclose($tmpfile);
						$file_list[] = $attachments[$num]['name'];
						unset($attachments[$num]['attachment']);
					}
				}
				if (is_array($attachedMessages)) $attachments = array_merge($attachments,$attachedMessages);
			}
			$return = array(
					'mailaddress'=>$mailaddress,
					'subject'=>$subject,
					'message'=>$message,
					'attachments'=>$attachments,
					'headers'=>$headers,
			);
			if($html)
			{
				$return['html_message'] = $html;
			}

			return $return;
	}

	/**
	 * Decrypted / verified structure of an S/MIME message of a JMAP-only (eg. Stalwart) account,
	 * for get_mailcontent()
	 *
	 * The JMAP-native body and attachment methods only see the undecrypted message: no text body
	 * and a single smime.p7m attachment. getMessageBody() therefore falls back to getStructure(),
	 * whose IMAP FETCH a JMAP-only server does not answer. This downloads the raw message as JMAP
	 * blob and resolves it via Mail\Smime::resolveMessage(), without any IMAP connection.
	 *
	 * @param mixed $_uid JMAP Email id
	 * @param ?string $accountId owning JMAP accountId of a shared mailbox, null for the user's own one
	 * @return ?Horde_Mime_Part null for a non-JMAP account or a message which is not S/MIME
	 * @throws Mail\Smime\PassphraseMissing if the private key needs a passphrase, which is not cached
	 */
	private function jmapSmimeStructure($_uid, ?string $accountId=null) : ?Horde_Mime_Part
	{
		if (!($this->icServer instanceof Mail\Imap\Jmap) || class_exists('mail_zpush', false) ||
			($ids = $this->jmapMessageIds($_uid)) === null || count($ids) !== 1)
		{
			return null;
		}
		$jmap = $this->icServer->jmapClient();
		$email = $jmap->emailGet($ids[0], ['blobId', 'bodyStructure', 'from'], true, $accountId);
		if (empty($email['bodyStructure']) || empty($email['blobId']) ||
			Mail\Jmap\Imap::specialCaseType($email['bodyStructure']) !== 'smime')
		{
			return null;
		}
		$raw = $jmap->downloadBlob($email['blobId'], 'message.eml', 'message/rfc822', $accountId);

		return Mail\Smime::resolveMessage((int)$this->profileID, $raw, $email['bodyStructure']['type'],
			'', $email['from'][0]['email'] ?? null);
	}

	/**
	 * Body of an already fully parsed message (all contents present), in getMessageBody()'s format
	 *
	 * @param Horde_Mime_Part $structure
	 * @param string $htmlOptions 'always_display': prefer text/html, otherwise prefer text/plain
	 * @return array[] with values for keys 'body', 'mimeType' and 'charSet'
	 */
	private static function structureBodyParts(Horde_Mime_Part $structure, string $htmlOptions) : array
	{
		$textId = $structure->findBody('plain');
		$htmlId = $structure->findBody('html');
		$partId = $htmlOptions === 'always_display' && $htmlId !== null ? $htmlId : ($textId ?? $htmlId);
		if ($partId === null || !($part = $structure->getPart($partId)))
		{
			return [[
				'body' => '',
				'mimeType' => 'text/plain',
				'charSet' => self::$displayCharset,
			]];
		}
		return [[
			'body' => $part->getContents(),
			'mimeType' => $part->getType() === 'text/html' ? 'text/html' : 'text/plain',
			'charSet' => $part->getCharset(),
		]];
	}

	/**
	 * Attachments of an already fully parsed message (all contents present), in the format
	 * get_mailcontent() returns them: contents written to a temp. file registered as upload
	 *
	 * Every non-multipart part except the text/plain and text/html body counts as attachment.
	 *
	 * @param Horde_Mime_Part $structure
	 * @return array[] with values for keys 'name', 'mimeType', 'type', 'size' and 'tmp_name'
	 */
	private static function structureAttachments(Horde_Mime_Part $structure) : array
	{
		$textId = $structure->findBody('plain');
		$htmlId = $structure->findBody('html');
		$attachments = $dupe_count = [];
		foreach ($structure->partIterator() as $part)
		{
			/** @var Horde_Mime_Part $part */
			$id = $part->getMimeId();
			if ($part->getPrimaryType() === 'multipart' || $id === $textId || $id === $htmlId)
			{
				continue;
			}
			$type = strtolower($part->getType());
			if (!($name = $part->getName()))
			{
				$ext = MimeMagic::mime2ext($type);
				$name = lang('unknown').'_Part'.$id.($ext ? '.'.$ext : '');
			}
			// same name twice: add a counter, like get_mailcontent() does
			if (isset($dupe_count[$name]))
			{
				$counted = pathinfo($name, PATHINFO_FILENAME).' ('.(++$dupe_count[$name]).')'.
					(($ext = pathinfo($name, PATHINFO_EXTENSION)) ? '.'.$ext : '');
			}
			else
			{
				$dupe_count[$name] = 1;
			}
			$tmp_name = tempnam($GLOBALS['egw_info']['server']['temp_dir'], $GLOBALS['egw_info']['flags']['currentapp']."_");
			// may be linked to an entry: register it like an upload of this session
			Etemplate\Widget\File::remember_upload($tmp_name);
			$size = file_put_contents($tmp_name, $part->getContents());
			$attachments[] = [
				'name' => $counted ?? $name,
				'mimeType' => $type,
				'type' => $type,
				'size' => $size,
				'tmp_name' => $tmp_name,
			];
			unset($counted);
		}
		return $attachments;
	}

	/**
	 * getStandardIdentityForProfile
	 * get either the first identity out of the given identities or the one matching the profile_id
	 * @param object/array $_identities identity iterator object or array with identities from Mail\Account
	 * @param integer $_profile_id the acc_id/profileID the identity with the matching key is the standard one
	 * @return array the identity
	 */
	static function getStandardIdentityForProfile($_identities, $_profile_id)
	{
		$c = 0;
		// use the standardIdentity
		foreach($_identities as $key => $acc) {
			if ($c==0) $identity = $acc;
			//error_log(__METHOD__.__LINE__." $key == $_profile_id ");
			if ($key==$_profile_id) $identity = $acc;
			$c++;
		}
		return $identity;
	}
	/**
	 * createHeaderInfoSection - creates a textual headersection from headerobject
	 * @param array header headerarray may contain SUBJECT,FROM,SENDER,TO,CC,BCC,DATE,PRIORITY,IMPORTANCE
	 * @param string headline Text tom use for headline, if SUPPRESS, supress headline and footerline
	 * @param bool createHTML do it with HTML breaks
	 * @return string a preformatted string with the information of the header worked into it
	 */
	static function createHeaderInfoSection($header,$headline='', $createHTML = false)
	{
		$headdata = null;
		//error_log(__METHOD__.' ('.__LINE__.') '.array2string($header).function_backtrace());
		if ($header['SUBJECT']) $headdata = lang('subject').': '.$header['SUBJECT'].($createHTML?"<br />":"\n");
		if ($header['FROM']) $headdata .= lang('from').': '.Mail\AddressList::convertAddressArrayToString($header['FROM'], $createHTML).($createHTML?"<br />":"\n");
		if ($header['SENDER']) $headdata .= lang('sender').': '.Mail\AddressList::convertAddressArrayToString($header['SENDER'], $createHTML).($createHTML?"<br />":"\n");
		if ($header['TO']) $headdata .= lang('to').': '.Mail\AddressList::convertAddressArrayToString($header['TO'], $createHTML).($createHTML?"<br />":"\n");
		if ($header['CC']) $headdata .= lang('cc').': '.Mail\AddressList::convertAddressArrayToString($header['CC'], $createHTML).($createHTML?"<br />":"\n");
		if ($header['BCC']) $headdata .= lang('bcc').': '.Mail\AddressList::convertAddressArrayToString($header['BCC'], $createHTML).($createHTML?"<br />":"\n");
		if ($header['DATE']) $headdata .= lang('date').': '.$header['DATE'].($createHTML?"<br />":"\n");
		if ($header['PRIORITY'] && $header['PRIORITY'] != 'normal') $headdata .= lang('priority').': '.$header['PRIORITY'].($createHTML?"<br />":"\n");
		if ($header['IMPORTANCE'] && $header['IMPORTANCE'] !='normal') $headdata .= lang('importance').': '.$header['IMPORTANCE'].($createHTML?"<br />":"\n");
		//if ($mailcontent['headers']['ORGANIZATION']) $headdata .= lang('organization').': '.$mailcontent['headers']['ORGANIZATION']."\
		if (!empty($headdata))
		{
			if (!empty($headline) && $headline != 'SUPPRESS') $headdata = "---------------------------- $headline ----------------------------".($createHTML?"<br />":"\n").$headdata;
			if (empty($headline)) $headdata = ($headline != 'SUPPRESS'?"--------------------------------------------------------".($createHTML?"<br />":"\n"):'').$headdata;
			$headdata .= ($headline != 'SUPPRESS'?"--------------------------------------------------------".($createHTML?"<br />":"\n"):'');
		}
		else
		{
			$headdata = ($headline != 'SUPPRESS'?"--------------------------------------------------------".($createHTML?"<br />":"\n"):'');
		}
		return $headdata;
	}

	/**
	 * Make the provided filename safe to store in the VFS
	 *
	 * Some characters found in subjects that cause problems if we try to put
	 * them as filenames (Windows) so we remove any characters that might result
	 * in additional directories, or issues on Windows.
	 *
	 * Under Windows the characters < > ? " : | \ / * are not allowed.
	 * % causes problems with VFS UI
	 *
	 * 4-byte unicode is also unwanted, as our current MySQL collation can store it
	 *
	 * We also dont want empty filenames, using lang('empty') instead.
	 *
	 * @param string $filename
	 * @return Cleaned filename, with problematic characters replaced with ' '.
	 */
	static function clean_subject_for_filename($filename)
	{
		static $filter_pattern = '$[\f\n\t\x0b\:*#?<>%"\|/\x{10000}-\x{10FFFF}\\\\]$u';
		$file = substr(trim(preg_replace($filter_pattern, ' ', $filename)), 0, 200);
		if (empty($file)) $file = lang('empty');
		return $file;
	}

	/**
	 * adaptSubjectForImport - strips subject from unwanted Characters, and does some normalization
	 * to meet expectations
	 * @param string $subject string to process
	 * @return string
	 */
	static function adaptSubjectForImport($subject)
	{
		$subject = str_replace('$$','__',($subject?$subject:lang('(no subject)')));
		$subject = str_ireplace(array('[FWD]','[',']','{','}','<','>'),array('Fwd:',' ',' ',' ',' ',' ',' '),trim($subject));
		return $subject;
	}

	/**
	 * Merges a given content with contact data
	 *
	 * @param string $content
	 * @param array $ids array with contact id(s)
	 * @param string &$err error-message on error
	 * @return string/boolean merged content or false on error
	 */
	static function merge($content,$ids,$mimetype='')
	{
		$mergeobj = new Contacts\Merge();

		if (empty($mimetype)) $mimetype = (strlen(strip_tags($content)) == strlen($content) ?'text/plain':'text/html');
		$err = '';
		$rv = $mergeobj->merge_string($content,$ids,$err, $mimetype, array(), self::$displayCharset);
		if (empty($rv) && !empty($content) && !empty($err)) $rv = $content;
		if (!empty($err) && !empty($content) && !empty($ids)) error_log(__METHOD__.' ('.__LINE__.') '.' Merge failed for Ids:'.array2string($ids).' ContentType:'.$mimetype.' Content:'.$content.' Reason:'.array2string($err));
		return $rv;
	}

	/**
	 * Returns a string showing the size of the message/attachment
	 *
	 * @param integer $bytes
	 * @return string formatted string
	 */
	static function show_readable_size($bytes)
	{
		$bytes /= 1024;
		$type = 'k';

		if ($bytes / 1024 > 1)
		{
			$bytes /= 1024;
			$type = 'M';

			if ($bytes / 1024 > 1)
			{
				$bytes *= 10;
				settype($bytes, 'integer');
				$bytes /= 10;
				$bytes /= 1024;
				$type = 'G';
			}

		}

		if ($bytes < 10)
		{
			$bytes *= 10;
			settype($bytes, 'integer');
			$bytes /= 10;
		}
		else
			settype($bytes, 'integer');

		return $bytes . ' ' . $type ;
	}

	/**
	 * logRunTimes
	 *	logs to the error log all parameters given; output only if self::$debugTimes is true
	 *
	 * @param int $_starttime starttime of the action measured based on microtime(true)
	 * @param int $_endtime endtime of the action measured, if not given microtime(true) is used
	 * @param string $_message message to output details or params, whatever seems neccesary
	 * @param string $_methodNline - Information where the log was taken
	 * @return void
	 */
	static function logRunTimes($_starttime,$_endtime=null,$_message='',$_methodNline='')
	{
		if (!isset($_endtime)) $_endtime = microtime(true);
		$usagetime = microtime(true) - $_starttime;
		if (self::$debugTimes) error_log($_methodNline.' took:'.number_format($usagetime,5).'(s) '.($_message?'Details:'.$_message:''));
	}

	/**
	 * check if formdata meets basic restrictions (in tmp dir, or vfs, mimetype, etc.)
	 *
	 * @param array $_formData passed by reference Array with information of name, type, file and size, mimetype may be adapted
	 * @param string $IDtoAddToFileName id to enrich the returned tmpfilename
	 * @param string $reqMimeType /(default message/rfc822, if set to false, mimetype check will not be performed
	 * @return mixed $fullPathtoFile or exception
	 *
	 * @throws Exception\WrongUserinput
	 */
	static function checkFileBasics(&$_formData, $IDtoAddToFileName='', $reqMimeType='message/rfc822')
	{
		if (parse_url($_formData['file'],PHP_URL_SCHEME) == 'egw-data') return $_formData['file'];

		//error_log(__METHOD__.__FILE__.array2string($_formData).' Id:'.$IDtoAddToFileName.' ReqMimeType:'.$reqMimeType);
		$importfailed = $tmpFileName = false;
		// ignore empty files, but allow to share vfs directories (which can have 0 size)
		if ($_formData['size'] == 0 && parse_url($_formData['file'], PHP_URL_SCHEME) != 'vfs' && is_dir($_formData['file']))
		{
			$importfailed = true;
			$alert_msg = lang("Empty file %1 ignored.", $_formData['name']);
		}
		elseif (parse_url($_formData['file'],PHP_URL_SCHEME) == 'vfs' || is_uploaded_file($_formData['file']) ||
			realpath(dirname($_formData['file'])) == realpath($GLOBALS['egw_info']['server']['temp_dir']))
		{
			// ensure existance of eGW temp dir
			// note: this is different from apache temp dir,
			// and different from any other temp file location set in php.ini
			if (!file_exists($GLOBALS['egw_info']['server']['temp_dir']))
			{
				@mkdir($GLOBALS['egw_info']['server']['temp_dir'],0700);
			}

			// if we were NOT able to create this temp directory, then make an ERROR report
			if (!file_exists($GLOBALS['egw_info']['server']['temp_dir']))
			{
				$alert_msg = 'Error:'.'<br>'
					.'Server is unable to access EGroupware tmp directory'.'<br>'
					.$GLOBALS['egw_info']['server']['temp_dir'].'<br>'
					.'Please check your configuration'.'<br>'
					.'<br>';
			}

			// sometimes PHP is very clue-less about MIME types, and gives NO file_type
			// rfc default for unknown MIME type is:
			if ($reqMimeType == 'message/rfc822')
			{
				$mime_type_default = 'message/rfc';
			}
			else
			{
				$mime_type_default = $reqMimeType;
			}
			// check the mimetype by extension. as browsers seem to report crap
			// maybe its application/octet-stream -> this may mean that we could not determine the type
			// so we check for the suffix too
			// trust vfs mime-types, trust the mimetype if it contains a method
			if ((substr($_formData['file'],0,6) !== 'vfs://' || $_formData['type'] == 'application/octet-stream') && stripos($_formData['type'],'method=')===false)
			{
				$buff = explode('.',$_formData['name']);
				$suffix = '';
				if (is_array($buff)) $suffix = array_pop($buff); // take the last extension to check with ext2mime
				if (!empty($suffix)) $sfxMimeType = MimeMagic::ext2mime($suffix);
				if (!empty($suffix) && !empty($sfxMimeType) &&
					(strlen(trim($_formData['type']))==0 || (strtolower(trim($_formData['type'])) != $sfxMimeType)))
				{
					error_log(__METHOD__.' ('.__LINE__.') '.' Data:'.array2string($_formData));
					error_log(__METHOD__.' ('.__LINE__.') '.' Form reported Mimetype:'.$_formData['type'].' but seems to be:'.$sfxMimeType);
					$_formData['type'] = $sfxMimeType;
				}
			}
			if (trim($_formData['type']) == '')
			{
				$_formData['type'] = 'application/octet-stream';
			}
			// if reqMimeType is set to false do not test for that
			if ($reqMimeType)
			{
				// so if PHP did not pass any file_type info, then substitute the rfc default value
				if (substr(strtolower(trim($_formData['type'])),0,strlen($mime_type_default)) != $mime_type_default)
				{
					if (!(strtolower(trim($_formData['type'])) == "application/octet-stream" && $sfxMimeType == $reqMimeType))
					{
						//error_log("Message rejected, no message/rfc. Is:".$_formData['type']);
						$importfailed = true;
						$alert_msg .= lang("File rejected, no %2. Is:%1",$_formData['type'],$reqMimeType);
					}
					if ((strtolower(trim($_formData['type'])) != $reqMimeType && $sfxMimeType == $reqMimeType))
					{
						$_formData['type'] = MimeMagic::ext2mime($suffix);
					}
				}
			}
			// as FreeBSD seems to have problems with the generated temp names we append some more random stuff
			$randomString = chr(rand(65,90)).chr(rand(48,57)).chr(rand(65,90)).chr(rand(48,57)).chr(rand(65,90));
			$tmpFileName = $GLOBALS['egw_info']['user']['account_id'].
				trim($IDtoAddToFileName).basename($_formData['file']).'_'.$randomString;

			if (parse_url($_formData['file'],PHP_URL_SCHEME) == 'vfs')
			{
				$tmpFileName = $_formData['file'];	// no need to store it somewhere
			}
			elseif (is_uploaded_file($_formData['file']))
			{
				move_uploaded_file($_formData['file'], $GLOBALS['egw_info']['server']['temp_dir'].'/'.$tmpFileName);	// requirement for safe_mode!
			}
			else
			{
				rename($_formData['file'], $GLOBALS['egw_info']['server']['temp_dir'].'/'.$tmpFileName);
			}
		} else {
			//error_log("Import of message ".$_formData['file']." failes to meet basic restrictions");
			$importfailed = true;
			$alert_msg = lang("Processing of file %1 failed. Failed to meet basic restrictions.",$_formData['name']);
		}
		if ($importfailed == true)
		{
			throw new Exception\WrongUserinput($alert_msg);
		}
		else
		{
			if (parse_url($tmpFileName,PHP_URL_SCHEME) == 'vfs')
			{
				Vfs::load_wrapper('vfs');
			}
			return $tmpFileName;
		}
	}

	/**
	 * Parses a html text for images, and adds them as inline attachment
	 *
	 * Images can be data: URIs, a classic mail.mail_ui.displayImage menuaction reference to one
	 * of the original message's own CID attachments (quoted/forwarded content's own inline image,
	 * not a fresh one), or - only when $allowed_webdav_prefix is given - a same-origin
	 * webdav.php URL pointing INTO that exact VFS directory prefix.
	 *
	 * A `webdav.php`-referenced `<img>` is otherwise deliberately NOT resolved (ticket #125961) -
	 * such a URL only ever works for whoever has this exact account's own session, which is
	 * exactly why embedding it used to survive only as far as the first forward. Compose-time
	 * insertion (paste/drop, "insert from VFS") produces a `data:` URI directly instead
	 * (Mail\Compose::ajax_uploadInlineImage()/ajax_resizeVfsImageForCompose()), so a `webdav.php`
	 * URL reaching mail's own compose/send path is leftover/foreign content - left as a plain,
	 * unconverted URL there, same as any other external image reference.
	 *
	 * $allowed_webdav_prefix exists for a DIFFERENT caller: notifications_email.inc.php, sending
	 * a notification (eg. a tracker reply containing a screenshot uploaded via
	 * Et2HtmlArea[imageUpload=link_to], which only ever produces webdav.php URLs, never data:)
	 * on behalf of some other app/entity. That content can originate from an unauthenticated-to-
	 * EGroupware source (eg. a ticket reply imported from an incoming email, never passed through
	 * Etemplate\Widget\HtmlArea::validate()) and gets auto-sent without anyone reviewing it, so a
	 * caller MUST NOT simply allow every webdav.php URL the way the pre-#125961 code did - doing
	 * so would let anyone who can get a webdav.php `<img>` into that content (eg. a ticket
	 * submitter emailing a crafted reply) trick a later, staff-triggered notification into
	 * silently reading an arbitrary VFS path with the TRIGGERING STAFF MEMBER's own permissions
	 * and mailing it back to them - the exact confused-deputy vulnerability #125961 removed.
	 * Restricting it to the specific entity's own VFS attachment directory (eg.
	 * "/apps/tracker/$tr_id/", computed by the caller from data it already trusts, never from
	 * anything inside $_html2parse) narrows that to "can read files already part of this same
	 * record", not "can read anything on the VFS". A SECOND, equally required control gates this
	 * alongside the prefix: the webdav.php URL's own host must match one of this install's own
	 * known hosts (see the $same_origin computation below, which explains why and explicitly warns
	 * against ever removing it) - without it, an entirely unrelated external URL that merely
	 * contains the substring "/webdav.php" could be mistaken for a reference to this server's own
	 * VFS at all.
	 *
	 * @param Mailer $_mailObject instance of the Mailer Object to be used
	 * @param string $_html2parse the html to parse and to be altered, if conditions meet
	 * @param $mail_bo mail bo object
	 * @param ?string $allowed_webdav_prefix =null when given, a webdav.php URL whose path (after
	 *  "/webdav.php") starts with this exact prefix may be embedded too - must be derived by the
	 *  caller from trusted data (eg. the notified entity's own app+id), never from $_html2parse
	 * @return array|null return inline images stored as tmp file in vfs as array of attachments otherwise null
	 */
	static function processURL2InlineImages(Mailer $_mailObject, &$_html2parse, $mail_bo, ?string $allowed_webdav_prefix=null)
	{
		//error_log(__METHOD__."()");
		$imageC = 0;
		$images = null;
		$attachments = null;

		if (preg_match_all("/(src|background)=\"(.*)\"/Ui", $_html2parse, $images, PREG_OFFSET_CAPTURE) && isset($images[2]))
		{
			foreach($images[2] as $i => [$url, $offset])
			{
				$data = '';
				$attachmentData = ['name' => '', 'type' => '', 'file' => '', 'tmp_name' => ''];
				try
				{
					// do not change urls for absolute images (thanks to corvuscorax)
					if (!str_starts_with($url, 'data:'))
					{
						//decode entities because tinymce encodes (e.g. Umlautes) them otherwise file can't be found.
						$decoded_url = html_entity_decode($url);

						// If it is an inline image url, we need to fetch the actual attachment
						// content to be able to store its content as temp file later.
						if ($mail_bo && ($query = parse_url($decoded_url, PHP_URL_QUERY)))
						{
							$URI_params = array();
							parse_str($query, $URI_params);
							if (($URI_params['menuaction'] ?? null) === 'mail.mail_ui.displayImage' &&
								!empty($URI_params['mailbox']) && !empty($URI_params['uid']) && !empty($URI_params['cid']))
							{
								$mail_bo->reopen(base64_decode($URI_params['mailbox']));
								$attachment = $mail_bo->getAttachmentByCID(
									base64_decode($URI_params['uid']),
									base64_decode($URI_params['cid']),
									urldecode($URI_params['partID'] ?? ''),
									true
								);
								$mail_bo->closeConnection();
								if ($attachment)
								{
									$data = $attachment->getContents();
									$attachmentData['type'] = $attachment->getType();
									$attachmentData['name'] = $attachment->getDispositionParameter('filename');
								}
							}
						}

						// see this method's own docblock for why $allowed_webdav_prefix is required
						// and what it must (and must NOT) be derived from
						if (!$data && $allowed_webdav_prefix && ($webdav_pos = stripos($decoded_url, '/webdav.php')) !== false)
						{
							// The ONLY caller of this branch, notifications_email.inc.php, is
							// frequently reached from a genuine CLI/cron context with no live request
							// at all (eg. tracker's own "Ticket per Mail" mail-polling async job,
							// tracker_mailhandler.inc.php) where $_SERVER['HTTP_HOST'] is simply unset
							// (ralf: "not available most of the time in async jobs"). Found live
							// 2026-10-26, ticket #126501 (still reproducing on a release that already
							// had this fix): $own_host silently resolved empty there, so $same_origin
							// below never matched the real, fully-qualified webdav.php url Et2HtmlArea
							// embedded during the ORIGINAL (web-request) upload (built via
							// Api\Framework::link() -> Session::link(), which prepends 'webserver_url'),
							// and the image was never embedded at all.
							//
							// Checks 'webserver_url' (Setup config) ALONGSIDE $_SERVER['HTTP_HOST']
							// (when present, ie. a live, synchronous request - eg. a staff member's own
							// reply) rather than one OR the other - an install reachable through more
							// than one valid hostname (a second DNS alias, a load balancer, a dev/
							// staging domain) must keep matching via whichever one the CURRENT request
							// actually arrived on, exactly as before this fix; 'webserver_url' is only
							// ADDED as a second, always-available source of truth for when there is no
							// request to ask at all. Deliberately NOT Header\Http::host(true)'s own
							// Setup-hostname fallback ('hostname') - these are two independent config
							// fields that routinely disagree (ralf: "the hostname field is almost
							// always just 'localhost' and therefore meaningless" - Header\Http::host()
							// itself already excludes exactly that value, making its own fallback a
							// near-total no-op in practice; on-premise installs separately default
							// 'webserver_url' to the relative "/egroupware", since the container has no
							// way to know its own public domain at install time, and EGroupware's own
							// support team routinely tells customers to change 'webserver_url'
							// specifically - to a full absolute URL, so eg. notification email links
							// are clickable - without ever touching the unrelated 'hostname' field).
							// 'webserver_url' is PROVABLY the one that matches the embedded url, since
							// it is the exact value Session::link() itself prepended to produce it in
							// the first place. A still-relative 'webserver_url' (the on-premise default)
							// has no host component to parse - equally harmless, since $decoded_url
							// would then be relative too, already handled by $url_host === null below
							// regardless of this.
							//
							// SECURITY: this host check (feeding $same_origin below) is NOT optional and
							// must NOT be removed or bypassed, even though $allowed_webdav_prefix alone
							// already restricts which VFS path may be read. $allowed_webdav_prefix is
							// server-computed from trusted data and genuinely does gate WHICH file can
							// ever be embedded - but this host check is what decides WHETHER a given
							// <img> is even a candidate for that read in the first place, rather than
							// some entirely unrelated external url that merely contains the substring
							// "/webdav.php". This is the exact vulnerability class ticket #125961 closed
							// (an attacker-supplied, auto-sent <img src="webdav.php/..."> silently read
							// with the next staff member's own session/permissions) - widening this
							// check to "any host" (or removing it) re-opens that class of bug. Only ever
							// widen the set of hosts considered "us" (as this fix itself does, adding
							// 'webserver_url' alongside the live request's own host) - never drop the
							// check entirely.
							$own_hosts = array_filter([
								isset($_SERVER['HTTP_HOST']) ?
									strtolower((string)parse_url('http://'.$_SERVER['HTTP_HOST'].'/', PHP_URL_HOST)) : null,
								strtolower((string)parse_url(
									(string)($GLOBALS['egw_info']['server']['webserver_url'] ?? ''), PHP_URL_HOST)),
							]);
							$url_host = parse_url($decoded_url, PHP_URL_HOST);
							$same_origin = $url_host === null || (in_array(strtolower($url_host), $own_hosts, true) &&
								in_array(strtolower(parse_url($decoded_url, PHP_URL_SCHEME) ?? ''), ['http', 'https'], true));
							$webdav_path = urldecode(substr($decoded_url, $webdav_pos+strlen('/webdav.php')));
							// reject "..", so eg. "/apps/tracker/$tr_id/../../other_ticket/secret.pdf"
							// can not use a literal-prefix match to escape $allowed_webdav_prefix
							if ($same_origin && !str_contains($webdav_path, '..') &&
								str_starts_with($webdav_path, $allowed_webdav_prefix))
							{
								Vfs::load_wrapper('vfs');
								if (($content = file_get_contents('vfs://default'.$webdav_path)) !== false)
								{
									$data = $content;
									$attachmentData['type'] = Vfs::mime_content_type('vfs://default'.$webdav_path) ?:
										MimeMagic::ext2mime(pathinfo($webdav_path, PATHINFO_EXTENSION));
									$attachmentData['name'] = basename($webdav_path);
								}
							}
						}
					}
					else
					{
						//error_log(__METHOD__.' ('.__LINE__.') '.' -> '.$i.': '.array2string($images[$i]));
						// we only support base64 encoded data
						$tmp = substr($url,strlen('data:'));
						list($attachmentData['type'],$data_base64) = explode(';base64,',$tmp);
						$data = base64_decode($data_base64);
						// FF currently does NOT add any mime-type
						if (strtolower(substr($attachmentData['type'], 0, 6)) != 'image/')
						{
							$attachmentData['type'] = MimeMagic::analyze_data($data);
						}
						list($what,$exactly) = explode('/',$attachmentData['type']);
						$attachmentData['name'] = ($what ?: 'data').$imageC++.'.'.$exactly;
					}
					if ($data)
					{
						$attachmentData['file'] =tempnam($GLOBALS['egw_info']['server']['temp_dir'],$GLOBALS['egw_info']['flags']['currentapp']."_");
						// may be linked to an entry: register it like an upload of this session
						Etemplate\Widget\File::remember_upload($attachmentData['file']);
						$tmpfile = fopen($attachmentData['file'],'w');
						fwrite($tmpfile,$data);
						fclose($tmpfile);
						// we use $attachmentData['file'] as base for cid instead of filename, as it may be image.png
						// (or similar) in all cases (when cut&paste). This may lead to more attached files, in case
						// we use the same image multiple times, but, if we do this, we should try to detect that
						// on upload. filename itself is not sufficient to determine the sameness of images
						$cid = 'cid:' . md5($attachmentData['file']);
						if ($_mailObject->AddEmbeddedImage($attachmentData['file'], substr($cid, 4), urldecode($attachmentData['file']), $attachmentData['type']) !== null)
						{
							//$_html2parse = preg_replace("/".$images[1][$i]."=\"".preg_quote($url, '/')."\"/Ui", $images[1][$i]."=\"".$cid."\"", $_html2parse);
							$_html2parse = str_replace($images[0][$i][0], $images[1][$i][0].'="'.$cid.'"', $_html2parse);
						}
					}
				}
				catch(\Exception $e)
				{
					// Something went wrong with this attachment.  Skip it.
					error_log("Error adding inline attachment.  " . $e->getMessage());
					error_log($e->getTraceAsString());
				}
				$attachmentData['tmp_name'] = $attachmentData['file'];
				$attachments [] = $attachmentData;
			}
			return is_array($attachments) ? $attachments : null;
		}
	}

	/**
	 * importMessageToMergeAndSend
	 *
	 * @param Storage\Merge Storage\Merge bo_merge object
	 * @param string $document the full filename
	 * @param array $SendAndMergeTocontacts array of contact ids
	 * @param string&|false $_folder (passed by reference) will set the folder used. must be set with a folder, but will hold modifications if
	 *					folder is modified.  Set to false to not keep the message.
	 * @param string& $importID ID for the imported message, used by attachments to identify them unambiguously
	 * @param string[] $attachments Files attached to the email - the same files for every email
	 * @return mixed array of messages with success and failed messages or exception
	 */
	function importMessageToMergeAndSend(Storage\Merge $bo_merge, $document, $SendAndMergeTocontacts, &$_folder, &$importID = '', $attachments = [])
	{
		$importfailed = false;
		$processStats = array('success'=>array(),'failed'=>array());
		if (empty($SendAndMergeTocontacts))
		{
			$importfailed = true;
			$alert_msg = lang("Import of message %1 failed. No Contacts to merge and send to specified.", '');
		}

		// check if formdata meets basic restrictions (in tmp dir, or vfs, mimetype, etc.)
		/* as the file is provided by Storage\Merge, we do not check
		try
		{
			$tmpFileName = Mail::checkFileBasics($_formData,$importID);
		}
		catch (\Exception\WrongUserinput $e)
		{
			$importfailed = true;
			$alert_msg .= $e->getMessage();
		}
		*/
		$tmpFileName = $document;
		// -----------------------------------------------------------------------
		if ($importfailed === false)
		{
			$mailObject = new Mailer($this->profileID);
			try
			{
				$this->parseFileIntoMailObject($mailObject, $tmpFileName);
			}
			catch (Exception\AssertionFailed $e)
			{
				$importfailed = true;
				$alert_msg .= $e->getMessage();
			}

			//_debug_array($Body);
			$this->openConnection();
			if (empty($_folder) && $_folder !== FALSE)
			{
				$_folder = $this->getSentFolder();
			}
			$delimiter = $this->getHierarchyDelimiter();
			if($_folder=='INBOX'.$delimiter) $_folder='INBOX';
			if ($importfailed === false)
			{
				$Subject = $mailObject->getHeader('Subject');
				//error_log(__METHOD__.' ('.__LINE__.') '.' Subject:'.$Subject);
				$Body = ($text_body = $mailObject->findBody('plain')) ? $text_body->getContents() : null;
				//error_log(__METHOD__.' ('.__LINE__.') '.' Body:'.$Body);
				//error_log(__METHOD__.' ('.__LINE__.') '.' BodyContentType:'.$mailObject->BodyContentType);
				$AltBody = ($html_body = $mailObject->findBody('html')) ? $html_body->getContents() : null;
				//error_log(__METHOD__.' ('.__LINE__.') '.' AltBody:'.$AltBody);
				//error_log(__METHOD__.' ('.__LINE__.') '.array2string($mailObject->GetReplyTo()));

				if(!$Body && !$AltBody)
				{
					throw new Exception\NotFound('No mail body in template "'.$document.'"');
				}

				// Fetch ReplyTo - Address if existing to check if we are to replace it
				$replyTo = $mailObject->getReplyTo();
				if (isset($replyTo['replace@import.action']))
				{
					$mailObject->clearReplyTos();
					$activeMailProfiles = $this->mail->getAccountIdentities($this->profileID);
					$activeMailProfile = self::getStandardIdentityForProfile($activeMailProfiles,$this->profileID);

					$mailObject->addReplyTo(Horde_Idna::encode($activeMailProfile['ident_email']),Mail::generateIdentityString($activeMailProfile,false));
				}
				foreach($attachments as $file)
				{
					$mailObject->addAttachment($file);
				}
				if(count($SendAndMergeTocontacts) > 1)
				{
					foreach(Mailer::$type2header as $type => $h)
					{
						$header = $mailObject->getHeader(Mailer::$type2header[$type]);
						if(is_array($header)) $header = implode(', ',$header);
						$headers[$type] = $header;
					}
				}
				foreach ($SendAndMergeTocontacts as $k => $val)
				{
					$errorInfo = $email = $nfn = '';
					$sendOK = $openComposeWindow = $openAsDraft = $noEmailFound = null;
					//error_log(__METHOD__.' ('.__LINE__.') '.' Id To Merge:'.$val);
					if ((count($SendAndMergeTocontacts) > 1 || $_folder === FALSE) && $val &&
						(is_numeric($val) || $GLOBALS['egw']->accounts->name2id($val))) // do the merge
					{
						// Parse destinations for placeholders
						foreach(Mailer::$type2header as $type => $h)
						{
							//error_log('ID ' . $val . ' ' .$type . ': ' . $mailObject->getHeader(Mailer::$type2header[$type]) . ' -> ' .$bo_merge->merge_string($mailObject->getHeader(Mailer::$type2header[$type]),$val,$e,'text/plain',array(),self::$displayCharset));
							$merged = empty($headers[$type]) || strpos($headers[$type], '{{') === false ? $headers[$type] :
								$bo_merge->merge_string($headers[$type],$val,$e,'text/plain',array(),self::$displayCharset);
							$mailObject->clearAddresses($type);
							$mailObject->addAddress($merged,'', $type);
							if($type == 'to')
							{
								$email = $merged;
							}
						}

						// No "to" address resolved from the placeholders (eg. entry has no linked
						// contact, or the linked contact has no email address). For addressbook's own
						// merge $val IS a contacts id, so a blank "to" template field has always
						// resolved to that contact directly. For every other app $val is that app's own
						// entity id, not a contacts id - reading it as one would silently email an
						// unrelated, coincidentally-numbered contact, so fail this recipient instead of
						// guessing.
						if (!$email && $bo_merge instanceof Contacts\Merge)
						{
							$contact = $bo_merge->contacts->read($val);
							$email = ($contact['email'] ? $contact['email'] : $contact['email_home']);
							$nfn = ($contact['n_fn'] ? $contact['n_fn'] : $contact['n_given'].' '.$contact['n_family']);
							if ($email)
							{
								$mailObject->addAddress(Horde_Idna::encode($email), $nfn);
							}
						}

						if (!$email)
						{
							$sendOK = false;
							$noEmailFound = true;
							$app = $bo_merge->get_app();
							$errorInfo = lang('No email address found for %1', $app ? Link::title($app, $val) : $val);
						}
						else
						{
							$activeMailProfiles = $this->getAccountIdentities($this->profileID);
							$activeMailProfile = self::getStandardIdentityForProfile($activeMailProfiles,$this->profileID);
							//error_log(__METHOD__.' ('.__LINE__.') '.array2string($activeMailProfile));
							$mailObject->setFrom($activeMailProfile['ident_email'],
								self::generateIdentityString($activeMailProfile,false));

							$mailObject->removeHeader('Message-ID');
							$mailObject->removeHeader('Date');
							$mailObject->clearCustomHeaders();
							if (strpos($Subject, '{{') !== false)
							{
								$mailObject->addHeader('Subject', $bo_merge->merge_string($Subject, $val, $e, 'text/plain', array(), self::$displayCharset));
							}
							//error_log(__METHOD__.' ('.__LINE__.') '.' ContentType:'.$mailObject->BodyContentType);
							if($text_body) $text_body->setContents($bo_merge->merge_string($Body, $val, $e, 'text/plain', array(), self::$displayCharset),array('encoding'=>Horde_Mime_Part::DEFAULT_ENCODING));
							//error_log(__METHOD__.' ('.__LINE__.') '.' Result:'.$mailObject->Body.' error:'.array2string($e));
							if($html_body) $html_body->setContents($bo_merge->merge_string($AltBody, $val, $e, 'text/html', array(), self::$displayCharset),array('encoding'=>Horde_Mime_Part::DEFAULT_ENCODING));

							// add attachments from app-specific merge-class
							foreach($bo_merge->getAttachments($val) as $file)
							{
								$mailObject->addAttachment($file);
							}

							//error_log(__METHOD__.' ('.__LINE__.') '.array2string($mailObject));
							// set a higher timeout for big messages
							@set_time_limit(120);
							$sendOK = true;
							try {
								// a JMAP transport stores the Sent copy itself, see below
								$mailObject->saveToSent(!empty($_folder))->send();
								$message_id = $mailObject->getHeader('Message-ID');
								// Mail\Jmap\Transport (RFC 8621 EmailSubmission, selected transparently by
								// Mailer::send() -> Mail\Account::smtpTransport() whenever this account's
								// acc_smtp_ssl is configured for JMAP submission - see that method's own
								// docblock) already creates the message in Drafts, submits it, and moves
								// that SAME copy to Sent as part of send() itself - appending another raw
								// copy here would duplicate it. Classic SMTP has no such concept, so still
								// needs this explicit append. Known gap: $importID stays empty for a
								// JMAP-transport send (no UID to report back), so a merge send's own
								// to_infolog/to_app row-linking (ajax_merge()'s caller) won't resolve a
								// rowid in that case - not a regression (this combination was never
								// exercised/working before Mail\Jmap\Transport existed either), just not
								// yet wired up.
								if ($_folder && !(Mail\Account::read($this->profileID)->smtpTransport() instanceof Mail\Jmap\Transport))
								{
									$id = $this->appendMessage($_folder, $mailObject->getRaw(), '');
									$importID = $id->current();
								}
							}
							catch(\Throwable $e) {
								// was catch(Exception $e) - EGroupware\Api\Exception in this namespace,
								// which never actually caught a real send failure: Mailer::send()'s own
								// internal errors (both classic Horde_Mail_Exception/SMTP and the newer
								// Mail\Jmap\Transport's, both global-namespace \Horde_Mail_Exception) are
								// NOT instances of THIS namespace's Exception class. Found investigating
								// Step 8 (doc/ai/projects/mail-compose-jmap-migration.md) - pre-existing,
								// not introduced by the JMAP work, just newly relevant now that a second
								// transport can throw through here. The practical effect: any single
								// recipient's send failure propagated all the way out of this whole
								// per-recipient loop uncaught (well, caught by mail_compose.inc.php's own
								// OUTER catch, since that file has no namespace - but only after aborting
								// every REMAINING recipient in the same merge run, and losing this
								// function's own $processStats success/failure breakdown for whichever
								// recipients it had already handled).
								$sendOK = false;
								$errorInfo = $e->getMessage();
								//error_log(__METHOD__.' ('.__LINE__.') '.array2string($errorInfo));
							}
						}
					}
					elseif (!$k)	// 1. entry, further entries will fail for apps other then addressbook
					{
						$openAsDraft = true;
						$mailObject->removeHeader('Message-ID');
						$mailObject->removeHeader('Date');
						$mailObject->clearCustomHeaders();

						// Parse destinations for placeholders
						foreach(Mailer::$type2header as $type => $h)
						{
							$header = $mailObject->getHeader(Mailer::$type2header[$type]);
							if(is_array($header)) $header = implode(', ',$header);
							$mailObject->clearAddresses($type);
							$merged = empty($header) || strpos($header, '{{') === false ? $header :
								$bo_merge->merge_string($header,$val,$e,'text/plain',array(),self::$displayCharset);
							//error_log($type . ': ' . $mailObject->getHeader(Mailer::$type2header[$type]) . ' -> ' .$merged);
							$mailObject->addAddress(trim($merged,'"'),'',$type);
                            $preferencePreset = $GLOBALS['egw_info']['user']['preferences']['mail'][$GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID'] . '_predefined_compose_addresses'][$type];
                            if (($preferencePreset)) {
                                $mailObject->addAddress($preferencePreset, '', $type);
                            }


						}
						$mailObject->forceBccHeader();

						// No "to" address resolved from the placeholders. For addressbook's own merge
						// $val IS a contacts id, so a blank "to" template field has always resolved to
						// that contact directly. For every other app $val is that app's own entity id,
						// not a contacts id - reading it as one would silently draft/send to an
						// unrelated, coincidentally-numbered contact, so leave "to" empty instead of
						// guessing.
						if (count($mailObject->getAddresses('to',true)) == 0 &&
							($bo_merge instanceof Contacts\Merge) &&
							(is_numeric($val) || $GLOBALS['egw']->accounts->name2id($val)))
						{
							$contact = $bo_merge->contacts->read($val);
							//error_log(__METHOD__.' ('.__LINE__.') '.array2string($contact));
							$email = ($contact['email'] ? $contact['email'] : $contact['email_home']);
							$nfn = ($contact['n_fn'] ? $contact['n_fn'] : $contact['n_given'].' '.$contact['n_family']);
							if($email)
							{
								$mailObject->addAddress(Horde_Idna::encode($email), $nfn);
							}
						}
						if (strpos($Subject, '{{') !== false)
						{
							$mailObject->addHeader('Subject', $bo_merge->merge_string($Subject, $val, $e, 'text/plain', array(), self::$displayCharset));
						}
						//error_log(__METHOD__.' ('.__LINE__.') '.' ContentType:'.$mailObject->BodyContentType);
						if (!empty($Body)) $text_body->setContents($bo_merge->merge_string($Body, $val, $e, 'text/plain', array(), self::$displayCharset),array('encoding'=>Horde_Mime_Part::DEFAULT_ENCODING));
						//error_log(__METHOD__.' ('.__LINE__.') '.' Result:'.$mailObject->Body.' error:'.array2string($e));
						if (!empty($AltBody)) $html_body->setContents($bo_merge->merge_string($AltBody, $val, $e, 'text/html', array(), self::$displayCharset),array('encoding'=>Horde_Mime_Part::DEFAULT_ENCODING));
						if(!$_folder !== false)
						{
							$_folder = $this->getDraftFolder();
						}
						// add attachments from app-specific merge-class
						foreach($bo_merge->getAttachments($val) as $file)
						{
							$mailObject->addAttachment($file);
						}
					}
					if ($sendOK || $openAsDraft)
					{
						if ($openAsDraft)
						{
							// JMAP-FALLTHROUGH-GUARD (see [[project_jmap_imap_fallthrough_cleanup]]):
							// folderExists() falls through to Horde_Imap_Client_Socket for a JMAP
							// icServer, opening a real raw IMAP connection to what is (for a JMAP/
							// Stalwart account) a JMAP(S)-only endpoint - always fails, so $_folder
							// (already resolved JMAP-natively via getDraftFolder()/getSentFolder(),
							// see _getSpecialUseFolder()'s own guard above) would always be treated
							// as "does not exist" here, silently dropping the merge (found live
							// 2026-09-07 testing ajax_mergeSingle(), mail-compose-jmap-migration.md
							// Step 10's 3rd caller - the first real caller of this branch; ajax_merge()'s
							// multi-recipient path always forces the send branch above instead).
							// isSentFolder()/isDraftFolder() below have the same fallthrough in their
							// own internal folderExists() call, so also skip their existence check
							// (checkexistance=false) - the folder is already known to exist by then.
							$folderKnownToExist = $this->icServer instanceof Mail\Imap\Jmap || $this->folderExists($_folder,true);
							if($folderKnownToExist)
							{
								if($this->isSentFolder($_folder, false))
								{
									$flags = '\\Seen';
								} elseif($this->isDraftFolder($_folder, false)) {
									$flags = '\\Draft';
								} else {
									$flags = '';
								}
								$savefailed = false;
								try
								{
									$messageUid =$this->appendMessage($_folder,
										$mailObject->getRaw(),
										null,
										$flags);
								}
								catch (\Exception\WrongUserinput $e)
								{
									$savefailed = true;
									$alert_msg .= lang("Save of message %1 failed. Could not save message to folder %2 due to: %3",$Subject,$_folder,$e->getMessage());
								}
								// no send, save successful, and message_uid present
								if ($savefailed===false && $messageUid && !isset($sendOK))
								{
									$importID = $messageUid;
									$openComposeWindow = true;
								}
							}
							else if ($_folder !== FALSE)
							{
								$savefailed = true;
								$alert_msg .= lang("Saving of message %1 failed. Destination Folder %2 does not exist.",$Subject,$_folder);
							}
						}
						if ($sendOK)
						{
							$processStats['success'][$val] = 'Send succeeded to '.$nfn.'<'.$email.'>'.($savefailed?' but failed to store to Folder:'.$_folder:'');
						}
						else
						{
							if (!$openComposeWindow) $processStats[$noEmailFound ? 'no_email' : 'failed'][$val] = $errorInfo?$errorInfo:'Send failed to '.$nfn.'<'.$email.'> See error_log for details';
						}
					}
					if (isset($sendOK) && $sendOK===false && !isset($openComposeWindow))
					{
						$processStats[$noEmailFound ? 'no_email' : 'failed'][$val] = $errorInfo?$errorInfo:'Send failed to '.$nfn.'<'.$email.'> See error_log for details';
					}

				}
			}
			unset($mailObject);
		}
		// set the url to open when refreshing
		if ($importfailed == true)
		{
			throw new Exception\WrongUserinput($alert_msg);
		}
		else
		{
			//error_log(__METHOD__.' ('.__LINE__.') '.array2string($processStats));
			return $processStats;
		}
	}

	/**
	 * functions to allow the parsing of message/rfc files
	 * used in felamimail to import mails, or parsev a message from file enrich it with addressdata (merge) and send it right away.
	 */

	/**
	 * Parses a message/rfc mail from file to the mailobject
	 *
	 * @param object $mailer instance of the SMTP Mailer Object
	 * @param string $tmpFileName string that points/leads to the file to be imported
	 * @throws Exception\NotFound if $fle is not found
	 */
	function parseFileIntoMailObject(Mailer $mailer, $tmpFileName)
	{
		switch (parse_url($tmpFileName, PHP_URL_SCHEME))
		{
			case 'vfs':
				break;
			case 'egw-data':
				$message = ($host = parse_url($tmpFileName, PHP_URL_HOST)) ? Link::get_data($host, true) : false;
				break;
			default:
				$tmpFileName = $GLOBALS['egw_info']['server']['temp_dir'].'/'.basename($tmpFileName);
				break;
		}
		if (!isset($message)) $message = fopen($tmpFileName, 'r');

		if (!$message)
		{
			throw new Exception\NotFound("File '$tmpFileName' not found!");
		}
		$this->parseRawMessageIntoMailObject($mailer, $message);

		fclose($message);
	}

	/**
	 * Check and fix headers of raw message for headers with line width
	 * more than 998 chars per line, as none folding long headers might
	 * break the mail content. RFC 2822 (2.2.3 Long Header fields)
	 * https://www.ietf.org/rfc/rfc2822.txt
	 *
	 * @param string|resource $message
	 * @return string
	 */
	static private function _checkAndfixLongHeaderFields($message)
	{
		$eol = Horde_Mime_Part::RFC_EOL.Horde_Mime_Part::RFC_EOL;
		$needsFix = false;
		if (is_resource($message))
		{
			fseek($message, 0, SEEK_SET);
			$m = '';
			while (!feof($message)) {
				$m .= fread($message, 8192);
			}
			$message = $m;
		}

		if (is_string($message))
		{
			$start = substr($message,0, strpos($message, $eol));
			$body = substr($message, strlen($start));
			$hlength = strpos($start, $eol) ? strpos($start, $eol) : strlen($start);
			$headers = Horde_Mime_Headers::parseHeaders(substr($start, 0,$hlength));
			foreach($headers->toArray() as $header => $value)
			{
				$needsReplacement = false;
				foreach((array)$value as $val)
				{
					if (strlen($val)+ strlen($header) > 900)
					{
						$needsReplacement = $needsFix = true;
					}
				}
				if ($needsReplacement) {
					$headers->removeHeader($header);
					$headers->addHeader($header, $value);
				}
			}
		}
		return $needsFix ? ($headers->toString(array('canonical'=>true)).$body) : $message;
	}

	/**
	 * Parses a message/rfc mail from file to the mailobject
	 *
	 * @param Mailer $mailer instance of SMTP Mailer object
	 * @param string|ressource|Horde_Mime_Part $message string or resource containing the RawMessage / object Mail_mimeDecoded message (part))
	 * @param boolean $force8bitOnPrimaryPart (default false. force transferEncoding and charset to 8bit/utf8 if we have a textpart as primaryPart)
	 * @throws Exception\WrongParameter when the required Horde_Mail_Part not found
	 */
	function parseRawMessageIntoMailObject(Mailer $mailer, $message, $force8bitOnPrimaryPart=false)
	{
		if (is_string($message) || is_resource($message))
		{
			// Check and fix long header fields
			$message = self::_checkAndfixLongHeaderFields($message);

			// Default charset to utf-8, not us-ascii which Horde chooses
			Horde_Mime_Part::$defaultCharset = 'utf-8';

			$structure = Horde_Mime_Part::parseMessage($message);
			//error_log(__METHOD__.__LINE__.'#'.$structure->getPrimaryType().'#');
			if ($force8bitOnPrimaryPart&&$structure->getPrimaryType()=='text')
			{
				$structure->setTransferEncoding('8bit');
				$structure->setCharset('utf-8');
			}
			self::fixBinaryPart($structure);

			$mailer->setBasePart($structure);
			//error_log(__METHOD__.__LINE__.':'.array2string($structure));

			// unfortunately parseMessage does NOT return parsed headers (we assume header is shorter then 8k)
			// *** increase the header size limit to 32k to make sure most of the mails even with huge headers are
			// covered. TODO: Not sure if we even need to cut of the header parts and not just passing the whole
			// message to be parsed in order to get all headers, it needs more invetigation.
			$start = is_string($message) ? substr($message, 0, 32768) :
				(fseek($message, 0, SEEK_SET) == -1 ? '' : fread($message, 32768));

			$length = strpos($start, Horde_Mime_Part::RFC_EOL.Horde_Mime_Part::RFC_EOL);
			if ($length===false) $length = strlen($start);
			$headers = Horde_Mime_Headers::parseHeaders(substr($start, 0,$length));

			foreach($headers->toArray(array('nowrap' => true)) as $header => $value)
			{
				foreach((array)$value as $n => $val)
				{
					$overwrite = !$n;
					switch($header)
					{
						case 'Content-Transfer-Encoding':
							//as we parse the message and this sets the part with a Content-Transfer-Encoding, we
							//should not overwrite it with the header-values of the source-message as the encoding
							//may be altered when retrieving the message e.g. from server
							//error_log(__METHOD__.__LINE__.':'.$header.'->'.$val.'<->'.$mailer->getHeader('Content-Transfer-Encoding'));
							break;
						case 'Bcc':
						case 'bcc':
							//error_log(__METHOD__.__LINE__.':'.$header.'->'.$val);
							$mailer->addBcc($val);
							break;
						default:
							//error_log(__METHOD__.__LINE__.':'.$header.'->'.$val);
							$mailer->addHeader($header, $val, $overwrite);
							//error_log(__METHOD__.__LINE__.':'.'getHeader('.$header.')'.array2string($mailer->getHeader($header)));
					}
				}
			}
		}
		elseif (is_a($message, 'Horde_Mime_Part'))
		{
			$mailer->setBasePart($message);
		}
		else
		{
			if (($type = gettype($message)) == 'object') $type = get_class ($message);
			throw new Exception\WrongParameter('Wrong parameter type for message: '.$type);
		}
	}

	/**
	 * Parse an address-list
	 *
	 * Replaces imap_rfc822_parse_adrlist, which fails for utf-8, if not our replacement in common_functions is used!
	 *
	 * @param string $addresses
	 * @param string $default_domain
	 * @return Horde_Mail_Rfc822_List iteratable Horde_Mail_Rfc822_Address objects with attributes mailbox, host, personal and valid
	 */
	public static function parseAddressList($addresses, $default_domain=null)
	{
		return Mail\AddressList::parseAddressList($addresses, $default_domain);
	}

	/**
	 * Send a read notification
	 *
	 * @param string $uid
	 * @param string $_folder
	 * @return boolean
	 */
	function sendMDN($uid,$_folder)
	{
		$acc = Mail\Account::read($this->profileID);
		$identity = Mail\Account::read_identity($acc['ident_id'], true, null, $acc);
		if (self::$debug) error_log(__METHOD__.__LINE__.array2string($identity));
		$headers = $this->getMessageHeader($uid, '', 'object', true, $_folder);

		// check we have an email to send the mdn to (otherwise Horde_Mime_Mdn throws a RuntimeException)
		if (empty($mdn_to = $headers[strtoupper('Disposition-Notification-To')]) || strpos($mdn_to, '@') === false)
		{
			return false;
		}

		// Override Horde's translation with our own
		Horde_Translation::setHandler('Horde_Mime', new Horde_Translation_Handler_Gettext('Horde_Mime', EGW_SERVER_ROOT.'/api/lang/locale'));
		Preferences::setlocale();

		$mdn = new Horde_Mime_Mdn($headers);
		$mdn->generate(true, true, 'displayed', php_uname('n'), $acc->smtpTransport(), array(
			'charset' => 'utf-8',
			'from_addr' => self::generateIdentityString($identity),
		));

		return true;
	}

	/**
	 * Resolve certificate and encrypted message from smime attachment
	 *
	 * @param Horde_Mime_Part $_mime_part
	 * @param array $_params
	 *		params = array (
	 *			mimeType			=> (string) // message mime type
	 *			uid					=> (string) // message uid
	 *			mailbox				=> (string) // the mailbox where message is stored
	 *			passphrase			=> (string) // smime private key passphrase
	 *		)
	 *
	 * @return Horde_Mime_Part returns a resolved mime part
	 * @throws PassphraseMissing if private key passphrase is not provided
	 * @throws Horde_Crypt_Exception if decryption fails
	 */
	function resolveSmimeMessage(Horde_Mime_Part $_mime_part, $_params)
	{
		// default params
		$params = array_merge(array(
 			'passphrase'	=> ''
		), $_params);

		$metadata = array (
			 'mimeType' => $params['mimeType']?$params['mimeType']:$_mime_part->getType()
		);
		$this->smime = new Mail\Smime;
		$message = $this->getMessageRawBody($params['uid'], null, $params['mailbox']);
		if (!Mail\Smime::isSmimeSignatureOnly(Mail\Smime::getSmimeType($_mime_part)))
		{
			try{
				$message = $this->_decryptSmimeBody($message, $params['passphrase'] !='' ?
						$params['passphrase'] : Cache::getSession('mail', 'smime_passphrase'));
			}
			catch(\Horde_Crypt_Exception $e)
			{
				throw new Mail\Smime\PassphraseMissing(lang('Could not decrypt '.
						'S/MIME data. This message may not be encrypted by your '.
						'public key and not being able to find corresponding private key.'));
			}
			$metadata['encrypted'] = true;
		}

		try {
			$cert = $this->smime->verifySignature($message);
		} catch (\Exception $ex) {
			// passphrase is required to decrypt the message
			if (isset($message['password_required']))
			{
				throw new Mail\Smime\PassphraseMissing($message['msg']);
			}
			// verifivation failure either message has been tempered,
			// signature is not valid or message has not ben signed
			// but encrypted only.
			else
			{
				$metadata['verify'] = false;
				$metadata['signed'] = true;
				$metadata['msg'] = $ex->getMessage();
			}
		}

		if ($cert) // signed message, it might be encrypted too
		{
			$envelope = $this->getMessageEnvelope($params['uid'], '', false, $params['mailbox']);
			$from = Mail\AddressList::stripRFC822Addresses($envelope['FROM']);
			$message_parts = $this->smime->extractSignedContents($message);
			$cert_email = strtolower($cert->email);
			//$f = $message_parts->_headers->getHeader('from');
			$metadata = array_merge ($metadata, array (
				'verify'		=> $cert->verify,
				'cert'			=> $cert->cert,
				'certDetails'	=> $this->smime->parseCert($cert->cert),
				'msg'			=> $cert->msg,
				'certHtml'		=> $this->smime->certToHTML($cert->cert),
				'email'			=> $cert_email,
				'signed'		=> true
			));
			// check for email address if both signer email address and
			// email address of sender are the same. It also takes  subjectAltName emails into account.
			if (is_array($from) && strcasecmp($from[0], $cert_email) != 0
					&& stripos($metadata['certDetails']['extensions']['subjectAltName'],$from[0]) === false)
			{
				$metadata['unknownemail'] = true;
				$metadata['msg'] .= ' '.lang('Email address of signer is different from the email address of sender!');
			}

			$AB_bo   = new \addressbook_bo();
			$certkey = $AB_bo->get_smime_keys($cert_email);
			if (!is_array($certkey) || strcasecmp(trim($certkey[$cert_email]), trim($cert->cert)) != 0) $metadata['addtocontact'] = true;
		}
		else // only encrypted message
		{
			$message_parts = Horde_Mime_Part::parseMessage($message, array('forcemime' => true));
		}
		$message_parts->setMetadata('X-EGroupware-Smime', $metadata);
		return $message_parts;
	}

	/**
	 * decrypt given smime encrypted message
	 *
	 * @param string $_message
	 * @param string $_passphrase
	 * @return array|string return
	 * @throws Horde_Crypt_Exception
	 */
	private function _decryptSmimeBody ($_message, $_passphrase = '')
	{
		$AB_bo   = new \addressbook_bo();
		$acc_smime = Mail\Smime::get_acc_smime($this->profileID, $_passphrase);
		$certkey = $AB_bo->get_smime_keys($acc_smime['acc_smime_username']);
		if (!$this->smime->verifyPassphrase($acc_smime['pkey'], $_passphrase))
		{
			return array (
				'password_required' => true,
				'msg' => 'Authentication failure!'
			);
		}

		return Mail\Smime::decryptWithCandidates($this->smime, $_message, array_merge([
			$certkey[strtolower($acc_smime['acc_smime_username'])] ?? '',
			$acc_smime['cert'] ?? '',
		], $acc_smime['extracerts'] ?? []), $acc_smime['pkey'], $_passphrase);
	}
}
