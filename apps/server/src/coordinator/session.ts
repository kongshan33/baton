import type { Status } from '../domain/types.js';
import type { Store } from '../store/store.js';
import type { DraftNote, DraftSnapshot } from '../workflow/propose.js';
import type { DraftAssumptionItem, DraftDecisionItem } from './context.js';

export const RESUME_MAX_CONTEXT_RATIO = 0.6;

export interface CoordinatorSession {
  taskId: string;
  harness: string;
  harnessVersion: string;
  envFingerprint: string;
  sessionId: string;
  lastRoundId: string | null;
  contextTokens: number | null;
  modelWindow: number | null;
  status: 'active' | 'closed';
  createdAt: number;
  updatedAt: number;
}

export interface CoordinatorResumeObservation {
  harness: string;
  harnessVersion: string;
  envFingerprint: string;
  resumeSupported: boolean;
}

/**
 * Pure check for whether an existing coordinator session may be resumed (R26.31, Property 104).
 * Every single condition must hold; otherwise the round must rebuild context in a fresh session.
 */
export function canResume(
  session: CoordinatorSession | null | undefined,
  draft: { taskId: string; status: Status },
  observation: CoordinatorResumeObservation,
  lastRunStatus: string | null | undefined,
): boolean {
  if (!session || session.status !== 'active') return false;
  if (draft.status !== 'DRAFT') return false;
  if (session.taskId !== draft.taskId) return false;
  if (!observation.resumeSupported) return false;
  if (session.harness !== observation.harness) return false;
  if (session.harnessVersion !== observation.harnessVersion) return false;
  if (session.envFingerprint !== observation.envFingerprint) return false;
  if (lastRunStatus !== 'ok') return false;
  if (
    session.contextTokens == null ||
    session.modelWindow == null ||
    !Number.isFinite(session.contextTokens) ||
    !Number.isFinite(session.modelWindow) ||
    session.modelWindow <= 0
  ) {
    return false;
  }
  return session.contextTokens / session.modelWindow <= RESUME_MAX_CONTEXT_RATIO;
}

export interface RoundStateSnapshot {
  contract: Pick<DraftSnapshot, 'goal' | 'scope' | 'acceptance' | 'fieldSources'>;
  notes: readonly DraftNote[];
  decisions: readonly DraftDecisionItem[];
  assumptions: readonly DraftAssumptionItem[];
}

export interface RoundStateDiff {
  changedFields: Partial<{
    goal: { value: string; source: string };
    scope: { paths: DraftSnapshot['scope']; source: string };
    acceptance: { items: string[]; source: string };
  }>;
  addedNotes: DraftNote[];
  updatedNotes: DraftNote[];
  removedNoteIds: string[];
  addedDecisions: DraftDecisionItem[];
  addedAssumptions: DraftAssumptionItem[];
  removedAssumptionIds: string[];
}

/**
 * Computes the structured delta of contract fields, background notes, decisions, and assumptions
 * since the previous round for resumed sessions (R26.17, Task 23.3a).
 */
