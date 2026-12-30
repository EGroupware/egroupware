<?php
/**
 * EGroupware - Mail - interface class
 *
 * @link http://www.egroupware.org
 * @package mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Mail;

use EGroupware\Api;
use EGroupware\Api\Link;
use EGroupware\Api\Framework;
use EGroupware\Api\Egw;
use EGroupware\Api\Vfs;
use EGroupware\Api\Etemplate;
use EGroupware\Api\Etemplate\KeyManager;
use EGroupware\Api\Etemplate\Widget\Tree;
use EGroupware\Api\Etemplate\Widget\Nextmatch;
use EGroupware\Api\Mail;
use EGroupware\Api\Mail\AddressList;
use EGroupware\Api\Mail\BodyDecoding;
use EGroupware\Api\Mail\CustomLabels;
use EGroupware\Api\Mail\FolderHelpers;
use EGroupware\Api\Mail\Imap\Jmap as ImapJmap;
use EGroupware\Api\Mail\Jmap\Imap as JmapImap;
use EGroupware\Mail\Ui\AttachmentHandler;
use EGroupware\Mail\Ui\AttachmentJmap;
use EGroupware\Mail\Ui\BodyHandler;
use EGroupware\Mail\Ui\FolderHandler;
use EGroupware\Mail\Ui\ImportHandler;
use EGroupware\Mail\Ui\MessageActionHandler;
use EGroupware\Mail\Ui\MessageDisplayHandler;
use EGroupware\Mail\Ui\ProfileHandler;
use EGroupware\Mail\Ui\SmimeHandler;
use EGroupware\Mail\Ui\Tree as MailTree;

/**
 * Mail User Interface
 *
 * As we do NOT want to connect to previous imap server, when a profile change is triggered
 * by user ajax_changeProfile is not a static method and instanciates its own
 * Ui object.
 *
 * If they detect a profile change is to be triggered they call:
 *		$mail_ui = new Ui(false);	// not call constructor / connect to imap server
 *		$mail_ui->changeProfile($_profileID);
 * If no profile change is needed they just call:
 *		$mail_ui = new Ui();
 * Afterwards they use $mail_ui instead of $this.
 */
class Ui
{
	/**
	 * Methods callable via menuaction
	 *
	 * @var array
	 */
	var $public_functions = array
	(
		'index' => True,
		'displayHeader'	=> True,
		'displayMessage'	=> True,
		'displayImage'		=> True,
		'getAttachment'		=> True,
		'download_zip'		=> True,
		'saveMessage'	=> True,
		'vfsSaveMessages' => True,
		'loadEmailBody'	=> True,
		'importMessage'	=> True,
		'importMessageFromVFS2DraftAndDisplay'=>True,
		'subscription'	=> True,
		'folderManagement' => true,
	);

	/**
	 * current icServerID
	 *
	 * @var int
	 */
	static $icServerID;

	/**
	 * delimiter - used to separate profileID from foldertreestructure, and separate keyinformation in rowids
	 *
	 * @var string
	 */
	static $delimiter = '::';

	/**
	 * nextMatch name for index
	 *
	 * @var string
	 */
	static $nm_index = 'nm';

	/**
	 * instance of Mail
	 *
	 * @var Mail
	 */
	var $mail_bo;

	/**
	 * definition of available / supported search types
	 *
	 * @var array
	 */
	var $searchTypes = array(
		''		=> 'quicksearch',	// lang('quicksearch')
		'quickwithcc'=> 'quicksearch (with cc)',	// lang('quicksearch (with cc)')
		'subject'	=> 'subject',		// lang('subject')
		'body'		=> 'message body',	// lang('message body')
		'from'		=> 'from',			// lang('from')
		'to'		=> 'to',			// lang('to')
		'cc'		=> 'cc',			// lang('cc')
		'bcc'       => 'bcc',           // lang('Bcc')
		'text'		=> 'whole message',	// lang('whole message')
		'larger'		=> 'greater than',	// lang('greater than')
		'smaller'		=> 'less than',	// lang('less than')
		'bydate' 	=> 'Selected date range (with quicksearch)',// lang('Selected date range (with quicksearch)')
		// only offered when supportsAllFoldersSearch() is true - real JMAP (Stalwart) accounts
		// only, see that method's own docblock and doc/ai/projects/mail-cross-folder-search.md;
		// removed from $this->searchTypes before it reaches the client otherwise
		'all'		=> 'all folders',	// lang('all folders')
	);

	/**
	 * definition of available / supported status types
	 *
	 * @var array
	 */
	var $statusTypes = array(
		''		=> 'any status',// lang('any status')
		//flagged is deliberately not here: it lives in the app-header flag filter
		// (flagFilterOptions()), together with the colored custom flags sharing its keyword
		// 'flagged'
		'unseen'	=> 'unread',	// lang('unread')
		'answered'	=> 'replied',	// lang('replied')
		'seen'		=> 'read',		// lang('read')
		'deleted'	=> 'deleted',	// lang('deleted')
	);

	/**
	 * Custom labels as searchable status options
	 *
	 * @return array<string,string>
	 */
	private static function customLabelStatusTypes(): array
	{
		$statusTypes = array();
		foreach (CustomLabels::getCustomLabels() as $id => $customLabel)
		{
			$statusTypes[$id] = $customLabel['name'];
		}
		return $statusTypes;
	}

	/**
	 * The colored custom flags, beyond plain "flagged", as id => caption + color
	 *
	 * Single source for both the flagging actions that SET one of them (get_actions()) and the
	 * app-header filter that filters the list FOR one of them (flagFilterOptions()) - the two
	 * deliberately offer the same set of flags.
	 */
	const CUSTOM_FLAGS = array(
		'customFlag1' => array('caption' => 'red',    'color' => 'var(--sl-color-red-600, #ff0000)'),
		'customFlag2' => array('caption' => 'orange', 'color' => 'var(--sl-color-orange-600, #ff8000)'),
		'customFlag3' => array('caption' => 'green',  'color' => 'var(--sl-color-green-600, #008000)'),
		'customFlag4' => array('caption' => 'blue',   'color' => 'var(--sl-color-blue-600, #0000ff)'),
		'customFlag5' => array('caption' => 'purple', 'color' => 'var(--sl-color-violet-600, #8000ff)'),
	);

	/**
	 * Can the active account store arbitrary keywords, ie. the labels and the colored custom flags?
	 *
	 * JMAP natively supports arbitrary keywords/flags (unlike classic IMAP, which needs a specific
	 * extension) - true for a JMAP account without asking, both because it's correct and to avoid
	 * hasCapability()'s examineMailbox() call, which for a JMAP account falls through to a raw IMAP
	 * socket attempt against a JMAP(S) endpoint and hangs for the full connect timeout (found live
	 * 2026-08-24).
	 *
	 * Deliberately not remembered in a property: changeProfile() swaps $this->mail_bo mid-request,
	 * so a cached answer could be the previous account's. Repeated calls are cheap anyway - the
	 * classic-IMAP branch answers from Mail\Imap::$supports_keywords, probed once per account and
	 * then kept in the session.
	 *
	 * @return bool
	 */
	private function supportsKeywords(): bool
	{
		return $this->mail_bo->icServer instanceof ImapJmap ||
			$this->mail_bo->icServer->hasCapability('SUPPORTS_KEYWORDS');
	}

	/**
	 * Can the active account search across every folder at once (the "all folders" search-type)?
	 *
	 * Real JMAP (Stalwart) only - live-verified 2026-09-09 (ralf, via the browser console against
	 * acc_id=1/accountId "b"): a plain `Email/query` with NO `inMailbox` condition genuinely
	 * searches every mailbox server-side, fast, no client-side per-folder looping needed. The local
	 * plain-IMAP JmapShim has no equivalent - IMAP's own SEARCH command is single-mailbox only, and
	 * the one extension that could change that (RFC 7377 MULTISEARCH) is neither advertised by the
	 * Dovecot test account checked live nor actually implemented in this codebase's vendored Horde
	 * IMAP client library (its own doc lists it aspirationally, copied from upstream, never wired
	 * up) - so this deliberately does NOT attempt a "loop over every folder" fallback for a
	 * shim-backed account, matching ralf's own call: "if not supported by the mail-server, we
	 * should not offer it, the performance is most likely horrible". See
	 * doc/ai/projects/mail-cross-folder-search.md.
	 *
	 * @return bool
	 */
	private function supportsAllFoldersSearch(): bool
	{
		return $this->mail_bo->icServer instanceof ImapJmap;
	}

	/**
	 * Options of the app-header flag filter
	 *
	 * The same flags the toolbar's flagging dropdown sets, but here to filter the list for them.
	 *
	 * Labels stay untranslated, like the flagging actions' captions: et2-dropdown-button runs
	 * every option label through egw.lang() itself.
	 *
	 * @return array[] select-options with icon and iconColor, as et2-dropdown-button renders them
	 */
	private function flagFilterOptions(): array
	{
		$options = array(
			array('value' => '', 'label' => 'No filter', 'icon' => 'flag'),
			array('value' => 'flagged', 'label' => 'flagged', 'icon' => 'unread_flagged_small'),
		);
		if ($this->supportsKeywords())
		{
			foreach (self::CUSTOM_FLAGS as $id => $customFlag)
			{
				$options[] = array(
					'value' => $id,
					'label' => $customFlag['caption'],
					'icon' => 'unread_flagged_small',
					'iconColor' => $customFlag['color'],
				);
			}
		}
		return $options;
	}

	/**All mime types in mail-attachments
	 * that only want to be handled with server-side links if
	 * mail registers a mime-handler for them
	 * e.g. do not try to link to records for image attachments, even if records registered a mime-handler for them
	 * @var string
	 */
	static string $mimeTypesHandledOnlyByMail = '/image/i';

	/**
	 * Constructor
	 *
	 * @param boolean $run_constructor =true false: no not run constructor and therefore do NOT connect to imap server
	 */
	function __construct($run_constructor=true)
	{
		$this->mail_tree = new MailTree($this);
		if (!$run_constructor) return;

		if (Mail::$debugTimes) $starttime = microtime (true);
		// no autohide of the sidebox, as we use it for folderlist now.
		unset($GLOBALS['egw_info']['user']['preferences']['common']['auto_hide_sidebox']);

		if (isset($GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID']) && !empty($GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID']))
		{
			self::$icServerID = (int)$GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID'];
		}
		if ($_GET["resetConnection"])
		{
			unset($_GET["resetConnection"]);
			if (Mail::$debug) error_log(__METHOD__.__LINE__.' Connection Reset triggered: for Profile with ID:'.self::$icServerID);
			Mail::unsetCachedObjects(self::$icServerID);
		}

