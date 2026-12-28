<?php
/**
 * EGroupware Api: Access token for limited user access instead of passwords
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage auth
 * @author Ralf Becker <rb@egroupware.org>
 * @copyright (c) 2023 by Ralf Becker <rb@egroupware.org>
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Auth;

use EGroupware\Api;

/**
 * Token can be used instead of password to create sessions, which are:
 * - optionally more limited in the allowed apps than the user
 * - can be created to be valid to impersonate arbitrary user e.g. for REST API
 */
class Token extends APi\Storage\Base
{
	const APP = 'api';
	const TABLE = 'egw_tokens';
	const PREFIX = 'token';
	const TOKEN_REGEXP = '/^'.self::PREFIX.'(\d+)_(.*)$/';

	/**
	 * Sentinel prefix stored in token_hash for a row representing a Stalwart-native app-password
	 * (Admin/Preferences > Application passwords > "Stalwart direct access") instead of a real
	 * password_hash() output - no schema change: token_hash is never read back as anything other
	 * than a password_verify() input (see isStalwartHash()/stalwartId(), and authenticate()'s own
	 * TOKEN_REGEXP, which structurally can never match Stalwart's own "app_..." secret format, so
	 * this sentinel can never accidentally authenticate as an EGroupware token either).
	 */
	const STALWART_PREFIX = 'stalwart:';

	/**
	 * Constructor
	 * @throws Api\Exception\WrongParameter
	 */
	public function __construct()
	{
		parent::__construct(self::APP, self::TABLE, null, '', true, 'object');
		$this->convert_all_timestamps();
	}

	/**
	 * Check if given token / password looks like a token
	 *
	 * @param string $token
	 * @return bool
	 */
	public static function isToken(string $token)
	{
		return (bool)preg_match(self::TOKEN_REGEXP, $token);
	}

	/**
	 * Authenticate a user with a token
	 *
	 * @param string $user
	 * @param ?string $token must start with "token<token_id>:", or function will return null
	 * @param ?array& $limits on return limits of token
	 * @param ?string& $token_hash on return the verified token's current hash, to detect a later regenerated secret
	 * @return bool|null null: $token is no token, probably a password, false: invalid token, true: valid token for $user
	 */
	public static function authenticate(string $user, ?string $token, array& $limits=null, ?string &$token_hash=null)
	{
		$token_hash = null;
		if (!$token || !preg_match(self::TOKEN_REGEXP, $token, $matches))
		{
			return null;    // not a token
		}
		try {
			$log_passwd = substr($token, 0, strlen(self::PREFIX)+1+strlen($matches[1]));
			$log_passwd .= str_repeat('*', strlen($token)-strlen($log_passwd));
			// never authenticate an empty username
			if (trim($user) === '')
			{
				Api\Auth::log(__METHOD__."('$user', '$log_passwd', ...) returned false (empty username)");
				return false;
			}
			$account_id = (int)Api\Accounts::getInstance()->name2id($user, 'account_lid', 'u');
			// token owner and revocation are verified explicitly below
			$data = self::getInstance()->read([
				'token_id' => $matches[1],
				Api\Db\SqlFragment::raw('(token_valid_until IS NULL OR token_valid_until > NOW())')
			]);
			if (!empty($data['token_revoked']) ||
				!empty($data['account_id']) && (int)$data['account_id'] !== $account_id)
			{
				Api\Auth::log(__METHOD__."('$user', '$log_passwd', ...) returned false (token revoked or not for this user)");
				return false;
			}
			if (!password_verify($matches[2], $data['token_hash']))
			{
				Api\Auth::log(__METHOD__."('$user', '$log_passwd', ...') returned false (no active token found)");
				return false;   // invalid token password
			}
			$limits = $data['token_limits'];
			$token_hash = $data['token_hash'];
			Api\Auth::log(__METHOD__."('$user', '$log_passwd', ...) returned true");
			return true;
		}
		catch (Api\Exception\NotFound $e) {
			Api\Auth::log(__METHOD__."('$user', '$log_passwd, ...) returned false: ".$e->getMessage());
			return false;   // token not found
		}
	}

