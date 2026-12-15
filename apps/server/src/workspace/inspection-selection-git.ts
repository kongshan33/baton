import { spawnSync } from 'node:child_process';
import fs, {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { hash } from '../domain/hash.js';
import { Conflict } from '../domain/types.js';
import type { Store } from '../store/store.js';
import {
  inspectionInventory,
  inspectionLimits as limits,
  inspectionObjectId,
  inspectionObjects,
} from './inspection.js';

export const decode = (bytes: Buffer) =>
  new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
export const compare = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
export function requireSelection(ok: unknown): asserts ok {
  if (!ok) throw new Conflict('inspection_selection_invalid');
}
export function unchanged(ok: unknown): asserts ok {
  if (!ok) throw new Conflict('inspection_selection_changed');
}
export function within(parent: string, path: string) {
  const rel = relative(parent, path);
  return rel !== '..' && !rel.startsWith('..' + sep);
}

const MiB = 1024 * 1024;
const maximumIndex = 8 * MiB;

// Bind a regular file by its descriptor, not just by a previously checked name.
// Opening a replaced symlink or FIFO must neither follow a target nor block a tick.
export function readRegular(path: string, limit: number) {
  const before = lstatSync(path, { bigint: true });
  requireSelection(
    before.isFile() && before.nlink === 1n && before.size <= limit && realpathSync(path) === path,
  );
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    function check(s: typeof before) {
      unchanged(
        s.dev === before.dev &&
          s.ino === before.ino &&
          s.mode === before.mode &&
          s.size === before.size &&
          s.mtimeNs === before.mtimeNs &&
          s.ctimeNs === before.ctimeNs &&
          s.nlink === 1n,
      );
    }
    check(fstatSync(fd, { bigint: true }));
    const bytes = Buffer.alloc(Number(before.size));
    for (let offset = 0; offset < bytes.length; ) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      unchanged(n > 0);
      offset += n;
    }
    check(fstatSync(fd, { bigint: true }));
    check(lstatSync(path, { bigint: true }));
    unchanged(realpathSync(path) === path);
    return { bytes, executable: Boolean(before.mode & 0o100n) };
  } finally {
    closeSync(fd);
  }
}

type Repo = ReturnType<typeof inspectionObjects>;
function head(repo: Repo) {
  const ref = decode(
    repo.git(['rev-parse', '--symbolic-full-name', 'HEAD'], 2048, undefined, true),
  ).replace(/\n$/, '');
  const branch = ref.slice('refs/heads/'.length);
  const commit = repo.branches().get(branch);
  unchanged(ref === 'refs/heads/' + branch && commit);
  requireSelection(decode(repo.git(['cat-file', '-t', commit])) === 'commit\n');
  const raw = repo.git(['cat-file', 'commit', commit], MiB);
  const tree = raw.toString('latin1', 5, raw.indexOf(10));
  requireSelection(
    inspectionObjectId('commit', raw, commit.length) === commit &&
      raw.subarray(0, 5).toString() === 'tree ' &&
      tree.length === commit.length &&
      /^[0-9a-f]+$/.test(tree),
  );
  return { branch, commit, tree };
}

function checkout(repo: Repo) {
  const dir = decode(repo.git(['rev-parse', '--absolute-git-dir'], 8192, undefined, true)).replace(
    /\n$/,
    '',
  );
  requireSelection(
    realpathSync(dir) === dir &&
      (dir === repo.common || dirname(dir) === join(repo.common, 'worktrees')),
  );
  // An arbitrary external ignore list is not safe to open or silently bypass.
  const config = repo.git(['config', '--name-only', '--null', '--list'], MiB, undefined, true);
  requireSelection(!config.toString('latin1').split('\0').includes('core.excludesfile'));
  const exclude = join(repo.common, 'info', 'exclude');
  return {
    dir,
    index: readRegular(join(dir, 'index'), maximumIndex).bytes,
    ignore: lstatSync(exclude, { throwIfNoEntry: false }) ? readRegular(exclude, MiB).bytes : null,
  };
}

// Store holds an exclusive controller lock and selection operations are
// synchronous. A previous controller can leave scratch on abrupt termination.
// Reclaim only this database's marked directory, never a prefix match.
function scratch(store: Store, repo: Repo) {
  const dir = join(dirname(store.path), 'inspection-selection-' + hash(store.path));
  for (const source of [repo.root, repo.common])
    requireSelection(!within(source, dir) && !within(dir, source));
  const marker = join(dir, 'owner');
  function identity() {
    const s = lstatSync(dir, { bigint: true });
    requireSelection(
      s.isDirectory() &&
        Number(s.uid) === process.getuid?.() &&
        (s.mode & 0o7777n) === 0o700n &&
        realpathSync(dir) === dir,
    );
    return hash(JSON.stringify([store.path, String(s.dev), String(s.ino)]));
  }
  function clean(expected: string) {
    requireSelection(
      identity() === expected && readRegular(marker, 64).bytes.toString() === expected,
    );
    fs.rmSync(dir, { recursive: true });
  }
  if (lstatSync(dir, { throwIfNoEntry: false })) clean(identity());
  mkdirSync(dir, { mode: 0o700 });
  const owner = identity();
  writeFileSync(marker, owner, { flag: 'wx', mode: 0o600, flush: true });
  return { dir, clean: () => clean(owner) };
}

