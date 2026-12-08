<?php
/**
 * EGroupware Mail: message-action ajax handlers (save/MDN)
 *
 * @link https://www.egroupware.org
 * @package mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

namespace EGroupware\Mail\Ui;

use EGroupware\Api;
use EGroupware\Api\Mail;
use EGroupware\Api\Mail\AddressList;
use EGroupware\Api\Mail\CustomLabels;
use EGroupware\Api\Mail\FolderHelpers;
use Horde_Mime_Headers;
use EGroupware\Mail\Ui;

/**
 * Message-action ajax handlers, extracted from Ui - the full "Message action ajax handlers"
 * group from doc/ai/projects/mail-bo-decoupling.md except ajax_saveModifiedMessageSubject(), which
 * actually belongs with "Attachment/body-fetch ajax handlers" (it shares that group's
 * fetchMessageBytesJmap()/replaceMessageJmap(), see Mail\Ui\AttachmentJmap).
 *
 * Like ImportHandler, this takes the owning Ui as a constructor dependency rather than being
 * a zero-dependency class - see the "session dependency shape" note in mail-bo-decoupling.md.
 * flagMessages()/deleteMessages() call back into `Mail\Ui\FolderHandler::setFolderStatus()` (via
 * `$this->ui->folderHandler()`, package-default for the same reason as above), and the still-
 * `Ui`-static `generateRowID()`/`$delimiter` (the "Row-id helpers" group, deliberately left in
 * place - see mail-bo-decoupling.md). copyMessages() no longer tracks used folders server-side (the
 * JMAP fast path never reaches this code) - see mail/js/app.ts's rememberUsedFolder().
 *
 * emptySpam()/emptyTrash() (from Ui's `ajax_emptySpam`/`ajax_emptyTrash`) joined this group
 * later - see doc/ai/projects/mail-folder-tree-jmap.md's "Resolved" note: `app.ts`'s
 * `emptySpam()`/`emptyTrash()` already try a JMAP fast path (`MailJmap.purgeFolder()`)
 * first, so these are permanent classic-fallbacks, not folder-tree-migration-blocked code. They're
 * bulk message-clearing operations on a special folder (same domain as flagMessages()/
 * deleteMessages() above), not folder-tree code, hence living here rather than a new class.
 */
class MessageActionHandler
{
	private Ui $ui;

	public function __construct(Ui $ui)
	{
		$this->ui = $ui;
	}

	/**
	 * Save message on disk or filemanager, or display it in popup
	 *
	 * all params are passed as GET Parameters
	 */
	public function saveMessage() : void
	{
		$display = false;
		if (isset($_GET['id']))
		{
			$rowID = $_GET['id'];
		}
		if (isset($_GET['part']))
		{
			$partID = $_GET['part'];
		}
		if (isset($_GET['location']) && ($_GET['location'] == 'display' || $_GET['location'] == 'filemanager'))
		{
			$display = $_GET['location'];
		}

		$hA = Mail::splitRowID($rowID);
		// a JMAP row is fetched by its JMAP Email id: reading 'msgUID' would search IMAP for the
		// real UID, which on a JMAP-only account first waits out the IMAP timeout on the JMAP port
		$uid = $hA['is_jmap'] ? $hA['emailID'] : $hA['msgUID'];
		$mailbox = $hA['folder'];
		$icServerID = $hA['profileID'];
		$rememberServerID = $this->ui->mail_bo->profileID;
		if ($icServerID && $icServerID != $this->ui->mail_bo->profileID)
		{
			$this->ui->changeProfile($icServerID);
		}

		$this->ui->mail_bo->reopen($mailbox);

		$message = $this->ui->mail_bo->getMessageRawBody($uid, $partID, $mailbox, false, $hA['accountId'] ?? null);

		$this->ui->mail_bo->closeConnection();
		if ($rememberServerID != $this->ui->mail_bo->profileID)
		{
			$this->ui->changeProfile($rememberServerID);
		}

		$GLOBALS['egw']->session->commit_session();
		$headers = Horde_Mime_Headers::parseHeaders($message);
		$subject = str_replace('$$', '__', AddressList::decode_header($headers['SUBJECT']));
		if (!$display)
		{
			$subject = Mail::clean_subject_for_filename($subject);
			$mime = 'message/rfc822';
			Api\Header\Content::safe($message, $subject.".eml", $mime);
			echo $message;
		}
		else
		{
			$subject = Mail::clean_subject_for_filename($subject);
			$mime = 'text/html';
			$size = 0;
			Api\Header\Content::safe($message, $subject.".eml", $mime, $size, true, false);
			print '<pre>'.htmlspecialchars($message, ENT_NOQUOTES | ENT_SUBSTITUTE, 'utf-8').'</pre>';
		}
	}

