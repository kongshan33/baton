// Synthetic inputs and expected wire shapes. No live project, session or permission.
import { hash } from '../../src/domain/hash.js';
import { candidateViewKey, resultVersion } from '../../src/domain/report-version.js';
import type {
  ReportActionBinding,
  ReportActions,
  ReportDecisionView,
  ReportLocator,
  TodayViewControl,
  TodayViewKey,
} from '../../src/domain/types.js';
import { reportTarget, todayObjectKey, todayRequestKey } from '../../src/server/today-shared.js';
import type {
  NeedsYouItem,
  TodayCounts,
  TodayNeed,
  TodayNoticeTarget,
  TodayRows,
  TodaySection,
} from '../../src/server/types.js';

export const projectionCases = [
  ['two requests plus a repeated page for one DONE task', 'decisions', 2, 0],
  ['a pending sample overrides completion', 'decisions', 1, 0],
  ['project notice without a task', 'decisions', 1, 0],
  ['deferred blocker', 'decisions', 1, 0],
  ['unseen candidate', 'acceptance', 0, 1],
  ['candidate opened then closed', 'acceptance', 0, 1],
  ['gate expired, rework still possible', 'acceptance', 0, 1],
  ['candidate saved for this owner only', 'saved', 0, 0],
  ['candidate restored', 'acceptance', 0, 1],
  ['new candidate after save', 'acceptance', 0, 1],
  ['active merge', 'processing', 0, 0],
  ['valid candidate after queue withdrawal', 'acceptance', 0, 1],
  ['already merged', null, 0, 0],
  ['returned to a separate draft', null, 0, 0],
  ['stop requested without confirmation', 'processing', 0, 0],
  ['draft without blockers', 'drafts', 0, 0],
  ['unread inspection', 'acceptance', 0, 1],
  ['inspection explicitly marked read', 'saved', 0, 0],
  ['access revoked', null, 0, 0],
] as const satisfies readonly (readonly [string, TodaySection | null, number, number])[];

const projectId = 'p';
const blank = { revision: 0, laterAt: null, savedAt: null, readAt: null };
function view(key: TodayViewKey, allowed: TodayViewControl['allowed']): TodayViewControl {
  return { key, ...blank, allowed };
}

function need(itemId: string, taskId: string | null): TodayNeed {
  const summary = taskId ? '请确认范围' : '请恢复项目授权';
  const item: NeedsYouItem = {
    projectId,
    taskId,
    projectName: '示例',
    itemId,
    summary,
    noticeSummary: summary,
    ...(taskId ? { requestId: itemId } : {}),
    createdAt: 10,
    kind: taskId ? 'waiting_input' : 'auth',
    link:
      '/?project=p&view=needs&itemId=' +
      itemId +
      (taskId
        ? '&running=blocked&requestId=' + itemId + '&needKind=waiting_input'
        : '&needKind=auth') +
      '&needAt=10',
  };
  return { ...item, view: view(todayRequestKey(item), ['defer']) };
}
const first = need('r1', 'blocked');
const second = need('r2', 'blocked');
const notice = need('n1', null);
export const needPages = [[first], [{ ...first }, second, notice]];
export const expectedCounts: TodayCounts = {
  decisions: 3,
  decisionCards: 2,
  acceptance: 2,
  inspections: 1,
  processing: 1,
  drafts: 1,
  saved: 0,
};

const result = { projectId, taskId: 'done', candidateId: 'c1', specVersion: 2 };
export const locator = {
  ...result,
  resultVersion: resultVersion(result, null),
  reportVersion: hash('report-1'),
} satisfies ReportLocator;
export const withdrawn = {
  ...result,
  resultVersion: resultVersion(result, 'entry-1'),
  reportVersion: hash('withdrawn'),
} satisfies ReportLocator;
export const expired = { ...locator, reportVersion: hash('target-moved') };
export const binding: ReportActionBinding = { ...locator, idempotencyKey: 'example-1' };
export const target: TodayNoticeTarget = {
  kind: 'candidate',
  projectId,
  taskId: result.taskId,
  itemId: result.candidateId,
  resultVersion: locator.resultVersion,
  reportVersion: locator.reportVersion,
  path: reportTarget(locator),
};

const decision: ReportDecisionView = {
  locator,
  view: view(candidateViewKey(locator)!, ['save']),
  review: {
    required: 'L3',
    actual: ['L3'],
    missingEvidence: [],
    waivers: [],
    deviations: [],
    baseline: 'passed',
    evidenceRefs: ['review-1'],
  },
  disposition: { accepted: null, enqueued: null, returned: null, delivery: null },
  destination: {
    targetRef: 'refs/heads/main',
    targetHead: '1'.repeat(40),
    pushAfterMerge: true,
    remote: 'origin',
    text: '合并到 main，成功后推送到 origin。',
  },
};
export const available: ReportActions = {
  decision,
  reportVersion: locator.reportVersion,
  specVersion: result.specVersion,
  candidateId: result.candidateId,
  canEnqueue: true,
  enqueueDisabledReason: null,
  canRework: true,
  reworkDisabledReason: null,
};
export const reworkOnly: ReportActions = {
  ...available,
  reportVersion: expired.reportVersion,
  canEnqueue: false,
  enqueueDisabledReason: '本次独立性不足，基线失败。',
  decision: {
    ...decision,
    locator: expired,
    review: {
      required: 'L3',
      actual: ['L2'],
      missingEvidence: ['复验记录'],
      waivers: ['检查例外'],
      deviations: ['未达到 L3'],
      baseline: 'failed',
      evidenceRefs: ['review-2'],
    },
  },
};
export const delivered: ReportDecisionView['disposition'] = {
  accepted: { eventId: 'accepted-1', at: 51 },
  enqueued: { entryId: 'entry-1', state: 'merged', at: 52 },
  returned: null,
  delivery: {
    targetRef: 'refs/heads/main',
    remoteName: 'origin',
    revision: '2'.repeat(40),
    push: 'failed',
    localSync: 'synced',
  },
};

function row(taskId: string | null, title: string, path: string, itemId?: string) {
  return {
    projectId,
    taskId,
    key: todayObjectKey(projectId, taskId, itemId),
    title,
    summary: title,
    path,
    updatedAt: 10,
  };
}
export function exampleRows(): TodayRows {
  return {
    decisions: [
      { ...row('blocked', '两条待办', first.link), kind: 'decision', requests: [first, second] },
      {
        ...row(null, '项目授权', notice.link, notice.itemId),
        kind: 'decision',
        requests: [notice],
      },
    ],
    acceptance: [
      {
        ...row('done', '等待验收', target.path),
        taskId: 'done',
        kind: 'candidate',
        locator,
        view: decision.view,
        invalidReason: null,
      },
      {
        ...row(null, '检查报告', '/?project=p&inspection=scan', 'inspection:scan'),
        kind: 'inspection',
        inspectionId: 'scan',
        reportVersion: hash('scan'),
        view: view(
          { projectId, taskId: null, kind: 'inspection', objectId: 'scan', version: hash('scan') },
          ['mark_read'],
        ),
      },
    ],
    processing: [
      {
        ...row('active', '等待停写', '/?project=p&running=active'),
        taskId: 'active',
        kind: 'processing',
        status: 'RUNNING',
        phase: 'IMPLEMENT',
        stopPending: true,
        canCancel: false,
        mergeEntryId: null,
      },
    ],
    drafts: [
      { ...row('draft', '继续草稿', '/?project=p&draft=draft'), taskId: 'draft', kind: 'draft' },
    ],
    saved: [],
  };
}
