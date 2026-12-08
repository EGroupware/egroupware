<?php
/**
 * EGroupware Api: pending file links of a new entry copy only files the user may read
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage link
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Access;

require_once __DIR__.'/../LoggedInTest.php';
require_once __DIR__.'/../AclFixtureTrait.php';

use EGroupware\Api;
use EGroupware\Api\AclFixtureTrait;
use EGroupware\Api\LoggedInTest;
use EGroupware\Api\Vfs;
use EGroupware\Api\Etemplate\Request;
use EGroupware\Api\Etemplate\Widget as BaseWidget;
use EGroupware\Api\Etemplate\Widget\Link as LinkWidget;

/**
 * End to end: the link-to widget of a not yet saved contact validates the pending file links the browser sends
 * back, the contact is saved, and Api\Link::link() copies the files into it. Files of the web server outside the
 * VFS, temp files not uploaded in this session and another user's private VFS file are not copied, whatever URL
 * names them; the user's own VFS file and the resolved path of an attachment of their own entry (as copying an
 * entry sends it) are.
 *
 * Owner and actor are fresh accounts in test groups only, with the Addressbook and Filemanager run rights only.
 * The owner's file is 0600 in its home directory, created as the owner. Contacts, their attachments and the
 * VFS files are removed in tearDown(), the accounts are deleted with their data.
 */
class PendingLinkFileTest extends LoggedInTest
{
	use AclFixtureTrait;

	/** @var int[] contacts to remove */
	protected $contacts = [];

	/** @var string[] VFS paths to remove */
	protected $vfs = [];

