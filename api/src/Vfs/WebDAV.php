<?php
/**
 * eGroupWare API: VFS - WebDAV access using the new stream wrapper VFS interface
 *
 * @link http://www.egroupware.org
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage webdav
 * @author Ralf Becker <RalfBecker-AT-outdoor-training.de>
 * @author Hartmut Holzgraefe <hartmut@php.net> original HTTP/WebDAV/Server/Filesystem class, of which some code is used
 * @version $Id$
 */

namespace EGroupware\Api\Vfs;

require_once dirname(__DIR__).'/WebDAV/Server/Filesystem.php';

use HTTP_WebDAV_Server_Filesystem;
use HTTP_WebDAV_Server;
use EGroupware\Api\Vfs;
use EGroupware\Api;

/**
 * FileManger - WebDAV access using the new stream wrapper VFS interface
 *
 * Using modified PEAR HTTP/WebDAV/Server/Filesystem class in API dir
 */
class WebDAV extends HTTP_WebDAV_Server_Filesystem
{
	/**
	 * Realm of eGW's WebDAV server
	 *
	 */
	const REALM = 'eGroupWare WebDAV server';
	var $dav_powered_by = self::REALM;
	var $http_auth_realm = self::REALM;

	/**
	 * Base directory is the URL of our VFS root
	 *
	 * @var string
	 */
	var $base = Vfs::PREFIX;

	/**
	 * Debug level: 0 = nothing, 1 = function calls, 2 = more info, eg. complete $_SERVER array
	 *
	 * The debug messages are send to the apache error_log
	 *
	 * @var integer
	 */
	var $debug = 0;

	/**
	* Serve a webdav request
	*
	* Reimplemented to not check our vfs base path with realpath and connect to mysql DB
	*
	* @access public
    * @param  $prefix =null prefix filesystem path with given path, eg. "/webdav" for owncloud 4.5 remote.php
	*/
	function ServeRequest($prefix=null)
	{
		// special treatment for litmus compliance test
		// reply on its identifier header
		// not needed for the test itself but eases debugging
		if (isset($this->_SERVER['HTTP_X_LITMUS'])) {
			error_log("Litmus test ".$this->_SERVER['HTTP_X_LITMUS']);
			header("X-Litmus-reply: ".$this->_SERVER['HTTP_X_LITMUS']);
		}
		// let the base class do all the work
		HTTP_WebDAV_Server::ServeRequest($prefix);
	}

	/**
	 * filemanager's "debug_level"/"show-log" preference and files_dir/filemanager/ enable
	 * request/response logging, @see HTTP_WebDAV_Server::logApp()
	 *
	 * @return string
	 */
	protected function logApp()
	{
		return 'filemanager';
	}

	/**
	 * Never buffer a GET/HEAD response for logging - unlike CalDAV/CardDAV's small XML/text
	 * responses, a WebDAV GET can be an arbitrarily large file download, which we do not want to
	 * hold in memory just to (mostly) truncate it away again for the log.
	 *
	 * @return boolean
	 */
	protected function logResponseBody()
	{
		return !in_array($_SERVER['REQUEST_METHOD'], array('GET', 'HEAD'));
	}

	/**
	 * Every PUT and multipart/form-data POST carries a real (possibly large, binary) file body,
	 * which must never be captured into the request log, @see HTTP_WebDAV_Server::isFileUpload()
	 *
	 * @return boolean
	 */
	protected function isFileUpload()
	{
		return $_SERVER['REQUEST_METHOD'] === 'PUT' ||
			($_SERVER['REQUEST_METHOD'] === 'POST' &&
				!strncasecmp($_SERVER['CONTENT_TYPE'] ?? '', 'multipart/form-data', 19));
	}

	/**
	* DELETE method handler
	*
	* @param  array  general parameter passing array
	* @return bool   true on success
	*/
	function DELETE($options)
	{
		$path = $this->base . $options['path'];

		if (!file_exists($path))
		{
			return '404 Not found';
		}

		// a symlink to a directory must only be unlinked: Vfs::remove() would delete the content of its target!
		if (Vfs::is_link($link = self::_unslashify($options['path'])))
		{
			$ret = Vfs::unlink($link);
		}
		elseif (is_dir($path))
		{
			// recursive delete the directory
			try {
				$deleted = Vfs::remove($options['path']);
				$ret = !empty($deleted[$options['path']]);
				//error_log(__METHOD__."() Vfs::remove($options[path]) returned ".array2string($deleted)." --> ".array2string($ret));
			}
			catch (Exception\ProtectedDirectory $e) {
				return '403 Forbidden: '.$e->getMessage();
			}
		}
		else
		{
			$ret = unlink($path);
		}
		if (!$ret)
		{
			return '403 Forbidden';
		}
		return '204 No Content';
	}

