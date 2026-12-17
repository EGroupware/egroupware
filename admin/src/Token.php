<?php
/**
 * EGroupware - Admin - Application passwords / tokens
 *
 * @link https://www.egroupware.org
 * @author Ralf Becker <rb-AT-egroupware.org>
 * @package admin
 * @copyright (c) 2023 by Ralf Becker <rb-AT-egroupware.org>
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Admin;

use EGroupware\Api;

class Token
{
	const APP = 'admin';

	/**
	 * Methods callable via menuaction GET parameter
	 *
	 * @var array
	 */
	public $public_functions = [
		'index' => true,
		'edit'  => true,
	];

	/**
	 * Instance of our business object
	 *
	 * @var Api\Auth\Token
	 */
	protected $token;

	/**
	 * Constructor
	 */
	public function __construct()
	{
		$this->token = new Api\Auth\Token();
	}

	/**
	 * Allow to use only (preexisting, admin-created) templates to create new token
	 *
	 * @return bool
	 */
	public static function templatesOnly()
	{
		return static::APP !== 'admin' &&
			!empty($GLOBALS['egw_info']['server']['limit_application_password_templates']) &&
			array_intersect($GLOBALS['egw']->accounts->memberships($GLOBALS['egw_info']['user']['account_id'], true),
				(array)$GLOBALS['egw_info']['server']['limit_application_password_templates']);
	}

	/**
	 * Edit or add a token
	 *
	 * @param ?array $content =null
	 */
	public function edit(?array $content=null)
	{
		$readonlys = [];
		if (!is_array($content))
		{
			if (!empty($_GET['token_id']))
			{
				if (!($content = $this->token->read(['token_id' => $_GET['token_id']])))
				{
					Api\Framework::window_close(lang('Token not found!'));
				}
				// same ownership check save() already enforces on write - a template (no owner,
				// account_id empty) stays readable by anyone, matching the template-detection
				// below and templatesOnly()'s own intent
				if (empty($GLOBALS['egw_info']['user']['apps']['admin']) && !empty($content['account_id']) &&
					$content['account_id'] != $GLOBALS['egw_info']['user']['account_id'])
				{
					Api\Framework::window_close(lang('Permission denied!'));
				}
				// opening a template outside admin app
				if (static::APP !== 'admin' && !$content['account_id'] && empty($content['token_hash']) && empty($content['token_revoked']))
				{
					$content['new_token'] = $content['from_template'] = true;
					// treat valid_until as relative to creation date
					if (!empty($content['token_valid_until']))
					{
						$content['token_valid_until'] = new Api\DateTime(time()+strtotime($content['token_valid_until'])-strtotime($content['token_created']));
					}
					unset($content['token_id'], $content['token_created'], $content['token_remark']);
				}
				// if only templates are allowed, we assume all existing tokens are from templates, and NOT editable
				elseif ($this->templatesOnly())
				{
					$content['from_template'] = true;
				}
			}
			elseif($this->templatesOnly())
			{
				Api\Framework::window_close(lang('Permission denied!'));
			}
			else
			{
				$content = $this->token->init()+['new_token' => true];
			}
			if (static::APP !== 'admin')
			{
				Api\Translation::add_app('admin');
			}
		}
		elseif (!empty($content['button']))
		{
			$button = key($content['button'] ?? []);
			unset($content['button']);

			if ($button !== 'cancel' && static::APP !== 'admin' &&
				!(new Api\Auth($GLOBALS['egw_info']['server']['auth_type_security'] ??
					$GLOBALS['egw_info']['server']['auth_type'] ??
					$GLOBALS['egw_info']['server']['account_repository'] ?? 'sql'))->authenticate($GLOBALS['egw_info']['user']['account_lid'], $content['password']))
			{
				Api\Etemplate::set_validation_error('password', lang('Password is invalid'));
				$button = null;
			}
			try {
				switch($button)
				{
					case 'save':
					case 'apply':
						// "Stalwart direct access" is only ever offered/honoured for a genuinely
						// NEW token - re-checked server-side (not just trusting the template's own
						// hidden="!@stalwart_available" guard) and mutually exclusive with the
						// EGroupware-app scoping below, never both for the same row
						if (!empty($content['token_stalwart']) && empty($content['token_id']) &&
							Api\Mail\Account::globalStalwartAccountId())
						{
							$content['new_stalwart_token'] = true;
							$content['token_limits'] = null;
							// 'new_token' still defaults to true from the initial add-token render
							// (see the GET branch above) and the "Generate new token" checkbox, though
							// disabled by the template's own onchange once "Stalwart direct access" is
							// checked, still submits that stale true value - without clearing it here,
							// Api\Auth\Token::save()'s own "if new_token ... elseif new_stalwart_token"
							// picks the EGroupware-token branch first, silently ignoring this one
							$content['new_token'] = false;
							$button = 'apply';  // must not close window to show the secret
							if (empty($GLOBALS['egw_info']['user']['apps']['admin']) || static::APP !== 'admin')
							{
								$content['account_id'] = $GLOBALS['egw_info']['user']['account_id'];
							}
						}
						else
						{
							$content['token_limits'] = Api\Auth\Token::apps2limits($content['token_apps']);
							if (empty($content['token_id']) && static::APP !== 'admin' || $content['new_token'])
							{
								$content['new_token'] = true;
								$button = 'apply';  // must not close window to show token
								if (empty($GLOBALS['egw_info']['user']['apps']['admin']) || static::APP !== 'admin')
								{
									$content['account_id'] = $GLOBALS['egw_info']['user']['account_id'];
								}
							}
						}
						$this->token->save($content);
						if (static::APP === 'admin')
						{
							Api\Framework::refresh_opener(empty($content['new_token']) && empty($content['new_stalwart_token']) ? lang('Token saved.') : lang('Token created.'),
								self::APP, $this->token->data['token_id'],'edit');
						}
						else
						{
							// we need to refresh the token-NM not just one from the many in the security popup!
							Api\Json\Response::get()->call('app.preferences.refreshToken',
								empty($content['new_token']) && empty($content['new_stalwart_token']) ? lang('Token saved.') : lang('Token created.'), 'success');
						}
						unset($content['new_token'], $content['new_stalwart_token']);
						$content = array_merge($content, $this->token->data);
						if ($button === 'save')
						{
							Api\Framework::window_close();	// does NOT return
						}
						break;

					case 'delete':
						$this->token->revoke($content['token_id']);
						Api\Framework::refresh_opener(lang('Token revoked.'),
								self::APP, $content['token_id'], 'update');
						Api\Framework::window_close();	// does NOT return
						break;

					case 'cancel':
						Api\Framework::window_close();	// does NOT return
						break;
				}
			}
			catch(\Exception $e) {
				Api\Framework::message($e->getMessage(), 'error');
			}
		}
		// if token is from template: all fields, but buttons and password are readonly
		if (!empty($content['from_template']))
		{
			$readonlys['__ALL__'] = true;
			$readonlys['new_token'] = empty($content['token_hash']);
			$readonlys['button[save]'] = $readonlys['button[apply]'] = $readonlys['button[cancel]'] =
				$readonlys['password'] = $readonlys['token_remark'] = $readonlys['copy_token'] = false;
		}
		$content['token_apps'] = Api\Auth\Token::limits2apps($content['token_limits']);
		$content['admin'] = !empty($GLOBALS['egw_info']['user']['apps']['admin']) && static::APP === 'admin';
		if (empty($content['account_id'])) $content['account_id'] = '';
		// only ever offered for a NEW token (see the save-branch's own comment); once a row exists,
		// whether it's a Stalwart row is a fixed, readonly fact, never retroactively toggled
		$content['stalwart_available'] = (bool)Api\Mail\Account::globalStalwartAccountId();
		$content['token_stalwart'] = Api\Auth\Token::isStalwartHash($content['token_hash'] ?? null);
		$readonlys += [
			'button[delete]' => !$content['token_id'],
			'account_id' => empty($GLOBALS['egw_info']['user']['apps']['admin']) || static::APP !== 'admin',
			'token_stalwart' => !empty($content['token_id']),
		];
		$GLOBALS['egw_info']['flags']['app_header'] = empty($content['token_id']) ? lang('Add token') : lang('Edit token');
		$tmpl = new Api\Etemplate(self::APP.'.token.edit');
		$tmpl->exec(static::APP.'.'.static::class.'.edit', $content, [], $readonlys, $content, 2);
	}

	/**
	 * Fetch rows to display
	 *
	 * @param array $query with keys 'start', 'search', 'order', 'sort', 'col_filter'
	 *	For other keys like 'filter', 'cat_id' you have to reimplement this method in a derived class.
	 * @param array &$rows returned rows/competitions
	 * @param array &$readonlys eg. to disable buttons based on acl, not use here, maybe in a derived class
	 * @param string $join ='' sql to do a join, added as is after the table-name, eg. ", table2 WHERE x=y" or
	 *	"LEFT JOIN table2 ON (x=y)", Note: there's no quoting done on $join!
	 * @param boolean $need_full_no_count =false If true an unlimited query is run to determine the total number of rows, default false
	 * @param mixed $only_keys =false, see search
	 * @param string|array $extra_cols =array()
	 * @return int total number of rows
	 */
	function get_rows($query,&$rows,&$readonlys,$join='',$need_full_no_count=false,$only_keys=false,$extra_cols=array())
	{
		// do NOT show all users or other users to non-admin or regular user UI
		// show templates (account_id=0 AND token_hash='')
		if (empty($GLOBALS['egw_info']['user']['apps']['admin']) || static::APP !== 'admin')
		{
			$query['col_filter'][] = Api\Db\SqlFragment::raw("(account_id=0 AND token_hash='' AND token_revoked IS NULL OR account_id=".(int)$GLOBALS['egw_info']['user']['account_id'].')');
		}
		// sort revoked token behind active ones
		if (empty($query['order']) || $query['order'] === 'token_id')
		{
			$order_by = 'token_revoked IS NOT NULL,token_id '.($query['sort'] ?? 'DESC').',token_revoked '.($query['sort'] ?? 'DESC');
		}
		else
		{
			$order_by = $query['order'].' '.$query['sort'];
		}
		$rows = $this->token->search($query['critera'] ?? '', $only_keys, $order_by, $extra_cols,
			'',false, 'AND',$query['num_rows']?array((int)$query['start'],$query['num_rows']):(int)$query['start'],
			$query['col_filter'],$join,$need_full_no_count) ?: [];
		foreach($rows as &$row)
		{
			// "stalwart" isn't a real EGroupware app - tokens.xet's token_apps et2-select-app has a
			// matching static <option value="stalwart"> so readonly rendering still shows a label
			if (($row['token_stalwart'] = Api\Auth\Token::isStalwartHash($row['token_hash'])))
			{
				$row['token_apps'] = ['stalwart'];
			}
			else
			{
				$row['token_apps'] = Api\Auth\Token::limits2apps($row['token_limits']);
			}
			if ($row['token_revoked'])
			{
				// 'stalwart' class additionally disables the 'activate' action for these rows
				// (see get_actions()) - Stalwart's own AppPassword destroy is permanent, there is
				// no "reactivate" to offer once revoked
				$row['class'] = 'revoked rowInactive'.($row['token_stalwart'] ? ' stalwart' : '');
			}
			elseif (!$row['account_id'] && empty($row['token_hash']))
			{
				$row['class'] = 'template';
			}
			// only a revoked token can be activated, and only an admin can re-activate a token
			// someone else revoked, see Api\Auth\Token::save()
			if (!$row['token_revoked'] || empty($GLOBALS['egw_info']['user']['apps']['admin']) &&
				$row['token_revoked_by'] != $GLOBALS['egw_info']['user']['account_id'])
			{
				$row['class'] = trim(($row['class'] ?? '').' rowNoActivate');
			}
		}
		return $this->token->total;
	}

	/**
	 * Index
	 *
	 * @param ?array $content =null
	 */
	public function index(?array $content=null)
	{
		if (!is_array($content) || empty($content['token']))
		{
			$content = [
				'token' => self::get_nm_options(),
			];
		}
		elseif(!empty($content['token']['action']))
		{
			try {
				Api\Framework::message(
					self::action($content['token']['action'], $content['token']['selected'])
				);
			}
			catch (\Exception $ex) {
				Api\Framework::message($ex->getMessage(), 'error');
			}
		}
		$tmpl = new Api\Etemplate(self::APP.'.tokens');
		$tmpl->exec(self::APP.'.'.self::class.'.index', $content, [
			'account_id' => ['0' => lang('All users')]
		],          [], ['token' => $content['token']]);
	}

	/**
	 * Options for NM widget
	 *
	 * @return array
	 */
	protected static function get_nm_options()
	{
		return [
			'get_rows'       =>	static::APP.'.'.static::class.'.get_rows',
			'no_filter'      => true,	// disable the diverse filters we not (yet) use
			'no_filter2'     => true,
			'no_cat'         => true,
			'order'          =>	'token_id',// IO name of the column to sort after (optional for the sortheaders)
			'sort'           =>	'DESC',// IO direction of the sort: 'ASC' or 'DESC'
			'row_id'         => 'token_id',
			'actions'        => self::get_actions(static::APP),
			'placeholder_actions' => array('add'),
		];
	}

	/**
	 * Return actions for cup list
	 *
	 * @param array $cont values for keys license_(nation|year|cat)
	 * @return array
	 */
	public static function get_actions(string $app='admin')
	{
		$actions = [
			'edit' => [
				'caption' => 'Edit',
				'default' => true,
				'allowOnMultiple' => false,
				'url' => 'menuaction='.self::APP.'.'.self::class.'.edit&token_id=$id',
				'popup' => '640x480',
				'group' => $group=0,
			],
			'add' => [
				'caption' => 'Create',
				'url' => 'menuaction='.self::APP.'.'.self::class.'.edit',
				'popup' => '640x400',
				'group' => $group,
			],
			'activate' => [
				'caption' => 'Activate',
				'confirm' => 'Active this token again',
				// 'stalwart': a revoked Stalwart app-password can never be reactivated - Stalwart's
				// own AppPassword destroy is permanent (see Api\Auth\Token::revoke()'s own guard)
				'disableClass' => ['rowNoActivate', 'stalwart'],
				'group' => $group=5,
				'onExecute' => 'javaScript:app.'.$app.'.ajax_action',
				// the list is shown from two apps, so the endpoint has to be named per app: a
				// menuaction is rejected unless its app matches the class's own namespace, and
				// json.php additionally requires the caller to HAVE that app - a preferences-only
				// user has no admin
				'data' => ['menuaction' => static::APP.'.'.static::class.'.ajax_action'],
			],
			'revoke' => [
				'caption' => 'Revoke',
				'confirm' => 'Revoke this token',
				'icon' => 'delete',
				'disableClass' => static::APP !== 'admin' ? ['template', 'revoked'] : 'revoked',
				'group' => $group,
				'onExecute' => 'javaScript:app.'.$app.'.ajax_action',
				'data' => ['menuaction' => static::APP.'.'.static::class.'.ajax_action'],
			],
		];
		if ($app === 'preferences')
		{
			foreach([
		        'edit' => 'app.preferences.editToken',
		        'add' => 'app.preferences.addToken',
			] as $action => $exec)
			{
				$actions[$action]['onExecute'] = 'javaScript:'.$exec;
				unset($actions[$action]['url'], $actions[$action]['popup']);
			}
		}
		// are users allowed to create arbitrary tokens (and edit them), or only new ones from templates
		if (self::templatesOnly())
		{
			$actions['add'] = [
				'caption' => 'Create',
				'enableClass' => 'template',
			]+$actions['edit'];

			$actions['edit']['disableClass'] = 'template';
		}
		return $actions;
	}

	/**
	 * Activate or revoke the tokens the list's context menu was opened on
	 *
	 * Acts on exactly the ids it is handed: the client's "all selected" flag, sent as a further
	 * argument, is ignored, so "select all" covers the rows the client sent and nothing more.
	 *
	 * @param string $exec_id eTemplate request this came from - the only thing saying the caller
	 *	had one of our pages open, see Nextmatch::validateExecId()
	 * @param string $action
	 * @param string[] $selected token_ids
	 */
	public static function ajax_action($exec_id, $action, array $selected)
	{
		if (!Api\Etemplate\Widget\Nextmatch::validateExecId($exec_id))
		{
			return;
		}
		$failed = false;
		try {
			$msg = static::action($action, $selected);
		}
		catch (\Exception $e) {
			$msg = $e->getMessage();
			$failed = true;
		}
		// Naming the app in the 2nd argument makes egw.refresh() update the list itself.  The
		// alternative - the "message only, a push will carry the change" sentinel - needs
		// something to actually send that push, and nothing does for tokens, so the row would
		// just stay as it was.  The 5th argument (_targetapp) is a real app regardless: it is
		// resolved before egw.refresh()'s msg-only early-return, and a name that is not an app
		// throws in the kdots framework.
		//
		// Only one id fits in that 3rd argument, so the cheap single-row update is only on when
		// exactly one row changed; for anything more it gets no id at all, which reloads the list.
		$single = count($selected) === 1;
		Api\Json\Response::get()->call('egw.refresh', $msg, static::APP,
			$single ? $selected[0] : null, $single ? 'update' : null, static::APP, null, null,
			$failed ? 'error' : 'success');
	}

	/**
	 * Execute action on list
	 *
	 * @param string $action
	 * @param array|int $selected
	 * @returns string with success message
	 * @throws Api\Exception\AssertionFailed
	 */
	protected static function action($action, $selected)
	{
		$success = 0;
		try {
			switch($action)
			{
				case 'revoke':
				case 'activate':
					$revoke = $action === 'revoke';
					foreach($selected as $token_id)
					{
						Api\Auth\Token::revoke($token_id, $revoke);
						++$success;
					}
					return lang('%1 token %2.', $success, $revoke ? lang('revoked') : lang('activated again'));

				default:
					throw new Api\Exception\AssertionFailed('To be implemented ;)');
			}
		}
		catch(\Exception $e) {
			if ($success) {
				$e = new \Exception($e->getMessage().', '.lang('%1 successful', $success), $e);
			}
			throw $e;
		}
	}
}