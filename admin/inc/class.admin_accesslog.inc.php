<?php
/**
 * EGroupware admin - access- and session-log
 *
 * @link http://www.egroupware.org
 * @author Ralf Becker <RalfBecker-AT-outdoor-training.de>
 * @package admin
 * @copyright (c) 2009-19 by Ralf Becker <RalfBecker-AT-outdoor-training.de>
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api;
use EGroupware\Api\Etemplate;

/**
 * Show EGroupware access- and session-log
 */
class admin_accesslog
{
	/**
	 * Which methods of this class can be called as menuation
	 *
	 * @var array
	 */
	public $public_functions = array(
		'index' => true,
		'sessions' => true,
	);

	/**
	 * Our storage object
	 *
	 * @var Api\Storage\Base
	 */
	protected $so;

	/**
	 * Name of our table
	 */
	const TABLE = 'egw_access_log';
	/**
	 * Name of app the table is registered
	 */
	const APP = 'phpgwapi';

	/**
	 * Constructor
	 *
	 */
	function __construct()
	{
		$this->so = new Api\Storage\Base(self::APP,self::TABLE,null,'',true);
		$this->so->timestamps = array('li', 'lo', 'session_dla', 'notification_heartbeat');
	}

	/**
	 * query rows for the nextmatch widget
	 *
	 * @param array $query with keys 'start', 'search', 'order', 'sort', 'col_filter' and
	 *	'session_list' true: all sessions, false: whole access-log, 'active': only sessions with session-status active (browser, no sync)
	 * @param array &$rows returned rows/competitions
	 * @param array &$readonlys eg. to disable buttons based on acl, not use here, maybe in a derived class
	 * @return int total number of rows
	 */
	function get_rows($query,&$rows,&$readonlys)
	{
		// nextmatch calls this directly via its own ajax menuaction, bypassing index()'s gate below -
		// check the same right here too, keyed by the same 'session_list' flag index() uses
		if ($GLOBALS['egw']->acl->checkAdminDeny($query['session_list'] ? 'current_sessions' : 'access_log_acces', 1))
		{
			throw new Api\Exception\NoPermission();
		}

		// Remember what the list is showing, so ajax_action() can expand a "select all" - it has no
		// $content to read the filters from.  Keyed by which of the two lists it is, since both
		// run through this same method.  Not for the nextmatch's own partial queries (a
		// single-row refresh, a check of known rows): those are narrowed to a few ids and would
		// turn the next "select all" into just those rows.
		if (empty($query['csv_export']))
		{
			Api\Cache::setSession('admin', 'accesslog-'.($query['session_list'] ? 'sessions' : 'log'),
				array_intersect_key($query, array_flip(['search', 'col_filter', 'session_list'])));
		}

		$heartbeat_limit = Api\Session::heartbeat_limit();

		if ($query['session_list'])	// filter active sessions
		{
			$query['col_filter']['lo'] = null;	// not logged out
			$query['col_filter'][0] = Api\Db\SqlFragment::raw('session_dla > '.(int)(time() - $GLOBALS['egw_info']['server']['sessions_timeout']));
			// for push via fallback (no native push) we use the heartbeat (constant polling of notification app)
			if (Api\Json\Push::onlyFallback())
			{
				$active_query = "notification_heartbeat > $heartbeat_limit";
			}
			else
			{
				// for native push we ask the push-server who is active
				$online = (array)Api\Json\Push::online();
				$active_query = $GLOBALS['egw']->db->expression(self::TABLE, ['account_id' => $online]);
			}
			switch((string)$query['session_list'])
			{
				case 'active':	// remove status != 'active', eg. CalDAV/eSync
					$query['col_filter'][1] = Api\Db\SqlFragment::raw($active_query);
					$query['col_filter'][3] = Api\Db\SqlFragment::raw("session_php NOT LIKE '% %'");	// remove blocked, bad login, etc
					break;
				default:
					$query['col_filter'][1] = Api\Db\SqlFragment::raw("(notification_heartbeat IS NULL OR $active_query)");
					break;
			}
			$query['col_filter'][2] = Api\Db\SqlFragment::raw('account_id>0');
		}
		$total = $this->so->get_rows($query,$rows,$readonlys);

		$heartbeat_limit_user = Api\DateTime::server2user($heartbeat_limit, 'ts');

		foreach($rows as &$row)
		{
			$row['sessionstatus'] = 'success';
			if (isset($online) ?
				// we still need to check notification_heartbeat to distinguish from non-interactive session like *DAV
				isset($row['notification_heartbeat']) && in_array($row['account_id'], $online) :
				$row['notification_heartbeat'] > $heartbeat_limit_user)
			{
				$row['sessionstatus'] = 'active';
			}
			if (stripos($row['session_php'],'blocked') !== false ||
				stripos($row['session_php'],'bad login') !== false ||
				strpos($row['session_php'],' ') !== false)
			{
				$row['sessionstatus'] = $row['session_php'];
			}
			if ($row['lo']) {
				$row['total'] = ($row['lo'] - $row['li']) / 60;
				$row['sessionstatus'] = 'logged out';
			}
			// eg. for bad login or password
			if (!$row['account_id']) $row['alt_loginid'] = ($row['loginid']?$row['loginid']:lang('none'));

			// do not allow to kill or select own session
			if ($GLOBALS['egw']->session->sessionid_access_log == $row['sessionid'] && $query['session_list'])
			{
				$row['class'] .= ' rowNoDelete ';
			}
			// do not allow to delete access log off active sessions
			if (!$row['lo'] && $row['session_dla'] > time()-$GLOBALS['egw_info']['server']['sessions_timeout'] &&
				in_array($row['sessionstatus'], array('active', 'success')) && !$query['session_list'])
			{
				$row['class'] .= ' rowNoDelete ';
			}
			$row['sessionstatus'] = lang($row['sessionstatus']);
			unset($row['session_php']);	// for security reasons, do NOT give real PHP sessionid to UI

			$row['os_browser'] = Api\Header\UserAgent::osBrowser($row['user_agent']);
		}
		if ($query['session_list'])
		{
			$rows['no_total'] = $rows['no_lo'] = true;
		}
		$GLOBALS['egw_info']['flags']['app_header'] = lang('Admin').' - '.
			($query['session_list'] ? lang('View sessions') : lang('View Access Log')).
			($query['col_filter']['account_id'] ? ': '.Api\Accounts::username($query['col_filter']['account_id']) : '');

		return $total;
	}