	/**
	 * Re-check the current state (revoked/expired/deleted) of an already authenticated token,
	 * without re-verifying the password hash
	 *
	 * @param string $user
	 * @param ?string $token must start with "token<token_id>_", or method returns null
	 * @param ?array& $limits on return limits of token
	 * @param ?string $expected_hash if given, must still match the token's current hash, to catch a secret
	 *  regenerated after the session was created (the regenerated token is otherwise still "valid", just a
	 *  different secret)
	 * @return bool|null null: $token is no token, false: token no longer valid, true: still valid
	 */
	public static function reverifyState(string $user, ?string $token, array& $limits=null, ?string $expected_hash=null)
	{
		if (!$token || !preg_match(self::TOKEN_REGEXP, $token, $matches))
		{
			return null;    // not a token
		}
		try {
			$data = self::getInstance()->read(['token_id' => (int)$matches[1]]);
		}
		catch (Api\Exception\NotFound $e) {
			return false;   // token deleted
		}
		if (!empty($data['token_revoked']) ||
			!empty($data['token_valid_until']) && Api\DateTime::to($data['token_valid_until'], 'ts') <= time())
		{
			return false;   // token revoked or expired
		}
		if (isset($expected_hash) && !hash_equals($data['token_hash'], $expected_hash))
		{
			return false;   // token secret was regenerated since this session started
		}
		$account_id = (int)Api\Accounts::getInstance()->name2id($user, 'account_lid', 'u');
		if (!empty($data['account_id']) && (int)$data['account_id'] !== $account_id)
		{
			return false;   // token bound to a different account
		}
		$limits = $data['token_limits'];
		return true;
	}

	/**
	 * Create a token and return it
	 *
	 * @param int $account_id
	 * @param ?\DateTimeInterface $until
	 * @param ?string $remark
	 * @param ?array $limits app-name => rights pairs, run rights are everything evaluation to true,
	 * the rights can be an array with more granulate rights, but the app needs to check this itself!
	 * @return array full token record plus token under key "token"
	 * @throws Api\Exception\NoPermission\Admin if non-admin user tries to create token for anyone else
	 * @throws Api\Exception\NotFound if token_id does NOT exist
	 * @throws Api\Db\Exception if token could not be stored
	 */
	public static function create(int $account_id, ?\DateTimeInterface $until=null, ?string $remark=null, ?array $limits=null): array
	{
		if (empty($GLOBALS['egw_info']['user']['apps']['admin']))
		{
			$account_id = $GLOBALS['egw_info']['user']['account_id'];
		}
		$inst = self::getInstance();
		$inst->init([
			'account_id' => $account_id,
			'new_token' => true,
			'token_valid_until' => $until,
			'token_remark' => $remark,
			'token_limits' => $limits,
		]);
		$inst->save();

		return $inst->data;
	}

	/**
	 * Revoke or (re-)activate a token
	 *
	 * @param int $token_id
	 * @param bool $revoke true: revoke, false: (re-)activate
	 * @throws Api\Exception\NoPermission\Admin if non-admin user tries to create token for anyone else
	 * @throws Api\Exception\NotFound if token_id does NOT exist
	 * @throws Api\Db\Exception if token could not be stored
	 */
	public static function revoke(int $token_id, bool $revoke=true)
	{
		$inst = self::getInstance();
		$inst->read($token_id);
		// same check save() does below, but here, BEFORE a Stalwart app-password is destroyed
		// (permanently, with no "reactivate") - save()'s own check is too late for that
		if (empty($GLOBALS['egw_info']['user']['apps']['admin']) &&
			$inst->data['account_id'] != $GLOBALS['egw_info']['user']['account_id'])
		{
			throw new Api\Exception\NoPermission\Admin();
		}
		$stalwartError = null;
		if (self::isStalwartHash($inst->data['token_hash']))
		{
			if (!$revoke)
			{
				// Stalwart's AppPassword/set destroy is permanent - there is no "reactivate" on
				// its side, so the local "activate" action must never be offered for this row
				throw new Api\Exception(lang('A Stalwart app-password cannot be reactivated once revoked'));
			}
			try {
				[$stalwart, $email] = self::stalwartAccount((int)$inst->data['account_id']);
				$stalwart->revokeAppPassword($email, self::stalwartId($inst->data['token_hash']));
			}
			catch (\Throwable $e) {
				// never let a Stalwart-side failure block the local revoke - but don't swallow it
				// either, see the rethrow below (after the local revoke has happened regardless)
				_egw_log_exception($e);
				$stalwartError = $e;
			}
		}
		$ret = $inst->save([
			'token_revoked_by' => $GLOBALS['egw_info']['user']['account_id'],
			'token_revoked' => $revoke ? $inst->now : null,
		]);
		if ($stalwartError)
		{
			throw new Api\Exception(lang('Token revoked locally, but Stalwart could not be reached to revoke it there too - please check manually').': '.$stalwartError->getMessage());
		}
		return $ret;
	}

