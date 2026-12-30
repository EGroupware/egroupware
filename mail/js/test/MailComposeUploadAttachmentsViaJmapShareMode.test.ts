import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import "./MailAppImportStub";
// breaks the et2_core_widget <-> Et2Widget import cycle (ClassWithAttributes TDZ) the same
// way the other mail tests do, before compose.ts pulls it in transitively
import "../../../api/js/etemplate/Et2Widget/Et2Widget";
import {MailCompose} from "../compose";

/**
 * Tracker #130341 (Birgit, live): a Readonly/Writable (or plain Download-link) share of a VFS
 * path got silently turned into a download-link share regardless of what was chosen. Root cause
 * traced to MailCompose.uploadAttachmentsViaJmap() (mail/js/compose.ts): it unconditionally
 * re-uploads a `jmapVfsPath` marker as a real JMAP blob whenever the target account isn't local -
 * see its own docblock/MailJmap.uploadVfsAttachment()'s docblock ("a real-JMAP account never
 * receives a vfsPath-shaped entry") - with no regard for the message-wide `filemode` (share_ro/
 * share_rw/link) selector. currentEmailFields() discards `attachments` entirely once filemode
 * !== 'attach' (ajax_getAttachmentLinksBody() already built the share link from the SAME vfsPath
 * server-side), so that upload is not just wasted but actively harmful:
 * Compose::resolveJmapAttachmentsToFiles() (mail/src/Compose.php) resolves the resulting blobId
 * by fetching its bytes into a temp_dir tempfile, and Sharing::validate_path()
 * (api/src/Vfs/Sharing.php) unconditionally downgrades ANY temp_dir-rooted path to a plain 'link'
 * share - discarding the Readonly/Writable mode the user actually picked.
 *
 * The fix: a non-'attach' filemode must short-circuit straight to the {vfsPath,...} shape,
 * before ever asking isLocalAccount()/calling uploadVfsAttachment() - a share filemode only ever
 * needs the vfsPath itself, never a blob, regardless of which mail account sends the message.
 */
describe('MailCompose.uploadAttachmentsViaJmap() - share filemode vs. vfsPath upload', () =>
{
	let compose : MailCompose;
	let isLocalAccount : sinon.SinonStub;
	let uploadVfsAttachment : sinon.SinonStub;
	let filemodeValue : string;

	function makeCompose(attachments : any[]) : MailCompose
	{
		const widgets : any = {
			filemode: {get_value: () => filemodeValue},
		};
		const et2 = {
			getWidgetById: (id : string) => widgets[id],
			getArrayMgr: () => ({getEntry: () => Object.fromEntries(attachments.map((a, i) => [i, a]))}),
			getInstanceManager: () => ({etemplate_exec_id: 'exec1'}),
		};
		isLocalAccount = sinon.stub().resolves(false);
		uploadVfsAttachment = sinon.stub().resolves({blobId: 'uploaded-blob', name: 'x', type: 'application/octet-stream', size: 123});
		const app : any = {
			egw: {lang: (s : string) => s},
			jmap: {isLocalAccount, uploadVfsAttachment},
		};
		const c = new MailCompose(app);
		(c as any).et2 = et2;
		return c;
	}

	it("a share mode (share_rw) on a non-local account returns the bare vfsPath, never uploads a blob", async() =>
	{
		filemodeValue = 'share_rw';
		compose = makeCompose([{jmapVfsPath: '/home/ralf/gc59-share-test', name: 'gc59-share-test', type: 'application/octet-stream', size: 0}]);

		const result = await (compose as any).uploadAttachmentsViaJmap('42', true);

		assert.deepEqual(result, [{vfsPath: '/home/ralf/gc59-share-test', name: 'gc59-share-test', type: 'application/octet-stream', size: 0}]);
		assert.isFalse(uploadVfsAttachment.called, "a share mode must never re-upload the vfsPath as a real blob");
		assert.isFalse(isLocalAccount.called, "the short-circuit must happen before even checking the account");
	});

	it("'link' and 'share_ro' modes also short-circuit, same as 'share_rw'", async() =>
	{
		for (const mode of ['link', 'share_ro'])
		{
			filemodeValue = mode;
			compose = makeCompose([{jmapVfsPath: '/home/ralf/x', name: 'x', type: 'application/octet-stream', size: 0}]);

			const result = await (compose as any).uploadAttachmentsViaJmap('42', true);

			assert.deepEqual(result, [{vfsPath: '/home/ralf/x', name: 'x', type: 'application/octet-stream', size: 0}]);
			assert.isFalse(uploadVfsAttachment.called, `mode '${mode}' must not upload a blob`);
		}
	});

	it("plain 'attach' mode keeps the original behaviour: a non-local account gets a real blob upload", async() =>
	{
		filemodeValue = 'attach';
		compose = makeCompose([{jmapVfsPath: '/home/ralf/gc59-share-test', name: 'gc59-share-test', type: 'application/octet-stream', size: 0}]);

		const result = await (compose as any).uploadAttachmentsViaJmap('42', true);

		assert.isTrue(isLocalAccount.calledWith('42'));
		assert.isTrue(uploadVfsAttachment.calledWith('/home/ralf/gc59-share-test', 'gc59-share-test', 'application/octet-stream', '42'));
		assert.deepEqual(result, [{blobId: 'uploaded-blob', name: 'x', type: 'application/octet-stream', size: 123}]);
	});

	it("an empty/undefined filemode also keeps the original (attach) behaviour", async() =>
	{
		filemodeValue = undefined as any;
		compose = makeCompose([{jmapVfsPath: '/home/ralf/x', name: 'x', type: 'application/octet-stream', size: 0}]);

		await (compose as any).uploadAttachmentsViaJmap('42', true);

		assert.isTrue(isLocalAccount.called);
	});

	it("a share mode on a LOCAL account still returns the bare vfsPath (no behaviour change there)", async() =>
	{
		filemodeValue = 'share_ro';
		compose = makeCompose([{jmapVfsPath: '/home/ralf/x', name: 'x', type: 'application/octet-stream', size: 0}]);
		isLocalAccount = sinon.stub().resolves(true);
		(compose as any).app.jmap.isLocalAccount = isLocalAccount;

		const result = await (compose as any).uploadAttachmentsViaJmap('42', true);

		assert.deepEqual(result, [{vfsPath: '/home/ralf/x', name: 'x', type: 'application/octet-stream', size: 0}]);
		assert.isFalse(isLocalAccount.called, "the share-mode short-circuit skips the account check entirely");
	});
});
