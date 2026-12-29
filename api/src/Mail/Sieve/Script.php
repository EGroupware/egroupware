<?php
/**
 * EGroupware Api: Support for Sieve scripts
 *
 * See the inclosed smartsieve-NOTICE file for conditions of use and distribution.
 *
 * @link http://www.egroupware.org
 * @package api
 * @subpackage mail
 * @author Stephen Grier <stephengrier@users.sourceforge.net>
 * @author Hadi Nategh	<hn@stylite.de>
 * @copyright 2002 by Stephen Grier <stephengrier@users.sourceforge.net>
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @version $Id$
 */

namespace EGroupware\Api\Mail\Sieve;

use EGroupware\Api\Translation;

/**
 * Support for Sieve scripts
 */
class Script
{
	var $name;         /* filename of script. */
	var $script;       /* full ascii text of script from server. */
	var $size;         /* size of script in bytes. */
	var $so;           /* boolean: is it safe to overwrite script?
											* only safe if we recognise encoding. */
	var $mode;         /* basic or advanced. Smartsieve can only read/write basic. */
	var $rules;        /* array of sieve rules. */
	var $vacation;     /* vacation settings. */
	var $emailNotification; /* email notification settings. */
	var $pcount;       /* highest priority value in ruleset. */
	var $errstr;       /* error text. */
	var $extensions;	/* contains extensions status*/
	/**
	 * Body transform content types
	 *
	 * @static array
	 */
	static $btransform_ctype_array = array(
		'0' => 'Non',
		'1' => 'image',
		'2' => 'multipart',
		'3' => 'text',
		'4' => 'media',
		'5' => 'message',
		'6' => 'application',
		'7' => 'audio',
	);
	/**
	 * Switch on some error_log debug messages
	 *
	 * @var boolean
	 */
	var $debug=false;

	// class constructor
	function __construct ($scriptname)
	{
		$this->name = $scriptname;
		$this->script = '';
		$this->size = 0;
		$this->so = true;
		$this->mode = '';
		$this->rules = array();
		$this->vacation = array();
		$this->emailNotification = array(); // Added email notifications
		$this->pcount = 0;
		$this->errstr = '';
		$this->extensions = [];
	}

