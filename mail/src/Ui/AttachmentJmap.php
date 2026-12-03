<?php
/**
 * EGroupware Mail: JMAP-native attachment listing/fetch helpers for Ui
 *
 * @link https://www.egroupware.org
 * @package mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

namespace EGroupware\Mail\Ui;

use EGroupware\Api;
use EGroupware\Api\Mail;
use EGroupware\Api\Mail\Jmap\Imap as JmapImap;
use EGroupware\Mail\Ui;

/**
 * The "JMAP fast path" slice of Ui's "Attachment/body-fetch ajax handlers" group - unlike the
 * classic-fallback methods that stayed in Ui (resolveAttachmentsBlock(), getAttachment(),
 * download_zip(), ...), every method here was already written to take an explicit account id and
 * talk directly to Mail\Account::read()->imapServer()/JmapShim, deliberately bypassing
 * Ui's connected mail_bo entirely (same "backend-agnostic, no $icServer coupling" shape as
 * Api\Mail's own jmap<MethodName>() dispatch helpers - see doc/ai/projects/mail-jmap-modernization.md).
 * That's what makes this a genuinely zero-Ui-instance-dependency extraction, unlike
 * ImportHandler/MessageActionHandler - see doc/ai/projects/mail-bo-decoupling.md.
 *
 * The classic methods that stay in Ui call into these as their JMAP-native fast path, falling
 * back to their own classic IMAP fetch when a method here returns null (not applicable, or the
 * account isn't JMAP-native) - the same `$jmapResult ?? $classicResult` pattern used throughout.
 */
