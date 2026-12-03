<?php
/**
 * EGroupware API - Contacts history and notifications
 *
 * @link http://www.egroupware.org
 * @author Ralf Becker <RalfBecker-AT-outdoor-training.de>
 * @package api
 * @subpackage contacts
 * @copyright (c) 2007-16 by Ralf Becker <RalfBecker-AT-outdoor-training.de>
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @version $Id$
 */

namespace EGroupware\Api\Contacts;

use EGroupware\Api;

/**
 * Contacts history and notifications
 */
class Tracking extends Api\Storage\Tracking
{
	/**
	 * Addressbook preferences of a notification subscription
	 *
	 * They are read as effective preferences: user, group, default and forced preferences all apply.
	 */
	const PREF_ADDRESSBOOKS = 'notify_addressbooks';
	const PREF_CHANGETYPES = 'notify_changetypes';
	const PREF_MODIFIERS = 'notify_modifiers';
	const PREF_TEMPLATE = 'notify_template';
	/**
	 * Value of PREF_ADDRESSBOOKS to switch off notifications set as group or default preference
	 */
	const NONE = 'none';
	/**
	 * Values of PREF_CHANGETYPES
	 */
	const ADDED = 'added';
	const UPDATED = 'updated';
	const DELETED = 'deleted';
	/**
	 * How long the subscriptions are cached instance-wide, if no preference containing one changes
	 *
	 * Changes in group memberships and run rights are only noticed after that time.
	 */
	const SUBSCRIPTIONS_CACHE_TIME = 600;


	/**
	 * Application we are tracking (required!)
	 *
	 * @var string
	 */
	var $app = 'addressbook';
	/**
	 * Name of the id-field, used as id in the history log (required!)
	 *
	 * @var string
	 */
	var $id_field = 'id';
	/**
	 * Name of the field with the creator id, if the creator of an entry should be notified
	 *
	 * @var string
	 */
	var $creator_field = 'creator';
	/**
	 * Name of the field with the id(s) of assinged users, if they should be notified
	 *
	 * @var string
	 */
	var $assigned_field;
	/**
	 * Translate field-name to 2-char history status
	 *
	 * @var array
	 */
	var $field2history = array(
	);

	/**
	 * Should the user (passed to the track method or current user if not passed) be used as sender or get_config('sender')
	 *
	 * @var boolean
	 */
	var $prefer_user_as_sender = false;
	/**
	 * Instance of the bocontacts class calling us
	 *
	 * @access private
	 * @var \addressbook_bo
	 */
	var $contacts;

	/**
	 * Constructor
	 *
	 * @param Api\Contacts $bocontacts
	 * @return \tracker_tracking
	 */
	function __construct(Api\Contacts $bocontacts)
	{
		$this->contacts = $bocontacts;

		if (is_object($bocontacts->somain) && is_array($bocontacts->somain->db_cols))
		{
			$this->field2history = array_combine($bocontacts->somain->db_cols, $bocontacts->somain->db_cols);

			// no need to store these
			unset($this->field2history['modified']);
			unset($this->field2history['modifier']);
			unset($this->field2history['etag']);
			unset($this->field2history['creator']);
			unset($this->field2history['created']);
			unset($this->field2history['tz']);

			// we currently can only track text
			unset($this->field2history['jpegphoto']);
		}
		// custom fields are now handled by parent::__construct('addressbook')
		parent::__construct('addressbook');
	}

	/**
	 * Get a notification-config value
	 *
	 * @param string $name
	 * 	- 'copy' array of email addresses notifications should be copied too, can depend on $data
	 *  - 'lang' string lang code for copy mail
	 *  - 'sender' string send email address
	 * @param array $data current entry
	 * @param array $old =null old/last state of the entry or null for a new entry
	 * @return mixed
	 */
	function get_config($name,$data,$old=null)
	{
		unset($old);	// not used, but required by function signature

		switch($name)
		{
			case 'copy':
				if (!empty($data['is_contactform']))
				{
					$copy = preg_split('/, ?/',$data['email_contactform']);
					if  ($data['email_copytoreceiver']) $copy[] = $data['email'];
					return $copy;
				}
				break;

			case 'sender':
				if (!empty($data['is_contactform']))
				{
					return $data['email'] ? $data['n_given'].' '.$data['n_family'].' <'.$data['email'].'>' : null;
				}
				if ($this->subscriber)
				{
					if (($template = $this->subscriber_template($data)) && !empty($template['from']))
					{
						return $template['from'];
					}
					if (!empty($data['email']))
					{
						return Api\Mailer::add_personal($data['email'], $data['n_fn'] ?? '');
					}
				}
				break;
		}
		return null;
	}

