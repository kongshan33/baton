import type {
  DraftAssessment,
  DraftStartFacts,
  DraftReadinessItem,
} from '../../src/domain/types.js';
import type {
  DraftExchangeRequest,
  DraftProgress,
  DraftStatusReply,
  DraftWriteBinding,
} from '../../src/server/types.js';

// Synthetic display fixtures for B2, C2 and D2. No fixture is an authorization.
const projectId = 'p',
  taskId = 'task-1',
  revision = 'a'.repeat(64);
const progress: DraftProgress = {
  handoff: {
    projectId,
    taskId,
    state: 'DRAFT',
    revision,
    shortId: '7512',
    path: '/?project=p&handoff=task-1&revision=' + revision,
  },
  summary: { acceptanceCount: 1, scopePathCount: 1 },
  needsYou: false,
};
const facts: DraftStartFacts = {
  intent: 'complete',
  projectId,
  active: true,
  repoAvailable: true,
  targetRef: 'main',
  targetHead: '1'.repeat(40),
  pushAfterMerge: false,
  pushRemote: null,
  requireSigning: false,
  currentPolicyHash: null,
  trustedPolicyHash: null,
  policyState: 'absent',
  checkSetVersion: 1,
  openProposalId: null,
  missingIdentity: [],
};
const ready: DraftReadinessItem['gate'][] = [
  'draft',
  'contract',
  'target',
  'identity',
  'policy',
  'checks',
  'developer',
  'reviewer',
  'qa',
  'capacity',
];
const assessment: DraftAssessment = {
  summary: [
    { field: 'goal', source: 'user', ref: 'goal', text: '修复连续播放' },
    { field: 'scopePaths', source: 'imported', ref: 'scopePaths[0]', text: 'src/player.ts' },
    { field: 'acceptance', source: 'user', ref: 'acceptance[0]', text: '播放结束后可再次播放' },
    { field: 'excluded', source: 'unknown', ref: 'scope', text: null },
    { field: 'targetRef', source: 'project', ref: 'targetRef', text: 'main' },
    { field: 'push', source: 'project', ref: 'pushAfterMerge', text: '仅本地合并' },
  ],
  readiness: ready.map((gate) => ({
    gate,
    state: gate === 'qa' ? 'not_required' : 'ready',
    code: gate === 'qa' ? 'qa_not_required' : 'ready',
    text: gate === 'qa' ? '本次无需 QA' : '已满足',
    blocks: [],
  })),
};
const unavailable: DraftReadinessItem = {
  gate: 'reviewer',
  state: 'missing',
  code: 'no_independent_reviewer',
  text: '缺少独立审查者',
  link: '/?project=p&view=agents',
  blocks: ['confirm', 'defaults'],
};
const write: DraftWriteBinding = {
  projectId,
  taskId,
  expectedRevision: revision,
  idempotencyKey: 'decision-1',
};
const exchange: DraftExchangeRequest = {
  protocolVersion: 2,
  draftPrefillVersion: 1,
  prefill: {
    projectId,
    inputId: 'quick:00000000-0000-4000-9000-000000000001',
    intent: 'complete',
    goal: '修复连续播放',
    attachments: [{ name: 'playback-notes.md', text: '只在播放器中复现' }],
  },
};
export const draftExamples = {
  exchange,
  found: { found: true, ...progress } satisfies DraftStatusReply,
  pending: { found: false, pending: true } satisfies DraftStatusReply,
  success: {
    ...progress.handoff,
    handoff: progress.handoff,
    startFacts: facts,
    ...assessment,
    confirm: { ...write, mode: 'confirm' },
  },
  stale: {
    request: { ...write, expectedRevision: 'b'.repeat(64), mode: 'confirm' },
    status: 409,
    code: 'draft_revision_changed',
  },
  noReviewer: {
    handoff: progress.handoff,
    revision,
    startFacts: facts,
    summary: assessment.summary,
    readiness: assessment.readiness.map((item) => (item.gate === 'reviewer' ? unavailable : item)),
    status: 409,
  },
  fullCapacity: {
    gate: 'capacity',
    state: 'busy',
    code: 'no_slot',
    text: '可排队',
    blocks: [],
  } satisfies DraftReadinessItem,
  unsupported: { ...exchange, prefill: { ...exchange.prefill, intent: 'inspect' } },
} as const;
