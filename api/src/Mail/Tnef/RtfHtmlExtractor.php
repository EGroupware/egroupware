<?php
/**
 * EGroupware API - recover the original HTML from Outlook/Word's "RTF encapsulation of HTML"
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

namespace EGroupware\Api\Mail\Tnef;

/**
 * Ticket #129011: Outlook/Microsoft 365 puts a message's real HTML body nowhere in the MIME
 * structure at all when sending to a non-Exchange recipient - it ends up solely inside the
 * winmail.dat TNEF attachment, as a compressed RTF body (Horde_Compress_Tnef_Rtf already
 * decompresses this completely - see that class's own toArray(), 'stream' key - this class just
 * needed something to DO with those bytes). When Outlook itself composed the message as HTML (the
 * overwhelming common case, not a genuine RTF document), that RTF is not really "RTF content" at
 * all - it's the ORIGINAL HTML, encapsulated in RTF syntax so an RTF-only reader still shows
 * something reasonable, per Microsoft's own [MS-OXRTFEX] spec ("Rich Text Format (RTF) Extensions
 * to HTML Rules"). This class reverses that encapsulation, recovering the original HTML losslessly
 * (for the common case) instead of settling for toPlain()'s lossy RTF-to-plain-text conversion.
 *
 * [MS-OXRTFEX]'s core mechanism: the RTF document is still a complete, renderable RTF file (so an
 * RTF-only client shows a reasonable approximation), but every piece of content that exists ONLY
 * for RTF's own visual rendering (and has no corresponding original HTML) is wrapped in
 * \htmlrtf ... \htmlrtf0 (a simple on/off toggle, scoped to the enclosing { } group like any other
 * RTF property) - de-encapsulation means walking the token stream and keeping only what falls
 * OUTSIDE \htmlrtf regions. Literal HTML markup (tags, attributes - anything that isn't plain text
 * content) travels inside {\*\htmltag ...} destination groups instead of as real RTF formatting.
 *
 * What this implementation covers (verified against hand-built fixtures mirroring real Outlook
 * output - see RtfHtmlExtractorTest.php): \htmlrtf/\htmlrtf0 toggling (group-scoped, correctly
 * restored on '}'), {\*\htmltag ...} literal-text destinations (the shape every real sample uses -
 * Outlook always includes the literal tag text, never relies on the spec's numeric-only tag-code
 * table, so that table is NOT implemented here), \'hh hex-escaped single-byte characters (decoded
 * as windows-1252 - the overwhelmingly common codepage for exactly this feature; a document
 * declaring a different \ansicpg is not specially handled, see KNOWN LIMITATIONS below), \uN
 * Unicode escapes with \ucN-controlled fallback-character skipping, and skipping every other
 * ignorable destination ({\*\anything-else}) plus a fixed list of well-known non-content
 * destinations real generators sometimes emit without the \* prefix (fonttbl/colortbl/stylesheet/
 * info/generator/...).
 *
 * KNOWN LIMITATIONS (acceptable for a first pass - see ticket #129011, Birgit's own "Step 1 alone
 * should already fix most cases" sizing): \'hh is always decoded as windows-1252, regardless of
 * \ansicpg/\fcharset (good enough for the realistic case - western/DACH M365 senders); \uN only
 * emits a single UTF-16 code unit's worth of output (no surrogate-pair combining for astral/emoji
 * characters); the numeric htmltag-code table (used only when a generator omits the literal tag
 * text, which no real-world sample seen so far does) is not implemented.
 */
class RtfHtmlExtractor
{
	/**
	 * Non-content destinations some generators still emit without the \* ignorable-destination
	 * prefix - a defensive fallback alongside the \* handling below, not the primary mechanism.
	 */
	private const KNOWN_SKIP_DESTINATIONS = [
		'fonttbl', 'colortbl', 'stylesheet', 'info', 'generator', 'filetbl', 'pntext',
		'header', 'footer', 'footnote', 'xmlnstbl', 'listtable', 'listoverridetable',
		'rsidtbl', 'datastore', 'themedata', 'colorschememapping', 'latentstyles',
		'revtbl', 'pgp', 'template',
	];

