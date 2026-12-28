<?php
/**
 * EGroupware - eTemplate serverside of linking widgets
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage etemplate
 * @link http://www.egroupware.org
 * @author Nathan Gray
 * @copyright 2011 Nathan Gray
 * @version $Id$
 */

namespace EGroupware\Api\Etemplate\Widget;

use InvalidArgumentException;
use EGroupware\Api\Etemplate;
use EGroupware\Api;

/**
 * eTemplate link widgets
 * Deals with creation and display of links between entries in various participating egw applications
 */
class Link extends Etemplate\Widget
{

	public $public_functions = array(
		'download_zip' => true
	);

	protected $legacy_options = 'only_app';

	/**
	 * Constructor
	 *
	 * @param string|\XMLReader $xml string with xml or XMLReader positioned on the element to construct
	 * @throws Api\Exception\WrongParameter
	 */
	public function __construct($xml = '')
	{
		if($xml) {
			parent::__construct($xml);
		}
	}

	/* Changes all link widgets to template
	protected static $transformation = array(
		'type' => array(
			'link-list'=>array(
				'value' => array('__callback__'=>'get_links'),
				'type' => 'template',
				'id' => 'etemplate.link_widget.list'
			)
		),
	);
	*/

	/**
	 * Set up what we know on the server side.
	 *
	 * Set the options for the application select.
	 *
	 * @param string $cname
	 * @param ?array $expand values for keys 'c', 'row', 'c_', 'row_', 'cont'
	 */
	public function beforeSendToClient($cname, ?array $expand=null)
	{
		$attrs = $this->attrs;
		$form_name = self::form_name($cname, $this->id, $expand);
		$value = self::get_array(self::$request->content, $form_name, false, true);

		if($value && !is_array($value) && !($this->attrs['onlyApp'] ?? $this->attrs['only_app']))
		{
			// Try to explode: app:id, or app,id which is how a customfield linking to an entry
			// of any app can be stored.  Whichever comes first ends the app, as an id can hold
			// either itself, eg. project:element.
			$app_length = strcspn($value, ':,');
			if($app_length === strlen($value))
			{
				throw new Api\Exception\WrongParameter("Wrong value sent to $this, needs to be an array. " . array2string($value));
			}
			$app = substr($value, 0, $app_length);
			$id = substr($value, $app_length + 1);
			if($value[$app_length] === ',' && strpos($id, ':') === false)
			{
				// stored by a widget that submitted more than the app and id, which got joined on
				list($id) = explode(',', $id);
			}
			$value =& self::get_array(self::$request->content, $form_name, true);
			$value = array('app' => $app, 'id' => $id);
		}
		elseif (!$value)
		{
			return;
		}


		// ToDo: implement on client-side
		if (empty($attrs['help'])) self::setElementAttribute($form_name, 'help', 'view this linked entry in its application');

		if (!empty($attrs['type']) && $attrs['type'] === 'link-list')
		{
			$app = $value['to_app'];
			$id  = $value['to_id'];
			$links = Api\Link::get_links($app,$id,'','link_lastmod DESC',true, $value['show_deleted']);
			foreach($links as $link) {
				$value[] = $link;
			}
		}

		// Record that the user was given edit-access to this app/id in the current request, so the
		// ajax_delete/ajax_link/ajax_link_comment methods can trust that decision (made here via the
		// widget's readonly state, which apps set eg. from their own Acl::EDIT check) instead of having
		// to re-derive edit-rights themselves, which is unreliable for apps without a 'file_access' hook.
		if (is_array($value) && !empty($value['to_app']) && !empty($value['to_id']) && !is_array($value['to_id']) &&
			!$this->is_readonly($cname, $form_name))
		{
			self::$request->allowLinkEdit($value['to_app'], $value['to_id']);
		}
	}

	/**
	 * Find links that match the given parameters
	 */
	public static function ajax_link_search($app, $type, $pattern, $options=array())
	{
		// an anonymous share-session visitor must never search another app's (eg. addressbook's)
		// entries this way - the share view never needs this, only ajax_link_title(s)
		if (!empty($GLOBALS['egw']->sharing))
		{
			throw new Api\Exception\NoPermission();
		}
		$options['type'] = $type ?: $options['type'];
		if(!$options['num_rows'])
		{
			$options['num_rows'] = max((int)$GLOBALS['egw_info']['user']['preference']['common']['maxmatchs'], 100);
		}

		$links = Api\Link::query($app, $pattern, $options);

		$response = Api\Json\Response::get();
		// convert associative array to a real array with value attribute, to preserve the order of numeric keys
		$result = array_values(array_map(static function ($key, $value)
		{
			if (is_array($value))
			{
				return $value+['value' => $key];
			}
			return [
				'value' => $key,
				'label' => $value,
			];
		}, array_keys($links), $links));
		if(array_key_exists('total', $options))
		{
			$result['total'] = $options['total'];
		}
		$response->data($result);
	}