	/**
	 * Subscription of the user currently notified by notify_subscribers(), or null
	 *
	 * @var ?array with values for keys "account_id", "template"
	 */
	protected $subscriber;

	/**
	 * Merged templates of this notification by account_id, false if the user has none or it can not be used
	 *
	 * @var array
	 */
	protected $subscriber_templates = [];

	/**
	 * Send notifications to the creator and copies, plus everyone who subscribed to changes of this contact
	 *
	 * @param array $data current entry
	 * @param ?array $old old/last state of the entry or null for a new entry
	 * @param ?boolean $deleted true if the entry got deleted or undeleted
	 * @param ?array $email_notified if present returns the emails notified, emails in that list are not notified
	 * @return boolean true on success, false on error (error messages are in $this->errors)
	 */
	public function do_notifications($data, $old, $deleted=null, &$email_notified=null)
	{
		$ok = parent::do_notifications($data, $old, $deleted, $email_notified);
		$errors = $this->errors;

		// the parent lists the current user's email to never notify him, a subscription can include own changes
		$own_email = $this->user ? $GLOBALS['egw']->accounts->id2name($this->user, 'account_email') : null;
		$email_notified = array_values(array_diff((array)$email_notified, [$own_email]));

		$this->notify_subscribers($data, $old, $deleted, $email_notified);

		$this->errors = array_merge($errors, $this->errors);
		return $ok && !$this->errors;
	}

	/**
	 * Notify the users whose notification preferences match a change of the contact
	 *
	 * Users need read rights for the contact, at the time of the change.
	 *
	 * @param array $data current entry
	 * @param ?array $old old/last state of the entry or null for a new entry
	 * @param ?boolean $deleted true if the entry got deleted or undeleted
	 * @param array &$email_notified emails already notified, notified ones get added
	 */
	protected function notify_subscribers(array $data, ?array $old, $deleted, array &$email_notified)
	{
		if (!($subscriptions = self::subscriptions())) return;

		$contact = $data + (array)$old;
		if (!isset($contact['owner'])) return;	// eg. only ids passed from delete(), nothing changed

		$addressbook = $contact['owner'].(!empty($contact['private']) ? 'p' : '');
		$changetype = !$old ? self::ADDED :
			($deleted && ($data['tid'] ?? null) === Api\Contacts::DELETED_TYPE ? self::DELETED : self::UPDATED);
		$modifier = (int)$this->user;
		$modifier_ids = $modifier ? array_merge([$modifier], (array)$GLOBALS['egw']->accounts->memberships($modifier, true)) : [];

		$notify_current_user = $this->notify_current_user;
		$this->notify_current_user = true;	// subscriptions can include own changes
		try
		{
			foreach($subscriptions as $account_id => $subscription)
			{
				if (!in_array($addressbook, $subscription['addressbooks'], true) ||
					$subscription['changetypes'] && !in_array($changetype, $subscription['changetypes'], true) ||
					$subscription['modifiers'] && !array_intersect($modifier_ids, $subscription['modifiers']) ||
					!($email = $GLOBALS['egw']->accounts->id2name($account_id, 'account_email')) ||
					in_array($email, $email_notified) ||
					!$this->contacts->check_perms(Api\Acl::READ, $contact, false, $account_id) ||
					!(int)$contact['owner'] && !self::sees_account($contact, $account_id))
				{
					continue;
				}
				$this->subscriber = ['account_id' => $account_id, 'template' => $subscription['template']];
				$this->ClearBodyCache();	// body depends on the user's template
				if ($this->send_notification($data, $old, $email, $account_id, null, true, $deleted))
				{
					$email_notified[] = $email;
				}
			}
		}
		finally
		{
			$this->subscriber = null;
			$this->subscriber_templates = [];
			$this->ClearBodyCache();
			$this->notify_current_user = $notify_current_user;
		}
	}

