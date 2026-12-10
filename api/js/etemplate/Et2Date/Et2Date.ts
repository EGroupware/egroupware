/**
 * EGroupware eTemplate2 - Date widget (WebComponent)
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package etemplate
 * @subpackage api
 * @link https://www.egroupware.org
 * @author Nathan Gray
 */


import {html, nothing, PropertyValueMap} from "lit";
import {property} from "lit/decorators/property.js";
import 'lit-flatpickr';
import {dateStyles} from "./DateStyles";
import type {Instance} from 'flatpickr/dist/types/instance';
import type {Hook} from 'flatpickr/dist/types/options';
// The ES module build: flatpickr/dist/plugins/scrollPlugin.js declares a CustomEvent of its own that is only
// filled in browsers without one, so there the wheel over hours, minutes or the year throws "CustomEvent is not a
// constructor" instead of changing them
// @ts-ignore no type declaration next to the ES module build
import {default as scrollPlugin} from "flatpickr/dist/esm/plugins/scrollPlugin.js";
import {default as ShortcutButtonsPlugin} from "shortcut-buttons-flatpickr/dist/shortcut-buttons-flatpickr.js";
import flatpickr from "flatpickr";
import {egw} from "../../jsapi/egw_global";
import {Et2Textbox} from "../Et2Textbox/Et2Textbox";
import {LitFlatpickr} from "lit-flatpickr";
import {Et2InputWidget} from "../Et2InputWidget/Et2InputWidget";
import shoelace from "../Styles/shoelace";
import {classMap} from "lit/directives/class-map.js";

import styles from "./Et2Date.styles";
// list of existing localizations from node_modules/flatpicker/dist/l10n directory:
const l10n = [
	'ar', 'at', 'az', 'be', 'bg', 'bn', 'bs', 'cat', 'cs', 'cy', 'da', 'de', 'eo', 'es', 'et', 'fa', 'fi', 'fo',
	'fr', 'ga', 'gr', 'he', 'hi', 'hr', 'hu', 'id', 'index', 'is', 'it', 'ja', 'ka', 'km', 'ko', 'kz', 'lt', 'lv', 'mk',
	'mn', 'ms', 'my', 'nl', 'no', 'pa', 'pl', 'pt', 'ro', 'ru', 'si', 'sk', 'sl', 'sq', 'sr-cyr', 'sr', 'sv', 'th', 'tr',
	'uk', 'uz', 'uz_latn', 'vn', 'zh-tw', 'zh',
];

// Common preferences start with a static list that doesn't include lang but also doesn't fire the request,
// so we need to wait until they are actually loaded by the framework
const getLangPreference = () => egw && egw.preference ? egw.preference('lang', 'common', true) : Promise.resolve();
const localizePromise = Promise.resolve().then(async() =>
{
	let langValue = await getLangPreference();
	let attempts = 0;
	while(typeof langValue === "undefined" && attempts++ < 50)
	{
		await new Promise((resolve) => setTimeout(resolve, 50));
		langValue = await getLangPreference();
	}
	const lang = typeof langValue === "string" ? langValue : String(langValue || "");
	if(l10n.indexOf(lang) >= 0)
	{
		return import(egw.webserverUrl + "/node_modules/flatpickr/dist/l10n/" + lang + ".js").then(() =>
		{
			// @ts-ignore
			flatpickr.localize(flatpickr.l10ns[lang]);
		});
	}
});

/**
 * Parse a date string into a Date object
 * Time will be 00:00:00 UTC
 *
 * @param {string} dateString
 * @returns {Date | undefined}
 */
export function parseDate(dateString, formatString?)
{
	// First try the server format
	if(dateString.substr(-1) === "Z")
	{
		try
		{
			let date = new Date(dateString);
			if(date instanceof Date)
			{
				return date;
			}
		}
		catch(e)
		{
			// Nope, that didn't parse directly
		}
	}

	formatString = formatString || <string>(window.egw.preference("dateformat") || 'Y-m-d');
	//@ts-ignore replaceAll() does not exist
	formatString = formatString.replaceAll(new RegExp('[-/\.]', 'ig'), '-');
	let parsedString = "";
	switch(formatString)
	{
		case 'd-m-Y':
			parsedString = `${dateString.slice(6, 10)}/${dateString.slice(3, 5,)}/${dateString.slice(0, 2)}`;
			break;
		case 'm-d-Y':
			parsedString = `${dateString.slice(6, 10)}/${dateString.slice(0, 2,)}/${dateString.slice(3, 5)}`;
			break;
		case 'Y-m-d':
			parsedString = `${dateString.slice(0, 4)}/${dateString.slice(5, 7,)}/${dateString.slice(8, 10)}`;
			break;
		case 'Y-d-m':
			parsedString = `${dateString.slice(0, 4)}/${dateString.slice(8, 10)}/${dateString.slice(5, 7)}`;
			break;
		case 'd-M-Y':
			parsedString = `${dateString.slice(6, 10)}/${dateString.slice(3, 5,)}/${dateString.slice(0, 2)}`;
			break;
		case 'Ymd':
			// Not a preference option, but used by some dates
			parsedString = `${dateString.slice(0, 4)}/${dateString.slice(4, 6,)}/${dateString.slice(6, 8)}`;
			break;
		default:
			parsedString = '0000/00/00';
	}

	const [year, month, day] = parsedString.split('/').map(Number);
	const parsedDate = new Date(`${year}-${month < 10 ? "0" + month : month}-${day < 10 ? "0" + day : day}T00:00:00Z`);

	// Check if parsedDate is not `Invalid Date` or that the date has changed (e.g. the not existing 31.02.2020)
	if(
		year > 0 &&
		month > 0 &&
		day > 0 &&
		parsedDate.getUTCDate() === day &&
		parsedDate.getUTCMonth() === month - 1
	)
	{
		return parsedDate;
	}
	return undefined;
}

