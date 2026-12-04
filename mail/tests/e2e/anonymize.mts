/**
 * Anonymise an email for the mail end-to-end samples, keeping what display bugs depend on
 *
 * Replaced: every address (consistently, the same address always becomes the same fake one), every
 * word of names, subjects and text bodies (letter by letter: lower case stays lower case, digits
 * stay digits, the length stays, non-ASCII letters are kept, so charset problems survive), URLs,
 * message ids, file names (but not their extension, nor names mail clients generate, like
 * winmail.dat or ATT00001.htm), and the content of attachments: text is
 * scrambled like the body, images become a tiny valid image of the same type, everything else a
 * short placeholder. Attached messages and Outlook winmail.dat (TNEF) archives are anonymised
 * inside, see tnef.mts. Trace headers (Received, DKIM, X-..., ...) are dropped.
 *
 * Kept: the MIME structure, boundaries, content types, charsets, transfer encodings, the encoded
 * forms of headers and file names (RFC 2047 / RFC 2231), cid: references, dates, HTML tags, and the
 * usual reply / forward prefixes and header labels ("Re:", "Fwd:", "AW:", "From:", "Betreff:", ...).
 *
 * Not kept: signatures (S/MIME, PGP, DKIM) - they no longer match - and anything that depends on
 * the exact words, URLs or attachment bytes. That is what the options are for: keep the subject,
 * the text parts or the attachments unchanged, and anonymise the rest. A sample is added because it
 * shows a bug, so its test has to fail: if it passes once anonymised, the trigger was anonymised
 * away, add it again keeping more.
 */
import {createHash, randomBytes} from 'node:crypto';
import {anonymiseTnef} from './tnef.mts';

/** what anonymising one message did, for the summary add-sample prints */
export interface AnonymiseReport
{
	addresses : number;
	attachments : number;
	notes : string[];
}

/** addresses and domains that are already made up, left as they are */
const FAKE_DOMAIN = /(^|\.)(example\.(com|net|org)|[a-z0-9-]+\.(invalid|test|example|localhost))$/i;

/** words a scrambled text keeps, as reply / forward handling may look for them */
const KEEP_WORDS = new Set(['re', 'fw', 'fwd', 'aw', 'wg', 'sv', 'vs', 'tr', 'rif', 'antw', 'r', 'i', 'enc',
	'from', 'to', 'cc', 'bcc', 'subject', 'date', 'sent', 'von', 'an', 'kopie', 'betreff', 'datum', 'gesendet',
	'de', 'para', 'asunto', 'objet', 'envoyé', 'à', 'original', 'message', 'forwarded', 'nachricht',
	'weitergeleitete', 'ursprüngliche', 'mailto', 'http', 'https', 'cid', 'nbsp', 'amp', 'lt', 'gt', 'quot']);

/** headers that are kept (anonymised), everything else is dropped */
const KEEP_HEADERS = new Set(['from', 'to', 'cc', 'bcc', 'reply-to', 'sender', 'subject', 'date', 'message-id',
	'in-reply-to', 'references', 'mime-version', 'content-type', 'content-transfer-encoding',
	'content-disposition', 'content-id', 'content-description', 'content-language', 'content-location',
	'importance', 'priority', 'disposition-notification-to']);

const ADDRESS_HEADERS = new Set(['from', 'to', 'cc', 'bcc', 'reply-to', 'sender', 'disposition-notification-to']);

// smallest valid images, so an anonymised inline image still loads
const IMAGES : Record<string, string> = {
	'image/png': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
	'image/gif': 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
	'image/jpeg': '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
};
const PDF = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';
// an empty zip archive (end of central directory only), as docx/xlsx/odt/zip placeholder
const ZIP = Buffer.from('504b0506000000000000000000000000000000000000', 'hex');

export interface AnonymiseOptions
{
	/** keep the subject as it is */
	keepSubject? : boolean;
	/** keep text bodies (text/* parts that are not attachments) as they are */
	keepBody? : boolean;
	/** keep attachment contents (incl. the files inside a winmail.dat) as they are */
	keepAttachments? : boolean;
}

/** lines a scrambled text keeps: armor, uuencode and iCalendar/vCard structure in a text body */
const KEEP_LINE = /^(-----(BEGIN|END) [A-Z0-9 ]+-----|begin [0-7]{3,4} .*|end|(BEGIN|END):[A-Z-]+|Version: .*|Hash: .*)\s*$/;

