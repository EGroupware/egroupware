<?php
/**
 * EGroupware - Mail Folder ACL- interface class
 *
 * @link http://www.egroupware.org
 * @package mail
 * @author Hadi Nategh [hn@egroupware.org]
 * @copyright (c) 2013-16 by EGroupware GmbH <info-AT-egroupware.org>
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @version $Id$
 */

/*
 * Reference: RFC 4314 DOCUMENTATION - RIGHTS (https://tools.ietf.org/html/rfc4314)
 *
 * Standard Rights:
 *
 * The currently defined standard rights are (note that the list below
 * doesn't list all commands that use a particular right):
 *
 * l - lookup (mailbox is visible to LIST/LSUB commands, SUBSCRIBE mailbox)
 * r - read (SELECT the mailbox, perform STATUS)
 * s - keep seen/unseen information across sessions (set or clear \SEEN flag
 *     via STORE, also set \SEEN during APPEND/COPY/ FETCH BODY[...])
 * w - write (set or clear flags other than \SEEN and \DELETED via
 *     STORE, also set them during APPEND/COPY)
 * i - insert (perform APPEND, COPY into mailbox)
 * p - post (send mail to submission address for mailbox,
 *     not enforced by IMAP4 itself)
 * k - create mailboxes (CREATE new sub-mailboxes in any
 *     implementation-defined hierarchy, parent mailbox for the new
 *     mailbox name in RENAME)
 * x - delete mailbox (DELETE mailbox, old mailbox name in RENAME)
 * t - delete messages (set or clear \DELETED flag via STORE, set
 *     \DELETED flag during APPEND/COPY)
 * e - perform EXPUNGE and expunge as a part of CLOSE
 * a - administer (perform SETACL/DELETEACL/GETACL/LISTRIGHTS)
 *
 *
 *
 * Obsolete Rights:
 *
 * Due to ambiguity in RFC 2086, some existing RFC 2086 server
 * implementations use the "c" right to control the DELETE command.
 * Others chose to use the "d" right to control the DELETE command.  For
 * the former group, let's define the "create" right as union of the "k"
 * and "x" rights, and the "delete" right as union of the "e" and "t"
 * rights.  For the latter group, let's define the "create" rights as a
 * synonym to the "k" right, and the "delete" right as union of the "e",
 * "t", and "x" rights.
 * For compatibility with RFC 2086, this section defines two virtual
 * rights "d" and "c".
 * If a client includes the "d" right in a rights list, then it MUST be
 * treated as if the client had included every member of the "delete"
 * right.  (It is not an error for a client to specify both the "d"
 * right and one or more members of the "delete" right, but the effect
 * is no different than if just the "d" right or all members of the
 * "delete" right had been specified.)
 *
 */


use EGroupware\Api;
use EGroupware\Api\Framework;
use EGroupware\Api\Etemplate;
use EGroupware\Api\Mail;

class mail_acl
{
	/**
	 * Methods callable via menuaction
	 *
	 * @var array
	 */
	var $public_functions = array(
		'edit'	=> True,
		'ajax_setACL' => True,
		'ajax_deleteACL' => True,
		'ajax_groupAclUsable' => True,
		'ajax_setGroupAclMode' => True,
	);

	/**
	 * static used define abbreviations for common access rights
	 *
	 * @array
	 *
	 */
	var $aclRightsAbbrvs = array(
		'lrs'		=> array('label'=>'readable','title'=>'Allows a user to read the contents of the mailbox.'),
		'lprs'		=> array('label'=>'post','title'=>'Allows a user to read the mailbox and post to it through the delivery system by sending mail to the submission address of the mailbox.'),
		'ilprs'		=> array('label'=>'append','title'=>'Allows a user to read the mailbox and append messages to it, either via IMAP or through the delivery system.'),
		'ilprsw'	=> array('label'=>'write','title'=>'Allows a user to read and write the maibox, post to it, append messages to it.'),
		'eilprswtk'	=> array('label'=>'write & delete','title'=>'Allows a user to read, write and create folders and mails, post to it, append messages to it and delete messages.'),
		'aeiklprstwx'=> array('label'=>'all','title'=>'The user has all possible rights on the mailbox. This is usually granted to users only on the mailboxes they own.'),
		'custom'	=> array('label'=>'custom','title'=>'User defined combination of rights for the ACL'),
	);

	/**
	 * imap object instantiated in constructor for account to edit
	 *
	 * @var Mail\Imap
	 */
	var $imap;

	/**
	 *
	 * @var mail_account
	 */
	var $current_account;

