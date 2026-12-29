<?php
/**
 * EGroupware Api: forwards of the vacation dialog and the "forward to address" rule action rewrite the From header alike
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Mail\Sieve;

use PHPUnit\Framework\TestCase;

/**
 * Stalwart refuses a plain Sieve redirect of unauthenticated mail with a From in the account's own domain, but not if the
 * script replaced the From header before the redirect. The forwards of the vacation dialog used to be plain redirects,
 * only the rule action rewrote From. Both use Script::forwardActions() now.
 */
class ScriptForwardRewriteTest extends TestCase
{
	private function connection(array $extensions) : Connection
	{
		return new class($extensions) implements Connection
		{
			public function __construct(private $extensions=[]) {}
			public function listScripts() { return []; }
			public function getActive() { return null; }
			public function getScript($scriptname) { return ''; }
			public function installScript($scriptname, $script, $makeactive=false) { return true; }
			public function removeScript($scriptname) { return true; }
			public function hasSpace($scriptname, $size) { return true; }
			public function getExtensions() { return $this->extensions; }
			public function hasExtension($extension) { return in_array($extension, $this->extensions); }
		};
	}

	private const ALL = ['vacation', 'variables', 'regex', 'date', 'relational', 'envelope', 'editheader', 'imap4flags', 'body'];

	private function ruleScript(Connection $connection, string $to='a@example.org, b@example.org') : string
	{
		$script = new Script('rewrite-test');
		$script->rules = [['priority' => 1, 'status' => 'ENABLED', 'flg' => 0, 'action' => 'address', 'action_arg' => $to,
			'unconditional' => true, 'from' => '', 'field' => '', 'keep' => false]];
		$vac_rule = null;
		$script->updateScript($connection, false, $vac_rule, true);
		return $script->script;
	}

	private function vacationScript(Connection $connection, string $forwards='a@example.org, b@example.org') : string
	{
		$script = new Script('rewrite-test');
		$script->vacation = ['days' => 3, 'text' => 'I am away', 'addresses' => ['user@example.org'], 'status' => 'on',
			'forwards' => $forwards, 'modus' => 'store'];
		$vac_rule = null;
		$script->updateScript($connection, false, $vac_rule, true);
		return $script->script;
	}

	/**
	 * The commands from the first From rewrite to the restore of the DKIM-Signature
	 */
	private function forwardBlock(string $script) : string
	{
		$start = strpos($script, 'if header :matches "From" "*" { set "from_header"');
		$this->assertNotFalse($start, "no From rewrite found in script:\n$script");
		$end = strpos($script, 'addheader "DKIM-Signature" "${dkim_signature}";', $start);
		$this->assertNotFalse($end, "From/DKIM not restored in script:\n$script");

		return preg_replace('/\s+/', ' ', substr($script, $start, $end-$start));
	}

	public function testRuleActionRewritesFromBeforeRedirect() : void
	{
		$script = $this->ruleScript($this->connection(self::ALL));
		$this->assertLessThan(strpos($script, 'redirect "a@example.org"'), strpos($script, 'addheader "From" "\\"${from}\\" <${user_email}>"'));
		$this->assertLessThan(strpos($script, 'redirect "b@example.org"'), strpos($script, 'redirect "a@example.org"'));
		$this->assertLessThan(strpos($script, 'addheader "From" "${from_header}"'), strpos($script, 'redirect "b@example.org"'));
	}

	public function testVacationForwardRewritesFromBeforeRedirect() : void
	{
		$script = $this->vacationScript($this->connection(self::ALL));
		$this->assertStringContainsString('require["vacation"', $script);
		$this->assertStringContainsString('"editheader"', substr($script, 0, strpos($script, ';')),
			'editheader has to be required, if the vacation forward edits headers:'."\n$script");
		$this->assertStringContainsString('"envelope"', substr($script, 0, strpos($script, ';')));
		$this->assertStringContainsString('deleteheader "from";', $script);
		$this->assertLessThan(strpos($script, 'redirect "a@example.org"'), strpos($script, 'addheader "From" "\\"${from}\\" <${user_email}>"'));
		$this->assertLessThan(strpos($script, 'addheader "From" "${from_header}"'), strpos($script, 'redirect "b@example.org"'));
	}

	public function testVacationAndRuleForwardsAreIdentical() : void
	{
		$connection = $this->connection(self::ALL);
		$this->assertSame($this->forwardBlock($this->ruleScript($connection)), $this->forwardBlock($this->vacationScript($connection)));
	}

	public function testWithoutEditheaderBothArePlainRedirects() : void
	{
		$connection = $this->connection(['vacation', 'variables', 'envelope']);
		foreach ([$this->ruleScript($connection), $this->vacationScript($connection)] as $script)
		{
			$this->assertStringContainsString('redirect "a@example.org";', $script);
			$this->assertStringNotContainsString('deleteheader', $script);
			$this->assertStringNotContainsString('editheader', $script);
		}
	}

	public function testVacationWithoutForwardsDoesNotRequireEditheader() : void
	{
		$script = $this->vacationScript($this->connection(self::ALL), '');
		$this->assertStringNotContainsString('editheader', $script);
		$this->assertStringNotContainsString('redirect', $script);
	}
}
