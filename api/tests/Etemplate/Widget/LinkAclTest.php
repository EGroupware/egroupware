<?php
/**
 * EGroupware - Test ACL enforcement of the link-widget's ajax_* methods
 *
 * Regression tests for GHSA-hgrx-j8rv-2m36: Etemplate\Widget\Link::ajax_delete (and the sibling
 * ajax_link / ajax_link_comment methods) used to perform NO ACL check at all, allowing any
 * authenticated user to create, comment on or delete arbitrary entry-links.
 *
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage etemplate
 */

namespace EGroupware\Api\Etemplate\Widget;

require_once __DIR__ . '/../../LoggedInTest.php';

use EGroupware\Api;
use EGroupware\Api\LoggedInTest;
use EGroupware\Api\Acl;
use EGroupware\Api\Etemplate\Request;

class LinkAclTest extends LoggedInTest
{
	/**
	 * @var int[] infolog info_id's to clean up
	 */
	protected $entries = [];

	/**
	 * @var int|null id of 2nd (unprivileged) test-user
	 */
	protected $account_id;

	/**
	 * @var int|null resources category created for the file_access hook tests
	 */
	protected $cat_id;

	/**
	 * @var int|null resource created for the file_access hook tests
	 */
	protected $resource_id;

	/**
	 * @var int|null bookmark created for the file_access hook tests
	 */
	protected $bookmark_id;

	protected $account = [
		'account_lid' => 'link_acl_test_user',
		'account_firstname' => 'Link',
		'account_lastname' => 'AclTest',
		'account_passwd' => 'passw0rd',
		'account_passwd_2' => 'passw0rd',
		// Don't let them in Default, any set ACLs there would interfere with the tests
		'account_primary_group' => 'Testers',
		'account_groups' => ['Testers'],
	];

	protected function tearDown() : void
	{
		// Make sure we're back to the original user, a failure could leave us logged in as someone else
		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);

		// resources_acl_bo::$permissions/$resource_acl are process-wide statics computed lazily for
		// whoever is "current user" and never re-checked once set - if a resources sub-test below left
		// them populated for the unprivileged test-user, they'd silently apply to every OTHER app/test
		// still to run in this phpunit process (eg. calendar\ResetParticipantStatusTest, which also
		// calls resources_bo::checkUseable() and got a stale "denied" cat_id result from this class
		// leaking into it). Always invalidate after switching back, not just in the two tests that
		// touch resources directly.
		\resources_acl_bo::invalidate_cache();

		// ajax_delete/ajax_link/ajax_link_comment each call Response::get()->data(), but it's a singleton
		// that only accepts one data-response - reset it, or the next test's call throws (same pattern
		// as api/tests/Etemplate/WidgetBaseTest.php)
		$ref = new \ReflectionProperty('\\EGroupware\\Api\\Json\\Response', 'response');
		$ref->setAccessible(true);
		$ref->setValue(null, null);

		$leaked = $this->purgeEntries();

		if ($this->resource_id)
		{
			(new \resources_so())->delete(['res_id' => $this->resource_id]);
			$this->resource_id = null;
		}
		if ($this->bookmark_id)
		{
			(new \bookmarks_so())->delete($this->bookmark_id);
			$this->bookmark_id = null;
		}
		if ($this->cat_id)
		{
			(new Api\Categories($GLOBALS['egw_info']['user']['account_id'], 'resources'))->delete($this->cat_id);
			$this->cat_id = null;
		}
		if ($this->account_id)
		{
			// admin_cmd_delete_account requires the CURRENT session to be a real admin
			$this->asAdmin(function()
			{
				$command = new \admin_cmd_delete_account($this->account_id, null, true);
				$command->comment = 'Removing in tearDown for unit test ' . $this->getName();
				$command->run();
			});
			$this->account_id = null;
		}

		parent::tearDown();

