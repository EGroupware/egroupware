<?php

/**
 * Tests for edit group command
 *
 * It would be good to check to see if the hooks get called, but that's impossible
 * with static hook calls.
 * 
 * @link http://www.egroupware.org
 * @author Nathan Gray
 * @copyright (c) 2018  Nathan Gray
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

// test base providing common stuff
require_once __DIR__.'/CommandBase.php';

use EGroupware\Api;

class GroupCommandTest extends CommandBase {

	// User for testing
	protected $account_id;

	// Define group details once, then modify as needed for tests
	protected $group = array(
		'account_lid' => 'Group Command Test',
		'account_members' => array()
	);

	protected function setUp() : void
	{
		// Can't set this until now - value is not available
		$this->group['account_members'] = array($GLOBALS['egw_info']['user']['account_id']);

		if(($account_id = $GLOBALS['egw']->accounts->name2id($this->group['account_lid'])))
		{
			// Delete if there in case something went wrong
			$GLOBALS['egw']->accounts->delete($account_id);
		}
	}
	protected function tearDown() : void
	{
		// Delete the accounts we created
		if($this->group_id)
		{
			// sync mode and alias rows, written by the tests below (hooks are off)
			$GLOBALS['egw']->db->delete(Api\Mail\Smtp\Sql::TABLE, ['account_id' => $this->group_id], __LINE__, __FILE__, Api\Mail\Smtp\Sql::APP);
			$GLOBALS['egw']->accounts->delete($this->group_id);
		}
		if($this->account_id)
		{
			$GLOBALS['egw']->accounts->delete($this->account_id);
		}
		parent::tearDown();
	}

	/**
	 * Test that adding a group works when we give it what it needs
	 */
	public function testAddGroup()
	{
		// Set up
		$pre_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));
		$log_count = $this->get_log_count();

		// Execute
		// admin_cmd_edit_group requires the CURRENT session to be a real admin
		$this->asAdmin(function() use (&$command)
		{
			$command = new admin_cmd_edit_group(false, $this->group);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();
			$this->group_id = $command->account;
		});

		// Check
		$post_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));

		$this->assertNotEmpty($this->group_id, 'Did not create test group account');
		$this->assertEquals(count($pre_search) + 1, count($post_search), 'Should have one more account than before');
		$this->assertArrayHasKey($this->group_id, $post_search);
		$this->assertGreaterThan($log_count, $this->get_log_count(), "Command ($command) did not log");
	}

	/**
	 * Try to add a new group with the same name as existing group.  It should
	 * throw an exception
	 */
	public function testGroupAlreadyExists()
	{
		// Set up
		$pre_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));
		$this->expectException(Api\Exception\WrongUserinput::class);

		// Execute
		// admin_cmd_edit_group requires the CURRENT session to be a real admin. This call is
		// expected to throw.
		$this->account['account_lid'] = 'Default';
		$this->asAdmin(function()
		{
			$command = new admin_cmd_edit_group(false, $this->account);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();
			$this->group_id = $command->account;
		});

		// Check
		$post_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));
		$this->assertEquals(count($pre_search), count($post_search), 'Should have same number of accounts as before');
	}

	/**
	 * Try to add a new group without specifying the name.  It should throw an
	 * exception
	 */
	public function testNameMissing()
	{
		// Set up
		$pre_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));
		$this->expectException(Api\Exception\WrongUserinput::class);
		$account = $this->group;
		unset($account['account_lid']);

		// Execute
		// admin_cmd_edit_group requires the CURRENT session to be a real admin. This call is
		// expected to throw.
		$this->asAdmin(function() use ($account)
		{
			$command = new admin_cmd_edit_group(false, $account);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();
			$this->group_id = $command->account;
		});

		// Check
		$post_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));
		$this->assertEquals(count($pre_search), count($post_search), 'Should have same number of accounts as before');
	}

	/**
	 * Try to add a new group without specifying members.  It should throw
	 * an exception
	 */
	public function testMembersMissing()
	{
		// Set up
		$pre_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));
		$this->expectException(Api\Exception\WrongUserinput::class);
		$account = $this->group;
		unset($account['account_members']);

		// Execute
		// admin_cmd_edit_group requires the CURRENT session to be a real admin. This call is
		// expected to throw.
		$this->asAdmin(function() use ($account)
		{
			$command = new admin_cmd_edit_group(false, $account);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();
			$this->group_id = $command->account;
		});

		// Check
		$post_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));
		$this->assertEquals(count($pre_search), count($post_search), 'Should have same number of accounts as before');
	}

	/**
	 * Test adding & removing a new member
	 *
	 */
	// This dependency fails locally
	//#[\PHPUnit\Framework\Attributes\DependsExternal('UserCommandTest', 'testAddUser')]
	public function testChangeMembers()
	{
		// Set up
		// Make a new user so it doesn't matter if something goes wrong
		$account = array(
			'account_lid' => 'test_user',
			'account_firstname' => 'TestUser',
			'account_lastname' => 'Test',
			'account_primary_group' => 'Default',
			'account_groups' => array('Default')
		);

		if(($account_id = $GLOBALS['egw']->accounts->name2id($account['account_lid'])))
		{
			// Delete if there in case something went wrong
			$GLOBALS['egw']->accounts->delete($account_id);
		}

		// admin_cmd_edit_user/_edit_group require the CURRENT session to be a real admin.
		// Everything that runs as admin, including the in-between assertions, stays inside
		// the callback.
		$this->asAdmin(function() use ($account, &$command, &$pre_search, &$log_count)
		{
			$command = new admin_cmd_edit_user(false, $account);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();
			$this->account_id = $command->account;

			$command = new admin_cmd_edit_group(false, $this->group);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();
			$this->group_id = $command->account;

			// Count accounts
			$pre_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));
			$log_count = $this->get_log_count();

			// Execute
			$account = $this->group;
			$account['account_members'][] = $this->account_id;
			$command = new admin_cmd_edit_group($this->group_id, $account);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();

			// Check
			$post_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));
			$this->assertEquals(count($pre_search), count($post_search), 'Should have same number of accounts as before');
			$this->assertGreaterThan($log_count, $this->get_log_count(), "Command ($command) did not log");

			// Now remove
			$pre_search = $post_search;
			$log_count = $this->get_log_count();

			$account = $this->group;
			$command = new admin_cmd_edit_group($this->group_id, $account);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();

			$post_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));
			$this->assertEquals(count($pre_search), count($post_search), 'Should have same number of accounts as before');
			$this->assertGreaterThan($log_count, $this->get_log_count(), "Command ($command) did not log");
		});
	}

	/**
	 * Run admin_cmd_edit_group for a NEW group (the test group) with the given extra values, as admin
	 *
	 * All cases below fail validation before the account is saved, so pass = the expected exception code
	 * and no group was created (tearDown() would delete it otherwise).
	 */
	private function addGroupAsAdmin(array $set) : void
	{
		$this->asAdmin(function() use ($set)
		{
			$command = new admin_cmd_edit_group(false, $set + $this->group);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();
			$this->group_id = $command->account;
		});
	}

	/**
	 * An alias which is not an email address is refused (code 20), before anything is saved
	 */
	public function testInvalidAliasIsRefused()
	{
		$this->expectException(Api\Exception\WrongUserinput::class);
		$this->expectExceptionCode(20);
		$this->addGroupAsAdmin(['account_aliases' => ['no-email-address', 'valid@example.org']]);
	}

	/**
	 * An alias on a domain the Stalwart server does not know is refused (code 21): the Stalwart hook swallows
	 * its exceptions, so without this check the admin would see the group saved, but Stalwart unchanged.
	 *
	 * The shared Stalwart account may be valid for some groups only, so it is searched over all accounts and
	 * handed to checkAliases() via a subclass - no group is read or saved. A known domain (the account's own) passes.
	 * Needs a shared mail account with Stalwart as SMTP backend (live JMAP lookup of the domain), skipped otherwise.
	 */
	public function testAliasOnUnknownDomainIsRefused()
	{
		$stalwart = $this->asAdmin(function()
		{
			foreach(Api\Mail\Account::search(false, 'params') as $params)
			{
				if (Api\Mail\Account::is_multiple($params) &&
					is_a($params['acc_smtp_type'] ?? '', Api\Mail\Smtp\Stalwart::class, true))
				{
					return (new Api\Mail\Account($params))->smtpServer();
				}
			}
			return null;
		});
		if (!$stalwart)
		{
			$this->markTestSkipped('No shared mail account with Stalwart as SMTP backend');
		}
		$command = new class(false, []) extends admin_cmd_edit_group
		{
			public static $stalwart;
			public static function stalwartSmtp(int $account_id) : ?Api\Mail\Smtp\Stalwart
			{
				return self::$stalwart;
			}
			public function checkAliasesForTest(array $aliases) : array
			{
				return $this->checkAliases($aliases, 0);
			}
		};
		$command::$stalwart = $stalwart;
		$domain = (fn() => $this->defaultDomain)->call($stalwart);

		$this->assertSame(['info@'.strtolower($domain)], $command->checkAliasesForTest([' Info@'.$domain]));

		$this->expectException(Api\Exception\WrongUserinput::class);
		$this->expectExceptionCode(21);
		$command->checkAliasesForTest(['info@'.$domain, 'info@unknown-domain.invalid']);
	}

	/**
	 * Distribution list and shared mailbox need an email (code 19) - the dialog marks the email required for them,
	 * this is the server-side check behind it
	 */
	public function testListModeNeedsAnEmail()
	{
		$this->expectException(Api\Exception\WrongUserinput::class);
		$this->expectExceptionCode(19);
		$this->addGroupAsAdmin(['stalwart_sync' => \EGroupware\Api\Mail\Smtp\Stalwart::GROUP_SYNC_LIST]);
	}

	/**
	 * Only the four sync modes are accepted (code 22)
	 */
	public function testInvalidSyncModeIsRefused()
	{
		$this->expectException(Api\Exception\WrongUserinput::class);
		$this->expectExceptionCode(22);
		$this->addGroupAsAdmin(['stalwart_sync' => 'bogus']);
	}

	/**
	 * Setting none or acl together with an email is refused (code 23), the dialog disables these modes for a group with email
	 */
	public function testEmailWithAclModeIsRefused()
	{
		$this->expectException(Api\Exception\WrongUserinput::class);
		$this->expectExceptionCode(23);
		$this->addGroupAsAdmin(['stalwart_sync' => Api\Mail\Smtp\Stalwart::GROUP_SYNC_ACL, 'account_email' => $this->uniqueEmail()]);
	}

	private function uniqueEmail() : string
	{
		return 'group-command-test-'.uniqid().'@example.org';
	}

	/**
	 * Create the test group with an email, as admin, and return that email
	 */
	private function createGroupWithEmail() : string
	{
		$email = $this->uniqueEmail();
		$this->asAdmin(function() use ($email)
		{
			$command = new admin_cmd_edit_group(false, ['account_email' => $email] + $this->group);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();
			$this->group_id = $command->account;
		});
		$this->assertNotEmpty($this->group_id);
		// the email of a group is stored by the mail hook (Smtp\Sql), which is off in PHPUnit
		$GLOBALS['egw']->db->insert(Api\Mail\Smtp\Sql::TABLE, ['mail_value' => $email],
			['account_id' => $this->group_id, 'mail_type' => Api\Mail\Smtp\Sql::TYPE_ALIAS], __LINE__, __FILE__, Api\Mail\Smtp\Sql::APP);
		Api\Accounts::cache_invalidate($this->group_id);
		return $email;
	}

	/**
	 * Run admin_cmd_edit_group for the existing test group as admin, return the exception code or null
	 */
	private function editGroupAsAdmin(array $set) : ?int
	{
		return $this->asAdmin(function() use ($set)
		{
			try {
				$command = new admin_cmd_edit_group($this->group_id, $set);
				$command->comment = 'Needed for unit test ' . $this->name();
				$command->run();
			}
			catch (Api\Exception\WrongUserinput $e) {
				return $e->getCode();
			}
			return null;
		});
	}

	/**
	 * A legacy group with email and stored mode acl stays saveable, as long as the request changes neither,
	 * but explicitly setting acl or none is refused (code 23), and list is fine.
	 * The legacy state is created by writing the sync mode row directly (hooks are off in PHPUnit).
	 */
	public function testLegacyGroupWithEmailAndAclStaysSaveable()
	{
		$this->createGroupWithEmail();
		$GLOBALS['egw']->db->insert(Api\Mail\Smtp\Sql::TABLE, ['mail_value' => Api\Mail\Smtp\Stalwart::GROUP_SYNC_ACL],
			['account_id' => $this->group_id, 'mail_type' => Api\Mail\Smtp\Sql::TYPE_GROUP_SYNC], __LINE__, __FILE__, Api\Mail\Smtp\Sql::APP);

		$this->assertNull($this->editGroupAsAdmin(['account_description' => 'changed '.uniqid()]), 'unchanged email and mode must stay saveable');
		$this->assertSame(23, $this->editGroupAsAdmin(['stalwart_sync' => Api\Mail\Smtp\Stalwart::GROUP_SYNC_ACL]));
		$this->assertSame(23, $this->editGroupAsAdmin(['stalwart_sync' => Api\Mail\Smtp\Stalwart::GROUP_SYNC_NONE]));
		$this->assertNull($this->editGroupAsAdmin(['stalwart_sync' => Api\Mail\Smtp\Stalwart::GROUP_SYNC_LIST]));
	}

	/**
	 * Command with a stubbed Stalwart backend, to call the checks directly, without saving anything
	 *
	 * @param ?string $storedMode what groupSyncMode() returns, null: no Stalwart backend
	 */
	private function checkingCommand(array $set, int $account_id=0, ?string $storedMode=null) : admin_cmd_edit_group
	{
		$command = new class(['account' => $account_id ?: false, 'set' => $set]) extends admin_cmd_edit_group
		{
			public static $stalwart;
			public static function stalwartSmtp(int $account_id) : ?Api\Mail\Smtp\Stalwart
			{
				return self::$stalwart;
			}
			public function emailSyncModeForTest(array $data) : void
			{
				$this->checkEmailSyncMode($data);
			}
			public function nameForTest(?string $account_lid, int $account_id) : void
			{
				admin_cmd::_instanciate_accounts();
				$this->checkStalwartName($account_lid, $account_id);
			}
			public function aliasesForTest(array $aliases, int $account_id, ?string $email) : array
			{
				admin_cmd::_instanciate_accounts();
				return $this->checkAliases($aliases, $account_id, $email);
			}
		};
		$command::$stalwart = $storedMode === null ? null : new class($storedMode) extends Api\Mail\Smtp\Stalwart
		{
			public function __construct(private string $testMode) {}
			public function groupSyncMode(int $account_id, ?string $account_email=null, bool $store_default=true) : string
			{
				return $this->testMode;
			}
			public function domainIdOrAliasDomain(string $domain) : ?string { return 'd1'; }
		};
		return $command;
	}

	/**
	 * Setting an email on a group whose stored mode is acl or none is refused, the dialog would have switched to list
	 */
	public function testEmailOnStoredAclModeIsRefused()
	{
		$data = ['account_id' => -4711, 'account_email' => 'x@example.org'];
		// stored list (also the default without a stored mode): fine
		$this->checkingCommand(['account_email' => 'x@example.org'], -4711, Api\Mail\Smtp\Stalwart::GROUP_SYNC_LIST)->emailSyncModeForTest($data);
		// email unchanged (not submitted), stored acl: legacy, fine
		$this->checkingCommand(['account_description' => 'x'], -4711, Api\Mail\Smtp\Stalwart::GROUP_SYNC_ACL)->emailSyncModeForTest($data);
		// email removed, acl submitted: fine (what the mail ACL dialog does for a group without email)
		$this->checkingCommand(['stalwart_sync' => 'acl'], -4711, Api\Mail\Smtp\Stalwart::GROUP_SYNC_LIST)->emailSyncModeForTest(['account_email' => null] + $data);

		$this->expectException(Api\Exception\WrongUserinput::class);
		$this->expectExceptionCode(23);
		$this->checkingCommand(['account_email' => 'x@example.org'], -4711, Api\Mail\Smtp\Stalwart::GROUP_SYNC_ACL)->emailSyncModeForTest($data);
	}

	/**
	 * A new name starting with the noreply- prefix is refused (code 24): its ACL identifier is ambiguous
	 */
	public function testNoreplyPrefixIsRefused()
	{
		$this->expectException(Api\Exception\WrongUserinput::class);
		$this->expectExceptionCode(24);
		$this->checkingCommand([], 0, Api\Mail\Smtp\Stalwart::GROUP_SYNC_ACL)->nameForTest('NoReply-Foo', 0);
	}

	/**
	 * Without a Stalwart backend nothing is checked
	 */
	public function testNamesAreNotCheckedWithoutStalwart()
	{
		$this->checkingCommand([])->nameForTest('noreply-foo', 0);
		$this->assertTrue(true);
	}

	/**
	 * A name mapping to the Stalwart name of another group is refused (code 25), the unchanged own name is not
	 */
	public function testNameLikeAnotherGroupIsRefused()
	{
		$this->createGroupWithEmail();
		$command = $this->checkingCommand([], 0, Api\Mail\Smtp\Stalwart::GROUP_SYNC_ACL);
		// own group, same Stalwart name (eg. only the case changed): fine
		$command->nameForTest('group command test', $this->group_id);

		$this->expectException(Api\Exception\WrongUserinput::class);
		$this->expectExceptionCode(25);
		$command->nameForTest('group_command_test', 0);
	}

	/**
	 * The email of another group is refused for a new group (code 26), case-insensitive, nothing is created
	 */
	public function testEmailOfAnotherGroupIsRefused()
	{
		$email = $this->createGroupWithEmail();
		$other = $this->group_id;
		try {
			$this->asAdmin(function() use ($email)
			{
				$command = new admin_cmd_edit_group(false, ['account_lid' => 'Group Command Test Dup', 'account_email' => strtoupper($email)] + $this->group);
				$command->comment = 'Needed for unit test ' . $this->name();
				$command->run();
				$this->group_id = $command->account;
			});
			$this->fail('Expected an exception');
		}
		catch (Api\Exception\WrongUserinput $e) {
			$this->assertSame(26, $e->getCode());
		}
		$this->assertSame($other, $this->group_id, 'no second group created');
		// the group itself can keep / resubmit its own email
		$this->assertNull($this->editGroupAsAdmin(['account_email' => $email]));
	}

	/**
	 * An alias which is another group's email or alias is refused (code 27), the group's own email too (code 28),
	 * the group's own aliases are fine
	 */
	public function testAliasOfAnotherGroupIsRefused()
	{
		$email = $this->createGroupWithEmail();
		$alias = $this->uniqueEmail();
		$GLOBALS['egw']->db->insert(Api\Mail\Smtp\Sql::TABLE, ['account_id' => $this->group_id, 'mail_type' => Api\Mail\Smtp\Sql::TYPE_GROUP_ALIAS,
			'mail_value' => $alias], false, __LINE__, __FILE__, Api\Mail\Smtp\Sql::APP);
		$command = $this->checkingCommand([]);

		$this->assertSame([$alias], $command->aliasesForTest([$alias], $this->group_id, $email), 'own alias');
		foreach([[$email, 27], [strtoupper($alias), 27]] as [$address, $code])
		{
			try {
				$command->aliasesForTest([$address], 0, null);
				$this->fail("Expected code $code for $address");
			}
			catch (Api\Exception\WrongUserinput $e) {
				$this->assertSame($code, $e->getCode(), $address);
			}
		}
		$this->expectException(Api\Exception\WrongUserinput::class);
		$this->expectExceptionCode(28);
		$command->aliasesForTest([$email], $this->group_id, $email);
	}
}
