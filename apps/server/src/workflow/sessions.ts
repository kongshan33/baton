import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash } from '../domain/hash.js';
import type { Store } from '../store/store.js';
import { redactText } from './propose.js';

export const SESSION_LIST_TIMEOUT_MS = 2000;
export const SESSION_LIST_MAX_FILES = 200;
export const SESSION_LIST_MAX_PER_KIND = 20;
const HEADER_READ_BYTES = 16 * 1024;
const MAX_SESSION_FILE_BYTES = 8 * 1024 * 1024;

export type SessionHarness = 'claude' | 'codex';

export interface SessionListItem {
  sessionRef: string;
  harness: SessionHarness;
  title: string;
  startedAt: number;
  messageCount: number;
  formatSupported: boolean;
  formatVersion: string | null;
}

interface CachedSessionEntry {
  sessionRef: string;
  projectRepoRealpath: string;
  filePath: string;
  harness: SessionHarness;
  title: string;
  startedAt: number;
  formatSupported: boolean;
  formatVersion: string | null;
}

/**
 * In-memory cache of sessionRefs issued by `draft_session_list` (R6.7b).
 * Never persisted to disk or database; `draft_session_read` only accepts refs present here.
 */
export class SessionListingCache {
  private readonly entries = new Map<string, CachedSessionEntry>();

  register(entry: Omit<CachedSessionEntry, 'sessionRef'>): string {
    const sessionRef = `sref-${randomUUID()}`;
    this.entries.set(sessionRef, { ...entry, sessionRef });
    return sessionRef;
  }

  get(sessionRef: string, projectRepoRealpath: string): CachedSessionEntry | undefined {
    const e = this.entries.get(sessionRef);
    if (!e || e.projectRepoRealpath !== projectRepoRealpath) return undefined;
    return e;
  }

  clearForProject(projectRepoRealpath: string) {
    for (const [k, v] of this.entries) {
      if (v.projectRepoRealpath === projectRepoRealpath) this.entries.delete(k);
    }
  }
}

export class SessionError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Registered format parsers pinned to verified versions (R6.7b, Task 23.13). */
export const SUPPORTED_SESSION_FORMATS = new Set<string>(['claude-jsonl-v1', 'codex-jsonl-v1']);

/** Encodes a repository path the way Claude Code names `~/.claude/projects/<encoded>/`. */
export function encodeClaudeProjectDir(repoRealpath: string): string {
  return repoRealpath.replace(/[^A-Za-z0-9]/g, '-');
}

function tryRealpath(p: string): string | null {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

function readHeadBytes(filePath: string, maxBytes: number): string {
  const fd = openSync(filePath, fsConstants.O_RDONLY);
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const n = readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    const b = block as Record<string, unknown>;
    if (
      (b.type === 'text' || b.type === 'input_text' || b.type === 'output_text') &&
      typeof b.text === 'string'
    ) {
      parts.push(b.text);
    }
  }
  return parts.join('\n').trim();
}

interface HeaderProbe {
  cwd: string | null;
  title: string;
  startedAt: number;
  messageCount: number;
  formatVersion: string | null;
  formatSupported: boolean;
}

function probeClaudeHeader(filePath: string, fallbackMtimeMs: number): HeaderProbe {
  const head = readHeadBytes(filePath, HEADER_READ_BYTES);
  const lines = head.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    return {
      cwd: null,
      title: basename(filePath),
      startedAt: fallbackMtimeMs,
      messageCount: 0,
      formatVersion: null,
      formatSupported: false,
    };
  }

  let cwd: string | null = null;
  let title = '';
  let startedAt = fallbackMtimeMs;
  let messageCount = 0;
  let recognized = false;
  let explicitUnsupported = false;

  for (const line of lines) {
    let parsed: Record<string, unknown>;
    try {
      const v = JSON.parse(line);
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      parsed = v as Record<string, unknown>;
    } catch {
      continue;
    }
    if (
      typeof parsed.formatVersion === 'string' &&
      !SUPPORTED_SESSION_FORMATS.has(parsed.formatVersion)
    ) {
      explicitUnsupported = true;
    }
    if (!cwd && typeof parsed.cwd === 'string') cwd = parsed.cwd;
    if (typeof parsed.timestamp === 'string') {
      const ts = Date.parse(parsed.timestamp);
      if (Number.isFinite(ts) && startedAt === fallbackMtimeMs) startedAt = ts;
    } else if (typeof parsed.timestamp === 'number' && startedAt === fallbackMtimeMs) {
      startedAt = parsed.timestamp;
    }
    if (parsed.type === 'user' || parsed.type === 'assistant') {
      recognized = true;
      const msg = parsed.message as Record<string, unknown> | undefined;
      const text = extractTextFromContent(msg?.content ?? parsed.content);
      if (text) {
        messageCount++;
        if (!title && parsed.type === 'user') {
          title = redactText(text).split(/\r?\n/)[0].slice(0, 80);
        }
      }
    }
  }

  const formatVersion = recognized && !explicitUnsupported ? 'claude-jsonl-v1' : null;
  return {
    cwd,
    title: title || basename(filePath, '.jsonl'),
    startedAt,
    messageCount,
    formatVersion,
    formatSupported: formatVersion !== null && SUPPORTED_SESSION_FORMATS.has(formatVersion),
  };
}