/**
 * To parse a time into a Date object
 * Date will be 1970-01-01, time is in UTC to avoid browser issues
 *
 * @param {string} timeString
 * @returns {Date | undefined}
 */
export function parseTime(timeString)
{
	// First try the server format
	if(timeString.substr(-1) === "Z")
	{
		try
		{
			let date = new Date(timeString);
			if(date instanceof Date)
			{
				return date;
			}
		}
		catch(e)
		{
			// Nope, that didn't parse directly
		}
	}

	let am_pm = timeString.endsWith("pm") || timeString.endsWith("PM") ? 12 : 0;

	let strippedString = timeString.replaceAll(/[^0-9:]/gi, '');

	if(timeString.startsWith("12") && strippedString != timeString)
	{
		// 12:xx am -> 0:xx, 12:xx pm -> 12:xx
		am_pm -= 12;
	}

	const [hour, minute] = strippedString.split(':').map(Number);

	const parsedDate = new Date("1970-01-01T00:00:00Z");
	parsedDate.setUTCHours(hour + am_pm);
	parsedDate.setUTCMinutes(minute);

	// Check if parsedDate is not `Invalid Date` or that the time has changed
	if(
		parsedDate.getUTCHours() === hour + am_pm &&
		parsedDate.getUTCMinutes() === minute
	)
	{
		return parsedDate;
	}
	return undefined;
}

/**
 * To parse a date+time into an object
 * Time is in UTC to avoid browser issues
 *
 * @param {string} dateTimeString
 * @returns {Date | undefined}
 */
export function parseDateTime(dateTimeString)
{
	// First try some common invalid values
	if(dateTimeString === "" || dateTimeString === "0" || dateTimeString === 0)
	{
		return undefined;
	}

	// Next try server format
	if(typeof dateTimeString === "string" && dateTimeString.substr(-1) === "Z" || !isNaN(dateTimeString))
	{
		if(!isNaN(dateTimeString) && parseInt(dateTimeString) == dateTimeString)
		{
			console.warn("Invalid date/time string: " + dateTimeString);
			dateTimeString *= 1000;
		}
		try
		{
			let date = new Date(dateTimeString);
			if(date instanceof Date)
			{
				return date;
			}
		}
		catch(e)
		{
			// Nope, that didn't parse directly
		}
	}

	const date = parseDate(dateTimeString);

	let explody = dateTimeString.split(" ");
	explody.shift();
	const time = parseTime(explody.join(" "));

	if(typeof date === "undefined" || typeof time === "undefined")
	{
		return undefined;
	}
	date.setUTCHours(time.getUTCHours());
	date.setUTCMinutes(time.getUTCMinutes());
	date.setUTCSeconds(time.getUTCSeconds());
	return date;
}

/**
 * Format dates according to user preference
 *
 * @param {Date} date
 * @param [options] Intl options are available
 * 	set 'dateFormat': "Y-m-d" to specify a particular format
 * @returns {string}
 */
export function formatDate(date : Date, options = {dateFormat: ""}) : string
{
	if(!date || !(date instanceof Date))
	{
		return "";
	}
	let _value = '';
	let dateformat = options.dateFormat || <string>window.egw.preference("dateformat") || 'Y-m-d';

	let replace_map = {
		d: (date.getUTCDate() < 10 ? "0" : "") + date.getUTCDate(),
		m: (date.getUTCMonth() < 9 ? "0" : "") + (date.getUTCMonth() + 1),
		Y: "" + date.getUTCFullYear(),
		H: ("0" + date.getUTCHours()).slice(-2),
		i: ("0" + date.getUTCMinutes()).slice(-2)
	}
	if(dateformat.indexOf("M") != -1)
	{
		replace_map["M"] = flatpickr.formatDate(date, "M");
	}

	let re = new RegExp(Object.keys(replace_map).join("|"), "g");
	_value = dateformat.replace(re, function(matched)
	{
		return replace_map[matched];
	});
	return _value;
}

/**
 * Format dates according to user preference
 *
 * @param {Date} date
 * @param  [options] Intl options are available
 * 	set 'timeFormat': "12" to specify a particular format
 * @returns {string}
 */
export function formatTime(date : Date, options = {timeFormat: ""}) : string
{
	if(!date || !(date instanceof Date))
	{
		return "";
	}
	let _value = '';

	let timeformat = options.timeFormat || <string>window.egw.preference("timeformat") || "24";
	let hours = (timeformat == "12" && date.getUTCHours() > 12) ? (date.getUTCHours() - 12) : date.getUTCHours();
	if(timeformat == "12" && hours == 0)
	{
		// 00:00 is 12:00 am
		hours = 12;
	}

	_value = (timeformat == "24" && hours < 10 ? "0" : "") + hours + ":" +
		(date.getUTCMinutes() < 10 ? "0" : "") + (date.getUTCMinutes()) +
		(timeformat == "24" ? "" : (date.getUTCHours() < 12 ? " am" : " pm"));

	return _value;
}

/**
 * Format date+time according to user preference
 *
 * @param {Date} date
 * @param {import('@lion/localize/types/LocalizeMixinTypes').FormatDateOptions} [options] Intl options are available
 * 	set 'dateFormat': "Y-m-d", 'timeFormat': "12" to specify a particular format
 * @returns {string}
 */
export function formatDateTime(date : Date, options = {dateFormat: "", timeFormat: ""}) : string
{
	if(!date || !(date instanceof Date))
	{
		return "";
	}
	return formatDate(date, options) + " " + formatTime(date, options);
}

export class Et2Date extends Et2InputWidget(LitFlatpickr)
{
	static get styles()
	{
		return [
			...(super.styles ? (Array.isArray(super.styles) ? super.styles : [super.styles]) : []),
			shoelace,
			dateStyles,
			styles,
		];
	}