	/**
	 * POST method handler for multipart/form-data (regular HTML file-upload forms) requests
	 *
	 * Two modes, using the very same permission and quota checks PUT() uses:
	 * - request path is an existing directory: upload one or more files into it, each stored
	 *   under its (sanitized) client-supplied filename
	 * - request path is not an existing directory (a file, existing or not): exactly one
	 *   uploaded file is required, its content replaces (or creates) that exact path, like PUT
	 *
	 * On success we always return "204 No Content" plus a Location header pointing to the
	 * uploaded file (resp. the first one, for a multi-file directory upload - there's no
	 * standard way to report multiple locations).
	 *
	 * @param array &$options
	 * @return string HTTP status
	 */
	function POST(&$options)
	{
		$all_files = self::_flatten_files($options['files'] ?? []);
		foreach ($all_files as $file)
		{
			// logged whenever request/response logging is enabled (see logApp()), regardless of
			// whether we go on to actually process this entry - eg. useful to diagnose a scanner
			// or other device sending an unexpected field-name or a non-zero PHP upload error
			$this->logDetail(sprintf('upload: field=%s filename=%s size=%d error=%d',
				$file['field'], $file['name'], $file['size'], $file['error']));
		}

		// ignore left-empty file-inputs, they carry no file at all
		$files = array_values(array_filter($all_files, static function($file)
		{
			return $file['error'] !== UPLOAD_ERR_NO_FILE;
		}));

		if (!$files)
		{
			// $_FILES came back completely empty - most commonly because PHP itself silently
			// dropped the WHOLE request body (post_max_size exceeded, or too many parts for
			// max_file_uploads) before our code ever saw it, which never shows up anywhere else
			// in the log (that happens at the SAPI level, before this script even starts) - log
			// the telling details explicitly so a "everything above looks fine" 400 is diagnosable
			// without another round-trip.
			$this->logDetail($this->_no_files_diagnostic());
			return '400 Bad Request';
		}

		$fspath = $this->base.$options['path'];

		if (is_dir($fspath))
		{
			return $this->_post_to_directory($options['path'], $fspath, $files);
		}

		if (count($files) !== 1)
		{
			// replacing/creating a single file requires exactly one upload
			$this->logDetail(sprintf('rejecting POST: target "%s" is a file, exactly one uploaded '.
				'file is required, got %d', $options['path'], count($files)));
			return '400 Bad Request';
		}
		return $this->_post_replace_file($options['path'], $fspath, $files[0]);
	}

	/**
	 * Upload one or more files into an existing directory
	 *
	 * @param string $dir_path Vfs path of the target directory
	 * @param string $dir_fspath vfs:// stream url of $dir_path
	 * @param array $files flattened, non-empty $_FILES entries
	 * @return string HTTP status
	 */
	private function _post_to_directory($dir_path, $dir_fspath, array $files)
	{
		if (!$this->_is_writable($dir_fspath))
		{
			return '403 Forbidden';
		}

		// validate & resolve all files first, so we never write only part of the request
		$targets = array();
		foreach ($files as $file)
		{
			if ($file['error'] !== UPLOAD_ERR_OK)
			{
				$this->logDetail(sprintf('rejecting upload "%s": PHP upload error %d (%s)',
					$file['name'], $file['error'], self::_upload_error_message($file['error'])));
				return '400 Bad Request';
			}
			if (!($name = self::_safe_upload_filename($file['name'])))
			{
				$this->logDetail(sprintf('rejecting upload: client filename "%s" sanitized to nothing usable',
					$file['name']));
				return '400 Bad Request';
			}
			$target_path   = Vfs::concat($dir_path, $name);
			$target_fspath = $this->base.$target_path;

			if (is_dir($target_fspath))
			{
				return '403 Forbidden';	// can not overwrite a directory with a file
			}
			if (file_exists($target_fspath) && !$this->_is_writable($target_fspath))
			{
				return '403 Forbidden';
			}
			$targets[] = array('path' => $target_path, 'fspath' => $target_fspath, 'file' => $file);
		}

		foreach ($targets as $target)
		{
			if (($status = $this->_write_uploaded_file($target['path'], $target['fspath'], $target['file'])) !== true)
			{
				return $status;
			}
		}

		header('Location: '.$this->_urlencode($this->_mergePaths($this->base_uri, $targets[0]['path'])));

		return '204 No Content';
	}

	/**
	 * Replace (or create) a single file with exactly one uploaded file, exactly like PUT
	 *
	 * @param string $path Vfs path of the target file
	 * @param string $fspath vfs:// stream url of $path
	 * @param array $file single flattened $_FILES entry
	 * @return string HTTP status
	 */
	private function _post_replace_file($path, $fspath, array $file)
	{
		if ($file['error'] !== UPLOAD_ERR_OK)
		{
			$this->logDetail(sprintf('rejecting upload "%s": PHP upload error %d (%s)',
				$file['name'], $file['error'], self::_upload_error_message($file['error'])));
			return '400 Bad Request';
		}

		$dir = Vfs::dirname($fspath);
		if (!file_exists($dir) || !is_dir($dir))
		{
			return '409 Conflict';
		}

		$new = !file_exists($fspath);
		if (($new && !$this->_is_writable($dir)) || (!$new && !$this->_is_writable($fspath)))
		{
			return '403 Forbidden';
		}
		if (!$new && is_dir($fspath))
		{
			return '403 Forbidden';
		}

		if (($status = $this->_write_uploaded_file($path, $fspath, $file)) !== true)
		{
			return $status;
		}

		header('Location: '.$this->_urlencode($this->_mergePaths($this->base_uri, $path)));

		return '204 No Content';
	}

	/**
	 * Write a single uploaded file into the Vfs, triggering the same quota hook PUT() does
	 *
	 * @param string $path Vfs path (used for the quota hook)
	 * @param string $fspath vfs:// stream url to write to
	 * @param array $file flattened $_FILES entry (name, tmp_name, size, error)
	 * @return true|string true on success, or an HTTP status string on failure
	 */
	private function _write_uploaded_file($path, $fspath, array $file)
	{
		try
		{
			Api\Hooks::process(array(
				'location' => 'vfs_pre-write',
				'path'     => $path,
				'length'   => $file['size'],
			));
		}
		catch (\Exception $e)
		{
			return '413 Payload Too Large';
		}

		if (!($src = fopen($file['tmp_name'], 'r')))
		{
			return '403 Forbidden';
		}
		if (!($dst = fopen($fspath, 'w')))
		{
			fclose($src);
			return '403 Forbidden';
		}
		$ok = stream_copy_to_stream($src, $dst) !== false;
		fclose($src);
		fclose($dst);

		return $ok ?: '403 Forbidden';
	}

