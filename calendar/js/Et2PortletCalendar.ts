import shoelace from "../../api/js/etemplate/Styles/shoelace";
import {css} from "lit";
import {Et2PortletFavorite} from "../../home/js/Et2PortletFavorite";

/**
 * Home portlet showing a calendar favorite: a view (day, week, month, ...) or the list
 *
 * The views fill the height they are given, so the portlet's body gives its content (the
 * template's form) the body's full height.  The template inside the form takes that height from
 * the calendar stylesheet (et2-portlet-calendar et2-template).
 */
export class Et2PortletCalendar extends Et2PortletFavorite
{
	static get styles()
	{
		return [
			...shoelace,
			...(super.styles || []),
			css`
				.card__body::slotted(*) {
					height: 100%;
				}
			`
		]
	}

}

if(!customElements.get("et2-portlet-calendar"))
{
	customElements.define("et2-portlet-calendar", Et2PortletCalendar);
}