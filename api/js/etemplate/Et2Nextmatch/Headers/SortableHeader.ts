import {html} from "lit";
import {property} from "lit/decorators/property.js";
import {Et2NextmatchHeader} from "./Header";
import {customElement} from "lit/decorators/custom-element.js";
import {ET2_NEXTMATCH_SORT_EVENT, Et2NextmatchSortEventDetail} from "./events";

import styles from "./SortableHeader.styles";
type SortMode = "none" | "asc" | "desc";

/**
 * @summary Sortable nextmatch header.
 *
 * It emits `et2-nextmatch-sort` on user click, which the nextmatch handles.
 *
 * @event {CustomEvent<Et2NextmatchSortEventDetail>} et2-nextmatch-sort - Emitted when the user activates the header.
 *
 * @csspart base - Sortable header label element.
 * @csspart label - Sortable header label text.
 * @csspart sort-indicator - Visual sort direction marker.
 */
@customElement("et2-nextmatch-sortheader")
export class Et2NextmatchSortableHeader extends Et2NextmatchHeader
{
	static get styles()
	{
		return [
			...super.styles,
			styles
		];
	}

	/**
	 * Default sort direction used on first click.
	 * Anything other than DESC defaults to ASC.
	 */
	@property({type: String})
	sortmode : string = "";

	/**
	 * Current visual/apply sort mode.
	 */
	private _currentSortmode : SortMode = "none";

	/**
	 * Legacy compatibility wrapper.
	 * Legacy paths may call `set_sortmode()` before using the interface method.
	 */
	set_sortmode(mode : SortMode)
	{
		this.setSortmode(mode);
	}

	/**
	 * Apply visual sort mode from nextmatch.
	 */
	setSortmode(mode : SortMode)
	{
		this._currentSortmode = mode || "none";
		this.requestUpdate();
	}

	private _sortId() : string
	{
		return this.id || this.getAttribute("id") || "";
	}

	private _nextSortmode() : SortMode
	{
		const defaultAsc = String(this.sortmode || "").toUpperCase() !== "DESC";
		switch(this._currentSortmode)
		{
			case "none":
				return defaultAsc ? "asc" : "desc";
			case "asc":
				return defaultAsc ? "desc" : "none";
			case "desc":
				return defaultAsc ? "none" : "asc";
		}
	}

	/**
	 * Trigger sort on click and persist sort preference like legacy header does.
	 */
	_handleClick(event : MouseEvent) : boolean
	{
		if((this as any).disabled)
		{
			return false;
		}
		event.preventDefault();

		const sortId = this._sortId();
		const nextSortmode = this._nextSortmode();
		const sortEvent = new CustomEvent<Et2NextmatchSortEventDetail>(ET2_NEXTMATCH_SORT_EVENT, {
			bubbles: true,
			composed: true,
			cancelable: true,
			detail: {
				id: sortId,
				asc: nextSortmode === "none" ? undefined : nextSortmode === "asc",
				clear: nextSortmode === "none"
			}
		});
		this.dispatchEvent(sortEvent);
		return true;
	}

	/**
	 * Render sortable caption with mode classes used by existing nextmatch CSS conventions.
	 */
	render()
	{
		let indicator = "";
		switch(this._currentSortmode)
		{
			case "asc":
				indicator = "bi-caret-up-fill"
				break;
			case "desc":
				indicator = "bi-caret-down-fill"
				break;
		}

		return html`
            <span class="nextmatch_sortheader ${this._currentSortmode} ${this.label ? "" : "et2_label_empty"}"
                  part="base label">
				${this.label || ""}
			</span>
            <span class="nextmatch_sortheader--marker ${indicator}" part="sort-indicator"></span>
		`;
	}
}
