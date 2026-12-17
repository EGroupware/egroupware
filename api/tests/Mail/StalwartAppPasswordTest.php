<?php
/**
 * EGroupware Api: Test Mail\Smtp\Stalwart::createAppPassword()/revokeAppPassword()
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api;
use EGroupware\Api\Mail\Smtp\Stalwart;
use PHPUnit\Framework\TestCase;

/**
 * Stalwart app-passwords are managed over JMAP's `x:AppPassword/*` methods (urn:stalwart:jmap),
 * the same shape of admin-automation EGroupware already uses for tenant ApiKeys
 * (managementserver_stalwart_provision::createKey()), targeted at a per-user Principal instead -
 * see doc-comment on Stalwart::createAppPassword()/revokeAppPassword() for why AppPassword (not
 * ApiKey) is the right Stalwart object for "direct IMAP/POP3/SMTP/JMAP access".
 *
 * No live server needed: the JMAP connection is a recording stand-in.
 */
class StalwartAppPasswordTest extends TestCase
{
	/** @var array methodCalls recorded by the stand-in jmapCall() */
	private array $calls;

	private function stalwart(?string $principalId = 'principal-1') : Stalwart
	{
		$this->calls = [];
		$jmap = new class($this->calls, $principalId) {
			public function __construct(private array &$calls, private ?string $principalId) {}
			public function jmapCall(array $methodCalls, array $using = []) : array
			{
				[$method, $args, $id] = $methodCalls[0];
				$this->calls[] = [$method, $args];
				if ($method === 'Principal/query')
				{
					return ['methodResponses' => [[$method, ['ids' => $this->principalId ? [$this->principalId] : []], $id]]];
				}
				if ($method === 'x:AppPassword/set' && isset($args['create']))
				{
					if (($args['create']['p1']['description'] ?? null) === 'fail-me')
					{
						return ['methodResponses' => [[$method, ['notCreated' => ['p1' => ['description' => 'quota exceeded']]], $id]]];
					}
					return ['methodResponses' => [[$method, ['created' => ['p1' => [
						'id' => 'app-pw-1', 'secret' => 'app_SECRET', 'createdAt' => '2026-11-26T00:00:00Z',
					]]], $id]]];
				}
				if ($method === 'x:AppPassword/set' && isset($args['destroy']))
				{
					return ['methodResponses' => [[$method, ['destroyed' => $args['destroy']], $id]]];
				}
				throw new \Exception("unexpected call $method");
			}
		};
		return new class($jmap) extends Stalwart
		{
			public function __construct(private $jmapStandIn) {}
			public function jmapClient(bool $adminConnection=true)
			{
				return $this->jmapStandIn;
			}
		};
	}

	public function testCreateAppPasswordReturnsIdSecretAndUsername()
	{
		$stalwart = $this->stalwart();

		// jmapPrincipalId() caches per-email in a function-local static across the whole PHPUnit
		// process - every test here uses its OWN email so no test can ever reuse another test's
		// cached (and possibly differently-configured) principal id/stand-in
		$result = $stalwart->createAppPassword('returns-test@example.org', 'My app password');

		$this->assertSame('app-pw-1', $result['id']);
		$this->assertSame('app_SECRET', $result['secret']);
		$this->assertSame('returns-test@example.org', $result['username']);
		// Principal/query (resolve email -> principal) then x:AppPassword/set create
		$this->assertSame('Principal/query', $this->calls[0][0]);
		$this->assertSame('x:AppPassword/set', $this->calls[1][0]);
		$this->assertSame('principal-1', $this->calls[1][1]['accountId']);
		$this->assertSame('My app password', $this->calls[1][1]['create']['p1']['description']);
		$this->assertArrayNotHasKey('expiresAt', $this->calls[1][1]['create']['p1']);
	}

	/**
	 * Security regression test (ralf, 2026-11-26: "figure out how to remove (tenant-)admin rights
	 * from the app-password"): the credential must use Stalwart's `Replace` permission mode (which
	 * can only NARROW an account's permissions, never extend them) with an explicit allow-list -
	 * never `Inherit`, which would silently carry through any admin/management permission the
	 * underlying account also happens to hold (eg. a tenant-admin account). Asserts both the
	 * request shape AND that no name resembling an admin/management permission is ever present,
	 * so adding a bad name to Stalwart::APP_PASSWORD_PERMISSIONS later would fail this test.
	 */
	public function testCreateAppPasswordUsesReplaceModeNeverInheritAndExcludesAdminPermissions()
	{
		$stalwart = $this->stalwart();

		$stalwart->createAppPassword('scope-test@example.org', 'Scoped');

		$permissions = $this->calls[1][1]['create']['p1']['permissions'];
		$this->assertSame('Replace', $permissions['@type'], 'must be Replace (narrows only) - never Inherit');
		$this->assertNotEmpty($permissions['permissions']);
		$this->assertContains('authenticate', array_keys($permissions['permissions']));
		foreach (array_keys($permissions['permissions']) as $name)
		{
			$this->assertDoesNotMatchRegularExpression('/^sys|impersonate|scim|unlimited|^live|^action/i', $name,
				"'$name' looks like an admin/management permission - must never be in an app-password's scope");
		}
	}

	public function testCreateAppPasswordPassesExpiresAtWhenGiven()
	{
		$stalwart = $this->stalwart();
		$until = new \DateTime('2027-01-01T00:00:00Z');

		$stalwart->createAppPassword('expires-test@example.org', 'Expiring', $until);

		$this->assertSame('2027-01-01T00:00:00Z', $this->calls[1][1]['create']['p1']['expiresAt']);
	}

	public function testCreateAppPasswordThrowsWhenStalwartRefuses()
	{
		$stalwart = $this->stalwart();

		$this->expectException(Api\Exception::class);
		$this->expectExceptionMessage('quota exceeded');
		$stalwart->createAppPassword('refused-test@example.org', 'fail-me');
	}

	public function testCreateAppPasswordThrowsWhenNoStalwartAccountForEmail()
	{
		$stalwart = $this->stalwart(null);

		$this->expectException(Api\Exception\NotFound::class);
		$stalwart->createAppPassword('ghost-create@example.org', 'whatever');
	}

	public function testRevokeAppPasswordDestroysByIdUnderTheRightAccountId()
	{
		$stalwart = $this->stalwart();

		$stalwart->revokeAppPassword('revoke-test@example.org', 'app-pw-1');

		$this->assertSame('x:AppPassword/set', $this->calls[1][0]);
		$this->assertSame('principal-1', $this->calls[1][1]['accountId']);
		$this->assertSame(['app-pw-1'], $this->calls[1][1]['destroy']);
	}

	public function testRevokeAppPasswordThrowsWhenNoStalwartAccountForEmail()
	{
		$stalwart = $this->stalwart(null);

		$this->expectException(Api\Exception\NotFound::class);
		$stalwart->revokeAppPassword('ghost-revoke@example.org', 'app-pw-1');
	}
}