	/**
	 * Return title for a given app/id pair
	 *
	 * @param string $app
	 * @param string|int $id
	 * @return string|boolean string with title, boolean false of permission denied or null if not found
	 */
	public static function ajax_link_title($app,$id)
	{
		$title = Api\Link::title($app, $id);
		//error_log(__METHOD__."('$app', '$id') = ".array2string($title));
		Api\Json\Response::get()->data($title);
	}

	/**
	 * Return titles for all given app and id's
	 *
	 * @param array $app_ids array with app => array(id, ...) pairs
	 * @return array with app => id => title
	 */
	public static function ajax_link_titles(array $app_ids)
	{
		$response = array();
		foreach($app_ids as $app => $ids)
		{
			if(count($ids))
			{
				$response[$app] = Api\Link::titles($app, $ids);
			}
			else
			{
				error_log(__METHOD__."(".array2string($app_ids).") got invalid title request: app=$app, ids=" . array2string($ids));
			}
		}
		Api\Json\Response::get()->data($response);
	}

	/**
	 * Check the caller may create/delete/comment a link between the two given endpoints
	 *
	 * As links are symmetric, edit-rights on either ONE of the two endpoints are sufficient
	 * (no need to also check read-rights on the other, the link-system already deals with links
	 * to entries a user can not see).
	 *
	 * First trusts an edit-access decision already recorded for the current request by
	 * beforeSendToClient() (set from the app's own readonly/Acl::EDIT check, which is the only
	 * reliable source for apps without a 'file_access' hook). Only if that's not available (no or
	 * unknown/stale $etemplate_exec_id, or neither endpoint whitelisted in it) does it fall back to
	 * a real Api\Link::file_access() check.
	 *
	 * @param string $app1
	 * @param string|int $id1
	 * @param string $app2 =''
	 * @param string|int $id2 =''
	 * @param string $etemplate_exec_id =null
	 * @return bool
	 */
	private static function checkLinkAccess($app1, $id1, $app2='', $id2='', $etemplate_exec_id=null)
	{
		if ($etemplate_exec_id && ($request = Api\Etemplate\Request::read($etemplate_exec_id, false)))
		{
			if ($app1 && $id1 && $request->isLinkEditAllowed($app1, $id1) ||
				$app2 && $id2 && $request->isLinkEditAllowed($app2, $id2))
			{
				return true;
			}
		}
		return $app1 && $id1 && Api\Link::file_access($app1, $id1, Api\Acl::EDIT) ||
			$app2 && $id2 && Api\Link::file_access($app2, $id2, Api\Acl::EDIT);
	}

	/**
	 * Check if a link target is one the user can see: false = no permission, null = does not exist
	 *
	 * Files (temp uploads) and apps without a title hook are not checked here.
	 *
	 * @param array $link with values for keys "app" and "id"
	 * @return bool
	 */
	private static function isReadableTarget(array $link) : bool
	{
		return empty($link['app']) || $link['app'] == Api\Link::VFS_APPNAME ||
			!Api\Link::get_registry($link['app'], 'title') ||
			!in_array(Api\Link::title($link['app'], $link['id'] ?? null), [false, null], true);
	}

