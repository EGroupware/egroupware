<?php
/**
 * EGroupware Api: JMAP EmailSubmission (RFC 8621 §7) as a Horde_Mail_Transport plugin
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

namespace EGroupware\Api\Mail\Jmap;

use EGroupware\Api\Mail;
use EGroupware\Api\Mail\Imap\Jmap as ImapJmap;

/**
 * Sends mail via JMAP (RFC 8621 §7 EmailSubmission) instead of SMTP - Mail\Account::
 * smtpTransport() instantiates this whenever acc_smtp_ssl's protocol bits are JMAP_HTTP/
 * JMAP_HTTPS (mirrors how acc_imap_ssl/acc_sieve_ssl already select JMAP), not via acc_smtp_type
 * (that field stays the unrelated account-*provisioning* selector, see normalizeAccountType()).
 *
 * Unlike SMTP, JMAP submission needs a structured Email object (RFC 8621 §4.1), not a byte
 * stream - send() parses the already-rendered MIME (Api\Mailer/Horde_Mime_Mail flattens
 * everything before calling a transport) back into its plain/html body parts and attachments via
 * Horde_Mime_Part::parseMessage(), uploads each attachment as its own blob, creates the Email in
 * Drafts, then submits it and either moves the Drafts copy to Sent (setSaveToSent(true)) or
 * destroys it on success - the same JMAP mechanics
 * mail/src/ApiHandler.php's sendViaJmap() already uses for compose (Identity resolution by From
 * address match, Drafts/Sent-by-role lookup, onSuccessUpdateEmail housekeeping), generalized here
 * to handle multipart bodies/attachments and to work for ANY Api\Mailer caller (notifications,
 * mail-merge, cron jobs, ...), not just interactive compose.
 */
class Transport extends \Horde_Mail_Transport
{
	protected Mail\Account $account;
	protected ?Http $jmap = null;

	/**
	 * Keep the sent message in the Sent folder, or destroy it once it's submitted
	 *
	 * JMAP has to create the message in a mailbox before it can submit it, SMTP doesn't keep a
	 * copy at all - so by default it is destroyed after the submission, as Api\Mailer callers like
	 * notifications never expect a copy of their mails in the user's Sent folder.
	 * Api\Mailer::saveToSent() sets this for every send(), as Mail\Account caches this transport.
	 */
	protected bool $saveToSent = false;

	public function __construct(Mail\Account $account)
	{
		$this->account = $account;
	}

