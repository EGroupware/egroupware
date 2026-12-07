#!/usr/bin/env -S node --no-warnings
/**
 * Add a suspect email to the mail end-to-end tests
 *
 *     mail/tests/e2e/add-sample.mts <message.eml> [<sample-name>] [--force]
 *         [--keep-subject] [--keep-body] [--keep-attachments] [--unchanged]
 *
 * Anonymises the message (see anonymize.mts: every address, name, word, URL, file name and
 * attachment content replaced, MIME structure, charsets, encodings and HTML kept), stores it as
 * mail/tests/e2e/samples/<sample-name>.eml (without a name, one is made up from the message's
 * structure, eg. "alternative-tnef-2att-4f1c" - never from the file name or the content, those can
 * be personal) and writes a draft
 * <sample-name>.json next to it, listing what a correct display has to show: From, To, Cc, Bcc,
 * subject, date, a few lines of body text, and every attachment with its MIME type and the exact
 * bytes a download must return (SHA-256) - the files inside a winmail.dat (TNEF) instead of the
 * winmail.dat itself, and for an attached message what opening it must show, in the same format.
 * What reply and forward must show is derived from that by the tests themselves (derive.ts).
 *
 * The message is parsed with postal-mime, which neither EGroupware (Horde, for IMAP) nor Stalwart
 * (for JMAP) uses, so the draft does not share the bugs of either path the tests check. It is still
 * only a draft: READ AND FIX IT before committing, it is the definition of "displayed correctly".
 * Things to check / add by hand:
 *
 *  - "body.contains": text a user must see; "body.notContains": text that must NOT show up
 *    (eg. the plain-text alternative, raw base64, a winmail.dat placeholder)
 *  - "body.inlineImages": number of images that must load inside the body (each <img> of an
 *    embedded image counts, the same image shown twice counts twice; external ones are blocked)
 *  - "from", "to", "cc", "bcc", "replyTo": "Name <address>" or "address"; "date": the Date header in UTC
 *  - "attachments": remove parts users should not see as attachments, check the MIME types of
 *    files from a winmail.dat (guessed from their extension, if the archive does not say)
 *  - "download.sha256" of a text part (eg. text/calendar) or a part without Content-Transfer-Encoding:
 *    the parser hands such a part over with its line endings changed, or not decoded at all, so the
 *    draft's hash is not of the file's bytes - recompute it from the bytes a user must get
 *  - "knownFailures": {"<protocol>/<test>": "ticket or reason"} for cases that are broken today,
 *    eg. "imap/preview" or "*\/forwardasattach > reply" - they are run and expected to fail, so the
 *    test turns red once they are fixed
 *
 * Samples are public. If the bug depends on the exact subject, body text or attachment bytes, keep
 * that part unchanged (--keep-subject, --keep-body, --keep-attachments, or --unchanged for all of
 * it) - and check by hand that what you keep holds nothing personal. The test of a new sample has
 * to fail, that is why it was added: if it passes once anonymised, the trigger was anonymised away,
 * add it again keeping more, with --force.
 *
 * The same email is only added once: the draft records the SHA-256 of the original message (before
 * anonymising, it can not be turned back into the message) as "original", and adding an email
 * again stops, naming the sample it already is. With --force it replaces that sample instead (or
 * the one named), eg. to keep more of it; the review of the .json starts over then. --force never
 * makes a made-up name replace a different sample.
 */
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {basename, dirname, extname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import PostalMime from 'postal-mime';
import {Anonymiser} from './anonymize.mts';
import type {Address, Attachment, Email} from 'postal-mime';
import {readTnef} from './tnef.mts';

const SAMPLES = join(dirname(fileURLToPath(import.meta.url)), 'samples');

/** MIME types by extension, for files from a winmail.dat that does not name theirs */
const TYPES : Record<string, string> = {
	'.txt': 'text/plain', '.csv': 'text/csv', '.htm': 'text/html', '.html': 'text/html', '.rtf': 'application/rtf',
	'.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
	'.zip': 'application/zip', '.ics': 'text/calendar', '.vcf': 'text/vcard', '.eml': 'message/rfc822',
	'.doc': 'application/msword', '.xls': 'application/vnd.ms-excel', '.ppt': 'application/vnd.ms-powerpoint',
	'.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
	'.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

function bytes(content : Attachment['content']) : Buffer
{
	return typeof content === 'string' ? Buffer.from(content) : Buffer.from(content as ArrayBuffer);
}

function addresses(list : Address | Address[] | undefined) : string[]
{
	return (Array.isArray(list) ? list : list ? [list] : [])
		.flatMap(a => a.group ?? [a])
		.filter(a => a.address)
		.map(a => a.name ? `${a.name} <${a.address}>` : a.address!);
}

/** a few distinctive lines of the displayed body: HTML preferred, as the mail app does */
function bodyLines(email : Email, limit = 3) : string[]
{
	let text = email.text ?? '';
	if (email.html)
	{
		text = email.html.replace(/<(script|style)\b.*?<\/\1>/gis, ' ').replace(/<[^>]+>/g, '\n').replace(/&nbsp;/g, ' ');
	}
	return text.split(/\r?\n/).map(line => line.replace(/\s+/g, ' ').trim())
		.filter(line => line.length >= 12 && !line.startsWith('>')).slice(0, limit);
}

function isTnef(attachment : Attachment) : boolean
{
	return /^application\/(vnd\.)?ms-tnef$/.test(attachment.mimeType) || (attachment.filename ?? '').toLowerCase() === 'winmail.dat';
}

function file(name : string, type : string | undefined, data : Buffer)
{
	return {
		name,
		...(type ? {type} : {}),
		size: data.length,
		download: {filename: name, sha256: createHash('sha256').update(data).digest('hex')},
	};
}

/**
 * how many images load in the HTML body: every <img> showing an embedded part (cid:, which can be
 * the same part many times, eg. a signature's icons) or a data: URL - not external ones, blocked
 */
function bodyImages(email : Awaited<ReturnType<typeof PostalMime.parse>>) : number
{
	const cid = (id : string) => id.replace(/^<|>$/g, '').toLowerCase();
	const parts = new Set(email.attachments.filter(a => a.contentId && a.mimeType.startsWith('image/')).map(a => cid(a.contentId!)));
	return [...(email.html ?? '').matchAll(/<img\b[^>]*?\ssrc\s*=\s*(["']?)([^"'\s>]+)\1/gi)]
		.filter(([, , src]) => /^data:image\//i.test(src) || /^cid:/i.test(src) && parts.has(cid(decodeURIComponent(src.slice(4)))))
		.length;
}

/** what a correct display of the message shows, the format of a sample's .json */
async function expectation(raw : Buffer, notes : string[]) : Promise<Record<string, unknown>>
{
	const email = await PostalMime.parse(raw, {forceRfc822Attachments: true});
	const attachments : Record<string, unknown>[] = [];
	let inlineImages = 0;
	for (const attachment of email.attachments)
	{
		const data = bytes(attachment.content);
		if (attachment.disposition === 'inline' && attachment.contentId && attachment.mimeType.startsWith('image/'))
		{
			inlineImages++;
		}
		else if (isTnef(attachment))
		{
			const files = readTnef(data);
			notes.push(`${attachment.filename ?? 'winmail.dat'}: TNEF archive, listed the ${files.length} file(s) inside it instead`);
			for (const f of files)
			{
				attachments.push(file(f.name, f.type ?? TYPES[extname(f.name).toLowerCase()], f.data));
			}
		}
		else if (attachment.mimeType === 'message/rfc822')
		{
			const inner = await expectation(data, notes);
			attachments.push({name: attachment.filename ?? `${inner.subject}.eml`, type: attachment.mimeType, message: inner});
		}
		else
		{
			attachments.push(file(attachment.filename ?? '(no name)', attachment.mimeType, data));
		}
	}
	const date = email.date ? new Date(email.date) : undefined;
	return {
		subject: email.subject ?? '',
		...Object.fromEntries((['from', 'to', 'cc', 'bcc'] as const)
			.map(h => [h, addresses(email[h])]).filter(([, list]) => list.length)),
		...(addresses(email.replyTo).length ? {replyTo: addresses(email.replyTo)} : {}),
		...(date && !isNaN(date.getTime()) ? {date: date.toISOString().replace(/\.\d{3}Z$/, 'Z')} : {}),
		body: {contains: bodyLines(email), notContains: [], inlineImages: email.html ? bodyImages(email) : inlineImages},
		attachments,
	};
}

/**
 * a sample name from the message's structure only: body type, notable parts, attachment count,
 * a non UTF-8 charset, and a few hex digits of the hash of the (anonymised) message
 */
/** MIME types of all attachments, including those inside attached messages */
async function nestedTypes(raw : Buffer, depth = 0) : Promise<string[]>
{
	const email = await PostalMime.parse(raw, {forceRfc822Attachments: true});
	const types = email.attachments.map(a => a.mimeType);
	for (const a of email.attachments.filter(a => a.mimeType === 'message/rfc822' && depth < 5))
	{
		types.push(...await nestedTypes(bytes(a.content), depth + 1));
	}
	return types;
}

async function structureName(raw : Buffer, hashLength : number) : Promise<string>
{
	const nested = await nestedTypes(raw);
	const email = await PostalMime.parse(raw, {forceRfc822Attachments: true});
	const headers = raw.toString('latin1').split(/\r?\n\r?\n/)[0];
	const top = headers.match(/^content-type:\s*([\w-]+\/[\w.+-]+)/im)?.[1].toLowerCase() ?? 'text/plain';
	const types = email.attachments.map(a => a.mimeType);
	const inline = email.attachments.filter(a => a.disposition === 'inline' && a.contentId && a.mimeType.startsWith('image/')).length;
	const files = email.attachments.length - inline;
	const charset = (raw.toString('latin1').match(/charset="?([\w.:-]+)/i)?.[1] ?? '').toLowerCase();
	const parts = [
		email.html && email.text ? 'alternative' : email.html ? 'html' : 'plain',
		top === 'multipart/signed' || types.some(t => /signature/.test(t)) ? 'signed' : '',
		top === 'multipart/encrypted' || types.some(t => /pkcs7-mime|pgp-encrypted/.test(t)) ? 'encrypted' : '',
		// also inside an attached message, where a forwarded winmail.dat or invitation sits
		nested.some(t => /ms-tnef/.test(t)) ? 'tnef' : '',
		types.includes('message/rfc822') ? 'eml' : '',
		nested.some(t => /calendar/.test(t)) ? 'ics' : '',
		inline ? 'inline-img' : '',
		files ? `${files}att` : '',
		charset && !/^(utf-?8|us-ascii)$/.test(charset) ? charset : '',
		createHash('sha256').update(raw).digest('hex').slice(0, hashLength),
	];
	return parts.filter(p => p).join('-').replace(/[^a-z0-9-]+/g, '-');
}

async function main()
{
	const flags = new Set(process.argv.slice(2).filter(a => a.startsWith('--')));
	const unknown = [...flags].filter(f => !['--force', '--keep-subject', '--keep-body', '--keep-attachments', '--unchanged'].includes(f));
	if (unknown.length)
	{
		console.error(`unknown option ${unknown.join(', ')}`);
		process.exit(1);
	}
	const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
	if (args.length < 1)
	{
		console.log(readFileSync(fileURLToPath(import.meta.url), 'utf-8').match(/\/\*\*([\s\S]*?)\*\//)![1].replace(/^ \* ?/gm, ''));
		process.exit(1);
	}
	const source = args[0];
	const exists = (name : string) => existsSync(join(SAMPLES, `${name}.eml`)) || existsSync(join(SAMPLES, `${name}.json`));
	// never named after the file: file names of real mail carry names and subjects
	let name = args[1]?.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
	if (name && exists(name) && !flags.has('--force'))
	{
		console.error(`${name}.eml already exists, pick another name or use --force`);
		process.exit(1);
	}
	const notes : string[] = [];
	let raw = readFileSync(source);
	// the same email exported twice may differ in its line ends
	const original = 'sha256:' + createHash('sha256').update(raw.toString('latin1').replace(/\r\n/g, '\n')).digest('hex');
	const duplicate = (existsSync(SAMPLES) ? readdirSync(SAMPLES) : []).filter(f => f.endsWith('.json'))
		.find(f => JSON.parse(readFileSync(join(SAMPLES, f), 'utf-8')).original === original)?.replace(/\.json$/, '');
	if (duplicate && !flags.has('--force'))
	{
		console.error(`This email is already sample "${duplicate}", use --force to replace it (eg. to keep more of it)`);
		process.exit(1);
	}
	if (duplicate && !name)
	{
		name = duplicate;
		notes.push(`replaced sample "${duplicate}", made from the same email`);
	}
	else if (duplicate && name !== duplicate)
	{
		notes.push(`sample "${duplicate}" is made from the same email: remove it, if this one replaces it`);
	}
	if (!flags.has('--unchanged'))
	{
		const anonymiser = new Anonymiser({keepSubject: flags.has('--keep-subject'), keepBody: flags.has('--keep-body'),
			keepAttachments: flags.has('--keep-attachments')});
		raw = anonymiser.message(raw);
		const kept = ['subject', 'body', 'attachments'].filter(k => flags.has(`--keep-${k}`));
		notes.push(`anonymised: ${anonymiser.report.addresses} address(es), ${anonymiser.report.attachments} attachment(s)` +
			(kept.length ? `, kept unchanged: ${kept.join(', ')} - check those by hand` : ''), ...anonymiser.report.notes);
	}
	else
	{
		notes.push('NOT anonymised (--unchanged): check by hand that it holds nothing personal, samples are public');
	}
	if (!name)
	{
		// never a made-up name that is taken, not even with --force: that would replace a different sample
		for (let length = 4; !name || exists(name); length += 2) name = await structureName(raw, length);
		notes.push(`named after its structure, rename both files to say what is suspect about it if you like`);
	}
	const eml = join(SAMPLES, `${name}.eml`), spec = join(SAMPLES, `${name}.json`);
	const draft = {
		description: `TODO: what is suspect about this message`,
		original,
		...await expectation(raw, notes),
		knownFailures: {},
	};
	mkdirSync(SAMPLES, {recursive: true});
	writeFileSync(eml, raw);
	writeFileSync(spec, JSON.stringify(draft, null, '\t') + '\n');
	console.log(`wrote ${eml} and ${spec}`);
	console.log(`${draft.attachments.length} attachment(s), ${draft.body.inlineImages} inline image(s), body: ${JSON.stringify(draft.body.contains)}`);
	notes.forEach(note => console.log(`NOTE: ${note}`));
	console.log('Review the .json before committing - see the comment at the top of this script.');
}

await main();
