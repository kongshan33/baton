import { harnessPython } from '../domain/harness-python.js';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ownerTokenFile } from '../server/auth.js';
import { PROTOCOL_VERSION, findService } from '../server/discovery.js';
import type { Principal } from '../server/types.js';
import { initialized, installRoot, type StateResolution } from './state.js';
export interface Check {
  id: string;
  required: boolean;
  status: 'pass' | 'fail' | 'warn' | 'skip';
  detail: string;
  fix?: string;
}
const engines = { min: [24, 15, 0], below: 25 };
function nodeVersionOk(version: string) {
  const [a, b, c] = version.replace(/^v/, '').split('.').map(Number);
  if (a !== engines.min[0]) return a > engines.min[0] && a < engines.below;
  return b > engines.min[1] || (b === engines.min[1] && c >= engines.min[2]);
}
function run(command: string, args: string[]) {
  const r = spawnSync(command, args, { encoding: 'utf8', timeout: 10000 });
  return r.status === 0 ? r.stdout.trim() : null;
}
/** Read-only environment and configuration checks; never starts the service or calls a model. */
export async function doctor(state: StateResolution): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (c: Check) => checks.push(c);
  add({
    id: 'node',
    required: true,
    status: nodeVersionOk(process.version) ? 'pass' : 'fail',
    detail: 'Node ' + process.version + ' (requires >=24.15.0 <25)',
    fix: 'install Node 24.15 or later 24.x',
  });
  let fts5 = true;
  try {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE VIRTUAL TABLE probe USING fts5(text)');
    db.close();
  } catch {
    fts5 = false;
  }
  add({
    id: 'sqlite_fts5',
    required: true,
    status: fts5 ? 'pass' : 'fail',
    detail: fts5 ? 'node:sqlite with FTS5' : 'this Node build lacks SQLite FTS5',
    fix: 'use the official Node 24 build',
  });
  const git = run('git', ['--version']);
  add({
    id: 'git',
    required: true,
    status: git ? 'pass' : 'fail',
    detail: git ?? 'git not found',
    fix: 'install Git',
  });
  const root = installRoot();
  const python = harnessPython(root);
  const psutil = existsSync(python)
    ? run(python, [
        '-c',
        'import psutil,sys;print("Python "+sys.version.split()[0]+", psutil "+psutil.__version__)',
      ])
    : null;
  add({
    id: 'supervisor_python',
    required: true,
    status: psutil ? 'pass' : 'fail',
    detail: psutil ? python + ' (' + psutil + ')' : python + ' missing or lacks psutil',
    fix: 'see packages/harness/SETUP.md to create work/p0/venv, or set BATON_PYTHON',
  });
  const worker = resolve(root, 'packages/harness/runtime/worker.py');
  add({
    id: 'supervisor_worker',
    required: true,
    status: existsSync(worker) ? 'pass' : 'fail',
    detail: worker,
    fix: 'restore packages/harness/runtime/ from the repository',
  });
  const webIndex = resolve(root, 'apps/web/dist/index.html');
  add({
    id: 'web_console',
    required: true,
    status: existsSync(webIndex) ? 'pass' : 'fail',
    detail: existsSync(webIndex)
      ? 'built at ' + resolve(root, 'apps/web/dist')
      : 'Web console is not built',
    fix: 'run `npm run build` in the Baton directory',
  });
  if (!state.ok) {
    add({
      id: 'state',
      required: true,
      status: 'fail',
      detail: 'no state directory: ' + state.reason,
      fix: 'run inside a Git repository, or pass --state <dir>',
    });
    return checks;
  }
  if (!initialized(state.dir)) {
    add({
      id: 'state',
      required: true,
      status: 'fail',
      detail: state.dir + ' is not initialized (no auth.json)',
      fix: 'register integrations, then `npm run ui -- init ' + state.dir + ' <config.json>`',
    });
    return checks;
  }
  let owner: Principal | undefined;
  try {
    const principals = JSON.parse(
      readFileSync(resolve(state.dir, 'auth.json'), 'utf8'),
    ) as Principal[];
    owner = principals.find((p) => p.role === 'owner');
  } catch {
    // Reported below.
  }
  const tokenMode = owner
    ? (() => {
        try {
          return statSync(ownerTokenFile(state.dir)).mode & 0o777;
        } catch {
          return null;
        }
      })()
    : null;
  add({
    id: 'state',
    required: true,
    status: owner && tokenMode !== null ? (tokenMode & 0o077 ? 'warn' : 'pass') : 'fail',
    detail: !owner
      ? 'auth.json unreadable or has no owner identity'
      : tokenMode === null
        ? 'owner token file missing'
        : state.dir + (tokenMode & 0o077 ? ' (owner token readable by others)' : ''),
    fix: tokenMode !== null && tokenMode & 0o077 ? 'chmod 600 the token file' : undefined,
  });
  const service = await findService(state.dir);
  add({
    id: 'service',
    required: true,
    status: service.status === 'running' || service.status === 'stopped' ? 'pass' : 'fail',
    detail:
      service.status === 'running'
        ? 'running at ' + service.discovery.url + ' (' + service.lifecycle + ')'
        : service.status === 'stopped'
          ? 'not running'
          : service.status === 'mismatch'
            ? 'protocol ' + service.discovery.protocolVersion + ', CLI expects ' + PROTOCOL_VERSION
            : 'pid ' + service.discovery.pid + ' alive but unreachable: ' + service.reason,
    fix:
      service.status === 'mismatch'
        ? 'stop the old service, then `baton start`'
        : service.status === 'unreachable'
          ? 'inspect `baton logs`; do not delete service.json while pid ' +
            service.discovery.pid +
            ' is alive'
          : undefined,
  });
  if (service.status === 'running') {
    let detail = 'no projects';
    let status: Check['status'] = 'pass';
    try {
      const token = readFileSync(ownerTokenFile(state.dir), 'utf8').trim();
      const r = await fetch(new URL('/api', service.discovery.url), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ method: 'agents_list', params: {} }),
        signal: AbortSignal.timeout(10000),
      });
      const agents = (await r.json()) as { id: string; developer: boolean; reviewer: boolean }[];
      if (!r.ok) throw new Error('agents_list failed');
      if (agents.length) {
        detail = agents
          .map(
            (a) => a.id + ': ' + (a.developer ? 'developer ' : '') + (a.reviewer ? 'reviewer' : ''),
          )
          .join('; ');
        if (agents.some((a) => !a.developer && !a.reviewer)) status = 'warn';
      }
    } catch (e) {
      status = 'warn';
      detail = e instanceof Error ? e.message : 'agents_list failed';
    }
    add({
      id: 'integrations',
      required: false,
      status,
      detail: 'recorded evidence only: ' + detail,
      fix:
        status === 'warn'
          ? 'an integration without a role needs recertification (binary or version changed)'
          : undefined,
    });
  } else
    add({
      id: 'integrations',
      required: false,
      status: 'skip',
      detail: 'service not running; capability evidence is read through the service',
      fix: '`baton start`, then rerun `baton doctor`',
    });
  return checks;
}