	/**
	 * Resolve the JMAP session to submit through
	 *
	 * If acc_smtp_host/username match acc_imap_host/username (the common case: one JMAP server
	 * for both), or acc_smtp_auth_session is set (an explicit "SMTP uses the same credentials as
	 * IMAP" config flag, eg. set by the hosting farm's provisioning - see Credentials::
	 * from_session()/mail/src/ApiHandler.php's own use of it), reuse the already-authenticated
	 * connection imapServer()->jmapClient() uses for everything else - no duplicate
	 * authentication, no separate credential story to maintain. Otherwise (a genuinely different
	 * submission server/account) opens its own connection from the acc_smtp_* fields.
	 *
	 * $asUser (the From address we're actually sending as) only matters when the account's own
	 * password is Mail\Credentials::UNAVAILABLE - eg. a personal password encrypted with the
	 * user's session password, read in an async/cron context (no session), or the hosting
	 * farm's shared "every instance has one" account, which never has credentials of its own at
	 * all (relying entirely on admin/impersonation). In that case we ask imapServer() for an
	 * ADMIN connection impersonating $asUser instead of the (unusable) regular one - for
	 * Mail\Imap\Jmap/Mail\Imap\Stalwart that's the same Dovecot-style master login
	 * ("$asUser%$admin") already used for interactive admin access to another mailbox; the
	 * hosting-specific managementserver_stalwart subclass further resolves that into a real,
	 * short-lived per-mailbox token from the MServer (ticket #127951, calendar-alarm
	 * notifications sent via cron previously crashed here with a null $secret).
	 */
	protected function jmapClient(?string $asUser=null) : Http
	{
		if (!isset($this->jmap))
		{
			// getParamOverwrites(), not raw acc_smtp_*/acc_imap_* properties - matches
			// Account::smtpTransport()'s own classic-SMTP branch, which reads from there too
			// (a rare hosting-specific hook, /var/www/mail-overwrites.inc.php - a no-op on most
			// installs, but honored here for consistency)
			$params = $this->account->getParamOverwrites();
			// acc_smtp_auth_session set but no interactive session to fill acc_smtp_username/
			// password from (Credentials::from_session() only runs for a live, matching session -
			// Account::__construct()) leaves them empty, NOT "whatever acc_smtp_host says" - that
			// would otherwise misread as a genuinely different, mis/unconfigured submission
			// account below and crash JmapHttp::__construct() with a null $secret, exactly like
			// ticket #127951's cron/async case (notifications_email failed, calendar notification
			// to a shared-account participant)
			$sameServer = !empty($params['acc_smtp_auth_session']) || empty($params['acc_smtp_host']) ||
				($params['acc_smtp_host'] === $params['acc_imap_host'] &&
					(empty($params['acc_smtp_username']) ||
						$params['acc_smtp_username'] === $params['acc_imap_username']));
			// no usable password of its own: either Credentials::UNAVAILABLE (a personal password
			// encrypted with the user's session password, read in an async/cron context without
			// one - see Credentials::read()) or simply empty (the hosting farm's shared "every
			// instance has one" account, which never has credentials of its own at all) - but only
			// worth trying if there's an actual admin credential (real password or, on the hosting
			// farm, a tenant-admin API key) configured to impersonate with in the first place: an
			// install without one would otherwise still reach JmapHttp with a null $secret, just one
			// step later (acc_imap_admin_password itself unset) - exactly the crash we're avoiding
			$impersonate = $asUser && !empty($params['acc_imap_admin_password']) &&
				(empty($params['acc_imap_password']) || $params['acc_imap_password'] === Mail\Credentials::UNAVAILABLE);
			// DIAGNOSTIC (ticket #128261): make the impersonation decision visible in error_log for a
			// recurrence on any farm instance, without needing a live reproduction - remove once the
			// managementserver_stalwart autodetection has stayed solid for a while
			if (!empty($GLOBALS['egw_info']['flags']['async-service']))
			{
				error_log(__METHOD__."(acc_id=".($params['acc_id'] ?? '?').") asUser=".($asUser ?: 'null').
					' sameServer='.($sameServer ? 'yes' : 'no').' acc_imap_admin_password='.
					(empty($params['acc_imap_admin_password']) ? 'unset' : 'set').' acc_imap_password='.
					($params['acc_imap_password'] === Mail\Credentials::UNAVAILABLE ? 'UNAVAILABLE' :
						(empty($params['acc_imap_password']) ? 'unset' : 'set')).' impersonate='.
					($impersonate ? 'yes' : 'no'));
			}
			$imap = $sameServer ? $this->account->imapServer($impersonate ? $asUser : false) : null;

			if ($imap && is_a($imap, ImapJmap::class))
			{
				$this->jmap = $imap->jmapClient();
			}
			else
			{
				$ssl = (int)$params['acc_smtp_ssl'];
				$verify = ($ssl & Mail\Account::VERIFY_MASK) !== Mail\Account::VERIFY_DISABLED;
				// a genuinely separate submission account with no password configured is a plain
				// misconfiguration (no admin/impersonation story exists for it, unlike the IMAP
				// side) - fail with a clear, catchable message instead of JmapHttp::__construct()'s
				// opaque "Argument #3 ($secret) must be of type string, null given" TypeError
				if (empty($params['acc_smtp_password']) || $params['acc_smtp_password'] === Mail\Credentials::UNAVAILABLE)
				{
					throw new \Horde_Mail_Exception(
						'JMAP submission account (acc_id='.($params['acc_id'] ?? '?').') has no usable SMTP password configured');
				}
				try {
					$accountId = null;
					$this->jmap = new Http(
						Mail\Account::jmapUrl($params['acc_smtp_host'], (int)$params['acc_smtp_port'], $ssl),
						$params['acc_smtp_username'], $params['acc_smtp_password'],
						$accountId, $verify, $params['acc_id'] ?: null);
				}
				catch (\Throwable $e) {
					throw new \Horde_Mail_Exception($e);
				}
			}
		}
		return $this->jmap;
	}

	/**
	 * Keep a copy of the sent message in the Sent folder, default false
	 *
	 * @param bool $saveToSent
	 * @return void
	 */
	public function setSaveToSent(bool $saveToSent) : void
	{
		$this->saveToSent = $saveToSent;
	}

