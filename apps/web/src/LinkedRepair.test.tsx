import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inspectionRow, plan, prepared, reported, sources } from './inspection-fixture';
import {
  draftAssessment,
  httpError,
  installService,
  owner,
  renderApp,
  type Service,
} from './test-helpers';
import { buildConsolePageUrl, readConsolePage } from './navigate';
import type { DraftViewData, InspectionView, LinkedRepair, LinkedRepairReceipt } from './types';

const active = '/?project=p&view=inspect&inspectionRun=inspection%3Aone';
const draftUrl = '/?project=p&draft=t-fix';
const local = { ...owner, channelClass: 'local' };
const flags = { ...sources, repairEnabled: true };
const goal = 'Correct addition';
const failure = 'add(-1, 2) returned 3 instead of 1';
const acceptance = ['add(-1, 2) returns 1', 'keep positive numbers working'];
const additionalPaths = ['tests/test_calc.py'];
const files: LinkedRepair['files'] = [
  { ...plan.files[0], change: 'renamed', previousPath: 'old.py' },
];
const fixed = { ...plan, files };
const direct: InspectionView = { ...prepared, plan: fixed, canRepair: true, repairReason: null };
const found: InspectionView = {
  ...reported,
  plan: fixed,
  canRepair: true,
  repairReason: null,
  report: {
    ...reported.report!,
    conclusion: 'findings',
    checks: [{ id: 'test', outcome: 'failed', reason: 'incorrect result', evidenceRef: 'check' }],
    findings: [{ path: 'calc.py', line: 9, summary: failure, reproduction: 'Run addition' }],
  },
};
const origin = {
  projectId: 'p',
  sourceInspectionId: prepared.inspectionId,
  snapshotDigest: prepared.snapshotDigest,
  reportVersion: reported.reportVersion,
};
const linked: LinkedRepair = {
  ...origin,
  base: plan.base,
  source: plan.source,
  files,
  authors: plan.authors,
  additionalPaths,
  failure,
  repairDigest: 'e'.repeat(64),
};
const receipt: LinkedRepairReceipt = { projectId: 'p', taskId: 't-fix', duplicate: false };

