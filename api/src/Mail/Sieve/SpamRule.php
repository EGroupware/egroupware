<?php
/**
 * EGroupware Api: the Sieve rule moving mail, which Stalwart classified as spam, into the Junk folder
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @author Ralf Becker <rb@egroupware.org>
 * @license https://opensource.org/license/gpl-2-0 GPL 2.0+ - GNU General Public License 2.0 or any higher version of your choice
 */

namespace EGroupware\Api\Mail\Sieve;

/**
 * Stalwart files mail it classified as spam into Junk only, if no rule of the user's Sieve script files it elsewhere
 * (or forwards or discards it): an explicit "fileinto" beats the spam verdict, and Stalwart then rewrites its
 * "X-Spam-Status" header to "No". So the first rule of every account's script is this rule, which tests the
 * "X-Spam-Score" header (it starts with the class: "spam, score=16.50, avg_confidence=0.40" or "ham, ...") and stops.
 *
 * NOT "X-Spam-Status" (Stalwart adds it after the user's script ran) and not "X-Spam-Flag" (SpamTitan, not used anymore).
 * Users are free to delete the rule or to move other rules in front of it, Forward puts its rule behind it.
 */
class SpamRule
{
	/**
	 * Header of the class of Stalwart's spam filter and the value it contains for spam
	 */
	const HEADER = 'X-Spam-Score';
	const VALUE = 'spam,';

	/**
	 * Header and value of the rule SpamTitan used, which Stalwart never sets
	 */
	const OLD_HEADER = 'X-Spam-Flag';

	const DESCRIPTION = 'Spam verdict of Stalwart - must stay first rule, otherwise Stalwart favors user rules over its spam verdict';

	/**
	 * Description of the rule created during the migration from SpamTitan
	 */
	const OLD_DESCRIPTION = 'Move SpamTitan marked spam';

	/**
	 * Rule template: mark as read and move into Junk
	 */
	const RULE = [
		'description' => self::DESCRIPTION, 'tabs' => 'action', 'anyof' => '0', 'from' => '', 'to' => '',
		'subject' => '', 'gthan' => '0', 'size' => '0', 'field' => self::HEADER, 'comparator' => 'contains',
		'field_val' => self::VALUE, 'bodytransform' => '0', 'field_bodytransform' => '', 'ctype' => '0',
		'field_ctype_val' => '', 'action' => 'folder', 'continue' => false, 'keep' => false, 'regexp' => false,
		'tokenized' => false, 'ruleID' => 1, 'priority' => 1, 'status' => 'ENABLED', 'action_arg' => 'Junk',
		'action_flags' => '\\\\Seen', 'flg' => 0, 'stop' => true,
	];

	/**
	 * Description of the rule in the language of the user, a description of the user is returned as it is
	 *
	 * The description is stored in English (it identifies the rule of SpamTitan for the upgrade), so it has to be
	 * translated for the display: use unlocalize() for a description coming back from the UI.
	 */
	public static function localize(?string $description) : string
	{
		$description = (string)$description;
		return in_array($description, [self::DESCRIPTION, self::OLD_DESCRIPTION], true) ? lang(self::DESCRIPTION) : $description;
	}

	/**
	 * Is the rule the spam rule: the current one or the one of SpamTitan, into Junk and enabled
	 */
	public static function is(array $rule) : bool
	{
		return (self::isCurrent($rule) || self::isOld($rule)) && ($rule['status'] ?? 'ENABLED') === 'ENABLED';
	}

	/**
	 * Does the rule test Stalwart's verdict and moves to Junk (regardless of its status)
	 */
	public static function isCurrent(array $rule) : bool
	{
		return trim($rule['field'] ?? '') === self::HEADER && ($rule['action'] ?? '') === 'folder' &&
			($rule['action_arg'] ?? '') === 'Junk';
	}

	/**
	 * Is the rule the one of SpamTitan (X-Spam-Flag into Junk), which never matches on Stalwart (regardless of its status)
	 */
	public static function isOld(array $rule) : bool
	{
		return trim($rule['field'] ?? '') === self::OLD_HEADER && ($rule['action'] ?? '') === 'folder' &&
			($rule['action_arg'] ?? '') === 'Junk';
	}

	/**
	 * Index of the (enabled) spam rule in the rules
	 *
	 * @param array[] $rules
	 * @return int|null null if there is none
	 */
	public static function position(array $rules) : ?int
	{
		foreach (array_values($rules) as $i => $rule)
		{
			if (self::is($rule))
			{
				return $i;
			}
		}
		return null;
	}

	/**
	 * Change a rule of SpamTitan to Stalwart's verdict, keeping its position, status and a description of the user
	 */
	public static function upgrade(array $rule) : array
	{
		$rule['field'] = self::HEADER;
		$rule['field_val'] = self::VALUE;
		$rule['comparator'] = 'contains';
		$rule['stop'] = true;
		if (trim($rule['description'] ?? '') === self::OLD_DESCRIPTION)
		{
			$rule['description'] = self::DESCRIPTION;
		}
		return $rule;
	}

	/**
	 * Make sure the rules contain the spam rule, which is prepended, if there is none
	 *
	 * A rule of SpamTitan is changed in place, a current one is left alone (its position is the decision of the user).
	 *
	 * @param array[] &$rules
	 * @return bool true if $rules were changed
	 */
	public static function apply(array &$rules) : bool
	{
		$changed = false;
		$found = false;
		foreach ($rules as $i => $rule)
		{
			if (self::isOld($rule))
			{
				$rules[$i] = self::upgrade($rule);
				$changed = $found = true;
			}
			elseif (self::isCurrent($rule))
			{
				$found = true;
			}
		}
		if (!$found)
		{
			$rule = self::RULE;
			$rule['ruleID'] = $rules ? max(array_map(static fn($r) => (int)($r['ruleID'] ?? 0), $rules)) + 1 : 1;
			array_unshift($rules, $rule);
			$changed = true;
		}
		return $changed;
	}

	/**
	 * Install the rule in the (default) script of an account: used for new accounts
	 *
	 * Creates the script, if the account has none, otherwise the rule is added / changed like apply() does. A script,
	 * which is not in a format of EGroupware, is not touched.
	 *
	 * @param Connection $connection
	 * @param string|null $scriptName =null default active script
	 * @return bool true if the script was created or changed
	 * @throws \Exception if storing the script failed
	 */
	public static function install(Connection $connection, ?string $scriptName=null) : bool
	{
		$script = Forward::load($connection, $scriptName, $exists);
		if (!$script || !self::apply($script->rules))
		{
			return false;
		}
		$script->rules = array_values($script->rules);
		$vac_rule = null;
		if (!$script->updateScript($connection, false, $vac_rule, true))
		{
			throw new \Exception("Storing Sieve script '{$script->name}' failed: ".$script->errstr);
		}
		return true;
	}
}
