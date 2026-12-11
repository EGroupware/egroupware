/**
 * EGroupware clientside API object
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package etemplate
 * @subpackage api
 * @link https://www.egroupware.org
 * @author Andreas Stöckel (as AT stylite.de)
 * @author Ralf Becker <RalfBecker@outdoor-training.de>
 */

/**
 * Object to collect instantiated application objects
 *
 * Attributes classes collects loaded application classes,
 * which can get instantiated:
 *
 *	app[appname] = new app.classes[appname]();
 *
 * On destruction only app[appname] gets deleted, app.classes[appname] need to be used again!
 *
 * @type object
 */
window.app = {classes: {}};

/**
 * Import a module in THIS document's realm, resolved against THIS document's build
 *
 * Lives here, rather than in one of the egw modules, for two reasons that both come down to
 * this file being loaded once per document while the modules are a shared bundle:
 *
 * - A module is only ever evaluated into the realm of the code that imported it, and a bundled
 *   module's functions belong to whichever realm loaded that bundle, not to whatever window
 *   object you call them on. A popup adopts its opener's egw object (see the bootstrap below),
 *   so the egw module code a popup runs is the OPENER's copy - an import() written there loads
 *   into the opener and leaves the popup without the class it just asked for.
 * - A module only reaches a window once egw's window-local module merge has run for it, which
 *   is not guaranteed: egw_modules.js deliberately evaluates this file BEFORE egw_core, so the
 *   `egw(window)` access in the bootstrap below still sees the prefsOnly stub and merges
 *   nothing. Anything the bootstrap's own include loader needs therefore cannot live in a
 *   module, or a document nobody else calls egw(window) for comes up with no JS at all.
 *
 * De-dupes by logical name: once a name has been imported here, asking again resolves to the
 * already-imported url instead of fetching and evaluating a 2nd copy. Without that, the 2nd
 * copy's classes lose the custom-element registry race for tags the 1st copy already defined,
 * crashing with "Failed to construct 'HTMLElement': Illegal constructor" as soon as a Lit-based
 * widget is built from it. When a rebuilt file is skipped that way the user is told a reload
 * would pick it up, once per document and never in a popup (whose opener shows it instead).
 *
 * @param {string} _url logical entry path ("/mail/js/app.min.js"), or a full absolute url as an
 *  ajax response's js_files sends - both get egw-relativised to a single leading slash, the way
 *  the manifest itself is keyed, then resolved through this document's window.egw_manifest.
 *  A miss (a non-entry script, or a pre-hashing install with no manifest) falls back to that
 *  same path, reconstructing the url it came in as.
 * @returns {Promise<*>} the imported module, evaluated in this document's realm
 */
window.egw_import = (function()
{
	// logical name -> url actually imported for it in this document
	const imported = {};
	let notified = false;

	/**
	 * Remove a cache-busting timestamp query parameter, eg. /path/name.js?12345678[&other=val]
	 *
	 * @param {string} _src
	 * @returns {string}
	 */
	function removeTS(_src)
	{
		return _src.replace(/[?&][0-9]+&?/, '?').replace(/\?$/, '');
	}

	/**
	 * Make an url relative to EGW_SERVER_ROOT, discarding protocol and host if present
	 *
	 * @param {string} _url
	 * @returns {string}
	 */
	function stripEgwUrl(_url)
	{
		let egw_url = window.egw_webserverUrl || '';
		if (!egw_url.endsWith('/')) egw_url += '/';
		// egw_url may be just a path while _url is a full url incl. protocol - prefix our own
		// protocol and host to split on, as splitting by just the path would fail
		const need_full_url = egw_url.startsWith('/') && _url.startsWith('http') ?
			window.location.protocol+'//'+window.location.host : '';
		const parts = _url.split(need_full_url+egw_url);
		if (parts.length > 1)
		{
			parts.shift();	// discard protocol and host
			return parts.join(need_full_url+egw_url);
		}
		return _url;
	}

	function egw_import(_url)
	{
		const manifest = window.egw_manifest || {};
		let logical = stripEgwUrl(removeTS(_url));
		if (!logical.startsWith('/')) logical = '/'+logical;
		// a legacy, pre-rollup <app>/js/app.js may still be on the server - they are gitignored,
		// so they survive deploys - while the manifest only keys the app.min.js rollup builds.
		// Importing that path literally loads the stale artifact, whose own baked-in chunk and
		// vendor imports are long gone - prefer its .min sibling when the manifest knows it.
		if (logical.endsWith('/js/app.js') && manifest[logical.slice(0, -3)+'.min.js'])
		{
			logical = logical.slice(0, -3)+'.min.js';
		}
		// manifest keys and values are both EGW_SERVER_ROOT-relative, so either way this needs
		// webserverUrl prepended to become fetchable
		if (typeof manifest[logical] === 'undefined' && logical.endsWith('.js'))
		{
			// A logical path with no manifest entry falls back to importing it literally - fine
			// for a genuinely non-built file, but for anything that should have a hashed entry
			// this is importing whatever's still sitting at that unhashed path (rollup no longer
			// writes it once entries are hashed, so it's frozen at whatever it last contained,
			// eg. a long-stale etemplate2 reference - ticket #124112). Log it, cheaply, so a
			// mismatch like this is visible instead of silently loading stale content.
			// Scoped to .js: api/config.php, api/images.php, api/user.php etc. are dynamic PHP
			// endpoints cache-busted via their own etag query param, never manifest-tracked at
			// all - logging their expected, permanent miss would just be noise.
			console.debug('egw_import(): no manifest entry for', logical, '- importing it literally');
		}
		const resolved = (window.egw_webserverUrl || '') + (manifest[logical] || logical);
		if (typeof imported[logical] === 'undefined')
		{
			imported[logical] = resolved;
		}
		else if (imported[logical] !== resolved)
		{
			// someone rebuilt while this document was open - keep the already-loaded version
			// running, but let the user know a reload would pick up the new one
			egw_import.notifyUpdateAvailable();
		}
		return import(imported[logical]);
	}

	/**
	 * Show the "new updates available" notice once, main window only
	 *
	 * Also called by the periodic build-epoch poll further down this file.
	 */
	egw_import.notifyUpdateAvailable = function()
	{
		if (notified || window.opener != null) return;

		notified = true;
		egw(window).message(egw.lang('New updates available. Reload when convenient to get the latest updates.'), 'info');
	};
	Object.defineProperty(egw_import, 'updateAvailableNotified', {get: () => notified});

	return egw_import;
})();

