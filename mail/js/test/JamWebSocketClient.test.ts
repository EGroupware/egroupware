import {assert} from "@open-wc/testing";
import * as sinon from "sinon";
import {JamWebSocketClient} from "../jmap-jam-websocket";

/**
 * Minimal fake WebSocket - just enough of the real interface (readyState, addEventListener, send,
 * close) for JamWebSocketClient to drive, plus simulateOpen()/simulateMessage()/simulateClose() test
 * helpers to play the server side of the RFC 8887 exchange.
 */
class FakeWebSocket
{
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSED = 3;
	static instances : FakeWebSocket[] = [];

	readyState = FakeWebSocket.CONNECTING;
	sent : string[] = [];
	#listeners : Record<string, Array<(event : any) => void>> = {};

	constructor(public url : string, public protocol : string)
	{
		FakeWebSocket.instances.push(this);
	}

	addEventListener(type : string, listener : (event : any) => void) : void
	{
		(this.#listeners[type] || (this.#listeners[type] = [])).push(listener);
	}

	send(data : string) : void
	{
		this.sent.push(data);
	}

	close() : void
	{
		this.simulateClose();
	}

	simulateOpen() : void
	{
		this.readyState = FakeWebSocket.OPEN;
		this.#dispatch("open", {});
	}

	simulateMessage(data : unknown) : void
	{
		this.#dispatch("message", {data : JSON.stringify(data)});
	}

	simulateClose() : void
	{
		this.readyState = FakeWebSocket.CLOSED;
		this.#dispatch("close", {});
	}

	/** A connection attempt that never even opens - a real WebSocket fires "error" before "close". */
	simulateError() : void
	{
		this.#dispatch("error", {});
	}

	#dispatch(type : string, event : any) : void
	{
		(this.#listeners[type] || []).slice().forEach((listener) => listener(event));
	}
}

function fakeSession(withWebSocket : boolean) : any
{
	return {
		capabilities : withWebSocket
			? {"urn:ietf:params:jmap:websocket" : {url : "wss://example.com/jmap/ws/", supportsPush : false}}
			: {},
		accounts : {},
		primaryAccounts : {},
		apiUrl : "https://example.com/jmap/api/",
		downloadUrl : "https://example.com/jmap/download/{accountId}/{blobId}/{name}?type={type}",
		uploadUrl : "https://example.com/jmap/upload/{accountId}/",
		eventSourceUrl : "https://example.com/jmap/eventsource/",
		state : "state1"
	};
}

/** Stubs fetch() for both the session bootstrap GET and, if the HTTP transport is exercised, the JMAP POST. */
function stubFetch(session : any, jmapResponse? : any) : sinon.SinonStub
{
	return sinon.stub(globalThis, "fetch").callsFake(async(_url : any, init? : any) : Promise<any> =>
	{
		if (!init || init.method !== "POST")
		{
			return {json : async() => session};
		}
		return {
			ok : true,
			headers : {get : () => "application/json"},
			json : async() => jmapResponse
		};
	});
}

/** Flushes both the already-resolved session promise and the microtask/macrotask chain #connect() runs after it. */
async function flush() : Promise<void>
{
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("JamWebSocketClient", () =>
{
	const OriginalWebSocket = (globalThis as any).WebSocket;
	let fetchStub : sinon.SinonStub;

	afterEach(() =>
	{
		fetchStub?.restore();
		(globalThis as any).WebSocket = OriginalWebSocket;
		FakeWebSocket.instances = [];
	});

	it("stays on HTTP when the session has no websocket capability", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(false), {
			methodResponses : [["Core/echo", {hello : "world"}, "r1"]],
			sessionState : "state1"
		});

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();

		assert.equal(FakeWebSocket.instances.length, 0, "no WebSocket should be opened without the capability");
		assert.equal(client.transport, "http");

		const [data] = await client.request(["Core/echo", {hello : "world"}]);
		assert.deepEqual(data, {hello : "world"});
	});

	it("connects over WebSocket when the capability is present, and correlates request/response by id", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();

		assert.equal(FakeWebSocket.instances.length, 1);
		const socket = FakeWebSocket.instances[0];
		assert.equal(socket.url, "wss://example.com/jmap/ws/");
		assert.equal(socket.protocol, "jmap");

		socket.simulateOpen();
		assert.equal(client.transport, "websocket");

		const pending = client.request(["Core/echo", {hello : "world"}]);
		await flush();

		assert.equal(socket.sent.length, 1);
		const sentFrame = JSON.parse(socket.sent[0]);
		assert.equal(sentFrame["@type"], "Request");
		assert.isString(sentFrame.id);
		assert.deepEqual(sentFrame.methodCalls, [["Core/echo", {hello : "world"}, "r1"]]);
		assert.include(sentFrame.using, "urn:ietf:params:jmap:core");

		socket.simulateMessage({
			"@type" : "Response",
			requestId : sentFrame.id,
			sessionState : "state1",
			methodResponses : [["Core/echo", {hello : "world"}, "r1"]]
		});

		const [data, meta] = await pending;
		assert.deepEqual(data, {hello : "world"});
		assert.equal(meta.sessionState, "state1");
	});

	it("rejects with a plain ProblemDetails object on a RequestError frame", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();

		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		const pending = client.request(["Core/echo", {}]);
		await flush();
		const sentFrame = JSON.parse(socket.sent[0]);

		socket.simulateMessage({
			"@type" : "RequestError",
			requestId : sentFrame.id,
			type : "urn:ietf:params:jmap:error:notRequest",
			status : 400,
			detail : "boom"
		});

		const error : any = await pending.catch((e) => e);
		assert.deepEqual(error, {type : "urn:ietf:params:jmap:error:notRequest", status : 400, detail : "boom"});
	});