	/**
	 * $aclRightsAbbrvs, adjusted for a server that ties 's' (Seen) and 'w' (Write) together
	 * (see $seenWriteTied in edit()): every abbreviation containing 's' without 'w' has 's'
	 * stripped (same label) - granting "Seen" there silently grants "Write" too, so a preset
	 * that implies one without the other no longer describes what actually happens. Presets
	 * that already pair 's' with 'w' (eg. 'ilprsw') are returned unchanged.
	 *
	 * Also adds a new 'lrsw' ("read & write") preset right after 'lr' ("readable") - this exact
	 * combination (Lookup+Read+the combined Seen/Write checkbox, no insert/post) has no
	 * equivalent in the untied list at all: the narrowest untied preset that includes 'w'
	 * ('ilprsw') already bundles insert+post too, so "just upgrade read-only to read-write" has
	 * always fallen through to "custom" - but pre-tie that combination was rare (checking 's'
	 * alone, ie. plain "readable", was the common case). Post-tie, checking the single combined
	 * checkbox IS that upgrade, making it the single most common action a tied server's dialog
	 * needs to label - leaving it unlabeled would make the dialog look broken.
	 *
	 * @return array same shape as $aclRightsAbbrvs
	 */
	protected function tiedAclRightsAbbrvs() : array
	{
		$abbrvs = [];
		foreach ($this->aclRightsAbbrvs as $abbrv => $def)
		{
			if ($abbrv !== 'custom' && strpos($abbrv, 's') !== false && strpos($abbrv, 'w') === false)
			{
				$abbrv = str_replace('s', '', $abbrv);
			}
			$abbrvs[$abbrv] = $def;
			if ($abbrv === 'lr')
			{
				$abbrvs['lrsw'] = ['label' => 'read & write',
					'title' => 'Allows a user to read and write the mailbox (this server ties keeping seen/unseen information to write access).'];
			}
		}
		return $abbrvs;
	}

