<?php
/**
 * EGroupware API: Mail::isDraftFolder()/isTrashFolder()/isSentFolder()/isTemplateFolder() -
 * ticket #128991
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api\Mail;
use EGroupware\Api\Mail\Imap;
use PHPUnit\Framework\Attributes\AllowMockObjectsWithoutExpectations;

/**
 * Live report (ticket #128991): opening a message from the Drafts folder on a classic IMAP
 * account (reached via the local JMAP shim) whose real IMAP hierarchy delimiter is "." (not
 * "/") did not redirect to compose, showing a read-only view instead. Worked fine on an account
 * whose real delimiter already is "/" (ralf, live-confirmed).
 *
 * Root cause: Ui::displayMessage()'s classic branch reads the folder to check from the row-id
 * ($hA['folder']), which is ALWAYS the EGroupware-canonical "/"-joined path for a shim account
 * (Jmap\Imap::emailFromFetch()'s own canonicalPath() encoding) - but isDraftFolder() compared
 * that, via a plain stripos(), directly against the account's RAW configured acc_folder_draft
 * (eg. "INBOX.Drafts", real delimiter). "INBOX/Drafts" is never a substring of "INBOX.Drafts"
 * (or vice versa), so the check always failed for a non-"/"-delimited account - and always
 * trivially succeeded for a "/"-delimited one, since canonical and raw are then the same string.
 * isTrashFolder()/isSentFolder()/isTemplateFolder() share the identical pattern, so the same fix
 * (Mail::realFolderName(), api/src/Mail.php) covers all four.
 *
 * Same mocking style as ImapRealMailboxNameTest.php: a bare Mail subclass (private constructor
 * bypassed) with its own icServer set to a mocked Imap (fixed personal delimiter, no real IMAP
 * connection), getXxxFolder() stubbed to the raw configured name directly, folderExists()
 * stubbed true - isolates the string-comparison bug from _getSpecialUseFolder()'s own unrelated
 * existence/autocreate logic.
 */
#[AllowMockObjectsWithoutExpectations]
class SpecialUseFolderDelimiterTranslationTest extends \PHPUnit\Framework\TestCase
{
	private function mockImap(string $personalDelimiter) : Imap
	{
		$imap = $this->getMockBuilder(Imap::class)
			->disableOriginalConstructor()
			->onlyMethods(['getNameSpaceArray', 'login'])
			->getMock();
		$imap->method('getNameSpaceArray')->willReturn([
			'personal' => [['delimiter' => $personalDelimiter, 'name' => '']],
			'others' => [['delimiter' => $personalDelimiter, 'name' => 'user'.$personalDelimiter]],
		]);
		$imap->method('login')->willReturn(null);
		return $imap;
	}

	private function fakeMail(string $personalDelimiter, string $draftFolder='INBOX.Drafts',
		string $trashFolder='INBOX.Trash') : Mail
	{
		$icServer = $this->mockImap($personalDelimiter);
		return new class($icServer, $draftFolder, $trashFolder) extends Mail
		{
			private string $draftFolder;
			private string $trashFolder;
			public function __construct(Imap $icServer, string $draftFolder, string $trashFolder)
			{
				$this->icServer = $icServer;
				$this->draftFolder = $draftFolder;
				$this->trashFolder = $trashFolder;
			}
			function getDraftFolder($_checkexistance=TRUE) { return $this->draftFolder; }
			function getTrashFolder($_checkexistance=TRUE) { return $this->trashFolder; }
			function folderExists($_folder, $_forceCheck=false) { return true; }
		};
	}

	public function testDraftFolderMatchesCanonicalPathOnDotDelimitedAccount()
	{
		$mail = $this->fakeMail('.', 'INBOX.Drafts');

		$this->assertTrue($mail->isDraftFolder('INBOX/Drafts'));
	}

	public function testDraftFolderStillMatchesOnSlashDelimitedAccount()
	{
		$mail = $this->fakeMail('/', 'INBOX/Drafts');

		$this->assertTrue($mail->isDraftFolder('INBOX/Drafts'));
	}

	public function testDraftFolderStillMatchesARawNameCaller()
	{
		// classic callers (Send.php, Compose.php, mail_zpush, ...) already pass the real,
		// raw-delimiter name directly - realFolderName() must be a no-op for them too
		$mail = $this->fakeMail('.', 'INBOX.Drafts');

		$this->assertTrue($mail->isDraftFolder('INBOX.Drafts'));
	}

	public function testDraftFolderDoesNotMatchAnUnrelatedFolder()
	{
		$mail = $this->fakeMail('.', 'INBOX.Drafts');

		$this->assertFalse($mail->isDraftFolder('INBOX/Sent'));
	}

	public function testTrashFolderMatchesCanonicalPathOnDotDelimitedAccount()
	{
		$mail = $this->fakeMail('.', 'INBOX.Drafts', 'INBOX.Trash');

		$this->assertTrue($mail->isTrashFolder('INBOX/Trash'));
	}
}