/**
 * file names mail clients generate rather than users choose, kept unchanged: Outlook's winmail.dat
 * (TNEF) and ATT00001.htm parts, S/MIME and PGP parts, numbered inline images, unnamed parts and
 * the RTF body a TNEF decoder reports
 */
const GENERATED_FILE_NAME = /^(winmail\.dat|ATT\d+(\.\w+)?|smime\.p7[msc]|signature\.asc|encrypted\.asc|PGPexch\.htm(\.pgp)?|PGPMIME version identification|image\d+\.(png|jpe?g|gif|bmp)|noname|unnamed|untitled(\.\w+)?|Untitled attachment \d+\.\w+|invite\.ics)$/i;

export class Anonymiser
{
	readonly options : AnonymiseOptions;

	// a plain property, not a parameter property: Node runs this file with type stripping only
	constructor(options : AnonymiseOptions = {})
	{
		this.options = options;
	}

	/** per run: makes the scrambling impossible to reverse by trying names */
	private readonly salt = randomBytes(16);
	private readonly addresses = new Map<string, string>();
	private readonly domains = new Map<string, string>();
	private readonly ids = new Map<string, string>();
	readonly report : AnonymiseReport = {addresses: 0, attachments: 0, notes: []};

	private hash(text : string) : Buffer
	{
		return createHash('sha256').update(this.salt).update(text).digest();
	}

	/** a word scrambled letter by letter, the same word always the same way */
	word(word : string) : string
	{
		if (KEEP_WORDS.has(word.toLowerCase()) || !/[A-Za-z0-9]/.test(word)) return word;
		const h = this.hash(word.toLowerCase());
		let i = 0;
		return word.replace(/[A-Za-z0-9]/g, c =>
		{
			const r = h[i++ % h.length];
			if (c >= '0' && c <= '9') return String(r % 10);
			const letter = String.fromCharCode(97 + r % 26);
			return c >= 'A' && c <= 'Z' ? letter.toUpperCase() : letter;
		});
	}

	/** the fake address for a real one: personN@<fake domain of its domain> */
	address(address : string) : string
	{
		const [local, domain = ''] = address.split('@');
		if (FAKE_DOMAIN.test(domain)) return address;
		const key = address.toLowerCase();
		if (!this.addresses.has(key))
		{
			if (!this.domains.has(domain.toLowerCase()))
			{
				this.domains.set(domain.toLowerCase(), `domain${this.domains.size + 1}.example.com`);
			}
			this.addresses.set(key, `person${this.addresses.size + 1}@${this.domains.get(domain.toLowerCase())}`);
			this.report.addresses++;
		}
		const fake = this.addresses.get(key)!;
		// keep the case of the first letter, some bugs are about address matching
		return local && local[0] !== local[0].toLowerCase() ? fake[0].toUpperCase() + fake.slice(1) : fake;
	}

	/** a content id: its domain part, if any, mapped like an address's - in the header and every cid: alike */
	contentId(id : string) : string
	{
		return id.replace(/@([\w.-]+)/, (m, domain) => FAKE_DOMAIN.test(domain) ? m : '@' + this.address(`x@${domain}`).replace(/^[^@]*@/, ''));
	}

	/** a message id, the same one always becoming the same fake one */
	messageId(id : string) : string
	{
		if (!this.ids.has(id)) this.ids.set(id, `${this.hash(id).toString('hex').slice(0, 16)}@example.com`);
		return this.ids.get(id)!;
	}

	/** free text: addresses and URLs replaced, every other word scrambled (structural lines kept) */
	text(text : string) : string
	{
		if (/\n/.test(text)) return text.split(/(\r?\n)/).map(line => KEEP_LINE.test(line) ? line : this.line(line)).join('');
		return this.line(text);
	}