	/**
	 * Display the calendar inline instead of revealed as needed
	 */
	@property({type: Boolean})
	inline : boolean;

	/**
	 * Placeholder text for input
	 */
	@property({type: String})
	placeholder : string;

	/**
	 * Allow value that is not a multiple of minuteIncrement
	 *
	 * eg: 11:23 with default 5 minuteIncrement = 11:25
	 * 16:47 with 30 minuteIncrement = 17:00
	 * If false (default), it is impossible to have a time that is not a multiple of minuteIncrement.
	 * Does not affect scroll, which always goes to nearest multiple.
	 */
	@property({type: Boolean})
	freeMinuteEntry : boolean;

	// Backing storage for minDate / maxDate, which are accessors rather than plain properties
	private __minDate : Date | "" = "";
	private __maxDate : Date | "" = "";

	private _boundTooltipElements : HTMLElement[] = [];

	// Currently running init(), init() is async and can be called multiple times
	private _initPromise : Promise<void> = null;

	// We destroyed Flatpickr in disconnectedCallback() and have to re-create it when we get re-connected
	private _reinitOnConnect = false;

	constructor()
	{
		super();

		// By default, 5 minute resolution (see minuteIncrement to change resolution)
		this.freeMinuteEntry = false;

		this._onDayCreate = this._onDayCreate.bind(this);
		this._handleInputChange = this._handleInputChange.bind(this);
		this._onReady = this._onReady.bind(this);
		this._onClose = this._onClose.bind(this);
		this._handleInputKeydown = this._handleInputKeydown.bind(this);
		this.handleScroll = this.handleScroll.bind(this);
		this.init = this.init.bind(this);
	}


	connectedCallback()
	{
		super.connectedCallback();
		this._updateValueOnChange = this._updateValueOnChange.bind(this);
		this._handleCalendarChange = this._handleCalendarChange.bind(this);
		this._handleShortcutButtonClick = this._handleShortcutButtonClick.bind(this);
		// Most date widgets start hidden; defer Flatpickr construction until first interaction.
		this.addEventListener("focusin", this.init, {once: true});
		this.addEventListener("pointerdown", this.init, {once: true});

		// If we were just moved in the DOM (eg. template loaded into a framework tab), disconnectedCallback()
		// destroyed Flatpickr.  Re-create it, or the input keeps showing the raw value until the user clicks in.
		if(this._reinitOnConnect)
		{
			this._reinitOnConnect = false;
			this.updateComplete.then(() => this.init());
		}
	}

	disconnectedCallback()
	{
		super.disconnectedCallback();
		this.removeEventListener("focusin", this.init);
		this.removeEventListener("pointerdown", this.init);
		// _updateValueOnChange, _handleInputChange & _handleInputKeydown were added in init(), the input survives inside the shadow root
		// so they would pile up on every disconnect / reconnect cycle
		this.findInputField()?.removeEventListener('change', this._updateValueOnChange);
		delete this._inputElement?.flatpickr;
		this.findInputField()?.removeEventListener("input", this._handleInputChange);
		this.findInputField()?.removeEventListener("keydown", this._handleInputKeydown);

		this._boundTooltipElements.forEach(tooltipped =>
		{
			this.egw().tooltipUnbind(tooltipped)
		});
		this._boundTooltipElements.splice(0, this._boundTooltipElements.length);

		this._instance?.destroy && this._instance.destroy();
		if(this._instance)
		{
			delete this._inputNode?._flatpickr;
			this._instance = undefined;
			this._reinitOnConnect = true;
		}
	}

	async getUpdateComplete()
	{
		const more = await super.getUpdateComplete();
		await localizePromise;
		if(this.getOptions().allowInput)
		{
			await this._inputNode.updateComplete;
		}
		return more;
	}

	update(changedProperties : PropertyValueMap<any>)
	{
		super.update(changedProperties);

		// Flatpickr puts some inputs we don't have direct control over
		if(changedProperties.has("disabled") && this._inputNode)
		{
			this._inputNode.disabled = this.disabled;
			if(typeof this._inputNode.requestUpdate == "function")
			{
				this._inputNode?.requestUpdate("disabled");
				this._inputNode.shadowRoot.querySelectorAll("input").forEach(i => i.disabled = this.disabled);
			}
		}
	}

	/**
	 * Override parent to skip call to CDN
	 * @returns {Promise<void>}
	 */
	async init()
	{
		// Plain input for mobile, unless it's inline
		if(!this.getOptions().inline && typeof egwIsMobile == "function" && egwIsMobile())
		{
			return;
		}
		if(typeof this._instance !== "undefined")
		{
			return;
		}
		// Not (or no longer) in the document - starting Flatpickr now would leak its calendar into <body>, since
		// disconnectedCallback() will not run again to destroy it.  Wait for the next connectedCallback() instead.
		if(!this.isConnected)
		{
			this._reinitOnConnect = true;
			return;
		}

		// init() is async, but called from updated() and user interaction, so it may already be running.  Starting a
		// second Flatpickr would bind it to the first one's altInput and leave the first instance behind.
		if(!this._initPromise)
		{
			this._initPromise = this._initFlatpickr().finally(() => {this._initPromise = null;});
		}
		return this._initPromise;
	}