class AttachmentJmap
{
	/**
	 * Build the presentable attachment-block array (or full HTML table) for a message's attachments
	 *
	 * @param array $attachments
	 * @param string $rowID rowid of the message
	 * @param ?int $uid uid of the message
	 * @param ?string $mailbox mailbox identifier
	 * @param boolean $_returnFullHTML flag wether to return HTML or data array
	 * @param Mail\RowIdParts|null $idParts test-only seam, same purpose as resolveWinmailJmap()'s own
	 *  - lets a caller that already resolved $rowID hand its RowIdParts through instead of this
	 *  method independently re-resolving $rowID via Mail::splitRowID() (a second, separate account
	 *  lookup from whatever the caller already did). Every real caller leaves this null.
	 * @return array|string data array or html or empty string
	 */
	public static function createAttachmentBlock($attachments, $rowID, $uid, $mailbox, $_returnFullHTML=false, ?Mail\RowIdParts $idParts=null)
	{
		$attachmentHTMLBlock = '';
		$attachmentHTML = [];
		// profileID is cheap to resolve (pure string-parsing, no IMAP) even for a lazy-resolving
		// row-id - done once here, not per-attachment (see below), and without touching the
		// msgUID/folder keys (which for a Stalwart opaque-id row DO cost a real IMAP search) since
		// $uid/$mailbox are already given as parameters
		$acc_id = ($idParts ?? Mail::splitRowID($rowID))['profileID'];

		// skip message/delivery-status and set a title for original eml file
		if (($attachments[0]['mimeType'] === 'message/delivery-status'))
		{
			unset($attachments[0]);
			if (is_array($attachments))
			{
				$attachments = array_values($attachments);
				$attachments[0]['name'] = lang('Original Email Content');
			}
		}

		if (is_array($attachments) && count($attachments) > 0)
		{
			foreach ($attachments as $key => $value)
			{
				if (Mail\Smime::isSmime($value['mimeType']))
				{
					continue;
				}
				$attachmentHTML[$key]['filename'] = ($value['name'] ? ($value['filename'] ?: $value['name']) : lang('(no subject)'));
				$attachmentHTML[$key]['filename'] = Api\Translation::convert_jsonsafe($attachmentHTML[$key]['filename'], 'utf-8');
				if (strtoupper($value['mimeType']) == 'APPLICATION/OCTET-STREAM')
				{
					$value['mimeType'] = Api\MimeMagic::filename2mime($attachmentHTML[$key]['filename']);
				}
				$attachmentHTML[$key]['type'] = $value['mimeType'];
				$attachmentHTML[$key]['mimetype'] = Api\MimeMagic::mime2label($value['mimeType']);
				$onlyOwnHandlers = preg_match(Ui::$mimeTypesHandledOnlyByMail, $value['mimeType']) ? 'mail' : null;
				// JMAP-native attachment content fetch (blobId set by jmapAttachmentsToLegacy()/
				// resolveWinmailJmap() for a JMAP-listed row - Stalwart real JMAP *or* the local
				// shim for a plain-IMAP account, see fetchBlobBytes()'s own docblock for the two
				// blobId shapes) instead of the classic Api\Mail::getAttachmentAccount() IMAP fetch -
				// same target for both mime_data and invoice_data below, and for link_save/
				// downloadOneAsFile client-side (blobId is passed through to the browser via
				// $attachmentHTML[$key]['blobId']). Must go through fetchBlobBytes() (backend-uniform
				// dispatch), not Imap\Jmap::downloadBlobAccount() directly - that one assumes every
				// blobId is a real, opaque Stalwart id and fatals via __call() for a local-shim
				// self-describing one (a plain-IMAP account's JMAP-listed row).
				if (!empty($value['blobId']))
				{
					$attachmentTarget = ['EGroupware\\Mail\\Ui\\AttachmentJmap::fetchBlobBytes',
						[$acc_id, $value['blobId'], $attachmentHTML[$key]['filename'], $value['mimeType']]];
				}
				// a TNEF sub-attachment JmapImap::tnefAttachments() built with a blobId-based
				// "is_winmail" fingerprint ("blob:<winmail's own blobId>@<mimeId>") - see its own
				// docblock for why the uid-based classic fallback below never actually worked for a
				// real-JMAP/Stalwart row's unpacked winmail.dat files (found live 2026-12-03, ralf:
				// clicking one came back a broken/red-X image).
				elseif (($tnefFingerprint = self::parseTnefBlobFingerprint($value['is_winmail'] ?? null)) !== null)
				{
					$attachmentTarget = ['EGroupware\\Mail\\Ui\\AttachmentJmap::fetchTnefSubfileBytes',
						[$acc_id, $tnefFingerprint['blobId'], $tnefFingerprint['mimeId']]];
				}
				else
				{
					// $uid/$mailbox are null when the caller resolved a blobId for every part and
					// intentionally skipped their (possibly IMAP-expensive) resolution - only
					// derived here, from $rowID, if this classic fallback is actually reached
					$fallbackUid = $uid ?? ($idParts ?? Mail::splitRowID($rowID))['msgUID'];
					$fallbackMailbox = $mailbox ?? ($idParts ?? Mail::splitRowID($rowID))['folder'];
					$attachmentTarget = ['EGroupware\\Api\\Mail::getAttachmentAccount', [$acc_id, $fallbackMailbox, $fallbackUid, $value['partID'], $value['is_winmail'] ?? false, true]];
				}
				$attachmentHTML[$key]['mime_data'] = Api\Link::set_data($value['mimeType'], $attachmentTarget[0], $attachmentTarget[1],
					false, $onlyOwnHandlers);
				$attachmentHTML[$key]['size'] = Api\Vfs::hsize($value['size']);
				$attachmentHTML[$key]['attachment_number'] = $key;
				$attachmentHTML[$key]['partID'] = $value['partID'];
				$attachmentHTML[$key]['blobId'] = $value['blobId'] ?? null;
				$attachmentHTML[$key]['mail_id'] = $rowID;
				$attachmentHTML[$key]['winmailFlag'] = $value['is_winmail'];
				$attachmentHTML[$key]['smime_type'] = $value['smime_type'];

				if ($GLOBALS['egw_info']['apps']['collabora']
					&& $GLOBALS['egw_info']['user']['preferences']['filemanager']['document_doubleclick_action'] === 'collabora'
					&& array_key_exists($value['mimeType'], \filemanager_hooks::getEditorPrefMimes() ?: []))
				{
					$attachmentHTML[$key]['actions'] = 'collabora';
					$attachmentHTML[$key]['actionsDefaultLabel'] = 'Open with Collabora';
				}
				else
				{
					$attachmentHTML[$key]['actions'] = 'downloadOneAsFile';
					$attachmentHTML[$key]['actionsDefaultLabel'] = 'Download';
				}

				// reset mode array as it should be considered differently for each attachment
				$mode = [];
				switch (strtoupper($value['mimeType']))
				{
					case 'MESSAGE/RFC822':
						$linkData = [
							'menuaction' => 'mail.EGroupware\\Mail\\Ui.displayMessage',
							'mode' => 'display', //message/rfc822 attachments should be opened in display mode
							'id' => $rowID,
							'part' => $value['partID'],
							'is_winmail' => $value['is_winmail'],
						];
						$windowName = 'displayMessage_'.$rowID.'_'.$value['partID'];
						$linkView = "egw.openPopup('".Api\Egw::link('/index.php', $linkData)."',700,egw_getWindowOuterHeight(),'$windowName',false,true,'no');";
						break;
					case 'IMAGE/JPEG':
					case 'IMAGE/PNG':
					case 'IMAGE/GIF':
					case 'IMAGE/BMP':
						// set mode for media mimetypes because we need
						// to structure a download url to be used maybe in expose.
						$mode = [
							'mode' => 'save',
						];
					case 'APPLICATION/PDF':
					case 'TEXT/PLAIN':
					case 'TEXT/HTML':
					case 'TEXT/DIRECTORY':
						$sfxMimeType = $value['mimeType'];
						$buff = explode('.', $value['name']);
						$suffix = '';
						if (is_array($buff))
						{
							$suffix = array_pop($buff); // take the last extension to check with ext2mime
						}
						if (!empty($suffix))
						{
							$sfxMimeType = Api\MimeMagic::ext2mime($suffix);
						}
						if (strtoupper($sfxMimeType) == 'TEXT/VCARD' || strtoupper($sfxMimeType) == 'TEXT/X-VCARD')
						{
							$attachments[$key]['mimeType'] = $sfxMimeType;
							$value['mimeType'] = strtoupper($sfxMimeType);
						}
					case 'TEXT/X-VCARD':
					case 'TEXT/VCARD':
					case 'TEXT/CALENDAR':
					case 'TEXT/X-VCALENDAR':
						$linkData = array_merge([
							'menuaction' => 'mail.EGroupware\\Mail\\Ui.getAttachment',
							'id' => $rowID,
							'part' => $value['partID'],
							'is_winmail' => $value['is_winmail'],
							// not read by getAttachment() (which re-derives folder from 'id' via
							// Mail::splitRowID() instead) - kept for URL-shape compatibility, but
							// degrades to '' rather than forcing $mailbox's (possibly IMAP-expensive
							// for a Stalwart opaque-id row) resolution when the caller didn't need it
							'mailbox' => base64_encode($mailbox ?? ''),
							'smime_type' => $value['smime_type'],
							// same JMAP-native fast path fetchBlobBytes() already gives mime_data/
							// downloadOneAsFile above - without it, getAttachment() falls back to a
							// classic $uid/$part IMAP fetch that fatals outright for a real JMAP
							// account's opaque row (tracker #124541 - "open this attachment" produced
							// either a hard error or a cryptic fallback filename, unlike direct
							// download, which already had this fast path)
							'blobId' => $value['blobId'] ?? null,
							'name' => $attachmentHTML[$key]['filename'],
							'type' => $value['mimeType'],
						], $mode);
						$windowName = 'displayAttachment_'.($uid ?? $rowID);
						$reg = '800x600';
						// handle calendar/vcard
						if (strtoupper($value['mimeType']) == 'TEXT/CALENDAR')
						{
							$windowName = 'displayEvent_'.$rowID;
							$reg2 = Api\Link::get_registry('calendar', 'view_popup');
							$attachmentHTML[$key]['popup'] = (!empty($reg2) ? $reg2 : $reg);
						}
						if (strtoupper($value['mimeType']) == 'TEXT/X-VCARD' || strtoupper($value['mimeType']) == 'TEXT/VCARD')
						{
							$windowName = 'displayContact_'.$rowID;
							$reg2 = Api\Link::get_registry('addressbook', 'add_popup');
							$attachmentHTML[$key]['popup'] = (!empty($reg2) ? $reg2 : $reg);
						}
						// apply to action
						[$width, $height] = explode('x', (!empty($reg2) ? $reg2 : $reg));
						$linkView = "egw.openPopup('".Api\Egw::link('/index.php', $linkData)."',$width,$height,'$windowName',false,true,'no');";
						break;
					default:
						$linkData = [
							'menuaction' => 'mail.EGroupware\\Mail\\Ui.getAttachment',
							'id' => $rowID,
							'part' => $value['partID'],
							'is_winmail' => $value['is_winmail'],
							// see the TEXT/VCARD case above for why this degrades to '' instead of
							// forcing $mailbox's resolution
							'mailbox' => base64_encode($mailbox ?? ''),
							'smime_type' => $value['smime_type'],
							// see the TEXT/VCARD case above's own comment - same JMAP-native fast path
							'blobId' => $value['blobId'] ?? null,
							'name' => $attachmentHTML[$key]['filename'],
							'type' => $value['mimeType'],
						];
						$linkView = "window.location.href = '".Api\Egw::link('/index.php', $linkData)."';";
						break;
				}
				// we either use mime_data for server-side supported mime-types or mime_url for client-side or download
				// message/rfc822 (and vcard/calendar) always get their OWN dedicated popup URL via
				// $linkData/$linkView above (Ui.displayMessage, or an app's own view_popup) -
				// same "special, not a generic blob view" types mail/js/app.ts's own
				// resolveAttachmentViewUrls() excludes from its client-side mime_url resolution.
				// Never route these through mime_data (Api\Link::set_data()) - found live
				// 2026-08-31: a message/rfc822 attachment's own valid AttachmentJmap::
				// fetchBlobBytes() mime_data token was silently misrouted client-side (egw_open.ts's
				// open_link(), once given a `mime` type alongside it) through mail_hooks.inc.php's
				// own, completely unrelated message/rfc822 registry entry
				// (importMessageFromVFS2DraftAndDisplay, meant for importing a VFS-stored .eml file)
				// instead of actually resolving the token - $linkData's own correct URL was built
				// above but then silently discarded since mime_data (once non-empty) always took
				// priority over mime_url for the actual navigation.
				if (empty($attachmentHTML[$key]['mime_data']) || preg_match('#^(application|text)/xml$#i', $attachmentHTML[$key]['type'])
					|| in_array(strtolower($attachmentHTML[$key]['type']),
						['message/rfc822', 'text/vcard', 'text/x-vcard', 'text/calendar', 'text/x-vcalendar'], true))
				{
					$attachmentHTML[$key]['mime_url'] = Api\Egw::link('/index.php', $linkData);

					// always check invoices (or it's EPL viewer) too and then add mime_data unconditionally
					if (Api\Link::get_mime_info($attachmentHTML[$key]['type'],
						!empty($GLOBALS['egw_info']['user']['apps']['invoices']) ? 'invoices' : 'stylite'))
					{
						$attachmentHTML[$key]['invoice_data'] = Api\Link::set_data($value['mimeType'], $attachmentTarget[0], $attachmentTarget[1], true);
					}
					unset($attachmentHTML[$key]['mime_data']);
				}
				$attachmentHTML[$key]['windowName'] = $windowName;

				$attachmentHTML[$key]['link_view'] = '<a href="#" ." title="'.$attachmentHTML[$key]['filename'].'" onclick="'.$linkView.' return false;"><b>'.
					($value['name'] ?: lang('(no subject)')).
					'</b></a>';

				$linkData = [
					'menuaction' => 'mail.EGroupware\\Mail\\Ui.getAttachment',
					'mode' => 'save',
					'id' => $rowID,
					'part' => $value['partID'],
					'is_winmail' => $value['is_winmail'],
					'mailbox' => base64_encode($mailbox),
					'smime_type' => $value['smime_type'],
				];
				$attachmentHTML[$key]['link_save'] = "<a href='".Api\Egw::link('/index.php', $linkData)."' title='".$attachmentHTML[$key]['filename']."'><et2-image src='fileexport'></et2-image></a>";

				if (!$GLOBALS['egw_info']['user']['apps']['filemanager'])
				{
					$attachmentHTML[$key]['no_vfs'] = true;
				}
			}
			$attachmentHTMLBlock = "<table width='100%'>";
			foreach ((array)$attachmentHTML as $row)
			{
				$attachmentHTMLBlock .= "<tr><td><div class='useEllipsis'>".$row['link_view'].'</div></td>';
				$attachmentHTMLBlock .= "<td>".$row['mimetype'].'</td>';
				$attachmentHTMLBlock .= "<td>".$row['size'].'</td>';
				$attachmentHTMLBlock .= "<td>".$row['link_save'].'</td></tr>';
			}
			$attachmentHTMLBlock .= "</table>";
		}
		if (!$_returnFullHTML)
		{
			foreach ((array)$attachmentHTML as $ikey => $value)
			{
				unset($attachmentHTML[$ikey]['link_view']);
				unset($attachmentHTML[$ikey]['link_save']);
			}
			// the foreach above keeps $attachments' own keys, which have a gap wherever the
			// S/MIME `continue` (skipping a control part like application/pkcs7-signature) fired -
			// found via a new PHPUnit test (2026-09-09): a real attachment immediately after a
			// skipped S/MIME part came back at index 1, not 0, so $result[0] was simply missing
			// rather than being that attachment. array_values() re-numbers 0..n-1, matching
			// jmapAttachmentsToLegacy()'s own array_values(array_filter(...)) one layer up (which
			// has the identical concern for its pgp-encrypted/pgp-signature skips, already handled
			// there the same way).
			$attachmentHTML = array_values($attachmentHTML);
		}
		return ($_returnFullHTML ? $attachmentHTMLBlock : $attachmentHTML);
	}

