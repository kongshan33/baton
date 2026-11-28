/**
 * The v6 schema (P6, design "Data Models / v6"). Split from migrations.ts only for length; the
 * migration step that runs it, and its backfills, live in migrations.ts.
 */

/** 12.1: routing, queue order, missions, merge queue, contract formation, notifications. */
export const V6_CORE = `
  CREATE TABLE routing_decisions(
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), phase TEXT NOT NULL,
    rule_version TEXT NOT NULL, chosen_integration_id TEXT, input_digest TEXT NOT NULL,
    doc TEXT NOT NULL, created_at INTEGER NOT NULL);
  CREATE INDEX routing_task ON routing_decisions(task_id, phase, created_at);

  ALTER TABLE tasks ADD COLUMN queue_key INTEGER;
  ALTER TABLE tasks ADD COLUMN developer_integration_id TEXT;
  ALTER TABLE tasks ADD COLUMN developer_model TEXT;
  ALTER TABLE integrations ADD COLUMN model_options_json TEXT NOT NULL DEFAULT '[]';
  CREATE INDEX tasks_queue ON tasks(queue_key, id) WHERE queue_key IS NOT NULL;
  CREATE TRIGGER tasks_queue_key_once BEFORE UPDATE OF queue_key ON tasks
    WHEN OLD.queue_key IS NOT NULL AND NEW.queue_key IS NOT OLD.queue_key
    BEGIN SELECT RAISE(ABORT,'queue_key is immutable'); END;

  CREATE TABLE blocked_by(
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
    reason_type TEXT NOT NULL CHECK(reason_type IN ('scope_overlap','waiting_merge','predecessor_terminated')),
    ref_task_id TEXT NOT NULL, paths TEXT NOT NULL DEFAULT '[]', ref_terminal_status TEXT,
    created_at INTEGER NOT NULL, cleared_at INTEGER);
  CREATE UNIQUE INDEX blocked_active ON blocked_by(task_id, reason_type, ref_task_id) WHERE cleared_at IS NULL;

  CREATE TABLE missions(id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
    group_mode TEXT NOT NULL CHECK(group_mode IN ('sequential','parallel')),
    prompt_enqueue INTEGER NOT NULL DEFAULT 0, doc TEXT NOT NULL);
  CREATE TABLE mission_tasks(mission_id TEXT NOT NULL REFERENCES missions(id),
    task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id), position INTEGER NOT NULL,
    PRIMARY KEY(mission_id, position));

  CREATE TABLE merge_previews(id TEXT PRIMARY KEY, candidate_id TEXT NOT NULL, against_revision TEXT NOT NULL,
    against_candidate_ids TEXT NOT NULL, result TEXT NOT NULL CHECK(result IN ('clean','conflict','error')),
    conflict_files TEXT NOT NULL, created_at INTEGER NOT NULL);
  CREATE TABLE merge_entries(
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(id),
    candidate_id TEXT NOT NULL, position INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','rebasing','verifying','conflict','waiting_clean_worktree',
                                        'merging','signing_wait','message_wait','pushing','merged','failed',
                                        'reverted','cancelled')),
    idempotency_key TEXT NOT NULL UNIQUE, target_branch TEXT NOT NULL,
    redirected_from TEXT, wait_detail TEXT,
    target_revision_at_start TEXT, resulting_candidate_id TEXT, requires_review INTEGER NOT NULL DEFAULT 0,
    merged_revision TEXT, pre_merge_base TEXT, reverted_by_task_id TEXT,
    check_set_version INTEGER,
    local_revision_at_start TEXT, remote_name TEXT, remote_revision_at_start TEXT,
    squash_revision TEXT,
    signature_status TEXT CHECK(signature_status IN ('signed','unsigned')),
    sign_wait_reason TEXT CHECK(sign_wait_reason IN ('locked','key_missing','unsupported_format','other')),
    next_sign_retry_at INTEGER,
    push_status TEXT CHECK(push_status IN ('pushing','pushed','failed','not_pushed')),
    push_error TEXT, push_result TEXT,
    local_sync TEXT CHECK(local_sync IN ('synced','pending')),
    message_override TEXT, message_final TEXT,
    message_wait_stage TEXT CHECK(message_wait_stage IN ('replay','squash')),
    message_wait TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    CHECK((state = 'message_wait') = (message_wait_stage IS NOT NULL AND message_wait IS NOT NULL)),
    CHECK(state NOT IN ('merging','merged','reverted') OR check_set_version IS NOT NULL),
    CHECK(state NOT IN ('pushing','merged','reverted') OR squash_revision IS NOT NULL),
    CHECK(state NOT IN ('merged','reverted') OR merged_revision = squash_revision),
    CHECK(state <> 'pushing' OR push_status = 'pushing'),
    CHECK(state <> 'signing_wait' OR sign_wait_reason IS NOT NULL),
    CHECK(state NOT IN ('merged','reverted') OR (merged_revision IS NOT NULL AND pre_merge_base IS NOT NULL)),
    CHECK(state <> 'reverted' OR reverted_by_task_id IS NOT NULL),
    UNIQUE(project_id, position));

  CREATE TABLE open_questions(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
    blocking INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('open','answered','defaulted')),
    spec_version INTEGER NOT NULL, created_at INTEGER NOT NULL, doc TEXT NOT NULL);
  CREATE TABLE assumptions(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), doc TEXT NOT NULL);
  CREATE TABLE decisions(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
    question_id TEXT, option_id TEXT, kind TEXT NOT NULL,
    decided_by TEXT NOT NULL, via TEXT NOT NULL CHECK(via IN ('command_center','cli','mcp','telegram')),
    spec_version INTEGER NOT NULL, created_at INTEGER NOT NULL, doc TEXT NOT NULL);
  CREATE TRIGGER decisions_no_update BEFORE UPDATE ON decisions BEGIN SELECT RAISE(ABORT,'decisions are immutable'); END;
  CREATE TRIGGER decisions_no_delete BEFORE DELETE ON decisions BEGIN SELECT RAISE(ABORT,'decisions are immutable'); END;
  CREATE TABLE imported_discussions(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
    kind TEXT NOT NULL CHECK(kind IN ('paste','file','session_summary','session','pushed')), content_ref TEXT NOT NULL,
    sha256 TEXT NOT NULL, imported_at INTEGER NOT NULL, doc TEXT NOT NULL);
  CREATE TABLE authorizations(id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
    spec_version INTEGER NOT NULL, decision_id TEXT NOT NULL REFERENCES decisions(id),
    via TEXT NOT NULL CHECK(via IN ('command_center','cli')), doc TEXT NOT NULL, created_at INTEGER NOT NULL,
    UNIQUE(task_id, spec_version));

  CREATE TABLE contract_revisions(
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id),
    base_spec_version INTEGER NOT NULL, applied_spec_version INTEGER,
    origin TEXT NOT NULL CHECK(origin IN ('manual','scope_violation')),
    origin_ref TEXT, diff TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','applying','applied','cancelled','voided')),
    stop_path TEXT CHECK(stop_path IN ('own_request','recovery','unconfirmed')),
    stop_status TEXT CHECK(stop_status IN ('requested','confirmed','timed_out')),
    stop_requested_at INTEGER, stop_run_ids TEXT NOT NULL DEFAULT '[]',
    cancel_reason TEXT CHECK(cancel_reason IN ('user','stop_timeout')),
    voided_terminal_status TEXT CHECK(voided_terminal_status IN ('DONE','FAILED','CANCELLED')),
    decision_id TEXT REFERENCES decisions(id), authorization_id TEXT REFERENCES authorizations(id),
    created_by TEXT NOT NULL, channel TEXT NOT NULL CHECK(channel IN ('command_center','cli')),
    confirmed_by TEXT, confirmed_via TEXT CHECK(confirmed_via IN ('command_center','cli')),
    confirm_idempotency_key TEXT UNIQUE,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    confirmed_at INTEGER, applied_at INTEGER, cancelled_at INTEGER, voided_at INTEGER,
    CHECK(state <> 'applied' OR (applied_spec_version = base_spec_version + 1
                                 AND decision_id IS NOT NULL AND authorization_id IS NOT NULL)),
    CHECK(state NOT IN ('applying','applied') OR confirmed_at IS NOT NULL),
    CHECK(state <> 'applying' OR (stop_path IS NOT NULL AND stop_status IS NOT NULL)),
    CHECK(state <> 'cancelled' OR cancel_reason IS NOT NULL),
    CHECK(state <> 'voided' OR (voided_terminal_status IS NOT NULL AND voided_at IS NOT NULL)));
  CREATE UNIQUE INDEX contract_revision_open ON contract_revisions(task_id) WHERE state IN ('pending','applying');
  CREATE INDEX contract_revision_stop ON contract_revisions(state, stop_status, stop_requested_at);
  CREATE TRIGGER contract_revision_final BEFORE UPDATE ON contract_revisions
    WHEN OLD.state IN ('applied','cancelled','voided') BEGIN SELECT RAISE(ABORT,'revision is final'); END;

  CREATE TABLE review_settings(
    scope TEXT NOT NULL CHECK(scope IN ('project','task')), scope_id TEXT NOT NULL,
    same_source_allowed INTEGER NOT NULL DEFAULT 0 CHECK(same_source_allowed IN (0,1)),
    updated_by TEXT NOT NULL, via TEXT NOT NULL CHECK(via IN ('command_center','cli')),
    updated_at INTEGER NOT NULL, PRIMARY KEY(scope, scope_id));

  CREATE TABLE notice_deliveries(notice_id TEXT NOT NULL, channel TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','sent','failed','unknown','suppressed')),
    doc TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(notice_id, channel));
  CREATE TABLE notification_channels(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE notification_rules(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE telegram_bindings(id TEXT PRIMARY KEY, doc TEXT NOT NULL);`;

