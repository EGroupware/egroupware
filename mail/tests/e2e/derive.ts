/**
 * What reply and forward must produce, derived from what the mail they start from shows
 *
 * Only the sample's own .json is written by hand: everything a reply or forward of it - or a reply
 * to that forward, and so on - must show follows from it by the rules below. That is what lets the
 * tests go any number of levels deep without anyone writing expectations for each level.
 */
import {AttachmentExpect, MailExpect} from './samples';

export type Action = 'reply' | 'reply_all' | 'forwardinline' | 'forwardasattach';
export const ACTIONS : Action[] = ['reply', 'reply_all', 'forwardinline', 'forwardasattach'];

/** the test mailbox: what every test user's mail account reads, and where the tests send to */
export const MAILBOX = (process.env.E2E_MAIL_USER || 'e2email@example.org').toLowerCase();

/** what the compose window opened by an action must contain */
export interface ComposeExpect
{
	subject : string;
	/** addresses To and Cc must hold together, undefined: not checked */
	recipients? : string[];
	/** attachment names */
	attachments : string[];
	bodyContains : string[];
}

/** the bare, lower-cased address of "Name <address>" or "address" */
export function address(email : string) : string
{
	return (email.match(/<([^>]+)>\s*$/)?.[1] ?? email).trim().toLowerCase();
}

/** "Re: " is not repeated for a reply to a reply, "[FWD] " is for a forward of a forward, as in most clients */
function prefixed(prefix : string, subject : string) : string
{
	return prefix === 'Re: ' && subject.startsWith(prefix) ? subject : prefix + subject;
}

export function composeExpect(action : Action, mail : MailExpect) : ComposeExpect
{
	const fromSelf = (mail.from ?? []).every(from => address(from) === MAILBOX);
	// a reply goes to Reply-To instead of From, if the mail has one (RFC 5322 3.6.3)
	const replyTo = mail.replyTo?.length ? mail.replyTo : mail.from ?? [];
	switch (action)
	{
		case 'reply':
			return {
				subject: prefixed('Re: ', mail.subject),
				// a reply to one's own mail: which address it goes to is not checked
				recipients: fromSelf && !mail.replyTo?.length ? undefined : replyTo.map(address),
				attachments: [],
				bodyContains: mail.body.contains ?? [],
			};
		case 'reply_all':
			return {
				subject: prefixed('Re: ', mail.subject),
				// everyone the mail went to, and where replies go, except the test mailbox itself
				recipients: [...new Set([...replyTo, ...mail.to ?? [], ...mail.cc ?? []].map(address))]
					.filter(a => a !== MAILBOX),
				attachments: [],
				bodyContains: mail.body.contains ?? [],
			};
		case 'forwardinline':
			return {
				subject: prefixed('[FWD] ', mail.subject),
				recipients: [],
				attachments: mail.attachments.map(a => a.name),
				bodyContains: mail.body.contains ?? [],
			};
		case 'forwardasattach':
			return {
				subject: prefixed('[FWD] ', mail.subject),
				recipients: [],
				attachments: [`${mail.subject}.eml`],
				bodyContains: [],
			};
	}
}

/**
 * what the mail the test sent from that compose window must show once it is received
 *
 * The test sends everything to the test mailbox (nothing leaves the test server), with subject
 * `subject`, no earlier than `sentAfter`.
 */
export function receivedExpect(action : Action, mail : MailExpect, subject : string, sentAfter : number) : MailExpect
{
	let attachments : AttachmentExpect[] = [];
	if (action === 'forwardinline')
	{
		attachments = mail.attachments;
	}
	else if (action === 'forwardasattach')
	{
		attachments = [{name: `${mail.subject}.eml`, type: 'message/rfc822', message: mail}];
	}
	return {
		subject,
		from: [MAILBOX],
		to: [MAILBOX],
		cc: [],
		bcc: [],
		sentAfter,
		body: {contains: action === 'forwardasattach' ? [] : mail.body.contains ?? []},
		attachments,
		source: [MAILBOX],
	};
}
