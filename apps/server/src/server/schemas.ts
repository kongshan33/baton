import type { MergeRecoveryRequest } from '../domain/types.js';
import { ApiError } from './types.js';

// Web only. The client cannot supply a destination, credentials or Git options.
export function parseMergeRecovery(a: Record<string, unknown>): MergeRecoveryRequest {
  const { projectId, entryId, entryVersion, generation, operationId, action } = a;
  const id = (v: unknown): v is string =>
    typeof v === 'string' && v.length > 0 && v.length <= 200 && v === v.trim();
  if (
    Object.keys(a).length !== 6 ||
    !id(projectId) ||
    !id(entryId) ||
    !id(entryVersion) ||
    (generation !== null &&
      (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1)) ||
    (operationId !== null && !id(operationId)) ||
    (action !== 'withdraw' &&
      action !== 'recheck' &&
      action !== 'sync_local' &&
      action !== 'retry_push')
  )
    throw new ApiError(400, 'invalid merge recovery binding');
  return { projectId, entryId, entryVersion, generation, operationId, action };
}

const fields: Record<string, unknown> = {};
for (const k of [
  'projectId',
  'taskId',
  'inputId',
  'goal',
  'scope',
  'requestId',
  'text',
  'contextId',
  'reference',
  'messageId',
  'snapshotId',
  'query',
  'id',
  'content',
  'tool',
])
  fields[k] = { type: 'string' };
fields.acceptance = { type: 'array', items: { type: 'string' }, minItems: 1 };
fields.start = { type: 'boolean' };
fields.sourceRefs = { type: 'array', items: { type: 'string' }, minItems: 1 };
fields.after = { type: 'integer', minimum: 0 };
fields.page = { type: 'integer', minimum: 0 };
fields.arguments = { type: 'object' };
fields.paths = { type: 'array', items: { type: 'string' } };
fields.status = { type: 'string' };
fields.schema = { type: 'string' };
fields.draftRef = { type: 'string' };
fields.title = { type: 'string' };
fields.backgroundNotes = { type: 'array', items: { type: 'string' } };
fields.rejectedAlternatives = { type: 'array', items: { type: 'string' } };
fields.openQuestions = { type: 'array', items: { type: 'string' } };
fields.source = { type: 'string' };
fields.limit = { type: 'integer', minimum: 1, maximum: 100 };
const definitions: Record<string, [string[], string[]]> = {
  projects_list: [[], []],
  agents_list: [[], []],
  tasks_submit: [
    ['projectId', 'inputId', 'goal'],
    ['scope', 'acceptance', 'start'],
  ],
  tasks_list: [['projectId'], []],
  tasks_get: [['taskId'], []],
  tasks_events: [['projectId'], ['after', 'limit']],
  tasks_cancel: [['taskId'], []],
  tasks_answer: [['taskId', 'requestId', 'text'], []],
  messages_send: [
    ['projectId', 'inputId', 'text'],
    ['taskId', 'contextId', 'reference'],
  ],
  messages_list: [['projectId'], []],
  messages_route: [['messageId', 'taskId'], []],
  context_bind: [['contextId', 'taskId'], []],
  context_get: [['taskId'], ['snapshotId', 'page']],
  memory_search: [['taskId', 'query'], []],
  memory_get: [['id'], []],
  memory_propose: [['projectId', 'content', 'sourceRefs'], []],
  decisions_search: [['query'], []],
  tasks_history: [[], ['query', 'paths', 'status']],
  external_tools_list: [['projectId'], []],
  external_tools_call: [
    ['id', 'tool'],
    ['taskId', 'arguments'],
  ],
};
export function inputSchema(name: string) {
  if (name === 'baton_draft_card') {
    const id = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,200}$' };
    return {
      type: 'object',
      properties: {
        projectId: id,
        taskId: id,
        revision: { type: 'string', pattern: '^[a-f0-9]{64}$' },
      },
      required: ['projectId', 'taskId', 'revision'],
      additionalProperties: false,
    };
  }
  if (name === 'baton_task_status') {
    const id = { type: 'string', minLength: 1, maxLength: 200 };
    return {
      type: 'object',
      properties: { projectId: id, taskId: id, inputId: id, source: { const: 'proposal' } },
      required: ['projectId'],
      additionalProperties: false,
      oneOf: [
        {
          required: ['taskId'],
          not: { anyOf: [{ required: ['inputId'] }, { required: ['source'] }] },
        },
        { required: ['inputId', 'source'], not: { required: ['taskId'] } },
      ],
    };
  }
  if (name === 'baton_propose_task') {
    const string = { type: 'string' };
    const strings = { type: 'array', items: string };
    const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    });
    const array = (items: unknown) => ({ type: 'array', items });
    const option = object({ text: string, recommended: { type: 'boolean' } });
    return object(
      {
        projectId: string,
        inputId: { ...string, minLength: 1, maxLength: 200 },
        title: string,
        goal: string,
        draftRef: string,
        scope: array({ anyOf: [string, object({ path: string, new: { type: 'boolean' } })] }),
        acceptance: strings,
        notes: array(object({ id: string, text: string, refs: strings }, ['text', 'refs'])),
        rejected_alternatives: array(object({ option: string, reason: string })),
        open_questions: array(object({ target: string, text: string, options: array(option) })),
        source: object({ harness: string, session_hint: string }),
      },
      [
        'inputId',
        'title',
        'goal',
        'scope',
        'acceptance',
        'rejected_alternatives',
        'open_questions',
        'source',
      ],
    );
  }
  const [required, optional] = definitions[name];
  return {
    type: 'object',
    properties: Object.fromEntries([...required, ...optional].map((k) => [k, fields[k]])),
    required,
    additionalProperties: false,
  };
}