	/**
	 * Per-message identifier embedded into each unpacked TNEF sub-attachment's "is_winmail"
	 * fingerprint (uid@partID@mimeId, see JmapImap::tnefAttachments()).
	 *
	 * Api\Mail::getAttachment() later finds the wanted sub-attachment by comparing that fingerprint
	 * against "<real IMAP uid>@<partID>@<mimeId>", so for a plain-IMAP row (including a plain-IMAP
	 * account listed via the local JMAP shim) it must be the numeric message UID. The
	 * $partID/$blobId fast path of resolveWinmailJmap() never resolves $uid itself, which used to
	 * leave the fingerprint as "@2@0" - no sub-attachment matched, and clicking the unpacked
	 * appointment returned an empty response instead of the event.
	 *
	 * A real JMAP (eg. Stalwart) row has no numeric UID without an IMAP EMAILID search, which is
	 * deliberately avoided here, so its emailID substitutes: it keeps the fingerprint unique per
	 * message, although per-file download of unpacked sub-attachments isn't JMAP-native for those
	 * rows either way.
	 *
	 * @param string|null $uid already-resolved message UID, if the caller has one
	 * @param Api\Mail\RowIdParts|array $idParts result of Api\Mail::splitRowID()
	 * @return string
	 */
	public static function tnefFingerprintUid(?string $uid, $idParts) : string
	{
		if ($uid !== null && $uid !== '')
		{
			return $uid;
		}
		if (empty($idParts['is_jmap']) && !empty($idParts['msgUID']))
		{
			return (string)$idParts['msgUID'];
		}
		return (string)($idParts['emailID'] ?? '');
	}

