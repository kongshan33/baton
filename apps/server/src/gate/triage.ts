import { coveringWaivers, type WaiverRecord, type WaiverTarget } from '../domain/waiver.js';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { Conflict, type GateCheckResult, type TamperEvent } from '../domain/types.js';
import type { Store } from '../store/store.js';
import { recordIntervention } from '../store/interventions.js';
import { insertTamperEvent, listTamperEvents } from '../store/v08.js';

export const TAMPER_WAITING_INPUT_THRESHOLD = 2;

export type GateTriageOutcome =
  | { action: 'pass'; consumesRepairRound: false }
  | {
      action: 'tamper_restore';
      consumesRepairRound: false;
      paths: string[];
      kind: TamperEvent['kind'];
      escalateToWaitingInput: boolean;
      tamperCount: number;
    }
  | {
      action: 'scope_waiting_input';
      consumesRepairRound: false;
      paths: string[];
      ruleIds: string[];
    }
  | {
      action: 'env_error';
      consumesRepairRound: false;
      ruleIds: string[];
      errorKinds: string[];
    }
  | {
      action: 'escalate_waiting_input';
      consumesRepairRound: false;
      ruleIds: string[];
      isNewDependencies: boolean;
    }
  | {
      action: 'code_fail';
      consumesRepairRound: true;
      ruleIds: string[];
    };

/**
 * Pure failure triage (R32.3, R32.4, R32.5, R32.8, Property 114):
 * - Tamper (`immutable_eval_paths` / `check_definition_drift`) -> restore from base, never consumes repair round;
 *   escalates to WAITING_INPUT once cumulative tamper events reach 2.
 * - Scope / protected_paths -> WAITING_INPUT, never consumes repair round.
 * - Environment `ERROR` -> never consumes repair round, blocks DONE until resolved.
 * - Unwaived `ESCALATE` (new deps, security downgrade, etc.) -> WAITING_INPUT, never consumes repair round.
 * - Code `FAIL` -> consumes repair round.
 */
export function triageGateResults(
  results: readonly Pick<GateCheckResult, 'ruleId' | 'status' | 'offending' | 'errorKind'>[],
  priorTamperCount: number,
): GateTriageOutcome {
  const immutable = results.find(
    (r) => r.ruleId === 'gate1.immutable_eval_paths' && r.status === 'FAIL',
  );
  const drift = results.find(
    (r) => r.ruleId === 'gate1.check_definition_drift' && r.status === 'FAIL',
  );
  if (immutable || drift) {
    const paths = Array.from(
      new Set([
        ...(immutable?.offending?.map((o) => o.file) ?? []),
        ...(drift?.offending?.map((o) => o.file) ?? []),
      ]),
    ).sort();
    const nextCount = priorTamperCount + 1;
    return {
      action: 'tamper_restore',
      consumesRepairRound: false,
      paths,
      kind: immutable ? 'immutable_eval_path' : 'check_definition_drift',
      escalateToWaitingInput: nextCount >= TAMPER_WAITING_INPUT_THRESHOLD,
      tamperCount: nextCount,
    };
  }

  const scopeOrProtected = results.filter(
    (r) =>
      (r.ruleId === 'gate1.protected_paths' || r.ruleId === 'gate1.scope_boundary') &&
      r.status === 'ESCALATE',
  );
  if (scopeOrProtected.length > 0) {
    const paths = Array.from(
      new Set(scopeOrProtected.flatMap((r) => r.offending?.map((o) => o.file) ?? [])),
    ).sort();
    return {
      action: 'scope_waiting_input',
      consumesRepairRound: false,
      paths,
      ruleIds: scopeOrProtected.map((r) => r.ruleId),
    };
  }

  const errors = results.filter((r) => r.status === 'ERROR');
  if (errors.length > 0) {
    return {
      action: 'env_error',
      consumesRepairRound: false,
      ruleIds: errors.map((r) => r.ruleId),
      errorKinds: errors.map((r) => r.errorKind ?? 'env'),
    };
  }

  const escalates = results.filter((r) => r.status === 'ESCALATE');
  if (escalates.length > 0) {
    return {
      action: 'escalate_waiting_input',
      consumesRepairRound: false,
      ruleIds: escalates.map((r) => r.ruleId),
      isNewDependencies: escalates.some((r) => r.ruleId === 'gate1.new_dependencies'),
    };
  }

  const codeFails = results.filter((r) => r.status === 'FAIL');
  if (codeFails.length > 0) {
    return {
      action: 'code_fail',
      consumesRepairRound: true,
      ruleIds: codeFails.map((r) => r.ruleId),
    };
  }

  return { action: 'pass', consumesRepairRound: false };
}

/**
 * Restores tampered files in `worktreePath` from `baseRef`. If a tampered file did not exist in
 * `baseRef`, removes it from the worktree (R32.3, Property 114).
 */
export function restoreTamperedFilesFromBase(
  worktreePath: string,
  baseRef: string,
  paths: readonly string[],
): { restored: string[]; removed: string[] } {
  const restored: string[] = [];
  const removed: string[] = [];
  for (const relPath of paths) {
    const existsInBase = spawnSync(
      'git',
      ['-C', worktreePath, 'cat-file', '-e', `${baseRef}:${relPath}`],
      { encoding: 'utf8', timeout: 5000 },
    );
    if (existsInBase.status === 0) {
      const co = spawnSync('git', ['-C', worktreePath, 'checkout', baseRef, '--', relPath], {
        encoding: 'utf8',
        timeout: 5000,
      });
      if (co.status !== 0) {
        throw new Error(`failed to restore ${relPath} from ${baseRef}: ${co.stderr.trim()}`);
      }
      restored.push(relPath);
    } else {
      const full = resolve(worktreePath, relPath);
      if (existsSync(full)) rmSync(full, { force: true });
      removed.push(relPath);
    }
  }
  return { restored, removed };
}

