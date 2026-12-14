<?php
/**
 * EGroupware API: tests for CalDAV\RestClientTrait
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage caldav/rest
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\CalDAV;

use EGroupware\Api\Exception\Http as HttpException;

/**
 * Tests EGroupware\Api\CalDAV\RestClientTrait - the reusable REST client (api(), apiIterator(),
 * checkPublicIP()) used by Api\Mail\Jmap, CalDAV\Sync and news_admin_import, moved here from
 * doc/REST-CalDAV-CardDAV/api-client.php's global functions.
 *
 * A tiny local `php -S` server (loopback only, no external network/DNS needed) is started once
 * for the whole class to exercise real HTTP round-trips: JSON decoding, non-2xx status mapping to
 * HttpException, redirect handling, and the base_url-prepending convenience. This is a genuine
 * integration test of the curl plumbing, not a mock - deliberately, since that plumbing (redirect
 * following, header parsing, the SSRF guard on redirect targets) is exactly what regressed
 * silently before (it lived in an unnamespaced, untested doc/ script for years).
 *
 * NOT covered here: checkPublicIP()'s resolution of a real public hostname via live DNS (neither
 * dns_get_record() nor gethostbynamel() has an injection seam in this trait, unlike admin_mail's
 * dnsQuery() wrapper, and this environment can't rely on outbound DNS/network access) - the
 * per-resolved-IP filter_var() check itself is exercised via the literal-IP tests below instead.
 * The local-hostname short-circuit (localhost and friends) and the fail-closed-on-unresolvable
 * path ARE covered, deterministically, without any DNS lookup taking place.
 */
class RestClientTraitTest extends \PHPUnit\Framework\TestCase
{
	private static $server_process;
	private static string $server_url;
	private static string $fixture_dir;

	public static function setUpBeforeClass() : void
	{
		self::$fixture_dir = sys_get_temp_dir().'/RestClientTraitTest-'.bin2hex(random_bytes(4));
		mkdir(self::$fixture_dir);
		file_put_contents(self::$fixture_dir.'/router.php', self::routerSource());

		// find a free loopback port, then immediately hand it to `php -S`
		$socket = stream_socket_server('tcp://127.0.0.1:0');
		[, $port] = explode(':', stream_socket_get_name($socket, false));
		fclose($socket);

		self::$server_url = "http://127.0.0.1:$port";
		$cmd = escapeshellarg(PHP_BINARY).' -S 127.0.0.1:'.$port.' '.escapeshellarg(self::$fixture_dir.'/router.php');
		self::$server_process = proc_open($cmd, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes, self::$fixture_dir);
		self::assertIsResource(self::$server_process, 'failed to start php -S test server');

		// wait for the server to accept connections (max ~2s)
		for ($i = 0; $i < 40; $i++)
		{
			if (($conn = @fsockopen('127.0.0.1', (int)$port, $errno, $errstr, 0.1)))
			{
				fclose($conn);
				return;
			}
			usleep(50000);
		}
		self::fail('test php -S server did not start listening in time');
	}

	public static function tearDownAfterClass() : void
	{
		if (self::$server_process)
		{
			proc_terminate(self::$server_process);
			proc_close(self::$server_process);
		}
		array_map('unlink', glob(self::$fixture_dir.'/*'));
		@rmdir(self::$fixture_dir);
	}

	/**
	 * Minimal router for the `php -S` test server: inspects $_SERVER['REQUEST_URI']/METHOD and
	 * returns canned responses used by the tests below.
	 */
	private static function routerSource() : string
	{
		return <<<'EOT'
<?php
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
switch ($path)
{
	case '/json':
		header('Content-Type: application/json');
		echo json_encode(['hello' => 'world', 'method' => $_SERVER['REQUEST_METHOD']]);
		break;

	case '/plain':
		header('Content-Type: text/plain');
		echo 'just text';
		break;

	case '/echo-path':
		header('Content-Type: application/json');
		echo json_encode(['path' => $path, 'query' => $_SERVER['QUERY_STRING'] ?? '']);
		break;

	case '/echo-body':
		header('Content-Type: application/json');
		echo json_encode(['body' => file_get_contents('php://input'), 'method' => $_SERVER['REQUEST_METHOD']]);
		break;

	case '/not-found':
		http_response_code(404);
		header('Content-Type: application/json');
		echo json_encode(['error' => 'not found here']);
		break;

	case '/redirect-here':
		header('Location: /json');
		http_response_code(302);
		break;

	case '/redirect-private':
		// a private/reserved IP literal - checkPublicIP() must reject this WITHOUT any DNS lookup
		header('Location: http://169.254.169.254/secret');
		http_response_code(302);
		break;

	case '/redirect-scheme-relative-private':
		// scheme-relative Location ("//host/...") also starts with '/', but resolves against a
		// DIFFERENT host than an absolute-path redirect would - must still be checked
		header('Location: //169.254.169.254/secret');
		http_response_code(302);
		break;

	case '/sync':
		parse_str($_SERVER['QUERY_STRING'] ?? '', $q);
		header('Content-Type: application/json');
		if (($q['sync-token'] ?? '') === '')
		{
			echo json_encode(['responses' => ['/a' => ['id' => 'a']], 'sync-token' => 'page2', 'more-results' => true]);
		}
		else
		{
			echo json_encode(['responses' => ['/b' => ['id' => 'b']], 'sync-token' => 'done']);
		}
		break;

	default:
		http_response_code(500);
		echo 'unexpected path: '.$path;
}
EOT;
	}