	/**
	 * JMAP-native winmail.dat unpacking for ajax_resolveWinmail() - fetches the winmail.dat part's
	 * raw bytes via JMAP (Stalwart: Imap\Jmap's jmapClient(); local IMAP: JmapShim) instead of
	 * Mail::getMessageAttachments()'s IMAP-based enumeration + Mail::getAttachment(), decodes via
	 * the existing (now static, transport-agnostic) Mail::tnef_decoder(), and builds the same
	 * attachment-array shape via the new JmapImap::tnefAttachments() (ported, not a call into
	 * Mail::getMessageAttachments()'s equivalent loop) before handing off to the existing, generic
	 * createAttachmentBlock() (download-link/token UI plumbing, not IMAP-specific - kept, see plan).
	 *
	 * Scope note: only the *listing* is JMAP-native here - createAttachmentBlock()'s per-file
	 * Link::set_data() download tokens still point at Api\Mail::getAttachmentAccount(), an IMAP
	 * fetch, when the user actually clicks to download one of these files. Making that JMAP-native
	 * too is a further step, not done here.
	 *
	 * $partID/$blobId (2026-09-02 follow-up, doc/ai/projects/mail-compose-jmap-migration.md's
	 * attachment-listing follow-up): when the CALLER already knows which attachment is the TNEF
	 * one - the normal case now, since MailJmap.fetchAttachmentsMetadata() (mail/js/jmap.ts) lists
	 * ALL of a message's attachments client-side, and the client itself spots a
	 * application/ms-tnef/winmail.dat entry among possibly several sibling attachments - the
	 * "search the whole attachments list for one" step above is skipped entirely, going straight
	 * to the blob fetch via the existing backend-uniform fetchBlobBytes() (rather than this
	 * method's own bespoke Stalwart-downloadBlob()-vs-shim-fetchRawPart() branching, needed only
	 * for the "search the list ourselves" fallback path). The returned array is still only ever
	 * the TNEF's own unpacked sub-attachments - splicing them into the display list in place of
	 * the one raw winmail.dat entry (preserving any OTHER, non-TNEF sibling attachments in the
	 * same message) is the caller's job, see renderMessageInto() in mail/js/app.ts.
	 *
	 * @param string $rowID
	 * @param string|null $partID the TNEF attachment's own partId, when already known - see above
	 * @param string|null $blobId the TNEF attachment's own blobId, when already known - see above
	 * @param Mail\RowIdParts|null $idParts test-only seam: Mail::splitRowID($rowID)'s own result,
	 *  when the caller already has one. Every real caller leaves this null (the normal
	 *  Mail::splitRowID($rowID) call below runs as before) - it exists only so a test for the
	 *  $partID/$blobId fast path's plain-IMAP branch (ticket #99311: the fingerprint this method
	 *  builds for each unpacked sub-attachment needs that branch's own real msgUID, not emailID,
	 *  which is JMAP-only) can supply a synthetic is_jmap=false RowIdParts directly - that branch
	 *  is otherwise unreachable in an automated test, since Mail::splitRowID() unconditionally
	 *  resolves $rowID against a real, DB-backed account via Mail::getInstance() first, and no
	 *  plain-IMAP account is available to this test suite's own login (see
	 *  ResolveWinmailJmapFastPathTest's own docblock).
	 * @return array|null null if not applicable/failed - caller falls through to the classic
	 *  resolveAttachmentsBlock() path
	 */
	public static function resolveWinmailJmap($rowID, ?string $partID=null, ?string $blobId=null, ?Mail\RowIdParts $idParts=null) : ?array
	{
		$idParts ??= Mail::splitRowID($rowID);
		$acc_id = $idParts['profileID'];
		if (!$acc_id)
		{
			return null;
		}
		// $uid/$mailbox deliberately left unresolved here - see resolveAttachmentsJmap()'s own
		// comment on the same pattern. Only the local-shim branch below (real IMAP either way)
		// actually needs them; the $partID/$blobId fast path and the Stalwart-search branch don't
		// touch either, so a Stalwart row never pays for the lazy IMAP-EMAILID search to get here.
		$uid = $mailbox = null;
		// resolved whenever a real-JMAP (Stalwart) row's winmail.dat itself has a blobId - either
		// given directly ($blobId param) or found via the search branch below - threaded into
		// tnefAttachments() so each unpacked sub-attachment's OWN download is blobId-based too, see
		// that method's own docblock for why the uid-based fingerprint never actually worked here.
		// null for a plain-IMAP/local-shim row (including one reached via the $partID/$blobId fast
		// path below, eg. the preview pane) - its blobId isn't necessarily independently
		// re-fetchable later the way fetchTnefSubfileBytes() needs (a local-shim "upload:<token>"
		// staging marker never is), and its own uid-based fingerprint already works correctly there
		// (ticket #99311) - must stay that way. $idParts['is_jmap'] (not a fresh Account::read()
		// lookup) is what tnefFingerprintUid() already uses for the identical Stalwart-vs-not
		// distinction, at no IMAP/DB cost.
		$winmailBlobId = !empty($idParts['is_jmap']) ? $blobId : null;

		try
		{
			if ($partID !== null && $blobId !== null)
			{
				$raw = self::fetchBlobBytes($acc_id, $blobId, 'winmail.dat', 'application/ms-tnef');
			}
			else
			{
				$icServer = Mail\Account::read((int)$acc_id)->imapServer();
				$isStalwart = $icServer instanceof Mail\Imap\Jmap;

				if ($isStalwart)
				{
					if (empty($idParts['emailID']))
					{
						return null;
					}
					// see resolveAttachmentsJmap()'s identical comment on the same accountId issue
					$sharedAccount = Mail::decodeSharedMailboxId($idParts['folderID'] ?? null);
					$email = $icServer->jmapClient()->emailGet($idParts['emailID'], ['attachments'], true,
						$sharedAccount['accountId'] ?? null);
					$winmailPart = current(array_filter($email['attachments'] ?? [], static function ($a)
					{
						return strtolower($a['type'] ?? '') === 'application/ms-tnef' || strtolower($a['name'] ?? '') === 'winmail.dat';
					})) ?: null;
					if (!$winmailPart)
					{
						return null;
					}
					$partID = $winmailPart['partId'];
					$winmailBlobId = $winmailPart['blobId'];
					$raw = $icServer->jmapClient()->downloadBlob($winmailPart['blobId'], 'winmail.dat', 'application/ms-tnef',
						$sharedAccount['accountId'] ?? null);
				}
				else
				{
					// no such win for the local shim - it's real IMAP either way, so resolve normally.
					// Never blobId-based here - its own uid-based fingerprint already works (a real
					// IMAP UID, see tnefFingerprintUid()'s own docblock) - any $blobId the caller
					// passed in alongside a null $partID (never happens in practice, see
					// tnefAttachments()'s own docblock) must not leak into this branch's fingerprint.
					$winmailBlobId = null;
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
					$attachments = JmapImap::emailBodyFields($icServer, $mailbox, $uid, $structure)['attachments'];
					$winmailPart = current(array_filter($attachments, static function ($a)
					{
						return strtolower($a['type'] ?? '') === 'application/ms-tnef' || strtolower($a['name'] ?? '') === 'winmail.dat';
					})) ?: null;
					if (!$winmailPart)
					{
						return null;
					}
					$partID = $winmailPart['partId'];
					$raw = JmapImap::fetchRawPart($icServer, $mailbox, $uid, $partID);
				}
			}
			if ($raw === null)
			{
				return null;
			}

			$decoded = Mail::tnef_decoder($raw);
			if (!$decoded)
			{
				return null;
			}

			$attachments = JmapImap::tnefAttachments(self::tnefFingerprintUid($uid, $idParts), $partID, $decoded, $winmailBlobId);
			return self::createAttachmentBlock($attachments, $rowID, $uid, $mailbox, false, $idParts);
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;	// fall through to the classic path rather than showing an error
		}
	}

	/**
	 * Ticket #129011: recover the real HTML body from a TNEF/winmail.dat attached ALONGSIDE a
	 * normal message (as opposed to resolveTnef()/the whole-message-is-TNEF case, see
	 * JmapImap::recoverTnefHtmlBody()'s own docblock for the full story) - called by
	 * MailJmap.fetchBody()'s own normal (non-special-case) path, which deliberately never routes
	 * this shape to the special-case TNEF resolver at all (ticket #128271: a nested TNEF can just
	 * as easily be a genuinely separate forwarded attachment, unrelated to the body - routing
	 * THERE would wrongly discard a real sibling text/plain note in that case).
	 *
	 * Only ever called with a partId/blobId the client already found itself (same
	 * MailJmap.fetchAttachmentsMetadata() lookup resolveWinmailJmap()'s own fast path uses) - no
	 * "search the whole attachment list" fallback needed here, unlike that method, since the
	 * caller already has the TNEF entry in hand from its own Email/get.
	 *
	 * Downloads+decodes the SAME TNEF blob resolveWinmailJmap() independently downloads+decodes
	 * for the attachment list - a real, accepted duplicate cost (not cached/shared between the
	 * two), since the two calls happen in parallel from two unrelated async flows (body vs.
	 * attachment-list resolution) and TNEF messages are relatively rare to begin with.
	 *
	 * @param string $rowID
	 * @param string $blobId the TNEF attachment's own blobId (MailJmap.fetchAttachmentsMetadata())
	 * @param Mail\RowIdParts|null $idParts test-only seam, see resolveWinmailJmap()'s own docblock
	 *  for why - every real caller leaves this null (the normal Mail::splitRowID($rowID) call
	 *  below runs as before)
	 * @return ?string sanitized HTML body, or null if not recoverable (no "Untitled.rtf", not
	 *  RTF-encapsulated HTML, decode failure, ...) - caller falls back to the plain-text body
	 */
	public static function resolveWinmailBodyJmap(string $rowID, string $blobId, ?Mail\RowIdParts $idParts=null) : ?string
	{
		$idParts ??= Mail::splitRowID($rowID);
		$acc_id = $idParts['profileID'];
		if (!$acc_id)
		{
			return null;
		}
		try
		{
			$raw = self::fetchBlobBytes($acc_id, $blobId, 'winmail.dat', 'application/ms-tnef');
			if ($raw === null)
			{
				return null;
			}
			$decoded = Mail::tnef_decoder($raw);
			if (!$decoded)
			{
				return null;
			}
			$recovered = JmapImap::recoverTnefHtmlBody($decoded);
			if ($recovered === $decoded)
			{
				return null;	// nothing to recover - same object returned unchanged
			}
			return JmapImap::structureToHtml($recovered);
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;	// fall back to the plain-text body rather than showing an error
		}
	}

