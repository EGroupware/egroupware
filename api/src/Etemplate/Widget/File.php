<?php
/**
 * EGroupware - eTemplate serverside file upload widget
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage etemplate
 * @link http://www.egroupware.org
 * @author Nathan Gray
 * @copyright 2011-18 Nathan Gray
 */

namespace EGroupware\Api\Etemplate\Widget;

use EGroupware\Api\Etemplate;
use EGroupware\Api;

/**
 * eTemplate file upload widget
 *
 * Uses AJAX to send file(s) to server, and stores for submit
 *
 * There is an attribute "callback" for a server-side callback in acm notification with the following signature:
 *
 * 	/**
 *	 * Callback for file or vfs-upload widgets
 *	 *
 *	 * @param array $file
 *	 * @param string $widget_id
 *	 * @param Api\Etemplate\Request $request eT2 request eg. to access attribute $content
 *	 * @param Api\Json\Response $response
 *	 *|
 *  function upload_callback(array $file, $widget_id, Api\Etemplate\Request $request, Api\Json\Response $response)
 */
class File extends Etemplate\Widget
{
	/**
	 * Constructor
	 *
	 * @param string $xml
	 */
	public function __construct($xml='')
	{
		$this->bool_attr_default = ($this->bool_attr_default ?? []) + array(
			'multiple' => false,
		);

		if($xml) parent::__construct($xml);

		// set fallback-id client-side uses
		if (empty($this->id)) $this->id = 'file_widget';

		// Legacy multiple - id ends in []
		if(substr($this->id,-2) == '[]')
		{
			self::setElementAttribute($this->id, 'multiple', true);
		}
	}

