import {assert} from "@open-wc/testing";
import {MailJmap} from "../jmap";
import type {MailApp} from "../app";

/**
 * MailJmap.unpackTnefAttachments(): forwarding a mail with a winmail.dat inline has to attach the
 * files in it, not the raw winmail.dat, which only an Outlook recipient can open. The server
 * unpacks it and uploads every file as a blob (Ui::ajax_unpackWinmailToBlobs()); a winmail.dat it
 * can not unpack is kept, so the forward never loses an attachment.
 */

const ROW_ID = 'mail::5::42::b2xkZXJib3g=::12345';

function createJmap(request : (method : string, params : any[]) => Promise<any>) : {jmap : MailJmap, calls : any[][]}
{
	const calls : any[][] = [];
	const egw = {
		request: (method : string, params : any[]) =>
		{
			calls.push([method, params]);
			return request(method, params);
		},
		lang: (label : string) => label,
	};
	return {jmap: new MailJmap({egw} as unknown as MailApp), calls};
}

const pdf = {blobId: 'b-pdf', name: 'offer.pdf', type: 'application/pdf', size: 100};
const winmail = {blobId: 'b-tnef', name: 'winmail.dat', type: 'application/ms-tnef', size: 500};
const unpacked = [
	{blobId: 'b-notes', name: 'notes.txt', type: 'text/plain', size: 36},
	{blobId: 'b-order', name: 'order.csv', type: 'text/csv', size: 30},
];

describe('MailJmap.unpackTnefAttachments()', () =>
{
	it('replaces the winmail.dat by its files, keeping the other attachments in place', async() =>
	{
		const {jmap, calls} = createJmap(async() => unpacked);

		const result = await jmap.unpackTnefAttachments(ROW_ID, [pdf, winmail]);

		assert.deepEqual(result, [pdf, ...unpacked]);
		assert.deepEqual(calls, [['mail.EGroupware\\Mail\\Ui.ajax_unpackWinmailToBlobs', [ROW_ID, 'b-tnef']]]);
	});

	it('recognizes a winmail.dat by its name, whatever its type', async() =>
	{
		const {jmap} = createJmap(async() => unpacked);

		const result = await jmap.unpackTnefAttachments(ROW_ID, [{...winmail, type: 'application/octet-stream'}]);

		assert.deepEqual(result, unpacked);
	});

	it('does not ask the server without a winmail.dat', async() =>
	{
		const {jmap, calls} = createJmap(async() => unpacked);
		const attachments = [pdf];

		assert.strictEqual(await jmap.unpackTnefAttachments(ROW_ID, attachments), attachments);
		assert.isEmpty(calls);
	});

	it('keeps the winmail.dat if the server can not unpack it', async() =>
	{
		for (const answer of [() => Promise.resolve(null), () => Promise.resolve([]), () => Promise.reject(new Error('boom'))])
		{
			const {jmap} = createJmap(answer);

			assert.deepEqual(await jmap.unpackTnefAttachments(ROW_ID, [pdf, winmail]), [pdf, winmail]);
		}
	});
});