	/**
	 * Flatten $_FILES into a plain list of ['field'=>, 'name'=>, 'tmp_name'=>, 'size'=>, 'error'=>] entries
	 *
	 * Handles both a single <input type="file" name="x"> and an array one, eg.
	 * <input type="file" name="files[]" multiple>. "field" is the original $_FILES key (form
	 * input name), kept only for diagnostic logging - it does not affect how an entry is processed.
	 *
	 * @param array $files $_FILES (or equivalent)
	 * @return array
	 */
	private static function _flatten_files(array $files)
	{
		$flat = array();
		foreach ($files as $field => $file)
		{
			if (!isset($file['name'])) continue;

			if (is_array($file['name']))
			{
				foreach (array_keys($file['name']) as $idx)
				{
					$flat[] = array(
						'field'    => $field,
						'name'     => $file['name'][$idx],
						'tmp_name' => $file['tmp_name'][$idx],
						'size'     => $file['size'][$idx],
						'error'    => $file['error'][$idx],
					);
				}
			}
			else
			{
				$flat[] = array(
					'field'    => $field,
					'name'     => $file['name'],
					'tmp_name' => $file['tmp_name'],
					'size'     => $file['size'],
					'error'    => $file['error'],
				);
			}
		}
		return $flat;
	}

	/**
	 * Sanitize a client-supplied upload filename
	 *
	 * @param string $name
	 * @return string|null null if nothing safe/usable is left
	 * @see Vfs::sanitize_leaf_name()
	 */
	private static function _safe_upload_filename($name)
	{
		return Vfs::sanitize_leaf_name($name);
	}

	/**
	 * Explain why $_FILES came back empty for what looked like a multipart/form-data upload
	 *
	 * The most common cause never shows up anywhere else: PHP enforces post_max_size/
	 * max_file_uploads BEFORE the script even runs, silently emptying $_POST/$_FILES with no
	 * exception, no error in our own request log - just a message in the *general* PHP/webserver
	 * error log this per-user WebDAV log never sees. Surface the relevant numbers directly instead.
	 *
	 * @return string
	 */
	private function _no_files_diagnostic()
	{
		$content_length = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
		$post_max = self::_ini_bytes('post_max_size');
		$upload_max = self::_ini_bytes('upload_max_filesize');

		$msg = sprintf('no files in request: Content-Length=%d post_max_size=%s (%d bytes) '.
			'upload_max_filesize=%s (%d bytes) max_file_uploads=%s',
			$content_length, ini_get('post_max_size'), $post_max,
			ini_get('upload_max_filesize'), $upload_max, ini_get('max_file_uploads'));

		if ($post_max && $content_length > $post_max)
		{
			$msg .= ' *** Content-Length EXCEEDS post_max_size: PHP drops the whole request body '.
				'before EGroupware ever sees it - raise post_max_size (and upload_max_filesize) ***';
		}
		if (!empty($_POST))
		{
			$msg .= "\nfields received as \$_POST instead of \$_FILES (likely missing a filename on ".
				'the client side): '.implode(', ', array_map(static function($name, $value)
				{
					return $name.' ('.strlen((string)$value).' bytes)';
				}, array_keys($_POST), $_POST));
		}
		return $msg;
	}

	/**
	 * Parse a php.ini shorthand byte value (eg. "8M", "1G") into plain bytes
	 *
	 * @param string $ini_setting
	 * @return int 0 if unlimited/unset
	 */
	private static function _ini_bytes($ini_setting)
	{
		$value = trim((string)ini_get($ini_setting));
		if ($value === '' || $value === '-1' || $value === '0')
		{
			return 0;
		}
		$unit = strtolower(substr($value, -1));
		$number = (int)$value;
		switch ($unit)
		{
			case 'g': $number *= 1024;   // fall through
			case 'm': $number *= 1024;   // fall through
			case 'k': $number *= 1024;   // fall through
		}
		return $number;
	}

	/**
	 * Human-readable text for a PHP UPLOAD_ERR_* constant
	 *
	 * @param int $code one of the UPLOAD_ERR_* constants
	 * @return string
	 */
	private static function _upload_error_message($code)
	{
		static $messages = array(
			UPLOAD_ERR_INI_SIZE   => 'exceeds upload_max_filesize',
			UPLOAD_ERR_FORM_SIZE  => 'exceeds the form-specified MAX_FILE_SIZE',
			UPLOAD_ERR_PARTIAL    => 'only partially uploaded (connection interrupted?)',
			UPLOAD_ERR_NO_FILE    => 'no file was uploaded',
			UPLOAD_ERR_NO_TMP_DIR => 'server has no temporary folder for uploads',
			UPLOAD_ERR_CANT_WRITE => 'server failed to write the uploaded file to disk',
			UPLOAD_ERR_EXTENSION  => 'a PHP extension stopped the upload',
		);
		return $messages[$code] ?? 'unknown error';
	}

    /**
     * MKCOL method handler
     *
     * Reimplemented to NOT use dirname/basename, which has problems with utf-8 chars
     *
     * @param  array  general parameter passing array
     * @return bool   true on success
     */
    function MKCOL($options)
    {
        $path   = $this->_unslashify($this->base .$options["path"]);
        $parent = Vfs::dirname($path);

        if (!file_exists($parent)) {
            return "409 Conflict";
        }

        if (!is_dir($parent)) {
            return "403 Forbidden";
        }

        if ( file_exists($path) ) {
            return "405 Method not allowed";
        }

        if (!empty($this->_SERVER["CONTENT_LENGTH"])) { // no body parsing yet
            return "415 Unsupported media type";
        }

        $stat = mkdir($path, 0777);
        if (!$stat) {
            return "403 Forbidden";
        }

        return ("201 Created");
    }

