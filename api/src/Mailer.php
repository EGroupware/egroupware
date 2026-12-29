<?php
/**
 * EGroupware API: Sending mail via Horde_Mime_Mail
 *
 * @link http://www.egroupware.org
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage mail
 * @author Ralf Becker <RalfBecker-AT-outdoor-training.de>
 * @version $Id$
 */

namespace EGroupware\Api;

use Horde_Mime_Mail;
use Horde_Mime_Part;
use Horde_Mail_Rfc822_List;
use Horde_Mail_Exception;
use Horde_Mail_Transport;
use Horde_Mail_Transport_Null;
use Horde_Mime_Headers_MessageId;
use Horde_Text_Flowed;
use Horde_Stream;
use Horde_Stream_Wrapper_Combine;
use Horde_Mime_Headers;
use Horde_Mime_Headers_UserAgent;
use Horde_Mime_Headers_Date;
use Horde_Mime_Translation;
/**
 * Sending mail via Horde_Mime_Mail
 *
 * Log mails to log file specified in $GLOBALS['egw_info']['server']['log_mail']
 * or regular error_log for true (can be set either in DB or header.inc.php).
 */
class Mailer extends Horde_Mime_Mail
{
	/**
	 * Mail account used for sending mail
	 *
	 * @var Mail\Account
	 */
	protected $account;

	/**
	 * Recipients a successful send() still could NOT deliver to, address => reason - ticket
	 * #125201 (a real customer, a distribution-list send aborting entirely for everyone because
	 * of one dead domain in a 300-address list). send()'s own catch retries once, excluding
	 * whichever recipients the SMTP server itself rejected (Horde_Smtp_Exception_Recipients,
	 * see its own docblock) - if that retry succeeds, send() returns normally (no exception) and
	 * this is populated instead, so the caller can still tell the user which addresses did NOT
	 * get the message, same information a classic MTA-level bounce email used to carry, just
	 * surfaced immediately instead of arriving later as a separate email.
	 *
	 * Reset at the start of every send() call - always check this AFTER a successful send(), not
	 * merely non-empty from a previous call.
	 *
	 * @var array
	 */
	public $failedRecipients = array();

	/**
	 * Keep a copy of the sent mail in the account's Sent folder, if the transport itself has to store it
	 *
	 * Only Mail\Jmap\Transport uses it: JMAP has to create the mail in a mailbox before submitting it.
	 * Classic SMTP never stores a copy, so callers wanting one (eg. mail compose) append it themselves.
	 *
	 * @var bool
	 */
	protected $saveToSent = false;

	/**
	 * Header / recipients set via Add(Address|Cc|Bcc|Replyto)
	 *
	 * @var Horde_Mail_Rfc822_List
	 */
	protected $to;
	protected $cc;
	protected $bcc;
	protected $replyto;

	/**
	 * Whether _send() (a real send, or getRaw()'s own null-transport fallback) has actually run yet
	 * and therefore synced $this->_headers' Content-Type/MIME-Version/Message-ID/Date/User-Agent
	 * from the base part - see getRaw()'s own docblock for why this can't just check whether $_base
	 * is set: smimeEncrypt() sets it DIRECTLY ($this->_base = $smime->signMIMEPart(...)), bypassing
	 * _send() entirely, so getRaw()'s OLD "does getBasePart() throw" check never caught that case at
	 * all - found live 2026-09-02 via a genuinely double-wrapped sign-only send (JmapImap::
	 * smimeEncryptEmailProperties()'s TYPE_SIGN path calls getRaw() right after smimeEncrypt(), with
	 * no real send() in between): the outgoing message's own top-level headers ended up as
	 * whatever $this->_headers already had (From/To/Subject only - no Content-Type, no Message-ID)
	 * concatenated with the base part's own content with ITS OWN headers suppressed, so mail clients
	 * saw a bare (wrongly implied text/plain) top-level entity whose "body" was the base part's
	 * lower-level content with no Content-Type of its own to make sense of.
	 *
	 * @var bool
	 */
	private $_headersSynced = false;
	/**
	 * Translates between interal Horde_Mail_Rfc822_List attributes and header names
	 *
	 * @var array
	 */
	static $type2header = array(
		'to' => 'To',
		'cc' => 'Cc',
		'bcc' => 'Bcc',
		'replyto' => 'Reply-To',
	);

	/**
	 * Constructor: always throw exceptions instead of echoing errors and EGw pathes
	 *
	 * @param int|Mail\Account|boolean $account =null mail account to use, default use Mail\Account::get_default($smtp=true)
	 *	false: no NOT initialise account and set other EGroupware specific headers, used to parse mails (not sending them!)
	 *	initbasic: return $this
	 * @param int|null $called_for account_id to use as sender, default $GLOBALS[egw_info][user][account_id]
	 */
	function __construct($account=null, ?int $called_for=null)
	{
		// Horde use locale for translation of error messages
		Preferences::setlocale(LC_MESSAGES);

		parent::__construct();
		if ($account === 'initbasic')
		{
			$this->_headers = new Horde_Mime_Headers();
			$this->clearAllRecipients();
			$this->clearReplyTos();
			return;
		}
		if ($account !== false)
		{
			$this->_headers->setUserAgent('EGroupware API '.$GLOBALS['egw_info']['server']['versions']['api']);

			$this->setAccount($account, $called_for);

			$this->is_html = false;

			$this->clearAllRecipients();
			$this->clearReplyTos();

			$this->clearParts();
		}
	}

	/**
	 * Clear all recipients: to, cc, bcc (but NOT reply-to!)
	 */
	function clearAllRecipients()
	{
		// clear all addresses
		$this->clearAddresses();
		$this->clearCCs();
		$this->clearBCCs();
	}

	/**
	 * Set mail account to use for sending
	 *
	 * @param int|Mail\Account|null $account =null mail account to use, default use Mail\Account::get_default($smtp=true)
	 * @param int|null $called_for account_id to use as sender, default $GLOBALS[egw_info][user][account_id]
	 * @throws Exception\NotFound if account was not found (or not valid for current user)
	 */
	function  setAccount($account=null, int $called_for=null)
	{
		if ($account instanceof Mail\Account)
		{
			$this->account = $account;
		}
		else
		{
			if (!($account > 0) && !($account = Mail\Account::get_default(true, true)))	// true = need an SMTP (not just IMAP) account
			{
				throw new Exception\NotFound('SMTP: '.lang('Account not found!'));
			}
			$this->account = Mail\Account::read($account, $called_for);
		}

		try
		{
			$identity = Mail\Account::read_identity($this->account->ident_id, true, null, $this->account);
		}
		catch(Exception $e)
		{
			unset($e);
			error_log(__METHOD__.__LINE__.' Could not read_identity for account:'.$account['acc_id'].' with IdentID:'.$account['ident_id']);
			$identity['ident_email'] = $this->account->ident_email;
			$identity['ident_realname'] = $this->account->ident_realname ? $this->account->ident_realname : $this->account->ident_email;
		}

		// use smpt-username as sender/return-path, if available, but only if it is a full email address
		$sender = empty($this->account->acc_smtp_username) || strpos($this->account->acc_smtp_username, '@') === false ||
			// if both are from the same domain, prefer the identity email over the smtp-username
			explode('@', $identity['ident_email'])[1] === explode('@', $this->account->acc_smtp_username)[1] ?
			$identity['ident_email'] : $this->account->acc_smtp_username;
		$this->addHeader('Return-Path', '<'.$sender.'>', true);

		$this->setFrom($identity['ident_email'], $identity['ident_realname']);
	}

