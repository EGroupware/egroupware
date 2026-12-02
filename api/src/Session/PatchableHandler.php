<?php
/**
 * EGroupware API: Session handlers supporting real-time per-field patches
 *
 * @link http://www.egroupware.org
 * @license http://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package api
 * @subpackage session
 */

namespace EGroupware\Api\Session;

/**
 * A session handler implementing this can be patched immediately, field-by-field, instead of
 * only ever receiving the whole session at session_write_close() time.
 *
 * Api\Cache::setSession()/unsetSession() call patch() directly (in addition to their usual
 * $_SESSION write) whenever the currently active handler is registered via
 * Api\Cache::setPatchableSessionHandler() - so a write becomes durable and visible to other
 * concurrent requests immediately, rather than waiting for the end of the request. Anything that
 * mutates $_SESSION directly (bypassing Cache::setSession()) is still only picked up by the
 * handler's own SessionHandlerInterface::write() at the end of the request - patch() is an
 * addition to that, not a replacement for it.
 */
interface PatchableHandler
{
	/**
	 * Patch a single field of the current session immediately
	 *
	 * @param string $app
	 * @param string $location
	 * @param mixed $data null to delete the field, otherwise the value to store
	 */
	function patch($app, $location, $data);
}
