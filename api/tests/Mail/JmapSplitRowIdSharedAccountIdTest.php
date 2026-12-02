<?php
/**
 * EGroupware API: Mail\Imap\Jmap::splitRowID() exposes the real owning accountId for a shared row
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api\Mail;

/**
 * Ticket #129111, case 1 (Birgit): opening an S/MIME (or TNEF/calendar-invite) message from
 * another user's mail:share-shared mailbox showed "Could not load this message." - traced to
 * MessageDisplayHandler::tryJmapNativeSpecialCase()/resolveSpecialCaseBody() calling
 * emailGet()/downloadBlob() without the folder owner's real JMAP accountId, so they silently
 * looked in the VIEWER's own account instead and found nothing. splitRowID() already decoded
 * Mail::decodeSharedMailboxId($folder) to resolve 'folder' (the real path) via
 * jmapClient()->folderId2path() - this test locks in that the SAME decoded accountId is now also
 * exposed as its own 'accountId' key, for those two callers to thread through.
 *
 * DB-free bare TestCase, same reasoning as JmapSplitRowIdMsgUidFallbackTest (relies on
 * Mail\Imap::init_static() only touching the DB when one is actually available).
 */
class JmapSplitRowIdSharedAccountIdTest extends \PHPUnit\Framework\TestCase
{
	private function fakeJmapAccount() : Mail\Imap\Jmap
	{
		return new class extends Mail\Imap\Jmap
		{
			public function __construct() {}
			protected function emailId2uid(string $emailId, string $messageId, string $folderId, ?string &$folder = null) : ?int
			{
				$folder = 'INBOX';
				return null;
			}
			public function jmapClient()
			{
				return new class {
					public function folderId2path(string $folderId, ?string $accountId = null)
					{
						return $accountId !== null ? "shared:$accountId:$folderId" : $folderId;
					}
				};
			}
		};
	}

	public function testAccountIdIsNullForAnOrdinaryNonSharedFolder()
	{
		$account = $this->fakeJmapAccount();

		$parts = $account->splitRowID('mailbox-id-1', 'jjaaaacki');

		$this->assertNull($parts['accountId']);
		$this->assertSame('mailbox-id-1', $parts['folder']);
	}

	public function testAccountIdIsDecodedForASharedMailboxFolder()
	{
		$account = $this->fakeJmapAccount();
		$encoded = Mail::SHARED_ACCOUNTS_ROOT_ID.'u99'.Mail::SHARED_ACCOUNT_SEP.'mailbox-id-1';

		$parts = $account->splitRowID($encoded, 'jjaaaacki');

		$this->assertSame('u99', $parts['accountId'],
			"the folder owner's real JMAP accountId must be exposed, not just consumed internally for 'folder'");
		$this->assertSame('shared:u99:mailbox-id-1', $parts['folder'],
			'folderId2path() must still get the real owning accountId too (pre-existing behaviour, unaffected)');
	}
}
