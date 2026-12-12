import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
} from 'node:fs';
import { dirname, join, relative, isAbsolute, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash } from '../domain/hash.js';
import type { Store } from '../store/store.js';

/**
 * Dependency cache lookup and read-only mounting for offline checks (design 15.6, R20.24～20.26).
 * Used by `Workspaces.check`, trials and Merge_Queue re-runs. Nothing here installs anything.
 */

export type DependencyEcosystem = 'npm' | 'uv';
export type DependencyCacheState = 'proposed' | 'building' | 'ready' | 'failed' | 'interrupted';

/** Manifest and lockfile names read from a stage directory (top level only). */
export const DEPENDENCY_FILES = [
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'pyproject.toml',
  'uv.lock',
] as const;
export type DependencyFileName = (typeof DEPENDENCY_FILES)[number];
/** File name -> content. Absent key means the file does not exist in the stage. */
export type DependencyFiles = Partial<Record<DependencyFileName, string>>;

export const LOCKFILE_OF: Record<DependencyEcosystem, 'package-lock.json' | 'uv.lock'> = {
  npm: 'package-lock.json',
  uv: 'uv.lock',
};
export const MANIFEST_OF: Record<DependencyEcosystem, 'package.json' | 'pyproject.toml'> = {
  npm: 'package.json',
  uv: 'pyproject.toml',
};

export interface Lockfile {
  ecosystem: DependencyEcosystem;
  path: 'package-lock.json' | 'uv.lock';
  /** sha256 of the lockfile content. */
  hash: string;
}

export interface DependencyCacheRow {
  ecosystem: DependencyEcosystem;
  lockfileHash: string;
  state: DependencyCacheState;
  path: string | null;
}

export type DependencyResolution =
  | { kind: 'none' }
  | {
      kind: 'ready';
      mounts: { ecosystem: DependencyEcosystem; lockfileHash: string; path: string }[];
    }
  | {
      kind: 'missing';
      /** Every lockfile whose cache is not ready, in ecosystem order (npm, uv). */
      missing: { ecosystem: DependencyEcosystem; lockfileHash: string }[];
    }
  | {
      kind: 'infra';
      reason: 'lockfile_missing' | 'lockfile_unsupported';
      ecosystem: DependencyEcosystem;
    };

/** Pure: supported lockfiles present in `files`, keyed by sha256 of their content (npm before uv). */
export function lockfileOf(files: DependencyFiles): Lockfile[] {
  const out: Lockfile[] = [];
  for (const ecosystem of ['npm', 'uv'] as const) {
    const path = LOCKFILE_OF[ecosystem];
    const content = files[path];
    if (content !== undefined) out.push({ ecosystem, path, hash: hash(content) });
  }
  return out;
}

/** True when package.json declares a non-empty `dependencies` or `devDependencies`. Unparseable counts as declared. */
export function packageJsonDeclaresDeps(content: string): boolean {
  let doc: unknown;
  try {
    doc = JSON.parse(content);
  } catch {
    return true;
  }
  if (!doc || typeof doc !== 'object') return true;
  const d = doc as Record<string, unknown>;
  return ['dependencies', 'devDependencies'].some((k) => {
    const v = d[k];
    return v !== undefined && (typeof v !== 'object' || v === null || Object.keys(v).length > 0);
  });
}

/**
 * True when pyproject.toml declares `[project].dependencies` with at least one entry, any
 * `[dependency-groups]` group, or `[tool.uv].dev-dependencies`. Line scanner, not a full TOML parser;
 * it errs toward "declared".
 */
