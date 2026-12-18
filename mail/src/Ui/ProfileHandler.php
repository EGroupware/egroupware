<?php
/**
 * EGroupware Mail: JMAP session bootstrap, push enablement, and quota-display formatting
 *
 * @link https://www.egroupware.org
 * @package mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

namespace EGroupware\Mail\Ui;

use EGroupware\Api;
use EGroupware\Api\Mail;
use EGroupware\Api\Mail\CustomLabels;
use EGroupware\Mail\Ui;

/**
 * A lighter-coupled slice of the "Account/session/profile ajax handlers" group from
 * doc/ai/projects/mail-bo-decoupling.md - unlike ImportHandler/MessageActionHandler, these methods
 * were already written to take an explicit profile/server id rather than relying on `Ui`'s
 * connected mail_bo (see jmapBootstrap()/enablePush()'s own docblocks: this is deliberate, so they
 * have no side effect on the session's "active profile" state), so this class needs no `Ui`
 * instance at all - only two read-only references to `Ui`'s own static properties
 * ($icServerID as jmapBootstrap()'s "no explicit id given" fallback, $delimiter for folder-id
 * parsing), not a constructor dependency.
 *
 * `changeProfile()`/`ajax_changeProfile()`/`gatherVacation()`/`ajax_refreshVacationNotice()`/
 * `ajax_refreshFilters()`/`ajax_refreshQuotaDisplay()` stayed on `Ui` - each either mutates
 * `Ui`'s own instance state directly (`$this->searchTypes`, `$this->statusTypes`,
 * `self::$icServerID` itself) or explicitly constructs/depends on a full `Ui` instance
 * (`ajax_changeProfile()` does `new Ui(false)`, `ajax_refreshVacationNotice()` does
 * `new Ui()`), so there was no clean way to pull them out without just relocating the same
 * full coupling.
 */
class ProfileHandler
{
	/**
	 * Master switch for the still-in-development threaded/conversation view
	 * (doc/ai/projects/mail-threaded-view.md) - deliberately false until that work is finished, so
	 * the feature stays completely inert (no UI, no behaviour change) while it's built
	 * incrementally alongside other in-progress mail-app work.
	 *
	 * Every account's actual supportsThreading value (jmapBootstrap() below) is also gated on a
	 * real capability check on top of this flag: real JMAP (Stalwart) always qualifies once this is
	 * true; a plain-IMAP/local-shim account additionally needs server-advertised
	 * THREAD=REFERENCES/THREAD=REFS (Phase 2, JmapShim's own IMAP THREAD emulation) -
	 * THREAD=ORDEREDSUBJECT-only servers are deliberately never treated as supported (Phase 1
	 * decision: too weak - subject+date grouping only, no real reply-chain awareness - to offer as
	 * "threading support" at all).
	 */
	const THREADING_ENABLED = false;

