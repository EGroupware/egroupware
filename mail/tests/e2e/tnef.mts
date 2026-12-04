/**
 * Minimal reader and writer for Outlook TNEF archives (winmail.dat, application/ms-tnef)
 *
 * Only what the mail end-to-end samples need: the files attached inside an archive, with their
 * names and bytes. Written against the format description (MS-OXTNEF) on purpose, and not using
 * the TNEF decoder EGroupware itself uses, so a sample's expectations do not share its bugs.
 *
 * An archive is a signature, a key, then attributes: level (1 message, 2 attachment), attribute id
 * (type << 16 | id), length, data, checksum (sum of the data bytes). attAttachRendData starts the
 * next attachment, attAttachTitle is its short name, attAttachData its bytes, and attAttachment a
 * MAPI property list that may carry the long file name and MIME type.
 */

export const TNEF_SIGNATURE = 0x223E9F78;
const LEVEL_MESSAGE = 1, LEVEL_ATTACHMENT = 2;
const ATT_TNEF_VERSION = 0x00089006, ATT_OEM_CODEPAGE = 0x00069007, ATT_MESSAGE_CLASS = 0x00078008;
const ATT_ATTACH_REND_DATA = 0x00069002, ATT_ATTACH_TITLE = 0x00018010, ATT_ATTACH_DATA = 0x0006800F;
const ATT_ATTACHMENT = 0x00069005;
// MAPI properties of an attachment (attAttachment)
const PR_ATTACH_LONG_FILENAME = 0x3707, PR_ATTACH_MIME_TAG = 0x370E;

export interface TnefFile
{
	name : string;
	/** MIME type, if the archive says */
	type? : string;
	data : Buffer;
}

/** the files inside a TNEF archive */
export function readTnef(archive : Buffer) : TnefFile[]
{
	if (archive.length < 6 || archive.readUInt32LE(0) !== TNEF_SIGNATURE)
	{
		throw new Error('not a TNEF archive');
	}
	const files : TnefFile[] = [];
	let current : TnefFile | undefined;
	for (let pos = 6; pos + 9 <= archive.length;)
	{
		const level = archive.readUInt8(pos);
		const id = archive.readUInt32LE(pos + 1);
		const length = archive.readUInt32LE(pos + 5);
		const data = archive.subarray(pos + 9, pos + 9 + length);
		pos += 9 + length + 2;
		if (level !== LEVEL_ATTACHMENT) continue;
		switch (id)
		{
			case ATT_ATTACH_REND_DATA:
				current = {name: '', data: Buffer.alloc(0)};
				files.push(current);
				break;
			case ATT_ATTACH_TITLE:
				if (current && !current.name) current.name = data.toString('latin1').replace(/\0.*$/s, '');
				break;
			case ATT_ATTACH_DATA:
				if (current) current.data = Buffer.from(data);
				break;
			case ATT_ATTACHMENT:
				if (current)
				{
					const props = readMapiProps(data);
					if (typeof props.get(PR_ATTACH_LONG_FILENAME) === 'string') current.name = props.get(PR_ATTACH_LONG_FILENAME) as string;
					if (typeof props.get(PR_ATTACH_MIME_TAG) === 'string') current.type = props.get(PR_ATTACH_MIME_TAG) as string;
				}
				break;
		}
	}
	// embedded messages and OLE objects carry no file data of their own
	return files.filter(f => f.data.length);
}

/**
 * string-valued MAPI properties of a property list, by property id (other values are skipped)
 *
 * Stops quietly at anything it does not understand: the long file name and MIME type are a bonus,
 * attAttachTitle already gives a name.
 */
function readMapiProps(data : Buffer) : Map<number, string | null>
{
	const props = new Map<number, string | null>();
	const pad4 = (n : number) => (n + 3) & ~3;
	const fixed : Record<number, number> = {0x0002: 4, 0x0003: 4, 0x0004: 4, 0x0005: 8, 0x0006: 8, 0x0007: 8,
		0x000A: 4, 0x000B: 4, 0x0014: 8, 0x0040: 8, 0x0048: 16};
	try
	{
		const count = data.readUInt32LE(0);
		let pos = 4;
		for (let i = 0; i < count; i++)
		{
			const type = data.readUInt16LE(pos), id = data.readUInt16LE(pos + 2);
			pos += 4;
			if (id >= 0x8000)
			{
				// named property: GUID, kind, then an id or a name
				const kind = data.readUInt32LE(pos + 16);
				pos += 20;
				pos += kind === 0 ? 4 : 4 + pad4(data.readUInt32LE(pos));
			}
			const multi = (type & 0x1000) !== 0, base = type & 0x0FFF;
			const values = multi || [0x001E, 0x001F, 0x0102, 0x000D].includes(base) ? data.readUInt32LE((pos += 4) - 4) : 1;
			let value : string | null = null;
			for (let v = 0; v < values; v++)
			{
				if (fixed[base])
				{
					pos += fixed[base];
				}
				else if ([0x001E, 0x001F, 0x0102, 0x000D].includes(base))
				{
					const length = data.readUInt32LE(pos);
					const bytes = data.subarray(pos + 4, pos + 4 + length);
					pos += 4 + pad4(length);
					if (base === 0x001E) value = bytes.toString('latin1').replace(/\0+$/, '');
					if (base === 0x001F) value = bytes.toString('utf16le').replace(/\0+$/, '');
				}
				else
				{
					return props;
				}
			}
			props.set(id, value);
		}
	}
	catch (e)
	{
		// truncated or unknown: keep what was read so far
	}
	return props;
}