	/**
	 * JMAP-native attachment listing for resolveAttachmentsBlock()'s general (non-winmail) case -
	 * backend-uniform, mirroring resolveWinmailJmap()'s shape exactly (splitRowID()/Account::read()/
	 * instanceof-check header, catch-and-return-null fall-through).
	 *
	 * @param string $rowID
	 * @param string|null $partID null: message itself; non-null: a nested message/rfc822 attachment's
	 *  OWN attachments - this method never resolves those itself (no Email/get id exists for a
	 *  sub-part), only passes a given $jmapAttachments through; without one it returns null and the
	 *  caller falls through to the classic path (ticket found live 2026-12-03, a nordenham.de
	 *  forward-as-attachment: that classic path needs a real IMAP sub-part structure fetch, which
	 *  timed out entirely for a large nested message against a real JMAP-native/Stalwart row - see
	 *  MailJmap.fetchAttachmentsMetadataForPart(), mail/js/jmap.ts, which supplies $jmapAttachments
	 *  via RFC 8621 Email/parse instead, the same way fetchBodyFromMessagePart() already fixed the
	 *  nested message's own BODY for the same report)
	 * @param bool $fetchEmbeddedImages true: also include inline/cid parts, matching
	 *  Mail::getMessageAttachments()'s parameter of the same name
	 * @param array|null $jmapAttachments RFC 8621 EmailBodyPart[] the CLIENT already fetched
	 *  itself (MailJmap.fetchAttachmentsMetadata()/fetchAttachmentsMetadataForPart(), mail/js/jmap.ts)
	 *  - when given, this method's own Email/get round trip (Stalwart) resp. structureGet()/
	 *  emailBodyFields() round trip (the local shim) is skipped entirely, going straight to
	 *  jmapAttachmentsToLegacy() / createAttachmentBlock() (doc/ai/projects/mail-compose-jmap-migration.md's
	 *  attachment-listing follow-up, 2026-09-02: the row list itself is already fetched client-side,
	 *  so the metadata for its attachments can be too - only createAttachmentBlock()'s Link::set_data()
	 *  download tokens genuinely need a PHP round trip). $uid/$mailbox are then left unresolved the
	 *  same way the Stalwart branch below already deliberately does, for the same reason (see its
	 *  own comment) - every attachment already carries its own blobId, so createAttachmentBlock()
	 *  never needs them.
	 * @return array|null null if not applicable/failed - caller falls through to
	 *  resolveAttachmentsBlock()
	 */
	public static function resolveAttachmentsJmap(string $rowID, ?string $partID=null, bool $fetchEmbeddedImages=false, ?array $jmapAttachments=null) : ?array
	{
		if ($partID !== null && $jmapAttachments === null)
		{
			return null;	// nested message/rfc822 attachments without client-fetched metadata - not implemented here
		}
		$idParts = Mail::splitRowID($rowID);
		$acc_id = $idParts['profileID'];
		if (!$acc_id)
		{
			return null;
		}

		try
		{
			if ($jmapAttachments !== null)
			{
				$attachments = $jmapAttachments;
				$uid = $mailbox = null;
			}
			else
			{
				$icServer = Mail\Account::read((int)$acc_id)->imapServer();
				$isStalwart = $icServer instanceof Mail\Imap\Jmap;

				if ($isStalwart)
				{
					if (empty($idParts['emailID']))
					{
						return null;
					}
					// a shared-account row (see Mail::decodeSharedMailboxId()'s own docblock) must be
					// fetched under its REAL owning accountId - a JMAP Email id is only unique WITHIN
					// its own account, so asking under the wrong one (this account's own, the default)
					// doesn't reliably fail, it can silently return a real, unrelated attachments list
					$sharedAccount = Mail::decodeSharedMailboxId($idParts['folderID'] ?? null);
					$attachments = $icServer->jmapClient()->emailGet($idParts['emailID'], ['attachments'], true,
						$sharedAccount['accountId'] ?? null)['attachments'] ?? [];
					// $uid/$mailbox deliberately left unresolved here - a Stalwart opaque-id row's
					// msgUID/folder cost a real IMAP EMAILID search (Mail\Imap\Jmap::emailId2uid()) to
					// resolve, and createAttachmentBlock() only actually needs them for its
					// classic-fallback branch (blobId missing) or dead/unused URL params - see there
					$uid = $mailbox = null;
				}
				else
				{
					// no such win for the local shim - it's real IMAP either way, so resolve normally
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
					$attachments = JmapImap::emailBodyFields($icServer, $mailbox, $uid, $structure)['attachments'];
				}
			}
			$legacy = self::jmapAttachmentsToLegacy($attachments, $fetchEmbeddedImages);
			return self::createAttachmentBlock($legacy, $rowID, $uid, $mailbox);
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;	// fall through to the classic path rather than showing an error
		}
	}

