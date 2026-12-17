<?php
/**
 * EGgroupware admin - admin command: edit/add a group
 *
 * @link http://www.egroupware.org
 * @author Ralf Becker <RalfBecker-AT-outdoor-training.de>
 * @package admin
 * @copyright (c) 2007-16 by Ralf Becker <RalfBecker-AT-outdoor-training.de>
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @version $Id$
 */

use EGroupware\Api;

/**
 * admin command: edit/add a user
 */
class admin_cmd_edit_group extends admin_cmd
{
	/**
	 * Constructor
	 *
	 * @param string|int|array $account account name or id (!$account to add a new account), or array with all parameters
	 * @param array $set =null array with all data to change
	 */
	function __construct($account,$set=null)
	{
		if (!is_array($account))
		{
			$account = array(
				'account' => $account,
				'set' => $set,
			);
		}
		admin_cmd::__construct($account);
	}

	/**
	 * change the password of a given user
	 *
	 * @param boolean $check_only =false only run the checks (and throw the exceptions), but not the command itself
	 * @return string success message
	 * @throws Api\Exception\NoPermission\Admin
	 * @throws Api\Exception\WrongUserinput(lang("Unknown account: %1 !!!",$this->account),15);
	 */
	protected function exec($check_only=false)
	{
		// check creator is still admin and not explicitly forbidden to edit accounts/groups
		if ($this->creator) $this->_check_admin('group_access',$this->account ? 16 : 4);

		admin_cmd::_instanciate_accounts();

		$data = $this->set;

		if ($this->account)	// existing account
		{
			$data['account_id'] = admin_cmd::parse_account($this->account,false);
		}
		$data += array(
			'account_type' => 'g',
			'account_status' => 'A',	// not used, but so we do the same thing as the web-interface
			'account_expires' => -1,
		);
		if(!array_key_exists('account_email', $data))
        {
            $data['account_email'] = null;
        }
		if (!$data['account_lid'] && (!$this->account || !is_null($data['account_lid'])))
		{
			throw new Api\Exception\WrongUserinput(lang('You must enter a group name.'), 17);
		}
		if (!is_null($data['account_lid']) && ($id = admin_cmd::$accounts->name2id($data['account_lid'],'account_lid','g')) &&
			$id !== $data['account_id'])
		{
		    throw new Api\Exception\WrongUserinput(lang('That loginid has already been taken'), 11);
		}
		if (!$data['account_members'] && !$this->account)
		{
			throw new Api\Exception\WrongUserinput(lang('You must select at least one group member.'), 18);
		}
		if ($data['account_members'])
		{
			$data['account_members'] = admin_cmd::parse_accounts($data['account_members'],true);
		}
		if (isset($data['hidden']))
		{
			$data['hidden'] = admin_cmd::parse_boolean($data['hidden'],null);
		}
		if (($data['stalwart_sync'] ?? '') !== '' && !in_array($data['stalwart_sync'], [
				Api\Mail\Smtp\Stalwart::GROUP_SYNC_NONE,
				Api\Mail\Smtp\Stalwart::GROUP_SYNC_ACL,
				Api\Mail\Smtp\Stalwart::GROUP_SYNC_LIST,
				Api\Mail\Smtp\Stalwart::GROUP_SYNC_MAILBOX,
			], true))
		{
			throw new Api\Exception\WrongUserinput(lang('Invalid sync mode %1!', $data['stalwart_sync']), 22);
		}
		$this->checkStalwartName($data['account_lid'] ?? null, $data['account_id'] ?? 0);
		// only a changed email is submitted, an existing duplicate stays saveable
		if (!empty($data['account_email']) && ($group = static::groupUsingEmail($data['account_email'], $data['account_id'] ?? 0)))
		{
			throw new Api\Exception\WrongUserinput(lang('Email address %1 is already used by group %2!',
				$data['account_email'], Api\Accounts::id2name($group)), 26);
		}
		if (isset($data['account_aliases']))
		{
			$data['account_aliases'] = $this->checkAliases($data['account_aliases'], $data['account_id'] ?? 0,
				array_key_exists('account_email', (array)$this->set) ? $data['account_email'] :
					(!empty($data['account_id']) ? Api\Accounts::id2name($data['account_id'], 'account_email') : null));
		}
		if ($check_only) return true;

		if (($update = $this->account))
		{
			// invalidate account, before reading it, to code with changed to DB or LDAP outside EGw
			Api\Accounts::cache_invalidate($data['account_id']);
			if (!($old = admin_cmd::$accounts->read($data['account_id'])))
			{
				throw new Api\Exception\WrongUserinput(lang("Unknown account: %1 !!!",$this->account),15);
			}
			// as the current account class always sets all values, we have to add the not specified ones
			foreach($data as $name => &$value)
			{
				if (is_null($value)) $value = $old[$name];
			}
		}
		// must run AFTER the null-backfill above, not alongside the other validations further up -
		// account_email is only ever present in $data (the submitted diff, see
		// Groups::run_command()) when it actually CHANGED; an unrelated edit that leaves email
		// untouched has it backfilled from $old only by the loop just above, so checking it any
		// earlier always saw null/empty here regardless of the account's real, already-stored
		// email (found live, 2026-11-10: switching sync mode on a group that already had a real
		// email wrongly rejected as "needs an email address")
		if (in_array($data['stalwart_sync'] ?? null, [
				\EGroupware\Api\Mail\Smtp\Stalwart::GROUP_SYNC_LIST,
				\EGroupware\Api\Mail\Smtp\Stalwart::GROUP_SYNC_MAILBOX,
			], true) && empty($data['account_email']))
		{
			throw new Api\Exception\WrongUserinput(lang('This sync mode requires an email address - set one, or switch to a mode that does not need it.'), 19);
		}
		$this->checkEmailSyncMode($data);
		// Make sure we have lid for hook even if not changed, some backend require it
		if (empty($data['account_lid']))
		{
			$data['account_lid'] = admin_cmd::$accounts->id2name($data['account_id']);
		}
		if (!($data['account_id'] = admin_cmd::$accounts->save($data)))
		{
			//_debug_array($data);
			throw new Api\Db\Exception(lang("Error saving account!"),11);
		}
		// set deprecated name
		$data['account_name'] = $data['account_lid'];

		if ($update) $data['old_name'] = $old['account_lid'];	// make old name available for hooks
		$GLOBALS['hook_values'] =& $data;
		Api\Hooks::process($GLOBALS['hook_values']+array(
			'location' => $update ? 'editgroup' : 'addgroup'
		),False,True);	// called for every app now, not only enabled ones)

		if ($data['account_members'])
		{
			admin_cmd::$accounts->set_members($data['account_members'],$data['account_id']);
		}
		if (isset($data['hidden']))
		{
			admin_cmd::_instanciate_acl();
			if ($data['hidden'])
			{
				admin_cmd::$acl->add_repository('phpgwapi','hidden',$data['account_id'],1);
			}
			else
			{
				admin_cmd::$acl->delete_repository('phpgwapi','hidden',$data['account_id']);
			}
			// invalidate hidden groups cache
			Api\Accounts::cache_invalidate($data['account_id']);
		}
		// make new account_id available to caller
		$this->account = $data['account_id'];

		return lang("Group %1 %2", $data['account_lid'] ? $data['account_lid'] : Api\Accounts::id2name($this->account),
			$update ? lang('updated') : lang("created with id #%1", $this->account));
	}