	/**
	 * Ajax callback to receive an incoming file
	 *
	 * The incoming file is moved from its temporary location (otherwise server will delete it) and
	 * the file information is stored into the widget's value.  When the form is submitted, the information for all
	 * files uploaded is available in the returned $content array.  Because files are uploaded asynchronously,
	 * submission should be quick.
	 *
	 * @note Currently, no attempt is made to clean up files automatically.
	 */
	public static function ajax_upload()
	{
		$response = Api\Json\Response::get();
		$request_id = str_replace(' ', '+', rawurldecode($_REQUEST['request_id']));
		$widget_id = $_REQUEST['widget_id'];
		if(!self::$request = Etemplate\Request::read($request_id))
		{
			$response->error("Could not read session");
			return;
		}

		try {
			if (!($template = Template::instance(self::$request->template['name'], self::$request->template['template_set'],
				self::$request->template['version'], self::$request->template['load_via'])))
			{
				// Can't use callback
				error_log("Could not get template for file upload, callback skipped");
			}
		}
		catch (\Error $e) {
			// retry 3 times, in case the problem (Call to undefined method EGroupware\Api\Etemplate\Widget\Vfs::set_attrs()) is caused by something internal in PHP 8.0
			if (!isset($_REQUEST['retry']) || $_REQUEST['retry'] < 3)
			{
				$url = Api\Header\Http::schema().'://'.Api\Header\Http::host().$_SERVER['REQUEST_URI'];
				if (strpos($url, '&retry=') === false)
				{
					$url .= '&retry=1';
				}
				else
				{
					$url = preg_replace('/&retry=\d+/', '&retry='.($_REQUEST['retry']+1), $url);
				}
				header('Location: '.$url);
				http_response_code(307);
				exit;
			}
			throw new \Error('Error instantiating template '.json_encode(self::$request->template).', $_REQUEST='.json_encode($_REQUEST).': '.$e->getMessage(), $e->getCode(), $e);
		}

		$file_data = array();

		// There should only be one file, as they're sent one at a time
		foreach ($_FILES as $field => &$files)
		{
			$widget = $template->getElementById($widget_id ? $widget_id : $field);
			$matches = null;
			// vfs-upload widget used id "app:$cont[id]:path", with $cont[id] replaces by actual id
			if (!$widget && preg_match('/^([^:]+):(\d+):(.*)$/', $widget_id, $matches))
			{
				$widget = $template->getElementById($matches[1].':$cont[id]:'.$matches[3]);
			}
			$mime = null;
			if($widget && !empty($widget->attrs['accept'] ?? $widget->attrs['mime']))
			{
				if (!empty($widget->attrs['accept']))
				{
					$mime = self::parseMimePatterns(self::expand_name($widget->attrs['accept'], 0, 0));
				}
				else
				{
					// same comma-separated "regex-or-mime-or-.extension" list 'accept' already
					// supports above - found live 2026-10-20, ticket #126721: a single regex-only
					// 'mime' (eg. "/^message\//i" for mail's own .eml import) rejected a
					// perfectly valid .eml, because generic byte-sniffing (Api\MimeMagic::
					// analyze_file(), process_uploaded_file() below) has no distinct magic
					// signature for a raw RFC822 header block and reports it as the equally
					// generic "text/plain" - indistinguishable from actual plain text by content
					// alone. Letting 'mime' ALSO take a trusted ".eml" extension alternative (the
					// one signal that the regex alone can't express) fixes it without touching
					// 'accept'/checkMime() (Et2File.ts) at all, which parses a leading "/" as one
					// single always-regex value and has no comma-splitting of its own - passing it
					// a mixed regex+extension list here would misparse into a broken RegExp client-
					// side, well before this server-side check is ever reached.
					$mime = self::parseMimePatterns(self::expand_name($widget->attrs['mime'], 0, 0));
				}
			}

			// Check for legacy [] in id to indicate a multiple - it changes format
			if(is_array($files['name']))
			{
				$file_list = array();
				foreach($files as $f_field => $values)
				{
					foreach($values as $key => $f_value) {
						$file_list[$key][$f_field] = $f_value;
					}
				}
				foreach($file_list as $file)
				{
					static::process_uploaded_file($field, $file, $mime, $file_data);
				}
			}
			else
			{
				// Just one file
				try
				{
					static::process_uploaded_file($field, $files, $mime, $file_data);
				}
				catch (\Exception $e)
				{
					// Send error on original name
					$file_data[$_REQUEST['resumableRelativePath']] = $e->getMessage();
				}
			}
			// Check for a callback, call it if there is one
			if ($widget)
			{
				$callback = $widget->attrs['callback'];
				if(!$callback) $callback = $template->getElementAttribute($field, 'callback');
				if($callback)
				{
					try
					{
						ExecMethod2($callback, $_FILES[$field], $widget_id, self::$request, $response);
					}
					catch (\Exception $e)
					{
						if(false && $_REQUEST['resumableRelativePath'])
						{
							// Send error on original name
							$file_data[$_REQUEST['resumableRelativePath']] = $e->getMessage();
						}
						else
						{
							// Send error replacing everything
							$file_data = [$e->getMessage()];
						}
					}
				}
			}
		}

		// Set up response
		$response->data($file_data);
	}

	/**
	 * Sanitize a client-supplied value used as a single temp-dir path SEGMENT (resumableIdentifier)
	 *
	 * Replacing '/'/'\' alone is not sufficient: a value of exactly "." or ".." contains no
	 * separator but still resolves to the temp-dir's own parent when appended as a path segment.
	 *
	 * @param string $name
	 * @return string
	 */
	private static function sanitizePathSegment($name): string
	{
		$name = str_replace(['/', '\\'], '_', (string)$name);
		return $name === '' || rtrim($name, '.') === '' ? '_'.$name : $name;
	}

	/**
	 * Chunk-upload temp directory for the given resumableIdentifier
	 *
	 * resumableIdentifier is client-generated (by default just size+filename, no
	 * randomness) and otherwise used as-is, making it a predictable, shared namespace
	 * across all users. Scoping it under the current user's account_id keeps two users'
	 * concurrently-uploaded same-named/same-sized files from colliding or being probed.
	 *
	 * @param string $resumable_identifier
	 * @return string
	 */
	private static function chunkTempDir($resumable_identifier): string
	{
		return $GLOBALS['egw_info']['server']['temp_dir'].'/'.
			(int)$GLOBALS['egw_info']['user']['account_id'].'-'.self::sanitizePathSegment($resumable_identifier);
	}

