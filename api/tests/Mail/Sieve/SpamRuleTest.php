<?php
/**
 * EGroupware Api: the Sieve rule moving mail, which Stalwart classified as spam, into Junk
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Mail\Sieve;

use PHPUnit\Framework\TestCase;

/**
 * Stalwart does not see a user's rule as less important than its own spam verdict: a "fileinto", "redirect" or "discard" of
 * the user's script beats the Junk filing. The first rule tests the X-Spam-Score header (Stalwart adds X-Spam-Status only
 * after the user's script ran, and X-Spam-Flag was SpamTitan's).
 */
class SpamRuleTest extends TestCase
{
	private function connection(?string $text=null) : Connection
	{
		return new class(['text' => $text]) implements Connection
		{
			public array $extensions = ['vacation', 'fileinto', 'variables', 'imap4flags', 'envelope', 'editheader'];
			public ?string $text;
			public function __construct($params=[]) { $this->text = $params['text'] ?? null; }
			public function listScripts() { return [$this->text !== null ? ['mail'] : [], $this->text !== null ? 'mail' : null, []]; }
			public function getActive() { return $this->text !== null ? 'mail' : throw new \Exception('NO active script found'); }
			public function getScript($scriptname) { return $this->text; }
			public function installScript($scriptname, $script, $makeactive=false) { $this->text = $script; return true; }
			public function removeScript($scriptname) { $this->text = null; return true; }
			public function hasSpace($scriptname, $size) { return true; }
			public function getExtensions() { return $this->extensions; }
			public function hasExtension($extension) { return in_array($extension, $this->extensions); }
		};
	}

	protected function setUp() : void
	{
		$GLOBALS['egw_info'] = [
			'user' => ['account_lid' => 'test', 'domain' => '', 'preferences' => ['common' => ['dateformat' => 'Y-m-d']]],
			'apps' => ['mail' => ['version' => '26.1']],
			'server' => ['site_title' => 'EGroupware'],
		];
		$GLOBALS['default'] = (object)['vacation_days' => 3, 'vacation_text' => '', 'lib_dir' => '', 'script_date_format' => ''];
	}

	private function store(Connection $connection, array $rules) : void
	{
		$script = new Script('mail');
		$script->rules = $rules;
		$vac = null;
		$this->assertTrue($script->updateScript($connection, false, $vac, true));
	}

	private function rules(Connection $connection) : array
	{
		$script = new Script('mail');
		$this->assertTrue($script->retrieveRules($connection));
		return array_values($script->rules);
	}

	private function userRule(string $description, string $subject, string $folder, int $id) : array
	{
		return ['description' => $description, 'tabs' => 'action', 'anyof' => '0', 'from' => '', 'to' => '', 'subject' => $subject,
			'gthan' => '0', 'size' => '0', 'field' => '', 'comparator' => 'contains', 'field_val' => '', 'bodytransform' => '0',
			'field_bodytransform' => '', 'ctype' => '0', 'field_ctype_val' => '', 'action' => 'folder', 'continue' => false,
			'keep' => false, 'regexp' => false, 'tokenized' => false, 'ruleID' => $id, 'priority' => $id, 'status' => 'ENABLED',
			'action_arg' => $folder, 'action_flags' => '', 'flg' => 0];
	}

	private function oldRule(string $description=SpamRule::OLD_DESCRIPTION, string $status='ENABLED') : array
	{
		return ['description' => $description, 'tabs' => 'action', 'anyof' => '0', 'from' => '', 'to' => '', 'subject' => '',
			'gthan' => '0', 'size' => '0', 'field' => 'X-Spam-Flag', 'comparator' => 'contains', 'field_val' => 'YES',
			'bodytransform' => '0', 'field_bodytransform' => '', 'ctype' => '0', 'field_ctype_val' => '', 'action' => 'folder',
			'continue' => false, 'keep' => false, 'regexp' => false, 'tokenized' => false, 'ruleID' => 1, 'priority' => 1,
			'status' => $status, 'action_arg' => 'Junk', 'action_flags' => '\\\\Seen', 'flg' => 0, 'stop' => true];
	}

	public function testNewAccountGetsScriptWithSpamRule() : void
	{
		$conn = $this->connection();
		$this->assertTrue(SpamRule::install($conn));
		$this->assertStringContainsString('header :contains "X-Spam-Score" "spam,"', $conn->text);
		$this->assertStringContainsString('fileinto "Junk"', $conn->text);
		$this->assertStringContainsString('stop', $conn->text);
		$rules = $this->rules($conn);
		$this->assertCount(1, $rules);
		$this->assertSame(SpamRule::DESCRIPTION, $rules[0]['description']);
		$this->assertTrue(SpamRule::is($rules[0]));
	}

	public function testInstallIsIdempotent() : void
	{
		$conn = $this->connection();
		$this->assertTrue(SpamRule::install($conn));
		$text = $conn->text;
		$this->assertFalse(SpamRule::install($conn));
		$this->assertSame($text, $conn->text);
	}

