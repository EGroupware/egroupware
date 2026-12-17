/**
 * The tooltip of a calendar event, and its text for the event's accessible name
 *
 * Both are made from the event's tooltipInfo().  The tooltip is shown by egw's tooltip in the
 * document body, outside the event's shadow root, so it keeps the global calendar_calEvent*
 * classes the calendar's stylesheet styles it with.  Phrases are translated and image URLs looked
 * up with the egw object passed in; dates and times are formatted with the date widget's
 * formatDateTime(), in the user's format.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import {html, nothing, TemplateResult} from "lit";
import {unsafeHTML} from "lit/directives/unsafe-html.js";
import {et2_activateLinks} from "../../../api/js/etemplate/et2_core_common";
import {formatDateTime} from "../../../api/js/etemplate/Et2Date/Et2Date";
import {EventIcon, participantSummaryText, TooltipInfo, VideoconferenceInfo} from "../eventInfo";

/** What the tooltip needs besides its data and the egw object */
export interface TooltipContext
{
	/** Colours of the event, so the tooltip looks like it: background, border, header text */
	colors : { background : string, border : string, header : string };
	/** A mail address link was clicked; true when it was handled (opened in the mail app) */
	openMailto? : (href : string) => boolean;
	/** The video conference link was clicked */
	joinVideoconference? : (conference : VideoconferenceInfo) => void;
}

/**
 * One icon of the event
 *
 * @param icon
 * @param egw gives the image's URL and translates its label
 */
export function iconTemplate(icon : EventIcon, egw : any) : TemplateResult
{
	if("html" in icon)
	{
		// Sent by the server as it is
		return html`${unsafeHTML(icon.html)}`;
	}
	return html`
		<et2-image src=${egw.image(icon.image, icon.app)} label=${egw.lang(icon.label)}></et2-image>`;
}

/** The pieces of a text with links activated: plain text, or a link */
type LinkPiece = string | { href : string, text : string };

function linkPieces(text : any) : LinkPiece[]
{
	return et2_activateLinks(text).filter(piece => typeof piece === "string" || typeof piece === "number" || piece?.text)
		.map(piece => typeof piece === "object" ? {href: piece.href || "", text: piece.text} : "" + piece);
}

/**
 * Text with URLs and mail addresses as links (opened in a new window) and line breaks kept.  A
 * link carries its text as title too: the tooltip's stylesheet cuts a link longer than the
 * tooltip is wide.
 */
function linkedTemplate(text : any, context : TooltipContext) : TemplateResult[]
{
	const click = (event : MouseEvent) =>
	{
		const href = (<HTMLAnchorElement>event.currentTarget).href;
		if(context.openMailto?.(href))
		{
			event.preventDefault();
		}
	};
	return linkPieces(text).map(piece =>
	{
		if(typeof piece === "string")
		{
			return html`${piece.split("\n").map((line, i) => i ? html`<br>${line}` : line)}`;
		}
		const mailto = piece.href.startsWith("mailto:");
		return mailto ?
			   html`<a href=${piece.href} title=${piece.text} @click=${click}>${piece.text}</a>` :
			   html`<a href=${piece.href} title=${piece.text} target="_blank">${piece.text}</a>`;
	});
}

/**
 * Plain text of text with links activated, as the tooltip shows it
 *
 * @param text
 * @param lineBreak what a line break becomes, nothing by default
 */
export function linkedText(text : any, lineBreak = "") : string
{
	return linkPieces(text).map(piece => typeof piece === "string" ? piece.replace(/\n/g, lineBreak) : piece.text).join("");
}

/** Plain text of HTML sent by the server */
function htmlText(markup : string) : string
{
	const template = document.createElement("template");
	template.innerHTML = markup;
	return template.content.textContent;
}

/** Start and end of a multi-day event, date and time kept on one line */
const dateTime = (date : Date) =>
	formatDateTime(date).replace(" ", " ");

/**
 * The tooltip content
 *
 * @param info tooltipInfo() of the event
 * @param egw translates the labels and gives the URLs of the images
 * @param context
 */