	/**
	 * @param mixed $recipients comma-separated string or array of bare RFC822 addresses - the
	 *  real RCPT TO list, may include Bcc recipients not present in $headers
	 * @param array $headers header-name => value (value may be an array for multi-address headers)
	 * @param mixed $body full message body/MIME string or stream - already fully rendered, no
	 *  structured access to individual parts at this layer (see class docblock)
	 * @throws \Horde_Mail_Exception
	 */
	public function send($recipients, array $headers, $body)
	{
		try {
			$this->sendJmap($recipients, $headers, $body);
		}
		catch (\Horde_Mail_Exception $e) {
			throw $e;
		}
		catch (\Throwable $e) {
			throw new \Horde_Mail_Exception($e);
		}
	}

	private function sendJmap($recipients, array $headers, $body) : void
	{
		// resolve the From address BEFORE opening the connection: jmapClient() needs it to
		// impersonate the right mailbox when our own credentials are unavailable (see its docblock)
		[$fromAddr, $textHeaders] = $this->prepareHeaders($headers) ?: [null, null];
		if (!$fromAddr)
		{
			throw new \Horde_Mail_Exception('No From address provided.');
		}
		$jmap = $this->jmapClient($fromAddr);

		$header = static function(string $name) use ($headers)
		{
			foreach ($headers as $key => $value)
			{
				if (strcasecmp($key, $name) === 0) return $value;
			}
			return null;
		};
		// address widgets can hand a caller a full "Display Name <address@example.com>" string,
		// not a bare address - Api\Mail::parseAddressList() is this codebase's own battle-tested
		// RFC 822 parser, same one mail/src/ApiHandler.php's sendViaJmap() already relies on
		$addresses = static function($value)
		{
			if (empty($value)) return null;
			$list = [];
			foreach (Mail::parseAddressList($value) as $address)
			{
				if (!$address->valid) continue;
				$list[] = array_filter([
					'email' => $address->bare_address,
					'name' => $address->personal,
				], static fn($v) => $v !== null && $v !== '');
			}
			return $list ?: null;
		};
		$to = $addresses($header('To'));
		$cc = $addresses($header('Cc'));
		$bcc = $addresses($header('Bcc'));
		if ($bcc === null)
		{
			// a Bcc header, if ever present, is typically stripped before this point - the real
			// Bcc recipients only show up in $recipients (see this method's own @param doc),
			// as whatever's left over once To/Cc are subtracted
			$known = array_map(static fn($a) => strtolower($a['email']), array_merge($to ?: [], $cc ?: []));
			$rcptOnly = array_values(array_diff(array_map('strtolower', $this->parseRecipients($recipients)), $known));
			$bcc = $rcptOnly ? array_map(static fn($e) => ['email' => $e], $rcptOnly) : null;
		}

		// $body is only the BODY (see this method's own @param doc) - Horde_Mime_Part::
		// parseMessage() needs the Content-Type/boundary headers alongside it to correctly
		// interpret a multipart structure, so recombine before parsing, same as
		// Horde_Mail_Transport_Smtphorde::send() recombines them for the wire
		//
		// Horde_Mime_Part::send()'s own toString(['stream' => true]) call leaves the stream's
		// pointer at its END (it was just WRITTEN there, not read) - found live 2026-09-09 while
		// adding test coverage: without rewind() first, stream_get_contents() here returns an
		// EMPTY string for the (normal) case where $body arrives pre-positioned like that, so
		// every real JMAP-transport send would silently create a message with no body and no
		// attachments at all. Horde's own Horde_Mail_Transport_Mock::send() (the reference
		// implementation for exactly this "is_resource($body)" case) already does this same
		// rewind() first, for the same reason.
		if (is_resource($body))
		{
			rewind($body);
		}
		$rawBody = is_resource($body) ? stream_get_contents($body) : (string)$body;
		$mime = \Horde_Mime_Part::parseMessage($textHeaders."\r\n\r\n".$rawBody);

		[$bodyValues, $textBody, $htmlBody, $attachmentParts] = self::splitBodyAndAttachments($mime);

		$attachments = [];
		foreach ($attachmentParts as $spec)
		{
			$part = $spec['part'];
			unset($spec['part']);
			$spec['blobId'] = $jmap->uploadBlob($part->getContents(), $part->getType());
			$attachments[] = array_filter($spec, static fn($v) => $v !== null && $v !== '');
		}

		[$drafts_id, $sent_id, $identities] = $this->resolveMailboxesAndIdentities($jmap);
		// prefer the identity matching the From address, else fall back to the first one - both
		// $identities entries and this comparison are against the backend's own REAL Identity/get
		// (resolveMailboxesAndIdentities() fetches that directly, bypassing our own Identity type's
		// local-synthesis override - see that method's own docblock for why using OUR synthesized
		// id here would fail submit() below outright)
		$identity = current(array_filter($identities, static fn($i) => strcasecmp($i['email'], $fromAddr) === 0)) ?: $identities[0];

		$create = array_filter([
			'mailboxIds' => [$drafts_id => true],
			'keywords' => ['$draft' => true],
			'from' => [array_filter(['email' => $identity['email'], 'name' => $identity['name'] ?? null])],
			'to' => $to,
			'cc' => $cc,
			'bcc' => $bcc,
			// headers are MIME encoded and folded as they go on the wire, JMAP takes the text itself:
			// otherwise the encoded words of special characters are stored as subject, eg. "=?utf-8?b?Z2XDpG5kZXJ0Og==?="
			'subject' => \Horde_Mime::decode(preg_replace('/\r?\n(?=[ \t])/', '', (string)$header('Subject'))),
			'bodyValues' => $bodyValues ?: null,
			'textBody' => $textBody,
			'htmlBody' => $htmlBody,
			'attachments' => $attachments ?: null,
		], static fn($value) => $value !== null);

		$email_set = $jmap->email->set(['s1' => $create]);
		if (!empty($email_set['notCreated']['s1']))
		{
			throw new \Horde_Mail_Exception('Email/set create failed: '.json_encode($email_set['notCreated']['s1']));
		}
		$email_id = $email_set['created']['s1']['id'];

		$result = $jmap->emailSubmission->submit($email_id, $identity['id'], null, $this->saveToSent ? [
			"mailboxIds/$drafts_id" => null,
			"mailboxIds/$sent_id" => true,
			'keywords/$draft' => null,
			// a Sent-folder copy is a message the user themselves sent, not new/incoming mail -
			// mark it read, matching sendViaJmap()'s own convention
			'keywords/$seen' => true,
		] : null, !$this->saveToSent);
		if (isset($result['notCreated']))
		{
			throw new \Horde_Mail_Exception('EmailSubmission/set failed: '.json_encode($result['notCreated']));
		}
	}

