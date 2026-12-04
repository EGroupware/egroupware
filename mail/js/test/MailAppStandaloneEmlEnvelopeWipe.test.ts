import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import "./MailAppImportStub";
// breaks the et2_core_widget <-> Et2Widget import cycle (ClassWithAttributes TDZ) the same
// way the other mail app.ts tests do, before app.ts pulls it in transitively
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import type {MailApp} from "../app";

const APP_SOURCE = '/mail/js/app.ts';

/**
 * Ticket #129301 (ralf, live, 2026-12-04): opening a standalone .eml attached directly to a
 * Tracker ticket (not a live row in any Mail list) showed the correct From/To/Subject/Date for a
 * moment, then silently blanked them back out - "it opened empty, then loaded body and header,
 * then overwrote the header-values again with empty content". Two independent bugs combined to
 * cause this, both in MailApp.renderPopupMessage()'s ajax fallback (taken whenever window.opener's
 * row cache isn't available - true here, since the opener is the Tracker ticket page, which never
 * fetched this mail row at all) and MailApp.resolveSmimeAttachmentsBlock() (triggered by
 * shouldRevealLateAttachments(), ticket #128441's generalization - NOT S/MIME-specific despite the
 * name, fires for any message whose real attachment(s) only show up in loadMessageBody()'s own
 * fast-path result):
 *
 * 1. renderPopupMessage()'s ajax branch cached the freshly-fetched row under `_data.uid` -
 *    AttachmentHandler::fetchMessageDetails()'s own bare IMAP UID (Mail::splitRowID()'s 'msgUID'),
 *    NOT the full rowId string every OTHER lookup in this flow actually uses
 *    (resolveSmimeAttachmentsBlock()/shouldRevealLateAttachments() via egw.dataGetUIDdata(rowId),
 *    this same method's own openerData branch, renderMessageInto()'s own top-of-function
 *    fallback). The two values are structurally different (a bare numeric uid vs. the compound
 *    "mail::profileId::folderId::...::uid" row id) - the ajax branch's own cache was never found
 *    by anyone looking it up by rowId, silently falling back to an empty object.
 * 2. resolveSmimeAttachmentsBlock() built its own merge base purely from that (always-missing, for
 *    this scenario) egw.dataGetUIDdata(rowId) lookup, with no awareness of
 *    this._popupMergedContent (the shared read-merge-write reference MailAppPopupMergeRace.test.ts
 *    already covers for the partID/envelope-override case) - so even independent of bug 1, a
 *    genuine ordering race remained: whichever of the two independent async chains
 *    (ajax_fetchMessageDetails vs. loadMessageBody()'s own fetch, racing each other) finishes
 *    first leaves nothing for the other to find.
 *
 * Both are now fixed: renderPopupMessage() always caches under rowId, and
 * resolveSmimeAttachmentsBlock() reads this._popupMergedContent first (renderMessageInto() now
 * seeds it for the no-partID case too, not just partID) - so whichever of the two resolves last
 * builds on top of the other's result instead of overwriting it with an empty object.
 */
