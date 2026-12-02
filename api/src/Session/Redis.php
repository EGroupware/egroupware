<?php
/**
 * EGroupware API: Redis Sentinel session handler
 *
 * @link http://www.egroupware.org
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage session
 * @author Ralf Becker <rb-at-egroupware.org>
 */

namespace EGroupware\Api\Session;

use EGroupware\Api\Session;

/**
 * PHP session handler storing sessions in Redis (Sentinel-aware), as one Redis Hash per session
 * (key "sess:$sessionid"), field-per-value instead of one full-document blob.
 *
 * Design background/rationale: doc/ai/projects/session-handling.md ("Phase 2"). Summary:
 * - Reads AND writes both go through the Sentinel-appointed master, never a replica - avoids the
 *   "read right after write sees stale data" class of bug (this is what makes it safe for
 *   Session::commit_session()'s existing "commit before redirecting" fix in login.php to keep
 *   working: the next request's read is guaranteed to see this request's write).
 * - No PHP session locking is needed: HSET on one field can never clobber a concurrent write to
 *   a DIFFERENT field the way a whole-document overwrite would, so open()/close() do nothing
 *   lock-related.
 * - write() is diff-based against a snapshot taken at read() (or the handler's own last write())
 *   - only fields that actually changed get an HSET/HDEL. At session creation there is no prior
 *   snapshot, so everything looks "changed" and gets written in one go - "full write at
 *   creation, patches after" falls out of this without any special-casing.
 * - Api\Cache::setSession()/unsetSession() also call patch() directly (see PatchableHandler),
 *   firing the HSET/HDEL immediately instead of waiting for write() at the end of the request -
 *   real-time, not batched. patch() updates the same snapshot write() diffs against, so write()
 *   doesn't redundantly re-send an already-patched field.
 * - Deliberately does NOT rely on session.serialize_handler=igbinary (or any non-default value) -
 *   see the design doc; install this handler with session.serialize_handler=php_serialize.
 */
class Redis implements \SessionHandlerInterface, PatchableHandler
{
	/**
	 * Prefix for a flattened $_SESSION[Session::EGW_APPSESSION_VAR][$app][$location] entry's
	 * Hash field name: "app:$app:$location". None of the plain top-level $_SESSION keys we also
	 * store (EGW_SESSION_VAR/EGW_INFO_CACHE/EGW_OBJECT_CACHE/EGW_SESSION_ENCRYPTED) start with
	 * this, so a field's prefix alone tells read()/write() which kind it is.
	 */
	const APP_FIELD_PREFIX = 'app:';

	/**
	 * @var \Redis
	 */
	protected static $redis;

	/**
	 * @var string
	 */
	protected static $save_path;

	/**
	 * Session-id currently open (set by read(), used by patch())
	 *
	 * @var string
	 */
	protected $sessionid;

	/**
	 * Hash field => raw serialized value, as last read from or written to Redis - write() diffs
	 * against this, patch() keeps it up to date so write() doesn't redundantly resend a field
	 *
	 * @var array
	 */
	protected $snapshot = [];

	/**
	 * @param string $path "host:port" (direct connect) or
	 *  "sentinel1:26379[,sentinel2:26379,...]/mastergroupname" (Sentinel discovery)
	 * @param string $name session name, unused - one Redis instance/Sentinel group serves every
	 *  session regardless of session-cookie name
	 * @return bool
	 */
	public function open(string $path, string $name) : bool
	{
		self::connect($path ?: ini_get('session.save_path'));
		return true;
	}

	/**
	 * @return bool
	 */
	public function close() : bool
	{
		return true;	// nothing to release - no lock was ever taken, see class docblock
	}

	/**
	 * @param string $id
	 * @return string|false
	 */
	public function read(string $id) : string|false
	{
		$this->sessionid = $id;

		$fields = $this->hGetAllWithRetry($id);
		$this->snapshot = $fields ?: [];
		if (!$fields)
		{
			return '';	// no session yet - PHP treats an empty string as "nothing to unserialize"
		}
		$session = $this->unflatten($fields);

		// session_encode() only ever encodes the live $_SESSION global (there is no
		// "encode this array" pure function) - swap it in temporarily to get properly
		// session.serialize_handler-encoded bytes back for PHP's session engine to decode
		$backup = $_SESSION ?? null;
		$_SESSION = $session;
		$encoded = session_encode();
		$_SESSION = $backup;

		return $encoded !== false ? $encoded : '';
	}

	/**
	 * @param string $id
	 * @param string $data ignored - the live $_SESSION global is used instead, see class docblock
	 * @return bool
	 */
	public function write(string $id, string $data) : bool
	{
		$current = $this->flatten($_SESSION ?? []);
		$key = self::key($id);

		foreach ($current as $field => $raw)
		{
			if (!array_key_exists($field, $this->snapshot) || $this->snapshot[$field] !== $raw)
			{
				self::$redis->hSet($key, $field, $raw);
			}
		}
		foreach (array_diff_key($this->snapshot, $current) as $field => $unused)
		{
			self::$redis->hDel($key, $field);
		}
		// refreshes the session's TTL on every write() - the one point in the request lifecycle
		// guaranteed to run regardless of whether anything used patch() (eg. Session::update_dla()'s
		// raw $_SESSION write, which bypasses Cache::setSession()/patch() entirely)
		self::$redis->expire($key, self::maxlifetime());
		$this->snapshot = $current;

		return true;
	}