	/**
	 * Edit folder ACLs of account(s)
	 *
	 * @param ?array $content = null
	 * @param string $msg = ''
	 *
	 */
	function edit(?array $content=null ,$msg='')
	{
		$tmpl = new Etemplate('mail.acl');
		if (!is_array($content))
		{
			$acc_id = $_GET['acc_id'] ?? $GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID'];
			if (isset($_GET['account_id']) && !isset($GLOBALS['egw_info']['user']['apps']['admin']))
			{
				Framework::window_close(lang('Permission denied'));
			}
			$account_id = $_GET['account_id'];
		}
		else
		{
			$acc_id = $content['acc_id'];
			$account_id = $content['account_id'];
		}
		$account = Mail\Account::read($acc_id, $account_id);
		$this->imap = $account->imapServer(isset($account_id) ? (int)$account_id : false);
		$isJmap = is_a($this->imap, Mail\Imap\Jmap::class) && $this->imap->mailShareSupported();
		// Stalwart ties IMAP ACL rights 's' (Seen) and 'w' (Write) into one right - granting
		// either one grants both (confirmed by Stalwart upstream, see
		// project_mail_jmap_acl_sharing_status memory). Any preset abbreviation that bundles 's'
		// without 'w' is misleading there, so both the presets and the new-row default below
		// drop 's' from them when this is the case.
		$seenWriteTied = $isJmap && $this->imap->seenWriteTied();
		$aclRightsAbbrvs = $seenWriteTied ? $this->tiedAclRightsAbbrvs() : $this->aclRightsAbbrvs;

		$mailbox = $_GET['mailbox']? base64_decode($_GET['mailbox']): self::_extract_mailbox($content['mailbox'], $acc_id);
		if (empty($mailbox))
		{
			$mailbox = $this->imap->isAdminConnection ? $this->imap->getUserMailboxString($account_id) : 'INBOX';
		}
		if (!$this->imap->isAdminConnection)
		{
			$tmpl->setElementAttribute('mailbox', 'searchOptions', array('mailaccount' => $acc_id, 'noPrefixId' => true));
		}
		else
		{
			$tmpl->setElementAttribute('mailbox', 'searchUrl', '');
			//Todo: Implement autocomplete_url function with admin stuffs consideration
		}
		// Unset the content if folder is changed, in order to read acl rights for new selected folder
		if (!is_array($content['button']) && self::_extract_mailbox($content['mailbox'], $acc_id) && !is_array($content['grid']['delete'])) unset($content);

		if (!is_array($content))
		{
			// must exist even when $mailbox/$acls end up empty (eg. a JMAP-backed folder with no
			// shareWith entries at all - unlike classic IMAP GETACL, which typically includes at
			// least the owner's own entry) - array_push()/count() below require an array
			$content['grid'] = [];
			$n = 1;
			if (!empty($mailbox))
			{
				$content['mailbox'] = $mailbox;
				if (($acls = $this->retrieve_acl($mailbox, $msg)) === false)
				{
					Api\Framework::window_close($msg);
				}
				foreach ($acls as $key => $acl)
				{
					$rights = [];
					foreach ($acl->getIterator() as $right)
					{
						$content['grid'][$n]['acl_'. $right] = true;
						$rights[] = $right;
					}
					$virtual = $acl->getString(Horde_Imap_Client_Data_Acl::RFC_2086);
					foreach(['c', 'd'] as $right)
					{
						if (strpos($virtual, $right) !== false)
						{
							$content['grid'][$n]['acl_'. $right] = true;
						}
					}

					sort($rights);
					$acl_abbrvs = implode('',$rights);

					if (array_key_exists($acl_abbrvs, $aclRightsAbbrvs))
					{
						$content['grid'][$n]['acl'] = $acl_abbrvs;
					}
					else
					{
						$content['grid'][$n]['acl'] = 'custom';
					}
					if (($user = $this->imap->getMailBoxAccountId($key)))
					{
						$content['grid'][$n++]['acc_id'] = $user;
					}
					else
					{
						$content['grid'][$n++]['acc_id'] = $key;
					}
				}
				//error_log(__METHOD__."() acl=".array2string($acl).' --> grid='.array2string($content['grid']));
			}
			//Set the acl entry in the last row with lrs as default ACL
			// must be $content['grid'][$n], NOT array_push() - array_push() picks its own key
			// (max existing int key + 1, ie. 0 for a still-empty grid), while the grid widget's
			// own row numbering is 1-based unconditionally; a genuinely empty $acls (eg. a
			// JMAP-backed folder with nothing shared yet) left $n at its initial value of 1 with
			// nothing added to $content['grid'] yet, so array_push() put this row at key 0 -
			// invisible to the widget's row-1 lookup, leaving every checkbox unbound/unchecked
			// despite acl_l/acl_r/acl_s being true right here. $n already matches the widget's
			// own numbering (1, or one past the last real ACL row if there were any).
			$content['grid'][$n] = array(
				'acc_id'=>'',
				'acl' => $seenWriteTied ? 'lr' : 'lrs',
				'acl_l' => true,
				'acl_r' => true);
			if (!$seenWriteTied)
			{
				$content['grid'][$n]['acl_s'] = true;
			}
		}
		else
		{
			// see the matching comment in the !is_array($content) branch above - a postback with
			// zero grid rows (eg. save clicked right after deleting the last one) can arrive with
			// no 'grid' key at all
			$content['grid'] = (array)($content['grid'] ?? []);
			$button = !empty ($content['grid']['delete']) ? 'delete' : @key((array)$content['button']);
			$data = $content;
			$data['mailbox'] = self::_extract_mailbox($content['mailbox'], $acc_id);
			switch ($button)
			{
				case 'save':
				case 'apply':
					if ($content)
					{
						$validation_err = $this->update_acl($data,$msg);
						if ($validation_err)
						{
							foreach ($validation_err as &$row)
							{
								$tmpl->set_validation_error('grid['.$row.']'.'[acc_id]', "You must fill this field!");
							}
						}

						//Add new row at the end
						if ($content['grid'][count($content['grid'])]['acc_id'])
							array_push($content['grid'], array('acc_id'=>''));
					}
					else
					{
						$msg .= "\n".lang("Error: Could not save ACL").' '.lang("reason!");
					}
					//Send message
					Framework::message($msg);
					if ($button == "apply") break;
					Framework::window_close();
					exit;

				case 'delete':
					$aclRvmCnt = $this->remove_acl($data, $msg);
					if (is_array($aclRvmCnt))
					{
						$content['grid'] = $aclRvmCnt;
					}
					else
					{
						error_log(__METHOD__.__LINE__. "()" . "The remove_acl suppose to return an array back, something is wrong there");
					}
					Framework::message($msg);
			}
		}
		$readonlys = $sel_options = array();
		$sel_options['mailbox'] = [['value' => $mailbox, 'label' => $this->translateMailboxLabel($mailbox)]];
		$sel_options['acl'] = $aclRightsAbbrvs;

		// JMAP/Stalwart: the owner is the principal of the JMAP account, which can differ from the login name (shared or
		// functional mailboxes, impersonation) - Stalwart refuses any change of the owner's own entry
		$owner = method_exists($this->imap, 'jmapOwnerEmail') ? $this->imap->jmapOwnerEmail() : null;
		//Make the account owner's fields all readonly as owner has all rights and should not be able to change them
		foreach($content['grid'] as $key => $fields)
		{
			$identifier = self::_extract_acc_id($fields['acc_id']);
			$is_owner = $owner && !empty($identifier) && strcasecmp(is_numeric($identifier) ?
				(string)$this->imap->getMailBoxUserName($identifier) : (string)$identifier, $owner) === 0;
			if ($is_owner || self::_extract_acc_id($fields['acc_id']) == $this->imap->acc_imap_username ||
					$this->imap->getMailBoxUserName(self::_extract_acc_id($fields['acc_id'])) == $this->imap->acc_imap_username)
			{
				foreach (array_keys($fields) as $index)
				{
					$readonlys['grid'][$key][$index] = true;
				}
				$readonlys['grid']['delete['.$key.']'] = true;
				$readonlys['grid'][$key]['acl_recursive'] = true;
				$preserv ['grid'][$key] = $fields;
				$preserv['grid'][$key]['acl_recursive'] = false;
			}
			if (count($content['grid']) != $key)
			{
				$preserv ['grid'][$key]['acc_id'] = self::_extract_acc_id($fields['acc_id']);
				$preserv['grid'][$key]['acl_recursive'] = false;
				$readonlys['grid'][$key]['acc_id'] = true;
			}
		}
		//Make entry row's delete button readonly
		$readonlys['grid']['delete['.count($content['grid']).']'] = true;

		$preserv['mailbox'] = $content['mailbox'];
		$preserv['acc_id'] = $acc_id;
		$preserv['account_id'] = $account_id;
		$content['grid']['account_type'] = $this->imap->supportsGroupAcl() ? 'both' : 'accounts';
		// used by acl.xet's `class="@acl_hidden_class"`/`class="@acl_hidden_header_class"` widgets
		// to hide rights JMAP's mail:share extension has no equivalent for at all (Lookup, the
		// obsolete C/D virtual rights, and Expunge - see JMAP_RIGHT_TO_IMAP's docblock) - classic
		// IMAP accounts (and JMAP-shim/local accounts, which still use the classic IMAP ACL path)
		// keep seeing every right, in its normal RFC 4314 position, unchanged.
		//
		// Deliberately a CSS class (mailAclHidden, display:none), not <column disabled="@...">:
		// disabled removes the cell from the row entirely but leaves its <col> in the shared
		// <colgroup>, so every column after a disabled one silently inherits the WRONG width
		// (positionally shifted by however many columns were disabled before it) - confirmed live,
		// and only ever worked around before by moving the hidden columns to the end of the row,
		// which put them behind the delete button even for classic accounts that never hide
		// anything. A CSS-only hide keeps the DOM cell count (and therefore the <colgroup>
		// alignment) identical regardless of $isJmap, so every right can stay in its natural
		// RFC 4314 position for everyone.
		//
		// Must live under $content['grid'], not top-level $content - the inner <grid id="grid">'s
		// own widgets resolve a bare "@fieldname" reference against ITS OWN array-manager scope
		// (content['grid']), same as the pre-existing "@account_type" reference right above this line.
		$content['grid']['acl_hidden_class'] = $isJmap ? 'mailAclHidden' : '';
		$content['grid']['acl_hidden_header_class'] = 'mailAclRotatedHeader'.($isJmap ? ' mailAclHidden' : '');

		// same CSS-only-hide mechanism, but for the single "Write" column specifically, only on a
		// server confirmed to tie 's'+'w' together (see $seenWriteTied above) - the "Seen" column
		// becomes the combined checkbox instead, relabeled accordingly.
		$content['grid']['acl_write_hidden_class'] = $seenWriteTied ? 'mailAclHidden' : '';
		$content['grid']['acl_write_hidden_header_class'] = 'mailAclRotatedHeader'.($seenWriteTied ? ' mailAclHidden' : '');
		$content['grid']['acl_seen_label'] = $seenWriteTied ? lang('Seen / Write') : lang('Seen');
		$content['grid']['acl_seen_statustext'] = $seenWriteTied
			? lang("This server ties the 'Seen' and 'Write' rights together - granting one grants both")
			: lang('Keep seen/unseen information across sessions (set or clear \SEEN flag via STORE, also set \SEEN during APPEND/COPY/ FETCH BODY[...])');
		// top-level (not under $content['grid']) - read directly by app.ts's aclRightChanged(),
		// which operates outside the grid's own array-manager scope (unlike the CSS-class
		// strings above, which are template attribute bindings resolved server-side already)
		$content['acl_sw_tied'] = $seenWriteTied;
		// on Stalwart only groups with a principal can be used, app.ts aclAccountChanged() checks a picked group
		$content['acl_group_check'] = $this->imap instanceof Mail\Imap\Stalwart && $this->imap->supportsGroupAcl();

		// set a custom autocomplete method for mailbox taglist
		if ($account_id)
		{
			$tmpl->setElementAttribute('mailbox', 'searchUrl', __CLASS__ . '::ajax_folders');
			$tmpl->setElementAttribute('mailbox', 'searchOptions', array(
				'acc_id'     => $acc_id,
				'account_id' => $account_id,
			));
		}

		$tmpl->exec('mail.mail_acl.edit', $content, $sel_options, $readonlys, $preserv,2);
	}