	// get sieve script rules for this user
	/**
	 * Retrieve the rules
	 *
	 * @param Connection $connection
	 * @return boolean true, if script is written successful
	 */
	function retrieveRules (Connection $connection)
	{
		#global $_SESSION;
		$continuebit = 1;
		$sizebit = 2;
		$anyofbit = 4;
		$keepbit = 8;
		$regexbit = 128;
		$tokenizedbit = 256;

		if (!isset($this->name)){
			$this->errstr = 'retrieveRules: no script name specified';
			if ($this->debug) error_log(__CLASS__.'::'.__METHOD__.": no script name specified");
			return false;
		}

		// If the called script name is not exist then create it
		// otherwise we might get error due to non existance script
		// listScripts() returns [names[], activeName, fullList[]] - checking $this->name against the
		// WHOLE 3-element return (as this used to) only ever loosely-matches element 1 (activeName),
		// via PHP's loose in_array() comparison - so this condition actually meant "name !== the
		// active script" rather than its stated intent "no script by this name exists at all".
		// Found live 2026-11-26 while investigating a different, related bug (getScript()'s own
		// array_filter()/list-destructure bug, see Jmap::getScript()) - didn't misfire for that bug's
		// repro (the looked-up name there always WAS the active one), but is still a real, confirmed
		// mismatch against every non-active script name.
		if (!in_array($this->name, $connection->listScripts()[0]))
		{
			$this->updateScript($connection);
		}

		$script = $connection->getScript($this->name);

		$lines = explode("\n",$script);

		$rules = array();
		$vacation = array();
		$emailNotification = array(); // Added email notifications

		/* next line should be the recognized encoded head. if not, the script
		 * is of an unrecognised format, and we should not overwrite it. */
		$line1 = array_shift($lines);
		if (!preg_match("/^# ?Mail(.*)rules for/", $line1)){
				$this->errstr = 'retrieveRules: encoding not recognised';
				$this->so = false;
				if ($this->debug) error_log(__CLASS__.'::'.__METHOD__.": encoding not recognised");
				return false;
		}
		$this->so = true;

		$line = array_shift($lines);

		while (isset($line))
		{
			$matches = null;
			if (preg_match("/^ *#(#PSEUDO|rule|vacation|mode|notify)/i",$line,$matches))
			{
				$line = rtrim($line);
				switch ($matches[1]){
					case '#PSEUDO':
						// check if we have the new, simply JSON serialized format
						if (str_starts_with($lines[0], '#{"rules":'))
						{
							try {
								$data = json_decode(substr($lines[0],1), true, 10, JSON_THROW_ON_ERROR);
								foreach(['rules', 'vacation', 'emailNotification'] as $key)
								{
									$$key = $data[$key];
								}
								foreach($rules as $n => &$rule)
								{
									$rule['priority'] = 2*$n+1;
								}
								break 2;
							}
							catch (\Exception $e) {
								$this->errstr = 'retrieveRules: not valid JSON';
								$this->so = false;
								if ($this->debug) error_log(__CLASS__.'::'.__METHOD__.": not valid JSON");
								return false;
							}
						}
						break;
					case "rule":
						$bits = explode("&&",  $line);
						$rule = array();
						$rule['priority']	= $bits[1];
						$rule['status']		= $bits[2];
						$rule['from']		= stripslashes($bits[3]);
						$rule['to']		= stripslashes($bits[4]);
						$rule['subject']	= stripslashes($bits[5]);
						$rule['action']		= $bits[6];
						$rule['action_arg']	= $bits[7];
						// <crnl>s will be encoded as \\n. undo this.
						$rule['action_arg']	= preg_replace("/\\\\n/","\r\n",$rule['action_arg']);
						$rule['action_arg']	= stripslashes($rule['action_arg']);
						$rule['flg']		= $bits[8] = (int)$bits[8];   // bitwise flag
						$rule['field']		= stripslashes($bits[9]);
						$rule['field_val']	= stripslashes($bits[10]);
						$rule['size']		= $bits[11];
						$rule['continue']	= ($bits[8] & $continuebit);
						$rule['gthan']		= ($bits[8] & $sizebit); // use 'greater than'
						$rule['anyof']		= ($bits[8] & $anyofbit);
						$rule['keep']		= ($bits[8] & $keepbit);
						$rule['regexp']		= ($bits[8] & $regexbit);
						$rule['tokenized']	= ($bits[8] & $tokenizedbit);
						$rule['bodytransform'] = ($bits[12]??null);
						$rule['field_bodytransform'] = ($bits[13]??null);
						$rule['ctype'] = ($bits[14]??null);
						$rule['field_ctype_val'] = ($bits[15]??null);
						$rule['unconditional']	= 0;
						if (($rule['action'] || !empty($rule['action_flags'])) && !$rule['from'] && !$rule['to'] && !$rule['subject'] &&
							!$rule['field'] && !$rule['size'] && !$rule['field_bodytransform'] && !$rule['ctype'])
						{
							$rule['unconditional'] = 1;
						}

						array_push($rules,$rule);

						if ($rule['priority'] > $this->pcount) {
							$this->pcount = $rule['priority'];
						}
						break;
					case "vacation" :   // #vacation&&1:days&&2:addresses&&3:text&&4:status/start-end&&5:forwards&&6:modus
						if (preg_match("/^ *#vacation&&(.*)&&(.*)&&(.*)&&(.*)&&(.*)&&(.*)/i",$line,$bits) ||
							preg_match("/^ *#vacation&&(.*)&&(.*)&&(.*)&&(.*)&&(.*)/i",$line,$bits) ||
							preg_match("/^ *#vacation&&(.*)&&(.*)&&(.*)&&(.*)/i",$line,$bits)) {
							$vacation['days'] = $bits[1];
							$vaddresslist = preg_replace("/\"|\s/","",$bits[2]);
							$vaddresses = preg_split("/,/",$vaddresslist);
							if (($vacation['text'] = $bits[3]) === 'false')
							{
								$vacation['text'] = false;
							}
							else
							{
								// <crnl>s will be encoded as \\n. undo this.
								$vacation['text'] = preg_replace("/\\\\n/","\r\n",$vacation['text']);
							}
							$vacation['modus'] = $bits[6] ?? null;

							if (strpos($bits[4],'-')!== false)
							{
								$vacation['status'] = 'by_date';
								list($vacation['start_date'],$vacation['end_date']) = explode('-',$bits[4]);
							}
							else
							{
								$vacation['status'] = $bits[4];
							}
							$vacation['addresses'] = &$vaddresses;

							$vacation['forwards'] = $bits[5]??null;
						}
						break;
					case "notify":
						if (preg_match("/^ *#notify&&(.*)&&(.*)&&(.*)/i",$line,$bits)) {
							$emailNotification['status'] = $bits[1];
							$emailNotification['externalEmail'] = $bits[2];
							$emailNotification['displaySubject'] = $bits[3];
						}
						break;
					case "mode" :
						if (preg_match("/^ *#mode&&(.*)/i",$line,$bits)){
							if ($bits[1] == 'basic')
								$this->mode = 'basic';
							elseif ($bits[1] == 'advanced')
								$this->mode = 'advanced';
							else
								$this->mode = 'unknown';
						}
				}
			}
			$line = array_shift($lines);
		}

		$this->script = $script;
		$this->rules = $rules;
		$this->vacation = $vacation;
		if (!$connection->hasExtension('vacation')) $this->vacation = false;
		$this->emailNotification = $emailNotification; // Added email notifications
		if ($this->debug) error_log(__CLASS__.'::'.__METHOD__.": Script succesful retrieved: ".print_r($vacation,true));

		return true;
	}


	/**
	 * Normalize action(s) of a rule: flags can be combined with any other action
	 *
	 * Rules created before flags became an optional add-on stored them as the (only) action "flags"
	 * with the flags in action_arg. Those are converted to "no further action" plus action_flags,
	 * which generates the same script as before (addflag + implicit keep).
	 *
	 * @param array $rule
	 * @return array rule with always set action, action_arg and action_flags (space-separated string)
	 */
	public static function normalizeRuleActions(array $rule) : array
	{
		$rule['action'] = (string)($rule['action'] ?? '');
		$rule['action_arg'] = (string)($rule['action_arg'] ?? '');
		$rule['action_flags'] = trim((string)($rule['action_flags'] ?? ''));
		if ($rule['action'] === 'none')
		{
			$rule['action'] = '';
		}
		if ($rule['action'] === 'flags')
		{
			$rule['action_flags'] = trim($rule['action_flags'].' '.$rule['action_arg']);
			$rule['action'] = $rule['action_arg'] = '';
		}
		return $rule;
	}

