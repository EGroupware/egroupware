<?php
/**
 * EGroupware Api: Test Mail\Smtp\Stalwart group sync: list mode is ONLY a mailing-list, a group used in an ACL is not deleted
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api\Mail\Smtp\Stalwart;
use PHPUnit\Framework\TestCase;

/**
 * A Group principal comes with INBOX/Sent/Trash/... folders, group members get access to them and clients (Samsung Mail) store
 * sent mails there, visible to all members (RBZ, 2026-12). So: none = nothing, acl = noreply- group, list = ONLY the list,
 * mailbox = real group. A group used in a mailbox ACL must not be deleted (Dovecot allowed ACLs for groups without Stalwart group).
 */
class StalwartGroupListOnlyTest extends TestCase
{
	private function stalwart(string $mode, array $shareWith=[]) : Stalwart
	{
		return new class($mode, $shareWith) extends Stalwart
		{
			public array $calls = [];
			public array $jmapLog = [];
			public function __construct(private string $testMode, private array $testShareWith)
			{
				$this->defaultDomain = 'example.org';
				$this->db = new class { public function delete(...$args) {} };
			}
			public function groupSyncMode(int $account_id, ?string $account_email=null) : string { return $this->testMode; }
			protected function saveGroupSyncMode(int $account_id, string $mode) : void { $this->calls[] = ['save', $mode]; }
			public function group(int $account_id, string $account_lid, ?string $account_email, ?bool $exists=null, bool $is_shared_mailbox=false)
			{
				$this->calls[] = ['group', $account_email, $is_shared_mailbox];
				return 'g1';
			}
			protected function syncGroupMailingList(int $account_id, string $account_lid, ?string $account_email) : void
			{
				$this->calls[] = ['list', $account_email];
			}
			protected function syncMailboxShares(?int $account_id, string $groupId) : void {}
			protected function deleteGroupPrincipal(int $account_id, string $account_lid, bool $keep_list=false) : void
			{
				$this->calls[] = ['delete', $keep_list];
			}
			public function applyForTest(string $mode, ?string $email, string $old='acl')
			{
				// NOT updateGroup(): its parent writes to the database
				$this->applyGroupSyncMode(7, 'team', $email, $mode, $old);
			}
			public ?string $address = 'team@example.org';
			public array $existingLists = [];
			public bool $linkedMembers = false;
			private bool $unlinked = false;
			protected function groupAddress(int $account_id) : ?string { return $this->address; }
			protected function groupEmail(int $account_id, string $name) : string { return 'team@example.org'; }
			public function ensureForTest() { $this->ensureGroupMailingList(7, 'team'); }
			public function domainId(string $domain) : ?string { return 'd1'; }
			public function getMailingListByRecipient(string $recipient, bool $return_just_email=false, bool $return_groups_too=false) : array { return $this->existingLists; }
			public function jmapClient(bool $adminConnection=true)
			{
				$self = $this;
				return new class($self) {
					public function __construct(private $s) {}
					public function jmapCall(array $calls, array $using=[]) : array
					{
						return $this->s->fakeJmap($calls);
					}
				};
			}
			public function fakeJmap(array $calls) : array
			{
				$out = [];
				foreach($calls as [$method, $args, $id])
				{
					$this->jmapLog[] = [$method, $args];
					$out[] = match(true) {
						$method === 'x:Account/query' && ($args['filter']['name'] ?? $args['filter']['conditions'][1]['name'] ?? null) !== null
							=> ['x:Account/query', ['ids' => str_starts_with($args['filter']['name'] ?? $args['filter']['conditions'][1]['name'] ?? '', 'noreply-') ? ['g1'] : []], $id],
						$method === 'x:Account/query' => ['x:Account/query', ['ids' => ['u1', 'u2', 'g1']], $id],
						$method === 'x:Account/get' && isset($args['properties']) && $args['properties'] === ['memberGroupIds'] => ['x:Account/get', ['list' => array_map(fn($i) => ['id' => $i, 'memberGroupIds' => ['g1' => true, 'other' => true]], $args['ids'])], $id],
						$method === 'x:Account/get' => ['x:Account/get', ['list' => [
							['id' => 'u1', 'name' => 'anna', '@type' => 'User'],
							['id' => 'u2', 'name' => 'bob', '@type' => 'User'],
							['id' => 'g1', 'name' => 'noreply-team', '@type' => 'Group'],
						]], $id],
						$method === 'Mailbox/get' => ['Mailbox/get', ['accountId' => $args['accountId'], 'list' => $args['accountId'] === 'u2' ?
							[['id' => 'm1', 'name' => 'Shared', 'shareWith' => $this->testShareWith]] : []], $id],
						$method === 'x:Account/set' && isset($args['update']) => (function() use ($id) { $this->unlinked = true; return ['x:Account/set', ['updated' => ['u1' => null, 'u2' => null]], $id]; })(),
						$method === 'x:Account/set' && $this->linkedMembers && !$this->unlinked => ['x:Account/set', ['notDestroyed' => ['g1' => [
							'type' => 'objectIsLinked', 'linkedObjects' => [['object' => 'Account', 'id' => 'u1'], ['object' => 'Account', 'id' => 'u2']]]]], $id],
						$method === 'x:Account/set' => ['x:Account/set', ['destroyed' => $args['destroy'] ?? []], $id],
						default => [$method, [], $id],
					};
				}
				return ['methodResponses' => $out];
			}
			public function deleteForTest(bool $keep_list)
			{
				// call the REAL deleteGroupPrincipal() (overridden above for the dispatch tests)
				return (function() use ($keep_list) { return Stalwart::deleteGroupPrincipal(7, 'team', $keep_list); })->call($this);
			}
		};
	}

