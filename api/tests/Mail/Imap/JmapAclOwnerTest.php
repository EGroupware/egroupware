<?php
/**
 * EGroupware Api: Mail\Imap\Jmap and the owner's own shareWith entry
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Mail\Imap;

require_once realpath(__DIR__.'/../../AppTest.php');

/**
 * Stalwart refuses every change of a Mailbox's shareWith, if the owner has an entry in it (migrated from Dovecot's ACL),
 * with invalidProperties "An object cannot be shared with the principal that owns it" - for the owner's own entry and for
 * any other user's (ticket #130321, nordenham.de). The owner is the principal whose id is the JMAP accountId.
 *
 * setACL()/deleteACL() therefore skip the owner and remove his stored entry in the same Mailbox/set, getACL() always lists
 * the owner with all rights (shown read-only by mail_acl.inc.php).
 */
class JmapAclOwnerTest extends \EGroupware\Api\AppTest
{
	/**
	 * @param array $stored shareWith currently stored in Stalwart (principalId => rights array)
	 * @param array $ids email => principal id
	 */
	private function jmapWithOwner(array $stored, array $ids) : Jmap
	{
		$client = new class($stored) {
			public $accountId = 'own1';
			public array $sets = [];
			public int $calls = 0;
			public function __construct(public array $stored) {}
			public function getMailboxId(string $m) { return 'mb1'; }
			public function jmapCall(array $calls, array $caps = [])
			{
				$this->calls++;
				[$method, $args] = $calls[0];
				if ($method === 'Mailbox/get')
				{
					return ['methodResponses' => [['Mailbox/get', ['list' => [['id' => 'mb1', 'shareWith' => $this->stored]]]]]];
				}
				$this->sets[] = $args['update']['mb1'];
				return ['methodResponses' => [['Mailbox/set', []]]];
			}
		};
		$mock = $this->getMockBuilder(Jmap::class)
			->disableOriginalConstructor()
			->onlyMethods(['mailShareSupported', 'jmapClient', 'jmapPrincipalId', 'jmapPrincipalEmail'])
			->getMock();
		$mock->method('mailShareSupported')->willReturn(true);
		$mock->method('jmapClient')->willReturn($client);
		$mock->method('jmapPrincipalId')->willReturnCallback(fn($email) => $ids[$email] ?? null);
		$mock->method('jmapPrincipalEmail')->willReturnCallback(
			fn($id) => ['own1' => 'owner@example.com', 'oth2' => 'other@example.com'][$id] ?? null);
		return $mock;
	}

	private const IDS = ['owner@example.com' => 'own1', 'other@example.com' => 'oth2'];

	public function testSetACLForTheOwnerDoesNothing()
	{
		$jmap = $this->jmapWithOwner(['own1' => ['mayRead' => true]], self::IDS);

		$jmap->setACL('INBOX', 'owner@example.com', ['rights' => 'lrswipkxtecda']);

		$this->assertSame(0, $jmap->jmapClient()->calls, 'no JMAP call for the owner');
	}

	public function testDeleteACLForTheOwnerDoesNothing()
	{
		$jmap = $this->jmapWithOwner(['own1' => ['mayRead' => true]], self::IDS);

		$jmap->deleteACL('INBOX', 'owner@example.com');

		$this->assertSame(0, $jmap->jmapClient()->calls, 'no JMAP call for the owner');
	}

	public function testSetACLForAnotherUserRemovesTheStoredOwnerEntry()
	{
		$jmap = $this->jmapWithOwner(['own1' => ['mayRead' => true]], self::IDS);

		$jmap->setACL('INBOX', 'other@example.com', ['rights' => 'lrs']);

		$patch = $jmap->jmapClient()->sets[0];
		$this->assertArrayHasKey('shareWith/oth2', $patch);
		$this->assertArrayHasKey('shareWith/own1', $patch);
		$this->assertNull($patch['shareWith/own1'], 'the owner entry is removed in the same Mailbox/set');
	}

	public function testDeleteACLForAnotherUserRemovesTheStoredOwnerEntry()
	{
		$jmap = $this->jmapWithOwner(['own1' => ['mayRead' => true], 'oth2' => ['mayRead' => true]], self::IDS);

		$jmap->deleteACL('INBOX', 'other@example.com');

		$patch = $jmap->jmapClient()->sets[0];
		$this->assertSame(['shareWith/own1' => null, 'shareWith/oth2' => null], $patch);
	}

	public function testSetACLWithoutStoredOwnerEntryOnlyChangesTheUser()
	{
		$jmap = $this->jmapWithOwner([], self::IDS);

		$jmap->setACL('INBOX', 'other@example.com', ['rights' => 'lrs']);

		$this->assertSame(['shareWith/oth2'], array_keys($jmap->jmapClient()->sets[0]));
	}

	public function testGetACLAlwaysListsTheOwnerWithAllRights()
	{
		$jmap = $this->jmapWithOwner(['oth2' => ['mayRead' => true]], self::IDS);

		$acls = $jmap->getACL('INBOX');

		$this->assertArrayHasKey('owner@example.com', $acls);
		$this->assertArrayHasKey('other@example.com', $acls);
		$this->assertStringContainsString('a', $acls['owner@example.com']->getString(\Horde_Imap_Client_Data_AclCommon::RFC_4314));
	}

	public function testOwnerEmailIsResolvedFromTheJmapAccountId()
	{
		$jmap = $this->jmapWithOwner([], self::IDS);

		$this->assertSame('owner@example.com', $jmap->jmapOwnerEmail());
	}
}
