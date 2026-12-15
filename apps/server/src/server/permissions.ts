import { randomUUID } from 'node:crypto';
import type { Store } from '../store/store.js';
import type { Task } from '../domain/types.js';
import {
  ApiError,
  type CallContext,
  type ChannelClass,
  type Identity,
  type Principal,
  type Via,
} from './types.js';

/**
 * High-risk operations (design 1.2, R6.12, R15.10～15.11). `App.dispatch` calls `requireHighRisk`
 * once before its switch, so every method listed here is refused for non-local channels even
 * before it is implemented. Methods outside the table keep the role checks in auth.ts.
 */
export const HIGH_RISK = {
  merge_enqueue: 'merge_enqueue',
  merge_cancel: 'merge_cancel',
  merge_revert: 'merge_revert',
  task_rework: 'task_rework',
  task_review_split: 'command_center_only',
  task_review_retry: 'command_center_only',
  task_attempt_extend: 'command_center_only',
  contract_revision_confirm: 'contract_revision',
  contract_revision_create: 'contract_revision_edit',
  contract_revision_update: 'contract_revision_edit',
  contract_revision_cancel: 'contract_revision_edit',
  contract_revision_retry_stop: 'contract_revision_edit',
  tasks_draft_start: 'confirm_start',
  tasks_start: 'confirm_start',
  policy_set: 'authorization',
  project_purge: 'project_purge',
  memory_change: 'memory_delete_or_verify',
  memory_verify: 'memory_delete_or_verify',
  credential_reset: 'credential_reset',
  tasks_approve: 'human_acceptance',
  review_settings_set: 'same_source_setting',
  merge_redirect_branch: 'merge_redirect',
  migration_rollback_prepare: 'migration_rollback',
  checks_trial: 'check_trial',
  checks_confirm: 'check_set_confirm',
  target_branch_set: 'target_branch',
  deps_cache_build: 'deps_cache_build',
  deps_scripts_set: 'dependency_scripts_enable',
  integrations_add: 'integration_change',
  integrations_discover: 'command_center_only',
  integrations_register_builtin: 'integration_change',
  integrations_retry: 'integration_change',
  integrations_certify: 'integration_change',
  integrations_remove: 'integration_change',
  project_remove_preview: 'project_remove',
  project_remove: 'project_remove',
  import_setup_confirm: 'import_setup',
  wizard_knowledge_options: 'command_center_only',
  wizard_get: 'command_center_only',
  wizard_first_get: 'command_center_only',
  wizard_first_set: 'import_setup',
  wizard_trial_retry: 'import_setup',
  wizard_detect: 'command_center_only',
  wizard_agents_discover: 'command_center_only',
  wizard_certify_retry: 'integration_change',
  wizard_agents_confirm: 'integration_change',
  wizard_advance: 'import_setup',
  wizard_cancel: 'import_setup',
  mission_confirm: 'mission_confirm',
  mission_update_apply: 'mission_confirm',
  mission_create: 'mission_create',
  scope_violation_reject: 'scope_violation_reject',
  checkpoint_rollback: 'checkpoint_rollback',
  // v0.8 high-risk operations (R32.5, R32.9, R33.2, R34.6, decision 0023).
  policy_trust: 'policy_trust',
  waiver_issue: 'waiver_issue',
  delivery_audit: 'command_center_only',
  today_view_set: 'command_center_only',
  resolve_action_set: 'command_center_only',
  task_stop_request: 'command_center_only',
  inspection_repair_draft: 'command_center_only',
  inspection_prepare: 'command_center_only',
  inspection_start: 'command_center_only',
  inspection_cancel: 'command_center_only',
  circuit_break_extend: 'circuit_break_extend',
  circuit_break_handoff: 'circuit_break_handoff',
  circuit_break_abandon: 'circuit_break_abandon',
  deps_approve: 'deps_approve',
  // Local channels only; not high-risk operations in the requirements, but they run repository
  // code or use the network (DD-15).
  projects_add: 'channel_only',
  git_settings_set: 'channel_only',
  commit_message_set: 'channel_only',
  commit_message_resolve: 'channel_only',
  merge_push_retry: 'channel_only',
  merge_process_next: 'command_center_only',
  merge_recover: 'command_center_only',
  prefs_set: 'channel_only',
  // Draft developer tool/model preference and invalid_model recovery (R6.14～6.18, decision 0021).
  draft_developer_preference_set: 'channel_only',
  draft_investigate_stop: 'channel_only',
  draft_investigate_retry: 'channel_only',
  developer_model_recover: 'channel_only',
  // Issuing and revoking per-project external memory_reader MCP credentials (R32.4, decision 0020).
  memory_reader_issue: 'channel_only',
  memory_reader_revoke: 'channel_only',
  // Only the Command_Center cookie session; the local CLI is refused as well (DD-24, DD-25).
  wizard_session_open: 'command_center_only',
  wizard_session_close: 'command_center_only',
  repo_pick_folder: 'command_center_only',
  repo_scan_recent: 'command_center_only',
  draft_suggestion_accept: 'command_center_only',
  draft_edit: 'command_center_only',
  draft_invariant_confirm: 'command_center_only',
  draft_lookup: 'command_center_only',
  draft_import_read: 'command_center_only',
  draft_resolve: 'command_center_only',
  draft_prefill_take: 'command_center_only',
} as const;
export type HighRiskMethod = keyof typeof HIGH_RISK;
export type Operation = (typeof HIGH_RISK)[HighRiskMethod] | 'check_set_relax';