(function()
{
	"use strict";

	var debug = false;
	var egw_script = document.getElementById('egw_script_id');
	var start_time = (new Date).getTime();
	if(typeof console != "undefined" && console.time) console.time("egw");

	// set opener as early as possible for framework popups (not real popups)
	if (!window.opener && window.parent !== window)
	{
		try {
			if (window.parent.framework && typeof window.parent.framework.popup_idx == 'function' &&
				window.parent.framework.popup_idx.call(window.parent.framework, window) !== undefined)
			{
				window.opener = window.parent;
			}
		}
		catch(e) {
			// ignore SecurityError exception if opener is different security context / cross-origin
		}
	}
	// Flag for if this is opened in a popup
	var popup = (window.opener != null);

	window.egw_webserverUrl = egw_script.getAttribute('data-url');
	window.egw_appName = egw_script.getAttribute('data-app');
	window.egw_buildEpoch = parseInt(egw_script.getAttribute('data-epoch')) || null;
	// logical entry path -> hashed physical path, filtered server-side to this user's apps
	window.egw_manifest = JSON.parse(egw_script.getAttribute('data-manifest')) || {};

	// split includes in legacy js and modules
	// phpbrain used to belong here too, back when its only js/ file was a plain pre-rollup
	// app.js - now that it has a real app.ts (ticket #126081), routing it through this literal,
	// manifest-blind <script src> path instead of egw_import() below either serves its
	// gitignored, never-rebuilt app.min.js leftover on disk (missing app.classes.phpbrain) or,
	// once that stale file is cleaned up, 404s outright - either way app.classes.phpbrain never
	// gets set and etemplate2.ts's "please reload" warning fires for no real reason
	const legacy_js_regexp = /\/dhtmlx|jquery-ui|^etemplate\/|^phpgwapi\//;

	// check if egw object was injected by window open
	if (typeof window.egw == 'undefined')
	{
		try {
			// try finding it in top or opener's top
			if (window.opener && typeof window.opener.top.egw != 'undefined')
			{
				window.egw = window.opener.top.egw;
				if (typeof window.opener.top.framework != 'undefined') window.framework = window.opener.top.framework;
				popup = true;
				if (debug) console.log('found egw object in opener');
			}
		}
		catch(e) {
			// ignore SecurityError exception if opener is different security context / cross-origin
		}
		try {
			// try finding it in top
			if (typeof window.egw == 'undefined' && window.top && typeof window.top.egw != 'undefined')
			{
				window.egw = window.top.egw;
				if (typeof window.top.framework != 'undefined') window.framework = window.top.framework;
				if (debug) console.log('found egw object in top');
			}
		}
		catch(e) {
			// ignore SecurityError exception if top is different security context / cross-origin
		}
		if (typeof window.egw == 'undefined')
		{
			window.egw = {
				prefsOnly: true,
				legacy_js_regexp: legacy_js_regexp,
				webserverUrl: egw_webserverUrl
			};
			if (debug) console.log('creating new egw object');
		}
	}
	else if (debug) console.log('found injected egw object');

	var include = JSON.parse(egw_script.getAttribute('data-include')) || [];

	// check for a framework object
	if (typeof window.framework == 'undefined')
	{
		try {
			// try finding it in top or opener's top
			if (window.opener && typeof window.opener.top.framework != 'undefined')
			{
				window.framework = window.opener.top.framework;
				if (debug) console.log('found framework object in opener top');
			}
		}
		catch(e) {
			// ignore SecurityError exception if opener is different security context / cross-origin
		}
		try {
			if (typeof window.framework == 'undefined' && window.top && typeof window.top.framework != 'undefined')
			{
				window.framework = window.top.framework;
				if (debug) console.log('found framework object in top');
			}
		}
		catch(e) {
			// ignore SecurityError exception if top is different security context / cross-origin
		}
		// if framework not found, but requested to check for it, redirect to cd=yes to create it
		var check_framework = egw_script.getAttribute('data-check-framework');
		if (typeof window.framework == 'undefined' &&
			!window.location.pathname.match(/\/(registration\/|smallpart\/|login.php)/) && // not for login page
			!window.location.search.match(/[&?]cd=/) &&
			// for popups check if required files are not about to be loaded (saved additional redirect and fixes LTI launches)
			(check_framework || include.filter(function(_uri){return _uri.match(/api\/(config|user)\.php/);}).length < 2))
		{
			window.location.search += (window.location.search ? "&" : "?")+(check_framework ? "cd=yes" : "cd=popup");
		}
	}
	try {
		if (typeof egw == 'function') egw(window).message;
	}
	catch (e) {
		console.log('Security exception accessing window specific egw object --> creating new one', e);
		window.egw = {
			prefsOnly: true,
			legacy_js_regexp: legacy_js_regexp,
			webserverUrl: egw_webserverUrl
		};
	}
	// set top window in egw object
	if (typeof window.egw.top === "undefined")
	{
		window.egw.top = window;
	}

	// Register unload listener for cleanup
	if (popup)
	{
		// Uncomment this to debug pagehide events
		// window.onpagehide = (e) => {	debugger;};
		window.addEventListener("pagehide", (e) =>
		{
			window.framework = null;
			window.egw = null;
		})
	}

	// focus window / call window.focus(), if data-window-focus is specified
	var window_focus = egw_script.getAttribute('data-window-focus');
	if (window_focus && JSON.parse(window_focus))
	{
		window.focus();
	}

	/**
	 * Import JavaScript legacy code: global scope, non-strict and executed in order
	 *
	 * @param String|Array _src
	 * @param String|undefined _baseurl
	 * @return {Promise<Promise<unknown>[]>}
	 */
	async function legacy_js_import(_src, _baseurl)
	{
		console.log("Legacy import: ", _src,_baseurl);
		if (!Array.isArray(_src)) _src = [].concat(_src);
		return Promise.all(_src.map(src => {
			return new Promise(function(_resolve, _reject)
			{
				const script = document.createElement('script');
				script.src = (_baseurl ? _baseurl+'/' : '')+src;
				script.async = _src.length === 1;
				script.onload = _resolve;
				script.onerror = _reject;
				document.head.appendChild(script);
			})
				// catch and display, but not stop execution
			.catch((err) => { console.error(src+": "+err.message)});
		}));
	}

	// make our promise global, as legacy code calls egw_LAB.wait which we assign to egw_ready.then
	//
	// An entry (app.min.js, etemplate2.js) here is hashed at build time, so window.egw_import()
	// above resolves it against this document's own manifest rather than assuming rel_src is
	// already a fetchable path.
	window.egw_LAB = window.egw_ready =
		legacy_js_import(include.filter((src) => src.match(legacy_js_regexp) !== null), window.egw_webserverUrl)
			.then(() => Promise.all(include.filter((src) => src.match(legacy_js_regexp) === null)	//.reverse()
				.map(rel_src => window.egw_import('/'+rel_src)
					.catch((err) => {window.setTimeout(() => {throw err;},0)})
	))).then(() =>
	{
		// We need to override the globalEval to mitigate potential execution of
		// script tag. This issue is relevant to jQuery 1.12.4, we need to check
		// if we still need this after upgrading jQuery.
		jQuery.extend({
			globalEval:function(data){}
		});

		// call egw.link_handler, if attr specified
		var egw_redirect = egw_script.getAttribute('data-egw-redirect');
		if (egw_redirect)
		{
			// set sidebox for tabed templates, we need to set it now, as framework will not resent it!
			var sidebox = egw_script.getAttribute('data-setSidebox');
			if (window.framework && sidebox)
			{
				window.framework.setSidebox.apply(window.framework, JSON.parse(sidebox));
			}
			egw_redirect = JSON.parse(egw_redirect);
			egw.link_handler.apply(egw, egw_redirect);
			return;	// do NOT execute any further code, as IE(11) will give errors because framework already redirects
		}

		// call egw_refresh on opener, if attr specified
		var refresh_opener = egw_script.getAttribute('data-refresh-opener');
		if (refresh_opener && window.opener)
		{
			refresh_opener = JSON.parse(refresh_opener) || {};
			window.opener.egw(window.opener).refresh.apply(egw(window.opener), refresh_opener);
		}

		// close window / call window.close(), if data-window-close is specified
		var window_close = egw_script.getAttribute('data-window-close');
		if (window_close)
		{
			if (typeof window_close == 'string' && window_close !== '1')
			{
				alert(window_close);
			}
			// If there's a message & opener, set it
			if(window.opener && egw_script.getAttribute('data-message'))
			{
				egw(window.opener).message(JSON.parse(egw_script.getAttribute('data-message')));
			}
			egw(window).close();
		}

		// call egw.open_link, if popup attr specified
		var egw_popup = egw_script.getAttribute('data-popup');
		if (egw_popup)
		{
			egw_popup = JSON.parse(egw_popup) || [];
			egw.open_link.apply(egw, egw_popup);
		}

		// call an app method directly, if data-start (or data-$app-start) specified: {method, args}
		// the same dotted "app.method" string + argument list any 'javaScript:app.x.y' onExecute
		// action string already resolves via applyFunc() (including its existing
		// lazy-load-the-app-bundle-if-missing behaviour), just invoked here instead of from a
		// click. Two sources use this: egw_open.ts's clientSidePopup() (bare data-start, JS-set on
		// a from-scratch about:blank popup with no server-rendered menuaction/content array at
		// all), and a real page setting Api\Framework::set_extra($app, 'start', ...) server-side
		// (data-$app-start - eg. mail/compose.php, doc/ai/projects/mail-compose-jmap-migration.md
		// Step 10 "Option B", a real navigated page instead of about:blank specifically so reload
		// works and Chrome doesn't flag it as third-party). Deliberately part of egw.js's own
		// bootstrap chain rather than a separately loaded/injected script - a dynamically inserted
		// <script> has no reliable execution-order guarantee relative to this one (found live
		// 2026-09-06: an external tail script raced ahead and ran before egw_ready even existed as
		// a property yet, not merely unresolved).
		var egw_start = egw_script.getAttribute('data-start') ||
			egw_script.getAttribute('data-' + egw_script.getAttribute('data-app') + '-start');
		if (egw_start)
		{
			egw_start = JSON.parse(egw_start) || {};
			// clientSidePopup() (egw_open.ts) already makes sure data-include lists _method's own
			// app bundle explicitly - a normal page's data-include can omit it (api/src/Framework.php's
			// _get_js() tracks, per session, which JS a given app has "already sent" and skips
			// re-listing it on a later internal navigation within the SAME window/app), which a fresh
			// popup never actually received, so egw_open.ts adds it back in rather than this file
			// needing its own separate load step here.
			//
			// egw_ready resolving still doesn't strictly guarantee applyFunc() (a Json instance
			// method merged directly onto the egw instance by egw_json.ts's `egw.extend('json', ...)`
			// - NOT nested under `egw.json`, which is itself a different Json instance method, the
			// JsonRequest factory used as `egw.json(menuaction).sendRequest(...)`) has finished its
			// own registration - found live 2026-09-06, and the app bundle's own nested import chain
			// (eg. mail's own etemplate2 dependency, which itself imports more chunks) can take a few
			// seconds on a cold cache - so this polls briefly rather than assuming either is instant.
			(function tryStart(attemptsLeft)
			{
				var e = egw(window);
				if (e && typeof e.applyFunc === 'function')
				{
					e.applyFunc(egw_start.method, egw_start.args || [], window);
				}
				else if (attemptsLeft > 0)
				{
					window.setTimeout(function() { tryStart(attemptsLeft - 1); }, 50);
				}
				else
				{
					console.error('egw.js: data-start="'+JSON.stringify(egw_start)+'" given, but egw(window).applyFunc never became available');
				}
			})(200); // ~10s of retries
		}

		// set grants if given for push
		var egw_grants = egw_script.getAttribute('data-grants');
		if (egw_grants)
		{
			egw.set_grants(JSON.parse(egw_grants));
		}

		if(typeof console != "undefined" && console.timeEnd) console.timeEnd("egw");
		var end_time = (new Date).getTime();
		let gen_time_async = Array.from(document.querySelectorAll('.asyncIncludeTime'));
		if (!gen_time_async.length)
		{
			const app_gen_time_div = document.getElementById('divGenTime_'+window.egw_appName);
			const gen_time_divs = app_gen_time_div ? [app_gen_time_div] : document.querySelectorAll('.pageGenTime');
			gen_time_async = Array.from(gen_time_divs, (div) =>
			{
				const span = document.createElement('span');
				span.className = 'asyncIncludeTime';
				return div.appendChild(span);
			});
		}
		const gen_time_text = egw.lang ? egw.lang('async includes took %1s', (end_time - start_time) / 1000) : 'async includes took ' + (end_time - start_time) / 1000;
		gen_time_async.forEach((span) => span.textContent = gen_time_text);
		gen_time_async = null;

		// Make sure opener knows when we close - start a heartbeat
		try {
			if (window.opener && window.opener.framework || popup) {
				// capture the opener's framework instance now, to notice later if the opener reloads/navigates
				var opener_framework_at_init = window.opener && window.opener.framework;
				// Timeout is 5 seconds, but it iks only applied(egw_utils) when something asks for the window list
				window.setInterval(function () {
					try {
						// opener reloaded/navigated: it now has a brand new (or no) framework instance
						if (window.opener && window.opener.framework !== opener_framework_at_init)
						{
							opener_framework_at_init = window.opener.framework;
							window.egw_rejoin();
							return;
						}
					}
					catch(e) {
						// ignore SecurityError exception if opener is different security context / cross-origin
					}
					// Only track named windows in the opener's window list
					if (window.name != '') {
						if (window.opener && window.opener.framework && typeof window.opener.framework.popup_idx(window) == 'undefined' && !egwIsMobile()) {
							window.opener.framework.popups.add(window);
						}
						egw().storeWindow(this.egw_appName, this);
					}
				}, 2000);
			}
		}
		catch(e) {
			// ignore SecurityError exception if opener is different security context / cross-origin
		}

		// Poll for a newer build and show one dismissible notice once meaningfully stale (main window
		// only) - skipped entirely on the login page itself (found live 2026-09-19, ralf: "can we
		// avoid the hash bases update warning on the login page, as every login is basically always
		// a reload anyway, and the login page does not use much JS"): a stale-build notice there is
		// pure noise - submitting the login form is itself a full page navigation that picks up
		// whatever the current build is regardless, so there's nothing this warning could usefully
		// prompt the user to do that isn't already about to happen.
		if (!popup && window.egw_buildEpoch && window.egw_appName !== 'login')
		{
			let build_check_interval = window.setInterval(function ()
			{
				// window.egw_import() (see egw_files.ts) may already have notified - a
				// stale-version reload was caught sooner than 12h - stop polling once that's happened
				if (window.egw_import.updateAvailableNotified)
				{
					window.clearInterval(build_check_interval);
					return;
				}
				// {cache: 'no-store'} only bypasses the browser's own cache, not an intermediate
				// proxy/nginx cache in front of the server - a plain .json response with no
				// cache-buster can get served stale from there for days (ticket #124112), which
				// silently defeats this whole poll. Date.now() guarantees a miss on every check.
				fetch(window.egw_webserverUrl+'/api/js/build-epoch.json?'+Date.now(), {cache: 'no-store'})
					.then(r => r.json())
					.then(data =>
					{
						if (data.epoch && data.epoch - window.egw_buildEpoch > 12*3600000) // 12 hours
						{
							window.egw_import.notifyUpdateAvailable();
							window.clearInterval(build_check_interval);
						}
					})
					.catch(() => {});	// ignore network errors, just retry next interval
			}, 15*60000);
		}
		// instantiate app object
		var appname = window.egw_appName;
		if (app && typeof app[appname] != 'object' && typeof app.classes[appname] == 'function')
		{
			app[appname] = new app.classes[appname]();
		}

		// set sidebox for tabed templates
		var sidebox = egw_script.getAttribute('data-setSidebox') || document.getElementById('late-sidebox')?.getAttribute('data-setSidebox');
		if (window.framework && sidebox && sidebox !== 'null')
		{
			window.framework.setSidebox.apply(window.framework, JSON.parse(sidebox));
		}
		sidebox = null;

		// inner height a popup needs for Chrome to open a file picker from it, see resize_popup()
		const MIN_FILE_PICKER_POPUP_HEIGHT = 300;
		var resize_attempt = 0;
		var remember_size_timeout;
		var popup_had_skeleton = false;
		// Size of the content box: the border box (offsetWidth/-Height) minus padding and border.
		// undefined for a missing element, so the sums below come out NaN and nothing gets resized.
		const content_size = function(node, dimension)
		{
			if (!node) return undefined;
			const style = getComputedStyle(node);
			const [start, end] = dimension === 'width' ? ['Left', 'Right'] : ['Top', 'Bottom'];
			return (dimension === 'width' ? node.offsetWidth : node.offsetHeight) -
				(parseFloat(style['padding'+start]) || 0) - (parseFloat(style['padding'+end]) || 0) -
				(parseFloat(style['border'+start+'Width']) || 0) - (parseFloat(style['border'+end+'Width']) || 0);
		};
		// Size of the margin box: the border box (offsetWidth/-Height) plus margins, undefined for a missing element
		const margin_size = function(node, dimension)
		{
			if (!node) return undefined;
			const style = getComputedStyle(node);
			const [start, end] = dimension === 'width' ? ['Left', 'Right'] : ['Top', 'Bottom'];
			return (dimension === 'width' ? node.offsetWidth : node.offsetHeight) +
				(parseFloat(style['margin'+start]) || 0) + (parseFloat(style['margin'+end]) || 0);
		};
		var resize_popup = function()
		{
			var main_div = document.getElementById('popupMainDiv');
			let et2 = document.querySelector('.et2_container');
			let widthNode = et2;
			let layoutTable = document.querySelector('#popupMainDiv .et2_container > * > table');
			if (layoutTable && content_size(et2, 'width') < content_size(layoutTable, 'width'))
			{
				// Still using a layout table, and it's bigger.
				// Use the layout table for width calculation only: its height is the whole unscrolled
				// content, which grew the popup past the screen (eg. Firefox and InfoLog's print view)
				widthNode = layoutTable;
			}
			var w = {
				width: egw_getWindowInnerWidth(),
				height: egw_getWindowInnerHeight()
			};
			// Use et2_container for width since #popupMainDiv is full width, but we still need
			// to take padding/margin into account
			var fit_width = margin_size(widthNode, 'width');
			var fit_height = margin_size(et2, 'height');
			var main_extra_width = margin_size(main_div, 'width') - content_size(main_div, 'width');
			var main_extra_height = margin_size(main_div, 'height') - content_size(main_div, 'height');

			// A template with a layout fills the window and scrolls, so the container never says how big its
			// content is - ask the layout how big it would like to be instead
			// (a template, not any widget with a layout: a custom fields widget inside a template without
			// one has a layout of its own that says nothing about how big the popup should be)
			const layoutHost = et2 ? et2.querySelector('et2-template[layout]') : null;
			const preferred = layoutHost && typeof layoutHost.getPreferredSize === 'function' ?
							  layoutHost.getPreferredSize() : null;
			if (preferred)
			{
				// The container follows the window, so how far the layout is from what it asks for is how
				// far the window has to move.  Its offset width counts a scrollbar as room the layout
				// has, as it will not need one once it fits.
				fit_width = w.width - main_extra_width - (layoutHost.offsetWidth - preferred.width);
				fit_height = w.height - main_extra_height - (layoutHost.clientHeight - preferred.height);
				// Never bigger than the screen has room for
				fit_width = Math.min(fit_width, screen.availWidth - (egw_getWindowOuterWidth() - w.width) - main_extra_width);
				fit_height = Math.min(fit_height, egw.availHeight() - (egw_getWindowOuterHeight() - w.height) - main_extra_height);
			}
			// Chrome does not open the file picker from a window less than about 250px high:
			// input.click() fires "cancel" right away and nothing shows (eg. mail's import message popup),
			// so a popup with a file upload never fits itself smaller than that
			if (et2 && et2.querySelector('et2-file, et2-vfs-upload, input[type=file]'))
			{
				fit_height = Math.max(fit_height, MIN_FILE_PICKER_POPUP_HEIGHT - main_extra_height);
			}
			var delta_width = w.width - (fit_width + main_extra_width);
			var delta_height = w.height - (fit_height + main_extra_height);

			// Don't let the window gets horizental scrollbar
			var scrollWidth = document.body.scrollWidth - document.body.clientWidth;
			var scrollHeight = document.body.scrollHeight - w.height;
			if (scrollWidth > 0 && scrollWidth + egw_getWindowOuterWidth() < screen.availWidth) delta_width = -scrollWidth;
			if (scrollHeight > 0 && scrollHeight + egw_getWindowOuterHeight() < screen.availHeight)
			{
				delta_height = -scrollHeight;
			}

			if (delta_height && egw_getWindowOuterHeight() >= egw.availHeight())
			{
				delta_height = 0;
			}
			if((delta_width != 0 || delta_height != 0) &&
				(delta_width > 2 || delta_height > 2 || delta_width < -2 || delta_height < -2))
			{

				if (window.framework && typeof window.framework.resize_popup != 'undefined')
				{
					window.framework.resize_popup(fit_width, fit_height, window);
				}
				else
				{
					window.resizeTo(egw_getWindowOuterWidth() - delta_width+8, egw_getWindowOuterHeight() - delta_height);
				}
			}
			// trigger a 2. resize, as one is not enough, if window is zoomed
			if (delta_width && ++resize_attempt < 2)
			{
				window.setTimeout(resize_popup, 50);
			}
			else
			{
				resize_attempt = 0;
				// the form has its final size and layout now, uncover it (etemplate2 leaves that to us, see below)
				var skeleton = document.getElementById('egw-skeleton');
				if (skeleton) skeleton.remove();
				// remember the size it settled at, the opener opens the next popup like this at that size
				// instead of growing it after it is shown (see egw_open.ts)
				window.clearTimeout(remember_size_timeout);
				remember_size_timeout = window.setTimeout(function()
				{
					// egw is the opener's in a popup, so ask for the instance of this window
					const own = egw(window);
					if (typeof own.rememberPopupSize === 'function') own.rememberPopupSize(popup_had_skeleton);
				}, 400);
			}
		};

		// rest needs DOM to be ready
		const on_dom_ready = function()
		{
			// load etemplate2 template(s)
			document.querySelectorAll('form.et2_container[data-etemplate]').forEach(node =>
			{
				const data = JSON.parse(node.getAttribute('data-etemplate')) || {};
				if (popup || window.opener && !egwIsMobile()) {
					// The skeleton the server put in the page stays until the popup is resized to fit the form:
					// when etemplate2 is done with it we keep it, resize_popup() removes it (or we do, if that does not run)
					const skeleton = document.getElementById('egw-skeleton');
					popup_had_skeleton = !!skeleton;
					if (skeleton)
					{
						skeleton.addEventListener('egw-skeleton-release', (event) =>
						{
							event.preventDefault();
							window.setTimeout(() => skeleton.remove(), 500);
						});
					}
					// Resize popup when et2 load is done
					node.addEventListener("load", (event) =>
					{
						// Only the top-level template, not any sub-templates
						if (event.target == node)
						{
							window.setTimeout(resize_popup, 50)
						}
					});
				}
				const et2 = new etemplate2(node, data.data.menuaction);
				et2.load(data.name, data.url, data.data);
				if (typeof data.response !== 'undefined') {
					const json_request = egw(window).json("");
					json_request.handleResponse({response: data.response});
				}
			});

			// Offline/Online checking part
			if (typeof window.Offline != 'undefined')
			{
				Offline.options = {
					// Should we check the connection status immediately on page load.
					checkOnLoad: false,

					// Should we monitor AJAX requests to help decide if we have a connection.
					interceptRequests: true,

					// Should we automatically retest periodically when the connection is down (set to false to disable).
					reconnect: {
					  // How many seconds should we wait before rechecking.
					  initialDelay: 3,

					  // How long should we wait between retries.
					  //delay: (1.5 * last delay, capped at 1 hour)
					},

					// Should we store and attempt to remake requests which fail while the connection is down.
					requests: true,

					checks: {
						xhr: {
							url: egw.webserverUrl+'/api/templates/default/images/favicon.ico?'+Date.now()
						}
					}
				};

				window.Offline.on('down', function(){
					this.loading_prompt('connectionLost', true, '', null);
				}, egw(window));
				window.Offline.on('up', function(){
					document.querySelectorAll('#egw_message .close').forEach((button) => button.click());
					this.loading_prompt('connectionLost', false);
				}, egw(window));
			}

			// set app-header
			if (window.framework && egw_script.getAttribute('data-app-header'))
			{
				egw(window).app_header(egw_script.getAttribute('data-app-header'), appname);
			}
			// display a message
			if (egw_script.getAttribute('data-message'))
			{
				var params = JSON.parse(egw_script.getAttribute('data-message')) || [''];
				egw(window).message.apply(egw(window), params);
			}
			// call a method on a top-window app object once it's ready, eg. set via
			// Framework::set_extra('app', 'call', ['app' => 'admin', 'method' => '...', 'args' => [...]])
			// - targets window.top, as this page (like this one's own bootstrap) may be loaded
			// inside an iframe that never instantiates its own app objects
			if (egw_script.getAttribute('data-app-call'))
			{
				var app_call = JSON.parse(egw_script.getAttribute('data-app-call'));
				var call_target = window.top.app && window.top.app[app_call.app];
				if (call_target && typeof call_target[app_call.method] === 'function')
				{
					call_target[app_call.method].apply(call_target, app_call.args || []);
				}
			}
			// hide location bar for mobile browsers
			if (egw_script.getAttribute('data-mobile'))
			{
				window.scrollTo(0, 1);
			}
			try {
				// open websocket to push server for our top window
				if (egw === window.top.egw && egw_script.getAttribute('data-websocket-url'))
				{
					egw.json('websocket', {}, undefined, this).openWebSocket(
						egw_script.getAttribute('data-websocket-url'),
						JSON.parse(egw_script.getAttribute('data-websocket-tokens')),
						parseInt(egw_script.getAttribute('data-websocket-account_id'))
					);
				}
			}
			catch(e) {
				// ignore SecurityError exception if top is different security context / cross-origin
			}
		};
		// runs with document as this, which the websocket egw.json() call above uses as its context
		if (document.readyState === 'loading')
		{
			document.addEventListener('DOMContentLoaded', () => on_dom_ready.call(document), {once: true});
		}
		else
		{
			on_dom_ready.call(document);
		}
	});
	//
	window.egw_LAB.wait = window.egw_ready.then;

	// dispatch egw-is-created event in order to let login.js knows about egw object readiness
	document.dispatchEvent(new Event('egw-is-created'));
	/**
	 *
	 */
	window.callManual = function()
	{
		if (window.framework)
		{
			window.framework.callManual.call(window.framework, window.location.href);
		}
	};
})();