	/**
	 * Is $token_hash a Stalwart-app-password sentinel (see STALWART_PREFIX), rather than a real
	 * password_hash() output?
	 *
	 * @param ?string $token_hash
	 * @return bool
	 */
	public static function isStalwartHash(?string $token_hash) : bool
	{
		return $token_hash && str_starts_with($token_hash, self::STALWART_PREFIX);
	}

	/**
	 * Extract the Stalwart AppPassword id from a token_hash sentinel
	 *
	 * @param ?string $token_hash
	 * @return ?string null if $token_hash isn't a Stalwart sentinel (see isStalwartHash())
	 */
	public static function stalwartId(?string $token_hash) : ?string
	{
		return self::isStalwartHash($token_hash) ? substr($token_hash, strlen(self::STALWART_PREFIX)) : null;
	}

	/**
	 * Resolve the Stalwart admin-connected SMTP server plus $account_id's own mail identity on
	 * the shared Stalwart account - shared by save()'s new_stalwart_token branch and revoke()'s
	 * Stalwart-destroy call.
	 *
	 * @param int $account_id target EGroupware user
	 * @return array [Api\Mail\Smtp\Stalwart, string $email]
	 * @throws Api\Exception if no Stalwart-backed shared account is configured, or that account's
	 *  own SMTP server isn't actually a Mail\Smtp\Stalwart (acc_imap_type/acc_smtp_type are set
	 *  together by the Stalwart wizard in practice, but not strictly guaranteed)
	 */
	private static function stalwartAccount(int $account_id) : array
	{
		if (!($accId = Api\Mail\Account::globalStalwartAccountId()))
		{
			throw new Api\Exception(lang('No Stalwart-backed mail account is configured for this installation'));
		}
		$account = Api\Mail\Account::read($accId, $account_id);
		$smtp = $account->smtpServer();
		if (!($smtp instanceof Api\Mail\Smtp\Stalwart))
		{
			throw new Api\Exception(lang('The Stalwart mail account is not configured with a matching Stalwart SMTP server'));
		}
		// NOT $account->ident_email: a shared/"multiple" account like this one has no fixed
		// identity of its own (it's deliberately empty in the identities table, only ever filled
		// in per-viewer by Mailer::setAccount()'s own read_identity() call) - the user's own
		// account_email is what identifies them as a Stalwart principal on this shared account,
		// the same value other Stalwart call sites already pass (see eg. syncGroupMailingList())
		$email = Api\Accounts::id2name($account_id, 'account_email');
		if (!$email)
		{
			throw new Api\Exception\NotFound(lang('No Stalwart account for').' '.Api\Accounts::id2name($account_id));
		}
		return [$smtp, $email];
	}