	/**
	 * sendMDN
	 *
	 * @param array $_messageList list of UID's
	 */
	public function sendMDN($_messageList) : void
	{
		$uidA = Mail::splitRowID($_messageList['msg'][0]);
		if ($uidA['profileID'] && $uidA['profileID'] != $this->ui->mail_bo->profileID)
		{
			$this->ui->changeProfile($uidA['profileID']);
		}
		$folder = $uidA['folder']; // all messages in one set are supposed to be within the same folder
		$this->ui->mail_bo->sendMDN($uidA['msgUID'], $folder);
	}

	/**
	 * Status criteria of a "select all matching filter" request, for Mail::createIMAPFilter()
	 *
	 * Two independent criteria the list ANDs together: the status filter, plus the app-header
	 * flag filter (nextmatch's col_filter[flagFilter], see Ui::flagFilterOptions()) - which
	 * is where the 'flagged' status option moved to, so it has to reach the IMAP query from here.
	 *
	 * @param array $query activeFilters as sent by the client
	 * @return string[] zero, one or two status criteria
	 */
	private static function statusCriteria(array $query) : array
	{
		return array_values(array_filter([$query['filter'] ?? '', $query['col_filter']['flagFilter'] ?? '']));
	}

	/**
	 * flag messages as read, unread, flagged, ...
	 *
	 * @param string $_flag name of the flag
	 * @param array $_messageList list of UID's
	 * @param bool $_sendJsonResponse tell fuction to send the JsonResponse
	 */
	public function flagMessages($_flag, $_messageList, $_sendJsonResponse=true) : void
	{
		if (Mail::$debug)
		{
			error_log(__METHOD__."->".$_flag.':'.array2string($_messageList));
		}
		Api\Translation::add_app('mail');
		$alreadyFlagged = false;
		$flag2check = '';
		$filteredByFlag = false;
		$filter2toggle = $query = [];
		if ($_messageList == 'all' || !empty($_messageList['msg']))
		{
			if (isset($_messageList['all']) && $_messageList['all'])
			{
				// we have both messageIds AND allFlag folder information
				$uidA = Mail::splitRowID($_messageList['msg'][0]);
				if ($uidA['profileID'] && $uidA['profileID'] != $this->ui->mail_bo->profileID)
				{
					$this->ui->changeProfile($uidA['profileID']);
				}
				$folder = $uidA['folder']; // all messages in one set are supposed to be within the same folder
				//_messageList['msg'][0] was in form of {accountID}::{folderName}
				// so we need to correct $folder and $profileID
				if (!$folder && !$uidA['msg'] && $uidA['accountID'])
				{
					$folder = $uidA['accountID'];
				}
				$profileID = $uidA['profileID'];
				if (!$profileID && !$uidA['msg'] && $uidA['app'])
				{
					$profileID = $uidA['app'];
				}
				//end correction
				if (isset($_messageList['activeFilters']) && $_messageList['activeFilters'])
				{
					$query = $_messageList['activeFilters'];
					if (!empty($query['search']) || self::statusCriteria($query) || ($query['cat_id'] == 'bydate' && (!empty($query['startdate']) || !empty($query['enddate']))))
					{
						if (is_null(Mail::$supportsORinQuery) || !isset(Mail::$supportsORinQuery[$this->ui->mail_bo->profileID]))
						{
							Mail::$supportsORinQuery = Api\Cache::getCache(Api\Cache::INSTANCE, 'email', 'supportsORinQuery'.trim($GLOBALS['egw_info']['user']['account_id']), null, [], 60*60*10);
							if (!isset(Mail::$supportsORinQuery[$this->ui->mail_bo->profileID]))
							{
								Mail::$supportsORinQuery[$this->ui->mail_bo->profileID] = true;
							}
						}
						$cutoffdate = $cutoffdate2 = null;
						if ($query['startdate'])
						{
							$cutoffdate = Api\DateTime::to($query['startdate'], 'ts');//SINCE, enddate
						}
						if ($query['enddate'])
						{
							$cutoffdate2 = Api\DateTime::to($query['enddate'], 'ts');//BEFORE, startdate
						}
						$filter = [
							'filterName' => lang('subject'),
							'type' => ($query['cat_id'] ?: 'subject'),
							'string' => $query['search'],
							'status' => '',//this is a status change. status will be manipulated later on
						];
						if ($query['enddate'] || $query['startdate'])
						{
							$filter['range'] = "BETWEEN";
							if ($cutoffdate)
							{
								$filter[(empty($cutoffdate2) ? 'date' : 'since')] = date("d-M-Y", $cutoffdate);
								if (empty($cutoffdate2))
								{
									$filter['range'] = "SINCE";
								}
							}
							if ($cutoffdate2)
							{
								$filter[(empty($cutoffdate) ? 'date' : 'before')] = date("d-M-Y", $cutoffdate2);
								if (empty($cutoffdate))
								{
									$filter['range'] = "BEFORE";
								}
							}
						}
						$filter2toggle = $filter;
					}
					else
					{
						$filter = $filter2toggle = [];
					}
					// read and flagged can be toggled here for legacy non-JMAP callers
					// should be affected serverside. here.
					$messageList = $messageListForToggle = [];
					$flag2check = ($_flag == 'read' ? 'seen' : $_flag);
					$statusCriteria = self::statusCriteria($query);
					// is the list already filtered by the very flag we are toggling? then the
					// toggle has only one direction to go, see the elseif branch below
					$filteredByFlag = (bool)array_filter(
						$statusCriteria,
						static fn($criterion) => $criterion == $flag2check || stripos($criterion, $flag2check) !== false
					);
					if (in_array($_flag, ['read', 'flagged']) && !$filteredByFlag)
					{
						$filter2toggle['status'] = array_merge(['un'.$_flag], $statusCriteria);
						$reverse = 1;
						$rByUid = true;
						$_sRt = $this->ui->mail_bo->getSortedList($folder, $sort = 0, $reverse, $filter2toggle, $rByUid, false);
						$messageListForToggle = $_sRt['match']->ids;
						$filter['status'] = array_merge([$_flag], $statusCriteria);
						$reverse = 1;
						$rByUid = true;
						$_sR = $this->ui->mail_bo->getSortedList($folder, $sort = 0, $reverse, $filter, $rByUid, false);
						$messageList = $_sR['match']->ids;
						if (count($messageListForToggle) > 0)
						{
							$flag2set = strtolower($_flag);
							$this->ui->mail_bo->flagMessages($flag2set, $messageListForToggle, $folder);
						}
						if (count($messageList) > 0)
						{
							$flag2set = 'un'.$_flag;
							$this->ui->mail_bo->flagMessages($flag2set, $messageList, $folder);
						}
						$alreadyFlagged = true;
					}
					elseif (!empty($filter) &&
						(!in_array($_flag, ['read', 'flagged']) || $filteredByFlag))
					{
						if ($statusCriteria)
						{
							$filter['status'] = $statusCriteria;
							// since we toggle and we toggle by the filtered flag we must must change _flag
							$_flag = in_array('unseen', $statusCriteria) && $_flag == 'read' ? 'read' :
								(in_array('seen', $statusCriteria) && $_flag == 'read' ? 'unread' :
									(in_array($_flag, $statusCriteria) ? 'un'.$_flag : $_flag));
						}
						$rByUid = true;
						$reverse = 1;
						$_sR = $this->ui->mail_bo->getSortedList($folder, $sort = 0, $reverse, $filter, $rByUid, false);
						$messageList = $_sR['match']->ids;
						unset($_messageList['all']);
						$_messageList['msg'] = [];
					}
					else
					{
						$alreadyFlagged = true;
						$uidA = Mail::splitRowID($_messageList['msg'][0]);
						$folder = $uidA['folder']; // all messages in one set are supposed to be within the same folder
						$this->ui->mail_bo->flagMessages($_flag, 'all', $folder);
					}
				}
			}
			else
			{
				$uidA = Mail::splitRowID($_messageList['msg'][0]);
				if ($uidA['profileID'] && $uidA['profileID'] != $this->ui->mail_bo->profileID)
				{
					$this->ui->changeProfile($uidA['profileID']);
				}
				$folder = $uidA['folder']; // all messages in one set are supposed to be within the same folder
				// raw, un-resolved folderID (may carry Mail::SHARED_ACCOUNTS_ROOT_ID's encoding for
				// a mail:share-shared mailbox, unlike 'folder' above) - Mail::flagMessages() needs
				// this to find the real owning accountId, see its own docblock (ticket Nordenham/
				// irimod01, 2026-11-25: "Email/set update failed: {id:{type:notFound}}")
				$folderID = $uidA['folderID'];
			}
			if (!$alreadyFlagged)
			{
				foreach ($_messageList['msg'] as $rowID)
				{
					$hA = Mail::splitRowID($rowID);
					// a JMAP-only/Stalwart row's 'msgUID' only ever resolves via a real, genuinely
					// pointless raw IMAP EMAILID search (Imap\Jmap::splitRowID()'s own docblock) -
					// Mail::flagMessages()'s own jmapFlagMessages() fast path wants exactly the
					// opaque JMAP Email id anyway, so read that directly instead of paying for the
					// search (ticket #127361/#127441 follow-up, 2026-11-04 - Birgit: marking a
					// meeting invite "read" on open "ran into a timeout" before showing it)
					$messageList[] = $hA['is_jmap'] ? $hA['emailID'] : $hA['msgUID'];
				}
				$this->ui->mail_bo->flagMessages(
					$_flag,
					((isset($_messageList['all']) && $_messageList['all']) ? 'all' : $messageList),
					$folder,
					$folderID ?? null
				);
			}
		}

		if ($_sendJsonResponse)
		{
			$flag = [
				'label1' => 'important',
				'label2' => 'job',
				'label3' => 'personal',
				'label4' => 'to do',
				'label5' => 'later',
				'customFlag1' => 'red',
				'customFlag2' => 'orange',
				'customFlag3' => 'green',
				'customFlag4' => 'blue',
				'customFlag5' => 'purple',
			];
			foreach (CustomLabels::getCustomLabels() as $id => $customLabel)
			{
				$flag[$id] = $customLabel['name'];
			}
			$response = Api\Json\Response::get();
			if (isset($_messageList['msg']) && $_messageList['popup'])
			{
				$response->call('egw.refresh', lang('flagged %1 messages as %2 in %3', $_messageList['msg'], lang(($flag[$_flag] ?: $_flag)), lang($folder)), 'mail', $_messageList['msg'], 'update');
			}
			elseif ((isset($_messageList['all']) && $_messageList['all']) || $filteredByFlag)
			{
				$this->ui->folderHandler()->setFolderStatus([$profileID."::".$folder], true);
				$response->call('egw.refresh', lang('flagged %1 messages as %2 in %3', (isset($_messageList['all']) && $_messageList['all'] ? lang('all') : count($_messageList['msg'])), lang(($flag[$_flag] ?: $_flag)), lang($folder)), 'mail');
			}
			else
			{
				$response->call(
					'egw.refresh',
					lang('flagged %1 messages as %2 in %3', (isset($_messageList['all']) && $_messageList['all'] ? lang('all') : count($_messageList['msg'])), lang(($flag[$_flag] ?: $_flag)), lang($folder)),
					'mail',
					$_messageList['msg'],
					'update-in-place'
				);
			}
		}
	}

