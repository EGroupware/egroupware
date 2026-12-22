<?php
/**
 * EGroupware Api: real JMAP-over-HTTP session for a mail account (eg. Stalwart)
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

namespace EGroupware\Api\Mail\Jmap;

use EGroupware\Api\Jmap;
use EGroupware\Api\Framework;

/**
 * Mail-specific wiring on top of the generic `Api\Jmap` session: resolves EGroupware's own
 * sentinel hostnames ("mail", "stalwart", ...) before bootstrapping, and registers this app's
 * per-type classes (Mailbox/Email/Thread/Quota).
 *
 * Declares the full mail-related capability set (Core+Mail+Quota+mail-sharing+principals) for
 * every call rather than narrowly scoping "using" per call like the former `Api\Mail\Jmap` client
 * did (eg. Quota-only for getQuota()) - a deliberate simplification, since the only real-JMAP
 * server this codebase talks to (Stalwart) supports all of these; would need revisiting if a real
 * non-Stalwart JMAP server without one of these extensions is ever targeted.
 */
class Http extends Jmap
{
	/**
	 * JMAP mail (includes core!)
	 */
	const JMAP_MAIL = [self::JMAP_CORE, "urn:ietf:params:jmap:mail"];
	/**
	 * JMAP quota extension, see https://www.rfc-editor.org/rfc/rfc9425
	 */
	const JMAP_QUOTA = "urn:ietf:params:jmap:quota";
	/**
	 * JMAP mail sharing extension (editable Mailbox shareWith/myRights), see
	 * https://www.ietf.org/archive/id/draft-ietf-jmap-mail-sharing (base RFC 8621's myRights
	 * is read-only)
	 */
	const JMAP_MAIL_SHARE = "urn:ietf:params:jmap:mail:share";
	/**
	 * JMAP principals extension, needed to resolve shareWith's identifiers (Principal ids, NOT
	 * IMAP usernames/emails), see https://www.rfc-editor.org/rfc/rfc9670
	 */
	const JMAP_PRINCIPALS = "urn:ietf:params:jmap:principals";
	/**
	 * JMAP submission extension (Identity + EmailSubmission - sending), see RFC 8621 §6/§7
	 */
	const JMAP_SUBMISSION = "urn:ietf:params:jmap:submission";

	protected array $types = [
		'mailbox' => Mailbox::class,
		'email' => Email::class,
		'thread' => Thread::class,
		'quota' => Quota::class,
		'identity' => Identity::class,
		'emailSubmission' => EmailSubmission::class,
	];

	/**
	 * EGroupware's own mail account id (acc_id) this session belongs to - NOT Stalwart's own
	 * opaque JMAP accountId (that's $this->accountId, inherited). Only known when the caller
	 * passes it (see jmapClient() in Mail\Imap\Jmap/Smtp\Stalwart) - null for connections opened
	 * without account context (eg. admin_mail.inc.php's host-discovery probes, before an account
	 * even exists). Needed by Identity::get() to resolve EGroupware's own identities/signatures,
	 * since we never sync that data to Stalwart itself (see Identity's own docblock).
	 */
	public readonly ?int $acc_id;

	/**
	 * @param string $host_or_url JMAP url, or hostname/sentinel to bootstrap from
	 * @param string $user username
	 * @param string $secret password
	 * @param string|null &$accountId jmap accountId
	 * @param bool $verify =true false: disable TLS certificate verification for this connection
	 * @param int|null $acc_id EGroupware's own mail account id, if already known by the caller
	 * @param bool $only_public =false true: reject this connection if it resolves to a
	 *  private/reserved IP - see Api\Jmap::$only_public's own docblock; only ever passed true by
	 *  admin_mail::jmapClient() for a non-admin's own mail_wizard, never for an already-configured
	 *  account's regular day-to-day connections
	 */
	public function __construct(string $host_or_url, string $user, string $secret, ?string &$accountId=null, bool $verify=true, ?int $acc_id=null, bool $only_public=false)
	{
		$this->acc_id = $acc_id;
		// EGroupware Mail "mail" service (the local JMAP-over-IMAP shim's own endpoint)
		if ($host_or_url === 'mail')
		{
			$host_or_url = Framework::getUrl('/jmap/');
		}
		// EGroupware Hosting
		elseif ($host_or_url === 'stalwart' || $host_or_url === 'internal.k8s.farm.egroupware.org')
		{
			$host_or_url = 'https://stalwart.egroupware.org/jmap/';
		}
		parent::__construct($host_or_url, $user, $secret,
			array_merge(self::JMAP_MAIL, [self::JMAP_QUOTA, self::JMAP_MAIL_SHARE, self::JMAP_PRINCIPALS,
				self::JMAP_SUBMISSION]),
			$accountId, $verify, $only_public);
	}