	/**
	 * Resumable uploads, check if a chunk is already present
	 *
	 * @return void
	 */
	function ajax_test_chunk()
	{
		$request_id = str_replace(' ', '+', rawurldecode($_REQUEST['request_id']));
		$widget_id = $_REQUEST['widget_id'];
		if(!self::$request = Etemplate\Request::read($request_id))
		{
			header('HTTP/1.1 404 Session Not Found');
			return;
		}

		// check the destination file (format <filename.ext>.part<#chunk>
		// the file is stored in a temporary directory
		$temp_dir = self::chunkTempDir($_REQUEST['resumableIdentifier']);
		if(!file_exists($temp_dir))
		{
			//No content, file is not there
			return http_response_code(204);
		}
		else
		{
			$chunk_name = $temp_dir . '/' . str_replace('/', '_', $_REQUEST['resumableFilename']) . '.part' . (int)$_REQUEST['resumableChunkNumber'];
			if(!file_exists($chunk_name))
			{
				// Does not exist
				return http_response_code(204);
			}
			else
			{
				// Exists, check size matches expected
				return filesize($chunk_name) == $_REQUEST['resumableCurrentChunkSize'] ? http_response_code(200) : http_response_code(204);
			}
		}
	}
	/**
	 * Split a comma-separated "mime" or "accept" widget attribute value into the array
	 * process_uploaded_file()'s own match loop expects - one pattern per comma-separated entry
	 * (a bare regex, a full mime/type, or just an extension), normalizing a bare extension entry
	 * (no "/", not already dot-prefixed) to its required leading dot.
	 *
	 * Server-side only (used for both 'accept' and 'mime') - 'accept' additionally feeds the
	 * CLIENT-side pre-check (checkMime(), Et2File.ts), which has no comma-splitting of its own and
	 * only ever understands a single bare mime/type or a single regex (one leading "/") - a mixed
	 * regex+extension list is only ever safe to pass through 'mime', never 'accept'.
	 *
	 * @param ?string $patterns
	 * @return string[]
	 */
	protected static function parseMimePatterns(?string $patterns) : array
	{
		if (empty($patterns))
		{
			return [];
		}
		$mime = preg_split('/, */', $patterns);
		// Extensions require the dot
		foreach($mime as &$m)
		{
			if(!str_contains($m, '/') && !str_starts_with($m, '.'))
			{
				$m = '.' . $m;
			}
		}
		return $mime;
	}

	/**
	 * Process one uploaded file.  There should only be one per request...
	 *
	 * @param $field
	 * @param array $file
	 * @param array|string $mime array of allowed extension (incl. dot!) or mime/types, or string with regular expression of mime-type
	 * @param array $file_data
	 * @return false|string
	 * @throws Api\Exception
	 */
	/**
	 * How long an upload is remembered, see remember_upload() / was_uploaded()
	 */
	const UPLOADS_EXPIRES = 86400;

	/**
	 * Remember a temp file name uploaded in this session
	 *
	 * Endpoints that take a temp name from the client check it with was_uploaded(), so they can not be
	 * used to import other files from temp_dir.
	 *
	 * Each upload is its own instance-cache entry, keyed by session and name: files uploaded at the same time
	 * run in concurrent requests, which would overwrite each other's names in a list kept in the session.
	 *
	 * @param string $temp_name basename of the file in temp_dir
	 */
	public static function remember_upload(string $temp_name)
	{
		if (($key = self::upload_key($temp_name)))
		{
			Api\Cache::setInstance(__CLASS__, $key, time(), self::UPLOADS_EXPIRES);
		}
	}