	/**
	 * Check a subscriber can see the contact of an account
	 *
	 * Contacts::check_perms() evaluates the account selection preference and admin rights of the current user,
	 * not of the subscriber, so the subscriber's own account selection is checked here.
	 * Admins of a restricted account selection see fewer accounts here, than they could read.
	 *
	 * @param array $contact contact of an account
	 * @param int $account_id subscriber
	 * @return bool
	 */
	protected static function sees_account(array $contact, int $account_id) : bool
	{
		if ((int)($contact['account_id'] ?? 0) === $account_id) return true;

		$prefs = (new Api\Preferences($account_id))->read_repository(false);
		switch($prefs['common']['account_selection'] ?? null)
		{
			case 'none':
				return false;
			case 'groupmembers':
				$accounts = $GLOBALS['egw']->accounts;
				return !empty($contact['account_id']) &&
					(bool)array_intersect((array)$accounts->memberships($account_id, true),
						(array)$accounts->memberships($contact['account_id'], true));
		}
		return true;
	}

	/**
	 * Get the notification subscriptions of all users
	 *
	 * Subscriptions are the effective addressbook preferences: a group, default or forced preference subscribes
	 * every user it applies to, unless the user (or forced preference) selects NONE as addressbook.
	 * Only users with run rights for the addressbook are included.
	 *
	 * @return array account_id => array with values for keys "addressbooks", "changetypes", "modifiers" and "template"
	 */
	public static function subscriptions() : array
	{
		static $signature = null;
		static $subscriptions = null;

		$db = $GLOBALS['egw']->db;
		$rows = [];
		foreach($db->select(Api\Preferences::TABLE, 'preference_owner,preference_value', [
			'preference_app' => 'addressbook',
			Api\Db\SqlFragment::raw('preference_value LIKE '.$db->quote('%'.self::PREF_ADDRESSBOOKS.'%')),
		], __LINE__, __FILE__) as $row)
		{
			$rows[(int)$row['preference_owner']] = $row['preference_value'];
		}
		if (!$rows) return [];

		ksort($rows);
		$new_signature = md5(json_encode($rows));
		if ($new_signature === $signature) return $subscriptions;
		$signature = $new_signature;

		return $subscriptions = Api\Cache::getInstance(__CLASS__, 'subscriptions-'.$signature, static function() use ($rows)
		{
			$accounts = $GLOBALS['egw']->accounts;
			$run_users = (array)$accounts->split_accounts('addressbook', 'accounts');

			if (isset($rows[Api\Preferences::DEFAULT_ID]) || isset($rows[Api\Preferences::FORCED_ID]))
			{
				$candidates = $run_users;
			}
			else
			{
				$candidates = [];
				foreach(array_keys($rows) as $owner)
				{
					if ($owner > 0)
					{
						$candidates[] = $owner;
					}
					elseif ($owner < Api\Preferences::DEFAULT_ID)	// groups are stored with offset DEFAULT_ID
					{
						$candidates = array_merge($candidates, (array)$accounts->members($owner - Api\Preferences::DEFAULT_ID, true));
					}
				}
				$candidates = array_intersect(array_unique($candidates), $run_users);
			}

			$subscriptions = [];
			foreach($candidates as $account_id)
			{
				if ((int)$account_id <= 0) continue;	// split_accounts() can contain a 0

				$prefs = (new Api\Preferences($account_id))->read_repository(false)['addressbook'] ?? [];
				$addressbooks = self::split_pref($prefs[self::PREF_ADDRESSBOOKS] ?? null);
				if (!$addressbooks || in_array(self::NONE, $addressbooks, true)) continue;

				$subscriptions[(int)$account_id] = [
					'addressbooks' => $addressbooks,
					'changetypes'  => self::split_pref($prefs[self::PREF_CHANGETYPES] ?? null),
					'modifiers'    => array_map('intval', self::split_pref($prefs[self::PREF_MODIFIERS] ?? null)),
					'template'     => (string)($prefs[self::PREF_TEMPLATE] ?? ''),
				];
			}
			return $subscriptions;
		}, [], self::SUBSCRIPTIONS_CACHE_TIME);
	}

