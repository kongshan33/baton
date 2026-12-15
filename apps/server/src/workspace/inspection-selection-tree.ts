import fs from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { InspectionPlan } from '../domain/types.js';
import {
  inspectionLimits as limits,
  inspectionObjectId,
  verifyInspectionTree,
} from './inspection.js';
import {
  blobs,
  compare,
  requireSelection,
  unchanged,
  within,
  type SelectionGit,
} from './inspection-selection-git.js';
import type { Sample } from './inspection-selection-source.js';

type Files = SelectionGit['files'];

// Serialize loose objects only into scratch. Git can read the source alternate
// for diff-tree, but never runs index or object writers against either repo.
function writeTree(git: SelectionGit, files: Files, selected: Map<string, Buffer>) {
  const written = new Set<string>();
  function put(kind: 'tree' | 'blob', oid: string, body: Buffer) {
    if (written.has(oid)) return;
    const dir = join(git.objects, oid.slice(0, 2));
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const raw = Buffer.concat([Buffer.from(kind + ' ' + body.length + '\0'), body]);
    fs.writeFileSync(join(dir, oid.slice(2)), deflateSync(raw, { level: 1 }), {
      flag: 'wx',
      mode: 0o400,
    });
    written.add(oid);
  }
  for (const [id, body] of selected) put('blob', id, body);

  const dirs = new Map<string, { key: Buffer; raw: Buffer }[]>([['.', []]]);
  function add(path: string, mode: string, id: string) {
    const name = basename(path);
    const parent = dirname(path);
    dirs.get(parent)!.push({
      key: Buffer.from(name + (mode === '40000' ? '/' : '')),
      raw: Buffer.concat([Buffer.from(mode + ' ' + name + '\0'), Buffer.from(id, 'hex')]),
    });
  }
  for (const [path, file] of files) {
    for (let p = dirname(path); p !== '.'; p = dirname(p)) {
      if (!dirs.has(p)) dirs.set(p, []);
    }
    add(path, file.executable ? '100755' : '100644', file.oid);
  }
  function save(dir: string) {
    const entries = dirs.get(dir)!;
    entries.sort((a, b) => Buffer.compare(a.key, b.key));
    const body = Buffer.concat(entries.map((e) => e.raw));
    const id = inspectionObjectId('tree', body, git.base.tree.length);
    put('tree', id, body);
    return id;
  }
  for (const dir of [...dirs.keys()].sort((a, b) => b.length - a.length)) {
    if (dir !== '.') add(dir, '40000', save(dir));
  }
  return save('.');
}

// The composition starts with HEAD, never with the user's entire index.
export function compose(git: SelectionGit, samples: Sample[]) {
  const files = new Map(git.files);
  const selected = new Map<string, Buffer>();
  for (const { entry, body, oid } of samples) {
    if (oid === null || body === null) files.delete(entry.path);
    else {
      files.set(entry.path, { oid, size: body.length, executable: entry.mode === '100755' });
      selected.set(oid, body);
    }
  }
  let total = 0;
  const names = new Map<string, string>();
  for (const [path, file] of files) {
    total += file.size;
    requireSelection(total <= limits.bytes);
    let prefix = '';
    for (const name of path.split('/')) {
      prefix = prefix ? prefix + '/' + name : name;
      const folded = prefix.normalize('NFC').toLowerCase();
      requireSelection(
        (!names.has(folded) || names.get(folded) === prefix) &&
          (prefix === path || !files.has(prefix)),
      );
      names.set(folded, prefix);
      requireSelection(names.size <= limits.entries);
    }
  }
  const tree = writeTree(git, files, selected);
  requireSelection(tree !== git.base.tree);
  const changes = diff(git, tree, files, samples);
  return { tree, files, selected, changes };
}

function diff(git: SelectionGit, tree: string, files: Files, samples: Sample[]) {
  const pending = new Map(samples.map((s) => [s.entry.path, s]));
  const stats = git
    .run([
      'diff-tree',
      '-r',
      '--no-commit-id',
      '--numstat',
      '-z',
      '--no-ext-diff',
      '--no-textconv',
      '--find-renames=50%',
      '-l256',
      git.base.tree,
      tree,
      '--',
    ])
    .split('\0');
  requireSelection(stats.pop() === '');
  const changes: InspectionPlan['files'] = [];
  for (let i = 0; i < stats.length; i++) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(stats[i]);
    requireSelection(m);
    const previousPath = m[3] ? undefined : stats[++i];
    const path = m[3] || stats[++i];
    const sample = pending.get(path);
    requireSelection(sample && pending.delete(path));
    // A rename is possible only if the deletion was explicitly selected too.
    if (previousPath) {
      requireSelection(
        pending.delete(previousPath) &&
          git.files.has(previousPath) &&
          !files.has(previousPath) &&
          files.has(path),
      );
      sample.entry.previousPath = previousPath;
    }
    // Pure renames and mode-only changes may have numeric zeroes in numstat.
    const binary = m[1] === '-' || m[2] === '-' || !!sample.body?.subarray(0, 8000).includes(0);
    changes.push({
      path,
      ...(previousPath ? { previousPath } : {}),
      change: previousPath
        ? 'renamed'
        : !git.files.has(path)
          ? 'added'
          : !files.has(path)
            ? 'deleted'
            : 'modified',
      binary,
      added: binary ? null : Number(m[1]),
      removed: binary ? null : Number(m[2]),
    });
  }
  requireSelection(!pending.size && changes.length);
  return changes.sort((a, b) => compare(a.path, b.path));
}

export function copySelection(
  git: SelectionGit,
  composition: ReturnType<typeof compose>,
  plan: InspectionPlan,
  destination: string,
) {
  const root = fs.realpathSync(destination);
  const info = fs.lstatSync(destination);
  const state = dirname(dirname(git.objects));
  requireSelection(
    root === destination &&
      info.isDirectory() &&
      info.uid === process.getuid?.() &&
      (info.mode & 0o7777) === 0o700 &&
      within(state, root) &&
      root !== state &&
      !within(git.repo.root, root) &&
      !within(git.repo.common, root) &&
      !fs.readdirSync(root).length,
  );
  function guard() {
    const end = fs.lstatSync(destination);
    unchanged(
      end.dev === info.dev &&
        end.ino === info.ino &&
        (end.mode & 0o7777) === 0o700 &&
        fs.realpathSync(destination) === root,
    );
  }
  const { files, selected } = composition;
  const fixed = blobs(
    git,
    [...files.values()].map((f) => f.oid).filter((id) => !selected.has(id)),
  );
  const created = new Set<string>();
  try {
    for (const [path, file] of files) {
      guard();
      let dir = root;
      for (const part of path.split('/').slice(0, -1)) {
        dir = join(dir, part);
        if (!created.has(dir)) {
          fs.mkdirSync(dir, { mode: 0o700 });
          created.add(dir);
        }
        requireSelection(
          fs.realpathSync(dir) === dir && (fs.lstatSync(dir).mode & 0o7777) === 0o700,
        );
      }
      const body = selected.get(file.oid) ?? fixed.get(file.oid);
      requireSelection(body && body.length === file.size);
      const name = join(root, path);
      fs.writeFileSync(name, body, { flag: 'wx', mode: file.executable ? 0o500 : 0o400 });
    }
    unchanged(verifyInspectionTree(plan, root));
  } finally {
    // The owning workflow cleans this directory on both failure and success.
    // Never follow a replacement or delete a caller-owned path here.
    guard();
  }
}