	/**
	 * Check a temp file name sent by the client was uploaded in this session
	 *
	 * @param string $temp_name
	 * @return bool
	 */
	public static function was_uploaded(string $temp_name) : bool
	{
		return ($key = self::upload_key($temp_name)) && Api\Cache::getInstance(__CLASS__, $key) !== null;
	}

	/**
	 * Cache key of an upload of this session
	 *
	 * @param string $temp_name
	 * @return ?string null without a session
	 */
	private static function upload_key(string $temp_name) : ?string
	{
		if (empty($sessionid = $GLOBALS['egw']->session->sessionid ?? null) || ($name = basename($temp_name)) === '')
		{
			return null;
		}
		return 'upload-'.md5($sessionid.'/'.$name);
	}

	/**
	 * Check a temp file name sent by the client was uploaded in this session, logging it if not
	 *
	 * For endpoints that take only uploaded files: a name that was not uploaded is ignored by the caller.
	 *
	 * @param string $temp_name temp file name from the client
	 * @param string $consumer where the name is used, for the log
	 * @return bool true if it was uploaded in this session
	 */
	public static function check_upload(string $temp_name, string $consumer) : bool
	{
		if (self::was_uploaded($temp_name))
		{
			return true;
		}
		error_log($consumer.": ignored temp file '".basename($temp_name)."', it was not uploaded in this session");
		return false;
	}

	protected static function process_uploaded_file($field, array &$file, $mime, array &$file_data)
	{
		unset($field);	// not used

		// Chunks get mangled a little
		if($file['name'] == 'blob')
		{
			$file['name'] = $_POST['resumableFilename'];
			$file['type'] = $_POST['resumableType'];
		}
		$new_file = false;
		if ($file['error'] == UPLOAD_ERR_OK && trim($file['name']) != '' && $file['size'] > 0 && is_uploaded_file($file['tmp_name'])) {
			// Don't trust what the browser tells us for mime
			if(function_exists('mime_content_type'))
			{
				$file['type'] = $type = Api\MimeMagic::analyze_file($file['tmp_name']);
			}

			// Mime check (can only work for the first chunk, further ones will always fail!)
			if ($mime && (int)$_POST['resumableChunkNumber'] === 1)
			{
				$match = false;
				foreach((array)$mime as $pattern)
				{
					switch($pattern[0])
					{
						case '.':   // pattern is an extension
							$match = str_ends_with($file['name'], $pattern);
							break;
						case '/':   // pattern is a regular expression for mime-type
							$match = preg_match($pattern, $type);
							break;
						default:    // pattern must match mime type
							if (str_ends_with($pattern, '/*'))
							{
								$match = str_starts_with($type, substr($pattern, 0, -1));
							}
							else
							{
								$match = $pattern === $type;
							}
							break;
					}
					if ($match) break;
				}

				if (!$match)
				{
					$file_data[$file['name']] = $file['name'].': '.lang('File is of wrong type (%1 != %2)!', $type, $mime);
					//error_log(__METHOD__.__LINE__.array2string($file_data[$file['name']]));
					http_response_code(415); // Unsupported Media Type (upload fails)
					return false;
				}
			}

			// Resumable / chunked uploads
			// init the destination file (format <filename.ext>.part<#chunk>
			// the file is stored in a temporary directory
			$temp_dir = self::chunkTempDir($_POST['resumableIdentifier']);
			$dest_file = $temp_dir.'/'.str_replace('/','_',$_POST['resumableFilename']).'.part'.(int)$_POST['resumableChunkNumber'];

			// create the temporary directory
			if (!is_dir($temp_dir))
			{
				mkdir($temp_dir, 0755, true);
			}

			// move the temporary file
			if (!move_uploaded_file($file['tmp_name'], $dest_file))
			{
				$file_data[$file['name']] = 'Error saving (move_uploaded_file) chunk '.(int)$_POST['resumableChunkNumber'].' for file '.$_POST['resumableFilename'];
				http_response_code(500); // Server error (upload fails)
			}
			elseif(filesize($dest_file) != $_POST['resumableCurrentChunkSize'])
			{
				$file_data[$file['name']] = 'Error saving chunk ' . (int)$_POST['resumableChunkNumber'] . ".  Expected {$_POST['resumableCurrentChunkSize']} bytes, got " . filesize($dest_file);
				// Should retry the chunk, don't use a permanent error code
				http_response_code(422); // Unprocessable Content (retry chunk)
			}
			else
			{
				// check if all the parts present, and create the final destination file
				$new_file = self::createFileFromChunks(
					$temp_dir, str_replace('/', '_', $_POST['resumableFilename']),
					$_POST['resumableTotalSize'], $_POST['resumableTotalChunks']
				);
			}
			if( $new_file) {
				$file['tmp_name'] = $new_file;

				// Data to send back to client
				$temp_name = basename($file['tmp_name']);
				self::remember_upload($temp_name);
				$file_data[$temp_name] = array(
					// Use egw_vfs to avoid UTF8 / non-ascii issues
					'name' => Api\Vfs::basename($file['name']),
					'type' => $file['type']
				);
			}
		}
		return $new_file;
	}