/**
 * Call a function specified by it's name (possibly dot separated, eg. "app.myapp.myfunc")
 *
 * @param {string|Function} _func dot-separated function name
 * @param {mixed} ...args variable number of arguments
 * @returns {Mixed|Promise}
 * @deprecated use egw.callFunc(_func, ...) or egw.applyFunc(_func, args)
 */
window.et2_call = function(_func)
{
	return egw.applyFunc(_func, [].slice.call(arguments, 1), window);
}

/**
 * Main window was reloaded - reconnect this popup to its (new) opener
 *
 * Called reactively from the popup heartbeat once it notices the opener's framework
 * instance changed (ie. the opener navigated/reloaded), so the opener has typically
 * already finished its own re-init by the time this runs - unlike a proactive
 * "wait for the opener to load" approach, this just retries until it's ready.
 */
window.egw_rejoin = function ()
{
	let reconnecting = egw(window).message("Reconnecting...");
	window.setTimeout(function retry()
	{
		try {
			if (!window.opener || typeof window.opener.top.framework == 'undefined')
			{
				window.setTimeout(retry, 1000);
				return;
			}
			window.framework = window.opener.top.framework;
			window.egw = window.opener.top.egw;
			window.framework.popups.add(window);
			reconnecting.close();
			console.log("Popup %s rejoined", window.location.href);
		}
		catch(e)
		{
			// opener still initializing, or cross-origin - try again shortly
			window.setTimeout(retry, 1000);
		}
	}, 500);
}
/**
 * Run a JSON request in *this* window's realm, calling back with the parsed response
 *
 * Popups adopt the opener's egw object (see the bootstrap at the top of this file), so the
 * egw modules' code - and every closure it creates, including its .then() callbacks - belongs
 * to the opener's realm, not the popup's. Once the opener navigates, promise reactions queued
 * while that no-longer-fully-active document is on the call stack are silently discarded: the
 * request still reaches the server and is processed, but its response is never handled, so eg.
 * a save in a reconnected popup would neither close the popup nor show its confirmation.
 *
 * Starting the chain here, in a realm that is still fully active, is what fixes it: the
 * reactions registered below are functions of *this* realm. The onSuccess/onError handed in
 * may well belong to a dead realm - that is fine, dead-realm functions execute normally when
 * *called*, they just never get *scheduled*.
 *
 * The returned promise is passed through egw_chainable() so callers can still .then() onto it
 * with callbacks of their own (dead) realm - see there.
 *
 * @param url
 * @param init fetch() init object
 * @param onSuccess called with the parsed JSON; its return value resolves the promise
 * @param onError called with (error, response_ok)
 * @returns {Promise<*>} resolving to onSuccess's return value
 */