	/**
	 * Display the access log or session list
	 *
	 * @param array $content =null
	 * @param string $msg =''
	 * @param boolean $sessions_list =false
	 */
	function index(?array $content=null, $msg='', $sessions_list=false)
	{

		if (is_array($content)) $sessions_list = $content['nm']['session_list'];

		// check if user has access to requested functionality
		if ($GLOBALS['egw']->acl->checkAdminDeny($sessions_list ? 'current_sessions' : 'access_log_acces', 1))
		{
			$GLOBALS['egw']->redirect_link('/index.php');
		}

		if(!isset($content))
		{
			$content['nm'] = array(
				'get_rows'       =>	'admin.admin_accesslog.get_rows',	// I  method/callback to request the data for the rows eg. 'notes.bo.get_rows'
				'no_filter'      => True,	// I  disable the 1. filter
				'no_filter2'     => True,	// I  disable the 2. filter (params are the same as for filter)
				'no_cat'         => True,	// I  disable the cat-selectbox
				'header_left'    =>	false,	// I  template to show left of the range-value, left-aligned (optional)
				'header_right'   =>	false,	// I  template to show right of the range-value, right-aligned (optional)
				'never_hide'     => True,	// I  never hide the nextmatch-line if less then maxmatch entries
				'lettersearch'   => false,	// I  show a lettersearch
				'start'          =>	0,		// IO position in list
				'order'          =>	'li',	// IO name of the column to sort after (optional for the sortheaders)
				'sort'           =>	'DESC',	// IO direction of the sort: 'ASC' or 'DESC'
				'default_cols'   => '!session_action',	// I  columns to use if there's no user or default pref (! as first char uses all but the named columns), default all columns
				'csv_fields'     =>	false,	// I  false=disable csv export, true or unset=enable it with auto-detected fieldnames,
								//or array with name=>label or name=>array('label'=>label,'type'=>type) pairs (type is a eT widget-type)
				'actions'		=> $this->get_actions($sessions_list),
				'placeholder_actions' => false,
				'row_id'			=> 'sessionid',
			);
			if ((int)$_GET['account_id'])
			{
				$content['nm']['col_filter']['account_id'] = (int)$_GET['account_id'];
			}
			if ($sessions_list)
			{
				$content['nm']['order'] = 'session_dla';
				$content['nm']['options-selectcols'] = array(
					'lo' => false,
					'total' => false,
				);
			}
			$content['nm']['session_list'] = $sessions_list;
		}
		//error_log(__METHOD__. ' accesslog =>' . array2string($content['nm']['selected']));
		if ($content['nm']['action'])
		{
			if ($content['nm']['select_all'])
			{
				// get the whole selection
				$query = array(
					'search' => $content['nm']['search'],
					'col_filter' => $content['nm']['col_filter']
				);

				@set_time_limit(0);			// switch off the execution time limit, as it's for big selections to small
				$query['num_rows'] = -1;	// all
				$all = $readonlys = array();
				$this->get_rows($query,$all,$readonlys);
				$content['nm']['selected'] = array();
				foreach($all as $session)
				{
					$content['nm']['selected'][] = $session[$content['nm']['row_id']];
				}
			}
			if (!count($content['nm']['selected']) && !$content['nm']['select_all'])
			{
				$msg = lang('You need to select some entries first!');
			}
			else
			{
				$success = $failed = $action = $action_msg = null;
				if ($this->action($content['nm']['action'],$content['nm']['selected']
					,$success,$failed,$action_msg,$msg))
				{ // In case of action success
					switch ($action_msg)
					{
						case'deleted':
							$msg = lang('%1 log entries deleted.',$success);
							break;
						case'killed':
							$msg = lang('%1 sessions killed',$success);
					}
				}
				elseif($failed) // In case of action failiure
				{
					switch ($action_msg)
					{
						case'deleted':
							$msg = lang('Error deleting log entry!');
							break;
						case'killed':
							$msg = lang('Permission denied!');
					}
				}
			}
		}

		$content['msg'] = $msg;
		$content['percent'] = 100.0 * $GLOBALS['egw']->db->query(
			'SELECT ((SELECT COUNT(*) FROM '.self::TABLE.' WHERE lo != 0) / COUNT(*)) FROM '.self::TABLE,
			__LINE__,__FILE__)->fetchColumn();

		$tmpl = new Etemplate('admin.accesslog');
		$tmpl->exec('admin.admin_accesslog.index', $content, array(), $readonlys, array(
			'nm' => $content['nm'],
		));
	}