	/**
	 * Split an already-rendered MIME message into JMAP bodyValues/textBody/htmlBody plus
	 * attachment specs - pulled out of sendJmap() to make it independently unit-testable without
	 * a live JMAP connection (uploadBlob() needs one, this part doesn't).
	 *
	 * Mailer::setAlternativBody() (the calendar-invite "text/calendar; method=REQUEST/CANCEL/
	 * REPLY" case, RFC 5546) adds its part as a THIRD multipart/alternative sibling of plain/
	 * html, never calling setDisposition() on it - Horde_Mime_Part::getType() alone drops
	 * Content-Type parameters entirely, so without re-attaching "method=" here, a meeting invite
	 * reached JMAP submission as a bare "text/calendar" file ATTACHMENT (the disposition fallback
	 * below), losing both the method= parameter mail clients need to show Accept/Decline buttons
	 * and its inline-alternative (not attachment) semantics. Found live: a customer report that
	 * meeting requests arrived unusable.
	 *
	 * @param \Horde_Mime_Part $mime
	 * @return array{0: array, 1: ?array, 2: ?array, 3: array[]} bodyValues, textBody, htmlBody,
	 *  attachment specs (each with a 'part' key the caller must uploadBlob() and unset itself)
	 */
	protected static function splitBodyAndAttachments(\Horde_Mime_Part $mime) : array
	{
		$bodyValues = [];
		$textBody = $htmlBody = null;
		$plainId = $mime->findBody('plain');
		$htmlId = $mime->findBody('html');
		if ($plainId !== null)
		{
			$part = $mime->getPart($plainId);
			$bodyValues['plain'] = ['value' => $part->getContents(), 'charset' => $part->getCharset() ?: 'utf-8'];
			$textBody = [['partId' => 'plain', 'type' => 'text/plain']];
		}
		if ($htmlId !== null)
		{
			$part = $mime->getPart($htmlId);
			$bodyValues['html'] = ['value' => $part->getContents(), 'charset' => $part->getCharset() ?: 'utf-8'];
			$htmlBody = [['partId' => 'html', 'type' => 'text/html']];
		}
		$skip = array_filter([$plainId, $htmlId], static fn($id) => $id !== null);
		$attachments = [];
		foreach ($mime->partIterator() as $part)
		{
			$id = $part->getMimeId();
			if (in_array($id, $skip, true) || $part->getPrimaryType() === 'multipart')
			{
				continue;
			}
			$type = $part->getType();
			$method = $part->getContentTypeParameter('method');
			if ($method !== null)
			{
				$type .= '; method='.$method;
			}
			$attachments[] = [
				'part' => $part,
				'type' => $type,
				'name' => $part->getName() ?: null,
				'disposition' => $part->getDisposition() ?: ($method !== null ? null : 'attachment'),
				'cid' => $part->getContentId() ?: null,
			];
		}
		return [$bodyValues, $textBody, $htmlBody, $attachments];
	}