	/**
	 * Set From header
	 *
	 * @param string $address
	 * @param string $personal =''
	 */
	public function setFrom($address, $personal='')
	{
		$this->addHeader('From', self::add_personal($address, $personal));
	}

	/**
	 * Make sure the mail has a sender: header From AND envelope sender (Return-Path)
	 *
	 * Keeps the sender of the mail-account (see setAccount()) and only falls back to $address, if the account has none,
	 * eg. an SMTP-only profile without identity email, which SMTP username is no email address either.
	 * Nowadays SMTP servers commonly reject an empty envelope sender ("<>") and a From not matching the
	 * authenticated account, so we send From and envelope sender with the same address.
	 *
	 * @param string $address fallback sender address
	 * @param string $personal =''  fallback name, only used together with $address
	 */
	public function setFallbackSender(string $address, string $personal='') : void
	{
		$return_path = self::bareAddress($this->getHeader('Return-Path'));
		$from = self::bareAddress($this->getHeader('From'));
		$sender = $return_path ?: ($from ?: $address);

		if ($from === '')
		{
			$this->setFrom($sender, $sender === $address ? $personal : '');
		}
		if ($return_path === '')
		{
			$this->addHeader('Return-Path', '<'.$sender.'>', true);
		}
	}

	/**
	 * Get the bare address (without name and angle brackets) of the first address in a header value
	 *
	 * @param ?string $header eg. "Name <name@example.org>", "<>" or null
	 * @return string '' if there is no address
	 */
	protected static function bareAddress(?string $header) : string
	{
		if (!is_string($header) || trim($header, " \t<>") === '')
		{
			return '';
		}
		try
		{
			foreach(new Horde_Mail_Rfc822_List($header) as $address)
			{
				return (string)$address->bare_address;
			}
		}
		catch (\Exception $e)
		{
			unset($e);
		}
		return '';
	}

	/**
	 * Add one or multiple addresses to To, Cc, Bcc or Reply-To
	 *
	 * @param string|array|Horde_Mail_Rfc822_List $address
	 * @param string $personal ='' only used if $address is a string
	 * @param string $type ='to' type of address to add "to", "cc", "bcc" or "replyto"
	 */
	function addAddress($address, $personal='', $type='to')
	{
		if (!isset(self::$type2header[$type]))
		{
			throw new Exception\WrongParameter("Unknown type '$type'!");
		}
		if ($personal) $address = self::add_personal ($address, $personal);

		// add to our local list
		$this->$type->add($address);

		// add as header
		$this->addHeader(self::$type2header[$type], $this->$type, true);
	}

	/**
	 * Remove all addresses from To, Cc, Bcc or Reply-To
	 *
	 * @param string $type ='to' type of address to add "to", "cc", "bcc" or "replyto"
	 */
	function clearAddresses($type='to')
	{
		$this->$type = new Horde_Mail_Rfc822_List();

		$this->removeHeader(self::$type2header[$type]);
	}

	/**
	 * Get set to addressses
	 *
	 * @param string $type ='to' type of address to add "to", "cc", "bcc" or "replyto"
	 * @param boolean $return_array =false true: return array of string, false: Horde_Mail_Rfc822_List
	 * @return array|Horde_Mail_Rfc822_List supporting arrayAccess and Iterable
	 */
	function getAddresses($type='to', $return_array=false)
	{
		if ($return_array)
		{
			$addresses = array();
			foreach($this->$type as $addr)
			{
				$addresses[] = (string)$addr;
			}
			return $addresses;
		}
		return $this->$type;
	}

	/**
	 * Write Bcc as header for storing in sent or as draft
	 *
	 * Bcc is normally only add to recipients while sending, but not added visible as header.
	 *
	 * This function is should only be called AFTER calling send, or when NOT calling send at all!
	 */
	function forceBccHeader()
	{
		$this->_headers->removeHeader('Bcc');

		// only add Bcc header, if we have bcc's
		if (count($this->bcc))
		{
			$this->_headers->addHeader('Bcc', $this->bcc);
		}
	}

	/**
	 * Add personal part to email address
	 *
	 * @param string $address
	 * @param string $personal
	 * @return string Rfc822 address
	 */
	static function add_personal($address, $personal)
	{
		if (is_string($address) && !empty($personal))
		{
			//if (!preg_match('/^[!#$%&\'*+/0-9=?A-Z^_`a-z{|}~-]+$/u', $personal))	// that's how I read the rfc(2)822
			if ($personal && !preg_match('/^[0-9A-Z -]*$/iu', $personal))	// but quoting is never wrong, so quote more then necessary
			{
				$personal = '"'.str_replace(array('\\', '"'),array('\\\\', '\\"'), $personal).'"';
			}
			$address = ($personal ? $personal.' <' : '').$address.($personal ? '>' : '');
		}
		return $address;
	}

	/**
	 * Add one or multiple addresses to Cc
	 *
	 * @param string|array|Horde_Mail_Rfc822_List $address
	 * @param string $personal ='' only used if $address is a string
	 */
	function addCc($address, $personal=null)
	{
		$this->addAddress($address, $personal, 'cc');
	}

	/**
	 * Clear all cc
	 */
	function clearCCs()
	{
		$this->clearAddresses('cc');
	}

	/**
	 * Add one or multiple addresses to Bcc
	 *
	 * @param string|array|Horde_Mail_Rfc822_List $address
	 * @param string $personal ='' only used if $address is a string
	 */
	function addBcc($address, $personal=null)
	{
		$this->addAddress($address, $personal, 'bcc');
	}

	/**
	 * Clear all bcc
	 */
	function clearBCCs()
	{
		$this->clearAddresses('bcc');
	}

	/**
	 * Add one or multiple addresses to Reply-To
	 *
	 * @param string|array|Horde_Mail_Rfc822_List $address
	 * @param string $personal ='' only used if $address is a string
	 */
	function addReplyTo($address, $personal=null)
	{
		$this->addAddress($address, $personal, 'replyto');
	}

	/**
	 * Clear all reply-to
	 */
	function clearReplyTos()
	{
		$this->clearAddresses('replyto');
	}

	/**
	 * Get set ReplyTo addressses
	 *
	 * @return Horde_Mail_Rfc822_List supporting arrayAccess and Iterable
	 */
	function getReplyTo()
	{
		return $this->replyto;
	}

