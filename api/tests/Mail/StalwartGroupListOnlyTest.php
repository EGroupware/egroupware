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
			public function groupSyncMode(int $account_id, ?string $account_email=null, bool $store_default=true) : string { return $this->testMode; }
			protected function saveGroupSyncMode(int $account_id, string $mode) : void { $this->calls[] = ['save', $mode]; }
			public array $passedAliases = [];
			public function group(int $account_id, string $account_lid, ?string $account_email, ?bool $exists=null, bool $is_shared_mailbox=false, ?array $aliases=null)
			{
				$this->calls[] = ['group', $account_email, $is_shared_mailbox];
				$this->passedAliases['group'] = $aliases;
				return 'g1';
			}
			protected function syncGroupMailingList(int $account_id, string $account_lid, ?string $account_email, ?array $aliases=null) : void
			{
				$this->calls[] = ['list', $account_email];
				$this->passedAliases['list'] = $aliases;
			}
			protected function syncMailboxShares(?int $account_id, string $groupId) : void {}
			protected function deleteGroupPrincipal(int $account_id, string $account_lid, bool $keep_list=false) : void
			{
				$this->calls[] = ['delete', $keep_list];
			}
			public function applyForTest(string $mode, ?string $email, string $old='acl', array $aliases=[])
			{
				// NOT updateGroup(): its parent writes to the database
				$this->applyGroupSyncMode(7, 'team', $email, $mode, $old, $aliases);
			}
			public ?array $principal = null;
			public function groupForTest(?string $email, bool $is_shared_mailbox, ?array $aliases)
			{
				// call the REAL group() (overridden above for the dispatch tests)
				return (function() use ($email, $is_shared_mailbox, $aliases) {
					return Stalwart::group(7, 'team', $email, null, $is_shared_mailbox, $aliases);
				})->call($this);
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
			public function getMailingListByEmail(string $email) : ?array { return array_values(array_filter($this->existingLists, fn($l) => $l['emailAddress'] === $email))[0] ?? null; }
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
						$method === 'x:Account/get' && isset($this->principal) && isset($args['#ids']) => ['x:Account/get', ['list' => [$this->principal]], $id],
						$method === 'x:MailingList/set' => ['x:MailingList/set', ['updated' => array_fill_keys(array_keys((array)($args['update'] ?? [])), null),
							'created' => isset($args['create']) ? ['new1' => ['id' => 'l1']] : [], 'destroyed' => $args['destroy'] ?? []], $id],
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

	/**
	 * Aliases (TYPE_GROUP_ALIAS rows) reach Stalwart only for list and mailbox: applyGroupSyncMode() must hand them to
	 * syncGroupMailingList() resp. group(), and give none to the noreply- ACL group.
	 */
	/**
	 * Lists have their own ids, overlapping with the ones of accounts: a list deleted with x:Account/set deletes an unrelated account.
	 * A list is also in the way of the mailbox of its group (same address), so it has to be deleted before the mailbox is created.
	 */
	public function testMailboxModeDeletesTheListFirstAndNeverAsAccount() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_MAILBOX);
		$stalwart->existingLists = [['id' => 'u1', 'emailAddress' => 'team@example.org', 'recipients' => []]];	// same id as user anna
		$stalwart->applyForTest(Stalwart::GROUP_SYNC_MAILBOX, 'team@example.org', Stalwart::GROUP_SYNC_LIST);

		$this->assertSame([['x:MailingList/set', ['destroy' => ['u1']]]], $stalwart->jmapLog, 'list is deleted before group() is called');
		$this->assertSame([['group', 'team@example.org', true], ['save', 'mailbox']], $stalwart->calls);
	}

	/**
	 * A shared mailbox holds the address of the list, so it has to be deleted (strict, not keeping it for an ACL) before the list is created
	 */
	public function testLeavingMailboxForListDeletesTheMailboxFirst() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST);
		$stalwart->applyForTest(Stalwart::GROUP_SYNC_LIST, 'team@example.org', Stalwart::GROUP_SYNC_MAILBOX);
		$this->assertSame([['delete', false], ['list', 'team@example.org'], ['delete', true], ['save', 'list']], $stalwart->calls);
	}

	public function testAliasesArePassedForListAndMailboxOnly() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST);
		$stalwart->applyForTest(Stalwart::GROUP_SYNC_LIST, 'team@example.org', 'acl', ['info@example.org']);
		$this->assertSame(['info@example.org'], $stalwart->passedAliases['list']);

		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_MAILBOX);
		$stalwart->applyForTest(Stalwart::GROUP_SYNC_MAILBOX, 'team@example.org', 'acl', ['info@example.org']);
		$this->assertSame(['info@example.org'], $stalwart->passedAliases['group']);

		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_ACL);
		$stalwart->applyForTest(Stalwart::GROUP_SYNC_ACL, null, 'list', ['info@example.org']);
		$this->assertNull($stalwart->passedAliases['group']);
	}

	private function aliasObject(string $name) : array
	{
		return ['enable' => true, 'name' => $name, 'domainId' => 'd1', 'description' => null];
	}

	/**
	 * Updates sent by the real mailingList() for an existing list (getMailingListByEmail() stubbed), only x:MailingList/set calls
	 */
	private function listUpdates(Stalwart $stalwart) : array
	{
		return array_values(array_map(fn($c) => (array)$c[1]['update'],
			array_filter($stalwart->jmapLog, fn($c) => $c[0] === 'x:MailingList/set')));
	}

	/**
	 * The update branch of mailingList() patched only the recipients: changed aliases must be sent, equal ones not,
	 * and null (the other callers, eg. a user's list-alias) must leave the list's aliases alone.
	 */
	public function testMailingListUpdatesAliasesOnlyWhenChangedAndGiven() : void
	{
		$existing = ['id' => 'l1', 'emailAddress' => 'team@example.org', 'recipients' => ['anna@example.org' => true],
			'aliases' => ['0' => $this->aliasObject('info')]];

		// changed: alias "sales" added, recipients unchanged
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST);
		$stalwart->existingLists = [$existing];
		$stalwart->mailingList('team@example.org', ['anna@example.org'], null, [$this->aliasObject('info'), $this->aliasObject('sales')]);
		$updates = $this->listUpdates($stalwart);
		$this->assertCount(1, $updates);
		$this->assertSame(['aliases'], array_keys($updates[0]['l1']));
		$this->assertEquals((object)[0 => $this->aliasObject('info'), 1 => $this->aliasObject('sales')], $updates[0]['l1']['aliases']);

		// equal: nothing sent
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST);
		$stalwart->existingLists = [$existing];
		$stalwart->mailingList('team@example.org', ['anna@example.org'], null, [$this->aliasObject('info')]);
		$this->assertSame([], $this->listUpdates($stalwart));

		// null: only the changed recipients are sent, the aliases stay
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST);
		$stalwart->existingLists = [$existing];
		$stalwart->mailingList('team@example.org', ['anna@example.org', 'bob@example.org']);
		$updates = $this->listUpdates($stalwart);
		$this->assertCount(1, $updates);
		$this->assertSame(['recipients'], array_keys($updates[0]['l1']));
	}

	/**
	 * Updates sent by the real group() for the existing principal g1, only x:Account/set calls
	 */
	private function principalUpdates(Stalwart $stalwart) : array
	{
		return array_values(array_map(fn($c) => (array)$c[1]['update'],
			array_filter($stalwart->jmapLog, fn($c) => $c[0] === 'x:Account/set' && isset($c[1]['update']))));
	}

	/**
	 * A shared mailbox gets the aliases on its Group principal (without its own address), unchanged ones are not sent,
	 * and a noreply- ACL group loses them.
	 */
	public function testGroupPrincipalAliases() : void
	{
		$principal = ['id' => 'g1', '@type' => 'Group', 'name' => 'team', 'description' => 'team', 'domainId' => 'd1'];

		// mailbox: aliases are set, the mailbox's own address team@ is no alias
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_MAILBOX);
		$stalwart->principal = $principal;
		$stalwart->groupForTest('team@example.org', true, ['info@example.org', 'team@example.org']);
		$updates = $this->principalUpdates($stalwart);
		$this->assertCount(1, $updates);
		$this->assertEquals((object)[0 => $this->aliasObject('info')], $updates[0]['g1']['aliases']);

		// mailbox, aliases unchanged: nothing sent
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_MAILBOX);
		$stalwart->principal = $principal + ['aliases' => ['0' => $this->aliasObject('info')]];
		$stalwart->groupForTest('team@example.org', true, ['info@example.org']);
		$this->assertSame([], $this->principalUpdates($stalwart));

		// acl: the (renamed) noreply- group gets an empty alias map
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_ACL);
		$stalwart->principal = $principal + ['aliases' => ['0' => $this->aliasObject('info')]];
		$stalwart->groupForTest(null, false, null);
		$updates = array_filter($this->principalUpdates($stalwart), fn($u) => isset($u['g1']));
		$this->assertEquals((object)[], current($updates)['g1']['aliases'] ?? null);
	}
}