	/**
	 * Sieve actions to forward a mail to one or more addresses
	 *
	 * Forwards with the recipient address as envelope and header From, to avoid SPF and DKIM problems,
	 * if the editheader Sieve extension is available (needs to be enabled for Dovecot!).
	 * The From header of the forwarded mail is "'sender-address' <recipient-address>", so the original sender is still visible.
	 * Stalwart (fix announced after 1.4.0) refuses a plain redirect of unauthenticated mail with a From in the account's own domain,
	 * but not if the script replaced the From header before the redirect (and so does every account of a forward chain).
	 *
	 * Used for the "forward to address" rule action and the forwards of the vacation dialog, so both behave the same.
	 * The first line is returned without indentation, the caller has to indent it.
	 *
	 * @param Connection $connection
	 * @param string $addresses comma-separated addresses to forward to
	 * @return string Sieve commands, each line indented by a tab, ending with a newline
	 */
	protected function forwardActions(Connection $connection, string $addresses) : string
	{
		$rewrite = $connection->hasExtension('editheader');
		$text = '';
		if ($rewrite)
		{
			$text .= 'if header :matches "From" "*" { set "from_header" "${1}"; }'."\n";
			$text .= "\t".'if address :matches "From" "*" { set "from" "${1}"; }'."\n";
			// replies should go to the original sender: the header is "Reply-To" (not "ReplyTo"), an existing one is kept
			$text .= "\t".'if not exists "Reply-To" { addheader "Reply-To" "${from}"; }'."\n";
			if ($connection->hasExtension('envelope'))
			{
				$text .= "\t".'if envelope :matches "to" "*" { set "user_email" "${1}"; }'."\n";
			}
			else
			{
				$text .= "\t".'if address :matches "to" "*" { set "user_email" "${1}"; }'."\n";
			}
			// we need to delete From header, to be able to overwrite it!
			$text .= "\t".'deleteheader "from";'."\n";
			$text .= "\t".'addheader "From" "\\"${from}\\" <${user_email}>";'."\n";
			// we need to delete the DKIM-Signature header, as we change the from
			$text .= "\t".'if header :matches "DKIM-Signature" "*" { set "dkim_signature" "${1}"; }'."\n";
			$text .= "\t".'deleteheader "dkim-signature";'."\n\n";
		}
		foreach (preg_split('/, ?/', $addresses) as $addr)
		{
			$text .= "\tredirect \"".trim($addr)."\";\n";
		}
		if ($rewrite)
		{
			// we restore the From header, in case we keep the mail, or other rules
			$text .= "\n\t".'deleteheader "from";'."\n";
			$text .= "\t".'addheader "From" "${from_header}";'."\n";
			// we restore the DKIM-Signature header
			$text .= "\t".'addheader "DKIM-Signature" "${dkim_signature}";'."\n";
		}
		return $text;
	}

