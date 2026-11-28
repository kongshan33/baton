import { readFileSync } from 'node:fs';
function localUrl(url: string) {
  const target = new URL(url);
  if (target.hostname !== '127.0.0.1' || target.protocol !== 'http:')
    throw new Error('local service URL required');
  return target;
}
/** Set by the MCP bridge: the service then treats every request as the mcp channel. */
let channel: string | undefined;
export function markChannel(value: 'mcp') {
  channel = value;
}
async function post(url: string, path: string, tokenFile: string, body: unknown) {
  const token = readFileSync(tokenFile, 'utf8').trim();
  const r = await fetch(new URL(path, localUrl(url)), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + token,
      ...(channel ? { 'X-Baton-Channel': channel } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45000),
  });
  const data = (await r.json()) as { error?: string };
  if (!r.ok) throw new Error(data.error ?? 'request failed');
  return data;
}
export async function call(url: string, tokenFile: string, method: string, params: unknown = {}) {
  return post(url, '/api', tokenFile, { method, params });
}
/** Asks the running service for a single-use link that signs the browser in. */
export async function requestOpenLink(url: string, tokenFile: string) {
  return (await post(url, '/exchange', tokenFile, {})) as { url: string; expiresAt: number };
}