	/**
	 * Adds an attachment
	 *
	 * "text/calendar; method=..." get automatic detected and added as highest priority alternative
	 *
	 * @param string|resource|array $data Path to the attachment or open file-descriptor or array with values for keys "data", "name" and "type"
	 * @param string $name =null file name to use for the attachment
	 * @param string $type =null content type of the file, incl. parameters eg. "text/plain; charset=utf-8"
	 * @param string $old_type =null used to support phpMailer signature (deprecated)
	 * @return integer part-number
	 * @throws Exception\NotFound if $file could not be opened for reading
	 */
	public function addAttachment($data, $name = null, $type = null, $old_type=null)
	{
		// deprecated PHPMailer::AddAttachment($path, $name = '', $encoding = 'base64', $type = 'application/octet-stream') call
		if ($type === 'base64')
		{
			$type = $old_type;
		}

		if (is_array($data))
		{
			$name = $data['name'] ?? null;
			$type = $data['type'] ?? null;
			$data = $data['data'] ?? null;
		}
		// pass file as resource to Horde_Mime_Part::setContent()
		if (is_resource($data))
		{
			$resource = $data;
		}
		elseif (!($resource = fopen($data, 'r')))
		{
			throw new Exception\NotFound("File '$data' not found!");
		}

		if (empty($type) && !is_resource($data)) $type = Vfs::mime_content_type($data);

		// set "text/calendar; method=*" as alternativ body
		$matches = null;
		if (preg_match('|^text/calendar; method=([^;]+)|i', $type, $matches))
		{
			// NOT setName() here: it also sets Content-Disposition's filename, which implicitly
			// flips an unset disposition to "attachment" (Horde_Mime_Part::setDispositionParameter())
			// - exactly what setAlternativBody() exists to avoid, so a meeting invite keeps showing
			// Accept/Decline instead of a generic file attachment. A plain Content-Type "name="
			// parameter still gives mail clients (and our own JMAP attachment-name lookup,
			// Mail\Jmap\Transport::splitBodyAndAttachments()) a real filename instead of "Unbekannter
			// Part"/"Unknown part" (found live 2026-11-05, ticket #127361 follow-up).
			$name = $name ?: (!is_resource($data) ? Vfs::basename($data) : null);
			$this->setAlternativBody($resource, $type, array_filter(['method' => $matches[1], 'name' => $name]), 'utf-8');
			return;
		}

		$part = new Horde_Mime_Part();
		$part->setType($type);
		// set content-type parameters, which get ignored by setType
		if (preg_match_all('/;\s*([^=]+)=([^;]*)/', $type, $matches))
		{
			foreach($matches[1] as $n => $label)
			{
				$part->setContentTypeParameter($label, $matches[2][$n]);
			}
		}
		$part->setContents($resource);

		// setting name, also sets content-disposition attachment (!), therefore we have to do it after "text/calendar; method=" handling
		if ($name || !is_resource($data)) $part->setName(Vfs::basename($name ?: $data));

		// this should not be necessary, because binary data get detected by mime-type,
		// but at least Cyrus complains about NUL characters
		if (substr($type, 0, 5) != 'text/') $part->setTransferEncoding('base64', array('send' => true));
		$part->setDisposition('attachment');

		return $this->addMimePart($part);
	}

	/**
	 * Adds an embedded image or other inline attachment
	 *
	 * @param string|resource $data Path to the attachment or open file-descriptor
	 * @param string $cid Content ID of the attachment.  Use this to identify
	 *        the Id for accessing the image in an HTML form.
	 * @param string $name Overrides the attachment name.
	 * @param string $type File extension (MIME) type.
	 * @return integer part-number
	 */
	public function addEmbeddedImage($data, $cid, $name = '', $type = 'application/octet-stream')
	{
		// deprecated PHPMailer::AddEmbeddedImage($path, $cid, $name='', $encoding='base64', $type='application/octet-stream') call
		if ($type === 'base64' || func_num_args() == 5)
		{
			$type = func_get_arg(4);
		}

		$part_id = $this->addAttachment($data, $name, $type);
		//error_log(__METHOD__."(".array2string($data).", '$cid', '$name', '$type') added with (temp.) part_id=$part_id");

		$part = $this->_parts[$part_id];
		$part->setDisposition('inline');
		$part->setContentId($cid);

		return $part_id;
	}

	/**
	 * Adds a string or binary attachment (non-filesystem) to the list.
	 *
	 * "text/calendar; method=..." get automatic detected and added as highest priority alternative,
	 * overwriting evtl. existing html body!
	 *
	 * @param string|resource $content String attachment data or open file descriptor
	 * @param string $filename Name of the attachment. We assume that this is NOT a path
	 * @param string $type File extension (MIME) type.
	 * @return int part-number
	 */
	public function addStringAttachment($content, $filename, $type = 'application/octet-stream')
	{
		// deprecated PHPMailer::AddStringAttachment($content, $filename = '', $encoding = 'base64', $type = 'application/octet-stream') call
		if ($type === 'base64' || func_num_args() == 4)
		{
			$type = func_get_arg(3);
		}

		// set "text/calendar; method=*" as alternativ body
		$matches = null;
		if (preg_match('|^text/calendar; method=([^;]+)|i', $type, $matches))
		{
			// see addAttachment()'s own comment: only a Content-Type "name=" param, never setName()
			// (would also set Content-Disposition's filename, implicitly flipping the part to a
			// generic "attachment")
			$this->setAlternativBody($content, $type, array_filter(['method' => $matches[1], 'name' => $filename]), 'utf-8');
			return;
		}

		$part = new Horde_Mime_Part();
		$part->setType($type);
		$part->setCharset('utf-8');
		$part->setContents($content);

		// this should not be necessary, because binary data get detected by mime-type,
		// but at least Cyrus complains about NUL characters
		$part->setTransferEncoding('base64', array('send' => true));
		$part->setName($filename);
		$part->setDisposition('attachment');

		return $this->addMimePart($part);
	}

	/**
	 * Highest/last alternativ body part.
	 *
	 * @var Horde_Mime_Part
	 */
	protected $_alternativBody;

	/**
	 * Sets an alternativ body, eg. text/calendar has highest / last alternativ
	 *
	 * @param string|resource $content
	 * @param string $type eg. "text/calendar"
	 * @param array $parameters =array() eg. array('method' => 'REQUEST'); a 'name' entry becomes
	 *  the part's Content-Type "name=" parameter (NOT Content-Disposition's filename, which would
	 *  implicitly flip the part to an "attachment" - see addAttachment()/addStringAttachment()'s
	 *  own comments)
	 * @param string $charset =null default to $this->_charset="utf-8"
	 */
	function setAlternativBody($content, $type, $parameters=array(), $charset=null)
	{
		$this->_alternativBody = new Horde_Mime_Part();
		$this->_alternativBody->setType($type);
		foreach($parameters as $label => $data)
		{
			$this->_alternativBody->setContentTypeParameter($label, $data);
		}
		$this->_alternativBody->setCharset($charset ? $charset : $this->_charset);
		$this->_alternativBody->setContents($content);
		$this->_base = null;
	}

	/**
	 * Send mail, injecting mail transport from account
	 *
	 * Log mails to log file specified in $GLOBALS['egw_info']['server']['log_mail']
	 * or regular error_log for true (can be set either in DB or header.inc.php).
	 *
     * @param Horde_Mail_Transport $transport =null using transport from mail-account
	 *		specified in construct, or default one, if not specified
     * @param boolean $resend =true allways true in EGroupware!
     * @param boolean $flowed =null send message in flowed text format,
	 *		default null used flowed by default for everything but multipart/encrypted,
	 *		unless disabled in site configuration ("disable_rfc3676_flowed")
	 * * @param array $opts                   Additional options:
     * <pre>
     *   - broken_rfc2231: (boolean) Attempt to work around non-RFC
     *                     2231-compliant MUAs by generating both a RFC
     *                     2047-like parameter name and also the correct RFC
     *                     2231 parameter (@since 2.5.0).
     *                     DEFAULT: false
     *   - encode: (integer) The encoding to use. A mask of self::ENCODE_*
     *             values.
     *             DEFAULT: Auto-determined based on transport driver.
     * </pre>
     *
	 * @throws Exception\NotFound for no smtp account available
	 * @throws Horde_Mime_Exception
	 */