function probeCodexHeader(filePath: string, fallbackMtimeMs: number): HeaderProbe {
  const head = readHeadBytes(filePath, HEADER_READ_BYTES);
  const lines = head.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    return {
      cwd: null,
      title: basename(filePath),
      startedAt: fallbackMtimeMs,
      messageCount: 0,
      formatVersion: null,
      formatSupported: false,
    };
  }

  let cwd: string | null = null;
  let title = '';
  let startedAt = fallbackMtimeMs;
  let messageCount = 0;
  let recognized = false;
  let explicitUnsupported = false;

  for (const line of lines) {
    let parsed: Record<string, unknown>;
    try {
      const v = JSON.parse(line);
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      parsed = v as Record<string, unknown>;
    } catch {
      continue;
    }
    if (
      typeof parsed.formatVersion === 'string' &&
      !SUPPORTED_SESSION_FORMATS.has(parsed.formatVersion)
    ) {
      explicitUnsupported = true;
    }
    const payload = (parsed.payload ?? {}) as Record<string, unknown>;
    if (parsed.type === 'session_meta') {
      recognized = true;
      if (!cwd && typeof payload.cwd === 'string') cwd = payload.cwd;
      if (typeof payload.timestamp === 'string') {
        const ts = Date.parse(payload.timestamp);
        if (Number.isFinite(ts)) startedAt = ts;
      }
    } else if (parsed.type === 'response_item' && payload.type === 'message') {
      recognized = true;
      const role = payload.role;
      if (role === 'user' || role === 'assistant') {
        const text = extractTextFromContent(payload.content);
        if (text) {
          messageCount++;
          if (!title && role === 'user') {
            title = redactText(text).split(/\r?\n/)[0].slice(0, 80);
          }
        }
      }
    } else if (
      parsed.type === 'event_msg' &&
      (payload.type === 'user_message' || payload.type === 'agent_message')
    ) {
      recognized = true;
      const text = typeof payload.message === 'string' ? payload.message : '';
      if (text) {
        messageCount++;
        if (!title && payload.type === 'user_message') {
          title = redactText(text).split(/\r?\n/)[0].slice(0, 80);
        }
      }
    }
  }

  const formatVersion = recognized && !explicitUnsupported ? 'codex-jsonl-v1' : null;
  return {
    cwd,
    title: title || basename(filePath, '.jsonl'),
    startedAt,
    messageCount,
    formatVersion,
    formatSupported: formatVersion !== null && SUPPORTED_SESSION_FORMATS.has(formatVersion),
  };
}

function collectJsonlFilesBounded(
  rootDir: string,
  state: { filesScanned: number; maxFiles: number; deadline: number },
  nowFn: () => number,
): { filePath: string; mtimeMs: number }[] {
  if (!existsSync(rootDir)) return [];
  const results: { filePath: string; mtimeMs: number }[] = [];
  const stack: string[] = [rootDir];

  while (stack.length > 0) {
    if (state.filesScanned >= state.maxFiles || nowFn() >= state.deadline) break;
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (state.filesScanned >= state.maxFiles || nowFn() >= state.deadline) break;
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
        state.filesScanned++;
        try {
          const st = statSync(full);
          results.push({ filePath: full, mtimeMs: st.mtimeMs });
        } catch {
          // Skip unreadable files.
        }
      }
    }
  }
  return results;
}

/**
 * Bounded, read-only scan of local Claude Code and Codex session files filtered by project cwd
 * (R6.7b, Task 23.13, Property 103).
 */