	/**
	 * update and save sieve script
	 *
	 * @param Connection $connection
	 * @param boolean $utf7imap_fileinto =false true: encode foldernames with utf7imap, default utf8
	 * @param string|null& $vac_rule on return vacation-rule in sieve syntax
	 * @param bool $throw_exceptions =false true: throw exception with error-message
	 * @return bool false on error with error-message in $this->error
	 */
	function updateScript (Connection $connection, $utf7imap_fileinto=false, &$vac_rule=null, bool $throw_exceptions=false)
	{
		#global $_SESSION,$default,$sieve;
		global $default,$sieve;

		$activerules = 0;
		$regexused = 0;
		$rejectused = 0;
		$vacation_active = false;

		$username	= $GLOBALS['egw_info']['user']['account_lid'];
		$version	= $GLOBALS['egw_info']['apps']['mail']['version'];

		//include "$default->lib_dir/version.php";

		if (!$connection->hasExtension('vacation')) $this->vacation = false;

		// for vacation with redirect we need to keep track were the mail goes, to add an explicit keep
		if ($connection->hasExtension('variables') && $this->vacation)
		{
			$newscriptbody = 'set "action" "inbox";'."\n\n";
		}
		$continue = 1;

		foreach ($this->rules as $rule)
		{
			$newruletext = "";
			$rule = self::normalizeRuleActions($rule);

			// don't print this rule if disabled.
			if ($rule['status'] != 'ENABLED') {
			} else {
				$activerules = 1;

				// conditions

				$anyall = "allof";
				if ($rule['anyof']) $anyall = "anyof";
				if ($rule['regexp']) {
						$regexused = 1;
				}
				$started = 0;

				if (!isset($rule['unconditional']))
				{
					$rule['unconditional'] = ($rule['action'] || $rule['action_flags']) && !$rule['from'] && !$rule['to'] && !$rule['subject'] &&
						!$rule['field'] && !$rule['size'] && !$rule['field_bodytransform'] && !$rule['ctype'];
				}
				if (empty($rule['unconditional']))
				{
						if (!$continue) $newruletext .= "els";
						$newruletext .= "if " . $anyall . " (";
						if ($rule['from']) {
								if (preg_match("/^\s*!/", $rule['from'])){
										$newruletext .= 'not ';
										$rule['from'] = preg_replace("/^\s*!/","",$rule['from']);
								}
								// Tokenized mode: only when the explicit 'tokenized' flag is set
								// AND regex is off AND value has no wildcards. Existing rules without
								// the flag keep their historical behaviour verbatim.
								if (!empty($rule['tokenized']) && !$rule['regexp']
									&& !preg_match("/\*|\?/", $rule['from']))
								{
									$newruletext .= self::buildTokenizedSieveTest($rule['from'],
										function($term, $not) {
											$prefix = $not ? 'not ' : '';
											return $prefix . 'address :contains ["From"] "' . addslashes($term) . '"';
										});
								} else {
									$match = ':contains';
									if (preg_match("/\*|\?/", $rule['from'])) $match = ':matches';
									if ($rule['regexp']) $match = ':regex';
									$newruletext .= "address " . $match . " [\"From\"]";
									$newruletext .= " \"" . addslashes($rule['from']) . "\"";
								}
								$started = 1;
						}
						if ($rule['to']) {
								if ($started) $newruletext .= ", ";
								if (preg_match("/^\s*!/", $rule['to'])){
										$newruletext .= 'not ';
										$rule['to'] = preg_replace("/^\s*!/","",$rule['to']);
								}
								if (!empty($rule['tokenized']) && !$rule['regexp']
									&& !preg_match("/\*|\?/", $rule['to']))
								{
									$newruletext .= self::buildTokenizedSieveTest($rule['to'],
										function($term, $not) {
											$prefix = $not ? 'not ' : '';
											return $prefix . 'address :contains ["To","TO","Cc","CC"] "' . addslashes($term) . '"';
										});
								} else {
									$match = ':contains';
									if (preg_match("/\*|\?/", $rule['to'])) $match = ':matches';
									if ($rule['regexp']) $match = ':regex';
									$newruletext .= "address " . $match . " [\"To\",\"TO\",\"Cc\",\"CC\"]";
									$newruletext .= " \"" . addslashes($rule['to']) . "\"";
								}
								$started = 1;
						}
						if ($rule['subject']) {
								if ($started) $newruletext .= ", ";
								if (preg_match("/^\s*!/", $rule['subject'])){
										$newruletext .= 'not ';
										$rule['subject'] = preg_replace("/^\s*!/","",$rule['subject']);
								}
								if (!empty($rule['tokenized']) && !$rule['regexp']
									&& !preg_match("/\*|\?/", $rule['subject']))
								{
									$newruletext .= self::buildTokenizedSieveTest($rule['subject'],
										function($term, $not) {
											$prefix = $not ? 'not ' : '';
											return $prefix . 'header :contains "subject" "' . addslashes($term) . '"';
										});
								} else {
									$match = ':contains';
									if (preg_match("/\*|\?/", $rule['subject'])) $match = ':matches';
									if ($rule['regexp']) $match = ':regex';
									$newruletext .= "header " . $match . " \"subject\"";
									$newruletext .= " \"" . addslashes($rule['subject']) . "\"";
								}
								$started = 1;
						}
						if ($rule['field'] && $rule['field_val']) {
								if ($started) $newruletext .= ", ";
								if (preg_match("/^\s*!/", $rule['field_val'])){
										$newruletext .= 'not ';
										$rule['field_val'] = preg_replace("/^\s*!/","",$rule['field_val']);
								}
								$end = '';
								$isContainsMode = empty($rule['comparator']) || $rule['comparator'] === 'contains';
								if ($isContainsMode && !empty($rule['tokenized']) && !$rule['regexp']
									&& !preg_match("/\*|\?/", $rule['field_val']))
								{
									$headerName = $rule['field'];
									$newruletext .= self::buildTokenizedSieveTest($rule['field_val'],
										function($term, $not) use ($headerName) {
											$prefix = $not ? 'not ' : '';
											return $prefix . 'header :contains "' . addslashes($headerName) . '" "' . addslashes($term) . '"';
										});
								}
								else
								{
									if ($isContainsMode)
									{
										$match = ':contains';
										if (preg_match("/\*|\?/", $rule['field_val'])) $match = ':matches';
										if ($rule['regexp']) $match = ':regex';
									}
									else
									{
										$match = ':value "'.$rule['comparator'].'" :comparator "i;ascii-numeric"';
										// i;ascii-numeric only accounts for unsigned integers,
										// negative numbers are always evaluated as positiv infinity,
										// --> we have to check for the value starting with a minus
										if (in_array($rule['comparator'], ['gt', 'ge']))
										{
											$newruletext .= 'allof (not header :matches "'.addslashes($rule['field']).'" "-*", ';
											$end = ')';
										}
										elseif (in_array($rule['comparator'], ['lt', 'le']))
										{
											$newruletext .= 'anyof (header :matches "'.addslashes($rule['field']).'" "-*", ';
											$end = ')';
										}
									}
									$newruletext .= "header " . $match . " \"" . addslashes($rule['field']) . "\"";
									$newruletext .= " \"" . addslashes($rule['field_val']) . "\"".$end;
								}
								$started = 1;
						}
						if ($rule['size']) {
								$xthan = " :under ";
								if ($rule['gthan']) $xthan = " :over ";
								if ($started) $newruletext .= ", ";
								$newruletext .= "size " . $xthan . $rule['size'] . "K";
								$started = 1;
						}
						if ($connection->hasExtension('body')){
							if (!empty($rule['field_bodytransform'])){
								if ($started) $newruletext .= ", ";
								$btransform	= " :raw ";
								if ($rule['bodytransform'])	$btransform = " :text ";
								if (!empty($rule['tokenized']) && !$rule['regexp']
									&& !preg_match("/\*|\?/", $rule['field_bodytransform']))
								{
									$bt = $btransform;
									$newruletext .= self::buildTokenizedSieveTest($rule['field_bodytransform'],
										function($term, $not) use ($bt) {
											$prefix = $not ? 'not ' : '';
											return $prefix . 'body' . $bt . ':contains "' . addslashes($term) . '"';
										});
								} else {
									$match = ' :contains';
									if (preg_match("/\*|\?/", $rule['field_bodytransform'])) $match = ':matches';
									if ($rule['regexp']) $match = ':regex';
									$newruletext .= "body " . $btransform . $match . " \"" . $rule['field_bodytransform'] . "\"";
								}
								$started = 1;

							}
							if ($rule['ctype']!= '0' && !empty($rule['ctype'])){
								if ($started) $newruletext .= ", ";
								$btransform_ctype = self::$btransform_ctype_array[$rule['ctype']];
								$ctype_subtype = "";
								if ($rule['field_ctype_val']) $ctype_subtype = "/";
								$newruletext .= "body :content " . " \"" . $btransform_ctype . $ctype_subtype . $rule['field_ctype_val'] . "\"" . " :contains \"\"";
								$started = 1;
								//error_log(__CLASS__."::".__METHOD__.array2string(Script::$btransform_ctype_array));
							}
						}
				}

				// actions

				if (empty($rule['unconditional'])) $newruletext .= ") {\n";
				$newruletext .= "\t";

				// flags have to be set BEFORE fileinto/keep, as they only apply to the following actions
				if ($rule['action_flags'] !== '')
				{
					$newruletext .= "addflag \"".$rule['action_flags']."\";\n\t";
				}
				if (preg_match("/folder/i",$rule['action'])) {
						$newruletext .= "fileinto \"" . ($utf7imap_fileinto ?
							Translation::convert($rule['action_arg'],'utf-8', 'utf7-imap') : $rule['action_arg']) . "\";";
				}
				if (preg_match("/reject/i",$rule['action']))
				{
						$newruletext .= "reject text: \n" . $rule['action_arg'] . "\n.\n;";
						$rejectused = 1;
				}
				if (preg_match("/address/i",$rule['action']))
				{
					$newruletext .= $this->forwardActions($connection, $rule['action_arg']);
				}
				if (preg_match("/discard/i",$rule['action'])) {
						$newruletext .= "discard;";
				}
				if ($rule['keep'])
				{
					$newruletext .= "\n\tkeep;";
				}
				// for vacation with redirect we need to keep track were the mail goes, to NOT add an explicit keep
				elseif ($connection->hasExtension('variables') && $this->vacation &&
					preg_match('/(folder|reject|address|discard)/', $rule['action']))
				{
					$newruletext .= "\n\tset \"action\" \"$rule[action]\";";
				}
				// "stop": end all processing (no later rule, no forwarding) if this rule matched
				if (!empty($rule['stop']))
				{
					$newruletext .= "\n\tstop;";
				}
				if (empty($rule['unconditional'])) $newruletext .= "\n}";

				$continue = 0;
				if ($rule['continue']) $continue = 1;
				if (!empty($rule['unconditional'])) $continue = 1;

				$newscriptbody .= $newruletext . "\n\n";

			} // end 'if ! ENABLED'
		}

		// vacation rule

		if ($this->vacation) {
			$vacation = $this->vacation;
			if ((string)$vacation['days'] === '' || $vacation['days'] < 0) $vacation['days'] = $default->vacation_days ?: 3;
			if (!$vacation['text']) $vacation['text'] = $default->vacation_text ?: '';
			if (!$vacation['status']) $vacation['status'] = 'on';

			// filter out invalid addresses.
			$ok_vaddrs = array();
			foreach($vacation['addresses'] as $addr){
				if ($addr != '' && preg_match("/\@/",$addr))
				array_push($ok_vaddrs,$addr);
			}
			$vacation['addresses'] = $ok_vaddrs;

			if (!$vacation['addresses'][0]){
				$defaultaddr = $sieve->user . '@' . $sieve->maildomain;
				array_push($vacation['addresses'],$defaultaddr);
			}
			if (($vacation['status'] == 'on' && strlen(trim($vacation['text']))>0)|| $vacation['status'] == 'by_date')	// +24*3600 to include the end_date day
			{
				$vacation_active = true;
				$vac_rule = '';
				if ($vacation['text'])
				{
					if ($connection->hasExtension('regex'))
					{
						$vac_rule .= "if header :regex " . '"X-Spam-Status" ' . '"\\\\bYES\\\\b"' . "{\n\tstop;\n}\n"; //stop vacation reply if it is spam
						$regexused = 1;
					}
					else
					{
						// if there are no regex'es supported use a different Anti-Spam Rule: if X-Spam-Status holds
						// additional spamscore information (e.g. BAYES) this rule may prevent Vacation notification
						// TODO: refine rule without using regex
						$vac_rule .= "if header :contains " . '"X-Spam-Status" ' . '"YES"' . "{\n\tstop;\n}\n"; //stop vacation reply if it is spam
					}
				}
				if (trim($vacation['forwards']))
				{
					$if = array();
					foreach ($vacation['addresses'] as $addr)
					{
						$if[] = 'address :contains ["To","TO","Cc","CC"] "' . trim($addr) . '"';
					}
					$vac_rule .= 'if anyof (' . implode(', ', $if) . ") {\n";
					// forward like the "forward to address" rule action: with From rewritten to the recipient (not a plain redirect)
					$vac_rule .= "\t".$this->forwardActions($connection, $vacation['forwards']);
					// only add a keep, if the user did not choose to NOT store the message in the INBOX (modus "notice")
					if (!isset($vacation['modus']) || $vacation['modus'] !== 'notice')
					{
						// if there is no other action e.g. fileinto before, we need to add an explicit keep, as the implicit on is canceled by the vaction redirect!
						if ($connection->hasExtension('variables')) $vac_rule .= "\tif string :is \"\${action}\" \"inbox\" {\n";
						$vac_rule .= "\t\tkeep;\n";
						if ($connection->hasExtension('variables')) $vac_rule .= "\t}\n";
					}
					$vac_rule .= "}\n";
				}
				if (!isset($vacation['modus']) || $vacation['modus'] !== 'store')
				{
					if ($vacation['days'])
					{
						$vac_rule .= "vacation :days " . $vacation['days'];
					}
					else
					{
						$vac_rule .= "vacation :seconds 1";
					}
					$first = 1;
					if (!empty($vacation['addresses'][0]))
					{
						$vac_rule .= " :addresses [";
						foreach ($vacation['addresses'] as $vaddress)
						{
							if (!$first) $vac_rule .= ", ";
							$vac_rule .= "\"" . trim($vaddress) . "\"";
							$first = 0;
						}
						$vac_rule .= "] ";
					}
					$message = $vacation['text'];
					if ($vacation['status'] === 'by_date' && ($vacation['start_date'] || $vacation['end_date']))
					{
						$format_date = 'd M Y'; // see to it, that there is always a format, because if it is missing - no date will be output
						if (!empty($GLOBALS['egw_info']['user']['preferences']['common']['dateformat'])) $format_date = $GLOBALS['egw_info']['user']['preferences']['common']['dateformat'];
						$message = str_replace(array('$$start$$', '$$end$$'), array(
							date($format_date, $vacation['start_date']),
							date($format_date, $vacation['end_date']),
						), $message);
					}
					$vac_rule .= " text:\n" . $message . "\n.\n;\n\n";
				}
				if (isset($vacation['modus']) && $vacation['modus'] === 'notice')
				{
					$vac_rule .= "discard;\n";
				}
				if ($vacation['status'] === 'by_date' && $connection->hasExtension('date') && $vacation['start_date'] && $vacation['end_date'])
				{
					$vac_rule = "if allof (\n".
					"currentdate :value \"ge\" \"date\" \"". date('Y-m-d', $vacation['start_date']) ."\",\n".
					"currentdate :value \"le\" \"date\" \"". date('Y-m-d', $vacation['end_date']) ."\")\n".
					"{\n".
						$vac_rule."\n".
					"}\n";
				}
				$newscriptbody .= $vac_rule;
			}

			// update with any changes.
			$this->vacation = $vacation;
		}

		if ($this->emailNotification && $this->emailNotification['status'] == 'on') {
			// format notification email header components
			$notification_email = $this->emailNotification['externalEmail'];

			// format notification body
			$egw_site_title = $GLOBALS['egw_info']['server']['site_title'];
			if ($connection->hasExtension('enotify')==true)
			{
				$notification_body = lang("You have received a new message on the") . " Script.php";
				if ($connection->hasExtension('variables'))
				{
					$notification_body .= ", ";
					$notification_body .= 'From: ${from}';
					if ($this->emailNotification['displaySubject']) {
						$notification_body .= ', Subject: ${subject}';
					}
					//$notification_body .= 'Size: $size$'."\n";
					$newscriptbody .= 'if header :matches "subject" "*" {'."\n\t".'set "subject" "${1}";'."\n".'}'."\n\n";
					$newscriptbody .= 'if header :matches "from" "*" {'."\n\t".'set "from" "${1}";'."\n".'}'."\n\n";
				}
				else
				{
					$notification_body ="[SIEVE] ".$notification_body;
				}
				$newscriptbody .= 'notify :message "'.$notification_body.'"'."\n\t".'"mailto:'.$notification_email.'";'."\n";
				//$newscriptbody .= 'notify :message "'.$notification_body.'" :method "mailto" :options "'.$notification_email.'?subject='.$notification_subject.'";'."\n";
			}
			else
			{
				$notification_body = lang("You have received a new message on the") . " Script.php" ."\n";
				$notification_body .= "\n";
				$notification_body .= 'From: $from$'."\n";
				if ($this->emailNotification['displaySubject']) {
					$notification_body .= 'Subject: $subject$'."\n";
				}
				//$notification_body .= 'Size: $size$'."\n";

				$newscriptbody .= 'notify :message "'.$notification_body.'" :method "mailto" :options "'.$notification_email.'";'."\n";
				//$newscriptbody .= 'notify :message "'.$notification_body.'" :method "mailto" :options "'.$notification_email.'?subject='.$notification_subject.'";'."\n";
			}
			// found live 2026-09-09 (ralf, following up on the vacation-modus "notice" fix,
			// c7db44df): this keep used to fire UNCONDITIONALLY whenever email notification was
			// on, silently undoing that very fix - an already-executed "discard;" further up
			// (vacation modus "notice") can't be cancelled by a later explicit keep any more than
			// the reverse, so a user with both vacation-notice AND email notification enabled
			// still got the message kept in INBOX. Notify itself doesn't affect the implicit keep
			// (RFC 5435), so this keep is only actually needed to explicitly re-affirm normal
			// delivery - never appropriate when vacation already decided to discard the message.
			if (empty($vacation_active) || empty($vacation['modus']) || $vacation['modus'] !== 'notice')
			{
				$newscriptbody .= 'keep;'."\n\n";
			}
		}

		// generate the script head

		$newscripthead = "";
		$newscripthead .= "#Mail filter rules for " . $username . "\n";
		$newscripthead .= '#Generated by ' . $username . ' using Mail ' . $version . ' ' . date($default->script_date_format);
		$newscripthead .= "\n";

		if ($activerules) {
			$newscripthead .= "require [\"fileinto\"";
			if ($connection->hasExtension('regex') && $regexused) $newscripthead .= ",\"regex\"";
			if ($rejectused) $newscripthead .= ",\"reject\"";
			if ($this->vacation && $vacation_active) {
				// :seconds needs "vacation-seconds" IN ADDITION to "vacation" (RFC 6131), Stalwart rejects the script otherwise
				$newscripthead .= (string)$this->vacation['days'] === '0' ? ',"vacation","vacation-seconds"' : ',"vacation"';
			}
			foreach(['body','date','relational','variables','imap4flags','envelope','editheader','comparator-i;ascii-numeric'] as $extension)
			{
				if ($connection->hasExtension($extension)) $newscripthead .= ',"'.$extension.'"';
			}

			if ($this->emailNotification && $this->emailNotification['status'] == 'on') $newscripthead .= ',"'.($connection->hasExtension('enotify')?'e':'').'notify"'.($connection->hasExtension('variables')?',"variables"':''); // Added email notifications
			$newscripthead .= "];\n\n";
		} else {
			// no active rules, but might still have an active vacation rule
			$closeRequired = false;
			if ($this->vacation)
			{
				$newscripthead .= 'require['.((string)$this->vacation['days'] === '0' ? '"vacation","vacation-seconds"' : '"vacation"');
				if ($connection->hasExtension('variables')) $newscripthead .= ',"variables"';
				if ($connection->hasExtension('regex') && $regexused) $newscripthead .= ",\"regex\"";
				if ($connection->hasExtension('date')) $newscripthead .= ",\"date\"";
				if ($connection->hasExtension('relational')) $newscripthead .= ",\"relational\"";
				// the forward rewrites the From header (editheader, and envelope to read the recipient)
				if (trim($this->vacation['forwards'] ?? '') && $connection->hasExtension('editheader'))
				{
					$newscripthead .= ',"editheader"';
					if ($connection->hasExtension('envelope')) $newscripthead .= ',"envelope"';
				}

				$closeRequired=true;
			}
			if ($this->emailNotification && $this->emailNotification['status'] == 'on')
			{
				// found live 2026-09-09: this used to check "$this->vacation && $vacation_active"
				// instead of $closeRequired - whenever vacation was CONFIGURED but not currently
				// active (status not 'on'/'by_date'), the "require[" opened above never got
				// closed, and a completely separate "require [...]" got appended right after it,
				// producing an invalid two-requires-glued-together statement; and whenever
				// vacation WAS active, this branch's own trailing "];" collided with the
				// unconditional one below, producing a duplicate "];" that failed to compile
				// entirely (confirmed via sieve-test) - silently disabling forwarding, the
				// vacation notice AND discard alike, not just the "still kept in INBOX" symptom.
				// $closeRequired is the single source of truth for "is a require[ already open".
				if ($closeRequired)
				{
					$newscripthead .= ",\"".($connection->hasExtension('enotify')?'e':'')."notify\"".($connection->hasExtension('variables')?',"variables"':'');
				}
				else
				{
					$newscripthead .= "require [\"".($connection->hasExtension('enotify')?'e':'')."notify\"".($connection->hasExtension('variables')?',"variables"':'')."];\n\n"; // Added email notifications
				}
			}
			if ($closeRequired) $newscripthead .= "];\n\n";
		}

		// generate the encoded script foot

		$newscriptfoot = "##PSEUDO script start\n";
		// only add rule to foot if status != deleted. this is how we delete a rule.
		$this->rules = array_values(array_filter($this->rules, fn($rule) => $rule['status'] != 'DELETED'));
		foreach($this->rules as $n => &$r)
		{
			$r['priority'] = 2*$n+1;
		}
		$newscriptfoot .= "#".json_encode([
			'rules' => $this->rules,
			'vacation' => $this->vacation,
			'emailNotification' => $this->emailNotification,
		])."\n";

		/* old script serializing
		$pcount = 1;
		foreach ($this->rules as $rule) {
			// only add rule to foot if status != deleted. this is how we delete a rule.
			if ($rule['status'] != 'DELETED') {
				$rule['action_arg'] = addslashes($rule['action_arg']);
				// we need to handle \r\n here.
				$rule['action_arg'] = preg_replace("/\r?\n/","\\n",$rule['action_arg']);
				// reset priority value. note: we only do this for compatibility with Websieve.
				$rule['priority'] = $pcount;
				$newscriptfoot .= "#rule&&" . $rule['priority'] . "&&" . $rule['status'] . "&&" .
				addslashes($rule['from']) . "&&" . addslashes($rule['to']) . "&&" . addslashes($rule['subject']) . "&&" . $rule['action'] . "&&" .
				$rule['action_arg'] . "&&" . $rule['flg'] . "&&" . addslashes($rule['field']) . "&&" . addslashes($rule['field_val']) . "&&" . $rule['size'];
				if ($connection->hasExtension('body') && (!empty($rule['field_bodytransform']) || ($rule['ctype']!= '0' && !empty($rule['ctype'])))) $newscriptfoot .= "&&" . $rule['bodytransform'] . "&&" . $rule['field_bodytransform']. "&&" . $rule['ctype'] . "&&" . $rule['field_ctype_val'];
				$newscriptfoot .= "\n";
				$pcount = $pcount+2;
				//error_log(__CLASS__."::".__METHOD__.__LINE__.array2string($newscriptfoot));
			}
		}

		if ($this->vacation)
		{
			$vacation = $this->vacation;
			$newscriptfoot .= "#vacation&&" . $vacation['days'] . "&&";
			$first = 1;
			foreach ($vacation['addresses'] as $address) {
				if (!$first) $newscriptfoot .= ", ";
				$newscriptfoot .= "\"" . trim($address) . "\"";
				$first = 0;
			}

			$vacation['text'] = $vacation['text'] === false ? 'false' : preg_replace("/\r?\n/","\\n", $vacation['text']);
			$newscriptfoot .= "&&" . $vacation['text'] . "&&" .
				($vacation['status']=='by_date' ? $vacation['start_date'].'-'.$vacation['end_date'] : $vacation['status']);
			$newscriptfoot .= '&&' . ($vacation['forwards'] ?? '');
			if (!empty($vacation['modus'])) $newscriptfoot .= '&&' . $vacation['modus'];
			$newscriptfoot .= "\n";
		}
		if ($this->emailNotification) {
			$emailNotification = $this->emailNotification;
			$newscriptfoot .= "#notify&&" . $emailNotification['status'] . "&&" . $emailNotification['externalEmail'] . "&&" . $emailNotification['displaySubject'] . "\n";
		}

		$newscriptfoot .= "#mode&&basic\n";
		*/

		$newscript = $newscripthead . $newscriptbody . $newscriptfoot;
		$this->script = $newscript;
		//error_log(__METHOD__.__LINE__.array2string($newscript));
		//print "<pre>$newscript</pre>"; exit;
		//print "<hr><pre>".htmlentities($newscript)."</pre><hr>";

		try {
			if (!$connection->hasSpace($this->name, mb_strlen($newscript)))
			{
				throw new \Exception(lang("There is no space left to store sieve script, please check sieve_maxscriptsize option on your mailserver's config."));
			}
			$connection->installScript($this->name, $newscript, true);
		}
		catch (\Exception $e) {
			if ($throw_exceptions)
			{
				$e->script = $newscript;
				throw $e;
			}
			$this->errstr = 'updateScript: putscript failed: ' . $e->getMessage().($e->details?': '.$e->details:'');
			// add detail from HttpException / JMAP error
			if (is_a($e, \HttpException::class) &&
				preg_match('#^application/([^+]+\+)?json$#', $e->response_headers['content-type']) &&
				($json_error = json_decode($e->response, true)) && !empty($json_error['detail']))
			{
				$this->errstr .= ': '.$json_error['detail'];
			}
			if ($regexused && !$connection->hasExtension('regex')) $this->errstr .= " REGEX is not an supported CAPABILITY";
			error_log(__METHOD__.__LINE__.' # Error: ->'.$this->errstr);
			error_log(__METHOD__.__LINE__.' # ScriptName:'.$this->name.' Script:'.$newscript);
			error_log(__METHOD__.__LINE__.' # Instance='.$GLOBALS['egw_info']['user']['domain'].', User='.$GLOBALS['egw_info']['user']['account_lid']);
			return false;
		}

		return true;
	}

