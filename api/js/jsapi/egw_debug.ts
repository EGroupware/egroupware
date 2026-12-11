/**
 * EGroupware clientside API object
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package etemplate
 * @subpackage api
 * @link http://www.egroupware.org
 * @author Andreas Stöckel (as AT stylite.de)
 * @author Ralf Becker <RalfBecker@outdoor-training.de>
 */

import './egw_core';

export interface DebugModule
{
	/**
	 * Return current log-level
	 */
	debug_level() : number;

	/**
	 * The debug function can be used to send a debug message to the
	 * java script console. The first parameter specifies the debug
	 * level, all other parameters are passed to the corresponding
	 * console function.
	 *
	 * @param _level "navigation", "log", "info", "warn", "error"
	 * @param args arguments to egw.debug
	 */
	debug(_level : "navigation"|"log"|"info"|"warn"|"error", ...args : any[]) : void;
}

declare global
{
	interface IegwGlobal extends DebugModule
	{
	}
}

/**
 * Log debug messages to the browser console
 */
class Debug implements DebugModule
{
	/**
	 * DEBUGLEVEL specifies which messages are printed to the console.
	 * Decrease the value of EGW_DEBUGLEVEL to get less messages.
	 *
	 * 0 = off, no logging
	 * 1 = only "error"
	 * 2 = -- " -- plus "warning"
	 * 3 = -- " -- plus "info"
	 * 4 = -- " -- plus "log"
	 * 5 = -- " -- plus a stacktrace
	 */
	#DEBUGLEVEL = 3;

	#wnd : Window;

	constructor(_wnd : Window)
	{
		this.#wnd = _wnd;
	}

	debug_level = () : number =>
	{
		return this.#DEBUGLEVEL;
	}

	/**
	 * The debug function can be used to send a debug message to the
	 * java script console. The first parameter specifies the debug
	 * level, all other parameters are passed to the corresponding
	 * console function.
	 */
	debug = (_level : "navigation"|"log"|"info"|"warn"|"error", ...args : any[]) : void =>
	{
		if (typeof (<any>this.#wnd).console != "undefined")
		{
			// Add in a trace
			var stack : string;
			if (this.#DEBUGLEVEL >= 5 && typeof (new Error).stack != "undefined")
			{
				stack = (new Error).stack;
				args.push(stack);
			}

			if (_level == "log" && this.#DEBUGLEVEL >= 4 &&
				typeof (<any>this.#wnd).console.log == "function")
			{
				(<any>this.#wnd).console.log.apply((<any>this.#wnd).console, args);
			}

			if (_level == "info" && this.#DEBUGLEVEL >= 3 &&
				typeof (<any>this.#wnd).console.info == "function")
			{
				(<any>this.#wnd).console.info.apply((<any>this.#wnd).console, args);
			}

			if (_level == "warn" && this.#DEBUGLEVEL >= 2 &&
				typeof (<any>this.#wnd).console.warn == "function")
			{
				(<any>this.#wnd).console.warn.apply((<any>this.#wnd).console, args);
			}

			if (_level == "error" && this.#DEBUGLEVEL >= 1 &&
				typeof (<any>this.#wnd).console.error == "function")
			{
				(<any>this.#wnd).console.error.apply((<any>this.#wnd).console, args);
			}

			// remove stacktrace again, if we added one above
			if (typeof stack != 'undefined') args.pop();
		}
	}
}

egw.extend('debug', egw.MODULE_GLOBAL, (_app : string, _wnd : Window) => new Debug(_wnd));