function attribute(level : number, id : number, data : Buffer) : Buffer
{
	const head = Buffer.alloc(9);
	head.writeUInt8(level, 0);
	head.writeUInt32LE(id, 1);
	head.writeUInt32LE(data.length, 5);
	const checksum = Buffer.alloc(2);
	checksum.writeUInt16LE(data.reduce((sum, byte) => (sum + byte) & 0xFFFF, 0));
	return Buffer.concat([head, data, checksum]);
}

/** a TNEF archive carrying the given files (short names only, no MAPI properties) */
export function writeTnef(files : {name : string, data : Buffer}[]) : Buffer
{
	const u32 = (...n : number[]) => { const b = Buffer.alloc(4 * n.length); n.forEach((v, i) => b.writeUInt32LE(v, 4 * i)); return b; };
	const signature = Buffer.alloc(6);
	signature.writeUInt32LE(TNEF_SIGNATURE, 0);
	signature.writeUInt16LE(0x0001, 4);
	const parts = [signature,
		attribute(LEVEL_MESSAGE, ATT_TNEF_VERSION, u32(0x00010000)),
		attribute(LEVEL_MESSAGE, ATT_OEM_CODEPAGE, u32(1252, 0)),
		attribute(LEVEL_MESSAGE, ATT_MESSAGE_CLASS, Buffer.from('IPM.Microsoft Mail.Note\0', 'latin1'))];
	for (const file of files)
	{
		// attachment type file, position, width, height, flags
		const rend = Buffer.alloc(14);
		rend.writeUInt16LE(1, 0);
		rend.writeUInt32LE(0xFFFFFFFF, 2);
		parts.push(attribute(LEVEL_ATTACHMENT, ATT_ATTACH_REND_DATA, rend),
			attribute(LEVEL_ATTACHMENT, ATT_ATTACH_TITLE, Buffer.from(file.name + '\0', 'latin1')),
			attribute(LEVEL_ATTACHMENT, ATT_ATTACH_DATA, file.data));
	}
	return Buffer.concat(parts);
}

// ------------------------------------------------------------------------------------------------
// Anonymising an archive in place
// ------------------------------------------------------------------------------------------------

/** what anonymiseTnef() needs of the Anonymiser (anonymize.mts) */
export interface TnefAnonymiser
{
	options : {keepSubject? : boolean, keepBody? : boolean, keepAttachments? : boolean};
	report : {notes : string[]};
	word(word : string) : string;
	text(text : string) : string;
	html(html : string) : string;
	rtf(rtf : string) : string;
	fileName(name : string) : string;
	contentId(id : string) : string;
	content(type : string, name : string, data : Buffer) : Buffer;
}

const ATT_MAPI_PROPS = 0x00069003, ATT_SUBJECT = 0x00018004, ATT_BODY = 0x0002800C;
const PT_STRING8 = 0x001E, PT_UNICODE = 0x001F, PT_BINARY = 0x0102, PT_OBJECT = 0x000D;
const FIXED_SIZE : Record<number, number> = {0x0002: 4, 0x0003: 4, 0x0004: 4, 0x0005: 8, 0x0006: 8, 0x0007: 8,
	0x000A: 4, 0x000B: 4, 0x0014: 8, 0x0040: 8, 0x0048: 16};
// MAPI properties kept as they are: they steer how the message is shown, they hold nothing personal
const KEEP_PROPS = new Set([0x001A /* message class */, 0x3703 /* attach extension */, 0x370E /* attach mime tag */,
	0x3705 /* attach method */]);
