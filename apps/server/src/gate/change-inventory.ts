import { spawnSync } from 'node:child_process';
import { hash } from '../domain/hash.js';
import type { ChangeHunk } from '../domain/change-trace.js';

function output(repo: string, args: string[]) {
  const r = spawnSync('git', ['--literal-pathspecs', '-C', repo, ...args], {
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 12 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error('cannot inspect frozen Git objects');
  return r.stdout;
}
export interface FrozenFile {
  file: string;
  oldOid: string;
  newOid: string;
  oldMode: string;
  newMode: string;
  hunks: ChangeHunk[];
}
export function frozenChanges(repo: string, base: string, tree: string): FrozenFile[] {
  const options = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color'];
  const entries = output(repo, [...options, '--raw', '--no-abbrev', '-z', base, tree, '--']).split(
    '\0',
  );
  const files: FrozenFile[] = [];
  for (let i = 0; i < entries.length - 1; i += 2) {
    const meta = /^:(\d+) (\d+) ([\da-f]+) ([\da-f]+) [A-Z]$/.exec(entries[i]);
    if (!meta || !entries[i + 1]) throw new Error('unreadable change inventory');
    const [, oldMode, newMode, oldOid, newOid] = meta,
      file = entries[i + 1];
    const patch = output(repo, [...options, '--unified=0', base, tree, '--', file]);
    const headers = [...patch.matchAll(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@.*$/gm)];
    const id = (part: string) =>
      hash(JSON.stringify([file, oldMode, newMode, oldOid, newOid, part]));
    const hunks: ChangeHunk[] = headers.map((m, j) => ({
      file,
      id: id(patch.slice(m.index, headers[j + 1]?.index)),
      oldLine: +m[1],
      line: +m[2],
    }));
    if (!hunks.length || (oldMode !== '000000' && newMode !== '000000' && oldMode !== newMode))
      hunks.push({ file, id: id('metadata'), oldLine: 0, line: 0 });
    files.push({ file, oldOid, newOid, oldMode, newMode, hunks });
  }
  return files;
}
export function blobText(repo: string, oid: string) {
  if (/^0+$/.test(oid)) return '';
  return output(repo, ['cat-file', 'blob', oid]);
}

export function frozenManifest(repo: string, tree: string, file: string) {
  const entry = output(repo, ['ls-tree', '-z', tree, '--', file]);
  if (!entry) return undefined;
  const m = /^100(?:644|755) blob ([0-9a-f]+)\t/.exec(entry);
  if (!m) throw new Error('dependency manifest must be a regular frozen file');
  return blobText(repo, m[1]);
}
