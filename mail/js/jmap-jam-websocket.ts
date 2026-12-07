/**
 * jmap-jam extension - JMAP over WebSocket (RFC 8887) transport
 *
 * JamWebSocketClient extends jmap-jam's JamClient with a persistent WebSocket transport,
 * transparently used instead of plain HTTP requests whenever the server advertises support
 * (the session's "urn:ietf:params:jmap:websocket" capability) - falls back to jmap-jam's normal
 * fetch()-based HTTP transport otherwise, or while (re)connecting. node_modules/jmap-jam itself is
 * untouched by this file, so it could plausibly be upstreamed later.
 *
 * jmap-jam's request()/requestMany() call the global fetch() directly with no injectable transport
 * seam, and the small amount of glue logic they run before that (capability inference,
 * per-invocation error handling, and for requestMany() the Proxy-based draft/result-reference
 * builder) lives in modules jmap-jam doesn't re-export from its public entry point - so both methods
 * are fully overridden below, reimplementing that glue rather than reusing jmap-jam's own
 * (inaccessible) copies. See doc/ai/projects/mail-jmap-jam-websocket.md for the design rationale.
 *
 * onPush() additionally exposes RFC 8887's WebSocket-native push channel (WebSocketPushEnable/
 * WebSocketPushDisable/StateChange) - purely additive and forward-looking, unrelated to and not a
 * replacement for EGroupware's existing server-side JMAP push (ProfileHandler::jmapBootstrap()'s
 * direct Api\Mail\Imap\PushIface::enablePush() call, api/jmapPush.php, the Dovecot mailbox-metadata
 * push-token mechanism), which this file doesn't touch. There is no HTTP-transport equivalent of
 * onPush() - jmap-jam's own connectEventSource() is the unrelated, unaffected way to get push over
 * HTTP.
 *
 * A periodic Core/echo heartbeat (heartbeatIntervalMs/heartbeatTimeoutMs on JamWebSocketClientConfig)
 * detects a connection a proxy or NAT device silently dropped without ever sending a close frame -
 * readyState alone can't tell the difference from a genuinely idle-but-alive connection, since the
 * browser was never told. A timed-out heartbeat force-closes the socket, handing off to the normal
 * reconnect-backoff in #handleClose().
 *
 * Wired into MailJmap/mail-app - see that doc for the full design rationale and phasing.
 *
 * @link: https://www.egroupware.org
 * @author EGroupware GmbH [info@egroupware.org]
 * @copyright (c) 2026 by EGroupware GmbH <info-AT-egroupware.org>
 * @package mail
 * @license https://opensource.org/licenses/gpl-license.php GPL - GNU General Public License
 */

import JamClient from "jmap-jam";
import type {
	ClientConfig,
	GetArgs,
	GetResponseData,
	LocalInvocation,
	Meta,
	Methods,
	Requests,
	RequestOptions
} from "jmap-jam";

// jmap-jam re-exports its own public types from "jmap-jam" (see imports above), but not the two
// small RFC 8620 shapes below - and "jmap-rfc-types" (the package they actually come from) ships
// .ts sources with no compiled .d.ts, which this repo's tsconfig (moduleResolution: "node") can't
// resolve at all (confirmed: the same failure already exists for jmap-jam's own .d.ts, which
// references "jmap-rfc-types" internally - pre-existing, unrelated to this file). Declared locally
// instead of importing them.

/** [RFC 8620 §3.2] */
type Invocation<T = unknown> = [name : string, argsOrResponse : T, methodCallId : string];

/** [RFC 8620 §3.6.1] */
type ProblemDetails =
{
	type : string;
	status? : number;
	detail? : string;
	instance? : string;
	methodCallId? : string;
	limit? : string;
};

const WEBSOCKET_CAPABILITY = "urn:ietf:params:jmap:websocket";

// Capped exponential reconnect backoff (ms) - once the list is exhausted, #handleClose() keeps
// retrying forever at the last (3min) delay rather than giving up, so a Stalwart outage that
// outlasts the full ramp still self-heals without any user action or page reload (found live via
// ticket #127461: "we do not recover automatically"). The 3min cap is deliberately well short of
// MailJmap's own hourly token-refresh cadence (which replaces the client outright, resetting this
// to a fresh attempt anyway) while still being gentle enough not to burn a backgrounded mobile
// tab's battery polling a server that's genuinely down for a while. A fresh successful connection
// resets the counter, so a later transient blip gets the full ramp again, not the 3min floor.
// MailJmap's own 'online' listener (see its onOnline()) additionally forces an immediate retry via
// retryNow() the moment the browser signals connectivity may have changed, rather than always
// waiting out whichever delay is currently scheduled - but that signal only ever reflects the
// local network interface, never whether the actual JMAP endpoint is reachable (ticket #127461's
// own trigger - a DNS server that just never answered - would never have fired it), so this
// backoff loop remains the real guarantee of eventual recovery, not just a latency optimization.
const RECONNECT_DELAYS_MS = [1000, 5000, 15000, 30000, 60000, 120000, 180000];

// Bounds ONLY the initial session/capability fetch (this client's constructor, below) - a real
// connectivity check: is the server reachable at all, and does it advertise the WebSocket
// capability worth attempting? An unreachable or silently-blackholing host would otherwise leave
// that check waiting on the browser's own connection default (commonly 60-120s+, OS/browser-
// dependent) - found live 2026-08-26 alongside the matching server-side connect-timeout fix
// (Mail\Jmap::CONNECT_TIMEOUT).
//
// Deliberately NOT applied to request()/requestMany()'s HTTP-transport path (see their own
// docblocks) - a per-request timeout there doesn't make sense: it can't cancel the underlying
// fetch() anyway (no AbortController plumbed through jmap-jam), so it only produces a false-alarm
// error for a request that's still legitimately working, never actually bounds server-side
// processing time. Found live 2026-08-27: a plain-IMAP/shim account's Email/set (move-to-trash)
// legitimately takes several real seconds of backend IMAP work (login + STORE/COPY/EXPUNGE, no
// WebSocket to amortize it - see JmapShim's imapServer(), mail/src/JmapShim.php) - a client-side
// request timeout there was just papering over that with a confusing, non-actionable error
// (ralf, 2026-08-27: "request timeouts make no sense, apart from checking WS connectivity -
// server-side connect timeout is a different story"). If a request is genuinely never going to
// come back, that's the browser's own network stack's problem to eventually surface, not
// something to race against here.
const HTTP_TIMEOUT_MS = 10000;

