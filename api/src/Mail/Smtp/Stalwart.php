<?php
/**
 * EGroupware Api: SMTP configuration for Stalwart
 *
 * Creates, updates and deletes mail accounts in Stalwart.
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @author Ralf Becker <rb@egroupware.org>
 * @copyright (c) 2026 by Ralf Becker <rb@egroupware.org>
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Mail\Smtp;

use EGroupware\Api;
use EGroupware\Api\Mail;
use EGroupware\Api\Mail\Jmap\Http as JmapHttp;

/**
 * This class trys reading mail-accounts first from Stalwart,
 * and if not found there from the SQL DB / parent.
 *
 * When storing account-date it will be stored in Stalwart and the DB.
 */
class Stalwart extends Sql
{
	/**
	 * Label shown in EMailAdmin
	 */
	const DESCRIPTION = 'Stalwart';

	/**
	 * true: an alias, which is the email address of an other account, is skipped (in favor of the account), instead of
	 * giving an error. Used by the REST API, eg. the migration to Stalwart must not fail because of that.
	 */
	public static bool $skipTakenAliases = false;

	/**
	 * Warnings (translated messages) of skipped aliases, see self::$skipTakenAliases
	 *
	 * @var string[]
	 */
	public static array $warnings = [];

	/**
	 * Maximum number of tries to create or update an account, while fixing the reported problems (taken email address, locale)
	 */
	const MAX_RETRIES = 10;

	/**
	 * Capabilities of this class (pipe-separated): default, forward
	 */
	const CAPABILITIES = 'default';

	/**
	 * @var JmapHttp JMAP connection
	 */
	protected JmapHttp $jmap;
	/**
	 * @var bool JMAP connection is with admin rights
	 */
	protected bool $jmap_is_admin_connection;
	/**
	 * @var string JMAP accountId of the connection
	 */
	protected $jmap_accountId;

	const USING_STALWART = "urn:stalwart:jmap";

	/**
	 * Hook called when group is added or updated
	 *
	 * Dispatches on the group's explicit Stalwart-sync mode (groupSyncMode()) - 'none' syncs
	 * nothing (and cleans up anything from a previous mode), 'acl' and 'list' are today's
	 * pre-existing group()/mailingList() behaviour, now explicit choices instead of an implicit
	 * "always ACL, plus a list whenever there's an email" combination. 'mailbox' creates/maintains
	 * a real, unprefixed shared mailbox and ACL-grants full (but not mayShare) access to every
	 * current member, via syncMailboxShares() - confirmed live (2026-11-10) that the admin JMAP
	 * session accepts Mailbox/get+set against an arbitrary accountId, not just its own.
	 *
	 * @param array $data values for keys "location", "account_id", "account_lid", "account_email",
	 *  "stalwart_sync" (new, one of groupSyncMode()'s GROUP_SYNC_* values - only present when the
	 *  admin UI's new selector submitted one), "account_aliases" (only present when changed) and "mailbox"
	 * @return void
	 */
	function updateGroup($data)
	{
		$account_id = $data['account_id'];
		$account_lid = $data['account_lid'];
		$account_email = $data['account_email'] ?? Api\Accounts::id2name($account_id, 'account_email');

		// admin_cmd_edit_group runs this hook before it stores the members: use the submitted ones
		$this->submitted_members = isset($data['account_members']) ?
			[(int)$account_id => array_map('intval', (array)$data['account_members'])] : [];

		// the admin UI sends changed fields only, eg. a pure mode switch carries no aliases
		if (isset($data['account_aliases']))
		{
			$this->saveGroupAliases($account_id, (array)$data['account_aliases']);
		}
		$aliases = $this->groupAliases($account_id);

		$old_mode = $this->groupSyncMode($account_id, $account_email);
		try {
			$this->applyGroupSyncMode($account_id, $account_lid, $account_email, $data['stalwart_sync'] ?? $old_mode, $old_mode, $aliases);
		}
		finally {
			$this->submitted_members = [];
		}

		parent::updateGroup($data);
	}

	/**
	 * Members submitted with the group, while updateGroup() runs, see groupMembers()
	 *
	 * @var int[][] account_id of group => account_id of members
	 */
	protected array $submitted_members = [];

	/**
	 * Members of a group: the submitted ones while the group is saved, otherwise the stored ones
	 *
	 * @param int $account_id
	 * @return int[]
	 */
	protected function groupMembers(int $account_id) : array
	{
		if (isset($this->submitted_members[$account_id]))
		{
			// like members() only the active ones
			return array_values(array_filter($this->submitted_members[$account_id], [Api\Accounts::class, 'is_active']));
		}
		return Api\Accounts::getInstance()->members($account_id, true) ?: [];
	}

	/**
	 * Make Stalwart match the sync mode of a group: create or delete its group principal, mailing-list and shares
	 *
	 * @param int $account_id
	 * @param string $account_lid
	 * @param ?string $account_email
	 * @param string $mode new mode, one of self::GROUP_SYNC_*
	 * @param string $old_mode previous mode
	 * @param string[] $aliases further addresses of the group, only synced for list and mailbox
	 * @return void
	 */
	protected function applyGroupSyncMode(int $account_id, string $account_lid, ?string $account_email, string $mode, string $old_mode, array $aliases=[]) : void
	{
		switch ($mode)
		{
			case self::GROUP_SYNC_NONE:
				$this->deleteGroupPrincipal($account_id, $account_lid);
				break;

			case self::GROUP_SYNC_ACL:
				$this->group($account_id, $account_lid, null);
				break;

			case self::GROUP_SYNC_LIST:
				// ONLY the mailing-list: a Group principal comes with INBOX/Sent/... folders, members get access to them and clients
				// (eg. Samsung Mail) store sent mails there, visible to all members (RBZ, 2026-12). An existing principal is deleted,
				// unless it is used in a mailbox ACL (data model of Dovecot allowed that) - then it stays and a warning is reported.
				// leaving a shared mailbox: it holds the address of the list, so it has to be deleted first,
				// with all its mails (the admin confirmed that in the group dialog), and that fails if it is still used in an ACL
				if ($old_mode === self::GROUP_SYNC_MAILBOX)
				{
					$this->deleteGroupPrincipal($account_id, $account_lid);
				}
				$this->syncGroupMailingList($account_id, $account_lid, $account_email, $aliases);
				$this->deleteGroupPrincipal($account_id, $account_lid, true);
				break;

			case self::GROUP_SYNC_MAILBOX:
				// a list of the group has to go first, the mailbox can not be created while the list holds its address
				if (!empty($account_email)) $this->deleteMailingList($account_email);
				$groupId = $this->group($account_id, $account_lid, $account_email, null, true, $aliases);
				$this->syncMailboxShares($account_id, $groupId);
				break;
		}
		// leaving GROUP_SYNC_MAILBOX for acl/list: keep the mailbox itself, just revoke every
		// member's ACL share on the way out (the group principal survives, renamed/reused by the
		// group()-based branches above). Leaving it for 'none' instead: deleteGroupPrincipal() above
		// already deleted the whole mailbox (shares and all, see its own docblock for why that's now
		// fine), so revoking shares here would be a pointless no-op against an account that no
		// longer exists - skip it.
		if ($old_mode === self::GROUP_SYNC_MAILBOX && !in_array($mode, [self::GROUP_SYNC_MAILBOX, self::GROUP_SYNC_NONE], true))
		{
			$this->revokeAllMailboxShares($account_lid);
		}
		$this->saveGroupSyncMode($account_id, $mode);
	}

	/**
	 * Hook called when an (existing) account is edited --> sync it to Stalwart
	 *
	 * Mail\Smtp::updateAccount() (the base class this extends) is a plain no-op stub - Stalwart
	 * needs to actually sync changed account data (incl. the password, via setUserData()'s own
	 * "credentials" handling - see changePassword()'s docblock for why that's the right value to
	 * send), same as it does for account creation.
	 *
	 * Deliberately does NOT just reuse addAccount()'s own mailLocalAddress computation
	 * ($data['account_email'] ?: Api\Accounts::email($firstname, $lastname, $lid, ...)) for an
	 * account that's already provisioned in Stalwart: that computation returns null whenever
	 * account_email is unset on the core account AND email_address_format is configured 'none'
	 * (confirmed live on this install, for accounts incl. real ones like "test3") - setUserData()
	 * then silently no-ops on empty($_mailLocalAddress), so nothing (not just the password) would
	 * ever sync for such an account. Reusing the address Stalwart itself already has on file
	 * avoids re-deriving it at all for the (normal) "account already exists there" case.
	 *
	 * @param array $data values for keys 'account_email', 'account_firstname', 'account_lastname', 'account_lid', 'account_id'
	 * @return bool
	 */
	function updateAccount($data)
	{
		$account_id = !empty($data['account_id']) ? $data['account_id'] :
			$this->accounts->name2id($data['account_lid'], 'account_lid', 'u');

		if (($userData = $this->getUserData($account_id)) && ($userData['stalwart']['id'] ?? '') !== '')
		{
			// pass the existing aliases, forwards and quota, otherwise setUserData() removes the aliases, or fails to unset the quota
			return $this->setUserData($account_id, $userData['mailAlternateAddress'] ?? [], $userData['mailForwardingAddress'] ?? [], null,
				self::MAIL_ENABLED, $userData['mailLocalAddress'], $userData['quotaLimit'] ?? null);
		}
		// not (yet) provisioned in Stalwart at all - fall back to addAccount()'s own derivation
		return $this->addAccount($data);
	}

	/**
	 * Get the data of a given user
	 *
	 * Multiple accounts may match, if an email address is specified.
	 * In that case only mail routing fields "uid", "mailbox" and "forward" contain values
	 * from all accounts!
	 *
	 * @param int|string $user numerical account-id, account-name or email address
	 * @param boolean $match_uid_at_domain =true true: uid@domain matches, false only an email or alias address matches
	 * @return array with values for keys 'mailLocalAddress', 'mailAlternateAddress' (array), 'mailForwardingAddress' (array),
	 * 	'accountStatus' ("active"), 'quotaLimit' and 'deliveryMode' ("forwardOnly")
	 * @link https://stalw.art/docs/ref/object/domain/#xdomainquery
	 * @link
	 */
	function getUserData($user, $match_uid_at_domain=false, bool $no_cache=false)
	{
		if (strpos($user, '@') !== false)
		{
			$account_id = $this->accounts->name2id($user, 'account_email', 'u') ?:
				$this->accounts->name2id($user, 'account_lid', 'u') ?:
				throw new \InvalidArgumentException("Invalid user '$user'!");
		}
		$account_lid = Api\Accounts::id2name($account_id ?? $user) ?: throw new \InvalidArgumentException("Invalid user $user!");

		// we check the SQL user-data, if we have a Stalwart accountId stored in mail_type=0=TYPE_ENABLED
		if (($userData = parent::getUserData($user, $match_uid_at_domain, $no_cache)))
		{
			if ($userData['accountStatus'] === self::MAIL_ENABLED)
			{
				unset($userData['accountStatus']);
			}
			elseif (($userData['accountStatus'] ?? '') !== '')    // Stalwart ids can be "0", which empty() treats as unset
			{
				$response = $this->jmapClient()->jmapCall([
					['x:Account/get', [
						'ids' => [$userData['accountStatus']],
					], 'c'],
				], [JmapHttp::JMAP_CORE, self::USING_STALWART]);

				$account = current($response['methodResponses'][0][1]['list'] ?? []);
			}
			$userData['mailAlternateAddress'] ??= [];
		}

		$domainId = $this->domainId($this->defaultDomain) ?? throw new \Exception("Domain '$this->defaultDomain' not found!");
		if (!isset($account))
		{
			$response = $this->jmapClient()->jmapCall([
				['x:Account/query', [
					'filter' => [
						'name' => self::name2stalwart($account_lid),
						'domainId' => $domainId,
					],
				], 'b'],
				['x:Account/get', [
					'#ids' => ['name' => 'x:Account/query', 'path' => '/ids', 'resultOf' => 'b'],
				], 'c'],
			], [JmapHttp::JMAP_CORE, self::USING_STALWART]);

			$account = current($response['methodResponses'][1][1]['list'] ?? []);
		}
		if ($account && $account['domainId'] === $domainId)
		{
			$aliases = [];
			foreach($account['aliases'] as $alias)
			{
				if ($alias['enable'] ?? $alias['enabled'] ?? true)    // Stalwart 1.0 renamed enabled to enable
				{
					$aliases[] = $alias['name'].'@'.$this->domain($alias['domainId'] ?? $account['domainId']);    // aliases can be in other domains
				}
			}
			// add mailing lists as aliases too
			$lists = $this->getMailingListByRecipient($account['emailAddress']);
			foreach($lists as $list)
			{
				$aliases[] = $list['emailAddress'];
			}
			// account not yet provisioned (no Stalwart id in SQL, SQL still holds the primary email and aliases of the old backend, eg.
			// during a migration): the SQL data wins, as setUserData() would otherwise delete the SQL aliases and reset the primary email
			$sqlQuota = null;
			if ($userData && !isset($userData['accountStatus']))
			{
				$sqlQuota = $userData['quotaLimit'] ?? null;    // MB, like the quota from Stalwart below
				// NOT $userData['mailLocalAddress']: mail_type=5 of the SQL backend is the storage location of the mailbox, which never changes,
				// the primary email is the one of the addressbook, see primaryAndAliases()
				$aliases = array_values(array_unique(array_map('strtolower', array_merge($userData['mailAlternateAddress'] ?? [], $aliases))));
			}
			// do not show the aliases created by expandAliases(), they are derived from the main domain's ones
			if (($fullDomains = $this->fullAliasDomains()))
			{
				$aliases = self::collapseAliases(array_map('strtolower', $aliases), $account['name'], strtolower($this->defaultDomain), array_keys($fullDomains));
			}
			[$email, $aliases] = $this->primaryAndAliases($this->primaryEmail($account_id ?? $user), $account, $aliases);
			// forwards are a Sieve rule "Forward mail to ..." of the account (see Sieve\Forward), other scripts are ignored
			$forward = $this->forward($account['id']);
			$userData = [
				'mailLocalAddress' =>  $email ?: $account['emailAddress'],   // the primary email of the addressbook
				'quotaLimit' => $account['quotas']['maxDiskQuota'] ?? null ? $account['quotas']['maxDiskQuota']>>20 : ($sqlQuota ?: null), // MB
				'quotaUsed' => isset($account['usedDiskQuota']) ? $account['usedDiskQuota']>>20 : null, // MB
				'uid' => [$account['name']],
				'mailAlternateAddress' => array_values(array_unique($aliases)),
				'mailForwardingAddress' => $forward['addresses'] ?? [],
				'deliveryMode' => $forward && !$forward['keep'] ? self::FORWARD_ONLY : null,
				'accountStatus' => $account['id'],
				'stalwart' => $account,
				'mailingLists' => $lists,
			];
		}
		if (!empty($this->debug)) error_log(__METHOD__."('$user') returning ".array2string($userData));
		return $userData;
	}

	/**
	 * Instance-cache key of the list of locales Stalwart rejected (invalidPatch on "locale")
	 */
	const REJECTED_LOCALES = 'rejected-locales';

	/**
	 * Country of a language, if it is not just the upper-cased language ("de" --> "DE"), eg. "en-US", not "en-EN"
	 */
	const LANGUAGE_COUNTRY = [
		'en' => 'US', 'ja' => 'JP', 'ko' => 'KR', 'zh' => 'CN', 'sv' => 'SE', 'da' => 'DK', 'cs' => 'CZ',
		'el' => 'GR', 'uk' => 'UA', 'he' => 'IL', 'ar' => 'SA', 'hi' => 'IN', 'et' => 'EE', 'sl' => 'SI',
	];

	/**
	 * Remember a locale Stalwart rejected, so we do not send it again with every save (ticket #129471: "en-DE" failed each time)
	 *
	 * @param ?string $locale
	 */
	protected static function rejectLocale(?string $locale) : void
	{
		if (!$locale) return;
		$rejected = Api\Cache::getInstance(__CLASS__, self::REJECTED_LOCALES) ?: [];
		if (!in_array($locale, $rejected, true))
		{
			Api\Cache::setInstance(__CLASS__, self::REJECTED_LOCALES, array_merge($rejected, [$locale]), 7*86400);
		}
	}