	/**
	 * Translate RFC 8621 EmailBodyPart shapes (Stalwart's real Email/get "attachments", or the local
	 * shim's JmapImap::emailBodyFields()) into the flat shape createAttachmentBlock() expects
	 */
	private static function jmapAttachmentsToLegacy(array $jmapAttachments, bool $fetchEmbeddedImages) : array
	{
		// RFC 3156 §4's PGP/MIME "Version: 1" control part is a structural marker of the message's
		// own multipart/encrypted wrapper, never a real user attachment - Mailvelope decrypts the
		// ciphertext (its own very next sibling; RFC 3156 mandates that exact 2-part order, nothing
		// else in between) entirely client-side (mailvelopeDisplay(), mail/js/app.ts), so both are
		// noise here. Matches the classic Api\Mail::getMessageAttachments()'s own identical skip
		// (api/src/Mail.php:5915) - found live 2026-09-08 showing as a stray "Unbekannt_Part1..."
		// row (partially covered by Mailvelope's own overlay) for a real-JMAP (Stalwart) account
		// specifically; this shared method covers the shim too, so both backends now agree. A real
		// OTHER attachment alongside an encrypted message (outside the multipart/encrypted wrapper
		// entirely - e.g. `multipart/mixed[multipart/encrypted[...], real_attachment]`) is left
		// untouched - only the pgp-encrypted marker part and its immediate next sibling are skipped,
		// wherever in the list they happen to fall.
		$skip = 0;
		$jmapAttachments = array_values(array_filter($jmapAttachments, function(array $attachment) use (&$skip)
		{
			if ($skip)
			{
				$skip--;
				return false;
			}
			if (($attachment['type'] ?? '') === 'application/pgp-encrypted')
			{
				$skip = 1;
				return false;
			}
			// RFC 1847 detached signature of a PGP/MIME `multipart/signed` message (MailJmap.
			// verifyPgpSignature(), mail/js/jmap.ts, already verifies this client-side) - never a
			// real user attachment, just noise here, same reasoning as pgp-encrypted's control
			// part above. Unlike that one, this is always a single, self-contained flat-list entry
			// (RFC 8621's own `attachments` convenience property already flattens the tree), not a
			// marker+next-sibling pair, and shows up the same way regardless of how deeply the
			// *signed content itself* is nested - confirmed against two real, differently-shaped
			// fixtures (2026-09-09): a plain Thunderbird self-signed mail
			// (`multipart/signed[multipart/mixed[text/plain], pgp-signature]` - one attachments
			// entry, the signature) and a signed-by-someone-else mail that also carries the
			// sender's own public key inline
			// (`multipart/signed[multipart/mixed[multipart/mixed[multipart/alternative[...],
			// pgp-keys]], pgp-signature]` - two attachments entries, pgp-keys then pgp-signature).
			// Only the signature itself is filtered here; the inline `application/pgp-keys` part is
			// left as a normal attachment (see doc/ai/projects/mail-pgp-signature-verification.md's
			// "Planned follow-up" - a later feature will let it be imported into the addressbook,
			// which needs it still reachable, not hidden).
			if (($attachment['type'] ?? '') === 'application/pgp-signature')
			{
				return false;
			}
			return true;
		}));

		$legacy = [];
		foreach ($jmapAttachments as $attachment)
		{
			if (!empty($attachment['cid']) && !$fetchEmbeddedImages && $attachment['disposition'] !== 'attachment')
			{
				continue;
			}
			$name = $attachment['name'] ?: '';
			if ($name === '')
			{
				// mirror Api\Mail::attachmentName()'s own message/rfc822 special-case default,
				// instead of the generic "Unknown_PartN" fallback, for a forwarded message with no
				// attachment filename of its own (ticket #129301 - common: many MUAs rely on the
				// Subject for display instead, not an explicit Content-Disposition filename)
				$ext = Api\MimeMagic::mime2ext($attachment['type'] ?? 'application/octet-stream');
				$name = (!empty($attachment['cid']) ? trim($attachment['cid'], '<>') :
					(($attachment['type'] ?? '') === 'message/rfc822' ? lang('forwarded message') :
						lang('unknown').'_Part'.$attachment['partId'])).($ext ? '.'.$ext : '');
			}
			$legacy[] = [
				'partID' => $attachment['partId'],
				'mimeType' => $attachment['type'] ?? 'application/octet-stream',
				'name' => $name,
				'size' => $attachment['size'] ?? 0,
				'cid' => $attachment['cid'] ?? null,
				'disposition' => $attachment['disposition'] ?? null,
				'blobId' => $attachment['blobId'] ?? null,
			];
		}
		return $legacy;
	}

	/**
	 * Byte-returning blob fetch, backend-uniform dispatch by blobId shape - opaque (Stalwart real
	 * JMAP Email.blobId, needs $icServer->jmapClient()->downloadBlob()) vs self-describing
	 * base64(mailbox):uid:partId (local shim, see JmapImap::bodyPartToJmap()/download() - empty
	 * partId means the whole raw message, not one part).
	 *
	 * $filename/$mimeType are only ever substituted into the Stalwart download URL (Mail\Jmap::
	 * downloadBlob()'s own docblock) - harmless, generic defaults for callers (fetchMessageBytesJmap(),
	 * the winmail resolver below) that don't have a real filename/mimetype to hand; createAttachmentBlock()
	 * passes the real ones through for a proper download filename.
	 *
	 * @param string $acc_id
	 * @param string $blobId
	 * @param string $filename
	 * @param string $mimeType
	 * @return ?string null on any failure - caller falls back to its classic fetch
	 */
	public static function fetchBlobBytes(string $acc_id, string $blobId, string $filename='blob', string $mimeType='application/octet-stream') : ?string
	{
		try
		{
			// A freshly local-uploaded attachment never yet sent as part of any message - the
			// shim's own "upload:<token>" staging marker (JmapImap::upload()/readUploadedBlob()) for
			// a temp file backing a just-uploaded JMAP-mode compose attachment. Missing here meant
			// switching such an attachment to a "download link" filemode before ever sending
			// silently dropped it - the mailboxB64:uid:partId parse fetchGenericBlobBytes() does
			// happily "succeeds" on "upload:<token>" too (mailboxB64="upload", uid=<token>), just
			// resolving to nothing real, caught below and treated as "gone", not "wrong shape".
			// Checked first, same as JmapImap::readUploadedBlob()'s own ordering - needs no server
			// connection at all, unlike every other branch here.
			if (str_starts_with($blobId, 'upload:'))
			{
				$path = JmapImap::uploadPath(substr($blobId, strlen('upload:')));
				return is_file($path) ? file_get_contents($path) : null;
			}
			// ticket #125641 follow-up: the 'smime:' scheme (JmapImap::smimeAttachments()) re-
			// decrypts server-side and is otherwise unrelated to the generic mailbox:uid:partId/
			// real-JMAP dispatch below - same special-case JmapImap::download() already has.
			if (str_starts_with($blobId, 'smime:'))
			{
				return JmapImap::smimeAttachmentBytes($blobId);
			}
			return JmapImap::fetchGenericBlobBytes($acc_id, $blobId, $filename, $mimeType);
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;	// fall through to the classic path rather than showing an error
		}
	}

	/**
	 * Most bytes fetchBlobRange() answers a single range request with
	 *
	 * A media player asks for "everything from position X" when the user seeks,
	 * but then only reads a small part of it before the next seek.
	 * Answering with a limited chunk keeps a seek cheap and the memory use bounded,
	 * the player requests the following chunk by itself when it plays on.
	 *
	 * The chunk is only passed on once it is completely fetched from the mail server,
	 * so its size is what the user waits for after a seek, on top of the fixed cost of a request.
	 * Measured in our hosting (mail server next to EGroupware): 0.4s until the first byte, then about 55 MB/s,
	 * ie. 0.55s for 8 MB and at most 6 requests for the biggest attachment a 64 MB mail can carry.
	 * A remote mail server delivering only 2 MB/s needs about 4s for such a chunk:
	 * lower the size, if seeking feels slow in such a setup.
	 */
	const RANGE_CHUNK = 8388608;

	/**
	 * Fetch only the part of an attachment a Range request header asks for, limited to RANGE_CHUNK bytes
	 *
	 * Only possible for a real JMAP account, whose server answers range requests on its blob download.
	 * Everything else (the local shim, a just uploaded or S/MIME decrypted attachment,
	 * a suffix or multi-range request) returns null and has to use fetchBlobBytes().
	 *
	 * @param string $acc_id
	 * @param string $blobId
	 * @param string $rangeHeader value of the Range request header, eg. "bytes=1000-" or "bytes=1000-1999"
	 * @param string $filename
	 * @param string $mimeType
	 * @return ?array{bytes: string, start: int, end: int, size: int} null to use fetchBlobBytes() instead
	 */
	public static function fetchBlobRange(string $acc_id, string $blobId, string $rangeHeader, string $filename='blob', string $mimeType='application/octet-stream') : ?array
	{
		if (!($range = self::limitRange($rangeHeader)) ||
			str_starts_with($blobId, 'upload:') || str_starts_with($blobId, 'smime:'))
		{
			return null;
		}
		try
		{
			$icServer = JmapImap::imapServer($acc_id);
			if (!($icServer instanceof Mail\Imap\Jmap))
			{
				return null;
			}
			return $icServer->jmapClient()->downloadBlobRange($blobId, $range[0], $range[1], $filename, $mimeType);
		}
		catch (\Throwable $e)
		{
			// also an unsatisfiable range: the regular path answers it correct
			return null;
		}
	}

