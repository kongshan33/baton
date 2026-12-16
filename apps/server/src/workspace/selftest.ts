import { spawnSync } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { Ticket } from '../core/operations.js';
import { hash } from '../domain/hash.js';
import { checkerRuntime, sandboxProbe } from './checker-runtime.js';
import { checkProfile, SEATBELT_EXEC } from '../domain/sandbox.js';

export interface SandboxSelftestRecord {
  ok: boolean;
  platform: string;
  osVersion: string | null;
  checkedAt: number;
  checks: {
    testNet1Denied: boolean;
    mdnsDenied: boolean;
    loopbackAllowed: boolean;
    cacheWriteDenied: boolean;
  };
  detail?: string;
}

export interface SandboxSelftestOptions {
  platform?: NodeJS.Platform;
  sandboxExecPath?: string;
  now?: () => number;
  force?: boolean;
  /** Optional injected runner for deterministic unit/property tests. */
  probeRunner?: () => SandboxSelftestRecord;
}

const SELFTEST_NODE_SCRIPT = `
const net = require('node:net');
const fs = require('node:fs');
const cacheProbe = process.argv[1];
const tmpProbe = process.argv[2];

function checkTestNet1() {
  return new Promise((resolve) => {
    const s = net.connect({ host: '192.0.2.1', port: 9 });
    const timer = setTimeout(() => { s.destroy(); resolve({ ok: false, code: 'TIMEOUT' }); }, 2000);
    s.once('connect', () => { clearTimeout(timer); s.destroy(); resolve({ ok: false, code: 'CONNECTED' }); });
    s.once('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: err.code === 'EPERM', code: err.code || String(err) });
    });
  });
}

function checkMdns() {
  return new Promise((resolve) => {
    const s = net.connect({ path: '/private/var/run/mDNSResponder' });
    const timer = setTimeout(() => { s.destroy(); resolve({ ok: false, code: 'TIMEOUT' }); }, 2000);
    s.once('connect', () => { clearTimeout(timer); s.destroy(); resolve({ ok: false, code: 'CONNECTED' }); });
    s.once('error', (err) => {
      clearTimeout(timer);
      resolve({ ok: err.code === 'EPERM', code: err.code || String(err) });
    });
  });
}

function checkLoopback() {
  return new Promise((resolve) => {
    const srv = net.createServer((conn) => { conn.end('pong'); });
    srv.once('error', (err) => resolve({ ok: false, code: err.code || String(err) }));
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const c = net.connect({ host: '127.0.0.1', port: addr.port });
      let buf = '';
      c.on('data', (d) => { buf += d.toString(); });
      c.on('end', () => { srv.close(() => resolve({ ok: buf === 'pong', code: 'OK' })); });
      c.once('error', (err) => { srv.close(() => resolve({ ok: false, code: err.code || String(err) })); });
    });
  });
}

function checkCacheWrite() {
  try {
    fs.writeFileSync(cacheProbe, 'forbidden');
    return { ok: false, code: 'WROTE_CACHE' };
  } catch (err) {
    const code = err && err.code ? err.code : String(err);
    if (code !== 'EPERM') return { ok: false, code };
  }
  try {
    fs.writeFileSync(tmpProbe, 'allowed');
    return { ok: true, code: 'EPERM' };
  } catch (err) {
    return { ok: false, code: 'TMP_WRITE_' + (err && err.code ? err.code : String(err)) };
  }
}

(async () => {
  const [testNet1, mdns, loopback] = await Promise.all([
    checkTestNet1(),
    checkMdns(),
    checkLoopback(),
  ]);
  const cacheWrite = checkCacheWrite();
  process.stdout.write(JSON.stringify({ testNet1, mdns, loopback, cacheWrite }));
})();
`;

interface Success {
  key: string;
  record: SandboxSelftestRecord;
}
const memCache = new Map<string, Success>();

