import type {
  InspectionPlan,
  InspectionReport,
  InspectionSources,
  InspectionView,
  TodayInspection,
} from './types';

// Synthetic fixed-commit responses matching A5. No repository or model calls.
export const sources: InspectionSources = {
  projectId: 'p',
  available: true,
  reason: null,
  branches: ['main', 'topic'],
  defaultBase: 'main',
  selectionEnabled: false,
  repairEnabled: false,
};

export const plan: InspectionPlan = {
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

export const prepared: InspectionView = {
  projectId: 'p',
  inspectionId: 'inspection:one',
  version: 1,
  snapshotDigest: 'c'.repeat(64),
  plan,
  state: 'awaiting_confirmation',
  operationId: null,
  report: null,
  reportVersion: null,
  failure: null,
  createdAt: 10,
  updatedAt: 10,
  clearedAt: null,
  readOnly: true,
  freshness: 'current',
  execution: null,
  stopRequested: false,
  canStart: true,
  canCancel: true,
  canRepair: false,
  canDeliver: false,
};

export const report: InspectionReport = {
  readOnly: true,
  snapshotDigest: prepared.snapshotDigest,
  inspectionId: prepared.inspectionId,
  reportVersion: 'b'.repeat(64),
  conclusion: 'no_findings',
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

export const reported: InspectionView = {
  ...prepared,
  version: 4,
  state: 'reported',
  operationId: 'op1',
  reportVersion: report.reportVersion,
  report,
  canStart: false,
  canCancel: false,
};

export const inspectionRow: TodayInspection = {
  kind: 'inspection',
  key: 'row1',
  taskId: null,
  projectId: 'p',
  inspectionId: report.inspectionId,
  reportVersion: report.reportVersion,
  updatedAt: 10,
  title: '固定提交检查',
  summary: '只读报告，打开后核对来源。',
  path:
    '/?' +
    new URLSearchParams({
      project: 'p',
      inspection: report.inspectionId,
      reportVersion: report.reportVersion,
    }),
  view: {
    key: {
      projectId: 'p',
      taskId: null,
      kind: 'inspection',
      objectId: report.inspectionId,
      version: report.reportVersion,
    },
    allowed: ['mark_read'],
    revision: 0,
    readAt: null,
    savedAt: null,
    laterAt: null,
  },
};
