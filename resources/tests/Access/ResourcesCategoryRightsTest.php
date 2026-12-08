<?php
/**
 * EGroupware Resources: what a user without rights on a resource's category gets from resources_bo
 *
 * @link https://www.egroupware.org
 * @package resources
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Resources\Access;

require_once __DIR__.'/../../../api/tests/LoggedInTest.php';
require_once __DIR__.'/../../../api/tests/AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;

/**
 * Resources rights are rights on categories (ACL location "L<cat_id>"). Fixtures: two fresh global resources
 * categories, "own" and "other"; resource Y in "own", resource X in "other". The actor, a fresh account in a test
 * group only (not in Default, run right for resources only), holds READ, ADD, EDIT and DELETE on "own" and nothing
 * on "other".
 *
 * resources_acl_bo caches the rights of whoever was the current user first, so the cache is invalidated after
 * every user switch. Resources, their history and the categories are removed in tearDown(), the accounts with
 * their data.
 */
class ResourcesCategoryRightsTest extends LoggedInTest
{
	use AclFixtureTrait;

	const APP = 'resources';

	/** @var string unique prefix of the names of this test's fixtures */
	protected $tag;

	/** @var int[] 'own' / 'other' => cat_id */
	protected $cats = [];

	/** @var int[] 'X' / 'Y' => res_id */
	protected $res = [];

	/** @var int */
	protected $actor;

	protected function setUp() : void
	{
		parent::setUp();
		$this->tag = 'acltest_'.bin2hex(random_bytes(3));
		\resources_acl_bo::invalidate_cache();

		$this->actor = $this->createTestAccount();
		$this->isolateTestAccount($this->actor, [$this->createTestGroup([$this->actor])], [self::APP]);

		$this->asAdmin(function()
		{
			$cats = new Api\Categories(Api\Categories::GLOBAL_ACCOUNT, self::APP);
			foreach(['own', 'other'] as $c)
			{
				$this->cats[$c] = (int)$cats->add(['name' => "$this->tag $c", 'parent' => 0, 'access' => 'public']);
				$this->assertNotEmpty($this->cats[$c], "could not create category $c");
			}
		});
		$db = $GLOBALS['egw']->db;
		foreach(['X' => 'other', 'Y' => 'own'] as $r => $c)
		{
			$db->insert('egw_resources', [
				'name' => "$this->tag $r",
				'short_description' => "$this->tag description of $r",
				'cat_id' => $this->cats[$c],
				'quantity' => 1, 'useable' => 1, 'bookable' => 1,
				'accessory_of' => -1,
				'res_created' => time(),
			], false, __LINE__, __FILE__, self::APP);
			$this->res[$r] = (int)$db->get_last_insert_id('egw_resources', 'res_id');
		}
		$this->setAcl(self::APP, 'L'.$this->cats['own'], $this->actor, Acl::READ|Acl::ADD|Acl::EDIT|Acl::DELETE);
	}

	protected function tearDown() : void
	{
		try
		{
			$db = $GLOBALS['egw']->db;
			$ids = array_values(array_filter($this->res));
			foreach($db->select('egw_resources', 'res_id', "name LIKE '".$this->tag."%'", __LINE__, __FILE__, false, '', self::APP) as $row)
			{
				$ids[] = (int)$row['res_id'];
			}
			if (($ids = array_values(array_unique($ids))))
			{
				foreach($ids as $id)
				{
					Api\Link::unlink(0, self::APP, $id, '', '', '', false);
				}
				$db->delete('egw_resources', ['res_id' => $ids], __LINE__, __FILE__, self::APP);
				if ($this->actor)
				{
					$db->delete('egw_history_log', ['history_appname' => [self::APP, 'api'], 'history_record_id' => $ids,
						'history_owner' => $this->actor], __LINE__, __FILE__);
				}
				foreach(['egw_rag' => ['rag_app', 'rag_app_id'], 'egw_rag_fulltext' => ['ft_app', 'ft_app_id']] as $table => [$app_col, $id_col])
				{
					if (in_array($table, $db->table_names(true)))
					{
						$db->delete($table, [$app_col => self::APP, $id_col => $ids], __LINE__, __FILE__);
					}
				}
			}
			if (($cat_ids = array_values(array_filter($this->cats))))
			{
				$this->asAdmin(function() use ($cat_ids)
				{
					$cats = new Api\Categories(Api\Categories::GLOBAL_ACCOUNT, self::APP);
					foreach($cat_ids as $cat_id)
					{
						$cats->delete($cat_id);
					}
				});
			}
			$this->res = $this->cats = [];
		}
		finally
		{
			$this->restoreAclFixtures();
			\resources_acl_bo::invalidate_cache();
			parent::tearDown();
		}
	}