	/**
	 * Create links
	 *
	 * @param string $app
	 * @param string|int|array $id
	 * @param array $links
	 * @param string $etemplate_exec_id =null exec-id of the calling eTemplate, to verify edit-rights
	 * @throws Api\Exception\NoPermission if the user has no edit-rights on $app/$id
	 */
	public static function ajax_link($app, $id, Array $links, $etemplate_exec_id=null)
	{
		// $id is an array, or still falsy/unset, only for a not-yet-saved entry - Api\Link::link()
		// itself treats "is_array($id1) || !$id1" identically (accumulates into the array, never
		// writes to the DB, see Link::link()), so the permission check must recognize the same cases
		// as safe, not just the array one, or attaching a file/entry before the first save fails.
		if ($id && !is_array($id) && !self::checkLinkAccess($app, $id, '', '', $etemplate_exec_id))
		{
			throw new Api\Exception\NoPermission();
		}
		// Files need to know full path in tmp directory
		foreach($links as $key => $link) {
			// an entry can only be linked to entries the user can see
			if (is_array($link) && !self::isReadableTarget($link))
			{
				throw new Api\Exception\NoPermission();
			}
			if($link['app'] == Api\Link::VFS_APPNAME) {
				// $link['id'] is only ever a temp-file basename (see Etemplate\Widget\File) - never
				// trust it as a path component, or it becomes an arbitrary-file-read via traversal
				$tmp_name = basename((string)$link['id']);
				// only files uploaded in this session
				if (!File::check_upload($tmp_name, __METHOD__))
				{
					unset($links[$key]);
					continue;
				}
				if (is_dir($GLOBALS['egw_info']['server']['temp_dir']) && is_writable($GLOBALS['egw_info']['server']['temp_dir']))
				{
					$path = $GLOBALS['egw_info']['server']['temp_dir'] . '/' . $tmp_name;
				}
				else
				{
					$path = $tmp_name.'+';
				}
				$link['tmp_name'] = $path;
				$links[$key]['id'] = $link;
			}
		}
		$result = Api\Link::link($app, $id, $links);

		$response = Api\Json\Response::get();
		$response->data(is_array($id) ? $id : $result !== false);
	}

	/**
	 * Confine the file of a pending file link (of a not yet saved entry) to what the user may attach
	 *
	 * The file is copied into the entry once it is saved, and its path comes back from the client, either as
	 * $link['id']['tmp_name'] or as $link['id'] itself. A plain path in temp_dir is only taken, if it was uploaded
	 * (or created for the user, see File::remember_upload()) in this session. Any other path or URL is read through
	 * the VFS, as vfs://default plus its path without query or fragment, so the user's VFS rights apply and the
	 * client can not choose a stream wrapper or its options (eg. the mount options in a filesystem:// URL, which
	 * Vfs::resolve_url() would take from a query). The host of a vfs:// URL is no choice: Vfs::resolve_url() uses
	 * the user's own domain, account and session.
	 *
	 * @param array $link pending link with keys "app" (Api\Link::VFS_APPNAME) and "id"
	 * @return array|null the link, its path changed to a vfs:// URL if necessary, or null if the file is not taken
	 */
	private static function confinePendingFile(array $link) : ?array
	{
		$path = is_array($link['id'] ?? null) ? ($link['id']['tmp_name'] ?? null) : ($link['id'] ?? null);
		if (!is_string($path) || $path === '')
		{
			return null;
		}
		if (!($scheme = parse_url($path, PHP_URL_SCHEME)) &&
			dirname($path) === rtrim($GLOBALS['egw_info']['server']['temp_dir'], '/'))
		{
			return File::check_upload($path, __METHOD__) ? $link : null;
		}
		// path only: Vfs::resolve_url() appends a query to the mount's URL (eg. mount options of filesystem://)
		$vfs_path = Api\Vfs::parse_url($path, PHP_URL_PATH);
		if (!is_string($vfs_path) || $vfs_path === '' || $vfs_path[0] !== '/')
		{
			return null;
		}
		if (is_array($link['id']))
		{
			$link['id']['tmp_name'] = Api\Vfs::PREFIX.$vfs_path;
		}
		else
		{
			$link['id'] = Api\Vfs::PREFIX.$vfs_path;
		}
		return $link;
	}

	/**
	 * Get the mime type of an attachment, for links listed without it (see Api\Link::list_attached())
	 *
	 * @param string $app app of the entry the file is attached to
	 * @param string|int $id id of the entry
	 * @param string $file name of the attachment
	 */
	public static function ajax_attachment_mime($app, $id, $file)
	{
		Api\Json\Response::get()->data(Api\Link::attachment_mime($app, $id, $file));
	}