const PR_ATTACH_CONTENT_ID = 0x3712;
const FILE_NAME_PROPS = new Set([0x3704, 0x3707, 0x3001]);
const SUBJECT_PROPS = new Set([0x0037, 0x0070, 0x003D]);
const PR_BODY = 0x1000, PR_RTF_COMPRESSED = 0x1009, PR_HTML = 0x1013, PR_ATTACH_DATA_BIN = 0x3701;

/** printable runs in binary data, single byte or UTF-16, scrambled in place (same length), all other bytes kept */
function scrambleRuns(data : Buffer, anonymiser : TnefAnonymiser) : Buffer
{
	const scramble = (run : string) => run.replace(/[A-Za-z0-9]+/g, w => anonymiser.word(w));
	return Buffer.from(data.toString('latin1')
		.replace(/(?:[\x20-\x7e]\x00){3,}/g, run => scramble(run.replace(/\x00/g, '')).replace(/./g, '$&\x00'))
		.replace(/[\x20-\x7e]{3,}/g, scramble), 'latin1');
}

/**
 * A winmail.dat with the same structure, every text and file anonymised
 *
 * Attributes are rewritten one by one (with new lengths and checksums), MAPI property lists value by
 * value, the compressed RTF body is decompressed, anonymised and stored uncompressed ("MELA").
 * Anything not understood is kept with its printable runs scrambled.
 */
export function anonymiseTnef(archive : Buffer, anonymiser : TnefAnonymiser) : Buffer
{
	if (archive.length < 6 || archive.readUInt32LE(0) !== TNEF_SIGNATURE)
	{
		anonymiser.report.notes.push('winmail.dat is not a valid TNEF archive, replaced by a placeholder');
		return Buffer.from('anonymised invalid winmail.dat\n');
	}
	const {keepSubject, keepBody} = anonymiser.options;
	const parts : Buffer[] = [archive.subarray(0, 6)];
	let title = '';
	for (let pos = 6; pos + 9 <= archive.length;)
	{
		const level = archive.readUInt8(pos);
		const id = archive.readUInt32LE(pos + 1);
		const length = archive.readUInt32LE(pos + 5);
		let data : Buffer = archive.subarray(pos + 9, pos + 9 + length);
		pos += 9 + length + 2;
		const type = id >>> 16;
		if (id === ATT_ATTACH_TITLE)
		{
			title = data.toString('latin1').replace(/\0.*$/s, '');
			data = Buffer.from(anonymiser.fileName(title) + '\0', 'latin1');
		}
		else if (id === ATT_ATTACH_DATA)
		{
			data = anonymiser.content('', title, Buffer.from(data));
		}
		else if (id === ATT_MAPI_PROPS || id === ATT_ATTACHMENT)
		{
			data = rewriteMapiProps(data, anonymiser);
		}
		else if (id === ATT_SUBJECT ? !keepSubject : id === ATT_BODY ? !keepBody : type <= 0x0002 && id !== ATT_MESSAGE_CLASS)
		{
			// triples (sender), strings and text: printable runs scrambled in place
			data = scrambleRuns(data, anonymiser);
		}
		if (level === LEVEL_ATTACHMENT && id === ATT_ATTACH_REND_DATA) title = '';
		parts.push(attribute(level, id, Buffer.from(data)));
	}
	return Buffer.concat(parts);
}