	/**
	 * Check the current user is allowed to administer another account's mailbox
	 *
	 * @param ?string $account_id account_id of the mailbox to check, or null/unset for the own mailbox
	 * @throws Api\Exception\NoPermission\Admin
	 */
	protected static function _require_admin_permission($account_id)
	{
		// use !empty(), not isset(): callers may pass an empty string for "no account_id"
		// (e.g. a JS object literal with an undefined account_id key still serializes to
		// account_id= on the wire), which must NOT be treated as a foreign account_id
		if (!empty($account_id) && empty($GLOBALS['egw_info']['user']['apps']['admin']))
		{
			throw new Api\Exception\NoPermission\Admin;
		}
	}

	/**
	 * Autocomplete for folder taglist, also used to enumerate all subfolders of a given
	 * mailbox for the "recursive" grant/delete long-running task (mail/js/app.ts aclRunRecursive)
	 *
	 * @param ?string $_GET['mailbox'] restrict the search to subfolders of this mailbox, defaults to the account root
	 * @throws Api\Exception\NoPermission\Admin
	 */
	public static function ajax_folders()
	{
		// empty string (eg. from a JS object literal with an undefined account_id key,
		// still serialized as account_id= on the wire) must NOT reach Mail\Account::read()
		// or imapServer(): both treat isset($called_for) as "a specific *other* user's
		// mailbox" even when the value is '', which skips the normal current-user IMAP
		// credentials and fails with "Horde_Imap_Client requires a username."
		$account_id = !empty($_GET['account_id']) ? $_GET['account_id'] : null;
		self::_require_admin_permission($account_id);
		$account = Mail\Account::read($_GET['acc_id'], $account_id);
		$imap = $account->imapServer($account_id ? (int)$account_id : false);
		// $_GET['mailbox'] can be an array (taglist widget value) and/or prefixed with "{acc_id}::", same as $content['mailbox'] in edit()
		$mailbox = !empty($_GET['mailbox']) ? self::_extract_mailbox($_GET['mailbox'], $_GET['acc_id']) : null;
		if (empty($mailbox))
		{
			$mailbox = $imap->isAdminConnection ? $imap->getUserMailboxString($imap->isAdminConnection) : 'INBOX';
		}

		$folders = array();
		foreach(self::getSubfolders($mailbox, $imap) as $folder)
		{
			if (stripos($folder, $_GET['query']) !== false)
			{
				$folders[] = array(
					'id' => $folder,
					'label' => $folder,
				);
			}
		}
		// switch regular JSON response handling off
		Api\Json\Request::isJSONRequest(false);

		header('Content-Type: application/json; charset=utf-8');
		echo json_encode($folders);

		exit;
	}

