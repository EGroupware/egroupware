<?php
/**
 * Mail - admin, preferences and sidebox-menus and other hooks
 *
 * @link http://www.egroupware.org
 * @package mail
 * @author EGroupware GmbH [info@egroupware.org]
 * @copyright (c) 2013-16 by EGroupware GmbH <info-AT-egroupware.org>
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @version $Id$
 */

use EGroupware\Api;
use EGroupware\Api\Egw;
use EGroupware\Api\Mail;
use EGroupware\Mail\Compose;
use EGroupware\Mail\Ui;

/**
 * Class containing admin, preferences and sidebox-menus and other hooks
 */
class mail_hooks
{
	var $public_functions = array
	(
		'compose' => True,
	);

	/**
	 * Menuaction target for mail's link-registry 'add'/'edit' entries (search_link() below) - a
	 * generic egw.open(id,'mail','add'/'edit') caller (eg. the "+" quick-add dropdown,
	 * api/js/jsapi/egw_links.ts's link_quick_add()) still needs a plain classic menuaction it can
	 * build an index.php?menuaction=... URL for, which mail/compose.php itself deliberately isn't
	 * (a bare, non-menuaction popup-bootstrap page - see its own docblock). index.php's own
	 * menuaction dispatch (unlike json.php's Api\Json\Request, which special-cases a bare
	 * 'Class::method' string to skip instantiation for a real static method) only ever understands
	 * the classic 'app.class.method' form and always instantiates the class first regardless -
	 * so this lives on mail_hooks (no constructor at all, unlike EGroupware\Mail\Compose, whose
	 * __construct() would run initMailAccount() - exactly the server-side IMAP/JMAP connection
	 * compose.php's own "no IMAP/JMAP opening server-side" design goal avoids) rather than being
	 * static on Compose itself. Just redirects to compose.php with the same $_GET it was called
	 * with (from/id/acc_id/mode/smime_type/pgp_encrypted/preset/mailto), which already knows how
	 * to read every one of them itself.
	 */
	static function compose()
	{
		Egw::redirect_link('/mail/compose.php', $_GET);
	}

	/**
	 * Hook to add context menu entries to user list
	 *
	 * @param array $data values for keys account_id and acc_id
	 */
	static function emailadmin_edit($data)
	{
		$actions = array();

		$account = Mail\Account::read($data['acc_id'], $data['account_id']);
		if (Mail\Account::is_multiple($account) && $account['acc_imap_admin_username'] ||
			$account['acc_imap_type'] == 'managementserver_imap')
		{
			Api\Translation::add_app('mail');

			if (true /* ToDo check ACL available */ || $account['acc_imap_type'] == 'managementserver_imap')
			{
				$actions[] = array (
					'id' => 'mail_acl',
					'caption' => 'Folder ACL',
					'icon' => 'lock',
					'popup' => '750x420',
					'onExecute' => "javaScript:app.admin.account_edit_action",
					'url' => Egw::link('/index.php', array(
						'menuaction' => 'mail.mail_acl.edit',
						'acc_id' => $data['acc_id'],
						'account_id' => $data['account_id'],
					)),
					'toolbarDefault' => true,
				);
			}
			if ($account['acc_sieve_enabled'] || $account['acc_imap_type'] == 'managementserver_imap')
			{
				$actions[] = array (
					'id' => 'mail_vacation',
					'caption' => 'Vacation notice',
					'icon' => 'mail/navbar',
					'popup' => '750x420',
					'onExecute' => "javaScript:app.admin.account_edit_action",
					'url' => Egw::link('/index.php', array(
						'menuaction' => 'mail.mail_sieve.editVacation',
						'acc_id' => $data['acc_id'],
						'account_id' => $data['account_id'],
					)),
					'toolbarDefault' => true,
				);
			}
		}
		return $actions;
	}

	/**
     * Hook called by link-class to include mail in the appregistry of the linkage
     *
     * @param array|string $location location and other parameters (not used)
     * @return array with method-names
     */
    static function search_link($location)
    {
		unset($location);	// not used, but required by function signature

        return array(
			'view'  => array(
				'menuaction' => 'mail.EGroupware\\Mail\\Ui.displayMessage',
			),
			'view_id'    => 'id',
			'view_popup' => '870xavailHeight',
			'view_list'	=>	'mail.EGroupware\\Mail\\Ui.index',
			// mail_compose::compose() (the classic full-page postback these used to point at) is
			// gone - mail_hooks::compose() (see its own docblock) is a thin redirect to
			// mail/compose.php's own client-side bootstrap instead, restoring 'add'/'edit' for any
			// generic egw.open(id,'mail','add'/'edit') caller (eg. the "+" quick-add dropdown,
			// api/js/jsapi/egw_links.ts's link_quick_add()) - every mail-specific caller still
			// goes straight through its own _open_new override, unaffected.
			'add'        => array(
				'menuaction' => 'mail.mail_hooks.compose',
			),
			'add_popup'  => '900xavailHeight',
			'edit'        => array(
				'menuaction' => 'mail.mail_hooks.compose',
			),
			'edit_id'    => 'id',
			'edit_popup'  => '900xavailHeight',
			// register mail as handler for .eml files
			'mime' => array(
				'message/rfc822' => array(
					'menuaction' => 'mail.EGroupware\\Mail\\Ui.importMessageFromVFS2DraftAndDisplay',
					'mime_url'   => 'formData[file]',
					'mime_data'  => 'formData[data]',
					'formData[type]' => 'message/rfc822',
					'mime_popup' => '900xavailHeight',
					'mime_target' => '_blank'
				),
			),
			'entry' => 'Mail',
			'entries' => 'Mails',
			'additional' => [
				'mail-account' => []
 			]
        );
    }