	/**
	 * Pick the locale to send to Stalwart from EGroupware's language and country (they are independent)
	 *
	 * Stalwart only knows a fixed set of BCP 47 tags (eg. "en-US", "de-DE", "de-AT"), which we can not query, so we
	 * try like Api\Preferences::setlocale() the combination of language and country first, then the locale the account
	 * already has (if it is for the same language), then the language's own country ("de-DE"), skipping tags Stalwart
	 * already rejected earlier (see rejectLocale()).
	 *
	 * @param string $lang EGroupware language, eg. "en", "de" or "pt-br"
	 * @param ?string $country EGroupware country, eg. "DE"
	 * @param ?string $current locale the account currently has in Stalwart
	 * @param string[] $rejected locales rejected by Stalwart
	 * @return string
	 */
	public static function pickLocale(string $lang, ?string $country, ?string $current, array $rejected=[]) : string
	{
		[$lang, $lang_country] = explode('-', $lang)+[null, null];
		$lang = strtolower($lang);
		$candidates = [$lang.'-'.strtoupper($lang_country ?: $country ?: $lang)];
		if ($current && str_starts_with(strtolower($current), $lang.'-'))
		{
			$candidates[] = $current;
		}
		$candidates[] = $lang.'-'.(self::LANGUAGE_COUNTRY[$lang] ?? strtoupper($lang));
		foreach($candidates as $candidate)
		{
			if (!in_array($candidate, $rejected, true))
			{
				return $candidate;
			}
		}
		return $current ?: 'en-US';
	}

