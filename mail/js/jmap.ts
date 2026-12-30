/**
 * mail - direct client-side JMAP access for every mail account
 *
 * getRows()/refreshRows(), wired into NextMatch's row-fetch via fetchRows() +
 * egw.dataRegisterFetch() (see MailApp's constructor/destroy), are the only
 * way mail-list rows get fetched: the browser talks directly to a real JMAP
 * server (Stalwart) or to our own local IMAP-to-JMAP shim (mail/src/JmapShim.php,
 * for plain IMAP accounts) - there is no server-side row-fetch fallback.
 *
 * Label and custom-flag actions are handled directly with JMAP Email/set.
 * Other actions use Api\Mail::splitRowID() when they still need the legacy
 * PHP/IMAP path.
 *
 * @link: https://www.egroupware.org
 * @author EGroupware GmbH [info@egroupware.org]
 * @copyright (c) 2026 by EGroupware GmbH <info-AT-egroupware.org>
 * @package mail
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

import type {MailApp} from "./app";
import type {IegwAppLocal} from "../../api/js/jsapi/egw_global";
import JamClient from "jmap-jam";
import {JamWebSocketClient} from "./jmap-jam-websocket";
import type {RetryableRequestOptions, StateChange} from "./jmap-jam-websocket";
import DOMPurify from "../../api/js/etemplate/Et2Image/dompurify-shim";
import {isNamespaceRootName, sortTopLevel} from "./folderTree";
import {isTnefEntry} from "./tnef";
import {formatDateTime} from "../../api/js/etemplate/Et2Date/Et2Date";
import {convert as htmlToText} from "html-to-text";
import {defaultFontCssRule} from "../../api/js/etemplate/Et2HtmlArea/Et2HtmlAreaConfig";

/**
 * Bookkeeping of the client-side unread-counter sync of one real-JMAP mail profile,
 * see MailJmap.requestCounterSync()
 */
interface CounterSyncState
{
	// JMAP accountId -> Mailbox state the folder-tree badges currently reflect
	states: Record<string, string>;
	// JMAP accountId -> Mailbox ids which had a folder-tree node at the last sync
	mailboxes: Record<string, Set<string>>;
	// the sync currently in flight, if any
	running: Promise<void> | null;
	// another sync was requested while one was in flight: run once more, when that one is done
	again: boolean;
	// the last sync failed: MailApp.push() uses the server-relayed counters again, until one succeeds
	failed: boolean;
	// ms epoch the last sync finished, see MailJmap.COUNTER_SYNC_MAX_AGE_MS
	finished: number;
}

interface JmapToken
{
	sessionUrl : string;
	accountId : string;
	access_token : string;
	expires_at : number;	// ms epoch, with our own safety-margin already subtracted
	isLocal : boolean;
	// true if the server has no working push-server (Api\Json\Push::onlyFallback()) - in that case,
	// and only in that case, MailJmap tries JamWebSocketClient's client-side onPush() instead of the
	// classic server-side JMAP push subscription (ProfileHandler::jmapBootstrap() calls that one
	// directly, server-side), since there's nothing working to lose: no regression risk even if a
	// given browser's WebSocket also doesn't connect.
	enableWsPush : boolean;
	// true if THIS account's own mail server supports push (ProfileHandler::jmapBootstrap(), via
	// Api\Mail\Imap\PushIface::pushAvailable()) - only meaningful/set when enableWsPush is false
	// (the classic server-relayed subscription path); see syncAutorefresh()'s own docblock for
	// why this is NOT the same thing as egw.pushAvailable() (EGroupware's own general push
	// infrastructure, an installation-wide concern unrelated to any one mail account).
	pushAvailable : boolean;
	// see ProfileHandler::THREADING_ENABLED's docblock (doc/ai/projects/mail-threaded-view.md,
	// Phase 1) - false for every account until that work ships; also currently doubles as the
	// "this account's backend doesn't support thread grouping yet" gate (Phase 1 is real-JMAP
	// only, Phase 2 will add IMAP THREAD support for local/shim accounts on top of this).
	supportsThreading : boolean;
	customLabels : Record<string, {name : string, color : string, icon? : string}>;
	trashFolder? : string;	// EGroupware "/"-joined folder path, e.g. "Trash" - see deleteMessages()
	junkFolder? : string;	// EGroupware "/"-joined folder path, e.g. "Junk" - null if not configured
	// account's own OPTIONAL Sent-folder override (acc_folder_sent) - null means "not configured,
	// use role='sent'" (see resolveComposeContext()'s own docblock for the bug this fixes)
	sentFolder? : string | null;
	// Templates/Outbox have no IMAP SPECIAL-USE attribute or JMAP role at all - the account's own
	// configured (or default) name is the only way folderTree.ts's buildNode() can identify them
	// for a real JMAP server; see ProfileHandler::jmapBootstrap()'s docblock
	templatesFolder? : string;
	outboxFolder? : string;
	// hierarchy delimiter of the account's mail server (eg. "." or "/"), which therefore can not
	// be part of a folder name - see MailJmap.folderNameError(). Missing means "/".
	folderDelimiter? : string;
	// doc/ai/projects/mail-compose-jmap-migration.md, Step 10 (Phase 2a) - whether any app
	// registered for the mail_compose_prepare hook (installation-wide, not per-account, but this
	// bootstrap already runs once per account per window - ralf, 2026-09-07: "send that
	// information to client-side once, e.g. with our ensure token request" - so
	// MailApp.bootstrapComposePopup() only pays for the extra hook-invocation endpoint call when
	// something's actually registered, same as ProfileHandler::jmapBootstrap()'s own docblock).
	hasComposePrepareHook : boolean;
}

export interface JmapMessageReference
{
	profileID : string;
	mailboxId : string;
	emailId : string;
}

/**
 * Plain new-message compose input for sendNewEmail() - see that method's docblock. Deliberately
 * minimal (Step 1 of doc/ai/projects/mail-compose-jmap-migration.md): no reply/forward context,
 * no S/MIME yet.
 */
export interface JmapNewEmail
{
	to? : string | string[];	// comma-separated string, or an array of addresses (eg. Et2Email's .value)
	cc? : string | string[];
	bcc? : string | string[];
	/**
	 * MailCompose's own 'replyto' toolbar widget (mail/templates/default/compose.xet) - found live
	 * 2026-09-09 (ralf, relaying a tester report: "the selected ReplyTo is NOT send with the
	 * mail") missing here entirely: classic ComposeMessageBuilder::createMessage() always read
	 * $_formData['replyto'] into the outgoing Mailer (same addAddress(..., 'replyto') call as to/
	 * cc/bcc), but nothing in the JMAP-native send path ever carried it at all - every JMAP-native
	 * send silently dropped a user-selected Reply-To, on both backends.
	 */
	replyTo? : string | string[];
	subject? : string;
	body? : string;
	isHtml? : boolean;
	attachments? : JmapAttachment[];
	/**
	 * RFC 8621 threading headers - Step 4's reply first slice sets both from the message being
	 * replied to (MailJmap.fetchForReply()'s messageId/references): inReplyTo is that message's
	 * own messageId; references is RFC 5322 §3.6.4-correct (that message's own references, if
	 * any, with its own messageId appended - NOT a straight copy of its references, which is
	 * what the classic getReplyData() does and is missing that append step for a message that's
	 * itself already part of a thread).
	 */
	inReplyTo? : string[];
	references? : string[];
	/**
	 * MailCompose's own 'priority' toolbar widget - X-Priority header value ("1"/"3"/"5" = high/
	 * normal/low, mail/src/Compose.php's own $priorities map). Found missing here alongside
	 * replyTo above (2026-09-09) - classic createMessage() always sent this unconditionally.
	 */
	priority? : string;
	/**
	 * MailCompose's own 'disposition' toolbar checkbox ("request a read receipt") - classic
	 * createMessage() sets Disposition-Notification-To to the SENDING identity's own address
	 * (never a separate widget value) only when checked. Found missing here alongside replyTo/
	 * priority above (2026-09-09).
	 */
	requestReadReceipt? : boolean;
	/**
	 * Thread-Topic/Thread-Index/List-Id propagation on reply - classic getReplyData()'s own
	 * equivalent (removed 2014 commit 2172fc769d "support the propagation of Thread-Topic,
	 * Thread-Index and List-Id on reply too"), found missing here entirely 2026-09-09 (ralf: "Does
	 * that mean they are lost when replying to a mail? ... it would be a real regression") -
	 * MailCompose.bootstrapReply() sets all three from whatever MailJmap.fetchForReply() found on
	 * the original message (see JmapReplyContext's own docblock); undefined for a plain
	 * new-message compose or a forward (a forward starts a new thread, same as inReplyTo/
	 * references above).
	 */
	threadTopic? : string;
	threadIndex? : string;
	listId? : string;
	/**
	 * MailCompose's own optional "folder" picker (compose.xet's `id="folder"` et2-select, EGroupware
	 * folder-path strings, noPrefixId) - additional mailbox(es) to also file the sent copy into,
	 * alongside Sent. Found missing here entirely (help forum "sent mail going to Send folder
	 * instead of the defined folder"): classic Send.php reads this into $folderOnMailAccount/
	 * $folderOnServerID and IMAP-copies the sent message into each one, but currentEmailFields()
	 * never read the widget at all, so sendNewEmail() (unlike saveDraft(), which has no equivalent
	 * concept - a draft only ever lives in Drafts) never knew it existed.
	 */
	folder? : string[];
}

/**
 * An attachment ready to reference in an Email/set create - either an already-uploaded blob
 * (MailJmap.uploadAttachment()), or (shim-only, 2026-08-31 VFS-attach follow-up) a `vfsPath`
 * left on the EGroupware server entirely, read directly by
 * Api\Mail\Jmap\Imap::buildMailerFromEmailProperties() at message-build time - no client
 * round-trip at all (ralf: "leave the attachment on the EGroupware server and add it later we
 * construct the mail, no round-trip via the client"). Exactly one of blobId/vfsPath is ever set;
 * a real-JMAP account never receives a vfsPath-shaped entry (Stalwart has no VFS concept) -
 * compose.ts's uploadAttachmentsViaJmap() resolves a `vfsPath` marker to a real uploaded blobId
 * via MailJmap.uploadVfsAttachment() first, whenever the target account isn't the shim.
 */
export interface JmapAttachment
{
	blobId? : string;
	vfsPath? : string;
	/**
	 * Forward-as-attachment only (fetchForForwardAsAttachment()) - the ORIGINAL message's own
	 * classic row-id (mail::profileID::folder::uid), never the blobId. Never sent to the server -
	 * a purely client-side hint so compose.ts's carryForwardAttachments() can open that message's
	 * own display popup directly on click, since mail_ui::displayMessage() has no concept of a
	 * bare blobId at all.
	 */
	sourceRowId? : string;
	name : string;
	type : string;
	size : number;
}

/**
 * A re-uploaded inline image (resolveOutgoingInlineImages()'s own result) - same shape as
 * JmapAttachment plus the fresh Content-ID the rewritten body's `src="cid:..."` now references.
 */
interface JmapInlineImage extends JmapAttachment
{
	cid : string;
}

/**
 * RFC 8621 §6.1 Identity - see MailJmap.getIdentities(). Always synthesized server-side from
 * EGroupware's own Mail\Account (Api\Mail\Jmap\Identity::synthesize(), same implementation for
 * both backends) rather than a real per-backend passthrough - textSignature/htmlSignature are
 * already merge-resolved (placeholders substituted) and, for textSignature, already converted
 * from the always-HTML-authored source - see composeBodyWithSignature()'s docblock for how to
 * combine either variant with a compose body.
 */
export interface JmapIdentity
{
	id : string;
	name : string;
	email : string;
	replyTo : {name? : string; email : string}[] | null;
	bcc : {name? : string; email : string}[] | null;
	textSignature : string;
	htmlSignature : string;
	mayDelete : boolean;
	/**
	 * EGroupware's own extension (RFC 8621 has no such concept) - ticket #125092: the account's
	 * real standard identity is whichever ident_id its own `egw_ea_accounts.ident_id` column
	 * points to (Mail\Account's own `$ident_id` property, admin-settable, see Account::
	 * IDENTITY_JOIN) - the same as this account's acc_id only as long as nobody ever created
	 * another identity for it, not always. Api\Mail\Jmap\Identity::synthesize() sets this from
	 * that real column, never from id===acc_id (a previous version of this fix assumed that
	 * equivalence always held, which isn't always the case).
	 */
	isStandard : boolean;
	/**
	 * EGroupware's own extension (RFC 8621 has no such concept) - ticket #125092: true for an
	 * identity that's genuinely personal to the CURRENT user (`egw_ea_identities.account_id`
	 * equals their own account_id), false for a general identity usable by any user of this mail
	 * account (`account_id=0`, "0=all users of give mail account" per the table's own schema
	 * comment - includes the standard identity, which is general by definition). NOT simply "any
	 * identity other than the standard one" - a previous version of this fix conflated "personal"
	 * with "additional", which a general/shared additional identity would also wrongly match.
	 */
	isPersonal : boolean;
	/**
	 * EGroupware's own extension (RFC 8621 has no such concept either) - set only on a synthetic
	 * entry MailJmap.getPinnedSharedMailboxIdentities() appends for a pinned shared mailbox
	 * (doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 3): the REAL foreign JMAP
	 * accountId to send/save as when this identity is chosen, instead of the profile's own
	 * token.accountId - see resolveComposeContext()'s own targetAccountId.
	 */
	sharedAccountId? : string;
}

/** RFC 8621 EmailAddress shape (from/to/cc/replyTo properties) */
export type JmapEmailAddress = {name? : string; email : string};

/**
 * Result of MailJmap.fetchForReply() - doc/ai/projects/mail-compose-jmap-migration.md's Step 4,
 * first slice (single reply only, no attachments/inline-images/threading-headers yet). `body` is
 * the raw sanitized body FRAGMENT (not fetchBody()'s full wrapDocument()-wrapped display HTML) in
 * whichever of `mimeType`'s shape it's in - ready for quoteOriginalMessage() to wrap.
 */
export interface JmapReplyContext
{
	from : JmapEmailAddress[];
	to : JmapEmailAddress[];
	cc : JmapEmailAddress[];
	/** Only fetched/used by "compose as new" (MailCompose.bootstrapComposeAsNew()) - a reply/forward never reuses the original's own Bcc. */
	bcc : JmapEmailAddress[];
	replyTo : JmapEmailAddress[] | null;
	subject : string;
	date : string;
	mimeType : 'html' | 'plain';
	body : string;
	profileID : string;
	/** RFC 5322 §3.6.4-correct threading headers for the NEW reply - see JmapNewEmail's own docblock. */
	inReplyTo : string[] | null;
	references : string[] | null;
	/**
	 * The original message's own non-inline attachments (blobId-ready, RFC 8621's own `attachments`
	 * convenience property already excludes the primary text/html body - no bodyStructure walking
	 * needed), filtered the same way the classic getForwardData() filters `getMessageAttachments()`:
	 * a cid-referenced inline image is excluded UNLESS its own disposition is 'attachment'. Only
	 * used by "reply with attachments" ($_GET['from'] === 'reply_attachments') - a plain reply
	 * ignores this list entirely, matching the classic code's own behaviour.
	 */
	attachments : JmapAttachment[];
	/**
	 * Thread-Topic/Thread-Index/List-Id propagation on reply - classic getReplyData()'s own
	 * equivalent (removed 2014 commit 2172fc769d "support the propagation of Thread-Topic,
	 * Thread-Index and List-Id on reply too"), found missing here entirely 2026-09-09 (ralf: "Does
	 * that mean they are lost when replying to a mail? ... it would be a real regression") - the
	 * JMAP-native reply path never requested/read these at all. null when the original message
	 * simply had no such header, same as `replyTo` above.
	 */
	threadTopic : string | null;
	threadIndex : string | null;
	listId : string | null;
	/**
	 * A successfully-parsed `Autocrypt:` header from the ORIGINAL (source) message being
	 * replied/forwarded - Autocrypt Phase 5 item 4's remaining wiring (doc/ai/projects/
	 * mail-pgp-signature-verification.md), consumed by MailCompose.bootstrapReply() (`mail/js/
	 * compose.ts`) to feed the SAME consent-dialog/auto-add mechanism (`pgpAutoOfferAddToContact()`,
	 * `mail/js/app.ts`) item 5/7's inline-key case already uses - see
	 * MailJmap.autocryptResultToPgpOffer() for the conversion. null when there's no valid header,
	 * MORE than one valid header (parseAutocryptHeaders()'s own spec-mandated "discard all" rule),
	 * or the message has anything other than exactly one `From` address (Level 1's own "skip
	 * peer-state-relevant processing" rule for a malformed/adversarial multi-From message).
	 */
	autocrypt : AutocryptHeaderResult | null;
}

/** Result of MailJmap.fetchBody() - see that method's docblock */
export type JmapBodyResult =
	{ special : true }
	|
	{
		special : false;
		html : string;
		attachments : any[];
		profileID : string;
		accountId : string;
		isLocal : boolean;
		/** only set for a resolveSpecialCaseBody() S/MIME result - see fetchBody()'s docblock */
		smime? : any;
		/**
		 * Only set for a fetchBodyFromMessagePart() result that came from a real Email/parse of the
		 * embedded message (not the raw-dump fallback) - the embedded message's OWN envelope, since
		 * it otherwise has no independent row of its own for MailApp.display() to show headers from.
		 * `date` is a Unix timestamp (seconds), matching MessageDisplayHandler::
		 * fetchMessagePartEnvelope()'s own `strtotime()` result - both feed the same display() merge.
		 */
		envelope? : { subject : string, from : string, to : string, cc : string, bcc : string, date : number | null };
	};

/**
 * Result of MailJmap.verifyPgpSignature() - `verified`/`keySource` together give the same
 * three-state model setSmimeFlags() already established for S/MIME: `verified` true is the
 * fully-trusted case; `verified` false with `keySource` 'none' means signed but no key was found
 * to check it against at all; `verified` false with a real `keySource` means a key WAS found but
 * the signature didn't validate against it.
 */
export interface PgpSignatureResult
{
	signed : true;
	verified : boolean;
	keySource : 'addressbook' | 'inline' | 'none';
	/** the message's own From address, lowercased - null if genuinely absent */
	email : string | null;
	/**
	 * true when the signature cryptographically verified, but the KEY ITSELF does not claim the
	 * message's own From address in any of its User IDs - `verified` is forced false in this case
	 * too (found live 2026-09-09, ralf, security concern: "check that we only show a signature ...
	 * as validated, IF it's key matches the From header, otherwise it should be shown as
	 * invalid" - a valid signature from a key that doesn't even claim to belong to the sender
	 * proves nothing about the claimed sender at all, same reasoning DKIM/DMARC alignment checks
	 * exist for). Distinguished from a plain crypto failure only so the UI can show a more
	 * specific message (setPgpSignatureFlags(), mail/js/app.ts) - both render as the same
	 * `pgp_sig_invalid` state.
	 */
	addressMismatch? : boolean;
	/**
	 * Populated ONLY when keySource==='inline' (a same-message-supplied key, not from the
	 * addressbook - the PGP analogue of S/MIME's `unknownemail`/`addtocontact` "this cert isn't in
	 * the addressbook yet" case) - the exact armored key text used to verify, plus display-only
	 * metadata, for MailApp.pgpAutoOfferAddToContact()'s (`mail/js/app.ts`) "offer to add this key
	 * to the sender's contact" flow (Autocrypt Phase 5 items 5/7, doc/ai/projects/
	 * mail-pgp-signature-verification.md - ralf, 2026-09-09: "we want the s/mime pgp to look
	 * similar, so users dont have to learn two different things").
	 */
	armoredKey? : string;
	/** hex, no separators (key.getFingerprint()'s own format) - display only */
	keyFingerprint? : string;
	/** the key's primary User ID string (eg. "Name <email>") - display only */
	keyUid? : string;
}

/** A single successfully-parsed `Autocrypt:` header - see MailJmap.parseAutocryptHeader()'s own docblock. */
export interface AutocryptHeaderResult
{
	/** lowercased - always equal to the message's own From address (parseAutocryptHeader() rejects otherwise) */
	addr : string;
	/** base64 minimized-binary-key text, exactly as it appeared in the header - NOT yet re-armored */
	keydata : string;
	/** 'mutual' only if the header explicitly said so - any other/missing value means 'nopreference', per spec */
	preferEncrypt : 'mutual' | 'nopreference';
}

export interface JmapGetRowsQuery
{
	selectedFolder : string;	// "profileID::folder/path"
	start? : number;
	num_rows? : number;
	sort? : string;				// 'ASC' | 'DESC'
	order? : string;			// column id, e.g. 'date', 'subject', 'fromaddress', ...
	cat_id? : string;			// search-type, see mail_ui::$searchTypes
	search? : string;
	filter? : string;			// status filter, see mail_ui::$statusTypes
	// app-header flag filter, ANDed with `filter` above: '' | 'flagged' | 'customFlag1'-'customFlag5',
	// see mail_ui::flagFilterOptions(). Arrives as nextmatch's col_filter[flagFilter].
	flagFilter? : string;
	startdate? : string;
	enddate? : string;
	filter2? : string;			// truthy: "Sneak preview in list" toggle
	// truthy: group the top-level list by JMAP thread (doc/ai/projects/mail-threaded-view.md,
	// Phase 1). No caller sets this yet - see ProfileHandler::THREADING_ENABLED's docblock - and
	// getRows() ignores it unless the profile's token also reports supportsThreading.
	threaded? : boolean;
	// truthy: "Unseen first" toggle (MailApp.toggleUnseenFirst(), index.xet's "unseenFirst" button) -
	// not-yet-seen messages first (newest first), then seen messages (newest first), instead of one
	// flat date order. buildSort() prepends a "hasKeyword"/"$seen" Comparator when this is set.
	unseenFirst? : boolean;
}

type EmailFilterCondition = Record<string, any>;
type EmailFilter = EmailFilterCondition | {operator : 'AND' | 'OR' | 'NOT', conditions : EmailFilter[]};

/**
 * Thrown by MailJmap methods when JMAP was actually reached and answered with a real error (an
 * RFC 8620 method-level ["error", {type, description}] response, or a Mailbox/set|Email/set
 * per-item SetError) - as opposed to a plain network/eligibility failure, which still just
 * resolves null/false so callers keep falling back to the classic ajax_* endpoint silently.
 * Callers that catch a JmapUserError should surface `.message` to the user (egw.message(),
 * a tree error-node, ...) rather than silently retrying via classic - the server has already
 * given a definitive answer, so retrying elsewhere would very likely fail the same way.
 */
export class JmapUserError extends Error {}

/**
 * sendNewEmail() throws this specifically when the account's backend doesn't support JMAP
 * sending yet (IMAP-shim EmailSubmission emulation not built, see
 * doc/ai/projects/mail-compose-jmap-migration.md's Step 2) - callers may catch this distinctly
 * to silently fall back to a non-JMAP send path instead of surfacing it as a user-facing error,
 * unlike a real JmapUserError (a genuine failure worth showing).
 */
export class JmapUnsupportedBackendError extends JmapUserError {}

/**
 * sendNewEmail() throws this when S/MIME sign/encrypt was requested (a smimeType given) but no
 * passphrase - given or session-cached (Smime::resolveMessage()'s own fallback, same as the
 * read-side resolveSpecialCaseBody()) - was enough to unlock the sender's own private key. Caught
 * by MailCompose.trySendViaJmap() to show the SAME smimePassDialog() the classic path already
 * uses. Compare by constructor name, not instanceof - this.app.jmap may be the OPENER window's own
 * instance (see MailCompose.isUnsupportedBackendError()'s own docblock for why).
 */
export class JmapSmimePassphraseError extends JmapUserError {}

/**
 * Thrown by a JMAP-native method to signal "this operation is out of scope for the JMAP path by
 * design here, silently fall back to the classic endpoint instead" - eg. every cross-account
 * copy/move (moveMessages()/copyMessages()/moveAllMatching()/copyAllMatching()). Deliberately does
 * NOT extend JmapUserError: unlike a real failure (shown to the user, or the classic fallback
 * skipped entirely since JMAP already gave a definitive answer), this is an expected, everyday
 * control-flow signal - MailApp.handleJmapError() (mail/js/app.ts) must not console.error() it,
 * that would misreport by-design behaviour as a broken JMAP path (ralf, live report 2026-09-29:
 * "only open is to NOT console.log the caught exception, as it will be reported back as error").
 */
export class JmapUnsupportedOperationError extends Error {}

/**
 * Format one JMAP-shaped error object ({type, description?}) as a human string, or null if it
 * doesn't actually look like a JMAP/HTTP error object (eg. a plain fetch-failure Error/TypeError -
 * jmap-jam's own signal for "couldn't even talk to the server", left as the existing silent-
 * fallback path).
 */
function formatProblem(problem : any) : string | null
{
	// jmap-jam's uploadBlob()/downloadBlob() (unlike request()/requestMany()) catch their own
	// thrown problem-details object internally and re-throw it wrapped as a plain
	// Error("Failed to upload/download blob", {cause: problem}) instead of passing it straight
	// through - unwrap it so callers get the real reason instead of that generic wrapper message.
	// A genuine network-level failure (fetch's own TypeError, no JSON body) gets wrapped the same
	// way; unwrapping still correctly falls through to the null/silent-fallback path below, since
	// that TypeError itself has no "type" property either.
	// (as any).cause: this project's "lib" target (es2020) predates the standard Error.cause
	// (ES2022) - the runtime (and jmap-jam's own compiled dist, which sets it) supports it fine.
	if (problem instanceof Error && (problem as any).cause) problem = (problem as any).cause;
	if (!problem || typeof problem !== 'object' || typeof problem.type !== 'string') return null;
	// JMAP per-method "error" results (RFC 8620 §3.6.2) use "description"; HTTP/session-level
	// errors in RFC 7807 Problem Details format (RFC 8620 §3.2 - used by session loading and by
	// the upload/download blob endpoints specifically) use "detail" instead - eg. Stalwart's
	// "urn:ietf:params:jmap:error:limit" maxSizeUpload response only has "detail", never
	// "description", and was silently falling back to the raw, non-human "type" URN.
	return problem.description || problem.detail || problem.type;
}

/**
 * Classify a caught jmap-jam rejection: a real JMAP/HTTP error (single object or, from
 * requestMany(), an array of them) → human message; anything else (network failure, ineligible
 * account) → null, meaning "keep the existing silent-fallback behaviour".
 */
export function describeJmapError(e : any) : string | null
{
	if (Array.isArray(e))
	{
		const messages = e.map(formatProblem).filter((m) : m is string => m !== null);
		return messages.length ? messages.join('; ') : null;
	}
	return formatProblem(e);
}

/** Format one Mailbox/set or Email/set per-item SetError map (notCreated/notUpdated/notDestroyed), or null if absent/empty. */
export function describeSetError(setErrors : Record<string, any> | undefined) : string | null
{
	if (!setErrors || !Object.keys(setErrors).length) return null;
	return Object.values(setErrors).map(formatProblem).filter((m) : m is string => m !== null).join('; ') || null;
}

/**
 * True if `problem` (a single raw SetError-like value, or an array of them - eg. from
 * describeJmapError()'s own caught-exception shape) is/contains a JMAP "forbidden" type.
 * Callers pass individual problem values (eg. `...Object.values(result.notUpdated ?? {})`), not
 * the raw id-keyed SetError map itself - this does not recurse into plain objects other than
 * arrays.
 */
function isForbiddenProblem(problem : any) : boolean
{
	if (Array.isArray(problem)) return problem.some(isForbiddenProblem);
	return !!problem && typeof problem === 'object' && problem.type === 'forbidden';
}

/**
 * True if `problem` (a single raw SetError-like value, a caught-exception shape, or an array of
 * them) is/contains a "this won't fit" JMAP error - either the blob-upload endpoint's own "limit"
 * type with limit=maxSizeUpload (RFC 8620 S6.3 - also the shape Api\Mail\Jmap\Imap::upload()'s own
 * post_max_size/CONTENT_LENGTH mismatch guard reports), or EmailSubmission/set's own "tooLarge"
 * type (RFC 8621 S7.4 - also the shape Imap::emailSubmissionSet() reclassifies a size-rejecting
 * SMTP response into). Both mean the same thing to the user at different stages (upload vs send),
 * just under different JMAP-spec type names - ralf, 2026-11-04: the server's own raw, untranslated
 * text ("The uploaded file is larger than the server is willing to process.") was shown verbatim;
 * this lets each call site show its own translated, actionable wording instead. Also unwraps
 * jmap-jam's uploadBlob()-style Error(..., {cause}) wrapper, same reasoning as formatProblem()
 * above - uploadAttachment()'s own catch sees that wrapper shape, not the raw problem directly.
 */
export function isTooLargeProblem(problem : any) : boolean
{
	if (Array.isArray(problem)) return problem.some(isTooLargeProblem);
	if (problem instanceof Error && (problem as any).cause) return isTooLargeProblem((problem as any).cause);
	if (!problem || typeof problem !== 'object') return false;
	return problem.type === 'tooLarge' ||
		(problem.type === 'urn:ietf:params:jmap:error:limit' && problem.limit === 'maxSizeUpload');
}

/**
 * True if `problem` is/contains Stalwart's "a blobId this Email/set create referenced no longer
 * exists" SetError - found live 2026-11-23/24 (tickets #128171 and others, multiple Stalwart-
 * migrated instances), description text "One or more blobIds do not exist on this server." Root
 * cause: resolveOutgoingInlineImages()'s own `inlineImageUploads` cache (see its docblock) is
 * keyed by the body's literal `src` string and lives for as long as this MailJmap instance does
 * (effectively the whole browser tab, not one compose session) - an HTML signature with an
 * embedded (`data:`/`blob:`) logo image re-inserts the SAME src on every brand-new compose, so
 * after the FIRST send/autosave ever uploads it, every later one just replays that same cached
 * blobId, with no freshness check - eventually Stalwart's own blob-store GC reclaims it (RFC 8620
 * S6 gives Upload no guaranteed indefinite lifetime once not freshly referenced) and every
 * subsequent send fails, until the compose is switched to plain text (bypassing
 * resolveOutgoingInlineImages() entirely) or the tab is reloaded (dropping the cache).
 *
 * Originally (and still, as a fallback below) matched on description text with a plain
 * `invalidProperties` type, since that's what live testing showed 2026-11-23/24. Ticket #128931,
 * 2026-12-08: still reproduced with that exact wording, yet self-heal never even attempted a
 * retry - Stalwart's own source (crates/jmap/src/email/set.rs) gives this a dedicated SetError
 * type, `blobNotFound`, not `invalidProperties`; the `invalidProperties` match below is kept only
 * for whatever server version/configuration actually produced the original live finding (or any
 * other JMAP server that reuses this exact wording under `invalidProperties`).
 */
function isBlobNotFoundProblem(problem : any) : boolean
{
	if (Array.isArray(problem)) return problem.some(isBlobNotFoundProblem);
	if (problem instanceof Error && (problem as any).cause) return isBlobNotFoundProblem((problem as any).cause);
	if (!problem || typeof problem !== 'object') return false;
	if (problem.type === 'blobNotFound') return true;
	const text = (problem.description || problem.detail || '').toString();
	return problem.type === 'invalidProperties' && /\bblobid/i.test(text) && /\bexist/i.test(text);
}

/**
 * Build a user-facing message for a failed write against a SHARED (someone else's) mailbox or
 * message - almost always means the owner hasn't granted the specific ACL right this action
 * needs, not a generic JMAP failure (ralf, 2026-10-30: "it's important that these operations ...
 * might fail, and we need a reasonable error to the user, mostly it will be that he has not been
 * granted enough rights by the owner, to do that action"). Falls back to the ordinary
 * describeSetError()/describeJmapError() message for anything that ISN'T specifically a
 * "forbidden" SetError/problem, so a genuinely different failure (eg. a stale/renamed mailbox)
 * still shows its own real reason instead of a misleading blanket "no rights" message.
 *
 * @param problems one or more raw SetError-map / caught-exception values to inspect for a
 *  "forbidden" type - pass everything you have (eg. both `result.notUpdated` and, in a catch
 *  block, the caught `e`), order doesn't matter
 */
export function describeSharedAccountError(egw : { lang(key : string, ...args : any[]) : string },
	fallback : string | null, ...problems : any[]) : string
{
	if (problems.some(isForbiddenProblem))
	{
		return egw.lang('You do not have sufficient rights for this action in this shared folder - ask the folder owner to grant them');
	}
	return fallback ?? egw.lang('Account not reachable');
}

/**
 * Ticket #125201: Api\Mail\Jmap\Imap::emailSubmissionSet()'s own shim-only "failedRecipients"
 * extension (address => reason, EmailSubmission/set's created.sub1 - see that PHP code's own
 * docblock) - present, non-empty, only when Api\Mailer::send() itself already recovered from a
 * PARTIAL SMTP rejection (some, not all, recipients bounced) by retrying without them. The
 * message DID go out to everyone else; this builds the one user-facing sentence that's the only
 * place that fact ever reaches the user, since send() itself no longer throws for this case at
 * all. Returns null (no message to show) for an absent/empty map - always the case for a real
 * Stalwart account, whose own native EmailSubmission/set response never carries this extension.
 */
export function describeFailedRecipientsWarning(egw : { lang(key : string, ...args : any[]) : string },
	failedRecipients : Record<string, string> | undefined) : string | null
{
	if (!failedRecipients || !Object.keys(failedRecipients).length) return null;
	const list = Object.entries(failedRecipients).map(([address, reason]) => `${address} (${reason})`).join(', ');
	return egw.lang('The mail was sent successfully to all recipients, except the following: %1', list);
}

/**
 * egw.preference() for a checkbox-style preference returns the server's raw stored value, often
 * the literal string "0" for "off" - PHP's own !$value treats that as falsy, but a non-empty JS
 * string is ALWAYS truthy (only "", 0, null, undefined, NaN, false are falsy), so plain `!value`
 * silently inverts to the wrong answer for a "0"-stored preference. Bit us both in
 * MailJmap.getMailboxChildren()'s isSubscribed filter and MailApp.buildFolderLevelData()'s
 * client-side display filter - both used `!egw.preference(...)` directly.
 */
export function isPreferenceOn(value : any) : boolean
{
	return !!value && value !== '0';
}

/**
 * Format a JMAP {name, email} address as an RFC 5322 "display-name <addr-spec>" mailbox string,
 * quoting the display name when it contains any character that would otherwise be misread once
 * this string re-enters an address-list parser (an Et2Email widget's own value, a later reply's
 * To field, ...).
 *
 * Found live 2026-09-04 (ralf: a reply's To field failed contact validation with a "missing
 * closing quote" error) - an Exchange sender's real display name was `Mueller, Jens` (a comma is
 * completely valid RFC 5322 content for a quoted-string, and Outlook always sends it that way,
 * `"Mueller, Jens" <...>`), but every one of this file's several `a.name ? \`${a.name} <${a.email}>\`
 * : a.email` call sites dropped that quoting on the way back out - the comma then read as an
 * address-list SEPARATOR downstream, splitting one mailbox into two malformed fragments.
 */
export function formatJmapAddress(a : { name? : string, email : string }) : string
{
	if (!a.name) return a.email;
	// RFC 5322 "specials" - any of these in an unquoted phrase would be misread as syntax
	// (comma: address separator, <>: the addr-spec delimiters themselves, etc.)
	const needsQuoting = /["\\,()<>@:;\[\]]/.test(a.name);
	const name = needsQuoting ? `"${a.name.replace(/(["\\])/g, '\\$1')}"` : a.name;
	return `${name} <${a.email}>`;
}

/**
 * Direct JMAP access, using Stalwart or the local plain-IMAP JMAP shim selected by the bootstrap.
 */
export class MailJmap
{
	protected app : MailApp;

	// how long to skip re-checking a profile that just turned out not to be JMAP-eligible
	private static readonly INELIGIBLE_RECHECK_INTERVAL = 5 * 60 * 1000;
	/**
	 * Minimum time between two token refreshes forced by a refused token (401): the first one is immediate,
	 * a repeated refusal of the NEW token waits AUTH_REFRESH_MIN_INTERVAL, doubling up to AUTH_REFRESH_MAX_INTERVAL
	 */
	private static readonly AUTH_REFRESH_MIN_INTERVAL = 60 * 1000;
	private static readonly AUTH_REFRESH_MAX_INTERVAL = 10 * 60 * 1000;

	// Synthetic parentId for the "user" namespace-root pseudo-mailbox injected by
	// injectSharedAccountsRoot() below - never a real JMAP Mailbox id (those are opaque,
	// server-assigned strings with no particular format), so this can't collide with one.
	// getMailboxChildren() recognizes it to list the shared accounts themselves instead of making a
	// real Mailbox/query call.
	//
	// Found live 2026-11-08 (ralf, acc_id 89, folder "user/info"): a row-id carrying this encoding
	// round-trips fine through every JS-only path (messageReference(), egw.data's own uid cache,
	// ...), but a row ACTION driven by the datagrid's own selection tracking (Et2Nextmatch's
	// `et2-selection-changed`, read via nm.getSelection()) silently turned into a no-op - "mark
	// unread" fired no server call and no optimistic UI update at all, for this row and this row
	// only. Root cause: SOMEWHERE in that selection path the row id passes through an HTML
	// string round-trip (confirmed live: `el.setAttribute('x', 'a\u0000b'); el.outerHTML` then
	// re-parsed via `innerHTML` turns the embedded NUL into U+FFFD - the HTML5 tokenizer's
	// "unexpected-null-character" replacement rule, which applies to NUL alone and leaves every
	// other C0 control character untouched). That silently corrupts just the two NUL bytes in this
	// sentinel, so decodeSharedMailboxId() below no longer recognizes its own prefix and the whole
	// row id is treated as unresolvable. Changed to \u0001 (confirmed safe through the exact same
	// round-trip) rather than chasing the actual HTML-reparse call site, since nothing requires NUL
	// specifically and every other control byte survives.
	private static readonly SHARED_ACCOUNTS_ROOT_ID = '\u0001shared-accounts\u0001';
	// Separates SHARED_ACCOUNTS_ROOT_ID + <shared accountId> from the real (possibly empty) JMAP
	// Mailbox id nested underneath it - see getSharedAccountMailboxChildren()'s own docblock for
	// the full encoding. \u0002 (distinct from the root sentinel's own \u0001, and - like it - never
	// found in a real opaque JMAP id) so it can never collide with a real id.
	private static readonly SHARED_ACCOUNT_SEP = '\u0002';

	/**
	 * Decode a message row-id's own mailboxId segment back into {accountId, mailboxId} - undoing
	 * getRows()'s own row-id encoding (SHARED_ACCOUNTS_ROOT_ID + accountId + SHARED_ACCOUNT_SEP +
	 * realMailboxId, see that method's own docblock around its `encodedMailboxId` local) for a
	 * message whose row came from a shared account's folder. Returns null for an ordinary,
	 * non-prefixed mailboxId - callers fall back to the viewer's own token.accountId in that case.
	 */
	private static decodeSharedMailboxId(mailboxId : string) : { accountId : string, mailboxId : string } | null
	{
		if (!mailboxId.startsWith(MailJmap.SHARED_ACCOUNTS_ROOT_ID)) return null;
		const rest = mailboxId.slice(MailJmap.SHARED_ACCOUNTS_ROOT_ID.length);
		const sepIdx = rest.indexOf(MailJmap.SHARED_ACCOUNT_SEP);
		if (sepIdx < 0) return null;
		return {accountId: rest.slice(0, sepIdx), mailboxId: rest.slice(sepIdx + 1)};
	}

	/** Inverse of decodeSharedMailboxId() - only needed where a real (non row-id-sourced) mailboxId must be re-encoded before being handed to updateIds()/destroyIds() (eg. moveAllMatching() and friends, driven by a plain queryAllIds() id list rather than JmapMessageReference[]). `viewerAccountId` is the profile's own token.accountId - returns `mailboxId` unchanged when `accountId` matches it (nothing to encode). */
	private static encodeSharedMailboxId(accountId : string, viewerAccountId : string, mailboxId : string) : string
	{
		return accountId !== viewerAccountId
			? MailJmap.SHARED_ACCOUNTS_ROOT_ID + accountId + MailJmap.SHARED_ACCOUNT_SEP + mailboxId
			: mailboxId;
	}

	/**
	 * Resolve a JmapMessageReference's (messageReference()'s own return value) REAL owning JMAP
	 * accountId - decoding getRows()'s own shared-account row-id encoding carried on `mailboxId`
	 * (decodeSharedMailboxId()) when present, falling back to the profile's own `token.accountId`
	 * for an ordinary row. The one-line fix every per-row read (fetchBody(), fetchForReply(),
	 * verifyPgpSignature(), ...) needed: a JMAP Email id is only unique WITHIN its own account (no
	 * RFC 8621 global-id guarantee), so asking Stalwart for `emailId` under the wrong account
	 * doesn't reliably fail - it can silently return a real, unrelated message that just happens to
	 * share the same id in the VIEWER's own account (found live 2026-11-08: opening a shared
	 * "info@" folder's message showed a completely different, decade-old message from the viewer's
	 * own mailbox - same root cause as updateKeywords()'s own docblock already flagged for writes).
	 */
	private static rowAccountId(token : JmapToken, mailboxId : string) : string
	{
		return MailJmap.decodeSharedMailboxId(mailboxId)?.accountId ?? token.accountId;
	}

	/**
	 * Copy a blob from one JMAP account's own blob store into another's, via a plain download+
	 * re-upload round-trip - RFC 8620 has no cross-account blob-copy primitive (unlike Email/copy
	 * for a whole message, RFC 8620 §5.4). A no-op (returns `blobId` unchanged) when both accounts
	 * already match.
	 *
	 * Needed wherever a row ACTION (not just viewing) reuses a shared-account message's own blobId
	 * in a NEW Email/set create/import under the VIEWER's own account -
	 * importAttachedMessageToDrafts()'s sub-part reply and fetchForForwardAsAttachment()'s
	 * forward-as-attachment, both of which would otherwise hand Stalwart a blobId it can't find at
	 * all under the target account (a blob, like an Email id, is scoped to its own account).
	 */
	private async copyBlobCrossAccount(client : JamWebSocketClient, sourceAccountId : string, targetAccountId : string,
		blobId : string, mimeType : string, filename : string) : Promise<string>
	{
		if (sourceAccountId === targetAccountId)
		{
			return blobId;
		}
		const response = await client.downloadBlob({accountId: sourceAccountId, blobId, mimeType, fileName: filename});
		const blob = await response.blob();
		const uploaded = await client.uploadBlob(targetAccountId, blob);
		return uploaded.blobId;
	}

	/**
	 * Resolve a row id's REAL owning JMAP accountId - public wrapper around rowAccountId() for
	 * callers outside this class that only have a rowId and a blobId, not a full
	 * JmapMessageReference (MailApp.downloadOneAttachment(), app.ts).
	 *
	 * @return null if this account has no usable JMAP access-token right now (same "can't reach it"
	 *  case every other method here returns null/false for, rather than throwing)
	 */
	async accountIdForRow(rowId : string) : Promise<string | null>
	{
		const ref = this.messageReference(rowId);
		const token = await this.ensureToken(ref.profileID);
		return token ? MailJmap.rowAccountId(token, ref.mailboxId) : null;
	}

	// keyed by profileID, since a user may have several JMAP-backed mail accounts
	private tokens : Record<string, JmapToken> = {};
	private tokenPromises : Record<string, Promise<JmapToken | null>> = {};
	private clients : Record<string, JamWebSocketClient> = {};
	private refreshTimers : Record<string, number> = {};
	// ticket #129471: when Stalwart refuses a cached token (eg. after a password change), see tokenRefused()
	private authRefresh : Record<string, {last : number, failures : number}> = {};
	private ineligibleUntil : Record<string, number> = {};
	// keyed by "profileID::mailboxId" - a mailbox's JMAP role never changes once assigned, so this
	// is never invalidated (see mailboxRole()'s own docblock)
	private mailboxRoleCache : Record<string, string | null> = {};
	// whether enablePushOnce() has already (fire-and-forget) registered client-side WS push for the
	// profile's current token - reset whenever ensureToken() obtains a fresh token. Only relevant
	// when token.enableWsPush is true; the classic server-side path is handled entirely by
	// ProfileHandler::jmapBootstrap() and needs no client-side bookkeeping at all.
	private pushEnabled : Record<string, boolean> = {};
	// "profileID::folder/path" -> JMAP Mailbox id
	private mailboxIds : Record<string, string> = {};
	// profileID -> JMAP folderId -> path ("INBOX", "INBOX/Sub", ...) - see folderId2path()
	private folderPaths : Record<string, Record<string, string>> = {};
	// profileID -> JMAP accountId -> dataType ("Email"/"Mailbox") -> last-seen JMAP state string -
	// the baseline enableWsPush()'s onPush() callback diffs each new StateChange against, see
	// processWsPushStates()
	private wsPushStates : Record<string, Record<string, Record<string, string>>> = {};
	// profileID -> bookkeeping of the client-side unread-counter sync, see requestCounterSync()
	private counterSync: Record<string, CounterSyncState> = {};
	// rowId -> verifyPgpSignature() result, or null if not PGP-signed at all; a key simply being
	// absent means "never checked yet" (see peekPgpSignature()). Avoids re-doing the whole-message
	// download + openpgp verify every time the same message is viewed again, and lets
	// MailApp.composeMessage() synchronously ask "was the message I'm replying to signed?" for the
	// reply/forward auto-match feature (doc/ai/projects/mail-pgp-signature-verification.md's
	// "Planned follow-up" #4) without paying for another async round trip on top of the one the
	// preview pane's own trigger call already made moments earlier.
	private pgpSignatureCache : Record<string, PgpSignatureResult | null> = {};
	// rowId -> was this message's bodyStructure multipart/encrypted (PGP)? Populated by fetchBody()
	// for every message it loads (findPgpPart() is a cheap, pure structural walk of the
	// already-fetched bodyStructure, no extra network cost) - same "peek what was already found"
	// reasoning as pgpSignatureCache above, for MailApp.composeMessage()'s reply/forward
	// auto-match. PGP encryption has no separate "verify" step the way signing does, so this is
	// just a plain boolean, not a richer result type.
	private pgpEncryptedCache : Record<string, boolean> = {};

	/**
	 * Rows with a cached PGP check (pgpSignatureCache and/or pgpEncryptedCache), least recently
	 * touched first - same unbounded-growth concern rowsWithUrls/touchRowUrls() already solves
	 * for object URLs, for these two small per-row caches instead. Each entry only holds a
	 * verify-result object or a boolean, so the per-entry cost is tiny, but a multi-week session
	 * reading thousands of messages would otherwise grow both of these forever.
	 */
	private rowsWithPgpCache : string[] = [];

	private static readonly MAX_ROWS_WITH_PGP_CACHE = 200;

	/** Mark a row as the most recently PGP-checked, evicting both caches for whatever falls out. */
	private touchPgpCache(rowId : string) : void
	{
		const index = this.rowsWithPgpCache.indexOf(rowId);
		if (index !== -1)
		{
			this.rowsWithPgpCache.splice(index, 1);
		}
		this.rowsWithPgpCache.push(rowId);
		while (this.rowsWithPgpCache.length > MailJmap.MAX_ROWS_WITH_PGP_CACHE)
		{
			const evicted = this.rowsWithPgpCache.shift();
			delete this.pgpSignatureCache[evicted];
			delete this.pgpEncryptedCache[evicted];
		}
	}

	private static readonly CUSTOM_FLAGS = ['customFlag1', 'customFlag2', 'customFlag3', 'customFlag4', 'customFlag5'];
	// standard (non-label, non-custom-flag) system flags the UI can bulk-toggle for an explicit
	// selection - keyed by the base ("un"-stripped) action id used throughout mail/js/app.ts
	private static readonly SYSTEM_FLAG_KEYWORDS : Record<string, string> = {read: '$seen', flagged: '$flagged'};
	private static readonly QUERY_PAGE_SIZE = 500;
	// see fetchForReply()'s own use of this - a nameless attachment part this tiny is boundary
	// padding noise, never real content
	private static readonly NAMELESS_ARTIFACT_MAX_SIZE = 16;
	// RFC 8621 §4.1.3 header-property name for the MDN (read-receipt) prompt - matches
	// JmapShim::MDN_HEADER_PROPERTY (mail/src/JmapShim.php), which echoes this same key back for
	// local-shim accounts; a real JMAP server (Stalwart) does so natively per spec
	private static readonly MDN_HEADER_PROPERTY = 'header:disposition-notification-to:asText';
	// same RFC 8621 header-property mechanism, used to detect a message that's ENTIRELY an S/MIME
	// signature/encryption wrapper (no real user-facing attachments at all) so the row-list
	// attachment icon isn't shown for it - see email2row()'s use of this
	// Bare form (no ":asText"/":asRaw" suffix), unlike MDN_HEADER_PROPERTY above - verified live
	// 2026-09-02 against a real JMAP server (Stalwart): header:content-type:asText always comes
	// back null (Content-Type is a "structured" RFC 5322 header - "asText", meant for unstructured
	// free-text headers, isn't valid/supported for it there), and header:content-type:asRaw comes
	// back MISSING from the response entirely rather than under that exact key - RFC 8621 §4.1.3
	// says the bare form ("header:content-type") IS "asRaw" by default, and Stalwart echoes
	// properties back under their CANONICAL key, collapsing the explicit ":asRaw" suffix away. The
	// bare form's raw, undecoded value is all isSmimeWrapperOnly() needs anyway (plain ASCII
	// type/param text, never RFC 2047-encoded).
	private static readonly CONTENT_TYPE_HEADER_PROPERTY = 'header:content-type';
	// X-Priority for the row-list priority mark - classic mail_ui::header2gridelements() showed a
	// prio_high/prio_low icon and a prio_high row class, lost when get_rows() was removed. Bare
	// RFC 8621 §4.1.3 form, the same key the local IMAP shim already serves
	// (Api\Mail\Jmap\Imap::PRIORITY_HEADER_PROPERTY) inside its existing X-Priority/
	// Disposition-Notification-To header fetch - no extra IMAP round trip per row.
	private static readonly PRIORITY_HEADER_PROPERTY = 'header:X-Priority';
	// Thread-Topic/Thread-Index/List-Id reply propagation (classic getReplyData()'s equivalent,
	// removed 2014 commit 2172fc769d, found missing here entirely 2026-09-09 - see
	// fetchForReply()'s own use of these). Matches Api\Mail\Jmap\Imap::THREAD_TOPIC_HEADER_PROPERTY
	// et al (api/src/Mail/Jmap/Imap.php) for the local shim; a real JMAP server (Stalwart) should
	// answer these natively per RFC 8621 §4.1.3 - NOT yet live-verified there (all 3 are
	// unstructured free-text-shaped headers, so "asText" is expected to behave unlike
	// CONTENT_TYPE_HEADER_PROPERTY's own structured-header caveat above, but confirm live before
	// relying on it further).
	private static readonly THREAD_TOPIC_HEADER_PROPERTY = 'header:thread-topic:asText';
	private static readonly THREAD_INDEX_HEADER_PROPERTY = 'header:thread-index:asText';
	private static readonly LIST_ID_HEADER_PROPERTY = 'header:list-id:asText';
	// RFC 8621 §4.1.3 ":all" suffix - ALL raw Autocrypt: header instances as an array (needed to
	// apply parseAutocryptHeaders()'s own spec-mandated "more than one valid header discards all of
	// them" rule, see its own docblock in mail/js/jmap.ts) - used by fetchForReply() below, Phase 5
	// item 4's "wire the header parser to a real message" piece. Bare/raw form deliberately, same
	// reasoning as CONTENT_TYPE_HEADER_PROPERTY's own live-verified precedent above (an explicit
	// ":asRaw" suffix gets silently collapsed by Stalwart's response, echoed back under the bare
	// canonical key instead) - live-verified 2026-09-09 (ralf found a real Autocrypt-bearing
	// message in acc_id=1's own Inbox and gave its emailId) that this specific property comes back
	// keyed under the EXACT literal string requested here, NOT collapsed/renamed the way an
	// explicit ":asRaw" suffix would be - confirmed via a real Email/get against real Stalwart, then
	// parseAutocryptHeader()/autocryptResultToPgpOffer() run against the real result: correct addr/
	// keydata, and a real 40-hex-char fingerprint + the key's own actual User ID out the other end.
	private static readonly AUTOCRYPT_HEADER_PROPERTY = 'header:Autocrypt:all';
	// JMAP Quota extension (RFC 9425) - matches Mail\Jmap::JMAP_QUOTA (api/src/Mail/Jmap.php)
	private static readonly JMAP_QUOTA = 'urn:ietf:params:jmap:quota';
	// Per-profile cache of getQuota()'s formatted result - refreshQuotaDisplay() (app.ts)
	// is called on every single folder click, not just an actual account switch, and quota
	// rarely changes visibly between those - a long TTL avoids a fresh (comparatively expensive)
	// JMAP round-trip (or worse, falling back to the classic IMAP connect+examine chain) on
	// every one of those.
	private quotaCache : Record<string, { data : Record<string, any>, expires : number }> = {};
	private static readonly QUOTA_CACHE_TTL = 2 * 60 * 60 * 1000;

	// sessionStorage key prefix for popupCheckCert()'s debounce (one popup per account per 5min,
	// survives a page reload within the same tab/session) - mirrors the classic
	// mail_ui::callWizard()'s Api\Cache::getSession() 5min debounce
	private static readonly CHECK_CERT_POPUP_KEY_PREFIX = 'mail_checkCert_popup_';
	private static readonly CHECK_CERT_POPUP_DEBOUNCE_MS = 5 * 60 * 1000;

	// popupCheckCert()'s confirmation gate (see its docblock):
	// how long a failure has to persist before the recheck that decides whether the wizard opens,
	// and the per-account state while such a recheck is pending
	private static readonly CHECK_CERT_CONFIRM_DELAY_MS = 20 * 1000;
	private checkCertPending: Record<string, {
		type: 'imap' | 'jmap' | 'smtp' | 'sieve',
		originalError?: unknown,
		timer: number,
	}> = {};

	// help.egroupware.org "Rückmeldung zu 26.9.20260928" (Jürgen): a genuine "couldn't even talk
	// to the server" failure right after this tab regained visibility (eg. switching back from
	// another window) is very likely just the browser resuming a connection it throttled/
	// suspended while backgrounded, not a real account problem - handleFetchRowsError() uses this
	// to stay quiet for that case instead of popping up the account wizard (which then even gets
	// blocked by the browser's own popup blocker on top, adding a second, more confusing message)
	// for what the very next background poll cycle (Et2NextmatchAutoRefresh) will most likely
	// resolve on its own anyway.
	private static readonly VISIBILITY_RESUME_GRACE_MS = 5000;
	private recentlyResumedVisibilityAt = 0;

	// A folder-tree badge of a real-JMAP account is never older than this, while the tab is visible:
	// the safety net for a push which silently stopped (see syncCountersIfDue())
	private static readonly COUNTER_SYNC_MAX_AGE_MS = 60000;
	private static counterSyncTimerInstalled = false;

	private static readonly CSP_RELOAD_KEY = 'mail_jmap_csp_reload';
	private static cspListenerInstalled = false;
	// see onOnline()'s own docblock - installed once at window level, same pattern as the
	// securitypolicyviolation listener right below
	private static onlineListenerInstalled = false;
	// the most-recently-constructed instance - the securitypolicyviolation listener below is
	// installed (window-level) only once, but needs the CURRENT instance's this.tokens to decide
	// whether a violation is actually one of our own accounts, so it's looked up through here
	// rather than closing over "this" from whichever instance happened to install the listener
	private static current : MailJmap | null = null;

	get egw() : IegwAppLocal
	{
		return this.app.egw;
	}

	constructor(app : MailApp)
	{
		this.app = app;
		MailJmap.current = this;
		if (!MailJmap.cspListenerInstalled)
		{
			MailJmap.cspListenerInstalled = true;
			window.addEventListener('securitypolicyviolation',
				(e : SecurityPolicyViolationEvent) => MailJmap.current?.onCspViolation(e));
		}
		if (!MailJmap.onlineListenerInstalled)
		{
			MailJmap.onlineListenerInstalled = true;
			window.addEventListener('online', () => MailJmap.current?.onOnline());
		}
		// see syncCountersIfDue()'s own docblock - one timer for whichever instance is current,
		// same pattern as the window-level listeners above
		if (!MailJmap.counterSyncTimerInstalled)
		{
			MailJmap.counterSyncTimerInstalled = true;
			window.setInterval(() => MailJmap.current?.syncCountersIfDue(), MailJmap.COUNTER_SYNC_MAX_AGE_MS / 4);
		}
		// see VISIBILITY_RESUME_GRACE_MS's own docblock
		document.addEventListener('visibilitychange', () =>
		{
			if (!document.hidden)
			{
				this.recentlyResumedVisibilityAt = Date.now();
				// a hidden tab is not kept up to date (see syncCountersIfDue()), catch up right away
				if (MailJmap.current === this)
				{
					this.syncCountersIfDue(0);
				}
			}
		});
	}

	/**
	 * Recover from a page that was loaded BEFORE this account's JMAP host was added to our own
	 * Content-Security-Policy's connect-src allowlist (mail_hooks::csp_connect_src()) - a brand
	 * new Stalwart account (real external host, not one of the same-origin sentinel values) is
	 * only in that hook's answer once it exists in the DB, but the CURRENT page's CSP response
	 * header was already sent before that; the browser then blocks this account's own session
	 * fetch and reports it via this `securitypolicyviolation` event.
	 *
	 * Reacting to the EVENT directly (rather than to the resulting fetch/session promise
	 * rejection, which was this method's first version) matters: the two are not ordered relative
	 * to each other (the violation event is a separately browser-task-queued report, not
	 * necessarily dispatched before the fetch's own promise settles) - checking from a
	 * `client.session.catch()` handler could run before this event fired at all, silently missing
	 * every violation. Confirmed live 2026-08-24: cspBlockedOrigins DID end up containing the
	 * blocked origin, but the promise-based check that used to consult it had already run and
	 * found it empty, so no reload was ever triggered.
	 *
	 * A stale CSP fixes itself with a single full window reload (the very next page load
	 * regenerates the header from current account data) - so that is exactly what this does, at
	 * most ONCE per browser tab (guarded via sessionStorage, survives the reload) to avoid ever
	 * reload-looping over an account that is genuinely unreachable for some OTHER reason, and
	 * only for a blocked host that matches one of THIS user's own mail accounts (never for some
	 * unrelated connect-src violation, eg. from a browser extension sharing the page). Matching
	 * on HOSTNAME alone, not the full origin: the browser's WebSocket push upgrade
	 * (JamWebSocketClient) connects to the same host via `wss://`/`ws://`, a different scheme
	 * than the account's own `https://`/`http://` sessionUrl, so a scheme-inclusive origin
	 * comparison would miss that violation (found live 2026-08-24, alongside adding the matching
	 * ws(s):// connect-src entries in mail_hooks::csp_connect_src()).
	 */
	private onCspViolation(e : SecurityPolicyViolationEvent) : void
	{
		if (e.violatedDirective?.split(' ')[0] !== 'connect-src' || !e.blockedURI) return;
		let host : string;
		try { host = new URL(e.blockedURI).hostname; } catch (_e) { return; }
		const isOwnAccount = Object.values(this.tokens).some((token) =>
		{
			try { return new URL(token.sessionUrl).hostname === host; } catch (_e) { return false; }
		});
		if (!isOwnAccount || sessionStorage.getItem(MailJmap.CSP_RELOAD_KEY)) return;
		sessionStorage.setItem(MailJmap.CSP_RELOAD_KEY, '1');
		window.location.reload();
	}

	/**
	 * Open the account-edit wizard popup to diagnose why a connection just failed - client-side
	 * counterpart of the classic mail_ui::callWizard() (mail/inc/class.mail_ui.inc.php), for the
	 * JMAP-only folder/row-fetch path, which never round-trips through PHP's mail_ui::index() on
	 * a failure the way the classic path does.
	 *
	 * Only ever called for a genuine "couldn't even talk to the server" failure (see
	 * JmapUserError's own docblock for that distinction) - a real JMAP/business error already
	 * has its own specific, actionable message and doesn't need this.
	 *
	 * Debounced exactly like callWizard() (5min per account, surviving a page reload within the
	 * same tab via sessionStorage instead of the PHP session) - and opened under a fixed
	 * per-account window name, so a whole burst of failures for the same account (eg. every
	 * failing row-fetch retry) can never spawn more than one popup: a second egw.open_link() call
	 * with the same name just refocuses the existing window rather than opening a new one. Shared
	 * across every $type for a given account - an SMTP-send failure and an incoming-fetch failure
	 * for the same account within the same 5min window only ever pop one wizard, not two.
	 *
	 * @param profileID
	 * @param type which connection actually failed (see admin_mail::checkCertDiagnosis()'s own
	 *  docblock) - 'imap'/'jmap' are functionally identical server-side (both read the account's
	 *  acc_imap_ fields), kept distinct purely so the wizard's diagnosis message can say which
	 *  kind of connection this was, instead of a generic "incoming" label; 'smtp' and 'sieve' read
	 *  their own separate acc_smtp_ / acc_sieve_ fields entirely. Defaults to 'imap' for the one
	 *  caller (ensureToken()) that fails before any token - and so any isLocal - is ever known.
	 * @param originalError the error that actually made THIS call site give up, if any (most
	 *  callers have one; the ensureToken() "no token at all" case doesn't). A fresh, on-demand
	 *  diagnosis (admin_mail::checkCertDiagnosis()) runs its own separate, short-timeout probe
	 *  when the wizard opens - it can genuinely find nothing wrong right now even though THIS
	 *  request just failed (eg. a transient slow response, or a problem the diagnosis' own probe
	 *  doesn't reproduce), and used to then show nothing at all - passed through as the
	 *  'checkCertError' URL param, ridden along for admin_mail::edit() to fall back to when its
	 *  own diagnosis comes back clean, rather than leaving the user with no explanation at all.
	 *
	 * Never opens the wizard on the first failure: an internet connection that drops for a few
	 * seconds (or a mail server briefly not answering) used to pop it up for nothing,
	 * as the very next request worked again.
	 * Instead, the failure has to survive CHECK_CERT_CONFIRM_DELAY_MS and a fresh recheck
	 * (see confirmCheckCert()) - any further failures for the same account meanwhile are absorbed.
	 * While the browser itself reports being offline, the wizard never opens at all:
	 * no network is never something the account settings could fix.
	 */
	private popupCheckCert(profileID: string, type: 'imap' | 'jmap' | 'smtp' | 'sieve' = 'imap',
		originalError?: unknown): void
	{
		if (navigator.onLine === false)
		{
			return;
		}
		const pending = this.checkCertPending[profileID];
		if (pending)
		{
			// keep the most recent real error for the wizard's fallback message
			if (originalError) pending.originalError = originalError;
			return;
		}
		// wizard was already opened recently - no point rechecking just to then not open it
		if (this.checkCertPopupDebounced(profileID))
		{
			return;
		}
		this.checkCertPending[profileID] = {
			type,
			originalError,
			timer: window.setTimeout(() => this.confirmCheckCert(profileID), MailJmap.CHECK_CERT_CONFIRM_DELAY_MS),
		};
	}

	/** popupCheckCert()'s 5min-per-account debounce, see CHECK_CERT_POPUP_KEY_PREFIX */
	private checkCertPopupDebounced(profileID: string): boolean
	{
		const last = Number(sessionStorage.getItem(MailJmap.CHECK_CERT_POPUP_KEY_PREFIX + profileID) || 0);
		return Date.now() - last < MailJmap.CHECK_CERT_POPUP_DEBOUNCE_MS;
	}

	/**
	 * Second half of popupCheckCert()'s confirmation gate:
	 * recheck the account once, and only open the wizard if it still can't be reached.
	 *
	 * A recheck that succeeds, or gets any real answer from the server (a JMAP-level error
	 * means it IS reachable), counts as recovered - the message list is reloaded then,
	 * as it was left empty with an error by the failed request.
	 */
	private async confirmCheckCert(profileID: string): Promise<void>
	{
		const pending = this.checkCertPending[profileID];
		if (!pending || !this.app) return;

		// browser went offline meanwhile - not an account problem, see popupCheckCert()
		if (navigator.onLine === false)
		{
			delete this.checkCertPending[profileID];
			return;
		}
		let failure: unknown = null;
		try
		{
			await this.probeConnection(profileID);
		}
		catch (e)
		{
			failure = e;
		}
		// only cleared after the probe: its own ensureToken() can call popupCheckCert() again,
		// which must be absorbed instead of scheduling another recheck
		delete this.checkCertPending[profileID];
		if (!this.app) return;	// destroyed meanwhile

		if (failure === null || (!(failure instanceof JmapUserError) && describeJmapError(failure)))
		{
			console.info(`MailJmap: account ${profileID} is reachable again, not opening the account wizard`);
			this.onConnectionRecovered(profileID);
			return;
		}
		console.error(`MailJmap: account ${profileID} still not reachable, opening the account wizard`, failure);
		this.openCheckCertWizard(profileID, pending.type, pending.originalError ?? failure);
	}

	/**
	 * confirmCheckCert()'s recheck: the same path every real request takes -
	 * a token (re-bootstrapped, if the last bootstrap failed) and one cheap real JMAP request,
	 * so the EGroupware server's connection to the mail server is checked as well as the
	 * browser's own one to the JMAP endpoint.
	 *
	 * @throws Error if the account is (still) not reachable
	 */
	private async probeConnection(profileID: string): Promise<void>
	{
		// a failed bootstrap locks the account out for INELIGIBLE_RECHECK_INTERVAL -
		// lift it, as that's exactly what is rechecked here
		delete this.ineligibleUntil[profileID];
		const token = await this.ensureToken(profileID);
		const client = this.clients[profileID];
		if (!token || !client)
		{
			throw new Error('JMAP bootstrap failed');
		}
		await client.requestMany((t) => ({
			ids: t.Mailbox.query({accountId: token.accountId, filter: {}}),
		}), {retryIdempotentOnClose: true});
	}

	/** Reload the message list, if it shows the recovered account - see confirmCheckCert() */
	private onConnectionRecovered(profileID: string): void
	{
		const activeProfileID = (this.egw.preference('ActiveProfileID', 'mail') || '').toString().split('::')[0];
		if (activeProfileID !== profileID) return;
		try
		{
			this.app.refreshMessageGrid?.();
		}
		catch (e)
		{
			console.warn('MailJmap.onConnectionRecovered(): refreshing the message list failed', e);
		}
	}

	/**
	 * The browser's own 'online' event - a strong, but only PARTIAL signal that connectivity may
	 * have changed: it reflects the local network interface, never whether the actual JMAP
	 * endpoint is reachable (RECONNECT_DELAYS_MS' own docblock in jmap-jam-websocket.ts - ticket
	 * #127461's own trigger, a DNS server that never answered, would never have fired this event
	 * at all, the interface stayed up throughout). So this is purely a latency optimization on top
	 * of that file's own never-gives-up backoff, not a replacement for it.
	 *
	 * Transport-agnostic on purpose: an account with no WebSocket capability at all benefits just
	 * as much as one that still has it but already exhausted its own reconnect backoff - neither
	 * case needs anything socket-specific here, just a reason to actually try something again
	 * instead of waiting for the next user-triggered request to happen to retry on its own.
	 */
	private onOnline() : void
	{
		Object.keys(this.tokens).forEach((profileID) =>
		{
			// lifts the same lockout probeConnection() below already lifts before its own recheck -
			// an account marked ineligible while offline deserves a fresh look now
			delete this.ineligibleUntil[profileID];
			// resets any exhausted WebSocket backoff and retries immediately - a no-op while already
			// connected, mid-reconnect, or for a client with no WebSocket capability at all (see
			// retryNow()'s own docblock); a client whose session itself already failed needs
			// ensureToken() to rebuild it with a fresh session fetch instead, which the probe below
			// triggers for the one profile actually on screen right now
			this.clients[profileID]?.retryNow();
		});

		// Only the folder actually on screen gets a proactive probe+rebuild (same "just the active
		// profile" gate onConnectionRecovered() above already uses) - an inactive account's own
		// broken client is rebuilt lazily the next time the user actually switches to it, same as
		// before this change, rather than firing a bootstrap/session round trip for every JMAP
		// account the instant a laptop wakes up or Wi-Fi reconnects.
		const activeProfileID = (this.egw.preference('ActiveProfileID', 'mail') || '').toString().split('::')[0];
		if (!activeProfileID || !this.tokens[activeProfileID]) return;
		this.probeConnection(activeProfileID)
			.then(() => this.onConnectionRecovered(activeProfileID))
			.catch(() =>
			{
				// still broken - stay silent here. The normal popupCheckCert()/confirmCheckCert()
				// path (driven by the next real failing request) decides if/when the wizard should
				// open, same as if this 'online' event had never fired at all; 'online' lying (eg. a
				// captive portal) is not itself reason enough to tell the user anything.
			});
	}

	/** Actually open the account wizard - only ever via popupCheckCert()'s confirmation gate */
	private openCheckCertWizard(profileID: string, type: 'imap' | 'jmap' | 'smtp' | 'sieve',
		originalError?: unknown): void
	{
		if (this.checkCertPopupDebounced(profileID))
		{
			return;
		}
		sessionStorage.setItem(MailJmap.CHECK_CERT_POPUP_KEY_PREFIX + profileID, String(Date.now()));
		const params : Record<string, string> = {
			menuaction: 'mail.mail_wizard.edit',
			acc_id: profileID,
			checkCert: type,
		};
		const errorText = MailJmap.describeOriginalError(originalError);
		if (errorText)
		{
			// bounded: rides in a URL query string, and is only ever a FALLBACK shown when the
			// fresh diagnosis itself found nothing currently wrong - not a place for a full stack
			// trace
			params.checkCertError = errorText.slice(0, 500);
		}
		const url = this.egw.link('/index.php', params);
		this.egw.open_link(url, 'editMailAccount' + profileID, '600x480', undefined, true);
	}

	/** Best-effort, human-readable text for an arbitrary caught error - see popupCheckCert()'s own originalError param. */
	private static describeOriginalError(e : unknown) : string
	{
		if (!e) return '';
		if (e instanceof Error) return e.message || String(e);
		if (typeof e === 'string') return e;
		try
		{
			return JSON.stringify(e);
		}
		catch (_ignore)
		{
			return String(e);
		}
	}

	/** imap/jmap type for popupCheckCert() from the last known token for $profileID - see its own @param type docblock. Falls back to 'imap' if no token was ever obtained yet. */
	private checkCertTypeFor(profileID : string) : 'imap' | 'jmap'
	{
		return this.tokens[profileID]?.isLocal === false ? 'jmap' : 'imap';
	}

	destroy()
	{
		Object.values(this.refreshTimers).forEach(timer => window.clearTimeout(timer));
		this.refreshTimers = {};
		Object.values(this.checkCertPending).forEach(pending => window.clearTimeout(pending.timer));
		this.checkCertPending = {};
		// Same reasoning as the token-refresh path's own close() a bit further down this file
		// (search "close the outgoing client's WebSocket"): a real window/popup closing gets its
		// sockets torn down by the browser on navigation anyway, but MailApp can also destroy()
		// and rebuild this instance without a real navigation (a client-side template reload of
		// mail.index, see app.ts's own et2_ready() comment on that) - left open, the old client
		// has nothing more to do once this instance is discarded.
		Object.values(this.clients).forEach(client => client?.close());
		this.clients = {};
		this.app = null;
	}

	/**
	 * Non-personal (shared) accounts from this profile's own JMAP Session, as [accountId,
	 * displayName] pairs - the single source of truth for both the "user/<name>/..." tree path
	 * segment (getSharedAccountPlaceholders()) and its reverse lookup (resolveSharedAccountId()),
	 * so the two can never drift apart.
	 *
	 * displayName strips the domain, including the '@' (ralf, 2026-10-29: every shared account here
	 * is already on the same mail server/domain in practice, so the full address is just noise in
	 * the tree) - UNLESS two different accountIds would then collide on the same local part, in
	 * which case BOTH keep their full address instead, to avoid an ambiguous duplicate node (and an
	 * unresolvable reverse lookup - resolveSharedAccountId() couldn't tell the two apart either).
	 *
	 * A "noreply-" local part is suppressed entirely, not just relabeled (ralf, 2026-10-29: these
	 * groups have no real mailbox a user would ever want to browse into - they exist purely to set
	 * ACL via). This is also WHY injectSharedAccountsRoot() must check this method's own result
	 * (not the Session's raw accounts map directly) for "does this account have anything shared
	 * worth a 'user' root at all" - an account shared with nothing but noreply-* groups must show
	 * no root, same "no empty/dead root" rule as having nothing shared at all.
	 */
	private async sharedAccountEntries(profileID : string) : Promise<[string, string][]>
	{
		const client = this.clients[profileID];
		const session : any = await client.session;
		const shared = Object.entries<any>(session?.accounts || {}).filter(([, a]) => !a.isPersonal);
		const stripped = shared.map(([id, a]) : [string, string, string] =>
		{
			const full = a.name || id;
			const at = full.indexOf('@');
			return [id, at > 0 ? full.slice(0, at) : full, full];
		}).filter(([, short]) => !short.toLowerCase().startsWith('noreply-'));
		const counts: Record<string, number> = {};
		stripped.forEach(([, short]) => { counts[short] = (counts[short] || 0) + 1; });
		return stripped.map(([id, short, full]) : [string, string] => [id, counts[short] > 1 ? full : short]);
	}

	/**
	 * Resolve a shared-account placeholder's display name (folderTree.ts's "user/<name>/..." path
	 * segment, see getSharedAccountPlaceholders()) back to its real JMAP accountId, via the same
	 * sharedAccountEntries() both are built from. Returns null if the name no longer matches any
	 * non-personal account (eg. the share was revoked since the tree was last loaded) - callers
	 * turn that into a clean "folder not found" JmapUserError, never a crash.
	 */
	private async resolveSharedAccountId(profileID : string, ownerName : string) : Promise<string | null>
	{
		const entries = await this.sharedAccountEntries(profileID);
		return entries.find(([, name]) => name === ownerName)?.[0] ?? null;
	}

	/**
	 * doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's own preference: which of this profile's
	 * shared accounts (sharedAccountEntries()) the user has chosen to show as their own top-level
	 * tree root instead of nested under the "user" namespace root - a plain array of strings, each
	 * either the literal "all" (every current share, without listing them individually) or a tuple
	 * "<profileID>::user/<ownerName>" - deliberately the EXACT same string a pinned entry's own tree
	 * node `value` ends up being (see getPinnedSharedAccountMailboxes()), so the preference and the
	 * tree never need two different ways to name the same mailbox. Same Object.values() normalization
	 * allowedExternalDomains() already uses for a plain string-array mail preference.
	 */
	private pinnedSharedMailboxTuples() : string[]
	{
		return Object.values(this.egw.preference('pinnedSharedMailboxes', 'mail') || {});
	}

	private isPinnedSharedAccount(profileID : string, ownerName : string) : boolean
	{
		const pinned = this.pinnedSharedMailboxTuples();
		return pinned.includes('all') || pinned.includes(profileID + '::user/' + ownerName);
	}

	/**
	 * Resolve a "folder/path" (EGroupware convention, as used throughout this file) to the REAL
	 * owning JMAP accountId, a cache-disambiguating profileID, and the real path within that
	 * account - transparently handling the shared-account "user/<name>/..." synthetic prefix
	 * (see getSharedAccountPlaceholders()) the same way getRows() already does, so this isn't
	 * duplicated per caller. The WebSocket client itself never changes (this.clients[profileID] -
	 * JMAP multiplexes several accountIds over one session, see RFC 8620 §2), only the accountId
	 * passed into each JMAP method call does.
	 *
	 * @throws JmapUserError if path starts with "user/<name>" and <name> no longer matches any
	 *  currently-shared account (eg. the share was revoked since the tree was last loaded)
	 */
	private async resolveMailboxOwner(token : JmapToken, profileID : string, path : string) :
		Promise<{accountId : string, cacheProfileID : string, folder : string}>
	{
		if (!token.isLocal && (path === 'user' || path.startsWith('user/')))
		{
			const [, ownerName, ...rest] = path.split('/');
			const resolved = ownerName ? await this.resolveSharedAccountId(profileID, ownerName) : null;
			if (!resolved)
			{
				throw new JmapUserError(this.egw.lang("Folder '%1' not found", path));
			}
			return {
				accountId: resolved,
				cacheProfileID: profileID + '\u0000' + resolved,
				folder: rest.length ? rest.join('/') : 'INBOX',
			};
		}
		return {accountId: token.accountId, cacheProfileID: profileID, folder: path};
	}

	/**
	 * Fetch mail-list rows directly from the JMAP server (or the local IMAP shim)
	 *
	 * Never throws for "this account isn't reachable right now" - returns null in that case,
	 * so fetchRows() can surface it as a fetch failure instead of an unhandled rejection.
	 *
	 * Reading a shared account's own folder (doc/ai/projects/mail-jmap-shared-mailboxes.md's
	 * "browsing into a shared account" follow-up) resolves the real accountId from `folder`'s own
	 * "user/<name>/..." prefix and uses it for every per-message JMAP call below instead of this
	 * account's own token.accountId - see `effectiveAccountId` right below. Still NOT a general
	 * cross-account message-ACTION path (reply/delete/move/mark-read/...) - those separately
	 * worked methods (fetchBody() etc.) still assume this account's own accountId; only listing is
	 * covered so far.
	 *
	 * @return null if this account has no usable JMAP access-token (server unreachable, MFA, ...)
	 */
	async getRows(query : JmapGetRowsQuery) : Promise<{ rows : any[], total : number } | null>
	{
		const [profileID, folder] = (query.selectedFolder || '').split('::', 2);
		if (!profileID || !folder)
		{
			throw new Error("MailJmap.getRows(): query.selectedFolder must be 'profileID::folder/path'");
		}

		const token = await this.ensureToken(profileID);
		if (!token)
		{
			return null;
		}
		// doc/ai/projects/mail-threaded-view.md, Phase 1 UI toggle - cheap (cached boolean, no
		// extra round trip), self-corrects on every fetch so switching to/from a
		// (Phase 2+, not yet real) non-supporting profile always resolves to the right state
		this.app.updateThreadingToggle?.(!!token.supportsThreading);
		// A (re)load of the list is a good moment to check the unread counters too, in parallel:
		// covers switching folders, a manual refresh and the autorefresh. Not for further pages
		// fetched while scrolling.
		if (!query.start)
		{
			this.requestCounterSync(profileID, Date.now());
		}
		const client = this.clients[profileID];

		// shared-account folder ("user/<name>/...", see getSharedAccountPlaceholders()) - resolve
		// the REAL owning accountId and strip the synthetic prefix down to the real path within
		// that account, same decoding direction as MailJmap.getSharedAccountMailboxChildren()'s own
		// encoding, just operating on a path string here instead of an opaque tree-node id.
		// cacheProfileID disambiguates mailboxId()/mailboxRole()'s own profileID-keyed caches below
		// from this account's own (unrelated) entries for the same literal folder name (eg. both
		// accounts having their own "INBOX") - never used for anything other than cache-keying, so
		// it's safe to be a synthetic string with no real meaning outside this function.
		const {accountId: effectiveAccountId, cacheProfileID, folder: realFolder} =
			await this.resolveMailboxOwner(token, profileID, folder);
		const mailboxId = await this.mailboxId(client, effectiveAccountId, cacheProfileID, realFolder);

		const start = query.start || 0;
		const limit = query.num_rows || 50;
		// matches mail_ui::get_rows()'s "fetchPreview" behaviour: the (comparatively expensive)
		// message-body preview snippet is only fetched when the "Sneak preview in list" toggle
		// (filter2 / mail.ShowDetails preference) is on
		const fetchPreview = !!query.filter2;

		// "All folders" search (doc/ai/projects/mail-cross-folder-search.md) - real-JMAP
		// (Stalwart) only; Ui::$searchTypes only ever offers this cat_id value for such an
		// account, but double-checked here too (defense in depth - eg. a stale cached dropdown
		// after switching to a different, non-Stalwart account without a full page reload).
		// Never issues a query at all without a real search string - ralf: "if no search-pattern
		// is given, [do]n't try[] to query all mails" - an empty account-wide filter would mean
		// "every message in the account" (RFC 8620 empty-filter semantics), never what's wanted.
		const searchAllFolders = (query.cat_id || '').toLowerCase() === 'all';
		if (searchAllFolders && (token.isLocal || !(query.search || '').trim()))
		{
			return {rows: [], total: 0};
		}

		// doc/ai/projects/mail-threaded-view.md, Phase 1 - only reachable once
		// ProfileHandler::THREADING_ENABLED is flipped true (nothing sets query.threaded yet, and
		// token.supportsThreading is false for every account until then either way), so this is
		// dead code in production for now, not a behaviour change.
		if (query.threaded && token.supportsThreading)
		{
			return this.getThreadedRows(client, token, profileID, mailboxId, query, start, limit, fetchPreview);
		}

		// "All folders" search is always scoped to THIS account (token.accountId), regardless of
		// whether the currently selected tree folder happens to be inside a shared account's own
		// branch - "search everywhere" means everywhere in MY mailbox, never someone else's,
		// independent of effectiveAccountId above (buildFilter() already omits inMailbox for it,
		// so mailboxId/realFolder are irrelevant to this branch either way).
		const queryAccountId = searchAllFolders ? token.accountId : effectiveAccountId;
		const [[{ids, emails}], role] = await Promise.all([
			client.requestMany((t) =>
			{
				const ids = t.Email.query({
					accountId: queryAccountId,
					filter: this.buildFilter(query, mailboxId),
					sort: this.buildSort(query),
					position: start,
					limit,
					calculateTotal: true,
				});
				const properties = [
					'id', 'keywords', 'size', 'receivedAt', 'sentAt', 'subject',
					'from', 'to', 'cc', 'bcc', 'hasAttachment', MailJmap.MDN_HEADER_PROPERTY, MailJmap.PRIORITY_HEADER_PROPERTY,
				MailJmap.CONTENT_TYPE_HEADER_PROPERTY,
				];
				if (fetchPreview)
				{
					properties.push('preview');
				}
				if (searchAllFolders)
				{
					// each row needs its OWN mailbox, not the (irrelevant here) selected-tree-
					// folder mailboxId - see the row-building block below
					properties.push('mailboxIds');
				}
				const emails = t.Email.get({
					accountId: queryAccountId,
					ids: ids.$ref('/ids'),
					properties,
				});
				return {ids, emails};
			}, {
				// Email/query+Email/get are both read-only - safe to retry once over plain HTTP if
				// the WebSocket closes before answering (see RetryableRequestOptions' own docblock,
				// jmap-jam-websocket.ts) - found live 2026-10-02 (ralf) against this exact call: a
				// large-mailbox listing taking 20-28s can race the heartbeat into force-closing an
				// otherwise-healthy connection.
				retryIdempotentOnClose: true,
			}),
			// a single mailboxRole() lookup makes no sense across multiple real mailboxes -
			// resolved per-row instead, below, once the actual result set is known
			searchAllFolders ? Promise.resolve(null) : this.mailboxRole(client, effectiveAccountId, cacheProfileID, mailboxId),
		]);
		const emailList = emails.list || [];
		await this.resolveSmimeSignedAttachments(client, token.isLocal, queryAccountId, mailboxId, emailList);

		let rows : any[];
		if (searchAllFolders)
		{
			// resolve role+display name once per DISTINCT mailbox actually present in this page
			// of results (typically a handful), not once per email - mailboxRoleAndName() is
			// itself cached, so a folder repeated across pages/searches costs nothing further
			const distinctMailboxIds : string[] = [...new Set<string>(emailList
				.map((email : any) => Object.keys(email.mailboxIds || {})[0])
				.filter((id : string | undefined) : id is string => !!id))];
			const infoByMailboxId : Record<string, {role : string | null, name : string}> = {};
			await Promise.all(distinctMailboxIds.map(async (mid : string) =>
			{
				infoByMailboxId[mid] = await this.mailboxRoleAndName(client, queryAccountId, profileID, mid);
			}));
			rows = emailList.map((email : any) =>
			{
				const rowMailboxId = Object.keys(email.mailboxIds || {})[0] || mailboxId;
				const info = infoByMailboxId[rowMailboxId];
				const showRecipientRow = MailJmap.RECIPIENT_SHOWN_ROLES.includes(info?.role as string);
				return this.email2row(email, profileID, rowMailboxId, showRecipientRow, info?.name);
			});
		}
		else
		{
			// re-encode with the same scheme getSharedAccountMailboxChildren() uses, so row_id
			// (email2row()'s own account_id::profileID::mailboxId::emailId) at least fails safely
			// (a clean "not found" from the server) rather than risking a same-looking-id collision
			// against this account's own mailboxes, wherever a downstream method not yet updated
			// for a foreign accountId (fetchBody() etc. - see this method's own docblock) parses it
			// back assuming token.accountId
			const encodedMailboxId = effectiveAccountId !== token.accountId
				? MailJmap.SHARED_ACCOUNTS_ROOT_ID + effectiveAccountId + MailJmap.SHARED_ACCOUNT_SEP + mailboxId
				: mailboxId;
			const showRecipient = MailJmap.RECIPIENT_SHOWN_ROLES.includes(role as string);
			rows = emailList.map((email : any) => this.email2row(email, profileID, encodedMailboxId, showRecipient));
		}

		return {
			rows,
			total: ids.total ?? emailList.length,
		};
	}

	/**
	 * isSmimeWrapperOnly() needs each suspect email's real per-part `attachments` to tell "just the
	 * S/MIME signature wrapper" apart from "signed content that ALSO has genuine attachments"
	 * (found live 2026-09-04, ralf: "S/Mime signed message with 2 attachments does NOT show the
	 * attachments in the Sent Folder" - db1eb1522f's own Content-Type-header-only check couldn't
	 * tell the two apart, so it always hid the icon for any multipart/signed message).
	 *
	 * `attachments` costs an extra per-message IMAP round trip on the shim (Imap.php's emailGet()
	 * groups it with the other bodyStructure-derived properties) - exactly the per-row cost this
	 * project avoids elsewhere for the ORDINARY row list - so this is a SECOND, small Email/get
	 * limited to the few ids that actually need it (hasAttachment AND multipart/signed - zero on an
	 * ordinary page), never a blanket per-row fetch. Mutates the matching entries in `emails` in
	 * place with their real `attachments` array.
	 */
	private async resolveSmimeSignedAttachments(client : JamClient, isLocal : boolean, accountId : string, mailboxId : string,
		emails : any[]) : Promise<void>
	{
		const suspects = emails.filter((email : any) =>
			email.hasAttachment && MailJmap.isSignedContentType(email[MailJmap.CONTENT_TYPE_HEADER_PROPERTY]));
		if (!suspects.length)
		{
			return;
		}
		const args : any = {
			accountId,
			ids: suspects.map((email : any) => email.id),
			properties: ['attachments'],
		};
		if (isLocal)
		{
			args.mailboxId = mailboxId;
		}
		const result = isLocal ?
			await this.emailGetViaCacheableGet(client, args) :
			(await client.requestMany((t) => ({emails: t.Email.get(args) as any})))[0].emails;
		const attachmentsById = new Map((result.list || []).map((email : any) => [email.id, email.attachments]));
		suspects.forEach((email : any) => { email.attachments = attachmentsById.get(email.id); });
	}

	/**
	 * Top-level row list for a "group by thread" fetch (doc/ai/projects/mail-threaded-view.md,
	 * Phase 1) - collapses the folder's messages into one representative Email per JMAP thread
	 * (RFC 8621 Email/query's collapseThreads), then fetches every thread's member ids
	 * (Thread/get) plus their keywords (Email/get) in one further chained JMAP request, purely to
	 * compute the closed-row aggregate (see aggregateThreadKeywords()) - a single-message thread
	 * skips all of that and renders via the ordinary email2row(), so the common case (most threads
	 * in most inboxes) costs nothing extra over the flat list.
	 *
	 * Expanding a resulting thread-parent row is a separate fetch, handled by fetchRows()'s
	 * `_queriedRange.parent_id` branch (getThreadMemberRows()) - RFC 8621 threads are flat, so
	 * there is never a second level to expand.
	 */
	// TODO (Phase 2, dead code in production for now - token.supportsThreading is false everywhere):
	// this and emails2threadRow() below don't resolve/pass email2row()'s showRecipient param, so a
	// threaded Sent/Drafts/Templates view would show the sender instead of the recipient once
	// threading actually ships - see getRows()'s own mailboxRole() call for the pattern to reuse.
	private async getThreadedRows(client : JamClient, token : JmapToken, profileID : string, mailboxId : string,
		query : JmapGetRowsQuery, start : number, limit : number, fetchPreview : boolean) : Promise<{ rows : any[], total : number }>
	{
		const properties = [
			'id', 'threadId', 'keywords', 'size', 'receivedAt', 'sentAt', 'subject',
			'from', 'to', 'cc', 'bcc', 'hasAttachment', MailJmap.MDN_HEADER_PROPERTY, MailJmap.PRIORITY_HEADER_PROPERTY,
			MailJmap.CONTENT_TYPE_HEADER_PROPERTY,
		];
		if (fetchPreview)
		{
			properties.push('preview');
		}
		const [{ids, emails}] = await client.requestMany((t) =>
		{
			const ids = t.Email.query({
				accountId: token.accountId,
				filter: this.buildFilter(query, mailboxId),
				sort: this.buildSort(query),
				position: start,
				limit,
				calculateTotal: true,
				collapseThreads: true,
			});
			const emails = t.Email.get({
				accountId: token.accountId,
				ids: ids.$ref('/ids'),
				properties,
			});
			return {ids, emails};
		});

		const representatives = emails.list || [];
		const total = ids.total ?? representatives.length;
		const threadIds = Array.from(new Set(representatives.map((e : any) => e.threadId).filter(Boolean)));
		if (!threadIds.length)
		{
			return {rows: representatives.map((e : any) => this.email2row(e, profileID, mailboxId)), total};
		}

		// Thread/get -> Email/get(keywords only) for every thread on this page, chained in one
		// request via the '/list/*/emailIds' wildcard result-reference (live-verified against
		// Stalwart, see doc/ai/projects/mail-threaded-view.md) - cheap, since only 'keywords' is
		// requested for members other than the representative already fetched above.
		//
		// Both invocations MUST be properties of the returned object, not just 'members' - jmap-jam
		// only actually sends an invocation as part of the outgoing batch if it's a property of the
		// callback's return value, even though 'threads' is only ever used here via .$ref(), never
		// read directly. Omitting it silently drops Thread/get from the request entirely, leaving
		// Email/get's '#ids' pointing at a call that was never sent - live-reproduced while testing
		// the UI toggle: requestMany() hung indefinitely rather than erroring (see
		// doc/ai/projects/mail-threaded-view.md's "Live Stalwart verification" section for the
		// unrelated, already-documented sibling instance of this exact jmap-jam contract).
		const [{threads, members}] = await client.requestMany((t) =>
		{
			const threadArgs : any = {accountId: token.accountId, ids: threadIds};
			if (token.isLocal)
			{
				// JmapShim's ids are plain per-mailbox IMAP UIDs, not globally-unique real-JMAP
				// ids - Thread/get needs this local-only extension to know which mailbox to
				// search (see JmapShim::threadGet()); real JMAP (Stalwart) never receives it
				threadArgs.mailboxId = mailboxId;
			}
			const threads = t.Thread.get(threadArgs);
			const members = t.Email.get({
				accountId: token.accountId,
				ids: threads.$ref('/list/*/emailIds'),
				properties: ['id', 'threadId', 'keywords'],
			});
			return {threads, members};
		});

		const membersByThread = new Map<string, { id : string, keywords? : Record<string, boolean> }[]>();
		(members.list || []).forEach((m : any) =>
		{
			if (!membersByThread.has(m.threadId))
			{
				membersByThread.set(m.threadId, []);
			}
			membersByThread.get(m.threadId)!.push(m);
		});

		const rows = representatives.map((email : any) =>
		{
			const threadMembers = membersByThread.get(email.threadId);
			return !threadMembers || threadMembers.length <= 1
				? this.email2row(email, profileID, mailboxId)
				: this.emails2threadRow(email, threadMembers, email.threadId, profileID, mailboxId);
		});

		return {rows, total};
	}

	/**
	 * Child rows for one expanded thread-parent row (doc/ai/projects/mail-threaded-view.md, Phase
	 * 1) - called from fetchRows()'s `_queriedRange.parent_id` branch. Every member renders via
	 * the ordinary email2row(), so an expanded thread's messages look and behave exactly like
	 * normal list rows.
	 *
	 * Order is Thread/get's own (RFC 8621: "ordered by date", ascending, oldest first) - matches
	 * how most mail clients lay out an open conversation top-to-bottom; not tied to whatever sort
	 * order the (hidden, per `.noVisibleHeader` on the sub-grid) parent list is using.
	 */
	private async getThreadMemberRows(threadId : string, selectedFolder : string, fetchPreview : boolean) :
		Promise<{ rows : any[], total : number } | null>
	{
		const [profileID, folder] = selectedFolder.split('::', 2);
		const token = await this.ensureToken(profileID);
		if (!token || !token.supportsThreading)
		{
			// a thread-parent row can't exist without supportsThreading, so this is only reachable
			// if the account/token changed mid-session - answer empty, not an error
			return {rows: [], total: 0};
		}
		const client = this.clients[profileID];
		const owner = await this.resolveMailboxOwner(token, profileID, folder);
		const mailboxId = await this.mailboxId(client, owner.accountId, owner.cacheProfileID, owner.folder);
		const properties = [
			'id', 'keywords', 'size', 'receivedAt', 'sentAt', 'subject',
			'from', 'to', 'cc', 'bcc', 'hasAttachment', MailJmap.MDN_HEADER_PROPERTY, MailJmap.PRIORITY_HEADER_PROPERTY,
			MailJmap.CONTENT_TYPE_HEADER_PROPERTY,
		];
		if (fetchPreview)
		{
			properties.push('preview');
		}
		// both invocations must be properties of the returned object - see getThreadedRows()'s
		// identical comment on the same jmap-jam requestMany() contract
		const [{thread, emails}] = await client.requestMany((t) =>
		{
			const threadArgs : any = {accountId: token.accountId, ids: [threadId]};
			if (token.isLocal)
			{
				// see getThreadedRows()'s identical comment
				threadArgs.mailboxId = mailboxId;
			}
			const thread = t.Thread.get(threadArgs);
			const emails = t.Email.get({
				accountId: token.accountId,
				ids: thread.$ref('/list/*/emailIds'),
				properties,
			});
			return {thread, emails};
		});

		const rows = (emails.list || []).map((email : any) => this.email2row(email, profileID, mailboxId));
		return {rows, total: rows.length};
	}

	/**
	 * Expand any thread-parent row ids (emails2threadRow()) in a bulk-action selection into their
	 * real member message row ids - every other id passes through unchanged, and the whole call is
	 * a same-tick no-op (no network) when nothing in the selection is a thread row, i.e. always
	 * today, while ProfileHandler::THREADING_ENABLED is false.
	 *
	 * Called by app.ts just before turning a selection into JMAP message references
	 * (messageReference()), so move/delete/flag/etc. always operate on real messages, never a
	 * synthetic "thread:<id>" uid a JMAP server would reject. Ralf's decision (doc/ai/projects/
	 * mail-threaded-view.md, "Bulk actions on collapsed thread rows"): a bulk action on a thread
	 * row applies to every one of its member messages, same as if they'd all been selected
	 * individually - this is the one place that expansion actually happens; app.ts's own
	 * confirmation-count logic (expandedSelectionCount()) mirrors the *counting* half of the same
	 * decision without needing this round trip, since thread_count is already cached on the row.
	 */
	async expandThreadRowIds(ids : string[]) : Promise<string[]>
	{
		const expandable = ids
			.map((id) => ({id, threadId: this.threadIdOf(id)}))
			.filter((entry) : entry is { id : string, threadId : string } => !!entry.threadId);
		if (!expandable.length)
		{
			return ids;
		}
		const expansions = await Promise.all(expandable.map(async({id, threadId}) =>
			({id, memberIds: await this.threadMemberRowIds(id, threadId)})));
		const memberIdsById = new Map(expansions.map(({id, memberIds}) => [id, memberIds]));
		return ids.flatMap((id) => memberIdsById.get(id) ?? [id]);
	}

	/** A row's thread id (emails2threadRow()), or null if it isn't a thread-parent row at all. */
	private threadIdOf(rowId : string) : string | null
	{
		const data = this.egw.dataGetUIDdata(rowId)?.data;
		return data?.is_parent && data?.thread_id ? data.thread_id : null;
	}

	/**
	 * Real member row ids for one thread-parent row - profileID/mailboxId come straight out of the
	 * thread row's own row_id (accountId::profileID::mailboxId::thread:<id>, see
	 * emails2threadRow()), no folder-path lookup needed (unlike getThreadMemberRows(), used for the
	 * sub-grid expand-on-click fetch instead, which only has a folder path to start from).
	 *
	 * Falls back to returning the thread row's own (synthetic) id unchanged on any failure - the
	 * caller's existing messageReference()/handleJmapError() machinery already knows how to surface
	 * or fall back on a row id it can't use, so this doesn't need its own separate error handling.
	 */
	private async threadMemberRowIds(threadRowId : string, threadId : string) : Promise<string[]>
	{
		const parts = threadRowId.split('::');
		const profileID = parts[1];
		const mailboxId = parts[2];
		const token = await this.ensureToken(profileID);
		const client = this.clients[profileID];
		if (!token || !client)
		{
			return [threadRowId];
		}
		try
		{
			// both invocations must be properties of the returned object - see getThreadedRows()'s
			// identical comment on the same jmap-jam requestMany() contract
			const [{thread, emails}] = await client.requestMany((t) =>
			{
				const threadArgs : any = {accountId: token.accountId, ids: [threadId]};
				if (token.isLocal)
				{
					// see getThreadedRows()'s identical comment
					threadArgs.mailboxId = mailboxId;
				}
				const thread = t.Thread.get(threadArgs);
				const emails = t.Email.get({
					accountId: token.accountId,
					ids: thread.$ref('/list/*/emailIds'),
					properties: ['id'],
				});
				return {thread, emails};
			});
			return (emails.list || []).map((email : any) =>
				this.app.egw.user('account_id') + '::' + profileID + '::' + mailboxId + '::' + email.id);
		}
		catch (e)
		{
			console.error('MailJmap.threadMemberRowIds(): failed to expand a thread row, leaving it as-is', e);
			return [threadRowId];
		}
	}

	/**
	 * Get formatted quota-display data for $profileID directly via JMAP, avoiding the classic
	 * IMAP connect+examine round-trip mail_ui::ajax_refreshQuotaDisplay() would otherwise need
	 * (that path was the source of a real production hang/error against a flaky IMAP backend).
	 * Result shape matches what MailApp.setQuotaDisplay() (app.ts) expects, so a caller can
	 * hand it straight through with no PHP round-trip at all when this resolves non-null.
	 *
	 * Briefly cached (see quotaCache): refreshQuotaDisplay() is called on every folder
	 * click, not just an actual account switch.
	 *
	 * @return null only when a genuinely different code path is worth trying: it's a real JMAP
	 *  server (Stalwart, token.isLocal false) that doesn't advertise the Quota extension
	 *  (RFC 9425) - caller falls back to the classic ajax_refreshQuotaDisplay() round-trip (real
	 *  IMAP protocol against the same server) in that case, a genuinely different capability, not
	 *  a broken/unreachable connection. Never null for a local/shim account (token.isLocal true):
	 *  JmapShim implements Quota/get by wrapping the exact same classic IMAP QUOTA lookup
	 *  ajax_refreshQuotaDisplay() would otherwise fall back to, so declining there would only
	 *  repeat an identical lookup for no benefit - answers "not supported" directly instead
	 *  (mirrors the classic path's own "$quota===false" display). Likewise, no usable token at all
	 *  (account unreachable) answers "not reachable" directly rather than resolving null - retrying
	 *  the identical IMAP connection classically would just hit the same failure (see
	 *  folderTreeAutoload()'s docblock in app.ts for why there's no classic fallback for that).
	 */
	async getQuota(profileID : string) : Promise<Record<string, any> | null>
	{
		const cached = this.quotaCache[profileID];
		if (cached && cached.expires > Date.now())
		{
			return cached.data;
		}
		const token = await this.ensureToken(profileID);
		if (!token)
		{
			return this.unavailableQuotaDisplay(profileID, this.egw.lang('Account not reachable'));
		}
		const client = this.clients[profileID];
		const session = await client.session;
		let quota : any = null;
		if (session.capabilities?.[MailJmap.JMAP_QUOTA])
		{
			// jmap-jam's fluent t.Entity.method() builder only knows the handful of entities it
			// ships types for (Email, Mailbox, ...) - Quota (RFC 9425) isn't one of them, so this
			// uses the lower-level request() escape hatch instead, same as Mail\Jmap's own raw
			// jmapCall() array form server-side (api/src/Mail/Jmap.php's getQuota())
			const [{list}] : any = await (client.request as any)(['Quota/get', {
				accountId: token.accountId,
				ids: null,
			}], {using: [MailJmap.JMAP_QUOTA]});
			quota = (list || []).find((q : any) => q.resourceType === 'octets' && (q.scope ?? 'account') === 'account');
		}
		else if (!token.isLocal)
		{
			return null;
		}
		const data = quota
			? this.formatQuotaDisplay(Math.round(quota.used / 1024), Math.round(quota.hardLimit / 1024), profileID)
			: (token.isLocal ? this.unavailableQuotaDisplay(profileID, this.egw.lang('Quota not provided by server')) : null);
		if (data)
		{
			this.quotaCache[profileID] = {data, expires: Date.now() + MailJmap.QUOTA_CACHE_TTL};
		}
		return data;
	}

	/**
	 * Invalidate the cached quota for $profileID (see getQuota()'s quotaCache) - call after an
	 * action that can actually change usage (emptying trash/junk, deleting a whole folder), so
	 * the next refreshQuotaDisplay() call (app.ts) fetches a fresh value instead of serving
	 * the last (up to QUOTA_CACHE_TTL old) cached one.
	 */
	invalidateQuota(profileID : string) : void
	{
		delete this.quotaCache[profileID];
	}

	/**
	 * "Quota not available" display data (hidden via quotaclass, same as mail_ui::
	 * ajax_refreshQuotaDisplay()'s own "$quota===false" branch) - used both for a real JMAP server
	 * not advertising the Quota extension and for an unreachable account, distinguished only by
	 * $message.
	 */
	private unavailableQuotaDisplay(profileID : string, message : string) : Record<string, any>
	{
		return {
			data: {
				quota: message,
				quotainpercent: '0',
				quotaclass: 'mail_DisplayNone',
				profileid: profileID,
				quotafreespace: '',
			},
			quotawarning: false,
		};
	}

	/**
	 * Format usage/limit (both in KB, matching Api\Mail::getQuotaRoot()'s units) into the shape
	 * MailApp.setQuotaDisplay() (app.ts) expects - client-side port of
	 * ProfileHandler::quotaDisplay() + mail_ui::ajax_refreshQuotaDisplay()'s own content-building
	 * (mail/src/Ui/ProfileHandler.php, mail/inc/class.mail_ui.inc.php), so a JMAP-direct quota
	 * fetch never needs the server round-trip just to format the numbers. Unlike the classic
	 * path, "quotawarning" is returned at the top level (not nested under "data") to match what
	 * setQuotaDisplay() actually reads.
	 */
	private formatQuotaDisplay(usageKB : number, limitKB : number, profileID : string) : Record<string, any>
	{
		const percent = limitKB === 0 ? 100 : Math.round(usageKB * 100 / limitKB);
		const usageText = MailJmap.showReadableSize(usageKB * 1024);
		const text = limitKB > 0 ? `${usageText}/${MailJmap.showReadableSize(limitKB * 1024)}` : usageText;
		const cls = limitKB > 0
			? (percent > 90 ? 'mail-index_QuotaRed' : percent > 80 ? 'mail-index_QuotaYellow' : 'mail-index_QuotaGreen')
			: 'mail-index_QuotaGreen';
		const freespace = limitKB * 1024 - usageKB * 1024;
		const quotaLimitWarning = Number(this.egw.config('quota_limit_warning', 'mail')) || 30;

		return {
			data: {
				quota: this.egw.lang('Quota: %1', text),
				quotainpercent: String(percent),
				quotaclass: cls,
				profileid: profileID,
				quotafreespace: MailJmap.showReadableSize(freespace),
			},
			quotawarning: Math.ceil(freespace / (1024 * 1024)) < quotaLimitWarning,
		};
	}

	/**
	 * Client-side port of Api\Mail::show_readable_size() (api/src/Mail.php) - must stay in sync
	 * with the exact same (slightly unusual: MB is truncated to one decimal BEFORE the GB
	 * conversion) rounding behaviour, so quota text looks identical regardless of whether it came
	 * from the classic PHP path or this direct-JMAP one.
	 */
	private static showReadableSize(bytes : number) : string
	{
		bytes /= 1024;
		let type = 'k';
		if (bytes / 1024 > 1)
		{
			bytes /= 1024;
			type = 'M';
			if (bytes / 1024 > 1)
			{
				bytes = Math.trunc(bytes * 10) / 10;
				bytes /= 1024;
				type = 'G';
			}
		}
		bytes = bytes < 10 ? Math.trunc(bytes * 10) / 10 : Math.trunc(bytes);
		return bytes + ' ' + type;
	}

	/**
	 * Append a synthetic "user" namespace-root pseudo-mailbox to `top` (a real-JMAP account's own
	 * already-fetched top level) whenever this account has any mailbox shared with it - doc/ai/
	 * projects/mail-jmap-shared-mailboxes.md, ticket #126691 follow-up. Real JMAP (Stalwart) has no
	 * NAMESPACE-equivalent concept at all, so unlike the local shim (JmapShim.php, real IMAP
	 * underneath) this never comes from the server's own top-level Mailbox/get response - it has to
	 * be synthesized client-side from the JMAP Session's own `accounts` map, confirmed live
	 * (2026-10-29) to already list every account shared with us via an existing Mailbox.shareWith
	 * ACL grant, no separate discovery/subscribe step needed.
	 *
	 * The raw name deliberately stays the classic "user" (ralf, 2026-10-29: don't complicate the
	 * migration further) - isNamespaceRootName() already matches that literally, so buildNode()
	 * picks it up automatically (people icon, non-selectable, sorted last) with no further changes.
	 * Mutates `top` in place. No-op for a local/shim account (token.isLocal) - those already get a
	 * real "user" namespace root from JmapShim's own server-side NAMESPACE-derived logic.
	 *
	 * @param profileID
	 * @param token
	 */
	private async injectSharedAccountsRoot(profileID : string, token : JmapToken, top : any[]) : Promise<void>
	{
		if (token.isLocal) return;
		// a real top-level Mailbox literally named "user"/"shared" (found live, 2026-10-29,
		// boulder.egroupware.org acc_id=89 and, 2026-10-30, ralf's own egroupware.org account: the
		// Dovecot "user" namespace placeholder, imported as a real, empty mailbox) must not block the
		// synthetic root - it is hidden as a namespace root by name, but being a childless dead end
		// it would swallow every shared account. So an EMPTY one (no children, no mails, no role) is
		// replaced by the synthetic root; one with real content keeps the old "skip injection"
		// behaviour, as two identical-looking roots side by side would be worse
		const isStale = (m : any) => isNamespaceRootName(m.name) && !m.role && m.hasChildren === false && !(m.totalEmails > 0);
		const staleRoots = top.filter(isStale);
		if (top.some((m) => isNamespaceRootName(m.name) && !staleRoots.includes(m)))
		{
			return;
		}
		let entries : [string, string][];
		try
		{
			// sharedAccountEntries(), not a raw session.accounts check - a "noreply-" group must
			// count as nothing shared too (see that method's own docblock), or an account shared
			// with nothing else would still show an otherwise-always-empty root
			entries = await this.sharedAccountEntries(profileID);
		}
		catch (e)
		{
			console.error('MailJmap.injectSharedAccountsRoot(): failed to read the JMAP session, skipping the "Other users" root', e);
			return;
		}
		// an entry the user pinned as its own top-level root (see getPinnedSharedAccountMailboxes())
		// must not ALSO still show here - same "no empty/dead root" rule then applies to whatever's
		// left: pinning away every current share (or setting "all") hides "user" entirely, not just
		// shrinks it.
		entries = entries.filter(([, name]) => !this.isPinnedSharedAccount(profileID, name));
		if (!entries.length) return;
		staleRoots.forEach((m) => top.splice(top.indexOf(m), 1));
		top.push({
			id: MailJmap.SHARED_ACCOUNTS_ROOT_ID,
			name: 'user',
			parentId: null,
			role: null,
			isSubscribed: true,
			hasChildren: true,
		});
	}

	/**
	 * The "user" namespace root's own children - one placeholder entry per JMAP account shared
	 * with us, named by sharedAccountEntries()'s own display name (domain-stripped where
	 * unambiguous - see its own docblock). Its own id encodes the shared accountId with an empty
	 * real-mailbox-id suffix (see getSharedAccountMailboxChildren()'s own docblock) - expanding it
	 * lists that account's real top-level mailboxes via the SAME lazy per-level mechanism as the
	 * primary account.
	 *
	 * hasChildren:true (assume expandable, same "no cheap hint" default as a real JMAP mailbox -
	 * see folderTree.ts's own buildFolderLevel() docblock) - this is no longer a dead end: real
	 * folders are what you actually see once you expand it.
	 *
	 * Selectable (not noSelect) - clicking it lands on that account's own INBOX, the same
	 * "account root -> its own INBOX" shortcut a real account's own root node already gives
	 * (ralf, 2026-10-29: clicking it previously silently reverted to whatever was selected before,
	 * since changeFolder() (mail/js/app.ts) refuses to select a noSelect node at all - see
	 * getRows()'s own handling of the bare "user/<name>" path for the other half of this fix).
	 */
	private async getSharedAccountPlaceholders(profileID : string) : Promise<any[]>
	{
		// a pinned entry is promoted to its own top-level root (getPinnedSharedAccountMailboxes())
		// instead - the two lists are always disjoint, an entry is never in both at once.
		const entries = (await this.sharedAccountEntries(profileID))
			.filter(([, name]) => !this.isPinnedSharedAccount(profileID, name));
		return entries.map(([accountId, name]) => ({
			id: MailJmap.SHARED_ACCOUNTS_ROOT_ID + accountId + MailJmap.SHARED_ACCOUNT_SEP,
			name,
			parentId: MailJmap.SHARED_ACCOUNTS_ROOT_ID,
			role: null,
			isSubscribed: true,
			hasChildren: true,
		}));
	}

	/**
	 * The pinned subset of sharedAccountEntries() - mailbox-like placeholder objects (same shape
	 * getSharedAccountPlaceholders() returns for the nested case) for each shared account the user
	 * chose (via the 'pinnedSharedMailboxes' preference, see isPinnedSharedAccount()'s own docblock)
	 * to show as its own top-level tree root instead. MailApp.appendPinnedSharedMailboxRoots()
	 * (mail/js/app.ts) converts these into real FolderTreeNodes via the same buildFolderLevel()
	 * every other folder level already uses, rooted at 'user' so the resulting node's own `value`
	 * (profileID + '::user/' + name) is byte-identical to what the nested node would have been -
	 * see doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's "architecturally cheap" section.
	 *
	 * @return [] if nothing is pinned (the common case) or no shares exist at all; null if this
	 *  account's own JMAP token isn't usable right now (same "account unreachable" contract as
	 *  getRootFolders()/getMailboxChildren())
	 */
	async getPinnedSharedAccountMailboxes(profileID : string) : Promise<any[] | null>
	{
		try
		{
			const token = await this.ensureToken(profileID);
			if (!token) return null;
			if (token.isLocal) return [];	// no session.accounts/shared-mailbox concept for the local shim
			const entries = (await this.sharedAccountEntries(profileID))
				.filter(([, name]) => this.isPinnedSharedAccount(profileID, name));
			return entries.map(([accountId, name]) => ({
				id: MailJmap.SHARED_ACCOUNTS_ROOT_ID + accountId + MailJmap.SHARED_ACCOUNT_SEP,
				name,
				parentId: MailJmap.SHARED_ACCOUNTS_ROOT_ID,
				role: null,
				isSubscribed: true,
				hasChildren: true,
			}));
		}
		catch (e)
		{
			console.error('MailJmap.getPinnedSharedAccountMailboxes(): failed, no pinned roots shown this time', e);
			return null;
		}
	}

	/**
	 * One level's worth of REAL mailboxes inside a shared account, for browsing into the folder
	 * structure someone else shared with us (doc/ai/projects/mail-jmap-shared-mailboxes.md's own
	 * "browsing into a shared account" follow-up to the placeholder-only first pass). Selectable
	 * (unlike getSharedAccountPlaceholders()'s own grouping nodes above) - getRows() learned to
	 * read a shared account's own folder in the same project's getRows()/fetchRows() increment, so
	 * clicking one of these now genuinely lists its messages. Reading/acting on an individual
	 * message still doesn't work (fetchBody() and the dozen-plus other rowId-consuming methods
	 * still assume this profile's own accountId - a separate, larger increment), but that degrades
	 * safely (a clean "not found" error), not a reason to keep the folder itself unselectable.
	 *
	 * `encodedParentId` is SHARED_ACCOUNTS_ROOT_ID + accountId + SHARED_ACCOUNT_SEP + realMailboxId
	 * (realMailboxId empty for that account's own top level, from getSharedAccountPlaceholders()
	 * above) - every mailbox this returns gets the SAME encoding re-applied with its own real id
	 * appended, so the scheme self-propagates to any depth without Et2Tree, FolderTreeNode, or
	 * app.ts ever needing to know a foreign accountId is involved at all: the tree just keeps
	 * handing back whatever opaque id string it was given, exactly like any other node.
	 *
	 * @param profileID the PRIMARY account's profile id (still used for ensureToken()/the client
	 *  connection itself - sharing rides on the same already-authenticated JMAP session, see
	 *  doc/ai/projects/mail-jmap-shared-mailboxes.md's "no new credential exposure" note)
	 * @param encodedParentId see above
	 * @return null if this account's own JMAP token isn't usable (same contract as
	 *  getMailboxChildren()); a real JMAP error on this shared account specifically throws
	 *  JmapUserError, same as getMailboxChildren()'s own error handling
	 */
	private async getSharedAccountMailboxChildren(profileID : string, encodedParentId : string) : Promise<any[] | null>
	{
		const rest = encodedParentId.slice(MailJmap.SHARED_ACCOUNTS_ROOT_ID.length);
		const sepIdx = rest.indexOf(MailJmap.SHARED_ACCOUNT_SEP);
		const sharedAccountId = rest.slice(0, sepIdx);
		const realParentId = rest.slice(sepIdx + 1) || null;
		try
		{
			const token = await this.ensureToken(profileID);
			if (!token) return null;
			const client = this.clients[profileID];
			// deliberately NEVER subscribedOnly here, regardless of the viewing user's own
			// showAllFoldersInFolderPane preference or getMailboxChildren()'s own override param -
			// found live (2026-10-29, boulder.egroupware.org acc_id=1, "teachers@..." shared
			// account): every one of its mailboxes is isSubscribed:false (subscription is a
			// per-viewer IMAP concept tied to one's OWN mailbox; a user who's never touched a
			// mailbox someone else shared with them has obviously never subscribed to anything in
			// it either). A subscribedOnly fetch therefore came back empty, and Et2Tree's own
			// self-correcting "zero children -> clear hasChildren" (handleItemLazyLoad()) made a
			// perfectly real, populated shared account look like an empty dead end. Browsing a
			// shared account is inherently a "show me what's really there" operation, not a
			// personal-subscription-filtered view.
			// retryIdempotentOnClose: true - same risk/evidence as getRootFolders()'s own main fetch
			const [{mailboxes}] = await client.requestMany((t) =>
			{
				const ids = t.Mailbox.query({accountId: sharedAccountId, filter: {parentId: realParentId}});
				const mailboxes = t.Mailbox.get({accountId: sharedAccountId, ids: ids.$ref('/ids')});
				return {ids, mailboxes};
			}, {retryIdempotentOnClose: true});
			const list = mailboxes.list || [];
			// re-encode BEFORE resolveHasChildren() would be wrong the other way round: that call
			// batch-queries Mailbox/query by these ids against sharedAccountId, so it must run
			// against the real, un-prefixed ids first
			await this.resolveHasChildren(client, sharedAccountId, list, false);
			if (realParentId === null)
			{
				// Match Stalwart's own real IMAP "user/<name>" namespace (ralf, 2026-11-10): there is
				// no separate "Inbox" segment below the owner's name at all there - "user/<name>" IS
				// that account's INBOX. getSharedAccountPlaceholders() already selects straight into it
				// (resolveMailboxOwner()'s bare "user/<name>" -> 'INBOX' fallback), so surfacing the
				// role:'inbox' mailbox AGAIN as a child node here would be a second, redundant way to
				// reach the exact same folder ("user/<name>/INBOX") that doesn't exist server-side.
				// Drop it; ordinary folders are top-level SIBLINGS of INBOX in this setup (unaffected,
				// still become "user/<name>/<name>"), but if INBOX itself genuinely has real children
				// of its own, splice those in as top-level entries instead of silently hiding them.
				const inboxIdx = list.findIndex((m : any) => m.role === 'inbox');
				if (inboxIdx !== -1)
				{
					const [inbox] = list.splice(inboxIdx, 1);
					if (inbox.hasChildren)
					{
						const [{mailboxes: inboxChildren}] = await client.requestMany((t) =>
						{
							const ids = t.Mailbox.query({accountId: sharedAccountId, filter: {parentId: inbox.id}});
							const mailboxes = t.Mailbox.get({accountId: sharedAccountId, ids: ids.$ref('/ids')});
							return {ids, mailboxes};
						}, {retryIdempotentOnClose: true});
						const grandchildren = inboxChildren.list || [];
						await this.resolveHasChildren(client, sharedAccountId, grandchildren, false);
						list.push(...grandchildren);
					}
				}
			}
			// selectable since getRows() learned to read a shared account's own folder (doc/ai/
			// projects/mail-jmap-shared-mailboxes.md's getRows()/fetchRows() increment) - the row
			// LIST now genuinely works; reading/acting on an individual message still doesn't (see
			// getRows()'s own docblock), which degrades safely (a clean "not found" from the still-
			// unaware fetchBody() etc.), not a reason to keep blocking selection of the folder itself
			const prefix = MailJmap.SHARED_ACCOUNTS_ROOT_ID + sharedAccountId + MailJmap.SHARED_ACCOUNT_SEP;
			list.forEach((m : any) => { m.id = prefix + m.id; });
			if (realParentId === null || list.some((m : any) => !!m.role))
			{
				sortTopLevel(list);
			}
			return list;
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			const message = describeJmapError(e);
			if (message)
			{
				console.error('MailJmap.getSharedAccountMailboxChildren(): JMAP error', e);
				throw new JmapUserError(message);
			}
			console.error('MailJmap.getSharedAccountMailboxChildren(): failed, caller shows an error leaf', e);
			return null;
		}
	}

	/**
	 * Fetch one level's worth of a mailbox's direct children - lazy per-level folder-tree
	 * loading (see doc/ai/projects/mail-folder-tree-jmap.md). Batches Mailbox/query (list
	 * children of parentId) + Mailbox/get (full node data for those ids) in one request, the
	 * same result-reference pattern getRows() already uses for Email/query+Email/get.
	 *
	 * Never throws for "this account isn't reachable right now" - returns null so the caller
	 * (MailApp.folderTreeAutoload(), mail/js/app.ts) can show an error leaf for that one
	 * node instead of silently retrying via a second, classic code path.
	 *
	 * @param profileID
	 * @param parentId JMAP Mailbox id of the parent, or null for the top level
	 * @param isTopLevel true for the account root (parentId===null) or INBOX's own direct
	 *  children - classic mail_tree.inc.php only ever special-cases folder names/roles at this
	 *  same "top level" scope (Api\Mail::getFolderArrays()'s $_onlyTopLevel mode); any deeper
	 *  level always uses plain generic icons and the raw name, even for a folder that happens to
	 *  carry a matching name/role - see the templates/outbox name-matching below
	 * @param subscribedOnly explicit override - omit to fall back to the showAllFoldersInFolderPane
	 *  preference (the main browsing tree's own behaviour). The folder-management dialog always
	 *  passes `false` here regardless of that preference, matching classic mail_tree.inc.php's own
	 *  folderManagement()/ajax_folderMgmtTree_autoloading() calls (which hardcoded
	 *  $_subscribedOnly=false): that dialog manages folders, including unsubscribed ones, so it
	 *  must never hide any of them.
	 * @return null if this account has no usable JMAP access-token (server unreachable, MFA, ...)
	 */
	async getMailboxChildren(profileID : string, parentId : string | null, isTopLevel : boolean,
		subscribedOnly? : boolean) : Promise<any[] | null>
	{
		try
		{
			const token = await this.ensureToken(profileID);
			if (!token)
			{
				return null;
			}
			if (parentId === MailJmap.SHARED_ACCOUNTS_ROOT_ID)
			{
				return this.getSharedAccountPlaceholders(profileID);
			}
			if (parentId !== null && parentId.startsWith(MailJmap.SHARED_ACCOUNTS_ROOT_ID))
			{
				return this.getSharedAccountMailboxChildren(profileID, parentId);
			}
			const client = this.clients[profileID];
			// matches classic mail_ui's own default (mail_tree.inc.php's getInitialIndexTree()
			// call: $_subscribedOnly = !showAllFoldersInFolderPane) - without this, JmapShim's
			// underlying IMAP LIST mode returns literally every mailbox regardless of
			// subscription, flooding the tree with stale/unsubscribed folders classic never
			// showed by default; a real JMAP server filters the same way via RFC 8621's standard
			// isSubscribed MailboxFilterCondition
			const filter : Record<string, any> = {parentId};
			const effectiveSubscribedOnly = subscribedOnly ?? !isPreferenceOn(this.egw.preference('showAllFoldersInFolderPane', 'mail'));
			if (effectiveSubscribedOnly)
			{
				filter.isSubscribed = true;
			}

			// retryIdempotentOnClose: true - same risk/evidence as getRootFolders()'s own main
			// fetch (see its comment): a Mailbox/get for every mailbox at this level can outlast
			// the WebSocket heartbeat for a level with many siblings, orphaning the pending promise
			// forever without this.
			const [{mailboxes}] = await client.requestMany((t) =>
			{
				const ids = t.Mailbox.query({
					accountId: token.accountId,
					filter,
				});
				const mailboxes = t.Mailbox.get({
					accountId: token.accountId,
					ids: ids.$ref('/ids'),
				});
				// both invocations must be in the returned object - jmap-jam only assigns a
				// resolvable callId (and therefore only actually sends) an invocation that's a key
				// of this return value, so omitting "ids" here left the query out of the batch
				// entirely and broke the result-reference ("missing field `resultOf`" from a real
				// JMAP server, "Failed to resolve result reference" from JmapShim's local one)
				return {ids, mailboxes};
			}, {retryIdempotentOnClose: true});
			const list = mailboxes.list || [];
			if (isTopLevel)
			{
				this.applyTemplateOutboxRoles(list, token);
			}
			if (!token.isLocal)
			{
				// BEFORE injectSharedAccountsRoot() below - these batch-query by the already-real
				// ids in `list`, which must never include the synthetic root's sentinel id
				await this.resolveHasChildren(client, token.accountId, list, effectiveSubscribedOnly);
				if (parentId === null)
				{
					await this.resolveAclCapable(client, token, list);
				}
			}
			if (parentId === null)
			{
				await this.injectSharedAccountsRoot(profileID, token, list);
			}
			// sort role-tagged siblings into their fixed order (see folderTree.ts's sortTopLevel())
			// whenever this level actually has any - not gated on isTopLevel: a shared/other-user
			// mailbox's own special-folder set (eg. a folder nested under "Shared Folders") still
			// gets a real role from the server at any depth, and deserves the same ordering as the
			// account's own top level. A level of ordinary personal subfolders has no role-tagged
			// entries at all, so this is a no-op for them, unlike applyTemplateOutboxRoles() above
			// (an account-specific name-match that must stay isTopLevel-only).
			if (isTopLevel || list.some((m : any) => !!m.role))
			{
				sortTopLevel(list);
			}
			return list;
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			const message = describeJmapError(e);
			if (message)
			{
				console.error('MailJmap.getMailboxChildren(): JMAP error', e);
				throw new JmapUserError(message);
			}
			console.error('MailJmap.getMailboxChildren(): failed, caller shows an error leaf', e);
			this.popupCheckCert(profileID, this.checkCertTypeFor(profileID), e);
			return null;
		}
	}

	/**
	 * Fetch every mailbox belonging to this account in one flat pass (no parentId scoping) -
	 * unlike getMailboxChildren()'s own lazy per-level loading (built for the tree, where only
	 * one level is ever needed at a time), the FOLDER/folder et2-select fields' client-side
	 * search (mail/js/folderTree.ts's buildMailboxPaths(), wired via
	 * searchUrl="app.mail.searchFolder" - see doc/ai/projects/mail-folder-tree-jmap.md) needs the
	 * whole account's hierarchy up front to search across every folder, not just one expanded
	 * level.
	 *
	 * @return null if this account has no usable JMAP access-token (same contract as
	 *  getMailboxChildren())
	 */
	async getAllMailboxes(profileID : string, subscribedOnly? : boolean) : Promise<any[] | null>
	{
		try
		{
			const token = await this.ensureToken(profileID);
			if (!token) return null;
			const client = this.clients[profileID];
			const filter : Record<string, any> = {};
			const effectiveSubscribedOnly = subscribedOnly ?? !isPreferenceOn(this.egw.preference('showAllFoldersInFolderPane', 'mail'));
			if (effectiveSubscribedOnly)
			{
				filter.isSubscribed = true;
			}

			// retryIdempotentOnClose: true - this fetches EVERY mailbox in the account in one
			// request, the largest/slowest of this class of call (see getRootFolders()'s own
			// comment for the full risk/evidence) - at least as exposed to the heartbeat race as
			// any per-level fetch, likely more so for an account with many folders.
			const [{mailboxes, inboxMailbox}] = await client.requestMany((t) =>
			{
				const ids = t.Mailbox.query({
					accountId: token.accountId,
					filter,
				});
				// "ids" must stay a property of the returned object - jmap-jam's requestMany() only
				// sends invocations it finds there, so dropping it leaves Mailbox/get's #ids
				// back-reference dangling and Stalwart rejects the whole request
				// ("missing field `resultOf`")
				const result : Record<string, any> = {
					ids,
					mailboxes: t.Mailbox.get({
						accountId: token.accountId,
						ids: ids.$ref('/ids'),
					}),
				};
				if (effectiveSubscribedOnly)
				{
					// Stalwart doesn't treat Inbox as implicitly subscribed the way most IMAP
					// servers do (ticket #127461's own related finding: "Inbox and Trash can't be
					// found in the import dialog's folder search") - the isSubscribed filter above
					// would otherwise silently drop it from every getAllMailboxes() caller's folder
					// search. Inbox is a fixed UI anchor every account has and users always need to
					// reach, so it's always included regardless of subscription state - merged back
					// in below if the filtered list excluded it. Trash is deliberately NOT
					// special-cased the same way (ralf, 2026-11-06): an unsubscribed Trash on a
					// migrated account is a migration/provisioning bug to fix AT the migration, not
					// something the folder picker should paper over.
					//
					// Found live 2026-12-01, ticket #128961 (Nordenham, jenlei01@nordenham.de, and a
					// 612-mailbox reproduction account): this used to be an unconditional, unfiltered
					// `Mailbox.get({accountId})` - "return every mailbox" - just to find Inbox among
					// them, which Stalwart rejects outright as "requestTooLarge" once an account has
					// more mailboxes than its own maxObjectsInGet. A role='inbox' filter is bounded to
					// (at most) the one mailbox that actually has that role, regardless of how many
					// other folders exist, in the SAME batched request/response as everything else
					// here (no extra round trip).
					const inboxIds = t.Mailbox.query({accountId: token.accountId, filter: {role: 'inbox'}});
					result.inboxIds = inboxIds;
					result.inboxMailbox = t.Mailbox.get({
						accountId: token.accountId, ids: inboxIds.$ref('/ids'),
					});
				}
				return result;
			}, {retryIdempotentOnClose: true});

			const list = mailboxes.list || [];
			if (effectiveSubscribedOnly && !list.some((m : any) => m.role === 'inbox'))
			{
				const inbox = inboxMailbox?.list?.[0];
				if (inbox) list.unshift(inbox);
			}
			return list;
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			const message = describeJmapError(e);
			if (message)
			{
				console.error('MailJmap.getAllMailboxes(): JMAP error', e);
				throw new JmapUserError(message);
			}
			console.error('MailJmap.getAllMailboxes(): failed, caller shows an empty result', e);
			this.popupCheckCert(profileID, this.checkCertTypeFor(profileID), e);
			return null;
		}
	}

	/**
	 * Templates/Outbox have no IMAP SPECIAL-USE attribute or JMAP role at all - JmapShim already
	 * resolves them server-side via acc_folder_template/acc_folder_outbox for the local shim, but
	 * a real JMAP server (Stalwart) has no equivalent mechanism, so match by the account's own
	 * configured (or default) folder name here instead, before this shape reaches folderTree.ts's
	 * buildNode() - case-insensitive, matching classic roleFor()'s own strcasecmp() convention.
	 * Only ever called for a top-level list (see getMailboxChildren()'s own isTopLevel docblock) -
	 * classic never applies this at any deeper level either. Mutates `list` in place.
	 */
	private applyTemplateOutboxRoles(list : any[], token : JmapToken) : void
	{
		list.forEach((m : any) =>
		{
			if (m.role) return;
			const name = (m.name || '').toLowerCase();
			if (token.templatesFolder && name === token.templatesFolder.toLowerCase()) m.role = 'templates';
			else if (token.outboxFolder && name === token.outboxFolder.toLowerCase()) m.role = 'outbox';
		});
	}

	/**
	 * Combined single-pass fetch of the account root level AND INBOX's own direct children -
	 * INBOX is always auto-expanded on initial render (see folderTree.ts's buildNode(), "open:
	 * true" for role 'inbox'), so without this, Et2Tree would immediately fire its own separate,
	 * purely reactive lazy-load request for INBOX right after the root level renders (ralf's
	 * observation: this always shows up as an extra "2nd request" in the network tab, on every
	 * single page load). MailApp.buildRootFolderData() (app.ts) embeds inboxChildren directly
	 * into the root INBOX node's `item` before ever handing the array to Et2Tree, so INBOX's own
	 * `lazy` flag (Et2Tree.ts's _optionTemplate()) reads false and it never dispatches that
	 * lazy-load event at all - not just "faster", the second request is eliminated outright.
	 *
	 * Still two HTTP requests, not one: RFC 8620 result references can only substitute a whole
	 * top-level method argument, not a single field nested inside another argument (`filter.
	 * parentId` here), so "list the children of whatever mailbox has role=inbox" can't be
	 * expressed as a single chained JMAP call - the id has to come back from the server before a
	 * query for its children can even be built. What this DOES do is (a) fold the "find INBOX's
	 * id" lookup into the very same request as the root-level fetch (it's independent of that
	 * fetch, so it rides along for free instead of needing its own separate round trip the way
	 * mailboxId('INBOX') normally would), and (b) fire the children request immediately once that
	 * resolves, in this one code path - instead of only finding out INBOX needs its children once
	 * Et2Tree has already rendered the root level, noticed the (still-empty) INBOX node is marked
	 * open, and reactively dispatched a lazy-load event for it (a full Lit render + updateComplete
	 * + DOM CustomEvent round trip, on top of the request that event then triggers).
	 *
	 * @param subscribedOnly explicit override - omit to fall back to the showAllFoldersInFolderPane
	 *  preference, same meaning and default as getMailboxChildren()'s own param (see its docblock)
	 * @return null if this account has no usable JMAP access-token (same contract as getMailboxChildren())
	 */
	async getRootFolders(profileID : string, subscribedOnly? : boolean) : Promise<{ top : any[], inboxChildren : any[] | null } | null>
	{
		try
		{
			const token = await this.ensureToken(profileID);
			if (!token) return null;
			const client = this.clients[profileID];
			const filter : Record<string, any> = {parentId: null};
			const effectiveSubscribedOnly = subscribedOnly ?? !isPreferenceOn(this.egw.preference('showAllFoldersInFolderPane', 'mail'));
			if (effectiveSubscribedOnly)
			{
				filter.isSubscribed = true;
			}

			// retryIdempotentOnClose: true - THE primary fetch behind the live report that started
			// this (2026-10-29, pole.egroupware.org "info@egroupware.org", 30 top-level mailboxes:
			// missing INBOX, bogus expand carets, "random, some users have it, others don't"). This
			// is a Mailbox/get for every top-level mailbox PLUS a second Mailbox/query+get pair
			// (added 2026-11-25) resolving the real INBOX id in one request - exactly the kind of
			// size-scaling batch that can outlast the WebSocket's own
			// heartbeat window (see resolveHasChildren()'s own docblock for the full mechanism/
			// evidence - initially only THAT function was fixed, which turned out to be necessary
			// but not sufficient: this earlier, larger batch is the more likely place to actually
			// lose the race first for an account with many top-level folders).
			const [{topMailboxes, inboxCandidates}] = await client.requestMany((t) =>
			{
				const topIds = t.Mailbox.query({accountId: token.accountId, filter});
				const topMailboxes = t.Mailbox.get({accountId: token.accountId, ids: topIds.$ref('/ids')});
				// same plain name lookup mailboxId() uses to resolve any single path segment - not
				// role-based: this is the one mechanism already proven correct for both backends
				// (getRows()' own folder resolution goes through it for INBOX too), and it's
				// independent of the root query above, so it costs nothing extra here. Name filter
				// is a substring match (RFC 8621 §2 - see mailboxId()'s own docblock), so this is
				// only ever a candidate net; the verifying Mailbox/get + exact-match pick happens
				// below, same as mailboxId() - a top-level mailbox whose name merely CONTAINS
				// "INBOX" must never be mistaken for the real one.
				// limit: 50 - same maxObjectsInGet safety cap as mailboxId()'s own docblock explains
				const inboxCandidateIds = t.Mailbox.query({accountId: token.accountId, filter: {name: 'INBOX'}, limit: 50});
				const inboxCandidates = t.Mailbox.get({
					accountId: token.accountId,
					ids: inboxCandidateIds.$ref('/ids'),
					properties: ['id', 'name', 'parentId'],
				});
				// inboxCandidateIds (the Mailbox.query) must ALSO stay a property of the returned
				// object, same established rule as topIds/topMailboxes above - jmap-jam's requestMany()
				// only sends an invocation it finds referenced there; dropping it silently left
				// inboxCandidates' #ids pointing at a Mailbox/query call that was NEVER actually sent,
				// which the server (correctly) rejected as an invalidResultReference ("missing field
				// `resultOf`") - live-reproduced 2026-11-25 right after this shipped: the whole folder
				// tree broke, showing that raw JMAP error text in place of folder names, since nothing
				// here checked the response for an error shape before treating it as mailbox data.
				return {topIds, topMailboxes, inboxCandidateIds, inboxCandidates};
			}, {retryIdempotentOnClose: true});

			const top = topMailboxes.list || [];
			this.applyTemplateOutboxRoles(top, token);
			if (!token.isLocal)
			{
				// BEFORE injectSharedAccountsRoot() below - these batch-query by the already-real
				// ids in `top`, which must never include the synthetic root's sentinel id
				await this.resolveHasChildren(client, token.accountId, top, effectiveSubscribedOnly);
				await this.resolveAclCapable(client, token, top);
			}
			await this.injectSharedAccountsRoot(profileID, token, top);

			const inboxId = (inboxCandidates.list || []).find((m : any) =>
				m.name?.toLowerCase() === 'inbox' && !m.parentId)?.id ?? null;
			// A subscribedOnly top-level query can legitimately come back without INBOX: some
			// real-world IMAP servers only ever report the auto-created special-use folders (Sent,
			// Trash, ...) as \Subscribed via LSUB and never INBOX itself, even though INBOX is
			// always accessible regardless of subscription state (ralf's report - acc_id=90, an
			// external IMAP account with the special folders as INBOX's own siblings). Unlike the
			// "server reports nothing subscribed at all" cyrus workaround (JmapShim::listChildIds()),
			// this is a non-empty result simply missing one specific entry, so that fallback never
			// triggers - without this, INBOX (and everything embedded under it below) would silently
			// vanish from the tree's top level entirely, even though the folder-management dialog
			// (which always passes subscribedOnly:false) shows it fine.
			if (effectiveSubscribedOnly && inboxId && !top.some((m : any) => m.id === inboxId))
			{
				const [{mailboxes : inboxMailboxes}] = await client.requestMany((t) => ({
					mailboxes: t.Mailbox.get({accountId: token.accountId, ids: [inboxId]}),
				}), {retryIdempotentOnClose: true});
				const inboxMailbox = inboxMailboxes.list?.[0];
				if (inboxMailbox)
				{
					if (!token.isLocal)
					{
						await this.resolveAclCapable(client, token, [inboxMailbox]);
					}
					top.push(inboxMailbox);
				}
			}
			sortTopLevel(top);
			if (!inboxId)
			{
				return {top, inboxChildren: null};
			}
			// getMailboxChildren() would otherwise have to re-resolve this exact id itself the
			// next time anything needs it (eg. a row-fetch for INBOX, which happens almost
			// immediately since INBOX is the default selected folder)
			this.mailboxIds[profileID + '::INBOX'] = inboxId;
			const inboxChildren = await this.getMailboxChildren(profileID, inboxId, true, subscribedOnly);
			return {top, inboxChildren};
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			const message = describeJmapError(e);
			if (message)
			{
				console.error('MailJmap.getRootFolders(): JMAP error', e);
				throw new JmapUserError(message);
			}
			console.error('MailJmap.getRootFolders(): failed, caller shows an error leaf', e);
			this.popupCheckCert(profileID, this.checkCertTypeFor(profileID), e);
			return null;
		}
	}

	/**
	 * Resolve "does this mailbox have children" for a level's worth of real-JMAP (RFC 8621)
	 * mailboxes - unlike JmapShim's local IMAP LIST attributes (\HasChildren/\HasNoChildren),
	 * standard JMAP's Mailbox object has NO hasChildren property at all, so every node would
	 * otherwise stay "assume expandable" until the user clicks it once and finds nothing (still
	 * correct, just a worse first impression). Batches one Mailbox/query{parentId, limit:1} per
	 * still-unknown node into a SINGLE extra HTTP round-trip via JMAP's own method-call batching
	 * (RFC 8620's core reason to exist) - not one round-trip per node. Deliberately NOT called
	 * for JmapShim/local-shim accounts (see getMailboxChildren()'s `!token.isLocal` guard): the
	 * shim's Mailbox/query "list children" mode does a real IMAP LIST per call, so doing this for
	 * every node in a level would reintroduce the exact N+1 IMAP round-trip problem
	 * JmapShim::mailboxGetInternal()'s own batching fix (mail/src/JmapShim.php) just solved.
	 * Best-effort: leaves hasChildren untouched (mutates in place) on any failure, since this is
	 * a cosmetic improvement over the already-correct self-correcting default, not worth failing
	 * the whole level fetch over.
	 *
	 * Also resolves hasSubscribedChildren for any namespace-root candidate ("user"/"shared", see
	 * folderTree.ts's isNamespaceRootName()) whenever subscribedOnly is in effect - hasChildren
	 * alone (any child, subscribed or not) isn't enough to decide whether that root belongs in a
	 * subscribedOnly view: folderTree.ts's isVisibleNamespaceRoot() needs to know whether at least
	 * one of its children is actually subscribed, or it would show an always-visible dead end
	 * whenever something is shared with this user but they haven't subscribed to any of it yet
	 * (ralf's report - still findable via the subscription dialog, which never sets
	 * subscribedOnly). A second, separate batched query (not folded into the loop above) since it
	 * only ever applies to the 0-2 namespace-root candidates a level can have, never worth doing
	 * for every mailbox.
	 *
	 * @param subscribedOnly the effective value already resolved by the caller (own param or
	 *  showAllFoldersInFolderPane preference, see getMailboxChildren()/getRootFolders())
	 */
	private async resolveHasChildren(client : JamWebSocketClient, accountId : string, list : any[], subscribedOnly : boolean) : Promise<void>
	{
		const unknown = list.filter((m) => m.hasChildren === undefined || m.hasChildren === null);
		if (unknown.length)
		{
			try
			{
				// REAL root cause, found live (2026-10-29, pole.egroupware.org, "info@egroupware.org"
				// account with 30 top-level mailboxes, reported "randomly, some users have it, others
				// don't" plus a missing INBOX and bogus expand carets on genuinely-childless folders) -
				// NOT actually random at all, fully reproducible for any account over the threshold:
				// this batch is one Mailbox/query PER unknown mailbox in `list`. Stalwart's own session
				// advertises urn:ietf:params:jmap:core's maxCallsInRequest (16 on this account), and a
				// request with MORE method calls than that doesn't error cleanly, it just hangs
				// indefinitely - confirmed live by bisection: exactly 16 calls in one request resolved
				// in 35ms, 17 never resolved at all, every time. retryIdempotentOnClose (added first,
				// kept as a general safety net for a genuinely dropped connection, but NOT what fixes
				// this) can't help here - a retry would resubmit the exact same over-limit request and
				// hang again the same way. Chunked into multiple requests of at most that many calls
				// each instead, run in parallel (independent reads, no reason to serialize them).
				const limit = await this.maxCallsInRequest(client);
				await Promise.all(MailJmap.chunk(unknown, limit).map(async (part) =>
				{
					const [checks] = await client.requestMany((t) => Object.fromEntries(
						part.map((m, i) => [`c${i}`, t.Mailbox.query({accountId, filter: {parentId: m.id}, limit: 1})])
					), {retryIdempotentOnClose: true});
					part.forEach((m, i) => m.hasChildren = ((checks as any)[`c${i}`]?.ids?.length ?? 0) > 0);
				}));
			}
			catch (e)
			{
				console.error('MailJmap.resolveHasChildren(): failed, leaving hasChildren unresolved', e);
			}
		}

		if (!subscribedOnly) return;
		const roots = list.filter((m) => isNamespaceRootName(m.name) && m.hasChildren !== false);
		if (!roots.length) return;
		try
		{
			// same maxCallsInRequest risk as above, in practice only ever 0-2 namespace-root
			// candidates per level so chunking is a no-op in practice - done anyway for correctness,
			// not because it's likely to matter here
			const limit = await this.maxCallsInRequest(client);
			await Promise.all(MailJmap.chunk(roots, limit).map(async (part) =>
			{
				const [checks] = await client.requestMany((t) => Object.fromEntries(
					part.map((m, i) => [`s${i}`, t.Mailbox.query({accountId, filter: {parentId: m.id, isSubscribed: true}, limit: 1})])
				), {retryIdempotentOnClose: true});
				part.forEach((m, i) => m.hasSubscribedChildren = ((checks as any)[`s${i}`]?.ids?.length ?? 0) > 0);
			}));
		}
		catch (e)
		{
			console.error('MailJmap.resolveHasChildren(): failed, leaving hasSubscribedChildren unresolved', e);
		}
	}

	/**
	 * This session's own advertised urn:ietf:params:jmap:core maxCallsInRequest (RFC 8620 §2) - the
	 * hard ceiling on how many method calls may appear in a single JMAP request. Exceeding it on a
	 * real server (confirmed live against Stalwart) doesn't produce a clean "requestTooLarge" error,
	 * it just never answers at all - see resolveHasChildren()'s own docblock for the full story.
	 * Falls back to RFC 8620's own required minimum (every compliant server MUST support at least
	 * 16) if the session can't be read for any reason - a conservative-but-safe default, never a
	 * reason to skip chunking altogether.
	 */
	private async maxCallsInRequest(client : JamWebSocketClient) : Promise<number>
	{
		try
		{
			const session : any = await client.session;
			const max = session?.capabilities?.['urn:ietf:params:jmap:core']?.maxCallsInRequest;
			return typeof max === 'number' && max > 0 ? max : 16;
		}
		catch (e)
		{
			return 16;
		}
	}

	/**
	 * This session's own advertised urn:ietf:params:jmap:core maxSizeUpload (RFC 8620 §2) - the
	 * hard per-blob ceiling uploadAttachment()'s single-shot POST cannot exceed. A real Stalwart
	 * account fills this in with its own actual configured limit; the IMAP-shim's own synthesized
	 * session (Api\Mail\Jmap\Imap::session()/maxUploadSize()) derives a conservative one from
	 * post_max_size/upload_max_filesize, since there was none at all before 2026-11-04 (ticket:
	 * a huge attachment's upload failure reached the user as an opaque generic toast on both
	 * backends, for two entirely different underlying reasons).
	 *
	 * compose.ts reads this BEFORE calling uploadAttachment() at all, to route an oversized file
	 * through the classic chunked-upload+share-link path instead of attempting a doomed direct
	 * upload (which fails outright for Stalwart, or risks a silently truncated one for the shim -
	 * see Imap::upload()'s own CONTENT_LENGTH-mismatch guard). Falls back to Infinity (never block
	 * on this specific check alone) if the session can't be read - compose.ts's own
	 * attachment_limit_mb/max_message_size_mb admin settings remain the primary gate regardless.
	 */
	async maxSizeUpload(profileID : string) : Promise<number>
	{
		const token = await this.ensureToken(profileID);
		if (!token || !this.clients[profileID]) return Infinity;
		return this.maxSizeUploadFromSession(this.clients[profileID]);
	}

	/** Testable pure half of maxSizeUpload() above - same split as maxCallsInRequest()'s own. */
	private async maxSizeUploadFromSession(client : { session : Promise<any> }) : Promise<number>
	{
		try
		{
			const session : any = await client.session;
			const max = session?.capabilities?.['urn:ietf:params:jmap:core']?.maxSizeUpload;
			return typeof max === 'number' && max > 0 ? max : Infinity;
		}
		catch (e)
		{
			return Infinity;
		}
	}

	/** Split `items` into consecutive groups of at most `size` each - plain array chunking, no JMAP-specific logic. */
	private static chunk<T>(items : T[], size : number) : T[][]
	{
		const chunks : T[][] = [];
		for (let i = 0; i < items.length; i += size)
		{
			chunks.push(items.slice(i, i + size));
		}
		return chunks;
	}

	/**
	 * Resolve whether ACL (folder access-rights) editing is available for this account, attaching
	 * it as `aclCapable` on the top level's own INBOX entry - MailApp.aclEnabled() (mail/js/app.ts)
	 * reads it from there (folderTree.ts's buildNode() copies it into the INBOX tree node's own
	 * `data.acl`, matching classic mail_tree.inc.php's exact node shape - its own "Set Acl
	 * capability for INBOX" comment - so aclEnabled() needed no changes at all). ACL editing is an
	 * account-level feature, never per-folder, hence only ever attached to INBOX.
	 *
	 * The local shim's classic IMAP ACL capability is resolved server-side instead
	 * (JmapShim::mailboxNode() - a live IMAP connection is already open by the time any mailbox is
	 * fetched for that account, so queryCapability('ACL') is free there) and arrives as
	 * `aclCapable` directly on its INBOX Mailbox object already - this only has anything to do for
	 * the real-JMAP/Stalwart case, where mail:share is an account capability (see doc/ai memory
	 * "mail-jmap-acl-plan"), not a per-mailbox property a plain Mailbox/get would ever return.
	 *
	 * A no-op if `list` isn't a top-level fetch (no role:'inbox' entry in it) - safe to call
	 * unconditionally.
	 *
	 * @param list mailboxes just fetched at any level - only acts if one of them is the account's
	 *  own top-level INBOX
	 */
	private async resolveAclCapable(client : JamClient, token : JmapToken, list : any[]) : Promise<void>
	{
		const inbox = list.find((m) => m.role === 'inbox');
		if (!inbox) return;
		try
		{
			const session = await client.session;
			const accountCapabilities = session.accounts?.[token.accountId]?.accountCapabilities ?? {};
			inbox.aclCapable = !!accountCapabilities['urn:ietf:params:jmap:mail:share'];
		}
		catch (e)
		{
			console.error('MailJmap.resolveAclCapable(): failed, leaving aclCapable unresolved', e);
		}
	}

	/**
	 * Resolve a canonical "/"-joined folder path to a JMAP Mailbox id, or null for the top level -
	 * thin wrapper around mailboxId() that avoids its per-segment walk choking on an empty path
	 * (folderPath.split('/') on '' yields [''], which would wrongly query for a mailbox literally
	 * named '').
	 */
	private async mailboxIdOrNull(client : JamWebSocketClient, accountId : string, profileID : string, path : string) : Promise<string | null>
	{
		return path === '' ? null : this.mailboxId(client, accountId, profileID, path);
	}

	/**
	 * Public counterpart of mailboxIdOrNull() for callers outside this class (mail/js/app.ts's
	 * refreshFolderLevel(), which needs a parent's JMAP id to re-fetch its children after a
	 * folder CRUD change, without necessarily having one already cached on a tree node).
	 *
	 * @return null if this account has no usable JMAP access-token, *or* if path is '' (top level)
	 *  - same "null is a valid answer, not just a failure" contract getMailboxChildren() already has
	 */
	async resolveMailboxId(profileID : string, path : string) : Promise<string | null>
	{
		const token = await this.ensureToken(profileID);
		if (!token) return null;
		const owner = await this.resolveMailboxOwner(token, profileID, path);
		return this.mailboxIdOrNull(this.clients[profileID], owner.accountId, owner.cacheProfileID, owner.folder);
	}

	/**
	 * Drop every cached mailboxId() entry for `path` and anything nested under it (a rename/move/
	 * delete invalidates not just the folder itself but every descendant path cached under its old
	 * location) - without this, a later row-fetch for the old path would resolve a stale or
	 * now-wrong/nonexistent mailbox id.
	 */
	private invalidateMailboxIdCache(profileID : string, path : string) : void
	{
		const prefix = profileID + '::' + path;
		Object.keys(this.mailboxIds)
			.filter((key) => key === prefix || key.startsWith(prefix + '/'))
			.forEach((key) => delete this.mailboxIds[key]);
	}

	/**
	 * Every account is JMAP-eligible in principle (a real JMAP server, or JmapShim wrapping the
	 * exact same IMAP connection classic code would use) - "no usable token right now" means the
	 * underlying connection itself is down, not a reason to retry the identical operation via a
	 * second, classic code path (which would either hit the same failure, or silently mask a real
	 * bug in the JMAP/shim layer). Used by every mailbox-CRUD method below for their "no token"
	 * branch, in place of the classic-fallback `return false` they used to resolve there.
	 */
	private unreachableError() : JmapUserError
	{
		return new JmapUserError(this.egw.lang('Account not reachable'));
	}

	/**
	 * Build the catch-block error message for a mailbox/message mutation that may target a
	 * SHARED (non-own) account - see describeSharedAccountError()'s own docblock. Only applies
	 * the "insufficient rights" framing when `ownerAccountId` is known AND differs from
	 * `viewerAccountId` (ie. the operation really was against someone else's account); otherwise
	 * behaves exactly like the plain `describeJmapError(e) ?? this.egw.lang('Account not
	 * reachable')` every mutation method used before this file supported shared accounts.
	 */
	private mutationCatchMessage(e : any, ownerAccountId? : string, viewerAccountId? : string) : string
	{
		const message = describeJmapError(e);
		if (ownerAccountId && viewerAccountId && ownerAccountId !== viewerAccountId)
		{
			return describeSharedAccountError(this.egw, message, e);
		}
		return message ?? this.egw.lang('Account not reachable');
	}

	/**
	 * Check a new (leaf) folder name for characters separating a folder from its subfolders
	 *
	 * "/" always does, as folder paths are "/"-joined everywhere on the client. The account's
	 * mail server can additionally use its own hierarchy delimiter (eg. "."): a name containing
	 * it would not create a folder of that name, but a subfolder below another folder.
	 *
	 * Synchronous on purpose, so a prompt can check while the user is still in it: uses the
	 * account's already loaded token, and only checks for "/" when there is none yet.
	 *
	 * @param profileID
	 * @param name folder name the user entered
	 * @returns translated message to show the user, or null if the name is fine
	 */
	folderNameError(profileID : string, name : string) : string | null
	{
		const delimiters = ['/'];
		const delimiter = this.tokens[profileID]?.folderDelimiter;
		if (delimiter && delimiter !== '/') delimiters.unshift(delimiter);

		const found = delimiters.find((d) => name.includes(d));
		return found === undefined ? null : this.egw.lang(
			'A folder name must not contain "%1", because the mail server uses this character to separate folders from their subfolders.', found);
	}

	/**
	 * Create a new mailbox - the JMAP path for addFolder() (mail/js/app.ts).
	 *
	 * @param profileID
	 * @param parentPath canonical path of the parent folder, '' for the top level
	 * @param name new folder's (leaf) name
	 * @throws JmapUserError on any failure - see unreachableError()'s docblock for why there's no
	 *  classic fallback to retry via
	 */
	async createMailbox(profileID : string, parentPath : string, name : string) : Promise<void>
	{
		let token : JmapToken | null = null;
		let owner : { accountId : string, cacheProfileID : string, folder : string } | undefined;
		try
		{
			token = await this.ensureToken(profileID);
			if (!token) throw this.unreachableError();
			const nameError = this.folderNameError(profileID, name);
			if (nameError) throw new JmapUserError(nameError);
			const client = this.clients[profileID];
			owner = await this.resolveMailboxOwner(token, profileID, parentPath);
			const parentId = await this.mailboxIdOrNull(client, owner.accountId, owner.cacheProfileID, owner.folder);

			const [{result}] = await client.requestMany((t) => ({
				result: t.Mailbox.set({accountId: owner.accountId, create: {c0: {name, parentId, isSubscribed: true}}}),
			}));
			if (!(result.created && result.created['c0']))
			{
				const fallback = describeSetError(result.notCreated) ?? this.egw.lang('Failed to create folder %1', name);
				throw new JmapUserError(owner.accountId !== token.accountId
					? describeSharedAccountError(this.egw, fallback, ...Object.values(result.notCreated ?? {}))
					: fallback);
			}
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.createMailbox(): failed', e);
			throw new JmapUserError(this.mutationCatchMessage(e, owner?.accountId, token?.accountId));
		}
	}

	/**
	 * Rename a mailbox in place (same parent) - the JMAP path for renameFolder().
	 *
	 * @param profileID
	 * @param path canonical path of the folder to rename
	 * @param newName
	 * @throws JmapUserError on any failure - see unreachableError()'s docblock
	 */
	async renameMailbox(profileID : string, path : string, newName : string) : Promise<void>
	{
		let token : JmapToken | null = null;
		let owner : { accountId : string, cacheProfileID : string, folder : string } | undefined;
		try
		{
			token = await this.ensureToken(profileID);
			if (!token) throw this.unreachableError();
			const nameError = this.folderNameError(profileID, newName);
			if (nameError) throw new JmapUserError(nameError);
			const client = this.clients[profileID];
			owner = await this.resolveMailboxOwner(token, profileID, path);
			const id = await this.mailboxId(client, owner.accountId, owner.cacheProfileID, owner.folder);

			const [{result}] = await client.requestMany((t) => ({
				result: t.Mailbox.set({accountId: owner.accountId, update: {[id]: {name: newName}}}),
			}));
			if (result.updated && Object.prototype.hasOwnProperty.call(result.updated, id))
			{
				this.invalidateMailboxIdCache(owner.cacheProfileID, owner.folder);
			}
			else
			{
				const fallback = describeSetError(result.notUpdated) ?? this.egw.lang('Failed to rename folder %1', path);
				throw new JmapUserError(owner.accountId !== token.accountId
					? describeSharedAccountError(this.egw, fallback, ...Object.values(result.notUpdated ?? {}))
					: fallback);
			}
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.renameMailbox(): failed', e);
			throw new JmapUserError(this.mutationCatchMessage(e, owner?.accountId, token?.accountId));
		}
	}

	/**
	 * Move a mailbox to a new parent - the JMAP path for moveFolder(). `path` and `newParentPath`
	 * are each independently resolved via resolveMailboxOwner() (either may be the viewer's own
	 * account or a shared account's "user/<name>/..." path) - a move within the SAME resolved
	 * account (including both ends inside the same shared account) proceeds normally, but moving
	 * between two genuinely DIFFERENT accountIds has no JMAP mechanism (a Mailbox can't be
	 * reparented across accounts) and throws JmapUnsupportedOperationError.
	 *
	 * @param profileID
	 * @param path canonical path of the folder to move
	 * @param newParentPath canonical path of the new parent, '' for the top level
	 * @throws JmapUserError on any failure - see unreachableError()'s docblock
	 * @throws JmapUnsupportedOperationError if path and newParentPath resolve to different accounts
	 */
	async moveMailbox(profileID : string, path : string, newParentPath : string) : Promise<void>
	{
		let token : JmapToken | null = null;
		let owner : { accountId : string, cacheProfileID : string, folder : string } | undefined;
		try
		{
			token = await this.ensureToken(profileID);
			if (!token) throw this.unreachableError();
			const client = this.clients[profileID];
			owner = await this.resolveMailboxOwner(token, profileID, path);
			const newParentOwner = await this.resolveMailboxOwner(token, profileID, newParentPath);
			if (owner.accountId !== newParentOwner.accountId)
			{
				throw new JmapUnsupportedOperationError(
					this.egw.lang('Moving a folder between different accounts is not supported'));
			}
			const id = await this.mailboxId(client, owner.accountId, owner.cacheProfileID, owner.folder);
			const newParentId = await this.mailboxIdOrNull(client, newParentOwner.accountId, newParentOwner.cacheProfileID, newParentOwner.folder);

			const [{result}] = await client.requestMany((t) => ({
				result: t.Mailbox.set({accountId: owner.accountId, update: {[id]: {parentId: newParentId}}}),
			}));
			if (result.updated && Object.prototype.hasOwnProperty.call(result.updated, id))
			{
				this.invalidateMailboxIdCache(owner.cacheProfileID, owner.folder);
			}
			else
			{
				const fallback = describeSetError(result.notUpdated) ?? this.egw.lang('Failed to move folder %1', path);
				throw new JmapUserError(owner.accountId !== token.accountId
					? describeSharedAccountError(this.egw, fallback, ...Object.values(result.notUpdated ?? {}))
					: fallback);
			}
		}
		catch (e)
		{
			if (e instanceof JmapUserError || e instanceof JmapUnsupportedOperationError) throw e;
			console.error('MailJmap.moveMailbox(): failed', e);
			throw new JmapUserError(this.mutationCatchMessage(e, owner?.accountId, token?.accountId));
		}
	}

	/**
	 * Delete a mailbox - the JMAP path for deleteFolder().
	 *
	 * @param profileID
	 * @param path canonical path of the folder to delete
	 * @throws JmapUserError on any failure - see unreachableError()'s docblock
	 */
	async deleteMailbox(profileID : string, path : string) : Promise<void>
	{
		let token : JmapToken | null = null;
		let owner : { accountId : string, cacheProfileID : string, folder : string } | undefined;
		try
		{
			token = await this.ensureToken(profileID);
			if (!token) throw this.unreachableError();
			const client = this.clients[profileID];
			owner = await this.resolveMailboxOwner(token, profileID, path);
			const id = await this.mailboxId(client, owner.accountId, owner.cacheProfileID, owner.folder);

			const [{result}] = await client.requestMany((t) => ({
				result: t.Mailbox.set({accountId: owner.accountId, destroy: [id]}),
			}));
			if (Array.isArray(result.destroyed) && result.destroyed.includes(id))
			{
				this.invalidateMailboxIdCache(owner.cacheProfileID, owner.folder);
			}
			else
			{
				const fallback = describeSetError(result.notDestroyed) ?? this.egw.lang('Failed to delete folder %1', path);
				throw new JmapUserError(owner.accountId !== token.accountId
					? describeSharedAccountError(this.egw, fallback, ...Object.values(result.notDestroyed ?? {}))
					: fallback);
			}
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.deleteMailbox(): failed', e);
			throw new JmapUserError(this.mutationCatchMessage(e, owner?.accountId, token?.accountId));
		}
	}

	/**
	 * (Un)subscribe a mailbox - the JMAP path for subscribeFolder()/unsubscribeFolder().
	 *
	 * @param profileID
	 * @param path canonical path of the folder
	 * @param subscribed
	 * @throws JmapUserError on any failure - see unreachableError()'s docblock
	 */
	async setMailboxSubscribed(profileID : string, path : string, subscribed : boolean) : Promise<void>
	{
		let token : JmapToken | null = null;
		let owner : { accountId : string, cacheProfileID : string, folder : string } | undefined;
		try
		{
			token = await this.ensureToken(profileID);
			if (!token) throw this.unreachableError();
			const client = this.clients[profileID];
			owner = await this.resolveMailboxOwner(token, profileID, path);
			const id = await this.mailboxId(client, owner.accountId, owner.cacheProfileID, owner.folder);

			const [{result}] = await client.requestMany((t) => ({
				result: t.Mailbox.set({accountId: owner.accountId, update: {[id]: {isSubscribed: subscribed}}}),
			}));
			if (!(result.updated && Object.prototype.hasOwnProperty.call(result.updated, id)))
			{
				const fallback = describeSetError(result.notUpdated) ?? this.egw.lang('Failed to subscribe/unsubscribe folder %1', path);
				throw new JmapUserError(owner.accountId !== token.accountId
					? describeSharedAccountError(this.egw, fallback, ...Object.values(result.notUpdated ?? {}))
					: fallback);
			}
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.setMailboxSubscribed(): failed', e);
			throw new JmapUserError(this.mutationCatchMessage(e, owner?.accountId, token?.accountId));
		}
	}

	/**
	 * Build an empty-but-truthy get_rows-shaped result, so `fetchRows()` never returns `false`/
	 * a falsy resolution to `egw.dataFetch()` (api/js/jsapi/egw_data.ts) - a falsy answer there
	 * makes it fall through to a classic `ajax_get_rows` POST, but mail no longer registers a
	 * server-side `get_rows` callback (see class docblock), so that "fallback" only ever silently
	 * renders an empty grid with no explanation. Answering with this instead means every decline
	 * shows as a (possibly still empty, but at least explained) result, never a second, dead
	 * network round-trip.
	 */
	private static emptyRowsResult() : any
	{
		return {order: [], data: {}, total: 0, lastModification: Math.floor(Date.now() / 1000), readonlys: {}};
	}

	/**
	 * egw.dataRegisterFetch('mail', ...) callback: the only way NextMatch's row-fetch gets
	 * answered - there is no server-side row-fetch fallback (see class docblock), and this never
	 * falls through to the classic ajax_get_rows request either (see emptyRowsResult()): every
	 * decline is answered directly, with a surfaced error for the cases that are genuine failures.
	 * Never rejects.
	 *
	 * @param _execId unused
	 * @param _queriedRange {start, num_rows} or {refresh: [...]}
	 * @param _filters raw NextMatch activeFilters, incl. selectedFolder and sort as {id, asc}
	 * @param _widgetId unused
	 * @param _knownUids unused - JMAP always tells us the true total via calculateTotal
	 * @param _lastModification unused - we don't support incremental/only-changed fetches yet
	 */
	fetchRows(_execId : string, _queriedRange : any, _filters : any, _widgetId : string,
		_knownUids : string[], _lastModification : number) : Promise<any>
	{
		if (_queriedRange.refresh)
		{
			return this.refreshRows(typeof _queriedRange.refresh === 'string' ?
				[_queriedRange.refresh] : _queriedRange.refresh, !!_filters.filter2);
		}
		// _filters.selectedFolder is only set once the user actively picks a folder in this
		// session (see app.ts's "nm.activeFilters['selectedFolder'] = ..." call-sites) - same
		// "not always set, read it from foldertree" situation and fallback as app.ts:588-589.
		// On the very first fetch right after page load, even the foldertree widget itself can
		// still be mid-initialisation (returns nothing yet) - fall back to the "ActiveProfileID"
		// preference (written on profile switch by mail_ui::changeProfile(), and read
		// synchronously here since preferences are already loaded at this point, no
		// widget-readiness dependency needed). It won't reflect the last-viewed *folder* within
		// an account (nothing writes that anymore), only the last-viewed account - acceptable
		// for this one-time startup race, since a real folder click follows immediately after -
		// answer empty rather than falling through to the dead classic endpoint; no error, since
		// this is an expected transient state, not a failure.
		let selectedFolder = _filters.selectedFolder ||
			this.app.et2?.getWidgetById(this.app.nm_index + '[foldertree]')?.getValue() ||
			this.egw.preference('ActiveProfileID', 'mail');
		if (!selectedFolder)
		{
			return Promise.resolve(MailJmap.emptyRowsResult());
		}
		// egw.preference() auto-casts a purely-numeric stored value (just "42", no "::folder"
		// suffix yet - happens right after switching account, before a folder click persists
		// one) to a real JS number, not a string - guard the .match() below against that.
		selectedFolder = String(selectedFolder);
		if (!selectedFolder.match(/::/))
		{
			selectedFolder += '::INBOX';
		}
		if (_queriedRange.parent_id)
		{
			// doc/ai/projects/mail-threaded-view.md, Phase 1 - a thread-parent row's row_id ends
			// in "...::thread:<threadId>" (see emails2threadRow()); any other/legacy parent_id use
			// is unused by mail - answer empty rather than falling through to the dead classic
			// endpoint either way.
			const threadMatch = String(_queriedRange.parent_id).match(/thread:([^:]+)$/);
			if (!threadMatch)
			{
				return Promise.resolve(MailJmap.emptyRowsResult());
			}
			return this.getThreadMemberRows(threadMatch[1], selectedFolder, !!_filters.filter2)
				.then((result) : any => this.shapeFetchResult(result, selectedFolder))
				.catch((e) => this.handleFetchRowsError(e, selectedFolder.split('::', 1)[0]));
		}
		const query : JmapGetRowsQuery = {
			selectedFolder,
			start: _queriedRange.start,
			num_rows: _queriedRange.num_rows,
			cat_id: _filters.cat_id,
			search: _filters.search,
			filter: _filters.filter,
			flagFilter: _filters.col_filter?.flagFilter,
			startdate: _filters.startdate,
			enddate: _filters.enddate,
			filter2: _filters.filter2,
			// doc/ai/projects/mail-threaded-view.md, Phase 1 UI toggle - _filters.threaded arrives
			// as the same '1'/'' string convention as filter2 (MailApp.toggleThreaded()), coerced
			// to a real boolean here since JmapGetRowsQuery declares it as one
			threaded: !!_filters.threaded,
			// same '1'/'' string convention as filter2/threaded (MailApp.toggleUnseenFirst())
			unseenFirst: !!_filters.unseenFirst,
		};
		// sort is only split into order/sort strings server-side (Nextmatch.php), still a
		// {id, asc} object at this point - same normalisation buildSort() expects as input
		if (_filters.sort && typeof _filters.sort === 'object')
		{
			query.order = _filters.sort.id;
			query.sort = _filters.sort.asc ? 'ASC' : 'DESC';
		}

		return this.getRows(query).then((result) : any => this.shapeFetchResult(result, selectedFolder))
			.catch((e) => this.handleFetchRowsError(e, selectedFolder.split('::', 1)[0]));
	}

	/**
	 * Turn a getRows()/getThreadMemberRows() result into the shape egw.dataFetch() expects, shared
	 * by fetchRows()'s normal-list and thread-expand (`_queriedRange.parent_id`) branches.
	 */
	private shapeFetchResult(result : { rows : any[], total : number } | null, selectedFolder : string) : any
	{
		if (!result)
		{
			// account genuinely not reachable/JMAP-eligible right now (see
			// ensureToken()/getRows() docblocks) - there is no working classic fallback
			// anymore (see ProfileHandler::jmapBootstrap()'s own docblock: "the client
			// surfaces this as an error"), so say so instead of silently rendering an empty
			// grid with no explanation - ensureToken() itself already triggered popupCheckCert()
			this.egw.message(this.egw.lang('Connection could not be established, use the wizard to check why!'), 'error');
			return MailJmap.emptyRowsResult();
		}
		this.enablePushOnce(selectedFolder);
		this.syncAutorefresh(selectedFolder);
		const data : Record<string, any> = {};
		result.rows.forEach((row) => data[row.row_id] = row);

		return {
			order: result.rows.map((row) => row.row_id),
			data,
			total: result.total,
			lastModification: Math.floor(Date.now() / 1000),
			readonlys: {},
		};
	}

	/** Shared fetchRows() rejection handler - see shapeFetchResult()'s docblock. */
	private handleFetchRowsError(e : any, profileID : string) : any
	{
		const message = e instanceof JmapUserError ? e.message : describeJmapError(e);
		if (!message)
		{
			// see VISIBILITY_RESUME_GRACE_MS's own docblock - stay quiet, the next autorefresh
			// poll (or a user action) will just retry
			if (Date.now() - this.recentlyResumedVisibilityAt < MailJmap.VISIBILITY_RESUME_GRACE_MS)
			{
				console.warn('MailJmap.fetchRows(): failed shortly after this tab regained visibility - treating as a transient resume hiccup, not opening the account wizard', e);
				return MailJmap.emptyRowsResult();
			}
			// a genuine "couldn't even talk to the server" failure, not a real JMAP/business
			// error with its own actionable message - see popupCheckCert()'s docblock
			this.popupCheckCert(profileID, this.checkCertTypeFor(profileID), e);
		}
		this.egw.message(message || this.egw.lang('Connection could not be established, use the wizard to check why!'), 'error');
		console.error('MailJmap.fetchRows(): failed, resolving as an empty result', e);
		return MailJmap.emptyRowsResult();
	}

	/**
	 * Fire-and-forget (re-)enable client-side WS push for $selectedFolder's account, at most once
	 * per profile per JMAP-token lifetime (reset by ensureToken() whenever it gets a fresh token).
	 *
	 * Only does anything when token.enableWsPush is true (Api\Json\Push::onlyFallback(), see
	 * ProfileHandler::jmapBootstrap()) - i.e. no working push-server for this instance (e.g. shared
	 * hosting with no push-server process), so it's worth trying client-side JMAP push over the
	 * same WebSocket connection already used for requests instead. No regression risk either way:
	 * if this browser's WebSocket doesn't connect, the account had no working push before this
	 * either.
	 *
	 * The classic server-side path (Stalwart's native JMAP push subscriptions, or plain
	 * IMAP/Dovecot's mailbox-metadata push token registration) needs no client-side trigger at
	 * all - ProfileHandler::jmapBootstrap() calls it directly, server-side, whenever it's not
	 * relying on this WS path instead.
	 */
	private enablePushOnce(selectedFolder : string) : void
	{
		const profileID = selectedFolder.split('::', 1)[0];
		const token = this.tokens[profileID];
		// a real JMAP account always registers: its unread counters are kept current from the
		// StateChange frames, independent of which way row updates arrive (see processWsPushStates())
		if (this.pushEnabled[profileID] || !token || !token.enableWsPush && token.isLocal)
		{
			return;
		}
		this.pushEnabled[profileID] = true;
		this.enableWsPush(profileID).catch((e) =>
		{
			console.error('MailJmap.enablePushOnce(): client-side WS push setup failed', e);
			delete this.pushEnabled[profileID];
		});
	}

	/**
	 * Keep the row list's Et2Nextmatch autorefresh timer in sync with whether $selectedFolder's
	 * OWN mail server supports push - NOT to be confused with egw.pushAvailable() (whether
	 * EGroupware itself has a working push-server/fallback at the installation level, a
	 * completely different, general-framework concern). Deliberately re-evaluated on every single
	 * row fetch (same granularity the classic, now-removed mail_ui::get_rows() used, see git
	 * history/doc/ai memory) rather than once at bootstrap - the ONE Et2Nextmatch instance is
	 * shared across every account the user switches between, some of which may support push and
	 * some not.
	 *
	 * A mail server "supports push" here via either of the two distinct transports
	 * ProfileHandler::jmapBootstrap() already establishes per account: the classic server-relayed
	 * JMAP/IMAP push subscription (token.pushAvailable, set from
	 * Api\Mail\Imap\PushIface::pushAvailable() - for plain IMAP that's the admin-configured
	 * "imap_hosts_with_push" allowlist, since there's no way to detect IMAP push support
	 * otherwise), or this account's own client-side WS connection directly to a real JMAP server
	 * (token.enableWsPush, only reached at all when the *installation* has no working push-server,
	 * Api\Json\Push::onlyFallback()). token.enableWsPush is deliberately trusted only for a real
	 * JMAP/Stalwart account (!token.isLocal) - it is set installation-wide, independent of any one
	 * account's own server, but a plain IMAP/local-shim account's JMAP session never advertises a
	 * websocket capability at all (see the client constructor's transformWebSocketUrl() docblock),
	 * so the connection this would rely on never actually opens for one; trusting it there would
	 * wrongly disable autorefresh even for an IMAP server that was never on the admin's allowlist.
	 * jmapBootstrap() itself never even computes token.pushAvailable when enableWsPush is true, so
	 * this can't double-count either way.
	 *
	 * Found live 2026-09-23 via a real customer forum report (help.egroupware.org, "26.9.20260922
	 * Ständiger reload vom Posteingang" - many users hit high CPU/constant visible reloads): this
	 * whole mechanism existed in the classic server-rendered nextmatch (commits 9a005ab7c0/
	 * 6bd87cafb5, 2020) but was silently dropped when mail_ui::get_rows() was removed during the
	 * full client-side JMAP migration - confirmed by a dangling, now-orphaned docblock comment
	 * that used to sit directly above the deleted method, still present in app.ts's checkET2().
	 */
	private syncAutorefresh(selectedFolder : string) : void
	{
		const profileID = selectedFolder.split('::', 1)[0];
		const token = this.tokens[profileID];
		const disable = !!(token && ((token.enableWsPush && !token.isLocal) || token.pushAvailable));
		const nm : any = this.app.et2?.getWidgetById(this.app.nm_index);
		if (!nm || nm.settings?.disable_autorefresh === disable)
		{
			return;
		}
		nm.settings.disable_autorefresh = disable;
	}

	/**
	 * Register for JMAP push over the WebSocket transport (RFC 8887, JamWebSocketClient.onPush()) -
	 * only ever called when enablePushOnce() found token.enableWsPush true. Never fires if this
	 * profile's client never actually connects over WebSocket (see JamWebSocketClient's own
	 * transport-fallback design) - a callback registered while stuck on HTTP just never gets called.
	 */
	private async enableWsPush(profileID : string) : Promise<void>
	{
		const token = this.tokens[profileID];
		const client = this.clients[profileID];
		if (!token || !client)
		{
			return;
		}
		// Seed a baseline state before registering the callback, so the first real StateChange has
		// something to diff against - Foo/get's "state" reflects the current server-side state for
		// that type regardless of which (if any) ids were actually requested, so an empty ids list
		// is a cheap way to get it with no data transferred. Mirrors Api\Mail\Imap\Jmap::enablePush()
		// calling getStates() upfront, for the same reason. Only needed to build row updates from
		// the changes (token.enableWsPush), the unread counters keep their own baseline.
		if (token.enableWsPush)
		{
			const [{emailState, mailboxState}] = await client.requestMany((t: any) => ({
				emailState: t.Email.get({accountId: token.accountId, ids: []}),
				mailboxState: t.Mailbox.get({accountId: token.accountId, ids: []})
			}));
			this.wsPushStates[profileID] = {
				[token.accountId]: {
					Email: emailState.state,
					Mailbox: mailboxState.state
				}
			};
		}

		client.onPush((change : StateChange) => this.handleWsPush(profileID, change));
	}

	/** client.onPush() callback - fans out one StateChange frame's "changed" map by JMAP accountId. */
	private handleWsPush(profileID : string, change : StateChange) : void
	{
		Object.entries(change.changed || {}).forEach(([accountId, states]) =>
		{
			this.processWsPushStates(profileID, accountId, states as Record<string, string>).catch((e) =>
				console.error('MailJmap.handleWsPush(): failed to process a push notification', e));
		});
	}

	/**
	 * Diff a StateChange's new per-dataType states against the last known baseline, and - if
	 * anything actually changed since then - fetch and apply the delta. Updates the baseline
	 * unconditionally (even when there's nothing to diff against yet, or nothing changed), so a
	 * missing baseline only ever costs one skipped StateChange, never a stuck/repeated one.
	 */
	private async processWsPushStates(profileID : string, accountId : string, states : Record<string, string>) : Promise<void>
	{
		const client = this.clients[profileID];
		if (!client)
		{
			return;
		}
		// The unread counters of a real JMAP account follow every change of the Mailbox state,
		// unless it is the very state the badges already show (eg. our own change, whose counters
		// came along with its answer). A StateChange without one - flagging a message changes
		// just the Email state - has nothing to tell: asking what changed since the Mailbox state
		// we have would return nothing.
		if ('Mailbox' in states && states.Mailbox !== this.counterSync[profileID]?.states[accountId])
		{
			this.requestCounterSync(profileID);
		}
		// Row updates and new-mail notifications are only built here without a working push-server
		// (see enablePushOnce()), otherwise they arrive server-relayed and would show up twice.
		if (!this.tokens[profileID]?.enableWsPush)
		{
			return;
		}
		const accountStates = this.wsPushStates[profileID] ??= {};
		const known = accountStates[accountId] ??= {};

		const sinceStates : Record<string, string> = {};
		Object.entries(states).forEach(([dataType, newState]) =>
		{
			// same scope as pushDataTypes passed to JamWebSocketClient above - Thread/Identity/... are
			// never subscribed to, but a defensive check costs nothing if the server ever sends one
			if (dataType !== 'Email' && dataType !== 'Mailbox')
			{
				return;
			}
			if (known[dataType] && known[dataType] !== newState)
			{
				sinceStates[dataType] = known[dataType];
			}
			known[dataType] = newState;
		});
		if (!Object.keys(sinceStates).length)
		{
			return;
		}

		const pushPayload = await this.buildWsPushPayload(client, profileID, accountId, sinceStates);
		pushPayload.forEach((pushData) => this.app.push(pushData));
	}

	/**
	 * Does the browser itself keep the folder-tree's unread counters of $profileID current?
	 *
	 * True for a real JMAP account whose last counter sync worked. MailApp then ignores the
	 * counters of server-relayed pushes for it: they took a longer way and could bring back
	 * an older value. Never true for an IMAP account, their counters work as they always did.
	 */
	countersManaged(profileID: string): boolean
	{
		return this.tokens[profileID]?.isLocal === false && !this.counterSync[profileID]?.failed;
	}

	/**
	 * Bring the folder-tree's unread counters of a real JMAP account up to date, directly from
	 * the JMAP server (see syncCounters()). A no-op for every other account.
	 *
	 * Safe to call as often as something might have changed them: only one sync runs at a time
	 * per profile, and calls made meanwhile are answered by a single further run afterwards.
	 * As each run continues from the Mailbox state the last one ended on, a result can never be
	 * applied out of order.
	 *
	 * Called because something changed, without $since:
	 * - for a JMAP StateChange push (processWsPushStates()),
	 * - after we changed messages ourselves, unless the counters came along with the answer
	 *   already (counterBatch(), used by updateKeywords() and destroyIds()).
	 *
	 * Called just to be sure the counters are current, with $since - no reason to ask the server
	 * again, if a sync is under way or was done in the meantime:
	 * - when the first page of a message list is fetched (getRows()),
	 * - when the tab becomes visible again, and if nothing else did for COUNTER_SYNC_MAX_AGE_MS
	 *   (syncCountersIfDue()),
	 * - by MailApp.queueRefreshFolderList(), instead of the server request an IMAP account needs.
	 *
	 * @param since ms epoch: do nothing, if a sync is running or finished since then
	 * @return resolves once the counters are current, never rejects
	 */
	requestCounterSync(profileID: string, since?: number): Promise<void>
	{
		if (this.tokens[profileID]?.isLocal !== false)
		{
			return Promise.resolve();
		}
		const sync = this.counterSync[profileID] ??=
			{states: {}, mailboxes: {}, running: null, again: false, failed: false, finished: 0};
		if (since !== undefined && (sync.running || sync.finished >= since))
		{
			return sync.running ?? Promise.resolve();
		}
		if (sync.running)
		{
			sync.again = true;
			return sync.running;
		}
		const run = async() =>
		{
			do
			{
				sync.again = false;
				try
				{
					await this.syncCounters(profileID, sync);
					sync.failed = false;
				}
				catch (e)
				{
					if (!sync.failed)
					{
						console.warn('MailJmap.requestCounterSync(): failed, using the pushed unread counters until it works again', e);
					}
					sync.failed = true;
				}
				sync.finished = Date.now();
			}
			while (sync.again);
		};
		return sync.running = run().finally(() => sync.running = null);
	}

	/**
	 * Sync the unread counters of every real JMAP account whose last sync is older than $maxAge
	 *
	 * The safety net under the push: a StateChange which never arrives (connection silently
	 * stalled, or no WebSocket at all) leaves a badge wrong for COUNTER_SYNC_MAX_AGE_MS at most.
	 * Costs one tiny request per account, and only while the tab is visible - a hidden tab catches
	 * up the moment it's shown again (see the visibilitychange listener in the constructor).
	 *
	 * @param maxAge in ms, defaults to what's due by the next timer tick
	 */
	private syncCountersIfDue(maxAge: number = MailJmap.COUNTER_SYNC_MAX_AGE_MS * 3 / 4): void
	{
		if (document.hidden)
		{
			return;
		}
		Object.keys(this.tokens).forEach((profileID) =>
		{
			if (Date.now() - (this.counterSync[profileID]?.finished ?? 0) >= maxAge)
			{
				this.requestCounterSync(profileID, Date.now());
			}
		});
	}

	/**
	 * One counter sync: ask the JMAP server what changed since the Mailbox state the badges show,
	 * and set the new unread counts on the folder-tree.
	 *
	 * Only mailboxes with a loaded folder-tree node matter, everything else gets its count when its
	 * level is loaded. The folders of a shared account live in the same tree, but are a JMAP
	 * account of their own with their own state, so each account is asked separately.
	 *
	 * @throws if the profile's own account could not be synced
	 */
	private async syncCounters(profileID: string, sync: CounterSyncState): Promise<void>
	{
		const token = this.tokens[profileID];
		const client = this.clients[profileID];
		const accounts = this.counterNodes(profileID);
		if (!token || !client || !Object.keys(accounts).length)
		{
			return;
		}
		// from now on we want to hear about changes, not only once a folder of this account is viewed
		this.enablePushOnce(profileID);

		const status: Record<string, number> = {};
		await Promise.all(Object.entries(accounts).map(async([accountId, mailboxes]) =>
		{
			const startState = sync.states[accountId];
			try
			{
				const {state, counts} = await this.fetchCounters(client, accountId,
					MailJmap.counterDeltaState(sync, accountId, mailboxes));
				// A change of ours brought its counters along meanwhile (counterBatch()), ours might
				// be older than these: drop them, and look again unless they are of the very same state.
				if (sync.states[accountId] !== startState)
				{
					sync.again ||= sync.states[accountId] !== state;
					return;
				}
				sync.states[accountId] = state;
				sync.mailboxes[accountId] = new Set(Object.keys(mailboxes));
				Object.entries(counts).forEach(([mailboxId, unread]) =>
				{
					if (mailboxes[mailboxId])
					{
						status[mailboxes[mailboxId]] = unread;
					}
				});
			}
			catch (e)
			{
				delete sync.states[accountId];
				delete sync.mailboxes[accountId];
				if (accountId === token.accountId)
				{
					throw e;
				}
				// a shared account we (no longer) have access to must not stop our own counters
				console.warn('MailJmap.syncCounters(): failed for shared account ' + accountId, e);
			}
		}));
		if (Object.keys(status).length)
		{
			this.app.setFolderStatus?.(status);
		}
	}

	/**
	 * The loaded folder-tree nodes of a profile which stand for a mailbox, by the JMAP account
	 * owning it: the folders of a shared account live in the same tree, their node carries its
	 * accountId (decodeSharedMailboxId()).
	 *
	 * @return JMAP accountId -> Mailbox id -> id of its folder-tree node
	 */
	private counterNodes(profileID: string): Record<string, Record<string, string>>
	{
		const token = this.tokens[profileID];
		const nodes: Record<string, string> = this.app.folderNodesByJmapId?.(profileID) ?? {};
		const accounts: Record<string, Record<string, string>> = {};
		Object.entries(token ? nodes : {}).forEach(([jmapId, node]) =>
		{
			const decoded = MailJmap.decodeSharedMailboxId(jmapId);
			// the "shared accounts" placeholder nodes are no mailboxes
			if (decoded ? !decoded.mailboxId : jmapId.startsWith(MailJmap.SHARED_ACCOUNTS_ROOT_ID))
			{
				return;
			}
			(accounts[decoded?.accountId ?? token.accountId] ??= {})[decoded?.mailboxId ?? jmapId] = node;
		});
		return accounts;
	}

	/**
	 * The Mailbox state to ask for changes since - or undefined, if all counts are needed.
	 *
	 * A node which appeared since the last sync got its count from its own, independent request:
	 * a delta from our older state says nothing reliable about it, so everything is asked for once.
	 *
	 * @param mailboxes Mailbox id -> folder-tree node of this account, see counterNodes()
	 */
	private static counterDeltaState(sync: CounterSyncState, accountId: string,
		mailboxes: Record<string, string>): string | undefined
	{
		const known = sync.mailboxes[accountId];
		return known && Object.keys(mailboxes).every(id => known.has(id)) ? sync.states[accountId] : undefined;
	}

	/**
	 * Let a request which changes messages bring the changed unread counters along, instead of
	 * asking for them in a request of its own afterwards (requestCounterSync()) - every flag
	 * change, move or delete would otherwise cost the JMAP server one or two further requests.
	 *
	 * The counter calls are optional calls of the batch (RetryableRequestOptions.optionalCalls):
	 * should they fail, the batch still succeeds, just without counters. A change which worked
	 * is never reported as failed because of them.
	 *
	 * Usage: add calls(t) to the batch, pass options, and hand all results to apply(). If there
	 * is no batch to use, or apply() returns false, call requestCounterSync() instead.
	 *
	 * @return null if the counters can not come along: no real JMAP account, nothing synced yet
	 *	to continue from, or not on the WebSocket (optional calls only exist there)
	 */
	private counterBatch(profileID: string, accountId: string): {
		calls: (t: any) => Record<string, any>,
		options: RetryableRequestOptions,
		apply: (results: Record<string, any>) => boolean,
	} | null
	{
		const sync = this.counterSync[profileID];
		const sinceState = sync && MailJmap.counterDeltaState(sync, accountId, this.counterNodes(profileID)[accountId] ?? {});
		if (!sinceState || this.tokens[profileID]?.isLocal !== false || this.clients[profileID]?.transport !== 'websocket')
		{
			return null;
		}
		const properties = ['id', 'unreadEmails'];
		return {
			calls: (t) =>
			{
				const counterChanges = t.Mailbox.changes({accountId, sinceState});
				return {
					counterChanges,
					countersCreated: t.Mailbox.get({accountId, ids: counterChanges.$ref('/created'), properties}),
					countersUpdated: t.Mailbox.get({accountId, ids: counterChanges.$ref('/updated'), properties}),
				};
			},
			options: {optionalCalls: ['counterChanges', 'countersCreated', 'countersUpdated']},
			apply: ({counterChanges, countersCreated, countersUpdated}) =>
			{
				// no (complete) answer, or the badges moved on from the state we asked about meanwhile
				if (!counterChanges || !countersCreated || !countersUpdated || counterChanges.hasMoreChanges ||
					sync.states[accountId] !== sinceState)
				{
					return false;
				}
				sync.states[accountId] = counterChanges.newState;
				sync.finished = Date.now();
				const mailboxes = this.counterNodes(profileID)[accountId] ?? {};
				const status: Record<string, number> = {};
				[...countersCreated.list, ...countersUpdated.list].forEach((mailbox) =>
				{
					if (mailboxes[mailbox.id])
					{
						status[mailboxes[mailbox.id]] = mailbox.unreadEmails || 0;
					}
				});
				if (Object.keys(status).length)
				{
					this.app.setFolderStatus?.(status);
				}
				return true;
			},
		};
	}

	/**
	 * Fetch the unread counts of one JMAP account: only the ones changed since $sinceState,
	 * or all of them without one, or if the server can not tell what changed since then.
	 *
	 * @return state the Mailbox state the counts are from, counts unread emails by Mailbox id
	 */
	private async fetchCounters(client: JamWebSocketClient, accountId: string, sinceState?: string):
		Promise<{ state: string, counts: Record<string, number> }>
	{
		const properties = ['id', 'unreadEmails'];
		const counts: Record<string, number> = {};
		const add = (list?: any[]) => (list || []).forEach(mailbox => counts[mailbox.id] = mailbox.unreadEmails || 0);
		try
		{
			// more than a few rounds of "hasMoreChanges" are no small delta anymore
			for (let round = 0; sinceState && round < 5; round++)
			{
				const [{changes, created, updated}] = await client.requestMany((t: any) =>
				{
					const changes = t.Mailbox.changes({accountId, sinceState});
					return {
						changes,
						created: t.Mailbox.get({accountId, ids: changes.$ref('/created'), properties}),
						updated: t.Mailbox.get({accountId, ids: changes.$ref('/updated'), properties}),
					};
				});
				add(created?.list);
				add(updated?.list);
				sinceState = changes.newState;
				if (!changes.hasMoreChanges)
				{
					return {state: sinceState, counts};
				}
			}
		}
		catch (e)
		{
			// "cannotCalculateChanges", or anything else going wrong with the delta:
			// the full list below either works, or reports the real problem
		}
		const [{mailboxes}] = await client.requestMany((t: any) => ({
			mailboxes: t.Mailbox.get({accountId, properties}),
		}));
		add(mailboxes.list);
		return {state: mailboxes.state, counts};
	}

	/**
	 * JMAP Email/Mailbox changes -> classic egw_app.push() envelopes, client-side equivalent of
	 * Api\Mail\Imap\Jmap::pushCallback()'s "StateChange" case (which this deliberately mirrors
	 * property-for-property) - one requestMany() batch chaining {Email,Mailbox}/changes into
	 * {Email,Mailbox}/get via $ref(), same shape as Api\Mail\Jmap::getChanges().
	 *
	 * Deliberately uses this client's own native JMAP row-id shape
	 * (accountId::profileID::folderId::emailId, see messageReference()) for pushData.id, NOT the
	 * classic accountId::profileID::base64(folder)::uid shape pushCallback() builds server-side via
	 * emailId2uid() - this id is what NextMatch's nm.refresh() looks the row up by, and Stalwart rows
	 * are cached under the native JMAP shape (see mail-jmap-modernization.md's "Row-id scheme").
	 */
	private async buildWsPushPayload(client : JamWebSocketClient, profileID : string, accountId : string, sinceStates : Record<string, string>) : Promise<any[]>
	{
		// Deliberately no "destroyed" Foo/get call: a destroyed object can never be fetched (it
		// always resolves to notFound, never list - by JMAP semantics, not a Stalwart quirk), so
		// that $ref() would only ever resolve to an empty list even when it works. Worse, Stalwart
		// concretely rejects a *third* $ref() to the same preceding Foo/changes call with an
		// "invalidResultReference" error (confirmed live: /created and /updated resolve fine,
		// /destroyed doesn't) - and this client's all-or-nothing error handling (matching jmap-jam's
		// own, see JamWebSocketClient.requestMany()'s docblock) then rejects the *entire* batch,
		// silently breaking created/updated push too. Dropping the pointless destroyed call avoids
		// both problems; Api\Mail\Jmap::getChanges() has the same fundamental Email/get-on-destroyed
		// gap server-side (its lenient hand-rolled response parsing just doesn't throw on it).
		const [result] = await client.requestMany((t : any) =>
		{
			const calls : Record<string, any> = {};
			if (sinceStates.Mailbox)
			{
				const mailboxChanges = t.Mailbox.changes({accountId, sinceState: sinceStates.Mailbox});
				calls.mailboxChanges = mailboxChanges;
				calls.mailboxCreated = t.Mailbox.get({accountId, ids: mailboxChanges.$ref('/created')});
				calls.mailboxUpdated = t.Mailbox.get({accountId, ids: mailboxChanges.$ref('/updated')});
			}
			if (sinceStates.Email)
			{
				const emailChanges = t.Email.changes({accountId, sinceState: sinceStates.Email, maxChanges: 30});
				calls.emailChanges = emailChanges;
				calls.emailCreated = t.Email.get({
					accountId, ids: emailChanges.$ref('/created'),
					properties: ['id', 'mailboxIds', 'from', 'subject', 'preview', 'messageId']
				});
				calls.emailUpdated = t.Email.get({
					accountId, ids: emailChanges.$ref('/updated'),
					properties: ['id', 'mailboxIds', 'messageId', 'keywords']
				});
			}
			return calls;
		});

		const pushPayload : any[] = [];
		for (const [list, type] of [
			[result.mailboxCreated?.list, 'add'], [result.mailboxUpdated?.list, 'update']
		] as [any[] | undefined, string][])
		{
			for (const mailbox of list || [])
			{
				const pushData = await this.buildMailboxPush(client, profileID, accountId, mailbox, type);
				if (pushData)
				{
					pushPayload.push(pushData);
				}
			}
		}
		for (const [list, type] of [
			[result.emailCreated?.list, 'add'], [result.emailUpdated?.list, 'update']
		] as [any[] | undefined, string][])
		{
			for (const email of list || [])
			{
				const pushData = await this.buildEmailPush(client, profileID, accountId, email, type);
				if (pushData)
				{
					pushPayload.push(pushData);
				}
			}
		}
		// "destroyed" ids come straight from the *Changes responses already captured above (no
		// Foo/get - see this method's opening comment for why). A destroyed email's folder can
		// never be resolved via JMAP after the fact - MailApp.push() resolves it client-side
		// instead, via a wildcard egw.data search (email ids are unique per account), see
		// buildEmailDeletePush(). A destroyed mailbox's path, if this MailJmap instance ever
		// resolved it before, is already in folderPaths' cache; if not, nothing was ever
		// displayed for it to remove, so it's skipped.
		for (const emailId of result.emailChanges?.destroyed || [])
		{
			pushPayload.push(this.buildEmailDeletePush(profileID, emailId));
		}
		for (const folderId of result.mailboxChanges?.destroyed || [])
		{
			const folder = this.folderPaths[profileID]?.[folderId];
			if (folder)
			{
				pushPayload.push({
					app: 'mail',
					id: `${this.egw.user('account_id')}::${profileID}::${folderId}`,
					type: 'delete',
					acl: {folder}
				});
			}
		}
		return pushPayload;
	}

	/**
	 * Build a "delete" push envelope for a destroyed email whose folder is unknowable (see
	 * buildWsPushPayload()'s own comment for why) - the folderId segment is a literal "*"
	 * wildcard; MailApp.push() must resolve it via egw.dataRefreshUIDs() instead of an exact-match
	 * lookup, since email ids are unique per account. Shared by the WS path and (indirectly, same
	 * id shape) Api\Mail\Imap\Jmap::pushCallback()'s webhook equivalent.
	 */
	private buildEmailDeletePush(profileID : string, emailId : string) : any
	{
		return {
			app: 'mail',
			id: `${this.egw.user('account_id')}::${profileID}::*::${emailId}`,
			type: 'delete',
			acl: {}
		};
	}

	/** One Email/get result item -> a push() envelope - mirrors pushCallback()'s "email" switch branch. */
	private async buildEmailPush(client : JamWebSocketClient, profileID : string, accountId : string, email : any, type : string) : Promise<any | null>
	{
		const folderId = Object.keys(email.mailboxIds || {})[0];
		if (!folderId)
		{
			return null;
		}
		const folder = await this.folderId2path(client, profileID, accountId, folderId);
		if (folder === null)
		{
			return null;
		}
		const acl : Record<string, any> = {folder};
		switch (type)
		{
			case 'add':
				acl.event = 'MessageNew';
				acl.from = email.from?.[0] ? formatJmapAddress(email.from[0]) : undefined;
				acl.subject = email.subject;
				acl.snippet = (email.preview || '').trim();
				break;
			case 'update':
				// as with the classic path, we can't know the old flags - send the currently-set ones
				acl.event = 'Flags';
				acl.flags = Object.keys(email.keywords || {});
				// Email/changes has no per-folder scope - a plain "delete" in the UI moves the
				// message to Trash rather than destroying it, so this "update" case (not
				// buildEmailDeletePush()'s "destroyed" one) is what fires for it. folderId/folder
				// above only ever reflect the CURRENT (post-move) mailbox; send every mailbox this
				// email CURRENTLY belongs to so MailApp.push() (mail/js/app.ts) can drop any OTHER
				// cached copy of the row - mirrors Api\Mail\Imap\Jmap::pushCallback()'s
				// acl.mailboxIds (found live 2026-11-05: moving/deleting a single mail updated the
				// folder's unseen counter but left the row behind in the source folder's grid).
				acl.mailboxIds = Object.keys(email.mailboxIds || {});
				break;
			case 'delete':
				acl.event = 'MessageDeleted';
				break;
		}
		return {
			app: 'mail',
			// EGroupware's own numeric account_id, NOT the "accountId" param above - that one is
			// Stalwart's own opaque JMAP accountId (e.g. "b"), a different value entirely, and using
			// it here would silently mismatch every row cached by email2row() (see its row_id).
			id: `${this.egw.user('account_id')}::${profileID}::${folderId}::${email.id}`,
			type,
			acl
		};
	}

	/** One Mailbox/get result item -> a push() envelope - mirrors pushCallback()'s "mailbox" switch branch. */
	private async buildMailboxPush(client : JamWebSocketClient, profileID : string, accountId : string, mailbox : any, type : string) : Promise<any | null>
	{
		const folder = await this.folderId2path(client, profileID, accountId, mailbox.id);
		if (folder === null)
		{
			return null;
		}
		const acl : Record<string, any> = {folder};
		if (type === 'update')
		{
			acl.unseen = mailbox.unreadEmails;
		}
		return {
			app: 'mail',
			// see buildEmailPush()'s comment: EGroupware's account_id, not the JMAP accountId param
			id: `${this.egw.user('account_id')}::${profileID}::${mailbox.id}`,
			type,
			acl
		};
	}

	/**
	 * Resolve a JMAP Mailbox id to its full "/"-joined path (e.g. "INBOX/Sub") - client-side
	 * equivalent of Api\Mail\Jmap::folderId2path(), same batched-Mailbox/get-chain-via-$ref()
	 * approach (4 ancestor levels per requestMany() round trip, looping for anything deeper),
	 * cached per profile for this MailJmap instance's lifetime. Returns null if the folder is gone
	 * by the time this resolves (a real race for a "destroyed" push item - see buildEmailPush()/
	 * buildMailboxPush() callers, which just drop that one item rather than push a broken envelope).
	 */
	private async folderId2path(client : JamWebSocketClient, profileID : string, accountId : string, folderId : string) : Promise<string | null>
	{
		const cache = this.folderPaths[profileID] ??= {};
		if (cache[folderId])
		{
			return cache[folderId];
		}

		// One Mailbox/get per ancestor level rather than jmap-jam's $ref() batching: $ref() resolves
		// a JSON pointer to a single scalar (here, the parent's own id) into the *value* of the next
		// call's "ids" argument, but Mailbox/get's ids must be an array - there's no JSON-pointer-only
		// way to wrap a resolved scalar back into a one-element array, so batching this walk into one
		// round trip isn't actually expressible via $ref(). Not worth the round-trip cost of a
		// deeper batched-ref scheme either: this only runs on push events, aggressively cached below.
		const parts : string[] = [];
		let id : string | null = folderId;
		while (id)
		{
			const [{list}] = await client.request(["Mailbox/get", {accountId, ids: [id], properties: ['parentId', 'name']}]);
			const mailbox = list?.[0];
			if (!mailbox)
			{
				break;	// folder no longer exists (a genuine race for a "destroyed" push item)
			}
			parts.push(parts.length === 0 && mailbox.name.toLowerCase() === 'inbox' ? 'INBOX' : mailbox.name);
			id = mailbox.parentId || null;
		}
		if (!parts.length)
		{
			return null;
		}
		return cache[folderId] = parts.reverse().join('/');
	}

	/**
	 * Rows a caller has patched into the egw data cache with a guess it is confident about ahead of confirmation.
	 * Keyed by storage uid (toStorageUid()), valued with Date.now() at the time of marking
	 * see markOptimistic().
	 *
	 * The guess is echoed back once and then trusted.
	 * That write's own success/failure is the real signal,
	 * and on failure it calls refreshRows() - an unmarked, genuinely fetching refresh.
	 *
	 * Markers expire because consumption is not guaranteed:
	 * Et2NextmatchDataProvider may fold our refresh into an in-flight one for the same row and never call us.
	 * Without the expiry, a leftover marker would make some later, genuine refresh
	 * (e.g. a push from another session) serve cached data instead of the server's real state.
	 */
	private optimisticRows = new Map<string, number>();

	/** How long an unconsumed markOptimistic() marker stays valid, ms - see optimisticRows. */
	private static readonly OPTIMISTIC_MAX_AGE = 1000;

	/**
	 * New mails a push announced, which the list is about to fetch: storage uid -> folder and time of the push.
	 *
	 * The push can arrive before the mail server shows the message to us, eg. when several mails are
	 * delivered within a few seconds. Only for such a mail is a "not found" worth asking again:
	 * for any other row it means the message is gone.
	 * An entry is removed by the fetch it was made for, whatever that fetch answers.
	 */
	private expectedNewMails = new Map<string, {folder : string, at : number}>();

	/** How long an expectNewMail() entry no fetch ever asked for is kept, ms */
	private static readonly EXPECTED_NEW_MAIL_MAX_AGE = 60000;

	/**
	 * Note that a push announced these new mails and the list fetches them next
	 *
	 * Should the mail server not have one of them yet, MailApp.retryMissingNewMail() asks once more.
	 *
	 * @param rowIds row id(s) as pushed, with or without the "mail::" prefix
	 * @param folder "<acc_id>::<folder path>" the mails were pushed for
	 */
	expectNewMail(rowIds : string | string[], folder : string) : void
	{
		const now = Date.now();
		this.expectedNewMails.forEach((expected, uid) =>
		{
			if (now - expected.at > MailJmap.EXPECTED_NEW_MAIL_MAX_AGE) this.expectedNewMails.delete(uid);
		});
		[].concat(rowIds).forEach(rowId => this.expectedNewMails.set(this.toStorageUid(rowId), {folder, at: now}));
	}

	/**
	 * The mail server does not have a message the list asked for: ask once more, if a push announced it as new
	 *
	 * The retry's own fetch finds no entry anymore, so a mail still missing then is given up.
	 */
	private retryExpectedNewMail(rowId : string) : void
	{
		const uid = this.toStorageUid(rowId);
		const expected = this.expectedNewMails.get(uid);
		if (expected && this.expectedNewMails.delete(uid))
		{
			this.app.retryMissingNewMail?.(rowId, expected.folder);
		}
	}

	/** refreshRows() deals in bare (un-prefixed) provider row ids - see toProviderRowId(). */
	private toStorageUid(rowId : string) : string
	{
		return rowId.startsWith('mail::') ? rowId : `mail::${rowId}`;
	}

	/**
	 * Mark a row's egw data cache entry as an unconfirmed optimistic guess:
	 * the refresh the caller fires next (nm.refresh([uid], UPDATE_IN_PLACE), see MailApp.patchRow()) then re-renders from the cache instead of doing a JMAP round-trip.
	 * See optimisticRows for why that guess is trusted rather than verified.
	 */
	markOptimistic(uid : string) : void
	{
		this.optimisticRows.set(this.toStorageUid(uid), Date.now());
	}

	/**
	 * Consume rowId's marker and return the guessed row data it vouches for.
	 * Returns null if the row was never marked, the marker expired, or the cache entry is gone.
	 * The marker is consumed either way, so it can never outlive the one refresh it was made for.
	 */
	private takeOptimistic(rowId : string) : any
	{
		const uid = this.toStorageUid(rowId);
		const markedAt = this.optimisticRows.get(uid);
		this.optimisticRows.delete(uid);
		return markedAt !== undefined && Date.now() - markedAt < MailJmap.OPTIMISTIC_MAX_AGE ?
			this.egw.dataGetUIDdata(uid)?.data ?? null : null;
	}

	/**
	 * Does the list already show the message with exactly these keywords?
	 *
	 * A push about changed flags of a real JMAP account names all keywords the message has now.
	 * For a change we made ourselves the row was patched before the server was even asked, so
	 * the push tells nothing new: MailApp.push() then skips the row refresh, which would cost the
	 * JMAP server an Email/get per flag change, per tab showing the folder.
	 *
	 * Compared as the flags a row is rendered from (keywordsToRowFlags()), as that is what both
	 * a fetched and a locally patched row carry. Any doubt answers false, and the row is fetched.
	 *
	 * @param rowId row id as pushed, with or without the "mail::" prefix
	 * @param keywords all keywords of the message, as pushed in acl.flags
	 * @return false too for an IMAP account, or a message not in the list
	 */
	rowShowsKeywords(rowId: string, keywords: string[]): boolean
	{
		try
		{
			if (this.tokens[this.messageReference(rowId).profileID]?.isLocal !== false)
			{
				return false;
			}
			const shown = this.egw.dataGetUIDdata(this.toStorageUid(rowId))?.data?.flags;
			if (!shown || !Array.isArray(keywords))
			{
				return false;
			}
			const pushed = this.keywordsToRowFlags(Object.fromEntries(keywords.map(keyword => [keyword, true]))).flags;
			const set = (flags: Record<string, any>) => Object.keys(flags).filter(flag => flags[flag]).sort().join(' ');
			return set(shown) === set(pushed);
		}
		catch (e)
		{
			return false;
		}
	}

	/**
	 * Handle NextMatch's single/multi-row refresh fetch
	 * (egw.dataRefreshUID(), fired after row actions like flag/delete and by push "update" events):
	 * a row carrying an optimistic guess (markOptimistic()) is echoed straight from the cache with no JMAP call,
	 * the rest are fetched via JMAP Email/get.
	 *
	 * @param fetchPreview matches getRows()'s "fetchPreview" behaviour:
	 *  only include the (comparatively expensive) message-body preview snippet
	 *  when the "Sneak preview in list" toggle (filter2 / mail.ShowDetails preference) is on.
	 *  Otherwise a row added or updated via this path
	 *  (e.g. a push 'add' held back while this tab wasn't active, then applied on return)
	 *  would show a snippet the user has explicitly turned off.
	 */
	private async refreshRows(rowIds : string[], fetchPreview : boolean) : Promise<any>
	{
		// Bare (un-prefixed) row ids as keys, like fetchRealRows():
		// dataFetch()'s parseServerResponse() prepends the storage prefix itself and would double-prefix.
		const data : Record<string, any> = {};
		const order : string[] = [];
		const fetchIds : string[] = [];
		for (const rowId of rowIds)
		{
			const guessed = this.takeOptimistic(rowId);
			if (guessed)
			{
				data[rowId] = guessed;
				order.push(rowId);
			}
			else
			{
				fetchIds.push(rowId);
			}
		}

		// Nothing optimistic - a plain fetch, passed straight through
		// (fetchRealRows() already resolves a real empty result and surfaces its own error message on failure).
		if (!order.length)
		{
			return this.fetchRealRows(fetchIds, fetchPreview);
		}

		if (fetchIds.length)
		{
			const fetched = await this.fetchRealRows(fetchIds, fetchPreview);
			if (fetched)
			{
				Object.assign(data, fetched.data);
				order.push(...fetched.order);
			}
		}

		return {
			order,
			data,
			total: order.length,
			lastModification: Math.floor(Date.now() / 1000),
			readonlys: {},
		};
	}

	/**
	 * The real JMAP Email/get round-trip refreshRows() uses for rows with no optimistic guess to echo -
	 * a reconciliation after a failed guess, a push notification from another session, or
	 * any other refresh with nothing already known locally.
	 *
	 * Rows JMAP no longer returns (deleted/moved) are simply left out of the result -
	 * dataFetch()'s parseServerResponse() already treats a requested-but-missing row as "gone"
	 * and removes it client-side.
	 *
	 * Resolves false on any error (row id from an unreachable/ineligible profile, network
	 * error) - dataFetch() then POSTs to ajax_get_rows, which resolves as an empty result
	 * (mail no longer registers a 'get_rows' callback), so the affected row(s) just don't
	 * get refreshed this time round rather than the whole fetch throwing.
	 *
	 * @param fetchPreview matches getRows()'s "fetchPreview" behaviour: only include the
	 *  (comparatively expensive) message-body preview snippet when the "Sneak preview in
	 *  list" toggle (filter2 / mail.ShowDetails preference) is on - otherwise a row added or
	 *  updated via this path (e.g. a push 'add' held back while this tab wasn't active, then
	 *  applied on return) would show a snippet the user has explicitly turned off.
	 */
	private async fetchRealRows(rowIds : string[], fetchPreview : boolean) : Promise<any>
	{
		try
		{
			// A malformed id (e.g. a folder id ending up here instead of a message row id - a
			// known, not yet root-caused issue, see feedback_et2nextmatch_mail_regression memory)
			// must not abort refreshing every OTHER row in the same batch - drop just that one
			const references : JmapMessageReference[] = [];
			const rowIdOf = new Map<JmapMessageReference, string>();
			for (const rowId of rowIds)
			{
				try
				{
					const reference = this.messageReference(rowId);
					references.push(reference);
					rowIdOf.set(reference, rowId);
				}
				catch (e)
				{
					console.warn('MailJmap.fetchRealRows(): dropping malformed row id', rowId);
				}
			}
			if (!references.length)
			{
				// nothing valid left to refresh - not an error, but still answer directly rather
				// than falling through to the dead classic ajax_get_rows endpoint (see
				// fetchRows()/emptyRowsResult())
				return MailJmap.emptyRowsResult();
			}
			const groups = this.groupReferences(references);

			const data : Record<string, any> = {};
			const order : string[] = [];

			await Promise.all(Object.values(groups).map(async(refs) =>
			{
				const profileID = refs[0].profileID;
				const token = await this.ensureToken(profileID);
				if (!token)
				{
					throw new Error(`MailJmap.fetchRealRows(): profile ${profileID} is not JMAP-eligible`);
				}
				const properties = [
					'id', 'keywords', 'size', 'receivedAt', 'sentAt', 'subject',
					'from', 'to', 'cc', 'bcc', 'hasAttachment', MailJmap.MDN_HEADER_PROPERTY, MailJmap.PRIORITY_HEADER_PROPERTY,
				MailJmap.CONTENT_TYPE_HEADER_PROPERTY,
				];
				if (fetchPreview)
				{
					properties.push('preview');
				}
				// refs[0].mailboxId may carry getRows()'s own shared-account row-id encoding (see
				// rowAccountId()'s own docblock) - decoded once per group (every ref in a group
				// shares the same profileID+mailboxId, see groupReferences()) so this refresh asks
				// for `emailId`/mailboxRole() under the message's REAL owning account, not just this
				// profile's own token.accountId (found live 2026-11-08 alongside fetchBody()'s
				// identical bug - a shared folder's rows silently refreshed into unrelated messages
				// from the viewer's own mailbox).
				const decoded = MailJmap.decodeSharedMailboxId(refs[0].mailboxId);
				const accountId = decoded?.accountId ?? token.accountId;
				const cacheProfileID = decoded ? profileID + '\u0000' + decoded.accountId : profileID;
				const args : any = {
					accountId,
					ids: refs.map(ref => ref.emailId),
					properties,
				};
				if (token.isLocal)
				{
					// our shim's ids are plain per-mailbox IMAP UIDs, not globally-unique
					// real-JMAP ids - a standalone Email/get (no preceding Email/query in this
					// request) needs this local-only extension to know which mailbox to look
					// in (see JmapShim::emailGet())
					args.mailboxId = refs[0].mailboxId;
				}
				const [[{emails}], role] = await Promise.all([
					this.clients[profileID].requestMany((t) => ({
						emails: t.Email.get(args) as any,
					})),
					this.mailboxRole(this.clients[profileID], accountId, cacheProfileID, decoded?.mailboxId ?? refs[0].mailboxId),
				]);
				const showRecipient = MailJmap.RECIPIENT_SHOWN_ROLES.includes(role as string);
				const byId : Record<string, any> = {};
				(emails.list || []).forEach((email : any) => byId[email.id] = email);
				refs.forEach(ref =>
				{
					const email = byId[ref.emailId];
					if (email)
					{
						const row = this.email2row(email, ref.profileID, ref.mailboxId, showRecipient);
						data[row.row_id] = row;
						order.push(row.row_id);
						this.expectedNewMails.delete(this.toStorageUid(rowIdOf.get(ref)));
					}
					else
					{
						// the server answered, and does not have this message
						this.retryExpectedNewMail(rowIdOf.get(ref));
					}
				});
			}));

			return {
				order,
				data,
				total: order.length,
				lastModification: Math.floor(Date.now() / 1000),
				readonlys: {},
			};
		}
		catch (e)
		{
			const message = e instanceof JmapUserError ? e.message : describeJmapError(e);
			this.egw.message(message || this.egw.lang('Unable to connect to the mail server'), 'error');
			console.error('MailJmap.fetchRealRows(): failed, resolving as an empty result', e);
			return MailJmap.emptyRowsResult();
		}
	}

	// message/attachment content-types that keep a message on the legacy server-side body path
	// (mail_ui::displayMessage() / get_load_email_data() / getdisplayableBody()) instead of the
	// fast client-side JMAP path below - see the plan's "Key findings" for why each needs to stay
	// server-side (S/MIME needs private key material server-side, TNEF decoding is a binary-format
	// library job, meeting invites render via calendar.calendar_uiforms::meeting()). The bare S/MIME
	// content-types (pkcs7-mime/pkcs7-signature) are NOT flat members of this set - isSmimeBareType()
	// below checks them separately, since (ticket #129111) they must be TOP-LEVEL ONLY, unlike every
	// member of this set, which stays recursive.
	// multipart/encrypted (PGP/MIME) is NOT in this set - Mailvelope decrypts entirely client-side
	// already and needs no server involvement at all, see findPgpPart()/fetchBody() below.
	// Bare "multipart/signed" is deliberately NOT in this flat set either (found live 2026-09-08,
	// ralf: "PGP signed messages are displayed red as unverified ... mistaken for a s/mime signed
	// message that does not verify") - RFC 1847 uses that exact same wrapper for RFC 3156's
	// PGP/MIME detached signature too (an application/pgp-signature 2nd sub-part instead of
	// S/MIME's application/(x-)pkcs7-signature), and this whole special-case path always routes
	// into ajax_resolveSpecialCaseBody() -> Api\Mail\Smime::resolveMessage() - which naturally
	// "fails to verify" ANY signature that isn't actually S/MIME. isSpecialCase() below only
	// special-cases a multipart/signed part whose OWN detached-signature sub-part is really S/MIME;
	// a PGP/MIME-signed message needs no special handling at all - it's plain, readable MIME
	// already, same as any other message (no verification UI exists for it client-side either way).
	private static readonly SPECIAL_CASE_TYPES = new Set([
		'text/calendar', 'application/ms-tnef',
	]);

	/** bare S/MIME content-type, either opaque-signed/encrypted or a detached signature on its own */
	private static isSmimeBareType(type : string) : boolean
	{
		return type === 'application/pkcs7-mime' || type === 'application/x-pkcs7-mime' ||
			MailJmap.isSmimeSignaturePart(type);
	}

	/**
	 * Cacheable Email/get, local shim only - never sent to a real JMAP server, which requires POST
	 * (RFC 8620 §3.3)
	 *
	 * jmap-jam's request()/requestMany() always POST, with no way to redirect the methodCalls into
	 * a URL query string, so this bypasses them entirely for this one call - sending methodCalls
	 * (and using, for parity/spec-shape) as GET query parameters instead, matching the GET branch
	 * mail/jmap.php now answers with Cache-Control/ETag headers. That lets the browser's own HTTP
	 * cache serve a previously viewed message's body without ever reaching jmap.php again - not an
	 * in-memory cache of our own (which would just grow forever across requests). Replicates only
	 * as much of jmap-jam's wire format/response demux (see its request-drafts.ts/helpers.ts) as
	 * this single, non-referenced call needs.
	 *
	 * The query string is built PHP http_build_query()-style (phpBuildQuery() below), not JSON -
	 * jmap.php reads it back via plain $_GET, no json_decode() needed - since a URL's length is
	 * bounded and JSON's quotes/braces/colons all cost 3 percent-encoded bytes each for no benefit
	 * here.
	 *
	 * @param client the profile's JamClient, only used here for its already-resolved session/apiUrl
	 * @param args Email/get args (accountId, ids, properties, ...)
	 * @param signal optional AbortSignal, same as the requestMany() path this replaces
	 * @return the raw Email/get result data ({accountId, list, notFound})
	 */
	private async emailGetViaCacheableGet(client : JamClient, args : any, signal? : AbortSignal) : Promise<any>
	{
		const {apiUrl} = await client.session;
		const methodCalls = [["Email/get", args, "emails"]];
		const using = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail"];
		const response = await fetch(apiUrl+'?'+this.phpBuildQuery({methodCalls, using}), {
			method: 'GET',
			headers: {Accept: 'application/json'},
			signal,
		});
		if (!response.ok)
		{
			throw await response.json().catch(() => response.statusText);
		}
		const {methodResponses} = await response.json();
		const found = (methodResponses || []).find((r : any) => r[2] === 'emails');
		if (!found)
		{
			throw new Error('Email/get: no matching response');
		}
		if (found[0] === 'error')
		{
			throw found[1];
		}
		return found[1];
	}

	/**
	 * PHP http_build_query()-equivalent query string, for emailGetViaCacheableGet() above
	 *
	 * A plain array of scalars uses PHP's bare "[]" (each occurrence just appends) - eg.
	 * using[]=urn1&using[]=urn2 - since nothing else needs to correlate with its index. An array
	 * containing objects/arrays (methodCalls: one triple per call) instead needs an explicit index
	 * per element - eg. methodCalls[0][0]=...&methodCalls[0][1][accountId]=... - so that a call's
	 * several fields land back together under the same $_GET['methodCalls'][0] on the PHP side:
	 * bare "[]" allocates a fresh top-level index on EVERY occurrence, even for sibling keys of the
	 * same element, so eg. "a[][b]=1&a[][c]=2" parses back as two separate entries, not one {b,c}.
	 *
	 * @param params
	 * @return the query string, without a leading "?"
	 */
	private phpBuildQuery(params : Record<string, any>) : string
	{
		return Object.entries(params).flatMap(([key, value]) => this.phpQueryParts(value, key)).join('&');
	}

	/** Recursive helper for phpBuildQuery() - one PHP-style bracket key per scalar leaf value */
	private phpQueryParts(value : any, prefix : string) : string[]
	{
		if (Array.isArray(value))
		{
			const scalarList = value.every((v) => v === null || typeof v !== 'object');
			return value.flatMap((v, i) => this.phpQueryParts(v, scalarList ? `${prefix}[]` : `${prefix}[${i}]`));
		}
		if (value !== null && typeof value === 'object')
		{
			return Object.entries(value).flatMap(([k, v]) => this.phpQueryParts(v, `${prefix}[${k}]`));
		}
		if (typeof value === 'boolean')
		{
			value = value ? 1 : 0;
		}
		return [`${encodeURIComponent(prefix)}=${encodeURIComponent(String(value))}`];
	}

	/**
	 * Fetch and assemble one message's body directly via JMAP (Stalwart, or the local IMAP shim)
	 *
	 * Fetches bodyStructure/textBody/htmlBody/attachments/bodyValues in one optimistic round trip
	 * (fetchAllBodyValues) and inspects the returned structure for the special cases above -
	 * discarding the fetched bodyValues and returning {special:true} if found, so the caller
	 * (app.ts) falls back to the existing server-rendered iframe unchanged. Never throws - any
	 * failure (unreachable profile, network error) also resolves {special:true}, for the same
	 * fallback reason.
	 */
	async fetchBody(rowId: string, htmlOptions?: string, signal?: AbortSignal, passphrase?: string, passExpMinutes?: number): Promise<JmapBodyResult>
	{
		try
		{
			const ref = this.messageReference(rowId);
			const token = await this.ensureToken(ref.profileID);
			if (!token)
			{
				return {special: true};
			}
			// see rowAccountId()'s own docblock - a shared-account folder's row must be fetched
			// under its REAL owning account, never just this profile's own token.accountId
			const accountId = MailJmap.rowAccountId(token, ref.mailboxId);
			const args : any = {
				accountId,
				ids: [ref.emailId],
				properties: ['bodyStructure', 'textBody', 'htmlBody', 'attachments', 'bodyValues'],
				fetchAllBodyValues: true,
			};
			if (token.isLocal)
			{
				args.mailboxId = ref.mailboxId;
			}
			// the local shim's body content is immutable per uid/part, so route it through a plain
			// GET (see emailGetViaCacheableGet()'s docblock) instead of jmap-jam's usual POST -
			// lets the browser's own HTTP cache serve a re-opened message without hitting jmap.php
			// again at all. A real JMAP server (Stalwart) always requires POST, so keep using
			// jmap-jam's requestMany() there unchanged.
			const emails = token.isLocal ?
				await this.emailGetViaCacheableGet(this.clients[ref.profileID], args, signal) :
				(await this.clients[ref.profileID].requestMany((t) => ({
					emails: t.Email.get(args) as any,
				}), signal ? {fetchInit: {signal}} : undefined))[0].emails;
			const email = (emails.list || [])[0];
			if (!email)
			{
				return {special: true};
			}
			this.pgpEncryptedCache[rowId] = !!this.findPgpPart(email.bodyStructure);
			this.touchPgpCache(rowId);
			if (this.isSpecialCase(email.bodyStructure) || this.isBareAttachmentBody(email.bodyStructure))
			{
				// S/MIME/TNEF/bare: rendering is 100% server-side either way (private key material,
				// binary-format decoding, or just structureToHtml()'s own bare-content data: URI
				// embed for the "bare" case) - mail.EGroupware\\Mail\\Ui.ajax_resolveSpecialCaseBody()
				// is the lean JSON counterpart of the classic full-page iframe fallback
				// (MessageDisplayHandler::tryJmapNativeSpecialCase()), reusing the exact same
				// resolveSmime()/resolveTnef()/resolveBare() primitives. This now works correctly for
				// a mail:share-shared mailbox's row too (ticket #129111, case 1): rowId's own folder
				// segment still carries the client-only shared-account encoding
				// (decodeSharedMailboxId()'s own docblock), and Api\Mail::splitRowID() ->
				// Imap\Jmap::splitRowID() decodes that into RowIdParts' 'accountId' server-side,
				// threaded through from there into emailGet()/downloadBlob() - previously it was
				// decoded only far enough to resolve 'folder' (for the path alone), discarded before
				// ever reaching the actual body-fetching calls, which then silently looked in the
				// VIEWER's own account and found nothing. Returns null for anything it
				// can't handle (meeting invites/text-calendar - unrelated to S/MIME/TNEF/bare and
				// never routed here server-side either, JMAP unreachable, ...), in which case this
				// falls back to the classic iframe load exactly as before. A still-needed passphrase
				// throws JmapSmimePassphraseError instead (2026-09-01 follow-up: the classic fallback
				// pays the exact "20s timeout, empty response" raw-IMAP-EMAILID-search cost this whole
				// path exists to avoid for a Stalwart row, so it's not actually usable as a
				// passphrase-prompt fallback) - caller shows its own dialog and retries with the
				// passphrase, same as the send-side flow.
				const resolved = await this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_resolveSpecialCaseBody',
					[rowId, htmlOptions || '', passphrase || '', passExpMinutes ?? null]);
				if (resolved?.needsPassphrase)
				{
					// Smime::resolveMessage() throws the exact same "Authentication failure!" message
					// whether no passphrase was ever tried or a wrong one was given - no distinction.
					// Classic's own smimePassphraseFormHtml() papers over this by showing a fixed,
					// neutral message on the dialog itself rather than the raw exception text - found
					// live 2026-09-01 (ralf: "I did not enter a passphrase, just clicked on the
					// encrypted mail" and still saw "Authentication failure!", confusingly implying a
					// failed attempt that never happened). Mirrored here: only show the server's own
					// message on an actual RETRY (this call was given a passphrase and it still
					// failed) - the first-ever prompt (no passphrase attempted yet) always gets the
					// neutral wording instead.
					throw new JmapSmimePassphraseError(passphrase ?
						(resolved.message || this.egw.lang('You need to enter your S/MIME passphrase to view this message.')) :
						this.egw.lang('This message is smime encrypted and password protected.'));
				}
				if (!resolved)
				{
					return {special: true};
				}
				return {
					special: false,
					html: this.wrapDocument(resolved.body),
					// resolved.attachments (the DECRYPTED message's own real ones, ticket #124661,
					// 2026-09-22) when present - email.attachments (the UNDECRYPTED top-level
					// email's own attachments, just the one opaque application/pkcs7-mime blob for
					// an encrypted message) only as a fallback for the TNEF case, which doesn't set
					// resolved.attachments at all (a TNEF/winmail.dat message has no separate real
					// "outer" attachments to begin with - the whole point of unwrapping it).
					attachments: resolved.attachments ?? (email.attachments || []),
					profileID: ref.profileID,
					accountId,
					isLocal: token.isLocal,
					smime: resolved.smime,
				};
			}
			// PGP/MIME: no server involvement needed at all (see SPECIAL_CASE_TYPES' docblock) -
			// the "body" is the raw ciphertext/armored-text of multipart/encrypted's 2nd sub-part,
			// downloaded as a blob (same mechanism resolveInlineImages() uses for cid: images) and
			// rendered through the plain-text path so Mailvelope's mailvelopeDisplay()
			// (mail/js/app.ts) finds it in the `td.td_display > pre` it already scans for.
			const pgpPart = this.findPgpPart(email.bodyStructure);
			let html = pgpPart ?
				this.wrapDocument(MailJmap.textToHtml(await this.downloadPartText(ref.profileID, accountId, pgpPart)), true) :
				this.assembleBodyHtml(email, htmlOptions);
			// ticket #129011: Outlook/M365 often puts a message's ENTIRE real HTML body nowhere in
			// the MIME structure at all - only inside a nested winmail.dat (TNEF) attachment's own
			// RTF, "encapsulated" HTML per Microsoft's own [MS-OXRTFEX] spec. isSpecialCase() above
			// deliberately never routes this shape here (ticket #128271: a nested TNEF can just as
			// easily be a genuinely separate forwarded attachment, unrelated to the body - routing
			// it to the special-case resolver would wrongly discard a real sibling text/plain note
			// in that case) - recovered here instead, but ONLY when there's no genuine separate
			// HTML part already (a real text/html part always wins; a TNEF attached alongside an
			// ordinary HTML message has nothing to gain from this, and isn't worth the extra round
			// trip). htmlBody always has an entry even for a plain-text-only message (Stalwart
			// echoes the plain-text part into it, see this method's own htmlParts/useHtml comment
			// above) - only a part whose own type is really text/html counts as "genuine".
			if (!pgpPart && !(email.htmlBody || []).some((p : any) => p.type === 'text/html'))
			{
				const tnefAttachment = (email.attachments || []).find(isTnefEntry);
				if (tnefAttachment)
				{
					const recovered = await this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_resolveWinmailBody',
						[rowId, tnefAttachment.blobId]).catch(() => null);
					if (recovered)
					{
						html = this.wrapDocument(recovered);
					}
				}
			}
			return {
				special: false,
				html,
				attachments: MailJmap.resolveAttachments(email),
				profileID: ref.profileID,
				accountId,
				isLocal: token.isLocal,
			};
		}
		catch (e)
		{
			if (e instanceof JmapSmimePassphraseError) throw e;
			if (signal?.aborted)
			{
				// caller ignores an aborted request's result - skip the noisy log
				return {special: true};
			}
			console.error('MailJmap.fetchBody(): failed, falling back to the server-rendered body', e);
			return {special: true};
		}
	}

	/**
	 * View a message/rfc822 SUB-PART (eg. a bounce/NDM's own original message, or a real forward-
	 * as-attachment) - doc/ai/projects/mail-compose-jmap-migration.md's follow-up (2026-08-31).
	 * mail_ui::displayMessage()'s own classic body-loading path needs a real numeric IMAP UID,
	 * which a raw IMAP EMAILID search can't always resolve reliably against Stalwart (the "20s
	 * timeout, empty body" symptom found live getting here) - and unlike fetchBody() above (a
	 * normal top-level message), there was no JMAP-native equivalent for this specific case at all.
	 *
	 * A first version parsed the sub-part's raw bytes into full JMAP-shaped Email properties
	 * SERVER-side. Dropped (ralf, 2026-08-31, live-tested against a real bounce/NDM): the nested
	 * original message's own body is routinely empty/near-empty for THAT case (the MTA only
	 * forwards headers, or a truncated snippet), so the structured-parse round-trip bought nothing
	 * there - replaced with a raw-dump of the sub-part's bytes as plain text instead. That turned
	 * out wrong for a real forward-as-attachment with an actual body of its own (found live
	 * 2026-09-25, ralf: a forwarded GitHub notification's popup showed raw RFC 5322 source - and
	 * the CONTAINING message's own From/To/Subject, never the embedded message's own - instead of
	 * a rendered body; 2026-12-03, ralf: same for a real nordenham.de forward, plus the embedded
	 * message's own IMAP structure-fetch for inline images separately timing out server-side).
	 *
	 * Fixed by using RFC 8621 §4.9 Email/parse instead - CLIENT-callable (no PHP round trip),
	 * parses an arbitrary blob (no real, listed email id needed, unlike Email/get) straight into
	 * real Email properties: headers, textBody/htmlBody/bodyValues, bodyStructure/attachments -
	 * confirmed live against Stalwart (2026-12-03) to correctly decode even a message/rfc822 part
	 * whose own Content-Transfer-Encoding is base64 (Rfc822AttachmentPart's own RFC 2046 [5.2.1]
	 * violation, api/src/Mail/Jmap/Imap.php) - reusing assembleBodyHtml()/resolveAttachments() on
	 * the parsed result works unchanged, since both already operate on any Email-shaped object, not
	 * specifically one that came from Email/get. The raw-dump is kept as a fallback of last resort,
	 * for a server that doesn't support Email/parse at all, or returns nothing parsable for this
	 * particular blob - same reasoning as the bounce/NDM case above still applies there.
	 */
	async fetchBodyFromMessagePart(rowId : string, partID : string) : Promise<JmapBodyResult>
	{
		try
		{
			const ref = this.messageReference(rowId);
			const token = await this.ensureToken(ref.profileID);
			if (!token)
			{
				console.warn('MailJmap.fetchBodyFromMessagePart(): no token, falling back', {rowId, partID});
				return {special: true};
			}
			// A local-shim row already IS a real IMAP UID - the classic parser (Api\Mail::
			// getMessageBody()'s 'message'/'rfc822' case) costs nothing extra there and already
			// renders this correctly, so skip this whole JMAP-native path for it.
			if (token.isLocal)
			{
				return {special: true};
			}
			// only a real (non-local) JMAP account reaches here now - see the isLocal guard above.
			const resolved = await this.resolvePartAttachment(rowId, partID);
			if (!resolved)
			{
				console.warn('MailJmap.fetchBodyFromMessagePart(): no matching attachment for partID, falling back', {rowId, partID});
				return {special: true};
			}
			// See rowAccountId()'s own docblock - a shared-account folder's row must be fetched
			// under its REAL owning account, never just this profile's own token.accountId
			const accountId = resolved.accountId;
			const attachment = resolved.attachment;
			try
			{
				const [{parsed}] = await this.clients[ref.profileID].requestMany((t) => ({
					parsed: t.Email.parse({
						accountId,
						blobIds: [attachment.blobId],
						properties: ['from', 'to', 'cc', 'bcc', 'subject', 'sentAt', 'bodyStructure',
							'textBody', 'htmlBody', 'attachments', 'bodyValues'],
						fetchAllBodyValues: true,
					}) as any,
				}));
				const embedded = parsed?.parsed?.[attachment.blobId];
				if (embedded)
				{
					const formatList = (addresses : any[]) => (addresses || []).map(formatJmapAddress).join(', ');
					return {
						special: false,
						html: this.assembleBodyHtml(embedded),
						attachments: MailJmap.resolveAttachments(embedded),
						profileID: ref.profileID,
						accountId,
						isLocal: false,
						envelope: {
							subject: embedded.subject || '',
							from: formatList(embedded.from),
							to: formatList(embedded.to),
							cc: formatList(embedded.cc),
							bcc: formatList(embedded.bcc),
							date: embedded.sentAt ? Math.floor(new Date(embedded.sentAt).getTime() / 1000) : null,
						},
					};
				}
				console.warn('MailJmap.fetchBodyFromMessagePart(): Email/parse returned nothing parsable for this blob, falling back to raw dump', {
					rowId, partID, notParsable: parsed?.notParsable, notFound: parsed?.notFound,
				});
			}
			catch (e)
			{
				console.warn('MailJmap.fetchBodyFromMessagePart(): Email/parse failed, falling back to raw dump', e);
			}
			const text = await this.downloadPartText(ref.profileID, accountId, attachment);
			if (!text || !text.trim())
			{
				console.warn('MailJmap.fetchBodyFromMessagePart(): downloaded part was empty, falling back', {
					rowId, partID, attachment,
				});
				return {special: true};
			}
			return {
				special: false,
				html: this.wrapDocument(MailJmap.textToHtml(text)),
				attachments: [],
				profileID: ref.profileID,
				accountId,
				isLocal: token.isLocal,
			};
		}
		catch (e)
		{
			console.error('MailJmap.fetchBodyFromMessagePart(): failed, falling back to the server-rendered body', e);
			return {special: true};
		}
	}

	/**
	 * Import a message/rfc822 sub-part (eg. a forwarded-as-attachment original email, viewed via
	 * fetchBodyFromMessagePart() above) into the account's own Drafts folder as a genuine, real
	 * top-level message, and return its new row id - so replying to it can reuse the completely
	 * normal, unmodified, already-well-formatted reply path (fetchForReply()/quoteOriginalMessage())
	 * from there on, instead of teaching every layer of the row-id/reply-addressing scheme about a
	 * nested sub-part directly.
	 *
	 * Ticket #124821 (2026-09-22, a real customer via Ingo): replying from the "view an attached
	 * message" popup silently replied to the OUTER/carrying message instead (composeMessage()'s own
	 * backfill only ever read content.mail_id, never content.part - mail/js/app.ts) - through the
	 * normal well-formatted path, but quoting the WRONG message, which is why the customer's own
	 * "no formatting" complaint was really "wrong message, whose own already-unformatted body just
	 * LOOKED unformatted once quoted". Fixed one layer up instead (ralf's own suggestion): rather
	 * than threading a sub-part id through composeMessage() -> compose.php -> messageReference()'s
	 * row-id scheme (which hard-requires exactly 4 "::"-joined segments, see its own docblock, with
	 * no spare slot for one), physically materialize the attached message as a real Drafts entry
	 * first - Email/import (RFC 8621 §4.8) already accepts an EXISTING message's own self-describing
	 * blobId verbatim (readUploadedBlob()'s "mailboxB64:uid:partId" branch, api/src/Mail/Jmap/
	 * Imap.php), no upload round-trip needed - then everything downstream is a perfectly ordinary
	 * reply to a perfectly ordinary message.
	 *
	 * Called from MailCompose.bootstrapCompose() - AFTER the compose popup/window has already been
	 * opened (a real window.open(), which must stay synchronous with the user's click to avoid the
	 * browser's popup blocker - composeMessage()'s own openComposePopupUrl() comment explains this
	 * same constraint) - never before, unlike a "resolve then open" approach would need.
	 *
	 * @param rowId the CONTAINING message's own row id (mail::acc_id::profileID::mailboxId::emailId)
	 * @param partID the attached message/rfc822 sub-part's id within it (mail_ui::displayMessage()'s
	 *  own `part` GET param, threaded through compose.php's `part` query param - see
	 *  bootstrapCompose()'s own docblock)
	 * @return the newly-imported Drafts message's own row id, ready to pass straight into
	 *  bootstrapReply()
	 * @throws Error if the attachment/Drafts folder can't be resolved or the import itself fails -
	 *  callers fall back to the original (containing-message) rowId on any failure, same
	 *  never-worth-blocking-compose-on philosophy as applySignatureForCurrentIdentity()
	 */
	async importAttachedMessageToDrafts(rowId : string, partID : string) : Promise<string>
	{
		const ref = this.messageReference(rowId);
		const token = await this.ensureToken(ref.profileID);
		if (!token)
		{
			throw new Error('No JMAP session for this account');
		}
		const client = this.clients[ref.profileID];

		// see rowAccountId()'s own docblock - the CONTAINING message's attachments must be read
		// from its REAL owning account, never just this profile's own token.accountId
		const sourceAccountId = MailJmap.rowAccountId(token, ref.mailboxId);
		// same attachments lookup fetchBodyFromMessagePart() uses to locate the sub-part's own
		// self-describing blobId
		const args : any = {accountId: sourceAccountId, ids: [ref.emailId], properties: ['attachments']};
		if (token.isLocal)
		{
			args.mailboxId = ref.mailboxId;
		}
		const emails = token.isLocal ?
			await this.emailGetViaCacheableGet(client, args) :
			(await client.requestMany((t) => ({emails: t.Email.get(args) as any})))[0].emails;
		const email = (emails.list || [])[0];
		const attachment = (email?.attachments || []).find((a : any) => String(a.partId) === String(partID));
		if (!attachment?.blobId)
		{
			throw new Error('Attached message not found');
		}

		const [{mailboxes}] = await client.requestMany((t) => ({
			mailboxes: t.Mailbox.get({accountId: token.accountId}) as any,
		}));
		const draftsId = mailboxes.list?.find((m : any) => m.role === 'drafts')?.id;
		if (!draftsId)
		{
			throw new Error('Could not find the Drafts folder');
		}

		// the attachment's own blobId lives in the CONTAINING message's account - Email/import
		// (below) needs one in OUR OWN account's blob store (see copyBlobCrossAccount()'s own
		// docblock), a no-op when the containing message is already ours
		const draftBlobId = await this.copyBlobCrossAccount(client, sourceAccountId, token.accountId,
			attachment.blobId, attachment.type || 'message/rfc822', attachment.name || 'message.eml');
		const newEmailId = await this.importWholeMessageDraft(client, token.accountId, draftsId, draftBlobId);
		return `mail::${this.egw.user('account_id')}::${ref.profileID}::${draftsId}::${newEmailId}`;
	}

	/**
	 * Shared rowId+partID -> sub-part attachment resolution for fetchAttachmentsMetadataForPart(),
	 * fetchBodyFromMessagePart() and fetchRawSource()/fetchRawHeader()'s own partID case - all four
	 * need the exact same "find the message/rfc822 (or any) sub-part's own blobId" lookup via the
	 * CONTAINING message's own `attachments` property (RFC 8621's own flattened convenience list -
	 * recurses into bodyStructure for them, see resolveAttachments()'s own docblock). Returns the
	 * whole attachment entry, not just its blobId - fetchBodyFromMessagePart()'s own raw-dump
	 * fallback needs the full object (type/name) for downloadPartText(), not just the blobId.
	 *
	 * @return null on any failure, INCLUDING a local-shim account (token.isLocal) - a local-shim
	 *  row already has a real IMAP UID, so its own classic fallback costs nothing extra and is
	 *  preferred there; every caller here falls back to its own classic server-side path on null
	 */
	private async resolvePartAttachment(rowId : string, partID : string) : Promise<{profileID : string, accountId : string, attachment : any} | null>
	{
		const ref = this.messageReference(rowId);
		const token = await this.ensureToken(ref.profileID);
		if (!token || token.isLocal)
		{
			return null;
		}
		const accountId = MailJmap.rowAccountId(token, ref.mailboxId);
		const args : any = {accountId, ids: [ref.emailId], properties: ['attachments']};
		const [{emails}] = await this.clients[ref.profileID].requestMany((t) => ({
			emails: t.Email.get(args) as any,
		}));
		const email = (emails.list || [])[0];
		const attachment = (email?.attachments || []).find((a : any) => String(a.partId) === String(partID));
		if (!attachment?.blobId)
		{
			return null;
		}
		return {profileID: ref.profileID, accountId, attachment};
	}

	/**
	 * Like fetchAttachmentsMetadata() below, but for a message/rfc822 SUB-part (eg. a forward-as-
	 * attachment's own carried message) - mail_ui::ajax_fetchAttachments()'s own AttachmentJmap::
	 * resolveAttachmentsJmap() never resolves the $partID case itself (see its own docblock), only
	 * ever passing a client-supplied $jmapAttachments through; without one, it falls through
	 * unconditionally to the classic Api\Mail::getMessageAttachments($uid, $partID) path - a real
	 * IMAP sub-part structure fetch, found live (2026-12-03, ralf) to time out entirely for a large
	 * nested message against a real JMAP-native (Stalwart) row - the same nordenham.de forward
	 * whose own BODY fetchBodyFromMessagePart() above already fixed via Email/parse. Parses the
	 * sub-part's own attachments the same way, requesting just `attachments`/`bodyStructure` (no
	 * body content needed here) - renderMessageInto() (mail/js/app.ts) passes the result straight
	 * through as ajax_fetchAttachments()'s own $_attachments param, letting resolveAttachmentsJmap()
	 * skip its slow classic fallback entirely, exactly as it already does for a top-level message's
	 * own fetchAttachmentsMetadata() result.
	 *
	 * @return null on any failure (including a local-shim account, which already has a cheap
	 *  classic path and doesn't need this) - caller falls back to the classic server-side path
	 */
	async fetchAttachmentsMetadataForPart(rowId : string, partID : string) : Promise<any[] | null>
	{
		try
		{
			const resolved = await this.resolvePartAttachment(rowId, partID);
			if (!resolved)
			{
				return null;
			}
			const [{parsed}] = await this.clients[resolved.profileID].requestMany((t) => ({
				parsed: t.Email.parse({
					// htmlBody + its bodyValues: see unreferencedCidsAsAttachments()
					accountId: resolved.accountId, blobIds: [resolved.attachment.blobId],
					properties: ['attachments', 'bodyStructure', 'htmlBody', 'bodyValues'], fetchHTMLBodyValues: true,
				}) as any,
			}));
			const embedded = parsed?.parsed?.[resolved.attachment.blobId];
			return embedded ? MailJmap.resolveAttachments(embedded) : null;
		}
		catch (e)
		{
			console.error('MailJmap.fetchAttachmentsMetadataForPart(): failed, falling back to the classic server-side path', e);
			return null;
		}
	}

	/**
	 * Fetch a message's raw attachment metadata (RFC 8621 EmailBodyPart shape: partId/type/name/
	 * size/cid/disposition/blobId) directly via JMAP, client-side - the exact Email/get round trip
	 * mail_ui::ajax_fetchAttachments()'s own AttachmentJmap::resolveAttachmentsJmap() used to make
	 * server-side on every call (doc/ai/projects/mail-compose-jmap-migration.md's attachment-listing
	 * follow-up, 2026-09-02). The caller passes the result straight through to ajax_fetchAttachments()
	 * so that PHP call can skip its own now-redundant Email/get, and can inspect it beforehand to
	 * detect a TNEF/winmail.dat entry itself - see renderMessageInto() in app.ts.
	 *
	 * Only the raw metadata moves here - createAttachmentBlock()'s Link::set_data() download
	 * tokens, popup URLs and collabora/invoice detection stay server-side (PHP-session-dependent,
	 * not derivable from JMAP metadata alone - see ajax_fetchAttachments()'s own docblock).
	 *
	 * @return null on any failure - caller falls back to the classic (server-side JMAP) path
	 */
	async fetchAttachmentsMetadata(rowId : string) : Promise<any[] | null>
	{
		try
		{
			const ref = this.messageReference(rowId);
			const token = await this.ensureToken(ref.profileID);
			if (!token)
			{
				return null;
			}
			// see rowAccountId()'s own docblock. bodyStructure (alongside attachments) - ticket
			// #128441 follow-up: this is the call that builds the REAL, downloadable attachment
			// list (resolveJmapAttachmentsBlock() in app.ts just passes this straight through) -
			// fetchBody()'s own resolveAttachments() call only fixed the "reveal the paperclip at
			// all" gate, which without this would have shown an empty attachment list for exactly
			// the message that gate now correctly reveals for. htmlBody + its bodyValues: see
			// unreferencedCidsAsAttachments().
			const args : any = {
				accountId: MailJmap.rowAccountId(token, ref.mailboxId), ids: [ref.emailId],
				properties: ['attachments', 'bodyStructure', 'htmlBody', 'bodyValues'],
				fetchHTMLBodyValues: true,
			};
			if (token.isLocal)
			{
				args.mailboxId = ref.mailboxId;
			}
			const emails = token.isLocal ?
				await this.emailGetViaCacheableGet(this.clients[ref.profileID], args) :
				(await this.clients[ref.profileID].requestMany((t) => ({
					emails: t.Email.get(args) as any,
				})))[0].emails;
			return MailJmap.resolveAttachments((emails.list || [])[0]);
		}
		catch (e)
		{
			console.error('MailJmap.fetchAttachmentsMetadata(): failed, falling back to the server-side JMAP fetch', e);
			return null;
		}
	}

	/**
	 * Fetch the original message's headers + raw body content for a client-side reply
	 * (doc/ai/projects/mail-compose-jmap-migration.md's Step 4, first slice: single reply only,
	 * no attachments/inline-images/threading-headers yet). Deliberately NOT fetchBody() - that
	 * method's `html` is the full wrapDocument()-wrapped, message-*display*-shaped result; this
	 * one returns the sanitized body FRAGMENT plus the address/subject/date fields a reply needs
	 * that fetchBody() never fetches at all.
	 *
	 * @return null on any failure - caller falls back to the classic server-rendered reply
	 */
	async fetchForReply(rowId : string) : Promise<JmapReplyContext | null>
	{
		try
		{
			const ref = this.messageReference(rowId);
			const token = await this.ensureToken(ref.profileID);
			if (!token)
			{
				return null;
			}
			// see rowAccountId()'s own docblock - the message being replied to must be fetched
			// under its REAL owning account, never just this profile's own token.accountId
			const accountId = MailJmap.rowAccountId(token, ref.mailboxId);
			const args : any = {
				accountId,
				ids: [ref.emailId],
				properties: ['from', 'to', 'cc', 'bcc', 'replyTo', 'subject', 'sentAt', 'receivedAt',
					'messageId', 'references', 'bodyStructure', 'textBody', 'htmlBody', 'bodyValues',
					'attachments', MailJmap.THREAD_TOPIC_HEADER_PROPERTY, MailJmap.THREAD_INDEX_HEADER_PROPERTY,
					MailJmap.LIST_ID_HEADER_PROPERTY, MailJmap.AUTOCRYPT_HEADER_PROPERTY,
					MailJmap.CONTENT_TYPE_HEADER_PROPERTY],
				fetchAllBodyValues: true,
			};
			if (token.isLocal)
			{
				args.mailboxId = ref.mailboxId;
			}
			const emails = token.isLocal ?
				await this.emailGetViaCacheableGet(this.clients[ref.profileID], args) :
				(await this.clients[ref.profileID].requestMany((t) => ({
					emails: t.Email.get(args) as any,
				})))[0].emails;
			const email = (emails.list || [])[0];
			if (!email)
			{
				return null;
			}

			const textParts : any[] = email.textBody || [];
			// RFC 8621 §4.1.4: a message with NO real HTML part still gets a non-empty `htmlBody` -
			// the server (confirmed live 2026-09-03 against Stalwart) echoes the plain-text part
			// into it as a fallback "best attempt at an HTML rendition", so a non-empty `htmlBody`
			// alone is true for almost every message, not just genuinely HTML ones - found live
			// investigating "reply to a plain-text mail opens as HTML, ignoring the 'same format as
			// original' preference" (ralf's own repro: a single-part text/plain message, `htmlBody`
			// STILL came back non-empty, echoing that exact same part). Only a part whose own `type`
			// is really `text/html` counts.
			const htmlParts : any[] = (email.htmlBody || []).filter((p) => p.type === 'text/html');
			let useHtml = htmlParts.length > 0;
			// ticket #129011 (nested-TNEF follow-up to MailJmap.fetchBody()'s own identical fix,
			// mail/js/jmap.ts): Outlook/M365 often puts a message's ENTIRE real HTML body nowhere
			// in the MIME structure at all - only inside a winmail.dat (TNEF) attachment's own RTF.
			// Quoting such a message into a reply/forward otherwise only ever had the poor
			// text/plain fallback to work with - recovered here the same way, via the same
			// server endpoint (already HtmLawed-sanitized and cid:-resolved against the TNEF's OWN
			// inline images server-side, see AttachmentJmap::resolveWinmailBodyJmap()'s own
			// docblock), only when there's no genuine separate HTML part already.
			let tnefRecoveredHtml : string | null = null;
			if (!useHtml)
			{
				const tnefAttachment = (email.attachments || []).find(isTnefEntry);
				if (tnefAttachment)
				{
					tnefRecoveredHtml = await this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_resolveWinmailBody',
						[rowId, tnefAttachment.blobId]).catch(() => null);
					if (tnefRecoveredHtml) useHtml = true;
				}
			}
			// Apple Mail can split ONE logical body into several sibling text/plain or text/html
			// parts with an inline attachment placed in between them (eg. a file inserted
			// mid-message on iOS/iPadOS/macOS Mail) - a spec-compliant JMAP server returns every
			// one of them in textBody/htmlBody (RFC 8621), so take ALL of them, not just the
			// first, same fix as Api\Mail\Jmap\Imap::emailBodyFields() applies server-side for the
			// classic/shimmed-IMAP path (tickets #128441/#128091).
			const parts = useHtml ? htmlParts : textParts;
			const raw = tnefRecoveredHtml ?? parts.map((p) => email.bodyValues?.[p.partId]?.value || '').join('');
			// ticket #126181 (Birgit, relaying a customer): an ERP-generated report email's own
			// <style> block (table borders/colours) vanished not just from the message VIEW
			// (assembleBodyHtml(), fixed separately) but from a REPLY's quoted copy too, for the
			// exact same reason - DOMPurify.sanitize() unconditionally strips every <style> element,
			// confirmed even with ADD_TAGS: ['style']. extractStyles() pulls it out first; put back
			// in AFTER DOMPurify but BEFORE sanitizeExternalContentForQuoting() below so that
			// method's own (already correct, <template>-based - see its own docblock) CSS url()/
			// @import filtering still runs over it, same as any other quoted style block.
			const {html : withoutStyles, styles} = useHtml ? MailJmap.extractStyles(raw) : {html : raw, styles : ''};
			let sanitized = useHtml ? DOMPurify.sanitize(withoutStyles, {
				FORBID_TAGS: ['script', 'meta', 'base', 'object', 'embed', 'applet', 'iframe'],
				ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|cid|data):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
			}) : raw;
			// ticket (ralf, 2026-10-09): a blocked external url (eg. a tracking pixel) must not
			// survive into a reply/forward/edit-as-new's quoted body - the compose editor has no
			// CSP of its own (unlike the message-view iframe), so it would be fetched the instant
			// this is rendered, AND re-sent live to whoever receives the new message. See
			// sanitizeExternalContentForQuoting()'s own docblock. cid: urls are untouched here
			// (externalUrlFilter() never blocks them) - resolveInlineCidImages() below still finds
			// them afterward.
			if (useHtml)
			{
				sanitized = this.sanitizeExternalContentForQuoting(styles + sanitized);
			}
			// unlike the message-view path (resolveInlineImages()), the quoted body here is a plain
			// string, not yet attached to any DOM/iframe - resolve straight into real blob: URLs
			// before it's ever inserted into the compose editor, no defer-then-patch-after-render
			// step needed at all.
			const body = useHtml ? await this.resolveInlineCidImages(sanitized, email.attachments || [], accountId, ref.profileID) : sanitized;

			// RFC 5322 §3.6.4: the new reply's References is the original's own References (if
			// any) with the original's own Message-Id appended - NOT a straight copy of the
			// original's References (missing that append step would drop the original itself out
			// of the thread for any client that only reads References, not In-Reply-To).
			const originalMessageId : string[] = email.messageId || [];
			const inReplyTo = originalMessageId.length ? originalMessageId : null;
			const references = originalMessageId.length ? [...(email.references || []), ...originalMessageId] : null;

			// same filter as classic getForwardData(), see isRealAttachmentPart()'s own docblock:
			// a cid-referenced inline image is excluded unless it's ALSO explicitly marked
			// disposition=attachment, and a nameless part of only a couple bytes is Apple Mail's own
			// multipart-boundary padding artifact (a stray blank line dropped between pasted inline
			// images), not a real attachment - live-confirmed 2026-09-15 (ralf): a real message
			// carried 2 such 2-byte text/plain parts, which showed up as blank, unlabeled rows in
			// the forward compose's attachment list. A genuine attachment is never both nameless AND
			// this tiny, so this can't false-positive on real content.
			//
			// ticket #129111 case 2 (Birgit): an S/MIME detached signature (application/pkcs7-
			// signature, typically named smime.p7s) is worthless once carried into a reply/forward -
			// the signed content it covers is this message's OWN original bytes, long gone by the
			// time a NEW message is composed/sent. Worse, left in, it makes the new message itself
			// unreadable afterward (case 3: isSpecialCase() above routes the nested pkcs7-signature
			// to the server's special-case resolver, which only recognizes S/MIME at the top level
			// and returns null, leaving "Could not load this message." instead of the perfectly fine
			// quoted/forwarded body).
			//
			// resolveAttachments(), not email.attachments: Stalwart leaves some real attachments out
			// of that list (an inline image without a Content-ID, an image with a Content-ID the body
			// never references), the same list the message view shows has to go along - and a cid
			// part the HTML body never references is a regular attachment, see
			// unreferencedCidsAsAttachments()
			const attachments : JmapAttachment[] = MailJmap.resolveAttachments(email)
				.filter((a : any) => MailJmap.isRealAttachmentPart(a) && !MailJmap.isSmimeSignaturePart(a.type))
				.map((a : any) => ({
					blobId: a.blobId,
					name: a.name || this.namelessAttachmentFallbackName(a),
					type: a.type || 'application/octet-stream',
					size: a.size || 0,
				}));

			// Autocrypt Level 1's own "skip peer-state-relevant processing entirely" rule for
			// content this pure header-level parser can't itself judge as trustworthy: a
			// multipart/report (auto-generated, eg. an MDN) message, or one claiming more than one
			// From address (both are about not trusting malformed/adversarial input, unrelated to
			// whether the header itself parses cleanly) - see parseAutocryptHeaders()'s own docblock
			// for the multiple-HEADER rule this is layered on top of.
			const contentType = String(email[MailJmap.CONTENT_TYPE_HEADER_PROPERTY] || '').toLowerCase();
			const fromAddresses : string[] = (email.from || []).map((a : any) => a.email);
			const autocryptHeaders : string[] = email[MailJmap.AUTOCRYPT_HEADER_PROPERTY] || [];
			const autocrypt = !contentType.startsWith('multipart/report') && fromAddresses.length === 1 && autocryptHeaders.length ?
				MailJmap.parseAutocryptHeaders(autocryptHeaders, fromAddresses[0]) : null;

			return {
				from: email.from || [],
				to: email.to || [],
				cc: email.cc || [],
				bcc: email.bcc || [],
				replyTo: email.replyTo || null,
				subject: email.subject || '',
				date: this.jmapUtcToUserTz(email.sentAt || email.receivedAt),
				mimeType: useHtml ? 'html' : 'plain',
				body,
				profileID: ref.profileID,
				inReplyTo,
				references,
				attachments,
				threadTopic: email[MailJmap.THREAD_TOPIC_HEADER_PROPERTY] || null,
				threadIndex: email[MailJmap.THREAD_INDEX_HEADER_PROPERTY] || null,
				listId: email[MailJmap.LIST_ID_HEADER_PROPERTY] || null,
				autocrypt,
			};
		}
		catch (e)
		{
			console.error('MailJmap.fetchForReply(): failed', e);
			return null;
		}
	}

	/**
	 * A handful of common MIME (sub)type -> extension mappings, just for
	 * namelessAttachmentFallbackName() below - NOT a general-purpose replacement for the server's
	 * own authoritative Api\MimeMagic::mime2ext() (api/src/MimeMagic.php), which this client-side
	 * fallback has no access to. Good enough for a cosmetic fallback label; an unlisted type just
	 * gets no extension.
	 */
	private static readonly MIME_EXT_FALLBACK : Record<string, string> = {
		'text/plain': 'txt', 'text/html': 'htm', 'application/pdf': 'pdf',
		'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp',
		'application/zip': 'zip', 'application/msword': 'doc',
	};

	/**
	 * Same "Unbekannt_PartN[.ext]" convention AttachmentJmap::jmapAttachmentsToLegacy() already
	 * uses for the message-VIEW path (mail/src/Ui/AttachmentJmap.php) - without this,
	 * fetchForReply()'s own nameless-but-real attachments (rare: NAMELESS_ARTIFACT_MAX_SIZE already
	 * drops the tiny boundary-padding kind) would show up as blank rows in the reply/forward
	 * compose, inconsistent with how the same message's own display view labels them.
	 */
	private namelessAttachmentFallbackName(a : {partId? : string, type? : string}) : string
	{
		const ext = MailJmap.MIME_EXT_FALLBACK[(a.type || '').toLowerCase()];
		return this.egw.lang('unknown') + '_Part' + (a.partId ?? '') + (ext ? '.' + ext : '');
	}

	/**
	 * blob: URLs created here for a quoted body's inline images (resolveInlineCidImages() below)
	 * need their ACTUAL Blob object again later if the message is ever sent/saved
	 * (resolveOutgoingInlineImages() re-uploads them as real JMAP blobs, since a blob: URL is
	 * meaningless to anyone but this browser tab) - found live 2026-08-31: fetch()-ing a blob:
	 * URL back is blocked by this deployment's own CSP (`connect-src` doesn't allow it, even
	 * though `<img src="blob:...">` display itself is fine - that's `img-src`, a different
	 * directive) - `TypeError: Failed to fetch. Refused to connect because it violates the
	 * document's Content Security Policy.` Keeping the Blob itself around avoids ever needing to
	 * fetch the URL back at all, sidestepping the CSP question entirely rather than needing it
	 * loosened. Entries deliberately stay for the whole compose session, not removed after one
	 * send/save - resolveOutgoingInlineImages() only ever rewrites a COPY of the body for the
	 * outgoing payload, never the live editor widget itself (still showing "src=blob:..."
	 * unchanged), so the same URL needs to keep resolving on every later autosave/send too.
	 * Naturally bounded to this one compose session's own images either way - not an unbounded
	 * per-account cache like objectUrls (message-view row re-renders).
	 */
	private inlineImageBlobs = new Map<string, Blob>();

	/**
	 * Cache of already-uploaded inline images (resolveOutgoingInlineImages()), keyed the same way
	 * as inlineImageBlobs above. Without this, EVERY autosave tick would re-upload the same image
	 * as a brand-new JMAP blob (found live 2026-08-31, ralf: "we probably already have to upload
	 * inline images to JMAP blob store and cache their Ids") - saveDraft()'s own "destroy the
	 * previous draft copy" step only destroys the previous draft Email object, not any blob it
	 * referenced, so each fresh re-upload would silently orphan the one before it, relying purely
	 * on the server's own GC for blobs no Email references any more. Reusing the same blobId/cid
	 * across every save of one compose session means only the LATEST draft ever references it (no
	 * accumulation) - the one remaining, unavoidable case (never sent, popup just closed before
	 * ever autosaving even once) is no different from the SAME already-accepted risk for the
	 * draft Email object itself, which isn't specially cleaned up on close either - JMAP has no
	 * blob-delete primitive to call even if we wanted to (RFC 8620 §6's Upload has no matching
	 * Destroy; a blob's lifetime is normally governed by whether anything still references it).
	 */
	private inlineImageUploads = new Map<string, JmapInlineImage>();

	/**
	 * Resolve `cid:` inline-image references in a quoted reply/forward body into real `blob:`
	 * URLs, matching classic getReplyData()'s own BodyHandler::resolveInlineImages() (which does
	 * the same job via a mail_ui::displayImage() menuaction link, or a data: URI for small
	 * images) - browsers have no native support for the "cid:" scheme outside a real MIME message
	 * context, so left unresolved these would just show as broken images once quoted into the
	 * compose editor. Only handles `src="cid:..."` (the dominant case for an inline image) - the
	 * classic implementation also handles CSS `url(cid:...)`/`background="cid:..."`, deliberately
	 * not ported here (rare in practice, e.g. an old-style HTML signature background).
	 *
	 * downloadBlob() already works uniformly for both backends here (Stalwart's blobId downloads
	 * directly; the shim's blobId is self-describing, resolved via its own mail/jmap.php "download"
	 * branch - same as resolveInlineImages()'s own docblock for the message-VIEW's identical
	 * problem) - confirmed live against the shim 2026-08-31.
	 */
	private async resolveInlineCidImages(html : string, attachments : any[], accountId : string, profileID : string) : Promise<string>
	{
		// see resolveInlineImages()'s own docblock for why cid: values need bracket-stripping
		const stripCidBrackets = (cid : string) => cid.trim().replace(/^</, '').replace(/>$/, '');
		const byCid = new Map<string, any>();
		for (const a of attachments)
		{
			if (a.cid)
			{
				byCid.set(stripCidBrackets(a.cid), a);
			}
		}
		if (!byCid.size)
		{
			return html;
		}
		const srcCidRegex = /\bsrc\s*=\s*(["'])cid:([^"']+)\1/gi;
		const cids = new Set<string>();
		for (const match of html.matchAll(srcCidRegex))
		{
			cids.add(decodeURIComponent(match[2]));
		}
		if (!cids.size)
		{
			return html;
		}
		const client = this.clients[profileID];
		const urlByCid = new Map<string, string>();
		await Promise.all(Array.from(cids).map(async(cid) =>
		{
			const attachment = byCid.get(stripCidBrackets(cid));
			if (!attachment)
			{
				return;
			}
			try
			{
				const response = await client.downloadBlob({
					accountId,
					blobId: attachment.blobId,
					mimeType: attachment.type,
					fileName: attachment.name || 'image',
				});
				const blob = MailJmap.withKnownType(await response.blob(), attachment.type);
				const url = URL.createObjectURL(blob);
				this.inlineImageBlobs.set(url, blob);
				urlByCid.set(cid, url);
			}
			catch (e)
			{
				console.error('MailJmap.resolveInlineCidImages(): failed for', cid, e);
			}
		}));
		if (!urlByCid.size)
		{
			return html;
		}
		return html.replace(srcCidRegex, (full, quote, rawCid) =>
		{
			const url = urlByCid.get(decodeURIComponent(rawCid));
			return url ? `src=${quote}${url}${quote}` : full;
		});
	}

	/**
	 * Just enough to attach a whole message as a message/rfc822 file - for "Forward as attachment"
	 * (compose.ts's bootstrapForwardAsAttachment(), $_GET['mode']==='forwardasattach'), one call per
	 * forwarded message (classic getForwardData()'s asmail branch does the same, one
	 * addMessageAttachment() call per $replyIds entry). Deliberately NOT fetching body/textBody/
	 * htmlBody/bodyValues at all - forward-as-attachment has no quoted body, unlike fetchForReply().
	 * `blobId` here is RFC 8621 §4.1.1's Email.blobId (the raw RFC 5322 octets, top-level on the
	 * Email object) - same as fetchRawSource()'s own "view source" feature already uses, but this
	 * skips fetchRawSource()'s own downloadBlob()+.text() step entirely: the blobId is directly
	 * reusable as a message/rfc822 JmapAttachment reference in a NEW Email/set create's
	 * bodyStructure (same content-addressed cross-reference carryForwardAttachments() already
	 * relies on) - no download+reupload round-trip needed.
	 */
	async fetchForForwardAsAttachment(rowId : string) :
		Promise<{subject : string, blobId : string, size : number, profileID : string, sourceRowId : string} | null>
	{
		try
		{
			const ref = this.messageReference(rowId);
			const token = await this.ensureToken(ref.profileID);
			if (!token)
			{
				return null;
			}
			// see rowAccountId()'s own docblock
			const sourceAccountId = MailJmap.rowAccountId(token, ref.mailboxId);
			const args : any = {accountId: sourceAccountId, ids: [ref.emailId], properties: ['subject', 'blobId', 'size']};
			if (token.isLocal)
			{
				args.mailboxId = ref.mailboxId;
			}
			const [{emails}] = await this.clients[ref.profileID].requestMany((t) => ({
				emails: t.Email.get(args) as any,
			}));
			const email = (emails.list || [])[0];
			if (!email?.blobId)
			{
				return null;
			}
			// this blobId is reused verbatim in a NEW Email/set create's bodyStructure (compose.ts's
			// carryForwardAttachments()), which always happens under OUR OWN account - a blob, like
			// an Email id, is scoped to its own account (see copyBlobCrossAccount()'s own docblock),
			// so a message forwarded from a shared folder needs its own-account copy first; a no-op
			// when the message is already ours
			const blobId = await this.copyBlobCrossAccount(this.clients[ref.profileID], sourceAccountId, token.accountId,
				email.blobId, 'message/rfc822', (email.subject || 'message') + '.eml');
			// sourceRowId (the classic mail::profileID::folder::uid row-id, NOT the blobId) is kept
			// alongside the blobId purely so compose.ts's carryForwardAttachments() can open THIS
			// message's own display popup directly on click (mail_ui::displayMessage() needs a real
			// row-id, same as app.displayAttachment()'s own MESSAGE/RFC822 case - it has no concept
			// of a bare blobId at all) - see displayJmapBlobAttachment()'s own docblock.
			return {subject: email.subject || '', blobId, size: email.size || 0, profileID: ref.profileID, sourceRowId: rowId};
		}
		catch (e)
		{
			console.error('MailJmap.fetchForForwardAsAttachment(): failed', e);
			return null;
		}
	}

	/**
	 * Depth-first walk of bodyStructure/subParts for any SPECIAL_CASE_TYPES / winmail.dat match, or
	 * an S/MIME (not PGP/MIME) multipart/signed wrapper - see SPECIAL_CASE_TYPES' own docblock for
	 * why that one needs a dedicated check instead of just being a flat member of that set.
	 *
	 * text/calendar gets its own exclusion within that flat match: mirrors Mail::getMultipartMixed()'s
	 * "case 'calendar':" (api/src/Mail.php), which explicitly only treats an INLINE text/calendar part
	 * as a meeting invite ("NOT attached iCal files!"), not a plain attached .ics (eg. a travel-booking
	 * confirmation's journey file). Server/client disagreed on exactly this distinction (found live via
	 * a Deutsche Bahn booking mail, ticket #126491): forcing the expensive classic server round-trip
	 * for a message that was never actually going to render as a meeting invite wasn't just wasted
	 * work, it was what exposed the real bug - the classic path's CSP header (unlike the JMAP path's
	 * client-side one) is a genuine HTTP response header, and can exceed a simple reverse-proxy's
	 * default header buffer once a user's allowExternalDomains allowlist grows large enough.
	 */
	private isSpecialCase(part : any, topLevel : boolean = true) : boolean
	{
		if (!part)
		{
			return false;
		}
		const type = (part.type || '').toLowerCase();
		// S/MIME (both the multipart/signed-wrapped and the bare pkcs7-mime/-signature shapes) is
		// deliberately TOP-LEVEL ONLY, matching the server's own JmapImap::specialCaseType() exactly
		// (that method only ever inspects the bodyStructure's own top-level "type", never recurses
		// for S/MIME) - same reasoning/fix as the TNEF case right below (ticket #128271), just for
		// S/MIME (ticket #129111, case 3): inline-forwarding an S/MIME-signed message carries its
		// detached signature along as a plain attachment (carryForwardAttachments()), nested one
		// level down inside multipart/mixed - the unconditional recursive walk used to still match
		// that nested application/pkcs7-signature and route the whole message to the server's
		// special-case resolver, which correctly finds nothing to do at the top level and returns
		// null, leaving "Could not load this message." instead of the message's own fine body.
		if (topLevel && type === 'multipart/signed' &&
			(part.subParts || []).some((sub : any) => MailJmap.isSmimeSignaturePart(sub?.type)))
		{
			// Decisive here - deliberately does NOT fall through to the generic recursive walk
			// below. That walk would otherwise independently rediscover the signature sub-part
			// itself (via isSmimeBareType() below) and return true regardless of this check,
			// undoing it - found while fixing ticket #127061 (Birgit, 2026-10-28): an S/MIME-signed
			// meeting invite (multipart/signed wrapping eg. multipart/alternative with an inline
			// text/calendar part) must still fall through to the classic, calendar-aware server path
			// instead of being claimed here - the server-side special-case renderer this routes to
			// (resolveSmime()/structureToHtml(), via ajax_resolveSpecialCaseBody()) has zero
			// text/calendar awareness, which is exactly why these showed up as a plain-text
			// invitation instead of the usual Accept/Decline/Tentative buttons - see
			// MailJmap.hasInlineCalendarPart()'s own docblock (mirrors the server-side
			// Mail::jmapHasCalendarPart() this fix is the client-side twin of).
			return !MailJmap.hasInlineCalendarPart(part);
		}
		// TNEF (winmail.dat) stays TOP-LEVEL ONLY, matching the server's own JmapImap::
		// specialCaseType() scoping exactly (that method's own docblock: "the S/MIME/TNEF checks
		// stay top-level only... only the whole-message-is-TNEF case, not TNEF-as-a-regular-
		// attachment"). Ticket #128271 (Birgit's own root-cause analysis in the ticket, 2026-11-27):
		// Outlook forwarding a TNEF message alongside the forwarder's own plain-text note produces
		// multipart/mixed[text/plain, application/ms-tnef] - a NESTED winmail.dat, which the
		// unconditional recursive walk below used to still match, routing the whole message to the
		// server's special-case resolver. That resolver only recognizes a TOP-LEVEL TNEF part and
		// correctly returns null for this nested one, so the Stalwart-only safety net in
		// MessageDisplayHandler::get_load_email_data() showed "Could not load this message." instead
		// of the perfectly ordinary text/plain body one level up. winmail.dat itself still shows up
		// as a regular (already-unpacked) attachment either way, independent of this check -
		// resolveJmapAttachmentsBlock()'s own TNEF-splicing (mail/js/app.ts) was never top-level-only
		// in the first place.
		const isTnef = type === 'application/ms-tnef' || (part.name || '').toLowerCase() === 'winmail.dat';
		if (isTnef)
		{
			return topLevel;
		}
		// bare S/MIME content-type (opaque-signed/encrypted pkcs7-mime, or a detached pkcs7-signature
		// not wrapped in multipart/signed - exactly ticket #129111 case 3's shape, a signature carried
		// along by carryForwardAttachments() as a plain sibling attachment) - same top-level-only
		// scoping as the multipart/signed branch above, see that branch's own docblock.
		if (MailJmap.isSmimeBareType(type))
		{
			return topLevel;
		}
		if (MailJmap.SPECIAL_CASE_TYPES.has(type) &&
			(type !== 'text/calendar' || ((part.disposition || '').toLowerCase() !== 'attachment' && (part.size || 0) > 0)))
		{
			return true;
		}
		return (part.subParts || []).some((sub : any) => this.isSpecialCase(sub, false));
	}

	/**
	 * Recursively check a bodyStructure/subParts tree for an INLINE text/calendar part (a meeting
	 * invite), not a plain attached .ics file - same distinction, same shape as this file's own
	 * flat SPECIAL_CASE_TYPES carve-out (isSpecialCase()'s own docblock) and server-side
	 * Mail::jmapHasCalendarPart()/Jmap\Imap::hasInlineCalendarPart() (api/src/Mail.php,
	 * api/src/Mail/Jmap/Imap.php) - kept as three separate copies since none of these three
	 * classes/languages share a common base to put one shared implementation in.
	 */
	private static hasInlineCalendarPart(part : any) : boolean
	{
		if (!part) return false;
		const type = (part.type || '').toLowerCase();
		if (type === 'text/calendar' &&
			(part.disposition || '').toLowerCase() !== 'attachment' &&
			(part.size || 0) > 0)
		{
			return true;
		}
		return (part.subParts || []).some((sub : any) => MailJmap.hasInlineCalendarPart(sub));
	}

	/**
	 * A message whose ENTIRE content is one bare application/pdf or image part - no multipart
	 * wrapper, no separate text/plain or text/html body anywhere (ticket #125171: SAP NetWeaver
	 * sends the order PDF as a bare top-level "Content-Type: application/pdf", nothing else).
	 * findBody() can't find a body here since there genuinely isn't one, so
	 * emailBodyFields()/assembleBodyHtml() would otherwise show a literally blank message even
	 * though `attachments` correctly lists the PDF/image.
	 *
	 * Deliberately top-level-only, UNLIKE isSpecialCase()'s recursive subParts walk - that walk's
	 * false positives are harmless (specialCaseType() re-checks narrowly server-side and simply
	 * returns null, falling back to the normal path), but doing the same here would send an extra
	 * round trip for every single ordinary message with a pdf/image ATTACHMENT next to a proper
	 * body (an extremely common shape), not just the rare bare-message case this actually targets.
	 */
	private isBareAttachmentBody(part : any) : boolean
	{
		if (!part || part.subParts) return false;
		const type = (part.type || '').toLowerCase();
		return type === 'application/pdf' || type.startsWith('image/');
	}

	/**
	 * Depth-first search for a multipart/encrypted part, returning its 2nd sub-part (RFC 3156: 1st
	 * is the application/pgp-encrypted control part, 2nd is the actual ciphertext/armored blob) -
	 * mirrors Mail::getMessageAttachments()'s "skip multipart/encrypted incl. its two sub-parts"
	 * comment (api/src/Mail.php:6169), i.e. that 2nd sub-part is deliberately never listed as a
	 * regular attachment either, same convention this follows.
	 */
	private findPgpPart(part : any) : any | null
	{
		if (!part)
		{
			return null;
		}
		if ((part.type || '').toLowerCase() === 'multipart/encrypted' && part.subParts?.length >= 2)
		{
			return part.subParts[1];
		}
		for (const sub of part.subParts || [])
		{
			const found = this.findPgpPart(sub);
			if (found)
			{
				return found;
			}
		}
		return null;
	}

	/** Download one body part's raw bytes via JMAP Blob download, decoded as UTF-8 text */
	private async downloadPartText(profileID : string, accountId : string, part : any) : Promise<string>
	{
		const response = await this.clients[profileID].downloadBlob({
			accountId,
			blobId: part.blobId,
			mimeType: part.type || 'application/octet-stream',
			fileName: part.name || 'part',
		});
		return response.text();
	}

	/**
	 * Depth-first search for a PGP/MIME (RFC 3156) detached-signature multipart/signed wrapper -
	 * `subParts[1].type === 'application/pgp-signature'` is the unambiguous, RFC-mandated marker
	 * distinguishing it from an S/MIME-signed multipart/signed (already handled server-side via
	 * isSpecialCase(), never reaches here - see that method's own docblock). Mirrors
	 * findPgpPart()'s identical shape/reasoning for the encrypted case.
	 */
	private findPgpSignaturePart(part : any) : {signedPart : any, sigPart : any} | null
	{
		if (!part)
		{
			return null;
		}
		if ((part.type || '').toLowerCase() === 'multipart/signed' && part.subParts?.length >= 2 &&
			(part.subParts[1].type || '').toLowerCase() === 'application/pgp-signature')
		{
			return {signedPart: part.subParts[0], sigPart: part.subParts[1]};
		}
		for (const sub of part.subParts || [])
		{
			const found = this.findPgpSignaturePart(sub);
			if (found)
			{
				return found;
			}
		}
		return null;
	}

	/**
	 * RFC 1847 §2.1 canonical extraction of a multipart/signed part's two children - the EXACT
	 * wire bytes (including the signed sub-part's OWN Content-Type/MIME headers - part of what the
	 * signature actually covers) a signature was computed over and verified against, sliced
	 * directly from the message's raw bytes rather than reconstructed from any parsed
	 * representation. This is the ONLY safe way to get this - confirmed live (2026-09-08 spike,
	 * doc/ai/projects/mail-pgp-signature-verification.md has the full method/findings) against
	 * both real Stalwart and the local shim: Stalwart gives NO blobId at all for a non-leaf
	 * subParts[0] (the common case - a real MUA's signed body is usually itself a multipart, one
	 * level deeper than the bare "text/plain" the RFC's own examples show), and the shim'S own
	 * per-part blobId for a multipart container returns only that part's body, silently missing
	 * its own Content-Type header - subtly wrong for verification despite looking superficially
	 * plausible (right ballpark size, valid MIME content).
	 *
	 * Uses ISO-8859-1 (not UTF-8) to go from bytes to a searchable string and back - a byte-for-
	 * byte-reversible mapping for every possible byte value (unlike UTF-8, which would corrupt
	 * arbitrary binary content), safe here since the boundary markers being searched for are
	 * always plain ASCII regardless of what the surrounding parts actually contain.
	 *
	 * @param raw the WHOLE message's raw bytes (Email/get's own top-level blobId, downloaded
	 *  verbatim via downloadBlob() - never the shim's own per-part blobId scheme)
	 * @param boundary the enclosing multipart/signed part's own boundary string (no leading "--")
	 * @returns null if the boundary can't be located at least 3 times (opening delimiter, the one
	 *  separating the two children, and the closing "--boundary--") - an unexpected/malformed
	 *  structure the caller reports as "unable to verify" rather than guessing
	 */
	private static sliceMultipartSigned(raw : Uint8Array, boundary : string) : {signedBytes : Uint8Array, sigPartBytes : Uint8Array} | null
	{
		const text = new TextDecoder('iso-8859-1').decode(raw);
		const delim = '--' + boundary;
		const idx : number[] = [];
		let pos = 0;
		while (idx.length < 3)
		{
			const found = text.indexOf(delim, pos);
			if (found === -1) break;
			idx.push(found);
			pos = found + delim.length;
		}
		if (idx.length < 3)
		{
			return null;
		}
		const [d0, d1, d2] = idx;
		const afterLine = (offset : number) : number =>
		{
			const nl = text.indexOf('\r\n', offset);
			return nl === -1 ? offset : nl + 2;
		};
		const trimTrailingCrlf = (end : number) : number =>
			(text[end - 2] === '\r' && text[end - 1] === '\n') ? end - 2 : end;

		return {
			signedBytes: raw.slice(afterLine(d0), trimTrailingCrlf(d1)),
			sigPartBytes: raw.slice(afterLine(d1), trimTrailingCrlf(d2)),
		};
	}

	/**
	 * The multipart/signed wrapper's own Content-Type boundary parameter, located directly in the
	 * raw message text (same reasoning as sliceMultipartSigned()'s own docblock - no MIME-
	 * reconstructing parser). Takes the FIRST "Content-Type: multipart/signed" occurrence in the
	 * message - correct for the overwhelming common case (the signed wrapper as the message's own
	 * top-level structure, both live-tested fixtures included), but would pick the wrong one for a
	 * signed message forwarded/nested inside ANOTHER signed message - accepted as a known
	 * limitation rather than something to over-engineer for a first pass.
	 */
	private static extractMultipartSignedBoundary(raw : Uint8Array) : string | null
	{
		const text = new TextDecoder('iso-8859-1').decode(raw);
		const headerMatch = /Content-Type:\s*multipart\/signed;[^\r\n]*(?:\r\n[ \t][^\r\n]*)*/i.exec(text);
		if (!headerMatch)
		{
			return null;
		}
		const boundaryMatch = /boundary\s*=\s*"?([^";\r\n]+)"?/i.exec(headerMatch[0]);
		return boundaryMatch ? boundaryMatch[1] : null;
	}

	/** The signature part's own armored body, stripped of its Content-Type/Content-Description/... headers */
	private static extractSignatureArmor(sigPartBytes : Uint8Array) : string
	{
		const text = new TextDecoder('iso-8859-1').decode(sigPartBytes);
		const idx = text.indexOf('\r\n\r\n');
		const headers = idx === -1 ? '' : text.slice(0, idx);
		const body = idx === -1 ? text : text.slice(idx + 4);
		// most PGP/MIME senders (Thunderbird/Enigmail) leave the signature part as plain 7bit
		// ASCII armor, so `body` is already the right thing to hand to openpgp.readSignature() -
		// but at least one real sender base64-encodes it instead (found live 2026-09-09, a
		// `Content-Transfer-Encoding: base64` header on the pgp-signature part itself), and
		// openpgp.readSignature() then threw "Misformed armored text" on the still-encoded bytes.
		const cte = /^Content-Transfer-Encoding:\s*([^\r\n]+)/im.exec(headers)?.[1]?.trim().toLowerCase();
		if (cte === 'base64')
		{
			// atob() decodes to a binary string (one char per byte) - the same byte-per-char
			// convention already used throughout this file (TextDecoder('iso-8859-1')), and
			// exactly what openpgp.readSignature() expects for its ASCII-armored text argument.
			return atob(body.replace(/\s+/g, ''));
		}
		return body;
	}

	/**
	 * openpgp.js's lightweight build, lazy-loaded as its own code-split chunk via a static dynamic
	 * import() - Rollup resolves/bundles this exactly like any other node_modules import, just
	 * deferred until actually called, so the overwhelming majority of messages (never PGP-signed)
	 * never pay for it at all. Cached: every subsequent call after the first reuses the same
	 * already-resolved module instead of re-importing. Originally added verify-only (signature
	 * checking never needs key generation/encryption), but confirmed live (2026-09-09 spike) that
	 * the lightweight build's packet-level API (`PacketList`, `readKey({binaryKey})`, `.armor()`)
	 * is also enough for armoredKeyToAutocryptKeydata()/autocryptKeydataToArmoredKey() below - no
	 * need for a second, separate full-build load just for Autocrypt key (de)minimization.
	 */
	private static openpgpPromise : Promise<any> | null = null;

	private static loadOpenpgp() : Promise<any>
	{
		if (!MailJmap.openpgpPromise)
		{
			MailJmap.openpgpPromise = import('openpgp/lightweight');
		}
		return MailJmap.openpgpPromise;
	}

	/**
	 * Does any of this key's own User IDs claim the given (already-lowercased) email address?
	 * Checked case-insensitively against the bracketed `<email>` form every real-world UID uses
	 * ("Name <email@example.com>") - falls back to treating the whole UID string as the address
	 * for the rare bare-email-only UID with no display name and no brackets. A key legitimately
	 * carries multiple UIDs (eg. a work and a personal address on the same key), so ANY match is
	 * enough - this only needs to establish "this key at least claims to be usable for that
	 * address", not which UID is the primary one (unlike armoredKeyToAutocryptKeydata()'s own
	 * primary-user-only minimization below, which is a different, unrelated question).
	 */
	private static keyClaimsAddress(key : any, email : string) : boolean
	{
		const uids : string[] = key.getUserIDs?.() || [];
		return uids.some((uid) =>
		{
			const match = /<([^>]+)>\s*$/.exec(uid);
			const uidEmail = match ? match[1] : uid;
			return uidEmail.toLowerCase() === email;
		});
	}

	/**
	 * Autocrypt (https://docs.autocrypt.org/level1.html) `keydata=` is NOT our armored storage
	 * format - it's base64 of a MINIMIZED binary export: "MUST consist of exactly five packets:
	 * signing-capable primary key, user ID, self-signature, encryption-capable subkey, binding
	 * signature" - stripping every other user ID, subkey, third-party certification, and
	 * revocation signature a real-world key may carry. Confirmed live (2026-09-09 spike, full
	 * openpgp npm package used to generate a multi-UID/multi-subkey test fixture, then this exact
	 * logic run against it with the lightweight build) that the primary user's own existing
	 * self-signature and the chosen subkey's own existing binding signature both remain valid once
	 * re-assembled into a fresh, smaller packet list - no re-signing needed (which would require
	 * the private key anyway, unusable for a contact's key we only ever have the public half of).
	 *
	 * @returns null if the key has no valid encryption-capable subkey at all (getEncryptionKey()
	 *  throws for a signing-only key) - not usable for Autocrypt either way, per the spec's own
	 *  mandated 5-packet shape assuming a modern primary-signs/subkey-encrypts layout
	 */
	static async armoredKeyToAutocryptKeydata(armoredKey : string) : Promise<string | null>
	{
		const openpgp = await MailJmap.loadOpenpgp();
		const key = await openpgp.readKey({armoredKey});
		let encryptionKey : any;
		try
		{
			encryptionKey = await key.getEncryptionKey();
		}
		catch (e)
		{
			return null;
		}
		const subkey = key.subkeys.find((sk : any) => sk.getKeyID().equals(encryptionKey.getKeyID()));
		if (!subkey)
		{
			// the primary key packet itself is the "encryption key" (a legacy layout with no
			// separate subkey at all) - doesn't fit Autocrypt's own mandated shape, same
			// "not usable" outcome as no encryption capability at all
			return null;
		}
		const primaryUser = await key.getPrimaryUser();
		const user = key.users[primaryUser.index];
		const selfCertification = user.selfCertifications[user.selfCertifications.length - 1];
		const bindingSignature = subkey.bindingSignatures[subkey.bindingSignatures.length - 1];

		const minimal = new openpgp.PacketList();
		minimal.push(key.keyPacket, user.userID, selfCertification, subkey.keyPacket, bindingSignature);
		const binary : Uint8Array = minimal.write();
		let binaryStr = '';
		for (let i = 0; i < binary.length; i++)
		{
			binaryStr += String.fromCharCode(binary[i]);
		}
		return btoa(binaryStr);
	}

	/**
	 * Reverse of armoredKeyToAutocryptKeydata() above - an incoming Autocrypt/Autocrypt-Gossip
	 * header's `keydata=` (base64 of a minimized binary key) converted back to the ASCII-armored
	 * text our own addressbook storage (ajax_get_pgp_keys()/ajax_set_pgp_keys()) already expects,
	 * so a key learned this way can go through the exact same storage path as any other.
	 */
	static async autocryptKeydataToArmoredKey(keydataBase64 : string) : Promise<string>
	{
		const openpgp = await MailJmap.loadOpenpgp();
		const binaryStr = atob(keydataBase64.replace(/\s+/g, ''));
		const binary = new Uint8Array(binaryStr.length);
		for (let i = 0; i < binaryStr.length; i++)
		{
			binary[i] = binaryStr.charCodeAt(i);
		}
		const key = await openpgp.readKey({binaryKey: binary});
		return key.armor();
	}

	/**
	 * Convert a successfully-parsed `Autocrypt:` header (parseAutocryptHeader()'s own result) into
	 * the `{email, armoredKey, keyFingerprint, keyUid}` shape MailApp.pgpAutoOfferAddToContact()/
	 * pgpKeyAddToContact() (`mail/js/app.ts`) already expect - the SAME shape `verifyPgpSignature()`
	 * populates for its own `keySource==='inline'` case, so both key-discovery sources (a message's
	 * own inline attachment, or its `Autocrypt:` header) feed the identical consent-dialog/auto-add
	 * mechanism without that code needing to know which one it came from.
	 *
	 * @return null if the re-armored key can't be parsed back (shouldn't happen for a
	 *  spec-compliant `keydata=`, but never trust externally-supplied bytes without checking)
	 */
	static async autocryptResultToPgpOffer(result : AutocryptHeaderResult) :
		Promise<{email : string, armoredKey : string, keyFingerprint : string, keyUid : string} | null>
	{
		try
		{
			const armoredKey = await MailJmap.autocryptKeydataToArmoredKey(result.keydata);
			const openpgp = await MailJmap.loadOpenpgp();
			const key = await openpgp.readKey({armoredKey});
			return {armoredKey, email: result.addr, keyFingerprint: key.getFingerprint(), keyUid: key.getUserIDs()[0] || ''};
		}
		catch (e)
		{
			console.error('MailJmap.autocryptResultToPgpOffer(): failed to parse keydata', e);
			return null;
		}
	}

	/**
	 * Parse ONE `Autocrypt:` header's raw value per Autocrypt Level 1's own validation rules
	 * (https://docs.autocrypt.org/level1.html, confirmed via the spec text itself, 2026-09-09) -
	 * Phase 5 item 4's receiving half (doc/ai/projects/mail-pgp-signature-verification.md), pure
	 * parsing logic only, NOT yet wired into any actual "read an incoming message" caller (that
	 * needs the not-yet-built consent dialog + preference from item 5 first - the two are
	 * deliberately being built together per the project doc's own phasing).
	 *
	 * Rules applied, quoting the spec: `addr` and `keydata` are both required; **"If this address
	 * [`addr`] differs from the one in the `From` header, the entire `Autocrypt` header MUST be
	 * treated as invalid"** (hence `fromAddress` is a required param here, not optional); attribute
	 * names starting with `_` are non-critical and silently ignored if unrecognized, but **"[the
	 * MUA] MUST treat the entire `Autocrypt` header as invalid if it encounters a 'critical'
	 * attribute that it doesn't support"** (any non-`_`-prefixed name other than `addr`/`keydata`/
	 * `prefer-encrypt`); `prefer-encrypt` is only ever `'mutual'` for an explicit `prefer-encrypt=
	 * mutual` - **"any other value (or ... does not see the attribute at all)"** means
	 * `'nopreference'`; and the spec's own 10 KiB sender-side cap is enforced defensively here too
	 * (a malicious/corrupted header could exceed it even though a spec-compliant sender never
	 * would).
	 *
	 * Multiple-header handling (**"If there is more than one valid header, this SHOULD be treated
	 * as an error, and all `Autocrypt` headers discarded as invalid"**) and the skip-entirely cases
	 * (`multipart/report`, multiple `From` addresses) are the CALLER's responsibility -
	 * parseAutocryptHeaders() below handles the multiple-header rule for a single message's full
	 * set of raw header values; the content-type/multi-From checks depend on data this pure
	 * per-header parser deliberately doesn't take.
	 *
	 * @param headerValue raw, already-unfolded header value (everything after `Autocrypt:`)
	 * @param fromAddress the message's own From address (lowercased or not, compared case-insensitively)
	 * @return null if the header is malformed/invalid by any of the above rules
	 */
	static parseAutocryptHeader(headerValue : string, fromAddress : string) : AutocryptHeaderResult | null
	{
		if (!headerValue || headerValue.length > 10 * 1024) return null;

		const attrs : Record<string, string> = {};
		for (const part of headerValue.split(';'))
		{
			const trimmed = part.trim();
			if (!trimmed) continue;
			const eq = trimmed.indexOf('=');
			// a malformed attribute (no "=", or a repeated attribute name) can't be told apart from
			// a critical one we don't understand - safest is to reject the whole header, not guess
			if (eq < 0) return null;
			const key = trimmed.substring(0, eq).trim().toLowerCase();
			if (key in attrs) return null;
			attrs[key] = trimmed.substring(eq + 1).trim();
		}

		if (!attrs['addr'] || !attrs['keydata']) return null;
		const addr = attrs['addr'].toLowerCase();
		if (addr !== (fromAddress || '').toLowerCase()) return null;

		for (const key of Object.keys(attrs))
		{
			if (key.startsWith('_')) continue;
			if (key !== 'addr' && key !== 'keydata' && key !== 'prefer-encrypt') return null;
		}

		return {
			addr, keydata: attrs['keydata'],
			preferEncrypt: attrs['prefer-encrypt'] === 'mutual' ? 'mutual' : 'nopreference',
		};
	}

	/**
	 * Parse a message's FULL set of `Autocrypt:` header values (a message may carry more than one -
	 * spec-invalid on its own, see below) and apply the spec's own multiple-header rule: **"If there
	 * is more than one valid header, this SHOULD be treated as an error, and all `Autocrypt` headers
	 * discarded as invalid"** - so this returns the single result ONLY when exactly one of the given
	 * header values parsed successfully, null otherwise (zero valid, or more than one valid).
	 *
	 * @param headerValues raw values of every `Autocrypt:` header line found on the message (JMAP's
	 *  `header:Autocrypt:asRaw` on a real multi-valued header comes back as an array - see RFC 8621
	 *  §4.1.3; the read-side integration this feeds isn't built yet, see parseAutocryptHeader()'s
	 *  own docblock)
	 * @param fromAddress the message's own From address
	 */
	static parseAutocryptHeaders(headerValues : string[], fromAddress : string) : AutocryptHeaderResult | null
	{
		const valid = headerValues
			.map((v) => MailJmap.parseAutocryptHeader(v, fromAddress))
			.filter((r) : r is AutocryptHeaderResult => r !== null);
		return valid.length === 1 ? valid[0] : null;
	}

	/**
	 * Verify a PGP/MIME (RFC 3156) detached signature entirely client-side via openpgp.js - no
	 * server involvement at all, matching this app's established "client-side JMAP-native"
	 * direction (see doc/ai/projects/mail-pgp-signature-verification.md for the full design). A
	 * lighter-weight, self-contained sibling to fetchBody() - takes only a rowId (does its own
	 * Email/get for whatever it needs: bodyStructure to detect/locate the signature, blobId for
	 * the raw bytes, from/attachments to resolve a verification key), so callers (MailApp's own
	 * per-load trigger, mirroring mailvelopeAvailable(mailvelopeDisplay)) don't need to thread
	 * fetchBody()'s own result through - this can run independently, in parallel, without slowing
	 * fetchBody()'s own already-fast body render.
	 *
	 * Key resolution order mirrors the send-side encrypt-recipient lookup (mailvelopeGetCheckRecipients(),
	 * api/js/jsapi/egw_app.ts) for the same reasoning - addressbook first (a key explicitly stored/
	 * trusted by this user), falling back to a key the message carries inline as its own attachment
	 * (a common PGP/MIME MUA convention for a first-time recipient - RFC 8621 already surfaces it as
	 * a normal `application/pgp-keys` attachment, no special JMAP support needed) - with the obvious
	 * trust caveat an inline key carries: it only proves the message was signed by whichever key it
	 * claims, not that the key genuinely belongs to the named sender. `keySource` in the result
	 * lets the UI distinguish the two, matching the three-state model (verified / signed-with-
	 * unknown-key / signature-invalid) setSmimeFlags() already established.
	 *
	 * @returns null if this message isn't PGP-signed at all (the common case - cheap: only the
	 *  lightweight bodyStructure fetch runs before this check, the expensive whole-message download
	 *  and openpgp.js load only happen once a PGP signature is actually confirmed present)
	 */
	async verifyPgpSignature(rowId : string) : Promise<PgpSignatureResult | null>
	{
		if (rowId in this.pgpSignatureCache)
		{
			this.touchPgpCache(rowId);
			return this.pgpSignatureCache[rowId];
		}
		const result = await this.verifyPgpSignatureUncached(rowId);
		this.pgpSignatureCache[rowId] = result;
		this.touchPgpCache(rowId);
		return result;
	}

	/**
	 * Synchronous cache peek, currently informational only - no compose-side "sign with PGP"
	 * mechanism exists yet to auto-check against (Mailvelope's own integration is encrypt-only
	 * today, see doc/ai/projects/mail-pgp-signature-verification.md's "Planned follow-up" #3,
	 * "Mailvelope sign-on-send") - unlike peekPgpEncrypted() below, MailApp.composeMessage() does
	 * NOT currently call this. Returns `undefined` when the message has never been through
	 * verifyPgpSignature() at all, `null` when it was checked and found not PGP-signed, or the
	 * real result otherwise.
	 */
	peekPgpSignature(rowId : string) : PgpSignatureResult | null | undefined
	{
		return this.pgpSignatureCache[rowId];
	}

	/**
	 * Synchronous cache peek for MailApp.composeMessage()'s reply/forward auto-match - the `pgp`
	 * compose-toolbar action is PGP *encryption* (Mailvelope), not signing (see peekPgpSignature()'s
	 * own docblock for why that one has no such consumer yet). Returns `undefined` when the message
	 * has never gone through fetchBody() at all (nothing to go on, so the toggle is left at its
	 * normal default), `true`/`false` otherwise.
	 */
	peekPgpEncrypted(rowId : string) : boolean | undefined
	{
		return this.pgpEncryptedCache[rowId];
	}

	private async verifyPgpSignatureUncached(rowId : string) : Promise<PgpSignatureResult | null>
	{
		try
		{
			const ref = this.messageReference(rowId);
			const token = await this.ensureToken(ref.profileID);
			if (!token)
			{
				return null;
			}
			// see rowAccountId()'s own docblock
			const accountId = MailJmap.rowAccountId(token, ref.mailboxId);
			const args : any = {
				accountId,
				ids: [ref.emailId],
				properties: ['bodyStructure', 'blobId', 'from', 'attachments'],
			};
			if (token.isLocal)
			{
				args.mailboxId = ref.mailboxId;
			}
			const [{got}] = await this.clients[ref.profileID].requestMany((t) => ({got: t.Email.get(args) as any}));
			const email = got.list?.[0];
			const found = email && this.findPgpSignaturePart(email.bodyStructure);
			if (!found || !email.blobId)
			{
				return null;
			}
			const senderEmail = (email.from?.[0]?.email || '').toLowerCase() || null;

			const rawResponse = await this.clients[ref.profileID].downloadBlob({
				accountId, blobId: email.blobId, mimeType: 'message/rfc822', fileName: 'raw.eml',
			});
			const raw = new Uint8Array(await rawResponse.arrayBuffer());
			const boundary = MailJmap.extractMultipartSignedBoundary(raw);
			const sliced = boundary ? MailJmap.sliceMultipartSigned(raw, boundary) : null;
			if (!sliced)
			{
				return {signed: true, verified: false, keySource: 'none', email: senderEmail};
			}
			const armoredSig = MailJmap.extractSignatureArmor(sliced.sigPartBytes);

			// addressbook first, then a same-message inline `application/pgp-keys` attachment
			let armoredKey : string | null = null;
			let keySource : 'addressbook' | 'inline' | 'none' = 'none';
			if (senderEmail)
			{
				try
				{
					const abResult : any = await this.egw.request('addressbook.addressbook_bo.ajax_get_pgp_keys', [[senderEmail]]);
					if (abResult?.[senderEmail])
					{
						armoredKey = abResult[senderEmail];
						keySource = 'addressbook';
					}
				}
				catch (e)
				{
					console.error('MailJmap.verifyPgpSignature(): addressbook key lookup failed', e);
				}
			}
			if (!armoredKey)
			{
				const inlineKeyPart = (email.attachments || []).find((a : any) => (a.type || '').toLowerCase() === 'application/pgp-keys');
				if (inlineKeyPart?.blobId)
				{
					const keyResponse = await this.clients[ref.profileID].downloadBlob({
						accountId, blobId: inlineKeyPart.blobId,
						mimeType: 'application/pgp-keys', fileName: inlineKeyPart.name || 'key.asc',
					});
					armoredKey = await keyResponse.text();
					keySource = 'inline';
				}
			}
			if (!armoredKey)
			{
				return {signed: true, verified: false, keySource: 'none', email: senderEmail};
			}

			const openpgp = await MailJmap.loadOpenpgp();
			const [key, signature, message] = await Promise.all([
				openpgp.readKey({armoredKey}),
				openpgp.readSignature({armoredSignature: armoredSig}),
				openpgp.createMessage({binary: sliced.signedBytes}),
			]);
			const result = await openpgp.verify({message, signature, verificationKeys: [key]});
			let verified = false;
			try
			{
				await result.signatures[0].verified;
				verified = true;
			}
			catch (e)
			{
				verified = false;
			}
			// a cryptographically valid signature from a key that doesn't even CLAIM the sender's
			// address proves nothing about the claimed sender - see PgpSignatureResult.
			// addressMismatch's own docblock. Checked regardless of keySource: an inline
			// (message-supplied, so attacker-controlled on a malicious message) key is the
			// obvious risk, but an addressbook-stored key could equally have been filed under the
			// wrong contact/address by mistake - this is a correctness check on the KEY, not a
			// trust judgement about where it came from.
			let addressMismatch = false;
			if (verified && senderEmail && !MailJmap.keyClaimsAddress(key, senderEmail))
			{
				addressMismatch = true;
				verified = false;
			}
			// display/offer-to-add fields - ONLY for a key that actually verified this message AND
			// wasn't already in the addressbook (see PgpSignatureResult.armoredKey's own docblock);
			// deliberately excludes the addressMismatch case above (verified is already forced false
			// there) - never offer to add a key as "the sender's key" when it doesn't even claim to
			// be theirs.
			const keyDisplay = verified && keySource === 'inline' ?
				{armoredKey, keyFingerprint: key.getFingerprint(), keyUid: key.getUserIDs()[0] || ''} : null;
			return {
				signed: true, verified, keySource, email: senderEmail,
				...(addressMismatch ? {addressMismatch} : {}), ...(keyDisplay ? keyDisplay : {}),
			};
		}
		catch (e)
		{
			console.error('MailJmap.verifyPgpSignature(): failed', e);
			return null;
		}
	}

	/**
	 * Assemble a sanitized, self-contained HTML document for the body iframe's `srcdoc`
	 *
	 * Loads the same `preview.js` (mailto/internal-EGroupware-link activation) the server-rendered
	 * body already uses, unmodified - a `srcdoc` iframe without a `sandbox` attribute is same-
	 * origin with the parent, exactly like the server-rendered one, so this needs no separate
	 * reimplementation of that logic. `<meta>`/`<base>` are explicitly forbidden from the sanitized
	 * body content itself, so a malicious/buggy message can't smuggle in a competing CSP, a
	 * `<meta http-equiv="refresh">`, or hijack relative URLs.
	 *
	 * cid: image references are rewritten to a data-cid attribute here (src is cleared) -
	 * resolved asynchronously after render by resolveInlineImages(), same as external images
	 * already are (resolveExternalImages(), which stashes the blocked URL in `alt` rather than
	 * `src` for the same reason). Leaving the real "cid:" value in `src` would still work once
	 * resolveInlineImages() replaces it on load, but the browser attempts to fetch every `src` the
	 * moment the srcdoc HTML is parsed - long before the 'load' event resolveInlineImages() waits
	 * for - and "cid:" isn't a scheme any img-src CSP can allow, so that doomed attempt always
	 * logs a CSP violation first regardless of how quickly it's swapped out afterward.
	 */
	private assembleBodyHtml(email : any, htmlOptions? : string) : string
	{
		const textParts : any[] = email.textBody || [];
		// same RFC 8621 §4.1.4 fallback-echo gotcha as fetchForReply() above - `htmlBody` is
		// non-empty even for a plain-text-only message (Stalwart echoes the text/plain part into
		// it), so only a part genuinely typed `text/html` counts as "this message has HTML".
		const htmlParts : any[] = (email.htmlBody || []).filter((p) => p.type === 'text/html');
		const useHtml = htmlParts.length > 0 && htmlOptions !== 'only_if_no_text';
		// Apple Mail can split ONE logical body into several sibling text/plain or text/html
		// parts with an inline attachment placed in between them (eg. a file inserted
		// mid-message on iOS/iPadOS/macOS Mail) - a spec-compliant JMAP server returns every one
		// of them in textBody/htmlBody (RFC 8621), so take ALL of them, not just the first, same
		// fix as Api\Mail\Jmap\Imap::emailBodyFields() applies server-side for the classic/
		// shimmed-IMAP path (tickets #128441/#128091).
		const parts = useHtml ? htmlParts : (textParts.length ? textParts : htmlParts);
		const raw = parts.map((p) => email.bodyValues?.[p.partId]?.value || '').join('');
		const isHtml = parts.length > 0 && (useHtml || !textParts.length);

		let body : string;
		if (isHtml)
		{
			const {html: withoutStyles, styles} = MailJmap.extractStyles(raw);
			body = DOMPurify.sanitize(withoutStyles, {
				FORBID_TAGS: ['script', 'meta', 'base', 'object', 'embed', 'applet', 'iframe'],
				ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|tel|cid|data):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
			});
			// Re-prepend styles only AFTER both reparse steps below, not before - deferCidImages()/
			// deferExternalImages() each round-trip `body` through `new DOMParser().parseFromString(
			// html,'text/html')` and return `doc.body.innerHTML`. Confirmed live: a browser's HTML
			// parser auto-relocates a LEADING `<style>` tag into the document's (implicit) `<head>`
			// per the standard HTML5 parsing algorithm's "in head" insertion mode, since nothing
			// before it signals body content has begun - `doc.body.innerHTML` then silently drops it,
			// same end result as DOMPurify's own unconditional stripping, just a completely different
			// mechanism one step later.
			body = MailJmap.deferCidImages(body);
			body = this.deferExternalImages(body);
			body = styles + body;
		}
		else
		{
			body = MailJmap.textToHtml(raw);
		}
		return this.wrapDocument(body);
	}

	/**
	 * Pull `<style>...</style>` blocks out of a raw HTML mail body and return them separately,
	 * sanitized - DOMPurify.sanitize() unconditionally strips `<style>` elements no matter what
	 * (confirmed live: even `ADD_TAGS: ['style']` has no effect, in both jsdom AND a real Chrome -
	 * DOMPurify just doesn't support allow-listing this tag at all), so assembleBodyHtml() lost
	 * every HTML mail's own stylesheet entirely once message rendering moved to this client-side
	 * DOMPurify path - found live, ticket #126181 (Birgit, relaying a customer: an ERP-generated
	 * report email's `.datagrid table` CSS - borders, header background colour, zebra-striped rows
	 * - rendered as a plain unstyled table, while eMClient showed it correctly).
	 *
	 * Mirrors the server-side equivalent (Api\Html\HtmLawed::getStyles(), Api\Mail\
	 * BodyDecoding::getStyles()) that the classic/shim-backed HtmLawed::purify() path already
	 * applies - extract, strip the same handful of known-dangerous CSS constructs, re-inject
	 * afterward - since a genuine JMAP (Stalwart) account's body never goes through HtmLawed at
	 * all and relies entirely on THIS client-side sanitization. `url(http://...)`/`@import` of an
	 * external resource is deliberately NOT stripped here (unlike the server-side equivalent) -
	 * wrapDocument()'s own CSP (externalContentCsp()) already governs every resource a style rule
	 * can reference (img-src/font-src cover a CSS `url()` exactly like an `<img src>`, and
	 * style-src itself is restricted to the same allowed origins) regardless of where in the
	 * document it's referenced from, so that class of risk is already covered - no need to
	 * duplicate it here by text-stripping, which could clumsily break legitimate `url()` colour/
	 * pattern values for same-origin or data: references.
	 *
	 * @return {html, styles} - `html` with every `<style>` block removed, `styles` the sanitized
	 *  blocks concatenated (possibly empty), each re-wrapped in `<style>...</style>`
	 */
	private static extractStyles(html : string) : {html : string, styles : string}
	{
		if (!/<style[\s>]/i.test(html))
		{
			return {html, styles: ''};
		}
		// Drop a whole HTML comment that wraps a <style> tag, BEFORE extracting <style> tags below -
		// mirrors Api\Html\HtmLawed::getStyles()/Api\Mail\BodyDecoding::getStyles()'s identical
		// whole-comment strip (ticket #127551): an MSO/Outlook conditional comment routinely wraps
		// an entire <style> block (`<!--[if gt mso 15]><style>...</style><![endif]-->`)
		// specifically so ONLY Outlook applies it - the extraction regex right below has no
		// comment-awareness at all, so without this it pulls that <style> out and re-applies it
		// (re-wrapped in a fresh <style> tag, prepended AFTER DOMPurify.sanitize() has already run)
		// for every viewer regardless, while DOMPurify silently drops the now-empty leftover
		// comment markers - so dev tools show a clean, uncommented <style> tag with no trace of
		// the conditional ever having wrapped it. Only removed when the comment's OWN content
		// contains a <style> tag - the legacy `<style><!-- real css --></style>` old-browser-hiding
		// wrapper has the comment INSIDE the <style> tag instead, so its content never matches
		// `<style` here, and its CSS content survives as plain (harmless) text inside the <style>
		// element.
		html = html.replace(/<!--([\s\S]*?)-->/g, (match, content) => /<style/i.test(content) ? '' : match);

		let styles = '';
		const withoutStyles = html.replace(/<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/gi, (_match, css) =>
		{
			// same CSS-security denylist as HtmLawed::getStyles()/BodyDecoding::getStyles() -
			// 'expression(' (old IE only) and '-moz-binding' (old Firefox XBL only) are both dead
			// in every browser this ships to today, kept only for parity with the server-side list.
			let cleaned = css.replace(/(javascript|expression|-moz-binding)/gi, '');
			// the legacy `<style><!-- real css --></style>` old-browser-hiding wrapper has its
			// comment markers INSIDE the captured css text (same convention HtmLawed::getStyles()/
			// BodyDecoding::getStyles() handle) - drop just the bare marker substrings so that CSS
			// content survives the sanitize() pass below unharmed (which would otherwise treat
			// the whole thing as one HTML comment and discard it, markers and content alike).
			cleaned = cleaned.replace(/<!--|-->/g, '');
			// Extra hardening: this extracted block is concatenated back into `styles` after
			// DOMPurify.sanitize() has already run over the rest of the body (assembleBodyHtml()/
			// fetchForReply() below), so nothing downstream re-sanitizes it - run it through
			// DOMPurify too, with every tag/attribute forbidden, keeping only decoded text content.
			// Legitimate CSS has no legitimate use for an actual HTML tag inside it.
			const textOnly = DOMPurify.sanitize(cleaned, {ALLOWED_TAGS: [], ALLOWED_ATTR: []});
			styles += `<style>${textOnly}</style>`;
			return '';
		});
		return {html: withoutStyles, styles};
	}

	/**
	 * Move every `<img src="cid:...">` to `data-cid="..."` with `src` cleared, so the browser
	 * never attempts (and CSP-blocks) the "cid:" scheme on initial render - see
	 * assembleBodyHtml()'s own docblock. resolveInlineImages() looks for `img[data-cid]` instead.
	 */
	private static deferCidImages(html : string) : string
	{
		const doc = new DOMParser().parseFromString(html, 'text/html');
		doc.querySelectorAll('img[src^="cid:"]').forEach((img) =>
		{
			img.setAttribute('data-cid', img.getAttribute('src').substring(4));
			img.removeAttribute('src');
		});
		return doc.body.innerHTML;
	}

	/**
	 * Mirror of Api\Html\HtmLawed's server-side "block external images for privacy, and always
	 * route a plain http: image through the image_proxy safety net" logic - lost when this
	 * message's HTML body rendering moved from server-rendered (HtmLawed::purify(), still used
	 * by the classic fallback body and by structureToHtml()'s S/MIME/TNEF path) to this
	 * client-side DOMPurify path, which has no equivalent step at all. Found live 2026-09-23 via
	 * a real customer's forum report (a newsletter's own http:// logo silently failing to load
	 * under Firefox, with no "show images"/proxy fallback ever offered).
	 *
	 * Every non-cid/non-data/non-same-origin `<img src>` is deferred into the exact same
	 * `alt="... [blocked external image:<url>]"` + placeholder-icon convention
	 * MailApp.resolveExternalImages() already expects and already handles unchanged - its own
	 * domain-allowlist/preference prompt UI, and the image_proxy http-\>https/proxy rewrite on
	 * "show" - UNLESS the 'allowExternalIMGs' preference is 'Always' (1) AND this isn't a plain
	 * http: url, exactly mirroring HtmLawed's own condition: a plain http: image is deferred
	 * regardless of that preference, so it only ever reaches the browser already rewritten
	 * through image_proxy, never as a raw http: request.
	 *
	 * The same-origin exemption of externalUrlFilter() deliberately does NOT cover `/webdav.php` (ticket
	 * #125961): such a URL only works for whoever has this exact account's own session, so it is
	 * no safer than any other external image reference and must go through the same
	 * block/allow-domain treatment, not be trusted merely for sharing this webserver's origin.
	 */
	private deferExternalImages(html : string) : string
	{
		const doc = new DOMParser().parseFromString(html, 'text/html');
		const isBlocked = this.externalUrlFilter();

		doc.querySelectorAll('img[src]').forEach((img : HTMLImageElement) =>
		{
			const src = img.getAttribute('src');
			if (!isBlocked(src))
			{
				return;
			}
			const alt = (img.getAttribute('alt') || '')+MailJmap.BLOCKED_IMAGE_MARKER+src+']';
			img.setAttribute('alt', alt);
			if (!img.hasAttribute('title'))
			{
				img.setAttribute('title', alt);
			}
			img.setAttribute('src', this.egw.image('no-image-shown', 'mail'));
			// the browser prefers srcset over src, which would bypass the placeholder -
			// parked here and restored by showExternalContent()
			if (img.hasAttribute('srcset'))
			{
				img.setAttribute('data-blocked-srcset', img.getAttribute('srcset'));
				img.removeAttribute('srcset');
			}
		});
		return doc.body.innerHTML;
	}

	/** alt-text marker shared with MailApp.resolveExternalImages() and Api\Html\HtmLawed */
	private static readonly BLOCKED_IMAGE_MARKER = ' [blocked external image:';

	/**
	 * Host (incl. port) of a url, as the allowExternalDomains preference stores it
	 *
	 * A relative url is resolved against the page, as the body document loads it from there.
	 */
	public static urlHost(url : string) : string
	{
		try
		{
			return new URL(url.trim(), window.location.href).host;
		}
		catch (e)
		{
			return url.trim().replace(/^(https?:)?\/\//i, '').split(/[/?#]/)[0];
		}
	}

	/**
	 * Which urls of a message body the 'allowExternalIMGs' / 'allowExternalDomains' preferences
	 * block, mirroring HtmLawed's `($allowIMGs != 1 && !in_array($domain, $domains)) || $isHttp`:
	 * a plain http: url is always blocked, regardless of preference/allowlist, so it only ever
	 * reaches the browser rewritten through image_proxy, never as a raw http: request.
	 *
	 * @return callback returning true for a blocked url
	 */
	private externalUrlFilter() : (url : string) => boolean
	{
		const allowIMGs = Number(this.egw.preference('allowExternalIMGs', 'mail') ?? 2);
		const allowedDomains = this.allowedExternalDomains();
		const webserverUrl = this.egw.webserverUrl || '';

		return (url : string) =>
		{
			url = (url || '').trim();
			// same-origin, but not /webdav.php (ticket #125961, see deferExternalImages())
			const isOwnWebdav = webserverUrl && url.startsWith(webserverUrl) &&
				url.slice(webserverUrl.length).startsWith('/webdav.php');
			if (!url || /^(cid|data|blob):/i.test(url) || url.startsWith('#') ||
				(webserverUrl && url.startsWith(webserverUrl) && !isOwnWebdav))
			{
				return false;
			}
			const domain = url.replace(/^(https?:)?\/\//i, '').split('/')[0];
			return /^http:/i.test(url) || !(allowIMGs === 1 || allowedDomains.indexOf(domain) !== -1);
		};
	}

	private allowedExternalDomains() : string[]
	{
		return Object.values(this.egw.preference('allowExternalDomains', 'mail') || {});
	}

	/**
	 * The external-content directives of the body document's CSP - the actual privacy boundary,
	 * as it applies to every way a message can reference a url, not just the `<img src>`
	 * deferExternalImages() rewrites: inline `style` and `<style>` url()/@import/@font-face,
	 * `background`, `srcset`, `poster`, `<video>`/`<audio>`/`<source>`, SVG `<image>`.
	 *
	 * Blocking lists only our own origins and the allowlisted domains (https only), allowing adds
	 * `https:` - plain http: is never allowed, it has to go through image_proxy.
	 * Our own sources are listed explicitly (with their path), as Firefox does not resolve 'self'
	 * for a srcdoc meta-tag CSP.
	 *
	 * @param showExternal true: allow all (https) external content, false: use the preferences
	 */
	private externalContentCsp(showExternal : boolean) : string
	{
		const sources = new Set<string>();
		// EGroupware itself and the image proxy only by their path, not their whole origin:
		// anything else served by the same webserver (eg. a tracker) is as external as any other host
		for (const url of [(this.egw.webserverUrl || '').replace(/\/*$/, '/'), this.app?.image_proxy])
		{
			try
			{
				const parsed = new URL(url, window.location.href);
				if (parsed.protocol.startsWith('http'))
				{
					sources.add(parsed.origin+parsed.pathname.replace(/[^/]*$/, ''));
				}
			}
			catch (e) {}	// eg. image_proxy's 'https://' default, which is no url
		}
		if (showExternal || Number(this.egw.preference('allowExternalIMGs', 'mail') ?? 2) === 1)
		{
			sources.add('https:');
		}
		else
		{
			// only plain hostnames, anything else (eg. a stray url) could widen or break the policy
			this.allowedExternalDomains().filter((domain) => /^[a-z0-9.-]+(:\d+)?$/i.test(domain))
				.forEach((domain) => sources.add('https://'+domain));
		}
		const src = [...sources].join(' ');
		return `img-src ${src} blob: data:; media-src ${src} blob: data:; font-src ${src} data:; ` +
			`style-src ${src} 'unsafe-inline'`;
	}

	/**
	 * Urls the external-content CSP blocks, which are not an already deferred `<img src>`.
	 *
	 * Gives MailApp.resolveExternalImages() something to offer "Show" for, as eg. a body whose
	 * only external content is a CSS background would otherwise be blocked silently, and the hosts
	 * "Show"/"Allow" would load content from.
	 * Only used for the banner, the CSP blocks those urls whether they are detected here or not.
	 *
	 * @return blocked urls in document order, without duplicates
	 */
	private findBlockedExternalUrls(body : string) : string[]
	{
		const isBlocked = this.externalUrlFilter();
		const doc = new DOMParser().parseFromString(body, 'text/html');
		const cssUrls = (css : string) => [
			...[...css.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi)].map((match) => match[2]),
			...[...css.matchAll(/@import\s+(['"])([^'"]*)\1/gi)].map((match) => match[2]),
		];
		const srcsetUrls = (srcset : string) => srcset.split(',').map((candidate) => candidate.trim().split(/\s+/)[0]);

		const blocked = new Set<string>();
		for (const element of Array.from(doc.querySelectorAll('*')))
		{
			const urls : string[] = [];
			if (element.localName === 'style')
			{
				urls.push(...cssUrls(element.textContent));
			}
			for (const attr of Array.from(element.attributes))
			{
				switch (attr.localName)
				{
					case 'style':
						urls.push(...cssUrls(attr.value));
						break;
					case 'src':
					case 'background':
					case 'poster':
						urls.push(attr.value);
						break;
					case 'srcset':
						urls.push(...srcsetUrls(attr.value));
						break;
					case 'href':	// href and xlink:href of SVG's <image>, <use>, <feImage>
						if (element.namespaceURI === 'http://www.w3.org/2000/svg' && element.localName !== 'a')
						{
							urls.push(attr.value);
						}
						break;
				}
			}
			urls.filter(isBlocked).forEach((url) => blocked.add(url));
		}
		return [...blocked];
	}

	/**
	 * Hard-remove every external url externalUrlFilter() blocks from a quoted/forwarded/edit-as-
	 * new body - every vector findBlockedExternalUrl() already knows about (inline style/<style>
	 * url()/@import, background, poster, srcset, SVG <image>/<use>/<feImage> href, and any
	 * element's own `src`, not just `<img>`), not only `<img src>`.
	 *
	 * Found live 2026-10-09 (ralf): deferExternalImages()'s CSP-based soft-block only protects the
	 * message-VIEW iframe. The compose editor (TinyMCE) has no CSP of its own, so a live external
	 * url surviving into a quoted body is fetched by the browser the instant it's inserted into
	 * the editor's DOM - and worse, gets re-SENT as part of a brand-new message the quoting user
	 * authored, reaching a tracker on behalf of a recipient who never received the original mail
	 * at all ("spreading" the tracking, not just locally displaying it).
	 *
	 * Unlike deferExternalImages() (a soft, restorable placeholder - there is no "Show"/"Allow" UI
	 * inside compose to restore one), a blocked reference here is removed outright: an element
	 * whose own purpose is that one url (img/video/audio/source/input[type=image]) is removed
	 * entirely rather than left as an empty, broken-looking placeholder; a `background`/`poster`
	 * attribute, a srcset candidate, or a CSS `url()`/`@import` is just dropped, keeping the rest
	 * of the element/rule/declaration intact. An ALLOWED url (an allowlisted domain, or the
	 * 'Always' preference) is left completely unchanged, exactly like any other image - same
	 * shared blocking decision as the view path (externalUrlFilter()).
	 */
	private sanitizeExternalContentForQuoting(html : string) : string
	{
		const isBlocked = this.externalUrlFilter();
		// A <template> fragment parse - NOT new DOMParser().parseFromString(html, 'text/html') -
		// deliberately: the latter builds a full document, and a bare leading <style> (a real,
		// common shape for an HTML email's own embedded CSS) gets hoisted into its <head> by the
		// HTML parser's own tree-construction rules, silently vanishing from `doc.body.innerHTML`.
		// A template's content is parsed as a plain fragment - no head/body split, nothing hoisted.
		const template = document.createElement('template');
		template.innerHTML = html;
		const root = template.content;
		const sanitizeCss = (css : string) : string => css
			.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (match, _q, url) => isBlocked(url) ? 'url()' : match)
			.replace(/@import\s+(['"])([^'"]*)\1\s*;?/gi, (match, _q, url) => isBlocked(url) ? '' : match);
		const sanitizeSrcset = (srcset : string) : string => srcset.split(',')
			.map((candidate) => candidate.trim())
			.filter((candidate) => candidate && !isBlocked(candidate.split(/\s+/)[0]))
			.join(', ');

		root.querySelectorAll('style').forEach((style) =>
		{
			style.textContent = sanitizeCss(style.textContent || '');
		});
		Array.from(root.querySelectorAll('*')).forEach((element) =>
		{
			for (const attr of Array.from(element.attributes))
			{
				switch (attr.localName)
				{
					case 'style':
						element.setAttribute('style', sanitizeCss(attr.value));
						break;
					case 'src':
					case 'background':
					case 'poster':
						if (isBlocked(attr.value))
						{
							if (attr.localName === 'src')
							{
								element.remove();
								return;
							}
							element.removeAttribute(attr.localName);
						}
						break;
					case 'srcset':
					{
						const sanitized = sanitizeSrcset(attr.value);
						if (sanitized)
						{
							element.setAttribute('srcset', sanitized);
						}
						else
						{
							element.removeAttribute('srcset');
						}
						break;
					}
					case 'href':	// href and xlink:href of SVG's <image>, <use>, <feImage>
						if (element.namespaceURI === 'http://www.w3.org/2000/svg' && element.localName !== 'a' &&
							isBlocked(attr.value))
						{
							element.removeAttribute('href');
						}
						break;
				}
			}
		});
		return template.innerHTML;
	}

	/**
	 * Render an already wrapDocument()-wrapped body again, showing its external content:
	 * deferred images get their url back (http: ones through image_proxy) and the CSP allows
	 * https: external content - which can only be widened by a new document, not in place.
	 *
	 * Used for the "Show"/"Allow" buttons of MailApp.resolveExternalImages().
	 *
	 * @param html srcdoc of the body iframe
	 * @return srcdoc to show external content
	 */
	public showExternalContent(html : string) : string
	{
		const doc = new DOMParser().parseFromString(html, 'text/html');
		const imageProxy = this.app?.image_proxy || 'https://';

		doc.querySelectorAll('img[alt*="'+MailJmap.BLOCKED_IMAGE_MARKER.trim()+'"]').forEach((img : HTMLImageElement) =>
		{
			const marked = img.getAttribute('alt');
			const start = marked.lastIndexOf(MailJmap.BLOCKED_IMAGE_MARKER.trim());
			const url = marked.substring(start+MailJmap.BLOCKED_IMAGE_MARKER.trim().length, marked.lastIndexOf(']'));
			const alt = marked.substring(0, start).trim();

			img.setAttribute('src', /^http:\/\//i.test(url) ? url.replace(/^http:\/\//i, imageProxy) : url);
			if (alt)
			{
				img.setAttribute('alt', alt);
			}
			else
			{
				img.removeAttribute('alt');
			}
			if (img.getAttribute('title') === marked)
			{
				img.removeAttribute('title');
			}
			if (img.hasAttribute('data-blocked-srcset'))
			{
				img.setAttribute('srcset', img.getAttribute('data-blocked-srcset'));
				img.removeAttribute('data-blocked-srcset');
			}
		});
		doc.body.removeAttribute('data-blocked-external');
		doc.body.removeAttribute('data-blocked-hosts');

		const meta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
		meta?.setAttribute('content', meta.getAttribute('content')
			.split(';').map((directive) => directive.trim())
			.filter((directive) => !/^(img|media|font|style)-src\b/.test(directive))
			.concat(this.externalContentCsp(true)).join('; '));

		return '<!DOCTYPE html>'+doc.documentElement.outerHTML;
	}

	/**
	 * Wrap already-sanitized body HTML into a self-contained document for the body iframe's
	 * `srcdoc` - shared by assembleBodyHtml() (normal mail) and fetchBody()'s PGP path.
	 *
	 * Runs no script at all (script-src 'none'): unlike the server-rendered body, which loads
	 * preview.js, mailto/internal-EGroupware-link activation is attached from the outer page by
	 * bodyLinks.ts's activateBodyLinks() (MailApp's iframe 'load' listener), just like
	 * resolveInlineImages() and resolveBarePdfEmbed(). `<meta>`/`<base>` are explicitly forbidden from the sanitized
	 * body content itself (assembleBodyHtml()'s DOMPurify config), so a malicious/buggy message
	 * can't smuggle in a competing CSP, a `<meta http-equiv="refresh">`, or hijack relative URLs.
	 *
	 * cid: image references are left as-is here - resolved asynchronously after render by
	 * resolveInlineImages(), same as external images already are (resolveExternalImages()).
	 *
	 * External content is blocked by the CSP according to the user's preferences (see
	 * externalContentCsp()), for every caller - including S/MIME bodies rendered by the server.
	 *
	 * @param body
	 * @param forMailvelope true only for fetchBody()'s own PGP branch - leaves frame-src at its
	 *  page-default 'self' instead of forcing 'none', matching every OTHER context Mailvelope
	 *  already runs in unmodified (stylite/js/app.ts's InfoLog description editor/tooltip - plain
	 *  pages, no frame-src override at all - MessageDisplayHandler.php's own identical 'none'
	 *  hardening is 2020's "stricter CSP policy for mail body", predating Mailvelope integration
	 *  entirely and never meant to interact with it). connect-src/manifest-src stay 'none' either
	 *  way - unrelated to what actually blocked Mailvelope here (found live 2026-09-08: a
	 *  `frame-src 'none'`-forbidden `chrome-extension://` iframe, not any connect-src/XHR need).
	 */
	private wrapDocument(body : string, forMailvelope : boolean = false) : string
	{
		// frame-src/object-src both need 'blob:' (not just 'none'/'self') for the bare-PDF case
		// still falling back to resolveBarePdfEmbed() (S/MIME/TNEF's own bare-PDF-body variants,
		// not yet given a real URL to point at - see structureToHtml()'s own docblock) - Chrome's
		// built-in PDF viewer, loading an <embed>'s blob: URL, hits both directives (found live via
		// the exact console violations: "Framing 'blob:...' violates ... frame-src 'none'" AND a
		// separate object-src check) - safe to allow broadly for this document specifically: a
		// blob: URL is only ever creatable by THIS SAME script (URL.createObjectURL()), a message
		// body's own HTML can never itself supply one, so this adds no attacker-reachable
		// capability.
		//
		// ticket #125641 follow-up (2026-10-13): this document's own origin ALSO needed now,
		// alongside blob: - the plain (non-S/MIME, non-TNEF) bare-PDF-body case (structureToHtml()'s
		// own embed, when resolveBare() could supply a rowId/blobId) points its <embed> at a real,
		// same-origin mail.EGroupware\Mail\Ui.getAttachment URL instead of a blob: one, for the
		// exact same reason the main attachment-view flow does: a real filename/working print/
		// fillable forms for the browser's own native viewer, none of which a blob: URL ever gave
		// its Download button (found live, ralf: "Loading plugin data from '...getAttachment...'
		// violates ... object-src blob:"). The literal origin string, NOT the 'self' keyword - found
		// live (ralf) 'self' does not resolve to this app's own origin for a CSP set via an
		// about:srcdoc document's own <meta> tag the way it would for a normal page (confirmed by
		// the SAME violation persisting with 'self' added) - this document's `location.origin` at
		// the time THIS (the real, top-level, non-srcdoc) page builds the string is exactly this
		// app's own origin regardless. Safe to widen: DOMPurify's own FORBID_TAGS (assembleBodyHtml()'s
		// config) already strips <embed>/<iframe>/<object> from a message's own sanitized HTML
		// entirely, and script-src 'none' here blocks any injected script from ever placing one via
		// the DOM either - the only things that can ever add one to THIS document are our own
		// trusted server-rendered markup and our own trusted outer-page JS (resolveBarePdfEmbed(),
		// attachmentIndex.ts), never message-supplied content.
		const ownOrigin = location.origin;
		const csp = "frame-src " + (forMailvelope ? "'self'" : `blob: ${ownOrigin}`) + "; " +
			"connect-src 'none'; manifest-src 'none'; script-src 'none'; object-src blob: " + ownOrigin + "; " +
			this.externalContentCsp(false);
		// tells MailApp.resolveExternalImages() to offer "Show" for content the CSP blocks,
		// and which hosts that would load content from
		const blockedUrls = this.findBlockedExternalUrls(body);
		const escapeAttr = (value : string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
		const bodyAttrs = blockedUrls.length ? ` data-blocked-external="${escapeAttr(blockedUrls[0])}"` +
			` data-blocked-hosts="${escapeAttr([...new Set(blockedUrls.map(MailJmap.urlHost))].join(' '))}"` : '';

		return `<!DOCTYPE html><html><head><meta charset="utf-8">` +
			`<meta http-equiv="Content-Security-Policy" content="${csp}">` +
			// found live (ralf, ticket #126241 follow-up): an ALLOWED external image (allowlisted
			// domain, or 'Always') can still render as a broken image - many sites hotlink-protect
			// based on the Referer header, which a plain <img src> cross-origin fetch sends by
			// default (this document's own URL would otherwise leak to every external image/link
			// target in the mail body too, a privacy leak independent of hotlink-protection)
			`<meta name="referrer" content="no-referrer">` +
			`<link rel="stylesheet" href="${this.app?.preview_css || this.egw.link('/mail/templates/default/preview.css')}">` +
			`<style>${defaultFontCssRule()}</style>` +
			`</head><body${bodyAttrs}><div class="mailDisplayBody mailDefaultFont"><table width="100%" style="table-layout:fixed">` +
			`<tr><td class="td_display">${body}</td></tr></table></div></body></html>`;
	}

	/** text/plain -> escaped, auto-linked, <pre>-wrapped HTML - mirrors mail_ui::getdisplayableBody() */
	private static textToHtml(text : string) : string
	{
		const escaped = (text || '')
			.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
		const linked = escaped.replace(/((?:https?:\/\/|www\.)[^\s<>"]+)/gi, (url) =>
		{
			const href = url.toLowerCase().startsWith('http') ? url : 'https://' + url;
			return `<a href="${href}" target="_blank" rel="noopener noreferrer">${url}</a>`;
		});
		return DOMPurify.sanitize(`<pre>${linked}</pre>`, {ALLOWED_TAGS: ['pre', 'a'], ALLOWED_ATTR: ['href', 'target', 'rel']});
	}

	/**
	 * Resolve `cid:` image references left untouched by assembleBodyHtml(), after the srcdoc body
	 * has actually rendered - same deliberately-asynchronous, post-load pattern app.ts's
	 * resolveExternalImages() already uses for remote images.
	 *
	 * Uniformly via JMAP Blob download (client.downloadBlob()) for both backends - Stalwart's own
	 * blobId downloads directly from Stalwart; the local shim's blobId is self-describing
	 * (JmapShim.php's bodyPartToJmap() docblock) and resolved by its own download() endpoint
	 * (mail/jmap.php's "download" branch) - no more mail_ui::displayImage() dependency for this
	 * fast path (that endpoint is still used by the legacy server-rendered fallback page). Object
	 * URLs are revoked again the next time this row's body is (re-)rendered.
	 */
	private objectUrls : Record<string, string[]> = {};

	/**
	 * Rows that may hold object URLs (objectUrls, attachmentViewUrls), least recently resolved first
	 *
	 * Only the row in the preview pane (or the single-message dialog) is on screen, but every row
	 * ever previewed kept its blobs - inline images, viewable attachments, a PDF's rendered pages -
	 * until the page was closed, so a mail tab left open for days held every one of them. The most
	 * recent MAX_ROWS_WITH_URLS are kept, so flipping back and forth between a handful of messages
	 * does not download their attachments again each time.
	 */
	private rowsWithUrls : string[] = [];

	private static readonly MAX_ROWS_WITH_URLS = 10;

	/**
	 * Mark a row as the most recently resolved, and revoke the URLs of any row that falls out of
	 * the most recent MAX_ROWS_WITH_URLS
	 */
	private touchRowUrls(rowId : string) : void
	{
		const index = this.rowsWithUrls.indexOf(rowId);
		if (index !== -1)
		{
			this.rowsWithUrls.splice(index, 1);
		}
		this.rowsWithUrls.push(rowId);
		while (this.rowsWithUrls.length > MailJmap.MAX_ROWS_WITH_URLS)
		{
			const evicted = this.rowsWithUrls.shift();
			(this.objectUrls[evicted] || []).forEach(url => URL.revokeObjectURL(url));
			delete this.objectUrls[evicted];
			this.revokeAttachmentViewUrls(evicted);
		}
	}

	/**
	 * Resolve a bare PDF's base64 payload (Jmap\Imap::structureToHtml()'s "whole message is one
	 * PDF, no separate body" branch, ticket #125171) into a real blob: URL - Chrome's built-in PDF
	 * viewer flatly refuses to render a PDF from a data: URI at all (confirmed live: neither
	 * <embed> nor <iframe> with a data:application/pdf;base64,... src shows anything but a blank/
	 * broken-plugin area, no CSP/iframe-nesting involved), so the server emits a data-* attribute
	 * instead of a data: URI src for this one case (unlike the image case, or inlineCidImages()'s
	 * own data: URI use for a cid: image - both unaffected by this PDF-viewer-specific quirk).
	 *
	 * Deliberately called from HERE (the outer page, alongside resolveInlineImages() on the exact
	 * same iframe) rather than relying on preview.js's own top-level code to do it from INSIDE that
	 * srcdoc iframe - found live (ralf): preview.js's script tag is present and its own fetched
	 * content is up to date, yet none of its top-level code (not even the pre-existing click
	 * listener) actually runs in this specific srcdoc context, for reasons not fully understood.
	 * This outer-page call site is already proven reliable against the same iframe either way.
	 *
	 * Uses `doc.defaultView.URL.createObjectURL()` - the IFRAME's OWN Blob URL registry, not this
	 * outer page's - found live (ralf, exact console output): "Loading plugin data from ''"
	 * followed by "Framing 'blob:...' violates ... frame-src 'none'". Chrome partitions the Blob
	 * URL store per document/frame - a blob: URL created via this outer page's own global `URL`
	 * resolves to nothing at all once assigned inside the (same-origin, but distinct) srcdoc
	 * iframe, which is a DIFFERENT failure from the frame-src block also present in that same
	 * message (see wrapDocument()'s own CSP, which now allows `blob:` there specifically for this).
	 */
	resolveBarePdfEmbed(doc : Document) : void
	{
		doc.querySelectorAll('embed[data-bare-pdf-base64]').forEach((embed) =>
		{
			const base64 = embed.getAttribute('data-bare-pdf-base64');
			embed.removeAttribute('data-bare-pdf-base64');
			try
			{
				const binary = atob(base64);
				const bytes = new Uint8Array(binary.length);
				for (let i = 0; i < binary.length; i++)
				{
					bytes[i] = binary.charCodeAt(i);
				}
				const iframeURL = (doc.defaultView as any)?.URL || URL;
				(embed as HTMLElement).setAttribute('src',
					iframeURL.createObjectURL(new Blob([bytes], {type: 'application/pdf'})));
			}
			catch (e)
			{
				console.error('MailJmap.resolveBarePdfEmbed(): failed', e);
			}
		});
	}

	async resolveInlineImages(doc : Document, rowId : string, result : Extract<JmapBodyResult, { special : false }>) : Promise<void>
	{
		(this.objectUrls[rowId] || []).forEach(url => URL.revokeObjectURL(url));
		this.objectUrls[rowId] = [];
		this.touchRowUrls(rowId);

		// assembleBodyHtml()'s deferCidImages() already moved "cid:..." out of src into data-cid
		// (and cleared src) before this HTML ever reached the iframe, so the browser never
		// attempted - and CSP-blocked - the "cid:" scheme in the first place
		const images = Array.from(doc.querySelectorAll('img[data-cid]')) as HTMLImageElement[];
		if (!images.length)
		{
			return;
		}
		// RFC 2045's Content-ID header value is conventionally written wrapped in angle brackets
		// (eg. "<checkmk_logo.png>"), and a real JMAP server (Stalwart) can return
		// EmailBodyPart.cid as that raw header value verbatim - but the "cid:" URI scheme
		// (RFC 2392, and this widget's own data-cid attribute) never includes the brackets, so an
		// unstripped "<checkmk_logo.png>" key here would never match
		const stripCidBrackets = (cid : string) => cid.trim().replace(/^</, '').replace(/>$/, '');

		const byCid : Record<string, any> = {};
		result.attachments.forEach((att : any) =>
		{
			if (att.cid)
			{
				byCid[stripCidBrackets(att.cid)] = att;
			}
		});

		await Promise.all(images.map(async(img) =>
		{
			const cid = stripCidBrackets(decodeURIComponent(img.getAttribute('data-cid')));
			const attachment = byCid[cid];
			if (!attachment)
			{
				return;
			}
			try
			{
				const response = await this.clients[result.profileID].downloadBlob({
					accountId: result.accountId,
					blobId: attachment.blobId,
					mimeType: attachment.type,
					fileName: attachment.name || 'image',
				});
				const url = URL.createObjectURL(MailJmap.withKnownType(await response.blob(), attachment.type));
				if (!this.rowsWithUrls.includes(rowId))
				{
					// newer messages were previewed while this downloaded - nobody is looking at this one
					URL.revokeObjectURL(url);
					return;
				}
				this.objectUrls[rowId].push(url);
				img.src = url;
			}
			catch (e)
			{
				console.error('MailJmap.resolveInlineImages(): failed for cid', cid, e);
			}
		}));
	}

	/**
	 * Direct GET against our own mail/jmap.php?download endpoint (JmapImap::download()), bypassing
	 * client.downloadBlob() entirely - for an 'smime:' blobId (JmapImap::smimeAttachments()'s
	 * scheme, ticket #124661), downloadBlob() would resolve against THIS session's own advertised
	 * downloadUrl template. For a real Stalwart account that points at STALWART's own blob
	 * endpoint, which has no notion of our custom scheme and would 404 - the smime: blobId is only
	 * ever meaningful to our own PHP (it re-decrypts the message itself, see
	 * JmapImap::smimeAttachmentBytes()). A shim-backed account's downloadUrl already points here
	 * too, so this is also just a harmless direct route for that backend.
	 */
	private fetchSmimeBlob(profileID : string, blobId : string, mimeType : string, filename : string) : Promise<Response>
	{
		const url = this.egw.webserverUrl + '/mail/jmap.php?' + new URLSearchParams({
			download: '1',
			accountId: profileID,
			blobId,
			type: mimeType || 'application/octet-stream',
			name: filename || 'attachment',
		}).toString();
		return window.fetch(url, {credentials: 'same-origin'});
	}

	/**
	 * Download one attachment via JMAP Blob download and trigger a browser save - same
	 * client.downloadBlob() + Blob mechanism resolveInlineImages() already uses to display cid:
	 * images, uniformly for both backends (Stalwart's own blobId; the local shim's self-describing
	 * one, resolved by JmapShim's download() endpoint) - no mail_ui::getAttachment() IMAP fetch.
	 * An 'smime:' blobId is the one exception, routed via fetchSmimeBlob() instead - see its own
	 * docblock.
	 *
	 * @param profileID
	 * @param blobId as returned by mail_ui::jmapAttachmentsToLegacy() in the row's attachmentsBlock
	 * @param filename suggested filename for the save dialog
	 * @param mimeType
	 * @param accountId overrides token.accountId for a shared-account row's attachment (see
	 *  rowAccountId()'s own docblock) - MailApp.downloadOneAttachment() (app.ts) resolves this via
	 *  accountIdForRow() before calling here, since this method only ever sees a bare blobId, never
	 *  a full row reference of its own to decode
	 * @throws JmapUserError on any failure - there's no classic fallback (see
	 *  folderTreeAutoload()'s docblock in app.ts for why)
	 */
	async downloadAttachment(profileID : string, blobId : string, filename : string, mimeType : string, accountId? : string) : Promise<void>
	{
		let url : string;
		try
		{
			const token = await this.ensureToken(profileID);
			if (!token)
			{
				throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
			}
			const effectiveAccountId = accountId ?? token.accountId;
			let response : Response;
			if (blobId.startsWith('smime:'))
			{
				if (effectiveAccountId !== token.accountId)
				{
					// mail/jmap.php's download endpoint (fetchSmimeBlob()) re-decrypts server-side
					// against THIS profile's own session/key material and has no accountId parameter
					// of its own at all (see its own docblock) - no way to tell it "use the OTHER
					// account's identity" the way a plain downloadBlob() call can below
					throw new JmapUserError(this.egw.lang(
						"Downloading an S/MIME-protected attachment from another user's folder is not supported yet."));
				}
				response = await this.fetchSmimeBlob(profileID, blobId, mimeType, filename);
				// a real fetch() Response, unlike client.downloadBlob()'s own return value below -
				// that one already throws on failure internally, this doesn't
				if (!response.ok)
				{
					throw new Error('HTTP '+response.status+' '+response.statusText);
				}
			}
			else
			{
				response = await this.clients[profileID].downloadBlob({
					accountId: effectiveAccountId,
					blobId,
					mimeType: mimeType || 'application/octet-stream',
					fileName: filename || 'attachment',
				});
			}
			url = URL.createObjectURL(MailJmap.withKnownType(await response.blob(), mimeType));
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.downloadAttachment(): failed', e);
			throw new JmapUserError(describeJmapError(e) ?? this.egw.lang('Unable to connect to the mail server'));
		}
		try
		{
			const link = document.createElement('a');
			link.href = url;
			link.download = filename || 'attachment';
			document.body.appendChild(link);
			link.click();
			link.remove();
		}
		finally
		{
			// revoke after the click has been processed, not synchronously
			window.setTimeout(() => URL.revokeObjectURL(url), 1000);
		}
	}

	private attachmentViewUrls : Record<string, string[]> = {};

	/**
	 * Fetch one attachment via JMAP Blob download and return a `blob:` object URL for it, for
	 * direct use as a link/image `href` (the "click to view" path) - same client.downloadBlob()
	 * mechanism downloadAttachment() (save) and resolveInlineImages() (cid: images) already use,
	 * uniformly for both backends. Object URLs are tracked per rowId and revoked the next time
	 * this row is resolved (same convention as resolveInlineImages()'s objectUrls).
	 *
	 * Never called for a PDF (MailApp.VIEWABLE_TYPES excludes it) - ticket #125641: PDF keeps
	 * whatever mime_url AttachmentJmap::createAttachmentBlock() already built server-side (a real,
	 * session-authenticated mail.EGroupware\Mail\Ui.getAttachment URL with a correct inline
	 * Content-Disposition), so the browser's own native viewer gets a real filename, fillable
	 * forms and working print - none of which a blob: URL (this function's whole point for every
	 * OTHER viewable type) can provide. A blob: URL for the native PDF viewer used to also need
	 * the opposite workaround this docblock paragraph described (a UUID instead of the real
	 * filename, tracker #124541) - moot now that PDF never reaches this function at all.
	 *
	 * @param rowId row whose attachmentsBlock this belongs to, for object-URL lifecycle tracking
	 * @param profileID
	 * @param blobId as returned by mail_ui::jmapAttachmentsToLegacy() in the row's attachmentsBlock
	 * @param filename
	 * @param mimeType
	 * @throws JmapUserError on any failure - caller falls back to the classic server URL
	 */
	async getAttachmentViewUrl(rowId : string, profileID : string, blobId : string, filename : string, mimeType : string) : Promise<string>
	{
		this.touchRowUrls(rowId);
		try
		{
			const token = await this.ensureToken(profileID);
			if (!token)
			{
				throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
			}
			// see rowAccountId()'s own docblock - rowId is usually a real, parseable row reference
			// (MailApp.resolveAttachmentViewUrls(), app.ts, its only real caller, validates this
			// first), but this method's own object-URL lifecycle tracking (touchRowUrls() above,
			// rowsWithUrls below) never required that, so an unparseable id (a caller using its own
			// opaque tracking key) still falls back to this profile's own account, exactly as before
			let accountId = token.accountId;
			try
			{
				accountId = MailJmap.rowAccountId(token, this.messageReference(rowId).mailboxId);
			}
			catch (e) { /* not a real row id - keep this profile's own account, see above */ }
			let response : Response;
			if (blobId.startsWith('smime:'))
			{
				if (accountId !== token.accountId)
				{
					// see downloadAttachment()'s identical guard for why - fetchSmimeBlob() has no
					// accountId parameter of its own to redirect to the other account's identity
					throw new JmapUserError(this.egw.lang(
						"Viewing an S/MIME-protected attachment from another user's folder is not supported yet."));
				}
				// a real fetch() Response, unlike client.downloadBlob()'s own return value below -
				// see downloadAttachment()'s fetchSmimeBlob() docblock
				response = await this.fetchSmimeBlob(profileID, blobId, mimeType, filename);
				if (!response.ok)
				{
					throw new Error('HTTP '+response.status+' '+response.statusText);
				}
			}
			else
			{
				response = await this.clients[profileID].downloadBlob({
					accountId,
					blobId,
					mimeType: mimeType || 'application/octet-stream',
					fileName: filename || 'attachment',
				});
			}
			const namedBlob = MailJmap.withKnownFilename(await response.blob(), mimeType, filename);
			const contentUrl = URL.createObjectURL(namedBlob);
			// newer messages were previewed while this downloaded - nobody is looking at this one
			const superseded = () => new JmapUserError('Message is no longer displayed');
			if (!this.rowsWithUrls.includes(rowId))
			{
				URL.revokeObjectURL(contentUrl);
				throw superseded();
			}
			(this.attachmentViewUrls[rowId] ??= []).push(contentUrl);
			return contentUrl;
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.getAttachmentViewUrl(): failed', e);
			throw new JmapUserError(describeJmapError(e) ?? this.egw.lang('Unable to connect to the mail server'));
		}
	}

	/**
	 * Revoke previously-created getAttachmentViewUrl() object URLs for a row, eg. before
	 * re-resolving it - same lifecycle convention as resolveInlineImages()'s objectUrls.
	 */
	revokeAttachmentViewUrls(rowId : string) : void
	{
		(this.attachmentViewUrls[rowId] || []).forEach(url => URL.revokeObjectURL(url));
		delete this.attachmentViewUrls[rowId];
	}

	/**
	 * Raw message source (full RFC 5322 text, headers+body), for the "view source" action -
	 * fetches the message as a raw text blob (client.downloadBlob() against the message's
	 * whole-message blobId, same mechanism downloadAttachment()/PGP already use for a specific
	 * part), byte-identical to what Api\Mail::getMessageRawBody()/mail_ui::ajax_saveMessage()
	 * already return - no dedicated IMAP BODY[] fetch needed.
	 *
	 * @param rowId
	 * @param partID a message/rfc822 SUB-part's own source (the "view source"/"view header"
	 *  toolbar actions inside the "view attached message" popup) - found live (2026-12-03, ralf,
	 *  the same nordenham.de forward whose own body/attachments fetchBodyFromMessagePart()/
	 *  fetchAttachmentsMetadataForPart() already fixed) to unconditionally use the classic
	 *  Api\Mail::getMessageRawBody($uid, $partID) path (mail_ui::ajax_saveMessage()), a real IMAP
	 *  fetch that times out the same way for this large nested message - mailSource()/header()
	 *  (mail/js/app.ts) used to force that classic path themselves whenever partID was set,
	 *  deliberately, since this method had "no concept of a sub-part at all" (ticket #125561
	 *  follow-up, 2026-09-29). Resolves the sub-part's own blobId the same way
	 *  fetchAttachmentsMetadataForPart() does and downloads THAT directly - a sub-part's blobId is
	 *  JMAP's own DECODED content (confirmed live: matches the plain RFC 5322 source, not the
	 *  base64 Rfc822AttachmentPart's own CTE quirk wraps it in - see that class's docblock), so no
	 *  special decoding is needed here either.
	 * @throws JmapUserError on any failure - for the no-partID (top-level message) case there's no
	 *  classic fallback (see folderTreeAutoload()'s docblock in app.ts for why); for the partID
	 *  case, mailSource()/header() still fall back to their own classic popup on this throw, same
	 *  as they always did, so this is never a regression for a sub-part either
	 */
	async fetchRawSource(rowId : string, partID? : string) : Promise<string>
	{
		try
		{
			if (partID)
			{
				const resolved = await this.resolvePartAttachment(rowId, partID);
				if (!resolved)
				{
					throw new JmapUserError(this.egw.lang('Unable to resolve the message blobId'));
				}
				return await this.fetchRawSourceByBlobId(resolved.profileID, resolved.attachment.blobId, resolved.accountId);
			}
			const {profileID, blobId, accountId} = await this.resolveMessageBlobId(rowId);
			return await this.fetchRawSourceByBlobId(profileID, blobId, accountId);
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.fetchRawSource(): failed', e);
			throw new JmapUserError(describeJmapError(e) ?? this.egw.lang('Unable to connect to the mail server'));
		}
	}

	/**
	 * Shared rowId -> blobId resolution for fetchRawSource() and fetchRawSourceBytesBase64() -
	 * extracted (2026-09-09) so both share the exact same Email/get-by-id lookup rather than
	 * duplicating it.
	 */
	private async resolveMessageBlobId(rowId : string) : Promise<{profileID : string, blobId : string, accountId : string}>
	{
		const reference = this.messageReference(rowId);
		const token = await this.ensureToken(reference.profileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		// see rowAccountId()'s own docblock
		const accountId = MailJmap.rowAccountId(token, reference.mailboxId);
		const args : any = {accountId, ids: [reference.emailId], properties: ['blobId']};
		if (token.isLocal)
		{
			// standalone Email/get (no preceding Email/query in this request) needs our shim's
			// local-only mailboxId extension - see JmapShim::emailGet(), same as refreshRows()
			args.mailboxId = reference.mailboxId;
		}
		const [{emails}] = await this.clients[reference.profileID].requestMany((t) => ({
			emails: t.Email.get(args) as any,
		}));
		const blobId = (emails.list || [])[0]?.blobId;
		if (!blobId)
		{
			throw new JmapUserError(this.egw.lang('Unable to resolve the message blobId'));
		}
		return {profileID: reference.profileID, blobId, accountId};
	}

	/**
	 * Shared token+downloadBlob() core for fetchRawSourceByBlobId() and
	 * fetchRawSourceBytesBase64ByBlobId() - both need the exact same download, only differing in
	 * how the Response body gets consumed afterward (text() vs arrayBuffer() - see the latter's
	 * own docblock for why that distinction is not cosmetic).
	 *
	 * @param accountId overrides token.accountId - needed for a shared-account row (see
	 *  rowAccountId()'s own docblock); omitted by sendNewEmail()'s own just-sent-message caller,
	 *  which always means THIS profile's own account
	 */
	private async downloadRawSourceResponse(profileID : string, blobId : string, accountId? : string) : Promise<Response>
	{
		const token = await this.ensureToken(profileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		return await this.clients[profileID].downloadBlob({
			accountId: accountId ?? token.accountId,
			blobId,
			mimeType: 'message/rfc822',
			fileName: 'source',
		});
	}

	/**
	 * Download a whole-message blobId directly, skipping fetchRawSource()'s own Email/get-by-id
	 * lookup entirely - the ONLY safe way to get "the raw source of the message I just sent" back
	 * from the shim (MailJmap.sendNewEmail()'s own `rawBlobId`, see its docblock for why a
	 * (mailboxId, emailId) re-fetch afterward is unsafe there specifically).
	 *
	 * Best-effort READABLE text only - response.text() always UTF-8-decodes per the WHATWG Fetch
	 * spec (regardless of the message's own declared charset), replacing any byte that isn't
	 * valid UTF-8 with U+FFFD. Fine for this method's own callers (view-source/view-header
	 * display, where a rare mojibake character is a cosmetic issue at worst) but NOT
	 * byte-reversible - anything that needs to re-persist the exact original bytes afterward (a
	 * real .eml file a user may later re-open expecting its S/MIME/PGP signature to still verify)
	 * MUST use fetchRawSourceBytesBase64ByBlobId() instead (found live 2026-09-09, reproduced in
	 * mail/js/test/MailRawSourceByteFidelity.test.ts - MailCompose.integrateSentMessage() used to
	 * go through this method and silently corrupt a genuinely 8-bit signed body this way).
	 */
	async fetchRawSourceByBlobId(profileID : string, blobId : string, accountId? : string) : Promise<string>
	{
		const response = await this.downloadRawSourceResponse(profileID, blobId, accountId);
		return await response.text();
	}

	/**
	 * Byte-exact, reversible counterpart of fetchRawSourceByBlobId() - base64-encodes the RAW
	 * bytes instead of decoding them as text, so it survives round-tripping through anything
	 * text-only (this method's own JSON-over-HTTP callers included) regardless of what charset/
	 * encoding the original message's bytes actually use. Base64 is inherently 7-bit/ASCII-safe,
	 * so no further encoding step anywhere downstream can silently corrupt it the way
	 * fetchRawSourceByBlobId()'s response.text() does - see that method's own docblock for the
	 * bug this exists to avoid.
	 *
	 * Use this for anything that re-persists the message afterward (currently: MailCompose.
	 * integrateSentMessage()'s .eml attachment) - NOT for view-source/view-header display, which
	 * wants readable text, not base64.
	 */
	async fetchRawSourceBytesBase64ByBlobId(profileID : string, blobId : string, accountId? : string) : Promise<string>
	{
		const response = await this.downloadRawSourceResponse(profileID, blobId, accountId);
		const bytes = new Uint8Array(await response.arrayBuffer());
		// btoa() needs a "binary string" (one JS UTF-16 code unit per byte, 0-255) - built in
		// chunks to avoid blowing the call stack via String.fromCharCode(...bytes) on a large
		// message (a spread of a huge typed array as individual arguments)
		let binary = '';
		const chunkSize = 0x8000;
		for (let i = 0; i < bytes.length; i += chunkSize)
		{
			binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
		}
		return btoa(binary);
	}

	/**
	 * rowId-based counterpart of fetchRawSourceBytesBase64ByBlobId() - same Email/get-by-id
	 * blobId resolution fetchRawSource() itself uses (resolveMessageBlobId()).
	 */
	async fetchRawSourceBytesBase64(rowId : string) : Promise<string>
	{
		try
		{
			const {profileID, blobId, accountId} = await this.resolveMessageBlobId(rowId);
			return await this.fetchRawSourceBytesBase64ByBlobId(profileID, blobId, accountId);
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.fetchRawSourceBytesBase64(): failed', e);
			throw new JmapUserError(describeJmapError(e) ?? this.egw.lang('Unable to connect to the mail server'));
		}
	}

	/**
	 * Raw message headers, for the "view header" action - see fetchRawSource()'s own docblock,
	 * this just slices its result at the first blank line client-side.
	 *
	 * @param rowId
	 * @param partID see fetchRawSource()'s own docblock - a message/rfc822 sub-part's own headers
	 * @throws JmapUserError on any failure - see fetchRawSource()
	 */
	async fetchRawHeader(rowId : string, partID? : string) : Promise<string>
	{
		const text = await this.fetchRawSource(rowId, partID);
		const match = text.match(/\r?\n\r?\n/);
		return match ? text.slice(0, match.index) : text;
	}

	/**
	 * Whether any app registered for the mail_compose_prepare hook - see JmapToken's own
	 * hasComposePrepareHook docblock. Rides along on the same per-account bootstrap every other
	 * JMAP operation already triggers (ensureToken()), so this is free (no extra round-trip) once
	 * anything else has touched this account this session, and otherwise costs exactly the one
	 * bootstrap call a compose popup needed anyway (getIdentities()/fetchForReply() etc.).
	 *
	 * @return false if the account isn't JMAP-eligible at all (same as ensureToken() returning null)
	 */
	async hasComposePrepareHook(profileID : string) : Promise<boolean>
	{
		const token = await this.ensureToken(profileID);
		return token?.hasComposePrepareHook ?? false;
	}

	/**
	 * Get a valid access-token for $profileID, requesting a fresh one from the server if needed
	 *
	 * The refresh-token never leaves the server: we just re-request this same bootstrap
	 * endpoint shortly before the access-token expires, instead of reacting to a 401.
	 *
	 * @return null if $profileID is not JMAP-eligible (not Stalwart, MFA required, ...)
	 */
	/**
	 * Build a fresh JamWebSocketClient for profileID and install it as this.clients[profileID] -
	 * shared by ensureToken()'s token-refresh path and its own cached-token path below (see the
	 * latter's own docblock, ticket #127461). Installs a handler that drops the client from
	 * this.clients[profileID] the moment its session promise rejects, but only if it's still the
	 * CURRENT entry there - a rejection racing a newer client built in the meantime (eg. a
	 * concurrent rebuild, or a fresh token having already arrived) must never clobber that newer
	 * one.
	 */
	private createClient(profileID : string, token : JmapToken) : JamWebSocketClient
	{
		const client = new JamWebSocketClient({
			sessionUrl: token.sessionUrl,
			bearerToken: token.access_token,
			// Stalwart's JMAP-over-WebSocket upgrade only accepts credentials via a real
			// Authorization header (confirmed against its source - see
			// doc/ai/projects/mail-jmap-jam-websocket.md), which browsers cannot set on a
			// WebSocket handshake. Our nginx vhost in front of Stalwart converts an
			// access_token query parameter back into that header for exactly this path
			// (/jmap/ws only - every other JMAP request keeps using the real header
			// directly, unaffected). No-op for the local IMAP shim: it never advertises
			// the websocket capability, so this transform is simply never invoked.
			transformWebSocketUrl: (url : string) : string =>
			{
				const transformed = new URL(url);
				transformed.searchParams.set('access_token', token.access_token);
				return transformed.toString();
			},
			// Same scope as the classic server-side subscription's SUBSCRIBTION_TYPES
			// (Api\Mail\Imap\Jmap) - only relevant if enableWsPush actually registers a
			// callback (see enableWsPush() below), otherwise never sent at all.
			pushDataTypes: ['Email', 'Mailbox']
		});
		this.guardAuthErrors(profileID, token, client);
		client.session.catch(() =>
		{
			if (this.clients[profileID] === client)
			{
				delete this.clients[profileID];
			}
			// Found live 2026-12-07 (ticket #128931, TEGW/eurogymnasium.egroupware.de): a cold page
			// load's first contact with Stalwart can be slow enough (DNS/TLS) to hit this rejection
			// for one or both accounts, and several independent bootstrap-time callers (folder tree,
			// counter sync, push setup, grid row fetch) each then rebuild their own client once this
			// one is gone - expected/intentional per #127461 above. What wasn't intentional: this
			// now-abandoned client was only ever dropped from `clients`, never actually close()'d, so
			// if its own #attemptConnect() happened to still be mid-handshake it opened a real
			// WebSocket to Stalwart anyway - one nothing uses or ever closes again. close() makes
			// #attemptConnect() notice (see its own #closedByUs check) and discard that socket
			// immediately instead.
			client.close();
		});
		return this.clients[profileID] = client;
	}

	/**
	 * Is that what jmap-jam throws / Stalwart answers for a refused (revoked or expired) token: a 401
	 */
	private static isAuthError(e : any) : boolean
	{
		return e?.status === 401 || e?.cause?.status === 401 ||
			(typeof e === 'string' && /\b401\b|unauthori[sz]ed/i.test(e)) ||
			(typeof e?.type === 'string' && /not-?authorized|unauthori[sz]ed/i.test(e.type));
	}

	/**
	 * Make a client react to a refused token (401), eg. after the user changed his password (ticket #129471):
	 * Stalwart revokes the token at once, but we hold it in this.tokens until shortly before its expiry.
	 * Wraps request() and requestMany() of the client, which every JMAP call goes through, and checks the session fetch.
	 */
	private guardAuthErrors(profileID : string, token : JmapToken, client : JamWebSocketClient) : void
	{
		for (const method of ['request', 'requestMany'] as const)
		{
			const original = (client as any)[method].bind(client);
			(client as any)[method] = async(...args : any[]) =>
			{
				try
				{
					const result = await original(...args);
					if (this.authRefresh[profileID]?.failures && this.tokens[profileID] === token)
					{
						delete this.authRefresh[profileID];	// the (new) token works again
					}
					return result;
				}
				catch (e)
				{
					if (!MailJmap.isAuthError(e) || !(await this.tokenRefused(profileID, token)))
					{
						throw e;
					}
					// retry ONCE with the fresh token's client, any further 401 is thrown as is
					return (this.clients[profileID] as any)[method](...args);
				}
			};
		}
		client.session.then((session : any) =>
		{
			if (MailJmap.isAuthError(session))
			{
				this.tokenRefused(profileID, token);
			}
		}).catch(() => {});
	}

	/**
	 * Stalwart refused our cached token: drop it and bootstrap a fresh one - but not in rapid succession
	 *
	 * The first refusal refreshes immediately. If the NEW token is refused too, a further refresh waits
	 * AUTH_REFRESH_MIN_INTERVAL, doubling per failure up to AUTH_REFRESH_MAX_INTERVAL, until a call succeeds again.
	 *
	 * @param profileID
	 * @param token the token the refused call used - if it's no longer the current one, a refresh already happened
	 * @return true if there's a fresh token (and client) to retry with
	 */
	private async tokenRefused(profileID : string, token : JmapToken) : Promise<boolean>
	{
		if (this.tokens[profileID] !== token)
		{
			// refreshed meanwhile (eg. by a parallel call): retry with the new token, but only once it's there
			return !!this.tokens[profileID] && !!this.clients[profileID];
		}
		const state = this.authRefresh[profileID] ?? (this.authRefresh[profileID] = {last: 0, failures: 0});
		const wait = Math.min(MailJmap.AUTH_REFRESH_MIN_INTERVAL * 2 ** Math.max(0, state.failures - 1),
			MailJmap.AUTH_REFRESH_MAX_INTERVAL);
		if (state.failures > 0 && Date.now() - state.last < wait)
		{
			return false;
		}
		state.last = Date.now();
		++state.failures;
		window.clearTimeout(this.refreshTimers[profileID]);
		delete this.tokens[profileID];	// forces a new bootstrap, which also replaces (and closes) the client
		const fresh = await this.ensureToken(profileID);
		return !!fresh && !!this.clients[profileID];
	}

	private async ensureToken(profileID : string) : Promise<JmapToken | null>
	{
		// avoid re-requesting the bootstrap endpoint on every single get_rows call for
		// accounts that just aren't JMAP-eligible (fetchRows() is now on that hot path)
		if ((this.ineligibleUntil[profileID] || 0) > Date.now())
		{
			return null;
		}
		const cached = this.tokens[profileID];
		if (cached && cached.expires_at > Date.now())
		{
			// ticket #127461: a client whose initial session fetch already failed (eg. a DNS stall
			// past HTTP_TIMEOUT_MS) stays permanently rejected on its own (JamWebSocketClient never
			// retries that one promise) - every later call hit the same dead client for up to ~1h,
			// until the next token refresh happened to replace it. createClient() drops a client
			// from here the moment its session rejects, so simply noticing it's missing and
			// rebuilding it with the still-valid cached token (no fresh bootstrap round trip needed)
			// is enough; a repeat failure is cleaned up the same way, ready for the next call.
			if (!this.clients[profileID])
			{
				this.createClient(profileID, cached);
			}
			return cached;
		}
		if (!this.tokenPromises[profileID])
		{
			this.tokenPromises[profileID] = this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_jmapBootstrap', [profileID])
				.then((data : any) : JmapToken | null =>
				{
					window.clearTimeout(this.refreshTimers[profileID]);

					if (!data || !data.access_token)
					{
						// type from the previous token (if any), before it's dropped below -
						// otherwise a failing token-refresh of a real JMAP account got labelled 'imap'
						const type = this.checkCertTypeFor(profileID);
						delete this.tokens[profileID];
						delete this.clients[profileID];
						this.ineligibleUntil[profileID] = Date.now() + MailJmap.INELIGIBLE_RECHECK_INTERVAL;
						this.popupCheckCert(profileID, type);
						return null;
					}
					const token : JmapToken = {
						sessionUrl: data.sessionUrl,
						accountId: data.accountId,
						access_token: data.access_token,
						expires_at: Date.now() + Math.max(0, data.expires_in - 60) * 1000,
						isLocal: !!data.isLocal,
						supportsThreading: !!data.supportsThreading,
						customLabels: data.customLabels || {},
						trashFolder: data.trashFolder,
						junkFolder: data.junkFolder,
						sentFolder: data.sentFolder,
						templatesFolder: data.templatesFolder,
						outboxFolder: data.outboxFolder,
						folderDelimiter: data.folderDelimiter,
						enableWsPush: !!data.enableWsPush,
						pushAvailable: !!data.pushAvailable,
						hasComposePrepareHook: !!data.hasComposePrepareHook,
					};
					if (Object.keys(token.customLabels).length)
					{
						this.app.customLabels = token.customLabels;
						this.app.updateCustomLabelStylesheet();
					}
					this.tokens[profileID] = token;
					// close the outgoing client's WebSocket (if any) explicitly, rather than leaving
					// it to be garbage-collected - this replacement happens on every token refresh
					// (~hourly), and the old socket has nothing more to do once its bearer token
					// stops being valid.
					this.clients[profileID]?.close();
					this.createClient(profileID, token);
					// a stale-CSP session-fetch failure for this client is handled by the
					// securitypolicyviolation listener installed in the constructor (see
					// onCspViolation()'s docblock for why that event, not this promise, is the
					// right thing to react to) - nothing to do here beyond having set
					// this.tokens[profileID] above, which is what that handler matches against
					// fresh token: renew the mail server's push subscription/token again too,
					// next time we know which folder is being viewed (see fetchRows()) - and forget
					// any client-side WS push baseline, a fresh client means a fresh onPush()
					// registration is needed too
					delete this.pushEnabled[profileID];
					delete this.wsPushStates[profileID];
					// proactively refresh before expiry, so we never react to a 401
					this.refreshTimers[profileID] = window.setTimeout(
						() => this.ensureToken(profileID), Math.max(10, data.expires_in - 60) * 1000);

					return token;
				})
				.finally(() => delete this.tokenPromises[profileID]);
		}
		return this.tokenPromises[profileID];
	}

	/**
	 * Resolve a "folder/path" (EGroupware convention) to a JMAP Mailbox id, walking parents
	 * one level at a time and caching the result - client-side equivalent of the server's
	 * Mail\Jmap\Mailbox::getMailboxId().
	 *
	 * RFC 8621 §2 Mailbox/query's "name" filter condition is a case-insensitive SUBSTRING match,
	 * NOT exact - eg. filtering for 'Fälle' also matches 'Sterbefälle'. Taking ids[0] therefore
	 * silently resolved to the WRONG mailbox whenever one folder's name is contained in a
	 * sibling's, with no reliable way to narrow it further at the query/filter level: a parentId
	 * filter is no help when the colliding names share the same parent (confirmed live,
	 * Nordenham/stesie01, 2026-11-25: opening "Fälle" showed "Sterbefälle"'s messages instead -
	 * both top-level, "Sterbefälle" happened to sort first in the substring-matched result; adding
	 * `parentId` to the filter did not help, since both candidates already share the same (null)
	 * parentId). So each level's Mailbox/query is only ever used as a candidate net; a chained
	 * Mailbox/get then fetches name+parentId for those candidates, and the actual match is picked
	 * by exact (case-insensitive) name equality AND the correct parentId - the only check that
	 * can't be fooled by a substring collision, since JMAP mailbox names are case-insensitive
	 * unique per parent. Each level stays its own separate request (not batched together into one
	 * requestMany() across every path segment) - see resolveHasChildren()'s own maxCallsInRequest
	 * comment for why a deep-enough path batched into one request can HANG the connection outright
	 * rather than erroring.
	 */
	private async mailboxId(client : JamWebSocketClient, accountId : string, profileID : string, folderPath : string) : Promise<string>
	{
		const cacheKey = profileID + '::' + folderPath;
		if (this.mailboxIds[cacheKey])
		{
			return this.mailboxIds[cacheKey];
		}
		try
		{
			let parentId : string = null;
			let id : string;
			for (const part of folderPath.split('/'))
			{
				const [{candidates}] = await client.requestMany((t) =>
				{
					// RFC 8621 §2's "name" filter is a substring match (see this method's own
					// docblock) - cap the candidate net, or an account with many mailboxes sharing
					// a common substring (or a stray empty $part) can return more ids than the
					// server's maxObjectsInGet allows for the chained Mailbox.get below, which gets
					// rejected outright as "requestTooLarge" rather than truncated (live-reproduced
					// 2026-11-25, Mail Compose). A real collision is always a small handful of
					// siblings (Fälle/Sterbefälle was 2) - 50 is generous headroom, never a
					// realistic bottleneck for genuine disambiguation.
					//
					// filter.parentId (the already-resolved id of the PRECEDING segment, or null for
					// the first one) isn't just belt-and-suspenders for a real JMAP server - it's
					// REQUIRED for the local plain-IMAP shim (api/src/Mail/Jmap/Imap.php's own
					// mailboxQuery()): that emulation does no real search at all for a name-only
					// filter, it just concatenates filter.parentId's own path + filter.name and
					// returns that ONE synthesized id. Omitting parentId here collapsed every segment
					// beyond the first to a bogus TOP-LEVEL path (eg. "Trash" instead of
					// "INBOX/Trash", "fm" instead of "user/fm") - the exact-match check below then
					// correctly rejected it as "not found" - found live 2026-11-25, ticket #128691
					// (Dovecot/shim accounts only; a real-JMAP/Stalwart account was never affected,
					// since its own genuine substring search needs no parentId hint in the first
					// place - this was a regression from the Fälle/Sterbefälle fix above, which
					// dropped the parentId filter this method used to always pass).
					const ids = t.Mailbox.query({accountId, filter: {name: part, parentId}, limit: 50});
					const candidates = t.Mailbox.get({accountId, ids: ids.$ref('/ids'), properties: ['id', 'name', 'parentId']});
					return {ids, candidates};
				}, {retryIdempotentOnClose: true});
				const match = (candidates.list || []).find((m : any) =>
					m.name?.toLowerCase() === part.toLowerCase() && (m.parentId ?? null) === parentId);
				if (!match)
				{
					throw new JmapUserError(this.egw.lang("Folder '%1' not found", folderPath));
				}
				id = match.id;
				parentId = id;
			}
			return this.mailboxIds[cacheKey] = id;
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.mailboxId(): failed', e);
			throw new JmapUserError(describeJmapError(e) ?? this.egw.lang('Unable to connect to the mail server'));
		}
	}

	/**
	 * Map a JmapGetRowsQuery (cat_id/search/filter/startdate/enddate) to a JMAP
	 * Email/query filter, mirroring Mail::createIMAPFilter()'s semantics.
	 *
	 * Note: filter=deleted has no JMAP equivalent - messages with the IMAP \Deleted keyword
	 * are never exposed via JMAP at all (RFC 8621 §4.1.1), so that case is simply ignored.
	 */
	private buildFilter(query : JmapGetRowsQuery, mailboxId : string) : EmailFilter
	{
		const catId = (query.cat_id || '').toLowerCase();
		// 'all' ("all folders") deliberately omits inMailbox - a real-JMAP-only (Stalwart),
		// whole-account search (doc/ai/projects/mail-cross-folder-search.md); Ui::$searchTypes
		// only ever offers this option for a real-JMAP account, and getRows() never issues this
		// query at all without a non-empty search string, so there's no "browse-all-folders"
		// mode to guard against here - only ever reached with searchStr non-empty.
		const conditions : EmailFilter[] = catId === 'all' ? [] : [{inMailbox: mailboxId}];
		const searchStr = query.search || '';

		if (searchStr)
		{
			let textFilter : EmailFilter = null;
			switch (catId)
			{
				case '':
				case 'quick':
				case 'quickwithcc':
				case 'bydate':
					textFilter = this.buildTokenizedFilter(searchStr,
						catId === 'quickwithcc' ? ['subject', 'from', 'to', 'cc'] : ['subject', 'from', 'to']);
					break;
				case 'all':
					textFilter = this.buildTokenizedFilter(searchStr, ['subject', 'from', 'to']);
					break;
				case 'subject':
				case 'from':
				case 'to':
				case 'cc':
				case 'bcc':
					textFilter = this.buildTokenizedFilter(searchStr, [catId]);
					break;
				case 'body':
					textFilter = this.buildTokenizedFilter(searchStr, ['body']);
					break;
				case 'text':
					textFilter = this.buildTokenizedFilter(searchStr, ['text']);
					break;
				case 'larger':
					conditions.push({minSize: this.parseSize(searchStr)});
					break;
				case 'smaller':
					conditions.push({maxSize: this.parseSize(searchStr)});
					break;
			}
			if (textFilter)
			{
				conditions.push(textFilter);
			}
		}

		if (query.startdate)
		{
			conditions.push({after: this.toUTCDate(query.startdate)});
		}
		if (query.enddate)
		{
			// our "enddate" is inclusive of that day, JMAP's "before" is exclusive - same
			// +1 day adjustment as Mail.php's createIMAPFilter() BEFORE handling
			conditions.push({before: this.toUTCDate(query.enddate, 1)});
		}

		const status = (query.filter || '').toLowerCase();
		switch (status)
		{
			case 'flagged':
				conditions.push(this.flaggedFilter());
				break;
			case 'unseen':
				conditions.push({notKeyword: '$seen'});
				break;
			case 'answered':
				conditions.push({hasKeyword: '$answered'});
				break;
			case 'seen':
				conditions.push({hasKeyword: '$seen'});
				break;
			case 'keyword1':
			case 'label1':
			case 'keyword2':
			case 'label2':
			case 'keyword3':
			case 'label3':
			case 'keyword4':
			case 'label4':
			case 'keyword5':
			case 'label5':
				conditions.push({hasKeyword: '$label' + status.slice(-1)});
				break;
			// 'deleted': no JMAP equivalent, see method docblock
			default:
			{
				const customLabel = this.customLabelId(status);
				if (customLabel)
				{
					conditions.push({hasKeyword: '$' + customLabel.toLowerCase()});
				}
			}
		}

		// The app-header flag filter is a criterion of its own, ANDed with the status filter
		// above rather than one of its values - 'flagged' used to be a status filter option and
		// is still honored as one there, for favorites saved before it moved here.
		const flagFilter = query.flagFilter || '';
		if (flagFilter.toLowerCase() === 'flagged')
		{
			conditions.push(this.flaggedFilter());
		}
		else if (MailJmap.CUSTOM_FLAGS.some(flag => flag.toLowerCase() === flagFilter.toLowerCase()))
		{
			conditions.push({hasKeyword: this.customFlagKeyword(flagFilter)});
		}

		return conditions.length === 1 ? conditions[0] : {operator: 'AND', conditions};
	}

	/**
	 * "Is this message flagged?" as a filter, matching exactly what the row's flag icon shows
	 * (email2row()'s hasFlagged): setting a colored custom flag also sets $flagged, but a
	 * message flagged before it did carries only the customflag keyword.
	 */
	private flaggedFilter() : EmailFilter
	{
		return {
			operator: 'OR',
			conditions: [
				{hasKeyword: '$flagged'},
				...MailJmap.CUSTOM_FLAGS.map(flag => ({hasKeyword: this.customFlagKeyword(flag)}))
			]
		};
	}

	/** Resolve a custom-label id case-insensitively. */
	private customLabelId(id : string) : string | null
	{
		const labels = this.app.getCustomLabels();
		return Object.keys(labels).find(label => label.toLowerCase() === id.toLowerCase()) || null;
	}

	/**
	 * A single plain word which gets a "*" suffix (see prefixTerm()): letters of any script or a
	 * combining accent, at least 2 characters.
	 */
	private static readonly PREFIX_WORD = /^[\p{L}\p{M}]{2,}$/u;

	/**
	 * Add a "*" suffix to a search word, so words starting with it are found too.
	 *
	 * Stalwart's full-text search finds whole words only ("beck" does not find "becker"), but "beck*" matches as prefix:
	 * https://support.stalw.art/t/2106 (staff: "A term ending in * matches as a prefix"). Measured on a mailbox with 460000 mails:
	 * +10-45ms per word. Dovecot's FTS found words starting with the search term, so users expect that.
	 * Called per word by buildTokenizedFilter(), which has already split the search string and removed the and/or keywords
	 * and the "+"/"-" prefixes, and never calls it for quoted phrases.
	 *
	 * A term containing "." or "@" (a domain, an email address, or a partial one) NEVER gets the suffix, even
	 * though an earlier version of this method also tried to prefix-match those: confirmed live against Stalwart
	 * 1.0.3 that eg. "windor-fensterwerk.de" or the full address "m.weinrich@windor-fensterwerk.de" matches fine
	 * as a plain term, but matches NOTHING at all with a trailing "*" - Stalwart's indexer tokenizes on "." and
	 * "@", so no indexed token is ever equal to (or prefixed by) the compound string with its punctuation kept.
	 * A genuinely partial prefix of such a term (eg. "windor-fensterwerk.d*") doesn't match either, confirmed the
	 * same way, so excluding these terms loses no actual prefix-matching capability.
	 * Forum report: https://help.egroupware.org/t/stalwart-jmap-mark-all-as-read-leaves-messages-unread/80207/7
	 *
	 * Gets the suffix:
	 * - a single word of letters of any script, incl. umlauts and accents, at least 2: beck, Müller, Straße, réunion, Москва
	 *
	 * Stays unchanged:
	 * - anything containing "." or "@": a domain (egroupware.org), an email address or part of one
	 *   (rb@egroupware, ralf.becker@egroupware.org), a domain with a leading "@" (@egroupware.org)
	 * - words with digits or other punctuation, but no "." or "@": ER-4613, 2024, Rechnung2024, O'Brien, Müller-Schmidt
	 * - words with an own "*" or "?": beck*, *stell*, a?b (Stalwart supports no wildcard at the start or inside of a word)
	 * - words only of punctuation: #, №, - (they would match nothing and so make the whole AND search fail)
	 * - single characters: x
	 * - quoted phrases (they are matched as phrase and never reach this method)
	 *
	 * @param word one unquoted search word
	 * @return string word + "*" or word unchanged
	 */
	private static prefixTerm(word : string) : string
	{
		if (word.includes('.') || word.includes('@'))
		{
			return word;
		}
		return MailJmap.PREFIX_WORD.test(word) ? word + '*' : word;
	}

	/**
	 * Tokenize a free-text search string the same way Mail::parseSearchTokens() does
	 * (quoted phrases as single tokens), and combine per-token OR-of-$fields conditions
	 * into a single filter tree, mirroring Mail::buildTokenizedSearch()'s and/or/+/- syntax.
	 */
	private buildTokenizedFilter(str : string, fields : string[]) : EmailFilter | null
	{
		str = (str || '').trim();
		if (!str)
		{
			return null;
		}
		const tokens : { text : string, quoted : boolean }[] = [];
		const re = /"([^"]*)"|'([^']*)'|(\S+)/gu;
		let m : RegExpExecArray;
		while ((m = re.exec(str)) !== null)
		{
			const tok = m[1] ?? m[2] ?? m[3];
			if (tok)
			{
				tokens.push({text: tok, quoted: m[3] === undefined});
			}
		}
		if (!tokens.length)
		{
			return null;
		}

		const items : { op : 'and' | 'or', term : string, not : boolean }[] = [];
		let nextOp : 'and' | 'or' = 'or';
		for (const {text, quoted} of tokens)
		{
			let tok = text;
			const lower = tok.toLowerCase();
			if (!quoted && lower === 'and')
			{
				nextOp = 'and';
				continue;
			}
			if (!quoted && lower === 'or')
			{
				nextOp = 'or';
				continue;
			}
			let not = false;
			if (!quoted && tok.length > 1 && (tok[0] === '+' || tok[0] === '-'))
			{
				not = tok[0] === '-';
				tok = tok.substring(1);
				nextOp = 'and';
			}
			if (!tok)
			{
				continue;
			}
			items.push({op: nextOp, term: quoted ? tok : MailJmap.prefixTerm(tok), not});
			nextOp = 'or';
		}
		if (!items.length)
		{
			return null;
		}

		const termFilter = (term : string, not : boolean) : EmailFilter =>
		{
			const perField = fields.map(field => ({[field]: term}));
			const cond : EmailFilter = perField.length === 1 ? perField[0] : {operator: 'OR', conditions: perField};
			return not ? {operator: 'NOT', conditions: [cond]} : cond;
		};

		let combined = termFilter(items[0].term, items[0].not);
		for (let i = 1; i < items.length; i++)
		{
			combined = {
				operator: items[i].op === 'and' ? 'AND' : 'OR',
				conditions: [combined, termFilter(items[i].term, items[i].not)],
			};
		}
		return combined;
	}

	/**
	 * Parse a size string like "5MB" the same (deliberately non-binary: MB=1024*1000, not 1024^2)
	 * way Mail::createIMAPFilter()'s LARGER/SMALLER handling does, for result parity.
	 */
	private parseSize(str : string) : number
	{
		str = str.trim();
		const m = str.match(/^([\d.]+)\s*([a-z]*)$/i);
		if (!m)
		{
			return parseFloat(str) || 0;
		}
		const mult : Record<string, number> = {
			'': 1, 'K': 1024, 'KB': 1024,
			'M': 1024 * 1000, 'MB': 1024 * 1000,
			'G': 1024 * 1000 * 1000, 'GB': 1024 * 1000 * 1000,
			'T': 1024 * 1000 * 1000 * 1000, 'TB': 1024 * 1000 * 1000 * 1000,
		};
		return parseFloat(m[1]) * (mult[m[2].toUpperCase()] ?? 1);
	}

	private toUTCDate(date : string, addDays = 0) : string
	{
		const d = new Date(date);
		if (addDays)
		{
			d.setUTCDate(d.getUTCDate() + addDays);
		}
		return d.toISOString().replace(/\.\d+Z$/, 'Z');
	}

	/**
	 * Map a JMAP Comparator property from $query.order (same values header2gridelements()'s
	 * $cols columns use).
	 *
	 * "Unseen first" (MailApp.toggleUnseenFirst(), feature request 2026-10-13: ralf, "first are
	 * the not seen messages sorted by date, and then the seen messages sorted by date") prepends a
	 * "hasKeyword"/"$seen" Comparator ahead of the regular one - RFC 8621 §4.4.2's own sort
	 * property for "does this message have keyword X", confirmed live against Stalwart to return
	 * exactly the two-bucket order wanted from a single Email/query call (isAscending: true sorts
	 * `false` - not-seen - before `true`, matching a plain ascending boolean sort). The shim
	 * backend (Api\Mail\Jmap\Imap::emailQuery()) has no single-call IMAP equivalent (RFC 5256's
	 * SORT extension has no flag-based criterion at all) and runs two separate searches instead -
	 * see its own extractHasKeywordSort()/searchHasKeywordBucketed() docblocks.
	 */
	private buildSort(query : JmapGetRowsQuery) : { property : string, isAscending : boolean, keyword? : string }[]
	{
		const isAscending = (query.sort || 'DESC').toUpperCase() !== 'DESC';
		let property : string;
		switch ((query.order || 'date').toLowerCase())
		{
			case 'subject':
				property = 'subject';
				break;
			case 'size':
				property = 'size';
				break;
			case 'fromaddress':
			// server picks from/to depending on folder type (sent/drafts use "to"); Phase 1
			// always sorts by "from" here, that folder-type nuance isn't ported yet
			case 'address':
				property = 'from';
				break;
			case 'toaddress':
				property = 'to';
				break;
			case 'modified':
				property = 'receivedAt';
				break;
			case 'date':
			default:
				property = 'sentAt';
				break;
		}
		const sort = [{property, isAscending}];
		return query.unseenFirst ? [{property : 'hasKeyword', keyword : '$seen', isAscending : true}, ...sort] : sort;
	}

	/**
	 * Parse either a NextMatch row id or an egw.data UID into the JMAP ids used by this client.
	 */
	messageReference(rowId : string) : JmapMessageReference
	{
		let parts = String(rowId || '').split('::');
		if (parts[0] === 'mail')
		{
			parts = parts.slice(1);
		}
		if (parts.length !== 4 || !parts[1] || !parts[2] || !parts[3])
		{
			throw new Error(`Invalid Mail row id '${rowId}'`);
		}
		return {
			profileID: parts[1],
			mailboxId: parts[2],
			emailId: parts[3],
		};
	}

	/** Resolve an action id to its JMAP keyword. */
	private labelKeyword(labelId : string) : string
	{
		const id = labelId.toLowerCase();
		if (/^label[1-5]$/.test(id))
		{
			return '$' + id;
		}
		const customId = this.customLabelId(labelId);
		if (!customId)
		{
			throw new Error(`Unknown Mail label '${labelId}'`);
		}
		return '$' + customId.toLowerCase();
	}

	private customFlagKeyword(flagId : string) : string
	{
		const index = MailJmap.CUSTOM_FLAGS.findIndex(flag => flag.toLowerCase() === flagId.toLowerCase());
		if (index < 0)
		{
			throw new Error(`Unknown custom flag '${flagId}'`);
		}
		return '$customflag' + (index + 1);
	}

	private keywordPatch(keyword : string, set : boolean) : Record<string, boolean | null>
	{
		return {['keywords/' + keyword]: set ? true : null};
	}

	/**
	 * Submit a JMAP Email/set update, adding the local mailbox extension only for our shim.
	 *
	 * Despite the name (kept to avoid touching its many existing keyword-patch callers), also used
	 * for mailboxIds patches (moveMessages()) - the JMAP shape ({[id]: {property: value}}) is the
	 * same either way, Email/set doesn't care what the property is.
	 *
	 * `mailboxId` may carry the shared-account row-id encoding (SHARED_ACCOUNTS_ROOT_ID + accountId
	 * + SHARED_ACCOUNT_SEP + realMailboxId, see getRows()'s own docblock) when the message being
	 * updated lives in a shared account's folder - decoded here via decodeSharedMailboxId() so the
	 * Email/set call targets the message's REAL owning accountId, not just this profile's own
	 * token.accountId (only ever relevant for a real-JMAP/non-local token - see
	 * resolveMailboxOwner()'s own guard; a local shim account never produces this encoding).
	 */
	private async updateKeywords(profileID : string, mailboxId : string,
		update : Record<string, Record<string, any>>) : Promise<any>
	{
		if (!Object.keys(update).length)
		{
			return {updated: {}};
		}
		const token = await this.ensureToken(profileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		const decoded = MailJmap.decodeSharedMailboxId(mailboxId);
		const args : any = {accountId: decoded?.accountId ?? token.accountId, update};
		if (token.isLocal)
		{
			args.mailboxId = decoded?.mailboxId ?? mailboxId;
		}
		// flags and moves change unread counters: the new ones come along with the answer
		const counters = this.counterBatch(profileID, args.accountId);
		let countersApplied = false;
		try
		{
			const [{result, ...counterResults}] = await this.clients[profileID].requestMany((t) => ({
				result: t.Email.set(args),
				...counters?.calls(t),
			}), counters?.options);
			countersApplied = !!counters?.apply(counterResults);
			if (result?.notUpdated && Object.keys(result.notUpdated).length)
			{
				const fallback = describeSetError(result.notUpdated) ?? this.egw.lang('Failed to update one or more messages');
				throw new JmapUserError(decoded
					? describeSharedAccountError(this.egw, fallback, ...Object.values(result.notUpdated))
					: fallback);
			}
			return result;
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.updateKeywords(): failed', e);
			const message = describeJmapError(e);
			throw new JmapUserError(decoded
				? describeSharedAccountError(this.egw, message, e)
				: (message ?? this.egw.lang('Unable to connect to the mail server')));
		}
		finally
		{
			// no counters came along, or nothing came of it at all: ask for the real ones
			if (!countersApplied)
			{
				this.requestCounterSync(profileID);
			}
		}
	}

	private groupReferences(references : JmapMessageReference[]) : Record<string, JmapMessageReference[]>
	{
		return references.reduce((groups, reference) =>
		{
			const key = reference.profileID + '::' + reference.mailboxId;
			(groups[key] ||= []).push(reference);
			return groups;
		}, {} as Record<string, JmapMessageReference[]>);
	}

	/**
	 * Copy an email from one JMAP account into another via Email/copy (RFC 8620 §5.4) - the only
	 * JMAP mechanism for moving/copying a message across accounts (an Email's own `mailboxIds`
	 * patch can only ever reference mailboxes within its OWN account, see resolveMailboxOwner()'s
	 * docblock). Used whenever a move/copy's resolved target mailbox belongs to a DIFFERENT
	 * accountId than the message's own current account - eg. filing a message into, or out of, a
	 * shared folder someone else owns.
	 *
	 * `keywords` carries over the source message's own flags (read/flagged/labels/...) onto the
	 * copy - RFC 8620's Email/copy create object follows normal Email/set create semantics, where
	 * `mailboxIds` is the only property the RFC requires, but a bare `{}` here would silently
	 * reset every flag on the new copy, which is not what a user-facing move/copy action should
	 * do. Pass the source message's own `keywords` (fetched via fetchEmailKeywords()), or omit it
	 * for a brand-new message that legitimately has none yet (sendNewEmail()'s extraFolderIds
	 * filing of a message that was never anything but a fresh Draft/Sent copy).
	 *
	 * @throws JmapUserError - callers should prefer describeSharedAccountError() for the message
	 *  when either side of the copy is a shared (non-own) account, since a failure here is most
	 *  often an ACL/rights problem on the owner's side, not a generic error. The raw per-item
	 *  SetError value(s) (if any) are attached as `.problems` on the thrown error so a caller can
	 *  feed them into describeSharedAccountError()'s own isForbiddenProblem() detection - the
	 *  thrown message text alone (eg. the bare word "forbidden", from formatProblem()'s own
	 *  `type` fallback when the server gives no `description`) isn't reliably re-parseable.
	 */
	private async copyEmailCrossAccount(client : JamWebSocketClient, fromAccountId : string, accountId : string,
		emailId : string, mailboxId : string, keywords : Record<string, boolean> = {}) : Promise<string>
	{
		const [{result}] = await client.requestMany((t) => ({
			result: t.Email.copy({
				fromAccountId,
				accountId,
				create: {c0: {id: emailId, mailboxIds: {[mailboxId]: true}, keywords}},
			}),
		}));
		if (!result.created?.c0)
		{
			// Stalwart (and RFC 8621) refuses to copy a message which already exists in the destination
			// account (same blob, in ANY of its folders) with "alreadyExists" + the id of the existing
			// copy. A move is copy + destroy-the-original, so ignoring the error would lose the message
			// from where the user wants it, and failing it means the move/delete never works (eg. the
			// user copied a shared mailbox's message into a project folder earlier and now deletes it,
			// which moves it to the own Trash too). So the existing copy is ADDED to the target
			// mailbox, keeping its other mailboxes and keywords, before the caller destroys the original.
			const notCreated : any = result.notCreated?.c0;
			if (notCreated?.type === 'alreadyExists' && notCreated.existingId)
			{
				return this.ensureEmailInMailbox(client, accountId, notCreated.existingId, mailboxId);
			}
			const error : any = new JmapUserError(describeSetError(result.notCreated) ?? this.egw.lang('Failed to copy message'));
			error.problems = Object.values(result.notCreated ?? {});
			throw error;
		}
		return result.created.c0.id;
	}

	/**
	 * Make sure an existing email of `accountId` is (also) in `mailboxId`, keeping every mailbox and
	 * keyword it already has - copyEmailCrossAccount()'s answer to "alreadyExists".
	 *
	 * @throws JmapUserError if the email is gone or could not be added to the mailbox - the caller
	 *  must then NOT destroy the original
	 * @return id of the email (the existing one)
	 */
	private async ensureEmailInMailbox(client : JamWebSocketClient, accountId : string, emailId : string, mailboxId : string) : Promise<string>
	{
		const [{emails}] = await client.requestMany((t) => ({
			emails: t.Email.get({accountId, ids: [emailId], properties: ['id', 'mailboxIds']}),
		}));
		const existing : any = (emails.list || [])[0];
		if (!existing)
		{
			throw new JmapUserError(this.egw.lang('Failed to copy message'));
		}
		if (existing.mailboxIds?.[mailboxId])
		{
			return emailId;	// the existing copy is already where the message is wanted
		}
		const [{result}] = await client.requestMany((t) => ({
			result: t.Email.set({accountId, update: {[emailId]: {[`mailboxIds/${mailboxId}`]: true}}}),
		}));
		if (!result.updated || !(emailId in result.updated))
		{
			const error : any = new JmapUserError(describeSetError(result.notUpdated) ?? this.egw.lang('Failed to copy message'));
			error.problems = Object.values(result.notUpdated ?? {});
			throw error;
		}
		return emailId;
	}

	/** Batch-fetch {emailId: keywords} for copyEmailCrossAccount()'s own flag-preservation - empty map for an empty `ids`. */
	private async fetchEmailKeywords(client : JamWebSocketClient, accountId : string, ids : string[]) :
		Promise<Record<string, Record<string, boolean>>>
	{
		if (!ids.length) return {};
		const [{emails}] = await client.requestMany((t) => ({
			emails: t.Email.get({accountId, ids, properties: ['id', 'keywords']}),
		}));
		const byId : Record<string, Record<string, boolean>> = {};
		(emails.list || []).forEach((email : any) => { byId[email.id] = email.keywords || {}; });
		return byId;
	}

	/** Add or remove one independently stackable label. */
	async setLabel(references : JmapMessageReference[], labelId : string, set : boolean) : Promise<void>
	{
		const keyword = this.labelKeyword(labelId);
		await Promise.all(Object.values(this.groupReferences(references)).map(group =>
			this.updateIds(group[0].profileID, group[0].mailboxId,
				group.map(reference => reference.emailId), this.keywordPatch(keyword, set))));
	}

	/**
	 * Set the MDN-sent/not-sent keyword - a fixed keyword pair, not a dynamic label, so this
	 * bypasses labelKeyword()'s registered-label validation (same shape as setLabel() otherwise).
	 * Needs JmapShim::writableKeywords() to allow $mdnsent/$mdnnotsent (mail/src/JmapShim.php) -
	 * a real JMAP server (Stalwart) accepts any keyword already.
	 */
	async setMdnFlag(references : JmapMessageReference[], sent : boolean) : Promise<void>
	{
		const keyword = sent ? '$mdnsent' : '$mdnnotsent';
		await Promise.all(Object.values(this.groupReferences(references)).map(group =>
			this.updateIds(group[0].profileID, group[0].mailboxId,
				group.map(reference => reference.emailId), this.keywordPatch(keyword, true))));
	}

	/** Resolve a base (non-"un"-prefixed) action id to its JMAP keyword, or null if not one. */
	static systemFlagKeyword(actionId : string) : string | null
	{
		return MailJmap.SYSTEM_FLAG_KEYWORDS[actionId] ?? null;
	}

	/**
	 * Toggle a standard system flag - read ($seen) or flagged ($flagged) - for an explicit
	 * selection. Same shape as setMdnFlag(): bypasses labelKeyword()'s registered-label
	 * validation since these are fixed keywords, not dynamic labels. $flagged is already in
	 * JmapShim::writableKeywords(), $seen needed adding there too - a real JMAP server
	 * (Stalwart) accepts any keyword already. Scoped to explicit selections only - "select all
	 * matching filter" for these two keeps its classic, filter-aware toggle semantics (e.g.
	 * "mark all as read" while viewing the Unseen filter), not replicated here.
	 *
	 * Also the mechanism MailCompose uses (mail/js/compose.ts, 2026-09-09) to mark an original
	 * message $answered/$forwarded right after a successful reply/forward send - classic
	 * Api\Mail::flagMessages("answered"/"forwarded", ...) equivalent, needed those two keywords
	 * added to JmapShim::writableKeywords() as well.
	 */
	async setSystemFlag(references : JmapMessageReference[], keyword : string, set : boolean) : Promise<void>
	{
		const patch = this.keywordPatch(keyword, set);
		// Unflagging clears any active colored custom flag too - a customFlag implies $flagged
		// (setCustomFlag() above), so leaving one set here would resurrect the flagged look.
		if (keyword === '$flagged' && !set)
		{
			MailJmap.CUSTOM_FLAGS.forEach(customFlag =>
				Object.assign(patch, this.keywordPatch(this.customFlagKeyword(customFlag), false)));
		}
		await Promise.all(Object.values(this.groupReferences(references)).map(group =>
			this.updateIds(group[0].profileID, group[0].mailboxId,
				group.map(reference => reference.emailId), patch)));
	}

	/** Remove all known labels without touching custom flags or unrelated keywords. */
	async clearLabels(references : JmapMessageReference[]) : Promise<void>
	{
		const keywords = ['$label1', '$label2', '$label3', '$label4', '$label5',
			...Object.keys(this.app.getCustomLabels()).map(id => '$' + id.toLowerCase())];
		const patch : Record<string, boolean | null> = {};
		keywords.forEach(keyword => Object.assign(patch, this.keywordPatch(keyword, false)));
		await Promise.all(Object.values(this.groupReferences(references)).map(group =>
			this.updateIds(group[0].profileID, group[0].mailboxId,
				group.map(reference => reference.emailId), patch)));
	}

	/** Toggle a mutually-exclusive custom flag together with the standard flagged keyword. */
	async setCustomFlag(references : JmapMessageReference[], flagId : string, set : boolean) : Promise<void>
	{
		const keyword = this.customFlagKeyword(flagId);
		const patch = this.keywordPatch(keyword, set);
		Object.assign(patch, this.keywordPatch('$flagged', set));
		if (set)
		{
			MailJmap.CUSTOM_FLAGS.forEach(other =>
			{
				const otherKeyword = this.customFlagKeyword(other);
				if (otherKeyword !== keyword)
				{
					Object.assign(patch, this.keywordPatch(otherKeyword, false));
				}
			});
		}
		await Promise.all(Object.values(this.groupReferences(references)).map(group =>
			this.updateIds(group[0].profileID, group[0].mailboxId,
				group.map(reference => reference.emailId), patch)));
	}

	/**
	 * Resolve, for one groupReferences() group (all sharing the same profileID+mailboxId), the
	 * group's own real owning accountId - decoding the shared-account row-id encoding carried on
	 * `group[0].mailboxId` when present (see decodeSharedMailboxId()'s docblock), falling back to
	 * `viewerAccountId` (the profile's own token.accountId) for an ordinary, non-shared reference.
	 */
	private groupSourceAccountId(group : JmapMessageReference[], viewerAccountId : string) : string
	{
		return MailJmap.decodeSharedMailboxId(group[0].mailboxId)?.accountId ?? viewerAccountId;
	}

	/**
	 * Move or copy a batch of messages (all living in the SAME source mailbox, identified by
	 * `sourceMailboxId` - which may carry the shared-account row-id encoding, see
	 * decodeSharedMailboxId()) into `targetAccountId`/`targetMailboxId`. Same resolved accountId on
	 * both ends -> an ordinary Email/set patch (updateIds(), via `patch`); a genuinely different
	 * accountId -> Email/copy (RFC 8620 §5.4, the only cross-account mechanism) followed by
	 * destroying the originals (only for a move, and only once every copy has succeeded - never
	 * destroy-then-copy). Used by both moveMessages()/copyMessages() (one call per
	 * groupReferences() group) and moveAllMatching()/copyAllMatching() (one call for the whole
	 * queryAllIds() result, which is always a single source mailbox already).
	 */
	private async moveOrCopyIds(profileID : string, sourceAccountId : string, sourceMailboxId : string, ids : string[],
		targetAccountId : string, targetMailboxId : string, patch : Record<string, any>, client : JamWebSocketClient,
		destroyOriginal : boolean) : Promise<void>
	{
		if (!ids.length) return;
		if (sourceAccountId === targetAccountId)
		{
			await this.updateIds(profileID, sourceMailboxId, ids, patch);
			return;
		}
		try
		{
			const keywordsById = await this.fetchEmailKeywords(client, sourceAccountId, ids);
			await Promise.all(ids.map(id => this.copyEmailCrossAccount(
				client, sourceAccountId, targetAccountId, id, targetMailboxId, keywordsById[id])));
		}
		catch (e)
		{
			console.error('MailJmap.moveOrCopyIds(): cross-account copy failed', e);
			// every failure reaching here is inherently about a cross-account copy (the
			// sourceAccountId !== targetAccountId guard above already established that), so
			// describeSharedAccountError() is always the right framing - not just for a plain
			// jmap-jam rejection, but also for copyEmailCrossAccount()'s own JmapUserError, whose
			// `.problems` (see that method's docblock) carries the raw SetError value(s) needed to
			// tell a real "forbidden" apart from some other failure (eg. a stale target mailbox).
			const fallback = e instanceof JmapUserError ? e.message : describeJmapError(e);
			throw new JmapUserError(describeSharedAccountError(this.egw, fallback, e, (e as any)?.problems ?? []));
		}
		finally
		{
			// see updateKeywords()
			this.requestCounterSync(profileID);
		}
		if (destroyOriginal)
		{
			await this.destroyIds(profileID, sourceMailboxId, ids);
		}
	}

	/**
	 * Move messages to another mailbox, via JMAP Email/set mailboxIds for a same-account move (a
	 * server-internal reference change, same as the classic IMAP COPY+move path already was - no
	 * message bytes pass through us either way), or, when the target folder resolves to a
	 * genuinely DIFFERENT JMAP accountId than a given message's own current account (eg. filing
	 * into, or out of, a shared folder someone else owns), Email/copy (RFC 8620 §5.4) into the
	 * target followed by destroying the original - only once the copy has actually succeeded,
	 * never destroy-then-copy.
	 *
	 * @param references
	 * @param targetProfileID must equal every reference's own profileID (shared accounts still
	 *  ride on the SAME JMAP session/profile - see resolveMailboxOwner()'s own docblock; only a
	 *  real, separate EGroupware mail profile is out of scope, same as before)
	 * @param targetFolderPath EGroupware "/"-joined folder path of the destination, within
	 *  targetProfileID - resolved via resolveMailboxOwner()/mailboxId(), same as getRows()
	 */
	async moveMessages(references : JmapMessageReference[], targetProfileID : string, targetFolderPath : string) : Promise<void>
	{
		if (!references.length || references.some(ref => ref.profileID !== targetProfileID))
		{
			throw new JmapUnsupportedOperationError('MailJmap.moveMessages(): cross-account move not supported');
		}
		const token = await this.ensureToken(targetProfileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		const client = this.clients[targetProfileID];
		const targetOwner = await this.resolveMailboxOwner(token, targetProfileID, targetFolderPath);
		const targetMailboxId = await this.mailboxId(client, targetOwner.accountId, targetOwner.cacheProfileID, targetOwner.folder);
		await Promise.all(Object.values(this.groupReferences(references)).map(group =>
			this.moveOrCopyIds(group[0].profileID, this.groupSourceAccountId(group, token.accountId), group[0].mailboxId,
				group.map(reference => reference.emailId), targetOwner.accountId, targetMailboxId,
				{mailboxIds: {[targetMailboxId]: true}}, client, true)));
	}

	/**
	 * Copy messages to another mailbox, via JMAP Email/set's PatchObject syntax (RFC 8620 §5.3) for
	 * a same-account copy - a partial "mailboxIds/<id>": true patch *adds* the target mailbox
	 * without touching the message's existing ones, unlike moveMessages()'s full-property
	 * replacement - or Email/copy (RFC 8620 §5.4) for a genuinely cross-account copy, same split as
	 * moveMessages() but never destroying the original.
	 */
	async copyMessages(references : JmapMessageReference[], targetProfileID : string, targetFolderPath : string) : Promise<void>
	{
		if (!references.length || references.some(ref => ref.profileID !== targetProfileID))
		{
			throw new JmapUnsupportedOperationError('MailJmap.copyMessages(): cross-account copy not supported');
		}
		const token = await this.ensureToken(targetProfileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		const client = this.clients[targetProfileID];
		const targetOwner = await this.resolveMailboxOwner(token, targetProfileID, targetFolderPath);
		const targetMailboxId = await this.mailboxId(client, targetOwner.accountId, targetOwner.cacheProfileID, targetOwner.folder);
		await Promise.all(Object.values(this.groupReferences(references)).map(group =>
			this.moveOrCopyIds(group[0].profileID, this.groupSourceAccountId(group, token.accountId), group[0].mailboxId,
				group.map(reference => reference.emailId), targetOwner.accountId, targetMailboxId,
				{[`mailboxIds/${targetMailboxId}`]: true}, client, false)));
	}

	/**
	 * Delete messages - always within their own account (there's no such thing as a cross-account
	 * delete). 'trash' moves them to the account's Trash mailbox (resolved via moveMessages() from
	 * the JMAP bootstrap's "trashFolder", see ensureToken()/mail_ui::ajax_jmapBootstrap()'s
	 * docblock); 'destroy' permanently removes them (JMAP Email/set destroy - the equivalent of
	 * Mail::deleteMessages()'s "remove_immediately", not "mark_as_deleted", which has no JMAP
	 * equivalent and has been removed entirely, see plan).
	 */
	/**
	 * Self-heal for EmailSubmission/set's "overQuota" SetError on a real-JMAP (Stalwart) account -
	 * see sendNewEmail()'s own docblock for why the backlog exists in the first place.
	 *
	 * Only ever purges objects older than a couple of minutes, never "everything" - a genuinely
	 * concurrent send from elsewhere (another tab, a mail-merge batch, ...) a split-second away
	 * from reaching its own post-success cleanup must never get raced by this destroying it first.
	 *
	 * Does NOT sort by sendAt (an earlier version did, assuming an ascending EmailSubmission/query
	 * sort would let it stop at the first non-stale page) - found live 2026-11-19 against a real,
	 * long-standing backlog (Stalwart production, pole.egroupware.org/Birgit) in the PHP-side twin
	 * of this method (Api\Mail\Jmap\EmailSubmission::destroyStaleSubmissions()): the purge
	 * destroyed NOTHING, every single time, including on the very first overQuota ever hit - a
	 * JMAP-level method error for an unsupported `sort` property (RFC 8621 S7.3 does not require
	 * sendAt to be sortable) resolves as ordinary data here, not a rejection, so it silently came
	 * back with no usable `list` and this loop thought there was nothing left to clean. Walking
	 * plain, unsorted pages instead needs more round-trips for a huge backlog, but cannot be
	 * defeated by a server not supporting a particular sort.
	 */
	private async purgeStaleEmailSubmissions(client : JamWebSocketClient, accountId : string, olderThanSeconds = 120,
		batch = 500, maxBatches = 20) : Promise<void>
	{
		const threshold = Date.now() - olderThanSeconds * 1000;
		try
		{
			for (let position = 0, n = 0; n < maxBatches; n++)
			{
				const [{submissions}] = await client.requestMany((t) =>
				{
					const ids = t.EmailSubmission.query({accountId, position, limit: batch});
					const submissions = t.EmailSubmission.get({accountId, ids: ids.$ref('/ids'), properties: ['sendAt']});
					return {ids, submissions};
				});
				const list = (submissions.list || []) as {id : string, sendAt? : string}[];
				if (!list.length) break;

				const stale = list
					.filter((submission) => submission.sendAt && Date.parse(submission.sendAt) < threshold)
					.map((submission) => submission.id);
				if (stale.length)
				{
					await client.requestMany((t) => ({destroyed: t.EmailSubmission.set({accountId, destroy: stale})}));
				}

				if (list.length < batch) break;	// last page

				// destroying some of THIS page shifts every later position down by that many -
				// correct for it, instead of advancing by the full page size and silently
				// skipping entries
				position += list.length - stale.length;
			}
		}
		catch (e)
		{
			console.error('MailJmap.purgeStaleEmailSubmissions(): failed to purge stale EmailSubmission objects', e);
		}
	}
	/**
	 * Send a brand-new message via JMAP Email/set + EmailSubmission/set - Step 1 of
	 * doc/ai/projects/mail-compose-jmap-migration.md: plain new-message compose only, no
	 * reply/forward context, no attachments, no S/MIME yet.
	 *
	 * Originally real-JMAP-only (a real-JMAP profile's JamWebSocketClient talks directly to
	 * Stalwart, see ProfileHandler::jmapBootstrap()'s $local branch, which already natively
	 * implements Identity/EmailSubmission - zero new server-side PHP needed for that backend) -
	 * the IMAP-shim backend (mail/jmap.php -> Api\Mail\Jmap\Imap) gained its own Email/create +
	 * EmailSubmission emulation in Step 2 (Imap::emailSet()/emailSubmissionSet()), so this now
	 * works for both backends uniformly.
	 *
	 * Mirrors mail/src/ApiHandler.php's sendViaJmap() (the REST API's own JMAP send path, already
	 * live-verified against real Stalwart 2026-08-27) - same Drafts-create-then-submit shape,
	 * same Drafts->Sent onSuccessUpdateEmail patch incl. marking the Sent copy read.
	 *
	 * @param profileID
	 * @param email
	 * @param smimeType Api\Mail\Smime::TYPE_SIGN|TYPE_ENCRYPT|TYPE_SIGN_ENCRYPT (see
	 *  MailCompose.SMIME_TYPE_*), or undefined for a normal, unsigned/unencrypted send - see
	 *  smimeEncryptBody()'s own docblock for the server round-trip this triggers
	 * @param passphrase only meaningful together with a signing smimeType - falls back to the
	 *  session-cached passphrase server-side if not given (same as the read-side
	 *  resolveSpecialCaseBody())
	 * @param passExpMinutes
	 * @param existingDraftEmailId a PRE-EXISTING draft this send is replacing (MailCompose.
	 *  bootstrapDraft()'s own jmapDraftEmailId, true draft-continuation) - destroyed after a
	 *  successful send, same "create new, then clean up the old copy" shape saveDraft()'s own
	 *  same-named param already uses for ordinary same-session autosave. Without this, resuming an
	 *  old draft and sending it would leave the ORIGINAL draft orphaned in the Drafts folder - only
	 *  the freshly-created one (this call's own emailId, moved Drafts->Sent above) ever gets
	 *  cleaned up automatically.
	 * @param pgpArmored Mailvelope's own already-encrypted armored output (compose.ts's
	 *  MailApp.mailvelope_editor.encrypt()) - mutually exclusive with smimeType, wrapped into a
	 *  proper bodyStructure via pgpEncryptBody() instead, entirely client-side (no server round-trip,
	 *  unlike S/MIME - see that method's own docblock for why)
	 * @throws JmapUserError on any failure - see unreachableError()'s docblock
	 * @throws JmapSmimePassphraseError smimeType needs signing and no passphrase (given or
	 *  session-cached) was enough to unlock the sender's own private key
	 * @return the just-sent message's own {emailId, mailboxId} (the Sent folder it landed in), plus
	 *  `rawBlobId` when the shim's own EmailSubmission/set response included one (see that class's
	 *  own docblock note on this exact property - a shim-only extension, never present for a real
	 *  Stalwart account). MailCompose's own cross-app-integration follow-up (to_infolog/to_tracker/
	 *  to_calendar) needs the raw source of what was actually sent - `rawBlobId`, when present, is
	 *  the ONLY safe way to get it back for the shim (found live 2026-09-04, ralf: "to_infolog
	 *  attaches the wrong mail/eml" - re-fetching via {mailboxId, emailId} afterward, the
	 *  Stalwart-safe fallback, can silently resolve to a DIFFERENT real message on the shim: its
	 *  deferred Sent-copy is a fresh IMAP APPEND with its own brand-new per-mailbox UID, unrelated
	 *  to `emailId`'s original Draft-folder UID number).
	 */
	async sendNewEmail(profileID : string, email : JmapNewEmail, smimeType? : string, passphrase? : string,
		passExpMinutes? : number, existingDraftEmailId? : string, pgpArmored? : string) :
		Promise<{emailId : string, mailboxId : string, rawBlobId? : string}>
	{
		try
		{
			const {token, client, identity, submissionIdentityId, draftsId, sentId, targetAccountId} =
				await this.resolveComposeContext(profileID, true);

			// S/MIME signing/encryption is tied to the EGroupware account's OWN stored credential
			// (smimeEncryptBody()'s own @param profileID docblock) - there's no certificate, or any
			// other admin-configurable identity data at all, for a pinned shared mailbox (see
			// getPinnedSharedMailboxIdentities()'s own docblock on that gap), so signing "as" one
			// would either fail outright server-side or, worse, silently sign with the VIEWER's own
			// certificate while claiming a different From address - block it explicitly instead.
			if (identity.sharedAccountId && smimeType)
			{
				throw new JmapUserError(this.egw.lang('S/MIME is not yet supported when sending as a shared mailbox'));
			}

			email = await this.resolveDistributionLists(email);
			if (targetAccountId !== token.accountId && email.attachments?.length)
			{
				email = {
					...email,
					attachments: await this.copyAttachmentsToAccount(client, token.accountId, targetAccountId, email.attachments),
				};
			}

			const bodyOverride = smimeType ?
				await this.smimeEncryptBody(profileID, token, client, identity, email, smimeType, passphrase, passExpMinutes) :
				pgpArmored ? await this.pgpEncryptBody(profileID, pgpArmored) : undefined;
			// TYPE_SIGN's "whole" shape needs Email/import, not Email/set create - see
			// importWholeMessageDraft()'s own docblock; a pre-built whole message has no hook for us
			// to add an extra header, so no Autocrypt header on that path (S/MIME-signed messages
			// don't need one anyway - Autocrypt is a PGP-only concept)
			const emailId = bodyOverride && 'whole' in bodyOverride ?
				await this.importWholeMessageDraft(client, targetAccountId, draftsId, bodyOverride.blobId) :
				await this.createDraftEmail(client, targetAccountId, identity, draftsId, email,
					bodyOverride as {type : string, blobId : string} | {type : string, subParts : {type : string, blobId : string}[]} | undefined,
					await this.buildAutocryptHeader(identity));

			// Additional folder(s) the user picked to also file the sent copy into (compose.xet's
			// "folder" picker, see JmapNewEmail.folder's own docblock) - JMAP lets one Email belong
			// to several mailboxes at once, so this is just more mailboxIds/<id> patch entries
			// alongside sentId, not a separate copy step the way classic Send.php needs one (plain
			// IMAP has no such concept). A path that no longer resolves (renamed/deleted folder) is
			// skipped rather than failing the whole send - same safety net sentFolder's own
			// fallback gets in resolveComposeContext().
			//
			// A path resolving to a DIFFERENT (shared) account can NOT go into extraFolderIds - an
			// Email's own mailboxIds patch can only ever reference mailboxes within its OWN account
			// (see resolveMailboxOwner()'s own docblock) - those are collected into
			// foreignExtraFolders instead, and filed via a separate Email/copy (RFC 8620 §5.4) call
			// AFTER the message has actually been created and sent (see below, near sentMailboxId).
			const extraFolderIds : Record<string, true> = {};
			const foreignExtraFolders : { accountId : string, mailboxId : string }[] = [];
			for (const path of email.folder ?? [])
			{
				try
				{
					const owner = await this.resolveMailboxOwner(token, profileID, path);
					const resolvedMailboxId = await this.mailboxId(client, owner.accountId, owner.cacheProfileID, owner.folder);
					if (owner.accountId === targetAccountId)
					{
						extraFolderIds[`mailboxIds/${resolvedMailboxId}`] = true;
					}
					else
					{
						foreignExtraFolders.push({accountId: owner.accountId, mailboxId: resolvedMailboxId});
					}
				}
				catch (e)
				{
					console.error(`MailJmap.sendNewEmail(): could not resolve folder '${path}', skipping it`, e);
				}
			}

			// The IMAP-shim backend (Api\Mail\Jmap\Imap::emailSubmissionSet()) does its whole
			// send+file-into-Sent+delete-draft dance in ONE go, driven entirely by parsing
			// onSuccessUpdateEmail OUT of this very call's own $args (it has no separate Email/set
			// "move" step at all, and its own per-target try/catch + Push-notification reporting,
			// from the earlier #126 help-forum "Sent folder" fix, already surfaces a failure there
			// visibly) - so it still needs onSuccessUpdateEmail embedded in THIS call, unchanged.
			// A real-JMAP (Stalwart) account doesn't need or get that special handling below - see
			// the separate explicit Email/set call just past the success check for why.
			const submissionArgs = {
				accountId: targetAccountId,
				create: {sub1: {emailId, identityId: submissionIdentityId}},
				...(token.isLocal ? {
					onSuccessUpdateEmail: {
						'#sub1': {
							[`mailboxIds/${draftsId}`]: null,
							[`mailboxIds/${sentId}`]: true,
							...extraFolderIds,
							'keywords/$draft': null,
							'keywords/$seen': true,
						},
					},
				} : {}),
			};
			let [{submission}] = await client.requestMany((t) => ({submission: t.EmailSubmission.set(submissionArgs)}));

			// Stalwart (and presumably other real-JMAP servers) enforce a hard per-account QUOTA
			// on how many EmailSubmission objects they keep (RFC 8621 S7.1 allows but doesn't
			// require indefinite retention) - nothing here, or on the server-side PHP
			// Horde_Mail_Transport send path (Api\Mail\Jmap\EmailSubmission::submit(), which got
			// this same fix first), ever polls deliveryStatus afterwards, so every submission
			// that's never destroyed permanently burns one slot. Found live 2026-11-19 (Birgit,
			// Stalwart production, pole.egroupware.org): the PHP-only fix did NOT cover this -
			// THIS client-side send path (real-JMAP accounts only; token.isLocal is the IMAP-
			// shim's own entirely separate code path/backend, with no such quota) talks to
			// Stalwart directly from the browser, never through that PHP class at all. Self-heal
			// instead of failing the send: purge the backlog and retry ONCE, rather than making
			// the user (or an admin on their behalf) manually clean up before they can send again.
			if (!token.isLocal && submission.notCreated?.sub1?.type === 'overQuota')
			{
				await this.purgeStaleEmailSubmissions(client, targetAccountId);
				[{submission}] = await client.requestMany((t) => ({submission: t.EmailSubmission.set(submissionArgs)}));
			}
			if (!submission.created?.sub1)
			{
				// ralf, 2026-11-04: this specific, structured, well-known case (EmailSubmission/set's
				// own RFC 8621 S7.4 "tooLarge" type - either Stalwart's native response, or
				// Imap::emailSubmissionSet()'s own reclassification of a size-rejecting SMTP
				// response from the shim's outbound relay) deserves its own translated, actionable
				// wording, not the server's raw text. The client-side size pre-checks should
				// normally prevent an attachment this large from ever reaching send at all; this is
				// the safety net for whatever drift between the admin's configured limits and the
				// real mail server's own ones slips through anyway.
				if (isTooLargeProblem(Object.values(submission.notCreated ?? {})))
				{
					throw new JmapUserError(this.egw.lang(
						'This message is too large for the mail server to accept - switch one or more attachments to a download link and try again'));
				}
				throw new JmapUserError(describeSetError(submission.notCreated) ?? this.egw.lang('Failed to send message'));
			}
			if (!token.isLocal)
			{
				// best-effort self-cleanup, mirroring Api\Mail\Jmap\EmailSubmission::submit()'s own
				// $destroySubmission default - nothing here ever polls deliveryStatus afterwards, so
				// the object is dead weight the moment this succeeds; never let a cleanup failure
				// affect the (already successful) send
				try
				{
					await client.requestMany((t) => ({
						destroyed: t.EmailSubmission.set({accountId: targetAccountId, destroy: [submission.created.sub1.id]}),
					}));
				}
				catch (e)
				{
					console.error('MailJmap.sendNewEmail(): failed to self-clean the just-created EmailSubmission object', e);
				}
			}
			// ticket #125092 (Ingo/Birgit Becker): the classic, now-deleted
			// mail_compose::compose()'s own LastSignatureIDUsed write-back (0fcea2103a) never got
			// reimplemented for this client-side JMAP send - "use last used signature" (the
			// mail/defaultIdentity preference's default/unset value) silently never remembered
			// anything, always falling through to whatever compose.ts's own server-rendered
			// initial selection happened to be. this.identity.id (not submissionIdentityId,
			// Stalwart's own OPAQUE identity id - meaningless as a stored "last used" value) is
			// the real, numeric ident_id actually used for THIS send, same value a reply/forward's
			// own recipient-matching or a later compose would need to recognize again.
			this.rememberLastUsedIdentity(profileID.split(':', 2)[0], identity.id);
			// ticket #125201 - see describeFailedRecipientsWarning()'s own docblock
			const warning = describeFailedRecipientsWarning(this.egw, (submission.created.sub1 as any).failedRecipients);
			if (warning) this.egw.message(warning, 'warning');
			// Moving the just-submitted Draft -> Sent used to ride along as an EmailSubmission/set
			// "onSuccessUpdateEmail" implicit follow-up call - found live (help forum/Ingo, acc_id
			// shared with ralf - "sent mail does NOT end up in Sent folder", worked for ralf, not
			// for Ingo on the SAME account config): jmap-jam's requestMany() only returns data for
			// the INVOCATIONS the caller explicitly drafted - an implicit onSuccess* call's own
			// result (including any notUpdated) is a separate, unnamed methodResponse entry that
			// was silently discarded here, so if Stalwart ever rejected that implicit patch the
			// message still sent fine but the Sent-copy filing failed with ZERO visible error.
			// Issuing it as its own explicit, named Email/set call (same notUpdated-checking
			// pattern as e.g. moveMessages()/renameMailbox() elsewhere in this file) trades one
			// extra round-trip for actually seeing a failure here.
			let sentMailboxId = sentId;
			if (!token.isLocal)
			{
				try
				{
					const [{result}] = await client.requestMany((t) => ({
						result: t.Email.set({
							accountId: targetAccountId,
							update: {
								[emailId] : {
									[`mailboxIds/${draftsId}`]: null,
									[`mailboxIds/${sentId}`]: true,
									...extraFolderIds,
									'keywords/$draft': null,
									'keywords/$seen': true,
								},
							},
						}),
					}));
					if (result?.notUpdated?.[emailId])
					{
						sentMailboxId = draftsId;	// the patch failed atomically - message is still where createDraftEmail() put it
						this.egw.message(this.egw.lang('Mail sent successfully, but failed to copy it to the Sent folder')+
							': '+(describeSetError(result.notUpdated) ?? this.egw.lang('unknown error')), 'warning');
					}
				}
				catch (e)
				{
					sentMailboxId = draftsId;
					console.error('MailJmap.sendNewEmail(): failed to file the Sent copy', e);
					this.egw.message(this.egw.lang('Mail sent successfully, but failed to copy it to the Sent folder')+
						': '+(describeJmapError(e) ?? this.egw.lang('unknown error')), 'warning');
				}
			}
			// File the just-sent message into any additional folder(s) that resolved to a DIFFERENT
			// (shared) account - see foreignExtraFolders' own docblock above for why these couldn't
			// ride along in extraFolderIds. One Email/copy per target, never failing the (already
			// successful) send over an extra filing folder - same try/catch-and-skip behaviour
			// extraFolderIds' own resolution loop already has.
			if (foreignExtraFolders.length)
			{
				const keywordsById = await this.fetchEmailKeywords(client, targetAccountId, [emailId]);
				await Promise.all(foreignExtraFolders.map(async(target) =>
				{
					try
					{
						await this.copyEmailCrossAccount(
							client, targetAccountId, target.accountId, emailId, target.mailboxId, keywordsById[emailId]);
					}
					catch (e)
					{
						console.error(`MailJmap.sendNewEmail(): could not file the sent copy into shared account '${target.accountId}', skipping it`, e);
					}
				}));
			}
			if (existingDraftEmailId)
			{
				try
				{
					await client.requestMany((t) => ({
						// same shim mailboxId requirement as saveDraft()'s own identical cleanup -
						// see its docblock
						destroyed: t.Email.set({
							accountId: targetAccountId,
							destroy: [existingDraftEmailId],
							...(token.isLocal ? {mailboxId: draftsId} : {}),
						}),
					}));
				}
				catch (e)
				{
					console.error('MailJmap.sendNewEmail(): failed to clean up the previous draft copy', e);
				}
			}
			return {emailId, mailboxId : sentMailboxId, rawBlobId : (submission.created.sub1 as any).blobId};
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			const message = describeJmapError(e);
			if (!message)
			{
				// a genuine "couldn't even talk to the server" failure, not a real JMAP/business
				// error with its own actionable message - unlike every other popupCheckCert()
				// call site, this one genuinely is the outgoing (submission/SMTP) connection, not
				// incoming - see popupCheckCert()'s own @param type docblock
				this.popupCheckCert(profileID, 'smtp', e);
			}
			console.error('MailJmap.sendNewEmail(): failed', e);
			throw new JmapUserError(message ?? this.egw.lang('Account not reachable'));
		}
	}

	/**
	 * S/MIME sign/encrypt an about-to-be-sent message's body - doc/ai/projects/
	 * mail-compose-jmap-migration.md's Step 6 (send-side S/MIME, 2026-09-01 client wiring). Server-
	 * side is 100% of the actual work (private key material never leaves the server) - this builds
	 * the SAME Email properties createDraftEmail() would otherwise send straight to Email/set
	 * (resolveOutgoingInlineImages() + draftEmailProperties(), so an HTML body's inline images are
	 * already real cid:-referenced blob attachments, not dangling client-only blob: URLs, by the
	 * time the server signs/encrypts it), hands them to mail.EGroupware\\Mail\\Ui.
	 * ajax_smimeEncryptEmailProperties() (JmapImap::smimeEncryptEmailProperties()'s own docblock has
	 * the full design), and returns the blobId+type createDraftEmail() swaps into bodyStructure in
	 * place of the multipart structure it would otherwise build.
	 *
	 * @param profileID EGroupware's own mail account id (acc_id) - NEVER token.accountId: for a
	 *  real-JMAP/Stalwart account that's Stalwart's own opaque JMAP accountId (eg. "b"), which
	 *  Api\Mail\Smime::get_acc_smime()/Credentials::read() have no way to resolve back to an
	 *  EGroupware account - found live 2026-09-01 via get_acc_smime() returning false outright
	 *  ("no error anywhere... doesn't matter if correct or wrong passphrase" - it never even got
	 *  that far, the credential lookup itself silently found nothing for accountId "b").
	 * @param token
	 * @param client
	 * @param identity
	 * @param email
	 * @param smimeType Api\Mail\Smime::TYPE_SIGN|TYPE_ENCRYPT|TYPE_SIGN_ENCRYPT
	 * @param passphrase
	 * @throws JmapSmimePassphraseError
	 * @throws JmapUserError no certificate found, or any other failure
	 */
	private async smimeEncryptBody(profileID : string, token : JmapToken, client : JamClient, identity : any, email : JmapNewEmail,
		smimeType : string, passphrase? : string,
		passExpMinutes? : number) : Promise<{type : string, blobId : string} | {whole : true, blobId : string}>
	{
		const {body, inlineImages} = await this.resolveOutgoingInlineImages(client, token.accountId, email.body ?? '', !!email.isHtml);
		const emailProperties = this.draftEmailProperties(identity, {...email, body}, inlineImages);
		const result : any = await this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_smimeEncryptEmailProperties',
			[profileID, emailProperties, smimeType, passphrase || '', passExpMinutes ?? null]);
		if (result?.needsPassphrase)
		{
			throw new JmapSmimePassphraseError(result.message || this.egw.lang('You need to enter your S/MIME passphrase to send this message.'));
		}
		if (!result?.blobId)
		{
			throw new JmapUserError(result?.error || this.egw.lang('Failed to sign/encrypt message'));
		}
		// TYPE_SIGN's multipart/signed result comes back as a WHOLE raw message blob instead of a
		// single body-entity one - see ajax_smimeEncryptEmailProperties()'s own PHP-side docblock
		return result.whole ? {whole: true, blobId: result.blobId} : {type: result.type, blobId: result.blobId};
	}

	/**
	 * Wrap an already-PGP-encrypted armored message (Mailvelope's own `editor.encrypt()` output)
	 * into an RFC 3156 multipart/encrypted bodyStructure - createDraftEmail()'s bodyOverride swap,
	 * same mechanism smimeEncryptBody() uses, but with NO server round-trip at all: unlike S/MIME
	 * (whose signing/encryption happens server-side against a stored cert, private key material
	 * never leaving the server), Mailvelope's embedded OpenPGP engine already produced the
	 * ciphertext client-side, in the browser - there's nothing left for the server to do. Two tiny
	 * blobs, uploaded via the same uploadAttachment() primitive real attachments use: RFC 3156 §4's
	 * fixed "Version: 1" identifier part, and the armored ciphertext itself.
	 *
	 * @param profileID
	 * @param armored Mailvelope's `-----BEGIN PGP MESSAGE-----...` armored output
	 */
	private async pgpEncryptBody(profileID : string, armored : string) :
		Promise<{type : string, subParts : {type : string, blobId : string}[]}>
	{
		const [version, cipher] = await Promise.all([
			this.uploadAttachment(profileID, new Blob(['Version: 1\n'], {type: 'application/pgp-encrypted'}),
				'version', 'application/pgp-encrypted'),
			this.uploadAttachment(profileID, new Blob([armored], {type: 'application/octet-stream'}),
				'encrypted.asc', 'application/octet-stream'),
		]);
		return {
			// RFC 3156 §4 requires a `protocol` Content-Type parameter naming the OpenPGP
			// identifier part's own media type - JMAP's structured EmailBodyPart properties have no
			// dedicated field for extra Content-Type parameters (only `type`, the bare media type),
			// but live-verified against real Stalwart (2026-09-08) that it takes the WHOLE
			// `type; params` string verbatim into the actual Content-Type header rather than
			// rejecting/stripping it - simplest way to get a spec-correct header out of this
			// property set. Without this, Stalwart still built a working multipart/encrypted
			// structure (both subParts render correctly), just missing this one parameter - so a
			// server that instead did reject or strip it would only cost strict RFC-compliance, not
			// a broken message.
			type: 'multipart/encrypted; protocol="application/pgp-encrypted"',
			subParts: [
				{type: version.type, blobId: version.blobId},
				{type: cipher.type, blobId: cipher.blobId},
			],
		};
	}

	/**
	 * Create (or reimport-and-replace) a Drafts-mailbox Email via JMAP Email/set - the autosave/
	 * "save as draft" counterpart to sendNewEmail(), same scope limits (real-JMAP accounts only,
	 * no attachments/S-MIME yet - see doc/ai/projects/mail-compose-jmap-migration.md's Step 1).
	 * "autosave basically does the same as sendNewEmail(), but periodically into Drafts" (ralf,
	 * 2026-08-27).
	 *
	 * Reimport-and-replace, NOT an in-place Email/set update: found live 2026-08-27 that Stalwart
	 * rejects updating body/header properties on an existing Email ("Invalid property or value")
	 * even though the identical properties are accepted on create - Stalwart's blob store is
	 * write-once (ralf), an Email's content can never be modified in place, only deleted, so this
	 * uses the same reimport-and-replace semantics already decided for the IMAP-shim, uniformly
	 * for both backends (RFC 8621 §4.6 never guaranteed arbitrary Email updates either way, only
	 * keywords/mailboxIds are universally required). The previous draft copy is destroyed
	 * best-effort AFTER the new one is confirmed created - a cleanup failure there must not fail
	 * the save itself, which already succeeded.
	 *
	 * @param profileID
	 * @param email
	 * @param existingEmailId already-drafted Email id from a PREVIOUS call in this same compose
	 *  session, destroyed once its replacement is created - undefined for the first save of a
	 *  brand new message
	 * @param pgpArmored Mailvelope's own already-encrypted armored output - see sendNewEmail()'s
	 *  own param docblock; same pgpEncryptBody() bodyStructure swap, no server round-trip
	 * @returns the drafted Email's id and its Drafts mailboxId - pass emailId back in as
	 *  existingEmailId on the next call
	 * @throws JmapUserError on any failure - see unreachableError()'s docblock. IMAP-shim accounts
	 *  gained Email/create support in Step 2 (Api\Mail\Jmap\Imap::emailSet()), so this no longer
	 *  throws JmapUnsupportedBackendError for token.isLocal the way it used to.
	 */
	async saveDraft(profileID : string, email : JmapNewEmail, existingEmailId? : string, pgpArmored? : string) :
		Promise<{emailId : string, mailboxId : string}>
	{
		try
		{
			const {token, client, identity, draftsId, targetAccountId} = await this.resolveComposeContext(profileID, false);

			if (targetAccountId !== token.accountId && email.attachments?.length)
			{
				email = {
					...email,
					attachments: await this.copyAttachmentsToAccount(client, token.accountId, targetAccountId, email.attachments),
				};
			}
			const bodyOverride = pgpArmored ? await this.pgpEncryptBody(profileID, pgpArmored) : undefined;
			const emailId = await this.createDraftEmail(client, targetAccountId, identity, draftsId, email, bodyOverride);
			if (existingEmailId)
			{
				try
				{
					await client.requestMany((t) => ({
						// the IMAP-shim's Email/set requires our own local-only 'mailboxId' extension
						// to know which folder to search for the id to destroy (a real JMAP server
						// needs no such hint, and may reject an argument it doesn't recognize) - the
						// previous draft copy is always in Drafts, since createDraftEmail() above is
						// the only thing that ever creates one
						destroyed: t.Email.set({
							accountId: targetAccountId,
							destroy: [existingEmailId],
							...(token.isLocal ? {mailboxId: draftsId} : {}),
						}),
					}));
				}
				catch (e)
				{
					console.error('MailJmap.saveDraft(): failed to clean up the previous draft copy', e);
				}
			}
			return {emailId, mailboxId : draftsId};
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			const message = describeJmapError(e);
			console.error('MailJmap.saveDraft(): failed', e);
			throw new JmapUserError(message ?? this.egw.lang('Account not reachable'));
		}
	}

	/**
	 * Fetch every identity configured for this account (name, email, and both signature variants),
	 * for the compose "From" dropdown + signature insertion - works uniformly for both backends.
	 *
	 * Deliberately NOT a direct-to-backend JMAP call via `this.clients[profileID]` (unlike almost
	 * everything else in this class) - a real-JMAP account's client talks straight to Stalwart
	 * over WS/HTTP, with no EGroupware PHP in the loop at all for a normal Identity/get, but we
	 * never sync identity/signature data to Stalwart (see Api\Mail\Jmap\Identity's own docblock) -
	 * found live 2026-08-27: calling Identity/get that way returned Stalwart's own auto-
	 * provisioned per-alias identities, opaque non-numeric ids ('b', 'c', ...) that can never
	 * match EGroupware's own numeric ident_id either, and no signatures at all.
	 *
	 * Goes straight to the local shim's own endpoint (mail/jmap.php -> Imap::dispatch()'s
	 * Identity/get case -> Identity::synthesize(), already shared with Http's own Identity/get)
	 * for EVERY account regardless of backend - not through a client instance at all, since a
	 * real-JMAP account's own client is wired to Stalwart's URL, not the shim's (ralf, 2026-08-27:
	 * routing through "our already server-side shim" this way means later syncing identities to
	 * Stalwart natively only needs changing the shim's own Identity/get handling, zero client
	 * changes here).
	 */
	async getIdentities(profileID : string) : Promise<JmapIdentity[]>
	{
		try
		{
			const response = await fetch(this.egw.link('/mail/jmap.php'), {
				method: 'POST',
				credentials: 'same-origin',
				headers: {'Content-Type': 'application/json'},
				body: JSON.stringify({methodCalls: [['Identity/get', {accountId: profileID}, 'c0']]}),
			});
			if (!response.ok)
			{
				throw new Error('HTTP ' + response.status);
			}
			const {methodResponses} = await response.json();
			const [method, result] = methodResponses?.[0] ?? [];
			if (method === 'error')
			{
				throw result;
			}
			// pinned shared mailboxes (doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase
			// 3) append their own synthetic "From" identities here, never through the shim above -
			// there's no egw_ea_identities row for a shared mailbox at all (see that method's own
			// docblock for the admin-default-identity gap this still leaves open)
			return [...(result?.list ?? []), ...(await this.getPinnedSharedMailboxIdentities(profileID))];
		}
		catch (e)
		{
			console.error('MailJmap.getIdentities(): failed', e);
			throw new JmapUserError(describeJmapError(e) ?? this.egw.lang('Unable to connect to the mail server'));
		}
	}

	/**
	 * One synthetic JmapIdentity per currently PINNED shared mailbox
	 * (getPinnedSharedAccountMailboxes()'s own pinned subset of sharedAccountEntries()) - lets the
	 * compose "From" dropdown offer sending AS the pinned mailbox itself,
	 * doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 3. Only ever appended by
	 * getIdentities() above, never called standalone.
	 *
	 * The displayed name/signature come from a REAL EGroupware identity wherever possible
	 * (`EGroupware\Mail\Ui::ajax_groupIdentity()` -> `Mail\Account::groupIdentity()`: prefers an
	 * identity an admin/user already created for this exact email, else auto-creates an empty one
	 * scoped to the group's own negative account id - there is no `Mail\Account`/`egw_ea_accounts`
	 * row for a shared mailbox at all, so this is the only place one can come from). Deliberately
	 * does NOT go through Stalwart's own native `Identity/get` at all (an earlier version of this
	 * method did, purely to discover each account's own email - unnecessary, sharedAccountEntries()
	 * already knows it from the same JMAP session, see session.accounts[accountId].name read
	 * below): a GROUP_SYNC_MAILBOX-mode group mailbox's own account can return Stalwart's own
	 * "accountNotSupportedByMethod" for Identity/get entirely (confirmed live 2026-12-30), which
	 * would otherwise have hidden it from the From dropdown completely, with no real identity ever
	 * offered for it at all - every pinned mailbox now gets one regardless.
	 *
	 * `id` embeds the foreign accountId the exact same way every other shared-mailbox id in this
	 * file already does (SHARED_ACCOUNTS_ROOT_ID + accountId + SHARED_ACCOUNT_SEP + a fixed
	 * literal suffix - there's no real per-mailbox "native identity id" involved any more, just a
	 * non-empty marker so decodeSharedMailboxId() still has something to split on), so
	 * resolveComposeContext() can recover the target accountId purely from the chosen ident_id
	 * string, with no extra lookup and no loss of its own getIdentities()/mailbox-batch parallelism.
	 *
	 * @return [] for a local-shim account (no shared-mailbox concept at all) or once nothing is
	 *  pinned - never throws, a failure here must not block the account's own real identities from
	 *  loading (same "degrade gracefully" contract as getPinnedSharedAccountMailboxes()).
	 */
	private async getPinnedSharedMailboxIdentities(profileID : string) : Promise<JmapIdentity[]>
	{
		try
		{
			const token = await this.ensureToken(profileID);
			if (!token || token.isLocal) return [];
			const entries = (await this.sharedAccountEntries(profileID))
				.filter(([, name]) => this.isPinnedSharedAccount(profileID, name));
			if (!entries.length) return [];
			const session : any = await this.clients[profileID].session;
			const identities = await Promise.all(entries.map(async([accountId, name]) : Promise<JmapIdentity | null> =>
			{
				const email = session?.accounts?.[accountId]?.name;
				if (!email) return null;
				let identity : Partial<JmapIdentity> = {};
				try
				{
					identity = (await this.egw.request('EGroupware\\Mail\\Ui::ajax_groupIdentity', [email])) ?? {};
				}
				catch (e)
				{
					console.error(`MailJmap.getPinnedSharedMailboxIdentities(): failed to resolve/create the real identity for '${email}', offering a bare fallback instead`, e);
				}
				return {
					...identity,
					id: MailJmap.SHARED_ACCOUNTS_ROOT_ID + accountId + MailJmap.SHARED_ACCOUNT_SEP + 'identity',
					name: identity.name || name,
					email,
					replyTo: null,
					bcc: null,
					textSignature: identity.textSignature ?? '',
					htmlSignature: identity.htmlSignature ?? '',
					mayDelete: false,
					isStandard: false,
					isPersonal: false,
					sharedAccountId: accountId,
				} as JmapIdentity;
			}));
			return identities.filter((i) : i is JmapIdentity => !!i);
		}
		catch (e)
		{
			console.error('MailJmap.getPinnedSharedMailboxIdentities(): failed, pinned mailboxes not offered as a From identity this time', e);
			return [];
		}
	}

	/**
	 * `id` of the `<div>` wrapping an HTML-mode inserted signature (ruler + signature markup, plus
	 * 'top' placement's own leading/trailing spacing) - lets a later identity switch
	 * (compose.ts's updateSignatureForIdentity()) locate and remove exactly that element via
	 * DOMParser instead of a raw-string offset match. Found live 2026-09-03 (ralf: "changing
	 * identity while composing doesn't remove the prior signature... just clicking in the message
	 * field already causes this"): TinyMCE re-serializes its own DOM on mere focus/interaction, no
	 * typing needed - e.g. one observed case shrank by 5 bytes from a single click placing the
	 * cursor inside the editor. That silently broke the previous exact-suffix/prefix string match
	 * this method's own docblock used to describe (`current.endsWith(previousSignatureBlock)`),
	 * which is why a real DOM element with a stable `id` is used now instead of the classic
	 * server-side implementation's `<!-- HTMLSIGBEGIN/END -->` HTML *comment* marker - TinyMCE's
	 * own content-sanitizer can (and does) strip comments, but preserves a real element's `id`/
	 * `data-*` attributes, so it survives the same re-serialization that breaks byte-exact matching.
	 */
	static readonly SIGNATURE_MARKER_ID = 'mail-compose-signature';

	/**
	 * Combine a compose body with an identity's signature, honouring the classic
	 * insertSignatureAtTopOfMessage/disableRulerForSignatureSeparation prefs
	 * (mail_compose.inc.php:1246-1297, ported 1:1 for the placement math) - pure string
	 * composition, no JMAP call involved, no widget/DOM access either (caller sets the result into
	 * the html- or text-edit-widget itself).
	 *
	 * Callers MUST pass the body WITHOUT any previously-inserted signature every time (eg. their
	 * own pristine copy from before the first insertion) - never the result of a PREVIOUS call to
	 * this function. On identity switch, re-run this against that same original body with the
	 * newly-selected identity's signature; there is no relocate-an-already-inserted-signature step
	 * here - holding the pristine body client-side makes that whole mechanism unnecessary, not just
	 * moved. For HTML mode, the inserted block is wrapped in a `<div id="SIGNATURE_MARKER_ID">` so
	 * the caller can find/remove it via DOM query on the next switch (see SIGNATURE_MARKER_ID's own
	 * docblock) rather than a raw string match - plain-text mode has no such wrapping (nothing to
	 * mark up), the caller still tracks placement/length for that case.
	 *
	 * Simplification vs. the classic implementation: skips the "does the signature's own markup
	 * already start with a block-level HTML element" check that conditionally wraps it in an extra
	 * `<div>` - a minor rendering nicety for the ruler/spacing, not core placement behaviour;
	 * revisit if a visual regression shows up in testing.
	 *
	 * @param body current body, WITHOUT any signature
	 * @param mimeType 'html' | 'plain' - selects which of signature's two variants is used
	 * @param signature identity.htmlSignature/identity.textSignature (JmapIdentity) - both already
	 *  merge-resolved (and, for textSignature, already HTML-to-plain-text converted) server-side
	 * @param options.placement 'top' | 'below' | 'none' - matches insertSignatureAtTopOfMessage's
	 *  '1' / '0'-or-unset / 'no_belowaftersend' values respectively ('none': don't insert now -
	 *  eg. append fresh only right before send, entirely the caller's own concern, this function
	 *  just returns body unchanged)
	 * @param options.disableRuler mailPreferences.disableRulerForSignatureSeparation, or true if
	 *  the signature is empty (matches the classic default - no separator with nothing to separate)
	 * @param options.isReply true for reply/forward (never adds an empty leading line above an
	 *  existing quoted body) - false (default) for new-message compose
	 * @param options.formatBlock the "start" blank leading line's own tag must match the editor's
	 *  own forced_root_block (Et2HtmlArea's `rte_formatblock` preference, normalizeFormatBlock()) -
	 *  'div' for the legacy "Small Paragraph" preference value, 'p' (default) otherwise. Inserting a
	 *  mismatched block type here is foreign structure the editor never generates itself, which is
	 *  exactly the kind of thing TinyMCE's own DOM re-serialization is free to merge/collapse away
	 *  differently than a same-typed empty block on focus - ralf, 2026-09-22, generalizing the
	 *  'no_belowaftersend' fix into the enumerated preference matrix. Plain-text mode is unaffected
	 *  (no tags at all).
	 */
	static composeBodyWithSignature(
		body : string,
		mimeType : 'html' | 'plain',
		signature : Pick<JmapIdentity, 'htmlSignature' | 'textSignature'>,
		options : {placement : 'top' | 'below' | 'none', disableRuler? : boolean, isReply? : boolean, formatBlock? : string}
	) : string
	{
		const startTag = options.formatBlock === 'div' ? 'div' : 'p';
		const startLine = mimeType === 'html' ? `<${startTag}><br/></${startTag}>\n` : '\r\n';
		const sigSource = mimeType === 'html' ? signature.htmlSignature : signature.textSignature;
		if (options.placement === 'none' || !sigSource)
		{
			// no signature block is inserted here (either deferred to send-time,
			// insertSignatureAtTopOfMessage's 'no_belowaftersend' - see ComposeMessageBuilder.php's
			// own appending right before the MIME message is built - or none configured at all) -
			// but a reply/forward still needs its own "somewhere to click and type" blank leading
			// line above the quoted body regardless, same as every other branch below already gives
			// it. That's an independent concern from whether/when a signature gets added, previously
			// conflated by this early return - found live 2026-09-22 (Ingo, reproduced in Chrome):
			// replying with 'no_belowaftersend' set left the quoted text glued to the very top of
			// the editor with nowhere to type before it.
			return options.isReply ? startLine + body : body;
		}
		const disableRuler = !!options.disableRuler;

		let start : string, before : string, inbetween : string;
		if (mimeType === 'html')
		{
			start = startLine;
			before = disableRuler ? '' : '<hr class="ruler" style="border:1px dotted silver; width:100%;">';
			inbetween = '';
		}
		else
		{
			before = disableRuler ? '\r\n' : '\r\n-- \r\n';
			start = inbetween = '\r\n';
		}
		// if there's already a body and this isn't a reply/forward, don't add an empty line above it
		if (body && !options.isReply)
		{
			start = '';
		}

		if (options.placement === 'below')
		{
			const block = mimeType === 'html'
				? `<div id="${this.SIGNATURE_MARKER_ID}">${before}${sigSource}</div>`
				: before + sigSource;
			return start + body + block;
		}
		// `start` (the blank leading line given to an otherwise-empty compose) stays OUTSIDE the
		// marker div here too, same as the 'below' case above - it used to be nested INSIDE it
		// (`<div id=...>${start}${before}...`), so a user who typed into that very first, seemingly
		// ordinary blank line (the only place to click in a fresh 'top'-placement compose) had their
		// own text deleted right along with the old signature on the next identity switch, since
		// updateSignatureForIdentity()'s HTML-mode removal deletes the whole marker div wholesale
		// (found live 2026-09-04, ralf: signature swaps correctly now, but "changing the identity
		// also removes the text already written" - a regression surfaced by that very fix, which
		// made the marker-div removal reliable enough to finally run on every switch).
		const block = mimeType === 'html'
			? `<div id="${this.SIGNATURE_MARKER_ID}">${before}${sigSource}${inbetween}</div>`
			: before + sigSource + inbetween;
		return start + block + body;
	}

	/** Also used by compose.ts's client-side mimeType (HTML/plain) toggle handler. */
	static escapeHtml(text : string) : string
	{
		const div = document.createElement('div');
		div.textContent = text;
		return div.innerHTML;
	}

	/**
	 * `Response.blob()` derives the Blob's own `.type` from the response's `Content-Type` header -
	 * not safe to trust for a `<img src="blob:...">`/view-link URL: found live 2026-08-31 that
	 * Stalwart's own blob-download endpoint can send back a MALFORMED header for a type containing
	 * "+" - jmap-jam's own `downloadBlob()` URL-templating does a naive string-substitution of our
	 * `mimeType` into the request URL's query string with no `encodeURIComponent()` at all, and a
	 * raw "+" there gets decoded back as a literal space server-side (the classic query-string
	 * "+"-means-space convention) - "image/svg+xml" round-trips as "image/svg xml", which Chrome
	 * then refuses to render as an image even though the actual bytes are perfectly valid. Every
	 * caller here already KNOWS the correct mime type (it's the exact same value sent as the
	 * request's own hint), so enforcing it ourselves sidesteps the whole class of "the response's
	 * own Content-Type doesn't match what we asked for" problem, not just this one encoding bug -
	 * and costs nothing extra when the header happens to already be right.
	 */
	private static withKnownType(blob : Blob, mimeType : string) : Blob
	{
		return (mimeType && blob.type !== mimeType) ? new Blob([blob], {type: mimeType}) : blob;
	}

	/**
	 * Same MIME-type enforcement as withKnownType(), plus wrapping the result in a named File -
	 * a plain Blob has no filename at all, so a blob: URL created from one (getAttachmentViewUrl()'s
	 * "click to view" URL, opened directly in a new tab/the browser's native PDF viewer) offers
	 * nothing but its own opaque UUID as the suggested name when the user saves from THAT window -
	 * tracker #124541 ("open the attachment, then download from within that view gets a cryptic
	 * name" - direct download already worked, since downloadAttachment() explicitly sets an
	 * anchor's own `download` attribute instead of relying on the blob's name). A File is-a Blob,
	 * so every other consumer of the returned value (img.src, <embed>/<iframe> src, fetch) keeps
	 * working unchanged.
	 */
	private static withKnownFilename(blob : Blob, mimeType : string, filename : string) : Blob
	{
		return new File([blob], filename || 'attachment', {type: mimeType || blob.type});
	}

	/**
	 * Build the "original message" attribution block + quoted body for a reply, from
	 * fetchForReply()'s result - ported from mail_compose.inc.php's getReplyData() (the attribution
	 * fieldset + `<blockquote>`/plain '>' quoting), with 2 deliberate simplifications for this
	 * first slice (doc/ai/projects/mail-compose-jmap-migration.md's Step 4): no nested-quote-depth
	 * tracking or word-wrap for plain-text (a single flat '> ' prefix per line instead), and no
	 * "strip the original message's own trailing signature from the quote" heuristic (RFC 3676
	 * §4.3) - both nice-to-haves, not load-bearing for a first working version.
	 *
	 * @param context fetchForReply()'s result - context.body/context.mimeType are the ORIGINAL
	 *  message's own shape, unrelated to the target compose's actual mode (see targetIsHtml)
	 * @param targetIsHtml the mode the COMPOSE is actually going to be in - normally the same as
	 *  the original message's own mimeType (`context.mimeType === 'html'`, the default), but the
	 *  two can now disagree: MailCompose.bootstrapReply()'s own `replyOptions` preference
	 *  ("force html"/"force text") can pick a DIFFERENT mode than the original message actually
	 *  has (ticket #125251 - a plain-text original, force-html preference: the quoted body came
	 *  back as raw plain-text with literal newlines, which an HTML/TinyMCE editor collapses into
	 *  one run-on paragraph exactly like any other whitespace - "Zeilenumbrüche gehen verloren").
	 *  Converts context.body to whichever shape targetIsHtml actually needs, in EITHER direction.
	 */
	quoteOriginalMessage(context : JmapReplyContext, targetIsHtml : boolean = context.mimeType === 'html') : string
	{
		const formatList = (addresses : JmapEmailAddress[]) => addresses.map(formatJmapAddress).join(', ');
		// context.date is jmapUtcToUserTz()'s intermediate shape (already timezone-shifted, but
		// still a bare "Z"-suffixed ISO string, not human-readable) - formatDateTime() (Et2Date.ts)
		// reads a Date's *UTC* getters to apply the user's actual dateformat/timeformat
		// preference, which is exactly what that intermediate shape is meant to feed (same
		// convention the row grid's own date column relies on) - found live 2026-08-27, the raw
		// ISO string was showing up verbatim in the quoted attribution block.
		const attributionLines : [string, string][] = [
			['from', context.from.length ? formatList(context.from) : ''],
			['to', context.to.length ? formatList(context.to) : ''],
			['cc', context.cc.length ? formatList(context.cc) : ''],
			['date', context.date ? formatDateTime(new Date(context.date)) : ''],
		];

		if (targetIsHtml)
		{
			const lines = attributionLines
				.filter(([, value]) => value)
				.map(([label, value]) => `${MailJmap.escapeHtml(this.egw.lang(label))}: ${MailJmap.escapeHtml(value)}`)
				.join('<br>');
			// same escape+<br> conversion applyPresetBody() already uses for the same "plain
			// content going into an HTML editor" problem - a no-op when the original already IS html
			const quotedBody = context.mimeType === 'html' ? context.body :
				this.egw.htmlspecialchars(context.body).replace(/\r\n|\r|\n/g, '<br>\n');
			return `<fieldset class="originalMessage"><legend>${MailJmap.escapeHtml(this.egw.lang('original message'))}</legend>${lines}</fieldset>` +
				`<blockquote type="cite">${quotedBody}</blockquote><br>`;
		}

		const attribution = attributionLines
			.filter(([, value]) => value)
			.map(([label, value]) => `${this.egw.lang(label)}: ${value}`)
			.join('\r\n');
		// mirror image of the html branch above: the original's own HTML tags would otherwise show
		// up literally as text once dropped into a plain-text editor - a no-op when already plain
		const plainBody = context.mimeType === 'html' ? MailJmap.htmlToPlainText(context.body) : context.body;
		const quotedLines = plainBody.split('\n').map((line) => '> ' + line.replace(/\r$/, '')).join('\r\n');
		return attribution + '\r\n\r\n' + quotedLines;
	}

	/**
	 * Resolve the Sent mailbox id from an already-fetched Mailbox/get list - same "override by
	 * name, fall back to role='sent'" convention as Api\Mail\Jmap\Transport::
	 * resolveMailboxesAndIdentities() uses server-side (kept in sync with that method's own
	 * docblock).
	 *
	 * Found live (help forum/Ingo - acc_id shared with ralf, "sent mail does NOT end up in HIS
	 * Sent folder", worked for ralf on the SAME account config): a plain name-match is ambiguous
	 * whenever the user ALSO has some other, personal folder that happens to share the configured
	 * override's bare name (Ingo's own "privat/Sent", unrelated to the account's real top-level,
	 * role=sent "Sent" mailbox) - Array.find() silently picked whichever one the list happened to
	 * return first, filing the Sent-copy into a completely wrong, user-owned folder with no error
	 * anywhere (the write itself succeeds - it's just the wrong mailbox). A deliberately-configured
	 * override is virtually always a TOP-LEVEL special folder (same assumption admin_mail::
	 * jmapMailboxes() makes when it pre-selects this value from the role='sent' mailbox's own name
	 * at wizard time) - preferring a top-level match over a nested one resolves the ambiguity
	 * without disturbing the original (non-ambiguous, top-level) ticket/forum "Sent folder" fix
	 * this override exists for.
	 */
	private resolveSentFolderId(mailboxes : any[] | undefined, sentFolder? : string | null) : string | undefined
	{
		if (sentFolder)
		{
			const nameMatches = mailboxes?.filter((m : any) => m.name === sentFolder) ?? [];
			const topLevel = nameMatches.find((m : any) => !m.parentId);
			if (topLevel) return topLevel.id;
			if (nameMatches.length) return nameMatches[0].id;
		}
		return mailboxes?.find((m : any) => m.role === 'sent')?.id;
	}

	/**
	 * Shared setup for sendNewEmail()/saveDraft() - resolves the account's token, identity, and
	 * Drafts (+ optionally Sent) mailbox id. IMAP-shim accounts gained Email/create +
	 * EmailSubmission emulation (doc/ai/projects/mail-compose-jmap-migration.md's Step 2,
	 * Api\Mail\Jmap\Imap::emailSet()/emailSubmissionSet()) - no more unconditional
	 * JmapUnsupportedBackendError here for token.isLocal. uploadAttachment() also gained a
	 * matching shim endpoint (Api\Mail\Jmap\Imap::upload()) the same step, so a shim compose with
	 * a genuinely new locally-staged attachment is fully JMAP-native too now.
	 *
	 * @param profileID compose.ts's currentProfileID() - the "From" dropdown's raw
	 *  "acc_id:ident_id" value (mail_compose.inc.php's own convention), NOT a bare acc_id
	 */
	private async resolveComposeContext(profileID : string, needSent : boolean)
	{
		const token = await this.ensureToken(profileID);
		if (!token) throw this.unreachableError();
		const client = this.clients[profileID];

		// getIdentities() (not Identity/get over this backend's own wire connection - see that
		// method's own docblock for why) + matched against the "From" dropdown's own selected
		// ident_id - found live 2026-08-27: this used to just take identities.list?.[0] from the
		// direct-to-Stalwart call, silently ignoring whichever identity the user actually
		// selected (every send/draft always went out under Stalwart's own first auto-provisioned
		// identity, regardless of the "From" dropdown) - ident_id-matching only became possible
		// once identities came from EGroupware's own synthesis at all (Stalwart's own ids are
		// opaque and never matched ident_id either).
		const [accId, identId] = profileID.split(':', 2);
		// A pinned shared-mailbox identity (getPinnedSharedMailboxIdentities()) embeds its own
		// foreign accountId right in its ident_id - recovered here, BEFORE even fetching the
		// identity list, so the mailbox/identity batch below can still run in parallel with
		// getIdentities() instead of waiting on its result first. Every Drafts/Sent/Identity
		// lookup below, and sendNewEmail()/saveDraft()'s own Email/set + EmailSubmission.set, then
		// run against THIS (foreign) accountId instead of the profile's own token.accountId - see
		// doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 3.
		const targetAccountId = MailJmap.decodeSharedMailboxId(identId ?? '')?.accountId ?? token.accountId;
		let identities : any[], roleMailboxes : any, nameMailboxes : any, stalwartIdentities : any;
		[identities, [{roleMailboxes, nameMailboxes, stalwartIdentities}]] = await Promise.all([
			this.getIdentities(accId),
			client.requestMany((t) =>
			{
				// Fetch only the mailboxes actually needed (bounded regardless of the account's
				// total folder count), NOT every mailbox in the account - found live 2026-12-01,
				// ticket #128961 (Nordenham, jenlei01@nordenham.de): their account has 553 own
				// folders, almost all with no role at all - the previous unconditional
				// `Mailbox.get({accountId})` (no `ids` -> "return everything") made Stalwart reject
				// the whole call as "requestTooLarge" the moment an account has more mailboxes than
				// its own maxObjectsInGet. Same class of bug as mailboxId()'s own candidate-net fix
				// (249d6bff93), just a DIFFERENT, unbounded Get call that one never touched. RFC
				// 8621 S2.3's "hasAnyRole" filter condition returns only the handful of special-use
				// mailboxes (Inbox/Sent/Drafts/Trash/Junk/...) no matter how many plain folders also
				// exist (confirmed live: only 5 of jenlei01's 553 mailboxes have a role).
				const roleIds = t.Mailbox.query({accountId: targetAccountId, filter: {hasAnyRole: true}});
				// roleIds (and nameIds below) must stay properties of the returned object -
				// jmap-jam's requestMany() only sends invocations it finds there, so dropping
				// one leaves its own Mailbox/get's #ids back-reference dangling and Stalwart
				// rejects the whole request ("missing field resultOf") - same gotcha
				// getAllMailboxes()'s own `ids` property (a few hundred lines up) already has to
				// guard against, found live 2026-12-01 testing THIS fix against a real account.
				const queries : any = {
					roleIds,
					roleMailboxes: t.Mailbox.get({
						accountId: targetAccountId, ids: roleIds.$ref('/ids'),
						properties: ['id', 'name', 'parentId', 'role'],
					}),
					// needed only to resolve submissionIdentityId below, but cheap enough to always
					// fetch alongside mailboxes in the same round-trip rather than branching on needSent
					stalwartIdentities: t.Identity.get({accountId: targetAccountId}),
				};
				// token.sentFolder (acc_folder_sent) is the VIEWER's own primary-account config -
				// it only applies when sending as the viewer's own identity, never for a pinned
				// shared mailbox's foreign account (this phase's own "open items" flagged this as
				// unresolved; now settled: a foreign target just uses its plain role='sent'
				// mailbox below, same as any account with no override configured)
				if (token.sentFolder && targetAccountId === token.accountId)
				{
					// token.sentFolder is a plain folder NAME (acc_folder_sent override), which
					// "hasAnyRole" can't find - same bounded candidate-net + exact-match pattern
					// mailboxId() uses for a name lookup (see resolveSentFolderId()'s own docblock
					// for why a name match still needs disambiguating against every candidate, not
					// just the first one found)
					const nameIds = t.Mailbox.query({
						accountId: targetAccountId, filter: {name: token.sentFolder}, limit: 50,
					});
					queries.nameIds = nameIds;
					queries.nameMailboxes = t.Mailbox.get({
						accountId: targetAccountId, ids: nameIds.$ref('/ids'),
						properties: ['id', 'name', 'parentId', 'role'],
					});
				}
				return queries;
			}),
		]);
		const identity = identities.find((i) => i.id === identId) ?? identities[0];
		if (!identity)
		{
			throw new JmapUserError(this.egw.lang('No identity found for this account'));
		}
		const mailboxList = [...(roleMailboxes.list ?? []), ...(nameMailboxes?.list ?? [])];
		const draftsId = mailboxList.find((m : any) => m.role === 'drafts')?.id;
		// token.sentFolder is the account's own OPTIONAL override (acc_folder_sent, matched by
		// mailbox name - same convention Api\Mail\Jmap\Transport::resolveMailboxesAndIdentities()
		// uses server-side) - found live (help forum "sent mail going to Send folder instead of
		// the defined folder"): this always used role='sent' unconditionally before, silently
		// ignoring it. Falls back to role='sent' if not configured, or if the configured mailbox
		// no longer exists (renamed/deleted) - never hard-fails the send over a stale override.
		// Never applies to a foreign (pinned-mailbox) target - see the query-building comment above.
		const sentId = needSent ?
			this.resolveSentFolderId(mailboxList, targetAccountId === token.accountId ? token.sentFolder : undefined) :
			undefined;
		if (!draftsId || (needSent && !sentId))
		{
			throw new JmapUserError(this.egw.lang('Could not find Drafts/Sent folder'));
		}
		// EmailSubmission/set's identityId is validated by Stalwart itself against ITS OWN Identity
		// objects (opaque ids like 'b'/'c') - EGroupware's synthesized identity.id (a plain numeric
		// ident_id) is never one of those, so passing it straight through gets the whole submission
		// rejected with a terse "Identity not found." (found live 2026-08-31, no client-side string
		// match for it - it's Stalwart's own SetError description, surfaced via describeSetError()).
		// Match Stalwart's own identity by email instead, the only field guaranteed to line up
		// between the two unsynced systems - only needed for an actual send, not a draft-only save.
		let submissionIdentityId : string | undefined;
		if (needSent)
		{
			const submissionIdentity = stalwartIdentities.list?.find(
				(i : any) => i.email?.toLowerCase() === identity.email?.toLowerCase());
			if (!submissionIdentity)
			{
				throw new JmapUserError(this.egw.lang('No matching mail server identity found for %1', identity.email));
			}
			submissionIdentityId = submissionIdentity.id;
		}
		return {token, client, identity, submissionIdentityId, draftsId, sentId, targetAccountId};
	}

	/**
	 * Ticket #125092: update the `mail/LastSignatureIDUsed` preference's OWN entry for this one
	 * account after a successful send - sendNewEmail()'s only caller of this. That preference is
	 * an object keyed by acc_id (classic mail_compose.inc.php's own shape, `$sigPref[$profileID]`
	 * - see Compose::setDefaults()), never a single scalar: a user with several mail accounts has
	 * one independently-remembered "last used identity" per account, not one shared across all of
	 * them. Read-modify-write against whatever is already cached (egw.preference() already returns
	 * a shallow copy, see its own docblock) so every OTHER account's own entry survives untouched -
	 * only this call's own accId key is ever replaced.
	 *
	 * Also invalidates MailApp.getComposeToolbarData()'s own per-account cache (ticket #125092,
	 * Ingo/Birgit via ralf, follow-up found live: without this, the NEXT compose for this same
	 * account - same main-window lifetime - kept reusing the stale identity pre-selection that
	 * cache had baked in from BEFORE this send, until a full page reload started a fresh cache) -
	 * see that method's own docblock.
	 */
	private rememberLastUsedIdentity(accId : string, identId : string) : void
	{
		const current = this.egw.preference('LastSignatureIDUsed', 'mail') ?? {};
		const updated = {...current, [accId] : identId};
		this.egw.set_preference('mail', 'LastSignatureIDUsed', updated);
		this.app.invalidateComposeToolbarData(accId);
	}

	/**
	 * address widgets (Et2Email) store an autocomplete-selected entry as a full "Display Name
	 * <address@example.com>" string, not a bare address - found live 2026-08-27, Stalwart
	 * rejecting a submission with "No recipients found in email" because {email: "Name <addr>"}
	 * isn't a valid JMAP EmailAddress.email value.
	 */
	private parseAddress(raw : string) : {email : string, name? : string}
	{
		const match = raw.match(/^(.*)<([^<>]+)>\s*$/);
		if (!match) return {email : raw};
		const name = match[1].trim().replace(/^["']|["']$/g, '');
		return name ? {email : match[2].trim(), name} : {email : match[2].trim()};
	}

	private addressesToJmap(value? : string | string[])
	{
		// ticket #125201: filter(Boolean) must run BEFORE .map(trim) - a falsy (null/undefined)
		// entry (found live: a distribution-list member with no email address at all, resolved
		// server-side into a bare null - see ComposeMessageBuilder::resolveEmailAddressList())
		// crashed here with "Cannot read properties of null (reading 'trim')" when filter ran
		// only afterwards, surfacing to the user as a generic "Account not reachable".
		return value
			? (Array.isArray(value) ? value : value.split(',')).filter(Boolean).map((address) => address.trim()).filter(Boolean).map((address) => this.parseAddress(address))
			: undefined;
	}

	/**
	 * Matches an addressbook distribution-list placeholder address - Et2Email's own to/cc/bcc
	 * autocomplete stores a selected list as `"Name" <listId@lists.egroupware.org>` (mail/src/
	 * Compose.php's get_lists()), same shape resolveDistributionLists() below expands server-side.
	 * Mirrors ComposeMessageBuilder::resolveEmailAddressList()'s own PHP regex exactly (mail/src/
	 * ComposeMessageBuilder.php).
	 */
	static readonly DISTRIBUTION_LIST_RE = /^-?\d+$|<-?\d+@lists\.egroupware\.org>\s*$/;

	static splitAddresses(value? : string | string[]) : string[]
	{
		return value ? (Array.isArray(value) ? value : value.split(',')).map((address) => address.trim()).filter(Boolean) : [];
	}

	/**
	 * Expand any addressbook distribution-list placeholder address in to/cc/bcc into its real member
	 * email addresses, via Compose::ajax_resolveDistributionLists() (server-side, the JMAP-native
	 * send path's own equivalent of classic createMessage()'s resolveEmailAddressList() call, which
	 * never runs at all for a JMAP-native send). Found live 2026-09-14 (ralf, relaying a real user's
	 * report the morning after this feature's rollout): sending to a distribution list failed with
	 * "mail for lists.egroupware.org loops back to myself" - the placeholder address was submitted
	 * to the real MTA verbatim instead of being expanded. A no-op (no server round trip) unless a
	 * placeholder is actually present - the overwhelmingly common case is a plain address, already
	 * fully resolved client-side.
	 */
	private async resolveDistributionLists(email : JmapNewEmail) : Promise<JmapNewEmail>
	{
		const to = MailJmap.splitAddresses(email.to);
		const cc = MailJmap.splitAddresses(email.cc);
		const bcc = MailJmap.splitAddresses(email.bcc);
		if (![...to, ...cc, ...bcc].some((address) => MailJmap.DISTRIBUTION_LIST_RE.test(address)))
		{
			return email;
		}
		const resolved : {to : string[], cc : string[], bcc : string[]} = await this.egw.request(
			'mail.EGroupware\\Mail\\Compose.ajax_resolveDistributionLists', [{to, cc, bcc}]);
		if (!resolved)
		{
			// egw.request() never rejects on a server-side error (PHP exception, ACL failure, ...)
			// - it just pops its own "A request to the EGroupware server returned with an error"
			// message and resolves with undefined (Json.handleError(), api/js/jsapi/egw_json.ts).
			// Without this check, `resolved.to` below throws a generic TypeError that
			// sendNewEmail()'s catch can't tell apart from a real "account unreachable"
			// (describeJmapError() only recognises JMAP-shaped {type, description} errors) - a
			// failed distribution-list expansion silently became a completely misleading "Account
			// not reachable", with no hint the actual problem is list-specific (ticket #125201).
			throw new JmapUserError(this.egw.lang('Failed to resolve distribution list(s)'));
		}
		return {...email, to : resolved.to, cc : resolved.cc, bcc : resolved.bcc};
	}

	/** Shared Email property-set builder for a create (sendNewEmail()/saveDraft()) or update (saveDraft()) - everything except mailboxIds/keywords, which differ between the two. */
	private draftEmailProperties(identity : any, email : JmapNewEmail, inlineImages : JmapInlineImage[] = [],
		autocryptHeader? : string | null) : Record<string, any>
	{
		const isHtml = !!email.isHtml;
		const attachments = email.attachments ?? [];
		const to = this.addressesToJmap(email.to);
		const cc = this.addressesToJmap(email.cc);
		const bcc = this.addressesToJmap(email.bcc);
		const replyTo = this.addressesToJmap(email.replyTo);

		const bodyValues : Record<string, {value : string, charset : string}> = {
			body: {value: email.body ?? '', charset: 'utf-8'},
		};
		let bodyContainer : Record<string, any>;
		if (isHtml)
		{
			// classic createMessage() always sends a real multipart/alternative for an HTML
			// compose - setBody() with a converted plain-text version, THEN setHtmlBody(html,
			// null, false) ("false" = don't auto-generate one, a real one was already supplied -
			// mail_compose.inc.php:2750/2766). Found live 2026-08-31 (ralf): this was missing
			// entirely - every JMAP-native HTML send this whole session only ever sent a bare
			// text/html part, no plain-text alternative at all. Naive client-side conversion for
			// now (ralf: "sufficient for now, we can later look into a decent library") - NOT the
			// sophisticated server-side Api\Mail\Html::convertHTMLToText() engine classic uses for
			// this same purpose (also used for signature conversion) - that stays server-side,
			// out of scope here.
			bodyValues.bodyText = {value: MailJmap.htmlToPlainText(email.body ?? ''), charset: 'utf-8'};
			bodyContainer = {
				type: 'multipart/alternative',
				subParts: [
					{partId: 'bodyText', type: 'text/plain'},
					{partId: 'body', type: 'text/html'},
				],
			};
		}
		else
		{
			bodyContainer = {partId: 'body', type: 'text/plain'};
		}

		const inlineImageParts = inlineImages.map((a) => ({
			blobId: a.blobId, type: a.type, name: a.name, size: a.size, cid: a.cid, disposition: 'inline',
		}));
		// with inline images, body(+alternative)+images nest in their own multipart/related (RFC
		// 2387) first - this is what lets a mail client tell "this image belongs inline in the
		// body" apart from a real attachment purely from MIME structure, regardless of the
		// disposition header (some clients don't honour disposition alone). Regular attachments
		// (if any) then wrap THAT as one sibling of an outer multipart/mixed, never flattened
		// into the same list.
		if (inlineImageParts.length)
		{
			bodyContainer = {type: 'multipart/related', subParts: [bodyContainer, ...inlineImageParts]};
		}

		return {
			from: [{email : identity.email, name : identity.name}],
			...(to?.length ? {to} : {}),
			// addressesToJmap() returns [] (not undefined) for an empty array/string input - an
			// empty cc/bcc array is still a present JMAP property, so the shim emitted a blank
			// "Cc:"/"Bcc:" header for every message instead of omitting the header entirely
			// (found live 2026-08-31, once sending moved client-side).
			...(cc?.length ? {cc} : {}),
			...(bcc?.length ? {bcc} : {}),
			...(replyTo?.length ? {replyTo} : {}),
			subject: email.subject ?? '',
			...(email.inReplyTo?.length ? {inReplyTo: email.inReplyTo} : {}),
			...(email.references?.length ? {references: email.references} : {}),
			// RFC 8621 §4.1.3 header:HeaderName (raw form) - classic createMessage()'s own
			// unconditional addHeader('X-Priority', ...) and conditional (checkbox-gated)
			// addHeader('Disposition-Notification-To', $_identity['ident_email']) equivalents -
			// found missing here alongside replyTo above, see JmapNewEmail's own docblock.
			...(email.priority ? {'header:X-Priority': String(email.priority)} : {}),
			...(email.requestReadReceipt ? {'header:Disposition-Notification-To': identity.email} : {}),
			// classic getReplyData()'s Thread-Topic/Thread-Index/List-Id propagation, found missing
			// here alongside the above (2026-09-09) - see JmapNewEmail's own docblock.
			...(email.threadTopic ? {'header:Thread-Topic': email.threadTopic} : {}),
			...(email.threadIndex ? {'header:Thread-Index': email.threadIndex} : {}),
			...(email.listId ? {'header:List-Id': email.listId} : {}),
			// Autocrypt (https://docs.autocrypt.org/level1.html) - see buildAutocryptHeader()'s own
			// docblock for how this value is built; omitted entirely (not just empty) when there's
			// no key to advertise, matching every other conditional header above.
			...(autocryptHeader ? {'header:Autocrypt': autocryptHeader} : {}),
			bodyValues,
			// attachments/htmlBody/textBody are RFC 8621 §4.1.4 convenience VIEWS the server
			// derives from bodyStructure on read - not independently settable on create, so the
			// textBody shortcut only applies to the plain-text, no-attachment, no-inline-image
			// case now - HTML always needs the real bodyStructure (for its own multipart/
			// alternative), same as an attachment or inline image forcing it for either mode.
			...(isHtml || attachments.length || inlineImageParts.length
				? {
					bodyStructure: attachments.length
						? {
							type: 'multipart/mixed',
							subParts: [
								bodyContainer,
								...attachments.map((a) => ({
									...(a.vfsPath ? {vfsPath: a.vfsPath} : {blobId: a.blobId}),
									type: a.type, name: a.name, size: a.size, disposition: 'attachment',
								})),
							],
						}
						: bodyContainer,
				}
				: {textBody: [bodyContainer]}),
		};
	}

	/**
	 * HTML->plain-text conversion for draftEmailProperties()'s multipart/alternative, via the
	 * `html-to-text` npm package (ralf, 2026-08-31: "there is a npm package html-to-text which
	 * does exactly what we need, incl. configurable handling of links and inline images, we
	 * probably want to wire that in directly" - superseding an initial naive DOMParser-based
	 * version built the same day). Pure-JS (htmlparser2-based), no Node-only APIs, bundles fine
	 * for the browser same as this file's other npm deps. `wordwrap: 78` matches the conventional
	 * mail line-length (RFC 2822-ish, same ballpark classic Api\Mail\Html::convertHTMLToText()
	 * wraps to) - NOT that same sophisticated server-side engine (entity/charset edge cases,
	 * quoting conventions tuned for this codebase specifically), which stays server-side,
	 * untouched, only used for signature conversion. Also used by compose.ts's client-side
	 * mimeType (HTML/plain) toggle handler, converting the CURRENT body when the user switches
	 * modes mid-compose - not just this method's own original send-time purpose.
	 */
	static htmlToPlainText(html : string) : string
	{
		return htmlToText(html, {wordwrap: 78});
	}

	/**
	 * Upload a file as a JMAP blob, for use as an Email attachment (draftEmailProperties()
	 * expects the result shape directly) - doc/ai/projects/mail-compose-jmap-migration.md's Step
	 * 3. Thin wrapper over jmap-jam's own uploadBlob() (RFC 8620 §6.3, unchanged for the
	 * WebSocket transport - blob upload is always a plain HTTP POST, not a JMAP method call).
	 *
	 * @param profileID
	 * @param blob file contents
	 * @param name original filename
	 * @param type MIME type
	 * @throws JmapUserError on any failure - see unreachableError()'s docblock. IMAP-shim accounts
	 *  gained a matching blob-upload endpoint in Step 2 (Api\Mail\Jmap\Imap::upload()), so this no
	 *  longer throws JmapUnsupportedBackendError for token.isLocal the way it used to - the
	 *  jam-client's uploadBlob() call below already routes to the right place either way (straight
	 *  to Stalwart for a real-JMAP account, to Imap::upload() for the shim).
	 */
	async uploadAttachment(profileID : string, blob : Blob, name : string, type : string) : Promise<JmapAttachment>
	{
		try
		{
			const token = await this.ensureToken(profileID);
			if (!token) throw this.unreachableError();
			// jmap-jam's uploadBlob(accountId, body, fetchInit) spreads fetchInit's own keys
			// (incl. "headers") over its base fetch() options SHALLOWLY - passing a "headers"
			// override here would silently replace, not merge with, the Authorization/Accept
			// headers it already sets, breaking the upload. Relying on the Blob's own .type
			// instead (below) - fetch() derives the Content-Type header from it automatically
			// when the body is a Blob and no explicit header is given.
			const contentType = type || 'application/octet-stream';
			const body = blob.type === contentType ? blob : blob.slice(0, blob.size, contentType);
			const response = await this.clients[profileID].uploadBlob(token.accountId, body);
			return {blobId: response.blobId, name, type: contentType, size: response.size ?? blob.size};
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.uploadAttachment(): failed', e);
			// ralf, 2026-11-04: this specific, structured, well-known case (Stalwart's real
			// maxSizeUpload rejection, or Imap::upload()'s own matching CONTENT_LENGTH-mismatch
			// guard) deserves its own translated, actionable wording - not the server's raw,
			// always-English "detail" text describeJmapError() would otherwise surface verbatim.
			// compose.ts's own pre-upload size check (warnAttachmentSizeLimit()/uploadStart())
			// should normally pre-empt this entirely; this is the safety net for whatever it
			// doesn't catch (eg. the admin's configured limits not matching the real server ones).
			if (isTooLargeProblem(e))
			{
				throw new JmapUserError(this.egw.lang(
					'%1 is too large for the mail server to accept as a real attachment - switch it to a download link instead',
					name));
			}
			throw new JmapUserError(describeJmapError(e) ?? this.egw.lang('Failed to upload attachment %1', name));
		}
	}

	/**
	 * Download a carry-forward attachment's blob (compose.ts's carryForwardAttachments() - a bare
	 * JMAP blobId reference, no classic message-part uid/partID/folder or locally-staged tmp_name
	 * addressing at all) and return an object URL for it. Neither of compose.ts's
	 * displayUploadedFile() existing branches apply to this shape - one expects a real tmp_name to
	 * fetch via the classic getAttachment() menuaction, the other (app.displayAttachment())
	 * expects a classic mail_id + partID to fetch via mail_ui.getAttachment - this is the
	 * JMAP-native equivalent (same jmap-jam downloadBlob() the inline-cid-image resolution already
	 * uses). Caller decides how to display it (compose.ts opens it in a sized egw.openPopup(), same
	 * convention as the classic branches) - never revoked, matches the popup's own lifetime.
	 *
	 * For anything other than a PDF, applies the exact same withKnownFilename() treatment
	 * getAttachmentViewUrl() already uses for a RECEIVED message's own attachments - found live via
	 * ticket #125092 (2026-09-24, ik@egroupware.org): clicking a freshly-uploaded file while still
	 * composing used to show the blob: URL's own opaque UUID as filename, a visibly different/worse
	 * experience than clicking the same attachment in an already-sent message - this method had
	 * never been given the tracker #124541 fix at all, only getAttachmentViewUrl() had.
	 *
	 * PDF skips all of that (ticket #125641): no client-side fetch/blob at all, just the same real,
	 * session-authenticated mail/jmap.php?download=1 URL fetchSmimeBlob() already builds for its own
	 * 'smime:' case - the browser's own native PDF viewer renders it directly, with a real filename
	 * (this route's own inline Content-Disposition header), fillable forms and working print, none
	 * of which the pdf.js-rendered-to-<img> wrapper this used to build here could ever provide.
	 */
	async downloadBlobUrl(profileID : string, blobId : string, name : string, type : string) : Promise<string>
	{
		const token = await this.ensureToken(profileID);
		if (!token) throw this.unreachableError();
		if ((type || '').toLowerCase() === 'application/pdf')
		{
			return this.egw.webserverUrl + '/mail/jmap.php?' + new URLSearchParams({
				download: '1',
				accountId: profileID,
				jmapAccountId: token.accountId,
				blobId,
				type,
				name: name || 'attachment',
			}).toString();
		}
		const response = await this.clients[profileID].downloadBlob({
			accountId: token.accountId,
			blobId,
			mimeType: type || 'application/octet-stream',
			fileName: name,
		});
		const namedBlob = MailJmap.withKnownFilename(await response.blob(), type, name);
		return URL.createObjectURL(namedBlob);
	}

	/**
	 * A carry-forward or freshly-uploaded attachment's blobId only ever exists on the ACCOUNT it
	 * was uploaded to/read from (sourceProfileID) - meaningless, or outright invalid, referenced in
	 * an Email/set create under a DIFFERENT account (ralf, 2026-08-31: "the user is free to change
	 * the Identity after uploading attachments, in which case they might be on the wrong server, we
	 * need to fix this before we can send the mail"). compose.ts's uploadAttachmentsViaJmap() calls
	 * this whenever an attachment's own jmapProfileID no longer matches the compose's current
	 * target account - downloads the original bytes (same primitive downloadBlobUrl() uses, minus
	 * the object-URL wrapping) and re-uploads them fresh to the target account, producing a new
	 * blobId valid there.
	 */
	async reuploadAttachmentForAccount(sourceProfileID : string, blobId : string, name : string, type : string,
		targetProfileID : string) : Promise<JmapAttachment>
	{
		const token = await this.ensureToken(sourceProfileID);
		if (!token) throw this.unreachableError();
		const response = await this.clients[sourceProfileID].downloadBlob({
			accountId: token.accountId,
			blobId,
			mimeType: type || 'application/octet-stream',
			fileName: name,
		});
		const blob = await response.blob();
		return this.uploadAttachment(targetProfileID, blob, name, type);
	}

	/**
	 * Public isLocal check for compose.ts's own cross-account attachment resolution - a VFS-path
	 * attachment (uploadVfsAttachment() below) only ever needs a real upload when the target
	 * account is real-JMAP; the shim reads the path directly server-side instead, so
	 * compose.ts's uploadAttachmentsViaJmap() needs to know which case it's in without reaching
	 * into this class's own private ensureToken()/JmapToken shape.
	 */
	async isLocalAccount(profileID : string) : Promise<boolean>
	{
		const token = await this.ensureToken(profileID);
		return !!token?.isLocal;
	}

	/**
	 * Upload a VFS-path attachment (compose.ts's vfsUpload(), 2026-08-31 follow-up) to a target
	 * account's JMAP blob store - only ever called when the target is real-JMAP (isLocalAccount()
	 * false); the shim reads the VFS path directly server-side at message-build time instead
	 * (Api\Mail\Jmap\Imap::buildMailerFromEmailProperties()), no round-trip via the client at all
	 * (ralf: "leave the attachment on the EGroupware server and add it later we construct the
	 * mail, no round-trip via the client"). Same WebDAV URL construction egw_links.ts's own
	 * link()-based VFS download fallback uses (egw.link('/webdav.php') + path, ralf) - each path
	 * SEGMENT individually percent-encoded (encoding the whole path would also escape the '/'
	 * separators) since neither `link()` nor that existing fallback encode it themselves.
	 */
	async uploadVfsAttachment(vfsPath : string, name : string, type : string, targetProfileID : string) : Promise<JmapAttachment>
	{
		const url = this.egw.link('/webdav.php') + vfsPath.split('/').map(encodeURIComponent).join('/');
		const response = await fetch(url, {credentials: 'same-origin'});
		if (!response.ok)
		{
			throw new JmapUserError(this.egw.lang('Failed to read attachment %1', name));
		}
		const blob = await response.blob();
		return this.uploadAttachment(targetProfileID, blob, name, type || blob.type || 'application/octet-stream');
	}

	/**
	 * Inline images left as a `src="..."` reference of some kind - never as a real MIME
	 * `cid:`-referenced attachment - are meaningless once actually SENT to a recipient, or stored
	 * server-side in a draft's own bodyValues (found live 2026-08-31, ralf: "sending has to
	 * re-wire and reference as attachments" - the display-side fix alone wasn't the whole story).
	 * Re-uploads each one as a real JMAP blob (same client.uploadBlob() primitive
	 * uploadAttachment() wraps, but working directly off the already-resolved token/client here
	 * rather than re-resolving them from a profileID) under a fresh Content-ID, and rewrites the
	 * body's `src="..."` back to `src="cid:..."` - draftEmailProperties() then nests these in a
	 * proper multipart/related alongside the body, same MIME shape classic
	 * Mail::processURL2InlineImages() produces for its own equivalent problem (there, resolving
	 * normal http(s) image URLs pasted/left in the body).
	 *
	 * Two distinct source shapes, one per real insertion path a user can hit during compose:
	 * - `blob:` - resolveInlineCidImages() (fetchForReply()'s quoted body) already turned a
	 *   reply/forward's own pre-existing `cid:` images into these for display. Only ever resolves
	 *   a URL this same instance's inlineImageBlobs map actually has the Blob for (see that
	 *   field's own docblock for why - CSP blocks fetch()-ing a blob: URL back) - a blob: URL from
	 *   anywhere else (there shouldn't be one) is left untouched rather than dropped/attempted.
	 * - `data:image/...` - a freshly pasted/dropped/"inserted from VFS" image (ticket #125961:
	 *   Mail\Compose::ajax_uploadInlineImage()/ajax_resizeVfsImageForCompose() answer with a
	 *   data: URI directly, Et2HtmlArea's imagesUploadHandler/pickedFileUrlResolver insert it as-
	 *   is - no VFS/webdav.php round-trip happens at all any more) - decoded directly into a
	 *   Blob, no network fetch needed.
	 *
	 * A `.../webdav.php/...` src is deliberately NOT handled here (removed, ticket #125961) - it
	 * only ever works for whoever has this exact account's own session, which is exactly why an
	 * auto-embedded one used to break the moment the message was forwarded. Compose no longer
	 * produces one, so one reaching this far is leftover/foreign content, left as a plain,
	 * unconverted src - same as any other external image reference (subject to mail's own "block
	 * external images" display-time privacy guard, not auto-fetched here).
	 *
	 * Both remaining shapes are cached by their own url string in the SAME inlineImageUploads map -
	 * deliberately NOT re-uploaded/re-fetched on every later send/autosave of this same compose
	 * session (the live body keeps referencing the same original src unchanged; only a COPY built
	 * for the outgoing payload gets rewritten to cid: here).
	 *
	 * @param accountId the account to upload each resolved image's blob INTO - always
	 *  token.accountId for a normal (own-identity) compose, but the pinned mailbox's own foreign
	 *  accountId when sending/saving as that identity instead (resolveComposeContext()'s own
	 *  targetAccountId - see doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 3), since
	 *  the resulting Email/set create targets that same foreign account and a blobId uploaded
	 *  under the wrong one would be rejected
	 * @param forceReupload bypass the inlineImageUploads cache and upload fresh blobs instead -
	 *  createDraftEmail()'s self-heal retry for isBlobNotFoundProblem() (see its own docblock):
	 *  the cache can otherwise hand back a blobId Stalwart has already garbage-collected
	 */
	private async resolveOutgoingInlineImages(client : JamClient, accountId : string, html : string,
		isHtml : boolean, forceReupload = false) : Promise<{body : string, inlineImages : JmapInlineImage[]}>
	{
		// a plain-text body is never HTML, however much a `src="...data:image..."`-shaped
		// substring it happens to literally contain looks like one (eg. copy-pasted HTML source,
		// or an attacker deliberately including that exact text in a plain-text message they know
		// will get quoted verbatim into a plain-text reply, '>' prefixed but otherwise untouched,
		// see quoteOriginalMessage()'s plain-plain branch) - this function has no business running
		// on it at all, same as classic ComposeMessageBuilder::createMessage()'s switch($mimeType)
		// only ever calling Mail::processURL2InlineImages() from its 'html' case.
		if (!isHtml)
		{
			return {body: html, inlineImages: []};
		}
		const srcRegex = /\bsrc\s*=\s*(["'])(blob:[^"']+|data:image\/[^"']+)\1/gi;

		const urls = new Set<string>();
		for (const match of html.matchAll(srcRegex))
		{
			urls.add(match[2]);
		}
		if (!urls.size)
		{
			return {body: html, inlineImages: []};
		}
		const extensionByType : Record<string, string> = {
			'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif',
			'image/webp': '.webp', 'image/bmp': '.bmp', 'image/svg+xml': '.svg',
		};
		const cidByUrl = new Map<string, string>();
		const inlineImages : JmapInlineImage[] = [];
		let index = 0;
		await Promise.all(Array.from(urls).map(async(url) =>
		{
			const cached = !forceReupload && this.inlineImageUploads.get(url);
			if (cached)
			{
				cidByUrl.set(url, cached.cid);
				inlineImages.push(cached);
				return;
			}
			try
			{
				let blob : Blob;
				if (url.startsWith('blob:'))
				{
					blob = this.inlineImageBlobs.get(url);
					if (!blob) return;
				}
				else
				{
					const response = await fetch(url);
					blob = await response.blob();
				}
				const type = blob.type || 'application/octet-stream';
				const name = `inline-image-${++index}${extensionByType[type] ?? ''}`;
				const response = await client.uploadBlob(accountId, blob);
				const cid = `${crypto.randomUUID()}@${window.location.hostname}`;
				const inlineImage : JmapInlineImage = {blobId: response.blobId, type, name, size: response.size ?? blob.size, cid};
				this.inlineImageUploads.set(url, inlineImage);
				cidByUrl.set(url, cid);
				inlineImages.push(inlineImage);
			}
			catch (e)
			{
				console.error('MailJmap.resolveOutgoingInlineImages(): failed for', url, e);
			}
		}));
		if (!cidByUrl.size)
		{
			return {body: html, inlineImages: []};
		}
		const body = html.replace(srcRegex, (full, quote, url) =>
		{
			const cid = cidByUrl.get(url);
			return cid ? `src=${quote}cid:${cid}${quote}` : full;
		});
		return {body, inlineImages};
	}

	/**
	 * Build this account's own outgoing `Autocrypt:` header value - Autocrypt Level 1 (https://
	 * docs.autocrypt.org/level1.html) Phase 5 item 3, doc/ai/projects/
	 * mail-pgp-signature-verification.md - `addr=<email>; keydata=<base64>` (`keydata=` MUST be the
	 * LAST parameter per spec, hence the fixed order here). Sent unconditionally on every real send
	 * (sendNewEmail() only, NOT saveDraft()'s autosave-only path - a still-unsent draft never
	 * reaches SMTP, so there's nothing "outgoing" about it yet, and re-doing an addressbook lookup +
	 * openpgp.js key-minimization on every autosave tick would be wasted work) whenever the sending
	 * identity has a PGP key stored under its own address - reuses the exact same addressbook
	 * lookup (`ajax_get_pgp_keys`) and minimization (armoredKeyToAutocryptKeydata()) already built
	 * for reading Autocrypt-shaped keydata.
	 *
	 * `prefer-encrypt=mutual` (Phase 5 item 6, "mutual" auto-encrypt preference) is included, right
	 * after `addr=` and before `keydata=` (spec only requires `keydata=` be LAST, order of any other
	 * attributes is otherwise free), whenever the `pgp_autocrypt_mutual` mail preference is on AND
	 * this identity actually has a usable key to advertise it with - turning the preference on with
	 * no key stored yet must not advertise a `prefer-encrypt` for a key that doesn't exist.
	 *
	 * @return null (header omitted entirely, not sent empty) when this identity has no PGP key
	 *  stored in the addressbook yet, or that key has no Autocrypt-compatible encryption subkey
	 *  (armoredKeyToAutocryptKeydata()'s own null case)
	 */
	private async buildAutocryptHeader(identity : any) : Promise<string | null>
	{
		const email = (identity?.email || '').toLowerCase();
		if (!email) return null;

		let armoredKey : string | undefined;
		try
		{
			const result : any = await this.egw.request('addressbook.addressbook_bo.ajax_get_pgp_keys', [[email]]);
			armoredKey = result?.[email];
		}
		catch (e)
		{
			console.error('MailJmap.buildAutocryptHeader(): addressbook PGP key lookup failed', e);
			return null;
		}
		if (!armoredKey) return null;

		try
		{
			const keydata = await MailJmap.armoredKeyToAutocryptKeydata(armoredKey);
			if (!keydata) return null;
			const preferEncrypt = isPreferenceOn(this.egw.preference('pgp_autocrypt_mutual', 'mail')) ?
				'prefer-encrypt=mutual; ' : '';
			return `addr=${email}; ${preferEncrypt}keydata=${keydata}`;
		}
		catch (e)
		{
			console.error('MailJmap.buildAutocryptHeader(): key minimization failed', e);
			return null;
		}
	}

	/**
	 * Phase 5 item 6's recipient-side half of the "mutual" auto-encrypt preference - true only when
	 * EVERY given address has `prefer-encrypt=mutual` stored (via a PREVIOUSLY learned Autocrypt
	 * header or an explicit key upload, addressbook_bo::set_autocrypt_attributes()), never when the
	 * list is empty (a brand-new compose with no recipients yet has nothing to auto-decide from).
	 * Address-keyed like `ajax_get_pgp_keys()` and every other addressbook lookup in this file -
	 * lowercased, deduplicated before the request so a repeated address doesn't cost twice.
	 *
	 * Only checks the RECIPIENTS' side - buildAutocryptHeader() above (our own account's side,
	 * called separately at actual send time) is what decides whether OUR OWN outgoing header would
	 * also carry `prefer-encrypt=mutual`; a caller wanting the full "both sides prefer mutual"
	 * picture (Phase 5 item 6's own compose-time auto-enable decision) checks the
	 * `pgp_autocrypt_mutual` preference itself (the same one buildAutocryptHeader() reads) alongside
	 * this method's result, rather than this method re-deriving it a second time.
	 *
	 * @param addresses email addresses to check
	 * @return false if `addresses` is empty, on any lookup failure (fail closed - never auto-enable
	 *  encryption we're not sure about), or if even one address lacks the attribute
	 */
	async allRecipientsPreferMutualEncryption(addresses : string[]) : Promise<boolean>
	{
		const unique = [...new Set(addresses.map(a => a.toLowerCase()).filter(a => a))];
		if (!unique.length) return false;

		try
		{
			const result : Record<string, string> = await this.egw.request(
				'addressbook.addressbook_bo.ajax_get_autocrypt_prefer_encrypt', [unique]);
			return unique.every(address => result?.[address] === 'mutual');
		}
		catch (e)
		{
			console.error('MailJmap.allRecipientsPreferMutualEncryption(): addressbook lookup failed', e);
			return false;
		}
	}

	/**
	 * Copy every blobId-based attachment (JmapAttachment.blobId - never .vfsPath, which EGroupware's
	 * own server-side shim resolves independently of accountId) into the foreign accountId a
	 * pinned shared-mailbox identity targets (RFC 8620 §5.6 Blob/copy), doc/ai/projects/
	 * mail-pin-shared-mailbox-toplevel.md's Phase 3. A blob uploaded during compose
	 * (uploadAttachment()) always belongs to the profile's own PRIMARY account - but a pinned
	 * identity's send/save now creates the Email under its own FOREIGN account instead
	 * (resolveComposeContext()'s targetAccountId), and Stalwart rejects a create referencing a
	 * blobId that doesn't belong to that account. Inline images sidestep this already
	 * (resolveOutgoingInlineImages() uploads directly under the target account, see its own
	 * @param accountId) - only already-uploaded, real attachments need remapping here.
	 *
	 * No-op (returns `attachments` unchanged) when there's nothing with a blobId to copy - the
	 * common case, and every ordinary (non-pinned-identity) send/save.
	 *
	 * @throws JmapUserError if Stalwart couldn't copy one or more of them - never silently sends
	 *  with a dangling/wrong blobId reference instead
	 */
	private async copyAttachmentsToAccount(client : JamClient, fromAccountId : string, accountId : string,
		attachments : JmapAttachment[]) : Promise<JmapAttachment[]>
	{
		const blobIds = [...new Set(attachments.map((a) => a.blobId).filter((id) : id is string => !!id))];
		if (!blobIds.length) return attachments;
		const [{copy}] = await client.requestMany((t) => ({
			copy: t.Blob.copy({fromAccountId, accountId, blobIds}),
		}));
		if (copy.notCopied && Object.keys(copy.notCopied).length)
		{
			throw new JmapUserError(this.egw.lang('Could not attach one or more files when sending from this account'));
		}
		return attachments.map((a) => a.blobId ? {...a, blobId: copy.copied?.[a.blobId] ?? a.blobId} : a);
	}

	/**
	 * Create a new $draft-keyword Email in the Drafts mailbox - shared by sendNewEmail() and
	 * saveDraft()'s first-save case.
	 *
	 * @param bodyOverride S/MIME follow-up (2026-09-01) - when given (sendNewEmail() only, via
	 *  smimeEncryptBody()), replaces draftEmailProperties()'s own bodyValues/textBody/bodyStructure
	 *  entirely with a SINGLE opaque blobId-referenced part (the already-signed/encrypted body
	 *  entity) - from/to/cc/bcc/subject/inReplyTo/references stay exactly as draftEmailProperties()
	 *  would otherwise build them, only the body's own MIME shape changes.
	 * @param autocryptHeader buildAutocryptHeader()'s own result - sendNewEmail() only, see that
	 *  method's own docblock for why saveDraft()'s autosave path never passes one
	 * @param accountId the account to create the Email under, AND to upload any inline image into
	 *  (resolveOutgoingInlineImages()) - always the caller's own token.accountId for a normal
	 *  (own-identity) compose, but the pinned mailbox's own foreign accountId when sending/saving
	 *  as that identity instead (resolveComposeContext()'s own targetAccountId - see
	 *  doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 3). `email.attachments` must
	 *  already be remapped to blobIds valid under THIS account by the caller (copyAttachmentsToAccount())
	 *  before this is called - a blobId uploaded under a different account would be rejected outright.
	 */
	private async createDraftEmail(client : JamClient, accountId : string, identity : any, draftsId : string, email : JmapNewEmail,
		bodyOverride? : {type : string, blobId : string} | {type : string, subParts : {type : string, blobId : string}[]},
		autocryptHeader? : string | null) :
		Promise<string>
	{
		const buildAndCreate = async(forceReupload : boolean) =>
		{
			const {body, inlineImages} = bodyOverride ?
				{body: email.body ?? '', inlineImages: [] as JmapInlineImage[]} :
				await this.resolveOutgoingInlineImages(client, accountId, email.body ?? '', !!email.isHtml, forceReupload);
			const properties : any = this.draftEmailProperties(identity, {...email, body}, inlineImages, autocryptHeader);
			if (bodyOverride)
			{
				delete properties.bodyValues;
				delete properties.textBody;
				delete properties.htmlBody;
				// bodyOverride is already the exact bodyStructure shape - a flat {type,blobId} single
				// opaque part for S/MIME, or a {type,subParts} multipart/encrypted tree for PGP
				// (pgpEncryptBody()) - no reconstruction needed
				properties.bodyStructure = bodyOverride;
			}
			return client.requestMany((t) => ({
				emailSet: t.Email.set({
					accountId,
					create: {
						s1: {
							mailboxIds: {[draftsId]: true},
							// classic mail_compose always saved drafts as '\Seen \Draft' (never left
							// unread) - match that here too, for both real-JMAP and shim backends
							keywords: {'$draft': true, '$seen': true},
							...properties,
						},
					},
				}),
			}));
		};

		let [{emailSet}] = await buildAndCreate(false);

		// Self-heal for isBlobNotFoundProblem() (see its own docblock) - resolveOutgoingInlineImages()'s
		// cache handed back an inline-image blobId Stalwart has since garbage-collected. Only
		// worth retrying when this create could actually have hit that cache at all - bodyOverride's
		// S/MIME/PGP path never calls resolveOutgoingInlineImages(), so a failure there is something
		// else. Same "detect specific error, self-heal, retry once" shape as sendNewEmail()'s own
		// overQuota handling just below.
		if (!bodyOverride && !emailSet.created?.s1 && isBlobNotFoundProblem(emailSet.notCreated?.s1))
		{
			[{emailSet}] = await buildAndCreate(true);
		}
		if (!emailSet.created?.s1)
		{
			throw new JmapUserError(describeSetError(emailSet.notCreated) ?? this.egw.lang('Failed to create message'));
		}
		return emailSet.created.s1.id;
	}

	/**
	 * Create a Drafts-mailbox Email directly from a whole already-built raw message blob, via
	 * Email/import (RFC 8621 §4.8) - sendNewEmail()'s TYPE_SIGN path only (see smimeEncryptBody()'s
	 * own docblock for why a genuine multipart/signed body needs this instead of
	 * createDraftEmail()'s {type, blobId} bodyStructure swap: its signature covers the exact
	 * byte-for-byte MIME framing of the content part, which Email/set create's structured
	 * properties have no way to reproduce faithfully - Email/import stores the given raw bytes
	 * verbatim instead of reconstructing anything from properties).
	 */
	private async importWholeMessageDraft(client : JamClient, accountId : string, draftsId : string, blobId : string) : Promise<string>
	{
		const [{emailImport}] = await client.requestMany((t) => ({
			emailImport: t.Email.import({
				accountId,
				emails: {
					s1: {
						blobId,
						mailboxIds: {[draftsId]: true},
						// classic mail_compose always saved drafts as '\Seen \Draft' (never left
						// unread) - match createDraftEmail()'s own convention exactly
						keywords: {'$draft': true, '$seen': true},
					},
				},
			}),
		}));
		if (!emailImport.created?.s1)
		{
			throw new JmapUserError(describeSetError(emailImport.notCreated) ?? this.egw.lang('Failed to create message'));
		}
		return emailImport.created.s1.id;
	}

	async deleteMessages(references : JmapMessageReference[], mode : 'trash' | 'destroy') : Promise<void>
	{
		if (!references.length)
		{
			return;
		}
		if (mode === 'trash')
		{
			await Promise.all(Object.values(this.groupReferences(references)).map(async(group) =>
			{
				const profileID = group[0].profileID;
				const token = await this.ensureToken(profileID);
				if (!token)
				{
					throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
				}
				if (!token.trashFolder)
				{
					throw new JmapUserError(this.egw.lang('No valid %1 folder configured!', this.egw.lang('trash')));
				}
				// Deleting something already IN Trash should destroy it directly, not move it
				// into itself (a pointless copy+expunge round trip against the very folder it's
				// already in) - same rule the classic path already enforces
				// (Api\Mail::deleteMessages()/jmapDeleteMessages()'s own "already in trash, force
				// remove_immediately" check) - found missing here live 2026-08-27 (ralf, testing
				// while viewing Trash itself: "no need to copy/move them to Trash, just expunge
				// would be enough" - confirmed via Dovecot push notifications showing a real
				// MessageAppend into Trash per message followed by a MessageExpunge, for messages
				// that were already sitting in Trash).
				const trashMailboxId = await this.mailboxId(this.clients[profileID], token.accountId, profileID, token.trashFolder);
				if (group[0].mailboxId === trashMailboxId)
				{
					return this.destroyIds(profileID, group[0].mailboxId, group.map(ref => ref.emailId));
				}
				return this.moveMessages(group, profileID, token.trashFolder);
			}));
			return;
		}
		await Promise.all(Object.values(this.groupReferences(references)).map(group =>
			this.destroyIds(group[0].profileID, group[0].mailboxId, group.map(ref => ref.emailId))));
	}

	private withKeyword(filter : EmailFilter, keyword : string, set : boolean) : EmailFilter
	{
		return {operator: 'AND', conditions: [filter, set ? {hasKeyword: keyword} : {notKeyword: keyword}]};
	}

	private async queryAllIds(client : JamClient, accountId : string, filter : EmailFilter) : Promise<string[]>
	{
		try
		{
			const ids : string[] = [];
			let total = 0;
			do
			{
				const [{page}] = await client.requestMany((t) => ({
					page: t.Email.query({
						accountId,
						filter,
						position: ids.length,
						limit: MailJmap.QUERY_PAGE_SIZE,
						calculateTotal: true,
					}),
				}));
				ids.push(...(page.ids || []));
				total = page.total ?? ids.length;
				if (!page.ids?.length)
				{
					break;
				}
			}
			while (ids.length < total);
			return ids;
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.queryAllIds(): failed', e);
			throw new JmapUserError(describeJmapError(e) ?? this.egw.lang('Unable to connect to the mail server'));
		}
	}

	private async updateIds(profileID : string, mailboxId : string, ids : string[],
		patch : Record<string, any>) : Promise<void>
	{
		for (let start = 0; start < ids.length; start += MailJmap.QUERY_PAGE_SIZE)
		{
			const update : Record<string, Record<string, any>> = {};
			ids.slice(start, start + MailJmap.QUERY_PAGE_SIZE).forEach(id => update[id] = {...patch});
			await this.updateKeywords(profileID, mailboxId, update);
		}
	}

	/**
	 * Permanently destroy a (possibly large) set of ids, in QUERY_PAGE_SIZE-sized Email/set calls.
	 *
	 * `mailboxId` may carry the shared-account row-id encoding - see updateKeywords()'s own
	 * docblock for the identical decodeSharedMailboxId() reasoning, applied here the same way.
	 */
	private async destroyIds(profileID : string, mailboxId : string, ids : string[]) : Promise<void>
	{
		const token = await this.ensureToken(profileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		const decoded = MailJmap.decodeSharedMailboxId(mailboxId);
		let countersApplied = false;
		try
		{
			for (let start = 0; start < ids.length; start += MailJmap.QUERY_PAGE_SIZE)
			{
				const args : any = {
					accountId: decoded?.accountId ?? token.accountId,
					destroy: ids.slice(start, start + MailJmap.QUERY_PAGE_SIZE),
				};
				if (token.isLocal)
				{
					args.mailboxId = decoded?.mailboxId ?? mailboxId;
				}
				// see updateKeywords()
				const counters = this.counterBatch(profileID, args.accountId);
				countersApplied = false;
				const [{result, ...counterResults}] = await this.clients[profileID].requestMany((t) => ({
					result: t.Email.set(args) as any,
					...counters?.calls(t),
				}), counters?.options);
				countersApplied = !!counters?.apply(counterResults);
				if (result?.notDestroyed && Object.keys(result.notDestroyed).length)
				{
					const fallback = describeSetError(result.notDestroyed) ?? this.egw.lang('Failed to delete one or more messages');
					throw new JmapUserError(decoded
						? describeSharedAccountError(this.egw, fallback, ...Object.values(result.notDestroyed))
						: fallback);
				}
			}
		}
		catch (e)
		{
			if (e instanceof JmapUserError) throw e;
			console.error('MailJmap.destroyIds(): failed', e);
			const message = describeJmapError(e);
			throw new JmapUserError(decoded
				? describeSharedAccountError(this.egw, message, e)
				: (message ?? this.egw.lang('Unable to connect to the mail server')));
		}
		finally
		{
			// see updateKeywords()
			if (!countersApplied)
			{
				this.requestCounterSync(profileID);
			}
		}
	}

	/**
	 * Move every message matching the current NextMatch filter(s) to another mailbox - same
	 * underlying Email/set mailboxIds patch as moveMessages() for a same-account move, just driven
	 * by a re-run filter query (queryAllIds()) instead of an explicit selection, mirroring
	 * toggleForAll()'s "act on everything matching the filter" shape; a genuinely cross-account
	 * move (either the source folder being browsed, or the target, resolves to a shared account)
	 * uses Email/copy + destroy instead, same split as moveMessages().
	 */
	async moveAllMatching(query : JmapGetRowsQuery, targetProfileID : string, targetFolderPath : string) : Promise<void>
	{
		const [profileID, folder] = (query.selectedFolder || '').split('::', 2);
		if (profileID !== targetProfileID)
		{
			throw new JmapUnsupportedOperationError('MailJmap.moveAllMatching(): cross-account move not supported');
		}
		const token = await this.ensureToken(profileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		const client = this.clients[profileID];
		const sourceOwner = await this.resolveMailboxOwner(token, profileID, folder);
		const targetOwner = await this.resolveMailboxOwner(token, targetProfileID, targetFolderPath);
		const mailboxId = await this.mailboxId(client, sourceOwner.accountId, sourceOwner.cacheProfileID, sourceOwner.folder);
		const targetMailboxId = await this.mailboxId(client, targetOwner.accountId, targetOwner.cacheProfileID, targetOwner.folder);
		const ids = await this.queryAllIds(client, sourceOwner.accountId, this.buildFilter(query, mailboxId));
		const encodedMailboxId = MailJmap.encodeSharedMailboxId(sourceOwner.accountId, token.accountId, mailboxId);
		await this.moveOrCopyIds(profileID, sourceOwner.accountId, encodedMailboxId, ids,
			targetOwner.accountId, targetMailboxId, {mailboxIds: {[targetMailboxId]: true}}, client, true);
	}

	/**
	 * Copy every message matching the current NextMatch filter(s) to another mailbox - see
	 * copyMessages() for the PatchObject (same account) vs. Email/copy (cross-account) split,
	 * applied here the same way as moveAllMatching().
	 */
	async copyAllMatching(query : JmapGetRowsQuery, targetProfileID : string, targetFolderPath : string) : Promise<void>
	{
		const [profileID, folder] = (query.selectedFolder || '').split('::', 2);
		if (profileID !== targetProfileID)
		{
			throw new JmapUnsupportedOperationError('MailJmap.copyAllMatching(): cross-account copy not supported');
		}
		const token = await this.ensureToken(profileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		const client = this.clients[profileID];
		const sourceOwner = await this.resolveMailboxOwner(token, profileID, folder);
		const targetOwner = await this.resolveMailboxOwner(token, targetProfileID, targetFolderPath);
		const mailboxId = await this.mailboxId(client, sourceOwner.accountId, sourceOwner.cacheProfileID, sourceOwner.folder);
		const targetMailboxId = await this.mailboxId(client, targetOwner.accountId, targetOwner.cacheProfileID, targetOwner.folder);
		const ids = await this.queryAllIds(client, sourceOwner.accountId, this.buildFilter(query, mailboxId));
		const encodedMailboxId = MailJmap.encodeSharedMailboxId(sourceOwner.accountId, token.accountId, mailboxId);
		await this.moveOrCopyIds(profileID, sourceOwner.accountId, encodedMailboxId, ids,
			targetOwner.accountId, targetMailboxId, {[`mailboxIds/${targetMailboxId}`]: true}, client, false);
	}

	/**
	 * Delete every message matching the current NextMatch filter(s) - 'trash' delegates to
	 * moveAllMatching() (same trashFolder resolution deleteMessages() uses), 'destroy' permanently
	 * removes them. See deleteMessages() for the single-selection equivalent.
	 */
	async deleteAllMatching(query : JmapGetRowsQuery, mode : 'trash' | 'destroy') : Promise<void>
	{
		const [profileID, folder] = (query.selectedFolder || '').split('::', 2);
		const token = await this.ensureToken(profileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		if (mode === 'trash')
		{
			if (!token.trashFolder)
			{
				throw new JmapUserError(this.egw.lang('No valid %1 folder configured!', this.egw.lang('trash')));
			}
			await this.moveAllMatching(query, profileID, token.trashFolder);
			return;
		}
		const client = this.clients[profileID];
		const owner = await this.resolveMailboxOwner(token, profileID, folder);
		const mailboxId = await this.mailboxId(client, owner.accountId, owner.cacheProfileID, owner.folder);
		const ids = await this.queryAllIds(client, owner.accountId, this.buildFilter(query, mailboxId));
		const encodedMailboxId = MailJmap.encodeSharedMailboxId(owner.accountId, token.accountId, mailboxId);
		await this.destroyIds(profileID, encodedMailboxId, ids);
	}

	/**
	 * Find an account's special-use mailbox by RFC 8621 role (eg. 'trash'/'junk') - bounded via
	 * the same "hasAnyRole" filter condition getAllMailboxes()/resolveComposeContext() already use
	 * for the viewer's OWN account (see resolveComposeContext()'s own docblock, ticket #128961),
	 * applied here to an ARBITRARY accountId instead - a mail:share-shared account has no bootstrap
	 * token.trashFolder/junkFolder of its own at all (those are only ever populated for the
	 * viewer's own account, see ajax_jmapBootstrap()), so purgeFolder() needs this to resolve
	 * ITS OWN Trash/Junk mailbox when "empty trash"/"empty junk" is invoked under a shared
	 * account's own tree branch (ticket #128801).
	 *
	 * @return the mailbox's own (real, un-prefixed) JMAP id, or null if that account has no
	 *  mailbox with this role at all
	 */
	private async findMailboxIdByRole(client : JamClient, accountId : string, role : 'trash' | 'junk') : Promise<string | null>
	{
		const [{mailboxes}] = await client.requestMany((t) =>
		{
			const ids = t.Mailbox.query({accountId, filter: {hasAnyRole: true}});
			const mailboxes = t.Mailbox.get({accountId, ids: ids.$ref('/ids'), properties: ['id', 'role']});
			return {ids, mailboxes};
		});
		return (mailboxes.list ?? []).find((m : any) => m.role === role)?.id ?? null;
	}

	/**
	 * Permanently destroy every message in an account's Trash or Junk mailbox - "empty trash"/
	 * "empty junk". Reuses deleteAllMatching() with a query that has no search/filter/dates, just
	 * a selectedFolder - buildFilter() then produces a filter of just "inMailbox", i.e. everything
	 * in that one folder, minus whatever JMAP already never exposes (\Deleted-flagged messages).
	 *
	 * @param which 'trash' or 'junk' - resolved via the JMAP bootstrap's trashFolder/junkFolder
	 *  (see ajax_jmapBootstrap()'s docblock) for the viewer's own account; throws (caller falls
	 *  back to the classic ajax_emptyTrash()/ajax_emptySpam() call) if the profile has no such
	 *  folder configured
	 * @param clickedFolderId (ticket #128801) the tree node id that was actually right-clicked,
	 *  when available (mail/js/app.ts's emptyTrash()/emptySpam()) - previously ignored entirely,
	 *  so "empty trash/junk" invoked anywhere under a mail:share-shared account's own tree branch
	 *  silently purged the VIEWER's own personal trash/junk instead of that account's. Decoded via
	 *  decodeSharedMailboxId(): a non-shared (viewer's own) folder id resolves to null here and
	 *  changes nothing - same token.trashFolder/junkFolder lookup as before. A shared one resolves
	 *  THAT account's own Trash/Junk mailbox by role instead (findMailboxIdByRole() above) - that
	 *  account has no bootstrap-known folder NAME at all, only its JMAP accountId.
	 * @return the resolved "profileID::folder" selectedFolder key that was purged (folder
	 *  re-encoded with encodeSharedMailboxId() for the shared case) - so the caller can update the
	 *  folder-tree badge / refresh the grid without a server round trip (the classic ajax call's
	 *  response used to push these via app.mail.setFolderStatus/egw.refresh)
	 */
	async purgeFolder(profileID : string, which : 'trash' | 'junk', clickedFolderId? : string | null) : Promise<string>
	{
		const token = await this.ensureToken(profileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		const shared = clickedFolderId ? MailJmap.decodeSharedMailboxId(clickedFolderId) : null;
		if (shared)
		{
			return this.purgeSharedAccountFolder(profileID, token, shared.accountId, which);
		}
		// A plain "user/<name>/..." (or "shared/<name>/...") canonical path - resolveMailboxOwner()'s
		// OWN addressing scheme for a nested ACL-shared branch reached from WITHIN this account's
		// own folder tree, a completely different shape from decodeSharedMailboxId()'s dedicated
		// mail:share tree-node encoding above (ticket #128801's own follow-up, 2026-12-04: "empty
		// trash"/"empty junk" invoked under such a branch still always purged the VIEWER's own
		// personal trash/junk - clickedFolderId wasn't recognized as shared at all here, so it fell
		// straight through to the token.trashFolder/junkFolder case below regardless).
		if (clickedFolderId && isNamespaceRootName(clickedFolderId.split('/')[0]))
		{
			if (!token.isLocal)
			{
				// real-JMAP (Stalwart): resolve the owning accountId by name, same as
				// resolveMailboxOwner()'s own "user/<name>" branch, then that account's own
				// Trash/Junk by role - same path as the mail:share case above once accountId is known.
				const [, ownerName] = clickedFolderId.split('/');
				const resolvedAccountId = ownerName ? await this.resolveSharedAccountId(profileID, ownerName) : null;
				if (!resolvedAccountId)
				{
					throw new JmapUserError(this.egw.lang("Folder '%1' not found", clickedFolderId));
				}
				return this.purgeSharedAccountFolder(profileID, token, resolvedAccountId, which);
			}
			// local-shim (classic IMAP/Dovecot): this is still the SAME account/connection (ACL
			// grants access to another user's folder on the SAME IMAP session, no separate JMAP
			// accountId involved at all) - token.trashFolder/junkFolder below only ever describes
			// the VIEWER's own mailbox, and there is no JMAP-side equivalent of findMailboxIdByRole()
			// for an arbitrary OTHER user on the shim. The classic ajax_emptyTrash()/ajax_emptySpam()
			// fallback has a dedicated resolver for exactly this (Api\Mail::
			// resolveSharedSpecialUseFolder(), by real IMAP SPECIAL-USE attribute) - MUST be
			// JmapUnsupportedOperationError, not JmapUserError: handleJmapError() (mail/js/app.ts)
			// re-throws a JmapUserError as a user-facing message instead of falling back - found
			// live 2026-12-04, ralf (my.egroupware.org, local-shim account): got this very message
			// shown directly instead of the classic fallback ever running at all.
			throw new JmapUnsupportedOperationError(this.egw.lang('No valid %1 folder configured!', this.egw.lang(which)));
		}
		const folder = which === 'trash' ? token.trashFolder : token.junkFolder;
		if (!folder)
		{
			throw new JmapUserError(this.egw.lang('No valid %1 folder configured!', this.egw.lang(which)));
		}
		const selectedFolder = profileID + '::' + folder;
		await this.deleteAllMatching({selectedFolder}, 'destroy');
		return selectedFolder;
	}

	/**
	 * Purge (permanently destroy everything in) a DIFFERENT account's own Trash/Junk mailbox,
	 * resolved by role (findMailboxIdByRole()) - shared by purgeFolder()'s mail:share
	 * (decodeSharedMailboxId()) and plain "user/<name>" (resolveSharedAccountId()) cases, which only
	 * differ in how they arrive at `accountId`.
	 */
	private async purgeSharedAccountFolder(profileID : string, token : JmapToken, accountId : string,
		which : 'trash' | 'junk') : Promise<string>
	{
		const client = this.clients[profileID];
		const folder = await this.findMailboxIdByRole(client, accountId, which);
		if (!folder)
		{
			throw new JmapUserError(this.egw.lang('No valid %1 folder configured!', this.egw.lang(which)));
		}
		// deliberately NOT deleteAllMatching({selectedFolder}, 'destroy') here - that method's own
		// resolveMailboxOwner() expects a PLAIN "user/<name>/<path>" text path (resolved by NAME via
		// resolveSharedAccountId()), a completely different addressing scheme from
		// decodeSharedMailboxId()'s own accountId+opaque-mailboxId encoding this method already has
		// both halves of directly - so its own final 2 steps (queryAllIds()+destroyIds(), the same
		// ones deleteAllMatching() itself ends with) are called straight away instead, skipping the
		// redundant/incompatible name-based re-resolution entirely.
		const encodedMailboxId = MailJmap.encodeSharedMailboxId(accountId, token.accountId, folder);
		const selectedFolder = profileID + '::' + encodedMailboxId;
		const ids = await this.queryAllIds(client, accountId, this.buildFilter({selectedFolder}, folder));
		await this.destroyIds(profileID, encodedMailboxId, ids);
		return selectedFolder;
	}

	/** Toggle a label or custom flag for every message matching the current NextMatch filters. */
	async toggleForAll(query : JmapGetRowsQuery, actionId : string) : Promise<void>
	{
		const [profileID, folder] = (query.selectedFolder || '').split('::', 2);
		const token = await this.ensureToken(profileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		const client = this.clients[profileID];
		const owner = await this.resolveMailboxOwner(token, profileID, folder);
		const mailboxId = await this.mailboxId(client, owner.accountId, owner.cacheProfileID, owner.folder);
		const encodedMailboxId = MailJmap.encodeSharedMailboxId(owner.accountId, token.accountId, mailboxId);
		const filter = this.buildFilter(query, mailboxId);
		const customFlag = MailJmap.CUSTOM_FLAGS.includes(actionId);
		const keyword = customFlag ? this.customFlagKeyword(actionId) : this.labelKeyword(actionId);
		const [setIds, removeIds] = await Promise.all([
			this.queryAllIds(client, owner.accountId, this.withKeyword(filter, keyword, false)),
			this.queryAllIds(client, owner.accountId, this.withKeyword(filter, keyword, true)),
		]);

		const setPatch = this.keywordPatch(keyword, true);
		if (customFlag)
		{
			Object.assign(setPatch, this.keywordPatch('$flagged', true));
			MailJmap.CUSTOM_FLAGS.forEach(other =>
			{
				const otherKeyword = this.customFlagKeyword(other);
				if (otherKeyword !== keyword)
				{
					Object.assign(setPatch, this.keywordPatch(otherKeyword, false));
				}
			});
		}
		const removePatch = this.keywordPatch(keyword, false);
		if (customFlag)
		{
			Object.assign(removePatch, this.keywordPatch('$flagged', false));
		}
		await this.updateIds(profileID, encodedMailboxId, setIds, setPatch);
		await this.updateIds(profileID, encodedMailboxId, removeIds, removePatch);
	}

	/** Clear all labels from every message matching the current NextMatch filters. */
	async clearLabelsForAll(query : JmapGetRowsQuery) : Promise<void>
	{
		const [profileID, folder] = (query.selectedFolder || '').split('::', 2);
		const token = await this.ensureToken(profileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		const client = this.clients[profileID];
		const owner = await this.resolveMailboxOwner(token, profileID, folder);
		const mailboxId = await this.mailboxId(client, owner.accountId, owner.cacheProfileID, owner.folder);
		const ids = await this.queryAllIds(client, owner.accountId, this.buildFilter(query, mailboxId));
		const encodedMailboxId = MailJmap.encodeSharedMailboxId(owner.accountId, token.accountId, mailboxId);
		const patch : Record<string, boolean | null> = {};
		['$label1', '$label2', '$label3', '$label4', '$label5',
			...Object.keys(this.app.getCustomLabels()).map(id => '$' + id.toLowerCase())]
			.forEach(keyword => Object.assign(patch, this.keywordPatch(keyword, false)));
		await this.updateIds(profileID, encodedMailboxId, ids, patch);
	}

	/**
	 * Mark every message in a folder as read (or unread) - the "readall" tree action
	 * (mail/js/app.ts's callFlagMessages()). Deliberately its own method, not routed through
	 * flagMessages()'s shared `_elems.all` dispatch (see that method's own docblock): "readall"
	 * is never filter-aware (data.activeFilters is always false for it - app.ts's own
	 * callFlagMessages() sets it that way), unlike "select all matching the current filter" for
	 * a label/custom flag (toggleForAll()), so there's no toggle-direction ambiguity to resolve -
	 * just "every message in this folder now has(n't) $seen", unconditionally.
	 *
	 * Ticket #128331: this never actually marked anything read at all on a Stalwart/JMAP account
	 * before this method existed. Api\Mail::flagMessages()'s own 'all' handling (api/src/Mail.php)
	 * only works for a real raw IMAP STORE command (ids=>null there means "every message" to
	 * Horde_Imap_Client); its own JMAP-native fast path (jmapFlagMessages()) explicitly never
	 * attempts to translate 'all' (see that method's own docblock - "this doesn't attempt to
	 * translate 'all' to a JMAP-wide operation"), so falling past it on a JMAP(S)-only connection
	 * hit the fallthrough-guard added 2026-08-27 (ticket/commit 3a0397e0e6) and returned false
	 * without flagging anything - while the classic ajax_flagMessages() JSON handler never checked
	 * that return value and sent a success response regardless, so the UI showed "done" with
	 * nothing actually changed on the server. Classic IMAP (and the IMAP-shim) accounts were never
	 * affected, since a real STORE with ids=>null genuinely does mean "every message" there.
	 *
	 * @param value true marks read ($seen set), false marks unread ($seen removed)
	 */
	async markAllRead(query : JmapGetRowsQuery, value : boolean = true) : Promise<void>
	{
		const [profileID, folder] = (query.selectedFolder || '').split('::', 2);
		const token = await this.ensureToken(profileID);
		if (!token)
		{
			throw new JmapUserError(this.egw.lang('Unable to connect to the mail server'));
		}
		const client = this.clients[profileID];
		const owner = await this.resolveMailboxOwner(token, profileID, folder);
		const mailboxId = await this.mailboxId(client, owner.accountId, owner.cacheProfileID, owner.folder);
		const encodedMailboxId = MailJmap.encodeSharedMailboxId(owner.accountId, token.accountId, mailboxId);
		// only the messages that actually need it - a real correctness difference for "mark
		// unread" (not just an optimization): without this, every ALREADY-unread message would
		// also get a pointless no-op $seed removal patch, harmless but wasteful; for "mark read"
		// it's a pure optimization (setting $seen=true on an already-read message is a no-op either
		// way), skipped anyway for the same single code path to serve both directions identically.
		const filter = this.withKeyword(this.buildFilter(query, mailboxId), '$seen', !value);
		const ids = await this.queryAllIds(client, owner.accountId, filter);
		await this.updateIds(profileID, encodedMailboxId, ids, this.keywordPatch('$seen', value));
	}

	/**
	 * Map a JMAP Email object to a row shaped like mail_ui::header2gridelements()'s output
	 *
	 * Simplified for Phase 1: no smime-type detection, no attachment-list preview block,
	 * no X-Priority header. row_id uses mail_ui::generateJmapRowID()'s scheme so legacy
	 * server-side actions can recognise and decode it when needed.
	 */
	/**
	 * Convert a JMAP UTCDate (RFC 8621 - always true UTC, both backends: real JMAP and
	 * JmapShim::imapDate() alike) into eTemplate/get_rows()'s date convention: digits shown as
	 * the *user's* configured timezone, with a literal (not real) "Z" suffix so the browser
	 * displays those wall-clock numbers as-is instead of re-applying its own browser-local
	 * conversion on top.
	 */
	private jmapUtcToUserTz(iso : string) : string
	{
		if (!iso) return iso;
		const tz = this.egw.preference('tz', 'common') || 'UTC';
		const fmt = new Intl.DateTimeFormat('en-US', {
			timeZone: tz, hour12: false,
			year: 'numeric', month: '2-digit', day: '2-digit',
			hour: '2-digit', minute: '2-digit', second: '2-digit',
		});
		const parts : Record<string, string> = {};
		fmt.formatToParts(new Date(iso)).forEach(p => parts[p.type] = p.value);
		// hour12:false can still yield "24" for midnight in some engines - normalize to "00"
		if (parts.hour === '24') parts.hour = '00';
		return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`;
	}

	/**
	 * Turn a JMAP Email's `keywords` map into the flags/css-classes/status-icon shape both
	 * email2row() and emails2threadRow() (doc/ai/projects/mail-threaded-view.md, Phase 1) render
	 * rows from - extracted out of email2row() so the threaded-row aggregate (built from a
	 * synthetic, OR/AND-folded `keywords` map spanning every message in a thread, see
	 * aggregateThreadKeywords()) gets pixel-identical rendering to a normal single-message row.
	 */
	private keywordsToRowFlags(keywords : Record<string, boolean>) :
		{ flags : Record<string, string>, css : string[], status_icon : string, hasFlagged : boolean,
			labelTags : Array<{ value : string, label : string }> }
	{
		const flags : Record<string, string> = {};
		const css = ['mail'];
		if (keywords['$flagged'])
		{
			flags.flagged = 'flagged';
			css.push('flagged');
		}
		if (keywords['$answered'])
		{
			flags.replied = 'replied';
			css.push('replied');
		}
		if (keywords['$forwarded'])
		{
			flags.forwarded = 'forwarded';
			css.push('forwarded');
		}
		if (keywords['$seen'])
		{
			flags.read = 'read';
		}
		else
		{
			css.push('unseen');
		}
		if (keywords['$mdnsent'])
		{
			flags.mdnsent = 'mdnsent';
		}
		if (keywords['$mdnnotsent'])
		{
			flags.mdnnotsent = 'mdnnotsent';
		}
		for (let i = 1; i <= 5; i++)
		{
			if (keywords['$label' + i])
			{
				flags['label' + i] = 'label' + i;
				css.push('label' + i);
			}
		}
		Object.keys(this.app.getCustomLabels()).forEach(labelId =>
		{
			if (keywords['$' + labelId.toLowerCase()])
			{
				flags[labelId] = labelId;
				css.push(labelId);
			}
		});
		MailJmap.CUSTOM_FLAGS.forEach((customFlag, index) =>
		{
			if (keywords['$customflag' + (index + 1)])
			{
				flags[customFlag] = customFlag;
				css.push(customFlag);
			}
		});

		let status_icon = '';
		if (keywords['$forwarded']) status_icon = 'mail_forward';
		else if (keywords['$answered']) status_icon = 'mail_reply';
		else if (!keywords['$seen']) status_icon = 'mail_unseen';

		const hasFlagged = keywords['$flagged'] || MailJmap.CUSTOM_FLAGS.some((flag, index) =>
			keywords['$customflag' + (index + 1)]);

		// Only labels, never customFlag1-5 - getRowLabelTags() only matches ids getAllLabels()
		// knows about. Caller (email2row()/emails2threadRow(), via this shared helper) decides
		// whether the count found justifies showing anything.
		const labelTagsFound = this.app.getRowLabelTags(flags);
		const labelTags = labelTagsFound.length >= 2 ? labelTagsFound : [];

		return {flags, css, status_icon, hasFlagged, labelTags};
	}

	/**
	 * Fold every member message's `keywords` map of a collapsed thread into one synthetic map,
	 * so a closed thread row renders exactly like a single email whose state is the aggregate of
	 * its members (doc/ai/projects/mail-threaded-view.md, "Unseen (and other) rollup" section).
	 *
	 * $seen is AND-folded (the thread only looks "read" once every member is) - every other
	 * keyword this class renders ($flagged/$answered/$forwarded/labels/custom flags) is OR-folded
	 * (any member having it is enough to show it on the closed thread row). MDN keywords are
	 * intentionally left off the aggregate: they're a per-message reply-tracking state, not
	 * something that means anything folded across a whole thread.
	 */
	private aggregateThreadKeywords(members : { keywords? : Record<string, boolean> }[]) : Record<string, boolean>
	{
		const aggregate : Record<string, boolean> = {
			'$seen': members.every(m => !!(m.keywords || {})['$seen']),
		};
		const orKeys = new Set<string>();
		members.forEach(m => Object.keys(m.keywords || {}).forEach(k => k !== '$seen' && orKeys.add(k)));
		orKeys.forEach(key =>
		{
			aggregate[key] = members.some(m => !!(m.keywords || {})[key]);
		});
		return aggregate;
	}

	/**
	 * Build the closed/collapsed row for a JMAP thread with more than one member message
	 * (doc/ai/projects/mail-threaded-view.md, Phase 1) - a single-message "thread" just uses the
	 * ordinary email2row() instead, so the common case (most threads, most inboxes) renders
	 * identically to today's flat list.
	 *
	 * @param representative the Email JMAP chose to represent the collapsed thread (Email/query's
	 *  own collapseThreads semantics - RFC 8621 ties this to sort order, not "most recent")
	 * @param members every message in the thread (from Thread/get's emailIds), each with at least
	 *  {id, keywords} - used only for the aggregate rollup, not for display fields
	 */
	private emails2threadRow(representative : any, members : { id : string, keywords? : Record<string, boolean> }[],
		threadId : string, profileID : string, mailboxId : string) : any
	{
		const row = this.email2row(representative, profileID, mailboxId);
		const {flags, css, status_icon, hasFlagged, labelTags} = this.keywordsToRowFlags(this.aggregateThreadKeywords(members));
		// css is rebuilt from the thread's keywords above - keep the representative's priority class
		if (MailJmap.rowPriority(representative) === 'high') css.push('prio_high');
		return {
			...row,
			// the representative's own row_id/uid still end in its plain email id (from
			// email2row() above) - replace just that trailing segment so every other piece of
			// code that parses row_id as "account_id::profileID::mailboxId::X" keeps working
			// unchanged, with X now identifying a thread instead of a single message
			row_id: row.row_id.slice(0, row.row_id.lastIndexOf('::') + 2) + 'thread:' + threadId,
			uid: 'thread:' + threadId,
			is_parent: true,
			thread_id: threadId,
			thread_count: members.length,
			flags,
			class: css.join(' '),
			status_icon,
			flagged_icon: hasFlagged ? 'unread_flagged_small' : '',
			labelTags,
		};
	}

	/**
	 * Resolve a mailbox's JMAP role (RFC 8621 §2, "sent"/"drafts"/"templates"/"trash"/...), cached
	 * per profileID+mailboxId since a role never changes once assigned - see email2row()'s own
	 * `showRecipient` param, mail_ui::header2gridelements()'s old classic equivalent.
	 */
	private async mailboxRole(client : JamWebSocketClient, accountId : string, profileID : string, mailboxId : string) : Promise<string | null>
	{
		const cacheKey = profileID + '::' + mailboxId;
		if (!(cacheKey in this.mailboxRoleCache))
		{
			const [{mailbox}] = await client.requestMany((t) => ({
				mailbox: t.Mailbox.get({accountId, ids: [mailboxId], properties: ['role']}),
			}), {retryIdempotentOnClose: true});
			this.mailboxRoleCache[cacheKey] = mailbox.list?.[0]?.role ?? null;
		}
		return this.mailboxRoleCache[cacheKey];
	}

	// keyed by "profileID::mailboxId", same lifetime/invalidation reasoning as mailboxRoleCache -
	// a mailbox's name can actually change (rename), but only via an action this same client
	// session initiates, and a stale label on an "all folders" search result row is low-stakes
	// cosmetic drift, not worth adding cache invalidation for
	private mailboxRoleAndNameCache : Record<string, {role : string | null, name : string}> = {};

	/**
	 * Resolve a mailbox's JMAP role AND display name together, cached - the "all folders" search
	 * result path's own per-row equivalent of mailboxRole() above (which only every needs role,
	 * for the single mailbox the whole query is already scoped to). Kept as a separate method/
	 * cache rather than widening mailboxRole() itself, since that one's two existing call sites
	 * only ever need role and have no use for a folder display name.
	 *
	 * @see doc/ai/projects/mail-cross-folder-search.md
	 */
	private async mailboxRoleAndName(client : JamWebSocketClient, accountId : string, profileID : string, mailboxId : string) : Promise<{role : string | null, name : string}>
	{
		const cacheKey = profileID + '::' + mailboxId;
		if (!(cacheKey in this.mailboxRoleAndNameCache))
		{
			const [{mailbox}] = await client.requestMany((t) => ({
				mailbox: t.Mailbox.get({accountId, ids: [mailboxId], properties: ['role', 'name']}),
			}), {retryIdempotentOnClose: true});
			this.mailboxRoleAndNameCache[cacheKey] = {
				role: mailbox.list?.[0]?.role ?? null,
				name: mailbox.list?.[0]?.name ?? '',
			};
		}
		return this.mailboxRoleAndNameCache[cacheKey];
	}

	/** See email2row()'s own `showRecipient` param docblock. */
	private static readonly RECIPIENT_SHOWN_ROLES = ['sent', 'drafts', 'templates'];

	/**
	 * True when the top-level Content-Type header (fetched via CONTENT_TYPE_HEADER_PROPERTY, same
	 * RFC 8621 header-property mechanism as MDN_HEADER_PROPERTY) shows the ENTIRE message is
	 * nothing but an S/MIME signature/encryption wrapper - a single application/(x-)pkcs7-mime
	 * part (encrypted, or opaque-signed), or multipart/signed with an application/(x-)pkcs7-
	 * signature protocol (detached-signed) - matching Api\Mail\Smime's own $SMIME_TYPES list
	 * (api/src/Mail/Smime.php). Both Stalwart's native `hasAttachment` and the local shim's
	 * structureHasAttachment() (api/src/Mail/Jmap/Imap.php) count the wrapper part itself as an
	 * attachment (it carries Content-Disposition: attachment/inline, same as a real one) - showing
	 * a paperclip icon for a message with no actual user-facing attachment, which is confusing
	 * (2026-09-02, ralf: "we should NOT show an attachment icon ... for s/mime signed or encrypted
	 * messages, not having real attachments").
	 *
	 * application/(x-)pkcs7-mime (opaque signed/encrypted) stays a pure Content-Type check - its
	 * content is opaque until decrypted, so there is no way to see past the wrapper at list time
	 * regardless. multipart/signed is different: the signed content is NOT encrypted, so its real
	 * attachments (if any) ARE visible without decryption - resolveSmimeSignedAttachments() fetches
	 * them (only for the few rows that need it, see its own docblock) precisely so this can tell
	 * "just the wrapper" apart from "signed content that also has real attachments" (found live
	 * 2026-09-04, ralf: "S/Mime signed message with 2 attachments does NOT show the attachments in
	 * the Sent Folder" - the original Content-Type-only version of this check couldn't tell the two
	 * apart, so it always hid the icon for any multipart/signed message).
	 *
	 * @param attachments RFC 8621 EmailBodyPart metadata (resolveSmimeSignedAttachments()'s result)
	 *  - undefined if never resolved (falls back to the old, conservative "hide it" behaviour)
	 */
	private static isSmimeWrapperOnly(contentTypeHeader : string, attachments? : { type? : string }[]) : boolean
	{
		const type = (contentTypeHeader || '').split(';')[0].trim().toLowerCase();
		if (type === 'application/pkcs7-mime' || type === 'application/x-pkcs7-mime')
		{
			return true;
		}
		if (!MailJmap.isSignedContentType(contentTypeHeader))
		{
			return false;
		}
		if (!attachments)
		{
			return true;
		}
		return !attachments.some((a) => !MailJmap.isSmimeSignaturePart(a?.type));
	}

	/** multipart/signed with an S/MIME (pkcs7-signature) protocol param - detached-signed */
	private static isSignedContentType(contentTypeHeader : string) : boolean
	{
		const type = (contentTypeHeader || '').split(';')[0].trim().toLowerCase();
		return type === 'multipart/signed' &&
			/protocol\s*=\s*"?application\/(x-)?pkcs7-signature"?/i.test(contentTypeHeader || '');
	}

	/** the detached signature part itself, not a real user attachment */
	private static isSmimeSignaturePart(type? : string) : boolean
	{
		const t = (type || '').toLowerCase();
		return t === 'application/pkcs7-signature' || t === 'application/x-pkcs7-signature';
	}

	/**
	 * True when an RFC 8621 §4.1.4 EmailBodyPart (one of email.attachments) is a real, user-facing
	 * attachment worth showing a paperclip for - same filter fetchForReply()'s own forward-
	 * attachment-list building already applies (see its own docblock for why both checks exist): a
	 * cid-referenced inline image is excluded unless it's ALSO explicitly marked
	 * disposition=attachment, and a nameless part of only a couple bytes is Apple Mail's own
	 * multipart-boundary padding artifact, not a real attachment.
	 */
	private static isRealAttachmentPart(a : any) : boolean
	{
		return (!(a?.cid && /^image\//i.test(a?.type || '')) || a?.disposition === 'attachment') &&
			(a?.name || (a?.size || 0) >= MailJmap.NAMELESS_ARTIFACT_MAX_SIZE);
	}

	/**
	 * Ticket #128441: Stalwart's own `hasAttachment` (RFC 8621 §4.1.6) is false whenever every
	 * non-body part of a message is marked `Content-Disposition: inline` - eg. a PDF an iPad's Mail
	 * app attaches inline, found live 2026-11 (RBZ Schützenpark: "Anhänge von Apple-Geräten werden
	 * nicht angezeigt") - even though RFC 8621 still lists it in Email.attachments the same as any
	 * other attachment; the flag is only a hint, a server is free to compute it however it likes.
	 * `email2row()`'s own `hasAttachment` (the row-list paperclip / the gate that decides whether
	 * MailApp.renderMessageInto() ever fetches the real attachmentsBlock at all) is built purely
	 * from that flag, so such a message never showed its real attachment(s) anywhere. `attachments`
	 * is never fetched for an ordinary list row (too expensive per-row, see this method's own
	 * caller for where it IS available - MailJmap.fetchBody()'s result, already fetched once the
	 * message is actually opened) - this only ever upgrades what's shown for a message already being
	 * displayed, same scope MailApp.resolveSmimeAttachmentsBlock()'s existing S/MIME fast path has.
	 */
	static hasRealAttachment(attachments? : any[]) : boolean
	{
		return (attachments || []).some((a) => MailJmap.isRealAttachmentPart(a));
	}

	/**
	 * Every attachment filter here (isRealAttachmentPart(), resolveAttachments(), the forward
	 * list in fetchForReply()) and the server's attachment list (AttachmentJmap::
	 * jmapAttachmentsToLegacy()) hides a part with a Content-ID unless its disposition is
	 * 'attachment', because such a part is normally shown inline by the HTML body. That only
	 * holds while the HTML body actually references it (`cid:<id>`). A camera/alarm system that
	 * sends a text/plain body plus a JPEG with a Content-ID and no Content-Disposition has no
	 * HTML body at all, and an HTML body may simply not use every cid part it carries: hidden by
	 * those filters, such a part showed up nowhere, neither inline nor as an attachment.
	 *
	 * Returns a mapper giving a cid part the HTML body does not reference a copy with
	 * `disposition: 'attachment'` (how it has to be presented), so all those filters list it as a
	 * regular attachment. Every other part is returned unchanged. When the email has a text/html
	 * body part whose content is missing from bodyValues (not fetched), references can't be
	 * checked and every part is returned unchanged.
	 *
	 * @param email RFC 8621 Email with htmlBody and its bodyValues fetched
	 */
	private static unreferencedCidsAsAttachments(email : any) : (part : any) => any
	{
		const htmlParts = (email?.htmlBody || []).filter((p : any) => /^text\/html$/i.test(p?.type || ''));
		if (htmlParts.some((p : any) => typeof email?.bodyValues?.[p.partId]?.value !== 'string'))
		{
			return (part) => part;
		}
		const normalize = (cid : string) => cid.trim().replace(/^</, '').replace(/>$/, '').toLowerCase();
		const referenced = new Set<string>();
		for (const p of htmlParts)
		{
			for (const match of email.bodyValues[p.partId].value.matchAll(/cid:([^\s"'()<>]+)/gi))
			{
				let cid = match[1];
				try { cid = decodeURIComponent(cid); } catch (e) { /* keep it undecoded */ }
				referenced.add(normalize(cid));
			}
		}
		return (part) => part?.cid && part.disposition !== 'attachment' && !referenced.has(normalize(part.cid)) ?
			{...part, disposition: 'attachment'} : part;
	}

	/**
	 * Ticket #128441 follow-up (2026-12-01, same reporter: "funktioniert bei PDFs, nicht aber bei
	 * Bildern" - works for PDFs, not images): Stalwart's own `Email.attachments` (RFC 8621 S4.1.6)
	 * doesn't just mis-flag `hasAttachment` for an inline part the way the original PDF case did -
	 * for an inline IMAGE with no Content-ID, it omits the part from `attachments` ENTIRELY, even
	 * though `bodyStructure` lists it correctly (confirmed live: imported a synthetic multipart/mixed
	 * message - empty text/plain, inline image/jpeg with a filename and no cid, trailing text/plain -
	 * into a real Stalwart test account; `bodyStructure.subParts` has the image, `attachments` comes
	 * back `[]`). The original fix's `hasRealAttachment()` can only re-classify a part Stalwart
	 * already HANDED to the client in `attachments` - it has nothing to work with here.
	 *
	 * Derives the same list directly from `bodyStructure` instead of trusting Stalwart's own
	 * computation of `attachments`, merged as a pure superset (anything already in Stalwart's own
	 * list survives unchanged, keyed by partId to avoid a duplicate - a server that already gets a
	 * given message right loses nothing).
	 *
	 * Deliberately does NOT reuse isRealAttachmentPart()'s own name-OR-size-16-bytes fallback here,
	 * and does NOT try to exclude whatever Stalwart's own textBody/htmlBody lists (both found live,
	 * testing THIS exact fix against the same synthetic repro): for a flat multipart/mixed message
	 * with no multipart/alternative wrapper (exactly Apple Mail's own shape - plain text/plain,
	 * inline part, plain text/plain, no nesting), Stalwart's textBody/htmlBody each listed ALL THREE
	 * sibling parts, the inline image included - so "is this part in textBody/htmlBody" can't
	 * distinguish real body text from a real attachment for this shape, the whole reason this
	 * bug exists in the first place. Requiring a `name` unconditionally is what actually
	 * distinguishes them instead: an ordinary body/signature text part has no name REGARDLESS of its
	 * size, while every real attachment this method has ever needed to recover for ANY reporter has
	 * had one (a genuinely nameless real attachment is Stalwart's own `attachments` list's problem to
	 * solve, same as the "nameless but real" case isRealAttachmentPart()'s OWN size fallback already
	 * exists for there - that list is pre-filtered down to non-body parts by Stalwart already, this
	 * raw bodyStructure walk is not, so the same size-alone signal isn't safe to reuse here: an
	 * ordinary multi-paragraph body easily exceeds 16 bytes too).
	 *
	 * @param email RFC 8621 Email object with bodyStructure/attachments already fetched
	 *  (MailJmap.fetchBody()'s own Email/get call already asks for both)
	 */
	private static resolveAttachments(email : any) : any[]
	{
		const effective = MailJmap.unreferencedCidsAsAttachments(email);
		const byPartId = new Map<string, any>((email?.attachments || []).map((a : any) => [a.partId, effective(a)]));
		const walk = (part : any) : void =>
		{
			if (!part) return;
			if (Array.isArray(part.subParts) && part.subParts.length)
			{
				part.subParts.forEach(walk);
				return;
			}
			part = effective(part);
			const isCidImage = part.cid && /^image\//i.test(part.type || '');
			if (part.partId !== null && part.partId !== undefined && !!part.name &&
				(!isCidImage || part.disposition === 'attachment') && !byPartId.has(part.partId))
			{
				byPartId.set(part.partId, part);
			}
		};
		walk(email?.bodyStructure);
		return Array.from(byPartId.values());
	}

	/**
	 * S/MIME row-list icon (ticket #125281 - regressed away entirely during the JMAP migration,
	 * mail_ui::header2gridelements()'s `$data['smime'] = ... Smime::TYPE_SIGN : Smime::TYPE_ENCRYPT`
	 * had no equivalent in email2row() at all). Same top-level Content-Type header already fetched
	 * for every list row (CONTENT_TYPE_HEADER_PROPERTY) - no extra per-row cost, matching the
	 * classic code's own cheap Content-Type-only check (never resolveSmimeSignedAttachments()'s
	 * heavier per-part distinction - that's only needed to decide the attachment-paperclip icon,
	 * not this one). Returns a smime.xet/mail.index.rows.*.xet image name, or '' for a plain
	 * message - see Api\Mail\Smime::TYPE_SIGN/TYPE_ENCRYPT for the matching icon-name constants.
	 */
	private static smimeRowIcon(contentTypeHeader : string) : string
	{
		if (MailJmap.isSignedContentType(contentTypeHeader)) return 'smime_sign';
		const type = (contentTypeHeader || '').split(';')[0].trim().toLowerCase();
		return (type === 'application/pkcs7-mime' || type === 'application/x-pkcs7-mime') ? 'smime_encrypt' : '';
	}

	/**
	 * Same idea as smimeRowIcon(), for PGP/MIME (RFC 3156) - ticket #125281 ("probably want the
	 * same for PGP"). Deliberately detection-only, a pure Content-Type check exactly like
	 * smimeRowIcon() - NOT the existing verifyPgpSignature()/findPgpPart() machinery (jmap.ts's own
	 * PGP feature), which walks the full bodyStructure and actually verifies a signature; either
	 * would cost a per-row fetch this list view can't afford (bodyStructure isn't part of the
	 * list-fetch properties at all, unlike the header used here). Inline (non-MIME) PGP - a bare
	 * "-----BEGIN PGP MESSAGE-----" in the body text, no distinct top-level Content-Type - is NOT
	 * detectable this way and stays undetected in the list (would need the full body).
	 *
	 * No dedicated PGP icon asset exists (unlike S/MIME's smime_sign.svg/smime_encrypt.svg) - reuses
	 * the same generic icon the preview pane's own PGP indicator already uses (index.xet's
	 * `pgp_signature` image, src="envelope-at-fill").
	 */
	private static pgpRowIcon(contentTypeHeader : string) : string
	{
		const type = (contentTypeHeader || '').split(';')[0].trim().toLowerCase();
		if (type !== 'multipart/signed' && type !== 'multipart/encrypted') return '';
		return /protocol\s*=\s*"?application\/pgp-(signature|encrypted)"?/i.test(contentTypeHeader || '') ?
			'envelope-at-fill' : '';
	}

	/**
	 * @param showRecipient true for a Sent/Drafts/Templates mailbox - mail_ui::header2gridelements()'s
	 *  old convention (lost during the JMAP migration, found live 2026-09-02, ralf: "In Sent folder
	 *  we used to show the recipient's address, not the sender"): the unified `address` field (the
	 *  grid's single "From" column) shows the recipient instead, since you already know you're the
	 *  sender in those mailboxes. Only `address` swaps - `fromaddress`/`toaddress` themselves stay
	 *  correct either way, same as the classic code only ever touched `data['address']`.
	 * @param folderLabel only for "all folders" search results (doc/ai/projects/
	 *  mail-cross-folder-search.md) - a message's own folder display name (eg. "Inbox"), prefixed
	 *  onto the single `address` column ("Inbox: Jane Doe <...>") so the user can tell where a
	 *  cross-folder result actually lives without a dedicated folder column/row. `fromaddress`/
	 *  `toaddress` etc. stay unprefixed - only the one unified display column changes.
	 */
	/**
	 * X-Priority value ("1", "1 (Highest)", " 5 (Lowest)" raw form from a real JMAP server, ...)
	 * mapped like classic mail_ui::header2gridelements(): below 3 is high, above 3 is low,
	 * anything else (3, missing, unparsable) is normal.
	 */
	private static rowPriority(email : any) : 'high' | 'low' | ''
	{
		const prio = parseInt(String(email?.[MailJmap.PRIORITY_HEADER_PROPERTY] ?? '').trim(), 10);
		if (isNaN(prio) || prio === 3) return '';
		return prio < 3 ? 'high' : 'low';
	}

	private email2row(email : any, profileID : string, mailboxId : string, showRecipient : boolean = false, folderLabel? : string) : any
	{
		const addressList = (list : { name? : string, email : string }[]) =>
			(list || []).map(formatJmapAddress);
		// a real JMAP server (eg. Stalwart) parses From/To/Cc/Bcc itself - if its own parser
		// isn't RFC 2047-aware, a sending MUA's malformed encoded-word (a literal, unencoded
		// comma inside a quoted display name - valid per RFC 2047, but breaks a naive
		// comma-split) trips it up in one of two ways seen so far: either the address boundary
		// itself gets split wrong (an entry ends up with no usable email at all), or the
		// boundary is found correctly but the display-name decode leaves stray backslashes/
		// quotes behind (a literal "\" never legitimately appears in a decoded display name).
		// The local IMAP shim never has this problem (JmapShim::addressListFromHeader() already
		// re-parses raw headers unconditionally), so this only ever fires for a real server's
		// own mistake.
		const suspectFields = (['from', 'to', 'cc', 'bcc'] as const).filter(field =>
			(email[field] || []).some((a : { name? : string, email? : string }) =>
				!a.email || a.email.indexOf('@') < 0 || (a.name && a.name.indexOf('\\') >= 0)));

		const keywords : Record<string, boolean> = email.keywords || {};
		const {flags, css, status_icon, hasFlagged, labelTags} = this.keywordsToRowFlags(keywords);
		const priority = MailJmap.rowPriority(email);
		if (priority === 'high') css.push('prio_high');

		// mail_ui::header2gridelements()'s convention (relied on by app.ts's preview(), which
		// concats "primary address" + "additional addresses" into one list for the preview panel):
		// toaddress/fromaddress hold only the *first* address as a single string, any further
		// recipients go in additionaltoaddress/additionalfromaddress as one string each. cc/bcc
		// have no such split - there's no single-value list column for them, so every recipient
		// goes in ccaddress/bccaddress as one string each.
		const fromList = addressList(email.from);
		const toList = addressList(email.to);
		const hasAttachment = !!email.hasAttachment &&
			!MailJmap.isSmimeWrapperOnly(email[MailJmap.CONTENT_TYPE_HEADER_PROPERTY], email.attachments);

		return {
			row_id: this.app.egw.user('account_id') + '::' + profileID + '::' + mailboxId + '::' + email.id,
			uid: email.id,
			subject: email.subject || '(' + this.egw.lang('no subject') + ')',
			fromaddress: fromList[0] || '',
			additionalfromaddress: fromList.slice(1),
			toaddress: toList[0] || '',
			additionaltoaddress: toList.slice(1),
			ccaddress: addressList(email.cc),
			bccaddress: addressList(email.bcc),
			address: (folderLabel ? folderLabel + ': ' : '') + ((showRecipient ? toList[0] : fromList[0]) || ''),
			date: this.jmapUtcToUserTz(email.sentAt || email.receivedAt),
			modified: this.jmapUtcToUserTz(email.receivedAt),
			size: email.size,
			bodypreview: email.preview || '',
			// MDN (read-receipt) prompt trigger - preview() (app.ts) checks this against the
			// mdnsent/mdnnotsent keywords below to decide whether to show the Yes/No dialog
			dispositionnotificationto: email[MailJmap.MDN_HEADER_PROPERTY] || '',
			// Kept for the preview's attachment-presence check.  Row templates use
			// the individual image values below instead of a legacy html widget.
			attachments: hasAttachment ? 'attach' : '',
			attachment_icon: hasAttachment ? 'attach' : '',
			// ticket #125281: row-list security icons - see smimeRowIcon()/pgpRowIcon()'s own
			// docblocks for why each is a cheap Content-Type-only check, no extra per-row fetch.
			// Kept as their own fields - NOT merged into `encryption` below - since `smime` has a
			// second, unrelated consumer: composeMessage() (app.ts) reads content.data['smime']
			// for settings.smime_type on reply/forward, which must stay S/MIME-specific.
			smime: MailJmap.smimeRowIcon(email[MailJmap.CONTENT_TYPE_HEADER_PROPERTY]),
			pgp: MailJmap.pgpRowIcon(email[MailJmap.CONTENT_TYPE_HEADER_PROPERTY]),
			// ticket #126391 follow-up: one combined row-list icon slot for whichever of the two
			// applies - a message's top-level Content-Type is one or the other, never both, so
			// this is never actually ambiguous. Display-only (index.xet's row templates use this
			// instead of two separate, almost-always-one-empty <et2-image>s) - `smime`/`pgp`
			// above are untouched for their own existing consumers.
			encryption: MailJmap.smimeRowIcon(email[MailJmap.CONTENT_TYPE_HEADER_PROPERTY]) ||
				MailJmap.pgpRowIcon(email[MailJmap.CONTENT_TYPE_HEADER_PROPERTY]),
			flagged_icon: hasFlagged ? 'unread_flagged_small' : '',
			priority_icon: priority ? 'prio_' + priority : '',
			// no attachment-list preview block for Phase 1 (see class docblock) - but app.ts's
			// preview() unconditionally reads data.attachmentsBlock[0], so this must at
			// least exist as an array or clicking a row throws and the preview never loads
			attachmentsBlock: [],
			class: css.join(' '),
			icon: 'bug-fill',
			flags,
			status_icon,
			labelTags,
			emailTag: this.egw.preference('emailTag', 'mail') || 'onlyname',
			// non-empty only for the rare broken-server case above - MailApp.renderMessageInto()
			// (mail/js/app.ts) checks this to trigger repairAddressField() on demand, the same
			// way it already does for attachmentsBlock
			suspectAddressFields: suspectFields,
		};
	}

	/**
	 * On-demand repair for a From/To/Cc/Bcc field whose JMAP-provided address list looks broken
	 * (an entry with no usable email address, or a valid one with a mangled display name) - see
	 * email2row()'s suspectAddressFields and mail_ui::ajax_parseAddressList()'s docblock for the
	 * full story. Fetches the raw header text directly from the JMAP server (header:<field>,
	 * RFC 8621 4.1.3's default "Raw" form) and re-parses it server-side via the same
	 * Api\Mail::parseAddressList() the classic pre-JMAP code has always used.
	 *
	 * Note this can only repair what the server's raw header actually still contains - if the
	 * server itself already rewrote/re-encoded the header when storing the message (seen live
	 * against Stalwart for one particularly malformed sender), the "raw" value is that rewrite,
	 * not the true original wire bytes, and this can only do the best possible reconstruction
	 * from what's left (Api\Mail::parseAddressList()'s repair heuristic still meaningfully
	 * improves such cases even then, just not to 100% original fidelity).
	 *
	 * @param rowId
	 * @param field 'from'|'to'|'cc'|'bcc'
	 * @return null on any failure or if the server has nothing for that raw-header property -
	 *  caller keeps whatever (broken) list it already had rather than showing nothing
	 */
	async repairAddressField(rowId : string, field : 'from' | 'to' | 'cc' | 'bcc') : Promise<{ name? : string, email : string }[] | null>
	{
		try
		{
			const ref = this.messageReference(rowId);
			const token = await this.ensureToken(ref.profileID);
			if (!token)
			{
				return null;
			}
			// no explicit ":asRaw" suffix - RFC 8621 4.1.3 defaults an unqualified "header:name"
			// property to the Raw form already, and Stalwart echoes the property key back
			// canonicalized to this default form regardless of which explicit suffix was
			// requested - requesting the bare form here means the response key always matches
			// what we're looking for, on Stalwart and any other spec-compliant server alike.
			const property = `header:${field}`;
			// see rowAccountId()'s own docblock
			const args : any = {
				accountId: MailJmap.rowAccountId(token, ref.mailboxId),
				ids: [ref.emailId],
				properties: [property],
			};
			if (token.isLocal)
			{
				args.mailboxId = ref.mailboxId;
			}
			const [{emails}] = await this.clients[ref.profileID].requestMany((t) => ({
				emails: t.Email.get(args) as any,
			}));
			const raw = (emails.list || [])[0] && (emails.list || [])[0][property];
			if (!raw)
			{
				return null;
			}
			return await this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_parseAddressList', [raw]);
		}
		catch (e)
		{
			console.error('MailJmap.repairAddressField(): failed', e);
			return null;
		}
	}
}
