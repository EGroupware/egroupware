/**
 * EGroupware clientside Application javascript base object
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package etemplate
 * @subpackage api
 * @link https://www.egroupware.org
 * @author Ralf Becker <rb@egroupware.org>
 * @author Hadi Nategh <hn@groupware.org>
 * @author Nathan Gray <ng@groupware.org>
 */

import {etemplate2} from "../etemplate/etemplate2";
import type {Et2Template} from "../etemplate/Et2Template/Et2Template";
import {et2_nextmatch} from "../etemplate/et2_extension_nextmatch";
import {et2_createWidget} from "../etemplate/et2_core_widget";
import type {IegwAppLocal} from "./egw_global";
import {egw_getFramework} from "./egw_global";
import Sortable from 'sortablejs/modular/sortable.complete.esm.js';
import {et2_valueWidget} from "../etemplate/et2_core_valueWidget";
import {fetchAll, nm_action} from "../etemplate/et2_extension_nextmatch_actions";
import {selectAllFlag} from "../etemplate/Et2Nextmatch/selectAllFlag";
import {Et2Dialog} from "../etemplate/Et2Dialog/Et2Dialog";
import {Et2Favorites} from "../etemplate/Et2Favorites/Et2Favorites";
import type {Et2Widget} from "../etemplate/Et2Widget/Et2Widget";
import {loadWebComponent} from "../etemplate/Et2Widget/Et2Widget";
import type {EgwAction} from "../egw_action/EgwAction";
import {Et2MergeDialog} from "../etemplate/Et2Dialog/Et2MergeDialog";
import {EgwActionObject} from "../egw_action/EgwActionObject";
import type {Et2Details} from "../etemplate/Layout/Et2Details/Et2Details";
import {Et2Checkbox} from "../etemplate/Et2Checkbox/Et2Checkbox";
import {egw_globalObjectManager} from "../egw_action/egw_action";
import type {EgwFrameworkApp} from "../../../kdots/js/EgwFrameworkApp";
import {Et2ButtonIcon} from "../etemplate/Et2Button/Et2ButtonIcon";
import type {Et2Select} from "../etemplate/Et2Select/Et2Select";
import {Et2FavoritesMenu} from "../etemplate/Et2Favorites/Et2FavoritesMenu";
import {Favorite} from "../etemplate/Et2Favorites/Favorite";
import {Et2Nextmatch} from "../etemplate/Et2Nextmatch/Et2Nextmatch";

/**
 * Type for push-message
 */
export interface PushData
{
	type : "add" | "edit" | "update" | "delete" | "unknown";
	app : string;	// app-name, can include a subtype eg. "projectmanager-element"
	id : string | number;
	acl? : any;	// app-specific acl data, eg. the owner, or array of participants
	account_id : number;	// user that caused the change
	[propName : string] : any;	// arbitrary more parameters
}

/**
 * Common base class for application javascript
 * Each app should extend as needed.
 *
 * All application Type-/JavaScript should be inside.  Initialization goes in constructor(),
 * clean-up code goes in destroy().  Initialization is done once all js is loaded.
 *
 * import {EgwApp, PushData} from '../../api/js/jsapi/egw_app';
 *
 * class AppnameApp extends EgwApp
 * {
 * 	/**
 * 	 * Constructor
 * 	 */ /*
 *	construct()
 *	{
 *		// Call the parent constructor
 *		super('appname');
 *
 *		// Init appname own stuff
 *		if ( egw.preference('dateformat', 'common') )
 *		{
 *			// etc
 *		}
 *	}
 *	// more class methods like et2_ready()
 *	/**
 * 	 * This function is called when the etemplate2 object is loaded
 * 	 * and ready.  If you must store a reference to the et2 object,
 * 	 * make sure to clean it up in destroy().
 * 	 *
 * 	 * @param {etemplate2} _et2
 * 	 * @param {string} _name name of template loaded
 *   */ /*
 *	et2_ready(_et2, _name)
 *	{
 * 		// call parent
 * 		super.et2_ready(_et2, _name);
 *
 * 		switch(_name)
 *		{
 * 			case 'appname.index':
 *				// do stuff for the index template
 *				break;
 * 		}
 *	}
 * }
 */
export abstract class EgwApp
{
	/**
	 * Internal application name - pass this in constructor
	 */
	readonly appname : string;

	/**
	 * Internal reference to the most recently loaded etemplate2 widget tree
	 *
	 * NOTE: This variable can change which etemplate it points to as the user
	 * works.  For example, loading the home or admin apps can cause
	 * et2_ready() to be called again with a different template.  this.et2 will
	 * then point to a different template.  If the user then closes that tab,
	 * this.et2 will point to a destroyed object, and trying to use it will fail.
	 *
	 * If you need a reference to a certain template you can either store a local
	 * reference or access it through etemplate2.
	 *
	 * @example <caption>Store a local reference</caption>
	 *	// in et2_ready()
	 *	if(name == 'index') this.index_et2 = et2.widgetContainer;
	 *
	 *	// Remember to clean up in destroy()
	 *	delete this.index_et2;
	 *
	 *	// Instead of this.et2, using a local reference
	 *	this.index_et2 ...
	 *
	 *
	 * @example <caption>Access via etemplate2 object</caption>
	 * // Instead of this.et2, using its unique ID
	 * var et2 = etemplate2.getById("myapp-index")
	 * if(et2)
	 * {
	 *		et2.widgetContainer. ...
	 * }
	 *
	 * @var {Et2Template}
	 */
	et2 : Et2Template;

	/**
	 * Internal reference to egw client-side api object for current app and window
	 *
	 * @var {egw}
	 */
	egw : IegwAppLocal;

	sidebox : JQuery;

	viewContainer : JQuery;
	viewTemplate : JQuery;
	et2_view : etemplate2;
	favorite_popup : JQuery | any;

	dom_id : string;

	mailvelopeSyncHandlerObj : any;

	/**
	 * In some cases (CRM) a private, disconnected app instance is created instead of
	 * using the global.  We want to be able to access them for observer() & push(), so
	 * we track all instances.
	 */
	static _instances : EgwApp[] = [];

	/**
	 * If pushData.acl has fields that can help filter based on ACL grants, list them
	 * here and we can check them and ignore push messages if there is no ACL for that entry
	 *
	 * @protected
	 */
	protected push_grant_fields : string[];

	/**
	 * If pushData.acl has fields that can help filter based on current nextmatch filters,
	 * list them here and we can check and ignore push messages if the nextmatch filters do not exclude them
	 *
	 * @protected
	 */
	protected push_filter_fields : string[];

	/**
	 * reference to nextmatch with id="nm"
	 */
	nm : Et2Nextmatch | et2_nextmatch = null;

	/**
	 * Initialization and setup goes here, but the etemplate2 object
	 * is not yet ready.
	 */
	constructor(appname : string, _wnd? : Window)
	{
		this.appname = appname;
		this.egw = egw(this.appname, _wnd || window);
		this.nm = null;
		this.nmFilterChange = this.nmFilterChange.bind(this);

		// Initialize sidebox for non-popups.
		// ID set server side
		if(!this.egw.is_popup())
		{
			var sidebox = jQuery('#favorite_sidebox_' + this.appname);
			if(sidebox.length == 0 && egw_getFramework() != null)
			{
				var egw_fw = egw_getFramework();
				sidebox = jQuery('#favorite_sidebox_' + this.appname, egw_fw.sidemenuDiv);
			}
			// Make sure we're running in the top window when we init sidebox
			//@ts-ignore
			if(window.app[this.appname] === this && egw.top.app[this.appname] !== this && egw.top.app[this.appname])
			{
				//@ts-ignore
				egw.top.app[this.appname]._init_sidebox(sidebox);
			}
			else if(sidebox.length > 0)
			{
				let alreadySideboxed = null;
				for(const app of EgwApp)
				{
					if(app.appname == this.appname && app.sidebox && app.sidebox[0] == sidebox[0])
					{
						alreadySideboxed = app;
					}
				}
				if(!alreadySideboxed)
				{
					this._init_sidebox(sidebox);
				}
			}
		}
		this.mailvelopeSyncHandlerObj = this.mailvelopeSyncHandler();

		// Keep track of this instance
		EgwApp._register_instance(this);
	}

	/**
	 * Clean up any created objects & references
	 * @param {object} _app local app object
	 */
	destroy(_app)
	{
		let egwApp = <EgwFrameworkApp>this.et2?.getInstanceManager()?.DOMContainer.closest("egw-app[name='" + this.appname + "']");
		if(egwApp && typeof this.getNextmatch !== "undefined" && egwApp.getNextmatch == this.getNextmatch)
		{
			egwApp.getNextmatch = null;
		}
		if(egwApp && typeof this.getFilterInfo !== "undefined" && egwApp.getFilterInfo == this.getFilterInfo)
		{
			egwApp.getFilterInfo = null;
		}
		delete this.et2;
		if(this.sidebox)
		{
			this.sidebox.off();
			Sortable.get(document.getElementById('favorite_sidebox_' + this.appname)?.getElementsByTagName('ul')[0])?.destroy();
		}
		delete this.sidebox;
		if (!_app) delete app[this.appname];
		let index = -1;
		if((index = EgwApp._instances.indexOf(this)) >= 0)
		{
			EgwApp._instances.splice(index, 1);
		}

		if (this.nm && this.nm.getDOMNode())
		{
			this.nm.getDOMNode().removeEventListener('et2-filter', this.nmFilterChange);
		}
		this.nm = null;
	}

	/**
	 * This function is called when the etemplate2 object is loaded
	 * and ready.  If you must store a reference to the et2 object,
	 * make sure to clean it up in destroy().  Note that this can be called
	 * several times, with different et2 objects, as templates are loaded.
	 *
	 * @param {etemplate2} et2
	 * @param {string} name template name
	 */
	et2_ready(et2 : etemplate2, name : string)
	{
		if(this.et2 !== null)
		{
			egw.debug('log', "Changed et2 object");
		}
		this.et2 = et2.widgetContainer;
		this._fix_iFrameScrolling();
		if(this.egw && this.egw.is_popup())
		{
			this._set_Window_title();
		}

		// Tell framework app how to work with our nextmatches
		let egwApp
		if((egwApp = <EgwFrameworkApp>et2.DOMContainer.closest("egw-app[name='" + this.appname + "']")))
		{
			if(typeof this.getNextmatch == "function")
			{
				this.getNextmatch = this.getNextmatch.bind(this);
				egwApp.getNextmatch = this.getNextmatch;
			}
			if(typeof this.getFilterInfo == "function")
			{
				this.getFilterInfo = this.getFilterInfo.bind(this);
				egwApp.getFilterInfo = this.getFilterInfo;
			}
		}

		// If nextmatch changed due to submitting, we have to clean up
		if(this.nm && this.et2.getWidgetById('nm') && this.nm != this.et2.getWidgetById('nm'))
		{
			this.nm.getDOMNode()?.removeEventListener('et2-filter', this.nmFilterChange);
			this.nm = null;
		}
		// if we have a NM widget: make it available as this.nm and install event-listener for this.nmFilterChange
		if (!this.nm && (this.nm = this.et2.getWidgetById('nm')))
		{
			this.nm.getDOMNode().addEventListener('et2-filter', this.nmFilterChange);
			// update values in toolbar
			window.setTimeout(() =>
			{
				// target: the "0 rows -> open the filter drawer" rule in nmFilterChange() reads
				// _ev.target, so without it that rule never applies on load - only oldFilters stays
				// deliberately absent, that is what marks this as a sync rather than a user change
				this.nmFilterChange({target: this.nm.getDOMNode(), detail: { activeFilters: this.nm.activeFilters}});
			});
		}

		// Highlights the favorite based on initial list state
		this.highlight_favorite();
	}

