<?php
/**
 * EGroupware Api: tests for Jmap\Transport::jmapClient()'s "is this the same JMAP server as
 * IMAP" detection
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License
 */

namespace EGroupware\Api\Mail\Jmap;

use EGroupware\Api\Mail;
use PHPUnit\Framework\TestCase;

/**
 * A notification/calendar-alarm sent via JMAP in an async/cron context (no interactive session)
 * crashed with "Argument #3 ($secret) must be of type string, null given" when the account's
 * acc_smtp_auth_session flag was set (an explicit "SMTP uses the same credentials as IMAP" config,
 * set eg. by the hosting farm's provisioning - see Credentials::from_session()/mail/src/
 * ApiHandler.php's own use of it) but acc_smtp_host/acc_smtp_username were never filled in (that
 * only happens for a live, matching interactive session - Account::__construct()), while
 * acc_smtp_host happened to differ textually from acc_imap_host. jmapClient()'s old $sameServer
 * check compared only raw acc_smtp_host/acc_imap_host/acc_smtp_username strings, missed this
 * flag, wrongly treated the account as a "genuinely different submission account", and tried to
 * build a raw Http connection straight from the (empty) acc_smtp_* fields - ticket #127951's
 * already-fixed sameServer branch (with its admin/impersonation fallback) was never reached.
 *
 * Covers the fix (acc_smtp_auth_session now also counts as "same server") and the defensive
 * guard added alongside it (a genuinely different, misconfigured submission account - no
 * acc_smtp_auth_session, no usable password - now fails with a clear Horde_Mail_Exception
 * instead of the opaque TypeError).
 */
class TransportSameServerDetectionTest extends TestCase
{
	/** @return object records which $_adminConnection value imapServer() was called with */
	private function fakeImapAccount(object $jmapClient) : Mail\Imap\Jmap
	{
		return new class($jmapClient) extends Mail\Imap\Jmap
		{
			private object $fakeClient;
			public function __construct(object $fakeClient)
			{
				$this->fakeClient = $fakeClient;
			}
			public function jmapClient()
			{
				return $this->fakeClient;
			}
		};
	}

	private function account(array $params, Mail\Imap\Jmap $fakeImapAccount, array &$imapServerCalls) : Mail\Account
	{
		return new class($params, $fakeImapAccount, $imapServerCalls) extends Mail\Account
		{
			private array $overwrites;
			private Mail\Imap\Jmap $fakeImapAccount;
			private array $calls;
			public function __construct(array $overwrites, Mail\Imap\Jmap $fakeImapAccount, array &$calls)
			{
				parent::__construct(['acc_id' => 0]);
				$this->overwrites = $overwrites;
				$this->fakeImapAccount = $fakeImapAccount;
				$this->calls = &$calls;
			}
			function getParamOverwrites()
			{
				return $this->overwrites;
			}
			function imapServer($_adminConnection=false, $_timeout=null)
			{
				$this->calls[] = $_adminConnection;
				return $this->fakeImapAccount;
			}
		};
	}

	private function invokeJmapClient(Transport $transport, ?string $asUser=null) : Http
	{
		$method = new \ReflectionMethod(Transport::class, 'jmapClient');
		$method->setAccessible(true);
		return $method->invoke($transport, $asUser);
	}

	public function testAccSmtpAuthSessionCountsAsSameServerEvenWithADifferentAccSmtpHost()
	{
		$fakeClient = new class extends Http { public function __construct() {} };
		$imapServerCalls = [];
		$account = $this->account([
			'acc_id' => 42,
			'acc_imap_host' => 'stalwart.egroupware.org',
			'acc_smtp_host' => 'internal.k8s.farm.egroupware.org',	// differently-spelled alias for the SAME server
			'acc_smtp_auth_session' => true,
			// never filled in without a live session - must NOT be read in this branch
			'acc_smtp_username' => '',
			'acc_smtp_password' => null,
			'acc_imap_password' => null,
			'acc_imap_admin_password' => null,
		], $fakeImapAccount = $this->fakeImapAccount($fakeClient), $imapServerCalls);

		$jmap = $this->invokeJmapClient(new Transport($account), 'victim@example.org');

		$this->assertSame($fakeClient, $jmap);
		$this->assertSame([false], $imapServerCalls, 'no admin password available to impersonate with, so a regular (non-admin) connection was requested');
	}

	public function testAccSmtpAuthSessionStillImpersonatesWhenNoOwnImapPasswordButAnAdminOneExists()
	{
		$fakeClient = new class extends Http { public function __construct() {} };
		$imapServerCalls = [];
		$account = $this->account([
			'acc_id' => 42,
			'acc_imap_host' => 'stalwart.egroupware.org',
			'acc_smtp_host' => 'internal.k8s.farm.egroupware.org',
			'acc_smtp_auth_session' => true,
			'acc_smtp_username' => '',
			'acc_smtp_password' => null,
			'acc_imap_password' => Mail\Credentials::UNAVAILABLE,
			'acc_imap_admin_password' => 'tenant-admin-api-key',
		], $this->fakeImapAccount($fakeClient), $imapServerCalls);

		$jmap = $this->invokeJmapClient(new Transport($account), 'victim@example.org');

		$this->assertSame($fakeClient, $jmap);
		$this->assertSame(['victim@example.org'], $imapServerCalls, 'impersonates the resolved From address via the IMAP side admin credential');
	}

	public function testGenuinelyDifferentMisconfiguredSubmissionAccountFailsWithAClearMessageNotATypeError()
	{
		$imapServerCalls = [];
		$account = $this->account([
			'acc_id' => 42,
			'acc_imap_host' => 'imap.example.org',
			'acc_smtp_host' => 'smtp.example.org',
			'acc_smtp_username' => 'submission-user',
			'acc_imap_username' => 'imap-user',
			// no acc_smtp_auth_session, and no password either - plain misconfiguration
			'acc_smtp_password' => null,
			'acc_smtp_ssl' => 0,
			'acc_smtp_port' => 443,
		], $this->fakeImapAccount(new class extends Http { public function __construct() {} }), $imapServerCalls);

		$this->expectException(\Horde_Mail_Exception::class);
		$this->expectExceptionMessageMatches('/no usable SMTP password/');
		$this->invokeJmapClient(new Transport($account));
	}
}