	/**
	 * Actually create Flatpickr, use init() to avoid starting this more than once
	 *
	 * @returns {Promise<void>}
	 * @protected
	 */
	protected async _initFlatpickr()
	{
		// Wait for language to be loaded
		await localizePromise;

		if(typeof this._instance === "undefined")
		{
			if(this.getOptions().allowInput)
			{
				// Change this so it uses findInputField() to get the input
				this._hasSlottedElement = true;

				// Wait for everything to be there before we start flatpickr
				await this.updateComplete;
				(typeof this._inputNode.requestUpdate == "function") && this._inputNode.requestUpdate();
				await this._inputNode.updateComplete;

				// Set flag attribute on _internal_ input - flatpickr needs an <input>
				if(this._inputNode?.shadowRoot?.querySelectorAll("input[type='text']").length == 1)
				{
					this.findInputField().setAttribute("data-input", "");
				}
				if(this.defaultDate && this._inputNode)
				{
					this._inputNode.value = flatpickr.formatDate(<Date>this.defaultDate, this.getOptions().dateFormat);
				}
			}

			// We may have been removed from the document while waiting (eg. framework tab closed while loading).
			// Same leak as above - nothing would ever destroy the instance.
			if(!this.isConnected)
			{
				this._reinitOnConnect = true;
				return;
			}

			this.initializeComponent();

			// This has to go in init() rather than connectedCallback() because flatpickr creates its nodes in
			// initializeComponent() so this._inputNode is not available before this
			this.findInputField().addEventListener('change', this._updateValueOnChange);
			this.findInputField().addEventListener("input", this._handleInputChange);
			this.findInputField().addEventListener("keydown", this._handleInputKeydown);

			// pass aria(Label|Description) to real input node
			const input = this.getInputNode();
			if (input)
			{
				input.ariaLabel = this.ariaLabel || this.placeholder;
				input.ariaDescription = this.ariaDescription || this.statustext ||
					this.egw().lang('Format')+' '+this.getOptions().altFormat.split('').map(c => {
						switch(c)
						{
							case 'Y': return this.egw().lang('Year');
							case 'm': return this.egw().lang('Month');
							case 'd': return this.egw().lang('Day');
							case 'h':
							case 'H': return this.egw().lang('Hour');
							case 'i': return this.egw().lang('Minute');
							default: return c;
						}
					}).join(' ');
			}

			// Flatpickr calendar is usually child of body, but theme is set on  so needs theme

		}
	}

	/**
	 * Override some flatpickr defaults to get things how we like it
	 *
	 * @see https://flatpickr.js.org/options/
	 * @returns {any}
	 */
	public getOptions()
	{
		let options = super.getOptions();

		options.altFormat = <string>this.egw()?.preference("dateformat") || "Y-m-d";
		options.altInput = true;
		options.allowInput = true;
		options.dateFormat = "Y-m-dT00:00:00\\Z";
		options.weekNumbers = true;
		// Wrap needs to be false because flatpickr can't look inside et2-textbox and find the <input> it wants
		// We provide it directly through findInputField()
		options.wrap = false;

		options.onDayCreate = this._onDayCreate;

		this._localize(options);

		if(this.inline)
		{
			options.inline = this.inline;
		}
		if(this.placement)
		{
			options.position = this._convert_placement(this.placement);
		}

		options.plugins = [
			// Turn on scroll wheel support
			// @ts-ignore TypeScript can't find scrollPlugin, but rollup does
			new scrollPlugin()
		];
		// Add "Ok" and "today" buttons
		const buttons = this._buttonPlugin();
		if(buttons)
		{
			options.plugins.push(buttons)
		}


		// Listen for flatpickr change so we can update internal value, needed for validation,
		// and dispatch our own "change" event for onchange="" template bindings
		options.onChange = this._handleCalendarChange;
		options.onReady = this._onReady;
		// Flatpickr takes over what was typed without telling anyone when the calendar is closed by clicking or
		// focusing something else
		options.onClose = [...this._hooks(options.onClose), this._onClose];

		// Remove inert attribute so we can work in Et2Dialog
		options.onOpen = [() =>
		{
			this._instance.calendarContainer?.removeAttribute("inert")
		}];

		options.theme = "dark";

		return options;
	}

	/**
	 * Flatpickr hooks are a single callback or a list of them, give them as a list
	 *
	 * @param hooks
	 * @returns {Hook[]}
	 */
	private _hooks(hooks : Hook | Hook[] | undefined) : Hook[]
	{
		return Array.isArray(hooks) ? hooks : (hooks ? [hooks] : []);
	}

	/**
	 * Handle click on shortcut button(s) like "Today"
	 *
	 * @param button_index
	 * @param fp Flatpickr instance
	 */
	public _handleShortcutButtonClick(button_index, fp)
	{
		switch(button_index)
		{
			case 0: // OK
				fp.close();
				break;
			default:
				fp.setDate(new Date());
		}
	}

	/**
	 * Set localize options & translations
	 * @param options
	 * @protected
	 */
	protected _localize(options)
	{
		let first_dow = <string>this.egw()?.preference('weekdaystarts', 'calendar') || 'Monday';
		const DOW_MAP = {Monday: 1, Sunday: 0, Saturday: 6};
		options.locale = {
			firstDayOfWeek: DOW_MAP[first_dow]
		};
	}

	/**
	 * For mobile, we use a plain input of the proper type
	 * @returns {string}
	 */
	_mobileInputType() : string
	{
		return "date";
	}

	/**
	 * Add "today" button below calendar
	 * @protected
	 */
	protected _buttonPlugin()
	{
		// @ts-ignore TypeScript can't find ShortcutButtonsPlugin, but rollup does
		return ShortcutButtonsPlugin({
			button: [
				{label: this.egw().lang("ok")},
				{label: this.egw().lang("Today")}
			],
			onClick: this._handleShortcutButtonClick
		})
	}