	/**
	 * Keep filters in the application toolbar in sync with NM / callback bound on et2-filter event of NM
	 *
	 * @param _ev : Event
	 */
	nmFilterChange(_ev : Event)
	{
		let app_toolbar = this.et2.closest('egw-app')?.querySelector('[slot="main-header"]:not([disabled])');
		if(app_toolbar && app_toolbar.localName != "et2-template")
		{
			app_toolbar = app_toolbar?.querySelector("et2-template");
		}
		const activeFilters = _ev.detail?.activeFilters;
		// a real et2-filter event always carries oldFilters, the load-time sync in et2_ready() does not
		const oldFilters = _ev.detail?.oldFilters;
		const isUserChange = !!oldFilters;
		if (app_toolbar && activeFilters)
		{
			for(const attr in Object.assign({}, activeFilters, oldFilters))
			{
				switch (attr)
				{
					case 'col_filter':
						for(const attr in Object.assign({}, activeFilters.col_filter || {}, oldFilters?.col_filter || {}))
						{
							this.checkNmFilterChanged(app_toolbar, attr, activeFilters.col_filter[attr] ?? '', _ev);
						}
						break;
					case 'filter':
					case 'filter2':
					case 'cat_id':
					case 'search':
						this.checkNmFilterChanged(app_toolbar, attr, activeFilters[attr] ?? '', _ev);
						break;
				}
			}
		}

		// If there are filters set and we get 0 rows, open the filter drawer - unless the user turned that off
		// (the preference is unset until someone opens the preferences page, so unset means on)
		const nm : any = _ev.target ?? null;
		const fwApp : EgwFrameworkApp = nm?.closest('egw-app');
		const filterDrawer = fwApp?.filtersDrawer;
		if(nm && filterDrawer && !filterDrawer.open && activeFilters &&
			this.egw.preference('filters_auto_open', 'common') != '0' && this.nmHasFiltersSet(activeFilters, fwApp))
		{
			const openOnNoRows = (total : number) =>
			{
				// The drawer shows the filters of the list on screen: an app keeping several lists loaded
				// (eg. ProjectManager) must not have a hidden one's empty result open it over the visible one
				if(total !== 0 || filterDrawer.open || fwApp.nextmatch !== nm)
				{
					return;
				}
				filterDrawer.open = true;
				// Auto-closing and discardable, egw.message() offers neither a duration nor (from an app window) the discard
				egw_getFramework()?.message(this.egw.lang('Nothing matches your filters. Change them here to see more entries.'),
					'info', 10, true, 'common:filters_auto_opened');
			};
			// On load the rows are usually fetched before et2_ready() gets to run the sync, so
			// et2-search-result has already been and gone and waiting for the next one never
			// fires - take the count nm already has instead.  Only for a real filter change is
			// nm.total still the count from BEFORE it, so there we do have to wait.
			const total = parseInt(nm.total ?? '');
			if(!isUserChange && !isNaN(total))
			{
				openOnNoRows(total);
			}
			else
			{
				nm.addEventListener('et2-search-result', (e : CustomEvent) => openOnNoRows(Number(e.detail.total)), {once: true});
			}
		}
	}

	/**
	 * Check if the app considers any of the given nextmatch filters set
	 *
	 * Asks the same getFilterInfo() that decides the framework's filter button icon, so values an app
	 * does not count as a filter (eg. filemanager's current directory, calendar's date span) do not
	 * open the filter drawer either.
	 *
	 * @param activeFilters nextmatch filters
	 * @param fwApp framework app the nextmatch is in
	 */
	protected nmHasFiltersSet(activeFilters : Record<string, any>, fwApp : EgwFrameworkApp) : boolean
	{
		// Work on a copy, some apps' getFilterInfo() delete what they do not consider a filter
		const filters = JSON.parse(JSON.stringify(activeFilters));
		const info = typeof fwApp?.getFilterInfo == "function" ? fwApp.getFilterInfo(filters, fwApp) : null;
		return info?.icon == "filter-circle-fill";
	}

	/**
	 * Check if any NM filter or search in app-toolbar needs to be updated to reflect NM internal state
	 *
	 * @param app_toolbar
	 * @param id
	 * @param value
	 * @param _ev the et2-filter event behind this sync, if any.  Overrides that run user-facing
	 *  side effects (opening the filter drawer, focusing a date field) must check
	 *  _ev?.detail?.oldFilters first: a real et2-filter always carries it, while the one-off sync
	 *  et2_ready() fires to seed the toolbar on load does not - without that check those side
	 *  effects replay on every single page load.
	 */
	checkNmFilterChanged(app_toolbar, id : string, value : string, _ev? : Event)
	{
		let widget = app_toolbar.getWidgetById(id);
		if(widget && widget.value != value)
		{
			widget.value = value;
		}
	}

	/**
	 * Propagate filters in app_toolbar to NM and filter thingy
	 *
	 * Use as onchange on these filters (named like the ones in NM!)
	 *
	 * @param _ev
	 * @param _widget
	 */
	changeNmFilter(_ev : Event, _widget : Et2Select|Et2Widget)
	{
		if(!_widget.id)
		{
			return;
		}
		// in case we have multiple NM, we need to find the one, which belongs to the toolbar-template of _widget
		let header = _widget.closest('et2-template');
		if (header.id === 'api.search-button') header = header.parentNode.closest('et2-template');
		const template_id = header.id.replace(/\.header$/, '').replace(/\./g, '-');
		const nm = _widget.closest('egw-app')?.nextmatch || this.nm;
		if (!nm) return;

		const filters = {};
		switch(_widget.id)
		{
			case 'filter':
			case 'filter2':
			case 'cat_id':
			case 'search':
				filters[_widget.id] = _widget.value;
				break;
			default:
				filters.col_filter = {};
				filters.col_filter[_widget.id] = _widget.value;
		}
		nm.applyFilters(filters);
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

	}

	/**
	 * Handle a push notification about entry changes from the websocket
	 *
	 * Gets called for data of all apps, but should only handle data of apps it displays,
	 * which is by default only its own, but can be for multiple apps eg. for calendar.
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
		// don't care about other apps data, reimplement if your app does care eg. calendar
		if(pushData.app !== this.appname)
		{
			return;
		}

		// handle delete, for simple case of uid === "$app::$id"
		if(pushData.type === 'delete' && egw.dataHasUID(this.uid(pushData)))
		{
			egw.refresh('', pushData.app, pushData.id, 'delete');
			return;
		}

		// If we know about it and it's an update, just update.
		// This must be before all ACL checks, as responsible might have changed and entry need to be removed
		// (server responds then with null / no entry causing the entry to disappear)
		if(pushData.type !== "add" && this.egw.dataHasUID(this.uid(pushData)) && this.et2)
		{
			return this.et2.getInstanceManager().refresh("", pushData.app, pushData.id, pushData.type);
		}

		// Check grants to see if we know we aren't supposed to show it
		if(typeof this.push_grant_fields !== "undefined" && this.push_grant_fields.length > 0
			&& !this._push_grant_check(pushData, this.push_grant_fields)
		)
		{
			return;
		}

		// Nextmatch does the hard part of updating.  Try to find one.
		let nm = <et2_nextmatch>this.et2?.getDOMWidgetById('nm');
		if(!nm)
		{
			return;
		}

		// Filter what's allowed down to those we can see / care about based on nm filters
		if(typeof this.push_filter_fields !== "undefined" && this.push_filter_fields.length > 0 &&
			!this._push_field_filter(pushData, nm, this.push_filter_fields)
		)
		{
			return;
		}

		// Pass actual refresh on to just nextmatch
		nm.refresh(pushData.id, pushData.type);
	}

	/**
	 * Check grants to see if we can quickly tell if this entry is not for us
	 *
	 * Override this method if the app has non-standard access control.
	 *
	 * @param pushData
	 * @param grant_fields List of fields in pushData.acl with account IDs that might grant access eg: info_responsible
	 * @param appname Optional, to check against the grants for a different application.  Defaults to this.appname.
	 *
	 * @return boolean Entry has ACL access
	 */
	_push_grant_check(pushData : PushData, grant_fields : string[], appname? : string) : boolean
	{
		const grants = egw.grants(appname || this.appname);

		// No grants known, or nothing to check them against: we can not tell, so assume access
		if(!grants || !pushData.acl)
		{
			return true;
		}

		// check user has a grant from owner or something
		for(const field of grant_fields)
		{
			const value = pushData.acl[field];
			// A field can name a single account (eg. info_owner) or several (eg. info_responsible)
			for(const account of Array.isArray(value) ? value : [value])
			{
				// grants is indexed by the account IDs we got a grant from, so a missing entry means no access
				if(["number", "string"].indexOf(typeof account) >= 0 && typeof grants[account] !== "undefined")
				{
					// ACL access
					return true;
				}
			}
		}
		return false;
	}

	/**
	 * Check pushData.acl values against a list of fields to see if we care about this entry based on current nextmatch
	 * filter values.  This is not a definitive yes or no (the server will tell us when we ask), we just want to cheaply
	 * avoid a server call if we know it won't be in the list.
	 *
	 * @param pushData
	 * @param filter_fields List of filter field names eg: [owner, cat_id]
	 * @return boolean True if the nextmatch filters might include the entry, false if not
	 */
	_push_field_filter(pushData : PushData, nm : et2_nextmatch, filter_fields : string[]) : boolean
	{
		let filters = {};
		for(let i = 0; i < filter_fields.length; i++)
		{
			filters[filter_fields[i]] = {
				col: filter_fields[i],
				filter_values: []
			};
		}

		// Get current filter values
		let value = nm.getValue();
		if(!value || !value.col_filter) return false;

		for(let field_filter of Object.values(filters))
		{
			let val = value.col_filter[field_filter.col];
			if(val && (
				typeof val == "string" && val.trim().length > 0
			))
			{
				field_filter.filter_values.push(val);
			}
			else if(val && typeof val == "object" && !jQuery.isEmptyObject(val))
			{
				field_filter.filter_values = field_filter.filter_values.concat(Object.values(val))
			}
		}

		// check filters against pushData.acl data
		for(let field_filter of Object.values(filters))
		{
			// no filter set
			if (field_filter.filter_values.length == 0) continue;

			// acl value is a scalar (not array) --> check contained in filter
			if(pushData.acl && typeof pushData.acl[field_filter.col] !== 'object')
			{
				if(field_filter.filter_values.indexOf(pushData.acl[field_filter.col]) < 0)
				{
					return false;
				}
				continue;
			}
			// acl value is an array (eg. tr_assigned) --> check intersection with filter
			if(!field_filter.filter_values.filter(account => pushData.acl[field_filter.col].indexOf(account) >= 0).length)
			{
				return false;
			}
		}
		return true;
	}

	/**
	 * Get (possible) app-specific uid
	 *
	 * @param {object} pushData see push method for individual attributes
	 */
	uid(pushData)
	{
		return pushData.app + '::' + pushData.id;
	}

	/**
	 * Open an entry.
	 *
	 * Designed to be used with the action system as a callback
	 * eg: onExecute => app.<appname>.open
	 *
	 * @param _action
	 * @param _senders
	 */
	open(_action, _senders)
	{
		var id_app = _senders[0].id.split('::');
		egw.open(id_app[1], this.appname);
	}

	_do_action(action_id : string, selected : [])
	{
	}

	/**
	 * A generic method to action to server asynchronously
	 *
	 * Designed to be used with the action system as a callback.
	 * In the PHP side, set the action
	 * 'onExecute' => 'javaScript:app.<appname>.action', and
	 * implement _do_action(action_id, selected)
	 *
	 * @param {egwAction} _action
	 * @param {egwActionObject[]} _elems
	 */
	action(_action, _elems)
	{
		// let user confirm select-all
		var select_all = _action.getManager().getActionById("select_all");
		var confirm_msg = (_elems.length > 1 || select_all && select_all.checked) &&
						  typeof _action.data.confirm_multiple != 'undefined' ?
						  _action.data.confirm_multiple : _action.data.confirm;

		if(typeof confirm_msg != 'undefined')
		{
			var that = this;
			var action_id = _action.id;
			Et2Dialog.show_dialog(function(button_id, value)
			{
				if(button_id != Et2Dialog.NO_BUTTON)
				{
					that._do_action(action_id, _elems);
				}
			}, confirm_msg, 'Confirmation required', null, Et2Dialog.BUTTONS_YES_NO, Et2Dialog.QUESTION_MESSAGE);
		}
		else if(typeof this._do_action == 'function')
		{
			this._do_action(_action.id, _elems);
		}
		else
		{
			// If this is a nextmatch action, do an ajax submit setting the action
			var nm = null;
			var action = _action;
			while(nm == null && action.parent != null)
			{
				if(action.data.nextmatch) nm = action.data.nextmatch;
				action = action.parent;
			}
			if(nm != null)
			{
				var value = {};
				value[nm.options.settings.action_var] = _action.id;
				nm.set_value(value);
				nm.getInstanceManager().submit();
			}
		}
	}

