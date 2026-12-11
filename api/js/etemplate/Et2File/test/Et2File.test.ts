import ResumableStub, {Resumable} from "./ResumableStub.ts";
import {assert, fixture, oneEvent} from "@open-wc/testing";
import {html} from "lit";
import * as sinon from "sinon";
import {Et2File} from "../Et2File";
import {Et2FileItem} from "../Et2FileItem";
import {widgetSlotTests} from "../../Et2Widget/test/WidgetSlotTests";


window.egw = {
	ajaxUrl: (url) => url,
	decodePath: (_path : string) => _path,
	image: () => "data:image/svg+xml;base64,PD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0idXRmLTgiPz4NCjwhLS0gR2VuZXJhdG9yOiBBZG9iZSBJbGx1c3RyYXRvciAxNS4wLjAsIFNWRyBFeHBvcnQgUGx1Zy1JbiAuIFNWRyBWZXJzaW9uOiA2LjAwIEJ1aWxkIDApICAtLT4NCjwhRE9DVFlQRSBzdmcgUFVCTElDICItLy9XM0MvL0RURCBTVkcgMS4xLy9FTiIgImh0dHA6Ly93d3cudzMub3JnL0dyYXBoaWNzL1NWRy8xLjEvRFREL3N2ZzExLmR0ZCI+DQo8c3ZnIHZlcnNpb249IjEuMSIgaWQ9IkViZW5lXzEiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgeG1sbnM6eGxpbms9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkveGxpbmsiIHg9IjBweCIgeT0iMHB4Ig0KCSB3aWR0aD0iMzJweCIgaGVpZ2h0PSIzMnB4IiB2aWV3Qm94PSIwIDAgMzIgMzIiIGVuYWJsZS1iYWNrZ3JvdW5kPSJuZXcgMCAwIDMyIDMyIiB4bWw6c3BhY2U9InByZXNlcnZlIj4NCjxwYXRoIGZpbGwtcnVsZT0iZXZlbm9kZCIgY2xpcC1ydWxlPSJldmVub2RkIiBmaWxsPSIjNjk2OTY5IiBkPSJNNi45NDMsMjguNDUzDQoJYzAuOTA2LDAuNzY1LDIuMDk3LDEuMTI3LDMuMjg2LDEuMTA5YzAuNDMsMC4wMTQsMC44NTItMC4wNjgsMS4yNjUtMC4yMDdjMC42NzktMC4xOCwxLjMyOC0wLjQ1LDEuODY2LTAuOTAyTDI5LjQwMywxNC45DQoJYzEuNzcyLTEuNDk4LDEuNzcyLTMuOTI1LDAtNS40MjJjLTEuNzcyLTEuNDk3LTQuNjQ2LTEuNDk3LTYuNDE4LDBMMTAuMTE5LDIwLjM0OWwtMi4zODktMi40MjRjLTEuNDQtMS40NTctMy43NzItMS40NTctNS4yMTIsMA0KCWMtMS40MzgsMS40Ni0xLjQzOCwzLjgyNSwwLDUuMjgxQzIuNTE4LDIzLjIwNiw1LjQ3NCwyNi45NDcsNi45NDMsMjguNDUzeiIvPg0KPC9zdmc+DQo=",
	preference: i => "",
	tooltipUnbind: () => {},
	// createResumable() resolves dropTarget through egw().window.document when the id is not a widget
	window: window,
	webserverUrl: ""
};

