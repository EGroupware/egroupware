/**
 * EGroupware eTemplate2 - JS file which contains the complete et2 module
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package etemplate
 * @subpackage api
 * @link https://www.egroupware.org
 * @author Andreas Stöckel
 * @copyright EGroupware GmbH 2011-2021
 */


import {et2_widget} from "./et2_core_widget";
import {et2_baseWidget, et2_container} from "./et2_core_baseWidget";
import {EgwApp} from "../jsapi/egw_app";
import {et2_IInput, et2_IPrint, et2_IResizeable, et2_ISubmitListener} from "./et2_core_interfaces";
import {egw} from "../jsapi/egw_global";
import {et2_arrayMgr, et2_readonlysArrayMgr} from "./et2_core_arrayMgr";
import '../jsapi/egw_json';
import {egwIsMobile} from "../egw_action/egw_action_common";
import './Layout/Et2AppBox/Et2AppBox';
import './Layout/Et2Box/Et2Box';
import './Layout/Et2Details/Et2Details';
import './Layout/Et2Dropdown/Et2Dropdown';
import './Layout/Et2Groupbox/Et2Groupbox';
import './Layout/Et2Tabs/Et2Tab';
import './Layout/Et2Tabs/Et2Tabs';
import './Layout/Et2Tabs/Et2TabPanel';
import './Layout/Et2Tabs/Et2TabsMobile';
import './Layout/Et2VisuallyHidden/Et2VisuallyHidden';
import './Et2Ai/Et2Ai';
import './Et2Avatar/Et2Avatar';
import './Et2Avatar/Et2AvatarGroup';
import './Et2Badge/Et2Badge';
import './Et2Button/Et2Button';
import './Et2Button/Et2ButtonCopy';
import './Et2Button/Et2ButtonIcon';
import './Et2Button/Et2ButtonScroll';
import './Et2Button/Et2ButtonTimestamper';
import './Et2Button/Et2ButtonToggle';
import './Et2Checkbox/Et2Checkbox';
import './Et2Checkbox/Et2CheckboxReadonly';
import './Et2Customfields/Et2Customfields';
import './Et2Customfields/Et2CustomfieldsList';
import './Et2Customfields/Et2CustomfieldsFilters';
import './Et2Date/Et2Date';
import './Et2Date/Et2DateDuration';
import './Et2Date/Et2DateDurationReadonly';
import './Et2Date/Et2DateRange';
import './Et2Date/Et2DateReadonly';
import './Et2Date/Et2DateSince';
import './Et2Date/Et2DateTime';
import './Et2Date/Et2DateTimeOnly';
import './Et2Date/Et2DateTimeOnlyReadonly';
import './Et2Date/Et2DateTimeReadonly';
import './Et2Date/Et2DateTimeToday';
import './Et2Description/Et2Description';
import './Et2Dialog/Et2Dialog';
import './Et2Dialog/Et2MergeDialog';
import './Et2Diff/Et2Diff';
import './Et2DropdownButton/Et2DropdownButton';
import './Et2Email/Et2Email';
import './Expose/Et2ImageExpose';
import './Expose/Et2DescriptionExpose';
import './Et2Favorites/Et2Favorites';
import './Et2Favorites/Et2FavoritesMenu';
import './Et2File/Et2File';
import './Et2File/Et2FileItem';
import './Et2Filterbox/Et2Filterbox';
import './Et2HtmlArea/Et2HtmlArea';
import './Et2Iframe/Et2Iframe';
import './Et2Image/Et2Image';
import './Et2Image/Et2AppIcon';
import './Et2Avatar/Et2LAvatar';
import './Et2Link/Et2Link';
import './Et2Link/Et2LinkAdd';
import './Et2Link/Et2LinkAppSelect';
import './Et2Link/Et2LinkEntry';
import './Et2Link/Et2LinkList';
import './Et2Link/Et2LinkSearch';
import './Et2Link/Et2LinkString';
import './Et2Link/Et2LinkTo';
import './Et2Nextmatch/Et2Nextmatch';
import './Et2Nextmatch/ColumnSelection';
import './Et2Nextmatch/Headers/Header';
import './Et2Nextmatch/Headers/SortableHeader';
import './Et2Nextmatch/Headers/AccountFilterHeader';
import './Et2Nextmatch/Headers/CustomFilterHeader';
import './Et2Nextmatch/Headers/EntryHeader';
import './Et2Nextmatch/Headers/FilterHeader';
import './Et2MenuItem/Et2MenuItem';
import './Et2Select/Et2Listbox';
import './Et2Select/Et2Select';
import './Et2Select/SelectTypes';
import './Et2Select/Tag/Et2Tag';
import './Et2Select/Tag/Et2CategoryTag';
import './Et2Select/Tag/Et2CategoryBox';
import './Et2Select/Tag/Et2EmailTag';
import './Et2Select/Tag/Et2ThumbnailTag';
import './Et2Spinner/Et2Spinner';
import './Et2Styles/Et2Styles';
import './Et2Switch/Et2Switch';
import './Et2Switch/Et2SwitchIcon';
import './Et2Template/Et2Template';
import './Et2Textarea/Et2Textarea';
import './Et2Textarea/Et2TextareaReadonly';
import './Et2Textbox/Et2Textbox';
import './Et2Textbox/Et2TextboxReadonly';
import './Et2Textbox/Et2Hidden';
import './Et2Textbox/Et2Number';
import './Et2Textbox/Et2NumberReadonly';
import "./Et2Toolbar/Et2Toolbar";
import './Et2Colorpicker/Et2Colorpicker';
import './Et2Url/Et2Url';
import './Et2Url/Et2UrlReadonly';
import './Et2Url/Et2UrlEmail';
import './Et2Url/Et2UrlEmailReadonly';
import './Et2Url/Et2UrlPhone';
import './Et2Url/Et2UrlPhoneReadonly';
import './Et2Url/Et2UrlFax';
import './Et2Url/Et2UrlFaxReadonly';
import "./Layout/Et2Split/Et2Split";
import "./Layout/RowLimitedMixin";
import "./Et2Vfs/Et2VfsMime";
import "./Et2Vfs/Et2VfsPath";
import "./Et2Vfs/Et2VfsSelectButton";
import "./Et2Vfs/Et2VfsSelectDialog";
import "./Et2Vfs/Et2VfsSelectRow";
import "./Et2Vfs/Et2VfsUid";
import "./Et2Vfs/Et2VfsName";
import "./Et2Vfs/Et2VfsMode.ts";
import "./Et2Vfs/Et2VfsSize.ts";
import "./Et2Vfs/Et2VfsUpload";
import "./Validators/EgwValidationFeedback";
import "./Et2Textbox/Et2Password";
import "./Et2Textbox/Et2PasswordReadonly";
import './Et2Textbox/Et2Searchbox';
import "./Et2Tree/Et2Tree";
import "./Et2Tree/Et2TreeDropdown";


/* Include all widget classes here, we only care about them registering, not importing anything*/
import './legacy-shims/et2_widget_template';
import './et2_widget_grid';
import './et2_widget_box';
import './legacy-shims/et2_widget_hbox';
import './legacy-shims/et2_widget_button';
import './Et2Entry/Et2Entry';
import './legacy-shims/et2_widget_textbox';
import './legacy-shims/et2_widget_number';
import './legacy-shims/et2_widget_selectbox';
import './et2_widget_radiobox';
import './legacy-shims/et2_widget_date';
import './et2_widget_dialog';
import './legacy-shims/et2_widget_diff';
import './legacy-shims/et2_widget_html';
import './legacy-shims/et2_widget_taglist';
import './Et2Historylog/Et2Historylog';
import './Et2Hrule/Et2Hrule';
import './legacy-shims/et2_widget_file';
import './Et2Placeholder/Et2PlaceholderSelect';
import './Et2Placeholder/Et2PlaceholderSnippet';
import './Et2Progress/Et2Progress';
import './legacy-shims/et2_widget_selectAccount';
import './et2_widget_video';
import './Et2Audio/Et2Audio';
import './Et2Barcode/Et2Barcode';
import './Et2Script/Et2Script';
import './Et2Countdown/Et2Countdown';
import {Et2Tabs} from "./Layout/Et2Tabs/Et2Tabs";
import {Et2Dialog} from "./Et2Dialog/Et2Dialog";
import {Et2Template} from "./Et2Template/Et2Template";