/** Race `promise` against a timeout - see HTTP_TIMEOUT_MS's docblock for why this exists and its limits. */
function withTimeout<T>(promise : Promise<T>, message : string, timeoutMs : number = HTTP_TIMEOUT_MS) : Promise<T>
{
	// Cleared once `promise` itself settles (the common case) - left running otherwise, this
	// timer - and whatever it closes over via `reject`/`message` - sits live for up to
	// `timeoutMs` after it can no longer affect anything, for every call.
	let timer : number;
	return Promise.race([
		promise.finally(() => window.clearTimeout(timer)),
		new Promise<T>((_resolve, reject) =>
			timer = window.setTimeout(() => reject(new Error(message)), timeoutMs)),
	]);
}

type WebSocketRequestFrame =
{
	"@type" : "Request";
	id : string;
	using : string[];
	methodCalls : Invocation[];
	createdIds? : Record<string, string>;
};

type WebSocketResponseFrame =
{
	"@type" : "Response";
	requestId? : string;
	methodResponses : Invocation[];
	sessionState : string;
	createdIds? : Record<string, string>;
};

type WebSocketRequestErrorFrame = ProblemDetails &
{
	"@type" : "RequestError";
	requestId? : string;
};

type WebSocketPushEnableFrame =
{
	"@type" : "WebSocketPushEnable";
	dataTypes : string[] | null;
	pushState? : string;
};

type WebSocketPushDisableFrame =
{
	"@type" : "WebSocketPushDisable";
};

type WebSocketStateChangeFrame =
{
	"@type" : "StateChange";
	changed : Record<string, Record<string, string>>;
	pushState? : string;
};

/** Payload handed to onPush() callbacks - the RFC 8887 StateChange frame, minus its transport-only "@type". */
export type StateChange =
{
	changed : Record<string, Record<string, string>>;
	pushState? : string;
};

type PendingEntry =
{
	resolve : (frame : WebSocketResponseFrame) => void;
	reject : (error : ProblemDetails | Error) => void;
};

/**
 * #handleClose() rejects every still-pending request with one of these - a dedicated class (rather
 * than a plain Error, matched by message string) so #requestManyOverWebSocket()'s optional
 * retry-over-HTTP fallback (see RetryableRequestOptions) can reliably tell "the connection died
 * before any answer came back" apart from a genuine RequestError the server did send (ProblemDetails,
 * rejected separately in #handleMessage() - never safe/useful to retry, it's a real answer).
 */
export class WebSocketClosedBeforeResponseError extends Error {}

/**
 * requestMany()'s options, plus an opt-in escape hatch from the "never silently retry a lost
 * response" safety rule in #handleClose()'s own docblock. That rule exists because a lost response
 * for a non-idempotent call (Email/set create, EmailSubmission/set, ...) can't be safely assumed not
 * to have reached the server - but a read-only query has no such risk, and found live 2026-10-02
 * (ralf): a large-mailbox Email/query taking 20-28s can race the heartbeat (heartbeatIntervalMs
 * ticks on a fixed schedule from connection-open, NOT reset by an in-flight request - see
 * #startHeartbeat()) into force-closing an otherwise-healthy, still-working connection. Set only at
 * call sites that are genuinely idempotent (MailJmap.getRows()'s own listing fetch, not any
 * create/update/destroy) - retries once over plain HTTP, the same transport already used whenever
 * the socket isn't open.
 */
export interface RetryableRequestOptions extends RequestOptions
{
	retryIdempotentOnClose? : boolean;
	/**
	 * Keys of calls in the batch whose failure must not fail the batch: an "error" answer to one
	 * of them is left out of the result (its key stays undefined), instead of rejecting everything.
	 * For calls riding along with the one that matters, eg. MailJmap.counterBatch() fetching the
	 * changed unread counters together with an Email/set - which must never be reported as failed,
	 * just because the counters could not be read.
	 *
	 * WebSocket transport only: the inherited HTTP requestMany() knows nothing about it, and still
	 * rejects for any error. Only add optional calls while `transport` is "websocket".
	 */
	optionalCalls?: string[];
}

export type JamWebSocketClientConfig = ClientConfig &
{
	/**
	 * Override the wss:// URL used for the WebSocket transport - normally discovered from the
	 * session's "urn:ietf:params:jmap:websocket" capability. Mainly a seam for a future non-Stalwart
	 * (e.g. local IMAP shim) WebSocket endpoint - not otherwise used yet.
	 */
	webSocketUrl? : string;
	/**
	 * Overrides HTTP_TIMEOUT_MS's module-level default for this client's initial session/
	 * capability fetch (see that constant's docblock) - not used anywhere else.
	 */
	httpTimeoutMs? : number;
	/**
	 * dataTypes sent with WebSocketPushEnable once at least one onPush() callback is registered -
	 * "*" (the default) for every JMAP data type, or an explicit list of type names (e.g.
	 * ["Email", "Mailbox"]) to narrow it. Has no effect if onPush() is never called.
	 */
	pushDataTypes? : "*" | string[];
	/**
	 * Optional transform applied to the wss:// URL (whether discovered from the session capability
	 * or given via webSocketUrl above) immediately before every connect/reconnect attempt.
	 * Deliberately generic - RFC 8887 assumes the WebSocket handshake is authenticated the same way
	 * as any other HTTP request (a header), but browsers cannot set custom headers on a WebSocket
	 * handshake, so a real deployment typically needs *some* out-of-band way to carry credentials
	 * (e.g. a token appended as a query parameter, converted back into a header by a reverse proxy).
	 * This file has no opinion on which convention a given server/proxy expects - that's entirely up
	 * to the caller.
	 */
	transformWebSocketUrl? : (url : string) => string;
	/**
	 * How often (ms) to probe an otherwise-idle WebSocket with a Core/echo call - detects a connection
	 * a proxy or NAT device has silently dropped without ever sending a "close" frame, which otherwise
	 * leaves readyState reporting OPEN forever (the browser was never told). A tick is skipped whenever
	 * some other frame arrived more recently than this interval, so a busy connection never gets
	 * redundant traffic. Core/echo is part of the mandatory JMAP Core capability (RFC 8620 §3.3) - every
	 * compliant server, Stalwart included, already has to answer it, so this needs no server-side
	 * support beyond ordinary JMAP compliance. Set to 0 to disable heartbeating entirely. Default: 30000.
	 */
	heartbeatIntervalMs? : number;
	/**
	 * How long (ms) to wait for a heartbeat's Core/echo response before treating the connection as dead
	 * and forcibly closing it - #handleClose()'s normal reconnect-backoff then takes over exactly as it
	 * would for a real close/error. Default: 10000.
	 */
	heartbeatTimeoutMs? : number;
};