    /**
     * Update ACL rights of a folder or including subfolders for an account(s)
     *
     * @param array $content content including the acl rights
     * @param string $msg Message
     * @param ?bool &$all_ok=null on return whether all setACL() calls succeeded (used by ajax_setACL())
     *
     * @return Array | void return array of validation messages or nothing
     */
	function update_acl ($content, &$msg, &$all_ok=null)
	{
		$validator = $unusable = array();
		$all_ok = true;

		foreach ($content['grid'] as $keys => $value)
		{
			$recursive = $value['acl_recursive'];
			unset($value['acc_id']);
			unset($value['acl_recursive']);
			unset($value['acl']);

			$options = array();
			foreach ($value as $key => $set)
			{
				if ($set)
				{
					$right = explode("acl_", $key);
					if ($right[1] === 'c') $right[1] = 'kx'; // c = kx , rfc 4314
					if ($right[1] === 'd') $right[1] = 'et'; // d = et , rfc 4314
					$options['rights'] .=  $right[1];
				}
			}
			try {
				$username = $this->aclIdentifier($content['grid'][$keys]['acc_id']);
			}
			catch (Api\Exception\WrongUserinput $e) {
				$unusable[] = $e->getMessage();
				$all_ok = false;
				continue;
			}
			if (!empty($username))
			{
				//error_log(__METHOD__."() setACL($content[mailbox], $username, ".array2string($options).", $recursive)");
				if (($ret=$this->setACL($content['mailbox'], $username, $options, $recursive, $msg)))
				{
					$msg = lang("The Folder %1 's ACLs saved", $content['mailbox']);

				}
				else
				{
					$msg = lang('Error while setting ACL for folder %1!', $content['mailbox'])."\n".$msg;
					$all_ok = false;
				}
			}
			else
			{
				if($keys !== count($content['grid']))
				{
					array_push($validator, $keys);
					$msg = lang("Could not save the ACL because some names are empty");
				}
			}
		}
		// the message of a following row would hide it otherwise
		if ($unusable)
		{
			$msg = implode("\n", array_filter(array_merge($unusable, [$msg])));
		}
		if (is_array($validator))
		{
			return $validator;
		}
	}

	/**
	 * Retrieve Folder ACL rights
     * @param string $mailbox
     * @param string &$msg
	 *
     * @return Horde_Imap_Client_Data_Acl[]|false returns array of acl or false on failure
     * @todo rights 'c' and 'd' should be fixed
	 */
	function retrieve_acl ($mailbox, &$msg)
	{
		if (($acl = $this->getACL($mailbox)) !== false)
		 {
			$msg = lang('ACL rights retrieved successfully');
			return $acl;
		 }
		 else
		 {
			$msg = lang('Get ACL rights failed from IMAP server!');
			return false;
		 }
	}

	/**
	 * remove_acl
	 * This method take content of acl rights, and will delete the one from ACL IMAP,
	 * for selected folder and/or its subfolders
	 *
	 * @param Array $content content array of popup window
	 * @param string $msg message
	 *
	 * @return Array | Boolean An array as new content for grid or false in case of error
	 */
	function remove_acl($content, &$msg)
	{
		$row_num = array_keys($content['grid']['delete'],"pressed");
		if ($row_num) $row_num = $row_num[0];
		$recursive = $content['grid'][$row_num]['acl_recursive'];
		$content['mailbox'] = is_array($content['mailbox'])? $content['mailbox'][0] : $content['mailbox'];
		try {
			$identifier = $this->aclIdentifier($content['grid'][$row_num]['acc_id']);
		}
		catch (Api\Exception\WrongUserinput $e) {
			$msg = $e->getMessage();
			return false;
		}
		//error_log(__METHOD__.__LINE__."(".$content['mailbox'].", ".$identifier.", ".$recursive.")");
		if(($res = $this->deleteACL($content['mailbox'], $identifier,$recursive,$msg)))
		{
			unset($content['grid'][$row_num]);
			unset($content['grid']['delete']);
			if ($recursive)
			{
				$msg = lang("The %1 's acl, including its subfolders, removed from the %2",$content['mailbox'],$identifier);
			}
			else
			{
				$msg = lang("The %1 's acl removed from the %2",$content['mailbox'],$identifier);
			}

			return array_combine(range(1, count($content['grid'])), array_values($content['grid']));
		}
		else
		{
			$msg = lang("An error happend while trying to remove ACL rights from the account %1!",$identifier)."\n".$msg;
			return false;
		}
	}

