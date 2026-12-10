/**
 * EGroupware eTemplate2 - Countdown timer WebComponent
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {css, html, LitElement, nothing} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {state} from "lit/decorators/state.js";
import {Et2Widget} from "../Et2Widget/Et2Widget";

type CountdownUnit = "days" | "hours" | "minutes" | "seconds";
const UNITS : CountdownUnit[] = ["days", "hours", "minutes", "seconds"];

/**
 * @summary Counts down a number of seconds, showing the days, hours, minutes and seconds left.
 *
 * The value is the duration in seconds.  The server-side widget converts an expiry date in the
 * content into that duration, so the countdown does not depend on the clock or timezone of the
 * user's computer.  Setting a new value restarts the countdown; an empty value shows nothing.
 *
 * `onFinish` runs once the countdown reaches zero.  `onAlarm` runs when the seconds left reach one
 * of the `alarm` values.
 *
 * Templates may still use the bare `<countdown>` tag: the server serves it as `<et2-countdown>`.
 *
 * @csspart base - The wrapper around the units.
 * @csspart unit - Each unit, eg. "3h".  The unit's name is also a part: days, hours, minutes and seconds.
 */
@customElement("et2-countdown")
export class Et2Countdown extends Et2Widget(LitElement)
{
	static get styles()
	{
		return [
			...super.styles,
			css`
				:host {
					display: block;
				}

				.countdown {
					display: flex;
					flex-wrap: wrap;
					align-items: baseline;
					gap: 0 0.5em;
				}
			`
		];
	}

	/**
	 * Seconds left
	 */
	@property({type: Number, noAccessor: true})
	set value(_value : number | string)
	{
		const oldValue = this._value;
		const seconds = (_value === null || _value === "" || typeof _value === "undefined") ? NaN : parseInt(String(_value));
		this._value = isNaN(seconds) ? null : seconds;
		this.requestUpdate("value", oldValue);

		this._end = this._value === null ? null : Date.now() + this._value * 1000;
		this._lastAlarm = null;
		this._tick();
		this._startTimer();
	}

	get value() : number | null
	{
		return this._value;
	}

	/**
	 * "s" shows the unit's initial letter (3d 4h), "l" the whole word (3 days 4 hours)
	 */
	@property({type: String})
	format : "s" | "l" = "s";

	/**
	 * Show the leading units that are zero, eg. "0d 0h 5m 3s" instead of "5m 3s"
	 */
	@property({type: Boolean})
	showEmpties : boolean = false;

	/**
	 * How many units to show, counted from the first one that is not zero, eg. 2 shows days and hours
	 * but not minutes and seconds while days are left.  0 shows all.
	 */
	@property({type: Number})
	precision : number = 0;

	/**
	 * Seconds left at which to run onAlarm: a number, or a list of them
	 */
	@property({type: Object, noAccessor: true})
	set alarm(_alarm : number | string | number[] | { [key : string] : number })
	{
		const oldValue = this._alarm;
		this._alarm = _alarm;
		this._alarms = new Set();
		if(Array.isArray(_alarm) || _alarm && typeof _alarm === "object")
		{
			Object.values(_alarm).forEach(a => this._addAlarm(a));
		}
		else
		{
			this._addAlarm(_alarm);
		}
		this.requestUpdate("alarm", oldValue);
	}

	get alarm()
	{
		return this._alarm;
	}

	/**
	 * Runs when the countdown reaches zero
	 */
	@property({type: Function})
	onFinish : Function;

	/**
	 * Runs when the seconds left reach an alarm value
	 */
	@property({type: Function})
	onAlarm : Function;

	/**
	 * Time left on the display, in seconds
	 */
	@state()
	private _left : number = null;

	private _value : number = null;
	private _alarm : any = "";
	private _alarms : Set<number> = new Set();
	private _lastAlarm : number = null;
	// when the countdown reaches zero, in ms since the epoch
	private _end : number = null;
	private _timer : ReturnType<typeof setInterval> = null;

	connectedCallback()
	{
		super.connectedCallback();
		// eg. moved to another parent: keep counting
		this._startTimer();
	}

	disconnectedCallback()
	{
		super.disconnectedCallback();
		this._stopTimer();
	}

	private _addAlarm(_alarm)
	{
		const seconds = parseInt(_alarm);
		if(!isNaN(seconds) && seconds > 0)
		{
			this._alarms.add(seconds);
		}
	}

	private _startTimer()
	{
		this._stopTimer();
		if(this._end === null || !this.isConnected)
		{
			return;
		}
		this._timer = setInterval(() => this._tick(true), 1000);
	}

	private _stopTimer()
	{
		if(this._timer)
		{
			clearInterval(this._timer);
			this._timer = null;
		}
	}

	/**
	 * Update the time left, and run the alarm and finish callbacks when due
	 *
	 * @param callbacks false for the display only, eg. when the value is set
	 */
	private _tick(callbacks = false)
	{
		if(this._end === null)
		{
			this._left = null;
			return;
		}
		const left = Math.max(0, Math.floor((this._end - Date.now()) / 1000));
		this._left = left;
		if(!callbacks)
		{
			return;
		}
		if(left <= 0)
		{
			this._end = null;
			this._stopTimer();
			if(typeof this.onFinish === "function")
			{
				this.onFinish();
			}
			return;
		}
		// the timer can skip or repeat a second: check the seconds since the last tick, each only once,
		// but not the hours a suspended computer slept through
		const from = this._lastAlarm === null ? left : Math.min(this._lastAlarm - 1, left + 2);
		for(let second = from; second >= left; --second)
		{
			if(this._alarms.has(second) && typeof this.onAlarm === "function")
			{
				this.onAlarm();
				break;
			}
		}
		this._lastAlarm = left;
	}

	/**
	 * Stop counting down, without running onFinish
	 */
	stop()
	{
		this._end = null;
		this._stopTimer();
	}

	set_value(_value : number | string)
	{
		this.value = _value;
	}

	private _indicator(_unit : CountdownUnit) : string
	{
		const label = this.egw().lang(_unit);
		return this.format === "s" ? label.substring(0, 1) : " " + label;
	}

	/**
	 * Units to show for the given seconds left
	 */
	private _visibleUnits(_left : number) : [CountdownUnit, number][]
	{
		const values : [CountdownUnit, number][] = [
			["days", Math.floor(_left / 86400)],
			["hours", Math.floor(_left % 86400 / 3600)],
			["minutes", Math.floor(_left % 3600 / 60)],
			["seconds", _left % 60],
		];
		const first = values.findIndex(([, value]) => value > 0);
		let start = this.showEmpties ? 0 : (first === -1 ? values.length : first);
		let end = values.length;
		if(this.precision > 0)
		{
			start = first === -1 ? values.length : first;
			end = Math.min(values.length, start + Number(this.precision));
		}
		return values.slice(start, end);
	}

	render()
	{
		if(this._left === null)
		{
			return nothing;
		}
		return html`
			<div class="countdown" part="base" role="timer">
				${this._visibleUnits(this._left).map(([unit, value]) => html`
					<span class="countdown__${unit}" part="unit ${unit}">${value}${this._indicator(unit)}</span>
				`)}
			</div>
		`;
	}
}