export function draftSessionList(opts: {
  projectRepoPath: string;
  cache: SessionListingCache;
  homeDir?: string;
  timeoutMs?: number;
  maxFiles?: number;
  maxPerKind?: number;
  now?: () => number;
}): { items: SessionListItem[]; truncated: boolean } {
  const nowFn = opts.now ?? Date.now;
  const repoReal = tryRealpath(opts.projectRepoPath) ?? resolve(opts.projectRepoPath);
  const home = opts.homeDir ?? homedir();
  const timeoutMs = opts.timeoutMs ?? SESSION_LIST_TIMEOUT_MS;
  const maxFiles = opts.maxFiles ?? SESSION_LIST_MAX_FILES;
  const maxPerKind = opts.maxPerKind ?? SESSION_LIST_MAX_PER_KIND;
  const state = { filesScanned: 0, maxFiles, deadline: nowFn() + timeoutMs };

  opts.cache.clearForProject(repoReal);

  const claudeDir = join(home, '.claude', 'projects', encodeClaudeProjectDir(repoReal));
  const codexDir = join(home, '.codex', 'sessions');

  const claudeCandidates = collectJsonlFilesBounded(claudeDir, state, nowFn).sort(
    (a, b) => b.mtimeMs - a.mtimeMs,
  );
  const codexCandidates = collectJsonlFilesBounded(codexDir, state, nowFn).sort(
    (a, b) => b.mtimeMs - a.mtimeMs,
  );

  const claudeItems: SessionListItem[] = [];
  for (const f of claudeCandidates) {
    if (claudeItems.length >= maxPerKind || nowFn() >= state.deadline) break;
    let probe: HeaderProbe;
    try {
      probe = probeClaudeHeader(f.filePath, f.mtimeMs);
    } catch {
      continue;
    }
    // Claude stores sessions under the encoded project dir; if cwd is present, verify exact realpath match.
    if (probe.cwd) {
      const cwdReal = tryRealpath(probe.cwd) ?? resolve(probe.cwd);
      if (cwdReal !== repoReal) continue;
    }
    const sessionRef = opts.cache.register({
      projectRepoRealpath: repoReal,
      filePath: f.filePath,
      harness: 'claude',
      title: probe.title,
      startedAt: probe.startedAt,
      formatSupported: probe.formatSupported,
      formatVersion: probe.formatVersion,
    });
    claudeItems.push({
      sessionRef,
      harness: 'claude',
      title: probe.title,
      startedAt: probe.startedAt,
      messageCount: probe.messageCount,
      formatSupported: probe.formatSupported,
      formatVersion: probe.formatVersion,
    });
  }

  const codexItems: SessionListItem[] = [];
  for (const f of codexCandidates) {
    if (codexItems.length >= maxPerKind || nowFn() >= state.deadline) break;
    let probe: HeaderProbe;
    try {
      probe = probeCodexHeader(f.filePath, f.mtimeMs);
    } catch {
      continue;
    }
    if (!probe.cwd) continue;
    const cwdReal = tryRealpath(probe.cwd) ?? resolve(probe.cwd);
    if (cwdReal !== repoReal) continue;

    const sessionRef = opts.cache.register({
      projectRepoRealpath: repoReal,
      filePath: f.filePath,
      harness: 'codex',
      title: probe.title,
      startedAt: probe.startedAt,
      formatSupported: probe.formatSupported,
      formatVersion: probe.formatVersion,
    });
    codexItems.push({
      sessionRef,
      harness: 'codex',
      title: probe.title,
      startedAt: probe.startedAt,
      messageCount: probe.messageCount,
      formatSupported: probe.formatSupported,
      formatVersion: probe.formatVersion,
    });
  }

  const items = [...claudeItems, ...codexItems].sort((a, b) => b.startedAt - a.startedAt);
  const truncated = state.filesScanned >= maxFiles || nowFn() >= state.deadline;
  return { items, truncated };
}

export interface ParsedSessionMessage {
  role: 'user' | 'assistant';
  text: string;
}

function parseSessionMessages(
  harness: SessionHarness,
  rawText: string,
  extraSecrets?: readonly string[],
): ParsedSessionMessage[] {
  const messages: ParsedSessionMessage[] = [];
  for (const line of rawText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let parsed: Record<string, unknown>;
    try {
      const v = JSON.parse(line);
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      parsed = v as Record<string, unknown>;
    } catch {
      continue;
    }
    if (harness === 'claude') {
      if (parsed.type === 'user' || parsed.type === 'assistant') {
        const msg = parsed.message as Record<string, unknown> | undefined;
        const text = extractTextFromContent(msg?.content ?? parsed.content);
        if (text) {
          messages.push({
            role: parsed.type,
            text: redactText(text, extraSecrets),
          });
        }
      }
    } else {
      const payload = (parsed.payload ?? {}) as Record<string, unknown>;
      if (parsed.type === 'response_item' && payload.type === 'message') {
        const role = payload.role;
        if (role === 'user' || role === 'assistant') {
          const text = extractTextFromContent(payload.content);
          if (text) {
            messages.push({
              role,
              text: redactText(text, extraSecrets),
            });
          }
        }
      } else if (
        parsed.type === 'event_msg' &&
        (payload.type === 'user_message' || payload.type === 'agent_message')
      ) {
        const text = typeof payload.message === 'string' ? payload.message : '';
        if (text) {
          messages.push({
            role: payload.type === 'user_message' ? 'user' : 'assistant',
            text: redactText(text, extraSecrets),
          });
        }
      }
    }
  }
  return messages;
}