/**
 * The etemplate2 class manages a certain etemplate2 instance.
 *
 * @param _container is the DOM-Node into which the DOM-Nodes of this instance
 * 	should be inserted
 * @param _menuaction is the URL to which the form data should be submitted.
 */
export class etemplate2
{
	/**
	 * List of loaded templates
	 */
	public static templates = {};
	/**
	 * List of etemplates by loaded template
	 */
	private static _byTemplate = {};


	private _etemplate_exec_id : string;

	/**
	 * Listener for window "resize" that calls resize(), added by load(), removed by clear()
	 */
	private _windowResizeHandler : ((e : Event) => void) | null = null;

	/**
	 * The server wants a skeleton (stand-in) shown while this form loads, see Etemplate::$skeleton
	 */
	public skeleton = false;

	/**
	 * The stand-in the page showed while this form loads, if this is the first etemplate2 of the page, see claimSkeleton()
	 */
	protected _skeleton : HTMLElement | null = null;
	private readonly menuaction : string;
	name : string;
	private uniqueId : void | string;
	private template_base_url : string;

	private _widgetContainer : Et2Template;
	private _DOMContainer : HTMLElement;

	private resize_timeout : number | boolean;
	private destroy_session : any;
	private close_prompt : any;
	private _skip_close_prompt : boolean;
	private app_obj : EgwApp;
	app : string;

	/**
	 * Flag indicating that all loading is done, and the etemplate is ready to be used by app.js
	 *
	 * onChange handler checks this to ignore change events before the etemplate is ready
	 */
	private ready : boolean = false;

	constructor(_container : HTMLElement, _menuaction? : string, _uniqueId? : string)
	{
		if(typeof _menuaction == "undefined")
		{
			_menuaction = "EGroupware\\Api\\Etemplate::ajax_process_content";
		}

		// Copy the given parameters
		this._DOMContainer = _container;
		this.menuaction = _menuaction;

		// Unique ID to prevent DOM collisions across multiple templates
		this.uniqueId = _uniqueId ? _uniqueId : (_container.getAttribute("id") ? _container.getAttribute("id").replace('.', '-') : '');

		/**
		 * Preset the object variable
		 */
		this._widgetContainer = null;


		// List of templates (XML) that are known, not always used.  Indexed by id.
		// We share list of templates with iframes and popups
		try
		{
			if(opener && opener.Et2Template)
			{
				Et2Template.templateCache = opener.Et2Template.templateCache;
			}
			// @ts-ignore
			else if(top.Et2Template)
			{
				// @ts-ignore
				Et2Template.templateCache = top.Et2Template.templateCache;
			}
		}
		catch(e)
		{
			// catch security exception if opener is from a different domain
			console.log('Security exception accessing etemplate2.prototype of opener or top!');
		}
		if(typeof etemplate2.templates == "undefined")
		{
			etemplate2.templates = {};
		}
	}

	/**
	 * Calls the resize event of all widgets
	 *
	 * @param {Event} e
	 */
	public resize(e)
	{
		const event = e;
		const self = this;
		let excess_height : number | boolean = false;

		// Check if the framework has an specific excess height calculation
		if(typeof window.framework != 'undefined' && typeof window.framework.get_wExcessHeight != 'undefined')
		{
			excess_height = window.framework.get_wExcessHeight(window);
		}

		//@TODO implement getaccess height for other framework and remove
		if(typeof event != 'undefined' && event.type == 'resize')
		{
			if(this.resize_timeout)
			{
				clearTimeout(<number>this.resize_timeout);
			}
			this.resize_timeout = setTimeout(function()
			{
				self.resize_timeout = false;

				// A fullscreen video or gallery has the whole screen - fitting the dialog to that
				// viewport only grows it, to shrink it back again on exit, which fires a resize too
				const fullscreen = document.fullscreenElement;
				if(fullscreen && !self._DOMContainer.contains(fullscreen))
				{
					return;
				}
				if(self._widgetContainer)
				{
					const appHeader = <HTMLElement>document.getElementById('divAppboxHeader');

					// Calculate the excess height: the space the dialog may use, less what it
					// wants.  A popup's container is pinned to the window and scrolls inside
					// itself, so its own height is no use here and its scrollHeight - which can
					// never be less than that height - reads as exactly full whether the content
					// needs 300px or 1000px.  Measuring what it would take unpinned gives a number
					// that is right in both directions, so one resize settles the dialog instead
					// of creeping a few pixels per event and never quite getting there.
					// No floor is needed for content taller than the screen: the space the window
					// offers is then less than what the content wants, so the excess can only shrink
					// the dialog, and each resizeable widget keeps its own minimum.
					excess_height = 0;
					if(egw(window).is_popup())
					{
						excess_height = self._DOMContainer.clientHeight - self._naturalHeight();
					}

					// Recalculate excess height if the appheader is shown
					if((<any>appHeader)?.checkVisibility())
					{
						excess_height -= appHeader.offsetHeight - 9;
					}

					// If we're visible, call the "resize" event of all functions which implement the
					// "IResizeable" interface
					if((<any>self.DOMContainer).checkVisibility())
					{
						self._widgetContainer.iterateOver(function(_widget)
						{
							if (typeof _widget.resize === 'function')
							{
								_widget.resize(excess_height);
							}
						}, self, et2_IResizeable);
					}
				}
			}, 100);
		}
		// Initial resize needs to be resized immediately (for instance for nextmatch resize)
		else if(this._widgetContainer)
		{
			// Call the "resize" event of all functions which implement the
			// "IResizeable" interface
			this._widgetContainer.iterateOver(function(_widget)
			{
				_widget.resize(excess_height);
			}, this, et2_IResizeable);
		}
	};

	/**
	 * How tall the template would be if it were free to size to its content
	 *
	 * In a popup the container is pinned to the window height and scrolls inside itself, which
	 * hides both how much room is left over and how far the content overflows.  Briefly letting
	 * it size to its content gives the real number; the reading is taken and the pin put back
	 * before anything is painted, so nothing flickers.
	 *
	 * @return {number} height in pixels the content wants
	 */
	private _naturalHeight() : number
	{
		const container = this._DOMContainer;
		const height = container.style.height;
		const priority = container.style.getPropertyPriority("height");

		container.style.setProperty("height", "auto", "important");
		const natural = container.scrollHeight;
		if(height)
		{
			container.style.setProperty("height", height, priority);
		}
		else
		{
			container.style.removeProperty("height");
		}
		return natural;
	}

	/**
	 * Clears the current instance.
	 * @param _keep_app_object keep app object
	 * @param _keep_session keep server-side et2 session eg. for vfs-select
	 */
	public clear(_keep_app_object? : boolean, _keep_session? : boolean)
	{
		this.DOMContainer.dispatchEvent(new Event("clear", {bubbles: true}));

		// Clear any messages if this is a popup
		document.body.querySelectorAll(".isPopup sl-alert").forEach(m => m.hide());

		// Remove the window resize handler
		if(this._windowResizeHandler)
		{
			window.removeEventListener("resize", this._windowResizeHandler);
			this._windowResizeHandler = null;
		}

		// call our destroy_session handler, if it is not already unbind, and unbind it after
		if(this.destroy_session)
		{
			if(!_keep_session)
			{
				this.destroy_session();
			}
			this.unbind_unload();
		}
		if(this._widgetContainer != null)
		{
			// Un-register handler
			this._widgetContainer.egw().unregisterJSONPlugin(this.handle_assign, this, 'assign');

			// Unreference from any app objects
			for(const app of EgwApp)
			{
				if(app.et2 == this.widgetContainer)
				{
					app.et2 = null;
				}
			}
			this._widgetContainer.destroy();
			this._widgetContainer = null;
		}
		while(this.DOMContainer.lastChild) this.DOMContainer.lastChild.remove();

		// Remove self from the index
		for(const name in etemplate2._byTemplate)
		{
			const list = etemplate2._byTemplate[name];
			for(let i = list.length - 1; i >= 0; i--)
			{
				if(list[i] === this)
				{
					list.splice(i, 1);
				}
			}
		}

		// If using a private app object, remove all of them
		if(!_keep_app_object && this.app_obj !== window.app)
		{
			for(const app_name in this.app_obj)
			{
				if(this.app_obj[app_name] instanceof EgwApp)
				{
					this.app_obj[app_name].destroy(this.app_obj);
				}
			}
		}
	}

	get widgetContainer() : Et2Template
	{
		return this._widgetContainer;
	}

	get DOMContainer() : HTMLElement
	{
		return this._DOMContainer;
	}