	/**
	 * Delete ACL rights of a folder or including subfolders from an account
	 *
	 * @param String $mailbox folder name that needs to be edited
	 * @param String $identifier The identifier to delete.
	 * @param Boolean $recursive boolean flag FALSE|TRUE. If it is FALSE, only the folder take in to account, but in case of TRUE
	 *		the mailbox including all its subfolders will be considered.
	 * @param String& $msg=null on return error-message
	 * @return Boolean FALSE in case of any exceptions and TRUE in case of success
	 */
	function deleteACL ($mailbox, $identifier, $recursive, &$msg=null)
	{
		if ($recursive)
		{
			$folders = self::getSubfolders($mailbox, $this->imap);
		}
		else
		{
			$folders = (array)$mailbox;
		}
		$errors = [];
		$success = 0;
		foreach($folders as $sbFolders)
		{
			try
			{
				$this->imap->deleteACL($sbFolders, $identifier);
				$success++;
			}
			// see getACL()'s own comment - a JMAP call can throw something that isn't a plain
			// \Exception subclass
			catch (\Throwable $e)
			{
				$errors[] = $sbFolders.': '.$e->getMessage();
				error_log(__METHOD__. "Could not delete ACL rights of folder " . $sbFolders . " for account ". $identifier ."." .$e->getMessage());
			}
		}
		if ($errors)
		{
			$msg = lang("Succeeded on %1 folders, failed on %2", $success, count($errors)).":\n- ".
				implode("\n- ", $errors);
			return false;
		}
		return true;
	}

	/**
	 * Ajax callback deleting the ACL of a single folder for one identifier
	 *
	 * Used by the "recursive" delete long-running task (mail/js/app.ts aclDeleteRow):
	 * the client already expanded the folder tree into one call per folder, so this
	 * never recurses itself.
	 *
	 * @param array $content with keys acc_id, account_id, mailbox, identifier
	 * @throws Api\Exception\NoPermission\Admin
	 */
	public function ajax_deleteACL($content)
	{
		// see ajax_folders() for why '' must be normalized to null here
		$account_id = !empty($content['account_id']) ? $content['account_id'] : null;
		self::_require_admin_permission($account_id);
		$account = Mail\Account::read($content['acc_id'], $account_id);
		$this->imap = $account->imapServer($account_id ? (int)$account_id : false);

		$msg = null;
		// identifier comes from the account-picker widget, which (like acc_id in
		// update_acl()) may submit an array-wrapped value and an account_id, which needs mapping
		try {
			$identifier = $this->aclIdentifier($content['identifier']);
		}
		catch (Api\Exception\WrongUserinput $e) {
			Api\Json\Response::get()->error($e->getMessage());
			return;
		}
		if (($ok = $this->deleteACL($content['mailbox'], $identifier, false, $msg)))
		{
			Api\Json\Response::get()->data($content['mailbox']);
		}
		else
		{
			Api\Json\Response::get()->error($msg);
		}
	}

	/**
	 * Ajax callback checking if a group picked in the account select can be used in an ACL
	 *
	 * Used by mail/js/app.ts aclAccountChanged() for Stalwart, where only groups with a principal can.
	 *
	 * @param int $acc_id
	 * @param int $group_id
	 */
	public function ajax_groupAclUsable($acc_id, $group_id)
	{
		Api\Json\Response::get()->data($this->groupAclUsable(self::stalwartSmtp($acc_id), (int)$group_id));
	}

	/**
	 * Can a group be used in an ACL, answered for non-admins only for groups their account select offers
	 *
	 * Non-admins get only what aclAccountChanged() needs for them, email and sync mode are for the admin-only dialog.
	 *
	 * @param ?Mail\Smtp\Stalwart $smtp of the mail account, null for other mail servers
	 * @param int $group_id
	 * @return array see groupAclState(), only "usable" and "name" for non-admins
	 * @throws Api\Exception\WrongParameter if $group_id is no group, or one the user can not see
	 */
	protected function groupAclUsable(?Mail\Smtp\Stalwart $smtp, int $group_id) : array
	{
		if (!empty($GLOBALS['egw_info']['user']['apps']['admin']))
		{
			return $this->groupAclState($smtp, $group_id);
		}
		// same rules as the account select: read-only for account_selection "none", otherwise the groups link_query() offers
		$options = ['account_type' => 'groups'];
		if (($GLOBALS['egw_info']['user']['preferences']['common']['account_selection'] ?? null) === 'none' ||
			!array_key_exists($group_id, Api\Accounts::link_query('', $options)))
		{
			throw new Api\Exception\WrongParameter("Invalid group #$group_id!");
		}
		return array_intersect_key($this->groupAclState($smtp, $group_id), array_flip(['usable', 'name']));
	}

	/**
	 * Ajax callback changing a group without email to an ACL group, so it can be used in an ACL (admin only)
	 *
	 * Runs the same admin command as the group edit dialog, so the change is logged and synced by its hook.
	 *
	 * @param int $acc_id
	 * @param int $group_id
	 * @throws Api\Exception\NoPermission\Admin
	 * @throws Api\Exception\WrongParameter
	 */
	public function ajax_setGroupAclMode($acc_id, $group_id)
	{
		if (empty($GLOBALS['egw_info']['user']['apps']['admin']))
		{
			throw new Api\Exception\NoPermission\Admin;
		}
		$group_id = (int)$group_id;
		if (!($smtp = self::stalwartSmtp($acc_id)))
		{
			throw new Api\Exception\WrongParameter("Account #$acc_id does not use Stalwart!");
		}
		$state = $this->groupAclState($smtp, $group_id);
		// a group with email is a distribution list or shared mailbox, changing it would break that
		if ($state['has_email'])
		{
			Api\Json\Response::get()->error(lang('Group %1 can not be used in an ACL, only ACL groups and shared mailboxes can.',
				Api\Accounts::id2name($group_id)));
			return;
		}
		if ($state['mode'] !== Mail\Smtp\Stalwart::GROUP_SYNC_ACL)
		{
			$cmd = new admin_cmd_edit_group([
				'account' => $group_id,
				'set' => ['stalwart_sync' => Mail\Smtp\Stalwart::GROUP_SYNC_ACL],
				'old' => ['stalwart_sync' => $state['mode']],
			]);
			// drop what earlier hooks of this request collected, so only failures of this command get reported
			Mail\Hooks::errors();
			$cmd->run();
			// the hook does not abort the command, it only collects what the mail server refused
			$errors = Mail\Hooks::errors();
			$state = $this->groupAclState($smtp, $group_id);
		}
		if (!$state['usable'])
		{
			Api\Json\Response::get()->error(implode("\n", array_merge(
				[lang('Could not change group %1 to an ACL group!', Api\Accounts::id2name($group_id))], $errors ?? [])));
			return;
		}
		Api\Json\Response::get()->data($state);
	}

