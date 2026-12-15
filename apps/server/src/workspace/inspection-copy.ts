import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, sep } from 'node:path';
import { hash } from '../domain/hash.js';
import { Conflict, type InspectionEvidence, type InspectionTicket } from '../domain/types.js';
import type { Store } from '../store/store.js';

export type InspectionProgress = {
  phase: 'idle' | 'check' | 'review' | 'stopped';
  checks: InspectionEvidence['checks'];
};

function requirePrivate(ok: unknown): asserts ok {
  if (!ok) throw new Conflict('inspection_copy_unavailable');
}

function privateDirectory(path: string) {
  const stat = lstatSync(path);
  requirePrivate(
    stat.isDirectory() &&
      stat.uid === process.getuid?.() &&
      !(stat.mode & 0o077) &&
      realpathSync(path) === path,
  );
  return [stat.dev, stat.ino].join(':');
}

function inside(path: string, parent: string) {
  return path === parent || path.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

function syncDirectory(path: string) {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// Neither the checkout nor the worker's output supplies a path to remove.
// Only the controller writes the journal outside the mounted execution trees.
// It contains no patch, review text, session or command output.
export function inspectionCopy(
  store: Store,
  directory: string,
  ticket: InspectionTicket,
  create: boolean,
) {
  const parent = join(realpathSync(directory), 'inspections');
  const binding = hash(JSON.stringify(ticket));
  const root = join(parent, binding);
  const work = join(root, 'work');
  // Some harnesses use the workspace basename as their temporary directory.
  const source = join(work, 'source-' + binding);
  const journal = join(root, 'progress.json');
  // A deleted checkout must not prevent cancelling and cleaning the original copy.
  if (create) {
    const project = store.db
      .prepare('SELECT repo_path,git_common_dir FROM projects WHERE id=?')
      .get(ticket.projectId);
    for (const path of [project?.repo_path, project?.git_common_dir]) {
      requirePrivate(typeof path === 'string');
      const protectedPath = realpathSync(path);
      requirePrivate(!inside(parent, protectedPath) && !inside(protectedPath, parent));
    }
  }
  if (create && !lstatSync(parent, { throwIfNoEntry: false })) mkdirSync(parent, { mode: 0o700 });
  privateDirectory(parent);
  if (create) mkdirSync(root, { mode: 0o700 });
  const identity = privateDirectory(root);
  function guard() {
    privateDirectory(parent);
    requirePrivate(privateDirectory(root) === identity);
  }
  function save(progress: InspectionProgress) {
    guard();
    const temp = join(root, randomUUID());
    writeFileSync(temp, JSON.stringify({ binding, identity, ...progress }), {
      mode: 0o600,
      flag: 'wx',
      flush: true,
    });
    renameSync(temp, journal);
    syncDirectory(root);
  }
  function load(): InspectionProgress {
    guard();
    const stat = lstatSync(journal);
    requirePrivate(
      stat.isFile() &&
        stat.nlink === 1 &&
        stat.size <= 1024 * 1024 &&
        stat.uid === process.getuid?.() &&
        !(stat.mode & 0o077),
    );
    const p = JSON.parse(readFileSync(journal, 'utf8'));
    requirePrivate(
      p.binding === binding &&
        p.identity === identity &&
        ['idle', 'check', 'review', 'stopped'].includes(p.phase) &&
        Array.isArray(p.checks),
    );
    if (p.phase === 'check' || p.phase === 'review') privateDirectory(work);
    return { phase: p.phase, checks: p.checks };
  }
  if (create) {
    save({ phase: 'idle', checks: [] });
    syncDirectory(parent);
  }
  return {
    source,
    save,
    load,
    initialize() {
      guard();
      mkdirSync(work, { mode: 0o700 });
      mkdirSync(source, { mode: 0o700 });
    },
    stage(index: number, start: boolean) {
      guard();
      privateDirectory(work);
      const path = join(work, 'check-' + index);
      if (start) mkdirSync(path, { mode: 0o700 });
      privateDirectory(path);
      if (start) syncDirectory(work);
      return path;
    },
    clean() {
      save({ phase: 'stopped', checks: [] });
      rmSync(work, { recursive: true, force: true });
      requirePrivate(!lstatSync(work, { throwIfNoEntry: false }));
    },
    forget() {
      guard();
      rmSync(root, { recursive: true });
    },
  };
}
