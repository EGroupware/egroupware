<?php

/**
 * EGroupware entry sharing
 *
 * @link http://www.egroupware.org
 * @author Nathan Gray
 * @package api
 * @subpackage Link
 * @copyright (c) 2018  Nathan Gray
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Link;

/**
 * Description of Sharing
 *
 * @author nathan
 */
class Sharing extends \EGroupware\Api\Sharing
{
	/**
	 * Flag in share_writable: the entry is shared with its files
	 */
	const SHARE_FILES = 8;

	/**
	 * Depth of files_check() calls: while > 0 only shares with SHARE_FILES count
	 *
	 * @var int
	 */
	protected static $files_checks = 0;

	/**
	 * Create sharing session
	 *
	 * Certain cases:
	 * a) there is not session $keep_session === null
	 *    --> create new anon session with just specified application rights
	 * b) there is a session $keep_session === true
	 *  b1) current user is share owner (eg. checking the link)
	 *      --> Show entry, preferrably not destroying current session
	 *  b2) current user not share owner
	 *		--> Need a limited UI to show entry
	 *
	 * @param boolean $keep_session =null null: create a new session, true: try mounting it into existing (already verified) session
	 * @return string with sessionid
	 */
	public static function create_session($keep_session=null)
	{
		$share = array();
		$success = static::check_token($keep_session, $share);
		if($success)
		{
			static::setup_entry($share);
			return static::login($keep_session, $share);
		}
		return '';
	}

	protected static function setup_entry(&$share)
	{

	}

	/**
	 * The anonymous user probably doesn't have the needed permissions to access
	 * the record, so we should set that up to avoid permission errors
	 */
	protected static function after_login(array $share)
	{
		list($app) = explode('::', $share['share_path']);

		// allow app (gets overwritten by session::create)
		$GLOBALS['egw_info']['flags']['currentapp'] = $app;
		$GLOBALS['egw_info']['user']['apps'] = array(
			$app => $GLOBALS['egw_info']['apps'][$app]
		);
	}

	/**
	 * Check the caller may share the entry: read access for a read-only share, edit access for a writable one
	 * (read access, if the app has no "file_access" hook to check edit access)
	 *
	 * The base Sharing::create() has no idea what "$path" (here "app::id", or "/apps/app/id"
	 * for Storage\Merge's "-files_only" share variant, see Merge::create_share()) means and
	 * can not check access itself, unlike Vfs\Sharing::create(), which validates via
	 * Vfs::check_access() before persisting a share row.
	 *
	 * @throws \EGroupware\Api\Exception\NoPermission if the caller can not read the entry, or not edit it for a writable share
	 */
	public static function create(string $action_id, $path, $mode, $name, $recipients, $extra = array())
	{
		if (preg_match('#^/apps/([^/]+)/([^/]+)$#', $path, $matches))
		{
			list(, $app, $id) = $matches;
		}
		else
		{
			list($app, $id) = explode('::', $path, 2);
		}
		// a writable share needs edit rights, if the app can check them: without a "file_access" hook
		// Link::file_access() can only check read access
		$writable = $mode == self::WRITABLE || (($extra['share_writable'] ?? 0) & 1);
		$required = $writable && \EGroupware\Api\Link::get_registry($app, 'file_access') ?
			\EGroupware\Api\Acl::EDIT : \EGroupware\Api\Acl::READ;
		if (!$app || !$id || !\EGroupware\Api\Link::file_access($app, $id, $required))
		{
			throw new \EGroupware\Api\Exception\NoPermission($required == \EGroupware\Api\Acl::EDIT ?
				"No edit access to '$path'!" : "No read access to '$path'!");
		}
		return parent::create($action_id, $path, $mode, $name, $recipients, $extra);
	}

	/**
	 * Get actions for sharing an entry from the given app
	 *
	 * @param string $appname
	 * @param int $group Current menu group
	 */
	public static function get_actions($appname, $group = 6)
	{
		$actions = parent::get_actions($appname, $group);

		// Add in merge to mail document
		if (!empty($GLOBALS['egw_info']['user']['apps']['mail']) && class_exists($appname.'_merge'))
		{
			$documents = call_user_func(array($appname.'_merge', 'document_action'),
				$GLOBALS['egw_info']['user']['preferences'][$appname]['document_dir'],
				1, 'Insert in document', 'shareDocument_'
			);
			$documents['order'] = 20;

			// Mail only
			if ($documents['children']['message/rfc822'])
			{
				// Just email already filtered out
				$documents['children'] = $documents['children']['message/rfc822']['children'];
			}
			foreach($documents['children'] as $key => &$document)
			{
				if(strpos($document['target'],'compose_') === FALSE)
				{
					unset($documents['children'][$key]);
					continue;
				}

				$document['allowOnMultiple'] = true;
				$document['onExecute'] = "javaScript:app.$appname.share_merge";
			}
			$documents['enabled'] = (bool)$documents['children'] && !!($GLOBALS['egw_info']['user']['apps']['stylite']) ?
					"javaScript:app.$appname.is_share_enabled" : false;
			$actions['share']['children']['shareDocuments'] = $documents;
		}

		return $actions;
	}

