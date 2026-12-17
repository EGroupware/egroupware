<?php
/**
 * EGroupware Api: Test Mail\Smtp\Stalwart group sync never acts on a user principal holding the name of the group
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api\Mail\Smtp\Stalwart;
use PHPUnit\Framework\TestCase;

/**
 * x:Account holds users and groups: name2stalwart() maps group "Max Mustermann" to the name of user "max_mustermann".
 * Before the type check, saving such a group destroyed the user (none/list), shared the user's INBOX (mailbox),
 * or renamed the user and stripped its folder roles (acl).
 *
 * Setup: Stalwart subclass with a fake JMAP client over an in-memory account list (query by name, get with
 * back-reference, set), no database and no mail server.
 * Pass: no x:Account/set and no Mailbox/* call targets the user "u9" in any mode, the mode which would use the
 * user's name throws 409, and the same calls with a real Group principal "g5" still delete, share or rename it.
 */
class StalwartGroupNameCollisionTest extends TestCase
{
	const USER = ['id' => 'u9', '@type' => 'User', 'name' => 'max_mustermann', 'domainId' => 'd1'];
	const GROUP = ['id' => 'g5', '@type' => 'Group', 'name' => 'max_mustermann', 'description' => 'Max Mustermann', 'domainId' => 'd1'];

	private function stalwart(string $mode, array $accounts) : Stalwart
	{
		return new class($mode, $accounts) extends Stalwart
		{
			public array $jmapLog = [];
			public array $calls = [];
			public array $stored = [];
			public function __construct(private string $testMode, public array $fakeAccounts)
			{
				$this->defaultDomain = 'example.org';
				$self = $this;
				$this->db = new class($self) {
					public function __construct(private $s) {}
					public function delete(...$args) {}
					public function insert(...$args) { $this->s->calls[] = ['insert', $args[1]['mail_value'] ?? null]; }
					public function select(...$args) { return array_map(fn($id) => ['account_id' => -5, 'mail_value' => $id], $this->s->stored); }
				};
			}
			public function groupSyncMode(int $account_id, ?string $account_email=null, bool $store_default=true) : string { return $this->testMode; }
			protected function saveGroupSyncMode(int $account_id, string $mode) : void {}
			protected function groupMembers(int $account_id) : array { return []; }
			protected function groupAddress(int $account_id) : ?string { return 'team@example.org'; }
			protected function syncGroupMailingList(int $account_id, string $account_lid, ?string $account_email, ?array $aliases=null) : void
			{
				$this->calls[] = ['list', $account_email];
			}
			public function domainId(string $domain) : ?string { return 'd1'; }
			public function getMailingListByRecipient(string $recipient, bool $return_just_email=false, bool $return_groups_too=false) : array { return []; }
			public function getMailingListByEmail(string $email) : ?array { return null; }
			public function apply(string $mode, ?string $email, string $old)
			{
				$this->applyGroupSyncMode(-5, 'Max Mustermann', $email, $mode, $old);
			}
			public function groupIdsForTest(array $memberships) : array
			{
				return $this->groupIds($memberships);
			}
			public function jmapClient(bool $adminConnection=true)
			{
				$self = $this;
				return new class($self) {
					public function __construct(private $s) {}
					public function jmapCall(array $calls, array $using=[]) : array { return $this->s->fakeJmap($calls); }
				};
			}
			private function byIds(array $ids) : array
			{
				return array_values(array_filter($this->fakeAccounts, fn($a) => in_array($a['id'], $ids, true)));
			}
			public function fakeJmap(array $calls) : array
			{
				$out = $results = [];
				foreach($calls as [$method, $args, $id])
				{
					$this->jmapLog[] = [$method, $args];
					$name = $args['filter']['name'] ?? $args['filter']['conditions'][1]['name'] ?? null;
					switch($method)
					{
						case 'x:Account/query':
							$ret = ['ids' => array_column(array_filter($this->fakeAccounts, fn($a) => $name === null || $a['name'] === $name), 'id')];
							break;
						case 'x:Account/get':
							$ret = ['list' => $this->byIds(isset($args['#ids']) ? $results[$args['#ids']['resultOf']]['ids'] : $args['ids'])];
							break;
						case 'x:Account/set':
							foreach($args['destroy'] ?? [] as $destroy)
							{
								$this->fakeAccounts = array_filter($this->fakeAccounts, fn($a) => $a['id'] !== $destroy);
							}
							$ret = ['destroyed' => $args['destroy'] ?? [], 'updated' => array_fill_keys(array_keys((array)($args['update'] ?? [])), null),
								'created' => isset($args['create']) ? ['new1' => ['id' => 'new']] : []];
							break;
						case 'Mailbox/query':
							$ret = ['ids' => ['inbox-'.$args['accountId']]];
							break;
						case 'Mailbox/get':
							$ret = ['list' => [['id' => 'inbox-'.$args['accountId'], 'name' => 'Inbox', 'role' => 'inbox',
								'shareWith' => ['p1' => ['mayReadItems' => true]]]]];
							break;
						default:
							$ret = [];
					}
					$results[$id] = $ret;
					$out[] = [$method, $ret, $id];
				}
				return ['methodResponses' => $out];
			}

			/**
			 * JMAP calls changing the given account, or any of its mailboxes
			 */
			public function callsTouching(string $accountId) : array
			{
				return array_values(array_filter($this->jmapLog, fn($c) =>
					$c[0] === 'x:Account/set' && (in_array($accountId, $c[1]['destroy'] ?? [], true) || isset(((array)($c[1]['update'] ?? []))[$accountId])) ||
					str_starts_with($c[0], 'Mailbox/') && ($c[1]['accountId'] ?? null) === $accountId));
			}
		};
	}

