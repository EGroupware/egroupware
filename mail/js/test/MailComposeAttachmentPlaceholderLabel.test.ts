import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import "./MailAppImportStub";
// breaks the et2_core_widget <-> Et2Widget import cycle (ClassWithAttributes TDZ) the same
// way the other mail tests do, before compose.ts pulls it in transitively
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import {MailCompose} from "../compose";

/**
 * Tracker #130341 (Birgit, live): MailCompose.addAttachmentPlaceholder()'s own placeholder legend
 * was a hardcoded, untranslated "Download attachments" for ANY non-'attach' filemode - a Writable
 * or Readonly share still showed that text, reading as though the share had silently become a
 * mere download link. Now it must reflect the actually selected mode's own (already-translated)
 * dropdown label, and must not leave a stale block behind when the mode changes again.
 */
describe('MailCompose.addAttachmentPlaceholder()', () =>
{
	let compose : MailCompose;
	let bodyValue : string;
	let filemodeValue : string;
	let execCommand : sinon.SinonSpy;
	const SELECT_OPTIONS = [
		{value: 'attach', label: 'Attachment'},
		{value: 'link', label: 'Download link'},
		{value: 'share_ro', label: 'Readonly share'},
		{value: 'share_rw', label: 'Writable share'},
	];

	beforeEach(() =>
	{
		bodyValue = '<p>Hello</p>';
		execCommand = sinon.spy();
		const email : any = {
			getValue: () => bodyValue,
			set_value: (v : string) => { bodyValue = v; },
			editor: {execCommand: (cmd : string, ui : boolean, value : string) => { execCommand(cmd, ui, value); bodyValue += value; }},
		};
		const filemode : any = {
			getValue: () => filemodeValue,
			select_options: SELECT_OPTIONS,
		};
		const widgets : any = {mail_htmltext: email, filemode};
		const et2 = {
			getWidgetById: (id : string) => widgets[id],
			getArrayMgr: () => ({getEntry: (key : string) => key === 'is_html' ? true : undefined}),
		};
		const app : any = {egw: {lang: (s : string) => s}};
		compose = new MailCompose(app);
		(compose as any).et2 = et2;
	});

	it("inserts the share's own dropdown label as the legend, not the hardcoded 'Download attachments'", () =>
	{
		filemodeValue = 'share_rw';
		compose.addAttachmentPlaceholder();

		assert.isTrue(execCommand.calledOnce);
		const inserted = execCommand.firstCall.args[2];
		assert.include(inserted, '<legend>Writable share</legend>');
		assert.notInclude(inserted, 'Download attachments');
	});

	it("uses 'Readonly share' for share_ro and 'Download link' for link", () =>
	{
		filemodeValue = 'share_ro';
		compose.addAttachmentPlaceholder();
		assert.include(execCommand.firstCall.args[2], '<legend>Readonly share</legend>');

		execCommand.resetHistory();
		bodyValue = '<p>Hello</p>';
		filemodeValue = 'link';
		compose.addAttachmentPlaceholder();
		assert.include(execCommand.firstCall.args[2], '<legend>Download link</legend>');
	});

	it("does nothing for plain 'attach' mode", () =>
	{
		filemodeValue = 'attach';
		compose.addAttachmentPlaceholder();

		assert.isFalse(execCommand.called);
		assert.equal(bodyValue, '<p>Hello</p>');
	});

	it("does not insert a second block when called again for the SAME mode", () =>
	{
		filemodeValue = 'share_rw';
		compose.addAttachmentPlaceholder();
		compose.addAttachmentPlaceholder();

		assert.isTrue(execCommand.calledOnce, "already present for this mode - must not insert a duplicate");
	});

	it("replaces a STALE block in place when the mode changes, instead of leaving both", () =>
	{
		filemodeValue = 'link';
		compose.addAttachmentPlaceholder();
		assert.include(bodyValue, '<legend>Download link</legend>');

		filemodeValue = 'share_rw';
		compose.addAttachmentPlaceholder();

		assert.notInclude(bodyValue, 'Download link', "the old mode's block must not linger");
		assert.include(bodyValue, '<legend>Writable share</legend>');
		const fieldsetCount = (bodyValue.match(/<fieldset class="attachments mceNonEditable">/g) || []).length;
		assert.equal(fieldsetCount, 1, "only one attachment-placeholder block must remain");
	});
});