	/**
	 * Split a multiselect preference into an array of strings
	 *
	 * @param string|array|null $value
	 * @return string[]
	 */
	protected static function split_pref($value) : array
	{
		if (!is_array($value))
		{
			$value = (string)$value === '' ? [] : explode(',', $value);
		}
		return array_values(array_filter(array_map('strval', $value), static fn($v) => $v !== ''));
	}

	/**
	 * Get the merged notification template of the subscriber currently notified
	 *
	 * The template is an eml file in the VFS, which the subscriber needs read rights for.
	 * From, subject and the text and html body can contain merge placeholders of the contact.
	 *
	 * @param array $data contact
	 * @return ?array with values for keys "from", "subject", "plain" and "html" or null to use the regular notification
	 */
	protected function subscriber_template(array $data) : ?array
	{
		if (empty($this->subscriber['template'])) return null;

		$account_id = $this->subscriber['account_id'];
		if (!isset($this->subscriber_templates[$account_id]))
		{
			try {
				$this->subscriber_templates[$account_id] = $this->read_template($this->subscriber['template'], $account_id, $data) ?: false;
			}
			catch (\Throwable $e) {
				error_log(__METHOD__."() template '{$this->subscriber['template']}' of user #$account_id: ".$e->getMessage());
				$this->subscriber_templates[$account_id] = false;
			}
		}
		return $this->subscriber_templates[$account_id] ?: null;
	}

	/**
	 * Read and merge an eml notification template
	 *
	 * @param string $path vfs path of the eml file
	 * @param int $account_id user who needs read rights for the file
	 * @param array $data contact
	 * @return ?array with values for keys "from", "subject", "plain" and "html" or null on error
	 */
	protected function read_template(string $path, int $account_id, array $data) : ?array
	{
		if (!Api\Vfs::check_access($path, Api\Vfs::READABLE, null, $account_id))
		{
			error_log(__METHOD__."() user #$account_id can not read notification template '$path'");
			return null;
		}
		// the current user might not be allowed to read it, the notified user is
		$is_root = Api\Vfs::$is_root;
		Api\Vfs::$is_root = true;
		try {
			$raw = file_get_contents(Api\Vfs::PREFIX.$path);
		}
		finally {
			Api\Vfs::$is_root = $is_root;
		}
		if (!$raw) return null;

		$headers = \Horde_Mime_Headers::parseHeaders($raw);
		$message = \Horde_Mime_Part::parseMessage($raw);
		$template = [
			// Horde parses From as address list, which drops placeholders like "{{n_fn}} <{{email}}>"
			'from'    => self::raw_header($raw, 'From'),
			'subject' => (string)$headers->getValue('Subject'),
		];
		foreach(['plain', 'html'] as $type)
		{
			$template[$type] = null;
			if (($id = $message->findBody($type)) !== null && ($part = $message->getPart($id)))
			{
				$template[$type] = \Horde_String::convertCharset($part->getContents(), $part->getCharset() ?: 'utf-8', 'utf-8');
			}
		}
		if (!isset($template['plain']) && !isset($template['html'])) return null;

		$merge = null;
		foreach($template as $name => &$value)
		{
			if (!isset($value) || (strpos($value, '{{') === false && strpos($value, '$$') === false)) continue;

			if (empty($data[$this->id_field])) return null;	// nothing to merge
			if (!isset($merge)) $merge = new Merge();

			$error = null;
			$value = $merge->merge_string($this->contact_placeholders_only($value, $account_id), [$data[$this->id_field]],
				$error, $name === 'html' ? 'text/html' : 'text/plain');
			if ($error)
			{
				error_log(__METHOD__."() merging notification template '$path': $error");
				return null;
			}
		}
		unset($value);

		// email addresses in from might be placeholders, check we still have one
		if ($template['from'] && strpos($template['from'], '@') === false)
		{
			$template['from'] = '';
		}
		return $template;
	}

	/**
	 * Get the unparsed, but unfolded and decoded value of a header
	 *
	 * @param string $raw message
	 * @param string $name header name
	 * @return string empty string, if the header does not exist
	 */
	protected static function raw_header(string $raw, string $name) : string
	{
		$header_block = preg_split('/\r?\n\r?\n/', $raw, 2)[0];
		if (!preg_match('/^'.preg_quote($name, '/').':[ \t]*(.*(?:\r?\n[ \t].*)*)/mi', $header_block, $matches))
		{
			return '';
		}
		return trim(\Horde_Mime::decode(preg_replace('/\r?\n[ \t]+/', ' ', $matches[1])));
	}