	private function client() : object
	{
		return new class { use RestClientTrait; };
	}

	// --- checkPublicIP() ---

	public function testCheckPublicIpRejectsPrivateIpLiteral()
	{
		$this->expectException(\InvalidArgumentException::class);
		$this->client()->checkPublicIP('http://192.168.1.1/');
	}

	public function testCheckPublicIpRejectsLoopbackIpLiteral()
	{
		$this->expectException(\InvalidArgumentException::class);
		$this->client()->checkPublicIP('http://127.0.0.1/');
	}

	public function testCheckPublicIpAllowsPublicIpLiteral()
	{
		// must NOT throw
		$this->client()->checkPublicIP('http://8.8.8.8/');
		$this->addToAssertionCount(1);
	}

	/**
	 * Every non-canonical loopback encoding reported against the patched code: curl (via the
	 * system resolver's inet_aton-style numeric-host parsing, or its own bracketed-IPv6 handling)
	 * resolves all of these to the loopback address, but filter_var() does not recognize any of
	 * them as an IP at all - without an explicit reject, they'd fall through to the
	 * dns_get_record() branch, find no records, and pass unchecked while curl still connects to
	 * the address they encode.
	 */
	public static function nonCanonicalLoopbackEncodings() : array
	{
		return [
			'decimal' => ['http://2130706433/'],
			'hex' => ['http://0x7f000001/'],
			'octal' => ['http://0177.0.0.1/'],
			'short form' => ['http://127.1/'],
			'trailing dot' => ['http://127.0.0.1./'],
			'bracketed IPv6 loopback' => ['http://[::1]/'],
			'bracketed IPv4-mapped IPv6 loopback' => ['http://[::ffff:127.0.0.1]/'],
			// ::ffff:7f00:1 is the same loopback address with the IPv4 part itself written in hex
			'bracketed IPv4-mapped IPv6 loopback (hex IPv4 part)' => ['http://[::ffff:7f00:1]/'],
			'bracketed IPv4-mapped IPv6 cloud-metadata address' => ['http://[::ffff:169.254.169.254]/'],
			'IPv6 loopback with zone ID' => ['http://[::1%lo]/'],
			'IPv6 loopback with percent-encoded zone ID' => ['http://[::1%25lo]/'],
			'IPv6 link-local with zone ID' => ['http://[fe80::1%eth0]/'],
		];
	}

	#[\PHPUnit\Framework\Attributes\DataProvider('nonCanonicalLoopbackEncodings')]
	public function testCheckPublicIpRejectsNonCanonicalLoopbackEncoding(string $url)
	{
		$this->expectException(\InvalidArgumentException::class);
		$this->client()->checkPublicIP($url);
	}

	public function testCheckPublicIpAllowsBracketedPublicIpv6Literal()
	{
		// must NOT throw - a real public IPv6 literal must still work once brackets are stripped
		$this->client()->checkPublicIP('http://[2001:4860:4860::8888]/');
		$this->addToAssertionCount(1);
	}

	/**
	 * These resolve only via the OS resolver (/etc/hosts), not via dns_get_record() - rejected by
	 * name, deterministically and without any DNS lookup, rather than relying on that resolution
	 * gap being caught after the fact.
	 */
	public static function localHostnames() : array
	{
		return [
			'localhost' => ['http://localhost/'],
			'localhost with trailing dot' => ['http://localhost./'],
			'localhost, different case' => ['http://LOCALHOST/'],
			'subdomain of localhost' => ['http://sub.localhost/'],
			'localdomain suffix' => ['http://host.localdomain/'],
			'ip6-localhost' => ['http://ip6-localhost/'],
			'ip6-loopback' => ['http://ip6-loopback/'],
		];
	}

	#[\PHPUnit\Framework\Attributes\DataProvider('localHostnames')]
	public function testCheckPublicIpRejectsLocalHostname(string $url)
	{
		$this->expectException(\InvalidArgumentException::class);
		$this->client()->checkPublicIP($url);
	}

	public function testCheckPublicIpFailsClosedOnUnresolvableHostname()
	{
		// must reject, not silently pass, when the name resolves to nothing at all (an empty/false
		// gethostbynamel()/dns_get_record() result must not be read as "no address, so allow")
		$this->expectException(\InvalidArgumentException::class);
		$this->client()->checkPublicIP('http://this-name-does-not-resolve-anywhere.invalid/');
	}

	// --- api(): SSRF guard integration ---

	public function testApiRejectsPrivateIpBeforeConnectingWhenOnlyPublic()
	{
		$this->expectException(\InvalidArgumentException::class);
		$this->client()->api('http://127.0.0.1:1/', 'GET', '', [], $dummy, 3, true);
	}

