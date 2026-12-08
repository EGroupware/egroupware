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
 *
 * Found live 2026-12-07 (ralf, ticket #128801 follow-up): a PREVIOUS version of this method
 * special-cased `$this->icServer instanceof Mail\Imap\Jmap` ("Stalwart/JMAP" - a real IMAP
 * connection for everything except push/sieve, see that class's own docblock) to return null
 * unconditionally, on the (wrong, for this exact real-world account shape) assumption that such an
 * account's role-resolution was always already handled via real JMAP on the client side - that
 * class has no special-case overrides of _getNameSpaces()/getMailboxes() at all, so there was
 * never a technical reason to skip the real IMAP namespace resolution below for it. Not
 * regression-tested by instantiating the real Mail\Imap\Jmap class here (a bare
 * newInstanceWithoutConstructor() of it crashes the PHP process outright - it ultimately extends
 * Horde_Imap_Client_Socket, whose uninitialized internal state isn't safe to touch at all, even
 * indirectly) - verified instead by reading the method's own source (the instanceof check is
 * simply gone) and live on my.egroupware.org.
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

	/**
	 * Found live 2026-12-07/08 (ralf, a real Stalwart-via-IMAP account, my.egroupware.org): this
	 * server's real NAMESPACE response reports the "others" prefix as the bare "user" - NO
	 * trailing delimiter at all - unlike Dovecot's "user."/"user/" convention every other test
	 * here uses. The delimiter-mismatch fix above only normalized a trailing delimiter when the
	 * real delimiter WASN'T '/' - when it was (as here), the prefix was used verbatim, silently
	 * assuming a trailing '/' that wasn't there: $rest then started with a stray leading '/',
	 * $owner resolved to an empty string, and the whole thing fell through to "not a shared folder
	 * at all" - the exact same "falls through to the viewer's own trash/junk" symptom as the
	 * original bug, just one prefix shape the earlier fix didn't cover.
	 */
	public function testResolvesCorrectlyWhenTheNamespacePrefixHasNoTrailingDelimiterAtAll()
	{
		$mail = $this->fakeMail([['prefix' => 'user', 'delimiter' => '/', 'type' => 'others']], [
			'user/othername/' => [
				'user/othername/INBOX' => ['attributes' => []],
				'user/othername/Junk' => ['attributes' => ['\\Junk']],
			],
		]);

		$result = $mail->resolveSharedSpecialUseFolder('user/othername/Junk', '\\Junk');

		$this->assertSame('user/othername/Junk', $result);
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
}
