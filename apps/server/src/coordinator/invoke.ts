import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { shortAcceptanceIds } from '../domain/acceptance.js';
import type { Integration, Task } from '../domain/types.js';
import type { Store } from '../store/store.js';
import {
  checkPaths,
  createRepoPathIndex,
  isBlocking,
  mergeRound,
  type CoordinatorDraftOutput,
  type DraftFieldName,
  type DraftFieldSource,
  type DraftNote,
  type DraftOpenQuestion,
  type DraftSnapshot,
  type DraftSuggestion,
  type ScopePathEntry,
} from '../workflow/propose.js';
import {
  buildRoundContext,
  listDraftMessages,
  readGitContext,
  type DraftAssumptionItem,
  type DraftDecisionItem,
} from './context.js';
import {
  COORDINATOR_DRAFT_SCHEMA,
  CODEX_DRAFT_SCHEMA,
  parseCodexDraft,
  pickResult,
  validateDraftOutput,
  type PickedResult,
} from './output.js';
import {
  appendRunEvent,
  extractThinkingSummary,
  toProgress,
  type CoordinatorProgressEvent,
} from './progress.js';
import { draftRecordsDir, listRecordIndex, writeMessagesRecord } from './records.js';
import {
  diffFingerprints,
  markCoordinatorPending,
  pickCoordinator,
  repoFingerprint,
  type CoordinatorCandidate,
} from './select.js';
import {
  canResume,
  diffSince,
  getActiveSession,
  upsertActiveSession,
  type RoundStateSnapshot,
} from './session.js';
import { renderCoordinatorPrompt, type PromptTemplateKind } from './templates/index.js';

export const DEFAULT_MAX_TURNS = 12;
export const DEFAULT_WALL_TIMEOUT_MS = 60_000;
export const MIN_WALL_TIMEOUT_MS = 10_000;
export const MAX_WALL_TIMEOUT_MS = 300_000;
export const DEFAULT_KILL_GRACE_MS = 2_000;

export function clampWallTimeoutMs(ms: number | undefined, allowShortForTest = false): number {
  const val = ms ?? DEFAULT_WALL_TIMEOUT_MS;
  if (allowShortForTest) return Math.max(50, val);
  return Math.max(MIN_WALL_TIMEOUT_MS, Math.min(MAX_WALL_TIMEOUT_MS, val));
}

/** Builds the read-only bounded Claude Code argv (R26.1, R26.2, R26.5, Task 23.1). */
export function buildClaudeArgv(opts: {
  schemaJson: string;
  maxTurns?: number | null;
  resumeSessionId?: string | null;
  addDir?: string | null;
}): string[] {
  const argv = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--json-schema',
    opts.schemaJson,
    '--tools',
    'Read,Grep,Glob',
    '--allowedTools',
    'Read,Grep,Glob,StructuredOutput',
    '--permission-mode',
    'dontAsk',
    '--disable-slash-commands',
    '--strict-mcp-config',
  ];
  if (opts.maxTurns != null) {
    argv.push('--max-turns', String(opts.maxTurns));
  }
  argv.push('--settings', JSON.stringify({ disableAllHooks: true }));
  if (opts.resumeSessionId) {
    argv.push('--resume', opts.resumeSessionId);
  }
  if (opts.addDir) {
    argv.push('--add-dir', opts.addDir);
  }
  return argv;
}