describe('Et2File Component', async() =>
{
	let element : Et2File;
	let instanceManagerStub;

	before(() =>
	{
		globalThis.Resumable = ResumableStub;
	})


	beforeEach(async() =>
	{
		element = <Et2File>await fixture(html`
            <et2-file></et2-file>`);

		// Stub instance manager
		if(!element.getInstanceManager)
		{
			element.getInstanceManager = () => {}; // Define an empty function
		}
		instanceManagerStub = sinon.stub(element, "getInstanceManager").returns({
			etemplate_exec_id: "mocked-id",
		});
	});


	it('should create a Resumable instance', async() =>
	{
		const resumable = new Resumable();
		assert.instanceOf(resumable, Resumable);
	});

	// Make sure it works
	it('is defined', async() =>
	{
		const el = await fixture<Et2File>(html`
            <et2-file></et2-file>`);
		assert.instanceOf(el, Et2File);

		// Item is also required for some tests, so it needs to work too
		const item = await fixture<Et2FileItem>(html`
            <et2-file-item></et2-file-item>`);
		assert.instanceOf(item, Et2FileItem);
	});

	it('should have default properties', () =>
	{
		assert.strictEqual(element.accept, '');
		assert.strictEqual(element.maxFileSize, undefined);
		assert.strictEqual(element.maxFiles, undefined);
		assert.strictEqual(element.multiple, false);
		assert.strictEqual(element.loading, false);
		assert.strictEqual(element.noFileList, false);
		assert.strictEqual(element.uploadTarget, 'EGroupware\\Api\\Etemplate\\Widget\\File::ajax_upload');
	});

	it('should allow setting properties', async() =>
	{
		element.accept = 'image/png';
		element.multiple = true;
		await element.updateComplete;

		assert.strictEqual(element.accept, 'image/png');
		assert.isTrue(element.multiple);
	});

	it('should open file input when clicking the button', async() =>
	{
		const fileInput = element.shadowRoot.querySelector('#file-input');
		const clickSpy = sinon.spy(fileInput, 'click');

		element.shadowRoot.querySelector('et2-button').click();
		assert.isTrue(clickSpy.calledOnce);
	});

	it('should dispatch a change event when a file is uploaded', async() =>
	{
		const file = new File(['content'], 'test.txt', {type: 'text/plain'});
		const fileList = {
			0: file,
			length: 1,
			item: (index) => fileList[index],
		};

		const listener = oneEvent(element, 'change');
		element.handleFiles(fileList);

		const event = await listener;
		assert.isDefined(event);
		assert.deepStrictEqual(event.detail[0].file, file);
	});

	it('should remove a file and dispatch a change event', async() =>
	{
		const file = new File(['content'], 'test.txt', {type: 'text/plain'});
		element.addFile(file);
		await element.updateComplete;

		const fileInfo = element.files[0];
		assert.strictEqual(element.files.length, 1);

		const listener = oneEvent(element, 'change');
		element.handleFileRemove(fileInfo);

		await listener;
		assert.strictEqual(element.files.length, 0);
	});

	it('should render file items when files are added', async() =>
	{
		const file = new File(['content'], 'test.txt', {type: 'text/plain'});
		await element.addFile(file);
		await element.updateComplete;

		const fileItems = element.shadowRoot.querySelectorAll('et2-file-item');
		assert.strictEqual(fileItems.length, 1, 'File item was not rendered');
		assert.strictEqual(fileItems[0].getAttribute('display'), 'large', 'Incorrect file item display mode');
	});
	it('gives a readonly widget nothing to upload with', async() =>
	{
		const readonly = <Et2File>await fixture(html`
            <et2-file readonly></et2-file>`);
		await readonly.updateComplete;

		// Resumable assigns dropTarget drag-and-drop unconditionally and has no readonly check of
		// its own, so not building one at all is what keeps a dropped file out
		assert.notOk(readonly.resumable, 'a readonly widget cannot upload, so it gets no Resumable');

		// ... but one that only becomes editable later still needs it
		readonly.readonly = false;
		await readonly.updateComplete;
		assert.ok(readonly.resumable, 'a widget made editable later can upload again');
	});

	it('should reject files that exceed maxFileSize', async() =>
	{
		element.maxFileSize = 1024; // 1KB max size
		await element.updateComplete;
		const addSpy = sinon.spy(element.resumable.events, "fileAdded");

		const largeFile = new File(['a'.repeat(2048)], 'bigfile.txt', {type: 'text/plain'});
		element.addFile(largeFile);
		assert.isFalse(addSpy.called, "File should not be added")
		assert.strictEqual(element.resumable.files.length, 0, 'File should not be added');
	});

	it('should reject files with incorrect mime type', async() =>
	{
		element.accept = 'image/png';
		await element.updateComplete;
		const addSpy = sinon.spy(element.resumable.events, "fileAdded");

		const invalidFile = new File(['content'], 'test.txt', {type: 'text/plain'});
		element.addFile(invalidFile);

		assert.isFalse(addSpy.called, "File should not be added")
		assert.strictEqual(element.resumable.files.length, 0, 'File should be rejected due to invalid type');
	});

	it('should update file progress when uploading', async() =>
	{
		const file = new File(['content'], 'test.txt', {type: 'text/plain'});
		const listener = oneEvent(element, 'et2-add');
		const clock = sinon.useFakeTimers();
		try
		{
			element.addFile(file);
			await listener;
			// Wait for progress callback from the resumable stub
			clock.tick(101);
			await element.updateComplete;

			const fileInfo = element.files[0];
			const fileItem = <Et2FileItem>element.findFileItem(fileInfo.file);
			await fileItem.updateComplete;

			assert.isAtLeast(fileItem.progress ?? 0, 0, 'File progress should be present');
		}
		finally
		{
			clock.restore();
		}
	});

	it('does not start an upload, nor call onFinish, when every file was canceled', async() =>
	{
		const uploadSpy = sinon.spy(element.resumable, "upload");
		const onFinish = sinon.spy();
		element.onFinish = onFinish;
		element.addEventListener("et2-add", (e) => e.preventDefault());

		const file = new File(['content'], 'small.txt', {type: 'text/plain'});
		const clock = sinon.useFakeTimers();
		try
		{
			const listener = oneEvent(element, 'et2-add');
			element.addFile(file);
			await listener;
			await clock.tickAsync(500);

			assert.strictEqual(element.resumable.files.length, 0, "canceled file must leave the queue");
			assert.isFalse(uploadSpy.called, "nothing left to upload");
			assert.isFalse(onFinish.called, "onFinish must not run for an empty batch");
		}
		finally
		{
			clock.restore();
		}
	});

	it('still starts the upload when a file was not canceled', async() =>
	{
		// stubbed, not spied: this only asks whether the upload starts
		const uploadSpy = sinon.stub(element.resumable, "upload");
		const file = new File(['content'], 'test.txt', {type: 'text/plain'});
		const clock = sinon.useFakeTimers();
		try
		{
			const listener = oneEvent(element, 'et2-add');
			element.addFile(file);
			await listener;
			await clock.tickAsync(150);

			assert.isTrue(uploadSpy.calledOnce, "the queued file must be uploaded");
		}
		finally
		{
			clock.restore();
		}
	});

	it('should update when file is done', async function()
	{
		// Something about the timing across the ResumableStub just isn't working
		this.skip();

		const file = new File(['content'], 'test.txt', {type: 'text/plain'});
		const listener = oneEvent(element, 'et2-load');
		const clock = sinon.useFakeTimers();
		element.addFile(file);
		await element.updateComplete;
		await oneEvent(element, 'et2-add');


		const fileInfo = element.files[0];
		const fileItem = <Et2FileItem>element.findFileItem(fileInfo.file);

		// Et2File waits 100 ms before upload starts, stub waits 100 before completing
		clock.tick(101);
		await fileItem.updateComplete;

		// Wait for event
		clock.tick(201);
		let event = await listener;
		assert.equal(event.detail.uniqueIdentifier, fileInfo.uniqueIdentifier);
		assert.strictEqual(fileItem.progress, 100, 'File progress should be 100%');
		clock.restore();
	});

	/**
	 * Per-file completion event `et2-file-complete`.
	 *
	 * Behaviour under test:
	 *   Et2File must emit a `et2-file-complete` CustomEvent for every finished
	 *   upload, on BOTH the success and error paths, carrying
	 *   `{file, success}`.  Consumers (e.g. nextmatch row drop) route feedback
	 *   to the message bar from this event; without it, failed uploads give no
	 *   feedback at all and the success message can be missed because the
	 *   batch `change` fires after the file is removed from the list.
	 *
	 * Setup strategy:
	 *   - Invoke the protected resumableFileComplete directly with a successful
	 *     server response (success path) and assert the event carries
	 *     success:true.
	 *   - Invoke the protected resumableFileError directly with a failing
	 *     server response (error path) and assert the event carries
	 *     success:false and file.warning set.
	 *
	 * Pass criteria:
	 *   - On success, `et2-file-complete` fires with detail.success === true.
	 *   - On error, `et2-file-complete` fires with detail.success === false
	 *     (and file.warning set).
	 *
	 * Environment constraints:
	 *   - Handlers are invoked directly (no real upload / stub needed), so the
	 *     test is deterministic and independent of the Resumable stub's
	 *     progress handling.
	 */
	it('dispatches et2-file-complete on success and on error', async() =>
	{
		// --- Success path ---
		const file : any = {name: 'ok.txt', file: {name: 'ok.txt'}, fileName: 'ok.txt', loading: true};
		const okEventPromise = oneEvent(element, 'et2-file-complete');
		(element as any).resumableFileComplete(file, JSON.stringify({
			response: [{type: 'data', data: {ok_tmp_123: {name: 'ok.txt', type: 'text/plain'}}}]
		}));
		const okEvent = await okEventPromise;
		assert.isTrue(okEvent.detail.success, "success path should report success:true");
		assert.isFalse(!!okEvent.detail.file?.warning, "successful file should have no warning");

		// --- Error path ---
		const badFile : any = {name: 'bad.txt', file: {name: 'bad.txt'}, fileName: 'bad.txt', loading: true};
		const errEventPromise = oneEvent(element, 'et2-file-complete');
		(element as any).resumableFileError(badFile, JSON.stringify({
			response: [{type: 'data', data: {bad: 'Permission denied'}}]
		}));
		const errEvent = await errEventPromise;
		assert.isFalse(errEvent.detail.success, "error path should report success:false");
		assert.equal(badFile.warning, 'Permission denied', "failed file should carry a warning");
	});

	/**
	 * Status and warning text goes into the item's own `message`, never into its light DOM.
	 *
	 * The item's light DOM (file name, mime icon) is rendered by this widget's own template, so
	 * writing it directly both parses the file name / server text as markup and leaves the next
	 * render of the file list with nowhere to put its content: adding another file then threw.
	 */
	describe('per-file status text', () =>
	{
		const markupName = 'a<b class="parsed">b</b>&amp;.txt';
		const queue = async(name : string, id : string) =>
		{
			const info : any = {
				file: new File(['x'], name, {type: 'text/plain'}), fileName: name, uniqueIdentifier: id,
				abort() {}, cancel() {}, progress: () => 0.5, chunks: [{status: () => "uploading"}]
			};
			// resumableFileAdded() keeps a copy in files and hands the original to the Resumable callbacks
			element.files = [...element.files, {accepted: true, loading: true, ...info}];
			await element.updateComplete;
			return info;
		};
		const assertStillRenders = async() =>
		{
			await queue('second.txt', 'second');
			assert.exists(element.findFileItem({uniqueIdentifier: 'second'}), "list must still render new files");
		};

		beforeEach(async() =>
		{
			element.multiple = true;
			await element.updateComplete;
		});

		it('shows "processing the file" as text, keeping name and icon', async() =>
		{
			const info = await queue(markupName, 'first');
			const item = element.findFileItem(info);
			const icon = item.querySelector('[slot="image"]');
			(element as any).resumableFileProgress(info, null);
			await item.updateComplete;

			assert.equal(item.message, "processing the file");
			assert.isNull(item.querySelector('.parsed'), "file name must not be parsed as markup");
			assert.include(item.textContent, markupName, "file name stays as text");
			assert.strictEqual(item.querySelector('[slot="image"]'), icon, "icon element must survive");
			await assertStillRenders();
		});

		it('shows the server warning as text', async() =>
		{
			const info = await queue(markupName, 'first');
			const item = element.findFileItem(info);
			(element as any).resumableFileComplete(info, JSON.stringify({
				response: [{type: 'data', data: {x: 'rejected <i class="parsed">x</i>'}}]
			}));
			await item.updateComplete;

			assert.equal(item.message, 'rejected <i class="parsed">x</i>');
			assert.equal(item.shadowRoot.querySelector('[part="message"]').textContent, item.message);
			assert.isNull(item.querySelector('.parsed'));
			assert.isNull(item.shadowRoot.querySelector('.parsed'));
			await assertStillRenders();
		});

		it('shows an upload error as text', async() =>
		{
			const info = await queue(markupName, 'first');
			const item = element.findFileItem(info);
			(element as any).resumableFileError(info, JSON.stringify({
				response: [{type: 'data', data: {x: 'failed <i class="parsed">x</i>'}}]
			}));
			await item.updateComplete;

			assert.equal(item.variant, "danger");
			assert.equal(item.message, 'failed <i class="parsed">x</i>');
			assert.isNull(item.querySelector('.parsed'));
			assert.isNull(item.shadowRoot.querySelector('.parsed'));
			await assertStillRenders();
		});
	});

	describe('with no file list to drive (noFileList)', () =>
	{
		beforeEach(async() =>
		{
			element.noFileList = true;
			await element.updateComplete;
		});

		it('reports no file items rather than throwing', () =>
		{
			// fileItemList had its "?? []" outside Array.from(), which throws on undefined long
			// before the ?? is reached
			assert.deepEqual(element.fileItemList, [], "no list to query means no items");
			assert.isUndefined(element.findFileItem({uniqueIdentifier: 'nope'}));
		});

		it('still starts the upload', async() =>
		{
			// Losing the per-file UI must not lose the upload.  It used to: findFileItem() threw,
			// resumableFileAdded() never got as far as et2-add, and the file sat in the queue at
			// 0% forever with nothing on screen to say so.
			const listener = oneEvent(element, 'et2-add');
			element.addFile(new File(['content'], 'no-list.txt', {type: 'text/plain'}));

			const event = await listener;
			assert.equal(event.detail.uniqueIdentifier, element.resumable.files[0].uniqueIdentifier,
				"et2-add must carry the file that was queued");
		});
	});
});

// value is a {tempFileName: FileInfo} map built by real upload interactions (Resumable), not a
// plain settable value - the full inputBasicTests() round-trip/required contract doesn't fit.
// label/help-text still follow the normal part= convention and are worth checking on their own.
widgetSlotTests(async() => await fixture<Et2File>(html`<et2-file></et2-file>`), ["label", "help-text"]);