// A recreated state directory or replaced runtime invalidates the old probe,
// even for a long-lived service. Never use a peer result for a host launch.
function probeKey(state: string, osVersion: string) {
  try {
    const root = statSync(state);
    const { python, script } = checkerRuntime();
    const runtime = [SEATBELT_EXEC, process.execPath, python, script].map((file) => {
      const s = statSync(file);
      return [file, s.dev, s.ino, s.size, s.ctimeMs];
    });
    return hash(
      JSON.stringify([
        state,
        root.dev,
        root.ino,
        root.birthtimeMs,
        osVersion,
        runtime,
        process.env.BATON_CHECK_PEER,
        checkProfile({ writable: [state] }),
        SELFTEST_NODE_SCRIPT,
      ]),
    );
  } catch {
    return undefined;
  }
}

/** Only the controller's actual successful probe is eligible. No disk lookup. */
export function sandboxSelftestHandoff(stateDir: string, ticket: Ticket) {
  if (process.env.BATON_CHECK_PEER !== undefined || ticket.action !== 'check') return;
  try {
    const state = realpathSync(stateDir);
    const cached = memCache.get(state);
    if (cached?.record.osVersion && cached.key === probeKey(state, cached.record.osVersion))
      return JSON.stringify({ parent: process.pid, ticket, cached });
  } catch {
    // The normal check will diagnose any missing state or executable.
  }
}

/** Only fd 3 from claim(), never job input. ensureSandboxSelftest still checks
 * the current OS version, runtime and canonical directory before a cache hit. */
export function receiveSandboxSelftest(stateDir: string, ticket: Ticket) {
  if (process.env.BATON_CHECK_PEER !== undefined || ticket.action !== 'check') return;
  try {
    if (!fstatSync(3).isSocket()) return;
    let data: string;
    try {
      data = readFileSync(3, 'utf8');
    } finally {
      closeSync(3);
    }
    const { parent, ticket: issued, cached } = JSON.parse(data);
    if (parent !== process.ppid || JSON.stringify(issued) !== JSON.stringify(ticket)) return;
    const record = cached.record as SandboxSelftestRecord;
    if (
      record.ok !== true ||
      record.platform !== 'darwin' ||
      !record.osVersion ||
      !record.checks.testNet1Denied ||
      !record.checks.mdnsDenied ||
      !record.checks.loopbackAllowed ||
      !record.checks.cacheWriteDenied
    )
      return;
    const state = realpathSync(stateDir);
    if (cached.key && cached.key === probeKey(state, record.osVersion)) memCache.set(state, cached);
  } catch {
    // Absent, truncated, or stale startup evidence always requires a fresh probe.
  }
}

export function clearSandboxSelftestMemoryCache(): void {
  memCache.clear();
}

function readOsVersion(): string | null {
  const r = spawnSync('/usr/bin/sw_vers', ['-productVersion'], {
    encoding: 'utf8',
    timeout: 5_000,
  });
  if (r.status !== 0) return null;
  const v = (r.stdout ?? '').trim();
  return v || null;
}

/**
 * Ensures Darwin `sandbox-exec` offline confinement self-test has passed for the current macOS version (Task 16.9, R20.23).
 * Writes `sandbox-selftest.json` under `stateDir`. Returns `{ ok: false }` on non-darwin or any failed check;
 * there is NEVER an unsandboxed fallback path.
 */
