<?php
/**
 * EGroupware Mail: message-display ajax/menuaction handlers for Ui
 *
 * @link https://www.egroupware.org
 * @package mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

namespace EGroupware\Mail\Ui;

use EGroupware\Api;
use EGroupware\Api\Egw;
use EGroupware\Api\Framework;
use EGroupware\Api\Mail;
use EGroupware\Api\Mail\BodyDecoding;
use EGroupware\Api\Vfs;
use EGroupware\Api\Mail\Jmap\Imap as JmapImap;
use InvalidArgumentException;
use addressbook_vcal;
use calendar_ical;
use EGroupware\Mail\Ui;

/**
 * Last (and largest) batch of the classic-fallback half of "Attachment/body-fetch ajax handlers"
 * (see doc/ai/projects/mail-bo-decoupling.md) - image/attachment/zip download plus the message-body
 * render pipeline, including the JMAP-native S/MIME/TNEF fast path and its classic IMAP fallback.
 * Constructor-injected with the owning `Ui`, same shape as ImportHandler/MessageActionHandler/
 * AttachmentHandler.
 *
 * `Ui` keeps thin wrappers for `displayImage()`, `getAttachment()`, `download_zip()` and
 * `loadEmailBody()` - all four are menuaction-dispatched by that exact name (`$public_functions`).
 * `get_load_email_data()` and `tryJmapNativeSpecialCase()` have no such requirement (no menuaction
 * entry, not in `$public_functions`) but `get_load_email_data()` does have one real in-repo caller
 * outside `Ui` itself - `mail/profile.php` (a standalone profiling script) calls it directly on
 * a `Ui` instance - so that call site was repointed to construct this class directly rather
 * than keeping a wrapper "just in case" (per this doc's extraction discipline: in-repo call sites
 * get updated, not wrapped). The other internal `Ui` call site (inside what's now
 * `ajax_spamAction()`'s per-item loop) was repointed to `$this->messageDisplayHandler()->
 * get_load_email_data(...)`.
 *
 * `get_email_header()`/`showBody()` moved here too - grepping the whole repo found no callers left
 * outside this group once it's extracted, so keeping them on `Ui` would just be dead weight.
 *
 * `getdisplayableBody()`'s `$this->mailbox`/`$this->uid`/`$this->partID` reads (now
 * `AttachmentHandler`, called here as `$this->ui->attachmentHandler()->getdisplayableBody(...)`)
 * are populated right here in `get_load_email_data()` before that call - `attachmentHandler()` was
 * widened from `private` to package-default on `Ui` for this cross-class call, same reasoning
 * as `get_actions()` earlier. See `AttachmentHandler`'s docblock for the correction to an earlier,
 * incorrect "these are always null" claim made before this method had been read.
 */
class MessageDisplayHandler
{
	private Ui $ui;

	public function __construct(Ui $ui)
	{
		$this->ui = $ui;
	}

	/**
	 * display image
	 *
	 * all params are passed as GET Parameters
	 *
	 * "profileID" is optional, for backwards compatibility with existing (server-rendered body)
	 * callers that rely on it defaulting to whatever profile this session's mail_bo already has
	 * active - but is required for correctness when called from the client-side JMAP body-fetch
	 * path (mail/js/jmap.ts's MailJmap.fetchBody()), which has no such session-affinity guarantee
	 * (same pattern as ProfileHandler::enablePush(), which takes an explicit icServerID for the
	 * same reason).
	 */
	public function displayImage() : void
	{
		$uid	= base64_decode($_GET['uid']);
		$cid	= base64_decode($_GET['cid']);
		$partID = urldecode($_GET['partID']);
		if (!empty($_GET['mailbox'])) $mailbox  = base64_decode($_GET['mailbox']);
		if (!empty($_GET['profileID']) && $_GET['profileID'] != $this->ui->mail_bo->profileID)
		{
			$this->ui->changeProfile($_GET['profileID']);
		}

		$this->ui->mail_bo->reopen($mailbox);

		try
		{
			$attachment = $this->ui->mail_bo->getAttachmentByCID($uid, $cid, $partID, true);	// true get contents as stream
		}
		catch (\Throwable $e)
		{
			// a numeric (pre-JMAP-migration) $uid baked into some already-stored HTML (eg. an old
			// mail_integration-imported Tracker/InfoLog entry) can never resolve against a
			// real-JMAP/Stalwart account - jmapGetAttachmentByCID() correctly bails for it (it isn't
			// a JMAP-native id), but the classic fallback then tries a REAL raw IMAP socket connect,
			// which a JMAP-only account has no port for at all (Mail\Imap\Jmap::_connect()'s own
			// last-resort net throws Horde_Imap_Client_Exception rather than silently returning
			// nothing) - found live 2026-11-25, Nordenham, recurring every time the stale reference
			// was displayed. Degrade to the same "image not found" response as a genuine miss below,
			// instead of surfacing this as an uncaught, user-facing error.
			_egw_log_exception($e);
			$attachment = false;
		}

		$this->ui->mail_bo->closeConnection();

		$GLOBALS['egw']->session->commit_session();

		// this endpoint only ever serves embedded images - enforce that here too, as a second
		// line of defense, whatever the attachment's own declared type is
		if ($attachment && stripos($attachment->getType(), 'image/') === 0)
		{
			// an image/* subtype ending in "+xml" (eg. svg+xml) can itself carry a <script> and is
			// just as able to run as active content when opened directly - sandbox it, the same as
			// any other XML family type (see Api\Header\Content::safe())
			if (str_ends_with(strtolower($attachment->getType()), '+xml'))
			{
				Api\Header\ContentSecurityPolicy::header("sandbox; default-src 'none'; style-src 'unsafe-inline'");
			}
			header("Content-Type: ". $attachment->getType());
			header('X-Content-Type-Options: nosniff');
			header('Content-Disposition: inline; filename="'. $attachment->getDispositionParameter('filename') .'"');
			Api\Session::cache_control(true);
			echo $attachment->getContents();
		}
		else
		{
			// send a 404 Not found
			header("HTTP/1.1 404 Not found");
		}
		exit();
	}