	/**
	 * delete messages
	 *
	 * @param array $_messageList list of UID's
	 * @param string $_forceDeleteMethod - method of deletion to be enforced
	 */
	public function deleteMessages($_messageList, $_forceDeleteMethod=null) : void
	{
		$error = null;
		if ($_messageList == 'all' || !empty($_messageList['msg']))
		{
			if (isset($_messageList['all']) && $_messageList['all'])
			{
				// we have both messageIds AND allFlag folder information
				$uidA = Mail::splitRowID($_messageList['msg'][0]);
				if ($uidA['profileID'] && $uidA['profileID'] != $this->ui->mail_bo->profileID)
				{
					$this->ui->changeProfile($uidA['profileID']);
				}
				$folder = $uidA['folder']; // all messages in one set are supposed to be within the same folder
				if (isset($_messageList['activeFilters']) && $_messageList['activeFilters'])
				{
					$query = $_messageList['activeFilters'];
					if (!empty($query['search']) || self::statusCriteria($query) || ($query['cat_id'] == 'bydate' && (!empty($query['startdate']) || !empty($query['enddate']))))
					{
						if (is_null(Mail::$supportsORinQuery) || !isset(Mail::$supportsORinQuery[$this->ui->mail_bo->profileID]))
						{
							Mail::$supportsORinQuery = Api\Cache::getCache(Api\Cache::INSTANCE, 'email', 'supportsORinQuery'.trim($GLOBALS['egw_info']['user']['account_id']), null, [], 60*60*10);
							if (!isset(Mail::$supportsORinQuery[$this->ui->mail_bo->profileID]))
							{
								Mail::$supportsORinQuery[$this->ui->mail_bo->profileID] = true;
							}
						}
						$cutoffdate = $cutoffdate2 = null;
						if ($query['startdate'])
						{
							$cutoffdate = Api\DateTime::to($query['startdate'], 'ts');//SINCE, enddate
						}
						if ($query['enddate'])
						{
							$cutoffdate2 = Api\DateTime::to($query['enddate'], 'ts');//BEFORE, startdate
						}
						$filter = [
							'filterName' => lang('subject'),
							'type' => $query['cat_id'] ?: 'subject',
							'string' => $query['search'],
							'status' => self::statusCriteria($query),
						];
						if ($query['enddate'] || $query['startdate'])
						{
							$filter['range'] = "BETWEEN";
							if ($cutoffdate)
							{
								$filter[(empty($cutoffdate2) ? 'date' : 'since')] = date("d-M-Y", $cutoffdate);
								if (empty($cutoffdate2))
								{
									$filter['range'] = "SINCE";
								}
							}
							if ($cutoffdate2)
							{
								$filter[(empty($cutoffdate) ? 'date' : 'before')] = date("d-M-Y", $cutoffdate2);
								if (empty($cutoffdate))
								{
									$filter['range'] = "BEFORE";
								}
							}
						}
					}
					else
					{
						$filter = [];
					}
					$reverse = 1;
					$rByUid = true;
					$_sR = $this->ui->mail_bo->getSortedList($folder, $sort = 0, $reverse, $filter, $rByUid, false);
					$messageList = $_sR['match']->ids;
				}
				else
				{
					$messageList = 'all';
				}
				try
				{
					$this->ui->mail_bo->deleteMessages(($messageList == 'all' ? 'all' : $messageList), $folder, (empty($_forceDeleteMethod) ? 'no' : $_forceDeleteMethod));
				}
				catch (Api\Exception $e)
				{
					$error = str_replace('"', "'", $e->getMessage());
				}
			}
			else
			{
				$uidA = Mail::splitRowID($_messageList['msg'][0]);
				if ($uidA['profileID'] && $uidA['profileID'] != $this->ui->mail_bo->profileID)
				{
					$this->ui->changeProfile($uidA['profileID']);
				}
				$folder = $uidA['folder']; // all messages in one set are supposed to be within the same folder
				// raw, un-resolved folderID (may carry Mail::SHARED_ACCOUNTS_ROOT_ID's encoding for
				// a mail:share-shared mailbox, unlike 'folder' above) - Mail::deleteMessages() needs
				// this to find the real owning accountId, see its own docblock
				$folderID = $uidA['folderID'];
				foreach ($_messageList['msg'] as $rowID)
				{
					$hA = Mail::splitRowID($rowID);
					$messageList[] = $hA['msgUID'];
				}
				try
				{
					$this->ui->mail_bo->deleteMessages($messageList, $folder, (empty($_forceDeleteMethod) ? 'no' : $_forceDeleteMethod), $folderID);
				}
				catch (Api\Exception $e)
				{
					$error = str_replace('"', "'", $e->getMessage());
				}
			}
			$response = Api\Json\Response::get();
			if (empty($error))
			{
				$this->ui->folderHandler()->setFolderStatus([$uidA['profileID']."::".$folder], true);
				$response->call('app.mail.deleteMessagesShowResult', ['egw_message' => '', 'msg' => $_messageList['msg']]);
			}
			else
			{
				$error = str_replace('\n', "\n", lang('mailserver reported:\n%1 \ndo you want to proceed by deleting the selected messages immediately (click ok)?\nif not, please try to empty your trashfolder before continuing. (click cancel)', $error));
				$response->call('app.mail.retryForcedDelete', ['response' => $error, 'messageList' => $_messageList]);
			}
		}
	}