	/**
     * COPY method handler
     *
     * @param  array  general parameter passing array
     * @return bool   true on success
     */
    function COPY($options, $del=false)
    {
        // TODO Property updates still broken (Litmus should detect this?)

        if (!empty($this->_SERVER["CONTENT_LENGTH"])) { // no body parsing yet
            return "415 Unsupported media type";
        }

        // no copying to different WebDAV Servers yet
        if (isset($options["dest_url"])) {
            return "502 bad gateway";
        }

        $source = $this->base .$options["path"];
        if (!file_exists($source)) return "404 Not found";

        if (is_dir($source)) { // resource is a collection
            switch ($options["depth"]) {
            case "infinity": // valid
                break;
            case "0": // valid for COPY only
                if ($del) { // MOVE?
                    return "400 Bad request";
                }
                break;
            case "1": // invalid for both COPY and MOVE
            default:
                return "400 Bad request";
            }
        }

        $dest         = $this->base . $options["dest"];
        $destdir      = Vfs::dirname($dest);

        if (!file_exists($destdir) || !is_dir($destdir)) {
			//error_log(__METHOD__."(".array2string($options).", $del) file_exists('$destdir')=".array2string(file_exists($destdir)).", is_dir('$destdir')=".array2string(is_dir($destdir)));
            return "409 Conflict";
        }

        $new          = !file_exists($dest);
        $existing_col = false;

        if (!$new) {
            if ($del && is_dir($dest)) {
                if (!$options["overwrite"]) {
                    return "412 precondition failed";
                }
                $dest .= Vfs::basename($source);
                if (file_exists($dest)) {
                    $options["dest"] .= Vfs::basename($source);
                } else {
                    $new          = true;
                    $existing_col = true;
                }
            }
        }

        if (!$new) {
            if ($options["overwrite"]) {
                $stat = $this->DELETE(array("path" => $options["dest"]));
                if (($stat[0] != "2") && (substr($stat, 0, 3) != "404")) {
                    return $stat;
                }
            } else {
                return "412 precondition failed";
            }
        }

        if ($del) {
			try {
				if (!rename($source, $dest)) {
					return "500 Internal server error";
				}
			}
			catch (Exception\ProtectedDirectory $e) {
				return "403 Forbidden: ".$e->getMessage();
			}
        } else {
            if (is_dir($source) && $options['depth'] == 'infinity') {
            	$files = Vfs::find($source,array('depth' => true,'url' => true));	// depth=true: return dirs first, url=true: allow urls!
            } else {
                $files = array($source);
            }

            if (!is_array($files) || empty($files)) {
                return "500 Internal server error";
            }


            foreach ($files as $file) {
                if (is_dir($file)) {
                    $file = $this->_slashify($file);
                }

                $destfile = str_replace($source, $dest, $file);

                if (is_dir($file)) {
                    if (!is_dir($destfile)) {
                        // TODO "mkdir -p" here? (only natively supported by PHP 5)
                        if (!@mkdir($destfile)) {
                            return "409 Conflict";
                        }
                    }
                } else {
                    if (!@copy($file, $destfile)) {
                        return "409 Conflict";
                    }
                }
            }
        }
        // adding Location header as shown in example in rfc2518 section 8.9.5
		header('Location: '.$this->base_uri.$options['dest']);

        return ($new && !$existing_col) ? "201 Created" : "204 No Content";
    }

    /**
	* Get properties for a single file/resource
	*
	* @param  string  $_path resource path
	* @return array   resource properties
	*/
	function fileinfo($_path)
	{
		// internally we require some url-encoding, as vfs_stream_wrapper uses URL's internally
		$path = str_replace(array('#','?'),array('%23','%3F'),$_path);

		//error_log(__METHOD__."($path)");
		// map URI path to filesystem path
		$fspath = $this->base . $path;

		// create result array
		$info = array();
		// TODO remove slash append code when base class is able to do it itself
		$info['path']  = is_dir($fspath) ? $this->_slashify($path) : $path;

		// remove all urlencoding we need internally in EGw, HTTP_WebDAV_Server will add it's own!
		// rawurldecode does NOT touch +
		$info['path'] = rawurldecode($info['path']);

		$info['props'] = array();

		// no special beautified displayname here ...
		$info['props'][] = self::mkprop	('displayname', Vfs::basename(self::_unslashify($info['path'])));

		// creation and modification time
		$info['props'][] = self::mkprop	('creationdate',    filectime($fspath));
		$info['props'][] = self::mkprop	('getlastmodified', filemtime($fspath));

        // Microsoft extensions: last access time and 'hidden' status
        $info["props"][] = self::mkprop("lastaccessed",    fileatime($fspath));
        $info["props"][] = self::mkprop("ishidden",        Vfs::is_hidden($fspath));

		// type and size (caller already made sure that path exists)
		if (is_dir($fspath)) {
			// directory (WebDAV collection)
			$info['props'][] = self::mkprop	('resourcetype', array(
			 	self::mkprop('collection', '')));
			$info['props'][] = self::mkprop	('getcontenttype', 'httpd/unix-directory');
		} else {
			// plain file (WebDAV resource)
			$info['props'][] = self::mkprop	('resourcetype', '');
			if (Vfs::is_readable($path)) {
				$info['props'][] = self::mkprop	('getcontenttype', Vfs::mime_content_type($path));
			} else {
				error_log(__METHOD__."($path) $fspath is not readable!");
				$info['props'][] = self::mkprop	('getcontenttype', 'application/x-non-readable');
			}
			$info['props'][] = self::mkprop	('getcontentlength', filesize($fspath));
		}
		// generate etag from inode (sqlfs: fs_id), modification time and size
		if (($stat = stat($fspath)) && ($etag = $this->currentEtag($path, $stat)))
		{
			$info['props'][] = self::mkprop('getetag', $etag);
		}
		// make stat available to PROPFIND, to not query it again
		$info['stat'] = $stat ? array_slice($stat, 13) : $stat;

/*		returning the supportedlock property causes Windows DAV provider and Konqueror to not longer work
		ToDo: return it only if explicitly requested ($options['props'])
		// supportedlock property
		$info['props'][] = self::mkprop('supportedlock','
      <D:lockentry>
       <D:lockscope><D:exclusive/></D:lockscope>
       <D:locktype><D:write/></D:lockscope>
      </D:lockentry>
      <D:lockentry>
       <D:lockscope><D:shared/></D:lockscope>
       <D:locktype><D:write/></D:lockscope>
      </D:lockentry>');
*/
		//error_log(__METHOD__."($path) info=".array2string($info));
		return $info;
	}

