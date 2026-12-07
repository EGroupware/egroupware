<?php
/**
 * EGroupware Api: Etemplate\Widget\Link::validate() links only entries the user can see
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage etemplate
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Etemplate\Widget;

require_once __DIR__.'/../../LoggedInTest.php';
require_once __DIR__.'/../../AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;
use EGroupware\Api\Etemplate\Request;
use EGroupware\Api\Etemplate\Widget as BaseWidget;

/**
 * Besides ajax_link(), a link-to widget creates links in validate(), from values the client submits: the links
 * collected for a not yet saved entry, and an entry picked but not linked with the "Link" button. Entries the user
 * can not see are quietly left out there (only a crafted submit can contain them).
 *
 * Fixtures: an InfoLog entry of the test user (readable) and one of a fresh test account that granted nothing
 * (unreadable), both removed again.
 */
class LinkValidateTargetTest extends LoggedInTest
{
	use Api\AclFixtureTrait;

	/** @var \ReflectionProperty */
	protected $requestProperty;
	protected $origRequest;
	/** @var int[] InfoLog entries to remove */
	protected $entries = [];

	protected function setUp() : void
	{
		parent::setUp();
		// validate()/is_readonly() use the protected static Widget::$request: a minimal stub, restored in tearDown()
		$this->requestProperty = new \ReflectionProperty(BaseWidget::class, 'request');
		$this->requestProperty->setAccessible(true);
		$this->origRequest = $this->requestProperty->getValue();
		$this->requestProperty->setValue(null, (new \ReflectionClass(Request::class))->newInstanceWithoutConstructor());
	}

	protected function tearDown() : void
	{
		$this->requestProperty->setValue(null, $this->origRequest);
		$db = $GLOBALS['egw']->db;
		foreach($this->entries as $id)
		{
			$db->delete('egw_links', "(link_app1='infolog' AND link_id1='$id') OR (link_app2='infolog' AND link_id2='$id')", __LINE__, __FILE__);
			foreach(['egw_infolog_extra', 'egw_infolog_users', 'egw_infolog'] as $table)
			{
				$db->delete($table, ['info_id' => $id], __LINE__, __FILE__, 'infolog');
			}
			$db->delete('egw_history_log', ['history_appname' => 'infolog', 'history_record_id' => $id], __LINE__, __FILE__);
		}
		$this->restoreAclFixtures();
		parent::tearDown();
	}

	protected function makeInfolog(int $owner) : int
	{
		// inserted directly: an entry of another account, without anybody's grant
		$db = $GLOBALS['egw']->db;
		$db->insert('egw_infolog', ['info_type' => 'task', 'info_subject' => 'LinkValidateTargetTest '.$this->name(),
			'info_des' => 'fixture', 'info_owner' => $owner, 'info_access' => 'private', 'info_status' => 'not-started',
			'info_datemodified' => time(), 'info_created' => time(), 'info_creator' => $owner, 'info_modifier' => $owner,
			'info_startdate' => 0, 'info_enddate' => 0], false, __LINE__, __FILE__, 'infolog');
		$this->assertNotEmpty($id = (int)$db->get_last_insert_id('egw_infolog', 'info_id'), 'could not create the fixture entry');
		return $this->entries[] = $id;
	}

	protected function validate(array $content) : array
	{
		$widget = new Link();
		$widget->id = 'link_widget';
		$widget->type = 'link-to';
		$validated = [];
		@$widget->validate('', ['cont' => []], $content, $validated);
		return $validated['link_widget'] ?? [];
	}

	public function testPendingLinksOfUnreadableEntriesAreDropped()
	{
		$readable = $this->makeInfolog((int)$GLOBALS['egw_info']['user']['account_id']);
		$unreadable = $this->makeInfolog($this->otherAccountId());

		$value = $this->validate(['link_widget' => [
			'to_app' => 'infolog',
			'to_id'  => [
				'pending1' => ['app' => 'infolog', 'id' => $readable, 'title' => 'readable'],
				'pending2' => ['app' => 'infolog', 'id' => $unreadable, 'title' => 'unreadable'],
			],
		]]);

		$ids = array_map(static fn($link) => (int)$link['id'], $value['to_id'] ?? []);
		$this->assertContains($readable, $ids, 'a pending link to a readable entry must be kept');
		$this->assertNotContains($unreadable, $ids, 'a pending link to an unreadable entry must be dropped');
	}

	public function testPickedUnreadableEntryIsNotLinkedOnSave()
	{
		$own = $this->makeInfolog((int)$GLOBALS['egw_info']['user']['account_id']);
		$readable = $this->makeInfolog((int)$GLOBALS['egw_info']['user']['account_id']);
		$unreadable = $this->makeInfolog($this->otherAccountId());

		foreach([$unreadable => false, $readable => true] as $target => $expected)
		{
			$this->validate([
				'link_widget' => ['to_app' => 'infolog', 'to_id' => $own],
				'link_widget_link_entry' => ['app' => 'infolog', 'id' => $target],
			]);
			$linked = (bool)$GLOBALS['egw']->db->select('egw_links', 'link_id', "link_app1='infolog' AND link_app2='infolog' AND ".
				"(link_id1='$own' AND link_id2='$target' OR link_id1='$target' AND link_id2='$own')", __LINE__, __FILE__)->fetchColumn();
			$this->assertSame($expected, $linked, $expected ? 'a picked readable entry must be linked' :
				'a picked unreadable entry must not be linked');
		}
	}
}
