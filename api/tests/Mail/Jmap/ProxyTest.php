<?php
/**
 * EGroupware Api: Mail\Jmap\Proxy's pure session-rewrite and URL-template-substitution logic
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api\Mail\Jmap\Proxy;
use PHPUnit\Framework\TestCase;

/**
 * Proxy::rewriteSession()/substituteTemplate() are the only pure (no live JMAP connection) logic
 * in this class - see that class' own docblock for why the rest (session()/dispatch()/
 * download()/upload() themselves) is deliberately left to manual/live verification instead, same
 * reasoning as ProfileHandlerPushAvailableTest.php's own docblock.
 */
class ProxyTest extends TestCase
{
	private function callRewriteSession(array $real, string $url, string $accountId) : array
	{
		$method = new ReflectionMethod(Proxy::class, 'rewriteSession');
		$method->setAccessible(true);
		return $method->invoke(null, $real, $url, $accountId);
	}

	private function callSubstituteTemplate(string $template, array $values) : string
	{
		$method = new ReflectionMethod(Proxy::class, 'substituteTemplate');
		$method->setAccessible(true);
		return $method->invoke(null, $template, $values);
	}

	public function testRewriteSessionPointsUrlsAtOurProxyAndDropsEventSourceAndWebsocket()
	{
		$real = [
			'capabilities' => [
				'urn:ietf:params:jmap:core' => [],
				'urn:ietf:params:jmap:websocket' => [],
			],
			'accounts' => ['u1' => ['name' => 'someone@example.com']],
			'primaryAccounts' => ['urn:ietf:params:jmap:mail' => 'u1'],
			'username' => 'someone@example.com',
			'apiUrl' => 'https://stalwart.example.org/jmap/',
			'downloadUrl' => 'https://stalwart.example.org/jmap/download/{accountId}/{blobId}/{name}?accept={type}',
			'uploadUrl' => 'https://stalwart.example.org/jmap/upload/{accountId}/',
			'eventSourceUrl' => 'https://stalwart.example.org/jmap/eventsource/',
			'state' => '1',
		];

		$rewritten = $this->callRewriteSession($real, 'https://egw.example.org/mail/jmap.php', '42');

		$this->assertSame('https://egw.example.org/mail/jmap.php?accountId=42', $rewritten['apiUrl']);
		$this->assertStringContainsString('download=1', $rewritten['downloadUrl']);
		$this->assertStringContainsString('accountId=42', $rewritten['downloadUrl']);
		$this->assertStringContainsString('jmapAccountId={accountId}', $rewritten['downloadUrl']);
		$this->assertStringContainsString('blobId={blobId}', $rewritten['downloadUrl']);
		$this->assertStringContainsString('upload=1', $rewritten['uploadUrl']);
		$this->assertStringContainsString('jmapAccountId={accountId}', $rewritten['uploadUrl']);
		$this->assertArrayNotHasKey('eventSourceUrl', $rewritten);
		$this->assertArrayNotHasKey('urn:ietf:params:jmap:websocket', $rewritten['capabilities']);
		$this->assertArrayHasKey('urn:ietf:params:jmap:core', $rewritten['capabilities']);
		// everything else passed through byte-identical
		$this->assertSame($real['accounts'], $rewritten['accounts']);
		$this->assertSame($real['primaryAccounts'], $rewritten['primaryAccounts']);
		$this->assertSame($real['username'], $rewritten['username']);
		$this->assertSame($real['state'], $rewritten['state']);
	}

	public function testRewriteSessionSurvivesMissingCapabilitiesOrEventSourceUrl()
	{
		$rewritten = $this->callRewriteSession([], 'https://egw.example.org/mail/jmap.php', '42');

		$this->assertSame('https://egw.example.org/mail/jmap.php?accountId=42', $rewritten['apiUrl']);
		$this->assertArrayNotHasKey('eventSourceUrl', $rewritten);
	}

	public function testSubstituteTemplateUrlEncodesEachValue()
	{
		$url = $this->callSubstituteTemplate(
			'https://stalwart.example.org/jmap/download/{accountId}/{blobId}/{name}?accept={type}',
			['accountId' => 'u 1', 'blobId' => 'b/1', 'type' => 'text/plain', 'name' => 'a b.txt']
		);

		$this->assertSame(
			'https://stalwart.example.org/jmap/download/u%201/b%2F1/a%20b.txt?accept=text%2Fplain',
			$url
		);
	}

	public function testSubstituteTemplateLeavesUnknownPlaceholdersUntouched()
	{
		$url = $this->callSubstituteTemplate('https://x/{accountId}', ['other' => 'value']);

		$this->assertSame('https://x/{accountId}', $url);
	}
}