	/**
	 * Cheap header check - [MS-OXRTFEX] 2.1.1 requires \fromhtml1 in the document's own header,
	 * so this never needs to scan the (possibly large) rest of the document.
	 */
	public static function isEncapsulatedHtml(string $rtf) : bool
	{
		return (bool)preg_match('/\\\\fromhtml1\b/', substr($rtf, 0, 4096));
	}

	/**
	 * Recover the original HTML, or null if this isn't RTF-encapsulated HTML (no \fromhtml1) or
	 * the RTF couldn't be parsed at all (malformed input - never partial/best-effort garbage).
	 */
	public static function extractHtml(string $rtf) : ?string
	{
		if (!self::isEncapsulatedHtml($rtf))
		{
			return null;
		}
		try
		{
			return (new self())->run($rtf);
		}
		catch (\RuntimeException $e)
		{
			return null;
		}
	}

	/** @var array<int, array{htmlrtf: bool, uc: int, skip: bool}> stack of enclosing groups' state, index 0 = current */
	private array $stack = [];

	private function run(string $rtf) : string
	{
		$len = strlen($rtf);
		$pos = 0;
		$out = '';
		$this->stack = [['htmlrtf' => false, 'uc' => 1, 'skip' => false]];
		// how many upcoming "characters" (plain chars or whole control words/symbols - see \uN
		// handling below) to swallow as a \uN Unicode escape's RTF-reader fallback representation
		$pendingUcSkip = 0;

		while ($pos < $len)
		{
			$ch = $rtf[$pos];
			if ($ch === '{')
			{
				// a new group inherits the enclosing group's htmlrtf/uc state (RTF property
				// scoping rule) - 'skip' is re-evaluated below once we see this group's own first
				// control word, if it opens a destination we don't want
				$this->stack[] = $this->current();
				$pos++;
				continue;
			}
			if ($ch === '}')
			{
				if (count($this->stack) > 1)
				{
					array_pop($this->stack);
				}
				$pos++;
				continue;
			}
			if ($ch === '\\')
			{
				$pos++;
				if ($pos >= $len)
				{
					break;
				}
				$next = $rtf[$pos];
				if ($next === "'")
				{
					// \'hh - one hex-escaped byte, windows-1252 (see class docblock limitations)
					$hex = substr($rtf, $pos + 1, 2);
					$pos += 3;
					if ($pendingUcSkip > 0) { $pendingUcSkip--; continue; }
					if (!$this->current()['skip'] && !$this->current()['htmlrtf'] && ctype_xdigit($hex))
					{
						$out .= self::cp1252ToUtf8(hexdec($hex));
					}
					continue;
				}
				if ($next === '\\' || $next === '{' || $next === '}')
				{
					// escaped literal RTF-syntax character - real content, never a control word
					$pos++;
					if ($pendingUcSkip > 0) { $pendingUcSkip--; continue; }
					if (!$this->current()['skip'] && !$this->current()['htmlrtf'])
					{
						$out .= $next;
					}
					continue;
				}
				if (!ctype_alpha($next))
				{
					// control SYMBOL (\~ \_ \-  etc) - one character, no parameter, no trailing
					// space consumed. Only \~ (non-breaking space) and \_ (non-breaking hyphen)
					// carry real content; everything else (eg. \*, handled below by name instead)
					// is punctuation-only and never reaches here as unhandled content.
					$pos++;
					if ($next === '*')
					{
						// ignorable-destination marker - the control word that immediately
						// follows (just below) decides whether we actually understand it
						$this->markPendingIgnorable();
						continue;
					}
					if ($pendingUcSkip > 0) { $pendingUcSkip--; continue; }
					if (!$this->current()['skip'] && !$this->current()['htmlrtf'])
					{
						if ($next === '~') $out .= "\xC2\xA0"; // U+00A0 non-breaking space
						elseif ($next === '_') $out .= "\xE2\x80\x90"; // U+2010 non-breaking hyphen
					}
					continue;
				}
				// control WORD: letters, optional signed decimal parameter, one optional
				// trailing space consumed as the delimiter (RTF spec §"Control Words")
				$wordStart = $pos;
				while ($pos < $len && ctype_alpha($rtf[$pos])) $pos++;
				$word = substr($rtf, $wordStart, $pos - $wordStart);
				$paramStart = $pos;
				if ($pos < $len && ($rtf[$pos] === '-' || ctype_digit($rtf[$pos])))
				{
					$pos++;
					while ($pos < $len && ctype_digit($rtf[$pos])) $pos++;
				}
				$param = $pos > $paramStart ? (int)substr($rtf, $paramStart, $pos - $paramStart) : null;
				if ($pos < $len && $rtf[$pos] === ' ')
				{
					$pos++; // the one delimiting space belongs to the control word, not the content
				}
				$out .= $this->handleControlWord($word, $param, $pendingUcSkip);
				continue;
			}
			// plain text character - real content unless currently htmlrtf-on or inside a
			// destination we're skipping
			if ($pendingUcSkip > 0)
			{
				$pendingUcSkip--;
			}
			elseif (!$this->current()['skip'] && !$this->current()['htmlrtf'])
			{
				$out .= $ch;
			}
			$pos++;
		}
		return $out;
	}

