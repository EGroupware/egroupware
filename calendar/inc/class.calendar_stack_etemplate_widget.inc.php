<?php
/**
 * EGroupware - Calendar: server side of the calendar-stack widget
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @link https://www.egroupware.org
 * @package calendar
 * @author Nathan Gray
 */

use EGroupware\Api;
use EGroupware\Api\Etemplate;

/**
 * The rows of a calendar view (calendar-stack), one time grid each
 *
 * The value is a list of rows.  A row has its id, owner and, when it is sent with its events (eg.
 * in a home portlet), the events of each day under the day's Ymd.  The events' start and end are
 * sent as user time in the ISO format the client reads.
 *
 * The stack also gets the user's whole-day display (preference whole_day_display), which the
 * calendar app sets itself but a home portlet only gets this way.
 */
class calendar_stack_etemplate_widget extends Etemplate\Widget
{
	/**
	 * Send the events' dates in the format the client expects
	 *
	 * @param string $cname
	 * @param ?array $expand values for keys 'c', 'row', 'c_', 'row_', 'cont'
	 */
	public function beforeSendToClient($cname, ?array $expand=null)
	{
		$form_name = self::form_name($cname, $this->id, $expand);

		$whole_day = $GLOBALS['egw_info']['user']['preferences']['calendar']['whole_day_display'] ?? null;
		if(in_array($whole_day, ['non-blocking', 'all', 'all-but-own', 'none'], true))
		{
			self::setElementAttribute($form_name, 'wholeDay', $whole_day);
		}

		$rows =& self::get_array(self::$request->content, $form_name, true);
		if(!is_array($rows)) $rows = array();

		foreach($rows as &$row)
		{
			if(!is_array($row)) continue;

			foreach($row as &$events)
			{
				if(!is_array($events)) continue;

				foreach($events as &$event)
				{
					if(!is_array($event)) continue;

					foreach(array('start','end') as $date)
					{
						if(isset($event[$date]))
						{
							$event[$date] = Api\DateTime::to($event[$date],'Y-m-d\TH:i:s\Z');
						}
					}
				}
			}
		}
	}
}