export function pyprojectDeclaresDeps(content: string): boolean {
  let table = '';
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/#.*$/, '').trim();
    if (!line) continue;
    const header = /^\[\[?\s*([^\]]+?)\s*\]\]?$/.exec(line);
    if (header) {
      table = header[1].replace(/\s+/g, '').replace(/"/g, '');
      continue;
    }
    if (table === 'dependency-groups' && /^[^=]+=/.test(line)) return true;
    const key = /^([A-Za-z0-9_."-]+)\s*=\s*(.*)$/.exec(line);
    if (!key) continue;
    const name = key[1].replace(/"/g, '');
    const isDeps =
      (table === 'project' && name === 'dependencies') ||
      (table === '' && name === 'project.dependencies') ||
      (table === 'tool.uv' && name === 'dev-dependencies') ||
      (table === '' && name === 'dependency-groups');
    if (!isDeps) continue;
    // Collect the array (possibly multi-line) and look for any quoted entry.
    let value = key[2];
    let j = i;
    while (!value.includes(']') && j + 1 < lines.length) value += lines[++j].replace(/#.*$/, '');
    if (/["']/.test(value) || !/^\s*\[/.test(value)) return true;
  }
  return false;
}

/**
 * Pure lookup per design 15.6. Each ecosystem is evaluated separately so a project with `uv.lock`
 * and an unlocked package.json does not run without its Node dependencies. Precedence:
 * infra (unsupported / missing lockfile) > missing cache > ready > none.
 */
export function resolveDependencyCache(
  files: DependencyFiles,
  lockfiles: Lockfile[],
  caches: DependencyCacheRow[],
): DependencyResolution {
  const byEco = new Map(lockfiles.map((l) => [l.ecosystem, l]));
  for (const ecosystem of ['npm', 'uv'] as const) {
    if (byEco.has(ecosystem)) continue;
    if (
      ecosystem === 'npm' &&
      (files['pnpm-lock.yaml'] !== undefined || files['yarn.lock'] !== undefined)
    )
      return { kind: 'infra', reason: 'lockfile_unsupported', ecosystem };
    const manifest = files[MANIFEST_OF[ecosystem]];
    if (manifest === undefined) continue;
    const declared =
      ecosystem === 'npm' ? packageJsonDeclaresDeps(manifest) : pyprojectDeclaresDeps(manifest);
    if (declared) return { kind: 'infra', reason: 'lockfile_missing', ecosystem };
  }
  if (lockfiles.length === 0) return { kind: 'none' };
  const missing: { ecosystem: DependencyEcosystem; lockfileHash: string }[] = [];
  const mounts: { ecosystem: DependencyEcosystem; lockfileHash: string; path: string }[] = [];
  for (const l of [...lockfiles].sort((a, b) => a.ecosystem.localeCompare(b.ecosystem))) {
    const row = caches.find((c) => c.ecosystem === l.ecosystem && c.lockfileHash === l.hash);
    if (row?.state === 'ready' && row.path)
      mounts.push({ ecosystem: l.ecosystem, lockfileHash: l.hash, path: row.path });
    else missing.push({ ecosystem: l.ecosystem, lockfileHash: l.hash });
  }
  return missing.length ? { kind: 'missing', missing } : { kind: 'ready', mounts };
}

/** `<stateDir>/deps/<projectId>` — the only directory a dependency build may write. */
export function dependencyRoot(stateDir: string, projectId: string) {
  if (!/^[A-Za-z0-9._-]+$/.test(projectId) || projectId === '.' || projectId === '..')
    throw new Error('invalid project id for dependency cache');
  return join(stateDir, 'deps', projectId);
}

/** True when `child` is `parent` or lies beneath it (both already canonical). */
export function isWithin(parent: string, child: string) {
  const rel = relative(parent, child);
  return rel === '' || (!!rel && !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

export type CheckDepsInfraReason =
  | 'dependency_cache_missing'
  | 'lockfile_missing'
  | 'lockfile_unsupported';

export type PrepareCheckDepsResult =
  | {
      ok: true;
      /** Environment overrides for the check process (PATH prefix, VIRTUAL_ENV, PYTHONPATH). Empty for `none`. */
      env: Record<string, string>;
      /** Canonical cache directories mounted read-only; never add these to the writable list. */
      readOnly: string[];
    }
  | {
      ok: false;
      reason: CheckDepsInfraReason;
      lockfileHash?: string;
      ecosystem?: DependencyEcosystem;
      /** Extra diagnostic, e.g. `symlinked_manifest`, `node_modules_in_tree`, `cache_path_invalid`. */
      detail?: string;
    };

export interface DependencyCacheMissing {
  projectId: string;
  runId: string;
  ecosystem: DependencyEcosystem;
  lockfileHash: string;
  sourceRef: string;
  /** True when this call inserted the proposed row. */
  proposed: boolean;
}

export interface PrepareCheckDepsOptions {
  /** Defaults to the directory holding the store database. */
  stateDir?: string;
  /** PATH the prefix is prepended to; defaults to `process.env.PATH`. */
  basePath?: string;
  now?: () => number;
  /**
   * Called inside the same transaction after the miss is recorded.
   * TODO(16.15/needs-you): the server/workflow layer creates the "需要你" Notice here; this layer has no Notice API.
   */
  onMissing?: (miss: DependencyCacheMissing) => void;
}

/** Reads the dependency files at the top of `stageDir`. Symlinks are rejected (returns the offending name). */
export function readDependencyFiles(
  stageDir: string,
): { files: DependencyFiles } | { symlink: string } {
  const files: DependencyFiles = {};
  for (const name of DEPENDENCY_FILES) {
    const p = join(stageDir, name);
    let st;
    try {
      st = lstatSync(p);
    } catch {
      continue;
    }
    if (st.isSymbolicLink() || !st.isFile()) return { symlink: name };
    files[name] = readFileSync(p, 'utf8');
  }
  return { files };
}

export function readCaches(store: Store, projectId: string): DependencyCacheRow[] {
  return (
    store.db
      .prepare(
        'SELECT ecosystem, lockfile_hash, state, path FROM dependency_caches WHERE project_id=?',
      )
      .all(projectId) as {
      ecosystem: DependencyEcosystem;
      lockfile_hash: string;
      state: DependencyCacheState;
      path: string | null;
    }[]
  ).map((r) => ({
    ecosystem: r.ecosystem,
    lockfileHash: r.lockfile_hash,
    state: r.state,
    path: r.path,
  }));
}

/**
 * Resolves the dependency cache for one check run and mounts it read-only into `stageDir`.
 * On a miss it records a proposed row (trigger `cache_miss`) when the key has none and emits
 * `dependency_cache.missing`, all in one transaction, then returns without installing anything.
 * `sourceRef` is the git revision or `candidate:<id>` the stage was materialised from.
 */
export function prepareCheckDeps(
  store: Store,
  projectId: string,
  stageDir: string,
  sourceRef: string,
  runId: string,
  options: PrepareCheckDepsOptions = {},
): PrepareCheckDepsResult {
  return mountCheckDeps(
    stageDir,
    options.stateDir ?? dirname(store.path),
    projectId,
    readCaches(store, projectId),
    (missing) => recordMissing(store, projectId, runId, sourceRef, missing, options),
    options.basePath,
  );
}
export type MissingMount = { ecosystem: DependencyEcosystem; lockfileHash: string };
export function mountCheckDeps(
  stageDir: string,
  stateDir: string,
  projectId: string,
  caches: DependencyCacheRow[],
  missing: (rows: MissingMount[]) => void,
  basePath?: string,
): PrepareCheckDepsResult {
  const read = readDependencyFiles(stageDir);
  if ('symlink' in read)
    return {
      ok: false,
      reason: 'lockfile_unsupported',
      detail: `symlinked_manifest:${read.symlink}`,
    };
  const lockfiles = lockfileOf(read.files);
  let resolution = resolveDependencyCache(read.files, lockfiles, caches);
  if (resolution.kind === 'infra')
    return { ok: false, reason: resolution.reason, ecosystem: resolution.ecosystem };
  if (resolution.kind === 'none') return { ok: true, env: {}, readOnly: [] };

  let detail: string | undefined;
  if (resolution.kind === 'ready') {
    const invalid = resolution.mounts.find(
      (m) => !validMount(stateDir, projectId, m.ecosystem, m.path),
    );
    if (invalid) {
      detail = 'cache_path_invalid';
      resolution = {
        kind: 'missing',
        missing: [{ ecosystem: invalid.ecosystem, lockfileHash: invalid.lockfileHash }],
      };
    }
  }
  if (resolution.kind === 'missing') {
    missing(resolution.missing);
    const first = resolution.missing[0];
    return {
      ok: false,
      reason: 'dependency_cache_missing',
      ecosystem: first.ecosystem,
      lockfileHash: first.lockfileHash,
      ...(detail ? { detail } : {}),
    };
  }

  const env: Record<string, string> = {};
  const readOnly: string[] = [];
  const pathPrefix: string[] = [];
  for (const m of resolution.mounts) {
    const cache = realpathSync(m.path);
    readOnly.push(cache);
    if (m.ecosystem === 'npm') {
      try {
        mountNodeModules(cache, stageDir, npmLinkedPackages(read.files['package-lock.json']!));
      } catch (error) {
        return {
          ok: false,
          reason: 'lockfile_unsupported',
          ecosystem: 'npm',
          detail: (error as Error).message,
        };
      }
      pathPrefix.push(join(cache, 'node_modules', '.bin'));
    } else {
      const venv = join(cache, 'venv');
      pathPrefix.push(join(venv, 'bin'));
      env.VIRTUAL_ENV = venv;
      env.PYTHONPATH = `${join(stageDir, 'src')}:${stageDir}`;
    }
  }
  const base = basePath ?? process.env.PATH ?? '';
  env.PATH = [...pathPrefix, ...(base ? [base] : [])].join(':');
  return { ok: true, env, readOnly };
}

/** Local package roots tracked by npm v2/v3 locks, relative to the package root. */
export function npmLinkedPackages(lock: string): string[] {
  const packages = JSON.parse(lock).packages ?? {};
  const paths = new Set<string>();
  for (const entry of Object.values(packages) as { link?: boolean; resolved?: string }[]) {
    if (entry.link !== true) continue;
    const path = entry.resolved;
    if (
      typeof path !== 'string' ||
      !Object.hasOwn(packages, path) ||
      path.includes('\\') ||
      path
        .split('/')
        .some(
          (part) =>
            !part ||
            part === '.' ||
            part === '..' ||
            part === '.git' ||
            part === 'node_modules' ||
            /[\x00-\x1f]/.test(part),
        )
    ) {
      throw new Error('unsupported npm link target');
    }
    paths.add(path);
  }
  return [...paths].sort();
}

/** Ordinary packages stay in the cache. npm workspace links must resolve to the code under test. */
function mountNodeModules(cache: string, stage: string, workspaces: string[]) {
  const roots = ['', ...workspaces];
  const stageRoot = realpathSync(stage);
  const links = new Map<string, string>();
  for (const rel of roots) {
    const target = join(stageRoot, rel);
    if (realpathSync(target) !== target || !lstatSync(target).isDirectory())
      throw new Error('invalid_workspace');
    if (existsLink(join(target, 'node_modules'))) throw new Error('node_modules_in_tree');
    if (rel) links.set(join(cache, rel), target);
  }
  function mountLevel(src: string, dest: string, scoped: boolean) {
    mkdirSync(dest);
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const from = join(src, entry.name);
      const to = join(dest, entry.name);
      if (!scoped && entry.name.startsWith('@') && entry.isDirectory()) mountLevel(from, to, true);
      else symlinkSync((entry.isSymbolicLink() && links.get(realpathSync(from))) || from, to);
    }
  }
  for (const rel of roots) {
    const src = join(cache, rel, 'node_modules');
    if (!existsSync(src)) continue;
    if (realpathSync(src) !== src) throw new Error('invalid_dependency_tree');
    const dest = join(stageRoot, rel, 'node_modules');
    if (workspaces.length) mountLevel(src, dest, false);
    else symlinkSync(src, dest, 'dir');
  }
}

function existsLink(p: string) {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** The ready path must canonically resolve under `<stateDir>/deps/<projectId>/` and hold the expected tree. */
function validMount(
  stateDir: string,
  projectId: string,
  ecosystem: DependencyEcosystem,
  path: string,
) {
  try {
    const root = realpathSync(dependencyRoot(stateDir, projectId));
    const real = realpathSync(path);
    if (real === root || !isWithin(root, real)) return false;
    const inner = join(real, ecosystem === 'npm' ? 'node_modules' : 'venv');
    if (!existsSync(inner)) return false;
    return isWithin(root, realpathSync(inner));
  } catch {
    return false;
  }
}

export function recordMissing(
  store: Store,
  projectId: string,
  runId: string,
  sourceRef: string,
  missing: { ecosystem: DependencyEcosystem; lockfileHash: string }[],
  options: PrepareCheckDepsOptions,
) {
  const now = (options.now ?? Date.now)();
  store.tx(() => {
    for (const m of missing) {
      const inserted = store.sql(
        `INSERT OR IGNORE INTO dependency_caches(project_id, lockfile_hash, ecosystem, state, trigger, source_ref, created_at, updated_at)
         VALUES (?,?,?,'proposed','cache_miss',?,?,?)`,
        projectId,
        m.lockfileHash,
        m.ecosystem,
        sourceRef,
        now,
        now,
      );
      const proposed = Number(inserted.changes) > 0;
      store.sql(
        'INSERT OR IGNORE INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
        `dependency_cache.missing:${runId}:${m.ecosystem}:${m.lockfileHash}:${randomUUID()}`,
        projectId,
        null,
        'dependency_cache.missing',
        JSON.stringify({
          runId,
          ecosystem: m.ecosystem,
          lockfileHash: m.lockfileHash,
          sourceRef,
          proposed,
        }),
      );
      options.onMissing?.({
        projectId,
        runId,
        ecosystem: m.ecosystem,
        lockfileHash: m.lockfileHash,
        sourceRef,
        proposed,
      });
    }
  });
}
