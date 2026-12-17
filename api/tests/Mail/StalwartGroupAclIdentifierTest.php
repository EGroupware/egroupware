<?php
/**
 * EGroupware Api: Test the ACL identifier of groups on Stalwart (Smtp\Stalwart and Imap\Stalwart)
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

require_once realpath(__DIR__.'/../LoggedInTest.php');

use EGroupware\Api;
use EGroupware\Api\Mail\Smtp\Stalwart;

/**
 * Stalwart's mailbox ACLs are keyed by the email of a principal. A group has one only in sync mode
 * acl (noreply-<name>@<defaultDomain>) or mailbox (<name>@<defaultDomain>), modes none and list have
 * none, so the mail ACL dialog can not use them.
 *
 * Setup: an anonymous Smtp\Stalwart subclass with a fixed default domain and a stubbed groupSyncMode(),
 * so no JMAP server and no stored mode is needed; the group itself is a real one of this install
 * (picked in setUp(), skipped if there is none), as the group lookups use Api\Accounts.
 * Pass: the identifier fits the mode, and the reverse lookup finds the group from either identifier.
 */
class StalwartGroupAclIdentifierTest extends Api\LoggedInTest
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

	private function stalwart(string $mode) : Stalwart
	{
		return new class($mode) extends Stalwart
		{
			public function __construct(public string $testMode)
			{
				$this->defaultDomain = 'Example.org';
			}
			public function groupSyncMode(int $account_id, ?string $account_email=null, bool $store_default=true) : string
			{
				return $this->testMode;
			}
		};
	}

	public function testAclGroupUsesNoreplyPrincipal() : void
	{
		$this->assertSame('noreply-'.Stalwart::name2stalwart($this->group_lid).'@example.org',
			$this->stalwart(Stalwart::GROUP_SYNC_ACL)->groupAclIdentifier($this->group_id));
	}

	public function testSharedMailboxUsesItsPrincipalsOwnAddress() : void
	{
		$this->assertSame(Stalwart::name2stalwart($this->group_lid).'@example.org',
			$this->stalwart(Stalwart::GROUP_SYNC_MAILBOX)->groupAclIdentifier($this->group_id));
	}

	public function testGroupsWithoutPrincipalHaveNoIdentifier() : void
	{
		$this->assertNull($this->stalwart(Stalwart::GROUP_SYNC_NONE)->groupAclIdentifier($this->group_id));
		$this->assertNull($this->stalwart(Stalwart::GROUP_SYNC_LIST)->groupAclIdentifier($this->group_id));
	}

	public function testUnknownGroupHasNoIdentifier() : void
	{
		$this->assertNull($this->stalwart(Stalwart::GROUP_SYNC_ACL)->groupAclIdentifier(-987654));
	}

	public function testReverseLookupFindsTheGroupFromBothIdentifiers() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_ACL);
		$name = Stalwart::name2stalwart($this->group_lid);
		$this->assertSame($this->group_id, $stalwart->groupByAclIdentifier('noreply-'.$name.'@example.org'));
		// Stalwart reports the addresses lower-case, but the domain may be configured otherwise
		$this->assertSame($this->group_id, $stalwart->groupByAclIdentifier(strtoupper($name).'@EXAMPLE.org'));
	}

	public function testReverseLookupOfAnUnknownAddress() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_ACL);
		$this->assertNull($stalwart->groupByAclIdentifier('noreply-no-such-group-987654@example.org'));
		$this->assertNull($stalwart->groupByAclIdentifier('no-such-group-987654@other.example'));
	}

	/**
	 * Imap\Stalwart delegates groups to the account's Smtp\Stalwart, users still go to the parent
	 */
	public function testImapStalwartMapsGroupsViaSmtp() : void
	{
		$imap = $this->getMockBuilder(Api\Mail\Imap\Stalwart::class)
			->disableOriginalConstructor()
			->onlyMethods(['stalwartSmtp'])
			->getMock();
		$imap->method('stalwartSmtp')->willReturn($this->stalwart(Stalwart::GROUP_SYNC_ACL));

		$this->assertTrue($imap->supportsGroupAcl());
		$identifier = 'noreply-'.Stalwart::name2stalwart($this->group_lid).'@example.org';
		$this->assertSame($identifier, $imap->getMailBoxUserName($this->group_id));
		$this->assertSame($this->group_id, $imap->getMailBoxAccountId($identifier));
	}

	public function testImapStalwartWithoutStalwartSmtpHasNoGroupAcl() : void
	{
		$imap = $this->getMockBuilder(Api\Mail\Imap\Stalwart::class)
			->disableOriginalConstructor()
			->onlyMethods(['stalwartSmtp'])
			->getMock();
		$imap->method('stalwartSmtp')->willReturn(null);

		$this->assertFalse($imap->supportsGroupAcl());
	}
}