	set value(value)
	{
		// This accessor is ours, so Lit does not know the value changed: ask for the update that refreshes hasValue
		this.requestUpdate();

		if(!value || value == 0 || value == "0")
		{
			value = "";
			// LitFlatpickr's clear() wrapper always calls flatpickr's own clear() with no
			// arguments, which defaults triggerChangeEvent to true - unlike setDate() below,
			// which this same setter calls with no triggerChange arg (defaults to false).
			// Call the underlying instance directly with triggerChange=false to keep this
			// setter's two branches symmetric: a *programmatic* value reset (eg.
			// Et2Nextmatch re-applying a folder's saved filter state, or a filter reset to
			// empty) must not re-fire "change" and echo straight back into whatever set this
			// value in the first place - real accounts hit this as an infinite loop
			// (Et2Filterbox -> Et2Nextmatch.applyFilters() -> ... -> this setter -> clear() ->
			// "change" -> Et2Filterbox -> applyFilters() again, forever) whenever a filter's
			// date field legitimately resolves to empty.
			if(this._instance)
			{
				this._instance.clear(false);
				this._syncValueNode();
			}
			else
			{
				this.clear();
			}
			if(typeof egwIsMobile == "function" && egwIsMobile() && this._inputNode)
			{
				this._inputNode.value = '';
			}
			return;
		}
		let date;
		// handle relative time (eg. "+3600" or "-3600") used in calendar
		if(typeof value === 'string' && (value[0] === '+' || value[0] === '-'))
		{
			date = new Date(this.getValue());
			date.setSeconds(date.getSeconds() + parseInt(value));
		}
		else
		{
			date = new Date(value);
		}
		if(typeof egwIsMobile == "function" && egwIsMobile())
		{
			if(this._inputNode)
			{
				this._inputNode.value = isNaN(date) ? "" : this.format(date);
			}
			else
			{
				this.updateComplete.then(() =>
				{
					this._inputNode.value = isNaN(date) ? "" : this.format(date);
				});
			}
			return;
		}
		// Handle timezone offset, flatpickr uses local time
		let formatDate = new Date(date.valueOf() + date.getTimezoneOffset() * 60 * 1000);
		if(!this._instance)
		{
			this.defaultDate = formatDate;
			// Flatpickr construction is deferred until first focus/pointerdown (see
			// connectedCallback()), so there may be no live instance to hand this value to for
			// a long time - or _initFlatpickr() may already be mid-flight and not yet at the
			// point where it reads defaultDate. Write the input's raw text directly too, so the
			// field displays what was actually set right away, rather than only once Flatpickr
			// eventually initializes and happens to pick defaultDate up.
			const writeInputText = () =>
			{
				// Bail if a live instance showed up in the meantime - setDate() below will
				// already have taken care of it with the latest value, more reliably than us.
				if(this._inputNode && !this._instance && this.defaultDate)
				{
					this._inputNode.value = flatpickr.formatDate(<Date>this.defaultDate, this.getOptions().dateFormat);
				}
			};
			this._inputNode ? writeInputText() : this.updateComplete.then(writeInputText);
		}
		else
		{
			this.setDate(formatDate);
		}

		this.requestUpdate("value", this._oldValue);
	}

	get value()
	{
		if(!this._inputElement)
		{
			if(this.defaultDate)
			{
				return flatpickr.formatDate(<Date>this.defaultDate, this.getOptions().dateFormat);
			}
			if(typeof egwIsMobile == "function" && egwIsMobile() && this._inputNode?.value)
			{
				return this._inputNode?.value + "Z";
			}
			return this._inputNode?.value || '';
		}
		let value = this._inputElement.value;

		// Empty field, return ''
		if(!value)
		{
			return '';
		}

		return value;
	}

	get parse() : Function
	{
		return parseDate;
	}

	get format() : Function
	{
		// Mobile is specific about the date format, no time allowed
		if(typeof egwIsMobile == "function" && egwIsMobile())
		{
			return (date) => {return formatDate(date, {dateFormat: "Y-m-d"});};
		}
		return formatDate;
	}

	set format(_format)
	{
		// ignored, trying to fix TypeError opening a new contact
	}

	/**
	 * Inline calendars need a slot
	 *
	 * @return {TemplateResult}
	 * @protected
	 */
	// eslint-disable-next-line class-methods-use-this
	_inputGroupAfterTemplate()
	{
		return html`
            <div class="input-group__after">
                <slot name="after"></slot>
                <slot/>
            </div>
		`;
	}

	/**
	 * Update the calendar when the input value changes
	 * Otherwise, user's change will be overwritten by calendar popup when the input loses focus
	 *
	 * @param e
	 */
	_handleInputChange(e : InputEvent)
	{
		if(this.disabled || this.getOptions().inline)
		{
			return;
		}

		// Update
		const value = this.findInputField().value;

		if(value === "" && this._instance.selectedDates.length > 0)
		{
			// Update the et2-textbox so it will fail a required validation check
			this._inputNode.value = '';
			this._instance.clear();
			this.updateComplete.then(() =>
			{
				this.dispatchEvent(new Event("change", {bubbles: true}));
			});
			return;
		}
		let parsedDate = null
		try
		{
			parsedDate = this._instance.parseDate(value, this.getOptions().altFormat)
		}
		catch(e)
		{
			// Invalid date string
		}
		// What the user sees (their dateformat preference) vs. what we store and submit.
		// The et2-textbox holds the stored form: its value is what our own value getter reads
		// back, so writing the displayed form there would give a typed-in date a different value
		// than the same day picked from the calendar.  What the user typed stays visible either
		// way - that is flatpickr's separate altInput, not this.
		//
		// Format through the instance rather than flatpickr's static formatDate: the static one
		// always uses the default (English) l10n, while the text we are comparing against was
		// written into altInput by the instance.  Formats carrying a localized name (eg. "K" for
		// AM/PM in a 12-hour timeformat) would otherwise never match what is on screen.
		const displayDate = parsedDate ? this._instance.formatDate(parsedDate, this.getOptions().altFormat) : null;

		// If they typed a complete date/time, try to update flatpickr.
		// "Complete" means the text round-trips through the display format: flatpickr parses
		// every prefix of a date ("0" gives 30/04/2025 with "d/m/Y H:i"), so committing
		// whatever parses would overwrite the widget's value and fire "change" after every
		// single keystroke.  In a filter that "change" re-queries the nextmatch, which
		// re-renders and takes the focus out of the field - the user gets one character in
		// and typing a date is impossible.  Anything shorter stays a plain "input"; flatpickr
		// itself commits on blur and Enter, so a date typed in another form (eg. "1/9/2026")
		// is still picked up when the field is left.
		if(displayDate === value)
		{
			const storedDate = this._instance.formatDate(parsedDate, this.getOptions().dateFormat);
			if(// Avoid infinite loop of setting the same value back triggering another change
				this._instance.input.value !== storedDate)
			{
				try
				{
					// Can error for time-only due to missing calendar
					this._instance.setDate(value, true, this._instance.config.altFormat)
				}
				catch(e)
				{
					// Just do it again, it works the second time
					this._instance.setDate(value, true, this._instance.config.altFormat);
				}
			}
			if(this._inputNode.value !== storedDate)
			{
				// Update the et2-textbox so it has current value for any (required) validation
				this._inputNode.value = storedDate;
				// @ts-ignore
				this._inputNode.validate && (<Et2Textbox>this._inputNode).validate();
				this.updateComplete.then(() =>
				{
					this.dispatchEvent(new Event("change", {bubbles: true}));
				});
				return;
			}
		}
		this.dispatchEvent(new Event("input", {bubbles: true}));
	}

