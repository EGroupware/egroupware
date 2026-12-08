<?php
/**
 * EGroupware Preferences: a user lists only his own ACL in the access-rights list
 *
 * @link https://www.egroupware.org
 * @package preferences
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Preferences\Access;

require_once __DIR__.'/../../../api/tests/LoggedInTest.php';
require_once __DIR__.'/../../../api/tests/AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;

/**
 * admin_acl::get_rows(), which preferences_acl lists the access rights with, returns a non-admin only grants
 * involving himself: neither another account_id nor a row id naming someone else's grant lists anything.
 *
 * Owner, grantee and actor are fresh accounts in test groups only, with the Addressbook run right only.
 * The owner grants the grantee READ on its addressbook; the actor has no relation to either.
 */
class ForeignAclListTest extends LoggedInTest
{
	use AclFixtureTrait;

	protected function tearDown() : void
	{
		try
		{
			$this->restoreAclFixtures();
		}
		finally
		{
			parent::tearDown();
		}
	}

	/**
	 * Owner, grantee and actor, and the owner's addressbook grant to the grantee
	 *
	 * @return array [$owner, $actor, $row_id]
	 */
	protected function fixture() : array
	{
		$owner = $this->createTestAccount();
		$grantee = $this->createTestAccount();
		$actor = $this->createTestAccount();
		foreach([$owner, $grantee, $actor] as $account)
		{
			$this->isolateTestAccount($account, [$this->createTestGroup([$account])], ['addressbook']);
		}
		$this->setAcl('addressbook', $grantee, $owner, Acl::READ);
		return [$owner, $actor, "addressbook:$owner:$grantee"];
	}

	/**
	 * Ids of the rows get_rows() returns, with a query as the list sends it
	 */
	protected static function listedIds(array $query) : array
	{
		$query += [
			'start' => 0, 'num_rows' => 50, 'order' => 'acl_appname', 'sort' => 'ASC',
			'filter' => 'other', 'filter2' => '', 'col_filter' => [],
			'acl_rights' => Api\Hooks::process(['location' => 'acl_rights', 'owner' => $query['account_id'] ?? null], [], true),
		];
		$rows = [];
		\admin_acl::get_rows($query, $rows);
		return array_values(array_column(array_filter((array)$rows, 'is_array'), 'id'));
	}

	public function testOtherAccountsGrantsAreNotListed()
	{
		[$owner, $actor, $row_id] = $this->fixture();

		$listed = $this->asTestAccount($actor, function() use ($owner)
		{
			$this->assertArrayNotHasKey('admin', $GLOBALS['egw_info']['user']['apps'], 'the actor must not be an admin');
			return self::listedIds(['account_id' => $owner]);
		});
		$this->assertNotContains($row_id, $listed);
		$this->assertSame([], $listed, 'nothing of the owner may be listed');
	}

	public function testOtherAccountsGrantIsNotListedById()
	{
		[, $actor, $row_id] = $this->fixture();

		$listed = $this->asTestAccount($actor, fn() => self::listedIds(['account_id' => $actor, 'col_filter' => ['id' => [$row_id]]]));
		$this->assertSame([], $listed);
	}

	public function testOwnGrantsAreListed()
	{
		[$owner, , $row_id] = $this->fixture();

		[$by_account, $by_id] = $this->asTestAccount($owner, fn() => [
			self::listedIds(['account_id' => $owner]),
			self::listedIds(['account_id' => $owner, 'col_filter' => ['id' => [$row_id]]]),
		]);
		$this->assertContains($row_id, $by_account);
		$this->assertSame([$row_id], $by_id);
	}
}
