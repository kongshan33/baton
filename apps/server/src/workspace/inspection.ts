import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { hash } from '../domain/hash.js';
import { scan } from '../domain/secrets.js';
import {
  Conflict,
  type InspectionCommit,
  type InspectionFreshness,
  type InspectionPlan,
  type InspectionSelection,
} from '../domain/types.js';
import type { Store } from '../store/store.js';

const MiB = 1024 * 1024;
const limits = { entries: 16_384, bytes: 128 * MiB, blob: 16 * MiB, depth: 64, changes: 2048 };
const validOid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const decode = (bytes: Buffer) =>
  new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
function requireSafe(ok: unknown): asserts ok {
  if (!ok) throw new Conflict('inspection_source_unsupported');
}

// A Git failure can include local paths, repository configuration or arbitrary blob bytes.
function safe<T>(operation: () => T): T {
  try {
    return operation();
  } catch (error) {
    if (error instanceof Conflict) throw error;
    throw new Conflict('inspection_source_unavailable');
  }
}

function validBranch(name: string) {
  return (
    name.length <= 512 &&
    name === name.trim() &&
    !scan(name, []).length &&
    !/^(?:-|refs\/|HEAD$|@$)|[\0-\x20\x7f~^:?*[\]\\]|\.\.|@\{|\.$/.test(name) &&
    name.split('/').every((part) => part && !part.startsWith('.') && !part.endsWith('.lock'))
  );
}

function repository(store: Store, projectId: string) {
  const row = store.db
    .prepare(
      "SELECT repo_path,git_common_dir,target_branch FROM projects WHERE id=? AND lifecycle='active' AND repo_status='ok'",
    )
    .get(projectId);
  const path = row?.repo_path,
    registered = row?.git_common_dir;
  requireSafe(
    typeof path === 'string' &&
      isAbsolute(path) &&
      typeof registered === 'string' &&
      isAbsolute(registered),
  );
  const root = realpathSync(path),
    common = realpathSync(registered);
  requireSafe(lstatSync(registered).isDirectory() && lstatSync(path).isDirectory());
  const objects = join(common, 'objects');
  requireSafe(
    lstatSync(objects).isDirectory() &&
      !existsSync(join(objects, 'info', 'alternates')) &&
      !existsSync(join(objects, 'info', 'http-alternates')),
  );
  const repositoryDigest = hash(
    JSON.stringify([
      projectId,
      ...[root, common, objects].map((p) => {
        const { dev, ino } = lstatSync(p, { bigint: true });
        return [p, String(dev), String(ino)];
      }),
    ]),
  );

  // Run object plumbing as a bare repository. Never borrow the checkout, index,
  // shell, credential helpers, global filters, lazy fetch or replacement refs.
  const deadline = Date.now() + 10_000;
  const env = {
    PATH: '/usr/bin:/bin',
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_NO_LAZY_FETCH: '1',
    GIT_INDEX_FILE: join(dirname(store.path), 'unused-index-' + randomUUID()),
    GIT_ALLOW_PROTOCOL: '',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
  };
  function git(args: string[], maxBuffer = 8 * MiB, input?: string, probe = false) {
    const timeout = deadline - Date.now();
    requireSafe(timeout > 0);
    const r = spawnSync(
      '/usr/bin/git',
      [
        '--no-pager',
        '--literal-pathspecs',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.attributesFile=/dev/null',
        ...(probe ? [] : ['--bare', '--git-dir=' + common]),
        ...args,
      ],
      { cwd: probe ? root : common, env, timeout, maxBuffer, input },
    );
    requireSafe(!r.error && r.status === 0);
    return r.stdout;
  }
  const identity = decode(
    git(
      ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'],
      16384,
      undefined,
      true,
    ),
  ).split('\n');
  requireSafe(
    identity.length === 3 &&
      realpathSync(identity[0]) === root &&
      realpathSync(identity[1]) === common,
  );
  function branches() {
    const out = decode(
      git(
        [
          'for-each-ref',
          '--sort=refname',
          '--format=%(refname)%00%(objectname)%00%(symref)',
          'refs/heads/',
        ],
        MiB,
      ),
    );
    const heads = new Map<string, string>();
    for (const line of out.split('\n')) {
      if (!line) continue;
      const [ref, oid, symbolic] = line.split('\0');
      if (!ref.startsWith('refs/heads/') || symbolic) continue;
      const name = ref.slice('refs/heads/'.length);
      if (validBranch(name) && validOid.test(oid)) heads.set(name, oid);
    }
    return heads;
  }
  return { git, branches, root, common, target: row?.target_branch, repositoryDigest };
}
type Repo = ReturnType<typeof repository>;

// Shared read-only Git plumbing. Selection code owns its private index and copy.
export {
  repository as inspectionObjects,
  inventory as inspectionInventory,
  objectId as inspectionObjectId,
  limits as inspectionLimits,
  validName as inspectionName,
};

export function inspectionRepository(store: Store, projectId: string) {
  return safe(() => {
    const repo = repository(store, projectId);
    const heads = repo.branches();
    return {
      branches: [...heads.keys()],
      defaultBase: typeof repo.target === 'string' && heads.has(repo.target) ? repo.target : null,
      repositoryDigest: repo.repositoryDigest,
    };
  });
}

function objectId(kind: 'commit' | 'tree' | 'blob', body: Buffer, width: number) {
  return createHash(width === 40 ? 'sha1' : 'sha256')
    .update(kind + ' ' + body.length + '\0')
    .update(body)
    .digest('hex');
}
function commit(repo: Repo, id: string) {
  requireSafe(validOid.test(id) && decode(repo.git(['cat-file', '-t', id])) === 'commit\n');
  const raw = repo.git(['cat-file', 'commit', id], MiB);
  requireSafe(objectId('commit', raw, id.length) === id);
  const end = raw.indexOf('\n\n');
  requireSafe(end > 0);
  const headers = raw.subarray(0, end).toString('latin1').split('\n');
  const tree = headers[0].slice(5);
  requireSafe(headers[0].startsWith('tree ') && validOid.test(tree) && tree.length === id.length);
  return { tree, parents: headers.filter((h) => h.startsWith('parent ')).map((h) => h.slice(7)) };
}

type Source = Pick<InspectionPlan, 'projectId' | 'repositoryDigest' | 'source'>;
export function inspectionParent(store: Store, plan: Source) {
  try {
    const repo = repository(store, plan.projectId);
    const { tree, parents } = commit(repo, plan.source.commit);
    if (
      plan.repositoryDigest !== repo.repositoryDigest ||
      tree !== plan.source.tree ||
      parents.length !== 1
    )
      return null;
    const [id] = parents;
    return validOid.test(id) && decode(repo.git(['cat-file', '-t', id])) === 'commit\n' ? id : null;
  } catch {
    return null;
  }
}

function validName(name: string) {
  return (
    !!name &&
    !/[\0-\x1f\x7f:\\]/.test(name) &&
    !/[ .]$/.test(name) &&
    !/^\.git$/i.test(name) &&
    !scan(name, []).length
  );
}
interface Blob {
  oid: string;
  size: number;
  executable: boolean;
}
function inventory(repo: Repo, tree: string) {
  requireSafe(validOid.test(tree) && decode(repo.git(['cat-file', '-t', tree])) === 'tree\n');
  const files = new Map<string, Blob>();
  const aliases = new Map<string, string>();
  let total = 0;
  for (const line of decode(repo.git(['ls-tree', '-rlz', tree])).split('\0')) {
    if (!line) continue;
    // Refuse symlinks, gitlinks, missing objects, non-UTF8 paths and files
    // which would collapse into one on a case-insensitive filesystem.
    const m = /^(100644|100755) blob ([0-9a-f]+) +(\d+)\t(.+)$/.exec(line);
    requireSafe(m);
    const [, mode, oid, length, path] = m;
    const size = Number(length);
    const parts = path.split('/');
    total += size;
    requireSafe(
      oid.length === tree.length &&
        size <= limits.blob &&
        total <= limits.bytes &&
        !files.has(path) &&
        path.length <= 2048 &&
        parts.length <= limits.depth,
    );
    let prefix = '';
    for (const part of parts) {
      requireSafe(validName(part));
      prefix += '/' + part;
      const folded = prefix.normalize('NFC').toLowerCase();
      requireSafe(!aliases.has(folded) || aliases.get(folded) === prefix);
      aliases.set(folded, prefix);
      requireSafe(aliases.size <= limits.entries);
    }
    files.set(path, { oid, size, executable: mode === '100755' });
  }
  return files;
}

function diffArgs(base: string, source: string, format: string[]) {
  requireSafe(validOid.test(base) && validOid.test(source));
  return [
    'diff-tree',
    '--no-commit-id',
    '-r',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '--diff-algorithm=myers',
    '--ignore-submodules=none',
    '--find-renames=50%',
    '-l256',
    '-O/dev/null',
    ...format,
    base,
    source,
    '--',
  ];
}

function snapshot(
  repo: Repo,
  base: InspectionCommit,
  source: InspectionCommit,
  current = inventory(repo, source.tree),
) {
  const old = inventory(repo, base.tree);
  const changes = new Set([...old.keys(), ...current.keys()]);
  for (const path of changes) {
    const a = old.get(path),
      b = current.get(path);
    if (a && b && a.oid === b.oid && a.executable === b.executable) changes.delete(path);
  }
  requireSafe(changes.size && changes.size <= limits.changes);
  const files: InspectionPlan['files'] = [];
  const stats = decode(repo.git(diffArgs(base.tree, source.tree, ['--numstat', '-z']))).split('\0');
  requireSafe(stats.pop() === '');
  for (let i = 0; i < stats.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(stats[i]);
    requireSafe(m);
    const previousPath = m[3] ? undefined : stats[++i];
    const path = m[3] || stats[++i];
    requireSafe(changes.delete(path));
    if (previousPath)
      requireSafe(old.has(previousPath) && current.has(path) && changes.delete(previousPath));
    const binary = m[1] === '-' || m[2] === '-';
    files.push({
      path,
      ...(previousPath ? { previousPath } : {}),
      change: previousPath
        ? 'renamed'
        : !old.has(path)
          ? 'added'
          : !current.has(path)
            ? 'deleted'
            : 'modified',
      binary,
      added: binary ? null : Number(m[1]),
      removed: binary ? null : Number(m[2]),
    });
  }
  requireSafe(!changes.size && files.length);
  files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  const excluded: InspectionPlan['excluded'] = [
    { kind: 'staged', reason: 'commit_only' },
    { kind: 'unstaged', reason: 'commit_only' },
    { kind: 'untracked', reason: 'commit_only' },
    { kind: 'ignored', reason: 'commit_only' },
  ];
  if (files.some((f) => f.binary))
    excluded.push({ kind: 'binary', reason: 'binary_review_unavailable' });
  return { base, source, repositoryDigest: repo.repositoryDigest, files, excluded };
}

export function inspectionSnapshot(
  store: Store,
  projectId: string,
  selection: InspectionSelection,
) {
  return safe(() => {
    const repo = repository(store, projectId),
      heads = repo.branches();
    function pin(branch: string) {
      const id = heads.get(branch);
      requireSafe(id);
      return { branch, commit: id, tree: commit(repo, id).tree };
    }
    const result = snapshot(repo, pin(selection.baseBranch), pin(selection.sourceBranch));
    const again = repo.branches();
    requireSafe(
      again.get(result.base.branch) === result.base.commit &&
        again.get(result.source.branch) === result.source.commit &&
        repository(store, projectId).repositoryDigest === result.repositoryDigest,
    );
    return result;
  });
}

export function inspectionFreshness(store: Store, plan: InspectionPlan): InspectionFreshness {
  try {
    const repo = repository(store, plan.projectId);
    if (repo.repositoryDigest !== plan.repositoryDigest) return 'changed';
    const heads = repo.branches();
    for (const end of [plan.base, plan.source]) {
      if (heads.get(end.branch) !== end.commit || commit(repo, end.commit).tree !== end.tree)
        return 'changed';
      if (decode(repo.git(['cat-file', '-t', end.tree])) !== 'tree\n') return 'unknown';
    }
    return 'current';
  } catch {
    return 'unknown';
  }
}

export function inspectionPatch(store: Store, plan: InspectionPlan) {
  return safe(() => {
    const repo = repository(store, plan.projectId);
    requireSafe(
      plan.repositoryDigest === repo.repositoryDigest && !plan.files.some((f) => f.binary),
    );
    const raw = repo.git(
      diffArgs(plan.base.tree, plan.source.tree, [
        '--patch',
        '--unified=3',
        '--src-prefix=a/',
        '--dst-prefix=b/',
      ]),
      65536,
    );
    const patch = decode(raw);
    requireSafe(
      raw.length && raw.length <= 65536 && !patch.includes('\0') && !scan(patch, []).length,
    );
    return patch;
  });
}

function outside(path: string, parent: string) {
  const rel = relative(parent, path);
  return rel === '..' || rel.startsWith('../') || isAbsolute(rel);
}

/** Never check out or archive the source. Fetch only literal, bounded blob bytes. */
export function materializeInspection(
  store: Store,
  plan: InspectionPlan,
  destination: string,
): void {
  safe(() => {
    const repo = repository(store, plan.projectId);
    requireSafe(repo.repositoryDigest === plan.repositoryDigest);
    const root = realpathSync(destination);
    requireSafe(
      lstatSync(destination).isDirectory() &&
        !readdirSync(root).length &&
        outside(root, repo.root) &&
        outside(root, repo.common),
    );
    for (const end of [plan.base, plan.source])
      requireSafe(commit(repo, end.commit).tree === end.tree);
    const files = inventory(repo, plan.source.tree);
    const fixed = snapshot(repo, plan.base, plan.source, files);
    requireSafe(
      isDeepStrictEqual(fixed.files, plan.files) &&
        isDeepStrictEqual(fixed.excluded, plan.excluded),
    );
    if (files.size) {
      const input = [...files.values()].map((f) => f.oid + '\n').join('');
      const data = repo.git(['cat-file', '--batch'], limits.bytes + 2 * MiB, input);
      let offset = 0;
      for (const [path, { oid, size, executable }] of files) {
        const header = oid + ' blob ' + size + '\n';
        requireSafe(data.toString('latin1', offset, offset + header.length) === header);
        offset += header.length;
        const content = data.subarray(offset, offset + size);
        offset += size;
        requireSafe(data[offset++] === 10 && objectId('blob', content, oid.length) === oid);
        const file = join(root, path);
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        requireSafe(realpathSync(dirname(file)) === dirname(file));
        writeFileSync(file, content, { flag: 'wx', mode: executable ? 0o500 : 0o400 });
      }
      requireSafe(offset === data.length);
    }
    requireSafe(
      verifyInspectionTree(plan, root) &&
        repository(store, plan.projectId).repositoryDigest === repo.repositoryDigest,
    );
  });
}

/** Recompute the Git tree directly from the copy, without a repository or index. */
export function verifyInspectionTree(plan: InspectionPlan, destination: string): boolean {
  return verifyTree(plan, destination, false);
}

/** Only for a detached delivery worktree after explicit repair authorization. */
export function verifyRepairTree(plan: InspectionPlan, destination: string): boolean {
  return verifyTree(plan, destination, true);
}

function verifyTree(plan: InspectionPlan, destination: string, writable: boolean): boolean {
  try {
    const width = plan.source.tree.length;
    let total = 0,
      count = 0;
    function walk(dir: string, depth: number): string {
      const info = lstatSync(dir);
      requireSafe(
        info.isDirectory() &&
          (info.mode & 0o7777) === 0o700 &&
          info.uid === process.getuid?.() &&
          depth <= limits.depth,
      );
      const names = readdirSync(dir, { encoding: 'buffer' }).filter(
        (name) => !(writable && depth === 0 && name.equals(Buffer.from('.git'))),
      );
      count += names.length;
      requireSafe(count <= limits.entries);
      const entries = names.map((bytes) => {
        const name = decode(bytes);
        requireSafe(validName(name));
        const path = join(dir, name),
          stat = lstatSync(path);
        let mode: string, id: string;
        if (stat.isDirectory()) {
          mode = '40000';
          id = walk(path, depth + 1);
        } else {
          total += stat.size;
          requireSafe(
            stat.isFile() &&
              stat.nlink === 1 &&
              stat.uid === process.getuid?.() &&
              (writable ? [0o600, 0o700] : [0o400, 0o500]).includes(stat.mode & 0o7777) &&
              stat.size <= limits.blob &&
              total <= limits.bytes,
          );
          mode = stat.mode & 0o100 ? '100755' : '100644';
          id = objectId('blob', readFileSync(path), width);
        }
        return {
          sortKey: Buffer.from(name + (stat.isDirectory() ? '/' : '')),
          raw: Buffer.concat([Buffer.from(mode + ' ' + name + '\0'), Buffer.from(id, 'hex')]),
        };
      });
      entries.sort((a, b) => Buffer.compare(a.sortKey, b.sortKey));
      return objectId('tree', Buffer.concat(entries.map((e) => e.raw)), width);
    }
    return validOid.test(plan.source.tree) && walk(destination, 0) === plan.source.tree;
  } catch {
    return false;
  }
}
