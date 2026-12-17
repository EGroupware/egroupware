import {assert} from "@open-wc/testing";
import {dayHolidays, Holiday, holidaysAsEvents, isBirthday} from "../../layout/holidays";

/**
 * Contract: the functions of layout/holidays.ts tell holidays from birthdays the way the calendar
 * shows them: an entry with a birthyear (any value, also 0 or "") is a birthday, one without is a
 * holiday; a day's list splits into both kinds in the list's order; the preference
 * birthdays_as_events decides which kinds are shown as events, and on mobile both are.
 *
 * Why it matters: day columns, the planner header and the planner rows mark days and show events
 * with these functions, so a difference here shows as a wrongly marked day or a missing event.
 *
 * Setup: plain entries; a minimal egw object answering only preference().
 *
 * Pass criteria: every result as listed; no function changes the list it is given.
 *
 * Environment: no network, no DOM.
 */

/** An egw object whose calendar preference birthdays_as_events is value */
function egwWith(value : any)
{
	return {
		preference: (name : string, app : string) => name === "birthdays_as_events" && app === "calendar" ? value : undefined
	};
}

describe("layout/holidays", () =>
{
	describe("isBirthday", () =>
	{
		it("an entry without a birthyear is a holiday", () =>
		{
			assert.isFalse(isBirthday({name: "New year"}));
			assert.isFalse(isBirthday({name: "New year", birthyear: undefined}));
		});

		it("an entry with any birthyear is a birthday", () =>
		{
			assert.isTrue(isBirthday({name: "Ann", birthyear: 1990}));
			assert.isTrue(isBirthday({name: "Ann", birthyear: "1990"}));
			assert.isTrue(isBirthday({name: "Ann", birthyear: 0}));
			assert.isTrue(isBirthday({name: "Ann", birthyear: ""}));
		});
	});

	describe("dayHolidays", () =>
	{
		it("an empty, null or undefined list gives nothing", () =>
		{
			for(const list of [[], null, undefined])
			{
				assert.deepEqual(dayHolidays(list), {holidays: [], birthdays: [], names: []}, String(list));
			}
		});

		it("a mixed list splits into both kinds, names in the list's order", () =>
		{
			const list : Holiday[] = [
				{name: "Bert", birthyear: 1975},
				{name: "Christmas Eve"},
				{name: "Ann", birthyear: 0},
				{name: "Solstice"}
			];
			const before = JSON.stringify(list);
			const day = dayHolidays(list);
			assert.deepEqual(day.holidays, [{name: "Christmas Eve"}, {name: "Solstice"}]);
			assert.deepEqual(day.birthdays, [{name: "Bert", birthyear: 1975}, {name: "Ann", birthyear: 0}]);
			assert.deepEqual(day.names, ["Bert", "Christmas Eve", "Ann", "Solstice"]);
			assert.strictEqual(JSON.stringify(list), before, "list unchanged");
		});
	});

	describe("holidaysAsEvents", () =>
	{
		const cases : [any, boolean, boolean][] = [
			[undefined, false, false],
			["", false, false],
			["holiday", true, false],
			["birthday", false, true],
			["holiday,birthday", true, true],
			[["birthday"], false, true],
			[true, true, false]
		];
		for(const [value, holidays, birthdays] of cases)
		{
			it("preference " + JSON.stringify(value), () =>
			{
				assert.deepEqual(holidaysAsEvents(egwWith(value)), {holidays, birthdays});
			});

			it("preference " + JSON.stringify(value) + " on mobile shows both", () =>
			{
				assert.deepEqual(holidaysAsEvents(egwWith(value), true), {holidays: true, birthdays: true});
			});
		}

		it("no egw object shows neither", () =>
		{
			assert.deepEqual(holidaysAsEvents(undefined), {holidays: false, birthdays: false});
		});
	});
});
