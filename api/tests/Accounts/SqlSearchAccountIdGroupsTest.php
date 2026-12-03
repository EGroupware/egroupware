<?php
/**
 * EGroupware Api: Accounts\Sql::search() combining a type filter with an account_id filter
 *
 * @link http://www.egroupware.org
 * @package api
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Tests\Accounts;

require_once __DIR__.'/../LoggedInTest.php';

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;

/**
 * Accounts\Sql::search() types "groupmembers+memberships" and "owngroups" build their own list of
 * account ids, holding group ids positive as stored in egw_accounts. An additional account_id
 * parameter holds group ids negative. Both lists are intersected, so the comparison has to ignore
 * the sign, or every group is dropped.
 *
 * Accounts::link_query() uses "groupmembers+memberships" for non-admins with the account_selection
 * preference "groupmembers", and the calendar owner search passes the accounts with calendar grants
 * as account_id, so groups could not be found there.
 */
class SqlSearchAccountIdGroupsTest extends LoggedInTest
{
	protected $saved_user;

	protected function setUp() : void
	{
		parent::setUp();
		if (Api\Accounts::getInstance()->config['account_repository'] !== 'sql')
		{
			$this->markTestSkipped('Accounts\Sql only');
		}
		$this->saved_user = $GLOBALS['egw_info']['user']['account_id'];
	}

	protected function tearDown() : void
	{
		$GLOBALS['egw_info']['user']['account_id'] = $this->saved_user;
		parent::tearDown();
	}

	#[\PHPUnit\Framework\Attributes\DataProvider('typeProvider')]
	public function testGroupSurvivesAccountIdFilter(string $type)
	{
		$accounts = Api\Accounts::getInstance();
		$default = $accounts->name2id('Default', 'account_lid', 'g');
		$this->assertNotFalse($default, 'the built-in Default group must exist');
		$members = $accounts->members($default, true);
		$this->assertNotEmpty($members, 'the Default group needs a member');
		$member = (int)reset($members);
		// the type filter is built for the current user, who must be a member of Default
		$GLOBALS['egw_info']['user']['account_id'] = $member;

		$found = $accounts->backend->search([
			'type'       => $type,
			'query'      => 'Default',
			'query_type' => 'all',
			'active'     => true,
			'account_id' => [$default, $member],
		]);

		$this->assertArrayHasKey($default, $found,
			"type '$type' with an account_id filter containing the group must still return the group");
	}

	public static function typeProvider() : array
	{
		return [
			'groupmembers+memberships' => ['groupmembers+memberships'],
			'owngroups'                => ['owngroups'],
			'both'                     => ['both'],
		];
	}
}
