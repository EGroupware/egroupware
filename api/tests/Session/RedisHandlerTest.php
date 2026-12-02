<?php
/**
 * EGroupware Api: Test Session\Redis, the Redis Sentinel session handler
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage session
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Session;

require_once realpath(__DIR__.'/../LoggedInTest.php');

use EGroupware\Api;

/**
 * Exercises Session\Redis directly (open/read/write/patch/destroy), without registering it as
 * the actual active PHP session handler - same "unit test the class, don't touch the real
 * session lifecycle" approach used for the getSession() migrations earlier in this project.
 *
 * Needs a real Redis reachable at REDIS_TEST_HOST:REDIS_TEST_PORT (default
 * "redis-research:6379", the local single-instance container used throughout this project's
 * research/design phase - see doc/ai/projects/session-handling.md) - skips if unreachable.
 */
class RedisHandlerTest extends Api\LoggedInTest
{
	const REDIS_TEST_PATH = 'redis-research:6379';

	protected function setUp() : void
	{
		parent::setUp();
		if (!extension_loaded('redis'))
		{
			$this->markTestSkipped('ext-redis not loaded');
		}
		$r = new \Redis();
		try
		{
			// phpredis throws RedisException (not a warning @-suppressible) on a connect
			// failure, eg. DNS not resolving "redis-research" outside this project's own dev
			// network (found live via CI, which has no such host).
			if (!$r->connect('redis-research', 6379, 1.0))
			{
				$this->markTestSkipped('Could not reach test Redis at '.self::REDIS_TEST_PATH);
			}
		}
		catch (\RedisException $e)
		{
			$this->markTestSkipped('Could not reach test Redis at '.self::REDIS_TEST_PATH.': '.$e->getMessage());
		}
	}

	protected function tearDown() : void
	{
		Api\Cache::setPatchableSessionHandler(null);
		parent::tearDown();
	}

	public function testWriteThenReadRoundtrips()
	{
		$id = 'phpunit-test-'.uniqid();
		$handler = new Redis();
		$handler->open(self::REDIS_TEST_PATH, 'sessionid');

		$_SESSION = [
			Api\Session::EGW_SESSION_VAR => ['session_lid' => 'demo', 'session_dla' => time()],
			Api\Session::EGW_APPSESSION_VAR => [
				'phpgwapi' => ['egw_info_cache' => ['some' => 'data']],
				'mail' => ['activeSyncProfileID' => 42],
			],
		];
		$this->assertTrue($handler->write($id, ''));

		// a 2nd, freshly-constructed handler instance must read back the SAME data - proves the
		// round-trip goes through Redis, not just some in-process state
		$backup = $_SESSION;
		$_SESSION = [];	// session_decode() silently no-ops if $_SESSION was null instead of an array
		$handler2 = new Redis();
		$handler2->open(self::REDIS_TEST_PATH, 'sessionid');
		$encoded = $handler2->read($id);
		$this->assertNotSame('', $encoded, 'read() returned empty - write() did not persist anything');

		session_decode($encoded);
		$this->assertSame('demo', $_SESSION[Api\Session::EGW_SESSION_VAR]['session_lid']);
		$this->assertSame(['some' => 'data'], $_SESSION[Api\Session::EGW_APPSESSION_VAR]['phpgwapi']['egw_info_cache']);
		$this->assertSame(42, $_SESSION[Api\Session::EGW_APPSESSION_VAR]['mail']['activeSyncProfileID']);

		$handler->destroy($id);
		$_SESSION = $backup;
	}

	public function testWriteOnlySendsChangedFields()
	{
		$id = 'phpunit-test-'.uniqid();
		$handler = new Redis();
		$handler->open(self::REDIS_TEST_PATH, 'sessionid');

		$backup = $_SESSION;
		$_SESSION = [
			Api\Session::EGW_APPSESSION_VAR => [
				'app1' => ['loc1' => 'value1'],
				'app2' => ['loc2' => 'value2'],
			],
		];
		$handler->write($id, '');

		// mutate only app1:loc1, remove app2:loc2 entirely, add app3:loc3
		$_SESSION[Api\Session::EGW_APPSESSION_VAR]['app1']['loc1'] = 'changed';
		unset($_SESSION[Api\Session::EGW_APPSESSION_VAR]['app2']);
		$_SESSION[Api\Session::EGW_APPSESSION_VAR]['app3'] = ['loc3' => 'value3'];
		$handler->write($id, '');

		$r = new \Redis();
		$r->connect('redis-research', 6379);
		$fields = $r->hGetAll('sess:'.$id);
		$this->assertSame('changed', unserialize($fields['app:app1:loc1']));
		$this->assertArrayNotHasKey('app:app2:loc2', $fields, 'removed field was not HDEL-ed');
		$this->assertSame('value3', unserialize($fields['app:app3:loc3']));

		$handler->destroy($id);
		$_SESSION = $backup;
	}

	public function testPatchWritesImmediatelyWithoutWrite()
	{
		$id = 'phpunit-test-'.uniqid();
		$handler = new Redis();
		$handler->open(self::REDIS_TEST_PATH, 'sessionid');
		$handler->read($id);	// establishes $this->sessionid, session doesn't need to exist yet

		$handler->patch('myapp', 'mylocation', ['patched' => true]);

		$r = new \Redis();
		$r->connect('redis-research', 6379);
		$raw = $r->hGet('sess:'.$id, 'app:myapp:mylocation');
		$this->assertSame(['patched' => true], unserialize($raw),
			'patch() did not immediately persist to Redis');

		$handler->patch('myapp', 'mylocation', null);
		$this->assertFalse($r->hExists('sess:'.$id, 'app:myapp:mylocation'), 'patch(null) did not delete the field');

		$handler->destroy($id);
	}

	public function testCacheSetSessionCallsPatchInRealTime()
	{
		$id = 'phpunit-test-'.uniqid();
		$handler = new Redis();
		$handler->open(self::REDIS_TEST_PATH, 'sessionid');
		$handler->read($id);
		Api\Cache::setPatchableSessionHandler($handler);

		$backup = $_SESSION;
		$_SESSION = [];
		Api\Cache::setSession('phpunit_app', 'phpunit_location', ['real' => 'time']);

		$r = new \Redis();
		$r->connect('redis-research', 6379);
		$raw = $r->hGet('sess:'.$id, 'app:phpunit_app:phpunit_location');
		$this->assertSame(['real' => 'time'], unserialize($raw),
			'Cache::setSession() did not trigger an immediate patch() to Redis');

		Api\Cache::unsetSession('phpunit_app', 'phpunit_location');
		$this->assertFalse($r->hExists('sess:'.$id, 'app:phpunit_app:phpunit_location'),
			'Cache::unsetSession() did not trigger an immediate patch(null) to Redis');

		$handler->destroy($id);
		$_SESSION = $backup;
	}

	public function testDestroyRemovesTheWholeSession()
	{
		$id = 'phpunit-test-'.uniqid();
		$handler = new Redis();
		$handler->open(self::REDIS_TEST_PATH, 'sessionid');

		$backup = $_SESSION;
		$_SESSION = [Api\Session::EGW_APPSESSION_VAR => ['a' => ['b' => 'c']]];
		$handler->write($id, '');

		$r = new \Redis();
		$r->connect('redis-research', 6379);
		$this->assertGreaterThan(0, $r->exists('sess:'.$id));

		$handler->destroy($id);
		$this->assertSame(0, $r->exists('sess:'.$id));
		$_SESSION = $backup;
	}
}