	/**
	 * The FULL effective envelope recipient list _send() would actually use - $this->_recipients
	 * plus the To/Cc header addresses plus Bcc, deduplicated - WITHOUT sending anything. Mirrors
	 * _send()'s own recipient-building block exactly (kept in sync manually, that one can't just
	 * call this - it needs the intermediate $recipients variable itself, not a fresh clone).
	 *
	 * Used by send()'s own retry guard to tell "some recipients rejected, some still good" apart
	 * from "every recipient was rejected" - retrying in the latter case would only replace an
	 * already-detailed rejection with a likely much less clear "no recipients at all" failure.
	 */
	private function effectiveRecipients() : \Horde_Mail_Rfc822_List
	{
		$recipients = clone $this->_recipients;
		foreach (array('to', 'cc') as $header)
		{
			if ($h = $this->_headers[$header])
			{
				$recipients->add($h->getAddressList());
			}
		}
		if (!empty($this->_bcc))
		{
			$recipients->add($this->_bcc);
		}
		$recipients->unique();
		return $recipients;
	}

	/**
	 * Walk an exception's own getPrevious() chain looking for a Horde_Smtp_Exception_Recipients -
	 * see send()'s own docblock for why: Horde_Mime_Part::send()/Horde_Mail_Transport_Smtphorde
	 * wrap it (Horde_Mail_Exception, then Horde_Mime_Exception) before it ever reaches here.
	 */
	private static function findRecipientsException(\Throwable $e) : ?\Horde_Smtp_Exception_Recipients
	{
		for ($current = $e; $current; $current = $current->getPrevious())
		{
			if ($current instanceof \Horde_Smtp_Exception_Recipients)
			{
				return $current;
			}
		}
		return null;
	}

	/**
	 * A Horde_Smtp_Exception_Recipients' own reason text (Horde_Smtp's own $details, the SMTP
	 * server's raw response) usually already names the FIRST rejected address itself (eg.
	 * "<info@example.invalid>: Recipient address rejected: Domain not found") - stripped here,
	 * since send() pairs this SAME reason with EVERY address in ->recipients, not just that first
	 * one. Horde's own library never retains a distinct reason per address beyond the first (see
	 * its RCPT-TO loop, Horde_Smtp::sendMessage()) - reusing this one (admittedly sometimes
	 * imprecise for a 2nd/3rd address) reason for all of them is the best available without
	 * patching that library.
	 */
	private static function describeRecipientsRejection(\Horde_Smtp_Exception_Recipients $e) : string
	{
		$reason = $e->details ?: $e->getMessage();
		return preg_replace('/^<[^>]*>:\s*/', '', $reason);
	}

	/**
	 * Keep a copy of the sent mail in the Sent folder, if the transport has to store it anyway (JMAP)
	 *
	 * Default is false, as with SMTP: notifications or other automatic mails must not end up in the user's Sent folder.
	 *
	 * @param bool $saveToSent
	 * @return $this
	 */
	public function saveToSent(bool $saveToSent=true) : self
	{
		$this->saveToSent = $saveToSent;
		return $this;
	}

	/**
	 * Drop the cached transport of the account, so the next send() opens a new SMTP connection
	 *
	 * Needed to retry after the server limited the number of messages per SMTP session.
	 *
	 * @return $this
	 */
	public function resetTransport() : self
	{
		$this->account?->resetSmtpTransport();
		return $this;
	}

