<?php
/**
 * Tests for admin_account::addressbook_pre_save() keeping an already-required
 * "must change password at next login" flag across an admin password reset
 *
 * @link http://www.egroupware.org
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

// test base providing common stuff
require_once __DIR__.'/CommandBase.php';

use EGroupware\Api;

class MustChangePasswordResetTest extends CommandBase
{
	protected $account_id;

	protected function tearDown() : void
	{
		if ($this->account_id)
		{
			$account_id = $this->account_id;
			$this->asAdmin(function() use ($account_id)
			{
				$GLOBALS['egw']->accounts->delete($account_id);
			});
			$this->account_id = null;
		}
		parent::tearDown();
	}

	/**
	 * Create a disposable test account, directly via admin_cmd_edit_user
	 *
	 * @param bool $mustchangepassword initial "must change password" state
	 * @return int account_id
	 */
	protected function createAccount(bool $mustchangepassword) : int
	{
		$account_id = null;
		$lid = 'mustchangepw_'.bin2hex(random_bytes(4));
		$this->asAdmin(function() use (&$account_id, $mustchangepassword, $lid)
		{
			$cmd = new admin_cmd_edit_user(false, array(
				'account_lid' => $lid,
				'account_firstname' => 'MustChangePw',
				'account_lastname' => 'Test',
				'account_passwd' => 'Initial1Pass!',
				'account_passwd_2' => 'Initial1Pass!',
				'changepassword' => true,
				'mustchangepassword' => $mustchangepassword,
			));
			$cmd->comment = 'Needed for unit test '.$this->name();
			$cmd->run();
			$account_id = $cmd->account;
		});
		return $account_id;
	}

	/**
	 * @param string $account_lid
	 * @return bool whether the account currently requires a password change
	 */
	protected function requiresPasswordChange(string $account_lid) : bool
	{
		$last = (new Api\Auth())->getLastPwdChange($account_lid);
		return isset($last) && (string)$last === '0';
	}

	/**
	 * The bug: resetting a password for an account that already requires a change
	 * must not clear that requirement, even though the checkbox is rendered
	 * read-only and is therefore not part of the submitted data at all.
	 */
	public function testPasswordResetKeepsRequiredFlagWhenCheckboxOmitted()
	{
		$this->account_id = $this->createAccount(true);
		$account_lid = Api\Accounts::id2name($this->account_id);
		$this->assertTrue($this->requiresPasswordChange($account_lid),
			'Test account was not created with a pending password-change requirement');

		$content = array(
			'account_id' => $this->account_id,
			'old_account' => array('mustchangepassword' => true),
			'deny_edit' => false,
			'admin_cmd' => array(),
			'account_passwd' => 'Reset2Pass!',
			'account_passwd_2' => 'Reset2Pass!',
			// mustchangepassword deliberately NOT submitted: the checkbox was read-only
		);
		$this->asAdmin(function() use (&$content)
		{
			admin_account::addressbook_pre_save($content);
		});

		$this->assertTrue($this->requiresPasswordChange($account_lid),
			'Resetting the password dropped the already-required password-change flag');
	}

	/**
	 * Same bug, other trigger: the submitted value is present but identical to
	 * the old one, which also used to be skipped by the "only record real
	 * changes" optimization.
	 */
	public function testPasswordResetKeepsRequiredFlagWhenSubmittedUnchanged()
	{
		$this->account_id = $this->createAccount(true);
		$account_lid = Api\Accounts::id2name($this->account_id);

		$content = array(
			'account_id' => $this->account_id,
			'old_account' => array('mustchangepassword' => true),
			'deny_edit' => false,
			'admin_cmd' => array(),
			'account_passwd' => 'Reset2Pass!',
			'account_passwd_2' => 'Reset2Pass!',
			'mustchangepassword' => true,
		);
		$this->asAdmin(function() use (&$content)
		{
			admin_account::addressbook_pre_save($content);
		});

		$this->assertTrue($this->requiresPasswordChange($account_lid),
			'Resetting the password dropped the already-required password-change flag');
	}

	/**
	 * Control: an ordinary password reset on an account that does NOT require a
	 * forced change must not start requiring one.
	 */
	public function testPasswordResetWithoutPriorRequirementStaysOptional()
	{
		$this->account_id = $this->createAccount(false);
		$account_lid = Api\Accounts::id2name($this->account_id);
		$this->assertFalse($this->requiresPasswordChange($account_lid),
			'Test account unexpectedly already requires a password change');

		$content = array(
			'account_id' => $this->account_id,
			'old_account' => array('mustchangepassword' => false),
			'deny_edit' => false,
			'admin_cmd' => array(),
			'account_passwd' => 'Reset2Pass!',
			'account_passwd_2' => 'Reset2Pass!',
			'mustchangepassword' => false,
		);
		$this->asAdmin(function() use (&$content)
		{
			admin_account::addressbook_pre_save($content);
		});

		$this->assertFalse($this->requiresPasswordChange($account_lid),
			'An ordinary password reset started requiring a password change that was never set');
	}
}
