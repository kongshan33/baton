import type {
  CoordinatorSessionRecord,
  GateCheckResult,
  Invariant,
  PolicySnapshot,
  TamperEvent,
} from '../domain/types.js';
import type { Store } from './store.js';

/**
 * Property 116 (R32.10): coordinator-proposed invariants must carry a user-confirmed `confirmedBy`
 * Decision id before entering hard gates; user-authored invariants are effective directly.
 */
export function effectiveInvariants(invariants: readonly Invariant[] | undefined): Invariant[] {
  if (!invariants?.length) return [];
  return invariants.filter((inv) => inv.source === 'user' || Boolean(inv.confirmedBy));
}

export function insertGateCheckResult(store: Store, r: GateCheckResult) {
  store.sql(
    `INSERT INTO gate_check_results(
      id,task_id,attempt_id,candidate_id,candidate_tree_hash,spec_version,policy_hash,
      rule_pack_version,check_set_version,gate_level,rule_id,status,blocking,
      evidence_sha256,prev_evidence_hash,waiver_decision_id,started_at,duration_ms,budget_ms,doc
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    r.id,
    r.taskId,
    r.attemptId,
    r.candidateId,
    r.candidateTreeHash,
    r.specVersion,
    r.policyHash,
    r.rulePackVersion,
    r.checkSetVersion,
    r.gateLevel,
    r.ruleId,
    r.status,
    r.blocking ? 1 : 0,
    r.evidenceSha256,
    r.prevEvidenceHash,
    r.waiverDecisionId ?? null,
    r.startedAt,
    r.durationMs,
    r.budgetMs,
    JSON.stringify(r),
  );
}

export function listGateCheckResults(
  store: Store,
  taskId: string,
  candidateId?: string,
): GateCheckResult[] {
  const rows = candidateId
    ? store.db
        .prepare(
          'SELECT doc FROM gate_check_results WHERE task_id=? AND candidate_id=? ORDER BY rowid',
        )
        .all(taskId, candidateId)
    : store.db
        .prepare('SELECT doc FROM gate_check_results WHERE task_id=? ORDER BY rowid')
        .all(taskId);
  return rows.map((r) => JSON.parse(String(r.doc)) as GateCheckResult);
}

export function insertPolicySnapshot(store: Store, s: PolicySnapshot) {
  store.sql(
    `INSERT INTO policy_snapshots(
      id,project_id,base_branch,base_commit,policy_hash,policy_json,trusted_by,trusted_via,trusted_at
    ) VALUES (?,?,?,?,?,?,?,?,?)`,
    s.id,
    s.projectId,
    s.baseBranch,
    s.baseCommit,
    s.policyHash,
    s.policyJson,
    s.trustedBy,
    s.trustedVia,
    s.trustedAt,
  );
}

export function latestPolicySnapshot(store: Store, projectId: string): PolicySnapshot | null {
  const row = store.db
    .prepare(
      'SELECT * FROM policy_snapshots WHERE project_id=? ORDER BY trusted_at DESC, rowid DESC LIMIT 1',
    )
    .get(projectId);
  if (!row) return null;
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    baseBranch: String(row.base_branch),
    baseCommit: String(row.base_commit),
    policyHash: String(row.policy_hash),
    policyJson: String(row.policy_json),
    trustedBy: String(row.trusted_by),
    trustedVia: String(row.trusted_via) as 'command_center',
    trustedAt: Number(row.trusted_at),
  };
}

export function insertTamperEvent(store: Store, e: TamperEvent) {
  store.sql(
    `INSERT INTO tamper_events(
      id,task_id,project_id,candidate_id,attempt_id,spec_version,kind,paths_json,
      restored_from_base,resolved,created_at,doc
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    e.id,
    e.taskId,
    e.projectId,
    e.candidateId,
    e.attemptId ?? null,
    e.specVersion,
    e.kind,
    JSON.stringify(e.paths),
    e.restoredFromBase,
    e.resolved ? 1 : 0,
    e.createdAt,
    JSON.stringify(e),
  );
}

export function listTamperEvents(store: Store, taskId: string): TamperEvent[] {
  return store.db
    .prepare('SELECT doc FROM tamper_events WHERE task_id=? ORDER BY created_at, rowid')
    .all(taskId)
    .map((r) => JSON.parse(String(r.doc)) as TamperEvent);
}

export function getActiveCoordinatorSession(
  store: Store,
  taskId: string,
): CoordinatorSessionRecord | null {
  const row = store.db
    .prepare(
      "SELECT * FROM coordinator_sessions WHERE task_id=? AND status='active' ORDER BY updated_at DESC LIMIT 1",
    )
    .get(taskId);
  if (!row) return null;
  return {
    taskId: String(row.task_id),
    harness: String(row.harness),
    harnessVersion: String(row.harness_version),
    envFingerprint: String(row.env_fingerprint),
    sessionId: String(row.session_id),
    lastRoundId: row.last_round_id == null ? null : String(row.last_round_id),
    contextTokens: row.context_tokens == null ? null : Number(row.context_tokens),
    modelWindow: row.model_window == null ? null : Number(row.model_window),
    status: String(row.status) as 'active' | 'closed',
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function upsertCoordinatorSession(store: Store, rec: CoordinatorSessionRecord) {
  store.tx(() => {
    store.sql(
      "UPDATE coordinator_sessions SET status='closed', updated_at=? WHERE task_id=? AND status='active' AND session_id<>?",
      rec.updatedAt,
      rec.taskId,
      rec.sessionId,
    );
    const existing = store.db
      .prepare('SELECT rowid FROM coordinator_sessions WHERE task_id=? AND session_id=?')
      .get(rec.taskId, rec.sessionId);
    if (existing) {
      store.sql(
        `UPDATE coordinator_sessions
         SET harness=?, harness_version=?, env_fingerprint=?, last_round_id=?,
             context_tokens=?, model_window=?, status=?, updated_at=?
         WHERE task_id=? AND session_id=?`,
        rec.harness,
        rec.harnessVersion,
        rec.envFingerprint,
        rec.lastRoundId ?? null,
        rec.contextTokens ?? null,
        rec.modelWindow ?? null,
        rec.status,
        rec.updatedAt,
        rec.taskId,
        rec.sessionId,
      );
    } else {
      store.sql(
        `INSERT INTO coordinator_sessions(
          task_id,harness,harness_version,env_fingerprint,session_id,last_round_id,
          context_tokens,model_window,status,created_at,updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        rec.taskId,
        rec.harness,
        rec.harnessVersion,
        rec.envFingerprint,
        rec.sessionId,
        rec.lastRoundId ?? null,
        rec.contextTokens ?? null,
        rec.modelWindow ?? null,
        rec.status,
        rec.createdAt,
        rec.updatedAt,
      );
    }
  });
}

export function closeCoordinatorSession(store: Store, taskId: string, now = Date.now()) {
  store.sql(
    "UPDATE coordinator_sessions SET status='closed', updated_at=? WHERE task_id=? AND status='active'",
    now,
    taskId,
  );
}