	/**
	 * Which regular properties should be copied to different namespaces and names,
	 * because PROPPATCH stores them not as properties under their namespace and name,
	 * but simply sets the standard stat values instead.
	 *
	 * @var array stat-attr => array(array('ns'=>namespace, 'name'=>attribute-name)[, ...])
	 */
	public static $auto_props = array(
		'mtime' => array(
			array('ns' => 'urn:schemas-microsoft-com:', 'name' => 'Win32LastModifiedTime'),
			array('ns' => 'http://www.southrivertech.com/', 'name' => 'srt_modifiedtime'),
			array('ns' => 'http://www.southrivertech.com/', 'name' => 'getlastmodified'),
		),
		'ctime' => array(
			// no streamwrapper interface / php function to set the ctime currently
			//array('ns' => 'urn:schemas-microsoft-com:', 'name' => 'Win32CreationTime'),
			//array('ns' => 'http://www.southrivertech.com/', 'name' => 'srt_creationtime'),
		),
	);

	/**
	 * PROPFIND method handler
	 *
	 * Reimplemented to fetch all extra property of a PROPFIND request in one go.
	 *
	 * @param  array  general parameter passing array
	 * @param  array  return array for file properties
	 * @return bool   true on success
	 */
	function PROPFIND(&$options, &$files)
	{
		if ($this->debug)
		{
			$starttime = microtime(true);
		}
		if (!parent::PROPFIND($options,$files))
		{
			return false;
		}
		// only query and return additional properties, if certain properties are requested (without currently checking which are requested)
		// "all" are the automatic properties, extra properties would be an array[] with keys "name" and "ns"
		if ($options['props'] !== 'all')
		{
			if ($this->debug)
			{
				error_log(__METHOD__."(".json_encode($options).") parent::PROPFIND(...) took ".number_format(microtime(true) - $starttime, 3)." seconds");
			}
			$path2n = array();
			foreach ($files['files'] as $n => $info)
			{
				// do NOT report /clientsync/.favorites/, as it fails
				if (strpos($info['path'], '/clientsync/.favorites/') === 0)
				{
					unset($files['files'][$n]);
					continue;
				}
				$_path = $info['path'];
				if (!$n && $info['path'] != '/' && substr($info['path'], -1) == '/') $_path = substr($info['path'], 0, -1);

				// need to encode path again, as $info['path'] is NOT encoded, but Vfs::(stat|propfind) require it
				// otherwise pathes containing url special chars like ? or # will not stat
				$path = Vfs::encodePath($_path);
				$path2n[$path] = $n;
				$fileprops =& $files['files'][$path2n[$path]]['props'];

				// adding some properties used instead of regular DAV times
				if (($stat = $files['files'][$path2n[$path]]['stat'] ?? Vfs::stat($path)))
				{
					foreach (self::$auto_props as $attr => $props)
					{
						switch ($attr)
						{
							case 'ctime':
							case 'mtime':
							case 'atime':
								$value = gmdate('D, d M Y H:i:s T', $stat[$attr]);
								break;

							default:
								continue 2;
						}
						foreach ($props as $prop)
						{
							$prop['val'] = $value;
							$fileprops[] = $prop;
						}
					}
				}
			}
			if ($path2n && ($path2props = Vfs::propfind(array_keys($path2n), null)))
			{
				if ($this->debug)
				{
					error_log(__METHOD__ . "(" . json_encode($options) . ") took without extra properties(customfields) " . number_format(microtime(true) - $starttime, 3) . " seconds");
				}
				foreach ($path2props as $path => $props)
				{
					// properties (comment, custom fields) need read rights, like the content
					if (!Vfs::is_readable($path)) continue;
					$fileprops =& $files['files'][$path2n[$path]]['props'];
					foreach ($props as $prop)
					{
						if ($prop['ns'] == Vfs::DEFAULT_PROP_NAMESPACE && $prop['name'][0] == '#')    // eGW's customfields
						{
							$prop['ns'] .= 'customfields/';
							$prop['name'] = substr($prop['name'], 1);
						}
						$fileprops[] = $prop;
					}
				}
			}
		}
		if ($this->debug)
		{
			error_log(__METHOD__."(".json_encode($options).") took ".number_format(microtime(true) - $starttime, 3)." seconds");
		}
		return true;
	}

 	/**
	 * Used eg. by get
	 *
	 * @todo replace all calls to _mimetype with Vfs::mime_content_type()
	 * @param string $path
	 * @return string
	 */
	function _mimetype($path)
	{
		return Vfs::mime_content_type($path);
	}

    /**
     * Check if path is readable by current user
     *
     * @param string $fspath
     * @return boolean
     */
    function _is_readable($fspath)
    {
    	return Vfs::is_readable($fspath);
    }

    /**
     * Check if path is writable by current user
     *
     * @param string $fspath
     * @return boolean
     */
    function _is_writable($fspath)
    {
    	return Vfs::is_writable($fspath);
    }