	it("rejects in-flight requests (without retrying over HTTP) when the socket closes unexpectedly", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();

		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		const pending = client.request(["Core/echo", {}]);
		await flush();

		socket.simulateClose();

		let rejected = false;
		await pending.catch(() => rejected = true);
		assert.isTrue(rejected, "a request in flight when the socket closes must reject, not hang or silently retry over HTTP");
		assert.equal(client.transport, "http");
		assert.equal(fetchStub.callCount, 1, "only the session bootstrap fetch should have happened - no HTTP retry of the lost request");
	});

	/** Ticket #127461: "we should not get into a state we stop trying to recover" (ralf). */
	it("keeps retrying forever at the capped delay once the backoff ramp is exhausted, rather than giving up for good", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));
		const clock = sinon.useFakeTimers();

		try
		{
			const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
			await client.session;
			await clock.tickAsync(0);

			// the old [1000, 5000, 30000] ramp gave up for good after exactly 3 failed attempts -
			// drive it through 10, well past that, ticking generously (180000ms, the new cap) past
			// each one rather than coupling this test to the exact ramp values. Each attempt never
			// even opens (simulateError() before simulateClose(), matching a real WebSocket's
			// error-then-close sequence for a connection that never succeeds) - an attempt that DID
			// open would reset the backoff counter back to its first (1s) step, same as a real
			// flaky-but-briefly-working connection would, which is a different (also fine) scenario
			// from the one this test is isolating.
			for (let attempt = 0; attempt < 10; attempt++)
			{
				const socket = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
				socket.simulateError();
				socket.simulateClose();
				await clock.tickAsync(180000);
			}

			assert.equal(FakeWebSocket.instances.length, 11,
				"11 WebSocket attempts (the initial connect + 10 reconnects) - the transport must never stop trying");
		}
		finally
		{
			clock.restore();
		}
	});

	it("retryNow() reconnects immediately instead of waiting out the scheduled backoff delay, but is a no-op while already connected", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));
		const clock = sinon.useFakeTimers();

		try
		{
			const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
			await client.session;
			await clock.tickAsync(0);

			const firstSocket = FakeWebSocket.instances[0];
			firstSocket.simulateOpen();

			client.retryNow();
			await clock.tickAsync(0);
			assert.equal(FakeWebSocket.instances.length, 1, "retryNow() must not open a second socket while already connected");

			// drop the connection - the normal backoff would otherwise wait 1s before reconnecting
			firstSocket.simulateClose();
			assert.equal(client.transport, "http");

			client.retryNow();
			await clock.tickAsync(0);
			assert.equal(FakeWebSocket.instances.length, 2,
				"retryNow() must reconnect immediately rather than waiting out the scheduled backoff delay");

			// the delay it would otherwise have waited out must not ALSO fire a second, redundant attempt
			await clock.tickAsync(1000);
			assert.equal(FakeWebSocket.instances.length, 2,
				"the original scheduled reconnect timer must have been cleared by retryNow()");
		}
		finally
		{
			clock.restore();
		}
	});

	/**
	 * Ticket #128931 (found live 2026-12-07, TEGW/eurogymnasium.egroupware.de): close() used to only
	 * ever set #closedByUs and tear down #socket/#heartbeatTimer/#reconnectTimer - it never checked
	 * whether a handshake was still in flight. A client superseded (eg. by MailJmap.createClient()
	 * rebuilding one for the same profile, see that method's own docblock) right as its own
	 * WebSocket was mid-handshake went on to open a real connection anyway - one nothing references
	 * or ever closes again. Found live producing several extra, permanently-open, unused Stalwart
	 * connections on a single cold page load with just 2 mail accounts configured.
	 */
	it("discards (rather than adopts) a handshake that completes after close() already ran", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();

		const socket = FakeWebSocket.instances[0];
		assert.equal(socket.readyState, FakeWebSocket.CONNECTING, "the handshake must still be in flight at this point");

		client.close();
		// the handshake the (now superseded) client started earlier finally completes
		socket.simulateOpen();

		assert.equal(client.transport, "http", "a socket that opens after close() must never be adopted as the live transport");
		assert.equal(socket.readyState, FakeWebSocket.CLOSED, "it must be closed again immediately rather than left open and unused");
	});
});

