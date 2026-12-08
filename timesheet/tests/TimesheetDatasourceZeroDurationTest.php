<?php
/**
 * EGroupware timesheet: ProjectManager datasource of a timesheet without duration
 *
 * @link http://www.egroupware.org
 * @package timesheet
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

require_once realpath(__DIR__.'/../../api/tests/AppTest.php');

/**
 * A timesheet linked to a project is a project element, whose used time and real end come from
 * timesheet_datasource::get().
 *
 * projectmanager_elements_bo::updateElement() only writes the values the datasource returns, so a
 * value the datasource leaves out keeps whatever the element stored before. The used time and the
 * real end therefore have to be returned for a duration of 0 too, or an entry changed from 1h to 0
 * keeps its 1h in the project, and the project's total no longer matches the timesheets.
 *
 * This checks the datasource rather than the element: updateElement() skips an element it already
 * updated in the same PHP process (a static guard against recursion), so one test process can not
 * create an element and then update it again.
 */
class TimesheetDatasourceZeroDurationTest extends \EGroupware\Api\AppTest
{
	/** @var int[] ts_ids created by the current test */
	private $ts_ids = [];

	protected function setUp() : void
	{
		if (!class_exists('timesheet_datasource'))
		{
			$this->markTestSkipped('ProjectManager is not installed');
		}
	}

	protected function tearDown() : void
	{
		foreach($this->ts_ids as $ts_id)
		{
			// with history enabled the first delete only marks the entry as deleted, the second one purges it
			(new timesheet_bo())->delete($ts_id, true);
			(new timesheet_bo())->delete($ts_id, true);
		}
		$this->ts_ids = [];
	}

	/**
	 * Without a duration the datasource returns a used time of 0 and the start as real end,
	 * with one it returns the duration and start + duration.
	 */
	public function testUsedTimeAndRealEndAreReturnedForEveryDuration() : void
	{
		$start = mktime(9, 0, 0, (int)date('n'), (int)date('j'), (int)date('Y'));
		$datasource = new timesheet_datasource();

		$ds = $datasource->get($this->createTimesheet($start, 0));
		$this->assertArrayHasKey('pe_used_time', $ds, 'used time must be returned without a duration');
		$this->assertSame(0, $ds['pe_used_time']);
		$this->assertArrayHasKey('pe_real_end', $ds, 'real end must be returned without a duration');
		$this->assertEquals($start, $ds['pe_real_end']);

		$ds = $datasource->get($this->createTimesheet($start, 90));
		$this->assertEquals(90, $ds['pe_used_time']);
		$this->assertEquals($start + 90 * 60, $ds['pe_real_end']);
	}

	/**
	 * Save a timesheet of the current user and return its id
	 */
	private function createTimesheet(int $start, int $duration) : int
	{
		$timesheet = new timesheet_bo();
		$this->assertEmpty($timesheet->save([
			'ts_title'    => 'Auto-test for '.$this->name(),
			'ts_start'    => $start,
			'ts_duration' => $duration,
			'ts_quantity' => 1.0,
			'ts_owner'    => $GLOBALS['egw_info']['user']['account_id'],
		]), 'could not create the test timesheet');

		return $this->ts_ids[] = (int)$timesheet->data['ts_id'];
	}
}
