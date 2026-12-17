/**
 * EGroupware - Admin - Javascript UI
 *
 * @link: https://www.egroupware.org
 * @package filemanager
 * @author Ralf Becker <RalfBecker-AT-outdoor-training.de>
 * @copyright (c) 2013-20 by Ralf Becker <RalfBecker-AT-outdoor-training.de>
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

import type {PushData} from '../../api/js/jsapi/egw_app';
import {EgwApp} from '../../api/js/jsapi/egw_app';
import {etemplate2} from "../../api/js/etemplate/etemplate2";
import {Et2Dialog} from "../../api/js/etemplate/Et2Dialog/Et2Dialog";
import type {egwAction, egwActionObject} from '../../api/js/egw_action/egw_action';
import type {Et2Nextmatch} from "../../api/js/etemplate/Et2Nextmatch/Et2Nextmatch";
import type {Et2DatagridUpdateType} from "../../api/js/etemplate/Et2Datagrid/Et2Datagrid.types";
import type {Et2SelectAccount} from "../../api/js/etemplate/Et2Select/Select/Et2SelectAccount";
import type {EgwAction} from "../../api/js/egw_action/EgwAction";
import type {EgwActionObject} from "../../api/js/egw_action/EgwActionObject";
import type {Et2Button} from "../../api/js/etemplate/Et2Button/Et2Button";
import type {LitElement} from "lit";
import {loadWebComponent} from "../../api/js/etemplate/Et2Widget/Et2Widget";
import type {Et2Template} from "../../api/js/etemplate/Et2Template/Et2Template";
import type {EgwFrameworkApp} from "../../kdots/js/EgwFrameworkApp";
import {Et2SelectThumbnail} from "../../api/js/etemplate/Et2Select/Select/Et2SelectThumbnail";
import {Et2File} from "../../api/js/etemplate/Et2File/Et2File";
import {Et2Colorpicker} from "../../api/js/etemplate/Et2Colorpicker/Et2Colorpicker";
import type {Et2Select} from "../../api/js/etemplate/Et2Select/Et2Select";
import type {Et2UrlEmail} from "../../api/js/etemplate/Et2Url/Et2UrlEmail";
import type {Et2Email} from "../../api/js/etemplate/Et2Email/Et2Email";
// egw/app are ambient globals (declare global {} in egw_global.d.ts, unconditionally included
// via tsconfig's "**/*.d.ts") - no import needed or possible.

/**
 * UI for Admin
 *
 * @augments EgwApp
 */
