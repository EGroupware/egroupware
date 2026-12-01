<?php
/**
 * EGroupware Api: an eTemplate exec id only counts for the user it was created for
 *
 * @link https://www.egroupware.org
 * @package api
 * @subpackage etemplate
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

namespace EGroupware\Api\Etemplate;

use EGroupware\Api;

require_once realpath(__DIR__ . '/../LoggedInTest.php');

/**
 * Exec ids are unguessable, but any user gets one of their own by opening a page, and the requests
 * are stored install-wide. Request::csrfCheck() and Nextmatch::validateExecId() guard ajax
 * endpoints that change data, so they have to refuse an id created for someone else - or any user
 * could put their own id into a page that makes another user's browser call those endpoints.
 */
class RequestOwnerTest extends Api\LoggedInTest
{
	/**
	 * A stored request, created for the given account (default: the current user)
	 */
	protected function execId(?int $account_id = null) : string
	{
		$current = $GLOBALS['egw_info']['user']['account_id'];
		if (isset($account_id)) $GLOBALS['egw_info']['user']['account_id'] = $account_id;
		try
		{
			$request = Request::read();
			$id = $request->id();
			$request->content = ['nm' => []];
			unset($request);	// stores it
		}
		finally
		{
			$GLOBALS['egw_info']['user']['account_id'] = $current;
		}
		return $id;
	}

	public function testRequestRecordsTheUserItWasCreatedFor()
	{
		$request = Request::read($this->execId(), false);
		$this->assertSame((int)$GLOBALS['egw_info']['user']['account_id'], $request->{Request::ACCOUNT});
		$this->assertTrue($request->isCurrentUsers());
	}

	public function testRequestOfAnotherUserIsNotTheCurrentUsers()
	{
		$request = Request::read($this->execId(999999), false);
		$this->assertNotFalse($request, 'the other user\'s request must exist');
		$this->assertFalse($request->isCurrentUsers());
	}

	public function testValidateExecIdAcceptsOwnAndRefusesAnotherUsersId()
	{
		Api\Json\Response::get()->initResponseArray();
		$this->assertTrue(Widget\Nextmatch::validateExecId($this->execId()), 'own exec id must be accepted');
		$this->assertFalse(Widget\Nextmatch::validateExecId($this->execId(999999)),
			'an exec id created for another user must be refused');
	}

	/**
	 * A request stored before requests recorded their user has none, and is still accepted
	 */
	public function testRequestWithoutRecordedUserIsAccepted()
	{
		$id = $this->execId();
		$key = $GLOBALS['egw_info']['server']['install_id'].'_etemplate';
		$data = Api\Cache::getTree($key, $id);
		unset($data[Request::ACCOUNT]);
		Api\Cache::setTree($key, $id, $data, 600);

		$request = Request::read($id, false);
		$this->assertTrue($request->isCurrentUsers());
	}
}
