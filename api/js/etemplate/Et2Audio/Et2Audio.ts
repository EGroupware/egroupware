/**
 * EGroupware eTemplate2 - Audio player WebComponent
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {css, html, LitElement, nothing, PropertyValues} from "lit";
import {customElement} from "lit/decorators/custom-element.js";
import {property} from "lit/decorators/property.js";
import {Et2Widget} from "../Et2Widget/Et2Widget";

/**
 * @summary Plays an audio file with the browser's own audio player.
 *
 * A thin wrapper around a native `<audio>` element: `src` is the url to play, and play(),
 * pause(), currentTime() and seek() control it from code.
 *
 * Templates may still use the bare `<audio>` tag: the server serves it as `<et2-audio>`.
 *
 * @csspart base - The wrapper around the audio element.
 * @csspart audio - The native audio element.
 */
@customElement("et2-audio")
export class Et2Audio extends Et2Widget(LitElement)
{
	static get styles()
	{
		return [
			...super.styles,
			css`
				:host {
					display: block;
				}

				.audio__player {
					display: block;
					width: 100%;
					outline: none;
				}

				/* only a play button, the whole control bar on hover */
				.audio--autohide {
					width: 2.25em;
					height: 2.25em;
					overflow: hidden;
					border: var(--sl-input-border-width) solid var(--sl-input-border-color);
					border-radius: var(--sl-border-radius-medium);
					transition: width 1s 1s;
				}

				.audio--autohide:hover {
					width: 18em;
				}

				.audio--autohide .audio__player {
					width: 18em;
					height: 2.25em;
				}
			`
		];
	}

	/**
	 * Url of the audio to play
	 */
	@property({type: String})
	src : string = "";

	/**
	 * Mime type of the audio, eg. "audio/mpeg"
	 */
	@property({type: String})
	srcType : string = "";

	/**
	 * Mute the audio
	 */
	@property({type: Boolean})
	muted : boolean = false;

	/**
	 * Start playing as soon as the audio is loaded
	 */
	@property({type: Boolean})
	autoplay : boolean = false;

	/**
	 * Hide the player's controls (play / pause button, time line, volume)
	 */
	@property({type: Boolean})
	noControls : boolean = false;

	/**
	 * Play the audio again and again
	 */
	@property({type: Boolean})
	loop : boolean = false;

	/**
	 * Only show a play button, and the whole control bar while hovering
	 */
	@property({type: Boolean})
	autohide : boolean = false;

	/**
	 * What to load before the audio is played: "none", "metadata" or "auto"
	 */
	@property({type: String})
	preload : "none" | "metadata" | "auto" = "auto";

	/**
	 * The native `<audio>` element
	 */
	get audio() : HTMLAudioElement
	{
		return this.shadowRoot?.querySelector("audio") ?? null;
	}

	set_src(_value : string)
	{
		this.src = _value;
	}

	updated(changedProperties : PropertyValues)
	{
		super.updated(changedProperties);

		// muted is only read as an attribute when the element is created, a change needs the property
		if(changedProperties.has("muted") && this.audio)
		{
			this.audio.muted = this.muted;
		}
	}

	/**
	 * Start playing
	 *
	 * @return the promise of the native play()
	 */
	play() : Promise<void>
	{
		return this.updateComplete.then(() => this.audio.play());
	}

	pause()
	{
		this.audio?.pause();
	}

	/**
	 * Current playback position in seconds
	 */
	currentTime() : number
	{
		return this.audio?.currentTime ?? 0;
	}

	/**
	 * Jump to a playback position
	 *
	 * @param _time position in seconds
	 */
	seek(_time : number)
	{
		if(this.audio)
		{
			this.audio.currentTime = _time;
		}
	}

	render()
	{
		return html`
			<div class="audio ${this.autohide ? "audio--autohide" : ""}" part="base">
				<audio
					class="audio__player"
					part="audio"
					src=${this.src || nothing}
					type=${this.srcType || nothing}
					preload=${this.preload || nothing}
					?controls=${!this.noControls}
					?autoplay=${this.autoplay}
					?muted=${this.muted}
					?loop=${this.loop}
				></audio>
			</div>
		`;
	}
}