	/**
	 * Verify this account can actually submit via JMAP - everything send() needs BEFORE it would
	 * touch a real message (a reachable session, a Drafts/Sent mailbox by role, at least one
	 * Identity) - used by the account-edit wizard's SMTP step to test a JMAP submission choice
	 * the same way it already tests a classic SMTP one, without sending anything.
	 *
	 * @throws \Horde_Mail_Exception
	 */
	public function testConnection() : void
	{
		try {
			$this->resolveMailboxesAndIdentities($this->jmapClient());
		}
		catch (\Horde_Mail_Exception $e) {
			throw $e;
		}
		catch (\Throwable $e) {
			throw new \Horde_Mail_Exception($e);
		}
	}

	/**
	 * @param Http $jmap
	 * @return array{0: string, 1: string, 2: array[]} Drafts mailbox id, Sent mailbox id, list of
	 *  the BACKEND's OWN real RFC 8621 §6.1 Identity objects (at least one)
	 * @throws \Horde_Mail_Exception no Drafts/Sent mailbox by role, or no Identity at all
	 */
	private function resolveMailboxesAndIdentities(Http $jmap) : array
	{
		// acc_folder_sent is the account's own OPTIONAL override (admin_mail::jmapMailboxes()
		// pre-selects it by role at wizard time, but the user/admin can point it at any other
		// mailbox afterwards, by NAME - same "highest precedence" convention as the classic
		// Api\Mail::_getSpecialUseFolder() uses for IMAP accounts) - found live (ticket/forum
		// "sent mail going to Send folder instead of the defined folder"): this always used the
		// role='sent' mailbox unconditionally, silently ignoring that override for every JMAP
		// submission (interactive compose AND any other Api\Mailer caller - notifications,
		// mail-merge, cron - since they all share this one method via smtpTransport()).
		$sentOverride = $this->account->acc_folder_sent ?: null;

		// Fetch only the mailboxes actually needed (bounded regardless of the account's total
		// folder count), NOT every mailbox in the account - found live 2026-12-01, ticket #128961
		// (Nordenham, jenlei01@nordenham.de): their account has 553 own folders, almost all with
		// no role at all - the previous unconditional $jmap->mailbox->get() (Type::get()'s own
		// $ids=null default -> "return everything") made Stalwart reject the whole call as
		// "requestTooLarge" the moment an account has more mailboxes than its own maxObjectsInGet.
		// Same class of bug as Mailbox::getMailboxId()'s own candidate-net fix (249d6bff93), just a
		// DIFFERENT, unbounded Get call that one never touched - and this one affects every
		// non-interactive JMAP-native send (notifications, mail-merge, cron), not just interactive
		// Mail Compose (which has its own, client-side equivalent of this same fix in
		// mail/js/jmap.ts's resolveComposeContext()). RFC 8621 S2.3's "hasAnyRole" filter condition
		// returns only the handful of special-use mailboxes (Inbox/Sent/Drafts/Trash/Junk/...) no
		// matter how many plain folders also exist (confirmed live: only 5 of jenlei01's 553
		// mailboxes have a role).
		$roleIds = $jmap->call('Mailbox/query', [
			'accountId' => $jmap->accountId, 'filter' => ['hasAnyRole' => true],
		])['ids'] ?? [];
		$mailboxes = $jmap->call('Mailbox/get', [
			'accountId' => $jmap->accountId, 'ids' => $roleIds, 'properties' => ['id', 'name', 'parentId', 'role'],
		])['list'] ?? [];
		if ($sentOverride !== null)
		{
			// $sentOverride is a plain folder NAME (acc_folder_sent), which "hasAnyRole" can't find
			// - same bounded candidate-net + exact-match pattern Mailbox::getMailboxId() uses for a
			// name lookup (see the loop below for why a name match still needs disambiguating
			// against every candidate, not just the first one found)
			$nameIds = $jmap->call('Mailbox/query', [
				'accountId' => $jmap->accountId, 'filter' => ['name' => $sentOverride], 'limit' => 50,
			])['ids'] ?? [];
			$mailboxes = array_merge($mailboxes, $jmap->call('Mailbox/get', [
				'accountId' => $jmap->accountId, 'ids' => $nameIds, 'properties' => ['id', 'name', 'parentId', 'role'],
			])['list'] ?? []);
		}

		$drafts_id = $sent_by_role_id = $sent_by_name_top_level_id = $sent_by_name_nested_id = null;
		foreach ($mailboxes as $mailbox)
		{
			if (($mailbox['role'] ?? null) === 'drafts') $drafts_id = $mailbox['id'];
			if (($mailbox['role'] ?? null) === 'sent') $sent_by_role_id = $mailbox['id'];
			// Found live (help forum/Ingo - acc_id shared with ralf, "sent mail does NOT end up in
			// HIS Sent folder"): a plain name-match is ambiguous whenever the user ALSO has some
			// other, personal folder that happens to share the configured override's bare name
			// (eg. Ingo's own "privat/Sent", unrelated to the account's real top-level, role=sent
			// "Sent" mailbox) - this used to just overwrite $sent_id with whichever one the
			// iteration order happened to reach LAST, silently filing the Sent-copy into a
			// completely wrong, user-owned folder (no error anywhere, since the write itself
			// succeeds - it's just the wrong mailbox). A deliberately-configured override is
			// virtually always a TOP-LEVEL special folder (same assumption admin_mail::
			// jmapMailboxes() makes when it pre-selects this value from the role='sent' mailbox's
			// own name at wizard time) - preferring a top-level match over a nested one resolves
			// the ambiguity correctly without disturbing the original (non-ambiguous, top-level)
			// ticket/forum "Sent folder" fix this override exists for.
			if ($sentOverride !== null && $mailbox['name'] === $sentOverride)
			{
				if (($mailbox['parentId'] ?? '') === '') $sent_by_name_top_level_id = $mailbox['id'];
				else $sent_by_name_nested_id = $mailbox['id'];
			}
		}
		// override configured but its mailbox is gone (renamed/deleted) - fall back to role='sent'
		// rather than failing the send outright, same safety net a missing classic IMAP folder gets
		$sent_id = $sent_by_name_top_level_id ?? $sent_by_name_nested_id ?? $sent_by_role_id;
		if (($drafts_id ?? '') === '' || ($sent_id ?? '') === '')
		{
			throw new \Horde_Mail_Exception('Could not find Drafts/Sent mailbox by role for account #'.$this->account->acc_id);
		}
		// deliberately NOT $jmap->identity->get() - Mail\Jmap\Identity overrides that (for BOTH
		// backends) to always return our own locally-synthesized identities/signatures for the
		// compose UI, never a real passthrough (see that class's own docblock: "we don't sync any
		// identity/signature data to Stalwart today") - their `id` is EGroupware's own `ident_id`,
		// never a real backend identityId. submit() below DOES reach the real backend and validates
		// identityId against ITS OWN real Identity registry - found live 2026-09-03 (ralf: "we're
		// not syncing identities to Stalwart, we return them only [via our] shim for our client-side
		// to consume, can that be the reason?" - investigating a merge-send failure): passing our
		// synthesized id straight through fails outright with EmailSubmission/set's own
		// "Identity not found" (RFC 8621 §7.5's ordinary invalidProperties, not a bug in the
		// protocol handling - just the wrong id). `$jmap->call()` is the same raw, no-override
		// mechanism EmailSubmission::set() itself already uses to genuinely reach the backend.
		if (!($identities = $jmap->call('Identity/get', ['accountId' => $jmap->accountId])['list'] ?? []))
		{
			throw new \Horde_Mail_Exception('No JMAP identity found for account #'.$this->account->acc_id);
		}
		return [$drafts_id, $sent_id, $identities];
	}
}