export class AdminApp extends EgwApp
	/**
	 * @lends app.classes.admin
	 */
{

	/**
	 * reference to iframe
	 *
	 * {et2_iframe}
	 */
	iframe : any = null;

	/**
	 * Reference to div to hold AJAX loadable pages
	 *
	 * {et2_box}
	 */
	ajax_target : any = null;

	/**
	 * Reference to ACL edit dialog (not the list)
	 */
	acl_dialog : any = null;
	tree : any = null;
	accounts : Et2Nextmatch = null;
	groups : Et2Nextmatch = null;

	/**
	 * 2nd NM, not accounts or groups which use this.nm or this.groups
	 */
	nm2 : Et2Nextmatch = null;

	/**
	 * Client-side-only tracking of "an S/MIME key now exists" after
	 * ajax_smimeCreateKeypair() succeeds, until the mailaccount dialog is
	 * reloaded. NOT sent back to the server: acc_smime_cred_id has no
	 * corresponding widget (deliberately - a submittable cred_id would let a
	 * client point Mail\Credentials::write() at an arbitrary row), so it is
	 * only ever read from content (content.getEntry('acc_smime_cred_id')),
	 * never written back via a widget.
	 */
	private smimeKeyCreated : boolean = false;

	/**
	 * Handler bound to the admin.index iframe's "load" event (et2_ready()'s 'admin.index'
	 * case) - kept as an instance field so it can be removed again before re-adding, the
	 * native equivalent of jQuery's off('load.admin').bind('load.admin', ...) namespacing.
	 */
	private _adminIframeLoadHandler : () => void = () => {};

	/**
	 * Watches <egw-app> for the filterboxes our nextmatches append to it - see _watchFilterboxes()
	 */
	private _filterboxObserver : MutationObserver = null;

	/**
	 * Has the group list been shown since admin.index was (re)loaded? - see group_list()
	 */
	private _groupsShown : boolean = false;

	/**
	 * Constructor
	 *
	 * @memberOf app.classes.admin
	 */
	constructor()
	{
		// call parent
		super('admin');
	}

	/**
	 * Destructor
	 */
	destroy(_app)
	{
		this.iframe = null;
		this.acl_dialog = null;
		this.tree?.destroy && this.tree.destroy();
		this.tree?.remove && this.tree.remove();
		this.tree = null;
		this.accounts = null;
		this.groups = null;

		this._filterboxObserver?.disconnect();
		this._filterboxObserver = null;

		this.nm2?.getDOMNode()?.removeEventListener('et2-filter', this.nmFilterChange);

		// call parent
		super.destroy(_app);
	}

	/**
	 * This function is called when the etemplate2 object is loaded
	 * and ready.  If you must store a reference to the et2 object,
	 * make sure to clean it up in destroy().
	 *
	 * @param {etemplate2} _et2
	 * @param {string} _name name of template loaded
	 */
	et2_ready(_et2, _name)
	{
		// call parent
		super.et2_ready(_et2, _name);

		// Override parent's auto-handling of nextmatches
		// admin expects this.nm to be accounts and adds this.nm2 for other nextmatches
		if(this.accounts && this.nm != this.accounts)
		{
			this.nm = this.accounts;
			this.nm.getDOMNode().addEventListener('et2-filter', this.nmFilterChange);
		}

		switch(_name)
		{
			case 'admin.index':
				const iframe = this.iframe = this.et2.getWidgetById('iframe');
				this.accounts = this.et2.getWidgetById('nm');
				this.groups = this.et2.getWidgetById('groups');
				this.groups.set_disabled(true);
				this.ajax_target = this.et2.getWidgetById('ajax_target');
				this.tree = this.et2.getWidgetById('tree');
				this._groupsShown = false;
				this._watchFilterboxes();
				// iframe is a fresh DOM node every time this case runs, but keep the
				// removeEventListener-before-addEventListener pattern (native equivalent
				// of jQuery's off()+bind()) in case the widget/node is ever reused.
				const iframeNode = iframe?.iframe;
				if (iframeNode)
				{
					iframeNode.removeEventListener('load', this._adminIframeLoadHandler);
					this._adminIframeLoadHandler = () =>
					{
						if (iframeNode.contentDocument?.location.href.match(/(\/admin\/|\/admin\/index.php|menuaction=admin.admin_ui.index)/))
						{
							iframeNode.contentDocument.location.href = 'about:blank';	// stops redirect from admin/index.php
							this.load();	// load own top-level index aka user-list
						}
					};
					iframeNode.addEventListener('load', this._adminIframeLoadHandler);
				}
				if( this.ajax_target && this.et2.getArrayMgr('content').getEntry('ajax_target'))
				{
					this.load(this.et2.getArrayMgr('content').getEntry('ajax_target'));
				}
				break;

			case 'admin.customfield_edit':
				// Load settings appropriate to currently set type
				const widget = _et2.widgetContainer.getWidgetById('cf_type');
				this.cf_type_change(null,widget);
				break;

			case 'admin.group.edit':
				this.groupMailSyncChanged(null, null, true);
				break;

			case 'admin.site-config':
				this.loginBackgroundToggle();
				this.enableAppToolbar(_et2, _name);
				break;

			case 'admin.cmds':
				const selected = this.et2.getWidgetById('nm').getSelection();
				if (selected && selected.ids.length == 1)
				{
					this.cmds_onselect(selected.ids);
				}
				else
				{
					this.et2.getWidgetById('splitter').dock();
				}
				break;
			default:
				this.enableAppToolbar(_et2, _name);
				break;
		}
	}

	/**
	 * Enable the app-toolbar, can be called for other apps showing view in admin
	 *
	 * @param _et2
	 * @param _name
	 */
	enableAppToolbar(_et2, _name)
	{
		const header = _et2.widgetContainer.getWidgetById(_name + '.header');
		if(header && header.slot === 'main-header')
		{
			// Most of these lists call their nextmatch "nm", but not all (admin.tokens uses
			// "token"), so fall back to whichever one the template actually has.
			const nm = <Et2Nextmatch>(_et2.widgetContainer.getWidgetById('nm') ??
				_et2.DOMContainer?.querySelector('et2-nextmatch'));
			if (nm && nm !== this.nm && nm !== this.nm2)
			{
				this.nm2?.getDOMNode()?.removeEventListener('et2-filter', this.nmFilterChange);
				this.nm2 = nm;
				this.nm2.getDOMNode().addEventListener('et2-filter', this.nmFilterChange);
				// update values in toolbar
				window.setTimeout(() =>
				{
					// Synthetic event, same pattern (and same pre-existing type gap) as EgwApp's own
					// nmFilterChange({detail: ...}) call in et2_ready()
					this.nmFilterChange(<any>{detail: { activeFilters: nm.activeFilters}});
				});
			}
			header.closest('egw-app')?.append(header);
			this.showAppToolbar(_name + '.header');
			this._syncFilterboxes();
		}
	}

	/**
	 * Close the right side and remove what a previously shown page put there
	 *
	 * Pages loaded into admin (eg. tracker escalations) may move their detail form into the right
	 * slot of the egw-app, which is not removed when the page itself is replaced.
	 */
	private _clearRight()
	{
		// this.et2 is a widget here, and may be gone after a page was cleared
		const frameworkApp = (this.et2?.closest?.("egw-app") ?? document.querySelector("egw-app[name=admin]")) as any;
		if(!frameworkApp)
		{
			return;
		}
		frameworkApp.querySelectorAll(":scope > [slot=right]").forEach((node : HTMLElement) => node.remove());
		frameworkApp.hideRight?.();
	}

	/**
	 * Show given url in (visible) iframe or nextmatch with accounts (!_url)
	 *
	 * @param {string} [_url=] url to show in iframe or nothing for showing
	 */
	load(_url? : string)
	{
		if (this.iframe && this.iframe.iframe?.contentDocument?.location.href
			.match(/menuaction=admin.admin_statistics.submit.+required=true/) && ( !_url ||
			!_url.match(/statistics=(postpone|canceled|submitted)/)))
		{
			this.egw.message(this.egw.lang('Please submit (or postpone) statistic first'), 'info');
			return;	// do not allow to leave statistics submit
		}
		// url outside EGroupware eg. eSyncPro linking to wikipedia
		if (_url && _url.indexOf(this.egw.webserverUrl) == -1)
		{
			window.open(_url, '_blank');
			return;
		}
		// check for mobile framework and close the sidebox/-bar
		if(window.matchMedia("(max-width: 600px)").matches)
		{
			(<EgwFrameworkApp>this.et2.closest("egw-app"))?.hideLeft();
		}
		this._clearRight();
		let ajax : any = false;
		if (_url)
		{
			// Try to load it without the iframe
			ajax = _url.match(/ajax=true/) && _url.match(/menuaction=/);
			if(ajax)
			{

				if(this.ajax_target.getDOMNode().children.length)
				{
					// Node has children already?  Check for loading over an
					// existing etemplate, and remove it first
					Array.from(this.ajax_target.getDOMNode().children).forEach((child : HTMLElement) =>
					{
						const old = etemplate2.getById(child.id);
						if(old) old.clear();
					});
					this.ajax_target.getDOMNode().replaceChildren();
				}
				// clear() nulls this.et2 if it pointed at the template just removed (any admin-owned
				// page, eg. site config); fall back to admin.index, which holds tree, nm and the egw-app
				// the toolbar lives in - nmFilterChange() and refresh() need it
				this.et2 ??= this.ajax_target.getInstanceManager()?.widgetContainer;
				// NOT converted to egw.request(): that helper always constructs its JsonRequest
				// with _context set to the calling egw instance (see Json.request() in
				// egw_json.ts), and can't take a _callback at all - both incompatible with the
				// null-context + _ajax_load_callback combination this relies on (see comment
				// below: a non-null context would flow into et2_load's response-type plugin
				// dispatch as a fallback `this`, breaking template loading).
				this.egw.json(
					framework.activeApp.getMenuaction('ajax_exec', _url),
					// It's important that the context is null, or etemplate2
					// won't load the template properly
					[_url], this._ajax_load_callback,null, true, this
				).sendRequest();
			}
			else
			{
				this.iframe.set_src(_url);
			}
			const m = _url.match(/menuaction=([^&]+)(?:.*appname=(\w+))?/);
			if(m && m.length >= 2)
			{
				const app = m[2] ? m[2] : m[1].split('.')[0];
				this.tree.set_value('/apps/'+app+'/'+m[1]);
			}
		}
		else
		{
			this.egw.app_header('');
			// blank iframe, to not keep something running there
			const iframeNode = this.iframe && this.iframe.iframe;
			if(iframeNode)
			{
				iframeNode.contentDocument.location.href = 'about:blank';
			}
		}
		this.iframe.set_disabled(!_url || ajax);
		this.nm.set_disabled(!!_url || ajax);
		this.groups.set_disabled(true);
		this.ajax_target.set_disabled(!ajax);

		const nm = <Et2Nextmatch>this.nm;
		// disable app-toolbar, if not accounts or groups (!_url) for now
		this.showAppToolbar(!nm.disabled ? 'admin.index.header' : '');

		if(!nm.disabled)
		{
			// If user list is shown, show the toolbar
			this.showAppToolbar('admin.index.header');
		}
		// Only the filters of whichever list is now visible belong in the drawer
		this._syncFilterboxes();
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
	 * @param {string} _targetapp which app's window should be refreshed, default current
	 * @return {false|*} false to stop regular refresh, thought all observers are run
	 */
	observer(_msg, _app, _id, _type, _msg_type, _targetapp)
	{
		switch(_app)
		{
			case 'admin':
				// if iframe is used --> refresh it
				const iframe_node = this.iframe ? this.iframe.iframe : undefined;
				const iframe_url = iframe_node ? iframe_node.contentDocument.location.href : undefined;
				// iframe_node has to be part of the test: with no iframe iframe_url is undefined,
				// and `undefined != 'about:blank'` is true, so this branch used to be taken
				// anyway - reaching load(undefined) and throwing on a null this.iframe. That
				// happens on every admin page that is not inside the tree's iframe, which is
				// exactly where the else branch below is the one that should run.
				if (_id && iframe_node && iframe_url != 'about:blank')
				{
					let refresh_done = false;
					// Try for intelligent et2 refresh inside iframe
					if(iframe_node && iframe_node.contentWindow && iframe_node.contentWindow.etemplate2)
					{
						const templates = iframe_node.contentWindow.etemplate2.getByApplication('admin');
						for(let i = 0; i < templates.length; i++)
						{
							templates[i].refresh(_msg, _app, _id, _type);
							refresh_done = true;
						}
					}
					if (!refresh_done)	// --> reload iframe
					{
						this.load(iframe_url);
					}
					return false;	// --> no regular refresh
				}
				else
				{
					// No iframe, so refresh the lists in the current view ourselves.  Admin
					// shows several different ones - accounts, groups, API tokens, access log -
					// and more than one can be in the same template, so every nextmatch is
					// asked rather than one picked by id.  A list that does not have the row
					// just ignores it; passing the id and type along keeps that to a single-row
					// update instead of a full reload.
					for(const et2 of etemplate2.getByApplication('admin'))
					{
						et2.widgetContainer.querySelectorAll('et2-nextmatch').forEach(
							(nm : Et2Nextmatch) => nm.refresh(_id, _type)
						);
					}
					return false;
				}
				// invalidate client-side account-cache
				this.egw.invalidate_account(_id, _type);
				// group deleted, added or updated
				if (_id < 0)
				{
					const tree = this.et2.getWidgetById('tree');
					let nm = this.et2.getWidgetById('nm');
					switch(_type)
					{
						case 'delete':
							tree.deleteItem('/groups/'+_id, false);
							if (nm) nm.getInstanceManager().submit();
							break;

						default:	// add, update, edit, null
							if (nm)
							{
								const activeFilters = nm.activeFilters;
								nm.getInstanceManager().submit();
								// re-fetch (widget may have been recreated) - reassign, not redeclare,
								// same 'nm' as declared above (switch cases share one block scope)
								nm = this.et2.getWidgetById('nm');
								nm.applyFilters(activeFilters);
							}

					}
					const refreshTree = this.et2.getWidgetById('tree');
					if (refreshTree) refreshTree.refreshItem('/groups');
					return false;	// --> no regular refresh
				}
				// not a user or group, eg. categories
				else if (!_id)
				{
					return false;	// --> no regular refresh needed
				}
		}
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
	push(pushData : PushData)
	{
		// Filter out what we're not interested in
		if([this.appname, "api-cats", "api-cf"].indexOf(pushData.app) == -1)
		{
			return;
		}

		const cat_template = "admin.categories.index";
		const cf_template = "admin.customfields";

		if(this.appname.indexOf(pushData.app) != -1 && pushData.id > 0)
		{
			this.nm.refresh(String(pushData.id), <Et2DatagridUpdateType>pushData.type);
		}
		else if(pushData.app == this.appname && pushData.id < 0)
		{
			this.groups.refresh(String(pushData.id), <Et2DatagridUpdateType>pushData.type);
			if(this.tree)
			{
				this.tree.refreshItem('/groups');
			}
		}
		else if(pushData.app == "api-cats" && etemplate2.getByTemplate(cat_template).length == 1)
		{
			(<Et2Nextmatch>etemplate2.getByTemplate(cat_template)[0].widgetContainer.getWidgetById("nm")).refresh(String(pushData.id), <Et2DatagridUpdateType>pushData.type);
		}
		else if(pushData.app == "api-cf" && etemplate2.getByTemplate(cf_template).length == 1)
		{
			(<Et2Nextmatch>etemplate2.getByTemplate(cf_template)[0].widgetContainer.getWidgetById("nm")).refresh(String(pushData.id), <Et2DatagridUpdateType>pushData.type);
		}
	}

	/**
	 * Set location of iframe for given _action and _sender (row)
	 *
	 * @param _action
	 * @param _senders
	 */
	iframe_location(_action, _senders)
	{
		const id = _senders[0].id.split('::');
		const url = _action.data.url.replace(/(%24|\$)id/, id[1]);

		this.load(url);
	}

	/**
	 * Callback to load an etemplate
	 *
	 * @param {Object[]} _data
	 */
	_ajax_load_callback(_data)
	{
		if(!_data || _data.type != undefined) return;

		// Insert the content, etemplate will load into it
		if(typeof _data === "string" || typeof _data[0] !== "undefined")
		{
			// jQuery(...).append(htmlString) parses the markup in a detached, context-free
			// fragment first, then moves the resulting nodes in - insertAdjacentHTML() instead
			// parses directly in ajax_target's live DOM context. ajax_target sits inside
			// admin.index's own <form id="admin-index">, and per the HTML5 parsing spec a
			// <form> start tag is dropped when a form pointer is already active - so
			// insertAdjacentHTML() here silently ate the loaded template's own
			// <form id="$appname-...-config"> wrapper (verified live), which is exactly the
			// node a later et2_load response looks up by DOMNodeID, causing
			// "Could not find target node" for every admin ajax_target screen. Parse into a
			// detached container first (matching jQuery's actual behavior) so a <form> in the
			// loaded HTML survives.
			const container = document.createElement('div');
			container.innerHTML = typeof _data === 'string' ? _data : _data[0];
			while(container.firstChild)
			{
				this.ajax_target.getDOMNode().appendChild(container.firstChild);
			}
		}
		else if(typeof _data.DOMNodeID == "string")
		{
			this.ajax_target.setAttribute("id", _data.DOMNodeID);
		}
	}

	/**
	 * Link hander for jDots template to just reload our iframe, instead of reloading whole admin app
	 *
	 * @param _url
	 * @return boolean true, if linkHandler took care of link, false otherwise
	 */
	linkHandler(_url)
	{
		const matches = _url.match(/menuaction=admin.admin_ui.index.*&load=([^&]+)/);
		if (_url !='about:blank' && (this.iframe != null && !_url.match('menuaction=admin.admin_ui.index') || matches))
		{
			if (matches)
			{
				_url = _url.replace(/menuaction=admin.admin_ui.index/, 'menuaction='+matches[1]).replace(/&(load=[^&]+)/g, '');
			}
			this.load(_url);
			return true;
		}
		else if(_url.match('menuaction=admin.admin_ui.index') && this.nm)
		{
			this.load();
			return true;
		}
		// can not load our own index page, has to be done by framework
		return false;
	}

	/**
	 * Run an admin module / onclick callback for tree
	 *
	 * @param {string} _id id of clicked node
	 * @param {et2_tree} _widget reference to tree widget
	 */
	run(_id, _widget)
	{
		let link = _widget.getUserData(_id, 'link');

		this.groups.set_disabled(true);

		if (_id == '/accounts' || _id.substr(0, 8) == '/groups/')
		{
			this.load();
			const parts = _id.split('/');
			this.nm.applyFilters({ filter: parts[2] ? parts[2] : '', search: ''});
			this.showAppToolbar('admin.index.header');
		}
		else if (_id === '/groups')
		{
			this.load();
			this.group_list();
		}
		else if (typeof link == 'undefined')
		{
			_widget.openItem(_id, 'toggle');
		}
		else if (link[0] == '/' || link.substr(0,4) == 'http')
		{
			link += (link.indexOf('?') >= 0 ? '&' : '?')+'nonavbar=1';
			this.load(link);
		}
		else if (link.substr(0,11) == 'javascript:')
		{
			const href_regexp = /^javascript:([^\(]+)\((.*)?\);?$/;
			const matches = link.match(href_regexp);
			let args = [];
			if (matches.length > 1 && matches[2] !== undefined)
			{
				try {
					args = JSON.parse('['+matches[2]+']');
				}
				catch(e) {	// deal with '-encloded strings (JSON allows only ")
					args = JSON.parse('['+matches[2].replace(/'/g, '"')+']');
				}
			}
			egw.applyFunc(matches[1], args);
		}
	}

	getNextmatch()
	{
		const admin = <AdminApp>app.admin;
		switch(admin?.tree?.value.toString())
		{
			case "/groups":
				return admin.groups;
			case "/accounts":
			case "":
				return admin.nm;
			default:
				if(!this.iframe?.disabled)
				{
					return null;
				}
				// Find a nextmatch in ajax_target.  A plain DOM query replaces the iterateOver()
				// this used to do: that walked the widget tree filtering on the legacy
				// et2_nextmatch class, which an <et2-nextmatch> is not an instance of (the two
				// are unrelated class hierarchies).  The tag name is what identifies it now, and
				// the id is deliberately not part of the query - admin.tokens calls its own
				// nextmatch "token", not "nm".
				return <Et2Nextmatch>Array.from(
					this.ajax_target?.getDOMNode()?.querySelectorAll('et2-nextmatch') ?? []
				).find((_nm : Et2Nextmatch) => !_nm.disabled) ?? null;
		}
	}

	/**
	 * Show the group list in the main window
	 */
	group_list()
	{
		this.nm.set_disabled(true);
		this.groups.set_disabled(false);
		this.showAppToolbar('admin.index.group.header')
		// Re-fetch the group list now that it is on screen, but only from the second visit on.
		//
		// The legacy widget was told to load by a bubbling 'show' event it listened for via
		// jQuery, and re-queried on every later one.  Et2Nextmatch has no such listener; what it
		// has is lazy="true" (index.xet), which holds its initial fetch until it is actually
		// displayed.  Together with the num_rows=0 admin_ui::index() sends for this nextmatch,
		// that means a group list nobody opens is never fetched at all - and that the first
		// visit here IS the initial fetch.  Refreshing on top of it would just be a second
		// identical request; only later visits need one, to pick up changes made since.
		if(this._groupsShown)
		{
			this.groups.refresh(undefined);
		}
		this._groupsShown = true;
		// The group list's filters are the ones that belong in the drawer now
		this._syncFilterboxes();
	}

	/**
	 * Show only the current list's filters in the app's filter drawer
	 *
	 * admin.index holds two nextmatches at once (accounts and groups) and swaps which one is
	 * displayed, and a third can be loaded into ajax_target on top of them.  Each builds its own
	 * <et2-filterbox> and appends it to the nearest ancestor offering a "filter" slot - the same
	 * <egw-app> for all of them - so the drawer would otherwise stack every list's filters.  The
	 * legacy widget kept its filters in its own header bar, so this could not happen before.
	 *
	 * Mark the inactive ones `hidden` rather than hiding them with CSS: EgwFrameworkApp.filters is
	 * `querySelector("et2-filterbox:not([hidden],[disabled])")`, so that attribute is also how the
	 * app shell picks which filterbox its "Clear filters" button, its filter-set icon and
	 * getFilterInfo() read.  Merely hiding them leaves all of those pointed at whichever filterbox
	 * happens to come first in the DOM.
	 */
	private _syncFilterboxes()
	{
		const appNode : any = document.querySelector('egw-app#admin');
		const current = this.getNextmatch();
		appNode?.querySelectorAll('et2-filterbox').forEach((filterbox : any) =>
		{
			const nm = filterbox.nextmatch;
			if(nm?.localName === 'et2-nextmatch')
			{
				filterbox.hidden = current ? nm !== current : nm.disabled;
			}
		});
		// The drawer's heading counts rows, and the shell only updates that from a search result
		// belonging to whichever nextmatch is current (EgwFrameworkApp.handleSearchResults()).
		// Switching lists produces no such result - the list we just showed already has its rows -
		// so without this the heading keeps counting the list we came from.
		if(appNode && current)
		{
			appNode.rowCount = (<Et2Nextmatch>current).totalCount ?? "";
		}
	}

	/**
	 * Re-run _syncFilterboxes() as filterboxes appear
	 *
	 * A nextmatch does not create its filterbox until its filter template arrives, which is after
	 * the switch that should have hidden it - so a one-shot sync would miss any list that was
	 * never displayed.
	 */
	private _watchFilterboxes()
	{
		const appNode = document.querySelector('egw-app#admin');
		if(!appNode || this._filterboxObserver)
		{
			return;
		}
		this._filterboxObserver = new MutationObserver((records) =>
		{
			if(records.some(r => Array.from(r.addedNodes)
				.some((n : any) => n.localName === 'et2-filterbox')))
			{
				this._syncFilterboxes();
			}
		});
		this._filterboxObserver.observe(appNode, {childList: true});
		// Both nextmatches may well have built their filterboxes before et2_ready() got here - the
		// observer only sees what is added from now on, so do one pass over what is already there.
		this._syncFilterboxes();
	}

	/**
	 * Enable application toolbar with given template name
	 *
	 * @param template
	 */
	showAppToolbar(template : string)
	{
		document.querySelectorAll('egw-app#admin et2-template[slot="main-header"]').forEach((tpl : Et2Template) => {
			tpl.set_disabled(tpl.id !== template);
		});
	}

	/**
	 * View, edit or delete a group callback for tree
	 *
	 * @param {object} _action egwAction
	 * @param {array} _senders egwActionObject _senders[0].id holds id
	 */
	group(_action, _senders)
	{
		// Tree IDs look like /groups/ID, nm uses admin::ID
		const from_nm = _senders[0].id.indexOf('::') > 0;
		const account_id = _senders[0].id.split(from_nm ? '::' : '/')[from_nm ? 1 : 2];

		switch(_action.id)
		{
			case 'view':
				this.run(from_nm ? '/groups/'+account_id : _senders[0].id, this.et2.getWidgetById('tree'));
				break;

			case 'delete':
				// Send only what the server reads: the nextmatch puts itself into action.data
				// (data.nextmatch), which cannot be serialized and made the request fail
				this.egw.request('admin_account::ajax_delete_group', [
					account_id,
					{admin_cmd: _action.data?.admin_cmd ?? {}},
					this.et2.getInstanceManager().etemplate_exec_id
				]);
				break;
			default:
				if (!_action.data.url)
				{
					alert('Missing url in action '+_action.id+'!');
					break;
				}
				let url = unescape(_action.data.url).replace('$id', account_id);
				if (url[0] != '/' && url.substr(0, 4) != 'http')
				{
					url = this.egw.link('/index.php', url);
				}
				if (_action.data.popup || _action.data.width && _action.data.height)
				{
					this.egw.open_link(url, '_blank', _action.data.popup ? _action.data.popup : _action.data.width + 'x' + _action.data.height);
				}
				else
				{
					this.load(url);
				}
				break;
		}
	}

	/**
	 * Opens a dialog to add / remove application run rights for one or more groups
	 *
	 * @param _action
	 * @param _senders
	 */
	group_run_rights(_action : EgwAction, _senders : EgwActionObject[])
	{
		// Tree IDs look like /groups/ID, nm uses admin::ID
		const from_nm = _senders[0].id.indexOf('::') > 0;
		let ids = [];
		let row_ids = []
		_senders.forEach((sender) => {
			const account_id = sender.id.split(from_nm ? '::' : '/')[from_nm ? 1 : 2];
			row_ids.push('admin::'+account_id);
			ids.push(account_id);
		})
		const dialog = <Et2Dialog>loadWebComponent("et2-dialog", {
			template: this.egw.webserverUrl + "/admin/templates/default/group.run_rights.xet",
			title: "Applications",
			hideOnEscape: true,
			width: "400",
			height: "300px",
			value: {
				content: {groups: ids}
			},
			callback: (button_id, value) => {
				if(button_id == "_cancel") return;

				let acl_id = [];
				(value.apps ?? []).forEach(app => {
					ids.forEach(account => {
						acl_id.push(app + ":" + account +":run");
					})
				});
				if(value && value.apps && acl_id.length)
				{
					const button = <Et2Button>dialog.querySelector("[id*='"+button_id+"']");
					if(button) button.disabled=true;
					this.egw.request(
						'admin_acl::ajax_change_acl',
						[acl_id, button_id.includes("_add") ? 1 : 0, [], this.et2.getInstanceManager().etemplate_exec_id]
					).then((_data) => {
						this.et2.getInstanceManager().refresh(_data.msg, this.appname,row_ids,'update');
						dialog.close();
					});
					return false;
				}
			}
		}, this.et2);
		this.et2.getInstanceManager().DOMContainer.appendChild(dialog);
		dialog.updateComplete.then(() => {
			dialog.eTemplate.widgetContainer.getWidgetById("apps").focus();
		});
	}

	/**
	 * Opens a dialog to add / remove access to one or more applications for one or more groups
	 *
	 * @param {EgwAction} _action
	 * @param {EgwActionObject[]} _senders
	 */
	group_change_access(_action : EgwAction, _senders : EgwActionObject[])
	{
		// Tree IDs look like /groups/ID, nm uses admin::ID
		const from_nm = _senders[0].id.indexOf('::') > 0;
		let ids = [];
		let row_ids = []
		_senders.forEach((sender) =>
		{
			const account_id = sender.id.split(from_nm ? '::' : '/')[from_nm ? 1 : 2];
			row_ids.push('admin::' + account_id);
			ids.push(account_id);
		})
		// Load application ACL settings
		const setChangeAccessCustomisation = async() =>
		{
			this.acl_dialog.width = 700;
			const buttons = [
				{label: egw.lang("Add"), id: "add", default: true, image: "add"},
				{label: egw.lang("Remove"), id: "remove", image: "minus"},
				{label: egw.lang("Cancel"), id: Et2Dialog.CANCEL_BUTTON, image: "cancel", align: "right"}
			];
			if(this.acl_dialog.buttons.length != buttons.length)
			{
				this.acl_dialog.buttons = buttons;
			}

			await this.acl_dialog.updateComplete;

			const account = this.acl_dialog.querySelector("#acl-edit_acl_account");
			// Set account as multiple
			account.multiple = true;

			// Set account as hidden
			account.parentNode.parentNode.classList.add('hideme');

			// Set location as multiple
			const location = this.acl_dialog.querySelector("#acl-edit_acl_location");
			location.multiple = true;
		};

		this._acl_dialog({acl_account: ids}, {}, this.et2).then(async() =>
		{
			// Dialog gets recreated several times, customise it each time
			setChangeAccessCustomisation();
			await this.acl_dialog.updateComplete
			document.body.addEventListener("close", (event) =>
			{
				if(event.target instanceof Et2Dialog)
				{
					document.body.removeEventListener("open", setChangeAccessCustomisation);
				}
			});
		})
	}

	/**
	 * Modify an ACL entry
	 *
	 * @param {object} _action egwAction
	 * @param {array} _senders egwActionObject _senders[0].id holds the id "admin::app:account:location"
	 */
	acl(_action, _senders)
	{
		const ids = [];
		for(let i=0; i < _senders.length; ++i)
		{
			ids.push(_senders[i].id.split('::').pop());	// remove "admin::" prefix
		}

		// For edit, set some data from the list since it's already there
		let content : any = _senders[0].id ? {...egw.dataGetUIDdata(_senders[0].id).data} : {};

		switch(_action.id)
		{
			case 'delete':
				this._acl_delete(ids);
				break;

			case 'add':
				// No content, even if they clicked on a row
				// Defaults set by _acl_content() based on nm values
				content = {};
				// Fall through
			case 'edit':
				this._acl_dialog(content);
				break;
		}
	}

	_acl_delete(ids)
	{
		let app = egw.app_name();	// can be either admin or preferences!
		if(app != 'admin')
		{
			app = 'preferences';
		}
		const className = app + '_acl';
		const callback = (_button_id, _value) =>
		{
			if(_button_id != Et2Dialog.OK_BUTTON)
			{
				return;
			}

			// 5th (_async) argument is false, same synchronous effect as sendRequest(false) -
			// egw.request() is always async, so there's no equivalent swap for this one.
			egw.json(className + '::ajax_change_acl', [ids, null, _value, this.et2.getInstanceManager().etemplate_exec_id], this._acl_callback, this, false, this)
				.sendRequest();
		};

		const modifications : any = {};
		const dialog_options = {
			callback: callback,
			title: this.egw.lang('Delete'),
			buttons: Et2Dialog.BUTTONS_OK_CANCEL,
			value: {
				content: {},
				sel_options: {},
				modifications: modifications,
				readonlys: {}
			},
			template: egw.webserverUrl + '/admin/templates/default/acl.delete.xet'
		};

		// Handle policy documentation tab here
		if(this.egw.user('apps').policy)
		{
			dialog_options['width'] = 550;
			modifications.tabs = {
				addTabs: true,
				extraTabs: [{
					label: egw.lang('Documentation'),
					template: 'policy.admin_cmd',
					prepend: false
				}]
			};
		}
		// Create the dialog
		this.acl_dialog = new Et2Dialog(app);
		this.acl_dialog.transformAttributes(dialog_options);
		document.body.appendChild(this.acl_dialog);
	}

	/**
	 * Create the ACL edit dialog, including defaults & fetching what can be found
	 *
	 * @param content List of content for the dialog template
	 * @param sel_options optional select options
	 * @param {etemplate2} etemplate of etemplate that 'owns' the dialog
	 * @param {string} app Name of app
	 * @param {function} callback
	 */
	async _acl_dialog(content, sel_options?, etemplate?, app?, callback? : Function)
	{
		if(typeof content == 'undefined')
		{
			content = {};
		}

		// Determine which application we're running as
		app = app ? app : egw.app_name();
		// can be either admin or preferences!
		if(app != 'admin')
		{
			app = 'preferences';
		}
		// Get by ID, since this.et2 isn't always the ACL list
		const et2 = etemplate ?? etemplate2.getById('admin-acl')?.widgetContainer ?? etemplate2.getById('acl-edit')?.widgetContainer;
		const className = app + '_acl';
		let acl_rights : any = {};
		const readonlys : any = {acl: {}};
		const modifications : any = {};

		// Select options are already here, just pull them and pass along
		sel_options = {
			...{
				acl_account: [],
				acl_location: []
			}, ...(et2.getArrayMgr('sel_options').data || {})
		};

		// Some defaults
		const list_nm = <Et2Nextmatch>et2?.getWidgetById('nm');
		if(list_nm)
		{
			// This is which checkboxes are available for each app
			acl_rights = list_nm.getArrayMgr('content').getEntry('acl_rights') ||
				await this.egw.request(className + '::ajax_get_rights', [content.acl_account]);

			// Read the filter values off the nextmatch rather than looking the two controls up
			// by id.  Where they live now depends on the context - acl.xet puts them in the
			// nextmatch's own header slot, but on a page where Et2Nextmatch generates its
			// <et2-filterbox> instead, that box is appended outside the template's DOM container
			// and getWidgetById() can not reach it.  The applied values are the same either way.
			const filters = list_nm.activeFilters;
			if(!content.acl_appname)
			{
				// Pre-set appname to currently selected
				content.acl_appname = filters.filter2 || "";
			}
			if(!content.acl_account)
			{
				content.acl_account = list_nm.getArrayMgr('content').getEntry('account_id');
			}
			if(!content.acl_location)
			{
				content.acl_location = filters.filter == 'run' ? 'run' : null;
			}
			// If no admin rights, change UI to not allow adding access to apps
			if(content.acl_location == 'run' && !egw.user('apps')['admin'])
			{
				content.acl_location = null;
			}
			if(content.acl_location == 'run')
			{
				// These are the apps the account has access to
				// Fetch current values from server
				// 5th (_async) argument is false, same synchronous effect as sendRequest(false) -
				// egw.request() is always async, so there's no equivalent swap for this one.
				this.egw.json(className+'::ajax_get_app_list', [content.acl_account], (data) => {content.apps = data;},this,false,this)
					.sendRequest();
			}
			else
			{
				// Restrict application selectbox to only apps that support ACL
				sel_options.acl_appname = [];
				for(let app in acl_rights)
				{
					sel_options.acl_appname.push({value: app, label: app});
				}
				// Sort list
				sel_options.acl_appname.sort((a, b) =>
				{
					if(a.label > b.label) return 1;
					if(a.label < b.label) return -1;
					return 0;
				});
			}

		}
		if(content.acl_appname)
		{
			// Load checkboxes & their values
			content.acl_rights = content.acl_rights ? parseInt(content.acl_rights) : null;
			Object.assign(content, {acl: [], right: [], label: []});

			// Use this to make sure we get correct app translations
			let app_egw = egw(content.acl_appname, window);

			for(let right in acl_rights[content.acl_appname])
			{
				// only user himself is allowed to grant private (16) rights
				if(right == '16' && content['acl_account'] != egw.user('account_id'))
				{
					readonlys.acl[content.acl.length] = true;
				}
				content.acl.push(content.acl_rights & parseInt(right));
				content.right.push(right);
				content.label.push(app_egw.lang(acl_rights[content.acl_appname][right]));
			}
		}

		if(content.acl_account && !egw.user('apps')['admin'])
		{
			readonlys.acl_account = true;
		}
		let wait = []

		// Make sure new accounts are in the list, client side cache won't have them
		let accounts = Array.isArray(content.acl_account) ? content.acl_account : [content.acl_account];
		accounts.forEach(account =>
		{
			wait.push(this.egw.link_title('api-accounts', account, true).then(title =>
			{
				sel_options.acl_account.push({value: account, label: title});
				sel_options.acl_location.push({value: account, label: title});
			}));
		})

		const dialog_options = {
			callback: (_button_id, _value) =>
			{
				this.acl_dialog = null;
				if(_button_id == Et2Dialog.CANCEL_BUTTON || !_button_id)
				{
					return;
				}

				// Restore account if it's readonly in dialog
				if(!_value.acl_account)
				{
					_value.acl_account = content.acl_account;
				}

				// Handle no applications selected
				if(typeof _value.apps == 'undefined' && content.acl_location == 'run')
				{
					_value.apps = [];
				}

				// Only send the request if they entered everything (or selected no apps)
				if(_value.acl_account && (_value.acl_appname && _value.acl_location || typeof _value.apps != 'undefined'))
				{
					let id : any = [];
					let account = Array.isArray(_value.acl_account) ? _value.acl_account : [_value.acl_account];
					let location = Array.isArray(_value.acl_location) ? _value.acl_location : [_value.acl_location];
					if(_value.acl_appname && account.length && location.length)
					{
						account.forEach(account =>
						{
							location.forEach(location =>
							{
								const acl_id = _value.acl_appname + ':' + account + ':' + location;
								if(content && content.id && acl_id != content.id)
								{
									// Changed the account or location, remove previous or we
									// get a new line instead of an edit
									// 5th (_async) argument is false, same synchronous effect as
									// sendRequest(false) - egw.request() is always async, so
									// there's no equivalent swap for this one.
									this.egw.json(className + '::ajax_change_acl', [content.id, 0, [], this.et2.getInstanceManager().etemplate_exec_id], null, this, false, this)
										.sendRequest();
								}
							id.push(acl_id);
							});
						});
					}
					let rights = 0;
					for(let i in _value.acl)
					{
						rights += parseInt(_value.acl[i]) * (_button_id == "remove" ? -1 : 1);
					}
					if(typeof _value.apps != 'undefined' && !_value.acl_appname)
					{
						rights = 1;
						const removed = [];

						// Loop through all apps, remove the ones with no permission
						for(let idx in sel_options.filter2)
						{
							const app = sel_options.filter2[idx].value || false;
							if(!app)
							{
								continue;
							}
							const run_id = app + ":" + _value.acl_account + ":run";
							if(_value.apps.indexOf(app) < 0 && (content.apps.indexOf(app) >= 0 || content.apps.length == 0))
							{
								removed.push(run_id);
							}
							else if(_value.apps.indexOf(app) >= 0 && content.apps.indexOf(app) < 0)
							{
								id.push(run_id);
							}
						}

						// Remove any removed
						if(removed.length > 0)
						{
							// 5th (_async) argument is false, same synchronous effect as
							// sendRequest(false) - egw.request() is always async, so there's no
							// equivalent swap for this one.
							this.egw.json(className + '::ajax_change_acl', [removed, 0, [], this.et2.getInstanceManager().etemplate_exec_id], callback ? callback : this._acl_callback, this, false, this)
								.sendRequest();
						}
					}
					// 5th (_async) argument is false, same synchronous effect as sendRequest(false)
					// - egw.request() is always async, so there's no equivalent swap for this one.
					this.egw.json(className + '::ajax_change_acl', [id, rights, _value, this.et2.getInstanceManager().etemplate_exec_id], callback ? callback : this._acl_callback, this, false, this)
						.sendRequest();
				}
			},
			title: this.egw.lang('Access control'),
			buttons: Et2Dialog.BUTTONS_OK_CANCEL,
			value: {
				content: content,
				// @todo: we need to investigate more on et2_widget_selectbox type of apps
				// where the sel options are not ready while setting its content. Therefore,
				// the explicit apps should be removed after fixing it on the widget side.
				sel_options: sel_options,// {...sel_options, apps: sel_options.filter2},
				modifications: modifications,
				readonlys: readonlys
			},
			template: egw.webserverUrl + '/admin/templates/default/acl.edit.xet'
		};

		// Handle policy documentation tab here
		if(this.egw.user('apps').policy)
		{
			dialog_options['height'] = 450;
			modifications.tabs = {
				add_tabs: true,
				extraTabs: [{
					label: egw.lang('Documentation'),
					template: 'policy.admin_cmd',
					prepend: false
				}]
			};
		}

		// Create the dialog
		return Promise.all(wait).then(() =>
		{
			this.acl_dialog = loadWebComponent("et2-dialog", dialog_options, this.et2);
			this.acl_dialog.et2 = etemplate;
			this.acl_dialog.width = "550";

			document.body.appendChild(<LitElement><unknown>this.acl_dialog);
		});
	}

	/**
	 * Change handler for ACL edit dialog application selectbox.
	 * Re-creates the dialog with the current values
	 *
	 * @param input
	 * @param widget
	 */
	acl_reopen_dialog(input, widget)
	{
		let content : any = {};
		let et2 = undefined;
		let callback = undefined;
		if(this.acl_dialog != null)
		{
			content = this.acl_dialog.get_value() || {};
			// returning tabs as content seems to screw up recreating the dialog
			// @todo: maybe this should be investigated further in et2Tabs widget
			delete(content.tabs);

			et2 = this.acl_dialog.et2 ?? undefined;
			callback = this.acl_dialog.callback ?? undefined;

			// Destroy the dialog
			this.acl_dialog.destroy();
			this.acl_dialog = null;
		}
		// Re-open the dialog
		this._acl_dialog(content, {}, et2, callback);
	}

	/**
	 * Apply the ACL popup's own filter/filter2 selects to its nextmatch
	 *
	 * The ACL list is a popup, and a nextmatch in a popup gets no generated filterbox at all
	 * (Nextmatch::beforeSendToClient() returns early for output_mode 2), so acl.xet carries these
	 * two controls itself - see the comment on its admin.acl.header template.  EgwApp's generic
	 * changeNmFilter() is not usable here: it resolves the nextmatch through the <egw-app> shell,
	 * which a popup window does not have.  The control is a DOM child of the nextmatch, so asking
	 * it for its own ancestor works in both a popup and the main window.
	 *
	 * @param _event
	 * @param _widget the filter select that changed
	 */
	aclFilterChange(_event : Event, _widget)
	{
		const nm = <Et2Nextmatch>_widget?.closest('et2-nextmatch');
		if(!nm || !_widget.id)
		{
			return;
		}
		nm.applyFilters({[_widget.id]: _widget.value});
		if(_widget.id === 'filter2')
		{
			// keep doing what $content['nm']['filter2_onchange'] used to ask for
			this.acl_app_change(_event, _widget);
		}
	}

	/**
	 * Load the new application's lang files when the app filter is changed
	 *
	 * Wired up server-side as $content['nm']['filter2_onchange'] (admin_acl::index()).  The
	 * generated filterbox (api/filter-template.php) passes that straight through as the filter2
	 * select's own onchange, so the widget handed to us is that select - where the legacy
	 * nextmatch header bar used to compile the same string with the nextmatch as its context.
	 * Handle both: a select knows its own value, a nextmatch has to be asked for the control.
	 */
	acl_app_change(_event, _widget)
	{
		const appname = (_widget?.localName === 'et2-nextmatch' ?
			_widget.getWidgetById('filter2')?.getValue() : _widget?.value) || '';
		if(appname)
		{
			let app_egw = egw(appname);
			app_egw.langRequireApp(window, appname);
		}
	}

	/**
	 * Callback called on successfull call of serverside ACL handling
	 *
	 * @param {object} _data returned from server
	 */
	_acl_callback(_data)
	{
		// Avoid the window / framework / app and just refresh the etemplate
		// Framework will try to refresh the opener
		// Get by ID, since this.et2 isn't always the ACL list
		const et2 = etemplate2.getById('admin-acl')?.widgetContainer;
		if(et2)
		{
			et2.getInstanceManager().refresh(_data.msg, this.appname, _data.ids, _data.type);
		}
		else if(_data.msg)
		{
			this.egw.message(_data.msg);
		}
	}

	/**
	 * Check to see if admin has taken away access to a category
	 *
	 * @@param {widget} button add/apply pressed button
	 */
	check_owner(button) {
		const select_owner = this.et2.getWidgetById('owner');
		const diff = [];
		// declared here (not inside the if below) since it's read after that block ends -
		// let/const are block-scoped, unlike var's function-wide hoisting
		let owner;

		if (typeof select_owner != 'undefined')
		{
			owner = select_owner.value;
		}

		if(typeof owner != 'object')
		{
			owner = [owner];
		}
		// No owner probably means selectbox is read-only, so no need to check
		if(owner == null) return true;

		const all_users = owner.indexOf('0') >= 0;

		// If they checked all users, uncheck the others
		if(all_users) {
			select_owner.value = ['0'];
			return true;
		}

		// Find out what changed
		const cat_original_owner = this.et2.getArrayMgr('content').getEntry('owner');
		if (cat_original_owner)
		{
			const selected_groups = select_owner.value.toString();

			for(let i =0;i < cat_original_owner.length;i++)
			{
				if (selected_groups.search(cat_original_owner[i]) < 0)
				{
					diff.push(cat_original_owner[i]);
				}
			}

			if (diff.length > 0)
			{
				// jQuery.map() drops null/undefined callback results from the output array -
				// .map().filter() is the native equivalent (Object.values() first since
				// select_options may be a plain object, not an array, same as jQuery.map()
				// accepts both)
				const removed_cat_label = Object.values(select_owner.select_options).map((val : any) =>
				{
					for (let j=0; j <= diff.length;j++)
					{
						if (diff[j] == val.value)
						{
							return val.label;
						}
					}
				}).filter(label => typeof label !== 'undefined');

				// Somebody will lose permission, give warning.
				if(removed_cat_label)
				{
					const msg = this.egw.lang('Removing access for groups may cause problems for data in this category.  Are you sure?  Users in these groups may no longer have access:');
					return Et2Dialog.confirm(button, msg + removed_cat_label.join(','), '');
				}
			}
		}
		return true;
	}

	/**
	 * Show icon based on icon-selectbox, hide placeholder (broken image), if no icon selected
	 *
	 * @param {widget} widget select box widget
	 */
	change_icon(widget)
	{
		const img = widget.getRoot().getWidgetById('icon_url');

		if (img)
		{
			img.set_src(widget.getValue());
		}
	}

	/**
	 * Add / edit an account
	 *
	 * @param {object} _action egwAction
	 * @param {array} _senders egwActionObject _senders[0].id holds account_id
	 */
	account(_action, _senders)
	{
		const params : any = {...this.egw.link_get_registry('addressbook', 'edit')};
		const popup = <string>this.egw.link_get_registry('addressbook', 'edit_popup');

		switch(_action.id)
		{
			case 'add':
				params.owner = '0';
				break;
			case 'copy':
				params.owner = '0';
				params.copy = true;
			// Fall through
			default:
				params.account_id = _senders[0].id.split('::').pop();	// get last :: separated part
				break;
		}

		this.egw.open_link(this.egw.link('/index.php', params), 'admin', popup, 'admin');
	}

	/**
	 * Submit statistic
	 *
	 * Webkit browsers (Chrome, Safari, ...) do NOT allow to call form.submit() from within onclick of a submit button.
	 * Therefor we first store our own form action, replace it with egroupware.org submit url and set a timeout calling
	 * submit_statistic again with just the form, to do the second submit to our own webserver
	 *
	 * @param {DOM} form
	 * @param {string} submit_url
	 * @return {boolean}
	 */
	submit_statistic(form, submit_url)
	{
		const submit = () =>
		{
			// submit to egroupware.org
			const method=form.method;
			form.method='POST';
			const action = form.action;
			form.action=submit_url;
			const target = form.target;
			form.target='_blank';
			form.submit();

			// submit to own webserver
			form.method=method;
			form.action=action;
			form.target=target;
			this.et2.getInstanceManager().submit('submit');
		};

		// Safari does NOT allow to call form.submit() outside of onclick callback
		// so we have to use browsers ugly synchron confirm
		if (navigator.userAgent.match(/Safari/) && !navigator.userAgent.match(/Chrome/))
		{
			if (confirm(this.egw.lang('Submit displayed information?')))
			{
				submit();
			}
		}
		else
		{
			Et2Dialog.show_dialog((_button) =>
				{
					if(_button == Et2Dialog.YES_BUTTON)
					{
						submit();
					}
				}, this.egw.lang('Submit displayed information?'), '', {},
				Et2Dialog.BUTTONS_YES_NO, Et2Dialog.QUESTION_MESSAGE, undefined, egw);
		}
		return false;
	}

	/**
	 * Change handler for when you change the type of a custom field.
	 * It toggles options / attributes as appropriate.
	 * @param {event object} e
	 * @param {widget object} widget
	 */
	cf_type_change(e,widget)
	{
		const root = widget.getRoot();
		const attributes = widget.getArrayMgr('content').getEntry('attributes['+widget.getValue()+']')||{};
		root.getWidgetById('cf_values').set_statustext(widget.egw().lang(widget.getArrayMgr('content').getEntry('options['+widget.getValue()+']')||''));
		root.getWidgetById('cf_len').getDOMNode().style.display = attributes.cf_len ? '' : 'none';
		root.getWidgetById('cf_rows').getDOMNode().style.display = attributes.cf_rows ? '' : 'none';
		root.getWidgetById('cf_values').getParentDOMNode().style.display = attributes.cf_values ? '' : 'none';
	}

	/**
	 * Change handler for when you delete a custom app type
	 * If Policy app is available, it asks for documentation
	 */
	cf_type_delete(e, widget)
	{
		// This callback's `this` is deliberately rebound to `widget` (via .bind(widget) below,
		// used as the dialog's transformAttributes() callback contract) - NOT the enclosing
		// AdminApp instance, so it can't be an arrow function (that would silently capture the
		// wrong `this`). See doc/ai/projects/app-ts-modernization.md's documented goal-6 exception.
		const callback = function(button, value)
		{
			if(button === Et2Dialog.YES_BUTTON)
			{
				const values = {
					...this.getInstanceManager().getValues(this.getRoot()),
					...value,
					appname: this.getRoot().getArrayMgr('content').getEntry('content_types[appname]')
				};
				egw.request('admin.admin_customfields.ajax_delete_type', [values, this.getInstanceManager().etemplate_exec_id]);

				// Immediately remove the type
				const types = this.getRoot().getWidgetById('types');
				const options = types.select_options;
				let key;
				for(key in options)
				{
					if(options.hasOwnProperty(key) && key === types.getValue())
					{
						delete options[key];
						break;
					}
				}
				types.set_select_options(options);
				this.egw().message('');

				// Trigger load of status for existing type
				types.set_value(Object.keys(options)[0]);
			}
		}.bind(widget);

		if(egw.app('policy'))
		{
			// egw_import() resolves the logical path against the build manifest, so the hashed
			// sibling chunks app.min.js imports resolve too, and de-dupes per document
			(<any>window).egw_import('/policy/js/app.min.js').then(() =>
			{
				// policy is its own nested-git-repo app (like tracker/status), invisible to
				// this file's types - same EPL/stylite-blind-spot pattern as app.stylite
				// elsewhere in this project, see doc/ai/projects/app-ts-modernization.md.
				if(typeof app.policy === 'undefined' || typeof (<any>app.policy).confirm === 'undefined')
				{
					app.policy = new app.classes.policy();
				}

				let dialog = new Et2Dialog(widget.egw());
				dialog.transformAttributes({
					callback: callback,
					template: egw.link('/policy/templates/default/admin_cmd_narrow.xet'),
					title: 'Delete',
					buttons: Et2Dialog.BUTTONS_YES_NO,
					value: {content: {}},
					width: 'auto'
				});
				widget.egw().window.document.body.appendChild(dialog);
				dialog.egw().message("Entries with a deleted type can cause problems.\nCheck for entries with this type before deleting.", 'warning');
			});
		}
		else
		{
			callback(Et2Dialog.YES_BUTTON);
		}
		return false;
	}

	/**
	 * Activate none standard SMTP mail accounts for selected users
	 *
	 * @param {egw_action} _action
	 * @param {array} _selected selected users
	 */
	emailadminActiveAccounts(_action, _selected)
	{
		const menuaction = 'admin.admin_mail.ajax_activeAccounts';
		const accounts = [];
		const msg1 = egw.lang('%1 accounts being activated', ""+Object.keys(_selected).length);

		for (let i=0;i< Object.keys(_selected).length;i++)
		{
			accounts[i] = [{id:_selected[i]['id'].split('::')[1],quota:"", domain:"", status:_action.id == 'active'?_action.id:''}, this.et2.getInstanceManager().etemplate_exec_id];
		}
		const callbackDialog = (btn) => {
			if(btn === Et2Dialog.YES_BUTTON)
			{
				// long task dialog for de/activation accounts
				Et2Dialog.long_task((_val, _resp) =>
				{
					if(_val && _resp.type !== 'error')
					{
						console.log(_val, _resp);
					}
					else
					{

					}
				}, msg1, 'Mail Accounts Activation', menuaction, accounts, 'admin');
			}
		};
		// confirmation dialog
		Et2Dialog.show_dialog(callbackDialog, egw.lang('Are you sure you want to %1 mail for selected accounts?', egw.lang(_action.id)), 'Active Mail Accounts', {},
			Et2Dialog.BUTTONS_YES_NO, Et2Dialog.WARNING_MESSAGE, undefined, egw);
	}

	/**
	 * No SSL
	 */
	SSL_NONE = 0;
	/**
	 * STARTTLS on regular tcp connection/port
	 */
	SSL_STARTTLS = 1;
	/**
	 * SSL (inferior to TLS!)
	 */
	SSL_SSL = 3;
	/**
	 * require TLS version 1+, no SSL version 2 or 3
	 */
	SSL_TLS = 2;
	/**
	 * JMAP over plain http (no encryption)
	 */
	JMAP_HTTP = 4;
	/**
	 * JMAP over https
	 */
	JMAP_HTTPS = 6;
	/**
	 * if set, verify certifcate - kept for backwards compatibility, same value as VERIFY_ENABLED
	 */
	SSL_VERIFY = 8;

	/**
	 * jQuery outerWidth(true)/outerHeight(true) equivalent: border-box size (offsetWidth/Height,
	 * no scrollbar-exclusion difference for this use) plus margin.
	 */
	private static _outerSize(el : HTMLElement) : { width : number, height : number }
	{
		const cs = getComputedStyle(el);
		return {
			width: el.offsetWidth + parseFloat(cs.marginLeft || '0') + parseFloat(cs.marginRight || '0'),
			height: el.offsetHeight + parseFloat(cs.marginTop || '0') + parseFloat(cs.marginBottom || '0')
		};
	}

	/**
	 * jQuery width()/height() equivalent: content-box size only (no padding/border/margin).
	 */
	private static _contentSize(el : HTMLElement) : { width : number, height : number }
	{
		const cs = getComputedStyle(el);
		return {
			width: el.clientWidth - parseFloat(cs.paddingLeft || '0') - parseFloat(cs.paddingRight || '0'),
			height: el.clientHeight - parseFloat(cs.paddingTop || '0') - parseFloat(cs.paddingBottom || '0')
		};
	}

	/**
	 * Resize window methode
	 *
	 * @returns {undefined}
	 */
	wizard_popup_resize()
	{
		const main_div = document.getElementById('popupMainDiv');
		const et2_container = document.querySelector<HTMLElement>('.et2_container');
		const w = {
			width: egw_getWindowInnerWidth(),
			height: egw_getWindowInnerHeight()
		};
		// Use et2_container for width since #popupMainDiv is full width, but we still need
		// to take padding/margin into account
		const et2_outer = AdminApp._outerSize(et2_container);
		const main_div_outer = AdminApp._outerSize(main_div);
		const main_div_content = AdminApp._contentSize(main_div);
		const delta_width = w.width - (et2_outer.width + (main_div_outer.width - main_div_content.width));
		const delta_height = w.height - (et2_outer.height + (main_div_outer.height - main_div_content.height));
		if(delta_width != 0 || delta_height != 0)
		{
			window.resizeTo(egw_getWindowOuterWidth() - delta_width,egw_getWindowOuterHeight() - delta_height);
		}
	}

	/**
	 * Switch account wizard to manual entry
	 */
	wizard_manual()
	{
		// jQuery's fadeToggle() animates the show/hide; there's no native one-liner for that
		// without adding CSS transitions, so this drops the animation and just toggles display
		// (not sure how to do this et2-isch, per the original comment here)
		//
		// The actual hiding comes from app.css's own `.emailadmin_manual { display: none; }` rule
		// (a stylesheet class, not an inline style) - checking `el.style.display` (the INLINE
		// style property) here was always reading an empty string, never 'none', so this toggle
		// was a no-op forever: clicking "Manual entry" just kept re-setting inline display:none,
		// which the class rule already implied, and never revealed anything. Found live
		// 2026-09-14 (ralf): after the wizard's own auto-detection got stuck on a slow/failing
		// connection, clicking "Manuelle Eingabe" as a workaround did nothing either.
		//
		// Fixed to read the actual (computed) visibility instead, and to reveal via 'revert' -
		// the CSS keyword for "ignore my own author-stylesheet rules for this property on this
		// element" - rather than an empty string, which would just fall back to the very same
		// class rule that's hiding it. `revert` restores this row's own natural table-row layout
		// (mailaccount.xet/mailwizard.*.xet only ever apply `.emailadmin_manual` to `<row>`s,
		// bar one `<et2-button>` in the mobile template, which still becomes visible - just not
		// necessarily with its usual layout - either way, a strict improvement over staying
		// invisible forever).
		document.querySelectorAll<HTMLElement>('.emailadmin_manual').forEach(el =>
		{
			el.style.display = getComputedStyle(el).display === 'none' ? 'revert' : 'none';
		});
		this.wizard_popup_resize(); // popup needs to be resized after toggling
	}

	/**
	 * onclick for continue button to show progress animation
	 *
	 * @param {object} _event event-object or information about event
	 * @param {et2_baseWidget} _widget widget causing the event
	 */
	wizard_detect(_event, _widget)
	{
		// we need to do a manual asynchronious submit to show progress animation
		// default synchronious submit stops animation!
		if (this.et2.getInstanceManager().submit('button[continue]', true))	// true = async submit
		{
			const sieve_enabled = this.et2.getWidgetById('acc_sieve_enabled');
			if (!sieve_enabled || sieve_enabled.get_value())
			{
				const output = document.getElementById('admin-mailwizard_output');
				if(output) output.style.display = 'none';
				document.querySelectorAll<HTMLElement>('td.emailadmin_progress').forEach(td => td.style.display = '');
			}
		}
		return false;
	}

	/**
	 * Set default port, if imap ssl-type changes
	 *
	 * @param {object} _event event-object or information about event
	 * @param {et2_baseWidget} _widget widget causing the event
	 */
	wizard_imap_ssl_onchange(_event, _widget)
	{
		const ssl_type = _widget.get_value();
		this.et2.getWidgetById('acc_imap_port').set_value(
			ssl_type == this.JMAP_HTTPS ? 443 : (ssl_type == this.JMAP_HTTP ? 80 :
			(ssl_type == this.SSL_SSL || ssl_type == this.SSL_TLS ? 993 : 143)));
	}

	/**
	 * Set default port, if imap ssl-type changes
	 *
	 * @param {object} _event event-object or information about event
	 * @param {et2_baseWidget} _widget widget causing the event
	 */
	wizard_smtp_ssl_onchange(_event, _widget)
	{
		const ssl_type = _widget.get_value();
		this.et2.getWidgetById('acc_smtp_port').set_value(
			ssl_type == this.JMAP_HTTPS ? 443 : (ssl_type == this.JMAP_HTTP ? 80 :
			(ssl_type == 'no' ? 25 : (ssl_type == this.SSL_SSL || ssl_type == this.SSL_TLS ? 465 : 587))));
	}

	/**
	 * Set default port, if imap ssl-type changes
	 *
	 * @param {object} _event event-object or information about event
	 * @param {et2_baseWidget} _widget widget causing the event
	 */
	wizard_sieve_ssl_onchange(_event, _widget)
	{
		const ssl_type = _widget.get_value();
		// Sieve config for a JMAP account comes from the JMAP session itself, not a separate
		// ManageSieve connection - selecting "JMAP (https/http)" here must default to the JMAP
		// port (443/80), same as wizard_imap_ssl_onchange(), not the ManageSieve-specific
		// 5190/4190 defaults - found live 2026-09-01.
		this.et2.getWidgetById('acc_sieve_port').set_value(
			ssl_type == this.JMAP_HTTPS ? 443 : (ssl_type == this.JMAP_HTTP ? 80 :
			(ssl_type == this.SSL_SSL || ssl_type == this.SSL_TLS ? 5190 : 4190)));
		this.wizard_sieve_onchange(_event, _widget);
	}

	/**
	 * Enable sieve, if user changes some setting
	 *
	 * @param {object} _event event-object or information about event
	 * @param {et2_baseWidget} _widget widget causing the event
	 */
	wizard_sieve_onchange(_event, _widget)
	{
		this.et2.getWidgetById('acc_sieve_enabled').set_value(1);
	}

	/**
	 * Callback if user changed account selction
	 *
	 * @param {object} _event event-object or information about event
	 * @param {et2_baseWidget} _widget widget causing the event
	 */
	change_account(_event, _widget)
	{
		// todo check dirty and query user to a) save changes, b) discard changes, c) cancel selection
		_widget.getInstanceManager().submit();
	}

	/**
	 * Callback if user changes notification folders: unset use-default checkbox
	 *
	 * @param {object} _event
	 * @param {et2_widget} _widget
	 */
	change_folders(_event, _widget)
	{
		const use_default = this.et2.getWidgetById('notify_use_default');
		if (use_default) use_default.set_value(false);
	}

	/**
	 * onchange callback for mail account account_id (valid for)
	 *
	 * @param {object} _event
	 * @param {et2_widget} _widget
	 */
	warnMailAccountForAllChanged(_event : Event, _widget : Et2SelectAccount)
	{
		const account_id = _widget.value;
		const old_account_id = this.et2.getArrayMgr('content').getEntry('account_id');

		// this is (no longer) an account for all
		if ((Array.isArray(account_id) ? account_id.length : account_id) &&
			// but this was an account for all
			!(Array.isArray(old_account_id) ? old_account_id.length : old_account_id))
		{
			_widget.blur();
			Et2Dialog.alert(this.egw.lang('By selecting a user or group you effectively delete the mail account for all other users!\n\nAre you really sure you want to do that?'),
				this.egw.lang('This is a mail account for ALL users!'), Et2Dialog.WARNING_MESSAGE);
		}
	}

	/**
	 * default onExecute for admin actions
	 *
	 * @param {object} _action
	 * @param {object} _senders
	 */
	account_edit_action(_action, _senders)
	{
		if (_action.data.url)
		{
			this.egw.open_link(_action.data.url, _action.data.target || '_blank', _action.data.popup);
		}
	}

	/**
	 * Clear instance cache
	 *
	 * If there is an error on server-side, resend request with an parameter allowing
	 * cache to use different method not requiring eg. so much memory
	 */
	async clear_cache()
	{
		let wait = await this.egw.message(this.egw.lang('Clear cache and register hooks') + "\n" + this.egw.lang('Please wait...'), 'info');

		this.egw.request('admin.admin_hooks.ajax_clear_cache', [])
			.then(() => {
				// If the first request succeeds
				wait.close();
				egw.message('Done');
			})
			.catch(() => {
				// If the first request fails, retry with errored=1
				this.egw.request('admin.admin_hooks.ajax_clear_cache&errored=1', [])
					.then(() => {
						// If the fallback request succeeds
						wait.close();
						egw.message('Done');
					})
					.catch(() => {
						// If the fallback request also fails, handle the error
						wait.close();
						egw.message(this.egw.lang('Failed to clear cache. Please try again later.'), 'error');
					});
			});
	}

	/**
	 * Action handler for clear credentials action
	 *
	 * @param action
	 * @param selected
	 */
	clear_credentials_handler(action : egwAction, selected: egwActionObject[])
	{
		let ids = [];
		for(let row of selected)
		{
			ids.push(row.id.split("::").pop());
		}
		this.egw.request("admin.admin_passwordreset.ajax_clear_credentials", [action.id, ids, this.et2.getInstanceManager().etemplate_exec_id]);
	}

	/**
	 * Export the stored certificate as p12.
	 *
	 * Submitted via Etemplate2.postSubmit() (a real browser <form> POST, not ajax/XHR), so the
	 * server can respond with the file directly - server-side handled by admin_mail::edit()'s
	 * smime_export_p12 flat-id button check, which calls smimeExportFile() and exit()s.
	 * A synthetic <a download> click triggered from JS turned out to be unreliable in practice
	 * (the request sometimes never even reached the server, eg. in a popup window).
	 *
	 * @param _event
	 * @param _widget the smime_export_p12 button widget
	 */
	smime_exportCert(_event, _widget)
	{
		this.et2.getInstanceManager().postSubmit(_widget);
	}

	/**
	 * Export a CSR for the stored key, same postSubmit() approach as smime_exportCert().
	 *
	 * If there is no private key stored yet, opens the certificate-details dialog to create one
	 * first (see smime_generateKey('csrkey')), which itself triggers this same postSubmit() once
	 * the ajax key-creation succeeds - one click gets you a key pair AND its CSR, no separate
	 * "create" step needed.
	 *
	 * @param _event
	 * @param _widget the smime_export_csr button widget
	 */
	smime_exportCsr(_event, _widget)
	{
		if (this.smimeKeyCreated || this.et2.getArrayMgr("content").getEntry('acc_smime_cred_id'))
		{
			this.et2.getInstanceManager().postSubmit(_widget);
		}
		else
		{
			this.smime_generateKey('csrkey');
		}
	}

	/**
	 * Enable/disable the S/MIME buttons/fields client-side after
	 * ajax_smimeCreateKeypair() succeeded, without a full page reload.
	 * Mirrors the $readonlys admin_mail::edit() sets server-side on load.
	 *
	 * The buttons disappear entirely once readonly, via their
	 * hideOnReadonly="true" template attribute (Et2Button/ButtonMixin.ts), and
	 * a readonly upload takes its whole row with it (admin app.css,
	 * .emailadmin_smime_upload) - nothing special to do here, set_readonly()
	 * alone triggers both.
	 *
	 * smime_import_cert is deliberately NOT touched here: it stays gated by
	 * smime_certFileChanged() alone (whether a certificate file is actually
	 * selected), independent of the key existing. smime_passphrase is shared
	 * by both states, so it's never toggled here either (always enabled).
	 *
	 * @param hasKey true once a private key is stored for the account
	 */
	private smime_setKeyState(hasKey : boolean)
	{
		const setReadonly = (id : string, readonly : boolean) =>
		{
			let widget : any = this.et2.getWidgetById(id);
			if (!widget) return;
			if (typeof widget.set_readonly === 'function') widget.set_readonly(readonly);
			else widget.readonly = readonly;
		};
		['smimeGenerate', 'smimeKeyUpload'].forEach(id => setReadonly(id, hasKey));
		['smime_export_p12', 'smime_delete_p12', 'smimeCertUpload', 'smimeIntermediateUpload'].forEach(id => setReadonly(id, !hasKey));
	}

	/**
	 * Enable "Import certificate" only once a certificate file has actually
	 * been selected - independent of smime_setKeyState(), which only governs
	 * whether a file CAN be chosen at all (an existing key is required).
	 *
	 * @param _event
	 * @param _widget the smimeCertUpload file widget
	 */
	smime_certFileChanged(_event, _widget)
	{
		const hasFile = !!(_widget && _widget.value && Object.keys(_widget.value).length > 0);
		let button : any = this.et2.getWidgetById('smime_import_cert');
		if (!button) return;
		if (typeof button.set_readonly === 'function') button.set_readonly(!hasFile);
		else button.readonly = !hasFile;
	}

	/**
	 * Checking "Do NOT ask passphrase" needs the CURRENT passphrase to unlock whatever key is
	 * being uploaded/is already stored, before it can be re-exported without one server-side -
	 * make that requirement visible instead of a confusing validation failure after submit.
	 *
	 * @param _event
	 * @param _widget the smime_no_passphrase checkbox
	 */
	smime_noPassphraseChanged(_event, _widget)
	{
		let passphrase : any = this.et2.getWidgetById('smime_passphrase');
		if (!passphrase) return;
		passphrase.required = !!(_widget && _widget.getValue());
	}

	/**
	 * Open the certificate-details dialog and, on confirm, ask the server to
	 * generate a new S/MIME private key + (self-signed) certificate.
	 *
	 * Prefills the dialog from the target account owner's own addressbook
	 * contact (ajax_smimeCertDefaults()) - found live 2026-09-01, every field
	 * was previously always blank regardless of what EGroupware already knew
	 * about that user.
	 *
	 * @param action 'selfsigned' just creates and stores the certificate.
	 *  'csrkey' does the same, then immediately downloads a CSR for the new
	 *  key (called from smime_exportCsr() when no key is stored yet), so a
	 *  CA-issued certificate can later replace the self-signed one via
	 *  "Import certificate".
	 */
	private smime_generateKey(action : 'selfsigned'|'csrkey')
	{
		const acc_id = this.et2.getArrayMgr("content").getEntry('acc_id');
		const called_for = this.et2.getArrayMgr("content").getEntry('called_for');

		egw.request('admin.admin_mail.ajax_smimeCertDefaults',
			[{acc_id: acc_id, called_for: called_for}, this.et2.getInstanceManager().etemplate_exec_id]
		).then((_defaults) =>
		{
			this.smime_showGenerateKeyDialog(action, acc_id, called_for, _defaults || {});
		});
	}

	/**
	 * Build and show the certificate-details dialog, prefilled with _defaults -
	 * split out of smime_generateKey() since fetching those defaults is async
	 * (see there).
	 */
	private smime_showGenerateKeyDialog(action : 'selfsigned'|'csrkey', acc_id, called_for, _defaults : object)
	{
		// this dialog's callback (below) has its own dynamic `this` (bound to the dialog itself
		// by Et2Dialog's transformAttributes()/show_dialog() contract - see the goal-6 exception
		// documented in doc/ai/projects/app-ts-modernization.md's status/js/app.ts section), so an
		// arrow function here would capture the wrong `this` - self is kept as the stable
		// reference back to this AdminApp instance for the callback (and its own nested callback)
		// to use instead.
		const self = this;
		let dialog = new Et2Dialog("mail");
		dialog.transformAttributes({
			callback(_button_id, _value)
			{
				if(_button_id != 'create' || !_value) return;

				let isValid = true;
				const required = ['countryName', 'emailAddress'];
				let widget;
				// check the required fields
				for(let i = 0; i < required.length; i++)
				{
					if(_value[required[i]])
					{
						continue;
					}
					widget = this.eTemplate.widgetContainer.getWidgetById(required[i]);
					widget.set_validation_error('This field is required!');
					isValid = false;
				}
				// check mismatch passphrase
				if (_value.passphrase && _value.passphrase !== _value.passphraseConf)
				{
					const passphraseConf = this.eTemplate.widgetContainer.getWidgetById('passphraseConf');
					passphraseConf.set_validation_error('Confirm passphrase is not match!');
					isValid = false;
				}
				if (!isValid) return false;

				const data = Object.assign({}, _value, {
					acc_id: acc_id,
					called_for: called_for,
				});
				// (_data) => {...self...} below: safe to convert to an arrow despite the
				// enclosing callback()'s own dynamic `this` (=dialog), because the body only
				// ever reads the closured `self` (=this AdminApp instance), never its own `this`.
				egw.request('admin.admin_mail.ajax_smimeCreateKeypair',
					[data, self.et2.getInstanceManager().etemplate_exec_id]
				).then((_data) =>
				{
					if (!_data || !_data.acc_smime_cred_id)
					{
						return;
					}
					self.smimeKeyCreated = true;
					self.smime_setKeyState(true);
					// keep the outer form's own data model in sync too - this ajax call
					// runs outside the normal edit()/save flow, so without this a
					// subsequent Apply/Save still submits the OLD (empty)
					// acc_smime_cred_id, and the server re-derives hide_smime_upload as
					// if no key existed yet, undoing smime_setKeyState() above (found
					// live 2026-09-01: buttons reverted to their pre-creation state
					// after Apply, only fixed by reopening the wizard). acc_smime_cred_id
					// has no widget of its own (a pure round-tripped content value), so
					// there's no set_value() to call - et2_arrayMgr has no public setter
					// either, mutate its data object directly.
					self.et2.getArrayMgr('content').data.acc_smime_cred_id = _data.acc_smime_cred_id;

					if (action == 'csrkey')
					{
						self.egw.message(self.egw.lang('Private key created, downloading CSR...'));
						self.et2.getInstanceManager().postSubmit(self.et2.getWidgetById('smime_export_csr'));
					}
					else
					{
						self.egw.message(self.egw.lang('Self-signed certificate created.'));
					}
				});
			},
			title: egw.lang(action == 'csrkey' ? 'Create private key and export CSR' : 'Create self-signed certificate'),
			buttons: [
				{label: this.egw.lang("Create"), id: "create", image: "check", "default": true},
				{label: this.egw.lang("Cancel"), id: "cancel", image: "cancel"}
			],
			value: {
				content: _defaults
			},
			template: 'admin.mailaccount.smimecertgen',
			resizable: false,
			position: 'left top'
		});
		document.body.appendChild(<LitElement><unknown>dialog);
	}

	/**
	 * Create certificate generator dialog for a self-signed certificate
	 */
	smime_genCertificate()
	{
		this.smime_generateKey('selfsigned');
	}

	/**
	 * Triggers upload for background image and updates its taglist
	 *
	 * @param {type} node
	 * @param {type} widget
	 */
	login_background_update(node, widget)
	{
		const taglist = widget._parent._children[0];
		egw.request('admin.admin_config.ajax_upload_anon_images',
			[widget.get_value(), taglist.get_value()]
		).then((_data) => {
			if(_data && typeof _data.type == "undefined")
			{
				taglist.set_value(_data);
				// set_value() does not fire a change event, so update the color/image exclusion ourselves
				this.loginBackgroundToggle();
			}
		});
		widget.value = {};
	}

	/**
	 * Login background image and background color are mutually exclusive: disable the one the other rules out
	 *
	 * A set color wins over set images (same precedence as Api\Framework\Login uses server-side), so we never
	 * disable both and leave the admin unable to change either.
	 *
	 * Called on change of either widget and once from et2_ready() - the widgets are therefore disabled from
	 * javascript only, never via a template attribute, as the latter would stop them submitting their value
	 * even after being re-enabled again.
	 */
	loginBackgroundToggle()
	{
		const image:Et2SelectThumbnail = <Et2SelectThumbnail>this.et2?.getWidgetById('newsettings[login_background_file]');
		const upload:Et2File = <Et2File>(this.et2)?.getWidgetById('login_background_upload');
		const color:Et2Colorpicker = <Et2Colorpicker>this.et2?.getWidgetById('newsettings[login_background_color]');
		// site-config is used for every app, only the api one has these widgets
		if(!image || !color || !upload) return;

		const images = image.value;
		// Et2Colorpicker does not redeclare Et2InputWidget's protected value as public, unlike the other two
		const has_color = !!color.get_value();
		const has_image = Array.isArray(images) ? images.length > 0 : !!images;

		image.disabled = has_color;
		upload.disabled = has_color;
		color.disabled = !has_color && has_image;
	}

	/**
	 * Set content of selected row
	 *
	 * @param {array} node
	 * @returns
	 */
	cmds_onselect(node)
	{
		const splitter = this.et2.getWidgetById('splitter');
		const cmds_preview = this.et2.getWidgetById('cmds_preview');
		if (node.length != 1)
		{
			splitter.dock();
			return;
		}

		if (splitter.isDocked())
		{
			splitter.undock();
		}
		const data = egw.dataGetUIDdata(node[0]);
		const policy_preview = this.et2.getWidgetById('policy_preview');
		const id = node[0].replace('admin::', '');

		if (app.policy)
		{
			cmds_preview.set_disabled(true);
			policy_preview.set_src(egw.link('/index.php', {
				menuaction:'policy.EGroupware\\Policy\\History.view',
				'cmd_id':id,
				'cmd_template': "policy.admin_cmd_history"
			}));
		}
		else
		{
			policy_preview.set_disabled(true);
			cmds_preview.set_value({content:[data.data]});
		}
	}

	/**
	 * Submit a nextmatch multi-select action from its popup dialog
	 *
	 * Replaces the legacy nm_submit_popup() + window.nm_popup_action/nm_popup_ids globals.  The
	 * category list's "Change owner" popup is a real <et2-dialog> now, so
	 * Et2NextmatchActionController.openActionPopup() takes the "already a dialog" fast path (sets
	 * .selectedIds, calls .show()) and none of nm_open_popup()'s runtime button-wrapping - which is
	 * what used to set those globals - happens any more.
	 *
	 * ButtonMixin._handleClick() has already set the clicked button's own `clicked = true` before
	 * this onclick runs, so the button's own id (eg. "owner_popup[owner_action][add]") lands in the
	 * submitted content - that is what tells the server which button was pressed, see
	 * admin_categories::index()'s `key($content[$action . '_action'] ?? [])`.  executeAction()
	 * triggers the normal whole-template submit, with the nextmatch payload (action id, selected,
	 * select_all, checkboxes) merged in by Et2Nextmatch's own value getter.  Returning false stops
	 * the button from also running its own default (would-be second) submit.
	 *
	 * @param _event
	 * @param _widget the button that was clicked
	 * @param _action_id the nm action id this popup was opened for ("owner") - the same for every
	 *  button inside one popup, matching the legacy nm_popup_action's behaviour; the button's own
	 *  id/value is what varies.
	 */
	submit_popup(_event : Event, _widget, _action_id : string) : boolean
	{
		const dialog = <Et2Dialog>_widget.closest('et2-dialog');

		const nm = <Et2Nextmatch>_widget.getInstanceManager()?.widgetContainer?.getWidgetById('nm');
		if(!nm)
		{
			return false;
		}
		// Prefer the live selection - it still carries "select all", which the dialog's own
		// .selectedIds (a plain array of ids set by openActionPopup()) does not.
		const selection = nm.getSelection();
		if(!selection.all && (<any>dialog)?.selectedIds?.length)
		{
			selection.ids = (<any>dialog).selectedIds;
		}
		nm.executeAction(_action_id, selection, {nmAction: "submit"});
		dialog?.close();
		return false;
	}

	/*******************************************************************************************************************
	 * Groupadmin methods
	 ******************************************************************************************************************/

	/**
	 * ACL button clicked
	 *
	 * @param {Event} _ev
	 * @param {et2_button} _widget
	 */
	aclGroup(_ev, _widget)
	{
		let app = _widget.id.substr(7, _widget.id.length-8);	// button[appname]
		let apps = this.et2.getArrayMgr('content').getEntry('apps');
		for (let i=0; i < apps.length; i++)
		{
			let data = apps[i];
			if (data.appname == app && data.action)
			{
				if (data.action === true)
				{
					data.action = this.egw.link('/index.php', {
						menuaction: 'admin.admin_acl.index',
						account_id: this.et2.getArrayMgr('content').getEntry('account_id'),
						acl_filter: 'other',
						acl_app: app
					});
					data.popup = '900x450';
				}
				egw(opener).open_link(data.action, data.popup ? '_blank' : '_self', data.popup);
				break;
			}
		}
	}

	/**
	 * Delete button clicked
	 *
	 * @param {Event} _ev
	 * @param {et2_button} _widget
	 */
	deleteGroup(_ev, _widget)
	{
		const account_id = this.et2.getArrayMgr('content').getEntry('account_id');
		const egw = this.egw;

		Et2Dialog.show_dialog((button) =>
		{
			if(button == Et2Dialog.YES_BUTTON)
			{
				egw.json('admin_account::ajax_delete_group', [account_id, [], _widget.getInstanceManager().etemplate_exec_id]).sendRequest(false);	// false = synchronious request
				window.close();
			}
		}, this.egw.lang('Delete this group') + '?');
	}

	/**
	 * Field changed, call server validation
	 *
	 * @param {Event} _ev
	 * @param {et2_button} _widget
	 */
	changeGroup(_ev, _widget)
	{
		const account_id = this.et2.getArrayMgr('content').getEntry('account_id');
		const data = {account_id: account_id};
		data[_widget.id] = _widget.getValue();

		this.egw.request('EGroupware\\Admin\\Groups::ajax_check', [data]).then((_msg) =>
		{
			if (_msg)
			{
				egw(window).message(_msg, 'error');	// context gets lost :(
				_widget.getDOMNode().focus();
			}
		});
	}

	/**
	 * Save or Apply of a group: ask before a change of the Stalwart sync deletes the shared mailbox of the group
	 *
	 * @param _ev
	 * @param _widget clicked button
	 * @return false to stop the submit, the dialog submits on Yes
	 */
	groupSave(_ev: Event, _widget: any): boolean
	{
		const sync = <Et2Select>this.et2?.getWidgetById('stalwart_sync');
		// mode stored on the server, not the one currently selected
		const stored = this.et2?.getArrayMgr('content').getEntry('stalwart_sync');
		if(sync && !sync.hidden && stored === 'mailbox' && ['list', 'none'].includes(<string>sync.value))
		{
			Et2Dialog.confirm(_widget,
				this.egw.lang('This change deletes the shared mailbox of the group and all mails in it. Are you sure?'),
				this.egw.lang('Delete shared mailbox'));
			return false;
		}
		return true;
	}

	/**
	 * Couple the group's email with its Stalwart sync mode
	 *
	 * With an email only list and mailbox fit, none and acl get disabled (their tooltip says why);
	 * list and mailbox require an email and are the only modes with aliases.
	 * Called on change of either widget and once from et2_ready(), which never switches the mode,
	 * so a legacy group with email and acl keeps its stored value.
	 *
	 * @param _ev
	 * @param _widget
	 * @param _initial true: called on load, do not change the mode
	 */
	groupMailSyncChanged(_ev?: Event, _widget?: any, _initial: boolean = false)
	{
		const email = <Et2UrlEmail>this.et2?.getWidgetById('account_email');
		const sync = <Et2Select>this.et2?.getWidgetById('stalwart_sync');
		const aliases = <Et2Email>this.et2?.getWidgetById('account_aliases');
		// no Stalwart: the select is hidden and nothing is coupled
		if(!email || !sync || sync.hidden) return;

		const needsNoEmail = ['none', 'acl'];
		const hasEmail = !!email.value;
		sync.select_options = sync.select_options.map(option => ({
			...option,
			disabled: hasEmail && needsNoEmail.includes(option.value)
		}));
		if(hasEmail && !_initial && (!sync.value || needsNoEmail.includes(<string>sync.value)))
		{
			sync.value = 'list';
		}
		const withEmail = ['list', 'mailbox'].includes(<string>sync.value);
		email.required = withEmail;
		if(aliases)
		{
			aliases.disabled = !withEmail;
		}
	}

	/**
	 * Clickhandler to copy given text or widget content to clipboard
	 *
	 * _widget can be a legacy et2 widget, a web-component (Et2Widget/LitElement), or a plain
	 * DOM element (see admin/templates/default/token.edit.xet's two call sites) - genuinely
	 * heterogeneous, hence `any` rather than a specific widget type; the typeof checks below
	 * are the existing runtime-shape guards for that (same idiom as
	 * et2_core_baseWidget.ts's egw_getFormValue()).
	 *
	 * @param _widget
	 * @param _text default widget content
	 */
	copyClipboard(_widget : any, _text? : string, _event? : Event)
	{
		const value = _text || (typeof _widget.get_value === 'function' ? _widget.get_value() : _widget.value);
		const node = _widget.getDOMNode() !== _widget ? _widget.getDOMNode() : _widget;
		this.egw.copyTextToClipboard(value, node, _event).then((success) =>
		{
			if(success !== false)
			{
				this.egw.message(this.egw.lang("Copied '%1' to clipboard", value), 'success');
			}
		});
	}

	/**
	 * Batch reset multiple account passwords
	 *
	 * JS callback for admin_passwordreset so we can do longtask.  Values come from the current admin etemplate.
	 */
	async bulkPasswordReset()
	{
		const data = [];
		const values = this.et2.getInstanceManager().getValues(this.et2);
		values.etemplate_exec_id = this.et2.getInstanceManager().etemplate_exec_id;
		let users = values.users ?? [];
		delete values.users;

		if(users.includes("~all~"))
		{
			// Doesn't always give _all_ accounts
			const accounts = await egw.accounts("accounts");
			debugger;
		}
		if(users.length == 0)
		{
			return;
		}

		for(let i = 0; i < users.length; i++)
		{
			data.push({values, user: users[i]});
		}

		Et2Dialog.long_task(
			null, "", "Bulk Password Reset",
			"admin.admin_passwordreset.ajax_reset",
			data, this.egw
		);
	}

	/**
	 * Token of the currently-running push round-trip test, or null if none is running - set by
	 * pushTestStart(), consumed by pushTestMessage(). Correlating on a token (rather than
	 * assuming the synchronous response or the async push reliably finishes first) is required
	 * because that ordering is not deterministic - it can go either way: on a slow/production
	 * setup the push can lag behind, but on a fast local one the push can arrive via the
	 * WebSocket before this page's own JS has even finished loading enough to call
	 * pushTestStart() (found live testing this feature - the push landed ~150ms after the
	 * request, well before the page's own module bootstrap had run). pushTestPending buffers
	 * that early-arrival case so pushTestStart() can still resolve it as a success.
	 */
	private pushTestToken : string = null;
	private pushTestTimer : number = null;
	private pushTestPending : { token : string, message : string } = null;

	/**
	 * Start a push round-trip test (swoolepush/test.php): waits up to `timeout` ms for the
	 * matching-token push (pushTestMessage()) to arrive, showing the failure message only if it
	 * doesn't - no message is shown before that, only ever one of the two final outcomes.
	 * Resolves immediately if that push already arrived and is sitting in pushTestPending.
	 *
	 * @param token random token identifying this test run, echoed back by the matching push
	 * @param timeout ms to wait for the matching push before declaring failure
	 * @param failure_message
	 */
	pushTestStart(token : string, timeout : number, failure_message : string)
	{
		if (this.pushTestPending && this.pushTestPending.token === token)
		{
			egw.message(this.pushTestPending.message, 'success');
			this.pushTestPending = null;
			return;
		}
		this.pushTestPending = null;
		this.pushTestToken = token;

		window.clearTimeout(this.pushTestTimer);
		this.pushTestTimer = window.setTimeout(() =>
		{
			if (this.pushTestToken === token)
			{
				this.pushTestToken = null;
				egw.message(failure_message, 'error');
			}
		}, timeout);
	}

	/**
	 * Push arrived for a push-test (swoolepush/test.php). If pushTestStart() for this exact
	 * token already ran, shows success right away; if it hasn't run yet (the push can arrive
	 * before this page's own JS bootstrap has, see pushTestToken's docs), buffers it in
	 * pushTestPending for pushTestStart() to pick up. A token matching neither is a stale push
	 * left over from an earlier, already-resolved run and is ignored.
	 *
	 * @param token
	 * @param message
	 */
	pushTestMessage(token : string, message : string)
	{
		if (token === this.pushTestToken)
		{
			window.clearTimeout(this.pushTestTimer);
			this.pushTestToken = null;
			egw.message(message, 'success');
		}
		else if (!this.pushTestToken)
		{
			this.pushTestPending = { token, message };
		}
	}

	/**
	 * Update application color onchange
	 *
	 * @param _ev
	 * @param _widget
	 */
	updateAppColor(_app, _color : string)
	{
		egw.request('api.EGroupware\\Api\\Egw\\Applications.ajax_updateAppColor', [_app, _color]);
	}

	/**
	 * Update application order onchange
	 *
	 * @param _ev
	 * @param _widget
	 */
	updateAppOrder(_app, _order : string)
	{
		egw.request('api.EGroupware\\Api\\Egw\\Applications.ajax_updateAppOrder', [_app, _order]);
	}
}

app.classes.admin = AdminApp;