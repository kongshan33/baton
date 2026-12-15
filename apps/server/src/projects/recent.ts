import * as fs from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';

export type HeadRef = { branch: string } | { detached: string } | { unknown: true };
export function parseHeadRef(input: Buffer | string): HeadRef {
  const bytes = Buffer.from(input);
  if (bytes.length > 256) return { unknown: true };
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
      .decode(bytes)
      .replace(/\r?\n$/, '');
  } catch {
    return { unknown: true };
  }
  if (/^[a-f0-9]{40}$|^[a-f0-9]{64}$/i.test(text)) return { detached: text };
  const b = text.startsWith('ref: refs/heads/') ? text.slice(16) : '';
  if (
    !b ||
    b === 'HEAD' ||
    b.startsWith('-') ||
    b.endsWith('.') ||
    b.includes('..') ||
    b.includes('@{') ||
    /[\x00-\x20\x7f~^:?*\[\\]/.test(b) ||
    b.split('/').some((c) => !c || c.startsWith('.') || c.endsWith('.lock'))
  )
    return { unknown: true };
  return { branch: b };
}
export function formatHeadRef(h: HeadRef) {
  return 'branch' in h
    ? 'ref: refs/heads/' + h.branch + '\n'
    : 'detached' in h
      ? h.detached + '\n'
      : '';
}
export function scanRoots(home: string) {
  return [
    '',
    'Code',
    'code',
    'Projects',
    'projects',
    'Developer',
    'dev',
    'src',
    'repos',
    'workspace',
    'GitHub',
    'Documents',
    'Documents/GitHub',
    'Desktop',
  ].map((p) => join(home, p));
}
export interface RecentRepo {
  root: string;
  name: string;
  gitCommonDir: string;
  head: HeadRef;
  activity: number;
}
export function rankRecent(rows: RecentRepo[]) {
  const unique = new Map<string, RecentRepo>();
  for (const item of rows) {
    const prior = unique.get(item.root);
    if (
      !prior ||
      item.activity > prior.activity ||
      (item.activity === prior.activity && formatHeadRef(item.head) < formatHeadRef(prior.head))
    )
      unique.set(item.root, item);
  }
  return [...unique.values()]
    .sort(
      (a, b) => b.activity - a.activity || Buffer.compare(Buffer.from(a.root), Buffer.from(b.root)),
    )
    .slice(0, 8);
}
export function markImported(
  items: RecentRepo[],
  projects: { id: string; gitCommonDir: string | null; repo: string; lifecycle: string }[],
) {
  return items.map((i) => {
    const p = projects.find(
      (p) =>
        p.lifecycle !== 'removed' &&
        (p.gitCommonDir === i.gitCommonDir || (!p.gitCommonDir && p.repo === i.root)),
    );
    return { ...i, imported: !!p, projectId: p?.id ?? null };
  });
}
type ScanFs = Pick<
  typeof fs,
  'lstatSync' | 'realpathSync' | 'openSync' | 'closeSync' | 'readSync' | 'fstatSync' | 'readdirSync'
