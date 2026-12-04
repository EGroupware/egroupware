#!/usr/bin/env -S node --no-warnings
/**
 * Write the made-up sample emails in samples/, for cases no real message is at hand for
 *
 *     mail/tests/e2e/make-synthetic-samples.mts
 *
 * Each sample is written as <name>.eml plus its <name>.json expectation, built from the same data,
 * so the two can not disagree. Re-running rewrites them byte for byte (fixed boundaries and dates).
 *
 * - tnef-winmail-attachments: an Outlook "winmail.dat" (application/ms-tnef) carrying two files.
 *   A correct display shows the two files, never winmail.dat itself.
 * - addresses-to-cc-bcc: several To, a Cc and a Bcc, an RFC 2047 encoded subject and sender name,
 *   for the address and subject display, and for which addresses "Reply All" fills in.
 */
import {createHash} from 'node:crypto';
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeTnef} from './tnef.mts';

const SAMPLES = join(dirname(fileURLToPath(import.meta.url)), 'samples');
const MAILBOX = 'e2email@example.org';

/** RFC 2047 encoded word, for non-ASCII header text */
function encodedWord(text : string) : string
{
	return /^[\x20-\x7e]*$/.test(text) ? text : `=?utf-8?B?${Buffer.from(text).toString('base64')}?=`;
}

function base64Lines(data : Buffer) : string
{
	return data.toString('base64').match(/.{1,76}/g)!.join('\r\n');
}

interface Part
{
	contentType : string;
	disposition? : string;
	data : Buffer;
}

/** a multipart/mixed message: headers, then every part base64 encoded */
function message(headers : [string, string][], boundary : string, parts : Part[]) : Buffer
{
	const lines = [...headers.map(([name, value]) => `${name}: ${value}`),
		'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${boundary}"`, ''];
	for (const part of parts)
	{
		lines.push(`--${boundary}`, `Content-Type: ${part.contentType}`, 'Content-Transfer-Encoding: base64',
			...(part.disposition ? [`Content-Disposition: ${part.disposition}`] : []), '', base64Lines(part.data), '');
	}
	lines.push(`--${boundary}--`, '');
	return Buffer.from(lines.join('\r\n'));
}

function write(name : string, eml : Buffer, expect : Record<string, unknown>)
{
	mkdirSync(SAMPLES, {recursive: true});
	writeFileSync(join(SAMPLES, `${name}.eml`), eml);
	writeFileSync(join(SAMPLES, `${name}.json`), JSON.stringify(expect, null, '\t') + '\n');
	console.log(`samples/${name}.eml + .json`);
}

function attachment(name : string, type : string, data : Buffer)
{
	return {name, type, size: data.length,
		download: {filename: name, sha256: createHash('sha256').update(data).digest('hex')}};
}

function tnefSample()
{
	const notes = Buffer.from('Meeting notes\r\nAction items: none.\r\n');
	const csv = Buffer.from('Artikel;Menge\r\nSchrauben;100\r\n');
	const subject = 'E2E Outlook winmail.dat with two files';
	const body = 'The files are in the winmail.dat Outlook sent along.';
	write('tnef-winmail-attachments', message([
		['From', 'Olivia Outlook <olivia@example.com>'],
		['To', MAILBOX],
		['Subject', subject],
		['Date', 'Tue, 03 Nov 2026 08:15:00 +0000'],
		['Message-ID', '<e2e-tnef@example.com>'],
	], 'e2e-tnef-outer', [
		{contentType: 'text/plain; charset="utf-8"', data: Buffer.from(body + '\n')},
		{contentType: 'application/ms-tnef; name="winmail.dat"', disposition: 'attachment; filename="winmail.dat"',
			data: writeTnef([{name: 'notes.txt', data: notes}, {name: 'order.csv', data: csv}])},
	]), {
		description: 'Outlook TNEF (winmail.dat) with two files: they must show as two attachments, winmail.dat never',
		subject,
		from: ['Olivia Outlook <olivia@example.com>'],
		to: [MAILBOX],
		date: '2026-11-03T08:15:00Z',
		body: {contains: [body]},
		attachments: [attachment('notes.txt', 'text/plain', notes), attachment('order.csv', 'text/csv', csv)],
	});
}

function addressesSample()
{
	const report = Buffer.from('Zeile 1\nZeile 2\n');
	const subject = 'E2E Adressen: Grüße an alle';
	write('addresses-to-cc-bcc', message([
		['From', `${encodedWord('Jürgen Absender')} <juergen@example.net>`],
		['To', `${MAILBOX}, Dave Kollege <dave@example.net>`],
		['Cc', 'Erin Copy <erin@example.net>'],
		['Bcc', 'Frank Blind <frank@example.net>'],
		['Subject', encodedWord(subject)],
		['Date', 'Wed, 04 Nov 2026 14:00:00 +0100'],
		['Message-ID', '<e2e-addresses@example.net>'],
	], 'e2e-addresses', [
		{contentType: 'text/plain; charset="utf-8"', data: Buffer.from('Hallo zusammen,\nbitte den Bericht prüfen.\n')},
		{contentType: 'text/plain; name="bericht.txt"', disposition: 'attachment; filename="bericht.txt"', data: report},
	]), {
		description: 'several To, Cc and Bcc, RFC 2047 subject and sender name: address display and Reply All recipients',
		subject,
		from: ['Jürgen Absender <juergen@example.net>'],
		to: [MAILBOX, 'Dave Kollege <dave@example.net>'],
		cc: ['Erin Copy <erin@example.net>'],
		bcc: ['Frank Blind <frank@example.net>'],
		date: '2026-11-04T13:00:00Z',
		body: {contains: ['bitte den Bericht prüfen.']},
		attachments: [attachment('bericht.txt', 'text/plain', report)],
	});
}

tnefSample();
addressesSample();