		try {
			$this->mail_bo = Mail::getInstance(true,self::$icServerID, true, false, true);
			if (Mail::$debug) error_log(__METHOD__.__LINE__.' Fetched IC Server:'.self::$icServerID.'/'.$this->mail_bo->profileID.':'.function_backtrace());
			//error_log(__METHOD__.__LINE__.array2string($this->mail_bo->icServer));

			// RegEx to minimize extra openConnection
			$needle = '/^(?!mail)/';
			if (!preg_match($needle,$_GET['menuaction']) && !Api\Json\Request::isJSONRequest())
			{
				//error_log(__METHOD__.__LINE__.' Fetched IC Server openConnection:'.self::$icServerID.'/'.$this->mail_bo->profileID.':'.function_backtrace());
				//openConnection gathers SpecialUseFolderInformation and Delimiter Info
				$this->mail_bo->openConnection(self::$icServerID);
			}
		}
		catch (\Exception $e)
		{
			// we need this to handle failed JSONRequests
			if (Api\Json\Request::isJSONRequest() && $_GET['menuaction'] != 'mail.EGroupware\\Mail\\Ui.index')
			{
				$response = Api\Json\Response::get();
				$response->call('egw.message',$e->getMessage(),'error');
			}
			// redirect to mail wizard to handle it (redirect works for ajax too), unless index is called. we want the sidebox
			if ($_GET['menuaction'] != 'mail.EGroupware\\Mail\\Ui.index') self::callWizard($e->getMessage(),true,'error',false);
		}
		if (Mail::$debugTimes) Mail::logRunTimes($starttime,null,'',__METHOD__.__LINE__);
	}

	private ?SmimeHandler $_smimeHandler = null;

	/**
	 * S/MIME certificate/key ajax-handler sub-object (gets automatically instantiated, if used)
	 */
	private function smimeHandler() : SmimeHandler
	{
		return $this->_smimeHandler ??= new SmimeHandler();
	}

	private ?ImportHandler $_importHandler = null;

	/**
	 * Message-import sub-object (gets automatically instantiated, if used)
	 */
	private function importHandler() : ImportHandler
	{
		return $this->_importHandler ??= new ImportHandler($this);
	}

	private ?MessageActionHandler $_messageActionHandler = null;

	/**
	 * Message-action (save/MDN) sub-object (gets automatically instantiated, if used)
	 */
	private function messageActionHandler() : MessageActionHandler
	{
		return $this->_messageActionHandler ??= new MessageActionHandler($this);
	}

	private ?AttachmentHandler $_attachmentHandler = null;

	/**
	 * Classic (mail_bo-coupled) attachment/body-fetch sub-object (gets automatically instantiated,
	 * if used)
	 *
	 * Package-default visibility (not private): MessageDisplayHandler::get_load_email_data() calls
	 * this cross-class to reach getdisplayableBody(), same reason get_actions() was widened earlier.
	 */
	function attachmentHandler() : AttachmentHandler
	{
		return $this->_attachmentHandler ??= new AttachmentHandler($this);
	}

	private ?MessageDisplayHandler $_messageDisplayHandler = null;

	/**
	 * Message-display (image/attachment/zip download, JMAP-native S/MIME+TNEF, classic body-render)
	 * sub-object (gets automatically instantiated, if used)
	 */
	private function messageDisplayHandler() : MessageDisplayHandler
	{
		return $this->_messageDisplayHandler ??= new MessageDisplayHandler($this);
	}

	private ?FolderHandler $_folderHandler = null;

	/**
	 * Folder ajax-handler sub-object (gets automatically instantiated, if used)
	 *
	 * Package-default visibility (not private): MessageActionHandler::setFolderStatus() reaches
	 * this cross-class, same reason attachmentHandler() was widened.
	 */
	function folderHandler() : FolderHandler
	{
		return $this->_folderHandler ??= new FolderHandler($this);
	}

	/**
	 * callWizard
	 *
	 * @param string $message
	 * @param boolean $exit If true, will call exit() after opening the wizardpopup
	 * @param string $msg_type = 'success' message type
	 */
	static function callWizard($message, $exit=true, $msg_type='success',$reset_sidebox_on_index=true)
	{
		//error_log(__METHOD__."('$message', $exit) ".function_backtrace());
		$linkData=(self::$icServerID ? array(
				'menuaction' => 'mail.mail_wizard.edit',
				'acc_id' => self::$icServerID,
			) : array(
				'menuaction' => 'mail.mail_wizard.add',
			)) + array(
				'msg' => $message,
				'msg_type' => $msg_type
			);

		// if we already called the wizard, ignore further calls for 5min = 300s
		if (!Api\Cache::getSession(__CLASS__, $id='call-wizzard-'.self::$icServerID))
		{
			Api\Cache::setSession(__CLASS__, $id, self::$icServerID, 300);
		}
		// ignore further calls / one popup is enough
		elseif($exit)
		{
			exit;
		}
		else
		{
			return;
		}

		if (Api\Json\Response::isJSONResponse())
		{
			$response = Api\Json\Response::get();
			$windowName = "editMailAccount".self::$icServerID;
			$response->call("egw.open_link", Egw::link('/index.php', $linkData), $windowName, "600x480",null,true);
			Framework::message($message, 'error');
			if ($_GET['menuaction'] == 'mail.EGroupware\\Mail\\Ui.index' && $reset_sidebox_on_index)
			{
				$response->call('framework.setSidebox','mail',array(),'md5');
			}
			if ($exit)
			{
				exit();
			}
		}
		else	// regular GET request eg. in idots template
		{
			$windowName = "editMailAccount".self::$icServerID;
			Framework::popup(Framework::link('/index.php',$linkData),$windowName);
			$GLOBALS['egw']->framework->render($message,'',true);
			if ($exit)
			{
				exit();
			}
		}
	}

	/**
	 * changeProfile
	 *
	 * @param int $_icServerID
	 * @param boolean $unsetCache
	 *
	 * @throws Api\Exception
	 */
	function changeProfile($_icServerID,$unsetCache=false)
	{
		if (Mail::$debugTimes) $starttime = microtime (true);
		if (self::$icServerID != $_icServerID)
		{
			self::$icServerID = $_icServerID;
		}
		if (Mail::$debug) error_log(__METHOD__.__LINE__.'->'.self::$icServerID.'<->'.$_icServerID);

		if ($unsetCache) Mail::unsetCachedObjects(self::$icServerID);
		$this->mail_bo = Mail::getInstance(false,self::$icServerID,true, false, true);
		if (Mail::$debug) error_log(__METHOD__.__LINE__.' Fetched IC Server:'.self::$icServerID.'/'.$this->mail_bo->profileID.':'.function_backtrace());
		// no icServer Object: something failed big time
		if (!isset($this->mail_bo) || !isset($this->mail_bo->icServer) || $this->mail_bo->icServer->ImapServerId<>$_icServerID)
		{
			self::$icServerID = $_icServerID;
			throw new Api\Exception('Profile change failed!');
		}

		// save session varchar
		$oldicServerID = Api\Cache::getSession('mail','activeProfileID');
		if ($oldicServerID != self::$icServerID)
		{
			$this->mail_bo->openConnection(self::$icServerID);
		}
		if (true) Api\Cache::setSession('mail', 'activeProfileID', self::$icServerID);
		if (!Mail::storeActiveProfileIDToPref($this->mail_bo->icServer, self::$icServerID, true ))
		{
			throw new Api\Exception(__METHOD__." failed to change Profile to $_icServerID");
		}

		if (Mail::$debugTimes) Mail::logRunTimes($starttime,null,'',__METHOD__.__LINE__);
	}

	/**
	 * Subscription popup window
	 *
	 * @param ?array $content
	 * @param type $msg
	 */
	function subscription(?array $content=null, $msg=null)
	{
		$stmpl = new Etemplate('mail.subscribe');

		if(is_array($content))
		{
			$profileId = $content['profileId'];
		}
		elseif (!($profileId = (int)$_GET['acc_id']))
		{
			Framework::window_close('Missing acc_id!');
		}
		// Tree population is handled entirely client-side via JMAP (MailApp.subscriptionLoad(),
		// mail/js/app.ts) - no server-rendered seed needed, and no classic fallback either (dropped
		// 2026-09-08, matching every other JMAP surface in this app): "JMAP unreachable" means the
		// account's mail-server connection itself is down, which a classic IMAP attempt on the same
		// connection can never succeed at either - see EGroupware\Mail\Ui\Tree's own docblock.
		// subscriptionLoad() shows an error leaf in the (empty) tree on failure instead.

		//Get all subscribed folders
		// as getting all subscribed folders is very fast operation
		// we can use it to get a comparison base for folders which
		// got subscribed or unsubscribed by the user
		// default to empty, not undefined/null, so a thrown exception below degrades to "no
		// subscribed folders known" instead of crashing array_map() right after (found live,
		// ticket #126691 follow-up: listSubscribedMailboxes() threw for a Stalwart/JMAP account
		// and this left $subscribed unset entirely)
		$subscribed = [];
		try {
			$subscribed = array_keys($this->mail_bo->icServer->listSubscribedMailboxes('',0,true) ?: []);
		} catch (\Exception $ex) {
			Framework::message($ex->getMessage());
		}

		if (!is_array($content))
		{
			$content['foldertree'] = array_map(static function($folder) use ($profileId)
			{
				return $profileId.self::$delimiter.$folder;
			}, $subscribed);
		}
		else
		{
			$button = @key($content['button']);
			unset($content[$button]);
			switch ($button)
			{
				case 'save':
				case 'apply':
				{
					// do not let user (un)subscribe namespace roots eg. "other", "user" or "INBOX", same for tree-root/account itself
					$namespace_roots = array($profileId);
					foreach($this->mail_bo->_getNameSpaces() as $namespace)
					{
						$namespace_roots[] = $profileId . self::$delimiter . str_replace($namespace['delimiter'], '', $namespace['prefix']);
					}
					$to_unsubscribe = array_diff($subscribed, $subs=array_map(static function($id)
					{
						return explode(self::$delimiter, $id)[1];
					}, $content['foldertree']));
					$to_subscribe = array_diff($subs, $subscribed);
					// set foldertree options to basic node in order to avoid initial autoloading
					// from client side, as no options would trigger that.
					//$sel_options['foldertree'] = array('id' => '0', 'item'=> array());
					foreach(array_merge($to_subscribe, $to_unsubscribe) as $mailbox)
					{
						if (in_array($profileId.self::$delimiter.$mailbox, $namespace_roots, true))
						{
							continue;
						}
						$subscribe = in_array($mailbox, $to_subscribe);
						try {
							$this->mail_bo->icServer->subscribeMailbox($mailbox, $subscribe);
						}
						catch (\Exception $ex)
						{
							$msg_type = 'error';
							if ($subscribe)
							{
								$msg .= lang('Failed to subscribe folder %1!', $mailbox).' '.$ex->getMessage();
							}
							else
							{
								$msg .= lang('Failed to unsubscribe folder %1!', $mailbox).' '.$ex->getMessage();
							}
						}
					}
					if (!isset($msg))
					{
						$msg_type = 'success';
						if ($to_subscribe || $to_unsubscribe)
						{
							$msg = lang('Subscription successfully saved.');
						}
						else
						{
							$msg = lang('Nothing to change.');
						}
					}
					// same "account changed, please refresh" signal admin_mail/mail_wizard/
					// folderSubscription() already send (mail/js/app.ts's observer()
					// 'mail-account' case) - reloads this account's tree node via its own
					// JMAP-first autoloading callback, no need for a server-computed subtree;
					// also carries the success/error message to the opener and popup itself
					Framework::refresh_opener($msg, 'mail', $profileId, 'mail-account', null, null, null, $msg_type);
					if ($button == 'apply')
					{
						Framework::message($msg, $msg_type);
						break;
					}
				}
				case 'cancel':
				{
					Framework::window_close();
				}
			}
		}

		$preserv['profileId'] = $profileId;

		$readonlys = array();

		$stmpl->exec('mail.EGroupware\\Mail\\Ui.subscription', $content,$sel_options,$readonlys,$preserv,2);
	}

	const DEFAULT_IMAGE_PROXY = 'https://';
	const EGROUPWARE_IMAGE_PROXY = 'https://proxy.egroupware.org/7d510d4f7966f97ab56580425ddb4811e707c018/';
	const IMAGE_PROXY_CONFIG = 'http_image_proxy';

	/**
	 * Get image proxy / http:// replacement for image urls
	 *
	 * @return string
	 */
	public static function image_proxy()
	{
		$configs = Api\Config::read('mail');
		$image_proxy = $configs[self::IMAGE_PROXY_CONFIG] ?? self::DEFAULT_IMAGE_PROXY;
		if (strpos(self::EGROUPWARE_IMAGE_PROXY, parse_url($image_proxy, PHP_URL_HOST)))
		{
			$image_proxy = self::EGROUPWARE_IMAGE_PROXY;
		}
		return $image_proxy;
	}

	/**
	 * Url of the stylesheet of the client-side rendered message body (MailJmap.wrapDocument())
	 *
	 * With its modification time, so browsers do not keep using an outdated version.
	 *
	 * @return string
	 */
	public static function preview_css()
	{
		$file = '/mail/templates/default/preview.css';
		return Egw::link($file).'?'.filemtime(EGW_SERVER_ROOT.$file);
	}

	/**
	 * Main mail page
	 *
	 * @param ?array $content
	 * @param string $msg
	 */
	function index(?array $content=null, $msg=null)
	{
		//error_log(__METHOD__.__LINE__.array2string($content));
		try	{
				if (!isset($this->mail_bo)) throw new Api\Exception\WrongUserinput(lang('Initialization of mail failed. Please use the Wizard to cope with the problem.'));
				//error_log(__METHOD__.__LINE__.function_backtrace());
				if (Mail::$debugTimes) $starttime = microtime (true);
				$this->mail_bo->restoreSessionData();
				$sessionFolder = $GLOBALS['egw_info']['user']['preferences']['mail'][$this->mail_bo->profileID.'_LastFolder'] ?? null;
				// folderExists()/reopen() ultimately call Horde_Imap_Client_Socket methods
				// (mailboxExist()/openMailbox()) that neither Imap\Jmap nor Imap\Stalwart override -
				// for a JMAP account these fall through to a REAL raw IMAP socket attempt against
				// acc_imap_host:acc_imap_port, which for Stalwart is a JMAP(S) endpoint, not an IMAP
				// server, hanging for the full default socket timeout (~60s, found live 2026-08-24).
				// Folders/rows are already fully client-side JMAP for these accounts (see this
				// method's own "no get_rows callback" comment below) - there is nothing here for a
				// JMAP account to gain from a live server-side re-open, so it's simply skipped.
				if ($sessionFolder && !($this->mail_bo->icServer instanceof ImapJmap) &&
					$this->mail_bo->folderExists($sessionFolder))
				{
					$this->mail_bo->reopen($sessionFolder); // needed to fetch full set of capabilities
				}
				elseif (!$sessionFolder)
				{
					$sessionFolder = 'INBOX';
				}
				$this->mail_bo->sessionData['mailbox'] = $sessionFolder;
				//error_log(__METHOD__.__LINE__.' SessionFolder:'.$sessionFolder.' isToSchema:'.$toSchema);
				if (!is_array($content))
				{
					$content = array(
						self::$nm_index => Api\Cache::getSession('mail', 'index'),
					);
					if (!is_array($content[self::$nm_index]))
					{
						// These only set on first load
						$content[self::$nm_index] = array(
							'filter'         => '',	// filter is used to choose the mailbox
							'lettersearch'   => false,	// I  show a lettersearch
							'searchletter'   =>	false,	// I0 active letter of the lettersearch or false for [all]
							'start'          =>	0,		// IO position in list
							'order'          =>	'date',	// IO name of the column to sort after (optional for the sortheaders)
							'sort'           =>	'DESC',	// IO direction of the sort: 'ASC' or 'DESC'
							'no_columnselection' => false,
							// "threaded" is doc/ai/projects/mail-threaded-view.md's Phase 1 UI toggle -
							// not seeded via the filter/filter2/cat_id/search allowlist Et2Nextmatch
							// auto-applies (see Et2Nextmatch.ts's FILTER_VALUE_SETTINGS), so it needs to
							// be listed here like selectedFolder already is
							'extra_attributes' => ['selectedFolder', 'threaded'],   // I non-standard attributes send via ajax_get_rows
							// the app-header flag filter (flagFilterOptions()), ANDed with 'filter' above.
							// Seeded even when empty, so egw_app::nmFilterChange() has a key to reflect
							// back into the header widget - that is what gives it its initial icon.
							'col_filter'     => ['flagFilter' => ''],
						);
					}
//					if (Api\Header\UserAgent::mobile())
//					{
//						$content[self::$nm_index]['header_row'] = 'mail.index.header_right';
//					}
				}

				// These must always be set, even if $content is an array
				$content[self::$nm_index]['cat_is_select'] = true;    // Category select is just a normal selectbox
				$content[self::$nm_index]['cat_id_aria_label'] = lang('Type of search');
				$content[self::$nm_index]['filter_aria_label'] = lang('Status');
				$content[self::$nm_index]['filter2_aria_label'] = lang('Details');
				$content[self::$nm_index]['no_filter2'] = false;       // Disable second filter
				$content[self::$nm_index]['actions'] = self::get_actions();
				$content['customLabels'] = CustomLabels::getCustomLabels();
				$content[self::$nm_index]['row_id'] = 'row_id';	     // is a concatenation of trim($GLOBALS['egw_info']['user']['account_id']):profileID:base64_encode(FOLDERNAME):uid
				$content[self::$nm_index]['placeholder_actions'] = array('composeasnew');
				// no 'get_rows' callback: rows are fetched client-side via direct JMAP access
				// (mail/js/jmap.ts's MailJmap, see egw.dataRegisterFetch('mail', ...) in this
				// app's constructor) for every account (Stalwart real-JMAP, or plain IMAP via
				// our local shim) - there is no server-side fallback path anymore.
				$content[self::$nm_index]['num_rows'] = 0;      // Do not send any rows with initial request
				$content[self::$nm_index]['default_cols'] = 'avatar,status,attachments,subject,address,date,size';	// I  columns to use if there's no user or default pref (! as first char uses all but the named columns), default all columns
				$content[self::$nm_index]['csv_fields'] = false;
				if ($msg)
				{
					$content['msg'] = $msg;
				}
				else
				{
					unset($msg);
					unset($content['msg']);
				}
				// call getQuotaRoot asynchronously in getRows by initiating a client Server roundtrip
				$quota = false;//$this->mail_bo->getQuotaRoot();
				if($quota !== false && $quota['limit'] != 'NOT SET') {
					$quotainfo = ProfileHandler::quotaDisplay($quota['usage'], $quota['limit']);
					$content[self::$nm_index]['quota'] = $sel_options[self::$nm_index]['quota'] = $quotainfo['text'];
					$content[self::$nm_index]['quotainpercent'] = $sel_options[self::$nm_index]['quotainpercent'] =  (string)$quotainfo['percent'];
					$content[self::$nm_index]['quotaclass'] = $sel_options[self::$nm_index]['quotaclass'] = $quotainfo['class'];
					$content[self::$nm_index]['quotanotsupported'] = $sel_options[self::$nm_index]['quotanotsupported'] = "";
				} else {
					$content[self::$nm_index]['quota'] = $sel_options[self::$nm_index]['quota'] = lang("Quota not provided by server");
					$content[self::$nm_index]['quotaclass'] = $sel_options[self::$nm_index]['quotaclass'] = "mail_DisplayNone";
					$content[self::$nm_index]['quotanotsupported'] = $sel_options[self::$nm_index]['quotanotsupported'] = "mail_DisplayNone";
				}

				//$zstarttime = microtime (true);
				$sel_options[self::$nm_index]['foldertree'] = $this->mail_tree->getInitialIndexTree();
				//$zendtime = microtime(true) - $zstarttime;
				//error_log(__METHOD__.__LINE__. " time used: ".$zendtime);
				$content[self::$nm_index]['selectedFolder'] = $this->mail_bo->profileID.self::$delimiter.(!empty($this->mail_bo->sessionData['mailbox'])?$this->mail_bo->sessionData['mailbox']:'INBOX');
				// since we are connected,(and selected the folder) we can check whether the server
				// stores arbitrary keywords, to eventually add the keyword filters
				if ($this->supportsKeywords())
				{
					$this->statusTypes = array_merge($this->statusTypes,array(
						'keyword1'	=> 'important',//lang('important'),
						'keyword2'	=> 'job',	//lang('job'),
						'keyword3'	=> 'personal',//lang('personal'),
						'keyword4'	=> 'to do',	//lang('to do'),
						'keyword5'	=> 'later',	//lang('later'),
					), self::customLabelStatusTypes());
				}
				else
				{
					$keywords = array_merge(
						array('keyword1','keyword2','keyword3','keyword4','keyword5'),
						array_keys(self::customLabelStatusTypes())
					);
					foreach($keywords as &$k)
					{
						if (array_key_exists($k,$this->statusTypes)) unset($this->statusTypes[$k]);
					}
				}

				if (!isset($content[self::$nm_index]['foldertree'])) $content[self::$nm_index]['foldertree'] = $this->mail_bo->profileID.self::$delimiter.'INBOX';
				if (!isset($content[self::$nm_index]['selectedFolder'])) $content[self::$nm_index]['selectedFolder'] = $this->mail_bo->profileID.self::$delimiter.'INBOX';

				$content[self::$nm_index]['foldertree'] = $content[self::$nm_index]['selectedFolder'];

				if (is_null(Mail::$supportsORinQuery) || !isset(Mail::$supportsORinQuery[$this->mail_bo->profileID]))
				{
					Mail::$supportsORinQuery = Api\Cache::getCache(Api\Cache::INSTANCE, 'email', 'supportsORinQuery'.trim($GLOBALS['egw_info']['user']['account_id']), null, array(), 60*60*10);
					if (!isset(Mail::$supportsORinQuery[$this->mail_bo->profileID])) Mail::$supportsORinQuery[$this->mail_bo->profileID]=true;
				}
				if (!Mail::$supportsORinQuery[$this->mail_bo->profileID])
				{
					unset($this->searchTypes['']);
					unset($this->searchTypes['quickwithcc']);
				}
				if (!$this->supportsAllFoldersSearch())
				{
					unset($this->searchTypes['all']);
				}
				$sel_options['cat_id'] = $this->searchTypes;
				//error_log(__METHOD__.__LINE__.array2string($sel_options['cat_id']));
				//error_log(__METHOD__.__LINE__.array2string($GLOBALS['egw_info']['user']['preferences']['mail']['ActiveSearchType']));
				$content[self::$nm_index]['cat_id'] = $GLOBALS['egw_info']['user']['preferences']['mail']['ActiveSearchType'];
				$sel_options['filter'] = $this->statusTypes;
				// app-header flag filter: an own criterion ANDed with the status filter above
				// (a col_filter, see the initial nm content), not one of its options
				$sel_options['flagFilter'] = $this->flagFilterOptions();
				$sel_options['filter2'] = array(''=>lang('No Sneak Preview in list'),1=>lang('Sneak Preview in list'));
				$content[self::$nm_index]['filter2'] = $GLOBALS['egw_info']['user']['preferences']['mail']['ShowDetails'];
				// doc/ai/projects/mail-threaded-view.md, Phase 1 UI toggle - same mechanism as
				// filter2/ShowDetails above, kept hidden client-side (MailApp.updateThreadingToggle())
				// unless the active profile's JMAP bootstrap reports supportsThreading
				$content[self::$nm_index]['threaded'] = $GLOBALS['egw_info']['user']['preferences']['mail']['ShowThreaded'];

				$etpl = new Etemplate('mail.index');
				//apply infolog_filter_change javascript method (hide/show of date filter form) over onchange filter
				$content[self::$nm_index]['cat_id_onchange'] = "app.mail.searchtypeChange";
				// set the actions on tree
				$etpl->setElementAttribute(self::$nm_index.'[foldertree]','actions', $this->get_tree_actions());

				// sending preview toolbar actions
			$etpl->setElementAttribute('toolbar', 'actions', $this->get_toolbar_actions());

				// We need to send toolbar actions to client-side because view template needs them
				if (Api\Header\UserAgent::mobile()) $sel_options['toolbar'] = $this->get_toolbar_actions();

				//we use the category "filter" option as specifier where we want to search (quick, subject, from, to, etc. ....)
				if (empty($content[self::$nm_index]['cat_id']) || empty($content[self::$nm_index]['search']))
				{
					$content[self::$nm_index]['cat_id'] = $content[self::$nm_index]['cat_id'] ?
						(!Mail::$supportsORinQuery[$this->mail_bo->profileID] &&
							($content[self::$nm_index]['cat_id'] == '' || $content[self::$nm_index]['cat_id'] == 'quickwithcc') ?
								'subject' : $content[self::$nm_index]['cat_id']) :
						(Mail::$supportsORinQuery[$this->mail_bo->profileID] ? '' : 'subject');
				}

				$content['emailTag'] = $GLOBALS['egw_info']['user']['preferences']['mail']['emailTag'] ?? 'onlyname';
				$readonlys = $preserv = array();
				if (Mail::$debugTimes) Mail::logRunTimes($starttime,null,'',__METHOD__.__LINE__);
		}
		catch (\Exception $e)
		{
			// do not exit here. mail-tree should be build. if we exit here, we never get there.
			_egw_log_exception($e);
			if (isset($this->mail_bo))
			{
				if (empty($etpl))
				{
					$sel_options[self::$nm_index]['foldertree'] = $this->mail_tree->getInitialIndexTree();
					$etpl = new Etemplate('mail.index');
				}
				$etpl->setElementAttribute(self::$nm_index.'[foldertree]','actions', $this->get_tree_actions(false));
			}
			else
			{
				// the active profile's own connection failed entirely (eg. the mail server is
				// down) - still render every configured account's root node
				// (MailTree::getAccountsRootNode() only reads account config, no live connection
				// needed) with the broken/active account shown as a connection-error leaf, instead
				// of leaving the client with no content at all: callWizard() below only opens its
				// popup via response.call(), not a user gesture, so it can be silently blocked -
				// the mail app itself (tree + empty row list) must render regardless.
				$tree = MailTree::getAccountsRootNode();
				foreach ($tree[Tree::CHILDREN] as &$accountNode)
				{
					if ((string)$accountNode[Tree::ID] !== (string)self::$icServerID)
					{
						continue;
					}
					$accountNode[Tree::LABEL] = lang('Error').': '.$accountNode[Tree::LABEL];
					$accountNode[Tree::TOOLTIP] = $e->getMessage();
					$accountNode[Tree::AUTOLOAD_CHILDREN] = false;
					$accountNode[Tree::OPEN] = 0;
					$accountNode[Tree::IMAGE_LEAF] = $accountNode[Tree::IMAGE_FOLDER_OPEN] =
						$accountNode[Tree::IMAGE_FOLDER_CLOSED] = MailTree::$leafImages['folderNoSelectClosed'];
				}
				unset($accountNode);
				$sel_options[self::$nm_index]['foldertree'] = $tree;
				$etpl = new Etemplate('mail.index');
				$etpl->setElementAttribute(self::$nm_index.'[foldertree]','actions', $this->get_tree_actions(false));
				// leave $content[self::$nm_index] alone otherwise (no foldertree/selectedFolder/
				// actions) - same as the isset($this->mail_bo) branch above already does; setting
				// selectedFolder here would just have the client immediately retry (and fail) a
				// JMAP fetch for the known-broken account's INBOX, and get_actions() assumes a
				// connected $this->mail_bo throughout (getArchiveFolder(), profileID, ...) anyway
			}
			$readonlys = $preserv = array();
			if (empty($content)) $content=array();

			// still show the wizard link to fix the account, but never exit() - the mail app
			// itself (tree, with an error leaf for the broken account) must render either way
			self::callWizard($e->getMessage().($e->details?', '.$e->details:''), false, 'error',false);
		}
		switch ($this->mail_bo->mailPreferences['previewPane'] ?? '')
		{
			case "1"://preference used to be '1', now 'hide'
			case "hide":
				$etpl->setElementAttribute('splitter', 'template', 'mail.index.nosplitter');
				break;
			case "vertical":
				$etpl->setElementAttribute('mailSplitter', 'orientation', 'v');
				break;
			case "allColumns":
				$etpl->setElementAttribute('mailSplitter', 'orientation', 'v');
				$etpl->setElementAttribute('nm', 'template', 'mail.index.rows.horizontal');
				break;
			case "expand":
			case "fixed":
				$etpl->setElementAttribute('mailSplitter', 'orientation', 'h');
				if (!Api\Header\UserAgent::mobile())
				{
					$etpl->setElementAttribute('nm', 'template', 'mail.index.rows.horizontal');
				}
				break;
			default:
				$etpl->setElementAttribute('mailSplitter', 'orientation', 'v');
		}
		// 'nm' lives inside the separately, lazily client-side-loaded "mail.index.splitter"
		// et2-template inclusion (see mail.index's own "splitter" widget) - that means its
		// beforeSendToClient() never runs as part of ANY server-side render pass, so the
		// Nextmatch widget's own filterTemplate auto-detection (which is what gives every other
		// app's nextmatch its toolbar filter-icon) never fires for mail at all. Compute+set it
		// explicitly instead (found live 2026-09-09, ralf: mail's own filter-icon missing
		// entirely - see Nextmatch::computeFilterTemplate()'s own docblock for the full story).
		// filter/cat_id config (labels/aria-labels/no_filter2/cat_is_select) reused as-is from
		// whatever the classic inline 'filter'/'cat_id' et2-selects already have set on
		// $content[self::$nm_index] above (eg. the 'quick'/'search' preview-mode branch) - stays
		// in sync automatically instead of duplicating those strings/flags here. 'template' is
		// deliberately forced to "mail.index.rows" (bare, no ".vertical"/".horizontal" suffix, not
		// itself a real template id) regardless of whatever's in content - only used to derive the
		// source file (mail/templates/default/index.xet, stripping ".rows" onward same as any
		// real variant name would), while NOT matching either real
		// "mail.index.rows.(vertical|horizontal)" <et2-template> id when echoed back as api/
		// filter-template.php's own "template" GET param. That param, when it DOES match, narrows
		// the sortheader/search extraction to just that one block - fine for infolog (exactly one
		// rows template), but mail.index.rows.vertical's own block only defines 2 of mail's 7
		// sortheaders (the rest live in the separate .horizontal block, only used in some
		// preview-pane layouts) - narrowing to whichever variant happens to be active left the
		// drawer showing only 2 sort options (found live 2026-09-09, ralf: "nearly empty, only
		// showing the searchbox"). Not matching anything falls through to filter-template.php's
		// own default (scan the whole file), picking up both variants' sortheaders - the same full
		// set ralf's own manual/unnarrowed request against this URL already confirmed.
		$etpl->setElementAttribute('nm', 'filterTemplate', Nextmatch::computeFilterTemplate(
			['template' => 'mail.index.rows'] + array_intersect_key($content[self::$nm_index] ?? [], array_flip([
				'no_filter', 'no_filter2', 'no_cat', 'cat_is_select',
				'filter_label', 'filter2_label', 'cat_id_label',
				'filter_aria_label', 'filter2_aria_label', 'cat_id_aria_label',
				'filter_statustext', 'filter2_statustext', 'cat_id_statustext',
			]))
		));
		// send configured image proxy to client-side
		$content['image_proxy'] = self::image_proxy();
		$content['preview_css'] = self::preview_css();
		$content['no_vfs'] = !$GLOBALS['egw_info']['user']['apps']['filemanager'];
		return $etpl->exec('mail.EGroupware\\Mail\\Ui.index',$content,$sel_options,$readonlys,$preserv);
	}

	/**
	 * Get tree actions / context menu for tree
	 *
	 * Changes here, may require to log out, as $content[self::$nm_index] get stored in session!
	 * @param {boolean} $imap_actions set to false if you want to avoid to talk to the imap-server
	 * @return array
	 */
	function get_tree_actions($imap_actions=true)
	{
		// Start at 2 so auto-added copy+paste actions show up as second group
		// Needed because there's no 'select all' action to push things down
		$group=1;
		// Set tree actions
		$tree_actions = array(
			'drop_move_mail' => array(
				'type' => 'drop',
				'acceptedTypes' => 'mail',
				'icon' => 'move',
				'caption' => 'Move to',
				'onExecute' => 'javaScript:app.mail.move'
			),
			'drop_copy_mail' => array(
				'type' => 'drop',
				'acceptedTypes' => 'mail',
				'icon' => 'copy',
				'caption' => 'Copy to',
				'onExecute' => 'javaScript:app.mail.copy'
			),
			'drop_cancel' => array(
				'icon' => 'cancel',
				'caption' => 'Cancel',
				'acceptedTypes' => 'mail',
				'type' => 'drop',
			),
			'drop_move_folder' => array(
				'caption' => 'Move folder',
				'hideOnDisabled' => true,
				'type' => 'drop',
				'acceptedTypes' => 'mailFolder',
				'onExecute' => 'javaScript:app.mail.moveFolder'
			),
			// Tree does support this one
			'add' => array(
				'caption' => 'Add Folder',
				'onExecute' => 'javaScript:app.mail.addFolder',
				'enabled'	=> 'javaScript:app.mail.checkFolderNoSelect',
				'group'		=> $group,
			),
			'edit' => array(
				'caption' => 'Rename Folder',
				'onExecute' => 'javaScript:app.mail.renameFolder',
				'enabled'	=> 'javaScript:app.mail.checkFolderNoSelect',
				'group'		=> $group,
			),
			'move' => array(
				'caption' => 'Move Folder',
				'type' => 'drag',
				'enabled'	=> 'javaScript:app.mail.checkFolderNoSelect',
				'dragType' => array('mailFolder'),
				'group'		=> $group,
			),
			'delete' => array(
				'caption' => 'Delete Folder',
				'enabled'	=> 'javaScript:app.mail.checkFolderNoSelect',
				'onExecute' => 'javaScript:app.mail.deleteFolder',
				'group'		=> $group,
			),
			'readall' => array(
				'group' => $group,
				'caption' => lang('mark all as read'),
				'color' => 'red',
				'icon' => 'kmmsgread',
				'onExecute' => 'javaScript:app.mail.flag',
				'hint' => 'mark all messages in folder as read',
				'toolbarDefault' => false
			),
			'subscribe' => array(
				'caption' => 'Subscribe folder',
				//'icon' => 'configure',
				'enabled'	=> 'javaScript:app.mail.checkFolderNoSelect',
				'onExecute' => 'javaScript:app.mail.editSubscribe',
				'group'		=> $group
			),
			'unsubscribe' => array(
				'caption' => 'Unsubscribe folder',
				'enabled'	=> 'javaScript:app.mail.checkFolderNoSelect',
				'onExecute' => 'javaScript:app.mail.unsubscribeFolder',
				'group'		=> $group,
			),
			'foldermanagement' => array(
				'caption' => 'Folder Management',
				'icon' => 'folder_management',
				'enabled'	=> 'javaScript:app.mail.checkFolderNoSelect',
				'onExecute' => 'javaScript:app.mail.folderManagement',
				'group'		=> $group,
				'hideOnMobile' => true
			),
			'sieve' => array(
				'caption' => 'Mail filter',
				'onExecute' => 'javaScript:app.mail.editSieve',

				'enabled'	=> 'javaScript:app.mail.sieveEnabled',
				'icon' => 'mail/filter',	// funnel
				'hideOnMobile' => true
			),
			'vacation' => array(
				'caption' => 'Vacation notice',
				'icon' => 'mail/navbar',	// mail as in admin
				'onExecute' => 'javaScript:app.mail.editVacation',
				'enabled'	=> 'javaScript:app.mail.sieveEnabled',
			),
			'editAccount' => array(
				'caption' => 'Edit account',
				'icon' => 'configure',
				'onExecute' => 'javaScript:app.mail.editAccount',
			),
			'editAcl'	=> array(
				'caption' => 'Edit folder ACL',
				'icon'	=> 'lock',
				'enabled'	=> 'javaScript:app.mail.aclEnabled',
				'onExecute' => 'javaScript:app.mail.editAcl',
			),
			'predefined-addresses' => array(
				'caption' => 'Set predefined values for compose',
				'onExecute' => 'javaScript:app.mail.setPredefinedAddresses',
				'icon' => 'edit',
			),
			// doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 2: only ever shown on a
			// shared/other-user's own bare owner node ("user/<name>", one level below the "Other
			// users" namespace root) - pins it (mail.pinnedSharedMailboxes preference) so it shows
			// as its own top-level account instead of nested there. Un-pinning is done via the
			// preferences page, not a tree action, so there is no reverse action here.
			'showAsOwnAccount' => array(
				'caption' => 'Show as own account',
				'icon' => 'mail/navbar',
				'enabled' => 'javaScript:app.mail.isBareSharedOwnerNode',
				'hideOnDisabled' => true,
				'onExecute' => 'javaScript:app.mail.showSharedMailboxAsOwnAccount',
			),
		);
		// the preference prefaskformove controls actually if there is a popup on target or not
		// if there are multiple options there is a popup on target, 0 for prefaskformove means
		// that only move is available; 1 stands for move and cancel; 2 (should be the default if
		// not set); so we are assuming this, when not set
		if (isset($this->mail_bo->mailPreferences['prefaskformove']))
		{
			switch ($this->mail_bo->mailPreferences['prefaskformove'])
			{
				case 0:
					unset($tree_actions['drop_copy_mail']);
					unset($tree_actions['drop_cancel']);
					break;
				case 1:
					unset($tree_actions['drop_copy_mail']);
					break;
				default:
					// everything is fine
			}
		}
		//error_log(__METHOD__.__LINE__.' showAllFoldersInFolderPane:'.$this->mail_bo->mailPreferences['showAllFoldersInFolderPane'].'/'.$GLOBALS['egw_info']['user']['preferences']['mail']['showAllFoldersInFolderPane']);
		if ($this->mail_bo->mailPreferences['showAllFoldersInFolderPane'])
		{
			unset($tree_actions['subscribe']);
			unset($tree_actions['unsubscribe']);
		}
		++$group;	// put delete in own group
		switch($GLOBALS['egw_info']['user']['preferences']['mail']['deleteOptions'])
		{
			case 'move_to_trash':
				$tree_actions['empty_trash'] = array(
					'caption' => 'empty trash',
					'icon' => 'dhtmlxtree/MailFolderTrash',
					'onExecute' => 'javaScript:app.mail.emptyTrash',
					'group'	=> $group,
				);
				break;
		}
		$junkFolder = ($imap_actions?$this->mail_bo->getJunkFolder():null);

		//error_log(__METHOD__.__LINE__.$junkFolder);
		if ($junkFolder && !empty($junkFolder))
		{
			$tree_actions['empty_spam'] = array(
				'caption' => 'empty junk',
				'icon' => 'dhtmlxtree/MailFolderJunk',
				'enabled'	=> 'javaScript:app.mail.spamfolderEnabled',
				'onExecute' => 'javaScript:app.mail.emptySpam',
				'group'	=> $group,
			);
		}
		$tree_actions['sieve']['group']	= $tree_actions['vacation']['group'] = ++$group;	// new group for filter
		$tree_actions['editAccount']['group'] = $tree_actions['editAcl']['group']	=
				$tree_actions['predefined-addresses']['group'] = ++$group;


		// enforce global (group-specific) ACL
		if (!\mail_hooks::access('aclmanagement'))
		{
			unset($tree_actions['editAcl']);
		}
		if (!\mail_hooks::access('editfilterrules'))
		{
			unset($tree_actions['sieve']);
		}
		if (!\mail_hooks::access('absentnotice'))
		{
			unset($tree_actions['vacation']);
		}
		if (!\mail_hooks::access('managefolders'))
		{
			unset($tree_actions['add']);
			unset($tree_actions['move']);
			unset($tree_actions['delete']);
			unset($tree_actions['foldermanagement']);
			// manage folders should not affect the ability to subscribe or unsubscribe
			// to existing folders, it should only affect add/rename/move/delete
		}
		// Turn off drag folder on mobile, it can conflict with context menu on Android
		if(Api\Header\UserAgent::mobile())
		{
			unset($tree_actions['move']);
		}
		return $tree_actions;
	}

	/**
	 * Ajax callback to subscribe / unsubscribe a Mailbox of an account
	 *
	 * @param {int} $_acc_id profile Id of selected mailbox
	 * @param {string} $_folderName name of mailbox needs to be subcribe or unsubscribed
	 * @param {boolean} $_status set true for subscribe and false to unsubscribe
	 */
	public function ajax_foldersubscription($_acc_id,$_folderName, $_status)
	{
		$this->folderHandler()->folderSubscription($_acc_id, $_folderName, $_status);
	}

	/**
	 * Method to execute spam actions
	 *
	 * @param type $_action action id
	 * @param type $_items
	 */
	public function ajax_spamAction($_action, $_items)
	{
		$msg = array();
		$refresh = false;
		$response = Api\Json\Response::get();
		// Check active profile and change it if it's neccessary
		if (is_array($_items[0]))
		{
			$id_parts = Mail::splitRowID($_items[0]['row_id']);
			if ($id_parts['profileID'] && $id_parts['profileID'] != $this->mail_bo->profileID)
			{
				$this->changeProfile($id_parts['profileID']);
			}
		}

		$delimiter = $this->mail_bo->getHierarchyDelimiter();
		// Ham folder
		$ham = $this->mail_bo->profileID.self::$delimiter.$this->mail_bo->icServer->acc_folder_ham;
		// Junk folder
		$junk = $this->mail_bo->profileID.self::$delimiter.$this->mail_bo->getJunkFolder();
		// Inbox folder
		$inbox = $this->mail_bo->profileID.self::$delimiter.'INBOX';

		$messages = array();

		foreach ($_items as &$params)
		{
			$id_parts = Mail::splitRowID($params['row_id']);
			// Current Mailbox
			$mailbox = $id_parts['folder'];
			$messages[] = $params['row_id'];
			if ($GLOBALS['egw_info']['apps']['stylite'] && $this->mail_bo->icServer->acc_spam_api)
			{
				$params['mailbody'] = $this->messageDisplayHandler()->get_load_email_data($params['uid'], null, $mailbox);
			}
		}
		switch ($_action)
		{
			case 'spam':
				$msg[] = $this->ajax_copyMessages($junk, array(
					'all' => false,
					'msg' => $messages
					), 'move', null, true);
				$refresh = true;
				break;
			case 'ham':
				if ($this->mail_bo->icServer->acc_folder_ham && empty($this->mail_bo->icServer->acc_spam_api))
				{
					$msg[] = $this->ajax_copyMessages($ham, array(
						'all' => false,
						'msg' => $messages
						), 'copy', null, true);
				}
				// Move mails to Inbox if they are in Junk folder
				if ($junk == $this->mail_bo->profileID.self::$delimiter.$mailbox)
				{
					$msg[] = $this->ajax_copyMessages($inbox, array(
						'all' => false,
						'msg' => $messages
					), 'move', null, true);
					$refresh = true;
				}
				break;
		}
		if ($GLOBALS['egw_info']['apps']['stylite'] && $this->mail_bo->icServer->acc_spam_api)
		{
			if (strpos($user=$this->mail_bo->icServer->acc_imap_username, '@') === false)
			{
				if (!empty($this->mail_bo->icServer->acc_domain))
				{
					$user .= '@'.$this->mail_bo->icServer->acc_domain;
				}
				else
				{
					$user = $this->mail_bo->icServer->ident_email;
				}
			}
			\stylite_mail_spamtitan::setActionItems($_action, $_items, $auth=[
				'user'		=> $user,
				'userpwd'	=> $this->mail_bo->icServer->acc_imap_password,
				'api_url'	=> $this->mail_bo->icServer->acc_spam_api,
				'api_token'	=> $this->mail_bo->icServer->acc_spam_password,
			]);

			// sync aliases to SpamTitan when the first spam action in a session is used
			if (Api\Mail\Account::read($this->mail_bo->profileID)->acc_smtp_type !== 'EGroupware\\Api\\Mail\\Smtp' &&
				!Api\Cache::getSession('SpamTitian', 'AliasesSynced-'.$this->mail_bo->icServer->acc_id.'-'.$this->mail_bo->icServer->acc_imap_username))
			{
				$data = Api\Mail\Account::read($this->mail_bo->profileID)->smtpServer()->getUserData($GLOBALS['egw_info']['user']['account_id']);
				if (($m = \stylite_mail_spamtitan::setActionItems('sync_aliases',
					array(array_merge((array)$data['mailLocalAddress'], (array)$data['mailAlternateAddress'])), $auth)))
				{
					$msg[] = $m;
				}
				Api\Cache::setSession('SpamTitian', 'AliasesSynced-'.$this->mail_bo->icServer->acc_id.'-'.$this->mail_bo->icServer->acc_imap_username, true);
			}
		}

		if ($refresh)
		{
			$response->data([implode('\n',$msg),$messages]);
		}
		else
		{
			$response->apply('egw.message',[implode('\n',$msg)]);
		}
	}

	/**
	 * Build spam actions
	 *
	 * @return array actions
	 */
	public function getSpamActions ()
	{
		$actions = array (
			'spamfilter' => array (
				'caption'	=> 'Spam',
				'icon'		=> 'dhtmlxtree/MailFolderJunk',
				'allowOnMultiple' => true,
				'children'	=> array (
					'spam' => array (
						'caption'	=> 'Report as Spam',
						'icon'		=> 'dhtmlxtree/MailFolderJunk',
						'onExecute' => 'javaScript:app.mail.spamActions',
						'hint'		=> 'Report this email content as Spam - spam solutions like spamTitan will learn',
						'allowOnMultiple' => true
					),
					'ham' => array (
						'caption'	=> 'Report as Ham',
						'icon'		=> 'dhtmlxtree/MailFolderHam',
						'onExecute' => 'javaScript:app.mail.spamActions',
						'hint'		=> 'Report this email content as Ham (not spam) - spam solutions like spamTitan will learn',
						'allowOnMultiple' => true
					)
				)
			)
		);
		$account = Mail\Account::read($this->mail_bo->profileID);
		// spamTitan actions
		if (($account->acc_spam_api || !empty($account->getParamOverwrites()['acc_spam_api'])) && class_exists('stylite_mail_spamtitan'))
		{
			$actions['spamfilter']['children'] = array_merge($actions['spamfilter']['children'], $spam_actions=\stylite_mail_spamtitan::getActions());

			// allow EGroupware admins to white- or blacklist for everyone/whole domain
			if (!empty($GLOBALS['egw_info']['apps']['admin']))
			{
				foreach($spam_actions as $id => $action)
				{
					$children = [];
					foreach($action['children'] as $child_id => $child)
					{
						$children[$child_id.'_all'] = $child;
					}
					$actions['spamfilter']['children'][$id.'_all'] = [
						'caption' => lang('%1 for all users', $action['caption']),
						'children' => $children,
					]+$action;
				}
			}
		}
		return $actions;
	}

	/**
	 * Get actions / context menu for index
	 *
	 * Changes here, require to log out, as $content[self::$nm_index] get stored in session!
	 * @return array see nextmatch_widget::egw_actions()
	 */
	function get_actions()
	{
		// duplicated from mail_hooks
		static $deleteOptions = array(
			'move_to_trash'		=> 'move to trash',
			'remove_immediately' =>	'remove immediately',
		);
		$archiveFolder = $this->mail_bo->getArchiveFolder();
		$group = 0;
		$actions =  array(
			'open' => array(
				'caption' => lang('Open'),
				'icon' => 'view',
				'group' => ++$group,
				'onExecute' => Api\Header\UserAgent::mobile()?'javaScript:app.mail.mobileView':'javaScript:app.mail.openMessage',
				'allowOnMultiple' => false,
				'default' => true,
				'mobileViewTemplate' => 'view?'.filemtime(Api\Etemplate\Widget\Template::rel2path('/mail/templates/mobile/view.xet'))
			),
			'replies' => array(
				'caption' => 'Reply',
				'icon' => 'mail_reply',
				'group' => ++$group,
				'onExecute' => 'javaScript:app.mail.composeMessage',
				'allowOnMultiple' => false,
				'children' => [
					'reply' => [
						'caption' => 'Reply',
						'icon' => 'mail_reply',
						'onExecute' => 'javaScript:app.mail.composeMessage',
						'allowOnMultiple' => false,
						'toolbarDefault' => true,
					],
					'reply_all' => [
						'caption' => 'Reply All',
						'icon' => 'mail_replyall',
						'onExecute' => 'javaScript:app.mail.composeMessage',
						'allowOnMultiple' => false,
						'shortcut' => array('ctrl' => true, 'shift' => true, 'keyCode' => 65, 'caption' => KeyManager::shortcut_caption(KeyManager::A,true,true)),
						'toolbarDefault' => true,
					],
					'reply_attachments' => [
						'caption' => 'Reply With Attachments',
						'icon' => 'attach',
						'onExecute' => 'javaScript:app.mail.composeMessage',
						'allowOnMultiple' => false,
					],
				],
			),
			'forward' => array(
				'caption' => 'Forward',
				'icon' => 'mail_forward',
				'group' => $group,
				'children' => array(
					'forwardinline' => array(
						'caption' => 'Inline',
						'icon' => 'mail_forward',
						'group' => $group,
						'hint' => 'forward inline',
						'onExecute' => 'javaScript:app.mail.composeMessage',
						'allowOnMultiple' => false,
						'shortcut' => array('ctrl' => true, 'keyCode' => 70, 'caption' => KeyManager::shortcut_caption(KeyManager::F,false,true)),
						'toolbarDefault' => true
					),
					'forwardasattach' => array(
						'caption' => 'Attachment',
						'hint' => 'forward as attachment',
						'icon' => 'mail_forward_attach',
						'group' => $group,
						'onExecute' => 'javaScript:app.mail.composeMessage',
					),
				),
				'hideOnMobile' => true
			),
			'composeasnew' => array(
				// ticket #126151: "Compose" alone reads as "write a new mail", but this action
				// actually re-opens the WHOLE selected message as an editable new draft (see
				// composeMessage()'s own docblock in mail/js/app.ts) - promoted the existing,
				// already-translated 'hint' text to the visible caption instead, matching the
				// clearer label ralf compared this to (Thunderbird's "Edit as New").
				'caption' => 'Compose as new',
				'icon' => 'new',
				'group' => $group,
				'onExecute' => 'javaScript:app.mail.composeMessage',
				'allowOnMultiple' => false,
			),
			'composetosender' => array(
				// ticket #126151: a blank compose addressed to this message's actual sender -
				// distinct from 'composeasnew' above, which replays the whole message. Added so
				// the row's own sender/address chip no longer needs to intercept a plain click/
				// tap to offer this (see the row templates' onclick="app.mail.rowSenderClick"
				// and Et2UrlEmailReadonly.transformAttributes()).
				'caption' => 'New mail to sender',
				'icon' => 'new',
				'group' => $group,
				'onExecute' => 'javaScript:app.mail.composeToSender',
				'allowOnMultiple' => false,
			),
			'modifysubject' => array(
				'caption' => 'Modify Subject',
				'icon' => 'edit',
				'hint' => 'Modify subject of this message',
				'group' => $group,
				'onExecute' => 'javaScript:app.mail.modifyMessageSubjectDialog',
				'allowOnMultiple' => false,
				'shortcut' =>  array('ctrl' => true, 'keyCode' => 77, 'caption' => KeyManager::shortcut_caption(KeyManager::M,false,true)),
			)
		);
		$group++;
		$spam_actions = $this->getSpamActions();
		$group++;
		foreach ($spam_actions as &$action)
		{
			$action['group'] = $group;
		}
		// "Move selected to"/"Copy selected to" quick-submenus - placeholders only, their captions
		// and children are entirely rebuilt client-side (see mail/js/app.ts's
		// updateFolderQuickAction()), the JMAP fast path for move/copy never reaches server code, so
		// a server-side usage cache would silently stop updating for the common case. Defined here,
		// directly above "Move to archive" and sharing its group, purely to fix their position in the
		// context menu - updateActions() updates an existing action id in place rather than appending
		// it, so the client side never needs to (re)set their group. 'enabled' greys the entry out
		// while there's nothing in it yet.
		$actions['moveto'] = array(
			'caption' => 'Move selected to',
			'icon' => 'move',
			'group' => $group,
			'enabled' => 'javaScript:app.mail.folderQuickActionEnabled',
			'children' => array(),
		);
		$actions['copyto'] = array(
			'caption' => 'Copy selected to',
			'icon' => 'copy',
			'group' => $group,
			'enabled' => 'javaScript:app.mail.folderQuickActionEnabled',
			'children' => array(),
		);
		//error_log(__METHOD__.__LINE__.$archiveFolder);
		$actions['move2'.$this->mail_bo->profileID.self::$delimiter.$archiveFolder] = array( //toarchive
			'caption' => 'Move to archive',
			'hint' => 'move selected mails to archive',
			'icon' => 'archive',
			'group' => $group++,
			'enabled' => 'javaScript:app.mail.archivefolderEnabled',
			//'hideOnDisabled' => true, // does not work as expected on message-list
			'onExecute' => 'javaScript:app.mail.move2Folder',
			'shortcut' => KeyManager::shortcut(KeyManager::V, true, true),
			'allowOnMultiple' => true,
			'toolbarDefault' => false
		);

		$actions += array(
			'infolog' => array(
				'caption' => 'InfoLog',
				'hint' => 'Save as InfoLog',
				'icon' => 'infolog/navbar',
				'group' => ++$group,
				'onExecute' => 'javaScript:app.mail.integrate',
				'popup' => Link::get_registry('infolog', 'add_popup'),
				'allowOnMultiple' => false,
				'toolbarDefault' => true
			),
			'tracker' => array(
				'caption' => 'Tracker',
				'hint' => 'Save as ticket',
				'group' => $group,
				'icon' => 'tracker/navbar',
				'onExecute' => 'javaScript:app.mail.integrate',
				'popup' => Link::get_registry('tracker', 'add_popup'),
				'mail_import' => Api\Hooks::single(array('location' => 'mail_import'),'tracker'),
				'allowOnMultiple' => false,
			),
			'calendar' => array(
				'caption' => 'Calendar',
				'hint' => 'Save as Calendar',
				'icon' => 'calendar/navbar',
				'group' => $group,
				'onExecute' => 'javaScript:app.mail.integrate',
				'popup' => Link::get_registry('calendar', 'add_popup'),
				'allowOnMultiple' => false,
				'toolbarDefault' => true
			),
			'print' => array(
				'caption' => 'Print',
				'group' => ++$group,
				'onExecute' => 'javaScript:app.mail.print',
				'allowOnMultiple' => false,
				'hideOnMobile' => true
			),
			'save' => array(
				'caption' => 'Save',
				'group' => $group,
				'icon' => 'fileexport',
				'children' => array(
					'save2disk' => array(
						'caption' => 'Save to disk',
						'hint' => 'Save message to disk',
						'group' => $group,
						'icon' => 'fileexport',
						'onExecute' => 'javaScript:app.mail.save',
						'allowOnMultiple' => true,
						'hideOnMobile' => true
					),
					'save2filemanager' => array(
						'caption' => 'Filemanager',
						'hint' => 'Save to filemanager',
						'group' => $group,
						'icon' => 'filemanager/navbar',
						'onExecute' => 'javaScript:app.mail.save2Fm',
						'allowOnMultiple' => true,
					),
				),
				'hideOnMobile' => true
			),
			'view' => array(
				'caption' => 'View',
				'group' => $group,
				'icon' => 'kmmsgread',
				'children' => array(
					'header' => array(
						'caption' => 'Header',
						'hint' => 'View header lines',
						'group' => $group,
						'icon' => 'code-square',
						'onExecute' => 'javaScript:app.mail.header',
						'allowOnMultiple' => false,
					),
					'mailsource' => array(
						'caption' => 'Source',
						'hint' => 'View full Mail Source',
						'group' => $group,
						'icon' => 'source',
						'onExecute' => 'javaScript:app.mail.mailSource',
						'allowOnMultiple' => false,
					),
					'openastext' => array(
						'caption' => lang('Text mode'),
						'hint' => 'Open in Text mode',
						'group' => ++$group,
						'icon' => 'textmode',
						'onExecute' => 'javaScript:app.mail.openAsText',
						'allowOnMultiple' => false,
					),
					'openashtml' => array(
						'caption' => lang('HTML mode'),
						'hint' => 'Open in HTML mode',
						'group' => $group,
						'icon' => 'htmlmode',
						'onExecute' => 'javaScript:app.mail.openAsHtml',
						'allowOnMultiple' => false,
					),
				),
				'hideOnMobile' => true
			),
			'mark' => array(
				'caption' => 'Set / Remove Flags',
				'icon' => 'kmmsgread',
				'group' => ++$group,
				'children' => array(
					// icons used from http://creativecommons.org/licenses/by-sa/3.0/
					// Artist: Led24
					// Iconset Homepage: http://led24.de/iconset
					// License: CC Attribution 3.0
					'setLabel' => array(
						'caption' => 'Set / Remove Labels',
						'icon' => 'tag_message',
						'group' => ++$group,
						// note this one is NOT a real CAPABILITY reported by the server, but added by selectMailbox
						'enabled' => $this->supportsKeywords(),
						'hideOnDisabled' => true,
						'children' => array(
							'unlabel' => array(
								'group' => ++$group,
								'caption' => lang('remove all'),
								'icon' => 'tag_message',
								'onExecute' => 'javaScript:app.mail.flag',
								'shortcut' => KeyManager::shortcut(KeyManager::_0, true, true),
								'toolbarDefault' => true,
							),
							'label1' => array(
								'group' => ++$group,
								'caption' => lang('important'),
								'color' => '#ff0000',
								'icon' => 'mail_label1',
								'onExecute' => 'javaScript:app.mail.flag',
								'shortcut' => KeyManager::shortcut(KeyManager::_1, true, true),
							),
							'label2' => array(
								'group' => $group,
								'caption' => lang('job'),
								'color' => '#ff8000',
								'icon' => 'mail_label2',
								'onExecute' => 'javaScript:app.mail.flag',
								'shortcut' => KeyManager::shortcut(KeyManager::_2, true, true),
							),
							'label3' => array(
								'group' => $group,
								'caption' => lang('personal'),
								'color' => '#008000',
								'icon' => 'mail_label3',
								'onExecute' => 'javaScript:app.mail.flag',
								'shortcut' => KeyManager::shortcut(KeyManager::_3, true, true),
							),
							'label4' => array(
								'group' => $group,
								'caption' => lang('to do'),
								'color' => '#0000ff',
								'icon' => 'mail_label4',
								'onExecute' => 'javaScript:app.mail.flag',
								'shortcut' => KeyManager::shortcut(KeyManager::_4, true, true),
							),
							'label5' => array(
								'group' => $group,
								'caption' => lang('later'),
								'color' => '#8000ff',
								'icon' => 'mail_label5',
								'onExecute' => 'javaScript:app.mail.flag',
								'shortcut' => KeyManager::shortcut(KeyManager::_5, true, true),
							),
						),
					),
					'flag' => array(
						'caption' => 'Flag / Unflag',
						'icon' => 'unread_flagged_small',
						'group' => ++$group,
						'children' => array(
							'flagged' => array(
								'group' => ++$group,
								'caption' => 'Flag / Unflag',
								'icon' => 'unread_flagged_small',
								'onExecute' => 'javaScript:app.mail.flag',
								'hint' => 'Flag or Unflag a mail',
								'shortcut' => KeyManager::shortcut(KeyManager::F, true, true),
								'toolbarDefault' => true
							),
						),
					),
					'read' => array(
						// same group as the customFlag1-5 entries appended below
						'group' => ++$group,
						'caption' => 'Read / Unread',
						'icon' => 'kmmsgread',
						'onExecute' => 'javaScript:app.mail.flag',
						'shortcut' => KeyManager::shortcut(KeyManager::U, true, true),

					),
					'readall' => array(
						'group' => ++$group,
						'caption' => lang('mark all as read'),
						'color' => 'red',
						'icon' => 'kmmsgread',
						'onExecute' => 'javaScript:app.mail.flag',
						'hint' => 'mark all messages in folder as read',
						'toolbarDefault' => false
					),
				),
			),
			'delete' => array(
				'caption' => 'Delete',
				'hint' => $deleteOptions[$this->mail_bo->mailPreferences['deleteOptions']],
				'group' => ++$group,
				'onExecute' => 'javaScript:app.mail.deleteMessage',
				'toolbarDefault' => true
			),
			'drag_mail' => array(
				'dragType' => array('mail'),
				'type' => 'drag',
				//'onExecute' => 'javaScript:app.mail.mail_dragStart',
			)
		);
		// the colored custom flags the app-header flag filter offers too (flagFilterOptions()),
		// here to set the flag rather than to filter for it
		foreach (self::CUSTOM_FLAGS as $id => $customFlag)
		{
			$actions['mark']['children']['flag']['children'][$id] = array(
				'group' => $actions['mark']['children']['flag']['children']['flagged']['group'] + 1,
				'caption' => $customFlag['caption'],
				'iconColor' => $customFlag['color'],
				'icon' => 'unread_flagged_small',
				'onExecute' => 'javaScript:app.mail.flag',
				'enabled' => $this->supportsKeywords(),
				'hideOnDisabled' => true,
			);
		}
		foreach (CustomLabels::getCustomLabels() as $id => $customLabel)
		{
			$actions['mark']['children']['setLabel']['children'][$id] = array(
				'group' => $actions['mark']['children']['setLabel']['children']['label5']['group'],
				'caption' => $customLabel['name'],
				'no_lang' => true,
				'color' => $customLabel['color'],
				'icon' => 'tag_message',//TODO maybe allow to use the custom icon set in the category
				'onExecute' => 'javaScript:app.mail.flag',
			);
		}
		//error_log(__METHOD__.__LINE__.array2string(array_keys($actions)));
		// save as tracker, save as infolog, as this are actions that are either available for all, or not, we do that for all and not via css-class disabling
		if (!isset($GLOBALS['egw_info']['user']['apps']['infolog']))
		{
			unset($actions['infolog']);
		}
		if (!isset($GLOBALS['egw_info']['user']['apps']['tracker']))
		{
			unset($actions['tracker']);
		}
		if (!isset($GLOBALS['egw_info']['user']['apps']['calendar']))
		{
			unset($actions['calendar']);
		}
		// remove vfs actions if the user has no run access to filemanager
		if (!$GLOBALS['egw_info']['user']['apps']['filemanager'])
		{
			unset($actions['save']['children']['save2filemanager']);
		}
		return array_merge($actions, $spam_actions);
	}

	/**
	 * function createRowID - create a unique rowID for the grid
	 *
	 * @param string $_folderName used to ensure the uniqueness of the uid over all folders
	 * @param string $message_uid the message_Uid to be used for creating the rowID
	 * @param boolean $_prependApp to indicate that the app 'mail' is to be used for creating the rowID
	 * @return string - a colon separated string in the form [app:]accountID:profileID:folder:message_uid
	 */
	function createRowID($_folderName, $message_uid, $_prependApp=false)
	{
		return self::generateRowID($this->mail_bo->profileID, $_folderName, $message_uid, $_prependApp);
	}

	/**
	 * static function generateRowID - create a unique rowID for the grid
	 *
	 * @param integer $_profileID profile ID for the rowid to be used
	 * @param string $_folderName to ensure the uniqueness of the uid over all folders
	 * @param string $message_uid the message_Uid to be used for creating the rowID
	 * @param boolean $_prependApp to indicate that the app 'mail' is to be used for creating the rowID
	 * @return string - a colon separated string in the form [app:]accountID:profileID:folder:message_uid
	 */
	static function generateRowID($_profileID, $_folderName, $message_uid, $_prependApp=false)
	{
		return ($_prependApp?'mail'.self::$delimiter:'').trim($GLOBALS['egw_info']['user']['account_id']).self::$delimiter.$_profileID.self::$delimiter.base64_encode($_folderName).self::$delimiter.$message_uid;
	}

	/**
	 * function generateJmapRowID - create a unique rowID for a JMAP-sourced row (see Api\Mail::splitRowID())
	 *
	 * Unlike generateRowID(), $_folderID is a JMAP Mailbox id, NOT base64-encoded (it's already
	 * an opaque id without special characters), and $_emailID is the JMAP Email.id, NOT a
	 * numeric IMAP UID - that's exactly what lets Api\Mail::splitRowID() tell the two shapes apart.
	 *
	 * @param integer $_profileID profile ID for the rowid to be used
	 * @param string $_folderID JMAP Mailbox id
	 * @param string $_emailID JMAP Email id
	 * @param boolean $_prependApp to indicate that the app 'mail' is to be used for creating the rowID
	 * @return string - a colon separated string in the form [app:]accountID:profileID:folderID:emailID
	 */
	static function generateJmapRowID($_profileID, $_folderID, $_emailID, $_prependApp=false)
	{
		return ($_prependApp?'mail'.self::$delimiter:'').trim($GLOBALS['egw_info']['user']['account_id']).self::$delimiter.$_profileID.self::$delimiter.$_folderID.self::$delimiter.$_emailID;
	}

	/**
	 * Get actions for preview toolbar
	 *
	 * @return array
	 */
	function get_toolbar_actions()
	{
		$actions = $this->get_actions();
		$arrActions = array('composeasnew', 'replies', 'forward', 'flagged', 'delete', 'print',
			'infolog', 'tracker', 'calendar', 'save', 'view', 'read', 'label1',	'label2', 'label3',	'label4', 'label5',
			'setLabel', 'flag', 'spam', 'ham');
		$actionsenabled = [];
		foreach( $arrActions as &$act)
		{
			//error_log(__METHOD__.__LINE__.' '.$act.'->'.array2string($actions[$act]));
			switch ($act)
			{
				case 'replies':
					// flatten reply-actions for toolbar
					foreach($actions[$act]['children'] as $name => $child)
					{
						$actionsenabled[$name]=$child+[
							'group' => $actions[$act]['group'],
						];
					}
					break;
				case 'forward':
					$actionsenabled[$act]=$actions[$act];
					break;
				case 'save':
					$actionsenabled[$act]=$actions[$act];
					break;
				case 'view':
					$actionsenabled[$act]=$actions[$act];
					break;
				case 'flagged':
					$actionsenabled[$act]= $actions['mark']['children']['flag']['children'][$act];
					break;
				case 'read':
					$actionsenabled[$act]= $actions['mark']['children'][$act];
					break;
				case 'label1':
					$actions['mark']['children']['setLabel']['children'][$act]['caption'] = lang('important');
					$actionsenabled[$act]= $actions['mark']['children']['setLabel']['children'][$act];
					break;
				case 'label2':
					$actions['mark']['children']['setLabel']['children'][$act]['caption'] = lang('job');
					$actionsenabled[$act]= $actions['mark']['children']['setLabel']['children'][$act];
					break;
				case 'label3':
					$actions['mark']['children']['setLabel']['children'][$act]['caption'] = lang('personal');
					$actionsenabled[$act]= $actions['mark']['children']['setLabel']['children'][$act];
					break;
				case 'label4':
					$actions['mark']['children']['setLabel']['children'][$act]['caption'] = lang('to do');
					$actionsenabled[$act]= $actions['mark']['children']['setLabel']['children'][$act];
					break;
				case 'label5':
					$actions['mark']['children']['setLabel']['children'][$act]['caption'] = lang('later');
					$actionsenabled[$act]= $actions['mark']['children']['setLabel']['children'][$act];
					break;
				case 'setLabel':
					// toolbar dropdown for all label options (unlabel + label1-5 + configured
					// ones), alongside (not instead of) the flat label1-5 buttons above -
					// groupChildren forces the dropdown even though this toolbar otherwise
					// flattens every action with children (Et2Toolbar's default)
					$actionsenabled[$act] = $actions['mark']['children']['setLabel'];
					$actionsenabled[$act]['groupChildren'] = true;
					$actionsenabled[$act]['defaultPreference'] = 'defaultLabel';
					// every option here is a toggleable label except 'unlabel' itself, which
					// is a "remove all" command, not a state to check
					foreach ($actionsenabled[$act]['children'] as $id => &$child)
					{
						if ($id !== 'unlabel') $child['checkbox'] = true;
					}
					break;
				case 'flag':
					// toolbar dropdown for all flagging options (flagged + customFlag1-5),
					// alongside (not instead of) the flat 'flagged' button above
					$actionsenabled[$act] = $actions['mark']['children']['flag'];
					$actionsenabled[$act]['groupChildren'] = true;
					$actionsenabled[$act]['defaultPreference'] = 'defaultFlag';
					$actionsenabled[$act]['iconOnly'] = true;
					foreach ($actionsenabled[$act]['children'] as &$child)
					{
						$child['checkbox'] = true;
					}
					break;
				case 'ham':
				case 'spam':
					$actionsenabled[$act]= $actions['spamfilter']['children'][$act];
					break;
				default:
					if (isset($actions[$act])) $actionsenabled[$act]=$actions[$act];
			}
		}
		unset($actionsenabled['drag_mail']);
		//error_log(array2string($actionsenabled['view']));
		unset($actionsenabled['view']['children']['openastext']);//not supported in preview
		unset($actionsenabled['view']['children']['openashtml']);//not supported in preview

		return $actionsenabled;
	}

	/**
	 * display messages header lines
	 *
	 * all params are passed as GET Parameters
	 */
	function displayHeader()
	{
		if(isset($_GET['id'])) $rowID	= $_GET['id'];
		if(isset($_GET['part'])) $partID = $_GET['part'];

		$hA = Mail::splitRowID($rowID);
		$uid = $hA['msgUID'];
		$mailbox = $hA['folder'];
		$icServerID = $hA['profileID'];
		$rememberServerID = $this->mail_bo->profileID;
		if ($icServerID && $icServerID != $this->mail_bo->profileID)
		{
			//error_log(__METHOD__.__LINE__.' change Profile to ->'.$icServerID);
			$this->changeProfile($icServerID);
		}

		$this->mail_bo->reopen($mailbox);
		$headers_in	= $this->mail_bo->getMessageRawHeader($uid, $partID);

		// add line breaks to $rawheaders
		$newRawHeaders = explode("\n",$headers_in);
		reset($newRawHeaders);

		// reset $rawheaders
		$rawheaders 	= "";
		// create it new, with good line breaks
		reset($newRawHeaders);
		foreach($newRawHeaders as $value)
		{
			$rawheaders .= wordwrap($value, 90, "\n     ");
		}

		$this->mail_bo->closeConnection();
		if ($rememberServerID != $this->mail_bo->profileID)
		{
			//error_log(__METHOD__.__LINE__.' change Profile back to where we came from->'.$rememberServerID);
			$this->changeProfile($rememberServerID);
		}

		header('Content-type: text/html; charset=iso-8859-1');
		print '<pre>'. htmlspecialchars($rawheaders, ENT_NOQUOTES, 'iso-8859-1') .'</pre>';

	}

	/**
	 * Display messages
	 *
	 * @param array|null $_requesteddata etemplate content
	 * all params are passed as GET Parameters, but can be passed via ExecMethod2 as an array too
	 *
	 * @throws Api\Exception
	 * @throws Api\Exception\AssertionFailed
	 * @throws Api\Json\Exception
	 */
	/**
	 * Bootstrap the "view" popup
	 *
	 * Only resolves and validates the row-id, switches to its profile (needed for
	 * getDisplayToolbarActions()'s account/folder-derived action list), and builds the
	 * mail.display template shell - it does NOT fetch the message header/envelope/attachments
	 * itself. mail.display uses the exact same field ids as mail.index.preview (the inline
	 * preview panel's template, see mail/templates/default/index.xet), filled client-side by
	 * the same MailApp.renderMessageInto() (mail/js/app.ts): from the row already cached in the
	 * window that opened this popup, or - if that's unavailable (e.g. a bookmarked/direct link,
	 * or the opener was closed) - a fallback ajax call to ajax_fetchMessageDetails(). Message
	 * *body* loading is unaffected - still the loadEmailBody iframe below, unchanged, already
	 * shared with the preview panel and already resolving classic/local-shim/Stalwart row-ids
	 * transparently via Mail::splitRowID().
	 */
	/**
	 * Is a JMAP-native row's folder Drafts or Templates (RFC 8621 §2 "role"), ie. should opening
	 * it redirect to compose instead of a read-only display - factored out of displayMessage()
	 * so it's unit-testable without going through Egw::redirect_link()'s own exit().
	 *
	 * @param ?string $folderID JMAP Mailbox id (RowIdParts' own folderID, see Mail::splitRowID())
	 * @param Mail\Imap\Jmap|Mail\Account $icServer
	 * @param string $icServerID
	 * @return array{0: bool, 1: bool} [isDraftOrTemplate, isDraft]
	 */
	protected function resolveJmapIsDraftOrTemplate(?string $folderID, $icServer, string $icServerID) : array
	{
		$role = null;
		if (!empty($folderID))
		{
			if ($icServer instanceof ImapJmap)
			{
				$mailboxData = $icServer->jmapClient()->mailbox->get([$folderID], ['role', 'name'])['list'][0] ?? null;
				$role = $mailboxData['role'] ?? null;
				// A real JMAP server (Stalwart) never tags Templates/Outbox with a role at all - no
				// IMAP SPECIAL-USE attribute or JMAP role exists for either (see mail/js/jmap.ts's
				// own templatesFolder docblock and applyTemplateOutboxRoles(), which already works
				// around this client-side the same way). Found live 2026-11-25 (Nordenham,
				// addjan01/ralspe01): opening a message in the Templates folder always showed
				// read-only instead of redirecting to compose, because $role was unconditionally
				// null here for that folder - only 'drafts' (a real SPECIAL-USE/role) ever worked.
				// Fall back to matching the account's own configured (or default) Templates folder
				// NAME, case-insensitively, same convention classic roleFor()'s own accFolders
				// fallback and applyTemplateOutboxRoles() both already use.
				if ($role === null && !empty($mailboxData['name']) &&
					strcasecmp($mailboxData['name'], $icServer->acc_folder_template ?: 'Templates') === 0)
				{
					$role = 'templates';
				}
			}
			else
			{
				$role = JmapImap::mailboxGet((string)$icServerID, ['ids' => [$folderID]])['list'][0]['role'] ?? null;
			}
		}
		return [in_array($role, ['drafts', 'templates'], true), $role === 'drafts'];
	}

	/**
	 * The compose.php "from" dispatch value for reopening a Drafts-or-Templates message -
	 * factored out of displayMessage() so it's unit-testable without going through
	 * Egw::redirect_link()'s own exit() (same reasoning as resolveJmapIsDraftOrTemplate()).
	 *
	 * 'composefromdraft' ONLY for a real Drafts message - compose.ts's bootstrapDraft() (the only
	 * thing that dispatch value reaches) sets jmapDraftEmailId, which makes the FIRST save/send
	 * afterward destroy the "original" (MailJmap.saveDraft()'s/sendNewEmail()'s own
	 * existingDraftEmailId cleanup) - exactly right for a draft, but found live 2026-11-26
	 * (Nordenham) to also fire for a Templates message when this was unconditional: opening a
	 * template for editing silently destroyed the template itself on the next autosave/close.
	 * 'composeasnew' (the toolbar's own "Compose as new" dispatch value, bootstrapComposeAsNew()
	 * directly, no jmapDraftEmailId at all) already does exactly what reopening a template needs -
	 * a verbatim copy to edit, with nothing wired up to ever delete the source.
	 *
	 * @param bool $isDraft from resolveJmapIsDraftOrTemplate() / the classic isDraftFolder() check
	 * @return string 'composefromdraft' or 'composeasnew'
	 */
	public static function composeRedirectFrom(bool $isDraft) : string
	{
		return $isDraft ? 'composefromdraft' : 'composeasnew';
	}

	function displayMessage(?array $_requesteddata = null)
	{
		if (is_null($_requesteddata)) $_requesteddata = $_GET;

		$rowID	= $_requesteddata['id'] ?? null;
		$partID = $_requesteddata['part'] ?? null;
		$preventRedirect   = isset($_requesteddata['mode']) && in_array($_requesteddata['mode'], ['display', 'print']);

		$hA = Mail::splitRowID($rowID);
		$icServerID = $hA['profileID'];
		$rememberServerID = $this->mail_bo->profileID;
		if ($icServerID && $icServerID != $this->mail_bo->profileID)
		{
			$this->changeProfile($icServerID);
		}
		$htmlOptions = $this->mail_bo->htmlOptions;
		if (!empty($_requesteddata['tryastext'])) $htmlOptions  = "only_if_no_text";
		if (!empty($_requesteddata['tryashtml'])) $htmlOptions  = "always_display";

		// $hA['is_jmap'] === true means "folder"/"msgUID" are ONLY resolvable via a real, live raw
		// IMAP EMAILID search (Imap\Jmap::emailId2uid(), see RowIdParts' own docblock) - the exact
		// "time-consuming fallback" this whole mail JMAP modernization project set out to avoid.
		// Found live 2026-08-31 (forward-as-attachment's own message-view popup, mail-compose-
		// jmap-migration.md): that search can come back empty against Stalwart even for a message
		// that opens perfectly fine via a direct Email/get. Originally (2026-08-31) this whole
		// block was skipped outright for a JMAP-native row - a Draft/Template message opened this
		// way just showed read-only instead of redirecting to compose - since $uid/$mailbox (the
		// classic isDraftFolder()/isTemplateFolder() check's own inputs) were the only reason to
		// resolve them at all. Fixed 2026-09-02: $hA['folderID'] is EAGER (no per-message search,
		// just the row-id string itself, see RowIdParts) and a folder's ROLE is a single, cheap
		// JMAP Mailbox/get away (Imap::mailboxGet()'s own "explicit ids" branch is one batched
		// LIST, not the slow full-account scan) - no need for the real folder NAME or per-message
		// UID at all to answer "is this a Drafts/Templates folder".
		if (!$hA['is_jmap'])
		{
			$uid = $hA['msgUID'];
			$mailbox = $hA['folder'];
			$isDraftOrTemplate = $this->mail_bo->isDraftFolder($mailbox) || $this->mail_bo->isTemplateFolder($mailbox);
			$isDraft = $this->mail_bo->isDraftFolder($mailbox);
		}
		else
		{
			[$isDraftOrTemplate, $isDraft] = $this->resolveJmapIsDraftOrTemplate($hA['folderID'] ?? null, $this->mail_bo->icServer, $icServerID);
		}
		if ($isDraft && $_requesteddata['mode'] == 'print')
		{
			$response = Api\Json\Response::get();
			$response->call('app.mail.printForCompose', $rowID);
		}
		if (!$preventRedirect && $isDraftOrTemplate)
		{
			// mail/compose.php (doc/ai/projects/mail-compose-jmap-migration.md, Step 10) instead of
			// the classic mail_compose::compose() postback - compose.ts's own bootstrapDraft()/
			// bootstrapComposeAsNew() takes over entirely client-side, so there was nothing left for
			// a classic full-page render to contribute here; $icServerID is already the row id's own
			// profileID (Mail::splitRowID() above), same value MailApp.composeMessage()'s own
			// client-side accId computation would derive from this same row id. See
			// composeRedirectFrom()'s own docblock for why this is NOT unconditionally
			// 'composefromdraft'.
			Egw::redirect_link('/mail/compose.php', [
				'from' => self::composeRedirectFrom($isDraft),
				'id' => $rowID, 'acc_id' => $icServerID, 'mode' => '', 'smime_type' => '',
			]);
		}

		$content = [
			// Send mail ID so client JS can populate header/address/attachments and dispatch
			// actions - everything else here is chrome, not message content.
			'mail_id' => $rowID,
			// non-empty only for a message/rfc822 SUB-part (eg. a bounce/NDM's own original
			// message) - app.ts's display() uses this to fetch+render that nested message's own
			// content client-side (MailJmap.fetchBodyFromMessagePart()) instead of $rowID's own
			// (the CONTAINING message).
			'part' => $partID,
			'displayToolbaractions' => json_encode($this->getDisplayToolbarActions()),
			'image_proxy' => self::image_proxy(),
			'preview_css' => self::preview_css(),
			'emailTag' => $GLOBALS['egw_info']['user']['preferences']['mail']['emailTag'] ?? 'onlyname',
		];
		if (!$hA['is_jmap'] && (!$uid || !$mailbox))
		{
			$content['msg'] = lang("ERROR: Message could not be displayed.").' '.
				lang("In Mailbox: %1, with ID: %2, and PartID: %3",$mailbox,$uid,$partID);
		}
		$linkData = array('menuaction'=>"mail.EGroupware\\Mail\\Ui.loadEmailBody","_messageID"=>$rowID);
		if (!empty($partID)) $linkData['_partID']=$partID;
		if ($htmlOptions != $this->mail_bo->htmlOptions) $linkData['_htmloptions']=$htmlOptions;
		$content['mailDisplayBodySrc'] = Egw::link('/index.php',$linkData);

		$this->mail_bo->closeConnection();
		if ($rememberServerID != $this->mail_bo->profileID)
		{
			$this->changeProfile($rememberServerID);
		}

		$etpl = new Etemplate('mail.display');
		// DRAG attachment actions
		$etpl->setElementAttribute('attachmentsBlock', 'actions', array(
			'file_drag' => array(
				'dragType' => 'file',
				'type' => 'drag',
				'onExecute' => 'javaScript:app.mail.dragAttachment'
			)
		));
		$etpl->exec('mail.EGroupware\\Mail\\Ui.displayMessage', $content, array(), array(), $content, 2);
	}

	/**
	 * Adds certificate to relevant contact
	 * @param array $_metadata data of sender's certificate
	 */
	function ajax_smimeAddCertToContact ($_metadata)
	{
		$this->smimeHandler()->ajaxAddCertToContact($_metadata);
	}

	/**
	 * Adds a message-supplied PGP key to the relevant contact - PGP analogue of
	 * ajax_smimeAddCertToContact() above (2026-09-09, Autocrypt Phase 5 items 5/7, doc/ai/projects/
	 * mail-pgp-signature-verification.md), same "silently updates an existing contact, does
	 * nothing for a contact that doesn't exist yet" semantics as addressbook_bo::set_pgp_keys()
	 * itself already has via set_keys()'s own search - the caller (MailApp.pgpAutoOfferAddToContact()/
	 * pgpKeyAddToContact(), mail/js/app.ts) decides what to do with a falsy result (offer to
	 * create a new contact).
	 *
	 * @param array $_metadata ['email' => sender address, 'armoredKey' => armored PGP public key text,
	 *  'preferEncrypt' => optional, only 'mutual' has any effect - stores the Autocrypt Phase 5
	 *  item 2 `prefer-encrypt` attribute (addressbook_bo::set_autocrypt_attributes()) alongside the
	 *  key, but ONLY once the key itself actually resolved to an existing contact above (a
	 *  brand-new, not-yet-created contact has nothing to attach the attribute to yet either) -
	 *  first real caller of that storage API, item 6's own still-unbuilt mutual-auto-encrypt
	 *  preference is what will eventually read it back]
	 */
	function ajax_pgpAddKeyToContact ($_metadata)
	{
		$ab = new \addressbook_bo();
		$result = $ab->set_pgp_keys([$_metadata['email'] => $_metadata['armoredKey']]);
		if ($result && ($_metadata['preferEncrypt'] ?? null) === 'mutual')
		{
			$ab->set_autocrypt_attributes($_metadata['email'], ['prefer-encrypt' => 'mutual']);
		}
		Api\Json\Response::get()->data($result);
	}

	/**
	 * Build actions for display toolbar
	 */
	function getDisplayToolbarActions ()
	{
		$actions = $this->get_toolbar_actions();
		$actions['mark']['children']['flagged']=array(
			'group' => $actions['mark']['children']['flagged']['group'],
			'caption' => 'Flagged',
			'icon' => 'unread_flagged_small',
			'onExecute' => 'javaScript:app.mail.flag',
		);
		$actions['mark']['children']['unflagged']=array(
			'group' => $actions['mark']['children']['flagged']['group'],
			'caption' => 'Unflagged',
			'icon' => 'read_flagged_small',
			'onExecute' => 'javaScript:app.mail.flag',
		);
		$actions['tracker']['toolbarDefault'] = true;
		$actions['forward']['toolbarDefault'] = true;

		$compose = $actions['composeasnew'];
		unset($actions['composeasnew']);

		$actions2 = array_reverse($actions,true);
		$actions2['composeasnew']= $compose;
		return array_reverse($actions2,true);
	}


	/**
	 * fetch vacation info from active Server using icServer object
	 *
	 * @param array $cachedVacations an array of cached vacations for an user
	 * @return array|boolean array with vacation on success or false on failure
	 */
	function gatherVacation($cachedVacations = array())
	{
		$isVacationEnabled = $this->mail_bo->icServer->acc_sieve_enabled && ($this->mail_bo->icServer->acc_sieve_host||$this->mail_bo->icServer->acc_imap_host);
		//error_log(__METHOD__.__LINE__.' Server:'.self::$icServerID.' Sieve Enabled:'.array2string($vacation));

		if ($isVacationEnabled)
		{
			$sieveServer = $this->mail_bo->icServer;
			try
			{
				$sieveServer->retrieveRules();
				$vacation = $sieveServer->getVacation();

				$cachedVacations = array($sieveServer->acc_id => $vacation) + (array)$cachedVacations;
				// Set vacation to the instance cache for particular account with expiration of one day
				Api\Cache::setCache(Api\Cache::INSTANCE, 'email', 'vacationNotice'.$GLOBALS['egw_info']['user']['account_lid'], $cachedVacations, 60*60*24);
			}
			catch (\PEAR_Exception $ex)
			{
				$this->callWizard($ex->getMessage(), true, 'error');
			}
		}
		//error_log(__METHOD__.__LINE__.' Server:'.self::$icServerID.' Vacation retrieved:'.array2string($vacation));
		return $vacation;
	}

	/**
	 * display image
	 *
	 * all params are passed as GET Parameters
	 */
	function displayImage()
	{
		$this->messageDisplayHandler()->displayImage();
	}

	function getAttachment()
	{
		$this->messageDisplayHandler()->getAttachment();
	}

	/**
	 * save messages on disk or filemanager, or display it in popup
	 *
	 * all params are passed as GET Parameters
	 */
	function saveMessage()
	{
		$this->messageActionHandler()->saveMessage();
	}

	/**
	 * Ajax function to save message(s)/attachment(s) in the vfs
	 *
	 * @param string $attachment_id
	 * @param string $filename
	 *
	 * @return string Temporary path to open
	 */
	function ajax_vfsOpen($attachment_id, $filename)
	{
		$this->attachmentHandler()->vfsOpen($attachment_id, $filename);
	}

	/**
	 * Ajax function to save a message/rfc822 attachment as a message in the drafts folder
	 *
	 * Responds with an array with values for keys 'msg' and 'success'.
	 *
	 * @param string $attachment_id '::' delimited app::user::profile::mailbox::uid::part-id::is_winmail::name
	 */
	function ajax_saveAttachmentToDrafts($attachment_id)
	{
		Api\Json\Response::get()->data($this->importHandler()->saveAttachmentToDrafts((string)$attachment_id));
	}

	/**
	 * Ajax function to save message(s)/attachment(s) in the vfs
	 *
	 * @param array $params array of mail ids and action name
	 *            params = array (
	 *                ids => array of string
	 *                action => string
	 *            )
	 * @param string $path path to save the emails
	 * @param string $submit_button_id dialog button id of triggered submit
	 * @param string $savemode save mode: 'overwrite' or 'rename'
	 */
	function ajax_vfsSave ($params, $path, $submit_button_id='', $savemode='rename')
	{
		unset($submit_button_id); // not used here
		$this->attachmentHandler()->vfsSave($params, $path, $savemode);
	}

	/**
	 * Save Message(s) in the vfs
	 *
	 * @param string|array $ids use splitRowID, to separate values
	 * @param string $path path in vfs (no Vfs::PREFIX!), only directory for multiple id's ($ids is an array)
	 * @param string $savemode save mode: 'overwrite' or 'rename'
	 *
	 * @return array returns an array including message and success result
	 *		array (
	 *			'msg' => STRING,
	 *			'success' => BOOLEAN
	 *		)
	 */
	function vfsSaveMessages($ids,$path, $savemode='rename')
	{
		return $this->attachmentHandler()->vfsSaveMessages($ids, $path, $savemode);
	}

	/**
	 * Zip all attachments and send to user
	 * @param string $message_id = null
	 */
	function download_zip($message_id=null)
	{
		$this->messageDisplayHandler()->download_zip($message_id);
	}

	/**
	 * Replace CID with proper type of content understandable by browser
	 *
	 * Kept as a thin wrapper - tracker's tracker_bo (a separate repo) calls this exact
	 * mail_ui::resolve_inline_image_byType() name, see mail/src/Ui/BodyHandler.php.
	 *
	 * @param string $_body content of message
	 * @param string $_mailbox mail box
	 * @param string $_uid uid
	 * @param string $_partID part id
	 * @param string $_type = 'src' type of inline image that needs to be resolved and replaced
	 *	- types: {plain|src|url|background}
	 * @param callable $_link_callback Function to generate the link to the image.  If
	 *	not provided, a default (using mail) will be used.
	 * @return string returns body content including all CID replacements
	 */
	public static function resolve_inline_image_byType ($_body,$_mailbox, $_uid, $_partID, $_type ='src', callable $_link_callback = null)
	{
		return BodyHandler::resolveInlineImageByType($_body, $_mailbox, $_uid, $_partID, $_type, $_link_callback);
	}

	/**
	 * Create a new message from modified message then sends the original one to
	 * the trash.
	 *
	 * @param string $_rowID row id
	 * @param string $_subject subject to be replaced with old subject
	 *
	 * Sends json response to client with following data:
	 *		array (
	 *			success => boolean
	 *			msg => string
	 *		)
	 */
	function ajax_saveModifiedMessageSubject ($_rowID, $_subject)
	{
		Api\Json\Response::get()->data($this->attachmentHandler()->saveModifiedMessageSubject($_rowID, $_subject));
	}

	/**
	 * importMessage
	 * @param array $content = null an array of content
	 */
	function importMessage($content=null)
	{
		//error_log(__METHOD__.__LINE__.$this->mail_bo->getDraftFolder());

		if (!empty($content))
		{
			//error_log(__METHOD__.__LINE__.array2string($content));
			if ($content['vfsfile'])
			{
				$file = $content['vfsfile'] = array(
					'name' => Vfs::basename($content['vfsfile']),
					'type' => Vfs::mime_content_type($content['vfsfile']),
					'file' => Vfs::PREFIX.$content['vfsfile'],
					'size' => filesize(Vfs::PREFIX.$content['vfsfile']),
				);
			}
			else
			{
				$file = $content['uploadForImport'];
			}
			$destination = $content['FOLDER'];

			if (stripos($destination,self::$delimiter)!==false) list($icServerID,$destination) = explode(self::$delimiter,$destination,2);
			if ($icServerID && $icServerID != $this->mail_bo->profileID)
			{
				//error_log(__METHOD__.__LINE__.' change Profile to ->'.$icServerID);
				$this->changeProfile($icServerID);
			}
			//error_log(__METHOD__.__LINE__.self::$delimiter.array2string($destination));
			$importID = Mail::getRandomString();
			$importFailed = false;
			try
			{
				$rowId = $this->importHandler()->importMessageToFolder($file,$destination,$importID);
			    $linkData = array
			    (
					'id' => $rowId,
			    );
			}
			catch (Api\Exception\WrongUserinput $e)
			{
					$importFailed=true;
					$content['msg']		= $e->getMessage();
			}
			if (!$importFailed)
			{
				Api\Json\Response::get()->call('egw.open', $linkData['id'], 'mail', 'view');
				Api\Json\Response::get()->call('window.close');
				return;
			}
		}
		if (!is_array($content)) $content = array();
		if (empty($content['FOLDER']))
		{
			$draft = $this->mail_bo->getDraftFolder();
			// was preg_match($draft, "/::/") (pattern/subject swapped - $draft is virtually never
			// a valid regex pattern) wrapped in an (array) cast, both pre-existing since this was
			// still class.mail_ui.inc.php - the swapped call is always false (or a raw PHP warning
			// for a $draft containing regex-special characters), so this always took the "add our
			// own profileID::" branch regardless of whether $draft already had one; harmless by
			// accident, since that's the correct branch for the common "no prefix yet" case
			// anyway. The (array) cast was not harmless though: FOLDER is a single (non-multiple)
			// et2-select, so wrapping its string value in a one-element array (found live
			// 2026-09-08: the widget rendered with nothing selected at all, worse once FOLDER
			// stopped having any eagerly-fetched sel_options to coincidentally paper over it -
			// see this method's own docblock below) broke the value outright rather than just
			// mis-picking a branch that usually didn't matter.
			$content['FOLDER'] = preg_match("/::/", $draft) ? $draft : $this->mail_bo->profileID.'::'.$draft;
		}
		if (empty($content['mailaccount']))
		{
			$content['mailaccount'] = $this->mail_bo->profileID;
		}
		// FOLDER's own et2-select already lazy-loads its options client-side via its searchUrl
		// attribute (importMessage.xet: searchUrl="app.mail.searchFolder", a client-side JMAP
		// search - MailApp.searchFolder()/folderTree.ts's buildMailboxPaths(), see
		// doc/ai/projects/mail-folder-tree-jmap.md) - eagerly pre-populating sel_options['FOLDER']
		// here was redundant and forced a live IMAP connect on every render of this form, even
		// before the user has selected a file to import. Originally misdiagnosed as "a transient
		// IMAP hiccup" (2026-09-08); actually a reproducible failure for any JMAP/Stalwart
		// account, since Compose::ajax_searchFolder() (the old searchUrl target) has no JMAP data
		// source at all - fixed by moving the search itself client-side instead of just removing
		// this eager call. compose.xet's own folder select uses the same searchUrl-only pattern
		// with no eager sel_options in Compose.php at all.
		//
		// mailaccount's own sel_options ARE built eagerly here though (unlike FOLDER) - it's a
		// short, purely config-derived list (Mail\Account::search(true, false), no live IMAP
		// connect - same "is_imap(false)" call Compose::ajax_getComposeToolbarData() already uses
		// for its own mailaccount list), not per-request IMAP data. Added 2026-09-08 (ralf's
		// report): with more than one account configured, importMessage.xet's FOLDER search had
		// no way to tell the user which account a given result belonged to, or let them pick a
		// different one - searchFolder() (mail/js/app.ts) already prefers a sibling 'mailaccount'
		// widget's value over the ActiveProfileID preference fallback once one exists. One row
		// per ACCOUNT (not per identity, unlike compose.xet's own mailaccount select) - which
		// identity sends isn't meaningful for "which account to file this message into". Same
		// label format as the folder tree's own account root nodes (EGroupware\Mail\Ui\Tree::
		// getAccountsRootNode()) so an account reads the same way here as it already does there.
		$sel_options = array('mailaccount' => array());
		foreach (Mail\Account::search(true, false) as $acc_id => $account)
		{
			if (!$account->is_imap(false)) continue;
			$sel_options['mailaccount'][$acc_id] = Compose::getIdentityName(
				Mail\Account::identity_name($account, true, $GLOBALS['egw_info']['user']['account_id'], true));
		}

		$etpl = new Etemplate('mail.importMessage');
		$etpl->setElementAttribute('uploadForImport','onFinish','app.mail.uploadForImport');
		$etpl->exec('mail.EGroupware\\Mail\\Ui.importMessage',$content,$sel_options,array(),array(),2);
	}

	/**
	 * @param array $formData Array with information of name, type, file and size; file is required,
	 *                               name, type and size may be set here to meet the requirements
	 *						Example: $formData['name']	= 'a_email.eml';
	 *								 $formData['type']	= 'message/rfc822';
	 *								 $formData['file']	= 'vfs://default/home/leithoff/a_email.eml';
	 *								 $formData['size']	= 2136;
	 * @param string $mode mode to open ImportedMessage display and edit are supported
	 * @return void
	 */
	function importMessageFromVFS2DraftAndDisplay($formData='',$mode='display')
	{
		$this->importHandler()->importMessageFromVFS2DraftAndDisplay($formData, $mode);
	}

	/**
	 * loadEmailBody
	 *
	 * @param string _messageID UID
	 *
	 * @return xajax response
	 */
	function loadEmailBody($_messageID=null,$_partID=null,$_htmloptions=null)
	{
		$this->messageDisplayHandler()->loadEmailBody($_messageID, $_partID, $_htmloptions);
	}

	/**
	 * Envelope (From/To/Cc/Bcc/Subject/Date) of a message/rfc822 sub-part - see
	 * MessageDisplayHandler::fetchMessagePartEnvelope()'s own docblock.
	 *
	 * @param string $_messageID the CONTAINING message's own row id
	 * @param string $_partID the attached message/rfc822 sub-part's mime id
	 */
	function ajax_fetchMessagePartEnvelope($_messageID, $_partID)
	{
		Api\Json\Response::get()->data($this->messageDisplayHandler()->fetchMessagePartEnvelope($_messageID, $_partID));
	}

	/**
	 * ajax_setFolderStatus - its called via json, so the function must start with ajax (or the class-name must contain ajax)
	 * gets the counters and sets the text of a treenode if needed (unread Messages found)
	 * @param array $_folder folders to refresh its unseen message counters
	 * @return nothing
	 */
	function ajax_setFolderStatus($_folder, $force_change = false)
	{
		$this->folderHandler()->setFolderStatus($_folder, $force_change);
	}

	/**
	 * ResolveWinmail fetches the encoded attachments
	 * from winmail.dat and will response expected structure back
	 * to client in order to display them.
	 *
	 * $_partId/$_blobId (2026-09-02): the specific TNEF attachment's own partId/blobId, when the
	 * client already found it itself via MailJmap.fetchAttachmentsMetadata() (mail/js/jmap.ts) -
	 * see AttachmentJmap::resolveWinmailJmap()'s own docblock. Both must be given together (a
	 * classic/mixed-account row falls through to the classic resolveAttachmentsBlock() path either
	 * way, which has no use for either).
	 *
	 * @param type $_rowid row id from nm
	 * @param ?string $_partId
	 * @param ?string $_blobId
	 *
	 */
	function ajax_resolveWinmail ($_rowid, $_partId=null, $_blobId=null)
	{
		$response = Api\Json\Response::get();

		$attachments = AttachmentJmap::resolveWinmailJmap($_rowid, $_partId, $_blobId) ?? $this->attachmentHandler()->resolveAttachmentsBlock($_rowid);
		if (!empty($attachments))
		{
			$response->data($attachments);
		}
		else
		{
			$response->call('egw.message', lang('Can not resolve the winmail.dat attachment!'));
		}
	}

	/**
	 * Ticket #129011: recover the real HTML body from a TNEF/winmail.dat attached alongside a
	 * normal message - see AttachmentJmap::resolveWinmailBodyJmap()'s own docblock
	 *
	 * @param string $_rowid
	 * @param string $_blobId the TNEF attachment's own blobId
	 * @return void {string|null} sanitized HTML, or null if not recoverable
	 */
	function ajax_resolveWinmailBody($_rowid, $_blobId)
	{
		Api\Json\Response::get()->data(AttachmentJmap::resolveWinmailBodyJmap($_rowid, $_blobId));
	}


	/**
	 * Fetch the attachmentsBlock for a single row on demand
	 *
	 * Rows fetched via client-side JMAP (see mail/js/jmap.ts and mail/src/JmapShim.php) only
	 * carry a "does it have attachments" flag, not a resolved attachmentsBlock - building that
	 * needs a server-side download token (Link::set_data(), see createAttachmentBlock()), which
	 * isn't something the JMAP metadata alone can provide. The preview panel (app.ts's
	 * preview()) calls this on demand, once, for whichever single row is being previewed.
	 *
	 * $_attachments (2026-09-02 follow-up): the RFC 8621 EmailBodyPart[] the client already
	 * fetched itself via MailJmap.fetchAttachmentsMetadata() - when given, AttachmentJmap::
	 * resolveAttachmentsJmap() skips its own now-redundant Email/get round trip. renderMessageInto()
	 * (mail/js/app.ts) only ever passes the NON-TNEF attachments here, having already routed any
	 * TNEF/winmail.dat entry to ajax_resolveWinmail() above instead - see its own docblock.
	 *
	 * $_partID (ticket #125561 follow-up): the "view" popup's own message/rfc822 sub-part
	 * (renderMessageInto()'s own partID param) - resolveAttachmentsJmap() never resolves this
	 * itself (see its own docblock), only passes a given $_attachments through; without one (a
	 * local-shim account, or any client-side failure) this falls through to resolveAttachmentsBlock(),
	 * which does (Api\Mail::getMessageAttachments($uid, $partID) - a real IMAP sub-part structure
	 * fetch, found live 2026-12-03 to time out entirely for a large nested message against a real
	 * JMAP-native/Stalwart row). renderMessageInto() now fetches $_attachments for THIS case too,
	 * via MailJmap.fetchAttachmentsMetadataForPart() (RFC 8621 Email/parse), the same way it
	 * already does for the non-partID case above.
	 *
	 * @param string $_rowid row id from nm
	 * @param ?array $_attachments
	 * @param ?string $_partID
	 * @return void
	 */
	function ajax_fetchAttachments($_rowid, $_attachments=null, $_partID=null)
	{
		Api\Json\Response::get()->data([
			'attachmentsBlock' => AttachmentJmap::resolveAttachmentsJmap($_rowid, $_partID, false, $_attachments) ?? $this->attachmentHandler()->resolveAttachmentsBlock($_rowid, $_partID),
		]);
	}

	/**
	 * Re-parse a raw From/To/Cc/Bcc header via Api\Mail::parseAddressList(), for a real JMAP
	 * server's (eg. Stalwart's) own address-list parsing to fall back to, on-demand, when its
	 * result looks broken.
	 *
	 * Real JMAP servers parse From/To/Cc/Bcc themselves - EGroupware never sees the raw header
	 * for those accounts (mail/js/jmap.ts talks to them directly from the browser, bypassing PHP
	 * entirely, see MailJmap.ensureToken()). If that server's own parser isn't RFC 2047-aware
	 * (a sending MUA's malformed encoded-word can contain a literal, unencoded comma inside a
	 * quoted display name - valid per RFC 2047, but breaks a naive comma-split), the resulting
	 * address list comes back with an entry either missing its email address, or with a valid
	 * email but a backslash/quote-mangled display name - MailJmap.email2row()'s
	 * suspectAddressFields detects exactly those shapes client-side and calls this endpoint,
	 * requesting the raw header itself (JMAP header:X, RFC 8621 4.1.3's default "Raw" form) as a
	 * one-off repair, instead of doing this for every message regardless of whether its
	 * addresses actually need it.
	 *
	 * The local IMAP shim doesn't need this at all - JmapImap::addressListFromHeader() already
	 * re-parses raw headers server-side unconditionally, for every message, since it's already
	 * making a local IMAP round-trip either way.
	 *
	 * @param string $_header raw (still RFC 2047-encoded, un-decoded) header value, eg.
	 *  'Jane Doe <jane@example.com>, "Example Corp, Consulting" <info@example.com>'
	 * @return void
	 */
	function ajax_parseAddressList($_header)
	{
		Api\Json\Response::get()->data(AttachmentJmap::parseAddressList((string)$_header));
	}

	/**
	 * Fetch a single row's full header/address/attachment detail, shaped exactly like
	 * preview() / MailApp.renderMessageInto() (mail/js/app.ts) expect - the same fields
	 * email2row() (mail/js/jmap.ts) produces for list rows.
	 *
	 * Fallback for the "view" popup (mail_ui::displayMessage()) when window.opener's row cache
	 * isn't available - a bookmarked/direct link, or the opener window was closed. The normal,
	 * zero-extra-round-trip case reuses the opener's already-fetched row instead of calling this.
	 *
	 * @param string $_rowid row id from nm
	 * @return void
	 */
	function ajax_fetchMessageDetails($_rowid)
	{
		Api\Json\Response::get()->data($this->attachmentHandler()->fetchMessageDetails($_rowid));
	}

	/**
	 * JMAP-native S/MIME/TNEF body resolution for MailJmap.fetchBody()'s client-first fast path -
	 * doc/ai/projects/mail-compose-jmap-migration.md's "read-side extraction" follow-up
	 * (2026-08-31). Lean JSON counterpart of MessageDisplayHandler::tryJmapNativeSpecialCase()
	 * (the classic full-page iframe route). `$_passphrase` (2026-09-01 follow-up) - see
	 * MessageDisplayHandler::resolveSpecialCaseBody()'s own docblock for why the classic path's
	 * passphrase-prompt fallback isn't usable for a Stalwart-opaque-id row; a still-needed
	 * passphrase now shapes a distinct {needsPassphrase, message} response instead, same
	 * convention ajax_smimeEncryptEmailProperties() already uses on the send side.
	 *
	 * @param string $_rowid
	 * @param string|null $_htmlOptions
	 * @param string|null $_passphrase
	 * @param int|null $_passExpMinutes how long to remember $_passphrase for, explicit (see
	 *  resolveSpecialCaseBody()'s own docblock for why not the 'smime_pass_exp' preference)
	 * @return void
	 */
	function ajax_resolveSpecialCaseBody($_rowid, $_htmlOptions=null, $_passphrase=null, $_passExpMinutes=null)
	{
		try
		{
			$result = $this->messageDisplayHandler()->resolveSpecialCaseBody($_rowid, (string)$_htmlOptions, (string)$_passphrase,
				$_passExpMinutes !== null ? (int)$_passExpMinutes : 10);
			Api\Json\Response::get()->data($result);
		}
		catch (Mail\Smime\PassphraseMissing $e)
		{
			Api\Json\Response::get()->data(['needsPassphrase' => true, 'message' => $e->getMessage()]);
		}
	}

	/**
	 * S/MIME sign/encrypt an about-to-be-sent/saved message's body - doc/ai/projects/
	 * mail-compose-jmap-migration.md's Step 6 (send-side S/MIME, 2026-08-31 follow-up). See
	 * JmapImap::smimeEncryptEmailProperties()'s own docblock for the design; this just wires it to
	 * a blob upload (AttachmentJmap::uploadBlobBytes(), same backend-uniform scheme) so the client
	 * gets back a plain blobId to swap into Email/set's bodyStructure in place of the multipart
	 * structure it would otherwise build.
	 *
	 * @param string $_accId numeric acc_id, as a string (JmapImap's own dispatch() convention)
	 * @param array $_email JMAP-shaped Email properties (same shape Email/set 'create' takes)
	 * @param string $_type Mail\Smime::TYPE_SIGN|TYPE_ENCRYPT|TYPE_SIGN_ENCRYPT
	 * @param string|null $_passphrase falls back to the session-cached passphrase if not given
	 * @param int|null $_passExpMinutes how long to remember $_passphrase for, explicit (see
	 *  JmapImap::smimeEncryptEmailProperties()'s own docblock for why not the 'smime_pass_exp'
	 *  preference)
	 * @return void {blobId, type} on success; {needsPassphrase: true, message} if the sender's own
	 *  S/MIME passphrase still needs prompting (same message compose's existing smimePassDialog()
	 *  already shows); or {error: message} for anything else (no certificate found, ...)
	 */
	function ajax_smimeEncryptEmailProperties($_accId, array $_email, $_type, $_passphrase=null, $_passExpMinutes=null)
	{
		$response = Api\Json\Response::get();
		try
		{
			$result = JmapImap::smimeEncryptEmailProperties($_accId, $_email, $_type, (string)$_passphrase,
				$_passExpMinutes !== null ? (int)$_passExpMinutes : 10);
			// TYPE_SIGN (see smimeEncryptEmailProperties()'s own docblock): $result['raw'] is the
			// WHOLE raw message, not just a body entity - uploaded with a whole-message type so the
			// client knows to create/send it via Email/import instead of the {type, blobId}
			// bodyStructure swap the 'type' shape below uses
			$blobId = AttachmentJmap::uploadBlobBytes($_accId, $result['raw'], !empty($result['whole']) ? 'message/rfc822' : $result['type']);
			if (!$blobId)
			{
				throw new Api\Exception('Failed to store the signed/encrypted message');
			}
			$response->data(!empty($result['whole']) ?
				['blobId' => $blobId, 'whole' => true] :
				['blobId' => $blobId, 'type' => $result['type']]);
		}
		catch (Mail\Smime\PassphraseMissing $e)
		{
			$response->data(['needsPassphrase' => true, 'message' => $e->getMessage()]);
		}
		catch (\Exception $e)
		{
			_egw_log_exception($e);
			$response->data(['error' => $e->getMessage()]);
		}
	}

	/**
	 * Bootstrap payload for client-side direct JMAP access
	 *
	 * @param int|null $icServerID profile / server ID, defaults to the active profile
	 * @return nothing values for keys "sessionUrl", "accountId", "access_token", "expires_in", or null
	 */
	public static function ajax_jmapBootstrap($icServerID=null)
	{
		ProfileHandler::jmapBootstrap($icServerID);
	}

	/**
	 * Find or create a persisted identity for a Stalwart group/shared mailbox - see
	 * Mail\Account::groupIdentity()'s own docblock for the full "prefer an existing one, only
	 * create if none exists yet" contract this implements.
	 *
	 * Returns the same RFC 8621 Identity shape (name/email/textSignature/htmlSignature, already
	 * merge-resolved + HTML-to-text converted) a real account's own identity gets from
	 * Api\Mail\Jmap\Identity::synthesize() - identityObject() is reused directly rather than
	 * duplicating its signature-merge/convert logic; $standardIdentId is passed as '' since a
	 * group has no "standard identity" concept to match against.
	 *
	 * Called via egw.request() from MailJmap.getPinnedSharedMailboxIdentities() (mail/js/jmap.ts) -
	 * its name must start with ajax (or the class-name must contain ajax), see
	 * ajax_changeProfile()'s own comment on that same convention.
	 *
	 * @param string $email the group/shared mailbox's own address
	 */
	public static function ajax_groupIdentity(string $email)
	{
		$identity = Mail\Account::groupIdentity($email);
		Api\Json\Response::get()->data($identity ? Api\Mail\Jmap\Identity::identityObject($identity, '') : null);
	}

	/**
	 * empty changeProfile - its called via json, so the function must start with ajax (or the class-name must contain ajax)
	 *
	 * Made static to NOT call __construct, as it would connect to old server, before going to new one
	 *
	 * @param int $icServerID New profile / server ID
	 * @param bool $getFolders The client needs the folders for the profile
	 * @return nothing
	 */
	public static function ajax_changeProfile($icServerID, $getFolders = true, $exec_id=null)
	{
		$response = Api\Json\Response::get();

		$previous_id = (int)$GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID'];

		if ($icServerID && $icServerID != $previous_id)
		{
			$mail_ui = new self(false);	// do NOT run constructor, as we call changeProfile anyway
			try
			{
				$mail_ui->changeProfile($icServerID);
				// if we have an eTemplate exec_id, also send changed actions
				if ($exec_id && ($actions = $mail_ui->get_actions()))
				{
					$response->generic('assign', array(
						'etemplate_exec_id' => $exec_id,
						'id' => 'nm',
						'key' => 'actions',
						'value' => $actions,
					));
				}
				// re-send the search-type options for the NEWLY active account (found live
				// 2026-09-09, ralf: switching from a Stalwart to a Dovecot/shim account left the
				// "All folders" search-type still selected/offered - this was the only account-
				// switch entrypoint (ajax_refreshFilters() is a *different*, not-called-here
				// method), so supportsAllFoldersSearch()'s own gating never actually ran on a
				// profile switch. app.mail.refreshCatIdOptions() already resets the dropdown to
				// quicksearch by itself whenever the current selection isn't in the new list, so
				// this alone is enough - no new client-side logic needed.
				if (!$mail_ui->supportsAllFoldersSearch())
				{
					unset($mail_ui->searchTypes['all']);
				}
				$response->call('app.mail.refreshCatIdOptions', $mail_ui->searchTypes);
			}
			catch (\Exception $e) {
				self::callWizard($e->getMessage(),true, 'error');
			}
		}
		else
		{
			$mail_ui = new self(true);	// run constructor
		}
	}

	/**
	 * ajax_refreshVacationNotice - its called via json, so the function must start with ajax (or the class-name must contain ajax)
	 *	Note: only the activeProfile VacationNotice is refreshed
	 * @param int $icServerID profileId / server ID to work on; may be empty -> then activeProfile is used
	 *						if other than active profile; nothing is done!
	 * @return nothing
	 */
	public static function ajax_refreshVacationNotice($icServerID=null)
	{
		//Get vacation from cache if it's available
		$cachedVacations = Api\Cache::getCache(Api\Cache::INSTANCE, 'email', 'vacationNotice'.$GLOBALS['egw_info']['user']['account_lid']);
		$vacation = $cachedVacations[$icServerID];

		if (!$vacation)
		{
			try
			{
				// Create mail app object
				$mail = new self();

				if (empty($icServerID)) $icServerID = $mail->Mail->profileID;
				if ($icServerID != $mail->Mail->profileID) return;

				$vacation = $mail->gatherVacation($cachedVacations);
			} catch (\Exception $e) {
				$vacation=false;
				error_log(__METHOD__.__LINE__." ".$e->getMessage());
				unset($e);
			}
		}

		if($vacation) {
			if (is_array($vacation) && ($vacation['status'] == 'on' || $vacation['status']=='by_date'))
			{
				$refreshData['vacationnotice'] = lang('Vacation notice is active');
				$refreshData['vacationrange'] = ($vacation['status'] == 'by_date' ? Api\DateTime::to($vacation['start_date'], true) . ($vacation['end_date'] > $vacation['start_date'] ? '->' . Api\DateTime::to($vacation['end_date'] + 24 * 3600 - 1, true) : '') : '');
				if($vacation['status'] == 'by_date' && $vacation['end_date'] + 24 * 3600 < time())
				{
					$refreshData = null;
				}
			}
		}
		if ($vacation==false)
		{
			$refreshData = null;
		}
		$response = Api\Json\Response::get();
		$response->call('app.mail.refreshVacationNotice',$refreshData);
	}

	/**
	 * ajax_refreshFilters - its called via json, so the function must start with ajax (or the class-name must contain ajax)
	 *	Note: only the activeProfile Filters are refreshed
	 * @param int $icServerID profileId / server ID to work on; may be empty -> then activeProfile is used
	 *						if other than active profile; nothing is done!
	 * @return nothing
	 */
	function ajax_refreshFilters($icServerID=null)
	{
		//error_log(__METHOD__.__LINE__.array2string($icServerId));
		if (empty($icServerID)) $icServerID = $this->mail_bo->profileID;
		if (is_null(Mail::$supportsORinQuery) || !isset(Mail::$supportsORinQuery[$this->mail_bo->profileID]))
		{
			Mail::$supportsORinQuery = Api\Cache::getCache(Api\Cache::INSTANCE,'email','supportsORinQuery'.trim($GLOBALS['egw_info']['user']['account_id']), null, array(), 60*60*10);
			if (!isset(Mail::$supportsORinQuery[$this->mail_bo->profileID])) Mail::$supportsORinQuery[$this->mail_bo->profileID]=true;
		}
		if (!Mail::$supportsORinQuery[$this->mail_bo->profileID])
		{
			unset($this->searchTypes['']);
			unset($this->searchTypes['quickwithcc']);
		}
		if (!$this->supportsAllFoldersSearch())
		{
			unset($this->searchTypes['all']);
		}
		if ($this->supportsKeywords())
		{
			$this->statusTypes = array_merge($this->statusTypes,array(
				'keyword1'	=> 'important',//lang('important'),
				'keyword2'	=> 'job',	//lang('job'),
				'keyword3'	=> 'personal',//lang('personal'),
				'keyword4'	=> 'to do',	//lang('to do'),
				'keyword5'	=> 'later',	//lang('later'),
			), self::customLabelStatusTypes());
		}
		else
		{
			$keywords = array_merge(
				array('keyword1','keyword2','keyword3','keyword4','keyword5'),
				array_keys(self::customLabelStatusTypes())
			);
			foreach($keywords as &$k)
			{
				if (array_key_exists($k,$this->statusTypes)) unset($this->statusTypes[$k]);
			}
		}

		$response = Api\Json\Response::get();
		$response->call('app.mail.refreshCatIdOptions',$this->searchTypes);
		$response->call('app.mail.refreshFilterOptions',$this->statusTypes);
		$response->call('app.mail.refreshFlagFilterOptions', $this->flagFilterOptions());
		$response->call('app.mail.refreshFilter2Options',array(''=>lang('No Sneak Preview in list'),1=>lang('Sneak Preview in list')));

	}

	/**
	 * This function asks quota from IMAP server and makes the
	 * result as JSON response to send it to mail_sendQuotaDisplay
	 * function in client side.
	 *
	 * @param string $icServerID = null
	 *
	 */
	function ajax_refreshQuotaDisplay($icServerID=null)
	{
		Api\Translation::add_app('mail');
		if (is_null($icServerID)) $icServerID = $this->mail_bo->profileID;
		$rememberServerID = $this->mail_bo->profileID;
		try
		{
			// try JMAP first, so we don't pay for a classic IMAP connect+examine round-trip
			// (and its occasional flakiness) just to display quota on a JMAP-native account
			$quota = $this->jmapQuota($icServerID);
			if ($quota === null)
			{
				if ($icServerID && $icServerID != $this->mail_bo->profileID)
				{
					$this->changeProfile($icServerID);
				}
				$quota = $this->mail_bo->getQuotaRoot();
			}
		} catch (\Exception $e) {
			$quota['limit'] = 'NOT SET';
			error_log(__METHOD__.__LINE__." ".$e->getMessage());
			unset($e);
		}

		if($quota !== false && $quota['limit'] != 'NOT SET') {
			$quotainfo = ProfileHandler::quotaDisplay($quota['usage'], $quota['limit']);
			$quotaMin = ceil($quotainfo['freespace']/pow(1024, 2));
			$quota_limit_warning = isset(mail::$mailConfig['quota_limit_warning']) ? mail::$mailConfig['quota_limit_warning'] : 30;
			$content = array (
				'quota'				=> $quotainfo['text'],
				'quotainpercent'	=> (string)$quotainfo['percent'],
				'quotaclass'		=> $quotainfo['class'],
				'quotanotsupported'	=> "",
				'profileid'			=> $icServerID,
				'quotawarning'		=> $quotaMin <  $quota_limit_warning ? true : false,
				'quotafreespace'	=> Mail::show_readable_size($quotainfo['freespace'])
			);
		}
		else
		{
			$content = array (
				'quota'				=> lang("Quota not provided by server"),
				'quotaclass'		=> "mail_DisplayNone",
				'quotanotsupported'	=> "mail_DisplayNone"
			);
		}
		if ($rememberServerID != $this->mail_bo->profileID)
		{
			try
			{
				$this->changeProfile($rememberServerID);
			} catch (\Exception $e) {
				unset($e);
			}
		}
		$response = Api\Json\Response::get();
		$response->call('app.mail.setQuotaDisplay',array('data'=>$content));
	}

	/**
	 * Try to get quota via the JMAP Quota extension, without touching the classic IMAP
	 * connection/profile machinery at all - avoids ajax_refreshQuotaDisplay() paying for a
	 * classic IMAP connect+examine round-trip (and its occasional flakiness/latency) just to
	 * display quota on a JMAP-native (Stalwart) account.
	 *
	 * @param string|int $icServerID
	 * @return array|null with keys "usage"/"limit" in KB (same shape/units as
	 *  Api\Mail::getQuotaRoot()), or null if not applicable (not a JMAP account, server doesn't
	 *  advertise the Quota extension, or no account-level "octets" quota found) - the caller
	 *  falls back to the classic path unchanged in that case
	 */
	private function jmapQuota($icServerID) : ?array
	{
		try
		{
			$icServer = Mail::getInstance(false, $icServerID, true, false, true)->icServer;
			if (!$icServer instanceof ImapJmap)
			{
				return null;
			}
			if (($list = $icServer->jmapClient()->getQuota()) === null)
			{
				return null;   // server does not support the JMAP Quota extension
			}
			foreach ($list as $q)
			{
				if (($q['resourceType'] ?? null) === 'octets' && ($q['scope'] ?? 'account') === 'account')
				{
					return ['usage' => (int)round($q['used'] / 1024), 'limit' => (int)round($q['hardLimit'] / 1024)];
				}
			}
			return null;
		}
		catch (\Exception $e)
		{
			error_log(__METHOD__.'() failed, falling back to classic IMAP quota: '.$e->getMessage());
			return null;
		}
	}

	/**
	 * Empty spam/junk folder
	 *
	 * @param string $icServerID id of the server to empty its junkFolder
	 * @param string $selectedFolder seleted(active) folder by nm filter
	 * @param ?string $clickedFolder (ticket #128801) see MessageActionHandler::emptySpam()
	 * @return nothing
	 */
	function ajax_emptySpam($icServerID, $selectedFolder, $clickedFolder=null)
	{
		$this->messageActionHandler()->emptySpam($icServerID, $selectedFolder, $clickedFolder);
	}

	/**
	 * Empty trash folder
	 *
	 * @param string $icServerID id of the server to empty its trashFolder
	 * @param string $selectedFolder seleted(active) folder by nm filter
	 * @param ?string $clickedFolder (ticket #128801) see MessageActionHandler::emptyTrash()
	 * @return nothing
	 */
	function ajax_emptyTrash($icServerID, $selectedFolder, $clickedFolder=null)
	{
		$this->messageActionHandler()->emptyTrash($icServerID, $selectedFolder, $clickedFolder);
	}

	/**
	 * sendMDN, ...
	 *
	 * @param array _messageList list of UID's
	 *
	 * @return nothing
	 */
	function ajax_sendMDN($_messageList)
	{
		$this->messageActionHandler()->sendMDN($_messageList);
	}

	/**
	 * flag messages as read, unread, flagged, ...
	 *
	 * @param string _flag name of the flag
	 * @param array _messageList list of UID's
	 * @param bool _sendJsonResponse tell fuction to send the JsonResponse
	 *
	 * @return xajax response
	 */
	function ajax_flagMessages($_flag, $_messageList, $_sendJsonResponse=true)
	{
		$this->messageActionHandler()->flagMessages($_flag, $_messageList, $_sendJsonResponse);
	}

	/**
	 * delete messages
	 *
	 * @param array _messageList list of UID's
	 * @param string _forceDeleteMethod - method of deletion to be enforced
	 * @return xajax response
	 */
	function ajax_deleteMessages($_messageList,$_forceDeleteMethod=null)
	{
		$this->messageActionHandler()->deleteMessages($_messageList, $_forceDeleteMethod);
	}

	/**
	 * copy messages
	 *
	 * @param array _folderName target folder
	 * @param array _messageList list of UID's
	 * @param string _copyOrMove method to use copy or move allowed
	 * @param string _move2ArchiveMarker marker to indicate if a move 2 archive was triggered
	 * @param boolean _return if true the function will return the result instead of
	 * responding to client
	 *
	 * @return xajax response
	 */
	function ajax_copyMessages($_folderName, $_messageList, $_copyOrMove='copy', $_move2ArchiveMarker='_', $_return = false)
	{
		return $this->messageActionHandler()->copyMessages($_folderName, $_messageList, $_copyOrMove, $_move2ArchiveMarker, $_return);
	}


	/**
	 * Main function to handle folder management dialog
	 *
	 * Tree population and folder deletion are handled entirely client-side via JMAP
	 * (MailApp.folderManagementLoad()/folderManagementDeleteOne(), mail/js/app.ts) - no
	 * server-rendered seed needed, and no classic fallback either (dropped 2026-09-08, matching
	 * every other JMAP surface in this app) - see subscription()'s own comment / EGroupware\Mail\
	 * Ui\Tree's docblock for why. folderManagementLoad() shows an error leaf in the (empty) tree
	 * on failure instead.
	 *
	 * @param array $content content of dialog
	 */
	function folderManagement (array $content = null)
	{
		$dtmpl = new Etemplate('mail.folder_management');
		$profileID = $_GET['acc_id']? $_GET['acc_id']: $content['acc_id'];

		if (!is_array($content))
		{
			$content = array ('acc_id' => $profileID);
		}

		$readonlys = array();
		// Preserv
		$preserv = array(
			'acc_id' => $content['acc_id'] // preserve acc id to be used in client-side
		);
		$dtmpl->exec('mail.EGroupware\\Mail\\Ui.folderManagement', $content,$sel_options,$readonlys,$preserv,2);
	}
}