	/**
	 * Bootstrap payload for client-side direct JMAP access (see Mail\Imap\Stalwart::jmapBootstrap)
	 *
	 * Every account is JMAP-eligible (Stalwart directly, or plain IMAP via localBootstrap()), so
	 * returning null here means the account/server is genuinely unreachable right now - there is no
	 * server-side row-fetch fallback anymore, the client surfaces this as an error.
	 *
	 * @param int|null $icServerID profile / server ID, defaults to the active profile
	 */
	public static function jmapBootstrap($icServerID=null) : void
	{
		$response = Api\Json\Response::get();
		try
		{
			// accountId "0" is never a real account - it's served by mail/jmap.php from an
			// in-file fixture, purely so the client-side JMAP code can be tested/exercised
			// without a real mailbox.
			// Checked BEFORE the "?: Ui::$icServerID" fallback below: '0' is falsy in PHP,
			// so applying that fallback first would silently replace it with the active profile.
			if ((string)$icServerID === '0')
			{
				$bootstrap = self::localBootstrap('0');
				$bootstrap['supportsThreading'] = false;	// fixture account is always local, see THREADING_ENABLED
				$bootstrap['customLabels'] = CustomLabels::getCustomLabels();
				// see the main branch's own comment below for why this rides along on the bootstrap
				// already fetched once per account, instead of a dedicated per-compose-open call
				$bootstrap['hasComposePrepareHook'] = Api\Hooks::count('mail_compose_prepare') > 0;
				$response->data($bootstrap);
				return;
			}
			$resolvedID = $icServerID ?: Ui::$icServerID;
			$imapServer = Mail\Account::read($resolvedID)->imapServer();
			$local = !($imapServer instanceof Mail\Imap\Stalwart);
			$bootstrap = $local
				// any plain IMAP account is served by our own local JMAP shim
				? self::localBootstrap((string)$icServerID)
				: $imapServer->jmapBootstrap();
			if (!$local && !$bootstrap)
			{
				// a genuine Stalwart account whose current credential can never obtain a
				// short-lived access-token - eg. an app-password, which Stalwart permanently
				// restricts to Basic-Auth on IMAP/POP3/SMTP/JMAP only, never a full OAuth/
				// account login (confirmed live against stalwart.egroupware.org), or MFA
				// pending - still has a working real-IMAP/Basic-Auth connection
				// (Stalwart::login()'s own password fallback, Stalwart::accessToken() never
				// throws). We never send the password itself to the client, only a token -
				// so without one, route this account through our own local JMAP shim (real,
				// server-side IMAP) instead of surfacing "account unreachable". Found live
				// 2026-12-18 (Birgit, bb-trunk.egroupware.de): a Stalwart app-password
				// account never started working, because native jmapBootstrap() always
				// returns null for it.
				$local = true;
				$bootstrap = self::localBootstrap((string)$icServerID);
			}
			if ($bootstrap)
			{
				$bootstrap['isLocal'] = $local;
				// see THREADING_ENABLED's docblock - real JMAP (Stalwart) always qualifies once the
				// master flag is on; a local/IMAP-shim account additionally needs a real IMAP THREAD
				// capability (JmapShim's own emulation, doc/ai/projects/mail-threaded-view.md Phase 2)
				$bootstrap['supportsThreading'] = self::THREADING_ENABLED && (!$local
					|| $imapServer->hasCapability('THREAD=REFERENCES')
					|| $imapServer->hasCapability('THREAD=REFS'));
				$bootstrap['customLabels'] = CustomLabels::getCustomLabels();
				// account config only (no extra round-trip beyond the translation below) when
				// acc_folder_trash IS configured - good enough for MailJmap.deleteMessages()'s
				// move-to-trash resolution and the "empty trash" fast path. ONLY when it's NOT
				// configured (found live, help forum "26.9.20260928, Mail werden nicht gelöscht":
				// a bare "Trash" guess here broke an account using Dovecot's own personal-
				// namespace-prefix convention, eg. "INBOX/Trash" - admin_mail's own wizard
				// auto-populates acc_folder_trash from a real detection at account-SETUP time, so
				// this only ever hits a pre-existing/legacy account never run back through it)
				// does this pay for Mail::getTrashFolder()'s own full special-use/namespace-
				// prefix-aware detection (and possible folder auto-creation, same as the classic
				// UI already did) - everyone else keeps the original, cheap, no-round-trip path
				// unchanged.
				//
				// canonicalFolderPath() below: acc_folder_trash/_junk (both admin_mail::
				// mailboxes()'s own select-options AND Mail::getTrashFolder()'s fallback) are
				// stored/returned as the REAL raw IMAP mailbox name (the server's own delimiter,
				// eg. "." - NOT necessarily "/"), but trashFolder/junkFolder's own documented
				// contract (see JmapToken, mail/js/jmap.ts) is the EGroupware-canonical "/"-joined
				// path MailJmap.mailboxId() resolves one segment at a time - a mismatch previously
				// MASKED only because EGroupware's own hosted Dovecot (and most modern Dovecot
				// defaults) already use "/" as the delimiter, making the missing translation a
				// no-op there. Found live 2026-11-26, ticket #128701 (a real external IMAP account
				// using Dovecot's classic "." delimiter, acc_folder_trash="INBOX.Trash"): deleting
				// a message via the context menu, the trash toolbar icon, or any other
				// deleteMessages()/moveAllMatching() path all failed "Folder 'INBOX.Trash' not
				// found" - mailboxId() split that raw value on "/" into one bogus single segment
				// instead of ["INBOX", "Trash"], which correctly matched no top-level mailbox.
				// Real-JMAP (Stalwart) accounts are unaffected - admin_mail::jmapMailboxes() stores
				// the JMAP mailbox's own bare `name` there, never a delimited raw IMAP name.
				$bootstrap['trashFolder'] = $local
					? self::canonicalFolderPath($imapServer, $imapServer->acc_folder_trash ?:
						self::resolveUnconfiguredTrashFolder((int)$resolvedID))
					: ($imapServer->acc_folder_trash ?: 'Trash');
				$bootstrap['junkFolder'] = $local
					? self::canonicalFolderPath($imapServer, $imapServer->acc_folder_junk)
					: ($imapServer->acc_folder_junk ?: null);
					// null -> client falls back to role='sent', same convention as junkFolder above.
					// Found live (help forum "sent mail going to Send folder instead of the defined
					// folder"): MailJmap.resolveComposeContext() always used role='sent' unconditionally,
					// silently ignoring this account-level override - same bug independently also found
					// (and fixed) server-side in Api\Mail\Jmap\Transport::resolveMailboxesAndIdentities().
					$bootstrap['sentFolder'] = $imapServer->acc_folder_sent ?: null;
				// Templates/Outbox have neither an IMAP SPECIAL-USE attribute nor a JMAP role at
				// all (RFC 8621 defines neither) - unlike trash/junk above, there's no
				// role-based fallback whatsoever for a real JMAP server (Stalwart), so the
				// client (folderTree.ts's buildNode()) needs the account's own configured name
				// to identify these two by name instead
				// hierarchy delimiter of the mail server, so the client can refuse a folder name
				// containing it with an understandable reason, instead of silently creating a
				// subfolder (MailJmap.folderNameError())
				$bootstrap['folderDelimiter'] = $local ? Mail\Jmap\Imap::folderDelimiter($imapServer) : '/';
				$bootstrap['templatesFolder'] = $imapServer->acc_folder_template ?: 'Templates';
				$bootstrap['outboxFolder'] = $imapServer->acc_folder_outbox ?: 'Outbox';
				// doc/ai/projects/mail-compose-jmap-migration.md, Step 10 (Phase 2a) - whether any
				// app registered for the mail_compose_prepare hook, so MailApp.bootstrapComposePopup()
				// only pays for the extra endpoint call (Api\Hooks::process() itself, and the JMAP
				// round-trip to fetch its result) when something's actually listening, same "don't
				// pay for what nobody uses" principle as the classic $jmapReplySkip guard. Hook
				// registration is a one-time, installation-wide fact (not per-account), and this
				// bootstrap already runs once per account per window (MailJmap.ensureToken()) - ralf,
				// 2026-09-07: "send that information to client-side once, e.g. with our ensure token
				// request" - riding along here means zero extra round-trips for the common
				// no-hook-registered case, rather than a dedicated per-compose-open check.
				$bootstrap['hasComposePrepareHook'] = Api\Hooks::count('mail_compose_prepare') > 0;
				// No working push-server for this instance (eg. shared hosting with none installed)?
				// Tell the client to try JamWebSocketClient's client-side onPush() instead of the
				// classic server-side JMAP push subscription (self::enablePush() below) - no
				// regression risk either way: if a given browser's WebSocket also doesn't connect,
				// this account had no working push before this either. See
				// doc/ai/projects/mail-jmap-jam-websocket.md for the full design.
				if (!($bootstrap['enableWsPush'] = Api\Json\Push::onlyFallback()))
				{
					// this account's OWN mail-server push capability (NOT to be confused with
					// enableWsPush/Api\Json\Push::onlyFallback() above, which is about whether
					// EGroupware itself has a working push-server) - told to the client so
					// MailJmap.syncAutorefresh() can disable the row list's periodic polling
					// timer whenever real push already covers it (ticket: "Ständiger reload vom
					// Posteingang", 2026-09-23 - this mechanism existed in the classic
					// server-rendered nextmatch, mail_ui::get_rows(), and was dropped when that
					// method was removed during the full client-side JMAP migration)
					$bootstrap['pushAvailable'] = self::enablePush($imapServer, $resolvedID);
				}
			}
			$response->data($bootstrap);
		}
		catch (\Exception $e)
		{
			_egw_log_exception($e);
			$response->data(null);
		}
	}