export function tooltipTemplate(info : TooltipInfo, egw : any, context : TooltipContext) : TemplateResult
{
	const categoryIcons = info.categories.filter(c => c.icon);
	const vc = info.videoconference;
	// white-space: the tooltip box keeps the line breaks of plain text tooltips, here they would
	// keep the indentation of this template; line breaks of the description are <br>s
	return html`
		<div class="calendar_calEventTooltip ${info.statusClass} ${info.serverClass ?? ""}"
			 style="border-color: ${context.colors.border}; background-color: ${context.colors.background}; white-space: normal;">
			<div class="calendar_calEventHeaderSmall">
				${categoryIcons.length ? html`
					<div class="calendar_calEventCategoryIcons">
						${categoryIcons.map(c => html`<et2-image src=${c.icon} statustext=${c.label}></et2-image>`)}
					</div>` : nothing}
				<span style="color: ${context.colors.header}">${info.timespan}</span>
				<div class="calendar_calEventIcons">${info.icons.map(icon => iconTemplate(icon, egw))}</div>
			</div>
			<div class="calendar_calEventBody">
				<h1 class="calendar_calEventTitle">${info.title}</h1>
				<p class="calendar_calEvent_description">${linkedTemplate(info.description, context)}</p>
				<p style="margin: 2px 0px;">
					${info.times.multiday ? html`
						<span class="calendar_calEventLabel">${egw.lang("Start")}</span>:&nbsp;${dateTime(info.times.start)}
						<span class="calendar_calEventLabel">${egw.lang("End")}</span>:&nbsp;${dateTime(info.times.end)}` : html`
						<span class="calendar_calEventLabel">${egw.lang("Time")}</span>: ${info.times.timespan}`}
				</p>
				${info.location !== null ? html`
					<p>
						<span class="calendar_calEventLabel">${linkedTemplate(egw.lang("Location") + ": " + info.location, context)}</span>
						${vc ? html`
							${info.videoconferenceOnNewLine ? html`<br>` : nothing}
							<span class="calendar_calEventVideoconference" data-videoconference=${vc.room}
								  @click=${() => context.joinVideoconference?.(vc)}
							>${egw.lang("Video conference")}<et2-image src=${egw.image("videoconference", "calendar")}
																   label=${egw.lang("Join")}></et2-image></span>` : nothing}
					</p>` : nothing}
				${info.categoryText !== null ? html`
					<p><span class="calendar_calEventLabel">${egw.lang("Category")}: </span>${info.categoryText}</p>` : nothing}
				<p>
					<span class="calendar_calEventLabel">${egw.lang("Participants")}: </span>
					${info.participants.filter(group => !group.type).map(group => group.names.map(name => html`<br>${unsafeHTML(name)}`))}
				</p>
				${info.participants.filter(group => group.type).map(group => html`
					<p>
						<span class="calendar_calEventLabel">${group.type}:</span>
						${group.names.map(name => html`<br>${unsafeHTML(name)}`)}
					</p>`)}
				${info.summary ? html`<p>${participantSummaryText(info.summary, egw)}</p>` : nothing}
			</div>
		</div>`;
}

/** What separates the pieces of the tooltip's text, so they are read apart */
export const TEXT_SEPARATOR = ", ";

/**
 * The tooltip as plain text, in the order it shows it: what the event's accessible name is made
 * of.  Its pieces (time span, title, description, times, location, video conference, category,
 * the participants of each type, the status summary) are separated by TEXT_SEPARATOR, as are
 * the participants of a type; empty pieces are left out, and line breaks and runs of spaces
 * within the description and the participants' names are single spaces.
 *
 * @param info tooltipInfo() of the event
 * @param egw translates the labels
 */
export function tooltipText(info : TooltipInfo, egw : any) : string
{
	const words = (text : string) => text.replace(/\s+/g, " ").trim();
	const name = (markup : string) => words(htmlText(markup));
	const times = info.times.multiday ?
				  egw.lang("Start") + ": " + dateTime(info.times.start) + " " +
					  egw.lang("End") + ": " + dateTime(info.times.end) :
				  egw.lang("Time") + ": " + info.times.timespan;
	const location = info.location === null ? "" : linkedText(egw.lang("Location") + ": " + info.location);
	const category = info.categoryText === null ? "" : egw.lang("Category") + ": " + info.categoryText;
	// Accounts come without a type, right after the heading; the other types follow under their own
	const accounts = info.participants.filter(group => !group.type)
		.map(group => group.names.map(name).join(TEXT_SEPARATOR)).join(TEXT_SEPARATOR);
	const participants = [
		egw.lang("Participants") + ": " + accounts,
		...info.participants.filter(group => group.type)
			.map(group => group.type + ": " + group.names.map(name).join(TEXT_SEPARATOR))
	];
	return [
		info.timespan, info.title, words(linkedText(info.description, " ")), times, location,
		info.location !== null && info.videoconference ? egw.lang("Video conference") : "",
		category, ...participants, participantSummaryText(info.summary, egw)
	].map(piece => ("" + (piece ?? "")).trim()).filter(piece => piece !== "").join(TEXT_SEPARATOR);
}
