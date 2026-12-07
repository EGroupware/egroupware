<?php
/**
 * EGroupware Api: File and Link widgets take only temp files uploaded in this session
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage etemplate
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Etemplate\Widget;

require_once __DIR__.'/../../LoggedInTest.php';

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;
use EGroupware\Api\Etemplate\Request;
use EGroupware\Api\Etemplate\Widget as BaseWidget;

/**
 * The client sends the temp name an upload was stored under. File::validate(), Link::validate() (the "<id>_file"
 * value) and Link::ajax_link() use it only if File::process_uploaded_file() registered it in this session; other
 * names are left out.
 *
 * Fixtures: two files in temp_dir (one registered as uploaded, one not) and a contact of the test user, all removed again.
 */
class UploadRegistryConsumersTest extends LoggedInTest
{
	/** @var \ReflectionProperty */
	protected $requestProperty;
	protected $origRequest;
	/** @var string[] temp files created */
	protected $files = [];
	protected $contact_id;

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
		foreach($this->files as $path)
		{
			if (file_exists($path)) unlink($path);
		}
		if ($this->contact_id)
		{
			self::removeContact($this->contact_id);
		}
		parent::tearDown();
	}

	/**
	 * Remove a fixture contact with its attachments and entry directory
	 *
	 * Contacts::delete() only marks a contact deleted, so the rows are removed directly. The links stream wrapper
	 * never removes the entry directory, so it is removed through sqlfs.
	 */
	public static function removeContact(int $contact_id)
	{
		Api\Link::unlink(0, 'addressbook', $contact_id);
		$db = $GLOBALS['egw']->db;
		$db->delete('egw_addressbook_extra', ['contact_id' => $contact_id], __LINE__, __FILE__, 'addressbook');
		$db->delete('egw_addressbook', ['contact_id' => $contact_id], __LINE__, __FILE__, 'addressbook');
		$db->delete('egw_history_log', ['history_appname' => 'addressbook', 'history_record_id' => $contact_id], __LINE__, __FILE__);
		$is_root = Api\Vfs::$is_root;
		Api\Vfs::$is_root = true;
		@rmdir('sqlfs://default'.Api\Link::vfs_path('addressbook', $contact_id, '', true));
		Api\Vfs::$is_root = $is_root;
	}

	/**
	 * @param bool $uploaded register it as uploaded in this session
	 * @return string name of the file in temp_dir
	 */
	protected function tempFile(bool $uploaded) : string
	{
		$path = tempnam($GLOBALS['egw_info']['server']['temp_dir'], 'phpunit_upload_');
		file_put_contents($path, ($uploaded ? 'uploaded ' : 'other ').$this->name());
		$this->files[] = $path;
		if ($uploaded)
		{
			File::remember_upload(basename($path));
		}
		return basename($path);
	}

	public function testFileValidateTakesOnlyUploadedFiles()
	{
		$uploaded = $this->tempFile(true);
		$other = $this->tempFile(false);

		$widget = new File();
		$widget->id = 'file_widget';
		$widget->attrs['multiple'] = true;
		$validated = [];
		@$widget->validate('', [], ['file_widget' => [
			$uploaded => ['name' => 'uploaded.txt', 'type' => 'text/plain'],
			$other    => ['name' => 'other.txt', 'type' => 'text/plain'],
		]], $validated);

		$names = array_map('basename', array_column($validated['file_widget'] ?? [], 'tmp_name'));
		$this->assertSame([$uploaded], $names, 'only the file uploaded in this session is taken');
	}

	public function testLinkValidateTakesOnlyUploadedFiles()
	{
		$uploaded = $this->tempFile(true);
		$other = $this->tempFile(false);

		$widget = new Link();
		$widget->id = 'link_widget';
		$validated = [];
		@$widget->validate('', ['cont' => []], ['link_widget_file' => [
			$uploaded => ['name' => 'uploaded.txt', 'type' => 'text/plain'],
			$other    => ['name' => 'other.txt', 'type' => 'text/plain'],
		]], $validated);

		$names = array_map(static fn($link) => basename($link['id']['tmp_name']), $validated['link_widget']['to_id'] ?? []);
		$this->assertSame([$uploaded], $names, 'only the file uploaded in this session is linked');
	}

	public function testAjaxLinkAttachesOnlyUploadedFiles()
	{
		$uploaded = $this->tempFile(true);
		$other = $this->tempFile(false);

		$data = ['n_fn' => 'UploadRegistryConsumersTest '.bin2hex(random_bytes(4)),
			'owner' => $GLOBALS['egw_info']['user']['account_id']];
		$this->assertNotFalse($this->contact_id = (new Api\Contacts())->save($data), 'could not create the fixture contact');

		@Link::ajax_link('addressbook', $this->contact_id, [
			['app' => Api\Link::VFS_APPNAME, 'id' => $other, 'name' => 'other.txt', 'type' => 'text/plain'],
			['app' => Api\Link::VFS_APPNAME, 'id' => $uploaded, 'name' => 'uploaded.txt', 'type' => 'text/plain'],
		]);
		Api\Json\Response::get()->initResponseArray();

		$attached = array_values(Api\Link::get_links('addressbook', $this->contact_id, Api\Link::VFS_APPNAME, '', true));
		$names = array_map(static fn($link) => is_array($link) ? $link['id'] : $link, $attached);
		$this->assertSame(['uploaded.txt'], $names, 'only the file uploaded in this session is attached');
	}
}
