/**
 * Keeps an event registered for its record in the egw.data cache
 *
 * While the host is connected it is registered for calendar::<row_id> of its value, so changes
 * to the record (eg. a push update from another session) reach it.  Records the cache does not
 * have yet are stored first, so registering does not start a request to the server.
 *
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 * @package calendar
 * @subpackage etemplate
 * @link https://www.egroupware.org
 */

import type {ReactiveController, ReactiveControllerHost} from "lit";
import {EVENT_UID_PREFIX} from "../eventInfo";
import type {EventRecord} from "../eventInfo";

/** What the controller needs from its host */
export interface EventDataHost extends ReactiveControllerHost, HTMLElement
{
	value : EventRecord | null;

	egw() : any;
}

export class EventDataController implements ReactiveController
{
	private host : EventDataHost;
	private changed : (record : EventRecord | null) => void;
	/** The uid registered for, "" when none */
	private registered = "";
	/** Registering: the cache calls back at once with what it has, which is not a change */
	private registering = false;

	/**
	 * @param host
	 * @param changed called with the new record (null when it was deleted) when the cache entry changes
	 */
	constructor(host : EventDataHost, changed : (record : EventRecord | null) => void)
	{
		this.host = host;
		this.changed = changed;
		host.addController(this);
	}

	/** The uid the host is registered for, "" when none */
	get uid() : string
	{
		return this.registered;
	}

	hostConnected()
	{
		this.sync();
	}

	hostDisconnected()
	{
		this.unregister();
	}

	/**
	 * Register for the host's current value, after it was connected or its value changed
	 */
	sync()
	{
		const row_id = this.host.value?.row_id;
		const uid = this.host.isConnected && row_id ? EVENT_UID_PREFIX + row_id : "";
		if(uid === this.registered)
		{
			return;
		}
		this.unregister();
		if(!uid)
		{
			return;
		}
		const egw = this.host.egw();
		if(!egw.dataHasUID(uid))
		{
			egw.dataStoreUID(uid, this.host.value);
		}
		this.registered = uid;
		this.registering = true;
		try
		{
			egw.dataRegisterUID(uid, this.callback, this);
		}
		finally
		{
			this.registering = false;
		}
	}

	private unregister()
	{
		if(this.registered)
		{
			this.host.egw().dataUnregisterUID(this.registered, this.callback, this);
			this.registered = "";
		}
	}

	/**
	 * The cache entry was stored.  Registering calls this at once with what the cache has: that is
	 * not a change, the host keeps the value its parent gave it (which may be a copy with changes
	 * of the parent's own).  Every later call is: the record may be the same object, changed.
	 */
	private callback(record : EventRecord | null)
	{
		if(!this.registering)
		{
			this.changed(record);
		}
	}
}