describe("JamWebSocketClient.requestMany()", () =>
{
	const OriginalWebSocket = (globalThis as any).WebSocket;
	let fetchStub : sinon.SinonStub;

	afterEach(() =>
	{
		fetchStub?.restore();
		(globalThis as any).WebSocket = OriginalWebSocket;
		FakeWebSocket.instances = [];
	});

	it("sends every drafted call in one batch, keyed by the caller's own ids", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();
		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		const pending = client.requestMany((t : any) => ({
			a : t.Mailbox.get({accountId : "acc1", ids : ["1"]}),
			b : t.Identity.get({accountId : "acc1"})
		}));
		await flush();

		const sentFrame = JSON.parse(socket.sent[0]);
		assert.deepEqual(sentFrame.methodCalls, [
			["Mailbox/get", {accountId : "acc1", ids : ["1"]}, "a"],
			["Identity/get", {accountId : "acc1"}, "b"]
		]);
		assert.include(sentFrame.using, "urn:ietf:params:jmap:mail");
		assert.include(sentFrame.using, "urn:ietf:params:jmap:submission");

		socket.simulateMessage({
			"@type" : "Response",
			requestId : sentFrame.id,
			sessionState : "state1",
			methodResponses : [
				["Mailbox/get", {list : [{id : "1"}]}, "a"],
				["Identity/get", {list : []}, "b"]
			]
		});

		const [result] = await pending;
		assert.deepEqual(result.a, {list : [{id : "1"}]});
		assert.deepEqual(result.b, {list : []});
	});

	it("keeps the requested call's own result when a server echoes the same callId for an implicit companion response", async() =>
	{
		// eg. Stalwart tagging an onSuccessUpdateEmail-triggered Email/set response with the
		// SAME callId as the triggering EmailSubmission/set call - naive "last response wins"
		// per callId would otherwise silently discard the actual EmailSubmission/set result
		// (found live 2026-08-27, see doc/ai/projects/mail-compose-jmap-migration.md)
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();
		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		const pending = client.requestMany((t : any) => ({
			submission : t.EmailSubmission.set({accountId : "acc1", create : {sub1 : {emailId : "e1", identityId : "i1"}}})
		}));
		await flush();

		const sentFrame = JSON.parse(socket.sent[0]);
		socket.simulateMessage({
			"@type" : "Response",
			requestId : sentFrame.id,
			sessionState : "state1",
			methodResponses : [
				["EmailSubmission/set", {created : {sub1 : {id : "S1"}}}, "submission"],
				["Email/set", {updated : {e1 : null}}, "submission"]
			]
		});

		const [result] = await pending;
		assert.deepEqual(result.submission, {created : {sub1 : {id : "S1"}}});
	});

	it("resolves $ref() into a JMAP result reference pointing at the earlier call's own id", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();
		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		const pending = client.requestMany((t : any) =>
		{
			const ids = t.Mailbox.query({accountId : "acc1", filter : {}});
			const mailboxes = t.Mailbox.get({accountId : "acc1", ids : ids.$ref("/ids")});
			return {ids, mailboxes};
		});
		await flush();

		const sentFrame = JSON.parse(socket.sent[0]);
		assert.deepEqual(sentFrame.methodCalls, [
			["Mailbox/query", {accountId : "acc1", filter : {}}, "ids"],
			["Mailbox/get", {accountId : "acc1", "#ids" : {name : "Mailbox/query", resultOf : "ids", path : "/ids"}}, "mailboxes"]
		]);

		socket.simulateMessage({
			"@type" : "Response",
			requestId : sentFrame.id,
			sessionState : "state1",
			methodResponses : [
				["Mailbox/query", {ids : ["1", "2"]}, "ids"],
				["Mailbox/get", {list : [{id : "1"}, {id : "2"}]}, "mailboxes"]
			]
		});

		const [result] = await pending;
		assert.deepEqual(result.mailboxes, {list : [{id : "1"}, {id : "2"}]});
	});

	it("rejects with all ProblemDetails when any call in the batch errors, discarding the successful ones too", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();
		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		const pending = client.requestMany((t : any) => ({
			a : t.Mailbox.get({accountId : "acc1", ids : ["1"]}),
			b : t.Identity.get({accountId : "acc1"})
		}));
		await flush();
		const sentFrame = JSON.parse(socket.sent[0]);

		socket.simulateMessage({
			"@type" : "Response",
			requestId : sentFrame.id,
			sessionState : "state1",
			methodResponses : [
				["Mailbox/get", {list : [{id : "1"}]}, "a"],
				["error", {type : "urn:ietf:params:jmap:error:invalidArguments"}, "b"]
			]
		});

		const error : any = await pending.catch((e) => e);
		assert.deepEqual(error, [{type : "urn:ietf:params:jmap:error:invalidArguments"}]);
	});

	/**
	 * RetryableRequestOptions.optionalCalls: a failing call riding along with the one that matters
	 * (MailJmap.counterBatch(): unread counters fetched together with an Email/set) must not fail
	 * the batch. Pass: the batch resolves, the wanted result is there, the failed optional calls
	 * are undefined - while an error of a call NOT listed as optional still rejects as before.
	 */
	it("leaves a failed optional call out of the result instead of rejecting the batch", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();
		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		const request = (optionalCalls : string[]) => client.requestMany((t : any) =>
		{
			const changes = t.Mailbox.changes({accountId : "acc1", sinceState : "too-old"});
			return {
				result : t.Email.set({accountId : "acc1", update : {e1 : {"keywords/$seen" : true}}}),
				changes,
				updated : t.Mailbox.get({accountId : "acc1", ids : changes.$ref("/updated")})
			};
		}, {optionalCalls});
		const respond = async() =>
		{
			await flush();
			const sentFrame = JSON.parse(socket.sent[socket.sent.length - 1]);
			socket.simulateMessage({
				"@type" : "Response",
				requestId : sentFrame.id,
				sessionState : "state1",
				methodResponses : [
					["Email/set", {updated : {e1 : null}}, "result"],
					["error", {type : "cannotCalculateChanges"}, "changes"],
					["error", {type : "invalidResultReference"}, "updated"]
				]
			});
		};

		const optional = request(["changes", "updated"]);
		await respond();
		const [result] = await optional;
		assert.deepEqual(result, {result : {updated : {e1 : null}}});

		const mandatory = request(["updated"]);
		await respond();
		const error : any = await mandatory.catch((e) => e);
		assert.deepEqual(error, [{type : "cannotCalculateChanges"}]);
	});

	it("delegates to the inherited HTTP requestMany() when there is no websocket capability", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(false), {
			methodResponses : [["Mailbox/get", {list : []}, "a"]],
			sessionState : "state1"
		});

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();

		assert.equal(FakeWebSocket.instances.length, 0);

		const [result] = await client.requestMany((t : any) => ({a : t.Mailbox.get({accountId : "acc1", ids : ["1"]})}));
		assert.deepEqual(result.a, {list : []});
	});

	it("rejects (no retry) when the socket closes before answering and retryIdempotentOnClose isn't set", async() =>
	{
		// the existing, deliberate default - see WebSocketClosedBeforeResponseError's and
		// RetryableRequestOptions' own docblocks: a lost response for a non-idempotent call can't be
		// safely assumed not to have reached the server, so silently retrying it over HTTP must stay
		// strictly opt-in.
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();
		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		const pending = client.requestMany((t : any) => ({a : t.Mailbox.get({accountId : "acc1", ids : ["1"]})}));
		await flush();

		socket.simulateClose();

		let rejected = false;
		await pending.catch(() => rejected = true);
		assert.isTrue(rejected, "must reject, not silently retry over HTTP, when the caller never opted in");
		assert.equal(fetchStub.callCount, 1, "only the session bootstrap fetch should have happened");
	});

	it("retries once over HTTP when retryIdempotentOnClose is set and the socket closes before answering", async() =>
	{
		// found live 2026-10-02 (ralf): a large-mailbox Email/query+Email/get listing fetch taking
		// 20-28s+ can race the heartbeat into force-closing an otherwise-healthy connection (see the
		// "does not probe while a request... is still awaiting its response" heartbeat test) - both
		// calls here are read-only, so MailJmap.getRows() opts this specific requestMany() into a
		// one-shot HTTP retry rather than surfacing the lost connection as a user-facing error.
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true), {
			methodResponses : [["Mailbox/get", {list : [{id : "1"}]}, "a"]],
			sessionState : "state1"
		});

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();
		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		const pending = client.requestMany(
			(t : any) => ({a : t.Mailbox.get({accountId : "acc1", ids : ["1"]})}),
			{retryIdempotentOnClose : true}
		);
		await flush();

		socket.simulateClose();

		const [result] = await pending;
		assert.deepEqual(result.a, {list : [{id : "1"}]}, "must resolve from the HTTP retry's own response");
		assert.equal(fetchStub.callCount, 2, "session bootstrap + exactly one HTTP retry POST, no more");
	});
});