	function send($transport=null, $resend=true, $flowed=null, array $opts = array())
	{
		unset($resend);	// parameter is not used, but required by function signature

		$this->failedRecipients = array();

		if (!($message_id = $this->getHeader('Message-ID')) &&
			class_exists('Horde_Mime_Headers_MessageId'))	// since 2.5.0
		{
			self::checkSetRequiredHeaders($this->_headers);
		}
		$body_sha1 = null;	// skip sha1, it requires whole mail in memory, which we traing to avoid now

		// Smime sign needs to be 7bit encoded to avoid any changes during the transportation
		if ($this->_base && $this->_base->getMetadata('X-EGroupware-Smime-signed')) $opts['encode'] = Horde_Mime_Part::ENCODE_7BIT;

		$mail_id = Hooks::process(array(
			'location' => 'send_mail',
			'subject' => $subject=$this->getHeader('Subject'),
			'from' => $this->getHeader('Return-Path') ? $this->getHeader('Return-Path') : $this->getHeader('From'),
			'to' => $to=$this->getAddresses('to', true),
			'cc' => $cc=$this->getAddresses('cc', true),
			'bcc' => $bcc=$this->getAddresses('bcc', true),
			'body_sha1' => $body_sha1,
			'message_id' => (string)$message_id,
		), array(), true);	// true = call all apps

		// check if we are sending an html mail with inline images
		if (!empty($this->_htmlBody) && count($this->_parts))
		{
			$related = null;
			foreach($this->_parts as $n => $part)
			{
				if ($part->getDisposition() == 'inline' && $part->getContentId())
				{
					// we need to send a multipart/related with html-body as first part and inline images as further parts
					if (!isset($related))
					{
						$related = new Horde_Mime_Part();
						$related->setType('multipart/related');
						$related[] = $this->_htmlBody;
						$this->_htmlBody = $related;
					}
					$related[] = $part;
					unset($this->_parts[$n]);
				}
			}
		}

		try {
			// no flowed for encrypted messages
			if (!isset($flowed)) $flowed = $this->_body && !in_array($this->_body->getType(), array('multipart/encrypted', 'multipart/signed'));

			// check if flowed is disabled in mail site configuration
			if (($config = Config::read('mail')) && !empty($config['disable_rfc3676_flowed']))
			{
				$flowed = false;
			}

			// handling of alternativ body
			if (!empty($this->_alternativBody))
			{
				$body = new Horde_Mime_Part();
				$body->setType('multipart/alternative');
				if (!empty($this->_body))
				{
					// Send in flowed format.
					if ($flowed)
					{
						$text_flowed = new Horde_Text_Flowed($this->_body->getContents(), $this->_body->getCharset());
						$text_flowed->setDelSp(true);
						$this->_body->setContentTypeParameter('format', 'flowed');
						$this->_body->setContentTypeParameter('DelSp', 'Yes');
						$this->_body->setContents($text_flowed->toFlowed());
					}
					$body[] = $this->_body;
				}
				if (!empty($this->_htmlBody))
				{
					$body[] = $this->_htmlBody;
					unset($this->_htmlBody);
				}
				$body[] = $this->_alternativBody;
				unset($this->_alternativBody);
				$this->_body = $body;
				$flowed = false;
			}
			// Mail\Account caches its transport, so (re)set it for every send
			$transport = $transport ?: $this->account->smtpTransport();
			if ($transport instanceof Mail\Jmap\Transport)
			{
				$transport->setSaveToSent($this->saveToSent);
			}
			$this->_send($transport, true, $flowed, $opts);	// true: keep Message-ID
		}
		catch (\Exception $e) {
			// ticket #125201: a distribution-list send used to abort entirely (nobody got the
			// message at all) just because ONE recipient's domain doesn't exist / mailbox is
			// unavailable - Horde_Smtp's own RCPT-TO handling deliberately collects EVERY
			// rejected recipient into ONE Horde_Smtp_Exception_Recipients (possibly wrapped
			// further by the time it reaches here, eg. Horde_Mail_Exception then
			// Horde_Mime_Exception - findRecipientsException() walks the whole getPrevious()
			// chain), then refuses to even attempt DATA for anyone at all (that library's own
			// code comment: "Can't pipeline DATA since we want to throw an exception if ANY of
			// the recipients are bad").
			//
			// Retried once here, excluding exactly those recipients from the SMTP ENVELOPE only
			// (never the To/Cc header text itself - see _send()'s own $excludeRecipients
			// docblock). If that retry succeeds, this is a normal send with some addresses
			// undeliverable (reported via $this->failedRecipients for the caller to tell the
			// user), not a hard failure - matches what a classic MTA-level bounce used to do
			// (deliver to everyone else, bounce back only the bad address) instead of blocking
			// an entire distribution list on one bad address. If the retry ALSO throws (eg.
			// every single recipient was rejected, nothing left to send to at all), that second,
			// real failure propagates normally below - $e2 replaces $e, $failedRecipients is
			// cleared again, exactly as if this whole recovery attempt had never happened.
			if (($rejected = self::findRecipientsException($e)) && $rejected->recipients)
			{
				$reason = self::describeRecipientsRejection($rejected);
				foreach ($rejected->recipients as $address)
				{
					$this->failedRecipients[$address] = $reason;
				}
				// Skip the retry entirely when it would leave NOTHING to send to (eg. a single-
				// recipient send whose one-and-only recipient is the rejected one) - there is
				// nothing to recover here, and attempting it anyway risks masking the ORIGINAL,
				// already-detailed rejection (see describeSendException(), Mail/Jmap/Imap.php)
				// behind a second, likely much less clear "no recipients" failure instead. Falls
				// straight through to the existing hook+rethrow below with the ORIGINAL exception.
				$remaining = $this->effectiveRecipients();
				$remaining->remove(array_keys($this->failedRecipients));
				if (count($remaining))
				{
					try
					{
						$this->_send($transport ? $transport : $this->account->smtpTransport(), true, $flowed, $opts,
							array_keys($this->failedRecipients));
						unset($e);	// retry succeeded - no longer a failure
					}
					catch (\Exception $e2)
					{
						$this->failedRecipients = array();
						$e = $e2;
					}
				}
				else
				{
					$this->failedRecipients = array();
				}
			}
		}
		if (isset($e)) {
			// in case of errors/exceptions call hook again with previous returned mail_id and error-message to log
			Hooks::process(array(
				'location' => 'send_mail',
				'subject' => $subject,
				'from' => $this->getHeader('Return-Path') ? $this->getHeader('Return-Path') : $this->getHeader('From'),
				'to' => $to,
				'cc' => $cc,
				'bcc' => $bcc,
				'body_sha1' => $body_sha1,
				'message_id' => (string)$message_id,
				'mail_id' => $mail_id,
				'error' => $e->getMessage(),
			), array(), true);	// true = call all apps
		}

		// log mails to file specified in $GLOBALS['egw_info']['server']['log_mail'] or error_log for true
		if (!empty($GLOBALS['egw_info']['server']['log_mail']))
		{
			$msg = $GLOBALS['egw_info']['server']['log_mail'] !== true ? date('Y-m-d H:i:s')."\n" : '';
			$msg .= (!isset($e) ? 'Mail send' : 'Mail NOT send').
				' to '.implode(', ', $to).' with subject: "'.$subject.'"';

			$msg .= ' from instance '.$GLOBALS['egw_info']['user']['domain'].' and IP '.Session::getuser_ip();
			$msg .= ' from user #'.$GLOBALS['egw_info']['user']['account_id'];

			if ($GLOBALS['egw_info']['user']['account_id'] && class_exists(__NAMESPACE__.'\\Accounts',false))
			{
				$msg .= ' ('.Accounts::username($GLOBALS['egw_info']['user']['account_id']).')';
			}
			if (isset($e))
			{
				$msg .= $GLOBALS['egw_info']['server']['log_mail'] !== true ? "\n" : ': ';
				$msg .= 'ERROR '.$e->getMessage();
			}
			$msg .= ' cc='.implode(', ', $cc).', bcc='.implode(', ', $bcc);
			if ($GLOBALS['egw_info']['server']['log_mail'] !== true) $msg .= "\n\n";

			error_log($msg,$GLOBALS['egw_info']['server']['log_mail'] === true ? 0 : 3,
				$GLOBALS['egw_info']['server']['log_mail']);
		}
		// rethrow error
		if (isset($e)) throw $e;
	}

	public static function checkSetRequiredHeaders(\Horde_Mime_Headers $headers)
	{
		if (!isset($headers['Message-ID']))
		{
			// UCS e.g. has $_SERVER['SERVER_NAME'] === '_', which is used by Horde_Mime_Headers_MessageID::create()
			if (!preg_match($domain_regexp='/^[a-z0-9][a-z0-9_-]+(\.[a-z0-9][a-z0-9_-]+)+$/i', $server = $_SERVER['SERVER_NAME']) &&
				!preg_match($domain_regexp, $server = $_SERVER['HTTP_HOST']) &&
				!preg_match($domain_regexp, $server = gethostname().'.user.egroupware.org'))
			{
				$server = 'user.egroupware.org';
			}
			$headers->addHeaderOb(
				new Horde_Mime_Headers_MessageId('Message-ID', '<'.(string)(new \Horde_Support_Guid([
						'prefix' => 'EGroupware',
						'server' => $server,
					])).'>'));
		}
		if (!isset($headers['User-Agent']))
		{
			$headers->setUserAgent('EGroupware API '.$GLOBALS['egw_info']['server']['versions']['api']);
		}
		if (!isset($headers['Date']))
		{
			$headers->addHeaderOb(Horde_Mime_Headers_Date::create());
		}
	}