/** 12.2: required checks, trials, dependency caches, target branch, task list. */
export const V6_CHECKS = `
  CREATE TABLE check_sets(
    project_id TEXT NOT NULL, version INTEGER NOT NULL CHECK(version >= 1),
    created_at INTEGER NOT NULL, created_by TEXT NOT NULL,
    channel TEXT NOT NULL CHECK(channel IN ('command_center','cli')),
    proposal_id TEXT,
    PRIMARY KEY(project_id, version));
  CREATE TABLE check_trials(
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, item_key TEXT NOT NULL,
    resolved_command_hash TEXT NOT NULL, timeout_ms INTEGER NOT NULL,
    target_branch TEXT NOT NULL, target_revision TEXT NOT NULL, manifest_digest TEXT NOT NULL,
    result TEXT NOT NULL CHECK(result IN ('pass','baseline_fail','timeout','infra','interrupted')),
    extraction TEXT CHECK(extraction IN ('complete','unavailable')),
    failure_ids_json TEXT, watch_suspected INTEGER NOT NULL DEFAULT 0, suggestion TEXT,
    infra_reason TEXT CHECK(infra_reason IN ('worktree_failed','dependency_cache_missing','lockfile_missing',
                                             'lockfile_unsupported','sandbox_unavailable')),
    lockfile_hash TEXT,
    cleanup_quiescent INTEGER NOT NULL, duration_ms INTEGER NOT NULL, log_ref TEXT, created_at INTEGER NOT NULL,
    CHECK(result <> 'baseline_fail' OR extraction IS NOT NULL),
    CHECK((result = 'infra') = (infra_reason IS NOT NULL)),
    CHECK(infra_reason IS NOT 'dependency_cache_missing' OR lockfile_hash IS NOT NULL),
    CHECK(extraction IS NOT 'complete' OR failure_ids_json IS NOT NULL));
  CREATE INDEX check_trials_item ON check_trials(project_id, item_key, created_at);
  CREATE TABLE check_set_items(
    project_id TEXT NOT NULL, version INTEGER NOT NULL,
    id TEXT NOT NULL,
    use TEXT NOT NULL CHECK(use IN ('build','typecheck','lint','test')),
    command TEXT NOT NULL, resolved_command TEXT NOT NULL,
    source TEXT NOT NULL CHECK(source IN ('package_json','pyproject','stack_default','user')),
    known_failures_json TEXT,
    required INTEGER NOT NULL CHECK(required IN (0,1)),
    report_format TEXT NOT NULL CHECK(report_format IN ('tap','junit','pytest','eslint','ruff','none')),
    junit_path TEXT,
    timeout_ms INTEGER NOT NULL CHECK(timeout_ms BETWEEN 10000 AND 1800000),
    trial_id TEXT REFERENCES check_trials(id),
    included_from_excluded INTEGER NOT NULL DEFAULT 0 CHECK(included_from_excluded IN (0,1)),
    PRIMARY KEY(project_id, version, id),
    FOREIGN KEY(project_id, version) REFERENCES check_sets(project_id, version),
    CHECK(required = 0 OR trial_id IS NOT NULL),
    CHECK(known_failures_json IS NULL OR (required = 1 AND report_format <> 'none')));
  CREATE TRIGGER check_sets_immutable BEFORE UPDATE ON check_sets
    BEGIN SELECT RAISE(ABORT,'check set versions are immutable'); END;
  CREATE TRIGGER check_set_items_immutable BEFORE UPDATE ON check_set_items
    BEGIN SELECT RAISE(ABORT,'check set versions are immutable'); END;
  CREATE TABLE check_trial_jobs(id TEXT PRIMARY KEY, doc TEXT NOT NULL);

  CREATE TABLE check_set_proposals(
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
    base_version INTEGER NOT NULL DEFAULT 0,
    trigger TEXT NOT NULL CHECK(trigger IN ('project_added','user_request','manifest_changed')),
    target_revision TEXT NOT NULL, manifest_digest TEXT NOT NULL,
    detection TEXT NOT NULL, diff TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('open','applied','superseded','dismissed')),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE UNIQUE INDEX check_set_proposal_open ON check_set_proposals(project_id) WHERE state = 'open';
  CREATE TABLE manifest_hashes(
    project_id TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL,
    observed_revision TEXT NOT NULL, observed_at INTEGER NOT NULL,
    PRIMARY KEY(project_id, path));

  ALTER TABLE tasks ADD COLUMN check_set_version INTEGER;
  CREATE TRIGGER tasks_check_set_once BEFORE UPDATE OF check_set_version ON tasks
    WHEN (OLD.check_set_version IS NOT NULL AND NEW.check_set_version IS NOT OLD.check_set_version)
      OR (OLD.check_set_version IS NULL AND json_extract(OLD.doc,'$.status') <> 'DRAFT')
    BEGIN SELECT RAISE(ABORT,'check_set_version is bound at authorization'); END;

  ALTER TABLE projects ADD COLUMN target_branch TEXT;

  CREATE TABLE dependency_caches(
    project_id TEXT NOT NULL, lockfile_hash TEXT NOT NULL,
    ecosystem TEXT NOT NULL CHECK(ecosystem IN ('npm','uv')),
    path TEXT, built_at INTEGER,
    scripts_allowed INTEGER NOT NULL DEFAULT 0 CHECK(scripts_allowed IN (0,1)),
    log_ref TEXT,
    state TEXT NOT NULL CHECK(state IN ('proposed','building','ready','failed','interrupted')),
    trigger TEXT NOT NULL CHECK(trigger IN ('lockfile_changed','cache_miss','user_request')),
    source_ref TEXT NOT NULL,
    job_id TEXT, failure TEXT,
    confirmed_by TEXT, confirmed_via TEXT CHECK(confirmed_via IN ('command_center','cli')),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY(project_id, ecosystem, lockfile_hash),
    CHECK(state <> 'ready' OR (path IS NOT NULL AND built_at IS NOT NULL AND log_ref IS NOT NULL)),
    CHECK(state = 'proposed' OR (job_id IS NOT NULL AND confirmed_via IS NOT NULL)));
  CREATE UNIQUE INDEX dependency_cache_building ON dependency_caches(project_id) WHERE state = 'building';

  ALTER TABLE projects ADD COLUMN allow_dependency_scripts INTEGER NOT NULL DEFAULT 0
    CHECK(allow_dependency_scripts IN (0,1));

  ALTER TABLE tasks ADD COLUMN project_id TEXT GENERATED ALWAYS AS (json_extract(doc,'$.projectId')) VIRTUAL;
  ALTER TABLE tasks ADD COLUMN status TEXT GENERATED ALWAYS AS (json_extract(doc,'$.status')) VIRTUAL;
  ALTER TABLE tasks ADD COLUMN status_changed_at INTEGER GENERATED ALWAYS AS (json_extract(doc,'$.statusChangedAt')) VIRTUAL;
  CREATE INDEX tasks_list ON tasks(project_id, status_changed_at DESC, id DESC);`;