	/**
	 * Fix old favorite or state, can be overridden by apps
	 *
	 * Should always be used, before comparing or setting a stored favorite
	 *
	 * @param {{name: string, state: object}|string} state Object (or JSON string) for a state.
	 *	Only state is required, and its contents are application specific.
	 * @return {{name: string, state: object}} state Object (or JSON string) for a state.
	 */
	fixState(state): { name: string, state: object, group: number|false }
	{
		if(typeof state == "string" && (state.indexOf('{') != -1 || state === 'null'))
		{
			state = JSON.parse(state);
		}
		// Handle old style by making it like current style
		if(state.filter && !state.state)
		{
			state.state = state.filter;
		}
		return state;
	}

	/**
	 * Show a link to the application's list in the list that is already loaded
	 *
	 * The framework asks this before it loads a link into the application's tab.  When the tab
	 * already shows the page the link points to and every parameter of the link is a filter of its
	 * nextmatch, the filters are set on that nextmatch and the page is kept.  Everything else is left
	 * to the framework, which loads the link: another page, a link without a filter (it is a request
	 * to reload) and a link with a parameter linkParamFilters() does not know.
	 *
	 * @param {string} url
	 * @return {boolean|string} true if the link was shown in the loaded list, false for the framework to
	 *	load it.  Applications with their own handler may return something else that is true or false.
	 */
	linkHandler(url : string) : boolean | string
	{
		const query = new URLSearchParams((url || "").split("?")[1] ?? "");
		const nm = this._linkNextmatch(query.get("menuaction"));
		const filters = nm ? this._linkFilters(query, nm) : null;
		if(!filters)
		{
			return false;
		}
		nm.applyFilters(filters);
		if(query.get("msg"))
		{
			this.egw.message(query.get("msg"));
		}
		return true;
	}