	/**
	 * PROPPATCH method handler
	 *
	 * The current version only allows Webdrive to set creation and modificaton dates.
	 * They are not stored as (arbitrary) WebDAV properties with their own namespace and name,
	 * but in the regular vfs attributes.
	 *
	 * @param  array  general parameter passing array
	 * @return bool   true on success
	 */
	function PROPPATCH(&$options)
	{
		$path = Api\Translation::convert($options['path'],'utf-8');

		foreach ($options['props'] as $key => $prop) {
			$attributes = array();
			switch($prop['ns'])
			{
				// allow Webdrive to set creation and modification time
				case 'http://www.southrivertech.com/':
					switch($prop['name'])
					{
						case 'srt_modifiedtime':
						case 'getlastmodified':
							Vfs::touch($path,strtotime($prop['val']));
							break;
						//case 'srt_creationtime':
							// no streamwrapper interface / php function to set the ctime currently
							//$attributes['created'] = strtotime($prop['val']);
							//break;
						default:
							if (!Vfs::proppatch($path,array($prop))) $options['props'][$key]['status'] = '403 Forbidden';
							break;
					}
					break;

				case 'DAV:':
					switch($prop['name'])
					{
						// allow netdrive to change the modification time
						case 'getlastmodified':
							Vfs::touch($path,strtotime($prop['val']));
							break;
						// not sure why, the filesystem example of the WebDAV class does it ...
						default:
							$options['props'][$key]['status'] = '403 Forbidden';
							break;
					}
					break;

				case 'urn:schemas-microsoft-com:':
					switch($prop['name'])
					{
						case 'Win32LastModifiedTime':
							Vfs::touch($path,strtotime($prop['val']));
							break;
						case 'Win32CreationTime':	// eg. "Wed, 14 Sep 2011 15:48:26 GMT"
						case 'Win32LastAccessTime':
						case 'Win32FileAttributes':	// not sure what that is, it was always "00000000"
						default:
							if (!Vfs::proppatch($path,array($prop))) $options['props'][$key]['status'] = '403 Forbidden';
							break;
					}
					break;

				case Vfs::DEFAULT_PROP_NAMESPACE.'customfields/':	// eGW's customfields
					$prop['ns'] = Vfs::DEFAULT_PROP_NAMESPACE;
					$prop['name'] = '#'.$prop['name'];
					// fall through
				default:
					if (!Vfs::proppatch($path,array($prop))) $options['props'][$key]['status'] = '403 Forbidden';
					break;
			}
			if ($this->debug) $props[] = '('.$prop['ns'].')'.$prop['name'].'='.$prop['val'];
		}
		if ($this->debug)
		{
			error_log(__METHOD__.": path=$options[path], props=".implode(', ',$props));
			if ($attributes) error_log(__METHOD__.": path=$options[path], set attributes=".str_replace("\n",' ',print_r($attributes,true)));
		}

		return '';	// this is as the filesystem example handler does it, no true or false ...
	}

	/**
	 * LOCK method handler
	 *
	 * @param  array  general parameter passing array
	 * @return bool   true on success
	 */
	function LOCK(&$options)
	{
		if ($this->debug) error_log(__METHOD__.'('.str_replace(array("\n",'    '),'',print_r($options,true)).')');
		// TODO recursive locks on directories not supported yet
		if (is_dir($this->base . $options['path']) && !empty($options['depth']))
		{
			return '409 Conflict';
		}
		$options['timeout'] = time()+300; // 5min. hardcoded

		// dont know why, but HTTP_WebDAV_Server passes the owner in D:href tags, which get's passed unchanged to checkLock/PROPFIND
		// that's wrong according to the standard and cadaver does not show it on discover --> strip_tags removes eventual tags
		$owner = strip_tags($options['owner']);
		if (($ret = Vfs::lock($options['path'],$options['locktoken'],$options['timeout'],$owner,
			$options['scope'],$options['type'],isset($options['update']))) && !isset($options['update']))
		{
			return $ret ? '200 OK' : '409 Conflict';
		}
		return $ret;
	}

	/**
	 * UNLOCK method handler
	 *
	 * @param  array  general parameter passing array
	 * @return bool   true on success
	 */
	function UNLOCK(&$options)
	{
		if ($this->debug) error_log(__METHOD__.'('.str_replace(array("\n",'    '),'',print_r($options,true)).')');
		return Vfs::unlock($options['path'],$options['token']) ? '204 No Content' : '409 Conflict';
	}

	/**
	 * checkLock() helper
	 *
	 * @param  string resource path to check for locks
	 * @return bool   true on success
	 */
	function checkLock($path)
	{
		return Vfs::checkLock($path);
	}

	/**
	 * Get the current ETag of a resource, for If-header condition checks (@see _check_uri_condition())
	 *
	 * Same computation as the "getetag" PROPFIND property in fileinfo() below - kept as one place
	 * so the two can never drift apart. fileinfo() already has its own stat() result (which it
	 * also needs for other properties), so it can pass that in to avoid a second filesystem call.
	 *
	 * @param string $path resource path (relative to $this->base, same shape as $this->path)
	 * @param array|false $stat =null pre-fetched stat($this->base.$path), if the caller already
	 *  has one; null (default) has this method stat() the path itself
	 * @return string|null current ETag incl. surrounding quotes, or null if the resource does
	 *  not exist / has no filesystem stat available
	 */
	function currentEtag($path, $stat=null)
	{
		if (!isset($stat))
		{
			$stat = stat($this->base . $path);
		}
		return $stat ? '"'.$stat['ino'].':'.$stat['mtime'].':'.$stat['size'].'"' : null;
	}

