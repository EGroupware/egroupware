/**
 * mail - compose functions
 *
 * @link: https://www.egroupware.org
 * @author EGroupware GmbH [info@egroupware.org]
 * @copyright (c) 2013-2025 by EGroupware GmbH <info-AT-egroupware.org>
 * @package mail
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

import type {MailApp} from "./app";
import type {Et2Template} from "../../api/js/etemplate/Et2Template/Et2Template";
// IegwAppLocal/egw/egw_getFramework are ambient globals (declare global {} in
// egw_global.d.ts, unconditionally included via tsconfig's "**/*.d.ts") - no import
// needed or possible.
import {Et2Dialog} from "../../api/js/etemplate/Et2Dialog/Et2Dialog";
import {et2_widget} from "../../api/js/etemplate/et2_core_widget";
import type {JmapAttachment, JmapReplyContext} from "./jmap";
import {formatJmapAddress, isPreferenceOn, MailJmap} from "./jmap";
import {normalizeFormatBlock} from "../../api/js/etemplate/Et2HtmlArea/Et2HtmlAreaConfig";
import {sameOriginUrl} from "../../api/js/jsapi/egw_utils";

export class MailCompose
{
	// Mirror Api\Mail\Smime::TYPE_SIGN/TYPE_ENCRYPT/TYPE_SIGN_ENCRYPT's exact string values -
	// passed through to MailJmap.sendNewEmail()'s smimeType, ultimately reaching
	// JmapImap::smimeEncryptEmailProperties() unchanged, so these must stay byte-for-byte in sync.
	private static readonly SMIME_TYPE_SIGN = 'smime_sign';
	private static readonly SMIME_TYPE_ENCRYPT = 'smime_encrypt';
	private static readonly SMIME_TYPE_SIGN_ENCRYPT = 'smime_sign_encrypt';

	/**
	 * egw.loading_prompt() id for uploadStart()'s own Tier-3 (classic chunked, too-large-for-direct-
	 * JMAP-upload) path - ralf, 2026-11-04, live: "for the big attachment it looks broken, because
	 * nothing happens, until the upload is really complete" - Et2File's own per-file progress UI
	 * isn't visible in this compose layout, and a 240MB chunked upload can take a genuinely long
	 * time, so without this the popup looks frozen/unresponsive for its whole duration.
	 */
	private static readonly CHUNKED_UPLOAD_LOADING_PROMPT_ID = 'mail-compose-chunked-upload';

	protected app : MailApp;
	private et2 : Et2Template
	private autosaveInterval : number;

	/**
	 * Set for every popup MailApp.bootstrapComposePopup() creates (doc/ai/projects/
	 * mail-compose-jmap-migration.md, Step 10) - a clientSidePopup() compose never has a classic
	 * server-rendered content array behind it at all, so `from`/`sourceId` are passed in directly
	 * (there's no real navigation URL to read them back from - the popup's own document was never
	 * actually loaded from a URL, see egw_open.ts's clientSidePopup()).
	 *
	 * null for a popup MailApp.composeMessage() DIDN'T create this way - currently just
	 * mail_ui::ajax_view()'s composefromdraft redirect (a real page load, batch/forwardasattach's
	 * classic egw.openWithinWindow() path, and mailto:/vCard/filemanager entry points, all still
	 * out of this pass's scope) - isJmapMode falls back to the classic "&jmap=1" URL param for
	 * those (composefromdraft is the only one that still ever sets it, unconditionally since the
	 * "jmapCompose" testing toggle was removed - ralf: "it was only a temporary means for testing").
	 */
	private readonly explicitBootstrap : { from : string, sourceId : string, mode : string, part? : string } | null;

	private readonly isJmapMode : boolean;

	/**
	 * Public read-only mirror of isJmapMode - lets MailApp.setCompose() (called on this SAME
	 * window's own MailApp instance whenever another window merges something into an
	 * already-open compose popup via egw.openWithinWindow(), see mergeForwardAttachments()'s own
	 * docblock) decide whether this popup can accept a client-side-only merge instead of the
	 * classic appendix_data+submit() postback.
	 */
	public get isJmapModeActive() : boolean
	{
		return this.isJmapMode;
	}

	/**
	 * True for the duration of bootstrapCompose() (and everything it awaits) - guards
	 * submitOnChange()'s 'mailaccount' branch against a real race found live 2026-09-01:
	 * selectIdentityForRecipients() (called from bootstrapReply()/bootstrapComposeAsNew()) sets
	 * the mailaccount widget's value, which - like any other programmatic set_value() - fires a
	 * genuine 'change' event (Et2Select dispatches one regardless of whether the change was user-
	 * or code-driven), triggering this SAME submitOnChange() un-awaited, concurrently with
	 * bootstrap's own later mimeType/quote/signature setup. Both paths end up calling
	 * applySignatureForCurrentIdentity(), which writes into whichever body widget mimeType
	 * currently resolves to - whichever finishes last wins, so the side-effect path could clobber
	 * a correctly-quoted reply body with an empty-pristine, wrong-mimeType-targeted one (reported:
	 * "I got HTML for a plain-text original mail, while I should have gotten plain-text"). The
	 * bootstrap methods already handle identity/signature/mimeType/quote insertion coherently on
	 * their own - this flag simply skips the redundant, racy side-effect while one is in flight.
	 */
	private bootstrapping = false;

	/**
	 * Guards the "share as link instead of attach" conversion in currentEmailFields() (2026-09-03
	 * follow-up, ralf: a 3rd-party achelper hook reported ALL its attachments now being sent as
	 * links instead of real attachments, right after jmapEligible() stopped treating a non-'attach'
	 * filemode as a blocker). Investigated at length without finding a code bug in the conversion
	 * logic itself (it matches classic createMessage()'s own long-standing "filemode != attach ->
	 * link, never both" semantics exactly) - but couldn't rule out `filemode` resolving away from
	 * 'attach' at send time WITHOUT the user ever consciously choosing that in the UI (a
	 * hook-injected/cached/otherwise-unintended default) - previously harmless, since jmapEligible()
	 * unconditionally forced a full classic-postback fallback for ANY non-'attach' filemode,
	 * masking whatever value it actually was. Safe-by-construction fix: only ever convert to a
	 * share link when a REAL user interaction is behind the current filemode - set true only inside
	 * checkSharingFilemode()'s genuine onchange branch, or by warnAttachmentSizeLimit()'s own
	 * auto-switch (which is EGroupware's own deliberate choice, equivalent to a real user pick).
	 */
	private explicitShareModeChosen = false;

	/**
	 * bootstrapCompose()'s own promise (Promise.resolve() until setEtemplate() actually starts it) -
	 * 2026-09-03, root-causing the "attachments sometimes silently missing" investigation from the
	 * day before: bootstrapCompose() is deliberately fire-and-forget from setEtemplate() (`void
	 * this.bootstrapCompose()`), and NOTHING previously stopped submitAction()/saveAsDraft() from
	 * reading content.attachments before its own async carryForwardAttachments() call (a real
	 * network round trip) had actually finished populating it - if the user hits Send (or an
	 * explicit "Save as Draft" click, autosave's own 2-minute interval is in no realistic danger)
	 * before that completes, whatever's in content.attachments AT THAT MOMENT (still empty) is what
	 * gets sent/saved, silently. This isn't a genuine race in the nondeterministic-timing sense -
	 * multiple live attempts to catch bootstrap's OWN fetch/populate returning wrong data all came
	 * back correct; the actual bug is simply that nothing ever waited for it. Both submitAction()
	 * and saveAsDraft() now await this before reading current form state.
	 */
	private bootstrapPromise : Promise<void> = Promise.resolve();

