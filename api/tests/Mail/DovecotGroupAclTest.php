<?php
/**
 * EGroupware Api: Test Dovecot's "$<groupname>" ACL identifier of groups
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Mail;

require_once realpath(__DIR__.'/../LoggedInTest.php');

use EGroupware\Api;

/**
 * Dovecot accepts groups in IMAP ACLs as "$<groupname>", so the mail ACL dialog can offer all groups.
 *
 * Setup: Imap\Dovecot without its constructor (no IMAP connection), with the loginType of a real install;
 * the group is a real one of this install (skipped if there is none), as the mapping uses Api\Accounts.
 * Pass: a group's account_id maps to "$<account_lid>" and back, users still use the parent's mapping.
 */
class DovecotGroupAclTest extends Api\LoggedInTest
{
	protected int $group_id;
	protected string $group_lid;

	protected function setUp() : void
	{
		parent::setUp();
		foreach (Api\Accounts::getInstance()->search(['type' => 'groups', 'hidden' => null]) as $account_id => $group)
		{
			$this->group_id = (int)$account_id;
			$this->group_lid = $group['account_lid'];
			return;
		}
		$this->markTestSkipped('No group found');
	}

	private function dovecot(?string $loginType=null) : Imap\Dovecot
	{
		$imap = $this->getMockBuilder(Imap\Dovecot::class)
			->disableOriginalConstructor()
			->onlyMethods([])
			->getMock();
		$prop = new \ReflectionProperty(Imap::class, 'loginType');
		$prop->setValue($imap, $loginType);
		return $imap;
	}

	public function testSupportsGroupAcl() : void
	{
		$this->assertTrue($this->dovecot()->supportsGroupAcl());
	}

	public function testGroupMapsToDollarName() : void
	{
		$this->assertSame('$'.$this->group_lid, $this->dovecot()->getMailBoxUserName($this->group_id));
		// also a string, as submitted by the account select
		$this->assertSame('$'.$this->group_lid, $this->dovecot('email')->getMailBoxUserName((string)$this->group_id));
	}

	public function testDollarNameMapsToGroup() : void
	{
		$this->assertSame($this->group_id, (int)$this->dovecot()->getMailBoxAccountId('$'.$this->group_lid));
		$this->assertFalse($this->dovecot()->getMailBoxAccountId('$no-such-group-987654'));
	}

	public function testUnknownGroupHasNoIdentifier() : void
	{
		$this->assertNull($this->dovecot()->getMailBoxUserName(-987654));
	}

	public function testUsersStillUseTheParentMapping() : void
	{
		$user_lid = $GLOBALS['egw_info']['user']['account_lid'];
		$this->assertSame(strtolower($user_lid), $this->dovecot('standard')->getMailBoxUserName($GLOBALS['egw_info']['user']['account_id']));
		$this->assertSame($GLOBALS['egw']->accounts->name2id($user_lid, 'account_lid'), $this->dovecot('standard')->getMailBoxAccountId($user_lid));
	}
}
