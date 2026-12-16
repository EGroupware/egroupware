import {Et2Widget} from "./Et2Widget";
import type {IegwAppLocal} from "../../jsapi/egw_global";
import {CSSResultGroup, LitElement} from "lit";

export interface ICachedQueueMixin
{
	cachedQueue(parameters : any) : Promise<any>;

	getCacheKey(parameters : any) : string;
}

export type CachedQueueData = {
	owner : typeof CachedQueueMixin;
	parameters : any;
	cacheKey : string; // Stringified parameters for matching
	resolve : (value : any) => void;
	// The promise resolve() settles.  A later request for the same cacheKey, while this one is
	// still in flight, waits on this rather than queueing a second server request.
	promise? : Promise<any>;
}

type Constructor<T = LitElement> = (new (...args : any[]) => T) & { styles? : CSSResultGroup };

/**
 * CachedQueueMixin allows a widget to request something from the server and the response be cached for future calls
 *
 * To implement, the widget class needs to set searchUrl.  Each instance then calls queueCache()
 * with the specific parameters to be sent to searchUrl.  These parameters are used to cache the results, so next time
 * an instance of the widget calls queueCache() with the same parameters, the same response is returned immediately
 * with no server call.
 *
 * ```ts
 * export class MyWidget extends CachedQueueMixin(...) {
 *     protected static searchUrl = "\\EGroupware\\Api\\Etemplate\\Widget\\MyWidget::ajax_check";
 *     constructor() {
 *         ...
 *     }
 *
 *     set something(new_something) {
 *     	   // Do cleanup and validation of new_something ...
 *     	   // Call cachedQueue for data:
 *         this.cachedQueue({something: new_something}).then((cachedData) => {
 *         		// Do what is needed with the cachedData ...
 *         });
 *     }
 * }
 * ```
 *
 * searchUrl should expect an array of parameters, and return the result indexed by the JSON
 * stringification of the parameters:
 *
 * ```php
 * public function ajax_check(array $parameterList) : array
 * {
 * 	$result = [];
 * 	foreach($parameterList as $parameters)
 * 	{
 * 		...
 * 		$result[json_encode($parameters)] = doCheck($parameters) ?? false;
 * 	}
 *
 * 	Response::get()->data($result);
 * }
 * ```
 *
 * @param {T} superClass
 * @returns {Constructor<CachedQueueMixinClass> & T}
 * @constructor
 */