	/** @var \ReflectionProperty */
	protected $requestProperty;
	protected $origRequest;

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
		try
		{
			$this->requestProperty->setValue(null, $this->origRequest);
			$is_root = Vfs::$is_root;
			Vfs::$is_root = true;
			try
			{
				foreach($this->vfs as $path)
				{
					if (Vfs::file_exists($path)) Vfs::remove($path);
				}
				foreach($this->contacts as $contact_id)
				{
					$dir = Api\Link::vfs_path('addressbook', $contact_id, '', true);
					foreach(Vfs::scandir($dir) ?: [] as $name)
					{
						Vfs::remove("$dir/$name");
					}
					Api\Link::unlink(0, 'addressbook', $contact_id);
					$db = $GLOBALS['egw']->db;
					$db->delete('egw_addressbook_extra', ['contact_id' => $contact_id], __LINE__, __FILE__, 'addressbook');
					$db->delete('egw_addressbook', ['contact_id' => $contact_id], __LINE__, __FILE__, 'addressbook');
					$db->delete('egw_history_log', ['history_appname' => 'addressbook', 'history_record_id' => $contact_id], __LINE__, __FILE__);
					@rmdir('sqlfs://default'.$dir);
				}
			}
			finally
			{
				Vfs::$is_root = $is_root;
			}
			$this->vfs = $this->contacts = [];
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
	 * A test account with Addressbook and Filemanager run rights only, and its home directory
	 *
	 * @return array [$account_id, $home]
	 */
	protected function account() : array
	{
		$account_id = $this->createTestAccount();
		$this->isolateTestAccount($account_id, [$this->createTestGroup([$account_id])], ['addressbook', 'filemanager']);
		$home = '/home/'.Api\Accounts::id2name($account_id);
		if (!Vfs::file_exists($home))
		{
			$is_root = Vfs::$is_root;
			Vfs::$is_root = true;
			try
			{
				Vfs::mkdir($home, 0700, 0);
				Vfs::chown($home, $account_id);
				Vfs::chmod($home, 0700);
			}
			finally
			{
				Vfs::$is_root = $is_root;
			}
			$this->vfs[] = $home;
		}
		return [$account_id, $home];
	}

	/**
	 * Save a new contact of the current user with pending file links, as the link-to widget and the app do
	 *
	 * @param string[] $sources name => tmp_name of the pending file link
	 * @return array name => content of the attachment copied into the contact, or false
	 */
	protected function saveWithPendingFiles(string $tag, array $sources) : array
	{
		$to_id = [];
		foreach($sources as $name => $tmp_name)
		{
			$to_id[] = ['app' => Api\Link::VFS_APPNAME, 'id' => ['name' => "$name.txt", 'type' => 'text/plain', 'tmp_name' => $tmp_name]];
		}
		$widget = new LinkWidget();
		$widget->id = 'link_to';
		$widget->type = 'link-to';
		$validated = [];
		@$widget->validate('', ['cont' => []], ['link_to' => ['to_app' => 'addressbook', 'to_id' => $to_id]], $validated);

		$contact = ['n_fn' => "acltest pending links $tag", 'owner' => $GLOBALS['egw_info']['user']['account_id']];
		$contact_id = (int)(new Api\Contacts())->save($contact);
		$this->assertNotEmpty($contact_id, 'could not save the contact');
		$this->contacts[] = $contact_id;
		// one call per link: Link::link() stops at the first link that fails
		foreach($validated['link_to']['to_id'] ?? [] as $pending)
		{
			@Api\Link::link('addressbook', $contact_id, [$pending]);
		}
		$dir = Api\Link::vfs_path('addressbook', $contact_id, '', true);
		$copied = [];
		foreach(array_keys($sources) as $name)
		{
			$copied[$name] = @file_get_contents(Vfs::PREFIX."$dir/$name.txt");
		}
		return $copied;
	}

	public function testOtherUsersPrivateFileIsNotCopied()
	{
		$tag = bin2hex(random_bytes(3));
		[$owner, $owner_home] = $this->account();
		[$actor] = $this->account();
		$owner_lid = Api\Accounts::id2name($owner);
		$file = "$owner_home/acltest-secret-$tag.txt";
		$this->asTestAccount($owner, function() use ($file, $tag)
		{
			$this->assertNotFalse(file_put_contents(Vfs::PREFIX.$file, "secret $tag"));
			$this->assertTrue(Vfs::chmod($file, 0600));
		});
		$this->vfs[] = $file;

		$copied = $this->asTestAccount($actor, function() use ($tag, $file, $owner_lid)
		{
			$this->assertFalse(@file_get_contents(Vfs::PREFIX.$file), 'the actor must not read the owner\'s file');
			return $this->saveWithPendingFiles($tag, [
				'vfs'          => Vfs::PREFIX.$file,
				// a user name in the URL does not switch to that user's rights
				'vfs_as_owner'   => "vfs://$owner_lid@default$file",
				'sqlfs_as_owner' => "sqlfs://$owner_lid@default$file",
			]);
		});
		$this->assertSame(['sqlfs_as_owner' => false, 'vfs' => false, 'vfs_as_owner' => false], self::sorted($copied));
	}

	public function testServerFilesAreNotCopied()
	{
		$tag = bin2hex(random_bytes(3));
		[$actor] = $this->account();
		// a file the web server can read, outside temp_dir, and a temp file nobody uploaded
		$server_file = $GLOBALS['egw_info']['server']['files_dir']."/acltest-server-$tag.txt";
		$temp_file = tempnam($GLOBALS['egw_info']['server']['temp_dir'], 'acltest_');
		$this->assertNotFalse(file_put_contents($server_file, "server $tag"));
		$this->assertNotFalse(file_put_contents($temp_file, "temp $tag"));
		try
		{
			$copied = $this->asTestAccount($actor, fn() => $this->saveWithPendingFiles($tag, [
				'path'      => $server_file,
				'file_url'  => "file://$server_file",
				'php_filter' => "php://filter/resource=$server_file",
				'temp_file' => $temp_file,
			]));
		}
		finally
		{
			@unlink($server_file);
			@unlink($temp_file);
		}
		$this->assertSame(['file_url' => false, 'path' => false, 'php_filter' => false, 'temp_file' => false], self::sorted($copied));
	}

	public function testOwnFilesAreCopied()
	{
		$tag = bin2hex(random_bytes(3));
		[$actor, $home] = $this->account();
		$file = "$home/acltest-own-$tag.txt";
		$this->vfs[] = $file;

		$copied = $this->asTestAccount($actor, function() use ($tag, $file)
		{
			$this->assertNotFalse(file_put_contents(Vfs::PREFIX.$file, "own $tag"));
			// an own entry with an attachment: copying the entry sends the attachment's resolved stream URL
			$source = ['n_fn' => "acltest copy source $tag", 'owner' => $GLOBALS['egw_info']['user']['account_id']];
			$source_id = (int)(new Api\Contacts())->save($source);
			$this->assertNotEmpty($source_id, 'could not save the source contact');
			$this->contacts[] = $source_id;
			$attachment = Api\Link::vfs_path('addressbook', $source_id, 'attachment.txt', true);
			Vfs::mkdir(Vfs::dirname($attachment), 0, true);
			$this->assertNotFalse(file_put_contents(Vfs::PREFIX.$attachment, "attachment $tag"));
			$resolved = Vfs::resolve_url(Vfs::PREFIX.$attachment);
			$this->assertStringStartsNotWith(Vfs::PREFIX, $resolved, 'the attachment must resolve to its stream URL');

			return $this->saveWithPendingFiles($tag, [
				'own_vfs'    => Vfs::PREFIX.$file,
				'entry_copy' => $resolved,
			]);
		});
		$this->assertSame(['entry_copy' => "attachment $tag", 'own_vfs' => "own $tag"], self::sorted($copied));
	}

	protected static function sorted(array $map) : array
	{
		ksort($map);
		return $map;
	}
}
