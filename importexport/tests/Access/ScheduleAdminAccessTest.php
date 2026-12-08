<?php
/**
 * EGroupware ImportExport: scheduling imports and exports requires admin rights
 *
 * @link https://www.egroupware.org
 * @package importexport
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Importexport\Access;

require_once __DIR__.'/../../../api/tests/LoggedInTest.php';
require_once __DIR__.'/../../../api/tests/AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;

/**
 * importexport_schedule_ui::index() and edit() are public menuactions: they refuse a non-admin, so a non-admin can
 * neither list the scheduled jobs nor cancel one by submitting its delete button.
 *
 * The actor is a fresh account in a test group only, with the ImportExport run right only. The job to cancel is a
 * far-future timer of another test account, created by the test and removed from egw_async in tearDown().
 */
class ScheduleAdminAccessTest extends LoggedInTest
{
	use AclFixtureTrait;

	/** @var string[] async ids to remove */
	protected $timers = [];

	protected function tearDown() : void
	{
		try
		{
			foreach($this->timers as $id)
			{
				$GLOBALS['egw']->db->delete('egw_async', ['async_id' => $id], __LINE__, __FILE__);
			}
			$this->timers = [];
		}
		finally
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
	}

	/**
	 * A non-admin test account with only the ImportExport run right
	 */
	protected function nonAdminActor() : int
	{
		$actor = $this->createTestAccount();
		$this->isolateTestAccount($actor, [$this->createTestGroup([$actor])], ['importexport']);
		return $actor;
	}

	protected function timerExists(string $id) : bool
	{
		return (bool)$GLOBALS['egw']->db->select('egw_async', 'async_id', ['async_id' => $id], __LINE__, __FILE__)->fetchColumn();
	}

	/**
	 * Run a ui method without printing the page
	 *
	 * The framework header closes one output buffer and Etemplate::exec() flushes the next one.
	 */
	protected static function silently(callable $callback)
	{
		$level = ob_get_level();
		ob_start();
		ob_start();
		ob_start();
		try
		{
			return $callback();
		}
		finally
		{
			while (ob_get_level() > $level)
			{
				ob_end_clean();
			}
		}
	}

	public function testNonAdminCanNotOpenScheduleList()
	{
		$actor = $this->nonAdminActor();
		$this->asTestAccount($actor, function()
		{
			$this->assertArrayNotHasKey('admin', $GLOBALS['egw_info']['user']['apps'], 'the actor must not be an admin');
			$this->expectException(Api\Exception\NoPermission\Admin::class);
			self::silently(fn() => (new \importexport_schedule_ui())->index());
		});
	}

	public function testNonAdminCanNotOpenScheduleEdit()
	{
		$actor = $this->nonAdminActor();
		$this->asTestAccount($actor, function()
		{
			$this->assertArrayNotHasKey('admin', $GLOBALS['egw_info']['user']['apps'], 'the actor must not be an admin');
			$this->expectException(Api\Exception\NoPermission\Admin::class);
			self::silently(fn() => (new \importexport_schedule_ui())->edit());
		});
	}

	public function testNonAdminCanNotCancelScheduledJob()
	{
		$owner = $this->createTestAccount();
		$actor = $this->nonAdminActor();
		$id = $this->timers[] = 'importexport-acltest-'.bin2hex(random_bytes(4));
		$this->assertTrue((bool)(new Api\Asyncservice())->set_timer(
			['year' => 2037, 'month' => 1, 'day' => 1, 'hour' => 0, 'min' => 0], $id,
			'EGroupware\\Api\\Translation::charset', ['acltest' => true], $owner), "could not set the timer $id");
		$this->assertTrue($this->timerExists($id));

		$refused = $this->asTestAccount($actor, function() use ($id)
		{
			try
			{
				self::silently(fn() => (new \importexport_schedule_ui())->index(['scheduled' => [['delete' => [urlencode($id) => 'pressed']]]]));
			}
			catch (Api\Exception\NoPermission\Admin $e)
			{
				return true;
			}
			return false;
		});
		$this->assertTrue($refused, 'the non-admin must get NoPermission\Admin');
		$this->assertTrue($this->timerExists($id), 'the scheduled job must not be cancelled');
	}

	public function testAdminCanOpenScheduleListAndEdit()
	{
		$this->asAdmin(function()
		{
			self::silently(fn() => (new \importexport_schedule_ui())->index());
			self::silently(fn() => (new \importexport_schedule_ui())->edit());
		});
		$this->addToAssertionCount(1);
	}
}