/**
 * Reimplementation of jmap-jam's own (unexported) capabilities.ts::getCapabilitiesForMethodCalls() -
 * see this file's docblock for why it can't just be imported.
 */
function getCapabilitiesForMethodCalls(availableCapabilities : ReadonlyMap<string, string>, methodNames : Iterable<string>) : Set<string>
{
	const capabilities = new Set<string>(["urn:ietf:params:jmap:core"]);
	for (const method of methodNames)
	{
		const entity = /^(\w+)\//u.exec(method)?.[1];
		const capability = entity && availableCapabilities.get(entity);
		if (capability)
		{
			capabilities.add(capability);
		}
	}
	return capabilities;
}

/** Reimplementation of jmap-jam's own (unexported) helpers.ts::getErrorFromInvocation(). */
function getErrorFromInvocation(invocation : Invocation) : ProblemDetails | null
{
	return invocation[0] === "error" ? (invocation[1] as ProblemDetails) : null;
}

// --- requestMany() draft/result-reference support ------------------------------------------------
//
// Reimplementation of jmap-jam's own (unexported) request-drafts.ts - a caller passes a function
// building one InvocationDraft-equivalent ("Draft" here) per named method call via a Proxy-based
// {entity}.{operation}(args) DSL, optionally chaining .$ref(path) off an earlier call's Draft to
// produce a JMAP result reference (RFC 8620 §3.7) instead of a literal value. See this file's
// docblock for why this can't just be imported from jmap-jam.
//
// Typing note: jmap-jam's real DraftsProxy/InvocationDraft precisely infer each call's argument and
// response types (via helper types WithRefValues/WithoutRefValues, also unexported) - reproducing
// that here would mean rederiving a fair amount of type machinery for a mail-app integration that
// doesn't exist yet (Phase 4). DraftsProxy below keeps the useful part (entity/operation name
// autocomplete, via the public Requests type) but leaves arguments and results loosely typed rather
// than silently claiming a precision this file doesn't actually verify.

const REF = Symbol("JamWebSocketClient result reference");

type DraftInvocation = [method : string, args : Record<string, unknown>];

type RefValue = {[REF] : {path : string; invocation : DraftInvocation}};

function isRefValue(value : unknown) : value is RefValue
{
	return typeof value === "object" && value !== null && REF in (value as object);
}

class Draft
{
	#invocation : DraftInvocation;

	constructor(invocation : DraftInvocation)
	{
		this.#invocation = invocation;
	}

	get invocation() : DraftInvocation
	{
		return this.#invocation;
	}