	public function testListModeCreatesOnlyTheListAndRemovesThePrincipal() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST);
		$stalwart->applyForTest(Stalwart::GROUP_SYNC_LIST, 'team@example.org');
		$this->assertSame([['list', 'team@example.org'], ['delete', true], ['save', 'list']], $stalwart->calls);
	}

	public function testAclModeKeepsTheNoreplyGroup() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_ACL);
		$stalwart->applyForTest(Stalwart::GROUP_SYNC_ACL, 'team@example.org');
		$this->assertSame([['group', null, false], ['save', 'acl']], $stalwart->calls);
	}

	public function testNoneModeDeletesListAndPrincipal() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_NONE);
		$stalwart->applyForTest(Stalwart::GROUP_SYNC_NONE, null);
		$this->assertSame([['delete', false], ['save', 'none']], $stalwart->calls);
	}

	public function testUnusedGroupIsDeleted() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST, []);
		$stalwart->deleteForTest(true);
		$destroyed = array_values(array_filter($stalwart->jmapLog, fn($c) => $c[0] === 'x:Account/set'));
		$this->assertSame(['g1'], $destroyed[0][1]['destroy'] ?? null);
	}

	public function testGroupUsedInAnAclIsKeptInListMode() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST, ['g1' => ['mayReadItems' => true]]);
		$stalwart->deleteForTest(true);
		$this->assertSame([], array_values(array_filter($stalwart->jmapLog, fn($c) => $c[0] === 'x:Account/set')));
	}

	public function testGroupUsedInAnAclCanNotBeSetToNone() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_NONE, ['g1' => ['mayReadItems' => true]]);
		$this->expectException(\Exception::class);
		$this->expectExceptionCode(409);
		$stalwart->deleteForTest(false);
	}

	public function testMissingMailingListIsCreatedWithoutAPrincipal() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST);
		$stalwart->ensureForTest();
		$this->assertSame([['list', 'team@example.org']], $stalwart->calls);
	}

	public function testExistingMailingListIsLeftAlone() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST);
		$stalwart->existingLists = [['emailAddress' => 'Team@example.org', 'id' => 'l1']];
		$stalwart->ensureForTest();
		$this->assertSame([], $stalwart->calls);
	}

	public function testGroupWithoutAddressGetsNoList() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST);
		$stalwart->address = null;
		$stalwart->ensureForTest();
		$this->assertSame([], $stalwart->calls);
	}

	public function testMembersAreUnlinkedBeforeTheGroupIsDeleted() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST, []);
		$stalwart->linkedMembers = true;
		$stalwart->deleteForTest(true);
		$sets = array_values(array_filter($stalwart->jmapLog, fn($c) => $c[0] === 'x:Account/set'));
		$this->assertCount(3, $sets);	// destroy (refused), update members, destroy
		$this->assertSame(['destroy'], array_keys($sets[0][1]));
		// the other membership stays, the whole object is replaced
		$this->assertEquals(['u1' => ['memberGroupIds' => (object)['other' => true]], 'u2' => ['memberGroupIds' => (object)['other' => true]]], $sets[1][1]['update']);
		$this->assertSame(['g1'], $sets[2][1]['destroy']);
	}
}