	/**
	 * Delete log entries / kill sessions the list's context menu was opened on
	 *
	 * "Select all" is expanded by re-running get_rows() with the filters it cached for whichever
	 * of the two lists this action belongs to - 'kill' is only offered on the sessions list,
	 * everything else on the access log.  With nothing cached the only safe answer is to do
	 * nothing: an empty query would mean every row the user can see.
	 *
	 * @param string $exec_id eTemplate request this came from, see Nextmatch::validateExecId()
	 * @param string $action 'delete' or 'kill'
	 * @param string[] $selected sessionids
	 * @param bool $all_selected
	 */
	public function ajax_action($exec_id, $action, array $selected, $all_selected=false)
	{
		if (!Api\Etemplate\Widget\Nextmatch::validateExecId($exec_id))
		{
			return;
		}
		// no acting on a list the admin is denied to see: the sessions list for 'kill', the access log otherwise
		if ($GLOBALS['egw']->acl->checkAdminDeny($action === 'kill' ? 'current_sessions' : 'access_log_acces', 1))
		{
			Api\Json\Response::get()->call('egw.message', lang('Permission denied!'), 'error');
			return;
		}
		if ($all_selected)
		{
			$query = Api\Cache::getSession('admin', 'accesslog-'.($action === 'kill' ? 'sessions' : 'log'));
			if (!is_array($query))
			{
				Api\Json\Response::get()->call('egw.message',
					lang('Could not determine the current selection. Nothing was changed, please reload the list and try again.'), 'error');
				return;
			}
			@set_time_limit(0);
			$query['num_rows'] = -1;
			$query['csv_export'] = true;	// do not store this query as what the list shows
			$all = $readonlys = [];
			$this->get_rows($query, $all, $readonlys);
			$selected = array_column($all, 'sessionid');
			// refuse to act on a different number of entries than the list showed the user
			Api\Etemplate\Widget\Nextmatch::checkSelectAllCount($all_selected, count($selected));
		}

		$success = $failed = $action_msg = null;
		if ($this->action($action, $selected, $success, $failed, $action_msg))
		{
			$msg = $action_msg === 'killed' ? lang('%1 sessions killed', $success) :
				lang('%1 log entries deleted.', $success);
		}
		else
		{
			$msg = $action_msg === 'killed' ? lang('Permission denied!') : lang('Error deleting log entry!');
		}
		// Naming the app in the 2nd argument makes egw.refresh() update the list itself.  The
		// alternative - the "message only, a push will carry the change" sentinel - needs
		// something to actually send that push, and nothing does for the access log, so the row
		// would just stay as it was.  The 5th argument (_targetapp) is a real app regardless: it
		// is resolved before egw.refresh()'s msg-only early-return, and a name that is not an app
		// throws in the kdots framework.
		//
		// Only one id fits in that 3rd argument, so the cheap single-row update is only on when
		// exactly one row changed; for anything more it gets no id at all, which reloads the list.
		$single = !$all_selected && count($selected) === 1;
		Api\Json\Response::get()->call('egw.refresh', $msg, 'admin',
			$single ? $selected[0] : null, $single ? 'delete' : null, 'admin', null, null,
			$failed ? 'error' : 'success');
	}