export function diffSince(prev: RoundStateSnapshot, curr: RoundStateSnapshot): RoundStateDiff {
  const changedFields: RoundStateDiff['changedFields'] = {};
  if (
    prev.contract.goal !== curr.contract.goal ||
    prev.contract.fieldSources.goal !== curr.contract.fieldSources.goal
  ) {
    changedFields.goal = { value: curr.contract.goal, source: curr.contract.fieldSources.goal };
  }
  if (
    JSON.stringify(prev.contract.scope) !== JSON.stringify(curr.contract.scope) ||
    prev.contract.fieldSources.scope !== curr.contract.fieldSources.scope
  ) {
    changedFields.scope = { paths: curr.contract.scope, source: curr.contract.fieldSources.scope };
  }
  if (
    JSON.stringify(prev.contract.acceptance) !== JSON.stringify(curr.contract.acceptance) ||
    prev.contract.fieldSources.acceptance !== curr.contract.fieldSources.acceptance
  ) {
    changedFields.acceptance = {
      items: curr.contract.acceptance,
      source: curr.contract.fieldSources.acceptance,
    };
  }

  const prevNotes = new Map(prev.notes.map((n) => [n.id, n]));
  const currNotes = new Map(curr.notes.map((n) => [n.id, n]));
  const addedNotes: DraftNote[] = [];
  const updatedNotes: DraftNote[] = [];
  const removedNoteIds: string[] = [];

  for (const [id, n] of currNotes) {
    const old = prevNotes.get(id);
    if (!old) addedNotes.push(n);
    else if (JSON.stringify(old) !== JSON.stringify(n)) updatedNotes.push(n);
  }
  for (const id of prevNotes.keys()) {
    if (!currNotes.has(id)) removedNoteIds.push(id);
  }

  const prevDecisionIds = new Set(prev.decisions.map((d) => d.id));
  const addedDecisions = curr.decisions.filter((d) => !prevDecisionIds.has(d.id));

  const prevAssumpIds = new Set(prev.assumptions.map((a) => a.id));
  const currAssumpIds = new Set(curr.assumptions.map((a) => a.id));
  const addedAssumptions = curr.assumptions.filter((a) => !prevAssumpIds.has(a.id));
  const removedAssumptionIds = prev.assumptions
    .filter((a) => !currAssumpIds.has(a.id))
    .map((a) => a.id);

  return {
    changedFields,
    addedNotes,
    updatedNotes,
    removedNoteIds,
    addedDecisions,
    addedAssumptions,
    removedAssumptionIds,
  };
}

interface SessionRow {
  task_id: string;
  harness: string;
  harness_version: string;
  env_fingerprint: string;
  session_id: string;
  last_round_id: string | null;
  context_tokens: number | null;
  model_window: number | null;
  status: 'active' | 'closed';
  created_at: number;
  updated_at: number;
}

const fromRow = (r: SessionRow): CoordinatorSession => ({
  taskId: r.task_id,
  harness: r.harness,
  harnessVersion: r.harness_version,
  envFingerprint: r.env_fingerprint,
  sessionId: r.session_id,
  lastRoundId: r.last_round_id,
  contextTokens: r.context_tokens,
  modelWindow: r.model_window,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

function hasSessionsTable(store: Store): boolean {
  const row = store.db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='coordinator_sessions'")
    .get();
  return Boolean(row);
}

/** Returns the active coordinator session for a draft, if any (requires v7 `coordinator_sessions`). */
export function getActiveSession(store: Store, taskId: string): CoordinatorSession | null {
  if (!hasSessionsTable(store)) return null;
  const row = store.db
    .prepare("SELECT * FROM coordinator_sessions WHERE task_id = ? AND status = 'active' LIMIT 1")
    .get(taskId) as unknown as SessionRow | undefined;
  return row ? fromRow(row) : null;
}

/** Replaces any active session for the draft with the new active session metadata. */
export function upsertActiveSession(
  store: Store,
  session: Omit<CoordinatorSession, 'status' | 'createdAt' | 'updatedAt'>,
  now = Date.now(),
): void {
  if (!hasSessionsTable(store)) return;
  store.tx(() => {
    store.sql(
      "UPDATE coordinator_sessions SET status = 'closed', updated_at = ? WHERE task_id = ? AND status = 'active'",
      now,
      session.taskId,
    );
    store.sql(
      `INSERT INTO coordinator_sessions(
         task_id, harness, harness_version, env_fingerprint, session_id,
         last_round_id, context_tokens, model_window, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      session.taskId,
      session.harness,
      session.harnessVersion,
      session.envFingerprint,
      session.sessionId,
      session.lastRoundId,
      session.contextTokens,
      session.modelWindow,
      now,
      now,
    );
  });
}

/** Closes any active coordinator session when a task leaves DRAFT (R26.31). */
export function closeDraftSession(store: Store, taskId: string, now = Date.now()): void {
  if (!hasSessionsTable(store)) return;
  store.tx(() => {
    store.sql(
      "UPDATE coordinator_sessions SET status = 'closed', updated_at = ? WHERE task_id = ? AND status = 'active'",
      now,
      taskId,
    );
  });
}