	public static function ajax_link_list($value)
	{
		$app = $value['to_app'];
		$id = $value['to_id'];

		// unlike ajax_link()/ajax_delete(), there's no not-yet-saved-entry case to exempt here -
		// listing links only ever makes sense for an already-saved entry, so $app/$id being set is
		// always a real entry to check read-access on. A non-scalar $id has no real access decision
		// to make either - reject it rather than silently skipping the check, so it can't become an
		// access check bypass if a future change to Api\Link::get_links()/title() ever stops
		// failing closed on that shape by itself.
		if ($app && $id && (is_array($id) || !Api\Link::file_access($app, $id)))
		{
			throw new Api\Exception\NoPermission();
		}

		$links = Api\Link::get_links($app, $id, $value['only_app']??'', 'link_lastmod DESC, link_id DESC',
			true, $value['show_deleted']??false, $value['limit']??null);

		$only_links = [];
		// A positive only_app makes get_links() return bare IDs, whose link data (remark, owner,
		// ...) has to be fetched separately.  A negated one ("!projectmanager") already returns
		// complete link arrays, and is not an app name get_links_multiple() could be asked about -
		// passing it there fatals on the array-of-links it would get as its list of entry IDs.
		if(!empty($value['only_app']) && $value['only_app'][0] !== '!')
		{
			$only_links = Api\Link::get_links_multiple($value['only_app'], $links);
		}
		foreach($links as $link_id => &$link)
		{
			if(!is_array($link) && array_key_exists($link, $only_links))
			{
				$only_id = $link;
				$link = array_merge(
					$only_links[$link][$link_id] ?? [],
					['id' => $only_id, 'app' => $value['only_app']]
				);
			}
			$link['title'] = Api\Link::title($link['app'], $link['id'], $link);
			if($link['app'] == Api\Link::VFS_APPNAME)
			{
				$link['target'] = '_blank';
				$link['help'] = lang('Delete this file');
				$link['title'] = Api\Vfs::decodePath($link['title']);
				$link['icon'] = Api\Link::vfs_path($link['app2'], $link['id2'], $link['id'], true);

				$link['download_url'] = Api\Vfs::download_url($link['icon']);
				// Make links to directories load in filemanager
				if($link['type'] == Api\Vfs::DIR_MIME_TYPE)
				{
					$link['target'] = 'filemanager';
				}
				else
				{
					$stat = Api\Vfs::lstat($link['icon']);
					$link['mode'] = $stat['mode'];
				}
			}
			else
			{
				$link['icon'] = Api\Link::get_registry($link['app'], 'icon');
				$link['help'] = lang('Remove this link (not the entry itself)');
			}
		}

		$response = Api\Json\Response::get();
		// Strip keys, unneeded and cause index problems on the client side
		$result = array_values($links);
		$result['total'] = Api\Link\Storage::$row_count;
		$response->data($result);
	}

	/**
	 * Allow changing of comment after link is created
	 *
	 * @param int $link_id
	 * @param string $comment
	 * @param string $etemplate_exec_id =null exec-id of the calling eTemplate, to verify edit-rights
	 * @throws Api\Exception\NoPermission if the user has no edit-rights on either endpoint of the link
	 */
	public static function ajax_link_comment($link_id, $comment, $etemplate_exec_id=null)
	{
		$result = false;
		if((int)$link_id > 0)
		{
			$link = Api\Link::get_link((int)$link_id);
			if (!$link || !self::checkLinkAccess($link['link_app1'], $link['link_id1'], $link['link_app2'], $link['link_id2'], $etemplate_exec_id))
			{
				throw new Api\Exception\NoPermission();
			}
			Api\Link::update_remark((int)$link_id, $comment);
			$result = true;
		}
		else
		{
			$link = Api\Link::get_link((int)$link_id);
			if($link && $link['app'] == Api\Link::VFS_APPNAME)
			{
				$files = Api\Link::list_attached($link['app2'],$link['id2']);
				$file = $files[(int)$link_id];
				$path = Api\Link::vfs_path($link['app2'],$link['id2'],$file['id']);
				$result = Api\Vfs::proppatch($path, array(array('name' => 'comment', 'val' => $comment)));
			}
		}
		$response = Api\Json\Response::get();
		$response->data($result !== false);
	}

