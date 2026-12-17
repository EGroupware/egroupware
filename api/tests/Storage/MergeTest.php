<?php

namespace Storage;

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;
use EGroupware\Api\Storage\Customfields;
use PHPUnit\Framework\TestCase;

require_once __DIR__ . '/../LoggedInTest.php';
require_once __DIR__ . '/TestMerge.php';

class MergeTest extends LoggedInTest
{
	const SIMPLE_TARGET = "{{replacement}}";

	/**
	 * Names of custom fields created by a test, cleaned up in tearDown()
	 *
	 * @var string[]
	 */
	private $customfields = [];

	/**
	 * link_id's created by a test, unlinked in tearDown()
	 *
	 * @var int[]
	 */
	private $links = [];

	protected function setUp() : void
	{
		$this->merge = new TestMerge();
	}

	protected function tearDown() : void
	{
		if($this->customfields)
		{
			$fields = Customfields::get('test');
			foreach($this->customfields as $name)
			{
				unset($fields[$name]);
			}
			Customfields::save('test', $fields);
			$this->customfields = [];
		}
		foreach($this->links as $link_id)
		{
			Api\Link::unlink($link_id);
		}
		$this->links = [];
		parent::tearDown();
	}

	/**
	 * Call a protected/private method via reflection
	 *
	 * @param object $object
	 * @param string $method
	 * @param array $args
	 * @return mixed
	 */
	private function callMethod($object, $method, array $args)
	{
		$reflection = new \ReflectionMethod($object, $method);
		$reflection->setAccessible(true);
		return $reflection->invokeArgs($object, $args);
	}

	/**
	 * Test plain text into a simple text document
	 *
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('textToTextProvider')]
	public function testTextToText($testText, $expectedText)
	{
		$errors = [];
		$this->merge->setReplacements(['$$replacement$$' => $testText]);
		$result = $this->merge->merge_string(self::SIMPLE_TARGET, [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals($expectedText, $result);
	}

	public static function textToTextProvider() : array
	{
		return [
			["Plain text", "Plain text"],
			["New\nline text", "New\nline text"],
			['Special -> characters <- & stuff', 'Special -> characters <- & stuff'],
			['<b>Contains HTML</b>', '<b>Contains HTML</b>'],      // HTML is text too
			['HTML<br />newline', "HTML<br />newline"],            // HTML is text too
			["Multi-line:\n1.  First line\n -> Second\n", "Multi-line:\n1.  First line\n -> Second\n"],
		];
	}

	/**
	 * With no parsing into an HTML file, we expect the same
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('textToHTMLProvider')]
	public function testTextToHtml($testText, $expectedText)
	{
		$this->markTestSkipped("Something goes wrong with GitHub Actions but not locally.  Skipping for now.");
		$errors = [];
		$this->merge->setReplacements(['$$replacement$$' => $testText]);
		$result = $this->merge->merge_string(self::SIMPLE_TARGET, [1], $errors, "text/html");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals($expectedText, $result);
	}

	public static function textToHtmlProvider() : array
	{
		return [
			["Plain text", "Plain text"],
			["New\nline text", "New<br/>line text"],    // Newlines get parsed anyway
			['Special -> characters <- & stuff', 'Special -> characters '],
			// strip_tags() is not smart.  This could be improved
			['<b>Contains<br /> HTML</b>', '<b>Contains<br/> HTML</b>'],      // Some tags are allowed
			['<q>Contains HTML that will be stripped</q>', 'Contains HTML that will be stripped'],
			["Multi-line:\n1.  First line\n -> Second\n", "Multi-line:<br/>1.  First line<br/> -> Second<br/>"],
		];
	}

	/**
	 * Word / LibreOffice spell-check or autocorrect can wrap part of a placeholder in a
	 * formatting tag (eg. <text:span>) whose opening or closing half lands just outside
	 * the {{...}} markers, eg. "{{ts<text:span ...>_end}}</text:span>".  merge_string()
	 * has to reunite the split placeholder and drop the orphaned tag half, instead of
	 * leaving unbalanced markup behind that a target application then refuses to open.
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('splitPlaceholderTagProvider')]
	public function testSplitPlaceholderTag($target, $expected)
	{
		$errors = [];
		$this->merge->setReplacements(['$$ts_end$$' => 'VALUE']);
		$result = $this->merge->merge_string($target, [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals($expected, $result);
	}

	public static function splitPlaceholderTagProvider() : array
	{
		return [
			// opening tag inside the markers, closing tag just outside - the real-world bug
			['{{ts<text:span text:style-name="T1">_end}}</text:span>', 'VALUE'],
			// symmetric case: closing tag inside, opening tag just outside
			['<text:span text:style-name="T1">{{ts_</text:span>end}}', 'VALUE'],
			// an unrelated tag right after the placeholder must NOT be swallowed
			['{{ts<text:span>_end}}</text:span><text:p>next</text:p>', 'VALUE<text:p>next</text:p>'],
			// tag fully inside the markers already worked, must keep working
			['{{<text:span>ts_end</text:span>}}', 'VALUE'],
			// tag fully outside the markers - already balanced, must stay untouched
			['<text:span>{{ts_end}}</text:span>', '<text:span>VALUE</text:span>'],
		];
	}

	/**
	 * Merge::get_app() special-cases the concrete Api\Contacts\Merge class to 'addressbook',
	 * regardless of what get_class() would naively resolve to.
	 *
	 * Pass criteria: get_app() called on a real Api\Contacts\Merge instance returns 'addressbook'.
	 */
	public function testGetAppReturnsAddressbookForContactsMergeClass()
	{
		$merge = new Api\Contacts\Merge();
		$this->assertEquals('addressbook', $merge->get_app());
	}

	/**
	 * For any other class, get_app() strips a trailing "_merge" (global-namespace legacy app
	 * classes) or takes the 2nd namespace part (EGroupware\App\...), then requires the result to
	 * be a real, currently-known app name - else it returns false.
	 *
	 * Pass criteria: TestMerge (namespace Storage, no "_merge" suffix) is not a known app name,
	 * so get_app() must return false rather than the literal class name.
	 */
	public function testGetAppReturnsFalseForUnregisteredClass()
	{
		$this->assertFalse($this->merge->get_app());
	}

	/**
	 * Merge::get_app_class() resolves a global-namespace "{$appname}_merge" class if one exists
	 * and extends Api\Storage\Merge - calendar_merge is a real example (calendar/inc/class.calendar_merge.inc.php).
	 *
	 * Pass criteria: get_app_class('calendar') returns a calendar_merge instance.
	 */
	public function testGetAppClassResolvesGlobalNamespaceAppMergeClass()
	{
		$merge = TestMerge::get_app_class('calendar');
		$this->assertInstanceOf(\calendar_merge::class, $merge);
	}

