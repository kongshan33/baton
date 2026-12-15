import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { hash } from '../domain/hash.js';
import { scan } from '../domain/secrets.js';
import type { InspectionChoice, InspectionManifest, InspectionPlan } from '../domain/types.js';
import { inspectionLimits as limits, inspectionName, inspectionObjectId } from './inspection.js';
import {
  blobs,
  compare,
  readRegular,
  requireSelection,
  unchanged,
  type SelectionGit,
} from './inspection-selection-git.js';

type Version = InspectionChoice['version'];
type Entry = InspectionManifest['entries'][number];
type Indexed = { oid: string; executable: boolean };
export type Sample = { entry: Entry; body: Buffer | null; oid: string | null };

const confidential =
  /^(?:\.env(?:[.-].*)?|\.(?:ssh|aws|gnupg|kube|netrc|npmrc|pypirc|git-credentials|docker)|id_(?:rsa|dsa|ed25519|ecdsa)(?:\..*)?|(?:secrets?|credentials?|auth)(?:(?:[.-].*)?\.(?:json|toml|ini|ya?ml|txt|env))?|.*\.(?:pem|key|p12|pfx|jks|keystore))$/i;
export function validPath(path: string) {
  const parts = path.split('/');
  return (
    Buffer.byteLength(path) <= 2048 &&
    parts.length <= limits.depth &&
    parts.every(
      (name) => inspectionName(name) && Buffer.byteLength(name) <= 255 && !confidential.test(name),
    )
  );
}

export function exclusions(binary = false): InspectionPlan['excluded'] {
  const excluded: InspectionPlan['excluded'] = [
    { kind: 'staged', reason: '未选中的暂存版本不带入' },
    { kind: 'unstaged', reason: '未选中的工作树改动不带入' },
    { kind: 'untracked', reason: '未跟踪文件仅逐项明确选入' },
    { kind: 'ignored', reason: '忽略文件不带入' },
    { kind: 'other', reason: '敏感内容、链接和不安全文件不可选' },
  ];
  if (binary) excluded.push({ kind: 'binary', reason: '二进制文件仅供离线检查，未覆盖审查' });
  return excluded;
}

function listing(git: SelectionGit) {
  const index = new Map<string, Indexed | null>();
  for (const line of git.list(['--stage', '-t'])) {
    const m = /^([A-Za-z?]) (\d+) ([a-f0-9]+) ([0-3])\t([\s\S]+)$/.exec(line);
    requireSelection(m);
    const [, tag, mode, oid, stage, path] = m;
    // Skip conflicts, sparse entries, symlinks and submodules. Keep a sentinel
    // so their absence from the menu can never turn into a staged deletion.
    const usable =
      tag === 'H' && stage === '0' && !index.has(path) && (mode === '100644' || mode === '100755');
    index.set(path, usable ? { oid, executable: mode === '100755' } : null);
    requireSelection(index.size <= limits.entries);
  }
  const others = git.list(['--others', '--exclude-standard', '--exclude=/.git/']);
  requireSelection(others.length <= limits.entries);
  return { index, untracked: new Set(others) };
}

// A missing file is a deletion only when every existing ancestor is a real
// in-repository directory. Never dereference links to decide what to offer.
function working(root: string, path: string, budget: { bytes: number }) {
  let file = root;
  const parts = path.split('/');
  for (const part of parts.slice(0, -1)) {
    file = join(file, part);
    const dir = lstatSync(file, { throwIfNoEntry: false });
    if (!dir) return null;
    if (
      !dir.isDirectory() ||
      realpathSync(file) !== file ||
      lstatSync(join(file, '.git'), { throwIfNoEntry: false })
    )
      return;
  }
  file = join(root, path);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > limits.blob || realpathSync(file) !== file)
    return;
  budget.bytes += stat.size;
  requireSelection(budget.bytes <= limits.bytes);
  const value = readRegular(file, limits.blob);
  unchanged(value.bytes.length === stat.size);
  return value;
}

function same(a: Indexed | undefined, b: Indexed | undefined) {
  return a?.oid === b?.oid && a?.executable === b?.executable;
}

// At confirmation only sample the requested versions. A different version of
// the same path must never enter the approved tree or its content digest.
export function sample(git: SelectionGit, requested?: Map<string, InspectionChoice>) {
  const { index, untracked } = listing(git);
  const paths = requested
    ? [...requested.keys()]
    : [...new Set([...git.files.keys(), ...index.keys(), ...untracked])].sort(compare);
  const wanted = (path: string, version: Version) =>
    !requested || requested.get(path)?.version === version;
  const staged = blobs(
    git,
    paths.flatMap((path) => {
      const file = index.get(path);
      return wanted(path, 'index') && file && validPath(path) && !same(file, git.files.get(path))
        ? [file.oid]
        : [];
    }),
  );
  const selected: Sample[] = [];
  const budget = { bytes: 0 };
  function offer(path: string, version: Version, body: Buffer | null, executable = false) {
    if (body) {
      const text = body.toString('utf8');
      if (
        scan(text, []).length ||
        /\b(?:password|passwd|client_secret|api_key|access_token)["']?\s*[:=]\s*["']?[^\s"'{}]{6,}/i.test(
          text,
        )
      )
        return;
    }
    const mode = body === null ? null : executable ? '100755' : '100644';
    const contentDigest = body === null ? null : hash(body);
    const digest = hash(
      JSON.stringify([
        'selection-v1',
        git.repo.repositoryDigest,
        git.base,
        path,
        version,
        mode,
        contentDigest,
      ]),
    );
    const entry: Entry = { path, version, digest, mode, contentDigest };
    const oid = body === null ? null : inspectionObjectId('blob', body, git.base.commit.length);
    selected.push({ entry, body, oid });
    requireSelection(selected.length <= limits.changes * 2);
  }
  for (const path of paths) {
    const old = git.files.get(path);
    const stagedFile = index.get(path);
    if (!validPath(path) || stagedFile === null) continue;
    if (wanted(path, 'index') && !same(stagedFile, old)) {
      if (!stagedFile) offer(path, 'index', null);
      else offer(path, 'index', staged.get(stagedFile.oid)!, stagedFile.executable);
    }
    const version = stagedFile ? 'worktree' : 'untracked';
    if (!wanted(path, version) || (!stagedFile && !untracked.has(path))) continue;
    const current = working(git.repo.root, path, budget);
    if (current === undefined) continue;
    if (!current) {
      if (old && stagedFile) offer(path, 'worktree', null);
      continue;
    }
    const oid = inspectionObjectId('blob', current.bytes, git.base.commit.length);
    const file = { oid, executable: current.executable };
    if (same(file, old) || same(file, stagedFile)) continue;
    offer(path, version, current.bytes, current.executable);
  }
  if (requested) {
    unchanged(selected.length === requested.size);
    for (const { entry } of selected) unchanged(requested.get(entry.path)?.digest === entry.digest);
  }
  return selected;
}