	/**
	 * GET method handler for directories
	 *
	 * Reimplemented to send content type header with charset
	 *
	 * @param  string  directory path
	 * @return void    function has to handle HTTP response itself
	 */
    function GetDir($fspath, &$options)
    {
		// add a content-type header to overwrite an existing default charset in apache (AddDefaultCharset directiv)
		header('Content-type: text/html; charset='.Api\Translation::charset());

		parent::GetDir($fspath, $options);
    }

	private $force_download = false;

	/**
	 * Constructor
	 *
	 * Reimplement to add a Content-Disposition header, if ?download is appended to the REQUEST_URI
	 */
	function __construct()
	{
		if ($_SERVER['REQUEST_METHOD'] == 'GET' && (($this->force_download = strpos($_SERVER['REQUEST_URI'],'?download')) !== false))
		{
			$_SERVER['ORIG_REQUEST_URI'] = $_SERVER['REQUEST_URI'];
			$_SERVER['REQUEST_URI'] = substr($_SERVER['REQUEST_URI'],0,$this->force_download);
			// if download GET parameter contains a decent cache-buster, we allow caching for 10 days
			if (strlen($_GET['download']) >= 8)
			{
				Api\Session::cache_control(864000);
			}
		}
		parent::__construct();
	}

	/**
	 * GET method handler
	 *
	 * Reimplement to add a Content-Disposition header, if ?download is appended to the REQUEST_URI
	 *
	 * @param  array  parameter passing array
	 * @return bool   true on success
	 */
	function GET(&$options)
	{
		if (is_dir($this->base . $options["path"]))
		{
			return $this->autoindex($options);
		}
		if (($ok = parent::GET($options)))
		{
			// mitigate risks of serving javascript or css from our domain
			Api\Header\Content::safe($options['stream'], $options['path'], $options['mimetype'], $options['size'], false,
				$this->force_download, true);	// true = do not send content-type and content-length header, but modify values

			if (!is_resource($options['stream']))
			{
				$options['data'] =& $options['stream'];
				unset($options['stream']);
			}
		}
		return $ok;
	}

	/**
	 * Display an automatic index (listing and properties) for a collection
	 *
	 * @param array $options parameter passing array, index "path" contains requested path
	 */
	protected function autoindex($options)
	{
		$propfind_options = array(
			'path'  => $options['path'],
			'depth' => 1,
		);
		$files = array();
		if (($ret = $this->PROPFIND($propfind_options,$files)) !== true)
		{
			return $ret;	// no collection
		}
		header('Content-type: text/html; charset='.Api\Translation::charset());
		echo "<html>\n<head>\n\t<title>".'EGroupware WebDAV server '.htmlspecialchars($options['path'])."</title>\n";
		echo "\t<meta http-equiv='content-type' content='text/html; charset=utf-8' />\n";
		echo "\t<style type='text/css'>\n.th { background-color: #e0e0e0; }\n.row_on { background-color: #F1F1F1; vertical-align: top; }\n".
			".row_off { background-color: #ffffff; vertical-align: top; }\ntd { padding-left: 5px; }\nth { padding-left: 5px; text-align: left; }\n\t</style>\n";
		echo "</head>\n<body>\n";

		echo '<h1>WebDAV ';
		list(,$base) = explode(parse_url($GLOBALS['egw_info']['server']['webserver_url'], PHP_URL_PATH), $this->base_uri, 2);
		$path = $base;
		foreach(explode('/',$this->_unslashify($options['path'])) as $n => $name)
		{
			$path .= ($n != 1 ? '/' : '').$name;
			echo Api\Html::a_href(htmlspecialchars($name.'/'),$path);
		}
		echo "</h1>\n";

		static $props2show = array(
			'DAV:displayname'      => 'Displayname',
			'DAV:getlastmodified'  => 'Last modified',
			'DAV:getetag'          => 'ETag',
			'DAV:getcontenttype'   => 'Content type',
			'DAV:resourcetype'     => 'Resource type',
			//'DAV:owner'            => 'Owner',
			//'DAV:current-user-privilege-set' => 'current-user-privilege-set',
			//'DAV:getcontentlength' => 'Size',
			//'DAV:sync-token' => 'sync-token',
		);
		$n = 0;
		$collection_props = $class = null;
		foreach($files['files'] as $file)
		{
			if (!isset($collection_props))
			{
				$collection_props = $this->props2array($file['props']);
				echo '<h3>'.lang('Collection listing').': '.htmlspecialchars($collection_props['DAV:displayname'])."</h3>\n";
				continue;	// own entry --> displaying properies later
			}
			if(!$n++)
			{
				echo "<table>\n\t<tr class='th'>\n\t\t<th>#</th>\n\t\t<th>".lang('Name')."</th>";
				foreach($props2show as $label)
				{
					echo "\t\t<th>".lang($label)."</th>\n";
				}
				echo "\t</tr>\n";
			}
			$props = $this->props2array($file['props']);
			//echo $file['path']; _debug_array($props);
			$class = $class === 'row_on' ? 'row_off' : 'row_on';

			if (substr($file['path'],-1) == '/')
			{
				$name = Vfs::basename(substr($file['path'],0,-1)).'/';
			}
			else
			{
				$name = Vfs::basename($file['path']);
			}

			echo "\t<tr class='$class'>\n\t\t<td>$n</td>\n\t\t<td>".
				Api\Html::a_href(htmlspecialchars($name),$base.strtr($file['path'], array(
					'%' => '%25',
					'#' => '%23',
					'?' => '%3F',
				)))."</td>\n";
			foreach($props2show as $prop => $label)
			{
				echo "\t\t<td>".($prop=='DAV:getlastmodified'&&!empty($props[$prop])?date('Y-m-d H:i:s',$props[$prop]):$props[$prop])."</td>\n";
			}
			echo "\t</tr>\n";
		}
		if (!$n)
		{
			echo '<p>'.lang('Collection empty.')."</p>\n";
		}
		else
		{
			echo "</table>\n";
		}
		echo '<h3>'.lang('Properties')."</h3>\n";
		echo "<table>\n\t<tr class='th'><th>".lang('Namespace')."</th><th>".lang('Name')."</th><th>".lang('Value')."</th></tr>\n";
		foreach($collection_props as $name => $value)
		{
			$class = $class == 'row_on' ? 'row_off' : 'row_on';
			$parts = explode(':',$name);
			$name = array_pop($parts);
			$ns = implode(':',$parts);
			echo "\t<tr class='$class'>\n\t\t<td>".htmlspecialchars($ns)."</td><td style='white-space: nowrap'>".htmlspecialchars($name)."</td>\n";
			echo "\t\t<td>".$value."</td>\n\t</tr>\n";
		}
		echo "</table>\n";
		/*$dav = array(1);
		$allow = false;
		$this->OPTIONS($options['path'], $dav, $allow);
		echo "<p>DAV: ".implode(', ', $dav)."</p>\n";*/

		echo "</body>\n</html>\n";

		exit;
	}

