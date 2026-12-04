<?php

/**
 * Tests for delete account command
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

class DeleteAccountCommandTest extends CommandBase {

	// User for testing
	protected $account_id;

	// egw_access_log row of a fake open session of the test user, see testDeleteUserEndsItsSessions()
	protected $fake_session;

	// Define account details once, then modify as needed for tests
	protected $account = array(
		'account_lid' => 'user_test',
		'account_firstname' => 'UserCommand',
		'account_lastname' => 'Test'
	);

	protected function setUp() : void
	{
		if(($account_id = $GLOBALS['egw']->accounts->name2id($this->account['account_lid'])))
		{
			// Delete if there in case something went wrong
			$GLOBALS['egw']->accounts->delete($account_id);
		}

		// admin_cmd_edit_user requires the CURRENT session to be a real admin
		$this->asAdmin(function()
		{
			$command = new admin_cmd_edit_user(false, $this->account);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();
			$this->account_id = $command->account;
		});

		$this->assertNotEmpty($this->account_id, 'Did not create test user account');
	}

	protected function tearDown() : void
	{
		if ($this->fake_session)
		{
			$GLOBALS['egw']->db->delete('egw_access_log', ['sessionid' => $this->fake_session], __LINE__, __FILE__);
			$this->fake_session = null;
		}
		if($this->account_id && ($GLOBALS['egw']->accounts->id2name($this->account_id)))
		{
			$GLOBALS['egw']->accounts->delete($this->account_id);
		}
		parent::tearDown();
	}

	/**
	 * Deleting a user ends the user's sessions, like a password change or deactivation does:
	 * an open session of a deleted account would otherwise keep counting as a concurrent user
	 */
	public function testDeleteUserEndsItsSessions()
	{
		$GLOBALS['egw']->db->insert('egw_access_log', [
			'session_php' => 'phpunit-delete-'.bin2hex(random_bytes(6)),
			'loginid'     => $this->account['account_lid'],
			'ip'          => '127.0.0.1',
			'li'          => time(),
			'account_id'  => $this->account_id,
			'session_dla' => time(),
		], false, __LINE__, __FILE__);
		$this->fake_session = (int)$GLOBALS['egw']->db->get_last_insert_id('egw_access_log', 'sessionid');
		$this->assertEquals(1, Api\Session::session_count(['account_id' => $this->account_id]),
			'the test user must have an open session before it is deleted');

		$this->asAdmin(function()
		{
			$command = new admin_cmd_delete_account($this->account_id);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();
		});

		$this->assertEquals(0, Api\Session::session_count(['account_id' => $this->account_id]),
			'deleting a user must end its sessions');
	}

	/**
	 * Test that deleting a user works when we give it what it needs
	 */
	public function testDeleteUser()
	{
		// Set up
		$pre_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));
		$log_count = $this->get_log_count();

		// Execute
		// admin_cmd_delete_account requires the CURRENT session to be a real admin
		$this->asAdmin(function() use (&$command)
		{
			$command = new admin_cmd_delete_account($this->account_id);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();
		});

		// Check
		$post_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));

		$this->assertEquals(count($pre_search) - 1, count($post_search), 'Should have one less account than before');
		$this->assertArrayNotHasKey($this->account_id, $post_search);
		$this->assertGreaterThan($log_count, $this->get_log_count(), "Command ($command) did not log");
	}

	/**
	 * Test that deleting a user fails when we tell it it's a group.
	 * It should throw an exception.
	 */
	public function testDeleteUserAsGroup()
	{
		// Set up
		$pre_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));
		$log_count = $this->get_log_count();
		$this->expectException(Api\Exception\WrongUserinput::class);

		// Execute - we tell it it's a group, even though it's a user
		// admin_cmd_delete_account requires the CURRENT session to be a real admin. This call
		// is expected to throw.
		$this->asAdmin(function() use (&$command)
		{
			$command = new admin_cmd_delete_account($this->account_id, null, false);
			$command->comment = 'Needed for unit test ' . $this->name();
			$command->run();
		});

		// Check
		$post_search = $GLOBALS['egw']->accounts->search(array('type' => 'both'));

		$this->assertEquals(count($pre_search), count($post_search), 'Should have the same number of accounts as before');
		$this->assertArrayNotHasKey($this->account_id, $post_search);
		$this->assertGreaterThan($log_count, $this->get_log_count(), "Command ($command) did not log");
	}
}