	get etemplate_exec_id() : string
	{
		return this._etemplate_exec_id;
	}

	get isReady() : boolean
	{
		return this.ready;
	}

	/**
	 * Creates an associative array containing the data array managers for each part
	 * of the associative data array. A part is something like "content", "readonlys"
	 * or "sel_options".
	 *
	 * @param {object} _data object with values for attributes content, sel_options, readonlys, modifications
	 */
	private _createArrayManagers(_data)
	{
		if(typeof _data == "undefined")
		{
			_data = {};
		}

		// Create all neccessary _data entries
		const neededEntries = ["content", "sel_options", "readonlys", "modifications",
			"validation_errors"];
		for(let i = 0; i < neededEntries.length; i++)
		{
			if(typeof _data[neededEntries[i]] == "undefined" || !_data[neededEntries[i]])
			{
				egw.debug("log", "Created not passed entry '" + neededEntries[i] +
					"' in data array.");
				_data[neededEntries[i]] = {};
			}
		}

		const result = {};

		// Create an array manager object for each part of the _data array.
		for(const key in _data)
		{
			switch(key)
			{
				case "etemplate_exec_id":	// already processed
				case "app_header":
					break;
				case "readonlys":
					result[key] = new et2_readonlysArrayMgr(_data[key]);
					result[key].perspectiveData.owner = this._widgetContainer;
					break;
				default:
					result[key] = new et2_arrayMgr(_data[key]);
					result[key].perspectiveData.owner = this._widgetContainer;
			}
		}

		return result;
	}

	/**
	 * Bind our unload handler to notify server that eT session/request no longer needed
	 *
	 * We only bind, if we have an etemplate_exec_id: not the case for pure client-side
	 * calls, eg. via et2_dialog.
	 */
	bind_unload()
	{
		// Prompt user to save for dirty popups
		if(window !== egw_topWindow() && !this.close_prompt)
		{
			this.close_prompt = this._close_changed_prompt.bind(this);
			window.addEventListener("beforeunload", this.close_prompt);
		}
		else if (window == egw_topWindow())
		{
			window.addEventListener("beforeunload", this.destroy_session);
		}
		if(this._etemplate_exec_id)
		{
			this.destroy_session = (ev) =>
			{
				// need to use async === "keepalive" to run via beforeunload
				egw.json("EGroupware\\Api\\Etemplate::ajax_destroy_session",
					[this._etemplate_exec_id], null, null, "keepalive").sendRequest();
			};

			window.addEventListener("pagehide", this.destroy_session);
		}
		// If in a popup, remove the associated helper iframe when the popup closes
		if(window !== egw_topWindow())
		{
			const iframe = this.DOMContainer.parentNode?.querySelector("[name='egw_iframe_autocomplete_helper']");
			if(iframe)
			{
				window.addEventListener("pagehide", () =>
				{
					// Clean up the iframe
					iframe.remove();
				}, {once: true});
			}
		}
	}

	private _close_changed_prompt(e : BeforeUnloadEvent)
	{
		if(this._skip_close_prompt || !this.isDirty())
		{
			this.clear();
			return;
		}

		// Cancel the event
		e.preventDefault(); // If you prevent default behavior in Mozilla Firefox prompt will always be shown

		// Chrome requires returnValue to be set
		e.returnValue = '';
		return "";
	}

	public skip_close_prompt(skip = true)
	{
		this._skip_close_prompt = skip;
	}

	/**
	 * Unbind our unload handler
	 */
	unbind_unload()
	{
		window.removeEventListener("beforeunload", this.destroy_session);
		window.removeEventListener("pagehide", this.destroy_session);
		window.removeEventListener("beforeunload", this.close_prompt);
		if(window.onbeforeunload === this.destroy_session)
		{
			window.onbeforeunload = null;
		}
		else
		{
			const onbeforeunload = window.onbeforeunload;
			window.onbeforeunload = null;
			// bind unload handler again (can NOT do it direct, as this would be quick enough to be still triggered!)
			window.setTimeout(function()
			{
				window.onbeforeunload = onbeforeunload;
			}, 100);
		}
		delete this.destroy_session;
	}

	/**
	 * Download a URL not triggering our unload handler and therefore destroying our et2 request
	 *
	 * We use a new anchor element to avoid not destroying other etemplates as well, which
	 * is what happens if we use window.location
	 *
	 * @param {string} _url
	 */
	download(_url)
	{
		//Firefox on mobile (especially on iPhone) does not use the download attribute
		//on a programmatically clicked <a> Element correctly and destroys the egw session
		// so we open it in a new tab
		// that tab instantly closes after download is done, Firefox might display the downloaded file afterward but in a new tab
		// so at least the egw tab is not destroyed
		if(egwIsMobile() && /Firefox|FxiOS/.test(navigator.userAgent)){
			window.open(_url,"_blank","noopener");
			return;
		}
		const a = document.createElement('a');
		a.href = _url;
		a.download = 'download';

		// Programmatically trigger a click on the anchor element
		a.click();
	}