	/**
	 * Escape with the cursor in the field closes the open calendar
	 *
	 * Flatpickr leaves every key but Enter alone while the cursor is in a field that can be typed into, so the
	 * calendar would stay open.  The key is used up by closing the calendar: it is not passed on, a dialog
	 * around the field stays open and takes the next Escape.  The cursor and what was typed stay in the field,
	 * a typed date is taken over when the field is left, like without Escape.
	 *
	 * @param e
	 */
	_handleInputKeydown(e : KeyboardEvent)
	{
		if(e.key !== "Escape" || !this._instance?.isOpen || this.getOptions().inline)
		{
			return;
		}
		e.preventDefault();
		e.stopPropagation();
		this._instance.close();
	}

	/**
	 * Change handler setting modelValue for validation
	 *
	 * @param _ev
	 * @returns
	 */
	_updateValueOnChange(selectedDates : Date[], dateStr : string, instance : Instance)
	{
		this.modelValue = this.getValue();
	}

	/**
	 * flatpickr's onChange callback - fires for every real value change (a calendar pick,
	 * clear(), or a committed setDate() call from _handleInputChange), unlike _onReady's
	 * one-off startup call straight into _updateValueOnChange. Dispatch our own "change"
	 * here so onchange="" template bindings see calendar picks too, not just typed-and-parsed
	 * input (which previously only fired "change" from within _handleInputChange itself).
	 *
	 * @param selectedDates
	 * @param dateStr
	 * @param instance
	 */
	_handleCalendarChange(selectedDates : Date[], dateStr : string, instance : Instance)
	{
		this._updateValueOnChange(selectedDates, dateStr, instance);
		this._syncValueNode();

		this.updateComplete.then(() =>
		{
			this.dispatchEvent(new Event("change", {bubbles: true}));
		});
	}

	_onReady(selectedDates : Date[], dateStr : string, instance : Instance)
	{
		this._updateValueOnChange(selectedDates, dateStr, instance);
		this._syncValueNode();

		// Add any classes we have to the instance
		instance.calendarContainer.classList.add(...this.classList.values())
	}

	/**
	 * flatpickr's onClose callback - report a value flatpickr took over without a change of its own.
	 *
	 * Closing the calendar by clicking or focusing something else makes flatpickr parse what is in the field and
	 * keep it, but silently: a date typed in a form that is only complete once the field is left (eg. "1.9.2026"
	 * for 01.09.2026) would be shown and stored without anyone hearing about it.  The et2-textbox still has the
	 * value as it was last set or reported, so a difference is exactly such an unreported change.  No difference,
	 * no "change" - the field was only entered and left.
	 *
	 * Picking a day closes the calendar first and reports the change after, so the comparison waits until
	 * flatpickr is done with whatever closed the calendar.
	 *
	 * @param selectedDates
	 * @param dateStr
	 * @param instance
	 */
	_onClose(selectedDates : Date[], dateStr : string, instance : Instance)
	{
		queueMicrotask(() =>
		{
			if(this._instance === instance && this._syncValueNode())
			{
				this._handleCalendarChange(instance.selectedDates, instance.input.value, instance);
			}
		});
	}

	/**
	 * Give the et2-textbox the value flatpickr has stored
	 *
	 * flatpickr writes the stored value straight into the <input> inside the et2-textbox.  The et2-textbox draws
	 * that <input> from its own value, so as long as the two differ its next redraw puts its own, outdated value
	 * back: the field still shows a date (that is flatpickr's separate input), but our value is gone.  To be called
	 * after everything that makes flatpickr write its input without sending a change event.
	 *
	 * @returns {boolean} true if the et2-textbox had a different value
	 */
	protected _syncValueNode() : boolean
	{
		const input = <HTMLInputElement>this._instance?.input;
		const valueNode = this._valueNode;
		if(!input || !valueNode || <unknown>input === valueNode || valueNode.value === input.value)
		{
			return false;
		}
		valueNode.value = input.value;
		return true;
	}

	/**
	 * Set the selected date(s), flatpickr's own setDate()
	 *
	 * @param date in local time, as flatpickr works; use value for our UTC dates
	 * @param {boolean} triggerChange send a change event
	 * @param {string} dateStrFormat format of date, if it is a string
	 */
	setDate(date, triggerChange? : boolean, dateStrFormat? : string)
	{
		super.setDate(date, triggerChange, dateStrFormat);
		this._syncValueNode();
	}