	/**
	 * Get the links for the notification
	 *
	 * The addressbook registers a JavaScript function as view, while notifications need the url parameters,
	 * so the link opens the contact for editing instead.
	 *
	 * @param array $data
	 * @param array $old
	 * @param int|string $receiver
	 * @return array[]
	 */
	protected function get_notification_link($data, $old, $receiver=null)
	{
		$links = parent::get_notification_link($data, $old, $receiver);
		foreach($links as &$link)
		{
			if ($link['app'] === $this->app && !is_array($link['view']))
			{
				$popup = null;
				$link['view'] = Api\Link::edit($this->app, $link['id'], $popup);
				$link['popup'] = $popup;
			}
		}
		return $links;
	}

	/**
	 * Remove all placeholders from a subscriber's template, which are not fields of the contact itself
	 *
	 * The template is merged with the rights of the user changing the contact, so placeholders of linked entries,
	 * calendar, sharing, the current user or expressions could reveal what the subscriber is not allowed to read.
	 * Kept are the contact fields, formatted addresses, categories, custom fields the subscriber can see,
	 * and the current date and time.
	 *
	 * @param string $content
	 * @param int $account_id subscriber
	 * @return string
	 */
	protected function contact_placeholders_only(string $content, int $account_id) : string
	{
		$allowed = array_merge(array_keys($this->contacts->contact_fields),
			['adr_one_formatted', 'adr_two_formatted', 'categories', 'date', 'datetime', 'time']);
		foreach(array_keys(Api\Storage\Customfields::get('addressbook', $account_id, null, null, null)) as $name)
		{
			$allowed[] = '#'.$name;
		}
		return preg_replace_callback('/\{\{(.*?)\}\}|\$\$(.*?)\$\$/s', static function(array $matches) use ($allowed)
		{
			$name = $matches[1] !== '' ? $matches[1] : ($matches[2] ?? '');
			return in_array($name, $allowed, true) ? $matches[0] : '';
		}, $content);
	}

	/**
	 * Get the body of the notification, using the template of a subscriber, if he has one
	 *
	 * @param boolean $html_email
	 * @param array $data
	 * @param array $old
	 * @param boolean $integrate_link
	 * @param int|string $receiver numeric account_id or email address
	 * @return string
	 */
	public function get_body($html_email, $data, $old, $integrate_link = true, $receiver=null)
	{
		if ($this->subscriber && ($template = $this->subscriber_template($data)))
		{
			if ($html_email)
			{
				return $template['html'] ?? nl2br(htmlspecialchars($template['plain']));
			}
			return $template['plain'] ?? Api\Mail\Html::convertHTMLToText($template['html']);
		}
		return parent::get_body($html_email, $data, $old, $integrate_link, $receiver);
	}

	/**
	 * Override changes to do some special handling of the text country field vs the country code
	 *
	 * If the country name was changed at all, use the translated name from the country code as the other value.
	 * Otherwise, use country code.
	 *
	 * @internal use only track($data,$old)
	 * @param array $data current entry
	 * @param ?array $old =null old/last state of the entry or null for a new entry
	 * @param boolean $deleted =null can be set to true to let the tracking know the item got deleted or undelted
	 * @param ?array $changed_fields =null changed fields from ealier call to $this->changed_fields($data,$old), to not compute it again
	 * @return int number of log-entries made
	 */
	protected function save_history(array $data, ?array $old=null, $deleted=null, ?array $changed_fields=null)
	{
		if (is_null($changed_fields))
		{
			$changed_fields = self::changed_fields($data,$old);
		}
		if (!$changed_fields) return 0;

		foreach(array('adr_one_countryname' => 'adr_one_countrycode', 'adr_two_countryname' => 'adr_two_countrycode') as $name => $code)
		{
			// Only codes involved, but old text name is automatically added when loaded
			if($old[$code] && $data[$code] && ($key = array_search($name, $changed_fields)) !== false)
			{
				unset($changed_fields[$key]);
				continue;
			}

			// Code and a text name
			if(in_array($name, $changed_fields) && in_array($code, $changed_fields))
			{
				if($data[$code])
				{
					$data[$name] = Api\Country::get_full_name($data[$code], true);
				}
				unset($changed_fields[array_search($code, $changed_fields)]);
			}
		}
		//error_log(__METHOD__.__LINE__.' ChangedFields:'.array2string($changed_fields));
		return parent::save_history($data,$old,$deleted,$changed_fields);
	}