	/**
	 * Tokenize a free-text filter value honouring the EGroupware search syntax,
	 * and emit a Sieve test (single or composite allof/anyof/not group).
	 *
	 * This helper is only called for rules where the explicit 'tokenized' flag
	 * is set (third search mode, alongside wildcards and regex). Existing rules
	 * without the flag use the historical contiguous-substring :contains test.
	 *
	 * Supported syntax (matches Addressbook/Calendar/InfoLog conventions, and
	 * the tokenised IMAP search builder in api/src/Mail.php):
	 *   foo bar       -> anyof (test(foo), test(bar))   [OR, default for whitespace]
	 *   foo or bar    -> anyof (test(foo), test(bar))
	 *   foo and bar   -> allof (test(foo), test(bar))
	 *   foo +bar      -> allof (test(foo), test(bar))   [required]
	 *   foo -bar      -> allof (test(foo), not test(bar))   [forbidden]
	 *   "foo bar"     -> single quoted phrase as one token (preserved verbatim)
	 *
	 * @param string $value   raw user input from the filter field
	 * @param callable $factory  function(string $term, bool $not): string
	 *                            emits ONE complete Sieve test for $term
	 * @return string  the Sieve test (single or composite), suitable for joining
	 *                 with ", " inside an outer allof/anyof. Empty when $value empty.
	 */
	static function buildTokenizedSieveTest($value, callable $factory)
	{
		$value = trim((string)$value);
		if ($value === '') return '';

		$tokens = self::parseSieveTokens($value);
		if (empty($tokens)) return '';

		$items = array();
		$nextOp = 'anyof';   // EGW default for whitespace-separated tokens
		foreach ($tokens as $tok)
		{
			$lower = strtolower($tok);
			if ($lower === 'and') { $nextOp = 'allof'; continue; }
			if ($lower === 'or')  { $nextOp = 'anyof'; continue; }

			$negate = false;
			$term = $tok;
			if (strlen($tok) > 1)
			{
				if ($tok[0] === '+') { $term = substr($tok, 1); $nextOp = 'allof'; }
				elseif ($tok[0] === '-') { $term = substr($tok, 1); $nextOp = 'allof'; $negate = true; }
			}
			if ($term === '') continue;
			$items[] = array('op' => $nextOp, 'term' => $term, 'not' => $negate);
			$nextOp = 'anyof';
		}
		if (empty($items)) return '';

		if (count($items) === 1)
		{
			return $factory($items[0]['term'], $items[0]['not']);
		}

		$hasAnd = false; $hasOr = false;
		foreach ($items as $it) { if ($it['op'] === 'allof') $hasAnd = true; else $hasOr = true; }

		$subtests = array();
		foreach ($items as $it) { $subtests[] = $factory($it['term'], $it['not']); }

		if ($hasAnd && !$hasOr) return 'allof (' . implode(', ', $subtests) . ')';
		if ($hasOr && !$hasAnd) return 'anyof (' . implode(', ', $subtests) . ')';

		$combined = $subtests[0];
		for ($i = 1, $n = count($items); $i < $n; $i++)
		{
			$op = $items[$i]['op'];
			$combined = $op . ' (' . $combined . ', ' . $subtests[$i] . ')';
		}
		return $combined;
	}

	/**
	 * Split a filter value into tokens, preserving quoted phrases as single tokens.
	 *
	 * @param string $string
	 * @return array list of token strings (without their surrounding quotes)
	 */
	static function parseSieveTokens($string)
	{
		$tokens = array();
		if (preg_match_all('/"([^"]*)"|\'([^\']*)\'|(\S+)/u', $string, $m, PREG_SET_ORDER))
		{
			foreach ($m as $match)
			{
				if (isset($match[1]) && $match[1] !== '') $tokens[] = $match[1];
				elseif (isset($match[2]) && $match[2] !== '') $tokens[] = $match[2];
				elseif (isset($match[3]) && $match[3] !== '') $tokens[] = $match[3];
			}
		}
		return $tokens;
	}
}