import { execFileSync } from 'node:child_process';
import type { Store } from '../store/store.js';
import type { DraftNote, DraftSnapshot } from '../workflow/propose.js';
import type { RecordIndexEntry } from './records.js';

export const CONTEXT_MAX_BYTES = 144 * 1024; // 144 KiB (R26.18, Property 92)
export const DEFAULT_MESSAGE_LIMIT = 10;
export const MAX_MESSAGE_BYTES = 4 * 1024;
export const GIT_LINE_MAX_BYTES = 200;

export interface ContextSectionLimits {
  contractBytes: number;
  decisionsAssumptionsBytes: number;
  messagesBytes: number;
  gitBytes: number;
  notesBytes: number;
  recordIndexBytes: number;
  maxMessages: number;
  maxMessageBytes: number;
  totalBytes: number;
}

export const DEFAULT_CONTEXT_LIMITS: Readonly<ContextSectionLimits> = {
  contractBytes: 32 * 1024,
  decisionsAssumptionsBytes: 48 * 1024,
  messagesBytes: 40 * 1024,
  gitBytes: 8 * 1024,
  notesBytes: 16 * 1024,
  recordIndexBytes: 2 * 1024,
  maxMessages: DEFAULT_MESSAGE_LIMIT,
  maxMessageBytes: MAX_MESSAGE_BYTES,
  totalBytes: CONTEXT_MAX_BYTES,
};

export interface DraftDecisionItem {
  id: string;
  kind: string;
  decidedBy: string;
  via: string;
  specVersion: number;
  createdAt: number;
  summary: string;
}

export interface DraftAssumptionItem {
  id: string;
  text: string;
  target: string;
}

export interface DraftMessageItem {
  seq: number;
  author: string;
  text: string;
  at: number;
}

export interface GitContextInfo {
  branch: string;
  commits: string[];
}

export interface RoundContextSections {
  contract: string;
  decisionsAndAssumptions: string;
  messages: string;
  git: string;
  notes: string;
  recordIndex: string;
}

export interface BuiltRoundContext {
  sections: RoundContextSections;
  rendered: string;
  totalBytes: number;
  includedMessages: DraftMessageItem[];
  omittedDecisionsCount: number;
}

/** Truncates a UTF-8 string to at most `maxBytes` bytes without splitting multi-byte code points. */
export function truncateUtf8(str: string, maxBytes: number, suffix = ''): string {
  if (maxBytes <= 0) return '';
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return str;
  const suffixBuf = Buffer.from(suffix, 'utf8');
  const budget = Math.max(0, maxBytes - suffixBuf.length);
  if (budget === 0) return suffixBuf.subarray(0, maxBytes).toString('utf8');
  let end = budget;
  // Back up over UTF-8 continuation bytes (10xxxxxx) so we never cut mid-character.
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8') + suffix;
}

/**
 * Reads branch name and recent 20 commits from the repository with `-c core.fsmonitor=false`
 * and a 5-second timeout (R26.2, Task 23.3). Each line is truncated to 200 bytes.
 */
