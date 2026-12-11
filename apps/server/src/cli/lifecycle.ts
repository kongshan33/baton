import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ownerTokenFile } from '../server/auth.js';
import {
  alive,
  findService,
  readDiscovery,
  type ServiceManager,
  type ServiceState,
} from '../server/discovery.js';
import { installRoot } from './state.js';
import { logPath, rotateLog } from './service-runner.js';
const ms = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};
const sleep = (t: number) => new Promise((ok) => setTimeout(ok, t));
export type StartResult =
  | { ok: true; state: Extract<ServiceState, { status: 'running' }>; started: boolean }
  | { ok: false; reason: string; state?: ServiceState };
/**
 * Starts the service as a detached background process (its own session, stdio in the service log)
 * unless one is already running, then waits up to 15 seconds for the health and protocol handshake.
 */
export async function ensureRunning(directory: string): Promise<StartResult> {
  const before = await findService(directory);
  if (before.status === 'running') {
    if (before.lifecycle === 'draining')
      return { ok: false, reason: 'service is stopping (draining)', state: before };
    return { ok: true, state: before, started: false };
  }
  if (before.status !== 'stopped')
    return { ok: false, reason: 'service record is ' + before.status, state: before };
  rotateLog(directory);
  const fd = openSync(logPath(directory), 'a', 0o600);
  const child = spawn(
    process.execPath,
    [process.argv[1], 'serve', '--state', directory, '--detached'],
    {
      cwd: installRoot(),
      detached: true,
      stdio: ['ignore', fd, fd],
      env: { ...process.env, BATON_STATE_DIR: directory },
    },
  );
  closeSync(fd);
  child.unref();
  const deadline = Date.now() + ms('BATON_START_TIMEOUT_MS', 15000);
  while (Date.now() < deadline) {
    const state = await findService(directory);
    if (state.status === 'running' && state.lifecycle === 'running')
      return { ok: true, state, started: state.discovery.pid === child.pid };
    if (state.status === 'mismatch' || state.status === 'unreachable')
      return { ok: false, reason: 'service record is ' + state.status, state };
    if (child.exitCode !== null || !alive(child.pid!)) {
      // A concurrent start may hold the controller lock but not have published discovery yet;
      // give it a few seconds to become healthy before reporting our child's failure.
      const grace = Math.min(deadline, Date.now() + 5000);
      while (Date.now() < grace) {
        const winner = await findService(directory);
        if (winner.status === 'running' && winner.lifecycle === 'running')
          return { ok: true, state: winner, started: false };
        if (winner.status === 'mismatch' || winner.status === 'unreachable')
          return { ok: false, reason: 'service record is ' + winner.status, state: winner };
        await sleep(100);
      }
      return { ok: false, reason: 'service exited during startup; see `baton logs`' };
    }
    await sleep(100);
  }
  // Only a child of ours that never published discovery provably has no executions to protect.
  if (readDiscovery(directory)?.pid !== child.pid) {
    try {
      process.kill(child.pid!, 'SIGTERM');
    } catch {
      // Already gone.
    }
    return { ok: false, reason: 'service did not become healthy in time; see `baton logs`' };
  }
  return {
    ok: false,
    reason: 'service started (pid ' + child.pid + ') but did not answer health checks',
  };
}
async function owner(url: string, directory: string, path: string, init: RequestInit = {}) {
  const token = readFileSync(ownerTokenFile(directory), 'utf8').trim();
  const r = await fetch(new URL(path, url), {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(10000),
  });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}
export interface ServiceSummary {
  lifecycle: string;
  projects: number;
  openTasks: number;
  waitingQuestions: number;
  activeExecutions: number;
}
export async function serviceSummary(url: string, directory: string) {
  const r = await owner(url, directory, '/status');
  if (r.status !== 200) throw new Error(String(r.body.error ?? 'status failed'));
  return r.body as unknown as ServiceSummary;
}
export type StopOutcome =
  | { status: 'not_running' }
  | { status: 'stopped'; managedBy?: ServiceManager }
  | { status: 'refused'; activeExecutions: number }
  | { status: 'blocked'; activeExecutions: number | null; reason: string };
/** Asks the service to stop and waits (30 seconds by default) until its process has exited. */
export async function stopService(directory: string, cancelRunning: boolean): Promise<StopOutcome> {
  const state = await findService(directory);
  if (state.status === 'stopped') return { status: 'not_running' };
  if (state.status !== 'running')
    return { status: 'blocked', activeExecutions: null, reason: 'service is ' + state.status };
  const { url, pid } = state.discovery;
  const r = await owner(url, directory, '/stop', {
    method: 'POST',
    body: JSON.stringify({ cancelRunning }),
  });
  if (r.status === 409)
    return { status: 'refused', activeExecutions: Number(r.body.activeExecutions) };
  if (r.status !== 202)
    return { status: 'blocked', activeExecutions: null, reason: String(r.body.error ?? r.status) };
  const deadline = Date.now() + ms('BATON_STOP_TIMEOUT_MS', 30000);
  while (Date.now() < deadline) {
    if (!alive(pid)) {
      if (existsSync(resolve(directory, 'service.json')))
        return {
          status: 'blocked',
          activeExecutions: null,
          reason: 'process exited but service discovery still exists; clean stop unconfirmed',
        };
      return { status: 'stopped', managedBy: state.discovery.managedBy };
    }
    await sleep(100);
  }
  let active: number | null = null;
  try {
    active = (await serviceSummary(url, directory)).activeExecutions;
  } catch {
    // Report the count as unknown.
  }
  return {
    status: 'blocked',
    activeExecutions: active,
    reason: 'executions have not confirmed they stopped writing; the service keeps draining',
  };
}