/*
 * Event payloads (design "新增事件类型", task 12.4). Every kind written to `events` (task events) or
 * `feed` (project and global events) from v4 to v6 has a decoder. A field spec ending in `?` may be
 * absent or null; extra fields are allowed so older rows with more data still decode. Kinds listed
 * for P6 features that do not emit yet declare only the fields the design fixes.
 */
type FieldType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'any';
type FieldSpec = FieldType | `${FieldType}?`;
type PayloadSpec = Record<string, FieldSpec>;

const TASK_EVENTS: Record<string, PayloadSpec> = {
  // v4/v5 (core.ts, workflow.ts, reviews.ts)
  'task.created': { goal: 'string', scope: 'string', acceptance: 'array', authorization: 'any' },
  'task.queued': {},
  'task.completed': { gate: 'any' },
  'task.failed': { error: 'string' },
  'task.reassigned': {
    from: 'string',
    to: 'string',
    failureKind: 'string',
    reassignments: 'number',
  },
  'attempt.allocated': { runId: 'string' },
  'attempt.started': { runId: 'string' },
  'attempt.failed': { runId: 'string', failureKind: 'string' },
  'input.accepted': { inputId: 'string', seq: 'number' },
  'input.requested': { requestId: 'string' },
  'input.answered': { requestId: 'string' },
  // Program-resolved request (task 16.15): the dependency cache became ready.
  'input.resolved': { requestId: 'string', evidence: 'string' },
  'input.receipt': { deliveryId: 'string', status: 'string' },
  'input.reconciled': { id: 'string', outcome: 'string', evidence: 'any' },
  'spec.revised': { goal: 'string', scope: 'string', acceptance: 'array' },
  'stop.requested': { reason: 'string' },
  'stop.unconfirmed': {},
  'stop.unconfirmed_timeout': {},
  'execution.stopped': { runId: 'string?', reason: 'string?' },
  'execution.failed': { kind: 'string' },
  'execution.unknown': {},
  'execution.reconciled': {},
  'effect.unknown': { key: 'string' },
  'effect.not_applied': { key: 'string' },
  'event.ignored': { key: 'string', reason: 'string' },
  'launch.awaiting_dispatch': {},
  'driver.completed.observed': { runId: 'string', specVersion: 'number' },
  'phase.advanced': { phase: 'string' },
  'phase.retry': { phase: 'string' },
  'system.stage.ready': {},
  'gate.reassessed': {
    completionId: 'string',
    completionHash: 'string',
    targetPack: 'string',
    status: 'string',
    rules: 'array',
  },
  'gate.rejected': { failures: 'array' },
  'gate.reevaluation_exhausted': { evaluations: 'number' },
  'review.readonly_violation': { reviewId: 'string', integrationId: 'string', files: 'array' },
  // v6 task events
  routing_decided: { decisionId: 'string?' },
  scope_violation: { candidateId: 'string?', files: 'array?' },
  merge_preview_ready: { previewId: 'string?' },
  conflict_warning: {},
  'merge.enqueued': { entryId: 'string', digest: 'string' },
  merge_blocked: { entryId: 'string', todoId: 'string', generation: 'number', reason: 'string' },
  'merge.unblocked': { entryId: 'string', generation: 'number' },
  merge_queued: { entryId: 'string?' },
  merge_started: { entryId: 'string?' },
  merge_completed: { entryId: 'string?' },
  merge_conflict: { entryId: 'string?' },
  merge_waiting_clean_worktree: { entryId: 'string?' },
  merge_redirected: { entryId: 'string?' },
  merge_reverted: { entryId: 'string?' },
  'target_write.denied': {},
  'contract_revision.created': { revisionId: 'string' },
  'contract_revision.updated': { revisionId: 'string' },
  'contract_revision.confirmed': { revisionId: 'string' },
  'contract_revision.applied': { revisionId: 'string' },
  'contract_revision.cancelled': { revisionId: 'string' },
  'contract_revision.voided': {
    revisionId: 'string',
    terminalStatus: 'string',
    baseSpecVersion: 'number',
  },
  'contract_revision.stop_timeout': { revisionId: 'string' },
  'contract_revision.rejected': { revisionId: 'string?', suggestedAction: 'string?' },
  'evidence.ineligible': {
    evidenceIds: 'array',
    fromSpecVersion: 'number',
    toSpecVersion: 'number',
  },
  'commit_message.edited': {},
  'commit_message.wait': { stage: 'string', taskId: 'string', hookFingerprint: 'string?' },
  'commit_message.resolved': { stage: 'string' },
  'commit_message.rejected': { stage: 'string', hookFingerprint: 'string?' },
  'checkpoint.capture_failed': { taskId: 'string', n: 'number', reason: 'string' },
  'checkpoint.rolled_back': { taskId: 'string', from: 'number', to: 'number' },
  'checkpoint.rollback_failed': { taskId: 'string', reason: 'string?' },
};