	/**
	 * Loads the template from the given URL and sets the data object
	 *
	 * @param {string} _name name of template
	 * @param {string} _url url to load template
	 * @param {object} _data object with attributes content, langRequire, etemplate_exec_id, ...
	 * @param {function} _callback called after template is loaded
	 * @param {object} _app local app object
	 * @param {boolean} _no_et2_ready true: do not send et2_ready, used by et2_dialog to not overwrite app.js et2 object
	 * @param {string} _open_target flag of string to distinguish between tab target and normal app object
	 * @return Promise
	 */
	async load(_name, _url, _data, _callback?, _app?, _no_et2_ready?, _open_target?)
	{
		if(egw.debug_level() >= 4)
		{
			window.performance.mark("mark_et2_load_" + _name + "_start");
		}
		this.ready = false;
		let app = _app || window.app;
		this.name = _name;	// store top-level template name to have it available in widgets
		// store template base url, in case initial template is loaded via webdav, to use that for further loads too
		// need to split off domain first, as it could contain app-name part of template eg. stylite.report.xet and https://my.stylite.de/egw/...
		if(_url && _url[0] != '/')
		{
			this.template_base_url = _url.match(/https?:\/\/[^/]+/).shift();
			_url = _url.split(this.template_base_url)[1];
		}
		else
		{
			this.template_base_url = '';
		}
		this.template_base_url += _url.split(_name.split('.').shift())[0];

		egw().debug("info", "Loaded data", _data);
		const currentapp = this.app = _data.currentapp || egw().app_name();
		const appname = _name.split('.')[0];
		// if no app object provided and template app is not currentapp (eg. infolog CRM view)
		// create private app object / closure with just classes / prototypes
		if(!_app && appname && appname != currentapp || _open_target)
		{
			app = {classes: window.app.classes};
		}
		// remember used app object, to eg. use: onchange="widget.getInstanceMgr().app_object[app].callback()"
		this.app_obj = app;

		// extract $content['msg'] and call egw.message() with it
		const msg = _data.content.msg;
		if(typeof msg != 'undefined')
		{
			egw(window).message(msg);
			delete _data.content.msg;
		}

		// Register a handler for AJAX responses
		egw(currentapp, window).registerJSONPlugin(this.handle_assign, this, 'assign');

		if(egw.debug_level() >= 3)
		{
			if(console.groupCollapsed)
			{
				egw.window.console.groupCollapsed("Loading %s into ", _name, '#' + this._DOMContainer.id);
			}
		}
		// Timing & profiling on debug level 'log' (4)
		if(egw.debug_level() >= 4)
		{
			if(console.time)
			{
				console.time(_name);
			}
			if(console.profile)
			{
				console.profile(_name);
			}
			var start_time = (new Date).getTime();
		}

		// require necessary translations from server AND the app.js file, if not already loaded
		let promisses = [window.egw_ready];	// to wait for legacy-loaded JS
		if(Array.isArray(_data.langRequire))
		{
			promisses.push(egw(currentapp, window).langRequire(window, _data.langRequire));
		}
		if(appname && typeof app[appname] !== "object")
		{
			/*
			Don't have the app.ts code - load it here and delay load until its ready
						promisses.push(import(egw.webserverUrl + "/" + appname + "/js/app.min.js?" + ((new Date).valueOf() / 86400 | 0).toString())
							.then(() =>
							{
								if(typeof app.classes[appname] === "undefined")
								{
									throw new Error("app.classes." + appname + " not found!");
								}
							}));
			*/

		}
		return Promise.all(promisses).catch((err) =>
		{
			console.log("et2.load(): error loading lang-files and app.js: " + err.message);
		}).then(() =>
		{
			this.clear();

			// Initialize application js
			let app_callback = null;
			// Only initialize once
			// new app class with constructor function in app.classes[appname]
			if(typeof app[appname] !== 'object' && typeof app.classes[appname] == 'function')
			{
				app[appname] = new app.classes[appname]();
			}
			else if(appname && typeof app[appname] !== "object")
			{
				// Only apps rollup actually built have a /$appname/js/app.min.js entry in the
				// manifest - a template loaded standalone (eg. et2_dialog's nm_column_selection.xet,
				// whose bare id has no "<app>." prefix at all) derives an `appname` that was never
				// going to own a JS object in the first place. Without this check, the warning/reload
				// message below fired on every single "Select columns" dialog use in any app (found
				// live 2026-09-14) - same false-positive class, and same fix, as applyFunc()'s
				// equivalent check (egw_json.ts).
				if(typeof (<any>window).egw_manifest?.['/' + appname + '/js/app.min.js'] === "undefined")
				{
					egw.debug("log", "app." + appname + " has no rollup entry, not attempting to load it");
				}
				else
				{
					egw.debug("warn", "Did not load '%s' JS object", appname);
					// app.classes[appname] missing here almost always means that app's own JS chunk
					// failed to load because of a mid-session rebuild (ticket #124112) - every
					// legacy inline onclick="app.<appname>...." handler in that app's templates is
					// about to throw a confusing "Cannot read properties of undefined" with no
					// indication why, so tell the user up front instead of leaving them guessing.
					// Skip a 2nd reload prompt if egw_import already put one up for this document
					// (ticket #124112: green+red messages stacking).
					if(!(<any>window).egw_import?.updateAvailableNotified)
					{
						egw(window).message(egw.lang('Please reload the EGroupware desktop (F5 / Cmd+r).'), 'error');
					}
				}
			}
			// If etemplate current app does not match app owning the template,
			// initialize the current app too
			if(typeof app[this.app] !== 'object' && typeof app.classes[this.app] == 'function')
			{
				app[this.app] = new app.classes[this.app]();
			}
			if(typeof app[appname] == "object")
			{
				app_callback = function(_et2, _name)
				{
					app[appname].et2_ready(_et2, _name);
				};
			}


			if(egw.debug_level() >= 4)
			{
				window.performance.mark("mark_et2_load_" + _name + "_template_start");
			}
			// Create the basic widget container and attach it to the DOM
			this._widgetContainer = new Et2Template(egw(currentapp, egw.elemWindow(this._DOMContainer)));
			this._widgetContainer.setInstanceManager(this);
			this._widgetContainer.template = this.name;
			// The server says whether this form shows a skeleton while it loads: in the data, or by having put one
			// in the page (a form that is built client-side, eg. mail compose, has no data of that kind)
			this._skeleton = etemplate2.claimSkeleton(this._DOMContainer.ownerDocument);
			this.skeleton = _data?.skeleton ?? !!this._skeleton;
			this._widgetContainer.skeleton = this.skeleton;
			if(_url)
			{
				this._widgetContainer.url = _url;
			}
			// Set array managers first, or errors will happen
			this._widgetContainer.setArrayMgrs(this._createArrayManagers(_data));
			// Template starts loading when added
			this.DOMContainer.append(this._widgetContainer);

			// store the id to submit it back to server
			if(_data)
			{
				this._etemplate_exec_id = _data.etemplate_exec_id;
				// set app_header
				if(typeof _data.app_header == 'string')
				{
					// @ts-ignore
					window.egw_app_header(_data.app_header);
				}
				// bind our unload handler
				this.bind_unload();
			}

			const _load = function()
			{
				// Add into indexed list - do this before, so anything looking can find it,
				// even if it's not loaded
				if(typeof etemplate2._byTemplate[_name] == "undefined")
				{
					etemplate2._byTemplate[_name] = [];
				}
				etemplate2._byTemplate[_name].push(this);

				// Connect to the window resize event, replacing the handler of an earlier load()
				if(this._windowResizeHandler)
				{
					window.removeEventListener("resize", this._windowResizeHandler);
				}
				this._windowResizeHandler = (e : Event) => this.resize(e);
				window.addEventListener("resize", this._windowResizeHandler);

				if(egw.debug_level() >= 3 && console.groupEnd)
				{
					if(console.timeStamp)
					{
						console.timeStamp("loading finished, waiting for deferred");
					}
					if(egw.debug_level() >= 4)
					{
						window.performance.mark("mark_et2_load_" + _name + "_template_finished");
						window.performance.measure("etemplate2.load(" + this.name + ") template", "mark_et2_load_" + _name + "_template_start", "mark_et2_load_" + _name + "_template_finished");
					}
					egw.window.console.groupEnd();
				}

				// Wait for everything to be loaded, then finish it up.  Use timeout to give anything else a chance
				// to run.
				setTimeout(() =>
				{
					this._widgetContainer.updateComplete.then(async() =>
					{
						// Clear dirty now that it's all loaded
						this.resetDirty();
						egw.debug("log", "Finished loading %s, triggering load event", _name);

						if(typeof window.framework != 'undefined' && typeof window.framework.et2_loadingFinished != 'undefined')
						{
							//Call loading finished method of the framework with local window
							window.framework.et2_loadingFinished(egw(window).window);
						}
						// Trigger the "resize" event
						this.resize();

						// Automatically set focus to first visible input for popups - is_popup()
						// alone is not reliable enough here: found live (ticket #124961) that a
						// meeting-request e-mail's calendar.calendar_uiforms::meeting() render,
						// loaded into an ordinary nested <iframe> inside the mail preview pane
						// (never a real, detached window), still reports is_popup() === true - its
						// own window.opener ends up set even though it's plainly NOT its own
						// window.top. A genuine popup always IS its own top-level browsing context,
						// so requiring that too excludes any such nested/embedded case regardless of
						// why its is_popup() misfires, without touching real popups at all. Without
						// this, the comment field's auto-focus stole keyboard focus from the mail
						// list, breaking arrow-key navigation between messages the moment a
						// meeting-request preview loaded.
						const ownWindow = this._DOMContainer.ownerDocument.defaultView;
						const explicitAutofocus : HTMLElement = this._DOMContainer.querySelector('[autofocus]');
						explicitAutofocus?.focus();
						if(ownWindow === ownWindow.top && this._widgetContainer.egw().is_popup() && !explicitAutofocus)
						{
							this.focusOnFirstInput();
						}
						// Move top level slotted components out so they can get slotted
						await this._moveSlotted();

						// Now etemplate is ready for others to interact with (eg: app.js)
						this.ready = true;
						if(egw.debug_level() >= 4)
						{
							window.performance.mark("mark_et2_load_" + _name + "_ready");
						}


						// Tell others about it
						if(typeof _callback == "function")
						{
							_callback.call(window, this, _name);
						}
						if(app_callback && _callback != app_callback && !_no_et2_ready)
						{
							app_callback.call(window, this, _name);
						}
						if(appname && appname != this.app && typeof app[this.app] == "object" && !_no_et2_ready)
						{
							// Loaded a template from a different application?
							// Let the application that loaded it know too
							app[this.app].et2_ready(this, this.name);
						}

						// The stand-in a popup shows while the form loads (Framework::skeleton()) is no longer needed
						etemplate2.releaseSkeleton(this._skeleton);

						// Dispatch an event that will bubble through shadow DOM boundary (pass through custom elements)
						this._DOMContainer.dispatchEvent(new CustomEvent('load', {
							bubbles: true,
							composed: true,
							detail: this
						}));

						// Profiling
						if(egw.debug_level() >= 4)
						{
							window.performance.mark("mark_et2_load_" + _name + "_end");
							window.performance.measure("etemplate2 " + this.name + " load", "mark_et2_load_" + _name + "_start", "mark_et2_load_" + _name + "_end");
						}
					});
				});
			};

			// Load & process
			_load.apply(this, []);
		}).then(async() => await this._widgetContainer.updateComplete);
	}

	public focusOnFirstInput()
	{
		const input = <HTMLInputElement | undefined>Array.from(
			<NodeListOf<HTMLElement>>this.DOMContainer.querySelectorAll('input,et2-textbox,et2-select-email')
		).find(element =>
			(<any>element).checkVisibility() &&
			// Date fields open the calendar popup on focus
			!element.classList.contains('et2_date') &&
			// Skip inputs that are out of tab ordering
			(!element.getAttribute('tabindex') || parseInt(element.getAttribute('tabindex')) >= 0)
		);

		// mobile device, focus only if the field is empty (usually means new entry)
		// should focus always for non-mobile one
		if(input && (egwIsMobile() && input.value == "" || !egwIsMobile()))
		{
			input.focus();
		}
	}