	/**
	 * Symlink/copy/move an existing file in filemanager
	 *
	 * @param string $app_id app's id, e.g. infolog:2
	 * @param array $files an array of paths
	 * @param string $action custom action, default is null which
	 * means link action (actions: copy, move)
	 *
	 * @return nothing
	 */
	public static function ajax_link_existing($app_id, $files, $action = null)
	{
		list($app, $id, $dest_file) = explode(':', $app_id);

		// checked against the bare entry id, before $dest_file (a not-yet-existing target's
		// filename, no access decision to make on it) gets appended below
		if ($id && !self::checkLinkAccess($app, $id))
		{
			throw new Api\Exception\NoPermission();
		}

		if($id && $dest_file && trim($dest_file) !== '')
		{
			$id .= "/$dest_file";
		}
		$target_path = Api\Link::vfs_path($app, $id, '', true);
		if(empty($id))
		{
			// Target does not yet exist
			$target_path = Vfs::get_temp_dir($app);
			Api\Vfs::mkdir($target_path);
			if($dest_file && trim($dest_file) !== '')
			{
				$target_path .= "/$dest_file";
			}
			if(str_ends_with($target_path, '/'))
			{
				Api\Vfs::mkdir($target_path);
			}
		}

		if(!is_array($files)) $files = array($files);

		if ($action == "copy")
		{
			Api\Vfs::copy_files($files, $target_path);
		}
		elseif ($action == "move")
		{
			$errs = $moved = [];
			Api\Vfs::move_files($files, $target_path, $errs, $moved);
		}
		else
		{
			if($dest_file && !str_ends_with($dest_file, '/') && count($files) == 1)
			{
				// 1 file to a specific filename, overwrite if already there
				if($id && file_exists($target_path))
				{
					unlink($target_path);
				}
				// Maybe add session ID if no ID?
				Api\Vfs::symlink($files[0], $target_path);
				if(empty($id))
				{
					// No ID, need to send where to find the file
					Api\Json\Response::get()->data(array(['path' => $files[0], 'tmp_name' => $target_path,
														  'name' => $dest_file]));
				}
			}
			else
			{
				$data = [];
				foreach($files as $target)
				{
					Api\Link::link_file($app, $id, $target);
					if(empty($id))
					{
						Api\Vfs::symlink($target, $target_path . basename($target));
						$data[] = ['path' => $target, 'tmp_name' => $target_path . basename($target)];
					}
				}
				if(count($data) > 0)
				{
					Api\Json\Response::get()->data($data);
				}
			}
		}
	}

	/**
	 * Copy a linked file to somewhere else in the VFS
	 *
	 * @param $file Array of file information
	 * @param $target Target path
	 * @param $button_id
	 */
	public static function ajax_copy_to($file_info, $target, $button_id)
	{
		// same READ check download_zip() uses: copying requires seeing the file, not editing the entry
		if (!empty($file_info['app2']) && !empty($file_info['id2']) &&
			!Api\Link::file_access($file_info['app2'], $file_info['id2']))
		{
			throw new Api\Exception\NoPermission();
		}

		$error_count = 0;
		$copied = array();
		Api\Vfs::copy_files([Api\Link::vfs_path($file_info['app2'], $file_info['id2'], $file_info['id'], true)], $target,$error_count,$copied);

		$response = Api\Json\Response::get();
		$response->message(lang('%1 files copied',count($copied)));
	}

	/**
	 * Delete a link specified by its link_id
	 *
	 * @param int $value link_id to delete
	 * @param string $etemplate_exec_id =null exec-id of the calling eTemplate, to verify edit-rights
	 * @return void
	 * @throws Api\Json\Exception|InvalidArgumentException
	 * @throws Api\Exception\NoPermission if the user has no edit-rights on either endpoint of the link
	 */
	public static function ajax_delete(int $value, $etemplate_exec_id=null)
	{
		if (!$value)
		{
			throw new InvalidArgumentException();
		}
		// negative link_id's are VFS file-attachments: already ACL-checked via the links:// stream-wrapper
		// backing the /apps VFS mount (Vfs\Links\StreamWrapper::check_extended_acl() -> Api\Link::file_access())
		if ($value > 0)
		{
			$link = Api\Link::get_link($value);
			if (!$link || !self::checkLinkAccess($link['link_app1'], $link['link_id1'], $link['link_app2'], $link['link_id2'], $etemplate_exec_id))
			{
				throw new Api\Exception\NoPermission();
			}
		}
		$response = Api\Json\Response::get();
		$response->data(Api\Link::unlink($value));
	}

	/**
	 * Download the files linked to the given entry as one ZIP.
	 *
	 * Because of the $public_functions entry, this is callable as a menuaction.
	 * This lets us just open the URL with app & id parametrs and get a ZIP.  If
	 * the entry has no linked files, the ZIP will still be returned, but it will
	 * be empty.
	 */
	public static function download_zip()
	{
		$app = $_GET['app'];
		$id = $_GET['id'];
		if(Api\Link::file_access($app, $id))
		{
			$app_path = Api\Link::vfs_path($app,$id,'',true);

			// Pass the files linked, not the entry path
			$files = Api\Vfs::find($app_path);
			if($files[0] == $app_path)
			{
				array_shift($files);
			}
			Api\Vfs::download_zip($files, Api\Link::title($app, $id));
			exit;
		}
	}

