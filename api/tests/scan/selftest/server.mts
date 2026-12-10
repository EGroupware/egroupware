/**
 * Tiny static file server for the self-test's fixture pages
 *
 * Serves the files of one directory on 127.0.0.1 and a random free port; anything else is a 404.
 * favicon.ico answers 204, so browsers asking for it do not report an error.
 */
import {existsSync, readFileSync, statSync} from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import {extname, join, normalize} from 'node:path';

const TYPES : Record<string, string> = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css'};

export interface StaticServer
{
	/** base URL, ending in "/" */
	url : string;
	close() : Promise<void>;
}

export async function serveDirectory(dir : string) : Promise<StaticServer>
{
	const server = http.createServer((request, response) =>
	{
		const path = normalize(decodeURIComponent(new URL(request.url || '/', 'http://x').pathname));
		const file = join(dir, path);
		if (path === '/favicon.ico')
		{
			response.writeHead(204).end();
		}
		else if (!path.includes('..') && existsSync(file) && statSync(file).isFile())
		{
			response.writeHead(200, {'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store'})
				.end(readFileSync(file));
		}
		else
		{
			response.writeHead(404, {'Content-Type': 'text/plain'}).end('not found');
		}
	});
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const port = (server.address() as net.AddressInfo).port;
	return {
		url: `http://127.0.0.1:${port}/`,
		close: () => new Promise(resolve =>
		{
			server.closeAllConnections();
			server.close(() => resolve());
		}),
	};
}

/** a URL on 127.0.0.1 nobody listens on: a request to it is refused */
export async function refusedUrl() : Promise<string>
{
	const server = net.createServer();
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const port = (server.address() as net.AddressInfo).port;
	await new Promise(resolve => server.close(resolve));
	return `http://127.0.0.1:${port}/refused`;
}