	/**
	 * Set the data of a given user
	 *
	 * @param int $_uidnumber numerical user-id
	 * @param array $_mailAlternateAddress
	 * @param array $_mailForwardingAddress
	 * @param string $_deliveryMode
	 * @param string $_accountStatus
	 * @param string $_mailLocalAddress
	 * @param int $_quota in MB
	 * @param boolean $_forwarding_only =false true: store only forwarding info, used internally by saveSMTPForwarding
	 * @param string $_setMailbox =null used only for account migration
	 * @return boolean true on success, false on error writing to ldap
	 */
	function setUserData($_uidnumber, array $_mailAlternateAddress, array $_mailForwardingAddress, $_deliveryMode,
	                     $_accountStatus, $_mailLocalAddress, $_quota, $_forwarding_only=false, $_setMailbox=null)
	{
		if (!empty($this->debug)) error_log(__METHOD__ . "($_uidnumber, " . array2string($_mailAlternateAddress) . ', ' . array2string($_mailForwardingAddress) . ", '$_deliveryMode', '$_accountStatus', '$_mailLocalAddress', $_quota, forwarding_only=" . array2string($_forwarding_only) . ') ' . function_backtrace());

		// only the forwards (saveSMTPForwarding(), eg. a user changing his own forward): that's just the Sieve rule of the account
		if ($_forwarding_only)
		{
			// Stalwart ids can be "0", which is falsy
			if (($stalwartId = $this->getUserData($_uidnumber)['stalwart']['id'] ?? '') !== '')
			{
				$this->forward($stalwartId, $_mailForwardingAddress, $_deliveryMode !== self::FORWARD_ONLY);
			}
			return true;
		}
		if (empty($_mailLocalAddress)) return;

		$account_lid = $this->accounts->id2name($_uidnumber) ?? throw new \Exception("Invalid user #$_uidnumber!");
		// an alias may be stored as "jsa gruppe <jsa@example.org>": use the plain address, else its domain is "example.org>" (found at kurve-org.de, 2026-12-08)
		$_mailAlternateAddress = self::plainAddresses($_mailAlternateAddress);
		// a primary email, which is the address of a mailing-list, can not be an alias: the list has it and includes the mailbox, see archiveMailbox()
		if (self::name2stalwart($_mailLocalAddress) !== self::name2stalwart($account_lid.'@'.$this->defaultDomain) &&
			!$this->isMailingListAddress($_mailLocalAddress))
		{
			array_unshift($_mailAlternateAddress, $_mailLocalAddress);
		}
		$aliases = $this->aliasObjects($_mailAlternateAddress, $_mailLocalAddress, self::name2stalwart($account_lid));
		// the mailbox address of the account itself is no alias (primary email on the alias-domain, or the mailbox address listed as alias)
		$own = ['name' => self::name2stalwart($account_lid), 'domainId' => $this->domainId($this->defaultDomain)];
		$aliases = array_values(array_filter($aliases, static fn($a) => $a['name'] !== $own['name'] || $a['domainId'] !== $own['domainId']));
		// regular domains standing in for full alias-domains get the account's name and all aliases of the main domain too
		if (($fullDomains = $this->fullAliasDomains()))
		{
			$aliases = self::expandAliases($aliases, $own['name'], $own['domainId'], array_values($fullDomains));
		}
		$prefs = (new Api\Preferences($_uidnumber))->read_repository();
		// Stalwart's locale is a BCP 47 tag (eg. "en-US"), NOT a POSIX one ("en_US") - a hyphen, not
		// an underscore, and Stalwart now rejects the POSIX form outright (used to tolerate it)
		// language and country of EGroupware are independent, so not every combination (eg. "en-DE") is a locale Stalwart knows
		$userData = $this->getUserData($_uidnumber);
		$locale = self::pickLocale($prefs['common']['lang'], $prefs['common']['country'] ?? null,
			$userData['stalwart']['locale'] ?? null, Api\Cache::getInstance(__CLASS__, self::REJECTED_LOCALES) ?: []);
		$account = array_filter([
			'@type' => 'User',
			'name' => self::name2stalwart($account_lid),
			'description' => $this->accounts->id2name($_uidnumber, 'account_fullname'),
			//'emailAddress' => strtolower($account_lid.'@'.$this->defaultDomain),  // is server-set by name and domainId
			'domainId' => $this->domainId($this->defaultDomain),
			'aliases' => $aliases,
			'quotas' => ['maxDiskQuota' => $_quota ? $_quota << 20 : null],
			'locale' => $locale,
			'timeZone' => $prefs['common']['tz'] ?? 'UTC',
			// Stalwart rejects an empty secret (account without password): do not send credentials then
			'credentials' => ($pwd = self::stalwartSecret($this->upgradePlainPassword($_uidnumber, $this->accounts->id2name($_uidnumber, 'account_pwd')))) ? (object)["0" => [  // otherwise PHP's json_encode encodes it as JSON array
				'@type' => 'Password',
				'secret' => $pwd,
			]] : null,
			'memberGroupIds' => JmapHttp::boolPatch($this->groupIds(Api\Accounts::getInstance()->memberships($_uidnumber))),
		], fn($val) => isset($val));    // keep empty array
		// update account in Stalwart
		if ($userData && ($userData['accountStatus'] ?? '') !== '' && (string)$_accountStatus !== '')
		{
			if (!empty($userData['stalwart']['quotas'])) $account['quotas'] = array_merge($userData['stalwart']['quotas'], $account['quotas']);
			// array_diff_assoc() does NOT work with non-scalar values!
			$diff = array_udiff_assoc($account, $userData['stalwart'], static fn($a, $b) => $a != $b);
			// trying to delete a not existing quota give a 400 Bad Request
			if (array_key_exists('quotas', $diff) && !isset($diff['quotas']['maxDiskQuota']) && !isset($userData['stalwart']['quotas']['maxDiskQuota']))
			{
				unset($diff['quotas']);
			}
			// aliasesPatch() returns the complete new alias map, only send it if it differs from the current one
			if (($diff['aliases'] = $this->aliasesPatch($account['aliases']??[], $userData['stalwart']['aliases'], $userData['mailingLists'])) == (object)$userData['stalwart']['aliases'])
			{
				unset($diff['aliases']);
			}
			if (($diff['memberGroupIds'] = JmapHttp::boolPatch(array_keys(get_object_vars($account['memberGroupIds'])), array_keys($userData['stalwart']['memberGroupIds']))) == (object)[])
			{
				unset($diff['memberGroupIds']);
			}
			if ($diff)
			{
				$tries = 0;
				while(true)
				{
					// never retry forever: each retry changes $diff, so more than a few can only be an endless loop
					if (++$tries > self::MAX_RETRIES)
					{
						throw new \Exception("Mail account NOT updated after $tries tries: ".json_encode($response ?? null, JSON_UNESCAPED_SLASHES));
					}
					$response = $this->jmapClient()->jmapCall([
						['x:Account/set', [
							'update' => (object)[    // Stalwart ids can be "0", which would be encoded as JSON array
								($accountId=$userData['stalwart']['id']) => $diff,
							]], 'a'
						]], [JmapHttp::JMAP_CORE, self::USING_STALWART]);

					// check account updated
					if(array_key_exists($userData['stalwart']['id'], $response['methodResponses'][0][1]['updated'] ?? []))
					{
						break;
					}
					// $diff['aliases'] was deliberately unset above when there's no real alias change
					// to send - but checkErrorEmailTaken() needs a real array|object to inspect/mutate
					// regardless, so use a standalone copy instead of passing (or auto-vivifying) the
					// possibly-absent $diff['aliases'] directly, and only merge it back into $diff (for
					// the retry submission below) if it's now non-empty - otherwise we'd resubmit an
					// explicit empty aliases patch, wiping the account's real aliases in Stalwart
					$aliases_for_retry = $diff['aliases'] ?? (object)[];
					if ($this->checkErrorEmailTaken($response['methodResponses'][0][1]['notUpdated'][$accountId] ?? null,
						$aliases_for_retry, $account['name'].'@'.$this->domain($account['domainId'])))
					{
						// also use an empty map, if there was an alias patch: all its aliases were skipped (otherwise we would retry
						// the same patch forever)
						if ($aliases_for_retry != (object)[] || isset($diff['aliases']))
						{
							$diff['aliases'] = $aliases_for_retry;
						}
						continue;   // --> try again updating it
					}
					// check given locale is invalid (EGroupware language and country are independent!)
					if ($response['methodResponses'][0][1]['notUpdated'][$accountId]['type'] === 'invalidPatch' &&
						in_array('locale', $response['methodResponses'][0][1]['notUpdated'][$accountId]['properties']))
					{
						self::rejectLocale($diff['locale'] ?? null);
						// use to currently set one in Stalwart or "en-US" if nothing is set
						$fallback = $userData['stalwart']['locale'] ?? 'en-US';
						if (($diff['locale'] ?? null) === $fallback)
						{
							unset($diff['locale']);    // fallback is rejected too --> do not change the locale at all
						}
						else
						{
							$diff['locale'] = $fallback;
						}
						continue;
					}
					throw new \Exception("Mail account NOT updated: ".json_encode($response, JSON_UNESCAPED_SLASHES|JSON_PRETTY_PRINT));
				}
			}
			// check if a list-alias has been removed --> remove it from the list
			foreach($userData['mailingLists'] as $list)
			{
				if (!in_array($list['emailAddress'], array_map(fn($alias)=>$alias['name'].'@'.$this->domain($alias['domainId']), $account['aliases']??[])))
				{
					if (isset($list['recipients'][$email=self::name2stalwart($account_lid).'@'.$this->domain($account['domainId'])]))
					{
						unset($list['recipients'][$email]);
						$this->mailingList($list['emailAddress'], array_keys($list['recipients']));
					}
				}
			}
		}
		// deactivate account in Stalwart
		elseif ($userData && ($userData['accountStatus'] ?? '') !== '' && (string)$_accountStatus !== '')
		{
			// ToDo
		}
		elseif (($userData['accountStatus'] ?? '') === '' && (string)$_accountStatus !== '')
		{
			$account['@type'] = 'User';
			if (!isset($account['quotas']['maxDiskQuota'])) unset($account['quotas']);
			if (isset($account['aliases'])) $account['aliases'] = (object)$account['aliases'];

			$tries = 0;
			while(true)
			{
				if (++$tries > self::MAX_RETRIES)
				{
					throw new \Exception("Mail account NOT created after $tries tries: ".json_encode($response ?? null, JSON_UNESCAPED_SLASHES));
				}
				$response = $this->jmapClient()->jmapCall([
					['x:Account/set', [
						'create' => [
							'new1' => $account,
						]], 'a'
					],
				], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
				// check new account created
				if (($response['methodResponses'][0][1]['created']['new1']['id'] ?? '') !== '')
				{
					$accountId = $response['methodResponses'][0][1]['created']['new1']['id'];
					break;
				}
				if ($this->checkErrorEmailTaken($response['methodResponses'][0][1]['notCreated']['new1'] ?? null,
					$account['aliases'], $account['name'] . '@' . $this->domain($account['domainId'])))
				{
					continue;   // --> try again creating it
				}
				// check given locale is invalid (EGroupware language and country are independent!)
				if (in_array('locale', $response['methodResponses'][0][1]['notCreated']['new1']['properties'] ?? []))
				{
					self::rejectLocale($account['locale'] ?? null);
					// use "en-US" as fallback
					$account['locale'] = 'en-US';
					continue;
				}
				throw new \Exception("Mail account NOT created: ".json_encode($response, JSON_UNESCAPED_SLASHES|JSON_PRETTY_PRINT));
			}
			// Stalwart files spam into Junk only, if no rule of the user's script does something else with it:
			// every new account starts with the spam rule as first rule (users may delete it or move rules in front)
			try
			{
				Api\Mail\Sieve\SpamRule::install($this->sieveConnection($accountId));
			}
			catch (\Throwable $e)
			{
				// not fatal, the account exists: without the rule the user's rules can overrule Stalwart's spam verdict
				error_log(__METHOD__."() installing the spam rule for new account '{$account['name']}' failed: ".get_class($e).': '.$e->getMessage());
			}
		}
		// forwards are stored as Sieve rule in the account's script, throws if there is a script we do not understand
		if (($accountId ??= $userData['stalwart']['id'] ?? null) !== null && $accountId !== '')
		{
			$this->forward($accountId, $_mailForwardingAddress, $_deliveryMode !== self::FORWARD_ONLY);
		}
		// updating the SQL table too for now
		parent::setUserData($_uidnumber, $_mailAlternateAddress, $_mailForwardingAddress, $_deliveryMode,
			$accountId, $_mailLocalAddress, $_quota, $_forwarding_only, $_setMailbox);

		/* called by parent::setUserData(), as long as we call that
		// let interested parties know account was update
		Api\Hooks::process(array(
			'location' => 'mailaccount_userdata_updated',
			'account_id' => $_uidnumber,
		));*/

		return true;
	}

	/**
	 * Password hash formats of EGroupware (Api\Auth), Stalwart verifies (tested on Stalwart 1.2.1, 2026-12-01)
	 */
	const SECRET_PREFIXES = ['crypt', 'md5', 'sha', 'ssha', 'sha256', 'ssha256', 'sha512', 'ssha512'];

	/**
	 * Convert an EGroupware password hash (egw_accounts.account_pwd) to a secret Stalwart can verify
	 *
	 * - "{crypt}$2y$..." (bcrypt, $6$, ...), "{md5}", "{sha}", "{ssha}", "{sha256}", "{ssha256}", "{sha512}", "{ssha512}" (base64, any case of the prefix) are used as they are
	 * - a bare 32 hex-digit md5 (legacy EGroupware hash without prefix) is sent as "{md5}" plus the base64 of the same hash
	 * - NOT supported by Stalwart (null, so no password gets synced): "{plain}", "{smd5}", "{md5}" with hex digits, anything else
	 *
	 * @param ?string $hash
	 * @return ?string secret for Stalwart or null if it can not verify that hash
	 */
	public static function stalwartSecret(?string $hash) : ?string
	{
		$hash = trim((string)$hash);
		if ($hash === '')
		{
			return null;
		}
		if (preg_match('/^\$[0-9a-z]+\$/i', $hash))
		{
			return $hash;	// bcrypt, sha-crypt ... without {crypt}
		}
		if (preg_match('/^[0-9a-f]{32}$/i', $hash))
		{
			return '{md5}'.base64_encode(hex2bin($hash));
		}
		if (preg_match('/^\{([a-z0-9]+)\}(.+)$/i', $hash, $m) && in_array(strtolower($m[1]), self::SECRET_PREFIXES, true))
		{
			// "{md5}" + 32 hex digits is not what Stalwart verifies (base64 of the binary hash is)
			return strtolower($m[1]) === 'md5' && preg_match('/^[0-9a-f]{32}$/i', $m[2]) ? null : $hash;
		}
		return null;
	}

	/**
	 * Stalwart can not verify a "{plain}" password, so store it in our DB as default bcrypt hash first: a plain password is the least safe
	 * format anyway, and the user can keep logging in (EGroupware and Stalwart verify the same hash then)
	 *
	 * Only touches the SQL accounts table, and only if it still holds exactly that hash (LDAP/AD auth keep their own hashes).
	 *
	 * @param int $account_id
	 * @param ?string $hash egw_accounts.account_pwd
	 * @return ?string the hash to sync: the new bcrypt hash, or $hash unchanged
	 */
	protected function upgradePlainPassword(int $account_id, ?string $hash) : ?string
	{
		if ($account_id <= 0 || !preg_match('/^\{plain\}(.+)$/is', (string)$hash, $m))
		{
			return $hash;
		}
		$new = Api\Auth::encrypt_sql($m[1], 'blowfish_crypt');
		if (!$new || !str_starts_with($new, '{crypt}') || !$GLOBALS['egw']->db->update('egw_accounts',
			['account_pwd' => $new], ['account_id' => $account_id, 'account_type' => 'u', 'account_pwd' => $hash], __LINE__, __FILE__))
		{
			return $hash;
		}
		Api\Accounts::cache_invalidate($account_id);
		error_log(__METHOD__."($account_id) {plain} password converted to a bcrypt hash");
		return $new;
	}

	/**
	 * Hook called when a user's password gets changed --> sync it to Stalwart, if he already has an account there
	 *
	 * Uses the SAME already-hashed egw_accounts.account_pwd value setUserData() sends as the account's
	 * "credentials" secret on create/update (Api\Auth::change_password() writes the new password to
	 * that column and invalidates the accounts cache BEFORE firing the "changepassword" hook, so this
	 * always sees the new one) - not the hook's cleartext $data['new_passwd'], for consistency with
	 * that existing convention (and so nothing here ever needs to handle a cleartext credential itself).
	 *
	 * @param array $data
	 * @param int $data['account_id'] numerical id
	 * @return void
	 */
	function changePassword(array $data)
	{
		if (empty($data['account_id']) || !($userData = $this->getUserData($data['account_id'])) ||
			($userData['stalwart']['id'] ?? '') === '')
		{
			return;    // no (yet existing) Stalwart account to sync the new password to
		}
		$secret = self::stalwartSecret($hash = $this->upgradePlainPassword((int)$data['account_id'], $this->accounts->id2name($data['account_id'], 'account_pwd')));
		if (!$secret)
		{
			// do not leave the old password valid in Stalwart
			throw new \Exception("Password hash of account #{$data['account_id']} has a format Stalwart does not support, NOT synced to Stalwart: ".
				(preg_match('/^\{[^}]+\}/', (string)$hash, $m) ? $m[0] : 'no {prefix}'));
		}
		$response = $this->jmapClient()->jmapCall([
			['x:Account/set', [
				'update' => (object)[    // Stalwart ids can be "0", which would be encoded as JSON array
					$userData['stalwart']['id'] => [
						'credentials' => (object)["0" => [    // otherwise PHP's json_encode encodes it as JSON array
							'@type' => 'Password',
							'secret' => $secret,
						]],
					],
				]], 'a'
			],
		], [JmapHttp::JMAP_CORE, self::USING_STALWART]);

		if (!array_key_exists($userData['stalwart']['id'], $response['methodResponses'][0][1]['updated'] ?? []))
		{
			throw new \Exception("Error updating password for account #{$data['account_id']} in Stalwart: ".
				json_encode($response, JSON_UNESCAPED_SLASHES));
		}
	}

	/**
	 * Stalwart silently lowercases names and removes space (we replace space with an underscore instead)
	 *
	 * @param string|array $name
	 * @return string
	 */
	static function name2stalwart(string|array $name)
	{
		$ret = array_map(static fn($name) => strtolower(str_replace(' ', '_', $name)), (array)$name);

		return !is_array($name) ? $ret[0] : $ret;
	}

	const NON_MAILBOX_GROUP_PREFIX = 'noreply-';
	/**
	 * Accounts requested per page when listing all accounts of a domain
	 */
	const ACCOUNT_QUERY_PAGE = 100;

	/**
	 * Explicit, admin-chosen Stalwart-sync modes for a group (edit-group UI, shown only when a
	 * managed Stalwart account exists) - stored per-group via groupSyncMode()/saveGroupSyncMode(),
	 * see doc/ai/projects/ for the full design (TYPE_GROUP_SYNC row in egw_mailaccounts).
	 */
	const GROUP_SYNC_NONE = 'none';		// a) no sync to Stalwart at all
	const GROUP_SYNC_ACL = 'acl';			// b) noreply-prefixed ACL/membership-only Group principal
	const GROUP_SYNC_LIST = 'list';		// c) ONLY a real MailingList, NO Group principal (an existing, not ACL-used one is deleted)
	const GROUP_SYNC_MAILBOX = 'mailbox';	// d) unprefixed Group used as a real shared mailbox (Phase B)

	/**
	 * Get this group's explicitly configured Stalwart-sync mode
	 *
	 * No stored row yet (a pre-existing group, from before this feature existed) --> compute AND
	 * PERSIST the default that reproduces exactly what that group's sync already did before this
	 * feature existed: GROUP_SYNC_ACL if it has no email, GROUP_SYNC_LIST if it does - so the admin
	 * UI shows a correct, already-materialized value from the very first time someone opens that
	 * group's edit dialog, not a value re-derived (and never actually stored) on every read.
	 *
	 * Public - the edit-group admin UI (admin/src/Groups.php) needs to read the current mode to
	 * pre-select it in the new selector; saveGroupSyncMode()/deleteGroupPrincipal() stay
	 * protected/internal-only, only ever reached through the normal group-save hook dispatch.
	 *
	 * @param int $account_id
	 * @param ?string $account_email pass when already known, to avoid a second accounts lookup
	 * @param bool $store_default false: only compute the default, eg. for the mail ACL dialog,
	 *  which every user can open and which must not change how a group is synced
	 * @return string one of self::GROUP_SYNC_*
	 */
	public function groupSyncMode(int $account_id, ?string $account_email=null, bool $store_default=true) : string
	{
		foreach ($this->db->select(self::TABLE, 'mail_value', [
			'account_id' => $account_id,
			'mail_type' => self::TYPE_GROUP_SYNC,
		], __LINE__, __FILE__, false, '', self::APP) as $row)
		{
			return $row['mail_value'];
		}
		$mode = empty($account_email ?? Api\Accounts::id2name($account_id, 'account_email')) ?
			self::GROUP_SYNC_ACL : self::GROUP_SYNC_LIST;
		if ($store_default) $this->saveGroupSyncMode($account_id, $mode);
		return $mode;
	}

	/**
	 * Store a group's explicitly configured Stalwart-sync mode
	 *
	 * @param int $account_id
	 * @param string $mode one of self::GROUP_SYNC_*
	 * @return void
	 */
	protected function saveGroupSyncMode(int $account_id, string $mode) : void
	{
		$this->db->insert(self::TABLE, [
			'mail_value' => $mode,
		], [
			'account_id' => $account_id,
			'mail_type' => self::TYPE_GROUP_SYNC,
		], __LINE__, __FILE__, self::APP);
	}

	/**
	 * Further addresses (aliases) of a group, stored in EGroupware
	 *
	 * Kept for every sync mode, but only synced to Stalwart for list and mailbox.
	 *
	 * @param int $account_id
	 * @return string[] lower-case addresses, sorted
	 */
	public function groupAliases(int $account_id) : array
	{
		$aliases = [];
		foreach ($this->db->select(self::TABLE, 'mail_value', [
			'account_id' => $account_id,
			'mail_type' => self::TYPE_GROUP_ALIAS,
		], __LINE__, __FILE__, false, 'ORDER BY mail_value', self::APP) as $row)
		{
			$aliases[] = $row['mail_value'];
		}
		return $aliases;
	}

	/**
	 * Store the aliases of a group, replacing the existing ones
	 *
	 * @param int $account_id
	 * @param string[] $aliases
	 * @return void
	 */
	protected function saveGroupAliases(int $account_id, array $aliases) : void
	{
		$this->db->delete(self::TABLE, [
			'account_id' => $account_id,
			'mail_type' => self::TYPE_GROUP_ALIAS,
		], __LINE__, __FILE__, self::APP);

		foreach (array_unique(array_filter(array_map(static fn($alias) => strtolower(trim($alias)), $aliases))) as $alias)
		{
			$this->db->insert(self::TABLE, [
				'account_id' => $account_id,
				'mail_type' => self::TYPE_GROUP_ALIAS,
				'mail_value' => $alias,
			], false, __LINE__, __FILE__, self::APP);
		}
	}

	/**
	 * Delete this group's Stalwart Group principal (both the noreply-prefixed ACL-only variant AND
	 * the unprefixed, real shared-mailbox variant - whichever currently exists) and any mailing-
	 * list, if they exist - used for sync mode GROUP_SYNC_NONE, where group() itself is never
	 * called (so its own equivalent mailing-list cleanup branch, see group()'s "remove evtl.
	 * existing mailing-list" comment, never runs - this folds the same cleanup in here).
	 *
	 * Safe to call unconditionally, no confirmation needed: GROUP_SYNC_NONE means "nothing for this
	 * group on Stalwart at all", full stop, for either variant - including a group that was
	 * previously GROUP_SYNC_MAILBOX with a real, in-use shared mailbox. This used to be handled far
	 * more cautiously (ACL shares revoked, but the mailbox and its mail left in place, requiring a
	 * separate explicit "delete this group's mailbox" admin action that was never actually built -
	 * see the plan's "Mailbox-deletion policy" history), but ralf decided (2026-11-10) that's no
	 * longer warranted now that Stalwart's enterprise version backs up deleted accounts (so they
	 * can be un-deleted) and no real group-mailbox is in production use yet - the risk an automatic
	 * delete here was guarding against is gone.
	 *
	 * @param int $account_id
	 * @param string $account_lid
	 * @return void
	 */
	protected function deleteGroupPrincipal(int $account_id, string $account_lid, bool $keep_list=false) : void
	{
		$name = self::name2stalwart($account_lid);

		// delete an existing mailing-list, if any - same lookup/delete shape as group()'s own
		// "remove evtl. existing mailing-list" branch, which is never reached for this mode
		$account_email = $this->groupEmail($account_id, $name);
		if (!$keep_list) $this->deleteMailingList($account_email);

		// delete whichever Group principal currently exists - the noreply-prefixed ACL-only one
		// (modes acl/list) or the unprefixed real shared-mailbox one (mode mailbox) - at most one
		// of the two can exist for a given group at a time, so trying both candidate names is safe
		// a user holding one of the names is not ours to delete, so nothing throws here
		foreach ($this->groupPrincipals([self::NON_MAILBOX_GROUP_PREFIX.$name, $name]) as $principal)
		{
			if (($groupId = $principal['id'] ?? null))
			{
				// a group used in the ACL of a mailbox can not simply go: Dovecot allowed ACLs for groups without Stalwart group
				if (($used = $this->groupAclUsage($groupId)))
				{
					$msg = lang("Group '%1' is used in the ACL of mailbox(es) %2, remove that first!", $account_lid, implode(', ', array_slice($used, 0, 5)).
						(count($used) > 5 ? ', ...' : ''));
					if (!$keep_list)
					{
						throw new \Exception($msg, 409);
					}
					// list mode: the list is the point, keep the principal for the ACL and report it
					self::$warnings[] = $msg.' '.lang('Skipped.');
					return;
				}
				$this->destroyGroupPrincipal($groupId, $account_lid);
			}
		}
		$this->db->delete(self::TABLE, [
			'account_id' => $account_id,
			'mail_type' => self::TYPE_ENABLED,
		], __LINE__, __FILE__, self::APP);
	}

	/**
	 * Group principals of the default domain by name, never a user (or other account) with that name
	 *
	 * x:Account holds users and groups: name2stalwart() maps group "Max Mustermann" to the name of user "max_mustermann",
	 * and with LDAP/AD a group and a user can have the same name, so the first id of a query by name can be a user.
	 *
	 * @param string[] $names Stalwart names to look up, all in one request
	 * @param ?string $used name the group is synced under: a non-group account holding it throws, other names it holds are ignored
	 * @return array[] name => Group principal (all its properties), only for the found groups
	 * @throws \Exception (409) if a non-group account holds $used
	 */
	protected function groupPrincipals(array $names, ?string $used=null) : array
	{
		$domainId = $this->domainId($this->defaultDomain);
		$calls = [];
		foreach (array_values($names) as $n => $name)
		{
			$calls[] = ['x:Account/query', [
				'filter' => JmapHttp::filterConditions('AND', [
					'domainId' => $domainId,
					'name' => $name,
				]),
			], 'q'.$n];
			$calls[] = ['x:Account/get', [
				'#ids' => ['name' => 'x:Account/query', 'path' => '/ids', 'resultOf' => 'q'.$n],
			], 'g'.$n];
		}
		$response = $this->jmapClient()->jmapCall($calls, [JmapHttp::JMAP_CORE, self::USING_STALWART]);
		$found = [];
		foreach (array_values($names) as $n => $name)
		{
			foreach ($response['methodResponses'][2*$n+1][1]['list'] ?? [] as $account)
			{
				if (strtolower($account['name'] ?? '') !== strtolower($name)) continue;

				if (($account['@type'] ?? null) === 'Group')
				{
					$found[$name] = $account;
				}
				elseif ($name === $used)
				{
					throw new \Exception(lang('An account named %1 exists on the mail server, the group can not be synced!', $name), 409);
				}
			}
		}
		return $found;
	}

	/**
	 * Delete a group principal, after removing it from the memberGroupIds of its members
	 *
	 * Stalwart refuses to delete a group still linked to accounts (objectIsLinked, listing them as linkedObjects).
	 *
	 * @param string $groupId
	 * @param string $account_lid
	 * @return void
	 * @throws \Exception if the group could not be deleted
	 */
	protected function destroyGroupPrincipal(string $groupId, string $account_lid) : void
	{
		for ($try = 0; $try < 2; ++$try)
		{
			$response = $this->jmapClient()->jmapCall([
				['x:Account/set', [
					'destroy' => [$groupId],
				], 'a'],
			], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
			if (in_array($groupId, $response['methodResponses'][0][1]['destroyed'] ?? []))
			{
				return;
			}
			$error = $response['methodResponses'][0][1]['notDestroyed'][$groupId] ?? [];
			if ($try === 0 && ($error['type'] ?? null) === 'objectIsLinked')
			{
				$linked = [];
				foreach($error['linkedObjects'] ?? [] as $object)
				{
					if (($object['object'] ?? null) !== 'Account' || ($object['id'] ?? '') === '')
					{
						throw new \Exception("Could not delete group '$account_lid', it is linked to a ".($object['object'] ?? '?').': '.json_encode($error));
					}
					$linked[] = $object['id'];
				}
				foreach(array_chunk($linked, 25) as $chunk)
				{
					// memberGroupIds can only be replaced as a whole (a null-patch of one key is an invalidPatch, tested live 2026-12-10)
					$response = $this->jmapClient()->jmapCall([
						['x:Account/get', [
							'ids' => $chunk,
							'properties' => ['memberGroupIds'],
						], 'g'],
					], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
					$update = [];
					foreach($response['methodResponses'][0][1]['list'] ?? [] as $member)
					{
						$update[$member['id']] = ['memberGroupIds' => (object)array_fill_keys(array_diff(array_keys((array)($member['memberGroupIds'] ?? [])), [$groupId]), true)];
					}
					$response = $this->jmapClient()->jmapCall([
						['x:Account/set', [
							'update' => $update,
						], 'a'],
					], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
					if (!empty($response['methodResponses'][0][1]['notUpdated']))
					{
						throw new \Exception("Could not remove the members of group '$account_lid': ".json_encode($response['methodResponses'][0][1]['notUpdated']));
					}
				}
				continue;	// try again
			}
			break;
		}
		throw new \Exception("Could not delete group '$account_lid'!".(!empty($error) ? ' '.json_encode($error) : ''));
	}

	/**
	 * Email address of a group, or the one its name would have on the default domain
	 *
	 * @param int $account_id
	 * @param string $name Stalwart name of the group
	 * @return string
	 */
	protected function groupEmail(int $account_id, string $name) : string
	{
		return $this->groupAddress($account_id) ?: $name.'@'.$this->defaultDomain;
	}

	/**
	 * Email address of a group in EGroupware
	 *
	 * @param int $account_id
	 * @return ?string
	 */
	protected function groupAddress(int $account_id) : ?string
	{
		return Api\Accounts::id2name($account_id, 'account_email') ?: null;
	}

	/**
	 * Identifier of a group in a mailbox ACL: the email of its Group principal
	 *
	 * A shared mailbox uses the principal's own address (name@defaultDomain, see group()),
	 * as that is what Principal/get reports back, not the group's email.
	 *
	 * @param int $account_id (negative) id of the group
	 * @return ?string null if the group has no Group principal (sync mode none or list), so it can not be used in an ACL
	 */
	public function groupAclIdentifier(int $account_id) : ?string
	{
		if (!($account_lid = Api\Accounts::id2name($account_id)))
		{
			return null;
		}
		$name = self::name2stalwart($account_lid);
		switch ($this->groupSyncMode($account_id, null, false))
		{
			case self::GROUP_SYNC_ACL:
				return self::NON_MAILBOX_GROUP_PREFIX.$name.'@'.strtolower($this->defaultDomain);
			case self::GROUP_SYNC_MAILBOX:
				return $name.'@'.strtolower($this->defaultDomain);
		}
		return null;
	}

	/**
	 * Group of an ACL identifier, reverse of groupAclIdentifier()
	 *
	 * Does not check the group's current sync mode, so an ACL row still shows the group,
	 * if its principal was kept because of the ACL (see applyGroupSyncMode()).
	 *
	 * @param string $email email of a Group principal
	 * @return ?int (negative) id of the group, or null if not found
	 */
	public function groupByAclIdentifier(string $email) : ?int
	{
		[$local, $domain] = explode('@', strtolower($email), 2)+[1 => ''];
		if ($domain === strtolower($this->defaultDomain))
		{
			if (str_starts_with($local, self::NON_MAILBOX_GROUP_PREFIX))
			{
				$local = substr($local, strlen(self::NON_MAILBOX_GROUP_PREFIX));
			}
			foreach (Api\Accounts::getInstance()->search(['type' => 'groups', 'hidden' => null]) as $account_id => $group)
			{
				if (self::name2stalwart($group['account_lid']) === $local)
				{
					return (int)$account_id;
				}
			}
		}
		return ($account_id = Api\Accounts::getInstance()->name2id($email, 'account_email', 'g')) ? (int)$account_id : null;
	}

	/**
	 * Mailboxes of the users of the default domain, which share a folder with the given Group principal (ACL)
	 *
	 * @param string $groupId Stalwart id of the group principal
	 * @return string[] "<user>:<folder>" for each ACL entry of the group
	 */
	public function groupAclUsage(string $groupId) : array
	{
		$domainId = $this->domainId($this->defaultDomain);
		$response = $this->jmapClient()->jmapCall([
			['x:Account/query', ['filter' => ['domainId' => $domainId]], 'a'],
		], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
		$users = [];
		foreach(array_chunk($response['methodResponses'][0][1]['ids'] ?? [], 50) as $ids)
		{
			$response = $this->jmapClient()->jmapCall([
				['x:Account/get', ['ids' => $ids, 'properties' => ['name', '@type']], 'a'],
			], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
			foreach($response['methodResponses'][0][1]['list'] ?? [] as $account)
			{
				if (($account['@type'] ?? 'User') !== 'Group') $users[$account['id']] = $account['name'];
			}
		}
		$used = [];
		foreach(array_chunk(array_keys($users), 15) as $chunk)	// maxCallsInRequest
		{
			$calls = [];
			foreach($chunk as $n => $accountId)
			{
				$calls[] = ['Mailbox/get', ['accountId' => $accountId, 'properties' => ['name', 'shareWith']], 'm'.$n];
			}
			$response = $this->jmapClient()->jmapCall($calls, [...JmapHttp::JMAP_MAIL, JmapHttp::JMAP_MAIL_SHARE]);
			foreach($response['methodResponses'] as $n => $method)
			{
				foreach($method[0] === 'Mailbox/get' ? $method[1]['list'] ?? [] : [] as $mailbox)
				{
					if (isset(((array)($mailbox['shareWith'] ?? []))[$groupId]))
					{
						$used[] = $users[$chunk[$n]].':'.$mailbox['name'];
					}
				}
			}
		}
		return $used;
	}

	/**
	 * Remove the roles Sent and Drafts from the folders of an ACL-only group principal
	 *
	 * Stalwart does NOT allow to change the role of the Inbox, Junk and Trash folders (invalidProperties, tested 2026-12-10).
	 *
	 * Stalwart creates the default folders with their roles for every Group principal and members get access to them: clients
	 * (eg. Samsung Mail) then pick the group's Sent folder to store sent mails, visible for all members. The group's mailbox is
	 * not used, it only needs to exist for the ACLs. Failures are only logged, a group must never fail to sync because of that.
	 *
	 * @param string $groupId
	 * @return void
	 */
	public function stripGroupRoles(string $groupId) : void
	{
		try {
			$response = $this->jmapClient()->jmapCall([
				['Mailbox/get', ['accountId' => $groupId, 'properties' => ['name', 'role']], 'a'],
			], JmapHttp::JMAP_MAIL);
			$update = [];
			foreach($response['methodResponses'][0][1]['list'] ?? [] as $mailbox)
			{
				if (in_array($mailbox['role'] ?? null, ['sent', 'drafts'], true))
				{
					$update[$mailbox['id']] = ['role' => null];
				}
			}
			if ($update)
			{
				$response = $this->jmapClient()->jmapCall([
					['Mailbox/set', ['accountId' => $groupId, 'update' => $update], 'a'],
				], JmapHttp::JMAP_MAIL);
				if (!empty($response['methodResponses'][0][1]['notUpdated']))
				{
					error_log(__METHOD__."('$groupId') could not remove all roles: ".json_encode($response['methodResponses'][0][1]['notUpdated']));
				}
			}
		}
		catch (\Throwable $e) {
			error_log(__METHOD__."('$groupId') failed: ".$e->getMessage());
		}
	}

	/**
	 * Delete the mailing-list with the given address, if there is one
	 *
	 * Must use x:MailingList/set: lists have their own ids, which overlap with the ones of accounts,
	 * so x:Account/set with the id of a list deletes an unrelated account!
	 *
	 * @param string $email address of the list
	 * @return void
	 * @throws \Exception if the list could not be deleted
	 */
	protected function deleteMailingList(string $email) : void
	{
		foreach ($this->getMailingListByRecipient($email, false, true) as $list)
		{
			if (strtolower($list['emailAddress']) === strtolower($email))
			{
				$response = $this->jmapClient()->jmapCall([
					['x:MailingList/set', [
						'destroy' => [$list['id']],
					], 'a'],
				], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
				if (!in_array($list['id'], $response['methodResponses'][0][1]['destroyed'] ?? []))
				{
					throw new \Exception("Could not delete mailing list '$email'!");
				}
				break;
			}
		}
	}

	/**
	 * Create the mailing-list of a group, if it does not exist yet (cheap check, members are synced by saving the group)
	 *
	 * @param int $account_id
	 * @param string $account_lid
	 * @return void
	 */
	protected function ensureGroupMailingList(int $account_id, string $account_lid) : void
	{
		if (!($email = $this->groupAddress($account_id)))
		{
			return;
		}
		foreach($this->getMailingListByRecipient($email, false, true) as $list)
		{
			if (strtolower($list['emailAddress']) === strtolower($email))
			{
				return;
			}
		}
		$this->syncGroupMailingList($account_id, $account_lid, $email);
	}

	/**
	 * Create or update the mailing-list of a group, with its members as recipients
	 *
	 * @param int $account_id
	 * @param string $account_lid
	 * @param ?string $account_email address of the list
	 * @param ?string[] $aliases further addresses of the list, null: leave them untouched
	 * @return void
	 */
	protected function syncGroupMailingList(int $account_id, string $account_lid, ?string $account_email, ?array $aliases=null) : void
	{
		if (empty($account_email)) return;
		$this->mailingList($account_email, self::listRecipients(array_map(fn($account_id) => Api\Accounts::id2name($account_id, 'account_email'),
				$this->groupMembers($account_id)), $account_email, $this->archiveMailbox($account_email)),
			null, isset($aliases) ? $this->groupAliasObjects($aliases, $account_email) : null, lang('Group').' '.$account_lid);
	}

	/**
	 * Alias objects for the addresses of a group's list or mailbox, without the address of the list or mailbox itself
	 *
	 * @param string[] $aliases
	 * @param string $email address of the list or mailbox
	 * @return array[] see aliasObjects()
	 * @throws \Exception 422 for an address on an unknown domain
	 */
	protected function groupAliasObjects(array $aliases, string $email) : array
	{
		[$name, $domain] = explode('@', strtolower($email), 2)+[1 => ''];
		$own = ['name' => self::name2stalwart($name), 'domainId' => $this->domainIdOrAliasDomain($domain)];
		return array_values(array_filter($this->aliasObjects($aliases, $email, $own['name']),
			static fn($a) => $a['name'] !== $own['name'] || $a['domainId'] !== $own['domainId']));
	}

	/**
	 * Resolve an email address to its JMAP Principal id, via the ADMIN session - same
	 * Principal/query pattern as Imap\Jmap::jmapPrincipalId(), which isn't reachable from here
	 * (different class, bound to a different, per-user session, not this admin-automation one).
	 *
	 * @param string $email
	 * @return ?string null if not found
	 */
	protected function jmapPrincipalId(string $email) : ?string
	{
		static $cache = [];
		if (!array_key_exists($email, $cache))
		{
			$response = $this->jmapClient()->jmapCall([
				['Principal/query', ['filter' => ['email' => $email]], 'a'],
			], [JmapHttp::JMAP_CORE, JmapHttp::JMAP_PRINCIPALS]);
			$cache[$email] = $response['methodResponses'][0][1]['ids'][0] ?? null;
		}
		return $cache[$email];
	}

	/**
	 * Get $email's own impersonated IMAP connection, the same way sieveConnection() (a few hundred
	 * lines down in this same file) already does for Sieve access - see its own docblock for why a
	 * tenant-admin jmapClient() connection cannot act on any account but its own ("A tenant admin
	 * can NOT access the Sieve scripts of other accounts via JMAP ... so we use an admin connection
	 * of the account's IMAP class, which impersonates the mailbox, eg. managementserver_stalwart
	 * gets a token from the MServer for it").
	 *
	 * @param string $email
	 * @return ?Mail\Imap\Jmap null if there is no account to impersonate through, or impersonation fails
	 */
	protected function impersonatedImap(string $email) : ?Mail\Imap\Jmap
	{
		if (!empty($this->account) && $this->account instanceof Mail\Account)
		{
			try {
				$imap = $this->account->imapServer($email);
				if ($imap instanceof Mail\Imap\Jmap)
				{
					return $imap;
				}
			}
			catch (\Throwable $e) {
				error_log(__METHOD__."('$email') no impersonated IMAP connection: ".get_class($e).': '.$e->getMessage());
			}
		}
		return null;
	}

	/**
	 * Get the right JMAP client + accountId to create/revoke $email's own app-password on.
	 *
	 * jmapClient() returns an ADMIN (tenant-admin) connection, which on hosting (where it is an
	 * API key, not a real password) has no "impersonate" permission and can NEVER act on any
	 * account other than its own, however that account's id gets resolved - Stalwart rejects any
	 * other accountId outright with "accountId does not correspond to a valid account" (confirmed
	 * live, 2026-12-18, against bb-trunk.egroupware.de). impersonatedImap($email)'s own jmapClient()
	 * is bound to $email's own account, so its bootstrap-resolved accountId is trustworthy directly,
	 * no separate Principal/query needed. Falls back to the plain admin jmapClient()+Principal/query
	 * (boulder-style direct admin credential, not hosting-impersonated, where jmapClient() already
	 * has the needed rights) when there is no account to impersonate through, or impersonation fails.
	 *
	 * NOT used by createAppPassword()/revokeAppPassword() on hosting (managementserver_stalwart):
	 * Stalwart refuses x:AppPassword/set outright for ANY impersonated session, so those two route
	 * through the MServer's stalwart_(create|revoke)_app_password instead - see their own docblocks.
	 * This stays the right mechanism for every other JMAP call this class makes for $email (eg. a
	 * future per-user operation that Stalwart does permit for an impersonated session).
	 *
	 * @param string $email
	 * @return array{0: object, 1: ?string} [$jmap, $accountId] - $accountId null if $email has no
	 *  Stalwart account at all; $jmap is untyped since a test's recording stand-in only needs to
	 *  support jmapCall(), not the full real client
	 */
	protected function jmapClientFor(string $email) : array
	{
		if (($imap = $this->impersonatedImap($email)) && ($jmap = $imap->jmapClient()) && $jmap->accountId)
		{
			return [$jmap, $jmap->accountId];
		}
		$jmap = $this->jmapClient();
		return [$jmap, $this->jmapPrincipalId($email)];
	}

	/**
	 * Explicit allow-list for createAppPassword()'s `{"@type":"Replace",...}` permissions,
	 * scoped to exactly what "Stalwart direct access (IMAP/POP3/SMTP/JMAP)" promises - Stalwart's
	 * own `Replace` mode "keeps only the listed permissions that the account ALSO holds" (its
	 * docs' own wording) and can NEVER extend an account's permissions, only narrow them - so this
	 * list being an ALLOW-list (not a deny-list of admin permissions to subtract) is the fail-safe
	 * choice: a name missing from here just makes the credential slightly more restrictive
	 * (a mail feature might not work), never less secure, whereas a deny-list missing even one
	 * `sys*`/admin name would leak it straight through. No `sys*`, `impersonate`, `scimAccess`,
	 * `unlimitedRequests`/`unlimitedUploads`, `live*`/`action*`, or any Calendar/CardDAV/WebDAV/
	 * ManageSieve-protocol permission is EVER in this list, by construction - that's what actually
	 * removes (tenant-)admin rights from the credential, per ralf's explicit request. POP3 IS
	 * included (ralf, 2026-11-26: "we must not exclude POP3, as customers sometimes still use it").
	 *
	 * Names reconstructed from Stalwart's own docs (stalw.art/docs/ref/permissions/,
	 * .../auth/authentication/app-password/) 2026-11-26 - the IMAP/ImapMetadata/Pop3 names are
	 * cross-confirmed verbatim across two independent fetches; the Jmap* group operation names
	 * follow the documented Get/Changes/Query/QueryChanges/Create/Update/Destroy pattern matching
	 * each JMAP method 1:1 (eg. Mailbox/get -> jmapMailboxGet) and are internally consistent, but
	 * were not confirmed character-for-character against the live reference page - if a real
	 * Stalwart server rejects/drops one, it only needs correcting here, nothing else depends on
	 * the exact list. JmapSieveScript is included because EGroupware's OWN Sieve\Jmap already
	 * requires it (urn:ietf:params:jmap:sieve, see api/src/Mail/Sieve/Jmap.php) for vacation
	 * notice/filter management - genuinely part of this account's own "JMAP" mail surface.
	 * Deliberately EXCLUDED despite being mail-adjacent: Sieve (the raw ManageSieve TCP protocol,
	 * as opposed to JMAP's own sieve-script methods above - not promised by the feature's own
	 * label), JmapPrincipal/JmapShareNotification (can enumerate/reveal other accounts).
	 */
	const APP_PASSWORD_PERMISSIONS = [
		'authenticate', 'authenticateWithAlias', 'emailSend', 'emailReceive',
		// Imap + ImapMetadata (31 names)
		'imapAuthenticate', 'imapAclGet', 'imapAclSet', 'imapMyRights', 'imapListRights',
		'imapAppend', 'imapCapability', 'imapId', 'imapCopy', 'imapMove', 'imapCreate',
		'imapDelete', 'imapEnable', 'imapExpunge', 'imapFetch', 'imapIdle', 'imapList',
		'imapLsub', 'imapNamespace', 'imapRename', 'imapSearch', 'imapSort', 'imapSelect',
		'imapExamine', 'imapStatus', 'imapStore', 'imapSubscribe', 'imapThread',
		'imapMetadataGet', 'imapMetadataSet', 'imapMetadataPrivate',
		// Pop3 (6 names)
		'pop3Authenticate', 'pop3List', 'pop3Uidl', 'pop3Stat', 'pop3Retr', 'pop3Dele',
		// Jmap* mail-relevant groups
		'jmapCoreEcho',
		'jmapMailboxGet', 'jmapMailboxChanges', 'jmapMailboxQuery', 'jmapMailboxQueryChanges',
		'jmapMailboxCreate', 'jmapMailboxUpdate', 'jmapMailboxDestroy',
		'jmapEmailGet', 'jmapEmailChanges', 'jmapEmailQuery', 'jmapEmailQueryChanges',
		'jmapEmailCreate', 'jmapEmailUpdate', 'jmapEmailDestroy', 'jmapEmailCopy',
		'jmapEmailImport', 'jmapEmailParse',
		'jmapEmailSubmissionGet', 'jmapEmailSubmissionChanges', 'jmapEmailSubmissionQuery',
		'jmapEmailSubmissionQueryChanges', 'jmapEmailSubmissionCreate', 'jmapEmailSubmissionUpdate',
		'jmapEmailSubmissionDestroy',
		'jmapThreadGet', 'jmapThreadChanges',
		'jmapBlobGet', 'jmapBlobCopy', 'jmapBlobLookup', 'jmapBlobUpload',
		'jmapIdentityGet', 'jmapIdentityChanges', 'jmapIdentityCreate', 'jmapIdentityUpdate',
		'jmapIdentityDestroy',
		'jmapSearchSnippetGet',
		'jmapPushSubscriptionGet', 'jmapPushSubscriptionCreate', 'jmapPushSubscriptionUpdate',
		'jmapPushSubscriptionDestroy',
		'jmapQuotaGet', 'jmapQuotaChanges', 'jmapQuotaQuery', 'jmapQuotaQueryChanges',
		'jmapVacationResponseGet', 'jmapVacationResponseCreate', 'jmapVacationResponseUpdate',
		'jmapVacationResponseDestroy',
		'jmapSieveScriptGet', 'jmapSieveScriptQuery', 'jmapSieveScriptValidate',
		'jmapSieveScriptCreate', 'jmapSieveScriptUpdate', 'jmapSieveScriptDestroy',
	];

	/**
	 * Create a Stalwart-native "App Password" for direct IMAP/POP3/SMTP/JMAP access, bypassing
	 * EGroupware entirely - the Stalwart-app-password counterpart of Api\Auth\Token's own
	 * EGroupware-scoped app-passwords (see Admin/Preferences > Application passwords). Uses
	 * Stalwart's own `AppPassword` JMAP object (`urn:stalwart:jmap`'s `x:AppPassword/set`), NOT
	 * `ApiKey` - an ApiKey only authenticates against Stalwart's management/JMAP API, never the
	 * mail protocols this feature is for.
	 *
	 * Permissions use Stalwart's `Replace` mode with APP_PASSWORD_PERMISSIONS (see its own
	 * docblock for why this is an allow-list, not a deny-list) - this is what actually keeps any
	 * (tenant-)admin/management capability the underlying account might ALSO hold from ever
	 * reaching this credential, regardless of what $email's own account can otherwise do.
	 *
	 * @param string $email target EGroupware user's own mail identity on this shared account
	 * @param string $description shown back to the user in their own app-password list
	 * @param ?\DateTimeInterface $until optional expiry - passed through as Stalwart's own
	 *  expiresAt, so Stalwart independently enforces it regardless of EGroupware's own bookkeeping
	 * @return array {id: string, secret: string, username: string} secret is returned ONLY here,
	 *  by this one call - Stalwart never exposes it again afterwards
	 * @throws Api\Exception\NotFound if $email has no Stalwart account
	 * @throws Api\Exception if Stalwart refused to create the app-password
	 */
	public function createAppPassword(string $email, string $description, ?\DateTimeInterface $until=null) : array
	{
		// hosting only: Stalwart refuses x:AppPassword/set outright for ANY session obtained via
		// master-login/impersonation (confirmed live, 2026-12-18, against bb-trunk.egroupware.de -
		// "forbidden, You are not authorized to create, update or destroy objects of this type"),
		// regardless of the token's granted permissions - the exact same problem createKey() (ApiKey
		// creation, managementserver_stalwart_provision) already had to solve the same way: do it via
		// the MServer's own system-admin registry() session instead (stalwart_create_app_password),
		// which never leaves the MServer and genuinely has the rights impersonation deliberately
		// lacks. impersonatedImap($email) returns a managementserver_stalwart instance on hosting -
		// delegate to its own createAppPassword() if it has one (duck-typed, same reasoning as
		// sieveConnection()'s instanceof check: never name the hosting-only class in this community
		// file) rather than ever attempting the JMAP call ourselves in that case.
		if (($imap = $this->impersonatedImap($email)) && method_exists($imap, 'createAppPassword'))
		{
			return $imap->createAppPassword($email, $description, $until);
		}
		[$jmap, $principalId] = $this->jmapClientFor($email);
		if (!$principalId)
		{
			throw new Api\Exception\NotFound("No Stalwart account for $email");
		}
		$create = [
			'description' => $description,
			'permissions' => [
				'@type' => 'Replace',
				'permissions' => array_fill_keys(self::APP_PASSWORD_PERMISSIONS, true),
			],
		];
		if ($until)
		{
			$create['expiresAt'] = $until->format('Y-m-d\TH:i:s\Z');
		}
		$response = $jmap->jmapCall([
			['x:AppPassword/set', ['accountId' => $principalId, 'create' => ['p1' => $create]], 'c'],
		], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
		$created = $response['methodResponses'][0][1]['created']['p1'] ?? null;
		if (!$created)
		{
			throw new Api\Exception($response['methodResponses'][0][1]['notCreated']['p1']['description'] ??
				'Stalwart did not create the app-password');
		}
		return ['id' => $created['id'], 'secret' => $created['secret'], 'username' => $email];
	}

	/**
	 * Revoke (destroy) a Stalwart app-password created by createAppPassword() - permanent, cannot
	 * be undone (Stalwart has no "reactivate a destroyed AppPassword" operation).
	 *
	 * @param string $email target EGroupware user's own mail identity on this shared account
	 * @param string $appPasswordId the id createAppPassword() returned
	 * @throws Api\Exception\NotFound if $email has no Stalwart account
	 */
	public function revokeAppPassword(string $email, string $appPasswordId) : void
	{
		// hosting only: same reason as createAppPassword() - see its own docblock
		if (($imap = $this->impersonatedImap($email)) && method_exists($imap, 'revokeAppPassword'))
		{
			$imap->revokeAppPassword($email, $appPasswordId);
			return;
		}
		[$jmap, $principalId] = $this->jmapClientFor($email);
		if (!$principalId)
		{
			throw new Api\Exception\NotFound("No Stalwart account for $email");
		}
		$jmap->jmapCall([
			['x:AppPassword/set', ['accountId' => $principalId, 'destroy' => [$appPasswordId]], 'd'],
		], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
	}

	/**
	 * Full read/write/create/delete/submit access for a shared group-mailbox's own members -
	 * deliberately NOT mayShare, so a member can never themselves grant others access to the
	 * group's shared mailbox (that stays an admin-only action, via this group's own membership).
	 */
	const MAILBOX_RIGHTS_FULL_MEMBER = [
		'mayReadItems' => true,
		'mayAddItems' => true,
		'mayRemoveItems' => true,
		'maySetSeen' => true,
		'maySetKeywords' => true,
		'mayCreateChild' => true,
		'mayRename' => true,
		'mayDelete' => true,
		'maySubmit' => true,
		'mayShare' => false,
	];

	/**
	 * Grant/revoke a shared group-mailbox's own INBOX ACL shares to match current group
	 * membership - diffs live against the mailbox's own current shareWith every time (same
	 * "recompute, don't track prior grants ourselves" philosophy as GROUP_SYNC_LIST's mailing-
	 * list recipients, see group()) - no new storage needed. Only the group's own INBOX is
	 * shared (matching this mode's own "a real shared mailbox", not per-subfolder sharing).
	 *
	 * @param ?int $account_id null to revoke every existing share without granting anyone (used
	 *  by revokeAllMailboxShares() when leaving this mode - the group's own EGroupware membership
	 *  is irrelevant there, every current share must simply go)
	 * @param string $groupId this group's own (unprefixed) Stalwart Group/Account id - also the
	 *  JMAP accountId its own Mailbox objects live under
	 * @return void
	 */
	protected function syncMailboxShares(?int $account_id, string $groupId) : void
	{
		$memberEmails = $account_id === null ? [] : array_values(array_filter(array_map(
			fn($member_id) => Api\Accounts::id2name($member_id, 'account_email'),
			$this->groupMembers($account_id))));

		$response = $this->jmapClient()->jmapCall([
			['Mailbox/query', ['accountId' => $groupId, 'filter' => ['role' => 'inbox']], 'a'],
			['Mailbox/get', [
				'accountId' => $groupId,
				'#ids' => ['name' => 'Mailbox/query', 'path' => '/ids', 'resultOf' => 'a'],
				'properties' => ['id', 'shareWith'],
			], 'b'],
		], [...JmapHttp::JMAP_MAIL, JmapHttp::JMAP_MAIL_SHARE]);
		if (!($inbox = $response['methodResponses'][1][1]['list'][0] ?? null))
		{
			throw new \Exception("Could not find group's own Inbox (accountId '$groupId') to share!");
		}
		$currentShares = array_keys((array)($inbox['shareWith'] ?? []));
		$wantedPrincipalIds = array_values(array_filter(array_map(
			fn($email) => $this->jmapPrincipalId($email), $memberEmails)));

		$patch = [];
		foreach (array_diff($wantedPrincipalIds, $currentShares) as $principalId)
		{
			$patch['shareWith/'.$principalId] = self::MAILBOX_RIGHTS_FULL_MEMBER;
		}
		foreach (array_diff($currentShares, $wantedPrincipalIds) as $principalId)
		{
			$patch['shareWith/'.$principalId] = null;
		}
		if (!$patch) return;

		$response = $this->jmapClient()->jmapCall([
			['Mailbox/set', [
				'accountId' => $groupId,
				'update' => [$inbox['id'] => $patch],
			], 'a'],
		], [...JmapHttp::JMAP_MAIL, JmapHttp::JMAP_MAIL_SHARE]);
		if (!empty($response['methodResponses'][0][1]['notUpdated'][$inbox['id']]))
		{
			throw new \Exception('Could not update group mailbox shares: '.
				json_encode($response['methodResponses'][0][1]['notUpdated'][$inbox['id']]));
		}
	}

	/**
	 * Revoke every member's ACL share on a group's own (unprefixed, real) shared mailbox, without
	 * touching the mailbox or its mail at all - the only automatic cleanup step when leaving
	 * GROUP_SYNC_MAILBOX for any other mode (see updateGroup()'s own comment and the plan's
	 * "Mailbox-deletion policy" note) - actually deleting the mailbox itself requires a separate,
	 * explicit admin action, never an automatic side effect of a mode change.
	 *
	 * @param string $account_lid
	 * @return void
	 */
	protected function revokeAllMailboxShares(string $account_lid) : void
	{
		$name = self::name2stalwart($account_lid);
		// UNPREFIXED - the real shared mailbox, not the noreply- one; never the INBOX of a user with that name
		if (($groupId = $this->groupPrincipals([$name])[$name]['id'] ?? null))
		{
			$this->syncMailboxShares(null, $groupId);
		}
	}

	/**
	 * Sync the given groups to Stalwart, if not already exist, and return their ids
	 *
	 * @param string[] $memberships account_id => account_lid pairs
	 * @return string[]
	 */
	protected function groupIds(array $memberships)
	{
		$memberships = self::name2stalwart($memberships);
		$stalwartIds = [];
		foreach($this->db->select(self::TABLE, '*', [
			'account_id' => array_keys($memberships),
			'mail_type' => self::TYPE_ENABLED
		], __LINE__, __FILE__) as $row)
		{
			$stalwartIds[$row['account_id']] = $row['mail_value'];
		}
		$domainId = $this->domainId($this->defaultDomain) ?? throw new \Exception("Domain '$this->defaultDomain' not found!");
		// all accounts of the domain, page by page: Stalwart returns only one page per query, a domain with more users and groups than
		// that would otherwise show its further groups as missing, and creating them fails (primaryKeyViolation: they exist)
		$accounts = [];
		for($position = 0; ; $position += self::ACCOUNT_QUERY_PAGE)
		{
			$response = $this->jmapClient()->jmapCall([
				['x:Account/query', [
					'filter' => /*JmapHttp::filterConditions('AND', [
						JmapHttp::filterConditions('OR', ['name' => array_diff_key($memberships, array_flip($stalwartIds))]),*/
					[
						'domainId' => $domainId,
					],
					'position' => $position,
					'limit' => self::ACCOUNT_QUERY_PAGE,
				], 'b'],
				['x:Account/get', [
					'#ids' => ['name' => 'x:Account/query', 'path' => '/ids', 'resultOf' => 'b'],
					// only id, name and type are used, the full accounts (quotas, aliases, memberships) are much slower
					'properties' => ['name', '@type'],
				], 'c'],
			], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
			$page = $response['methodResponses'][1][1]['list'] ?? [];
			$accounts = array_merge($accounts, $page);
			if (count($response['methodResponses'][0][1]['ids'] ?? $page) < self::ACCOUNT_QUERY_PAGE)
			{
				break;
			}
		}
		$taken = [];	// names held by users (or other non-group accounts)
		foreach($accounts as $group)
		{
			// a user with the name of a group is skipped, not thrown on: syncing a member must not fail because of a group
			if (($group['@type'] ?? null) !== 'Group')
			{
				$taken[$group['name']] = true;
				// an id stored by an older version, which did not check the type
				foreach(array_keys($stalwartIds, $group['id'], true) as $key)
				{
					unset($stalwartIds[$key]);
				}
				continue;
			}
			if (($key=array_search($group['name'], $memberships)) !== false ||
				str_starts_with($group['name'], self::NON_MAILBOX_GROUP_PREFIX) &&
					($key=array_search(substr($group['name'], strlen(self::NON_MAILBOX_GROUP_PREFIX)), $memberships)) !== false)
			{
				$stalwartIds[$key] = $group['id'];
				$this->db->insert(self::TABLE, [
					'mail_value' => $group['id'],
				], [
					'account_id' => $key,
					'mail_type' => self::TYPE_ENABLED,
				], __LINE__, __FILE__, self::APP);	// update, else every run adds another row
			}
		}
		// create still missing groups on Stalwart side - unless that group's own explicitly
		// configured sync mode is GROUP_SYNC_NONE: a group explicitly opted out of Stalwart sync
		// must stay absent from memberGroupIds too, or simply syncing an unrelated member's own
		// account would silently recreate a group principal for it, defeating that choice.
		// GROUP_SYNC_MAILBOX resolves to the real, unprefixed, mailbox-enabled principal here too
		// (same one updateGroup()'s own dispatcher creates/maintains) - this method only ever
		// resolves/creates the principal id for memberGroupIds, it never touches ACL shares
		// itself (that stays this group's OWN save's job, via updateGroup()'s dispatcher).
		$methodcalls = [
			['x:Account/set', [
				'create' => []], 'a'
			],
		];
		if (($missing = array_diff_key($memberships, $stalwartIds)))
		{
			foreach ($missing as $account_id => $account_lid)
			{
				// none: opted out, list: only a mailing-list (created here, if missing, as before the principal creation did), no group principal
				if (($mode = $this->groupSyncMode((int)$account_id)) === self::GROUP_SYNC_NONE)
				{
					continue;
				}
				if ($mode === self::GROUP_SYNC_LIST)
				{
					$this->ensureGroupMailingList((int)$account_id, $account_lid);
					continue;
				}
				// group() would fail to create a principal under a name a user holds
				if (isset($taken[$used = ($mode === self::GROUP_SYNC_MAILBOX ? '' : self::NON_MAILBOX_GROUP_PREFIX).$account_lid]))
				{
					self::$warnings[] = lang('An account named %1 exists on the mail server, the group can not be synced!', $used).' '.lang('Skipped.');
					continue;
				}
				$stalwartIds[$account_id] = $this->group($account_id, $account_lid,
					in_array($mode, [self::GROUP_SYNC_LIST, self::GROUP_SYNC_MAILBOX], true) ?
						Api\Accounts::id2name($account_id, 'account_email') : null,
					false, $mode === self::GROUP_SYNC_MAILBOX);
			}
		}
		return array_values($stalwartIds);
	}

	/**
	 * Create or update group
	 *
	 * @param int $account_id
	 * @param string $account_lid
	 * @param string|null $account_email
	 * @param bool|null $exists null: check, false: does not exist, true: does already exist (but groupId not known)
	 * @param bool $is_shared_mailbox
	 * @param ?string[] $aliases further addresses of a shared mailbox, null: leave them untouched
	 * @return string group ID
	 */
	public function group(int $account_id, string $account_lid, ?string $account_email, ?bool $exists=null, bool $is_shared_mailbox=false, ?array $aliases=null)
	{
		$domainId = $this->domainId($this->defaultDomain);
		$name = self::name2stalwart($account_lid);
		$prefix = empty($account_email) || !$is_shared_mailbox ? self::NON_MAILBOX_GROUP_PREFIX : '';
		$account = array_filter([
			'@type' => 'Group',
			'name' => $prefix.$name,
			'description' => $account_lid,
			//'emailAddress' => strtolower($account_lid.'@'.$this->defaultDomain),  // is server-set by name and domainId
			'domainId' => $domainId,
			//'quotas' => ['maxDiskQuota' => $_quota ? $_quota << 20 : null],
		]);
		// only a shared mailbox has aliases, a noreply- group must not receive mail under one
		// (the principal's own address is name@defaultDomain, not necessarily the group's email)
		$alias_objects = $prefix !== '' ? [] :
			(isset($aliases) ? $this->groupAliasObjects($aliases, $name.'@'.$this->defaultDomain) : null);
		// check if group already exists with or without prefix, a user holding the name to use throws, never gets renamed
		if ($exists !== false)
		{
			$found = $this->groupPrincipals([$name, self::NON_MAILBOX_GROUP_PREFIX.$name], $prefix.$name);
		}
		if ($exists !== false && ($group = $found[$name] ?? $found[self::NON_MAILBOX_GROUP_PREFIX.$name] ?? null))
		{
			$groupId = $group['id'];
			$diff = array_diff_assoc($account, $group);
			// array_diff_assoc() is flat only, aliasesPatch() returns the complete new map
			if (isset($alias_objects) &&
				($patch = $this->aliasesPatch($alias_objects, $group['aliases'] ?? null)) != (object)($group['aliases'] ?? []))
			{
				$diff['aliases'] = $patch;
			}
			if ($diff)
			{
				// update group
				$response = $this->jmapClient()->jmapCall([
					['x:Account/set', [
						'update' => (object)[$groupId => $diff],
					], 'a'],
				], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
			}
		}
		else
		{
			if ($alias_objects)
			{
				$account['aliases'] = $this->aliasesPatch($alias_objects);
			}
			// create group
			$response = $this->jmapClient()->jmapCall([
				['x:Account/set', [
					'create' => ['new1' => $account],
				], 'a'],
			], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
			$groupId = $response['methodResponses'][0][1]['created']['new1']['id'] ?? throw new \Exception("Could not create group '$account_lid'!");
			$this->db->insert(self::TABLE, [
				'mail_value' => $groupId,
			], [
				'account_id' => $account_id,
				'mail_type' => self::TYPE_ENABLED,
			], __LINE__, __FILE__, self::APP);
		}
		// ACL-only group: members must not find sent mails etc. in the folders of the group
		if ($prefix !== '')
		{
			$this->stripGroupRoles($groupId);
		}
		// update mailing list, if required
		if (!empty($account_email) && !$is_shared_mailbox)
		{
			$this->syncGroupMailingList($account_id, $account_lid, $account_email);
		}
		// remove evtl. existing mailing-list
		else
		{
			if (empty($account_email))
			{
				// $account has no 'account_lid' key (only '@type'/'name'/'description'/'domainId',
				// see above) - $name (this group's own Stalwart-sanitized bare name) is the correct
				// value here; using the undefined array key silently produced "@$domain" before,
				// so an existing mailing-list was never actually found/deleted when email was
				// cleared - found while wiring GROUP_SYNC_ACL/NONE through this same branch, which
				// now relies on it being correct
				$account_email = $name.'@'.$this->defaultDomain;
			}
			$this->deleteMailingList($account_email);
		}
		return $groupId;
	}

	/**
	 * Check error caused by one email/alias already used by an other object
	 *
	 * @param ?array $error notCreated / notUpdated error for account to update or create
	 * @param array[] $aliases array of array with values for name and domainId
	 * @return bool true: shared alias was replaced with a mailing-list
	 * @throw \Exception on error
	 */
	function checkErrorEmailTaken(?array $error, array|object &$aliases, $email)
	{
		if (($error['type']??null) === 'primaryKeyViolation' &&
			in_array('email', $error['properties']??[]) &&
			!empty($error['objectId']['id']) &&
			($object = $this->get($error['objectId']['object'], $error['objectId']['id'])))
		{
			$key = array_search($object['emailAddress'], $emails = $this->aliases2emails($aliases));

			switch($error['objectId']['object'])
			{
				// alias address already hold by a mailing-list --> add the other account too
				case 'MailingList':
					if ($key !== false)
					{
						$this->mailingList($object['emailAddress'], array_merge(array_keys($object['recipients']), (array)$email));
						if (is_object($aliases))
						{
							unset($aliases->$key);
						}
						else
						{
							unset($aliases[$key]);
						}
						return true;    // $email added to MailingList
					}
					break;

				// alias address hold by another account --> remove alias and add both to new mailing-list
				case 'Account':
					// alias is the email address of another account: an account and a mailing-list or alias can NOT share an address
					// --> skip the alias in favor of the account (does NOT fail, eg. a migration), the alias stays in EGroupware
					if ($key !== false)
					{
						$msg = lang('Email address %1 is already the email address of account %2, it can NOT be used as alias or for a mailing-list!',
							$object['emailAddress'], $object['name']);
						if (!self::$skipTakenAliases)
						{
							throw new \Exception($msg, 409);    // 409 Conflict for the REST API
						}
						self::$warnings[] = $msg.' '.lang('Skipped.');
						if (is_object($aliases))
						{
							unset($aliases->$key);
						}
						else
						{
							unset($aliases[$key]);
						}
						return true;    // --> try again without that alias
					}
					// alias is shared with another account --> create new mailing-list and add both
					$changed = false;
					foreach(array_intersect($emails, $this->aliases2emails($object['aliases'])) as $key => $alias_email)
					{
						$changed = true;
						$alias_key = $this->aliasKey($object['aliases'], [
							'name' => explode('@', $alias_email)[0],
							'domainId' => $this->domainId(explode('@', $alias_email)[1]),
						]);
						// remove offending alias first (aliases is replaced as a whole, null is an invalid value in a map)
						$remaining = $object['aliases'];
						unset($remaining[$alias_key]);
						$response = $this->jmapClient()->jmapCall([
							['x:Account/set', [
								'update' => (object)[$object['id'] => ['aliases' => (object)$remaining]],
							], 'a']
						], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
						if (!array_key_exists($object['id'], $response['methodResponses'][0][1]['updated'] ?? []))
						{
							throw new \Exception("Could not update account $object[emailAddress] to remove alias '$alias_email': ".
								json_encode($response['methodResponses'][0][1]['notUpdated'][$object['id']] ?? $response['methodResponses'][0], JSON_UNESCAPED_SLASHES));
						}
						// further shared aliases of the same account must be removed from the aliases WITHOUT this one, otherwise
						// the update adds this alias (now held by the new mailing-list) again and fails
						$object['aliases'] = $remaining;
						if (is_object($aliases))
						{
							unset($aliases->$key);
						}
						else
						{
							unset($aliases[$key]);
						}
						// then create new mailing list
						// a list of an earlier call may already exist: keep its recipients
						$this->mailingList($alias_email, array_values(array_unique(array_merge(
							array_keys($this->getMailingListByEmail($alias_email)['recipients'] ?? []),
							[$email, $object['emailAddress']]))));
					}
					return $changed;    // nothing changed --> retrying would give the same error again
			}
		}
		return false;
	}

	/**
	 * Convert aliases (array with values for key "name" and "domainId") to email-addresses
	 *
	 * @param array[]|object $aliases
	 * @return string[] email addresses
	 */
	public function aliases2emails(array|object $aliases) : array
	{
		return array_map(fn($alias) => $alias['name'].'@'.$this->domain($alias['domainId']),
			is_array($aliases) ? $aliases : get_object_vars($aliases));
	}

	/**
	 * Create or update a distribution-/mailing-list for the given email address with given members
	 *
	 * @param string $email
	 * @param array $recipients email-addresses
	 * @param string|null $emailAccount accountId currently holding the $email
	 * @param ?array[] $aliases further aliases of the list as alias objects (see aliasObjects()), null: leave them untouched
	 * @param ?string $description
	 * @throws \Exception on error
	 * @return string mailing-list ID
	 */
	public function mailingList(string $email, array $recipients, ?string $emailAccount=null, ?array $aliases=null, ?string $description=null)
	{
		[$name, $domain] = explode('@', $email);
		$domainId = $this->domainId($domain);
		$mailing_list = [
			'name' => self::name2stalwart($name),
			'domainId' => $domainId,
			'recipients' => (object)array_combine(array_values($recipients), array_fill(0, count($recipients), true)),
			'aliases' => $this->aliasesPatch($aliases ?? []),
			'description' => $description,
		];
		// aliases wanted for the list, $aliases is reused below for the ones of the account holding $email
		$new_aliases = $aliases;
		// the list holding $email itself, also a group's list (named like the group, eg. group "SV" --> sv@),
		// otherwise it is not found and creating it again fails with primaryKeyViolation
		// (always, also if an account currently holds $email: a list of an earlier call may already exist)
		$stalwart_mailing_list = $this->getMailingListByEmail($email);
		// remove $email from account currently holding it
		if ($emailAccount)
		{
			$response = $this->jmapClient()->jmapCall([
				['x:Account/get', [
					'id' => $emailAccount,
				], "a"],
			]);
			if (($aliases = $response['methodResponses'][0][1]['list']['id']['aliases'] ?? null) &&
				($key = $this->aliasKey($aliases, [
					'name' => $name,
					'domainId' => $domainId,
				])))
			{
				$aliases[$key] = null;
				$response = $this->jmapClient()->jmapCall([
					['x:Account/set', [
						'update' => [
						'id' => ['aliases' => $aliases],
					]], "a"],
				], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
			}
		}
		// create mailing-list
		if (empty($stalwart_mailing_list))
		{
			$response = $this->jmapClient()->jmapCall([
				['x:MailingList/set', [
					'create' => [
						'new1' => $mailing_list,
					]
				], 'a']
			], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
			$listId = $response['methodResponses'][0][1]['created']['new1']['id'] ??
				throw new \Exception("Mailing list '$email' NOT created: ".json_encode($response, JSON_UNESCAPED_SLASHES));
		}
		// update mailing list, if there is a change in recipients or aliases (null: aliases are not touched)
		elseif (($update = array_filter([
			'recipients' => self::emailPatch($mailing_list['recipients'], $stalwart_mailing_list['recipients']) != (object)[] ?
				$mailing_list['recipients'] : null,
			'aliases' => isset($new_aliases) && ($patch = $this->aliasesPatch($new_aliases, $stalwart_mailing_list['aliases'] ?? null)) !=
				(object)($stalwart_mailing_list['aliases'] ?? []) ? $patch : null,
		])))
		{
			$response = $this->jmapClient()->jmapCall([
				['x:MailingList/set', [
					'update' => (object)[
						$stalwart_mailing_list['id'] => $update,
					]
				], 'a']
			], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
			if (!array_key_exists($stalwart_mailing_list['id'], $response['methodResponses'][0][1]['updated'] ?? []))
			{
				throw new \Exception("Mailing list '$mailing_list[emailAddress]' NOT updated: " . json_encode($response, JSON_UNESCAPED_SLASHES));
			}
		}
		return $stalwart_mailing_list['id'] ?? $listId;
	}

	/**
	 * Get the mailing-list holding the given email address itself (also a group's list)
	 *
	 * The text filter of x:MailingList/query finds lists by their name and recipients, but NOT by their own email address:
	 * searching for "buero@example.org" finds no list "buero", which made creating it a second time fail with
	 * primaryKeyViolation (shared alias of several accounts, eg. buero@example.org).
	 * So we search for the local part and compare the email address.
	 *
	 * @param string $email
	 * @return ?array mailing-list or null if there is none
	 */
	public function getMailingListByEmail(string $email) : ?array
	{
		[$name] = explode('@', $email);
		$response = $this->jmapClient()->jmapCall([
			['x:MailingList/query', [
				'filter' => ['text' => self::name2stalwart($name)],
				'limit' => 500,
			], 'a'],
			['x:MailingList/get', [
				'#ids' => ['name' => 'x:MailingList/query', 'path' => '/ids', 'resultOf' => 'a'],
			], 'b']
		], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
		foreach($response['methodResponses'][1][1]['list'] ?? [] as $list)
		{
			if (strtolower($list['emailAddress'] ?? '') === strtolower($email))
			{
				return $list;
			}
		}
		return null;
	}

	/**
	 * Get all mailing-lists with the given recipient or email
	 *
	 * @param string $recipient email-address
	 * @param bool $return_just_email false: return full mailing-lists, true: return email address of mailing-list
	 * @param bool $return_groups_too false: return no groups, true: also return groups
	 * @return array
	 */
	public function getMailingListByRecipient(string $recipient, bool $return_just_email=false, bool $return_groups_too=false) : array
	{
		$response = $this->jmapClient()->jmapCall([
			['x:MailingList/query', [
				'filter' => [
					'text' => $recipient,
				]
			], 'a'],
			['x:MailingList/get', [
				'#ids' => ['name' => 'x:MailingList/query', 'path' => '/ids', 'resultOf' => 'a'],
			], 'b'],
			// Stalwart 1.2.4 found a just created list only by the local part, not by its full address, until it was updated once
			['x:MailingList/query', [
				'filter' => [
					'text' => explode('@', $recipient)[0],
				]
			], 'c'],
			['x:MailingList/get', [
				'#ids' => ['name' => 'x:MailingList/query', 'path' => '/ids', 'resultOf' => 'c'],
			], 'd'],
		], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
		$lists = array_values(array_column(array_merge($response['methodResponses'][1][1]['list'] ?? [],
			$response['methodResponses'][3][1]['list'] ?? []), null, 'id'));

		// as we can only search field-unspecific, we have to make sure the returned lists really contain $recipient OR use it as emailAddress
		$lists = array_filter($lists, fn($list) => isset($list['recipients'][$recipient]) || $list['emailAddress'] === $recipient);

		// should we return groups used as distribution lists
		if (!$return_groups_too)
		{
			$lists = array_filter($lists, function($list) {
				return Api\Accounts::getInstance()->get_type($list['name']) !== 'g';
			});
		}

		if ($return_just_email)
		{
			return array_map(fn($mailing_list) => $mailing_list['emailAddress'], $lists);
		}
		return $lists;
	}

	/**
	 * JMAP query for one or more objects
	 *
	 * @param string $what name of object e.g. "Account"
	 * @param array $filter JMAP filter
	 * @param bool $multiple false (default): throw if more then one result, true: return array of matches
	 * @return array|null
	 * @throw \Exception for more the one result
	 */
	protected function query(string $what, array $filter, bool $multiple=false) : ?array
	{
		$response = $this->jmapClient()->jmapCall([
			["x:$what/query", [
				'filter' => $filter,
			], 'a']
		], [JmapHttp::JMAP_CORE, self::USING_STALWART]);

		if ($multiple)
		{
			return $response['methodResponses'][0][1]['list'] ?? [];
		}
		if (count($response['methodResponses'][0][1]['list'] ?? []) > 1)
		{
			throw new \Exception("Query for $what object returned more then one result, filter: ".
				json_encode($response, JSON_UNESCAPED_SLASHES|JSON_PRETTY_PRINT));
		}
		return current($response['methodResponses'][0][1]['list'] ?? []);
	}

	/**
	 * JMAP get for one object by its type and ID
	 *
	 * @param string $what name of object e.g. "Account"
	 * @param string $id id
	 * @return array|null
	 * @throw \Exception for more the one result
	 */
	protected function get(string $what, string $id) : ?array
	{
		$response = $this->jmapClient()->jmapCall([
			["x:$what/get", [
				'ids' => [$id],    // "id" is NOT a valid argument and gets ignored, returning ALL objects
			], 'a']
		], [JmapHttp::JMAP_CORE, self::USING_STALWART]);

		return $response['methodResponses'][0][1]['list'][0] ??
			throw new \Exception("Get for $what object with id='$id' returned no result: ".
			json_encode($response, JSON_UNESCAPED_SLASHES|JSON_PRETTY_PRINT));
	}

	/**
	 * Find key / attribute name of given alias
	 *
	 * @param array|object $aliases array or object of aliases
	 * @param string|array $find alias object or emailAddress to search
	 * @return string|null key of alias or null, if not find
	 */
	public function aliasKey(array|object $aliases, string|array $find) : ?string
	{
		if (is_string($find))
		{
			$find = [
				'name' => explode('@', $find)[0],
				'domainId' => $this->domainId(explode('@', $find)[1]),
			];
		}
		foreach($aliases as $id => $alias)
		{
			if ($alias['name'] === $find['name'] && $alias['domainId'] === $find['domainId'])
			{
				return $id;
			}
		}
		return null;
	}

	/**
	 * ML recipients is a map emailAddress => true
	 *
	 * @param array|object $new new email address
	 * @param array|object|null $old existing ones
	 * @return object map or patch for aliases email => true|null
	 */
	protected static function emailPatch(array|object $new, array|object|null $old=null) : object
	{
		if (is_object($new))
		{
			$new = array_keys(get_object_vars($new));
		}
		if (is_object($old))
		{
			$old = array_keys(get_object_vars($old));
		}
		elseif (is_array($old) && is_string(key($old)))
		{
			$old = array_keys($old);
		}
		$recipients = [];
		foreach($old ?? [] as $email)
		{
			if (($key = array_search($email, $new)) !== false)
			{
				unset($new[$key]);
			}
			else
			{
				$recipients[$email] = null;
			}
		}
		foreach($new as $email)
		{
			$recipients[$email] = true;
		}
		return (object)$recipients;    // aliases must be an object, never an array to be a JSON patch
	}

	/**
	 * Aliases is a map, thought Stalwart uses numerical keys "0", "1", ...
	 *
	 * @param array $new
	 * @param array|object|null $old
	 * @return object map or patch for aliases
	 */
	protected function aliasesPatch(array $new, array|object|null $old=null, ?array $lists=null) : object
	{
		$aliases = [];
		foreach($old ?? [] as $key => $alias)
		{
			if (!($found=current(array_filter($new, static function($n) use ($alias)
			{
				return $n['name'] === $alias['name'] && $n['domainId'] === $alias['domainId'];
			}))))
			{
				// removed alias: just leave it out, as "aliases" is replaced as a whole and null is an invalid value in a map
				continue;
			}
			/* EGroupware has no NOT enabled aliases
			elseif ($alias['enabled'] != $found[0]['enabled'])
			{
				$aliases[(string)$key] = $alias;
			}*/
			// alias set/unchanged in $new --> not report in patch
			else
			{
				$aliases[$key] = $alias;
				foreach($new as $k => $n)
				{
					if ($found['name'] === $n['name'] && $found['domainId'] === $n['domainId'])
					{
						unset($new[$k]);
						break;
					}
				}
			}
		}
		// remove mailing-list aliases
		foreach($lists ?? [] as $list)
		{
			if (($key = $this->aliasKey($new, $list['emailAddress'])) !== null)
			{
				unset($new[$key]);
			}
		}
		// keys of the existing aliases can have gaps (after removing one), so start after the highest one
		$next_key = ($old_keys = array_keys(is_object($old) ? get_object_vars($old) : $old ?? [])) ? max($old_keys)+1 : 0;
		foreach(array_values($new) as $k => $alias)
		{
			$aliases[$next_key+$k] = $alias;
		}
		return (object)$aliases;    // aliases must be an object, never an array to be a JSON patch
	}

	/**
	 * Return Jmap client
	 *
	 * @param bool $adminConnection true: return jmapClient with admin rights, false: jmapClient for the current user
	 * @return JmapHttp
	 */
	public function jmapClient(bool $adminConnection=true)
	{
		if (!isset($this->jmap) || $adminConnection !== $this->jmap_is_admin_connection)
		{
			if (($this->jmap_is_admin_connection = $adminConnection))
			{
				// admin credentials are either username and password or an API key (of a tenant admin), used as Bearer token
				$api_key = Api\Jmap::isApiKey($this->account->acc_imap_admin_password);
				if (!$this->account->acc_imap_admin_password || !$api_key && !$this->account->acc_imap_admin_username)
				{
					throw new \InvalidArgumentException("No admin username or password!");
				}
				// Stalwart on another port than 443: only use the port of a JMAP protocol, it could be a real SMTP port otherwise
				$ssl = (int)$this->account->acc_smtp_ssl;
				$this->jmap = new JmapHttp(in_array($ssl & Mail\Account::PROTOCOL_MASK, [Mail\Account::JMAP_HTTP, Mail\Account::JMAP_HTTPS], true) ?
						Mail\Account::jmapUrl($this->account->acc_smtp_host, (int)$this->account->acc_smtp_port, $ssl) : $this->account->acc_smtp_host,
					$api_key ? '' : $this->account->acc_imap_admin_username,
					$this->account->acc_imap_admin_password);
			}
			else
			{
				$this->jmap = new JmapHttp($this->host, $this->acc_smtp_username, $this->acc_smtp_password, $this->jmap_accountId);
			}
		}
		return $this->jmap;
	}

	/**
	 * Sieve connection to the scripts of an account
	 *
	 * A tenant admin can NOT access the Sieve scripts of other accounts via JMAP (accountNotFound: it has no "impersonate"
	 * permission), so we use an admin connection of the account's IMAP class, which impersonates the mailbox, eg.
	 * managementserver_stalwart gets a token from the MServer for it. Without an account or an IMAP class, which can
	 * impersonate, we fall back to the admin JMAP client.
	 *
	 * @param string $accountId Stalwart id of the account
	 * @return Api\Mail\Sieve\Jmap
	 */
	protected function sieveConnection(string $accountId) : Api\Mail\Sieve\Jmap
	{
		if (!empty($this->account) && $this->account instanceof Api\Mail\Account)
		{
			try {
				$response = $this->jmapClient()->jmapCall([
					['x:Account/get', ['ids' => [$accountId], 'properties' => ['emailAddress']], 'a'],
				], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
				if (($mailbox = current($response['methodResponses'][0][1]['list'] ?? [])['emailAddress'] ?? null) &&
					($imap = $this->account->imapServer($mailbox)) instanceof Api\Mail\Imap\Jmap)
				{
					return new Api\Mail\Sieve\Jmap($imap);
				}
			}
			catch (\Throwable $e) {
				error_log(__METHOD__."('$accountId') no impersonated Sieve connection: ".get_class($e).': '.$e->getMessage());
			}
		}
		return new Api\Mail\Sieve\Jmap($this->jmapClient(), $accountId);
	}

	/**
	 * Read or set the forward of an account, which is a Sieve rule "Forward mail to ..." (see Sieve\Forward)
	 *
	 * Reading never fails (an unreadable or not EGroupware script gives no forward), setting does, if the requested forward
	 * differs from the current one and the account has a Sieve script we do not understand, as we would overwrite it.
	 *
	 * @param string $accountId Stalwart id of the account
	 * @param string[]|null $addresses =null read, otherwise forward addresses to set, empty to remove the forward
	 * @param bool $keep =false only to set: keep a copy of the mails in the mailbox, false: "Forward only"
	 * @return array|null|true read: array with keys "addresses" and "keep" or null, set: true if changed
	 * @throws \Exception
	 */
	protected function forward(string $accountId, ?array $addresses=null, bool $keep=false)
	{
		$sieve = $this->sieveConnection($accountId);
		if ($addresses === null)
		{
			return Api\Mail\Sieve\Forward::get($sieve);
		}
		$current = Api\Mail\Sieve\Forward::get($sieve);
		$wanted = array_values(array_unique(array_filter(array_map('trim', $addresses))));
		// nothing to do, also not for a not understood script, if we neither have a forward nor are asked to set one
		if (!$wanted && !$current ||
			$current && $wanted && array_map('strtolower', $current['addresses']) == array_map('strtolower', $wanted) && $current['keep'] === $keep)
		{
			return false;
		}
		return Api\Mail\Sieve\Forward::set($sieve, $wanted, $keep);
	}

	protected static $domainIds;

	/**
	 * Primary email of an account: the one of the addressbook (account_email)
	 *
	 * NOT mail_type=5 of the SQL backend (mailLocalAddress): that is the storage location of the mailbox, which never changes (and
	 * can be on an old domain), so it must be ignored for Stalwart.
	 *
	 * @param int|string $user numerical account-id or account-name
	 * @return string lower-case email address, empty if there is none
	 */
	protected function primaryEmail(int|string $user) : string
	{
		$account_id = is_numeric($user) ? (int)$user : $this->accounts->name2id($user, 'account_lid', 'u');
		return $account_id ? strtolower(trim((string)Api\Accounts::id2name($account_id, 'account_email'))) : '';
	}

	/**
	 * Primary email and aliases of an account, as EGroupware shows them, from the account in Stalwart
	 *
	 * The primary email is the one of the addressbook, EGroupware sends with it. Stalwart has the mailbox address (<account name>@<domain>)
	 * and aliases, so a primary email with an other name-part has to become an alias: setUserData() creates it from the primary email,
	 * also if it is on an alias-domain (domainIdOrAliasDomain()). The mailbox address then is listed as one of the aliases.
	 *
	 * @param string $primary primary email from primaryEmail(), can be empty
	 * @param array $account Stalwart account with values for keys name and emailAddress
	 * @param string[] $aliases lower-case aliases (and lists) of the account as email addresses
	 * @return array [string primary email or '' for the account's own address, string[] aliases]
	 */
	protected function primaryAndAliases(string $primary, array $account, array $aliases) : array
	{
		if ($primary === '' || strpos($primary, '@') === false)
		{
			return ['', $aliases];
		}
		[$name, $domain] = explode('@', $primary, 2);
		// a primary email on a domain Stalwart does not know (eg. an external email of an external account) can not be
		// an alias in Stalwart, but it must survive as primary email in EGroupware
		if (!$this->domainIdOrAliasDomain($domain))
		{
			return [$primary, array_values(array_diff($aliases, [$primary]))];
		}
		// the same name-part on the main domain is the same alias, do not list it twice
		$aliases = array_values(array_diff($aliases, [$primary, $name.'@'.strtolower($this->defaultDomain)]));
		// the mailbox address stays an alias, unless the primary email is it (on the main or an alias-domain)
		if (self::name2stalwart($name) !== $account['name'])
		{
			$aliases[] = strtolower($account['emailAddress']);
		}
		return [$primary, array_values(array_unique($aliases))];
	}

	/**
	 * Is an email address the address of a mailing-list
	 */
	protected function isMailingListAddress(string $email) : bool
	{
		foreach($this->getMailingListByRecipient($email, false, true) as $list)
		{
			if (strtolower($list['emailAddress']) === strtolower($email))
			{
				return true;
			}
		}
		return false;
	}

	/**
	 * Mailbox of the user, whose primary email is the address of a mailing-list: it is a recipient of the list too (eg. an archive mailbox "pr" for the
	 * list personalrat@), as an account and a list can not have the same address
	 *
	 * @param string $list_email address of the list
	 * @return ?string address of the mailbox, null: nobody has the address as primary email, or it is his mailbox address (the user wins, no list)
	 */
	protected function archiveMailbox(string $list_email) : ?string
	{
		if (!($account_id = $this->accounts->name2id($list_email, 'account_email', 'u')) || !($lid = Api\Accounts::id2name($account_id)))
		{
			return null;
		}
		$name = self::name2stalwart($lid);
		return $name !== self::name2stalwart(explode('@', $list_email)[0]) ? $name.'@'.strtolower($this->defaultDomain) : null;
	}

	/**
	 * Recipients of the mailing-list of a group
	 *
	 * @param string[] $emails email addresses of the members
	 * @param string $list_email address of the list
	 * @param ?string $mailbox mailbox address from archiveMailbox(): replaces the list's own address, if a member has it as primary email, and is a recipient
	 * @return string[] lower-case, without duplicates
	 */
	public static function listRecipients(array $emails, string $list_email, ?string $mailbox=null) : array
	{
		$list_email = strtolower($list_email);
		$emails = array_filter(array_map(static fn($e) => strtolower(trim((string)$e)), $emails));
		// a list can not have itself as recipient
		$emails = array_values(array_diff($emails, [$list_email]));
		if ($mailbox)
		{
			$emails[] = strtolower($mailbox);
		}
		return array_values(array_unique($emails));
	}

	/**
	 * Plain email addresses from addresses possibly written as "Name <user@domain>"
	 *
	 * @param string[] $addresses
	 * @return string[] without empty entries and duplicates
	 */
	protected static function plainAddresses(array $addresses) : array
	{
		$plain = [];
		foreach($addresses as $address)
		{
			$address = trim((string)$address);
			if (preg_match('/<([^<>]+)>\s*$/', $address, $matches))
			{
				$address = trim($matches[1]);
			}
			if ($address !== '') $plain[] = $address;
		}
		return array_values(array_unique($plain));
	}

	/**
	 * Alias objects of Stalwart for a list of email addresses
	 *
	 * An address on an alias-domain of the account's domain (full alias-domain: it has the same name-parts as the main domain) is an alias
	 * of the same name-part on the main domain, see domainIdOrAliasDomain(). That is how a primary email on an alias-domain (eg. s.hinkel@meissen-inklusiv.de
	 * for the account shinkel@lebenshilfe-meissen.de) is created as alias, EGroupware and the old Postfix maps treated it as the user's address.
	 *
	 * @param string[] $addresses email addresses (aliases and the primary email, if it differs from the account name)
	 * @param string $mailLocalAddress primary email, an external one (domain unknown to Stalwart) is skipped silently
	 * @param ?string $ownName Stalwart name of the account: its name-part on an alias-domain is no alias, see promoteAliasDomainsOf()
	 * @return array[] alias objects with name, domainId, enable and description, without duplicates
	 * @throws \Exception 422 for an address on an unknown domain, unless self::$skipTakenAliases
	 */
	protected function aliasObjects(array $addresses, string $mailLocalAddress, ?string $ownName=null) : array
	{
		$this->promoteAliasDomainsOf($addresses, $ownName);
		$aliases = [];
		foreach(array_unique($addresses) as $alias)
		{
			[$name, $domain] = explode('@', strtolower($alias));
			if (!($domainId = $this->domainIdOrAliasDomain($domain)))
			{
				// the primary email of an external account can be on a domain not hosted by Stalwart: it is neither created
				// nor sent to Stalwart, but stays in EGroupware (parent::setUserData() stores it in SQL)
				if (strtolower($alias) === strtolower($mailLocalAddress))
				{
					continue;
				}
				// an alias must be on an existing domain or alias-domain (created via mserver or the migration), domains are never created here
				$msg = lang('Domain %1 of alias %2 is neither a domain nor an alias-domain of the mail server, it must be created first!', $domain, $alias);
				if (!self::$skipTakenAliases)
				{
					throw new \Exception($msg, 422);    // 422 Unprocessable Content for the REST API
				}
				self::$warnings[] = $msg.' '.lang('Skipped.');
				continue;
			}
			// the same name-part on the main domain and on its alias-domain is only one alias
			$aliases[$name.'@'.$domainId] = [
				'enable' => true,    // Stalwart 0.16 used 'enabled', 1.0 rejects it with invalidPatch
				'name' => self::name2stalwart($name),
				'domainId' => $domainId,
				'description' => null,  // ToDo: preserve from $userData['stalwart']['aliases']
			];
		}
		return array_values($aliases);
	}

	/**
	 * Get the domainId of the given domain
	 *
	 * @param string $domain
	 * @return string|null
	 */
	function domainId(string $domain) : ?string
	{
		if (self::$domainIds === null)
		{
			self::$domainIds = Api\Cache::getInstance(__CLASS__, 'domainIds-'.$this->account->acc_smtp_host) ?? [];
		}
		if (!array_key_exists($domain, self::$domainIds))
		{
			$response = $this->jmapClient()->jmapCall([
				['x:Domain/query', [
					'filter' => ['name' => $domain],
				], 'a']
			], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
			self::$domainIds[$domain] = $response['methodResponses'][0][1]['ids'][0] ?? null;
			// only permanently cache returned id's, not that there was none yet
			if (isset(self::$domainIds[$domain]))
			{
				Api\Cache::setInstance(__CLASS__, 'domainIds-'.$this->account->acc_smtp_host, self::$domainIds);
			}
		}
		return self::$domainIds[$domain];
	}

	protected static $aliasDomains = [];

	/**
	 * Names of the alias-domains of a domain
	 *
	 * Stalwart knows an alias-domain only as key of the "aliases" map of its main domain, never as domain of its own: x:Domain/query by its name
	 * finds nothing, so domainId() returns null for it.
	 *
	 * @param ?string $domain =null main domain, default the account's domain (self::$defaultDomain)
	 * @return string[] lower-case domain names
	 */
	function aliasDomains(?string $domain=null) : array
	{
		$domain = strtolower($domain ?? $this->defaultDomain ?? '');
		$key = (isset($this->account) ? $this->account->acc_smtp_host : '').'|'.$domain;
		if (!isset(self::$aliasDomains[$key]))
		{
			self::$aliasDomains[$key] = [];
			if ($domain && ($domainId = $this->domainId($domain)))
			{
				$response = $this->jmapClient()->jmapCall([
					['x:Domain/get', [
						'ids' => [$domainId],
						'properties' => ['aliases'],
					], 'a'],
				], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
				self::$aliasDomains[$key] = array_map('strtolower', array_keys((array)($response['methodResponses'][0][1]['list'][0]['aliases'] ?? [])));
			}
		}
		return self::$aliasDomains[$key];
	}

	/**
	 * Marker in the description of a regular Stalwart domain, which stands in for a full alias-domain of the main domain
	 *
	 * A full alias-domain of the old mail farm has all name-parts of the main domain. Stalwart's own alias-domains can not carry a single
	 * address of their own, so a domain with one is created as a regular domain of the tenant (by an admin, via the migration, never by
	 * the customer) and marked with "<marker><main domain>" in its description. Only such domains get the aliases expanded, see expandAliases().
	 */
	const FULL_ALIAS_DOMAIN_MARKER = 'full alias-domain of ';

	protected static $fullAliasDomains = [];

	/**
	 * Regular domains of the tenant, which stand in for a full alias-domain of a domain (see self::FULL_ALIAS_DOMAIN_MARKER)
	 *
	 * Domains are never created here: only domains an admin already created and marked this way qualify.
	 *
	 * @param ?string $domain =null main domain, default the account's domain (self::$defaultDomain)
	 * @return string[] lower-case domain name => domainId
	 */
	function fullAliasDomains(?string $domain=null) : array
	{
		$domain = strtolower($domain ?? $this->defaultDomain ?? '');
		$key = (isset($this->account) ? $this->account->acc_smtp_host : '').'|'.$domain;
		if (!isset(self::$fullAliasDomains[$key]))
		{
			self::$fullAliasDomains[$key] = [];
			if ($domain)
			{
				$response = $this->jmapClient()->jmapCall([
					['x:Domain/get', [
						'ids' => null,
						'properties' => ['name', 'description'],
					], 'a'],
				], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
				foreach($response['methodResponses'][0][1]['list'] ?? [] as $d)
				{
					if (strtolower(trim((string)($d['description'] ?? ''))) === self::FULL_ALIAS_DOMAIN_MARKER.$domain)
					{
						self::$fullAliasDomains[$key][strtolower($d['name'])] = $d['id'];
					}
				}
			}
		}
		return self::$fullAliasDomains[$key];
	}

	/**
	 * true: an address on an alias-domain, which is not the account's name or an alias of the main domain, turns that alias-domain into a regular
	 * domain of its own, see promoteAliasDomain(). false: such an address is created as alias of the main domain (old behavior).
	 */
	public static bool $promoteAliasDomains = true;

	/**
	 * Promote the alias-domains, which have an address of their own in $addresses
	 *
	 * An alias on the main domain is valid on all full alias-domains, an alias on an alias-domain only there. Stalwart's alias-domains can not
	 * carry that, so a domain with such an address becomes a regular domain (promoteAliasDomain()). The name-part of the account itself and a
	 * name-part, which is also an alias of the main domain, are valid on all alias-domains anyway and do not count.
	 *
	 * @param string[] $addresses addresses of the account
	 * @param ?string $ownName Stalwart name of the account
	 */
	protected function promoteAliasDomainsOf(array $addresses, ?string $ownName) : void
	{
		if (!self::$promoteAliasDomains || !($aliasDomains = $this->aliasDomains()))
		{
			return;
		}
		$main = strtolower($this->defaultDomain);
		$mainNames = array_filter([$ownName]);
		foreach($addresses as $address)
		{
			[$name, $domain] = explode('@', strtolower($address), 2)+[1 => ''];
			if ($domain === $main) $mainNames[] = self::name2stalwart($name);
		}
		foreach(array_unique($addresses) as $address)
		{
			[$name, $domain] = explode('@', strtolower($address), 2)+[1 => ''];
			if (in_array($domain, $aliasDomains, true) && !in_array(self::name2stalwart($name), $mainNames, true))
			{
				$this->promoteAliasDomain($domain);
			}
		}
	}

	/**
	 * Turn an alias-domain of the account's domain into a regular domain of the same tenant
	 *
	 * Done in one request: the domain is removed from the aliases of its main domain and created as own domain, marked as full alias-domain
	 * (self::FULL_ALIAS_DOMAIN_MARKER) so all accounts get the main domain's aliases there. The accounts are updated by resyncAccounts(),
	 * which runs after the response was sent (Api\Egw::on_shutdown()), until then only the saved account has them.
	 * Only an already existing alias-domain qualifies, the customer can not create arbitrary domains this way.
	 *
	 * @param string $domain lower-case alias-domain
	 * @return string domainId of the new domain
	 * @throws \Exception on error, the alias-domain is restored then
	 */
	public function promoteAliasDomain(string $domain) : string
	{
		$domain = strtolower($domain);
		if (!in_array($domain, $this->aliasDomains(), true))
		{
			throw new \Exception("$domain is no alias-domain of $this->defaultDomain!", 422);
		}
		$mainId = $this->domainId($this->defaultDomain);
		$main = $this->jmapClient()->jmapCall([
			['x:Domain/get', ['ids' => [$mainId]], 'a'],
		], [JmapHttp::JMAP_CORE, self::USING_STALWART])['methodResponses'][0][1]['list'][0] ?? throw new \Exception("Domain '$this->defaultDomain' not found!");
		// the alias key is the name as stored in Stalwart (aliasDomains() lower-cases it)
		$aliasKey = array_search($domain, array_map('strtolower', array_keys($main['aliases'] ?? [])), true);
		$aliasKey = array_keys($main['aliases'])[$aliasKey];
		$create = array_filter([
			'name' => $domain,
			'enable' => true,
			'description' => self::FULL_ALIAS_DOMAIN_MARKER.strtolower($this->defaultDomain),
			'memberTenantId' => $main['memberTenantId'] ?? null,
			'certificateManagement' => $main['certificateManagement'] ?? null,
			'dkimManagement' => $main['dkimManagement'] ?? null,
			'dnsManagement' => $main['dnsManagement'] ?? null,
		], static fn($v) => $v !== null);
		$response = $this->jmapClient()->jmapCall([
			['x:Domain/set', ['update' => [$mainId => ['aliases/'.$aliasKey => null]]], 'u'],
			['x:Domain/set', ['create' => ['d' => $create]], 'c'],
		], [JmapHttp::JMAP_CORE, self::USING_STALWART])['methodResponses'];
		$id = $response[1][1]['created']['d']['id'] ?? null;
		if (($id ?? '') === '' || empty($response[0][1]['updated']))
		{
			if (($id ?? '') === '' && !empty($response[0][1]['updated']))
			{
				// put the alias-domain back, otherwise the domain would be gone
				$this->jmapClient()->jmapCall([
					['x:Domain/set', ['update' => [$mainId => ['aliases/'.$aliasKey => true]]], 'u'],
				], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
			}
			self::$aliasDomains = self::$fullAliasDomains = [];
			throw new \Exception("Promoting alias-domain $domain failed: ".json_encode($response[1][1]['notCreated'] ?? $response[0][1]['notUpdated'] ?? $response), 500);
		}
		self::$aliasDomains = self::$fullAliasDomains = [];
		self::$domainIds ??= [];
		self::$domainIds[$domain] = $id;
		Api\Cache::setInstance(__CLASS__, 'domainIds-'.$this->account->acc_smtp_host, self::$domainIds);
		error_log(__METHOD__."('$domain') alias-domain of $this->defaultDomain is now a regular domain #$id");
		// the other accounts get the domain's addresses right after the response was sent, see resyncAccounts()
		if (!isset(self::$resyncScheduled[strtolower($this->defaultDomain)]))
		{
			self::$resyncScheduled[strtolower($this->defaultDomain)] = true;
			Api\Egw::on_shutdown([__CLASS__, 'resyncAccounts'], [$this->defaultDomain, $domain]);
		}
		return $id;
	}

	/**
	 * Main domains, for which resyncAccounts() was already scheduled in this request
	 *
	 * @var true[]
	 */
	protected static array $resyncScheduled = [];

	/**
	 * Save all accounts of the instance already provisioned in Stalwart again, so they get the aliases of a promoted domain
	 *
	 * Run by Api\Egw::on_shutdown() after the response was sent. Errors can not be returned to the user anymore, they are pushed as message.
	 *
	 * @param string $main main domain
	 * @param string $promoted the promoted alias-domain
	 */
	public static function resyncAccounts(string $main, string $promoted) : void
	{
		$count = $failed = 0;
		try
		{
			set_time_limit(0);    // all accounts of a big instance take minutes, and we are in the shutdown phase
			$smtp = Mail\Account::get_default(true)->smtpServer();
			if (!$smtp instanceof self)
			{
				return;
			}
			foreach(Api\Accounts::getInstance()->search(['type' => 'accounts', 'active' => true, 'num_rows' => 0]) as $account)
			{
				try
				{
					if (($userData = $smtp->getUserData($account['account_id'])) && ($userData['stalwart']['id'] ?? '') !== '')
					{
						$smtp->updateAccount(['account_id' => $account['account_id']]);
						++$count;
					}
				}
				catch (\Throwable $e)
				{
					++$failed;
					_egw_log_exception($e);
				}
			}
			error_log(__METHOD__."('$main', '$promoted') $count accounts updated, $failed failed");
			if ($failed)
			{
				throw new \Exception(lang('%1 of the accounts could not be updated for the new domain %2, save them again.', $failed, $promoted));
			}
		}
		catch (\Throwable $e)
		{
			_egw_log_exception($e);
			try
			{
				(new Api\Json\Push())->message(lang('Updating the accounts for the new domain %1 failed', $promoted).': '.$e->getMessage(), 'error');
			}
			catch (\Throwable $push_e)
			{
				_egw_log_exception($push_e);
			}
		}
	}

	/**
	 * Expand the aliases of an account into the regular domains, which stand in for full alias-domains
	 *
	 * Old farm: an alias on the main domain is valid on all full alias-domains, an alias on an alias-domain only there. Stalwart has no such
	 * thing for a domain with addresses of its own, so on each such domain the account gets its own name and every alias of the main domain.
	 * Aliases on the domain itself are kept as they are.
	 *
	 * @param array[] $aliases alias objects with name and domainId (without the account's own address)
	 * @param string $ownName Stalwart name of the account
	 * @param string $mainId domainId of the account's main domain
	 * @param string[] $fullDomainIds domainIds of the full alias-domains
	 * @return array[] alias objects without duplicates
	 */
	public static function expandAliases(array $aliases, string $ownName, string $mainId, array $fullDomainIds) : array
	{
		$expanded = [];
		foreach($aliases as $alias)
		{
			$expanded[$alias['name'].'@'.$alias['domainId']] = $alias;
		}
		$names = array_unique(array_merge([$ownName], array_column(array_filter($aliases, static fn($a) => $a['domainId'] === $mainId), 'name')));
		foreach($fullDomainIds as $domainId)
		{
			foreach($names as $name)
			{
				$expanded[$name.'@'.$domainId] ??= ['enable' => true, 'name' => $name, 'domainId' => $domainId, 'description' => null];
			}
		}
		return array_values($expanded);
	}

	/**
	 * Inverse of expandAliases() for display: remove the addresses, which are only there because of the expansion
	 *
	 * Without that, saving the account again would store them as explicit aliases of the domain, and they would stay when the main alias is removed.
	 *
	 * @param string[] $emails lower-case addresses of the account (aliases, lists, mailbox address)
	 * @param string $ownName Stalwart name of the account
	 * @param string $mainDomain lower-case main domain
	 * @param string[] $fullDomains lower-case names of the full alias-domains
	 * @return string[]
	 */
	public static function collapseAliases(array $emails, string $ownName, string $mainDomain, array $fullDomains) : array
	{
		$names = [$ownName => true];
		foreach($emails as $email)
		{
			[$name, $domain] = explode('@', $email, 2)+[1 => ''];
			if ($domain === $mainDomain) $names[$name] = true;
		}
		return array_values(array_filter($emails, static function($email) use ($names, $fullDomains)
		{
			[$name, $domain] = explode('@', $email, 2)+[1 => ''];
			return !in_array($domain, $fullDomains, true) || !isset($names[$name]);
		}));
	}

	/**
	 * Get the domainId of a domain, which can also be an alias-domain of the account's own domain
	 *
	 * Only the alias-domains of $this->defaultDomain count, an alias-domain of an other hosted domain does not (its name-parts are not the account's).
	 *
	 * @param string $domain
	 * @return string|null domainId of the domain, or of the main domain for one of its alias-domains
	 */
	function domainIdOrAliasDomain(string $domain) : ?string
	{
		if (($domainId = $this->domainId($domain)))
		{
			return $domainId;
		}
		return in_array(strtolower($domain), $this->aliasDomains(), true) ? $this->domainId($this->defaultDomain) : null;
	}

	function domain(string $domainId) : ?string
	{
		if (self::$domainIds === null)
		{
			self::$domainIds = Api\Cache::getInstance(__CLASS__, 'domainIds-'.$this->account->acc_smtp_host) ?? [];
		}
		if (!($domain = array_search($domainId, self::$domainIds, true)))
		{
			// Domain/query's response only ever has an "ids" list (never resolved object
			// properties) - need Domain/get by id to actually read the domain's "name". Found
			// live 2026-10-30: this previously read a non-existent "name" key off a */query
			// response, always null, so every alias in a domain other than the account's own
			// cached default domain silently lost its domain on display (and on save, since
			// setUserData() then failed to find a domain named '' for the resulting bare
			// "local-part@" string).
			$response = $this->jmapClient()->jmapCall([
				['x:Domain/get', [
					'ids' => [$domainId],
				], 'a']
			], [JmapHttp::JMAP_CORE, self::USING_STALWART]);
			// only permanently cache returned id's, not that there was none yet
			if (($domain = $response['methodResponses'][0][1]['list'][0]['name'] ?? null))
			{
				self::$domainIds[$domain] = $domainId;
				Api\Cache::setInstance(__CLASS__, 'domainIds-'.$this->account->acc_smtp_host, self::$domainIds);
			}
		}
		return $domain;
	}
}