	/**
     * Sends this message.
     *
     * @param Mail $mailer     A Mail object.
     * @param boolean $resend  If true, the message id and date are re-used;
     *                         If false, they will be updated.
     * @param boolean $flowed  Send message in flowed text format.
	 * * @param array $opts                   Additional options:
     * <pre>
     *   - broken_rfc2231: (boolean) Attempt to work around non-RFC
     *                     2231-compliant MUAs by generating both a RFC
     *                     2047-like parameter name and also the correct RFC
     *                     2231 parameter (@since 2.5.0).
     *                     DEFAULT: false
     *   - encode: (integer) The encoding to use. A mask of self::ENCODE_*
     *             values.
     *             DEFAULT: Auto-determined based on transport driver.
     * </pre>
     *
     *
     * @throws Horde_Mime_Exception
     */
    public function _send($mailer, $resend = false, $flowed = true, array $opts = array(), array $excludeRecipients = array())
    {
		/* Add mandatory headers if missing. */
	    self::checkSetRequiredHeaders($this->_headers);

		if (isset($this->_base)) {
			$basepart = $this->_base;
		} else {
			/* Send in flowed format. */
			if ($flowed && !empty($this->_body)) {
				$flowed = new Horde_Text_Flowed($this->_body->getContents(), $this->_body->getCharset());
				$flowed->setDelSp(true);
				$this->_body->setContentTypeParameter('format', 'flowed');
				$this->_body->setContentTypeParameter('DelSp', 'Yes');
				$this->_body->setContents($flowed->toFlowed());
			}

			/* Build mime message. */
			$body = new Horde_Mime_Part();
			if (!empty($this->_body) && !empty($this->_htmlBody)) {
				$body->setType('multipart/alternative');
                $this->_body->setDescription(Horde_Mime_Translation::t("Plaintext Version of Message"));
				$body[] = $this->_body;
                $this->_htmlBody->setDescription(Horde_Mime_Translation::t("HTML Version of Message"));
				$body[] = $this->_htmlBody;
			} elseif (!empty($this->_htmlBody)) {
				$body = $this->_htmlBody;
			} elseif (!empty($this->_body)) {
				$body = $this->_body;
			}
			if (count($this->_parts)) {
				$basepart = new Horde_Mime_Part();
				$basepart->setType('multipart/mixed');
				$basepart->isBasePart(true);
				if ($body) {
					$basepart[] = $body;
				}
				foreach ($this->_parts as $mime_part) {
					$basepart[] = $mime_part;
				}
			} else {
				$basepart = $body;
				$basepart->isBasePart(true);
			}
		}
		$basepart->setHeaderCharset($this->_charset);

		/* Build recipients. */
		$recipients = clone $this->_recipients;
		foreach (array('to', 'cc') as $header) {
			if ($h = $this->_headers[$header]) {
				$recipients->add($h->getAddressList());
			}
		}
		if (!empty($this->_bcc)) {
			$recipients->add($this->_bcc);
		}

		// ticket #125201: a retry after send()'s own catch stripped a rejected recipient - this
		// removes them from the actual SMTP ENVELOPE only, deliberately NOT from $this->_recipients/
		// the To/Cc HEADER text itself (still shows every originally-intended recipient, same
		// convention a classic MTA-level bounce always had: the recipient headers reflect who the
		// message was addressed to, delivery success/failure is a separate envelope-level concern).
		if ($excludeRecipients)
		{
			$recipients->remove($excludeRecipients);
		}

		/* Trick Horde_Mime_Part into re-generating the message headers. */
		$this->_headers->removeHeader('MIME-Version');

		/* Send message. */
		$recipients->unique();
		$basepart->send($recipients->writeAddress(), $this->_headers, $mailer, $opts);

		/* Remember the basepart */
		$this->_base = $basepart;
		$this->_headersSynced = true;
    }

	/**
	 * Reset all Settings to send multiple Messages
	 */
	function clearAll()
	{
		$this->__construct($this->account);
	}

	/**
	 * Get value of a header set with addHeader()
	 *
	 * @param string $header
	 * @return string|array
	 */
	function getHeader($header)
	{
		if(strtolower($header) === 'bcc') return $this->bcc->addresses;
		return $this->_headers ? $this->_headers->getValue($header) : null;
	}

	/**
     * Get the raw email data sent by this object.
     *
	 * Reimplement to be able to call it for saveAsDraft by calling
	 * $this->send(new Horde_Mail_Transport_Null()),
	 * if no base-part is set, because send is not called before.
	 *
	 * Checks $this->_headersSynced, NOT whether getBasePart() throws (found live 2026-09-02: a
	 * genuinely double-wrapped sign-only message - smimeEncrypt() sets $this->_base DIRECTLY, so
	 * getBasePart() never throws even though $this->_headers was never actually synced with it,
	 * silently skipping the null-transport send() below entirely) - see $_headersSynced's own
	 * docblock for the full story.
	 *
     * @param  boolean $stream  If true, return a stream resource, otherwise
     * @return stream|string  The raw email data.
     */
	function getRaw($stream=true)
	{
		// code copied from Horde_Mime_Mail::getRaw(), as there is no way to inject charset in
		// _headers->toString(), which is required to encode headers containing non-ascii chars correct
		// Smime sign needs to be 7bit encoded to avoid any changes
		$encode = $this->_base && $this->_base->getMetadata('X-EGroupware-Smime-signed')?
				Horde_Mime_Part::ENCODE_7BIT :
				(Horde_Mime_Part::ENCODE_7BIT | Horde_Mime_Part::ENCODE_8BIT | Horde_Mime_Part::ENCODE_BINARY);
		if (!$this->_headersSynced)
		{
			self::checkSetRequiredHeaders($this->_headers);
			// same $encode as below, NOT parent::send()'s own hardcoded ENCODE_7BIT-only default -
			// found live 2026-09-03 (ralf: a shim-sent plain-text reply with umlauts arrived
			// garbled): a message never explicitly send() before getRaw() (the saveAsDraft() case
			// this override exists for) used to finalize its Content-Transfer-Encoding header here
			// with a NARROWER mask than the body bytes below then got serialized with, picking a
			// different, inconsistent encoding/escaping for the same content than what that
			// already-written header declares.
			$this->_send(new Horde_Mail_Transport_Null(), true, true, ['encode' => $encode]);	// true, true: keep Message-ID, use flowed format
			$this->_headersSynced = true;
		}
        if ($stream) {
            $hdr = new Horde_Stream();
            $hdr->add($this->_headers->toString(array('charset' => 'utf-8', 'canonical' => true)), true);
            return Horde_Stream_Wrapper_Combine::getStream(
                array($hdr->stream,
                      $this->getBasePart()->toString(
                        array('stream' => true, 'canonical' => true, 'encode' => $encode))
                )
            );
        }

		// found live 2026-09-03 (ralf: a shim-sent plain-text reply with umlauts arrived garbled,
		// missing its charset param entirely) - this branch used to call toString() WITHOUT the
		// 'encode' option above, defaulting to ENCODE_7BIT alone. send() (called earlier, via a
		// REAL SMTP transport that may have negotiated 8BITMIME) already finalized a
		// Content-Transfer-Encoding header in $this->_headers based on the WIDER encode mask above;
		// re-serializing the body here with a NARROWER one picks a different, inconsistent
		// encoding/escaping for the actual bytes than what that already-written header declares -
		// same 'encode' value as the stream branch, so both stay consistent with whatever send()
		// (or getBasePart()'s own prior toString() calls) actually decided.
        return $this->_headers->toString(array('charset' => 'utf-8', 'canonical' => true)) .
			$this->getBasePart()->toString(array('canonical' => true, 'encode' => $encode));
    }

	/**
	 * Convert charset of text-parts of message to utf-8. non static AND include Bcc
	 *
	 * @param string|resource $message
	 * @param boolean $stream =false return stream or string (default)
	 * @param string $charset ='utf-8' charset to convert to
	 * @param boolean &$converted =false on return if conversation was necessary
	 * @return string|stream
	 */
	function convertMessageTextParts($message, $stream=false, $charset='utf-8', &$converted=false)
        {
		$headers = Horde_Mime_Headers::parseHeaders($message);
		$this->addHeaders($headers);
		$base = Horde_Mime_Part::parseMessage($message);
		foreach($headers->toArray(array('nowrap' => true)) as $header => $value)
		{
			foreach((array)$value as $val)
			{
				switch($header)
				{
					case 'Bcc':
					case 'bcc':
						//error_log(__METHOD__.__LINE__.':'.$header.'->'.$val);
						$this->addBcc($val);
						break;
				}
			}
		}
		foreach($base->partIterator() as $part)
		{
			if ($part->getPrimaryType()== 'text')
			{
				$charset = $part->getContentTypeParameter('charset');
				if ($charset && $charset != 'utf-8')
				{
					$content = Translation::convert($part->toString(array(
						'encode' => Horde_Mime_Part::ENCODE_BINARY,     // otherwise we cant recode charset
						)), $charset, 'utf-8');
					$part->setContents($content, array(
						'encode' => Horde_Mime_Part::ENCODE_BINARY,     // $content is NOT encoded
						));
					$part->setContentTypeParameter('charset', 'utf-8');
					if ($part === $base)
					{
						$this->addHeader('Content-Type', $part->getType(true));
						// need to set Transfer-Encoding used by base-part, it always seems to be "quoted-printable"
						$this->addHeader('Content-Transfer-Encoding', 'quoted-printable');
					}
					$converted = true;
				}
			}
			elseif ($part->getType() == 'message/rfc822')
			{
				$mailerWithIn = new Mailer('initbasic');
				$part->setContents($mailerWithIn->convertMessageTextParts($part->toString(), $stream, $charset, $converted));
			}
		}
		if ($converted)
		{
			$this->setBasePart($base);
			$this->forceBccHeader();
			return $this->getRaw($stream);
		}
		return $message;
	}

