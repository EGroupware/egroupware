<?php
/**
 * EGroupware Addressbook: notifications about changed contacts, subscribed via the addressbook preferences
 *
 * @link https://www.egroupware.org
 * @package addressbook
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Addressbook;

require_once realpath(__DIR__.'/../../api/tests/AppTest.php');
require_once realpath(__DIR__.'/../../api/tests/AclFixtureTrait.php');

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\Contacts;
use EGroupware\Api\Contacts\Tracking;

/**
 * Records the notifications to subscribers, with sender, subject and text body, instead of sending them
 */
class RecordingTracking extends Tracking
{
	/** @var array[] */
	public $sent = [];

	public function send_notification($data, $old, $email, $user_or_lang, $check=null, $assignment_changed=true, $deleted=null)
	{
		if (!$this->subscriber) return false;	// only record subscriptions

		$this->sent[] = [
			'account_id' => $user_or_lang,
			'email'      => $email,
			'sender'     => $this->get_sender($data, $old, true, $user_or_lang),
			'subject'    => $this->get_subject($data, $old, $deleted, $user_or_lang),
			'body'       => $this->get_body(false, $data, $old, false, $user_or_lang),
			'links'      => $this->get_notification_link($data, $old, $user_or_lang),
		];
		return true;
	}
}

/**
 * A contact in the addressbook of a test user (owner) gets added, changed and deleted by the test user, with real
 * grants and real preferences of further test users subscribing to notifications.
 */
class ContactNotificationSubscriptionTest extends \EGroupware\Api\AppTest
{
	use AclFixtureTrait;

	/** @var int addressbook owner */
	protected $owner;
	/** @var int subscriber with read rights for the owner's addressbook */
	protected $subscriber;
	/** @var Contacts */
	protected $contacts;
	/** @var RecordingTracking */
	protected $tracking;
	/** @var int[] */
	protected $contact_ids = [];
	/** @var array original preferences [owner, app, value or null] */
	protected $pref_originals = [];
	/** @var string[] vfs files to remove */
	protected $files = [];

	protected function setUp() : void
	{
		parent::setUp();
		$this->owner = $this->createTestAccount();
		$this->subscriber = $this->createTestAccount();
		foreach([$this->owner, $this->subscriber] as $account_id)
		{
			$this->asAdmin(static function() use ($account_id)
			{
				$account = $GLOBALS['egw']->accounts->read($account_id);
				$account['account_email'] = $account['account_lid'].'@example.invalid';
				$GLOBALS['egw']->accounts->save($account);
			});
			Api\Accounts::cache_invalidate($account_id);
			$this->assertNotEmpty($GLOBALS['egw']->accounts->id2name($account_id, 'account_email'),
				'fixture: test accounts need an email address');
		}
		// test user adds and edits contacts in the owner's addressbook, subscriber can read them
		$this->grantToCurrentUser('addressbook', $this->owner, Acl::READ|Acl::ADD|Acl::EDIT|Acl::DELETE);
		$this->setAcl('addressbook', $this->subscriber, $this->owner, Acl::READ);

		// notification defaults or forced values of the instance must not change what the tests expect
		$no_notifications = array_fill_keys([Tracking::PREF_ADDRESSBOOKS, Tracking::PREF_CHANGETYPES,
			Tracking::PREF_MODIFIERS, Tracking::PREF_TEMPLATE], null);
		$this->setPrefs(Api\Preferences::DEFAULT_ID, $no_notifications);
		$this->setPrefs(Api\Preferences::FORCED_ID, $no_notifications);

		$this->contacts = new Contacts();	// reads the grants
		Api\Accounts::cache_invalidate();	// run rights of the new accounts
		$this->tracking = new RecordingTracking($this->contacts);
		(new \ReflectionProperty(Contacts::class, 'tracking'))->setValue($this->contacts, $this->tracking);
	}

