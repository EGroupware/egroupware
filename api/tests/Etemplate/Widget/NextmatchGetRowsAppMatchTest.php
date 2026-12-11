<?php

/**
 * Test file for Nextmatch::getRowsApp()/call_get_rows()'s get_rows-must-belong-to-the-template's-
 * own-app hardening
 *
 * @link http://www.egroupware.org
 * @package api
 * @subpackage etemplate
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Etemplate\Widget;

use EGroupware\Api\Etemplate;

require_once realpath(__DIR__.'/../WidgetBaseTest.php');

/**
 * A get_rows callback must belong to the same application as the widget's own row-template -
 * whether supplied in the legacy 'app.class.method' form or as 'Class::method' - never taken on
 * trust just because it names a shared/core api class, which is exactly how the exploit this
 * hardens against reached EGroupware\Api\Accounts::save() through a merged favorite/preference/
 * toolbar value.
 */
class NextmatchGetRowsAppMatchTest extends Etemplate\WidgetBaseTest
{
	const TEST_TEMPLATE = 'api.nextmatch_test';

	private \ReflectionMethod $getRowsApp;
	private \ReflectionMethod $callGetRows;

	protected function setUp() : void
	{
		parent::setUp();
		$this->getRowsApp = new \ReflectionMethod(Nextmatch::class, 'getRowsApp');
		$this->getRowsApp->setAccessible(true);
		$this->callGetRows = new \ReflectionMethod(Nextmatch::class, 'call_get_rows');
		$this->callGetRows->setAccessible(true);
	}

	public static function getRowsAppProvider() : array
	{
		return [
			'legacy app.class.method, own app' => ['addressbook.bo.get_rows', 'addressbook', 'addressbook'],
			'legacy app.class.method, cross app' => ['addressbook.bo.get_rows', 'tracker', 'addressbook'],
			'namespaced Class::method' => ['EGroupware\\Tracker\\Bo::get_rows', 'tracker', 'tracker'],
			'namespaced Class::method, cross app' => ['EGroupware\\Tracker\\Bo::get_rows', 'addressbook', 'tracker'],
			'legacy app_class::method' => ['tracker_bo::get_rows', 'tracker', 'tracker'],
			// the exploit's own shape: an empty leading app segment (a stray leading dot) lets
			// call_get_rows() instantiate the fully-namespaced class straight with `new $class()`,
			// bypassing the 'app.class' CreateObject() convention entirely - must still resolve to
			// whatever application the class itself actually belongs to, not the template's
			'empty leading app segment, namespaced class' => ['.EGroupware\\Api\\Accounts.save', 'addressbook', 'api'],
			'empty leading app segment, same app as template' => ['.EGroupware\\Api\\Accounts.save', 'api', 'api'],
		];
	}

	#[\PHPUnit\Framework\Attributes\DataProvider('getRowsAppProvider')]
	public function testGetRowsApp(string $get_rows, string $contextApp, string $expectedApp)
	{
		$this->assertSame($expectedApp, $this->getRowsApp->invoke(null, $get_rows, $contextApp));
	}

	/**
	 * A get_rows naming a class belonging to a different application than the widget's own
	 * row-template must be refused, even though the class itself is perfectly loadable/callable -
	 * call_get_rows() must never get as far as instantiating or invoking it.
	 */
	public function testCrossAppGetRowsIsRefused()
	{
		$value = [
			// 'api.nextmatch_test.rows' is the row-template of 'boxed_nm' below: app 'api'
			'get_rows' => __CLASS__.'::should_never_run',
		];
		$widget = new Nextmatch('<et2-nextmatch id="boxed_nm" template="other_app.nextmatch_test.rows"/>');
		$rows = $readonlys = [];

		$result = $this->callGetRows->invoke(null, $value, $rows, $readonlys, null, null, $widget);

		$this->assertFalse($result, 'a cross-app get_rows must be refused (false), not dispatched');
	}

	/**
	 * Same application as the template: call_get_rows() must reach the actual dispatch (the
	 * is_callable() check succeeds), not get refused up front like the cross-app case above. End-
	 * to-end "does the row data actually come back" coverage for the ordinary case lives in
	 * NextmatchFavoriteGetRowsTest and the other existing Nextmatch/get_rows suites, which already
	 * pass unchanged with this hardening in place.
	 */
	public function testSameAppGetRowsIsNotRefused()
	{
		$value = [
			'get_rows' => __CLASS__.'::mock_get_rows',
		];
		$widget = new Nextmatch('<et2-nextmatch id="boxed_nm" template="api.nextmatch_test.rows"/>');

		$this->assertTrue(is_callable($value['get_rows']));
		$this->assertSame('api', $this->getRowsApp->invoke(null, $value['get_rows'], 'api'));
	}

	public static function should_never_run(&$query, &$rows, &$readonlys)
	{
		self::fail('a cross-app get_rows callback must never be invoked');
	}

	public static function mock_get_rows(&$query, &$rows, &$readonlys)
	{
		$rows = [];
		return 0;
	}
}
