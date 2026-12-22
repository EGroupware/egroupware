<?php
/**
 * EGroupware Api: Mail\Imap\Jmap::jmapBootstrap()'s auth-swapping-proxy fallback must never leak
 * the account's real credential to the client, and Stalwart must delegate to it correctly
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Mail\Imap;

require_once realpath(__DIR__.'/../../AppTest.php');

use EGroupware\Api\Mail\Jmap\Http as JmapHttp;

/**
 * Mail\Imap\Jmap::jmapBootstrap() (the base class' own fallback, used directly by a plain
 * native-JMAP account and delegated to by Mail\Imap\Stalwart::jmapBootstrap() whenever no
 * client-safe Bearer token is obtainable) must point the client at our own server-side proxy
 * instead of the real server, using only a fixed dummy access_token - never the account's real,
 * stored credential (a password or an app-password alike).
 *
 * These tests use constructor-skipping mocks (a real connection needs a live JMAP session, same
 * reasoning as StalwartLoginRescueGuardTest.php in this same directory) with only
 * jmapClient()/accessToken() stubbed, so the real jmapBootstrap() code runs.
 */
class JmapBootstrapProxyFallbackTest extends \EGroupware\Api\AppTest
{
	private const SECRET = 'super-secret-app-password-value';

	private function fakeJmapHttp(string $accountId) : JmapHttp
	{
		$fakeHttp = $this->getMockBuilder(JmapHttp::class)
			->disableOriginalConstructor()
			->onlyMethods(['__get'])
			->getMock();
		$fakeHttp->method('__get')->willReturn($accountId);
		return $fakeHttp;
	}

	/**
	 * EGroupware's own $this->params (set by Mail\Imap::__construct(), which
	 * disableOriginalConstructor() skips) - NOT Horde's underscore-prefixed $this->_params
	 * Horde's own setParam()/getParam() read/write, see Mail\Imap::__get()'s 'acc_id' case.
	 */
	private static function setParams(\EGroupware\Api\Mail\Imap $imap, array $params) : void
	{
		$prop = new \ReflectionProperty(\EGroupware\Api\Mail\Imap::class, 'params');
		$prop->setAccessible(true);
		$prop->setValue($imap, $params);
	}

	public function testBaseJmapBootstrapEmbedsAccIdAndNeverLeaksTheSecret()
	{
		$jmap = $this->getMockBuilder(Jmap::class)
			->disableOriginalConstructor()
			->onlyMethods(['jmapClient'])
			->getMock();
		$jmap->method('jmapClient')->willReturn($this->fakeJmapHttp('stalwart-account-id-123'));
		self::setParams($jmap, ['acc_id' => '42', 'acc_imap_password' => self::SECRET]);

		$bootstrap = $jmap->jmapBootstrap();

		$this->assertIsArray($bootstrap);
		$this->assertSame('no-token-required', $bootstrap['access_token']);
		$this->assertSame('stalwart-account-id-123', $bootstrap['accountId']);
		$this->assertStringContainsString('mail/jmap.php', $bootstrap['sessionUrl']);
		$this->assertStringContainsString('accountId=42', $bootstrap['sessionUrl']);
		$this->assertStringNotContainsString(self::SECRET, json_encode($bootstrap));
	}

	public function testBaseJmapBootstrapReturnsNullForAnAdminConnection()
	{
		$jmap = $this->getMockBuilder(Jmap::class)
			->disableOriginalConstructor()
			->onlyMethods(['jmapClient'])
			->getMock();
		$jmap->method('jmapClient')->willReturn($this->fakeJmapHttp('irrelevant'));
		$prop = new \ReflectionProperty(\EGroupware\Api\Mail\Imap::class, 'isAdminConnection');
		$prop->setAccessible(true);
		$prop->setValue($jmap, true);

		$this->assertNull($jmap->jmapBootstrap());
	}

	public function testBaseJmapBootstrapReturnsNullInsteadOfThrowingWhenUnreachable()
	{
		$jmap = $this->getMockBuilder(Jmap::class)
			->disableOriginalConstructor()
			->onlyMethods(['jmapClient'])
			->getMock();
		$jmap->method('jmapClient')->willThrowException(new \Exception('connection refused'));

		$this->assertNull($jmap->jmapBootstrap());
	}

	public function testStalwartDelegatesToTheProxyFallbackWhenNoAccessTokenIsObtainable()
	{
		$stalwart = $this->getMockBuilder(Stalwart::class)
			->disableOriginalConstructor()
			->onlyMethods(['accessToken', 'jmapClient'])
			->getMock();
		$stalwart->method('accessToken')->willReturn(null);
		$stalwart->method('jmapClient')->willReturn($this->fakeJmapHttp('stalwart-account-id-123'));
		self::setParams($stalwart, ['acc_id' => '99', 'acc_imap_password' => self::SECRET]);

		$bootstrap = $stalwart->jmapBootstrap();

		$this->assertSame('no-token-required', $bootstrap['access_token']);
		$this->assertStringContainsString('accountId=99', $bootstrap['sessionUrl']);
		$this->assertStringNotContainsString(self::SECRET, json_encode($bootstrap));
	}

	public function testStalwartJmapBootstrapReturnsNullForAnAdminConnectionWithoutEvenCheckingAccessToken()
	{
		$stalwart = $this->getMockBuilder(Stalwart::class)
			->disableOriginalConstructor()
			->onlyMethods(['accessToken'])
			->getMock();
		$stalwart->expects($this->never())->method('accessToken');
		$prop = new \ReflectionProperty(\EGroupware\Api\Mail\Imap::class, 'isAdminConnection');
		$prop->setAccessible(true);
		$prop->setValue($stalwart, true);

		$this->assertNull($stalwart->jmapBootstrap());
	}
}
