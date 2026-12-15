import { createHash } from 'node:crypto';
import { readdirSync, readlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { Conflict, type Candidate } from '../domain/types.js';
import { git } from '../workspace/workspace.js';

function linkBlobs(repo: string, tree: string) {
  const entries = git(repo, ['--no-replace-objects', 'ls-tree', '-r', '-z', tree, '--']).split(
    '\0',
  );
  const links = new Map<string, string>();
  for (const entry of entries) {
    const match = /^120000 blob ([a-f0-9]+)\t(.+)$/s.exec(entry);
    if (match) links.set(match[2], match[1]);
  }
  return links;
}

/** In a newly restored review copy only, show inherited file links as plain Git
 * blob text. Never follow a link or read a target. New/changed links, chains,
 * directory links and destinations outside the snapshot remain unsupported. */
export function renderReviewLinks(root: string, repo: string, candidate: Candidate) {
  const links: string[] = [];
  const files = new Set<string>();
  const dirs = new Set<string>();
  function visit(dir: string) {
    dirs.add(dir);
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const name = posix.join(dir, entry.name);
      if (entry.isSymbolicLink()) links.push(name);
      else if (entry.isDirectory()) visit(name);
      else if (entry.isFile()) files.add(name);
      else throw new Conflict('unsupported snapshot entry');
    }
  }
  visit('.');
  if (!links.length) return;
  const before = linkBlobs(repo, candidate.base);
  const current = linkBlobs(repo, candidate.tree);
  for (const name of links) {
    const path = join(root, name);
    const text = readlinkSync(path);
    const id = current.get(name);
    if (!id || id !== before.get(name) || posix.isAbsolute(text) || text.includes('\\'))
      throw new Conflict('unsupported review link');
    const blob = createHash(id.length === 64 ? 'sha256' : 'sha1')
      .update('blob ' + Buffer.byteLength(text) + '\0' + text)
      .digest('hex');
    if (blob !== id) throw new Conflict('review link differs from frozen tree');
    // Validate each prefix using the archive inventory, including before "..".
    let dir = posix.dirname(name);
    const parts = text.split('/');
    const leaf = parts.pop()!;
    for (const part of parts) {
      dir = posix.join(dir, part);
      if (!dirs.has(dir)) throw new Conflict('unsupported review link target');
    }
    if (!leaf || leaf === '.' || leaf === '..' || !files.has(posix.join(dir, leaf)))
      throw new Conflict('unsupported review link target');
    unlinkSync(path);
    writeFileSync(path, text, { flag: 'wx', mode: 0o400 });
  }
}