	/**
	 * Get a user interface for shared directories
	 */
	public function get_ui()
	{
		echo lang('EPL Only');
	}

	/**
	 * Rights the current session holds on an entry through entry-share links it opened
	 *
	 * Opening a share link (and passing its password) stores the share in the session
	 * ($GLOBALS['egw']->sharing, keyed by token), only those shares count. Whether each one is still valid,
	 * and writable, is read from the database on every check.
	 *
	 * An app supporting entry shares adds these rights in its per-entry ACL check, for the current user only, eg.
	 * Sharing::session_rights($app, $id) & $required
	 *
	 * Which entry a share opens, and with which rights, is up to its class: see entry_rights(). Sharing entries
	 * is EPL only, so only EGroupware\Stylite\Link\Sharing and its subclasses grant anything.
	 * While the entry's files are checked (files_check()), only shares including the files (SHARE_FILES) count.
	 *
	 * @param string $app
	 * @param string|int $id
	 * @return int Acl rights, eg. Acl::READ, or Acl::READ|Acl::EDIT for a writable share, 0 for none
	 */
	public static function session_rights(string $app, $id) : int
	{
		if (empty($GLOBALS['egw']->sharing) || !is_array($GLOBALS['egw']->sharing) || (string)$id === '')
		{
			return 0;
		}
		$rights = 0;
		foreach($GLOBALS['egw']->sharing as $share)
		{
			if (!$share instanceof self || !is_array($share->share ?? null) ||
				!$share->entry_rights($app, (string)$id, (int)$share->share['share_writable']) ||
				!($row = self::live_share((int)$share->share['share_id'])) ||
				self::$files_checks && !($row['share_writable'] & self::SHARE_FILES))
			{
				continue;
			}
			$rights |= $share->entry_rights($app, (string)$id, (int)$row['share_writable']);
		}
		return $rights;
	}

	/**
	 * Check access to the files of an entry: entry-share links without its files do not count
	 *
	 * Used by the /apps file storage of entries (Vfs\Links\StreamWrapper) around its access check.
	 *
	 * @param callable $check
	 * @return mixed whatever $check returns
	 */
	public static function files_check(callable $check)
	{
		++self::$files_checks;
		try {
			return $check();
		}
		finally {
			--self::$files_checks;
		}
	}

	/**
	 * Does the session hold an entry-share link of an entry, live or not
	 *
	 * Cheap, no database access: Link::file_access() does not cache the access to such entries, as it depends on
	 * whether the entry's files are checked (files_check()) and on the share still being live.
	 *
	 * @param string $app
	 * @param string|int $id
	 * @return bool
	 */
	public static function session_has_link(string $app, $id) : bool
	{
		if (empty($GLOBALS['egw']->sharing) || !is_array($GLOBALS['egw']->sharing) || (string)$id === '')
		{
			return false;
		}
		foreach($GLOBALS['egw']->sharing as $share)
		{
			if ($share instanceof self && is_array($share->share ?? null) &&
				$share->entry_rights($app, (string)$id, (int)$share->share['share_writable']))
			{
				return true;
			}
		}
		return false;
	}

	/**
	 * Rights this share grants on an entry
	 *
	 * Sharing entries is EPL only: this class grants nothing (its UI only says "EPL Only"),
	 * EGroupware\Stylite\Link\Sharing implements it.
	 *
	 * @param string $app
	 * @param string $id
	 * @param int $share_writable share_writable column of the share
	 * @return int Acl rights or 0, if this share is not for that entry
	 */
	public function entry_rights(string $app, string $id, int $share_writable) : int
	{
		unset($app, $id, $share_writable);	// not used
		return 0;
	}

	/**
	 * Read a share, if it still exists, has not expired and its owner still exists
	 *
	 * @param int $share_id
	 * @return ?array share row or null
	 */
	protected static function live_share(int $share_id) : ?array
	{
		$db = $GLOBALS['egw']->db;
		$row = $db->select(self::TABLE, 'share_id,share_path,share_owner,share_writable', [
			'share_id' => $share_id,
			\EGroupware\Api\Db\SqlFragment::raw('(share_expires IS NULL OR share_expires > '.$db->quote(time(), 'date').')'),
		], __LINE__, __FILE__, false, '', \EGroupware\Api\Db::API_APPNAME)->fetch();

		return $row && $GLOBALS['egw']->accounts->exists($row['share_owner']) ? $row : null;
	}

	/**
	 * Check that a share path still exists (and is readable)
	 */
	protected static function check_path($share)
	{
		list($app, $id) = explode('::', $share['share_path']);
		if(!\EGroupware\Api\Link::$app_register[$app])
		{
			\EGroupware\Api\Link::init_static();
		}
		return (bool) \EGroupware\Api\Link::title($app, $id);
	}

}