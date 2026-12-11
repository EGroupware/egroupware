/**
 * Test harness for the "debug" module (egw_debug.js) - MODULE_GLOBAL.
 */
import {createEgwCoreEnv, EgwCoreEnv} from "./EgwCoreHarness";

export interface EgwDebugEnv extends EgwCoreEnv
{
}

export async function createEgwDebugEnv(prefs : object = {}) : Promise<EgwDebugEnv>
{
	const base = await createEgwCoreEnv(Object.assign({webserverUrl: 'https://example.test'}, prefs));
	const env = base as EgwDebugEnv;

	await loadScript(env.window.document, '/api/js/jsapi/egw_debug.ts', 'module');

	return env;
}

function loadScript(doc : Document, src : string, type? : string) : Promise<void>
{
	return new Promise((resolve, reject) =>
	{
		const script = doc.createElement('script');
		if (type) script.type = type;
		script.src = src;
		script.onload = () => resolve();
		script.onerror = () => reject(new Error('Failed to load '+src));
		doc.head.appendChild(script);
	});
}