	/**
	 * jmapBootstrap()'s own fallback for a LOCAL (non-Stalwart) account whose acc_folder_trash
	 * isn't configured at all - Mail::getTrashFolder()'s real special-use/personal-namespace-
	 * prefix-aware detection (same logic the classic, non-JMAP UI already relied on for this exact
	 * case), not just a bare "Trash" guess. Only ever reached for the rare unconfigured case -
	 * see jmapBootstrap()'s own call site for why this doesn't cost anything for a properly
	 * configured account.
	 *
	 * Never throws - jmapBootstrap() is a critical path (no mail folder tree without it); a
	 * hiccup in this one-off detection (or even the extra IMAP round-trip/possible folder
	 * auto-create itself) must degrade to the same bare-name guess this used to always return,
	 * not break the whole bootstrap.
	 *
	 * @param int $profileID already-resolved, valid profile id (jmapBootstrap()'s own $resolvedID)
	 * @return string real Trash folder name/path, or the bare "Trash" fallback on any failure
	 */
	private static function resolveUnconfiguredTrashFolder(int $profileID) : string
	{
		try
		{
			return Mail::getInstance(true, $profileID, false)->getTrashFolder() ?: 'Trash';
		}
		catch (\Throwable $e)
		{
			error_log(__METHOD__.'() failed to detect the real Trash folder for profile '.
				$profileID.': '.$e->getMessage());
			return 'Trash';
		}
	}