export function readGitContext(repoRoot: string, timeoutMs = 5000): GitContextInfo {
  let branch = '(detached)';
  try {
    branch = execFileSync(
      'git',
      ['-c', 'core.fsmonitor=false', 'symbolic-ref', '--short', 'HEAD'],
      { cwd: repoRoot, timeout: timeoutMs, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
  } catch {
    try {
      branch = execFileSync('git', ['-c', 'core.fsmonitor=false', 'rev-parse', '--short', 'HEAD'], {
        cwd: repoRoot,
        timeout: timeoutMs,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      branch = '(unknown)';
    }
  }

  let commits: string[] = [];
  try {
    const raw = execFileSync(
      'git',
      ['-c', 'core.fsmonitor=false', 'log', '-n', '20', '--format=%h%x09%s'],
      { cwd: repoRoot, timeout: timeoutMs, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    commits = raw
      .split(/\r?\n/)
      .filter((l) => l.length > 0)
      .slice(0, 20)
      .map((l) => truncateUtf8(l, GIT_LINE_MAX_BYTES));
  } catch {
    commits = [];
  }

  return {
    branch: truncateUtf8(branch || '(unknown)', GIT_LINE_MAX_BYTES),
    commits,
  };
}

/**
 * Pure function rebuilding a strictly bounded coordinator context from database facts
 * (R26.17, R26.18, R26.19, Property 92, Property 93).
 *
 * - Never accepts `ThinkingSummary`.
 * - Never reads session files or full record bodies.
 * - Includes only the last `min(N, messages.length)` messages in chronological order, each <= 4 KiB.
 * - Total UTF-8 byte length is guaranteed <= `CONTEXT_MAX_BYTES` (144 KiB).
 */
export function buildRoundContext(
  draft: Pick<DraftSnapshot, 'goal' | 'scope' | 'acceptance' | 'fieldSources' | 'fieldRefs'>,
  notes: readonly DraftNote[],
  decisions: readonly DraftDecisionItem[],
  assumptions: readonly DraftAssumptionItem[],
  messages: readonly DraftMessageItem[],
  recordIndex: readonly RecordIndexEntry[],
  git: GitContextInfo,
  limits: Partial<ContextSectionLimits> = {},
): BuiltRoundContext {
  const cfg: ContextSectionLimits = {
    ...DEFAULT_CONTEXT_LIMITS,
    ...limits,
    maxMessages: Math.max(
      1,
      Math.min(20, limits.maxMessages ?? DEFAULT_CONTEXT_LIMITS.maxMessages),
    ),
    totalBytes: Math.min(CONTEXT_MAX_BYTES, limits.totalBytes ?? CONTEXT_MAX_BYTES),
  };

  // 1. Contract (<= 32 KiB)
  const contractRaw = JSON.stringify(
    {
      goal: {
        value: draft.goal,
        source: draft.fieldSources.goal,
        refs: draft.fieldRefs.goal ?? [],
      },
      scope: {
        paths: draft.scope,
        source: draft.fieldSources.scope,
        refs: draft.fieldRefs.scope ?? [],
      },
      acceptance: {
        items: draft.acceptance,
        source: draft.fieldSources.acceptance,
        refs: draft.fieldRefs.acceptance ?? [],
      },
    },
    null,
    2,
  );
  let contract = truncateUtf8(contractRaw, cfg.contractBytes, '\n...[truncated]');

  // 2. Decisions & Assumptions (newest first, <= 48 KiB, noting omitted count)
  const sortedDecisions = [...decisions].sort((a, b) => b.createdAt - a.createdAt);
  const daLines: string[] = [];
  let daBytes = 0;
  let omittedDecisionsCount = 0;
  for (let i = 0; i < sortedDecisions.length; i++) {
    const d = sortedDecisions[i];
    const line = `- [decision ${d.id}] (${d.kind}, by=${d.decidedBy}, via=${d.via}, v${d.specVersion}) ${d.summary}`;
    const lineBytes = Buffer.byteLength(line + '\n', 'utf8');
    // Reserve 64 bytes for the "另有 k 条" notice.
    if (daBytes + lineBytes + 64 > cfg.decisionsAssumptionsBytes) {
      omittedDecisionsCount = sortedDecisions.length - i;
      break;
    }
    daLines.push(line);
    daBytes += lineBytes;
  }
  if (omittedDecisionsCount > 0) {
    const noteLine = `...另有 ${omittedDecisionsCount} 条`;
    daLines.push(noteLine);
    daBytes += Buffer.byteLength(noteLine + '\n', 'utf8');
  }
  for (const a of assumptions) {
    const line = `- [assumption ${a.id}] (${a.target}) ${a.text}`;
    const lineBytes = Buffer.byteLength(line + '\n', 'utf8');
    if (daBytes + lineBytes > cfg.decisionsAssumptionsBytes) break;
    daLines.push(line);
    daBytes += lineBytes;
  }
  let decisionsAndAssumptions = truncateUtf8(
    daLines.join('\n'),
    cfg.decisionsAssumptionsBytes,
    '\n...[truncated]',
  );

  // 3. Discussion messages: last N in original order, each truncated to 4 KiB (<= 40 KiB total)
  const recentSlice = messages.slice(-cfg.maxMessages);
  const includedMessages: DraftMessageItem[] = [];
  const msgLines: string[] = [];
  let msgBytes = 0;
  for (const m of recentSlice) {
    const truncText = truncateUtf8(m.text, cfg.maxMessageBytes, ' [已截断]');
    const line = `[#${m.seq} ${m.author}]: ${truncText}`;
    const lineBytes = Buffer.byteLength(line + '\n', 'utf8');
    if (msgBytes + lineBytes > cfg.messagesBytes) {
      const remaining = cfg.messagesBytes - msgBytes;
      if (remaining > 32) {
        const fitted = truncateUtf8(line, remaining, ' [已截断]');
        msgLines.push(fitted);
        includedMessages.push({ ...m, text: truncText });
        msgBytes += Buffer.byteLength(fitted + '\n', 'utf8');
      }
      break;
    }
    msgLines.push(line);
    includedMessages.push({ ...m, text: truncText });
    msgBytes += lineBytes;
  }
  let messagesSection = truncateUtf8(msgLines.join('\n'), cfg.messagesBytes, '\n[已截断]');

  // 4. Git (<= 8 KiB, each line <= 200 bytes)
  const gitLines = [
    `branch: ${truncateUtf8(git.branch, GIT_LINE_MAX_BYTES)}`,
    ...git.commits.slice(0, 20).map((c) => truncateUtf8(c, GIT_LINE_MAX_BYTES)),
  ];
  let gitSection = truncateUtf8(gitLines.join('\n'), cfg.gitBytes);

  // 5. Background notes (<= 16 KiB)
  const noteLines = notes.map(
    (n) =>
      `- [${n.id}] (${n.source}) ${n.text}${n.refs.length ? ` [refs: ${n.refs.join(', ')}]` : ''}`,
  );
  let notesSection = truncateUtf8(noteLines.join('\n'), cfg.notesBytes, '\n...[truncated]');

  // 6. Full record index (metadata only, never bodies, <= 2 KiB)
  const idxLines = recordIndex.map((r) => `- ${r.relPath} (${r.bytes} B): ${r.summary}`);
  let recordIndexSection = truncateUtf8(idxLines.join('\n'), cfg.recordIndexBytes);

  const render = () =>
    [
      '### contract',
      contract,
      '### decisions_and_assumptions',
      decisionsAndAssumptions,
      '### messages',
      messagesSection,
      '### git',
      gitSection,
      '### notes',
      notesSection,
      '### record_index',
      recordIndexSection,
    ].join('\n');

  // Enforce hard total ceiling CONTEXT_MAX_BYTES (144 KiB) by trimming lower-priority sections first.
  let rendered = render();
  let totalBytes = Buffer.byteLength(rendered, 'utf8');
  if (totalBytes > cfg.totalBytes) {
    const trimOrder: Array<() => void> = [
      () => {
        const excess = totalBytes - cfg.totalBytes;
        const cur = Buffer.byteLength(gitSection, 'utf8');
        gitSection = truncateUtf8(gitSection, Math.max(0, cur - excess));
      },
      () => {
        const excess = totalBytes - cfg.totalBytes;
        const cur = Buffer.byteLength(recordIndexSection, 'utf8');
        recordIndexSection = truncateUtf8(recordIndexSection, Math.max(0, cur - excess));
      },
      () => {
        const excess = totalBytes - cfg.totalBytes;
        const cur = Buffer.byteLength(messagesSection, 'utf8');
        messagesSection = truncateUtf8(messagesSection, Math.max(0, cur - excess), '\n[已截断]');
      },
      () => {
        const excess = totalBytes - cfg.totalBytes;
        const cur = Buffer.byteLength(decisionsAndAssumptions, 'utf8');
        decisionsAndAssumptions = truncateUtf8(
          decisionsAndAssumptions,
          Math.max(0, cur - excess),
          '\n...[truncated]',
        );
      },
      () => {
        const excess = totalBytes - cfg.totalBytes;
        const cur = Buffer.byteLength(notesSection, 'utf8');
        notesSection = truncateUtf8(notesSection, Math.max(0, cur - excess), '\n...[truncated]');
      },
      () => {
        const excess = totalBytes - cfg.totalBytes;
        const cur = Buffer.byteLength(contract, 'utf8');
        contract = truncateUtf8(contract, Math.max(0, cur - excess), '\n...[truncated]');
      },
    ];
    for (const step of trimOrder) {
      if (totalBytes <= cfg.totalBytes) break;
      step();
      rendered = render();
      totalBytes = Buffer.byteLength(rendered, 'utf8');
    }
    if (totalBytes > cfg.totalBytes) {
      rendered = truncateUtf8(rendered, cfg.totalBytes);
      totalBytes = Buffer.byteLength(rendered, 'utf8');
    }
  }

  return {
    sections: {
      contract,
      decisionsAndAssumptions,
      messages: messagesSection,
      git: gitSection,
      notes: notesSection,
      recordIndex: recordIndexSection,
    },
    rendered,
    totalBytes,
    includedMessages,
    omittedDecisionsCount,
  };
}

/** Appends a discussion message to `draft_messages` with monotonic `seq` (R26.18, R26.28). */
export function appendDraftMessage(
  store: Store,
  taskId: string,
  author: string,
  text: string,
  at = Date.now(),
): DraftMessageItem {
  return store.tx(() => {
    const row = store.db
      .prepare('SELECT coalesce(max(seq), 0) AS m FROM draft_messages WHERE task_id = ?')
      .get(taskId) as { m: number };
    const seq = row.m + 1;
    store.sql(
      'INSERT INTO draft_messages(task_id, seq, author, text, at) VALUES (?, ?, ?, ?, ?)',
      taskId,
      seq,
      author,
      text,
      at,
    );
    return { seq, author, text, at };
  });
}

/** Reads the complete persisted discussion history for a draft in chronological order. */
export function listDraftMessages(store: Store, taskId: string): DraftMessageItem[] {
  return store.db
    .prepare('SELECT seq, author, text, at FROM draft_messages WHERE task_id = ? ORDER BY seq ASC')
    .all(taskId) as unknown as DraftMessageItem[];
}