	/**
	 * Settings hook
	 *
	 * @param array|string $hook_data
	 */
	static function settings($hook_data)
	{
		unset($GLOBALS['egw_info']['user']['preferences']['common']['auto_hide_sidebox']);
		if (!$hook_data['setup'])	// does not work on setup time
		{
			$folderList = array();

			$profileID = 0;
			if (isset($GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID']))
				$profileID = (int)$GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID'];
		}

		$no_yes = array(
			'0' => lang('no'),
			'1' => lang('yes')
		);
		$no_yes_copy = array_merge($no_yes,array('2'=>lang('yes, offer copy option')));

		$forwardOptions = array(
			'asmail' => lang('forward as attachment'),
			'inline' => lang('forward inline'),
		);
		$trustServersUnseenOptions = array_merge(
			$no_yes,
			array('2' => lang('yes') . ' - ' . lang('but check shared folders'))
		);

		$deleteOptions = array(
			'move_to_trash'		=> lang('move to trash'),
			'remove_immediately'	=> lang('remove immediately')
		);

		$sendOptions = array(
			'move_to_sent'		=> lang('send message and move to send folder (if configured)'),
			'send_only'	=> lang('only send message, do not copy a version of the message to the configured sent folder')
		);

		$composeOptions = array(
			'html'     => lang('html'),
			'text'   => lang('text/plain'),
		);
		$replyOptions = array(
			'none'	=> lang('use source as displayed, if applicable'),
			'html'  => lang('force html'),
			'text'  => lang('force plain text'),
		);

		$saveAsOptions = array(
			'text_only' => lang('convert only Mail to item (ignore possible attachments)'),
			'no_attachments' => lang('add raw message, ignore mail attachments'),
			'text'   	=> lang('convert Mail to item and attach its attachments to this item (standard)'),
			'add_raw'   => lang('convert Mail to item, attach its attachments and add raw message (message/rfc822 (.eml)) as attachment'),
		);

		$htmlOptions = array(
			'never_display'		=> lang('never display html emails'),
			'only_if_no_text'	=> lang('display only when no plain text is available'),
			'always_display'	=> lang('always show html emails'),
		);

		$contactLabelOptions = array (
			'n_prefix' => array (
				'id' => 'n_prefix',
				'label' => lang('Prefix'),
			),
			'n_given' => array (
				'id' => 'n_given',
				'label' => lang('First name')
			),
			'n_family' => array(
				'id' => 'n_family',
				'label' => lang('Last name')
			),
			'org_name' => array(
				'id' => 'org_name',
				'label' => lang('Organisation')
			)
		);
		// otherwise we get warnings during setup
		if (!is_array($folderList)) $folderList = array();

		// modify folderlist, add a none entry, to be able to force the regarding settings, if no folders apply
		$folderList['none'] = lang('no folders');

		// Build toggled on actions sel options
		$allActions = Compose::getToolbarActions(array(
			'priority' => true,
			'mailaccount' => (int)$GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID']
		));
		$toggledOnActions = array (
			'cc_expander' => array (
				'id' => 'cc_expander',
				'label' => lang('Cc'),
			),
			'bcc_expander' => array (
				'id' => 'bcc_expander',
				'label' => lang('Bcc')
			),
			'folder_expander' => array(
				'id' => 'folder_expander',
				'label' => lang('Folder')
			),
			'replyto_expander' => array(
				'id' => 'replyto_expander',
				'label' => lang('Reply to')
			),
            'from_expander' => array(
                'id' => 'from_expander',
                'label' => lang('hide from')
            )
		);

		foreach($allActions as $name => $action)
		{
			if ($action['checkbox'])
			{
				$toggledOnActions[$name] = array(
					'id' => $name,
					'label' => lang($action['caption']),
					'title' => lang($action['hint']),
					'icon' => $action['icon'],
					'app' => 'mail'
				);
			}
		}

		// Build "pinned shared mailbox" sel_options: only what's ALREADY pinned (so this
		// preference can remove one, never add an arbitrary one - that's the folder-tree's own
		// "Show as own account" action, see doc/ai/projects/mail-pin-shared-mailbox-toplevel.md's
		// Phase 2), plus the fixed "all" sentinel. The display label is derived from the tuple
		// itself ("<profileID>::user/<name>" - MailJmap.isPinnedSharedAccount()'s own docblock),
		// no live JMAP session needed to show a reasonable label here.
		$pinnedSharedMailboxes = (array)($GLOBALS['egw_info']['user']['preferences']['mail']['pinnedSharedMailboxes'] ?? []);
		$pinnedSharedMailboxOptions = array(
			'all' => array('id' => 'all', 'label' => lang('All shared mailboxes')),
		);
		foreach ($pinnedSharedMailboxes as $tuple)
		{
			if ($tuple === 'all' || isset($pinnedSharedMailboxOptions[$tuple])) continue;
			$name = substr($tuple, strrpos($tuple, '/') + 1);
			$pinnedSharedMailboxOptions[$tuple] = array('id' => $tuple, 'label' => $name !== '' ? $name : $tuple);
		}

		/* Settings array for this app */
		$settingsArray = array(
			array(
				'type'  => 'section',
				'title' => lang('Mail settings'),
				'no_lang'=> true,
				'xmlrpc' => False,
				'admin'  => False
			),
			'defaultIdentity' => array(
				'type'   => 'select',
				'label'  => 'Default identity for compose',
				'help'   => 'Which mail identity (signature) do you want to start with. For personal we always use the first personal signature. Replying or forwarding a message uses this same setting too, same as a new message, except for the last option, which instead picks whichever identity the message was actually addressed to.',
				'name'   => 'defaultIdentity',
				'values' => array(
					'last-used' => lang('Last used signature'),
					'default'   => lang('Default signature'),
					'personal'  => lang('Personal signature'),
					'default-matching' => lang('Default signature, but matching identity for reply/forward'),
				)
			),
			'htmlOptions' => array(
				'type'   => 'select',
				'label'  => 'display of html emails',
				'help'   => 'What do do with html email',
				'name'   => 'htmlOptions',
				'values' => $htmlOptions,
				'xmlrpc' => True,
				'admin'  => False,
				'forced' => 'always_display',
			),
			'message_forwarding' => array(
				'type'   => 'select',
				'label'  => 'how to forward messages',
				'help'   => 'Which method to use when forwarding a message',
				'name'   => 'message_forwarding',
				'values' => $forwardOptions,
				'xmlrpc' => True,
				'admin'  => False,
				'default'=> 'asmail',
			),
			'composeOptions' => array(
				'type'   => 'select',
				'label'  => 'New message type',
				'help'   => 'start new messages with mime type plain/text or html?',
				'name'   => 'composeOptions',
				'values' => $composeOptions,
				'xmlrpc' => True,
				'admin'  => False,
				'default'=> 'html',
			),
			'replyOptions' => array(
				'type'   => 'select',
				'label'  => 'Reply message type',
				'help'  => 'start reply messages with mime type plain/text or html or try to use the displayed format (default)?',
				'name'   => 'replyOptions',
				'values' => $replyOptions,
				'xmlrpc' => True,
				'admin'  => False,
				'default'=> 'none',
			),
			'disableRulerForSignatureSeparation' => array(
				'type'   => 'select',
				'label'  => 'disable horizontal rule for separation of mail body from signature',
				'help'   => 'Turn off horizontal line between signature and composed message (this is not according to RFC).<br>If you use templates, this option is only applied to the text part of the message.',
				'name'   => 'disableRulerForSignatureSeparation',
				'values' => $no_yes,
				'xmlrpc' => True,
				'default'=> 0,
				'admin'  => False,
			),
			'insertSignatureAtTopOfMessage' => array(
				'type'   => 'select',
				'label'  => 'Signature position and visibility',
				'help'   => 'Should signature be inserted after (standard) or before a reply or inline forward, and should signature be visible and changeable during compose.',
				'name'   => 'insertSignatureAtTopOfMessage',
				'values' => array(
					'0' => lang('after reply, visible during compose'),
					'1' => lang('before reply, visible during compose'),
					'no_belowaftersend'  => lang('appended after reply before sending'),
				),
				'xmlrpc' => True,
				'default'=> '0',
				'admin'  => False,
			),
			'attachVCardAtCompose' => array(
				'type'   => 'select',
				'label'  => 'Attach vCard',
				'help'   => 'attach users VCard at compose to every new mail',
				'name'   => 'attachVCardAtCompose',
				'values' => $no_yes,
				'xmlrpc' => True,
				'default'=> 0,
				'admin'  => False,
			),
			'inlineImageMaxWidth' => array(
				'type'   => 'input',
				'size'   => 4,
				'label'  => 'Max. width of inline images in a mail body or signature (in px)',
				'help'   => 'A pasted, dropped or inserted image above a certain file-size gets scaled down to this width (keeping aspect ratio), to avoid bloating the mail. Leave empty for the default of 800px.',
				'name'   => 'inlineImageMaxWidth',
				'xmlrpc' => True,
				'admin'  => False,
			),
			'allowExternalIMGs' => array(
				'type'   => 'select',
				'label'  => 'Allow external images',
				'help'   => 'Allow images from external sources in HTML emails. "Ask for permission" shows a banner to load them this time only ("Show") or always from their domain ("Allow"). "Ask for permission, only allow listed domains" offers only "Show", so only the listed domains are always allowed, eg. as set by the admin for everyone.',
				'name'   => 'allowExternalIMGs',
				'values' => array(
					0 => lang('Never'),
					1 => lang('Always'),
					2 => lang('Ask for permission'),
					// no "Allow" adding to the listed domains, eg. to keep a list set by the admin for everyone
					3 => lang('Ask for permission, only allow listed domains'),
				),
				'xmlrpc' => True,
				'admin'  => True,
				'default' => 2,
				'forced' => 1,
			),
			'allowExternalDomains' => array(
				'type'   => 'taglist',
				'label'  => 'Allow external images from listed domains',
				'help'   => 'allow images from listed domains in html emails',
				'name'   => 'allowExternalDomains',
				'values' => $GLOBALS['egw_info']['user']['preferences']['mail']['allowExternalDomains'],
				'no_sel_options' => true
			),
			'new_mail_notification' => [
				'type' => 'select',
				'label' => 'Show notification for new arriving mails',
				'help' => 'Shows a temporary visible notification including from address, subject and a snippet of the mail',
				'name' => 'new_mail_notification',
				'values' => [
					'always' => lang('Always show notifiction'),
					'not-mail' => lang('Only if currently in an other app'),
					'never' => lang('Never show notification'),
				],
				'xmlrpc' => True,
				'admin'  => False,
				'default'=> 'always',
			],
			'emailTag' => [
				'type' => 'select',
				'label' => 'Information to show on email tag',
				'help' => 'You can select what info to be displayed on email tag',
				'name' => 'emailTag',
				'values' => [
					'onlyname' => lang('only name'),
					'fullemail' => lang('name and email'),
					'onlyemail' => lang('only email'),
					'domain' => lang("Name and domain")
				],
				'xmlrpc' => True,
				'admin'  => False,
				'default'=> 'onlyname',
			],
			array(
				'type'  => 'section',
				'title' => lang('Configuration settings'),
				'no_lang'=> true,
				'xmlrpc' => False,
				'admin'  => False
			),
			'deleteOptions' => array(
				'type'   => 'select',
				'label'  => 'when deleting messages',
				'help'   => 'what to do when you delete a message',
				'name'   => 'deleteOptions',
				'values' => $deleteOptions,
				'xmlrpc' => True,
				'admin'  => False,
				'default'=> 'move_to_trash',
			),
			'sendOptions' => array(
				'type'   => 'select',
				'label'  => 'when sending messages',
				'help'   => 'what to do when you send a message',
				'name'   => 'sendOptions',
				'values' => $sendOptions,
				'xmlrpc' => True,
				'admin'  => False,
				'default'=> 'move_to_sent',
			),
			'trustServersUnseenInfo' => array(
				'type'   => 'select',
				'label'  => 'trust servers SEEN / UNSEEN info',
				'help'   => 'Trust the server when retrieving the folder status. if you select no, we will search for the UNSEEN messages and count them ourselves',
				'name'   => 'trustServersUnseenInfo',
				'values' => $trustServersUnseenOptions,
				'xmlrpc' => True,
				'default'=> 2,
				'admin'  => False,
			),
			'showAllFoldersInFolderPane' => array(
				'type'   => 'select',
				'label'  => 'show all Folders',
				'help'   => 'show all folders, (subscribed AND unsubscribed) in Main Screen Folder Pane',
				'name'   => 'showAllFoldersInFolderPane',
				'values' => $no_yes,
				'xmlrpc' => True,
				'default'=> 0,
				'admin'  => False,
			),
			'prefaskformove' => array(
				'type'   => 'select',
				'label'  => 'Confirm move to folder',
				'help'   => 'Do you want to be asked for confirmation before moving selected messages to another folder?',
				'name'   => 'prefaskformove',
				'values' => $no_yes_copy,
				'xmlrpc' => True,
				'default'=> 2,
				'admin'  => False,
				'forced' => '1',
			),
			'saveAsOptions' => array(
				'type'   => 'select',
				'label'  => 'Save as',
				'help'   => 'when saving messages as item of a different app',
				'name'   => 'saveAsOptions',
				'values' => $saveAsOptions,
				'xmlrpc' => True,
				'admin'  => False,
				'default'=> 'text',
			),
			'previewPane' => array(
				'type' => 'select',
				'label' => 'Preview pane',
				'help' => 'Show/Hide preview pane in mail list view',
				'name' => 'previewPane',
				'values' => array(
					'vertical' => lang('show vertical'),
					'allColumns' => lang('show vertical with all columns'),
					'fixed' => lang('show horizontal'),
					'expand' => lang('show horizontal, hide if none selected'),
					'hide' => lang('never show')
				),
				'default' => 'vertical',
				'reload' => true
			),
			'markAsReadDelay' => array(
				'type' => 'select',
				'label' => 'Mark message as read after',
				'help' => 'How long a message has to stay open in the preview pane or a popup before it gets marked as read - this lets you skim past a message without marking it read. "Immediately" is the previous, default behaviour.',
				'name' => 'markAsReadDelay',
				'values' => array(
					'0' => lang('immediately'),
					'2' => lang('after %1 seconds', 2),
					'5' => lang('after %1 seconds', 5),
					'10' => lang('after %1 seconds', 10),
					'30' => lang('after %1 seconds', 30),
				),
				'default' => '0',
			),
			'smime_pgp_add_contact' => array(
				'type' => 'select',
				'label' => 'Offer to add sender\'s S/MIME certificate or PGP key to contact',
				'help' => 'When a signed message reveals a certificate/key not yet stored for that sender, ask whether to add it - a verified signature from an already-known contact is always added automatically without asking',
				'name' => 'smime_pgp_add_contact',
				'values' => array(
					'' => lang('ask'),
					'never' => lang('never ask'),
				),
				'default' => '',
			),
			'pgp_autocrypt_mutual' => array(
				'type' => 'select',
				'label' => 'Automatically enable PGP encryption when both sides prefer it (Autocrypt "mutual" mode)',
				'help' => 'When on: our own outgoing Autocrypt header advertises prefer-encrypt=mutual, and a new (not reply/forward) mail to recipient(s) who ALL advertised the same via their own Autocrypt header gets PGP encryption switched on automatically - you can still switch it back off for that one mail',
				'name' => 'pgp_autocrypt_mutual',
				'values' => array(
					'' => lang('no'),
					'1' => lang('yes'),
				),
				'default' => '',
			),
			'toggledOnActions' => array(
				'type' => 'taglist',
				'label' => 'Toggled on actions',
				'help' => 'List of actions to be switched/activated on by default (eg. Mail compose save as infolog action)',
				'name' => 'toggledOnActions',
				'values' => '',
				'attributes' => array(
					'allowFreeEntries' => false,
					//'multiple' => 'toggle',
					'editModeEnabled' => false,
					'autocomplete_url' => ' ',
					'select_options' => $toggledOnActions
				)
			),
			'identLabel' => array(
				'type' => 'select',
				'label' => 'Identity label',
				'help' => 'Defines what to show as identity label on mail folder header',
				'name' => 'identLabel',
				'values' => array(
					7 => lang('Real name Organization Email'),
					3 => lang('Real name Email'),
					14 => lang('Ident name Organization Email'),
					10 => lang('Ident name Email'),
					1 => lang('Real name'),
					2 => lang('Email'),
					4 => lang('Organization'),
					8 => lang('Ident name'),
					16 => lang('Organization | Real name Email')
				),
				'default' => 7
			),
			'contactLabel' => array(
				'type' => 'taglist',
				'label' => 'Contact label',
				'help' => 'Defines what to show as contact label for added contact into To/Cc/Bcc when composing an email. Default is firstname lastname and empty means include eveything available.',
				'name' => 'contactLabel',
				'values' => $contactLabelOptions,
				'attributes' => array(
					'allowFreeEntries' => false,
					'editModeEnabled' => false,
					'autocomplete_url' => ' ',
					'select_options' => $contactLabelOptions
				),
				'default' => ['n_given','n_family']
			),
			'pinnedSharedMailboxes' => array(
				'type' => 'taglist',
				'label' => 'Shared mailboxes shown as separate accounts',
				'help' => 'Shared mailboxes "pinned" (via the folder-tree\'s "Show as own account" action on a shared mailbox) to show as their own top-level account, instead of nested under "Other users". Remove one here to un-pin it again, or check "All shared mailboxes" to show every currently shared mailbox this way.',
				'name' => 'pinnedSharedMailboxes',
				'values' => $pinnedSharedMailboxOptions,
				'attributes' => array(
					'allowFreeEntries' => false,
					'editModeEnabled' => false,
					'autocomplete_url' => ' ',
					'select_options' => $pinnedSharedMailboxOptions
				),
				'default' => []
			)
		);
		if (!$GLOBALS['egw_info']['apps']['stylite']) unset($settingsArray['attachVCardAtCompose']);

		// if no push configured, do NOT show new-mail-notification preference
		$config = Api\Config::read('mail');
		if (empty($GLOBALS['egw_info']['server']['imap_hosts_with_push']) && empty($config['imap_hosts_with_push']))
		{
			unset($settingsArray['new_mail_notification']);
		}
		return $settingsArray;
	}

	/**
	 * Hook to tell framework we use standard categories method
	 *
	 * @param array|string $data hook-data or location (not used)
	 * @return boolean
	 */
	public static function categories($data)
	{
		unset($data); // not used, but required by function signature

		return true;
	}

	/**
	 * Admin hook
	 *
	 * @param array|string $hook_data
	 */
	static function admin($hook_data)
	{
		unset($hook_data);	// not used, but required by function signature

		unset($GLOBALS['egw_info']['user']['preferences']['common']['auto_hide_sidebox']);
		// Only Modify the $file and $title variables.....
		$title = $appname = 'mail';
		$profileID = 0;
		if (isset($GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID']))
			$profileID = (int)$GLOBALS['egw_info']['user']['preferences']['mail']['ActiveProfileID'];

		$file = Array(
			'Site Configuration' => Egw::link('/index.php',array('menuaction'=>'admin.uiconfig.index','appname'=>'mail','ajax'=>'true')),
			'Custom Labels' => Egw::link('/index.php', array(
					'menuaction' => 'admin.admin_categories.index',
					'appname' => $appname,
					'global_cats' => False,
					'ajax' => 'true',)
			));
		display_section($appname,$title,$file);
	}

	/**
	 * Sidebox menu hook
	 *
	 * @param array|string $hook_data
	 */
	static function sidebox_menu($hook_data)
	{
		unset($hook_data);	// not used, but required by function signature

		//error_log(__METHOD__);
		// always show the side bar
		unset($GLOBALS['egw_info']['user']['preferences']['common']['auto_hide_sidebox']);
		$appname = 'mail';

		$linkData = array(
			'menuaction' => 'mail.EGroupware\\Mail\\Ui.importMessage',
		);

		$GLOBALS['egw']->framework->sidebox($appname, lang('import message'), [
			[
				'link' => "javascript:egw_openWindowCentered2('" . Egw::link('/index.php', $linkData, false) . "','importMessageDialog',600,180,'no','$appname');",
				'icon' => 'importexport/navbar'
			]]);

		// create account wizard
		if (self::access('createaccount'))
		{
			$GLOBALS['egw']->framework->sidebox($appname, lang('create new account'), array(
				[
					'icon' => 'mail',
					'link' => "javascript:egw_openWindowCentered2('" .
					Egw::link('/index.php', array('menuaction' => 'mail.mail_wizard.add'), '').
						"','_blank',640,480,'yes')"
				]));
		}

		if ($GLOBALS['egw_info']['user']['apps']['admin'] && !Api\Header\UserAgent::mobile())
		{
			$file = Array(
				'Site Configuration' => Egw::link('/index.php','menuaction=admin.uiconfig.index&appname=' . $appname),
			);
			//$GLOBALS['egw']->framework->sidebox($appname, lang('Configuration'), $file);
		}

		// add pgp encryption menu at the end
		Api\Hooks::pgp_encryption_menu('mail');

	}

	/**
	 * checks users mailbox and sends a notification if new mails have arrived
	 *
	 * @return boolean true or false
	 */
	static function notification_check_mailbox()
	{
		// should not run more often then every 3 minutes;
		$lastRun = Api\Cache::getCache(Api\Cache::INSTANCE,'email','mailNotifyLastRun'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),$expiration=60*60*24*2);
		$currentTime = time();
		if (!empty($lastRun) && $lastRun>$currentTime-3*60)
		{
			return true;
		}
		$accountsToSearchObj = Mail\Account::search(true, true);

		foreach($accountsToSearchObj as $acc_id => $identity_name)
		{
				$folders2notify[$acc_id] = Mail\Notifications::read($acc_id);// read all, even those set for acc_id 0 (folders for all acounts?)
			$accountsToSearchArray[$acc_id] = str_replace(array('<','>'),array('[',']'),$identity_name);
		}
		$notified_mail_uidsCache = Api\Cache::getCache(Api\Cache::INSTANCE,'email','notified_mail_uids'.trim($GLOBALS['egw_info']['user']['account_id']),null,array(),$expiration=60*60*24*2);
		if (!is_array($folders2notify)) return true;
		foreach ($folders2notify as $nFKey =>$notifyfolders)
		{
			try
			{
				$currentRecipient = (object)$GLOBALS['egw']->accounts->read(($notifyfolders['notify_account_id']?$notifyfolders['notify_account_id']:$GLOBALS['egw_info']['user']['account_id']));
				$notify_folders = $notifyfolders['notify_folders'];
				if(count($notify_folders) == 0) {
					continue; //no folders configured for notifying
				}
				$activeProfile = $nFKey;
				try
				{
					$bomail = Mail::getInstance(false, $activeProfile,false);
				} catch (Exception $e)
				{
					error_log(__METHOD__.__LINE__.' (user: '.$currentRecipient->account_lid.') notification for Profile:'.$activeProfile.' failed.'.$e->getMessage());
					continue; //fail silently
				}
				$icServerParams=$bomail->icServer->params;
				if (empty($icServerParams['acc_imap_host']))
				{
					error_log(__METHOD__.__LINE__.' (user: '.$currentRecipient->account_lid.') notification for Profile:'.$activeProfile.' failed: NO IMAP HOST configured!');
					continue; //fail silently
				}
				try
				{
					$bomail->openConnection($activeProfile);
				} catch (Exception $e) {
					// TODO: This is ugly. Log a bit nicer!
					$error = $e->getMessage();
					error_log(__METHOD__.__LINE__.' # '.' (user: '.$currentRecipient->account_lid.'): cannot connect to mailbox with Profile:'.$activeProfile.'. Please check your prefs!');
					if (!empty($error)) error_log(__METHOD__.__LINE__.' # '.$error);
					error_log(__METHOD__.__LINE__.' # Instance='.$GLOBALS['egw_info']['user']['domain'].', User='.$GLOBALS['egw_info']['user']['account_lid']);
					return false; // cannot connect to mailbox
				}
				//$notified_mail_uidsCache = array();
				$recent_messages = array();
				$folder_status = array();
				foreach($notify_folders as $id=>$notify_folder) {
					// Allow folder notification on INBOX for popup_only chain
					if (empty($notify_folder) ||
							($notify_folder == 'INBOX' &&
							$GLOBALS['egw_info']['user']['preferences']['notifications']['notification_chain'] != 'popup_only')) continue;
					if(!is_array($notified_mail_uidsCache[$activeProfile][$notify_folder])) {
						$notified_mail_uidsCache[$activeProfile][$notify_folder] = array();
					}
					$folder_status[$notify_folder] = $bomail->getFolderStatus($notify_folder);
					$cutoffdate = time() - (60*60*24*14); // last 14 days
					$_filter = array('status'=>array('UNSEEN','UNDELETED'),'type'=>"SINCE",'string'=> date("d-M-Y", $cutoffdate));
					// $_folderName, $_startMessage, $_numberOfMessages, $_sort, $_reverse, $_filter, $_thisUIDOnly=null, $_cacheResult=true
					$headers = $bomail->getHeaders($notify_folder, 1, 999, 0, true, $_filter,null,false);
					if(is_array($headers['header']) && count($headers['header']) > 0) {
						foreach($headers['header'] as $header) {
							// check if unseen mail has already been notified
							$headerrowid = Ui::generateRowID($activeProfile, $notify_folder, $header['uid'], $_prependApp=false);
						 	if(!in_array($headerrowid, $notified_mail_uidsCache[$activeProfile][$notify_folder])) {
						 		// got a REAL recent message
						 		$header['folder'] = $notify_folder;
						 		$header['folder_display_name'] = $folder_status[$notify_folder]['displayName'];
						 		$header['folder_base64'] =  base64_encode($notify_folder);
						 		$recent_messages[] = $header;
						 	}
						}
					}
				}
				if(count($recent_messages) > 0) {
					// create notify message
					$notification_subject = lang("You've got new mail").':'.$accountsToSearchArray[$activeProfile];
					$values = array();
					$values[] = array(); // content array starts at index 1
					foreach($recent_messages as $id=>$recent_message) {
						$values[] =	array(
							'mail_uid'				=> $recent_message['uid'],
							'mail_folder' 			=> $recent_message['folder_display_name'],
							'mail_folder_base64' 	=> $recent_message['folder_base64'],
							'mail_subject'			=> Mail::adaptSubjectForImport($recent_message['subject']),
							'mail_from'				=> !empty($recent_message['sender_name']) ? $recent_message['sender_name'] : $recent_message['sender_address'],
							'mail_received'			=> $recent_message['date'],
							'mail_to'			=> $recent_message['to_address'],
						);
						// save notification status
						$notified_mail_uidsCache[$activeProfile][$recent_message['folder']][] = Ui::generateRowID($activeProfile, $recent_message['folder'], $recent_message['uid'], $_prependApp=false);
					}
					// send notification
					$notification = new notifications();
					$notification->set_receivers(array($currentRecipient->account_id));
					$notification->set_message(self::newMailNotificationMessage($values), 'html');
					$notification->set_sender($currentRecipient->account_id);
					$notification->set_subject($notification_subject);
					$notification->set_skip_backends(array('email'));
					$notification->send();
				}
				Api\Cache::setCache(Api\Cache::INSTANCE,'email','notified_mail_uids'.trim($GLOBALS['egw_info']['user']['account_id']),$notified_mail_uidsCache, $expiration=60*60*24*2);
			} catch (Exception $e) {
				// fail silently per server, if possible
				error_log(__METHOD__.__LINE__.' Notification on new messages for Profile '.$activeProfile.' ('.$accountsToSearchArray[$activeProfile].') failed:'.$e->getMessage());
			}
		}
		Api\Cache::setCache(Api\Cache::INSTANCE,'email','mailNotifyLastRun'.trim($GLOBALS['egw_info']['user']['account_id']),time(), $expiration=60*60*24*2);
		return true;
	}

	/**
	 * Html message of the notification about new mails
	 *
	 * From, To and Subject are headers of the received mails, ie. set by their senders,
	 * and must not add html to the message.
	 *
	 * @param array $mails values for keys "mail_from", "mail_to" and "mail_subject"
	 * @return string
	 */
	public static function newMailNotificationMessage(array $mails) : string
	{
		$message = '';
		foreach($mails as $mail)
		{
			if (!empty($mail['mail_from']))
			{
				$message .= "<br/><strong>".lang("From").':</strong>'.Api\Html::htmlspecialchars($mail["mail_from"]).
					"<br/><strong>".lang("To").':</strong>'.Api\Html::htmlspecialchars($mail["mail_to"] ?? '').
					"<br/><strong>".lang("subject").':</strong>'.Api\Html::htmlspecialchars($mail["mail_subject"] ?? '').
					"<br/><br/> -------------------------------------------------------- <br/>";
			}
		}
		return $message;
	}

	/**
	 * Does the current user have at least one mail account with notify_folders configured?
	 *
	 * Cheap: config-only (Mail\Notifications::read(), cached), no IMAP connection - unlike
	 * notification_check_mailbox() itself, which this only decides whether to keep triggering.
	 *
	 * Used by notifications/inc/hook_after_navbar.inc.php to tell the client
	 * (notifications/js/app.ts) whether it needs to keep polling
	 * notifications.notifications_ajax.get_notifications() (which runs the check_notify hook,
	 * ie. notification_check_mailbox() above) even once a real push connection already handles
	 * general delivery - see doc/ai/projects/push-fallback-longpoll.md's "Mail notification-check
	 * polling" follow-up note for why push availability is deliberately NOT considered here:
	 * neither Dovecot's nor JMAP's mail-server push currently triggers this notify_folders check
	 * itself, only polling does, regardless of push.
	 *
	 * @return bool
	 */
	public static function needsNotificationCheckPolling()
	{
		foreach(Mail\Account::search(true, true) as $acc_id => $identity_name)
		{
			if (!empty(Mail\Notifications::read($acc_id)['notify_folders']))
			{
				return true;
			}
		}
		return false;
	}

	/**
	 * Check if current user has access to a specific feature
	 *
	 * Example: if (!mail_hooks::access("managerfolders")) return;
	 *
	 * @param string $feature "createaccounts", "managefolders", "notifications", "filters",
	 *		"notificationformailviaemail", "editfilterrules", "absentnotice", "aclmanagement"
	 * @return boolean true if user has access, false if not
	 */
	public static function access($feature)
	{
		static $config=null;
		if (!empty($GLOBALS['egw_info']['user']['apps']['admin']))
		{
			return true;	// allways give admins or emailadmins all rights, even if they are in a denied group
		}
		if (!isset($config)) $config = (array)Api\Config::read('mail');
		//error_log(__METHOD__.__LINE__.' '.$feature.':'.array2string($config['deny_'.$feature]));
		if (!empty($config['deny_'.$feature]))
		{
			//error_log(__METHOD__.__LINE__.' feature:'.$feature.':'.array2string($config['deny_'.$feature]));
			$denied_groups = (is_array($config['deny_'.$feature])?$config['deny_'.$feature]:explode(',', $config['deny_'.$feature]));
			//error_log(__METHOD__.__LINE__.array2string($GLOBALS['egw']->accounts->memberships($GLOBALS['egw_info']['user']['account_id'], true)));
			//error_log(__METHOD__.__LINE__.array2string(array_intersect($denied_groups, $GLOBALS['egw']->accounts->memberships($GLOBALS['egw_info']['user']['account_id'], true))));
			// since access asks positively, the stored deny_$feature must return false if we find the denied group in the users membership-list
			return (array_intersect($denied_groups, $GLOBALS['egw']->accounts->memberships($GLOBALS['egw_info']['user']['account_id'], true))?false:true);
		}
		return true;
	}

	/**
	 * Add mail related actions into status action
	 *
	 * @return array returns array of actions
	 */
	public static function get_status_actions ()
	{
		return [
			'mail' => [
				'caption' => 'Mail',
				'icon' => 'mail/navbar',
				'allowOnMultiple' => false,
				'group' => 1,
				'onExecute' => 'javaScript:app.status.handle_actions',
			]
		];
	}

	/**
	 * Add the current user's real (non-sentinel) Stalwart JMAP hosts to the CSP connect-src allowlist
	 *
	 * Mail\Imap\Stalwart::jmapBootstrap()'s docblock says its payload is "for browser clients that
	 * want to talk to Stalwart's JMAP API directly" - the browser fetches the JMAP session straight
	 * from the mail server, not proxied through EGroupware. That only works if this host is allowed
	 * by our own default "connect-src 'self'" CSP (see Api\Header\ContentSecurityPolicy); a sentinel
	 * host ('mail'/'stalwart'/...) instead resolves to a same-origin proxied URL and needs no entry.
	 *
	 * Found live 2026-08-24: a wizard-created account against a real external Stalwart host
	 * (manually entered, no SRV record) left the mail app's folder tree stuck - the browser's own
	 * JMAP session fetch was silently blocked by CSP, not by a Stalwart-side CORS problem. The plain
	 * https(s)/http entry alone isn't enough either - the browser's own WebSocket push upgrade
	 * (JamWebSocketClient, mail/js/jmap-jam-websocket.ts) connects to the SAME host via wss://
	 * (or ws:// for the http variant), which needs its own separate connect-src entry (found live
	 * the same day: the https entry alone silently fixed the session fetch but not the WS push).
	 *
	 * @return string[] additional connect-src origins (scheme://host), both the http(s) and the
	 *  matching ws(s) scheme for each host
	 */
	public static function csp_connect_src()
	{
		// Piggybacking object-src: blob: onto this ALREADY-registered hook, rather than registering
		// a new csp-object-src one - a new hook location needs an admin to re-register hooks
		// (Admin > Configuration/Hooks) before it does anything at all on an EXISTING install,
		// which this fix can't assume happened (ralf, 2026-09-15). Needed for
		// MailJmap.resolveBarePdfEmbed()'s (mail/js/jmap.ts) <embed data-bare-pdf-base64> - ticket
		// #125171, "whole message is one PDF, no separate body" - to load its own blob: content at
		// all: that embed lives inside wrapDocument()'s srcdoc iframe, which ALREADY repeats this
		// same object-src/frame-src blob: grant in its own per-document <meta> CSP, but a srcdoc
		// iframe's effective policy is the INTERSECTION of that meta tag AND whatever CSP the
		// TOP-LEVEL page itself was served with (this hook's own target) - without this grant here
		// too, the top-level page's own (otherwise blob:-less) object-src/frame-src silently
		// narrows the iframe's own more permissive meta tag right back down, blocking the embed
		// regardless of what wrapDocument() itself says. Briefly remained removed (ticket #125641
		// follow-up, 2026-10-13) in the mistaken belief this was needed only for that ticket's own
		// (now-deleted) wrapPdfViewerWithDownload() wrapper page - found live the same day
		// (ralf: "PDF as only part - no body.eml" rendered a correctly-sized, correctly-typed,
		// correctly-blob:-sourced <embed> that stayed completely blank) that resolveBarePdfEmbed()
		// depends on this exact same page-wide grant too, unrelated to and pre-dating #125641
		// entirely (ticket #125171). object-src is otherwise never set at all anywhere, falling
		// back to the global default-src 'none' and blocking the embed outright. Found live
		// 2026-09-15 (ralf): "Loading plugin data from 'blob:...' violates ... default-src 'none'
		// ... object-src was not explicitly set". CSP is only actually enforced from the very FIRST
		// top-level page load of a session - mail's own later menuaction calls run via AJAX
		// template-fetches, far too late to affect an already-loaded document's enforced policy -
		// which is why this needs to be a hook (guaranteed to run on that first load) at all, the
		// same reason this connect-src grant already was one.
		Api\Header\ContentSecurityPolicy::add('object-src', ['blob:']);
		// Et2Description.wrapLink()'s <a target="..."> for this same attachment link apparently
		// doesn't always end up a genuine new top-level tab (found live 2026-09-15, ralf: the very
		// next CSP violation was frame-src, not a second object-src one) - whatever the exact
		// widget/template wiring, a <embed data-bare-pdf-base64>'s own blob: can end up navigated as
		// a FRAME too in some engines, which needs its own blob: grant same as object-src above, for
		// the identical reason.
		Api\Header\ContentSecurityPolicy::add('frame-src', ['blob:']);

		// Safari/WebKit categorizes the <embed>'s own blob: fetch under connect-src, not
		// object-src (found live 2026-09-15, ralf, Safari): "Refused to connect to blob:...
		// because it does not appear in the connect-src directive" - added directly to the
		// returned $sources below (this method's actual purpose), not via a separate add() call
		// like object-src/frame-src above, since connect-src's own hook-hosting call already
		// merges whatever this function returns.
		$sources = ['blob:'];
		foreach (Mail\Account::search(true, 'params') as $params)
		{
			// Stalwart class or a subclass of it, eg. hosting's managementserver_stalwart: the browser talks to Stalwart directly
			// and is blocked by this CSP otherwise, without any error on the server ("Failed to fetch" in the mail UI)
			if (!is_a($params['acc_imap_type'] ?? '', Mail\Imap\Stalwart::class, true) ||
				empty($params['acc_imap_host']) ||
				in_array($params['acc_imap_host'], ['mail', 'stalwart', 'internal.k8s.farm.egroupware.org'], true))
			{
				continue;
			}
			$is_http = ((int)$params['acc_imap_ssl'] & Mail\Account::PROTOCOL_MASK) === Mail\Account::JMAP_HTTP;
			// a CSP source without a port only matches the scheme's default port, eg. Stalwart on https://host:8443
			$port = (int)($params['acc_imap_port'] ?? 0);
			$host = $params['acc_imap_host'].($port && $port !== ($is_http ? 80 : 443) ? ':'.$port : '');
			$sources[] = ($is_http ? 'http' : 'https').'://'.$host;
			$sources[] = ($is_http ? 'ws' : 'wss').'://'.$host;
		}
		return array_unique($sources);
	}

	/**
	 * Called before displaying site configuration
	 *
	 * @param array $config
	 * @return array with additional config to merge and "sel_options" values
	 */
	public static function config(array $config)
	{
		return [
			'html_toolbar' => empty($config['html_toolbar']) ? join(',', Api\Etemplate\Widget\HtmlArea::$toolbar_default_list) : $config['html_toolbar'],
			'sel_options' => [
				'html_toolbar' => Api\Etemplate\Widget\HtmlArea::get_toolbar_as_selOptions()
			]
		];
	}
}