	public function testNoneModeDoesNotDestroyTheUser() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_NONE, [self::USER]);
		$stalwart->apply(Stalwart::GROUP_SYNC_NONE, null, Stalwart::GROUP_SYNC_ACL);
		$this->assertSame([], $stalwart->callsTouching('u9'));
		$this->assertContains(self::USER, $stalwart->fakeAccounts);
	}

	public function testListModeDoesNotDestroyTheUser() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST, [self::USER]);
		$stalwart->apply(Stalwart::GROUP_SYNC_LIST, 'team@example.org', Stalwart::GROUP_SYNC_ACL);
		$this->assertSame([], $stalwart->callsTouching('u9'));
		$this->assertContains(self::USER, $stalwart->fakeAccounts);
		$this->assertContains(['list', 'team@example.org'], $stalwart->calls);
	}

	/**
	 * Leaving mailbox: the strict delete first, then revoking shares would hit the user's INBOX
	 */
	public function testLeavingMailboxDoesNotTouchTheUser() : void
	{
		foreach([Stalwart::GROUP_SYNC_LIST, Stalwart::GROUP_SYNC_NONE] as $mode)
		{
			$stalwart = $this->stalwart($mode, [self::USER]);
			$stalwart->apply($mode, 'team@example.org', Stalwart::GROUP_SYNC_MAILBOX);
			$this->assertSame([], $stalwart->callsTouching('u9'), $mode);
		}
	}

	/**
	 * Leaving mailbox for acl: a new noreply- group, the user's INBOX keeps its shares
	 */
	public function testLeavingMailboxForAclDoesNotRevokeTheSharesOfTheUser() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_ACL, [self::USER]);
		$stalwart->apply(Stalwart::GROUP_SYNC_ACL, null, Stalwart::GROUP_SYNC_MAILBOX);
		$this->assertSame([], $stalwart->callsTouching('u9'));
	}

	/**
	 * Mailbox mode would use the user's name: refused before anything is shared
	 */
	public function testMailboxModeThrowsAndDoesNotShareTheUsersInbox() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_MAILBOX, [self::USER]);
		try {
			$stalwart->apply(Stalwart::GROUP_SYNC_MAILBOX, 'team@example.org', Stalwart::GROUP_SYNC_LIST);
			$this->fail('Expected an exception');
		}
		catch (\Exception $e) {
			$this->assertSame(409, $e->getCode());
			$this->assertStringContainsString('max_mustermann', $e->getMessage());
		}
		$this->assertSame([], $stalwart->callsTouching('u9'));
	}

	/**
	 * acl mode uses the noreply- name: a new group is created, the user is neither renamed nor stripped of its roles
	 */
	public function testAclModeCreatesANoreplyGroupAndLeavesTheUserAlone() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_ACL, [self::USER]);
		$stalwart->apply(Stalwart::GROUP_SYNC_ACL, null, Stalwart::GROUP_SYNC_ACL);
		$this->assertSame([], $stalwart->callsTouching('u9'));
		$creates = array_values(array_filter($stalwart->jmapLog, fn($c) => $c[0] === 'x:Account/set' && isset($c[1]['create'])));
		$this->assertSame('noreply-max_mustermann', $creates[0][1]['create']['new1']['name'] ?? null);
		$this->assertSame('Group', $creates[0][1]['create']['new1']['@type'] ?? null);
	}

	/**
	 * A user holding the noreply- name, which acl mode uses: refused
	 */
	public function testAclModeThrowsForAUserWithTheNoreplyName() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_ACL, [['name' => 'noreply-max_mustermann'] + self::USER]);
		$this->expectExceptionCode(409);
		$stalwart->apply(Stalwart::GROUP_SYNC_ACL, null, Stalwart::GROUP_SYNC_ACL);
	}

	/**
	 * memberGroupIds: the user is no group id, a stored id of the user is dropped, the noreply- group is used
	 */
	public function testGroupIdsSkipsTheUser() : void
	{
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_ACL, [self::USER, ['id' => 'g6', 'name' => 'noreply-max_mustermann'] + self::GROUP]);
		$stalwart->stored = ['u9'];
		$this->assertSame(['g6'], $stalwart->groupIdsForTest([-5 => 'Max Mustermann']));
		$this->assertSame([['insert', 'g6']], $stalwart->calls);
	}

	/**
	 * memberGroupIds: a missing mailbox group, whose name the user holds, is skipped with a warning, not created
	 */
	public function testGroupIdsSkipsAMailboxGroupNamedLikeTheUser() : void
	{
		Stalwart::$warnings = [];
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_MAILBOX, [self::USER]);
		$this->assertSame([], $stalwart->groupIdsForTest([-5 => 'Max Mustermann']));
		$this->assertSame([], array_values(array_filter($stalwart->jmapLog, fn($c) => $c[0] === 'x:Account/set')));
		$this->assertCount(1, Stalwart::$warnings);
		Stalwart::$warnings = [];
	}

	/**
	 * The same calls with a real Group principal of that name still act on it
	 */
	public function testARealGroupIsStillHandled() : void
	{
		// none: deleted
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_NONE, [['name' => 'anna'] + self::USER, self::GROUP]);
		$stalwart->apply(Stalwart::GROUP_SYNC_NONE, null, Stalwart::GROUP_SYNC_MAILBOX);
		$this->assertSame(['g5'], $stalwart->callsTouching('g5')[0][1]['destroy'] ?? null);

		// mailbox: the group's INBOX is shared (the stale share p1 revoked), no new group created
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_MAILBOX, [self::GROUP]);
		$stalwart->apply(Stalwart::GROUP_SYNC_MAILBOX, 'team@example.org', Stalwart::GROUP_SYNC_MAILBOX);
		$sets = array_values(array_filter($stalwart->callsTouching('g5'), fn($c) => $c[0] === 'Mailbox/set'));
		$this->assertSame(['inbox-g5' => ['shareWith/p1' => null]], $sets[0][1]['update'] ?? null);
		$this->assertSame([], array_values(array_filter($stalwart->jmapLog, fn($c) => $c[0] === 'x:Account/set' && isset($c[1]['create']))));

		// acl: the group is renamed to noreply-, its shares revoked, as before
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_ACL, [self::GROUP]);
		$stalwart->apply(Stalwart::GROUP_SYNC_ACL, null, Stalwart::GROUP_SYNC_MAILBOX);
		$updates = array_values(array_filter($stalwart->callsTouching('g5'), fn($c) => $c[0] === 'x:Account/set'));
		$this->assertSame('noreply-max_mustermann', ((array)$updates[0][1]['update'])['g5']['name'] ?? null);

		// list: deleted, the list stays
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_LIST, [['name' => 'noreply-max_mustermann'] + self::GROUP]);
		$stalwart->apply(Stalwart::GROUP_SYNC_LIST, 'team@example.org', Stalwart::GROUP_SYNC_ACL);
		$this->assertSame(['g5'], $stalwart->callsTouching('g5')[0][1]['destroy'] ?? null);

		// memberGroupIds
		$stalwart = $this->stalwart(Stalwart::GROUP_SYNC_MAILBOX, [self::GROUP]);
		$this->assertSame(['g5'], $stalwart->groupIdsForTest([-5 => 'Max Mustermann']));
	}
}
