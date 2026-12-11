import { spawnSync } from 'node:child_process';
import { arch, platform, release } from 'node:os';
import { lstatSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hash } from '../domain/hash.js';

const testPath =
  /(?:^|\/)(?:tests?|__tests__|specs?|fixtures)(?:\/|$)|(?:^|\/)test_[^/]+\.(?:py|rb)$|[._-](?:test|spec)\.[^/]+$/i;
const configPath =
  /(?:^|\/)(?:package(?:-lock)?\.json|pyproject\.toml|uv\.lock|conftest\.py|pytest\.ini|(?:vitest|vite|jest|babel|tsconfig)\.config\.[^/]+|tsconfig\.json)$/i;

export interface OracleOverlay {
  path: string;
  entry: string;
}

export function addedOracleFiles(
  repo: string,
  base: string,
  tree: string,
  declared: string[],
): OracleOverlay[] {
  if (!declared.length) return [];
  const diff = spawnSync(
    'git',
    [
      '-C',
      repo,
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      '--name-only',
      '--diff-filter=A',
      '-z',
      base,
      tree,
      '--',
    ],
    { encoding: 'utf8', timeout: 10000 },
  );
  if (diff.status !== 0) return [];
  const added = new Set(diff.stdout.split('\0'));
  const result: OracleOverlay[] = [];
  for (const path of new Set(declared)) {
    if (!added.has(path) || !testPath.test(path) || !safeOraclePath(path)) continue;
    const ls = spawnSync(
      'git',
      ['-C', repo, '--literal-pathspecs', 'ls-tree', '-z', tree, '--', path],
      { encoding: 'utf8', timeout: 10000 },
    );
    const [entry, name] = ls.stdout?.split('\t') ?? [];
    if (ls.status === 0 && name === path + '\0' && /^100644 blob [a-f0-9]{40,64}$/.test(entry))
      result.push({ path, entry });
  }
  return result;
}

function safeOraclePath(path: string) {
  return path.split('/').every((p) => /^[\w.-]+$/.test(p) && !['.', '..', '.git'].includes(p));
}

/** Before running the checker, install only new, explicitly bound test blobs in the base extraction. */
export function installOracleFiles(repo: string, cwd: string, files: OracleOverlay[]) {
  for (const { path, entry } of files) {
    if (
      !safeOraclePath(path) ||
      !testPath.test(path) ||
      !/^100644 blob [a-f0-9]{40,64}$/.test(entry)
    )
      throw new Error('invalid oracle overlay');
    const parts = path.split('/'),
      name = parts.pop()!;
    let parent = realpathSync(cwd);
    for (const part of parts) {
      parent = join(parent, part);
      const st = lstatSync(parent, { throwIfNoEntry: false });
      if (!st) mkdirSync(parent);
      else if (!st.isDirectory()) throw new Error('oracle parent is not a snapshot directory');
    }
    const blob = spawnSync('git', ['-C', repo, 'cat-file', 'blob', entry.split(' ')[2]], {
      timeout: 10000,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (blob.status !== 0) throw new Error('oracle blob unavailable');
    writeFileSync(join(parent, name), blob.stdout, { flag: 'wx', mode: 0o644 });
  }
}

export function oracleInputs(
  repo: string,
  tree: string,
  argv: string[],
  declared: string[],
  overlay: OracleOverlay[] = [],
) {
  const rows = spawnSync('git', ['-C', repo, 'ls-tree', '-rz', tree], {
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (rows.status !== 0) return null;
  const inputs = new Map<string, string>();
  const command = argv.join(' ');
  const argumentsAsPaths = new Set(command.split(/[\s'"]+/).map((arg) => arg.replace(/^\.\//, '')));
  let hasTest = /(?:^|\/|\s)(?:python[\d.]*\s+(?:-B\s+)?-c|node\s+(?:-e|--eval))\s/.test(command);
  for (const row of rows.stdout.split('\0')) {
    const tab = row.indexOf('\t');
    if (tab < 0) continue;
    const path = row.slice(tab + 1);
    const test = testPath.test(path) || declared.includes(path) || argumentsAsPaths.has(path);
    if (!test && !configPath.test(path)) continue;
    if (!/^100(?:644|755) blob /.test(row)) return null;
    inputs.set(path, row.slice(0, tab));
    if (test) hasTest = true;
  }
  for (const { path, entry } of overlay) {
    inputs.set(path, entry);
    hasTest = true;
  }
  if (!hasTest || declared.some((path) => !inputs.has(path))) return null;
  return hash(JSON.stringify([argv, [...inputs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))]));
}

export function acceptanceEnvironment(
  cwd: string,
  argv: string[],
  env: Record<string, string>,
  mounts: string[],
) {
  const normalized = Object.entries(env)
    .sort()
    .map(([k, v]) => [k, v.replaceAll(cwd, '<snapshot>')]);
  // Absolute tool identities supplement the confirmed command and read-only dependency cache keys.
  const tools = [
    argv[0],
    ...(argv[0] === '/bin/sh' && argv[1] === '-c'
      ? [argv[2]?.match(/^\s*(\/[\w/.+-]+)/)?.[1]]
      : []),
  ]
    .filter((p): p is string => !!p && p.startsWith('/'))
    .map((p) => {
      try {
        const path = realpathSync(p),
          s = statSync(path);
        return [path, s.size, s.mtimeMs];
      } catch {
        return [p, null];
      }
    });
  return hash(
    JSON.stringify([
      'offline-check-v1',
      platform(),
      arch(),
      release(),
      process.env.PATH,
      mounts,
      normalized,
      tools,
    ]),
  );
}