	/**
	 * Format a property value for output
	 *
	 * @param mixed $value
	 * @return string
	 */
	protected function prop_value($value)
	{
		if (is_array($value))
		{
			if (isset($value[0]['ns']))
			{
				$value = $this->_hierarchical_prop_encode($value);
			}
			$value = array2string($value);
		}
		if ($value[0] == '<' && function_exists('tidy_repair_string'))
		{
			$value = tidy_repair_string($value, array(
				'indent'          => true,
				'show-body-only'  => true,
				'output-encoding' => 'utf8',
				'input-encoding'  => 'utf8',
				'input-xml'       => true,
				'output-xml'      => true,
				'wrap'            => 0,
			));
		}
		if (($href=preg_match('/\<(D:)?href\>[^<]+\<\/(D:)?href\>/i',$value)))
		{
			$value = preg_replace('/\<(D:)?href\>('.preg_quote($this->base_uri.'/','/').')?([^<]+)\<\/(D:)?href\>/i','<\\1href><a href="\\2\\3">\\3</a></\\4href>',$value);
		}
		$ret = $value[0] == '<'  || strpos($value, "\n") !== false ?
			'<pre>'.htmlspecialchars($value).'</pre>' : htmlspecialchars($value);

		if ($href)
		{
			$ret = str_replace('&lt;/a&gt;', '</a>',
				preg_replace('/&lt;a href=&quot;(.+)&quot;&gt;/', '<a href="\\1">', $ret));
		}
		return $ret;
	}

	/**
	 * Return numeric indexed array with values for keys 'ns', 'name' and 'val' as array 'ns:name' => 'val'
	 *
	 * @param array $props
	 * @return array
	 */
	protected function props2array(array $props)
	{
		$arr = array();
		foreach($props as $prop)
		{
			$ns_hash = array('DAV:' => 'D');
			switch($prop['ns'])
			{
				case 'DAV:';
					$ns = 'DAV';
					break;
				default:
					$ns = $prop['ns'];
			}
			if (is_array($prop['val']))
			{
				$ns_defs = '';
				$prop['val'] = $this->_hierarchical_prop_encode($prop['val'], $prop['ns'], $ns_defs, $ns_hash);
				// hack to show real namespaces instead of not (visibly) defined shortcuts
				unset($ns_hash['DAV:']);
				$value = strtr($v=$this->prop_value($prop['val']),array_flip($ns_hash));
			}
			else
			{
				$value = $this->prop_value($prop['val']);
			}
			$arr[$ns.':'.$prop['name']] = $value;
		}
		return $arr;
	}

	/**
	 * PUT method handler
	 *
	 * Reimplemented to safely rejected PUT with Transfer-Encoding: Chunk, if server does not support it.
	 * Currently on Apache with mod_php and newer Ngix support it.
	 * We reject it with "501 Unimplemented" for fastCGI, if SERVER_SOFTWARE does NOT contain Nginx.
	 * This stops OS X Finder from destroying files.
	 *
	 * @param  array  parameter passing array
	 * @return bool   true on success
	 */
	function PUT(&$options)
	{
		if (strtolower($_SERVER['HTTP_TRANSFER_ENCODING']) == 'chunked' &&
			in_array(php_sapi_name(), array('cgi', 'cgi-fcgi', 'fpm-fcgi')) && !preg_match('/nginx/i', $_SERVER['SERVER_SOFTWARE']))
		{
			error_log(__METHOD__.'() '.$_SERVER['REQUEST_METHOD'].' '.$_SERVER['REQUEST_URI'].' HTTP/1.1');
			error_log(__METHOD__.'() _SERVER[HTTP_TRANSFER_ENCODING='.$_SERVER['HTTP_TRANSFER_ENCODING'].', php_sapi_name()='.php_sapi_name().', _SERVER[SERVER_SOFTWARE]='.$_SERVER['SERVER_SOFTWARE']);
			/*foreach($_SERVER as $name => $value)
			{
				list($type,$name) = explode('_',$name,2);
				if ($type == 'HTTP' || $type == 'CONTENT')
				{
					error_log(__METHOD__.'() '.str_replace(' ','-',ucwords(strtolower(($type=='HTTP'?'':$type.' ').str_replace('_',' ',$name)))).
							': '.($name=='AUTHORIZATION'?'Basic ***************':$value));
				}
			}*/
			error_log(__METHOD__.'() Rejected PUT with Transfer-Encoding: Chunked, as server does NOT support it!');
			// http://www.w3.org/Protocols/rfc2616/rfc2616-sec3.html#sec3.6
			return '501 Unimplemented (Transfer-Encoding: Chunked)';
		}
		return parent::PUT($options);
	}
}