	/**
	 * Check if template contains any dirty (unsaved) content
	 *
	 * @returns {Boolean}
	 */
	public isDirty()
	{
		let dirty = false;
		this._widgetContainer?.iterateOver(function(_widget)
		{
			if(_widget.isDirty && _widget.isDirty())
			{
				console.info(_widget.id + " is dirty", _widget);
				dirty = true;
			}
		}, this);

		return dirty;
	}

	/**
	 * Clear dirty (unsaved) state on every input widget in this template
	 *
	 * load() already calls this once itself, right after the initial template load finishes -
	 * that's why server-rendered initial content is never mistaken for a user edit. Anything that
	 * fills in values programmatically *after* that point (eg. a client-side bootstrap step
	 * populating widgets from an API response, doc/ai/projects/mail-compose-jmap-migration.md's
	 * Step 4 reply prefill) needs to call this again itself for the same reason - a plain
	 * set_value() looks exactly like a real user edit to the dirty tracker either way.
	 */
	public resetDirty()
	{
		this.widgetContainer?.iterateOver((_widget) =>
		{
			_widget.resetDirty();
		}, this, et2_IInput);
	}

	/**
	 * Submit the et2_container form to a blank iframe in order to activate browser autocomplete
	 */
	autocomplete_fixer()
	{
		const self = this;
		const form = self._DOMContainer;

		// Safari always do the autofill for password field regardless of autocomplete = off
		// and since there's no other way to switch the autocomplete of, we should switch the
		// form autocomplete off (e.g. compose dialog, attachment password field)
		if(navigator.userAgent.match(/safari/i) && !navigator.userAgent.match(/chrome/i)
			&& document.querySelector('input[type="password"]'))
		{
			return;
		}

		if(form)
		{
			// Stop submit propagation in order to not fire other possible submit events
			form.onsubmit = function(e)
			{
				e.stopPropagation();
				// Avoid blank popup
				e.preventDefault();
			};

			// Firefox give a security warning when transmitting to "about:blank" from a https site
			// we work around that by giving existing etemplate/empty.html url
			// Safari shows same warning, thought Chrome userAgent also includes Safari
			if(navigator.userAgent.match(/(firefox|safari|iceweasel)/i) && !navigator.userAgent.match(/chrome/i))
			{
				form.setAttribute('action', egw.webserverUrl + '/api/templates/default/empty.html');
				form.setAttribute('method', 'post');
			}
			// need to dispatch submit because submit() would not trigger onsubmit event
			// since the submit does not get fired directly via user interaction.
			form.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
		}
	}

	private _set_button(button, values)
	{
		if(typeof button == 'string')
		{
			button = this._widgetContainer.getWidgetById(button);
		}
		// Button parameter used for submit buttons in datagrid
		// TODO: This should probably go in nextmatch's getValues(), along with selected rows somehow.
		// I'm just not sure how.
		if(button && !values.button)
		{
			let i;
			values.button = {};
			const path = button.getPath();
			let target = values;
			for(i = 0; i < path.length; i++)
			{
				if(!values[path[i]])
				{
					values[path[i]] = {};
				}
				target = values[path[i]];
			}
			if(target != values || button.id.indexOf('[') != -1 && path.length == 0)
			{
				let indexes = button.id.split('[');
				if(indexes.length > 1)
				{
					indexes = [indexes.shift(), indexes.join('[')];
					indexes[1] = indexes[1].substring(0, indexes[1].length - 1);
					const children = indexes[1].split('][');
					if(children.length)
					{
						indexes = [indexes[0], ...children];
					}
				}
				let idx = '';
				for(i = 0; i < indexes.length; i++)
				{
					idx = indexes[i];
					if(!target[idx] || target[idx]['$row_cont'])
					{
						target[idx] = i < indexes.length - 1 ? {} : true;
					}
					target = target[idx];
				}
			}
			else if(typeof values.button == 'undefined' || Object.keys(values.button ?? {}).length === 0)
			{
				delete values.button;
				values[button.id] = true;
			}
		}
	}

	/**
	 * Move top-level widgets with 'slot' attribute out of the etemplate into the parent so they can be slotted
	 * into the framework
	 *
	 * @private
	 */
	private _moveSlotted() : Promise<void>
	{
		const slottedWidgets : Et2Widget[] = Array.from(this._widgetContainer.querySelectorAll(":scope > [slot]")) ?? []
		const slotWidgets = async() =>
		{
			try
			{
				slottedWidgets.forEach(node => {this._DOMContainer.parentNode.appendChild(node);});

				// We just reconnected some widgets so they may need a chance to re-render
				// @ts-ignore
				await Promise.all(slottedWidgets.map(node => {return node.updateComplete ?? new Promise.resolve();}));
			}
			catch(e)
			{
				egw.debug("error", "Error moving slotted widgets: " + e.message, this._DOMContainer);
				throw e;
			}
		}
		return new Promise((resolve) =>
		{
			// Already in the DOM, we can move them immediately
			if(slottedWidgets.length == 0 || document.contains(this._DOMContainer) || this._DOMContainer.parentNode)
			{
				return resolve(slotWidgets());
			}

			// DOMContainer is not in the DOM, we won't be able to find its parents
			const observer = new MutationObserver((mutations, ob) =>
			{
				if(document.contains(this._DOMContainer))
				{
					ob.disconnect();
					return resolve(slotWidgets());
				}
			});
			observer.observe(document, {childList: true, subtree: true});
		});
	}

	/**
	 * Check if there is an invalid widget / all widgets are valid
	 *
	 * @param container
	 * @param values
	 * @return Promise<et2_widget>|Promise<Et2Widget>|null
	 */
	async isInvalid(container : et2_container | undefined, values : object | undefined) : Promise<et2_ISubmitListener> | null
	{
		if(typeof container === 'undefined')
		{
			container = this._widgetContainer;
		}
		if(typeof values === 'undefined')
		{
			values = this.getValues(container);
		}
		let invalid = [];
		container.iterateOver(function(_widget)
		{
			let submit = _widget.submit(values);
			if(submit === false)
			{
				invalid.push(_widget);
			}
			else if(submit instanceof Promise)
			{
				invalid.push(submit.then(function(ok)
				{
					return ok ? false : this;
				}.bind(_widget)));
			}
		}, this, et2_ISubmitListener);

		return Promise.all(invalid);
	}

	/**
	 * Submit form via ajax
	 *
	 * @param {(et2_button|string)} button button widget or string with id
	 * @param {boolean|string} async true: do an asynchronous submit, string: spinner message (please wait...)
	 * default is asynchronous with message
	 * @param {boolean} no_validation - Do not do individual widget validation, just submit their current values
	 * @param {et2_widget|undefined} _container container to submit, default whole template
	 * @return {boolean} true if submit was send, false if eg. validation stoped submit
	 */
	submit(button?, async?, no_validation?, _container?)
	{
		const api = this._widgetContainer.egw();

		if(typeof no_validation == 'undefined')
		{
			no_validation = false;
		}
		const container = _container || this._widgetContainer;

		// Get the form values
		const values = this.getValues(container);

		const doSubmit = () =>
		{
			if(typeof async == 'undefined' || typeof async == 'string')
			{
				api.loading_prompt('et2_submit_spinner', true, api.lang(typeof async == 'string' ? async : 'Please wait...'));
				async = true;
			}
			if(button)
			{
				this._set_button(button, values);
			}

			// Create the request object
			if(this.menuaction)
			{

				//Autocomplete
				this.autocomplete_fixer();

				// unbind our session-destroy handler, as we are submitting
				this.unbind_unload();


				const request = api.json(this.menuaction, [this._etemplate_exec_id, values, no_validation], function()
				{
					api.loading_prompt('et2_submit_spinner', false);
				}, this, async);
				const request_promise = request.sendRequest();

				// Set up timeout for 30 seconds
				let warning_message = null;
				const timeout_id = window.setTimeout(() =>
				{
					// Do not abort request, it might still come
					api.debug("warn", "Request '" + this.menuaction + "' timeout")
					warning_message = api.message(api.lang("No response from server: your data is probably NOT saved"), "warning");
					api.loading_prompt('et2_submit_spinner', false);
				}, 30000);

				// Cancel timeout
				request_promise.then(() =>
				{
					// Responded  * and response processed *
					clearTimeout(timeout_id);
					if(warning_message)
					{
						warning_message.then((message) => message?.close());
					}
				});
			}
			else
			{
				this._widgetContainer.egw().debug("warn", "Missing menuaction for submit.  Values: ", values);
			}
		}

		// Trigger the submit event
		let canSubmit = true;
		let invalid = null;
		if(!no_validation)
		{
			canSubmit = !(invalid = this.isInvalid(container, values));

			invalid?.then((widgets) =>
			{
				let invalid_widgets = widgets.filter((widget) => widget);

				if(invalid_widgets.length && !(invalid_widgets[0] instanceof et2_widget))
				{
					etemplate2.showWidget(invalid_widgets[0]);
				}
				else
				{
					doSubmit();
				}
			});
		}
		else
		{
			doSubmit();
		}
		return canSubmit;
	}