/** Builds the read-only bounded Codex argv (R26.1, R26.2, Task 23.1). */
export function buildCodexArgv(opts: {
  schemaPath: string;
  outputPath: string;
  repoRoot: string;
  resumeSessionId?: string | null;
}): string[] {
  const argv = opts.resumeSessionId
    ? ['exec', 'resume', opts.resumeSessionId]
    : ['exec', '--ephemeral'];
  argv.push(
    '--ignore-user-config',
    '--ignore-rules',
    '-s',
    'read-only',
    '--json',
    '--output-schema',
    opts.schemaPath,
    '--output-last-message',
    opts.outputPath,
    '-C',
    opts.repoRoot,
    '-c',
    'features.hooks=false',
    '-c',
    'features.plugins=false',
    '-c',
    'features.remote_plugin=false',
    '-c',
    'features.apps=false',
    '-c',
    'features.multi_agent=false',
    '-c',
    'web_search="disabled"',
    '-c',
    'features.shell_tool=false',
    '-c',
    'mcp_servers={}',
    '-c',
    'model_reasoning_summary=auto',
  );
  return argv;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function defaultSignal(pid: number, sig: NodeJS.Signals | 0): void {
  process.kill(pid, sig);
}

function isGroupGone(pgid: number, signalFn: typeof defaultSignal): boolean {
  try {
    signalFn(-pgid, 0);
    return false;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'ESRCH';
  }
}

/**
 * Terminates a detached process group: SIGTERM, waits `graceMs`, then SIGKILL, and verifies
 * `kill(-pgid, 0)` returns ESRCH before returning (R26.6, R26.9, Property 94).
 */
export async function killGroup(
  pgid: number,
  opts: {
    graceMs?: number;
    postKillWaitMs?: number;
    pollMs?: number;
    signalFn?: (pid: number, sig: NodeJS.Signals | 0) => void;
    sleepFn?: (ms: number) => Promise<void>;
  } = {},
): Promise<{ killed: boolean; error?: string }> {
  const graceMs = opts.graceMs ?? DEFAULT_KILL_GRACE_MS;
  const postKillWaitMs = opts.postKillWaitMs ?? 500;
  const pollMs = opts.pollMs ?? 25;
  const signalFn = opts.signalFn ?? defaultSignal;
  const sleepFn = opts.sleepFn ?? defaultSleep;

  if (!Number.isInteger(pgid) || pgid <= 0) {
    return { killed: true };
  }

  try {
    signalFn(-pgid, 'SIGTERM');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ESRCH') return { killed: true };
  }

  const waitUntilGone = async (maxWait: number) => {
    let elapsed = 0;
    while (elapsed < maxWait) {
      if (isGroupGone(pgid, signalFn)) return true;
      const step = Math.min(pollMs, maxWait - elapsed);
      await sleepFn(step);
      elapsed += step;
    }
    return isGroupGone(pgid, signalFn);
  };

  if (await waitUntilGone(graceMs)) return { killed: true };

  try {
    signalFn(-pgid, 'SIGKILL');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ESRCH') return { killed: true };
  }

  if (await waitUntilGone(postKillWaitMs)) return { killed: true };

  return {
    killed: false,
    error: `process group ${pgid} still alive after SIGTERM and SIGKILL`,
  };
}

export type CoordinatorRunStatus =
  | 'ok'
  | 'invalid'
  | 'budget_turns'
  | 'budget_wall'
  | 'boundary_violation'
  | 'unavailable'
  | 'kill_failed';

export interface InvokeCoordinatorOptions {
  harness: 'claude' | 'codex';
  command: string[];
  repoRoot: string;
  stateDir: string;
  taskId: string;
  round: number;
  roundId: string;
  prompt: string;
  maxTurns?: number | null;
  wallTimeoutMs?: number;
  killGraceMs?: number;
  allowShortTimeoutForTest?: boolean;
  resumeSessionId?: string | null;
  addDir?: string | null;
  secrets?: readonly string[];
  onProgress?: (event: CoordinatorProgressEvent) => void;
  /** Official init metadata used by the isolated capability probe. */
  onToolInventory?: (names: string[]) => void;
  signal?: AbortSignal;
  onSpawn?: (pgid: number) => void;
  killGroupFn?: typeof killGroup;
}

export interface InvokeCoordinatorResult {
  status: CoordinatorRunStatus;
  lastValidOutput: CoordinatorDraftOutput | null;
  usage: Record<string, unknown> | 'unknown';
  sessionId: string | null;
  contextTokens: number | null;
  modelWindow: number | null;
  eventsRef: string;
  exitCode: number | null;
  resumeFailed: boolean;
  error?: string;
}

/**
 * Spawns a bounded, read-only coordinator CLI invocation in its own detached process group
 * (R26.1, R26.2, R26.4, R26.5, R26.6, R26.9, R26.14, R26.15, Property 94).
 */
export async function invokeCoordinator(
  opts: InvokeCoordinatorOptions,
): Promise<InvokeCoordinatorResult> {
  const wallTimeoutMs = clampWallTimeoutMs(opts.wallTimeoutMs, opts.allowShortTimeoutForTest);
  const killGraceMs = opts.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const doKillGroup = opts.killGroupFn ?? killGroup;
  const eventsRef = `coordinator/${opts.taskId}/${opts.round}.jsonl`;

  let tempDir: string | null = null;
  let codexOutputPath: string | null = null;
  let argv: string[];

  const schemaJson = JSON.stringify(COORDINATOR_DRAFT_SCHEMA);
  if (opts.harness === 'claude') {
    argv = [
      ...opts.command.slice(1),
      ...buildClaudeArgv({
        schemaJson,
        maxTurns: opts.maxTurns,
        resumeSessionId: opts.resumeSessionId,
        addDir: opts.addDir,
      }),
    ];
  } else {
    tempDir = mkdtempSync(join(tmpdir(), 'baton-coord-'));
    const schemaPath = join(tempDir, 'schema.json');
    codexOutputPath = join(tempDir, 'last-message.json');
    writeFileSync(schemaPath, JSON.stringify(CODEX_DRAFT_SCHEMA), 'utf8');
    argv = [
      ...opts.command.slice(1),
      ...buildCodexArgv({
        schemaPath,
        outputPath: codexOutputPath,
        repoRoot: opts.repoRoot,
        resumeSessionId: opts.resumeSessionId,
      }),
    ];
  }

  let lastValidOutput: CoordinatorDraftOutput | null = null;
  let usage: Record<string, unknown> | 'unknown' = 'unknown';
  let sessionId: string | null = null;
  let contextTokens: number | null = null;
  let modelWindow: number | null = null;
  let hitMaxTurns = false;
  let timedOut = false;
  let killFailed = false;
  let killError: string | undefined;
  let stderrText = '';

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: Record<string, unknown>;
    try {
      const v = JSON.parse(trimmed);
      if (!v || typeof v !== 'object' || Array.isArray(v)) return;
      parsed = v as Record<string, unknown>;
    } catch {
      return;
    }

    if (parsed.type === 'system' && parsed.subtype === 'init' && Array.isArray(parsed.tools))
      opts.onToolInventory?.(
        parsed.tools.filter((name): name is string => typeof name === 'string'),
      );
    if (parsed.type === 'thread.started' && typeof parsed.thread_id === 'string')
      sessionId = parsed.thread_id;
    if (typeof parsed.session_id === 'string' && parsed.session_id) {
      sessionId = parsed.session_id;
    }

    const prog = toProgress(parsed, {
      repoRoot: opts.repoRoot,
      taskId: opts.taskId,
      roundId: opts.roundId,
      secrets: opts.secrets,
    });
    if (prog) {
      appendRunEvent(opts.stateDir, opts.taskId, opts.round, { kind: 'progress', event: prog });
      opts.onProgress?.(prog);
    }

    const thinking = extractThinkingSummary(parsed, {
      taskId: opts.taskId,
      round: opts.round,
      secrets: opts.secrets,
    });
    if (thinking) {
      appendRunEvent(opts.stateDir, opts.taskId, opts.round, thinking);
    }

    if (parsed.subtype === 'error_max_turns' || parsed.stop_reason === 'max_turns') {
      hitMaxTurns = true;
    }

    if (parsed.type === 'result' || parsed.type === 'turn.completed') {
      if (parsed.usage && typeof parsed.usage === 'object' && !Array.isArray(parsed.usage)) {
        const u = parsed.usage as Record<string, unknown>;
        usage = u;
        if (typeof u.context_tokens === 'number') contextTokens = u.context_tokens;
        else if (typeof u.input_tokens === 'number') contextTokens = u.input_tokens;
        if (typeof u.model_window === 'number') modelWindow = u.model_window;
      }
      const candidate = parsed.structured_output ?? parsed.output ?? parsed.result;
      if (candidate !== undefined) {
        const maybeObj =
          typeof candidate === 'string'
            ? (() => {
                try {
                  return JSON.parse(candidate);
                } catch {
                  return null;
                }
              })()
            : candidate;
        const checked = validateDraftOutput(maybeObj);
        if (checked.ok) lastValidOutput = checked.value;
      }
    } else if (parsed.structured_output !== undefined) {
      const checked = validateDraftOutput(parsed.structured_output);
      if (checked.ok) lastValidOutput = checked.value;
    }
  };

  try {
    const exitCode = await new Promise<number | null>((resolveExit, rejectSpawn) => {
      const child = spawn(opts.command[0], argv, {
        cwd: opts.repoRoot,
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let stdoutBuf = '';
      let settled = false;
      let killing = false;
      const finish = (code: number | null) => {
        if (settled) return;
        settled = true;
        opts.signal?.removeEventListener('abort', terminate);
        clearTimeout(timer);
        if (stdoutBuf.trim()) processLine(stdoutBuf);
        resolveExit(code);
      };

      const terminate = () => {
        if (settled || killing) return;
        timedOut = !opts.signal?.aborted;
        killing = true;
        const pgid = child.pid;
        if (pgid) {
          void doKillGroup(pgid, { graceMs: killGraceMs }).then((res) => {
            if (!res.killed) {
              killFailed = true;
              killError = res.error;
            }
            finish(null);
          });
        } else {
          finish(null);
        }
      };
      const timer = setTimeout(terminate, wallTimeoutMs);
      opts.signal?.addEventListener('abort', terminate, { once: true });
      if (opts.signal?.aborted) terminate();

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf8');
        let idx = stdoutBuf.indexOf('\n');
        while (idx !== -1) {
          const line = stdoutBuf.slice(0, idx);
          stdoutBuf = stdoutBuf.slice(idx + 1);
          processLine(line);
          idx = stdoutBuf.indexOf('\n');
        }
      });

      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderrText.length < 4096) stderrText += chunk.toString('utf8');
      });

      if (child.pid) opts.onSpawn?.(child.pid);
      child.on('error', (err) => {
        opts.signal?.removeEventListener('abort', terminate);
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          rejectSpawn(err);
        }
      });

      child.on('close', (code) => {
        if (killing) return;
        if (child.pid && !isGroupGone(child.pid, defaultSignal)) {
          killing = true;
          void doKillGroup(child.pid, { graceMs: killGraceMs }).then((result) => {
            killFailed = !result.killed;
            killError = result.error;
            finish(code);
          });
        } else finish(code);
      });

      // Deliver prompt via stdin and close immediately (R26.2).
      child.stdin?.on('error', () => {
        /* Early CLI exit closes its input pipe. */
      });
      child.stdin?.write(opts.prompt, 'utf8');
      child.stdin?.end();
    });

    // For Codex, read `--output-last-message` file if present.
    if (codexOutputPath && existsSync(codexOutputPath)) {
      try {
        const checked = parseCodexDraft(readFileSync(codexOutputPath, 'utf8'));
        if (checked.ok) lastValidOutput = checked.value;
      } catch {
        // Ignore invalid output file; status becomes invalid below.
      }
    }

    let status: CoordinatorRunStatus;
    if (killFailed) status = 'kill_failed';
    else if (timedOut) status = 'budget_wall';
    else if (hitMaxTurns) status = 'budget_turns';
    else if (exitCode === 0 && lastValidOutput) status = 'ok';
    else status = 'invalid';

    const resumeFailed = Boolean(opts.resumeSessionId) && status !== 'ok';
    appendRunEvent(opts.stateDir, opts.taskId, opts.round, {
      kind: 'meta',
      taskId: opts.taskId,
      round: opts.round,
      status,
      at: Date.now(),
    });

    return {
      status,
      lastValidOutput,
      usage,
      sessionId,
      contextTokens,
      modelWindow,
      eventsRef,
      exitCode,
      resumeFailed,
      error:
        killError ??
        (exitCode && exitCode !== 0 ? stderrText.trim() || `exit ${exitCode}` : undefined),
    };
  } finally {
    if (tempDir) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  }
}

