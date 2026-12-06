import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { hash } from '../domain/hash.js';
import { scan } from '../domain/secrets.js';
import type { Memory } from '../knowledge/context.js';
import type { Store } from '../store/store.js';
import { defaultGitProbeRunner } from './projects.js';
import { readBlob } from './rules.js';

function documents(repo: string, revision: string) {
  const tree = defaultGitProbeRunner(repo, [
    'ls-tree',
    '-rz',
    revision,
    '--',
    'README',
    'README.md',
    'AGENTS.md',
    'DESIGN.md',
    'docs',
    'design',
  ]);
  if (tree.status !== 0) throw new Error('document_tree_unavailable');
  return tree.stdout
    .split('\0')
    .filter((entry) => /^100(?:644|755) blob /.test(entry))
    .map((entry) => entry.slice(entry.indexOf('\t') + 1))
    .filter((path) =>
      /^(?:README(?:\.md)?|AGENTS\.md|DESIGN\.md|(?:docs|design)\/.+\.md)$/i.test(path),
    );
}

export function knowledgeOptions(store: Store, projectId: string, repo: string, revision: string) {
  const rules = store.db
    .prepare('SELECT path,kind,sha256 FROM project_rules WHERE project_id=? ORDER BY path')
    .all(projectId);
  return { revision, documents: documents(repo, revision), rules };
}

/** Called inside the step transaction. Verification later checks the source file against its hash. */
export function proposeDocuments(
  store: Store,
  projectId: string,
  repo: string,
  revision: string,
  paths: string[],
  at: number,
) {
  if (!paths.length) return [];
  const allowed = new Set(documents(repo, revision));
  return paths.map((path) => {
    if (!allowed.has(path)) throw new Error('invalid_document');
    const content = readBlob(repo, revision, path);
    if (!content.trim() || content.length > 100000) throw new Error('invalid_document');
    if (scan(content).length) throw new Error('document_contains_credentials');
    const id = randomUUID();
    const sourceHash = hash(content);
    const entry: Memory = {
      id,
      projectId,
      kind: 'document',
      source: join(repo, path),
      content,
      sourceHash,
      roles: ['coordinator', 'developer', 'reviewer'],
      status: 'proposed',
      createdAt: at,
      sources: [
        { type: 'doc', ref: path, spanHash: sourceHash, at, authorRole: 'user', stance: 'fact' },
      ],
      statusHistory: [],
    };
    store.put('knowledge', id, entry);
    return id;
  });
}