	/**
	 * Limit a single-range Range request header to at most $max bytes
	 *
	 * @param string $rangeHeader eg. "bytes=1000-" or "bytes=1000-1999"
	 * @param int $max
	 * @return ?int[] [first byte, last byte] (both inclusive),
	 *  null for everything else, eg. a suffix range ("bytes=-500") or multiple ranges
	 */
	public static function limitRange(string $rangeHeader, int $max=self::RANGE_CHUNK) : ?array
	{
		if (!preg_match('/^bytes=(\d+)-(\d*)$/', trim($rangeHeader), $matches))
		{
			return null;
		}
		$start = (int)$matches[1];
		$end = $start + $max - 1;
		if ($matches[2] !== '')
		{
			if ((int)$matches[2] < $start) return null;
			$end = min($end, (int)$matches[2]);
		}
		return [$start, $end];
	}

	/**
	 * Parse JmapImap::tnefAttachments()'s own blobId-based "is_winmail" fingerprint
	 * ("blob:<winmail's own blobId>@<mimeId>") - shared by createAttachmentBlock() (building the
	 * mime_data download target) and MessageDisplayHandler::resolveAttachmentBytes() (the
	 * Ui.getAttachment menuaction behind an image/PDF/etc.'s own direct mime_url/linkView, a
	 * SEPARATE code path from mime_data - found live 2026-12-03, ralf: fixing mime_data alone still
	 * left clicking an unpacked image/view-url navigating straight to Ui.getAttachment with an
	 * empty $blobId, falling through to the same classic IMAP timeout).
	 *
	 * @param string|false|null $is_winmail
	 * @return ?array{blobId: string, mimeId: string} null if $is_winmail isn't this fingerprint
	 *  shape (a classic uid-based one, or none at all) - caller falls through to its own classic path
	 */
	public static function parseTnefBlobFingerprint($is_winmail) : ?array
	{
		if (!is_string($is_winmail) || !str_starts_with($is_winmail, 'blob:'))
		{
			return null;
		}
		[$blobId, $mimeId] = explode('@', substr($is_winmail, strlen('blob:')), 2);
		return ['blobId' => $blobId, 'mimeId' => $mimeId];
	}