export interface RunCoordinatorRoundOptions {
  taskId: string;
  repoRoot: string;
  stateDir: string;
  template: PromptTemplateKind;
  candidates: readonly CoordinatorCandidate[];
  wallTimeoutMs?: number;
  maxTurns?: number;
  killGraceMs?: number;
  allowShortTimeoutForTest?: boolean;
  signal?: AbortSignal;
  onSpawn?: (pgid: number) => void;
  onReserved?: () => void;
  previousSnapshot?: RoundStateSnapshot;
  onProgress?: (event: CoordinatorProgressEvent) => void;
  invokeFn?: typeof invokeCoordinator;
  now?: () => number;
}

export interface RunCoordinatorRoundResult {
  queued?: boolean;
  runId?: string;
  round?: number;
  status: CoordinatorRunStatus;
  usedResume: boolean;
  fellBackToRebuild: boolean;
  picked?: PickedResult;
  changedPaths?: string[];
  hasQueuedMessages: boolean;
  unavailableReason?: string;
}

function readDraftDecisions(store: Store, taskId: string): DraftDecisionItem[] {
  const rows = store.db
    .prepare(
      'SELECT id, kind, decided_by, via, spec_version, created_at, doc FROM decisions WHERE task_id = ? ORDER BY created_at DESC',
    )
    .all(taskId) as {
    id: string;
    kind: string;
    decided_by: string;
    via: string;
    spec_version: number;
    created_at: number;
    doc: string;
  }[];
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    decidedBy: r.decided_by,
    via: r.via,
    specVersion: r.spec_version,
    createdAt: r.created_at,
    summary: r.doc,
  }));
}