	protected function tearDown() : void
	{
		foreach(array_reverse($this->pref_originals) as [$owner, $value, $app])
		{
			$where = ['preference_owner' => $owner, 'preference_app' => $app];
			$GLOBALS['egw']->db->delete(Api\Preferences::TABLE, $where, __LINE__, __FILE__);
			if ($value !== null)
			{
				$GLOBALS['egw']->db->insert(Api\Preferences::TABLE, ['preference_value' => $value], $where, __LINE__, __FILE__);
			}
			Api\Cache::unsetInstance(Api\Preferences::class, $owner);
		}
		if ($this->contact_ids)
		{
			foreach(['egw_addressbook_extra', 'egw_addressbook2list', 'egw_addressbook'] as $table)
			{
				$GLOBALS['egw']->db->delete($table, ['contact_id' => $this->contact_ids], __LINE__, __FILE__, 'addressbook');
			}
		}
		if ($this->files)
		{
			Api\Vfs::$is_root = true;
			foreach($this->files as $path) Api\Vfs::unlink($path);
			Api\Vfs::$is_root = false;
		}
		$this->restoreAclFixtures();
		parent::tearDown();
	}

	/**
	 * Set preferences of a user, group or the default ones, restored in tearDown()
	 *
	 * @param int $owner account_id or Api\Preferences::DEFAULT_ID
	 * @param array $prefs
	 * @param string $app
	 */
	protected function setPrefs(int $owner, array $prefs, string $app='addressbook') : void
	{
		if ($owner < 0 && $owner != Api\Preferences::DEFAULT_ID && $owner != Api\Preferences::FORCED_ID)
		{
			$owner += Api\Preferences::DEFAULT_ID;	// groups are stored with that offset
		}
		$where = ['preference_owner' => $owner, 'preference_app' => $app];
		$original = $GLOBALS['egw']->db->select(Api\Preferences::TABLE, 'preference_value', $where, __LINE__, __FILE__)->fetchColumn();
		$this->pref_originals[] = [$owner, $original === false ? null : $original, $app];

		$value = array_filter(array_merge($original ? (array)json_decode($original, true) : [], $prefs), static fn($v) => $v !== null);	// null unsets
		$GLOBALS['egw']->db->insert(Api\Preferences::TABLE, ['preference_value' => json_encode($value)], $where, __LINE__, __FILE__);
		Api\Cache::unsetInstance(Api\Preferences::class, $owner);
	}

	protected function saveContact(array $contact) : array
	{
		$contact += ['owner' => $this->owner, 'n_family' => 'NotificationTest', 'n_given' => 'Nora', 'email' => 'nora@example.invalid'];
		$id = $this->contacts->save($contact);
		$this->assertNotEmpty($id, 'could not save the contact: '.$this->contacts->error);
		if (!in_array($id, $this->contact_ids)) $this->contact_ids[] = (int)$id;
		return $this->contacts->read($id);
	}

	protected function notified() : array
	{
		return array_map(static fn($sent) => $sent['account_id'], $this->tracking->sent);
	}

	public function testSubscriberGetsNotifiedAboutNewContact()
	{
		$this->setPrefs($this->subscriber, [Tracking::PREF_ADDRESSBOOKS => (string)$this->owner]);

		$this->saveContact([]);

		$this->assertSame([$this->subscriber], $this->notified());
		$sent = $this->tracking->sent[0];
		$this->assertStringContainsString('nora@example.invalid', $sent['sender'], 'sender is the contact');
		$this->assertStringContainsString('Nora NotificationTest', $sent['sender']);
		$this->assertStringContainsString('NotificationTest', $sent['body']);
		// notifications render the link from url parameters, the addressbook's view is a JavaScript function
		$this->assertIsArray($sent['links'][0]['view'] ?? null, 'link to the contact as url parameters');
		$this->assertEquals($sent['links'][0]['id'], $sent['links'][0]['view']['contact_id'] ?? null);
	}

	public function testOtherAddressbookIsNotNotified()
	{
		$this->setPrefs($this->subscriber, [Tracking::PREF_ADDRESSBOOKS => (string)$GLOBALS['egw_info']['user']['account_id']]);

		$this->saveContact([]);

		$this->assertSame([], $this->notified());
	}

	public function testNoNotificationWithoutReadRights()
	{
		$this->setAcl('addressbook', $this->subscriber, $this->owner, 0);
		$this->setPrefs($this->subscriber, [Tracking::PREF_ADDRESSBOOKS => (string)$this->owner]);

		$this->saveContact([]);

		$this->assertSame([], $this->notified());
	}