	/**
	 * copy messages
	 *
	 * @param array $_folderName target folder
	 * @param array $_messageList list of UID's
	 * @param string $_copyOrMove method to use copy or move allowed
	 * @param string $_move2ArchiveMarker marker to indicate if a move 2 archive was triggered
	 * @param boolean $_return if true the function will return the result instead of
	 * responding to client
	 * @return string|void
	 */
	public function copyMessages($_folderName, $_messageList, $_copyOrMove='copy', $_move2ArchiveMarker='_', $_return=false)
	{
		Api\Translation::add_app('mail');
		$folderName = FolderHelpers::decodeEntityFolderName($_folderName);
		// only copy or move are supported as method
		if (!($_copyOrMove == 'copy' || $_copyOrMove == 'move'))
		{
			$_copyOrMove = 'copy';
		}
		[$targetProfileID, $targetFolder] = explode(Ui::$delimiter, $folderName, 2);
		// check if move2archive was called with the correct archiveFolder
		$archiveFolder = $this->ui->mail_bo->getArchiveFolder();
		if ($_move2ArchiveMarker == '2' && $targetFolder != $archiveFolder)
		{
			$targetProfileID = $this->ui->mail_bo->profileID;
			$targetFolder = $archiveFolder;
		}
		$filtered = false;
		if ($_messageList == 'all' || !empty($_messageList['msg']))
		{
			$error = false;
			if (isset($_messageList['all']) && $_messageList['all'])
			{
				// we have both messageIds AND allFlag folder information
				$uidA = Mail::splitRowID($_messageList['msg'][0]);
				$folder = $uidA['folder']; // all messages in one set are supposed to be within the same folder
				$sourceProfileID = $uidA['profileID'];
				if (isset($_messageList['activeFilters']) && $_messageList['activeFilters'])
				{
					$query = $_messageList['activeFilters'];
					if (!empty($query['search']) || self::statusCriteria($query) || ($query['cat_id'] == 'bydate' && (!empty($query['startdate']) || !empty($query['enddate']))))
					{
						if (is_null(Mail::$supportsORinQuery) || !isset(Mail::$supportsORinQuery[$this->ui->mail_bo->profileID]))
						{
							Mail::$supportsORinQuery = Api\Cache::getCache(Api\Cache::INSTANCE, 'email', 'supportsORinQuery'.trim($GLOBALS['egw_info']['user']['account_id']), null, [], 60*60*10);
							if (!isset(Mail::$supportsORinQuery[$this->ui->mail_bo->profileID]))
							{
								Mail::$supportsORinQuery[$this->ui->mail_bo->profileID] = true;
							}
						}
						$filtered = true;
						$cutoffdate = $cutoffdate2 = null;
						if ($query['startdate'])
						{
							$cutoffdate = Api\DateTime::to($query['startdate'], 'ts');//SINCE, enddate
						}
						if ($query['enddate'])
						{
							$cutoffdate2 = Api\DateTime::to($query['enddate'], 'ts');//BEFORE, startdate
						}
						$filter = [
							'filterName' => lang('subject'),
							'type' => ($query['cat_id'] ?: 'subject'),
							'string' => $query['search'],
							'status' => self::statusCriteria($query) ?: 'any',
						];
						if ($query['enddate'] || $query['startdate'])
						{
							$filter['range'] = "BETWEEN";
							if ($cutoffdate)
							{
								$filter[(empty($cutoffdate2) ? 'date' : 'since')] = date("d-M-Y", $cutoffdate);
								if (empty($cutoffdate2))
								{
									$filter['range'] = "SINCE";
								}
							}
							if ($cutoffdate2)
							{
								$filter[(empty($cutoffdate) ? 'date' : 'before')] = date("d-M-Y", $cutoffdate2);
								if (empty($cutoffdate))
								{
									$filter['range'] = "BEFORE";
								}
							}
						}
					}
					else
					{
						$filter = [];
					}
					$reverse = 1;
					$rByUid = true;
					$_sR = $this->ui->mail_bo->getSortedList($folder, $sort = 0, $reverse, $filter, $rByUid, false);
					$messageList = $_sR['match']->ids;
					foreach ($messageList as $uID)
					{
						if ($_copyOrMove == 'move')
						{
							$messageListForRefresh[] = Ui::generateRowID($sourceProfileID, $folderName, $uID, $_prependApp = false);
						}
					}
				}
				else
				{
					$messageList = 'all';
				}
				try
				{
					$this->ui->mail_bo->moveMessages($targetFolder, $messageList, ($_copyOrMove == 'copy' ? false : true), $folder, false, $sourceProfileID, ($targetProfileID != $sourceProfileID ? $targetProfileID : null));
				}
				catch (Api\Exception $e)
				{
					$error = str_replace('"', "'", $e->getMessage());
				}
			}
			else
			{
				$messageList = [];
				while (count($_messageList['msg']) > 0)
				{
					$uidA = Mail::splitRowID($_messageList['msg'][0]);
					$folder = $uidA['folder']; // all messages in one set are supposed to be within the same folder
					$sourceProfileID = $uidA['profileID'];
					$moveList = [];
					foreach ($_messageList['msg'] as $rowID)
					{
						$hA = Mail::splitRowID($rowID);

						// If folder changes, stop and move what we've got
						if ($hA['folder'] != $folder)
						{
							break;
						}

						array_shift($_messageList['msg']);
						$messageList[] = $hA['msgUID'];
						$moveList[] = $hA['msgUID'];
						if ($_copyOrMove == 'move')
						{
							$helpvar = explode(Ui::$delimiter, $rowID);
							array_shift($helpvar);
							$messageListForRefresh[] = implode(Ui::$delimiter, $helpvar);
						}
					}
					try
					{
						$this->ui->mail_bo->moveMessages($targetFolder, $moveList, ($_copyOrMove == 'copy' ? false : true), $folder, false, $sourceProfileID, ($targetProfileID != $sourceProfileID ? $targetProfileID : null));
					}
					catch (Api\Exception $e)
					{
						$error = str_replace('"', "'", $e->getMessage());
					}
				}
			}

			$response = Api\Json\Response::get();
			if ($error)
			{
				if ($_return)
				{
					return $error;
				}
				$response->call('egw.message', $error, "error");
			}
			else
			{
				if ($_copyOrMove == 'copy')
				{
					$msg = lang('copied %1 message(s) from %2 to %3', ($messageList == 'all' || $_messageList['all'] ? ($filtered ? lang('all filtered') : lang('all')) : count($messageList)), lang($folder), lang($targetFolder));
					if ($_return)
					{
						return $msg;
					}
					$response->call('egw.message', $msg);
				}
				else
				{
					$msg = lang('moved %1 message(s) from %2 to %3', ($messageList == 'all' || $_messageList['all'] ? ($filtered ? lang('all filtered') : lang('all')) : count($messageList)), lang($folder), lang($targetFolder));
					if ($_return)
					{
						return $msg;
					}
					foreach ($messageListForRefresh as $mail_id)
					{
						$response->call('egw.refresh', '', 'mail', $mail_id, 'delete');
					}
					$response->message($msg, 'success');
				}
			}
		}
	}