	/**
	 * Does a full form post submit necessary for downloads
	 *
	 * Only use this one if you need it, use the ajax submit() instead.
	 * It ensures eT2 session continues to exist on server by unbinding unload handler and rebinding it.
	 *
	 * @param {(et2_button|string)} button button widget or string with id
	 */
	postSubmit(button)
	{
		// Get the form values
		const values = this.getValues(this._widgetContainer);

		// Trigger the submit event
		let canSubmit = true;
		this._widgetContainer.iterateOver(function(_widget)
		{
			if(_widget.submit(values) === false)
			{
				canSubmit = false;
			}
		}, this, et2_ISubmitListener);

		if(canSubmit)
		{
			if(button)
			{
				this._set_button(button, values);
			}

			// unbind our session-destroy handler, as we are submitting
			this.unbind_unload();

			const form = document.createElement("form");
			form.id = 'form';
			form.setAttribute('action', egw().webserverUrl + "/index.php?menuaction=" +
				this._widgetContainer.egw().getAppName() + ".EGroupware\\Api\\Etemplate.process_exec&cd=popup");
			form.setAttribute('method', 'POST');

			const etemplate_id = document.createElement("input");
			etemplate_id.type = "hidden";
			etemplate_id.name = 'etemplate_exec_id';
			etemplate_id.value = this._etemplate_exec_id;
			form.append(etemplate_id);

			const input = document.createElement("input");
			input.type = "hidden";
			input.name = 'value';
			input.value = egw().jsonEncode(values);
			form.append(input);
			document.body.append(form);
			form.requestSubmit();

			// bind unload handler again (can NOT do it direct, as this would be quick enough to be still triggered!)
			window.setTimeout(() => this.bind_unload(), 100);
		}
	}

	/**
	 * Fetches all input element values and returns them in an associative
	 * array. Widgets which introduce namespacing can use the internal _target
	 * parameter to add another layer.
	 *
	 * @param {et2_widget} _root widget to start iterating
	 * @param {boolean} skip_reset_dirty true: do NOT reset dirty status
	 */
	getValues(_root : et2_widget, skip_reset_dirty : boolean)
	{
		const result = {};

		// Iterate over the widget tree
		_root.iterateOver(function(_widget)
		{
			// The widget must have an id to be included in the values array
			if(_widget.id === undefined || _widget.id === "")
			{
				return;
			}

			// Get the path to the node we have to store the value at
			let path = _widget.getPath();

			// check if id contains a hierachical name, eg. "button[save]"
			let id = _widget.id || "";
			let indexes = id?.split('[');
			if(indexes?.length > 1)
			{
				indexes = [indexes.shift(), indexes.join('[')];
				indexes[1] = indexes[1].substring(0, indexes[1].length - 1);
				const children = indexes[1].split('][');
				if(children.length)
				{
					indexes = [indexes[0], ...children];
				}
				path = path.concat(indexes);
				// Take the last one as the ID
				id = path.pop();
			}

			// Set the _target variable to that node
			let _target = result;
			for(var i = 0; i < path.length; i++)
			{
				// Create a new object for not-existing path nodes
				if(typeof _target[path[i]] === 'undefined')
				{
					_target[path[i]] = {};
				}

				// Check whether the path node is really an object
				if(typeof _target[path[i]] === 'object')
				{
					_target = _target[path[i]];
				}
				else
				{
					egw.debug("error", "ID collision while writing at path " +
						"node '" + path[i] + "'");
				}
			}

			// Handle arrays, eg radio[]
			if(id === "")
			{
				id = typeof _target == "undefined" ? 0 : Object.keys(_target).length;
			}

			const value = _widget.getValue(true);	// true: let widget know getValue() / submit is calling it

			// Check whether the entry is really undefined
			if(typeof _target[id] != "undefined" && (typeof _target[id] != 'object' || typeof value != 'object'))
			{
				egw.debug("warn", _widget, "Overwriting value of '" + _widget.id +
					"', id exists twice!");
			}

			// Store the value of the widget and reset its dirty flag
			if(value !== null)
			{
				// Merge, if possible (link widget)
				if(typeof _target[id] == 'object' && typeof value == 'object')
				{
					// value's undefined properties do not overwrite those already there
					const merged = {..._target[id]};
					for(const key in value)
					{
						if(value[key] !== undefined)
						{
							merged[key] = value[key];
						}
					}
					_target[id] = merged;
				}
				else
				{
					_target[id] = value;
				}
			}
			else if(Object.keys(_target ?? {}).length === 0)
			{
				// Avoid sending back empty sub-arrays
				_target = result;
				for(var i = 0; i < path.length - 1; i++)
				{
					_target = _target[path[i]];
				}
				delete _target[path[path.length - 1]];
			}
			if (!skip_reset_dirty)
			{
				_widget.resetDirty();
			}

		}, this, et2_IInput);

		egw().debug("log", "Value", result);
		return result;
	}

	/**
	 * "Intelligently" refresh the template based on the given ID
	 *
	 * Rather than blindly re-load the entire template, we try to be a little smarter about it.
	 * If there's a message provided, we try to find where it goes and set it directly.  Then
	 * we look for a nextmatch widget, and tell it to refresh its data based on that ID.
	 *
	 * @see egw_message.refresh()
	 *
	 * @param {string} msg message to try to display.  eg: "Entry added" (not used anymore, handeled by egw_refresh and egw_message)
	 * @param {string} app app-name
	 * @param {(string|null)} id application specific entry ID to try to refresh
	 * @param {(string|null)} type type of change.  One of 'update','edit', 'delete', 'add' or null
	 * @return {boolean} true if nextmatch found and refreshed, false if not
	 */
	refresh(msg, app, id, type)
	{
		// msg, app;	// unused but required by function signature
		let refresh_done = false;

		// Refresh nextmatches
		this._widgetContainer.querySelectorAll('et2-nextmatch').forEach((nm) =>
		{
			nm.refresh(id, type);
			refresh_done = true;
		});

		return refresh_done;
	}

	/**
	 * "Intelligently" refresh a given app
	 *
	 * @see egw_message.refresh()
	 *
	 * @param {string} _msg message to try to display.  eg: "Entry added" (not used anymore, handeled by egw_refresh and egw_message)
	 * @param {string} _app app-name
	 * @param {(string|null)} _id application specific entry ID to try to refresh
	 * @param {(string|null)} _type type of change.  One of 'update','edit', 'delete', 'add' or null
	 * @return {boolean} true if nextmatch found and refreshed, false if not
	 */
	static app_refresh(_msg, _app, _id, _type)
	{
		let refresh_done = false;
		let app = _app.split('-');
		const et2 = etemplate2.getByApplication(app[0]);
		for(let i = 0; i < et2.length; i++)
		{
			if(app[1])
			{
				if(et2[i]['uniqueId'].match(_app))
				{
					refresh_done = et2[i].refresh(_msg, app[0], _id, _type) || refresh_done;
					break;
				}
			}
			else
			{
				refresh_done = et2[i].refresh(_msg, app[0], _id, _type) || refresh_done;
			}
		}
		return refresh_done;
	}

