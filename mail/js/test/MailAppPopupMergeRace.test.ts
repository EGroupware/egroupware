import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import "./MailAppImportStub";
// breaks the et2_core_widget <-> Et2Widget import cycle (ClassWithAttributes TDZ) the same
// way the other mail app.ts tests do, before app.ts pulls it in transitively
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import type {MailApp} from "../app";

// see ComposeMessageAccId.test.ts for why app.ts is loaded through its explicit source path
const APP_SOURCE = '/mail/js/app.ts';

/**
 * Regression coverage for the race between MailApp.display()'s message/rfc822 sub-part envelope
 * override (MailAppDisplayPartEnvelope.test.ts) and renderMessageInto()'s own partID-scoped
 * attachmentsBlock update (MailAppRenderMessageIntoPartId.test.ts) - both independently
 * read-merge-write the SAME this._popupMergedContent, by design (each only ever touches its own
 * slice of fields, relying on the other's fields surviving via the object spread).
 *
 * Found live 2026-12-03 (ralf, the same nordenham.de forward-as-attachment whose own body/
 * attachments/view-source/TNEF-unpacking this whole ticket #125561 follow-up chain already fixed):
 * once the attachments branch grew a second (TNEF-unpack) and third (view-url resolution) async
 * step of its own, it could take LONGER than the envelope branch - whichever branch read
 * `this._popupMergedContent` BEFORE an internal `await`, then wrote its own replacement AFTER that
 * await, could clobber whatever the OTHER branch had already written in between (a classic
 * read-await-write race, not read-write). Observed live: the correct envelope (Clemens Voigt) was
 * replaced back by the containing message's own (empty "Von") once the attachments fetch's own
 * later write landed, built from a STALE pre-await snapshot that never saw the envelope at all.
 *
 * Fixed by moving each branch's own "read current" to happen immediately before its own write,
 * with no `await` in between - both branches are now atomic with respect to each other from the
 * JS event loop's perspective, whichever one runs second always sees the first one's result.
 */
describe('MailApp - envelope override vs partID attachments merge race', () =>
{
	let MailAppClass : typeof MailApp;

	before(async function()
	{
		this.timeout(15000);
		MailAppClass = (await import(APP_SOURCE)).MailApp;
	});

	/**
	 * @param opts.envelopeDelayMs how long fetchBodyFromMessagePart() (the envelope's own single
	 *  fetch) takes
	 * @param opts.attachmentsPostReadDelayMs how long AFTER attachmentsBlock's own `current` read
	 *  (resolveTnefIfPresent()/resolveAttachmentViewUrls() together, the part the fix moved the
	 *  read past) the attachments branch takes before its own write - the actual race window
	 */
	function createApp(opts : {envelopeDelayMs : number, attachmentsPostReadDelayMs : number})
	{
		const details = {set_value : sinon.spy()};
		const cachedRowData = {uid : 'mail::5::42::b:1', attachmentsBlock : [{filename : 'forwarded.eml'}]};
		const delay = (ms : number, value : any) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

		const fetchBodyFromMessagePart = sinon.stub().callsFake(() => delay(opts.envelopeDelayMs, {
			special : false,
			envelope : {
				subject : 'Real subject', from : 'Clemens Voigt <clemens.voigt@nordenham.de>',
				to : 'Andree Janssen <andree.janssen@nordenham.de>', cc : '', bcc : '', date : 123,
			},
		}));
		// resolves near-instantly - the race is about what happens AFTER this, not this itself
		const fetchAttachmentsMetadataForPart = sinon.stub().resolves(null);

		const egw : any = {
			preference : () => '', lang : (s : string) => s, debug : () => {},
			dataGetUIDdata : (_uid : string) => ({data : cachedRowData}),
			request : sinon.stub().resolves({attachmentsBlock : [{filename : 'image001.jpg', type : 'image/jpeg'}]}),
		};
		(<any>window).egw = egw;

		const widgets : any = {displayToolbar : {actions : undefined}, mailDisplayDetails : details, mailDisplayBodySrc : {iframe : {}}};
		const app = Object.create(MailAppClass.prototype) as MailApp;
		Object.assign(app, {
			appname : 'mail',
			egw,
			et2 : {
				getArrayMgr : (_name : string) => ({data : {mail_id : 'mail::5::42::b:1', part : '2'}}),
				getWidgetById : (id : string) => widgets[id],
			},
			wireLabelFlagDropdowns : sinon.spy(),
			renderPopupMessage : sinon.spy(),
			loadMessageBody : sinon.spy(),
			_set_Window_title : sinon.spy(),
			setupViewAttachmentActions : sinon.spy(),
			// the actual race window - this is what used to run BEFORE the `current` read, now runs
			// after it (see app.ts's own docblock on the fix)
			resolveAttachmentViewUrls : sinon.stub().callsFake(() => delay(opts.attachmentsPostReadDelayMs, false)),
			resolveTnefIfPresent : sinon.stub().callsFake((_rowId : string, block : any[]) => Promise.resolve(block)),
			mailDarkmodePref : () => false,
		});
		Object.defineProperty(app, 'jmap', {
			value : {
				isLocalAccount : sinon.stub().resolves(false),
				messageReference : (_rowId : string) => ({profileID : '42'}),
				fetchBodyFromMessagePart,
				fetchAttachmentsMetadataForPart,
			},
			writable : true, configurable : true,
		});
		return app;
	}

	it('keeps both the envelope and the attachments when the envelope resolves AFTER attachments', async() =>
	{
		const app = createApp({envelopeDelayMs : 40, attachmentsPostReadDelayMs : 0});

		app.display();
		(<any>app).renderMessageInto(
			{set_value : sinon.spy()}, 'mail::5::42::b:1',
			{uid : 'mail::5::42::b:1', attachmentsBlock : [{filename : 'forwarded.eml'}]}, '2');
		await new Promise((resolve) => setTimeout(resolve, 80));

		const merged = (<any>app)._popupMergedContent;
		assert.equal(merged.subject, 'Real subject', 'envelope must survive even though it resolved last');
		assert.deepEqual(merged.attachmentsBlock, [{filename : 'image001.jpg', type : 'image/jpeg'}],
			'attachments must survive too - the envelope\'s later write must not clobber them');
	});

	it('keeps both the envelope and the attachments when attachments resolve AFTER the envelope', async() =>
	{
		// envelope resolves in the MIDDLE of the attachments branch's own post-read delay (the
		// race window) - exactly the live ordering that used to clobber it
		const app = createApp({envelopeDelayMs : 10, attachmentsPostReadDelayMs : 40});

		app.display();
		(<any>app).renderMessageInto(
			{set_value : sinon.spy()}, 'mail::5::42::b:1',
			{uid : 'mail::5::42::b:1', attachmentsBlock : [{filename : 'forwarded.eml'}]}, '2');
		await new Promise((resolve) => setTimeout(resolve, 80));

		const merged = (<any>app)._popupMergedContent;
		assert.equal(merged.subject, 'Real subject', 'envelope must survive even though it resolved first - this '+
			'is the exact bug found live 2026-12-03 (the attachments branch read `current` BEFORE its own '+
			'TNEF-unpack/view-url steps, then wrote AFTER them, clobbering whatever the envelope branch '+
			'had written in between with a stale pre-await snapshot)');
		assert.deepEqual(merged.attachmentsBlock, [{filename : 'image001.jpg', type : 'image/jpeg'}],
			'attachments must survive too');
	});
});
