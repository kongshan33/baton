/**
 * The v7 schema (v0.8 Contract Foundation + Coordinator Sessions, Task 35.1, design §26).
 * Split from migrations.ts for readability; the migration step and backfills live in migrations.ts.
 */
export const V7_SCHEMA = `
  -- Integration model family for L3 reviewer independence (R34.1)
  ALTER TABLE integrations ADD COLUMN model_family TEXT NOT NULL DEFAULT 'unknown';

  -- Project default minimum reviewer independence (R34.2, default L2)
  ALTER TABLE projects ADD COLUMN min_reviewer_independence TEXT NOT NULL DEFAULT 'L2'
    CHECK(min_reviewer_independence IN ('L1','L2','L3'));

  -- Task v0.8 risk level and reviewer independence floor (R32.10, R34.2)
  ALTER TABLE tasks ADD COLUMN risk_level TEXT NOT NULL DEFAULT 'standard'
    CHECK(risk_level IN ('standard','high'));
  ALTER TABLE tasks ADD COLUMN min_reviewer_independence TEXT NOT NULL DEFAULT 'L2'
    CHECK(min_reviewer_independence IN ('L1','L2','L3'));

  -- Coordinator sessions for draft round continuation & rebuild (R26.31, Task 23.4)
  CREATE TABLE coordinator_sessions(
    task_id TEXT NOT NULL REFERENCES tasks(id),
    harness TEXT NOT NULL,
    harness_version TEXT NOT NULL,
    env_fingerprint TEXT NOT NULL,
    session_id TEXT NOT NULL,
    last_round_id TEXT,
    context_tokens INTEGER,
    model_window INTEGER,
    status TEXT NOT NULL CHECK(status IN ('active','closed')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL);
  CREATE UNIQUE INDEX coordinator_session_active
    ON coordinator_sessions(task_id) WHERE status = 'active';
  CREATE INDEX coordinator_sessions_task ON coordinator_sessions(task_id, updated_at DESC);

  -- Unified deterministic gate check results with SHA-256 evidence hash chain (R32.1, R33.3)
  CREATE TABLE gate_check_results(
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    attempt_id TEXT NOT NULL,
    candidate_id TEXT NOT NULL,
    candidate_tree_hash TEXT NOT NULL,
    spec_version INTEGER NOT NULL,
    policy_hash TEXT NOT NULL,
    rule_pack_version TEXT NOT NULL,
    check_set_version INTEGER NOT NULL,
    gate_level TEXT NOT NULL CHECK(gate_level IN ('GATE_1_BOUNDARY','GATE_2_SEMANTIC','GATE_3_SANDBOX_TEST')),
    rule_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('PASS','FAIL','WARN','SKIPPED','ERROR','ESCALATE','WAIVED')),
    blocking INTEGER NOT NULL CHECK(blocking IN (0,1)),
    evidence_sha256 TEXT NOT NULL,
    prev_evidence_hash TEXT NOT NULL,
    waiver_decision_id TEXT REFERENCES decisions(id),
    started_at TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    budget_ms INTEGER NOT NULL,
    doc TEXT NOT NULL);
  CREATE INDEX gate_results_task ON gate_check_results(task_id, candidate_id, spec_version);
  CREATE INDEX gate_results_chain ON gate_check_results(task_id, started_at, id);

  -- Trusted policy snapshots bound to base branch .baton/policy.json (R33.1, R33.2)
  CREATE TABLE policy_snapshots(
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id),
    base_branch TEXT NOT NULL,
    base_commit TEXT NOT NULL,
    policy_hash TEXT NOT NULL,
    policy_json TEXT NOT NULL,
    trusted_by TEXT NOT NULL,
    trusted_via TEXT NOT NULL CHECK(trusted_via IN ('command_center')),
    trusted_at INTEGER NOT NULL);
  CREATE INDEX policy_snapshots_project ON policy_snapshots(project_id, trusted_at DESC);

  -- Tamper events when immutable eval paths or check definitions are modified (R32.3)
  CREATE TABLE tamper_events(
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES tasks(id),
    project_id TEXT NOT NULL,
    candidate_id TEXT NOT NULL,
    attempt_id TEXT,
    spec_version INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('immutable_eval_path','check_definition_drift')),
    paths_json TEXT NOT NULL,
    restored_from_base TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0 CHECK(resolved IN (0,1)),
    created_at INTEGER NOT NULL,
    doc TEXT NOT NULL);
  CREATE INDEX tamper_events_task ON tamper_events(task_id, created_at);`;