	/**
	 * Check the aliases of a group: valid addresses, and on a domain Stalwart knows
	 *
	 * The Stalwart hook swallows its exceptions, so an unknown domain has to be refused here,
	 * otherwise the admin sees the group saved, but Stalwart is unchanged.
	 *
	 * @param string|string[] $aliases
	 * @param int $account_id 0 for a new group
	 * @param ?string $email primary email of the group
	 * @return string[] lower-case, unique addresses
	 * @throws Api\Exception\WrongUserinput
	 */
	protected function checkAliases($aliases, int $account_id, ?string $email=null) : array
	{
		$aliases = array_values(array_unique(array_filter(array_map(static fn($alias) => strtolower(trim($alias)),
			is_array($aliases) ? $aliases : explode(',', $aliases)))));

		$stalwart = null;
		foreach($aliases as $alias)
		{
			if (!filter_var($alias, FILTER_VALIDATE_EMAIL))
			{
				throw new Api\Exception\WrongUserinput(lang('Invalid email').': '.$alias, 20);
			}
			if (!empty($email) && $alias === strtolower(trim($email)))
			{
				throw new Api\Exception\WrongUserinput(lang('Alias %1 is the email address of the group itself!', $alias), 28);
			}
			// the list or mailbox of the other group would be overwritten or deleted
			if (($group = static::groupUsingEmail($alias, $account_id)))
			{
				throw new Api\Exception\WrongUserinput(lang('Email address %1 is already used by group %2!',
					$alias, Api\Accounts::id2name($group)), 27);
			}
			$stalwart ??= static::stalwartSmtp($account_id) ?? false;
			[, $domain] = explode('@', $alias);
			if ($stalwart && !$stalwart->domainIdOrAliasDomain($domain))
			{
				throw new Api\Exception\WrongUserinput(lang('Domain %1 of alias %2 is neither a domain nor an alias-domain of the mail server, it must be created first!',
					$domain, $alias), 21);
			}
		}
		return $aliases;
	}