/**
 * General fix for the SAME underlying class of bug maxCallsInRequest chunking already turned out
 * to need (mail/js/jmap.ts's MailJmap.resolveHasChildren(), see its own docblock): a server-
 * advertised ceiling that the server silently never answers past, rather than rejecting cleanly.
 * maxConcurrentRequests is the analogous ceiling for how many requests may be outstanding AT ONCE -
 * not specific to one call site (unlike maxCallsInRequest, fixed by chunking within one method),
 * since overall request volume across the whole app (many different features, or simply more
 * requests piling up "in flight" because the server is answering slowly) can exceed it even when
 * every individual caller behaves - so this lives in the shared transport instead.
 */
describe("JamWebSocketClient - maxConcurrentRequests gate", () =>
{
	const OriginalWebSocket = (globalThis as any).WebSocket;
	let fetchStub : sinon.SinonStub;

	afterEach(() =>
	{
		fetchStub?.restore();
		(globalThis as any).WebSocket = OriginalWebSocket;
		FakeWebSocket.instances = [];
	});

	function fakeSessionWithLimit(maxConcurrentRequests : number) : any
	{
		return {
			...fakeSession(true),
			capabilities : {
				...fakeSession(true).capabilities,
				"urn:ietf:params:jmap:core" : {maxConcurrentRequests}
			}
		};
	}

	it("delays sending a request past the limit until an earlier one is answered", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSessionWithLimit(1));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();
		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		const first = client.request(["Core/echo", {n : 1}]);
		const second = client.request(["Core/echo", {n : 2}]);
		await flush();

		assert.equal(socket.sent.length, 1, "the second request must not be sent at all while the first is still outstanding");

		const firstFrame = JSON.parse(socket.sent[0]);
		socket.simulateMessage({
			"@type" : "Response", requestId : firstFrame.id, sessionState : "state1",
			methodResponses : [["Core/echo", {n : 1}, "r1"]]
		});
		await first;
		await flush();

		assert.equal(socket.sent.length, 2, "freeing the first slot must let the queued second request go out");
		const secondFrame = JSON.parse(socket.sent[1]);
		socket.simulateMessage({
			"@type" : "Response", requestId : secondFrame.id, sessionState : "state1",
			methodResponses : [["Core/echo", {n : 2}, "r1"]]
		});
		const [data] = await second;
		assert.deepEqual(data, {n : 2});
	});

	it("releases the slot even when the request fails, so a queued request isn't stuck behind it forever", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSessionWithLimit(1));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();
		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		const first = client.request(["Core/echo", {}]);
		const second = client.request(["Core/echo", {}]);
		await flush();
		assert.equal(socket.sent.length, 1);

		const firstFrame = JSON.parse(socket.sent[0]);
		socket.simulateMessage({
			"@type" : "RequestError", requestId : firstFrame.id,
			type : "urn:ietf:params:jmap:error:notRequest", status : 400, detail : "boom"
		});
		await first.catch(() => {});
		await flush();

		assert.equal(socket.sent.length, 2, "a failed request must still free its slot for the next one queued");
		socket.simulateMessage({
			"@type" : "Response", requestId : JSON.parse(socket.sent[1]).id, sessionState : "state1",
			methodResponses : [["Core/echo", {}, "r1"]]
		});
		await second;
	});

	it("does not gate at all when the session advertises no limit (falls back to a generous default)", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();
		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		client.request(["Core/echo", {n : 1}]);
		client.request(["Core/echo", {n : 2}]);
		await flush();

		assert.equal(socket.sent.length, 2, "well under the RFC 8620 minimum fallback (16) - both must go out immediately");
	});
});