function draft(): DraftViewData {
  const assessment = draftAssessment();
  return {
    ...assessment,
    startFacts: { ...assessment.startFacts, intent: 'repair' },
    repairReason: null,
    task: {
      id: receipt.taskId,
      projectId: 'p',
      goal,
      scope: 'Fix calculation',
      scopePaths: ['calc.py', 'old.py', ...additionalPaths],
      linkedRepair: { ...linked },
      acceptance,
      workspace: '',
      status: 'DRAFT',
      phase: 'PLAN',
      version: 1,
      specVersion: 1,
      authorization: { version: 0, source: 'draft', workspaces: [], actions: [] },
      activeRun: null,
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: 0,
      maxMs: 600000,
      phaseMs: 300000,
      maxAttempts: 3,
      repairRounds: 0,
      maxRepairs: 2,
      maxUnits: null,
      units: 0,
      error: null,
    },
    fieldSources: { goal: 'user', scope: 'user', acceptance: 'user' },
    modifiedFields: [],
    suggestions: [],
    openQuestion: null,
    openQuestions: [],
    inferredAnswer: null,
    assumptions: [],
    notes: [],
    decisions: [],
    rejectedAlternatives: [],
    importedDiscussion: null,
    importedDiscussions: [],
    coordinatorProgress: { status: 'idle', toolCalls: [] },
    developerPreference: null,
    startAvailability: {
      confirm: { available: true, reasons: [] },
      defaults: { available: true, reasons: [] },
    },
    messages: [],
    riskLevel: 'standard',
    invariants: [],
    acceptanceItems: [],
    interfaceSignatures: [],
    minReviewerIndependence: 'L2',
  };
}
function open(href: string, handlers: Partial<Service['handlers']> = {}) {
  history.replaceState(null, '', href);
  const service = installService({
    identity: () => local,
    inspection_sources: () => flags,
    inspection_get: ({ reportVersion }) => (reportVersion ? found : direct),
    inspection_repair_draft: () => receipt,
    draft_get: () => draft(),
    ...handlers,
  });
  renderApp();
  return (method: string) => service.calls.filter((c) => c.method === method).map((c) => c.params);
}
const button = (name: string) => screen.findByRole('button', { name });
const fill = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
function describeFix() {
  fill('修复目标', goal);
  fill('额外允许修改的文件（可选）', additionalPaths.join('\n'));
  fill('验收条件', acceptance.join('\n'));
}
afterEach(() => {
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

describe('42.6.3 new draft from a fixed snapshot', () => {
  it('keeps the old report read-only and confirms the whole repair separately under its own revision', async () => {
    const calls = open(inspectionRow.path, {
      tasks_draft_start: () => ({ taskId: receipt.taskId, accepted: true, duplicate: false }),
    });
    fireEvent.click(await button('帮我修好'));
    expect(screen.getByText(failure)).toBeVisible();
    expect(screen.getByText(/incorrect result/)).toBeVisible();
    expect(screen.getByText(plan.source.commit)).toBeVisible();
    expect(screen.getByText(plan.base.commit)).toBeVisible();
    expect(screen.getByText(plan.authors.evidenceRef!)).toBeVisible();
    expect(screen.getByRole('list', { name: '变更文件' })).toHaveTextContent('old.py → calc.py');
    expect(screen.queryByRole('textbox', { name: '原始失败说明' })).toBeNull();
    expect(await button('保存修复草稿')).toBeDisabled();
    describeFix();
    fireEvent.click(await button('保存修复草稿'));
    const start = await button('确认并启动修复');
    expect(start).toBeEnabled();
    expect(calls('inspection_repair_draft')).toEqual([
      {
        ...origin,
        version: found.version,
        goal,
        additionalPaths,
        acceptance,
        inputId: expect.any(String),
      },
    ]);
    expect(readConsolePage()).toEqual({ kind: 'draft', taskId: receipt.taskId, repair: origin });
    expect(calls('draft_get')[0]).toEqual({ projectId: 'p', taskId: receipt.taskId });
    expect(screen.getByText('带入的原改动')).toBeVisible();
    expect(screen.getByText('额外允许修改的文件')).toBeVisible();
    expect(screen.getByText('完整修改范围')).toBeVisible();
    fireEvent.click(await button('查看路径'));
    expect(screen.getByRole('dialog')).toHaveTextContent('old.py');
    expect(screen.getByRole('dialog')).toHaveTextContent('tests/test_calc.py');
    fireEvent.click(await button('知道了'));
    expect(
      screen.queryByRole('button', { name: /手工编辑|调整契约|按默认启动|丢弃草稿/ }),
    ).toBeNull();
    expect(screen.getByRole('link', { name: '返回原报告' })).toHaveAttribute(
      'href',
      inspectionRow.path,
    );
    for (const method of [
      'tasks_submit',
      'draft_edit',
      'inspection_start',
      'today_view_set',
      'tasks_draft_start',
    ])
      expect(calls(method)).toEqual([]);
    fireEvent.click(start);
    fireEvent.click(start);
    await screen.findByText(/已收到启动回执/);
    expect(calls('tasks_draft_start')).toEqual([
      {
        projectId: 'p',
        taskId: receipt.taskId,
        mode: 'confirm',
        expectedRevision: draft().revision,
        idempotencyKey: expect.any(String),
        intent: 'repair',
        repairDigest: linked.repairDigest,
      },
    ]);
  });

  it('accepts an explicit direct failure with no extra files, retries the identical request and opens the original check', async () => {
    const d = draft();
    d.task.scopePaths = ['calc.py', 'old.py'];
    d.task.linkedRepair = { ...linked, reportVersion: null, additionalPaths: [] };
    let attempts = 0;
    const calls = open(active, {
      draft_get: () => d,
      inspection_repair_draft: () => {
        if (!attempts++) throw httpError(503, 'unknown');
        return { ...receipt, duplicate: true };
      },
    });
    fireEvent.click(await button('提交已有失败证据'));
    fill('修复目标', goal);
    fill('验收条件', acceptance.join('\n'));
    expect(await button('保存修复草稿')).toBeDisabled();
    fill('原始失败说明', failure);
    fireEvent.click(await button('保存修复草稿'));
    const retry = await button('按原请求重试');
    expect(screen.getByRole('textbox', { name: '修复目标' })).toBeDisabled();
    fireEvent.click(retry);
    expect(await button('确认并启动修复')).toBeEnabled();
    const [first, second] = calls('inspection_repair_draft');
    expect(first).toEqual({
      ...origin,
      version: 1,
      reportVersion: null,
      inputId: expect.any(String),
      failure,
      goal,
      additionalPaths: [],
      acceptance,
    });
    expect(second).toEqual(first);
    fireEvent.click(screen.getByRole('link', { name: '返回原检查' }));
    await button('确认并开始检查');
    expect(calls('inspection_get')).toEqual(
      Array(2).fill({ projectId: 'p', inspectionId: prepared.inspectionId }),
    );
    expect(calls('inspection_start')).toEqual([]);
    expect(calls('tasks_draft_start')).toEqual([]);
  });

  it('returns to the precise old report by reading it again without marking it read', async () => {
    const calls = open(draftUrl);
    fireEvent.click(await screen.findByRole('link', { name: '返回原报告' }));
    await button('帮我修好');
    expect(calls('inspection_get')).toEqual([
      { projectId: 'p', inspectionId: found.inspectionId, reportVersion: found.reportVersion },
    ]);
    expect(calls('today_view_set')).toEqual([]);
    expect(calls('tasks_draft_start')).toEqual([]);
  });

  it('does not reveal the report after project permission is revoked', async () => {
    const calls = open(inspectionRow.path, {
      inspection_sources: () => {
        throw httpError(403, 'private details');
      },
    });
    expect(await screen.findByText(/当前会话无权/)).toBeVisible();
    expect(document.body).not.toHaveTextContent(/private details|calc\.py|帮我修好/);
    expect(calls('inspection_repair_draft')).toEqual([]);
  });

  it('keeps the same input ID until the user changes a rejected submission', async () => {
    const calls = open(inspectionRow.path, {
      inspection_repair_draft: () => {
        throw httpError(400, 'invalid');
      },
    });
    fireEvent.click(await button('帮我修好'));
    describeFix();
    for (let i = 0; i < 3; i++) {
      if (i === 2) fill('修复目标', 'Revised goal');
      fireEvent.click(await button('保存修复草稿'));
      expect(await screen.findByText(/无法保存，请核对/)).toBeVisible();
    }
    const [first, same, revised] = calls('inspection_repair_draft');
    expect(same).toEqual(first);
    expect(revised.inputId).not.toBe(first.inputId);
    expect(calls('tasks_draft_start')).toEqual([]);
  });

  it('rejects unsafe and imported paths and requires reselection after the server refuses the snapshot', async () => {
    const calls = open(inspectionRow.path, {
      inspection_repair_draft: () => {
        throw httpError(409, 'expired');
      },
    });
    fireEvent.click(await button('帮我修好'));
    describeFix();
    const save = await button('保存修复草稿');
    for (const p of [
      'old.py',
      'calc.py',
      '/abs',
      '../outside',
      'src/**',
      'a\na',
      'work/.git/config',
    ]) {
      fill('额外允许修改的文件（可选）', p);
      expect(save).toBeDisabled();
    }
    fill('额外允许修改的文件（可选）', 'new.py');
    fireEvent.click(save);
    expect(await screen.findByText(/来源、证据或权限已变化/)).toBeVisible();
    expect(save).toBeDisabled();
    expect(calls('inspection_repair_draft')).toHaveLength(1);
    expect(calls('draft_get')).toEqual([]);
    expect(calls('tasks_draft_start')).toEqual([]);
  });

  it.each([
    { canRepair: false },
    { repairReason: undefined },
    { repairReason: 'baseline_changed' },
    { freshness: 'changed' },
    { freshness: 'unknown' },
    { plan: { ...fixed, authors: { ...plan.authors, status: 'unknown' } } },
    { plan: { ...fixed, authors: { ...plan.authors, excludedFamilies: [] } } },
    { report: reported.report },
    { report: { ...reported.report!, conclusion: 'findings' } },
  ])('does not infer repair permission from a report or stale evidence %#', async (patch) => {
    const calls = open(inspectionRow.path, { inspection_get: () => ({ ...found, ...patch }) });
    expect(await screen.findByText('只读报告没有合并权限')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '刷新' })).toBeEnabled());
    expect(screen.queryByRole('button', { name: '帮我修好' })).toBeNull();
    expect(calls('inspection_repair_draft')).toEqual([]);
  });
  it.each([false, undefined])(
    'does not use the record alone when the project switch is %s',
    async (repairEnabled) => {
      const calls = open(active, { inspection_sources: () => ({ ...flags, repairEnabled }) });
      await waitFor(() =>
        expect(screen.getByRole('button', { name: '确认并开始检查' })).toBeEnabled(),
      );
      expect(screen.queryByRole('button', { name: '提交已有失败证据' })).toBeNull();
      expect(calls('inspection_repair_draft')).toEqual([]);
    },
  );
  it.each([
    { ...receipt, projectId: 'q' },
    { ...receipt, taskId: 'inspection:one' },
  ])('rejects a mismatched draft receipt %#', async (value) => {
    const calls = open(inspectionRow.path, { inspection_repair_draft: () => value });
    fireEvent.click(await button('帮我修好'));
    describeFix();
    fireEvent.click(await button('保存修复草稿'));
    await button('按原请求重试');
    expect(calls('draft_get')).toEqual([]);
    expect(calls('tasks_draft_start')).toEqual([]);
  });
});