const FEED_EVENTS: Record<string, PayloadSpec> = {
  // v4/v5 (app.ts, memory.ts, registry.ts, rollback.ts)
  'coordinator.progress': {
    taskId: 'string',
    roundId: 'string',
    tool: 'string',
    path: 'string?',
    pattern: 'string?',
    at: 'number',
  },
  'task.submitted': { taskId: 'string', parentId: 'string?' },
  'task.done_denied': { taskId: 'string', via: 'string', method: 'string' },
  'message.pending': { messageId: 'string', status: 'string' },
  'message.routed': { messageId: 'string', taskId: 'string?', status: 'string' },
  'external_tool.called': { id: 'string', tool: 'string' },
  'memory.rejected_secret': {
    projectId: 'string',
    via: 'string',
    categories: 'array',
    at: 'number',
  },
  'capability.pending': {
    integrationId: 'string',
    fromVersion: 'string?',
    toVersion: 'string?',
    fromFingerprint: 'string?',
    toFingerprint: 'string?',
  },
  'migration.rolled_back': {
    by: 'string',
    via: 'string',
    at: 'number',
    backup: 'object',
    entries: 'array',
  },
  // v6
  'migration.applied': { from: 'number', to: 'number', at: 'number', backup: 'object?' },
  'permission.denied': {
    via: 'string',
    identity: 'string',
    principalId: 'string',
    operation: 'string',
    method: 'string',
  },
  'answer.denied': { via: 'string', identity: 'string', principalId: 'string', method: 'string' },
  'review_setting.changed': { scope: 'string', scopeId: 'string', from: 'boolean', to: 'boolean' },
  'memory.retired': {},
  'retention.run': {},
  digest: { sourceEventRefs: 'array?' },
  'check_set.proposed': { proposalId: 'string', trigger: 'string' },
  'check_set.changed': { version: 'number' },
  'check_trial.completed': { result: 'string', durationMs: 'number?' },
  'check_set.proposal_dismissed': { proposalId: 'string' },
  'dependency_cache.proposed': { ecosystem: 'string', lockfileHash: 'string', trigger: 'string' },
  'dependency_cache.missing': { ecosystem: 'string', lockfileHash: 'string' },
  'dependency_cache.build_started': {
    ecosystem: 'string',
    lockfileHash: 'string',
    scriptsAllowed: 'boolean',
  },
  'dependency_cache.build_completed': {
    result: 'string',
    durationMs: 'number?',
    logRef: 'string?',
  },
  'dependency_scripts.changed': { from: 'boolean', to: 'boolean' },
  'target_branch.changed': { from: 'string?', to: 'string' },
  'integration.added': {},
  'integration.connection_checked': { result: 'string' },
  'integration.certified': {},
  'integration.removed': {},
  'integration.rejected_secret': { categories: 'array' },
  'project.added': {},
  'project.activated': {},
  'project.removed': { counts: 'object?' },
  'project.repo_unavailable': {},
  'project.repo_available': {},
  'import_wizard.advanced': { step: 'string', action: 'string' },
  'project_job.progress': {},
  'project_rules.detected': {},
  'git_settings.changed': {},
  'ui_prefs.changed': { key: 'string' },
  'today.changed': {},
  'merge.signing_wait': { reason: 'string' },
  'merge.signed': {},
  'merge.pushing': {},
  'merge.pushed': { remote: 'string', branch: 'string' },
  'merge.push_failed': { category: 'string' },
  'merge.push_rejected': {},
  'merge.local_sync_pending': {},
  'merge.local_synced': {},
  'commit_message.wait': { stage: 'string', hookFingerprint: 'string?' },
  'commit_message.resolved': { stage: 'string' },
  'commit_message.rejected': { stage: 'string', hookFingerprint: 'string?' },
  'draft.proposed': { taskId: 'string' },
  'draft.propose_denied': { reason: 'string?' },
  'draft.updated': { taskId: 'string' },
  'draft.started': { taskId: 'string' },
  'policy.trusted': { projectId: 'string', policyHash: 'string', baseBranch: 'string' },
  'policy.mismatch': { projectId: 'string', currentHash: 'string', trustedHash: 'string?' },
  'gate.checked': { taskId: 'string', candidateId: 'string', status: 'string' },
  'tamper.detected': { taskId: 'string', candidateId: 'string', kind: 'string' },
  'credential.reset': { principalId: 'string', generation: 'number' },
  'memory_reader.issued': { principalId: 'string', projectId: 'string' },
  'memory_reader.revoked': { principalId: 'string', projectId: 'string?' },
  'service.status': {},
};