function readDraftAssumptions(store: Store, taskId: string): DraftAssumptionItem[] {
  const rows = store.db
    .prepare('SELECT id, doc FROM assumptions WHERE task_id = ?')
    .all(taskId) as { id: string; doc: string }[];
  return rows.map((r) => {
    const d = JSON.parse(r.doc) as { text?: string; target?: string };
    return { id: r.id, text: d.text ?? '', target: d.target ?? 'other' };
  });
}

function readOpenQuestions(store: Store, taskId: string): DraftOpenQuestion[] {
  const rows = store.db
    .prepare(
      'SELECT id, blocking, state, doc FROM open_questions WHERE task_id = ? ORDER BY created_at ASC',
    )
    .all(taskId) as { id: string; blocking: number; state: string; doc: string }[];
  return rows.map((r) => {
    const d = JSON.parse(r.doc) as Partial<DraftOpenQuestion>;
    return {
      id: r.id,
      target: d.target ?? 'other',
      text: d.text ?? '',
      options: d.options ?? [],
      blocking: r.blocking === 1,
      state: r.state as DraftOpenQuestion['state'],
    };
  });
}

function taskToSnapshot(
  task: Task & Record<string, unknown>,
  openQuestions: DraftOpenQuestion[],
): DraftSnapshot {
  const sources = (task.fieldSources ?? {}) as Partial<Record<DraftFieldName, DraftFieldSource>>;
  const scopePaths: ScopePathEntry[] = Array.isArray(task.scopePaths)
    ? (task.scopePaths as string[]).map((p) => ({ path: p, new: false }))
    : task.scope
      ? task.scope
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((p) => ({ path: p, new: false }))
      : [];
  return {
    goal: task.goal,
    scope: scopePaths,
    acceptance: task.acceptance,
    fieldSources: {
      goal: sources.goal ?? 'coordinator',
      scope: sources.scope ?? 'coordinator',
      acceptance: sources.acceptance ?? 'coordinator',
    },
    fieldRefs: (task.fieldRefs as Record<DraftFieldName, string[]>) ?? {
      goal: [],
      scope: [],
      acceptance: [],
    },
    notes: (task.draftNotes as DraftNote[]) ?? [],
    openQuestions,
  };
}