describe("JamWebSocketClient.onPush()", () =>
{
	const OriginalWebSocket = (globalThis as any).WebSocket;
	let fetchStub : sinon.SinonStub;

	afterEach(() =>
	{
		fetchStub?.restore();
		(globalThis as any).WebSocket = OriginalWebSocket;
		FakeWebSocket.instances = [];
	});

	it("sends WebSocketPushEnable on first registration, and WebSocketPushDisable once the last callback unsubscribes", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();
		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		assert.equal(socket.sent.length, 0, "no push frame should be sent before any onPush() registration");

		const unsubscribeA = client.onPush(() => {});
		assert.equal(socket.sent.length, 1);
		let frame = JSON.parse(socket.sent[0]);
		assert.equal(frame["@type"], "WebSocketPushEnable");
		assert.isNull(frame.dataTypes, "the default pushDataTypes '*' must become dataTypes: null on the wire");

		const unsubscribeB = client.onPush(() => {});
		assert.equal(socket.sent.length, 1, "a second registration while already enabled must not resend WebSocketPushEnable");

		unsubscribeA();
		assert.equal(socket.sent.length, 1, "unsubscribing while another callback is still registered must not disable push");

		unsubscribeB();
		assert.equal(socket.sent.length, 2);
		frame = JSON.parse(socket.sent[1]);
		assert.equal(frame["@type"], "WebSocketPushDisable");
	});

	it("dispatches StateChange frames to every registered callback, stripped of the transport-only @type", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));

		const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
		await client.session;
		await flush();
		const socket = FakeWebSocket.instances[0];
		socket.simulateOpen();

		const received : any[] = [];
		client.onPush((change) => received.push(change));
		client.onPush((change) => received.push(change));

		socket.simulateMessage({
			"@type" : "StateChange",
			changed : {acc1 : {Email : "state-a"}},
			pushState : "push-1"
		});

		assert.equal(received.length, 2, "both registered callbacks must be called");
		received.forEach((change) =>
		{
			assert.deepEqual(change, {changed : {acc1 : {Email : "state-a"}}, pushState : "push-1"});
		});
	});

	it("re-enables push with the last known pushState after a reconnect", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));
		const clock = sinon.useFakeTimers();

		try
		{
			const client = new JamWebSocketClient({sessionUrl : "https://example.com/session", bearerToken : "tok"});
			await client.session;
			await clock.tickAsync(0);

			const firstSocket = FakeWebSocket.instances[0];
			firstSocket.simulateOpen();

			client.onPush(() => {});
			assert.equal(JSON.parse(firstSocket.sent[0])["@type"], "WebSocketPushEnable");

			firstSocket.simulateMessage({"@type" : "StateChange", changed : {acc1 : {Email : "s1"}}, pushState : "push-42"});
			firstSocket.simulateClose();

			await clock.tickAsync(1000);

			assert.equal(FakeWebSocket.instances.length, 2, "a new WebSocket should have been opened after the reconnect delay");
			const secondSocket = FakeWebSocket.instances[1];
			secondSocket.simulateOpen();

			assert.equal(secondSocket.sent.length, 1);
			const enableFrame = JSON.parse(secondSocket.sent[0]);
			assert.equal(enableFrame["@type"], "WebSocketPushEnable");
			assert.equal(enableFrame.pushState, "push-42", "the reconnect must carry the last pushState so the server can deliver missed changes");
		}
		finally
		{
			clock.restore();
		}
	});
});