/** Every event kind this build can decode, by table. */
export const EVENT_KINDS = {
  events: Object.keys(TASK_EVENTS),
  feed: Object.keys(FEED_EVENTS),
};

export type Decoded =
  | { ok: true; kind: string; payload: Record<string, unknown> }
  | { ok: false; kind: string; error: string };

const typeOf = (v: unknown): FieldType =>
  Array.isArray(v) ? 'array' : v === null ? 'any' : (typeof v as FieldType);

function check(kind: string, spec: PayloadSpec | undefined, raw: string): Decoded {
  if (!spec) return { ok: false, kind, error: 'unknown_kind' };
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: false, kind, error: 'invalid_json' };
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return { ok: false, kind, error: 'not_an_object' };
  const payload = body as Record<string, unknown>;
  for (const [field, want] of Object.entries(spec)) {
    const optional = want.endsWith('?');
    const type = (optional ? want.slice(0, -1) : want) as FieldType;
    const value = payload[field];
    if (value === undefined || value === null) {
      if (optional || (type === 'any' && field in payload)) continue;
      return { ok: false, kind, error: `missing:${field}` };
    }
    if (type !== 'any' && typeOf(value) !== type)
      return { ok: false, kind, error: `type:${field}` };
  }
  return { ok: true, kind, payload };
}

/** Decodes one `events` row body. */
export function decodeTaskEvent(kind: string, body: string): Decoded {
  return check(kind, Object.hasOwn(TASK_EVENTS, kind) ? TASK_EVENTS[kind] : undefined, body);
}

/**
 * Decodes one `feed` row. Rows mirrored from `events` by `App.syncEvents` (source `core:<cursor>`)
 * carry `{taskId, coreCursor, status}` under the task event's kind.
 */
export function decodeFeedEvent(source: string, kind: string, doc: string): Decoded {
  if (source.startsWith('core:')) {
    if (!Object.hasOwn(TASK_EVENTS, kind)) return { ok: false, kind, error: 'unknown_kind' };
    return check(kind, { taskId: 'string', coreCursor: 'number', status: 'string' }, doc);
  }
  return check(kind, Object.hasOwn(FEED_EVENTS, kind) ? FEED_EVENTS[kind] : undefined, doc);
}