	private line(text : string) : string
	{
		return text.replace(/(mailto:)?([\w.+'-]+@[\w-]+(?:\.[\w-]+)+)|(https?|ftp):\/\/[^\s<>"')\]]+|[\p{L}\p{N}_]+/gu,
			(match, mailto, email, scheme) =>
				email ? (mailto ?? '') + this.address(email) :
				scheme ? `${scheme}://example.com/${this.word(match.replace(/^\w+:\/\/[^/]+\/?/, '').replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || 'x')}` :
				this.word(match));
	}

	/** HTML: text and the values of text-like attributes anonymised, tags, styles and cid: kept */
	html(html : string) : string
	{
		return html.split(/(<!--[\s\S]*?-->|<style\b[\s\S]*?<\/style>|<script\b[\s\S]*?<\/script>|<[^>]*>)/i).map((part, i) =>
		{
			if (i % 2 === 0) return this.text(part.replace(/&(#\d+|#x[0-9a-f]+|\w+);/gi, '\u0000$1\u0001'))
				.replace(/\u0000([^\u0001]*)\u0001/g, '&$1;');
			if (/^<(!--|style|script)/i.test(part)) return part;
			return part.replace(/\b(href|src|alt|title|value|content|data-[\w-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, (attr, name, value) =>
			{
				const quote = /^["']/.test(value) ? value[0] : '';
				const inner = quote ? value.slice(1, -1) : value;
				if (/^cid:/i.test(inner)) return `${name}=${quote}cid:${this.contentId(inner.slice(4))}${quote}`;
				return /^#/.test(inner) || /^(data:)/i.test(inner) && name.toLowerCase() !== 'src' ?
					attr : `${name}=${quote}${this.text(inner)}${quote}`;
			});
		}).join('');
	}

	/** RTF: text anonymised, control words and groups kept (html in \*\htmltag groups keeps its tags) */
	rtf(rtf : string) : string
	{
		return rtf.split(/(\\[a-z]+-?\d* ?|\\'[0-9a-f]{2}|\\u-?\d+ ?|\\[^a-z]|[{}])/i)
			.map((part, i) => i % 2 ? part : this.html(part)).join('');
	}

	/**
	 * a file name: base scrambled, extension kept - except the names mail clients make up
	 * themselves (winmail.dat, ATT00001.htm, smime.p7s, image001.png, ...): never personal, and
	 * what a bug can depend on, eg. code recognising an Outlook TNEF archive by its name
	 */
	fileName(name : string) : string
	{
		if (GENERATED_FILE_NAME.test(name.trim())) return name;
		const dot = name.lastIndexOf('.');
		return dot > 0 ? this.text(name.slice(0, dot)) + name.slice(dot) : this.text(name);
	}

	/** iCalendar / vCard: values anonymised, property names, dates and recurrence rules kept */
	calendar(text : string) : string
	{
		const keep = /^(BEGIN|END|VERSION|PRODID|METHOD|CALSCALE|DTSTART|DTEND|DTSTAMP|DUE|CREATED|LAST-MODIFIED|RRULE|EXDATE|RDATE|EXRULE|DURATION|TZID|TZOFFSETFROM|TZOFFSETTO|TZNAME|STATUS|SEQUENCE|TRANSP|CLASS|PRIORITY|ACTION|TRIGGER|RECURRENCE-ID|PARTSTAT|X-MICROSOFT-[\w-]+|X-MS-[\w-]+|REV|KIND|GENDER)$/i;
		return text.replace(/^([A-Z][\w-]*)((?:;[^:]*)?):(.*)$/gim, (line, name, params, value) =>
		{
			params = params.replace(/(CN|EMAIL)=("[^"]*"|[^;:]*)/gi, (p : string, key : string, v : string) => `${key}=${this.text(v)}`);
			return `${name}${params}:${keep.test(name) ? value : name.toUpperCase() === 'UID' ? this.messageId(value) : this.text(value)}`;
		});
	}

	/** the anonymised bytes of an attachment (or a file inside a winmail.dat) */
	content(type : string, name : string, data : Buffer) : Buffer
	{
		if (this.options.keepAttachments) return data;
		this.report.attachments++;
		type = type.toLowerCase();
		const ext = name.toLowerCase().replace(/^.*\./, '');
		if (IMAGES[type] || ['png', 'gif', 'jpg', 'jpeg'].includes(ext))
		{
			return Buffer.from(IMAGES[type] ?? IMAGES[ext === 'jpg' ? 'image/jpeg' : `image/${ext}`], 'base64');
		}
		if (type === 'application/pdf' || ext === 'pdf') return Buffer.from(PDF);
		if (/zip|officedocument|opendocument/.test(type) || ['zip', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp'].includes(ext)) return ZIP;
		if (type === 'application/ms-tnef' || type === 'application/vnd.ms-tnef' || name.toLowerCase() === 'winmail.dat')
		{
			return anonymiseTnef(data, this);
		}
		if (type === 'message/rfc822' || ext === 'eml') return this.message(data);
		if (type.startsWith('text/') || ['txt', 'csv', 'ics', 'vcf', 'htm', 'html', 'rtf', 'xml', 'json', 'md'].includes(ext))
		{
			const text = data.toString('utf-8');
			return Buffer.from(/calendar|vcard/.test(type) || ['ics', 'vcf'].includes(ext) ? this.calendar(text) :
				/html|xml/.test(type) || ['htm', 'html', 'xml'].includes(ext) ? this.html(text) :
				/rtf/.test(type) || ext === 'rtf' ? this.rtf(text) : this.text(text), 'utf-8');
		}
		return Buffer.from(`anonymised ${type || 'attachment'}, ${data.length} bytes\n`);
	}

	/** a whole message, as bytes */
	message(raw : Buffer) : Buffer
	{
		const text = raw.toString('latin1');
		const eol = /\r\n/.test(text) ? '\r\n' : '\n';
		return Buffer.from(this.entity(text, eol), 'latin1');
	}

	/** a MIME entity (message or body part) as a latin1 string: its headers, then its body */
	private entity(text : string, eol : string, defaultType = 'text/plain') : string
	{
		const split = text.search(/\r?\n\r?\n/);
		const headerText = split < 0 ? text : text.slice(0, split);
		let body = split < 0 ? '' : text.slice(split).replace(/^\r?\n\r?\n/, '');
		const headers = headerText.split(/\r?\n(?![ \t])/).filter(h => h.trim()).map(h =>
		{
			const colon = h.indexOf(':');
			return {name: h.slice(0, colon).trim(), value: h.slice(colon + 1).replace(/\r?\n[ \t]+/g, ' ').trim()};
		});
		const get = (name : string) => headers.find(h => h.name.toLowerCase() === name)?.value ?? '';
		const contentType = get('content-type') || defaultType;
		const type = contentType.split(';')[0].trim().toLowerCase();
		const encoding = get('content-transfer-encoding').toLowerCase();
		const params = parseParams(contentType);
		const fileName = decodeParam(parseParams(get('content-disposition')), 'filename') ?? decodeParam(params, 'name') ?? '';

		if (type.startsWith('multipart/') && params.boundary)
		{
			body = this.multipart(body, params.boundary, eol, type === 'multipart/digest' ? 'message/rfc822' : 'text/plain');
		}
		else
		{
			const decoded = decodeBody(body, encoding);
			let anonymised : Buffer;
			if (type.startsWith('text/') && !fileName && !/attachment/i.test(get('content-disposition')) && this.options.keepBody)
			{
				anonymised = decoded;
			}
			else if (type.startsWith('text/') && !fileName && !/attachment/i.test(get('content-disposition')))
			{
				const charset = (params.charset ?? 'us-ascii').toLowerCase();
				const string = decodeCharset(decoded, charset);
				const result = type === 'text/html' ? this.html(string) : /calendar|vcard/.test(type) ? this.calendar(string) :
					type === 'text/rtf' || type === 'text/richtext' ? this.rtf(string) : this.text(string);
				anonymised = encodeCharset(result, charset);
			}
			else if (type === 'message/rfc822' && !['base64', 'quoted-printable'].includes(encoding))
			{
				anonymised = Buffer.from(this.entity(decoded.toString('latin1'), eol), 'latin1');
			}
			else if (/^application\/(pgp|pkcs7|x-pkcs7)/.test(type))
			{
				this.report.notes.push(`${type}: replaced, signatures and encrypted parts can not be kept (use --unchanged)`);
				anonymised = Buffer.from(`anonymised ${type}\n`);
			}
			else
			{
				anonymised = this.content(type, fileName, decoded);
			}
			body = encodeBody(anonymised, encoding, eol);
		}
		const out = headers.filter(h => KEEP_HEADERS.has(h.name.toLowerCase()))
			.map(h => `${h.name}: ${this.header(h.name.toLowerCase(), h.value)}`);
		return out.join(eol) + eol + eol + body;
	}

	private multipart(body : string, boundary : string, eol : string, defaultType : string) : string
	{
		const delimiter = new RegExp(`^--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(--)?[ \\t]*$`, 'm');
		const parts : string[] = [];
		let rest = body, preamble : string | undefined, epilogue = '';
		for (let m; (m = delimiter.exec(rest));)
		{
			const chunk = rest.slice(0, m.index).replace(/\r?\n$/, '');
			if (preamble === undefined) preamble = chunk; else parts.push(chunk);
			rest = rest.slice(m.index + m[0].length).replace(/^\r?\n/, '');
			if (m[1]) { epilogue = rest; break; }
		}
		return [this.text(preamble ?? ''), ...parts.map(p => `--${boundary}${eol}${this.entity(p, eol, defaultType)}`)]
			.join(eol) + `${eol}--${boundary}--${eol}${this.text(epilogue)}`;
	}

	/** one header value, anonymised in its original form */
	private header(name : string, value : string) : string
	{
		if (name === 'subject' && this.options.keepSubject) return value;
		if (name === 'date' || name === 'mime-version' || name === 'content-transfer-encoding' ||
			name === 'importance' || name === 'priority' || name === 'content-language') return value;
		if (name === 'message-id' || name === 'in-reply-to' || name === 'references' || name === 'content-id')
		{
			// cid: references in HTML parts use the content-id: only its domain is mapped, like there
			return name === 'content-id' ? value.replace(/<([^>]*)>/g, (m, id) => `<${this.contentId(id)}>`) :
				value.replace(/<([^>]*)>/g, (m, id) => `<${this.messageId(id)}>`);
		}
		if (name === 'content-type' || name === 'content-disposition')
		{
			return value.replace(/(;\s*)((?:file)?name)(\*\d*\*?)?=("[^"]*"|[^;\s]*)/gi, (m, sep, key, star, v) =>
				`${sep}${key}${star ?? ''}=${this.paramValue(v, !!star && star.endsWith('*') && !/^\*\d+\*$/.test(star) ? 'extended' : star?.endsWith('*') ? 'continued' : 'plain')}`);
		}
		const encodedWords = (text : string) => text.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (m, charset, enc, data) =>
			encodeWord(this.text(decodeWord(charset, enc, data)), charset, enc));
		if (ADDRESS_HEADERS.has(name))
		{
			return encodedWords(value).replace(/("(?:[^"\\]|\\.)*")|=\?[^?]+\?[bq]\?[^?]*\?=|([^\s<>",;:()]+@[^\s<>",;:()]+)|[\p{L}\p{N}_]+/giu,
				(m, quoted, email) => quoted ? `"${this.text(quoted.slice(1, -1))}"` : email ? this.address(email) :
					m.startsWith('=?') ? m : this.word(m));
		}
		return encodedWords(value).replace(/=\?[^?]+\?[bq]\?[^?]*\?=|[^=?]+/gi, m => m.startsWith('=?') ? m : this.text(m));
	}

	/** a (file) name parameter value, in the same encoding it came in */
	private paramValue(value : string, form : 'plain' | 'extended' | 'continued') : string
	{
		const quote = value.startsWith('"');
		const inner = quote ? value.slice(1, -1) : value;
		let result : string;
		if (form === 'extended')
		{
			// RFC 2231: charset'language'percent-encoded
			const [charset, lang, data = ''] = inner.split("'");
			const bytes = Buffer.from(data.replace(/%([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
			const name = this.fileName(decodeCharset(bytes, charset || 'us-ascii'));
			result = `${charset}'${lang ?? ''}'${[...encodeCharset(name, charset || 'us-ascii')]
				.map(b => /[A-Za-z0-9._-]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : '%' + b.toString(16).toUpperCase().padStart(2, '0')).join('')}`;
		}
		else if (/=\?[^?]+\?[bq]\?/i.test(inner))
		{
			result = inner.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (m, charset, enc, data) =>
				encodeWord(this.fileName(decodeWord(charset, enc, data)), charset, enc));
		}
		else
		{
			// a continuation is only part of the name: scramble it without looking for an extension
			result = form === 'continued' ? this.text(inner) : this.fileName(inner);
		}
		return quote ? `"${result}"` : result;
	}
}

/** Content-Type / Content-Disposition parameters, names lower case */
function parseParams(value : string) : Record<string, string>
{
	const params : Record<string, string> = {};
	for (const m of value.matchAll(/;\s*([\w*-]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^;]*)/g))
	{
		params[m[1].toLowerCase()] = m[2].trim().replace(/^"(.*)"$/s, '$1');
	}
	return params;
}

/** a (file) name parameter, decoded from RFC 2231 or RFC 2047 */
function decodeParam(params : Record<string, string>, name : string) : string | undefined
{
	if (params[name + '*'])
	{
		const [charset, , data = ''] = params[name + '*'].split("'");
		return decodeCharset(Buffer.from(decodeURIComponent(data).split('').map(c => c.charCodeAt(0) & 0xFF)), charset || 'utf-8');
	}
	if (params[name + '*0'] || params[name + '*0*'])
	{
		return Object.keys(params).filter(k => k.startsWith(name + '*')).sort().map(k => params[k]).join('');
	}
	const v = params[name];
	return v?.replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (m, c, e, d) => decodeWord(c, e, d));
}

function decodeWord(charset : string, encoding : string, data : string) : string
{
	const bytes = encoding.toLowerCase() === 'b' ? Buffer.from(data, 'base64') :
		Buffer.from(data.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
	return decodeCharset(bytes, charset.replace(/\*.*$/, ''));
}

function encodeWord(text : string, charset : string, encoding : string) : string
{
	const bytes = encodeCharset(text, charset.replace(/\*.*$/, ''));
	const data = encoding.toLowerCase() === 'b' ? bytes.toString('base64') :
		[...bytes].map(b => b === 0x20 ? '_' : /[A-Za-z0-9!*+\-/]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) :
			'=' + b.toString(16).toUpperCase().padStart(2, '0')).join('');
	return `=?${charset}?${encoding}?${data}?=`;
}

function decodeBody(body : string, encoding : string) : Buffer
{
	if (encoding === 'base64') return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
	if (encoding === 'quoted-printable')
	{
		return Buffer.from(body.replace(/=\r?\n/g, '').replace(/=([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))), 'latin1');
	}
	return Buffer.from(body, 'latin1');
}

function encodeBody(data : Buffer, encoding : string, eol : string) : string
{
	if (encoding === 'base64') return (data.toString('base64').match(/.{1,76}/g) ?? ['']).join(eol) + eol;
	if (encoding === 'quoted-printable')
	{
		return data.toString('latin1').split(/\r?\n/).map(line =>
		{
			let out = '', length = 0;
			for (const [i, c] of [...line].entries())
			{
				const code = c.charCodeAt(0);
				const last = i === line.length - 1;
				const enc = code > 126 || c === '=' || (code < 32 && c !== '\t') || (last && (c === ' ' || c === '\t')) ?
					'=' + code.toString(16).toUpperCase().padStart(2, '0') : c;
				if (length + enc.length > 75) { out += '=' + eol; length = 0; }
				out += enc;
				length += enc.length;
			}
			return out;
		}).join(eol);
	}
	return data.toString('latin1');
}

const singleByte = new Map<string, Map<string, number>>();

function decodeCharset(bytes : Buffer, charset : string) : string
{
	try
	{
		return new TextDecoder(charset.toLowerCase() === 'us-ascii' ? 'windows-1252' : charset).decode(bytes);
	}
	catch (e)
	{
		return bytes.toString('latin1');
	}
}

/** text back into the charset it came in: UTF-8, or any single byte charset (by reversing its decoder) */
function encodeCharset(text : string, charset : string) : Buffer
{
	const name = charset.toLowerCase();
	if (/^utf-?8$/.test(name)) return Buffer.from(text, 'utf-8');
	let table = singleByte.get(name);
	if (!table)
	{
		table = new Map();
		try
		{
			const decoded = new TextDecoder(name === 'us-ascii' ? 'windows-1252' : name).decode(Uint8Array.from({length: 256}, (_, i) => i));
			if ([...decoded].length !== 256) throw new Error('multi-byte');
			[...decoded].forEach((c, i) => table!.has(c) || table!.set(c, i));
		}
		catch (e)
		{
			// not a single byte charset: unchanged non-ASCII text can not be re-encoded, use UTF-8
			return Buffer.from(text, 'utf-8');
		}
		singleByte.set(name, table);
	}
	return Buffer.from([...text].map(c => table!.get(c) ?? 0x3F));
}
