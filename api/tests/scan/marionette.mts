/**
 * Minimal client for Marionette, Firefox's remote control protocol
 *
 * Just enough to drive a page and to run privileged ("chrome" context) scripts, without a
 * dependency. Marionette is a TCP protocol: every message is "<byte length>:<json>". The server
 * first sends a hello object; a command is [0, id, name, params], its answer [1, id, error, result].
 */
import net from 'node:net';

export interface MarionetteClient
{
	/** send a command and resolve to its result, reject with the server's error */
	send(name : string, params? : Record<string, unknown>) : Promise<any>;
	/** switch the context scripts run in: the page ("content") or the browser itself ("chrome") */
	setContext(context : 'chrome' | 'content') : Promise<void>;
	/** run a script synchronously; its arguments are in `arguments`, its return value is the result */
	execute(script : string, args? : unknown[]) : Promise<any>;
	/** run a script that calls its last argument (a callback) with the result */
	executeAsync(script : string, args? : unknown[]) : Promise<any>;
	close() : void;
}

/**
 * connect to a Marionette server on 127.0.0.1, retrying while the browser starts
 *
 * @param port Marionette port
 * @param timeout ms to keep retrying
 */
export async function connectMarionette(port : number, timeout = 60_000) : Promise<MarionetteClient>
{
	const end = Date.now() + timeout;
	let socket : net.Socket;
	for (;;)
	{
		try
		{
			socket = await new Promise<net.Socket>((resolve, reject) =>
			{
				const s = net.connect(port, '127.0.0.1');
				s.once('connect', () => resolve(s));
				s.once('error', reject);
			});
			break;
		}
		catch (e)
		{
			if (Date.now() > end) throw new Error(`Marionette on port ${port} did not answer within ${timeout} ms: ${(e as Error).message}`);
			await new Promise(resolve => setTimeout(resolve, 250));
		}
	}

	let buffer = Buffer.alloc(0);
	let lastId = 0;
	let closed : Error | undefined;
	const pending = new Map<number, {resolve : (v : any) => void, reject : (e : Error) => void}>();
	let gotHello : (hello : unknown) => void;
	const hello = new Promise(resolve => gotHello = resolve);

	socket.on('data', data =>
	{
		buffer = Buffer.concat([buffer, data]);
		for (;;)
		{
			const colon = buffer.indexOf(58);
			if (colon < 0) return;
			const length = Number(buffer.subarray(0, colon).toString());
			if (buffer.length < colon + 1 + length) return;
			const message = JSON.parse(buffer.subarray(colon + 1, colon + 1 + length).toString());
			buffer = buffer.subarray(colon + 1 + length);
			if (!Array.isArray(message))
			{
				gotHello(message);
				continue;
			}
			const [, id, error, result] = message;
			const request = pending.get(id);
			pending.delete(id);
			if (!request) continue;
			if (error) request.reject(new Error(`${error.error}: ${error.message}`));
			else request.resolve(result);
		}
	});
	const fail = (error : Error) =>
	{
		closed = error;
		for (const request of pending.values()) request.reject(error);
		pending.clear();
	};
	socket.on('error', fail);
	socket.on('close', () => fail(new Error('Marionette connection closed')));
	await hello;

	const send = (name : string, params : Record<string, unknown> = {}) => new Promise<any>((resolve, reject) =>
	{
		if (closed) return reject(closed);
		const id = ++lastId;
		pending.set(id, {resolve, reject});
		const json = JSON.stringify([0, id, name, params]);
		socket.write(Buffer.byteLength(json) + ':' + json);
	});

	return {
		send,
		setContext: async(context) => { await send('Marionette:SetContext', {value: context}); },
		execute: async(script, args = []) => (await send('WebDriver:ExecuteScript', {script, args}))?.value,
		executeAsync: async(script, args = []) => (await send('WebDriver:ExecuteAsyncScript', {script, args}))?.value,
		close: () => socket.destroy(),
	};
}