	/**
	 * Smtp\Stalwart knowing how groups are synced, for a Stalwart mail account
	 *
	 * @param int $acc_id
	 * @return ?Mail\Smtp\Stalwart null for other mail servers
	 */
	protected static function stalwartSmtp($acc_id) : ?Mail\Smtp\Stalwart
	{
		$imap = Mail\Account::read((int)$acc_id)->imapServer();
		return $imap instanceof Mail\Imap\Stalwart ? $imap->stalwartSmtp() : null;
	}

	/**
	 * Can a group be used in an ACL
	 *
	 * @param ?Mail\Smtp\Stalwart $smtp of the mail account, null for other mail servers
	 * @param int $group_id
	 * @return array values for keys "usable", "mode" (Stalwart sync mode or null), "has_email" and "name"
	 * @throws Api\Exception\WrongParameter if $group_id is no group
	 */
	protected function groupAclState(?Mail\Smtp\Stalwart $smtp, int $group_id) : array
	{
		if ($group_id >= 0 || !Api\Accounts::id2name($group_id))
		{
			throw new Api\Exception\WrongParameter("Invalid group #$group_id!");
		}
		$state = [
			'usable' => true,
			'mode' => null,
			'has_email' => (bool)Api\Accounts::id2name($group_id, 'account_email'),
			'name' => Api\Accounts::id2name($group_id),
		];
		// other servers (eg. Dovecot) can use all groups
		if ($smtp)
		{
			$state['usable'] = $smtp->groupAclIdentifier($group_id) !== null;
			$state['mode'] = $smtp->groupSyncMode($group_id, null, false);
		}
		return $state;
	}

	/**
	 * Get subfolders of a mailbox
	 *
	 * @param string $mailbox structural folder name
	 * @param Mail\Imap $imap
	 * @return Array an array including all subfolders of given mailbox| returns an empty array in case of no subfolders
	 */
	protected static function getSubfolders($mailbox, Mail\Imap $imap)
	{
		$delimiter = $imap->getDelimiter();
		$nameSpace = $imap->getNameSpace();
		$prefix = $imap->getFolderPrefixFromNamespace($nameSpace, $mailbox);
		if (($subFolders = $imap->getMailBoxesRecursive($mailbox, $delimiter, $prefix)))
		{
			return $subFolders;
		}
		else
		{
			return array();
		}
	}

	/**
	 * Set ACL rights of a folder or including subfolders to an account
	 * @param String $mailbox folder name that needs to be edited
	 * @param String $identifier The identifier to set.
	 * @param Array $options Additional options:
	 * 				- rights: (string) The rights to alter or set.
	 * 				- action: (string, optional) If 'add' or 'remove', adds or removes the
	 * 				specified rights. Sets the rights otherwise.
	 * @param Boolean $recursive boolean flag FALSE|TRUE. If it is FALSE, only the folder take in to account, but in case of TRUE
	 *		the mailbox including all its subfolders will be considered.
	 * @param String $msg message
	 * @return Boolean FALSE in case of any exceptions and TRUE in case of success,
	 *
	 */
	function setACL($mailbox, $identifier,$options, $recursive, &$msg)
	{
		if ($recursive)
		{
			$folders = self::getSubfolders($mailbox, $this->imap);
		}
		else
		{
			$folders = (array)$mailbox;
		}
		$errors = [];
		$success = 0;
		foreach($folders as $sbFolders)
		{
			try
			{
				$this->imap->setACL($sbFolders,$identifier,$options);
				$success++;
			}
			// see getACL()'s own comment - a JMAP call can throw something that isn't a plain
			// \Exception subclass
			catch (\Throwable $e)
			{
				$errors[] = $sbFolders.': '.$e->getMessage();
				error_log(__METHOD__. "Could not set ACL rights on folder " . $sbFolders . " for account ". $identifier . "." .$e->getMessage());
			}
		}
		if ($errors)
		{
			$msg = lang("Succeeded on %1 folders, failed on %2", $success, count($errors)).":\n- ".
				implode("\n- ", $errors);
			return false;
		}
		return true;
	}

