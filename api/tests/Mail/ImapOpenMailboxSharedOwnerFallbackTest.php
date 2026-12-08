<?php
/**
 * Test EGroupware\Api\Mail\Imap::openMailbox()'s shared/other-user bare-owner-path NONEXISTENT
 * retry fallback
 *
 * @link http://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Mail;

use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;
use PHPUnit\Framework\TestCase;

/**
 * Found live 2026-12-07 (ralf, a Stalwart-via-IMAP shared account), via TWO independent call
 * chains hitting the exact same NONEXISTENT when opening a shared/other-user's bare owner
 * directory ("user/<name>@<domain>") directly: the folder tree's own Email/query (clicking that
 * account's merged row) and, separately, AttachmentHandler::resolveAttachmentsBlock() ->
 * Api\Mail::getMessageAttachments() -> getStructure() -> fetch() -> openMailbox(). Fixed centrally
 * in openMailbox() itself - the one choke point every classic-path caller (search/fetch/store/
 * move/expunge/...) already funnels through - rather than duplicated per call site.
 *
 * openMailbox() itself is left REAL (exercising its actual try/catch/retry logic); only the thin
 * parentOpenMailbox() wrapper around the real IMAP connection is mocked, so this needs no live
 * server - same "mock the one real I/O call, leave the logic under test real" pattern
 * ImapListSubscribedMailboxesCyrusWorkaroundTest uses for listMailboxes()/getMailboxes().
 */
#[AllowMockObjectsWithoutExpectations]
class ImapOpenMailboxSharedOwnerFallbackTest extends TestCase
{
	/**
	 * A real Horde_Imap_Client_Exception_ServerResponse with a given code, WITHOUT the real
	 * constructor's Server/Pipeline objects (getCode() is final on the base \Exception, so it
	 * can't be mocked - an anonymous subclass that skips calling the parent constructor and sets
	 * the protected $code property directly is the simplest way to get a real, type-correct,
	 * catchable instance).
	 */
	private function serverResponseException(int $code) : \Horde_Imap_Client_Exception_ServerResponse
	{
		return new class($code) extends \Horde_Imap_Client_Exception_ServerResponse
		{
			public function __construct(int $code)
			{
				$this->code = $code;
			}
		};
	}

	private function nonexistentException() : \Horde_Imap_Client_Exception_ServerResponse
	{
		return $this->serverResponseException(\Horde_Imap_Client_Exception::NONEXISTENT);
	}

	/** @param string[] $onlyMethods additional methods (besides __get/getNameSpaceArray/parentOpenMailbox) to mock */
	private function mockImap(array $onlyMethods = []) : Imap
	{
		$imap = $this->getMockBuilder(Imap::class)
			->disableOriginalConstructor()
			->onlyMethods(array_unique(array_merge(['__get', 'getNameSpaceArray', 'parentOpenMailbox'], $onlyMethods)))
			->getMock();
		$imap->method('__get')->willReturn(null);
		// 'others' delimiter deliberately kept as '/' (same as canonical) so this test exercises
		// only openMailbox()'s own retry logic, not canonicalPath()/hordeMailbox()'s separate
		// delimiter-translation behaviour for a real owner email address containing dots
		$imap->method('getNameSpaceArray')->willReturn([
			'personal' => [['delimiter' => '.', 'name' => '']],
			'others' => [['delimiter' => '/', 'name' => 'user/']],
		]);
		return $imap;
	}

	public function testRetriesOnceAgainstInboxForABareSharedOwnerPath()
	{
		$imap = $this->mockImap();
		$nonexistent = $this->nonexistentException();
		$seen = [];
		$imap->method('parentOpenMailbox')->willReturnCallback(function ($mailbox, $mode) use (&$seen, $nonexistent)
		{
			$seen[] = $mailbox;
			if (count($seen) === 1)
			{
				throw $nonexistent;
			}
			return 'opened:'.$mailbox;
		});

		$result = $imap->openMailbox('user/otherperson@example.com');

		$this->assertSame('opened:user/otherperson@example.com/INBOX', $result);
		$this->assertSame(['user/otherperson@example.com', 'user/otherperson@example.com/INBOX'], $seen);
	}

	public function testNeverRetriesForANonBareOwnerPath()
	{
		$imap = $this->mockImap();
		$nonexistent = $this->nonexistentException();
		$calls = 0;
		$imap->method('parentOpenMailbox')->willReturnCallback(function ($mailbox, $mode) use (&$calls, $nonexistent)
		{
			$calls++;
			throw $nonexistent;
		});

		$this->expectException(\Horde_Imap_Client_Exception_ServerResponse::class);
		try
		{
			$imap->openMailbox('INBOX.Archive');
		}
		finally
		{
			$this->assertSame(1, $calls, 'never retried - "INBOX.Archive" is not a bare shared-owner path');
		}
	}

	public function testDoesNotRetryOnADifferentErrorCode()
	{
		$imap = $this->mockImap();
		$other = $this->serverResponseException(\Horde_Imap_Client_Exception::ALREADYEXISTS);
		$calls = 0;
		$imap->method('parentOpenMailbox')->willReturnCallback(function ($mailbox, $mode) use (&$calls, $other)
		{
			$calls++;
			throw $other;
		});

		$this->expectException(\Horde_Imap_Client_Exception_ServerResponse::class);
		try
		{
			$imap->openMailbox('user/otherperson@example.com');
		}
		finally
		{
			$this->assertSame(1, $calls, 'never retried - not a NONEXISTENT response');
		}
	}

	public function testDoesNotRetryWhenTheBareOwnerPathIsDirectlySelectable()
	{
		// this install's own classic Dovecot shared-namespace setup: the bare owner path IS
		// directly selectable, equal to that user's own Inbox - must keep working completely
		// untouched, never even reaching the catch block's retry
		$imap = $this->mockImap();
		$calls = 0;
		$imap->method('parentOpenMailbox')->willReturnCallback(function ($mailbox, $mode) use (&$calls)
		{
			$calls++;
			return 'opened:'.$mailbox;
		});

		$result = $imap->openMailbox('user/otherperson@example.com');

		$this->assertSame('opened:user/otherperson@example.com', $result);
		$this->assertSame(1, $calls, 'succeeded on the first attempt - no retry needed or triggered');
	}
}
