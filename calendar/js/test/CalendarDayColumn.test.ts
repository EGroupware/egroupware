/**
 * calendar-daycol, one day (of one owner) of a time grid
 *
 * Contract: the day registers for its day list in the egw.data cache while connected (and only
 * for the list of its current date and owner), shows the cached events that belong to its owner
 * and day, places them in lanes (side by side where they overlap), puts whole-day events
 * in the all-day area as `wholeDay` says, shows a list in list mode, marks today, past days, other
 * months, holidays and birthdays, never writes into the cached records, and on a change of the day
 * list adds and removes only the events that changed.  Clicking the title asks for that day.
 *
 * Why it matters: this is where the calendar's events meet the screen; a day showing events of
 * another owner or day, or losing events on a push update, is a wrong calendar.
 *
 * Setup: calendarViewHarness (stand-in egw, data store, user 5).  Days are rendered on their own,
 * inside a container of a fixed size.
 *
 * Environment: no server.
 */
import {assert, elementUpdated, fixture, html} from "@open-wc/testing";
import {
	CURRENT_USER, dataLog, dataStore, daywiseId, event, frames, holidays, prefs, registrations, resetHarness, store,
	stubEgw, stubs, text, todayYmd, unstubEgw, until, wholeDay, addDays
} from "./calendarViewHarness";
import {CalendarDayColumn} from "../CalendarDayColumn/CalendarDayColumn";
import {forgetGroupMembers} from "../groupMembers";
import type {CalendarEvent} from "../CalendarEvent/CalendarEvent";

const D = "20261215";

async function day(date : string = D, extra : any = {}, size = "width: 20em; height: 40em") : Promise<CalendarDayColumn>
{
	const container = await fixture<HTMLElement>(html`
		<div style=${size}>
			<calendar-daycol .date=${date} .owner=${extra.owner ?? CURRENT_USER}
							 .granularity=${extra.granularity ?? 30} .wholeDay=${extra.wholeDay ?? "non-blocking"}
							 .events=${extra.events ?? []} .label=${extra.label ?? ""}
							 .ownerOptions=${extra.ownerOptions ?? null}
							 ?readonly=${!!extra.readonly}
			></calendar-daycol>
		</div>`);
	const col = container.querySelector("calendar-daycol");
	await col.updateComplete;
	return col;
}

const eventsOf = (col : CalendarDayColumn, selector = "calendar-event") =>
	Array.from(col.shadowRoot.querySelectorAll<CalendarEvent>(selector));

const titles = (col : CalendarDayColumn, selector = "calendar-event") => eventsOf(col, selector).map(e => e.value.title);