	/**
	 * Ajax callback setting the ACL rights of all grid rows on a single folder
	 *
	 * Used by the "recursive" save/apply long-running task (mail/js/app.ts aclSave):
	 * the client already expanded the folder tree into one call per folder (with each
	 * row's acl_recursive forced to false), so this never recurses itself.
	 *
	 * @param array $content with keys acc_id, account_id, mailbox, grid (as in update_acl())
	 * @throws Api\Exception\NoPermission\Admin
	 */
	public function ajax_setACL($content)
	{
		// see ajax_folders() for why '' must be normalized to null here
		$account_id = !empty($content['account_id']) ? $content['account_id'] : null;
		self::_require_admin_permission($account_id);
		$account = Mail\Account::read($content['acc_id'], $account_id);
		$this->imap = $account->imapServer($account_id ? (int)$account_id : false);

		$msg = null;
		$this->update_acl($content, $msg, $all_ok);
		if ($all_ok)
		{
			Api\Json\Response::get()->data($content['mailbox']);
		}
		else
		{
			Api\Json\Response::get()->error($msg);
		}
	}

	/**
	 * Get ACL rights of a folder from an account
	 *
	 * @param String $mailbox folder name that needs to be read
	 * @return Horde_Imap_Client_Data_Acl[]|false FALSE in case of any exceptions and returns Array in case of success,
	 */
	function getACL ($mailbox)
	{
		try
		{
			return $this->imap->getACL($mailbox);
		}
		// a JMAP-native call (Mail\Imap\Jmap::getACL(), for a mail:share-capable account) can
		// throw something that is NOT a plain \Exception (eg. Api\Exception\Http, or a raw
		// \TypeError/\Error from a malformed response) - catching only \Exception let such a
		// failure escape uncaught, crashing the whole request instead of showing an error message
		// in the dialog (see project_jmap_imap_fallthrough_cleanup for the same class of bug
		// elsewhere in this codebase)
		catch (\Throwable $e) {
			error_log(__METHOD__. "Could not get ACL rights from folder " . $mailbox . "." .$e->getMessage());
			return false;
		}
	}

	/**
	 * Translate a mailbox path to its display label, eg. "INBOX/Trash" => "INBOX/Papierkorb" -
	 * used for the "mailbox" select widget's OWN currently-selected value, which (unlike its
	 * search-as-you-type suggestions, already translated via Compose::ajax_searchFolder()/
	 * Imap\Jmap::listMailboxPaths()) previously just showed the raw untranslated path.
	 *
	 * @param string $mailbox
	 * @return string
	 */
	protected function translateMailboxLabel($mailbox)
	{
		if (empty($mailbox))
		{
			return $mailbox;
		}
		if ($this->imap instanceof Mail\Imap\Jmap && $this->imap->mailShareSupported())
		{
			$paths = $this->imap->listMailboxPaths();
			return $paths[$mailbox] ?? $mailbox;
		}
		// classic/shim IMAP: acc_folder_* hold the account's own configured full path for each
		// special-use folder (eg. "INBOX/Trash" or "INBOX.Trash") - same fields
		// Api\Mail::getSpecialUseFolders() reads, without needing a full Api\Mail bo instance
		static $specialUse = null;
		if (is_null($specialUse))
		{
			$specialUse = array_filter([
				$this->imap->acc_folder_trash    ?? null => 'Trash',
				$this->imap->acc_folder_draft    ?? null => 'Drafts',
				$this->imap->acc_folder_sent     ?? null => 'Sent',
				$this->imap->acc_folder_template ?? null => 'Templates',
				$this->imap->acc_folder_junk     ?? null => 'Junk',
				$this->imap->acc_folder_archive  ?? null => 'Archive',
			], static fn($key) => !empty($key), ARRAY_FILTER_USE_KEY);
		}
		if (isset($specialUse[$mailbox]))
		{
			return lang($specialUse[$mailbox]);
		}
		if (strtoupper($mailbox) === 'INBOX')
		{
			return lang('INBOX');
		}
		return $mailbox;
	}

	/**
	 * Method to get acc_id id value whether if is a flat value or an array
	 *
	 * @param type $acc_id acc_id value comming from client-side
	 *
	 * @return string returns acc_id in flat format
	 */
	private static function _extract_acc_id ($acc_id)
	{
		return is_array($acc_id)?$acc_id[0]:$acc_id;
	}

	/**
	 * ACL identifier of a value from the account select: account_ids get mapped, a free entry is used as is
	 *
	 * @param int|string|array $acc_id
	 * @return ?string
	 * @throws Api\Exception\WrongUserinput for a group the mail server can not use in an ACL
	 */
	protected function aclIdentifier($acc_id)
	{
		$acc_id = self::_extract_acc_id($acc_id);
		if (is_numeric($acc_id))
		{
			if (($identifier = $this->imap->getMailBoxUserName($acc_id)))
			{
				return $identifier;
			}
			// eg. a Stalwart group synced as distribution list has no principal, it would fail with "No JMAP principal found"
			if ($acc_id < 0)
			{
				throw new Api\Exception\WrongUserinput(lang('Group %1 can not be used in an ACL, only ACL groups and shared mailboxes can.',
					Api\Accounts::id2name($acc_id)));
			}
		}
		return $acc_id;
	}

    /**
     * @param string | array $mailbox
     * @param string $acc_id
     *
     * @return string | NULL return sanitate mailbox of acc id and delimiter and return it as string
     */
	private static function _extract_mailbox ($mailbox, $acc_id)
    {
        $mailbox = is_array($mailbox) ? $mailbox[0] : $mailbox;
        return preg_replace("/^".$acc_id."::/",'', $mailbox);
    }
}