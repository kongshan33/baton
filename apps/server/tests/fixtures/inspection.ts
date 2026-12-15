// Contract examples only. No Git, filesystem or reviewer evidence.
import type { InspectionPlan, InspectionEvidence } from '../../src/domain/types.js';
import type { PrepareInspection } from '../../src/server/types.js';

export const prepare: PrepareInspection = {
  projectId: 'p',
  baseBranch: 'main',
  sourceBranch: 'topic',
  idempotencyKey: 'prepare-1',
};
export const fixedPlan: InspectionPlan = {
  kind: 'commit',
  projectId: 'p',
  repositoryDigest: 'a'.repeat(64),
  base: { branch: 'main', commit: '1'.repeat(40), tree: '2'.repeat(40) },
  source: { branch: 'topic', commit: '3'.repeat(40), tree: '4'.repeat(40) },
  files: [{ path: 'calc.py', change: 'modified', added: 1, removed: 1, binary: false }],
  excluded: [
    { kind: 'staged', reason: 'not committed' },
    { kind: 'unstaged', reason: 'not committed' },
    { kind: 'untracked', reason: 'outside the selected tree' },
    { kind: 'ignored', reason: 'not selected' },
  ],
  authors: {
    status: 'verified',
    evidenceRef: 'synthetic:author',
    excludedIntegrations: ['author'],
    excludedFamilies: ['a'],
  },
  policyVersion: 1,
  checkSetVersion: 1,
  offline: true,
  checks: [{ id: 'test', label: 'Unit tests' }],
  review: {
    integrationId: 'reviewer',
    fingerprint: 'b'.repeat(64),
    family: 'b',
    mayConsumeModelQuota: true,
  },
  limitations: [],
};
export const allGreen: InspectionEvidence = {
  checks: [{ id: 'test', outcome: 'passed', evidenceRef: 'synthetic:test', reason: null }],
  review: {
    outcome: 'passed',
    independence: 'independent',
    evidenceRef: 'synthetic:review',
    reason: null,
  },
  findings: [],
  limitations: [],
  artifactRefs: ['synthetic:report'],
};
export const refusedTargets = [
  ['merge_enqueue', 'candidateId'],
  ['merge_enqueue', 'taskId'],
  ['merge_cancel', 'entryId'],
  ['merge_process_next', 'entryId'],
  ['merge_recover', 'entryId'],
  ['merge_push_retry', 'entryId'],
  ['merge_revert', 'entryId'],
  ['merge_redirect_branch', 'entryId'],
  ['task_rework', 'taskId'],
  ['tasks_submit', 'sourceInspectionId'],
  ['tasks_start', 'taskId'],
  ['tasks_draft_start', 'taskId'],
  ['tasks_approve', 'taskId'],
  ['tasks_finish', 'taskId'],
  ['tasks_done', 'taskId'],
  ['tasks_complete', 'taskId'],
  ['waiver_issue', 'candidateId'],
  ['delivery_audit', 'inspectionId'],
] as const;
