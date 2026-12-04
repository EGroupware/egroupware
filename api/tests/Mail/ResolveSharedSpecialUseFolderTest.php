<?php
/**
 * EGroupware API: tests for Mail::resolveSharedSpecialUseFolder()
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License
 */

use EGroupware\Api\Mail;

/**
 * Ticket #128801: "empty trash"/"empty junk" invoked under a shared/delegated mailbox's own
 * "user/<name>" tree branch used to always purge the LOGGED-IN user's own configured trash/junk
 * folder instead - resolveSharedSpecialUseFolder() resolves THAT shared account's own Trash/Junk
 * folder instead, by its real IMAP SPECIAL-USE attribute (RFC 6154), completely independent of
 * any per-account preference.
 *
 * DB-free bare TestCase, same pattern as DeleteMessagesSpecialUseTrashTest (Mail::__construct() is
 * private, so the fake defines its own trivial constructor) - _getNameSpaces() itself is stubbed
 * directly (not exercised here, it has its own real-IMAP dependencies unrelated to what this
 * method actually tests), and a fake $icServer stands in for getMailboxes().
 */
class ResolveSharedSpecialUseFolderTest extends \PHPUnit\Framework\TestCase
{
	/**
	 * @param array $namespaces _getNameSpaces()'s own return shape: [['prefix','delimiter','type'],...]
	 * @param array $mailboxesByPrefix [$reference => [$mailboxPath => ['attributes' => [...]]]] -
	 *  what icServer->getMailboxes($reference, 0, true) returns for each prefix this test expects
	 *  to be queried
	 */
	private function fakeMail(array $namespaces, array $mailboxesByPrefix) : Mail
	{
		return new class($namespaces, $mailboxesByPrefix) extends Mail
		{
			private array $namespaces;
			public function __construct(array $namespaces, array $mailboxesByPrefix)
			{
				$this->namespaces = $namespaces;
				$this->icServer = new class($mailboxesByPrefix)
				{
					private array $mailboxesByPrefix;
					public function __construct(array $mailboxesByPrefix) { $this->mailboxesByPrefix = $mailboxesByPrefix; }
					public function getMailboxes($reference, $restriction_search, $returnAttributes)
					{
						if (!isset($this->mailboxesByPrefix[$reference]))
						{
							throw new \Exception("no such reference: $reference");
						}
						$ret = [];
						foreach ($this->mailboxesByPrefix[$reference] as $mailbox => $box)
						{
							$ret[$mailbox] = ['MAILBOX' => $mailbox, 'ATTRIBUTES' => $box['attributes']];
						}
						return $ret;
					}
				};
			}
			function _getNameSpaces()
			{
				return $this->namespaces;
			}
		};
	}

	private function otherUsersNamespace() : array
	{
		return ['prefix' => 'user/', 'delimiter' => '/', 'type' => 'other'];
	}

	public function testResolvesTheSharedAccountsOwnTrashFolderByAttribute()
	{
		$mail = $this->fakeMail([$this->otherUsersNamespace()], [
			'user/othername/' => [
				'user/othername/INBOX' => ['attributes' => []],
				'user/othername/Trash' => ['attributes' => ['\\Trash']],
			],
		]);

		$result = $mail->resolveSharedSpecialUseFolder('user/othername/INBOX', '\\Trash');

		$this->assertSame('user/othername/Trash', $result);
	}

	public function testResolvesTheSharedAccountsOwnJunkFolderIndependently()
	{
		$mail = $this->fakeMail([$this->otherUsersNamespace()], [
			'user/othername/' => [
				'user/othername/Trash' => ['attributes' => ['\\Trash']],
				'user/othername/Junk' => ['attributes' => ['\\Junk']],
			],
		]);

		$result = $mail->resolveSharedSpecialUseFolder('user/othername/Trash', '\\Junk');

		$this->assertSame('user/othername/Junk', $result);
	}

	public function testMatchIsCaseInsensitive()
	{
		$mail = $this->fakeMail([$this->otherUsersNamespace()], [
			'user/othername/' => ['user/othername/Papierkorb' => ['attributes' => ['\\trash']]],
		]);

		$this->assertSame('user/othername/Papierkorb', $mail->resolveSharedSpecialUseFolder('user/othername/INBOX', '\\Trash'));
	}