window.egw_fetch_json = function (url, init, onSuccess, onError)
{
	let response_ok = false;
	return window.egw_chainable(fetch(url, init)
		.then(function (response) {
			response_ok = response.ok;
			if (!response.ok) {
				throw response;
			}
			return response.json();
		})
		.then(function (data) { return onSuccess(data); })
		.catch(function (_err) { return onError(_err, response_ok); }));
}
/**
 * Wrap a callback so it can be used as a promise reaction from a document that may no longer
 * be fully active
 *
 * A promise reaction whose callback function belongs to a non-fully-active document is never
 * invoked - it is the *callback's* realm that decides, not who called then(), and not whether
 * the promise was still pending. So a popup whose opener has navigated cannot schedule its own
 * continuations at all: they are silently dropped, no error (verified).
 *
 * The returned wrapper belongs to THIS realm, so it is what actually gets scheduled, and it
 * merely *calls* the original - dead-realm functions execute normally when called, they just
 * never get scheduled themselves.
 *
 * @param {function(...*):*} _callback callback which may belong to another (dead) realm
 * @returns {function(...*):*} wrapper of this realm, calling _callback with the same args/this
 */
window.egw_wrap_callback = function (_callback)
{
	return function () { return _callback.apply(this, arguments); };
}
/**
 * Schedule a timer in *this* window's realm
 *
 * Timers are stricter than promises: the callback has to belong to a fully active document
 * (as with egw_wrap_callback) AND the setTimeout/setInterval call itself has to be made from
 * one. Calling `someLiveWindow.setInterval(...)` from a document that has been replaced is
 * NOT enough - the timer never fires, silently. Verified both ways.
 *
 * So a module whose realm may be gone (anything running in a popup, see the bootstrap at the
 * top of this file) has to route through these, which do the scheduling here and wrap the
 * callback for good measure. Clearing needs no such helper - cancelling does not schedule
 * anything, so clearInterval()/clearTimeout() work fine from a dead realm (verified).
 *
 * @param {function():void} _callback may belong to another (dead) realm
 * @param {number} _ms
 * @returns {number} handle for the plain clearInterval()/clearTimeout()
 */