	public function testRuleIsFirstRuleOfScriptWithoutOne() : void
	{
		$conn = $this->connection();
		$this->store($conn, [$this->userRule('Rechnung', 'Rechnung', 'Rechnung', 1)]);
		$this->assertTrue(SpamRule::install($conn));
		$rules = $this->rules($conn);
		$this->assertCount(2, $rules);
		$this->assertTrue(SpamRule::is($rules[0]), 'spam rule first');
		$this->assertSame('Rechnung', $rules[1]['description']);
		$this->assertNotSame($rules[0]['ruleID'], $rules[1]['ruleID']);
	}

	public function testSpamTitanRuleIsChangedInPlace() : void
	{
		$conn = $this->connection();
		$this->store($conn, [$this->oldRule(), $this->userRule('Rechnung', 'Rechnung', 'Rechnung', 2)]);
		$this->assertTrue(SpamRule::install($conn));
		$rules = $this->rules($conn);
		$this->assertCount(2, $rules, 'no second spam rule');
		$this->assertSame('X-Spam-Score', $rules[0]['field']);
		$this->assertSame('spam,', $rules[0]['field_val']);
		$this->assertSame(SpamRule::DESCRIPTION, $rules[0]['description']);
		$this->assertTrue(!empty($rules[0]['stop']));
		$this->assertStringNotContainsString('X-Spam-Flag', $conn->text);
	}

	public function testPositionAndDescriptionOfUserAreKept() : void
	{
		$conn = $this->connection();
		$this->store($conn, [$this->userRule('Rechnung', 'Rechnung', 'Rechnung', 2), $this->oldRule('My spam rule')]);
		$this->assertTrue(SpamRule::install($conn));
		$rules = $this->rules($conn);
		$this->assertCount(2, $rules);
		$this->assertSame('Rechnung', $rules[0]['description'], 'user moved a rule in front of the spam rule: kept');
		$this->assertSame('My spam rule', $rules[1]['description']);
		$this->assertSame('X-Spam-Score', $rules[1]['field']);
	}

	public function testDisabledRuleStaysDisabled() : void
	{
		$conn = $this->connection();
		$this->store($conn, [$this->oldRule(SpamRule::OLD_DESCRIPTION, 'DISABLED')]);
		$this->assertTrue(SpamRule::install($conn));
		$rules = $this->rules($conn);
		$this->assertCount(1, $rules, 'a disabled rule is a decision of the user, no second rule');
		$this->assertSame('DISABLED', $rules[0]['status']);
		$this->assertSame('X-Spam-Score', $rules[0]['field']);
	}

	public function testForeignScriptIsNotTouched() : void
	{
		$foreign = "require [\"fileinto\"];\nif header :contains \"subject\" \"x\" { fileinto \"X\"; }\n";
		$conn = $this->connection($foreign);
		$this->assertFalse(SpamRule::install($conn));
		$this->assertSame($foreign, $conn->text);
	}

	public function testForwardComesBehindTheSpamRuleWherever() : void
	{
		$conn = $this->connection();
		$this->store($conn, [$this->userRule('Rechnung', 'Rechnung', 'Rechnung', 2), SpamRule::RULE]);
		$this->assertTrue(Forward::set($conn, ['a@example.org']));
		$rules = $this->rules($conn);
		$this->assertCount(3, $rules);
		$this->assertTrue(SpamRule::is($rules[1]));
		$this->assertTrue(Forward::isForwardRule($rules[2]), 'forward directly behind the spam rule');
	}

	public function testForwardWithoutSpamRuleIsFirst() : void
	{
		$conn = $this->connection();
		$this->store($conn, [$this->userRule('Rechnung', 'Rechnung', 'Rechnung', 2)]);
		$this->assertTrue(Forward::set($conn, ['a@example.org']));
		$this->assertTrue(Forward::isForwardRule($this->rules($conn)[0]));
	}

	public function testNewAccountWithForward() : void
	{
		$conn = $this->connection();
		$this->assertTrue(SpamRule::install($conn));
		$this->assertTrue(Forward::set($conn, ['a@example.org']));
		$rules = $this->rules($conn);
		$this->assertTrue(SpamRule::is($rules[0]));
		$this->assertTrue(!empty($rules[0]['stop']));
		$this->assertTrue(Forward::isForwardRule($rules[1]));
	}

	public function testDescriptionsAreLocalizedButUserTextIsNot() : void
	{
		$this->assertSame('My own rule', SpamRule::localize('My own rule'));
		$this->assertSame('', SpamRule::localize(null));
		$this->assertStringContainsString('Spam verdict of Stalwart', SpamRule::localize(SpamRule::DESCRIPTION));
		$this->assertStringContainsString('Spam verdict of Stalwart', SpamRule::localize(SpamRule::OLD_DESCRIPTION), 'rule of SpamTitan is shown like the current one');
		$this->assertSame('My own rule', Forward::localize('My own rule'));
		$this->assertStringContainsString('a@example.org, b@example.org', Forward::localize(Forward::DESCRIPTION.'a@example.org, b@example.org'));
		$this->assertStringNotContainsString('Forward mail to a@', Forward::localize('Other rule'));
	}
}
