/**
 * Sample emails for the mail end-to-end tests: mail/tests/e2e/samples/<name>.eml + <name>.json
 *
 * The .json says what a correct display of the .eml shows (a MailExpect), see add-sample.mts for
 * how to add one and what each field means.
 */
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

export type Protocol = 'jmap' | 'imap';

export interface AttachmentExpect
{
	/** name as shown in the attachment list */
	name : string;
	/** MIME type the attachment list gives it */
	type? : string;
	size? : number;
	/** what clicking its Download action must produce, omit to only check it is listed */
	download? : {filename? : string, sha256? : string};
	/** an attached message (message/rfc822): what opening it must show */
	message? : MailExpect;
}

/** what a correct display of one mail shows */
export interface MailExpect
{
	subject : string;
	/** addresses as "Name <address>" or just "address": the address must match, the name be shown */
	from? : string[];
	to? : string[];
	cc? : string[];
	bcc? : string[];
	/** the Reply-To header: where a reply goes instead of From */
	replyTo? : string[];
	/** the Date header, as ISO 8601 */
	date? : string;
	/** for a mail sent by the test itself: sent no earlier than this (ms since epoch) */
	sentAfter? : number;
	body : {contains? : string[], notContains? : string[], inlineImages? : number};
	attachments : AttachmentExpect[];
	/** lines "Show source" must contain */
	source? : string[];
}

export interface Sample extends MailExpect
{
	name : string;
	description : string;
	/** "sha256:<hex>" of the email the sample was made from, before anonymising: add-sample.mts adds an email only once */
	original? : string;
	/**
	 * "<protocol>/<test>" => reason: broken today, expected to fail until fixed
	 *
	 * <test> is a test title as the report shows it ("preview", "popup", "source", "reply_all",
	 * "forwardasattach > reply", ...), "*" stands for every protocol or every test.
	 */
	knownFailures? : Record<string, string>;
}

const dir = join(__dirname, 'samples');

export const samples : Sample[] = readdirSync(dir)
	.filter(file => file.endsWith('.json'))
	.sort()
	.map(file =>
	{
		const name = file.replace(/\.json$/, '');
		const spec = JSON.parse(readFileSync(join(dir, file), 'utf-8'));
		if (!spec.subject)
		{
			throw new Error(`${file}: "subject" missing, it is how the test finds the message`);
		}
		// "Show source" must show the message as stored: every line of the .eml
		const source = readFileSync(join(dir, `${name}.eml`), 'utf-8').split(/\r?\n/)
			.map(line => line.trim()).filter(line => line);
		return {attachments: [], body: {}, source, ...spec, name};
	});

/** reason, if this sample is known to fail in that protocol's test */
export function knownFailure(sample : Sample, protocol : Protocol, test : string) : string | undefined
{
	const failures = sample.knownFailures ?? {};
	return failures[`${protocol}/${test}`] ?? failures[`*/${test}`] ?? failures[`${protocol}/*`] ?? failures['*/*'];
}