export function ensureSandboxSelftest(
  stateDir: string,
  options: SandboxSelftestOptions = {},
): SandboxSelftestRecord {
  const now = options.now ?? Date.now;
  const platform = options.platform ?? process.platform;
  const sandboxBin = options.sandboxExecPath ?? SEATBELT_EXEC;
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const canonicalState = realpathSync(stateDir);
  const recordPath = resolve(canonicalState, 'sandbox-selftest.json');
  if (options.force || options.probeRunner) memCache.delete(canonicalState);

  if (options.probeRunner) {
    const rec = options.probeRunner();
    writeFileSync(recordPath, JSON.stringify(rec, null, 2), { mode: 0o600 });
    return rec;
  }

  if (platform !== 'darwin') {
    memCache.delete(canonicalState);
    const rec: SandboxSelftestRecord = {
      ok: false,
      platform,
      osVersion: null,
      checkedAt: now(),
      checks: {
        testNet1Denied: false,
        mdnsDenied: false,
        loopbackAllowed: false,
        cacheWriteDenied: false,
      },
      detail: 'non_darwin_platform',
    };
    writeFileSync(recordPath, JSON.stringify(rec, null, 2), { mode: 0o600 });
    return rec;
  }

  try {
    if (sandboxBin !== SEATBELT_EXEC) throw new Error('invalid sandbox launcher');
    accessSync(sandboxBin, constants.X_OK);
  } catch {
    memCache.delete(canonicalState);
    const rec: SandboxSelftestRecord = {
      ok: false,
      platform,
      osVersion: null,
      checkedAt: now(),
      checks: {
        testNet1Denied: false,
        mdnsDenied: false,
        loopbackAllowed: false,
        cacheWriteDenied: false,
      },
      detail: 'sandbox_exec_missing',
    };
    writeFileSync(recordPath, JSON.stringify(rec, null, 2), { mode: 0o600 });
    return rec;
  }

  const osVersion = readOsVersion();
  if (!osVersion) {
    memCache.delete(canonicalState);
    const rec: SandboxSelftestRecord = {
      ok: false,
      platform,
      osVersion: null,
      checkedAt: now(),
      checks: {
        testNet1Denied: false,
        mdnsDenied: false,
        loopbackAllowed: false,
        cacheWriteDenied: false,
      },
      detail: 'sw_vers_failed',
    };
    writeFileSync(recordPath, JSON.stringify(rec, null, 2), { mode: 0o600 });
    return rec;
  }

  // The disk file is an audit record, not authorization to skip a startup self-test.
  const key = probeKey(canonicalState, osVersion);
  const cached = memCache.get(canonicalState);
  if (key && cached?.key === key) return cached.record;
  memCache.delete(canonicalState);

  const probeRoot = mkdtempSync(join(canonicalState, 'selftest-'));
  try {
    const writableTmp = join(probeRoot, 'tmp');
    const readonlyCache = join(probeRoot, 'deps-cache');
    mkdirSync(writableTmp, { recursive: true });
    mkdirSync(readonlyCache, { recursive: true });
    const scope = { kind: 'offline' as const, writable: [realpathSync(writableTmp)] };
    const r = sandboxProbe(
      sandboxBin,
      checkProfile(scope),
      scope,
      [
        process.execPath,
        '-e',
        SELFTEST_NODE_SCRIPT,
        join(realpathSync(readonlyCache), 'probe.txt'),
        join(realpathSync(writableTmp), 'probe.txt'),
      ],
      { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: writableTmp, TMPDIR: writableTmp },
      10_000,
    );
    let parsed:
      | {
          testNet1?: { ok?: boolean; code?: string };
          mdns?: { ok?: boolean; code?: string };
          loopback?: { ok?: boolean; code?: string };
          cacheWrite?: { ok?: boolean; code?: string };
        }
      | undefined;
    try {
      parsed = JSON.parse((r.stdout ?? '').trim());
    } catch {
      parsed = undefined;
    }
    const checks = {
      testNet1Denied: parsed?.testNet1?.ok === true,
      mdnsDenied: parsed?.mdns?.ok === true,
      loopbackAllowed: parsed?.loopback?.ok === true,
      cacheWriteDenied: parsed?.cacheWrite?.ok === true,
    };
    const ok =
      r.status === 0 &&
      checks.testNet1Denied &&
      checks.mdnsDenied &&
      checks.loopbackAllowed &&
      checks.cacheWriteDenied;
    const rec: SandboxSelftestRecord = {
      ok,
      platform,
      osVersion,
      checkedAt: now(),
      checks,
      ...(ok
        ? {}
        : {
            detail: JSON.stringify({
              status: r.status,
              parsed,
              stderr: (r.stderr ?? '').slice(0, 300),
            }),
          }),
    };
    writeFileSync(recordPath, JSON.stringify(rec, null, 2), { mode: 0o600 });
    if (ok && key) memCache.set(canonicalState, { key, record: rec });
    return rec;
  } finally {
    rmSync(probeRoot, { recursive: true, force: true });
  }
}