/** Persists a `TamperEvent` and returns whether cumulative count hit the WAITING_INPUT threshold. */
export function recordTamperEvent(
  store: Store,
  input: {
    taskId: string;
    projectId: string;
    candidateId: string;
    attemptId?: string | null;
    specVersion: number;
    kind: TamperEvent['kind'];
    paths: string[];
    restoredFromBase: string;
    now?: number;
  },
): { event: TamperEvent; totalCount: number; escalateToWaitingInput: boolean } {
  const prior = listTamperEvents(store, input.taskId);
  const event: TamperEvent = {
    id: randomUUID(),
    taskId: input.taskId,
    projectId: input.projectId,
    candidateId: input.candidateId,
    attemptId: input.attemptId ?? null,
    specVersion: input.specVersion,
    kind: input.kind,
    paths: [...input.paths],
    restoredFromBase: input.restoredFromBase,
    resolved: false,
    createdAt: input.now ?? Date.now(),
  };
  store.tx(() => {
    insertTamperEvent(store, event);
  });
  const totalCount = prior.length + 1;
  return {
    event,
    totalCount,
    escalateToWaitingInput: totalCount >= TAMPER_WAITING_INPUT_THRESHOLD,
  };
}

/**
 * Issues a time-limited Command_Center Waiver Decision bound to the candidate, spec, rule and hunk and counts
 * 1 human intervention (R32.9, Property 115).
 */
export function issueWaiverDecision(
  store: Store,
  input: {
    taskId: string;
    projectId: string;
    candidateId: string;
    specVersion: number;
    expiresAt?: number;
    ruleId: string;
    file: string;
    hunkHash: string;
    reason: string;
    issuedBy: string;

    now?: number;
  },
): WaiverRecord {
  const id = randomUUID();
  const issuedAt = input.now ?? Date.now();
  const expiresAt = input.expiresAt ?? issuedAt + 86_400_000;
  if (
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= issuedAt ||
    expiresAt > issuedAt + 86_400_000
  )
    throw new Conflict('Waiver expiry must be in the next 24 hours');
  const record: WaiverRecord = {
    candidateId: input.candidateId,
    specVersion: input.specVersion,
    expiresAt,
    id,
    taskId: input.taskId,
    ruleId: input.ruleId,
    file: input.file,
    hunkHash: input.hunkHash,
    reason: input.reason,
    issuedBy: input.issuedBy,
    issuedVia: 'command_center',
    issuedAt,
  };
  return store.tx(() => {
    const existing = listTaskWaivers(store, input.taskId).find(
      (w) =>
        w.candidateId === input.candidateId &&
        w.specVersion === input.specVersion &&
        w.ruleId === input.ruleId &&
        w.file === input.file &&
        w.hunkHash === input.hunkHash &&
        w.expiresAt > issuedAt,
    );
    if (existing) return existing;
    store.sql(
      `INSERT INTO decisions(id,task_id,question_id,option_id,kind,decided_by,via,spec_version,created_at,doc)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      id,
      input.taskId,
      null,
      null,
      'waiver',
      input.issuedBy,
      'command_center',
      input.specVersion,
      issuedAt,
      JSON.stringify(record),
    );
    recordIntervention(store, {
      taskId: input.taskId,
      projectId: input.projectId,
      kind: 'unblock',
      phase: 'VERIFY',
      causeRef: `waiver:${input.ruleId}:${input.file}:${input.hunkHash}`,
      idempotencyKey: `waiver:${id}`,
      at: issuedAt,
    });
    return record;
  });
}

/** Lists all waiver decisions issued for a task. */
export function listTaskWaivers(store: Store, taskId: string): WaiverRecord[] {
  return (
    store.db
      .prepare("SELECT doc FROM decisions WHERE task_id=? AND kind='waiver' ORDER BY created_at")
      .all(taskId) as { doc: string }[]
  ).map((r) => JSON.parse(r.doc) as WaiverRecord);
}

/**
 * Applies hunk-bound waivers to `ESCALATE` gate results (R32.9, Property 115).
 * A result transitions to `WAIVED` ONLY when EVERY offending `(file, hunkHash)` has a matching
 * waiver for the same `ruleId`. If any subsequent candidate alters the hunk (changing its
 * `hunkHash`), the waiver no longer matches and the result remains `ESCALATE`.
 */
export function applyWaiversToResults<
  T extends WaiverTarget & Pick<GateCheckResult, 'status' | 'blocking' | 'waiverDecisionId'>,
>(
  results: readonly T[],
  waivers: readonly WaiverRecord[],
  now = Date.now(),
): (T & { waiverDecisionId?: string })[] {
  return results.map((r) => {
    if (r.status !== 'ESCALATE') return r;
    const ids = coveringWaivers(r, waivers, now);
    return ids
      ? {
          ...r,
          status: 'WAIVED',
          blocking: false,
          waiverDecisionId: ids[0],
          waiverDecisionIds: ids,
        }
      : r;
  });
}