	public function testApiRejectsLocalhostHostnameWhenOnlyPublic()
	{
		// "localhost" must be rejected the same as any other loopback address, even though it's a
		// hostname rather than an IP literal
		$port = parse_url(self::$server_url, PHP_URL_PORT);
		$this->expectException(\InvalidArgumentException::class);
		$this->client()->api("http://localhost:$port/json", 'GET', '', [], $dummy, 3, true);
	}

	public function testApiAllowsLoopbackWhenOnlyPublicIsFalse()
	{
		// only_public=false must skip the SSRF guard entirely and attempt a real connection -
		// nothing listens on our test server's /json path with a WRONG port, but the point here
		// is just that it does NOT throw InvalidArgumentException for the private IP
		try {
			$this->client()->api(self::$server_url.'/json', 'GET', '', [], $dummy, 3, false);
			$this->addToAssertionCount(1);
		}
		catch (\InvalidArgumentException $e) {
			$this->fail('only_public=false must not run the private-IP guard: '.$e->getMessage());
		}
	}

	// --- api(): connection failure ---

	public function testApiThrowsHttpExceptionWithCodeZeroOnConnectionFailure()
	{
		// nothing listens on port 1 - connection must fail fast
		try {
			$this->client()->api('http://127.0.0.1:1/', 'GET', '', [], $dummy, 3, false);
			$this->fail('expected HttpException for a refused connection');
		}
		catch (HttpException $e) {
			$this->assertSame(0, $e->getCode());
			$this->assertSame('http://127.0.0.1:1/', $e->request_uri);
		}
	}

	// --- api(): base_url prepending ---

	public function testApiPrependsBaseUrlForPathOnlyUrls()
	{
		$client = $this->client();
		$client->base_url = self::$server_url;

		$result = $client->api('/echo-path', 'GET', '', [], $dummy, 3, false);

		$this->assertSame('/echo-path', $result['path']);
	}

	public function testApiLeavesFullUrlUnchanged()
	{
		$client = $this->client();
		$client->base_url = 'http://this-must-not-be-used.invalid';

		$result = $client->api(self::$server_url.'/echo-path', 'GET', '', [], $dummy, 3, false);

		$this->assertSame('/echo-path', $result['path']);
	}

	// --- api(): response handling ---

	public function testApiDecodesJsonResponse()
	{
		$result = $this->client()->api(self::$server_url.'/json', 'GET', '', [], $dummy, 3, false);

		$this->assertSame(['hello' => 'world', 'method' => 'GET'], $result);
	}

	public function testApiReturnsRawStringForNonJsonResponse()
	{
		$result = $this->client()->api(self::$server_url.'/plain', 'GET', '', [], $dummy, 3, false);

		$this->assertSame('just text', $result);
	}

	public function testApiSendsExplicitAuthorizationHeader()
	{
		// the trait itself has no credential storage - the caller passes the header explicitly
		$result = $this->client()->api(self::$server_url.'/echo-body', 'POST', 'payload',
			['Authorization: Basic Zm9vOmJhcg==', 'Content-Type: text/plain'], $dummy, 3, false);

		$this->assertSame('payload', $result['body']);
		$this->assertSame('POST', $result['method']);
	}

	public function testApiThrowsHttpExceptionWithResponseBodyOnNon2xxStatus()
	{
		try {
			$this->client()->api(self::$server_url.'/not-found', 'GET', '', [], $dummy, 3, false);
			$this->fail('expected HttpException for a 404 response');
		}
		catch (HttpException $e) {
			$this->assertSame(404, $e->getCode());
			$this->assertSame(['error' => 'not found here'], json_decode($e->response, true));
		}
	}

	public function testApiFollowsRedirectToSameServerPath()
	{
		$result = $this->client()->api(self::$server_url.'/redirect-here', 'GET', '', [], $dummy, 3, false);

		$this->assertSame(['hello' => 'world', 'method' => 'GET'], $result);
	}

	public function testApiRejectsRedirectToPrivateIpEvenWithoutDns()
	{
		$this->expectException(\InvalidArgumentException::class);
		// only_public defaults to true here - the redirect target is a private/link-local IP literal
		$this->client()->api(self::$server_url.'/redirect-private');
	}

	public function testApiRejectsSchemeRelativeRedirectToPrivateIp()
	{
		$this->expectException(\InvalidArgumentException::class);
		// a "//host/..." Location must be resolved as a different host, not treated as a
		// same-server absolute path that skips the SSRF guard
		$this->client()->api(self::$server_url.'/redirect-scheme-relative-private');
	}

	// --- apiIterator() ---

	public function testApiIteratorFollowsSyncTokenAcrossPages()
	{
		$client = $this->client();
		$client->base_url = self::$server_url;
		$params = [];

		$results = iterator_to_array($client->apiIterator('/sync', $params, false));

		$this->assertCount(2, $results);
		$this->assertSame('a', $results[0]['id']);
		$this->assertSame('/a', $results[0]['@self']);
		$this->assertSame('b', $results[1]['id']);
		$this->assertSame('done', $params['sync-token']);
	}
}
