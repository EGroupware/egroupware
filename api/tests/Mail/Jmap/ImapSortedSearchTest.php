<?php
/**
 * EGroupware Api: Test Api\Mail\Jmap\Imap's sorted search on IMAP servers with and without SORT
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Mail\Jmap;

/**
 * Imap::sortedSearch(), used by emailQuery() and the hasKeyword buckets:
 *
 * Without the SORT extension (eg. Office 365) a date sort must not go through Horde's client-side
 * sort, which FETCHes the envelope of every message in the folder. Instead a plain SEARCH is done
 * and the UIDs are returned in UID order, reversed for a descending sort.
 * With SORT, or for other sort criteria, the sort is passed to Horde's search() unchanged.
 *
 * Setup: a fake Horde_Imap_Client_Socket reports the SORT capability or not, records the options
 * of every search() call and returns fixed UIDs in no particular order, as a server may.
 * Pass: search() is called exactly once with the expected options, and the returned UIDs and count
 * are as expected. No IMAP server or database needed.
 */
class ImapSortedSearchTest extends \PHPUnit\Framework\TestCase
{
	public function testDescendingDateSortWithoutSortCapabilityDoesAPlainSearchNewestUidFirst()
	{
		$imap = self::fakeImap(false);

		$result = self::sortedSearch($imap, [\Horde_Imap_Client::SORT_REVERSE, \Horde_Imap_Client::SORT_DATE]);

		$this->assertSame([[]], $imap->calls, 'plain SEARCH, no sort option for Horde');
		$this->assertSame([12, 7, 5, 3], $result['match']->ids);
		$this->assertSame(4, $result['count']);
	}

	public function testAscendingDateSortWithoutSortCapabilityReturnsOldestUidFirst()
	{
		$imap = self::fakeImap(false);

		$result = self::sortedSearch($imap, [\Horde_Imap_Client::SORT_DATE]);

		$this->assertSame([[]], $imap->calls);
		$this->assertSame([3, 5, 7, 12], $result['match']->ids);
	}

	public function testArrivalSortWithoutSortCapabilityAlsoUsesUidOrder()
	{
		$imap = self::fakeImap(false);

		$result = self::sortedSearch($imap, [\Horde_Imap_Client::SORT_REVERSE, \Horde_Imap_Client::SORT_ARRIVAL]);

		$this->assertSame([[]], $imap->calls);
		$this->assertSame([12, 7, 5, 3], $result['match']->ids);
	}

	public function testOtherSortWithoutSortCapabilityIsStillPassedToHorde()
	{
		$imap = self::fakeImap(false);
		$sort = [\Horde_Imap_Client::SORT_SUBJECT];

		$result = self::sortedSearch($imap, $sort);

		$this->assertSame([['sort' => $sort]], $imap->calls, 'Horde sorts by subject itself');
		$this->assertSame([7, 3, 12, 5], $result['match']->ids, 'result of search() returned unchanged');
	}

	public function testDateSortWithSortCapabilityIsPassedToHordeUnchanged()
	{
		$imap = self::fakeImap(true);
		$sort = [\Horde_Imap_Client::SORT_REVERSE, \Horde_Imap_Client::SORT_DATE];

		$result = self::sortedSearch($imap, $sort);

		$this->assertSame([['sort' => $sort]], $imap->calls, 'server sorts via SORT command');
		$this->assertSame([7, 3, 12, 5], $result['match']->ids, 'result of search() returned unchanged');
	}

	/**
	 * Call the private Imap::sortedSearch() with an unconditional query
	 */
	private static function sortedSearch(\Horde_Imap_Client_Socket $imap, array $sort) : array
	{
		return (new \ReflectionMethod(Imap::class, 'sortedSearch'))
			->invoke(null, $imap, 'INBOX', new \Horde_Imap_Client_Search_Query(), $sort);
	}

	/**
	 * Fake IMAP connection: no SORT capability unless $hasSort, search() always matches UIDs 7, 3, 12, 5
	 *
	 * @param bool $hasSort
	 * @return \Horde_Imap_Client_Socket with public array $calls: options of every search() call
	 */
	private static function fakeImap(bool $hasSort) : \Horde_Imap_Client_Socket
	{
		return new class($hasSort) extends \Horde_Imap_Client_Socket
		{
			public $calls = [];
			private $hasSort;

			public function __construct(bool $hasSort)
			{
				$this->hasSort = $hasSort;
			}

			public function queryCapability($capability)
			{
				return $capability === 'SORT' && $this->hasSort;
			}

			public function search($mailbox, $query = null, array $options = [])
			{
				$this->calls[] = $options;
				return [
					'match' => new \Horde_Imap_Client_Ids([7, 3, 12, 5]),
					'count' => 4,
				];
			}
		};
	}
}