	public function getAttachment() : void
	{
		if(!empty($_GET['id']))
		{
			// do NOT read $hA['msgUID']/$hA['folder'] here - for a Stalwart opaque-id row that
			// triggers RowIdParts' lazy resolver, ie. a real raw IMAP EMAILID search
			// (Imap\Jmap::emailId2uid()) - found live 2026-11-20 (tickets #127731/#128281, Dovecot
			// to Stalwart migration): opening a PDF attachment took ~20s, entirely BEFORE this
			// method's own blobId fast path (resolveAttachmentBytes()) even started, because these
			// two unconditional reads resolved $uid/$mailbox up front even though the fast path
			// never ends up using them at all. Leave $hA's lazy keys untouched here and let
			// resolveAttachmentBytes() resolve them itself, only if/when it actually falls through
			// to the classic fetch - same class of bug already fixed for
			// MessageActionHandler::flagMessages()/mail_integration::get_integrate_data() (ticket
			// #127361/#127441), just not yet applied to this call site.
			$hA = Mail::splitRowID($_GET['id']);
			$icServerID = $hA['profileID'] ?? null;
		}
		else
		{
			$hA = null;
			$icServerID = null;
		}
		$rememberServerID = $this->ui->mail_bo->profileID;
		if ($icServerID && $icServerID != $this->ui->mail_bo->profileID)
		{
			$this->ui->changeProfile($icServerID);
		}
		$part		= $_GET['part'] ?? null;
		$is_winmail = $_GET['is_winmail'] ?? 0;

		// a media player seeking in a video or audio attachment only needs the part it asks for:
		// fetch just that from the mail server, instead of the whole attachment for every seek
		// (measured with a 42 MB video: 4.5s per seek)
		$range = null;
		if (!empty($_SERVER['HTTP_RANGE']) && $icServerID && !empty($_GET['blobId']) && !$is_winmail &&
			($_GET['mode'] ?? null) !== 'save' && preg_match('#^(video|audio)/#i', $_GET['type'] ?? ''))
		{
			$range = AttachmentJmap::fetchBlobRange((string)$icServerID, $_GET['blobId'], $_SERVER['HTTP_RANGE'],
				$_GET['name'] ?? 'attachment', $_GET['type']);
		}
		if (!$range)
		{
			$attachment = $this->resolveAttachmentBytes($icServerID, null, null, $part, $is_winmail,
				$_GET['blobId'] ?? null, $_GET['name'] ?? null, $_GET['type'] ?? null, $hA);
		}
		$this->ui->mail_bo->closeConnection();
		if ($rememberServerID != $this->ui->mail_bo->profileID)
		{
			$this->ui->changeProfile($rememberServerID);
		}

		$GLOBALS['egw']->session->commit_session();
		if ($range)
		{
			$filename = ($_GET['name'] ?? null) ?: 'attachment';
			$type = $_GET['type'];
			$length = strlen($range['bytes']);
			Api\Header\Content::safe($range['bytes'], $filename, $type, $length, true, false);
			http_response_code(206);
			header('Accept-Ranges: bytes');
			header('Content-Range: bytes '.$range['start'].'-'.$range['end'].'/'.$range['size']);
			header('Content-Length: '.strlen($range['bytes']));
			echo $range['bytes'];
			exit();
		}
		if ($_GET['mode'] != "save")
		{
			if (strtoupper($attachment['type']) == 'TEXT/DIRECTORY' || empty($attachment['type']))
			{
				$sfxMimeType = $attachment['type'];
				$buff = explode('.',$attachment['filename']);
				$suffix = '';
				if (is_array($buff)) $suffix = array_pop($buff); // take the last extension to check with ext2mime
				if (!empty($suffix)) $sfxMimeType = Api\MimeMagic::ext2mime($suffix);
				$attachment['type'] = $sfxMimeType;
				if (strtoupper($sfxMimeType) == 'TEXT/VCARD' || strtoupper($sfxMimeType) == 'TEXT/X-VCARD') $attachment['type'] = strtoupper($sfxMimeType);
			}
			if (strtoupper($attachment['type']) == 'TEXT/CALENDAR' || strtoupper($attachment['type']) == 'TEXT/X-VCALENDAR')
			{
				$calendar_ical = new calendar_ical();
				$event = $calendar_ical->importVCal($attachment['attachment'],-1,null,true,0,'',null,$attachment['charset']);
				if ((int)$event > 0)
				{
					$vars = array(
						'menuaction'      => 'calendar.calendar_uiforms.edit',
						'cal_id'      => $event,
					);
					Egw::redirect_link('../index.php',$vars);
				}
				//Import failed, download content anyway
			}
			if (strtoupper($attachment['type']) == 'TEXT/X-VCARD' || strtoupper($attachment['type']) == 'TEXT/VCARD')
			{
				$addressbook_vcal = new addressbook_vcal();
				// double \r\r\n seems to end a vcard prematurely, so we set them to \r\n
				$attachment['attachment'] = str_replace("\r\r\n", "\r\n", $attachment['attachment']);
				$vcard = $addressbook_vcal->vcardtoegw($attachment['attachment'], $attachment['charset']);
				if ($vcard['uid'])
				{
					$vcard['uid'] = trim($vcard['uid']);
					$contact = $addressbook_vcal->find_contact($vcard,false);
				}
				if (!$contact) $contact = null;
				// if there are not enough fields in the vcard (or the parser was unable to correctly parse the vcard (as of VERSION:3.0 created by MSO))
				if ($contact || count($vcard)>2)
				{
					$contact = $addressbook_vcal->addVCard($attachment['attachment'],(is_array($contact)?array_shift($contact):$contact),true,$attachment['charset']);
				}
				if ((int)$contact > 0)
				{
					$vars = array(
						'menuaction'	=> 'addressbook.addressbook_ui.edit',
						'contact_id'	=> $contact,
					);
					Egw::redirect_link('../index.php',$vars);
				}
				//Import failed, download content anyway
			}
		}
		$filename = ($attachment['name']?$attachment['name']:($attachment['filename']?$attachment['filename']:$mailbox.'_uid'.$uid.'_part'.$part));
		// a real Content-Length is required for inline playback/preview (eg. an <audio> element
		// needs it to report duration) - without it the response falls back to chunked transfer
		// encoding, which browsers' native media players often can't determine duration from
		// (ticket #124711: WAV voicemail attachments showing "0 seconds" and refusing to play,
		// while downloading and playing locally worked fine since the full file was on disk either way)
		$size = strlen($attachment['attachment']);
		Api\Header\Content::safe($attachment['attachment'], $filename, $attachment['type'], $size, True, $_GET['mode'] == "save");
		// byte-range support: Chrome can only seek in a <video>/<audio>
		// if the server answers its Range requests with a 206 partial response -
		// without it the media reports nothing as seekable
		// and every click on the timeline is ignored (Firefox seeks within what it already buffered)
		$size = strlen($attachment['attachment']);
		header('Accept-Ranges: bytes');
		$range = self::resolveRange($_SERVER['HTTP_RANGE'] ?? null, $size);
		if ($range === false)
		{
			http_response_code(416);
			header('Content-Range: bytes */'.$size);
			header('Content-Length: 0');
			exit();
		}
		if ($range)
		{
			[$start, $end] = $range;
			http_response_code(206);
			header('Content-Range: bytes '.$start.'-'.$end.'/'.$size);
			header('Content-Length: '.($end - $start + 1));
			echo substr($attachment['attachment'], $start, $end - $start + 1);
			exit();
		}
		echo $attachment['attachment'];

		exit();
	}

	/**
	 * Resolve a single-range HTTP Range header (RFC 9110 §14.1.2) against a known content size
	 *
	 * Multiple ranges are deliberately not supported: no browser media player requests them,
	 * and ignoring the header (full 200 response) is the standard-conforming answer for them.
	 *
	 * @param ?string $header value of the Range request header, eg. "bytes=0-", "bytes=100-199" or "bytes=-500"
	 * @param int $size full content size in bytes
	 * @return int[]|false|null [first byte, last byte] (both inclusive) to answer with 206,
	 *  false for an unsatisfiable range (416), null to ignore the header and send everything
	 */
	public static function resolveRange(?string $header, int $size)
	{
		if (!$header || !preg_match('/^bytes=(\d*)-(\d*)$/', trim($header), $matches) ||
			$matches[1] === '' && $matches[2] === '')
		{
			return null;
		}
		if ($matches[1] === '')	// suffix range: the last N bytes
		{
			if (!(int)$matches[2] || !$size) return false;
			return [max(0, $size - (int)$matches[2]), $size - 1];
		}
		$start = (int)$matches[1];
		if ($start >= $size) return false;
		$end = $matches[2] === '' ? $size - 1 : min((int)$matches[2], $size - 1);
		// last byte before first byte is an invalid range, which has to be ignored
		return $end < $start ? null : [$start, $end];
	}