describe('42.6.3 linked authorization on 07', () => {
  const refusals: [string, (d: DraftViewData) => void][] = [
    ['missing reason', (d: DraftViewData) => delete d.repairReason],
    ['source changed', (d: DraftViewData) => (d.repairReason = 'source_changed')],
    ['wrong intent', (d: DraftViewData) => (d.startFacts!.intent = 'complete')],
    ['different target', (d: DraftViewData) => (d.startFacts!.targetHead = 'b'.repeat(40))],
    ['missing link', (d: DraftViewData) => delete d.task.linkedRepair],
    [
      'selection masquerading as commits',
      (d) => (d.task.linkedRepair!.source = { ...plan.base, tree: plan.source.tree }),
    ],
    [
      'additional scope hides an imported file',
      (d) => (d.task.linkedRepair!.additionalPaths = ['calc.py', ...additionalPaths]),
    ],
    [
      'unknown author',
      (d: DraftViewData) =>
        (d.task.linkedRepair!.authors = { ...linked.authors, status: 'unknown' }),
    ],
    ['missing digest', (d: DraftViewData) => (d.task.linkedRepair!.repairDigest = '')],
    ['missing original failure', (d: DraftViewData) => (d.task.linkedRepair!.failure = '')],
    [
      'omitted rename endpoint',
      (d: DraftViewData) => (d.task.scopePaths = ['calc.py', ...additionalPaths]),
    ],
    ['scope extension', (d: DraftViewData) => d.task.scopePaths!.push('more.py')],
    ['ordinary gate blocked', (d: DraftViewData) => (d.readiness![0].blocks = ['confirm'])],
    ['missing preflight', (d: DraftViewData) => delete d.readiness],
  ];
  it.each(refusals)('refuses %s even with defaults enabled', async (_, patch) => {
    const d = draft();
    patch(d);
    const calls = open(draftUrl, { draft_get: () => d });
    const start = await button('确认并启动修复');
    expect(start).toBeDisabled();
    fireEvent.click(start);
    expect(screen.queryByRole('button', { name: /手工编辑|调整契约|按默认启动/ })).toBeNull();
    expect(calls('tasks_draft_start')).toEqual([]);
  });

  it('does not downgrade a pinned draft into a normal or unrelated task after reload', async () => {
    const d = draft();
    d.task.linkedRepair!.snapshotDigest = 'f'.repeat(64);
    const url = buildConsolePageUrl(
      { kind: 'draft', taskId: receipt.taskId, repair: origin },
      '',
      '/',
    );
    const calls = open(url, { draft_get: () => d });
    expect(await screen.findByText('草稿链接已失效')).toBeVisible();
    expect(screen.queryByRole('button', { name: /确认并启动/ })).toBeNull();
    expect(calls('tasks_draft_start')).toEqual([]);
    for (const query of [
      '?project=p&draft=t&repairFrom=inspection:one',
      url.slice(1) + '&snapshot=wrong',
      url.slice(1) + '&view=merge',
    ]) {
      expect(readConsolePage(query)).toEqual({ kind: 'home', invalidEntry: true });
    }
  });
  it('requires a local owner even on a plain draft URL', async () => {
    const calls = open(draftUrl, { identity: () => ({ ...local, role: 'coordinator' }) });
    expect(await screen.findByText(/请由项目所有者从本地指挥台/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '确认并启动修复' })).toBeNull();
    expect(document.body).not.toHaveTextContent(failure);
    expect(calls('tasks_draft_start')).toEqual([]);
  });

  it('does not retry a refused start when the service reports a drifted source', async () => {
    let changed = false;
    const calls = open(draftUrl, {
      draft_get: () => ({ ...draft(), repairReason: changed ? 'source_changed' : null }),
      tasks_draft_start: () => {
        changed = true;
        throw httpError(409, 'expired');
      },
    });
    fireEvent.click(await button('确认并启动修复'));
    expect(await screen.findByText(/当前不能修复/)).toBeVisible();
    expect(await button('确认并启动修复')).toBeDisabled();
    expect(calls('tasks_draft_start')).toHaveLength(1);
    expect(screen.getByRole('link', { name: '返回原报告' })).toHaveAttribute(
      'href',
      inspectionRow.path,
    );
  });

  it('reuses the same revision, digest and key after an uncertain explicit confirmation', async () => {
    let attempts = 0;
    const calls = open(draftUrl, {
      tasks_draft_start: () => {
        if (!attempts++) throw httpError(503, 'unknown');
        return { taskId: receipt.taskId, accepted: true, duplicate: true };
      },
    });
    fireEvent.click(await button('确认并启动修复'));
    const retry = await button('结果未知，按原请求重试');
    expect(await button('确认并启动修复')).toBeDisabled();
    fireEvent.click(retry);
    await screen.findByText(/已收到启动回执/);
    const starts = calls('tasks_draft_start');
    expect(starts).toHaveLength(2);
    expect(starts[1]).toEqual(starts[0]);
    expect(starts[1]).toMatchObject({
      intent: 'repair',
      mode: 'confirm',
      repairDigest: linked.repairDigest,
    });
  });
});