describe("MailApp - standalone .eml popup envelope must survive a late attachment reveal (ticket #129301)", () =>
{
	let MailAppClass : typeof MailApp;

	before(async function()
	{
		this.timeout(15000);
		MailAppClass = (await import(APP_SOURCE)).MailApp;
	});

	afterEach(() =>
	{
		delete (<any>window).opener;
	});

	describe("resolveSmimeAttachmentsBlock()", () =>
	{
		function createApp(initialPopupMergedContent : any)
		{
			(<any>window).egw = {
				preference : () => '', lang : (s : string) => s, debug : () => {},
				// deliberately returns nothing - the exact "no row cache at all" scenario ticket
				// #129301 hit (a standalone .eml, never listed in any nextmatch)
				dataGetUIDdata : () => undefined,
				dataStoreUID : sinon.spy(),
			};
			const app = Object.create(MailAppClass.prototype) as MailApp;
			Object.assign(app, {
				egw : (<any>window).egw,
				_popupMergedContent : initialPopupMergedContent,
				intoOwnerRealm : (d : any) => d,
				renderMessageInto : sinon.stub(),
				patchRow : sinon.spy(),
			});
			return app;
		}

		it("preserves the already-shown envelope instead of wiping it with an empty object", async() =>
		{
			const app = createApp({
				subject : "Real subject", fromaddress : "Clemens Voigt <clemens.voigt@example.invalid>",
				toaddress : "Andree Janssen <andree.janssen@example.invalid>", attachmentsBlock : [],
			});
			const attachmentsBlock = [{filename : "image001.jpg", type : "image/jpeg"}];
			(<any>app).egw.request = sinon.stub().resolves({attachmentsBlock});

			await (<any>app).resolveSmimeAttachmentsBlock({}, "mail::5::42::b:1", []);

			const renderMessageInto = (<any>app).renderMessageInto as sinon.SinonStub;
			assert.isTrue(renderMessageInto.calledOnce);
			const renderedData = renderMessageInto.firstCall.args[2];
			assert.equal(renderedData.subject, "Real subject",
				"the envelope must survive - this is the exact bug found live 2026-12-04 (it was " +
				"silently replaced with an empty object once egw.dataGetUIDdata(rowId) came back " +
				"empty, which it always does for a standalone .eml with no row-cache entry at all)");
			assert.equal(renderedData.fromaddress, "Clemens Voigt <clemens.voigt@example.invalid>");
			assert.deepEqual(renderedData.attachmentsBlock, attachmentsBlock, "the new attachments must still be merged in");
			assert.equal((<any>app)._popupMergedContent, renderedData,
				"must update the shared reference too, so a LATER write (eg. display()'s own " +
				"envelope override) builds on this result rather than on stale data");
		});

		it("still works (falling back to an empty object) when nothing was rendered yet at all", async() =>
		{
			const app = createApp(null);
			const attachmentsBlock = [{filename : "image001.jpg", type : "image/jpeg"}];
			(<any>app).egw.request = sinon.stub().resolves({attachmentsBlock});

			await (<any>app).resolveSmimeAttachmentsBlock({}, "mail::5::42::b:1", []);

			const renderMessageInto = (<any>app).renderMessageInto as sinon.SinonStub;
			const renderedData = renderMessageInto.firstCall.args[2];
			assert.deepEqual(renderedData.attachmentsBlock, attachmentsBlock);
		});
	});

	describe("renderPopupMessage()'s ajax fallback", () =>
	{
		it("caches the fetched row under rowId, not the bare IMAP uid AttachmentHandler::fetchMessageDetails() returns", async() =>
		{
			const dataStoreUID = sinon.spy();
			(<any>window).egw = {preference : () => '', lang : (s : string) => s, debug : () => {}, dataStoreUID};
			// no window.opener at all - exactly a standalone .eml opened from a Tracker ticket's
			// own attachment link, never listed in any Mail nextmatch
			delete (<any>window).opener;

			const app = Object.create(MailAppClass.prototype) as MailApp;
			const request : any = Promise.resolve({
				// the bare IMAP uid (AttachmentHandler::fetchMessageDetails()'s own 'uid' field) -
				// deliberately DIFFERENT from rowId, the normal case for a compound row id
				uid : "4711", subject : "Real subject",
			});
			request.abort = sinon.spy();
			Object.assign(app, {
				appname : 'mail', egw : (<any>window).egw,
				renderMessageInto : sinon.stub().returns({attachmentsBlock : []}),
				registerForDrag : sinon.spy(), _set_Window_title : sinon.spy(),
			});
			(<any>app).egw.request = sinon.stub().returns(request);

			(<any>app).renderPopupMessage({}, "mail::5::42::b:1", undefined);
			await request;
			await new Promise(resolve => setTimeout(resolve, 0));

			assert.isTrue(dataStoreUID.calledOnce);
			assert.equal(dataStoreUID.firstCall.args[0], "mail::5::42::b:1",
				"must cache under the SAME key every other lookup in this popup uses " +
				"(egw.dataGetUIDdata(rowId)) - caching under the bare uid instead left those " +
				"lookups silently missing (ticket #129301)");
		});
	});
});
