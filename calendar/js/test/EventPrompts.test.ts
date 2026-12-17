import {assert} from "@open-wc/testing";
import "./CalendarAppImportStub";
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import {EventFixture, EVENTS, PSEUDO_EVENTS} from "./fixtures/events";
import {checkEventValues, ShownEventRecord} from "../eventInfo";

/** Imported through its source path, so the dev server's TypeScript is used */
const PROMPTS_SOURCE = '/calendar/js/eventPrompts.ts';

/**
 * Contract: recurPrompt() and seriesSplitPrompt() of eventPrompts.ts ask the questions of a
 * recurring event: whether to edit an occurrence as an exception or the whole series, and whether
 * to split a series before its start is changed - the dialogs with their buttons, the egw.open()
 * calls for each answer when no handler is given, and the answer and the very same record for a
 * handler.  A non-recurring event is opened at once without a question; the split question is
 * not asked for one.  Asked with an object carrying `egw` as `this`, that egw is used, and the
 * handler gets the same `this`.
 *
 * Why it matters: these questions stand between every edit, move, delete or status change of a
 * recurring event and the server.  A different button id or a missing exception=1 edits the whole
 * series where the user meant one occurrence.
 *
 * Setup: records from fixtures/events.ts through checkEventValues() (start as a Date), on
 * 2026-12-15.  Called without `this`, the functions use the calendar egw of the test window
 * (there is no opener); its lang() returns the phrase with %1... replaced, its open() opens
 * nothing and notes its arguments.  formatDate() reads the date format from window.egw, set to
 * "Y-m-d".  Et2Dialog.show_dialog() shows nothing and notes what it was asked.  Everything is put
 * back after the run.
 *
 * Pass criteria: dialogs, calls and handler answers equal the expected ones written out below.
 *
 * Environment: no network.  The split question uses the current date: the occurrences asked about
 * are in 2001 ("today") and 2099 (its date).
 */