window.egw_set_interval = function (_callback, _ms)
{
	return setInterval(window.egw_wrap_callback(_callback), _ms);
}
/**
 * @see window.egw_set_interval
 * @param {function():void} _callback
 * @param {number} _ms
 * @returns {number}
 */
window.egw_set_timeout = function (_callback, _ms)
{
	return setTimeout(window.egw_wrap_callback(_callback), _ms);
}
/**
 * Make a promise of this realm safe to chain from a document that may no longer be fully active
 *
 * @see window.egw_wrap_callback for why this is needed - this is the same trick applied to a
 * whole promise instead of a single callback.
 *
 * @param {Promise<*>} _promise promise created in this realm
 * @returns {Promise<*>} the same promise, with a then() that realm-wraps its callbacks
 */
window.egw_chainable = function (_promise)
{
	const native_then = _promise.then.bind(_promise);

	/**
	 * @param {function(*):*} [_onFulfilled]
	 * @param {function(*):*} [_onRejected]
	 * @returns {Promise<*>}
	 */
	_promise.then = function (_onFulfilled, _onRejected)
	{
		const chained = window.egw_chainable(native_then(
			typeof _onFulfilled === 'function' ? function (_value) { return _onFulfilled(_value); } : _onFulfilled,
			typeof _onRejected === 'function' ? function (_reason) { return _onRejected(_reason); } : _onRejected
		));
		// keep abort() reachable after chaining: callers hold on to the chained promise, but
		// abort() is assigned to the original one by egw_json's sendRequest()
		if (typeof _promise.abort === 'function' && typeof chained.abort !== 'function')
		{
			chained.abort = function () { return _promise.abort(); };
		}
		return chained;
	};
	return _promise;
}