	/**
	 *
	 * Check if all the parts exist, and
	 * gather all the parts of the file together
	 *
	 * From Resumable samples - http://resumablejs.com/
	 * @param string $temp_dir - the temporary directory holding all the parts of the file
	 * @param string $fileName - the original file name
	 * @param string $totalSize - original file size (in bytes)
	 * @param string $totalChunks - Total number of chunks expected
	 */
	private static function createFileFromChunks($temp_dir, $fileName, $totalSize, $totalChunks)
	{
		// count all the parts of this file
		$total_files = $sum_size = 0;
		foreach(scandir($temp_dir) as $file) {
			if (stripos($file, $fileName) !== false) {
				$total_files++;
				$sum_size += filesize($temp_dir.'/'.$file);
			}
		}
		//error_log(__METHOD__ . ' Chunk #' . $_REQUEST['resumableChunkNumber'] . '/' . $totalChunks . ' sum_size=' . $sum_size . ' totalSize=' . $totalSize . ' totalChunks=' . $totalChunks);

		// check that all the parts are present
		if($sum_size == $totalSize && $total_files == $totalChunks)
		{
			//error_log(__METHOD__ . ' All parts present, assembling file ' . $fileName);
			if (is_dir($GLOBALS['egw_info']['server']['temp_dir']) && is_writable($GLOBALS['egw_info']['server']['temp_dir']))
			{
				$new_file = tempnam($GLOBALS['egw_info']['server']['temp_dir'],'egw_');
			}
			else
			{
				$new_file = $file['tmp_name'].'+';
			}

			// create the final destination file
			set_time_limit(0);
			$attempt = 0;
			$ATTEMPT_LIMIT = 5;
			$exception = null;
			do
			{
				try
				{
					$new_file = static::assembleChunksSafely($fileName, $totalChunks, $temp_dir, $totalSize);
				}
				catch (\Exception $e)
				{
					error_log(__METHOD__ . ' cannot create the destination file "' . $new_file . '"' .
							  ($attempt < $ATTEMPT_LIMIT ? ' retrying in 1 second' : ', giving up')
					);
					_egw_log_exception($e);
					$exception = $e;
					sleep(1);
				}
			}
			while(++$attempt < $ATTEMPT_LIMIT && !file_exists($new_file) && filesize($new_file) != $totalSize);
			if($exception && $attempt > $ATTEMPT_LIMIT)
			{
				error_log(__METHOD__ . ' cannot create the destination file "' . $new_file . '"');
				http_response_code(500); // Server error (upload fails)

				// Remove the last chunk or user won't be able to try again
				unlink($temp_dir . '/' . $fileName . '.part' . $totalChunks);
				return false;
			}

			// rename the temporary directory (to avoid access from other
			// concurrent chunks uploads) and then delete it
			if (rename($temp_dir, $temp_dir.'_UNUSED')) {
				self::rrmdir($temp_dir.'_UNUSED');
			} else {
				self::rrmdir($temp_dir);
			}

			return $new_file;
		}
		elseif($sum_size > $totalSize || $total_files > $totalChunks)
		{
			self::rrmdir($temp_dir);
			http_response_code(500); // Server error (upload fails)
			throw new Api\Exception(lang('Error assembling file, please try again.'));
		}

		return false;
	}

