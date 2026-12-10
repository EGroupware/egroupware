import {assert} from "@open-wc/testing";
import flatpickr from "flatpickr";

/**
 * Contract under test: Flatpickr's wheel plugin, in the build Et2Date imports, works in a current browser.
 * - It starts on a picker without a calendar (et2-date-timeonly), which has no month or year to scroll.
 * - Turning the wheel over the hour changes the hour by one, without an error.
 *
 * Why it matters: Flatpickr ships the plugin in two builds.  The one in dist/plugins throws "CustomEvent is not a
 * constructor" on every wheel event over hours, minutes or the year in a browser that has CustomEvent, which is
 * all of them; the one in dist/esm/plugins does not.  The date widgets' own tests cannot see this, the test runner
 * replaces the plugin with a stub for them.
 *
 * Setup strategy:
 * - The plugin is imported by a path put together at runtime, which the stub (matched on the written import) does
 *   not catch, and used on a plain <input> with Flatpickr directly.
 * - A WheelEvent is dispatched on the hour input; errors are collected from the window.
 *
 * Pass criteria: Flatpickr reports the plugin as loaded, the hour goes from 10 to 11 (wheel up) or 09 (wheel
 * down, browsers disagree on which direction a negative deltaY is), and no error was thrown.
 *
 * Limits: this checks the file Et2Date.ts imports, not the import line itself.
 */
describe("Flatpickr wheel plugin as used by Et2Date", () =>
{
	it("starts without a calendar and changes the hour on wheel", async() =>
	{
		const path = "/node_modules/flatpickr/dist/esm/plugins/scroll" + "Plugin.js";
		const wheelPlugin = (await import(path)).default;
		const input = document.createElement("input");
		document.body.append(input);
		const errors : string[] = [];
		const onError = (e : ErrorEvent) => errors.push(String(e.message));
		window.addEventListener("error", onError);

		const picker = flatpickr(input, {noCalendar: true, enableTime: true, time_24hr: true, plugins: [new wheelPlugin()]});
		try
		{
			assert.include(picker.loadedPlugins, "scroll", "the plugin must have started");

			picker.setDate("10:00", false, "H:i");
			picker.hourElement.dispatchEvent(new WheelEvent("wheel", {deltaY: -1, bubbles: true, cancelable: true}));
			await new Promise(resolve => setTimeout(resolve, 100));

			assert.deepEqual(errors, [], "the wheel must not throw");
			assert.include(["09", "11"], picker.hourElement.value, "the wheel changes the hour by one");
		}
		finally
		{
			window.removeEventListener("error", onError);
			picker.destroy();
			input.remove();
		}
	});
});