describe("calendar-daycol", () =>
{
	before(async function()
	{
		this.timeout(20000);
		await stubEgw();
	});

	after(() => unstubEgw());

	beforeEach(() => resetHarness());

	it("is the custom element calendar-daycol", () =>
	{
		assert.strictEqual(customElements.get("calendar-daycol"), CalendarDayColumn);
	});

	describe("data cache", () =>
	{
		it("registers for its day list while connected, and gives it up when disconnected", async() =>
		{
			const col = await day();
			assert.strictEqual(col.cacheId, daywiseId(D));
			assert.strictEqual(registrations(daywiseId(D)), 1);
			col.remove();
			assert.strictEqual(registrations(daywiseId(D)), 0);
		});

		it("registers for another owner's list with the owner in the id", async() =>
		{
			const col = await day(D, {owner: "6"});
			assert.strictEqual(col.cacheId, daywiseId(D, "6"));
			assert.strictEqual(registrations(daywiseId(D, "6")), 1);
		});

		it("on a change of date or owner gives up the old list and registers for the new one", async() =>
		{
			const col = await day();
			col.date = "20261216";
			await col.updateComplete;
			assert.strictEqual(registrations(daywiseId(D)), 0);
			assert.strictEqual(registrations(daywiseId("20261216")), 1);
			col.owner = "6";
			await col.updateComplete;
			assert.strictEqual(registrations(daywiseId("20261216")), 0);
			assert.strictEqual(registrations(daywiseId("20261216", "6")), 1);
			assert.deepEqual(dataLog.filter(([action]) => action === "register").map(([, uid]) => uid),
				[daywiseId(D), daywiseId("20261216"), daywiseId("20261216", "6")]);
		});

		it("shows the listed events that are cached, of its owner (checked when owner options are known) and day", async() =>
		{
			const mine = event("Mine", D, "09:00", "10:00");
			const other = event("Other owner", D, "11:00", "12:00", {participants: {"6": "A"}, owner: "6"});
			const tomorrow = event("Tomorrow", "20261216", "09:00", "10:00");
			const since_yesterday = event("Since yesterday", "20261214", "09:00", "10:00",
				{start: "2026-12-14T09:00:00Z", end: "2026-12-15T10:00:00Z"});
			store(D, [mine, other, tomorrow, since_yesterday]);
			// Listed, but not in the cache
			stubs.dataStoreUID(daywiseId(D), [mine.row_id, other.row_id, tomorrow.row_id, since_yesterday.row_id, "999"]);
			const col = await day(D, {ownerOptions: [{value: "5", label: "Demo User"}, {value: "6", label: "Second User"}]});
			await until(() => eventsOf(col).length >= 2);
			assert.sameMembers(titles(col), ["Mine", "Since yesterday"]);

			// Without owner options every participant passes
			const unchecked = await day();
			await until(() => eventsOf(unchecked).length >= 3);
			assert.sameMembers(titles(unchecked), ["Mine", "Other owner", "Since yesterday"]);
		});

		it("looks up the members of a group taking part that the owner options do not list, before the owner is checked", async() =>
		{
			forgetGroupMembers();
			const asked : number[] = [];
			const egw = (<any>window).egw;
			const had = Object.prototype.hasOwnProperty.call(egw, "accountData");
			const old = egw.accountData;
			egw.accountData = (id : number) =>
			{
				asked.push(id);
				return new Promise(resolve => setTimeout(() => resolve(id === -10 ? {"5": "Demo User", "7": "Third User"} : {"7": "Third User"}), 20));
			};
			try
			{
				const through_group = event("Through my group", D, "09:00", "10:00", {participants: {"-10": "U"}, owner: "6"});
				const other_group = event("Other group", D, "11:00", "12:00", {participants: {"-11": "U"}, owner: "6"});
				const both = event("Same group again", D, "13:00", "14:00", {participants: {"-10": "U", "6": "A"}, owner: "6"});
				store(D, [through_group, other_group, both]);
				const options = [{value: "5", label: "Demo User"}, {value: "6", label: "Second User"}];
				const col = await day(D, {ownerOptions: options});
				assert.lengthOf(eventsOf(col), 0, "nothing is shown before the members are known");
				await until(() => eventsOf(col).length >= 2);
				assert.sameMembers(titles(col), ["Through my group", "Same group again"]);
				assert.sameMembers(asked, [-10, -11], "each group is asked for once");

				// Known now: another day column shows them at once, without asking
				const again = await day(D, {ownerOptions: options});
				assert.sameMembers(titles(again), ["Through my group", "Same group again"]);
				assert.lengthOf(asked, 2);

				// Nothing is asked without owner options: every event passes
				forgetGroupMembers();
				const unchecked = await day();
				assert.lengthOf(eventsOf(unchecked), 3);
				assert.lengthOf(asked, 2);
			}
			finally
			{
				had ? egw.accountData = old : delete egw.accountData;
				forgetGroupMembers();
			}
		});

		it("on a change of the list adds and removes only what changed: the other events keep their element", async() =>
		{
			const a = event("A", D, "09:00", "10:00");
			const b = event("B", D, "11:00", "12:00");
			const c = event("C", D, "13:00", "14:00");
			store(D, [a, b]);
			const col = await day();
			const before = new Map(eventsOf(col).map(e => [e.value.title, e]));
			stubs.dataStoreUID("calendar::" + c.row_id, c);
			stubs.dataStoreUID(daywiseId(D), [a.row_id, c.row_id]);
			await col.updateComplete;
			const after = new Map(eventsOf(col).map(e => [e.value.title, e]));
			assert.sameMembers([...after.keys()], ["A", "C"]);
			assert.strictEqual(after.get("A"), before.get("A"), "A kept its element");
			assert.isFalse(before.get("B").isConnected, "B is gone");
		});

		it("never writes into the cached records", async() =>
		{
			const records = [
				event("Timed", D, "09:00", "10:00"),
				wholeDay("Whole day", D, {non_blocking: true}),
				event("Two days", D, "20:00", "08:00", {end: "2026-12-16T08:00:00Z"})
			];
			const json = JSON.stringify(records);
			records.forEach(r => Object.freeze(r));
			store(D, records);
			const col = await day();
			await until(() => eventsOf(col).length === 3);
			assert.strictEqual(eventsOf(col).length, 3);
			assert.strictEqual(JSON.stringify(records.map(r => dataStore.get("calendar::" + r.row_id))), json);
		});

		it("waits for prepareEvent and leaves out an event it answers null for", async() =>
		{
			const a = event("Wait", D, "09:00", "10:00");
			const b = event("Skip", D, "11:00", "12:00");
			store(D, [a, b]);
			let release : Function;
			const waiting = new Promise(resolve => release = resolve);
			const container = await fixture<HTMLElement>(html`
				<div style="height: 20em"><calendar-daycol .date=${D} .owner=${CURRENT_USER}
					.prepareEvent=${(e) => e.title === "Skip" ? null : waiting}></calendar-daycol></div>`);
			const col = container.querySelector("calendar-daycol");
			await col.updateComplete;
			assert.lengthOf(eventsOf(col), 0, "nothing before the wait is over");
			release();
			await until(() => eventsOf(col).length > 0);
			assert.deepEqual(titles(col), ["Wait"]);
		});

		it("an event whose record moved to another day leaves, and the day lists are stored anew", async() =>
		{
			const a = event("Moving", D, "09:00", "10:00");
			store(D, [a]);
			stubs.dataStoreUID(daywiseId("20261216"), []);
			const col = await day();
			const element = eventsOf(col)[0];
			stubs.dataStoreUID("calendar::" + a.row_id, {...a, date: "20261216", start: "2026-12-16T09:00:00Z", end: "2026-12-16T10:00:00Z"});
			await col.updateComplete;
			assert.lengthOf(eventsOf(col), 0);
			assert.isFalse(element.isConnected);
			assert.deepEqual(dataStore.get(daywiseId(D)), []);
			assert.deepEqual(dataStore.get(daywiseId("20261216")), [a.row_id]);
		});

		it("an event changed on the same day is laid out again at its new time", async() =>
		{
			const a = event("Later", D, "09:00", "10:00");
			store(D, [a]);
			const col = await day();
			const element = eventsOf(col)[0];
			stubs.dataStoreUID("calendar::" + a.row_id, {...a, start: "2026-12-15T14:00:00Z", end: "2026-12-15T15:00:00Z"});
			await col.updateComplete;
			await element.updateComplete;
			assert.strictEqual(eventsOf(col)[0], element, "kept its element");
			assert.strictEqual(element.style.getPropertyValue("--start"), "840");
		});
	});

	describe("layout", () =>
	{
		/** Events given as [title, start, end]; expected lanes as "title start-end" in minutes, one list per lane */
		const LANES : { name : string, events : string[][], lanes : string[][] }[] = [
			{name: "one event", events: [["A", "09:00", "10:00"]], lanes: [["A 540-600"]]},
			{name: "events one after the other share a lane", events: [["A", "09:00", "10:00"], ["B", "10:00", "11:00"], ["C", "13:00", "14:00"]],
				lanes: [["A 540-600", "B 600-660", "C 780-840"]]},
			{name: "overlapping events side by side", events: [["A", "09:00", "11:00"], ["B", "10:00", "12:00"]],
				lanes: [["A 540-660"], ["B 600-720"]]},
			{name: "a long event with shorter ones inside", events: [["A", "09:00", "12:00"], ["B", "09:30", "10:00"], ["C", "10:00", "11:00"]],
				lanes: [["A 540-720"], ["B 570-600", "C 600-660"]]},
			{name: "three at once", events: [["A", "09:00", "10:00"], ["B", "09:00", "10:00"], ["C", "09:30", "10:30"]],
				lanes: [["A 540-600"], ["B 540-600"], ["C 570-630"]]},
			{name: "a day does not mix with the next block of events", events: [["A", "08:00", "09:00"], ["B", "08:30", "09:30"], ["C", "12:00", "13:00"]],
				lanes: [["A 480-540", "C 720-780"], ["B 510-570"]]}
		];

		for(const {name, events, lanes: expected} of LANES)
		{
			it("places the events in lanes: " + name, async() =>
			{
				const records = events.map(([title, start, end], index) => event(title, D, start, end,
					{id: String(index + 1), row_id: String(index + 1), app_id: String(index + 1)}));
				const col = await day(D, {events: records});
				const lanes : string[][] = [];
				for(const element of eventsOf(col))
				{
					const lane = parseInt(element.style.getPropertyValue("--lane"));
					(lanes[lane] = lanes[lane] || []).push(`${element.value.title} ${element.placement.start_m}-${element.placement.end_m}`);
					assert.strictEqual(element.style.getPropertyValue("--lanes"), String(expected.length), name + ": --lanes");
					assert.strictEqual(element.style.getPropertyValue("--start"), String(element.placement.start_m));
					assert.strictEqual(element.style.getPropertyValue("--end"), String(element.placement.end_m));
				}
				assert.deepEqual(lanes.map(lane => lane.sort((a, b) => parseInt(a.split(" ")[1]) - parseInt(b.split(" ")[1]))), expected, name);
			});
		}

		it("puts non-blocking whole-day events into the all-day area, blocking ones in the grid", async() =>
		{
			const records = [
				wholeDay("Non-blocking", D, {non_blocking: true}),
				wholeDay("Blocking", D),
				wholeDay("Blocking, not mine", D, {participants: {"6": "A"}, owner: "6"}),
				event("Timed", D, "09:00", "10:00")
			];
			const col = await day(D, {events: records, owner: [CURRENT_USER, "6"]});
			assert.sameMembers(titles(col, ".daycol__all-day calendar-event"), ["Non-blocking"]);
			assert.sameMembers(titles(col, ".daycol__grid calendar-event"), ["Blocking", "Blocking, not mine", "Timed"]);

			col.wholeDay = "all";
			await col.updateComplete;
			assert.sameMembers(titles(col, ".daycol__all-day calendar-event"), ["Non-blocking", "Blocking", "Blocking, not mine"]);

			col.wholeDay = "all-but-own";
			await col.updateComplete;
			assert.sameMembers(titles(col, ".daycol__all-day calendar-event"), ["Non-blocking", "Blocking, not mine"]);
			assert.sameMembers(titles(col, ".daycol__grid calendar-event"), ["Blocking", "Timed"]);
		});

		it("in list mode shows all events as a list, in order, without all-day area", async() =>
		{
			const records = [
				event("Late", D, "16:00", "17:00"),
				wholeDay("Whole day", D, {non_blocking: true}),
				event("Early", D, "08:00", "09:00")
			];
			const col = await day(D, {events: records, granularity: 0});
			assert.isTrue(col.list);
			assert.isTrue(col.hasAttribute("list"));
			assert.deepEqual(titles(col, ".daycol__list calendar-event"), ["Whole day", "Early", "Late"]);
			assert.isTrue(eventsOf(col).every(e => e.getAttribute("layout") === "list"));
			assert.strictEqual(getComputedStyle(col.shadowRoot.querySelector(".daycol__all-day")).display, "none");
		});

		it("cuts the all-day area to its lines and marks it as overflown", async() =>
		{
			const records = Array.from({length: 12}, (_, i) => wholeDay("All day event number " + i, D, {non_blocking: true}));
			const col = await day(D, {events: records}, "width: 8em; height: 40em");
			await until(() => col.shadowRoot.querySelector(".daycol__all-day--overflown") !== null);
			assert.isNotNull(col.shadowRoot.querySelector(".daycol__all-day--overflown"));
		});

		it("keeps the overflow mark right as all-day events come and go and the day changes size", async() =>
		{
			const allDay = (n : number) => Array.from({length: n}, (_, i) => wholeDay("All day event number " + i, D, {non_blocking: true}));
			const overflown = (col : CalendarDayColumn) => col.shadowRoot.querySelector(".daycol__all-day--overflown") !== null;
			const col = await day(D, {events: allDay(1)}, "width: 8em; height: 40em");
			await frames(3);
			assert.isFalse(overflown(col), "one event fits");

			col.events = allDay(12);
			assert.isTrue(await until(() => overflown(col)), "marked once added events overflow");
			col.events = allDay(1);
			assert.isTrue(await until(() => !overflown(col)), "mark taken off once they are removed");

			// Four events: one per line at a narrow width (more than the three lines shown), side by
			// side at a wide one
			col.events = allDay(4);
			await frames(3);
			const container = <HTMLElement>col.parentElement;
			container.style.width = "4em";
			const narrow = await until(() => overflown(col));
			container.style.width = "60em";
			assert.isTrue(await until(() => !overflown(col)), "mark taken off when the day gets wider");
			assert.isTrue(narrow, "marked when the day gets narrower");
		});

		it("reads an out-of-view event's colour when it is reported, not on every render", async() =>
		{
			const records = [event("Early", D, "08:00", "09:00"), event("Late", D, "16:00", "17:00")];
			const col = await day(D, {events: records});
			const early = eventsOf(col).find(e => e.value.title === "Early");
			early.style.setProperty("--category-color", "rgb(1, 2, 3)");
			const original = window.getComputedStyle;
			let reads = 0;
			window.getComputedStyle = function(element : Element, pseudo? : string)
			{
				if(element === early)
				{
					reads++;
				}
				return original.call(window, element, pseudo);
			};
			try
			{
				(<any>col)._hiddenChanged(early, "before");
				await col.updateComplete;
				const indicator = () => col.shadowRoot.querySelector<HTMLElement>(".daycol__hidden--before");
				assert.strictEqual(indicator().style.getPropertyValue("--hidden-color"), "rgb(1, 2, 3)");
				assert.strictEqual(reads, 1, "read once, when reported");

				// Another render of the day: the colour is kept
				col.requestUpdate();
				await col.updateComplete;
				assert.strictEqual(reads, 1, "not read again for a render");

				// A new record (eg. another category): read again
				early.style.setProperty("--category-color", "rgb(4, 5, 6)");
				col.events = [{...records[0]}, records[1]];
				await col.updateComplete;
				await eventsOf(col)[0].updateComplete;
				col.requestUpdate();
				await col.updateComplete;
				assert.strictEqual(indicator().style.getPropertyValue("--hidden-color"), "rgb(4, 5, 6)");
			}
			finally
			{
				window.getComputedStyle = original;
			}
		});

		it("updates only the event that changed, when one is added, removed or goes out of view", async() =>
		{
			const records = Array.from({length: 12}, (_, i) =>
				event("Event " + i, D, String(8 + (i >> 1)).padStart(2, "0") + ":00", String(9 + (i >> 1)).padStart(2, "0") + ":30"));
			const col = await day(D, {events: records});
			await frames(2);
			const counts = new Map<CalendarEvent, number>();
			const count = () =>
			{
				for(const element of eventsOf(col))
				{
					if(!counts.has(element))
					{
						counts.set(element, 0);
						const original = element.willUpdate;
						element.willUpdate = function(changed)
						{
							counts.set(element, counts.get(element) + 1);
							return original.call(this, changed);
						};
					}
				}
			};
			const updatedOthers = (except : string[] = []) =>
				[...counts].filter(([element, n]) => n > 0 && !except.includes(element.value?.title)).map(([element]) => element.value?.title);
			count();

			// Removed: an event overlapping others, so their lanes change
			col.events = records.filter(r => r.title !== "Event 4");
			await col.updateComplete;
			await frames(2);
			assert.lengthOf(eventsOf(col), 11);
			assert.deepEqual(updatedOthers(), [], "no other event updated after a removal");

			// Added
			const added = event("Added", D, "10:00", "10:30");
			col.events = [...col.events, added];
			await col.updateComplete;
			await frames(2);
			count();
			assert.deepEqual(updatedOthers(["Added"]), [], "no other event updated after an addition");

			// Out of view: what the scroll container's controller reports
			const element = eventsOf(col).find(e => e.value.title === "Event 0");
			(<any>col)._hiddenChanged(element, "before");
			await col.updateComplete;
			await frames(2);
			assert.isNotNull(col.shadowRoot.querySelector(".daycol__hidden"), "shown as hidden above");
			assert.deepEqual(updatedOthers(["Added"]), [], "no event updated when one went out of view");

			// Moved in time: only that one
			const moved = {...records[2], start: "2026-12-15T15:00:00Z", end: "2026-12-15T16:00:00Z"};
			col.events = col.events.map(e => e.row_id === moved.row_id ? moved : e);
			await col.updateComplete;
			await frames(2);
			assert.deepEqual(updatedOthers(["Added", "Event 2"]), [], "only the moved event updated");
			assert.isAbove(counts.get(eventsOf(col).find(e => e.value.title === "Event 2")), 0, "the moved event did");
		});
	});

	describe("day states", () =>
	{
		it("marks today, past days and days of another month", async() =>
		{
			const today = todayYmd();
			const col = await day(today);
			assert.isTrue(col.today);
			assert.isTrue(col.hasAttribute("today"));
			assert.isTrue(col.shadowRoot.querySelector(".daycol__title").classList.contains("daycol__title--today"));
			assert.isFalse(col.past);

			const past = await day(addDays(today, -1));
			assert.isTrue(past.past);
			assert.strictEqual(getComputedStyle(past).getPropertyValue("--event-opacity").trim(), "0.7");

			const other = await day("20261201");
			other.referenceMonth = 11;
			await other.updateComplete;
			assert.isTrue(other.differentMonth);
			assert.isTrue(other.hasAttribute("different-month"));
		});

		it("takes the colours of another month's day from the theme (eg. a dark one)", async() =>
		{
			const other = await day("20261201");
			other.style.setProperty("--sl-color-neutral-600", "rgb(1, 2, 3)");
			other.style.setProperty("--sl-color-neutral-400", "rgb(200, 0, 0)");
			other.referenceMonth = 11;
			await other.updateComplete;
			assert.strictEqual(getComputedStyle(other.shadowRoot.querySelector(".daycol__title")).color, "rgb(1, 2, 3)");
			// A tint of the neutral colour, not a fixed light grey
			// (the day is past as well: the stronger tint)
			assert.match(getComputedStyle(other).backgroundColor, /^(rgba\(200, 0, 0, 0\.18\)|color\(srgb 0\.78\d* 0 0 \/ 0\.18\))$/);
		});

		it("carries data-date and data-owner on the host", async() =>
		{
			const col = await day(D, {owner: ["5", "6"]});
			assert.strictEqual(col.dataset.date, D);
			assert.strictEqual(col.dataset.owner, "5,6");
		});

		it("shows the date as long and short day name and day of month, or the label", async() =>
		{
			const col = await day(D);
			const title = col.shadowRoot.querySelector(".daycol__title");
			assert.strictEqual(text(title.querySelector(".daycol__long-date")), "Tuesday");
			assert.strictEqual(text(title.querySelector(".daycol__short-date")), "Tue");
			assert.match(text(title), /15$/);
			assert.strictEqual(title.getAttribute("data-date"), D);

			col.label = "Second User";
			await col.updateComplete;
			assert.strictEqual(text(col.shadowRoot.querySelector(".daycol__title")), "Second User");
			assert.isTrue(col.shadowRoot.querySelector(".daycol__title").classList.contains("daycol__title--owner"));
		});

		it("marks holidays and birthdays in the title, with their names as tooltip", async() =>
		{
			holidays[D] = [{name: "Holiday"}, {name: "Ann", birthyear: 1990}];
			const col = await day(D);
			await until(() => col.holiday);
			const title = col.shadowRoot.querySelector(".daycol__title");
			assert.isTrue(col.holiday && col.birthday);
			assert.isTrue(title.classList.contains("daycol__title--holiday"));
			assert.isTrue(title.classList.contains("daycol__title--birthday"));
			assert.strictEqual(title.getAttribute("data-holiday"), "Holiday");
			assert.strictEqual(title.getAttribute("title"), "Ann, Holiday".split(", ").sort().join(", ") === title.getAttribute("title") ? title.getAttribute("title") : "Holiday, Ann");
			assert.sameMembers(title.getAttribute("title").split(", "), ["Holiday", "Ann"]);
			assert.lengthOf(eventsOf(col), 0, "not as events");
		});

		it("shows holidays and birthdays as read-only events when the preference says so", async() =>
		{
			holidays[D] = [{name: "Holiday"}, {name: "Ann", birthyear: 1990}];
			prefs.birthdays_as_events = "holiday,birthday";
			const col = await day(D);
			await until(() => eventsOf(col).length === 2);
			const shown = eventsOf(col, ".daycol__all-day calendar-event");
			assert.sameMembers(shown.map(e => e.value.title), ["Holiday", "Ann"]);
			assert.isTrue(shown.every(e => e.readonly));
			assert.isTrue(shown.some(e => e.classList.contains("calendar_calHoliday")));
			assert.isTrue(shown.some(e => e.classList.contains("calendar_calBirthday")));
		});
	});

	describe("interaction", () =>
	{
		it("clicking the title dispatches et2-change for that day", async() =>
		{
			const col = await day(D);
			let detail = null;
			col.addEventListener("et2-change", (e : CustomEvent) => detail = e.detail);
			(<HTMLElement>col.shadowRoot.querySelector(".daycol__title")).click();
			assert.strictEqual(detail.view, "day");
			assert.strictEqual(detail.date.toISOString(), "2026-12-15T00:00:00.000Z");
			assert.strictEqual(detail.startDate.toISOString(), detail.endDate.toISOString());
		});

		it("does nothing on a click when read-only", async() =>
		{
			const col = await day(D, {readonly: true});
			let fired = false;
			col.addEventListener("et2-change", () => fired = true);
			(<HTMLElement>col.shadowRoot.querySelector(".daycol__title")).click();
			assert.isFalse(fired);
		});
	});

	describe("events out of view in list mode", () =>
	{
		it("shows 'x event(s)' for entries that do not fit, and clicking it asks for the day", async() =>
		{
			const records = Array.from({length: 20}, (_, i) => event("Entry " + i, D, String(8 + Math.floor(i / 4)).padStart(2, "0") + ":" + String((i % 4) * 15).padStart(2, "0"), "23:00"));
			const col = await day(D, {events: records, granularity: 0}, "width: 15em; height: 10em");
			await until(() => col.shadowRoot.querySelector(".daycol__hidden--after") !== null);
			const indicator = <HTMLElement>col.shadowRoot.querySelector(".daycol__hidden--after");
			assert.isNotNull(indicator);
			const count = parseInt(indicator.dataset.hidden_count);
			assert.isAbove(count, 0);
			assert.isBelow(count, 20);
			assert.include(text(indicator.querySelector(".daycol__hidden-label")), count + " event(s)");
			let detail = null;
			col.addEventListener("et2-change", (e : CustomEvent) => detail = e.detail);
			indicator.click();
			assert.strictEqual(detail?.view, "day");
		});

		it("lists an entry cut by the 'x event(s)' line under it instead of showing it cut", async() =>
		{
			const records = Array.from({length: 20}, (_, i) => event("Entry " + i, D, String(8 + Math.floor(i / 4)).padStart(2, "0") + ":" + String((i % 4) * 15).padStart(2, "0"), "23:00"));
			// A height that is not a whole number of entries above the line
			const col = await day(D, {events: records, granularity: 0}, "width: 15em; height: 10.7em");
			await until(() => col.shadowRoot.querySelector(".daycol__hidden--after") !== null);
			await frames(3);
			const indicator = <HTMLElement>col.shadowRoot.querySelector(".daycol__hidden--after");
			const line = indicator.getBoundingClientRect().top;
			const entries = Array.from(col.shadowRoot.querySelectorAll<HTMLElement>(".daycol__list calendar-event"));
			const shown = entries.filter(e => !e.hasAttribute("out-of-view"));
			assert.isAbove(shown.length, 0);
			for(const entry of shown)
			{
				assert.isAtMost(entry.getBoundingClientRect().bottom, line + 0.5, "shown entry is not cut");
			}
			assert.strictEqual(parseInt(indicator.dataset.hidden_count), entries.length - shown.length);
			assert.isTrue(entries.filter(e => e.hasAttribute("out-of-view")).every(e => getComputedStyle(e).visibility === "hidden"));
		});

		it("shows no indicator when all entries fit", async() =>
		{
			const records = [event("One", D, "09:00", "10:00"), event("Two", D, "11:00", "12:00")];
			const col = await day(D, {events: records, granularity: 0}, "width: 15em; height: 20em");
			await frames(3);
			assert.isNull(col.shadowRoot.querySelector(".daycol__hidden--after"));
		});
	});

	describe("release", () =>
	{
		it("lets go of registrations and observed events when disconnected", async() =>
		{
			const records = Array.from({length: 20}, (_, i) => event("Entry " + i, D, "09:00", "10:00"));
			store(D, records);
			const col = await day(D, {granularity: 0}, "height: 5em");
			await frames(2);
			const own = (<any>col)._ownHidden;
			assert.isAbove(own.size, 0);
			col.remove();
			assert.strictEqual(own.size, 0);
			assert.strictEqual(registrations(daywiseId(D)), 0);
		});
	});
});