	/**
	 * Resolve one attachment's raw bytes/metadata for download - JMAP-native fast path via
	 * $blobId when available (same shape MailCompose.uploadAttachmentsViaJmap()'s own
	 * downloadOneAsFile fast path in mail/js/app.ts already uses, set by
	 * AttachmentJmap::createAttachmentBlock() into the popup/download URL), classic $uid/$part
	 * IMAP fetch otherwise. Extracted out of getAttachment() so this decision is directly
	 * testable - that method's own echo+exit() side effects make it untestable as a whole.
	 *
	 * Found live 2026-09-15 (tracker #124541, "Anhänge herunterladen aus der Ansicht übernimmt
	 * nicht den korrekten Namen"): the classic $uid/$mailbox fetch assumes a real IMAP UID/mailbox
	 * pair, which a JMAP row's opaque emailID/folderID never resolve to correctly - a real
	 * Stalwart account's "open this attachment" link (this exact endpoint, unlike the
	 * already-JMAP-aware direct-download action) fataled outright
	 * (Mail::jmapResolveUid(): Argument #2 ($_folder) must be of type string, null given),
	 * surfacing to some accounts/setups as a cryptic mailbox_uidX_partY fallback filename instead,
	 * to others as a hard 500.
	 *
	 * Falls through to the classic fetch, unchanged, when there's no $blobId or the blob itself
	 * is gone (best-effort, same as every other fetchBlobBytes() consumer).
	 *
	 * @param ?string $icServerID acc_id, for AttachmentJmap::fetchBlobBytes()'s own per-account blob resolution
	 * @param ?string $uid classic IMAP uid - only used by the fallback path
	 * @param ?string $mailbox classic IMAP folder - only used by the fallback path
	 * @param ?string $part classic IMAP part id - only used by the fallback path
	 * @param mixed $is_winmail
	 * @param ?string $blobId JMAP blobId, when known (AttachmentJmap::createAttachmentBlock() sets it)
	 * @param ?string $name real attachment filename, when known
	 * @param ?string $type real attachment mime type, when known
	 * @param ?Mail\RowIdParts $hA lazy source for $uid/$mailbox when the caller left them null (see
	 *  getAttachment()) - only read if/when actually falling through to the classic fetch below, so
	 *  a Stalwart row's blobId fast path never pays for its real-IMAP-EMAILID-search lazy resolver
	 * @return array {attachment, name, filename, type, charset} shape Api\Mail::getAttachment() already returns
	 */
	protected function resolveAttachmentBytes(?string $icServerID, ?string $uid, ?string $mailbox, ?string $part,
		$is_winmail, ?string $blobId, ?string $name, ?string $type, ?Mail\RowIdParts $hA = null) : array
	{
		if (!empty($blobId))
		{
			$bytes = AttachmentJmap::fetchBlobBytes((string)$icServerID, $blobId,
				$name ?? 'attachment', $type ?? 'application/octet-stream');
			if ($bytes !== null)
			{
				return [
					'attachment' => $bytes,
					'name'       => $name,
					'filename'   => $name,
					'type'       => $type ?? 'application/octet-stream',
					'charset'    => 'utf-8',
				];
			}
		}
		// an unpacked TNEF sub-file, found live 2026-12-03 (ralf, nordenham.de): a top-level/nested
		// message's own winmail.dat-unpacked image/PDF/etc. has no $blobId of its own (above), only
		// AttachmentJmap::createAttachmentBlock()'s own "blob:<winmail's blobId>@<mimeId>" $is_winmail
		// fingerprint (JmapImap::tnefAttachments()'s own docblock) - this is the SEPARATE Ui.getAttachment
		// URL an image/PDF/etc.'s direct mime_url/linkView navigates to (not createAttachmentBlock()'s
		// own mime_data, fixed earlier the same way), which otherwise fell straight through to the
		// classic $uid/$part IMAP fetch below - timing out the exact same way for a real-JMAP row.
		if (($tnefFingerprint = AttachmentJmap::parseTnefBlobFingerprint($is_winmail)) !== null)
		{
			$bytes = AttachmentJmap::fetchTnefSubfileBytes((string)$icServerID, $tnefFingerprint['blobId'], $tnefFingerprint['mimeId']);
			if ($bytes !== null)
			{
				return [
					'attachment' => $bytes,
					'name'       => $name,
					'filename'   => $name,
					'type'       => $type ?? 'application/octet-stream',
					'charset'    => 'utf-8',
				];
			}
		}
		if ($hA !== null)
		{
			$uid ??= $hA['msgUID'] ?? null;
			$mailbox ??= $hA['folder'] ?? null;
		}
		return $this->classicAttachmentFetch($uid, $mailbox, $part, $is_winmail);
	}

	/**
	 * The pre-existing classic $uid/$part IMAP fetch resolveAttachmentBytes() falls back to -
	 * kept as its own method (rather than inlined) purely so a test double can stub it out,
	 * isolating resolveAttachmentBytes()'s own blobId-vs-classic DECISION from this method's own
	 * real IMAP dependency.
	 */
	protected function classicAttachmentFetch(?string $uid, ?string $mailbox, ?string $part, $is_winmail) : array
	{
		if (!($this->ui->mail_bo->icServer instanceof Mail\Imap\Jmap))
		{
			$this->ui->mail_bo->reopen($mailbox);
		}
		return $this->ui->mail_bo->getAttachment($uid,$part,$is_winmail,false);
	}

	/**
	 * Zip all attachments and send to user
	 * @param string $message_id = null
	 */
	public function download_zip($message_id=null)
	{
		// First, get all attachment IDs
		if(isset($_GET['id'])) $message_id	= $_GET['id'];
		$rememberServerID = $this->ui->mail_bo->profileID;
		$emailID = $folderID = null;
		if(!is_numeric($message_id))
		{
			$hA = Mail::splitRowID($message_id);
			$emailID = $hA['emailID'] ?? null;
			$folderID = $hA['folderID'] ?? null;
			// a JMAP row is fetched by its JMAP Email id: reading 'msgUID' would search IMAP for the
			// real UID, which on a JMAP-only account first waits out the IMAP timeout on the JMAP port
			$message_id = $hA['is_jmap'] ? $hA['emailID'] : $hA['msgUID'];
			$mailbox = $hA['folder'];
			$icServerID = $hA['profileID'];
			if ($icServerID && $icServerID != $this->ui->mail_bo->profileID)
			{
				$this->ui->changeProfile($icServerID);
			}
		}
		else
		{
			$mailbox = $this->ui->mail_bo->sessionData['mailbox'];
		}
		$icServerID = $icServerID ?? $this->ui->mail_bo->profileID;
		// generateRowID() always produces a classic-shaped (base64-folder/numeric-uid) row-id,
		// which would make resolveAttachmentsJmap() below always take its non-Stalwart branch
		// (Mail::splitRowID() can't tell it apart from a real classic row) - reconstruct the
		// original opaque-emailID shape instead when we have one, so the JMAP-native listing
		// (and thus the per-file blobId fetch further down) actually gets used for Stalwart rows
		$rowID = $emailID ? Ui::generateJmapRowID($icServerID, $folderID, $emailID) :
			Ui::generateRowID($icServerID, $mailbox, $message_id);
		// always fetch all, even inline (images)
		$fetchEmbeddedImages = true;
		$jmapAttachments = AttachmentJmap::resolveAttachmentsJmap($rowID, null, $fetchEmbeddedImages);
		// TNEF/winmail messages need the classic per-file unpacking below - resolveAttachmentsJmap()
		// only lists the opaque winmail.dat blob itself (matching resolveWinmailJmap()'s own
		// per-file-content gap, see Tier 1 notes), not its unpacked internal attachments, so discard
		// and fall back to the classic listing (which does unpack) for those
		if ($jmapAttachments && strtoupper($jmapAttachments[0]['type'] ?? '') === 'APPLICATION/MS-TNEF')
		{
			$jmapAttachments = null;
		}
		// note: JMAP-resolved entries (already shaped by createAttachmentBlock()) don't carry a
		// per-attachment 'charset' - the filename-transliteration below falls back to the system
		// charset for those, a minor accepted degradation (no functional loss, just a fallback)
		$attachments = $jmapAttachments ??
			$this->ui->mail_bo->getMessageAttachments($message_id,null, null, $fetchEmbeddedImages, true,true,$mailbox);
		// put them in VFS so they can be zipped
		$subject = AttachmentJmap::resolveSubjectJmap($icServerID, $emailID) ??
			($this->ui->mail_bo->getMessageHeader($message_id,'',true,false,$mailbox)['SUBJECT'] ?? null);
		//get_home_dir may fetch the users startfolder if set; if not writeable, action will fail. TODO: use temp_dir
		$homedir = '/home/'.$GLOBALS['egw_info']['user']['account_lid'];
		$temp_path = $homedir/*Vfs::get_home_dir()*/ . "/.mail_$message_id";
		if(Vfs::is_dir($temp_path)) Vfs::remove ($temp_path);

		// Add subject to path, so it gets used as the file name, replacing ':'
		// as it seems to cause an error
		$path = $temp_path . '/' . ($subject ? Vfs::encodePathComponent(Mail::clean_subject_for_filename(str_replace(':','-', $subject))) : lang('mail')) .'/';
		if(!Vfs::mkdir($path, 0700, true))
		{
			echo "Unable to open temp directory $path";
			return;
		}

		$file_list = array();
		$dupe_count = array();
		$this->ui->mail_bo->reopen($mailbox);
		if ($attachments[0]['is_winmail'] && $attachments[0]['is_winmail']!='null')
		{
			$tnefAttachments = $this->ui->mail_bo->getTnefAttachments($message_id, $attachments[0]['partID'],true, $mailbox);
		}
		foreach($attachments as $file)
		{
			// JMAP-native byte fetch when this part carries a blobId (Tier 1/2 listing) - avoids
			// the classic Api\Mail::getAttachment() real-IMAP FETCH, see fetchBlobBytes()
			$jmapBytes = $file['is_winmail'] || empty($file['blobId']) ? null :
				AttachmentJmap::fetchBlobBytes($icServerID, $file['blobId']);
			if ($jmapBytes !== null)
			{
				$attachment = ['attachment' => $jmapBytes];
			}
			elseif ($file['is_winmail'])
			{
				// Try to find the right content for file id
				foreach ($tnefAttachments as $key => $val)
				{
					error_log(__METHOD__.' winmail = '.$key);
					if ($key == $file['is_winmail']) $attachment = $val;
				}
			}
			else
			{
				$attachment = $this->ui->mail_bo->getAttachment($message_id,$file['partID'],$file['is_winmail'],false,true);
			}
			$success=true;
			if (empty($file['filename'])) $file['filename'] = $file['name'];
			if(in_array($path.$file['filename'], $file_list))
			{
				$dupe_count[$path.$file['filename']]++;
				$file['filename'] = pathinfo($file['filename'], PATHINFO_FILENAME) .
					' ('.($dupe_count[$path.$file['filename']] + 1).')' . '.' .
					pathinfo($file['filename'], PATHINFO_EXTENSION);
			}
			// Strip special characters to make sure the files are visible for all OS (windows has issues)
			$target_name = Mail::clean_subject_for_filename(iconv($file['charset'] ? $file['charset'] : $GLOBALS['egw_info']['server']['system_charset'], 'ASCII//IGNORE', $file['filename']));

			$fp = Vfs::fopen($path.$target_name,'wb');
			if (!$fp || (is_string($attachment['attachment']) ?
				!fwrite($fp,$attachment['attachment']) :
				!(!fseek($attachment['attachment'], 0, SEEK_SET) && stream_copy_to_stream($attachment['attachment'], $fp))))
			{
				$success=false;
				Framework::message("Unable to zip {$target_name}",'error');
			}
			if ($success) $file_list[] = $path.$target_name;
			if ($fp) fclose($fp);
		}
		$this->ui->mail_bo->closeConnection();
		if ($rememberServerID != $this->ui->mail_bo->profileID)
		{
			$this->ui->changeProfile($rememberServerID);
		}

		// Zip it up
		Vfs::download_zip($file_list);

		// Clean up
		Vfs::remove($temp_path);

		exit();
	}