	/**
	 * Empty spam/junk folder
	 *
	 * @param string $icServerID id of the server to empty its junkFolder
	 * @param string $selectedFolder seleted(active) folder by nm filter
	 * @param ?string $clickedFolder (ticket #128801) the folder actually right-clicked in the
	 *  tree, when available (mail/js/app.ts's emptySpam()) - when it's under a shared/delegated
	 *  account's own namespace (not the logged-in user's personal one), resolves THAT account's
	 *  own Junk folder (resolveSharedSpecialUseFolder()) instead of always using this profile's
	 *  own configured junk folder - previously ignored entirely, so this action silently purged
	 *  the viewer's personal junk folder regardless of which account's tree branch it was invoked
	 *  from
	 * @return nothing
	 */
	public function emptySpam($icServerID, $selectedFolder, $clickedFolder=null)
	{
		Api\Translation::add_app('mail');
		$response = Api\Json\Response::get();
		$rememberServerID = $this->ui->mail_bo->profileID;
		if ($icServerID && $icServerID != $this->ui->mail_bo->profileID)
		{
			$this->ui->changeProfile($icServerID);
		}
		$junkFolder = ($clickedFolder ? $this->ui->mail_bo->resolveSharedSpecialUseFolder($clickedFolder, '\\Junk') : null)
			?? $this->ui->mail_bo->getJunkFolder();
		if(!empty($junkFolder)) {
			if ($selectedFolder == $icServerID.Ui::$delimiter.$junkFolder)
			{
				// Lock the tree if the active folder is junk folder
				$response->call('app.mail.lockTree');
			}
			$this->ui->mail_bo->deleteMessages('all',$junkFolder,'remove_immediately');
			$fStatus = array(
				$icServerID.Ui::$delimiter.$junkFolder => 0
			);
			//Call to reset folder status counter, after junkFolder triggered not from Junk folder
			//-as we don't have junk folder specific information available on client-side we need to deal with it on server
			$response->call('app.mail.setFolderStatus',$fStatus);
		}
		if ($rememberServerID != $this->ui->mail_bo->profileID)
		{
			$oldFolderInfo = $this->ui->mail_bo->getFolderStatus($junkFolder,false,false,false);
			$response->call('egw.message',lang('empty junk'));
			$response->call('app.mail.reloadNode',array($icServerID.Ui::$delimiter.$junkFolder=>$oldFolderInfo['shortDisplayName']));
			$this->ui->changeProfile($rememberServerID);
		}
		else if ($selectedFolder == $icServerID.Ui::$delimiter.$junkFolder)
		{
			$response->call('egw.refresh',lang('empty junk'),'mail');
		}
	}