	/**
	 * Convert charset of text-parts of message to utf-8
	 *
	 * @param string|resource $message
	 * @param boolean $stream =false return stream or string (default)
	 * @param string $charset ='utf-8' charset to convert to
	 * @param boolean &$converted =false on return if conversation was necessary
	 * @return string|stream
	 */
	static function convert($message, $stream=false, $charset='utf-8', &$converted=false)
	{
		$mailer = new Mailer(false);	// false = no default headers and mail account
		$mailer->addHeaders(Horde_Mime_Headers::parseHeaders($message));
		$base = Horde_Mime_Part::parseMessage($message);
		foreach($base->partIterator() as $part)
		{
			if ($part->getPrimaryType()== 'text')
			{
				$charset = $part->getContentTypeParameter('charset');
				if ($charset && $charset != 'utf-8')
				{
					$content = Translation::convert($part->toString(array(
						'encode' => Horde_Mime_Part::ENCODE_BINARY,	// otherwise we cant recode charset
					)), $charset, 'utf-8');
					$part->setContents($content, array(
						'encode' => Horde_Mime_Part::ENCODE_BINARY,	// $content is NOT encoded
					));
					$part->setContentTypeParameter('charset', 'utf-8');
					if ($part === $base)
					{
						$mailer->addHeader('Content-Type', $part->getType(true));
						// need to set Transfer-Encoding used by base-part, it always seems to be "quoted-printable"
						$mailer->addHeader('Content-Transfer-Encoding', 'quoted-printable');
					}
					$converted = true;
				}
			}
			elseif ($part->getType() == 'message/rfc822')
			{
				$part->setContents(self::convert($part->toString(), $stream, $charset, $converted));
			}
		}
		if ($converted)
		{
			$mailer->setBasePart($base);
			return $mailer->getRaw($stream);
		}
		return $message;
	}

	/**
	 * Find body: 1. part with mimetype "text/$subtype"
	 *
	 * Use getContents() on non-null return-value to get string content
	 *
	 * @param string $subtype =null
	 * @return Horde_Mime_Part part with body or null
	 */
	function findBody($subtype=null)
	{
		try {
			$base = $this->getBasePart();
			if (!($part_id = $base->findBody($subtype))) return null;
			return $base->getPart($part_id);
		}
		catch (Horde_Mail_Exception $e) {
			unset($e);
			return $subtype == 'html' ? $this->_htmlBody : $this->_body;
		}
	}

	/**
	 * Parse base-part into _body, _htmlBody, _alternativBody and _parts to eg. add further attachments
	 */
	function parseBasePart()
	{
		try {
			$base = $this->getBasePart();
			$plain_id = $base->findBody('plain');
			$html_id = $base->findBody('html');

			// find further alternativ part
			if ($base->getType() == 'multipart/alternativ' && count($base) !== ($html_id ? $html_id : $plain_id))
			{
				$alternativ_id = (string)count($base);
			}

			$this->_body = $this->_htmlBody = $this->_alternativBody = null;
			$this->clearParts();

			foreach($base->partIterator() as $part)
			{
				$id = $part->getMimeId();
				//error_log(__METHOD__."() plain=$plain_id, html=$html_id: $id: ".$part->getType());
				switch($id)
				{
					case '0':	// base-part itself
						continue 2;
					case $plain_id:
						$this->_body = $part;
						break;
					case $html_id:
						$this->_htmlBody = $part;
						break;
					case $alternativ_id:
						$this->_alternativBody = $part;
						break;
					default:
						$this->_parts[] = $part;
				}
			}
			$this->setBasePart(null);
		}
		catch (\Exception $e) {
			// ignore that there is no base-part yet, so nothing to do
			unset($e);
		}
	}

	/**
	 * clearAttachments, does the same as parseBasePart, but does not add possible attachments
	 */
	function ClearAttachments()
	{
		try {
			$base = $this->getBasePart();
			$plain_id = $base->findBody('plain');
			$html_id = $base->findBody('html');

			// find further alternativ part
			if ($base->getType() == 'multipart/alternativ' && count($base) !== ($html_id ? $html_id : $plain_id))
			{
				$alternativ_id = (string)count($base);
			}

			$this->_body = $this->_htmlBody = $this->_alternativBody = null;
			$this->clearParts();

			foreach($base->partIterator() as $part)
			{
				$id = $part->getMimeId();
				//error_log(__METHOD__."() plain=$plain_id, html=$html_id: $id: ".$part->getType());
				switch($id)
				{
					case '0':	// base-part itself
						continue 2;
					case $plain_id:
						$this->_body = $part;
						break;
					case $html_id:
						$this->_htmlBody = $part;
						break;
					case $alternativ_id:
						$this->_alternativBody = $part;
						break;
					default:
				}
			}
			$this->setBasePart(null);
		}
		catch (\Exception $e) {
			// ignore that there is no base-part yet, so nothing to do
			unset($e);
		}
	}

	/**
	 * Adds a MIME message part.
	 *
	 * Reimplemented to add parts / attachments if message was parsed / already has a base-part
	 *
	 * @param Horde_Mime_Part $part  A Horde_Mime_Part object.
	 * @return integer  The part number.
	 */
	public function addMimePart($part)
	{
		if ($this->_base) $this->parseBasePart();

		return parent::addMimePart($part);
	}

	/**
	 * Sets OpenPGP encrypted body according to rfc3156, section 4
	 *
	 * @param string $body             The message content.
	 * @link https://tools.ietf.org/html/rfc3156#section-4
	 */
	public function setOpenPgpBody($body)
	{
		$this->_body = new Horde_Mime_Part();
		$this->_body->setType('multipart/encrypted');
		$this->_body->setContentTypeParameter('protocol', 'application/pgp-encrypted');
		$this->_body->setContents('');

		$part1 = new Horde_Mime_Part();
		$part1->setType('application/pgp-encrypted');
		$part1->setContents("Version: 1\r\n", array('encoding' => '7bit'));
		$this->_body->addPart($part1);

		$part2 = new Horde_Mime_Part();
		$part2->setType('application/octet-stream');
		$part2->setContents($body, array('encoding' => '7bit'));
		$this->_body->addPart($part2);

		$this->_base = null;
	}

	/**
	 * Clear all non-standard headers
	 *
	 * Used in merge-print to remove headers before sending "new" mail
	 */
	function clearCustomHeaders()
	{
		foreach($this->_headers->toArray() as $header => $value)
		{
			if (stripos($header, 'x-') === 0 || $header == 'Received')
			{
				$this->_headers->removeHeader($header);
			}
			unset($value);
		}
	}

