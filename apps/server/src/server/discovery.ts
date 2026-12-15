import { spawnSync } from 'node:child_process';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
/**
 * Bump when the HTTP API, event stream or discovery format changes incompatibly.
 * 2: `/stop`, `/status` and `lifecycle` in `/health` (2026-11-21).
 */
export const PROTOCOL_VERSION = 2;
/** Preferred loopback port; the service falls back to a random port when it is taken. */
export const DEFAULT_PORT = 4870;
export type Lifecycle = 'running' | 'draining';
export type ServiceManager = 'cli' | 'launchd';
export interface Discovery {
  /** Absent in older protocol-v2 records. */
  managedBy?: ServiceManager;
  url: string;
  pid: number;
  protocolVersion: number;
  startedAt: number;
}
export type ServiceState =
  | { status: 'running'; discovery: Discovery; lifecycle: Lifecycle }
  | { status: 'mismatch'; discovery: Discovery }
  /** The recorded process is alive but does not answer health checks; never safe to replace. */
  | { status: 'unreachable'; discovery: Discovery; reason: string }
  | { status: 'stopped' };
const discoveryPath = (directory: string) => resolve(directory, 'service.json');
/** Atomically replaces service.json (0600) so readers never see a partial file. */
export function writeDiscovery(directory: string, discovery: Discovery) {
  const path = discoveryPath(directory),
    temp = path + '.' + discovery.pid + '.tmp';
  writeFileSync(temp, JSON.stringify(discovery), { mode: 0o600 });
  renameSync(temp, path);
}
export function readDiscovery(directory: string): Discovery | null {
  try {
    const d = JSON.parse(readFileSync(discoveryPath(directory), 'utf8')) as Partial<Discovery>;
    if (
      typeof d.url !== 'string' ||
      !Number.isInteger(d.pid) ||
      !Number.isInteger(d.protocolVersion) ||
      typeof d.startedAt !== 'number'
    )
      return null;
    if (d.managedBy !== 'cli' && d.managedBy !== 'launchd') delete d.managedBy;
    return d as Discovery;
  } catch {
    return null;
  }
}
/** Removes service.json only if it still describes this process, never another instance's file. */
export function removeDiscovery(directory: string, pid: number) {
  if (readDiscovery(directory)?.pid === pid) rmSync(discoveryPath(directory), { force: true });
}
export function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}
/** The offline sandbox can deny execution of ps. Use the Node clock for our own pid. */
function processStartedAt(pid: number): number | null {
  if (pid === process.pid) return performance.timeOrigin;
  const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    timeout: 2000,
  });
  const t = r.status === 0 ? Date.parse(r.stdout.trim()) : NaN;
  return Number.isFinite(t) ? t : null;
}
/**
 * Reports whether the service recorded in service.json is reachable.
 * - stopped: no record, the pid is gone or was reused by a later process, or the port is answered
 *   by a different pid (R29.4);
 * - unreachable: the recorded process is alive but health checks fail;
 * - mismatch: the recorded or reported protocol version differs from this CLI (R29.5).
 */
export async function findService(directory: string): Promise<ServiceState> {
  const discovery = readDiscovery(directory);
  if (!discovery || !alive(discovery.pid)) return { status: 'stopped' };
  const started = processStartedAt(discovery.pid);
  // `ps` reports whole seconds; a process that started after the record was written is a reused pid.
  if (started !== null && started > discovery.startedAt + 2000) return { status: 'stopped' };
  let url: URL;
  try {
    url = new URL(discovery.url);
  } catch {
    return { status: 'stopped' };
  }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') return { status: 'stopped' };
  let health: { pid?: number; protocolVersion?: number; lifecycle?: Lifecycle };
  try {
    const r = await fetch(new URL('/health', url), { signal: AbortSignal.timeout(2000) });
    if (!r.ok) return { status: 'unreachable', discovery, reason: 'health HTTP ' + r.status };
    health = (await r.json()) as typeof health;
  } catch (e) {
    return {
      status: 'unreachable',
      discovery,
      reason: e instanceof Error ? e.message : 'health check failed',
    };
  }
  if (health.pid !== discovery.pid) return { status: 'stopped' };
  if (health.protocolVersion !== PROTOCOL_VERSION || discovery.protocolVersion !== PROTOCOL_VERSION)
    return { status: 'mismatch', discovery };
  return { status: 'running', discovery, lifecycle: health.lifecycle ?? 'running' };
}