	/**
	 * Empty trash folder
	 *
	 * @param string $icServerID id of the server to empty its trashFolder
	 * @param string $selectedFolder seleted(active) folder by nm filter
	 * @param ?string $clickedFolder (ticket #128801) see emptySpam()'s own docblock - identical
	 *  reasoning, for Trash instead of Junk
	 * @return nothing
	 */
	public function emptyTrash($icServerID, $selectedFolder, $clickedFolder=null)
	{
		Api\Translation::add_app('mail');
		$response = Api\Json\Response::get();
		$rememberServerID = $this->ui->mail_bo->profileID;
		if ($icServerID && $icServerID != $this->ui->mail_bo->profileID)
		{
			$this->ui->changeProfile($icServerID);
		}
		$trashFolder = ($clickedFolder ? $this->ui->mail_bo->resolveSharedSpecialUseFolder($clickedFolder, '\\Trash') : null)
			?? $this->ui->mail_bo->getTrashFolder();
		if(!empty($trashFolder)) {
			if ($selectedFolder == $icServerID.Ui::$delimiter.$trashFolder)
			{
				// Lock the tree if the active folder is Trash folder
				$response->call('app.mail.lockTree');
			}
			$this->ui->mail_bo->compressFolder($trashFolder);
			$fStatus = array(
				$icServerID.Ui::$delimiter.$trashFolder => 0
			);
			//Call to reset folder status counter, after emptyTrash triggered not from Trash folder
			//-as we don't have trash folder specific information available on client-side we need to deal with it on server
			$response->call('app.mail.setFolderStatus',$fStatus);
		}
		if ($rememberServerID != $this->ui->mail_bo->profileID)
		{
			$oldFolderInfo = $this->ui->mail_bo->getFolderStatus($trashFolder,false,false,false);
			$response->call('egw.message',lang('empty trash'));
			$response->call('app.mail.reloadNode',array($icServerID.Ui::$delimiter.$trashFolder=>$oldFolderInfo['shortDisplayName']));
			$this->ui->changeProfile($rememberServerID);
		}
		else if ($selectedFolder == $icServerID.Ui::$delimiter.$trashFolder)
		{
			$response->call('egw.refresh',lang('empty trash'),'mail');
		}
	}
}