	/**
	 * saves the content of data to the db
	 *
	 * @param array $keys =null if given $keys are copied to data before saveing => allows a save as
	 * @param string|array $extra_where =null extra where clause, eg. to check an etag, returns true if no affected rows!
	 * @return int|boolean 0 on success, or errno != 0 on error, or true if $extra_where is given and no rows affected
	 * @throws Api\Exception\NoPermission\Admin if non-admin user tries to create token for anyone else
	 * @throws Api\Db\Exception if token could not be stored
	 */
	function save($keys=null,$extra_where=null)
	{
		if (is_array($keys) && count($keys)) $this->data_merge($keys);

		if (empty($GLOBALS['egw_info']['user']['apps']['admin']) && $this->data['account_id'] != $GLOBALS['egw_info']['user']['account_id'])
		{
			throw new Api\Exception\NoPermission\Admin();
		}

		if (empty($this->data['token_id']))
		{
			$this->data['token_created_by'] = $GLOBALS['egw_info']['user']['account_id'];
			$this->data['token_created'] = $this->now;
		}
		else
		{
			$this->data['token_updated_by'] = $GLOBALS['egw_info']['user']['account_id'];
			$this->data['token_updated'] = $this->now;
		}
		if (!empty($keys['new_token']))
		{
			$token = Api\Auth::randomstring(16);
			$this->data['token_hash'] = password_hash($token, PASSWORD_DEFAULT);
			$this->data['token_revoked'] = null;
		}
		// sibling of new_token above, for "Stalwart direct access" instead of an EGroupware token -
		// Stalwart itself generates/hashes the real secret, we only ever learn it once, right here
		elseif (!empty($keys['new_stalwart_token']))
		{
			[$stalwart, $email] = self::stalwartAccount((int)$this->data['account_id']);
			// call Stalwart FIRST, only write our own row if it actually succeeds - never leave a
			// local record with no real backing credential
			// Stalwart rejects an empty description ("Invalid value for property", properties:
			// ["description"]) - the remark is optional on our side, so fall back to something
			// non-empty rather than making it required just for this
			$stalwartResult = $stalwart->createAppPassword($email,
				(string)($this->data['token_remark'] ?? '') !== '' ? $this->data['token_remark'] : lang('EGroupware app-password'),
				$this->data['token_valid_until'] ?? null);
			$this->data['token_hash'] = self::STALWART_PREFIX.$stalwartResult['id'];
			$this->data['token_limits'] = null;	// EGroupware app-scoping doesn't apply to this credential at all
			$this->data['token_revoked'] = null;
		}
		// a token revoked by someone else (an admin) can only be re-activated by an admin
		if (empty($GLOBALS['egw_info']['user']['apps']['admin']) && !empty($this->data['token_id']) &&
			empty($this->data['token_revoked']) &&
			($stored = (clone $this)->read($this->data['token_id'])) && !empty($stored['token_revoked']) &&
			$stored['token_revoked_by'] != $GLOBALS['egw_info']['user']['account_id'])
		{
			throw new Api\Exception\NoPermission\Admin();
		}
		if (($ret = parent::save(null, $extra_where)))
		{
			throw new Api\Db\Exception(lang('Error storing token'));
		}
		if (isset($token))
		{
			$this->data['token'] = self::PREFIX.$this->data['token_id'].'_'.$token;
		}
		elseif (isset($stalwartResult))
		{
			$this->data['token'] = $stalwartResult['secret'];       // shown once, as-is - Stalwart's own secret
			$this->data['token_user'] = $stalwartResult['username']; // shown alongside it - the Stalwart login name
		}
		return $ret;
	}

	/**
	 * reads row matched by key and puts all cols in the data array
	 *
	 * @param array $keys array with keys in form internalName => value, may be a scalar value if only one key
	 * @param string|array $extra_cols ='' string or array of strings to be added to the SELECT, eg. "count(*) as num"
	 * @param string $join ='' sql to do a join, added as is after the table-name, eg. ", table2 WHERE x=y" or
	 * @return array data if row could be retrieved
	 * @throws Api\Exception\NotFound if entry was NOT found
	 */
	function read($keys,$extra_cols='',$join='')
	{
		if (!($data = parent::read($keys, $extra_cols, $join)))
		{
			throw new Api\Exception\NotFound();
		}
		return $data;
	}

	/**
	 * Convert limits to allowed apps
	 *
	 * @param array|null $limits
	 * @return array of app-names
	 */
	public static function limits2apps(?array $limits=null): array
	{
		return $limits ? array_keys(array_filter($limits)) : [];
	}

	/**
	 * Convert apps to (default, value === true) limits
	 *
	 * @param array $apps
	 * @return array|null
	 */
	public static function apps2limits(array $apps): ?array
	{
		return $apps ? array_combine($apps, array_fill(0, count($apps), true)) : null;
	}

	/**
	 * Changes the data from the db-format to your work-format
	 *
	 * @param array $data =null if given works on that array and returns result, else works on internal data-array
	 * @return array
	 */
	function db2data($data=null)
	{
		if (($intern = !is_array($data)))
		{
			$data =& $this->data;
		}

		if (is_string($data['token_limits']))
		{
			$data['token_limits'] = json_decode($data['token_limits'], true);
		}

		return parent::db2data($intern ? null : $data);	// important to use null, if $intern!
	}

	/**
	 * Changes the data from your work-format to the db-format
	 *
	 * @param array $data =null if given works on that array and returns result, else works on internal data-array
	 * @return array
	 */
	function data2db($data=null)
	{
		if (($intern = !is_array($data)))
		{
			$data =& $this->data;
		}

		if (is_array($data['token_limits']))
		{
			$data['token_limits'] = $data['token_limits'] ? json_encode($data['token_limits']) : null;
		}

		return parent::data2db($intern ? null : $data);
	}

	private static self $instance;
	public static function getInstance()
	{
		if (!isset(self::$instance))
		{
			self::$instance = new self();
		}
		return self::$instance;
	}
}