/**
 * Orchestrates one coordinator drafting or discussion round end-to-end:
 * - Single-flight per draft via `coordinator_runs` partial unique index (R26.28).
 * - Harness selection & unavailable fallback (R26.1, R26.25).
 * - Session resume with same-round automatic fallback to rebuilt context (R26.19, R26.31, Property 104).
 * - Read-only `repoFingerprint` + draft records dir check before/after (R26.27, R26.30).
 * - Output validation, path checking, `pickResult`, `mergeRound`, and persistence (R26.3, R26.7, R26.20–23).
 */
export async function runCoordinatorRound(
  store: Store,
  opts: RunCoordinatorRoundOptions,
): Promise<RunCoordinatorRoundResult> {
  const nowFn = opts.now ?? Date.now;
  const invokeFn = opts.invokeFn ?? invokeCoordinator;

  const task = store.get<Task & Record<string, unknown>>('tasks', opts.taskId);
  if (!task || task.status !== 'DRAFT') {
    return {
      status: 'unavailable',
      usedResume: false,
      fellBackToRebuild: false,
      hasQueuedMessages: false,
      unavailableReason: 'task_not_draft',
    };
  }

  // Reserve the single running slot for this draft (R26.28, Property 94).
  const selection = pickCoordinator(opts.candidates);
  const runId = randomUUID();
  const startedAt = nowFn();

  let round: number;
  try {
    round = store.tx(() => {
      const existingRunning = store.db
        .prepare("SELECT id FROM coordinator_runs WHERE task_id = ? AND status = 'running'")
        .get(opts.taskId);
      if (existingRunning) throw new Error('ALREADY_RUNNING');
      const maxRow = store.db
        .prepare('SELECT coalesce(max(round), -1) AS m FROM coordinator_runs WHERE task_id = ?')
        .get(opts.taskId) as { m: number };
      const nextRound = maxRow.m + 1;
      const harnessName = selection.available ? selection.integration.kind : 'none';
      const harnessVer = selection.available ? selection.integration.version : 'none';
      const initStatus = selection.available ? 'running' : 'unavailable';
      store.sql(
        `INSERT INTO coordinator_runs(id, task_id, proposal_id, round, harness, harness_version, status, started_at, ended_at, usage, events_ref)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, 'unknown', ?)`,
        runId,
        opts.taskId,
        nextRound,
        harnessName,
        harnessVer,
        initStatus,
        startedAt,
        selection.available ? null : startedAt,
        `coordinator/${opts.taskId}/${nextRound}.jsonl`,
      );
      opts.onReserved?.();
      return nextRound;
    });
  } catch (err) {
    if ((err as Error).message === 'ALREADY_RUNNING' || String(err).includes('UNIQUE')) {
      return {
        queued: true,
        status: 'ok',
        usedResume: false,
        fellBackToRebuild: false,
        hasQueuedMessages: true,
      };
    }
    throw err;
  }

  // Unavailable fallback (R26.25): keep user goal, record reason, no intervention event.
  if (!selection.available) {
    store.tx(() => {
      const cur = store.get<Task & Record<string, unknown>>('tasks', opts.taskId)!;
      store.put('tasks', opts.taskId, {
        ...cur,
        coordinatorStatus: {
          ...cur.coordinatorStatus,
          state: 'unavailable',
          reason: selection.details,
        },
      });
    });
    return {
      runId,
      round,
      status: 'unavailable',
      usedResume: false,
      fellBackToRebuild: false,
      hasQueuedMessages: false,
      unavailableReason: selection.reason,
    };
  }

  const integration: Integration = selection.integration;
  const messagesBefore = listDraftMessages(store, opts.taskId);
  const lastMsgSeqBefore =
    messagesBefore.length > 0 ? messagesBefore[messagesBefore.length - 1].seq : 0;
  writeMessagesRecord(opts.stateDir, opts.taskId, messagesBefore);

  const openQuestions = readOpenQuestions(store, opts.taskId);
  const decisions = readDraftDecisions(store, opts.taskId);
  const assumptions = readDraftAssumptions(store, opts.taskId);
  const draftSnap = taskToSnapshot(task, openQuestions);
  const recordIndex = listRecordIndex(opts.stateDir, opts.taskId, messagesBefore.length);
  const git = readGitContext(opts.repoRoot);

  const rebuiltContext = buildRoundContext(
    draftSnap,
    draftSnap.notes,
    decisions,
    assumptions,
    messagesBefore,
    recordIndex,
    git,
  );
  const rebuildPrompt = renderCoordinatorPrompt(opts.template, {
    context: rebuiltContext.rendered,
    record_directory: draftRecordsDir(opts.stateDir, opts.taskId),
  });

  // Check whether we can resume an existing active coordinator session (R26.31, Property 104).
  const activeSession = getActiveSession(store, opts.taskId);
  const lastRunRow = store.db
    .prepare(
      'SELECT status FROM coordinator_runs WHERE task_id = ? AND round < ? ORDER BY round DESC LIMIT 1',
    )
    .get(opts.taskId, round) as { status: string } | undefined;

  const shouldResume = canResume(
    activeSession,
    { taskId: opts.taskId, status: task.status },
    {
      harness: integration.kind,
      harnessVersion: integration.version,
      envFingerprint: integration.fingerprint,
      resumeSupported: selection.supportsResume,
    },
    lastRunRow?.status ?? null,
  );

  const importCursor = store.db
    .prepare('SELECT coalesce(max(rowid),0) AS seq FROM imported_discussions WHERE task_id=?')
    .get(opts.taskId)!;
  const fpBefore = repoFingerprint(opts.repoRoot, {
    stateDir: opts.stateDir,
    taskId: opts.taskId,
  });

  const addDir = draftRecordsDir(opts.stateDir, opts.taskId);
  const maxTurns = selection.supportsMaxTurns ? (opts.maxTurns ?? DEFAULT_MAX_TURNS) : null;

  let usedResume = false;
  let fellBackToRebuild = false;
  let invokeResult: InvokeCoordinatorResult;

  if (shouldResume && activeSession) {
    usedResume = true;
    const delta = opts.previousSnapshot
      ? diffSince(opts.previousSnapshot, {
          contract: draftSnap,
          notes: draftSnap.notes,
          decisions,
          assumptions,
        })
      : null;
    const resumePrompt = renderCoordinatorPrompt(opts.template, {
      new_messages: JSON.stringify(messagesBefore.slice(-5)),
      ...(delta ? { delta: JSON.stringify(delta) } : { context: rebuiltContext.rendered }),
      record_directory: addDir,
    });

    invokeResult = await invokeFn({
      harness: integration.kind as 'claude' | 'codex',
      command: integration.command,
      repoRoot: opts.repoRoot,
      stateDir: opts.stateDir,
      taskId: opts.taskId,
      round,
      roundId: runId,
      prompt: resumePrompt,
      maxTurns,
      wallTimeoutMs: opts.wallTimeoutMs,
      killGraceMs: opts.killGraceMs,
      allowShortTimeoutForTest: opts.allowShortTimeoutForTest,
      resumeSessionId: activeSession.sessionId,
      addDir,
      onProgress: opts.onProgress,
      signal: opts.signal,
      onSpawn: opts.onSpawn,
    });

    // If resume failed, immediately fall back to rebuilt context in the same round (R26.19, Property 104).
    if (
      !opts.signal?.aborted &&
      invokeResult.resumeFailed &&
      invokeResult.status !== 'kill_failed'
    ) {
      fellBackToRebuild = true;
      usedResume = false;
      invokeResult = await invokeFn({
        harness: integration.kind as 'claude' | 'codex',
        command: integration.command,
        repoRoot: opts.repoRoot,
        stateDir: opts.stateDir,
        taskId: opts.taskId,
        round,
        roundId: runId,
        prompt: rebuildPrompt,
        maxTurns,
        wallTimeoutMs: opts.wallTimeoutMs,
        killGraceMs: opts.killGraceMs,
        allowShortTimeoutForTest: opts.allowShortTimeoutForTest,
        resumeSessionId: null,
        addDir,
        onProgress: opts.onProgress,
        signal: opts.signal,
        onSpawn: opts.onSpawn,
      });
    }
  } else {
    invokeResult = await invokeFn({
      harness: integration.kind as 'claude' | 'codex',
      command: integration.command,
      repoRoot: opts.repoRoot,
      stateDir: opts.stateDir,
      taskId: opts.taskId,
      round,
      roundId: runId,
      prompt: rebuildPrompt,
      maxTurns,
      wallTimeoutMs: opts.wallTimeoutMs,
      killGraceMs: opts.killGraceMs,
      allowShortTimeoutForTest: opts.allowShortTimeoutForTest,
      resumeSessionId: null,
      addDir,
      onProgress: opts.onProgress,
      signal: opts.signal,
      onSpawn: opts.onSpawn,
    });
  }

  const endedAt = nowFn();
  const usageStr =
    invokeResult.usage === 'unknown' ? 'unknown' : JSON.stringify(invokeResult.usage);

  // Check kill_failed first (R26.9).
  if (invokeResult.status === 'kill_failed') {
    store.tx(() => {
      store.sql(
        'UPDATE coordinator_runs SET status = ?, ended_at = ?, usage = ? WHERE id = ?',
        'kill_failed',
        endedAt,
        usageStr,
        runId,
      );
      const current = store.get<Task>('tasks', opts.taskId);
      if (current?.status === 'DRAFT')
        store.put('tasks', current.id, {
          ...current,
          coordinatorStatus: { state: 'unavailable', reason: 'kill_failed' },
        });
      markCoordinatorPending(
        store,
        integration,
        'coordinator_wall_timeout',
        invokeResult.eventsRef,
        endedAt,
      );
      store.sql(
        'INSERT INTO events(id,task_id,version,kind,body,dedupe_key) VALUES (?,?,?,?,?,?)',
        randomUUID(),
        opts.taskId,
        task.version,
        'coordinator.kill_failed',
        JSON.stringify({
          runId,
          harness: integration.kind,
          error: invokeResult.error,
          at: endedAt,
        }),
        null,
      );
    });
    return {
      runId,
      round,
      status: 'kill_failed',
      usedResume,
      fellBackToRebuild,
      hasQueuedMessages: false,
    };
  }

  // Verify read-only boundary before applying any output (R26.27, R26.30).
  // A concurrently accepted paste or push creates an immutable record for the next round.
  // Exclude only those exact server-recorded bytes when comparing this round's baseline.
  const newRecords = new Map(
    store.db
      .prepare('SELECT content_ref,sha256 FROM imported_discussions WHERE task_id=? AND rowid>?')
      .all(opts.taskId, importCursor.seq)
      .map((row) => [String(row.content_ref), String(row.sha256)]),
  );
  const fpAfter = repoFingerprint(opts.repoRoot, {
    newRecords,
    stateDir: opts.stateDir,
    taskId: opts.taskId,
  });
  const fpDiff = diffFingerprints(fpBefore, fpAfter);
  if (!fpDiff.equal) {
    store.tx(() => {
      store.sql(
        'UPDATE coordinator_runs SET status = ?, ended_at = ?, usage = ? WHERE id = ?',
        'boundary_violation',
        endedAt,
        usageStr,
        runId,
      );
      const current = store.get<Task>('tasks', opts.taskId);
      if (current?.status === 'DRAFT')
        store.put('tasks', current.id, {
          ...current,
          coordinatorStatus: { state: 'unavailable', reason: 'boundary_violation' },
        });
      markCoordinatorPending(
        store,
        integration,
        'coordinator_readonly',
        invokeResult.eventsRef,
        endedAt,
      );
      store.sql(
        'INSERT INTO events(id,task_id,version,kind,body,dedupe_key) VALUES (?,?,?,?,?,?)',
        randomUUID(),
        opts.taskId,
        task.version,
        'coordinator.boundary_violation',
        JSON.stringify({
          runId,
          harness: integration.kind,
          changedPaths: fpDiff.changedPaths,
          at: endedAt,
        }),
        null,
      );
    });
    return {
      runId,
      round,
      status: 'boundary_violation',
      usedResume,
      fellBackToRebuild,
      changedPaths: fpDiff.changedPaths,
      hasQueuedMessages: false,
    };
  }

  if (opts.signal?.aborted) {
    store.tx(() => {
      store.sql(
        "UPDATE coordinator_runs SET status='invalid', ended_at=?, usage=? WHERE id=?",
        endedAt,
        usageStr,
        runId,
      );
      const current = store.get<Task>('tasks', opts.taskId);
      if (current?.status === 'DRAFT')
        store.put('tasks', current.id, { ...current, coordinatorStatus: { state: 'idle' } });
    });
    return {
      runId,
      round,
      status: 'invalid',
      usedResume,
      fellBackToRebuild,
      hasQueuedMessages: false,
    };
  }
  const picked = pickResult(
    { status: invokeResult.status, lastValidOutput: invokeResult.lastValidOutput },
    { isDiscussionRound: round > 0, userGoal: task.goal },
  );

  store.tx(() => {
    store.sql(
      'UPDATE coordinator_runs SET status = ?, ended_at = ?, usage = ? WHERE id = ?',
      invokeResult.status,
      endedAt,
      usageStr,
      runId,
    );

    const curTask = store.get<Task & Record<string, unknown>>('tasks', opts.taskId)!;
    if (curTask?.status !== 'DRAFT') return;
    if (picked.kind === 'output') {
      const repoIndex = createRepoPathIndex(opts.repoRoot);
      const checked = checkPaths(picked.output, repoIndex);
      const curOpenQuestions = readOpenQuestions(store, opts.taskId);
      const curSnap = taskToSnapshot(curTask, curOpenQuestions);
      const merged = mergeRound(curSnap, checked.output, runId);
      const existingSuggestions = (curTask.draftSuggestions as DraftSuggestion[]) ?? [];

      store.put('tasks', opts.taskId, {
        ...curTask,
        goal: merged.next.goal,
        scope: merged.updates.includes('scope')
          ? merged.next.scope.map((s) => s.path).join(', ')
          : curTask.scope,
        scopePaths: merged.next.scope.map((s) => s.path),
        acceptance: merged.next.acceptance,
        acceptanceIds: shortAcceptanceIds(merged.next.acceptance),
        version: curTask.version + 1,
        modifiedFields: merged.updates,
        ...(merged.updates.length ? { changePlan: undefined } : {}),
        fieldSources: {
          ...((curTask.fieldSources as Record<string, unknown>) ?? {}),
          ...merged.next.fieldSources,
        },
        fieldRefs: merged.next.fieldRefs,
        fieldWarnings: checked.fieldWarnings,
        draftNotes: merged.next.notes,
        draftSuggestions: [...existingSuggestions, ...merged.suggestions],
        ignoredInstructions: checked.output.ignored_instructions,
        inferredAnswer: merged.inferred
          ? {
              questionId: merged.inferred.question_id,
              optionIndex: merged.inferred.option_index,
              quote: merged.inferred.quote,
            }
          : null,
        needsCapability: checked.output.needs_capability ?? null,
        coordinatorStatus: picked.notice
          ? { state: 'budget_exceeded', reason: picked.notice }
          : { state: 'ok' },
      });

      for (const q of checked.output.questions) {
        const qId = q.id ?? `q-${randomUUID().slice(0, 8)}`;
        const already = curOpenQuestions.find((x) => x.id === qId);
        if (already) continue;
        const options = q.options.map((o, idx) => ({
          id: o.id ?? `opt-${idx + 1}`,
          label: o.text,
          text: o.text,
          recommended: o.recommended,
        }));
        store.sql(
          `INSERT INTO open_questions(id,task_id,blocking,state,spec_version,created_at,doc)
           VALUES (?,?,?,?,?,?,?)`,
          qId,
          opts.taskId,
          isBlocking(q) ? 1 : 0,
          'open',
          curTask.specVersion,
          endedAt,
          JSON.stringify({
            id: qId,
            taskId: opts.taskId,
            state: 'open',
            blocking: isBlocking(q),
            specVersion: curTask.specVersion,
            createdAt: endedAt,
            affectsFields: ['goal', 'scope', 'acceptance'].includes(q.target) ? [q.target] : [],
            prompt: q.text,
            target: q.target,
            text: q.text,
            options,
            source: 'coordinator',
          }),
        );
      }

      for (const a of checked.output.assumptions) {
        const id = randomUUID();
        store.sql(
          'INSERT INTO assumptions(id,task_id,doc) VALUES (?,?,?)',
          id,
          opts.taskId,
          JSON.stringify({
            id,
            taskId: opts.taskId,
            text: a.text,
            target: a.target,
            editable: true,
          }),
        );
      }
    } else if (picked.kind === 'fallback_initial') {
      store.put('tasks', opts.taskId, {
        ...curTask,
        coordinatorStatus: { state: 'budget_exceeded', reason: picked.notice },
      });
    } else if (picked.kind === 'discard') {
      store.put('tasks', opts.taskId, {
        ...curTask,
        coordinatorStatus: { state: 'unavailable', reason: picked.reason },
      });
    } else if (picked.kind === 'preserve_discussion') {
      store.put('tasks', opts.taskId, {
        ...curTask,
        coordinatorStatus: { state: 'budget_exceeded', reason: picked.notice },
      });
    }
  });

  if (
    invokeResult.status === 'ok' &&
    invokeResult.sessionId &&
    store.get<Task>('tasks', opts.taskId)?.status === 'DRAFT'
  ) {
    upsertActiveSession(
      store,
      {
        taskId: opts.taskId,
        harness: integration.kind,
        harnessVersion: integration.version,
        envFingerprint: integration.fingerprint,
        sessionId: invokeResult.sessionId,
        lastRoundId: runId,
        contextTokens: invokeResult.contextTokens,
        modelWindow: invokeResult.modelWindow,
      },
      endedAt,
    );
  }

  const messagesAfter = listDraftMessages(store, opts.taskId);
  const lastMsgSeqAfter =
    messagesAfter.length > 0 ? messagesAfter[messagesAfter.length - 1].seq : 0;
  if (messagesAfter.length !== messagesBefore.length) {
    writeMessagesRecord(opts.stateDir, opts.taskId, messagesAfter);
  }

  return {
    runId,
    round,
    status: invokeResult.status,
    usedResume,
    fellBackToRebuild,
    picked,
    hasQueuedMessages: lastMsgSeqAfter > lastMsgSeqBefore,
  };
}