	/**
	 * Other group using an address as its email or one of its aliases
	 *
	 * @param string $email
	 * @param int $account_id own group, 0 for a new one
	 * @return ?int account_id of the other group
	 */
	protected static function groupUsingEmail(string $email, int $account_id) : ?int
	{
		if (($id = (int)admin_cmd::$accounts->name2id($email, 'account_email', 'g')) < 0 && $id !== $account_id)
		{
			return $id;
		}
		// aliases, and the email of a group name2id() misses, as it returns a user with the same email first
		$db = $GLOBALS['egw']->db;
		foreach($db->select(Api\Mail\Smtp\Sql::TABLE, 'account_id', [
			Api\Db\SqlFragment::caseInsensitiveEquals($db, 'mail_value', $email),
			'mail_type' => [Api\Mail\Smtp\Sql::TYPE_ALIAS, Api\Mail\Smtp\Sql::TYPE_GROUP_ALIAS],
			Api\Db\SqlFragment::raw('account_id<0'),
			Api\Db\SqlFragment::raw('account_id<>'.$account_id),
		], __LINE__, __FILE__, false, '', Api\Mail\Smtp\Sql::APP) as $row)
		{
			return (int)$row['account_id'];
		}
		return null;
	}

	/**
	 * Refuse a group name, which makes the ACL identifier of a group ambiguous on Stalwart
	 *
	 * Stalwart\groupByAclIdentifier() strips the noreply- prefix and compares name2stalwart() names,
	 * so "foo" and "noreply-foo" or "Sales Team" and "sales_team" would resolve to the same group.
	 * Only checked for a new or changed name, so existing groups stay saveable.
	 *
	 * @param ?string $account_lid submitted name, null if unchanged
	 * @param int $account_id 0 for a new group
	 * @throws Api\Exception\WrongUserinput
	 */
	protected function checkStalwartName(?string $account_lid, int $account_id) : void
	{
		if ((string)$account_lid === '' || !static::stalwartSmtp($account_id))
		{
			return;
		}
		$name = Api\Mail\Smtp\Stalwart::name2stalwart($account_lid);
		if ($account_id && ($old = Api\Accounts::id2name($account_id)) && Api\Mail\Smtp\Stalwart::name2stalwart($old) === $name)
		{
			return;
		}
		if (str_starts_with($name, Api\Mail\Smtp\Stalwart::NON_MAILBOX_GROUP_PREFIX))
		{
			throw new Api\Exception\WrongUserinput(lang('A group name must not start with "%1", it is reserved for the mail server!',
				Api\Mail\Smtp\Stalwart::NON_MAILBOX_GROUP_PREFIX), 24);
		}
		foreach(admin_cmd::$accounts->search(['type' => 'groups', 'hidden' => null]) as $id => $group)
		{
			if ((int)$id !== $account_id && Api\Mail\Smtp\Stalwart::name2stalwart($group['account_lid']) === $name)
			{
				throw new Api\Exception\WrongUserinput(lang('The mail server can not distinguish group name %1 from the existing group %2!',
					$account_lid, $group['account_lid']), 25);
			}
		}
	}

	/**
	 * Refuse an email together with sync mode none or acl, which the group dialog does not allow either
	 *
	 * The dialog submits changed fields only and switches to list, when an email is entered:
	 * so a legacy group with email and stored mode none or acl stays saveable, as long as neither changes.
	 *
	 * @param array $data group data, unchanged fields filled from the stored ones
	 * @throws Api\Exception\WrongUserinput
	 */
	protected function checkEmailSyncMode(array $data) : void
	{
		$set = (array)$this->set;
		if (empty($data['account_email']) || (($set['stalwart_sync'] ?? '') === '' && empty($set['account_email'])))
		{
			return;
		}
		$mode = $set['stalwart_sync'] ?? null;
		// stored mode, without a stored one the hook defaults to list for a group with email
		if (($mode ?? '') === '' && !empty($data['account_id']) && ($smtp = static::stalwartSmtp($data['account_id'])))
		{
			$mode = $smtp->groupSyncMode($data['account_id'], $data['account_email'], false);
		}
		if (in_array($mode, [Api\Mail\Smtp\Stalwart::GROUP_SYNC_NONE, Api\Mail\Smtp\Stalwart::GROUP_SYNC_ACL], true))
		{
			throw new Api\Exception\WrongUserinput(lang('A group with an email address can only be synced as distribution list or shared mailbox!'), 23);
		}
	}