	/**
	 * S/MIME passphrase-missing fallback, shown by get_load_email_data() (both the classic and the
	 * JMAP-native path, see tryJmapNativeSpecialCase()) when Mail\Smime\PassphraseMissing is thrown -
	 * only reached as a fallback (the JMAP-native fetchBody() fast path throws
	 * JmapSmimePassphraseError distinctly, see resolveSpecialCaseBody(), so its own
	 * MailApp.loadMessageBody() already shows the dialog directly in the normal case and never even
	 * reaches this classic iframe navigation at all).
	 *
	 * Used to render its own separate raw <form>, a second, differently-styled passphrase UI that
	 * showed up AT THE SAME TIME as that dialog (found live 2026-09-02, ralf: "the display popup
	 * show's it's own template in the body/iframe... PLUS the passphrase dialog also shown by the
	 * preview", "display already showed the 'unified' passphrase dialog, we can simply remove the
	 * old one") - MailApp.loadMessageBody()'s own JMAP-fast-path attempt already runs independently
	 * of this classic iframe navigation and already shows the (only) dialog either way, and its
	 * retry goes through that same fast path directly (resolveSpecialCaseBody()) rather than back
	 * through here, so there is nothing left for this classic fallback to render.
	 *
	 * @param Mail\Smime\PassphraseMissing $e
	 * @return string
	 */
	private function smimePassphraseFormHtml(Mail\Smime\PassphraseMissing $e) : string
	{
		$acc_smime = Mail\Smime::get_acc_smime($this->ui->mail_bo->profileID);
		if (empty($acc_smime))
		{
			Ui::callWizard($e->getMessage().' '.lang('Please configure your S/MIME certificate in Encryption tab located at Edit Account dialog.'), true, 'error');
		}
		Framework::message($e->getMessage());
		return $this->get_email_header();
	}