		// last, so everything above still runs: a leaked fixture must not also derail the tests
		// after this one. PHPUnit reports this against a test that passed, and leaves a test that
		// failed on its own reported by its own failure.
		if ($leaked)
		{
			throw new \RuntimeException(implode('; ', $leaked));
		}
	}

	/**
	 * Purge the entries makeInfolog() created, and say which ones survive.
	 *
	 * infolog_bo::delete() soft-deletes: the first call sets info_status to 'deleted', unlinks
	 * everything but file attachments and keeps the row, and only purges once the entry already
	 * reads 'deleted'. One call therefore returns true with the row still in egw_infolog, which
	 * on a shared instance means a growing pile of 'LinkAclTest ...' fixtures. Hence two calls
	 * per entry, and a read of egw_infolog afterwards rather than trusting either return value -
	 * a delete refused on rights also only returns false, and these entries outlive a switchUser.
	 *
	 * @return string[] one description per entry that is still there, empty when all are gone
	 */
	protected function purgeEntries() : array
	{
		$entries = $this->entries;
		$this->entries = [];

		$bo = new \infolog_bo();
		$leaked = [];
		foreach($entries as $info_id)
		{
			$problem = '';
			try
			{
				$bo->delete($info_id, false, true);	// -> info_status 'deleted'
				$bo->delete($info_id, false, true);	// -> row gone
			}
			catch (\Exception $e)
			{
				$problem = ': ' . get_class($e) . ': ' . $e->getMessage();
			}
			$left = $GLOBALS['egw']->db->select('egw_infolog', 'info_status', array('info_id' => $info_id),
				__LINE__, __FILE__, false, '', 'infolog')->fetchColumn();
			if ($left === false && !$problem)
			{
				continue;
			}
			$leaked[] = sprintf('could not clean up the fixture infolog #%d, it is still in egw_infolog as "%s"%s',
				$info_id, (string)$left, $problem);
		}
		return $leaked;
	}

	/**
	 * Create the 2nd, unprivileged test-user (a fresh, "clean" user without any grants)
	 */
	protected function makeUser() : int
	{
		if (($account_id = $GLOBALS['egw']->accounts->name2id($this->account['account_lid'])))
		{
			$GLOBALS['egw']->accounts->delete($account_id);
		}

		// the group should contain the ORIGINAL (non-admin) session's account, not the admin's
		$original_account_id = $GLOBALS['egw_info']['user']['account_id'];

		// admin_cmd_edit_group/_edit_user require the CURRENT session to be a real admin
		$this->asAdmin(function() use ($original_account_id)
		{
			if (!$GLOBALS['egw']->accounts->exists($this->account['account_primary_group']))
			{
				$group = new \admin_cmd_edit_group(false, [
					'account_lid' => 'Testers',
					'account_members' => [$original_account_id],
				]);
				$group->run();
			}
			$command = new \admin_cmd_edit_user(false, $this->account);
			$command->comment = 'Needed for unit test ' . $this->getName();
			$command->run();
			$this->account_id = $command->account;

			// don't leave the current (admin) user in the Testers group, it could interfere with other tests
			$remove_group = new \admin_cmd_edit_group('Testers', [
				'account_lid' => 'Testers',
				'account_members' => [$this->account_id],
			]);
			$remove_group->run();
		});

		return $this->account_id;
	}

	protected function makeInfolog(array $extra=[]) : int
	{
		$bo = new \infolog_bo();
		$info_id = $bo->write(array_merge([
			'info_subject' => 'LinkAclTest ' . $this->getName(),
			'info_des' => 'Test entry for ' . $this->getName(),
			'info_status' => 'open',
		], $extra), true, true, true, true);
		$this->entries[] = $info_id;
		return $info_id;
	}

	protected function makeLink(int $id1, int $id2) : int
	{
		$link_id = Api\Link::link('infolog', $id1, 'infolog', $id2);
		$this->assertIsInt($link_id, 'Failed to set up test link');
		return $link_id;
	}

	/**
	 * Grant the 2nd test-user real Acl::EDIT rights on infolog entries owned by the primary
	 * test-user (which is who makeInfolog() creates entries as).
	 *
	 * infolog_bo::check_access() grants EDIT via 'responsible' only if the app is configured
	 * with implicit_rights=edit (default is 'read'), so that's not reliable here - grant it
	 * via the actual ACL grants system instead, which check_access() always honors
	 * ($grants[$owner] & $required_rights).
	 *
	 * Note the account/location order: Acl::get_grants() (what check_access() reads its
	 * $grants from) only picks up rows stored as acl_account=OWNER, acl_location=GRANTEE -
	 * the opposite of Acl::check()/admin_cmd_acl's usual "account=grantee, location=owner"
	 * convention used for e.g. 'run' rights below. Verified empirically, not just from docs.
	 */
	protected function grantInfologEdit() : void
	{
		$command = new \admin_cmd_acl(true, $this->account_id, 'infolog', 'run', Acl::READ);
		$command->run();

		$grant = new \admin_cmd_acl(true, $GLOBALS['egw_info']['user']['account_id'], 'infolog', $this->account_id, Acl::EDIT);
		$grant->run();
	}

	/**
	 * Same as grantInfologEdit(), but only Acl::READ - a separate bit (Acl.php: READ=1, EDIT=4),
	 * to prove a READ-only check (ajax_link_list()) actually requires READ and isn't incidentally
	 * satisfied by an EDIT grant.
	 */
	protected function grantInfologRead() : void
	{
		$command = new \admin_cmd_acl(true, $this->account_id, 'infolog', 'run', Acl::READ);
		$command->run();

		$grant = new \admin_cmd_acl(true, $GLOBALS['egw_info']['user']['account_id'], 'infolog', $this->account_id, Acl::READ);
		$grant->run();
	}

	/**
	 * Simulate an etemplate-request that recorded $app/$id as edit-allowed (what
	 * Link::beforeSendToClient() does for a widget rendered non-readonly), without needing
	 * to actually render a template.
	 */
	protected function whitelistExecId(string $app, $id) : string
	{
		$request = Request::read();
		$request->allowLinkEdit($app, $id);
		$exec_id = $request->id();
		unset($request);	// force __destruct() to persist the request data
		return $exec_id;
	}

	public function testAjaxDeleteDeniedWithoutAccess()
	{
		$id1 = $this->makeInfolog();
		$id2 = $this->makeInfolog();
		$link_id = $this->makeLink($id1, $id2);

		$this->makeUser();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		try
		{
			Link::ajax_delete($link_id);
			$this->fail('ajax_delete() should have thrown Api\Exception\NoPermission');
		}
		catch (Api\Exception\NoPermission $e)
		{
			// expected
		}

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
		$this->assertNotFalse(Api\Link::get_link($link_id), 'Link got deleted despite denied access');
	}

	public function testAjaxDeleteDeniedWithForeignExecId()
	{
		$id1 = $this->makeInfolog();
		$id2 = $this->makeInfolog();
		$other_id = $this->makeInfolog();
		$link_id = $this->makeLink($id1, $id2);

		$this->makeUser();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		// exec_id whitelists a DIFFERENT, unrelated entry - must NOT grant access to our link
		$exec_id = $this->whitelistExecId('infolog', $other_id);

		try
		{
			Link::ajax_delete($link_id, $exec_id);
			$this->fail('ajax_delete() should have thrown Api\Exception\NoPermission');
		}
		catch (Api\Exception\NoPermission $e)
		{
			// expected
		}

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
		$this->assertNotFalse(Api\Link::get_link($link_id), 'Link got deleted despite a foreign exec_id');
	}

	public function testAjaxDeleteAllowedViaRealEditRights()
	{
		$id1 = $this->makeInfolog();
		$id2 = $this->makeInfolog();
		$link_id = $this->makeLink($id1, $id2);

		$this->makeUser();
		$this->grantInfologEdit();

		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		// no exec_id at all: must fall back to a real Api\Link::file_access() check
		Link::ajax_delete($link_id);

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
		$this->assertFalse(Api\Link::get_link($link_id), 'Link was NOT deleted despite real edit-rights');
	}

	public function testAjaxDeleteAllowedViaWhitelistedExecId()
	{
		$id1 = $this->makeInfolog();
		$id2 = $this->makeInfolog();
		$link_id = $this->makeLink($id1, $id2);

		$this->makeUser();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		// test-user has NO real edit-rights on either entry, only the whitelist from a
		// (simulated) non-readonly render of the link-widget for id1
		$exec_id = $this->whitelistExecId('infolog', $id1);

		Link::ajax_delete($link_id, $exec_id);

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
		$this->assertFalse(Api\Link::get_link($link_id), 'Link was NOT deleted despite whitelisted exec_id');
	}

	public function testAjaxLinkDeniedWithoutAccess()
	{
		$id1 = $this->makeInfolog();
		$id2 = $this->makeInfolog();

		$this->makeUser();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		try
		{
			Link::ajax_link('infolog', $id1, [['app' => 'infolog', 'id' => $id2]]);
			$this->fail('ajax_link() should have thrown Api\Exception\NoPermission');
		}
		catch (Api\Exception\NoPermission $e)
		{
			// expected
		}

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
		$this->assertEmpty(Api\Link::get_links('infolog', $id1, 'infolog'), 'Link got created despite denied access');
	}

	public function testAjaxLinkAllowedViaWhitelistedExecId()
	{
		$id1 = $this->makeInfolog();
		$id2 = $this->makeInfolog();

		$this->makeUser();
		// the link target has to be readable by the user linking to it (READ only: no EDIT on the source $id1)
		$this->grantInfologRead();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		// the READ grant alone does not allow it: without the whitelisted exec_id the same call is refused
		try
		{
			Link::ajax_link('infolog', $id1, [['app' => 'infolog', 'id' => $id2]]);
			$this->fail('ajax_link() without the exec_id should have thrown Api\Exception\NoPermission');
		}
		catch (Api\Exception\NoPermission $e)
		{
			// expected
		}

		$exec_id = $this->whitelistExecId('infolog', $id1);

		Link::ajax_link('infolog', $id1, [['app' => 'infolog', 'id' => $id2]], $exec_id);

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
		$this->assertNotEmpty(Api\Link::get_links('infolog', $id1, 'infolog'), 'Link was NOT created despite whitelisted exec_id');
	}

	/**
	 * An entry can only be linked to entries the user can read: linking to an unreadable one is refused,
	 * also for a not yet saved entry, and no link is written
	 */
	public function testAjaxLinkRefusesUnreadableTarget()
	{
		$id2 = $this->makeInfolog();

		$this->makeUser();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		foreach ([null, []] as $id1)
		{
			try
			{
				Link::ajax_link('infolog', $id1, [['app' => 'infolog', 'id' => $id2]]);
				$this->fail('ajax_link() to an unreadable entry should have thrown Api\Exception\NoPermission');
			}
			catch (Api\Exception\NoPermission $e)
			{
				// expected
			}
		}

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
		$this->assertEmpty(Api\Link::get_links('infolog', $id2, 'infolog'), 'Link to an unreadable entry got created');
	}

	/**
	 * Attaching a file / linking an entry to a NOT YET SAVED entry (eg. dropping a file on the
	 * link-widget while filling in an "add" form) must NOT require edit-rights: there's no real
	 * id yet to check rights on, and Api\Link::link() itself only ever accumulates the pending
	 * link into the (by-reference) $id array in that case - nothing gets written to the DB until
	 * the entry is actually saved and the app processes the accumulated links afterwards.
	 *
	 * Regression test for a fix breaking exactly this: the app widget typically just omits
	 * 'to_id' from a new entry's initial content rather than pre-seeding an empty array, so the
	 * client can send id=null/''/0 just as often as id=[] - ajax_link() must treat all of those
	 * the same (matching Api\Link::link()'s own "is_array($id1) || !$id1" check, api/src/Link.php).
	 */
	public function testAjaxLinkAllowedForNotYetSavedEntry()
	{
		$id2 = $this->makeInfolog();

		$this->makeUser();
		// the link target has to be readable by the user linking to it
		$this->grantInfologRead();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		// No exec_id, no right on the (not yet saved) source - must still be allowed for every "not yet saved" shape
		foreach ([null, '', 0, []] as $id1)
		{
			Link::ajax_link('infolog', $id1, [['app' => 'infolog', 'id' => $id2]]);

			$response = Api\Json\Response::get()->initResponseArray();
			$data = null;
			foreach ($response as $item)
			{
				if ($item['type'] === 'data') $data = $item['data'];
			}
			$this->assertIsArray($data,
				'ajax_link() should return the accumulated pending-links array for id=' . var_export($id1, true));
		}

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);

		// None of the above may actually have written a link to the DB
		$this->assertEmpty(Api\Link::get_links('infolog', $id2, 'infolog'),
			'Link got created despite $id being for a not-yet-saved entry');
	}

	public function testAjaxLinkCommentDeniedWithoutAccess()
	{
		$id1 = $this->makeInfolog();
		$id2 = $this->makeInfolog();
		$link_id = $this->makeLink($id1, $id2);

		$this->makeUser();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		try
		{
			Link::ajax_link_comment($link_id, 'hacked comment');
			$this->fail('ajax_link_comment() should have thrown Api\Exception\NoPermission');
		}
		catch (Api\Exception\NoPermission $e)
		{
			// expected
		}

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
		$link = Api\Link::get_link($link_id);
		$this->assertNotSame('hacked comment', $link['link_remark'] ?? null, 'Comment got changed despite denied access');
	}

	public function testAjaxLinkCommentAllowedViaWhitelistedExecId()
	{
		$id1 = $this->makeInfolog();
		$id2 = $this->makeInfolog();
		$link_id = $this->makeLink($id1, $id2);

		$this->makeUser();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		$exec_id = $this->whitelistExecId('infolog', $id1);

		Link::ajax_link_comment($link_id, 'legit comment', $exec_id);

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
		$link = Api\Link::get_link($link_id);
		$this->assertSame('legit comment', $link['link_remark'] ?? null, 'Comment was NOT changed despite whitelisted exec_id');
	}

	/**
	 * Regression test for GHSA-5m64-v9gc-fqv3: ajax_link_list() used to perform NO access check at
	 * all, returning the full link graph (remarks, owner, titles, ...) of ANY entry to ANY
	 * authenticated user.
	 */
	public function testAjaxLinkListDeniedWithoutAccess()
	{
		$id1 = $this->makeInfolog();
		$id2 = $this->makeInfolog();
		$this->makeLink($id1, $id2);

		$this->makeUser();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		try
		{
			Link::ajax_link_list(['to_app' => 'infolog', 'to_id' => $id1]);
			$this->fail('ajax_link_list() should have thrown Api\Exception\NoPermission');
		}
		catch (Api\Exception\NoPermission $e)
		{
			// expected
		}

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
	}

	/**
	 * Acl::READ (not Acl::EDIT) must be enough - this is a read-only listing endpoint.
	 */
	public function testAjaxLinkListAllowedViaRealReadRights()
	{
		$id1 = $this->makeInfolog();
		$id2 = $this->makeInfolog();
		$this->makeLink($id1, $id2);

		$this->makeUser();
		$this->grantInfologRead();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		Link::ajax_link_list(['to_app' => 'infolog', 'to_id' => $id1]);

		$response = Api\Json\Response::get()->initResponseArray();
		$data = null;
		foreach ($response as $item)
		{
			if ($item['type'] === 'data') $data = $item['data'];
		}
		$this->assertIsArray($data, 'ajax_link_list() should have returned the link data');

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
	}

	/**
	 * Hardening follow-up from the GHSA-5m64-v9gc-fqv3 report: a non-scalar to_id has no real
	 * access decision to make, so it must be rejected outright rather than silently skipping the
	 * check - otherwise a future change to Api\Link::get_links()/title() that stops failing closed
	 * on that shape by itself would silently reopen the disclosure.
	 */
	public function testAjaxLinkListDeniedWithArrayToId()
	{
		$id1 = $this->makeInfolog();
		$id2 = $this->makeInfolog();
		$this->makeLink($id1, $id2);

		$this->makeUser();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		try
		{
			Link::ajax_link_list(['to_app' => 'infolog', 'to_id' => [$id1, $id2]]);
			$this->fail('ajax_link_list() should have thrown Api\Exception\NoPermission for a non-scalar to_id');
		}
		catch (Api\Exception\NoPermission $e)
		{
			// expected
		}

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
	}

	/**
	 * Regression test for GHSA-5m64-v9gc-fqv3: ajax_link_existing() used to perform NO access
	 * check on the target entry before attaching/symlinking into it.
	 */
	public function testAjaxLinkExistingDeniedWithoutAccess()
	{
		$id1 = $this->makeInfolog();

		$this->makeUser();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		try
		{
			Link::ajax_link_existing("infolog:$id1:", []);
			$this->fail('ajax_link_existing() should have thrown Api\Exception\NoPermission');
		}
		catch (Api\Exception\NoPermission $e)
		{
			// expected
		}

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
	}

	public function testAjaxLinkExistingAllowedViaRealEditRights()
	{
		$id1 = $this->makeInfolog();

		$this->makeUser();
		$this->grantInfologEdit();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		// no files to attach - this only proves the ACL gate itself does not throw
		Link::ajax_link_existing("infolog:$id1:", []);
		$this->addToAssertionCount(1);

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
	}

	/**
	 * Regression test for GHSA-5m64-v9gc-fqv3: ajax_copy_to() used to perform NO access check on
	 * the source link's entry before copying its file elsewhere.
	 */
	public function testAjaxCopyToDeniedWithoutAccess()
	{
		$id1 = $this->makeInfolog();

		$this->makeUser();
		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		try
		{
			Link::ajax_copy_to(['app2' => 'infolog', 'id2' => $id1, 'id' => 'does-not-matter'], '/tmp', null);
			$this->fail('ajax_copy_to() should have thrown Api\Exception\NoPermission');
		}
		catch (Api\Exception\NoPermission $e)
		{
			// expected
		}

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
	}

	/**
	 * Api\Link::file_access() must only grant Acl::READ, never Acl::EDIT, from its title()-based
	 * fallback for apps not implementing a 'file_access' hook.
	 */
	public function testFileAccessFallbackGrantsReadOnly()
	{
		Api\Link::$app_register['linkacltest_fallback'] = [
			'title' => static function($id) { return $id ? "Test $id" : null; },
		];
		try
		{
			$this->assertTrue(Api\Link::file_access('linkacltest_fallback', 1, Acl::READ),
				'title() succeeds, Acl::READ should be granted');
			$this->assertFalse(Api\Link::file_access('linkacltest_fallback', 1, Acl::EDIT),
				'no file_access hook: Acl::EDIT must NOT be granted just because title() succeeded');
		}
		finally
		{
			unset(Api\Link::$app_register['linkacltest_fallback']);
		}
	}

	public function testResourcesFileAccessHookDeniesWithoutGrant()
	{
		$cats = new Api\Categories($GLOBALS['egw_info']['user']['account_id'], 'resources');
		$this->cat_id = $cats->add(['name' => 'LinkAclTest ' . $this->getName()]);
		$this->resource_id = (new \resources_so())->save(['name' => 'Test resource', 'cat_id' => $this->cat_id]);

		$this->makeUser();
		(new \admin_cmd_acl(true, $this->account_id, 'resources', 'run', Acl::READ))->run();
		// deliberately NOT granting any category-ACL

		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);
		// resources_acl_bo caches ALL of the current user's category rights on first use and never
		// refreshes them - must be cleared explicitly after switching user within the same process
		\resources_acl_bo::invalidate_cache();

		$bo = new \resources_bo();
		$this->assertFalse($bo->file_access($this->resource_id, Acl::EDIT),
			'Without any category grant, resources file_access() must deny Acl::EDIT');

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
	}

	public function testResourcesFileAccessHookAllowsWithGrant()
	{
		$cats = new Api\Categories($GLOBALS['egw_info']['user']['account_id'], 'resources');
		$this->cat_id = $cats->add(['name' => 'LinkAclTest ' . $this->getName()]);
		$this->resource_id = (new \resources_so())->save(['name' => 'Test resource', 'cat_id' => $this->cat_id]);

		$this->makeUser();
		(new \admin_cmd_acl(true, $this->account_id, 'resources', 'run', Acl::READ))->run();
		(new \admin_cmd_acl(true, $this->account_id, 'resources', 'L' . $this->cat_id, Acl::EDIT))->run();

		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);
		// resources_acl_bo caches ALL of the current user's category rights on first use and never
		// refreshes them - must be cleared explicitly after switching user within the same process
		\resources_acl_bo::invalidate_cache();

		$bo = new \resources_bo();
		$this->assertTrue($bo->file_access($this->resource_id, Acl::EDIT),
			'Category Acl::EDIT grant should give resources file_access() Acl::EDIT');

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
	}

	/**
	 * bookmarks now has a 'file_access' hook (bookmarks_bo::check_perms) - part of the same fix
	 * as GHSA-hgrx-j8rv-2m36, since bookmarks is the only hookless app that uses <et2-link-to>
	 * on itself (to_app=bookmarks), so without a real hook it fell back to the tightened
	 * READ-only Api\Link::file_access() fallback and could never grant Acl::EDIT.
	 */
	public function testBookmarksFileAccessHookDeniesWithoutGrant()
	{
		$this->bookmark_id = (new \bookmarks_so())->add([
			'name' => 'LinkAclTest ' . $this->getName(),
			'url' => 'http://example.com/test',
			'owner' => $GLOBALS['egw_info']['user']['account_id'],
			'access' => 'private',
		]);

		$this->makeUser();
		(new \admin_cmd_acl(true, $this->account_id, 'bookmarks', 'run', Acl::READ))->run();
		// deliberately NOT granting any Acl::EDIT

		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		$this->assertFalse(Api\Link::file_access('bookmarks', $this->bookmark_id, Acl::EDIT),
			'Without any grant, bookmarks file_access() must deny Acl::EDIT on a private bookmark owned by someone else');

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
	}

	public function testBookmarksFileAccessHookAllowsWithGrant()
	{
		$this->bookmark_id = (new \bookmarks_so())->add([
			'name' => 'LinkAclTest ' . $this->getName(),
			'url' => 'http://example.com/test',
			'owner' => $GLOBALS['egw_info']['user']['account_id'],
			'access' => 'private',
		]);

		$this->makeUser();
		(new \admin_cmd_acl(true, $this->account_id, 'bookmarks', 'run', Acl::READ))->run();
		(new \admin_cmd_acl(true, $GLOBALS['egw_info']['user']['account_id'], 'bookmarks', $this->account_id, Acl::EDIT))->run();

		$this->switchUser($this->account['account_lid'], $this->account['account_passwd']);

		$this->assertTrue(Api\Link::file_access('bookmarks', $this->bookmark_id, Acl::EDIT),
			'Acl::EDIT grant from the owner should give bookmarks file_access() Acl::EDIT');

		$this->switchUser($GLOBALS['EGW_USER'], $GLOBALS['EGW_PASSWORD']);
	}
}