	/**
	 * Assemble chunks into final file
	 *
	 * Uses a bunch of techniques & checks to make sure all the bytes get in, to avoid issues from NFS
	 *
	 * @param string $fileName
	 * @param int $totalChunks
	 * @param string $chunkDir
	 * @param int $expectedSize
	 * @return string Final filename
	 * @throws Api\Exception
	 */
	static function assembleChunksSafely(string $fileName, int $totalChunks, string $chunkDir, int $expectedSize) : string
	{
		// Create a unique local temp file
		$tmpFile = tempnam($GLOBALS['egw_info']['server']['temp_dir'], 'egw_upload_');
		if(($fp = fopen($tmpFile, 'w')) === false)
		{
			throw new Api\Exception("Failed to open temporary file: $tmpFile");
		}

		//error_log("=== Starting local assembly of $fileName into $tmpFile ===");

		for($i = 1; $i <= $totalChunks; $i++)
		{
			$chunkPath = $chunkDir . '/' . $fileName . '.part' . $i;

			if(!is_readable($chunkPath))
			{
				fclose($fp);
				unlink($tmpFile);
				throw new Api\Exception("Missing or unreadable chunk $i: $chunkPath");
			}

			//$chunkSize = filesize($chunkPath);
			//error_log(": Opening chunk $i ($chunkSize bytes): $chunkPath");

			$chunk = fopen($chunkPath, 'rb');
			if(!$chunk)
			{
				fclose($fp);
				unlink($tmpFile);
				throw new Api\Exception("Failed to open chunk $i: $chunkPath");
			}

			if(stream_copy_to_stream($chunk, $fp) === false)
			{
				fclose($chunk);
				fclose($fp);
				unlink($tmpFile);
				throw new Api\Exception("Failed to read chunk $i");
			}

			fclose($chunk);
			//error_log("Finished chunk $i");
		}

		fflush($fp);
		if(function_exists('fsync'))
		{
			fsync($fp);
		}
		$ftellSize = ftell($fp);
		fclose($fp);

		$cnt = 0;
		do {
			clearstatcache(true, $tmpFile);
			$tmpSize = filesize($tmpFile);

			if ($tmpSize !== $expectedSize)
			{
				error_log("$cnt try: Tmp file size mismatch: expected $expectedSize, ftellSize was $ftellSize and tmpSize was $tmpSize");
				sleep(1);
			}
		}
		while ($tmpSize !== $expectedSize && $cnt++ < 10);

		// Move to final destination on NFS — should be atomic if same filesystem
		$finalPath = $tmpFile . "_complete";
		if(!rename($tmpFile, $finalPath))
		{
			unlink($tmpFile);
			throw new Api\Exception("Failed to move assembled file to final location: $finalPath");
		}
		//error_log("Moved assembled file to $finalPath");
		$cnt = 0;
		do {
			clearstatcache(true, $finalPath);
			$actualSize = filesize($finalPath);

			if ($actualSize !== $expectedSize)
			{
				error_log("$cnt try: Final assembled file size mismatch: expected $expectedSize, got $actualSize, ftellSize was $ftellSize and tmpSize was $tmpSize");
				sleep(1);
			}
		}
		while ($actualSize !== $expectedSize && $cnt++ < 10);

		//error_log("=== Assembly complete: wrote $actualSize bytes to local temp ===");
		if($actualSize !== $expectedSize)
		{
			unlink($finalPath);
			throw new Api\Exception("ERROR: Final assembled file size mismatch: expected $expectedSize, got $actualSize");
		}
		return $finalPath;
	}

