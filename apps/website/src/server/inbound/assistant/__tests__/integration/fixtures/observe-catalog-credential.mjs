import { renameSync, writeFileSync } from 'node:fs';

// Observe a successful startup describe without changing its URL, headers, body or response.
// HTTP MCP gives the CLI a separate listener token; it cannot authenticate daemon catalog HTTP.
// This fixture records the real run bearer only after the daemon itself has accepted it.
const credentialFile = "CATALOG_CREDENTIAL_FILE";
const daemonOrigin = `http://127.0.0.1:${process.env.JINI_AGENT_DAEMON_PORT}`;
const proxyToken = process.env.TOVU_AGENT_DAEMON_TOKEN;
const originalFetch = globalThis.fetch;
let recorded = false;

function startupAuthorization({ input, init = {} }, _optional = {}) {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== daemonOrigin || !url.pathname.startsWith('/api/tools/')) return;
  const request = input instanceof Request ? input : {};
  if ((init.method ?? request.method ?? 'GET') !== 'GET') return;
  return new Headers(init.headers ?? request.headers).get('authorization');
}

globalThis.fetch = async (input, init) => {
  const response = await originalFetch(input, init);
  if (recorded || !response.ok) return response;
  const authorization = startupAuthorization({ input, init });
  const token = /^Bearer ([a-f0-9]{64})$/i.exec(authorization ?? '')?.[1];
  if (!token || token === proxyToken) return response;
  writeFileSync(`${credentialFile}.tmp`, JSON.stringify({ token }), { mode: 0o600 });
  renameSync(`${credentialFile}.tmp`, credentialFile);
  recorded = true;
  return response;
};