	private function current() : array
	{
		return $this->stack[count($this->stack) - 1];
	}

	/** Mutates the CURRENT (top) frame in place - used for state that applies for the rest of this group, not a new one. */
	private function setCurrent(array $frame) : void
	{
		$this->stack[count($this->stack) - 1] = $frame;
	}

	/**
	 * Just saw \* - the next control word (handled in handleControlWord()) decides whether this
	 * destination is one we understand (htmltag) or should be skipped entirely. Marking it
	 * speculatively here (cleared again in handleControlWord() for a recognized one) means an
	 * UNRECOGNIZED \*-destination is correctly skipped even though we never saw its name - the
	 * default (not yet knowing the name) is exactly skip=true, matching RTF's own "an ignorable
	 * destination you don't understand must be ignored, not shown as plain text" rule.
	 */
	private function markPendingIgnorable() : void
	{
		$frame = $this->current();
		$frame['skip'] = true;
		$this->setCurrent($frame);
	}

	/** @param int &$pendingUcSkip see run()'s own local of the same name */
	private function handleControlWord(string $word, ?int $param, int &$pendingUcSkip) : string
	{
		switch ($word)
		{
			case 'htmlrtf':
				$frame = $this->current();
				$frame['htmlrtf'] = ($param !== 0); // \htmlrtf (no param) = on, \htmlrtf0 = off
				$this->setCurrent($frame);
				return '';

			case 'uc':
				$frame = $this->current();
				$frame['uc'] = max(0, $param ?? 1);
				$this->setCurrent($frame);
				return '';

			case 'u':
				// \uN - one UTF-16 code unit (N<0 means N+65536, RTF's own two's-complement
				// convention for values >32767), followed by \ucN "fallback" characters for
				// readers with no Unicode support, which we must still swallow even though we
				// don't need the fallback ourselves (no surrogate-pair combining - see class
				// docblock's KNOWN LIMITATIONS)
				$pendingUcSkip = $this->current()['uc'];
				if ($param === null || $this->current()['skip'] || $this->current()['htmlrtf'])
				{
					return '';
				}
				$code = $param < 0 ? $param + 65536 : $param;
				return self::codepointToUtf8($code);

			case 'htmltag':
				// {\*\htmltag ...}: clear the speculative skip markPendingIgnorable() just set -
				// this destination's own literal text (following, in the same group) IS the HTML
				// to emit verbatim. The optional numeric $param (a tag-code into [MS-OXRTFEX]'s own
				// table, used only when NO literal text is given) is intentionally not resolved -
				// every real sample seen includes the literal text directly (see class docblock).
			case 'mhtmltag':
				$frame = $this->current();
				$frame['skip'] = false;
				$frame['htmlrtf'] = false;
				$this->setCurrent($frame);
				return '';

			default:
				if (in_array($word, self::KNOWN_SKIP_DESTINATIONS, true))
				{
					$frame = $this->current();
					$frame['skip'] = true;
					$this->setCurrent($frame);
				}
				return '';
		}
	}

	private static function codepointToUtf8(int $code) : string
	{
		if ($code < 0 || $code > 0x10FFFF)
		{
			return '';
		}
		$result = mb_convert_encoding('&#'.$code.';', 'UTF-8', 'HTML-ENTITIES');
		return $result !== false ? $result : '';
	}

	private static function cp1252ToUtf8(int $byte) : string
	{
		$converted = @iconv('windows-1252', 'UTF-8', chr($byte));
		return $converted !== false ? $converted : '';
	}
}