	public function testChangeTypes()
	{
		$this->setPrefs($this->subscriber, [
			Tracking::PREF_ADDRESSBOOKS => (string)$this->owner,
			Tracking::PREF_CHANGETYPES  => Tracking::UPDATED.','.Tracking::DELETED,
		]);
		$contact = $this->saveContact([]);
		$this->assertSame([], $this->notified(), 'adding was not subscribed');

		$contact['n_given'] = 'Nina';
		$this->saveContact($contact);
		$this->assertSame([$this->subscriber], $this->notified(), 'update');

		$this->saveContact($this->contacts->read($contact['id']));
		$this->assertCount(1, $this->tracking->sent, 'saving without a change notifies nobody');

		$this->assertNotEmpty($this->contacts->delete($contact['id']));
		$this->assertSame([$this->subscriber, $this->subscriber], $this->notified(), 'delete');
		$this->assertStringContainsString('deleted', strtolower($this->tracking->sent[1]['body']));
	}

	public function testModifiers()
	{
		$this->setPrefs($this->subscriber, [
			Tracking::PREF_ADDRESSBOOKS => (string)$this->owner,
			Tracking::PREF_MODIFIERS    => (string)$this->owner,
		]);
		$this->saveContact([]);
		$this->assertSame([], $this->notified(), 'test user is not a selected modifier');

		$this->setPrefs($this->subscriber, [
			Tracking::PREF_MODIFIERS => $this->owner.','.$GLOBALS['egw_info']['user']['account_primary_group'],
		]);
		$this->saveContact([]);
		$this->assertSame([$this->subscriber], $this->notified(), 'test user is member of a selected group');
	}

	public function testOwnChangesAreNotifiedToo()
	{
		$this->setPrefs($GLOBALS['egw_info']['user']['account_id'], [Tracking::PREF_ADDRESSBOOKS => (string)$this->owner]);

		$this->saveContact([]);

		$this->assertSame([(int)$GLOBALS['egw_info']['user']['account_id']], array_map('intval', $this->notified()));
	}

	public function testDefaultPreferenceCanBeSwitchedOffWithNone()
	{
		$this->setPrefs(Api\Preferences::DEFAULT_ID, [Tracking::PREF_ADDRESSBOOKS => (string)$this->owner]);
		$this->setPrefs($GLOBALS['egw_info']['user']['account_id'], [Tracking::PREF_ADDRESSBOOKS => Tracking::NONE]);

		$this->saveContact([]);
		$this->assertContains($this->subscriber, $this->notified(), 'default preference subscribes');
		$this->assertNotContains((int)$GLOBALS['egw_info']['user']['account_id'], array_map('intval', $this->notified()),
			'"None" switches the default preference off');
	}

	public function testTemplate()
	{
		$lid = $GLOBALS['egw']->accounts->id2name($this->subscriber);
		$path = "/home/$lid/notification-test.eml";
		Api\Vfs::$is_root = true;
		try {
			$this->assertNotFalse(file_put_contents(Api\Vfs::PREFIX.$path, implode("\r\n", [
				'From: About {{n_given}} <{{email}}>',
				'Subject: Changed: {{n_family}}',
				'MIME-Version: 1.0',
				'Content-Type: text/plain; charset=utf-8',
				'',
				'Contact {{n_given}} {{n_family}} changed.',
				'',
			])));
			Api\Vfs::chown($path, $this->subscriber);
		}
		finally {
			Api\Vfs::$is_root = false;
		}
		$this->files[] = $path;
		$this->setPrefs($this->subscriber, [
			Tracking::PREF_ADDRESSBOOKS => (string)$this->owner,
			Tracking::PREF_TEMPLATE     => $path,
		]);

		$contact = $this->saveContact([]);

		$this->assertSame([$this->subscriber], $this->notified());
		$sent = $this->tracking->sent[0];
		$this->assertSame('Changed: NotificationTest', $sent['subject']);
		$this->assertStringContainsString('About Nora', $sent['sender'], 'From of the template');
		$this->assertStringContainsString('nora@example.invalid', $sent['sender']);
		$this->assertStringContainsString('Contact Nora NotificationTest changed.', $sent['body']);

		// a deleted contact is still merged into the template
		$this->assertNotEmpty($this->contacts->delete($contact['id']));
		$this->assertSame([$this->subscriber, $this->subscriber], $this->notified());
		$this->assertSame('Changed: NotificationTest', $this->tracking->sent[1]['subject']);
		$this->assertStringContainsString('Contact Nora NotificationTest changed.', $this->tracking->sent[1]['body']);
	}

