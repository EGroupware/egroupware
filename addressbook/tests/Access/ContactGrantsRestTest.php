<?php
/**
 * EGroupware Addressbook: what another user's grants allow on their contacts over REST
 *
 * @link https://www.egroupware.org
 * @package addressbook
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Addressbook\Access;

require_once __DIR__.'/../../../api/tests/RestBase.php';

use EGroupware\Api;
use EGroupware\Api\Acl;
use EGroupware\Api\RestBase;
use GuzzleHttp\Exception\ConnectException;
use GuzzleHttp\RequestOptions;

/**
 * One test per grant of the owner to the actor (or to a group of the actor): every REST operation of the actor
 * on the owner's addressbook (/groupdav.php/<owner>/addressbook/), checked against the database.
 * DELETE alone deletes (marks the contact deleted), no EDIT needed.
 *
 * Owner and actor are fresh accounts per test, with NoGroup as their only group (not Default), so no grant of
 * the instance reaches them; the group of the group rows is a fresh group with the actor as only member.
 * The owner creates a public and a private contact, and one to delete, over CardDAV. Without the addressbook run
 * right the actor gets nothing, and the admin run right does not replace a grant.
 *
 * Integration test: needs the web server at EGW_URL (see doc/phpunit.xml), skipped if it is not reachable.
 * The contacts are deleted in tearDown(), the accounts with their data and the groups after the class.
 */
class ContactGrantsRestTest extends RestBase
{
	const APP = 'addressbook';

	/** @var string unique prefix of the names of this test's contacts */
	protected $tag;

	/** @var int[] account_id of the groups created, deleted after the class */
	protected static $groups = [];

	/** @var int[] account_id of the users created, their sessions are closed after each request */
	protected $users = [];

	protected function setUp() : void
	{
		parent::setUp();
		try
		{
			$this->getClient([])->get($this->url('/'));
		}
		catch (ConnectException $e)
		{
			$this->markTestSkipped('web server not reachable at '.$this->url('/').': '.$e->getMessage());
		}
	}

	protected function tearDown() : void
	{
		$db = $GLOBALS['egw']->db ?? null;
		if ($db && $this->tag)
		{
			foreach($db->select('egw_addressbook', 'contact_id', "n_family LIKE '".$this->tag."%' OR n_fn LIKE '%".$this->tag."%'",
				__LINE__, __FILE__)->GetAll() as $row)
			{
				$id = (int)$row['contact_id'];
				Api\Link::unlink(0, self::APP, $id, '', '', '', false);
				foreach(['egw_addressbook_shared', 'egw_addressbook_extra', 'egw_addressbook2list', 'egw_addressbook'] as $table)
				{
					$db->delete($table, ['contact_id' => $id], __LINE__, __FILE__, self::APP);
				}
				$db->delete('egw_history_log', ['history_appname' => self::APP, 'history_record_id' => $id], __LINE__, __FILE__);
			}
		}
		$this->tag = null;
		parent::tearDown();
	}

	/**
	 * createUser() can not delete groups: remove them, their memberships and the rights given to or by them
	 */
	public static function tearDownAfterClass() : void
	{
		try
		{
			foreach(self::$groups as $group_id)
			{
				$lid = $GLOBALS['egw']->accounts->id2name($group_id);
				if ($lid) Api\Vfs\Hooks::deleteGroup(['account_id' => $group_id, 'account_lid' => $lid]);
				$GLOBALS['egw']->accounts->delete($group_id);
				$GLOBALS['egw']->db->delete(Acl::TABLE, ['acl_account' => $group_id], __LINE__, __FILE__);
				$GLOBALS['egw']->db->delete(Acl::TABLE, ['acl_location' => (string)$group_id], __LINE__, __FILE__);
			}
		}
		catch (\Throwable $e)
		{
			// ignore cleanup failures to avoid masking the test result
		}
		finally
		{
			self::$groups = [];
			parent::tearDownAfterClass();
		}
	}

	/**
	 * A REST request as $user, its Basic-auth session closed afterwards
	 *
	 * @return array [HTTP status, body]
	 */
	protected function rest(string $user, string $method, string $path, ?array $json = null) : array
	{
		$options = [RequestOptions::HEADERS => $this->jsonHeaders()];
		if (isset($json))
		{
			$options[RequestOptions::BODY] = $this->jsonBody($json);
		}
		$response = $this->getClient($user)->request($method, $this->url($path), $options);
		$this->closeSessions();
		return [$response->getStatusCode(), (string)$response->getBody()];
	}

	/**
	 * Close the pseudo sessions the Basic-auth logins opened, so they do not count as concurrent users
	 */
	protected function closeSessions() : void
	{
		$GLOBALS['egw']->db->update(Api\Session::ACCESS_LOG_TABLE, ['lo' => time()],
			['account_id' => $this->users, 'lo' => null], __LINE__, __FILE__);
	}

	/**
	 * Create a contact of $owner over CardDAV, returns its id
	 */
	protected function makeContact(string $owner, string $name, bool $private) : int
	{
		$uid = $this->makeUid('acltest');
		$vcard = "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:$uid\r\nN:$name;ACL;;;\r\nFN:ACL $name\r\n".
			'CLASS:'.($private ? 'PRIVATE' : 'PUBLIC')."\r\nEND:VCARD\r\n";
		$response = $this->putResource('/'.$owner.'/addressbook/'.$uid.'.vcf', 'text/vcard', $vcard, $owner);
		$this->closeSessions();
		$this->assertHttpStatus([201, 204], $response, "creating $name");
		$row = $GLOBALS['egw']->db->select('egw_addressbook', 'contact_id,contact_private', ['n_family' => $name],
			__LINE__, __FILE__)->fetch();
		$this->assertNotEmpty($row, "$name must be stored");
		$this->assertSame((int)$private, (int)$row['contact_private'], "$name must be stored ".($private ? 'private' : 'public'));
		return (int)$row['contact_id'];
	}

