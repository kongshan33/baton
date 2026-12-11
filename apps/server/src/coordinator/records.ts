import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { hash } from '../domain/hash.js';
import { redactText } from '../workflow/propose.js';

export interface RecordIndexEntry {
  relPath: string;
  bytes: number;
  summary: string;
}

export function draftRecordsDir(stateDir: string, taskId: string): string {
  return join(stateDir, 'drafts', taskId);
}

function writeReadOnlyFile(dir: string, filename: string, content: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const target = join(dir, filename);
  const tmp = join(dir, `.${filename}.tmp-${process.pid}-${Date.now()}`);
  writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  chmodSync(tmp, 0o400);
  renameSync(tmp, target);
  return target;
}

/**
 * Writes the full redacted discussion transcript to `state/drafts/<taskId>/messages.md` (0400)
 * in a 0700 directory (R26.30, Task 23.3b).
 */
export function writeMessagesRecord(
  stateDir: string,
  taskId: string,
  messages: readonly { seq: number; author: string; text: string; at: number }[],
  secrets?: readonly string[],
): string {
  const dir = draftRecordsDir(stateDir, taskId);
  const lines = [
    `# Draft ${taskId} discussion (${messages.length} messages)`,
    '',
    ...messages.map(
      (m) =>
        `## #${m.seq} ${redactText(m.author, secrets)} (${new Date(m.at).toISOString()})\n\n${redactText(m.text, secrets)}\n`,
    ),
  ];
  return writeReadOnlyFile(dir, 'messages.md', lines.join('\n'));
}

/**
 * Writes one redacted imported discussion to `state/drafts/<taskId>/import-<n>.md` (0400).
 */
export function writeImportRecord(
  stateDir: string,
  taskId: string,
  rawText: string,
  secrets?: readonly string[],
): { relPath: string; fullPath: string; sha256: string } {
  const dir = draftRecordsDir(stateDir, taskId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const existing = readdirSync(dir).filter((f) => /^import-\d+\.md$/.test(f));
  const nextN =
    existing.reduce(
      (max, f) => Math.max(max, Number(f.slice('import-'.length, -'.md'.length))),
      0,
    ) + 1;
  const filename = `import-${nextN}.md`;
  const redacted = redactText(rawText, secrets);
  const fullPath = writeReadOnlyFile(dir, filename, redacted);
  return {
    relPath: `drafts/${taskId}/${filename}`,
    fullPath,
    sha256: hash(redacted),
  };
}

/**
 * Lists metadata-only index entries for `state/drafts/<taskId>/` (never includes file bodies)
 * so the coordinator can Read them on demand (R26.30, Property 92).
 */
export function listRecordIndex(
  stateDir: string,
  taskId: string,
  messageCount?: number,
): RecordIndexEntry[] {
  const dir = draftRecordsDir(stateDir, taskId);
  if (!existsSync(dir)) return [];
  const entries: RecordIndexEntry[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.md') || name.startsWith('.')) continue;
    const full = join(dir, name);
    try {
      const st = statSync(full);
      if (!st.isFile()) continue;
      let summary = name;
      if (name === 'messages.md') {
        summary = `messages.md · ${messageCount ?? 0} 条`;
      } else if (/^import-\d+\.md$/.test(name)) {
        summary = `${name} · 导入记录`;
      }
      entries.push({
        relPath: `drafts/${taskId}/${name}`,
        bytes: st.size,
        summary,
      });
    } catch {
      // Skip unreadable entries.
    }
  }
  return entries;
}

/**
 * Deterministic hash of all files in `state/drafts/<taskId>/`, included in read-only boundary
 * verification before and after each coordinator round (R26.27, R26.30).
 */
export function draftRecordsFingerprint(
  stateDir: string,
  taskId: string,
  newRecords?: ReadonlyMap<string, string>,
): string {
  const dir = draftRecordsDir(stateDir, taskId);
  if (!existsSync(dir)) return hash('empty');
  const parts: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const full = join(dir, name);
    try {
      const st = statSync(full);
      if (!st.isFile()) continue;
      const content = readFileSync(full);
      const digest = hash(content);
      if (newRecords?.get(`drafts/${taskId}/${name}`) === digest) continue;
      parts.push(`${name}:${st.size}:${digest}`);
    } catch {
      parts.push(`${name}:unreadable`);
    }
  }
  return hash(parts.join('\n'));
}