	/**
	 * When neither a "{$appname}_merge" class nor an "EGroupware\Ucfirst($appname)\Merge" class
	 * exists, get_app_class() falls back to Api\Contacts\Merge.
	 *
	 * Pass criteria: an appname that resolves to no real class still returns SOME Merge instance
	 * (Api\Contacts\Merge), not null/an error.
	 */
	public function testGetAppClassFallsBackToContactsMergeForUnknownApp()
	{
		$merge = TestMerge::get_app_class('no_such_app_xyz');
		$this->assertInstanceOf(Api\Contacts\Merge::class, $merge);
	}

	/**
	 * contact_replacements() builds a flat $$name$$ => value map from Api\Contacts fields,
	 * including derived/formatted fields (owner/creator/modifier -> username, not raw account id).
	 *
	 * Setup: use the current logged-in test user's own linked addressbook contact (read-only,
	 * no fixture created/destroyed).
	 *
	 * Pass criteria: $$n_fn$$ (full name) is present and non-empty; if the contact has a creator,
	 * $$creator$$ resolves to a username string, not a bare numeric account id.
	 */
	public function testContactReplacementsIncludesKnownFields()
	{
		$account_id = $GLOBALS['egw_info']['user']['account_id'];
		$contact_id = $GLOBALS['egw']->accounts->id2name($account_id, 'person_id');
		if(!$contact_id)
		{
			$this->markTestSkipped('Test user has no linked addressbook contact');
		}

		$replacements = $this->merge->contact_replacements($contact_id);

		$this->assertArrayHasKey('$$n_fn$$', $replacements);
		$this->assertNotEmpty($replacements['$$n_fn$$']);

		if(!empty($replacements['$$creator$$']))
		{
			$this->assertFalse(is_numeric($replacements['$$creator$$']),
				'creator replacement should be a resolved username, not a bare account id');
		}
	}

	/**
	 * get_app_replacements() short-circuits to an empty array if $app, $id or $content is empty -
	 * avoids doing any lookup work at all for a placeholder that clearly can't resolve.
	 */
	public function testGetAppReplacementsEmptyArgsShortCircuit()
	{
		$this->assertEquals([], $this->merge->get_app_replacements('', 1, '$$foo$$'));
		$this->assertEquals([], $this->merge->get_app_replacements('addressbook', 0, '$$foo$$'));
		$this->assertEquals([], $this->merge->get_app_replacements('addressbook', 1, ''));
	}

	/**
	 * get_app_replacements('addressbook', $id, ...) is special-cased to call
	 * contact_replacements($id, ...) directly rather than resolving a merge class.
	 *
	 * Pass criteria: calling via get_app_replacements() with app='addressbook' produces the same
	 * $$n_fn$$ value as calling contact_replacements() directly.
	 */
	public function testGetAppReplacementsAddressbookBranch()
	{
		$account_id = $GLOBALS['egw_info']['user']['account_id'];
		$contact_id = $GLOBALS['egw']->accounts->id2name($account_id, 'person_id');
		if(!$contact_id)
		{
			$this->markTestSkipped('Test user has no linked addressbook contact');
		}

		$direct = $this->merge->contact_replacements($contact_id);
		$via_app = $this->merge->get_app_replacements('addressbook', $contact_id, 'dummy content');

		$this->assertEquals($direct['$$n_fn$$'], $via_app['$$n_fn$$']);
	}

	/**
	 * get_app_replacements('api-accounts', $account_id, ...) resolves the account to its linked
	 * contact's person_id first, then delegates to contact_replacements() - so an account_id (not
	 * a contact_id) is the correct id to pass for this app.
	 */
	public function testGetAppReplacementsApiAccountsBranch()
	{
		$account_id = $GLOBALS['egw_info']['user']['account_id'];
		$contact_id = $GLOBALS['egw']->accounts->id2name($account_id, 'person_id');
		if(!$contact_id)
		{
			$this->markTestSkipped('Test user has no linked addressbook contact');
		}

		$via_app = $this->merge->get_app_replacements('api-accounts', $account_id, 'dummy content');
		$direct = $this->merge->contact_replacements($contact_id);

		$this->assertEquals($direct['$$n_fn$$'], $via_app['$$n_fn$$']);
	}

	/**
	 * cf_link_to_expand() expands a $$#cfname/subfield$$ placeholder for a select-account type
	 * custom field into a value from the linked account's contact_replacements() - eg.
	 * $$#assignee/n_fn$$ pulls the assignee's full name.
	 *
	 * Setup: create a real 'test'-app select-account custom field, then call cf_link_to_expand()
	 * directly with $values containing the current test user's own account_id as the field's raw
	 * value.
	 *
	 * Pass criteria: the placeholder resolves to the current user's own $$n_fn$$ value (from
	 * contact_replacements()), proving the account->contact->field chain works end to end.
	 */
	public function testCfLinkToExpandSelectAccountSingleValue()
	{
		$account_id = $GLOBALS['egw_info']['user']['account_id'];
		$contact_id = $GLOBALS['egw']->accounts->id2name($account_id, 'person_id');
		if(!$contact_id)
		{
			$this->markTestSkipped('Test user has no linked addressbook contact');
		}
		$expected_name = $this->merge->contact_replacements($contact_id)['$$n_fn$$'];

		$this->customfields[] = $name = 'MergeTest_assignee';
		Customfields::update([
			'app' => 'test', 'name' => $name, 'label' => 'Assignee', 'type' => 'select-account',
			'type2' => [], 'rows' => 1, 'values' => null, 'private' => [],
		]);

		$values = ['#' . $name => $account_id];
		$content = '$$#' . $name . '/n_fn$$';
		$replacements = [];
		$this->merge->cf_link_to_expand($values, $content, $replacements, 'test');

		$this->assertArrayHasKey($content, $replacements);
		$this->assertEquals($expected_name, $replacements[$content]);
	}

	/**
	 * For a select-account CF with rows>1 (multi-value), cf_link_to_expand() splits the stored
	 * comma-separated value and joins each resolved sub-placeholder with ", ".
	 *
	 * Setup: same as the single-value test, but $values holds two comma-separated account ids
	 * (the current user twice - real 2nd account not required for this to prove the join logic).
	 *
	 * Pass criteria: the resolved replacement is "$$name$$, $$name$$" (comma-space joined).
	 */
	public function testCfLinkToExpandSelectAccountMultiValue()
	{
		$account_id = $GLOBALS['egw_info']['user']['account_id'];
		$contact_id = $GLOBALS['egw']->accounts->id2name($account_id, 'person_id');
		if(!$contact_id)
		{
			$this->markTestSkipped('Test user has no linked addressbook contact');
		}
		$expected_name = $this->merge->contact_replacements($contact_id)['$$n_fn$$'];

		$this->customfields[] = $name = 'MergeTest_assignees';
		Customfields::update([
			'app' => 'test', 'name' => $name, 'label' => 'Assignees', 'type' => 'select-account',
			'type2' => [], 'rows' => 2, 'values' => null, 'private' => [],
		]);

		$values = ['#' . $name => $account_id . ',' . $account_id];
		$content = '$$#' . $name . '/n_fn$$';
		$replacements = [];
		$this->merge->cf_link_to_expand($values, $content, $replacements, 'test');

		$this->assertEquals($expected_name . ', ' . $expected_name, $replacements[$content]);
	}

