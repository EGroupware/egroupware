<?php
/**
 * EGroupware importexport: loading a definition must require the rights its own plugin needs,
 * not just the rights of the app the definition happens to be filed under
 *
 * @link http://www.egroupware.org
 * @package importexport
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

require_once realpath(__DIR__.'/../../api/tests/AppTest.php');

/**
 * A definition's own 'application' and its plugin's actual app do not have to match - a
 * non-admin user with rights to 'application' only must not be able to load a definition whose
 * plugin belongs to an app (eg. admin) they don't have.
 */
class ImportexportDefinitionPluginRightsTest extends \EGroupware\Api\AppTest
{
	/** @var int|null definition_id created by the current test, cleaned up in tearDown */
	private $definition_id;

	protected function tearDown(): void
	{
		if ($this->definition_id)
		{
			$so = new EGroupware\Api\Storage\Base(importexport_definitions_bo::_appname, importexport_definitions_bo::_defintion_table);
			$so->delete(array('definition_id' => $this->definition_id));
			$this->definition_id = null;
		}
		parent::tearDown();
	}

	private function uniqueName(): string
	{
		return 'phpunit_test_def_'.bin2hex(random_bytes(6));
	}

	/**
	 * Save a definition filed under $application, whose plugin actually belongs to
	 * $plugin_app, owned by and allowed for the current user
	 *
	 * @return int definition_id
	 */
	private function saveCrossAppDefinition(string $application, string $plugin): int
	{
		$account_id = $GLOBALS['egw_info']['user']['account_id'];
		$data = array(
			'name' => $this->uniqueName(),
			'application' => $application,
			'plugin' => $plugin,
			'type' => 'export',
			'plugin_options' => array(),
			'filter' => array(),
			'owner' => $account_id,
			'allowed_users' => array($account_id),
		);
		(new importexport_definitions_bo())->save($data);

		$found = new importexport_definitions_bo(array('name' => $data['name']), true);
		$ids = $found->get_definitions();
		$this->assertNotEmpty($ids, 'saved definition must be findable by name afterwards');

		return (int)$ids[0];
	}

	/**
	 * A definition filed under an app the user has, whose plugin belongs to admin, must not load
	 * for a non-admin user
	 */
	public function testNonAdminCannotLoadDefinitionWithAdminOnlyPlugin()
	{
		$this->definition_id = $this->saveCrossAppDefinition('addressbook', 'admin_export_users_csv');

		$this->expectException(\EGroupware\Api\Exception\NoPermission::class);
		new importexport_definition($this->definition_id);
	}

	/**
	 * Same definition must still load fine for an admin - the fix must not lock out the
	 * legitimate admin use this plugin exists for
	 */
	public function testAdminCanStillLoadSameDefinition()
	{
		$this->definition_id = $this->saveCrossAppDefinition('addressbook', 'admin_export_users_csv');
		$definition_id = $this->definition_id;

		$this->asAdmin(function() use ($definition_id)
		{
			$definition = new importexport_definition($definition_id);
			$this->assertSame('admin_export_users_csv', $definition->plugin);
		});
	}

	/**
	 * A definition whose plugin actually belongs to an app the user has must still load fine -
	 * the fix must not block ordinary same-app usage
	 */
	public function testOwnAppPluginStillLoads()
	{
		$this->definition_id = $this->saveCrossAppDefinition('infolog', 'infolog_export_csv');

		$definition = new importexport_definition($this->definition_id);
		$this->assertSame('infolog_export_csv', $definition->plugin);
	}

	/**
	 * importexport_definitions_ui::import_definition() is only linked from the admin sidebox -
	 * it must refuse a non-admin the same way, independent of any definition's own plugin
	 */
	public function testImportDefinitionRefusesNonAdmin()
	{
		$this->expectException(\EGroupware\Api\Exception\NoPermission::class);
		(new importexport_definitions_ui())->import_definition();
	}
}