	/**
	 * Try the new JMAP-native S/MIME/TNEF resolvers (see plan: "Mail: move PGP client-side, make
	 * S/MIME + TNEF server-side handling JMAP-native") for get_load_email_data()'s fallback
	 * body-render path, fetching bodyStructure/raw bytes via JMAP (Stalwart: Imap\Jmap's
	 * jmapClient(); local IMAP: JmapShim) instead of Mail::getStructure()/getMessageRawBody()'s
	 * IMAP FETCH chain. This is the primary path for both - the classic Mail::getStructure()
	 * fallback below only runs if this returns null (JMAP unreachable, or a case it doesn't cover).
	 *
	 * For S/MIME, the decrypt/verify itself is 100% server-side and never leaves the server -
	 * JmapImap::resolveSmime()/Imap\Jmap::resolveSmimeJmap() return the rendered body plus the
	 * decrypt/verify metadata (Api\Mail\Smime::resolveMessage()'s 'X-EGroupware-Smime' convention),
	 * and this method pushes just the display flags (verified/not-verified/unknown-signer - same
	 * shape the classic path pushes) to the client via Api\Json\Push, same as
	 * get_load_email_data()'s classic branch below does for its own (unrelated, only-reached-on-
	 * fallback) S/MIME handling.
	 *
	 * @param string $uid real IMAP UID (already resolved, see Api\Mail::splitRowID())
	 * @param string|null $partID
	 * @param string $mailbox
	 * @param string $htmlOptions
	 * @param string|null $smimePassphrase
	 * @param string|null $emailID JMAP opaque Email id - only available/meaningful for
	 *  Stalwart-backed rows (Api\Mail::splitRowID()'s 'emailID', see loadEmailBody())
	 * @param string|null $accountId real owning JMAP accountId, when this row came from a
	 *  mail:share-shared mailbox (Api\Mail::splitRowID()'s 'accountId' - ticket #129111, case 1,
	 *  see Imap\Jmap::splitRowID()'s own docblock) - null for every other, non-shared row
	 * @return string|null final page HTML, or null to fall through to the classic path
	 */
	private function tryJmapNativeSpecialCase($uid, $partID, $mailbox, $htmlOptions, $smimePassphrase, $emailID, $accountId=null)
	{
		unset($partID);	// not used by the S/MIME/TNEF resolvers (they always resolve the whole message)
		$icServer = $this->ui->mail_bo->icServer;
		$isStalwart = $icServer instanceof Mail\Imap\Jmap;

		try
		{
			if ($isStalwart)
			{
				if (!$emailID)
				{
					return null;
				}
				$email = $icServer->jmapClient()->emailGet($emailID, ['bodyStructure', 'from'], true, $accountId);
				$bodyStructure = $email['bodyStructure'] ?? null;
				$from = $email['from'][0]['email'] ?? null;
			}
			else
			{
				// only resolved here (never for the Stalwart branch above) - see get_load_email_data()'s
				// own docblock for why $uid/$mailbox may arrive as closures
				$uid = $uid instanceof \Closure ? $uid() : $uid;
				$mailbox = $mailbox instanceof \Closure ? $mailbox() : $mailbox;
				$structure = JmapImap::structureGet($icServer, $mailbox, $uid);
				if (!$structure)
				{
					return null;
				}
				$bodyStructure = JmapImap::bodyPartToJmap($structure, $mailbox, $uid);
				$from = null;	// not needed: JmapImap::resolveSmime() only uses it for the
								// signer/sender cross-check, a nice-to-have, not a hard requirement
			}
			if (!$bodyStructure || !($type = JmapImap::specialCaseType($bodyStructure)))
			{
				return null;
			}

			if ($type === 'calendar')
			{
				// classic IMAP already handles meeting invites correctly via get_load_email_data()'s
				// own $calendar_part path below - nothing to gain by special-casing it here too, only
				// a genuine JMAP-only/Stalwart account needs the dedicated resolver (ticket #127361)
				if (!$isStalwart || !isset($GLOBALS['egw_info']['user']['apps']['calendar']) ||
					!($calendarPart = JmapImap::findInlineCalendarPart($bodyStructure)))
				{
					return null;
				}
				$ical = $icServer->resolveCalendarJmap($emailID, $calendarPart['partId'], $accountId);
				Api\Cache::setSession('calendar', 'ical', [
					'charset' => $ical['charset'],
					'attachment' => $ical['attachment'],
					'method' => $ical['method'],
					'sender' => $from ? strtolower($from) : null,
				]);
				Api\Translation::add_app('calendar');
				return ExecMethod('calendar.calendar_uiforms.meeting', ['event'=>null,'msg'=>'','useSession'=>true]);
			}

			if ($type === 'smime')
			{
				$result = $isStalwart ?
					$icServer->resolveSmimeJmap($emailID, $bodyStructure['type'], (string)$from, $htmlOptions, (string)$smimePassphrase, '', $accountId) :
					JmapImap::resolveSmime((string)$this->ui->mail_bo->profileID, base64_encode($mailbox), $uid,
						$bodyStructure['type'], (string)$from, $htmlOptions, (string)$smimePassphrase);
				// only cache on CONFIRMED success (resolveSmime()/resolveSmimeJmap() would have
				// thrown PassphraseMissing above otherwise) - same "never cache before it's proved
				// ok" principle as resolveSpecialCaseBody()/smimeEncryptEmailProperties(). The
				// 'smime_pass_exp' preference itself is persisted client-side only
				// (smimeViewPassDialog()'s own egw.set_preference() call) - no server-side duplicate
				// here, see resolveSpecialCaseBody()'s docblock for why.
				if ($smimePassphrase !== '')
				{
					Api\Cache::setSession('mail', 'smime_passphrase', $smimePassphrase, (int)($_POST['smime_pass_exp']?:10) * 60);
					Mail\Smime::resyncAddressbookCert((int)$this->ui->mail_bo->profileID, (string)$smimePassphrase);
				}
				$body = $result['body'];
				if (($smime = $result['smime']))
				{
					$smime['msg'] = lang($smime['msg']);
					$push = new Api\Json\Push($GLOBALS['egw_info']['user']['account_id']);
					if (!empty($smime['addtocontact']) && !empty(Mail\Smime::get_acc_smime($this->ui->mail_bo->profileID)))
					{
						$push->call('app.mail.smimeCertAddToContact', $smime);
					}
					$push->call('app.mail.setSmimeFlags', $smime);
				}
			}
			else if ($type === 'bare')
			{
				$body = $isStalwart ?
					$icServer->resolveBareJmap($emailID, $htmlOptions, $accountId) :
					JmapImap::resolveBare((string)$this->ui->mail_bo->profileID, base64_encode($mailbox), $uid, $htmlOptions);
			}
			else	// 'tnef'
			{
				// the TNEF part is not necessarily the top-level part itself (eg. multipart/mixed
				// with a sibling text/plain fallback, see findTnefPart()'s own docblock) - resolve
				// via ITS OWN partId, never $bodyStructure['partId'] (the surrounding container's,
				// meaningless/wrong for a non-top-level match)
				$tnefPart = JmapImap::findTnefPart($bodyStructure);
				$body = $isStalwart ?
					$icServer->resolveTnefJmap($emailID, $tnefPart['partId'], $htmlOptions, $accountId) :
					JmapImap::resolveTnef((string)$this->ui->mail_bo->profileID, base64_encode($mailbox), $uid, $tnefPart['partId'], $htmlOptions);
			}

			Api\Session::cache_control(true);
			foreach (['frame-src', 'connect-src', 'manifest-src'] as $src)
			{
				Api\Header\ContentSecurityPolicy::add($src, 'none');
			}
			Api\Header\ContentSecurityPolicy::add('script-src', 'self', true);	// true = remove default 'unsafe-eval'
			$this->externalContentCsp();

			return $this->get_email_header().$this->showBody($body, false);
		}
		catch (Mail\Smime\PassphraseMissing $e)
		{
			// whatever passphrase was actually attempted (explicitly given, or the session-cached
			// one Smime::resolveMessage()/get_acc_smime() silently fell back to, see their own
			// docblocks) just failed - a cached value can no longer be assumed good (eg. the key
			// was just changed to no longer need one at all, or need a DIFFERENT one), so it must
			// not keep being retried for the rest of its TTL. Mirrors the send-side
			// smimeEncryptEmailProperties()'s identical self-heal (Jmap\Imap.php, found live
			// 2026-09-01) - never mirrored to this view-side path until now (found live 2026-09-02).
			Api\Cache::unsetSession('mail', 'smime_passphrase');
			return $this->smimePassphraseFormHtml($e);
		}
		catch (\Throwable $e)
		{
			// any other failure (JMAP unreachable, part not found, TNEF decode failure, ...):
			// fall through to the classic IMAP-based path rather than showing an error
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * Lean JSON-shaped counterpart to tryJmapNativeSpecialCase() above, for MailJmap.fetchBody()'s
	 * client-first fast path (Ui::ajax_resolveSpecialCaseBody()) - doc/ai/projects/
	 * mail-compose-jmap-migration.md's "read-side extraction" follow-up (2026-08-31). Same
	 * underlying resolveSmime()/resolveTnef() primitives as tryJmapNativeSpecialCase(), just
	 * self-contained (rowId in, JSON-shaped result out - no reliance on $this->ui->mail_bo already
	 * being switched to the right profile, same reasoning as AttachmentJmap::resolveWinmailJmap())
	 * and with no classic-page HTML wrapping/CSP headers/Push calls. `$passphrase` (2026-09-01
	 * follow-up, ralf: "if the passphrase is missing it should throw and client-side should ask
	 * the passphrase" - the classic path's own passphrase-prompt fallback turned out unusable for
	 * a Stalwart-opaque-id row: MailJmap.fetchBody() falling back to it pays the exact "20s
	 * timeout, empty response" raw-IMAP-EMAILID-search cost this whole JMAP-native path exists to
	 * avoid, since the classic loadEmailBody() entry point resolves folder/msgUID unconditionally
	 * before ever reaching this class at all) falls back to the session-cached one, same as
	 * resolveSmime()/resolveSmimeJmap()'s own default - only meaningful for 'smime' (TNEF has no
	 * passphrase concept). A still-needed passphrase now propagates as a genuine
	 * Mail\Smime\PassphraseMissing throw instead of collapsing to null, so the caller
	 * (Ui::ajax_resolveSpecialCaseBody()) can shape a distinct {needsPassphrase, message}
	 * response - MailJmap.fetchBody()'s own client-side retry loop, mirroring the send-side
	 * JmapSmimePassphraseError flow.
	 *
	 * @param string $rowId
	 * @param string $htmlOptions
	 * @param string $passphrase
	 * @param int $passExpMinutes how long to remember $passphrase for (session-cached, same
	 *  'smime_passphrase' slot Api\Mailer::smimeEncrypt()'s own send-side reads/writes) - only
	 *  meaningful together with a non-empty $passphrase; explicit, not read from the
	 *  'smime_pass_exp' preference (found live 2026-09-01, ralf: never actually reached the
	 *  server in time to matter - egw.set_preference()'s own jsonq() send can still be in flight
	 *  when the very next request already needs the value)
	 * @return ?array {type: 'smime'|'tnef'|'bare', body: string, smime: ?array} or null if not a
	 *  resolvable special case (JMAP unreachable, TNEF decode failed, ...)
	 * @throws Mail\Smime\PassphraseMissing no cached/given passphrase was enough to decrypt
	 */
	public function resolveSpecialCaseBody(string $rowId, string $htmlOptions='', string $passphrase='', int $passExpMinutes=10) : ?array
	{
		$idParts = Mail::splitRowID($rowId);
		$profileID = $idParts['profileID'];
		if (!$profileID)
		{
			return null;
		}
		$accountId = $idParts['accountId'] ?? null;
		try
		{
			$icServer = Mail\Account::read((int)$profileID)->imapServer();
			$isStalwart = $icServer instanceof Mail\Imap\Jmap;

			if ($isStalwart)
			{
				// deliberately never touches $idParts['msgUID']/['folder'] - RowIdParts resolves
				// those lazily via a real IMAP EMAILID search (Imap\Jmap::emailId2uid()), the exact
				// "20s timeout" cost this whole JMAP-native path exists to avoid. Found live
				// 2026-09-01: reading them unconditionally at the top of this method (matching the
				// old plain-array-shaped callers RowIdParts was built to stay compatible with) paid
				// that cost on every single call, Stalwart or not - ralf: S/MIME body "not shown",
				// turned out to be this method itself taking ~20s and returning null every time.
				if (empty($idParts['emailID']))
				{
					return null;
				}
				$email = $icServer->jmapClient()->emailGet($idParts['emailID'], ['bodyStructure', 'from'], true, $accountId);
				$bodyStructure = $email['bodyStructure'] ?? null;
				$from = $email['from'][0]['email'] ?? null;
			}
			else
			{
				$uid = $idParts['msgUID'];
				$mailbox = $idParts['folder'];
				if (!$uid || !$mailbox)
				{
					return null;
				}
				$structure = JmapImap::structureGet($icServer, $mailbox, $uid);
				if (!$structure)
				{
					return null;
				}
				$bodyStructure = JmapImap::bodyPartToJmap($structure, $mailbox, $uid);
				$from = null;	// nice-to-have signer/sender cross-check only, see tryJmapNativeSpecialCase()
			}
			if (!$bodyStructure || !($type = JmapImap::specialCaseType($bodyStructure)))
			{
				return null;
			}

			if ($type === 'calendar')
			{
				// meeting invites get their own full-page UI (calendar_uiforms::meeting(), manual
				// handling only - see tryJmapNativeSpecialCase()), not an inline preview body - same
				// as the classic path's own $calendar_part branch, which never returns body HTML
				// either. Preview rendering itself (not this ajax body-fetch path) already works
				// fine either way - pure client-side JMAP textBody/htmlBody fetch, no IMAP involved.
				return null;
			}

			if ($type === 'smime')
			{
				$result = $isStalwart ?
					$icServer->resolveSmimeJmap($idParts['emailID'], $bodyStructure['type'], (string)$from, $htmlOptions, $passphrase, $rowId, $accountId) :
					JmapImap::resolveSmime((string)$profileID, base64_encode($mailbox), $uid, $bodyStructure['type'], (string)$from, $htmlOptions, $passphrase, $rowId);
				// only cache on CONFIRMED success (resolveSmime()/resolveSmimeJmap() would have
				// thrown PassphraseMissing above otherwise) - same "never cache before it's proved
				// ok" principle as the send-side smimeEncryptEmailProperties(). The 'smime_pass_exp'
				// PREFERENCE (as opposed to this session-cached passphrase) is persisted client-side
				// instead (smimeViewPassDialog()'s own egw.set_preference() call, MailApp/app.ts) -
				// no server-side duplicate here, which would only add an inconsistent second write
				// path gated differently (always-on-submit client-side vs only-on-confirmed-decrypt
				// here).
				if ($passphrase !== '')
				{
					Api\Cache::setSession('mail', 'smime_passphrase', $passphrase, max(1, $passExpMinutes) * 60);
					Mail\Smime::resyncAddressbookCert((int)$profileID, $passphrase);
				}
				// attachments: see JmapImap::smimeAttachments()'s own docblock (ticket #124661,
				// 2026-09-22) - the decrypted structure's real attachments, previously discarded
				// entirely after building just the HTML body.
				return ['type' => 'smime', 'body' => $result['body'], 'smime' => $result['smime'],
					'attachments' => $result['attachments'] ?? []];
			}
			if ($type === 'bare')
			{
				$body = $isStalwart ?
					$icServer->resolveBareJmap($idParts['emailID'], $htmlOptions, $accountId) :
					JmapImap::resolveBare((string)$profileID, base64_encode($mailbox), $uid, $htmlOptions);
				return ['type' => 'bare', 'body' => $body, 'smime' => null];
			}
			// 'tnef'
			$body = $isStalwart ?
				$icServer->resolveTnefJmap($idParts['emailID'], $bodyStructure['partId'], $htmlOptions, $accountId) :
				JmapImap::resolveTnef((string)$profileID, base64_encode($mailbox), $uid, $bodyStructure['partId'], $htmlOptions);
			return ['type' => 'tnef', 'body' => $body, 'smime' => null];
		}
		catch (Mail\Smime\PassphraseMissing $e)
		{
			// a stale/wrong cached passphrase must not keep being silently retried for the rest
			// of its TTL - same self-heal as tryJmapNativeSpecialCase()'s identical catch above
			// and the send-side smimeEncryptEmailProperties() (found live 2026-09-02)
			Api\Cache::unsetSession('mail', 'smime_passphrase');
			// propagate distinctly - Ui::ajax_resolveSpecialCaseBody() shapes this into a
			// {needsPassphrase, message} response for MailJmap.fetchBody()'s own retry loop
			throw $e;
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * Restrict external content of the mail body via CSP, as HtmLawed only blocks `<img src>`,
	 * not eg. a CSS background - mirrors MailJmap.externalContentCsp() of the JMAP-native body.
	 *
	 * Only our own origin, the image proxy and the allowlisted domains are allowed, unless the
	 * allowExternalIMGs preference is "Always" or the user clicked "Show"/"Allow" in the body
	 * (_showExternal=1, see MailApp.resolveExternalImages()). Plain http: is never allowed,
	 * http images are shown through the image proxy.
	 * font-src ('self') and style-src ('self' 'unsafe-inline') already block external content.
	 */
	protected function externalContentCsp()
	{
		$prefs = $GLOBALS['egw_info']['user']['preferences']['mail'] ?? [];
		$sources = ['data:', 'blob:'];
		if (!empty($_GET['_showExternal']) || ($prefs['allowExternalIMGs'] ?? 2) == 1)
		{
			$sources[] = 'https:';
		}
		else
		{
			foreach((array)($prefs['allowExternalDomains'] ?? []) as $domain)
			{
				// only plain hostnames, anything else (eg. a stray url) could widen or break the policy
				if (is_string($domain) && preg_match('/^[a-z0-9.-]+(:\d+)?$/i', $domain))
				{
					$sources[] = 'https://'.$domain;
				}
			}
		}
		if (parse_url($proxy = Ui::image_proxy(), PHP_URL_HOST))
		{
			$sources[] = $proxy;	// add() reduces it to its origin
		}
		Api\Header\ContentSecurityPolicy::add('img-src', $sources, true);
		// media-src does NOT get the same (per-user, can grow to dozens of entries) domain
		// allowlist as img-src: video/audio-in-email needing a user-approved external domain is
		// rare, and duplicating a large allowlist across both directives was blowing up the CSP
		// header past the proxy_buffer_size of simple reverse-proxies (found live, ticket #126491
		// / pole.egroupware.org "502 Bad Gateway" - farmA/B and a customer's own nginx both choke
		// on "upstream sent too big header" once a user has approved ~20+ domains). A user who
		// needs an external media domain can still allow it via allowExternalIMGs="Always".
		$mediaSources = ['data:', 'blob:'];
		if (parse_url($proxy, PHP_URL_HOST))
		{
			$mediaSources[] = $proxy;
		}
		if (!empty($_GET['_showExternal']) || ($prefs['allowExternalIMGs'] ?? 2) == 1)
		{
			$mediaSources[] = 'https:';
		}
		Api\Header\ContentSecurityPolicy::add('media-src', $mediaSources, true);
	}

	/**
	 * @param string|\Closure $uid real IMAP UID, or (2026-09-01 follow-up) a closure resolving to
	 *  one - loadEmailBody() passes a closure over Mail::splitRowID()'s own lazy RowIdParts result
	 *  for a Stalwart-opaque-id row, so this never pays RowIdParts' own "real IMAP EMAILID search"
	 *  cost (the exact "20s timeout" this whole JMAP-native S/MIME/TNEF path exists to avoid)
	 *  unless tryJmapNativeSpecialCase() below actually falls through to the classic path, which
	 *  genuinely needs a real UID. mail/profile.php and Ui.inc.php's own direct callers always
	 *  pass a plain string, unaffected.
	 * @param string|\Closure $mailbox same deferred-resolution treatment as $uid
	 * @param string|null $accountId real owning JMAP accountId, when this row came from a
	 *  mail:share-shared mailbox (Api\Mail::splitRowID()'s 'accountId' - ticket #129111, case 1)
	 */
	public function get_load_email_data($uid, $partID, $mailbox, $htmlOptions=null, $smimePassphrase='', $emailID=null, $accountId=null)
	{
		$this->ui->partID = $partID;
		$bufferHtmlOptions = $this->ui->mail_bo->htmlOptions;
		if (empty($htmlOptions)) $htmlOptions = $this->ui->mail_bo->htmlOptions;

		// JMAP-native S/MIME/TNEF/calendar (see plan; calendar added for ticket #127361) - returns
		// null for anything else (classic-IMAP meeting invites, no usable JMAP access, ...) to fall
		// through to the classic IMAP-based path unchanged.
		// Deliberately called BEFORE reopen()/resolving $uid/$mailbox below (2026-09-01 follow-up) -
		// its own Stalwart branch needs neither at all, and reopen() itself is real IMAP-connection
		// work a Stalwart account has no business paying for either.
		if (($jmapHtml = $this->tryJmapNativeSpecialCase($uid, $partID, $mailbox, $htmlOptions, $smimePassphrase, $emailID, $accountId)) !== null)
		{
			$this->ui->mail_bo->htmlOptions = $bufferHtmlOptions;
			return $jmapHtml;
		}

		// Every type tryJmapNativeSpecialCase() can special-case for a Stalwart account (calendar/
		// smime/bare/tnef) already has its own JMAP-native resolver in there - reaching this point
		// for a Stalwart-only account therefore only ever means one of those JMAP calls itself just
		// failed (network blip, a stale/already-expired blobId, ...), already logged by its own
		// catch block. The classic code below needs a real IMAP connection, which simply doesn't
		// exist for this account (its "host" is a JMAPS/HTTPS endpoint, not an IMAP server) -
		// letting it try anyway wastes ~15-20s on a doomed raw socket read before failing anyway
		// (found live 2026-11-05, ticket #127361/#127441 follow-up: "clicking a meeting invite
		// takes an awful long time, like running into a timeout"). Same JMAP-FALLTHROUGH-GUARD
		// class as Imap\Jmap's other overrides - fail fast with a clear message instead.
		if ($this->ui->mail_bo->icServer instanceof Mail\Imap\Jmap)
		{
			$this->ui->mail_bo->htmlOptions = $bufferHtmlOptions;
			$body = lang('Could not load this message.');
			return $this->get_email_header().$this->showBody($body, false);
		}

		// only reached once the JMAP-native attempt above has already had its (lazy-key-free, for
		// a Stalwart row) chance - genuinely classic code from here on, which really does need a
		// real IMAP UID/mailbox, so resolving them now is not a regression
		$uid = $uid instanceof \Closure ? $uid() : $uid;
		$mailbox = $mailbox instanceof \Closure ? $mailbox() : $mailbox;
		// seems to be needed, as if we open a mail from notification popup that is
		// located in a different folder, we experience: could not parse message
		$this->ui->mail_bo->reopen($mailbox);
		$this->ui->mailbox = $mailbox;
		$this->ui->uid = $uid;

		// fetching structure now, to supply it to getMessageBody and getMessageAttachment, so it does not get fetched twice
		try
		{
			if ($smimePassphrase)
			{
				if ($this->ui->mail_bo->mailPreferences['smime_pass_exp'] != $_POST['smime_pass_exp'])
				{
					$GLOBALS['egw']->preferences->add('mail', 'smime_pass_exp', $_POST['smime_pass_exp']);
					$GLOBALS['egw']->preferences->save_repository();
				}
				Api\Cache::setSession('mail', 'smime_passphrase', $smimePassphrase, (int)($_POST['smime_pass_exp']?:10) * 60);
			}
			$structure = $this->ui->mail_bo->getStructure($uid, $partID, $mailbox, false);
			if (($smime = $structure->getMetadata('X-EGroupware-Smime')))
			{
				$smime['msg'] = lang($smime['msg']);
				$acc_smime = Mail\Smime::get_acc_smime($this->ui->mail_bo->profileID);
				$attachments = $this->ui->mail_bo->getMessageAttachments($uid, $partID, $structure,false,true,true, $mailbox);
				$push = new Api\Json\Push($GLOBALS['egw_info']['user']['account_id']);
				if (!empty($acc_smime) && !empty($smime['addtocontact'])) $push->call('app.mail.smimeCertAddToContact', $smime);
				if (is_array($attachments))
				{
					$push->call('app.mail.setSmimeAttachments', AttachmentJmap::createAttachmentBlock($attachments, $_GET['_messageID'], $uid, $mailbox));
				}
				$push->call('app.mail.setSmimeFlags', $smime);
			}
		}
		catch(Mail\Smime\PassphraseMissing $e)
		{
			// same self-heal as the other two S/MIME view-side catches above (found live
			// 2026-09-02) - a stale/wrong cached passphrase must not keep being silently retried
			Api\Cache::unsetSession('mail', 'smime_passphrase');
			return $this->smimePassphraseFormHtml($e);
		}
		$calendar_part = null;
		$bodyParts	= $this->ui->mail_bo->getMessageBody($uid, ($htmlOptions?$htmlOptions:''), $partID, $structure, false, $mailbox, $calendar_part);

		// for meeting requests (multipart alternative with text/calendar part) let calendar render it
		if ($calendar_part && isset($GLOBALS['egw_info']['user']['apps']['calendar']))
		{
			$charset = $calendar_part->getContentTypeParameter('charset');
			// Do not try to fetch raw part content if it's smime signed message
			if (empty($smime)) $this->ui->mail_bo->fetchPartContents($uid, $calendar_part);
			$headers = $this->ui->mail_bo->getHeaders($mailbox, 0, 1, '', false, null, $uid);
			Api\Cache::setSession('calendar', 'ical', array(
				'charset' => $charset ?: 'utf-8',
				'attachment' => $calendar_part->getContents(),
				'method' => $calendar_part->getContentTypeParameter('method'),
				'sender' => empty($headers['header'][0]['sender_address']) ? null :
					(preg_match('/<([^>]+?)>$/', $sender = strtolower($headers['header'][0]['sender_address']), $matches) ?
						$matches[1] : $sender),
			));
			$this->ui->mail_bo->htmlOptions = $bufferHtmlOptions;
			Api\Translation::add_app('calendar');
			return ExecMethod('calendar.calendar_uiforms.meeting',
				array('event'=>null,'msg'=>'','useSession'=>true)
			);
		}
		if (!$smime)
		{
			Api\Session::cache_control(true);

			// more strict CSP for displaying mail - EXCEPT frame-src for a PGP/MIME message
			// (multipart/encrypted, api/src/Mail.php:5915's own identical contentTypeMap() check):
			// its ciphertext sub-part is rendered as-is specifically so Mailvelope can find and
			// decrypt it client-side (mailvelopeDisplay(), mail/js/app.ts), which needs to inject a
			// chrome-extension:// iframe - 'none' unconditionally blocks that (found live
			// 2026-09-08, ralf: "preview shows the raw PGP message, but does NOT trigger
			// Mailvelope" + a null-appendChild error). Leaving frame-src at the page's own default
			// ('self', ContentSecurityPolicy::send()) instead of overriding it is enough - the
			// EXACT same default already works for Mailvelope everywhere else it's used
			// (stylite/js/app.ts's InfoLog description editor/tooltip, no frame-src override at
			// all) - nothing here needs an explicit chrome-extension: allowance. This 'none'
			// hardening is 2020's "stricter CSP policy for mail body", years before Mailvelope
			// integration existed - never meant to conflict with it, just never revisited since.
			// connect-src/manifest-src stay 'none' regardless - unrelated to what actually blocked
			// Mailvelope here.
			$srcs = in_array('multipart/encrypted', $structure->contentTypeMap(), true) ?
				['connect-src', 'manifest-src'] : ['frame-src', 'connect-src', 'manifest-src'];
			foreach($srcs as $src)
			{
				Api\Header\ContentSecurityPolicy::add($src, 'none');
			}
			Api\Header\ContentSecurityPolicy::add('script-src', 'self', true);	// true = remove default 'unsafe-eval'
			$this->externalContentCsp();
		}
		// Compose the content of the frame
		$frameHtml =
			$this->get_email_header(BodyDecoding::getStyles($bodyParts)).
			$this->showBody($this->ui->attachmentHandler()->getdisplayableBody($bodyParts,true,false), false);
		//IE10 eats away linebreaks preceeded by a whitespace in PRE sections
		$frameHtml = str_replace(" \r\n","\r\n",$frameHtml);
		$this->ui->mail_bo->htmlOptions = $bufferHtmlOptions;

		return $frameHtml;
	}

	public static function get_email_header($additionalStyle='')
	{
		// egw_info[flags][css] already include <style> tags
		$GLOBALS['egw_info']['flags']['css'] = preg_replace('|</?style[^>]*>|i', '', $additionalStyle).
			Framework::defaultFontCss();
		$GLOBALS['egw_info']['flags']['nofooter']=true;
		$GLOBALS['egw_info']['flags']['nonavbar']=true;
		// do NOT include any default CSS
		Framework::includeCSS('mail', 'preview', true, true);

		// load preview.js to activate mailto links
		Framework::includeJS('/mail/js/preview.js');

		// send CSP and content-type header
		return $GLOBALS['egw']->framework->header();
	}

	public function showBody(&$body, $print=true, $fullPageTags=true)
	{
		$BeginBody = '<div class="mailDisplayBody mailDefaultFont">
<table width="100%" style="table-layout:fixed"><tr><td class="td_display">';

		$EndBody = '</td></tr></table></div>';
		if ($fullPageTags) $EndBody .= "</body></html>";
		if ($print)	{
			print $BeginBody. $body .$EndBody;
		} else {
			return $BeginBody. $body .$EndBody;
		}
	}

	/**
	 * loadEmailBody
	 *
	 * @param string _messageID UID
	 *
	 * @return xajax response
	 */
	public function loadEmailBody($_messageID=null, $_partID=null, $_htmloptions=null)
	{
		if (!$_messageID && !empty($_GET['_messageID'])) $_messageID = $_GET['_messageID'];
		// stop execution right here, if we have no (valid) messageID
		if (!$_messageID || !str_starts_with($_messageID, 'mail::'))
		{
			throw new InvalidArgumentException('missing, empty or invalid required _messageID GET parameter!');
		}
		if (!$_partID && !empty($_GET['_partID'])) $_partID = $_GET['_partID'];
		if (!$_htmloptions && !empty($_GET['_htmloptions'])) $_htmloptions = $_GET['_htmloptions'];
		if(Mail::$debug) error_log(__METHOD__."->".print_r($_messageID,true).",$_partID,$_htmloptions");
		if (empty($_messageID)) return "";
		$uidA = Mail::splitRowID($_messageID);
		$icServerID = $uidA['profileID'];
		if ($icServerID && $icServerID != $this->ui->mail_bo->profileID)
		{
			$this->ui->changeProfile($icServerID);
		}

		if ($uidA['is_jmap'])
		{
			// Stalwart opaque-id row: never touch 'folder'/'msgUID' here - RowIdParts only resolves
			// those via a real IMAP EMAILID search (Imap\Jmap::emailId2uid()), the exact "20s
			// timeout" cost this whole JMAP-native path exists to avoid, and get_load_email_data()/
			// tryJmapNativeSpecialCase() normally never need them at all for such a row. 'emailID'
			// is eager (no IMAP call), so it stands in for the old "$_messageID is crippled" check.
			if (empty($uidA['emailID'])) return "";
			$messageID = fn() => $uidA['msgUID'];
			$folder = fn() => $uidA['folder'];
		}
		else
		{
			// classic IMAP row: resolving 'folder'/'msgUID' is cheap here (plain base64_decode/cast,
			// see Imap::splitRowID()), so just do it eagerly like before
			$folder = $uidA['folder']; // all messages in one set are supposed to be within the same folder
			$messageID = $uidA['msgUID'];
			//something went wrong. there is a $_messageID but no $messageID: means $_messageID is crippeled
			if (empty($messageID)) return "";
		}

		$bodyResponse = $this->get_load_email_data($messageID,$_partID,$folder,$_htmloptions, $_POST['smime_passphrase'] ?? null, $uidA['emailID'] ?? null, $uidA['accountId'] ?? null);
		echo $bodyResponse;
	}

	/**
	 * Envelope (From/To/Cc/Bcc/Subject/Date) of a message/rfc822 SUB-PART - the "view an attached
	 * message" popup's own header/address row (mail/js/app.ts's display()) otherwise always shows
	 * the CONTAINING message's own envelope (mail_ui::displayMessage() only ever populates
	 * content.mail_id from the outer row - see its own docblock), which is wrong for a real
	 * forward-as-attachment: found live 2026-09-25 (ralf), a forwarded GitHub notification's popup
	 * showed HIS OWN From/To instead of GitHub's.
	 *
	 * Local-shim accounts only - Api\Mail::getMessageHeader() with a $_partID falls through to a
	 * real IMAP HEADER.FIELDS fetch for a JMAP-native (Stalwart) row too, at the same "real IMAP UID
	 * needed" cost fetchBodyFromMessagePart()'s own raw-dump shortcut exists specifically to avoid
	 * there - not worth paying just for the header when a local-shim row already has a real UID for
	 * free. A real JMAP account gets its envelope a different way instead (mail/js/jmap.ts's
	 * MailJmap.fetchBodyFromMessagePart(), via RFC 8621 Email/parse - see its own docblock), not by
	 * falling through to this method at all.
	 *
	 * @param string $_messageID the CONTAINING message's own row id
	 * @param string $_partID the attached message/rfc822 sub-part's mime id
	 * @return array|null {subject, from, to, cc, bcc: string; date: int|null} - null if unresolvable
	 */
	public function fetchMessagePartEnvelope($_messageID, $_partID)
	{
		if (empty($_messageID) || empty($_partID))
		{
			return null;
		}
		$uidA = Mail::splitRowID($_messageID);
		$icServerID = $uidA['profileID'];
		$rememberServerID = $this->ui->mail_bo->profileID;
		if ($icServerID && $icServerID != $rememberServerID)
		{
			$this->ui->changeProfile($icServerID);
		}
		$uid = $uidA['msgUID'];
		$folder = $uidA['folder'];
		if (empty($uid))
		{
			if ($rememberServerID != $this->ui->mail_bo->profileID)
			{
				$this->ui->changeProfile($rememberServerID);
			}
			return null;
		}
		try
		{
			$header = $this->ui->mail_bo->getMessageHeader($uid, $_partID, true, false, $folder);
		}
		catch (\Throwable $e)
		{
			$header = null;
		}
		if ($rememberServerID != $this->ui->mail_bo->profileID)
		{
			$this->ui->changeProfile($rememberServerID);
		}
		if (empty($header))
		{
			return null;
		}
		$field = static function($name) use ($header)
		{
			$value = $header[$name] ?? '';
			// a folded/repeated header can survive as an array (getMessageHeader()'s own SUBJECT
			// special-case comment) - last one wins, same convention it already uses
			return is_array($value) ? end($value) : $value;
		};
		$date = $field('DATE');
		return [
			'subject' => $field('SUBJECT'),
			'from' => $field('FROM'),
			'to' => $field('TO'),
			'cc' => $field('CC'),
			'bcc' => $field('BCC'),
			'date' => $date !== '' ? strtotime($date) ?: null : null,
		];
	}
}