/** Methods that answer a question: any channel, but only the user identity (R6.13). */
export const ANSWER_METHODS = ['tasks_answer', 'draft_answer', 'draft_inferred_confirm'] as const;

/** Methods a `memory_reader` credential is allowed to invoke (R32.1, R32.4). */
export const MEMORY_READER_ALLOWED = [
  'identity',
  'capabilities',
  'memory_search',
  'memory_get',
  'decisions_search',
  'tasks_history',
  'memory_propose',
] as const;

const ROLE_IDENTITY: Record<Principal['role'], Identity> = {
  owner: 'user',
  coordinator: 'coordinator',
  developer: 'developer',
  reviewer: 'reviewer',
  memory_reader: 'memory_reader',
};
const ROLE_CHANNEL: Record<Principal['role'], ChannelClass> = {
  owner: 'local',
  coordinator: 'mcp',
  developer: 'agent',
  reviewer: 'agent',
  memory_reader: 'mcp',
};
export const identityOf = (p: Principal): Identity => p.identity ?? ROLE_IDENTITY[p.role];
export const channelOf = (p: Principal): ChannelClass => p.channelClass ?? ROLE_CHANNEL[p.role];

/**
 * `via` of one request (design 1.2): cookie sessions of a local credential are the Command_Center,
 * bearer requests of a local credential the CLI, other credentials their own class. A request that
 * says `X-Baton-Channel: mcp` never gets more than mcp.
 */
export function viaOf(
  p: Principal,
  transport: 'cookie' | 'bearer' | 'internal',
  header?: string,
): Via {
  const channel = channelOf(p);
  let via: Via =
    channel === 'local' ? (transport === 'cookie' ? 'command_center' : 'cli') : channel;
  if (header === 'mcp' && (via === 'command_center' || via === 'cli')) via = 'mcp';
  return via;
}
/** Default `via` for in-process callers that pass no context (tests, CLI tools on the store). */
export const defaultVia = (p: Principal): Via => viaOf(p, 'bearer');
export const isLocal = (via: Via) => via === 'command_center' || via === 'cli';

/** The confirmation diff comes from the project store through App, never the request body. */
export function classify(
  method: string,
  args: Record<string, unknown>,
  relaxation = false,
): Operation | null {
  if (!Object.hasOwn(HIGH_RISK, method)) return null;
  if (method === 'memory_change')
    return ['delete', 'activate', 'verify'].includes(String(args.operation))
      ? 'memory_delete_or_verify'
      : null;
  if (method === 'deps_scripts_set')
    return args.allowed === true ? 'dependency_scripts_enable' : null;
  if (method === 'checks_confirm') return relaxation ? 'check_set_relax' : 'check_set_confirm';
  return HIGH_RISK[method as HighRiskMethod];
}