	/**
	 * Customise date rendering
	 *
	 * @see https://flatpickr.js.org/events/
	 *
	 * @param {Date} dates Currently selected date(s)
	 * @param dStr a string representation of the latest selected Date object by the user. The string is formatted as per the dateFormat option.
	 * @param inst flatpickr instance
	 * @param dayElement
	 * @protected
	 */
	protected _onDayCreate(dates : Date[], dStr : string, inst, dayElement : HTMLElement)
	{
		//@ts-ignore flatpickr adds dateObj to days
		let date = new Date(dayElement.dateObj);
		let f_date = new Date(date.valueOf() - date.getTimezoneOffset() * 60 * 1000);
		if(!f_date)
		{
			return;
		}

		this.egw().holidays(f_date.getFullYear()).then((h) => this.set_holiday(f_date, h, dayElement));
	}

	private set_holiday(f_date : Date, holidays, element : HTMLElement)
	{
		let day_holidays = holidays[formatDate(f_date, {dateFormat: "Ymd"})]
		let tooltip = '';
		if(typeof day_holidays !== 'undefined' && day_holidays.length)
		{
			for(var i = 0; i < day_holidays.length; i++)
			{
				if(typeof day_holidays[i]['birthyear'] !== 'undefined')
				{
					element.classList.add('calBirthday');
				}
				else
				{
					element.classList.add('calHoliday');
				}
				tooltip += day_holidays[i]['name'] + "\n";
			}
		}
		if(tooltip)
		{
			this._releaseReplacedDayTooltips();
			this.egw().tooltipBind(element, tooltip);
			this._boundTooltipElements.push(element);
		}
	}

	/**
	 * Unbind the holiday tooltips of day cells flatpickr has replaced.
	 *
	 * flatpickr builds a new set of day cells every time it redraws its days (changing month or
	 * year, re-opening), while the widget stays connected. _boundTooltipElements is otherwise only
	 * emptied on disconnect, so a date widget that stays on the page (eg. a nextmatch date filter in
	 * a main window open for days) would keep every holiday cell it ever showed. A cell is still
	 * current while it is inside the calendar's days container; without a calendar nothing is
	 * released.
	 */
	private _releaseReplacedDayTooltips() : void
	{
		const daysContainer : HTMLElement | undefined = this._instance?.daysContainer;
		if(!daysContainer)
		{
			return;
		}
		this._boundTooltipElements = this._boundTooltipElements.filter(day =>
		{
			if(daysContainer.contains(day))
			{
				return true;
			}
			this.egw().tooltipUnbind(day);
			return false;
		});
	}

	/**
	 * Set the minimum allowed date
	 * @param {string | Date} min
	 */
	set_min(min : string | Date)
	{
		this.minDate = min;
	}

	get min() : Date | ""
	{
		return this.minDate;
	}

	/**
	 * Earliest date the user is allowed to choose
	 *
	 * The same thing as minDate, under the name templates use.  Flatpickr calls it minDate, the
	 * server-side widget calls it min, and both names have to work.
	 */
	@property({attribute: "min", noAccessor: true})
	set min(min : string | Date)
	{
		this.minDate = min;
	}

	get max() : Date | ""
	{
		return this.maxDate;
	}

	/**
	 * Latest date the user is allowed to choose
	 *
	 * @see min
	 */
	@property({attribute: "max", noAccessor: true})
	set max(max : string | Date)
	{
		this.maxDate = max;
	}

	/**
	 * Earliest date the user is allowed to choose, or "" for no limit
	 *
	 * Anything new Date() understands is accepted; something it cannot parse is treated as no
	 * limit rather than becoming an Invalid Date the calendar would choke on.
	 *
	 * The value has to be kept here rather than handed straight to Flatpickr: the calendar is not
	 * created until the widget is first shown (see init()), which is long after a template has set
	 * its limits, so getOptions() reads these back when it eventually does get built.
	 */
	get minDate() : Date | ""
	{
		return this.__minDate;
	}

	set minDate(min : string | Date)
	{
		const old = this.__minDate;
		this.__minDate = this._calendarDate(min);
		this._instance?.set("minDate", this.__minDate);
		this.requestUpdate("minDate", old);
	}

	/**
	 * Set the maximum allowed date
	 * @param {string | Date} max
	 */
	set_max(max : string | Date)
	{
		this.maxDate = max;
	}

	/**
	 * Latest date the user is allowed to choose, or "" for no limit
	 *
	 * @see minDate
	 */
	get maxDate() : Date | ""
	{
		return this.__maxDate;
	}

	set maxDate(max : string | Date)
	{
		const old = this.__maxDate;
		this.__maxDate = this._calendarDate(max);
		this._instance?.set("maxDate", this.__maxDate);
		this.requestUpdate("maxDate", old);
	}

	/**
	 * Our dates are UTC, Flatpickr works in local time
	 *
	 * @param date
	 * @returns {Date | ""} "" for anything that isn't a usable date
	 * @protected
	 */
	protected _calendarDate(date : string | Date) : Date | ""
	{
		if(!date)
		{
			return "";
		}
		const parsed = new Date(date);
		return isNaN(parsed.valueOf()) ? "" : new Date(parsed.valueOf() + parsed.getTimezoneOffset() * 60 * 1000);
	}


	private _convert_placement(position : "top" | "bottom" | "auto" | "") : "above" | "below" | "auto"
	{
		let placement = "auto";
		switch(position)
		{
			case "top":
				placement = "above";
				break;
			case "bottom":
				placement = "below";
				break;
		}
		return placement;
	}

	get placement() : "top" | "bottom" | "auto"
	{
		return this.__placement;
	}