	public function testTemplateTheSubscriberCanNotReadIsIgnored()
	{
		$lid = $GLOBALS['egw']->accounts->id2name($this->owner);
		$path = "/home/$lid/notification-test.eml";
		Api\Vfs::$is_root = true;
		try {
			$this->assertNotFalse(file_put_contents(Api\Vfs::PREFIX.$path, "Subject: Secret\r\n\r\nSecret\r\n"));
			Api\Vfs::chown($path, $this->owner);
			Api\Vfs::chmod($path, 0600);
		}
		finally {
			Api\Vfs::$is_root = false;
		}
		$this->files[] = $path;
		$this->setPrefs($this->subscriber, [
			Tracking::PREF_ADDRESSBOOKS => (string)$this->owner,
			Tracking::PREF_TEMPLATE     => $path,
		]);

		$this->saveContact([]);

		$this->assertSame([$this->subscriber], $this->notified());
		$this->assertStringNotContainsString('Secret', $this->tracking->sent[0]['subject'].$this->tracking->sent[0]['body']);
	}

	/**
	 * The template is merged with the rights of the user changing the contact, so it may only use the contact's fields
	 */
	public function testTemplateOnlyMergesTheContactsOwnFields()
	{
		$lid = $GLOBALS['egw']->accounts->id2name($this->subscriber);
		$path = "/home/$lid/notification-test.eml";
		Api\Vfs::$is_root = true;
		try {
			$this->assertNotFalse(file_put_contents(Api\Vfs::PREFIX.$path, implode("\r\n", [
				'Subject: Changed',
				'Content-Type: text/plain; charset=utf-8',
				'',
				'Name {{n_family}}, modifier [{{user/account_lid}}], links [{{links}}], event [$$calendar/1/title$$], if [$$IF n_family~NotificationTest~yes~no$$]',
				'',
			])));
			Api\Vfs::chown($path, $this->subscriber);
		}
		finally {
			Api\Vfs::$is_root = false;
		}
		$this->files[] = $path;
		$this->setPrefs($this->subscriber, [
			Tracking::PREF_ADDRESSBOOKS => (string)$this->owner,
			Tracking::PREF_TEMPLATE     => $path,
		]);

		$this->saveContact([]);

		$this->assertSame([$this->subscriber], $this->notified());
		$this->assertStringContainsString('Name NotificationTest, modifier [], links [], event [], if []',
			$this->tracking->sent[0]['body']);
	}

	/**
	 * Contacts of accounts are only notified to subscribers whose account selection lets them see the account
	 */
	public function testAccountContactsRespectTheSubscribersAccountSelection()
	{
		// the current user may see all accounts, which Contacts::check_perms() uses for every user
		$account_selection = $GLOBALS['egw_info']['user']['preferences']['common']['account_selection'] ?? null;
		$GLOBALS['egw_info']['user']['preferences']['common']['account_selection'] = 'selectbox';
		try {
			$this->assertAccountContactNotifications();
		}
		finally {
			$GLOBALS['egw_info']['user']['preferences']['common']['account_selection'] = $account_selection;
		}
	}

	protected function assertAccountContactNotifications()
	{
		$this->setPrefs($this->subscriber, [Tracking::PREF_ADDRESSBOOKS => '0']);
		$account_contact = [
			'id' => 0, 'owner' => 0, 'account_id' => $this->owner, 'n_fn' => 'Owner Account',
			'n_family' => 'Account', 'email' => 'owner@example.invalid',
		];
		$notify = function() use ($account_contact)
		{
			$this->tracking->sent = [];
			$email_notified = [];
			$method = new \ReflectionMethod($this->tracking, 'notify_subscribers');
			$method->invokeArgs($this->tracking, [$account_contact, ['n_family' => 'Old'] + $account_contact, false, &$email_notified]);
			return $this->notified();
		};
		$this->tracking->user = (int)$GLOBALS['egw_info']['user']['account_id'];	// set by track()
		$this->setPrefs($this->subscriber, ['account_selection' => 'selectbox'], 'common');
		$this->assertSame([$this->subscriber], $notify(), 'subscriber can see all accounts');

		$this->setPrefs($this->subscriber, ['account_selection' => 'none'], 'common');
		$this->assertSame([], $notify(), 'subscriber can not see any account');
	}
}