/** Project id an audit event belongs to: the call's project, else the task's, else merge entry's, else global (''). */
function projectOf(store: Store, args: Record<string, unknown>) {
  if (typeof args.projectId === 'string') return args.projectId;
  if (typeof args.taskId === 'string')
    return store.get<Task>('tasks', args.taskId)?.projectId ?? '';
  if (typeof args.entryId === 'string') {
    try {
      const row = store.db
        .prepare('SELECT project_id FROM merge_entries WHERE id=?')
        .get(args.entryId) as { project_id: string } | undefined;
      if (row?.project_id) return row.project_id;
    } catch {
      // Ignore if merge_entries is unavailable in a minimal test store.
    }
  }
  return '';
}

function audit(
  store: Store,
  kind: 'permission.denied' | 'answer.denied',
  ctx: CallContext,
  method: string,
  args: Record<string, unknown>,
  operation?: string,
) {
  // Parameters are never written; only who asked, through which channel, for what.
  const body = {
    via: ctx.via,
    identity: identityOf(ctx.principal),
    principalId: ctx.principal.id,
    ...(operation ? { operation } : {}),
    method,
  };
  store.tx(() =>
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `${kind}:${randomUUID()}`,
      projectOf(store, args),
      typeof args.taskId === 'string' && store.get('tasks', args.taskId) ? args.taskId : null,
      kind,
      JSON.stringify(body),
    ),
  );
}

export function isCommandCenterUser(ctx: CallContext) {
  return identityOf(ctx.principal) === 'user' && ctx.via === 'command_center';
}

/**
 * The single high-risk check (Decision 0022, R15.10～15.11, Task 28.1).
 * Business high-risk writes accept ONLY `identity = user` AND `via = command_center`.
 * Service lifecycle endpoints (`/stop`, `/exchange`) are handled outside `App.dispatch` and still
 * accept local CLI / menubar Bearer credentials.
 */
export function requireHighRisk(
  store: Store,
  ctx: CallContext,
  method: string,
  args: Record<string, unknown>,
  relaxation = false,
) {
  const operation = classify(method, args, relaxation);
  if (!operation) return;
  if (isCommandCenterUser(ctx)) return;
  audit(store, 'permission.denied', ctx, method, args, operation);
  if (operation === 'command_center_only' || ctx.via === 'cli') {
    throw new ApiError(
      403,
      `channel_not_allowed: ${operation} requires Command Center (identity=user, channel=command_center); please confirm in the Command Center`,
    );
  }
  throw new ApiError(
    403,
    `${operation} requires Command Center (identity=user, channel=command_center); please confirm in the Command Center`,
  );
}

/**
 * `baton_propose_task` rejects execution agents (`developer`, `reviewer`), Baton's internal
 * `coordinator`, and `memory_reader` credentials (R6.7b, R30.6, Task 28.1/28.2).
 */
export function requireProposeAllowed(
  store: Store,
  ctx: CallContext,
  args: Record<string, unknown>,
) {
  const id = identityOf(ctx.principal);
  if (id === 'user') return;
  audit(store, 'permission.denied', ctx, 'baton_propose_task', args, 'propose_task');
  throw new ApiError(
    403,
    `identity ${id} is not permitted to call baton_propose_task; execution agents and coordinator credentials are rejected`,
  );
}

/** Answers require the user identity on any channel; others are refused and recorded (R6.13). */
export function requireAnswerer(
  store: Store,
  ctx: CallContext,
  method: string,
  args: Record<string, unknown>,
) {
  if (identityOf(ctx.principal) === 'user') return;
  audit(store, 'answer.denied', ctx, method, args);
  throw new ApiError(403, 'only the user can answer questions');
}

/**
 * Enforces the `memory_reader` allowlist (R32.4): external memory-reader credentials may only call
 * `MEMORY_READER_ALLOWED` methods; every other method is refused with 403 and audited.
 */
export function requireMemoryReader(
  store: Store,
  ctx: CallContext,
  method: string,
  args: Record<string, unknown>,
) {
  if (identityOf(ctx.principal) !== 'memory_reader') return;
  if ((MEMORY_READER_ALLOWED as readonly string[]).includes(method)) return;
  audit(store, 'permission.denied', ctx, method, args, 'memory_reader_scope');
  throw new ApiError(403, 'method not permitted for memory_reader');
}