	/**
	 * @param string $id
	 * @return bool
	 */
	public function destroy(string $id) : bool
	{
		self::$redis->del(self::key($id));
		if ($id === $this->sessionid)
		{
			$this->snapshot = [];
		}
		return true;
	}

	/**
	 * @param int $max_lifetime
	 * @return int|false
	 */
	public function gc(int $max_lifetime) : int|false
	{
		return 0;	// Redis EXPIRE/TTL already garbage-collects keys natively, nothing to scan
	}

	/**
	 * Patch a single Cache::setSession()/unsetSession() field immediately - see PatchableHandler
	 *
	 * @param string $app
	 * @param string $location
	 * @param mixed $data null to delete the field, otherwise the value to store
	 */
	public function patch($app, $location, $data)
	{
		if (!isset(self::$redis, $this->sessionid)) return;	// handler not (yet) active for a real session

		$field = self::APP_FIELD_PREFIX.$app.':'.$location;
		$key = self::key($this->sessionid);
		if (!isset($data))
		{
			self::$redis->hDel($key, $field);
			unset($this->snapshot[$field]);
		}
		else
		{
			$raw = serialize($data);
			self::$redis->hSet($key, $field, $raw);
			$this->snapshot[$field] = $raw;
		}
	}

	/**
	 * Flatten a $_SESSION-shaped array into Hash field => serialized-value pairs
	 *
	 * @param array $session
	 * @return array
	 */
	protected function flatten(array $session) : array
	{
		$fields = [];
		foreach ($session as $key => $value)
		{
			if ($key === Session::EGW_APPSESSION_VAR && is_array($value))
			{
				foreach ($value as $app => $locations)
				{
					foreach ((array)$locations as $location => $data)
					{
						$fields[self::APP_FIELD_PREFIX.$app.':'.$location] = serialize($data);
					}
				}
			}
			else
			{
				$fields[$key] = serialize($value);
			}
		}
		return $fields;
	}

	/**
	 * Reverse of flatten(): Hash field => serialized-value pairs back into a $_SESSION-shaped array
	 *
	 * @param array $fields
	 * @return array
	 */
	protected function unflatten(array $fields) : array
	{
		$session = [];
		foreach ($fields as $field => $raw)
		{
			$value = unserialize($raw);
			if (strpos($field, self::APP_FIELD_PREFIX) === 0)
			{
				[$app, $location] = explode(':', substr($field, strlen(self::APP_FIELD_PREFIX)), 2);
				$session[Session::EGW_APPSESSION_VAR][$app][$location] = $value;
			}
			else
			{
				$session[$field] = $value;
			}
		}
		return $session;
	}

	/**
	 * Read a Hash with one retry (reconnecting first) on failure
	 *
	 * @param string $id
	 * @return array
	 * @throws \Exception if the retry ALSO fails
	 */
	protected function hGetAllWithRetry($id)
	{
		try
		{
			return self::$redis->hGetAll(self::key($id));
		}
		catch (\Exception $e)
		{
			error_log(__METHOD__."('$id') ".$e->getMessage().' - trying to reconnect once');
			self::connect(self::$save_path, true);
			return self::$redis->hGetAll(self::key($id));
		}
	}

	/**
	 * (Re-)connect, resolving self::$save_path to a real Redis master first if it looks like a
	 * Sentinel spec. Mirrors SwoolePush\Session\Redis::connect()/resolveMaster() (separate repo,
	 * no shared code) - keep both in sync if this logic changes.
	 *
	 * @param string $save_path
	 * @param bool $force reconnect even if already connected
	 */
	protected static function connect($save_path, $force=false)
	{
		if (isset(self::$redis) && self::$save_path === $save_path && !$force) return;

		[$host, $port] = self::resolveMaster($save_path);

		self::$redis = new \Redis();
		if (!self::$redis->connect($host, $port, 2.0))
		{
			throw new \RuntimeException("Could not connect to Redis at $host:$port");
		}
		self::$save_path = $save_path;
	}

	/**
	 * @param string $save_path
	 * @return array [$host, $port]
	 * @throws \RuntimeException if a Sentinel spec is given but no sentinel can name the master
	 */
	protected static function resolveMaster($save_path)
	{
		// plain "host:port" - direct connection, no Sentinel involved
		if (strpos($save_path, '/') === false)
		{
			[$host, $port] = array_pad(explode(':', $save_path), 2, 6379);
			return [$host, (int)$port];
		}

		// "sentinel1:26379[,sentinel2:26379,...]/mastergroupname"
		[$sentinels, $master_group] = explode('/', $save_path, 2);
		$last_exception = null;
		foreach (explode(',', $sentinels) as $host_port)
		{
			[$shost, $sport] = array_pad(explode(':', $host_port), 2, 26379);
			try
			{
				$sentinel = new \RedisSentinel(['host' => $shost, 'port' => (int)$sport, 'connectTimeout' => 2.0]);
				if (($addr = $sentinel->getMasterAddrByName($master_group)))
				{
					return [$addr[0], (int)$addr[1]];
				}
			}
			catch (\Exception $e)
			{
				$last_exception = $e;
			}
		}
		throw new \RuntimeException("Could not discover Redis master '$master_group' via any of '$sentinels'".
			($last_exception ? ': '.$last_exception->getMessage() : ''));
	}

	/**
	 * @return int
	 */
	protected static function maxlifetime()
	{
		return (int)(ini_get('session.gc_maxlifetime') ?: 14400);
	}

	/**
	 * @param string $id
	 * @return string
	 */
	protected static function key($id)
	{
		return 'sess:'.$id;
	}
}