	/**
	 * Validate input
	 *
	 * Following attributes get checked:
	 * - needed: value must NOT be empty
	 *
	 * @param string $cname current namespace
	 * @param array $expand values for keys 'c', 'row', 'c_', 'row_', 'cont'
	 * @param array $content
	 * @param array &$validated=array() validated content
	 */
	public function validate($cname, array $expand, array $content, &$validated=array())
	{
		$form_name = self::form_name($cname, $this->id, $expand);

		// must NOT run, if no $this->id given, as it would validate everything!
		if (!$this->is_readonly($cname, $form_name) && $this->id)
		{
			$value = $value_in =& self::get_array($content, $form_name, false, true);

			// keep values added into request by other ajax-functions, eg. files draged into htmlarea (Vfs)
			if((!$value || is_array($value) && !$value['to_id']) && is_array($expand['cont']) && is_array($expand['cont'][$this->id]) && !empty($expand['cont'][$this->id]['to_id']))
			{
				if(!is_array($value))
				{
					$value = array(
						'to_app' => $expand['cont'][$this->id]['to_app'],
					);
				}
				$value['to_id'] = $expand['cont'][$this->id]['to_id'];
			}
			if((string)$value === '' && $this->required)
			{
				self::set_validation_error($form_name, lang('Field must not be empty !!!'), '');
				return;
			}
			// Link widgets can share IDs, make sure to preserve values from others
			$already = self::get_array($validated, $form_name, false, true);
			if(!empty($already) && $already != $value)
			{
				$value = array_merge((array)$value, (array)$already);
			}
			// Automatically do link if user selected entry but didn't click 'Link' button
			$link = self::get_array($content, self::form_name($cname, $this->id . '_link_entry'));
			// an entry the user can not see is quietly not linked
			if($this->type == 'link-to' && is_array($link) && $link['app'] && $link['id'] && self::isReadableTarget($link))
			{
				// Do we have enough information to link automatically?
				if(is_array($value) && $value['to_id'])
				{
					Api\Link::link($value['to_app'], $value['to_id'], $link['app'], $link['id']);
				}
				else
				{
					// Not enough information, leave it to the application
					if(!is_array($value['to_id'])) $value['to_id'] = array();
					$value['to_id'][] = $link;
				}
			}

			// links collected for a not yet saved entry come back from the client: quietly drop the ones the user can not see
			if (is_array($value) && is_array($value['to_id'] ?? null))
			{
				$value['to_id'] = array_filter($value['to_id'], static function($pending)
				{
					return !is_array($pending) || self::isReadableTarget($pending);
				});
			}

			// files of pending links come back from the client: only own uploads, or read through the VFS
			if (is_array($value) && is_array($value['to_id'] ?? null))
			{
				foreach($value['to_id'] as $key => &$pending)
				{
					if (is_array($pending) && ($pending['app'] ?? null) === Api\Link::VFS_APPNAME &&
						!($pending = self::confinePendingFile($pending)))
					{
						unset($value['to_id'][$key]);
					}
				}
				unset($pending);
			}

			// Look for files - normally handled by ajax
			$files = self::get_array($content, self::form_name($cname, $this->id . '_file'));
			if(is_array($files) && count($files) > 0 && !(is_array($value) && $value['to_id']))
			{
				$value = array();
				if (is_dir($GLOBALS['egw_info']['server']['temp_dir']) && is_writable($GLOBALS['egw_info']['server']['temp_dir']))
				{
					$path = $GLOBALS['egw_info']['server']['temp_dir'] . '/';
				}
				else
				{
					$path = '';
				}
				foreach($files as $name => $attrs)
				{
					// only files uploaded in this session
					if (!File::check_upload((string)$name, __METHOD__)) continue;
					if(!is_array($value['to_id'])) $value['to_id'] = array();
					$value['to_id'][] = array(
						'app'	=> Api\Link::VFS_APPNAME,
						'id'	=> array(
							'name'	=> $attrs['name'],
							'type'	=> $attrs['type'],
							// $name is only ever a temp-file basename - never trust it as a path
							// component, or it becomes an arbitrary-file-read via traversal
							'tmp_name'	=> $path.basename((string)$name)
						)
					);
				}
			}
			$valid =& self::get_array($validated, $form_name, true, is_null($value));
			if (true) $valid = $value;
			//error_log($this);
			//error_log("   " . array2string($valid));
		}
	}
}