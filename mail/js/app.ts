/**
 * mail - JavaScript functions
 *
 * @link: https://www.egroupware.org
 * @author EGroupware GmbH [info@egroupware.org]
 * @copyright (c) 2013-2025 by EGroupware GmbH <info-AT-egroupware.org>
 * @package mail
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

import {EgwApp} from "../../api/js/jsapi/egw_app";
import {et2_createWidget} from "../../api/js/etemplate/et2_core_widget";
import {Et2Dialog} from "../../api/js/etemplate/Et2Dialog/Et2Dialog";
import {egw_getActionManager, egw_getObjectManager} from '../../api/js/egw_action/egw_action';
import {egwIsMobile, egwSetBit} from "../../api/js/egw_action/egw_action_common";
import {
	EGW_AO_FLAG_DEFAULT_FOCUS,
	EGW_KEY_ARROW_DOWN,
	EGW_KEY_ARROW_UP
} from "../../api/js/egw_action/egw_action_constants";
import {loadWebComponent} from "../../api/js/etemplate/Et2Widget/Et2Widget";
import type {Et2DatagridUpdateType} from "../../api/js/etemplate/Et2Datagrid/Et2Datagrid.types";
import {Et2DatagridUpdateTypes} from "../../api/js/etemplate/Et2Datagrid/Et2Datagrid.types";
import type {Et2Nextmatch} from "../../api/js/etemplate/Et2Nextmatch/Et2Nextmatch";
import type {EgwFrameworkApp, FilterInfo} from "../../kdots/js/EgwFrameworkApp";
import {MailCompose} from "./compose";
import {formatJmapAddress, isPreferenceOn, JmapBodyResult, JmapMessageReference, JmapUserError, MailJmap} from "./jmap";
import {renderAttachmentIndex} from "./attachmentIndex";
import {attachmentSaveUrl, downloadAttachments} from "./attachmentDownload";
import {dropRtfBody, findTnefEntry, isTnefEntry, renumber, spliceUnpacked} from "./tnef";
import {activateBodyLinks, openLinksInNewTab} from "./bodyLinks";
import {adaptMessageForDarkMode, restoreMessageFromDarkMode} from "./darkReader";
import {addPrintShortcut, imagesLoaded, printBodyWithHeader, printHeaderRows} from "./printBody";
import {buildErrorNode, buildFolderLevel, buildMailboxPaths, FolderTreeNode, isBareOwnerPath, isNamespaceRootName} from "./folderTree";
import {Et2UrlEmail} from "../../api/js/etemplate/Et2Url/Et2UrlEmail";
import {formatDateTime} from "../../api/js/etemplate/Et2Date/Et2Date";
import {defaultFont} from "../../api/js/etemplate/Et2HtmlArea/Et2HtmlAreaConfig";
// egw/egw_getFramework are ambient globals (declare global {} in egw_global.d.ts,
// unconditionally included via tsconfig's "**/*.d.ts") - no import needed or possible.

import type {Et2Details} from "../../api/js/etemplate/Layout/Et2Details/Et2Details";
import type {Et2Tree} from "../../api/js/etemplate/Et2Tree/Et2Tree";
import {etemplate2} from "../../api/js/etemplate/etemplate2";
import type {Et2Description} from "../../api/js/etemplate/Et2Description/Et2Description";
import type {Et2Textbox} from "../../api/js/etemplate/Et2Textbox/Et2Textbox";
import type {EgwFramework} from "../../kdots/js/EgwFramework";

interface CustomLabel
{
	name: string;
	color: string;
	icon?: string;
}

type CustomLabels = Record<string, CustomLabel>

/**
 * Matches an already-open compose popup's own url (mail/compose.php,
 * doc/ai/projects/mail-compose-jmap-migration.md Step 10) - used by every "reuse an already-open
 * compose window instead of opening a new one" call (egw.openWithinWindow()'s own popups_get()
 * regex param). No longer needs to also match the classic mail_compose::compose() postback url -
 * that class was deleted/moved entirely 2026-09-07/08, so no popup can carry that url any more.
 */
const COMPOSE_POPUP_URL_PATTERN = /\/mail\/compose\.php/;

/**
 * Extract the profileID (the account to compose FROM) out of a mail row id - `mail::<accountID>::
 * <profileID>::<folderID>::<emailID>` (Api\Mail::splitRowID()'s own canonical 5-part shape, see
 * its own docblock; the app-name prefix is always the literal string "mail", never the profile).
 * `id` may be a single row id, or several comma-joined ones (composeMessage()'s own batch-forward
 * case) - only the FIRST one's profileID is ever needed (an "email selected messages" batch is
 * always composed from a single account).
 *
 * Found live 2026-09-07 (real tester report, pole.egroupware.org): reply/forward's own accId
 * computation used `.split('::')[0]` instead of `[2]` - always resolving to the literal string
 * "mail" (the app-name segment, not an account id at all), so compose.php's own url carried
 * `acc_id=mail`. bootstrapComposePopup() then couldn't resolve any real account from that,
 * sometimes surfacing as mail_wizard's own "add account" dialog opening instead, empty - not a
 * separate bug, the same wrong acc_id read as "no valid account configured".
 */
function rowIdProfileID(id : string) : string
{
	return id.split(',')[0].split('::')[2] || '';
}

/**
 * UI for mail
 *
 * @augments EgwApp
 */
export class MailApp extends EgwApp
{
	/**
	 * modified attribute in mail app to test new entries get added on top of list
	 */
	modification_field_name : any = 'date';

	/**
	 * et2 widget container
	 */
	nm : Et2Nextmatch = null;
	doStatus : any = null;

	queuedFolders : any = [];
	queuedFoldersIndex : any = 0;

	selectedMails : any = [];
	currentlyFocussed : any = '';
	previewAreaActive : any = true; // we start with the area active

	nm_index : any = 'nm'; // nm name of index
	fileSelectorWindow : any = null;
	isMainWindow : any = true;

	// Aborts the in-flight fetchBody() request when a newer selection supersedes it.
	previewFetchAbort : AbortController = null;

	// display()'s "view" popup can fire SEVERAL independent async updates to the same
	// mailDisplayDetails widget - renderMessageInto()'s own initial render, a message/rfc822
	// sub-part's envelope override (From/To/Subject/Date, see display()'s own docblock), its
	// partID-scoped attachmentsBlock fetch, and resolveSmimeAttachmentsBlock()'s late-attachment
	// reveal. Each used to build its OWN merged content snapshot from whatever stale row data was
	// available at ITS OWN call time and set_value() it wholesale - whichever one resolved LAST
	// silently reverted the others' already-applied fields (found live 2026-09-29, ticket
	// #125561's own follow-up: attachments showed correctly, but From/To/Subject reverted back to
	// the CONTAINING message's own; found again live 2026-12-04, ticket #129301: a standalone
	// .eml with no window.opener row cache, so resolveSmimeAttachmentsBlock()'s own
	// egw.dataGetUIDdata(rowId) came back empty and wiped the correct header that had JUST been
	// shown). All of them now read-merge-write this one shared reference instead, so whichever
	// resolves last builds on top of the others' results rather than overwriting them. A popup
	// window has its own MailApp instance (a separate page), so this never needs to be keyed by
	// rowId - and the SAME reasoning covers the preview pane's own MailApp instance, where this is
	// simply always null (display() is popup-only), so resolveSmimeAttachmentsBlock()'s merge
	// there is unaffected.
	private _popupMergedContent : any = null;
	/**
	 *
	 */
	subscription_treeLastState : "";

	tree_wdg: Et2Tree = null;

	/**
	 * abbrevations for common access rights
	 * @array
	 *
	 */
	aclCommonRights : any = ['lrs','lprs','ilprs',	'ilprsw', 'aeiklprstwx', 'custom'];
	/**
	 * Demonstrates ACL rights
	 * @array
	 *
	 */
	aclRights : any = ['l','r','s','w','i','p','c','d','k','x','t','e','a'];

	/**
	 * In order to store Intervals assigned to window
	 * @array of setted intervals
	 */
	W_INTERVALS : any = [];

	/**
	 * Pending preview-body-load debounce timers, see mail_preview().
	 * Cleared entries are spliced out there too, so this doesn't just grow forever.
	 */
	W_TIMEOUTS: number[] = [];
	/**
	 * the number of currently in flight requests for fetchEmailBody() in the mail preview
	 * this should usually be 0 or 1,
	 * since we abort the last request, when sending a new one
	 * used to calculate if we should wait before sending a new one
	 * */
	inFlightRequests: number = 0;

	/**
	 * Replace http:// in external image urls with
	 */
	image_proxy : any = 'https://';

	/**
	 * Url of the stylesheet of the client-side rendered message body, with a cache-buster
	 */
	preview_css : string = '';

	/**
	 * Re-render a JMAP-native (srcdoc) body document showing its external content,
	 * set by loadMessageBody() and used by resolveExternalImages()
	 */
	private externalContentRenderers = new WeakMap<Document, () => void>();

	/**
	 * Watches EGroupware's own dark mode (data-darkmode of <html>), set by et2_ready()
	 */
	private darkmodeObserver: MutationObserver;

	/**
	 * Listener on the mail tab's "show" event, clears the new-mail tab badge
	 */
	private tabShowHandler: () => void;

	/**
	 * External content banner shown for the body in a frame, see externalContentBannerAnchor()
	 */
	private externalContentBanners = new WeakMap<HTMLElement, HTMLElement>();


	/**
	 * Row data of the message renderMessageInto() displayed last, for the header printMessage() prints
	 */
	private printHeaderData: {rowId: string, data: any};

	customLabels: CustomLabels = {};

	/**
	 * stores push activated acc ids
	 */
	push_active : any = {};

	private _compose : MailCompose;
	private _jmap : MailJmap;

	/**
	 * Pending subscribe/unsubscribe changes for the currently open mail.subscribe popup, recorded
	 * directly as the user toggles checkboxes (id -> desired subscribed state) rather than diffed
	 * from a full "original vs current" tree snapshot at save time - an unloaded/never-touched
	 * node simply never fires a toggle, so there's no need to eagerly load the whole account
	 * before Save can know what changed. null means the JMAP load never ran/succeeded, so
	 * subscriptionSave() must leave the classic submit untouched.
	 */
	private _subscriptionChanges : Map<string, boolean> | null = null;

	/**
	 * rowId -> in-flight promise of markOpenedMessageRead()'s own auto-mark-as-read JMAP call.
	 *
	 * Found live 2026-09-04 (ralf: "gelesen/ungelesen markieren geht in der mobilen Ansicht nicht
	 * wenn man eine einzelne E-Mail geöffnet hat"): opening a message always fires this call, and a
	 * manual read/unread toggle done shortly afterward fires its OWN, completely independent
	 * setSystemFlag() call for the same row - with no ordering between the two requests. Whichever
	 * one's response the server processes last wins, so a user who opens a message and immediately
	 * flips it back to unread would see their own toggle silently overwritten a moment later by the
	 * slower auto-mark-read request landing after it. flagMessages() awaits this entry (if any)
	 * before firing a manual $seen change for the same row, so the two always apply in the order
	 * they were actually intended, regardless of which network round-trip happens to finish first.
	 */
	private pendingReadMark : Map<string, Promise<void>> = new Map();

	/**
	 * A delayed auto-mark-as-read scheduled by scheduleMarkRead(), per the markAsReadDelay mail
	 * preference ("skim protection", like other mail clients offer) - cleared whenever a
	 * different message replaces it before the delay elapses, so briefly skimming past a
	 * message never marks it read. Only one message can be "currently displayed" at a time in
	 * a given preview pane / popup / mobile view, each of which runs its own MailApp instance
	 * (a popup or the mobile view is a separate window with its own script context), so a
	 * single field - not a per-rowId map - is enough.
	 */
	private pendingReadMarkTimer : { rowId : string, timer : number } = null;

	/**
	 * accId -> in-flight/resolved promise of ajax_getComposeToolbarData()'s {actions, sel_options}
	 *
	 * Mostly static per account for a session, so cached here rather than re-fetched by every
	 * compose popup - a clientSidePopup() compose gets a fresh MailApp instance of its own (each
	 * window has its own JS realm, so a module-level/static cache wouldn't be shared), so it calls
	 * this method on the OPENER's own app.mail instance via window.opener instead of its own,
	 * making the server round-trip happen once per account for the life of the main window, not
	 * once per popup open (doc/ai/projects/mail-compose-jmap-migration.md, Step 10, Phase B).
	 */
	private composeToolbarDataPromises : { [accId : string] : Promise<{ actions : object, sel_options : object, content : object }> } = {};

	/**
	 * The subscribe popup's own profileID (mail_ui::subscription()'s $content['profileId']),
	 * remembered alongside _subscriptionChanges since it's needed to apply them on Save.
	 */
	private _subscriptionProfileID : string | null = null;

	/**
	 * The subscribe popup tree's own .value array as of the last time it was inspected (either
	 * freshly-loaded original data being seeded in, or an actual user toggle already recorded) -
	 * the baseline recordSubscriptionChange() diffs against to find what's new since then.
	 */
	private _subscriptionKnownValue : Set<string> = new Set();
	et2_obj: etemplate2;
// defer calls to refreshFolderStatus,
// to accumulate updates of multiple rows e.g. deleting multiple emails
	refresh_timeout: any;
	/**
	 * Compose functions sub-object (gets automatic instanciated, if used)
	 */
	get compose() : MailCompose
	{
		if(!window.app._compose)
		{
			window.app._compose = new MailCompose(this);
		}
		return window.app._compose;
	}

	/**
	 * Safely reads whatever `read` fetches off window.opener - eg. window.opener.app.mail.jmap -
	 * without ever throwing.
	 *
	 * window.opener can be a window on a DIFFERENT origin - this tab/popup was opened via a plain
	 * link (or window.open()) from an unrelated site that didn't set rel="noopener" - and reading
	 * almost any custom property off a cross-origin Window object throws a SecurityError, not just
	 * returns undefined; only a small spec-allowlisted set (closed, location, postMessage, ...) is
	 * exempt, which is why the `!window.opener.closed` check below itself never throws even though
	 * the read() callback's own property access can. Found live 2026-09-14 (ralf, relaying a real
	 * user's report): logging into the mail app crashed entirely with "Blocked a frame with
	 * origin ... from accessing a cross-origin frame" right inside the MailApp constructor (via
	 * this class's own `jmap` getter) - persisted across logout/login, since window.opener is a
	 * property of the TAB itself, unrelated to the egroupware session. Every window.opener.app.*
	 * (or .etemplate2.*) read in this file needs this same guard now, not just the one place
	 * (renderPopupMessage()) that already had its own inline try/catch for the same reason.
	 *
	 * @param read callback that reads whatever's needed off window.opener - MUST do the actual
	 *  property access itself (not just return a reference to window.opener), so a thrown
	 *  SecurityError is caught here rather than at the caller
	 * @return read()'s result, or undefined if window.opener is gone/closed/cross-origin
	 */
	private static safeOpener<T>(read : (opener : Window) => T) : T | undefined
	{
		try
		{
			return window.opener && !window.opener.closed ? read(window.opener) : undefined;
		}
		catch (e)
		{
			return undefined;
		}
	}

	/**
	 * Direct client-side JMAP access sub-object (gets automatically instanciated, if used)
	 *
	 * Uses a server's native JMAP endpoint or the local plain-IMAP shim.
	 *
	 * Reuses the opener's own instance (and its one WebSocket connection per account) when
	 * called from a popup, instead of needlessly opening a second connection to the same
	 * account - same established window.opener.app.mail.* pattern already used elsewhere in
	 * this file (nmOwner(), customLabels, ...), matching how window.egw itself is already
	 * shared with the opener (see nmOwner()'s own docblock) - found live 2026-08-27 (ralf).
	 * Re-checked on every access (not cached once) so a popup that outlives its opener falls
	 * back to building its own instance instead of reusing one tied to a now-gone window.
	 */
	get jmap() : MailJmap
	{
		const openerJmap = MailApp.safeOpener((opener) => (opener as any).app?.mail?.jmap);
		if (openerJmap)
		{
			return openerJmap;
		}
		if(!window.app._jmap)
		{
			window.app._jmap = new MailJmap(this);
		}
		return window.app._jmap;
	}

	/**
	 * Initialize javascript for this application
	 *
	 * @memberOf mail
	 */
	constructor(_app, _wnd)
	{
		super('mail', _wnd);

		if (!this.egw.is_popup())
		{
			// Turn on client side, persistent cache
			// egw.data system runs encapsulated below etemplate, so this must be
			// done before the nextmatch is created.
			this.egw.dataCacheRegister('mail',
				// Called to determine cache key
				this.nmCache,
				this
			);

			// Let mail's direct-JMAP path (see jmap.ts) answer NextMatch's regular row-fetch itself for Stalwart-backed accounts, instead of round-tripping through get_rows.
			// Not from a popup: it shares this dataRegister with the window that opened it.
			this.egw.dataRegisterFetch('mail', this.jmap.fetchRows, this.jmap);
		}
	}

	/**
	 * Destructor
	 */
	destroy()
	{

		// Only if we are the window that registered them (see constructor):
		// dataCacheUnregister() resets the *entire* callback list for the 'mail' prefix, and that list is shared with popups,
		// so calling it from a closing popup tore down the main window's wiring too.
		if (!this.egw.is_popup())
		{
			this.egw.dataCacheUnregister('mail');
			//only unregister the fetch that was actually registered
			this.egw.dataUnregisterFetch('mail',this.jmap.fetchRows, this.jmap);
		}

		this.newMailRetryTimers?.forEach(timer => window.clearTimeout(timer));
		this.newMailRetryTimers?.clear();

		this.tree_wdg?.destroy && this.tree_wdg.destroy();
		this.tree_wdg?.remove && this.tree_wdg.remove();
		this.tree_wdg = null;

		delete this.et2_obj;

		// delete compose sub-object
		this._compose?.destroy();
		delete this._compose;

		// delete jmap sub-object
		this._jmap?.destroy();
		delete this._jmap;

		this.darkmodeObserver?.disconnect();
		delete this.darkmodeObserver;

		if (this.tabShowHandler)
		{
			egw_getFramework()?.getApp?.('mail')?.removeEventListener('show', this.tabShowHandler);
			delete this.tabShowHandler;
		}

		// call parent
		super.destroy.apply(this, arguments);
	}

	/**
	 * check and try to reinitialize et2 of module
	 */
	checkET2()
	{
		//this.et2 should do the same as etemplate2.getByApplication('mail')[0].widgetContainer
		if (!this.et2) // if not defined try this in order to recover
		{
			try
			{
				this.et2 = etemplate2.getByApplication('mail')[0].widgetContainer;
			}
			catch(e)
			{
				return false;
			}
		}
		return true;
	}

	/**
	 * This function is called when the etemplate2 object is loaded
	 * and ready.  If you must store a reference to the et2 object,
	 * make sure to clean it up in destroy().
	 *
	 * @param et2 etemplate2 Newly ready object
	 * @param {string} _name template name
	 */
	et2_ready(et2, _name)
	{
		super.et2_ready(et2, _name);
		
		this.et2_obj = et2;
		this.push_active = {};
		// switch already loaded message bodies, when EGroupware switches dark mode,
		// the framework also sets it on popups like mail.display
		if (!this.darkmodeObserver)
		{
			this.darkmodeObserver = new MutationObserver(() => this.applyBodyDarkmode());
			this.darkmodeObserver.observe(document.documentElement, {attributes: true, attributeFilter: ['data-darkmode']});
		}
    const self = this;
		switch (_name)
		{
			case 'mail.sieve.vacation':
				this.vacationFilterStatusChange();
				break;
			case 'mail.importMessage':
				this.importMessageInit();
				break;
			case 'mail.index':
				// ctrl/cmd+P prints the mail shown in the preview, without one the framework prints the list
				// (EgwFramework.handleKeydown())
				this.addPrintShortcut(document);
				const messageIframeEl = this.et2?.getWidgetById('messageIFRAME')?.iframe as HTMLIFrameElement | undefined;
				// a key pressed in the mail body does not reach the page's own listener,
				// and every message is a new document
				messageIframeEl?.addEventListener('load', () => self.addPrintShortcut(messageIframeEl.contentDocument));
				const nm = this.et2.getWidgetById(this.nm_index);
				this.isMainWindow = true;
				// opening the mail tab clears the new-mail badge push() sets while user is in another app
				if (!this.tabShowHandler)
				{
					this.tabShowHandler = () => egw_getFramework()?.tabNotification?.('mail', 0);
					egw_getFramework()?.getApp?.('mail')?.addEventListener('show', this.tabShowHandler);
				}

				this.wireLabelFlagDropdowns(this.et2.getWidgetById('toolbar'));

				// Restore the remembered "Unseen first" toggle state - unlike 'filter2'/'threaded',
				// nextmatch itself persists nothing for an arbitrary custom filter key like this one
				// (confirmed live: it resets on every reload without this) - only its OWN sort state
				// gets an explicit egw.set_preference() call (Et2Nextmatch.ts). toggleUnseenFirst()
				// is the matching write side. applyFilters() re-fetches once here if this flips the
				// toggle on - a single harmless extra request, the alternative (seeding it into
				// whatever provides nextmatch's very first filter values before this point) would
				// need a server-side change for one client-side-only preference.
				// String(...) first: egw.preference() auto-casts a purely-numeric stored value like
				// '1' to the real JS number 1, not the string '1' - same gotcha as ActiveProfileID
				// elsewhere in this file (confirmed live: a bare === '1' here silently never matched).
				if (nm && String(this.egw.preference('unseenFirstToggle', 'mail')) === '1')
				{
					(nm as unknown as { applyFilters : (f : Record<string, any>) => void }).applyFilters({unseenFirst : '1'});
				}

				// Merge in the client-remembered "Move selected to"/"Copy selected to" quick-submenus,
				// see rememberUsedFolder()/updateFolderQuickAction().
				this.updateFolderQuickAction('move');
				this.updateFolderQuickAction('copy');

				// Stop list from focussing next row on keypress
				const aom = egw_getObjectManager('mail').getObjectById('nm');
				if (aom)
				{
					// @ts-ignore
					aom.flags = egwSetBit(aom.flags, EGW_AO_FLAG_DEFAULT_FOCUS, false);
				}

				const splitter = this.et2.getWidgetById('mailSplitter');
				if (splitter && egw.preference('previewPane', 'mail') == 'expand')
				{
					splitter.style.setProperty('--max', '100%');
					window.setTimeout(() =>
					{
						splitter.dock();
					});
				}
				// Set preview pane state
				this.disablePreviewArea(!this.getPreviewPaneState());

				//Get initial folder status
				this.refreshFolderStatus(undefined, undefined, false);

				// Bind to nextmatch refresh to update folder status
				if (nm != null)
				{
					nm.addEventListener('refresh', (_event) =>
					{
						if (!self.push_active[nm.activeFilters.selectedFolder.split("::")[0]])
						{
							// defer calls to refreshFolderStatus for 2s, to accumulate updates of multiple rows e.g. deleting multiple emails
							if (!self.refresh_timeout)
							{
								self.refresh_timeout = window.setTimeout(() =>
								{
									self.refresh_timeout = null;
									self.refreshFolderStatus.call(self, undefined, undefined, false);
								}, 2000);
							}
						}
					});
				}
				// Always refetch, never reuse a cached reference: a client-side reload of this
				// same 'mail.index' template (e.g. mail app-header menu -> Categories -> "Back to
				// list") builds a brand new tree widget/DOM node, and destroy() (the only place
				// that resets tree_wdg to null) only runs when the whole mail app closes - so a
				// stale guard here would silently keep wiring up the old, detached widget below
				// (autoloading, openStatePreference, ...) while the new, visible tree stays at its
				// unconfigured defaults (found live 2026-09-03: empty autoloading crashed the
				// server with "Invalid $GLOBALS[egw_info][flags][currentapp]!" on expand).
				this.tree_wdg = this.et2.getWidgetById(this.nm_index+'[foldertree]');
				if (this.tree_wdg) {
					// show / open selected folder, if necessary autoload it
					if (typeof this.tree_wdg.value === "string" && !this.tree_wdg.scrollToSelected())
					{
						const parts = this.tree_wdg.value.split('::');
						const path_parts = parts[1].split('/');
						const do_open = (folder) => {
							this.tree_wdg.openItem(folder).then(() => {
								// off-by-one (found live 2026-09-18, ralf: "if the current folder is
								// somewhere in the 2nd level of the hierarchy... that leaves the
								// parent AND the current folder marked. Only the current folder
								// should be marked"): `path_parts` here has already had the CURRENT
								// `folder`'s own last segment shifted off by the caller (either the
								// initial call below, or this same closure's own previous
								// iteration) - so "more segments remain" is `.length > 0`, not `> 1`.
								// The old `> 1` stopped one level early for any 2+-level folder,
								// reSelectItem()-ing the PARENT instead of continuing to the real
								// target - which reSelectItem() (unlike Shoelace's own single-select
								// handling) never deselects, so the parent stayed marked forever
								// alongside whichever node the tree's own value-binding separately,
								// correctly, marked as the real target.
								if (path_parts.length > 0)
								{
									do_open(folder + '/' + path_parts.shift());
								}
								else
								{
									// Reached the actual target (eg. Inbox itself, not just its
									// account) - openItem() only expands it, it does not select
									// it, so without this it stays open but not highlighted/active.
									this.tree_wdg.reSelectItem(folder);
								}
							});
						}
						// Open the bare account-root node first. For a tree with nothing loaded
						// yet (eg. a first-time user: no saved mail.ExpandedFolders, and
						// ActiveProfileID not yet persisted so the server doesn't render any
						// account "open" either), the target account's own top-level folders
						// aren't in _selectOptions yet - openItem() on "<profileID>::INBOX"
						// directly is then a silent no-op (getNode() finds nothing to open),
						// so nothing ever ends up open or selected. Opening the bare account id
						// first triggers its lazy-load; only then does the existing per-segment
						// chain below have anything to find. Harmless/idempotent when the
						// account is already open (the common, existing-user case).
						path_parts && this.tree_wdg.openItem(parts[0])
							.then(() => do_open(parts[0]+'::'+path_parts.shift()));
					}
					//TODO check if there are changes necessary
					this.tree_wdg.set_onopenstart(this.openStartTree.bind(this));
					this.tree_wdg.set_onopenend(this.openEndTree.bind(this));

					// Lazy per-level JMAP folder loading (see doc/ai/projects/mail-folder-tree-jmap.md),
					// replacing the classic ajax_foldertree menuaction (now removed) for both
					// desktop and mobile, which share this same template id/case. One preference
					// for the whole tree (not per-profile): node ids already carry
					// "profileID::path", so a single flat expanded-ids list already covers every
					// account shown in this one tree instance.
					this.tree_wdg.autoloading = this.folderTreeAutoload.bind(this);
					this.tree_wdg.openStatePreference = 'mail.ExpandedFolders';
					this.appendPinnedSharedMailboxRoots();
				}
				// Show vacation notice on load for the current profile (if not called by searchtypeChange())
				const cat_id = this.et2.getWidgetById('cat_id');
				const already_refreshed = this.searchtypeChange(null, cat_id);
				if (!already_refreshed) this.callRefreshVacationNotice();
				break;
			case 'mail.display':
				this.addPrintShortcut(document);
				// the user's default font for printing the whole popup (app.less), as for the body (MailJmap.wrapDocument())
				const {fontFamily, fontSize} = defaultFont();
				document.documentElement.style.setProperty('--mail-default-font-family', fontFamily);
				document.documentElement.style.setProperty('--mail-default-font-size', fontSize);
				this.et2?.getWidgetById('mailDisplayBodySrc')?.iframe?.addEventListener('load', function(e)
				{
					// mailvelopeAvailable(mailvelopeDisplay) moved to loadMessageBody()'s own fast
					// path AND loadClassicBody() (2026-09-08) - this listener stays attached for the
					// template's whole lifetime and re-fires on every navigation of THIS iframe,
					// alongside loadMessageBody()'s own once-per-load listener on the same element -
					// calling it from both created two separate Mailvelope display containers side
					// by side for the same message (found live 2026-09-08, ralf: "It showed 3
					// versions of the message side by side... twice the message with mailvelope").
					// a key pressed in the body does not reach the popup's own listener
					self.addPrintShortcut((this as HTMLIFrameElement).contentDocument);
					self.resolveExternalImages((this as HTMLIFrameElement).contentWindow.document, window.location.search.endsWith('&mode=print_images'));
					// Trigger print command if the mail oppend for printing porpuse
					// load event fires twice in IE and the first time the content is not ready
					// Check if the iframe content is loaded then trigger the print command
					if (window.location.search.search('&print=') >= 0 && (this as HTMLIFrameElement).contentWindow.document.body.children.length > 0)
					{
						self.print();
					}
				});

				this.isMainWindow = false;
				this.display();

				break;
			case 'mail.compose':
				this.compose.setEtemplate(this.et2);
				const composeToolbar = this.et2.getWidgetById('composeToolbar');
				// set smime values in the toolbar assist to the initial values of the toolbar
				// try{
				// this.et2.getWidgetById('smime_sign').value = composeToolbar.getWidgetById('smime_sign').value;
				// this.et2.getWidgetById('smime_encrypt').value = composeToolbar.getWidgetById('smime_encrypt').value;}
				// catch (e)
				// {
				// 	egw.debug("warn","could not set initial values for compose toolbar helper")
				// }
				if (composeToolbar?.getWidgetById('pgp')?.value ||
					(this.et2.getArrayMgr('content').data as any)?.mail_plaintext?.includes(this.begin_pgp_message))
				{
					this.mailvelopeAvailable(this.mailvelopeCompose);
				}
				this.isMainWindow = false;
				// add predefined addresses, but only if not already added (happens on several server-side roundtrips!)
				//NOTE: THIS NOW HAPPENS SERVER SIDE ON LOAD
				/*
				const pca = egw.preference(this.et2.getWidgetById('mailaccount').getValue().split(":")[0]+'_predefined_compose_addresses', 'mail');
				for (const p in pca)
				{
					if (this.et2.getWidgetById(p).getValue() && pca[p]?.length)
					{
						const widget = this.et2.getWidgetById(p);
						const values = widget.getValue();
						pca[p].forEach((value) => {
							values.indexOf(value) == -1 && values.push(value);
						});
						widget.set_value(pca[p]);
					}
				}*/
				this.compose.fieldExpanderInit();
				this.compose.checkSharingFilemode(undefined);

				this.compose.subject2title();

				const that = this;
				const plainText = this.et2.getWidgetById('mail_plaintext');
				const textAreaWidget = this.et2.getWidgetById('mail_htmltext');

				/* Control focus actions on subject to handle expanders properly.*/
				document.querySelector('#mail-compose_subject')?.addEventListener('focus', () =>{
					that.compose.fieldExpanderInit();
					that.compose.fieldExpander();
				});
				/*Trigger after the TinyMCE is fully loaded*/
				document.querySelector('#mail-compose')?.addEventListener('load', () => {

					if (textAreaWidget && textAreaWidget.tinymce)
					{
						textAreaWidget.tinymce.then(()=>
						{
							if (textAreaWidget.editor)
							{
								textAreaWidget.editor.iframeElement.contentWindow.document.addEventListener('dragenter', () =>
								{
									// anything to bind on tinymce iframe
								});
							}
						});
					}
					else
					{
						//that.compose.fieldExpander();
					}
				});

				//Resize compose after window resize to not getting scrollbar
				window.addEventListener('resize', (e) => {
					// Stop immediately the resize event if we are in mobile template
					if (egwIsMobile())
					{
						e.stopImmediatePropagation();
						return false;
					}
				});

				// Set focus on To/body field
				// depending on To field value
				const to = this.et2.getWidgetById('to');
				const content = this.et2.getArrayMgr('content').data;
				if (to && to.get_value() && to.get_value().length > 0)
				{
					if (typeof to.blur == "function")
					{
						// html area changes focus as part of its init, make sure it doesn't re-focus to
						to.blur();
					}
					if (content.is_plain)
					{
						// focus
						plainText.getDOMNode().focus();
						// get the cursor to the top of the textarea
						const plainTextNode = plainText.getDOMNode();
						const isHidden = plainTextNode.offsetWidth === 0 && plainTextNode.offsetHeight === 0;
						if (typeof plainTextNode.setSelectionRange !='undefined' && !isHidden)
						{
							setTimeout(() =>
							{
								plainText.getDOMNode().setSelectionRange(0, 0)
								plainText.focus();
								plainText.shadowRoot.querySelector("textarea").scrollTop = 0;
							}, 2000);
						}
					}
					else if(textAreaWidget && textAreaWidget.tinymce)
					{
						textAreaWidget.tinymce.then(()=>{setTimeout(() =>{textAreaWidget.editor.focus()}, 500);});
					}
				}
				else if(to)
				{
					to.getDOMNode().querySelector('input')?.focus();
					// set cursor to the begining of the textarea only for first focus
					if (content.is_plain
						&& typeof plainText.getDOMNode().setSelectionRange !='undefined')
					{
						plainText.getDOMNode().setSelectionRange(0,0);
					}
				}
				const smime_sign = this.et2.getWidgetById('smime_sign');
				const smime_encrypt = this.et2.getWidgetById('smime_encrypt');

				if (composeToolbar._actionManager.getActionById('smime_sign') &&
						composeToolbar._actionManager.getActionById('smime_encrypt'))
				{
					if (smime_sign.getValue() == 'on')
					{
						composeToolbar.getWidgetById('smime_sign').value = true;
					}
					if (smime_encrypt.getValue() == 'on')
					{
						composeToolbar.getWidgetById('smime_encrypt').value = true;
					}
				}
				break;
			case 'mail.subscribe':
				this.subscriptionLoad();
				break;
			case 'mail.folder_management':
				this.folderManagementLoad();
				break;
		}
		this.customLabels = this.et2.getArrayMgr('content').getEntry('customLabels') ||
			MailApp.safeOpener((opener) => (opener as any).app?.mail?.customLabels) || this.customLabels;
		this.updateCustomLabelStylesheet();
		// set image_proxy for resolveExternalImages
		this.image_proxy = this.et2.getArrayMgr('content').getEntry('image_proxy') || 'https://';
		this.preview_css = this.et2.getArrayMgr('content').getEntry('preview_css') || '';
	}

	/**
	 * Get configured custom labels, including from the opener for popup actions
	 */
	getCustomLabels(): CustomLabels
	{
		return Object.keys(this.customLabels).length ? this.customLabels :
			MailApp.safeOpener((opener) => (opener as any).app?.mail?.customLabels) || {};
	}

	/**
	 * Resolve a case-insensitive IMAP keyword to its category-name label ID
	 */
	getCustomLabelId(_id: string)
	{
		return Object.keys(this.getCustomLabels()).find(
			labelId => labelId.toLowerCase() === _id.toLowerCase()
		);
	}

	/**
	 * Check if an action or IMAP keyword is a configured custom label
	 */
	isCustomLabel(_id: string)
	{
		return typeof this.getCustomLabelId(_id) !== 'undefined';
	}

	/**
	 * The 5 built-in labels aren't Categories-backed like getCustomLabels(), so their name/color
	 * isn't available from there - mirrors the same defaults mail_ui.inc.php's action tree uses
	 * for label1..5 (captions) and rows.less's own @labels map (colors).
	 */
	private static readonly BUILTIN_LABELS: CustomLabels = {
		label1: {name: 'important', color: '#ff0080'},
		label2: {name: 'job', color: '#ff8000'},
		label3: {name: 'personal', color: '#008000'},
		label4: {name: 'to do', color: '#0000ff'},
		label5: {name: 'later', color: '#8000ff'},
	};

	/**
	 * Every label that exists - the 5 built-ins plus whatever's configured via Categories -
	 * with name and color, the single source used for the row label-chip line and (later) the
	 * toolbar label dropdown.
	 */
	getAllLabels(): CustomLabels
	{
		const builtin: CustomLabels = {};
		for (const id of Object.keys(MailApp.BUILTIN_LABELS))
		{
			builtin[id] = {...MailApp.BUILTIN_LABELS[id], name: this.egw.lang(MailApp.BUILTIN_LABELS[id].name)};
		}
		return {...builtin, ...this.getCustomLabels()};
	}

	/**
	 * All labels represented in row flags
	 */
	getLabelIds()
	{
		return Object.keys(this.getAllLabels());
	}

	/**
	 * Check if an action is a built-in or configured label
	 */
	isLabel(_id: string)
	{
		return this.getLabelIds().includes(_id);
	}

	/**
	 * Labels currently set on a row, as {value, label} pairs for Et2CategoryBox - never includes
	 * customFlag1-5.  Callers decide whether the count found justifies displaying anything.
	 */
	getRowLabelTags(flags: Record<string, string>): Array<{ value: string, label: string }>
	{
		const labels = this.getAllLabels();
		return Object.keys(flags)
			.filter(id => !!labels[id])
			.map(id => ({value: id, label: labels[id].name}));
	}

	/**
	 * A label's color as it may go into a CSS rule: a hex color, or '' for anything else.
	 *
	 * The color is set on a mail category, which other users than the one who set it can see.
	 * Any other text would add CSS of its own to the list of everyone seeing the label -
	 * the server only passes on a hex color too (Api\Mail\CustomLabels::cssColor()).
	 */
	static cssColor(_color: unknown): string
	{
		const color = typeof _color === 'string' ? _color.trim() : '';
		return /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color) ? color : '';
	}

	/**
	 * Inject every label's colors (built-in label1-5 and configured ones alike) as a row stylesheet
	 */
	updateCustomLabelStylesheet()
	{
		const style = new CSSStyleSheet();
		const customLabels = this.getAllLabels();
		for (const labelId of Object.keys(customLabels))
		{
			// only a hex color goes into the rules, see cssColor() - a label without one gets none
			const color = MailApp.cssColor(customLabels[labelId].color);
			if (!color)
			{
				continue;
			}
			// Et2CategoryTag (row label-chip line) resolves its color via --cat-<id>-color, keyed by the same name-based id used everywhere else here
			// so it has to be added here.
			// :host, not :root - this sheet is adopted into the datagrid's own shadow root (addRowStylesheet()), not applied document-globally.
			style.insertRule(
				`:host { --cat-${CSS.escape(labelId)}-color: ${color}; }`
			)
			style.insertRule(
				`tr.mail.${CSS.escape(labelId)} { --mail-left-border-color: ${color}; }`
			)
		}
		this.nm?.addRowStylesheet(style);
	}

	/**
	 * Fixed set of flagging options - flagged + the 5 colored custom flags, in toolbar order
	 */
	private static readonly FLAG_IDS = ['flagged', 'customFlag1', 'customFlag2', 'customFlag3', 'customFlag4', 'customFlag5'];

	/**
	 * Wire the "Set / Remove Labels" and "Flag / Unflag" toolbar dropdowns (mail_ui.inc.php's
	 * get_toolbar_actions(), ids 'setLabel'/'flag') so each shows a checkmark for whichever of
	 * its options are actually set on the currently focussed message.
	 *
	 * Called once per toolbar instance (list+preview's persistent 'toolbar', or a fresh
	 * 'displayToolbar' per full-view page load) - the toolbar itself decides which of its
	 * children exist, this only looks up the two dropdown-button ids if/when they're there
	 * (eg. 'setLabel' is hidden entirely without SUPPORTS_KEYWORDS).
	 *
	 * @param toolbar the <et2-toolbar> widget instance
	 */
	async wireLabelFlagDropdowns(toolbar: any)
	{
		if (!toolbar) return;
		// Actions are applied via a reactive property (Et2Toolbar.actions=...) - the dropdown-
		// button children it builds from them don't exist synchronously right after that
		// assignment, only once its own pending Lit update has actually committed.
		await toolbar.updateComplete;

		// Et2DropdownButton's `id` is its own reactive property, not reflected onto the actual
		// HTML id attribute - a "#setLabel" CSS selector never matches it, so look up by the
		// property instead.
		const dropdowns: any[] = Array.from(toolbar.querySelectorAll('et2-dropdown-button'));
		this.wireDropdownCheckedState(dropdowns.find(d => d.id === 'setLabel'), () => this.getLabelIds());
		this.wireDropdownCheckedState(dropdowns.find(d => d.id === 'flag'), () => MailApp.FLAG_IDS);
	}

	/**
	 * @param dropdown an <et2-dropdown-button> instance, or null/undefined if this toolbar
	 *  doesn't have one (eg. 'setLabel' without SUPPORTS_KEYWORDS)
	 * @param getIds returns the full set of ids this dropdown's options can match against -
	 *  called lazily (labels can be added/removed via Categories admin after page load)
	 */
	private wireDropdownCheckedState(dropdown: any, getIds: () => string[])
	{
		if (!dropdown || dropdown._flagStateWired) return;
		dropdown._flagStateWired = true;

		// Lazy - only recomputed when the dropdown is actually opened, since each click already
		// closes it and re-executes the existing mail_flag/flag action path unchanged, so there's
		// no need to keep options "live" mid-interaction.
		dropdown.dropdownNode?.addEventListener('sl-show', () => this.refreshDropdownCheckedState(dropdown, getIds()));
	}

	/**
	 * Recompute one toolbar dropdown's checked options from the currently focussed message
	 *
	 * @param dropdown an <et2-dropdown-button> instance
	 * @param ids the ids from `getIds()` that this dropdown's options can match against
	 */
	refreshDropdownCheckedState(dropdown: any, ids: string[])
	{
		const dataElem = egw.dataGetUIDdata(this.currentlyFocussed);
		const flags = dataElem?.data?.flags || {};
		dropdown.select_options = (dropdown.select_options || []).map(option => ({
			...option,
			checked: ids.includes(option.value) ? !!flags[option.value] : option.checked,
		}));
	}

	/**
	 * Handle a push notification about entry changes from the websocket
	 *
	 * Get's called for data of all apps, but should only handle data of apps it displays,
	 * which is by default only it's own, but can be for multiple apps eg. for calendar.
	 *
	 * @param  pushData
	 * @param {string} pushData.app application name
	 * @param {(string|number)} pushData.id id of entry to refresh or null
	 * @param {string} pushData.type either 'update', 'edit', 'delete', 'add' or null
	 * - update: request just modified data from given rows.  Sorting is not considered,
	 *		so if the sort field is changed, the row will not be moved.
	 * - edit: rows changed, but sorting may be affected.  Requires full reload.
	 * - delete: just delete the given rows clientside (no server interaction neccessary)
	 * - add: requires full reload for proper sorting
	 * @param {object|null} pushData.acl Extra data for determining relevance.  eg: owner or responsible to decide if update is necessary
	 * @param {number} pushData.account_id User that caused the notification
	 */
	push(pushData)
	{
		// don't care about other apps data, reimplement if your app does care eg. calendar
		if (pushData.app !== this.appname) return;

		const id0 = typeof pushData.id === 'string' ? pushData.id : pushData.id[0];
		const acc_id = id0.split('::')[1];
		// pushData.acl.folder (a real "/"-joined path, e.g. "INBOX/Sub") is already computed by
		// every caller for the Trash/Junk/Drafts/Sent check below - use it here too instead of
		// re-deriving it from id0's own third segment, which isn't reliably a base64(path) at all:
		// JMAP-native row ids (accountId::profileID::folderId::emailId, used for real JMAP/Stalwart
		// accounts) put the raw JMAP Mailbox id there, not base64(path) like the classic
		// accountId::profileID::base64(path)::uid shape does - atob() on that would silently
		// produce garbage instead of throwing, breaking folder-tree badge updates below.
		const foldertree = this.et2 ? this.et2.getWidgetById('nm[foldertree]') : null;
		// Dovecot's push (Lua plugin) sends the mailbox name with the server's own hierarchy delimiter,
		// eg. "INBOX.Einkauf" for a "." delimiter, while the folder-tree uses "/"-joined paths ("INBOX/Einkauf"),
		// so the unseen counter of every folder below INBOX was never found (only INBOX and top-level folders)
		if (foldertree && typeof pushData.acl.folder === 'string' && pushData.acl.folder.includes('.') &&
			!foldertree.getNode(acc_id+'::'+pushData.acl.folder))
		{
			const canonical = pushData.acl.folder.replace(/\./g, '/');
			if (foldertree.getNode(acc_id+'::'+canonical))
			{
				pushData.acl.folder = canonical;
			}
		}
		const folder = acc_id+'::'+pushData.acl.folder;
		this.push_active[acc_id] = true;

		// update unseen counter in folder-tree (also for delete) - unless it's a real JMAP account,
		// whose counters we fetch ourselves directly from the JMAP server (MailJmap.requestCounterSync()):
		// a pushed one took the longer way, and could bring back an older value
		if (foldertree && pushData.acl.folder && typeof pushData.acl.unseen !== 'undefined' &&
			!this.jmap?.countersManaged(acc_id))
		{
			const folder_id = {};
			folder_id[folder] = pushData.acl.unseen;
			this.setFolderStatus(folder_id);
		}

		// Email/changes has no per-folder scope (mailboxIds is just a property of the Email
		// object) - a plain "delete" in the UI moves the message to Trash rather than destroying
		// it, so JMAP reports that as an "updated" change, not "destroyed" (see the wildcard
		// "*"-folderId case below). pushData.id/acl.folder above only ever reflect the email's
		// CURRENT (post-move) mailbox, so a still-open view of the folder it was moved OUT OF
		// otherwise never hears about it at all - confirmed live 2026-11-05: the folder-tree
		// unseen counter above updates fine, but the row itself never disappeared from the
		// source folder's grid. Api\Mail\Imap\Jmap::pushCallback() sends every mailbox this email
		// CURRENTLY belongs to as acl.mailboxIds; drop any OTHER cached copy of the row the same
		// way the "*"-wildcard delete case below does, before handling the actual update.
		if (pushData.type === 'update' && Array.isArray(pushData.acl.mailboxIds))
		{
			const parts = id0.split('::');
			const escaped = [parts[0], parts[1], parts[3]].map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
			const regexp = new RegExp(`^${this.appname}::${escaped[0]}::${escaped[1]}::(.*)::${escaped[2]}$`);
			Object.entries(this.egw.dataSearchUIDs(regexp)).forEach(([fullUid]) =>
			{
				const match = fullUid.match(regexp);
				if (match && !pushData.acl.mailboxIds.includes(match[1]))
				{
					super.push({...pushData, id: fullUid.replace(new RegExp(`^${this.appname}::`), ''), type: 'delete'});
				}
			});
		}

		// only handle delete by default, for simple case of uid === "$app::$id"
		if (pushData.type === 'delete')
		{
			[].concat(pushData.id).forEach(uid => {
				const parts = uid.split('::');
				// a destroyed mailbox (id has no emailId segment) - only ever sent once its real
				// path is known (see MailJmap.buildWsPushPayload()'s folderPaths-cache lookup), so
				// remove its folder-tree node directly: egw.data has no notion of folder-tree
				// nodes at all, there's no dataHasUID()-based path for this like there is for rows
				if (parts.length === 3)
				{
					this.removeLeaf({[folder]: pushData.acl.folder});
					return;
				}
				// a destroyed email's folder can never be resolved via JMAP after the fact (see
				// MailJmap.buildEmailDeletePush()/Api\Mail\Imap\Jmap::pushCallback()'s own comments
				// for why) - the folderId segment is a literal "*" wildcard in that case. Email ids
				// are unique per account, so search the row cache directly instead of an exact-match
				// lookup: whichever folder(s) currently have this row cached get it removed.
				if (parts[2] === '*')
				{
					const escaped = [parts[0], parts[1], parts[3]].map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
					const regexp = new RegExp(`^${this.appname}::${escaped[0]}::${escaped[1]}::.*::${escaped[2]}$`);
					// dataRefreshUIDs() only notifies widgets that previously registered via
					// dataRegisterUID() for that exact uid - our NextMatch doesn't use that
					// mechanism, so it would silently do nothing (confirmed live). Use
					// dataSearchUIDs() just to discover the real cached uid(s) instead, then feed
					// each one through the same already-working exact-match delete below.
					Object.keys(this.egw.dataSearchUIDs(regexp)).forEach(fullUid => {
						pushData.id = fullUid.replace(new RegExp(`^${this.appname}::`), '');
						super.push(pushData);
					});
					return;
				}
				pushData.id = uid;
				super.push(pushData);
			});
			return;
		}

		// notify user a new mail arrived
		if (pushData.type === 'add' && pushData.acl.event === 'MessageNew')
		{
			// never notify for Trash, Junk, Drafts or Sent folder (user might use Sieve to move mails there!)
			if (pushData.acl.folder.match(/^(INBOX.)?(Trash|Spam|Junk|Drafts|Sent)$/)) return;
			// show a (count-less) badge on the mail tab, if the user is currently in another app
			const framework:EgwFramework = egw_getFramework();
			if (framework?.activeApp?.name !== 'mail') framework?.tabNotification?.('mail', ' ');
			// check if user wants a new mail notification
			this.notifyNew(pushData);
		}
		// check if we might not see it because we are on a different mail account or folder
		const nm = this.et2 ? this.et2.getWidgetById('nm') : null;
		const nm_value = nm ? nm.getValue() : null;

		// nm_value.selectedFolder is not always set, read it from foldertree, if not
		let displayed_folder = (nm_value ? nm_value.selectedFolder : null) || (foldertree ? foldertree.getValue() : '');
		if (!displayed_folder.match(/::/)) displayed_folder += '::INBOX';
		if (folder === displayed_folder)
		{
			switch(pushData.acl.event)
			{
				case 'Flags':
				case 'FlagsSet':
					// TB (probably other MUA too) mark mail as deleted, our UI removes/expunges it immediately
					if (pushData.acl.flags.includes('\\Deleted') || pushData.acl.flags.includes('$deleted'))
					{
						pushData.type = 'delete';
						return super.push(pushData);
					}
					// A real JMAP account pushes all keywords the message has now ("Flags"): nothing to
					// fetch, if the row shows exactly these already - as it does for every change made
					// in this window, which the server just reports back to us.
					if (pushData.acl.event === 'Flags' && this.jmap?.rowShowsKeywords(id0, pushData.acl.flags))
					{
						break;
					}
					// fall through - a flag/keyword change is a plain in-place row refresh either way
				case 'FlagsClear':
					nm.refresh(pushData.id, Et2DatagridUpdateTypes.UPDATE_IN_PLACE);
					break;
				default:
					// Just update the nm (todo: pushData.message = total number of messages in folder)
					// the mail server might not show a just delivered mail to us yet, see retryMissingNewMail()
					if (pushData.type === 'add')
					{
						this.jmap?.expectNewMail(pushData.id, folder);
					}
					nm.refresh(pushData.id, pushData.type === 'update' ? 'update-in-place' : pushData.type, pushData.messages);
			}
		}
	}

	/** How long to wait before asking once more for a pushed new mail the mail server did not have yet, ms */
	static readonly NEW_MAIL_RETRY_DELAY = 3000;

	/** Pending retryMissingNewMail() timers, cleared when the app is destroyed */
	private newMailRetryTimers : Set<number>;

	/**
	 * Ask once more for a pushed new mail, which the mail server answered not to have
	 *
	 * The push about a new mail can arrive before the mail server shows the message to us, eg. when
	 * several mails are delivered within a few seconds. The list then gets no row for it and nothing
	 * would ask again before the next push or reload.
	 *
	 * Only called for a mail a push announced and the server reported as not found, see
	 * MailJmap.expectNewMail(). A list which meanwhile displays another folder is left alone.
	 * A mail still missing on the retry is given up: it was moved or deleted right after delivery.
	 *
	 * @param id row id as pushed, with or without the "mail::" prefix
	 * @param folder "<acc_id>::<folder path>" the mail was pushed for
	 */
	retryMissingNewMail(id : string, folder : string)
	{
		const timer = window.setTimeout(() =>
		{
			this.newMailRetryTimers.delete(timer);
			const nm = this.et2?.getWidgetById('nm');
			if (!nm) return;

			const foldertree = this.et2.getWidgetById('nm[foldertree]');
			let displayed_folder = nm.getValue()?.selectedFolder || (foldertree ? foldertree.getValue() : '');
			if (!displayed_folder.match(/::/)) displayed_folder += '::INBOX';
			if (displayed_folder === folder)
			{
				nm.refresh(id, 'add');
			}
		}, MailApp.NEW_MAIL_RETRY_DELAY);
		(this.newMailRetryTimers ??= new Set()).add(timer);
	}

	/**
	 * Check if user want's new mail notification
	 *
	 * @param pushData
	 */
	notifyNew(pushData)
	{
		const framework = egw_getFramework();
		const notify = this.egw.preference('new_mail_notification', 'mail');
		const message = egw.lang('New mail from %1', pushData.acl.from)+'\n'+pushData.acl.subject+'\n'+pushData.acl.snippet;
		if (typeof notify === 'undefined' || notify === 'always' ||
			notify === 'not-mail' && framework && framework.activeApp.appName !== 'mail')
		{
			this.egw.message(message, 'success');
			this.egw.notification(egw.lang('new mail'), {body: message, tag: 'mail', icon: egw.image('navbar', 'mail')});
		}
	}

	/**
	 * Observer method receives update notifications from all applications
	 *
	 * App is responsible for only reacting to "messages" it is interested in!
	 *
	 * @param {string} _msg message (already translated) to show, eg. 'Entry deleted'
	 * @param {string} _app application name
	 * @param {(string|number)} _id id of entry to refresh or null
	 * @param {string} _type either 'update', 'edit', 'delete', 'add' or null
	 * - update: request just modified data from given rows.  Sorting is not considered,
	 *		so if the sort field is changed, the row will not be moved.
	 * - edit: rows changed, but sorting may be affected.  Requires full reload.
	 * - delete: just delete the given rows clientside (no server interaction neccessary)
	 * - add: requires full reload for proper sorting
	 * @param {string} _msg_type 'error', 'warning' or 'success' (default)
	 * @param {object|null} _links app => array of ids of linked entries
	 * or null, if not triggered on server-side, which adds that info
	 * @return {false|*} false to stop regular refresh, thought all observers are run
	 */
	observer(_msg, _app, _id, _type, _msg_type, _links)
	{
		switch(_app)
		{
			case 'mail':
				if (_id === 'sieve')
				{
					// the framework treats this as handled by refreshing the mail app and stops, so the
					// sieve rule list in extra_iframe never gets updated: refresh it ourselves
					// (extra_iframe is an et2-iframe web component: the real <iframe> is its .iframe property)
					const iframe : any = this.et2?.getWidgetById('extra_iframe');
					const contentWindow = iframe?.iframe?.contentWindow;
					if (contentWindow?.app?.mail)
					{
						contentWindow.app.mail.sieveRefresh();
					}
					return false;	// mail nextmatch needs NOT to be refreshed
				}
				// stop refresh, in case push has already deleted it
				// (done here as it's hard to know if imap server supports push on delete
				// and if both happen sometimes we "loose" a row as nextmatch removes it anyway)
				if (_type === 'delete' && !this.egw.dataHasUID('mail::'+_id)) return false;
				break;

			case 'mail-account':	// update tree with given mail account _id and _type
				const tree = this.et2 ? this.et2.getWidgetById(this.nm_index+'[foldertree]') : null;
				if (!tree) break;
				const node = tree.getNode(_id);
				// Make sure ID is a string, that's what tree uses
				_id = "" + _id;
				switch(_type)
				{
					case 'delete':
						if (node)	// we dont care for deleted accounts not shown (eg. other users)
						{
							tree.deleteItem(_id);
							// ToDo: blank list, if _id was active account
						}
						break
					case 'update':
					case 'edit':
						if (node)	// we dont care for updated accounts not shown (eg. other users)
						{
							// refreshItem() with no data re-runs the tree's own JMAP-first
							// autoloading callback (folderTreeAutoload()) for this account's
							// root node - same mechanism the 'add' case below already uses
							// successfully, no need for the classic-only ajax_reloadNode round
							// trip anymore
							tree.refreshItem(_id);
						}
						break;
					case 'add':
						const current_id = tree.getValue();

						tree._selectOptions.push({
							id: "" + _id,
							// folderTreeAutoload() reads item.value (not item.id) to decide which
							// account's folders to fetch - without this, it sends profileID=undefined,
							// which ProfileHandler::jmapBootstrap() resolves to Ui::$icServerID (the
							// currently active account) instead of failing, so this node would silently
							// show the WRONG account's folders rather than this new one's (found live,
							// boulder.egroupware.org, 2026-12-18)
							value: "" + _id,
							// Use text instead of label because server side is only sending text
							text: this.egw.lang("Loading..."),
							selected: false,
							loading: true,
							lazy: true
						});
						tree.requestUpdate("_selectOptions");
						tree.updateComplete.then(async () =>
						{
							try
							{
								// need to wait tree is refreshed: current and new id are there AND current folder is selected again
								await tree.refreshItem(_id);
								if (tree.getNode(_id) && tree.getNode(current_id))
								{
									if (!tree.getSelectedNode())
									{
										tree.reSelectItem(current_id);
									}
									else
									{
										// open new account
										// need to wait new folders are loaded AND current folder is selected again
										await tree.openItem(_id, true);
										if (tree.getNode(_id + '::INBOX'))
										{
											if (!tree.getSelectedNode())
											{
												tree.reSelectItem(current_id);
											}
											else
											{
												this.changeFolder(_id + '::INBOX', tree, current_id);
												tree.reSelectItem(_id + '::INBOX');
											}
										}
									}
								}
							}
							catch (e)
							{
								// refreshItem() has no internal error-leaf fallback for a
								// freshly-added account's placeholder node (unlike the ordinary
								// expand-a-node path, see folderTreeAutoload()) - without this,
								// an unhandled rejection here left the "Loading..." placeholder
								// stuck forever with no visible error
								const stuck = tree._selectOptions.findIndex((option: any) => option.id === "" + _id);
								if (stuck !== -1)
								{
									tree._selectOptions[stuck] = {
										...tree._selectOptions[stuck],
										text: this.egw.lang("Error loading account %1: %2", _id, e?.message || e),
										loading: false,
										lazy: false,
									};
									tree.requestUpdate("_selectOptions");
								}
								console.error("mail-account 'add' push handler failed", e);
							}
						});
						break;
					default: // null
				}
		}
		return undefined;
	}

	/**
	 * Callback function for dataFetch caching.
	 *
	 * We only cache the first chunk (50 rows), and only if search filter is not set,
	 * but we cache this for every combination of folder, filter & filter2.
	 *
	 * We do not cache, if we dont find selectedFolder in query_context,
	 * as looking it up in tree causes mails to be cached for wrong folder
	 * (Probably because user already clicked on an other folder)!
	 *
	 * @param {object} query_context Query information from egw.dataFetch()
	 * @returns {string|false} Cache key, or false to not cache
	 */
	nmCache(query_context)
	{
		// Only cache first chunk of rows, if no search filter
		if((!query_context || !query_context.start) && query_context.count == 0 &&
			query_context.filters && query_context.filters.selectedFolder &&
			!(!query_context.filters || query_context.filters.search)
		)
		{
			// Make sure keys match, even if some filters are not defined
			return JSON.stringify({
				selectedFolder: query_context.filters.selectedFolder || '',
				cat_id: query_context.filters.cat_id || '',
				filter: query_context.filters.filter || '',
				filter2: query_context.filters.filter2 || '',
				sort: query_context.filters.sort
			});
		}
		return false;
	}

	/**
	 * nextmatch normally handles updates and selection of next row after delete, but mail is different
	 *
	 * Mail uses the delete event's remembered neighbours and selects one only if
	 * the user uses an arrow key in the next 10 seconds.
	 *
	 * The datagrid also has its own native Up/Down handling bound on its table, which
	 * would otherwise race this listener depending on where the browser happens to park
	 * focus after the deleted row's DOM node is removed. Listening on the
	 * capture phase makes mail see the key first, but we only actually act - and stop the
	 * event - when real focus has NOT already recovered onto a rendered grid row.  Once
	 * focus is back on a row (which is normally the case well before a human can react),
	 * the grid's own activeRowIndex is trustworthy again and must be left to handle
	 * navigation (and, via Et2Nextmatch's own capture-phase action-shortcut handler,
	 * subsequent Delete-key presses) as usual.
	 *
	 * @param Et2Nextmatch nm
	 * @param string[] row_ids
	 * @param string type
	 */
	refresh(nm : Et2Nextmatch, row_ids : string[], type : Et2DatagridUpdateType)
	{
		const selectRemembered = (event : CustomEvent<{previousRowId : string | null; nextRowId : string | null}>) =>
		{
			const selectNeighbour = (e : KeyboardEvent) =>
			{
				if(e.keyCode !== EGW_KEY_ARROW_UP && e.keyCode !== EGW_KEY_ARROW_DOWN)
				{
					return;
				}
				// Focus already resting on a real row means the grid's own navigation
				// has recovered and is trustworthy - defer to it instead of hijacking
				// what may be unrelated, later keyboard navigation.
				let active : Element | null = document.activeElement;
				while(active?.shadowRoot?.activeElement)
				{
					active = active.shadowRoot.activeElement;
				}
				if(active?.closest?.("[data-row-index]"))
				{
					return;
				}

				e.preventDefault();
				e.stopImmediatePropagation();

				const rowId = e.keyCode === EGW_KEY_ARROW_UP ? event.detail.previousRowId : event.detail.nextRowId;
				if(!rowId) return;
				nm.selectSingleRow(rowId);
				nm.focusRowById(rowId);
			};
			document.addEventListener("keydown", selectNeighbour, {capture: true, once: true});
			window.setTimeout(() => document.removeEventListener("keydown", selectNeighbour, {capture: true}), 10000);
		};
		nm.addEventListener("et2-rows-deleted", selectRemembered as EventListener, {once: true});
		nm.refresh(row_ids, type);
		window.setTimeout(() => nm.removeEventListener("et2-rows-deleted", selectRemembered as EventListener), 0);
	}

		/**
	 * mail rebuild Action menu On nm-list
	 *
	 * Et2Nextmatch has no set_actions() (that was the legacy nextmatch_widget's API) - actions are
	 * pushed through its reactive `actions` property instead, which merges by action id rather than
	 * replacing wholesale (see updateCopyToAction() for the full explanation). Calling the no-longer-
	 * existent set_actions() here silently threw, so a server-pushed "moveto" refresh (after a real
	 * move) never actually reached the menu.
	 *
	 * @param _actions
	 */
	rebuildActionsOnList(_actions)
	{
		(this.et2.getWidgetById(this.nm_index) as any).actions = _actions;
	}

	/**
	 * Does _id look like a real "(mail::)?accountID::profileID::mailboxId::emailId" message row
	 * id - i.e. would MailJmap.messageReference() accept it? Mirrors that method's own shape
	 * check (kept in sync manually, jmap.ts's version is private) - used to defensively filter
	 * out anything else (e.g. a bare folder id) before handing it to egw.dataRefreshUID(), which
	 * has no validation of its own. See feedback_et2nextmatch_mail_regression memory.
	 */
	private isValidRowId(id : string) : boolean
	{
		let parts = String(id || '').split('::');
		if (parts[0] === 'mail') parts = parts.slice(1);
		return parts.length === 4 && !!parts[1] && !!parts[2] && !!parts[3];
	}

	/**
	 * fetchCurrentlyFocussed - implementation to decide wich mail of all the selected ones is the current
	 *
	 * @param _selected array of the selected mails
	 * @param _reset bool - tell the function to reset the global vars used
	 */
	fetchCurrentlyFocussed(_selected, _reset?) {
		// reinitialize the buffer-info on selected mails
		if (_reset == true || typeof _selected == 'undefined')
		{
			if (_reset == true)
			{
				// Request updated data, if possible - skip anything that isn't shaped like a real
				// message row id (a known, not yet root-caused issue can leave something else
				// here instead, e.g. a folder id - see feedback_et2nextmatch_mail_regression
				// memory; dataRefreshUID() has no validation of its own)
				if (this.currentlyFocussed!='' && this.isValidRowId(this.currentlyFocussed)) egw.dataRefreshUID(this.currentlyFocussed);
				for(let k = 0; k < this.selectedMails.length; k++)
				{
					if (this.isValidRowId(this.selectedMails[k])) egw.dataRefreshUID(this.selectedMails[k]);
				}
				//nm.refresh(this.selectedMails,'delete');
			}
			this.selectedMails = [];
			this.currentlyFocussed = '';
			return '';
		}
		for(let k = 0; k < _selected.length; k++)
		{
			if (this.selectedMails.indexOf(_selected[k])==-1)
			{
				this.currentlyFocussed = _selected[k];
				break;
			}
		}
		this.selectedMails = _selected;
		return this.currentlyFocussed;
	}

	/**
	 * openMessage - implementation of the open action
	 *
	 * @param _action
	 * @param _senders - the representation of the elements(s) the action is to be performed on
	 * @param _mode - you may pass the mode. if not given view is used (tryastext|tryashtml are supported)
	 */
	openMessage(_action, _senders, _mode)
	{
		if(typeof _senders == 'undefined' || _senders.length == 0)
		{
			if(this.et2.getArrayMgr("content").getEntry('mail_id'))
			{
				_senders = [];
				_senders.push({id: this.et2.getArrayMgr("content").getEntry('mail_id') || ''});
			}
			if((typeof _senders == 'undefined' || _senders.length == 0) && this.isMainWindow)
			{
				if(this.currentlyFocussed)
				{
					_senders = [];
					_senders.push({id: this.currentlyFocussed});
				}
			}
		}
		const _id = _senders[0].id;
		// reinitialize the buffer-info on selected mails
		if(!['tryastext', 'tryashtml', 'view', 'print', 'print_images'].includes(_mode))
		{
			_mode = 'view';
		}
		this.selectedMails = [];
		this.selectedMails.push(_id);
		this.currentlyFocussed = _id;

		const dataElem = egw.dataGetUIDdata(_id);
		const subject = dataElem.data.subject;
		let command = _mode;
		if(command == 'print_images')
		{
			command = 'print';
		}
		//alert('Open Message:'+_id+' '+subject);
		const h:any = egw().open(_id, 'mail', 'view', command + '=' + _id.replace(/=/g, "_") + '&mode=' + _mode);
		const setTitle = async(w) =>
		{
			// egw().open() resolves to an <et2-dialog> ELEMENT rather than a real Window when the
			// popup opened "inline" (EgwFramework.openPopup()'s own narrow-viewport/"open_popups_in:
			// same_window" branch) - found live 2026-09-28 (ralf, ticket #124351): egw(w) then
			// crashed constructing its per-window Files module (`w.document.querySelectorAll()` on
			// an Element, which has no `.document` at all) - an uncaught promise rejection that also
			// meant the title below silently never got set (a dialog has no window title of its own
			// anyway, so simply skipping is correct, not just crash-safe).
			if (!(w instanceof Window))
			{
				return;
			}
			await egw(w).ready;
			w.document.title = subject;
		}
		if(typeof h?.then == "function")
		{
			h.then(setTitle);
		}
		else
		{
			setTitle(h);
		}
		this.scheduleMarkRead(_id, dataElem.data);
	}

	/**
	 * Open a single message in html mode
	 *
	 * @param _action
	 * @param _elems _elems[0].id is the row-id
	 */
	openAsHtml(_action, _elems)
	{
		this.openMessage(_action, _elems,'tryashtml');
	}

	/**
	 * Open a single message in plain text mode
	 *
	 * @param _action
	 * @param _elems _elems[0].id is the row-id
	 */
	openAsText(_action, _elems)
	{
		this.openMessage(_action, _elems,'tryastext');
	}

	/**
	 * Compose, reply or forward a message
	 *
	 * Named composeMessage() rather than compose() to avoid colliding with the get compose():
	 * MailCompose accessor below - a later same-named class member (this one) always overwrites an
	 * earlier accessor on the prototype, which had silently made every this.compose.xxx() call
	 * (fieldExpander, recipientsOnChange, setEtemplate, ...) throw "not a function" since this method
	 * and that accessor were first introduced together.
	 *
	 * @function
	 * @memberOf mail
	 * @param _action _action.id is 'compose', 'composeasnew', 'reply', 'reply_all' or 'forward' (forward can be multiple messages)
	 * @param _elems _elems[0].id is the row-id
	 */
	composeMessage(_action, _elems)
	{
		// The "New message" toolbar button (index.xet's button[mailcreate]/mobile's composeMail)
		// calls this as composeMessage(false) - a genuinely blank compose, never contextual to
		// whatever message happens to be currently open/focused. The backfill below (meant for
		// reply/reply_all/forward/composeasnew invoked without an explicit row selection, eg. a
		// keyboard shortcut while previewing a message) must NOT run for that case - found live
		// 2026-09-08 (ralf): it was leaking the currently-focused message's own id (and, via
		// settings.smime_type below, its S/MIME status) into an otherwise-blank compose.php url.
		// Only ever non-empty when composeMessage() is invoked from mail_ui::displayMessage()'s
		// "view an attached message" popup (that popup's own `content.part` - the attached
		// message/rfc822 sub-part's id WITHIN the containing message identified by `mail_id` just
		// below) - threaded through to compose.php's own `part` query param so
		// MailCompose.bootstrapCompose() can import that specific attached message into Drafts and
		// reply to IT, instead of (as before this fix) silently replying to the outer/containing
		// message - ticket #124821 (2026-09-22, a real customer): "beim Antworten auf die E-Mail im
		// Anhang wird der zitierte Text völlig ohne Formatierung geschrieben" (replying to the
		// email IN THE ATTACHMENT quoted with no formatting at all) - it was quoting the WRONG,
		// outer message all along, whose own body already embeds the original's headers as raw
		// unformatted text (a bounce/NDM-style auto-notification), not a formatting bug per se.
		let part = '';
		if ((typeof _elems == 'undefined' || _elems.length==0) && _action && _action.id)
		{
			if (this.et2 && this.et2.getArrayMgr("content").getEntry('mail_id'))
			{
				_elems = [];
				_elems.push({id:this.et2.getArrayMgr("content").getEntry('mail_id') || ''});
				part = this.et2.getArrayMgr("content").getEntry('part') || '';
			}
			if ((typeof _elems == 'undefined' || _elems.length==0) && this.isMainWindow)
			{
				if (this.currentlyFocussed)
				{
					_elems = [];
					_elems.push({id:this.currentlyFocussed});
				}
			}
		}
		// Extra info passed to egw.open()
		const settings: { id: string; from: string; smime_type?: string; mode?: string; pgp_encrypted?: string; part?: string } = {
			// 'Source' Mail UID
			id: '',
			// How to pull data from the Mail IDs for the compose
			from: ''
		};

		// We only handle one for everything but forward
		settings.id = ((typeof _elems == 'undefined'|| _elems.length == 0)?'':_elems[0].id);
		if (part) settings.part = part;
		const content = egw.dataGetUIDdata(settings.id);
		if (content) settings.smime_type = content.data['smime'];
		// PGP has no server-known row field to mirror smime_type above with (100% client-side
		// detection, unlike S/MIME's own `smime` row field) - reuses whatever fetchBody() already
		// found for this exact message the last time it was displayed (MailJmap.peekPgpEncrypted(),
		// a synchronous cache read - see its own docblock). Never triggers a fresh check here:
		// composeMessage() needs to stay fast, and a message that was never actually opened/viewed
		// simply doesn't get the reply/forward auto-match, same as forwarding a batch of still-
		// loading messages. The `pgp` compose action is encryption only (Mailvelope) - there's no
		// equivalent for "was this PGP-signed" yet, since PGP has no sign-on-send mechanism at all
		// (doc/ai/projects/mail-pgp-signature-verification.md's "Planned follow-up" #3).
		if (this.jmap.peekPgpEncrypted(settings.id)) settings.pgp_encrypted = '1';
		switch(_action.id)
		{
			case 'compose':
				if (_elems.length == 1)
				{
					//mail_parentRefreshListRowStyle(settings.id,settings.id);
				}
				else
				{
					return this.composeMessage('forward',_elems);
				}
				break;
			case 'forward':
			case 'forwardinline':
			case 'forwardasattach':
				if (_elems.length>1||_action.id == 'forwardasattach')
				{
					settings.from = 'forward';
					settings.mode = 'forwardasattach';
					if (typeof _elems != 'undefined' && _elems.length>1)
					{
						for(let j = 1; j < _elems.length; j++)
						settings.id = settings.id + ',' + _elems[j].id;
					}
					// The reuse-detection regex matches compose.php - an already-open popup from any
					// of the entry points this project already converted has that url, and
					// setCompose() below works the same way regardless (it only ever touches the
					// loaded etemplate2/widgets, never the popup's own opening url).
					//
					// MailCompose.bootstrapForwardAsAttachment() (mail/js/compose.ts) is already
					// fully JMAP-native and already dispatched by bootstrapCompose() for
					// from='forward'+mode='forwardasattach' - so the "nothing to reuse" case now
					// opens via mail/compose.php too, same as every other action - falling back to
					// openComposePopupUrlPost() (a real POST fallback, closing the gap this comment
					// used to document) when the resulting url would be too long for a GET request
					// (many forwarded messages), same "GET when short, POST when not" split
					// composeWithPreset() already uses.
					const accId = rowIdProfileID(settings.id);
					const tooLong = egw.urlParamsTooLong({
						from: settings.from, id: settings.id, acc_id: accId,
						mode: settings.mode, smime_type: '',
					});
					return egw.openWithinWindow("mail", "setCompose", {
						data:{
							emails:{
								ids:settings.id,
								processedmail_id: settings.id
							}
						}
						}, settings, COMPOSE_POPUP_URL_PATTERN, undefined,
						tooLong ? () => this.openComposePopupUrlPost(settings, accId) : () => this.openComposePopupUrl(settings, accId));
				}
				else
				{
					settings.from = 'forward';
					settings.mode = 'forwardinline';
				}
				break;
			default:
				// No further client side processing needed for these
				settings.from = _action.id;
		}
		// doc/ai/projects/mail-compose-jmap-migration.md, Step 10 - every single-message compose
		// (new/reply/reply_attachments/reply_all/composeasnew/inline forward) now opens via
		// mail/compose.php, a thin real page (no IMAP/session work of its own - see that file's
		// own docblock) whose only job is to carry egw.js's bootstrap script tag plus a
		// data-mail-start attribute calling MailApp.bootstrapComposePopup() once ready - not a
		// server round-trip to mail_compose::compose() at all. Used to be an about:blank popup
		// built via egw.clientSidePopup() (still used/kept as a generic primitive for other future
		// callers), moved to this real-page approach instead (ralf, 2026-09-07): an about:blank
		// document has no real top-level HTTP response of its own, so its security context stayed
		// opaque even for same-origin script/fetch traffic, which Chrome flags as "third-party
		// cookie" use - and a reload/F5 had nothing to re-run at all (just an empty about:blank
		// page), where a real URL naturally re-triggers the same bootstrap (egw.js's own
		// "opener-reuse" branch takes over if window.opener is still alive). Used to be gated
		// behind a "jmapCompose" testing toggle (removed - ralf: "it was only a temporary means
		// for testing").
		// A genuinely blank new message (settings.from still '') composes from the user's current
		// ActiveProfileID, same as classic mail_compose's own constructor default - NOT from
		// settings.id, which may be backfilled from the currently-selected/previewed message for
		// unrelated reasons (see the backfill above) even when this action itself is 'compose'.
		// ActiveProfileID can still hold a stale pre-JMAP `acc_id::folder` value on a long-running
		// instance (nothing migrates an already-stored preference; api/src/Mail.php's own
		// restoreSessionData() still has to tolerate that legacy combined format) - split it the
		// same way refreshQuotaDisplay() already does for the identical reason, so acc_id in the
		// compose.php url is always a bare account id (found live 2026-09-14, ralf: a customer's
		// hung/unresponsive compose popup, url carried acc_id=9::INBOX/006-IF-ORGA-LEITUNG).
		const accId = settings.from && settings.id ?
			rowIdProfileID(settings.id) : (this.egw.preference('ActiveProfileID', 'mail') || '').toString().split('::')[0];
		return this.openComposePopupUrl(settings, accId);
	}

	/**
	 * Context-menu action 'composetosender' (ticket #126151): a brand-new, blank compose
	 * addressed to this row's actual sender - NOT a re-edit of the whole message the way
	 * 'composeasnew'/composeMessage() above works. Added so a mail list row's own sender/
	 * address chip no longer has to intercept a plain click/tap to offer this (see the row
	 * templates' disableClickAction="true" and Et2UrlEmailReadonly.transformAttributes()).
	 *
	 * @param _action
	 * @param _elems _elems[0].id is the row-id
	 */
	composeToSender(_action, _elems)
	{
		const id = (_elems && _elems.length ? _elems[0].id : '') || this.currentlyFocussed || '';
		const data = id ? egw.dataGetUIDdata(id) : null;
		const address = data?.data?.fromaddress || '';
		if (address) Et2UrlEmail.action(address);
	}

	/**
	 * Build and open a mail/compose.php popup url from composeMessage()'s own `settings` shape -
	 * factored out so the batch-forwardasattach branch above can call it too, as an `_open_new`
	 * override for openWithinWindow()'s "nothing to reuse" case (see its own comment).
	 */
	private openComposePopupUrl(settings : { id : string, from : string, smime_type? : string, mode? : string, pgp_encrypted? : string, part? : string }, accId : string) : Window | void
	{
		// Narrow-viewport half of the same condition EgwFramework.openPopup() (kdots/js/
		// EgwFramework.ts) itself uses to decide "render this inline instead of a real popup
		// window" - but compose.php's own URL has carried no menuaction= since
		// mail_compose::compose()'s classic postback handler was removed (doc/ai/projects/
		// mail-compose-jmap-migration.md, Step 10), so that mechanism never actually triggers for
		// compose - found live 2026-09-14 investigating "the (+) button doesn't open compose as a
		// popup on mobile, it opens inline in the page instead". Handled here directly instead:
		// openComposeDialog() builds the SAME inline Et2Dialog EgwFramework.openPopup() would have
		// (same pattern EgwApp.viewEntry()/mobileView() already use for the mobile message view),
		// reusing the exact client-side JMAP bootstrap (MailCompose.setEtemplate() ->
		// bootstrapCompose()) a real popup already uses - no Api\Etemplate::exec() server-side
		// parse needed, same "no server-side opening" philosophy as compose.php itself.
		//
		// Deliberately checks matchMedia only, not the "open_popups_in: same_window" preference
		// EgwFramework.openPopup() also honors - that preference is a desktop customization,
		// unrelated to this bug, and reading it needs an async egw.preference() round-trip that
		// would delay the window.open() a real popup needs below far enough to risk the popup
		// blocker (found live: it also broke existing synchronous-call tests expecting
		// egw.link()/egw.openPopup() to fire in the same tick). matchMedia() is synchronous.
		//
		// `!window.opener` (ticket #124351, a real customer: "clicking reply/forward in a message
		// popup does nothing") - openComposeDialog() builds its <et2-dialog> via loadWebComponent()
		// DIRECTLY IN THIS WINDOW's own already-open document, unlike a real compose popup (a fresh
		// page navigation, its own fresh document/JS realm). Live-reproduced (ralf, 2026-09-28): a
		// message opened in its own popup window (window.opener set) is very often narrower than
		// 800px itself - forwarding FROM there hit this same matchMedia branch and threw
		// "NotAllowedError: Sharing constructed stylesheets in multiple documents is not allowed"
		// building every nested Lit component (Et2Dialog/Et2Template/SlIconButton), because a
		// browser's constructed CSSStyleSheet is bound to whichever document originally built it -
		// EGroupware's popup bootstrap reuses opener-window state for exactly this kind of already-
		// open secondary window, so the dialog never actually renders: nothing visible happens,
		// silently. A second, already-open popup can always safely open a THIRD real window instead
		// (a fresh navigation sidesteps this entirely, same as an ordinary compose popup already
		// does) - so this narrow-viewport inline-dialog convenience only applies to the true
		// top-level app window, never to a window that is itself already a popup.
		if(window.matchMedia('(max-width: 800px)').matches && !window.opener)
		{
			void this.openComposeDialog(settings, accId);
			return;
		}

		const compose_list = egw.getOpenWindows("mail", /^compose_/);
		const window_name = 'compose_' + compose_list.length + '_'+ (settings.from || '') + '_' + settings.id;
		const url = this.egw.link('/mail/compose.php', {
			from: settings.from || '',
			id: settings.id || '',
			acc_id: accId,
			mode: settings.mode || '',
			smime_type: settings.smime_type || '',
			pgp_encrypted: settings.pgp_encrypted || '',
			part: settings.part || '',
		});
		return egw.openPopup(url, 870, 'availHeight', window_name, 'mail');
	}

	/**
	 * Inline-dialog equivalent of openComposePopupUrl()'s real popup window, for mobile/narrow
	 * viewport (or the "open_popups_in: same_window" preference) - see openComposePopupUrl()'s own
	 * comment for why this exists instead of relying on EgwFramework.openPopup()'s generic
	 * menuaction-based inline-dialog mechanism.
	 *
	 * Builds an <et2-dialog> directly (same loadWebComponent() pattern EgwApp.viewEntry()/
	 * mobileView() already use), loads mail.compose into it via the lightweight
	 * ajax_composeDialogBootstrap() endpoint (compose.php's own Etemplate::clientSideBootstrap()
	 * call, just reachable as a plain ajax request instead of a full page navigation), then wires
	 * up the SAME MailCompose instance/bootstrap a real popup uses - MailCompose.setEtemplate()
	 * triggers bootstrapCompose() itself, so reply/forward/signature population is identical
	 * either way.
	 *
	 * et2_ready()'s own 'mail.compose' case (above) never fires for an Et2Dialog-loaded template
	 * (Et2Dialog._loadTemplate() deliberately suppresses it, so a dialog can't clobber the host
	 * page's own `this.et2`) - the handful of calls that case makes are replicated here directly
	 * instead, same reasoning mobileView()'s own docblock already documents for 'mail.view'.
	 */
	private async openComposeDialog(settings : { id : string, from : string, smime_type? : string, mode? : string, pgp_encrypted? : string, part? : string }, accId : string) : Promise<void>
	{
		const [bootstrap, {actions, sel_options, content}] = await Promise.all([
			this.egw.request('mail.EGroupware\\Mail\\Compose.ajax_composeDialogBootstrap', []),
			this.getComposeToolbarData(accId),
		]);

		// Same cloning reasoning bootstrapComposePopup() already documents - content/sel_options/
		// actions are shared, cached objects getComposeToolbarData() reuses per account.
		const contentCopy : any = {...content};
		const selOptionsCopy : any = {...sel_options};
		const actionsCopy : any = {...actions};

		// Pre-construct MailCompose with the explicit bootstrap params BEFORE anything touches the
		// `compose` getter - same reasoning bootstrapComposePopup() already documents.
		(<any>window).app._compose = new MailCompose(this, {from: settings.from, sourceId: settings.id, mode: settings.mode, part: settings.part});

		const dialog = <Et2Dialog>loadWebComponent('et2-dialog', {
			class: "mailComposeDialog egw-popup",
			id: "popupMainDiv",
			destroyonclose: true,
			template: bootstrap.url,
			value: {
				content: contentCopy,
				sel_options: selOptionsCopy,
				modifications: {composeToolbar: {actions: actionsCopy}},
				currentapp: 'mail',
				etemplate_exec_id: bootstrap.etemplate_exec_id,
			}
		}, this.et2);
		(framework?.activeApp ? framework.activeApp : document.body).append(dialog);

		await dialog.updateComplete;
		const et2 = dialog.eTemplate.widgetContainer;

		(<any>window).app._compose.setEtemplate(et2);
		const composeToolbar = et2.getWidgetById('composeToolbar');
		if(composeToolbar?.getWidgetById('pgp')?.value ||
			(et2.getArrayMgr('content').data as any)?.mail_plaintext?.includes(this.begin_pgp_message))
		{
			this.mailvelopeAvailable(this.mailvelopeCompose);
		}
		(<any>window).app._compose.fieldExpanderInit();
		(<any>window).app._compose.checkSharingFilemode(undefined);
		(<any>window).app._compose.subject2title();
	}

	/**
	 * openComposePopupUrl()'s own POST fallback, for when `settings.id` (many comma-joined message
	 * ids, batch forward-as-attachment) makes the GET url too long - closes the gap its own
	 * docblock used to document (falling back to egw.openWithinWindow()'s classic
	 * urlParamsTooLong()/openComposePost() path, which posted into the classic mail_compose::
	 * compose() postback; both removed together with compose() itself). Same technique
	 * composeWithPresetPost() already uses: open a blank popup via egw.openPopup('', ...) first,
	 * then POST the (potentially long) `id` into that same window as compose.php's own bootstrap
	 * target - `from`/`acc_id`/`mode`/`smime_type` stay in the url's query string (always short),
	 * only `id` needs to be a form field. compose.php reads `id` via `$_REQUEST` (not `$_GET`-only)
	 * specifically so this works.
	 */
	private async openComposePopupUrlPost(settings : { id : string, from : string, smime_type? : string, mode? : string, pgp_encrypted? : string }, accId : string) : Promise<void>
	{
		const compose_list = egw.getOpenWindows("mail", /^compose_/);
		const window_name = 'compose_' + compose_list.length + '_' + (settings.from || '') + '_post';
		// NOT egw.open('', 'mail', 'add', ...) - found live via ticket #125621: that resolves the
		// mail/add app-registry entry into a REAL url (the classic mail.mail_hooks.compose
		// menuaction, which itself redirects to this SAME compose.php with NO preset/id at all) and
		// navigates the popup there as a side effect, same as a normal egw.open() call anywhere
		// else - it does NOT just reserve a blank window. That unwanted navigation then races the
		// form POST below for control of this same named window - confirmed live (a bare
		// egw.open() call alone, with no form ever submitted, still produced its own GET hit on
		// compose.php) - whichever one the browser applies last wins, so this intermittently
		// showed the blank/default compose instead of the posted preset, with no error anywhere.
		// egw.openPopup('', ...) is a plain window.open('', ...) wrapper with no app-registry/
		// menuaction resolution at all, so nothing else ever navigates this window before the form
		// below deliberately does.
		// egw.openPopup() returns a Promise, not a Window, whenever the current window runs the
		// full desktop framework (egw_open.ts's own openPopup() hands off to
		// EgwFramework.openPopup(), an async method, any time `window.framework` exists - true for
		// every normal desktop tab, not just a bare/isolated one) - awaiting it here is required to
		// ever see the real, named window this reserved, not a pending Promise object whose own
		// (nonexistent) `.name` silently fell back to the `target` default below. Found live: the
		// reserved popup then sat there forever at about:blank while the form POST missed it
		// entirely, landing in a brand new, unrelated tab instead (ralf, customer environment).
		const popup : any = await egw.openPopup('', 870, 'availHeight', window_name, 'mail', true);
		if (!popup) return;	// popup blocked, or blocker-warning dialog already shown
		const target = typeof popup.name === 'string' && popup.name ? popup.name : '_blank';
		const url = this.egw.link('/mail/compose.php', {
			from: settings.from || '', acc_id: accId, mode: settings.mode || '', smime_type: settings.smime_type || '',
			pgp_encrypted: settings.pgp_encrypted || '',
		});
		const doc = document;
		const form = doc.createElement('form');
		form.target = target;
		form.action = url;
		form.method = 'post';
		const input = doc.createElement('input');
		input.type = 'hidden';
		input.name = 'id';
		input.value = settings.id || '';
		form.appendChild(input);
		doc.body.appendChild(form);
		form.submit();
		form.remove();
	}

	/**
	 * Open a fresh client-side compose popup with a preset - the "nothing to reuse" fallback
	 * several other apps' own "email this"/"attach this" actions call (via openWithinWindow()'s
	 * `_open_new` override) instead of a classic menuaction url, closing off entry points from
	 * doc/ai/projects/mail-compose-jmap-migration.md's own Step 10 "explicitly deferred" list one
	 * at a time - each caller already has (or can cheaply derive) its own preset entirely
	 * client-side, so there was nothing server-side left for these to depend on; compose.php just
	 * carries the preset through to bootstrapComposePopup() (see its own @param preset docblock),
	 * same as from/id/acc_id/mode/smime_type already do.
	 *
	 * A preset carrying real content (calendar's own meeting-invite conversion: an event
	 * description that can be a whole mail, plus the full .ics text) can be too long for a GET url
	 * (help.egroupware.org/t/78981's own "414 Request-URI Too Large", the same bug
	 * CustomMailLongBody.test.ts already guards against for the classic path) - falls back to
	 * composeWithPresetPost() in that case, same "GET when short, POST when not" split
	 * egw.openWithinWindow()'s own urlParamsTooLong() check already uses for the classic path.
	 *
	 * @param preset {to?, cc?, bcc?, subject?, files?, filemode?, body?, bodyMimeType?, mimeType?,
	 *  attachmentContents?, attachmentUrls?, msg?} - see bootstrapComposePopup()'s own preset
	 *  docblock for the full shape/semantics of each field
	 * @param from classic from/id compose.php pair (eg. 'reply', 'forward') - only ever needed
	 *  together with a preset by ApiHandler.php's REST `replyEml` case (imports the eml into
	 *  Drafts first, then needs both the reply_id/from pair AND a to/cc/bcc/subject/... preset in
	 *  the SAME popup) - every other caller only ever has a preset, no from/id, so this defaults
	 *  to '' same as before this param existed
	 * @param id classic from/id compose.php pair's row-id half - see `from` above
	 * @param explicitAccId the mail account to compose from - when given, used as-is instead of
	 *  the user's own currently-active-account preference below. ApiHandler.php's REST compose
	 *  endpoint always has to pass this explicitly (ralf, 2026-10-05: "the REST API should NOT use
	 *  the preference about which identity to use, but the specified identity ... as documented") -
	 *  a REST caller specifies (or gets defaulted to the first) `ident_id` server-side regardless
	 *  of what the authenticated user happens to have active in their own desktop session right
	 *  now, so composing had to honor that identity's account, not silently substitute whatever
	 *  account this user's browser last had open. Every other (non-REST, UI-triggered) caller has
	 *  no such specified-identity concept and correctly keeps composing from the user's current
	 *  account, same as before this param existed.
	 */
	composeWithPreset(preset : {
		to? : any, cc? : any, bcc? : any, subject? : string,
		files? : { path : string, name : string, type : string }[],
		filemode? : string, body? : string, bodyMimeType? : 'plain' | 'html', mimeType? : string,
		attachmentContents? : { name : string, type : string, content : string }[],
		attachmentUrls? : { name : string, type : string, url : string, size : number }[],
		msg? : string,
	}, from : string = '', id : string = '', explicitAccId : string = '') : void
	{
		// See composeMessage()'s own comment on this same read - a stale legacy-format preference
		// value must not reach compose.php's acc_id param unsplit.
		const accId = explicitAccId || (this.egw.preference('ActiveProfileID', 'mail') || '').toString().split('::')[0];
		const window_name = 'compose_preset_' + Date.now();
		const presetJson = JSON.stringify(preset);
		if (egw.urlParamsTooLong({preset: presetJson, from, id}))
		{
			void this.composeWithPresetPost(preset, accId, from, id);
			return;
		}
		const url = this.egw.link('/mail/compose.php', {
			from,
			id,
			acc_id: accId,
			mode: '',
			smime_type: '',
			preset: presetJson,
		});
		egw.openPopup(url, 870, 'availHeight', window_name, 'mail');
	}

	/**
	 * composeWithPreset()'s own POST fallback for a too-long preset - same technique
	 * openComposePopupUrlPost() above uses: open a genuinely blank popup via egw.openPopup('', ...)
	 * first (sized/named the same way), then POST the preset into that SAME window, replacing it
	 * with this popup's own client-side bootstrap. compose.php reads $_REQUEST['preset'] (not
	 * $_GET-only) specifically so this works.
	 *
	 * NOT egw.open('', 'mail', 'add', ...) (found live via ticket #125621) - see
	 * openComposePopupUrlPost()'s own docblock for the full story: that call resolves to a REAL
	 * url (the classic mail.mail_hooks.compose menuaction, redirecting back to this same
	 * compose.php with NO preset) and navigates the popup there as a side effect, racing the form
	 * POST below for control of this same named window - confirmed live, a bare egw.open() call
	 * with no form ever submitted still produced its own empty GET hit on compose.php. Whichever
	 * navigation the browser applies last wins, so a REST-composed message intermittently opened
	 * as a blank/default compose instead of the posted preset, with nothing in any log or console
	 * to point at why. egw.openPopup('', ...) is a plain window.open('', ...) wrapper with no
	 * app-registry/menuaction resolution at all, so nothing else ever navigates this window first.
	 */
	private async composeWithPresetPost(preset : object, accId : string, from : string = '', id : string = '') : Promise<void>
	{
		const window_name = 'compose_preset_' + Date.now();
		// see openComposePopupUrlPost()'s identical `await` and its own comment just above that -
		// same gap, same fix: egw.openPopup() returns a pending Promise (not a Window) whenever
		// window.framework exists, i.e. in every normal desktop tab, not just a bare/isolated one.
		const popup : any = await egw.openPopup('', 870, 'availHeight', window_name, 'mail', true);
		if (!popup) return;	// popup blocked, or blocker-warning dialog already shown
		const target = typeof popup.name === 'string' && popup.name ? popup.name : '_blank';
		const url = this.egw.link('/mail/compose.php', {
			from, id, acc_id: accId, mode: '', smime_type: '',
		});
		const doc = document;
		const form = doc.createElement('form');
		form.target = target;
		form.action = url;
		form.method = 'post';
		const input = doc.createElement('input');
		input.type = 'hidden';
		input.name = 'preset';
		input.value = JSON.stringify(preset);
		form.appendChild(input);
		doc.body.appendChild(form);
		form.submit();
		form.remove();
	}

	/**
	 * @deprecated use composeWithPreset({to, cc, bcc}) directly - kept as a thin wrapper only
	 * because egw_open.ts's own mailto() already references this name by its own literal string
	 * (`window.app.mail?.composeMailto`), not worth touching for a pure rename.
	 */
	composeMailto(content : { to? : any, cc? : any, bcc? : any }) : void
	{
		this.composeWithPreset(content);
	}

	/**
	 * Toolbar-action-tree + sel_options needed to bootstrap a client-side compose popup, cached
	 * per account for the life of the MAIN window - see composeToolbarDataPromises's own docblock.
	 *
	 * Same "defer to the opener's own instance instead of caching separately" pattern as the
	 * `jmap` getter above - a clientSidePopup() compose popup gets its own freshly-instantiated
	 * MailApp (no shared module-level state across windows), so this transparently redirects to
	 * window.opener's instance rather than every popup building/caching its own copy. Re-checked
	 * on every call (not cached once) so a popup that outlives its opener falls back to its own
	 * instance/cache instead of reusing one tied to a now-gone window.
	 *
	 * @param accId account/profile id, "acc_id:ident_id" is fine too - the server only uses acc_id
	 * @param skipPredefinedAddresses true: skip the "predefined compose addresses" account
	 *  preference server-side (ApiHandler.php's REST API only - see Compose.php's own
	 *  ajax_getComposeToolbarData() docblock, ticket #125621) - deliberately bypasses the cache
	 *  entirely rather than keying it by this flag too: a REST compose is a one-off, and caching
	 *  its suppressed-preference result would incorrectly serve it to the NEXT, genuinely
	 *  interactive compose of the same account for the rest of this window's life.
	 */
	getComposeToolbarData(accId : string, skipPredefinedAddresses : boolean = false) : Promise<{ actions : object, sel_options : object, content : object }>
	{
		const openerMail : MailApp = MailApp.safeOpener((opener) => (opener as any).app?.mail);
		if (openerMail && openerMail !== this)
		{
			return openerMail.getComposeToolbarData(accId, skipPredefinedAddresses);
		}
		if (skipPredefinedAddresses)
		{
			return this.egw.request(
				'mail.EGroupware\\Mail\\Compose.ajax_getComposeToolbarData', [accId.split(':')[0], true]
			);
		}
		if (!this.composeToolbarDataPromises[accId])
		{
			this.composeToolbarDataPromises[accId] = this.egw.request(
				'mail.EGroupware\\Mail\\Compose.ajax_getComposeToolbarData', [accId.split(':')[0]]
			);
		}
		// Hand every caller its OWN deep copy, never the cached objects themselves: a compose popup
		// writes objects of its own realm into what it gets (eg. its toolbar replaces actions.<id>.data,
		// below bootstrapComposePopup()'s shallow {...actions} copy). Left in this MAIN-window cache,
		// they kept every closed compose popup alive (~20MB each) until the main window reloaded.
		// The cached value is plain JSON from ajax_getComposeToolbarData() and nobody else ever gets
		// a reference to it, so structuredClone() always works.
		return this.composeToolbarDataPromises[accId].then(data => structuredClone(data));
	}

	/**
	 * Ticket #125092 (Ingo/Birgit, via ralf - "ohne Neuladen wird wieder die genommen von der ich
	 * zuvor gewechselt war... als würde die pref nicht neu gelesen"): getComposeToolbarData()'s
	 * own cache is keyed ONLY by accId, kept "for the life of the MAIN window" - it has no way to
	 * know its cached `content.mailaccount` (baked in from whatever mail/LastSignatureIDUsed was
	 * at the time of that FIRST fetch for this account) goes stale the moment a later send updates
	 * that very preference (MailJmap.rememberLastUsedIdentity()) - every LATER compose for the
	 * same account, same main-window lifetime, kept reusing that now-wrong identity pre-selection
	 * without a full page reload (which simply starts a fresh MailApp/cache) ever being involved.
	 * Called right after rememberLastUsedIdentity() updates the preference, so the NEXT compose
	 * for this account re-fetches fresh content instead.
	 *
	 * Same opener-redirect as getComposeToolbarData() itself - a send can complete from within a
	 * popup's own MailJmap instance, whose `this.app` is that popup's OWN freshly-instantiated
	 * MailApp, not the one actually holding the cache.
	 */
	invalidateComposeToolbarData(accId : string) : void
	{
		const openerMail : MailApp = MailApp.safeOpener((opener) => (opener as any).app?.mail);
		if (openerMail && openerMail !== this)
		{
			openerMail.invalidateComposeToolbarData(accId);
			return;
		}
		delete this.composeToolbarDataPromises[accId];
	}

	/**
	 * Bootstrap a compose popup entirely client-side - no server round-trip to
	 * mail_compose::compose() at all for opening it (doc/ai/projects/mail-compose-jmap-migration.md,
	 * Step 10). Run INSIDE the popup itself, via composeMessage()'s
	 * `egw.clientSidePopup('app.mail.bootstrapComposePopup', [...])` call - not meant to be called
	 * any other way.
	 *
	 * Mirrors what a real mail_compose::compose() postback + its own et2_ready 'mail.compose' case
	 * normally do, but with getComposeToolbarData()'s (cached, opener-served) actions/sel_options/
	 * content standing in for the server-rendered ones - EgwApp.bootstrapClientSideTemplate() does
	 * the actual from-scratch DOM/etemplate2 construction (generic, not mail-specific). Its own
	 * etemplate2.load() call fires et2_ready() normally, so the existing 'mail.compose' case in
	 * this file's own et2_ready() runs exactly as it would for a classic postback - no need to
	 * duplicate that wiring here.
	 *
	 * @param from '' | 'reply' | 'reply_attachments' | 'reply_all' | 'forward' | 'composeasnew' -
	 *  same values MailCompose.bootstrapCompose() already dispatches on
	 * @param sourceId source message row id, or null for a blank new compose
	 * @param accId account/profile id to compose from
	 * @param mode 'forwardinline' or null - only meaningful together with from='forward'
	 * @param smimeType the source message's own Mail\Smime::TYPE_* (empty if none/not applicable) -
	 *  pre-checks the composeToolbar's smime_sign/smime_encrypt actions to match, same as classic
	 *  compose()'s own `$_content['composeToolbar']['smime_sign'/'smime_encrypt']` presets
	 *  (class.mail_compose.inc.php:563-565)
	 * @param pgpEncrypted '1' when the source message was PGP-encrypted (composeMessage()'s own
	 *  MailJmap.peekPgpEncrypted() cache read - see its own docblock for why this can't be a fresh
	 *  check here), '' otherwise - pre-checks the composeToolbar's `pgp` action (PGP encryption via
	 *  Mailvelope) to match, same idea as smimeType above but PGP has no server-known row field to
	 *  read it from directly. Reply/forward auto-matching the source message's encrypted state
	 *  (doc/ai/projects/mail-pgp-signature-verification.md's "Planned follow-up" #4) - default only,
	 *  never enforced: the user can still switch it back off for this one reply/forward. The
	 *  "signed" half of that follow-up isn't wired here: `pgp` is PGP *encryption* only, and there's
	 *  no PGP *sign*-on-send mechanism yet to pre-check against (Mailvelope's own integration is
	 *  encrypt-only today - see "Planned follow-up" #3, "Mailvelope sign-on-send").
	 * @param bootstrap {name, url, etemplate_exec_id} - Api\Etemplate::clientSideBootstrap()'s own
	 *  result, computed server-side by mail/compose.php itself (a cheap file-lookup + Api\Cache
	 *  write, not a session write) and handed down via data-mail-start's own args - used to be a
	 *  separate mail.mail_compose.ajax_getComposeSession() round-trip fetched here client-side, but
	 *  that was only ever a workaround to get an exec_id before compose.php existed to compute one
	 *  upfront (ralf, 2026-09-07: "that's the workaround we used ..., so there's no need for it now")
	 * @param preset {to?, cc?, bcc?, subject?, files?, filemode?, body?, bodyMimeType?, mimeType?,
	 *  attachmentContents?, attachmentUrls?, msg?} - MailApp.composeWithPreset()'s own param,
	 *  round-tripped through compose.php's own $_REQUEST['preset'], appended onto whatever
	 *  getComposeToolbarData()'s content already has, or {} for every other caller.
	 *  - `subject` overwrites (a blank compose never has one already, unlike to/cc/bcc's append).
	 *  - `files` are VFS paths (addressbook vCard-attach, filemanager "mail selected files") -
	 *    {path, name, type} each, turned into a bare `jmapVfsPath` marker attachment entry (same
	 *    shape MailCompose.vfsUpload() itself builds for an already-open popup's own VFS-attach
	 *    picker, minus any actual upload - MailJmap.uploadVfsAttachment()/the shim's own
	 *    zero-byte-moved reference resolve it at send time, see uploadAttachmentsViaJmap()'s own
	 *    docblock).
	 *  - `attachmentContents` are already-known bytes with genuinely nothing server-side left to
	 *    reference (calendar's own meeting-invite .ics, generated fresh per compose, never staged
	 *    anywhere) - {name, type, content} each (content base64-encoded), uploaded as a real JMAP
	 *    blob immediately (MailCompose.applyPresetAttachmentContent()), same jmapBlobId-tagged
	 *    shape carryForwardAttachments() already uses for a reply's own carried-forward
	 *    attachments.
	 *  - `attachmentUrls` are mail's own REST API's attachments (ApiHandler::prepareAttachments()'s
	 *    $compose=true branch, tickets #125601/#125621) - unlike the .ics case, a REST-uploaded
	 *    attachment DOES still have something server-side to reference (its temp file, served back
	 *    via GET /mail/attachments/<token>), so this carries a lightweight {name, type, url, size}
	 *    reference instead of inlining content - MailCompose.applyPresetAttachmentUrls() fetches it
	 *    itself and uploads it as a real JMAP blob the same way, merging via the same
	 *    carryForwardAttachments() call. (A prior version of this fix inlined REST attachments as
	 *    base64 into `attachmentContents` too - reverted, a real-world attachment made the preset,
	 *    which travels a server push and then a browser form-POST back to compose.php, large enough
	 *    to risk silent truncation somewhere along that path.)
	 *  - `body`/`bodyMimeType` - preset body text/its own type ('plain'|'html', default 'html') -
	 *    MailCompose.applyPresetBody() converts plain to html itself if the compose is actually in
	 *    html mode, mirroring classic mergePresetBody(). `mimeType` (no `body` prefix) is a
	 *    DIFFERENT thing - forces the compose's own OVERALL mode (filemanager's own VFS-attach/
	 *    share-link callers force 'html' regardless of the user's own composeOptions preference);
	 *    calendar's own preset leaves this unset, so the user's normal default mode applies, same
	 *    as classic custom_mail()'s own (non-forcing) `mimeType` derivation.
	 *  - `msg` - an info message to show once the popup has loaded (calendar's own meeting-request
	 *    disclaimer, classic compose()'s own Framework::message($msg) equivalent for this path).
	 *  - `replyto`/`priority` overwrite, same as `subject` - ApiHandler.php's REST API documents
	 *    both (doc/REST-CalDAV-CardDAV/Mail.md) but neither reached the compose window at all
	 *    before this fix (found live 2026-10-05 alongside the `identity`/account bug below).
	 *  - `identity` (an ident_id, NOT an acc_id - see this class's own REST API docs) overwrites
	 *    `mailaccount` as `${accId}:${identity}` - without this, a REST caller's specified (or
	 *    defaulted-to-first) identity was computed server-side and put into the preset, but never
	 *    actually consumed client-side at all: the compose window silently opened with whatever
	 *    identity getComposeToolbarData()'s own server-side default happened to be for that
	 *    account, which only ever coincidentally matched for an account with just one identity.
	 *  - `skipPredefinedAddresses` - internal-only, never set by a REST caller's own request body:
	 *    ApiHandler.php always sets this `true` on its own preset, so getComposeToolbarData() skips
	 *    the "predefined compose addresses" account preference (a personal default Cc/Bcc, set via
	 *    mail's account-settings UI) entirely - found live via ticket #125621 (ralf: "my standard cc
	 *    should not be in, when created via REST, as it's a user preference"): that preference used
	 *    to get baked into the content baseline unconditionally, so it ended up APPENDED alongside
	 *    the REST caller's own, explicitly-specified cc regardless.
	 */
	async bootstrapComposePopup(from : string, sourceId : string, accId : string, mode : string, smimeType : string,
		pgpEncrypted : string,
		bootstrap : {name : string, url : string, etemplate_exec_id : string},
		preset? : {
			to? : string[], cc? : string[], bcc? : string[], subject? : string, replyto? : string,
			priority? : number, identity? : string, skipPredefinedAddresses? : boolean,
			files? : { path : string, name : string, type : string }[],
			filemode? : string, body? : string, bodyMimeType? : 'plain' | 'html', mimeType? : string,
			attachmentContents? : { name : string, type : string, content : string }[],
			attachmentUrls? : { name : string, type : string, url : string, size : number }[],
			msg? : string,
		},
		// the attached message/rfc822 sub-part's own id (mail_ui::displayMessage()'s own `part` GET
		// param, threaded through compose.php's own bootstrap args) - see
		// MailJmap.importAttachedMessageToDrafts()'s own docblock (ticket #124821) for why
		part? : string) : Promise<void>
	{
		const {name, url, etemplate_exec_id} = bootstrap;

		// getComposeToolbarData()'s result is a shared, cached object (one per account, reused by
		// every compose popup for that account) - content gets handed to etemplate2.load(), which
		// wraps it in an array manager that widgets then mutate in place via set_value(), so it MUST
		// be cloned here first, or one popup's edits would corrupt every other (and future) popup's
		// starting content for the same account. Same for actions - the smime_sign/smime_encrypt
		// pre-check below mutates it too.
		//
		// mail_compose_prepare hook (doc/ai/projects/mail-compose-jmap-migration.md, Step 10) -
		// classic compose() runs this hook completely unconditionally (never gated on from/id), so
		// mirror that here too rather than trying to guess "is this a plain new compose" - a
		// 3rd-party registrant's own content merges in exactly like classic's own array_merge did,
		// and (same as classic) a reply/forward's OWN to/cc/subject/body still lands afterward via
		// bootstrapCompose()'s own set_value() calls once its JMAP fetch resolves, so a hook whose
		// own $_GET params never coincide with from=reply/forward (eg. achelper's mode/template/
		// info_id) is unaffected either way, exactly as before. Only ever costs a round trip when
		// hasComposePrepareHook() says something is actually registered (cached per profileID
		// alongside every other JMAP bootstrap fact - see MailJmap.ensureToken()).
		const [{actions, sel_options, content}, prepared] = await Promise.all([
			this.getComposeToolbarData(accId, !!preset?.skipPredefinedAddresses),
			this.jmap.hasComposePrepareHook(accId).then(has => has ?
				this.egw.request('mail.EGroupware\\Mail\\Compose.ajax_prepareCompose', []) : null)
		]);
		const actionsCopy : any = {...actions};
		// content/sel_options are the SAME shared, cached objects getComposeToolbarData() reuses
		// per account - this copy MUST happen unconditionally (found live 2026-09-08, ralf: replying
		// to one message showed a PREVIOUS message's own Cc, and even a brand-new blank "Compose"
		// opened with leftover recipients/attachments): the `prepared ? ... : content` form below
		// used to skip cloning entirely whenever no mail_compose_prepare hook is registered - the
		// common case - leaving `contentCopy === content`, the exact same object getComposeToolbarData()
		// caches and reuses for every future popup of this account. MailCompose's own
		// mergeAttachmentEntries()/deleteAttachment()/checkSharingFilemode() (mail/js/compose.ts) all
		// reassign top-level keys straight onto `this.et2.getArrayMgr('content').data` - which
		// et2_arrayMgr holds by reference, not by copy - so any one popup's edits permanently
		// corrupted the shared per-account baseline every later popup (including an unrelated blank
		// compose) starts from. A shallow copy is enough since every existing mutation site reassigns
		// a top-level key rather than pushing into a shared nested array/object in place.
		const contentCopy : any = {...content, ...(prepared?.content || {})};
		const selOptionsCopy : any = {...sel_options, ...(prepared?.sel_options || {})};

		// preset (compose.php's own $_GET['preset'], MailApp.composeMailto()) - a mailto: link's
		// own to/cc/bcc, appended onto whatever's already there (same "append, don't overwrite"
		// convention the predefined-compose-addresses preference merge already uses server-side,
		// class.mail_compose.inc.php's ajax_getComposeToolbarData()) rather than replacing it.
		// Array.isArray() guard (not just truthy/length) - mailto()'s own content.to/cc/bcc is
		// only ever a non-array when it's the empty-string default (falsy either way), but this
		// stays correct even if that assumption ever changes: spreading a plain string via `...`
		// would silently explode it into one array entry per CHARACTER instead of one address.
		for (const field of ['to', 'cc', 'bcc'])
		{
			if (Array.isArray(preset?.[field]) && preset[field].length)
			{
				contentCopy[field] = [...(contentCopy[field] || []), ...preset[field]];
			}
		}
		// preset.subject (calendar's own meeting-invite title) - a blank compose never has one
		// already, so a plain overwrite (not append) is correct here, unlike to/cc/bcc above; the
		// `subject` widget's own array-manager key matches its id directly (unlike mail_htmltext/
		// mail_plaintext's body indirection), so this - like to/cc/bcc - is safe as part of the
		// INITIAL content etemplate2.load() itself processes.
		if (preset?.subject)
		{
			contentCopy.subject = preset.subject;
		}
		// preset.replyto/priority (ApiHandler.php's REST API, doc/REST-CalDAV-CardDAV/Mail.md) -
		// same overwrite semantics as subject above; found live 2026-10-05 that neither ever
		// reached the compose window at all before this fix, alongside the identity/account gap
		// just below. `replyto` is documented as a single RFC822 address string, but its widget
		// (same et2-email type as to/cc/bcc, `multiple="true"`) wants an array.
		if (preset?.replyto)
		{
			contentCopy.replyto = [preset.replyto];
		}
		if (preset?.priority)
		{
			contentCopy.priority = preset.priority;
		}
		// preset.identity (an ident_id - NOT accId, the mail ACCOUNT, already resolved above) -
		// the REST caller's specified (or defaulted-to-first) identity, found live 2026-10-05 to
		// never have been consumed at all: the compose window silently opened with whatever
		// identity getComposeToolbarData()'s own server-side default happened to be for `accId`,
		// which only ever coincidentally matched for an account with just a single identity.
		// `acc_id:ident_id` is this widget's own combined-value convention (Compose.php's
		// ajax_getComposeToolbarData()).
		if (preset?.identity)
		{
			contentCopy.mailaccount = `${accId}:${preset.identity}`;
		}

		// preset.files (addressbook vCard-attach, filemanager "mail selected files") is applied
		// AFTER the template loads, via MailCompose.applyPresetFiles() below - NOT folded into this
		// initial content: found live 2026-09-07 that doing it here leaves the attachments block's
		// own disabled/collapsed widget state stuck (exactly the bug mergeAttachmentEntries()'s own
		// UI-visibility fix exists for on the "reuse an existing popup" path - applyPresetFiles()
		// reuses that same fix instead of reproducing it).
		if (preset?.filemode)
		{
			contentCopy.filemode = preset.filemode;
		}
		// preset.body (filemanager "share link") is applied AFTER the template loads too, via
		// MailCompose.applyPresetBody() below - same reason as preset.files above: a blank
		// compose's initial content.body/mail_htmltext is never read at all, only
		// bootstrapSignature()'s own direct widget set_value() populates it.
		// classic mail_compose.inc.php's own "always open compose in html mode, as attachment
		// links look a lot nicer in html" (filemanager's own VFS-attach/share-link callers force
		// this regardless of the user's own composeOptions preference)
		if (preset?.mimeType)
		{
			contentCopy.mimeType = preset.mimeType;
			contentCopy.is_html = preset.mimeType === 'html' ? true : '';
			contentCopy.is_plain = preset.mimeType === 'html' ? '' : true;
		}

		// Mirror class.mail_compose.inc.php:553-565 - only pre-checks an action that actually
		// EXISTS (getToolbarActions() only adds smime_sign/smime_encrypt at all when the account
		// has S/MIME configured, Mail\Smime::get_acc_smime()) - matches the classic code's own
		// implicit gate without needing to re-check account S/MIME config here too. Values mirror
		// MailCompose's own SMIME_TYPE_SIGN/SMIME_TYPE_ENCRYPT/SMIME_TYPE_SIGN_ENCRYPT constants
		// (mail/js/compose.ts), which themselves mirror Api\Mail\Smime::TYPE_*'s exact string values.
		if (smimeType)
		{
			if (actionsCopy.smime_sign)
			{
				actionsCopy.smime_sign = {...actionsCopy.smime_sign,
					checked: smimeType === 'smime_sign' || smimeType === 'smime_sign_encrypt'};
			}
			if (actionsCopy.smime_encrypt)
			{
				actionsCopy.smime_encrypt = {...actionsCopy.smime_encrypt, checked: smimeType === 'smime_encrypt'};
			}
		}
		// Pre-checking `pgp` here alone (same shape as smime_sign/smime_encrypt above) only gets the
		// button LOOKING toggled on - unlike S/MIME, which reads its state straight off the widget
		// at send time (MailCompose.trySendViaJmap()), PGP/Mailvelope needs a real, initialized
		// `this.mailvelope_editor` to exist, or trySendViaJmap() silently sends unencrypted despite
		// the button showing checked. et2_ready()'s own 'mail.compose' case does call
		// this.mailvelopeAvailable(this.mailvelopeCompose) when the `pgp` widget is already checked
		// at load time, BUT that path skips mailvelopeGetCheckRecipients() - the step that actually
		// imports the recipient's public key into Mailvelope's OWN keyring (fetching it from the
		// addressbook server-side first if needed) - unlike a real click (togglePgpEncrypt()) always
		// does. Confirmed live (2026-09-09, ralf: "just setting the toggle seems not to trigger
		// Mailvelope"): relying on that shortcut alone was not enough. So this pre-checks the button
		// (so it LOOKS right immediately) but triggers the real activation explicitly below, via the
		// exact same code path a real click uses (including its own recipient-key/no-mailvelope
		// error handling) rather than the simpler shortcut.
		if (pgpEncrypted === '1' && actionsCopy.pgp)
		{
			actionsCopy.pgp = {...actionsCopy.pgp, checked: true};
		}

		// Pre-construct MailCompose with the explicit bootstrap params BEFORE anything (in
		// particular et2_ready()'s 'mail.compose' case below, triggered by etemplate2.load() itself)
		// touches the `compose` getter - that getter lazily builds a plain, URL-parsing instance if
		// none exists yet, which is the right thing for a classic postback but wrong here (this
		// popup's own document was never loaded from a real URL at all).
		(<any>window).app._compose = new MailCompose(this, {from, sourceId, mode, part});

		await this.bootstrapClientSideTemplate(name, {
			content: contentCopy,
			sel_options: selOptionsCopy,
			readonlys: prepared?.readonlys ?? {},
			modifications: {composeToolbar: {actions: actionsCopy}},
			currentapp: 'mail',
			etemplate_exec_id
		}, url);

		// preset.files/attachmentContents/attachmentUrls/body - see the comments where each is read
		// above for why these have to run AFTER the template has loaded (MailCompose.
		// applyPresetFiles()/applyPresetAttachmentContent()/applyPresetAttachmentUrls()/
		// applyPresetBody()'s own docblocks) rather than as part of the content
		// bootstrapClientSideTemplate() was just given. Awaiting bootstrapPromise first so this
		// runs after bootstrapSignature() has already inserted the signature, not racing with it.
		// attachmentContents/attachmentUrls (a real upload) before body, so a share-link-style body
		// insertion (none of today's callers combine the two, but nothing stops a future one)
		// wouldn't ever reference an attachment that hasn't finished uploading yet.
		//
		// Also where the pgp reply/forward auto-match above actually gets armed (see the
		// `actionsCopy.pgp` pre-check's own comment for why the pre-check alone isn't enough): a
		// reply/forward's own recipient (unlike a mailto:/preset one, already in `contentCopy`
		// above) is filled in ASYNCHRONOUSLY by MailCompose.bootstrapReply() - the SAME
		// `bootstrapPromise` this block already awaits for its own, unrelated reason - so
		// mailvelopeGetCheckRecipients() (called via togglePgpEncrypt() below) sees the real "To"
		// address, not an empty field. Confirmed live (2026-09-09, ralf: "just setting the toggle
		// seems not to trigger Mailvelope") that triggering this too early, right after the initial
		// template bootstrap rather than after this await, silently checked/imported keys for
		// nobody. `bootstrapPromise` must therefore be awaited HERE UNCONDITIONALLY now, not only
		// when a preset needs it.
		await (<any>window).app._compose.bootstrapPromise;
		// Each preset step below is independently guarded - found live via ticket #125621: this
		// whole block used to run unguarded, so ONE step throwing (attachmentUrls' own fetch()
		// failing, eg. a mixed-content-blocked http:/https: mismatch - see sameOriginUrl()'s own
		// docblock) silently aborted every LATER step too, body/msg included, even though the
		// failed attachment had nothing to do with them - the compose window looked almost
		// entirely empty (only the signature, from the separate bootstrapPromise chain above,
		// actually showed) despite the preset itself having arrived completely intact.
		const applyPresetStep = async(label : string, step : () => void | Promise<void>) =>
		{
			try
			{
				await step();
			}
			catch (e)
			{
				console.error(`bootstrapComposePopup(): applying preset.${label} failed`, e);
				this.egw.message(this.egw.lang('Applying %1 to the new message failed', label), 'error');
			}
		};
		if (preset?.files?.length)
		{
			await applyPresetStep('files', () => (<any>window).app._compose.applyPresetFiles(preset.files));
		}
		// contentCopy.filemode above only preselects the widget - a "send as link/share" the user
		// picked in filemanager has to count as their explicit choice too, or the send would
		// silently attach the files anyway (MailCompose.applyPresetFilemode()'s own docblock)
		if (preset?.filemode)
		{
			await applyPresetStep('filemode', () => (<any>window).app._compose.applyPresetFilemode(preset.filemode));
		}
		if (preset?.attachmentContents?.length)
		{
			await applyPresetStep('attachmentContents', () => (<any>window).app._compose.applyPresetAttachmentContent(preset.attachmentContents));
		}
		if (preset?.attachmentUrls?.length)
		{
			await applyPresetStep('attachmentUrls', () => (<any>window).app._compose.applyPresetAttachmentUrls(preset.attachmentUrls));
		}
		if (preset?.body)
		{
			await applyPresetStep('body', () => (<any>window).app._compose.applyPresetBody(preset.body, preset.bodyMimeType));
		}
		if (pgpEncrypted === '1' && actionsCopy.pgp)
		{
			await applyPresetStep('pgp', () => this.togglePgpEncrypt({checked: true}));
		}
		if (preset?.msg)
		{
			await applyPresetStep('msg', () => this.egw.message(preset.msg, 'info'));
		}
	}

	/**
	 * The {path, name, type}[] MailCompose.applyPresetFiles() wants, from setCompose()'s classic
	 * `content.data.files` shape: parallel arrays `file` (vfs://default/... paths, required) and
	 * optional `name`/`type` (same index). A missing name falls back to the path's basename, a
	 * missing type to application/octet-stream - the type is what the JMAP upload at send time
	 * declares, so callers that know the real mime (filemanager's row cache, a mail attachment's
	 * own part) pass it along.
	 */
	vfsFilesFromComposeContent(files : any) : { path : string, name : string, type : string }[]
	{
		const paths : string[] = Array.isArray(files?.file) ? files.file : [];
		return paths.filter(Boolean).map((path, i) => ({
			path,
			name: files.name?.[i] || path.split('/').pop() || path,
			type: files.type?.[i] || 'application/octet-stream',
		}));
	}

	/**
	 * Set content into a compose window
	 *
	 * @function
	 * @memberOf mail
	 *
	 * @param {window object} compose compose window object
	 * @param {object} content
	 *
	 * @description content Data to set into the window's fields
	 * content.to Addresses to add to the to line
	 * content.cc Addresses to add to the CC line
	 * content.bcc Addresses to add to the BCC line
	 *
	 * @return {boolean} Success
	 */
	setCompose(compose, content)
	{
		// Get window
		if(!compose || compose.closed) return false;

		// Get etemplate of popup
		const compose_et2 = compose.etemplate2.getByApplication('mail');
		if(!compose_et2 || compose_et2.length != 1 || !compose_et2[0].widgetContainer)
		{
			return false;
		}

		// Set each field provided
		let success = true;
		let arrContent = [];
		for(const field in content)
		{
			try
			{
				if (field == 'data')
				{
					// doc/ai/projects/mail-compose-jmap-migration.md, "Merge into an already-open
					// compose popup" - deliberately deferred 2026-08-31 for lack of any way to
					// reach INTO an already-loaded popup's JMAP state; MailCompose gained exactly
					// that (isJmapModeActive + mergeForwardAttachments()) since. Only the
					// forward-as-attachment content shape ({data:{emails:{ids,...}}}, the one
					// action actually reachable while a popup is already open - see composeMessage()'s
					// own 'forward'/'forwardasattach' branch) is handled client-side-only here; a
					// classic-mode target (isJmapModeActive false) falls through to the unchanged
					// appendix_data+submit() postback below, same as it always has.
					const ids = content[field]?.['emails']?.['ids'];
					if (ids && this.compose.isJmapModeActive)
					{
						this.compose.mergeForwardAttachments(String(ids).split(',').filter(Boolean));
						return true;
					}
					// VFS files (filemanager "attach to mail", addressbook vCard-attach, a mail
					// attachment re-attached via ajax_vfsOpen): the other content shape reachable
					// while a popup is already open. Found live 2026-09-10: it fell through to the
					// classic appendix_data+submit() postback below, which the client-side compose
					// (mail/compose.php) has nothing to answer - the popup sat on its "please wait"
					// prompt for ever, no request even left. Same bare jmapVfsPath marker rows the
					// "nothing to reuse" path builds via composeWithPreset({files}), through the same
					// MailCompose.applyPresetFiles().
					const vfsFiles = this.vfsFilesFromComposeContent(content[field]?.['files']);
					const filemode = compose_et2[0].widgetContainer.getWidgetById('filemode');
					if (vfsFiles.length && this.compose.isJmapModeActive)
					{
						const wanted = content[field]['files']['filemode'];
						if (wanted && filemode && filemode.get_value() != wanted)
						{
							const filemode_label = (filemode.select_options || []).filter(_item => _item.value == wanted)[0]?.['label'] || wanted;
							Et2Dialog.show_dialog((_button) =>
								{
									if (_button == Et2Dialog.YES_BUTTON)
									{
										// the confirmed answer IS the explicit share-mode choice the send path
										// requires - a bare filemode.set_value() would not count
										this.compose.applyPresetFilemode(wanted);
										this.compose.applyPresetFiles(vfsFiles);
									}
								},
								this.egw.lang(
									'Be aware by adding all selected files as %1 mode, it will also change all existing attachments in the list to %2 mode as well. Would you like to proceed?',
									filemode_label, filemode_label),
								this.egw.lang('Add files as %1', filemode_label), {}, Et2Dialog.BUTTONS_YES_NO, Et2Dialog.WARNING_MESSAGE);
							return true;
						}
						this.compose.applyPresetFiles(vfsFiles);
						return true;
					}
					const w = compose_et2[0].widgetContainer.getWidgetById('appendix_data');
					w.set_value(JSON.stringify(content[field]));
					if (content[field]['files'] && content[field]['files']['filemode']
							&& filemode && filemode.get_value() != content[field]['files']['filemode'])
					{
						const filemode_label = filemode.select_options.filter(_item =>
						{
							return _item.value == content[field]['files']['filemode']
                            })[0]['label'];
						Et2Dialog.show_dialog((_button) =>
							{
								if (_button == Et2Dialog.YES_BUTTON)
								{
									compose_et2[0].submit();
								}
							},
							this.egw.lang(
								'Be aware by adding all selected files as %1 mode, it will also change all existing attachments in the list to %2 mode as well. Would you like to proceed?',
								filemode_label, filemode_label),
							this.egw.lang('Add files as %1', filemode_label), {}, Et2Dialog.BUTTONS_YES_NO, Et2Dialog.WARNING_MESSAGE);
						return;
					}
					else
					{
						return compose_et2[0].widgetContainer.getInstanceManager().submit();
					}
				}

				// bodyMimeType is metadata for the 'body' field below, not a widget of its own -
				// mailto()'s own content shape (api/js/jsapi/egw_open.ts, ticket #125211) carries it
				// alongside body exactly like MailApp.composeWithPreset()'s preset does
				if (field == 'bodyMimeType') continue;

				// mail_htmltext, not 'body' - MailCompose's actual widget id for the message body
				// (compose.php's own bootstrap args use the same 'body' preset key, but resolve it
				// through applyPresetBody() instead of a generic widget lookup - this reuse path has
				// no equivalent, so needs the real widget id directly). Found live, ticket #125211:
				// a mailto: link's ?body= silently threw here (no widget literally called "body"),
				// caught below, logged, and dropped - same root cause as subject/to already being
				// silently dropped entirely before mailto() forwarded them at all.
				if (field == 'body')
				{
					const bodyWidget = compose_et2[0].widgetContainer.getWidgetById('mail_htmltext');
					const isHtml = content['bodyMimeType'] !== 'plain';
					const addition = isHtml ? content[field] : MailJmap.escapeHtml(content[field]).replace(/\n/g, '<br/>');
					bodyWidget.set_value(addition + (bodyWidget.getValue() || ''));
					continue;
				}

				const widget = compose_et2[0].widgetContainer.getWidgetById(field);

				// Merge array values, replace strings
				let value = widget.getValue() || content[field];
				if(Array.isArray(value) || Array.isArray(content[field]))
				{
					if(Array.isArray(content[field]))
					{
						value = value.concat(content[field]);
					}
					else
					{
						arrContent = content[field].split(',');
						for (let k=0;k < arrContent.length;k++)
						{
							value.push(arrContent[k]);
						}
					}
				}
				widget.set_value(value);
			}
			catch(e)
			{
				egw.debug("error", "Unable to set field %s to '%s' in window '%s'", field, content[field],window.name);
				success = false;
				continue;
			}
		}
		if (content['cc'] || content['bcc'] || content['folder'] || content['replyto'])
		{
			this.compose.fieldExpander();
			this.compose.fieldExpanderInit();
		}
		return success;
	}

	/**
	 * disablePreviewArea - implementation of the disablePreviewArea action
	 *
	 * @param _value
	 */
	disablePreviewArea(_value) {
		const splitter = this.et2.getWidgetById('mailSplitter');
		const previewPane = this.egw.preference('previewPane', 'mail') || 'vertical';
		// return if there's no splitter we maybe in mobile mode
		if (typeof splitter == 'undefined' || splitter == null || previewPane == 'vertical') return;
		const dock = () =>{
			splitter.style.setProperty('--max','100%');
			splitter.dock();
		};
		const undock = () =>
		{
			splitter.style.setProperty('--max','70%');
			splitter.undock();
		};

		if(splitter.isDocked())
		{
			this.previewAreaActive = false;
		}
		this.et2.getWidgetById('mailPreview').set_disabled(_value);
		//Dock the splitter always if we are browsing with mobile
		if (egwIsMobile())
		{
			_value = true;
		}

		if (_value==true)
		{
			if (this.previewAreaActive) dock();
			this.previewAreaActive = false;
		}
		else
		{
			if (!this.previewAreaActive)
			{
				undock();
				//window.setTimeout(function(){splitter.left.trigger('resize.et2_split.mailSplitter');},200);
			}
			this.previewAreaActive = true;
		}
	}

	/**
	 * Set values for mail dispaly From,Sender,To,Cc, and Bcc
	 * Additionally, apply expand on click feature on thier widgets
	 *
	 */
	display()
	{
		// reset for _popupMergedContent's own read-merge-write race guard (see its docblock) -
		// a fresh display() call means a fresh message, never a leftover merge base from
		// whatever this popup last showed
		this._popupMergedContent = null;
		const dataElem : {data : any} = {data:{FROM:"",SENDER:"",TO:"",CC:"",BCC:""}};
		const content = this.et2.getArrayMgr('content').data;

		if (typeof  content != 'undefined')
		{
			dataElem.data = Object.assign(dataElem.data, content);

			const toolbaractions = ((typeof dataElem != 'undefined' && typeof dataElem.data != 'undefined' && typeof dataElem.data.displayToolbaractions != 'undefined')?JSON.parse(dataElem.data.displayToolbaractions):undefined);
			if (toolbaractions)
			{
				this.et2.getWidgetById('displayToolbar').actions = toolbaractions;
			}
			this.wireLabelFlagDropdowns(this.et2.getWidgetById('displayToolbar'));

			// Popup content isn't fetched server-side (see mail_ui::displayMessage()) - fill it
			// the same way the preview panel does, from the row already cached in the window
			// that opened this popup, or a fallback ajax call if that's unavailable.
			const rowId = content.mail_id;
			const details = this.et2.getWidgetById('mailDisplayDetails');
			if (rowId && details)
			{
				this.renderPopupMessage(details, rowId, content.part || undefined);
			}
			// content.part means this popup is showing a message/rfc822 SUB-part (a forward-as-
			// attachment's own carried message) - renderPopupMessage() above always shows the
			// CONTAINING message's own From/To/Subject (it has no concept of a sub-part, see its own
			// docblock), which is wrong for a real forwarded message (found live 2026-09-25, ralf: a
			// forwarded GitHub notification's popup showed HIS OWN From/To instead of GitHub's).
			// Overrides just the header/address fields once the attached message's own envelope is
			// known, on top of whatever renderPopupMessage() already rendered (attachments now come
			// from the sub-part too, see renderMessageInto()'s own partID handling - only the header
			// fields still need this separate override, since renderPopupMessage() has no envelope
			// concept of its own).
			// A local-shim account uses the classic PHP parser (cheap, already correct there - see
			// fetchMessagePartEnvelope()'s own docblock); a real JMAP account gets its envelope from
			// the SAME MailJmap.fetchBodyFromMessagePart() call loadMessageBody() below also makes
			// for the body (RFC 8621 Email/parse, see that method's own docblock) - a second, cheap
			// JMAP-only round trip (no PHP, no blob re-download), not the classic path, which would
			// pay the exact slow raw-IMAP-EMAILID-search cost this whole JMAP-native popup exists to
			// avoid for a Stalwart row.
			if (rowId && details && content.part)
			{
				this.jmap.isLocalAccount(this.jmap.messageReference(rowId).profileID).then((isLocal) =>
				{
					return isLocal ?
						this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_fetchMessagePartEnvelope', [rowId, content.part]) :
						this.jmap.fetchBodyFromMessagePart(rowId, content.part).then((result : any) => result?.envelope ?? null);
				}).then((envelope : any) =>
				{
					if (!envelope) return;
					// read-merge-write this._popupMergedContent, not a fresh snapshot - see its own
					// docblock for why (races against renderMessageInto()'s own partID-scoped
					// attachmentsBlock update for this same widget)
					const current = this._popupMergedContent ?? egw.dataGetUIDdata(rowId)?.data ?? {};
					this._popupMergedContent = {
						...current,
						subject: envelope.subject,
						date: envelope.date,
						// fromaddress/toaddress (not just the "additional..." widgets) also drive the
						// avatar's contactId and the "To" row's disabled="!@toaddress" expression
						// (mail/templates/default/display.xet) - keep both in sync.
						fromaddress: envelope.from,
						toaddress: envelope.to,
						additionalfromaddress: envelope.from,
						additionaltoaddress: envelope.to,
						ccaddress: envelope.cc,
						bccaddress: envelope.bcc,
					};
					details.set_value({content: this._popupMergedContent});
					// this replaces whatever subject renderPopupMessage() already set the title from
					// (the CONTAINING message's own) with the forwarded sub-part's real one
					this._set_Window_title();
				}).catch((e) => console.error('MailApp.display(): fetchMessagePartEnvelope failed', e));
			}

			// Body: same JMAP-native fast path the main preview pane already has
			// (loadMessageBody(), falling back to the classic server-rendered iframe src for
			// special-case messages or any fetch failure) - this standalone popup never had it at
			// all before (2026-08-31 follow-up), relying purely on the .xet template's own
			// server-rendered mailDisplayBodySrc iframe src, which needs a real IMAP UID and can
			// hang/return empty against Stalwart for some messages (found live via a bounce/NDM's
			// own nested original message, content.part - a message/rfc822 SUB-part with no real
			// row-id of its own to fetch normally).
			const bodyIframe = this.et2.getWidgetById('mailDisplayBodySrc');
			if (rowId && bodyIframe)
			{
				this.loadMessageBody(bodyIframe, rowId, (doc) =>
				{
					this.resolveExternalImages(doc);
				}, undefined, content.part || undefined, undefined, undefined,
				(attachments) => this.resolveSmimeAttachmentsBlock(details, rowId, attachments));
			}
		}
	}

	/**
	 * Populate the "view" popup's header/address/attachments
	 *
	 * Sources data from the row already cached in the window that opened this popup (the
	 * established window.opener.<egw|etemplate2|app> pattern already used elsewhere in this
	 * codebase for popups, e.g. this.et2.getById() lookups via window.opener further down this
	 * file) - no extra IMAP round-trip, same data the list/preview panel already fetched.
	 * Falls back to one ajax call (ajax_fetchMessageDetails) when that's unavailable: a
	 * bookmarked/direct link, or the opener window was closed.
	 *
	 * @param template the mailDisplayDetails grid widget
	 * @param rowId
	 * @param partID mail_ui::displayMessage()'s own `part` GET param (content.part), threaded
	 *  through to renderMessageInto() - see its own docblock for why a sub-part view needs its
	 *  OWN, separately-fetched attachmentsBlock
	 */
	renderPopupMessage(template, rowId : string, partID? : string)
	{
		let openerData : any;
		try
		{
			openerData = window.opener && !window.opener.closed && window.opener.egw ?
				window.opener.egw.dataGetUIDdata(rowId)?.data : undefined;
		}
		catch (e)
		{
			// window.opener can be from a different origin in some conditions - fall through to ajax
		}

		if (openerData && Object.keys(openerData).length)
		{
			const data = this.renderMessageInto(template, rowId, openerData, partID);
			this.registerForDrag(rowId, data.attachmentsBlock);
			// et2_ready()'s own super.et2_ready() call already set the window title (base
			// egw_app.ts's et2_ready()), but that runs BEFORE display()/renderPopupMessage() ever
			// gets to fill the subject widget - see getWindowTitle()'s own
			// '#mail-display_mailDisplayDetails_subject' lookup, empty at that point - so the popup
			// was left with a blank/stale title regardless of how fast this branch resolves. Same
			// gap already fixed for compose (compose.ts's own bootstrapReply()/etc., see its final
			// _set_Window_title() call) but never ported to display/print.
			this._set_Window_title();
		}
		else
		{
			// Not this.egw.jsonq() (queues under menuaction=api.queue): the server side
			// generates a Link::set_data() download token for each attachment, which needs to
			// persist in the session - api.queue's handler closes/commits the session up front
			// (to avoid blocking other concurrent queued requests), silently discarding that
			// write. egw.request() sends a normal, immediate, non-queued request instead.
			const request = this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_fetchMessageDetails', [rowId]);
			// This popup can be closed by the user before this request ever resolves (found live,
			// ralf: closing a JMAP-native/Stalwart popup right after opening it - its round trip is
			// slow enough to still be in flight) - left running, the browser just kills the
			// connection out from under it once the window is actually gone, which surfaces as a
			// raw "TypeError: Failed to fetch" (egw_json.ts's own onError only recognizes a REAL
			// AbortError, from calling this request's own .abort(), as "ignore this, don't show the
			// toast" - an unrelated connection teardown doesn't match that check at all). Aborting
			// explicitly here instead turns it into that same recognized, silently-ignored
			// AbortError - the response was never going to be used by a now-closed popup anyway.
			const abortOnPagehide = () => request.abort?.();
			window.addEventListener('pagehide', abortOnPagehide, {once: true});
			request.then((_data) =>
			{
				if (_data)
				{
					// cache under rowId - the key every sibling lookup in this popup actually uses
					// (resolveSmimeAttachmentsBlock()/shouldRevealLateAttachments() via
					// egw.dataGetUIDdata(rowId), this method's own openerData branch above, ...).
					// _data.uid is just the bare IMAP UID (Mail::splitRowID()'s own 'msgUID', see
					// AttachmentHandler::fetchMessageDetails()) - caching under THAT instead (found
					// live 2026-12-04, ticket #129301: a standalone .eml opened from a Tracker
					// ticket's attachment, so window.opener has no cache and this branch runs) left
					// every rowId-keyed lookup silently missing, falling back to an empty object -
					// see resolveSmimeAttachmentsBlock()'s own docblock for what that then wiped.
					egw.dataStoreUID(rowId, _data);
					const data = this.renderMessageInto(template, rowId, _data, partID);
					this.registerForDrag(rowId, data.attachmentsBlock);
					// see the sync (openerData) branch's own comment above - same gap, this one just
					// resolves later
					this._set_Window_title();
				}
			}).catch((e) =>
			{
				// Previously unhandled - a rejection here (eg. a session/network hiccup) left
				// the popup's headers silently blank with no error shown at all.
				console.error('renderPopupMessage(): ajax_fetchMessageDetails failed', e);
			}).finally(() =>
			{
				window.removeEventListener('pagehide', abortOnPagehide);
			});
		}
	}

	/**
	 * Handle actions from attachments block
	 * @param _e
	 * @param _widget
	 */
	attachmentsBlockActions(_e, _widget)
	{
		const id = _widget.id.replace('[actions]','');
		const action = _widget.value;
		_widget.label = this.egw.lang(_widget.select_options.find(_item =>
		{
			return _item.value == _widget.value
		})?.label || "");
		this.saveAttachmentHandler(_widget,action, id);
	}

	/**
	 * Resolve a JMAP-native row's attachmentsBlock: fetch the raw JMAP attachment metadata
	 * client-side first (MailJmap.fetchAttachmentsMetadata()), and when it contains a TNEF/
	 * winmail.dat entry, splice that entry's own server-decoded sub-attachments into the
	 * displayed list IN PLACE OF the one raw entry - preserving any OTHER, non-TNEF attachments
	 * in the same message untouched (doc/ai/projects/mail-compose-jmap-migration.md's
	 * attachment-listing follow-up, 2026-09-02: a TNEF meeting invite mixed in among ordinary
	 * attachments used to be shown as an inert winmail.dat instead of its unpacked .ics - the
	 * classic Api\Mail::getMessageAttachments() path already handled this; the JMAP-native path,
	 * added later, never gained the same TNEF-awareness since attachment listing there only ever
	 * dealt with "the whole message is TNEF", never "one attachment among several is").
	 *
	 * Falls back to the classic single ajax_fetchAttachments() round trip (no client-fetched
	 * metadata) whenever the client-side JMAP metadata fetch itself fails (non-JMAP-native
	 * account, or any other error) - same "PHP re-derives everything itself" fallback
	 * ajax_fetchAttachments()/resolveAttachmentsJmap() always had.
	 *
	 * @return {attachmentsBlock: any[]} - same response shape ajax_fetchAttachments() itself returns
	 */
	private async resolveJmapAttachmentsBlock(rowId : string) : Promise<{attachmentsBlock : any[]}>
	{
		const metadata = await this.jmap.fetchAttachmentsMetadata(rowId);
		if (metadata === null)
		{
			return this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_fetchAttachments', [rowId]);
		}
		const tnefIndex = metadata.findIndex(isTnefEntry);
		if (tnefIndex === -1)
		{
			return this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_fetchAttachments', [rowId, metadata]);
		}
		const tnefEntry = metadata[tnefIndex];
		const siblings = metadata.filter((_, i) => i !== tnefIndex);
		const [siblingsResult, tnefResult] = await Promise.all([
			siblings.length ? this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_fetchAttachments', [rowId, siblings])
				: Promise.resolve({attachmentsBlock: []}),
			this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_resolveWinmail', [rowId, tnefEntry.partId, tnefEntry.blobId]),
		]);
		if (!Array.isArray(tnefResult) || !tnefResult.length)
		{
			// decoding failed (or it turned out not to be real TNEF after all) - fall back to the
			// classic full-list resolution rather than silently dropping the winmail.dat entry
			return this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_fetchAttachments', [rowId]);
		}
		// siblings omits the TNEF entry, so splitting its (equally TNEF-less) result array at the
		// TNEF entry's own original position gives exactly the "everything before"/"everything
		// after" halves to splice the decoded sub-attachments in between
		const resolved = siblingsResult?.attachmentsBlock || [];
		// the RTF copy of the mail body Outlook puts into the winmail.dat is no attachment (ticket #126161)
		const merged = spliceUnpacked([...resolved.slice(0, tnefIndex), null, ...resolved.slice(tnefIndex)], tnefIndex, dropRtfBody(tnefResult));
		return {attachmentsBlock: merged};
	}

	/**
	 * Resolve a row's data (from cache, or a caller-supplied object) and fill the given
	 * template with it: address concat, on-demand attachmentsBlock resolution (winmail.dat or
	 * JMAP rows missing a resolved block - see mail/js/jmap.ts), then template.set_value().
	 *
	 * Shared by preview() (below, sourcing data from this window's own row cache) and the
	 * "view" popup (openMessage()'s target page, sourcing data from window.opener's cache or a
	 * server fallback) - both render the same message the same way, from the same data shape.
	 *
	 * @param template et2 widget with set_value({content, sel_options}), e.g. the mailPreview grid
	 * @param rowId
	 * @param data optional pre-resolved row data (e.g. from window.opener's cache); defaults to
	 *  this window's own egw.dataGetUIDdata(rowId).data
	 * @param partID mail_ui::displayMessage()'s own `part` GET param - set only for the "view"
	 *  popup showing a message/rfc822 SUB-part (a forward-as-attachment's own carried message),
	 *  never for the ordinary preview pane. `data` (from the row cache) is the CONTAINING
	 *  message's own - its attachmentsBlock is already resolved (typically just the carried
	 *  message itself), so the on-demand fetches below never fire, and the popup showed the
	 *  containing message's own attachment (the very .eml being viewed) instead of the carried
	 *  message's real attachments - clicking it just reopened the same view again (found live,
	 *  ticket #125561's own follow-up: "I can open the forwarded eml, but it does not show the
	 *  original attachment, but the eml again"). Fetched fresh, scoped to partID, every time -
	 *  never written back to egw.dataStoreUID()/mutated onto the shared `data` object, since that
	 *  cache entry is keyed by the CONTAINING message's own uid and is shared with the message
	 *  list/preview pane for THAT message - overwriting it with the sub-part's own attachments
	 *  would corrupt every other view of the containing message too.
	 * @return the row data object (attachmentsBlock may still be updating asynchronously)
	 */
	renderMessageInto(template, rowId : string, data? : any, partID? : string) : any
	{
		const sel_options = {};
		const attachmentsBlock = this.et2.getWidgetById('attachmentsBlock');
		data = data ?? egw.dataGetUIDdata(rowId).data ?? {};
		data.emailTag = egw.preference('emailTag', 'mail') ?? 'onlyname';
		data.mail_darkmode = this.mailDarkmodePref();

		if (partID)
		{
			if (attachmentsBlock) attachmentsBlock.getDOMNode().classList.add('loading');
			// Not this.egw.jsonq() - same Link::set_data() session-persistence reason as the
			// other on-demand attachment fetches in this method.
			// fetchAttachmentsMetadataForPart() resolves the nested message's own attachments via
			// RFC 8621 Email/parse client-side (null for a local-shim account, or on any failure) -
			// passed through as ajax_fetchAttachments()'s own $_attachments param so it can skip its
			// slow classic-path fallback (a real IMAP sub-part structure fetch, found live to time
			// out entirely for a large nested message - see that method's own docblock).
			this.jmap.fetchAttachmentsMetadataForPart(rowId, partID).then((jmapAttachments) =>
				this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_fetchAttachments', [rowId, jmapAttachments, partID])
			).then(async(_data) =>
			{
				if (!_data || !Array.isArray(_data.attachmentsBlock))
				{
					if (attachmentsBlock) attachmentsBlock.getDOMNode().classList.remove('loading');
					return;
				}
				// a nested message/rfc822 sub-part can carry its own winmail.dat just as well as a
				// top-level message does - found live 2026-12-03, ralf, the same nordenham.de
				// forward: resolveTnefIfPresent()'s own docblock for why this is purely a client-
				// side wiring gap, not a backend limitation (resolveWinmailJmap() is already
				// blobId-based and nesting-depth-independent). Keeps the loading indicator on
				// through both steps - see its own docblock on why this can be a second round trip.
				const resolvedBlock = await this.resolveTnefIfPresent(rowId, _data.attachmentsBlock) ?? _data.attachmentsBlock;
				await this.resolveAttachmentViewUrls(rowId, resolvedBlock);
				if (attachmentsBlock) attachmentsBlock.getDOMNode().classList.remove('loading');
				// read-merge-write this._popupMergedContent, not a fresh clone of `data` - see its
				// own docblock for why (races against display()'s own envelope override for this
				// same widget). Read as LATE as possible - right before the write, with no further
				// await in between - found live 2026-12-03, ralf: reading `current` BEFORE the TNEF-
				// unpack/view-url awaits above let display()'s own envelope-override finish and write
				// its OWN merge in that gap, which this write then clobbered right back out (lost the
				// envelope, not just a cosmetic flash) by building its replacement from the stale
				// pre-await snapshot; still never egw.dataStoreUID()'d, for the reason stated above
				const current = this._popupMergedContent ?? data;
				const partData = {...current, attachmentsBlock: resolvedBlock};
				const partSelOptions = {};
				this.setupViewAttachmentActions(partData, partSelOptions);
				this._popupMergedContent = partData;
				if (!egwIsMobile() && template) template.set_value({content: partData, sel_options: partSelOptions});
			});
		}
		// Try to resolve winmail.dat attachment: found by its type or name in ANY position, not by the "winmailFlag"
		// (the JMAP code leaves it empty for the raw winmail.dat) and not only as first attachment - the display
		// popup (and an .eml opened from a ticket) showed just "winmail.dat" (ticket #126161), as unlike the preview
		// its attachmentsBlock is already filled, so it never took the on-demand route below, which handles TNEF
		else if (data && findTnefEntry(data.attachmentsBlock) >= 0)
		{
			if (attachmentsBlock) attachmentsBlock.getDOMNode().classList.add('loading');
			this.resolveTnefIfPresent(rowId, data.attachmentsBlock).then(async(unpacked) =>
			{
				if (attachmentsBlock) attachmentsBlock.getDOMNode().classList.remove('loading');
				if (unpacked)
				{
					data.attachmentsBlock = unpacked;
					// download/view actions and the pdf.js viewer URLs, as for every other attachment
					this.setupViewAttachmentActions(data, sel_options);
					await this.resolveAttachmentViewUrls(rowId, data.attachmentsBlock);
					// Update client cache to avoid resolving winmail.dat attachment again
					egw.dataStoreUID(data.uid, this.intoOwnerRealm(data));
					if (!egwIsMobile() && template) template.set_value({content: data, sel_options: sel_options});
				}
			});
		}
		// Rows fetched via client-side JMAP (see mail/js/jmap.ts) don't carry a resolved
		// attachmentsBlock (building it needs a server-side mime_data/download token via
		// Link::set_data(), not just JMAP metadata) - fetch it on demand, same as the
		// winmail.dat resolution above, whenever the row indicates it has attachment(s).
		else if (data && Array.isArray(data.attachmentsBlock) && data.attachmentsBlock.length === 0
			&& data.attachments && data.attachments !== '&nbsp;')
		{
			if (attachmentsBlock) attachmentsBlock.getDOMNode().classList.add('loading');
			// Not this.egw.jsonq() - same reason as above.
			this.resolveJmapAttachmentsBlock(rowId).then(async(_data) =>
			{
				if (attachmentsBlock) attachmentsBlock.getDOMNode().classList.remove('loading');
				if (_data && Array.isArray(_data.attachmentsBlock) && _data.attachmentsBlock.length)
				{
					data.attachmentsBlock = _data.attachmentsBlock;
					this.setupViewAttachmentActions(data, sel_options);
					await this.resolveAttachmentViewUrls(rowId, data.attachmentsBlock);
					// Update client cache to avoid re-fetching the attachment block again
					egw.dataStoreUID(data.uid, this.intoOwnerRealm(data));
					if (!egwIsMobile() && template) template.set_value({content:data, sel_options:sel_options});
					// body may have already finished loading (empty) before this resolved -
					// retry the auto-index now that attachmentsBlock is known
					this.retryAttachmentIndexForRow(rowId, data.attachmentsBlock);
				}
			});
		}
		// A real JMAP server (eg. Stalwart) parses From/To/Cc/Bcc itself - if its own address
		// parser isn't RFC 2047-aware, MailJmap.email2row() flags the affected field(s) here
		// (an entry with no usable email address). Re-fetch+re-parse just that one broken field,
		// on demand, the same "only when it actually looks wrong" way attachmentsBlock is above -
		// never for every message. The local IMAP shim never sets this (it already re-parses raw
		// headers unconditionally), so this only ever fires for a real server's own mistake.
		if (Array.isArray(data.suspectAddressFields) && data.suspectAddressFields.length)
		{
			const fields = data.suspectAddressFields;
			data.suspectAddressFields = [];
			fields.forEach((field : 'from' | 'to' | 'cc' | 'bcc') =>
			{
				this.jmap.repairAddressField(rowId, field).then((list) =>
				{
					if (!list)
					{
						return;
					}
					const formatted = list.map(formatJmapAddress);
					if (field === 'from' || field === 'to')
					{
						data[field + 'address'] = formatted[0] || '';
						data['additional' + field + 'address'] = formatted.slice(1);
					}
					else
					{
						data[field + 'address'] = formatted;
					}
					egw.dataStoreUID(data.uid, this.intoOwnerRealm(data));
					if (!egwIsMobile() && template) template.set_value({content: data, sel_options: sel_options});
				});
			});
		}

		if (data.toaddress||data.fromaddress)
		{
			data.additionaltoaddress = (data.additionaltoaddress??[]).concat(data.toaddress);
			data.additionaltoaddress = 	data.additionaltoaddress.filter((i, item) => {
				return data.additionaltoaddress.indexOf(i) == item
			});
			data.additionalfromaddress = (data.additionalfromaddress??[]).concat(data.fromaddress);
			data.additionalfromaddress = data.additionalfromaddress.filter((i, item) => {
				return data.additionalfromaddress.indexOf(i) == item
			});
		}

		// partID: skip resolving/rendering the CONTAINING message's own attachmentsBlock entirely -
		// the async fetch above already renders the sub-part's own once it resolves; doing this too
		// would just flash the wrong (containing message's) attachments first.
		if (!partID && data.attachmentsBlock)
		{
			this.setupViewAttachmentActions(data, sel_options);
			this.resolveAttachmentViewUrls(rowId, data.attachmentsBlock).then((changed) =>
			{
				if (changed)
				{
					egw.dataStoreUID(data.uid, this.intoOwnerRealm(data));
					if (!egwIsMobile() && template) template.set_value({content: data, sel_options: sel_options});
				}
			});
		}

		// seed this._popupMergedContent - see its own docblock. Nothing has resolved yet at this
		// point (this whole method is still running synchronously), so this is always the first of
		// any racing updates to run - including the no-partID case (ticket #129301:
		// resolveSmimeAttachmentsBlock()'s own late-attachment-reveal races this same write, not
		// just the partID branch's attachment resolution above).
		this._popupMergedContent = partID ? {...data, attachmentsBlock: []} : data;
		if (!egwIsMobile() && template) template.set_value({content: this._popupMergedContent, sel_options:sel_options});
		this.printHeaderData = {rowId, data};

		return data;
	}

	/**
	 * Unpack a winmail.dat (TNEF) entry found anywhere in the given attachmentsBlock, if there is
	 * one - shared by renderMessageInto()'s own top-level-message TNEF branch and its partID
	 * (message/rfc822 sub-part) branch, so a NESTED message's own winmail.dat gets unpacked too
	 * (found live 2026-12-03, ralf: a nordenham.de forward-as-attachment's carried message had its
	 * own winmail.dat, shown raw/unpacked - the two branches used to be mutually exclusive via
	 * if/else if, so the partID branch never even looked for one). AttachmentJmap::
	 * resolveWinmailJmap() (PHP) is already purely blobId-based when given one (see its own
	 * docblock) - nesting-depth-independent - so this was a client-side wiring gap only, no
	 * backend change needed.
	 *
	 * @return the SAME attachmentsBlock reference when there's no winmail.dat entry to unpack (no
	 *  async work done); a NEW array with it replaced/merged with its unpacked files on success;
	 *  null if resolution failed or returned nothing - caller keeps showing the original raw entry
	 */
	private async resolveTnefIfPresent(rowId : string, attachmentsBlock : any[]) : Promise<any[] | null>
	{
		const tnefIndex = findTnefEntry(attachmentsBlock);
		if (tnefIndex < 0)
		{
			return attachmentsBlock;
		}
		const tnefEntry = attachmentsBlock[tnefIndex];
		try
		{
			// Not this.egw.jsonq() - see the ajax_fetchMessageDetails call above for why: this
			// also generates a Link::set_data() token that needs to survive in the session.
			// partID and blobId (JMAP-native rows) make the server skip searching for the TNEF itself
			const _data = await this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_resolveWinmail',
				[rowId, tnefEntry.partID ?? tnefEntry.partId ?? null, tnefEntry.blobId ?? null]);
			if (Array.isArray(_data) && _data.length)
			{
				// with a blobId (JMAP-native row) the server returns ONLY the files unpacked from the winmail.dat, which
				// replace it between the other attachments, the classic fallback returns ALL attachments, winmail.dat resolved
				// The RTF copy of the mail body is no attachment
				return tnefEntry.blobId ?
					spliceUnpacked(attachmentsBlock, tnefIndex, dropRtfBody(_data)) :
					renumber(dropRtfBody(_data));
			}
			console.log('Can not resolve the winmail.dat!');
			return null;
		}
		catch (e)
		{
			console.log('Can not resolve the winmail.dat!', e);
			return null;
		}
	}

	/**
	 * Retry the auto-index (renderAttachmentIndex(), mail/js/attachmentIndex.ts) once an
	 * on-demand attachmentsBlock fetch resolves - renderMessageInto()'s own on-demand JMAP
	 * attachmentsBlock resolution (resolveJmapAttachmentsBlock()) is async, so the message body
	 * may have already finished loading (and found itself empty, before any attachments were
	 * known) by the time this lands. Only renders into the iframe still actually showing THIS
	 * row - loadMessageBody() marks the iframe's own dataset.rowId, so a user who has since
	 * selected a DIFFERENT row while this fetch was in flight never gets a stale row's
	 * attachments rendered into the CURRENT iframe.
	 *
	 * Extracted into its own method (2026-09-09) purely for unit testability -
	 * renderMessageInto() itself has too many unrelated preconditions (winmail.dat resolution,
	 * attachmentsBlock widget, template.set_value()) to drive in a focused test.
	 */
	private retryAttachmentIndexForRow(rowId : string, attachmentsBlock : any[]) : void
	{
		const iframeDoc = this.et2?.getWidgetById('messageIFRAME')?.iframe?.contentDocument;
		if (iframeDoc?.documentElement?.dataset.rowId === rowId)
		{
			renderAttachmentIndex(iframeDoc, attachmentsBlock, this.egw);
		}
	}

	/**
	 * For attachment rows resolvable via client-side JMAP (blobId present, JMAP-native backend),
	 * fetch the bytes directly from Stalwart/the shim and replace the row's mime_url with a local
	 * `blob:` object URL - the same client.downloadBlob() primitive downloadOneAsFile's
	 * client-side path already uses (saveAttachmentHandler() below), now also covering the
	 * "click to view" path (Et2DescriptionExpose's `href`), skipping the classic
	 * mail_ui::getAttachment() server round-trip entirely. message/rfc822 (a whole sub-message
	 * view, not a blob render) and the vCard/iCalendar branches (server-side import with real side
	 * effects - creates a contact/event) keep using the classic server URL.
	 *
	 * Only worth it for a type the browser actually renders inline on plain navigation - the exact
	 * same enumerated "viewable" bucket AttachmentJmap::createAttachmentBlock()'s own switch
	 * already groups together server-side (IMAGE/JPEG|PNG|GIF|BMP, TEXT/PLAIN|HTML|DIRECTORY), as
	 * opposed to its generic `default:` download-only case - deliberately an enumerated whitelist,
	 * not a `text/*`/`image/*` wildcard guess: a first attempt at this fix used
	 * `!type.startsWith('application/')` as the cutoff, which wrongly still let eg. `text/csv`
	 * through - many browsers treat CSV as a download-triggering type, not an inline view, same
	 * failure mode as Excel (found live 2026-09-22, tracker #124932 follow-up, a second attachment
	 * in the SAME account still got a blob-UUID filename after the first fix). Anything not in this
	 * exact list has no legitimate "view" to begin with - Et2Description._handleClick() falls
	 * through to a plain egw.open_link(href) navigation for those, and navigating a bare blob: URL
	 * directly (no <a download> involved) lets the browser fall back to the blob's own opaque UUID
	 * as the save filename, regardless of the underlying File's real .name - same bug class as
	 * tracker #124541. Leaving everything else on the classic mail_ui::getAttachment() URL keeps it
	 * correct - Api\Header\Content::safe() (MessageDisplayHandler.php) sets a real
	 * Content-Disposition header with the actual filename via a normal HTTP response, sidestepping
	 * the whole blob:-URL-filename problem entirely instead of trying to work around it client-side.
	 *
	 * PDF is deliberately NOT in this list (ticket #125641) - it keeps whatever mime_url
	 * AttachmentJmap::createAttachmentBlock() already built server-side for it (same
	 * mail.EGroupware\Mail\Ui.getAttachment URL, blobId included, inline Content-Disposition) rather
	 * than being overridden with a client-side blob: URL here: the browser's own native PDF viewer
	 * navigated straight to that real URL gets a real filename, fillable forms and working print,
	 * none of which a blob: URL (rendered via pdf.js to a page of flat <img>s, as this app used to
	 * do here) could ever provide - forms especially can't be rendered as an image at any
	 * resolution. Applies equally to a PDF unpacked from a winmail.dat (ticket #126161) - it has no
	 * JMAP blobId, but createAttachmentBlock() already gives it the same kind of real, correct
	 * mime_url (via the classic uid/part/is_winmail addressing instead), so it needs no special
	 * casing here either any more. It lives in resolveAttachmentViewUrls()'s own `excluded` array
	 * instead (ticket #126541) - "not eligible for blob-fetch" (this set) and "has no view of its
	 * own, safe to force-download" (that array's OTHER use, the suppression check right below it)
	 * turned out to be two different questions once that suppression check was added a day after
	 * this comment was written, and PDF answers them differently.
	 *
	 * @return true if any row's mime_url was replaced (caller should re-render)
	 */
	private static readonly VIEWABLE_TYPES = new Set([
		'text/plain', 'text/html', 'text/directory',
		'image/jpeg', 'image/png', 'image/gif', 'image/bmp',
	]);

	/**
	 * Video types the gallery plays in a <video> element - keep in sync with ExposeMixin.ts's MIME_REGEX
	 */
	private static readonly PLAYABLE_VIDEO = /^video\/(mp4|ogg|webm)$/;

	private async resolveAttachmentViewUrls(rowId : string, attachmentsBlock : any[]) : Promise<boolean>
	{
		const excluded = [
			'message/rfc822', 'text/vcard', 'text/x-vcard', 'text/calendar', 'text/x-vcalendar',
			// PDF deliberately lives here, NOT in VIEWABLE_TYPES above - same reasoning as that
			// set's own docblock (ticket #125641): it already has a correct, real, directly-
			// viewable mime_url built server-side (AttachmentJmap::createAttachmentBlock() /
			// the classic equivalent), so it must be exempted from BOTH checks below, not just
			// the eligible-for-blob-fetch one - VIEWABLE_TYPES alone only covers the latter.
			// Found live 2026-10-15 (ticket #126541, bb@egroupware.org - Chrome/Brave/Edge, not
			// Firefox): PDF attachments were being force-downloaded instead of opened for
			// viewing - the suppression check just below this array was added a day AFTER
			// #125641's own "PDF deliberately not in VIEWABLE_TYPES" decision, and (correctly,
			// from its own narrower perspective) reused that same set to mean "has no real view
			// url of its own, might as well have been cleared" - which was true for every type
			// it was written against, but not for PDF's own, different reason for being absent.
			'application/pdf',
		];
		// ticket #126271 follow-up (2026-10-14, confirmed live by bb@/ik@egroupware.org - Edge
		// specifically, not Chrome/Firefox): clicking a non-viewable attachment's own filename link
		// falls through to Et2Description's own egw.open_link(href, '_browser', ...) ->
		// window.open(url, '_blank') against this classic download URL - Edge alone leaves a
		// permanently blank EXTRA tab behind, alongside the download's own tab (which closes itself
		// normally everywhere, Edge included). Clearing mime_url here means window.open() is never
		// called at all for these rows any more - sidesteps the whole browser-specific quirk instead
		// of chasing it. attachmentFilenameClick() (bound in the .xet) restores "click the filename
		// to download" via the same fetch()+<a download> mechanism the toolbar's own "Download"
		// action already uses safely (saveAttachmentHandler()'s 'downloadOneAsFile' case).
		//
		// Scoped to rows with NO mime_data handler already registered (eg. Collabora/invoices) -
		// those keep their existing, presumably-intended open_link()/mimeData behavior untouched;
		// message/rfc822, vCard/iCalendar and PDF keep their own dedicated/real mime_url too (a
		// real "view", not a download - PDF's own reason is above, in `excluded`'s own comment).
		let suppressedAny = false;
		attachmentsBlock.forEach((item) =>
		{
			const type = (item.type || '').toLowerCase();
			// audio/* is deliberately exempted here, same reasoning as PDF's own `excluded` entry
			// above: AttachmentJmap::createAttachmentBlock() already built a real, correct,
			// directly-fetchable mime_url for it (audio/* is never JMAP blob-fetch-eligible either -
			// it isn't in VIEWABLE_TYPES, which only ever covers the gallery's image-viewer types -
			// so it needs no blob: URL, unlike those). Clearing it here, as for any other "not a
			// real view" type, left Et2DescriptionExpose's audio-preview popup
			// (ExposeMixin.ts::_audio_player()) with an empty <audio src>, which can never determine
			// a duration - ticket #124711, reported live as a WAV voicemail attachment stuck at
			// "0:00 / 0:00" and refusing to play, regardless of whether the file itself was valid.
			//
			// The video types the gallery can play (ExposeMixin.ts's own MIME_REGEX) are exempted
			// for the very same reason: clearing their mime_url left the gallery's <video> without
			// any source ("NotSupportedError: Failed to load because no supported source was found").
			// The real server url also is what allows to seek in the video,
			// as the browser fetches the part it needs with a Range request.
			if (item.mime_url && !item.mime_data && !excluded.includes(type) && !type.startsWith('audio/') &&
				!MailApp.PLAYABLE_VIDEO.test(type) && !MailApp.VIEWABLE_TYPES.has(type))
			{
				item.mime_url = '';
				suppressedAny = true;
			}
		});

		let profileID : string;
		try
		{
			profileID = this.jmap.messageReference(rowId).profileID;
		}
		catch (e)
		{
			return suppressedAny;
		}
		const eligible = attachmentsBlock.filter((item) =>
		{
			const type = (item.type || '').toLowerCase();
			return item.blobId && !excluded.includes(type) && MailApp.VIEWABLE_TYPES.has(type);
		});
		if (!eligible.length)
		{
			return suppressedAny;
		}
		this.jmap.revokeAttachmentViewUrls(rowId);
		const results = await Promise.all(eligible.map((item) =>
			this.jmap.getAttachmentViewUrl(rowId, profileID, item.blobId, item.filename, item.type)
				.then((url) => { item.mime_url = url; return true; })
				.catch((e) =>
				{
					console.error('resolveAttachmentViewUrls(): failed for', item.filename, e);
					return false;
				})
		));
		return suppressedAny || results.some(Boolean);
	}

	/**
	 * Click handler for the attachment row's own filename link (et2-description-expose, bound in
	 * mail/templates/default/{index,display}.xet, both the full attachments grid AND the
	 * single-attachment summary near the header) - ticket #126271 follow-up. For a viewable type
	 * (MailApp.VIEWABLE_TYPES, or one of the "has its own dedicated popup" excluded types,
	 * or anything with a real mime_data handler registered), this is a harmless no-op: the
	 * widget's own href/mimeData are untouched, so its default Et2Description click handling
	 * (view/open_link()) proceeds exactly as before this method ever existed.
	 *
	 * For everything else, resolveAttachmentViewUrls() already cleared this row's own mime_url
	 * to '' (see its own docblock for why - Edge's window.open()-to-a-download-URL quirk), so
	 * Et2Description's own fallback is already a safe no-op regardless; this instead performs the
	 * actual download via the same fetch()+<a download> mechanism the toolbar's own "Download"
	 * action already uses, so clicking the filename still does something useful.
	 *
	 * @return true to let Et2Description's own default click handling continue (viewable/excluded/
	 *  mime_data cases); false (after preventDefault()) once this has taken over the download
	 */
	attachmentFilenameClick(_ev : MouseEvent, _widget : any) : boolean
	{
		const type = (_widget.mime || '').toLowerCase();
		const excluded = ['message/rfc822', 'text/vcard', 'text/x-vcard', 'text/calendar', 'text/x-vcalendar'];
		if (_widget.mimeData || _widget.href || excluded.includes(type) || MailApp.VIEWABLE_TYPES.has(type))
		{
			return true;
		}
		_ev.preventDefault();
		// Usually just the row's own key within its OWN grid row's "content" array-manager scope
		// (matching attachmentsBlockActions()'s own id.replace('[actions]','') pattern, already
		// proven by the toolbar's own working "Download" action) - but the single-attachment
		// summary rendered near the header (not inside a repeating grid row) resolves against the
		// template's TOP-LEVEL content instead, where this same literal id string is the nested
		// path "attachmentsBlock[0]", not a flat key into an already-scoped sub-array. Resolved to
		// the actual attachment object directly here (rather than a row_id passed through
		// saveAttachmentHandler()'s own, differently-scoped lookup) via downloadOneAttachment(),
		// which only needs the object itself.
		const row_id = _widget.id.replace('[filename]', '');
		const scope = _widget.getParent()?.getArrayMgr?.('content')?.data;
		let attachment = scope?.[row_id];
		if (!attachment)
		{
			const nested = row_id.match(/^(.+)\[(\d+)]$/);
			attachment = nested ? scope?.[nested[1]]?.[nested[2]] : undefined;
		}
		if (!attachment)
		{
			// Can't resolve this row's own attachment data - mime_url is already cleared either
			// way, so doing nothing here is the same safe no-op Et2Description's own fallback
			// would have been; better than throwing on an undefined attachment below.
			console.error('attachmentFilenameClick(): could not resolve attachment data for', _widget.id);
			return false;
		}
		this.downloadOneAttachment(attachment);
		return false;
	}

	/**
	 * Mark an opened message as read, updating the row immediately and persisting the flag.
	 *
	 * @param rowId nextmatch row id
	 * @param data cached row data
	 */
	private markOpenedMessageRead(rowId : string, data : any) : void
	{
		if (typeof data == 'undefined' || typeof data['class'] == 'undefined' ||
			(data['class'].indexOf('unseen') < 0 && data['class'].indexOf('recent') < 0))
		{
			return;
		}

		const messages = {msg: [rowId]};
		if (typeof data.flags != 'undefined') data.flags.read = 'read';
		data['class'] = data['class'].split(' ')
			.filter((className) => className != 'unseen' && className != 'recent').join(' ');
		this.patchRow(rowId);
		this.reduceCounterWithoutServerRoundtrip(rowId);

		// A JMAP Email/get has no side effects, so persist $seen explicitly.  Non-JMAP rows
		// fall back to the classic body request, which already marks the message read.
		try
		{
			// Tracked in pendingReadMark (see its own docblock) so a manual toggle done shortly
			// after opening waits for this request to actually land first, instead of racing it.
			const promise = this.jmap.setSystemFlag([this.jmap.messageReference(rowId)], '$seen', true)
				.catch((e) => console.error('markOpenedMessageRead(): failed to mark message as read', e));
			this.pendingReadMark.set(rowId, promise);
			promise.finally(() =>
			{
				if (this.pendingReadMark.get(rowId) === promise) this.pendingReadMark.delete(rowId);
			});
		}
		catch (e) { /* non-JMAP row id - classic fallback already handled this server-side */ }

		if (typeof data.dispositionnotificationto != 'undefined' && data.dispositionnotificationto &&
			typeof data.flags.mdnsent == 'undefined' && typeof data.flags.mdnnotsent == 'undefined')
		{
			const buttons = [
				{label: this.egw.lang("Yes"), id: "mdnsent", image: "check"},
				{label: this.egw.lang("No"), id: "mdnnotsent", image: "cancelled"}
			];
			Et2Dialog.show_dialog((_button_id, _value) =>
				{
					switch (_button_id)
					{
						case "mdnsent":
							egw.jsonq('mail.EGroupware\\Mail\\Ui.ajax_sendMDN', [messages]);
							this.trySetMdnFlag(messages, true);
							return;
						case "mdnnotsent":
							this.trySetMdnFlag(messages, false);
					}
				},
			this.egw.lang("The message sender has requested a response to indicate that you have read this message. Would you like to send a receipt?"),
			this.egw.lang("Confirm"),
			messages, buttons);
		}
		egw.jsonq('mail.EGroupware\\Mail\\Ui.ajax_flagMessages', ['read', messages, false]);
	}

	/**
	 * Mark a message read immediately, or after the configured markAsReadDelay preference -
	 * replaces every direct markOpenedMessageRead() call (preview pane, popup, mobile view).
	 * Any previously scheduled delayed mark is cancelled first, so switching away from a
	 * message before its own delay elapses never marks it read.
	 *
	 * @param rowId nextmatch row id
	 * @param data cached row data
	 */
	private scheduleMarkRead(rowId : string, data : any) : void
	{
		if (this.pendingReadMarkTimer)
		{
			window.clearTimeout(this.pendingReadMarkTimer.timer);
			this.pendingReadMarkTimer = null;
		}

		const delay = parseInt(<string>this.egw.preference('markAsReadDelay', 'mail')) || 0;
		if (!delay)
		{
			this.markOpenedMessageRead(rowId, data);
			return;
		}
		const timer = window.setTimeout(() =>
		{
			this.pendingReadMarkTimer = null;
			this.markOpenedMessageRead(rowId, data);
		}, delay * 1000);
		this.pendingReadMarkTimer = {rowId, timer};
	}

	/**
	 * preview - implementation of the preview action
	 *
	 * @param nextmatch Et2Nextmatch The widget whose row was selected
	 * @param selected Array Selected row IDs.  May be empty if user unselected all rows.
	 */
	preview(selected?, nextmatch?) {
		let data:any = {};
		let rowId = '';
		const attachmentsBlock = this.et2.getWidgetById('attachmentsBlock');
		const mailPreview = this.et2.getWidgetById('mailPreview');
		const previewPane = this.egw.preference('previewPane', 'mail')||'vertical';
		// don't go further if the preview is supposed to be disabled and we're not in mobile view
		if (previewPane == 'hide' && !egwIsMobile()) return;

		// Re-selecting the exact same, already-rendered message is a genuine no-op click (most
		// mail clients treat it as free) - skip the whole reload rather than re-running it.
		// Not just an optimization: re-running the full load+render cycle for a PGP message
		// confused Mailvelope's own state and dropped its decrypted view entirely (found live
		// 2026-09-08, ralf: "clicked on the same, PGP encrypted message" - a second
		// createDisplayContainer() call for identical content, or a race with the reset-cleanup
		// mailvelopeDisplay() does on every call, is the likely underlying cause, but skipping the
		// redundant reload here sidesteps needing to root-cause that at all).
		if (selected?.length === 1 && selected[0] && selected[0] === this.currentlyFocussed)
		{
			const loadedRowId = (this.et2.getWidgetById('messageIFRAME') as any)
				?.iframe?.contentDocument?.documentElement?.dataset?.rowId;
			if (loadedRowId === selected[0]) return;
		}

		// A newer selection supersedes any body-fetch still in flight for the previous one
		if (this.previewFetchAbort)
		{
			this.previewFetchAbort.abort();
			this.previewFetchAbort = null;
		}

		if(typeof selected != 'undefined' && selected.length == 1 && selected[0])
		{
			rowId = this.fetchCurrentlyFocussed(selected);
			data = this.renderMessageInto(mailPreview, rowId);
		}
		else
		{
			if (!egwIsMobile() && mailPreview)
			{
				mailPreview.set_value({content:data, sel_options:{}});
			}
			// Genuinely nothing selected (undefined - eg. after switching folder, this.preview()'s
			// own no-arg callers - or an explicitly empty array, eg. after a move/delete) - clear the
			// stale currentlyFocussed/selectedMails too, not just the visible preview pane, so a
			// later reply/reply-all/forward invoked with no explicit row selection (composeMessage()'s
			// own "nothing selected, fall back to whatever is currently focused/previewed" backfill)
			// can't silently target the PREVIOUS message instead of correctly having nothing to act
			// on (found live 2026-09-08, ralf: "wenn man im Preview auf 'antworten/allen Antworten'
			// klickt und aber noch keine neue Mail ausgewählt ist, triggert das ein Antworten auf die
			// vorher ausgewählte Mail"). Deliberately NOT done for a genuine multi-selection
			// (selected.length > 1) - composeMessage()'s own action dispatch already passes that
			// selection through explicitly, so there's no stale-fallback risk to guard against there.
			if (typeof selected == 'undefined' || selected.length === 0)
			{
				this.currentlyFocussed = '';
				this.selectedMails = [];
			}
		}
		// We cannot do any sensible thing if there is no rowId (or data) to act on after the mailPreview is cleared
		if(!rowId && Object.keys(data).length === 0) return

		if (selected && selected.length>1)
		{
			// A pending single-selection body-load timer
			// (scheduled below, in the plain-selection branch) targets a rowId that is no longer selected now
			// without this, it can still
			// fire ~300ms later and load that stale row's body into the iframe this branch just
			// blanked/disabled.
			this.W_TIMEOUTS.forEach((t) => window.clearTimeout(t));
			//empty the array
			this.W_TIMEOUTS.length = 0;
			// Leave if we're here and there is nothing selected, too many, or no data
			if (attachmentsBlock)
			{
				// check if the widget is attached before setting its content
				if (attachmentsBlock.parentNode)
				{
					attachmentsBlock.set_value({content:[]});
					attachmentsBlock.set_class('previewAttachmentArea noContent mail_DisplayNone');
				}
				const IframeHandle = this.et2.getWidgetById('messageIFRAME');
				if(IframeHandle) IframeHandle.set_src('about:blank');
				this.disablePreviewArea(true);
			}
			if (!egwIsMobile())return;
		}
		// Not applied to mobile preview
		else if (!egwIsMobile() && previewPane !='hide')
		{
			// Blank first, so we don't show previous email while loading
			const IframeHandle = this.et2.getWidgetById('messageIFRAME');
			IframeHandle.set_src('about:blank');

			this.smimeClearFlags([this.et2.getWidgetById('mailPreviewContainer').getDOMNode()]);
			this.pgpClearFlags([this.et2.getWidgetById('mailPreviewContainer').getDOMNode()]);

			// show iframe, in case we hide it from mailvelopes one and remove that
			const iframeNode = IframeHandle.getDOMNode();
			iframeNode.style.display = '';
			const mailvelopeSibling = iframeNode.nextElementSibling;
			if (mailvelopeSibling?.matches(this.mailvelope_iframe_selector)) mailvelopeSibling.remove();

			// need to have the DOM ready for calculation.
			this.disablePreviewArea((typeof selected == 'undefined' || selected.length == 0 && previewPane == 'expand'));

			// Update the internal list of selected mails, if needed
			if(this.selectedMails.indexOf(rowId) < 0)
			{
				this.selectedMails.push(rowId);
			}

			// Try to avoid sending so many request when user tries to scroll on list
			// via key up/down quite fast.
			this.W_TIMEOUTS.forEach((t) => window.clearTimeout(t));
			this.W_TIMEOUTS.length = 0;
			this.W_TIMEOUTS.push(window.setTimeout(() =>
				{
					// an actual request will be started by loadMessageBody() that will execute
					// the supplied onload function and might set the iframe content after the requestPromise resolves
					const controller = new AbortController();
					this.previewFetchAbort = controller;
					this.loadMessageBody(IframeHandle, rowId,
						(doc) =>
						{
							this.resolveExternalImages(doc);
							renderAttachmentIndex(doc, data.attachmentsBlock, this.egw);
						},
						controller.signal, undefined, undefined, undefined,
						(attachments) =>
						{
							if (rowId === this.currentlyFocussed)
							{
								this.resolveSmimeAttachmentsBlock(this.et2.getWidgetById('mailPreview'), rowId, attachments);
							}
						});
				},
				Math.min(this.inFlightRequests * 200, 300)
			));
		}

		this.scheduleMarkRead(rowId, data);
	}

	protected setupViewAttachmentActions(data, sel_options)
	{
		const actions = [
			{
				id: 'downloadOneAsFile',
				label: 'Download',
				icon: 'fileexport',
				value: 'downloadOneAsFile'
			},
			{
				id: 'downloadAllAsFiles',
				label: 'Download all attachments',
				icon: 'file-earmark-arrow-down',
				value: 'downloadAllAsFiles'
			},
			{
				id: 'saveOneToVfs',
				label: 'Save to Filemanager',
				icon: 'filemanager/navbar',
				value: 'saveOneToVfs'
			},
			{
				id: 'saveAllToVfs',
				label: 'Save all attachments to Filemanager',
				icon: 'mail/save_all',
				value: 'saveAllToVfs'
			},
			{
				id: 'downloadAllToZip',
				label: 'Save as ZIP',
				icon: 'mail/save_zip',
				value: 'downloadAllToZip'
			},
			{
				id: 'forward',
				label: 'Forward to',
				icon: 'mail/forward',
				value: 'forward'
			}
		];
		const collabora = {
			id: 'collabora',
			label: 'Collabora',
			icon: 'collabora/navbar',
			value: 'collabora'
		};
		data.attachmentsBlockTitle = data.attachmentsBlock.length > 1 ? `+${data.attachmentsBlock.length - 1}` : '';
		sel_options.attachmentsBlock = {};
		data.attachmentsBlock.forEach(_item =>
		{
			_item.actions = 'downloadOneAsFile';
			// for some reason label needs to be set explicitly for the dropdown button. It needs more investigation.
			_item.actionsDefaultLabel = 'Download';

			if(typeof this.egw.user('apps')['collabora'] !== "undefined" && !egwIsMobile() && this.egw.isCollaborable(_item.type))
			{
				// Start with download on top, Collabora on bottom
				sel_options.attachmentsBlock[_item.attachment_number + "[actions]"] = [...actions, collabora];

				if(egw.preference('document_doubleclick_action', 'filemanager') === 'collabora')
				{
					_item.actions = 'collabora';
					_item.actionsDefaultLabel = 'Collabora';
					// Put Collabora on top
					sel_options.attachmentsBlock[_item.attachment_number + "[actions]"] = [collabora, ...actions];
				}
			}
			// a mail attached to this one (eg. forwarded as attachment) can be saved as a message of its own
			if(_item.type === 'message/rfc822' || /\.eml$/i.test(_item.filename ?? ''))
			{
				sel_options.attachmentsBlock[_item.attachment_number + "[actions]"] = [
					...(sel_options.attachmentsBlock[_item.attachment_number + "[actions]"] ?? actions),
					{
						id: 'saveToDrafts',
						label: 'Save email to drafts folder',
						icon: 'envelope-arrow-down',
						value: 'saveToDrafts'
					}
				];
			}
			// if mime-type is supported by invoices (or the EPL viewer), add it at the end
			const invoices_app = this.egw.user('apps')['invoices'] ? 'invoices' : 'stylite';
			if(egw.get_mime_info(_item.type, invoices_app))
			{
				sel_options.attachmentsBlock[_item.attachment_number + "[actions]"] = [...actions, {
					id: invoices_app,
					label: 'invoices',
					icon: 'invoices/navbar',
					value: invoices_app
				}];
			}
		});

		sel_options.attachmentsBlock.actions = actions;
	}

	/**
	 * Load a message body into an iframe widget: try the fast client-side JMAP body-fetch first
	 * (mail/js/jmap.ts's MailJmap.fetchBody()), falling back to the existing full server-rendered
	 * page load - identical fallback behaviour to before this feature - for special-case messages
	 * (S/MIME, winmail.dat, meeting invites, PGP/MIME) or any fetch failure.
	 *
	 * Deliberately does not call resolveExternalImages() itself - the two call sites (preview
	 * panel, popup) already did that differently (popup skips it for meeting-invite content) - left
	 * to $onLoad, same as before this method existed. resolveInlineImages() (cid: images) has no
	 * such per-caller difference, so it *is* called here, for the fast path only (the fallback path
	 * still resolves cid: images server-side, same as always).
	 *
	 * @param iframeWidget the et2 iframe widget (messageIFRAME)
	 * @param rowId
	 * @param onLoad called with the iframe's contentDocument once loaded, either path
	 * @param signal aborted if a newer selection supersedes this fetch before it resolves; when
	 *        given, the result is also dropped if rowId no longer matches currentlyFocussed
	 */
	/**
	 * @param partID non-empty only for a message/rfc822 SUB-part (eg. a bounce/NDM's own original
	 *  message, mail_ui::displayMessage()'s own `part` GET param, threaded through as content.part)
	 *  - routes through MailJmap.fetchBodyFromMessagePart() instead of fetchBody(), since a
	 *  sub-part has no real, independently-addressable row-id of its own to fetch normally.
	 */
	/**
	 * User did not switch dark mode off for message bodies (mail_darkmode preference, default on)
	 */
	private mailDarkmodePref(): boolean
	{
		return this.egw.preference('mail_darkmode', 'mail') !== '0';
	}

	/**
	 * Message bodies are shown in dark mode (mailDarkmode in preview.css):
	 * EGroupware itself is in dark mode and the user did not switch it off for mails
	 */
	private isBodyDarkmode(): boolean
	{
		return this.mailDarkmodePref() && document.documentElement.dataset.darkmode === '1';
	}

	/**
	 * Show message bodies in dark mode or not, see isBodyDarkmode()
	 *
	 * Port of Thunderbird's "Dark Reader": the body gets a dark background and light text,
	 * and adaptMessageForDarkMode() removes the colors the message sets itself, which would not be readable on that.
	 *
	 * Also syncs the mailDarkmodeToggle buttons, as eg. mobile's mail.display gets no
	 * mail_darkmode content from renderMessageInto().
	 *
	 * @param doc body document to update, default all loaded ones (marked by a data-row-id)
	 */
	private applyBodyDarkmode(doc?: Document): void
	{
		const pref = this.mailDarkmodePref();
		const active = this.isBodyDarkmode();
		const docs = doc ? [doc] : Array.from(document.querySelectorAll('et2-iframe'),
			(iframe: any) => iframe.iframe?.contentDocument as Document)
			.filter((d) => d?.documentElement?.dataset.rowId);
		docs.forEach((d) =>
		{
			d.documentElement.classList.toggle('mailDarkmode', active);
			if (active)
			{
				adaptMessageForDarkMode(d);
			}
			else
			{
				restoreMessageFromDarkMode(d);
			}
			const iframe = d.defaultView?.frameElement as HTMLIFrameElement;
			this.setBodyFrameColorScheme(iframe);
			// hidden by hideBodyFrameUntilAdapted()
			iframe?.style.removeProperty('visibility');
		});
		document.querySelectorAll('et2-button-toggle.mailDarkmodeToggle').forEach((toggle: any) =>
		{
			if (toggle.value !== pref) toggle.value = pref;
		});
	}

	/**
	 * Hide the body iframe while loading a body to show in dark mode, until applyBodyDarkmode() adapted it on load
	 *
	 * Otherwise the not yet adapted message, eg. with its own white background, flashes up before every message.
	 *
	 * @param iframe
	 */
	private hideBodyFrameUntilAdapted(iframe: HTMLIFrameElement): void
	{
		if (iframe && this.isBodyDarkmode()) iframe.style.visibility = 'hidden';
	}

	/**
	 * Show a message with its own dark mode support (see darkReader.ts hasOwnDarkMode()) light,
	 * if the user switched dark mode off for mails, while EGroupware itself is in dark mode
	 *
	 * Inside the iframe, prefers-color-scheme follows the iframe's color-scheme, which it inherits from
	 * EGroupware's dark mode, so the message's own "@media (prefers-color-scheme: dark)" rules would still apply.
	 * Set before loading the message, so its dark skin doesn't flash up.
	 *
	 * @param iframe
	 */
	private setBodyFrameColorScheme(iframe: HTMLIFrameElement): void
	{
		if (!iframe) return;
		if (document.documentElement.dataset.darkmode === '1' && !this.mailDarkmodePref())
		{
			iframe.style.colorScheme = 'light';
		}
		else
		{
			iframe.style.removeProperty('color-scheme');
		}
	}

	/**
	 * Switch dark mode for message bodies on or off, onchange of the mailDarkmodeToggle button
	 */
	toggleMailDarkmode(_event: Event, _widget: any): void
	{
		this.egw.set_preference('mail', 'mail_darkmode', _widget.value ? '1' : '0');
		this.applyBodyDarkmode();
	}

	/** Shared by loadMessageBody()'s {special:true} result and its own catch() fallback below. */
	private loadClassicBody(iframeWidget: any, iframe: HTMLIFrameElement, rowId: string, onLoad: (doc: Document) => void,
		partID?: string): void
	{
		iframe.addEventListener('load', () =>
		{
			const doc = iframe.contentWindow.document;
			doc.documentElement.dataset.rowId = rowId;
			this.applyBodyDarkmode(doc);
			openLinksInNewTab(doc);
			// classic-fallback counterpart of loadMessageBody()'s own fast-path trigger below - the
			// ONLY place left that calls this for the classic-navigation case, now that et2_ready()'s
			// own template-lifetime listeners no longer do (see their own comments)
			this.mailvelopeAvailable(this.mailvelopeDisplay);
			this.jmap.verifyPgpSignature(rowId).then((result) =>
			{
				if (result && rowId === this.currentlyFocussed) this.setPgpSignatureFlags(result);
			}).catch((e) => console.error('MailApp.loadClassicBody(): verifyPgpSignature failed', e));
			onLoad(doc);
		}, {once: true});
		iframeWidget.set_src(egw.link('/index.php', {
			menuaction: 'mail.EGroupware\\Mail\\Ui.loadEmailBody', _messageID: rowId,
			...(partID ? {_partID: partID} : {}),
		}));
	}

	/**
	 * Push the JMAP-native S/MIME fast path's own already-decrypted attachments
	 * (loadMessageBody()'s fast.attachments - MailJmap.fetchBody()'s own resolveSmimeJmap()/
	 * resolveSmime() result, JmapImap::smimeAttachments(), ticket #124661) into the visible
	 * attachmentsBlock. Reuses AttachmentJmap::resolveAttachmentsJmap()'s existing "pre-fetched
	 * metadata" fast path (ajax_fetchAttachments()'s own $_attachments param - the SAME one
	 * resolveJmapAttachmentsBlock() already uses for the ordinary, non-S/MIME case) to build real
	 * download tokens/blobIds without a second Email/get round trip - only createAttachmentBlock()'s
	 * Link::set_data() tokens genuinely need this one PHP round trip.
	 *
	 * Deliberately calls renderMessageInto() directly instead of going through preview() (unlike
	 * the older/mobile-only setSmimeAttachments(), which still does) - preview()'s own "same row
	 * already loaded" guard silently swallows this update whenever the iframe's 'load' event has
	 * already fired by the time this resolves, which is the common case (found live 2026-09-22,
	 * ralf: "the 2 attachments are now resolved, but not displayed on client-side ... neither in
	 * preview nor in displayMessage popup").
	 *
	 * Also flips the row's own list-view paperclip icon on (MailJmap.email2row()'s
	 * isSmimeWrapperOnly() guard deliberately suppresses it at list-fetch time - decrypting every
	 * row just to know whether its S/MIME wrapper contains a real attachment is far too expensive
	 * to do for a whole list, see that method's own docblock) - via patchRow()'s same "update
	 * cache, mark optimistic, refresh in place" mechanism used for read/flagged icon changes,
	 * rather than a full row re-fetch (ralf, 2026-09-22: "Can we add the attachment icon to the
	 * row, AFTER it was displayed in preview").
	 *
	 * @param template the mailPreview (preview pane) or mailDisplayDetails (popup) grid widget
	 * @param rowId
	 * @param jmapAttachments RFC 8621 EmailBodyPart[], MailJmap.fetchBody()'s own smime attachments
	 */
	/**
	 * Should loadMessageBody()'s fast-path result trigger resolveSmimeAttachmentsBlock() (ie. fetch
	 * display metadata for fast.attachments and patch the row's paperclip in)? Factored out of
	 * loadMessageBody() itself so it's unit-testable without the surrounding iframe/DOM machinery.
	 *
	 * True for the original S/MIME fast path (ticket #124661) unconditionally - that one already
	 * knows (from decrypting) that these are real attachments. Also true (ticket #128441) for an
	 * ORDINARY message whose hasAttachment flag came back false although MailJmap.fetchBody()'s own
	 * fast.attachments genuinely contains one - a real JMAP server (eg. Stalwart) computes that flag
	 * as false whenever every non-body part is marked Content-Disposition: inline (eg. a PDF an
	 * iPad's Mail app attaches) - see MailJmap.hasRealAttachment()'s own docblock. The row's cached
	 * data.attachments being already truthy is checked to avoid a redundant second fetch for the
	 * common case (hasAttachment already true, handled by the ordinary resolveJmapAttachmentsBlock()
	 * gate in renderMessageInto() instead) - fast.attachments lists every real attachment either way.
	 */
	private shouldRevealLateAttachments(rowId : string, fast : Extract<JmapBodyResult, { special : false }>) : boolean
	{
		if (!Array.isArray(fast.attachments) || !fast.attachments.length)
		{
			return false;
		}
		if (fast.smime)
		{
			return true;
		}
		const cachedRowAttachments = egw.dataGetUIDdata(rowId)?.data?.attachments;
		return !cachedRowAttachments && MailJmap.hasRealAttachment(fast.attachments);
	}

	private resolveSmimeAttachmentsBlock(template : any, rowId : string, jmapAttachments : any[]) : void
	{
		this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_fetchAttachments', [rowId, jmapAttachments]).then((_data) =>
		{
			if (!_data || !Array.isArray(_data.attachmentsBlock) || !_data.attachmentsBlock.length)
			{
				return;
			}
			// read-merge-write this._popupMergedContent, not a fresh egw.dataGetUIDdata()-or-empty
			// snapshot - a message with no row cache at all yet (eg. a standalone .eml opened from
			// a Tracker ticket's attachment, no window.opener cache to fall back to - ticket
			// #129301) would otherwise build from an empty object, wiping whatever renderMessageInto()
			// had JUST correctly rendered onto this SAME widget (From/To/Subject blanked right back
			// out). For the preview pane's own call site this._popupMergedContent is always null
			// (that MailApp instance never runs display()), so behaviour there is unchanged.
			const data = this._popupMergedContent ?? egw.dataGetUIDdata(rowId)?.data ?? {};
			data.attachmentsBlock = _data.attachmentsBlock;
			data.attachment_icon = 'attach';
			data.attachments = 'attach';
			// Also reachable from the "view" popup (see this method's own @param template) - the
			// `?? {}` fallback above would otherwise construct a fresh object in the popup's own
			// realm, see intoOwnerRealm()'s own docblock.
			egw.dataStoreUID(rowId, this.intoOwnerRealm(data));
			this._popupMergedContent = data;
			this.renderMessageInto(template, rowId, data);
			this.patchRow(rowId);
		}).catch((e) => console.error('MailApp.resolveSmimeAttachmentsBlock(): failed', e));
	}

	private loadMessageBody(iframeWidget: any, rowId: string, onLoad: (doc: Document) => void, signal?: AbortSignal,
		partID?: string, passphrase?: string, passExpMinutes?: number,
		onSmimeAttachments?: (attachments: any[]) => void): void
	{
		//we now fire the request so increase inFlight request by one
		this.inFlightRequests += 1;
		const iframe = iframeWidget?.iframe;
		this.hideBodyFrameUntilAdapted(iframe);
		this.setBodyFrameColorScheme(iframe);
		const fetchPromise = partID ?
			this.jmap.fetchBodyFromMessagePart(rowId, partID) :
			this.jmap.fetchBody(rowId, undefined, signal, passphrase, passExpMinutes);
		fetchPromise.then((result) =>
		{
			//a request returned so we have one less in flight.
			// Sanity checked to never have negative requests in flight
			this.inFlightRequests = Math.max(0, this.inFlightRequests - 1);
			// superseded by a newer selection while this request was in flight - drop it
			if (signal?.aborted) return;
			// belt-and-suspenders alongside the abort check above, scoped to the preview-pane
			// call site (the only one that passes a signal) - mobileView()'s single-message
			// dialog has no comparable "currently selected" concept to check against.
			if (signal && rowId !== this.currentlyFocussed) return;
			if (result.special)
			{
				this.loadClassicBody(iframeWidget, iframe, rowId, onLoad, partID);
				return;
			}
			// explicit cast, not relying on control-flow narrowing of the "special" discriminant -
			// this project's tsconfig has strictNullChecks off, where that narrowing doesn't hold
			const fast = result as Extract<JmapBodyResult, { special : false }>;
			// only set for a resolveSpecialCaseBody() S/MIME result (MailJmap.fetchBody()'s fast
			// path for S/MIME/TNEF) - smimeClearFlags() already ran for any other message via the
			// normal pre-load reset, same as the classic per-page-load path's own setSmimeFlags().
			if (fast.smime) this.setSmimeFlags(fast.smime);
			// see resolveSmimeAttachmentsBlock()'s own docblock for why this is NOT routed through
			// preview()/setSmimeAttachments() (found live 2026-09-22, ticket #124661) - and
			// shouldRevealLateAttachments()'s own docblock for the ticket #128441 generalization.
			if (onSmimeAttachments && this.shouldRevealLateAttachments(rowId, fast))
			{
				onSmimeAttachments(fast.attachments);
			}
			const onBodyLoad = () =>
			{
				const doc = iframe.contentWindow.document;
				// "Show"/"Allow" of resolveExternalImages(): the body's CSP can only be widened by a new document
				this.externalContentRenderers.set(doc, () =>
				{
					iframe.addEventListener('load', onBodyLoad, {once: true});
					this.hideBodyFrameUntilAdapted(iframe);
					iframe.srcdoc = this.jmap.showExternalContent(iframe.srcdoc);
				});
				doc.documentElement.dataset.rowId = rowId;
				this.applyBodyDarkmode(doc);
				openLinksInNewTab(doc);
				// srcdoc body runs no script of its own (MailJmap.wrapDocument()), unlike the classic one with preview.js
				activateBodyLinks(doc, this.egw);
				this.jmap.resolveInlineImages(doc, rowId, fast).catch((e) =>
					console.error('MailApp.loadMessageBody(): resolveInlineImages failed', e));
				// see MailJmap.resolveBarePdfEmbed()'s own docblock for why this runs from here
				// (the outer page) rather than relying on preview.js's own script tag inside doc
				this.jmap.resolveBarePdfEmbed(doc);
				// PGP/MIME (MailJmap.fetchBody()'s own PGP branch, jmap.ts) renders the raw armored
				// text into this SAME `td.td_display > pre` shape specifically so mailvelopeDisplay()
				// can find and decrypt it - et2_ready()'s own `iframe.addEventListener('load', ...)`
				// call to this (mail.index/mail.display cases) only ever fires for the CLASSIC
				// full-page iframe load, once, at template-ready time; this JMAP-native fast path
				// re-sets `.srcdoc` on every message selection without ever re-triggering that
				// original listener, so a PGP-encrypted preview silently never called Mailvelope at
				// all (found live 2026-09-08, ralf: "preview shows the raw PGP message, but does NOT
				// trigger Mailvelope"). mailvelopeDisplay() itself already no-ops immediately for any
				// non-PGP body (checks for the armored header before doing anything).
				this.mailvelopeAvailable(this.mailvelopeDisplay);
				this.jmap.verifyPgpSignature(rowId).then((result) =>
				{
					if (result && rowId === this.currentlyFocussed) this.setPgpSignatureFlags(result);
				}).catch((e) => console.error('MailApp.loadMessageBody(): verifyPgpSignature failed', e));
				onLoad(doc);
			};
			iframe.addEventListener('load', onBodyLoad, {once: true});
			// "Print with images" (openMessage()'s print_images mode) shows external content right away -
			// mail.display's own iframe onload calls resolveExternalImages() before onBodyLoad() could set a renderer
			iframe.srcdoc = window.location.search.endsWith('&mode=print_images') ?
				this.jmap.showExternalContent(fast.html) : fast.html;
		}).catch((e) =>
		{
			this.inFlightRequests = Math.max(0, this.inFlightRequests - 1);
			if (signal?.aborted) return;
			if (signal && rowId !== this.currentlyFocussed) return;
			// MailJmap.fetchBody()'s own JMAP-native S/MIME resolver needs a passphrase it doesn't
			// have (2026-09-01 follow-up, ralf: "if the passphrase is missing it should throw and
			// client-side should ask the passphrase") - the classic fallback below is NOT a usable
			// substitute for this specific case: it pays the exact "20s timeout, empty response"
			// raw-IMAP-EMAILID-search cost this whole JMAP-native path exists to avoid for a
			// Stalwart-opaque-id row (MessageDisplayHandler::loadEmailBody() resolves folder/msgUID
			// unconditionally before ever reaching the S/MIME resolver). Prompt and retry the SAME
			// fast path with the entered passphrase instead of falling through.
			if (e?.constructor?.name === 'JmapSmimePassphraseError')
			{
				this.smimeViewPassDialog(e.message, (enteredPassphrase, enteredExpMinutes) =>
					this.loadMessageBody(iframeWidget, rowId, onLoad, signal, partID, enteredPassphrase, enteredExpMinutes,
						onSmimeAttachments));
				return;
			}
			console.error('MailApp.loadMessageBody(): fetch failed, falling back to the server-rendered body', e);
			this.loadClassicBody(iframeWidget, iframe, rowId, onLoad, partID);
		});
	}

	/**
	 * Function to render a mail body document again showing its external content,
	 * as the body's CSP can not be widened in place:
	 * - a JMAP-native (srcdoc) body is rendered again client-side, set by loadMessageBody()
	 * - a server-rendered body is reloaded with _showExternal=1 (MessageDisplayHandler::externalContentCsp())
	 *
	 * @param doc body document
	 * @return undefined for anything else, eg. an already reloaded body
	 */
	private externalContentRenderer(doc : Document) : (() => void) | undefined
	{
		const renderer = this.externalContentRenderers?.get(doc);
		const win = doc?.defaultView;
		if (renderer || !win?.frameElement || !/[?&]menuaction=[^&]*loadEmailBody/.test(win.location.search) ||
			/[?&]_showExternal=1/.test(win.location.search))
		{
			return renderer;
		}
		return () =>
		{
			// the iframe's own onload handler (eg. loadClassicBody()'s) runs only once
			win.frameElement.addEventListener('load', (e) =>
				this.resolveExternalImages((e.target as HTMLIFrameElement).contentDocument), {once: true});
			win.location.replace(win.location.href+'&_showExternal=1');
		};
	}

	/**
	 * Show external images
	 *
	 * The body's CSP blocks external content besides images too (eg. CSS backgrounds), so
	 * "Show"/"Allow" render the body again (externalContentRenderer())
	 * instead of only setting the images' src.
	 *
	 * @param _node
	 * @param show True to show images, otherwise use preferences
	 */
	resolveExternalImages(_node, show = null)
	{
		const doc = _node.nodeType === Node.DOCUMENT_NODE ? _node : _node.ownerDocument;
		// a server-rendered body reloaded by "Show"/"Allow", see externalContentRenderer()
		if (/[?&]_showExternal=1/.test(doc?.defaultView?.location.search ?? ''))
		{
			show = true;
		}
		const image_proxy = this.image_proxy;
		//Do not run resolve images if it's forced already to show them all
		// or forced to not show them all.
		const pref_img = egw.preference('allowExternalIMGs', 'mail');
		if (!show && pref_img == 0)
		{
			return;
		}

		const external_images = _node.querySelectorAll('img[alt*="[blocked external image:"]');
		// first url of other external content blocked by a JMAP-native body's CSP
		const blocked_other = _node.querySelector('[data-blocked-external]')?.getAttribute('data-blocked-external');
		const renderShowingExternal = this.externalContentRenderer(doc);
		// a banner of the previous message in the same frame - it lives outside the body document
		const frame = this.externalContentBannerAnchor(doc);
		this.externalContentBanners?.get(frame)?.remove();
		if ((external_images.length > 0 || blocked_other) && (frame || _node.querySelector('.mail_externalImagesMsg') === null))
		{
			// web components only work in our own document, a detached body (no frame) gets plain elements
			const bannerDoc : Document = frame ? document : (_node.ownerDocument ?? document);
			const container = bannerDoc.createElement('sl-alert') as HTMLElement & {variant : string, closable : boolean, open : boolean};
			container.classList.add('mail_externalImagesMsg');
			container.variant = 'warning';
			container.closable = true;
			container.open = true;
			container.addEventListener('sl-after-hide', () => container.remove());
			// a click anywhere on the banner hides it, the buttons' own handlers run first
			container.addEventListener('click', () => container.remove());
			const getUrlParts = (_rawUrl) => {
				let u = _rawUrl.split('[blocked external image:');
				u = u[1].replace(']','');
				let url = u;
				let protocol = '';
				if (u.substr(0,7) == 'http://')
				{
					u = u.replace ('http://','');
					url = url.replace('http://', image_proxy);
					protocol = 'http';
				}
				else if (u.substr(0,8) == 'https://')
				{
					u = u.replace ('https://','');
					protocol = 'https';
				}
				const url_parts = u.split('/');
				return {
					url: url,
					domain: url_parts[0],
					protocol: protocol
				};
			};

			let pref = Object.values(egw.preference('allowExternalDomains', 'mail') || {});
			const saveDomain = (_domain) =>
			{
				if (pref && pref.length)
				{
					if (pref.indexOf(_domain) == -1)
					{
						pref.push(_domain);
						egw.set_preference( 'mail', 'allowExternalDomains', pref);
					}
				}
				else
				{
					pref = [_domain];
					egw.set_preference( 'mail', 'allowExternalDomains', pref);
				}
			};
			const showImages = (_images) =>
			{
				_images.forEach((node) => {
					node.src = getUrlParts(node.alt).url;
				});
			};
			if (show == true)
			{
				if (renderShowingExternal)
				{
					return renderShowingExternal();
				}
				return showImages(external_images);
			}
			// images of allowlisted domains (eg. http: ones, shown through the image proxy) are shown
			// right away, without unblocking the images of other domains
			const allowed_images = Array.from(external_images).filter((img : HTMLImageElement) =>
				pref.indexOf(getUrlParts(img.alt).domain) > -1);
			showImages(allowed_images);
			const blocked_alts = [
				...Array.from(external_images)
					.filter((img) => !allowed_images.includes(img))
					.map((img : HTMLImageElement) => img.alt),
				...(blocked_other ? ['[blocked external image:'+blocked_other+']'] : [])
			];
			if (!blocked_alts.length)
			{
				return;
			}
			const host = getUrlParts(blocked_alts[0]);
			// every host "Show"/"Allow" loads content from: the blocked images' and the hosts of
			// a JMAP-native body's other blocked content (MailJmap.wrapDocument())
			const blocked_hosts = [...new Set([
				...blocked_alts.map((alt) => MailJmap.urlHost(alt.split('[blocked external image:')[1].replace(/\]$/, ''))),
				...(_node.querySelector('[data-blocked-hosts]')?.getAttribute('data-blocked-hosts')?.split(' ') ?? []),
			])].filter(Boolean).join(', ');
			// untranslated, et2-description translates it
			let message = 'In order to protect your privacy all external sources within this email are blocked.';
			for (const alt of blocked_alts)
			{
				if (!alt) continue;
				const r = getUrlParts(alt);
				if (r && r.protocol == 'http')
				{
					message = 'This mail contains external images served via insecure HTTP protocol. Be aware showing or allowing them can compromise your security!';
					container.variant = 'danger';
					break;
				}
			}

			// Use flag in print button action to keep images
			const toolbar = egw_getActionManager('toolbar', false) ?? egw_getActionManager('displayToolbar', false);
			if (toolbar)
			{
				const print = toolbar.getActionById('print');
				if (print)
				{
					delete print.data.images;
				}
			}

			const messageText = bannerDoc.createElement('et2-description') as HTMLElement & {value : string};
			messageText.classList.add('mail_externalImagesMsgText');
			messageText.value = message;
			container.appendChild(messageText);

			const createButton = (_label : string, _statustext : string, _class : string) =>
			{
				const button = bannerDoc.createElement('et2-button') as HTMLElement & {statustext : string, noSubmit : boolean, size : string};
				button.classList.add(_class);
				button.size = 'small';
				// the default slot is the button's label, available right away unlike the label property
				button.textContent = this.egw.lang(_label);
				button.statustext = _statustext;
				button.noSubmit = true;
				return button;
			};

			const allowBtn = createButton('Allow', this.egw.lang('Always allow external sources from %1 and load content from %2', host.domain, blocked_hosts), 'mailExternalAllow');
			allowBtn.addEventListener('click', () =>{
				container.remove();
				// only the domain the button's title names, not eg. a tracker's domain of another image
				saveDomain(host.domain);
				if (renderShowingExternal)
				{
					renderShowingExternal();
				}
				else
				{
					showImages(external_images);
				}
			});

			const showBtn = createButton('Show', this.egw.lang('Load content from %1 this time only', blocked_hosts), 'mailExternalShow');
			showBtn.addEventListener('click', () =>
			{
				container.remove();
				if (renderShowingExternal)
				{
					renderShowingExternal();
				}
				else
				{
					showImages(external_images);
					if (_node.querySelector("body"))
					{
						_node.querySelector("body").dispatchEvent(new Event('load'));
					}
				}
				// found live 2026-09-09 while adding test coverage: no guard here for the
				// (real, unremarkable) case where no toolbar/displayToolbar action manager
				// exists yet - eg. a popup/mobile view without one, or just timing - crashing
				// with an uncaught TypeError right after the images were already shown, same
				// null-check this method's own OTHER toolbar access already has above.
				const print = toolbar?.getActionById('print');
				if (print)
				{
					if (!print.data)
					{
						print.data = {};
					}
					print.data.images = true;
					// Reload temp print

				}
			});
			// Show before Allow, as Allow also does what Show does
			container.appendChild(showBtn);
			// "Ask for permission, only allow listed domains": only the allow-list in the preferences adds domains
			if (pref_img != 3)
			{
				container.appendChild(allowBtn);
			}
			if (frame)
			{
				// overlaid at the bottom of the body iframe, see .mail_externalImagesMsg in app.less
				frame.after(container);
				frame.parentElement?.classList.add('mail_externalImagesMsgHost');
				(this.externalContentBanners ??= new WeakMap()).set(frame, container);
			}
			else
			{
				(_node.body ? _node.body : _node).appendChild(container);
			}
		}
	}

	/**
	 * Element the external content banner of a message body document is placed after
	 *
	 * The banner uses our web components, which can not live in the body document itself
	 * (it has its own custom element registry and no scripts), so it is overlaid at the bottom of
	 * the body's iframe in our own document: after the et2-iframe, or the iframe itself.
	 *
	 * @param doc body document
	 * @return null if the body is not in an iframe in our document, eg. a detached node
	 */
	private externalContentBannerAnchor(doc : Document) : HTMLElement | null
	{
		const frame = doc?.defaultView?.frameElement as HTMLElement | null;
		if (!frame)
		{
			return null;
		}
		const host = (frame.getRootNode() as ShadowRoot).host as HTMLElement | undefined;
		const anchor = host?.localName === 'et2-iframe' ? host : frame;
		return anchor.parentElement ? anchor : null;
	}

	/**
	 * If a preview header is partially hidden, this is the handler for clicking the
	 * expand button that shows all the content for that header.
	 * The button must be directly after the widget to be expanded in the template.
	 * The widget to be expended is set in the event data.
	 *
	 * requires: mainWindow, one mail selected for preview
	 *
	 * @param {Event} event
	 * @param {Object} widget
	 * @param {DOMNode} button
	 */
	showAllHeader(event,widget,button) {
		// Show list as a list
		const list = button.previousElementSibling;

		list.classList.toggle('visible');

		// Revert if user clicks elsewhere
		document.body.addEventListener('click', () => {
			list.classList.remove('visible');
		}, {once: true});
	}

	setMailBody(content) {
		const IframeHandle = this.et2.getWidgetById('messageIFRAME');
		IframeHandle.set_value('');
	}

	/**
	 * refreshFolderStatus, function to call to read the counters of a folder and apply them
	 *
	 * @param {string} _nodeID
	 * @param {string} mode
	 * @param {boolean} _refreshGridArea
	 * @param {boolean} _refreshQuotaDisplay
	 *
	 */
	refreshFolderStatus(_nodeID: string, mode: string, _refreshGridArea = true, _refreshQuotaDisplay = true)
	{
		let nodeToRefresh: string | 0 = 0;
		let mode2use = "none";
		if (_nodeID) nodeToRefresh = _nodeID;
		if (mode) {
			if (mode == "forced") {mode2use = mode;}
		}
		try
		{
			// Always refetch - see the matching comment in et2_ready()'s 'mail.index' case for why
			// a cached tree_wdg can point at a stale, detached widget after a client-side template
			// reload.
			this.tree_wdg = this.et2.getWidgetById(this.nm_index+'[foldertree]');

			const activeFolders = this.tree_wdg.getTreeNodeOpenItems(nodeToRefresh,mode2use);
			//alert(activeFolders.join('#,#'));
			this.queueRefreshFolderList((mode=='thisfolderonly'&&nodeToRefresh?[_nodeID]:activeFolders));
			if (_refreshGridArea)
			{
				// maybe to use the mode forced as trigger for grid reload and using the grids own autorefresh
				// would solve the refresh issue more accurately
				//if (mode == "forced") this.refreshMessageGrid();
				this.refreshMessageGrid();
			}
			if (_refreshQuotaDisplay)
			{
				this.refreshQuotaDisplay();
			}
		} catch(e) {
		} // ignore the error; maybe the template is not loaded yet
	}

	/**
	 * refreshQuotaDisplay, function to call to read the quota for the active server
	 *
	 * Tries MailJmap.getQuota() (direct JMAP, no server round-trip at all) first - falls back to
	 * the classic ajax_refreshQuotaDisplay() round-trip only if that declines, which now only
	 * happens for a real JMAP server not advertising the Quota extension (a genuinely different
	 * capability, worth trying via classic IMAP) - an unreachable account gets a "not reachable"
	 * display directly from getQuota() instead of falling back (see its own docblock for why).
	 *
	 * @param {object} _server omitting uses the currently active profile
	 *
	 */
	refreshQuotaDisplay(_server?: any)
	{
		// same "not always set, read it from foldertree" fallback fetchRows()/buildJmapQuery()
		// already use for resolving the currently active profile client-side
		const profileID = String(_server ||
			this.et2?.getWidgetById(this.nm_index + '[foldertree]')?.getValue() ||
			this.egw.preference('ActiveProfileID', 'mail') || '').split('::')[0];

		const classicFallback = () => egw.json('mail.EGroupware\\Mail\\Ui.ajax_refreshQuotaDisplay', [_server]).sendRequest(true);

		if (!profileID)
		{
			classicFallback();
			return;
		}
		this.jmap.getQuota(profileID).then((data) =>
		{
			if (data)
			{
				this.setQuotaDisplay(data);
				return;
			}
			classicFallback();
		});
	}

	/**
	 * setQuotaDisplay, function to call to read the quota for the active server
	 *
	 * @param {object} _data
	 *
	 */
	setQuotaDisplay(_data)
	{
		if (!this.et2 && !this.checkET2()) return;

		const quotabox = this.et2.getWidgetById(this.nm_index+'[quotainpercent]');

		// Check to make sure it's there
		if(quotabox)
		{
			//try to set it via set_value and set label
			quotabox.set_class(_data.data.quotaclass);
			quotabox.set_value(_data.data.quotainpercent);
			quotabox.set_label(_data.data.quota);
			if (_data.quotawarning)
			{
				const self = this;
				const buttons = [
					{label: this.egw.lang("Empty Trash and Junk"), id: "cleanup", class: "ui-priority-primary", default: true, image: "delete"},
					{label: this.egw.lang("Cancel"), id: "cancel", image:'cancelDialog'}
				];
				const server = [{iface:{id: _data.data.profileid+'::'}}];
				Et2Dialog.show_dialog((_button_id) =>
					{
						if (_button_id == "cleanup")
						{
							self.emptySpam(null, server);
							self.emptyTrash(null, server);
						}
						return;
					},
					this.egw.lang("Your remaining quota %1 is too low, you may not be able to send/receive further emails.\n Although cleaning up emails in trash or junk folder might help you to get some free space back.\n If that didn't help, please ask your administrator for more quota.", _data.data.quotafreespace),
					this.egw.lang("Mail cleanup"),
					{}, buttons, Et2Dialog.WARNING_MESSAGE);
			}
		}
	}

	/**
	 * callRefreshVacationNotice, function to call the serverside function to refresh the vacationnotice for the active server
	 *
	 * @param {object} _server
	 *
	 */
	callRefreshVacationNotice(_server?)
	{
		egw.jsonq('EGroupware\\Mail\\Ui::ajax_refreshVacationNotice',[_server]);
	}
	/**
	 * Make sure attachments have all needed data, so they can be found for
	 * HTML5 native dragging
	 *
	 * @param {string} mail_id Mail UID
	 * @param {array} attachments Attachment information.
	 */
	registerForDrag(mail_id, attachments)
	{
		// Put required info in global store
		let data : any = {};
		if (!attachments) return;
		for (let i = 0; i < attachments.length; i++)
		{
			data = attachments[i] || {};
			if(!data.filename || !data.type) continue;

			// Add required info
			data.mime = data.type;
			data.download_url = egw.link('/index.php', {
				menuaction: 'mail.EGroupware\\Mail\\Ui.getAttachment',
				id: mail_id,
				part: data.partID,
				is_winmail: data.winmailFlag
			});
			data.name = data.filename;
		}
	}

	/**
	 * Display helper for dragging attachments
	 *
	 * @param {egwAction} _action
	 * @param {egwActionElement[]} _elems
	 * @returns {DOMNode}
	 */
	dragAttachment(_action, _elems)
	{
		const div = document.createElement("div");
		div.style.position = 'absolute';
		div.style.top = '0px';
		div.style.left = '0px';
		div.style.width = '300px';

		const data = _elems[0].data || {};

		const text = document.createElement('div');
		text.style.left = '30px';
		text.style.position = 'absolute';
		// add filename or number of files for multiple files
		text.textContent = _elems.length > 1 ? _elems.length+' '+this.egw.lang('files') : data.name || '';
		div.append(text);

		// Add notice of Ctrl key, if supported
		if(window.FileReader && 'draggable' in document.createElement('span') &&
			navigator && navigator.userAgent.indexOf('Chrome') >= 0)
		{
			const key = ["Mac68K","MacPPC","MacIntel"].indexOf(window.navigator.platform) < 0 ? 'Ctrl' : 'Command';
			text.insertAdjacentHTML('beforeend', '<br />' + this.egw.lang('Hold %1 to drag files to your computer',key));
		}
		return div;
	}

	/**
	 * refreshVacationNotice, function to call with appropriate data to refresh the vacationnotice for the active server
	 *
	 * @param {object} _data
	 *
	 */
	refreshVacationNotice(_data)
	{
		if (!this.et2 && !this.checkET2()) return;
		if (_data == null)
		{
			this.et2.getWidgetById('mail.index.vacationnotice')?.set_disabled(true);
			this.et2.getWidgetById(this.nm_index+'[vacationnotice]').set_value('');
			this.et2.getWidgetById(this.nm_index+'[vacationrange]').set_value('');
		}
		else
		{
			this.et2.getWidgetById('mail.index.vacationnotice')?.set_disabled(false);
			this.et2.getWidgetById(this.nm_index+'[vacationnotice]').set_value(_data.vacationnotice);
			this.et2.getWidgetById(this.nm_index+'[vacationrange]').set_value(_data.vacationrange);
		}
	}

	/**
	 * Enable or disable the date filter
	 *
	 * If the searchtype (cat_id) is set to something that needs dates, we enable the
	 * header_right template.  Otherwise, it is disabled.
	 *
	 * @param ev : Event|undefined
	 * @param filter : Et2Select cat_id filter
	 */
	searchtypeChange(ev, filter)
	{
		const nm = this.et2.getWidgetById(this.nm_index);
		const dates = this.et2.getWidgetById('mail.index.dates');
		if(nm && filter)
		{
			switch(filter.value)
			{
				case 'bydate':
					if (filter && dates)
					{
						dates.set_disabled(false);
						const filterDrawer = filter.closest('egw-app').filtersDrawer;
						if (ev && filterDrawer && !filterDrawer.open)
						{
							filterDrawer.open = true;
						}
						ev && window.setTimeout(() => dates.getWidgetById('startdate').focus());
					}
					this.callRefreshVacationNotice();
					return true;
				default:
					if (dates)
					{
						dates.set_disabled(true);
					}
					this.callRefreshVacationNotice();
					return true;
			}
		}
		return false;
	}

	/**
	 * refreshFilter2Options, function to call with appropriate data to refresh the filter2 options for the active server
	 *
	 * @param {object} _data
	 *
	 */
	refreshFilter2Options(_data)
	{
		//alert('refreshFilter2Options');
		if (_data == null) return;
		if (!this.et2 && !this.checkET2()) return;

		const filter2 = this.et2.getWidgetById('filter2');
		const current = filter2.value;
		let currentexists=false;
		for (const k in _data)
		{
			if (k==current) currentexists=true;
		}
		if (!currentexists) filter2.set_value('');
		filter2.set_select_options(_data);
	}

	/**
	 * refreshFilterOptions, function to call with appropriate data to refresh the filter options for the active server
	 *
	 * @param {object} _data
	 *
	 */
	refreshFilterOptions(_data)
	{
		//alert('refreshFilterOptions');
		if (_data == null) return;
		if (!this.et2 && !this.checkET2()) return;

		const filter = this.et2.getWidgetById('filter');
		const current = filter.value;
		let currentexists=false;
		for (const k in _data)
		{
			if (k==current) currentexists=true;
		}
		if (!currentexists) filter.set_value('');
		filter.set_select_options(_data);

	}

	/**
	 * Refresh the app-header flag filter's options for the active server, whose colored custom
	 * flags need the server to support arbitrary keywords - called from mail_ui::ajax_refreshFilters()
	 *
	 * @param {Array} _data select-options as mail_ui::flagFilterOptions() builds them
	 */
	refreshFlagFilterOptions(_data)
	{
		if (_data == null) return;
		if (!this.et2 && !this.checkET2()) return;

		const flagFilter = this.et2.getWidgetById('flagFilter');
		if (!flagFilter) return;
		// the option filtered for may not exist on the new server - fall back to "No filter",
		// and let the list drop the now-stale filter with it
		if (!_data.some(option => option.value == flagFilter.value))
		{
			flagFilter.set_value('');
			this.changeNmFilter(null, flagFilter);
		}
		flagFilter.set_select_options(_data);
	}

	/**
	 * refreshCatIdOptions, function to call with appropriate data to refresh the filter options for the active server
	 *
	 * @param {object} _data
	 *
	 */
	refreshCatIdOptions(_data)
	{
		//alert('refreshCatIdOptions');
		if (_data == null) return;
		if (!this.et2 && !this.checkET2()) return;

		const filter = this.et2.getWidgetById('cat_id');
		const current = filter.value;
		let currentexists=false;
		for (const k in _data)
		{
			if (k==current) currentexists=true;
		}
		if (!currentexists) filter.set_value('');
		filter.set_select_options(_data);

	}

	/**
	 * Queues a refreshFolderList request for 500ms. Actually this will just execute the
	 * code after the calling script has finished.
	 *
	 * @param {array} _folders description
	 */
	queueRefreshFolderList(_folders)
	{
		const self = this;
		// The server has nothing to say about the folders of a real JMAP account
		// (FolderHandler::setFolderStatus() returns right away for one), their counters come
		// directly from the JMAP server instead - delayed like the request below, and only if
		// nothing brought them meanwhile: the folder actions this is queued behind usually do
		// (a flag change brings its counters along, switching folders syncs with the new list).
		const queued = Date.now();
		const jmapProfiles = new Set<string>();
		_folders = (_folders || []).filter((folder) =>
		{
			const profileID = String(folder).split('::')[0];
			if (!this.jmap?.countersManaged(profileID)) return true;
			jmapProfiles.add(profileID);
			return false;
		});
		// as jsonq is too fast wrap it to be delayed a bit, to ensure the folder actions
		// are executed last of the queue
		window.setTimeout(() => {
			jmapProfiles.forEach(profileID => this.jmap.requestCounterSync(profileID, queued));
			if (!_folders.length)
			{
				self.unlockTree();
				return;
			}
			egw.jsonq('mail.EGroupware\\Mail\\Ui.ajax_setFolderStatus',[_folders], () =>{self.unlockTree();});
		}, 500);
	}

	/**
	 * The loaded folder-tree nodes of one mail account, by the JMAP Mailbox id they stand for
	 *
	 * What MailJmap.requestCounterSync() needs to put an unread count on the right node. Read
	 * from the tree itself each time, so a renamed, moved or freshly loaded folder is never missed.
	 *
	 * @param profileID
	 * @return JMAP Mailbox id => id of the tree node ("profileID::path")
	 */
	folderNodesByJmapId(profileID: string): Record<string, string>
	{
		const ftree = this.et2?.getWidgetById(this.nm_index+'[foldertree]');
		const nodes: Record<string, string> = {};
		const collect = (items?: any[]) => (items || []).forEach((item) =>
		{
			const id = String(item.value ?? item.id ?? '');
			if (item.jmapId && id.startsWith(profileID+'::'))
			{
				nodes[item.jmapId] = id;
			}
			collect(item.children);
		});
		collect(ftree?.select_options);
		return nodes;
	}

	/**
	 * checkFolderNoSelect - implementation of the checkFolderNoSelect action to control right click options on the tree
	 *
	 * @param {object} action
	 * @param {object} _senders the representation of the tree leaf to be manipulated
	 * @param {object} _currentNode
	 */
	checkFolderNoSelect(action,_senders,_currentNode) {

		// Abort if user selected an un-selectable node
		// Use image over anything else because...?
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		let node;
		if (ftree)
		{
			node = ftree.getNode(_senders[0].id);
		}

		if (node && node?.im0?.indexOf('NoSelect') !== -1)
		{
			//ftree.reSelectItem(_previous);
			return false;
		}

		// Rename/Move/Delete only make sense on a real folder, never a bare account-root node
		// (jmapRenameFolder()/jmapMoveFolder()/jmapDeleteFolder() all reject one too, "an account
		// itself cannot be renamed/moved/deleted here") - without this, those 3 actions stayed
		// enabled for an account root and fell through to their now-removed classic
		// ajax_renameFolder/ajax_MoveFolder/ajax_deleteFolder counterparts (mail_ui no longer has
		// them, see doc/ai/projects/mail-folder-tree-jmap.md). 'add'/'subscribe'/'unsubscribe'/
		// 'foldermanagement' are deliberately excluded - each is a real, supported operation on an
		// account root (adding its first top-level folder, managing the whole account's
		// subscriptions).
		if (['edit', 'move', 'delete'].includes(action.id) && _senders[0].id.indexOf('::') === -1)
		{
			return false;
		}

		return true;
	}

	/**
	 * Check if SpamFolder is enabled on that account
	 *
	 * SpamFolder enabled is stored as data { spamfolder: true/false } on account node.
	 *
	 * @param {object} _action
	 * @param {object} _senders the representation of the tree leaf to be manipulated
	 * @param {object} _currentNode
	 */
	spamfolderEnabled(_action,_senders,_currentNode)
	{
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		const acc_id = _senders[0].id.split('::')[0];
		const node = ftree ? ftree.getNode(acc_id) : null;

		return node && node.data && node.data.spamfolder;
	}


	/**
	 * Check if archiveFolder is enabled on that account
	 *
	 * ArchiveFolder enabled is stored as data { archivefolder: true/false } on account node.
	 *
	 * @param {object} _action
	 * @param {object} _senders the representation of the tree leaf to be manipulated
	 * @param {object} _currentNode
	 */
	archivefolderEnabled(_action,_senders,_currentNode)
	{
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		const acc_id = _currentNode.id.split('::')[2]; // this is operating on mails
		const node = ftree && acc_id ? ftree.getNode(acc_id) : null;

		return node && node.data && node.data.archivefolder;
	}

	/**
	 * Check if Sieve is enabled on that account
	 *
	 * Sieve enabled is stored as data { sieve: true/false } on account node.
	 *
	 * @param {object} _action
	 * @param {object} _senders the representation of the tree leaf to be manipulated
	 * @param {object} _currentNode
	 */
	sieveEnabled(_action,_senders,_currentNode)
	{
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		const acc_id = _senders[0].id.split('::')[0];
		const node = ftree ? ftree.getNode(acc_id) : null;

		return node && node.data && node.data.sieve;
	}

	/**
	 * Check if ACL is enabled on that account
	 *
	 * ACL enabled is stored as data { acl: true/false } on INBOX node.
	 * We also need to check if folder is marked as no-select!
	 *
	 * @param {object} _action
	 * @param {object} _senders the representation of the tree leaf to be manipulated
	 * @param {object} _currentNode
	 */
	aclEnabled(_action,_senders,_currentNode)
	{
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		const inbox = _senders[0].id.split('::')[0]+'::INBOX';
		const node = ftree ? ftree.getNode(inbox) : null;

		return node && node.data && node.data.acl && this.checkFolderNoSelect(_action,_senders,_currentNode);
	}

	/**
	 * doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 2: the "Show as own account"
	 * tree action only ever makes sense on a shared/other-user's own bare owner node
	 * ("profileID::user/<name>", one level below the "Other users" namespace root) - never on
	 * "user" itself, never on a real folder further nested inside a shared account, and never on
	 * one of the viewer's own folders.
	 */
	isBareSharedOwnerNode(_action, _senders) : boolean
	{
		const nodeId = _senders[0]?.id;
		if (typeof nodeId !== "string" || nodeId.indexOf('::') === -1) return false;
		const [, path] = nodeId.split('::', 2);
		return isBareOwnerPath(path);
	}

	/**
	 * setFolderStatus, function to set the status for the visible folders
	 *
	 * @param {array} _status
	 *
	 * type _status =
	 * {'folderId':{displayName:String, unseenCount?:number}}
	 */
	setFolderStatus(_status) {
		if (!this.et2 && !this.checkET2()) return;
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		if (!ftree) return;
		for (const folderId in _status) {
			//ftree.setLabel(folderId,_status[folderId]["displayName"]);
			// display folder-name bold for unseen mails
			if(_status[folderId] ===0 || _status[folderId] ==="0") _status[folderId] = null;
			if(_status[folderId])
			{
				ftree.setClass(folderId, 'unread','+');
			}else if(!_status[folderId] || _status[folderId] ===0 || _status[folderId] ==="0") {
				ftree.setClass(folderId, 'unread','-');
				_status[folderId]=null;
			}
			ftree.set_badge(folderId,_status[folderId]);
			//alert(i +'->'+_status[i]);
		}
	}

	/**
	 * setLeaf, function to set the id and description for the folder given by status key
	 * @param {array} _status status array with the required data (new id, desc, old desc)
	 *		key is the original id of the leaf to change
	 *		multiple sets can be passed to setLeaf
	 */
	setLeaf(_status) {
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
            const selectedNode = ftree.getSelectedItem();
		for (const i in _status)
		{
			// if olddesc is undefined or #skip# then skip the message, as we process subfolders
			if (typeof _status[i]['olddesc'] !== 'undefined' && _status[i]['olddesc'] !== '#skip-user-interaction-message#') this.egw.message(this.egw.lang("Renamed Folder %1 to %2",_status[i]['olddesc'],_status[i]['desc']), 'success');
			ftree.renameItem(i,_status[i]['id'],_status[i]['desc']);
			ftree.setStyle(i, 'font-weight: '+(_status[i]['desc'].match(this._unseen_regexp) ? 'bold' : 'normal'));
			//alert(i +'->'+_status[i]['id']+'+'+_status[i]['desc']);
			if (_status[i]['id']==selectedNode.id)
			{
				const nm = this.et2.getWidgetById(this.nm_index);
				nm.applyFilters({selectedFolder: _status[i]['id']});
			}
		}
	}

	/**
	 * removeLeaf, function to remove the leaf represented by the given ID
	 * @param {array} _status status array with the required data (KEY id, VALUE desc)
	 *		key is the id of the leaf to delete
	 *		multiple sets can be passed to mail_deleteLeaf
	 */
	removeLeaf(_status) {
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		const selectedNode = ftree.getSelectedNode();
		for (const i in _status)
		{
			// if olddesc is undefined or #skip# then skip the message, as we process subfolders
			if (typeof _status[i] !== 'undefined' && _status[i] !== '#skip-user-interaction-message#') this.egw.message(this.egw.lang("Removed Folder %1 ",_status[i]), 'success');
			ftree.deleteItem(i,(selectedNode.id==i));
			const selectedNodeAfter = ftree.getSelectedNode();
			//alert(i +'->'+_status[i]['id']+'+'+_status[i]['desc']);
			if (selectedNodeAfter.id!=selectedNode.id && selectedNode.id==i)
			{
				const nm = this.et2.getWidgetById(this.nm_index);
				nm.applyFilters({selectedFolder: selectedNodeAfter.id});
			}
		}
	}

	/**
	 * reloadNode, function to reload the leaf represented by the given ID
	 * @param {Object.<string,string>|Object.<string,Object}}  _status
	 *		Object with the required data (KEY id, VALUE desc), or ID => {new data}
	 */
	reloadNode(_status) {
		const ftree = this.et2?this.et2.getWidgetById(this.nm_index+'[foldertree]'):null;
		if (!ftree) return;
		const selectedNode = ftree.getSelectedNode();
		for (const i in _status)
		{
			// if olddesc is undefined or #skip# then skip the message, as we process subfolders
			if (typeof _status[i] !== 'undefined' && _status[i] !== '#skip-user-interaction-message#')
			{
				this.egw.message(this.egw.lang((typeof _status[i].parent !== 'undefined' ? "Reloaded Folder %1" : "Reloaded Account %1"),
					(typeof _status[i] == "string" ? _status[i].replace(this._unseen_regexp, '') :
							(_status[i].text ? _status[i].text.replace(this._unseen_regexp, '') : _status[i].id))), 'success');
			}
			ftree.refreshItem(i,typeof _status[i] == "object" ? _status[i] : null);
			if (typeof _status[i] == "string") ftree.setStyle(i, 'font-weight: '+(_status[i].match(this._unseen_regexp) ? 'bold' : 'normal'));
		}

		const selectedNodeAfter = ftree.getSelectedNode();

		// If selected folder changed, refresh nextmatch
		if (selectedNodeAfter != null && selectedNodeAfter.id!=selectedNode.id)
		{
			const nm = this.et2.getWidgetById(this.nm_index);
			nm.applyFilters({selectedFolder: selectedNodeAfter.id});
		}
	}

	/**
	 * refreshMessageGrid, function to call to reread ofthe current folder
	 *
	 * @param {boolean} _isPopup
	 * @param {boolean} _refreshVacationNotice
	 */
	refreshMessageGrid(_isPopup: boolean = false, _refreshVacationNotice: boolean = false)
	{
		let nm: Et2Nextmatch;
		if (_isPopup && !this.isMainWindow)
		{
			nm = MailApp.safeOpener((opener) =>
				(opener as any).etemplate2.getByApplication('mail')[0].widgetContainer.getWidgetById(this.nm_index));
		}
		else
		{
			nm = this.et2.getWidgetById(this.nm_index);
		}
		const dates = this.et2.getWidgetById('mail.index.dates');
		const filter = this.et2.getWidgetById('cat_id');
		if(nm && filter)
		{
			const filters: any = {startdate: null, enddate: null};
			switch(filter.getValue())
			{
				case 'bydate':

					if (filter && dates)
					{
						if (this.et2.getWidgetById('startdate') && this.et2.getWidgetById('startdate').get_value()) filters.startdate = this.et2.getWidgetById('startdate').value;
						if (this.et2.getWidgetById('enddate') && this.et2.getWidgetById('enddate').get_value()) filters.enddate = this.et2.getWidgetById('enddate').value;
					}
			}
			// applyFilters() fetches only if a filter changed - otherwise reload the rows ourselves,
			// every caller asks because the folder's messages changed
			if (nm.applyFilters(filters) === false)
			{
				nm.refresh(null);
			}
		}
		if (_refreshVacationNotice) this.callRefreshVacationNotice();
	}

	/**
	 * getMsg - gets the current Message
	 * @return string
	 */
	getMsg()
	{
		const msg_wdg = this.et2.getWidgetById('msg');
		if (msg_wdg)
		{
			return msg_wdg.value;
		}
		return "";
	}

	/**
	 * setMsg - sets a Message, with the msg container, and controls if the container is enabled/disabled
	 * @param {string} myMsg - the message
	 */
	setMsg(myMsg)
	{
		const msg_wdg = this.et2.getWidgetById('msg');
		if (msg_wdg)
		{
			msg_wdg.set_value(myMsg);
			msg_wdg.set_disabled(myMsg.trim().length==0);
		}
	}

	/**
	 * Delete mails
	 * takes in all arguments
	 * @param _action
	 * @param _elems
	 */
	deleteMessage(_action,_elems)
	{
		this.checkAllSelected(_action,_elems,null,true);
	}

	/**
	 * call Delete mails
	 * takes in all arguments
	 * @param {object} _action
	 * @param {array} _elems
	 * @param {boolean} _allMessagesChecked
	 */
	callDelete(_action,_elems,_allMessagesChecked)
	{
		let calledFromPopup = false;
		if (typeof _allMessagesChecked == 'undefined') _allMessagesChecked=false;
		if (typeof _elems == 'undefined' || _elems.length==0)
		{
			calledFromPopup = true;
			if (this.et2.getArrayMgr("content").getEntry('mail_id'))
			{
				_elems = [];
				_elems.push({id:this.et2.getArrayMgr("content").getEntry('mail_id') || ''});
			}
			if ((typeof _elems == 'undefined' || _elems.length==0) && this.isMainWindow)
			{
				if (this.currentlyFocussed)
				{
					_elems = [];
					_elems.push({id:this.currentlyFocussed});
				}
			}
		}
		const msg = this.getFormData(_elems);
		msg['all'] = _allMessagesChecked;
		if (msg['all']=='cancel') return false;
		if (msg['all']) msg['activeFilters'] = this.getActiveFilters(_action);
		//alert(_action.id+','+ msg);
		this.deleteMessages(msg,'no',calledFromPopup);
		if (calledFromPopup && this.isMainWindow==false)
		{
			egw(window).close();
		}
		else if (typeof this.et2_view!='undefined' && typeof (this.et2_view as any).close == 'function')
		{
			(this.et2_view as any).close();
		}
	}

	/**
	 * function to find (and reduce) unseen count from folder-name
	 *
	 * @param rowId row of the message just read. For a real JMAP account its own folder is
	 *	reduced, which is not the selected one for a search over all folders - and the real
	 *	counter follows right after the message got flagged (MailJmap.requestCounterSync()).
	 */
	reduceCounterWithoutServerRoundtrip(rowId?: string)
	{
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		let _foldernode = ftree?.getSelectedItem();
		try
		{
			const reference = rowId ? this.jmap.messageReference(rowId) : null;
			const node = reference && this.jmap.countersManaged(reference.profileID) ?
				this.folderNodesByJmapId(reference.profileID)[reference.mailboxId] : null;
			_foldernode = node && ftree.getNode(node) || _foldernode;
		}
		catch (e) { /* not a row we know the folder of: the selected one it is */ }
		const counter = _foldernode?.badge;
		let icounter = 0;
		if (counter) icounter = parseInt(counter);
		if (icounter>0)
		{
			let newcounter = icounter - 1;
			if (newcounter === 0)
			{
				newcounter = null;
				ftree.setClass(_foldernode.value, 'unread','-');
			}
			ftree.set_badge(_foldernode.value, newcounter?.toString());
		}
	}

	/**
	 * Regular expression to find (and remove) unseen count from folder-name
	 */
	_unseen_regexp = / \([0-9]+\)$/;

	/**
	 * splitRowId
	 *
	 * @param {string} _rowID
	 *
	 */
	splitRowId(_rowID)
	{
		const res = _rowID.split('::');
		// as a rowID is perceeded by app::, should be mail!
		if (res.length==4 && !isNaN(parseInt(res[0])))
		{
			// we have an own created rowID; prepend app=mail
			res.unshift('mail');
		}
		return res;
	}

	/**
	 * Delete mails - actually calls the backend function for deletion
	 *
	 * Most other apps we tell the server directly, then refresh() tells the nextmatch to remove the rows.  Nextmatch
	 * then removes the rows & selects the next row for focus.  In mail we tell the nextmatch to remove the rows
	 * immediately and keep track of the rows above & below the deleted row(s), not setting focus to a new row.
	 * Then tell the server, and if the user presses up or down arrow in the next 10s, we focus the above or below row.
	 * Mail keeps its delayed-arrow selection behaviour via the nextmatch delete event.
	 *
	 * @param {string} _msg - message list
	 * @param {object} _action - optional action
	 * @param {object} _calledFromPopup
	 */
	/**
	 * Shared catch handler for every mail_tryJmapXxx() fast-path wrapper: a JmapUserError means
	 * JMAP was actually reached and gave a definitive answer (a real ["error",...] response, or a
	 * Mailbox/set|Email/set per-item SetError) - rethrown rather than also attempting the classic
	 * fallback, which would very likely fail the same way for the same reason. Any other caught
	 * value (network failure, ineligible account) keeps today's silent-fallback behaviour
	 * unchanged - falls back to the classic ajax call, whose own success/failure is what the
	 * returned promise now settles with.
	 *
	 * Deliberately shows no message and touches no UI itself - every caller optimistically
	 * changes something before firing the request that ends up here, so only the caller knows
	 * what needs reconciling on failure. Callers must catch the promise this feeds into, show
	 * the resulting error (e.message for a JmapUserError, a generic one otherwise), and reconcile
	 * their own optimistic change - this used to just swallow the error via a "silently keep the
	 * optimistic UI change" default, leaving the UI showing something that was never actually
	 * confirmed server-side.
	 *
	 * @param e the caught rejection
	 * @param fallback the classic ajax call to run when e is NOT a JmapUserError
	 */
	private handleJmapError(e : any, fallback : () => any) : any
	{
		// compares by name, not `instanceof` - this.jmap may be a popup's OPENER's own instance
		// (see MailApp.jmap's own docblock), so an error it throws can be an instance of a
		// DIFFERENT window's separately-loaded JmapUserError class, which `instanceof` would
		// never match even for a real one (same pitfall as feedback_cross_realm_instanceof)
		if (e?.constructor?.name === 'JmapUserError')
		{
			throw e;
		}
		// JmapUnsupportedOperationError (eg. every cross-account copy/move) is an expected,
		// by-design fallback signal, not a real failure - see its own docblock (jmap.ts) for why
		// this must stay quiet instead of console.error()ing what's actually normal behaviour
		if (e?.constructor?.name !== 'JmapUnsupportedOperationError')
		{
			console.error('MailApp: JMAP action failed, falling back to classic', e);
		}
		return fallback();
	}

	/**
	 * Try the fast client-side JMAP delete path - MailJmap.deleteMessages() for an explicit
	 * selection, or deleteAllMatching() for "select all matching the current filter". Returns null
	 * if not applicable at all (caller falls back to the unchanged ajax_deleteMessages() call
	 * directly); otherwise a Promise that either succeeds via JMAP or, on any failure, falls back
	 * to that same classic call internally - so the caller can treat the return value uniformly
	 * (e.g. .finally()) either way.
	 */
	private tryJmapDelete(_msg : any, _action : any) : Promise<any> | null
	{
		const mode : 'trash' | 'destroy' = _action === 'remove_immediately' ? 'destroy' :
			_action === 'move_to_trash' ? 'trash' :
			(this.egw.preference('deleteOptions', 'mail') === 'remove_immediately' ? 'destroy' : 'trash');
		const fallback = () => egw.json('mail.EGroupware\\Mail\\Ui.ajax_deleteMessages',
			[_msg, (typeof _action == 'undefined' ? 'no' : _action)]).sendRequest(true);

		if (_msg['all'])
		{
			return this.jmap.deleteAllMatching(this.buildJmapQuery(_msg), mode)
				.catch((e) => this.handleJmapError(e, fallback));
		}
		if (!Array.isArray(_msg['msg']) || !_msg['msg'].length)
		{
			return null;
		}
		// doc/ai/projects/mail-threaded-view.md, "Bulk actions on collapsed thread rows" - a
		// same-tick no-op today (nothing selected is ever a thread row while
		// ProfileHandler::THREADING_ENABLED is false), so this changes no current behaviour.
		return this.jmap.expandThreadRowIds(_msg['msg']).then((expandedIds) =>
		{
			const references = expandedIds.map((id : string) => this.jmap.messageReference(id));
			return this.jmap.deleteMessages(references, mode);
		}).catch((e) => this.handleJmapError(e, fallback));
	}

	deleteMessages(_msg,_action,_calledFromPopup?)
	{
		let message, ftree, _foldernode, displayname;
		if (_calledFromPopup)
		{
			// getting reference back to the main window
			//window.egw is global (main) egw
			//.window is the global main wiondow
			//.app.mail is the main mail app
			//.et2 is its etemplate containing the nextmatch and the folder tree
			//et2 of the mail app taken from the global window variables of the global egw
			ftree = window?.egw?.window?.app?.mail?.et2?.getWidgetById(this.nm_index + '[foldertree]');
		} else
		{
			ftree = this.et2.getWidgetById(this.nm_index + '[foldertree]');
		}
		if (ftree)
		{
                _foldernode = ftree.getSelectedItem();

                displayname = _foldernode.label.replace(this._unseen_regexp, '');
            } else {
			message = this.splitRowId(_msg['msg'][0]);
			if (message[3]) _foldernode = displayname = atob(message[3]);
		}
		// Mail only selects an adjacent row after the user's next arrow key.
		const nm = _calledFromPopup ?
			window?.egw?.window?.app?.mail?.et2?.getWidgetById(this.nm_index) :
			this.et2.getWidgetById(this.nm_index);
		// Optimistic client-side removal, for "select all matching filter" too, not just an
		// explicit selection - _msg["msg"] already holds every row id that was actually checked
		// (getFormData(), same array either way; "select all" checks every currently-loaded row).
		// A real server-side "delete all" (mode='trash') never happens synchronously - Imap::
		// emailSet() queues the actual IMAP move via queueDeferredWork(), which only runs AFTER
		// the JMAP response is already sent (mail/jmap.php's own fastcgi_finish_request() then
		// JmapImap::runDeferredWork()) - so re-querying the folder right after a "success" response
		// (the old this.egw.refresh() call below) is a race this side can never win: the deferred
		// move hasn't necessarily run yet, and the re-query would show the same rows as still
		// there (found live 2026-09-07, ralf: "deleting all drafts... seems to do nothing" - the
		// delete itself deferred-ran fine moments later, this refresh's own re-query just fired too
		// early and clobbered the optimistic removal with stale data).
		this.refresh(nm, _msg["msg"], Et2DatagridUpdateTypes.DELETE);

		// Tell server - fast client-side JMAP path for the common case (explicit selection, not
		// "select all matching the current filter"), falling back to the classic ajax call
		// unchanged for anything else. Reconciles the optimistic removal above on failure either
		// way (below) - a message that was never actually deleted server-side must come back,
		// not silently vanish until the next reload reveals it.
		Promise.resolve(this.tryJmapDelete(_msg, _action) ??
			egw.json('mail.EGroupware\\Mail\\Ui.ajax_deleteMessages', [_msg, (typeof _action == 'undefined' ? 'no' : _action)]).sendRequest(true))
			.then(() =>
			{
				this.egw.message(this.egw.lang("deleted %1 messages in %2", (_msg['all'] ? egw.lang('all') : _msg['msg'].length), (displayname ? displayname : egw.lang('current Folder'))), 'success');
			})
			.catch((e) =>
			{
				this.egw.message(e?.message || this.egw.lang('Failed to delete messages'), 'error');
				nm.refresh();
			});
	}

	/**
	 * Delete mails show result - called from the backend function for display of deletionmessages
	 * takes in all arguments
	 * @param _msg - message list
	 */
	deleteMessagesShowResult(_msg)
	{
		// Update list

		//this.egw.message(_msg['egw_message']);
		if (_msg['all'])
		{
			this.egw.refresh(_msg['egw_message'],'mail');
		}
		else
		{
			for (let i = 0; i < _msg['msg'].length; i++)
			{
				this.egw.refresh(_msg['egw_message'], 'mail', _msg['msg'][i].replace(/mail::/, ''), 'delete');
			}
		}
	}

	/**
	 * retry to Delete mails
	 * @param responseObject ->
	 * 	 reason - reason to report
	 * 	 messageList
	 */
	retryForcedDelete(responseObject)
	{
		// Start a full list refresh to show current data
		const nm = this.et2.getWidgetById('nm');
		nm?.refresh();

		const reason = responseObject['response'];
		const messageList = responseObject['messageList'];
		if (confirm(reason))
		{
			this.deleteMessages(messageList,'remove_immediately');
		}
		else
		{
			this.egw.message(this.egw.lang('canceled deletion due to user interaction'), 'success');
		}
		this.refreshMessageGrid();
		this.preview();
	}

	/**
	 * UnDelete mailMessages
	 *
	 * @param _messageList
	 */
	undeleteMessages(_messageList) {
	// setting class of row, the old style
	}

	/**
	 * Try the fast client-side JMAP path (MailJmap.purgeFolder()) for "empty junk"/"empty trash" -
	 * always applicable (no "select all"/single-selection distinction, it's a whole-folder purge),
	 * but purgeFolder() throws if the profile has no junk/trash folder configured, or on any JMAP
	 * failure - either way this falls back to the given classic ajax call unchanged, which has its
	 * own completion callback (unlockTree()) already - not duplicated here. On success, replicates
	 * the two client-visible effects the classic call's server response used to push: clear the
	 * folder-tree badge (setFolderStatus - the folder is now empty) and, if the purged folder
	 * is the one currently displayed, refresh the grid (classic path's conditional egw.refresh()).
	 */
	private tryJmapPurgeFolder(profileID : string, which : 'trash' | 'junk', clickedFolderId : string | null, selectedFolder : string,
		onSuccess : () => void, fallback : () => Promise<any>) : Promise<any>
	{
		return this.jmap.purgeFolder(profileID, which, clickedFolderId).then((purgedFolder) =>
		{
			this.setFolderStatus({[purgedFolder]: 0});
			if (purgedFolder === selectedFolder)
			{
				this.refreshMessageGrid();
			}
			onSuccess();
		}, (e) => this.handleJmapError(e, fallback));
	}

	/**
	 * emptySpam
	 *
	 * @param {object} action
	 * @param {object} _senders
	 */
	emptySpam(action,_senders) {
		// ticket #128801: the clicked node's OWN folder id (everything after the first "::") -
		// when it's a mail:share-shared account's own tree branch, this is what lets
		// tryJmapPurgeFolder()/purgeFolder() (and, server-side, ajax_emptySpam()) resolve THAT
		// account's own Junk mailbox instead of always purging the viewer's personal one (the
		// bug: this was previously discarded entirely by the old `_senders[0].id.split('::')`,
		// keeping only the bare profileID in server[0])
		const nodeId = _senders[0].id;
		const sepIdx = nodeId.indexOf('::');
		const server = [sepIdx === -1 ? nodeId : nodeId.substring(0, sepIdx)];
		const clickedFolderId = sepIdx === -1 ? null : nodeId.substring(sepIdx + 2);
		const activeFilters = this.getActiveFilters();
		const self = this;

		this.jmap.invalidateQuota(server[0]);
		this.egw.message(this.egw.lang('empty junk'), 'success');
		const classicEmptySpam = () => egw.json('mail.EGroupware\\Mail\\Ui.ajax_emptySpam',
			[server[0], activeFilters['selectedFolder']? activeFilters['selectedFolder']:null, clickedFolderId],
			() =>{self.unlockTree();}).sendRequest(true);
		this.tryJmapPurgeFolder(server[0], 'junk', clickedFolderId, activeFilters['selectedFolder'], () => self.unlockTree(), classicEmptySpam)
			.catch((e) => this.egw.message(e?.message || this.egw.lang('Failed to empty junk'), 'error'));

		// Directly delete any trash cache for selected server
		if(window.localStorage)
		{
			for(let i = 0; i < window.localStorage.length; i++)
			{
				const key = window.localStorage.key(i);

				// Find directly by what the key would look like
				if(key.indexOf('cached_fetch_mail::{"selectedFolder":"'+server[0]+'::') == 0 &&
					key.toLowerCase().indexOf(egw.lang('junk').toLowerCase()) > 0)
				{
					window.localStorage.removeItem(key);
				}
			}
		}
	}

	/**
	 * emptyTrash
	 *
	 * @param {object} action
	 * @param {object} _senders
	 */
	emptyTrash(action,_senders) {
		// see emptySpam()'s identical comment (ticket #128801)
		const nodeId = _senders[0].id;
		const sepIdx = nodeId.indexOf('::');
		const server = [sepIdx === -1 ? nodeId : nodeId.substring(0, sepIdx)];
		const clickedFolderId = sepIdx === -1 ? null : nodeId.substring(sepIdx + 2);
		const activeFilters = this.getActiveFilters();
		const self = this;

		this.jmap.invalidateQuota(server[0]);
		this.egw.message(this.egw.lang('empty trash'), 'success');
		const classicEmptyTrash = () => egw.json('mail.EGroupware\\Mail\\Ui.ajax_emptyTrash',
			[server[0], activeFilters['selectedFolder']? activeFilters['selectedFolder']:null, clickedFolderId],
			() =>{self.unlockTree();}).sendRequest(true);
		this.tryJmapPurgeFolder(server[0], 'trash', clickedFolderId, activeFilters['selectedFolder'], () => self.unlockTree(), classicEmptyTrash)
			.catch((e) => this.egw.message(e?.message || this.egw.lang('Failed to empty trash'), 'error'));

		// Directly delete any trash cache for selected server
		if(window.localStorage)
		{
			for(let i = 0; i < window.localStorage.length; i++)
			{
				const key = window.localStorage.key(i);

				// Find directly by what the key would look like
				if(key.indexOf('cached_fetch_mail::{"selectedFolder":"'+server[0]+'::') == 0 &&
					key.toLowerCase().indexOf(egw.lang('trash').toLowerCase()) > 0)
				{
					window.localStorage.removeItem(key);
				}
			}
		}
	}

	/**
	 * changeProfile
	 *
	 * @param {string} folder the ID of the selected Node -> should be an integer
	 * @param {object} _widget handle to the tree widget
	 * @param {boolean} getFolders Flag to indicate that the profile needs the mail
	 *		folders.  False means they're already loaded in the tree, and we don't need
	 *		them again
	 */
	/**
	 * @param folder bare account id (eg. "42") to switch to
	 * @param _widget foldertree widget
	 * @param getFolders
	 * @param _targetFolder the tree-node id to select once the switch is done - defaults to this
	 *  account's INBOX, but a direct click on a *specific* folder of a not-yet-active account
	 *  (see changeFolder()'s own caller of this method) should land there, not always on INBOX -
	 *  otherwise both the actually-clicked folder (selected client-side before this async call
	 *  even started) and INBOX (selected below once the switch completes) end up shown as
	 *  selected simultaneously (confirmed live 2026-08-26).
	 */
	changeProfile(folder,_widget, getFolders, _targetFolder?: string) {
		if(typeof getFolders == 'undefined')
		{
			getFolders = true;
		}
		if (!_targetFolder)
		{
			_targetFolder = folder+"::INBOX";
		}
	//	alert(folder);
		this.egw.message(this.egw.lang('Connect to Profile %1',_widget.getSelectedLabel().replace(this._unseen_regexp, '')), 'success');

		// Update the client's own cached 'ActiveProfileID' preference immediately, locally -
		// ajax_changeProfile() below (-> storeActiveProfileIDToPref()) persists the same value
		// server-side on its own, but never refreshes THIS client's preference cache in any way;
		// composeMessage()'s own egw.preference('ActiveProfileID','mail') read (and several others,
		// see its own comment) stayed stale until the next full page load - ticket #125971 (Birgit,
		// relaying a customer): switching accounts then immediately composing a NEW message used
		// the PREVIOUS account's identity, "lags behind by one". The client already knows exactly
		// which account it's switching to (this method's own `folder` param) - no need to wait for
		// the server to tell it back. set_preferences() (plural), unlike set_preference()
		// (singular), makes no server call at all - purely a local cache replace, so no redundant
		// round-trip alongside the one just below.
		this.egw.set_preferences({...this.egw.preference('*', 'mail'), ActiveProfileID: folder}, 'mail');

		//Open unloaded tree to get loaded
            _widget.getSelectedNode().expanded = true;

		this.lockTree();
		egw.json('EGroupware\\Mail\\Ui::ajax_changeProfile',[folder, getFolders, this.et2.getInstanceManager().etemplate_exec_id], () => {
			this.unlockTree();
		})
			.sendRequest(true);
            _widget.finishedLazyLoading().then (() => {
                // pass "folder" (not "") as _previous - the profile switch already happened
                // above, this call is only to select+apply _targetFolder, not to trigger another
                // one. An empty-string _previous doesn't count as "same account" (''.split('::')
                // is [''], which never equals server[0]), so changeFolder()'s own cross-account
                // check would otherwise see it as yet another account change and recurse into
                // changeProfile() again - infinite loop (confirmed live 2026-08-26).
                this.changeFolder(_targetFolder, _widget, folder);
                _widget.reSelectItem(_targetFolder)
            });

		return true;
	}

	/**
	 * changeFolder
	 * @param {string} _folder the ID of the selected Node
         * @param {Et2Tree} _widget handle to the tree widget
	 * @param {string} _previous - Previously selected node ID
	 */
	changeFolder(_folder,_widget, _previous) {

		// to reset iframes to the normal status
		this.loadIframe();

		// reset nm action selection, seems actions system accumulate selected items
		// and that leads to corruption for selected all actions
		(this.et2.getWidgetById(this.nm_index) as Et2Nextmatch).clearSelection();

		// Abort if user selected an un-selectable node (a namespace root like "user"/"shared" -
		// a structural navigation doorway, not a real mailbox). The JMAP-native tree
		// (folderTree.ts) signals this via node.data.noSelect; classic mail_tree.inc.php's
		// server-rendered initial tree instead uses a dedicated NoSelect icon - check both, since
		// either tree can be what's currently selected.
		const selectedItem = _widget.getSelectedItem();
		const img = selectedItem?.im0 ?? "";
		if (img.indexOf('NoSelect') !== -1 || (selectedItem?.data as {noSelect?: boolean})?.noSelect)
		{
			_widget.reSelectItem(_previous);
			return;
		}

		// check for mobile framework and close the sidebox/-bar
		if (typeof framework.toggleMenu === 'function')
		{
			framework.toggleMenu('on');
		}

		// Check if this is a top level node and
		// change profile if server has changed
		const server = _folder.split('::');
		const previousServer = _previous?.split('::');
		const profile_selected = (_folder.indexOf('::') === -1);
		// Account changed - switch profile first, regardless of whether the clicked node is the
		// bare account itself or a specific folder under it. A direct click on eg. "42::INBOX"
		// while a different account was active must still trigger the profile switch - previously
		// gated behind "&& profile_selected", so a direct cross-account folder click silently
		// skipped mail_ui::ajax_changeProfile()/storeActiveProfileIDToPref(): the row list still
		// showed the right folder (via applyFilters() below), but ActiveProfileID never persisted,
		// so a reload reverted to the previous account.
		if (!previousServer || server[0] != previousServer[0])
		{
			// changeProfile triggers a refresh, no need to do any more - pass the actually-clicked
			// folder along (unless a bare account node was clicked) so it lands there instead of
			// always reopening INBOX, see changeProfile()'s own docblock for why that matters.
			return this.changeProfile(server[0],_widget, _widget.getSelectedNode().childsCount == 0,
				profile_selected ? undefined : _folder);
		}

		// Apply new selected folder to list, which updates data
		const nm = _widget.getRoot().getWidgetById(this.nm_index);
		if(nm)
		{
			this.lockTree();
			// Et2Nextmatch.applyFilters({selectedFolder: _folder}) is a no-op whenever _folder is
			// already the active one (its own "changed" diff sees nothing to do, and returns
			// without refreshing at all) - clicking the SAME already-selected folder again is a
			// deliberate "manual refresh" gesture users rely on, though, so force applyFilters()'s
			// own no-args "hard reload" form (see its own isHardReload handling) instead of the
			// normal filter-diff call in that one case (found live 2026-09-18, ralf: "clicking on
			// the current folder in the tree no longer refreshes the view (as it did before)").
			//
			// Compared against nm's own activeFilters.selectedFolder (the exact value applyFilters()
			// itself diffs against), NOT the tree widget's own `_previous` click param - found live
			// 2026-09-18 (ralf: still not reloading after the first attempt) that `_previous` is
			// unreliable for exactly this case: it comes from Et2Tree's `_previousOption`, which is
			// only ever updated inside its own `sl-selection-change` listener - and Shoelace's
			// SlTree.selectItem() only emits that event when the selection SET actually changes
			// (`nextSelection` differs from `previousSelection`). Re-clicking an already-selected
			// single-select leaf changes nothing, so that event never fires, `_previousOption` stays
			// whatever it was from the LAST genuine selection change (the folder visited BEFORE the
			// current one, not the current one itself), and `_folder === _previous` was false even
			// though the user really did re-click the active folder.
			if (_folder === nm.activeFilters?.selectedFolder)
			{
				nm.applyFilters();
			}
			else
			{
				// Another folder's rows: the previous folder's active row must not survive the reload,
				// or its frame reappears on an unselected mail when you come back to that folder
				nm.clearActiveRow();
				nm.applyFilters({'selectedFolder': _folder});
			}
		}

		// Remember this as the last-used folder for this profile, so mail reopens here next time
		const [profileID, folderName] = _folder.split('::');
		if (profileID && folderName) this.egw.set_preference('mail', profileID + '_LastFolder', folderName);

		// Get nice folder name for message, if selected is not a profile
		if(!profile_selected)
		{
			const displayname = _widget.getSelectedLabel();
			const myMsg = (displayname?displayname:_folder).replace(this._unseen_regexp, '')+' '+this.egw.lang('selected');
			this.egw.message(myMsg, 'success');
		}

		// Update non-grid
		this.refreshFolderStatus(_folder,'forced',false,false);
		this.refreshQuotaDisplay(server[0]);
		this.preview();
		this.callRefreshVacationNotice(server[0]);
	}

	/**
	 * checkAllSelected
	 *
	 * @param _action
	 * @param _elems
	 * @param _target
	 * @param _confirm
	 */
	checkAllSelected(_action, _elems, _target, _confirm)
	{
		if (typeof _confirm == 'undefined') _confirm = false;
		const that = this;
		// doc/ai/projects/mail-threaded-view.md, "Bulk actions on collapsed thread rows" - ralf's
		// decision: a selected thread row (see emails2threadRow() in jmap.ts) applies to every one
		// of its member messages, and always gets this same "are you sure" treatment, even when
		// only one (thread) row is checked. Same-tick no-op today: expandedSelectionCount() only
		// ever differs from _elems.length once a thread row (thread_count > 1) is actually
		// selectable, which needs ProfileHandler::THREADING_ENABLED - false right now.
		const expandedCount = this.expandedSelectionCount(_elems);
		if (_confirm && expandedCount > _elems.length)
		{
			return Et2Dialog.show_dialog((_button_id) =>
			{
				if (_button_id === Et2Dialog.YES_BUTTON)
				{
					that.lockTree();
					that.dispatchMailAction(_action, _elems, _target, false);
				}
			}, this.egw.lang('This action affects every message in the selected thread(s) - %1 messages in total. Continue?', expandedCount),
				this.egw.lang('Confirm'), {}, Et2Dialog.BUTTONS_YES_NO, Et2Dialog.WARNING_MESSAGE);
		}
		// we can NOT query global object manager for this.nm_index="nm", as we might not get the one from mail,
		// if other tabs are open, we have to query for obj_manager for "mail" and then it's child with id "nm"
		const obj_manager = egw_getObjectManager(this.appname).getObjectById(this.nm_index);
		const tree = this.et2.getWidgetById('nm[foldertree]');
		let rvMain = false;
		if ((obj_manager && _elems.length>1 && obj_manager.getAllSelected() && !_action.paste) || _action.id=='readall')
		{
			try {
				let splitedID = [];
				let mailbox = '';
				// Avoid possibly doing select all action on not desired mailbox e.g. INBOX
				for (let n=0;n<_elems.length;n++)
				{
					splitedID = _elems[n].id.split("::");
					// find the mailbox from the constructed rowID, sometimes the rowID may not contain the app name
					mailbox = splitedID.length == 4?atob(splitedID[2]):atob(splitedID[3]);
					// drop the action if there's a mixedup mailbox found in the selected messages
					if (mailbox != tree.getSelectedNode().id.split("::")[1]) return;
				}
			}catch(e)
			{
				// continue
			}


			if (_confirm)
			{
				const buttons = [
					{label: this.egw.lang("Yes"), id: "all", "class": "ui-priority-primary", "default": true, image: 'check'},
					{label: this.egw.lang("Cancel"), id: "cancel", image: 'cancelDialog'},
				];
				let messageToDisplay = '';
				// label1-5/customFlag1-5 just pick a human-readable name for the shared
				// "toggle flag/label" confirmation below - not used for any other case.
				const labelNames = {
					label1: "important", label2: "job", label3: "personal", label4: "to do", label5: "later",
					customFlag1: "red", customFlag2: "orange", customFlag3: "green", customFlag4: "blue", customFlag5: "purple"
				};
				const actionlabel = labelNames[_action.id] ?? _action.id;
				switch (_action.id)
				{
					case "readall":
						messageToDisplay = this.egw.lang("Do you really want to mark ALL messages as read in the current folder?")+" ";
						break;
					case "unlabel":
						messageToDisplay = this.egw.lang("Do you really want to remove ALL labels from ALL messages in the current folder?")+" ";
						break;
					case "label1":
					case "label2":
					case "label3":
					case "label4":
					case "label5":
					case "customFlag1":
					case "customFlag2":
					case "customFlag3":
					case "customFlag4":
					case "customFlag5":
					case "flagged":
					case "read":
					case "undelete":
						messageToDisplay = this.egw.lang("Do you really want to toggle flag %1 for ALL messages in the current view?",this.egw.lang(actionlabel))+" ";
						if (_action.id.substr(0,5)=='label') messageToDisplay = this.egw.lang("Do you really want to toggle label %1 for ALL messages in the current view?",this.egw.lang(actionlabel))+" ";
						break;
					default:
						if (this.isCustomLabel(_action.id))
						{
							messageToDisplay = this.egw.lang(
								"Do you really want to toggle label %1 for ALL messages in the current view?",
								_action.caption
							) + " ";
							break;
						}
						let type = null;
						if (_action.id.substr(0,4)=='move' || _action.id === "drop_move_mail")
						{
							type = 'Move';
						}
						if (_action.id.substr(0,4)=='copy' || _action.id === "drop_copy_mail")
						{
							type = 'Copy';
						}
						messageToDisplay = this.egw.lang("Do you really want to apply %1 to ALL messages in the current view?",this.egw.lang(type?type:_action.id))+" ";
				}
				return Et2Dialog.show_dialog((_button_id) =>
				{
					let rv : boolean | string = false;
					switch (_button_id)
					{
						case "all":
							rv = true;
							break;
						case "cancel":
							rv = 'cancel';
					}
					if (rv != "cancel")
					{
						that.lockTree();
					}
					that.dispatchMailAction(_action, _elems, _target, rv);
				}, messageToDisplay, this.egw.lang("Confirm"), null, buttons);
			}
			else
			{
				rvMain = true;
			}
		}
		this.dispatchMailAction(_action, _elems, _target, rvMain);
	}

	/**
	 * Shared bulk-action dispatch for checkAllSelected()'s three call paths (the "select all
	 * matching filter" dialog's Yes callback, the new thread-expansion confirmation dialog's Yes
	 * callback, and the plain no-confirmation-needed fallthrough) - extracted so the same routing
	 * logic isn't triplicated once the thread-confirmation dialog needed it too.
	 *
	 * @param rv false for a plain bounded selection, true for "apply to everything matching the
	 *  current filter" (see callDelete()/callMove()/callCopy()/callFlagMessages()'s own
	 *  "_allMessagesChecked" parameter) - or the string 'cancel' from the "select all matching"
	 *  dialog's Cancel button, passed through unchanged exactly as this always did before this
	 *  method existed as its own thing (not touched/fixed here, out of scope)
	 */
	private dispatchMailAction(_action, _elems, _target, rv : boolean | string)
	{
		switch (_action.id)
		{
			case "delete":
				//If in main Window (nm view) and we have no selection, do not try to
				// delete anything - except while the mobile message view is open (et2_view),
				// where the message it shows is the target and there is no list selection at
				// all: a single tap runs the "open" action without selecting the row.
				// callDelete() resolves that message from currentlyFocussed and closes the view.
				if (!this.egw.is_popup() && typeof this.et2_view == 'undefined'
					&& _elems.length === 0 && !_elems.all
					&& !this.nm?.getSelection()?.all && this.nm?.getSelection()?.ids?.length === 0)
				{
					egw.debug('warn',"Tried to delete a mail when no mail was selected. NoOp!")
					break
				}
				this.callDelete(_action, _elems, rv);
				break;
			case "readall":
			case "unlabel":
			case "label1":
			case "label2":
			case "label3":
			case "label4":
			case "label5":
			case "customFlag1":
			case "customFlag2":
			case "customFlag3":
			case "customFlag4":
			case "customFlag5":
			case "flagged":
			case "read":
			case "undelete":
				this.callFlagMessages(_action, _elems, rv);
				break;
			case "drop_move_mail":
				this.callMove(_action, _elems, _target, rv);
				break;
			case "drop_copy_mail":
				this.callCopy(_action, _elems, _target, rv);
				break;
			default:
				if (this.isCustomLabel(_action.id))
				{
					this.callFlagMessages(_action, _elems, rv);
				}
				else if (_action.id.substr(0, 4) == 'move')
				{
					this.callMove(_action, _elems, _target, rv);
				}
				else if (_action.id.substr(0, 4) == 'copy')
				{
					this.callCopy(_action, _elems, _target, rv);
				}
		}
	}

	/**
	 * Sum how many real messages a selection represents once every thread-parent row (see
	 * emails2threadRow() in jmap.ts) is expanded to its cached member count - equal to
	 * _elems.length whenever nothing selected is a thread row, i.e. always today, while
	 * ProfileHandler::THREADING_ENABLED is false. Reads thread_count directly off each row's
	 * already-loaded egw.data cache entry - no JMAP round trip needed just to count, unlike the
	 * actual expansion (MailJmap.expandThreadRowIds()) used right before the JMAP call itself.
	 */
	private expandedSelectionCount(_elems : any[]) : number
	{
		return (_elems || []).reduce((sum : number, elem : any) =>
		{
			const rowData = egw.dataGetUIDdata(elem?.id)?.data;
			return sum + (rowData?.is_parent ? (rowData.thread_count || 1) : 1);
		}, 0);
	}

	/**
	 * doActionCall
	 *
	 * @param _action
	 * @param _elems
	 */
	doActionCall(_action, _elems)
	{
	}

	/**
	 * getActiveFilters
	 *
	 * @param _action
	 * @return mixed boolean/activeFilters object
	 */
	getActiveFilters(_action?)
	{
		// we can NOT query global object manager for this.nm_index="nm", as we might not get the one from mail,
		// if other tabs are open, we have to query for obj_manager for "mail" and then it's child with id "nm"
		const obj_manager = egw_getObjectManager(this.appname).getObjectById(this.nm_index);
		if (obj_manager && obj_manager.manager && obj_manager.manager.data && obj_manager.manager.data.nextmatch && obj_manager.manager.data.nextmatch.activeFilters)
		{
			const af = obj_manager.manager.data.nextmatch.activeFilters;
			// merge startdate and enddate into the active filters (if set)
			['startdate','enddate'].forEach((date) => {
				if (this.et2.getWidgetById(date)?.value)
				{
					af[date] = this.et2.getWidgetById(date).value.split('T')[0];
				}
			});
			return af;
		}
		return false;
	}

	/**
	 * Flag mail as 'read', 'unread', 'flagged' or 'unflagged'
	 *
	 * @param _action _action.id is 'read', 'unread', 'flagged' or 'unflagged'
	 * @param _elems
	 */
	flag(_action, _elems)
	{
		this.checkAllSelected(_action,_elems,null,true);
	}

	/**
	 * Trigger a targeted, in-place refresh of specific nextmatch rows from the server/JMAP's
	 * actual current state - a real network round-trip (Et2NextmatchDataProvider.refresh(), which
	 * for mail routes through MailApp's dataRegisterFetch('mail', jmap.fetchRows) wiring to a real
	 * JMAP Email/get call). Too slow to use for every optimistic flag click (that's what
	 * patchRow() is for) - use this to reconcile back to truth after a failed optimistic
	 * change, or for changes with no local guess to make (push notifications from other sessions).
	 */
	refreshRows(_ids: string[]): void
	{
		if (!_ids?.length) return;
		this.nmOwner()?.nm.refresh(_ids, Et2DatagridUpdateTypes.UPDATE_IN_PLACE);
	}

	/**
	 * The mail app instance owning the nextmatch, plus that nextmatch:
	 * `this` instance in the main window, the opener's when called from a "view" popup (which has no list itself).
	 *
	 * egw  data cache is shared with the opener
	 * (api/js/jsapi/egw.js does window.egw = window.opener.top.egw),
	 * but window.app is not: a popup builds its own MailApp and MailJmap.
	 * So whatever does changes on the nm has to use the owner nm.
	 * the optimistic marker the fetch() handler reads has to go through the owning instance, not `this`.
	 *
	 * @return null if no reachable window has a message list (e.g. popup whose opener is gone)
	 */
	private nmOwner(): { app: MailApp, nm: Et2Nextmatch } | null
	{
		for (const app of [this, MailApp.safeOpener((opener) => (opener as any).app?.mail) as MailApp])
		{
			const nm = (app?.nm ?? app?.et2?.getWidgetById(app?.nm_index)) as Et2Nextmatch;
			if (nm) return {app, nm};
		}
		return null;
	}

	/**
	 * Reconstruct a plain-data value via the window owning the shared `egw` cache, before storing
	 * it there with egw.dataStoreUID() - same purpose and technique as Et2Select/StaticOptions.ts's
	 * own intoCacheRealm(), just for mail's row cache instead of its select-options cache.
	 *
	 * renderMessageInto() runs in a "view" popup's own MailApp just as often as in the main
	 * window's (see that method's own docblock) - each window builds its own MailApp/MailJmap, so
	 * this method's own code, and anything it builds (this.jmap.repairAddressField()'s result,
	 * this.resolveAttachmentViewUrls()'s mime_urls, ...), executes using the POPUP's own realm
	 * when called from there, regardless of `egw` itself being shared. A plain object/array keeps
	 * the realm it was constructed in alive for as long as anything reachable still references it
	 * - one such object left in egw's shared row-data cache (read by the MAIN window's own row
	 * widgets) kept every closed "view" popup in memory (~20MB each) until the main window
	 * reloaded, the same class of bug #305/#306 fixed for the compose-toolbar cache and patchRow().
	 *
	 * Calling structuredClone() bare here would not help - this method itself runs in the POPUP's
	 * realm in that case, so a bare call would just construct the clone via the SAME (wrong) realm
	 * again. `egw.window` is always the window that originally built this shared egw instance (the
	 * main window - popups reach it via window.opener.top.egw, see egw.js) regardless of which
	 * window is calling now, so `egw.window.structuredClone` is the one that actually reconstructs
	 * the value in the right realm.
	 */
	private intoOwnerRealm<T>(value : T) : T
	{
		try
		{
			const owner : any = (egw as any).window;
			if (value && owner && owner !== window)
			{
				return owner.structuredClone(value);
			}
		}
		catch (e)
		{
			// closed or inaccessible opener: keep what we have
		}
		return value;
	}

	/**
	 * Instantly reflect a keyword/class change on an already-rendered row
	 * Caller must already have written the row's
	 * *new* flags/class into dataElem.data (the "what should this look like now" computation stays
	 * with the caller, e.g. callFlagMessages's toggle logic).
	 * mark the row as an unconfirmed guess (MailJmap.markOptimistic()), and asks the nextmatch to refresh it.
	 * jmap.ts's fetchRows()/refreshRows() (registered via egw.dataRegisterFetch()) sees the guess
	 * and echoes it straight back with no JMAP round-trip, so the row re-renders without one -
	 * see MailJmap.optimisticRows for why the guess is then trusted rather than re-checked.
	 *
	 * Works from the "view" popup too: the data cache is shared with the opener, and the marker
	 *
	 * @param _uid row uid, already updated in egw's central data cache
	 */
	patchRow(_uid: string): void
	{
		// Nothing anywhere renders this row - skip, rather than mark a guess no refresh can consume
		const owner = this.nmOwner();
		if (!owner) return;

		// Called from a popup (compose after sending, or the "view" popup): let the window owning
		// the list do it. Run here, the objects built below (labelTags) would belong to the popup's
		// realm and, stored in the opener's shared row data and row widgets, keep the closed popup
		// alive (~20MB each) until the main window reloads.
		if (owner.app !== this)
		{
			return owner.app.patchRow(_uid);
		}

		const dataElem = egw.dataGetUIDdata(_uid);
		if (!dataElem) return;

		// Mirrors MailJmap.email2row()'s status_icon logic exactly, so a locally-guessed value
		// renders identically to what a real JMAP re-fetch would later produce.
		// Copied into this realm: a popup caller may have created the flags object itself
		// (compose's `dataElem.data.flags ||= {}`), which would keep that popup alive too.
		const flags = dataElem.data.flags = {...(dataElem.data.flags || {})};
		dataElem.data.status_icon = flags.forwarded ? 'mail_forward' :
			flags.replied ? 'mail_reply' : !flags.read ? 'mail_unseen' : '';
		const hasFlag = !!flags.flagged ||
			['customFlag1', 'customFlag2', 'customFlag3', 'customFlag4', 'customFlag5'].some(f => !!flags[f]);
		dataElem.data.flagged_icon = hasFlag ? 'unread_flagged_small' : '';
		const labelTags = this.getRowLabelTags(flags);
		dataElem.data.labelTags = labelTags.length >= 2 ? labelTags : [];

		egw.dataStoreUID(_uid, dataElem.data, false);
		owner.app.jmap.markOptimistic(_uid);
		owner.nm.refresh([_uid], Et2DatagridUpdateTypes.UPDATE_IN_PLACE);
	}

	/**
	 * Flag mail as 'read', 'unread', 'flagged' or 'unflagged'
	 *
	 * @param _action _action.id is 'read', 'unread', 'flagged' or 'unflagged'
	 * @param _elems
	 * @param _allMessagesChecked
	 */
	callFlagMessages(_action, _elems, _allMessagesChecked)
	{
		/**
		 * vars
		 */
		let folder = '';
		const data : any = {
				msg: [this.et2.getArrayMgr("content").getEntry('mail_id')] || '',
				all: _allMessagesChecked || false,
				popup: typeof this.et2_view!='undefined' || egw(window).is_popup() || false,
				activeFilters: _action.id == 'readall'? false : this.getActiveFilters(_action)
		}

		if (typeof _elems === 'undefined' || _elems.length == 0)
		{
			if (this.isMainWindow && this.currentlyFocussed)
			{
				data.msg = [this.currentlyFocussed];
				_elems = data;
				data.msg = this.getFormData(_elems).msg;
			}
		}
		else // action called by contextmenu
		{
			data.msg = this.getFormData(_elems).msg;
		}
		if (_action.id == 'read' || _action.id == 'readall')
		{
			let tree;
			if (data.popup)
			{
				const et_2 = typeof this.et2_view != 'undefined' ? etemplate2 : opener.etemplate2;
				tree = et_2.getByApplication('mail')[0].widgetContainer.getWidgetById(this.nm_index+'[foldertree]');
			}
			else
			{
				tree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
			}
			folder = tree.value;
			// The folder tree's context menu does not select the folder it was opened on, so a
			// "readall" from there names its folder only in _elems - the message list's own
			// "readall" (_elems are message rows, no tree node) means the displayed folder.
			if (_action.id == 'readall' && _elems?.[0]?.id && tree.getNode?.(_elems[0].id))
			{
				folder = _elems[0].id;
			}
		}
		if (data['all']=='cancel') return false;

		// 'unlabel' is the only action id actually reaching this branch today (no other action id
		// starts with "un" - customFlag1-5/label1-5/flagged/read are all plain toggles handled below)
		if (_action.id == 'unlabel')
		{
			// Optimistically clear all labels locally so the row updates instantly - flagMessages()
			// falls back to refreshRows() (a real re-fetch) only if the JMAP call actually fails.
			const labels = this.getLabelIds();
			for (const uid of data.msg)
			{
				const dataElem = egw.dataGetUIDdata(uid);
				if (!dataElem) continue;
				dataElem.data.flags ||= {};
				let classes = (dataElem.data['class'] || '').split(' ');
				labels.forEach(label =>
				{
					delete dataElem.data.flags[label];
					classes = classes.filter(className => className != label && className != 'un' + label);
				});
				dataElem.data['class'] = classes.join(' ');
				this.patchRow(uid);
			}
			this.flagMessages(_action.id, data);
		}
		else if (_action.id=='readall')
		{
			// Ticket #128331: flagMessages('read', data) with data.all=true falls through to the
			// classic ajax_flagMessages() round trip (flagMessages()'s own jmapKeywordAction gate
			// deliberately excludes _elems.all - see its own docblock on why "toggle matching the
			// current filter" stays classic) - which never actually marked anything read on a
			// Stalwart/JMAP account (Api\Mail::flagMessages()'s own 'all' handling only works for a
			// real IMAP STORE, its JMAP fast path explicitly never attempts 'all', and the
			// classic JSON handler never checked that failure, just always reported success).
			// "Mark folder as read" has no active filter to be filter-aware about (data.activeFilters
			// is always false here, set a few lines up), so it can go straight to a dedicated
			// JMAP-native "every message in the folder" path instead of flagMessages()'s shared,
			// filter-aware dispatch.
			this.jmap.markAllRead(this.buildJmapQuery({activeFilters: {selectedFolder: folder}})).then(() =>
			{
				const owner = this.nmOwner();
				// The server sends no counter for a folder without unread messages (an IMAP
				// account's setFolderStatus() skips a 0), so clear the badge here - a mail
				// arriving meanwhile still gets its count from refreshFolderStatus() below.
				owner?.app.setFolderStatus({[folder]: 0});
				if (owner && folder === owner.app.et2?.getWidgetById(owner.app.nm_index+'[foldertree]')?.getValue())
				{
					this.refreshMessageGrid(!!data.popup);
				}
				this.refreshFolderStatus(folder, 'thisfolderonly', false, true);
			}).catch((error) =>
			{
				this.egw.message(error?.message || this.egw.lang('Failed to mark the folder as read'), 'error');
			});
		}
		else
		{
			// Toggle flags/class locally first, for instant feedback - flagMessages() falls back
			// to refreshRows() (a real re-fetch) only if the JMAP call it fires below actually
			// fails, reconciling back to the server's real state for whichever rows the guess got wrong.
			const customFlags = ['customFlag1', 'customFlag2', 'customFlag3', 'customFlag4', 'customFlag5'];
			const rowClass = _action.id;
			const msg_set = {msg:[]};
			const msg_unset = {msg:[]};
			for (let i = 0; i < data.msg.length; i++)
			{
				const dataElem = egw.dataGetUIDdata(data.msg[i]);
				if (!dataElem) continue;
				dataElem.data.flags ||= {};
				const flags = dataElem.data.flags;
				let classes = (dataElem.data['class'] || '').split(' ');

				if (_action.id === 'read')
				{
					// Real convention (MailJmap.email2row()): being read has no class of its own -
					// unread is signalled by the presence of 'unseen', not by a generic
					// rowClass/'un'+rowClass pair the way flagged/label toggles below work.
					classes = classes.filter((className) => className != 'unseen');
					if (flags.read)
					{
						msg_unset['msg'].push(data.msg[i]);
						delete flags.read;
						classes.push('unseen');
					} else
					{
						msg_set['msg'].push(data.msg[i]);
						flags.read = 'read';
					}
					dataElem.data['class'] = classes.join(' ');
					this.patchRow(data.msg[i]);
					this.updateFilterData(data.msg[i], data.activeFilters, flags);
					continue;
				}

				// since we toggle we need to unset the ones already set, and set the ones not set
				// flags is data, UI is done by class, so update both
				// Flags are there or not, class names are flag or 'un'+flag
				if (classes.indexOf(rowClass) >= 0)
				{
					classes.splice(classes.indexOf(rowClass), 1);
				}
				if (classes.indexOf('un' + rowClass) >= 0)
				{
					classes.splice(classes.indexOf('un' + rowClass), 1);
				}

				if (flags[_action.id])
				{
					msg_unset['msg'].push(data.msg[i]);
					if (customFlags.includes(_action.id))
					{
						delete flags['flagged'];
						classes = classes.filter((className) => className != 'flagged' && className != 'unflagged');
					} else if (!this.isLabel(_action.id))
					{
						classes.push('un' + rowClass);
						if (_action.id === 'flagged')
						{
							// Plain unflag clears any colored custom flag too - a customFlag implies
							// $flagged (jmap.ts), so leaving one set here would make the row look
							// flagged again on the next render.
							customFlags.forEach(customFlag =>
							{
								delete flags[customFlag];
								classes = classes.filter((className) => className != customFlag && className != 'un' + customFlag);
							});
						}
					}
					delete flags[_action.id];
				} else
				{
					if (customFlags.includes(_action.id))
					{
						customFlags.forEach(customFlag =>
						{
							if (customFlag != _action.id)
							{
								delete flags[customFlag];
								classes = classes.filter((className) => className != customFlag && className != 'un' + customFlag);
							}
						});
						flags['flagged'] = 'flagged';
						classes = classes.filter((className) => className != 'flagged' && className != 'unflagged');
						classes.push('flagged');
					}
					msg_set['msg'].push(data.msg[i]);
					flags[_action.id] = _action.id;
					classes.push(rowClass);
				}

				dataElem.data['class'] = classes.join(' ');
				this.patchRow(data.msg[i]);

				// Hide this row now if it no longer matches the active status filter (e.g. viewing
				// "Unread" and marking read) - independent of the class/icon patch above, and not
				// knowable from a server response since the server doesn't know our active filter.
				this.updateFilterData(data.msg[i], data.activeFilters, flags);
			}

			// Notify server of changes
			if (msg_unset['msg'].length && !data['all'])
			{
				this.flagMessages(
					this.isLabel(_action.id) ?
						{customLabel: _action.id, set: false} : 'un'+_action.id,
					msg_unset
				);
			}
			if (msg_set['msg'].length && !data['all'])
			{
				this.flagMessages(
					this.isLabel(_action.id) ?
						{customLabel: _action.id, set: true} : _action.id,
					msg_set
				);
			}
			//server must do the toggle, as we apply to ALL, not only the visible
			if (data['all']) this.flagMessages(_action.id,data);
			// No further update needed, only in case of read, the counters should be refreshed
			if (_action.id=='read') this.refreshFolderStatus(folder,'thisfolderonly',false,true);
			return;
		}
	}

	/**
	 * Hide a row from the active filters if its just-updated flags no longer match them.
	 *
	 * Checks the row's actual resulting flags against the filters, rather than inferring a match
	 * from which action id was clicked - e.g. switching between customFlag colors while viewing the
	 * "flagged" filter is a set on the new color and (usually) an unset on the old one, but the row
	 * stays flagged throughout and must never be deleted for either half of that switch; a plain
	 * "did this action's name match the filter's name" check can't tell the two apart from a single
	 * action id, since both the customFlag being set AND the one being unset map to the same
	 * 'flagged' filter name.
	 *
	 * The status filter and the app-header flag filter are independent criteria the list ANDs
	 * together (MailJmap.buildFilter()), so the row has to keep matching both of them to stay.
	 *
	 * @param {type} _uid mail uid
	 * @param {type} _filters activefilters
	 * @param {type} _flags the row's flags, already updated to reflect this action
	 */
	updateFilterData(_uid, _filters, _flags)
	{
		if (this.matchesStatusFilter(_filters?.filter, _flags) === false ||
			this.matchesFlagFilter(_filters?.col_filter?.flagFilter, _flags) === false)
		{
			egw.refresh('', 'mail', _uid.replace('mail::', ''), 'delete');
		}
	}

	/**
	 * Does a row's flags match an active status filter?
	 *
	 * @param {string} _filter active status filter, see mail_ui::$statusTypes
	 * @param {object} _flags the row's flags
	 * @return {boolean|null} null if there is no status filter this action could ever affect
	 */
	private matchesStatusFilter(_filter, _flags) : boolean | null
	{
		if (!_filter) return null;
		switch (_filter)
		{
			// still honoured although 'flagged' moved to the flag filter, for favorites saved
			// while it was a status filter option - and with the same meaning it has there
			case 'flagged':
				return this.matchesFlagFilter('flagged', _flags);
			case 'seen':
				return !!_flags.read;
			case 'unseen':
				return !_flags.read;
			case 'keyword1':
			case 'keyword2':
			case 'keyword3':
			case 'keyword4':
			case 'keyword5':
				return !!_flags['label' + _filter.slice(-1)];
			default:
				// custom labels use their own id as both the flag key and the filter value
				if (this.isCustomLabel(_filter)) return !!_flags[_filter];
				// a filter this action can never affect (e.g. 'deleted') - nothing to check
				return null;
		}
	}

	/**
	 * Does a row's flags match the active app-header flag filter?
	 *
	 * @param {string} _flagFilter '' | 'flagged' | 'customFlag1'-'customFlag5', see mail_ui::flagFilterOptions()
	 * @param {object} _flags the row's flags
	 * @return {boolean|null} null if no flag filter is active
	 */
	private matchesFlagFilter(_flagFilter, _flags) : boolean | null
	{
		if (!_flagFilter) return null;
		// "flagged" means the same thing here as the row's flag icon:  'flagged' itself, or any colored custom flag -
		// setting one of those sets 'flagged' too, but a message flagged before it did
		// or one that got a customFlag set in a different mail client may still carry only the custom flag
		return _flagFilter === 'flagged' ?
			MailApp.FLAG_IDS.some(flag => !!_flags[flag]) : !!_flags[_flagFilter];
	}

	/**
	 * Turn a "select all matching filter" _elems/_msg object's activeFilters into the
	 * JmapGetRowsQuery shape MailJmap.buildFilter() (and everything built on it - toggleForAll(),
	 * clearLabelsForAll(), moveAllMatching(), deleteAllMatching()) expects.
	 *
	 * @param {object} _elems _msg/_elems object with an .activeFilters property (only present/used
	 *  when .all is truthy)
	 */
	private buildJmapQuery(_elems) : any
	{
		const filters = _elems.activeFilters || {};
		let selectedFolder = filters.selectedFolder ||
			this.et2?.getWidgetById(this.nm_index + '[foldertree]')?.getValue() ||
			this.egw.preference('ActiveProfileID', 'mail');
		if (selectedFolder && !selectedFolder.includes('::')) selectedFolder += '::INBOX';
		const query : any = {
			selectedFolder,
			cat_id: filters.cat_id,
			search: filters.search,
			filter: filters.filter,
			flagFilter: filters.col_filter?.flagFilter,
			startdate: filters.startdate,
			enddate: filters.enddate,
		};
		if (filters.sort && typeof filters.sort === 'object')
		{
			query.order = filters.sort.id;
			query.sort = filters.sort.asc ? 'ASC' : 'DESC';
		}
		return query;
	}

	/**
	 * Flag mail as 'read', 'unread', 'flagged' or 'unflagged'
	 *
	 * @param {object} _flag
	 * @param {object} _elems
	 * @param {boolean} _isPopup
	 */
	flagMessages(_flag, _elems,_isPopup?)
	{
		const labelOperation = typeof _flag === 'object' && typeof _flag?.customLabel === 'string' ? _flag : null;
		const actionId = labelOperation?.customLabel || String(_flag);
		const customFlag = actionId.replace(/^un/, '').match(/^customFlag[1-5]$/) ? actionId.replace(/^un/, '') : null;
		// standard system flags (read/unread, flagged/unflagged) - JMAP-native only for an
		// explicit selection (fixes the "N selected rows, one emailId2uid() search each" gap);
		// "select all matching filter" keeps the classic path for these two, whose semantics are
		// filter-aware (e.g. "mark all as read" while viewing the Unseen filter), not a plain
		// per-row toggle - not replicated here
		const systemFlagKeyword = !_elems.all ? MailJmap.systemFlagKeyword(actionId.replace(/^un/, '')) : null;
		const jmapKeywordAction = !!labelOperation || this.isLabel(actionId) || !!customFlag ||
			actionId === 'unlabel' || !!systemFlagKeyword;

		if (jmapKeywordAction)
		{
			let operation : Promise<void>;
			if (_elems.all)
			{
				const query = this.buildJmapQuery(_elems);
				operation = actionId === 'unlabel' ?
					this.jmap.clearLabelsForAll(query) : this.jmap.toggleForAll(query, actionId);
			}
			else
			{
				// pendingReadMark (see its own docblock): wait for markOpenedMessageRead()'s own
				// auto-mark-as-read call for these same rows to actually land first, so a manual
				// read/unread toggle right after opening a message can't be silently overwritten by
				// that earlier-fired but slower request landing after this one.
				const waitForAutoMarkRead = systemFlagKeyword === '$seen' ?
					Promise.all((_elems.msg || []).map((id : string) => this.pendingReadMark.get(id) ?? Promise.resolve())) :
					Promise.resolve();

				// doc/ai/projects/mail-threaded-view.md, "Bulk actions on collapsed thread rows" -
				// see tryJmapDelete()'s identical comment; a thrown messageReference() below still
				// ends up a rejected `operation`, same as the try/catch this replaced.
				operation = waitForAutoMarkRead.then(() => this.jmap.expandThreadRowIds(_elems.msg || [])).then((expandedIds) =>
				{
					const references = expandedIds.map(id => this.jmap.messageReference(id));
					if (actionId === 'unlabel')
					{
						return this.jmap.clearLabels(references);
					}
					if (customFlag)
					{
						return this.jmap.setCustomFlag(references, customFlag, !actionId.startsWith('un'));
					}
					if (systemFlagKeyword)
					{
						return this.jmap.setSystemFlag(references, systemFlagKeyword, !actionId.startsWith('un'));
					}
					return this.jmap.setLabel(references, actionId, labelOperation?.set ?? true);
				});
			}
			operation.then(() =>
			{
				// Nothing to do here for an explicit selection - the caller already patched the
				// row(s) optimistically (patchRow()) before firing this JMAP call, and the
				// operation just confirmed that guess was correct. "select all matching filter" has
				// no such local guess (arbitrarily many rows, not all loaded client-side), so it
				// always needs the real refresh.
				if (_elems.all) this.refreshMessageGrid(!!_elems.popup);
			}).catch((error) =>
			{
				this.egw.message(error?.message || this.egw.lang('Failed to update messages'), 'error');
				// The optimistic patch (or "all" case) may now be showing the wrong thing - reconcile
				// with the server's real current state.
				if (_elems.all) this.refreshMessageGrid(!!_elems.popup);
				else this.refreshRows(_elems.msg);
			});
			return;
		}

		//false means do not send back a request response
		//if we selected only some mails the handling is done clientside already
		const needsResponse = _elems.all || this.egw.is_popup();
		egw.jsonq('mail.EGroupware\\Mail\\Ui.ajax_flagMessages', [_flag, _elems, needsResponse]);
		//	.sendRequest(true);
	}

	/**
	 * display header lines, or source of mail, depending on the url given
	 *
	 * @param _url
	 */
	displayHeaderLines(_url) {
		// only used by right clickaction
		egw.openPopup(_url, 870, 600, null, 'mail');
	}

	/**
	 * View header of a message
	 *
	 * @param _action
	 * @param _elems _elems[0].id is the row-id
	 */
	header(_action, _elems)
	{
		if (typeof _elems == 'undefined'|| _elems.length==0)
		{
			if (this.et2.getArrayMgr("content").getEntry('mail_id'))
			{
				_elems = [];
				_elems.push({id:this.et2.getArrayMgr("content").getEntry('mail_id') || ''});
			}
			if ((typeof _elems == 'undefined' || _elems.length==0) && this.isMainWindow)
			{
				if (this.currentlyFocussed)
				{
					_elems = [];
					_elems.push({id:this.currentlyFocussed});
				}
			}
		}
		//alert('header('+_elems[0].id+')');
		const rowId = _elems[0].id;
		// set only when this action is invoked on the CURRENTLY DISPLAYED message (a toolbar
		// button in the "view" popup, not a list row right-click - a list row is always a real
		// top-level message, never a message/rfc822 sub-part) - ticket #125561 follow-up: "view
		// header" for a forwarded message's own carried message showed the CONTAINING message's
		// own header instead (found live 2026-09-29, ralf: "viewing the source or header from
		// the eml shows the forwarded message"). fetchRawHeader()/fetchRawSource() now resolve a
		// sub-part's own blobId too (2026-12-03 follow-up, same nordenham.de forward) - falls back
		// to the classic path (displayHeader(), its own Api\Mail::getMessageRawHeader() already
		// fixed for exactly this) on any failure, same as the no-partID case below always did.
		const partID = this.et2.getArrayMgr("content").getEntry('part') || undefined;
		const classicHeaderPopup = () =>
		{
			let url = this.egw.webserverUrl+'/index.php?';
			url += 'menuaction=mail.EGroupware\\Mail\\Ui.displayHeader';	// todo compose for Draft folder
			url += '&id='+rowId;
			if (partID) url += '&part='+partID;
			this.displayHeaderLines(url);
		};
		this.jmap.fetchRawHeader(rowId, partID).then(async(text : string) =>
		{
			// egw.openPopup() (kdots framework) returns a Promise resolving to the actual
			// popup Window, not the Window itself - must be awaited before touching .document
			const popup = await egw.openPopup('about:blank', 870, 600, null, 'mail', true) as any as Window;
			if (!popup || !popup.document)
			{
				classicHeaderPopup();
				return;
			}
			const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
			popup.document.open();
			popup.document.write('<pre>'+escaped+'</pre>');
			popup.document.close();
		}).catch((e) => partID ? classicHeaderPopup() : this.egw.message(e.message, 'error'));
	}

	/**
	 * View message source
	 *
	 * @param _action
	 * @param _elems _elems[0].id is the row-id
	 */
	mailSource(_action, _elems)
	{
		if (typeof _elems == 'undefined' || _elems.length==0)
		{
			if (this.et2.getArrayMgr("content").getEntry('mail_id'))
			{
				_elems = [];
				_elems.push({id:this.et2.getArrayMgr("content").getEntry('mail_id') || ''});
			}
			if ((typeof _elems == 'undefined'|| _elems.length==0) && this.isMainWindow)
			{
				if (this.currentlyFocussed)
				{
					_elems = [];
					_elems.push({id:this.currentlyFocussed});
				}
			}
		}
		//alert('mailSource('+_elems[0].id+')');
		const rowId = _elems[0].id;
		// see header()'s own comment for why - same gap, same fix (ticket #125561 follow-up,
		// 2026-12-03: fetchRawSource() now resolves a sub-part's own blobId too)
		const partID = this.et2.getArrayMgr("content").getEntry('part') || undefined;
		const classicSourcePopup = () =>
		{
			let url = this.egw.webserverUrl+'/index.php?';
			url += 'menuaction=mail.EGroupware\\Mail\\Ui.saveMessage';	// todo compose for Draft folder
			url += '&id='+rowId;
			url += '&location=display';
			if (partID) url += '&part='+partID;
			this.displayHeaderLines(url);
		};
		this.jmap.fetchRawSource(rowId, partID).then(async(text : string) =>
		{
			// egw.openPopup() (kdots framework) returns a Promise resolving to the actual
			// popup Window, not the Window itself - must be awaited before touching .document
			const popup = await egw.openPopup('about:blank', 870, 600, null, 'mail', true) as any as Window;
			if (!popup || !popup.document)
			{
				classicSourcePopup();
				return;
			}
			const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
			popup.document.open();
			popup.document.write('<pre>'+escaped+'</pre>');
			popup.document.close();
		}).catch((e) => partID ? classicSourcePopup() : this.egw.message(e.message, 'error'));
	}

	/**
	 * Save a message
	 *
	 * @param _action
	 * @param _elems _elems[0].id is the row-id
	 */
	save(_action, _elems)
	{
		if (typeof _elems == 'undefined' || _elems.length==0)
		{
			if (this.et2.getArrayMgr("content").getEntry('mail_id'))
			{
				_elems = [];
				_elems.push({id:this.et2.getArrayMgr("content").getEntry('mail_id') || ''});
			}
			if ((typeof _elems == 'undefined' || _elems.length==0) && this.isMainWindow)
			{
				if (this.currentlyFocussed)
				{
					_elems = [];
					_elems.push({id:this.currentlyFocussed});
				}
			}
		}

		for (const i in _elems)
		{
			//alert('save('+_elems[0].id+')');
			let url = this.egw.webserverUrl+'/index.php?';
			url += 'menuaction=mail.EGroupware\\Mail\\Ui.saveMessage';	// todo compose for Draft folder
			url += '&id='+_elems[i].id;
			const a = document.createElement('a');
			a.href = url;
			a.download = "";
			this.et2.getDOMNode().appendChild(a);
			const evt = document.createEvent('MouseEvent');
			evt.initMouseEvent('click', true, true, window, 1, 0, 0, 0, 0, false, false, false, false, 0, null);
			a.dispatchEvent(evt);
			a.remove();
		}
	}

	/**
	 * User clicked an address (FROM, TO, etc)
	 *
	 * @param {object} tag_info with values for attributes id, label, title, ...
	 * @param {widget object} widget
	 *
	 * @todo seems this function is not implemented, need to be checked if it is neccessary at all
	 */
	addressClick(tag_info, widget)
	{

	}

	/**
	 * Client-side JMAP folder search for the FOLDER/folder et2-select fields (compose.xet,
	 * predefinedAddressesDialog.xet, importMessage.xet) - replaces the classic
	 * mail.EGroupware\Mail\Compose.ajax_searchFolder server round-trip, which is IMAP-only and
	 * unreachable for a JMAP/Stalwart account (found live 2026-09-08 via importMessage(), see
	 * doc/ai/projects/mail-folder-tree-jmap.md). Wired via searchUrl="app.mail.searchFolder"
	 * (SearchMixin.ts's new "app." string convention).
	 *
	 * @param search substring to match, case-insensitively, against each folder's canonical path
	 *  or translated display label - same two-way match classic ajax_searchFolder() did (folder
	 *  key vs. displayName)
	 * @param options static searchOptions from the widget's own attribute - every current
	 *  template passes {noPrefixId: "true"}, honoured for symmetry with the classic version. An
	 *  explicit options.profileID overrides the account guess below - not used by any current
	 *  template (searchOptions is a static XML attribute, can't carry a value that changes per
	 *  dialog open), but predefinedAddressesDialog.xet's own opener (see the ~line 8579
	 *  loadWebComponent("et2-dialog", ...) call) already knows the target profileID and could set
	 *  the rendered widget's searchOptions after load to fix that dialog's own "always searches
	 *  ActiveProfileID, not the account the tree action was invoked on" gap - not done here, out
	 *  of scope for this pass.
	 * @return {value, label} pairs - value is "profileID::path" unless noPrefixId is set (then
	 *  just "path", matching classic's own $_noPrefixId branch)
	 */
	async searchFolder(search : string, options : any) : Promise<{ value : string, label : string }[]>
	{
		if(!search || search.length < 2) return [];

		const mailaccountValue = String(this.et2?.getWidgetById?.('mailaccount')?.get_value?.() ?? '');
		const profileID = String(options?.profileID ?? '') || mailaccountValue.split(':', 2)[0] ||
			this.egw.preference('ActiveProfileID', 'mail') || '';
		if(!profileID) return [];

		const mailboxes = await this.jmap.getAllMailboxes(profileID);
		if(!mailboxes) return [];

		const paths = buildMailboxPaths(mailboxes, this.egw);
		const noPrefixId = options?.noPrefixId === true || options?.noPrefixId === 'true';
		const lowerSearch = search.toLowerCase();
		return mailboxes
			.filter((mailbox) => !isNamespaceRootName(mailbox.name))
			.map((mailbox) => ({mailbox, ...paths.get(mailbox.id)}))
			.filter(({path, label}) => path.toLowerCase().includes(lowerSearch) || label.toLowerCase().includes(lowerSearch))
			.map(({path, label}) => ({
				value: noPrefixId ? path : profileID + '::' + path,
				label,
			}));
	}

	/**
	 * importMessage.xet's own 'mailaccount' onchange - resets FOLDER to the newly-selected
	 * account's own Drafts folder (falling back to INBOX, which always exists, if that account
	 * has none or a JMAP lookup fails) so the two fields never disagree (FOLDER's previous value
	 * belonged to the OLD account, and noPrefixId is off for this template - see Ui::
	 * importMessage()'s own docblock - so a stale value would silently file the import into the
	 * wrong account, not just the wrong folder). Added 2026-09-08 (ralf's report): with more than
	 * one account configured, there was previously no way to choose which account to import into
	 * at all.
	 *
	 * @param _egw
	 * @param _widget the 'mailaccount' et2-select itself
	 */
	async importMessageAccountChanged(_egw, _widget)
	{
		if(!_widget || Object.keys(_widget).length === 0) return;
		const profileID = String(_widget.getValue() ?? '');
		const folderWidget = _widget.getRoot()?.getWidgetById?.('FOLDER');
		if(!profileID || !folderWidget) return;

		let path = 'INBOX';
		try
		{
			const mailboxes = await this.jmap.getAllMailboxes(profileID);
			const drafts = mailboxes?.find((mailbox) => mailbox.role === 'drafts');
			if(drafts)
			{
				path = buildMailboxPaths(mailboxes, this.egw).get(drafts.id)?.path ?? path;
			}
		}
		catch(e)
		{
			// a JMAP hiccup resolving the Drafts folder shouldn't block picking an account at all -
			// INBOX (set above) always exists
		}
		folderWidget.set_value(profileID + '::' + path);
	}

	/**
	 * importMessage.xet's own et2_ready() init (ralf's ask 2026-09-08):
	 * - preselects the account+folder from whatever the opener's own mail list currently has
	 *   open, instead of always defaulting to the user's default account's Drafts folder (Ui::
	 *   importMessage()'s own server-side default, still used as the fallback below) - same
	 *   established window.opener.app.mail.* reuse pattern already used elsewhere in this file
	 *   (customLabels above, MailApp's own jmap getter, ...).
	 * - hides the account selector entirely when only one account is configured - with a single
	 *   account there's nothing to choose, so showing it would just be a confusing, always-
	 *   disabled-feeling extra field.
	 * - resolves and seeds a real label for whichever folder ends up selected (the opener's, or
	 *   the server's own default) - FOLDER has no eagerly-fetched sel_options at all (see Ui::
	 *   importMessage()'s own docblock, avoiding a live IMAP round trip on every render), so
	 *   without this the widget shows nothing selected even though its value IS set correctly
	 *   (found live 2026-09-08 - ralf's report).
	 */
	private async importMessageInit() : Promise<void>
	{
		const mailaccountWidget : any = this.et2.getWidgetById('mailaccount');
		if(mailaccountWidget && (mailaccountWidget.select_options || []).length <= 1)
		{
			const row = mailaccountWidget.getDOMNode()?.closest('tr');
			if(row) row.hidden = true;
		}

		const folderWidget : any = this.et2.getWidgetById('FOLDER');
		if(!folderWidget) return;

		// no opener (eg. opened directly, or the opener window was closed), the opener's own mail
		// list has nothing selected yet, OR the opener's selectedFolder has no "::path" at all (eg.
		// its folder tree itself never loaded - ticket #127461: a JMAP account whose session fetch
		// had timed out left window.opener.app.mail.getActiveFilters().selectedFolder as a bare
		// profileID like "2", no "::path") - any of these fall back to the server's own default,
		// which is already this widget's current value
		const rawOpenerSelectedFolder = MailApp.safeOpener((opener) => (opener as any).app?.mail?.getActiveFilters?.()?.selectedFolder);
		const openerSelectedFolder = rawOpenerSelectedFolder && String(rawOpenerSelectedFolder).includes('::') ?
			rawOpenerSelectedFolder : null;
		const targetValue = String(openerSelectedFolder || folderWidget.getValue() || '');
		const [profileID, path] = targetValue.split('::', 2);
		if(!profileID || !path) return;

		if(mailaccountWidget && openerSelectedFolder) mailaccountWidget.set_value(profileID);

		// Set a usable option/value right away, before the async label lookup below - a previous
		// version of this method awaited getAllMailboxes() first and only ever set select_options
		// at the very end, so an opener value with no "::path" used to return above before ever
		// reaching here, leaving FOLDER with no options at all; an et2-select with no options drops
		// even its own server-rendered default value, which is exactly how "Destination folder not
		// set" (ticket #127461) came about. The async lookup only ever refines the LABEL shown for
		// the value already set here.
		folderWidget.select_options = [{value: targetValue, label: path}];
		folderWidget.set_value(targetValue);

		try
		{
			const mailboxes = await this.jmap.getAllMailboxes(profileID);
			if(mailboxes)
			{
				const paths = buildMailboxPaths(mailboxes, this.egw);
				const match = mailboxes.find((mailbox) => paths.get(mailbox.id)?.path === path);
				if(match)
				{
					folderWidget.select_options = [{value: targetValue, label: paths.get(match.id).label}];
					folderWidget.set_value(targetValue);
				}
			}
		}
		catch(e)
		{
			// a JMAP hiccup resolving the label shouldn't block preselecting a folder at all -
			// the raw path (set above) is still shown, not nothing
		}
	}

	/**
	 * displayAttachment
	 *
	 * @param {object} tag_info
	 * @param {widget object} widget
	 * @param {object} calledForCompose
	 */
	displayAttachment(tag_info, widget, calledForCompose)
	{
		let mailid;
		let attgrid;
		if (typeof calledForCompose == 'undefined' || typeof calledForCompose == 'object') calledForCompose=false;
		if (calledForCompose===false)
		{
			if (this.isMainWindow)
			{
				mailid = this.currentlyFocussed;//this.et2.getArrayMgr("content").getEntry('mail_id');
				const p = widget.getParent();
				const cont = p.getArrayMgr("content").data;
				attgrid = cont[widget.id.replace(/\[filename\]/,'')];
			}
			else
			{
				mailid = this.et2.getArrayMgr("content").getEntry('mail_id');
				attgrid = this.et2.getArrayMgr("content").getEntry('attachmentsBlock')[widget.id.replace(/\[filename\]/,'')];
			}
		}
		if (calledForCompose===true)
		{
			// CALLED FOR COMPOSE; processedmail_id could hold several IDs seperated by comma
			attgrid = this.et2.getArrayMgr("content").getEntry('attachments')[widget.id.replace(/\[name\]/,'')];
			const mailids = this.et2.getArrayMgr("content").getEntry('processedmail_id');
			const mailida = mailids.split(',');
			// either several attachments of one email, or multiple emlfiles
			mailid = mailida.length==1 ? mailida[0] : mailida[widget.id.replace(/\[name\]/,'')];
			if (typeof attgrid.uid != 'undefined' && attgrid.uid && mailid.indexOf(attgrid.uid)==-1)
			{
				for (let i=0; i<mailida.length; i++)
				{
					if (mailida[i].indexOf('::'+attgrid.uid)>-1) mailid = mailida[i];
				}
			}
		}
		let url = this.egw.webserverUrl+'/index.php?';
		let width;
		let height;
		let windowName ='mail';
		switch(attgrid.type.toUpperCase())
		{
			case 'MESSAGE/RFC822':
				url += 'menuaction=mail.EGroupware\\Mail\\Ui.displayMessage';	// todo compose for Draft folder
				url += '&mode=display';//message/rfc822 attachments should be opened in display mode
				url += '&id='+mailid;
				url += '&part=' + (attgrid.partID ?? "");
				url += '&is_winmail='+attgrid.winmailFlag;
				windowName = windowName + 'displayMessage_' + mailid + '_' + (attgrid.partID ?? "");
				width = 870;
				height = egw_getWindowOuterHeight();
				break;
			case 'IMAGE/JPEG':
			case 'IMAGE/PNG':
			case 'IMAGE/GIF':
			case 'IMAGE/BMP':
			case 'APPLICATION/PDF':
			case 'TEXT/PLAIN':
			case 'TEXT/HTML':
			case 'TEXT/DIRECTORY':
/*
				$sfxMimeType = $value['mimeType'];
				$buff = explode('.',$value['name']);
				$suffix = '';
				if (is_array($buff)) $suffix = array_pop($buff); // take the last extension to check with ext2mime
				if (!empty($suffix)) $sfxMimeType = mime_magic::ext2mime($suffix);
				if (strtoupper($sfxMimeType) == 'TEXT/VCARD' || strtoupper($sfxMimeType) == 'TEXT/X-VCARD')
				{
					$attachments[$key]['mimeType'] = $sfxMimeType;
					$value['mimeType'] = strtoupper($sfxMimeType);
				}
*/
			case 'TEXT/X-VCARD':
			case 'TEXT/VCARD':
			case 'TEXT/CALENDAR':
			case 'TEXT/X-VCALENDAR':
				url += 'menuaction=mail.EGroupware\\Mail\\Ui.getAttachment';	// todo compose for Draft folder
				url += '&id='+mailid;
				url += '&part='+attgrid.partID;
				url += '&is_winmail='+attgrid.winmailFlag;
				windowName = windowName+'displayAttachment_'+mailid+'_'+attgrid.partID;
				let reg = '800x600';
				let reg2;
				// handle calendar/vcard
				if (attgrid.type.toUpperCase()=='TEXT/CALENDAR')
				{
					windowName = 'maildisplayEvent_'+mailid+'_'+attgrid.partID;
					reg2 = egw.link_get_registry('calendar');
					if (typeof reg2['view'] != 'undefined' && typeof reg2['view_popup'] != 'undefined' )
					{
						reg = reg2['view_popup'];
					}
				}
				if (attgrid.type.toUpperCase()=='TEXT/X-VCARD' || attgrid.type.toUpperCase()=='TEXT/VCARD')
				{
					windowName = 'maildisplayContact_'+mailid+'_'+attgrid.partID;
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
			default:
				url += 'menuaction=mail.EGroupware\\Mail\\Ui.getAttachment';	// todo compose for Draft folder
				url += '&id='+mailid;
				url += '&part='+attgrid.partID;
				url += '&is_winmail='+attgrid.winmailFlag;
				windowName = windowName+'displayAttachment_'+mailid+'_'+attgrid.partID;
				width = 870;
				height = 600;
				break;
		}
		egw.openPopup(url, width, height, windowName, false, true, 'no');
	}

	/**
	 * Callback function to handle vfsSave response messages
	 *
	 * @param {type} _data
	 */
	vfsSaveCallback(_data)
	{
		egw.message(_data.msg, _data.success ? "success" : "error");
	}

	/**
	 * Download a single attachment - shared by saveAttachmentHandler()'s own 'downloadOneAsFile'
	 * case and attachmentFilenameClick() (ticket #126271 follow-up), which needs the exact same
	 * fetch()+<a download>/JMAP-blob mechanism from an already-resolved attachment object, without
	 * going through saveAttachmentHandler()'s own widget/row_id -> attachments[row_id] lookup
	 * (which the single-attachment summary near the header can't satisfy - its id's row_id isn't a
	 * flat key into its own getArrayMgr("content").data the way a real grid row's is).
	 */
	private downloadOneAttachment(attachment : any) : void
	{
		const classicDownload = () => etemplate2.prototype.download(attachmentSaveUrl(this.egw, attachment));
		// Fast client-side JMAP path for a single attachment with a known blobId (set by
		// mail_ui::jmapAttachmentsToLegacy(), both backends) - an unparseable mail_id or missing
		// blobId falls back to the classic path too (not a JMAP failure, just not applicable), but
		// once the JMAP download itself is attempted, any failure shows the error directly, there's
		// no classic fallback (see folderTreeAutoload()'s docblock for why).
		if (attachment.blobId)
		{
			let profileID : string;
			try
			{
				profileID = this.jmap.messageReference(attachment.mail_id).profileID;
			}
			catch (e)
			{
				classicDownload();
				return;
			}
			(async() =>
			{
				// accountIdForRow() - the attachment's row may be from a shared account's folder,
				// see MailJmap.rowAccountId()'s own docblock
				const accountId = await this.jmap.accountIdForRow(attachment.mail_id).catch(() => null);
				await this.jmap.downloadAttachment(profileID, attachment.blobId, attachment.filename, attachment.type,
					accountId ?? undefined);
			})().catch((e) => this.egw.message(e.message, 'error'));
			return;
		}
		classicDownload();
	}

	/**
	 * A handler for saving to VFS/downloading attachments
	 *
	 * @param {type} widget
	 * @param {type} action
	 * @param {type} row_id
	 */
	saveAttachmentHandler(widget, action, row_id)
	{
		let mail_id, attachments,attachment;

		if (this.isMainWindow)
		{
			mail_id = this.currentlyFocussed || (app.mail as unknown as MailApp).currentlyFocussed;
			const p = widget.getParent();
			attachments = p.getArrayMgr("content").data;
		}
		else
		{
			// this.et2 does not reliably resolve to the "view" popup's own template (its
			// getArrayMgr("content").getEntry(...) calls silently return undefined there,
			// crashing every action below on a single-attachment message) - walk up from the
			// clicked widget itself instead, same as the main-window branch above, and read
			// mail_id off the attachment row itself (createAttachmentBlock() in
			// class.mail_ui.inc.php always sets it there) rather than a separate lookup
			const p = widget.getParent();
			attachments = p.getArrayMgr("content").data;
			mail_id = (attachments && (attachments[row_id] ?? attachments[0]))?.mail_id ??
				this.et2.getArrayMgr("content").getEntry('mail_id');
		}

		switch (action)
		{
			case 'saveOneToVfs':
			case 'saveAllToVfs':
				const ids = [];
				attachments = action === 'saveOneToVfs' ? [attachments[row_id]] : attachments;
				for (const attachment of attachments)
				{
					if (attachment != null)
					{
						ids.push(mail_id+'::'+attachment.partID+'::'+attachment.winmailFlag+'::'+attachment.filename);
					}
				}
				const vfs_select = loadWebComponent('et2-vfs-select', {
					mode: action === 'saveOneToVfs' ? 'saveas' : 'select-dir',
					method: 'mail.EGroupware\\Mail\\Ui.ajax_vfsSave',
					buttonLabel: this.egw.lang(action === 'saveOneToVfs' ? 'Save' : 'Save all'),
					title: this.egw.lang(action === 'saveOneToVfs' ? 'Save attachment' : 'Save attachments'),
					filename: action === 'saveOneToVfs' ? attachments[0]['filename'] : null
				}, this.et2 ?? app.mail.et2);
				// Serious violation of type - methodId is a string
				// Set it to an array here bypassing normal checking
				(vfs_select as any).methodId = ids.length > 1 ? {ids: ids, action: 'attachment'} : {ids: ids[0], action: 'attachment'},
					(vfs_select as any).updateComplete.then(() => vfs_select.click());
				// Single use only, remove when done
				vfs_select.addEventListener("change", () => vfs_select.remove());
				break;
			case 'saveToDrafts':
				attachment = attachments[row_id];
				this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_saveAttachmentToDrafts', [
					mail_id + '::' + attachment.partID + '::' + attachment.winmailFlag + '::' + attachment.filename
				]).then((result) =>
				{
					this.egw.message(result?.msg, result?.success ? 'success' : 'error');
				});
				break;
			case 'collabora':
				attachment = attachments[row_id];
				const id = mail_id + '::' + attachment.partID + '::' + attachment.winmailFlag + '::' + attachment.filename;

				// This can take a few seconds, show loader
				this.egw.loading_prompt('mail_open_file', true, attachment.filename);

				// Temp save to VFS
				this.egw.request('mail.EGroupware\\Mail\\Ui.ajax_vfsOpen', [id, attachment.filename]).then((temp_path) =>
				{
					if (temp_path)
					{
						// Open in Collabora
						window.open(this.egw.link('/index.php', {
							'menuaction': 'collabora.EGroupware\\collabora\\Ui.editor',
							'path': temp_path,
							'cd': 'no'	// needed to not reload framework in sharing
						}));
					}
				}).finally(() =>
				{
					// Hide load prompt
					this.egw.loading_prompt('mail_open_file', false);
				});
				break;

			case 'downloadAllAsFiles':
				this.downloadAllAttachments(Object.values(attachments ?? {}));
				break;

			case 'downloadOneAsFile':
				this.downloadOneAttachment(attachments[row_id]);
				break;
			case 'downloadAllToZip':
				attachment = attachments[row_id];
				etemplate2.prototype.download(this.egw.webserverUrl + '/index.php?' + new URLSearchParams({
					menuaction: 'mail.EGroupware\\Mail\\Ui.download_zip',
					mode: 'save',
					id: attachment.mail_id,
					part: attachment.partID,
					is_winmail: attachment.winmailFlag,
					smime_type: attachment.smime_type ?? ''
				}).toString());
				break;
			case 'forward':
				// Give some UI feedback, this might take a second
				document.body.style.cursor = 'wait';

				// Move the attachment to VFS
				const file_id = mail_id+'::'+attachments[row_id].partID+'::'+attachments[row_id].winmailFlag+'::'+attachments[row_id].filename;
				this.egw.request("mail.EGroupware\\Mail\\Ui.ajax_vfsOpen", [file_id,attachments[row_id].filename])
					.then((vfs_path) => {
						if(!vfs_path)
						{
							// Server call will also display an error on failure
							return;
						}

						// File is in VFS, put it in a compose window
						const params = {};
						const content = {data:{files:{file:[]}}};
						const vfsPath = 'vfs://default'+vfs_path;
						params['preset[file][]'] = vfsPath;
						content.data.files.file.push(vfsPath);
						content.data.files["filemode"] = params['preset[filemode]'];
						// always open compose in html mode, as attachment links look a lot nicer in html
						params["mimeType"] = 'html';
						// preset.files (doc/ai/projects/mail-compose-jmap-migration.md, Step 10) -
						// same jmapVfsPath-marker mechanism filemanager's own open_mail()/addressbook's
						// vCard-attach already use, closing off the last still-classic
						// egw.openWithinWindow("mail",...) call site (found auditing compose()'s own
						// remaining callers, 2026-09-07).
						const files = [{
							path: vfsPath,
							name: attachments[row_id].filename,
							type: attachments[row_id].type || 'application/octet-stream',
						}];
						// the same name/type for the "reuse an already-open popup" case, which
						// setCompose() resolves client-side too (vfsFilesFromComposeContent())
						content.data.files["name"] = files.map(f => f.name);
						content.data.files["type"] = files.map(f => f.type);
						egw.openWithinWindow("mail", "setCompose", content, params, COMPOSE_POPUP_URL_PATTERN, true,
							() => this.composeWithPreset({files, mimeType: 'html'}));
					})
					.finally(() => {
						// No matter what, clear the waiting style
						document.body.style.cursor = '';
					});
				break;
			case 'invoices':
				egw.open_link(attachments[row_id].invoice_data, '_blank', '', action, true, attachments[row_id].type);
				break;
		}
	}

	/**
	 * "Download all attachments": save every attachment of the message as its own file, the
	 * download counterpart to "Save all attachments to Filemanager" (and the per-file
	 * alternative to "Save as ZIP").
	 *
	 * The loop itself lives in mail/js/attachmentDownload.ts (standalone, so it stays
	 * unit-testable without importing MailApp) and reports nothing itself - the outcome for all
	 * files is summarized in a single message here, instead of one message per attachment.
	 *
	 * Note browsers ask for permission the first time a site saves several files at once; if the
	 * user denies it, only the first file arrives, which JS cannot detect - the count in the
	 * success message is what makes such a partial result visible.
	 *
	 * @param attachments attachmentsBlock rows of the message
	 */
	private downloadAllAttachments(attachments : any[]) : void
	{
		downloadAttachments(attachments, {egw: this.egw, jmap: this.jmap}).then(({downloaded, failed}) =>
		{
			if (failed.length)
			{
				this.egw.message(this.egw.lang('Could not download %1', failed.join(', ')), 'error');
			}
			else if (downloaded > 1)
			{
				this.egw.message(this.egw.lang('%1 attachments downloaded', downloaded), 'success');
			}
		});
	}

	/**
	 * Save a message to filemanager
	 *
	 * @param _action
	 * @param _elems _elems[0].id is the row-id
	 */
	save2Fm(_action, _elems)
	{
		if (typeof _elems == 'undefined' || _elems.length==0)
		{
			if (this.et2.getArrayMgr("content").getEntry('mail_id'))
			{
				_elems = [];
				_elems.push({id:this.et2.getArrayMgr("content").getEntry('mail_id') || ''});
			}
			if ((typeof _elems == 'undefined' || _elems.length==0) && this.isMainWindow)
			{
				if (this.currentlyFocussed)
				{
					_elems = [];
					_elems.push({id:this.currentlyFocussed});
				}
			}
		}
		const ids = [], names = [];
		for (const i in _elems)
		{
			const _id = _elems[i].id;
			const dataElem = egw.dataGetUIDdata(_id);
			let subject = dataElem? dataElem.data.subject: _elems[i].subject;
			if (this.egw.is_popup() && this.et2.getInstanceManager().name == 'mail.display')
			{
				subject = this.et2.getArrayMgr('content').getEntry('subject');
			}
			// Replace these now, they really cause problems later
			const filename = subject ? subject.replace(/[\f\n\t\v\x0b\:*#?<>%"\/\\\?]/g,"_") : 'unknown';
			ids.push(_id);
			names.push(filename+'.eml');
		}
		const vfs_select = loadWebComponent('et2-vfs-select', {
			mode: _elems.length > 1 ? 'select-dir' : 'saveas',
			mime: 'message/rfc822',
			method: 'mail.EGroupware\\Mail\\Ui.ajax_vfsSave',
			buttonLabel: _elems.length > 1 ? egw.lang('Save all') : egw.lang('save'),
			title: this.egw.lang("Save email"),
			filename: _elems.length > 1 ? names : names[0],
		}, this.et2);
		// Serious violation of type - methodId is a string
		// Set it to an array here bypassing normal checking
		(vfs_select as any).methodId = _elems.length > 1 ? {ids: ids, action: 'message'} : {ids: ids[0], action: 'message'};
		(vfs_select as any).updateComplete.then(() => vfs_select.click());
		// Single use only, remove when done
		vfs_select.addEventListener("change", () => vfs_select.remove());
	}

	/**
	 * Integrate mail message into another app's entry
	 *
	 * @param _action
	 * @param _elems _elems[0].id is the row-id
	 */
	integrate(_action, _elems)
	{
		const app = _action.id;
		let w_h = ['750','580']; // define a default wxh if there's no popup size registered
		let mail_import_hook;

		if (typeof _action.data != 'undefined' )
		{
			if (typeof _action.data.popup != 'undefined' && _action.data.popup) w_h = _action.data.popup.split('x');
			if (typeof _action.data.mail_import != 'undefined') mail_import_hook = _action.data.mail_import;
		}

		if (typeof _elems == 'undefined' || _elems.length==0)
		{
			if (this.et2.getArrayMgr("content").getEntry('mail_id'))
			{
				_elems = [];
				_elems.push({id:this.et2.getArrayMgr("content").getEntry('mail_id') || ''});
			}
			if ((typeof _elems == 'undefined' || _elems.length==0) && this.isMainWindow)
			{
				if (this.currentlyFocussed)
				{
					_elems = [];
					_elems.push({id:this.currentlyFocussed});
				}
			}
		}

		const url = this.egw.webserverUrl+ '/index.php?menuaction=mail.mail_integration.integrate&rowid=' + _elems[0].id + '&app='+app;

		if (mail_import_hook && typeof mail_import_hook.app_entry_method != 'undefined')
		{
			const data = egw.dataGetUIDdata(_elems[0].id);
			const title = egw.lang('Select') + ' ' + egw.lang(app) + ' ' + (egw.link_get_registry(app, 'entry') ? egw.link_get_registry(app, 'entry') : egw.lang('entry'));
			const subject = (data && typeof data.data != 'undefined')? data.data.subject : '';
			this.integrateCheckAppEntry(title, app, subject, url,  mail_import_hook.app_entry_method, (args) =>{
				egw.openPopup(args.url+ (args.entryid ?'&entry_id=' + args.entryid: ''), Number(w_h[0]), Number(w_h[1]), 'import_mail_'+_elems[0].id, false, true, 'no');
			});
		}
		else
		{
			egw.openPopup(url, Number(w_h[0]), Number(w_h[1]), 'import_mail_'+_elems[0].id, false, true, 'no');
		}

	}

   /**
	* Checks the application entry existance and offers user
	* to select desire app id to append mail content into it,
	* or add the mail content as a new app entry
	*
	* @param {string} _title select app entry title
	* @param {string} _appName app to be integrated
	* @param {string} _subject
	* @param {string} _url
	* @param {string} _appCheckCallback registered mail_import hook method
	* @param {function} _execCallback function to get called on dialog actions
	*/
	integrateCheckAppEntry(_title, _appName, _subject ,_url, _appCheckCallback, _execCallback)
	{
	   const subject = _subject || '';
	   const execCallback = _execCallback;
	   egw.json(_appCheckCallback, subject,function(_entryId){

		   // if there's no entry saved already
		   // open dialog in order to select one
		   if (!_entryId)
		   {
			   const buttons = [
				   {label: app.mail.egw.lang('Append'), id: 'append', image: 'check', default: true},
				   {label: app.mail.egw.lang('Add as new'), id: 'new', image: 'check'},
				   {label: app.mail.egw.lang('Cancel'), id: 'cancel', image: 'check'}
			   ];
			   const dialog = new Et2Dialog(this.egw);
			   dialog.transformAttributes({
				   callback(_buttons, _value)
				   {
					   if (_buttons == 'cancel')
					   {
						   return;
					   }
					   if (_buttons == 'append' && _value)
					   {
						   _entryId = _value.id;
					   }
					   execCallback.call(this, {entryid: _entryId, url: _url});
				   },
				   title: egw.lang(_title),
				   buttons: buttons || Et2Dialog.BUTTONS_OK_CANCEL,
				   value: {
					   content: {
						   appName: _appName // appName to search on its list later
					   }
				   },
				   template: egw.webserverUrl + '/mail/templates/default/integration_to_entry_dialog.xet'
			   });
			   document.body.appendChild(dialog);
		   }
		   else // there is an entry saved related to this mail's subject
		   {
			   execCallback.call(this,{entryid:_entryId,url:_url});
		   }
	   },this,true,this).sendRequest();
	}

	/**
	 * getFormData
	 *
	 * @param {object} _actionObjects the senders
	 *
	 * @return structured array of message ids: array(msg=>message-ids)
	 */
	getFormData(_actionObjects) {
		const messages = {};
		// if
		if (typeof _actionObjects['msg'] != 'undefined' && _actionObjects['msg'].length>0) return _actionObjects;
		if (_actionObjects.length>0)
		{
			messages['msg'] = [];
		}

		for (let i = 0; i < _actionObjects.length; i++)
		{
			if (_actionObjects[i].id.length>0)
			{
				messages['msg'][i] = _actionObjects[i].id;
			}
		}

		return messages;
	}

	/**
	 * move2Folder - implementation of the move action from action menu
	 *
	 * @param _action _action.id holds folder target information
	 * @param _elems - the representation of the elements to be affected
	 */
	move2Folder(_action, _elems) {
		this.move(_action, _elems, null);
	}

	/**
	 * move - implementation of the move action from drag n drop
	 *
	 * @param _action
	 * @param _senders - the representation of the elements dragged
	 * @param _target - the representation of the target
	 */
	move(_action,_senders,_target) {
		this.checkAllSelected(_action,_senders,_target,true);
	}

	/**
	 * Try the fast client-side JMAP move path - MailJmap.moveMessages() for an explicit selection,
	 * or moveAllMatching() for "select all matching the current filter" - within one account, and
	 * not the "move to archive" shortcut (that needs the server to resolve the actual archive
	 * folder, see ajax_copyMessages()'s $_move2ArchiveMarker). Cross-account moves fall through to
	 * the classic path too (moveMessages()/moveAllMatching() both throw for those). Returns null if
	 * not applicable (caller falls back to the unchanged classic call directly); otherwise a
	 * Promise that either succeeds via JMAP or, on any failure, falls back to that same classic call.
	 */
	private tryJmapMove(target : string, messages : any, isArchiveShortcut : boolean,
		classicMove : () => Promise<any>) : Promise<any> | null
	{
		if (isArchiveShortcut)
		{
			return null;
		}
		const sepIndex = target.indexOf('::');
		const targetProfileID = sepIndex > 0 ? target.substring(0, sepIndex) : '';
		const targetFolderPath = sepIndex > 0 ? target.substring(sepIndex + 2) : '';
		if (!targetProfileID || !targetFolderPath)
		{
			return null;
		}
		if (messages['all'])
		{
			return this.jmap.moveAllMatching(this.buildJmapQuery(messages), targetProfileID, targetFolderPath)
				.then(() => this.showMoveOrCopyMessage('move', messages, targetFolderPath))
				.catch((e) => this.handleJmapError(e, classicMove));
		}
		if (!Array.isArray(messages.msg) || !messages.msg.length)
		{
			return null;
		}
		// doc/ai/projects/mail-threaded-view.md, "Bulk actions on collapsed thread rows" - see
		// tryJmapDelete()'s identical comment.
		return this.jmap.expandThreadRowIds(messages.msg).then((expandedIds) =>
		{
			const references = expandedIds.map((id : string) => this.jmap.messageReference(id));
			return this.jmap.moveMessages(references, targetProfileID, targetFolderPath);
		}).then(() => this.showMoveOrCopyMessage('move', messages, targetFolderPath))
			.catch((e) => this.handleJmapError(e, classicMove));
	}

	/**
	 * Client-side equivalent of MessageActionHandler::copyMessages()'s own success message
	 * ("Moved %1 message(s) from %2 to %3."/"Copied ..."), shown only after the fast JMAP move/copy
	 * path (tryJmapMove()/tryJmapCopy()) itself actually succeeds - the classic server-side call
	 * already shows its own equivalent, embedded in its response (Api\Json\Response::message()),
	 * so this must never also fire for a classic-fallback resolution (would double it up). Reuses
	 * the exact same mail/lang/egw_en.lang phrase keys the PHP side has always used, so nothing new
	 * needs translating - found live 2026-09-15 (ralf: "beim Verschieben von E-Mails in andere
	 * Ordner erscheint rechts unten nicht mehr der Hinweis wohin es verschoben wurde"): the fast
	 * JMAP path resolves silently, skipping that server-generated message entirely for the now-common
	 * case where it applies.
	 *
	 * @param kind 'move' or 'copy'
	 * @param messages the same {msg, all, ...} shape callMove()/callCopy() already built
	 * @param targetFolderPath destination folder path, as tryJmapMove()/tryJmapCopy() already
	 *  extracted it from their own "profileID::folderPath" target string
	 */
	private showMoveOrCopyMessage(kind : 'move' | 'copy', messages : any, targetFolderPath : string) : void
	{
		const count = messages['all'] ? this.egw.lang('all') : (Array.isArray(messages.msg) ? messages.msg.length : 1);
		const currentFolderValue : string = this.et2.getWidgetById('nm[foldertree]')?.getValue() || '';
		const sepIndex = currentFolderValue.indexOf('::');
		const sourceFolderPath = sepIndex > 0 ? currentFolderValue.substring(sepIndex + 2) : currentFolderValue;
		const phraseKey = kind === 'move' ? 'moved %1 message(s) from %2 to %3' : 'copied %1 message(s) from %2 to %3';
		this.egw.message(this.egw.lang(phraseKey, count, this.egw.lang(sourceFolderPath), this.egw.lang(targetFolderPath)), 'success');
	}

	/**
	 * Try the fast client-side JMAP path for the MDN Yes/No dialog's flag write
	 * (MailJmap.setMdnFlag()) - always a single previewed message, no "select all" case. Falls back
	 * to the classic ajax_flagMessages() call on any failure (reference-building or the JMAP call
	 * itself). ajax_sendMDN() (the actual outbound receipt) is unrelated and unchanged.
	 */
	private trySetMdnFlag(messages : any, sent : boolean) : void
	{
		const classicFallback = () =>
			egw.jsonq('mail.EGroupware\\Mail\\Ui.ajax_flagMessages', [sent ? 'mdnsent' : 'mdnnotsent', messages, true]);
		// doc/ai/projects/mail-threaded-view.md, "Bulk actions on collapsed thread rows" - a
		// same-tick no-op in practice here (this is always a single previewed message, which can't
		// be a thread-parent row - opening one expands it instead of previewing a body), kept for
		// consistency with the other four messageReference() call sites.
		this.jmap.expandThreadRowIds(messages.msg || []).then((expandedIds) =>
		{
			const references = expandedIds.map((id : string) => this.jmap.messageReference(id));
			return this.jmap.setMdnFlag(references, sent);
		})
			.catch((e) => this.handleJmapError(e, classicFallback))
			.catch((e) => this.egw.message(e?.message || this.egw.lang('Failed to update messages'), 'error'));
	}

	/**
	 * move - implementation of the move action from drag n drop
	 *
	 * @param _action
	 * @param _senders - the representation of the elements dragged
	 * @param _target - the representation of the target
	 * @param _allMessagesChecked
	 */
	callMove(_action,_senders,_target,_allMessagesChecked) {
		let target = _action.id == 'drop_move_mail' ? _target.id : _action.id.substr(5);
		const messages = this.getFormData(_senders);
		if (typeof _allMessagesChecked=='undefined') _allMessagesChecked=false;

		// Directly delete any cache for target
		if(window.localStorage)
		{
			for(let i = 0; i < window.localStorage.length; i++)
			{
				const key = window.localStorage.key(i);

				// Find directly by what the key would look like
				if(key.indexOf('cached_fetch_mail::{"selectedFolder":"'+target+'"') == 0)
				{
					window.localStorage.removeItem(key);
				}
			}
		}
		// TODO: Write move/copy function which cares about doing the same stuff
		// as the "onNodeSelect" function!
		messages['all'] = _allMessagesChecked;
		if (messages['all']=='cancel') return false;
		if (messages['all']) messages['activeFilters'] = this.getActiveFilters(_action);

		// Make sure a default target folder is set in case of drop target is parent 0 (mail account name)
		if (!target.match(/::/g)) target += '::INBOX';

		const self = this;
		const nm = this.et2.getWidgetById(this.nm_index);
		// The legacy callback is cancelable through its selection event, rather
		// than changing the component's callback property.
		const suppressPreview = (event : Event) => event.preventDefault();
		nm.addEventListener("et2-selection-changed", suppressPreview, {capture: true, once: true});
		_senders[0].parent.setAllSelected(false);
		queueMicrotask(() => nm.removeEventListener("et2-selection-changed", suppressPreview, {capture: true}));
		this.preview([], nm);

		// Remove from nm immediately so the user gets immediate feedback, we send an error message later in case something went wrong
		this.refresh(nm, messages.msg, Et2DatagridUpdateTypes.DELETE);

		// thev 4th param indicates if it is a normal move messages action. if not the action is a move2.... (archiveFolder) action
		const isArchiveShortcut = _action.id.substr(0,4)=='move'&&_action.id.substr(4,1)=='2';
		const classicMove = () => egw.json('mail.EGroupware\\Mail\\Ui.ajax_copyMessages',[target, messages, 'move', (isArchiveShortcut?'2':'_') ], () =>{
			self.unlockTree();

			// Server response may contain refresh, but it's always delete
			// Refresh list if current view is the target (happens when pasting)
			const tree = self.et2.getWidgetById('nm[foldertree]');
			if(nm && tree && target == tree.getValue())
			{
				// Can't trust the sorting, needs to be full refresh
				nm.refresh();
			}
		}).sendRequest(true);

		// Fast client-side JMAP path for the common case, falling back to the classic ajax call
		// unchanged for anything else (see tryJmapMove()). Reconciles the optimistic removal
		// above on failure either way - a message that never actually moved must come back, not
		// silently vanish until the next reload reveals it.
		Promise.resolve(this.tryJmapMove(target, messages, isArchiveShortcut, classicMove) ?? classicMove())
			.then(() =>
			{
				if (!isArchiveShortcut) this.rememberUsedFolder('move', target);
			})
			.catch((e) =>
			{
				this.egw.message(e?.message || this.egw.lang('Failed to move messages'), 'error');
				if (!messages['all']) nm.refresh();
			});
	}

	/**
	 * copy - implementation of the move action from drag n drop
	 *
	 * @param _action
	 * @param _senders - the representation of the elements dragged
	 * @param _target - the representation of the target
	 */
	copy(_action,_senders,_target) {
		this.checkAllSelected(_action,_senders,_target,true);
	}

	/**
	 * copy2Folder - implementation of the copy action from action menu
	 *
	 * @param _action _action.id holds folder target information
	 * @param _elems - the representation of the elements to be affected
	 */
	copy2Folder(_action, _elems) {
		this.copy(_action, _elems, null);
	}

	/**
	 * Try the fast client-side JMAP copy path - MailJmap.copyMessages() for an explicit selection,
	 * or copyAllMatching() for "select all matching the current filter" - within one account.
	 * Cross-account copies fall through to the classic path (copyMessages()/copyAllMatching() both
	 * throw for those). Returns null if not applicable (caller falls back to the unchanged classic
	 * call directly); otherwise a Promise that either succeeds via JMAP or, on any failure, falls
	 * back to that same classic call. Mirrors tryJmapMove() exactly, minus the "move to
	 * archive" shortcut concept, which doesn't apply to copy.
	 */
	private tryJmapCopy(target : string, messages : any, classicCopy : () => Promise<any>) : Promise<any> | null
	{
		const sepIndex = target.indexOf('::');
		const targetProfileID = sepIndex > 0 ? target.substring(0, sepIndex) : '';
		const targetFolderPath = sepIndex > 0 ? target.substring(sepIndex + 2) : '';
		if (!targetProfileID || !targetFolderPath)
		{
			return null;
		}
		if (messages['all'])
		{
			return this.jmap.copyAllMatching(this.buildJmapQuery(messages), targetProfileID, targetFolderPath)
				.then(() => this.showMoveOrCopyMessage('copy', messages, targetFolderPath))
				.catch((e) => this.handleJmapError(e, classicCopy));
		}
		if (!Array.isArray(messages.msg) || !messages.msg.length)
		{
			return null;
		}
		// doc/ai/projects/mail-threaded-view.md, "Bulk actions on collapsed thread rows" - see
		// tryJmapDelete()'s identical comment.
		return this.jmap.expandThreadRowIds(messages.msg).then((expandedIds) =>
		{
			const references = expandedIds.map((id : string) => this.jmap.messageReference(id));
			return this.jmap.copyMessages(references, targetProfileID, targetFolderPath);
		}).then(() => this.showMoveOrCopyMessage('copy', messages, targetFolderPath))
			.catch((e) => this.handleJmapError(e, classicCopy));
	}

	/**
	 * callCopy - implementation of the copy action from drag n drop
	 *
	 * @param _action
	 * @param _senders - the representation of the elements dragged
	 * @param _target - the representation of the target
	 * @param _allMessagesChecked
	 */
	callCopy(_action,_senders,_target,_allMessagesChecked) {
		const target = _action.id == 'drop_copy_mail' ? _target.id : _action.id.substr(5);
		const messages = this.getFormData(_senders);
		if (typeof _allMessagesChecked=='undefined') _allMessagesChecked=false;
		// TODO: Write move/copy function which cares about doing the same stuff
		// as the "onNodeSelect" function!
		messages['all'] = _allMessagesChecked;
		if (messages['all']=='cancel') return false;
		if (messages['all']) messages['activeFilters'] = this.getActiveFilters(_action);
		const self = this;
		const classicCopy = () => egw.json('mail.EGroupware\\Mail\\Ui.ajax_copyMessages',[target, messages],() =>{self.unlockTree();})
			.sendRequest();
		// Server response contains refresh

		// Fast client-side JMAP path for the common case, falling back to the classic ajax call
		// unchanged for anything else (see tryJmapCopy()). No optimistic UI change to
		// reconcile here (copy never removes/alters the source row), but still needs a message on
		// failure - handleJmapError() no longer shows one itself.
		Promise.resolve(this.tryJmapCopy(target, messages, classicCopy) ?? classicCopy())
			.then(() => this.rememberUsedFolder('copy', target))
			.catch((e) => this.egw.message(e?.message || this.egw.lang('Failed to copy messages'), 'error'));
	}

	/**
	 * Static config for the "Move selected to"/"Copy selected to" quick-submenus - see
	 * rememberUsedFolder()/updateFolderQuickAction(). Both kinds work identically, just with
	 * different preference keys, action ids and captions.
	 */
	private static readonly FOLDER_QUICK_ACTIONS = {
		move: {
			prefKey: 'moveFolderUsage', actionId: 'moveto', actionPrefix: 'move_',
			caption: 'Move selected to', icon: 'move', onExecute: 'javaScript:app.mail.move2Folder'
		},
		copy: {
			prefKey: 'copyFolderUsage', actionId: 'copyto', actionPrefix: 'copy_',
			caption: 'Copy selected to', icon: 'copy', onExecute: 'javaScript:app.mail.copy2Folder'
		},
	};

	/**
	 * A target folder's recorded usage: how often, and when it was last used. 'count' alone used
	 * to be stored directly as the preference value (ticket #124271: a folder someone just started
	 * using heavily could never outrank an old habit on count alone, and the fix needs 'last' to
	 * show it anyway, ranked by recency) - usageCount()/usageLast() below still read a plain number
	 * as a pre-#124271 entry with no recency info yet, so an existing preference needs no migration.
	 */
	private static usageCount(entry : number | { count : number, last : number }) : number
	{
		return typeof entry == 'number' ? entry : (entry?.count || 0);
	}

	private static usageLast(entry : number | { count : number, last : number }) : number
	{
		return typeof entry == 'number' ? 0 : (entry?.last || 0);
	}

	/**
	 * Bump the use-counter for a move/copy target folder, entirely client-side: stored as an implicit
	 * preference (mail/moveFolderUsage or mail/copyFolderUsage, {"<profileID>::<folder>": {count,
	 * last}, ...}) via egw.preference()/set_preference() - same mechanism already used for e.g. the
	 * per-profile "last folder" pref (see onNodeSelect() above) - and immediately reflected in the
	 * quick-submenu via updateFolderQuickAction(), without waiting for any server round trip.
	 * Deliberately not tracked server-side: the JMAP fast move/copy path (tryJmapMove()/
	 * tryJmapCopy()) never touches the server's ajax_copyMessages() at all, so a server-side counter
	 * (what both used to be, see mail_ui::get_actions()'s pre-195852cc34 history for move) silently
	 * stops updating for exactly the common case.
	 *
	 * @param kind 'move' or 'copy'
	 * @param target string "<profileID>::<folder>" target, as built by callMove()/callCopy()
	 */
	private rememberUsedFolder(kind : 'move' | 'copy', target : string) : void
	{
		if (!target || target.indexOf('::') < 0) return;
		const cfg = MailApp.FOLDER_QUICK_ACTIONS[kind];
		const usage : Record<string, number | { count : number, last : number }> =
			Object.assign({}, this.egw.preference(cfg.prefKey, 'mail') || {});
		usage[target] = {count: MailApp.usageCount(usage[target]) + 1, last: Date.now()};
		// Keep the stored list from growing without bound, well beyond the 10+5 actually shown -
		// but a just-started-on-today folder (low count, high 'last') has to survive this just as
		// long as an old habit (high count) does, or it can never reach the "last used" slice
		// below for long enough to show up there either (#124271's whole point).
		const keys = Object.keys(usage);
		if (keys.length > 30)
		{
			const keepByCount = keys.slice().sort((a, b) => MailApp.usageCount(usage[b]) - MailApp.usageCount(usage[a])).slice(0, 30);
			const keepByRecency = keys.slice().sort((a, b) => MailApp.usageLast(usage[b]) - MailApp.usageLast(usage[a])).slice(0, 10);
			const keep = new Set([...keepByCount, ...keepByRecency]);
			keys.forEach((k) => { if (!keep.has(k)) delete usage[k]; });
		}
		this.egw.set_preference('mail', cfg.prefKey, usage);
		this.updateFolderQuickAction(kind, usage);
	}

	/**
	 * (Re)build the "Move selected to"/"Copy selected to" quick-submenu from its usage preference
	 * and merge it into the nextmatch's live action definitions: the 10 highest-used target folders,
	 * then (ticket #124271 - a folder someone just started using a lot could never outrank an old,
	 * higher-count habit) up to 5 more of the most RECENTLY used ones not already among those 10,
	 * oldest first - so the single most-recently-used target ends up in the very last row, easiest
	 * to spot right after a move/copy - separated from the top 10 by a menu separator
	 * (EgwPopupActionImplementation groups/separates a submenu's children by their own 'group' - see
	 * its own _groupLayers()/_buildMenuLayer()).
	 *
	 * Et2Nextmatch (unlike the legacy nextmatch_widget) has no set_actions()/options.actions - actions
	 * are pushed through its reactive `actions` property (Et2Widget.ts's `set actions()`), which feeds
	 * Et2NextmatchActionController.initActions() -> EgwAction.updateActions(). That's a real
	 * add-or-update merge keyed by action id (see EgwAction.ts), not a destructive replace, so handing
	 * it just the one changed key here correctly leaves every other action (open/reply/.../the other
	 * kind's quick-submenu) untouched - no need to read back/clone the current action set first.
	 *
	 * The 'moveto'/'copyto' action ids already exist (see mail_ui::get_actions()'s placeholders,
	 * defined directly above "Move to archive" so that's where they stay - updateActions() updates an
	 * existing action in place rather than re-appending it, so this never needs to set the group here.
	 * With no usage yet (no children at all), the action is left with no children - its 'enabled'
	 * callback (folderQuickActionEnabled() below) then greys it out via the normal disabled styling,
	 * staying visible since 'hideOnDisabled' defaults to false.
	 *
	 * @param kind 'move' or 'copy'
	 * @param usage optional already-loaded usage preference, to avoid re-reading it
	 */
	private updateFolderQuickAction(kind : 'move' | 'copy', usage? : Record<string, number | { count : number, last : number }>) : void
	{
		const cfg = MailApp.FOLDER_QUICK_ACTIONS[kind];
		usage = usage || this.egw.preference(cfg.prefKey, 'mail') || {};
		const nm : any = this.et2.getWidgetById(this.nm_index);
		if (!nm) return;
		const currentFolder = nm.activeFilters?.selectedFolder;
		const candidates = Object.keys(usage).filter(target => target !== currentFolder);
		const top = candidates.slice().sort((a, b) => MailApp.usageCount(usage[b]) - MailApp.usageCount(usage[a])).slice(0, 10);
		const topSet = new Set(top);
		// Picks the 5 most recent not-already-in-top candidates, then reverses that selection so
		// the single most-recently-used one ends up in the very last row - easiest to spot right
		// after making a move/copy, rather than straight after the separator.
		const recent = candidates.filter(target => !topSet.has(target) && MailApp.usageLast(usage[target]) > 0)
			.sort((a, b) => MailApp.usageLast(usage[b]) - MailApp.usageLast(usage[a]))
			.slice(0, 5)
			.reverse();
		const ftree : any = this.et2.getWidgetById(this.nm_index + '[foldertree]');
		const children = {};
		[...top, ...recent].forEach((target, index) =>
		{
			// Always prefix with the account's own email address - folder names like "Sent"/"Trash"
			// are common across accounts, and target itself (used for storage/lookup/sorting
			// throughout this method) is always the full "<profileID>::<folder>" string, so different
			// accounts' folders are never confused regardless of their hierarchy separator or
			// namespace prefix; this is purely about the caption not being ambiguous to the user.
			const sepIndex = target.indexOf('::');
			const profileID = target.substring(0, sepIndex);
			// Fallback for a folder whose tree node isn't currently loaded (lazy per-level loading) -
			// no "<profileID>::" prefix, and run through translation like the server side's lang($folder)
			// does, so standard folder names (INBOX, Trash, ...) still show localized.
			let caption = this.egw.lang(target.substring(sepIndex + 2));
			const label = ftree?.getLabel ? ftree.getLabel(target) : null;
			if (label) caption = label.replace(this._unseen_regexp, '');
			// Use the account's bare email address, not its (possibly long) configured identity
			// label - see mail_tree::getAccountsRootNode()'s 'email' node data.
			const accountEmail = ftree?.getNode ? ftree.getNode(profileID)?.data?.email : null;
			if (accountEmail) caption = accountEmail + ': ' + caption;
			children[cfg.actionPrefix + target] = {
				caption: caption,
				icon: cfg.icon,
				onExecute: cfg.onExecute,
				allowOnMultiple: true,
				// group 0 for the top-used folders, group 1 for the "also recently used" ones below
				// them - only populated/separated when recent.length > 0
				group: index < top.length ? 0 : 1,
			};
		});
		nm.actions = {
			[cfg.actionId]: {
				caption: this.egw.lang(cfg.caption),
				icon: cfg.icon,
				children: children,
			}
		};
	}

	/**
	 * 'enabled' callback for the 'moveto'/'copyto' quick-submenus (see mail_ui::get_actions() and
	 * updateFolderQuickAction() above) - grays them out via the normal disabled styling while there's
	 * nothing to move/copy to yet, instead of leaving them permanently clickable-but-inert.
	 *
	 * @param _action the 'moveto'/'copyto' EgwAction itself, kept in sync by updateFolderQuickAction()
	 */
	folderQuickActionEnabled(_action) : boolean
	{
		return !!_action?.children?.length;
	}

	/**
	 * addFolder - implementation of the AddFolder action of right click options on the tree
	 *
	 * @param _action
	 * @param _senders - the representation of the tree leaf to be manipulated
	 */
	addFolder(_action,_senders) {
		//action.id == 'add'
		//_senders.iface.id == target leaf / leaf to edit
		this.promptAddFolder(_senders[0].id);
	}

	/**
	 * Ask for the name of a new folder below the given one, and create it
	 *
	 * A name the mail server can not use as it is (see MailJmap.folderNameError()) is refused
	 * with the reason, and the prompt comes back with what the user typed, to correct it.
	 *
	 * @param parentTreeId tree id of the folder (or account) to add the new folder to
	 * @param value name to prefill the prompt with
	 */
	private promptAddFolder(parentTreeId : string, value : string = '')
	{
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		const OldFolderName = ftree.getLabel(parentTreeId).replace(this._unseen_regexp,'');
		const buttons = [
			{label: this.egw.lang("Add"), id: "add", image:'plus', "class": "ui-priority-primary", "default": true},
			{label: this.egw.lang("Cancel"), id: "cancel", image:'cancelDialog'}
		];
		Et2Dialog.show_prompt((_button_id, _value) =>
			{
				if (_button_id !== "add" || !_value || !_value.length) return;

				const nameError = this.jmap.folderNameError(parentTreeId.split('::')[0], _value);
				if (nameError)
				{
					this.egw.message(nameError, 'error');
					this.promptAddFolder(parentTreeId, _value);
					return;
				}
				this.jmapAddFolder(parentTreeId, _value);
			},
		this.egw.lang("Enter the name for the new Folder:"),
		this.egw.lang("Add a new Folder to %1:",OldFolderName),
		value, buttons);
	}

	/**
	 * Client-side JMAP create-folder path - MailJmap.createMailbox(). Refreshes the parent's tree
	 * level on success; on failure shows the error directly - no classic fallback any more
	 * (mail_ui::ajax_addFolder()/FolderHandler::addFolder() removed 2026-09-08, see
	 * doc/ai/projects/mail-folder-tree-jmap.md).
	 */
	private jmapAddFolder(parentTreeId : string, name : string) : Promise<any>
	{
		const [profileID, parentPath] : [string, string] = parentTreeId.indexOf('::') !== -1 ?
			parentTreeId.split('::', 2) as [string, string] : [parentTreeId, ''];

		// Stalwart has no real nesting under INBOX - Sent/Trash/Drafts/... and migrated folders
		// are all top-level siblings of it (see getRootFolders()'s parentId:null query) - creating
		// "under Inbox" the way users used to in Dovecot must create a sibling instead, never a
		// real child of Inbox
		const effectiveParentPath = parentPath === 'INBOX' ? '' : parentPath;

		return this.jmap.createMailbox(profileID, effectiveParentPath, name).then(() =>
		{
			return this.refreshFolderLevel(profileID, effectiveParentPath);
		}).catch((e) => this.egw.message(e.message, 'error'));
	}

	/**
	 * renameFolder - implementation of the RenameFolder action of right click options on the tree
	 *
	 * @param _action
	 * @param _senders - the representation of the tree leaf to be manipulated
	 */
	renameFolder(_action,_senders) {
		//action.id == 'rename'
		//_senders.iface.id == target leaf / leaf to edit
		this.promptRenameFolder(_senders[0].id);
	}

	/**
	 * Ask for the new name of the given folder, and rename it
	 *
	 * A name the mail server can not use as it is (see MailJmap.folderNameError()) is refused
	 * with the reason, and the prompt comes back with what the user typed, to correct it.
	 *
	 * @param treeId tree id of the folder to rename
	 * @param value name to prefill the prompt with, default the folder's current name
	 */
	private promptRenameFolder(treeId : string, value? : string)
	{
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		const OldFolderName = ftree.getLabel(treeId).replace(this._unseen_regexp,'');
		const buttons = [
			{label: this.egw.lang("Rename"), id: "rename", "class": "ui-priority-primary", image: 'edit', "default": true},
			{label: this.egw.lang("Cancel"), id: "cancel", image:'cancelDialog'}
		];
		Et2Dialog.show_prompt((_button_id, _value) =>
			{
				if (_button_id !== "rename" || !_value || !_value.length) return;

				const nameError = this.jmap.folderNameError(treeId.split('::')[0], _value);
				if (nameError)
				{
					this.egw.message(nameError, 'error');
					this.promptRenameFolder(treeId, _value);
					return;
				}
				this.jmapRenameFolder(treeId, _value);
			},
		this.egw.lang("Rename Folder %1 to:",OldFolderName),
		this.egw.lang("Rename Folder %1 ?",OldFolderName),
		value ?? OldFolderName, buttons);
	}

	/**
	 * Client-side JMAP rename path - MailJmap.renameMailbox() (same parent, new leaf name only -
	 * matches the removed classic ajax_renameFolder()'s own "rename in place" semantics, no move).
	 * Refreshes the parent's tree level on success; on failure shows the error directly - no
	 * classic fallback any more (mail_ui::ajax_renameFolder()/FolderHandler::renameFolder()
	 * removed 2026-09-08, see doc/ai/projects/mail-folder-tree-jmap.md).
	 *
	 * treeId is never a bare account-root id in practice - checkFolderNoSelect() disables the
	 * Rename action entirely for one - but this stays defensive (a plain error instead of a crash
	 * a few lines down) in case some other caller ever passes one anyway.
	 */
	private jmapRenameFolder(treeId : string, newName : string) : Promise<any>
	{
		if (treeId.indexOf('::') === -1)
		{
			this.egw.message(this.egw.lang('An account itself cannot be renamed here.'), 'error');
			return Promise.resolve();
		}
		const [profileID, path] : [string, string] = treeId.split('::', 2) as [string, string];
		const parentPath = path.includes('/') ? path.substring(0, path.lastIndexOf('/')) : '';

		return this.jmap.renameMailbox(profileID, path, newName).then(() =>
		{
			return this.refreshFolderLevel(profileID, parentPath);
		}).catch((e) => this.egw.message(e.message, 'error'));
	}

	/**
	 * moveFolder - implementation of the MoveFolder action on the tree
	 *
	 * @param {egwAction} _action
	 * @param {egwActionObject[]} _senders - the representation of the tree leaf to be manipulated
	 * @param {egwActionObject} destination Drop target egwActionObject representing the destination
	 */
	moveFolder(_action,_senders,destination) {
		if(!destination || !destination.id)
		{
			egw.debug('warn', "Move folder, but no target");
			return;
		}
		const sourceProfile = _senders[0].id.split('::');
		const targetProfile = destination.id.split('::');
		if (sourceProfile[0]!=targetProfile[0])
		{
			egw.message(this.egw.lang('Moving Folders from one Mailaccount to another is not supported'), 'error');
			return;
		}
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		const src_label = _senders[0].id.replace(/^[0-9]+::/,'');
		const dest_label = destination.id.replace(/^[0-9]+::/,'');

		const callback = (_button) =>
		{
			if (_button == Et2Dialog.YES_BUTTON)
			{
				egw.appName = 'mail';
				egw.message(egw.lang('Folder %1 is moving to folder %2', src_label, dest_label));
				egw.loading_prompt('mail_moveFolder', true, '', '#egw_fw_basecontainer');
				for (let i = 0; i < _senders.length; i++)
				{
					this.jmapMoveFolder(_senders[i].id, destination.id)
						.finally(() =>
							{
								// Move is done (successfully or not), remove loading
								const id = destination.id.split('::');
								//refersh the top parent
								ftree.refreshItem(id[0], null);
								egw.loading_prompt('mail_moveFolder', false);
							}
						);
				}
			}
		};
		Et2Dialog.show_dialog(callback, this.egw.lang('Are you sure you want to move folder %1 to folder %2?',
			src_label, dest_label), this.egw.lang('Move folder'), {}, Et2Dialog.BUTTONS_YES_NO, Et2Dialog.WARNING_MESSAGE);
	}

	/**
	 * Client-side JMAP move path - MailJmap.moveMailbox(). Same-account only (moveFolder() already
	 * rejected a cross-account move before ever reaching this). Refreshes *both* the source's old
	 * parent level and the destination level on success (the moved node disappears from one,
	 * appears in the other); on failure shows the error directly - no classic fallback any more
	 * (mail_ui::ajax_MoveFolder()/FolderHandler::moveFolder() removed 2026-09-08, see
	 * doc/ai/projects/mail-folder-tree-jmap.md).
	 *
	 * sourceTreeId is never a bare account-root id in practice - checkFolderNoSelect() disables
	 * dragging one as a move source entirely - but this stays defensive (a plain error instead of
	 * a crash a few lines down) in case some other caller ever passes one anyway.
	 */
	private jmapMoveFolder(sourceTreeId : string, destTreeId : string) : Promise<any>
	{
		if (sourceTreeId.indexOf('::') === -1)
		{
			this.egw.message(this.egw.lang('An account itself cannot be moved here.'), 'error');
			return Promise.resolve();
		}
		const [profileID, sourcePath] : [string, string] = sourceTreeId.split('::', 2) as [string, string];
		const sourceParentPath = sourcePath.includes('/') ? sourcePath.substring(0, sourcePath.lastIndexOf('/')) : '';
		const destPath = destTreeId.indexOf('::') !== -1 ? destTreeId.split('::', 2)[1] : '';

		return this.jmap.moveMailbox(profileID, sourcePath, destPath).then(() =>
		{
			return Promise.all([
				this.refreshFolderLevel(profileID, sourceParentPath),
				this.refreshFolderLevel(profileID, destPath),
			]);
		}).catch((e) => this.egw.message(e.message, 'error'));
	}

	/**
	 * deleteFolder - implementation of the DeleteFolder action of right click options on the tree
	 *
	 * @param _action
	 * @param _senders - the representation of the tree leaf to be manipulated
	 */
	deleteFolder(_action,_senders)
	{
		//action.id == 'delete'
		//_senders.iface.id == target leaf / leaf to edit
		const ftree = this.et2.getWidgetById(this.nm_index + '[foldertree]');
		const OldFolderName = ftree.getLabel(_senders[0].id).replace(this._unseen_regexp, '');
		const buttons = [
			{label: this.egw.lang("Yes"), id: "delete", "class": "ui-priority-primary", "default": true, image: "check"},
			{label: this.egw.lang("Cancel"), id: "cancel", image: "cancel"}
		];
		Et2Dialog.show_dialog((_button_id, _value) =>
			{
				switch (_button_id)
				{
					case "delete":
						this.jmap.invalidateQuota(_senders[0].id.split('::', 1)[0]);
						this.jmapDeleteFolder(_senders[0].id);
						return;
					case "cancel":
				}
			},
			this.egw.lang("Do you really want to DELETE Folder %1 ?", OldFolderName) + " " + (ftree.hasChildren(_senders[0].id) ? this.egw.lang("All subfolders will be deleted too, and all messages in all affected folders will be lost") : this.egw.lang("All messages in the folder will be lost")),
			this.egw.lang("DELETE Folder %1 ?", OldFolderName),
			OldFolderName, buttons);
	}

	/**
	 * Client-side JMAP delete path - MailJmap.deleteMailbox(). Refreshes the parent's tree level
	 * on success; on failure shows the error directly - no classic fallback any more
	 * (mail_ui::ajax_deleteFolder()/FolderHandler::deleteFolder() removed 2026-09-08, see
	 * doc/ai/projects/mail-folder-tree-jmap.md).
	 *
	 * treeId is never a bare account-root id in practice - checkFolderNoSelect() disables the
	 * Delete action entirely for one - but this stays defensive (a plain error instead of a crash
	 * a few lines down) in case some other caller ever passes one anyway.
	 */
	private jmapDeleteFolder(treeId : string) : Promise<any>
	{
		if (treeId.indexOf('::') === -1)
		{
			this.egw.message(this.egw.lang('An account itself cannot be deleted here.'), 'error');
			return Promise.resolve();
		}
		const [profileID, path] : [string, string] = treeId.split('::', 2) as [string, string];
		const parentPath = path.includes('/') ? path.substring(0, path.lastIndexOf('/')) : '';

		return this.jmap.deleteMailbox(profileID, path).then(() =>
		{
			return this.refreshFolderLevel(profileID, parentPath);
		}).catch((e) => this.egw.message(e.message, 'error'));
	}

	/**
	 * Send names of uploaded files (again) to server, to process them: either copy to vfs or ask overwrite/rename
	 *
	 * @param _event
	 * @param _file_count
	 * @param {string?} _path where the file is uploaded to, default current directory
	 */
	uploadForImport(_event, _file_count, _path)
	{
		// path is probably not needed when uploading for file; maybe it is when from vfs
		if(typeof _path == 'undefined')
		{
			//_path = this.get_path();
		}
		if (_file_count && Object.keys(_event.data.getValue() || {}).length > 0)
		{
			const widget = _event.data;
//			var request = new egw_json_request('EGroupware\\Mail\\Ui::ajax_importMessage', ['upload', widget.getValue(), _path], this);
//			widget.set_value('');
//			request.sendRequest();//false, this._upload_callback, this);
			this.et2_obj.submit();
		}
	}

	/**
	* Upload for import (VFS)
	*
	* @param {egw object} _egw
	* @param {widget object} _widget
	* @param {window object} _window
	*/
	vfsUploadForImport(_egw, _widget, _window) {
		if (!_widget || Object.keys(_widget).length === 0) return;
		if (Object.keys(_widget.getValue() || {}).length > 0)
		{
			this.et2_obj.submit();
		}
	}

	/**
	 * Focus handler for folder, address, reject textbox/taglist to automatic check associated radio button
	 *
	 * @param {event} _ev
	 * @param {object} _widget taglist
	 *
	 */
	sieveFocusRadioBtn(_ev, _widget)
	{
		_widget.getRoot().getWidgetById('action').set_value(_widget.id.replace(/^action_([^_]+)_text$/, '$1'));
	}

	/**
	 * Select all aliases
	 *
	 */
	sieveVacAllAliases()
	{
		let aliases = [];
		let tmp = [];
		const addr = this.et2.getWidgetById('addresses');
		const addresses = this.et2.getArrayMgr('sel_options').data.addresses;

		for(const id in addresses) aliases.push(id);
		if (addr)
		{
			tmp = aliases.concat(addr.get_value());

			// returns de-duplicate items of an array
			const deDuplicator = (item,pos) =>
			{
				return tmp.indexOf(item) == pos;
			};

			aliases = tmp.filter(deDuplicator);
			addr.set_value(aliases);
		}
	}

	/**
	 * Disable/Enable date widgets on vacation seive rules form when status is "by_date"
	 *
	 */
	vacationFilterStatusChange()
	{
		const status = this.et2.getWidgetById('status');
		const s_date = this.et2.getWidgetById('start_date');
		const e_date = this.et2.getWidgetById('end_date');
		const by_date_label = this.et2.getWidgetById('by_date_label');

		if (status && s_date && e_date && by_date_label)
		{
			s_date.set_disabled(status.get_value() != "by_date");
			e_date.set_disabled(status.get_value() != "by_date");
			by_date_label.set_disabled(status.get_value() != "by_date");
		}
	}

	/**
	 * action - handling actions on sieve rules
	 *
	 * @param _type - action name
	 * @param _selected - selected row from the sieve rule list
	 */
	action(_type, _selected)
	{
		let  actionData ;
		const that = this;
		const typeId = _type.id;
		let linkData = '';
		const ruleID = ((_selected[0].id.split("_").pop()) - 1); // subtract the row id from 1 because the first row id is reserved by grid header
		if (_type)
		{

			switch (_type.id)
			{
				case 'delete':

					const callbackDeleteDialog = (button_id) =>
					{
						if (button_id == Et2Dialog.YES_BUTTON)
						{
							actionData = _type.parent.data.widget.getArrayMgr('content');
							that.sieveDoAction(typeId, actionData['data'], ruleID);
						}
					};
					Et2Dialog.show_dialog(callbackDeleteDialog, this.egw.lang("Do you really want to DELETE this Rule"), this.egw.lang("Delete"), {}, Et2Dialog.BUTTONS_YES_NO, Et2Dialog.WARNING_MESSAGE);

					break;
				case 'add'	:
					linkData = "mail.mail_sieve.edit";
					this.egw.open_link(linkData,'_blank',"600x690");
					break;
				case 'edit'	:
					linkData = "mail.mail_sieve.edit&ruleID="+ruleID;
					this.egw.open_link(linkData,'_blank',"600x690");
					break;
				case 'enable':
					actionData = _type.parent.data.widget.getArrayMgr('content');
					this.sieveDoAction(typeId,actionData['data'],ruleID);
					break;
				case 'disable':
					actionData = _type.parent.data.widget.getArrayMgr('content');
					this.sieveDoAction(typeId,actionData['data'],ruleID);
					break;

			}
		}

	}

	/**
	* Send back sieve action result to server
	*
	* Named sieveDoAction() rather than _do_action() to avoid an incompatible-override collision
	* with EgwApp._do_action(action_id, selected) - a documented generic extension point called by
	* EgwApp.action(), but action() (see this class's own override just above) is ALSO fully
	* overridden here to call this method directly with its own 4-arg sieve-specific shape, so
	* there was never any real shared behavior between the two, just an accidental same name.
	*
	* @param {string} _typeID action name
	* @param {object} _data content
	* @param {string} _selectedID selected row id
	* @param {string} _msg message
	*
	*/
	sieveDoAction(_typeID, _data,_selectedID,_msg?)
	{
		if (_typeID && _data)
		{
			const request = this.egw.json('mail.mail_sieve.ajax_action', [_typeID,_selectedID,_msg],null,null,true);
			request.sendRequest();
		}
	}

	/**
	* Send ajax request to server to refresh the sieve grid
	*/
	sieveRefresh()
	{
		this.et2.getInstanceManager().submit();
	}

	/**
	 * Select the right combination of the rights for radio buttons from the selected common right
	 *
	 * @param {Event} event
	 * @param {widget} widget common right selectBox
	 *
	 */
	aclCommonRightsSelector(event,widget)
	{
		const rowId = widget.id.replace(/[^0-9.]+/g, '');
		let rights = [];

		switch (widget.get_value())
		{
			case 'custom':
				break;
			case 'aeiklprstwx':
				rights = widget.get_value().replace(/[k,x,t,e]/g,"cd").split("");
				break;
			default:
				rights = widget.get_value().split("");
		}
		if (rights.length > 0)
		{
			for (let i=0;i<this.aclRights.length;i++)
			{
				const rightsWidget = this.et2.getWidgetById(rowId+'[acl_' + this.aclRights[i]+ ']');
				rightsWidget.set_value((rights.indexOf(this.aclRights[i]) != -1 )?true:false);
				if ((rights.indexOf('c') == -1 && ['k','x'].indexOf(this.aclRights[i]) > -1)
						|| (rights.indexOf('d') == -1 && ['e','x','t'].indexOf(this.aclRights[i]) > -1 ))
				{
					rightsWidget.set_readonly(false);
				}
			}
		}
	}

	/**
	 * Rights widgets of an ACL row, which aclAccountChanged() disabled (and were not readonly before)
	 */
	aclDisabledRows: {[rowId: string]: any[]} = {};

	/**
	 * Check a group picked in the ACL dialog can be used (Stalwart only)
	 *
	 * On Stalwart only groups with a principal (ACL group or shared mailbox) can be used.
	 * For other groups the row's rights get disabled and the account select shows a warning,
	 * an admin can change a group without email to an ACL group.
	 *
	 * @param {Event} _event
	 * @param {Et2SelectAccount} _widget account select of the row
	 */
	aclAccountChanged(_event: Event, _widget: any)
	{
		if (this.et2.getArrayMgr('content').getEntry('acl_group_check') !== true) return;

		const rowId = _widget.id.replace(/[^0-9.]+/g, '');
		const groupId = parseInt(Array.isArray(_widget.value) ? _widget.value[0] : _widget.value);
		// a user or free entry is always usable, a group gets checked below
		this.aclDisableRow(rowId, _widget, false);
		if (!(groupId < 0)) return;

		const searchOptions: any = this.et2.getWidgetById('mailbox')?.searchOptions || {};
		const acc_id = searchOptions.acc_id ?? searchOptions.mailaccount;
		this.egw.request('mail.mail_acl.ajax_groupAclUsable', [acc_id, groupId]).then((state: any) =>
		{
			// the selection changed meanwhile
			if (!state || state.usable || parseInt(Array.isArray(_widget.value) ? _widget.value[0] : _widget.value) !== groupId) return;

			this.aclDisableRow(rowId, _widget, this.egw.lang('Group %1 can not be used in an ACL, only ACL groups and shared mailboxes can.', state.name));

			if (!this.egw.user('apps')?.admin || state.has_email) return;

			Et2Dialog.show_dialog((button_id) =>
			{
				if (button_id !== Et2Dialog.YES_BUTTON) return;

				this.egw.request('mail.mail_acl.ajax_setGroupAclMode', [acc_id, groupId]).then((newState: any) =>
				{
					if (newState?.usable)
					{
						this.aclDisableRow(rowId, _widget, false);
					}
				});
			}, this.egw.lang('Change group %1 to an ACL group?', state.name), this.egw.lang('Mail ACL'), {},
				Et2Dialog.BUTTONS_YES_NO, Et2Dialog.WARNING_MESSAGE, undefined, this.egw);
		});
	}

	/**
	 * Disable the rights of an ACL row and show a warning on its account select, or enable them again
	 *
	 * @param {string} rowId
	 * @param {Et2SelectAccount} accountWidget
	 * @param {string|false} warning message to disable, false to enable again
	 */
	aclDisableRow(rowId: string, accountWidget: any, warning: string|false)
	{
		if (warning === false)
		{
			if (!this.aclDisabledRows[rowId]) return;
			this.aclDisabledRows[rowId].forEach(widget => widget.set_readonly(false));
			delete this.aclDisabledRows[rowId];
			accountWidget.set_validation_error(false);
			accountWidget.validate();
			return;
		}
		// the mobile template has no widgets for some rights
		const widgets = ['acl', ...this.aclRights.map(right => 'acl_'+right), 'acl_recursive']
			.map(name => this.et2.getWidgetById(rowId+'['+name+']'))
			.filter(widget => widget && !widget.readonly);
		widgets.forEach(widget => widget.set_readonly(true));
		this.aclDisabledRows[rowId] = [...(this.aclDisabledRows[rowId] || []), ...widgets];
		accountWidget.set_validation_error(warning);
	}

	/**
	 *
	 * Choose the right common right option for common ACL selecBox
	 *
	 * Named aclRightChanged() rather than aclCommonRights() to avoid colliding with the
	 * aclCommonRights: any[] property above - a later same-named class member always
	 * overwrites an earlier one on the prototype (same root cause as the compose/
	 * MailCompose collision, see project-mail-jquery-removal memory), which had made
	 * every `this.aclCommonRights.xxx` read below actually call this method's own
	 * `.length`/(nonexistent) `.indexOf` instead of the real array.
	 *
	 * @param {Event} event
	 * @param {widget} widget radioButton rights
	 *
	 */
	aclRightChanged(event, widget)
	{
		const rowId = widget.id.replace(/[^0-9.]+/g, '');
		const aclCommonWidget = this.et2.getWidgetById(rowId + '[acl]');
		// Stalwart ties the 's' (Seen) and 'w' (Write) rights into one - the 'w' checkbox is
		// hidden (merged into 's'/"Seen", see acl_sw_tied/acl_write_hidden_class in
		// class.mail_acl.inc.php::edit()) and must always mirror 's', never set independently
		const tied = this.et2.getArrayMgr('content').getEntry('acl_sw_tied') === true;
		let rights = '';
		const selectedBox = widget.id;
		const virtualDelete = ['e','t','x'];
		const virtualCreate = ['k','x'];

		for (let i=0;i<this.aclRights.length;i++)
		{
			const rightsWidget = this.et2.getWidgetById(rowId+'[acl_' + this.aclRights[i]+ ']');
			if (selectedBox == rowId+'[acl_c]' && virtualCreate.indexOf(this.aclRights[i])>-1)
			{
				rightsWidget.set_value(false);
				rightsWidget.set_readonly(widget.get_value() == "true" ? true:false);
			}
			if (selectedBox == rowId+'[acl_d]' && virtualDelete.indexOf(this.aclRights[i])>-1)
			{
				rightsWidget.set_value(false);
				rightsWidget.set_readonly(widget.get_value() == "true" ? true:false);
			}
			if (tied && this.aclRights[i] == 's')
			{
				this.et2.getWidgetById(rowId+'[acl_w]').set_value(rightsWidget.get_value());
			}
			if (rightsWidget.get_value() == "true")
				rights += this.aclRights[i];
		}

		// same 's'-without-'w' stripping as tiedAclRightsAbbrvs() on the PHP side, so a rights
		// combination that's actually unreachable when tied (eg. 'lrs') still matches its
		// renamed preset (eg. 'lr') instead of falling through to "custom"
		// 'lrsw' (Lookup+Read+the combined Seen/Write checkbox, no insert/post) has no equivalent
		// in the untied list at all - the narrowest untied preset including 'w' ('ilprsw')
		// already bundles insert+post too - but post-tie it's the single most common "upgrade
		// read-only to read-write" action, so it needs its own preset (mirrors
		// tiedAclRightsAbbrvs() on the PHP side) or it falls through to "custom"
		const commonRights = tied
			? [...this.aclCommonRights.map(abbrv => (abbrv.indexOf('s') > -1 && abbrv.indexOf('w') == -1) ? abbrv.replace('s', '') : abbrv), 'lrsw']
			: this.aclCommonRights;

		for (let i=0;i<commonRights.length;i++)
		{
			if (rights.split("").sort().toString() == commonRights[i].split("").sort().toString())
				rights = commonRights[i];
		}
		if (commonRights.indexOf(rights) == -1 && rights !='lrswipcda')
		{
			aclCommonWidget.set_value('custom');
		}
		else if (rights =='lrswipcda')
		{
			aclCommonWidget.set_value('aeiklprstwx');
		}
		else
		{
			aclCommonWidget.set_value(rights);
		}
	}

	/**
	 * Open seive filter list
	 *
	 * @param {action} _action
	 * @param {sender} _senders
	 *
	 */
	editSieve(_action, _senders)
	{
		const acc_id = parseInt(_senders[0].id);

		const url = this.egw.link('/index.php',{
					'menuaction': 'mail.mail_sieve.index',
					'acc_id': acc_id,
					'ajax': 'true'
		});

		// an ugly hack for idots to show up sieve rules not in an iframe
		// but as new link, better to remove it after get rid of idots template
		if (typeof window.framework == 'undefined')
		{
			this.egw.open_link(url);
		}
		else
		{
			this.loadIframe(url);
		}
	}

	/**
	 * Load an url on an iframe
	 *
	 * @param {string} _url string egw url
	 * @param {iframe widget} _iFrame an iframe to be set if non, extra_iframe is default
	 *
	 * @return {boolean} return TRUE if success, and FALSE if iframe not given
	 */
	loadIframe(_url?, _iFrame?)
	{
		const mailSplitter = this.et2.getWidgetById('splitter');
		const quotaipercent = this.et2.getWidgetById('nm[quotainpercent]');
		const iframe = _iFrame || this.et2.getWidgetById('extra_iframe');
		if (typeof iframe != 'undefined' && iframe)
		{
			if (_url)
			{
				iframe.set_src(_url);
			}
			if (typeof mailSplitter != 'undefined' && mailSplitter && typeof quotaipercent != 'undefined')
			{
				mailSplitter.set_disabled(!!_url);
				quotaipercent.set_disabled(!!_url);
				iframe.set_disabled(!_url);
			}
			// extra_iframe used for showing up sieve rules
			// need some special handling for mobile device
			// as we wont have splitter, and also a fix for
			// iframe with display none
			if (iframe.id == "extra_iframe")
			{
				if (egwIsMobile())
				{
					const nm = this.et2.getWidgetById(this.nm_index);
					nm.set_disabled(!!_url);
					iframe.set_disabled(!_url);
				}
				// Set extra_iframe a class with height and width
				// and position relative, seems iframe display none
				// with 100% height/width covers mail tree and block
				// therefore block the click handling
				if (!iframe.disabled)
				{
					iframe.set_class('mail-index-extra-iframe');
				}
				else
				{
					iframe.set_class('');
				}
			}
			return true;
		}
		return false;
	}

	/**
	 * Edit vacation message
	 *
	 * @param {action} _action
	 * @param {sender} _senders
	 */
	editVacation(_action, _senders)
	{
		let acc_id;
		if (!Array.isArray(_senders))
		{
			// Coming from "on vacation" in nm header
			acc_id = parseInt(this.et2.getWidgetById('nm[foldertree]').value);
		}
		else
		{
			// Coming from tree
			acc_id = parseInt(_senders[0].id);
		}
		this.egw.open_link('mail.mail_sieve.editVacation&acc_id=' + acc_id, '_blank', '700x800');
	}

	subscriptionRefresh(_data)
	{
		console.log(_data);
	}

	/**
	 * Popup the subscription dialog
	 *
	 * @param {action} _action
	 * @param {sender} _senders
	 */
	editSubscribe(_action,_senders)
	{
		const acc_id = parseInt(_senders[0].id);
		this.egw.open_link('mail.EGroupware\\Mail\\Ui.subscription&acc_id='+acc_id, '_blank', '720x580');
	}

	/**
	 * Subscribe selected unsubscribed folder
	 *
	 * @param {action} _action
	 * @param {sender} _senders
	 */
	subscribeFolder(_action,_senders)
	{
		const mailbox = _senders[0].id.split('::');
		const folder = mailbox[1], acc_id = mailbox[0];
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		this.egw.message(this.egw.lang('Subscribe to Folder %1',ftree.getLabel(_senders[0].id).replace(this._unseen_regexp,'')), 'success');
		(this.tryJmapSetSubscribed(_senders[0].id, true) ??
			egw.json('mail.EGroupware\\Mail\\Ui.ajax_foldersubscription',[acc_id,folder,true]).sendRequest());
	}

	/**
	 * Try the fast client-side JMAP (un)subscribe path - MailJmap.setMailboxSubscribed(). No tree
	 * level refresh needed (unlike add/rename/move/delete) - the node's own id doesn't change, so
	 * just flip its `checked` field locally for instant feedback, matching the classic path's own
	 * fire-and-forget behaviour (it doesn't reshuffle the tree live either). On failure shows the
	 * error directly, there's no classic fallback (see folderTreeAutoload()'s docblock for why).
	 */
	private tryJmapSetSubscribed(treeId : string, subscribed : boolean) : Promise<any> | null
	{
		if (treeId.indexOf('::') === -1) return null;	// an account root has no subscription state
		const [profileID, path] : [string, string] = treeId.split('::', 2) as [string, string];

		return this.jmap.setMailboxSubscribed(profileID, path, subscribed).then(() =>
		{
			const ftree = this.et2?.getWidgetById(this.nm_index + '[foldertree]');
			const node = ftree?.getNode(treeId);
			if (node)
			{
				node.checked = subscribed;
				ftree.requestUpdate();
			}
		}).catch((e) => this.egw.message(e.message, 'error'));
	}

	/**
	 * Unsubscribe selected subscribed folder
	 *
	 * @param {action} _action
	 * @param {sender} _senders
	 */
	unsubscribeFolder(_action,_senders)
	{
		const mailbox = _senders[0].id.split('::');
		const folder = mailbox[1], acc_id = mailbox[0];
		const ftree = this.et2.getWidgetById(this.nm_index+'[foldertree]');
		this.egw.message(this.egw.lang('Unsubscribe from Folder %1',ftree.getLabel(_senders[0].id).replace(this._unseen_regexp,'')), 'success');
		(this.tryJmapSetSubscribed(_senders[0].id, false) ??
			egw.json('mail.EGroupware\\Mail\\Ui.ajax_foldersubscription',[acc_id,folder,false]).sendRequest());
	}

	/**
	 * Onclick for foldertree to (un)select children
	 *
	 * Used to (un)check node including all children
	 *
	 * @param {string} _id id of clicked node
	 * @param {et2_tree} _widget reference to tree widget
	 * @param {PoinerEvent} _ev
	 * @return {Promise<any>} resolves once the (un)check - including the "autoload subitems
	 *  first" case - is fully applied; subscriptionSubselect() chains onto this to know when
	 *  it's safe to record what changed.
	 */
	folderTreeSubselect(_id, _widget, _ev) : Promise<any>
	{
		const node = _widget.getNode(_id);
		// do we need to autoload the subitems first
		if (node.hasChildren && !node.children.length)
		{
			return _widget.refreshItem(_id).then(() => _widget.setSubChecked(_id, "toggle"));
		}
		return Promise.resolve(_widget.setSubChecked(_id, "toggle"));
	}

	/**
	 * mail.subscribe popup's own onclick (bound in subscriptionLoad(), replacing the
	 * template's static onclick="app.mail.folderTreeSubselect") - runs the same "(un)check
	 * including all children" behaviour, then records whatever it just changed.
	 */
	private subscriptionSubselect(_id : string, _widget : any, _ev : any) : void
	{
		Promise.resolve(this.folderTreeSubselect(_id, _widget, _ev)).then(() =>
			this.recordSubscriptionChange(_widget));
	}

	/**
	 * mail.subscribe popup load (et2_ready()'s 'mail.subscribe' case): try to replace the classic
	 * server-rendered subscription tree with one loaded via JMAP - lazily, one level at a time,
	 * exactly like the main index tree/folder-management dialog (folderTreeAutoload()/
	 * folderManagementLoad()), not the whole account fetched up front.  Always shows every
	 * folder regardless of showAllFoldersInFolderPane, same reasoning as
	 * folderManagementLoad() - this dialog manages subscriptions, including for currently
	 * unsubscribed folders.
	 *
	 * A checkbox tree's rendering only ever consults its own .value array, never a node's own
	 * .checked field (Et2Tree.ts's _optionTemplate()) - seedSubscriptionValue() is what seeds
	 * .value from freshly-loaded .checked data, both here and for every later interactive expand
	 * (see the tree.autoloading wrapper below). Since a not-yet-loaded node obviously can't have
	 * been toggled, subscriptionSave() never needs to force-load the rest of the account
	 * first - see recordSubscriptionChange()'s own docblock.
	 *
	 * On any failure (network, non-JMAP-capable account) this is a no-op: the tree the server
	 * already rendered (with the right initial selection) is left exactly as-is, and
	 * subscriptionSave() falls back to a plain classic submit since _subscriptionChanges
	 * stays null.
	 */
	private subscriptionLoad() : void
	{
		const ftree : any = this.et2.getWidgetById('foldertree');
		// mail_ui::subscription() only ever sets profileId into $preserv (for its own next
		// submit round-trip), not into $content directly - that never actually surfaces via
		// getArrayMgr('content') on the initial load, so read the same acc_id the PHP side
		// itself resolved from, straight off this popup's own URL (editSubscribe() always
		// opens it as .../mail.EGroupware\\Mail\\Ui.subscription&acc_id=X)
		const profileID = new URLSearchParams(window.location.search).get('acc_id') ??
			String(this.et2.getArrayMgr('content').getEntry('profileId') ?? '');
		if (!ftree || !profileID) return;

		this._subscriptionChanges = new Map();
		this._subscriptionProfileID = profileID;
		this._subscriptionKnownValue = new Set();
		// replaces the template's static onclick="app.mail.folderTreeSubselect" - same "(un)check
		// including all children" behaviour, plus recording what that changed
		ftree.onclick = (id : string, widget : any, ev : any) => this.subscriptionSubselect(id, widget, ev);
		ftree.addEventListener('et2-selection-change', () => this.recordSubscriptionChange(ftree));
		ftree.autoloading = (item : any) => this.folderTreeAutoload(item, false).then((result) =>
		{
			this.seedSubscriptionValue(ftree, result?.children ?? []);
			return result;
		});

		this.buildRootFolderData(profileID, false).then((data) =>
		{
			if (data === null)
			{
				// no classic server-rendered tree to fall back to any more (dropped 2026-09-08,
				// mail_ui::subscription() no longer seeds one) - show an error leaf instead, same
				// as folderTreeAutoload()'s own errorLeaf() for a single-node expand failure
				this._subscriptionChanges = null;
				ftree.select_options = [buildErrorNode(profileID, '',
					this.egw.lang('Connection could not be established, use the wizard to check why!'), egw)];
				return;
			}
			ftree.select_options = data;
			this.seedSubscriptionValue(ftree, data);
			// buildRootFolderData() already eagerly embeds INBOX's own children (it's always
			// auto-opened) - seed those too, since they never go through the autoloading wrapper
			const inbox = data.find((node) => node.value === profileID + '::INBOX');
			if (inbox) this.seedSubscriptionValue(ftree, inbox.children);
		}).catch((e) =>
		{
			this._subscriptionChanges = null;
			const message = e?.constructor?.name === 'JmapUserError' ? e.message :
				this.egw.lang('Connection could not be established, use the wizard to check why!');
			this.egw.message(message, 'error');
			ftree.select_options = [buildErrorNode(profileID, '', message, egw)];
			console.error('MailApp.subscriptionLoad(): JMAP tree load failed', e);
		});
	}

	/**
	 * Seed the tree widget's own .value array from freshly-loaded nodes' .checked state, since
	 * Et2Tree's checkbox rendering only ever consults .value, never a node's own .checked field -
	 * called for every batch of nodes as soon as it's loaded (the initial root fetch and every
	 * later interactive expand). Also updates _subscriptionKnownValue to match, so this seeding
	 * itself is never mistaken for a user-driven change by recordSubscriptionChange() - only
	 * an actual toggle *after* a node is already known moves it into _subscriptionChanges.
	 */
	private seedSubscriptionValue(ftree : any, nodes : FolderTreeNode[]) : void
	{
		if (!this._subscriptionChanges || !nodes.length) return;
		const value = new Set<string>(ftree.value || []);
		nodes.forEach((node) =>
		{
			if (node.checked) value.add(node.value);
		});
		ftree.value = [...value];
		this._subscriptionKnownValue = value;
	}

	/**
	 * Record whatever just changed in the tree's .value array (since the last time it was
	 * inspected, either by this method or by seedSubscriptionValue()'s own baseline update)
	 * into _subscriptionChanges - called after every user-driven toggle, both a plain click
	 * (the 'et2-selection-change' listener subscriptionLoad() attaches, which fires once
	 * .value already reflects the single clicked node's new state) and the "(un)check all
	 * children" cascade (subscriptionSubselect(), which can flip several already-loaded
	 * descendants' state at once without firing that event for each one).
	 *
	 * This is the whole point of tracking changes as they happen instead of diffing a full
	 * "original vs current" snapshot at Save time: an unloaded node's checkbox can never have
	 * been clicked, so it can never appear here - no need to eagerly load the rest of the account
	 * first.
	 */
	private recordSubscriptionChange(ftree : any) : void
	{
		if (!this._subscriptionChanges) return;
		const current = new Set<string>(ftree.value || []);
		[...new Set([...this._subscriptionKnownValue, ...current])]
			.filter((id) => this._subscriptionKnownValue.has(id) !== current.has(id))
			.forEach((id) => this._subscriptionChanges.set(id, current.has(id)));
		this._subscriptionKnownValue = current;
	}

	/**
	 * Save/Apply button handler for the mail.subscribe popup (button[save] / button[apply]) -
	 * mirrors aclSave()'s exact shape/contract (same handler for both buttons, disambiguated
	 * by _widget.id, true/false return controls whether the normal submit proceeds).
	 *
	 * If subscriptionLoad() never replaced the tree with JMAP data (_subscriptionChanges is
	 * null), this is a complete no-op: return true and let the classic submit/server-side
	 * diff-and-apply run exactly as before - that classic diff needs the *complete* submitted
	 * foldertree value to be trustworthy (everything not present in it is treated as
	 * unsubscribed), which only holds when the whole dialog stayed classic-only.
	 *
	 * Once JMAP has taken over, falling back to that same classic submit on a failure would be
	 * actively wrong now that the tree loads lazily: the submitted .value only reflects whatever
	 * happened to be loaded/toggled, so the classic diff would read every untouched, never-loaded
	 * folder as "now unsubscribed" and mass-unsubscribe the account - so on any failure this just
	 * shows the error and leaves the popup open instead (same "no silent 2nd path" reasoning as
	 * everywhere else this session). _subscriptionChanges is left intact, so simply pressing
	 * Save again retries the exact same changes - reapplying an already-successful one is a
	 * harmless no-op.
	 *
	 * On success, applies exactly the changes recorded in _subscriptionChanges (no reason to
	 * eagerly load/diff the rest of the account first - an unloaded node was never touched, so it
	 * can't be in there) via MailJmap.setMailboxSubscribed(), then refreshes the opener's own tree
	 * and closes/re-submits like aclSave() does.
	 *
	 * @param {Event} _event
	 * @param {Et2Button} _widget button[save] or button[apply]
	 * @return {boolean} true to let the normal submit proceed, false to block it (this handler
	 *	already triggers the submit/close itself once the JMAP calls finish)
	 */
	subscriptionSave(_event, _widget) : boolean
	{
		if (!this._subscriptionChanges) return true;

		const profileID = this._subscriptionProfileID;
		const changes = [...this._subscriptionChanges];

		Promise.all(changes.map(([id, subscribed]) =>
		{
			const path = id.split('::', 2)[1] ?? '';
			return this.jmap.setMailboxSubscribed(profileID, path, subscribed);
		})).then(() =>
		{
			MailApp.safeOpener((opener) => (opener as any).app?.mail?.refreshFolderLevel?.(profileID, ''));
			_widget.id === 'button[save]' ? window.close() : this.et2.getInstanceManager().submit();
		}).catch((e) =>
		{
			this.egw.message(e?.message || this.egw.lang('Account not reachable'), 'error');
			console.error('MailApp.subscriptionSave(): JMAP save failed', e);
		});
		return false;
	}

	/**
	 * Populate the folder-management dialog's multi-select tree via JMAP - lazily, exactly like
	 * the main index tree and the mail.subscribe popup (folderTreeAutoload()/
	 * getRootFolders()): the top level and INBOX's own direct children load immediately,
	 * everything deeper loads on demand as the user expands a node - eagerly fetching a large
	 * account's entire tree just to populate a dialog the user might only use to delete one
	 * folder would be wasteful.
	 *
	 * folderTreeAutoload() is reused as-is for expanding any deeper node - on a JMAP failure
	 * it shows an error leaf rather than falling back to a second, classic code path (see its own
	 * docblock).
	 *
	 * Always shows every folder regardless of the showAllFoldersInFolderPane preference - this
	 * dialog manages folders, including unsubscribed ones, so it must never hide any of them (see
	 * folderTreeAutoload()'s own subscribedOnly param docblock; matches classic
	 * mail_tree.inc.php's own folderManagement()/ajax_folderMgmtTree_autoloading() calls, which
	 * hardcoded $_subscribedOnly=false the same way).
	 *
	 * On any failure (network, non-JMAP-capable account), no classic server-rendered tree exists
	 * to fall back to any more (dropped 2026-09-08, mail_ui::folderManagement() no longer seeds
	 * one) - shows an error leaf instead, same as folderTreeAutoload()'s own errorLeaf() for a
	 * single-node expand failure.
	 */
	private folderManagementLoad() : void
	{
		const tree : any = this.et2.getWidgetById('tree');
		const profileID = String(this.et2.getArrayMgr('content').getEntry('acc_id') ?? '');
		if (!tree || !profileID) return;

		tree.autoloading = (item : any) => this.folderTreeAutoload(item, false);
		this.buildRootFolderData(profileID, false).then((data) =>
		{
			if (data === null)
			{
				tree.select_options = [buildErrorNode(profileID, '',
					this.egw.lang('Connection could not be established, use the wizard to check why!'), egw)];
				return;
			}
			tree.select_options = data;
		}).catch((e) =>
		{
			const message = e?.constructor?.name === 'JmapUserError' ? e.message :
				this.egw.lang('Connection could not be established, use the wizard to check why!');
			this.egw.message(message, 'error');
			tree.select_options = [buildErrorNode(profileID, '', message, egw)];
			console.error('MailApp.folderManagementLoad(): JMAP tree load failed', e);
		});
	}

	/**
	 * Edit a folder acl for account(s)
	 *
	 * @param _action
	 * @param _senders - the representation of the tree leaf to be manipulated
	 */
	editAcl(_action, _senders)
	{
		const mailbox = _senders[0].id.split('::');
		const folder = mailbox[1] || 'INBOX', acc_id = mailbox[0];
		this.egw.open_link('mail.mail_acl.edit&mailbox='+ btoa(folder)+'&acc_id='+acc_id, '_blank', '1150x600');
	}

	/**
	 * Submit new selected folder back to server in order to read its acl's rights
	 */
	aclFolderChange()
	{
		const mailbox = this.et2.getWidgetById('mailbox');

		if (mailbox)
		{
			if (mailbox.value.length > 0)
			{
				this.et2.getInstanceManager().submit();
			}
		}
	}

	/**
	 * Enumerate all subfolders of the currently selected mailbox, then run one menuaction
	 * call per folder through a long-task progress dialog.
	 *
	 * Shared by aclSave() (grant) and aclDeleteRow() (revoke): both need to expand the
	 * mailbox tree client-side, so the server never has to recurse through possibly
	 * thousands of IMAP folders inside a single request (which used to be able to run into
	 * PHP's execution-time limit with no feedback to the user).
	 *
	 * @param {string} menuaction mail.mail_acl.ajax_setACL or mail.mail_acl.ajax_deleteACL
	 * @param {function} buildItem(folder, isRoot, acc_id, account_id) builds the long_task
	 *	list item for one folder; isRoot tells it whether folder is the originally selected
	 *	mailbox itself (getSubfolders() on the server always includes it) or one of its
	 *	descendants - needed because rows without "recursive" checked must only ever be
	 *	applied to the root, never to descendants
	 * @param {string} title long_task dialog title
	 * @param {function} msgFor(count) long_task dialog message
	 * @param {function} callback long_task completion callback
	 */
	aclRunRecursive(menuaction, buildItem, title, msgFor, callback)
	{
		// acc_id/account_id are preserved server-side state for this etemplate, not part of
		// the submitted content - getValues() never has them. The Folder field itself is
		// the only place the client has them, since the server put them there for its own
		// remote-search use (edit() sets searchOptions to {acc_id, account_id}, or just
		// {mailaccount: acc_id} for a non-admin editing their own mailbox).
		const mailboxWidget = this.et2.getWidgetById('mailbox');
		const mailbox = Array.isArray(mailboxWidget.value) ? mailboxWidget.value[0] : mailboxWidget.value;
		const searchOptions : any = mailboxWidget.searchOptions || {};
		const acc_id = searchOptions.acc_id ?? searchOptions.mailaccount;
		const account_id = searchOptions.account_id;

		const loading_id = 'mail-acl-recursive';
		this.egw.loading_prompt(loading_id, true, this.egw.lang('please wait...'));
		const url = this.egw.link(this.egw.ajaxUrl('mail.mail_acl.ajax_folders'), {
			acc_id: acc_id,
			account_id: account_id,
			mailbox: mailbox,
			query: ''
		});
		return this.egw.request(url, []).then((folders : { id : string, label : string }[]) =>
		{
			this.egw.loading_prompt(loading_id, false);
			const list = folders.map(folder => buildItem(folder.id, folder.id === mailbox, acc_id, account_id));
			Et2Dialog.long_task(callback, msgFor(list.length), title, menuaction, list, 'mail');
		});
	}

	/**
	 * Save/Apply button handler for the folder ACL dialog (button[save] / button[apply])
	 *
	 * If none of the grid rows have "recursive" checked, this falls through to the normal
	 * ajax etemplate submit. Otherwise it expands the mailbox tree and grants the rights
	 * one folder at a time through a long-running task with progress feedback.
	 *
	 * @param {Event} _event
	 * @param {Et2Button} _widget button[save] or button[apply]
	 * @return {boolean} true to let the normal submit proceed, false to block it (this
	 *	handler already triggers the submit itself once the long task finishes)
	 */
	aclSave(_event, _widget)
	{
		const values = this.et2.getInstanceManager().getValues(this.et2);
		// acc_id is only present in getValues() for a row added this session - once a row
		// has been saved once, the server marks its account picker readonly (edit(), to
		// stop it being reassigned to a different account) and readonly widgets are
		// dropped from getValues(). The widget itself still has the real value though.
		const grid : [string, any][] = Object.entries(values.grid || {}).map(([key, row]) =>
			[key, {...(<object>row), acc_id: (<any>row).acc_id ?? this.et2.getWidgetById(key + '[acc_id]')?.value}]);

		if (!grid.some(([, row]) => row.acl_recursive && row.acc_id))
		{
			return true;
		}

		this.aclRunRecursive('mail.mail_acl.ajax_setACL',
			(folder, isRoot, acc_id, account_id) => ({
				...values,
				mailbox: folder,
				acc_id: acc_id,
				account_id: account_id,
				// every row applies to the root folder, but only rows with "recursive"
				// checked may also apply to its descendants (getSubfolders() includes the
				// root itself, so rows without "recursive" would otherwise leak into every
				// subfolder too)
				grid: Object.fromEntries(grid
					.filter(([, row]) => row.acc_id && (isRoot || row.acl_recursive))
					.map(([key, row]) => [key, {...row, acl_recursive: false}]))
			}),
			this.egw.lang('Applying rights'),
			(count) => this.egw.lang('Applying rights to %1 folders ...', count),
			(val) =>
			{
				if (val)
				{
					// recursion is already fully handled by the long task above - reset
					// the checkboxes before any follow-up submit/refresh, or a still-checked
					// "recursive" would re-trigger the old unbounded synchronous loop again
					grid.forEach(([key]) =>
					{
						const cb = this.et2.getWidgetById(key + '[acl_recursive]');
						if (cb) cb.set_value(false);
					});
					_widget.id === 'button[save]' ? window.close() : this.et2.getInstanceManager().submit();
				}
			}
		);
		return false;
	}

	/**
	 * Delete button handler for one grid row of the folder ACL dialog (delete[$row])
	 *
	 * If the row's "recursive" checkbox isn't set, this behaves exactly like before
	 * (Et2Dialog.confirm(), which submits the row deletion itself on confirmation).
	 * If it is set, after confirming, revokes the ACL from every subfolder one at a time
	 * through a long-running task instead of the old unbounded server-side loop.
	 *
	 * @param {Event} _event
	 * @param {Et2Button} _widget delete[$row] button
	 * @return {boolean|void} always falsy: submitting is either delegated to
	 *	Et2Dialog.confirm() or triggered manually once the long task finishes
	 */
	aclDeleteRow(_event, _widget)
	{
		const rowId = _widget.id.replace(/[^0-9.]+/g, '');
		const values = this.et2.getInstanceManager().getValues(this.et2);
		const row = values.grid?.[rowId];

		if (!row || !row.acl_recursive)
		{
			return Et2Dialog.confirm(_widget, this.egw.lang('Do you really want to remove all rights from this account?'), this.egw.lang('Remove'));
		}

		// acc_id is readonly (and so missing from getValues()) for any row that was
		// already saved before this session - read the real value straight from the widget
		const identifier = row.acc_id ?? this.et2.getWidgetById(rowId + '[acc_id]')?.value;

		Et2Dialog.show_dialog((button_id) =>
		{
			if (button_id !== Et2Dialog.YES_BUTTON) return;

			this.aclRunRecursive('mail.mail_acl.ajax_deleteACL',
				(folder, isRoot, acc_id, account_id) => ({
					mailbox: folder,
					identifier: identifier,
					acc_id: acc_id,
					account_id: account_id
				}),
				this.egw.lang('Removing rights'),
				(count) => this.egw.lang('Removing rights from %1 folders ...', count),
				(val) =>
				{
					if (val)
					{
						// same reasoning as aclSave(): never let a still-checked
						// "recursive" box re-trigger the old synchronous loop on refresh
						const cb = this.et2.getWidgetById(rowId + '[acl_recursive]');
						if (cb) cb.set_value(false);
						this.et2.getInstanceManager().submit();
					}
				}
			);
		}, this.egw.lang('Do you really want to remove all rights from this account?'), this.egw.lang('Remove'), {},
			Et2Dialog.BUTTONS_YES_NO, Et2Dialog.WARNING_MESSAGE, undefined, this.egw);
	}

	/**
	 * Edit a mail account
	 *
	 * @param _action
	 * @param _senders - the representation of the tree leaf to be manipulated
	 */
	editAccount(_action, _senders)
	{
		const acc_id = parseInt(_senders[0].id);
		this.egw.open_link('mail.mail_wizard.edit&acc_id='+acc_id, '_blank', '740x670');
	}

	/**
	 * Lock tree so it does NOT receive any more mouse-clicks
	 */
	lockTree()
	{
		// No-op.  Tree could be set disabled or readonly, but those were not implemented.
	}

	/**
	 * Unlock tree so it receives again mouse-clicks after calling lockTree()
	 */
	unlockTree()
	{
		// No-op, see lockTree()
	}

	/**
	 * Called when tree opens up an account or folder
	 *
	 * @param {String} _id account-id[::folder-name]
	 * @param {et2_widget_tree} _widget
	 * @param {Number} _hasChildren 0 - item has no child nodes, -1 - item is closed, 1 - item is opened
	 */
	openStartTree(_id, _widget, _hasChildren)
	{
		if (_id.indexOf('::') == -1 &&	// it's an account, not a folder in an account
			!_hasChildren)
		{
			this.lockTree();
		}
		return true;	// allow opening of node
	}

	/**
	 * Called when tree opens up an account or folder
	 *
	 * @param {String} _id account-id[::folder-name]
	 * @param {et2_widget_tree} _widget
	 * @param {Number} _hasChildren 0 - item has no child nodes, -1 - item is closed, 1 - item is opened
	 */
	openEndTree(_id, _widget, _hasChildren)
	{
		if (_id.indexOf('::') == -1 &&	// it's an account, not a folder in an account
			_hasChildren == 1)
		{
			this.unlockTree();
		}
	}

	/**
	 * Et2Tree autoloading callback (see et2_ready()'s 'mail.index' case) - lazy per-level JMAP
	 * folder loading, one level per expand, instead of the classic ajax_foldertree menuaction
	 * (see doc/ai/projects/mail-folder-tree-jmap.md).
	 *
	 * item.value is either a bare profileID (an account root node, seeded server-side - expanding
	 * it means "list its top-level folders", parentId null) or "profileID::canonical/path" (a
	 * folder node built by this same callback on an earlier level - item.jmapId is then the raw
	 * JMAP Mailbox id to pass as parentId, not derived from the path: a real JMAP/Stalwart
	 * mailbox id is server-assigned and opaque, see FolderTreeNode's docblock in ./folderTree).
	 *
	 * A "profileID::path" node with no jmapId at all means this node was never built by this
	 * callback (or buildRootFolderData()) in the first place - eg. the classic server-
	 * rendered tree mail_ui::folderManagement()/subscription() seed shown while their own JMAP
	 * root fetch is still in flight (or already declined), which uses the same "profileID::path"
	 * id scheme but has no concept of a JMAP Mailbox id at all.
	 *
	 * Every account is JMAP-eligible in principle (a real JMAP server, or JmapShim wrapping the
	 * exact same IMAP connection classic code would use) - "JMAP isn't reachable right now" means
	 * the underlying connection itself is down, not that JMAP specifically is broken while classic
	 * would still work. Retrying via the classic ajax_foldertree fetch would either hit the exact
	 * same failure one layer down, or - worse - silently paper over a genuine bug in the JMAP/shim
	 * code path by making it look like things still work. Shows an error leaf instead (mirroring
	 * mail_tree.inc.php's own treeLeafNoConnectionArray()) for both a definitive JmapUserError and
	 * a plain decline (no usable token) - no classic fallback for folder-tree browsing anymore.
	 *
	 * @param item the node being expanded
	 * @param subscribedOnly explicit override - omit to fall back to the showAllFoldersInFolderPane
	 *  preference (this callback's own default, used as-is by the main browsing tree). The
	 *  folder-management dialog (folderManagementLoad()) binds this with `false` instead,
	 *  matching classic mail_tree.inc.php's own folderManagement()/ajax_folderMgmtTree_autoloading()
	 *  calls (hardcoded $_subscribedOnly=false) - that dialog manages folders, including
	 *  unsubscribed ones, so every level of its tree must always show everything.
	 * @return {children: FolderTreeNode[]} - Et2Tree's expected handleLazyLoading() result shape
	 *  (Object.assign()'d straight onto the node being expanded, so the key must match
	 *  FolderTreeNode's own `children` field, not just be "whatever Et2Tree accepts")
	 */
	folderTreeAutoload(item : any, subscribedOnly? : boolean) : Promise<{ children : FolderTreeNode[] } | any>
	{
		const hasParent = typeof item.value === "string" && item.value.indexOf('::') !== -1;
		const [profileID, parentPath] : [string, string] = hasParent ? item.value.split('::', 2) : [item.value, ''];
		const parentId : string | null = hasParent ? item.jmapId : null;
		const errorLeaf = () => ({children: [buildErrorNode(profileID, parentPath,
			this.egw.lang('Connection could not be established, use the wizard to check why!'), egw)]});

		if (hasParent && !parentId)
		{
			return Promise.resolve(errorLeaf());
		}

		const fetchLevel = hasParent
			? this.buildFolderLevelData(profileID, parentPath, parentId, subscribedOnly)
			: this.buildRootFolderData(profileID, subscribedOnly);

		return fetchLevel.then((data) =>
			data === null ? errorLeaf() : {children: data}
		).catch((e) =>
		{
			if (e?.constructor?.name === 'JmapUserError')
			{
				return {children: [buildErrorNode(profileID, parentPath, e.message, egw)]};
			}
			throw e;
		});
	}

	/**
	 * Root-level folder-tree autoload: fetches the account root AND INBOX's own direct children
	 * in one proactive pass (MailJmap.getRootFolders()) instead of leaving Et2Tree to reactively
	 * fire its own separate lazy-load request for INBOX right after the root level renders (INBOX
	 * is always auto-expanded - see folderTree.ts's buildNode()). Embeds INBOX's children
	 * directly into its node's `item` before this data ever reaches Et2Tree, so INBOX's own
	 * `lazy` flag (Et2Tree.ts's _optionTemplate()) reads false and no further autoload fires for
	 * it - see MailJmap.getRootFolders()'s own docblock for why this still costs two requests, not
	 * one, and why that's still strictly better than today's reactive round trip.
	 *
	 * @param subscribedOnlyOverride see folderTreeAutoload()'s own param docblock
	 */
	private buildRootFolderData(profileID : string, subscribedOnlyOverride? : boolean) : Promise<FolderTreeNode[] | null>
	{
		return this.jmap.getRootFolders(profileID, subscribedOnlyOverride).then((result) =>
		{
			if (result === null) return null;
			const subscribedOnly = subscribedOnlyOverride ?? !isPreferenceOn(egw.preference('showAllFoldersInFolderPane', 'mail'));
			const top = buildFolderLevel(result.top, profileID, '', {subscribedOnly, isTopLevel: true}, egw);
			if (result.inboxChildren !== null)
			{
				const inboxNode = top.find((node) => node.value === profileID + '::INBOX');
				if (inboxNode)
				{
					inboxNode.children = buildFolderLevel(result.inboxChildren, profileID, 'INBOX', {subscribedOnly, isTopLevel: true}, egw);
					inboxNode.hasChildren = inboxNode.children.length > 0;
				}
			}
			return top;
		});
	}

	/**
	 * doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 1: append one extra top-level
	 * tree root per pinned shared mailbox (MailJmap.getPinnedSharedAccountMailboxes(), the
	 * 'pinnedSharedMailboxes' preference's own filtered subset of sharedAccountEntries() - MailJmap
	 * already excludes a pinned entry from the nested "user" branch, see
	 * injectSharedAccountsRoot()/getSharedAccountPlaceholders()), so it's reachable directly
	 * alongside the viewer's own account root(s) instead of only nested under "user".
	 *
	 * Rooted at 'user' (not '') when building each node, so its own `value`
	 * (profileID + '::user/' + name) comes out byte-identical to what the nested node would have
	 * been - no special-casing needed anywhere else in the tree (selection, row-listing, lazy
	 * expand all key off that same value/jmapId, never off where the node happens to render).
	 *
	 * One batched select_options reassignment covering every configured account, not one per
	 * account, to avoid a visible flicker/multiple re-renders.
	 *
	 * Each account's own pinned root(s) are spliced in directly below that account's own entry
	 * (not appended after every other account in the list) - ralf: with many configured accounts,
	 * a pinned mailbox showing up far below all of them, detached from the account it actually
	 * belongs to, was confusing rather than helpful.
	 */
	private appendPinnedSharedMailboxRoots() : void
	{
		const tree = this.tree_wdg;
		if (!tree) return;
		const accountRoots : any[] = (tree.select_options || []).filter((node : any) =>
			typeof node.value === 'string' && node.value.indexOf('::') === -1);
		Promise.all(accountRoots.map((root) =>
			this.jmap.getPinnedSharedAccountMailboxes(root.value).then((mailboxes) =>
				mailboxes ? buildFolderLevel(mailboxes, root.value, 'user', {isTopLevel: false}, egw) : [],
			).catch((e) =>
			{
				console.error('MailApp.appendPinnedSharedMailboxRoots(): failed for account', root.value, e);
				return [];
			}),
		)).then((perAccountRoots) =>
		{
			if (!perAccountRoots.some((roots) => roots.length)) return;
			const rootsByAccount = new Map(accountRoots.map((root, i) => [root.value, perAccountRoots[i]]));
			tree.select_options = tree.select_options.flatMap((node : any) =>
				rootsByAccount.has(node.value) ? [node, ...rootsByAccount.get(node.value)] : [node]);
		});
	}

	/**
	 * doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's Phase 2: the "Show as own account"
	 * tree action (isBareSharedOwnerNode() gates it to the right node shape). Adds this node's own
	 * value - already the exact "<profileID>::user/<name>" tuple the 'pinnedSharedMailboxes'
	 * preference stores, see MailJmap.isPinnedSharedAccount()'s own docblock - to that preference,
	 * then patches the already-rendered tree directly: no new JMAP fetch is needed at all, since
	 * the clicked node already carries everything (value/jmapId) its own top-level copy needs.
	 *
	 * Un-pinning is deliberately NOT offered here (ralf's explicit minimal-scope call) - only via
	 * the preferences page, which can only ever remove an already-pinned entry or toggle "all",
	 * never add an arbitrary one (that's what this action is for).
	 */
	showSharedMailboxAsOwnAccount(_action, _senders) : void
	{
		const nodeId : string = _senders[0]?.id;
		const ftree = this.et2?.getWidgetById(this.nm_index + '[foldertree]');
		const ownerNode = ftree ? ftree.getNode(nodeId) : null;
		if (!ftree || !ownerNode || typeof nodeId !== "string") return;
		const profileID = nodeId.split('::', 1)[0];

		const pinned : string[] = Object.values(this.egw.preference('pinnedSharedMailboxes', 'mail') || {});
		if (pinned.includes('all') || pinned.includes(nodeId)) return;
		this.egw.set_preference('mail', 'pinnedSharedMailboxes', [...pinned, nodeId]);

		// Remove the now-redundant nested copy from "user"'s own children - if that empties it
		// entirely, drop "user" itself too, same "no empty/dead root" rule
		// injectSharedAccountsRoot() already enforces on the next real fetch, applied here
		// in-place so the tree doesn't need a full reload to reflect it.
		const userNodeId = profileID + '::user';
		const userNode = ftree.getNode(userNodeId);
		if (userNode?.children)
		{
			userNode.children = userNode.children.filter((child : any) => child.value !== nodeId);
			if (userNode.children.length)
			{
				ftree.refreshItem(userNodeId, {children: userNode.children});
			}
			else
			{
				const accountRoot = ftree.getNode(profileID);
				if (accountRoot?.children)
				{
					accountRoot.children = accountRoot.children.filter((child : any) => child.value !== userNodeId);
					ftree.refreshItem(profileID, {children: accountRoot.children});
				}
			}
		}

		// A plain clone of the already-rendered node, spliced in directly below the owning
		// account's own top-level entry (not appended after every other account - ralf: confusing
		// with many configured accounts) - its own value/jmapId already carry everything needed, so
		// no new JMAP fetch for this one either.
		const newOptions = [...ftree.select_options];
		const accountIndex = newOptions.findIndex((node : any) => node.value === profileID);
		// skip past any pinned roots already sitting directly below this account (an earlier
		// "Show as own account" for the same account) - keeps them grouped together, newest last,
		// rather than the new one jumping in front of an already-pinned sibling
		const sameAccountPrefix = profileID + '::user/';
		let insertAt = accountIndex === -1 ? newOptions.length : accountIndex + 1;
		while (insertAt < newOptions.length && (newOptions[insertAt]?.value as string)?.startsWith(sameAccountPrefix))
		{
			insertAt++;
		}
		newOptions.splice(insertAt, 0, {...ownerNode, children: []});
		ftree.select_options = newOptions;

		this.egw.message(this.egw.lang('%1 is now shown as its own account', ftree.getLabel(nodeId)), 'success');
	}

	/**
	 * Fetch + build one folder-tree level (shared by folderTreeAutoload() and
	 * refreshFolderLevel()) - null means "JMAP not reachable", same contract
	 * MailJmap.getMailboxChildren() itself has, for the caller to decide its own fallback.
	 *
	 * @param subscribedOnlyOverride see folderTreeAutoload()'s own param docblock
	 */
	private buildFolderLevelData(profileID : string, parentPath : string, parentId : string | null,
		subscribedOnlyOverride? : boolean) : Promise<FolderTreeNode[] | null>
	{
		// classic mail_tree.inc.php only ever special-cases folder icons/names (Trash, Sent,
		// Templates, ...) at this same "top level" scope (Api\Mail::getFolderArrays()'s
		// $_onlyTopLevel mode) - never at any deeper level, even for a folder that happens to
		// carry a matching name/role. Which path counts as "top" depends on the mail server: some
		// put special folders as siblings of INBOX (parentPath === ''), others nest them under it
		// (parentPath === 'INBOX') - both are covered.
		const isTopLevel = parentPath === '' || parentPath === 'INBOX';
		// browsing INSIDE the "user" (shared-accounts) namespace root - MailJmap.
		// getSharedAccountMailboxChildren() already never subscribedOnly-filters its own JMAP query
		// (see its own docblock: a shared mailbox is typically isSubscribed:false for a viewer who's
		// never touched it), but buildFolderLevel() below re-filters by isSubscribed independently
		// for its OWN (unrelated) ancestor-chain-preserving reasons - without this override that
		// second filter silently re-hid every real folder this path just correctly fetched (found
		// live, 2026-10-29, boulder.egroupware.org acc_id=1: a real, populated shared account
		// rendered as a permanently-empty expand).
		const inSharedAccountBranch = parentPath === 'user' || parentPath.startsWith('user/');
		const effectiveOverride = inSharedAccountBranch ? false : subscribedOnlyOverride;
		return this.jmap.getMailboxChildren(profileID, parentId, isTopLevel, effectiveOverride).then((mailboxes) =>
		{
			if (mailboxes === null) return null;
			const subscribedOnly = effectiveOverride ?? !isPreferenceOn(egw.preference('showAllFoldersInFolderPane', 'mail'));
			return buildFolderLevel(mailboxes, profileID, parentPath, {subscribedOnly, isTopLevel}, egw);
		});
	}

	/**
	 * Re-fetch one folder-tree level via JMAP and push it directly into the tree (Et2Tree's
	 * refreshItem() with data, not a lazy-load re-trigger) - used after a successful folder CRUD
	 * fast path (create/rename/move/delete) to reflect the change immediately, without a full
	 * page reload. Resolves false (never throws) on any failure - callers that care already ran
	 * the actual mutation via a separate JMAP call before calling this; a refresh failure here
	 * just means the tree looks stale until the user next expands/reloads, not that the mutation
	 * itself failed.
	 *
	 * @param profileID
	 * @param parentPath canonical path of the level to refresh, '' for the top level
	 */
	private refreshFolderLevel(profileID : string, parentPath : string) : Promise<boolean>
	{
		const ftree = this.et2?.getWidgetById(this.nm_index + '[foldertree]');
		if (!ftree) return Promise.resolve(false);

		return this.jmap.resolveMailboxId(profileID, parentPath)
			.then((parentId) => this.buildFolderLevelData(profileID, parentPath, parentId))
			.then((data) =>
			{
				if (data === null) return false;
				const parentTreeId = parentPath !== '' ? profileID + '::' + parentPath : profileID;
				return ftree.refreshItem(parentTreeId, {children: data}).then(() => true);
			})
			.catch((e) =>
			{
				console.error('MailApp.refreshFolderLevel(): failed to refresh the tree after a folder change', e);
				return false;
			});
	}

	/**
	 * Print a mail from list

	 * @param _action
	 * @param _senders - the representation of the tree leaf to be manipulated
	 * both parameters can be ommited if we are in a mail.display and not in mail.index
	 */
	print(_action?, _senders?)
	{
		const currentTemp = this.et2_obj.name;

		switch (currentTemp)
		{
			case 'mail.index':
				// the mail of the preview prints right here, another one (eg. from a row's context menu) in a popup
				if (!this.isPreviewMessage(_senders) || !this.printMessage())
				{
					this.prevPrint(_action, _senders);
				}
				break;
			case 'mail.display':
				this.displayPrint();
		}

	}

	/**
	 * Bind special handler on print media.
	 * -FF and IE have onafterprint event, and as Chrome does not have that event we bind afterprint function to onFocus
	 */
	printForCompose()
	{
		const afterprint = () =>{
			egw(window).close();
		};

		if (!window.onafterprint)
		{
			// For browsers which does not support onafterprint event, eg. Chrome
			setTimeout(() => {
				egw(window).close();
			}, 2000);
		}
		else
		{
			window.onafterprint = afterprint;
		}
	}

	/**
	 * Are the given rows (of a print action) just the message the preview of mail.index shows?
	 *
	 * @param _senders rows, none for the preview's own toolbar
	 */
	private isPreviewMessage(_senders?: {id: string}[]): boolean
	{
		const rowId = this.et2?.getWidgetById('messageIFRAME')?.iframe?.contentDocument?.documentElement?.dataset.rowId;
		const ids = (_senders || []).map((sender) => sender?.id).filter(Boolean);
		return !!rowId && (!ids.length || ids.length === 1 && ids[0] === rowId);
	}



	/**
	 * Print the displayed message: its body iframe on its own, with a header block added
	 *
	 * Nothing of the message gets copied into the page this way, see printBody.ts: a copy restyled
	 * the whole popup with the message's own CSS and loaded content the body's CSP blocked.
	 * As its own document, the body also prints completely, unlike an iframe within a printed page.
	 * A body shown in dark mode is printed with the message's own colors.
	 *
	 * @return false if there is no body of our own to print (nothing loaded or no mail selected, or
	 *  Mailvelope shows the decrypted message in its own iframe, hiding ours - see mailvelopeDisplay()),
	 *  nothing done
	 */
	printMessage(): boolean
	{
		const displayIframe = this.et2?.getWidgetById('mailDisplayBodySrc')?.iframe;
		const iframe: HTMLIFrameElement = displayIframe || this.et2?.getWidgetById('messageIFRAME')?.iframe;
		const doc = iframe?.contentDocument;
		const rowId = doc?.documentElement?.dataset.rowId;
		if (!rowId || !doc.body || iframe.style.display === 'none')
		{
			return false;
		}
		// mail.index's preview still shows the last mail, after it got deselected (preview())
		if (!displayIframe && rowId !== this.currentlyFocussed)
		{
			return false;
		}
		const data = (this.printHeaderData?.rowId === rowId ? this.printHeaderData.data : null) ??
			egw.dataGetUIDdata(rowId)?.data ?? this.printHeaderData?.data;
		const darkmode = doc.documentElement.classList.contains('mailDarkmode');
		if (darkmode)
		{
			doc.documentElement.classList.remove('mailDarkmode');
			restoreMessageFromDarkMode(doc);
			// or the message's own "@media (prefers-color-scheme: dark)" rules would still apply
			iframe.style.colorScheme = 'light';
		}
		printBodyWithHeader(iframe, data?.subject ?? '',
			printHeaderRows(data, (phrase) => this.egw.lang(phrase), formatDateTime),
			darkmode ? () => this.applyBodyDarkmode(doc) : undefined);
		return true;
	}

	/**
	 * Print the displayed message (printMessage()) on ctrl+P or cmd+P, see printBody.ts's addPrintShortcut()
	 *
	 * @param doc document of the page, or of the body iframe
	 */
	addPrintShortcut(doc: Document)
	{
		addPrintShortcut(doc, () =>
		{
			// app.mail, not this: the shortcut must not use a destroyed instance, if the app got reloaded
			const mail = (window as any).app?.mail;
			if (!mail)
			{
				return false;
			}
			// another application's <egw-app> tab, not mail's, carries the [active] attribute:
			// leave the shortcut to it. No <egw-app> element for mail at all means a bare window
			// outside the tabbed kdots framework, where nothing else could be "more active".
			const mailAppElement = document.querySelector(`egw-app[name="${mail.appname}"]`);
			if (mailAppElement && !mailAppElement.hasAttribute('active'))
			{
				return false;
			}
			// false without a mail shown: leaves ctrl/cmd+P to the framework, printing the list
			return mail.printMessage();
		});
	}

	/**
	 * Print a mail from Display
	 */
	displayPrint()
	{
		this.egw.message(this.egw.lang('Printing')+' ...', 'success');

		// Make sure the print happens after the content is loaded. Seems Firefox and IE can't handle timing for print command correctly
		setTimeout(() =>{
			const doc = this.et2?.getWidgetById('mailDisplayBodySrc')?.iframe?.contentDocument;
			// eg. inline images still decoding, which would be missing from the printout
			(doc ? imagesLoaded(doc) : Promise.resolve()).then(() =>
			{
				// no body of our own to print, as Mailvelope shows the message: print the popup (prepareMailvelopePrint())
				if (!this.printMessage())
				{
					egw(window).window.print();
				}
			});
		},1000);
	}

	/**
	 * Print a mail from list
	 *
	 * @param {Object} _action
	 * @param {Object} _elems
	 *
	 */
	prevPrint(_action, _elems)
	{
		this.openMessage(_action, _elems, _action.data.images ? 'print_images' : 'print');
	}

	/**
	 * Print a mail from list
	 *
	 * @param {egw object} _egw
	 * @param {widget object} _widget mail account selectbox
	 *
	 */
	vacationChangeAccount(_egw, _widget)
	{
		_widget.getInstanceManager().submit();
	}

	/**
	 * Clear intervals stored in W_INTERVALS which assigned to window
	 */
	clearIntervals()
	{
		for(let i=0;i<this.W_INTERVALS.length;i++)
		{
			clearInterval(this.W_INTERVALS[i]);
			delete this.W_INTERVALS[i];
		}
	}

	/**override egw_app
	 * window title specifically for mail.
	 * This is different from all other apps since it does not write "mail-display" infront
	 *
	 */
	_set_Window_title(){
		document.title = this.getWindowTitle();
	}
	/**
	 * Window title getter function in order to set the window title
	 *
	 * @returns {string|undefined} window title
	 */
	getWindowTitle()
	{
		//mail display uses #mail-display_mailDisplayDetails_subject text and
		// mail compose uses #mail-compose_subject input
		const composeWidget : Et2Textbox = document.querySelector('#mail-compose_subject');
		if (composeWidget)
		{
			// A reply/forward's real subject isn't populated yet at the very first call (this
			// runs synchronously from et2_ready(), before MailCompose.bootstrapReply()'s own async
			// JMAP fetch resolves) - falls back to a generic title for that brief window, same as
			// a genuinely blank new compose has for its entire lifetime unless the user types a
			// subject. compose.xet's own subject onchange="app.mail.compose.subject2title" (fires
			// for bootstrapReply()'s/bootstrapComposeAsNew()'s set_value() too, same as any other
			// programmatic set_value()) overwrites this with the real subject once it's known -
			// found live 2026-09-07 building the clientSidePopup compose bootstrap, ralf: "we
			// always had a change handler on the subject, setting it as title and on load we
			// showed the subject e.g. for a reply/forward, or just lang('Compose')".
			return composeWidget.value || this.egw.lang('Compose');
		}
		const displayWidget : Et2Description = document.querySelector('#mail-display_mailDisplayDetails_subject');
		return displayWidget?.value;
	}

	/**
	 *
	 * @returns {undefined}
	 */
	prepareMailvelopePrint()
	{
		// mail.display only: the whole popup gets printed for Mailvelope (displayPrint())
		const originFrame = this.et2?.getWidgetById('mailDisplayBodySrc')?.iframe;

		if (originFrame)
		{
			// Mailvelope iframe height is approximately equal to the height of encrypted origin message
			// we add an arbitary plus pixels to make sure it's covering the full content in print view and
			// it is not getting acrollbar in normal view
			// @TODO: after Mailvelope plugin provides a hieght value, we can replace the height with an accurate value
			const height = originFrame.contentWindow.document.body.scrollHeight + 400;
			document.querySelectorAll(this.mailvelope_iframe_selector).forEach((el : HTMLElement) =>
			{
				el.classList.add('mailvelopeIframe');
				el.style.height = height + 'px';
			});
			document.querySelectorAll('div.mailDisplayContainer').forEach(el => el.classList.add('mailvelopeTopContainer'));
		}
	}

	/**
	 * Mailvelope (clientside PGP) integration:
	 * - detect Mailvelope plugin and open "egroupware" keyring (app_base.mailvelopeAvailable and _mailvelopeOpenKeyring)
	 * - display and preview of encrypted messages (mailvelopeDisplay)
	 * - button to toggle between regular and encrypted mail (togglePgpEncrypt)
	 * - compose encrypted messages (mailvelopeCompose, compose.submitAction)
	 * - fix autosave and save as draft to store encrypted content (saveAsDraft)
	 * - fix inline reply to encrypted message to clientside decrypt message and add signature (mailvelopeCompose)
	 */

	/**
	 * Called on load of preview or display iframe, if mailvelope is available
	 *
	 * @param {Keyring} _keyring Mailvelope keyring to use
	 * @ToDo signatures
	 */
	mailvelopeDisplay(_keyring)
	{
		const self = this;
		const iframeWidget : any = this.et2?.getWidgetById('mailDisplayBodySrc') || this.et2?.getWidgetById('messageIFRAME');
		const iframe = iframeWidget?.iframe;
		const armored = iframe?.contentDocument?.querySelector('td.td_display > pre')?.textContent?.trim() || '';

		// Undo a PREVIOUS message's own mailvelopeDisplay() unconditionally, before checking
		// whether THIS message even is PGP - found live 2026-09-08 (ralf: "clicked an other time
		// and the message is gone, looks like the iframe is not back but Mailvelope is gone"):
		// selecting message A (PGP) sets iframe.style.display='none' once Mailvelope takes over;
		// selecting message B (not PGP) right after loads B's real content into that SAME iframe
		// element (loadMessageBody() reuses it, only .srcdoc changes) but never reversed A's own
		// inline style, and this method used to `return` immediately for a non-PGP body, before
		// ever reaching the code that would have cleared it - B's content loaded correctly, just
		// stayed invisible. Also clears any leftover preview-pane anchor <div> (see the `else`
		// branch below) and any Mailvelope iframe still sitting in .mailDisplayContainer from a
		// previous message in the SAME popup - stale regardless of what THIS message turns out to
		// be.
		if (iframe) iframe.style.display = '';
		document.querySelectorAll('div[id^="mailvelope-display-"]').forEach(el => el.remove());
		document.querySelectorAll('.mailDisplayContainer ' + this.mailvelope_iframe_selector).forEach(el => el.remove());

		if (armored == "" || armored.indexOf(this.begin_pgp_message) === -1) return;

		// Mailvelope's own createDisplayContainer() resolves `container_selector` via ITS content
		// script's plain document.querySelector() from the TOP-level document - no shadow-piercing
		// capability at all. `.iframe` (Et2Iframe.ts's own accessor) lives inside that widget's own
		// shadow root, and (found live 2026-09-08, preview-pane case only) so does the whole chain
		// of ancestors up through <et2-ai> - iframeWidget.parentElement resolves to a real Element,
		// but neither IT nor any further .parentElement walk ever reaches something
		// document.querySelector() can actually find (confirmed live: giving that element a fresh
		// id and querying '#'+id from the top document still returns null) - unlike the
		// 'mail.display' branch below, where `.mailDisplayContainer` (display.xet's own <et2-box>)
		// sits genuinely in light DOM, untouched by this. Sidesteps the whole shadow-nesting
		// question: append a fresh, guaranteed-reachable plain <div> straight onto document.body,
		// positioned over the iframe's current on-screen rect, instead of trying to find or walk up
		// to an existing reachable ancestor.
		let container_selector : string;
		if (this.et2.getInstanceManager().name == 'mail.display')
		{
			container_selector = '.mailDisplayContainer';
		}
		else
		{
			if (!iframe) return;
			const rect = iframe.getBoundingClientRect();
			const anchor = document.createElement('div');
			anchor.id = 'mailvelope-display-' + Math.random().toString(36).slice(2);
			anchor.style.cssText = `position: absolute; left: ${rect.left + window.scrollX}px; top: ${rect.top + window.scrollY}px; ` +
				`width: ${rect.width}px; height: ${rect.height}px; z-index: 1;`;
			document.body.appendChild(anchor);
			container_selector = `#${anchor.id}`;
		}
		const options : {showExternalContent : boolean, senderAddress? : string} = {
			showExternalContent: this.egw.preference('allowExternalIMGs') == 1	// "1", or "0", undefined --> true or false
		};
		// get sender address, so Mailvelope can check signature
		const from = this.et2.getInstanceManager().name == 'mail.display' ? this.et2.getArrayMgr('content').data.from : this.et2.getWidgetById('additionalfromaddress').value;
		if (from)
		{
			options.senderAddress = from[0].replace(/^.*<([^<>]+)>$/, '$1');
		}
		window.mailvelope.createDisplayContainer(container_selector, armored, _keyring, options).then(() =>
		{
			// hide our iframe to give space for mailvelope iframe with encrypted content
			iframe.style.display = 'none';
			self.prepareMailvelopePrint();
		},
		(_err) =>
		{
			self.egw.message(_err.message, 'error');
		});
	}

	/**
	 * Editor object of active compose
	 *
	 * @var {Editor}
	 */
	mailvelope_editor : any = undefined;

	/**
	 * Phase 5 item 6's "default only, never enforced" guard (doc/ai/projects/
	 * mail-pgp-signature-verification.md) - true once EITHER a real user click on the `pgp` toolbar
	 * action OR checkMutualAutoEncrypt()'s own auto-enable has happened for THIS compose popup, so
	 * later recipient changes never re-trigger (or re-override) a decision already made. Set
	 * unconditionally at the top of togglePgpEncrypt() itself (every call, real click or
	 * programmatic - including item 4's own reply/forward pre-check in bootstrapComposePopup()), so
	 * a reply/forward that already pre-decided its own pgp state is correctly left alone too.
	 */
	pgpMutualAutoDecided : boolean = false;

	/**
	 * Called on compose, if mailvelope is available
	 *
	 * @param {Keyring} _keyring Mailvelope keyring to use
	 */
	mailvelopeCompose(_keyring)
	{
		delete this.mailvelope_editor;

		// currently Mailvelope only supports plain-text, to this is unnecessary
		const mimeType = this.et2.getWidgetById('mimeType');
		const is_html = mimeType.get_value();
		const container = is_html ? '.mailComposeHtmlContainer' : '.mailComposeTextContainer';
		const editor = this.et2.getWidgetById(is_html ? 'mail_htmltext' : 'mail_plaintext');
		let options : {predefinedText : any, quotedMailHeader? : string, quotedMail? : any, quotedMailIndent? : boolean, signMsg? : boolean} = { predefinedText: editor.get_value() };

		// check if we have some sort of reply to an encrypted message
		// --> parse header, encrypted mail to quote and signature so Mailvelope understands it
		const start_pgp = options.predefinedText.indexOf(this.begin_pgp_message);
		if (start_pgp != -1)
		{
			const end_pgp = options.predefinedText.indexOf(this.end_pgp_message);
			if (end_pgp != -1)
			{
				options = {
					quotedMailHeader: options.predefinedText.slice(0, start_pgp).replace(/> /mg, '').trim()+"\n",
					quotedMail: options.predefinedText.slice(start_pgp, end_pgp+this.end_pgp_message.length+1).replace(/> /mg, ''),
					quotedMailIndent: start_pgp != 0,
					predefinedText: options.predefinedText.slice(end_pgp+this.end_pgp_message.length+1).replace(/^> \s*/m,''),
					signMsg: true	// for now (no UI) always sign, when we encrypt
				};
				// set encrypted checkbox, if not already set - .checkbox('pgp') no longer exists on
				// this widget, same stale API as togglePgpEncrypt()'s own set_checked() call sites
				const pgpAction = this.et2.getWidgetById('composeToolbar')._actionManager.getActionById('pgp');
				if (!pgpAction.checked)
				{
					pgpAction.set_checked(true);
				}
			}
		}

		const self = this;
		mailvelope.createEditorContainer(container, _keyring, options).then((_editor) =>
		{
			self.mailvelope_editor = _editor;
			editor.set_disabled(true);
			mimeType.set_readonly(true);
		},
		(_err) =>
		{
			self.egw.message(_err.message, 'error');
		});
	}

	/**
	 * Switch sending PGP encrypted mail on and off
	 *
	 * @param {object} _action toolbar action
	 */
	togglePgpEncrypt(_action)
	{
		// Phase 5 item 6 - see pgpMutualAutoDecided's own docblock for why this is unconditional
		this.pgpMutualAutoDecided = true;
		const self = this;
		if (_action.checked)
		{
			if (typeof mailvelope == 'undefined')
			{
				this.mailvelopeInstallationOffer();
				// switch encrypt button off again
				this.et2.getWidgetById('composeToolbar')._actionManager.getActionById('pgp').set_checked(false);
				document.querySelector('button#composeToolbar-pgp')?.classList.toggle('toolbar_toggled');
				return;
			}
			// check if we have keys for all recipents, before switching
			this.mailvelopeGetCheckRecipients().then((_recipients) =>
			{
				const mimeType = self.et2.getWidgetById('mimeType');
				// currently Mailvelope only supports plain-text, switch to it if necessary
				if (mimeType.get_value())
				{
					mimeType.set_value(false);
					// entirely client-side (compose.ts's switchMimeTypeClientSide()), matching what
					// the compose HTML/plain toggle itself does now - a full submit()/reload used to
					// run here, but compose no longer registers a postback menuaction to submit to,
					// so it just hung forever on the loading spinner (found live 2026-09-08)
					self.compose.switchMimeTypeClientSide(false);
				}
				self.mailvelopeOpenKeyring().then((_keyring) =>
				{
					self.mailvelopeCompose(_keyring);
				});
			})
			.catch((_err) =>
			{
				self.egw.message(_err.message, 'error');
				self.et2.getWidgetById('composeToolbar')._actionManager.getActionById('pgp').set_checked(false);
				document.querySelector('button#composeToolbar-pgp')?.classList.toggle('toolbar_toggled');
				return;
			});
		}
		else
		{
			// switch Mailvelop off again, but warn user he will loose his content
			Et2Dialog.show_dialog((_button_id) =>
				{
					if (_button_id == Et2Dialog.YES_BUTTON)
					{
						self.et2.getWidgetById('mimeType').set_readonly(false);
						self.et2.getWidgetById('mail_plaintext').set_disabled(false);
						document.querySelectorAll(self.mailvelope_iframe_selector).forEach(el => el.remove());
					}
					else
					{
						// same re-check pattern as the other set_checked() call sites in this method -
						// .checkbox('pgp', true) no longer exists on this widget (found live 2026-09-08,
						// clicking "No" here to keep encryption on threw "checkbox is not a function")
						self.et2.getWidgetById('composeToolbar')._actionManager.getActionById('pgp').set_checked(true);
						document.querySelector('button#composeToolbar-pgp')?.classList.toggle('toolbar_toggled');
					}
				},
				this.egw.lang('You will loose current message body, unless you save it to your clipboard!'),
				this.egw.lang('Switch off encryption?'),
				{}, Et2Dialog.BUTTONS_YES_NO, Et2Dialog.WARNING_MESSAGE, undefined, this.egw);
		}
	}

	/**
	 * Check if we have a key for all recipients
	 *
	 * @returns {Promise.<Array, Error>} Array of recipients or Error with recipients without key
	 */
	mailvelopeGetCheckRecipients()
	{
		// collect all recipients
		let recipients = this.et2.getWidgetById('to').get_value();
		recipients = recipients.concat(this.et2.getWidgetById('cc').get_value());
		recipients = recipients.concat(this.et2.getWidgetById('bcc').get_value());

		return super.mailvelopeGetCheckRecipients(recipients);
	}

	/**
	 * Phase 5 item 6, doc/ai/projects/mail-pgp-signature-verification.md - the "mutual" auto-encrypt
	 * preference's compose-time half: for a NEW compose (no source message to read a pre-existing
	 * state from, unlike item 4's reply/forward pre-check in bootstrapComposePopup()), auto-enable
	 * PGP once ALL current recipients have their OWN Autocrypt `prefer-encrypt=mutual` stored AND
	 * our own sending identity would ALSO advertise it (a real PGP key on file for that identity,
	 * the same pre-condition MailJmap.buildAutocryptHeader() itself checks before adding the
	 * attribute at actual send time) - true "both sides prefer mutual" semantics, not just one.
	 *
	 * Called from MailCompose.recipientsOnChange() - fires again on every recipient change, but
	 * `pgpMutualAutoDecided` (see its own docblock) makes this a one-shot decision per compose popup,
	 * same "default only, never enforced" contract item 4's own reply/forward pre-check already
	 * established: once decided (by a real click OR by this method), never re-evaluated or
	 * overridden again for the rest of this compose window's lifetime.
	 */
	async checkMutualAutoEncrypt() : Promise<void>
	{
		if (this.pgpMutualAutoDecided || this.mailvelope_editor) return;
		if (!isPreferenceOn(this.egw.preference('pgp_autocrypt_mutual', 'mail'))) return;

		// same rfc822-to-plain-email extraction egw_app.ts's own mailvelopeGetCheckRecipients() does -
		// the addressbook lookup below needs bare addresses, not "Name <email>" display strings
		const rfc822Preg = /<([^'" <>]+)>$/;
		const toPlainEmail = (recipient : string) =>
		{
			const matches = recipient.match(rfc822Preg);
			return (matches ? matches[1] : recipient).toLowerCase();
		};
		let recipients : string[] = this.et2.getWidgetById('to')?.get_value() || [];
		recipients = recipients.concat(this.et2.getWidgetById('cc')?.get_value() || []);
		recipients = recipients.concat(this.et2.getWidgetById('bcc')?.get_value() || []);
		recipients = recipients.map(toPlainEmail);
		if (!recipients.length) return;

		const mailaccountValue = String(this.et2?.getWidgetById?.('mailaccount')?.get_value?.() ?? '');
		const [accId, identId] = mailaccountValue.split(':', 2);
		if (!accId) return;

		let ownEmail : string | undefined;
		try
		{
			const identities = await this.jmap.getIdentities(accId);
			ownEmail = identities.find((i : any) => i.id === identId)?.email?.toLowerCase();
		}
		catch (e)
		{
			return;	// no identity resolved - fail closed, same as allRecipientsPreferMutualEncryption()
		}
		if (!ownEmail) return;

		const [recipientsMutual, ownKeys] : [boolean, Record<string, string>] = await Promise.all([
			this.jmap.allRecipientsPreferMutualEncryption(recipients),
			this.egw.request('addressbook.addressbook_bo.ajax_get_pgp_keys', [[ownEmail]]).catch(() => ({})),
		]);
		if (!recipientsMutual || !ownKeys?.[ownEmail] || this.pgpMutualAutoDecided) return;

		this.togglePgpEncrypt({checked: true});
	}

	/**
	 * Folder Management, opens the folder magnt. dialog
	 * with the selected acc_id from index tree
	 *
	 * @param {egw action object} _action actions
	 * @param {object} _senders selected node
	 */
	folderManagement(_action,_senders)
	{
		const acc_id = parseInt(_senders[0].id);
		this.egw.open_link('mail.EGroupware\\Mail\\Ui.folderManagement&acc_id='+acc_id, '_blank', '720x580');
	}

	/**
	 * Delete button handler
	 * triggers longTask dialog and send delete operation url
	 *
	 */
	folderManagementDeleteBtn()
	{
		const tree = etemplate2.getByApplication('mail')[0].widgetContainer.getWidgetById('tree');

		if (!tree.value.length)
		{
			Et2Dialog.alert(this.egw.lang('You need to select some folders first (by clicking on them)!'), this.egw.lang('Delete selected folders'));
			return;
		}

		const callbackDialog = (_btn) =>
		{
			egw.appName='mail';
			if (_btn === Et2Dialog.YES_BUTTON)
			{
				if (tree)
				{
					const selFolders = tree.value;
					if (selFolders && selFolders.length)
					{
						const msg = egw.lang('Deleting %1 folders in progress ...', selFolders.length);
						Et2Dialog.long_task((_val, _resp) =>
						{
							if (_val && _resp.type !== 'error')
							{
								const stat = selFolders.map(id => id.split('::')[1]);
								// delete the item from index folderTree
								egw.window.app.mail.removeLeaf(stat);
							}
							else
							{
								// submit
								etemplate2.getByApplication('mail')[0].widgetContainer.getInstanceManager().submit();
							}
						}, msg, egw.lang('Deleting folders'), (treeId : string) => this.folderManagementDeleteOne(treeId), selFolders, 'mail');
						return true;
					}
				}
			}
		};
		Et2Dialog.show_dialog(callbackDialog, this.egw.lang('Are you sure you want to delete all selected folders?'), this.egw.lang('Delete folder'), {},
			Et2Dialog.BUTTONS_YES_NO, Et2Dialog.WARNING_MESSAGE, undefined, this.egw);
	}

	/**
	 * Per-folder delete for the folder-management dialog's long_task() batch (folderManagementDeleteBtn())
	 * - the JMAP-first counterpart of the classic ajax_folderMgmt_delete/FolderHandler::folderMgmtDelete(),
	 * now called directly client-side instead of driving long_task's per-item server round-trip
	 * (see Et2Dialog.long_task()'s _item_callback param). Resolves the deleted folder's own (leaf)
	 * name on success - the exact same per-item contract folderMgmtDelete() already had, so
	 * folderManagementDeleteBtn()'s own success-handling (removeLeaf()) needs no change at all.
	 *
	 * On any failure throws a plain Error (long_task()'s own per-item failure contract) with the
	 * folder name and JMAP's error message - there's no classic fallback (see
	 * folderTreeAutoload()'s docblock for why).
	 */
	private folderManagementDeleteOne(treeId : string) : Promise<string>
	{
		const [profileID, path] = treeId.split('::', 2) as [string, string];
		const folderName = path.includes('/') ? path.substring(path.lastIndexOf('/') + 1) : path;

		return this.jmap.deleteMailbox(profileID, path).then(() => folderName)
			.catch((e) =>
			{
				throw new Error(this.egw.lang('Failed to delete %1', folderName) + ': ' + e.message);
			});
	}

	/**
	 * Spam Actions handler
	 *
	 * Renamed from the old spam_actions (cf12cc7f6c, "drop snake_case from remaining misc UI
	 * methods") - that commit updated mail_ui.inc.php's own onExecute string to
	 * 'javaScript:app.mail.spamActions' but missed renaming the method itself, so "Report as
	 * Spam"/"Report as Ham" threw "not a function" and never reached ajax_spamAction() at all -
	 * no folder move, no SpamTitan report (found live 2026-09-04, ralf: "Marking as Spam also does
	 * NOT move the mail to Spam folder, and send it to SpamTitan").
	 *
	 * @param {object} _action egw action
	 * @param {object} _senders nm row
	 */
	spamActions(_action, _senders)
	{
		let id,fromaddress,domain, email = '';
		let data : any = {};
		const items = [];
		//if call happens from a popup this.et2 is the wrong reference --- see deleteMessages
		const nm = this.et2.getWidgetById(this.nm_index) ??
			window?.egw?.window?.app?.mail?.et2?.getWidgetById(this.nm_index)
		// called action for a single row from toolbar
		if (_senders.length == 0)
		{
			_senders = [{id:nm.getSelection().ids[0]}];
		}

		for (const i in _senders)
		{
			id = _senders[i].id;
			data = egw.dataGetUIDdata(id);
			fromaddress = data.data.fromaddress.match(/<([^\'\" <>]+)>$/);
			email = (fromaddress && fromaddress[1])?fromaddress[1]:data.data.fromaddress;
			domain = '@'+email.split('@')[1];
			items[i] = {
				'acc_id':id.split('::')[2],
				'row_id':data.data.row_id,
				'uid': data.data.uid,
				'sender': _action.id.match(/domain/)? domain : email
			};
		}

		this.egw.json('mail.EGroupware\\Mail\\Ui.ajax_spamAction', [
			_action.id,items
		], (_data) =>{
			if (_data[1] && _data[1].length > 0)
			{
				egw.refresh(_data[0],'mail',_data[1],'delete');
				nm.clearSelection();
			}
			else
			{
				egw.message(_data[0]);
			}
		}).sendRequest(true);
	}

	spamTitanSetActionTitle(_action, _sender)
	{
		const id = _sender[0].id != 'nm'? _sender[0].id:_sender[1].id;
		let email = this.egw.lang('emails');
		let domain = this.egw.lang('domains');
		const data = egw.dataGetUIDdata(id);
		if(_sender.length === 1 && data && data.data && data.data.fromaddress)
		{
			const fromaddress = data.data.fromaddress.match(/<([^\'\" <>]+)>$/);
			email = (fromaddress && fromaddress[1]) ?fromaddress[1]:data.data.fromaddress;
			domain = email.split('@')[1];
		}
		switch (_action.id.replace(/_all$/, ''))
		{
			case 'whitelist_email_add':
				_action.set_caption(this.egw.lang('Add "%1" into whitelisted emails', email));
				break;
			case 'whitelist_email_remove':
				_action.set_caption(this.egw.lang('Remove "%1" from whiltelisted emails', email));
				break;
			case 'whitelist_domain_add':
				_action.set_caption(this.egw.lang('Add "%1" into whiltelisted domains', domain));
				break;
			case 'whitelist_domain_remove':
				_action.set_caption(this.egw.lang('Remove "%1" from whiltelisted domains', domain));
				break;
			case 'blacklist_email_add':
				_action.set_caption(this.egw.lang('Add "%1" into blacklisted emails', email));
				break;
			case 'blacklist_email_remove':
				_action.set_caption(this.egw.lang('Remove "%1" from blacklisted emails', email));
				break;
			case 'blacklist_domain_add':
				_action.set_caption(this.egw.lang('Add "%1" into blacklisted domains', domain));
				break;
			case 'blacklist_domain_remove':
				_action.set_caption(this.egw.lang('Remove "%1" from blacklisted domains', domain));
				break;
		}

		return true;
	}
	/**
	 * Implement mobile view
	 *
	 * @param {type} _action
	 * @param {type} _sender
	 */
	async mobileView(_action, _sender)
	{
		// row id in nm
		const id = _sender[0].id;

		const defaultActions= {
			actions:['delete', 'forward','reply','flagged'], // default actions to display
			check(_action:string)
			{
				return this.actions.includes(_action);
			}
		};

		if (id){
			// Every mail action backfills its target from currentlyFocussed when the toolbar hands
			// it an empty selection - Et2Toolbar always does (action.execute([])) - and a single
			// tap on mobile runs the "open" action WITHOUT selecting the row, so nothing else
			// ever sets it. Has to be the app instance, like openMessage() does for the desktop
			// popup: this used to be stashed on the view template's widget container instead and
			// copied over by et2_ready()'s own 'mail.view' case, which no longer runs at all
			// (Et2Dialog loads its template with _no_et2_ready), leaving every action in the
			// mobile message view - read/unread, flag, label, delete, reply, forward - a
			// silent no-op on an empty message id.
			this.selectedMails = [id];
			this.currentlyFocussed = id;

			const content = egw.dataGetUIDdata(id);
			content.data['toolbar'] = this.et2.getArrayMgr('sel_options').getEntry('toolbar');
			if (content.data.toaddress||content.data.fromaddress)
			{
				content.data.additionaltoaddress = (content.data.additionaltoaddress??[]).concat(content.data.toaddress);
				content.data.additionaltoaddress = 	content.data.additionaltoaddress.filter((i, item) => {
					return content.data.additionaltoaddress.indexOf(i) == item
				});
				content.data.additionalfromaddress = (content.data.additionalfromaddress??[]).concat(content.data.fromaddress);
				content.data.additionalfromaddress = content.data.additionalfromaddress.filter((i, item) => {
					return content.data.additionalfromaddress.indexOf(i) == item
				});
			}

			// Set default actions
			for(const action in content.data['toolbar'])
			{
				content.data.toolbar[action]['toolbarDefault'] = defaultActions.check(action);
			}
			// Rows fetched via client-side JMAP carry no resolved attachmentsBlock, and the view is
			// built from this row's data only, so fetch it first, like renderMessageInto() does for
			// the desktop preview
			if (Array.isArray(content.data.attachmentsBlock) && content.data.attachmentsBlock.length === 0 &&
				content.data.attachments && content.data.attachments !== '&nbsp;')
			{
				try
				{
					const resolved = await this.resolveJmapAttachmentsBlock(id);
					if (resolved && Array.isArray(resolved.attachmentsBlock) && resolved.attachmentsBlock.length)
					{
						content.data.attachmentsBlock = resolved.attachmentsBlock;
						await this.resolveAttachmentViewUrls(id, content.data.attachmentsBlock);
					}
				}
				catch (e)
				{
					console.log('Can not fetch the attachments for the mobile view!', e);
				}
			}
			// update local storage with added toolbar actions
			egw.dataStoreUID(id,content.data);
			this.scheduleMarkRead(id, content.data);
		}


		const self = this;
		this.viewEntry(_action, _sender, true, (etemplate) =>{
			// et2 object in view
			const et2 = etemplate.widgetContainer;
			// iframe to load message
			const iframe = et2.getWidgetById('iframe');
			// toolbar widget
			const toolbar = et2.getWidgetById('toolbar');
			// attachments details title DOM node
			const attachment:Et2Details = document.querySelector('.attachments');
			// Content
			const content = et2.getArrayMgr('content').data;

			if (content.attachmentsBlock.length>0 && content.attachmentsBlock[0].filename)
			{
				const sel_options = {};
				self.setupViewAttachmentActions(content, sel_options);
				et2.querySelector("et2-details.attachments").querySelector("[slot=summary]").innerHTML += content.attachmentsBlockTitle;
				et2.querySelector('#view_attachmentsBlock').querySelectorAll("et2-dropdown-button").forEach(n =>
				{
					n.select_options = sel_options['attachmentsBlock'][n.id] ?? sel_options['attachmentsBlock']['actions'];
					n.readonly = false;
				});
			}
			else
			{
				// disable attachments area if there are no attachments
				attachment.set_disabled(true);
			}

			toolbar.readonly = false;
			toolbar.actions = content.toolbar || {};


			// Request email body - fast client-side JMAP path, or the full server-rendered page
			// for special-case messages (see loadMessageBody())
			self.loadMessageBody(iframe, id, (doc) =>
			{
				const frame = iframe.getDOMNode();
				if (doc.body.querySelector('#calendar-meeting') !== null)
				{
					frame.style.display = '';
					// calendar meeting mails still need to be in iframe, therefore, we calculate the height
					// and set the iframe with a fixed height to be able to see all content without getting
					// scrollbar becuase of scrolling issue in iframe
					window.setTimeout(() =>{frame.style.height = doc.body.scrollHeight + 'px';}, 500);
				}
				else
				{
					self.resolveExternalImages(doc);
					renderAttachmentIndex(doc, content.attachmentsBlock, self.egw);
					// Deal with scrolling by setting iframe size to content height
					frame.style.height = doc.body.scrollHeight + 'px';
				}
			});
		});
	}

	/**
	 * Open smime certificate
	 *
	 * @param {type} egw
	 * @param {type} widget
	 * @returns {undefined}
	 */
	smimeSigBtn(egw, widget)
	{
		let url = '';
		if (this.isMainWindow)
		{
			const content = this.egw.dataGetUIDdata(this.currentlyFocussed);
			url = content.data.smimeSigUrl;
		}
		else
		{
			url = this.et2.getArrayMgr("content").getEntry('smimeSigUrl');
		}
		window.egw.openPopup(url,'700','400');
	}

	/**
	 * smime password dialog
	 *
	 * @param {string} _msg message
 	 */
	smimePassDialog(_msg)
	{
		const self = this;
		const pass_exp = egw.preference('smime_pass_exp', 'mail');
		const dialog = loadWebComponent("et2-dialog", {
			callback(_button_id, _value)
			{
				if (_button_id == 'send' && _value)
				{
					const pass = self.et2.getWidgetById('smime_passphrase');
					pass.set_value(_value.value);
					const toolbar = self.et2.getWidgetById('composeToolbar');
					if(typeof toolbar.value==="object")toolbar.value.action = 'send'
					else toolbar.value = {action:'send'};
					// egw.set_preference()'s own jsonq() send can still be in flight when the very
					// next request (this same submitAction() -> trySendViaJmap()) already needs the
					// value - found live 2026-09-01 (ralf: "I have not seen the cache-timeout in the
					// passphrase dialog been send to server-side, nor it been used there"). Stashed
					// on the compose instance instead, read explicitly by trySendViaJmap() - the
					// preference write stays too, purely so the NEXT time this dialog opens it
					// pre-fills with whatever was last entered.
					self.compose.smimePassExpMinutes = _value.pass_exp;
					egw.set_preference('mail', 'smime_pass_exp', _value.pass_exp);
					self.compose.submitAction(false);
				}
			},
			title: egw.lang('Request for passphrase'),
			buttons: [
				{label: this.egw.lang("Send"), id: "send", image:'send', "class": "ui-priority-primary", "default": true},
				{label: this.egw.lang("Cancel"), id: "cancel", image:'cancelDialog'}
			],
			value:{
				content:{
					value: '',
					message: _msg,
					// widget id is "pass_exp" (password.xet) - "exp_min" here never actually bound
					// to it, so the field silently fell back to its own placeholder="10" every time
					// regardless of what was last entered (found live 2026-09-01, ralf: "duration is
					// still not saved as a preference, or at least not restored from there" - the
					// preference itself was fine, this dialog just never actually read it into the
					// field)
					'pass_exp': pass_exp
			}},
			template: egw.webserverUrl+'/api/templates/default/password.xet',
			resizable: false
		},undefined);
		document.body.append(dialog as any);
	}

	/**
	 * S/MIME passphrase dialog for VIEWING a message (loadMessageBody()'s own JmapSmimePassphraseError
	 * catch, 2026-09-01 follow-up) - same "etemplate.password" template/shape as smimePassDialog()
	 * above, but generic: calls back with the entered passphrase/expiry instead of assuming a
	 * compose-send retry, since loadMessageBody() itself already knows exactly how to retry (same
	 * rowId/iframe/onLoad/signal/partID it was first called with).
	 *
	 * @param {string} _msg message
	 * @param {function} _onSubmit called with (passphrase, passExpMinutes) once the user submits
	 */
	smimeViewPassDialog(_msg, _onSubmit : (passphrase : string, passExpMinutes : number) => void)
	{
		const pass_exp = egw.preference('smime_pass_exp', 'mail');
		const dialog = loadWebComponent("et2-dialog", {
			callback(_button_id, _value)
			{
				if (_button_id == 'send' && _value)
				{
					egw.set_preference('mail', 'smime_pass_exp', _value.pass_exp);
					_onSubmit(_value.value, _value.pass_exp);
				}
			},
			title: egw.lang('Request for passphrase'),
			buttons: [
				{label: this.egw.lang("Send"), id: "send", image:'send', "class": "ui-priority-primary", "default": true},
				{label: this.egw.lang("Cancel"), id: "cancel", image:'cancelDialog'}
			],
			value:{
				content:{
					value: '',
					message: _msg,
					// widget id is "pass_exp" (password.xet) - "exp_min" here never actually bound
					// to it, so the field silently fell back to its own placeholder="10" every time
					// regardless of what was last entered (found live 2026-09-01, ralf: "duration is
					// still not saved as a preference, or at least not restored from there" - the
					// preference itself was fine, this dialog just never actually read it into the
					// field)
					'pass_exp': pass_exp
			}},
			template: egw.webserverUrl+'/api/templates/default/password.xet',
			resizable: false
		},undefined);
		document.body.append(dialog as any);
	}

	/**
	 * set attachments of smime message for mobile view
	 * @param {type} _attachments
	 */
	setSmimeAttachmentsMobile(_attachments)
	{
		const attachmentsBlock = this.et2_view.widgetContainer.getWidgetById('attachmentsBlock');
		if (attachmentsBlock && _attachments.length > 0)
		{
			attachmentsBlock.set_value({content:_attachments});
			document.querySelectorAll('.et2_details.attachments').forEach((el : HTMLElement) => el.style.display = '');
		}
	}

	/**
	 * Set attachments of smime message
	 *
	 * @param {object} _attachments
	 */
	setSmimeAttachments(_attachments)
	{
		if (egwIsMobile())
		{
			this.setSmimeAttachmentsMobile(_attachments);
			return;
		}
		let data : any = {};
		let selected = [];

		const cmprAttchObjs = (_obj1,_obj2) =>
		{
			for (let i=0;i<_obj1.length;i++)
			{
				if (_obj1[i]['mail_id'] != _obj2[i]['mail_id'] || _obj1[i]['partID'] != _obj2[i]['partID']) return false;
			}
			if (_obj1.length != _obj2.length) return false;
			return true;
		};
		if (_attachments && _attachments.length)
		{
			selected = [_attachments[0]['mail_id']];
			data = egw.dataGetUIDdata(selected[0]);
			// do not call preview if we have the attachments already resolved, avoid infinit loop
			if (data.data.attachmentsBlock.length>0 && cmprAttchObjs(data.data.attachmentsBlock, _attachments)) return;

			data.data.attachmentsBlock = _attachments;
			data.data.attachmentsBlockTitle = _attachments.lenght;
			// Also reachable from the "view" popup's own S/MIME decryption (same concern as
			// resolveSmimeAttachmentsBlock()'s own equivalent fix) - _attachments may be an array
			// built in the popup's own realm, see intoOwnerRealm()'s own docblock.
			egw.dataStoreUID(selected[0], this.intoOwnerRealm(data.data));
			this.preview(selected, this.et2.getWidgetById('nm'));
		}
	}
	/**
	 *
	 * @param {object} _data smime resolved certificate data
	 * @returns {undefined}
	 */
	setSmimeFlags(_data)
	{
		if (!_data) return;
		const self = this;
		const et2_object = egwIsMobile()? this.et2_view.widgetContainer: this.et2;
		const data = _data;
		const attachmentArea = et2_object.getWidgetById('previewAttachmentArea');
		if (attachmentArea) attachmentArea.getDOMNode().classList.remove('loading');
		const smime_signature = et2_object.getWidgetById('smime_signature');
		const smime_encryption = et2_object.getWidgetById('smime_encryption');
		const mail_container = egwIsMobile()? document.getElementsByClassName('mailContent')[0] :
				egw(window).is_popup() ? document.getElementsByClassName('mailDisplayContainer')[0] :
				et2_object.getWidgetById('mailPreviewContainer').getDOMNode();
		smime_signature.set_disabled(!data.signed);
		smime_encryption.set_disabled(!data.encrypted);
		if (!data.signed)
		{
			this.smimeClearFlags([mail_container]);
			return;
		}
		else if (data.verify)
		{
			mail_container.classList.add((data.class='smime_cert_verified'));
			smime_signature.set_class(data.class);
			smime_signature.set_statustext(data.msg);
		}
		else if (!data.verify && data.cert)
		{
			mail_container.classList.add((data.class='smime_cert_notverified'));
			smime_signature.set_class(data.class);
			smime_signature.set_statustext(data.msg);
		}
		else if (!data.verify && !data.cert)
		{
			mail_container.classList.add((data.class='smime_cert_notvalid'));
			smime_signature.set_class(data.class);
			smime_signature.set_statustext(data.msg);
		}
		if (data.unknownemail)
		{
			// a cryptographically valid signature from a certificate that doesn't even claim the
			// sender's own address proves nothing about the claimed sender - same reasoning
			// DKIM/DMARC alignment checks exist for (found live 2026-09-09, ralf, security
			// concern: "we only show a signature ... as validated, IF it's key matches the From
			// header, otherwise it should be shown as invalid"). Used to render as its own,
			// softer 'smime_cert_unknownemail' (purple) state - overridden here to the SAME
			// 'smime_cert_notvalid' (red) severity setSmimeFlags()'s own verify/cert branches
			// above already use for an outright broken signature, not a separate/lesser one.
			mail_container.classList.remove('smime_cert_verified', 'smime_cert_notverified');
			mail_container.classList.add((data.class='smime_cert_notvalid'));
			smime_signature.set_class(data.class);
			smime_signature.set_statustext(this.egw.lang(
				'S/MIME signed message, signature does NOT belong to sender %1', data.email || ''));
		}
		data.class = data.class ? data.class : "";
		const smimeSignatureNode = smime_signature.getDOMNode();
		smimeSignatureNode.onclick = () =>{
			self.smimeCertAddToContact(data,true);
		};
		smimeSignatureNode.classList.add('et2_clickable');
		const smimeEncryptionNode = smime_encryption.getDOMNode();
		smimeEncryptionNode.onclick = () =>{
			self.smimeCertAddToContact(data, true);
		};
		smimeEncryptionNode.classList.add('et2_clickable');

		// item 7 (auto-add for an already-known contact, no dialog) + item 5's own dialog now
		// actually reachable from the JMAP-native flow (found live 2026-09-09 while wiring the PGP
		// side alongside this: `data.addtocontact` was ALREADY computed server-side by
		// Smime::resolveMessage() this whole time, but nothing client-side ever read it except the
		// old classic-mail push path (MessageDisplayHandler.php's `$push->call('app.mail.
		// smimeCertAddToContact', ...)`, unreachable for a JMAP-driven display) - so this "verified
		// but not-yet-in-addressbook cert" case silently never prompted at all for JMAP mail).
		if (data.verify && data.addtocontact)
		{
			this.smimeAutoOfferAddToContact(data);
		}
	}

	/**
	 * "Verified signature, but this cert isn't (yet, or no longer matching) what's stored for this
	 * address" (`data.addtocontact`, Api\Mail\Smime::resolveMessage()) - offer to add it, mirroring
	 * pgpAutoOfferAddToContact()'s own identical shape (ralf, 2026-09-09: "we want the s/mime pgp
	 * to look similar, so users dont have to learn two different things").
	 *
	 * Item 7: if the sender's address already matches an EXISTING contact, `ajax_smimeAddCertToContact`
	 * (the SAME endpoint the dialog's own "Add this certificate" button already uses) silently
	 * updates it directly - a *verified* signature from an *already-known* contact needs no extra
	 * confirmation. Only when nothing matched (no contact at all for this address) does this fall
	 * back to the (now auto-triggered, not just click-triggered) consent dialog - unless the user
	 * has opted out entirely via the `smime_pgp_add_contact` preference's "never ask" value.
	 *
	 * @param {object} _metadata smime resolved certificate data (same shape setSmimeFlags() itself
	 *  received, and smimeCertAddToContact() already expects)
	 */
	smimeAutoOfferAddToContact(_metadata)
	{
		if (egwIsMobile()) return;
		const self = this;
		this.egw.json('mail.EGroupware\\Mail\\Ui.ajax_smimeAddCertToContact', _metadata, (_result) =>
		{
			if (_result)
			{
				// item 7: an existing contact was found and silently updated - just a quiet,
				// non-blocking confirmation, no dialog (matches the manual "Add this certificate"
				// button's own existing egw.message(_result) feedback)
				this.egw.message(_result);
				return;
			}
			if (this.egw.preference('smime_pgp_add_contact', 'mail') === 'never') return;
			self.smimeCertAddToContact(_metadata, false, true);
		}).sendRequest(true);
	}

	/**
	 * Reset flags classes and click handler
	 *
	 * @param {HTMLElement[]} _nodes
	 */
	smimeClearFlags(_nodes)
	{
		for(let i=0;i<_nodes.length;i++)
		{
			_nodes[i].classList.remove(...['smime_cert_verified',
				'smime_cert_notverified',
				'smime_cert_notvalid', 'smime_cert_unknownemail']);
		}
	}

	/**
	 * Show/hide the PGP/MIME signature status icon and border, mirroring setSmimeFlags() -
	 * a separate, deliberately non-shared trust mechanism (client-side openpgp.js verification,
	 * MailJmap.verifyPgpSignature(), jmap.ts) so it gets its own icon and CSS classes rather than
	 * reusing S/MIME's.
	 *
	 * @param {PgpSignatureResult} _data
	 */
	setPgpSignatureFlags(_data)
	{
		if (!_data) return;
		const et2_object = egwIsMobile() ? this.et2_view.widgetContainer : this.et2;
		const pgp_signature = et2_object.getWidgetById('pgp_signature');
		if (!pgp_signature) return;
		const mail_container = egwIsMobile() ? document.getElementsByClassName('mailContent')[0] :
				egw(window).is_popup() ? document.getElementsByClassName('mailDisplayContainer')[0] :
				et2_object.getWidgetById('mailPreviewContainer').getDOMNode();
		// et2-image has no "hide until proven signed" server-side binding to fall back on (unlike
		// smime_signature/smime_encryption's own `hidden="!@smime=..."` in the .xet, evaluated
		// against content that's always known server-side) - PGP detection is 100% client-side and
		// async, so this element is `hidden="true"` in both index.xet/display.xet by default and
		// ONLY this call ever un-hides it. `disabled` is deliberately NOT used for that: per
		// Et2Widget's own docblock, disabled means "still visible, greyed out, non-interactive" -
		// it does not hide anything, so an earlier version of this code (using set_disabled() the
		// same way setSmimeFlags() does) left the icon visibly showing on every message, including
		// genuinely S/MIME-only ones (found live 2026-09-09, ralf: "an s/mime signed message shows
		// now both icons, which is wrong!").
		pgp_signature.hidden = !_data.signed;
		if (!_data.signed || !mail_container)
		{
			if (mail_container) this.pgpClearFlags([mail_container]);
			return;
		}
		this.pgpClearFlags([mail_container]);
		let pgpClass, statustext;
		if (_data.verified)
		{
			pgpClass = 'pgp_sig_verified';
			statustext = this.egw.lang('PGP/MIME signed message, signature verified for %1', _data.email || '');
		}
		else if (_data.keySource !== 'none')
		{
			pgpClass = 'pgp_sig_invalid';
			// addressMismatch: the signature itself checked out cryptographically, but the
			// signing key doesn't claim the sender's address at all - MailJmap.
			// verifyPgpSignature() already forces verified=false for this (see
			// PgpSignatureResult.addressMismatch's own docblock, jmap.ts) - a more specific
			// message than the generic "verification FAILED" helps explain why a signature that
			// otherwise "worked" still isn't shown as trusted.
			statustext = _data.addressMismatch ?
				this.egw.lang('PGP/MIME signed message, signature does NOT belong to sender %1', _data.email || '') :
				this.egw.lang('PGP/MIME signed message, signature verification FAILED for %1', _data.email || '');
		}
		else
		{
			pgpClass = 'pgp_sig_unknownkey';
			statustext = this.egw.lang('PGP/MIME signed message, no public key found to verify the signature');
		}
		mail_container.classList.add(pgpClass);
		pgp_signature.set_class(pgpClass);
		pgp_signature.set_statustext(statustext);

		const self = this;
		const pgpSignatureNode = pgp_signature.getDOMNode();
		pgpSignatureNode.onclick = () =>
		{
			self.pgpKeyAddToContact(_data, true);
		};
		pgpSignatureNode.classList.add('et2_clickable');

		// item 5/7 (ralf, 2026-09-09: "we want the s/mime pgp to look similar, so users dont have
		// to learn two different things") - see smimeAutoOfferAddToContact()'s own docblock for the
		// full shape this mirrors; PgpSignatureResult.armoredKey is ONLY populated when
		// keySource==='inline' AND the key actually verified (see its own docblock), which is
		// exactly "found a usable key on this message that isn't in the addressbook yet".
		if (_data.verified && _data.armoredKey)
		{
			this.pgpAutoOfferAddToContact(_data);
		}
	}

	/**
	 * PGP analogue of smimeAutoOfferAddToContact() - see its own docblock for the full shape
	 * (item 7's "already-known contact, no dialog" auto-add + item 5's now-auto-triggered consent
	 * dialog, sharing the SAME `smime_pgp_add_contact` "never ask" preference).
	 *
	 * Two callers feed this the same `{email, armoredKey, keyFingerprint, keyUid}` shape from two
	 * different key-discovery sources: setPgpSignatureFlags() (a verified message's own inline
	 * `application/pgp-keys` attachment - `PgpSignatureResult`, no `preferEncrypt` concept at all)
	 * and MailCompose.bootstrapReply() (`mail/js/compose.ts` - an incoming `Autocrypt:` header,
	 * MailJmap.autocryptResultToPgpOffer() plus its own `preferEncrypt`, item 4's remaining wiring,
	 * 2026-09-09 - NOT yet live-verified against a real Autocrypt-header-bearing message).
	 *
	 * @param {object} _data {email, armoredKey, keyFingerprint, keyUid, preferEncrypt?} - preferEncrypt
	 *  is optional/only ever `'mutual'` (item 6's own storage, `ajax_pgpAddKeyToContact`) - absent
	 *  for the inline-key case, which has no such concept
	 */
	pgpAutoOfferAddToContact(_data)
	{
		if (egwIsMobile()) return;
		const self = this;
		this.egw.json('mail.EGroupware\\Mail\\Ui.ajax_pgpAddKeyToContact',
			{email: _data.email, armoredKey: _data.armoredKey, preferEncrypt: _data.preferEncrypt}, (_result) =>
		{
			if (_result)
			{
				// item 7: an existing contact was found and silently updated
				this.egw.message(_result);
				return;
			}
			if (this.egw.preference('smime_pgp_add_contact', 'mail') === 'never') return;
			self.pgpKeyAddToContact(_data, false, true);
		}).sendRequest(true);
	}

	/**
	 * Inform user about a message-supplied PGP key and offer to add it into the relevant contact
	 * in the addressbook - PGP analogue of smimeCertAddToContact(), same dialog shape/behaviour
	 * (same template layout, same button set, same "Never ask again" mechanism) so S/MIME and PGP
	 * don't ask the user to learn two different flows.
	 *
	 * @param {PgpSignatureResult} _data
	 * @param {boolean} _display if set to true will only show close button (user-initiated click
	 *  on the pgp_signature icon - informational only, nothing to opt out of)
	 * @param {boolean} _autoTriggered true when opened automatically by pgpAutoOfferAddToContact()
	 */
	pgpKeyAddToContact(_data, _display, _autoTriggered? : boolean)
	{
		if (egwIsMobile()) return;
		if (!_data || !_data.armoredKey) return;
		const self = this;
		// same shape as smimeCertAddToContact()'s own content.message (always set, regardless of
		// _display) - "you may add this key" (message2) is the only part conditional on _display
		const content : any = {
			message: this.egw.lang('PGP/MIME signed message, signature verified for %1', _data.email || ''),
			email: _data.email, keyUid: _data.keyUid, keyFingerprint: _data.keyFingerprint,
			armoredKey: _data.armoredKey, class: '',
		};
		const buttons : {label : any, id : string, image : string, class? : string, default? : boolean}[] = [
			{label: this.egw.lang("Close"), id: "close", image: 'cancelDialog'},
		];
		if (!_display)
		{
			buttons[1] = {
				label: this.egw.lang("Add this key into contact"),
				id: "contact",
				image: "add",
				"class": "ui-priority-primary",
				"default": true,
			};
			content.message2 = egw.lang('You may add this key into your contact, if you trust this signature.');
		}
		if (_autoTriggered)
		{
			buttons.push({label: this.egw.lang("Never ask again"), id: "never", image: "delete"});
		}
		const extra = {
			'presets[email]': _data.email,
			// keyUid is the FULL User ID string ("Name <email>") - strip the bracketed address for
			// just the display name, matching what n_given (given/display name) actually expects
			'presets[n_given]': (_data.keyUid || '').replace(/\s*<[^>]*>\s*$/, ''),
			// SAME shared 'pubkey' field S/MIME's own extra.presets uses above - addressbook_bo::
			// save() tells PGP and S/MIME content apart by which regex matches, not a separate field
			'presets[pubkey]': _data.armoredKey,
		};
		const dialog = et2_createWidget('et2-dialog', {
			callback(_button_id, _value)
			{
				if (_button_id == 'contact' && _value)
				{
					self.egw.json('mail.EGroupware\\Mail\\Ui.ajax_pgpAddKeyToContact',
						{email: _data.email, armoredKey: _data.armoredKey, preferEncrypt: _data.preferEncrypt}, (_result) =>
					{
						if (!_result)
						{
							egw.open('', 'addressbook', 'add', extra);
						}
						egw.message(_result);
					}).sendRequest(true);
				}
				else if (_button_id == 'never')
				{
					self.egw.set_preference('mail', 'smime_pgp_add_contact', 'never');
				}
			},
			title: egw.lang('PGP key info for email %1', _data.email),
			buttons: buttons,
			minWidth: 500,
			minHeight: 500,
			value: {content: content},
			template: egw.webserverUrl + '/mail/templates/default/pgpKeyAddToContact.xet?1',
			resizable: false,
		});
		document.body.append(dialog as any);
	}

	/**
	 * Reset PGP/MIME signature flag classes, mirroring smimeClearFlags()
	 *
	 * @param {HTMLElement[]} _nodes
	 */
	pgpClearFlags(_nodes)
	{
		for (let i = 0; i < _nodes.length; i++)
		{
			_nodes[i].classList.remove(...['pgp_sig_verified', 'pgp_sig_invalid', 'pgp_sig_unknownkey']);
		}
	}

	/**
	 * Inform user about sender's certificate and offers to add it into
	 * relevant contact in addressbook.
	 *
	 * @param {type} _metadata
	 * @param {boolean} _display if set to true will only show close button
	 * @param {boolean} _autoTriggered true when opened automatically by smimeAutoOfferAddToContact()
	 *  rather than by the user clicking the signature/encryption icon - adds a "Never ask again"
	 *  button (mirroring pgpKeyAddToContact()'s identical shape) that persists the
	 *  `smime_pgp_add_contact` preference; not offered on a user-initiated click, since there's
	 *  nothing to opt out of when the user asked to see this themselves
	 */
	smimeCertAddToContact(_metadata, _display, _autoTriggered? : boolean)
	{
		//do not show the dialog on mobile
		if(egwIsMobile()){
			return;
		}
		if (!_metadata || _metadata.length < 1) return;
		const self = this;
		const content = this.egw.deepExtend({message:_metadata.msg}, _metadata);
		const buttons : {label : any, id : string, image : string, class? : string, default? : boolean}[] = [

			{label: this.egw.lang("Close"), id: "close", image:'cancelDialog'}
		];
		if (!_display)
		{
			buttons[1] = {
				label: this.egw.lang("Add this certificate into contact"),
				id: "contact",
				image: "add",
				"class": "ui-priority-primary",
				"default": true
			};
			content.message2 = egw.lang('You may add this certificate into your contact, if you trust this signature.');
		}
		if (_autoTriggered)
		{
			buttons.push({label: this.egw.lang("Never ask again"), id: "never", image: "delete"});
		}
		const extra = {
			'presets[email]': _metadata.email,
			'presets[n_given]': _metadata.certDetails.subject.commonName,
			'presets[pubkey]': _metadata.cert,
			'presets[org_name]': _metadata.certDetails.subject.organizationName,
			'presets[org_unit]': _metadata.certDetails.subject.organizationUnitName
		};
		content.class="";
		const dialog = et2_createWidget('et2-dialog', {
			callback(_button_id, _value)
			{
				if (_button_id == 'contact' && _value)
				{
					self.egw.json('mail.EGroupware\\Mail\\Ui.ajax_smimeAddCertToContact',
					_metadata,(_result) =>{
						if (!_result)
						{
							egw.open('','addressbook','add',extra);
						}
						egw.message(_result);
					}).sendRequest(true);
				}
				else if (_button_id == 'never')
				{
					self.egw.set_preference('mail', 'smime_pgp_add_contact', 'never');
				}
			},
			title: egw.lang('Certificate info for email %1', _metadata.email),
			buttons: buttons,
			minWidth: 500,
			minHeight: 500,
			value:{content:content},
			template: egw.webserverUrl+'/mail/templates/default/smimeCertAddToContact.xet?1',
			resizable: false
		});
		document.body.append(dialog as any);
	}

	/**
	 * get preview pane state base on selected preference.
	 *
	 * @returns {Boolean} returns true for visible Pane and false for hiding
	 */
	getPreviewPaneState()
	{
		const previewPane = this.egw.preference('previewPane', 'mail') || 'vertical';
		let state = false;
		switch (previewPane)
		{
			case true:
			case '1':
			case 'hide':
			case 'expand':
				state = false;
				break;
			case 'fixed':
				state = true;
				break;
			default: // default is vertical
				state = true;
		}
		return state;
	}

	/**
	 * Creates a dialog for changing meesage subject
	 *
	 * @param {object} _action|_widget
	 * @param {object} _sender|_content
	 */
	modifyMessageSubjectDialog(_action, _sender)
	{
		_sender = _sender ? _sender : [{id:this.currentlyFocussed}];
		const id = (_sender && _sender.uid) ? _sender.row_id:
			_sender[0].id != 'nm'? _sender[0].id:_sender[1].id;
		const data = (_sender && _sender.uid) ? {data:_sender} : egw.dataGetUIDdata(id);
		const subject = data && data.data? data.data.subject : "";

		const dialog = et2_createWidget("et2-dialog",
		{
			callback(_button_id, _value) {
				let newSubject = null;
				if (_value && _value.value) newSubject = _value.value;

				if (newSubject && newSubject.length>0)
				{
					switch (_button_id)
					{
						case Et2Dialog.OK_BUTTON:
							egw.loading_prompt('modifyMessageSubjectDialog', true);
							egw.json('mail.EGroupware\\Mail\\Ui.ajax_saveModifiedMessageSubject', [id, newSubject], (_data) =>
							{
								egw.loading_prompt('modifyMessageSubjectDialog', false);
								if (_data && !_data.success)
								{
									egw.message(_data.msg, "error");
									return;
								}
								const nm = app.mail.et2.getWidgetById('nm');
								if (nm)
								{
									nm.applyFilters();
								}

							}).sendRequest(true);
							return;
						case "cancel":
					}
				}
			},
			title: this.egw.lang("Modify subject"),
			buttons: Et2Dialog.BUTTONS_OK_CANCEL,
			value: {content: {value: subject}},
			template: egw.webserverUrl + '/mail/templates/default/modifyMessageSubjectDialog.xet?1',
			resizable: false,
			width: 500
		});
		document.body.append(dialog as any);
	}

	/**
	 * Set predefined addresses for compose dialog
	 *
	 * @param {type} action
	 * @param {type} _senders
	 * @returns {undefined}
	 */
	setPredefinedAddresses(action, _senders)
	{
		const pref_id = _senders[0].id.split('::')[0] + '_predefined_compose_addresses';
		const prefs = egw.deepExtend({}, egw.preference(pref_id, 'mail'));
		const selOptions = {}
		for (const predefined in prefs) {
			selOptions[predefined] = [];
			for (const predefinedElement of prefs[predefined]) {
				selOptions[predefined].push({label: predefinedElement, value: predefinedElement});
			}
		}
		// @ts-ignore
		const dialog = loadWebComponent("et2-dialog",
			{
				callback: function (_button_id, _value) {
					switch (_button_id)
					{
						case Et2Dialog.OK_BUTTON:
							egw.set_preference('mail', pref_id, _value);
							return;
						case "cancel":
					}
				},
				title: this.egw.lang("Predefined addresses for compose"),
				buttons: Et2Dialog.BUTTONS_OK_CANCEL,
				value: {
					content: prefs || {},
					sel_options: selOptions
				},
				minWidth: 410,
				template: egw.webserverUrl + '/mail/templates/default/predefinedAddressesDialog.xet?',
				resizable: false,
			});
		document.body.append(dialog as any);
	}

	/**
	 * open
	 * @param _node
	 * @param _address
	 */
	onclickCompose(_node, _address)
	{
		if (_address.value && this.egw.preference('force_mailto', 'addressbook') != '1')
		{
			this.egw.open_link('mailto:' + _address.value);
		}
		else
		{
			window.open("mailto:" + _address.value);
		}
	}

	addressbookSelect()
	{
		this.openDialog('addressbook.addressbook_ui.index&template=addressbook.select');
	}

	/**
	 * Show only untranslated has been clicked
	 */
	toggleDetails(_ev, _widget)
	{
		this.nm && this.nm.applyFilters({filter2: _widget.value ? '1' : ''});
	}

	/**
	 * doc/ai/projects/mail-threaded-view.md, Phase 1 UI toggle - same mechanism as toggleDetails()
	 * above, an independent nextmatch filter key (not one of Et2Nextmatch's built-in filter/
	 * filter2/cat_id/search names, seeded instead via mail_ui::index()'s 'extra_attributes').
	 */
	toggleThreaded(_ev, _widget)
	{
		this.nm && this.nm.applyFilters({threaded: _widget.value ? '1' : ''});
	}

	/**
	 * "Unseen first" toggle (id="unseenFirst" in index.xet) - feature request 2026-10-13 (ralf):
	 * "first are the not seen messages sorted by date, and then the seen messages sorted by date".
	 * Same mechanism as toggleDetails()/toggleThreaded() above - an independent nextmatch filter
	 * key. MailJmap.buildSort() (mail/js/jmap.ts) reads `query.unseenFirst` and prepends a
	 * "hasKeyword"/"$seen" Comparator when set.
	 *
	 * Persisted as an implicit (not user-facing in Preferences) 'unseenFirstToggle' preference -
	 * restored by the 'mail.index' et2_ready case above. Nextmatch itself has no free persistence
	 * for an arbitrary custom filter key like this one (only its own sort state gets that), unlike
	 * what 'filter2'/'threaded' might suggest at a glance.
	 */
	toggleUnseenFirst(_ev, _widget)
	{
		this.nm && this.nm.applyFilters({unseenFirst: _widget.value ? '1' : ''});
		this.egw.set_preference('mail', 'unseenFirstToggle', _widget.value ? '1' : '');
	}

	/**
	 * Show/hide the "group by thread" toggle (id="threaded" in index.xet) for the given profile -
	 * hidden by default (see the widget's own `style="display:none"`), only ever revealed once a
	 * profile's JMAP bootstrap actually reports supportsThreading:true (nothing does yet, see
	 * ProfileHandler::THREADING_ENABLED). Called by MailJmap.getRows() every time a profile's token
	 * is resolved - cheap (a cached boolean, no extra round trip) and self-correcting on account
	 * switch, since a different profile may support threading while another doesn't (Phase 2+).
	 *
	 * @param _supportsThreading
	 */
	updateThreadingToggle(_supportsThreading : boolean) : void
	{
		// modern (Lit-based) et2 widgets are themselves the custom element, so the object
		// getWidgetById() returns already has a real .style - same assumption toggleDetails()'s
		// sibling sync (checkNmFilterChanged(), just below) already makes for .value
		const toggle = this.et2?.getWidgetById('threaded') as unknown as HTMLElement & { value? : boolean };
		if (toggle)
		{
			toggle.style.display = _supportsThreading ? '' : 'none';
		}
		if (!_supportsThreading && toggle && toggle.value)
		{
			// don't leave a hidden toggle silently stuck "on" (e.g. after switching from a
			// supporting to a non-supporting profile) - reset both the widget and the actual filter
			toggle.value = false;
			this.nm && this.nm.applyFilters({threaded: ''});
		}
	}

	/**
	 * Only status, flag, search and date range are filters the user set
	 *
	 * The folder is where we are, cat_id is the type of search (only matters together with a search),
	 * and the details (filter2) and threaded toggles only change how the list is shown.
	 *
	 * @param filterValues
	 * @param fwApp
	 */
	getFilterInfo(filterValues : { [id : string] : any }, fwApp : EgwFrameworkApp) : FilterInfo
	{
		const values = {...(filterValues ?? {})};
		for(const key of ['selectedFolder', 'cat_id', 'filter2', 'threaded', 'unseenFirst'])
		{
			delete values[key];
		}
		return fwApp.filterInfo(values);
	}

	/**
	 * Overwritten to also sync the "unseenFirst" toggle - the base class's own nmFilterChange()
	 * (api/js/jsapi/egw_app.ts) only ever calls checkNmFilterChanged() for a hardcoded list of
	 * attribute names ('col_filter', 'filter', 'filter2', 'cat_id', 'search') found in whatever
	 * changed - an arbitrary custom filter key like 'unseenFirst' (or 'threaded', which has this
	 * same gap) is simply never passed to checkNmFilterChanged() at all by that base method,
	 * however many times its OWN override (just below) correctly handles the id once it arrives.
	 * Confirmed live: calling nm.applyFilters({unseenFirst: '1'}) DID correctly update
	 * nm.activeFilters (the sort/filter logic worked), but the toolbar toggle's own `.value`
	 * silently never followed, for exactly this reason, both on a normal toggle click and on the
	 * preference-restore call in 'mail.index' et2_ready above.
	 *
	 * @param _ev
	 */
	nmFilterChange(_ev : Event)
	{
		super.nmFilterChange(_ev);

		const activeFilters : any = (_ev as any).detail?.activeFilters;
		if (!activeFilters || !('unseenFirst' in activeFilters)) return;
		let app_toolbar : any = this.et2.closest('egw-app')?.querySelector('[slot="main-header"]:not([disabled])');
		if (app_toolbar && app_toolbar.localName !== 'et2-template')
		{
			app_toolbar = app_toolbar?.querySelector('et2-template');
		}
		if (app_toolbar)
		{
			this.checkNmFilterChanged(app_toolbar, 'unseenFirst', activeFilters.unseenFirst ?? '');
		}
	}

	/**
	 * Check if any NM filter or search in app-toolbar needs to be updated to reflect NM internal state
	 *
	 * Overwritten to support the details toggle.
	 *
	 * @param app_toolbar
	 * @param id
	 * @param value
	 */
	checkNmFilterChanged(app_toolbar, id, value)
	{
		super.checkNmFilterChanged(app_toolbar, id, value);

		// details toggle
		if (id === 'filter2')
		{
			const details_toggle = this.et2.getWidgetById('details');
			if (details_toggle && details_toggle.value != (value === '1')) {
				details_toggle.value = value === '1';
			}
		}
		// doc/ai/projects/mail-threaded-view.md, Phase 1 UI toggle - mirrors the details toggle sync
		if (id === 'threaded')
		{
			const threaded_toggle = this.et2.getWidgetById('threaded');
			if (threaded_toggle && threaded_toggle.value != (value === '1')) {
				threaded_toggle.value = value === '1';
			}
		}
		// "Unseen first" toggle (toggleUnseenFirst()) - mirrors the details/threaded toggle sync
		if (id === 'unseenFirst')
		{
			const unseen_first_toggle = this.et2.getWidgetById('unseenFirst');
			if (unseen_first_toggle && unseen_first_toggle.value != (value === '1')) {
				unseen_first_toggle.value = value === '1';
			}
		}
	}

	/**
	 * Propagate filters in app_toolbar to NM and filter thingy
	 *
	 * Use as onchange on these filters (named like the ones in NM!)
	 *
	 * Overwritten to call this.searchtypeChange() for cat_id.
	 *
	 * @param _ev
	 * @param _widget
	 */
	changeNmFilter(_ev, _widget)
	{
		super.changeNmFilter(_ev, _widget);

		// open/close date filters
		if (_widget.id === 'cat_id')
		{
				this.searchtypeChange(_ev, _widget);
		}
	}
}
app.classes.mail = MailApp;