	/**
	 * Translate a local/shim account's raw configured folder name (acc_folder_trash/_junk, as
	 * stored by admin_mail::mailboxes() or returned by Mail::getTrashFolder() - the server's OWN
	 * real IMAP mailbox name, using WHATEVER delimiter that server reports, eg. "." - see
	 * jmapBootstrap()'s own call-site docblock) to the EGroupware-canonical "/"-joined path
	 * trashFolder/junkFolder's documented contract promises the client.
	 *
	 * Never throws - a connection hiccup degrades to the raw name unchanged, same as this always
	 * behaved before this translation existed (still correct whenever the server's own delimiter
	 * already is "/", the common case this masked the gap for).
	 *
	 * @param \Horde_Imap_Client_Socket $imapServer local/shim account's own connection
	 * @param string|null $rawName acc_folder_trash/_junk as configured/detected (real IMAP name),
	 *  or null/'' if unconfigured
	 * @return string|null null if $rawName is empty, else the canonical "/"-joined path
	 */
	private static function canonicalFolderPath(\Horde_Imap_Client_Socket $imapServer, ?string $rawName) : ?string
	{
		if (!$rawName)
		{
			return null;
		}
		try
		{
			return Mail\Jmap\Imap::canonicalPath($imapServer, $rawName);
		}
		catch (\Throwable $e)
		{
			return $rawName;
		}
	}

	/**
	 * Bootstrap payload for accounts served by our own local JMAP shim (mail/jmap.php),
	 * i.e. every plain IMAP account (no real JMAP server exists for those) plus the acc_id="0"
	 * demo/test fixture.
	 *
	 * @param string $accountId
	 * @return array values for keys "sessionUrl", "accountId", "access_token", "expires_in"
	 */
	private static function localBootstrap(string $accountId) : array
	{
		return [
			// accountId in the query string lets JmapShim::session() report this specific
			// account's "primaryAccounts"/"accounts" - session() itself is otherwise a shared,
			// generic endpoint with no other way to know which account is asking
			//
			// deliberately a bare path, NOT Api\Framework::getUrl()'s absolute form - jmap-jam's
			// own loadSession() just does fetch(sessionUrl, ...), which resolves a relative URL
			// against the current document just fine, and a relative URL can never mismatch the
			// page's own connect-src 'self' CSP the way an absolute one can if Http::host()'s
			// Setup-configured hostname doesn't exactly match whatever host the browser actually
			// used to reach this page (found live: a real customer's local-shim accounts all
			// failed with a browser-level NetworkError, CSP silently blocking
			// "https://<setup-hostname>/.../mail/jmap.php" against a page whose own origin used a
			// different host) - this endpoint is only ever fetched by the same page that's
			// already loaded, never used externally, so there is no reason to ever need an
			// absolute URL here in the first place.
			'sessionUrl' => Api\Framework::link('/mail/jmap.php').'?accountId='.urlencode($accountId),
			'accountId' => $accountId,
			// NOT the session id: auth is via the session cookie (mail/jmap.php is a
			// same-origin endpoint), this only fills jmap-jam's required bearerToken field
			'access_token' => 'no-token-required',
			'expires_in' => 3600,	// session lifetime is renewed on every request anyway
			'isLocal' => true,
		];
	}

