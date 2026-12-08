<?php
/**
 * EGroupware InfoLog: the site configuration requires admin rights
 *
 * @link https://www.egroupware.org
 * @package infolog
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Infolog\Access;

require_once __DIR__.'/../../../api/tests/LoggedInTest.php';
require_once __DIR__.'/../../../api/tests/AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;

/**
 * infolog_ui::admin() is a public menuaction: it refuses a non-admin before writing anything.
 *
 * The actor is a fresh account in a test group only, with the InfoLog run right only. It submits the admin form
 * with the current configuration and a marker as sub_prefix. Every infolog row of egw_config is compared with a
 * snapshot taken before, and written back from the snapshot afterwards, whatever happened.
 */
class InfologAdminConfigTest extends LoggedInTest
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
	 * Every infolog config row, by name
	 */
	protected function configRows() : array
	{
		$rows = [];
		foreach($GLOBALS['egw']->db->select('egw_config', 'config_name,config_value', ['config_app' => 'infolog'], __LINE__, __FILE__) as $row)
		{
			$rows[$row['config_name']] = $row['config_value'];
		}
		ksort($rows);
		return $rows;
	}

	/**
	 * Write the infolog config back exactly as in the snapshot, and reload the config cache
	 */
	protected function restoreRows(array $snapshot) : void
	{
		$db = $GLOBALS['egw']->db;
		$db->delete('egw_config', ['config_app' => 'infolog'], __LINE__, __FILE__);
		foreach($snapshot as $name => $value)
		{
			$db->insert('egw_config', ['config_value' => $value], ['config_app' => 'infolog', 'config_name' => $name], __LINE__, __FILE__);
		}
		Api\Config::init_static(true);
	}

	public function testNonAdminCanNotSaveSiteConfig()
	{
		$actor = $this->createTestAccount();
		$group = $this->createTestGroup([$actor]);
		$this->isolateTestAccount($actor, [$group], ['infolog']);

		$snapshot = $this->configRows();
		$marker = 'acltest_'.bin2hex(random_bytes(3));
		try
		{
			$exception = $this->asTestAccount($actor, function() use ($marker)
			{
				$this->assertArrayNotHasKey('admin', $GLOBALS['egw_info']['user']['apps'], 'the actor must not be an admin');
				$config = Api\Config::read('infolog');
				$content = [
					'button'             => ['apply' => true],
					'copy_excludefields' => $config['copy_excludefields'] ?? null,
					'sub_excludefields'  => $config['sub_excludefields'] ?? null,
					'responsible_edit'   => $config['responsible_edit'] ?? null,
					'implicit_rights'    => $config['implicit_rights'] ?? 'read',
					'history'            => $config['history'] ?? '',
					'archived_readonly'  => $config['archived_readonly'] ?? null,
					'archived_editable'  => $config['archived_editable'] ?? null,
					'index_load_cfs'     => isset($config['index_load_cfs']) ? explode(',', $config['index_load_cfs']) : [],
					'sub_prefix'         => $marker,
					'allow_past_due_date'        => $config['allow_past_due_date'] ?? null,
					'limit_modified_n_month'     => $config['limit_modified_n_month'] ?? null,
					'responsible_contact_access' => $config['responsible_contact_access'] ?? null,
					'notification_type'  => 'note',
					'notification'       => $config[\infolog_tracking::CUSTOM_NOTIFICATION]['note'] ?? null,
				];
				ob_start();
				try
				{
					(new \infolog_ui())->admin($content);
				}
				catch (Api\Exception\NoPermission\Admin $e)
				{
					return $e;
				}
				finally
				{
					ob_end_clean();
				}
				return null;
			});
			$this->assertInstanceOf(Api\Exception\NoPermission\Admin::class, $exception);
			$this->assertSame($snapshot, $this->configRows(), 'the infolog config must be unchanged');
		}
		finally
		{
			$this->restoreRows($snapshot);
		}
	}

	public function testAdminCanOpenSiteConfig()
	{
		$this->asAdmin(function()
		{
			// the page is not printed: the framework header closes one buffer and exec() flushes the next one
			$level = ob_get_level();
			ob_start();
			ob_start();
			ob_start();
			try
			{
				(new \infolog_ui())->admin();
			}
			finally
			{
				while (ob_get_level() > $level)
				{
					ob_end_clean();
				}
			}
		});
		$this->addToAssertionCount(1);
	}
}