describe("JamWebSocketClient heartbeat", () =>
{
	const OriginalWebSocket = (globalThis as any).WebSocket;
	let fetchStub : sinon.SinonStub;

	afterEach(() =>
	{
		fetchStub?.restore();
		(globalThis as any).WebSocket = OriginalWebSocket;
		FakeWebSocket.instances = [];
	});

	it("probes an idle connection with Core/echo after heartbeatIntervalMs, and clears the timeout once answered", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));
		const clock = sinon.useFakeTimers();

		try
		{
			const client = new JamWebSocketClient({
				sessionUrl : "https://example.com/session", bearerToken : "tok",
				heartbeatIntervalMs : 1000, heartbeatTimeoutMs : 500
			});
			await client.session;
			await clock.tickAsync(0);
			const socket = FakeWebSocket.instances[0];
			socket.simulateOpen();

			await clock.tickAsync(1000);
			assert.equal(socket.sent.length, 1, "the heartbeat interval elapsing on an idle connection must send a probe");
			const frame = JSON.parse(socket.sent[0]);
			assert.deepEqual(frame.methodCalls, [["Core/echo", {}, "e1"]]);

			socket.simulateMessage({"@type" : "Response", requestId : frame.id, sessionState : "state1", methodResponses : [["Core/echo", {}, "e1"]]});

			// The reply must count as activity - a second interval tick with no further traffic sends
			// exactly one more probe, not more (i.e. the reply's own timeout was cleared, not left
			// dangling to force-close the still-healthy socket later).
			await clock.tickAsync(1000);
			assert.equal(socket.sent.length, 2);
			assert.equal(socket.readyState, FakeWebSocket.OPEN, "answering the heartbeat must not cause a reconnect");
		}
		finally
		{
			clock.restore();
		}
	});

	it("does not probe again while other request traffic keeps the connection demonstrably alive", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));
		const clock = sinon.useFakeTimers();

		try
		{
			const client = new JamWebSocketClient({
				sessionUrl : "https://example.com/session", bearerToken : "tok",
				heartbeatIntervalMs : 1000, heartbeatTimeoutMs : 500
			});
			await client.session;
			await clock.tickAsync(0);
			const socket = FakeWebSocket.instances[0];
			socket.simulateOpen();

			await clock.tickAsync(900);
			const pending = client.request(["Core/echo", {hello : "world"}]);
			await clock.tickAsync(0);
			const requestFrame = JSON.parse(socket.sent[socket.sent.length - 1]);
			socket.simulateMessage({"@type" : "Response", requestId : requestFrame.id, sessionState : "state1", methodResponses : [["Core/echo", {hello : "world"}, "r1"]]});
			await pending;

			await clock.tickAsync(100);
			assert.equal(socket.sent.length, 1, "recent real traffic within the interval must suppress the heartbeat tick");
		}
		finally
		{
			clock.restore();
		}
	});

	it("does not probe while a request sent just before the interval is still awaiting its response", async() =>
	{
		// found live 2026-10-02 (ralf): #lastActivity was previously only ever updated on receipt
		// (see #handleMessage()), so a request that's genuinely still in flight - no response yet,
		// but very much not idle - looked exactly like an idle connection to this check. A
		// large-mailbox Email/query taking 20-28s+ could race the heartbeat (which ticks on a fixed
		// schedule from connection-open, regardless of what's in flight) into probing, and if the
		// server was still busy with that same real request and didn't also answer the trivial
		// Core/echo probe within heartbeatTimeoutMs, the client force-closed an otherwise-healthy,
		// still-working connection.
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));
		const clock = sinon.useFakeTimers();

		try
		{
			const client = new JamWebSocketClient({
				sessionUrl : "https://example.com/session", bearerToken : "tok",
				heartbeatIntervalMs : 1000, heartbeatTimeoutMs : 500
			});
			await client.session;
			await clock.tickAsync(0);
			const socket = FakeWebSocket.instances[0];
			socket.simulateOpen();

			await clock.tickAsync(900);
			// sent, but deliberately never answered in this test - the request is still "in flight"
			void client.request(["Core/echo", {hello : "world"}]);
			await clock.tickAsync(0);
			assert.equal(socket.sent.length, 1, "the real request must have been sent");

			await clock.tickAsync(1000);
			assert.equal(socket.sent.length, 1,
				"a request still awaiting its response must count as activity - no heartbeat probe should be sent on top of it");
			assert.equal(socket.readyState, FakeWebSocket.OPEN, "must not force-close a connection that's genuinely still working");
		}
		finally
		{
			clock.restore();
		}
	});

	it("force-closes and lets the normal reconnect-backoff take over when a heartbeat gets no response", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));
		const clock = sinon.useFakeTimers();

		try
		{
			const client = new JamWebSocketClient({
				sessionUrl : "https://example.com/session", bearerToken : "tok",
				heartbeatIntervalMs : 1000, heartbeatTimeoutMs : 500
			});
			await client.session;
			await clock.tickAsync(0);
			const firstSocket = FakeWebSocket.instances[0];
			firstSocket.simulateOpen();

			await clock.tickAsync(1000);
			assert.equal(firstSocket.sent.length, 1, "the heartbeat probe must have been sent");

			// No response is ever simulated - the connection is a zombie: readyState stays OPEN, but
			// nothing answers.
			await clock.tickAsync(500);
			assert.equal(firstSocket.readyState, FakeWebSocket.CLOSED, "a timed-out heartbeat must force-close the dead socket");
			assert.equal(client.transport, "http", "the client must fall back to HTTP immediately after the forced close");

			await clock.tickAsync(1000);
			assert.equal(FakeWebSocket.instances.length, 2, "the existing reconnect-backoff must still kick in after the forced close");
		}
		finally
		{
			clock.restore();
		}
	});

	it("disables heartbeating entirely when heartbeatIntervalMs is 0", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));
		const clock = sinon.useFakeTimers();

		try
		{
			const client = new JamWebSocketClient({
				sessionUrl : "https://example.com/session", bearerToken : "tok",
				heartbeatIntervalMs : 0
			});
			await client.session;
			await clock.tickAsync(0);
			const socket = FakeWebSocket.instances[0];
			socket.simulateOpen();

			await clock.tickAsync(60000);
			assert.equal(socket.sent.length, 0, "no probe should ever be sent when heartbeating is disabled");
		}
		finally
		{
			clock.restore();
		}
	});

	/**
	 * Ticket #128931 (found live 2026-12-07, TEGW/eurogymnasium.egroupware.de): a browser can fully
	 * freeze a backgrounded tab's own setInterval ticks (Chrome's Page Lifecycle tab-freezing in
	 * particular) for as long as the tab stays hidden, so the heartbeat interval above never gets a
	 * chance to probe/force-close a connection a proxy/NAT silently dropped during that time - a
	 * zombied connection then looks "OPEN" forever and every later request against it hangs
	 * indefinitely. window.setInterval is stubbed to a no-op here to simulate that freeze (the fake
	 * clock below still advances Date.now() normally, exactly like real wall-clock time keeps moving
	 * even while a frozen tab's own JS timers don't) - the visibilitychange listener must notice and
	 * probe immediately once the tab is looked at again, without waiting for that (frozen) interval.
	 */
	it("probes immediately on visibilitychange, even if the heartbeat interval itself never fired", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));
		const clock = sinon.useFakeTimers();
		const setIntervalStub = sinon.stub(window, "setInterval").returns(0 as any);

		try
		{
			const client = new JamWebSocketClient({
				sessionUrl : "https://example.com/session", bearerToken : "tok",
				heartbeatIntervalMs : 1000, heartbeatTimeoutMs : 500
			});
			await client.session;
			await clock.tickAsync(0);
			const socket = FakeWebSocket.instances[0];
			socket.simulateOpen();

			await clock.tickAsync(5000);
			assert.equal(socket.sent.length, 0, "the frozen setInterval must never have sent a probe on its own");

			Object.defineProperty(document, "visibilityState", {configurable : true, get : () => "visible"});
			try
			{
				document.dispatchEvent(new Event("visibilitychange"));
			}
			finally
			{
				delete (document as any).visibilityState;
			}

			assert.equal(socket.sent.length, 1,
				"becoming visible again must probe immediately rather than waiting for the (frozen) interval");
		}
		finally
		{
			setIntervalStub.restore();
			clock.restore();
		}
	});

	it("does not probe on visibilitychange when heartbeating is disabled (heartbeatIntervalMs: 0)", async() =>
	{
		(globalThis as any).WebSocket = FakeWebSocket;
		fetchStub = stubFetch(fakeSession(true));
		const clock = sinon.useFakeTimers();

		try
		{
			const client = new JamWebSocketClient({
				sessionUrl : "https://example.com/session", bearerToken : "tok",
				heartbeatIntervalMs : 0
			});
			await client.session;
			await clock.tickAsync(0);
			const socket = FakeWebSocket.instances[0];
			socket.simulateOpen();

			await clock.tickAsync(60000);

			Object.defineProperty(document, "visibilityState", {configurable : true, get : () => "visible"});
			try
			{
				document.dispatchEvent(new Event("visibilitychange"));
			}
			finally
			{
				delete (document as any).visibilityState;
			}

			assert.equal(socket.sent.length, 0, "visibilitychange must not probe when heartbeating was explicitly disabled");
		}
		finally
		{
			clock.restore();
		}
	});
});