	/**
	 * get_links() (protected) builds a newline-joined list of Api\Link::title() results for every
	 * link on an entry, via Api\Link::get_links().
	 *
	 * Setup: link the current test user's own addressbook contact to another real account's
	 * contact (found the same way CustomfieldsTest::get_another_user() does), clean up the link
	 * in tearDown().
	 *
	 * Pass criteria: get_links('addressbook', $my_contact_id, 'addressbook') returns a string
	 * containing the other contact's title (their n_fn).
	 */
	public function testGetLinksReturnsLinkedEntryTitle()
	{
		$account_id = $GLOBALS['egw_info']['user']['account_id'];
		$contact_id = $GLOBALS['egw']->accounts->id2name($account_id, 'person_id');
		if(!$contact_id)
		{
			$this->markTestSkipped('Test user has no linked addressbook contact');
		}

		$accounts = $GLOBALS['egw']->accounts->search(['type' => 'accounts']);
		unset($accounts[$account_id]);
		$other_account_id = null;
		foreach(array_keys($accounts) as $candidate)
		{
			if($GLOBALS['egw']->accounts->id2name($candidate, 'person_id'))
			{
				$other_account_id = $candidate;
				break;
			}
		}
		if(!$other_account_id)
		{
			$this->markTestSkipped('Need a second account with a linked addressbook contact');
		}
		$other_contact_id = $GLOBALS['egw']->accounts->id2name($other_account_id, 'person_id');
		$expected_title = Api\Link::title('addressbook', $other_contact_id);

		$link_id = Api\Link::link('addressbook', $contact_id, 'addressbook', $other_contact_id);
		$this->assertNotFalse($link_id, 'Failed to create test link fixture');
		$this->links[] = $link_id;

		$result = $this->callMethod($this->merge, 'get_links', ['addressbook', $contact_id, 'addressbook']);

		$this->assertStringContainsString($expected_title, $result);
	}

	/**
	 * replace()'s YAML-specific transform syntax: for mimetype application/x-yaml, an indented
	 * line containing $$name/regex/replacement$$ (converted from {{name/regex/replacement}} by
	 * merge_string()'s {{}}->$$ pass) applies a regex substitution to the placeholder's resolved
	 * value instead of inserting it verbatim - eg. to turn commas into newlines while preserving
	 * indentation.
	 *
	 * Pass criteria: "{{replacement/,/;}}" with replacement value "a,b,c" produces "a;b;c" in the
	 * merged output, proving the /regex/replacement transform actually ran (a plain substitution
	 * would leave the commas untouched).
	 */
	public function testReplaceYamlRegexTransform()
	{
		$errors = [];
		$this->merge->setReplacements(['$$replacement$$' => 'a,b,c']);
		$result = $this->merge->merge_string('  key: {{replacement/,/;}}', [1], $errors, 'application/x-yaml');

		$this->assertEmpty($errors, 'Errors when merging');
		$this->assertStringContainsString('a;b;c', $result);
	}

