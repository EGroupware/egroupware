<?php
/**
 * Test EGroupware\Api\Mail\Jmap\Imap::messageExists() telling a fetched message from a placeholder
 *
 * @link http://www.egroupware.org
 * @package mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Mail;

use EGroupware\Api\Mail\Jmap\Imap as JmapShim;

/**
 * With caching enabled, Horde's fetch() returns an entry for every UID asked for, also for one the
 * IMAP server reported nothing about. Email/get must report those as not found: turned into an
 * email, they show up in the message list as a mail without subject or sender, received just now
 * and with an attachment - eg. for a new-mail push whose message is not (or no longer) in the folder.
 */
class JmapShimMissingMessageTest extends \PHPUnit\Framework\TestCase
{
	/**
	 * A result entry as Horde's cached fetch() creates it for every requested UID
	 */
	private function placeholder(int $uid) : \Horde_Imap_Client_Data_Fetch
	{
		$results = new \Horde_Imap_Client_Fetch_Results(\Horde_Imap_Client_Data_Fetch::class,
			\Horde_Imap_Client_Fetch_Results::UID);
		$data = $results->get($uid);
		$data->setUid($uid);
		return $data;
	}

	public function testUidTheServerDidNotReportIsNotAMessage()
	{
		$this->assertFalse(JmapShim::messageExists($this->placeholder(4711)));
	}

	public function testStaleCachedDataAloneIsNotAMessage()
	{
		$data = $this->placeholder(4711);
		$data->setEnvelope(['subject' => 'cached before the message was expunged']);
		$data->setSize(1234);

		$this->assertFalse(JmapShim::messageExists($data));
	}

	public function testMessageWithoutAnyFlagIsAMessage()
	{
		$data = $this->placeholder(4711);
		$data->setFlags([]);

		$this->assertTrue(JmapShim::messageExists($data), 'the server answers an unflagged message with an empty flag list');
	}

	public function testFlaggedMessageIsAMessage()
	{
		$data = $this->placeholder(4711);
		$data->setFlags(['\\seen']);

		$this->assertTrue(JmapShim::messageExists($data));
	}
}