	/**
	 * "Intelligently" print a given etemplate
	 *
	 * Mostly, we let the nextmatch change how many rows it's showing, so you don't
	 * get just one printed page.
	 *
	 * @return {Deferred[]} A list of Deferred objects that must complete before
	 *  actual printing can begin.
	 */
	public print()
	{
		// Sometimes changes take time
		const deferred = [];

		// Skip hidden etemplates
		if(!(<any>this._DOMContainer).checkVisibility())
		{
			return [];
		}

		// Allow any widget to change for printing
		this._widgetContainer.iterateOver(function(_widget)
		{
			// Skip widgets from a different etemplate (home)
			if(_widget.getInstanceManager() != this)
			{
				return;
			}

			// Skip hidden widgets
			if(!((<any>_widget.getDOMNode())?.checkVisibility() ?? false))
			{
				return;
			}

			const result = _widget.beforePrint();
			if(typeof result == "object")
			{
				deferred.push(result);
			}
		}, this, et2_IPrint);

		return deferred;
	}


	// Some static things to make getting into widget context a little easier //


	/**
	 * Get a list of etemplate2 objects that loaded the given template name
	 *
	 * @param template String Name of the template that was loaded
	 *
	 * @return Array list of etemplate2 that have that template
	 */

	public static getByTemplate(template) : etemplate2[]
	{
		if(typeof etemplate2._byTemplate[template] != "undefined")
		{
			return etemplate2._byTemplate[template];
		}
		else
		{
			// Return empty array so you can always iterate over results
			return [];
		}
	}

	/**
	 * Get a list of etemplate2 objects that are associated with the given application
	 *
	 * "Associated" is determined by the first part of the template
	 *
	 * @param {string} app app-name
	 * @return {etemplate2[]} list of etemplate2 that have that app as the first part of their loaded template
	 */
	public static getByApplication(app) : etemplate2[]
	{
		let list = [];
		for(let name in etemplate2._byTemplate)
		{
			if(name.indexOf(app + ".") == 0)
			{
				list = list.concat(etemplate2._byTemplate[name]);
			}
		}
		return list;
	}

	/**
	 * Get all etemplate2 objects with the given etemplate_exec_id
	 *
	 * @param {string} exec_id name of server-side eTemplate session
	 * @returns {etemplate2[]}
	 */
	public static getByEtemplateExecId(exec_id) : etemplate2[]
	{
		const list = [];
		for(let name in etemplate2._byTemplate)
		{
			for(let i = 0; i < etemplate2._byTemplate[name].length; i++)
			{
				const et = etemplate2._byTemplate[name][i];

				if(et._etemplate_exec_id === exec_id)
				{
					list.push(et);
				}
			}
		}
		return list;
	}

	/**
	 * Get a etemplate2 object from the given DOM ID
	 *
	 * @param {string} id DOM ID of the container node
	 * @returns {etemplate2|null}
	 */
	public static getById(id) : etemplate2|null
	{
		for(let name in etemplate2._byTemplate)
		{
			for(let i = 0; i < etemplate2._byTemplate[name].length; i++)
			{
				const et = etemplate2._byTemplate[name][i];

				if(et._DOMContainer.getAttribute("id") == id)
				{
					return et;
				}
			}
		}
		return null;
	}

	/**
	 * Take over the stand-in a popup page was sent with (Framework::skeleton()), so only the first etemplate2 of the
	 * page, not a nested or later one, is the one that removes it
	 *
	 * @param {Document} _document
	 * @returns {HTMLElement | null} null if there is none, or another etemplate2 has it already
	 */
	static claimSkeleton(_document : Document) : HTMLElement | null
	{
		const skeleton = _document.getElementById('egw-skeleton');
		if(!skeleton || skeleton.hasAttribute('data-claimed'))
		{
			return null;
		}
		skeleton.setAttribute('data-claimed', '');
		return skeleton;
	}

	/**
	 * The form is loaded: remove its stand-in
	 *
	 * Whoever needs it for a little longer (a popup is resized to fit its form first, so the window does not change in
	 * front of the user) cancels the 'egw-skeleton-release' event on the element and removes it itself.
	 *
	 * @param {HTMLElement | null} _skeleton as returned by claimSkeleton()
	 */
	static releaseSkeleton(_skeleton : HTMLElement | null) : void
	{
		if(_skeleton?.isConnected && _skeleton.dispatchEvent(new CustomEvent('egw-skeleton-release', {cancelable: true})))
		{
			_skeleton.remove();
		}
	}

	/**
	 * Find the <et2-dialog> this etemplate2 instance (if any) is actually rendered inside, for
	 * handle_load()'s own window-close/refresh-opener handling - a dialog needs closing/refreshing
	 * via ITS OWN mechanism (dialog.close()), never window.close()/egw.close(), which assume a real
	 * separate popup window and are no-ops (browsers correctly refuse to let script close a window/
	 * tab it didn't open) for a dialog rendered inline in the SAME window instead, as MailApp.
	 * openComposeDialog() (mail/js/app.ts) and EgwFramework.openPopup()'s own narrow-viewport/
	 * "open_popups_in: same_window" branch (kdots/js/EgwFramework.ts) both do.
	 *
	 * `_instance` is the SUBMITTING etemplate2 instance (api.json()'s own _context param, see
	 * submit() above - handle_load() itself is invoked via `plugin.callback.call(plugin.context ||
	 * ..., ...)`, egw_json.ts, so `this` there really is that instance, not the etemplate2 class
	 * despite the `static` declaration). closest('et2-dialog') finds its dialog ancestor regardless
	 * of how many wrapper elements sit in between - unlike the previous `et2-dialog > form...`/
	 * direct-parentNode checks this replaced, which both assumed a <form> immediately inside
	 * <et2-dialog>. Et2Dialog's actual content wrapper is a plain <div class="dialog_content">,
	 * never a <form> at all, so neither old check could ever match. Found live 2026-10-20, ticket
	 * #126711 (a real customer, via Birgit): saving a tracker entry (or any other app's edit form)
	 * via this same window-close path on a narrow viewport left the dialog open with no error, same
	 * root cause mail's own trySendViaJmap() independently hit (mail/js/compose.ts, fixed
	 * alongside this). A global `document.querySelector()` also risked matching the WRONG dialog
	 * whenever more than one happened to be open at once - scoping to `_instance` sidesteps that
	 * entirely, since it never needed window-close's own missing DOMNodeID in the first place.
	 *
	 * Extracted into its own method purely for unit testability - handle_load() itself handles too
	 * many unrelated response shapes (refresh-opener, app_header, message, window-focus,
	 * setSidebox, ...) to drive in a focused test.
	 */
	private static findOwnDialog(_instance : any) : Et2Dialog | undefined
	{
		return <Et2Dialog>_instance?.DOMContainer?.closest('et2-dialog') ?? undefined;
	}