	/**
	* Delete a directory RECURSIVELY
	* @param string $dir - directory path
	* @link http://php.net/manual/en/function.rmdir.php
	*/
	private static function rrmdir($dir)
	{
		if (is_dir($dir))
		{
			foreach (scandir($dir) as $object)
			{
				if ($object != "." && $object != "..")
				{
					if (filetype($dir . "/" . $object) == "dir")
					{
						self::rrmdir($dir . "/" . $object);
					}
					else
					{
						unlink($dir . "/" . $object);
					}
				}
			}
			rmdir($dir);
		}
	}

	/**
	 * Validate input
	 * Merge any already uploaded files into the content array
	 *
	 * @param string $cname current namespace
	 * @param array $expand values for keys 'c', 'row', 'c_', 'row_', 'cont'
	 * @param array $content
	 * @param array &$validated=array() validated content
	 */
	public function validate($cname, array $expand, array $content, &$validated=array())
	{
		$form_name = self::form_name($cname, $this->id, $expand);

		if (!$this->is_readonly($cname, $form_name))
		{
			$value = self::get_array($content, $form_name);
			$valid =& self::get_array($validated, $form_name, true);

			if(!is_array($value)) $value = array();

			// Incoming values indexed by temp name
			if($value[0]) $value = $value[0];

			foreach($value as $tmp => $file)
			{
				if(!$file || !is_array($file)) continue;
				// $tmp is only ever a temp-file basename - never trust it as a path component,
				// or it becomes an arbitrary-file-read via traversal for callers who consume
				// the resulting tmp_name without an is_uploaded_file() check
				$tmp = basename((string)$tmp);
				// only files uploaded in this session
				if (!self::check_upload($tmp, __METHOD__)) continue;
				if (is_dir($GLOBALS['egw_info']['server']['temp_dir']) && is_writable($GLOBALS['egw_info']['server']['temp_dir']))
				{
					$path = $GLOBALS['egw_info']['server']['temp_dir'].'/'.$tmp;
				}
				else
				{
					$path = $tmp.'+';
				}
				$stat = stat($path);
				$valid[] = array(
					'name'	=> $file['name'],
					'type'	=> $file['type'],
					'tmp_name'	=> $path,
					'error'	=> UPLOAD_ERR_OK, // Always OK if we get this far
					'size'	=> $stat['size'],
					'ip'	=> $_SERVER['REMOTE_ADDR'], // Assume it's the same as for when it was uploaded...
				);
			}

			if($valid && !$this->attrs['multiple']) $valid = $valid[0];
		}
	}

	/**
	 * Set default chunk_size attribute to (max_upload_size-1M)/2
	 *
	 * Last chunk can be 2*chunk_size, therefore we can only set max_upload_size/2
	 * minus "some" for other transferred fields.
	 *
	 * @param string $cname
	 * @param ?array $expand values for keys 'c', 'row', 'c_', 'row_', 'cont'
	 */
	public function beforeSendToClient($cname, ?array $expand=null)
	{
		$form_name = self::form_name($cname, $this->id, $expand);

		$upload_max_filesize = ini_get('upload_max_filesize');
		$unit = strtolower(substr($upload_max_filesize, -1));
		$upload_max_filesize = (float)$upload_max_filesize;
		if (!is_numeric($unit)) $upload_max_filesize *= $unit === 'm' ? 1024*1024 : 1024;

		$current_max_chunk = self::getElementAttribute($form_name, 'chunkSize') ?? $this->attrs['chunkSize'] ?? null;
		if($current_max_chunk)
		{
			$unit = strtolower(substr($current_max_chunk, -1));
			$current_max_chunk = (float)$current_max_chunk;
			if(!is_numeric($unit))
			{
				$current_max_chunk *= $unit === 'm' ? 1024 * 1024 : 1024;
			}
			// Last chunk can be up to 2x normal chunk size
			$upload_max_filesize = min($upload_max_filesize / 2, $current_max_chunk);
		}
		else
		{
			$upload_max_filesize /= 2;
		}
		self::setElementAttribute($form_name, 'chunkSize', $upload_max_filesize);
	}
}