	/**
	 * Re-fetch+re-decode a winmail.dat (TNEF) blob and extract one specific unpacked sub-file's raw
	 * bytes by its MIME id - the blobId-based counterpart of the classic Api\Mail::getAttachmentAccount()
	 * (an IMAP UID+folder fetch) that resolveWinmailJmap()'s own uid-based "is_winmail" fingerprint
	 * used to route EVERY unpacked file's download to, which never actually worked for a real-JMAP/
	 * Stalwart row's winmail.dat - see JmapImap::tnefAttachments()'s own docblock for the full story
	 * (found live 2026-12-03, ralf: clicking an unpacked file came back a broken/red-X image).
	 *
	 * Re-downloads+re-decodes the SAME winmail.dat blob resolveWinmailJmap() already did once for
	 * the listing - a real, accepted duplicate cost (same tradeoff resolveWinmailBodyJmap() already
	 * makes, see its own docblock), only paid once per actual download click, not per listing.
	 *
	 * @param string $acc_id
	 * @param string $winmailBlobId the winmail.dat attachment's own blobId
	 * @param string $mimeId the wanted sub-file's MIME id within the decoded TNEF (Horde_Mime_Part's
	 *  own getParts() key, as JmapImap::tnefAttachments() enumerates them)
	 * @return ?string null on any failure - Api\Link::set_data()'s caller treats this the same as
	 *  any other "attachment gone" case
	 */
	public static function fetchTnefSubfileBytes(string $acc_id, string $winmailBlobId, string $mimeId) : ?string
	{
		try
		{
			$raw = self::fetchBlobBytes($acc_id, $winmailBlobId, 'winmail.dat', 'application/ms-tnef');
			if ($raw === null)
			{
				return null;
			}
			$decoded = Mail::tnef_decoder($raw);
			if (!$decoded)
			{
				return null;
			}
			foreach ($decoded->getParts() as $part_mime_id => $part)
			{
				if ((string)$part_mime_id === $mimeId)
				{
					return $part->getContents();
				}
			}
			return null;
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * Most bytes fetchBlobRange() answers a single range request with
	 *
	 * A media player asks for "everything from position X" when the user seeks,
	 * but then only reads a small part of it before the next seek.
	 * Answering with a limited chunk keeps a seek cheap and the memory use bounded,
	 * the player requests the following chunk by itself when it plays on.
	 *
	 * The chunk is only passed on once it is completely fetched from the mail server,
	 * so its size is what the user waits for after a seek, on top of the fixed cost of a request.
	 * Measured in our hosting (mail server next to EGroupware): 0.4s until the first byte, then about 55 MB/s,
	 * ie. 0.55s for 8 MB and at most 6 requests for the biggest attachment a 64 MB mail can carry.
	 * A remote mail server delivering only 2 MB/s needs about 4s for such a chunk:
	 * lower the size, if seeking feels slow in such a setup.
	 */
	const RANGE_CHUNK = 8388608;

	/**
	 * Fetch only the part of an attachment a Range request header asks for, limited to RANGE_CHUNK bytes
	 *
	 * Only possible for a real JMAP account, whose server answers range requests on its blob download.
	 * Everything else (the local shim, a just uploaded or S/MIME decrypted attachment,
	 * a suffix or multi-range request) returns null and has to use fetchBlobBytes().
	 *
	 * @param string $acc_id
	 * @param string $blobId
	 * @param string $rangeHeader value of the Range request header, eg. "bytes=1000-" or "bytes=1000-1999"
	 * @param string $filename
	 * @param string $mimeType
	 * @return ?array{bytes: string, start: int, end: int, size: int} null to use fetchBlobBytes() instead
	 */
	public static function fetchBlobRange(string $acc_id, string $blobId, string $rangeHeader, string $filename='blob', string $mimeType='application/octet-stream') : ?array
	{
		if (!($range = self::limitRange($rangeHeader)) ||
			str_starts_with($blobId, 'upload:') || str_starts_with($blobId, 'smime:'))
		{
			return null;
		}
		try
		{
			$icServer = JmapImap::imapServer($acc_id);
			if (!($icServer instanceof Mail\Imap\Jmap))
			{
				return null;
			}
			return $icServer->jmapClient()->downloadBlobRange($blobId, $range[0], $range[1], $filename, $mimeType);
		}
		catch (\Throwable $e)
		{
			// also an unsatisfiable range: the regular path answers it correct
			return null;
		}
	}

	/**
	 * Limit a single-range Range request header to at most $max bytes
	 *
	 * @param string $rangeHeader eg. "bytes=1000-" or "bytes=1000-1999"
	 * @param int $max
	 * @return ?int[] [first byte, last byte] (both inclusive),
	 *  null for everything else, eg. a suffix range ("bytes=-500") or multiple ranges
	 */
	public static function limitRange(string $rangeHeader, int $max=self::RANGE_CHUNK) : ?array
	{
		if (!preg_match('/^bytes=(\d+)-(\d*)$/', trim($rangeHeader), $matches))
		{
			return null;
		}
		$start = (int)$matches[1];
		$end = $start + $max - 1;
		if ($matches[2] !== '')
		{
			if ((int)$matches[2] < $start) return null;
			$end = min($end, (int)$matches[2]);
		}
		return [$start, $end];
	}

	/**
	 * Byte-uploading counterpart of fetchBlobBytes() above, same backend-uniform dispatch by
	 * account type - groundwork for a planned S/MIME sign/encrypt-on-send endpoint (not built yet):
	 * turning a server-side-built signed/encrypted MIME entity into a real, independently-
	 * referenceable blobId the client could swap into Email/set's bodyStructure, same as any other
	 * attachment blob.
	 *
	 * @param string $acc_id
	 * @param string $bytes
	 * @param string $type mime-type
	 * @return ?string new blobId, or null on any failure
	 */
	public static function uploadBlobBytes(string $acc_id, string $bytes, string $type='application/octet-stream') : ?string
	{
		try
		{
			$icServer = JmapImap::imapServer($acc_id);
			if (!$icServer)
			{
				return null;
			}
			if ($icServer instanceof Mail\Imap\Jmap)
			{
				return $icServer->jmapClient()->uploadBlob($bytes, $type);
			}
			return JmapImap::uploadBytes($bytes, $type)['blobId'];
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * Resolve and fetch a message's WHOLE raw body via fetchBlobBytes() - Stalwart needs one
	 * Email/get(['blobId']) call first (opaque, server-assigned blobId); the local shim's blobId is
	 * self-describing and directly constructible (see JmapImap::download()).
	 *
	 * @param string $acc_id
	 * @param string $mailbox
	 * @param string $uid
	 * @param ?string $emailID Stalwart's opaque Email.id (Mail::splitRowID()'s 'emailID'), null for
	 *  local-shim rows
	 * @return ?string raw bytes, or null on any failure - caller falls back to its classic fetch
	 */
	public static function fetchMessageBytesJmap(string $acc_id, string $mailbox, string $uid, ?string $emailID) : ?string
	{
		try
		{
			$icServer = JmapImap::imapServer($acc_id);
			if (!$icServer)
			{
				return null;
			}
			if ($icServer instanceof Mail\Imap\Jmap)
			{
				if (!$emailID)
				{
					return null;
				}
				$blobId = $icServer->jmapClient()->emailGet($emailID, ['blobId'])['blobId'] ?? null;
			}
			else
			{
				$blobId = JmapImap::urlsafeB64Encode($mailbox).':'.$uid.':';
			}
			return $blobId ? self::fetchBlobBytes($acc_id, $blobId) : null;
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * JMAP-native subject fetch for download_zip()'s temp-folder path name - Stalwart only, same
	 * scoping as replaceMessageJmap(): the local shim is a thin IMAP wrapper, no protocol-level win
	 * possible there, so shim rows keep the classic Api\Mail::getMessageHeader() fetch.
	 *
	 * @param string $acc_id
	 * @param ?string $emailID Stalwart's opaque Email.id, null for local-shim rows (always fails
	 *  fast for those, caller falls back to the classic fetch)
	 * @return ?string null on any failure or non-Stalwart row
	 */
	public static function resolveSubjectJmap(string $acc_id, ?string $emailID) : ?string
	{
		if (!$emailID)
		{
			return null;
		}
		try
		{
			$icServer = JmapImap::imapServer($acc_id);
			if (!$icServer instanceof Mail\Imap\Jmap)
			{
				return null;
			}
			return $icServer->jmapClient()->emailGet($emailID, ['subject'])['subject'] ?? null;
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return null;
		}
	}

	/**
	 * JMAP-native transport for ajax_saveModifiedMessageSubject()'s "create the modified copy,
	 * delete the original" operation - Stalwart only. Real JMAP has no primitive for editing an
	 * existing message's headers in place (Email objects are immutable once stored), so the actual
	 * fetch-raw + edit-in-Api\Mailer logic stays unchanged (already correct, protocol-agnostic) -
	 * only the append (real IMAP APPEND) and delete-original (real IMAP STORE+EXPUNGE) transport
	 * swap to genuine Email/import + Email/set(destroy) where a real JMAP server exists.
	 *
	 * Deliberately NOT extended to the local IMAP shim: JmapShim is a thin wrapper that would just
	 * turn around and call the exact same Horde_Imap_Client_Socket::append()/store()+expunge()
	 * primitives Api\Mail::appendMessage()/deleteMessages() already call directly - no protocol-level
	 * win is possible there, only added indirection, so shim rows keep using the classic path.
	 *
	 * @param string $acc_id
	 * @param string $folder
	 * @param string $uid original message's uid, to be destroyed on success
	 * @param ?string $emailID Stalwart's opaque Email.id, null for local-shim rows (always fails
	 *  fast for those, caller falls back to the classic path)
	 * @param string $raw new (subject-edited) raw RFC822 bytes
	 * @return bool true on success
	 */
	public static function replaceMessageJmap(string $acc_id, string $folder, string $uid, ?string $emailID, string $raw) : bool
	{
		if (!$emailID)
		{
			return false;
		}
		try
		{
			$icServer = JmapImap::imapServer($acc_id);
			if (!$icServer instanceof Mail\Imap\Jmap)
			{
				return false;
			}
			$client = $icServer->jmapClient();
			$blobId = $client->uploadBlob($raw, 'message/rfc822');
			$client->emailImport($blobId, $folder, ['$seen' => true]);
			$client->emailDestroy([$emailID]);
			return true;
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			return false;
		}
	}

	/**
	 * JMAP-native attachment-bytes fetch for vfsSaveAttachments()/download_zip() - looks up the
	 * attachment's blobId via resolveAttachmentsJmap() (whole-message block, matched by partID) and
	 * fetches bytes via fetchBlobBytes() when found, else null so the caller falls back to its
	 * classic Api\Mail::getAttachment() real-IMAP FETCH.
	 *
	 * @param string $rowID message row id (no part/winmail/name suffix)
	 * @param string $partID
	 * @param string $acc_id
	 * @param array &$cache keyed by rowID, reused across multiple attachments of the same message
	 * @return array|null ['filename'=>string, 'attachment'=>string] or null
	 */
	public static function fetchAttachmentJmap(string $rowID, string $partID, string $acc_id, array &$cache) : ?array
	{
		$cache[$rowID] ??= (self::resolveAttachmentsJmap($rowID) ?: []);
		foreach ($cache[$rowID] as $jmapAttachment)
		{
			if ((string)($jmapAttachment['partID'] ?? '') === (string)$partID && !empty($jmapAttachment['blobId']))
			{
				$bytes = self::fetchBlobBytes($acc_id, $jmapAttachment['blobId']);
				return $bytes === null ? null : ['filename' => $jmapAttachment['filename'], 'attachment' => $bytes];
			}
		}
		return null;
	}

	/**
	 * Re-parse a raw From/To/Cc/Bcc header via Api\Mail::parseAddressList(), for a real JMAP
	 * server's (eg. Stalwart's) own address-list parsing to fall back to, on-demand, when its
	 * result looks broken - see Ui::ajax_parseAddressList()'s docblock for the full story.
	 *
	 * @param string $header raw (still RFC 2047-encoded, un-decoded) header value
	 * @return array
	 */
	public static function parseAddressList(string $header) : array
	{
		// generous but bounded - no legitimate address-list header gets anywhere near this,
		// just a defensive cap against a client sending something absurd
		return JmapImap::addressList(Mail::parseAddressList(substr($header, 0, 8000)));
	}
}