	/**
	 * Apply an action to multiple logs
	 *
	 * @param type $action
	 * @param type $checked
	 * @param type $use_all
	 * @param type $success
	 * @param int $failed
	 * @param type $action_msg
	 * @return type number of failed
	 */
	function action($action,$checked,&$success,&$failed,&$action_msg)
	{
		$success = $failed = 0;
		//error_log(__METHOD__.'selected:' . array2string($checked). 'action:' . $action);
		switch ($action)
		{
			case "delete":
				$action_msg = "deleted";
				// deleting log entries needs the right to see the access log
				if ($GLOBALS['egw']->acl->checkAdminDeny('access_log_acces', 1))
				{
					$failed ++;
					break;
				}
				$del_msg= $this->so->delete(array('sessionid' => $checked));
				if ($checked && $del_msg)
				{
					$success = $del_msg;
				}
				else
				{
					$failed ++;
				}
				break;
			case "kill":
				$action_msg = "killed";
				$sessionid = $checked;
				if (($key = array_search($GLOBALS['egw']->session->sessionid_access_log, $sessionid)))
				{
						unset($sessionid[$key]);	// dont allow to kill own sessions
				}
				if ($GLOBALS['egw']->acl->checkAdminDeny('current_sessions', 8))
				{
					$failed ++;
				}
				else
				{
					foreach((array)$sessionid as $id)
					{
						$GLOBALS['egw']->session->destroy($id);
					}
					$success= count($sessionid);
				}
				break;
		}
		return !$failed;
	}

	/**
	 * Get actions / context menu for index
	 *
	 * Changes here, require to log out, as $content['nm'] get stored in session!
	 *
	 * @return array see nextmatch_widget::egw_actions()
	 */
	private static function get_actions($sessions_list)
	{
		$group = 0;
		if ($sessions_list)
		{
		//	error_log(__METHOD__. $sessions_list);
			$actions= array(
				'kill' => array(
					'caption' => 'Kill',
					'onExecute' => 'javaScript:app.admin.ajax_action',
					'data' => ['menuaction' => 'admin.admin_accesslog.ajax_action'],
					'confirm' => 'Kill this session',
					'confirm_multiple' => 'Kill these sessions',
					'group' => $group,
					'disableClass' => 'rowNoDelete',
				),
			);

		}
		else
		{
			$actions= array(
				'delete' => array(
					'caption' => 'Delete',
					'onExecute' => 'javaScript:app.admin.ajax_action',
					'data' => ['menuaction' => 'admin.admin_accesslog.ajax_action'],
					'confirm' => 'Delete this entry',
					'confirm_multiple' => 'Delete these entries',
					'group' => $group,
					'disableClass' => 'rowNoDelete',
				),
			);
		}
		// Automatic select all doesn't work with only 1 action
		$actions['select_all'] = array(
			'caption' => 'Select all',
			//'checkbox' => true,
			'hint' => 'Select all entries',
			'enabled' => true,
			'shortcut' => array(
				'keyCode'	=>	65, // A
				'ctrl'		=>	true,
				'caption'	=> Etemplate\KeyManager::shortcut_caption(Etemplate\KeyManager::A,false,true)
			),
			'group' => $group++,
		);
		// with "select all" action() expands the selection itself from the list's query, so the
		// client does not have to fetch the ids of all rows first
		return Api\Etemplate\Widget\Nextmatch::flagServerSelectAll($actions, ['javaScript:app.admin.ajax_action']);
	}

	/**
	 * Display session list
	 *
	 * @param ?array $content =null
	 * @param string $msg =''
	 */
	function sessions(?array $content=null, $msg='')
	{
		return $this->index($content, $msg, true);
	}
}