	/**
	 * Filters of the nextmatch a parameter of a link to the application's list stands for
	 *
	 * Known without an application's help are the search and every filter the nextmatch already
	 * has a value for, empty or not: a parameter named like one of its filters, or col_filter[name]
	 * for one of its column filters.  A parameter with an empty value sets nothing.
	 *
	 * Applications extend this for the other parameters their index page reads from the link, and
	 * must give them the meaning the server gives them.  They return undefined for a parameter
	 * named like a filter, if the server reads its value differently.
	 *
	 * @param {string} param name of the parameter
	 * @param {string} value its value
	 * @param {URLSearchParams} query all parameters of the link
	 * @param {Et2Nextmatch} nm the loaded nextmatch the filters are for
	 * @return {object|null|undefined} filters to set, null for a parameter that is known and sets
	 *	no filter, undefined for an unknown parameter: the link is then loaded from the server
	 */
	protected linkParamFilters(param : string, value : string, query : URLSearchParams, nm? : Et2Nextmatch) : Record<string, any> | null | undefined
	{
		const active : Record<string, any> = nm?.activeFilters ?? {};
		// a number stays a number, widgets compare their value with the filter's
		const typed = (current : any) => typeof current === "number" && value.trim() !== "" && !isNaN(Number(value)) ? Number(value) : value;
		const column = param.match(/^col_filter\[([^\]]+)]$/)?.[1];
		if(column)
		{
			const col_filter = active.col_filter ?? {};
			return !(column in col_filter) ? undefined : (value !== "" ? {col_filter: {[column]: typed(col_filter[column])}} : null);
		}
		if(param === "search" || !["col_filter", "sort"].includes(param) && param in active &&
			(active[param] === null || typeof active[param] !== "object"))
		{
			return value !== "" ? {[param]: typed(active[param])} : null;
		}
		return undefined;
	}

	/**
	 * Filters all parameters of a link stand for
	 *
	 * @param {URLSearchParams} query parameters of the link
	 * @param {Et2Nextmatch} nm the loaded nextmatch the filters are for
	 * @return {object|null} filters to set, null if the link sets no filter or has an unknown parameter
	 */
	protected _linkFilters(query : URLSearchParams, nm? : Et2Nextmatch) : Record<string, any> | null
	{
		const filters : Record<string, any> = {};
		for(const [param, value] of query)
		{
			if(["menuaction", "ajax", "msg"].includes(param))
			{
				continue;
			}
			const paramFilters = this.linkParamFilters(param, value, query, nm);
			if(typeof paramFilters === "undefined")
			{
				return null;
			}
			const {col_filter, ...others} = paramFilters ?? {};
			Object.assign(filters, others);
			if(col_filter)
			{
				filters.col_filter = {...(filters.col_filter ?? {}), ...col_filter};
			}
		}
		return Object.keys(filters).length ? filters : null;
	}

	/**
	 * Nextmatch of the application's tab, if the tab shows the application's own page and the given
	 * menuaction is that page
	 *
	 * A tab that has loaded any other link, even one to the same page with other parameters, does not
	 * count: the server may have put the page into a state the next link has to reset.
	 *
	 * @param {string} menuaction
	 * @return {Et2Nextmatch|null} null if the tab shows another link, is loading or has no nextmatch
	 */
	protected _linkNextmatch(menuaction : string) : Et2Nextmatch | null
	{
		const fwApp = <EgwFrameworkApp>(<any>egw_getFramework())?.querySelector?.(`egw-app[id="${this.appname}"]`);
		if(!menuaction || !fwApp || fwApp.loading || !fwApp.isUsingAppUrl ||
			new URLSearchParams((fwApp.url || "").split("?")[1] ?? "").get("menuaction") !== menuaction)
		{
			return null;
		}
		const nm = <any>fwApp.getNextmatch?.();
		return nm && nm.isConnected && typeof nm.applyFilters === "function" ? nm : null;
	}

	/**
	 * Set the application's state to the given state.
	 *
	 * While not pretending to implement the history API, it is patterned similarly
	 * @link http://www.whatwg.org/specs/web-apps/current-work/multipage/history.html
	 *
	 * The default implementation works with the favorites to apply filters to a nextmatch.
	 *
	 *
	 * @param {{name: string, state: object}|string} state Object (or JSON string) for a state.
	 *	Only state is required, and its contents are application specific.
	 * @param {string} template template name to check, instead of trying all templates of current app
	 * @return {boolean} false - Returns false to stop event propagation
	 */
	setState(state, template? : string) : string | false | void
	{
		state = this.fixState(state);

		if(typeof state != "object")
		{
			egw.debug('error', 'Unable to set state to %o, needs to be an object', state);
			return;
		}
		if(state == null)
		{
			state = {};
		}

		// Check for egw.open() parameters
		if(state.state && state.state.id && state.state.app)
		{
			return egw.open(state.state, undefined, undefined, {}, '_self');
		}

		// Try and find a nextmatch widget, and set its filters
		var nextmatched = false;
		var et2 = template ? etemplate2.getByTemplate(template) : etemplate2.getByApplication(this.appname);
		const nmSetState = (nm) =>
		{
			// Firefox has trouble with spaces in search
			if(state.state && state.state.search)
			{
				state.state.search = unescape(state.state.search);
			}

			// Apply
			if(state.state && state.state.sort && state.state.sort.id)
			{
				nm.sortBy(state.state.sort.id, state.state.sort.asc, false);
			}
			else
			{
				// Not using resetSort() to avoid the extra applyFilters() call
				nm.sortBy(undefined, undefined, false);
			}
			nm.applyFilters(this._favoriteFilters(nm, state.state || state.filter || {}));
			let columnsApplied : Promise<any> = Promise.resolve();
			if(state.state && state.state.selectcols)
			{
				// Make sure it's a real array, not an object, then set cols
				columnsApplied = this._applyFavoriteColumns(nm, jQuery.extend([], state.state.selectcols));
			}
			this._showFilteredCustomfields(nm, state.state?.col_filter, columnsApplied);
			nextmatched = true;
		}
		for(var i = 0; i < et2.length; i++)
		{
			et2[i].widgetContainer.querySelectorAll("et2-nextmatch")
				.forEach(nmSetState);
			et2[i].widgetContainer.iterateOver(function(_widget)
			{
				nmSetState(_widget);
			}, this, et2_nextmatch);
			if(nextmatched) return false;
		}

		// 'blank' is the special name for no filters, send that instead of the nice translated name
		var safe_name = jQuery.isEmptyObject(state) || jQuery.isEmptyObject(state.state || state.filter) ? 'blank' : state.name.replace(/[^A-Za-z0-9-_]/g, '_');
		var url = '/' + this.appname + '/index.php';

		// Try a redirect to list, if app defines a "list" value in registry
		if(egw.link_get_registry(this.appname, 'list'))
		{
			url = egw.link('/index.php', jQuery.extend({'favorite': safe_name}, egw.link_get_registry(this.appname, 'list')));
		}
		// if no list try index value from application
		else if(egw.app(this.appname)?.index)
		{
			url = egw.link('/index.php', 'menuaction=' + egw.app(this.appname).index + '&favorite=' + safe_name);
		}
		egw.open_link(url, undefined, undefined, this.appname);
		return false;
	}

	/**
	 * Filters to apply for a favorite
	 *
	 * Applying filters only changes the column filters it lists.  A favorite has to leave the list with exactly
	 * its column filters: the ones set before are cleared, not kept, whether the favorite lists them empty, as an
	 * empty list, or not at all (a column filter left at "all" is not saved).  A favorite with no filters at all
	 * is passed on as is, applyFilters() resets everything for it.
	 *
	 * The search, filters, category and letter search are cleared the same way when the favorite doesn't have them.
	 * Other keys are the app's own, and are left as they are.
	 *
	 * @param nm nextmatch the filters are for
	 * @param filters filters of the favorite
	 * @return filters to pass to nm.applyFilters()
	 */
	protected _favoriteFilters(nm : { activeFilters? : Record<string, any> }, filters : Record<string, any>) : Record<string, any>
	{
		if(!filters || Object.keys(filters).length === 0)
		{
			return filters;
		}
		const cleared = {};
		["search", "filter", "filter2", "cat_id", "searchletter"].forEach(key =>
		{
			if(!(key in filters) && nm.activeFilters && key in nm.activeFilters)
			{
				cleared[key] = key === "searchletter" ? false : "";
			}
		});
		filters = {...cleared, ...filters};
		const col_filter = {};
		Object.keys(nm.activeFilters?.col_filter ?? {}).forEach(column => col_filter[column] = "");
		// An empty list is how PHP stores no column filters
		Object.assign(col_filter, Array.isArray(filters.col_filter) || !filters.col_filter ? {} : filters.col_filter);
		return {...filters, col_filter};
	}

	/**
	 * Show the custom fields a favorite filters by
	 *
	 * Their visibility is set after the favorite's columns are, so it also holds when the favorite lists
	 * custom fields to show.  The visibility of the other custom fields is not changed.
	 *
	 * @param nm nextmatch the favorite is applied to
	 * @param colFilter column filters of the favorite
	 * @param columnsApplied resolves once the favorite's columns are set
	 */
	protected _showFilteredCustomfields(nm : { showCustomfields? : Function }, colFilter : any, columnsApplied : Promise<any>) : Promise<void>
	{
		const names = Object.keys(Array.isArray(colFilter) || !colFilter ? {} : colFilter)
			.filter(key => key.startsWith("#") && key.length > 1 && colFilter[key] &&
				!(Array.isArray(colFilter[key]) && colFilter[key].length === 0))
			.map(key => key.substring(1));
		if(!names.length)
		{
			return Promise.resolve();
		}
		return Promise.resolve(columnsApplied).then(() => (<any>nm).updateComplete)
			.then(() => (<any>nm)._datagrid?.updateComplete)
			.then(() => nm.showCustomfields?.(names));
	}

	/**
	 * Show the columns of a favorite
	 *
	 * Changing the filters can change which saved column preference the nextmatch uses (eg. InfoLog's
	 * details), and that preference is loaded when the nextmatch and its datagrid update, over any
	 * columns set before.  So the columns are set once they have updated.
	 *
	 * @param nm nextmatch to set the columns of
	 * @param columns keys of the columns to show
	 */
	protected _applyFavoriteColumns(nm : { updateComplete? : Promise<any>, _datagrid? : { updateComplete? : Promise<any> }, setColumns : Function }, columns : string[]) : Promise<void>
	{
		return Promise.resolve(nm.updateComplete)
			.then(() => nm._datagrid?.updateComplete)
			.then(() => nm.setColumns(columns));
	}

	/**
	 * Retrieve the current state of the application for future restoration
	 *
	 * The state can be anything, as long as it's an object.  The contents are
	 * application specific.  The default implementation finds a nextmatch and
	 * returns its value.
	 * The return value of this function cannot be passed directly to setState(),
	 * since setState is expecting an additional wrapper, eg:
	 * {name: 'something', state: getState()}
	 *
	 * @return {object} Application specific map representing the current state
	 */
	getState() : { [propName : string] : any }
	{
		var state = {};

		// Try and find a nextmatch widget, and set its filters
		var et2 = etemplate2.getByApplication(this.appname);
		for(var i = 0; i < et2.length; i++)
		{
			Object.assign(state, (<Et2Nextmatch>et2[i].widgetContainer.querySelector("et2-nextmatch"))?.value ?? {});
			et2[i].widgetContainer.iterateOver(function(_widget)
			{
				state = _widget.getValue();
			}, this, et2_nextmatch);
		}

		// Copy col_filter - it's still the same object as the nextmatch's live _filters.col_filter
		// (shallow copy above), so a caller deleting a key from it (eg. filemanager.getState())
		// would otherwise clear that filter from the widget too.
		if(state.col_filter && typeof state.col_filter === "object")
		{
			state.col_filter = {...state.col_filter};
		}

		return state;
	}

	/**
	 * Function to load selected row from nm into a template view
	 *
	 * @param {object} _action
	 * @param {object} _senders
	 * @param {boolean} _noEdit defines whether to set edit button or not default is false
	 * @param {function} et2_callback function to run after et2 is loaded @deprecated wait for the returned Promise
	 *
	 * @return {Promise<Et2Dialog>} Resolves with the view dialog when the view is loaded
	 */
	viewEntry(_action : EgwAction, _senders : EgwActionObject[], _noEdit? : boolean, et2_callback?)
	{
		//full id in nm
		var id = _senders[0].id;
		// flag for edit button
		var noEdit = _noEdit || false;
		// nm row id
		var rowID = '';
		// content to feed to etemplate2
		var content : any = {};

		var self = this;

		if(id)
		{
			var parts = id.split('::');
			rowID = parts[1];
			content = egw.dataGetUIDdata(id);
			if (content.data) content = content.data;
		}

		// create a new app object with just constructors for our new etemplate2 object
		var app = {classes: window.app.classes};

		/* destroy generated etemplate for view mode in DOM*/
		var destroy = function()
		{
			self.viewContainer.remove();
			delete self.viewTemplate;
			delete self.viewContainer;
			delete self.et2_view;
			app = null;
		};

		const mobileViewTemplate = (_action.data.mobileViewTemplate || 'edit').split('?');
		const templateName = mobileViewTemplate[0];
		const templateTimestamp = mobileViewTemplate[1];
		const templateURL = egw.webserverUrl + '/' + this.appname + '/templates/mobile/' + templateName + '.xet' + '?' + templateTimestamp;

		const data = {
			'content': content,
			'readonlys': {'__ALL__': true, 'link_to': false},
			'currentapp': this.appname,
			'langRequire': this.et2.getArrayMgr('langRequire').data,
			'sel_options': this.et2.getArrayMgr('sel_options').data,
			'modifications': this.et2.getArrayMgr('modifications').data,
			'validation_errors': this.et2.getArrayMgr('validation_errors').data
		};

		// view container
		const viewContainer = <Et2Dialog>loadWebComponent('et2-dialog', {
			class: "et2_mobile_view egw-popup",
			id: "popupMainDiv",
			destroyonclose: true,
			template: templateURL,
			value: data
		}, this.et2);

		// We probably already have the title for the entry, but we'll get it from the server if not
		this.egw.link_title(this.appname, rowID, true).then(title =>
		{
			viewContainer.prepend(Object.assign(document.createElement('span'), {
				innerText: title || "",
				slot: "label"
			}));
		});
		viewContainer.append(loadWebComponent('et2-number', {
			slot: "label", readonly: true, class: "entry_id", precision: "0", align: "right", value: rowID
		}, this.et2));
		viewContainer.style.setProperty('--application-color', 'var(--' + this.appname.split('-')[0] + '-color,var(--primary-color))');
		(framework?.activeApp ? framework.activeApp : document.body).append(viewContainer);
		this.viewContainer = jQuery(viewContainer);
		framework?.pushState('view');

		// close
		viewContainer.getComplete().then(([button, value]) =>
		{
			destroy.call(app[self.appname]);
			//disable selected actions after close
			egw_globalObjectManager.setAllSelected(false);
		});
		if(!noEdit)
		{
			// edit button
			const edit = <Et2ButtonIcon>loadWebComponent('et2-button-icon', {
				image: "edit",
				class: "mobile-view-editBtn",
				noSubmit: true,
				slot: "header-actions"
			}, this.et2);
			edit.addEventListener("click", async() =>
			{
				// Some feedback that it's working
				edit.classList.add("loading");
				edit.disabled = true;

				await this.egw.open(rowID, self.appname);
				
				// View dialog will still grab event focus, so we need to stop it
				viewContainer.close();
			});
			viewContainer.append(edit);
		}
		viewContainer.updateComplete.then(() =>
		{
			this.et2_view = viewContainer.eTemplate;
			if(typeof et2_callback !== "undefined")
			{
				egw.debug('warning', 'et2_callback is deprecated, wait for viewEntry() response instead');

				et2_callback.call(app[self.appname], viewContainer.eTemplate);
			}
		});
		return viewContainer.updateComplete.then(() => viewContainer);
	}

	/**
	 * Bootstrap a template entirely client-side - no server round-trip at all, for a popup opened
	 * via egw.clientSidePopup() (api/js/jsapi/egw_open.ts), which has no server-rendered content
	 * behind it to begin with (unlike viewEntry()'s et2-dialog above, which is still hosted inside
	 * an already-loaded page).
	 *
	 * Replicates api/src/Etemplate.php's own exec()/api/templates/default/head.tpl popup-mode DOM
	 * shape - `<div id="popupMainDiv" class="popupMainDiv">` wrapping a `<form class="et2_container">`
	 * plus its matching hidden autocomplete-helper iframe - since CSS throughout (kdots/css/src/
	 * popups.css, several apps' own app.css) targets that specific id/class/structure, both for
	 * generic popup chrome (dialog header/footer spacing) and per-app layout (eg. mail's own
	 * "#popupMainDiv { height: 100% }"), and browsers need a real enclosing `<form target="...">`
	 * for autocomplete widgets to work at all (found live 2026-09-06 building mail's own
	 * client-side compose popup this way, ralf: "it adds some styling currently missing").
	 *
	 * @param name template id, "$app.$template" form (eg. "mail.compose") - also used, with dots
	 *  replaced by dashes, as the container's own DOM id and etemplate2's uniqueId. Passing the RAW
	 *  dotted name as etemplate2's uniqueId instead breaks any widget whose id-derived DOM id gets
	 *  used elsewhere as a dotted "global.path" - found live 2026-09-06: Et2HtmlArea's TinyMCE
	 *  config/setup bridge (`window.egwEt2HtmlAreaConfigBridge['mail.compose_xxx']`) is resolved by
	 *  the tinymce webcomponent naively splitting its "config"/"setup" attribute values on "." - a
	 *  dotted id looked for a NESTED property instead of the one flat key that's actually there,
	 *  resolved to undefined, and TinyMCE's own init callback into Et2HtmlArea silently never fired
	 *  (`widget.tinymce`, and anything awaiting it, hung forever). A real server-rendered
	 *  container's own id already gets this same dot->dash treatment (etemplate2's constructor
	 *  itself does it for its container-id-derived fallback; api/js/etemplate/Et2Dialog/Et2Dialog.ts's
	 *  `DOMContainer.setAttribute('id', templateID)` does it explicitly), so this only matters when
	 *  passing an explicit uniqueId, which is exactly what a from-scratch popup has to do.
	 * @param data {content, sel_options, readonlys, modifications, currentapp, ...} - same shape
	 *  etemplate2.load()'s own _createArrayManagers() expects
	 * @param url real, server-computed template url (Api\Etemplate::clientSideBootstrap()'s own
	 *  "url", already /api/etemplate.php-routed and correctly cache-busted with the template's own
	 *  mtime) - a real server-rendered page always has one of these (Etemplate::exec()'s own
	 *  $load_array['url']); pass it through here too instead of leaving Et2Template.getUrl() to
	 *  fall back to a once-a-day guess AND a direct, un-preprocessed .xet fetch (found live
	 *  2026-09-07, ralf: "does compose.xet now have the correct cache-buster/timestamp?").
	 * @return the loaded etemplate2 instance - its own et2_ready() has already run by the time this
	 *  resolves (the caller's app object must already exist on `window.app` by then if it needs to
	 *  handle that callback, same as any classic postback)
	 */
	async bootstrapClientSideTemplate(name : string, data : any, url? : string) : Promise<etemplate2>
	{
		const domId = name.replace(/\./g, '-');

		// A real server-rendered page (eg. mail/compose.php) may already have this - reused rather
		// than duplicated (two elements sharing an id is invalid HTML, and getElementById() would
		// only ever find the first one anyway) - only a from-scratch about:blank-derived popup
		// (egw_open.ts's clientSidePopup()) needs one built here.
		let popupMainDiv = document.getElementById('popupMainDiv');
		if (!popupMainDiv)
		{
			popupMainDiv = document.createElement('div');
			popupMainDiv.id = 'popupMainDiv';
			popupMainDiv.className = 'popupMainDiv';
			document.body.appendChild(popupMainDiv);
		}

		const container = document.createElement('form');
		container.target = 'egw_iframe_autocomplete_helper';
		container.action = 'about:blank';
		container.id = domId;
		container.className = 'et2_container';
		popupMainDiv.appendChild(container);

		const autocompleteHelper = document.createElement('iframe');
		autocompleteHelper.name = 'egw_iframe_autocomplete_helper';
		autocompleteHelper.style.cssText = 'width:0;height:0;position:absolute;visibility:hidden;';
		popupMainDiv.appendChild(autocompleteHelper);

		const et2 = new etemplate2(container, '', domId);
		await et2.load(name, url || '', data);
		return et2;
	}

	/**
	 * Opens _menuaction in an Et2Dialog
	 *
	 * Equivalent to egw.openDialog, though this one works in popups too.
	 *
	 * @param _menuaction
	 * @return Promise<Et2Dialog>
	 */
	openDialog(_menuaction : string) : Promise<Et2Dialog>
	{
		let resolver;
		let rejector;
		const dialog_promise = new Promise((resolve, reject) =>
		{
			resolver = value => resolve(value);
			rejector = reason => reject(reason);
		});
		let request = this.egw.json(_menuaction.match(/^([^.:]+)/)[0] + '.jdots_framework.ajax_exec.template.' + _menuaction,
			['index.php?menuaction=' + _menuaction, true], _response =>
			{
				if(Array.isArray(_response) && typeof _response[0] === 'string')
				{
					let dialog = jQuery(_response[0]).appendTo(document.body);
					if(dialog.length > 0 && dialog.get(0))
					{
						resolver(dialog.get(0));
					}
					else
					{
						console.log("Unable to add dialog with dialogExec('" + _menuaction + "')", _response);
						rejector(new Error("Unable to add dialog"));
					}
				}
				else
				{
					console.log("Invalid response to dialogExec('" + _menuaction + "')", _response);
					rejector(new Error("Invalid response to dialogExec('" + _menuaction + "')"));
				}
			}).sendRequest();
		return dialog_promise;
	}

	/**
	 * Merge selected entries into template document
	 *
	 * @param {egwAction} _action
	 * @param {egwActionObject[]} _selected
	 */
	async mergeAction(_action : egwAction, _selected : egwActionObject[])
	{
		// Find what we need
		let nm = null;
		let action = _action;
		let as_pdf = null;

		// Find Select all
		while(nm == null && action.parent != null)
		{
			if(action.data != null && action.data.nextmatch)
			{
				nm = action.data.nextmatch;
			}
			action = action.parent;
		}
		let all = nm?.getSelection().all || false;

		// Get list of entry IDs
		let ids = [];
		for(let i = 0; !all && i < _selected.length; i++)
		{
			let split = _selected[i].id.split("::");
			ids.push(split[1]);
		}
		let document = await this._getMergeDocument(nm?.getInstanceManager(), _action, _selected);
		if(!document.documents || document.documents.length == 0)
		{
			return;
		}

		// Sending emails to 2+ entries has no other confirmation anywhere in this flow - ask before
		// actually sending, since it's not easily undone.
		if((all || ids.length > 1) && document.documents.some(f => f.mime == "message/rfc822"))
		{
			const count = all ? this.egw.lang('all') : ids.length;
			const [button_id] = await Et2Dialog.show_dialog(null,
				this.egw.lang('You are about to send %1 emails. Continue?', count),
				this.egw.lang('Send %1 emails?', count), null,
				Et2Dialog.BUTTONS_YES_NO, Et2Dialog.QUESTION_MESSAGE
			).getComplete();
			if(button_id == Et2Dialog.NO_BUTTON)
			{
				return;
			}
		}

		let vars = {
			..._action.data.merge_data,
			options: document.options,
			select_all: all,
			id: ids
		};
		if(document.options.link)
		{
			vars.options.app = this.appname;
		}
		// Just one file, an email - merge & edit or merge & send
		if(document.documents.length == 1 && document.documents[0].mime == "message/rfc822")
		{
			vars.document = document.documents[0].path;
			// Remove not applicable options
			['pdf', 'download'].forEach(k => delete vars.options[k]);
			return this._mergeEmail(nm, _action.clone(), vars);
		}
		else
		{
			vars.document = document.documents.map(f => f.path);
		}
		if(document.documents.length == 1 && !document.options.individual && !document.options.download)
		{
			// Only 1 document, we can open it
			vars.id = JSON.stringify(ids);
			this.egw.open_link(this.egw.link('/index.php', vars), '_blank');
		}
		else
		{
			// Multiple files, or merging individually - will result in multiple documents that we can't just open
			vars.menuaction = vars.menuaction.replace("merge_entries", "ajax_merge_multiple");
			vars.menuaction += "&merge=" + vars.merge;
			let mergedFiles = [];

			// Check for an email template - all other files will be merged & attached
			let email = document.documents.find(f => f.mime == "message/rfc822");

			// Can we do this in one, or do we have to split it up for feedback?
			if(!vars.options.individual && (!email || email && !all && ids.length == 1))
			{
				vars.options.open_email = !vars.options.download && typeof email != "undefined";

				// Handle it all on the server in one request. With "select all" there are no ids,
				// the server gets them from the list itself.
				this.egw.loading_prompt(vars.menuaction, true);
				mergedFiles = await this.egw.request(vars.menuaction, [vars.id, vars.document, {...vars.options, select_all: all}]);
				this.egw.loading_prompt(vars.menuaction, false);

				// One entry, email template selected, nothing to download: the email is not sent,
				// ajax_merge_multiple()'s response opens it in the compose window instead
				if(!email || !vars.options.open_email)
				{
					this.egw.message(mergedFiles, "success");
				}
			}
			else
			{
				// Merging documents, merge email, attach to email, send.
				// Handled like this here so we can give feedback, server could do it all in one request
				let idGroup = await new Promise<string[]>((resolve) =>
				{
					if(all)
					{
						if(nm instanceof Et2Nextmatch)
						{
							nm.fetchAllIds()
								.then(idsArr => resolve(vars.options.individual ? idsArr : [idsArr]))
								.catch(() => {});
						}
						else
						{
							fetchAll(ids, nm, idsArr => resolve(vars.options.individual ? idsArr : [idsArr]));
						}
					}
					else
					{
						resolve(vars.options.individual ? ids : [ids])
					}
				});
				Et2Dialog.long_task(null /*done*/, this.egw.lang("Merging"),
					email ? this.egw.lang("Merging into %1 and sending", email.path) : this.egw.lang("Merging into %1", vars.document.join(", ")),
					vars.menuaction,
					idGroup.map((ids) => {return [Array.isArray(ids) ? ids : [ids], vars.document, vars.options];}), this.egw
				);
			}
		}
	}

	/**
	 * Ask the user for a target document to merge into
	 *
	 * @returns {Promise<{document : string, pdf : boolean, mime : string}>}
	 * @protected
	 */

	protected _getMergeDocument(et2?, action? : EgwAction, selected? : EgwActionObject[]) : Promise<{
		documents : { path : string; mime : string }[];
		options : { [p : string] : string | boolean }
	}>
	{
		// Check path from action and user's preferred path
		let path = action?.data?.merge_data?.directory ?? "";
		let dirPref = <string>this.egw.preference('document_dir', this.appname) ?? "";
		let dirs = dirPref.split('/[,\s]+\//');
		dirs.forEach((d, index) =>
		{
			if(index)
			{
				d = "/" + d;
			}
		});
		dirs.push(path);
		dirs = dirs.filter((d, index, array) => (d && array.indexOf(d) === index));

		let fileSelect = <Et2MergeDialog><unknown>loadWebComponent('et2-merge-dialog', {
			application: this.appname,
			path: dirs.pop() || "",
			singleEntry: selected?.length == 1 && !this._isMergeSelectAll(action)
		}, et2?.widgetContainer ?? null);
		if(!et2)
		{
			document.body.append(fileSelect);
		}
		// Customize dialog
		fileSelect.updateComplete.then(() =>
		{
			// Start details open when you have multiple selected
			// @ts-ignore
			(<Et2Details>fileSelect.shadowRoot.querySelector('et2-details')).open = selected.length > 1;

			// Disable individual when only one entry is selected
			// @ts-ignore
			(<Et2Checkbox>fileSelect.shadowRoot.querySelector("et2-details > [id='individual']")).disabled = selected.length == 1;

			// Linking needs edit rights: no point offering it when no selected entry can take the document
			if(!this._canLinkMergedDocument(action, selected))
			{
				const link = <Et2Checkbox>fileSelect.shadowRoot.querySelector("et2-details > [id='link']");
				link.value = false;
				link.disabled = true;
				link.statustext = this.egw.lang("You have no edit rights for the selected entries");
			}
		});
		// Remove when done
		fileSelect.getComplete().then(() => {fileSelect.remove();});

		return fileSelect.getComplete();
	}

	/**
	 * Check if the merge action runs on "select all" of the list it came from
	 *
	 * @param action merge action, the list is found on it or one of its parents
	 * @protected
	 */
	protected _isMergeSelectAll(action? : EgwAction) : boolean
	{
		for(let a = action; a; a = a.parent)
		{
			if(a.data?.nextmatch?.getSelection()?.all)
			{
				return true;
			}
		}
		return false;
	}

	/**
	 * Check if a merged document could be linked to at least one of the selected entries
	 *
	 * Linking needs edit rights on the entry, which lists flag per row with the "rowNoEdit" class.
	 * Rows we know nothing about count as editable, as does "select all", where only the loaded
	 * rows are known: the server makes the final decision per entry.
	 *
	 * @param action merge action, used to find the list it was run from
	 * @param selected selected rows
	 * @returns false only if every selected entry is known to be not editable
	 * @protected
	 */
	protected _canLinkMergedDocument(action? : EgwAction, selected? : EgwActionObject[]) : boolean
	{
		if(this._isMergeSelectAll(action))
		{
			return true;
		}
		const noEdit = (row : EgwActionObject) => (<any>this.egw.dataGetUIDdata(row.id))?.data?.class?.includes?.("rowNoEdit");
		return !selected?.length || !selected.every(noEdit);
	}

	/**
	 * Merge into an email, then open it in compose for a single, send directly for multiple
	 *
	 * @param {Et2Nextmatch|et2_nextmatch} nm nextmatch the merge action came from, or null
	 * @param {object} data
	 * @protected
	 */
	protected _mergeEmail(nm, action, data : object)
	{
		const ids = data['id'];
		// egw.open() used if only 1 row selected
		data['egw_open'] = 'edit-mail--';
		data['target'] = 'compose_' + data.document;

		// long_task runs menuaction once for each selected row
		data['nm_action'] = 'long_task';
		data['popup'] = this.egw.link_get_registry('mail', 'edit_popup');
		data['message'] = this.egw.lang('insert in %1', data.document);

		data['menuaction'] = 'mail.EGroupware\\Mail\\Merge.ajax_merge';
		action.data = data;

		if(data['select_all'] || ids.length > 1)
		{
			data['menuaction'] += "&document=" + data.document + "&merge=" + data.merge;
			if(nm instanceof Et2Nextmatch)
			{
				// executeAction() re-reads the action fresh from the actionManager, which would
				// discard the menuaction/egw_open/message etc. set above - run the long-task
				// step directly instead, same as Et2NextmatchActionController.executeLongTaskAction()
				const idsPromise = data['select_all'] ? nm.fetchAllIds() : Promise.resolve(ids);
				idsPromise.then(idsArr => Et2Dialog.long_task(
					null, data['message'] || action.caption, data['title'], data['menuaction'], idsArr, this.egw
				)).catch(() => {});
			}
			else
			{
				nm_action(action, null, data['target'], {all: data['select_all'], ids: ids});
			}
		}
		else
		{
			// mail/compose.php (doc/ai/projects/mail-compose-jmap-migration.md, Step 10) instead of
			// the classic mail_compose::compose() postback (egw.open(id, 'mail', 'edit', ...), which
			// resolved to that same menuaction via mail's own Link registry) - the merge itself
			// still has to happen server-side (ajax_mergeSingle(), the exact same merge-into-drafts
			// mechanism the multi-recipient long-task branch above already uses), but opening the
			// resulting draft afterward is the same client-side-only "reopen a draft" MailApp.
			// composeMessage() already does for every other draft - no reason to render a classic
			// postback around it just for this one caller. Found auditing compose()'s own remaining
			// callers, 2026-09-07 - this one wasn't previously identified. ajax_merge()/
			// ajax_mergeSingle() moved into their own EGroupware\Mail\Merge class 2026-09-08 (this
			// was already their only real caller, and neither needed anything from mail_compose
			// beyond a connected mail_bo) - dispatched directly, no delegating stub needed.
			this.egw.request('mail.EGroupware\\Mail\\Merge.ajax_mergeSingle', [ids.pop(), data.document, data.merge])
				.then((result : any) =>
				{
					if (result?.msg)
					{
						this.egw.message(result.msg, 'error');
						return;
					}
					// egw.applyFunc() not a direct `window.app.mail?.` read - see filemanager.ts's
					// open_mail() own comment (same silent-no-op bug class, Tracker #124911).
					this.egw.applyFunc('app.mail.composeMessage', [{id: 'composefromdraft'}, [{id: result.id}]]);
				})
				.catch((e : any) => this.egw.message(e?.message || e, 'error'));
		}
	}

	/**
	 * Run a nextmatch action over ajax, instead of submitting the whole eTemplate.
	 *
	 * A nextmatch action that declares no onExecute, url or egw_open falls through to
	 * nm_action = "submit" (Et2NextmatchActionController), which posts the template back to the
	 * server and re-renders it from scratch: a brand new nextmatch, so scroll position,
	 * selection and row state are all lost. Wiring the action up with
	 * 'onExecute' => 'javaScript:app.<app>.ajax_action' instead sends just the action id and the
	 * selected ids, and the server answers with egw.refresh(), which updates the affected rows
	 * in place and leaves the rest of the list alone.
	 *
	 * Setting this on a *container* action converts its whole submenu in one line, because
	 * Nextmatch::egw_actions() inherits onExecute down to every child - including children built
	 * at runtime from a variable, which is where most of the volume is.
	 *
	 * The server method is read from the action's data, falling back to the
	 * "<app>.<app>_ui.ajax_action" convention. It has to be declared for apps that do not match
	 * that convention (namespaced classes like EGroupware\Invoices\Ui, or a second list class
	 * like projectmanager_elements_ui):
	 *
	 *	'data' => ['menuaction' => 'EGroupware\\Invoices\\Ui::ajax_action'],
	 *
	 * The checkbox actions in the same menu are sent along as a 4th argument, the same way a
	 * submit passes them: several actions are modified by one ("Do not notify", "Copy instead of
	 * move", "Share writable"), and they would otherwise be silently dropped by the conversion -
	 * a checkbox that no longer does anything is worse than one that is not offered.
	 *
	 * @param _action action that was executed; _action.id is passed to the server as the action
	 * @param _senders selected rows, ids in the "<app>::<id>" uid format
	 */
	ajax_action(_action : EgwAction, _senders : EgwActionObject[] = [])
	{
		// Setting this on a container makes Nextmatch::egw_actions() push it onto EVERY child
		// (`$action += $default_attrs`), checkbox children included - eg. move_to's "Copy instead
		// of move" and shared_with's "Share writable". Ticking one of those must only record the
		// value for the next real action, never run one. Et2NextmatchActionController's own
		// executeNextmatchAction() opens with the same guard.
		if((<any>_action).checkbox)
		{
			return;
		}
		// The controller sets data.nextmatch on the action it executes, but a child reached
		// through a submenu carries it on its parent, and an action fired outside a row context
		// (eg. a placeholder action on an empty list) has neither - fall back to our own nm.
		const nm = _action?.parent?.data?.nextmatch || _action?.data?.nextmatch || this.nm;
		const ids = _senders.map(sender => (sender?.id || "").split("::").pop()).filter(Boolean);
		// Declared on a container it has to reach every child, the same way onExecute does:
		// $inherit_attrs does not carry 'data', so a child of calendar's "Change your status"
		// arrives with no menuaction of its own and fell back to the convention - which for
		// calendar is a class that does not exist ("calendar.calendar_ui.ajax_action is not a
		// valid menuaction", 400, action silently lost).
		let menuaction = null;
		for(let a = <any>_action; a && !menuaction; a = a.parent)
		{
			menuaction = a?.data?.menuaction;
		}
		menuaction = menuaction || this.appname + "." + this.appname + "_ui.ajax_action";

		const checkboxes = {};
		for(const checkbox of (_action.getManager?.()?.getActionsByAttr?.("checkbox", true) || []))
		{
			checkboxes[checkbox.id] = (<any>checkbox).checked || false;
		}

		// An action whose 'confirm_handler' is 'app.policy.confirm' shows the policy app's dialog
		// first, and policy.confirm() does Object.assign(action.data, value) with what it collected
		// just before running us. A submit carried that along as nm[admin_cmd]; over ajax it has to
		// be passed explicitly, or the "requested by" and comment the policy app insisted on are
		// silently dropped - which is worse than not asking for them.
		const admin_cmd = (<any>_action)?.data?.admin_cmd ?? null;

		return this.egw.request(menuaction, [
			EgwApp._execId(nm, this.et2),
			_action.id,
			ids,
			selectAllFlag(nm, ids, _action),
			checkboxes,
			admin_cmd
		]);
	}

	/**
	 * Apply a nextmatch action whose options were collected in an action popup, over ajax.
	 *
	 * The `nm_action => 'open_popup'` actions show a small form (Delegation, Start date, Links,
	 * ...) and then had its OK button submit the WHOLE eTemplate, just so the server could read
	 * the few values in it - rebuilding the list and losing its scroll position and selection for
	 * a change to one field.
	 *
	 * No server change is needed to stop that: `action()` already parses these as one composite
	 * id, `<action>_<verb>_<value>` (eg. `responsible_add_5,7`, `startdate_ok_1764547200`), which
	 * is exactly what index() builds out of the submitted popup values. This builds the same id
	 * and sends it to the app's ajax_action() instead.
	 *
	 * Wire a popup's buttons up with `onclick="app.<app>.submit_action_popup(this)"` in place of
	 * `nm_submit_popup(this)`. The button id gives both halves: `<action>_action[<verb>]`.
	 *
	 * @param button the clicked button, id "<action>_action[<verb>]"
	 */
	submit_action_popup(button)
	{
		const id = (button?.id || "").replace(/^.*?_(?=[^_]*_action\[)/, "");
		const match = /^(.*)_action\[(.*)\]$/.exec(id) || /^(.*)_action\[(.*)\]$/.exec(button?.id || "");
		if(!match)
		{
			this.egw.debug("warn", "submit_action_popup() called from a button that is not <action>_action[<verb>]", button);
			return;
		}
		const [, action, verb] = match;

		const popup = <any>document.querySelector("[id$='" + action + "_popup']");
		// Look inside the popup first: a popup's input is free to carry the same id as a filter
		// in the list header, and several do - infolog's Start/Due date popups hold <et2-date-time
		// id="startdate"> while the filter area holds <et2-date id="startdate">.  Asking the
		// template found the filter, which is empty, so "set the start date" cleared it instead.
		const popupWidget = <any>this.et2?.getWidgetById(action + "_popup");
		const widget = <any>(popupWidget?.getWidgetById?.(action) ?? this.et2?.getWidgetById(action));
		const value = EgwApp._actionPopupValue(widget?.get_value ? widget.get_value() : widget?.value);

		const nm = <Et2Nextmatch>this.et2?.getWidgetById("nm") ?? this.nm;
		// the controller puts the ids it opened the popup for on the popup element itself
		const ids = [].concat(popup?.selectedIds ?? nm?.getSelection?.().ids ?? [])
			.map(uid => String(uid).split("::").pop()).filter(Boolean);

		// hide the popup whichever shape it is - a real <et2-dialog>, or the legacy
		// class="action_popup" box that nm_open_popup() upgrades at runtime
		if(typeof popup?.hide === "function")
		{
			popup.hide();
		}
		else if(popup)
		{
			popup.style.display = "none";
		}
		(<any>window).nm_hide_popup?.(button, null);

		const checkboxes = {};
		const manager = nm?.["_actionController"]?.actionManager;
		for(const checkbox of (manager?.getActionsByAttr?.("checkbox", true) || []))
		{
			checkboxes[checkbox.id] = (<any>checkbox).checked || false;
		}

		return this.egw.request(this.appname + "." + this.appname + "_ui.ajax_action", [
			EgwApp._execId(nm, this.et2),
			action + "_" + verb + "_" + value,
			ids,
			selectAllFlag(nm, ids, manager?.getActionById?.(action)),
			checkboxes
		]);
	}

	/**
	 * The eTemplate exec id to send along with a converted context-menu action.
	 *
	 * An eTemplate submit carries this by itself; an ajax action has to pass it explicitly, and
	 * the server refuses without it - json.php has no CSRF token of its own, so this unguessable
	 * id is what says the caller had one of our pages open.  See
	 * Api\Etemplate\Widget\Nextmatch::validateExecId().
	 *
	 * Taken from the nextmatch when there is one (it is the widget the action belongs to) and from
	 * the app's own template otherwise, eg. a placeholder action fired on an empty list.
	 */
	protected static _execId(nm : any, et2 : any) : string
	{
		return nm?.getInstanceManager?.()?.etemplate_exec_id ??
			et2?.getInstanceManager?.()?.etemplate_exec_id ?? "";
	}

	/**
	 * Flatten an action popup's value the same way index() did when it arrived as $content.
	 */
	private static _actionPopupValue(value) : string
	{
		if(value === null || typeof value === "undefined")
		{
			return "";
		}
		// et2-link-entry gives {app, id}, which action() splits on ':'
		if(typeof value === "object" && !Array.isArray(value) && value.app)
		{
			return value.id ? value.app + ":" + value.id : "";
		}
		return [].concat(value).join(",");
	}

	/**
	 * Initializes actions and handlers on sidebox (delete)
	 *
	 * @param {jQuery} sidebox jQuery of DOM node
	 */
	_init_sidebox(sidebox)
	{

		if(sidebox.length)
		{
			var self = this;
			if(this.sidebox) this.sidebox.off();
			this.sidebox = sidebox;
			sidebox
				.off()
				.addClass("ui-helper-clearfix");

			// Bind favorite de-select
			var egw_fw = window.framework;
			if(egw_fw && egw_fw.getApp(this.appname))
			{
				jQuery(egw_fw.applications[this.appname].browser.baseDiv)
					.off('.sidebox')
					.on('change.sidebox', function()
					{
						self.highlight_favorite();
					});

			}
			return true;
		}
		return false;
	}

	/**
	 * Add a new favorite
	 *
	 * Fetches the current state from the application, then opens a dialog to get the
	 * name and other settings.  If user proceeds, the favorite is saved, and if possible
	 * the sidebox is directly updated to include the new favorite
	 *
	 * @param {object} [state] State settings to be merged into the application state
	 */
	add_favorite(state)
	{
		// Get current state
		// Make sure it's an object - deep copy to prevent references in sub-objects (col_filters)
		state = {...this.getState(), ...(state || {})};

		Favorite.add(this.egw, this.appname, state);

		// Stop the normal bubbling if this is called on click
		return false;
	}

	/**
	 * Update favorite items in nm fav. menu
	 *
	 */
	_refresh_fav_nm()
	{
		var self = this;

		if(etemplate2 && etemplate2.getByApplication)
		{
			var et2 = etemplate2.getByApplication(self.appname);
			for(var i = 0; i < et2.length; i++)
			{
				et2[i].widgetContainer.iterateOver(function(_widget)
				{
					_widget.stored_filters = _widget.load_favorites(self.appname);
				}, self, Et2Favorites);
			}
		}
		else
		{
			throw new Error("_refresh_fav_nm():Either et2 is  not ready/ not there yet. Make sure that etemplate2 is ready before call this method.");
		}
	}

	/**
	 * Mark the favorite closest matching the current state
	 *
	 * Closest matching takes into account not set values, so we pick the favorite
	 * with the most matching values without a value that differs.
	 */
	highlight_favorite()
	{
		const state = this.getState();
		this.et2?.querySelectorAll("et2-favorites-menu")?.forEach((f : Et2FavoritesMenu) => f.highlightFavorite(state));
		//Favorites menus might also be inside this <egw-app> shadow root
		egw_getFramework()?.getApp(this.appname)?.shadowRoot?.querySelectorAll("et2-favorites-menu")?.forEach(
			(f : Et2FavoritesMenu) =>
				f.highlightFavorite(state)
		);


	}

	/**
	 * Fix scrolling iframe browsed by iPhone/iPod/iPad touch devices
	 */
	_fix_iFrameScrolling()
	{
		if(/iPhone|iPod|iPad/.test(navigator.userAgent))
		{
			jQuery("iframe").on({
				load: function()
				{
					var body = this.contentWindow.document.body;

					var div = jQuery(document.createElement("div"))
						.css({
							'height': jQuery(this.parentNode).height(),
							'width': jQuery(this.parentNode).width(),
							'overflow': 'scroll'
						});
					while(body.firstChild)
					{
						div.append(body.firstChild);
					}
					jQuery(body).append(div);
				}
			});
		}
	}

	/**
	 * Set document title, uses getWindowTitle to get the correct title,
	 * otherwise set it with uniqueID as default title
	 */
	_set_Window_title()
	{
		var title = this.getWindowTitle();
		if(title)
		{
			document.title = this.et2._inst.uniqueId + ": " + title;
		}
	}

	/**
	 * Window title getter function in order to set the window title
	 * this can be overridden on each application app.js file to customize the title value
	 *
	 * @returns {string} window title
	 */
	getWindowTitle()
	{
		var titleWidget = <et2_valueWidget>this.et2.getWidgetById('title');
		if(titleWidget)
		{
			return titleWidget.get_value ? titleWidget.get_value() : (titleWidget.value || "");
		}
		else
		{
			return this.et2._inst.uniqueId;
		}
	}

	/**
	 * Handler for drag and drop when dragging nextmatch rows from mail app
	 * and dropped on a row in the current application.  We copy the mail into
	 * the filemanager to link it since we can't link directly.
	 *
	 * This doesn't happen automatically.  Each application must indicate that
	 * it will accept dropped mail by its nextmatch actions:
	 *
	 * $actions['info_drop_mail'] = array(
	 *		'type' => 'drop',
	 *		'acceptedTypes' => 'mail',
	 *		'onExecute' => 'javaScript:app.infolog.handle_dropped_mail',
	 *		'hideOnDisabled' => true
	 *	);
	 *
	 * This action, when defined, will not affect the automatic linking between
	 * normal applications.
	 *
	 * @param {egwAction} _action
	 * @param {egwActionObject[]} _selected Dragged mail rows
	 * @param {egwActionObject} _target Current application's nextmatch row the mail was dropped on
	 */
	handle_dropped_mail(_action, _selected, _target)
	{
		/**
		 * Mail doesn't support link system, so we copy it to VFS
		 */
		var ids = _target.id.split("::");
		if(ids.length != 2 || ids[0] == 'mail') return;

		var vfs_path = "/apps/" + ids[0] + "/" + ids[1];
		var mail_ids = [];

		for(var i = 0; i < _selected.length; i++)
		{
			mail_ids.push(_selected[i].id);
		}
		if(mail_ids.length)
		{
			egw.message(egw.lang("Please wait..."));
			// the exec id is this app's own - validateExecId() only asks that the caller has a
			// live eTemplate request, not that it belongs to filemanager
			this.egw.json('filemanager.filemanager_ui.ajax_action',
				[EgwApp._execId(null, this.et2), 'mail', mail_ids, vfs_path], function(data)
			{
				// Trigger an update (minimal, no sorting changes) to display the new link
				egw.refresh(data.msg || '', ids[0], ids[1], 'update');
			}).sendRequest(true);
		}
	}

	/**
	 * Check if Mailvelope is available, open (or create) "egroupware" keyring and call callback with it
	 *
	 * @param {function} _callback called if and only if mailvelope is available (context is this!)
	 */
	mailvelopeAvailable(_callback)
	{
		var self = this;
		var callback = jQuery.proxy(_callback, this);

		if(typeof mailvelope !== 'undefined')
		{
			this.mailvelopeOpenKeyring().then(callback);
		}
		else
		{
			jQuery(window).on('mailvelope', function()
			{
				self.mailvelopeOpenKeyring().then(callback);
			});
		}
	}

	/**
	 * mailvelope object contains SyncHandlers
	 *
	 * @property {function} descriptionuploadSync function called by Mailvelope to upload encrypted private key backup
	 * @property {function} downloadSync function called by Mailvelope to download encrypted private key backup
	 * @property {function} backup function called by Mailvelope to upload a public keyring backup
	 * @property {function} restore function called by Mailvelope to restore a public keyring backup
	 */
	private mailvelopeSyncHandler()
	{
		return {
			/**
			 * function called by Mailvelope to upload a public keyring
			 * @param {UploadSyncHandler} _uploadObj
			 *	@property {string} etag entity tag for the uploaded encrypted keyring, or null if initial upload
			 *	@property {AsciiArmored} keyringMsg encrypted keyring as PGP armored message
			 * @returns {Promise.<UploadSyncReply, Error>}
			 */
			uploadSync: function(_uploadObj)
			{
				return new Promise(function(_resolve, _reject) {});
			},

			/**
			 * function called by Mailvelope to download a public keyring
			 *
			 * @param {object} _downloadObj
			 *	@property {string} etag entity tag for the current local keyring, or null if no local eTag
			 * @returns {Promise.<DownloadSyncReply, Error>}
			 */
			downloadSync: function(_downloadObj)
			{
				return new Promise(function(_resolve, _reject) {});
			},

			/**
			 * function called by Mailvelope to upload an encrypted private key backup
			 *
			 * @param {BackupSyncPacket} _backup
			 *	@property {AsciiArmored} backup an encrypted private key as PGP armored message
			 * @returns {Promise.<undefined, Error>}
			 */
			backup: function(_backup)
			{
				return new Promise(function(_resolve, _reject)
				{
					// Store backup sync packet into .PGP-Key-Backup file in user directory
					jQuery.ajax({
						method: 'PUT',
						url: egw.webserverUrl + '/webdav.php/home/' + egw.user('account_lid') + '/.PGP-Key-Backup',
						contentType: 'application/json',
						data: JSON.stringify(_backup),
						success: function()
						{
							_resolve(_backup);
						},
						error: function(_err)
						{
							_reject(_err);
						}
					});
				});
			},

			/**
			 * function called by Mailvelope to restore an encrypted private key backup
			 *
			 * @returns {Promise.<BackupSyncPacket, Error>}
			 * @todo
			 */
			restore: function()
			{
				return new Promise(function(_resolve, _reject)
				{
					var resolve = _resolve;
					var reject = _reject;
					jQuery.ajax({
						url: egw.webserverUrl + '/webdav.php/home/' + egw.user('account_lid') + '/.PGP-Key-Backup',
						method: 'GET',
						success: function(_backup)
						{
							resolve(JSON.parse(_backup));
							egw.message('Your key has been restored successfully.');
						},
						error: function(_err)
						{
							//Try with old back file name
							if(_err.status == 404)
							{
								jQuery.ajax({
									method: 'GET',
									url: egw.webserverUrl + '/webdav.php/home/' + egw.user('account_lid') + '/.PK_PGP',
									success: function(_backup)
									{
										resolve(JSON.parse(_backup));
										egw.message('Your key has been restored successfully.');
									},
									error: function(_err)
									{
										_reject(_err);
									}
								});
							}
							else
							{
								_reject(_err);
							}
						}
					});
				});
			}
		};
	}

	/**
	 * Function for backup file operations
	 *
	 * @param {type} _url Url of the backup file
	 * @param {type} _cmd command to operate
	 *	- PUT: to store backup file
	 *	- GET: to read backup file
	 *	- DELETE: to delete backup file
	 *
	 * @param {type} _successCallback function called when the operation is successful
	 * @param {type} _errorCallback function called when the operation fails
	 * @param {type} _data data which needs to be stored in file via PUT command
	 */
	_mailvelopeBackupFileOperator(_url, _cmd, _successCallback, _errorCallback, _data?)
	{
		var ajaxObj = {
			url: _url || egw.webserverUrl + '/webdav.php/home/' + egw.user('account_lid') + '/.PGP-Key-Backup',
			method: _cmd,
			success: _successCallback,
			error: _errorCallback
		};
		switch(_cmd)
		{
			case 'PUT':
				jQuery.extend({}, ajaxObj, {
					data: JSON.stringify(_data),
					contentType: 'application/json'
				});
				break;
			case 'GET':
				jQuery.extend({}, ajaxObj, {
					dataType: 'json'
				});
				break;
			case 'DELETE':
				break;
		}
		jQuery.ajax(ajaxObj);
	}

	/**
	 * Create backup dialog
	 * @param {string} _selector DOM selector to attach backupDialog
	 * @param {boolean} _initSetup determine whether it's an initialization backup or restore backup
	 *
	 * @returns {Promise.<backupPopupId, Error>}
	 */
	mailvelopeCreateBackupDialog(_selector?, _initSetup?)
	{
		var self = this;
		var selector = _selector || 'body';
		var initSetup = _initSetup;
		jQuery('iframe[src^="chrome-extension"],iframe[src^="about:blank?mvelo"]').remove();
		return new Promise(function(_resolve, _reject)
		{
			var resolve = _resolve;
			var reject = _reject;

			mailvelope.getKeyring('egroupware').then(function(_keyring : any)
				{
					_keyring.addSyncHandler(self.mailvelopeSyncHandlerObj);

					var options = {
						initialSetup: initSetup
					};
					_keyring.createKeyBackupContainer(selector, options).then(function(_popupId)
						{
							var $backup_selector = jQuery('iframe[src^="chrome-extension"],iframe[src^="about:blank?mvelo"]');
							$backup_selector.css({position: 'absolute', "z-index": 1});
							_popupId.isReady().then(function(result)
							{
								egw.message('Your key has been backedup into  .PGP-Key-Backup successfully.');
								jQuery(selector).empty();
							});
							resolve(_popupId);
						},
						function(_err)
						{
							reject(_err);
						});
				},
				function(_err)
				{
					reject(_err);
				});
		});
	}

	/**
	 * Delete backup key from filesystem
	 */
	mailvelopeDeleteBackup()
	{
		var self = this;
		Et2Dialog.show_dialog(function(_button_id)
			{
				if(_button_id == Et2Dialog.YES_BUTTON)
				{
					self._mailvelopeBackupFileOperator(undefined, 'DELETE', function()
					{
						self.egw.message(self.egw.lang('The backup key has been deleted.'));
					}, function(_err)
					{
						self.egw.message(self.egw.lang('Was not able to delete the backup key because %1', _err));
					});
				}
			},
			'Are you sure, you would like to delete the backup key?',
			'Delete backup key',
			{}, Et2Dialog.BUTTONS_YES_NO_CANCEL, Et2Dialog.QUESTION_MESSAGE, undefined, self.egw);
	}

	/**
	 * Create mailvelope restore dialog
	 * @param {string} _selector DOM selector to attach restorDialog
	 * @param {boolean} _restorePassword if true, will restore key password too
	 *
	 * @returns {Promise}
	 */
	mailvelopeCreateRestoreDialog(_selector, _restorePassword)
	{
		var self = this;
		var restorePassword = _restorePassword;
		var selector = _selector || 'body';
		//Clear the
		jQuery('iframe[src^="chrome-extension"],iframe[src^="about:blank?mvelo"]').remove();
		return new Promise(function(_resolve, _reject)
		{
			var resolve = _resolve;
			var reject = _reject;

			mailvelope.getKeyring('egroupware').then(function(_keyring)
				{
					_keyring.addSyncHandler(self.mailvelopeSyncHandlerObj);

					var options = {
						restorePassword: restorePassword
					};
					_keyring.restoreBackupContainer(selector, options).then(function(_restoreId)
						{
							var $restore_selector = jQuery('iframe[src^="chrome-extension"],iframe[src^="about:blank?mvelo"]');
							$restore_selector.css({position: 'absolute', "z-index": 1});
							resolve(_restoreId);
						},
						function(_err)
						{
							reject(_err);
						});
				},
				function(_err)
				{
					reject(_err);
				});
		});
	}

	/**
	 * Create a dialog to show all backup/restore options
	 *
	 * @returns {undefined}
	 */
	mailvelopeCreateBackupRestoreDialog()
	{
		var self = this;
		var appname = egw.app_name();
		var menu = [
			// Header row should be empty item 0
			{},
			// Restore Keyring item 1
			{
				label: "Restore key",
				image: "lock",
				onclick: "app." + appname + ".mailvelopeCreateRestoreDialog('#_mvelo')"
			},
			// Restore pass phrase item 2
			{
				label: "Restore password",
				image: "password",
				onclick: "app." + appname + ".mailvelopeCreateRestoreDialog('#_mvelo', true)"
			},
			// Delete backup Key item 3
			{label: "Delete backup", image: "delete", onclick: "app." + appname + ".mailvelopeDeleteBackup"},
			// Backup Key item 4
			{
				label: "Backup Key",
				image: "save",
				onclick: "app." + appname + ".mailvelopeCreateBackupDialog('#_mvelo', false)"
			}
		];

		var dialog = function(_content, _callback?)
		{
			let dialog = new Et2Dialog(this.egw);
			dialog.transformAttributes({
				callback: function(_button_id, _value)
				{
					if(typeof _callback == "function")
					{
						_callback.call(this, _button_id, _value.value);
					}
				},
				title: egw.lang('Backup/Restore'),
				buttons: [{
					"button_id": 'close',
					"label": egw.lang('Close'),
					id: 'dialog[close]',
					image: 'cancelled',
					"default": true
				}],
				value: {
					content: {
						menu: _content
					}
				},
				template: egw.webserverUrl + '/api/templates/default/pgp_backup_restore.xet',
				class: "pgp_backup_restore",
				isModal: true
			});
			return dialog;
		};
		if(typeof mailvelope != 'undefined')
		{
			mailvelope.getKeyring('egroupware').then(function(_keyring)
				{
					self._mailvelopeBackupFileOperator(undefined, 'GET', function(_data)
						{
							dialog(menu);
						},
						function()
						{
							// Remove delete item
							menu.splice(3, 1);
							menu[3]['onclick'] = "app." + appname + ".mailvelopeCreateBackupDialog('#_mvelo', true)";
							dialog(menu);
						});
				},
				function()
				{
					mailvelope.createKeyring('egroupware').then(function() {dialog(menu);});
				});
		}
		else
		{
			this.mailvelopeInstallationOffer();
		}
	}

	/**
	 * Create a dialog and offers installation option for installing mailvelope plugin
	 * plus it offers a video tutorials to get the user morte familiar with mailvelope
	 */
	mailvelopeInstallationOffer()
	{
		var buttons = [
			{"text": egw.lang('Install'), id: 'install', image: 'check', "default": true},
			{"text": egw.lang('Close'), id: 'close', image: 'cancelled'}
		];
		var dialog = function(_content, _callback)
		{
			return et2_createWidget("et2-dialog", {
				callback: function(_button_id, _value)
				{
					if(typeof _callback == "function")
					{
						_callback.call(this, _button_id, _value.value);
					}
				},
				title: egw.lang('PGP Encryption Installation'),
				buttons: buttons,
				dialog_type: 'info',
				value: {
					content: _content
				},
				template: egw.webserverUrl + '/api/templates/default/pgp_installation.xet',
				class: "pgp_installation",
				isModal: true
				//resizable:false,
			});
		};
		var content = [
			// Header row should be empty item 0
			{},
			{
				domain: this.egw.lang('Add your domain as "%1" in options to list of email providers and enable API.',
					'*.' + this._mailvelopeDomain()), video: "test", control: "true"
			}
		];

		document.body.append(dialog(content, function(_button)
		{
			if(_button == 'install')
			{
				if(typeof chrome != 'undefined')
				{
					// ATM we are not able to trigger mailvelope installation directly
					// since the installation should be triggered from the extension
					// owner validate website (mailvelope.com), therefore, we just redirect
					// user to chrome webstore to install mailvelope from there.
					window.open('https://chrome.google.com/webstore/detail/mailvelope/kajibbejlbohfaggdiogboambcijhkke');
				}
				else if(typeof InstallTrigger != 'undefined' && InstallTrigger.enabled())
				{
					InstallTrigger.install({mailvelope: "https://download.mailvelope.com/releases/latest/mailvelope.firefox.xpi"},
						function(_url, _status)
						{
							if(_status == 0)
							{
								Et2Dialog.alert(egw.lang('Mailvelope addon installation succeded. Now you may configure the options.'));
								return;
							}
							else
							{
								Et2Dialog.alert(egw.lang('Mailvelope addon installation failed! Please try again.'));
							}
						});
				}
			}
		}));
	}

	/**
	 * PGP begin and end tags
	 */
	readonly begin_pgp_message : string = '-----BEGIN PGP MESSAGE-----';
	readonly end_pgp_message : string = '-----END PGP MESSAGE-----';

	/**
	 * Mailvelope "egroupware" Keyring
	 */
	mailvelope_keyring : any = undefined;

	/**
	 * jQuery selector for Mailvelope iframes in all browsers
	 */
	readonly mailvelope_iframe_selector : string = 'iframe[src^="chrome-extension"],iframe[src^="about:blank?mvelo"]';

	/**
	 * Open (or create) "egroupware" keyring and call callback with it
	 *
	 * @returns {Promise.<Keyring, Error>} Keyring or Error with message
	 */
	mailvelopeOpenKeyring()
	{
		let self = this;
		let mailvelope = this.egw.window.mailvelope;	// use Mailvelope of correct window

		return new Promise(function(_resolve, _reject)
		{
			if (self.mailvelope_keyring) _resolve(self.mailvelope_keyring);

			let resolve = _resolve;
			let reject = _reject;

			mailvelope.getKeyring('egroupware').then(function(_keyring)
				{
					self.mailvelope_keyring = _keyring;

					resolve(_keyring);
				},
				function(_err)
				{
					mailvelope.createKeyring('egroupware').then(function(_keyring)
						{
							self.mailvelope_keyring = _keyring;
							var mvelo_settings_selector = self.mailvelope_iframe_selector
								.split(',').map(function(_val) {return 'body>' + _val;}).join(',');

							mailvelope.createSettingsContainer('body', _keyring, {
								email: self.egw.user('account_email'),
								fullName: self.egw.user('account_fullname')
							}).then(function()
							{
								// make only Mailvelope settings dialog visible
								jQuery(mvelo_settings_selector).css({position: 'absolute', top: 0});
								// add a close button, so we know when to offer storing public key to AB
								jQuery('<button class="et2_button et2_button_text" id="mailvelope_close_settings">' + self.egw.lang('Close') + '</button>')
									.css({position: 'absolute', top: 8, right: 8, "z-index": 2})
									.click(function()
									{
										// try fetching public key, to check user created onw
										self.mailvelope_keyring.exportOwnPublicKey(self.egw.user('account_email')).then(function(_pubKey)
											{
												// CreateBackupDialog
												self.mailvelopeCreateBackupDialog().then(function(_popupId)
													{
														jQuery('iframe[src^="chrome-extension"],iframe[src^="about:blank?mvelo"]').css({
															position: 'absolute',
															"z-index": 1
														});
													},
													function(_err)
													{
														egw.message(_err);
													});

												// if yes, hide settings dialog
												jQuery(mvelo_settings_selector).each(function(index, item : any)
												{
													if (!item.src.match(/keyBackupDialog.html/,'ig')) item.remove();
												});
												jQuery('button#mailvelope_close_settings').remove();

												// offer user to store his public key to AB for other users to find
												var buttons = [
													{
														button_id: 2,
														label: 'Yes',
														id: 'dialog[yes]',
														image: 'check',
														default: true
													},
													{button_id: 3, label: 'No', id: 'dialog[no]', image: 'cancelled'}
												];
												if(egw.user('apps').admin)
												{
													buttons.unshift({
														button_id: 5,
														label: 'Yes and allow non-admin users to do that too (recommended)',
														id: 'dialog[yes_allow]',
														image: 'check',
														default: true
													});
													delete buttons[1].default;
												}
												Et2Dialog.show_dialog(function(_button_id)
													{
														if(_button_id != Et2Dialog.NO_BUTTON)
														{
															var keys = {};
															keys[self.egw.user('account_id')] = _pubKey;
															self.egw.json('addressbook.addressbook_bo.ajax_set_pgp_keys',
																[keys, _button_id != Et2Dialog.YES_BUTTON ? true : undefined]).sendRequest()
																.then(function(_data)
																{
																	self.egw.message(_data.response['0'].data);
																});
														}
													},
													'It is recommended to store your public key in addressbook, so other users can write you encrypted mails.',
													'Store your public key in Addressbook?',
													{}, buttons, Et2Dialog.QUESTION_MESSAGE, undefined, self.egw);
											},
											function(_err)
											{
												self.egw.message(_err.message + "\n\n" +
													self.egw.lang("You will NOT be able to send or receive encrypted mails before completing that step!"), 'error');
											});
									})
									.appendTo('body');
							});
							resolve(_keyring);
						},
						function(_err)
						{
							reject(_err);
						});
				});
		});
	}

	/**
	 * Mailvelope uses Domain without first part: eg. "stylite.de" for "egw.stylite.de"
	 *
	 * @returns {string}
	 */
	_mailvelopeDomain()
	{
		var parts = document.location.hostname.split('.');
		if (parts.length > 1) parts.shift();
		return parts.join('.');
	}

	/**
	 * Check if we have a key for all recipients
	 *
	 * @param {Array} _recipients
	 * @returns {Promise.<Array, Error>} Array of recipients or Error with recipients without key
	 */
	mailvelopeGetCheckRecipients(_recipients)
	{
		// replace rfc822 addresses with raw email, as Mailvelop does not like them and lowercase all email
		var rfc822_preg = /<([^'" <>]+)>$/;
		var recipients = _recipients.map(function(_recipient)
		{
			var matches = _recipient.match(rfc822_preg);
			return matches ? matches[1].toLowerCase() : _recipient.toLowerCase();
		});

		// check if we have keys for all recipients
		var self = this;
		return new Promise(function(_resolve, _reject)
		{
			var resolve = _resolve;
			var reject = _reject;
			self.mailvelopeOpenKeyring().then(function(_keyring : any)
				{
					var keyring = _keyring;
					_keyring.validKeyForAddress(recipients).then(function(_status)
					{
						var no_key = [];
						for(var email in _status)
						{
						if (!_status[email]) no_key.push(email);
						}
						if(no_key.length)
						{
							// server addressbook on server for missing public keys
							self.egw.json('addressbook.addressbook_bo.ajax_get_pgp_keys', [no_key]).sendRequest().then(function(_data)
							{
								var data = _data.response['0'].data;
								var promises = [];
								for(var email in data)
								{
									promises.push(keyring.importPublicKey(data[email]).then(function(_result)
									{
										if(_result == 'IMPORTED' || _result == 'UPDATED')
										{
											no_key.splice(no_key.indexOf(email), 1);
										}
									}));
								}
								Promise.all(promises).then(function()
								{
									if(no_key.length)
									{
										reject(new Error(self.egw.lang('No key for recipient:') + ' ' + no_key.join(', ')));
									}
									else
									{
										resolve(recipients);
									}
								});
							});
						}
						else
						{
							resolve(recipients);
						}
					});
				},
				function(_err)
				{
					reject(_err);
				});
		});
	}

	/**
	 * Check if the share action is enabled for this entry
	 *
	 * @param {egwAction} _action
	 * @param {egwActionObject[]} _entries
	 * @param {egwActionObject} _target
	 * @returns {boolean} if action is enabled
	 */
	is_share_enabled(_action, _entries, _target)
	{
		return true;
	}

	/**
	 * create a share-link for the given entry
	 *
	 * @param {egwAction} _action egw actions
	 * @param {egwActionObject[]} _senders selected nm row
	 * @param {egwActionObject} _target Drag source.  Not used here.
	 * @param {Boolean} _writable Allow edit access from the share.
	 * @param {Boolean} _files Allow access to files from the share.
	 * @param {Function} _callback Callback with results
	 * @param {Object} _extra Additional (app-specific or special) parameters
	 * @returns {Boolean} returns false if not successful
	 */
	share_link(_action, _senders, _target, _writable?, _files?, _callback?, _extra?)
	{
		var path = _senders[0].id;
		if(!path)
		{
			return this.egw.message(this.egw.lang('Missing share path.  Unable to create share.'), 'error');
		}
		switch(_action.id)
		{
			case 'shareFilemanager':
				// Sharing a link to just files in filemanager
				var id = path.split('::');
				path = '/apps/' + id[0] + '/' + id[1];
		}
		if(typeof _writable === 'undefined' && _action.parent && _action.parent.getActionById('shareWritable'))
		{
			_writable = _action.parent.getActionById('shareWritable').checked || false;
		}
		if(typeof _files === 'undefined' && _action.parent && _action.parent.getActionById('shareFiles'))
		{
			_files = _action.parent.getActionById('shareFiles').checked || false;
		}
		if(typeof _extra === 'undefined')
		{
			_extra = {};
		}

		return egw.json('EGroupware\\Api\\Sharing::ajax_create', [_action.id, path, _writable, _files, _extra],
			_callback ? _callback : this._share_link_callback, this, true, this).sendRequest();
	}

	share_merge(_action, _senders, _target)
	{
		var parent = _action.parent.parent;
		var _writable = false;
		var _files = false;
		if(parent && parent.getActionById('shareWritable'))
		{
			_writable = parent.getActionById('shareWritable').checked || false;
		}
		if(parent && parent.getActionById('shareFiles'))
		{
			_files = parent.getActionById('shareFiles').checked || false;
		}

		// Share only works on one at a time
		var promises = [];
		for(var i = 0; i < _senders.length; i++)
		{
			promises.push(new Promise(function(resolve, reject)
			{
				this.share_link(_action, [_senders[i]], _target, _writable, _files, resolve);
			}.bind(this)));
		}

		// But merge into email can handle several
		Promise.all(promises.map(function(p) {p.catch(function(e) {console.log(e)})}))
			.then(function(values)
			{
				// Process document after all shares created
				return nm_action(_action, _senders, _target);
			});
	}

	/**
	 * Share-link callback
	 * @param {object} _data
	 */
	_share_link_callback(_data)
	{
		if(_data.msg)
		{
			this.egw.message(_data.msg);
		}
		if(_data.share_link)
		{
			this.et2.getInstanceManager().refresh();
		}

		var copy_link_to_clipboard = function(evt)
		{
			var $target = jQuery(evt.target);
			$target.select();
			try
			{
				var successful = document.execCommand('copy');
				if(successful)
				{
					egw.message('Share link copied into clipboard');
					return true;
				}
			}
			catch(e)
			{
			}
			egw.message('Failed to copy the link!');
		};
		const dialog = loadWebComponent("et2-dialog", {
			callback: function(button_id, value)
			{
				jQuery("body").off("click", "[name=share_link]", copy_link_to_clipboard);
				return true;
			},
			title: _data.title ? _data.title : this.egw.lang("%1 Share Link", _data.writable ? this.egw.lang("Writable") : egw.lang("Readonly")),
			template: _data.template,
			width: 450,
			value: {content: {"share_link": _data.share_link}}
		}, this.et2);
		document.body.append(dialog);
	}

	/**
	 * Keep a list of all EgwApp instances
	 *
	 * This is not just the globals available in window.app, it also includes private instances as well
	 *
	 * @private
	 * @param app_obj
	 */
	private static _register_instance(app_obj : EgwApp)
	{
		// Reject improper objects
		if(!app_obj.appname) return;

		EgwApp._instances.push(app_obj);
	}

	/**
	 * Iterator over all app instances
	 *
	 * Use for(const app of EgwApp) {...} to iterate over all app objects.
	 */
	static [Symbol.iterator]()
	{
		return EgwApp._instances[Symbol.iterator]();
	}
}

// EgwApp need to be global on window, as it's used to iterate through all EgwApp instances
window.EgwApp = EgwApp;