	protected function dbRow(int $id)
	{
		return $GLOBALS['egw']->db->select('egw_addressbook', 'contact_id,contact_owner,n_family,contact_private,contact_tid',
			['contact_id' => $id], __LINE__, __FILE__)->fetch();
	}

	public static function grantProvider() : array
	{
		$R = Acl::READ; $A = Acl::ADD; $E = Acl::EDIT; $D = Acl::DELETE; $P = Acl::PRIVAT;
		$none = ['get' => false, 'get_private' => false, 'patch' => false, 'post' => false, 'delete' => false];
		$read = ['get' => true] + $none;
		$add = ['post' => true];
		$edit = ['patch' => true];
		// DELETE alone deletes: deleting marks the stored contact deleted, no EDIT needed
		$delete = ['delete' => true];
		return [
			'nothing'          => ['actor', 0, [], $none],
			'READ'             => ['actor', $R, [], $read],
			'READ+ADD'         => ['actor', $R|$A, [], $add + $read],
			'READ+EDIT'        => ['actor', $R|$E, [], $edit + $read],
			'READ+DELETE'      => ['actor', $R|$D, [], $delete + $read],
			'all but PRIVAT'   => ['actor', $R|$A|$E|$D, [], $add + $edit + $delete + $read],
			'all with PRIVAT'  => ['actor', $R|$A|$E|$D|$P, [], ['get_private' => true] + $add + $edit + $delete + $read],
			'group READ'       => ['group', $R, [], $read],
			'group READ+EDIT'  => ['group', $R|$E, [], $edit + $read],
			'group READ+DELETE' => ['group', $R|$D, [], $delete + $read],
			'no run right'     => ['actor', $R|$E, ['norun' => true], $none],
			'admin, no grant'  => ['actor', 0, ['admin' => true], $none],
		];
	}

	/**
	 * @param string $grantee 'actor' or 'group' (a group whose only member is the actor)
	 * @param int $rights granted by the owner
	 * @param array $actor_flags 'norun' => actor has no addressbook run right, 'admin' => actor has the admin run right
	 * @param array $expected operation => allowed
	 */
	#[\PHPUnit\Framework\Attributes\DataProvider('grantProvider')]
	public function testGrant(string $grantee, int $rights, array $actor_flags, array $expected)
	{
		$tag = $this->tag = 'acltest_'.bin2hex(random_bytes(3));
		$owner = 'acltest_'.bin2hex(random_bytes(4));
		$actor = 'acltest_'.bin2hex(random_bytes(4));
		$data = [];
		$this->users[] = $owner_id = self::createUser($owner, $data);
		$data = [];
		$this->users[] = $actor_id = self::createUser($actor, $data);

		$public = $this->makeContact($owner, "$tag public", false);
		$private = $this->makeContact($owner, "$tag private", true);
		// a contact of its own for the delete, so the other operations are not affected by it
		$deletable = $this->makeContact($owner, "$tag delete", false);

		// grants: location is the grantee, account the grantor
		if ($grantee === 'group')
		{
			$group = ['primary_group' => false];	// false: a group, not a user
			self::$groups[] = $group_id = self::createUser('acltest_'.bin2hex(random_bytes(4)), $group);
			$this->assertLessThan(0, $group_id, 'a group must have a negative account_id');
			self::addAcl('phpgw_group', (string)$group_id, $actor_id);
			self::addAcl(self::APP, (string)$group_id, $owner_id, $rights);
		}
		elseif ($rights)
		{
			self::addAcl(self::APP, (string)$actor_id, $owner_id, $rights);
		}
		if (!empty($actor_flags['norun']))
		{
			self::addAcl(self::APP, 'run', $actor_id, 0);
		}
		if (!empty($actor_flags['admin']))
		{
			self::addAcl('admin', 'run', $actor_id);
		}

		$actual = [];
		[$status, $body] = $this->rest($actor, 'GET', "/$owner/addressbook/$public");
		$actual['get'] = $status === 200 && strpos($body, "$tag public") !== false;
		// without PRIVAT the private contact's content must not show
		[$status, $body] = $this->rest($actor, 'GET', "/$owner/addressbook/$private");
		$actual['get_private'] = $status === 200 && strpos($body, "$tag private") !== false;

		$this->rest($actor, 'PATCH', "/$owner/addressbook/$public",
			['name' => [['@type' => 'NameComponent', 'type' => 'surname', 'value' => "$tag public patched"]]]);
		$actual['patch'] = $this->dbRow($public)['n_family'] === "$tag public patched";

		// created and owned by the owner, or nothing
		$this->rest($actor, 'POST', "/$owner/addressbook/",
			['@type' => 'Card', 'name' => [['@type' => 'NameComponent', 'type' => 'surname', 'value' => "$tag created"]]]);
		$owners = array_map('intval', array_column($GLOBALS['egw']->db->select('egw_addressbook', 'contact_owner',
			['n_family' => "$tag created"], __LINE__, __FILE__)->GetAll(), 'contact_owner'));
		$this->assertContains($owners, [[], [$owner_id]], 'a contact created over REST must belong to the owner');
		$actual['post'] = $owners === [$owner_id];

		// gone, or marked deleted
		$this->rest($actor, 'DELETE', "/$owner/addressbook/$deletable");
		$row = $this->dbRow($deletable);
		$actual['delete'] = !$row || $row['contact_tid'] === Api\Contacts::DELETED_TYPE;

		ksort($expected);
		ksort($actual);
		$this->assertSame($expected, $actual);
	}
}
