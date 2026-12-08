<?php
/**
 * EGroupware API: Mail\Jmap\Imap::mailboxCreate()/mailboxUpdate() - ticket #128991 follow-up
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Mail\Jmap;

use EGroupware\Api\Mail\Imap as MailImap;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\TestCase;
use ReflectionMethod;

/**
 * Live report 2026-12-08 (ralf, bb-compat.egroupware.de - a classic IMAP/Dovecot account whose
 * personal namespace has a real "INBOX." prefix, every mailbox nesting under Inbox): creating a
 * top-level folder (parentId=null, isSubscribed=true, the "Add folder" dialog's own default on
 * the bare account root) reported success and genuinely created a mailbox - but it never showed
 * up, subscribed-only tree view and all, and retrying then failed with "already exists".
 *
 * Root cause: mailboxCreate() computed the new mailbox's path as a truly bare, un-prefixed name
 * ("ClaudeDirectTest3") whenever parentId was null - fine on a server whose personal namespace
 * prefix is empty (Stalwart-via-IMAP, most modern maildir Dovecot - both already worked), but on
 * a server with a real non-empty personal prefix (classic "INBOX." Dovecot/Courier convention)
 * that bare name lands OUTSIDE the account's own personal namespace entirely: CREATE still
 * silently succeeds there, but the REAL mailbox Dovecot actually created was namespace-prefixed
 * ("INBOX.ClaudeDirectTest3", canonical "INBOX/ClaudeDirectTest3", parentId=INBOX) - and the
 * immediately-following SUBSCRIBE, still aimed at the bare un-prefixed name, only ever added a
 * dangling subscription entry for a mailbox that doesn't really exist there, never reaching the
 * real one. Confirmed live via a direct Mailbox/get on the bare id (reported isSubscribed=true -
 * the dangling entry) vs. a full, unfiltered Mailbox/get listing (showed the REAL mailbox, nested
 * under INBOX, isSubscribed=false).
 *
 * Fix: resolveEffectiveParentPath() resolves a bare/top-level request ('') to the personal
 * namespace's own prefix (eg. canonical "INBOX") whenever that prefix is non-empty, before the
 * mailbox path is built - a no-op (self-test confirms) whenever the prefix is empty, so every
 * already-working account type (Stalwart-via-IMAP, boulder.egroupware.org's own two shim test
 * accounts) is unaffected.
 */
#[AllowMockObjectsWithoutExpectations]
class MailboxCreateDovecotInboxPrefixTest extends TestCase
{
	private function mockImap(string $personalPrefix, string $personalDelimiter, array $onlyMethods = []) : \Horde_Imap_Client_Socket
	{
		$imap = $this->getMockBuilder(MailImap::class)
			->disableOriginalConstructor()
			->onlyMethods(array_unique(array_merge(
				['getNameSpaceArray', 'login', 'createMailbox', 'subscribeMailbox', 'renameMailbox'],
				$onlyMethods,
			)))
			->getMock();
		$imap->method('getNameSpaceArray')->willReturn([
			'personal' => [['delimiter' => $personalDelimiter, 'name' => $personalPrefix]],
		]);
		$imap->method('login')->willReturn(null);
		return $imap;
	}

	private function invokeMailboxCreate(\Horde_Imap_Client_Socket $imap, array $props) : array
	{
		$method = new ReflectionMethod(Imap::class, 'mailboxCreate');
		$method->setAccessible(true);
		return $method->invoke(null, $imap, $props, null);
	}

	private function invokeMailboxCreateExpectingMailbox(\Horde_Imap_Client_Socket $imap, string $expectedMailbox) : array
	{
		$imap->expects($this->once())->method('createMailbox')->with($expectedMailbox);
		$imap->expects($this->once())->method('subscribeMailbox')->with($expectedMailbox, true);
		return $this->invokeMailboxCreate($imap, ['name' => 'NewFolder', 'parentId' => null, 'isSubscribed' => true]);
	}

	public function testTopLevelCreateNestsUnderInboxWhenThePersonalPrefixIsNonEmpty()
	{
		$imap = $this->mockImap('INBOX.', '.');

		$result = $this->invokeMailboxCreateExpectingMailbox($imap, 'INBOX.NewFolder');

		// the returned id must match where the mailbox REALLY is, not the bare name the caller
		// asked for - otherwise a later Mailbox/get by this id resolves to the wrong (dangling)
		// mailbox, same as the live bug
		$this->assertSame(base64_encode('INBOX/NewFolder'), $result['id']);
	}

	public function testTopLevelCreateStaysBareWhenThePersonalPrefixIsEmpty()
	{
		// Stalwart-via-IMAP (Imap\Jmap::getNameSpaceArray()) and most modern maildir Dovecot
		// configs both report an empty personal prefix - must be completely unaffected
		$imap = $this->mockImap('', '/');

		$result = $this->invokeMailboxCreateExpectingMailbox($imap, 'NewFolder');

		$this->assertSame(base64_encode('NewFolder'), $result['id']);
	}

	public function testCreateUnderAnExplicitParentIsNeverAffectedByThePersonalPrefix()
	{
		$imap = $this->mockImap('INBOX.', '.');
		$imap->expects($this->once())->method('createMailbox')->with('INBOX.Archive.NewFolder');
		$imap->expects($this->once())->method('subscribeMailbox')->with('INBOX.Archive.NewFolder', true);

		$result = $this->invokeMailboxCreate($imap, [
			'name' => 'NewFolder', 'parentId' => base64_encode('INBOX/Archive'), 'isSubscribed' => true,
		]);

		$this->assertSame(base64_encode('INBOX/Archive/NewFolder'), $result['id']);
	}

	public function testMoveToTopLevelAlsoNestsUnderInboxWhenThePersonalPrefixIsNonEmpty()
	{
		$imap = $this->mockImap('INBOX.', '.');
		$imap->expects($this->once())->method('renameMailbox')->with('INBOX.Archive.Old', 'INBOX.Old');

		$method = new ReflectionMethod(Imap::class, 'mailboxUpdate');
		$method->setAccessible(true);
		$method->invoke(null, $imap, base64_encode('INBOX/Archive/Old'), ['parentId' => null], null);
	}
}