describe('eventPrompts asks the questions about a recurring event', () =>
{
	let recurPrompt : (...args : any[]) => any, seriesSplitPrompt : (...args : any[]) => any;
	let Dialog : any;
	const globals : any = window;
	const restore : (() => void)[] = [];
	const opened : any[] = [];
	const dialogs : any[] = [];
	let calendar_egw : any;

	const lang = (text : string, ...args : any[]) => args.reduce((t, arg, i) => t.replace('%' + (i + 1), arg), text);
	const open = (...args : any[]) => { opened.push(JSON.parse(JSON.stringify(args))); };

	/** Replace obj[name] until the end of the run */
	const stub = (obj : any, name : string, value : any) =>
	{
		const had = Object.prototype.hasOwnProperty.call(obj, name);
		const old = obj[name];
		obj[name] = value;
		restore.push(() => { had ? obj[name] = old : delete obj[name]; });
	};

	const copy = (record : EventFixture) : EventFixture => JSON.parse(JSON.stringify(record));

	function prepared(name : string) : ShownEventRecord
	{
		const {start_m, end_m, ...record} = copy(EVENTS[name] ?? PSEUDO_EVENTS[name]);
		return {...checkEventValues(record), date: '20261215'};
	}

	const reset = () => { dialogs.length = opened.length = 0; };

	before(async function()
	{
		this.timeout(30000);
		({recurPrompt, seriesSplitPrompt} = await import(PROMPTS_SOURCE));
		Dialog = customElements.get('et2-dialog');

		calendar_egw = globals.egw('calendar');
		const module_egw = (await import('/api/js/jsapi/egw_global.js' as any)).egw;
		for(const egw of new Set([globals.egw, module_egw, calendar_egw]))
		{
			stub(egw, 'lang', lang);
			stub(egw, 'open', open);
			stub(egw, 'preference', (name : string) => name === 'dateformat' ? 'Y-m-d' : null);
		}
		stub(Dialog, 'show_dialog', (callback, message, title, _value, buttons, type, _icon, egw) =>
		{
			dialogs.push({callback, message, title, buttons, type, egw});
		});
	});

	after(() =>
	{
		restore.reverse().forEach(undo => undo());
	});

	afterEach(reset);

	const describeDialog = (dialog : any) => ({
		message: dialog.message,
		title: dialog.title,
		buttons: Array.isArray(dialog.buttons) ? dialog.buttons.map(b => ({...b})) : dialog.buttons,
		type: dialog.type
	});

	it('uses one calendar egw for the test window', () =>
	{
		assert.strictEqual(globals.egw('calendar'), calendar_egw, 'egw("calendar") is not cached, the stubs would not reach it');
	});

	const date = '2026-12-15T09:00:00.000Z';
	const BUTTONS = [
		{label: 'Edit exception', id: 'exception', class: 'ui-priority-primary', default: true, image: 'edit'},
		{label: 'Edit series', id: 'series', image: 'recur'},
		{label: 'Cancel', id: 'cancel', image: 'cancel'}
	];

	/** Events that are not asked about: opened at once, as [id, app, 'edit', params] */
	const OPENED_AT_ONCE : [string, any[]][] = [
		['plain timed', ['100', 'calendar', 'edit', {date}]],
		['exception of a series', ['303', 'calendar', 'edit', {date: '2026-12-15T11:00:00.000Z'}]],
		['infolog entry', ['123', 'infolog', 'edit', {date}]],
		['html special characters', ['157', 'calendar', 'edit', {date}]]
	];

	for(const [name, call] of OPENED_AT_ONCE)
	{
		it(`opens ${name} at once, also with extra data and with an own handler`, () =>
		{
			recurPrompt(prepared(name));
			assert.lengthOf(dialogs, 0);
			assert.deepEqual(opened, [call]);

			reset();
			recurPrompt(prepared(name), undefined, {extra: 'data'});
			assert.deepEqual(opened, [[call[0], call[1], 'edit', {extra: 'data', ...call[3]}]]);

			reset();
			const record = prepared(name);
			const told = [];
			recurPrompt(record, (button, data) => told.push({button, same_record: data === record}));
			assert.deepEqual(told, [{button: 'single', same_record: true}]);
			assert.deepEqual(opened, [], 'a handler takes the place of opening');
		});
	}

	/** Recurring events: the name shown in the question, and what each answer opens */
	const ASKED : [string, string, string][] = [
		['series occurrence', 'Weekly', '300:1797325200'],
		['private, not readable, with everything', 'private', '129:1797325200']
	];

	for(const [name, shownName, id] of ASKED)
	{
		it(`asks about ${name} with the name "${shownName}", and each answer opens what it should`, () =>
		{
			recurPrompt(prepared(name));
			assert.lengthOf(dialogs, 1);
			assert.deepEqual(describeDialog(dialogs[0]), {
				message: shownName + '\nDo you want to edit this event as an exception or the whole series?',
				title: 'This event is part of a series',
				buttons: BUTTONS,
				type: Dialog.QUESTION_MESSAGE
			});
			assert.strictEqual(dialogs[0].egw, calendar_egw, 'the dialog is asked with the calendar egw');
			assert.deepEqual(opened, [], 'nothing is opened before the answer');
			const expected = {
				exception: [[id, 'calendar', 'edit', {date, exception: '1'}]],
				series: [[id, 'calendar', 'edit', {date}]],
				single: [[id, 'calendar', 'edit', {date}]],
				cancel: []
			};
			for(const [button, calls] of Object.entries(expected))
			{
				reset();
				recurPrompt(prepared(name));
				dialogs[0].callback(button);
				assert.deepEqual(opened, calls, button);
			}
		});

		it(`passes extra data of the caller on when ${name} is opened`, () =>
		{
			recurPrompt(prepared(name), undefined, {extra: 'data'});
			dialogs[0].callback('series');
			assert.deepEqual(opened, [[id, 'calendar', 'edit', {extra: 'data', date}]]);
		});

		it(`tells the handler the answer and the record for ${name}, and opens nothing`, () =>
		{
			const record = prepared(name);
			const told = [];
			recurPrompt(record, (button, data) => told.push({button, same_record: data === record}));
			dialogs[0].callback('exception');
			assert.deepEqual(told, [{button: 'exception', same_record: true}]);
			assert.deepEqual(opened, []);
		});
	}

	const SPLIT_MESSAGE = 'Do you really want to change the start of this series? If you do, the original series will be ' +
		'terminated as of %1 and a new series for the future reflecting your changes will be created.';

	for(const [name, shownName] of ASKED)
	{
		for(const [when, instance, termination] of [['long ago', '2001-03-04T09:00:00Z', 'today'], ['far ahead', '2099-03-04T09:00:00Z', '2099-03-04']])
		{
			it(`asks before the series of ${name} is split for an occurrence ${when}, ending it as of ${termination}`, () =>
			{
				const record = prepared(name);
				const told = [];
				seriesSplitPrompt(record, instance, (button, data) => told.push({button, same_record: data === record}));
				assert.lengthOf(dialogs, 1);
				assert.deepEqual(describeDialog(dialogs[0]), {
					message: shownName + '\n' + SPLIT_MESSAGE.replace('%1', termination),
					title: 'This event is part of a series',
					buttons: Dialog.BUTTONS_OK_CANCEL,
					type: Dialog.WARNING_MESSAGE
				});
				assert.deepEqual(told, [], 'nothing told before the answer');
				dialogs[0].callback('ok');
				assert.deepEqual(told, [{button: 'ok', same_record: true}]);
			});
		}
	}

	it('does not ask before an event that does not repeat is split', () =>
	{
		for(const name of ['plain timed', 'exception of a series', 'infolog entry', 'html special characters'])
		{
			const told = [];
			seriesSplitPrompt(prepared(name), '2099-03-04T09:00:00Z', button => told.push(button));
			assert.lengthOf(dialogs, 0, name);
			assert.deepEqual(told, [], name);
		}
	});

	it('does not change the extra parameters it is given', () =>
	{
		const extra = {extra: 'data'};
		recurPrompt(prepared('series occurrence'), undefined, extra);
		dialogs[0].callback('exception');
		assert.deepEqual(opened[0][3], {extra: 'data', date: '2026-12-15T09:00:00.000Z', exception: '1'});
		assert.deepEqual(extra, {extra: 'data'});
	});

	it('uses the egw of the object it is called with, and calls the handler with it', () =>
	{
		const own_opened = [];
		const own_egw = {lang: (text : string) => 'own:' + text, open: (...args) => own_opened.push(args)};
		const context = {egw: () => own_egw};
		const record = prepared('series occurrence');
		let handler_this;

		recurPrompt.call(context, record);
		assert.match(dialogs[0].message, /^Weekly\nown:Do you want/);
		assert.strictEqual(dialogs[0].egw, own_egw);
		dialogs[0].callback('series');
		assert.lengthOf(own_opened, 1);
		assert.deepEqual(opened, [], 'the calendar egw opened something');

		reset();
		recurPrompt.call(context, record, function() { handler_this = this; });
		dialogs[0].callback('cancel');
		assert.strictEqual(handler_this, context);

		reset();
		handler_this = undefined;
		recurPrompt.call(context, prepared('plain timed'), function() { handler_this = this; });
		assert.strictEqual(handler_this, context, 'non-recurring: handler called at once with the same this');
	});

	it('asks before a series is split, and tells the handler the answer', () =>
	{
		const record = prepared('series occurrence');
		const told = [];
		seriesSplitPrompt(record, new Date('2099-03-04T09:00:00Z'), (button, data) => told.push([button, data]));
		assert.lengthOf(dialogs, 1);
		assert.strictEqual(dialogs[0].title, 'This event is part of a series');
		assert.strictEqual(dialogs[0].message, 'Weekly\nDo you really want to change the start of this series? If you do, ' +
			'the original series will be terminated as of 2099-03-04 and a new series for the future reflecting your changes will be created.');
		assert.strictEqual(dialogs[0].buttons, Dialog.BUTTONS_OK_CANCEL);
		assert.strictEqual(dialogs[0].type, Dialog.WARNING_MESSAGE);
		assert.deepEqual(told, [], 'nothing told before the answer');
		dialogs[0].callback('cancel');
		assert.lengthOf(told, 1);
		assert.strictEqual(told[0][0], 'cancel');
		assert.strictEqual(told[0][1], record);

		reset();
		seriesSplitPrompt(record, '2001-03-04T09:00:00Z', () => {});
		assert.include(dialogs[0].message, 'terminated as of today and');
	});
});