	/** Reference this call's result as an argument to a later call in the same requestMany() batch. */
	$ref(path : string) : RefValue
	{
		return {[REF] : {path, invocation : this.#invocation}};
	}
}

/**
 * What a draftsFn callback sees for each {entity}.{operation}(args) call - deliberately just the
 * public $ref() surface (a plain structural type, not the Draft class itself), so this type doesn't
 * collide with jmap-jam's own same-shaped-but-differently-branded InvocationDraft class when
 * TypeScript checks that this override is compatible with JamClient.requestMany().
 */
export type DraftHandle = {$ref : (path : string) => unknown};

export type DraftsProxy = {
	[Entity in keyof Requests as Entity extends `${infer EntityName}/${string}` ? EntityName : never] : {
		[Method in Entity as Method extends `${string}/${infer MethodName}` ? MethodName : never] :
			(args : Record<string, unknown>) => DraftHandle;
	};
};

function createDraftsProxy() : DraftsProxy
{
	return new Proxy({} as DraftsProxy, {
		get : (_, entity : string) => new Proxy({}, {
			get : (__, operation : string) => (args : Record<string, unknown>) => new Draft([`${entity}/${operation}`, args])
		})
	});
}

/**
 * Reimplementation of jmap-jam's own (unexported) request-drafts.ts::buildRequestsFromDrafts()/
 * InvocationDraft.createInvocationsFromDrafts() - turns the caller's draftsFn into concrete
 * JMAP Invocations, resolving each $ref() into a RFC 8620 §3.7 ResultReference. A ref can only
 * resolve to a call declared *earlier* in the same drafts object - the same restriction jmap-jam's
 * own implementation has (and the only order JMAP result references are meaningful in).
 */
function buildRequestsFromDrafts(draftsFn : (proxy : DraftsProxy) => Record<string, DraftHandle>) : {methodCalls : Invocation[]; methodNames : Set<string>}
{
	// createDraftsProxy() only ever hands out real Draft instances - DraftHandle is a narrower public
	// view of the same objects, see its docblock above.
	const drafts = draftsFn(createDraftsProxy()) as Record<string, Draft>;

	const methodNames = new Set<string>();
	const invocationToId = new Map<DraftInvocation, string>();

	const methodCalls : Invocation[] = Object.entries(drafts).map(([id, draft]) =>
	{
		const [method, inputArgs] = draft.invocation;
		invocationToId.set(draft.invocation, id);
		methodNames.add(method);

		const args = Object.fromEntries(Object.entries(inputArgs).map(([key, value]) =>
		{
			if (isRefValue(value))
			{
				const {invocation, path} = value[REF];
				return [`#${key}`, {name : invocation[0], resultOf : invocationToId.get(invocation), path}];
			}
			return [key, value];
		}));

		return [method, args, id] as Invocation;
	});

	return {methodCalls, methodNames};
}

export class JamWebSocketClient<Config extends JamWebSocketClientConfig = JamWebSocketClientConfig> extends JamClient<Config>
{
	#webSocketUrl : string | undefined;
	#pushDataTypes : "*" | string[];
	#transformWebSocketUrl : ((url : string) => string) | undefined;
	#heartbeatIntervalMs : number;
	#heartbeatTimeoutMs : number;
	#httpTimeoutMs : number;
	#heartbeatTimer : number | undefined;
	#lastActivity = 0;
	#socket : WebSocket | null = null;
	#connecting : Promise<void> | null = null;
	#pending = new Map<string, PendingEntry>();
	#nextId = 1;
	#reconnectAttempt = 0;
	#reconnectTimer : number | undefined;
	#closedByUs = false;
	#pushCallbacks = new Set<(change : StateChange) => void>();
	#pushEnabled = false;
	#lastPushState : string | undefined;
	// General concurrency gate (RFC 8620 §2's maxConcurrentRequests, see #acquireRequestSlot()'s
	// own docblock) - how many WebSocket requests are currently awaiting a response, and anyone
	// queued waiting for a free slot once that count is already at the session's own advertised
	// limit.
	#inFlightRequests = 0;
	#requestWaiters : (() => void)[] = [];
	// Bound once as an instance field (not a #private method) so close() can removeEventListener()
	// with the exact same reference addEventListener() used.
	#onVisibilityChange = () : void =>
	{
		// #sendHeartbeat() already no-ops if there's been recent activity, or if not currently
		// connected; the explicit #heartbeatIntervalMs check here mirrors #startHeartbeat()'s own,
		// so "0 = disable heartbeating entirely" (see that config option's own docblock) is honored
		// here too, not just for the interval timer.
		if (this.#heartbeatIntervalMs && typeof document !== "undefined" && document.visibilityState === "visible")
		{
			this.#sendHeartbeat();
		}
	};

	constructor(config : Config)
	{
		super(config);
		this.#webSocketUrl = config.webSocketUrl;
		this.#pushDataTypes = config.pushDataTypes ?? "*";
		this.#transformWebSocketUrl = config.transformWebSocketUrl;
		this.#heartbeatIntervalMs = config.heartbeatIntervalMs ?? 30000;
		this.#heartbeatTimeoutMs = config.heartbeatTimeoutMs ?? 10000;
		this.#httpTimeoutMs = config.httpTimeoutMs ?? HTTP_TIMEOUT_MS;
		// A backgrounded tab's setInterval (#startHeartbeat()) can be throttled or fully frozen by
		// the browser (Chrome's Page Lifecycle tab-freezing in particular) for as long as the tab
		// stays hidden, so a connection a proxy/NAT silently dropped during that time never gets
		// probed/force-closed until the interval timer eventually resumes - which may be a very
		// long time, or (if the tab gets discarded/reloaded instead of just frozen) never. Found
		// live 2026-12-07 (ticket #128931, TEGW/eurogymnasium.egroupware.de): a Send from a compose
		// popup silently hung forever (no network activity at all, #acquireRequestSlot() stuck)
		// against a zombied connection on a long-backgrounded main-window tab - only a full page
		// reload (a fresh socket) recovered it. Probing immediately on visibilitychange, rather than
		// only waiting for the next (possibly starved) interval tick, catches exactly this case as
		// soon as the tab is looked at again - heartbeatTimeoutMs still bounds how long that probe
		// itself is allowed to take before #handleClose()'s reconnect-backoff takes over.
		if (typeof document !== "undefined")
		{
			document.addEventListener("visibilitychange", this.#onVisibilityChange);
		}

		// JamClient's own constructor already kicked off the real fetch() (no injectable seam to
		// bound it beforehand) - replacing `this.session` here means every LATER reader (this
		// class' own use below, and every external `await client.session`/getQuota()/
		// resolveAclCapable() etc. in mail/js/jmap.ts) gets the timeout-bounded version; see
		// HTTP_TIMEOUT_MS's docblock for why the underlying fetch() itself can't be cancelled
		this.session = withTimeout(this.session, "JamWebSocketClient: session fetch timed out", this.#httpTimeoutMs);
		this.session.then((session) =>
		{
			const capabilities = session.capabilities as Record<string, unknown>;
			if (this.#webSocketUrl || capabilities?.[WEBSOCKET_CAPABILITY])
			{
				this.#connect();
			}
		}).catch(() =>
		{
			// nothing to do - just avoid an unhandled-rejection console warning for the (now
			// timeout-bounded) common "server unreachable" case; every real caller of
			// `client.session` awaits/catches it themselves
		});
	}

	/**
	 * "websocket" once a connection is open and usable, "http" otherwise (not yet connected,
	 * unsupported, or lost and not yet reconnected) - for observability/debugging only; request()
	 * itself checks readiness the same way before deciding which transport to use.
	 */
	get transport() : "websocket" | "http"
	{
		if (typeof WebSocket === "undefined" || !this.#socket)
		{
			return "http";
		}
		return this.#socket.readyState === WebSocket.OPEN ? "websocket" : "http";
	}

	/**
	 * Close the WebSocket transport for good (e.g. the client is being disposed of). Subsequent
	 * requests fall back to plain HTTP; does not affect the underlying HTTP session/token.
	 */
	close() : void
	{
		this.#closedByUs = true;
		window.clearTimeout(this.#reconnectTimer);
		this.#stopHeartbeat();
		if (typeof document !== "undefined")
		{
			document.removeEventListener("visibilitychange", this.#onVisibilityChange);
		}
		this.#socket?.close();
		// Defense in depth: a caller that registered via onPush() without keeping/calling its own
		// returned unsubscribe function would otherwise leave its callback (and whatever realm it
		// closes over) reachable from this client for as long as this instance itself stays
		// reachable - harmless as long as this instance is discarded too, but not guaranteed by
		// every caller.
		this.#pushCallbacks.clear();
	}

	/**
	 * Register a callback for JMAP push notifications (RFC 8887 StateChange frames), sent by the
	 * server after a WebSocketPushEnable this method sends automatically on first registration.
	 * Purely additive/forward-looking - see this file's docblock for how this relates (or rather,
	 * doesn't) to EGroupware's existing server-side JMAP push. Only ever fires while
	 * `transport === "websocket"` - there is no HTTP-transport equivalent, so a callback registered
	 * while stuck on HTTP (or before the WebSocket first connects) simply won't be called until/unless
	 * a connection is established. Returns an unsubscribe function; once the last callback
	 * unsubscribes, a WebSocketPushDisable is sent.
	 */
	onPush(callback : (change : StateChange) => void) : () => void
	{
		this.#pushCallbacks.add(callback);
		this.#sendPushEnableIfNeeded();

		return () =>
		{
			this.#pushCallbacks.delete(callback);
			if (this.#pushCallbacks.size === 0)
			{
				this.#sendPushDisable();
			}
		};
	}

	#sendPushEnableIfNeeded() : void
	{
		if (this.#pushEnabled || this.#pushCallbacks.size === 0 || this.transport !== "websocket")
		{
			return;
		}
		const frame : WebSocketPushEnableFrame =
		{
			"@type" : "WebSocketPushEnable",
			dataTypes : this.#pushDataTypes === "*" ? null : this.#pushDataTypes,
			pushState : this.#lastPushState
		};
		this.#socket!.send(JSON.stringify(frame));
		this.#pushEnabled = true;
	}

	#sendPushDisable() : void
	{
		if (!this.#pushEnabled)
		{
			return;
		}
		this.#pushEnabled = false;
		if (this.transport === "websocket")
		{
			const frame : WebSocketPushDisableFrame = {"@type" : "WebSocketPushDisable"};
			this.#socket!.send(JSON.stringify(frame));
		}
	}

	#startHeartbeat() : void
	{
		this.#stopHeartbeat();
		if (!this.#heartbeatIntervalMs)
		{
			return;
		}
		this.#heartbeatTimer = window.setInterval(() => this.#sendHeartbeat(), this.#heartbeatIntervalMs);
	}

	#stopHeartbeat() : void
	{
		window.clearInterval(this.#heartbeatTimer);
		this.#heartbeatTimer = undefined;
	}

	/**
	 * Probes an otherwise-idle connection with a Core/echo call - see heartbeatIntervalMs's docblock
	 * for why this is needed at all (a proxy/NAT-dropped connection keeps reporting readyState OPEN
	 * forever). Skips the probe if any frame has arrived more recently than a full interval ago - a
	 * busy connection is already proven alive. Force-closes the socket if no response arrives within
	 * heartbeatTimeoutMs; #handleClose()'s normal reconnect-backoff takes it from there, same as for a
	 * real close/error.
	 */
	#sendHeartbeat() : void
	{
		if (!this.#socket || this.#socket.readyState !== WebSocket.OPEN)
		{
			return;
		}
		if (Date.now() - this.#lastActivity < this.#heartbeatIntervalMs)
		{
			return;
		}

		const id = `H${this.#nextId++}`;
		const frame : WebSocketRequestFrame =
		{
			"@type" : "Request",
			id,
			using : ["urn:ietf:params:jmap:core"],
			methodCalls : [["Core/echo", {}, "e1"]]
		};

		let answered = false;
		const timeoutTimer = window.setTimeout(() =>
		{
			if (answered)
			{
				return;
			}
			this.#pending.delete(id);
			console.warn("JamWebSocketClient: heartbeat timed out - the WebSocket looks open but isn't responding, forcing a reconnect");
			this.#socket?.close();
		}, this.#heartbeatTimeoutMs);

		// The heartbeat only cares that *some* response arrived (proof of life, recorded via
		// #lastActivity in #handleMessage() regardless of outcome) - a RequestError still means the
		// round trip works, so it's swallowed here rather than surfaced anywhere.
		this.#send(id, frame)
			.catch(() => {})
			.finally(() =>
			{
				answered = true;
				window.clearTimeout(timeoutTimer);
			});
	}

	async #connect() : Promise<void>
	{
		if (this.#connecting)
		{
			return this.#connecting;
		}
		if (typeof WebSocket === "undefined")
		{
			return;
		}

		this.#connecting = this.#attemptConnect()
			.catch((e) =>
			{
				console.error("JamWebSocketClient: failed to establish the WebSocket transport, staying on HTTP for now", e);
			})
			.finally(() =>
			{
				this.#connecting = null;
			});

		return this.#connecting;
	}

	async #attemptConnect() : Promise<void>
	{
		const session = await this.session;
		// close() can happen while this method is still awaiting the session fetch above (eg. this
		// client was just superseded by a fresh one for the same account/profile) - nothing left to
		// do, and starting a handshake now would only open a socket nothing will ever use or close
		// again (ticket #128931's own extra-connections symptom, see createClient()'s own docblock
		// in mail/js/jmap.ts for the live case this was found in).
		if (this.#closedByUs)
		{
			return;
		}
		const capability = (session.capabilities as Record<string, {url? : string}>)?.[WEBSOCKET_CAPABILITY];
		let url = this.#webSocketUrl ?? capability?.url;
		if (!url)
		{
			return;
		}
		if (this.#transformWebSocketUrl)
		{
			url = this.#transformWebSocketUrl(url);
		}

		await new Promise<void>((resolve, reject) =>
		{
			let socket : WebSocket;
			try
			{
				socket = new WebSocket(url, "jmap");
			}
			catch (e)
			{
				reject(e);
				return;
			}

			socket.addEventListener("open", () =>
			{
				// Same race as the #closedByUs check above, just later: close() landed after the
				// handshake was already under way, not before it started. Discard this socket rather
				// than adopting it - otherwise it would sit there, fully connected, referenced by
				// nothing and never closed again (ticket #128931).
				if (this.#closedByUs)
				{
					socket.close();
					resolve();
					return;
				}
				this.#socket = socket;
				this.#reconnectAttempt = 0;
				this.#lastActivity = Date.now();
				this.#startHeartbeat();
				// A fresh connection needs push re-enabling if there are still active onPush()
				// callbacks from before this (re)connect - includes #lastPushState, so the server can
				// immediately deliver anything that changed while disconnected.
				this.#sendPushEnableIfNeeded();
				resolve();
			}, {once : true});

			socket.addEventListener("message", (event : MessageEvent) => this.#handleMessage(event));
			socket.addEventListener("close", () => this.#handleClose());
			// "close" always follows "error" for a WebSocket, and #handleClose() does the actual
			// bookkeeping (including scheduling a reconnect) - this listener exists only so a failed
			// handshake rejects this promise instead of hanging until some unrelated timeout.
			socket.addEventListener("error", (event) => reject(event), {once : true});
		});
	}

	#handleMessage(event : MessageEvent) : void
	{
		let frame : {"@type" : string; requestId? : string};
		try
		{
			frame = JSON.parse(event.data);
		}
		catch (e)
		{
			console.error("JamWebSocketClient: received a non-JSON WebSocket frame", event.data, e);
			return;
		}

		// Any frame at all - including a heartbeat's own Core/echo Response - is proof of life, so a
		// still-idle connection doesn't get probed again until a full interval after this.
		this.#lastActivity = Date.now();

		if (frame["@type"] === "StateChange")
		{
			// Unsolicited (no requestId) - only ever arrives after a WebSocketPushEnable, see onPush().
			const stateChange = frame as unknown as WebSocketStateChangeFrame;
			this.#lastPushState = stateChange.pushState;
			this.#pushCallbacks.forEach((callback) => callback({changed : stateChange.changed, pushState : stateChange.pushState}));
			return;
		}

		const entry = frame.requestId ? this.#pending.get(frame.requestId) : undefined;
		if (!entry)
		{
			console.warn("JamWebSocketClient: received a WebSocket frame with no matching pending request", frame);
			return;
		}
		this.#pending.delete(frame.requestId!);

		if (frame["@type"] === "RequestError")
		{
			// Strip the transport-only fields so the rejected value matches the plain ProblemDetails
			// shape jmap-jam's HTTP path throws - callers shouldn't have to care which transport ran.
			const {"@type": _type, requestId: _requestId, ...problemDetails} = frame as WebSocketRequestErrorFrame;
			entry.reject(problemDetails);
		}
		else if (frame["@type"] === "Response")
		{
			entry.resolve(frame as unknown as WebSocketResponseFrame);
		}
		else
		{
			console.warn("JamWebSocketClient: received an unexpected WebSocket frame type", frame["@type"]);
		}
	}

	#handleClose() : void
	{
		this.#socket = null;
		this.#stopHeartbeat();
		// A new connection always starts unenabled - the "open" handler re-sends WebSocketPushEnable
		// (with #lastPushState) if there are still active onPush() callbacks once reconnected.
		this.#pushEnabled = false;

		// A lost response for a non-idempotent call (e.g. an Email/set create) can't be safely
		// assumed not to have reached the server - reject in-flight requests rather than silently
		// re-issuing them over HTTP. See doc/ai/projects/mail-jmap-jam-websocket.md, "Decisions".
		// A dedicated error class (not just this message string) lets #requestManyOverWebSocket()'s
		// opt-in retryIdempotentOnClose fallback tell this apart from a genuine server RequestError -
		// see RetryableRequestOptions' own docblock.
		const pending = Array.from(this.#pending.values());
		this.#pending.clear();
		pending.forEach((entry) => entry.reject(
			new WebSocketClosedBeforeResponseError("JamWebSocketClient: WebSocket connection closed before a response was received")
		));

		if (this.#closedByUs)
		{
			return;
		}
		// never permanently gives up (see RECONNECT_DELAYS_MS' own docblock) - once the ramp is
		// exhausted, every further attempt reuses its last (capped) delay instead
		const delay = RECONNECT_DELAYS_MS[Math.min(this.#reconnectAttempt++, RECONNECT_DELAYS_MS.length - 1)];
		this.#reconnectTimer = window.setTimeout(() => this.#connect(), delay);
	}

	/**
	 * Force an immediate reconnect attempt, resetting the exponential backoff - for a strong
	 * external signal that connectivity may have changed (MailJmap's own 'online' listener) rather
	 * than waiting out whatever delay #handleClose() last scheduled. A harmless no-op while already
	 * connected, mid-reconnect, or for an account with no WebSocket capability at all (#connect()/
	 * #attemptConnect() already short-circuit all three cases on their own).
	 */
	retryNow() : void
	{
		if (this.transport === "websocket")
		{
			return;
		}
		window.clearTimeout(this.#reconnectTimer);
		this.#reconnectAttempt = 0;
		this.#connect();
	}

	/**
	 * Sends one WebSocketRequestFrame and resolves/rejects once its matching frame arrives - shared
	 * by request() and requestMany().
	 *
	 * Also counts as activity on its own, same as #handleMessage() does for a received frame - found
	 * live 2026-10-02 (ralf): #lastActivity was previously only ever updated on receipt, so a single
	 * slow-but-healthy request (a large-mailbox Email/query, 20-28s+) looked exactly like an idle
	 * connection to #sendHeartbeat()'s periodic check, which runs on a fixed schedule from
	 * connection-open regardless of what's currently in flight (see #startHeartbeat()). Recording the
	 * send itself means a heartbeat tick landing seconds after a real request went out correctly sees
	 * the connection as recently active and skips probing it - it no longer takes a lucky phase
	 * alignment between the tick and a slow query to avoid a self-inflicted close.
	 */
	#send(id : string, frame : WebSocketRequestFrame) : Promise<WebSocketResponseFrame>
	{
		this.#lastActivity = Date.now();
		return new Promise((resolve, reject) =>
		{
			this.#pending.set(id, {resolve, reject});
			this.#socket!.send(JSON.stringify(frame));
		});
	}

	/**
	 * This session's own advertised urn:ietf:params:jmap:core maxConcurrentRequests (RFC 8620 §2) -
	 * the server's own ceiling on how many requests it will process at once from this client,
	 * independent of maxCallsInRequest (the per-REQUEST ceiling on method calls - see
	 * MailJmap.resolveHasChildren()'s own maxCallsInRequest()/chunk() handling of that one,
	 * mail/js/jmap.ts). Falls back to the same conservative default as that one if the session
	 * can't be read for any reason.
	 */
	async #maxConcurrentRequests() : Promise<number>
	{
		try
		{
			const session = await this.session;
			const max = (session as unknown as {capabilities? : Record<string, {maxConcurrentRequests? : number}>})
				.capabilities?.["urn:ietf:params:jmap:core"]?.maxConcurrentRequests;
			return typeof max === "number" && max > 0 ? max : 16;
		}
		catch (e)
		{
			return 16;
		}
	}

	/**
	 * Gate: resolves once a request may actually be sent without exceeding
	 * #maxConcurrentRequests() - queues (FIFO) if the limit is already reached, woken by
	 * #releaseRequestSlot() as earlier requests complete. General fix for the SAME underlying
	 * "server silently never answers a request past its own advertised limit" behavior
	 * maxCallsInRequest already turned out to have (found live, 2026-10-29,
	 * pole.egroupware.org) - ralf: a single caller that respects maxCallsInRequest (like
	 * resolveHasChildren()'s own chunking) can still collectively send more CONCURRENT requests
	 * than the server allows once overall traffic is high enough or the server is slow enough to
	 * answer (more requests pile up "in flight" at once) - this isn't specific to one call site,
	 * so it belongs here, in the shared transport, rather than in every individual caller.
	 *
	 * Deliberately only gates the WebSocket transport (#requestOverWebSocket()/
	 * #requestManyOverWebSocket() below, both already-proven-safe true #-private async methods
	 * that never call super) - NOT request()/requestMany() themselves, which must never become
	 * async or reference a # token from inside an async body (see request()'s own docblock for
	 * the two already-debugged Babel miscompilation bugs that constraint exists to avoid). The
	 * HTTP-transport branch (used only when the WebSocket isn't open, or for
	 * RetryableRequestOptions' one-off idempotent retry) is comparatively low-volume fallback
	 * traffic, not the sustained-high-throughput path this is meant to protect.
	 */
	async #acquireRequestSlot() : Promise<void>
	{
		const max = await this.#maxConcurrentRequests();
		if (this.#inFlightRequests < max)
		{
			this.#inFlightRequests++;
			return;
		}
		await new Promise<void>((resolve) => this.#requestWaiters.push(resolve));
		this.#inFlightRequests++;
	}

	/** Releases a slot acquired via #acquireRequestSlot() - must be called exactly once per successful acquire, success or failure, or the gate permanently under-counts capacity. */
	#releaseRequestSlot() : void
	{
		this.#inFlightRequests--;
		this.#requestWaiters.shift()?.();
	}

	/**
	 * Send a JMAP request containing a single method call - transparent drop-in replacement for
	 * JamClient.request(): uses the WebSocket transport when it's currently open, otherwise falls
	 * straight back to the inherited HTTP implementation. Never falls back mid-flight (a request
	 * already sent over the WebSocket is never silently retried over HTTP) - see #handleClose().
	 *
	 * No request timeout on the HTTP-transport branch - see HTTP_TIMEOUT_MS's docblock for why
	 * (2026-08-27: it can't cancel the underlying fetch() anyway, so it only produced false-alarm
	 * errors for requests that were still legitimately working). A genuinely dead request is left
	 * to the browser's own network stack to eventually surface.
	 *
	 * Deliberately NOT declared `async` (just returns a Promise from one of two branches) - this
	 * repo's real Babel build (see rollup.config.mjs: preset-env + @babel/plugin-transform-class-
	 * properties) has two distinct miscompilation bugs for an *async* method combined with private
	 * class elements, found while testing this live:
	 *   1. An async method that both calls super.xxx() *and* references any #privateField/#privateMethod
	 *      of its own: the `_superprop_getRequest = () => super.request` binding needed for the
	 *      super call ends up nested inside the _asyncToGenerator() wrapper instead of the real
	 *      class-method scope, which is invalid (`super` can't cross a non-arrow function boundary) -
	 *      Rollup's own re-parse of the output then fails outright with "'super' keyword outside a
	 *      method".
	 *   2. An ordinary (non-#) async method that references a true #privateField captures `this`
	 *      *inside* the generator function instead of outside, and that generator is then invoked
	 *      bare (no receiver) - so `this` is `undefined` at runtime and every `this.#field` access
	 *      throws "Private element is not present on this object". This one doesn't fail the build -
	 *      it only fails live, in the browser, which is how it was actually found.
	 * Neither is a `tsc` or even a standalone babel.transform()-throws problem - both produce output
	 * that looks fine until something either re-parses it (bug 1) or runs it (bug 2). True
	 * `#`-private *methods* (see requestOverWebSocket() below) use a different, unaffected
	 * compilation pattern - confirmed via minimal repros - so the fix is: keep this dispatcher
	 * non-async and free of any # token, and do the actual work in a real `#`-private method.
	 */
	request<
		Method extends Methods,
		Args extends GetArgs<Method, Args>,
		Data extends GetResponseData<Method, Args>
	>(
		[method, args] : LocalInvocation<Method, Args>,
		options? : RequestOptions
	) : Promise<[Data, Meta]>
	{
		if (this.transport !== "websocket")
		{
			return super.request([method, args], options);
		}
		return this.#requestOverWebSocket(method, args, options);
	}

	/**
	 * The WebSocket-transport half of request() - see that method's docblock for why this is a true
	 * #private method, and why request() itself isn't async. Gated by #acquireRequestSlot()/
	 * #releaseRequestSlot() (see the former's own docblock) - released in a finally so a request
	 * that throws (a real server error, or #send()'s own rejection on a lost connection) still frees
	 * its slot for whoever's queued behind it.
	 */
	async #requestOverWebSocket(method : string, args : unknown, options? : RequestOptions) : Promise<[any, Meta]>
	{
		await this.#acquireRequestSlot();
		try
		{
			const {using = [], createdIds : createdIdsInput} = options ?? {};
			const id = `R${this.#nextId++}`;
			const frame : WebSocketRequestFrame =
			{
				"@type" : "Request",
				id,
				using : [...getCapabilitiesForMethodCalls(this.capabilities, [method]), ...using],
				methodCalls : [[method, args, "r1"]],
				createdIds : createdIdsInput
			};

			const response = await this.#send(id, frame);
			const [methodResponse] = response.methodResponses;
			const error = getErrorFromInvocation(methodResponse);
			if (error)
			{
				throw error;
			}

			return [
				methodResponse[1],
				{
					sessionState : response.sessionState,
					createdIds : response.createdIds,
					// No real Fetch Response exists for a WebSocket frame. Meta.response is typed as a
					// non-optional Response in jmap-jam; nothing in this codebase reads it today (checked
					// mail/js/jmap.ts), so this deviation is documented here rather than worked around.
					response : undefined as unknown as Response
				}
			];
		}
		finally
		{
			this.#releaseRequestSlot();
		}
	}

	/**
	 * Send a batch of method calls built via a draftsFn callback (the same {entity}.{operation}(args)
	 * / .$ref() DSL as JamClient.requestMany()) - transparent drop-in replacement, WebSocket when
	 * open, otherwise the inherited HTTP implementation. Mirrors JamClient.requestMany()'s
	 * all-or-nothing error handling exactly: if *any* method call in the batch comes back as an
	 * "error" pseudo-invocation, the whole call rejects with the array of ProblemDetails rather than
	 * returning partial results - callers written against the HTTP behavior don't need to change.
	 *
	 * Deliberately NOT declared `async` and free of any # token, same reason as request() above -
	 * see its docblock for why.
	 */
	// Return type is deliberately `Promise<any>`, not the precise `Promise<[{...}, Meta]>` tuple
	// jmap-jam's own requestMany() infers: that inference is built on DraftsProxy/InvocationDraft/Ref
	// types unexported from jmap-jam (see this file's docblock), and TypeScript's override-
	// compatibility check for a generic base method rejects any concrete replacement type here
	// (even one built from `any`) once the base's return type is itself a mapped type over an
	// unconstrained generic parameter. Callers still get normal `const [{x}] = await ...`
	// destructuring - only the compile-time shape check on the result is lost.
	requestMany(
		draftsFn : (proxy : DraftsProxy) => Record<string, DraftHandle>,
		options : RetryableRequestOptions = {}
	) : Promise<any>
	{
		if (this.transport !== "websocket")
		{
			// jmap-jam's own requestMany() calls draftsFn with its own InvocationDraft-based proxy,
			// unrelated to this file's - draftsFn itself doesn't care which Proxy calls it (both just
			// implement {entity}.{operation}(args) + $ref()), only the static DraftsProxy types
			// differ, hence the cast. No request timeout here either - see request()'s docblock.
			return super.requestMany(draftsFn as any, options);
		}
		return this.#requestManyOverWebSocket(draftsFn, options);
	}

	/**
	 * The WebSocket-transport half of requestMany() - see request()'s docblock for why this is a
	 * true #private method, and why requestMany() itself isn't async. Gated by
	 * #acquireRequestSlot()/#releaseRequestSlot() (see the former's own docblock) - released in a
	 * finally so a request that throws (a real server error, or #send()'s own rejection on a lost
	 * connection) still frees its slot for whoever's queued behind it. The retryIdempotentOnClose
	 * fallback below keeps holding this WebSocket slot for its own HTTP retry's duration too -
	 * slightly conservative (that retry doesn't actually touch the WebSocket's own concurrency
	 * budget), but harmless and simpler than releasing early only for this one rare, already-
	 * degraded-mode branch.
	 */
	async #requestManyOverWebSocket(
		draftsFn : (proxy : DraftsProxy) => Record<string, DraftHandle>,
		options : RetryableRequestOptions
	) : Promise<[Record<string, any>, Meta]>
	{
		await this.#acquireRequestSlot();
		try
		{
			const {using = [], createdIds : createdIdsInput, retryIdempotentOnClose, optionalCalls = []} = options;
			const {methodCalls, methodNames} = buildRequestsFromDrafts(draftsFn);
			const id = `R${this.#nextId++}`;
			const frame : WebSocketRequestFrame =
			{
				"@type" : "Request",
				id,
				using : [...getCapabilitiesForMethodCalls(this.capabilities, methodNames), ...using],
				methodCalls,
				createdIds : createdIdsInput
			};

			let response : WebSocketResponseFrame;
			try
			{
				response = await this.#send(id, frame);
			}
			catch (e)
			{
				// See RetryableRequestOptions' own docblock - only for a lost connection, caller-opted-in
				// idempotent calls, and only once (the retry itself goes over plain HTTP, not back onto a
				// WebSocket that may just be reconnecting - same transport #transport would already pick
				// on its own for any OTHER call made right now).
				if (retryIdempotentOnClose && e instanceof WebSocketClosedBeforeResponseError)
				{
					return super.requestMany(draftsFn as any, {using, createdIds : createdIdsInput});
				}
				throw e;
			}

			// see RetryableRequestOptions.optionalCalls: their errors neither reject, nor become a result
			const isOptionalError = (invocation : Invocation) =>
				optionalCalls.includes(invocation[2]) && getErrorFromInvocation(invocation) !== null;
			const errors = response.methodResponses
				.filter((invocation) => !isOptionalError(invocation))
				.map((invocation) => getErrorFromInvocation(invocation))
				.filter((error) : error is ProblemDetails => error !== null);
			if (errors.length > 0)
			{
				throw errors;
			}

			// A server can legitimately echo the SAME callId for an implicit companion method call it
			// triggers as a side effect - eg. Stalwart returning an Email/set response tagged with the
			// triggering EmailSubmission/set call's own callId, for an onSuccessUpdateEmail patch
			// (RFC 8620 - the implicit call is considered part of the same client-labelled invocation).
			// Naively keeping "last methodResponses entry wins" per callId (jmap-jam's own upstream
			// behaviour, mirrored here before this fix) then silently discards the actual result the
			// caller asked for in favour of that unrequested companion's - found live 2026-08-27,
			// MailJmap.sendNewEmail()'s EmailSubmission/set result getting overwritten by Stalwart's
			// own onSuccessUpdateEmail-triggered Email/set response, both tagged "submission" (the
			// caller's own requestMany() key). Prefer whichever response's method actually matches
			// what was requested for this callId; only fall back to last-wins for genuinely
			// unrequested extras, which no caller destructures by key anyway.
			const requestedMethodByCallId = new Map(methodCalls.map(([method, , callId]) => [callId, method]));
			const result : Record<string, any> = {};
			for (const invocation of response.methodResponses)
			{
				if (isOptionalError(invocation))
				{
					continue;
				}
				const [method, data, callId] = invocation;
				if (!(callId in result) || requestedMethodByCallId.get(callId) === method)
				{
					result[callId] = data;
				}
			}

			return [
				result,
				{
					sessionState : response.sessionState,
					createdIds : response.createdIds,
					response : undefined as unknown as Response
				}
			];
		}
		finally
		{
			this.#releaseRequestSlot();
		}
	}
}

export default JamWebSocketClient;