	/**
	 * Set by MailApp.smimePassDialog()'s submit handler (public so that dialog, a sibling class,
	 * can reach it) - how long to remember the just-entered S/MIME passphrase for, read by
	 * trySendViaJmap() on the retry. Explicit, not the 'smime_pass_exp' preference: ralf, 2026-09-
	 * 01, "I have not seen the cache-timeout in the passphrase dialog been send to server-side,
	 * nor it been used there" - egw.set_preference()'s own jsonq() send can still be in flight when
	 * the very next request (this same retry) already needs the value.
	 */
	public smimePassExpMinutes? : number;

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 1 - the JMAP Email id of this compose
	 * session's own draft, once trySaveDraftViaJmap() has created one - passed back in as
	 * saveDraft()'s existingEmailId on the NEXT autosave/save so it updates that same draft in
	 * place instead of creating a new one on every autosave tick.
	 */
	private jmapDraftEmailId? : string;

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 4 - PLAIN-TEXT mode only: the exact
	 * decorated substring MailJmap.composeBodyWithSignature() last inserted into the body widget,
	 * tracked so a later identity switch (updateSignatureForIdentity()) can strip it back out by
	 * plain substring match before recomposing with the new identity's signature. Empty once
	 * nothing has been auto-inserted yet, or once it could no longer be located (the user edited
	 * around/inside it - left alone rather than guessed at, never silently duplicated).
	 *
	 * HTML mode does NOT use this - found live 2026-09-03 (ralf: "changing identity while composing
	 * an email doesn't remove the prior signature... just clicking in the message field already
	 * causes this") that TinyMCE re-serializes its own DOM on mere focus, no typing needed, which
	 * silently broke this exact substring match for the rich-text widget. HTML mode instead locates
	 * the inserted block via MailJmap.SIGNATURE_MARKER_ID (a real DOM element id, immune to that
	 * re-serialization) - see updateSignatureForIdentity()'s own docblock.
	 */
	private insertedSignatureBlock : string = '';
	private signaturePlacement : 'top' | 'below' | 'none' = 'below';

	/**
	 * ticket #126191 follow-up (Ingo, 2026-10-16): "edit as new"/draft-continuation
	 * (bootstrapComposeAsNew()) deliberately leaves a non-empty inherited body's own signature
	 * untouched and unmarked - inserting/marking a fresh one would duplicate whatever the original
	 * message already had (see that method's own docblock). That means the FIRST identity switch in
	 * such a session has neither a SIGNATURE_MARKER_ID (HTML) nor insertedSignatureBlock (plain
	 * text) to find - ralf's own call (2026-10-30): "open as new" should keep the body exactly
	 * as-is, but on a MANUAL identity switch, best-effort try to recognize and replace whatever
	 * signature is already there rather than just stacking a new one below it.
	 *
	 * "acc_id:ident_id" of the identity presumed to match whatever is currently sitting in the body
	 * unmarked - set once by bootstrapComposeAsNew() for a non-empty inherited body, consulted by
	 * updateSignatureForIdentity() only as a fallback when neither marker/tracked substring above is
	 * found. Never updated again afterward - once a switch successfully (or unsuccessfully) acts on
	 * it, any FURTHER switch either has a real marker to use instead (success) or has nothing better
	 * to fall back on anyway (failure - the body's own actual content never matched to begin with).
	 */
	private lastKnownSignatureIdentity : string | null = null;

	/**
	 * Set once by bootstrapReply() - kept so a later identity switch (updateSignatureForIdentity())
	 * still passes isReply through to composeBodyWithSignature() (the quoted body is already
	 * non-empty by then, so the "no leading blank line above a non-empty new-compose body" rule
	 * must not apply).
	 */
	private isReplyCompose : boolean = false;

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 4 - RFC 5322 threading headers (In-
	 * Reply-To/References) for a reply, set once by bootstrapReply() from MailJmap.fetchForReply()'s
	 * result and included in every currentEmailFields() call thereafter (send AND every
	 * save/autosave) - null for a plain new-message compose.
	 *
	 * threadTopic/threadIndex/listId (2026-09-09) - classic getReplyData()'s own Thread-Topic/
	 * Thread-Index/List-Id propagation (removed 2014 commit 2172fc769d), found missing here
	 * entirely: the JMAP-native reply path never requested/read them from the original message at
	 * all (ralf: "Does that mean they are lost when replying to a mail? ... it would be a real
	 * regression"). Reply-only, same as inReplyTo/references above - a forward starts a new thread
	 * from the recipient's perspective, matching why those two are already null for isForward.
	 */
	private replyThreadingHeaders : {
		inReplyTo : string[] | null, references : string[] | null,
		threadTopic : string | null, threadIndex : string | null, listId : string | null,
	} | null = null;

	/**
	 * Original message(s) to mark $answered/$forwarded once this compose successfully sends -
	 * this JMAP-native send path's own equivalent of classic mail_compose's server-side
	 * Send::send() unconditionally flagging the source message via Api\Mail::flagMessages()
	 * (mail/src/Send.php ~line 510-549). sendNewEmail() only ever creates+submits the NEW
	 * message - it never touches the message being replied to/forwarded at all, so that classic
	 * behaviour silently stopped happening once compose's send path went client-side-JMAP (found
	 * live 2026-09-09, ralf, relaying a tester report: "the icon showing an email was
	 * replied-to/forwarded is no longer shown ... in old mails it's still shown, only for newly
	 * answered ones" - old messages were flagged by the still-then-current classic path, new ones
	 * never are).
	 *
	 * Set once by bootstrapReply() (single reply/reply_all/reply_attachments/inline-forward) or
	 * accumulated by mergeForwardAttachments() (forwardasattach can be called more than once into
	 * an already-open compose popup, see that method's own docblock - hence the union, not a
	 * plain overwrite, and the Set-based de-dup). rowId strings, exactly what
	 * MailJmap.messageReference() parses - `forwarded` is true only for an actual forward
	 * (matches classic Send::send()'s own "forward implies answered too" behaviour: its
	 * flagMessages("forwarded", ...) call falls through to also set \Answered, on top of the
	 * unconditional flagMessages("answered", ...) call it already makes first).
	 */
	private sourceMessagesToFlag : {rowIds : string[], forwarded : boolean} | null = null;

	/**
	 * Cache of already-uploaded locally-staged attachments (uploadAttachmentsViaJmap()). Two
	 * distinct key shapes share this one map:
	 * - a classically-staged (VFS-attach) file's own tmp_name - a stable id for one staged file
	 *   across this whole compose session. Without this, EVERY autosave tick (and the final send
	 *   too, if it happens after at least one autosave) would re-fetch+re-upload the same file as a
	 *   brand-new JMAP blob (found live 2026-08-31, ralf: "the same [as inline images] is also true
	 *   for attachments, we need to cache their blobIds, to not upload them over and over again and
	 *   also use them for submission") - same reasoning as MailJmap's own inlineImageUploads cache.
	 * - "<sourceProfileID>:<blobId>-><targetProfileID>" for a carry-forward/direct-JMAP-upload
	 *   attachment RE-uploaded to a different account after an identity switch (ralf, 2026-08-31:
	 *   "the user is free to change the Identity after uploading attachments, in which case they
	 *   might be on the wrong server") - same "don't redo it on every autosave" reasoning, this time
	 *   for uploadAttachmentsViaJmap()'s own reuploadAttachmentForAccount() call. A carry-forward
	 *   entry whose jmapProfileID still matches the current target account never reaches this cache
	 *   at all - it's already a stable, permanent reference to the original message's own blob,
	 *   nothing to upload or remember.
	 */
	private uploadedAttachmentBlobs = new Map<string, JmapAttachment>();

	/**
	 * This account's own JMAP Core maxSizeUpload (RFC 8620 §2), best-effort prefetched once at
	 * bootstrap - see bootstrapCompose()'s own call site for why this can't just be awaited where
	 * it's used. Infinity (never block on this specific check alone) until resolved, or if it
	 * can't be read at all - exceedsHardLimit()'s own max_message_size_mb total check is the
	 * authoritative gate regardless; this is only a defense-in-depth per-file one on top of it.
	 */
	private cachedMaxSizeUploadBytes = Infinity;

	/** Base64 inflates raw bytes by exactly 4/3 - see exceedsHardLimit()'s own docblock. */
	private static readonly BASE64_INFLATION = 4 / 3;

	/**
	 * True if `newFileBytes`, combined with everything already attached, can no longer be sent as
	 * a real attachment at all - either this ONE file alone already exceeds the account's own
	 * advertised per-blob maxSizeUpload (cachedMaxSizeUploadBytes), or the TOTAL (converted to its
	 * base64-encoded-message equivalent size, since that - not the raw attachment bytes - is what
	 * max_message_size_mb and a real mail relay's own size limit actually measure) would exceed
	 * the admin's configured max_message_size_mb (attachments/config.xet, mail_compose::compose()'s
	 * own $content). uploadStart() uses this to decide, BEFORE any upload attempt, whether a file
	 * must be routed through the classic chunked-upload path instead of a direct JMAP blob upload -
	 * see that method's own docblock for why attempting the latter here is actively harmful, not
	 * just doomed (certain failure for Stalwart, a silent-truncation risk for the shim).
	 *
	 * Unlike warnAttachmentSizeLimit()'s own attachment_limit_mb soft threshold (a UX default the
	 * user can always override), exceeding THIS is a hard, genuine impossibility - uploadFinish()
	 * marks the resulting row `forcedLink` and recomputeFilemodeLock() keeps the filemode selector
	 * locked to 'link' for as long as it stays attached.
	 */
	private exceedsHardLimit(newFileBytes : number) : boolean
	{
		if (newFileBytes > this.cachedMaxSizeUploadBytes)
		{
			return true;
		}
		const content = this.et2.getArrayMgr('content');
		const maxMessageSizeMb = Number(content.getEntry('maxMessageSizeMb')) || 64;
		const existingBytes = MailCompose.totalAttachmentSizeMb(content.data.attachments || []) * 1024 * 1024;
		const encodedTotalBytes = (existingBytes + newFileBytes) * MailCompose.BASE64_INFLATION;
		return encodedTotalBytes > maxMessageSizeMb * 1024 * 1024;
	}

	/**
	 * Keep the (single, message-wide) filemode selector locked to 'link' for as long as ANY
	 * currently-attached file can never be sent as a real attachment at all (uploadFinish()'s own
	 * Tier-3 merge, marked `forcedLink` - see exceedsHardLimit()'s own docblock) - switching back
	 * to 'attach' for such a file is a guaranteed failure at send time, so the control itself is
	 * disabled rather than merely defaulted, unlike warnAttachmentSizeLimit()'s own soft-threshold
	 * auto-switch (still freely reversible there). Called after every attachment add/remove, so
	 * the lock also releases correctly once the oversized attachment itself is deleted.
	 */
	private recomputeFilemodeLock() : void
	{
		const content = this.et2.getArrayMgr('content');
		const locked = (content.data.attachments || []).some((a : any) => a?.forcedLink);
		const filemodeWidget : any = this.et2.getWidgetById('filemode');
		if (!filemodeWidget) return;
		if (locked)
		{
			if (filemodeWidget.get_value() !== 'link')
			{
				filemodeWidget.set_value('link');
				// set_value() fires no change event, but the onchange (checkSharingFilemode()) must run
				filemodeWidget.dispatchEvent(new Event('change'));
			}
			// EGroupware's own deliberate, non-reversible auto-switch counts as "explicitly chosen"
			// too - see explicitShareModeChosen's own docblock
			this.explicitShareModeChosen = true;
		}
		// NOT set_disabled() - Et2Widget's own docblock marks that method @deprecated precisely
		// because it conflates the two ("legacy had it"): it sets BOTH .disabled AND .hidden,
		// which made the selector vanish instead of just greying out (confirmed live 2026-11-04,
		// ralf: "we should ... set is to disabled, so the user still sees it, but cant change
		// it" - exactly what the modern, direct .disabled property setter alone does).
		filemodeWidget.disabled = locked;
	}

	/**
	 * Count of classic (non-JMAP) attachment uploads currently in flight - incremented per file in
	 * uploadStart(), reset to 0 once uploadFinish() fires for the batch. Found live 2026-09-03:
	 * clicking Send/Save-as-Draft while a large attachment was still uploading silently sent/saved
	 * the mail WITHOUT it, since the file only lands in content.attachments once uploadFinish()'s
	 * own postback (mail_compose::compose()'s uploadForCompose merge) comes back - there was no
	 * error, no attachment. waitForPendingUploads() gates submitAction()/saveAsDraft() on this,
	 * same "wait" pattern integrateSubmit() already uses for cross-app integration pickers.
	 */
	private pendingAttachmentUploads = 0;
	private pendingUploadWaiters : Array<() => void> = [];

	private waitForPendingUploads() : Promise<void>
	{
		if(this.pendingAttachmentUploads <= 0)
		{
			return Promise.resolve();
		}
		return new Promise<void>((resolve) => { this.pendingUploadWaiters.push(resolve); });
	}

	private resolvePendingUploadWaiters() : void
	{
		const waiters = this.pendingUploadWaiters;
		this.pendingUploadWaiters = [];
		waiters.forEach((resolve) => resolve());
	}

	get egw() : IegwAppLocal
	{
		return this.app.egw;
	}

	constructor(mail : MailApp, explicitBootstrap? : { from : string, sourceId : string, mode : string, part? : string })
	{
		this.app = mail;
		this.explicitBootstrap = explicitBootstrap || null;
		this.isJmapMode = explicitBootstrap ? true : new URLSearchParams(window.location.search).get('jmap') === '1';

		this.handleEtemplateClear = this.handleEtemplateClear.bind(this);
	}

	destroy()
	{
		this.app = null;
		this.et2.getInstanceManager().DOMContainer.removeEventListener("clear", this.handleEtemplateClear);
		this.et2 = null;
	}
	keepFromExpander=false;

	setEtemplate(et2 : Et2Template)
	{
		this.et2 = et2;
		this.et2.getInstanceManager().DOMContainer.addEventListener("clear", this.handleEtemplateClear, {once: true});

		// Set autosaving interval to 2 minutes for compose message
		this.autosaveInterval = window.setInterval(() =>
		{
			if(document.querySelector('.ms-editor-wrap') === null)
			{
				void this.saveAsDraft(null, 'autosaving');
			}
		}, 120000);

		this.bootstrapPromise = this.bootstrapCompose();
	}

	private handleEtemplateClear(event)
	{
		this.et2 = null;
		clearInterval(this.autosaveInterval);
	}

	/**
	 * Visible attachment box in compose dialog as soon as the file starts to upload.
	 *
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 2/3 follow-up (ralf, 2026-08-31: "yes,
	 * go ahead with (a) for both backends") - in JMAP mode, a newly selected/dropped file must
	 * NEVER go through the classic chunked upload into EGroupware's own temp storage at all: that
	 * flow only ever becomes usable again after a postback merges it into
	 * content['attachments']/$request->preserv (mail_compose.inc.php), and that same postback
	 * (this.et2.getInstanceManager().submit(), see uploadFinish()'s old code) is what was found
	 * live to silently reset unsent body/mimeType edits by re-running bootstrapReply() from
	 * scratch.
	 *
	 * The `<file>` XET tag is pre-processed into `<et2-file>` (the MODERN Et2File.ts custom
	 * element, NOT the legacy et2_widget_file.ts class an earlier version of this fix was wrongly
	 * written against - found live 2026-08-31 via the browser's own network-request initiator
	 * stack, which pointed straight at Et2File.ts). Et2File.resumableFileAdded() fires this once
	 * PER FILE via a cancelable "et2-add" CustomEvent (`event.detail` is that file's own FileInfo,
	 * `.file` the native browser File) - calling `event.preventDefault()` here makes it call
	 * `file.cancel()` right after, before ever reaching `resumable.upload()`. Each canceled file is
	 * instead handed to uploadLocalAttachmentViaJmap(), which uploads the raw browser File straight
	 * to wherever it actually needs to end up (Stalwart directly for a real-JMAP account,
	 * Api\Mail\Jmap\Imap::upload() for the shim - same jam-client uploadBlob() primitive
	 * resolveOutgoingInlineImages() already uses for inline images).
	 *
	 * ralf, 2026-11-04 (a real huge-attachment report: our own upload went straight to Stalwart
	 * with no chance to intercept, AND the shim hit the exact same symptom for an unrelated reason):
	 * that single-shot direct-to-blob upload is only safe for a file comfortably under BOTH the
	 * account's own advertised maxSizeUpload and the admin's configured max_message_size_mb total -
	 * exceedsHardLimit() decides this SYNCHRONOUSLY (a cancelable event's preventDefault() has no
	 * effect once called after an await, so this can't be an async decision - see
	 * cachedMaxSizeUploadBytes's own docblock for why its half of the check is pre-fetched). An
	 * oversized file is left un-canceled instead, falling through to the classic chunked-upload
	 * `else` branch below exactly like non-JMAP-mode compose always does - uploadFinish() merges
	 * the result without ever submitting a postback once it completes, see its own docblock.
	 */
	uploadStart(event? : CustomEvent) : void
	{
		const boxAttachment = this.et2.getWidgetById('attachments');
		if (boxAttachment)
		{
			const groupbox = boxAttachment.getParent();
			if (groupbox) groupbox.set_disabled(false);
		}
		if (this.isJmapMode && event)
		{
			const file : File = (event.detail as any)?.file;
			if (file && !this.exceedsHardLimit(file.size))
			{
				event.preventDefault();
				void this.uploadLocalAttachmentViaJmap(file);
				return;
			}
			if (file)
			{
				// Tier 3: left un-canceled above, falling through to the classic chunked upload
				// below - see this method's own docblock. Idempotent if several large files are
				// queued at once (loading_prompt() itself no-ops a repeat show of the same id) -
				// uploadFinish() hides it once the whole batch completes.
				this.egw.loading_prompt(MailCompose.CHUNKED_UPLOAD_LOADING_PROMPT_ID, true,
					this.egw.lang('Upload in progress...'));
			}
		}
		this.pendingAttachmentUploads++;
	}

	/**
	 * Upload one genuinely new, locally-selected file straight to its JMAP blob store (see
	 * uploadStart()'s own docblock) and merge the result into the compose - carryForwardAttachments()
	 * already builds the row + un-hides the attachments UI from exactly this {blobId,name,type,size}
	 * shape (Step 4's carry-forward slice), and MailJmap.uploadAttachment()'s own return shape
	 * matches it directly, so no adapter is needed here.
	 */
	private async uploadLocalAttachmentViaJmap(file : File) : Promise<void>
	{
		const profileID = this.currentProfileID();
		try
		{
			const uploaded = await this.app.jmap.uploadAttachment(profileID, file, file.name, file.type || 'application/octet-stream');
			this.carryForwardAttachments([uploaded], profileID);
		}
		catch (e)
		{
			this.egw.message(e?.message || this.egw.lang('Failed to upload attachment %1', file.name), 'error');
		}
	}

	/**
	 * Send names of uploaded files (again) to server, to process them: either copy to vfs or ask overwrite/rename
	 *
	 * @param {event object} _event
	 * @param {string} _file_count
	 * @param {string} _path [_path=current directory] Where the file is uploaded to.
	 */
	uploadFinish(_event, _file_count, _path)
	{
		this.pendingAttachmentUploads = 0;
		this.resolvePendingUploadWaiters();
		// no-ops if uploadStart() never showed it (a small direct-to-JMAP-blob upload, or classic
		// non-JMAP compose, neither of which sets this) - see its own docblock
		this.egw.loading_prompt(MailCompose.CHUNKED_UPLOAD_LOADING_PROMPT_ID, false);
		// path is probably not needed when uploading for file; maybe it is when from vfs
		if(typeof _path == 'undefined')
		{
			//_path = this.get_path();
		}
		const uploaded : Record<string, any> = _event.data.getValue() || {};
		if (_file_count && Object.keys(uploaded).length > 0)
		{
			if (this.isJmapMode)
			{
				// uploadStart()'s own Tier-3 fallthrough: these files were too large for a direct
				// JMAP blob upload (or risked silent truncation on the shim), so they were routed
				// through Et2File's own normal classic chunked upload instead, straight to the
				// server's temp storage - same mechanism classic (non-JMAP) compose always uses. A
				// classic postback (this.et2.getInstanceManager().submit(), the ELSE branch below)
				// is never safe in JMAP mode though - it resets unsent body/mimeType edits (see
				// uploadStart()'s own original docblock) - so merge client-side instead, exactly
				// like every other JMAP-mode attachment path (carryForwardAttachments()/vfsUpload()/
				// applyPresetFiles()) already does. _getAttachmentLinks() already knows how to share
				// a plain tmp_name straight from temp storage, same as a genuine classic upload - no
				// VFS/JMAP-blob detour needed. `info.file` is the ORIGINAL browser File object
				// (Et2File.ts's own resumableFileComplete() keeps it on the value it builds) - its
				// `.size` is the only piece the server's own per-chunk response doesn't carry back.
				// `forcedLink` marks the row so recomputeFilemodeLock() keeps 'link' enforced for as
				// long as it stays attached - sending it any other way is a guaranteed failure.
				const names = Object.values(uploaded).map((info : any) => info?.name || info?.file?.name).filter(Boolean);
				this.mergeAttachmentEntries(Object.entries(uploaded).map(([tempName, info] : [string, any]) => ({
					tmp_name: tempName,
					name: info?.name || info?.file?.name || tempName,
					type: info?.type || info?.file?.type || 'application/octet-stream',
					size: info?.file?.size ?? 0,
					filemode_icon: 'link',
					filemode_title: '',
					forcedLink: true,
				})), true);
				// With multiple="true" the widget keeps every file it ever uploaded, and its value
				// is what the next batch reads above. From here on content.attachments owns these
				// files (deleteAttachment() removes them only there), so empty the widget - or the
				// next oversized upload would merge all of them again.
				_event.data.value = {};
				this.recomputeFilemodeLock();
				this.addAttachmentPlaceholder();
				if (names.length)
				{
					this.egw.message(this.egw.lang(
						'%1 is too large for the mail server to accept as a real attachment - sent as a download link instead',
						names.join(', ')), 'warning');
				}
				return;
			}
			this.addAttachmentPlaceholder();
			this.et2.getInstanceManager().submit();
		}
	}

	/**
	 * Tracker #130341 (Birgit, live): the placeholder's own legend was a hardcoded, untranslated
	 * "Download attachments" for ANY non-'attach' filemode alike (link/share_ro/share_rw) - a
	 * Writable or Readonly share still showed "Download attachments" above the attachment list,
	 * which read as though the share had silently been turned into a mere download link (the
	 * actual share-link generation was unaffected - see the uploadAttachmentsViaJmap() fix just
	 * above for the real bug behind that report). Now uses the same, already-translated label the
	 * filemode dropdown itself shows (checkSharingFilemode()'s own warning dialog already reads
	 * `select_options` the same way for its mode_label).
	 *
	 * Since the legend now depends on the currently selected mode, a stale block left over from a
	 * PREVIOUS mode (checkSharingFilemode() calls this again on every filemode change) is replaced
	 * in place rather than left behind alongside a fresh one for the new mode - matching the same
	 * `<fieldset class="attachments mceNonEditable"` prefix match
	 * Compose::buildAttachmentLinksBody() (mail/src/Compose.php) uses server-side to splice in the
	 * real share links at send time, so that replacement is unaffected either way.
	 */
	addAttachmentPlaceholder()
	{
		if (this.et2.getArrayMgr("content").getEntry("is_html"))
		{
			const email = this.et2.getWidgetById("mail_htmltext");
			const attach_type = this.et2.getWidgetById("filemode");
			if (!email || !attach_type || attach_type.getValue() === "attach")
			{
				return;
			}
			const mode = attach_type.getValue();
			const mode_label = attach_type.select_options?.filter((option) => option.value == mode)[0]?.label ||
				this.egw.lang('Download attachments');
			const placeholder = '<fieldset class="attachments mceNonEditable"><legend>' + mode_label + '</legend>' +
				this.egw.lang('Attachments') + '</fieldset>';

			const body = email.getValue();
			if (body.includes(placeholder))
			{
				return;
			}
			const stale_block = /<fieldset class="attachments mceNonEditable">[\s\S]*?<\/fieldset>/;
			if (stale_block.test(body))
			{
				email.set_value(body.replace(stale_block, placeholder));
			}
			else
			{
				email.editor.execCommand('mceInsertContent', false, placeholder);
			}
		}
	}

	/**
	 * Upload for compose (VFS)
	 *
	 * @param {egw object} _egw
	 * @param {widget object} _widget
	 * @param {window object} _window
	 */
	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 2/3 follow-up (ralf, 2026-08-31: "the
	 * VFS attachments are the biggest showstopper now for our testers") - in JMAP mode, a
	 * VFS-selected file NEVER goes through the classic postback at all, matching the paperclip/DND
	 * attachment path's own reasoning (that postback was found to silently discard unsent body/
	 * mimeType edits). Unlike a locally-picked file, nothing is uploaded/fetched HERE at all - a
	 * bare `jmapVfsPath` marker entry is merged in immediately (mergeAttachmentEntries(), same tail
	 * carryForwardAttachments() uses), and uploadAttachmentsViaJmap() resolves it for whichever
	 * account actually ends up sending, at send/save time - see its own docblock for why (ralf:
	 * "for the shim it would be better to leave the attachment on the EGroupware server... no
	 * round-trip via the client", vs. real-JMAP which has no VFS concept and needs a real upload).
	 * `_widget.selectedResults` (SearchMixin's own live selection state, each element's `.value` a
	 * full FileInfo) is used for name/mime - `_widget.getValue()`'s own reduced value only ever
	 * keeps the bare paths (Et2VfsSelectDialog's own searchResultSelected() override).
	 */
	vfsUpload(_egw, _widget, _window)
	{
		if (!_widget || Object.keys(_widget).length === 0) return;
		const paths : string[] = _widget.getValue() || [];
		if (!paths.length) return;
		if (!this.isJmapMode)
		{
			this.addAttachmentPlaceholder();
			this.et2.getInstanceManager().submit();
			return;
		}
		const infoByPath = new Map<string, any>((_widget.selectedResults || [])
			.map((el : any) => [el.value?.path, el.value])
			.filter(([path] : [string, any]) => !!path));
		this.mergeAttachmentEntries(paths.map((path) =>
		{
			const info = infoByPath.get(path);
			return {
				tmp_name: 'vfs:' + path,
				jmapVfsPath: path,
				name: info?.label || path.split('/').pop() || path,
				type: info?.mime || 'application/octet-stream',
				size: 0,
				filemode_icon: 'attach',
				filemode_title: '',
			};
		}));
	}

	/**
	 * Apply a caller-chosen "send files as" mode (filemanager's Download link / Readonly share /
	 * Writable share actions, via composeWithPreset({filemode}) for a fresh popup or
	 * MailApp.setCompose()'s own confirmed yes/no question for an already-open one) the way a real
	 * user pick through the widget counts: currentEmailFields() only ever converts attachments
	 * into share links when `explicitShareModeChosen` is set (see its docblock), and a
	 * programmatic set_value() does NOT set it - checkSharingFilemode()'s genuine-onchange branch
	 * never sees a node for it (found live 2026-09-10: widget said "link", the send would still
	 * have attached the files). The user picked the mode in the other app and, for an open popup,
	 * confirmed it - that is the explicit choice. Also runs checkSharingFilemode()'s load-time
	 * variant so the expiration/password fields follow the mode, without its extra alert.
	 *
	 * @param filemode 'attach' | 'link' | 'share_ro' | 'share_rw'
	 */
	public applyPresetFilemode(filemode : string) : void
	{
		const widget = this.et2?.getWidgetById('filemode');
		if (!filemode || !widget) return;
		if (widget.get_value() !== filemode)
		{
			widget.set_value(filemode);
		}
		this.checkSharingFilemode(undefined, widget);
		// checkSharingFilemode() may have downgraded share_rw without EPL - read back the value
		this.explicitShareModeChosen = widget.get_value() !== 'attach';
	}

	/**
	 * Strip the "vfs://default" url prefix a preset file path may carry, leaving the bare absolute
	 * VFS path the jmapVfsPath marker rows (and everything consuming them) work with.
	 */
	public static vfsPathFromPreset(path : string) : string
	{
		return String(path || '').replace(/^vfs:\/\/default(?=\/)/, '');
	}

	/**
	 * Apply a client-side-only compose bootstrap's own preset VFS-attachment files (addressbook
	 * vCard-attach, filemanager "mail selected files" - doc/ai/projects/mail-compose-jmap-
	 * migration.md, Step 10) - same bare `jmapVfsPath` marker shape vfsUpload() itself builds for
	 * an already-open popup's own picker widget. Deliberately reuses mergeAttachmentEntries()
	 * rather than folding these into the popup's own INITIAL content: found live 2026-09-07 that a
	 * bare initial-content merge leaves the attachments block's own disabled/collapsed widget state
	 * stuck (exactly the bug mergeAttachmentEntries()'s own UI-visibility fix exists for on the
	 * "reuse an existing popup" path) - only calling it, post-load, actually shows the row.
	 *
	 * @param files {path, name, type}[]
	 */
	public applyPresetFiles(files : { path : string, name : string, type : string }[]) : void
	{
		if (!files.length) return;
		this.mergeAttachmentEntries(files.map((f) => ({
			tmp_name: 'vfs:' + f.path,
			// a bare absolute VFS path ("/home/asig/x.pdf"), never the "vfs://default/..." url the
			// classic preset[file] params carry (filemanager, addressbook, mail re-attach and 3rd-party
			// callers all build that one): every consumer of the marker prepends the prefix itself
			// (Compose::resolveJmapAttachmentsToFiles() Vfs::PREFIX, displayUploadedFile()'s and
			// uploadVfsAttachment()'s webdav.php url) - the url form died at send time with
			// "Filename 'vfs://default/...' is not an absolute path!" (found live 2026-09-10)
			jmapVfsPath: MailCompose.vfsPathFromPreset(f.path),
			name: f.name || f.path.split('/').pop() || f.path,
			type: f.type || 'application/octet-stream',
			size: 0,
			filemode_icon: 'attach',
			filemode_title: '',
		})));
	}

	/**
	 * Apply a client-side-only compose bootstrap's own preset attachment CONTENT (calendar's own
	 * meeting-invite .ics - doc/ai/projects/mail-compose-jmap-migration.md, Step 10) - unlike
	 * applyPresetFiles()'s bare VFS-path reference, there is genuinely nothing server-side left to
	 * reference here (the .ics is generated fresh per compose, never staged anywhere), so this
	 * uploads it as a real JMAP blob immediately and merges it via carryForwardAttachments() - the
	 * same jmapBlobId-tagged shape a reply's own carried-forward attachments already use, not
	 * applyPresetFiles()'s deferred jmapVfsPath marker.
	 *
	 * NOT used any more by mail's own REST API (ApiHandler::prepareAttachments()) for a
	 * REST-uploaded attachment - that one DOES have something to reference (its local server temp
	 * file, addressable via GET /mail/attachments/<token>), so it uses applyPresetAttachmentUrls()
	 * instead (below): a real-world attachment inlined here as base64 made the preset - which
	 * travels a server push and then a browser form-POST back to compose.php - large enough to
	 * risk silent truncation somewhere along that path (found live, tickets #125601/#125621, a
	 * customer's 128KB PDF attachment).
	 *
	 * @param files {name, type, content}[] - content is base64-encoded, since this needs to round-
	 *  trip arbitrary binary safely (calendar's .ics is text, but this function doesn't assume that)
	 */
	public async applyPresetAttachmentContent(files : { name : string, type : string, content : string }[]) : Promise<void>
	{
		if (!files.length) return;
		const profileID = this.currentProfileID();
		const uploaded = await Promise.all(files.map((f) =>
		{
			const bytes = Uint8Array.from(atob(f.content), c => c.charCodeAt(0));
			const blob = new Blob([bytes], {type: f.type});
			return this.app.jmap.uploadAttachment(profileID, blob, f.name, f.type);
		}));
		this.carryForwardAttachments(uploaded, profileID);
	}

	/**
	 * Apply a client-side-only compose bootstrap's own preset attachment REFERENCE (mail's own
	 * REST API - ApiHandler::prepareAttachments()'s $compose=true branch, tickets #125601/#125621):
	 * an attachment uploaded via POST /mail/attachments/ and then referenced to open a compose
	 * window. Unlike applyPresetAttachmentContent()'s calendar-.ics case, this one's bytes DO still
	 * exist server-side (ApiHandler::get()'s own GET /mail/attachments/<token> branch serves them
	 * back), so the preset only needs to carry the (small) url/name/type/size - this fetches the
	 * bytes itself and uploads them as a real JMAP blob, same as applyPresetAttachmentContent()
	 * and a user's own drag-and-drop attach both already do, merging via carryForwardAttachments().
	 *
	 * Same-origin fetch() rides the popup's own session cookie, no separate auth needed - this
	 * function only ever runs inside an already-authenticated compose popup.
	 *
	 * @param refs {name, type, url, size}[] - url is a fully-qualified, fetchable URL built by
	 *  prepareAttachments() (Api\Framework::getUrl(Api\Framework::link('/groupdav.php'.$attachment)))
	 *  from the token ApiHandler::storeAttachment() returned - NOT that bare token path itself
	 *  (eg. "/mail/attachments/report.pdf--abc123..."), which is only a server-side matching
	 *  pattern and doesn't route through the REST dispatch at all when fetched directly (found
	 *  live 2026-09-29: landed on the site root instead of groupdav.php, returning unrelated content).
	 *  Re-based onto this page's own location.origin via sameOriginUrl() before fetching - found
	 *  live via ticket #125621 that the server's own scheme-guessing (config_webserver_url is
	 *  commonly just a bare path, so Api\Framework::getUrl() has to infer scheme/host from request
	 *  headers) can come back `http:` under some reverse-proxy setups even though this popup itself
	 *  loaded over `https:`, which the browser then silently blocks as mixed content - see
	 *  sameOriginUrl()'s own docblock.
	 */
	public async applyPresetAttachmentUrls(refs : { name : string, type : string, url : string, size : number }[]) : Promise<void>
	{
		if (!refs.length) return;
		const profileID = this.currentProfileID();
		const uploaded = await Promise.all(refs.map(async(r) =>
		{
			const response = await fetch(sameOriginUrl(r.url), {credentials: 'same-origin'});
			if (!response.ok)
			{
				throw new Error(`Fetching attachment '${r.name}' (${r.url}) failed: ${response.status} ${response.statusText}`);
			}
			const blob = await response.blob();
			return this.app.jmap.uploadAttachment(profileID, blob, r.name, r.type);
		}));
		this.carryForwardAttachments(uploaded, profileID);
	}

	/**
	 * Apply a client-side-only compose bootstrap's own preset body snippet (filemanager "share
	 * link", calendar's own meeting-invite description - doc/ai/projects/mail-compose-jmap-
	 * migration.md, Step 10) - PREPENDED to the current body widget's value, mirroring classic
	 * mergePresetBody()'s own `$preset['body'].$content['body']` ordering (preset content above,
	 * signature below - class.mail_compose.inc.php's own docblock: "if we preset the body, we
	 * always want the signature below"). Must run AFTER bootstrapSignature() has already inserted
	 * the signature (initial content's own `body`/`mail_htmltext` key is never read for a blank
	 * compose bootstrapped this way at all - only bootstrapSignature()'s own direct widget
	 * set_value() populates it - found live 2026-09-07 trying the (silently no-op) initial-content
	 * route first, same class of bug applyPresetFiles() hit for attachments).
	 *
	 * @param body the preset body - html if `sourceMimeType` is 'html' (filemanager's own share-link
	 *  snippet already is, and also forces the whole compose into html mode via preset.mimeType, so
	 *  this is always the matching case for that caller), otherwise plain text
	 * @param sourceMimeType 'plain' | 'html', default 'html' (matches every caller before
	 *  calendar's own plain-text event description) - converted to html (mirroring classic
	 *  mergePresetBody()'s own Mail\Html::convertTextToHtml(Api\Html::htmlspecialchars(...)) pair)
	 *  only when the compose is ACTUALLY in html mode and the source isn't already; the reverse
	 *  (html source, plain-mode compose) isn't needed by any current caller and is left unconverted
	 */
	public applyPresetBody(body : string, sourceMimeType : 'plain' | 'html' = 'html') : void
	{
		const widget = this.currentBodyWidget();
		if (!widget) return;
		const isHtmlMode = this.et2.getWidgetById('mimeType')?.get_value() !== false;
		const html = (isHtmlMode && sourceMimeType === 'plain') ?
			this.egw.htmlspecialchars(body).replace(/\r\n|\r|\n/g, '<br>\n') : body;
		widget.set_value(html + (widget.get_value() || ''));
	}

	/**
	 * Check sharing mode and disable not available options
	 *
	 * @param {Node} _node
	 * @param {et2_widget} _widget can be omitted to get 'filemode' widget from et2
	 */
	checkSharingFilemode(_node, _widget?)
	{
		if (!this.et2 || this.et2.getArrayMgr('content').getEntry('no_griddata')) return;
		if (!_widget) _widget = this.et2.getWidgetById('filemode');

		const extended_settings = _widget.get_value() != 'attach' && this.egw.app('stylite');
		this.et2.getWidgetById('expiration').set_readonly(!extended_settings);
		this.et2.getWidgetById('password').set_readonly(!extended_settings);
		this.et2.getWidgetById('password').set_suggest(!extended_settings ? 0 : 8);

		if (_widget.get_value() == 'share_rw' && !this.egw.app('stylite'))
		{
			this.egw.message(this.egw.lang('Writable sharing requires EPL version!'), 'info');
			_widget.set_value('share_ro');
		}

		if (typeof _node != 'undefined')
		{
			// real onchange (a genuine user click, not the load-time call with _node omitted) -
			// see explicitShareModeChosen's own docblock
			this.explicitShareModeChosen = true;
			const mode = _widget.get_value();
			const mode_label = _widget.select_options.filter(option => option.value == mode)[0]?.label;
			void Et2Dialog.alert(this.egw.lang('Be aware that all attachments will be sent as %1!', mode_label),
				this.egw.lang('Filemode has been switched to %1', mode_label),
				Et2Dialog.WARNING_MESSAGE);
			const content = this.et2.getArrayMgr('content');
			const attachments = this.et2.getWidgetById('attachments');
			for (const i in content.data.attachments)
			{
				if (content.data.attachments[i] == null)
				{
					content.data.attachments.splice(i,1);
					continue;
				}
				content.data.attachments[i]['filemode_icon'] = !content.data.attachments[i]['is_dir'] &&
				(mode == 'share_rw' || mode == 'share_ro') ? 'link' : mode;
			}
			this.et2.setArrayMgr('content', content);
			attachments.set_value({content:content.data.attachments});
			// see _wireAttachmentDeleteHandlers()'s own docblock - set_value() above rebuilds
			// every row from scratch, silently unwiring each delete button's own click handler
			this._wireAttachmentDeleteHandlers();
		}
		this.addAttachmentPlaceholder();
	}

	/**
	 * Submit on change (VFS)
	 *
	 * @param {egw object} _egw
	 * @param {widget object} _widget
	 */
	submitOnChange(_egw, _widget)
	{
		if (_widget && Object.keys(_widget).length > 0)
		{
			const widgetId = typeof _widget.id !== 'undefined' ? _widget.id : undefined;
			// doc/ai/projects/mail-compose-jmap-migration.md, Step 4 - identity switch handled
			// entirely client-side when the JMAP toggle is on (MailJmap.getIdentities()/
			// composeBodyWithSignature()), no server round-trip at all - mail_compose::compose()'s
			// own "$jmapModeNewCompose" guard already skips server-side signature pre-fill for
			// this same case, so there's nothing stale server-side to fight with here either way.
			if (widgetId === 'mailaccount' && this.isJmapMode)
			{
				// bootstrapping guard - see its own docblock (a real race, not just belt-and-suspenders)
				if (!this.bootstrapping) void this.updateSignatureForIdentity();
				return;
			}
			// doc/ai/projects/mail-compose-jmap-migration.md, Step 4 (ralf, 2026-08-31: "I think
			// we want the server-side roundtrip to go away") - the classic full postback below was
			// actively DESTRUCTIVE for a JMAP-mode reply/forward specifically: the reload re-runs
			// bootstrapReply() from scratch (same URL, still "&jmap=1&from=reply&id=..."), which
			// resets mimeType back to the ORIGINAL message's own mimeType, silently discarding the
			// user's own toggle (found live 2026-08-31).
			if (widgetId === 'mimeType' && this.isJmapMode)
			{
				this.switchMimeTypeClientSide(!!_widget.getValue());
				return;
			}
			switch (widgetId)
			{
				case 'mimeType':
					this.et2.getInstanceManager().submit();
					break;
				default:
					if (Object.keys(_widget.getValue() || {}).length > 0)
					{
						this.et2.getInstanceManager().submit();
					}
			}
		}
	}

	/**
	 * Last HTML<->plain conversion this popup did (switchMimeTypeClientSide()) - "before" is the
	 * body right before that conversion ran, "after" is what it produced. Lets toggling straight
	 * back restore the ORIGINAL content instead of running a second, lossy conversion on top of
	 * an already-degraded result (ralf, 2026-08-31: "if I'm not happy with the conversion... [and
	 * toggle back] instead another conversion makes it even worse, so we should store the state
	 * before and after... check the text has not changed, and simply return the version before").
	 * Cleared (or replaced) the moment the CURRENT body no longer matches `after` - the user
	 * edited since converting, so there's nothing meaningful left to "undo" back to.
	 */
	private lastMimeTypeConversion : {before : string, after : string} | null = null;

	/**
	 * JMAP-mode HTML/plain mimeType toggle (submitOnChange()'s own early-return above) - converts
	 * the CURRENT body and swaps which container is visible, entirely client-side. Reusing
	 * MailJmap.htmlToPlainText() (html-to-text npm package) for HTML->plain; plain->HTML is a
	 * simple `<pre>`-wrapped, escaped roundtrip - good enough to switch back and forth without
	 * losing content, not a polished HTML authoring experience (nobody switches TO plain text
	 * and then back expecting rich formatting to reappear either way, outside the "undo" case
	 * lastMimeTypeConversion already covers).
	 *
	 * Public (not just submitOnChange()'s own caller): MailApp.togglePgpEncrypt() (app.ts) also
	 * calls this directly via the `compose` getter to force plain-text before a PGP encrypt -
	 * that code used to fall back to a full `getInstanceManager().submit()` reload, which hung
	 * forever showing the loading spinner once compose stopped registering a postback menuaction
	 * (mail_compose::compose() removed, doc/ai/projects/mail-compose-jmap-migration.md Step 10).
	 */
	switchMimeTypeClientSide(toHtml : boolean) : void
	{
		const fromWidget = this.et2.getWidgetById(toHtml ? 'mail_plaintext' : 'mail_htmltext');
		const toWidget = this.et2.getWidgetById(toHtml ? 'mail_htmltext' : 'mail_plaintext');
		const currentBody = String(fromWidget?.get_value() ?? '');

		let newBody : string;
		if (this.lastMimeTypeConversion?.after === currentBody)
		{
			newBody = this.lastMimeTypeConversion.before;
			this.lastMimeTypeConversion = null;
		}
		else
		{
			newBody = toHtml
				? '<pre>' + MailJmap.escapeHtml(currentBody) + '</pre>'
				: MailJmap.htmlToPlainText(currentBody);
			this.lastMimeTypeConversion = {before: currentBody, after: newBody};
		}
		toWidget?.set_value(newBody);
		this.syncMimeTypeContainers(toHtml);
	}

	/**
	 * Toggle which body container (HTML editor vs. plain textarea) is actually VISIBLE - normally
	 * driven by the is_plain/is_html content flags, but those are one-shot expression bindings
	 * only re-evaluated on a fresh server render (same non-reactivity already seen elsewhere in
	 * this file), so any programmatic `mimeType` widget change (a real user toggle via
	 * switchMimeTypeClientSide() above, or a bootstrap* method's own `set_value()` - which does
	 * NOT fire the onchange switchMimeTypeClientSide() is normally wired to) needs to call this
	 * explicitly. Found live 2026-09-03 fixing "reply to a plain-text mail always opens as HTML,
	 * ignoring the reply-format preference": bootstrapReply()/bootstrapComposeAsNew() already set
	 * the mimeType WIDGET correctly, and the quoted body WAS correctly written into the right
	 * (plain-text) body widget - just never actually shown, since nothing told the containers to
	 * swap. Invisible until then because mimeType was ALWAYS wrongly 'html' before that fix
	 * (MailJmap.fetchForReply()'s own bug, see its docblock), matching the default-visible
	 * container - this desync could never actually manifest until a reply was capable of
	 * genuinely resolving to plain text at all.
	 *
	 * mail_htmltext sits inside an `<et2-ai>` wrapper (2 levels to the actual
	 * mailComposeHtmlContainer box), mail_plaintext doesn't (1 level) - walk up by class name
	 * instead of a hardcoded depth so this doesn't silently break if either wrapping ever changes.
	 */
	private syncMimeTypeContainers(toHtml : boolean) : void
	{
		const findContainer = (widgetId : string, className : string) : any =>
		{
			let widget : any = this.et2.getWidgetById(widgetId);
			while (widget && !widget.getDOMNode?.()?.classList?.contains(className))
			{
				widget = widget.getParent?.();
			}
			return widget;
		};
		findContainer('mail_htmltext', 'mailComposeHtmlContainer')?.set_disabled(!toHtml);
		findContainer('mail_plaintext', 'mailComposeTextContainer')?.set_disabled(toHtml);
	}

	/**
	 * Show/hide all elements matching selector - several compose header rows (Cc/Bcc/Folder/Reply-to/From)
	 * are toggled by class rather than through their own widget, see fieldExpanderInit()/fieldExpander().
	 *
	 * These rows are real <tr> elements with a stylesheet rule hiding them by default
	 * (app.less: "tr.mailComposeCc, ... { display: none; }") - clearing the inline style isn't
	 * enough to show them again (falls straight back to that rule), so "table-row" is set explicitly,
	 * matching what jQuery's .show() used to resolve to for a <tr>.
	 */
	private toggleRowVisibility(selector : string, show : boolean) : void
	{
		document.querySelectorAll(selector).forEach((el : HTMLElement) => el.style.display = show ? 'table-row' : 'none');
	}

	/**
	 * Set expandable fields (Folder, Cc and Bcc) based on their content
	 * - Only fields which have no content should get hidden
	 */
	fieldExpanderInit()
	{
		const widgets = {
			cc:{
				widget:{},
				selector: '.mailComposeCc'
			},
			bcc:{
				widget:{},
				selector: '.mailComposeBcc'
			},
			folder:{
				widget:{},
				selector: '.mailComposeFolder'
			},
			replyto:{
				widget:{},
				selector: '.mailComposeReplyto'
			},
			from:{
				widget:{},
				selector: '.mailComposeFrom'
			}
		};
		const maybe_actions = egw.preference('toggledOnActions', 'mail') ?? [];
		let actions:string[];
		if(maybe_actions === false) return;
		if (typeof maybe_actions === 'string')
			actions = maybe_actions ? maybe_actions.split(',') : [];
		//transform empty actions object to empty array
		if(!Array.isArray(actions))
			actions = Object.values(maybe_actions)
		for(const widget in widgets)
		{
			const expanderBtn = widget + '_expander';
			widgets[widget].widget = this.et2.getWidgetById(widget);
			if(widget === 'from')
				widgets['from'].widget = this.et2.getWidgetById('mailaccount');
			// Add expander button widget to the widgets object
			widgets[expanderBtn] = {widget:this.et2.getWidgetById(expanderBtn)};

			if (widgets[widget].widget && widgets[expanderBtn].widget &&
					(!widgets[widget].widget.value || !widgets[widget].widget.value.length) && actions.indexOf(expanderBtn) < 0 ||
				expanderBtn === 'from_expander' && actions.includes('from_expander') && !this.keepFromExpander)
			{
				widgets[expanderBtn].widget?.set_disabled(false);
				this.toggleRowVisibility(widgets[widget].selector, false);
			}
			else
			{
				this.toggleRowVisibility(widgets[widget].selector, true);
			}
		}
	}

	/**
	 * Display Folder,Cc or Bcc fields in compose popup
	 *
	 * @param {Event} event unused
	 * @param {widget} widget clicked label (Folder, Cc or Bcc) from compose popup. Can be ommited to show all widgets
	 *
	 */
	fieldExpander(event?:undefined,widget?)
	{
		if (typeof widget !='undefined')
		{
			switch (widget.id)
			{
				case 'cc_expander':
					this.toggleRowVisibility(".mailComposeCc", true);
					break;
				case 'bcc_expander':
					this.toggleRowVisibility(".mailComposeBcc", true);
					break;
				case 'folder_expander':
					this.toggleRowVisibility(".mailComposeFolder", true);
					break;
				case 'replyto_expander':
					this.toggleRowVisibility(".mailComposeReplyto", true);
					break;
				case 'from_expander':
					this.toggleRowVisibility('.mailComposeFrom', true);
					this.keepFromExpander = true;
					break;
			}
			// widget's parent is the "..." dropdown listing the not-yet-shown fields - hide it now
			// that one was picked, same as it closes after any other selection
			widget.parentElement.hide()
		}
		else if (typeof widget == "undefined") //show all widgets
		{
			const widgets = {cc:{},bcc:{},folder:{},replyto:{}};

			for(const widget in widgets)
			{
				widgets[widget] = this.et2.getWidgetById(widget);

				if (widgets[widget].get_value() && widgets[widget].get_value().length)
				{
					switch (widget)
					{
						case 'cc':
							this.toggleRowVisibility(".mailComposeCc", true);
							break;
						case 'bcc':
							this.toggleRowVisibility(".mailComposeBcc", true);
							break;
						case 'folder':
							this.toggleRowVisibility(".mailComposeFolder", true);
							break;
						case 'replyto':
							this.toggleRowVisibility(".mailComposeReplyto", true);
							break;
					}
				}
			}
		}
	}

	/**
	 * OnChange callback for recipients:
	 * - make them draggable
	 * - check if we have keys for recipients, if we compose an encrypted mail
	 * - Phase 5 item 6's "mutual" auto-encrypt: if not already encrypted, maybe turn it on now
	 **/
	recipientsOnChange()
	{
		// if we compose encrypted mail, check if we have keys for new recipient
		if (this.app.mailvelope_editor)
		{
			this.app.mailvelopeGetCheckRecipients().catch(_err =>
			{
				this.egw.message(_err.message, 'error');
			});
		}
		else
		{
			// no error surfaced to the user here - a "no" answer (missing key, preference off, ...)
			// is the normal, silent case, not a failure; checkMutualAutoEncrypt() itself already
			// fails closed (never throws) for every real error condition
			void this.app.checkMutualAutoEncrypt();
		}
	}

	/**
	 * Write / update compose window title with subject
	 *
	 * @param {Node} _node unused parameter
	 * @param {et2_widget} _widget
	 */
	subject2title(_node=undefined, _widget?)
	{
		if (!_widget) _widget = this.et2.getWidgetById('subject');

		if (_widget && _widget.get_value())
		{
			document.title = _widget.get_value();
		}
	}

	/**
	 * displayUploadedFile
	 *
	 * @param {object} tag_info
	 * @param {widget object} widget
	 */
	displayUploadedFile(tag_info, widget)
	{
		const attgrid = this.et2.getArrayMgr("content").getEntry('attachments')[widget.id.replace(/\[name]/,'')];

		// carryForwardAttachments() (Step 4, attachment carry-forward slice) - a bare JMAP blobId
		// reference, no classic tmp_name/uid/partID/folder addressing at all, so neither branch
		// below applies (found live 2026-08-31: the classic-upload branch crashed on
		// attgrid.file.replace(), since carry-forward entries have no .file at all).
		if (attgrid.jmapBlobId)
		{
			void this.displayJmapBlobAttachment(attgrid);
			return;
		}
		// vfsUpload()'s bare jmapVfsPath marker entry - same gap as jmapBlobId above (no .file, no
		// tmp_name pointing at a real classic-upload temp file), found live 2026-09-01 (a tester
		// could no longer view a VFS-attached file to confirm the right one was picked, "that was
		// working before" the JMAP-native VFS-attach rework). The file is already sitting in VFS -
		// no blob/upload round-trip needed at all, just open it directly via WebDAV, same URL
		// construction MailJmap.uploadVfsAttachment() already uses for the same path.
		if (attgrid.jmapVfsPath)
		{
			const url = this.egw.link('/webdav.php') + attgrid.jmapVfsPath.split('/').map(encodeURIComponent).join('/');
			egw.openPopup(url, 800, 600, 'maildisplayAttachment_' + attgrid.tmp_name);
			return;
		}
		if (attgrid.uid && (attgrid.partID||attgrid.folder))
		{
			this.app.displayAttachment(tag_info, widget, true);
			return;
		}
		const get_param: {menuaction : string, tmpname : any, etemplate_exec_id : any, mode? : string} = {
			menuaction: 'mail.EGroupware\\Mail\\Compose.getAttachment',	// todo compose for Draft folder
			tmpname: attgrid.tmp_name,
			etemplate_exec_id: this.et2.getInstanceManager().etemplate_exec_id
		};
		let width;
		let height;
		let windowName ='maildisplayAttachment_'+attgrid.file.replace(/\//g,"_");
		switch(attgrid.type.toUpperCase())
		{
			case 'IMAGE/JPEG':
			case 'IMAGE/PNG':
			case 'IMAGE/GIF':
			case 'IMAGE/BMP':
			case 'APPLICATION/PDF':
			case 'TEXT/PLAIN':
			case 'TEXT/HTML':
			case 'TEXT/DIRECTORY':
			case 'TEXT/X-VCARD':
			case 'TEXT/VCARD':
			case 'TEXT/CALENDAR':
			case 'TEXT/X-VCALENDAR':
				let reg = '800x600';
				let reg2;
				// handle calendar/vcard
				if (attgrid.type.toUpperCase()=='TEXT/CALENDAR')
				{
					windowName = 'maildisplayEvent_'+attgrid.file.replace(/\//g,"_");
					reg2 = egw.link_get_registry('calendar');
					if (typeof reg2['view'] != 'undefined' && typeof reg2['view_popup'] != 'undefined' )
					{
						reg = reg2['view_popup'];
					}
				}
				if (attgrid.type.toUpperCase()=='TEXT/X-VCARD' || attgrid.type.toUpperCase()=='TEXT/VCARD')
				{
					windowName = 'maildisplayContact_'+attgrid.file.replace(/\//g,"_");
					reg2 = egw.link_get_registry('addressbook');
					if (typeof reg2['add'] != 'undefined' && typeof reg2['add_popup'] != 'undefined' )
					{
						reg = reg2['add_popup'];
					}
				}
				const w_h =reg.split('x');
				width = w_h[0];
				height = w_h[1];
				break;
			case 'MESSAGE/RFC822':
			default:
				get_param.mode = 'save';
				width = 870;
				height = 600;
				break;
		}
		egw.openPopup(egw.link('/index.php', get_param), width, height, windowName);
	}

	/**
	 * displayUploadedFile()'s JMAP-blob counterpart (carryForwardAttachments() entries) - opens a
	 * sized egw.openPopup() showing the downloaded blob, same convention as displayUploadedFile()'s
	 * own classic branches (never a plain browser tab). Deliberately NOT the Expose lightbox the
	 * message-view/preview uses for images - compose has never used Expose for its own attachment
	 * list (classic locally-staged or message-part attachments don't either, confirmed in
	 * app.displayAttachment()), so this stays consistent with compose's existing behaviour;
	 * unifying compose's OWN attachment clicks with Expose (ralf, 2026-08-31: "it would be nice if
	 * we can make that consistent, so images open in expose everywhere") is a separate follow-up,
	 * not done here. Doesn't attempt the classic vcard/calendar import-into-popup special cases
	 * (those need server-side parsing of the actual file content, not just a raw blob URL) - out of
	 * scope for a carried-forward attachment, which is always a plain file.
	 */
	private async displayJmapBlobAttachment(attgrid : any) : Promise<void>
	{
		// Forward-as-attachment (see JmapAttachment.sourceRowId's own docblock, 2026-08-31 follow-
		// up) - the carried entry IS the original message itself, not something to download as a
		// generic blob at all. mail_ui::displayMessage() (the same JMAP-native message-view popup
		// used everywhere else - ralf: "we could probably use our mail view popup, it does the same
		// thing and we fixed it to work client-side") needs a real row-id, not a bare blobId (ralf:
		// "I believe it does not understand the blobIds given") - matches app.displayAttachment()'s
		// own MESSAGE/RFC822 case exactly. Found live 2026-08-31: without this, the click
		// unexpectedly ended up at mail.EGroupware\\Mail\\Ui.importMessageFromVFS2DraftAndDisplay (a classic
		// VFS-import menuaction) instead - the actual triggering mechanism was never pinned down,
		// but this bypasses it entirely by never reaching a generic blob-download/click-dispatch
		// path for this case at all.
		if (attgrid.jmapSourceRowId)
		{
			const url = egw.link('/index.php', {
				menuaction: 'mail.EGroupware\\Mail\\Ui.displayMessage',
				mode: 'display',
				id: attgrid.jmapSourceRowId,
			});
			egw.openPopup(url, 870, egw_getWindowOuterHeight(), 'maildisplayMessage_' + attgrid.jmapSourceRowId);
			return;
		}
		const url = await this.app.jmap.downloadBlobUrl(attgrid.jmapProfileID, attgrid.jmapBlobId, attgrid.name, attgrid.type);
		if ((attgrid.type || '').toLowerCase() === 'application/pdf')
		{
			// downloadBlobUrl() returned a real, session-authenticated URL (ticket #125641) - a
			// genuine page (the browser's own native PDF viewer), fine to navigate a popup to.
			egw.openPopup(url, 800, 600, 'maildisplayAttachment_' + attgrid.tmp_name);
			return;
		}
		// ticket #126271: for anything else, `url` is a BARE blob: URL of the raw file - the
		// browser can't render eg. an xlsx inline, so navigating a popup directly to it just
		// triggers a download inside that popup's own context, which then sits there empty - and,
		// same bug class as tracker #124541/#124932 (getAttachmentViewUrl()'s own docblock), a
		// plain NAVIGATION to a blob: URL (as opposed to a real `<a download>` click) falls back to
		// the blob's own opaque UUID as the save filename regardless of the underlying File's real
		// .name, even though downloadBlobUrl() already built a correctly-named File. Use the one
		// mechanism actually proven reliable in this codebase instead - no popup/tab ever opens.
		const link = document.createElement('a');
		link.href = url;
		link.download = attgrid.name || 'attachment';
		document.body.appendChild(link);
		link.click();
		link.remove();
		window.setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	/**
	 * Set the relevant widget to toolbar actions and submit
	 *
	 * @param {object|boolean} _action toolbar action or boolean value to stop extra call on
	 * compose_integrated_submit
	 */
	submitAction(_action)
	{
		// NOTE: wait === true can never be true (integrateSubmit() only ever returns a Promise,
		// see its own return statement) - this condition is dead code, pre-existing before this
		// typing fix (widened wait's type to fit both possible assignments without changing
		// behavior). Flagged rather than "fixed" since the original intent is unclear.
		let wait : any = Promise.resolve();
		if (_action && (wait = this.integrateSubmit()) && wait === true)
		{
			return false;
		}
		// bootstrapPromise's own docblock - a fast Send/Save click can otherwise beat
		// bootstrapCompose()'s async carryForwardAttachments() to the punch, silently sending/
		// saving with no attachments at all. Every branch below already gates on `wait`.
		wait = wait.then(() => this.bootstrapPromise);
		// waitForPendingUploads()'s own docblock - a fast Send/Save click can also beat a
		// still-uploading classic (non-JMAP) attachment's own postback merge to the punch.
		wait = wait.then(() => this.waitForPendingUploads());
		// ticket #124811: ask before sending to more recipients in To and Cc than the admin allows,
		// they all see each others addresses - offers to move them to Bcc instead. Cancel stops everything
		// below, the message is neither sent nor changed.
		let proceed = true;
		wait = wait.then(() => this.confirmManyRecipients()).then((ok : boolean) => { proceed = ok; });

		// mailvelope (PGP) used to have its own branch here that just encrypted the body into the
		// mail_plaintext widget and stopped (`return false`) - clicking Send visibly did nothing
		// (found live 2026-09-08). trySendViaJmap() now handles mailvelope directly (encrypts via
		// Mailvelope, passes the armored result through as MailJmap.sendNewEmail()'s pgpArmored -
		// see jmapEligible()'s own docblock), so it just falls through to the same isJmapMode path
		// every other send takes.
		// doc/ai/projects/mail-compose-jmap-migration.md, Step 1 - try the JMAP-native send path
		// for a plain new message opened via the "jmapCompose" toggle. trySendViaJmap() itself
		// decides eligibility (no attachments carried forward from another message, no
		// cross-app integration) and falls back to false - never an error - for anything it can't
		// yet handle or an unsupported-backend account; a REAL send failure is shown to the user
		// and still resolves true, so the classic postback below never double-sends. S/MIME
		// (2026-09-01) is handled inside trySendViaJmap() itself, not a bail condition anymore.
		if (this.isJmapMode)
		{
			// Wait for integration & pending
			wait.then(() => {
					if (!proceed) return;
					// trySendViaJmap() never goes through ETemplate's own submit() (no form postback at
					// all), so its "please wait" spinner never fired here - found live 2026-09-01
					// (ralf: "before the rework of compose, on submission we had a spinner... this is no
					// longer the case"). Same 'et2_submit_spinner' id/message ETemplate's own submit()
					// uses, so a fall-through to the classic postback below just keeps it showing.
					this.egw.loading_prompt('et2_submit_spinner', true, this.egw.lang('Please wait while sending your mail'));
				})
				.then(() => proceed ? this.trySendViaJmap() : true)
				.then((sent) =>
				{
					if (!proceed) return;
					if (sent)
					{
						this.egw.loading_prompt('et2_submit_spinner', false);
						return;
					}
					this.et2.getInstanceManager().submit(null, 'Please wait while sending your mail');
				});
			return;
		}

		wait.then(() =>
		{
			if (!proceed) return;
			this.et2.getInstanceManager().submit(null, 'Please wait while sending your mail');
		});
	}

	/**
	 * The recipients (to/cc) the user already confirmed to send to, in spite of being more than the admin's
	 * "max_recipients_to_cc" limit - so a repeated submit (eg. after entering the S/MIME passphrase) does not ask again
	 */
	private confirmedManyRecipients : string = '';

	/**
	 * Entries of a to/cc/bcc widget value, which is either an array or a comma-separated string
	 */
	static recipientEntries(value? : string | string[]) : string[]
	{
		return MailJmap.splitAddresses(value);
	}

	/**
	 * What identifies a recipient: bare lower-case address of `"Name" <a@b.c>`, a list or group placeholder is
	 * identified by its entry
	 */
	static recipientKey(entry : string) : string
	{
		const bare = /<([^<>]+)>\s*$/.exec(entry);
		return (bare ? bare[1] : entry).trim().toLowerCase();
	}

	/**
	 * Number of different recipients in all given entry lists, the same address in To and Cc counts once
	 */
	static countDistinctRecipients(...lists : string[][]) : number
	{
		return new Set(lists.flat().map((entry) => MailCompose.recipientKey(entry)).filter(Boolean)).size;
	}

	/**
	 * Expand distribution lists and groups in the given recipients into their members, server-side
	 * (Compose::ajax_resolveDistributionLists(), like on sending)
	 *
	 * @returns {Promise<{to : string[], cc : string[], bcc : string[]}|undefined>} undefined if the server request failed
	 */
	private async resolveRecipients(to : string[], cc : string[], bcc : string[]) : Promise<{to : string[], cc : string[], bcc : string[]}|undefined>
	{
		const resolved = await this.egw.request('mail.EGroupware\\Mail\\Compose.ajax_resolveDistributionLists', [{to, cc, bcc}]);
		return resolved ? {to : resolved.to ?? [], cc : resolved.cc ?? [], bcc : resolved.bcc ?? []} : undefined;
	}

	/**
	 * Entries without the ones identifying an already listed recipient, the first one wins
	 */
	static uniqueRecipients(entries : string[]) : string[]
	{
		const seen = new Set<string>();
		return entries.filter((entry) =>
		{
			const key = MailCompose.recipientKey(entry);
			return key && !seen.has(key) && seen.add(key);
		});
	}

	/**
	 * Toolbar action (ticket #125731): replace all distribution lists and groups in To, Cc and Bcc by their members,
	 * so the user can check who the message really goes to - classic compose showed them when switching the editor
	 * mode (a server round trip), the client-side compose does not.
	 *
	 * Does nothing but telling so, if there is no list or group. A recipient listed twice afterwards is kept once.
	 *
	 * @param {object} _action toolbar action (unused)
	 */
	async resolveMailingLists(_action? : any) : Promise<void>
	{
		const fields = ['to', 'cc', 'bcc'] as const;
		const entries = {} as Record<typeof fields[number], string[]>;
		for (const field of fields)
		{
			entries[field] = MailCompose.recipientEntries(this.et2.getWidgetById(field)?.get_value());
		}
		if (!fields.some((field) => entries[field].some((entry) => MailJmap.DISTRIBUTION_LIST_RE.test(entry))))
		{
			this.egw.message(this.egw.lang('No mailing-list or group found in the recipients'), 'info');
			return;
		}
		const resolved = await this.resolveRecipients(entries.to, entries.cc, entries.bcc);
		if (!resolved)
		{
			this.egw.message(this.egw.lang('Failed to resolve distribution list(s)'), 'error');
			return;
		}
		for (const field of fields)
		{
			this.et2.getWidgetById(field)?.set_value(MailCompose.uniqueRecipients(resolved[field]));
		}
		// show cc/bcc rows, which got recipients
		this.fieldExpanderInit();
		this.egw.message(this.egw.lang('Mailing-lists and groups resolved, the message goes to %1 recipients',
			MailCompose.countDistinctRecipients(resolved.to, resolved.cc, resolved.bcc)), 'success');
	}

	/**
	 * Ticket #124811: ask the user, before sending to more recipients in To and Cc than the admin allows
	 * (site configuration mail "max_recipients_to_cc", 0 = off), as all of them see each others addresses.
	 *
	 * Distribution lists and groups are counted with their members, resolved server-side like on sending.
	 * Moving to Bcc moves ALL To and Cc recipients (To stays empty), as anybody being warned does not want
	 * any of them to be visible.
	 *
	 * @returns {Promise<boolean>} true: go on sending (not too many, chosen "send anyway", or recipients were moved
	 *  to Bcc), false: user cancelled
	 */
	private async confirmManyRecipients() : Promise<boolean>
	{
		const limit = Number(this.egw.config('max_recipients_to_cc', 'mail')) || 0;
		if (limit <= 0) return true;

		const to = MailCompose.recipientEntries(this.et2.getWidgetById('to')?.get_value());
		const cc = MailCompose.recipientEntries(this.et2.getWidgetById('cc')?.get_value());
		const entries = [...to, ...cc];
		if (!entries.length) return true;

		let count = MailCompose.countDistinctRecipients(entries);
		// a list or group counts as one entry only, expand them, but only if still needed to decide
		if (count <= limit && entries.some((entry) => MailJmap.DISTRIBUTION_LIST_RE.test(entry)))
		{
			const resolved = await this.resolveRecipients(to, cc, []);
			// a failed expansion is not a reason to block sending: the real send reports it
			if (resolved) count = MailCompose.countDistinctRecipients(resolved.to, resolved.cc);
		}
		const key = entries.join(',');
		if (count <= limit || key === this.confirmedManyRecipients) return true;

		const [buttonId] = await Et2Dialog.show_dialog(null,
			this.egw.lang('This message goes to %1 recipients in To and Cc, more than the limit of %2. All of them see the addresses of all others. Move all of them to Bcc?', count, limit),
			this.egw.lang('Many recipients'), {},
			[
				{label: this.egw.lang('Move to Bcc and send'), id: 'bcc', class: 'ui-priority-primary', default: true, image: 'check'},
				{label: this.egw.lang('Send anyway'), id: 'send', image: 'send'},
				{label: this.egw.lang('Cancel'), id: 'cancel', image: 'cancelDialog'}
			], Et2Dialog.WARNING_MESSAGE).getComplete();
		const button = String(buttonId);	// custom buttons have string ids, getComplete() is typed for the numeric BUTTONS_*

		if (button === 'bcc')
		{
			const bcc = MailCompose.recipientEntries(this.et2.getWidgetById('bcc')?.get_value());
			const seen = new Set(bcc.map((entry) => MailCompose.recipientKey(entry)));
			this.et2.getWidgetById('bcc')?.set_value([...bcc, ...entries.filter((entry) =>
			{
				const key = MailCompose.recipientKey(entry);
				return !seen.has(key) && seen.add(key);
			})]);
			this.et2.getWidgetById('to')?.set_value([]);
			this.et2.getWidgetById('cc')?.set_value([]);
			// show the Bcc row, it is hidden behind the "..." expander as long as it was empty
			this.fieldExpanderInit();
			return true;
		}
		if (button === 'send')
		{
			this.confirmedManyRecipients = key;
			return true;
		}
		return false;
	}

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 1 - attempt the JMAP-native send path.
	 * Only ever called when isJmapMode (a genuinely new message, no reply/forward/draft context -
	 * see MailApp.composeMessage()'s own guard for why that's guaranteed).
	 *
	 * S/MIME (2026-09-01 follow-up): sign/encrypt/both is passed through to MailJmap.sendNewEmail()
	 * as an explicit smimeType, rather than being a jmapEligible() blocker - see this doc's
	 * send-side S/MIME write-up. A still-needed passphrase throws JmapSmimePassphraseError, caught
	 * here to show the SAME smimePassDialog() the classic path already uses (it re-invokes
	 * submitAction() itself once a passphrase is entered, so this method doesn't need its own retry
	 * loop).
	 *
	 * @returns {Promise<boolean>} true if this send is fully handled (either actually sent via
	 *  JMAP, a real failure was already shown to the user, or a passphrase prompt was shown) -
	 *  caller must NOT also run the classic postback in that case, or the message could be sent
	 *  twice. false if this compose isn't eligible (attachments/integration in play) or the
	 *  account's backend doesn't support JMAP sending yet - caller falls through to the classic
	 *  postback, silently.
	 */
	/**
	 * true only when to/cc/bcc are ALL empty once normalized - a JmapNewEmail's to/cc/bcc are each
	 * either a comma-separated string (a raw widget value) or an already-split array (MailJmap.
	 * splitAddresses()'s own two accepted shapes, mirrored here since that method is private to
	 * MailJmap) - this never needs to resolve distribution-list placeholders or parse display
	 * names, just tell "genuinely nothing entered anywhere" apart from "something, however
	 * malformed, was entered" (a malformed address is still the SERVER's job to reject with a
	 * real reason, not this guard's).
	 */
	private static hasNoRecipientsAtAll(email : {to? : string | string[], cc? : string | string[], bcc? : string | string[]}) : boolean
	{
		const isEmpty = (value? : string | string[]) : boolean =>
			!value || (Array.isArray(value) ? value : value.split(',')).every((a) => !a.trim());
		return isEmpty(email.to) && isEmpty(email.cc) && isEmpty(email.bcc);
	}

	/**
	 * Same ticket #125161 follow-up as hasNoRecipientsAtAll() - ralf: "I believe in the old app we
	 * had a guard against no recipient or empty subject, and refused to send in both cases",
	 * confirmed in the deleted mail_compose.inc.php's own compose() (git show 3bca66cf01):
	 * `strlen(trim($_content['subject']))==0` blocked the send entirely. Extracted the same way as
	 * that method, purely so this one-line check is directly unit-testable.
	 */
	private static hasNoSubject(email : {subject? : string}) : boolean
	{
		return !String(email.subject ?? '').trim();
	}

	private async trySendViaJmap() : Promise<boolean>
	{
		// Ticket #125161 (ralf): Send also has a keyboard accelerator (Ctrl+S,
		// mail/src/Compose.php's own getToolbarActions()) - unlike a mouse click on the Send
		// button, a keyboard shortcut involves no focus transfer/blur at all, so it can reach here
		// in the SAME synchronous dispatch as the keydown event itself, potentially before a
		// native keyup (or any other not-yet-flushed widget-commit event) for whatever key the
		// user was last typing has even been processed. Stepping out of the current task via a
		// real macrotask (setTimeout, not just another microtask - several already run via the
		// promise chain in submitAction() before this is even called, which evidently isn't
		// enough) gives any such pending event a chance to finish before currentEmailFields()
		// below reads the actual widget values.
		await new Promise<void>((resolve) => setTimeout(resolve, 0));

		if (!this.jmapEligible()) return false;

		let sent : {emailId : string, mailboxId : string};
		let email : Awaited<ReturnType<typeof this.currentEmailFields>>;
		try
		{
			const toolbar : any = this.et2.getWidgetById('composeToolbar');
			const signed = !!toolbar?.getWidgetById('smime_sign')?.get_value();
			const encrypted = !!toolbar?.getWidgetById('smime_encrypt')?.get_value();
			const smimeType = signed && encrypted ? MailCompose.SMIME_TYPE_SIGN_ENCRYPT :
				signed ? MailCompose.SMIME_TYPE_SIGN : encrypted ? MailCompose.SMIME_TYPE_ENCRYPT : undefined;
			const passphrase = this.et2.getWidgetById('smime_passphrase')?.get_value();
			email = await this.currentEmailFields(true);
			// Ticket #125161 (a customer, forwarding from a function mailbox): nothing ever
			// checked for at least one recipient before actually sending - a To field that was
			// empty (exact mechanism still unconfirmed - a leading "typed text never committed on
			// a direct Send click" theory turned out to be a claude-in-chrome tooling artifact,
			// not reproducible by hand) silently went all the way to the server as an empty
			// envelope, which Horde only rejects deep inside the actual SMTP transaction ("valid
			// RCPT command must precede DATA") - a cryptic, log-only failure the user never sees a
			// clear reason for. Classic mail_compose.inc.php validated this itself before ever
			// attempting to send; this JMAP-native path never reimplemented that check at all.
			if (MailCompose.hasNoRecipientsAtAll(email))
			{
				this.egw.message(this.egw.lang('No recipient address given!'), 'error');
				return true;
			}
			// ralf, same ticket: "I believe in the old app we had a guard against no recipient or
			// empty subject, and refused to send in both cases" - confirmed in the deleted
			// mail_compose.inc.php's own compose() (git show 3bca66cf01): a hard block (never even
			// attempted send()), same "no subject supplied" phrase reused here, same precedence
			// (subject checked right after recipients there too - body-emptiness was ALSO checked
			// classically, but ralf asked for these two specifically, so only these two are
			// reimplemented here).
			if (MailCompose.hasNoSubject(email))
			{
				this.egw.message(this.egw.lang('No subject supplied'), 'error');
				return true;
			}
			// Mailvelope already produced the ciphertext client-side (its own iframe editor, not
			// the mail_htmltext/mail_plaintext widgets email.body came from above) - pgpArmored
			// takes the SAME bodyOverride swap smimeType does in sendNewEmail(), just with no
			// server round-trip (see pgpEncryptBody()'s own docblock for why PGP differs from
			// S/MIME here). Real recipients (not saveAsDraft's own `[]`), matching this being an
			// actual send.
			const pgpArmored = this.app.mailvelope_editor ?
				await this.app.mailvelope_editor.encrypt(await this.app.mailvelopeGetCheckRecipients()) : undefined;
			sent = await this.app.jmap.sendNewEmail(String(this.currentProfileID()), email,
				smimeType, passphrase, this.smimePassExpMinutes, this.jmapDraftEmailId, pgpArmored);
		}
		catch (e)
		{
			if (this.isUnsupportedBackendError(e))
			{
				return false;
			}
			if (e?.constructor?.name === 'JmapSmimePassphraseError')
			{
				this.app.smimePassDialog(e.message);
				return true;
			}
			this.egw.message(e.message || this.egw.lang('Failed to send message'), 'error');
			return true;
		}
		// the message is ALREADY sent successfully at this point - any failure below is a
		// best-effort follow-up, never reported as a send failure (the user's mail did go out)
		try
		{
			await this.integrateSentMessage(sent, email);
		}
		catch (e)
		{
			console.error('MailCompose.integrateSentMessage(): failed', e);
			this.egw.message(e?.message || this.egw.lang('Failed to create linked entry'), 'error');
		}
		await this.flagSourceMessagesAfterSend();
		// the form still carries its unsent-draft content as far as ETemplate's own dirty-tracking
		// is concerned - it never went through ETemplate's own submit(), so closing now would
		// otherwise trip the "unsaved changes" beforeunload prompt despite the message having
		// already sent successfully (found live 2026-08-27)
		this.et2.getInstanceManager().skip_close_prompt();
		this.closeComposeWindow();
		return true;
	}

	/**
	 * Close this compose, whether it's a real popup window or an inline <et2-dialog> - trySendViaJmap()'s
	 * own call site, after a successful send. Extracted into its own method purely for unit
	 * testability, same reasoning as flagSourceMessagesAfterSend() below.
	 *
	 * On a narrow viewport (or the "open_popups_in: same_window" preference), MailApp.openComposeDialog()
	 * (mail/js/app.ts) builds this compose as an inline <et2-dialog> in the SAME window instead of a
	 * real popup - a plain window.close() unconditionally assumed the latter, a no-op browsers
	 * correctly refuse ("script can't close a window/tab it didn't open") for the former. Found live
	 * 2026-10-20, ticket #126711 (a real customer, relayed by Birgit): the compose dialog just stayed
	 * open after a successful send, with no error, leaving the user unsure whether it actually sent.
	 * Closing the dialog itself when inline mirrors openComposeDialog()'s own construction
	 * (loadWebComponent('et2-dialog', ...)).
	 */
	private closeComposeWindow() : void
	{
		const dialog = this.et2.getInstanceManager().DOMContainer.closest('et2-dialog') as Et2Dialog | null;
		if(dialog)
		{
			dialog.close();
		}
		else
		{
			window.close();
		}
	}

	/**
	 * Best-effort follow-up to a successful trySendViaJmap() send: mark sourceMessagesToFlag's
	 * message(s) $answered (and $forwarded, for an actual forward) - see that field's own
	 * docblock for why this is needed at all (classic Send::send()'s equivalent server-side
	 * behaviour never runs for a JMAP-native send). Extracted into its own method purely for unit
	 * testability - trySendViaJmap() itself has too many unrelated preconditions (S/MIME toolbar
	 * widgets, mailvelope, currentEmailFields()) to drive in a focused test.
	 *
	 * Never throws - a failure here (including MailJmap.setSystemFlag() itself rejecting) is
	 * logged and swallowed, exactly like integrateSentMessage()'s own handling right above this
	 * call in trySendViaJmap(): the message already went out successfully, nothing here should
	 * ever be reported as a send failure.
	 */
	private async flagSourceMessagesAfterSend() : Promise<void>
	{
		if (!this.sourceMessagesToFlag)
		{
			return;
		}
		try
		{
			const references = this.sourceMessagesToFlag.rowIds.map((id) => this.app.jmap.messageReference(id));
			await this.app.jmap.setSystemFlag(references, '$answered', true);
			if (this.sourceMessagesToFlag.forwarded)
			{
				await this.app.jmap.setSystemFlag(references, '$forwarded', true);
			}
			// Instantly reflect the new icon on the opener's already-rendered row, same
			// "optimistic patch, no round-trip needed" mechanism MailApp.callFlagMessages()
			// already uses for read/flagged toggles (see MailApp.patchRow()'s own docblock) -
			// egw's data cache is shared with the opener even from this popup. Without this,
			// the row only picks up $answered/$forwarded from a later JMAP push notification
			// (never for an account with no push support at all) or a manual list refresh -
			// found live 2026-09-09, ralf: "replied icon is shown now, though without push
			// only after a refresh - we could set it from client-side after a successful send,
			// before closing the window, that way it's set even if the server does not
			// support push". This window closes right after trySendViaJmap()'s own call site
			// returns, so there is no later opportunity to do this from here.
			for (const rowId of this.sourceMessagesToFlag.rowIds)
			{
				const dataElem = this.egw.dataGetUIDdata(rowId);
				if (!dataElem) continue;
				dataElem.data.flags ||= {};
				dataElem.data.flags.replied = 'replied';
				const classes = (dataElem.data['class'] || '').split(' ').filter(Boolean);
				if (!classes.includes('replied')) classes.push('replied');
				if (this.sourceMessagesToFlag.forwarded)
				{
					dataElem.data.flags.forwarded = 'forwarded';
					if (!classes.includes('forwarded')) classes.push('forwarded');
				}
				dataElem.data['class'] = classes.join(' ');
				this.app.patchRow(rowId);
			}
		}
		catch (e)
		{
			// best-effort, same as integrateSentMessage() above - never blocks/reports a
			// send failure over this, the message already went out successfully
			console.error('MailCompose: failed to flag original message(s) as answered/forwarded', e);
		}
	}

	/**
	 * JMAP-native send's own equivalent of classic mail_compose::sendMessage()'s to_infolog/
	 * to_tracker/to_calendar cross-app-integration popup (2026-09-02 follow-up - previously one of
	 * jmapEligible()'s own blocking checks, see its docblock). createMessage() - the classic
	 * PHP code that normally drives this - never runs for a JMAP-native send at all: it needs a
	 * classic Api\Mailer's own getRaw() output, which nothing here ever builds.
	 *
	 * A no-op if none of the three toggles are checked. Otherwise fetches the just-sent message's
	 * raw source and hands everything off to the new mail.EGroupware\Mail\Compose.ajax_integrateSent(), which
	 * does the actual Link::set_data()/Framework::popup() work server-side - see its own docblock.
	 * That popup opens itself via the framework's own JSON-response-apply mechanism
	 * (Framework::popup() calls Json\Response::get()->apply('egw.open_link', ...) for a JSON
	 * request), so this method never needs to open anything client-side itself.
	 *
	 * Raw-source fetch: prefers `sent.rawBlobId` (MailJmap.sendNewEmail()'s own shim-only
	 * extension, a direct blob download - see its docblock) when present, falling back to
	 * MailJmap.fetchRawSourceBytesBase64() (a synthetic rowId built from `sent`'s own emailId/
	 * mailboxId) only when it's not - a real Stalwart account never returns `rawBlobId` at all
	 * (see emailSubmissionSet()'s own comment on that property), but a rowId-based fetch IS safe
	 * there (Email.id is stable across a mailboxIds move by spec, unlike the shim's own fresh IMAP
	 * APPEND for its deferred Sent-copy). Found live 2026-09-04 (ralf: "to_infolog attaches the
	 * wrong mail/eml") that the rowId-based fetch alone could silently resolve to a DIFFERENT,
	 * unrelated real message on the shim - see sendNewEmail()'s own docblock for the exact mechanism.
	 *
	 * base64, not fetchRawSource()'s plain text: this .eml becomes a REAL file (ajax_integrateSent()
	 * writes it verbatim to VFS) a user may later re-open expecting its S/MIME/PGP signature to
	 * still verify - fetchRawSource()'s response.text() silently corrupts a genuinely 8-bit signed
	 * body via its own UTF-8 decode (found live 2026-09-09, see MailJmap.fetchRawSourceByBlobId()'s
	 * own docblock and mail/js/test/MailRawSourceByteFidelity.test.ts).
	 *
	 * `email.attachments` (currentEmailFields()'s own already-JMAP-resolved shape - {blobId,...} or
	 * {vfsPath,...}, per uploadAttachmentsViaJmap()) is reused as-is: it's exactly what actually got
	 * sent, already re-uploaded to the CORRECT target account if the user switched identity, so the
	 * server-side resolver needs no separate per-row profileID at all - just the one `profileID`
	 * the whole message was sent from.
	 */
	private async integrateSentMessage(sent : {emailId : string, mailboxId : string, rawBlobId? : string},
		email : {to : any, cc : any, bcc : any, subject : string, body : string, isHtml : boolean, attachments? : any[]}) : Promise<void>
	{
		const toolbar : any = this.et2.getWidgetById('composeToolbar');
		const appKeys = ['to_infolog', 'to_tracker', 'to_calendar'].filter(
			(id) => toolbar?.getWidgetById(id)?.get_value());
		if (!appKeys.length)
		{
			return;
		}

		const profileID = String(this.currentProfileID());
		const emlBase64 = sent.rawBlobId ?
			await this.app.jmap.fetchRawSourceBytesBase64ByBlobId(profileID, sent.rawBlobId) :
			await this.app.jmap.fetchRawSourceBytesBase64(
				'mail::' + this.egw.user('account_id') + '::' + profileID + '::' + sent.mailboxId + '::' + sent.emailId);
		const entryId = (this.et2.getWidgetById('to_integrate_ids')?.get_value() || [])[0];

		await this.egw.request('mail.EGroupware\\Mail\\Compose.ajax_integrateSent', [{
			appKeys,
			entryId,
			mailaddresses: {to: email.to, cc: email.cc, bcc: email.bcc},
			subject: email.subject,
			body: email.body,
			isHtml: email.isHtml,
			attachments: email.attachments || [],
			emlBase64,
			profileID,
		}]);
	}

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 1/3 - no S/MIME check here (2026-09-01,
	 * handled inside trySendViaJmap() itself - MailJmap.sendNewEmail()'s smimeType param, see its
	 * own docblock) and no cross-app-integration check here either (2026-09-02 follow-up -
	 * to_infolog/to_tracker/to_calendar no longer block JMAP eligibility at all, see
	 * integrateSentMessage()). A "share instead of attach" filemode is no longer a blocker either
	 * (2026-09-03 - see currentEmailFields()'s own `forSend` handling and
	 * mail_compose::ajax_getAttachmentLinksBody()) - the only remaining attachment-shape blocker is
	 * one carried forward from an original message the OLD way (has uid+partID/folder - this
	 * shouldn't arise for anything compose.ts's own JMAP-mode bootstrap builds, which always
	 * produces jmapBlobId/jmapVfsPath rows instead; it's a safety net for content
	 * mail_compose.inc.php still renders classically server-side that this popup's own bootstrap
	 * doesn't yet override - true draft-continuation now HAS a JMAP bootstrap too, see
	 * bootstrapDraft(), 2026-09-02).
	 *
	 * The `forSend` param this method used to take is gone (2026-09-02) - it only ever gated the
	 * now-removed cross-app-integration block, and every other check here applies identically to a
	 * send or a draft save.
	 *
	 * mailvelope is no longer a blocker either (2026-09-08 follow-up): trySendViaJmap()/
	 * trySaveDraftViaJmap() both encrypt via Mailvelope client-side first, then pass the armored
	 * result through as pgpArmored - see MailJmap.pgpEncryptBody()'s own docblock for why PGP
	 * (unlike S/MIME) never needed a server round-trip to begin with. This closes the gap that made
	 * PGP-encrypted Send silently do nothing and PGP autosave hit the classic postback's
	 * raw-IMAP-fallthrough Drafts-folder error (found live 2026-09-08).
	 */
	private jmapEligible() : boolean
	{
		if (!this.isJmapMode)
		{
			return false;
		}
		const attachments : any[] = Object.values(this.et2.getArrayMgr('content').getEntry('attachments') || {});
		if (attachments.length && attachments.some((a) => a.uid && (a.partID || a.folder)))
		{
			return false;
		}
		return true;
	}

	private currentProfileID() : string
	{
		return String(this.et2.getWidgetById('mailaccount')?.get_value());
	}

	private currentBodyWidget()
	{
		const isHtml = this.et2.getWidgetById('mimeType')?.get_value() !== false;
		return this.et2.getWidgetById(isHtml ? 'mail_htmltext' : 'mail_plaintext');
	}

	/**
	 * Found live 2026-09-03, root-causing the "attachments sometimes silently missing" investigation
	 * further: Et2HtmlArea's TinyMCE editor initializes asynchronously (its own `tinymce` property is
	 * a promise that resolves on the underlying editor's "init" event - see Et2HtmlArea.ts). Calling
	 * set_value() on it before that resolves throws SYNCHRONOUSLY inside TinyMCE's own internal
	 * getContent()/setContent() ("TypeError: Cannot read properties of undefined (reading
	 * 'serialize')"), because the editor's iframe body doesn't exist yet - this uncaught throw aborts
	 * whichever async bootstrap* function called it right there, silently skipping every step after
	 * (most visibly, carryForwardAttachments() in bootstrapComposeAsNew()/bootstrapDraft(), and
	 * bootstrapReply()'s own attachment carry-forward via applySignatureForCurrentIdentity()).
	 * Reproduced specifically via a real "Verfassen" popup (window.open(), not a direct URL
	 * navigation) - popups get less main-thread priority for iframe setup than a full navigation,
	 * making the race easy to lose there and easy to win via direct navigation, which is why
	 * composefromdraft looked "fine" in isolation while composeasnew didn't; both call paths share
	 * this same gap. The plaintext body widget is a plain textarea with no such promise - awaiting an
	 * unrelated `.tinymce` there is a no-op.
	 */
	private async setBodyValue(html : string) : Promise<void>
	{
		const widget : any = this.currentBodyWidget();
		if (widget?.tinymce) await widget.tinymce;
		widget?.set_value(html);
	}

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 4, first slice - dispatches to
	 * bootstrapReply() for a JMAP-mode single reply/reply-with-attachments/inline-forward
	 * (identified from explicitBootstrap, or this popup's own "&from=reply&id=<rowId>" URL params
	 * for the still-classic composefromdraft redirect - see explicitBootstrap's own docblock),
	 * else the existing bootstrapSignature() for a genuinely new blank compose.
	 * "reply_attachments" (added 2026-08-31, attachment carry-forward slice) is the same reply
	 * plus carrying the original message's own attachments along - matching the classic code's own
	 * `getForwardData()` + `getReplyData()` fallthrough composition of the same two features.
	 * "forward" (added 2026-08-31 too, single-message inline forward only) reuses that exact same
	 * fetch+quote+attachment-carry-forward machinery again - ralf: "same thing as reply with
	 * attachments, just not setting To" - bootstrapReply()'s own `mode` param controls the
	 * remaining differences (subject prefix, to/cc, threading headers). "forwardasattach" (added
	 * 2026-08-31 too, one or more messages, dispatches to bootstrapForwardAsAttachment() instead -
	 * no quoted body at all, just the whole message(s) attached as message/rfc822). "reply_all"
	 * (added 2026-08-31 too) reuses the exact same fetch/quote/threading-header/identity-matching
	 * machinery as plain reply - only the to/cc computation differs (bootstrapReply()'s own `mode`
	 * param), matching classic getReplyData()'s own mode='all' 3-loop algorithm: reply-to-or-from
	 * (both, if they differ) + original to (minus the account's own addresses) into `to`, original
	 * cc (same exclusions, plus anything already in `to`) into `cc`. "Merge this forward into an
	 * already-open compose window" (egw.openWithinWindow()'s own multi-popup picker calling that
	 * OTHER window's live setCompose(), not a URL load at all) is architecturally out of scope here
	 * - isJmapMode is fixed at that OTHER window's own original load time and unrelated to this
	 * action, so it's a no-op there, same as before this slice.
	 */
	private async bootstrapCompose() : Promise<void>
	{
		if (!this.isJmapMode) return;
		this.bootstrapping = true;
		// Fire-and-forget: exceedsHardLimit() needs this SYNCHRONOUSLY (uploadStart() must decide,
		// before any await, whether to preventDefault() the widget's own chunked upload - see that
		// method's own docblock), so it's prefetched here rather than awaited where it's used.
		// Never re-fetched on an identity switch mid-compose - this is a defense-in-depth secondary
		// check on top of the authoritative, synchronous max_message_size_mb total check, not the
		// only gate, so a stale value for a different account is an acceptable simplification.
		void this.app.jmap.maxSizeUpload(this.currentProfileID())
			.then((max) => { this.cachedMaxSizeUploadBytes = max; })
			.catch(() => {});
		let focusBody = false;
		try
		{
			// explicitBootstrap (a clientSidePopup() compose) takes precedence over the classic
			// "&jmap=1"-style URL params, which only ever apply to a real navigation (currently just
			// mail_ui::ajax_view()'s composefromdraft redirect) - see explicitBootstrap's own docblock.
			const params = new URLSearchParams(window.location.search);
			const from = (this.explicitBootstrap ? this.explicitBootstrap.from : params.get('from')) as
				'reply' | 'reply_attachments' | 'reply_all' | 'forward' | 'composeasnew' | 'composefromdraft' | null;
			const id = this.explicitBootstrap ? this.explicitBootstrap.sourceId : params.get('id');
			const mode = this.explicitBootstrap ? this.explicitBootstrap.mode : params.get('mode');
			// Only ever set for a reply/forward started from mail_ui::displayMessage()'s "view an
			// attached message" popup (that popup's own `mail_id`/`part` GET params, threaded
			// through MailApp.composeMessage() -> either compose.php's own `part` query param, or
			// explicitBootstrap's own `part` field for the mobile/narrow-viewport inline-dialog path
			// - see MailApp.openComposeDialog()). See importAttachedMessageToDrafts() below for why
			// this exists at all (ticket #124821).
			const part = this.explicitBootstrap ? (this.explicitBootstrap.part || null) : params.get('part');
			if (from === 'forward' && mode === 'forwardasattach')
			{
				await this.bootstrapForwardAsAttachment((id || '').split(',').filter(Boolean));
			}
			else if (from === 'composeasnew' && id)
			{
				await this.bootstrapComposeAsNew(id);
			}
			else if (from === 'composefromdraft' && id)
			{
				await this.bootstrapDraft(id);
			}
			else if (from === 'reply' || from === 'reply_attachments' || from === 'reply_all' || from === 'forward')
			{
				let sourceId = id;
				if (sourceId && part)
				{
					// Materialize the attached message as a real Drafts entry first, then reply to
					// THAT instead of the outer/carrying message - see importAttachedMessageToDrafts()'s
					// own docblock (ticket #124821: replying from this popup silently replied to the
					// wrong, outer message). Deliberately done here, inside the already-open compose
					// popup/window, rather than before composeMessage() opened it - window.open()
					// must stay synchronous with the user's click to avoid the browser's popup blocker
					// (see MailApp.openComposePopupUrl()'s own comment on that same constraint), so
					// there was never an opportunity to await this any earlier.
					try
					{
						sourceId = await this.app.jmap.importAttachedMessageToDrafts(sourceId, part);
					}
					catch (e)
					{
						console.error('MailCompose.bootstrapCompose(): failed to import the attached message into Drafts, replying to the containing message instead', e);
						// sourceId stays as the outer/containing message - same behaviour as before
						// this feature existed, never worth blocking compose on
					}
				}
				if (sourceId)
				{
					await this.bootstrapReply(sourceId, from);
					// a real reply already has "to" filled in from the original sender - unlike
					// "forward" (from's other case here), which leaves "to" genuinely empty for the
					// user to pick a recipient, so the template's own default autofocus on "to"
					// stays correct for that one case.
					focusBody = from !== 'forward';
				}
				else
				{
					await this.bootstrapSignature();
				}
			}
			else
			{
				await this.bootstrapSignature();
			}
		}
		finally
		{
			this.bootstrapping = false;
		}
		// Every path above may have left mimeType and "which body container is actually visible"
		// out of sync - bootstrapReply()/bootstrapComposeAsNew() already call
		// syncMimeTypeContainers() themselves once they know their own source message's mimeType,
		// but bootstrapSignature()'s blank-new-compose case never did, relying entirely on the
		// container's own one-shot server-side "disabled" default matching whatever mimeType
		// widget default happened to apply - found live 2026-09-14 (ralf, reproducing the
		// distribution-list body-loss report): HTML checkbox showed checked, but the HTML
		// container stayed disabled from that stale default while the PLAINTEXT container was the
		// one actually visible - ralf's own "no TinyMCE shows but a et2-textarea" observation was
		// literally the plaintext et2-textarea being shown, not a TinyMCE init race. Typing into
		// the visible (plaintext) widget while every send/signature code path reads mail_htmltext
		// instead (mimeType said true) loses the body deterministically, no timing involved at
		// all. Calling this here unconditionally, after every path above, guarantees the visible
		// container always matches mimeType by the time bootstrap finishes - a no-op for the
		// reply/forward/composeasnew paths that already call it themselves.
		this.syncMimeTypeContainers(this.et2.getWidgetById('mimeType')?.get_value() !== false);

		// compose.xet's own "to" field is the only widget with autofocus="true" - correct for a
		// genuinely blank compose, but a real reply's own "to" is already filled in from the
		// original sender, so the user almost always wants to start typing their reply immediately
		// instead (found live 2026-09-18, ticket #124821: "reply to incoming mail: the cursor starts
		// in the 'to' line, instead of at the start of the content of the mail"). Deliberately NOT
		// applied to "forward" (leaves "to" genuinely empty - see focusBody's own assignment above),
		// composeasnew, or composefromdraft (reopening a draft/sent message, not "replying" to
		// someone - ralf: "that is for replies, not new compose"). Runs after
		// syncMimeTypeContainers() above so it focuses whichever body container is actually visible.
		if (focusBody)
		{
			const bodyWidget : any = this.currentBodyWidget();
			await bodyWidget?.focus?.();
			// Live report 2026-10-12 (ralf): a plain-text reply's freshly populated textarea left
			// the caret at value.length - the very end, after the quote AND the signature
			// composeBodyWithSignature() appends below it - instead of at offset 0, where the
			// leading blank line it builds for a reply is meant to be typed into. A bare focus()
			// on a native <textarea> (Et2Textarea/Shoelace's SlTextarea) does not reset the caret
			// the way a contentEditable region does, which is why the HTML/TinyMCE case (Et2HtmlArea.
			// focus(), also just a plain focus() with no positioning code of its own) happens to
			// land correctly - incidentally, not from any deliberate positioning either mode has.
			if (bodyWidget?.id === 'mail_plaintext' && typeof bodyWidget.setSelectionRange === 'function')
			{
				bodyWidget.setSelectionRange(0, 0);
				const textarea = bodyWidget.getDOMNode?.()?.shadowRoot?.querySelector('textarea');
				if (textarea)
				{
					textarea.scrollTop = 0;
				}
			}
		}

		// doc/ai/projects/mail-compose-jmap-migration.md, Step 4 - the widget set_value() calls
		// above (recipient/subject/body/signature) mark the form dirty exactly like a real user
		// edit would, unlike the classic path's server-rendered initial content, which is the
		// dirty-tracker's own clean baseline from the start - found live 2026-08-27 (ralf: closing
		// a freshly-opened, untouched reply popup showed the "unsaved changes" prompt).
		// etemplate2.resetDirty() (extracted from load()'s own identical post-load reset, ralf's
		// suggestion) resets every input widget's dirty flag back to clean once this bootstrap's
		// own programmatic population is done, so only a REAL subsequent user edit trips the
		// prompt again.
		// carryForwardAttachments() (if it ran) rebuilds the attachments grid's rows via
		// set_value(), which creates brand new row widgets (incl. an et2_IInput delete button per
		// row) - that rebuild's own child-widget creation/upgrade isn't awaited by set_value()
		// itself (a plain void-returning legacy et2_grid method, no updateComplete to await), so a
		// resetDirty() called immediately after can run BEFORE those new widgets finish settling,
		// missing them entirely - they never get their clean baseline, so the close-prompt trips
		// even though nothing was actually edited (found live 2026-08-31, reply-with-attachments
		// only - every other set_value() call in this method targets an already-existing widget,
		// no comparable gap). One extra macrotask is enough for anything already queued to finish.
		await new Promise((resolve) => setTimeout(resolve, 0));
		this.et2.getInstanceManager().resetDirty();

		// A reply/forward/composeasnew's real subject only lands via this bootstrap's own
		// subject.set_value() call above - unlike Et2Select, Et2Textbox's set_value() does NOT
		// fire a 'change' event, so compose.xet's own subject
		// onchange="app.mail.compose.subject2title" wiring never runs for it (confirmed live
		// 2026-09-07: title stayed stuck on the generic fallback MailApp.getWindowTitle() already
		// set from et2_ready(), which necessarily ran before this bootstrap's own async JMAP fetch
		// populated a real subject at all). Classic compose() never had this gap - the server
		// already computed the real subject into initial content before et2_ready() ever ran.
		this.app._set_Window_title();
	}

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 4 - fetches the original message via
	 * JMAP (MailJmap.fetchForReply()) and populates subject/body (+ recipients/threading-headers
	 * for an actual reply) for all three JMAP-mode "compose from an existing message" cases:
	 * plain reply, reply-with-attachments, and single-message inline forward.
	 * mail_compose::compose()'s own matching "$jmapReplySkip" guard already skipped the classic
	 * getComposeFrom()/getReplyData() fetch+derive entirely for all three (found live 2026-08-27:
	 * that raw IMAP fetch could take ~20s against this account's backend, with no real safety-net
	 * value either - if the JMAP fetch fails, the same backend's classic IMAP fetch failing/being
	 * just as slow is at least as likely, not a genuinely independent fallback) - so unlike
	 * bootstrapSignature()'s new-compose case, there is now NO server-rendered content behind this
	 * at all. A JMAP failure here is surfaced as a visible error rather than silently leaving a
	 * blank compose that looks like an intentional new message (missing "Re:"/"[FWD]", no
	 * recipient, no quote) - never worth risking that being mistaken for done.
	 *
	 * @param mode 'reply': recipients + threading headers set, no attachments carried. 'forward':
	 *  same fetch/quote/identity-matching, but no recipients or threading headers - forwarding
	 *  isn't a reply-thread continuation - and "[FWD] " subject prefix instead of "Re: ", matching
	 *  classic getForwardData()'s own convention (which, for its own inline mode, is itself built
	 *  by calling getReplyData() for the body/quote and then discarding its to/cc/in-reply-to
	 *  side effects - the same composition this reuses). 'reply_attachments': same as 'reply' plus
	 *  attachment carry-forward. Attachments are ALSO carried forward for 'forward' (ralf,
	 *  2026-08-31: "same thing as reply with attachments, just not setting To") - matching
	 *  classic's own getForwardData() non-asmail branch, which populates attachments unconditionally.
	 */
	/**
	 * Merges the account's own "predefined compose addresses" preference (an admin/user-configured
	 * default to/cc/bcc added to every outgoing compose - mail/src/Compose.php's own
	 * ajax_getComposeToolbarData(), `$profileID.'_predefined_compose_addresses'`) into the current
	 * to/cc/bcc widget values.
	 *
	 * Needed because bootstrapReply()/bootstrapComposeAsNew() both unconditionally CLEAR cc/bcc
	 * before repopulating from the source message (see their own docblocks - a real fix for a real
	 * 2026-08-27 bug where a stale value from a PREVIOUS reply/reopened draft otherwise leaked into
	 * an unrelated one) - which also wiped out this preference-driven baseline every time, even
	 * though Compose.php's own server-rendered initial content had already seeded it. Found live
	 * 2026-09-14 (ralf, relaying a real user's report, Sebastian): predefined Bcc addresses
	 * correctly applied to a genuinely blank new compose, but were shown briefly then cleared for
	 * reply/reply-all. Classic mail_compose.inc.php's own compose() merged this preference in
	 * completely unconditionally, for every `from=` mode alike (reply/reply_all/forward/blank) -
	 * this is a real behaviour regression from that, not an intentional scope narrowing, so this
	 * re-reads the SAME preference directly (rather than trusting whatever's still sitting in the
	 * widget) and re-applies it every time, appending onto whatever the reply/draft/new-compose
	 * logic already put there instead of replacing it.
	 *
	 * @param profileID account/profile id whose preference to read
	 */
	private applyPredefinedComposeAddresses(profileID : string) : void
	{
		const preset = this.egw.preference(profileID + '_predefined_compose_addresses', 'mail') as
			Record<string, string[]> | undefined;
		if (!preset || typeof preset !== 'object') return;

		for (const field of ['to', 'cc', 'bcc'])
		{
			const values = preset[field];
			if (!Array.isArray(values) || !values.length) continue;
			const widget : any = this.et2.getWidgetById(field);
			if (!widget) continue;
			const current : string[] = widget.getValue() || [];
			const merged = [...current];
			for (const value of values)
			{
				if (!merged.includes(value)) merged.push(value);
			}
			widget.set_value(merged);
		}
	}

	private async bootstrapReply(sourceId : string, mode : 'reply' | 'reply_attachments' | 'reply_all' | 'forward') : Promise<void>
	{
		const context = await this.app.jmap.fetchForReply(sourceId);
		if (!context)
		{
			this.egw.message(this.egw.lang('Failed to load original message(s)'), 'error');
			return;
		}
		// Autocrypt Phase 5 item 4's remaining wiring (2026-09-09, doc/ai/projects/
		// mail-pgp-signature-verification.md) - a valid `Autocrypt:` header on the message being
		// replied/forwarded to feeds the SAME consent-dialog/auto-add mechanism the inline-key case
		// already uses (MailApp.pgpAutoOfferAddToContact(), mail/js/app.ts). Deliberately NOT
		// awaited - this is a side offer, not something that should slow down or risk breaking the
		// actual reply/forward bootstrap below if key parsing/dialog code throws; `.catch()` instead
		// of letting a rejection go unhandled. The fetchForReply()/parseAutocryptHeader()/
		// autocryptResultToPgpOffer() pipeline feeding this is live-verified against a real message +
		// real Stalwart (see AUTOCRYPT_HEADER_PROPERTY's own docblock, mail/js/jmap.ts) - only this
		// exact call site (the dialog/silent-add actually firing) wasn't itself clicked through live.
		if (context.autocrypt)
		{
			MailJmap.autocryptResultToPgpOffer(context.autocrypt).then((offer) =>
			{
				if (offer) this.app.pgpAutoOfferAddToContact({...offer, preferEncrypt: context.autocrypt.preferEncrypt});
			}).catch((e) => console.error('MailCompose.bootstrapReply(): Autocrypt key offer failed', e));
		}
		const isForward = mode === 'forward';
		// classic mail_compose.inc.php's own $isReply flag (getComposeFrom()) is set for an inline
		// forward too, not just a true reply - it really means "quote-style compose", governing
		// signature placement (applySignatureForCurrentIdentity() below), not literally "is a reply".
		this.isReplyCompose = true;
		this.replyThreadingHeaders = isForward ? null : {
			inReplyTo: context.inReplyTo, references: context.references,
			threadTopic: context.threadTopic, threadIndex: context.threadIndex, listId: context.listId,
		};
		this.sourceMessagesToFlag = {rowIds: [sourceId], forwarded: isForward};

		const identities = await this.selectIdentityForRecipients(context);

		let subject : string;
		if (isForward)
		{
			// always prepended, no "already has [FWD]" dedup check - matches getForwardData()'s
			// own unconditional "[FWD] " . ... (unlike reply's own "don't double up Re:" check)
			subject = '[FWD] ' + context.subject;
		}
		else
		{
			if (mode === 'reply_all')
			{
				// matches getReplyData()'s own 3-loop mode='all' logic exactly: the primary
				// reply-to-or-from target is ALWAYS included (unlike plain reply, which only ever
				// uses replyTo when present) - if Reply-To differs from From, both end up in `to`,
				// same as classic. original to/cc are added minus anything already in `to`/`cc`
				// and minus any of the account's OWN addresses (across every identity, not just
				// the currently-selected one) - never reply to/cc yourself.
				const ownEmails = new Set(identities.map((i) => String(i.email).toLowerCase()));
				const seen = new Set<string>();
				const to : {name? : string, email : string}[] = [];
				const cc : {name? : string, email : string}[] = [];
				const addUnique = (list : {name? : string, email : string}[], target : {name? : string, email : string}[]) =>
				{
					for (const a of list)
					{
						const key = a.email.toLowerCase();
						if (ownEmails.has(key) || seen.has(key)) continue;
						seen.add(key);
						target.push(a);
					}
				};
				if (context.replyTo?.length) addUnique(context.replyTo, to);
				addUnique(context.from, to);
				addUnique(context.to, to);
				addUnique(context.cc, cc);
				this.et2.getWidgetById('to')?.set_value(to.map(formatJmapAddress));
				// unconditional, even when cc is empty - found live 2026-09-08 (ralf: Cc addresses
				// from a previous reply kept showing up on a LATER, unrelated reply): the old
				// `if (cc.length)` guard here left whatever was already sitting in the widget
				// untouched whenever the CURRENT original message happened to have no Cc of its
				// own. applyPredefinedComposeAddresses() below re-applies the account's own
				// predefined-address baseline afterward, so this no longer also wipes that out.
				this.et2.getWidgetById('cc')?.set_value(cc.map(formatJmapAddress));
				this.et2.getWidgetById('bcc')?.set_value([]);
			}
			else
			{
				const to = (context.replyTo?.length ? context.replyTo : context.from).map(formatJmapAddress);
				this.et2.getWidgetById('to')?.set_value(to);
				// a plain (non-reply-all) reply never carries the original's own Cc/Bcc forward, but
				// the widgets still need to be explicitly cleared first - see the reply-all branch's
				// own docblock above for why leaving them untouched leaks a stale prior value into a
				// reply that should start with none.
				this.et2.getWidgetById('cc')?.set_value([]);
				this.et2.getWidgetById('bcc')?.set_value([]);
			}
			// "Re: " is hardcoded, not translated, matching the classic getReplyData()'s own convention
			subject = /^re:/i.test(context.subject.trim()) ? context.subject : 'Re: ' + context.subject;
		}
		this.et2.getWidgetById('subject')?.set_value(subject);
		this.applyPredefinedComposeAddresses(context.profileID);
		// fieldExpanderInit() (app.ts's own post-load call) already ran BEFORE this bootstrap ever
		// populated cc/bcc - it only shows a header row whose widget already has a value AT THAT
		// TIME, so a client-only-populated cc/bcc stays hidden behind its "..." expander despite
		// having an address in it now (found live 2026-08-31, ralf: "it's something is set there...
		// we should also show them if we put an address there"). Re-running it now (unconditionally
		// - cc/bcc may have just been populated by applyPredefinedComposeAddresses() above even when
		// the reply itself had none of its own) re-evaluates every row (cc/bcc/folder/replyto/from)
		// against their CURRENT values.
		this.fieldExpanderInit();

		// mail's own "Reply message type" preference (replyOptions, mail/inc/class.mail_hooks.inc.php)
		// - 'none' (default) "use source as displayed" (this method's own long-standing behaviour,
		// kept as the fallback), 'html'/'text' unconditionally FORCE that mimeType regardless of the
		// original message's own format. Never consulted at all by this JMAP-native bootstrap before
		// (found live 2026-09-18, ticket #124821: "wenn man auf reine Textmails antwortet wird trotz
		// Einstellung beim Antworten/Weiterleiten 'HTML erzwingen', nicht der HTML Editor sondern der
		// normale Texteditor angezeigt" - replying to a plain-text mail always opened the plain-text
		// editor even with "force html" set) - the classic, now-removed mail_compose::compose() read
		// this same preference for both reply AND forward (its own help text: "start reply messages
		// with mime type plain/text or html or try to use the displayed format").
		const replyOptions = this.egw.preference('replyOptions', 'mail');
		const isHtml = replyOptions === 'html' ? true : replyOptions === 'text' ? false : context.mimeType === 'html';
		this.et2.getWidgetById('mimeType')?.set_value(isHtml);
		this.syncMimeTypeContainers(isHtml);
		const quoted = this.app.jmap.quoteOriginalMessage(context, isHtml);
		await this.applySignatureForCurrentIdentity(quoted, this.isReplyCompose);

		if ((mode === 'reply_attachments' || isForward) && context.attachments.length)
		{
			this.carryForwardAttachments(context.attachments, context.profileID);
		}
	}

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 4 follow-up (ralf, 2026-08-31: "I run
	 * into a mail reply/forward mode we missed before... called Compose in EGroupware, most
	 * clients call it Compose as new") - re-fetches the source message via JMAP and copies its
	 * to/cc/bcc/subject/mimeType/body/attachments verbatim, matching classic getDraftData()'s own
	 * "reopen this message as if it were still being composed" behaviour: unlike bootstrapReply(),
	 * there is no quoting/attribution (quoteOriginalMessage() never runs here) and no RFC 5322
	 * threading headers (this is a fresh message, not a reply-thread continuation) - the original's
	 * own Bcc is carried forward too (JmapReplyContext.bcc exists only for this caller; a real
	 * reply/forward never reuses the original's Bcc).
	 *
	 * mail_compose.inc.php's own "$jmapReplySkip" guard already skips the classic
	 * getComposeFrom()/getDraftData() fetch for this case too.
	 *
	 * @return the fetched context, or null if the fetch failed (an error was already shown) -
	 *  bootstrapDraft() uses this to know whether it's safe to go on and set jmapDraftEmailId
	 */
	private async bootstrapComposeAsNew(sourceId : string) : Promise<JmapReplyContext | null>
	{
		const context = await this.app.jmap.fetchForReply(sourceId);
		if (!context)
		{
			this.egw.message(this.egw.lang('Failed to load original message'), 'error');
			return null;
		}
		this.isReplyCompose = false;
		this.replyThreadingHeaders = null;
		// before the signature insertion below, which reads the selected identity
		if (!(await this.selectIdentityMatchingFrom(context)))
		{
			await this.applyPreferredIdentityForNewCompose();
		}

		// cc/bcc unconditional (even when empty) - found live 2026-09-08 (see bootstrapReply()'s
		// own identical fix): an `if (context.cc.length)` guard here left whatever was already
		// sitting in the widget untouched whenever the reopened draft itself had no Cc/Bcc of its
		// own. applyPredefinedComposeAddresses() below re-applies the account's own
		// predefined-address baseline afterward, so this no longer also wipes that out.
		this.et2.getWidgetById('to')?.set_value(context.to.map(formatJmapAddress));
		this.et2.getWidgetById('cc')?.set_value(context.cc.map(formatJmapAddress));
		this.et2.getWidgetById('bcc')?.set_value(context.bcc.map(formatJmapAddress));
		this.et2.getWidgetById('subject')?.set_value(context.subject);
		this.applyPredefinedComposeAddresses(context.profileID);
		// fieldExpanderInit() (app.ts's own post-load call) already ran BEFORE this bootstrap ever
		// populated cc/bcc - it only shows a header row whose widget already has a value AT THAT
		// TIME, so a client-only-populated cc/bcc stays hidden behind its "..." expander despite
		// having an address in it now (found live 2026-08-31). Re-running it unconditionally
		// (cc/bcc may have just been populated by applyPredefinedComposeAddresses() above even when
		// the reopened draft had none of its own) re-evaluates every row (cc/bcc/folder/replyto/
		// from) against their CURRENT values.
		this.fieldExpanderInit();

		const isHtml = context.mimeType === 'html';
		this.et2.getWidgetById('mimeType')?.set_value(isHtml);
		this.syncMimeTypeContainers(isHtml);

		// classic getComposeFrom()'s own "$suppressSigOnTop = true" for a non-empty body - the
		// original content already carries whatever signature it originally had, so inserting a
		// fresh one on top/below would duplicate it. An empty body (rare - normally only a
		// genuinely blank draft) falls through to the same signature-insertion a brand new compose
		// gets.
		if (context.body.trim())
		{
			await this.setBodyValue(context.body);
			// see lastKnownSignatureIdentity's own docblock - the identity selected right above is
			// only a PRESUMPTION of whose signature is already sitting in this inherited body
			// (correct for the common case: re-editing your own previous message under the same
			// identity), consulted only as a fallback, never acted on blindly.
			this.lastKnownSignatureIdentity = String(this.et2.getWidgetById('mailaccount')?.get_value() ?? '') || null;
		}
		else
		{
			await this.applySignatureForCurrentIdentity('', false);
		}

		if (context.attachments.length)
		{
			this.carryForwardAttachments(context.attachments, context.profileID);
		}
		return context;
	}

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md - true draft continuation (2026-09-02, ralf:
	 * "what apart from the toggle would make it not eligible" -> jmapEligible()'s classic
	 * uid/folder-attachment guard exists mainly for THIS case). Delegates entirely to
	 * bootstrapComposeAsNew() (same fetchForReply() re-fetch, same "copy verbatim, no
	 * quoting/threading-headers" shape - classic getDraftData()'s own behaviour) with exactly one
	 * addition: `this.jmapDraftEmailId` is set to the draft's own emailId once that succeeds, so the
	 * FIRST save/send in this new session deletes the ORIGINAL draft afterward -
	 * MailJmap.saveDraft()'s/sendNewEmail()'s own existingDraftEmailId param already implements
	 * exactly this "create new, then destroy the previous copy" cleanup for ordinary same-session
	 * autosave; resuming an old draft is just priming that same mechanism with a PRE-EXISTING id
	 * instead of one this session created itself. Guarded on bootstrapComposeAsNew()'s own context
	 * return (null on a failed fetch, already surfaced as an error there) - setting jmapDraftEmailId
	 * after a failed load would wrongly mark this session as "responsible" for deleting the real
	 * original draft despite never having loaded its content.
	 *
	 * mail_ui::displayMessage()'s own classic Drafts/Templates redirect (mail_ui.inc.php) now
	 * appends `&jmap=1` for a JMAP-native row too (2026-09-02 follow-up - previously skipped
	 * outright, since resolving "is this a Drafts folder" needed the same costly per-message
	 * EMAILID search this whole project avoids; fixed there by checking the folder's cheap JMAP
	 * `role` property instead, keyed by the already-eager folderID) when the jmapCompose preference
	 * is on - mail_compose.inc.php's own $jmapReplySkip already recognizes 'composefromdraft' too.
	 */
	private async bootstrapDraft(sourceId : string) : Promise<void>
	{
		const context = await this.bootstrapComposeAsNew(sourceId);
		if (!context) return;
		this.jmapDraftEmailId = this.app.jmap.messageReference(sourceId).emailId;
	}

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 4 - "Forward as attachment"
	 * ($_GET['mode']==='forwardasattach'), one or more source messages, each attached whole as a
	 * message/rfc822 file rather than quoted inline - matches classic getForwardData()'s own asmail
	 * branch (one addMessageAttachment(..., 'MESSAGE/RFC822', ...) call per forwarded message), but
	 * via MailJmap.fetchForForwardAsAttachment()'s blobId reference instead of a classic
	 * uid/partID/folder-addressed attachment - no quoted body, no to/cc/threading-headers at all
	 * (a forward-as-attachment is otherwise a genuinely blank new message).
	 *
	 * Subject for multiple messages: classic getForwardData() overwrites sessionData['subject']
	 * once per loop iteration, so its own final subject is just the LAST message's own subject -
	 * an accident of the loop, not a deliberate design (ralf, 2026-08-31: use the FIRST message's
	 * subject instead here, a small deliberate improvement over that classic quirk).
	 */
	private async bootstrapForwardAsAttachment(sourceIds : string[]) : Promise<void>
	{
		const messages = await this.mergeForwardAttachments(sourceIds);
		if (!messages) return;	// already reported to the user

		this.isReplyCompose = true;
		const subject = '[FWD] ' + messages[0].subject;
		this.et2.getWidgetById('subject')?.set_value(subject);
		await this.applyPreferredIdentityForNewCompose();

		// no quoted body - still apply the normal new-message signature (classic getForwardData()
		// never suppresses it for this mode either, $suppressSigOnTop stays false)
		await this.applySignatureForCurrentIdentity('', this.isReplyCompose);
	}

	/**
	 * Fetch one or more messages' JMAP blobIds and merge them as message/rfc822 attachments into
	 * THIS compose - the reusable core of bootstrapForwardAsAttachment() (a fresh popup), also
	 * called directly by MailApp.setCompose() to merge a NEW forward-as-attachment action into an
	 * ALREADY-OPEN JMAP-mode compose window (doc/ai/projects/mail-compose-jmap-migration.md,
	 * "Merge into an already-open compose popup" - deliberately deferred 2026-08-31 for lack of
	 * any public cross-window state on this class; isJmapModeActive + this method are that state).
	 * Deliberately does NOT touch subject/isReplyCompose/signature - unlike a fresh popup, an
	 * already-open one may already have all three set by the user; only bootstrapForwardAsAttachment()
	 * (a genuinely blank new compose) does that, on top of this method.
	 *
	 * @return the fetched messages (subject/blobId/etc), or null if nothing could be fetched
	 *  (already reported to the user via this.egw.message())
	 */
	public async mergeForwardAttachments(sourceIds : string[]) :
		Promise<Awaited<ReturnType<MailJmap['fetchForForwardAsAttachment']>>[] | null>
	{
		if (!sourceIds.length)
		{
			this.egw.message(this.egw.lang('Failed to load original message(s)'), 'error');
			return null;
		}
		const results = await Promise.all(sourceIds.map((id) => this.app.jmap.fetchForForwardAsAttachment(id)));
		const messages = results.filter((r) : r is NonNullable<typeof r> => r !== null);
		if (!messages.length)
		{
			this.egw.message(this.egw.lang('Failed to load original message(s)'), 'error');
			return null;
		}

		// union, not overwrite - this same method can run again into an already-open compose
		// (see this method's own docblock), each time contributing more forwarded-as-attachment
		// sources that still need flagging once the compose actually sends.
		this.sourceMessagesToFlag = {
			rowIds: [...new Set([...(this.sourceMessagesToFlag?.rowIds ?? []), ...messages.map((m) => m.sourceRowId)])],
			forwarded: true,
		};

		const attachments = messages.map((m) => ({
			blobId: m.blobId,
			sourceRowId: m.sourceRowId,
			name: (m.subject || this.egw.lang('no subject')) + '.eml',
			type: 'message/rfc822',
			size: m.size,
		}));
		this.carryForwardAttachments(attachments, messages[0].profileID);
		return messages;
	}

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 4, attachment carry-forward slice -
	 * populate the attachments grid straight from the original message's own blobIds (already
	 * uploaded, on the SAME account - see MailJmap.fetchForReply()'s own docblock for why no
	 * download+reupload round-trip is needed here, unlike Step 3's uploadAttachmentsViaJmap()
	 * for a genuinely locally-staged file), mirroring checkSharingFilemode()'s own established
	 * "mutate the array manager, then re-push into the grid widget" pattern rather than the
	 * classic postback-based getAttachment()/addAttachment() cycle.
	 *
	 * Each row still needs a `tmp_name`-shaped id (the grid template's delete button embeds it,
	 * `delete[$row_cont[tmp_name]]`) for the classic per-row delete mechanism to keep working
	 * unchanged - a synthetic "jmap:<blobId>" stands in for a real staged-file tmp_name.
	 * `jmapBlobId` is the new marker `uploadAttachmentsViaJmap()` checks to skip the
	 * fetch+reupload step for a row that's already a ready-to-use JMAP blob reference.
	 */
	private carryForwardAttachments(attachments : JmapAttachment[], profileID : string) : void
	{
		this.mergeAttachmentEntries(attachments.map((a) => ({
			tmp_name: 'jmap:' + a.blobId,
			jmapBlobId: a.blobId,
			// the account the blob actually lives on (the message being replied to) - may
			// differ from currentProfileID() later if the user switches identity, kept per-row
			// so displayUploadedFile() always downloads from the right place.
			jmapProfileID: profileID,
			// forward-as-attachment only (see JmapAttachment.sourceRowId's own docblock) - lets
			// displayJmapBlobAttachment() open the ORIGINAL message's own display popup directly
			// instead of downloading the blob.
			...(a.sourceRowId ? {jmapSourceRowId: a.sourceRowId} : {}),
			name: a.name,
			type: a.type,
			size: a.size,
			// plain "attach" filemode's own icon, matching what a genuine upload gets server-side
			// (mail_compose.inc.php's own filemode_icon computation) - never per-mimetype
			filemode_icon: 'attach',
			filemode_title: '',
		})));
	}

	/**
	 * Shared "merge these already-row-shaped attachment entries into content.attachments and make
	 * the whole attachments UI actually visible" tail - factored out of carryForwardAttachments()
	 * (doc/ai/projects/mail-compose-jmap-migration.md's Step 4 carry-forward slice) so
	 * attachVfsFilesForCompose() (VFS-selected files, 2026-08-31 follow-up) can reuse the identical
	 * UI-sync logic for its own differently-shaped (`jmapVfsPath` instead of `jmapBlobId`) rows,
	 * without duplicating any of the widget-visibility fixes below.
	 *
	 * @param entries row-shaped attachment entries to append
	 * @param skipSizeWarning uploadFinish()'s own Tier-3 (forcedLink) merge passes true - its own
	 *  hard-limit message ("%1 is too large ... sent as a download link instead") already fully
	 *  explains the outcome, so warnAttachmentSizeLimit()'s generic soft-threshold message would
	 *  only ever be redundant noise right alongside it (the hard limit is always >= the soft one,
	 *  so crossing the former always also crosses the latter) - ralf, 2026-11-04: "I think we
	 *  should only have a single (translated) message, not two".
	 */
	private mergeAttachmentEntries(entries : any[], skipSizeWarning : boolean = false) : void
	{
		const content = this.et2.getArrayMgr('content');
		content.data.attachments = [
			...(content.data.attachments || []),
			...entries,
		];
		// checkSharingFilemode() skips everything while this is set - the server sets it for a
		// compose that opened without attachments, and no postback ever clears it here, so a
		// "Send files as" pick was ignored and the files still went out as attachments
		content.data.no_griddata = false;
		this.et2.setArrayMgr('content', content);
		if (!skipSizeWarning)
		{
			this.warnAttachmentSizeLimit(content.data.attachments);
		}
		content.data.attachmentsBlockTitle = content.data.attachments.length + ' ' + this.egw.lang('Attachments');
		const attachmentsWidget = this.et2.getWidgetById('attachments');
		attachmentsWidget?.set_value({content: content.data.attachments});
		// found live 2026-08-31: rows DID render into the DOM correctly (set_value() above works
		// fine), but stayed invisible - two separate ancestors both start disabled/collapsed for
		// an initial empty/no-attachments content and never got un-disabled: the et2-details
		// itself (Shoelace SlDetails under the hood, "!@attachments") AND, one level further up,
		// the WHOLE "et2_file mailUploadSection" box ("@no_griddata", server-computed as
		// `empty($content['attachments'])` - mail_compose.inc.php:1423) wrapping the attachments
		// details AND the filemode/expiration/password row below it. uploadStart() only ever
		// un-disables the et2-details (never had to touch the outer box, since a real upload's own
		// postback re-renders the whole popup with both flags correctly re-evaluated from
		// non-empty content from the start) - this client-only population never gets that server
		// re-render. `disabled`/`title` are one-shot expression bindings evaluated only at initial
		// render, not reactive to a later array-manager mutation either - set them directly on the
		// widgets instead of relying on @attachments/@no_griddata/@attachmentsBlockTitle
		// re-evaluating.
		const detailsWidget : any = attachmentsWidget?.getParent();
		detailsWidget?.set_disabled(false);
		const uploadSectionWidget : any = detailsWidget?.getParent();
		uploadSectionWidget?.set_disabled(false);
		if (detailsWidget)
		{
			// toggleOnHover="true" already reveals the body on hover - it should stay CLOSED on
			// load (ralf, 2026-08-31: "it should only open on hover, not permanent on first load"),
			// so `title`/`open` are deliberately left alone here.
			detailsWidget.title = content.data.attachmentsBlockTitle;
		}
		// un-disabling the whole "mailUploadSection" box above also exposes its OTHER child, the
		// "Send files as" filemode/expiration/password row (filemodeRow) - left enabled here
		// (2026-09-03): a non-'attach' filemode is no longer a jmapEligible() blocker, and
		// mail_compose::ajax_getAttachmentLinksBody() resolves a carry-forward attachment's bare
		// {jmapBlobId,...} reference into a real temp file (AttachmentJmap::fetchBlobBytes()) before
		// generating its share link, same as any other JMAP-mode attachment shape - see
		// currentEmailFields()'s own `forSend` handling.
		// the collapsed-details "summary" preview grid has NO id (deliberately, in the original
		// classic template - giving it one would create its OWN array-manager namespace/perspective
		// (et2_core_widget.ts's checkCreateNamespace(): any widget WITH an id always gets one),
		// breaking its row template's root-scoped "@attachments[0][...]" bindings, which are meant
		// to read the TRUE root content regardless of nesting - found live 2026-08-31 after trying
		// exactly that and getting a permanently empty summary for BOTH this slice and (if left in)
		// classic reply_attachments/forward). A direct loadFromXML() rebuild (found by walking the
		// unnamed tree instead of getWidgetById()) was tried next, but stayed empty too - this
		// grid's own getArrayMgr('content') is apparently NOT the same live instance
		// this.et2.setArrayMgr('content', content) updates (etemplate2's own controller-level
		// managers vs. the actual widget tree's delegated ones aren't the same object, it seems -
		// unconfirmed without deeper framework digging, and not worth more time chasing for a
		// purely cosmetic preview). Given direct set_value()-style population only reliably works
		// for widgets THIS code populates by explicit argument (the real "attachments" grid above),
		// not via array-manager re-evaluation - simplest robust fix: hide the classic (permanently
		// stale-for-this-case) preview outright, in favour of a plain, fully JS-driven replacement.
		const summaryBox : any = detailsWidget?.getChildren()
			?.find((c : any) => c.getDOMNode?.()?.getAttribute?.('slot') === 'summary');
		const summaryGrid : any = summaryBox?.getChildren?.()?.[0];
		summaryGrid?.set_disabled(true);
		// 1st attachment's own name (replacing the classic grid's job above, since it's hidden),
		// growing to fill the row (attachmentsSummaryName, "flex:1" in the .xet) - plus the same
		// "+N" convention as app.ts's own attachmentsBlock preview (`attachmentsBlockTitle =
		// _data.length > 1 ? \`+${_data.length-1}\` : ''`, for a RECEIVED message's attachment
		// list), right-aligned and bold, the count only - not the filename.
		this.et2.getWidgetById('attachmentsSummaryName')?.set_value(content.data.attachments[0].name);
		const moreCount = content.data.attachments.length - 1;
		this.et2.getWidgetById('attachmentsMoreText')?.set_value(moreCount > 0 ? '+' + moreCount : '');
		this._wireAttachmentDeleteHandlers();
	}

	/**
	 * attachmentsWidget.set_value({content: ...}) (mergeAttachmentEntries()/deleteAttachment()
	 * above) rebuilds each attachment row from compose.xet's own row template
	 * (`<et2-button-icon id="delete[$row_cont[tmp_name]]" ... onclick="app.mail.compose.
	 * deleteAttachment">`) client-side, from raw data - found live 2026-09-15 (ralf, relaying a
	 * real report): "wenn man Anhänge die schon hochgeladen sind ... wieder rauslöschen möchte
	 * dreht sich nur das Rad" (deleting an already-uploaded attachment just spins forever), for
	 * both a new compose's own upload AND a forwarded message's carried-over attachments - ie.
	 * EVERY attachment row, since JMAP-mode compose only ever populates this grid via set_value(),
	 * never a server-rendered initial page load. Root cause: a set_value()-rebuilt row's own
	 * `onclick="..."` STRING attribute never gets resolved into a real bound function the way a
	 * server-rendered (or otherwise template-parsed) row's does - the delete button's own
	 * `.onclick` stayed unresolved (Et2Widget._handleClick()'s own `typeof this.onclick ==
	 * 'function'` check fails, so it just returns true - a no-op, not a cancel).
	 * ButtonMixin._handleClick() (api/js/etemplate/Et2Button/ButtonMixin.ts) treats that truthy
	 * result as "nothing cancelled the click" and falls through to its own default action -
	 * submitting the whole popup's form, which JMAP mode has nothing server-side left to handle,
	 * hence the endless spinner.
	 *
	 * Fixed by explicitly assigning each delete button widget's `.onclick` property directly,
	 * bypassing the broken string-attribute resolution entirely - ButtonMixin._handleClick()
	 * already correctly short-circuits the form submit once `.onclick` is a real function
	 * returning false, exactly like a normally-resolved one would. Called after every
	 * attachmentsWidget.set_value() (both here and at the end of deleteAttachment() itself, so
	 * remaining rows stay wired after one is removed).
	 */
	private _wireAttachmentDeleteHandlers() : void
	{
		const content = this.et2.getArrayMgr('content');
		for(const attachment of (content.data.attachments || []))
		{
			const widget : any = this.et2.getWidgetById(`delete[${attachment.tmp_name}]`);
			if(widget)
			{
				widget.onclick = (_event : Event, w : any) => this.deleteAttachment(w);
			}
		}
	}

	/**
	 * Classic mail_compose.inc.php's own size-limit switch (attachment_limit_mb,
	 * mail_compose.inc.php:508-546) only ever ran for a classic uploadForCompose postback - a
	 * JMAP-mode local/VFS upload never went through that at all (found 2026-09-02 investigating a
	 * "attachments are always sent as sharing links, not real attachments" bug report: the
	 * mirror-image gap - this path had NO size awareness whatsoever).
	 *
	 * Originally (2026-09-02) this only WARNED, since auto-switching cleanly needs the file to
	 * exist somewhere `_getAttachmentLinks()` can share from, and a bare uploaded JMAP blob never
	 * did. That gap closed 2026-09-03 alongside the "Share-as-link attachments" fix: `filemodeRow`
	 * is no longer force-disabled for a carry-forward attachment, and
	 * `mail_compose::ajax_getAttachmentLinksBody()`'s `resolveJmapAttachmentsToFiles()` already
	 * downloads ANY JMAP-mode attachment shape (`{jmapBlobId,...}`/`{jmapVfsPath,...}`) into a real
	 * file before sharing it - `_getAttachmentLinks()` itself already knows how to share straight
	 * from a plain temp-dir path, exactly like a classic upload does, no VFS requirement at all.
	 * With that plumbing in place, this now matches classic's own auto-switch exactly (same
	 * message wording, `Vfs\Sharing::LINK`) instead of only warning - `currentEmailFields()`'s own
	 * `forSend` handling picks the new filemode up automatically on the next send, same as if the
	 * user had chosen it manually.
	 *
	 * `attachmentLimitMb` (server-computed, same default as classic's own
	 * self::$maxAttachmentSizeDefault) is exposed via mail_compose::compose()'s own $content, read
	 * fresh each call rather than cached once - the popup never reloads after this, but reading a
	 * possibly-absent value defensively costs nothing here.
	 */
	private warnAttachmentSizeLimit(attachments : any[]) : void
	{
		const limitMb = Number(this.et2.getArrayMgr('content').getEntry('attachmentLimitMb')) || 25;
		const totalMb = MailCompose.totalAttachmentSizeMb(attachments);
		if (totalMb <= limitMb)
		{
			return;
		}
		const filemodeWidget = this.et2.getWidgetById('filemode');
		if (!filemodeWidget || !filemodeWidget.get_value() || filemodeWidget.get_value() === 'attach')
		{
			filemodeWidget?.set_value('link');
			// EGroupware's own deliberate auto-switch counts as "explicitly chosen" too - see
			// explicitShareModeChosen's own docblock
			this.explicitShareModeChosen = true;
			// set_value() fires no change event, but the onchange (checkSharingFilemode()) must run:
			// it updates the row icons and inserts the download placeholder
			filemodeWidget?.dispatchEvent(new Event('change'));
			this.egw.message(this.egw.lang('The total size of the attachments exceeds the limit of %1 MB. Switched to download link', limitMb), 'warning');
		}
		else
		{
			this.egw.message(this.egw.lang('The total size of the attachments exceeds the limit of %1 MB', limitMb), 'warning');
		}
	}

	/**
	 * Pure/testable half of warnAttachmentSizeLimit() above: sum of every attachment's own `size`
	 * (bytes), converted to MB. A VFS-selected entry (vfsUpload()) carries a `size: 0` placeholder -
	 * its real size is never learned client-side - so it never contributes to the running total
	 * either way, same as classic's own size check only ever summing what it actually knows.
	 */
	static totalAttachmentSizeMb(attachments : {size? : number}[]) : number
	{
		const totalBytes = (attachments || []).reduce((sum, a) => sum + (Number(a?.size) || 0), 0);
		return totalBytes / (1024 * 1024);
	}

	/**
	 * Attachments grid's own "Delete" button (id="delete[<tmp_name>]", the bracket substituted
	 * per-row in the .xet) - without an onclick, a bracketed-id button submits the whole form,
	 * server-side dispatched by mail_compose.inc.php's own `$_content['attachments']['delete']`
	 * filter-by-tmp_name handling (classic mode keeps using exactly that, unchanged). In JMAP mode
	 * (ralf, 2026-08-31: "Deleting attachments during compose should be straight forward just
	 * removing them from the array they are tracked and the UI") this instead removes the row
	 * client-side only - no postback at all, same reasoning as every other JMAP-mode attachment
	 * path this session (a postback would re-run bootstrapReply()/lose unsent edits).
	 */
	deleteAttachment(widget : any) : boolean
	{
		if (!this.isJmapMode) return true;
		const match = /^delete\[(.*)\]$/.exec(String(widget?.id ?? ''));
		const tmpName = match?.[1];
		if (!tmpName) return true;
		const content = this.et2.getArrayMgr('content');
		content.data.attachments = (content.data.attachments || []).filter((a : any) => a.tmp_name !== tmpName);
		content.data.no_griddata = !content.data.attachments.length;
		this.et2.setArrayMgr('content', content);
		const attachmentsWidget = this.et2.getWidgetById('attachments');
		attachmentsWidget?.set_value({content: content.data.attachments});
		// set_value() above rebuilds every remaining row from scratch (same reason
		// _wireAttachmentDeleteHandlers()'s own docblock explains for mergeAttachmentEntries()) -
		// their own delete buttons need re-wiring too, or the NEXT delete click on any of them
		// would hit the exact same endless-spinner bug this method itself was called to fix.
		this._wireAttachmentDeleteHandlers();
		const detailsWidget : any = attachmentsWidget?.getParent();
		if (content.data.attachments.length)
		{
			content.data.attachmentsBlockTitle = content.data.attachments.length + ' ' + this.egw.lang('Attachments');
			if (detailsWidget) detailsWidget.title = content.data.attachmentsBlockTitle;
			this.et2.getWidgetById('attachmentsSummaryName')?.set_value(content.data.attachments[0].name);
			const moreCount = content.data.attachments.length - 1;
			this.et2.getWidgetById('attachmentsMoreText')?.set_value(moreCount > 0 ? '+' + moreCount : '');
		}
		else
		{
			// last attachment removed - re-collapse back to the initial "no attachments" state
			// (mirrors the disabled/collapsed start state carryForwardAttachments()/
			// mergeAttachmentEntries() un-hide from - see their own docblocks for why both
			// ancestors need touching directly rather than relying on @no_griddata/@attachments
			// re-evaluating).
			this.et2.getWidgetById('attachmentsSummaryName')?.set_value('');
			this.et2.getWidgetById('attachmentsMoreText')?.set_value('');
			detailsWidget?.set_disabled(true);
			const uploadSectionWidget : any = detailsWidget?.getParent();
			uploadSectionWidget?.set_disabled(true);
		}
		this.recomputeFilemodeLock();
		return false;
	}

	/**
	 * Resolve the identity for a reply/forward per the "Default identity for compose" preference
	 * (mail/defaultIdentity, mail/inc/class.mail_hooks.inc.php).
	 *
	 * Ticket #125092 follow-up (Ingo, live: "beim Antworten auf eine Mail springt die Identität
	 * aber wieder zurück auf die Standard-Identität" - replying briefly showed the correct
	 * last-used identity, then snapped back to standard) - ralf+Birgit decided:
	 * a) the three PRE-EXISTING preference values ('last-used'/unset, 'default', 'personal') get
	 *    NO exception for reply/forward any more - each applies exactly as it does to a brand-new
	 *    compose (see preferredIdentityFromPreference()). Tracker #124251's own recipient-address
	 *    matching (replying "as" whichever of the account's own addresses the original message was
	 *    actually sent to - useful for a shared mailbox with several aliases) no longer runs for
	 *    any of these three.
	 * b) that recipient-matching behaviour survives, but ONLY as its own new, explicitly opt-in
	 *    preference value: 'default-matching' - "use the standard identity of the active account
	 *    for a new compose, but reply/forward prefers whichever identity the message was actually
	 *    addressed to" (exactly the OLD unconditional 'last-used' behaviour, now gated behind this
	 *    one value only).
	 *
	 * Two edge cases for the recipient-matching itself, 'default-matching' only (ralf, 2026-08-27,
	 * unchanged from the original #124251 fix):
	 * - No address matches at all (eg. the user was only bcc'ed) - falls through to the same
	 *   standard-identity resolution 'default-matching' uses for a brand-new compose.
	 * - More than one identity matches (eg. several aliases were all on the To/Cc) - prefer
	 *   keeping the current (last-used) selection if it happens to be among the matches, closest
	 *   to previous behaviour, rather than an arbitrary pick among equally-valid matches.
	 *
	 * Silently does nothing if identities can't be fetched either - same
	 * never-worth-blocking-compose-on philosophy as applySignatureForCurrentIdentity().
	 *
	 * Returns the fetched identities list (empty on failure) - also used by bootstrapReply()'s
	 * 'reply_all' mode to filter the account's own addresses out of the computed to/cc.
	 */
	private async selectIdentityForRecipients(context : JmapReplyContext) : Promise<any[]>
	{
		let identities : any[];
		try
		{
			identities = await this.app.jmap.getIdentities(context.profileID);
			this.augmentMailaccountOptions(context.profileID, identities);
		}
		catch (e)
		{
			return [];
		}
		if (this.egw.preference('defaultIdentity', 'mail') === 'default-matching')
		{
			const recipientEmails = new Set([...context.to, ...context.cc].map((a) => a.email.toLowerCase()));
			const matches = identities.filter((i) => recipientEmails.has(i.email.toLowerCase()));
			if (matches.length)
			{
				const [, currentIdentId] = String(this.et2.getWidgetById('mailaccount')?.get_value() ?? '').split(':', 2);
				const preferred = matches.find((i) => i.id === currentIdentId) ?? matches[0];
				this.et2.getWidgetById('mailaccount')?.set_value(`${context.profileID}:${preferred.id}`);
				return identities;
			}
			// no recipient match at all - fall through to the same standard-identity resolution
			// below that 'default-matching' also uses for a brand-new compose.
		}
		const preferredIdentity = this.preferredIdentityFromPreference(identities);
		if (preferredIdentity)
		{
			this.et2.getWidgetById('mailaccount')?.set_value(`${context.profileID}:${preferredIdentity.id}`);
		}
		return identities;
	}

	/**
	 * doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 3: the "Von" select (widget id
	 * 'mailaccount') is still the classic server-rendered dropdown (mail_compose::compose()'s own
	 * sel_options['mailaccount']), built with no idea a shared mailbox can be pinned as its own
	 * identity at all - pinning is a client-only preference the PHP side never sees.
	 * MailJmap.getIdentities() already returns the right DATA (one synthetic entry per pinned
	 * mailbox, tagged `sharedAccountId`), but nothing ever added it to this widget's own
	 * select_options, so there was no way to actually PICK one here even though sending as one
	 * already worked once selected (resolveComposeContext() only cares about the chosen compound
	 * value, not where the option came from) - found live 2026-12-30, ralf.
	 *
	 * Called right after every one of this method's siblings' own getIdentities() fetch (each
	 * already needs the list for its own purposes, so this just piggy-backs on those instead of
	 * needing a separate pass) - idempotent (checked by compound value), so calling it repeatedly
	 * across several bootstrap paths/identity switches is harmless.
	 */
	private augmentMailaccountOptions(profileID : string, identities : any[]) : void
	{
		const widget : any = this.et2.getWidgetById('mailaccount');
		if (!widget) return;
		const existing : any[] = widget.select_options || [];
		const existingValues = new Set(existing.map((o : any) => o.value));
		const newOptions = identities
			.filter((i) => i.sharedAccountId && !existingValues.has(`${profileID}:${i.id}`))
			.map((i) => ({value: `${profileID}:${i.id}`, label: `${i.name} <${i.email}>`}));
		if (newOptions.length)
		{
			widget.select_options = [...existing, ...newOptions];
		}
	}

	/**
	 * 'default' = the account's own STANDARD identity - Mail\Account's own `ident_id` property,
	 * the `egw_ea_accounts.ident_id` column (admin-settable, see Account::IDENTITY_JOIN), not
	 * always the same as "ident_id == acc_id" (ralf, ticket #125092: that equivalence only holds
	 * as long as nobody ever created another identity for the account). Api\Mail\Jmap\
	 * Identity::synthesize() resolves this server-side and sends it down as each identity's own
	 * `isStandard` flag - this method just reads it, it has no way to determine "standard" from
	 * the id alone. Falls back to the lowest-id identity if, for some reason, none is flagged
	 * `isStandard` at all (shouldn't normally happen - defensive only).
	 *
	 * Was: "lowest ident_id among this account's identities" (a customer via Birgit/Ingo: "es
	 * ist aber immer eine andere Einstellung gesetzt" - not reliably right, since ADDITIONAL
	 * identities get their own ident_id from the identities table's own global auto-increment,
	 * unrelated to the account's real standard-identity column) - the classic, now-deleted
	 * mail_compose.inc.php's get_preferred_identity() this used to replicate exactly had the exact
	 * same "lowest ident_id" assumption, so this was usually only coincidentally right, on an
	 * account nobody had added extra identities to.
	 *
	 * 'personal' = the first identity flagged `isPersonal` - `egw_ea_identities.account_id` equals
	 * the CURRENT user's own account_id (ralf, ticket #125092: NOT simply "any identity other than
	 * the standard one" - a general/shared ADDITIONAL identity, `account_id=0` same as the
	 * standard one's, would wrongly match that). Falls back to the standard one if the account has
	 * no genuinely personal identity of its own at all (eg. only general ones, or just the one).
	 *
	 * 'default-matching' = same as 'default' (the standard identity) as far as THIS method is
	 * concerned - selectIdentityForRecipients()'s own reply/forward-only recipient-address
	 * matching (ralf+Birgit, ticket #125092 follow-up) runs BEFORE this method is even reached for
	 * that one preference value, and only falls through to here when it found no match - see that
	 * method's own docblock for the full precedence.
	 *
	 * Returns null for the 'last-used'/unset preference (the everyday case, no override, NO
	 * exception for reply/forward any more either - ralf+Birgit, same follow-up) or an account with
	 * no identities - both match the classic function's own no-op returns.
	 */
	private preferredIdentityFromPreference(identities : any[]) : any | null
	{
		const pref = this.egw.preference('defaultIdentity', 'mail');
		if (!pref || pref === 'last-used' || !identities.length)
		{
			return null;
		}
		const sorted = [...identities].sort((a, b) => parseInt(a.id) - parseInt(b.id));
		const standard = sorted.find((i) => i.isStandard) ?? sorted[0];
		if (pref === 'default' || pref === 'default-matching')
		{
			return standard;
		}
		if (pref === 'personal')
		{
			// Birgit, ticket #125092: "bei 'personal' ... wird die letzte persönliche angezogen und
			// nicht die Erste" - picking from the plain `identities` array used whatever order the
			// server happened to return them in (Account::identities()'s own ORDER BY account_id,
			// ident_realname, ident_org, ident_email - NOT ident_id), so a user with several personal
			// identities got an arbitrary one, not their first/lowest-id one. The classic, now-deleted
			// get_preferred_identity()'s own 'personal' always meant "lowest ident_id among the
			// matching ones" - `sorted` (already lowest-id-first) is what must be searched here, same
			// as the isStandard fallback above.
			const personal = sorted.find((i) => i.isPersonal);
			return personal ?? standard;
		}
		return null;
	}

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 4 - bootstrap the signature for a
	 * genuinely new blank compose opened with the JMAP toggle on. mail_compose::compose()'s own
	 * "$jmapModeNewCompose" guard already skipped server-side signature insertion for exactly
	 * this case (mirroring mail_ui::displayMessage()'s "minimal content, client fetches/builds
	 * the rest" pattern rather than pre-computing this server-side), so the body widget starts
	 * with whatever the template itself set (normally empty) - passed through as the pristine
	 * base rather than assumed empty, in case that ever changes.
	 */
	private async bootstrapSignature() : Promise<void>
	{
		if (!this.isJmapMode) return;
		await this.applyPreferredIdentityForNewCompose();
		await this.applySignatureForCurrentIdentity(String(this.currentBodyWidget()?.get_value() ?? ''));
	}

	/**
	 * "Edit as new"/draft-continuation (bootstrapComposeAsNew()) should reopen under the SAME
	 * identity the original message was actually sent/drafted as, when that identity still exists -
	 * unconditional, no `defaultIdentity` preference gate (unlike selectIdentityForRecipients()'s
	 * own reply/forward-only 'default-matching' opt-in, which matches against the RECIPIENT
	 * addresses instead) since this isn't about picking a preferred identity for a brand-new
	 * message, it's about preserving the identity of the message actually being re-edited. Ralf,
	 * 2026-10-30 (ticket #126191 follow-up ask): also makes lastKnownSignatureIdentity's own
	 * best-effort old-signature match (updateSignatureForIdentity()) far more likely to actually
	 * succeed on a later identity switch, since the presumed identity now usually IS the one the
	 * body's own inherited signature really belongs to, not whatever the generic
	 * preferred-identity preference happened to pick instead.
	 *
	 * @return true if a match was found and applied - caller skips its own generic
	 *  preferred-identity fallback (applyPreferredIdentityForNewCompose()) in that case; false for
	 *  no match (the original message's own From isn't any of this account's own identities - eg.
	 *  reopening something someone else sent you) or identities failing to load, either of which
	 *  falls through to that same generic fallback instead
	 */
	private async selectIdentityMatchingFrom(context : JmapReplyContext) : Promise<boolean>
	{
		let identities : any[];
		try
		{
			identities = await this.app.jmap.getIdentities(context.profileID);
			this.augmentMailaccountOptions(context.profileID, identities);
		}
		catch (e)
		{
			return false;
		}
		const fromEmails = new Set(context.from.map((a) => a.email.toLowerCase()));
		const match = identities.find((i) => fromEmails.has(i.email.toLowerCase()));
		if (!match) return false;
		this.et2.getWidgetById('mailaccount')?.set_value(`${context.profileID}:${match.id}`);
		return true;
	}

	/**
	 * "Default identity for compose" preference (mail/defaultIdentity) for a genuinely new, blank
	 * compose - selectIdentityForRecipients() already applies this same preference (plus, for
	 * 'default-matching' only, its own reply/forward recipient-address matching) for reply/forward,
	 * but a brand-new compose window never consulted it at all, unlike the classic, now-deleted
	 * mail_compose.inc.php's get_preferred_identity(), which ran for EVERY compose() call
	 * unconditionally - found live via ticket #124821 (2026-09-22): "die Einstellung dass immer die
	 * persönliche Signatur genommen werden soll wird nicht berücksichtigt" (the "always use my
	 * personal signature" setting isn't respected).
	 * Also used by bootstrapComposeAsNew() (compose as new, reopened drafts)
	 * and bootstrapForwardAsAttachment(),
	 * which have no recipients to match either. Leaves the
	 * server's own pre-selected identity (mail_compose.inc.php's LastSignatureIDUsed) untouched for
	 * 'last-used'/unset (the everyday case, see preferredIdentityFromPreference()'s own docblock).
	 */
	private async applyPreferredIdentityForNewCompose() : Promise<void>
	{
		const mailaccountValue = this.et2.getWidgetById('mailaccount')?.get_value();
		const [profileID] = String(mailaccountValue ?? '').split(':', 2);
		if (!profileID) return;
		let identities : any[];
		try
		{
			identities = await this.app.jmap.getIdentities(profileID);
			this.augmentMailaccountOptions(profileID, identities);
		}
		catch (e)
		{
			return;
		}
		const preferred = this.preferredIdentityFromPreference(identities);
		if (preferred)
		{
			this.et2.getWidgetById('mailaccount')?.set_value(`${profileID}:${preferred.id}`);
		}
	}

	/**
	 * Best-effort fallback for updateSignatureForIdentity() - see lastKnownSignatureIdentity's own
	 * docblock for why this exists and when it's actually consulted (only when neither the HTML
	 * marker nor the plain-text insertedSignatureBlock is there to find). Byte-for-byte prefix/
	 * suffix match only, against the trimmed body - no fuzzy matching, no attempt at a
	 * differently-reformatted copy of the same signature.
	 *
	 * @param body current body (HTML or plain text, matching `field`)
	 * @param field which of the identity's two signature variants to match against
	 * @return the body with that match removed, or null if nothing matched (caller leaves the body
	 *  untouched - the new signature just gets added alongside the old one for the user to clean up
	 *  themselves, same as if this fallback didn't exist at all)
	 */
	private async stripLastKnownSignature(body : string, field : 'htmlSignature' | 'textSignature') : Promise<string | null>
	{
		if (!this.lastKnownSignatureIdentity) return null;
		const [profileID, identId] = this.lastKnownSignatureIdentity.split(':', 2);
		let identities : any[];
		try
		{
			identities = await this.app.jmap.getIdentities(profileID);
			this.augmentMailaccountOptions(profileID, identities);
		}
		catch (e)
		{
			return null;
		}
		const signature = identities.find((i) => i.id === identId)?.[field]?.trim();
		if (!signature) return null;
		const trimmed = body.trim();
		if (trimmed.endsWith(signature))
		{
			return body.slice(0, body.lastIndexOf(signature));
		}
		if (trimmed.startsWith(signature))
		{
			return body.slice(body.indexOf(signature) + signature.length);
		}
		return null;
	}

	/**
	 * "From"/identity dropdown's change handler while isJmapMode (see submitOnChange()) - re-derive
	 * the pristine (signature-stripped) body, then insert the newly-selected identity's signature.
	 *
	 * HTML mode: locates the previously-inserted block by DOM id (MailJmap.SIGNATURE_MARKER_ID),
	 * not by matching the widget's current serialized HTML against a string captured earlier -
	 * found live 2026-09-03 (ralf's report) that TinyMCE re-serializes its own DOM on mere focus
	 * (no typing needed), which broke that match almost immediately. A real DOM element's `id`
	 * survives that re-serialization even though the surrounding markup's exact bytes don't, so
	 * removing by id stays reliable regardless of what TinyMCE has normalized elsewhere.
	 *
	 * Plain-text mode: unaffected by that (a plain `<textarea>` doesn't re-serialize anything), so
	 * still uses the original plain substring match against insertedSignatureBlock/
	 * signaturePlacement - see that field's own docblock.
	 */
	private async updateSignatureForIdentity() : Promise<void>
	{
		if (!this.isJmapMode) return;
		const widget = this.currentBodyWidget();
		const current = String(widget?.get_value() ?? '');
		const isHtml = this.et2.getWidgetById('mimeType')?.get_value() !== false;

		// composeBodyWithSignature() unconditionally (re-)adds its own leading blank line for a
		// reply/forward - so if one of the CORRECT type (matching the current rte_formatblock
		// preference) is already sitting at the very front, don't ask it to add another: leave that
		// line exactly as it is, empty or not - a user may already have started typing into it -
		// and only fall through to the normal "add one" behaviour when it's genuinely missing or
		// the wrong tag (eg. a leftover <p> from before a formatBlock preference change). Found live
		// 2026-09-22 (ralf): switching the signature repeatedly kept adding one more blank line in
		// front of the reply each time, since the OLD unconditional-add-every-time behaviour never
		// accounted for one already being there.
		// same collapse composeBodyWithSignature() itself applies (only 'div', from the "Small
		// Paragraph" preference, is special-cased - every other rte_formatblock value, eg. a
		// heading, still gets a plain leading <p>) - matching it here too so this tag-match check
		// actually recognizes what that function would produce, not the raw preference value.
		const startTag = normalizeFormatBlock(this.egw.preference('rte_formatblock', 'common')) === 'div' ? 'DIV' : 'P';
		let pristine = current;
		// The already-present leading block must be EXTRACTED out of pristine (not just detected)
		// and re-prepended onto the final result afterward, rather than left folded inside `body` -
		// found live 2026-09-22 (Ingo, placement 'top'/"signature above quoted text" specifically):
		// composeBodyWithSignature()'s 'top' branch builds `start + signatureBlock + body`, so a
		// leading block still sitting INSIDE `body` (with `start` suppressed via isReply:false) ends
		// up placed AFTER the newly-inserted signature block instead of before it - the user's own
		// typed text in that line appeared to "disappear" (really: shoved down past the signature,
		// easy to miss). 'below' placement never showed this (body always precedes the signature
		// there regardless), which is why the earlier fix's simpler suppress-only approach looked
		// correct when only tested against 'below'/'none'.
		let leadingBlockHtml : string | null = null;
		let hasRealContent = false;
		if (isHtml)
		{
			const doc = new DOMParser().parseFromString(current, 'text/html');
			const marker = doc.getElementById(MailJmap.SIGNATURE_MARKER_ID);
			if (marker)
			{
				marker.remove();
			}
			else
			{
				const stripped = await this.stripLastKnownSignature(doc.body.innerHTML, 'htmlSignature');
				if (stripped !== null) doc.body.innerHTML = stripped;
			}
			if (this.isReplyCompose)
			{
				// ticket #126191 follow-up (Ingo, 2026-10-09): a reply/forward's own intro can span
				// MULTIPLE typed paragraphs, not just one - recognizing only
				// doc.body.firstElementChild stranded every paragraph beyond the first behind the
				// signature on the next identity switch, same bug class the non-reply branch below
				// already covers. Collect every leading sibling up to (not including) the quote
				// boundary itself (quoteOriginalMessage()'s own structure:
				// fieldset.originalMessage, then blockquote[type="cite"]) instead of just the first
				// element - absent entirely for a quote-less mode (eg.
				// bootstrapForwardAsAttachment()), in which case this collects the WHOLE body,
				// which is exactly the right fallback (nothing to stay pinned "above a quote" that
				// doesn't exist).
				const quoteBoundary = doc.body.querySelector('fieldset.originalMessage, blockquote[type="cite"]');
				const leadingNodes : Element[] = [];
				for (let node = doc.body.firstElementChild; node && node !== quoteBoundary; node = node.nextElementSibling)
				{
					leadingNodes.push(node);
				}
				if (leadingNodes.length)
				{
					leadingBlockHtml = leadingNodes.map((el) => el.outerHTML).join('');
					leadingNodes.forEach((el) => el.remove());
				}
			}
			else
			{
				// ticket #126191 (Ingo, a FRESH/non-reply compose): the tag check alone isn't
				// enough to recognize "the blank placeholder line, still untouched" - once the
				// user types several lines of real text starting in it, it's indistinguishable
				// from genuine body content by tag name only, and extracting just that FIRST
				// paragraph anyway strands it in front of the newly-spliced-in signature while
				// every OTHER typed paragraph (there being no structural reason to treat any one
				// of them specially) ends up behind the new signature instead of alongside the
				// first one.
				const first = doc.body.firstElementChild;
				const stillBlank = !!first && first.textContent.trim() === '' && !first.querySelector('img');
				// computed on the whole body, BEFORE removing `first` - see this function's own
				// forcePlacementBelow computation below for why
				hasRealContent = !stillBlank && (doc.body.textContent.trim() !== '' || !!doc.body.querySelector('img'));
				if (first && first.tagName === startTag && stillBlank)
				{
					leadingBlockHtml = first.outerHTML;
					first.remove();
				}
			}
			pristine = doc.body.innerHTML;
		}
		else
		{
			if (this.insertedSignatureBlock)
			{
				if (this.signaturePlacement === 'below' && current.endsWith(this.insertedSignatureBlock))
				{
					pristine = current.slice(0, current.length - this.insertedSignatureBlock.length);
				}
				else if (this.signaturePlacement === 'top' && current.startsWith(this.insertedSignatureBlock))
				{
					pristine = current.slice(this.insertedSignatureBlock.length);
				}
				// else: can't confidently locate the previously-inserted signature (the user edited
				// around/inside it) - leave the current value as pristine rather than guessing; this
				// skips re-insertion once instead of risking a corrupted/duplicated signature
			}
			else
			{
				const stripped = await this.stripLastKnownSignature(current, 'textSignature');
				if (stripped !== null) pristine = stripped;
			}
			hasRealContent = pristine.trim() !== '';
		}
		// ticket #126191 follow-up (Ingo): "before"/'top' placement only has meaning relative to a
		// reply's own quoted content (the signature sits above THAT, still below the user's own
		// separately-tracked intro line) - a fresh, non-reply compose has nothing for the signature
		// to be "before" at all, so once real text already exists, force it below regardless of the
		// raw preference value - matches Ingo's own explicit expectation ("the signature should
		// always be placed below the text") once there's nothing reply-shaped to justify "top".
		// A still-blank fresh compose (hasRealContent false) is unaffected - 'top' still gives the
		// normal "type into the blank line sitting above the signature" starting layout.
		const forcePlacementBelow = !this.isReplyCompose && hasRealContent;
		await this.applySignatureForCurrentIdentity(pristine, this.isReplyCompose && !leadingBlockHtml, leadingBlockHtml, forcePlacementBelow);
	}

	/**
	 * Fetch the "From" dropdown's currently-selected identity (value is "acc_id:ident_id", same
	 * shape mail_compose.inc.php's own compose() splits server-side) and insert its signature
	 * into pristineBody via MailJmap.composeBodyWithSignature(), tracking the inserted substring
	 * (insertedSignatureBlock/signaturePlacement) for a later updateSignatureForIdentity() call.
	 * Silently does nothing on any failure (no account selected yet, identity fetch failed, ...) -
	 * signature insertion is a nice-to-have for this first slice, never worth blocking compose on.
	 *
	 * @param pristineBody body WITHOUT any signature - for a reply this is the already-quoted
	 *  (attribution + blockquote) body, not empty
	 * @param isReply passed straight through to composeBodyWithSignature() as its own `isReply` -
	 *  despite the name, really means "should a leading blank line be added", not literally "is
	 *  this a reply/forward": updateSignatureForIdentity() passes `false` here even for a genuine
	 *  reply once it detects the correct-type leading block is already there (see its own docblock)
	 *  - composeBodyWithSignature() only ever consults this flag to decide on that one insertion.
	 * @param leadingBlockHtml an existing leading block's own HTML (extracted, not regenerated) to
	 *  re-prepend onto the final result verbatim - set by updateSignatureForIdentity() alongside
	 *  isReply:false above; NOT the same as letting composeBodyWithSignature() add a fresh one via
	 *  isReply:true, since that would place it in the WRONG position for 'top' placement (that
	 *  function builds `start + signatureBlock + body` - a pre-existing block folded into `body`
	 *  with `start` suppressed would land AFTER the signature instead of before it)
	 * @param forcePlacementBelow ticket #126191 follow-up: treat the 'insertSignatureAtTopOfMessage'
	 *  preference as 'below' for this one call regardless of its actual value - set by
	 *  updateSignatureForIdentity() for a non-reply compose that already has real typed content,
	 *  where "before"/'top' has no meaning (nothing reply-shaped for the signature to be before) -
	 *  every other caller (a reply, or a still-blank fresh compose) omits this and keeps the
	 *  preference's own value honored exactly as configured
	 */
	private async applySignatureForCurrentIdentity(pristineBody : string, isReply : boolean = false, leadingBlockHtml : string | null = null,
		forcePlacementBelow : boolean = false) : Promise<void>
	{
		const mailaccountValue = this.et2.getWidgetById('mailaccount')?.get_value();
		const [profileID, identId] = String(mailaccountValue ?? '').split(':', 2);
		if (!profileID) return;

		// Captured up front, before any await, purely to detect later (at the write, below)
		// whether the widget was touched by something else while we were busy - NOT necessarily
		// the same as `pristineBody` itself (a reply/forward passes an already-quoted body that's
		// intentionally different from whatever the still-blank widget holds at call time; an
		// identity switch passes a signature-stripped derivative of it). See the write-time
		// comment for why only an UNCHANGED-since-entry widget is safe to override with.
		const widget : any = this.currentBodyWidget();
		const baselineBody = String(widget?.get_value() ?? '');

		let identities : any[];
		try
		{
			identities = await this.app.jmap.getIdentities(profileID);
			this.augmentMailaccountOptions(profileID, identities);
		}
		catch (e)
		{
			console.error('MailCompose.applySignatureForCurrentIdentity(): failed to fetch identities', e);
			return;
		}
		const identity = identities.find((i) => i.id === identId) ?? identities[0];
		if (!identity) return;

		const mimeType : 'html' | 'plain' = this.et2.getWidgetById('mimeType')?.get_value() !== false ? 'html' : 'plain';
		const insertPref = this.egw.preference('insertSignatureAtTopOfMessage', 'mail');
		let placement : 'top' | 'below' | 'none' =
			insertPref === '1' ? 'top' : insertPref === 'no_belowaftersend' ? 'none' : 'below';
		if (forcePlacementBelow && placement === 'top')
		{
			placement = 'below';
		}
		// isPreferenceOn(), not a plain `!!` - this select's default/"show the separator" value is
		// the STRING "0" (mail_hooks.inc.php's own $no_yes default), which classic PHP's `!$value`
		// correctly treats as falsy but a naive JS `!!value` does NOT (any non-empty string is
		// truthy) - found live 2026-09-15 (ralf: "we currently are never adding a separator, even
		// if the preference says so, which is the default"), same bug class isPreferenceOn()'s own
		// docblock already documents for showAllFoldersInFolderPane/pgp_autocrypt_mutual, just never
		// applied here.
		const disableRuler = isPreferenceOn(this.egw.preference('disableRulerForSignatureSeparation', 'mail'));
		// the "start" blank leading line composeBodyWithSignature() inserts must use the SAME
		// block tag the editor itself is configured to generate (Et2HtmlArea's own
		// forced_root_block, from this same preference) - see composeBodyWithSignature()'s
		// options.formatBlock docblock for why a mismatched tag is worth avoiding.
		const formatBlock = normalizeFormatBlock(this.egw.preference('rte_formatblock', 'common'));

		// The identity fetch above is a real network round-trip, and the body widget's own TinyMCE
		// editor (awaited just below, same reason setBodyValue() awaits it - see its docblock) can
		// still be loading too - a user composing a quick message (reported live: sending to a
		// distribution list via a Group loses the body) has plenty of time to start typing during
		// either wait. Only trust that typing over the caller's own `pristineBody` when the caller
		// itself was just passing the widget's own (then-current) value through unchanged - eg.
		// bootstrapSignature()'s blank-compose call - so a genuinely different pristineBody (a
		// reply/forward's already-fetched quote, or an identity-switch's signature-stripped
		// derivative) is never silently discarded here just because the widget looked "different"
		// from it at call time by design.
		if (widget?.tinymce) await widget.tinymce;
		if (pristineBody === baselineBody)
		{
			const liveBody = String(widget?.get_value() ?? '');
			if (liveBody !== baselineBody)
			{
				pristineBody = liveBody;
			}
		}

		let result = MailJmap.composeBodyWithSignature(pristineBody, mimeType, identity, {placement, disableRuler, isReply, formatBlock});
		// HTML mode locates the inserted block via MailJmap.SIGNATURE_MARKER_ID instead (DOM id,
		// not a tracked substring) - see updateSignatureForIdentity()'s own docblock for why.
		if (mimeType === 'plain')
		{
			this.signaturePlacement = placement;
			this.insertedSignatureBlock = placement === 'below' ? result.slice(pristineBody.length) :
				placement === 'top' ? result.slice(0, result.length - pristineBody.length) : '';
		}
		// re-prepend the caller's own extracted leading block verbatim (see this param's own
		// docblock) - correct for every placement: 'below'/'none' put the (stripped) body first
		// regardless, and 'top' only omits its own fresh `start` BECAUSE this is here to take its
		// place at the very front instead.
		if (leadingBlockHtml)
		{
			result = leadingBlockHtml + result;
		}

		widget?.set_value(result);
	}

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 3 - fetch each classically-staged
	 * attachment's raw bytes (same menuaction displayUploadedFile() already uses to preview one)
	 * and upload it as a JMAP blob. Reuses the existing upload widget/staging entirely - no new
	 * upload UI, just a new step between "already staged server-side" and "referenced by blobId
	 * in the JMAP Email".
	 *
	 * @param forSend passed straight through from currentEmailFields() - see its own forSend
	 *  docblock, and the forcedLink branch below for why THIS method also needs it directly.
	 */
	private async uploadAttachmentsViaJmap(profileID : string, forSend : boolean) : Promise<any[]>
	{
		const attachments : any[] = Object.values(this.et2.getArrayMgr('content').getEntry('attachments') || {});
		const etemplateExecId = this.et2.getInstanceManager().etemplate_exec_id;
		// Tracker #130341 (Birgit, live): a Readonly/Writable (or plain Download-link) share of a
		// VFS path got silently turned into a download-link share regardless of what was chosen -
		// traced to the jmapVfsPath branch below, which unconditionally re-uploads a non-local
		// target account's attachment as a real JMAP blob (see its own docblock: "a real-JMAP
		// account never receives a vfsPath-shaped entry"). currentEmailFields() discards
		// `attachments` entirely once filemode !== 'attach' (ajax_getAttachmentLinksBody() already
		// built the share link from the SAME vfsPath server-side) - so that upload is both wasted
		// AND actively harmful: resolveJmapAttachmentsToFiles() (mail/src/Compose.php) resolves the
		// resulting blobId by fetching its bytes into a temp_dir tempfile, and
		// Sharing::validate_path() (api/src/Vfs/Sharing.php) unconditionally downgrades ANY
		// temp_dir-rooted path to a plain 'link' share - discarding the Readonly/Writable mode the
		// user actually picked. A share filemode only ever needs the vfsPath itself, never a blob.
		const filemode = (this.et2.getWidgetById('filemode') as any)?.get_value();
		const resolved = await Promise.all(attachments.map(async(attachment) =>
		{
			// uploadFinish()'s own Tier-3 merge (ralf, 2026-11-04: "Failed to read attachment" -
			// too large for the mail server to accept as a real attachment, so forcedLink forces
			// filemode to 'link' for the whole message, locked, un-reversible) - this attachment can
			// NEVER legitimately become a real JMAP-blob-backed attachment, so don't even try: the
			// getAttachment() fetch below 404s for it regardless of size anyway, since it reads from
			// Etemplate\Request::read()'s own preserv['attachments'] - server-side POSTBACK state
			// this client-side-only merge never establishes (classic compose always postbacks on
			// every upload; JMAP-mode deliberately never does, see uploadStart()'s own docblock) -
			// and even if that lookup somehow succeeded, re-uploading a 200+MB file as a JMAP blob
			// is exactly the failure this whole mechanism exists to avoid.
			//
			// A send (forSend) ALWAYS converts every attachment to a link right after this (filemode
			// is permanently 'link' for the whole message whenever any forcedLink entry exists, see
			// recomputeFilemodeLock()) - the plain classic shape returned here is exactly what
			// ajax_getAttachmentLinksBody()'s resolveJmapAttachmentsToFiles() (mail/src/Compose.php)
			// needs, reading it straight from temp storage, the same convention getAttachment()
			// itself uses. A draft save, though, never does that conversion (currentEmailFields()'s
			// own docblock: a draft keeps real attachments as real blobs, only an actual send
			// resolves links, generated fresh each time) - there is no valid JMAP attachment shape
			// to give draftEmailProperties() for something that can never legitimately become a
			// blobId, so exclude it from the saved draft entirely instead of handing it a broken
			// {blobId: undefined} reference; the attachment reference itself survives untouched in
			// content.attachments (this method never touches that), so it's still there - and still
			// handled correctly - the next time the user actually sends.
			if (attachment.forcedLink)
			{
				return forSend
					? {tmp_name: attachment.tmp_name, name: attachment.name, type: attachment.type, size: attachment.size}
					: null;
			}
			// carryForwardAttachments() (Step 4, attachment carry-forward slice; also
			// uploadLocalAttachmentViaJmap()'s own direct-upload result) - already a real JMAP blob,
			// but only ever valid on the account it was uploaded to/read from (jmapProfileID) - the
			// user is free to switch the "From" identity to a DIFFERENT account after attaching
			// (ralf, 2026-08-31: "they might be on the wrong server, we need to fix this before we
			// can send"), so only take the no-reupload-needed shortcut when the current target
			// account still matches. Otherwise re-upload it fresh to the NEW target account
			// (cached per source-blob/target-account pair, so switching back and forth during the
			// same compose session doesn't re-upload on every autosave).
			if (attachment.jmapBlobId)
			{
				if (attachment.jmapProfileID === profileID)
				{
					return {blobId: attachment.jmapBlobId, name: attachment.name, type: attachment.type, size: attachment.size};
				}
				const reuploadKey = attachment.jmapProfileID + ':' + attachment.jmapBlobId + '->' + profileID;
				const cachedReupload = this.uploadedAttachmentBlobs.get(reuploadKey);
				if (cachedReupload)
				{
					return cachedReupload;
				}
				const reuploaded = await this.app.jmap.reuploadAttachmentForAccount(
					attachment.jmapProfileID, attachment.jmapBlobId, attachment.name, attachment.type, profileID);
				this.uploadedAttachmentBlobs.set(reuploadKey, reuploaded);
				return reuploaded;
			}
			// vfsUpload() (VFS-attach follow-up, 2026-08-31) - a bare path reference, nothing
			// uploaded anywhere yet. The shim reads it directly server-side at message-build time
			// (Api\Mail\Jmap\Imap::buildMailerFromEmailProperties(), zero bytes moved via the
			// client - ralf's explicit design call), so only a real-JMAP target actually needs the
			// WebDAV-fetch-then-upload round trip, cached per path/target-account pair like the
			// jmapBlobId case above.
			if (attachment.jmapVfsPath)
			{
				if (filemode && filemode !== 'attach')
				{
					return {vfsPath: attachment.jmapVfsPath, name: attachment.name, type: attachment.type, size: attachment.size};
				}
				if (await this.app.jmap.isLocalAccount(profileID))
				{
					return {vfsPath: attachment.jmapVfsPath, name: attachment.name, type: attachment.type, size: attachment.size};
				}
				const vfsReuploadKey = 'vfs:' + attachment.jmapVfsPath + '->' + profileID;
				const cachedVfsUpload = this.uploadedAttachmentBlobs.get(vfsReuploadKey);
				if (cachedVfsUpload)
				{
					return cachedVfsUpload;
				}
				const vfsUploaded = await this.app.jmap.uploadVfsAttachment(
					attachment.jmapVfsPath, attachment.name, attachment.type, profileID);
				this.uploadedAttachmentBlobs.set(vfsReuploadKey, vfsUploaded);
				return vfsUploaded;
			}
			const cached = this.uploadedAttachmentBlobs.get(attachment.tmp_name);
			if (cached)
			{
				return cached;
			}
			const url = this.egw.link('/index.php', {
				menuaction: 'mail.EGroupware\\Mail\\Compose.getAttachment',
				tmpname: attachment.tmp_name,
				etemplate_exec_id: etemplateExecId,
			});
			const response = await fetch(url, {credentials: 'same-origin'});
			if (!response.ok)
			{
				throw new Error(this.egw.lang('Failed to read attachment %1', attachment.name));
			}
			const blob = await response.blob();
			const uploaded = await this.app.jmap.uploadAttachment(profileID, blob, attachment.name, attachment.type);
			this.uploadedAttachmentBlobs.set(attachment.tmp_name, uploaded);
			return uploaded;
		}));
		// filter out forcedLink's own null (draft-save exclusion) - see its own comment above
		return resolved.filter((a) => a !== null);
	}

	/**
	 * @param forSend true for an actual send (trySendViaJmap()); false for a draft save
	 *  (trySaveDraftViaJmap()/autosave). Only a send resolves a non-'attach' filemode into real
	 *  Vfs\Sharing links (mail_compose::ajax_getAttachmentLinksBody(), 2026-09-03) - matching
	 *  classic createMessage()'s own `$_autosaving` guard on the identical logic: a stored draft
	 *  keeps its attachments as real (JMAP-blob-backed) attachments, only the message actually
	 *  transmitted gets them replaced with links, generated fresh each time it's actually sent.
	 *  ALSO gated on `explicitShareModeChosen` (see its own docblock) - a non-'attach' filemode the
	 *  user never consciously picked is treated as 'attach' here regardless of its actual value.
	 */
	private async currentEmailFields(forSend : boolean = false)
	{
		const isHtml = this.et2.getWidgetById('mimeType')?.get_value() !== false;
		const hasAttachments = Object.keys(this.et2.getArrayMgr('content').getEntry('attachments') || {}).length > 0;
		// getValue(true), not the legacy get_value() (which always calls plain getValue(), no
		// args) - ticket #125241: Et2HtmlArea's own applyDefaultFont only inlines the user's
		// preferred font/size into the markup when its OWN getValue() sees submit_value===true
		// (its own docblock: "easier to do here before submit than to do it server-side"). The
		// classic postback path always passed that (etemplate2.ts's getValues(): "true: let widget
		// know getValue()/submit is calling it") on every form submit; this JMAP-native compose
		// never had an equivalent postback at all, so the font/size never got inlined for a real
		// send - found live (ralf, relaying a real customer's report): a message's font/size in
		// the Sent folder didn't match what was shown while composing it.
		let body = this.et2.getWidgetById(isHtml ? 'mail_htmltext' : 'mail_plaintext')?.getValue(true);
		// only for the actual outgoing message, not a saved draft - the widget itself keeps the
		// marker (unwrapping here only affects this local copy), so a draft reopened later can
		// still locate it for a clean identity-switch signature swap (updateSignatureForIdentity()).
		// Matches the classic implementation's own "keep the marker across postbacks, strip only
		// right before building the actual mail object" behaviour (mail_compose.inc.php's own
		// `<!-- HTMLSIGBEGIN/END -->` handling), just with a DOM element instead of a comment.
		if (forSend && isHtml && typeof body === 'string' && body.includes(MailJmap.SIGNATURE_MARKER_ID))
		{
			const doc = new DOMParser().parseFromString(body, 'text/html');
			const marker = doc.getElementById(MailJmap.SIGNATURE_MARKER_ID);
			if (marker)
			{
				marker.replaceWith(...Array.from(marker.childNodes));
				body = doc.body.innerHTML;
			}
		}
		let attachments = hasAttachments ? await this.uploadAttachmentsViaJmap(this.currentProfileID(), forSend) : undefined;

		// NOT get_value() - Et2InputWidget.getValue() deliberately returns null for a disabled
		// widget (matching native HTML form semantics: a disabled control submits no value), and
		// recomputeFilemodeLock() keeps this one disabled for as long as a forcedLink attachment is
		// present. That's the right behaviour for actual form submission, but wrong here - a
		// forced, locked 'link' is exactly the one case this whole check exists to catch, so reading
		// the widget's own true current value (bypassing that disabled-means-no-value convention)
		// is required, not just a style choice. Confirmed live 2026-11-04 (ralf, a real send attempt
		// with a forced-link attachment): get_value() read null here, so this condition never
		// fired, attachments never got converted to links, and the plain {tmp_name,...} shape
		// reached draftEmailProperties() unconverted - "Expected a partId or blobId field in body
		// part" (Stalwart's own JMAP validation rejecting the resulting blobId-less body part).
		const filemode = (this.et2.getWidgetById('filemode') as any)?.value;
		if (forSend && attachments?.length && filemode && filemode !== 'attach' && this.explicitShareModeChosen)
		{
			body = await this.egw.request('mail.EGroupware\\Mail\\Compose.ajax_getAttachmentLinksBody', [{
				profileID: this.currentProfileID(),
				body,
				isHtml,
				filemode,
				attachments,
				to: this.et2.getWidgetById('to')?.get_value(),
				cc: this.et2.getWidgetById('cc')?.get_value(),
				bcc: this.et2.getWidgetById('bcc')?.get_value(),
				expiration: this.et2.getWidgetById('expiration')?.get_value(),
				password: this.et2.getWidgetById('password')?.get_value(),
			}]);
			// shared as links INSTEAD of attached, matching classic's own semantics exactly
			attachments = undefined;
		}

		return {
			to: this.et2.getWidgetById('to')?.get_value(),
			cc: this.et2.getWidgetById('cc')?.get_value(),
			bcc: this.et2.getWidgetById('bcc')?.get_value(),
			// found live 2026-09-09 (ralf, relaying a tester report: "the selected ReplyTo is NOT
			// send with the mail") missing entirely - see JmapNewEmail.replyTo's own docblock
			// (mail/js/jmap.ts) for why/how this silently regressed.
			replyTo: this.et2.getWidgetById('replyto')?.get_value(),
			subject: this.et2.getWidgetById('subject')?.get_value(),
			body,
			isHtml,
			attachments,
			// doc/ai/projects/mail-compose-jmap-migration.md, Step 4 - set once by bootstrapReply(),
			// undefined for a plain new-message compose
			inReplyTo: this.replyThreadingHeaders?.inReplyTo ?? undefined,
			references: this.replyThreadingHeaders?.references ?? undefined,
			// found missing alongside replyTo above (2026-09-09) - see JmapNewEmail's own docblock
			priority: this.et2.getWidgetById('priority')?.get_value(),
			requestReadReceipt: this.et2.getWidgetById('disposition')?.get_value() === 'on',
			// classic getReplyData()'s Thread-Topic/Thread-Index/List-Id propagation, found missing
			// here entirely alongside the above (2026-09-09) - see replyThreadingHeaders' own docblock
			threadTopic: this.replyThreadingHeaders?.threadTopic ?? undefined,
			threadIndex: this.replyThreadingHeaders?.threadIndex ?? undefined,
			listId: this.replyThreadingHeaders?.listId ?? undefined,
			// found missing entirely alongside replyTo/priority above - see JmapNewEmail.folder's
			// own docblock (mail/js/jmap.ts)
			folder: (this.et2.getWidgetById('folder')?.get_value() as string[])?.length ?
				this.et2.getWidgetById('folder')?.get_value() : undefined,
		};
	}

	/**
	 * this.app.jmap may now be the OPENER's own instance (see MailApp.jmap's own docblock) - an
	 * error it throws is an instance of ITS realm's JmapUnsupportedBackendError class, not this
	 * popup's own separately-loaded one, so `instanceof` here would always be false even for a
	 * real match (same pitfall as feedback_cross_realm_instanceof). Compare by name instead,
	 * which survives crossing the window boundary.
	 */
	private isUnsupportedBackendError(e : any) : boolean
	{
		return e?.constructor?.name === 'JmapUnsupportedBackendError';
	}

	/**
	 * doc/ai/projects/mail-compose-jmap-migration.md, Step 1 - attempt the JMAP-native draft-save
	 * path (autosave, "Save as Draft", and "Save as Draft and Print" - print() only needs *a*
	 * valid row-id, and the one built below is format-compatible with the classic path's own, so
	 * there's no reason to exclude it). See trySendViaJmap()'s own docblock for the true/false
	 * contract - same shape here.
	 */
	private async trySaveDraftViaJmap(action : string) : Promise<boolean>
	{
		if (!this.jmapEligible()) return false;

		let result : {emailId : string, mailboxId : string};
		try
		{
			// `[]` (no recipients) matches the classic saveAsDraftClassic() mailvelope branch's own
			// convention - a draft only ever needs to be re-openable by the SENDER later, never a
			// recipient who hasn't received it yet
			const pgpArmored = this.app.mailvelope_editor ? await this.app.mailvelope_editor.encrypt([]) : undefined;
			result = await this.app.jmap.saveDraft(this.currentProfileID(), await this.currentEmailFields(),
				this.jmapDraftEmailId, pgpArmored);
		}
		catch (e)
		{
			if (this.isUnsupportedBackendError(e))
			{
				return false;
			}
			this.egw.message(e.message || this.egw.lang('Failed to save draft'), 'error');
			return true;
		}
		this.jmapDraftEmailId = result.emailId;
		const content = this.et2.getArrayMgr('content');
		// currentProfileID() returns the "From" dropdown's raw "profileID:identityID" value (the
		// mailaccount widget's own compound value) - a row id needs just the plain profileID, same
		// as every other caller that reads this same widget value already extracts via
		// `.split(':', 2)[0]` (resolveComposeContext()'s own accId, MailApp's own accId at
		// app.ts:5474/8451, ...). Found live 2026-09-19 (ralf: "printing from compose gives...
		// Profile change failed! (100)"): embedding the compound value directly here made
		// Mail::splitRowID() return the whole "<profileID>:<identityID>" string as 'profileID',
		// which Ui::changeProfile() then couldn't match against the plain-integer profileID its own
		// sanity check compares against.
		const accountID = this.currentProfileID().split(':', 2)[0];
		const rowId = `${this.egw.user('account_id')}::${accountID}::${result.mailboxId}::${result.emailId}`;
		content.data.lastDrafted = rowId;
		this.et2.setArrayMgr('content', content);
		(this.et2.getWidgetById('lastDrafted') as any)?.set_value(rowId);
		if (action === 'button[saveAsDraftAndPrint]')
		{
			this.print('mail::' + rowId);
			this.egw.message(this.egw.lang('Message saved'));
		}
		else if (action !== 'autosaving')
		{
			this.egw.message(this.egw.lang('Message saved'));
		}
		return true;
	}

	/**
	 * This function runs before client submit (send) mail to server
	 * and takes care of mail integration modules to popup entry selection
	 * dialog to give user a choice to which entry of selected app the compose
	 * should be integereated.
	 *
	 * @returns {Promise<void>}
	 */
	async integrateSubmit()
	{
		const wait = [];
		const integApps = ['to_tracker', 'to_infolog', 'to_calendar'];
		const subject = this.et2.getWidgetById('subject');
		const toolbar = this.et2.getWidgetById('composeToolbar');
		const to_integrate_ids = this.et2.getWidgetById('to_integrate_ids');
		let integWidget : any = {};
		for (let index = 0; index < integApps.length; index++)
		{
			integWidget = index < integApps.length ? toolbar.getWidgetById(integApps[index]) : null;
			const action = toolbar.actions.find((action) => action.id == integApps[index]);
			if (integWidget && integWidget.value && action &&
				typeof action.data['mail_import'] != 'undefined' &&
				typeof action.data['mail_import']['app_entry_method'] != 'undefined')
			{
				const mail_import_hook = action.data['mail_import']['app_entry_method'];
				const title = egw.lang('Select') + ' ' + egw.lang(integApps[index]) + ' ' + (egw.link_get_registry(integApps[index], 'entry') ? egw.link_get_registry(integApps[index], 'entry') : egw.lang('entry'));

				wait.push(new Promise<void>((resolve) =>
				{
					this.app.integrateCheckAppEntry(title, integApps[index].substr(3), subject.get_value(), '', mail_import_hook, (args) =>
					{
						const oldValue = to_integrate_ids.get_value() || [];
						to_integrate_ids.set_value([integApps[index] + ":" + args.entryid, ...oldValue]);
						resolve();
					});
				}));
			}
		}
		return Promise.all(wait);
	}

	/**
	 * Set the selected checkbox action
	 *
	 * Scoped to composeToolbar (not a bare this.et2.getWidgetById(), which searches the WHOLE
	 * template): compose.xet has its own separate, hidden `<et2-checkbox id="to_infolog">` (and
	 * to_tracker/to_calendar/disposition) preceding the toolbar, sharing the SAME id as the real,
	 * visible toggle the toolbar creates for that action - an unscoped lookup resolves to that
	 * hidden duplicate instead (found live 2026-09-11, alongside the Et2SwitchIcon click-persistence
	 * bug this action's onExecute exists to react to - see that fix's own commit). Harmless in
	 * practice today only because integrateSentMessage()/integrateSubmit() already read the real
	 * toolbar widget's value directly rather than relying on this method's own side effect, but
	 * scoped here too now so this method actually does what its docblock says.
	 *
	 * @param {type} _action selected toolbar action with checkbox
	 * @returns {undefined}
	 */
	setToggle(_action)
	{
		const toolbar = this.et2?.getWidgetById('composeToolbar') || this.app?.et2?.getWidgetById('composeToolbar');
		const widget = toolbar?.getWidgetById(_action.id);
		if (widget && _action?.checkbox)
		{
			widget.set_value(_action.checked?"on":"off");
		}
	}

	/**
	 * Set the selected priority value
	 * @param {type} _action selected action
	 * @returns {undefined}
	 */
	priorityChange(_action)
	{
		const widget = this.et2.getWidgetById ('priority');
		if (widget)
		{
			widget.set_value(_action.id);
		}
	}

	/**
	 * Triger relative widget via its toolbar identical action
	 * @param {type} _action toolbar action
	 */
	triggerWidget(_action)
	{
		const helpers = this.et2.querySelector(".mailComposeHeaderSection") as any;
		const widget = helpers.getWidgetById(_action.id);
		if (widget)
		{
			switch(widget.id)
			{
				case 'uploadForCompose':
				case 'selectFromVFSForCompose':
					widget.show();
					break;
				default:
					widget.click();
			}
		}
	}

	/**
	 * Save drafted compose as eml file into VFS
	 * @param {type} _action action
	 */
	saveDraft2fm(_action)
	{
		const content = this.et2.getArrayMgr('content').data;
		const subject = this.et2.getWidgetById('subject');
		const elem = {0:{id:"", subject:""}};
		const self = this;
		if (typeof content != 'undefined' && content.lastDrafted && subject)
		{
			elem[0].id = content.lastDrafted;
			elem[0].subject = subject.get_value();
			this.app.save2Fm(_action, elem);
		}
		else // need to save as draft first
		{
			this.saveAsDraft(null, 'autosaving').then(() =>{
				self.saveDraft2fm(_action);
			}, () =>{
				void Et2Dialog.alert('You need to save the message as draft first before to be able to save it into VFS', 'Save to filemanager', 'info');
			});
		}
	}

	/**
	 * Save as Draft (VFS)
	 * -handel both actions save as draft and save as draft and print
	 *
	 * @param {egwAction} _egw_action
	 * @param {array|string} _action string "autosaving", if that triggered the action
	 *
	 * @return Promise
	 */
	saveAsDraft(_egw_action, _action)
	{
		const self = this;
		return new Promise<void>((_resolve, _reject) =>{
			// bootstrapPromise's own docblock - autosave's 2-minute interval is in no realistic
			// danger, but an explicit, fast "Save as Draft" click could otherwise beat
			// bootstrapCompose()'s async carryForwardAttachments() to the punch. Also wait for any
			// still-in-flight classic (non-JMAP) attachment upload - see waitForPendingUploads()'s
			// own docblock.
			void self.bootstrapPromise.then(() => self.waitForPendingUploads()).then(() =>
			{
				const content = self.et2.getArrayMgr('content').data;
				let action = _action;
				if (_egw_action && _action !== 'autosaving')
				{
					action = _egw_action.id;
				}

				Object.assign(content, {...self.et2.getInstanceManager().getValues(self.et2, true), attachments: content.attachments});

				if (content)
				{
					// doc/ai/projects/mail-compose-jmap-migration.md, Step 1 - try the JMAP-native
					// draft-save path first (autosave and plain "Save as Draft"). Only ever engages
					// when the jmapCompose toggle is on AND this compose is otherwise eligible (no
					// classically-carried-forward attachments) - "Not sure we want to follow that up
					// now" (ralf) on the classic autosave's own raw-IMAP-fallthrough error was the
					// original reason to build this; mailvelope now goes through here too
					// (jmapEligible()'s own docblock, 2026-09-08) specifically BECAUSE that same
					// classic-postback error turned out to still hit PGP autosave otherwise. Classic
					// autosave/save keeps working unchanged whenever the toggle is off or this compose
					// isn't (yet) eligible for some other reason.
					self.trySaveDraftViaJmap(action).then((handled) =>
					{
						if (handled)
						{
							_resolve();
							return;
						}
						self.saveAsDraftClassic(content, action, _resolve, _reject);
					});
				}
			});
		});
	}

	/**
	 * The classic server-side "Save as Draft" postback - unchanged, still the ONLY path when
	 * trySaveDraftViaJmap() isn't eligible (see its own docblock).
	 */
	private saveAsDraftClassic(content : any, action : string, _resolve : () => void, _reject : () => void)
	{
		const self = this;
		// if we compose an encrypted message, we have to get the encrypted content
		if (self.app.mailvelope_editor)
		{
			self.app.mailvelope_editor.encrypt([]).then((_armored) =>
			{
				content['mail_plaintext'] = _armored;
				void self.egw.json('mail.EGroupware\\Mail\\Compose.ajax_saveAsDraft',[content, action],(_data) =>{
					const res = self.savingDraft_response(_data,action);
					if (res)
					{
						_resolve();
					}
					else
					{
						_reject();
					}
				}).sendRequest(true);
			}, (_err) =>
			{
				self.egw.message(_err.message, 'error');
				_reject();
			});
			return;
		}
		// Send request through framework main window, so it works even if the main window is reloaded
		egw_getFramework().egw_appWindow().egw.json('mail.EGroupware\\Mail\\Compose.ajax_saveAsDraft', [content, action], (_data) =>
		{
			const res = self.savingDraft_response(_data, action);
			if (res)
			{
				_resolve();
			}
			else
			{
				_reject();
			}
		}).sendRequest(true);
	}

	/**
	 * Set content of drafted message with new information sent back from server
	 * This function would be used as callback of send request to ajax_saveAsDraft.
	 *
	 * @param {object} _responseData response data sent back from server by ajax_saveAsDraft function.
	 *  the object conatins below items:
	 *  -draftedId: new drafted id created by server
	 *  -message: resault message
	 *  -success: true if saving was successful otherwise false
	 *  -draftfolder: Name of draft folder including its delimiter
	 *
	 * @param {string} _action action is the element which caused saving draft, it could be as such:
	 *  -button[saveAsDraft]
	 *  -button[saveAsDraftAndPrint]
	 *  -autosaving
	 *
	 *  @return boolean return true if successful otherwise false
	 */
	savingDraft_response(_responseData, _action)
	{
		//Make sure there's a response from server otherwise shoot an error message
		if (!_responseData || Object.keys(_responseData).length === 0)
		{
			this.egw.message('Could not saved the message. Because, the response from server failed.', 'error');
			return false;
		}

		if (_responseData.success)
		{
			const content = this.et2.getArrayMgr('content');
			const lastDrafted = this.et2.getWidgetById('lastDrafted');
			const folderTree = typeof (opener || window)?.etemplate2?.getByApplication('mail')[0] != 'undefined' ?
				(opener || window).etemplate2.getByApplication('mail')[0].widgetContainer.getWidgetById('nm[foldertree]') : null;
			const activeFolder = folderTree ? folderTree.getSelectedNode() : null;
			if (content)
			{
				const prevDraftedId = content.data.lastDrafted;
				content.data.lastDrafted = _responseData.draftedId;
				this.et2.setArrayMgr('content', content);
				lastDrafted.set_value(_responseData.draftedId);
				if (folderTree && activeFolder)
				{
					if (typeof activeFolder.id !='undefined' && _responseData.draftfolder == activeFolder.id)
					{
						if (prevDraftedId)
						{
							opener.egw_refresh(_responseData.message,'mail', prevDraftedId, 'delete');
						}
						this.egw.refresh(_responseData.message,'mail',_responseData.draftedId);
					}
				}
				switch (_action)
				{
					case 'button[saveAsDraftAndPrint]':
						this.print('mail::'+_responseData.draftedId);
						this.egw.message(_responseData.message);
						break;
					case 'autosaving':
					//Any sort of thing if it's an autosaving action
					default:
						this.egw.message(_responseData.message);
				}
			}
			return true;
		}
		else
		{
			this.egw.message(_responseData.message, 'error');
			return false;
		}
	}

	/**
	 * Print a mail from compose
	 * @param {string} _id id of new draft
	 */
	print(_id)
	{
		this.egw.open(_id,'mail','view','&print='+_id+'&mode=print');
	}
}