	/**
	 * Get the modified / new message (1. line of mail body) for a given entry, can be reimplemented
	 *
	 * @param array $data
	 * @param array $old
	 * @param int|string $receiver nummeric account_id or email address
	 * @return string
	 */
	protected function get_message($data,$old,$receiver=null)
	{
		unset($receiver);	// not used, but required by function signature

		if (($data['tid'] ?? null) === Api\Contacts::DELETED_TYPE && ($old['tid'] ?? null) !== Api\Contacts::DELETED_TYPE)
		{
			return lang('Contact deleted by %1 at %2',
				Api\Accounts::username($data['modifier'] ?? $this->user),
				$this->datetime($data['modified'] ?? 'now'));
		}
		if (!$data['modified'] || !$old)
		{
			return lang('New contact submitted by %1 at %2',
				Api\Accounts::username($data['creator']),
				$this->datetime($data['created']));
		}
		return lang('Contact modified by %1 at %2',
			Api\Accounts::username($data['modifier']),
			$this->datetime($data['modified']));
	}

	/**
	 * Get the subject of the notification
	 *
	 * @param array $data
	 * @param array $old
	 * @param boolean $deleted =null can be set to true to let the tracking know the item got deleted or undelted
	 * @param int|string $receiver nummeric account_id or email address
	 * @return string
	 */
	protected function get_subject($data,$old,$deleted=null,$receiver=null)
	{
		unset($old, $deleted, $receiver);	// not used, but required by function signature

		if ($this->subscriber && ($template = $this->subscriber_template($data)) && $template['subject'] !== '')
		{
			return $template['subject'];
		}
		$prefix = '';
		if (!empty($data['is_contactform']))
		{
			$prefix = ($data['subject_contactform'] ? $data['subject_contactform'] : lang('Contactform')).': ';
		}
		return $prefix.$this->contacts->link_title($data);
	}

	/**
	 * Get the details of an entry
	 *
	 * @param array|object $data
	 * @param int|string $receiver nummeric account_id or email address
	 * @return array of details as array with values for keys 'label','value','type'
	 */
	function get_details($data,$receiver=null)
	{
		foreach($this->contacts->contact_fields as $name => $label)
		{
			if (!$data[$name] && $name != 'owner') continue;

			switch($name)
			{
				case 'n_prefix': case 'n_given': case 'n_middle': case 'n_family': case 'n_suffix':	// already in n_fn
				case 'n_fileas': case 'id': case 'tid':
					break;
				case 'created': case 'modified':
					$details[$name] = array(
						'label' => $label,
						'value' => $this->datetime($data[$name]),
					);
					break;
				case 'bday':
					if ($data[$name])
					{
						$details[$name] = array(
							'label' => $label,
							'value' => Api\DateTime::to($data[$name], true),
						);
					}
					break;
				case 'owner': case 'creator': case 'modifier':
					$details[$name] = array(
						'label' => $label,
						'value' => Api\Accounts::username($data[$name]),
					);
					break;
				case 'cat_id':
					if ($data[$name])
					{
						$cats = array();
						foreach(is_array($data[$name]) ? $data[$name] : explode(',',$data[$name]) as $cat_id)
						{
							$cats[] = $GLOBALS['egw']->cats->id2name($cat_id);
						}
						$details[$name] = array(
							'label' => $label,
							'value' => implode(', ',$cats),
						);
					}
				case 'note':
					$details[$name] = array(
						'label' => $label,
						'value' => $data[$name],
						'type'  => 'multiline',
					);
					break;
				default:
					$details[$name] = array(
						'label' => $label,
						'value' => $data[$name],
					);
					break;
			}
		}
		// add custom fields for given type
		$details += $this->get_customfields($data, $data['tid'], $receiver);

		return $details;
	}
}