/** Task search text: the title (or the first 80 characters of the goal), then goal, scope and acceptance. */
const searchRow = (row: string) => `(${row}.id, ${row}.project_id,
    coalesce(json_extract(${row}.doc,'$.title'), substr(json_extract(${row}.doc,'$.goal'), 1, 80)),
    coalesce(json_extract(${row}.doc,'$.goal'),'') || ' ' || coalesce(json_extract(${row}.doc,'$.scope'),'') || ' ' ||
      coalesce((SELECT group_concat(value, ' ') FROM json_each(${row}.doc,'$.acceptance')),''))`;

/** 12.2: FTS5 trigram index over tasks. Kept separate so a missing FTS5 build fails with a clear message. */
export const V6_TASK_SEARCH = `
  CREATE VIRTUAL TABLE task_search USING fts5(
    task_id UNINDEXED, project_id UNINDEXED, title, contract_text, tokenize = 'trigram');
  CREATE TRIGGER task_search_ai AFTER INSERT ON tasks BEGIN
    INSERT INTO task_search(task_id, project_id, title, contract_text) VALUES ${searchRow('NEW')};
  END;
  -- Reindex only when the searchable text changes; most document writes are state changes.
  CREATE TRIGGER task_search_au AFTER UPDATE OF doc ON tasks
    WHEN json_extract(OLD.doc,'$.title') IS NOT json_extract(NEW.doc,'$.title')
      OR json_extract(OLD.doc,'$.goal') IS NOT json_extract(NEW.doc,'$.goal')
      OR json_extract(OLD.doc,'$.scope') IS NOT json_extract(NEW.doc,'$.scope')
      OR json_extract(OLD.doc,'$.acceptance') IS NOT json_extract(NEW.doc,'$.acceptance')
  BEGIN
    DELETE FROM task_search WHERE task_id = OLD.id;
    INSERT INTO task_search(task_id, project_id, title, contract_text) VALUES ${searchRow('NEW')};
  END;
  CREATE TRIGGER task_search_ad AFTER DELETE ON tasks BEGIN
    DELETE FROM task_search WHERE task_id = OLD.id;
  END;
  INSERT INTO task_search(task_id, project_id, title, contract_text)
    SELECT t.id, t.project_id,
      coalesce(json_extract(t.doc,'$.title'), substr(json_extract(t.doc,'$.goal'), 1, 80)),
      coalesce(json_extract(t.doc,'$.goal'),'') || ' ' || coalesce(json_extract(t.doc,'$.scope'),'') || ' ' ||
        coalesce((SELECT group_concat(value, ' ') FROM json_each(t.doc,'$.acceptance')),'')
    FROM tasks AS t;`;