	/**
	 * Plugin for egw.json type "et2_load"
	 *
	 * @param _type
	 * @param _response
	 * @returns Promise
	 */
	public static async handle_load(_type, _response)
	{
		// Check the parameters
		const data = _response.data;
		const dialog = etemplate2.findOwnDialog(this);
		let app = null;

		if (dialog)
		{
			// stop dialogs from being closed on button click
			dialog.callback = () => false;
			// create a new app object with just constructors for our new etemplate2 object or we'll lose the existing one
			app = {classes: window.app.classes};
		}

		// handle Api\Framework::refresh_opener()
		if(Array.isArray(data['refresh-opener']))
		{
			if(!data['window-close'] && window.opener && data['refresh-opener'][0])
			{
				// Show the message in popup - this is the "apply" case, the window stays open.
				// [7] is Api\Framework::refresh_opener()'s $msg_type: without passing it an
				// explicit 'error'/'warning' was lost here (while the egw.refresh() call below
				// does honour it), so the same save showed a correctly typed toast in the opener
				// and a text-sniffed one in the popup.  func_get_args() only returns arguments
				// actually passed, so it is undefined for callers that don't specify one.
				window.egw(window).message(data['refresh-opener'][0], data['refresh-opener'][7]);
			}
			if(window.opener || dialog)// && typeof window.opener.egw_refresh == 'function')
			{
				const egw = window.egw(dialog ? window : window.opener);
				egw.refresh.apply(egw, data['refresh-opener']);
			}
		}
		const egw = window.egw(window);

		// need to set app_header before message, as message temp. replaces app_header
		if(typeof data.data == 'object' && typeof data.data.app_header == 'string')
		{
			if (dialog)
			{
				dialog.title = data.data.app_header;
			}
			else
			{
				egw.app_header(data.data.app_header, data.data.currentapp || null);
			}
			delete data.data.app_header;
		}

		// handle Api\Framework::message()
		if(Array.isArray(data.message))
		{
			egw.message.apply(egw, data.message);
		}

		// handle Api\Framework::window_close(), this will terminate execution
		if(data['window-close'])
		{
			// Let anything else in the response run first
			egw.window.setTimeout(() =>
			{
				if(typeof data['window-close'] == 'string' && data['window-close'] !== 'true')
				{
					alert(data['window-close']);
				}
				if(dialog)
				{
					// Dialog skips close prompt & cleanup
					this?.clear();
					return dialog.close();
				}
				egw.close();
			});
			return true;
		}

		// handle Api\Framework::window_focus()
		if(data['window-focus'])
		{
			window.focus();
		}

		// handle framework.setSidebox calls
		if(!dialog && window.framework && Array.isArray(data.setSidebox))
		{
			if(data['fw-target'])
			{
				data.setSidebox[0] = data['fw-target'];
			}

			window.framework.setSidebox.apply(window.framework, data.setSidebox);
		}

		// regular et2 re-load
		if(typeof data.url == "string" && typeof data.data === 'object')
		{
			let load : Promise<any>;
			let et2;

			// @ts-ignore
			if(this && typeof this.load == 'function')
			{
				// Called from etemplate
				// set id in case serverside returned a different template
				this._DOMContainer.id = this.uniqueId = data.DOMNodeID;
				et2 = this;

				// @ts-ignore
				load = this.load(data.name, data.url, data.data);
			}
			else
			{
				// Not etemplate
				const node = document.getElementById(data.DOMNodeID);
				let uniqueId = data.DOMNodeID;
				if(node)
				{
					if(node.children.length)
					{
						// Node has children already?  Check for loading over an
						// existing etemplate
						const old = etemplate2.getById(node.id);
						if(old)
						{
							old.clear();
						}
					}
					if(data['open_target'] && !uniqueId.match(data['open_target']))
					{
						uniqueId = data.DOMNodeID.replace('.', '-') + '-' + data['open_target'];
					}
					et2 = new etemplate2(node, data.data.menuaction, uniqueId);
					load = et2.load(data.name, data.url, data.data, null, app, null, data['fw-target']);
				}
				else
				{
					egw.debug("error", "Could not find target node %s", data.DOMNodeID);
				}
			}

			// Extra handling for being loaded into a Et2Dialog
			if(dialog && et2 !== null)
			{
				// Block dialog close if dirty
				dialog.addEventListener("sl-request-close", async(e) =>
				{
					if(e.defaultPrevented)
					{
						return;
					}

					const unload = new CustomEvent("beforeunload", {cancelable: true});
					et2._close_changed_prompt(unload);
					if(unload.defaultPrevented)
					{
						// The actual prompt is normally generated by the browser for popups, but not here
						if(!confirm(egw.lang("changes that you made may not be saved.")))
						{
							e.preventDefault();
						}
					}
				});
				load.then(() =>
				{
					// Move footer type buttons into dialog footer
					const buttons = dialog._adoptTemplateButtons();
					dialog.addEventListener("close", () =>
					{
						// Make sure adopted buttons are removed on clear
						buttons.forEach(n => n.remove());
						// Make sure etemplate is cleared if the dialog is destroyed
						if(dialog.destroyOnClose)
						{
							// @ts-ignore
							et2?.clear();
						}
					});
				});
			}
			return load;
		}

		throw("Error while parsing et2_load response");
	}

	/**
	 * Make a widget visible: open the tab it is in, then scroll it into view
	 *
	 * Scrolling waits for the tab to be shown, a hidden widget has no position to scroll to.
	 * A widget that generates its own fields (eg. customfields) is not itself what the user wants to
	 * see, so we scroll to its first field matching the filter, falling back to the widget.
	 *
	 * @param widget et2 widget or DOM node
	 * @param filter picks which of the widget's generated fields to scroll to, default: has a validation error
	 */
	public static showWidget(widget : any, filter : (field : any) => boolean = (field) => (field?.hasFeedbackFor || []).includes("error"))
	{
		if(!widget)
		{
			return;
		}
		const scroll = () =>
		{
			let target = widget;
			if(widget.widgets && typeof widget.widgets === "object")
			{
				target = Object.values(widget.widgets).find(filter) || widget;
			}
			const node = typeof target.getDOMNode === "function" ? target.getDOMNode() : target;
			if(typeof target.scrollIntoView === "function")
			{
				target.scrollIntoView({block: "center"});
			}
			else if(typeof node?.scrollIntoView === "function")
			{
				node.scrollIntoView({block: "center"});
			}
		};
		// Walk the DOM, as generated fields are not in the widget tree, and shadow roots to their host
		let panel = null;
		for(let node = widget instanceof Node ? widget : widget.getDOMNode?.(); node; node = node.parentNode || (<ShadowRoot>node).host)
		{
			if(node.nodeName === 'ET2-TAB-PANEL')
			{
				panel = node;
				break;
			}
		}
		const tabs = <any>panel?.parentElement;
		if(tabs && typeof tabs.show === "function")
		{
			tabs.show(panel.name);
			tabs.updateComplete.then(() => requestAnimationFrame(scroll));
		}
		else
		{
			scroll();
		}
	}

	/**
	 * Plugin for egw.json type "et2_validation_error"
	 *
	 * @param _type
	 * @param _response
	 */
	public static handle_validation_error(_type, _response)
	{
		// Display validation errors
		for(let id in _response.data)
		{
			// @ts-ignore
			const widget = this._widgetContainer.getWidgetById(id);
			if(widget && widget.instanceOf(et2_baseWidget))
			{
				(<et2_baseWidget>widget).showMessage(_response.data[id], 'validation_error');

			}
			else if(widget && typeof widget.set_validation_error == "function")
			{
				widget.set_validation_error(_response.data[id]);
			}
			else if(!widget)
			{
				console.warn(`Validation error without widget.  ID:${id} - ${_response.data[id]}`);
				continue;
			}
			etemplate2.showWidget(widget);
		}
		egw().debug("warn", "Validation errors", _response.data);
	}

	/**
	 * Handle assign for attributes on etemplate2 widgets
	 *
	 * @param {string} type "assign"
	 * @param {object} res Response
	 * res.data.id {String} Widget ID
	 * res.data.key {String} Attribute name
	 * res.data.value New value for widget
	 * res.data.etemplate_exec_id
	 * @param {object} req
	 * @returns {Boolean} Handled by this plugin
	 * @throws Invalid parameters if the required res.data parameters are missing
	 */
	public handle_assign(type, res, req)
	{
		//type, req;	// unused, but required by plugin signature

		//Check whether all needed parameters have been passed and call the alertHandler function
		if((typeof res.data.id != 'undefined') &&
			(typeof res.data.key != 'undefined') &&
			(typeof res.data.value != 'undefined')
		)
		{
			if(typeof res.data.etemplate_exec_id == 'undefined' ||
				res.data.etemplate_exec_id != this._etemplate_exec_id)
			{
				// Not for this etemplate, but not an error
				return false;
			}
			if(res.data.key == 'etemplate_exec_id')
			{
				this._etemplate_exec_id = res.data.value;
				return true;
			}
			if(this._widgetContainer == null)
			{
				// Right etemplate, but it's already been cleared.
				egw.debug('warn', "Tried to call assign on an un-loaded etemplate", res.data);
				return false;
			}
			if(res.data.id == null)
			{
				// No widget specified
				egw.debug('warn', "Tried to call assign without widget ID", res.data);
				return false;
			}
			const widget = this._widgetContainer.getWidgetById(res.data.id);
			if(widget)
			{
				if(typeof widget['set_' + res.data.key] != 'function')
				{
					egw.debug('warn', "Cannot set %s attribute %s via JSON assign, no set_%s()", res.data.id, res.data.key, res.data.key);
					return false;
				}
				try
				{
					widget['set_' + res.data.key].call(widget, res.data.value);
					return true;
				}
				catch(e)
				{
					egw.debug("error", "When assigning %s on %s via AJAX, \n" + (e.message || e + ""), res.data.key, res.data.id, widget);
				}
			}
			return false;
		}
		throw 'Invalid parameters';
	}
}

// make etemplate2 global, as we need it to check an app uses it and then call methods on it
if(typeof window.etemplate2 === 'undefined')
{
	window['etemplate2'] = etemplate2;
}

// Calls etemplate2_handle_response in the context of the object which
// requested the response from the server
egw(window).registerJSONPlugin(etemplate2.handle_load, null, 'et2_load');
egw(window).registerJSONPlugin(etemplate2.handle_validation_error, null, 'et2_validation_error');