	public function testWorksRegardlessOfHowDeepTheClickedFolderIsUnderTheSharedAccount()
	{
		$mail = $this->fakeMail([$this->otherUsersNamespace()], [
			'user/othername/' => ['user/othername/Trash' => ['attributes' => ['\\Trash']]],
		]);

		// right-clicked three levels deep, not directly on the account root or Trash itself
		$result = $mail->resolveSharedSpecialUseFolder('user/othername/Projects/2026/Invoices', '\\Trash');

		$this->assertSame('user/othername/Trash', $result);
	}

	public function testReturnsNullWhenTheSharedAccountHasNoSuchSpecialUseFolder()
	{
		$mail = $this->fakeMail([$this->otherUsersNamespace()], [
			'user/othername/' => ['user/othername/INBOX' => ['attributes' => []]],
		]);

		$this->assertNull($mail->resolveSharedSpecialUseFolder('user/othername/INBOX', '\\Trash'));
	}

	/**
	 * Ticket #128801's own follow-up (2026-12-04, live on pole.egroupware.org): the shared/"other
	 * users" namespace can use a DIFFERENT real IMAP delimiter than '/' (ticket #126231's own
	 * namespaceDelimiter() fix already established this for the JMAP shim's hordeMailbox()) - eg. a
	 * Dovecot server whose "user" namespace prefix is "user." (delimiter '.') even though its
	 * personal namespace still uses '/'. $folder (mail/js/app.ts's clickedFolder) is always the
	 * canonical "/"-joined form regardless - matching it against the namespace's own RAW,
	 * real-delimited prefix directly used to never match on such a server, silently falling through
	 * to "not a shared folder at all" every time.
	 */
	public function testResolvesCorrectlyWhenTheSharedNamespaceUsesADifferentDelimiterThanPersonal()
	{
		$mail = $this->fakeMail([['prefix' => 'user.', 'delimiter' => '.', 'type' => 'other']], [
			'user.othername.' => [
				'user.othername.INBOX' => ['attributes' => []],
				'user.othername.Trash' => ['attributes' => ['\\Trash']],
			],
		]);

		// the caller always passes the canonical, "/"-joined path - never the server's own
		// '.'-delimited one
		$result = $mail->resolveSharedSpecialUseFolder('user/othername/INBOX', '\\Trash');

		$this->assertSame('user.othername.Trash', $result);
	}

	public function testReturnsNullForTheLoggedInUsersOwnPersonalFolder()
	{
		$mail = $this->fakeMail([
			['prefix' => '', 'delimiter' => '/', 'type' => 'personal'],
			$this->otherUsersNamespace(),
		], []);

		$this->assertNull($mail->resolveSharedSpecialUseFolder('INBOX/Trash', '\\Trash'),
			'a personal-namespace folder must never be treated as "shared" - caller falls back to its own getTrashFolder()/getJunkFolder()');
	}

	public function testReturnsNullForAFolderNotUnderAnyNamespaceAtAll()
	{
		$mail = $this->fakeMail([$this->otherUsersNamespace()], []);

		$this->assertNull($mail->resolveSharedSpecialUseFolder('SomeOtherTopLevelFolder', '\\Trash'));
	}

	public function testReturnsNullForAJmapStalwartAccountWithoutEvenTryingIcServer()
	{
		$mail = new class extends Mail
		{
			public function __construct()
			{
				// a bare instance of the real JMAP icServer class is enough for the instanceof
				// check - no further setup needed, since the method must return before touching
				// it for anything else
				$this->icServer = (new \ReflectionClass(Mail\Imap\Jmap::class))->newInstanceWithoutConstructor();
			}
			function _getNameSpaces()
			{
				throw new \Exception('must never be called for a JMAP/Stalwart account');
			}
		};

		$this->assertNull($mail->resolveSharedSpecialUseFolder('user/othername/INBOX', '\\Trash'));
	}
}