// Do not expose the source index to any Git command. Only inspect its bounded
// copy. The private repository has no user configuration, filters or hooks.
// The source object directory is a read-only alternate, never a write target.
export function withSelectionGit<T>(
  store: Store,
  projectId: string,
  fn: (git: SelectionGit) => T,
): T {
  const repo = inspectionObjects(store, projectId);
  const base = head(repo);
  const original = checkout(repo);
  const { dir, clean } = scratch(store, repo);
  try {
    const objects = join(dir, 'objects');
    for (const name of ['objects', 'refs', 'info']) mkdirSync(join(dir, name), { mode: 0o700 });
    const put = (name: string, body: string | Buffer) =>
      writeFileSync(join(dir, name), body, { flag: 'wx', mode: 0o600 });
    put('HEAD', 'ref: refs/heads/selection\n');
    if (base.commit.length === 64)
      put('config', '[core]\nrepositoryformatversion = 1\n[extensions]\nobjectformat = sha256\n');
    put('original', original.index);
    if (original.ignore) put('info/exclude', original.ignore);
    const deadline = Date.now() + 10000;
    function run(args: string[], listing = false) {
      const timeout = deadline - Date.now();
      requireSelection(timeout > 0);
      const result = spawnSync(
        '/usr/bin/git',
        [
          '--no-pager',
          '--literal-pathspecs',
          '--no-optional-locks',
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'core.fsmonitor=false',
          '-c',
          'core.untrackedCache=false',
          '-c',
          'core.attributesFile=/dev/null',
          '--git-dir=' + dir,
          '--work-tree=' + (listing ? repo.root : dir),
          ...args,
        ],
        {
          cwd: listing ? repo.root : dir,
          timeout,
          maxBuffer: maximumIndex,
          env: {
            PATH: '/usr/bin:/bin',
            LC_ALL: 'C',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_ATTR_NOSYSTEM: '1',
            GIT_NO_REPLACE_OBJECTS: '1',
            GIT_NO_LAZY_FETCH: '1',
            GIT_ALLOW_PROTOCOL: '',
            GIT_TERMINAL_PROMPT: '0',
            GIT_INDEX_FILE: join(dir, listing ? 'original' : 'index'),
            GIT_OBJECT_DIRECTORY: objects,
            GIT_ALTERNATE_OBJECT_DIRECTORIES: JSON.stringify(join(repo.common, 'objects')),
          },
        },
      );
      requireSelection(!result.error && result.status === 0);
      return decode(result.stdout);
    }
    const git: SelectionGit = {
      repo,
      base,
      objects,
      files: inspectionInventory(repo, base.tree),
      list: (args) =>
        run(['ls-files', '-z', ...args], true)
          .split('\0')
          .filter(Boolean),
      run,
    };
    const result = fn(git);
    const current = inspectionObjects(store, projectId);
    const end = head(current);
    const final = checkout(current);
    unchanged(
      current.repositoryDigest === repo.repositoryDigest &&
        end.commit === base.commit &&
        end.branch === base.branch &&
        final.dir === original.dir &&
        final.index.equals(original.index) &&
        (original.ignore === null ? final.ignore === null : final.ignore?.equals(original.ignore)),
    );
    return result;
  } finally {
    clean();
  }
}

export type SelectionGit = {
  repo: Repo;
  base: ReturnType<typeof head>;
  objects: string;
  files: ReturnType<typeof inspectionInventory>;
  list(args: string[]): string[];
  run(args: string[]): string;
};

// Read immutable blob bytes without checking out a worktree or invoking a filter.
export function blobs(git: SelectionGit, ids: Iterable<string>) {
  const keys = [...new Set(ids)];
  const data = new Map<string, Buffer>();
  if (!keys.length) return data;
  requireSelection(
    keys.length <= limits.entries &&
      keys.every((id) => id.length === git.base.commit.length && /^[a-f0-9]+$/.test(id)),
  );
  const output = git.repo.git(
    ['cat-file', '--batch'],
    limits.bytes + 2 * MiB,
    keys.join('\n') + '\n',
  );
  let pos = 0,
    total = 0;
  for (const key of keys) {
    const end = output.indexOf(10, pos);
    requireSelection(end > pos && end - pos < 100);
    const [oid, kind, length] = output.toString('ascii', pos, end).split(' ');
    const size = Number(length);
    total += size;
    requireSelection(
      oid === key &&
        kind === 'blob' &&
        Number.isSafeInteger(size) &&
        size >= 0 &&
        size <= limits.blob &&
        total <= limits.bytes,
    );
    const body = output.subarray(end + 1, end + 1 + size);
    pos = end + size + 2;
    requireSelection(
      output[pos - 1] === 10 && inspectionObjectId('blob', body, key.length) === key,
    );
    data.set(key, body);
  }
  requireSelection(pos === output.length);
  return data;
}