	/**
	 * The preferred placement of the calendar popup can be set with the placement attribute.  The default
	 * is "auto".  Note that the actual position may vary to ensure the calendar remains in the viewport.
	 * Valid placements are "top", "bottom" or "auto".
	 */
	@property({type: String, noAccessor: true})
	set placement(new_placement : "top" | "bottom" | "auto")
	{
		if(this._instance)
		{
			this._instance.set("position", this._convert_placement(new_placement))
		}
		this.__placement = new_placement;
	}

	/**
	 * Override from flatpickr - This is the node we tell flatpickr to use
	 * It must be an <input>, flatpickr doesn't understand anything else
	 * @returns {any}
	 */
	findInputField() : HTMLInputElement
	{
		return <HTMLInputElement>this._inputNode?.shadowRoot?.querySelector('input:not([type="hidden"])');
	}

	getInputNode()
	{
		if(typeof egwIsMobile == "function" && egwIsMobile())
		{
			return super.getInputNode();
		}
		return this.findInputField();
	}

	focus()
	{
		if(!(typeof egwIsMobile == "function" && egwIsMobile()))
		{
			this.open();
		}
		this.getInputNode()?.focus();
	}

	/**
	 * The interactive (form) element.
	 * This is an et2-textbox, which causes some problems with flatpickr
	 */
	protected get _inputNode() : Et2Textbox | HTMLInputElement
	{
		if(typeof egwIsMobile == "function" && egwIsMobile())
		{
			return this.shadowRoot?.querySelector("input[type='" + this._mobileInputType() + "']");
		}
		else
		{
			return this.shadowRoot?.querySelector('et2-textbox');
		}
	}

	/**
	 * The holder of value for flatpickr
	 */
	protected get _valueNode() : Et2Textbox
	{
		return this.shadowRoot?.querySelector('et2-textbox');
	}

	/**
	 * Handle clicks on scroll buttons
	 *
	 * @param e
	 */
	public handleScroll(e)
	{
		if(e.target && !e.target.dataset.direction)
		{
			return;
		}
		e.stopPropagation();

		const direction = parseInt(e.target.dataset.direction, 10) || 1;
		this.increment(direction, "day", true);

		this.updateComplete.then(() =>
		{
			this.dispatchEvent(new Event("change", {bubbles: true}));
		});
	}

	/**
	 * Increment the current value
	 *
	 * @param {number} delta Amount of change, positive or negative
	 * @param {"day" | "hour" | "minute"} field
	 * @param {boolean} roundToDelta Round the current value to a multiple of delta before incrementing
	 * 	Useful for keeping things to a multiple of 5, for example.
	 */
	public increment(delta : number, field : "day" | "hour" | "minute", roundToDelta = true)
	{
		let date;
		if(this._inputElement.value)
		{
			date = new Date(this._inputElement.value);
			// Handle timezone offset, flatpickr uses local time
			date = new Date(date.valueOf() + date.getTimezoneOffset() * 60 * 1000);
		}
		else
		{
			// No current value - start with "now", but don't increment at all
			date = new Date();
			delta = 0;
		}
		const fieldMap = {day: "UTCDate", hour: "UTCHours", minute: "UTCMinutes"};
		const original = date["get" + fieldMap[field]]();
		// Avoid divide by 0 in case we have no current value, or delta of 0 passed in
		const roundResolution = delta || {
			day: 1,
			hour: this.getOptions().hourIncrement,
			minute: this.getOptions().minuteIncrement
		}[field];

		let bound = roundToDelta ? (Math.round(original / roundResolution) * roundResolution) : original;
		date["set" + fieldMap[field]](bound + delta);


		this.setDate(date, false, null);
	}


	protected _inputTemplate()
	{
		if(typeof egwIsMobile == "function" && egwIsMobile())
		{
			// Plain input for mobile
			return html`<input type=${this._mobileInputType()} ?disabled=${this.disabled}></input>`;
		}
		// This element gets hidden and used for value, but copied by flatpickr and used for input
		return html`
            <slot name="prefix"></slot>
            <et2-textbox exportparts="base" type="text" placeholder=${this.placeholder}
                         ?required=${this.required}
                         ?disabled=${this.disabled}
            >
                ${this._incrementButtonTemplate()}
            </et2-textbox>
            <slot name="suffix"></slot>
		`;
	}

	protected _incrementButtonTemplate()
	{
		// No increment buttons on mobile
		if(typeof egwIsMobile == "function" && egwIsMobile() || this.disabled)
		{
			return nothing;
		}

		return html`
            <div slot="suffix" class="et2-date-time__scrollbuttons" part="scrollbuttons" @click=${this.handleScroll}>
                <et2-button-icon
                        noSubmit
                        image="chevron-up"
                        data-direction="1"
                >↑
                </et2-button-icon>
                <et2-button-icon
                        noSubmit
                        image="chevron-down"
                        data-direction="-1"
                >↓
                </et2-button-icon>
            </div>`;
	}

	render()
	{

		const labelTemplate = this._labelTemplate();
		const helpTemplate = this._helpTextTemplate();

		return html`
            ${(this.getOptions().inline || typeof egwIsMobile != "function" || !egwIsMobile()) ? super.render() : nothing}
            <div
                    part="form-control"
                    class=${classMap({
                        'form-control': true,
                        'form-control--small': this.size === 'small',
                        'form-control--medium': this.size === 'medium' || typeof this.size === 'undefined',
                        'form-control--large': this.size === 'large',
                        'form-control--has-label': labelTemplate !== nothing,
                        'form-control--has-help-text': helpTemplate !== nothing
                    })}
            >
                ${labelTemplate}
                <div part="form-control-input" class="form-control-input">
                    ${this._inputTemplate()}
                </div>
                ${helpTemplate}
            </div>
		`;
	}
}

// @ts-ignore TypeScript is not recognizing that Et2Date is a LitElement
customElements.define("et2-date", Et2Date);