import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import {Et2Date} from "../Et2Date";

/**
 * Contract under test:
 * - When a holiday cell gets its tooltip, the tooltips of cells flatpickr has since replaced
 *   (no longer inside its days container) are unbound and forgotten.
 * - Cells still shown keep their tooltips.
 *
 * Why it matters: flatpickr builds new day cells on every redraw (changing month or year) while
 * the widget stays connected. Bound cells were kept until the widget disconnected, so a date
 * widget that stays on the page - eg. a nextmatch date filter in a main window open for days -
 * kept every holiday cell it ever showed, in its own list and in the tooltip module's.
 *
 * Setup strategy:
 * - An unconnected widget with a stand-in flatpickr instance (just its days container) and a
 *   recording egw stub; set_holiday() is called directly with holiday data, as the holidays
 *   promise from _onDayCreate() would.
 */

window.egwIsMobile = () => false;

const HOLIDAYS = {"20261225": [{name: "Christmas"}], "20270101": [{name: "New year"}]};

function createDate()
{
	const bound : Element[] = [];
	const unbound : Element[] = [];
	const date = new Et2Date();
	sinon.stub(date, "egw").returns(<any>{
		tooltipBind: (element : Element) => bound.push(element),
		tooltipUnbind: (element : Element) => unbound.push(element)
	});
	const daysContainer = document.createElement("div");
	(<any>date)._instance = {daysContainer};
	return {date, daysContainer, bound, unbound};
}

function showDay(daysContainer : HTMLElement) : HTMLElement
{
	return daysContainer.appendChild(document.createElement("span"));
}

describe("Et2Date releases holiday tooltips of replaced day cells", () =>
{
	afterEach(() => sinon.restore());

	it("unbinds cells of a month that is no longer shown", () =>
	{
		const {date, daysContainer, unbound} = createDate();
		const december = showDay(daysContainer);
		(<any>date).set_holiday(new Date("2026-12-25"), HOLIDAYS, december);

		// flatpickr moves to the next month: the old cells are replaced
		daysContainer.replaceChildren();
		const january = showDay(daysContainer);
		(<any>date).set_holiday(new Date("2027-01-01"), HOLIDAYS, january);

		assert.deepEqual(unbound, [december], "the replaced cell's tooltip must be released");
		assert.deepEqual((<any>date)._boundTooltipElements, [january], "only the shown cell may be kept");
	});

	it("keeps the tooltips of cells still shown", () =>
	{
		const {date, daysContainer, unbound, bound} = createDate();
		const christmas = showDay(daysContainer);
		const newYear = showDay(daysContainer);
		(<any>date).set_holiday(new Date("2026-12-25"), HOLIDAYS, christmas);
		(<any>date).set_holiday(new Date("2027-01-01"), HOLIDAYS, newYear);

		assert.deepEqual(unbound, [], "nothing was replaced");
		assert.deepEqual(bound, [christmas, newYear]);
		assert.deepEqual((<any>date)._boundTooltipElements, [christmas, newYear]);
	});
});
