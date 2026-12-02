import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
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
export type StateSource = 'option' | 'environment' | 'global' | 'git';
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
/** User-level global runtime state directory (`~/.baton`), separated from repo `.baton/policy.json` (R29.12). */
export function globalStateDir(home = process.env.BATON_HOME || homedir()) {
  return canonical(resolve(home, '.baton'));
}
/** Repo-tracked team policy file path (`.baton/policy.json`), never used as runtime state (R29.12, R33.1). */
export function repoPolicyPath(repoRoot: string) {
  return resolve(repoRoot, '.baton', 'policy.json');
}
/** True when a directory holds committed `.baton/policy.json` rather than legacy runtime state. */
export function isRepoPolicyDir(dir: string) {
  return existsSync(resolve(dir, 'policy.json')) && !existsSync(resolve(dir, 'auth.json'));
}
/**
 * R29.12: `--state`, then BATON_STATE_DIR, then global `~/.baton` when a repository contains
 * `.baton/policy.json` (or when an explicit global home is initialized), while remaining compatible
 * with existing `.baton` runtime state directories in the main Git worktree without silent migration.
 */
export function resolveState(
  explicit: string | undefined,
  cwd = process.cwd(),
  options: { homeDir?: string } = {},
): StateResolution {
  if (explicit) return { ok: true, dir: canonical(resolve(cwd, explicit)), source: 'option' };
  const env = process.env.BATON_STATE_DIR;
  if (env) return { ok: true, dir: canonical(resolve(cwd, env)), source: 'environment' };
  const globalDir = globalStateDir(options.homeDir);
  if (git(cwd, ['rev-parse', '--is-inside-work-tree']) !== 'true') {
    if (git(cwd, ['rev-parse', '--is-bare-repository']) === 'true')
      return { ok: false, reason: 'bare repository has no main worktree' };
    if (options.homeDir && existsSync(resolve(globalDir, 'auth.json')))
      return { ok: true, dir: globalDir, source: 'global' };
    return { ok: false, reason: 'not inside a Git repository' };
  }
  const common = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common || basename(common) !== '.git')
    return { ok: false, reason: 'cannot locate the main worktree of this repository' };
  const mainRoot = realpathSync(dirname(common));
  const dir = resolve(mainRoot, '.baton');
  if (isRepoPolicyDir(dir)) {
    return {
      ok: true,
      dir: globalDir,
      source: 'global',
      hint: `repository contains .baton/policy.json; using global state directory ${globalDir}`,
    };
  }
  if (
    !existsSync(resolve(dir, 'auth.json')) &&
    options.homeDir &&
    existsSync(resolve(globalDir, 'auth.json'))
  ) {
    return { ok: true, dir: globalDir, source: 'global' };
  }
  const old = resolve(cwd, '.baton');
  const hint =
    canonical(old) !== dir && existsSync(resolve(old, 'auth.json'))
      ? 'found existing state at ' + old + '; use --state ' + old + ' to keep using it'
      : undefined;
  return { ok: true, dir, source: 'git', hint };
}
export const initialized = (dir: string) => existsSync(resolve(dir, 'auth.json'));