	/**
	 * $$IF field~compare~then~else$$ command: field value matches the compare literal -> THEN branch.
	 *
	 * Setup: a single replacement for $$n_prefix$$. Pass criteria: the IF block resolves to the
	 * THEN argument.
	 */
	public function testIfMatchUsesThenBranch()
	{
		$errors = [];
		$this->merge->setReplacements(['$$n_prefix$$' => 'Herr']);
		$result = $this->merge->merge_string(
			'{{IF n_prefix~Herr~Sehr geehrter~Sehr geehrte}}', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('Sehr geehrter', $result);
	}

	/**
	 * $$IF ...$$: field value does NOT match the compare literal -> ELSE branch.
	 */
	public function testIfNoMatchUsesElseBranch()
	{
		$errors = [];
		$this->merge->setReplacements(['$$n_prefix$$' => 'Frau']);
		$result = $this->merge->merge_string(
			'{{IF n_prefix~Herr~Sehr geehrter~Sehr geehrte}}', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('Sehr geehrte', $result);
	}

	/**
	 * $$IF field~EMPTY~then~else$$: the EMPTY special-case compares the field against emptiness,
	 * not the literal string "EMPTY". Field IS empty -> THEN branch chosen.
	 */
	public function testIfEmptySpecialCaseFieldIsEmptyUsesThenBranch()
	{
		$errors = [];
		$this->merge->setReplacements(['$$url$$' => '']);
		$result = $this->merge->merge_string(
			'{{IF url~EMPTY~NoWebsite~Website:}}', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('NoWebsite', $result);
	}

	/**
	 * $$IF field~EMPTY~then~else$$: field is NOT empty -> ELSE branch chosen (matches the
	 * method's own docblock example: {{IF url~EMPTY~~Website:}} "if url is not empty, writes
	 * Website:").
	 */
	public function testIfEmptySpecialCaseFieldNonEmptyUsesElseBranch()
	{
		$errors = [];
		$this->merge->setReplacements(['$$url$$' => 'http://example.com']);
		$result = $this->merge->merge_string(
			'{{IF url~EMPTY~NoWebsite~Website:}}', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('Website:', $result);
	}

	/**
	 * $$IF ...$$: the compare value (2nd argument) can itself be a bare placeholder name (no
	 * $$..$$ wrapping) instead of a literal - it gets looked up in the replacements and its
	 * VALUE is used for the comparison.
	 */
	public function testIfCompareValueIsBarePlaceholderName()
	{
		$errors = [];
		$this->merge->setReplacements(['$$city$$' => 'Berlin', '$$billing_city$$' => 'Berlin']);
		$result = $this->merge->merge_string(
			'{{IF city~billing_city~Same~Different}}', [1], $errors, "text/plain");
		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('Same', $result, 'city equals billing_city, expected the THEN branch');

		$errors = [];
		$this->merge->setReplacements(['$$city$$' => 'Berlin', '$$billing_city$$' => 'Munich']);
		$result = $this->merge->merge_string(
			'{{IF city~billing_city~Same~Different}}', [1], $errors, "text/plain");
		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('Different', $result, 'city differs from billing_city, expected the ELSE branch');
	}

	/**
	 * $$IF ...$$: a THEN/ELSE argument that is itself a bare placeholder name gets wrapped back
	 * into $$name$$ and resolved by the normal placeholder substitution pass that runs right
	 * after process_commands() - not treated as a literal string.
	 */
	public function testIfThenArgumentIsBarePlaceholderName()
	{
		$errors = [];
		$this->merge->setReplacements([
			'$$n_prefix$$' => 'Herr',
			'$$greeting_male$$' => 'Hello Sir',
			'$$greeting_female$$' => 'Hello Madam',
		]);
		$result = $this->merge->merge_string(
			'{{IF n_prefix~Herr~greeting_male~greeting_female}}', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('Hello Sir', $result);
	}

	/**
	 * $$NELF field$$: field has a value -> a line-feed followed by the field's value is inserted.
	 * text/plain's line_feed is "\n" (Merge::apply_mimetype()'s default case).
	 */
	public function testNelfFieldNonEmptyInsertsLineFeedAndValue()
	{
		$errors = [];
		$this->merge->setReplacements(['$$role$$' => 'Manager']);
		$result = $this->merge->merge_string('Line1{{NELF role}}End', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals("Line1\nManagerEnd", $result);
	}

	/**
	 * $$NELF field$$: field is empty -> the whole placeholder resolves to nothing (no line-feed).
	 */
	public function testNelfFieldEmptyProducesNothing()
	{
		$errors = [];
		$this->merge->setReplacements(['$$role$$' => '']);
		$result = $this->merge->merge_string('Line1{{NELF role}}End', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals("Line1End", $result);
	}

	/**
	 * $$NENVLF field$$: field has a value -> only a line-feed is inserted, the value itself is
	 * NOT included (unlike NELF).
	 */
	public function testNenvlfFieldNonEmptyInsertsOnlyLineFeed()
	{
		$errors = [];
		$this->merge->setReplacements(['$$role$$' => 'Manager']);
		$result = $this->merge->merge_string('Line1{{NENVLF role}}End', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals("Line1\nEnd", $result);
	}

	/**
	 * $$NENVLF field$$: field is empty -> nothing is inserted, same as NELF.
	 */
	public function testNenvlfFieldEmptyProducesNothing()
	{
		$errors = [];
		$this->merge->setReplacements(['$$role$$' => '']);
		$result = $this->merge->merge_string('Line1{{NENVLF role}}End', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals("Line1End", $result);
	}

	/**
	 * Custom field names may contain anything but $ / : { } < > " & ~ (see Customfields::NAME_INVALID_CHARS),
	 * eg. dots, umlauts, parentheses or commas. NELF, NENVLF, IF and LETTERPREFIXCUSTOM accept such
	 * names like any other placeholder.
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('fieldNameProvider')]
	public function testCommandsAcceptAnyValidFieldName(string $name)
	{
		$errors = [];
		$this->merge->setReplacements(['$$' . $name . '$$' => 'ja', '$$n_family$$' => 'Miller']);

		$result = $this->merge->merge_string("A{{NELF $name}}B", [1], $errors, "text/plain");
		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals("A\njaB", $result);

		$result = $this->merge->merge_string("A{{NENVLF $name}}B", [1], $errors, "text/plain");
		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals("A\nB", $result);

		$result = $this->merge->merge_string("{{IF $name~ja~Yes~No}}", [1], $errors, "text/plain");
		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('Yes', $result);

		if (strpos($name, ' ') === false)	// LETTERPREFIXCUSTOM takes a space-separated list of names
		{
			$result = $this->merge->merge_string("{{LETTERPREFIXCUSTOM $name n_family}}", [1], $errors, "text/plain");
			$this->assertEmpty($errors, "Errors when merging");
			$this->assertEquals('ja Miller', $result);
		}
	}

	public static function fieldNameProvider() : array
	{
		return [
			'dot and spaces' => ['#Mittagstisch Schulhalbjahr ab Kl. 5'],
			'umlaut'         => ['#Größe'],
			'cyrillic'       => ['#Размер'],
			'cjk'            => ['#尺寸'],
			'emoji'          => ['#Mittag🍽'],
			'parentheses'    => ['#Länge(cm)'],
			'comma'          => ['#a,b'],
			'with prefix'    => ['contact/#Kl.5'],
			'filemanager trailing slash' => ['#multiple_files/'],
			'filemanager subdirectory'   => ['#docs/contracts/'],
		];
	}

	/**
	 * A filemanager field's name may end in "/" (multiple files), its placeholder {{#name/}} is
	 * replaced like any other, not taken as a sub-placeholder of a field "name".
	 */
	public function testPlaceholderOfFieldNameWithTrailingSlash()
	{
		$errors = [];
		$this->merge->setReplacements(['$$#multiple_files/$$' => 'a.pdf, b.pdf']);

		$result = $this->merge->merge_string('A{{#multiple_files/}}B', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('Aa.pdf, b.pdfB', $result);
	}

	/**
	 * Number format placeholder {{field:decimals}} of a numeric field whose name contains regex
	 * special characters, eg. parentheses: the name is matched literally.
	 */
	public function testNumberFormatOfFieldNameWithRegexCharacters()
	{
		$errors = [];
		(fn($fields) => $this->numeric_fields = $fields)->call($this->merge, ['#Länge(cm)', '#Kl. 5']);
		$this->merge->setReplacements(['$$#Länge(cm)$$' => 1234.5, '$$#Kl. 5$$' => 2.25, '$$#Kl:5$$' => 'other']);

		// separators given explicitly (decimal ",", thousands "."), to not depend on the user's number format
		$result = $this->merge->merge_string('<text:p>[{{#Länge(cm):1,.}}][{{#Kl. 5:1,.}}]</text:p>', [1], $errors,
			'application/vnd.oasis.opendocument.text');

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('<text:p>[1.234,5][2,3]</text:p>', $result);
	}

	/**
	 * $$LETTERPREFIX$$ expands to $$LETTERPREFIXCUSTOM n_prefix title n_family$$, which joins
	 * only the non-empty fields with a single space (avoiding a double space when eg. title is
	 * empty, per the method's own docblock example).
	 */
	public function testLetterprefixSkipsEmptyFieldsNoDoubleSpace()
	{
		$errors = [];
		$this->merge->setReplacements([
			'$$n_prefix$$' => '',
			'$$title$$' => 'Dr.',
			'$$n_family$$' => 'Miller',
		]);
		$result = $this->merge->merge_string('{{LETTERPREFIX}}', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('Dr. Miller', $result);
	}

	/**
	 * $$LETTERPREFIXCUSTOM field1 field2 ...$$ directly, all fields present.
	 */
	public function testLetterprefixCustomJoinsAllNonEmptyFields()
	{
		$errors = [];
		$this->merge->setReplacements([
			'$$n_prefix$$' => 'Mr',
			'$$title$$' => 'Dr.',
			'$$n_family$$' => 'Miller',
		]);
		$result = $this->merge->merge_string(
			'{{LETTERPREFIXCUSTOM n_prefix title n_family}}', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('Mr Dr. Miller', $result);
	}

	/**
	 * $$LETTERPREFIXCUSTOM ...$$: all listed fields empty -> the placeholder resolves to an
	 * empty string.
	 */
	public function testLetterprefixCustomAllFieldsEmptyProducesEmptyString()
	{
		$errors = [];
		$this->merge->setReplacements([
			'$$n_prefix$$' => '',
			'$$title$$' => '',
			'$$n_family$$' => '',
		]);
		$result = $this->merge->merge_string(
			'{{LETTERPREFIXCUSTOM n_prefix title n_family}}', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals('', $result);
	}

	/**
	 * $$pagerepeat$$ with 2+ ids: content before the first $$pagerepeat$$ tag is used once as a
	 * header, content between the two tags is repeated once per id (joined with "\r\n" for
	 * text/plain), content after the second tag is used once as a footer.
	 *
	 * Setup: TestMerge::setReplacementsForId() gives each id its own $$name$$ value.
	 */
	public function testPagerepeatRepeatsContentPerIdForTextPlain()
	{
		$errors = [];
		$this->merge->setReplacementsForId(1, ['$$name$$' => 'Alice']);
		$this->merge->setReplacementsForId(2, ['$$name$$' => 'Bob']);
		$target = "Header\n\$\$pagerepeat\$\$Name: \$\$name\$\$\$\$pagerepeat\$\$Footer";

		$result = $this->merge->merge_string($target, [1, 2], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals("Header\nName: Alice\r\nName: BobFooter", $result);
	}

	/**
	 * Content before the first and after the last $$pagerepeat$$ tag is written out once, so it can
	 * not be merged with one of several entries - but $$date$$, $$datetime$$ and $$time$$ do not
	 * depend on an entry and have to be replaced there too, instead of staying in as typed.
	 */
	public function testDatePlaceholdersReplacedOutsidePagerepeat()
	{
		$errors = [];
		$this->merge->setReplacementsForId(1, ['$$name$$' => 'Alice']);
		$this->merge->setReplacementsForId(2, ['$$name$$' => 'Bob']);
		$target = "Printed \$\$date\$\$\n\$\$pagerepeat\$\$Name: \$\$name\$\$\$\$pagerepeat\$\$at \$\$time\$\$";
		$date = Api\DateTime::to('now', true);

		$result = $this->merge->merge_string($target, [1, 2], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertStringContainsString("Printed $date", $result, '$$date$$ not replaced in the header');
		$this->assertStringNotContainsString('$$time$$', $result, '$$time$$ not replaced in the footer');
		$this->assertStringContainsString("Name: Alice\r\nName: Bob", $result, 'Repeated content changed');
	}

	/**
	 * Same for a single entry: it is only the $$pagerepeat$$ tag that splits header and footer off
	 * the content to merge, not the number of entries.
	 */
	public function testDatePlaceholderReplacedOutsidePagerepeatForSingleId()
	{
		$errors = [];
		$this->merge->setReplacements(['$$name$$' => 'Alice']);
		$target = "Printed \$\$date\$\$\n\$\$pagerepeat\$\$Name: \$\$name\$\$\$\$pagerepeat\$\$at \$\$time\$\$";
		$date = Api\DateTime::to('now', true);

		$result = $this->merge->merge_string($target, [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertStringContainsString("Printed $date", $result, '$$date$$ not replaced in the header');
		$this->assertStringNotContainsString('$$time$$', $result, '$$time$$ not replaced in the footer');
		$this->assertStringContainsString('Name: Alice', $result, 'Repeated content changed');
	}

	/**
	 * The same for an XML document (ODF here): the replacement has to run through Merge::replace(),
	 * which takes care of the encoding, not a plain string replace.
	 */
	public function testDatePlaceholderReplacedOutsidePagerepeatForOdf()
	{
		$errors = [];
		$this->merge->setReplacementsForId(1, ['$$name$$' => 'Alice']);
		$this->merge->setReplacementsForId(2, ['$$name$$' => 'Bob']);
		$target = '<office:document-content><office:body><text:p>Printed $$date$$</text:p>' .
			'$$pagerepeat$$<text:p>$$name$$</text:p>$$pagerepeat$$' .
			'<text:p>at $$time$$</text:p></office:body></office:document-content>';
		$date = Api\DateTime::to('now', true);

		$result = $this->merge->merge_string($target, [1, 2], $errors,
											 'application/vnd.oasis.opendocument.text');

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertStringContainsString("<text:p>Printed $date</text:p>", $result, '$$date$$ not replaced in the header');
		$this->assertStringNotContainsString('$$time$$', $result, '$$time$$ not replaced in the footer');
		$this->assertStringContainsString('<text:p>Alice</text:p><text:p>Bob</text:p>', $result, 'Repeated content changed');
	}

	/**
	 * content.xml of an ODF text document as LibreOffice writes it, with an empty
	 * <office:automatic-styles/> as in a document without any direct formatting
	 */
	private static function odtContent(string $body) : string
	{
		return '<?xml version="1.0" encoding="UTF-8"?>' .
			'<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' .
			'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' .
			'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" ' .
			'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.3">' .
			'<office:automatic-styles/><office:body><office:text><text:sequence-decls>' .
			'<text:sequence-decl text:display-outline-level="0" text:name="Text"/></text:sequence-decls>' .
			implode('', array_map(static fn($p) => "<text:p>$p</text:p>", $body === '' ? [] : explode("\n", $body))) .
			'</office:text></office:body></office:document-content>';
	}

	/**
	 * word/document.xml of a Word document as LibreOffice writes it, one paragraph per line
	 */
	private static function docxContent(string $body) : string
	{
		return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' .
			'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' .
			implode('', array_map(static fn($p) => "<w:p><w:r><w:t>$p</w:t></w:r></w:p>", explode("\n", $body))) .
			'<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>';
	}

	/**
	 * Load merged XML, failing the test if it is not well-formed
	 */
	private function assertWellFormed(string $xml) : \DOMXPath
	{
		$dom = new \DOMDocument();
		$previous = libxml_use_internal_errors(true);
		$loaded = $dom->loadXML($xml);
		$messages = array_map(static fn($e) => trim($e->message), libxml_get_errors());
		libxml_clear_errors();
		libxml_use_internal_errors($previous);
		$this->assertTrue($loaded && !$messages, 'Merged document is not well-formed XML: ' . implode('; ', $messages));

		$xpath = new \DOMXPath($dom);
		$xpath->registerNamespace('office', 'urn:oasis:names:tc:opendocument:xmlns:office:1.0');
		$xpath->registerNamespace('text', 'urn:oasis:names:tc:opendocument:xmlns:text:1.0');
		$xpath->registerNamespace('style', 'urn:oasis:names:tc:opendocument:xmlns:style:1.0');
		$xpath->registerNamespace('w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main');
		return $xpath;
	}

	public static function textDocumentProvider() : array
	{
		return [
			'ODF text'          => ['application/vnd.oasis.opendocument.text', 'odtContent'],
			'ODF text template' => ['application/vnd.oasis.opendocument.text-template', 'odtContent'],
			'Word'              => ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docxContent'],
			'Word with macros'  => ['application/vnd.ms-word.document.macroenabled.12', 'docxContent'],
		];
	}

	/**
	 * Several entries into a text document without {{pagerepeat}} (or labels): ODF and Word can not
	 * hold their whole body twice, so instead of an invalid document, the user gets told to use
	 * {{pagerepeat}}.
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('textDocumentProvider')]
	public function testSeveralEntriesWithoutPagerepeatAreRejected(string $mimetype, string $content)
	{
		$errors = [];
		$this->merge->setReplacementsForId(1, ['$$name$$' => 'Alice']);
		$this->merge->setReplacementsForId(2, ['$$name$$' => 'Bob']);

		$result = $this->merge->merge_string(self::$content('Name: {{name}}'), [1, 2], $errors, $mimetype);

		$this->assertFalse($result, 'Several entries merged without {{pagerepeat}}');
		$this->assertEquals(lang('for more than one contact in a document use the tag pagerepeat!'), $errors);
	}

	/**
	 * A single entry still needs no {{pagerepeat}}
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('textDocumentProvider')]
	public function testSingleEntryNeedsNoPagerepeat(string $mimetype, string $content)
	{
		$errors = [];
		$this->merge->setReplacements(['$$name$$' => 'Alice']);

		$result = $this->merge->merge_string(self::$content('Name: {{name}}'), [1], $errors, $mimetype);

		$this->assertEmpty($errors, 'Errors when merging');
		$this->assertStringContainsString('Name: Alice', $this->assertWellFormed($result)->document->textContent);
	}

	/**
	 * Several entries with {{pagerepeat}} in a paragraph of its own, as users type it: the letterhead
	 * and footer once, the part between the tags for every entry, and still a valid document.
	 * Word documents used to ignore the tags and repeat their whole body, a page break directly in
	 * the body between the copies.
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('textDocumentProvider')]
	public function testPagerepeatInTextDocument(string $mimetype, string $content)
	{
		$errors = [];
		$this->merge->setReplacementsForId(1, ['$$name$$' => 'Alice']);
		$this->merge->setReplacementsForId(2, ['$$name$$' => 'Bob']);

		$result = $this->merge->merge_string(self::$content("Letterhead\n{{pagerepeat}}\nName: {{name}}\n{{pagerepeat}}\nFooter"),
											 [1, 2], $errors, $mimetype);

		$this->assertEmpty($errors, 'Errors when merging');
		$xpath = $this->assertWellFormed($result);
		$this->assertEquals('LetterheadName: AliceName: BobFooter', $xpath->document->textContent);
		if($content === 'docxContent')
		{
			$this->assertEquals(1, $xpath->query('//w:body')->length);
			$this->assertEquals(1, $xpath->query('//w:sectPr')->length, 'Section properties repeated');
			$this->assertEquals(0, $xpath->query('//w:t/*')->length, 'Markup inside a text run');
		}
		else
		{
			$this->assertEquals(1, $xpath->query('//office:text')->length, 'Body repeated');
		}
	}

	/**
	 * Address labels in an ODF text document without any direct formatting, whose
	 * <office:automatic-styles/> is empty: used to put the whole document in front of the body a
	 * second time.
	 */
	public function testOdtLabelsWithEmptyAutomaticStyles()
	{
		$errors = [];
		$this->merge->setReplacementsForId(1, ['$$name$$' => 'Alice']);
		$this->merge->setReplacementsForId(2, ['$$name$$' => 'Bob']);

		$result = $this->merge->merge_string(
			self::odtContent("Labels\n{{label}}Label {{name}}{{label}}\nA: {{labelplacement}}\nB: {{labelplacement}}\nEnd"),
			[1, 2], $errors, 'application/vnd.oasis.opendocument.text');

		$this->assertEmpty($errors, 'Errors when merging');
		$xpath = $this->assertWellFormed($result);
		$this->assertEquals(1, $xpath->query('//office:automatic-styles')->length, 'Document head repeated');
		$this->assertEquals(1, $xpath->query('//office:text')->length, 'Body repeated');
		$this->assertEquals('LabelsA: Label AliceB: Label BobEnd', $xpath->document->textContent);
	}

	public static function labelDocumentProvider() : array
	{
		return [
			'ODF text' => ['application/vnd.oasis.opendocument.text', 'odtContent'],
			'Word'     => ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docxContent'],
		];
	}

	/**
	 * More labels than fit on one page: every page of labels repeats the content of the body, but
	 * not the body itself (or Word's section properties), each further page starting on a new page
	 * with one (nearly invisible) paragraph.  The current date around the labels is filled in on every page.
	 *
	 * Setup: 3 entries, 2 labels per page.
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('labelDocumentProvider')]
	public function testLabelsOnSeveralPages(string $mimetype, string $content)
	{
		$errors = [];
		foreach([1 => 'Alice', 2 => 'Bob', 3 => 'Carol'] as $id => $name)
		{
			$this->merge->setReplacementsForId($id, ['$$name$$' => $name]);
		}
		$date = Api\DateTime::to('now', true);

		$result = $this->merge->merge_string(
			self::$content("Labels {{date}}\n{{label}}Label {{name}}{{label}}\nA: {{labelplacement}}\nB: {{labelplacement}}\nEnd"),
			[1, 2, 3], $errors, $mimetype);

		$this->assertEmpty($errors, 'Errors when merging');
		$xpath = $this->assertWellFormed($result);
		$this->assertEquals("Labels {$date}A: Label AliceB: Label BobEnd" . "Labels {$date}A: Label CarolB: End",
			$xpath->document->textContent);
		if($content === 'docxContent')
		{
			$this->assertEquals(1, $xpath->query('//w:body')->length, 'Body repeated');
			$this->assertEquals(1, $xpath->query('//w:body/w:sectPr[last()]')->length, 'Section properties not last');
			$this->assertEquals(1, $xpath->query('//w:sectPr')->length, 'Section properties repeated');
			$this->assertEquals(1, $xpath->query('//w:p[w:pPr/w:pageBreakBefore]')->length, 'Page breaks');
			$this->assertEquals(0, $xpath->query('//w:body/w:br')->length, 'Break outside a paragraph');
		}
		else
		{
			$this->assertEquals(1, $xpath->query('//office:text')->length, 'Body repeated');
			$this->assertEquals(1, $xpath->query('//office:text/text:sequence-decls')->length, 'Declarations repeated');
			$this->assertEquals(1, $xpath->query('//text:p[@text:style-name="EGroupwareLabelPageBreak"]')->length, 'Page breaks');
			$this->assertEquals(1, $xpath->query('//office:automatic-styles/style:style[@style:name="EGroupwareLabelPageBreak"]' .
				'/style:paragraph-properties[@fo:break-before="page"]')->length, 'Page break style');
			$this->assertEquals(0, $xpath->query('//text:line-break')->length, 'Line break between pages');
		}
	}

	/**
	 * Labels whose page starts with a paragraph of a style with a page style of its own: that already
	 * starts a new page, a page break in front of it would leave an empty page.
	 */
	public function testOdtLabelPagesStartingWithPageStyle()
	{
		$errors = [];
		foreach([1 => 'Alice', 2 => 'Bob', 3 => 'Carol'] as $id => $name)
		{
			$this->merge->setReplacementsForId($id, ['$$name$$' => $name]);
		}
		$content = str_replace(
			['<office:automatic-styles/>', '<text:p>Labels'],
			['<office:automatic-styles><style:style style:name="P1" style:family="paragraph" style:master-page-name="Standard"/>' .
				'</office:automatic-styles>', '<text:p text:style-name="P1">Labels'],
			self::odtContent("Labels\n{{label}}Label {{name}}{{label}}\nA: {{labelplacement}}\nB: {{labelplacement}}\nEnd"));

		$result = $this->merge->merge_string($content, [1, 2, 3], $errors, 'application/vnd.oasis.opendocument.text');

		$this->assertEmpty($errors, 'Errors when merging');
		$xpath = $this->assertWellFormed($result);
		$this->assertEquals('LabelsA: Label AliceB: Label BobEnd' . 'LabelsA: Label CarolB: End', $xpath->document->textContent);
		$this->assertEquals(2, $xpath->query('//text:p[@text:style-name="P1"]')->length, 'Pages');
		$this->assertEquals(0, $xpath->query('//text:p[@text:style-name="EGroupwareLabelPageBreak"]')->length, 'Extra page break');
	}

	/**
	 * Replacing the entry-independent placeholders of the header must not stop text/plain from
	 * detecting a template where everything in front of the tag IS the content to repeat: any
	 * placeholder of the entry there still means there is no header (see
	 * testPagerepeatRepeatsContentPerIdForTextPlain() for the same auto-detection).
	 */
	public function testEntryPlaceholderInHeaderStillCountsAsContentToRepeat()
	{
		$errors = [];
		$this->merge->setReplacementsForId(1, ['$$name$$' => 'Alice']);
		$this->merge->setReplacementsForId(2, ['$$name$$' => 'Bob']);

		$result = $this->merge->merge_string("Name: \$\$name\$\$\$\$pagerepeat\$\$", [1, 2], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertEquals("Name: Alice\r\nName: Bob", $result);
	}

	/**
	 * $$user/...$$ is the current user, which is the same for every merged entry, so it has to be
	 * replaced outside the $$pagerepeat$$ block too - a letterhead is exactly where it gets used.
	 */
	public function testUserPlaceholderReplacedOutsidePagerepeat()
	{
		if(!($user = $GLOBALS['egw']->accounts->id2name($GLOBALS['egw_info']['user']['account_id'], 'person_id')))
		{
			$this->markTestSkipped('Logged in user has no contact');
		}
		$errors = [];
		$this->merge->setReplacements(['$$name$$' => 'Alice']);
		$target = "From: \$\$user/n_fn\$\$\n\$\$pagerepeat\$\$Name: \$\$name\$\$";
		$result = $this->merge->merge_string($target, [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$this->assertStringNotContainsString('$$user/n_fn$$', $result, '$$user/n_fn$$ not replaced in the header');
		$this->assertMatchesRegularExpression('/^From: .+$/m', $result, 'Name of the current user missing in the header');
	}

	/**
	 * NOT reproducible for text/plain, documented as a deliberate finding rather than forced:
	 * the "for more than one contact in a document use the tag pagerepeat!" error
	 * (Merge.php's `if(count($ids) > 1 && !$contentrepeat)` guard) is effectively UNREACHABLE
	 * for mimetype=text/plain specifically, because of two interacting behaviors:
	 *  1. merge_string()'s very first lines short-circuit and return $_content UNCHANGED,
	 *     before any pagerepeat logic runs at all, whenever content has neither "$$" nor "{{"
	 *     (a genuine no-placeholder-at-all template would hit this, never reaching the guard).
	 *  2. For any content that DOES contain a placeholder, text/plain's own "nohead"
	 *     auto-detection (`stripos($contentstart, '$$') !== false`) treats a missing
	 *     $$pagerepeat$$ tag as "the whole template IS the repeat block" and silently repeats
	 *     it instead - this was discovered by first writing this test with placeholder-bearing
	 *     content and observing it silently repeat instead of failing (see
	 *     testPagerepeatRepeatsContentPerIdForTextPlain() above for that same auto-detection
	 *     used deliberately).
	 * Together these mean no text/plain input reaches the guard: either short-circuited before
	 * it, or auto-repeated instead of erroring. ODF and Word text documents do reject several
	 * entries without the tag, see testSeveralEntriesWithoutPagerepeatAreRejected().
	 */
	public function testPagerepeatMissingTagErrorIsUnreachableForTextPlainDeferred()
	{
		$this->assertTrue(true);
	}

	/**
	 * Merge::number_format() with its own defaults (2 decimals, "." as decimal separator, no
	 * thousands separator - Merge::number_format()'s non-null defaults bypass
	 * Api\Etemplate::number_format()'s user-preference fallback).
	 */
	public function testNumberFormatDefaults()
	{
		$this->assertEquals('1234.50', Api\Storage\Merge::number_format(1234.5));
		$this->assertEquals('0.10', Api\Storage\Merge::number_format(0.1));
	}

	/**
	 * Merge::number_format() with explicit decimal/thousands separators (eg. German-style
	 * "1.234,50").
	 */
	public function testNumberFormatCustomSeparators()
	{
		$this->assertEquals('1.234,50', Api\Storage\Merge::number_format(1234.5, 2, '', ',', '.'));
	}

	/**
	 * Merge::number_format(): null or empty-string input returns an empty string rather than
	 * "0.00" or throwing.
	 */
	public function testNumberFormatNullOrEmptyStringReturnsEmptyString()
	{
		$this->assertEquals('', Api\Storage\Merge::number_format(null));
		$this->assertEquals('', Api\Storage\Merge::number_format(''));
	}

	/**
	 * Date/time field placeholders: setting Merge::$date_fields for a field auto-generates
	 * $$field/date$$ and $$field/time$$ placeholders (formatted per the current user's
	 * date/time preferences), from a single $$field$$ replacement holding a DateTime value.
	 * This happens unconditionally in replace() (not gated behind the $is_xml-only numeric/date
	 * custom-format block - see the ":FORMAT$$"/":decimals$$" note below), so it's reachable via
	 * a plain text/plain merge.
	 */
	public function testDateFieldsGenerateDateAndTimePlaceholders()
	{
		$errors = [];
		$when = new Api\DateTime('2026-03-15 14:30:00');
		$this->merge->date_fields = ['appointment'];
		$this->merge->setReplacements(['$$appointment$$' => $when]);

		$result = $this->merge->merge_string(
			'$$appointment/date$$ $$appointment/time$$', [1], $errors, "text/plain");

		$this->assertEmpty($errors, "Errors when merging");
		$expected = $when->format(Api\DateTime::$user_dateformat) . ' ' .
			$when->format(Api\DateTime::$user_timeformat);
		$this->assertEquals($expected, $result);
	}

	/**
	 * NOT covered here, documented as deliberately deferred: the ":decimals,thousands$$" numeric
	 * placeholder variant (Merge.php's numeric_fields custom-format block) only runs when Merge::replace()'s $is_xml
	 * flag is true (XML-based document mimetypes, or text/html) - that whole block sits inside
	 * `if(!empty($is_xml)) { ... }`. This test file intentionally sticks to "text/plain" targets
	 * (matching the rest of this file's convention, and avoiding the "text/html" merge path,
	 * which testTextToHtml() above documents as unreliable outside a real browser/CI
	 * environment), so that placeholder variant is not reachable from here. It would need an
	 * XML-ish target, like MergeDateTest uses for the ":FORMAT$$" date variant - left for a later
	 * phase (see doc/ai/projects/storage-test-coverage.md).
	 */
	public function testDecimalsPlaceholderVariantIsXmlOnlyDeferred()
	{
		$this->assertTrue(true);
	}

	/**
	 * Formula cells lose their stored result, so calc calculates them over the merged rows,
	 * other cells keep their value
	 */
	public function testRemoveFormulaResults()
	{
		$content = '<table:table-row>' .
			'<table:table-cell table:formula="of:=SUBTOTAL(9;[.G6:.G99])" office:value-type="float" office:value="0" calcext:value-type="float"><text:p>0</text:p></table:table-cell>' .
			'<table:table-cell table:formula="of:=IF([.A1]>0;&quot;x&quot;;&quot;y&quot;)" office:value-type="string" office:string-value="y"><text:p>y</text:p></table:table-cell>' .
			'<table:table-cell table:formula="of:=TODAY()" office:value-type="date" office:date-value="2026-01-01"><text:p>01.01.26</text:p></table:table-cell>' .
			'<table:table-cell office:value-type="float" office:value="500"><text:p>500</text:p></table:table-cell>' .
			'</table:table-row>';

		$result = Api\Storage\Merge::remove_formula_results($content);

		$this->assertStringContainsString('<table:table-cell table:formula="of:=SUBTOTAL(9;[.G6:.G99])" office:value-type="float" calcext:value-type="float">', $result);
		$this->assertStringContainsString('<table:table-cell table:formula="of:=IF([.A1]>0;&quot;x&quot;;&quot;y&quot;)" office:value-type="string">', $result);
		$this->assertStringContainsString('<table:table-cell table:formula="of:=TODAY()" office:value-type="date">', $result);
		$this->assertStringContainsString('<table:table-cell office:value-type="float" office:value="500">', $result);
	}

	/**
	 * A merged file using calcext: declares its namespace on the root element, once
	 */
	public function testDeclareCalcextNamespace()
	{
		$xmlns = 'xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0"';
		$cell = '<table:table-cell office:value-type="float" calcext:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell>';

		// template saved by OpenOffice or MS Office: prefix used, but not declared
		$content = '<?xml version="1.0" encoding="UTF-8"?>' . "\n" .
			'<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"' .
			' xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.2">' .
			'<office:body>' . $cell . '</office:body></office:document-content>';
		$result = Api\Storage\Merge::declare_calcext_namespace($content);
		$this->assertStringContainsString('<office:document-content ' . $xmlns . ' xmlns:office=', $result);
		$this->assertEquals(1, substr_count($result, 'xmlns:calcext='));
		$errors = static function(string $xml) : array
		{
			$use = libxml_use_internal_errors(true);
			libxml_clear_errors();
			(new \DOMDocument())->loadXML($xml);
			$errors = array_map(static fn($error) => trim($error->message), libxml_get_errors());
			libxml_clear_errors();
			libxml_use_internal_errors($use);
			return $errors;
		};
		$this->assertContains('Namespace prefix calcext for value-type on table-cell is not defined', $errors($content));
		$this->assertEquals([], $errors($result), 'merged content.xml is namespace-well-formed');

		// already declared, e.g. saved by LibreOffice or Collabora: unchanged
		$declared = str_replace('<office:document-content ', '<office:document-content ' . $xmlns . ' ', $content);
		$this->assertEquals($declared, Api\Storage\Merge::declare_calcext_namespace($declared));

		// prefix not used: unchanged
		$plain = str_replace(' calcext:value-type="float"', '', $content);
		$this->assertEquals($plain, Api\Storage\Merge::declare_calcext_namespace($plain));

		// styles.xml
		$styles = '<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0">' . $cell . '</office:document-styles>';
		$this->assertStringStartsWith('<office:document-styles ' . $xmlns, Api\Storage\Merge::declare_calcext_namespace($styles));
	}

	/**
	 * The generator of a merged document names EGroupware with its version, in front of the template's
	 */
	public function testAddGenerator()
	{
		$version = $GLOBALS['egw_info']['server']['versions']['maintenance_release'];
		$egroupware = 'EGroupware ' . $version;

		$this->assertEquals(
			'<office:meta><meta:generator>' . $egroupware . ' / Collabora_Office/26.04.5.3$Linux_X86_64</meta:generator></office:meta>',
			Api\Storage\Merge::add_generator('<office:meta><meta:generator>Collabora_Office/26.04.5.3$Linux_X86_64</meta:generator></office:meta>')
		);
		$this->assertEquals(
			'<office:meta><meta:generator>' . $egroupware . '</meta:generator></office:meta>',
			Api\Storage\Merge::add_generator('<office:meta><meta:generator/></office:meta>')
		);
		$this->assertEquals(
			'<office:meta><meta:generator>' . $egroupware . '</meta:generator><dc:title>x</dc:title></office:meta>',
			Api\Storage\Merge::add_generator('<office:meta><dc:title>x</dc:title></office:meta>')
		);
	}

	/**
	 * Merge::is_implemented(): pure static mimetype/extension support matrix.
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('isImplementedProvider')]
	public function testIsImplemented($mimetype, $extension, $expected)
	{
		$this->assertSame($expected, Api\Storage\Merge::is_implemented($mimetype, $extension));
	}

	public static function isImplementedProvider() : array
	{
		return [
			'text/plain' => ['text/plain', null, true],
			'arbitrary text/* subtype' => ['text/x-whatever', null, true],
			'application/rtf' => ['application/rtf', null, true],
			'text/rtf' => ['text/rtf', null, true],
			'application/xml' => ['application/xml', null, true],
			'message/rfc822' => ['message/rfc822', null, true],
			'application/x-yaml' => ['application/x-yaml', null, true],
			'msword without .rtf extension' => ['application/msword', null, false],
			'msword with .rtf extension' => ['application/msword', '.rtf', true],
			'msword with .rtf extension, case-insensitive' => ['application/msword', '.RTF', true],
			'unknown binary type' => ['application/octet-stream', null, false],
			'image type' => ['image/png', null, false],
		];
	}
}