export interface DraftSessionReadResult {
  harness: SessionHarness;
  title: string;
  messages: ParsedSessionMessage[];
  redactedMarkdown: string;
  sha256: string;
  contentRef?: string;
  importedDiscussionId?: string;
}

function writeReadOnlyImport(stateDir: string, taskId: string, content: string): string {
  const dir = join(stateDir, 'drafts', taskId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const existing = readdirSync(dir).filter((f) => /^import-\d+\.md$/.test(f));
  const nextN =
    existing.reduce(
      (max, f) => Math.max(max, Number(f.slice('import-'.length, -'.md'.length))),
      0,
    ) + 1;
  const target = join(dir, `import-${nextN}.md`);
  const tmp = join(dir, `.import-${nextN}.tmp-${process.pid}-${Date.now()}`);
  writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  chmodSync(tmp, 0o400);
  renameSync(tmp, target);
  return `drafts/${taskId}/import-${nextN}.md`;
}

/**
 * Reads a validated local session file strictly read-only, strips tool payloads, redacts secrets,
 * and optionally persists an `ImportedDiscussion{ kind: 'session' }` (R6.7b, Property 103).
 */
export function draftSessionRead(opts: {
  sessionRef: string;
  projectRepoPath: string;
  cache: SessionListingCache;
  extraSecrets?: readonly string[];
  store?: Store;
  taskId?: string;
  stateDir?: string;
  now?: number;
}): DraftSessionReadResult {
  const repoReal = tryRealpath(opts.projectRepoPath) ?? resolve(opts.projectRepoPath);
  const entry = opts.cache.get(opts.sessionRef, repoReal);
  if (!entry) {
    throw new SessionError(
      400,
      'invalid_session_ref',
      'sessionRef must come from the current draft_session_list call for this project',
    );
  }
  if (
    !entry.formatSupported ||
    !entry.formatVersion ||
    !SUPPORTED_SESSION_FORMATS.has(entry.formatVersion)
  ) {
    throw new SessionError(
      422,
      'session_format_unsupported',
      '会话文件格式不属于已实测的固定版本，请改用推送（baton_propose_task）或粘贴导入',
    );
  }

  const st = statSync(entry.filePath);
  if (st.size > MAX_SESSION_FILE_BYTES) {
    throw new SessionError(
      422,
      'session_file_too_large',
      `session file exceeds ${MAX_SESSION_FILE_BYTES} bytes`,
    );
  }
  const rawText = readFileSync(entry.filePath, 'utf8');
  const messages = parseSessionMessages(entry.harness, rawText, opts.extraSecrets);
  const redactedMarkdown = redactText(
    [
      `# Imported ${entry.harness} session: ${entry.title}`,
      '',
      ...messages.map((m) => `## ${m.role}\n\n${m.text}\n`),
    ].join('\n'),
    opts.extraSecrets,
  );
  const sha256 = hash(redactedMarkdown);

  let contentRef: string | undefined;
  let importedDiscussionId: string | undefined;

  if (opts.store && opts.taskId && opts.stateDir) {
    const now = opts.now ?? Date.now();
    contentRef = writeReadOnlyImport(opts.stateDir, opts.taskId, redactedMarkdown);
    importedDiscussionId = randomUUID();
    opts.store.tx(() => {
      opts.store!.sql(
        `INSERT INTO imported_discussions(id,task_id,kind,content_ref,sha256,imported_at,doc)
         VALUES (?,?,?,?,?,?,?)`,
        importedDiscussionId!,
        opts.taskId!,
        'session',
        contentRef!,
        sha256,
        now,
        JSON.stringify({
          harness: entry.harness,
          title: redactText(entry.title, opts.extraSecrets),
          messageCount: messages.length,
        }),
      );
    });
  }

  return {
    harness: entry.harness,
    title: redactText(entry.title, opts.extraSecrets),
    messages,
    redactedMarkdown,
    sha256,
    contentRef,
    importedDiscussionId,
  };
}
