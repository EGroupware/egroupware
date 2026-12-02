<?php
/**
 * EGroupware Api: Test Mail\Smtp\Stalwart's expansion of aliases into regular domains standing in for full alias-domains
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage mail
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

use EGroupware\Api\Mail\Smtp\Stalwart;
use PHPUnit\Framework\TestCase;

/**
 * Old mail farm: an alias on the main domain is valid on all full alias-domains, an alias on an alias-domain only there.
 * Stalwart's alias-domains can not carry an address of their own, so such a domain is a regular domain of the tenant (created by an admin),
 * marked in its description. The account then gets its name and all aliases of the main domain on it, plus the aliases of the domain itself.
 */
class StalwartFullAliasDomainTest extends TestCase
{
	protected function setUp() : void
	{
		(new \ReflectionProperty(Stalwart::class, "aliasDomains"))->setValue(null, []);
		(new \ReflectionProperty(Stalwart::class, "fullAliasDomains"))->setValue(null, []);
		Stalwart::$promoteAliasDomains = true;
	}

	private function alias(string $name, string $domainId) : array
	{
		return ['enable' => true, 'name' => $name, 'domainId' => $domainId, 'description' => null];
	}

	private function keys(array $aliases) : array
	{
		$keys = array_map(static fn($a) => $a['name'].'@'.$a['domainId'], $aliases);
		sort($keys);
		return $keys;
	}

	public function testExpandNameAndMainAliasesButNotDomainOnlyOnes()
	{
		// main domain "m", full alias-domains "a" and "b": deutsch is only valid on a (an alias of a itself)
		$aliases = [$this->alias('daf', 'm'), $this->alias('deutsch', 'a')];
		$this->assertSame(
			['daf@a', 'daf@b', 'daf@m', 'deutsch@a', 'neubert@a', 'neubert@b'],
			$this->keys(Stalwart::expandAliases($aliases, 'neubert', 'm', ['a', 'b']))
		);
	}

	public function testNoFullAliasDomainsChangesNothing()
	{
		$aliases = [$this->alias('daf', 'm')];
		$this->assertSame($aliases, Stalwart::expandAliases($aliases, 'neubert', 'm', []));
	}

	public function testExistingAliasIsNotDuplicated()
	{
		$aliases = [$this->alias('daf', 'm'), $this->alias('daf', 'a')];
		$this->assertSame(['daf@a', 'daf@m', 'neubert@a'], $this->keys(Stalwart::expandAliases($aliases, 'neubert', 'm', ['a'])));
	}

	public function testCollapseHidesDerivedAddressesOnly()
	{
		$emails = [
			'daf@tegw.de', 'daf@a.example', 'neubert@a.example',   // derived: name or main alias on a full alias-domain
			'deutsch@a.example',                                      // only on the domain: kept
			'daf@other.example',                                      // not a full alias-domain: kept
		];
		$this->assertSame(
			['daf@tegw.de', 'deutsch@a.example', 'daf@other.example'],
			Stalwart::collapseAliases($emails, 'neubert', 'tegw.de', ['a.example'])
		);
	}

	public function testCollapseIsInverseOfExpand()
	{
		$aliases = [$this->alias('daf', 'm'), $this->alias('deutsch', 'a')];
		$domains = ['m' => 'tegw.de', 'a' => 'a.example', 'b' => 'b.example'];
		$emails = array_map(static fn($a) => $a['name'].'@'.$domains[$a['domainId']], Stalwart::expandAliases($aliases, 'neubert', 'm', ['a', 'b']));
		$emails = array_values(array_diff($emails, []));
		$shown = Stalwart::collapseAliases($emails, 'neubert', 'tegw.de', ['a.example', 'b.example']);
		sort($shown);
		$this->assertSame(['daf@tegw.de', 'deutsch@a.example'], $shown);
	}

	/**
	 * Stalwart stand-in: main domain "1" (tenant "t") with the alias-domains net.example and xn.example, records the x:Domain/set calls
	 */
	private function stalwart() : Stalwart
	{
		$jmap = new class
		{
			public array $sets = [];
			public array $aliases = ['net.example' => true, 'xn.example' => true];
			public function jmapCall(array $calls, array $using=[]) : array
			{
				$responses = [];
				foreach($calls as [$method, $args, $id])
				{
					switch($method)
					{
						case 'x:Domain/get':
							$responses[] = [$method, ['list' => [['id' => '1', 'name' => 'main.example', 'aliases' => $this->aliases,
								'memberTenantId' => 't', 'dkimManagement' => ['@type' => 'Manual'], 'dnsManagement' => ['@type' => 'Manual'],
								'certificateManagement' => ['@type' => 'Manual']]]], $id];
							break;
						case 'x:Domain/set':
							$this->sets[] = $args;
							if (isset($args['create']))
							{
								$responses[] = [$method, ['created' => ['d' => ['id' => '9']]], $id];
							}
							else
							{
								foreach($args['update']['1'] as $path => $value)
								{
									if ($value === null) unset($this->aliases[substr($path, 8)]);
								}
								$responses[] = [$method, ['updated' => ['1' => null]], $id];
							}
							break;
						default:
							throw new \Exception("unexpected $method");
					}
				}
				return ['methodResponses' => $responses];
			}
		};
		$stalwart = new class(null, null) extends Stalwart
		{
			public $jmapStandIn;
			public function __construct($a, $b)
			{
			}
			public function jmapClient(bool $adminConnection=true)
			{
				return $this->jmapStandIn;
			}
			public function domainId(string $domain) : ?string
			{
				return ['main.example' => '1'][strtolower($domain)] ?? null;
			}
			public function promote(array $addresses, ?string $own) : void
			{
				$this->promoteAliasDomainsOf($addresses, $own);
			}
		};
		$stalwart->defaultDomain = 'main.example';
		$stalwart->jmapStandIn = $jmap;
		return $stalwart;
	}

	public function testOwnNameAndMainAliasNamesDoNotPromoteTheAliasDomain()
	{
		$stalwart = $this->stalwart();
		// own name and a name-part, which is an alias of the main domain, are valid on all alias-domains anyway
		$stalwart->promote(['neubert@net.example', 'daf@net.example', 'daf@main.example'], 'neubert');
		$this->assertSame([], $stalwart->jmapStandIn->sets, 'no promotion');
	}

	public function testNoPromotionWhenSwitchedOff()
	{
		$stalwart = $this->stalwart();
		Stalwart::$promoteAliasDomains = false;
		$stalwart->promote(['deutsch@net.example'], 'neubert');
		$this->assertSame([], $stalwart->jmapStandIn->sets);
	}

	public function testAddressOfItsOwnOnAnAliasDomainDoesNotPromoteAnUnrelatedAliasDomain()
	{
		$stalwart = $this->stalwart();
		$stalwart->promote(['deutsch@other.example'], 'neubert');
		$this->assertSame([], $stalwart->jmapStandIn->sets, 'other.example is no alias-domain');
	}
}