>;
export function scanRecent(
  io: ScanFs,
  clock: () => number,
  roots: string[],
  limits = { dirs: 2000, ms: 3000 },
  onRepo: (r: RecentRepo) => void = () => {},
  onProgress?: (p: {
    listed: number;
    unreadable: number;
    skippedRoots: { root: string; reason: 'tcc_denied' }[];
  }) => void,
) {
  const start = clock(),
    home = roots[0];
  const queue = roots.map((path) => ({ path, depth: 0, max: path === home ? 1 : 3 }));
  const seen = new Set<string>(),
    found: RecentRepo[] = [],
    skippedRoots: { root: string; reason: 'tcc_denied' }[] = [];
  let listed = 0,
    unreadable = 0,
    limitHit: 'dirs' | 'time' | null = null;
  const expired = () => clock() - start >= limits.ms;
  const deadlineExceeded = Symbol('scan deadline');
  function read<T>(op: () => T) {
    if (expired()) throw deadlineExceeded;
    return op();
  }
  const pruned = new Set<string>();
  const explicit = new Set(roots);
  const stat = (p: string) => read(() => io.lstatSync(p, { throwIfNoEntry: false }));
  for (let pos = 0; pos < queue.length; pos++) {
    if (expired()) {
      limitHit = 'time';
      break;
    }
    if (listed >= limits.dirs) {
      limitHit = 'dirs';
      break;
    }
    const { path, depth, max } = queue[pos];
    try {
      if (depth === 0 && path !== home) {
        const ancestors = [home];
        for (const part of relative(home, dirname(path)).split(sep).filter(Boolean)) {
          ancestors.push(join(ancestors.at(-1)!, part));
        }
        if (ancestors.some((p) => pruned.has(p) || !stat(p)?.isDirectory())) continue;
      }
      const s = stat(path);
      if (!s?.isDirectory()) continue;
      const key = s.dev + ':' + s.ino;
      if (seen.has(key)) continue;
      seen.add(key);
      if (expired()) {
        limitHit = 'time';
        break;
      }
      const entries = read(() => io.readdirSync(path, { withFileTypes: true }));
      listed++;
      if (listed === 1 || listed % 32 === 0) onProgress?.({ listed, unreadable, skippedRoots });
      const dot = entries.find((e) => e.name === '.git');
      if (dot) {
        pruned.add(path);
        if (depth === 0 || !dot.isDirectory()) continue;
        if (expired()) {
          limitHit = 'time';
          break;
        }
        const git = join(path, '.git'),
          headFile = join(git, 'HEAD'),
          gitStat = stat(git);
        if (!gitStat?.isDirectory()) continue;
        const index = stat(join(git, 'index')),
          log = stat(join(git, 'logs'))?.isDirectory() ? stat(join(git, 'logs', 'HEAD')) : null;
        let head: HeadRef = { unknown: true };
        if (stat(headFile)?.isFile()) {
          const fd = read(() =>
            io.openSync(
              headFile,
              fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
            ),
          );
          try {
            const meta = read(() => io.fstatSync(fd));
            if (meta.isFile() && meta.size <= 256) {
              const buf = Buffer.alloc(256);
              head = parseHeadRef(
                buf.subarray(
                  0,
                  read(() => io.readSync(fd, buf, 0, 256, 0)),
                ),
              );
            }
          } finally {
            io.closeSync(fd);
          }
        }
        const times = [index, log].flatMap((m) => (m?.isFile() ? [m.mtimeMs] : []));
        const root = read(() => io.realpathSync(path)),
          item = {
            name: basename(root),
            root,
            gitCommonDir: join(root, '.git'),
            activity: times.length ? Math.max(...times) : gitStat.mtimeMs,
            head,
          };
        found.push(item);
        onRepo(item);
        continue;
      }
      if (depth === max) continue;
      for (const e of entries) {
        if (
          explicit.has(join(path, e.name)) ||
          !e.isDirectory() ||
          e.name.startsWith('.') ||
          ['node_modules', 'vendor'].includes(e.name) ||
          (path === home && ['Library', 'Downloads'].includes(e.name))
        )
          continue;
        queue.push({ path: join(path, e.name), depth: depth + 1, max });
      }
    } catch (error) {
      if (error === deadlineExceeded) {
        limitHit = 'time';
        break;
      }
      const code = (error as NodeJS.ErrnoException).code;
      if (depth === 0 && (code === 'EPERM' || code === 'EACCES')) {
        // Documents/GitHub is also an explicit root. A refusal on its parent
        // ends that entire subtree, including roots already in the queue.
        pruned.add(path);
        skippedRoots.push({ root: path, reason: 'tcc_denied' });
        onProgress?.({ listed, unreadable, skippedRoots });
      } else if (code !== 'ENOENT') unreadable++;
    }
  }
  if (!limitHit && listed >= limits.dirs) limitHit = 'dirs';
  return { items: rankRecent(found), listed, unreadable, skippedRoots, limitHit };
}