	/**
	 * Stalwart SMTP backend of the shared mail account the group hook would sync to (same search as Mail\Hooks)
	 *
	 * Also used by the group edit dialog, so it shows the sync fields exactly when they are validated here.
	 *
	 * @param int $account_id
	 * @return ?Api\Mail\Smtp\Stalwart
	 */
	public static function stalwartSmtp(int $account_id) : ?Api\Mail\Smtp\Stalwart
	{
		foreach(Api\Mail\Account::search($account_id, 'params') as $params)
		{
			if (Api\Mail\Account::is_multiple($params) &&
				is_a($params['acc_smtp_type'] ?? '', Api\Mail\Smtp\Stalwart::class, true))
			{
				return (new Api\Mail\Account($params))->smtpServer();
			}
		}
		return null;
	}

	/**
	 * Return a title / string representation for a given command, eg. to display it
	 *
	 * @return string
	 */
	function __tostring()
	{
		return lang('%1 group %2',$this->account ? lang('Edit') : lang('Add'),
			admin_cmd::display_account($this->account ? $this->account : $this->set['account_lid']));
	}

	/**
	 * Return (human readable) labels for keys of changes
	 *
	 * Reading them from admin.account template
	 *
	 * @return array
	 */
	function get_etemplate_name()
	{
		return ($GLOBALS['egw_info']['apps']['stylite'] ? 'stylite' : 'groups').'.group.edit';
	}

	/**
	 * Return (human readable) labels for keys of changes
	 *
	 * Reading them from admin.account template
	 *
	 * @return array
	 */
	function get_change_labels()
	{
		$labels = parent::get_change_labels();
		unset($labels['${row}[run]']);

		$labels['account_members'] = 'Members';
		$labels['account_email'] = 'Email';
		$labels['account_aliases'] = 'Aliases';

		return $labels;
	}
	/**
	 * Return widget types (indexed by field key) for changes
	 *
	 * Used by historylog widget to show the changes the command recorded.
	 */
	function get_change_widgets()
	{
		$widgets = parent::get_change_widgets();

		$widgets['account_id'] = 'integer';	// normally not displayed
		$widgets['run'] = 'select-app';

		return $widgets;
	}

	/**
	 * Return the whole object-data as array, it's a cast of the object to an array
	 *
	 * Reimplement to suppress data not relevant for groups, but historically stored
	 *
	 * @todo Fix command to store it's data in a more sane way, like we use it.
	 * @return array
	 */
	function as_array()
	{
		$data = parent::as_array();

		// for some reason old is stored under set
		if (isset($data['set']['old']))
		{
			$data['old'] = $data['set']['old'];
			unset($data['set']['old']);
		}
		if (!empty($data['set']['old_run']))
		{
			$data['old']['run'] = $data['set']['old_run'];
			usort($data['old']['run'], function($a, $b)
			{
				return strcasecmp(lang($a), lang($b));
			});
			unset($data['set']['old_run']);
		}
		if (!empty($data['set']['apps']))
		{
			$data['set']['run'] = array_diff(array_map(function($data)
			{
				return $data['run'] ? $data['appname'] : null;
			}, $data['set']['apps']), [null]);
			usort($data['set']['run'], function($a, $b)
			{
				return strcasecmp(lang($a), lang($b));
			});
			unset($data['set']['apps']);
		}

		// remove values not relevant to groups
		foreach(['old', 'set'] as $name)
		{
			$data[$name] = array_diff_key($data[$name] ?? [], array_flip([
				'account_pwd', 'account_status', 'account_type',
				'account_expires', 'account_primary_group',
				'account_lastlogin', 'account_lastloginfrom',
				'account_lastpwd_change', 'members-active',
				'account_firstname', 'account_lastname', 'account_fullname',
			]));
		}

		// remove unchanged values (null == '' and arrays might not be sorted)
		foreach($data['set'] as $name => $value)
		{
			if ($data['old'][$name] == $value ||
				is_array($value) && sort($value) && is_array($data['old'][$name]) && sort($data['old'][$name]) && $value == $data['old'][$name])
			{
				unset($data['old'][$name], $data['set'][$name]);
			}
		}
		return $data;
	}

}