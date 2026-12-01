<?php

/**
 * App
 *
 * @link http://www.egroupware.org
 * @author Nathan Gray
 * @package
 * @copyright (c) 2017  Nathan Gray
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Etemplate\Widget;

require_once realpath(__DIR__.'/../WidgetBaseTest.php');

use EGroupware\Api\Etemplate;

class SelectTest extends \EGroupware\Api\Etemplate\WidgetBaseTest
{

	const TEST_TEMPLATE = 'api.select_test';

	/**
	 * Test options, used throughout.
	 * Note that those are the Greek uppercase, not Latin.
	 * That's not A,B,E,Z,H,I..., and they don't match.
	 */
	const VALUES = array(
		'Α'=>	'α	Alpha',
		'Β'=>	'β	Beta',
		'Γ'=>	'γ	Gamma',
		'Δ'=>	'δ	Delta',
		'Ε'=>	'ε	Epsilon',
		'Ζ'=>	'ζ	Zeta',
		'Η'=>	'η	Eta',
		'Θ'=>	'θ	Theta',
		'Ι'=>	'ι	Iota',
		'Κ'=>	'κ	Kappa',
		'Λ'=>	'λ	Lambda',
		'Μ'=>	'μ	Mu',
		'Ν'=>	'ν	Nu',
		'Ξ'=>	'ξ	Xi',
		'Ο'=>	'ο	Omicron',
		'Π'=>	'π	Pi',
		'Ρ'=>	'ρ	Rho',
		'Σ'=>	'σ	Sigma',
		'Τ'=>	'τ	Tau',
		'Υ'=>	'υ	Upsilon',
		'Φ'=>	'φ	Phi',
		'Χ'=>	'χ	Chi',
		'Ψ'=>	'ψ	Psi',
		'Ω'=>	'ω	Omega',
	);

	/**
	 * Test the widget's basic functionality - we put data in, it comes back
	 * unchanged.
	 *
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('validProvider')]
	public function testBasic($content)
	{
		// Instanciate the template
		$etemplate = new Etemplate();
		$etemplate->read(static::TEST_TEMPLATE, 'test');

		// Send it around
		$result = $this->mockedRoundTrip($etemplate, array('widget' => $content), array('widget' => self::VALUES));

		// Test it
		$this->validateTest($result, array('widget' => $content));
	}

	/**
	 * These are all valid
	 *
	 */
	public static function validProvider()
	{
		$values = array(array(''));
		foreach(self::VALUES as $key => $label)
		{
			$values[] = array($key);
		}
		return $values;
	}


	/**
	 * Check validation with failing values
	 *
	 * @param string $content
	 *
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('validationProvider')]
	public function testValidation($content)
	{
		// Instanciate the template
		$etemplate = new Etemplate();
		$etemplate->read(static::TEST_TEMPLATE, 'test');

		// Send it around
		$result = $this->mockedRoundTrip($etemplate, array('widget' => $content), array('widget' => self::VALUES));

		// Test it
		$this->validateTest($result, array(),  array('widget'=> true));
	}

	/**
	 * These are all invalid
	 */
	public static function validationProvider()
	{
		// All these are invalid, and should not give a value back
		return array(
			array('0'),
			array('Alpha'),
			array('A'),         // This is ASCII A, not Alpha
			array('Α,Β'),
		);
	}

	/**
	 * Test to make sure a selectbox that accepts multiple actually does
	 *
	 * @param Array $content
	 * @param Array $expected
	 *
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('multipleProvider')]
	public function testMultiple($content, $expected)
	{
		// Instanciate the template
		$etemplate = new Etemplate();
		$etemplate->read(static::TEST_TEMPLATE, 'test');

		// Send it around
		$result = $this->mockedRoundTrip($etemplate, $content, array(
			'widget' => self::VALUES,
			'widget_multiple' => self::VALUES
		));

		// Test it
		$this->validateTest($result, $expected);
	}

	public static function multipleProvider()
	{
		return array(
			// Test
			array(
				array('widget' => '', 'widget_multiple' => ''),     // Content
				array('widget' => '', 'widget_multiple' => ''),     // Expected
			),
			array(
				array('widget' => 'Α', 'widget_multiple' => 'Α'),
				array('widget' => 'Α', 'widget_multiple' => 'Α'),
			),
			// Check for CSV - should fail
			array(
				array('widget' => 'Α,Β', 'widget_multiple' => 'Α,Β'),
				array('widget' => '', 'widget_multiple' => ''),
			),
			// Check for array - should work
			array(
				array('widget' => array('Α','Β'), 'widget_multiple' => array('Α','Β')),
				array('widget' => 'Α', 'widget_multiple' => array('Α','Β')),
			),
		);
	}

	/**
	 * Test that the widget does not return a value if readonly
	 */
	public function testReadonly()
	{
		// Instanciate the template
		$etemplate = new Etemplate();
		$etemplate->read(static::TEST_TEMPLATE, 'test');

		// Exec
		$content = array(
			'widget'            =>	'Α',
			'widget_readonly'   =>	'Α',
			'widget_multiple'   =>	'Α'
		);

		// Set non-readonly widgets to read-only via parameter to Etemplate::exec()
		$result = $this->mockedRoundTrip($etemplate, $content,
				array('widget' => self::VALUES, 'widget_readonly' => self::VALUES, 'widget_multiple' => self::VALUES),
				array('widget' => true, 'widget_multiple' => true)
		);

		// Check - nothing comes back
		$this->assertEquals(array(), $result);
	}

	/**
	 * Test that an edited read-only widget does not return a value, even if the
	 * client side gives one, which should be an unusual occurrence.
	 */
	public function testEditedReadonly()
	{
		// Instanciate the template
		$etemplate = new Etemplate();
		$etemplate->read(static::TEST_TEMPLATE, 'test');

		// Exec
		$content = array(
			'widget'            =>	'Α',
			'widget_readonly'   =>	'Α',
			'widget_multiple'   =>	'Α'
		);
		$result = $this->mockedExec($etemplate, $content,
				array('widget' => self::VALUES, 'widget_readonly' => self::VALUES, 'widget_multiple' => self::VALUES),
				array('widget' => true, 'widget_multiple' => true)
		);

		// Check for the load
		$data = array();
		foreach($result as $command)
		{
			if($command['type'] == 'et2_load')
			{
				$data = $command['data'];
				break;
			}
		}

		// 'Edit' the data client side
		$data['data']['content'] = array(
			'widget'            =>	'Ω',
			'widget_readonly'   =>	'Ω',
			'widget_multiple'   =>	'Ω'
		);

		Etemplate::ajax_process_content($data['data']['etemplate_exec_id'], $data['data']['content'], false);

		$content = static::$mocked_exec_result;
		static::$mocked_exec_result = array();

		// Nothing comes back, even though edited since it's readonly
		$this->assertEquals(array(), $content);
	}

	/**
	 * Regression test (live bug, ticket #126961): a template still using the legacy
	 * <taglist-account> tag (pre-dating the et2- webcomponent conversion, eg. an app not yet
	 * converted, or a lagging 3rd-party/addon package) must still validate account values the
	 * same way <et2-select-account> does, not fall through to the generic "not in allowed list"
	 * validation (which has no sel_options for account widgets, and so rejects every value).
	 */
	public function testLegacyTaglistAccountTagStillValidatesAccounts()
	{
		$etemplate = new Etemplate();
		$etemplate->read('api.select_legacy_taglist_account_test', 'test');

		// the logged-in test session's own account - guaranteed to exist and be a valid value,
		// which is exactly what the broken code path rejected unconditionally regardless
		$account_id = (string)$GLOBALS['egw_info']['user']['account_id'];
		$result = $this->mockedExec($etemplate, ['permissions' => ['READ' => [$account_id]]], [], [], []);

		$data = [];
		foreach($result as $command)
		{
			if($command['type'] == 'et2_load')
			{
				$data = $command['data'];
				break;
			}
		}
		Etemplate::ajax_process_content($data['data']['etemplate_exec_id'], $data['data']['content'], false);
		static::$mocked_exec_result = [];

		$response = $this->ajax_response->returnResult();
		$errors = [];
		foreach($response as $command)
		{
			if($command['type'] == 'et2_validation_error')
			{
				$errors = $command['data'];
			}
		}

		// the old bug rejected it with "'1' is NOT allowed ('')!" (empty allow-list) - that must
		// no longer happen, regardless of whether account 1 turns out valid or not
		$this->assertArrayNotHasKey('permissions[READ]', $errors,
			"legacy <taglist-account> must not fall through to the generic validation: ".
			json_encode($errors));
	}

	/**
	 * Regression test (live bug, ticket #126961 follow-up): a customer applied the fix above,
	 * the validation error was gone, but a legacy <taglist-account> field still silently dropped
	 * every submitted value but the first one on save (reported live: adding a 2nd user to an
	 * existing single-user permission list, then saving, left only the original user).
	 *
	 * Root cause: <taglist-account> has no explicit multiple="true" attribute (the old Taglist
	 * widget it used to be dispatched to made every tag it owned implicitly multi-value instead -
	 * see Select::set_attrs()), so Select::validate() computed $multiple=false and its
	 * "!$multiple && count($value)>1" guard truncated the submitted array down to one value with
	 * array_shift() before storing it.
	 */
	public function testLegacyTaglistAccountTagKeepsAllSubmittedValues()
	{
		$etemplate = new Etemplate();
		$etemplate->read('api.select_legacy_taglist_account_test', 'test');

		$account_id = (int)$GLOBALS['egw_info']['user']['account_id'];
		$other_account_id = null;
		foreach($GLOBALS['egw']->accounts->search(['type' => 'accounts']) as $id => $data)
		{
			if ((int)$id !== $account_id)
			{
				$other_account_id = (int)$id;
				break;
			}
		}
		$this->assertNotNull($other_account_id, 'need at least 2 accounts in the test DB for this test');

		$content = $this->mockedRoundTrip($etemplate,
			['permissions' => ['READ' => [(string)$account_id, (string)$other_account_id]]], [], [], []);

		// the old bug left only [$account_id] here (array_shift() keeping just the first value)
		$this->assertEqualsCanonicalizing([$account_id, $other_account_id],
			array_map('intval', $content['permissions']['READ'] ?? []),
			"legacy <taglist-account> must keep every submitted value, not just the first: ".
			json_encode($content['permissions']['READ'] ?? null));
	}

	/**
	 * A select-cat whose value is 0 ("no category", as many apps store it) must reach the client
	 * as '', so saving the entry unchanged does not fail with "'0' is NOT allowed".
	 * An app that offers '0' as a real option (e.g. a "None" filter) must keep it.
	 */
	public function testCategoryZeroIsSentAndSavedAsEmpty()
	{
		[$sent, $errors, $content] = $this->sendAndSubmitUnchanged('api.select_cat_test',
			['cat' => '0', 'cat_with_none_option' => '0'],
			['cat_with_none_option' => ['0' => 'None']]);

		$this->assertSame('', $sent['cat'], 'category 0 must be sent to the client as empty');
		$this->assertSame('0', (string)$sent['cat_with_none_option'], "an explicit '0' option must be kept");

		$this->assertSame([], $errors, json_encode($errors));
		$this->assertSame('', $content['cat'] ?? null);
		$this->assertSame('0', (string)($content['cat_with_none_option'] ?? null));
	}

	/**
	 * A required select-cat whose value is 0 must still be rejected as empty.
	 */
	public function testRequiredCategoryZeroIsRejectedAsEmpty()
	{
		[$sent, $errors] = $this->sendAndSubmitUnchanged('api.select_cat_required_test', ['cat' => 0]);

		$this->assertSame('', $sent['cat'], 'category 0 must be sent to the client as empty');
		$this->assertArrayHasKey('cat', $errors, 'a required category must still reject "None"');
		$this->assertStringNotContainsString('NOT allowed', json_encode($errors['cat']));
	}

	/**
	 * A category the select does not offer is rejected, whoever sends it how often: what the
	 * client sends must not become a category to preserve.
	 */
	public function testCategoryNotOfferedIsRejected()
	{
		foreach([1, 2] as $attempt)
		{
			[, $errors, $content] = $this->sendAndSubmitUnchanged('api.select_cat_test',
				['cat' => '', 'cat_with_none_option' => ''], [], ['cat' => '2147483646']);

			$this->assertArrayHasKey('cat', $errors, "attempt $attempt: a category which is not offered must be rejected");
			$this->assertNotSame('2147483646', (string)($content['cat'] ?? ''));
		}
	}

	/**
	 * A category of the rendered value the user has no access to is not sent to the client, but
	 * kept when the form is submitted.
	 */
	public function testCategoryWithoutAccessIsPreserved()
	{
		[$sent, $errors, $content] = $this->sendAndSubmitUnchanged('api.select_cat_test',
			['cat' => '2147483646', 'cat_with_none_option' => '']);

		$this->assertNotSame('2147483646', (string)$sent['cat'], 'a category without access must not be sent to the client');
		$this->assertSame([], $errors, json_encode($errors));
		$this->assertEquals(['2147483646'], array_values((array)($content['cat'] ?? [])), 'a category without access must be kept');
	}

	/**
	 * Render a template, then submit the content exactly as it was sent to the client
	 *
	 * @param string $template
	 * @param array $content
	 * @param array $sel_options
	 * @param array $changed values the client changed before submitting
	 * @return array [content sent to the client, validation errors by widget, content passed to the callback]
	 */
	protected function sendAndSubmitUnchanged(string $template, array $content, array $sel_options = [], array $changed = []) : array
	{
		$etemplate = new Etemplate();
		$etemplate->read($template, 'test');

		$data = [];
		foreach($this->mockedExec($etemplate, $content, $sel_options, [], []) as $command)
		{
			if($command['type'] == 'et2_load')
			{
				$data = $command['data'];
				break;
			}
		}
		$sent = $data['data']['content'];

		Etemplate::ajax_process_content($data['data']['etemplate_exec_id'], $changed + $sent, false);
		$submitted = static::$mocked_exec_result;
		static::$mocked_exec_result = [];

		$errors = [];
		foreach($this->ajax_response->returnResult() as $command)
		{
			if($command['type'] == 'et2_validation_error')
			{
				$errors = $command['data'];
			}
		}
		// validation errors are static: clear them, like validateTest() does, or the next
		// round trip - in this or any later test - is rejected by them
		(new \ReflectionProperty(Etemplate\Widget::class, 'validation_errors'))->setValue(null, []);
		return [$sent, $errors, $submitted];
	}
}