	/**
	 * Method to do SMIME encryption
	 *
	 * @param string $type encryption type
	 * @param array $params parameters requirements for encryption
	 *	base on encryption type.
	 *		TYPE_SIGN:
	 *			array (
	 *				senderPubKey	=> // Sender Public key
	 *				passphrase		=> // passphrase of sender private key
	 *				senderPrivKey	=> // sender private key
	 *			)
	 *		TYPE_ENCRYPT:
	 *			array (
	 *				recipientsCerts	=> // Recipients Certificates
	 *			)
	 *		TYPE_SIGN_ENCRYPT:
	 *			array (
	 *				senderPubKey	=> // Sender Public key
	 *				passphrase		=> // passphrase of sender private key
	 *				senderPrivKey	=> // sender private key
	 *				recipientsCerts	=> // Recipients Certificates
	 *			)
	 * @return boolean returns true if successful and false if passphrase required
	 * @throws Exception\WrongUserinput if no certificate found
	 */
	function smimeEncrypt($type, $params)
	{

		try {
			$this->getBasePart();
		}
		catch(Horde_Mail_Exception $e)
		{
			unset($e);
			parent::send(new Horde_Mail_Transport_Null(), true);	// true: keep Message-ID
			$this->getBasePart();
		}

		//It is essential to remove content-type header as later on
		//horde setHeaderOb would not replace it with correct one if
		//there's something set.
		$this->removeHeader('content-type');

		$smime = new Mail\Smime();

		if ($type == Mail\Smime::TYPE_SIGN || $type == Mail\Smime::TYPE_SIGN_ENCRYPT)
		{
			if (!isset($params['senderPubKey']))
			{
				throw new Exception\WrongUserinput('no certificate found to sign the messase');
			}
			if (Cache::getSession('mail', 'smime_passphrase')) $params['passphrase'] = Cache::getSession('mail', 'smime_passphrase');
			if (!$smime->verifyPassphrase($params['senderPrivKey'], $params['passphrase']))
			{
				return false;
			}
			// Horde_Crypt_Smime::signMIMEPart() signs $this->_base->toString(['headers' => true])
			// AS IS - if $this->_base still carries the STATUS_BASEPART flag from an earlier
			// "build the initial unsigned message" step (getBasePart()'s own null-transport
			// fallback just above calls Horde_Mime_Mail::send(), which does $basepart->isBasePart(true)
			// on exactly this object), addMimeHeaders() bakes in a "MIME-Version: 1.0" header for
			// $this->_base itself (Horde_Mime_Part.php: "if ($this->_status & self::STATUS_BASEPART)
			// ... addHeaderOb(Horde_Mime_Headers_MimeVersion::create())") - a header a NESTED
			// sub-part should never carry per RFC 2045 (MIME-Version is message-top-level only), and
			// $this->_base becomes exactly that once signMIMEPart() wraps it inside a
			// multipart/signed envelope below. As long as the SAME PHP object instance is used
			// throughout (the common case: sign, then immediately send/getRaw()), the stale flag
			// stays consistent and this is invisible. Found live 2026-09-02 via a real shim-sent
			// signed message that verified successfully in-process but arrived flagged "this
			// message may have been tampered with": emailSubmissionSet()'s own resend step stores
			// the signed message, then re-parses it fresh from those raw bytes
			// (Horde_Mime_Part::parseMessage() - which has no way to infer an in-memory-only status
			// flag from raw text) to resend it, and a freshly-parsed sub-part naturally has no
			// STATUS_BASEPART flag at all - correctly omitting "MIME-Version" per RFC 2045, but
			// DIFFERENT bytes than what was actually signed, invalidating the signature outright.
			// Clearing the flag before signing makes the signed bytes match what ANY reparse of the
			// same content (fresh or original) will always produce.
			$this->_base->isBasePart(false);
			// Same "must match what a reparse always produces" reasoning for Content-Type
			// parameter NAME casing: Horde_Mime_Mail::send()'s own flowed-text handling calls
			// setContentTypeParameter('DelSp', 'Yes') (mixed case, verbatim), which
			// setContentTypeParameter() stores AS GIVEN - but MIME parameter names are
			// case-insensitive (RFC 2045), and Horde_Mime_Part::parseMessage() lowercases them on
			// read, so a fresh reparse of the very same stored bytes reports "delsp", not "DelSp".
			// Found live 2026-09-02 as the SECOND divergence behind the exact same
			// tampered-with-signature bug above, once the STATUS_BASEPART one was fixed.
			self::lowercaseContentTypeParameterNames($this->_base);
		}

		if (!isset($params['recipientsCerts']) && ($type == Mail\Smime::TYPE_ENCRYPT || $type == Mail\Smime::TYPE_SIGN_ENCRYPT))
		{
			throw new Exception\WrongUserinput('no certificate found from the recipients to sign/encrypt the messase');
		}

		// parameters to pass on for sign mime part
		$sign_params =  array(
			'type'		=> 'signature',
			'pubkey'	=> $params['senderPubKey'],
			'privkey'	=> $params['senderPrivKey'],
			'passphrase'=> $params['passphrase'],
			'sigtype'	=> 'detach',
			'certs'		=> $params['extracerts']
		);
		// parameters to pass on for encrypt mime part
		$encrypt_params = array(
			'type'		=> 'message',
			'pubkey'	=> array_merge(
				(array)($params['recipientsCerts'] ?? []),
				array($this->account->acc_smime_username => $params['senderPubKey'])
			)
		);
		switch ($type)
		{
			case Mail\Smime::TYPE_SIGN:
				$this->_base = $smime->signMIMEPart($this->_base, $sign_params);
				$this->_base->setMetadata('X-EGroupware-Smime-signed', true);
				break;
			case Mail\Smime::TYPE_ENCRYPT:
				$this->_base = $smime->encryptMIMEPart($this->_base, $encrypt_params);
				break;
			case Mail\Smime::TYPE_SIGN_ENCRYPT:
				$this->_base = $smime->signAndEncryptMIMEPart($this->_base, $sign_params, $encrypt_params);
				break;
		}
		// $this->_headers was, if anything, only ever synced (by the getBasePart()-throws fallback
		// above, or an earlier real send()) against the PRE-sign/encrypt $_base - now stale against
		// the NEW one just assigned above, so a subsequent getRaw() must re-sync (see
		// $_headersSynced's own docblock for the live bug this fixes: a genuinely double-wrapped
		// sign-only message, since getRaw()'s OLD check never noticed $_base had changed under it)
		$this->_headersSynced = false;
		return true;
	}

	/**
	 * Recursively lowercase every Content-Type parameter NAME on $part and its descendants -
	 * see smimeEncrypt()'s own call site for why (MIME parameter names are case-insensitive per
	 * RFC 2045, but Horde_Mime_Part::parseMessage() lowercases them on read while
	 * setContentTypeParameter() stores whatever case it's given - a part signed with a
	 * mixed-case parameter name reparses with a different one).
	 *
	 * @param \Horde_Mime_Part $part
	 */
	private static function lowercaseContentTypeParameterNames(\Horde_Mime_Part $part) : void
	{
		foreach ($part->getAllContentTypeParameters() as $name => $value)
		{
			$lower = strtolower($name);
			if ($lower !== $name)
			{
				$part->setContentTypeParameter($name, null);
				$part->setContentTypeParameter($lower, $value);
			}
		}
		foreach ($part->getParts() as $child)
		{
			self::lowercaseContentTypeParameterNames($child);
		}
	}
}