/** 12.3: project registry, import wizard, Git settings, missions from plans, coordinator, checkpoints. */
export const V6_PROJECTS = `
  ALTER TABLE projects ADD COLUMN repo_path TEXT;
  ALTER TABLE projects ADD COLUMN git_common_dir TEXT;
  ALTER TABLE projects ADD COLUMN added_at INTEGER;
  ALTER TABLE projects ADD COLUMN lifecycle TEXT NOT NULL DEFAULT 'active'
    CHECK(lifecycle IN ('importing','active','removing','removed'));
  ALTER TABLE projects ADD COLUMN repo_status TEXT NOT NULL DEFAULT 'ok' CHECK(repo_status IN ('ok','unavailable'));
  ALTER TABLE projects ADD COLUMN max_parallel INTEGER CHECK(max_parallel IS NULL OR max_parallel BETWEEN 1 AND 16);
  CREATE UNIQUE INDEX projects_repo ON projects(git_common_dir) WHERE lifecycle <> 'removed';
  CREATE TABLE ui_prefs(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);

  ALTER TABLE projects ADD COLUMN push_remote TEXT;
  ALTER TABLE projects ADD COLUMN push_after_merge INTEGER NOT NULL DEFAULT 1 CHECK(push_after_merge IN (0,1));
  ALTER TABLE projects ADD COLUMN require_signing INTEGER NOT NULL DEFAULT 0 CHECK(require_signing IN (0,1));
  ALTER TABLE projects ADD COLUMN sign_retry_seconds INTEGER NOT NULL DEFAULT 60
    CHECK(sign_retry_seconds BETWEEN 10 AND 3600);

  CREATE TABLE import_wizards(project_id TEXT PRIMARY KEY REFERENCES projects(id),
    step TEXT NOT NULL CHECK(step IN ('setup','agents','knowledge','done')),
    completed TEXT NOT NULL DEFAULT '[]',
    last_idempotency_key TEXT, updated_at INTEGER NOT NULL);
  CREATE TABLE project_jobs(id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('detect','deps_build','trial','certify')),
    ref_id TEXT,
    state TEXT NOT NULL CHECK(state IN ('queued','running','passed','failed','interrupted')),
    progress TEXT NOT NULL DEFAULT '{}', error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  CREATE INDEX project_jobs_project ON project_jobs(project_id, state);
  CREATE TABLE project_rules(project_id TEXT NOT NULL, path TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('agents_md','contributing','commitlint','recent_subjects')),
    sha256 TEXT NOT NULL, rules TEXT NOT NULL, observed_revision TEXT NOT NULL,
    PRIMARY KEY(project_id, path));

  -- Missions from plans (design 22.6)
  ALTER TABLE missions ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('manual','plan'));
  ALTER TABLE missions ADD COLUMN parent_mission_id TEXT REFERENCES missions(id);
  ALTER TABLE missions ADD COLUMN proposal_id TEXT;
  CREATE TABLE mission_plan_sources(mission_id TEXT NOT NULL REFERENCES missions(id), path TEXT NOT NULL,
    content_hash TEXT NOT NULL, items_json TEXT NOT NULL, imported_at INTEGER NOT NULL,
    PRIMARY KEY(mission_id, path));
  CREATE TABLE task_plan_refs(task_id TEXT NOT NULL REFERENCES tasks(id), mission_id TEXT NOT NULL REFERENCES missions(id),
    ref TEXT NOT NULL, acceptance_index INTEGER NOT NULL,
    PRIMARY KEY(task_id, ref, acceptance_index));
  CREATE TABLE mission_proposals(id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('create','update')), mission_id TEXT REFERENCES missions(id),
    doc TEXT NOT NULL, digest TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('open','applied','superseded','dismissed')));

  -- Coordinator rounds and draft discussion (design 21.3, 21.6, 22.2)
  CREATE TABLE coordinator_runs(id TEXT PRIMARY KEY, task_id TEXT REFERENCES tasks(id), proposal_id TEXT,
    round INTEGER NOT NULL CHECK(round >= 0), harness TEXT NOT NULL, harness_version TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('running','ok','invalid','budget_turns','budget_wall',
                                          'boundary_violation','unavailable','kill_failed')),
    started_at INTEGER NOT NULL, ended_at INTEGER, usage TEXT NOT NULL DEFAULT 'unknown', events_ref TEXT,
    CHECK((task_id IS NULL) <> (proposal_id IS NULL)),
    UNIQUE(task_id, round));
  CREATE UNIQUE INDEX coordinator_running ON coordinator_runs(task_id) WHERE status = 'running' AND task_id IS NOT NULL;
  CREATE TABLE draft_messages(task_id TEXT NOT NULL REFERENCES tasks(id), seq INTEGER NOT NULL,
    author TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(task_id, seq));

  -- Turn checkpoints (design 23)
  CREATE TABLE checkpoints(task_id TEXT NOT NULL REFERENCES tasks(id), n INTEGER NOT NULL, kind TEXT NOT NULL,
    attempt_id TEXT, run_id TEXT, tree TEXT, "commit" TEXT,
    status TEXT NOT NULL CHECK(status IN ('pending','ok','missing','deleted')),
    reason TEXT, created_at INTEGER NOT NULL, UNIQUE(task_id, n));`;