	// --- Convenience passthroughs to $this->email/$this->mailbox/$this->quota -----------------
	//
	// Kept flat on the session itself (not just reachable via $jmap->email->emailGet(...)) since
	// this is exactly the shape the former Api\Mail\Jmap client exposed, and ~20 existing call
	// sites across api/src/Mail.php, Imap/Jmap.php, Smtp/Stalwart.php, mail/src/Ui/*.php already
	// call jmapClient()->emailGet(...) etc directly - cheaper and lower-risk to keep that surface
	// working than to rewrite every one of those call sites for this promotion. New code can use
	// either $jmap->emailGet(...) or the more explicit $jmap->email->emailGet(...) - both reach
	// the same method.

	/** @see Email::emailGet() */
	public function emailGet(string $id, array $properties, bool $fetchAllBodyValues=true, ?string $accountId=null) : array
	{
		return $this->email->emailGet($id, $properties, $fetchAllBodyValues, $accountId);
	}

	/** @see Email::emailQuery() */
	public function emailQuery(string $folder, array $conditions, string $sortProperty='receivedAt',
		bool $ascending=false, int $limit=1000) : array
	{
		return $this->email->emailQuery($folder, $conditions, $sortProperty, $ascending, $limit);
	}

	/** @see Email::emailImport() */
	public function emailImport(string $blobId, string $folder, array $keywords=[], ?string $receivedAt=null) : string
	{
		return $this->email->emailImport($blobId, $folder, $keywords, $receivedAt);
	}

	/** @see Email::emailDestroy() */
	public function emailDestroy(array $ids, ?string $accountId=null) : void
	{
		$this->email->emailDestroy($ids, $accountId);
	}

	/** @see Email::emailSetKeywords() */
	public function emailSetKeywords(array $ids, array $patch, ?string $accountId=null) : void
	{
		$this->email->emailSetKeywords($ids, $patch, $accountId);
	}

	/** @see Email::emailMove() */
	public function emailMove(array $ids, string $targetFolder, ?string $accountId=null) : void
	{
		$this->email->emailMove($ids, $targetFolder, $accountId);
	}

	/** @see Email::emailCopy() */
	public function emailCopy(string $fromAccountId, array $ids, string $targetMailboxId, array $keywordsById=[]) : array
	{
		return $this->email->emailCopy($fromAccountId, $ids, $targetMailboxId, $keywordsById);
	}

	/** @see Email::emailKeywords() */
	public function emailKeywords(string $accountId, array $ids) : array
	{
		return $this->email->emailKeywords($accountId, $ids);
	}

	/** @see Mailbox::getMailboxId() */
	public function getMailboxId(string $folder, ?string $accountId=null) : ?string
	{
		return $this->mailbox->getMailboxId($folder, $accountId);
	}

	/** @see Mailbox::folderId2path() */
	public function folderId2path(string $folderId, ?string $accountId=null)
	{
		return $this->mailbox->folderId2path($folderId, $accountId);
	}

	/** @see Email::getStates() */
	public function getStates(string $folder='INBOX', ?string $accountId=null, ?string &$sessionState=null) : array
	{
		return $this->email->getStates($folder, $accountId, $sessionState);
	}

	/** @see Email::getChanges() */
	public function getChanges(?string $accountId, array $states, string $mailbox='INBOX', ?string &$sessionState=null)
	{
		return $this->email->getChanges($accountId, $states, $mailbox, $sessionState);
	}

	/**
	 * @param string|null $accountId unused - kept to match the former Api\Mail\Jmap::getQuota()
	 *  signature; this session is already scoped to one account
	 * @return array[]|null list of Quota objects, or null if the server doesn't advertise the
	 *  quota capability (same "not supported" contract the former client used - callers fall
	 *  back to a non-JMAP way of getting the quota in that case)
	 */
	public function getQuota(?string $accountId=null) : ?array
	{
		if (!in_array(self::JMAP_QUOTA, $this->capabilities ?? []))
		{
			return null;
		}
		return $this->quota->get()['list'] ?? null;
	}

	/**
	 * Get new credentials after the server answered a request with 401, although they were accepted before
	 *
	 * @return bool true if the credentials were replaced and the request is worth repeating, false if there are no others
	 */
	public function refreshAuthentication() : bool
	{
		return false;
	}
}