/** a MAPI property list (attMAPIProps, attAttachment) with its values anonymised */
function rewriteMapiProps(data : Buffer, anonymiser : TnefAnonymiser) : Buffer
{
	const {keepSubject, keepBody} = anonymiser.options;
	const out : Buffer[] = [];
	const u32 = (n : number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
	const pad4 = (n : number) => (n + 3) & ~3;
	try
	{
		const count = data.readUInt32LE(0);
		out.push(data.subarray(0, 4));
		let pos = 4;
		for (let i = 0; i < count; i++)
		{
			const start = pos;
			const type = data.readUInt16LE(pos), id = data.readUInt16LE(pos + 2);
			pos += 4;
			if (id >= 0x8000)
			{
				const kind = data.readUInt32LE(pos + 16);
				pos += 20;
				pos += kind === 0 ? 4 : 4 + pad4(data.readUInt32LE(pos));
			}
			out.push(data.subarray(start, pos));
			const multi = (type & 0x1000) !== 0, base = type & 0x0FFF;
			const variable = [PT_STRING8, PT_UNICODE, PT_BINARY, PT_OBJECT].includes(base);
			const values = multi || variable ? data.readUInt32LE(pos) : 1;
			if (multi || variable) { out.push(data.subarray(pos, pos + 4)); pos += 4; }
			for (let v = 0; v < values; v++)
			{
				if (!variable)
				{
					if (!FIXED_SIZE[base]) throw new Error(`property type ${base}`);
					out.push(data.subarray(pos, pos + FIXED_SIZE[base]));
					pos += FIXED_SIZE[base];
					continue;
				}
				const length = data.readUInt32LE(pos);
				let value : Buffer = Buffer.from(data.subarray(pos + 4, pos + 4 + length));
				pos += 4 + pad4(length);
				const keep = KEEP_PROPS.has(id) || id >= 0x8000 && base !== PT_STRING8 && base !== PT_UNICODE ||
					keepSubject && SUBJECT_PROPS.has(id) || keepBody && [PR_BODY, PR_RTF_COMPRESSED, PR_HTML].includes(id);
				if (!keep) value = anonymiseValue(id, base, value, anonymiser);
				out.push(u32(value.length), value, Buffer.alloc(pad4(value.length) - value.length));
			}
		}
		out.push(data.subarray(pos));
		return Buffer.concat(out);
	}
	catch (e)
	{
		anonymiser.report.notes.push(`winmail.dat: a MAPI property list could not be read (${(e as Error).message}), its text was scrambled in place`);
		return scrambleRuns(data, anonymiser);
	}
}

function anonymiseValue(id : number, type : number, value : Buffer, anonymiser : TnefAnonymiser) : Buffer
{
	if (type === PT_STRING8 || type === PT_UNICODE)
	{
		const encoding = type === PT_UNICODE ? 'utf16le' : 'latin1';
		const nul = type === PT_UNICODE ? '\0' : '\0';
		const text = value.toString(encoding).replace(/\0+$/, '');
		const result = FILE_NAME_PROPS.has(id) ? anonymiser.fileName(text) : id === PR_ATTACH_CONTENT_ID ? anonymiser.contentId(text) : id === PR_HTML ? anonymiser.html(text) : anonymiser.text(text);
		return Buffer.from(result + nul, encoding);
	}
	if (id === PR_RTF_COMPRESSED)
	{
		const rtf = decompressRtf(value);
		return rtf === undefined ? scrambleRuns(value, anonymiser) : storeRtf(Buffer.from(anonymiser.rtf(rtf.toString('latin1')), 'latin1'));
	}
	if (id === PR_HTML) return Buffer.from(anonymiser.html(value.toString('latin1')), 'latin1');
	if (id === PR_ATTACH_DATA_BIN) return anonymiser.content('', '', value);
	return scrambleRuns(value, anonymiser);
}

/** the dictionary compressed RTF starts with (MS-OXRTFCP) */
const RTF_PREBUF = '{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern \\fscript ' +
	'\\fdecor MS Sans SerifSymbolArialTimes New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n\\par ' +
	'\\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx';

/** PR_RTF_COMPRESSED: the RTF, from "LZFu" compressed or "MELA" uncompressed form (MS-OXRTFCP) */
export function decompressRtf(data : Buffer) : Buffer | undefined
{
	if (data.length < 16) return undefined;
	const rawSize = data.readUInt32LE(4), magic = data.readUInt32LE(8);
	if (magic === 0x414C454D) return data.subarray(16, 16 + rawSize);
	if (magic !== 0x75465A4C) return undefined;
	const dict = Buffer.alloc(4096);
	dict.write(RTF_PREBUF, 'latin1');
	let write = RTF_PREBUF.length;
	const out : number[] = [];
	for (let pos = 16; pos < data.length && out.length < rawSize;)
	{
		const control = data[pos++];
		for (let bit = 0; bit < 8 && pos < data.length; bit++)
		{
			if (control & (1 << bit))
			{
				const token = data.readUInt16BE(pos);
				pos += 2;
				const offset = token >> 4, length = (token & 0xF) + 2;
				if (offset === write) return Buffer.from(out);
				for (let i = 0; i < length; i++)
				{
					const byte = dict[(offset + i) % 4096];
					out.push(byte);
					dict[write] = byte;
					write = (write + 1) % 4096;
				}
			}
			else
			{
				const byte = data[pos++];
				out.push(byte);
				dict[write] = byte;
				write = (write + 1) % 4096;
			}
		}
	}
	return Buffer.from(out);
}

/** RTF as PR_RTF_COMPRESSED in its uncompressed "MELA" form */
function storeRtf(rtf : Buffer) : Buffer
{
	const header = Buffer.alloc(16);
	header.writeUInt32LE(rtf.length + 12, 0);
	header.writeUInt32LE(rtf.length, 4);
	header.writeUInt32LE(0x414C454D, 8);
	header.writeUInt32LE(0, 12);
	return Buffer.concat([header, rtf]);
}