	protected function dbRow(int $res_id)
	{
		return $GLOBALS['egw']->db->select('egw_resources', 'res_id,name,cat_id', ['res_id' => $res_id],
			__LINE__, __FILE__, false, '', self::APP)->fetch();
	}

	/**
	 * Run a callback as the actor, with the rights cache of the actor
	 */
	protected function asActor(callable $callback)
	{
		return $this->asTestAccount($this->actor, function() use ($callback)
		{
			\resources_acl_bo::invalidate_cache();
			try
			{
				return $callback();
			}
			finally
			{
				\resources_acl_bo::invalidate_cache();
			}
		});
	}

	/**
	 * res_ids get_rows() lists for a category filter
	 */
	protected static function listed(int $cat_id) : array
	{
		$rows = $readonlys = [];
		(new \resources_bo())->get_rows(['filter' => $cat_id, 'filter2' => -3, 'start' => 0, 'num_rows' => 50,
			'csv_export' => true], $rows, $readonlys);
		return array_map(static fn($row) => (int)($row['res_id'] ?? 0), array_filter($rows, 'is_array'));
	}

	public function testReadOfResourceInCategoryWithoutRightsIsRefused()
	{
		[$x, $y] = $this->asActor(fn() => [(new \resources_bo())->read($this->res['X']), (new \resources_bo())->read($this->res['Y'])]);
		$this->assertFalse($x, 'a resource of a category without rights must not be readable');
		$this->assertSame($this->res['Y'], (int)($y['res_id'] ?? 0), 'a resource of the own category is readable');
	}

	/**
	 * The calendar shows resources as participants, so the name stays; the description does not
	 */
	public function testCalendarInfoHidesDescriptionOfUnreadableResource()
	{
		[$x, $y] = $this->asActor(fn() => [
			(new \resources_bo())->get_calendar_info($this->res['X'])[0] ?? null,
			(new \resources_bo())->get_calendar_info($this->res['Y'])[0] ?? null,
		]);
		$this->assertSame("$this->tag X", $x['name'] ?? null, 'the name of an unreadable resource is kept');
		$this->assertArrayNotHasKey('short_description', $x, 'no description of an unreadable resource');
		$this->assertStringNotContainsString('description of X', json_encode($x));
		$this->assertSame("$this->tag description of Y", $y['short_description'] ?? null, 'a readable resource keeps its description');
	}

	public function testGetRowsIgnoresCategoryFilterWithoutRights()
	{
		[$other, $own] = $this->asActor(fn() => [self::listed($this->cats['other']), self::listed($this->cats['own'])]);
		$this->assertNotContains($this->res['X'], $other, 'a category without rights must not list its resources');
		$this->assertContains($this->res['Y'], $own, 'the own category lists its resources');
	}

	public function testSaveCannotTakeOverResourceOfUnreadableCategory()
	{
		$x = $this->res['X'];
		$y = $this->res['Y'];
		$this->asActor(function() use ($x, $y)
		{
			// control: a resource of the own category is saved
			$bo = new \resources_bo();
			$data = $bo->read($y);
			$data['name'] = "$this->tag Y renamed";
			$bo->save($data);
			$this->assertSame("$this->tag Y renamed", $this->dbRow($y)['name'], 'a resource of the own category is saved');

			// X moved into the own category
			$result = (new \resources_bo())->save(['res_id' => $x, 'cat_id' => $this->cats['own'], 'name' => "$this->tag X taken",
				'quantity' => 1, 'useable' => 1, 'accessory_of' => -1]);
			$this->assertIsString($result, 'save() must return an error message');
			$this->assertNotSame((string)$x, $result);
		});
		$row = $this->dbRow($x);
		$this->assertSame($this->cats['other'], (int)$row['cat_id'], 'the resource must stay in its category');
		$this->assertSame("$this->tag X", $row['name'], 'the resource must not be renamed');

		$this->assertFalse($this->asActor(fn() => (new \resources_bo())->read($x)), 'the resource is still not readable');
	}
}
