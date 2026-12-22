<?php
/**
 * EGroupware Api: regression test for Api\Link::query() rejecting an array $pattern
 *
 * @link http://www.egroupware.org
 * @package api
 * @subpackage tests
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Link;

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;

require_once realpath(__DIR__.'/../LoggedInTest.php');

/**
 * $pattern is documented as "pattern to search", a plain string - reached from the client via
 * Etemplate\Widget\Link::ajax_link_search() (the search box on every app's "Links" tab) and
 * calendar_owner_etemplate_widget::ajax_search() (the participant/resource search).
 *
 * Several apps' own link_query() callbacks special-case
 *   $criteria = is_array($pattern) ? $pattern['search'] : $pattern;
 * then splice $criteria's KEYS straight into a raw SQL column reference with no further ACL
 * check (Storage\Base::parse_search()) - so a client choosing those keys itself can search by an
 * arbitrary, possibly cross-table (joined) column, eg. addressbook's own join of egw_accounts for
 * the owner name lets a non-admin probe egw_accounts.account_pwd's hash byte by byte via the
 * boolean search-match side-channel.
 *
 * Fix: Api\Link::query() coerces an array $pattern to '' before ever calling the app's own
 * link_query(), so no app-level callback sees one, regardless of whether that particular app
 * special-cases it.
 */
class QueryArrayPatternTest extends LoggedInTest
{
	/**
	 * @var mixed captures whatever $pattern the stub app's query callback actually received
	 */
	public static $received;

	protected function setUp() : void
	{
		parent::setUp();

		self::$received = 'not called';

		$register = new \ReflectionProperty(Api\Link::class, 'app_register');
		$register->setAccessible(true);
		$apps = $register->getValue();
		$apps['test-captures-pattern'] = array(
			'name'  => 'test-captures-pattern',
			'query' => array(self::class, 'captureQuery'),
			'title' => array(self::class, 'title'),
		);
		$register->setValue(null, $apps);
	}

	/**
	 * @param mixed $pattern
	 * @param array $options
	 * @return array
	 */
	public static function captureQuery($pattern, array &$options = array())
	{
		self::$received = $pattern;
		unset($options);
		return array();
	}

	/**
	 * @param int $id
	 * @return string
	 */
	public static function title($id)
	{
		unset($id);
		return 'Entry';
	}

	public function testArrayPatternIsNeverPassedThrough()
	{
		Api\Link::query('test-captures-pattern', array(
			'egw_accounts.account_pwd' => '{crypt}*',
		));

		$this->assertFalse(is_array(self::$received),
			'Api\Link::query() must never let an array $pattern reach an app\'s own link_query()');
	}

	public function testArrayWithSearchKeyIsAlsoNeverPassedThrough()
	{
		Api\Link::query('test-captures-pattern', array(
			'search' => array('egw_accounts.account_pwd' => '{crypt}*'),
		));

		$this->assertFalse(is_array(self::$received),
			'Api\Link::query() must never let an array $pattern reach an app\'s own link_query(), '.
			'even one shaped like a pre-built ["search" => [...]] criteria');
	}

	public function testPlainStringPatternStillWorks()
	{
		Api\Link::query('test-captures-pattern', 'some free-text term');

		$this->assertSame('some free-text term', self::$received,
			'a legitimate plain-string pattern must still reach the app unchanged');
	}
}