export const CachedQueueMixin = <T extends Constructor<typeof Et2Widget & {
	egw() : IegwAppLocal
} & LitElement>>(superClass : T) =>
{
	class CachedQueueMixinClass extends superClass
	{
		protected static widgetCacheKey : string = "";
		protected static searchUrl : string = "";

		/**
		 * How long (ms) a cached answer stays good before we ask the server again.
		 *
		 * sessionStorage outlives a lot more than the tab - browsers restore it on session restore
		 * (re-open closed tab, "continue where you left off", crash recovery).  Expiring entries is
		 * what lets a change made on the server - an avatar uploaded or deleted, an ACL granted -
		 * reach every open tab and every user without anyone having to know this cache exists.
		 */
		protected static cacheTTL : number = 7 * 24 * 60 * 60 * 1000;    // 1 week

		private static _queues : Map<string, CachedQueueData[]> = new Map();
		private static _queue_timeouts : Map<string, ReturnType<typeof setTimeout>> = new Map();
		private static _queue_timeout_delay : number = 100;
		private static _queue_timeout_max : number = 1000;

		constructor(...args : any[])
		{
			super(...args);

			// Automatically set widgetCacheKey based on widget name
			if(!this.staticThis.widgetCacheKey)
			{
				this.staticThis.widgetCacheKey = this.constructor.name;
			}
		}

		async cachedQueue(parameters : any)
		{
			if(!this.staticThis.widgetCacheKey)
			{
				throw new Error("CachedQueueMixin: widget widgetCacheKey not set");
			}
			if(!this.staticThis.searchUrl)
			{
				throw new Error("CachedQueueMixin: widget searchUrl not set");
			}

			const cacheKey = this.getCacheKey(parameters);
			if(!cacheKey || cacheKey.trim() == "")
			{
				throw new Error("CachedQueueMixin: widget cacheKey() is missing or invalid");
			}
			const cache = this.getFromCache(cacheKey);

			// Already have the data cached, return it
			if(typeof cache !== "undefined" && cache !== null)
			{
				return Promise.resolve(cache);
			}
			// Check for pending request
			if(CachedQueueMixinClass._queues.has(this.staticThis.widgetCacheKey))
			{
				const pending = CachedQueueMixinClass._queues.get(this.staticThis.widgetCacheKey)?.find((item) =>
				{
					return item.cacheKey == cacheKey;
				});
				if(pending)
				{
					// Wait on the in-flight request's own promise, so this caller gets exactly the
					// answer the server sends for that key.  NOT `new Promise(pending.resolve)`:
					// the Promise constructor runs its executor immediately, so that resolved the
					// *first* caller's promise with this caller's resolve function - a truthy value
					// regardless of what the server later answered - and left this caller's own
					// promise unsettled forever.
					return pending.promise;
				}
			}

			// Add to the queue and fire when ready
			let queued : CachedQueueData;
			const queuedPromise = new Promise((resolve) =>
			{
				// Add to the queue
				if(!CachedQueueMixinClass._queues.has(this.staticThis.widgetCacheKey))
				{
					CachedQueueMixinClass._queues.set(this.staticThis.widgetCacheKey, []);
				}
				queued = {
					owner: this,
					parameters: parameters,
					cacheKey: this.getCacheKey(parameters),
					resolve: resolve
				};
				CachedQueueMixinClass._queues.get(this.staticThis.widgetCacheKey).push(queued);

				// Start the queue if it's not already running
				if(!CachedQueueMixinClass._queue_timeouts[this.staticThis.widgetCacheKey])
				{
					CachedQueueMixinClass._queue_timeouts[this.staticThis.widgetCacheKey] = setTimeout(() => {CachedQueueMixinClass._sendQueue(this.staticThis.widgetCacheKey)}, CachedQueueMixinClass._queue_timeout_delay);
					// Force queue processing after max timeout
					setTimeout(() =>
					{
						if(CachedQueueMixinClass._queues.get(this.staticThis.widgetCacheKey)?.length > 0)
						{
							CachedQueueMixinClass._sendQueue(this.staticThis.widgetCacheKey);
						}
					}, CachedQueueMixinClass._queue_timeout_max);
				}
			});
			// The executor above ran synchronously, so the queue entry exists by now.
			queued.promise = queuedPromise;
			return queuedPromise;
		}

		// Helper method to access static members
		protected get staticThis() : typeof CachedQueueMixinClass
		{
			return this.constructor as typeof CachedQueueMixinClass;
		}

		// Get a string key for indexing into the cache for this widget class
		private getCacheStorageKey(cacheKey : string) : string
		{
			// cacheKey not actually used at the widget level right now
			return `api-${this.staticThis.widgetCacheKey}`;
		}

		// Get a string key for this particular widget's queuedCache() call
		private getCacheKey(parameters : any) : string
		{
			return JSON.stringify(parameters);
		}

		/**
		 * Get cached data, or undefined if we have nothing currently valid for this cacheKey
		 *
		 * Anything unusable is dropped and reported as a miss, so it gets asked again and rewritten.
		 */
		private getFromCache(cacheKey : string) : any
		{
			const storageKey = this.getCacheStorageKey(cacheKey);
			const cached = this.egw().getSessionItem(storageKey, cacheKey);
			if(!cached)
			{
				return undefined;
			}

			let entry;
			try
			{
				entry = JSON.parse(cached);
			}
			catch(e)
			{
				this.egw().removeSessionItem(storageKey, cacheKey);
				return undefined;
			}

			// Only a {value, expires} wrapper can be judged for freshness, so nothing else is trusted.
			// Means a cached value may not itself be an object with a numeric `expires`, or it would
			// be mistaken for the wrapper.
			if(entry === null || typeof entry !== "object" || typeof entry.expires !== "number")
			{
				this.egw().removeSessionItem(storageKey, cacheKey);
				return undefined;
			}

			if(entry.expires <= Date.now())
			{
				this.egw().removeSessionItem(storageKey, cacheKey);
				return undefined;
			}

			return entry.value;
		}

		// Set cached data, stamped with when it stops being trusted
		private setToCache(cacheKey : string, data : any) : void
		{
			const storageKey = this.getCacheStorageKey(cacheKey);

			// Here is where we actually hold on to the data.
			// If we want to change how long / where the data is held, this (& get...) is the place to change
			this.egw().setSessionItem(storageKey, cacheKey, JSON.stringify({
				value: data,
				expires: Date.now() + this.staticThis.cacheTTL
			}));
		}

		/**
		 * Send a request for the accumulated data in a particular widget queue, then pass it back to the individual
		 * widgets and cache it for next time.
		 *
		 * @param {string} widgetCacheKey
		 * @returns {Promise<any>}
		 * @private
		 */
		private static async _sendQueue(widgetCacheKey : string)
		{
			const queue = CachedQueueMixinClass._queues.get(widgetCacheKey) ?? [];

			// Clear the timeout
			if(CachedQueueMixinClass._queue_timeouts[widgetCacheKey])
			{
				clearTimeout(CachedQueueMixinClass._queue_timeouts[widgetCacheKey]);
				CachedQueueMixinClass._queue_timeouts[widgetCacheKey] = null;
			}

			// Nothing to do
			if(queue.length == 0)
			{
				return;
			}
			const first = queue[0];
			const widget = <CachedQueueMixinClass>first.owner;

			// What this request is for.  Widgets that queue while it is in flight are not part of it,
			// and are left for the next one.
			const sent = [...queue];

			// Get all parameters and remove duplicates (though there shouldn't be any)
			const uniqueParams = Array.from(new Set(sent.map(item => item.cacheKey)))
				.map(item => JSON.parse(item));
			if(uniqueParams.length !== sent.length)
			{
				// Should not be here, figure out how we got a duplicate in the queue
				console.warn("Duplicate request in the queue", sent);
			}

			// Send the request
			let data : any;
			try
			{
				data = await widget.egw().request(widget.staticThis.searchUrl, [uniqueParams]);
			}
			catch(e)
			{
				// Handled like no answer, below
			}
			if(data === null || typeof data !== "object")
			{
				data = {};
			}

			// Map results back to the queued items
			for(const item of sent)
			{
				const widgetData = data[item.cacheKey];

				// Every item leaves the queue, answered or not.  One the server gave no answer for (the
				// request failed, or the server keyed it differently) used to stop the loop here and
				// stay queued - holding its widget, and asked for again with every later request.
				const index = queue.indexOf(item);
				if(index !== -1)
				{
					queue.splice(index, 1);
				}

				if(typeof widgetData === "undefined")
				{
					// Don't cache a non-answer, so a later widget asks again
					item.resolve(undefined);
					continue;
				}

				// Cache it
				widget.setToCache(item.cacheKey, widgetData);

				// Resolve the promise for this request
				item.resolve(widgetData);
			}

			return data;
		}
	}

	return CachedQueueMixinClass as unknown as Constructor<CachedQueueMixinClass> & T;
}