import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
/**
 * Repository root of this Baton installation: the nearest parent whose package.json is the Baton
 * workspace root. Runtime paths (harness, Web build, work/) are resolved from here.
 */
export function installRoot() {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const pkg = resolve(dir, 'package.json');
    if (existsSync(pkg) && JSON.parse(readFileSync(pkg, 'utf8')).name === '@baton/monorepo')
      return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error('Baton installation root not found');
    dir = parent;
  }
}
export function batonVersion() {
  const pkg = resolve(installRoot(), 'apps/server/package.json');
  return JSON.parse(readFileSync(pkg, 'utf8')).version as string;
}
export type StateSource = 'option' | 'environment' | 'git';
export type StateResolution =
  | { ok: true; dir: string; source: StateSource; hint?: string }
  | { ok: false; reason: string };
function git(cwd: string, args: string[]) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? r.stdout.trim() : null;
}
/** Canonical path even when the leaf does not exist yet (never creates it). */
function canonical(path: string) {
  const parent = dirname(path);
  return existsSync(parent) ? resolve(realpathSync(parent), basename(path)) : path;
}
/**
 * R29.12: `--state`, then BATON_STATE_DIR, then `.baton` in the main worktree of the current Git
 * repository. Linked worktrees resolve through the Git common directory to the same instance.
 */
export function resolveState(explicit: string | undefined, cwd = process.cwd()): StateResolution {
  if (explicit) return { ok: true, dir: canonical(resolve(cwd, explicit)), source: 'option' };
  const env = process.env.BATON_STATE_DIR;
  if (env) return { ok: true, dir: canonical(resolve(cwd, env)), source: 'environment' };
  if (git(cwd, ['rev-parse', '--is-inside-work-tree']) !== 'true') {
    if (git(cwd, ['rev-parse', '--is-bare-repository']) === 'true')
      return { ok: false, reason: 'bare repository has no main worktree' };
    return { ok: false, reason: 'not inside a Git repository' };
  }
  const common = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common || basename(common) !== '.git')
    return { ok: false, reason: 'cannot locate the main worktree of this repository' };
  const dir = resolve(realpathSync(dirname(common)), '.baton');
  const old = resolve(cwd, '.baton');
  const hint =
    canonical(old) !== dir && existsSync(resolve(old, 'auth.json'))
      ? 'found existing state at ' + old + '; use --state ' + old + ' to keep using it'
      : undefined;
  return { ok: true, dir, source: 'git', hint };
}
export const initialized = (dir: string) => existsSync(resolve(dir, 'auth.json'));