	/**
	 * (Re-)enable server push for a profile, if its mail server supports it and we're not
	 * relying on client-side WS push instead (see jmapBootstrap()'s "enableWsPush" gate)
	 *
	 * Called directly from jmapBootstrap() - i.e. at most once per profile per JMAP-token
	 * lifetime, same as jmapBootstrap() itself, rather than on every row fetch like the old
	 * server-side get_rows() did. Originally triggered by a separate fire-and-forget client
	 * call (Ui::ajax_enablePush()); folded in here since get_rows() removal left that as
	 * the only caller and a redundant round-trip for something jmapBootstrap() already knows
	 * how to do with the $imapServer object it already has in hand.
	 *
	 * Covers both push mechanisms Api\Mail\Imap\PushIface implementors may use: Stalwart's native
	 * JMAP push subscriptions (Api\Mail\Imap\Jmap::enablePush(), always available), and plain
	 * IMAP/Dovecot's mailbox-metadata push token registration (Api\Mail\Imap::enablePush(),
	 * opt-in via the "imap_hosts_with_push" site config) - whichever the account's server class
	 * actually implements.
	 *
	 * No selected-folder context is available this early (jmapBootstrap() runs before the
	 * client has fetched any rows) - Stalwart's "current folder" push-state seed defaults to
	 * INBOX, which only affects the very first push event right after bootstrap; state-diffing
	 * self-corrects from there.
	 *
	 * @param Api\Mail\Imap $imapServer already-resolved server object (jmapBootstrap() has one)
	 * @param int|string $icServerID profile / server ID
	 * @return bool whether this account's mail server actually supports push (whether or not
	 *  registering it below then succeeds) - jmapBootstrap() forwards this to the client
	 */
	private static function enablePush($imapServer, $icServerID) : bool
	{
		try
		{
			$available = $imapServer instanceof Api\Mail\Imap\PushIface && $imapServer->pushAvailable();
			if ($available)
			{
				$imapServer->enablePush(null, $icServerID.Ui::$delimiter.'INBOX');
			}
			return $available;
		}
		catch (\Exception $e)
		{
			_egw_log_exception($e);
			return false;
		}
	}

	/**
	 * Gather info on how to display the quota info
	 *
	 * @param int $_usage amount of usage in Kb
	 * @param int $_limit amount of limit in Kb
	 * @return array array(class => string, text => string, percent => string, freespace => integer)
	 */
	public static function quotaDisplay($_usage, $_limit) : array
	{
		$percent = $_limit == 0 ? 100 : round(($_usage*100)/$_limit);
		$limit = Mail::show_readable_size($_limit*1024);
		$usage = Mail::show_readable_size($_usage*1024);

		if ($_limit > 0)
		{
			$text = $usage.'/'.$limit;
			switch ($percent)
			{
				case ($percent > 90):
					$class = 'mail-index_QuotaRed';
					break;
				case ($percent > 80):
					$class = 'mail-index_QuotaYellow';
					break;
				default:
					$class = 'mail-index_QuotaGreen';
			}
		}
		else
		{
			$text = $usage;
			$class = 'mail-index_QuotaGreen';
		}
		return [
			'class' => $class,
			'text' => lang('Quota: %1', $text),
			'percent' => $percent,
			'freespace' => $_limit*1024 - $_usage*1024,
		];
	}
}