import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildConsolePageUrl, readConsolePage } from './navigate';
import { mergeTodayPages } from './hooks/useTodayProjection';
import { todayFixture } from './today-fixture';
import { inspectionRow, reported } from './inspection-fixture';
import { reportFixture } from './report-fixture';
import {
  empty,
  FakeEventSource,
  httpError,
  installService,
  owner,
  project,
  renderApp,
  type Service,
} from './test-helpers';
import type { TodayCandidate, TodayNeed, TodayProjection } from './types';

const candidate = (p: TodayProjection) => p.sections.acceptance!.items[0] as TodayCandidate;
const row = candidate(todayFixture());
const { locator } = row;
const calls = (s: Service, method: string) =>
  s.calls.filter((c) => c.method === method).map((c) => c.params);
const secondProject = { ...project, id: 'q', name: 'Baton' };
function request(itemId: string, projectId = 'p'): TodayNeed {
  return {
    itemId,
    projectId,
    projectName: projectId,
    taskId: 'blocked',
    kind: 'waiting_input',
    createdAt: 10,
    requestId: itemId,
    link: '/?project=' + projectId + '&running=blocked',
    summary: '确认 ' + itemId,
    noticeSummary: itemId,
    view: {
      key: {
        kind: 'request',
        projectId,
        taskId: 'blocked',
        objectId: itemId,
        version: 'f'.repeat(64),
      },
      revision: 2,
      allowed: ['defer'],
      laterAt: null,
      savedAt: null,
      readAt: null,
    },
  };
}
function decisions(...requests: TodayNeed[]) {
  const p = todayFixture();
  p.counts = { ...p.counts, decisions: requests.length, decisionCards: 1 };
  p.sections.decisions = {
    items: [
      {
        key: 'blocked',
        taskId: 'blocked',
        kind: 'decision',
        projectId: 'p',
        requests,
        title: '核对范围',
        summary: '多个决定',
        updatedAt: 10,
        path: requests[0].link,
      },
    ],
    nextCursor: null,
  };
  return p;
}
function openProject(projection = todayFixture(), overrides: Partial<Service['handlers']> = {}) {
  const service = installService({
    today_get: () => ({ ...empty, projection }),
    needs_you_list: () => ({
      items: projection.sections.decisions?.items.flatMap((card) => card.requests),
      nextCursor: null,
    }),
    tasks_get: () => ({ task: { id: 'done', projectId: 'p', specVersion: 2, status: 'DONE' } }),
    task_report_get: () => ({
      taskId: 'done',
      l0: '已完成',
      l1: [],
      l2: [],
      deviations: [],
      summary: null,
      evidencePurged: false,
      expandedByDefault: false,
      ...reportFixture(locator),
    }),
    ...overrides,
  });
  renderApp();
  return service;
}

afterEach(() => {
  // The offline scenario must not pause the next test's progress refresh.
  onlineManager.setOnline(true);
  history.replaceState(null, '', '/');
  sessionStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('R39 original result links', () => {
  it('round trips only the bound version, keeping history and queue URLs independent', () => {
    const url = buildConsolePageUrl(
      { kind: 'report', taskId: 'done', locator },
      '?project=q&view=merge&entry=old',
      '/',
    );
    expect(url).toBe(
      '/?project=p&report=done&candidate=c1&specVersion=2&resultVersion=' +
        locator.resultVersion +
        '&reportVersion=' +
        locator.reportVersion,
    );
    const search = url.slice(1);
    expect(readConsolePage(search)).toEqual({ kind: 'report', taskId: 'done', locator });
    expect(buildConsolePageUrl({ kind: 'home' }, search, '/')).toBe('/?project=p');
    expect(readConsolePage('?project=p&report=done')).toEqual({ kind: 'report', taskId: 'done' });
    expect(readConsolePage(search.replace('&candidate=c1', ''))).toEqual({
      kind: 'report',
      taskId: 'done',
      locator: { ...locator, candidateId: null },
    });
    const queue = { kind: 'merge', entry: 'queue-1', originTaskId: 'done' } as const;
    expect(readConsolePage(buildConsolePageUrl(queue, search, '/').slice(1))).toEqual(queue);
    for (const [key, value] of new URLSearchParams(search)) {
      expect(readConsolePage(search + '&' + key + '=' + value)).toEqual({
        kind: 'home',
        invalidReport: true,
      });
    }
    for (const invalid of [
      search + '&task=next',
      search.replace('specVersion=2', 'specVersion=2.0'),
      search.replace('project=p&', ''),
      search.replace('candidate=c1', 'candidate='),
      search.slice(0, -1),
    ])
      expect(readConsolePage(invalid)).toEqual({ kind: 'home', invalidReport: true });
  });
  it.each([row.path + '&report=next', row.path.replace('project=p', 'project=q')])(
    'rejects %s before reading the task',
    async (url) => {
      history.replaceState(null, '', url);
      const service = openProject();
      expect(await screen.findByText(/结果链接已失效/)).toBeVisible();
      expect(calls(service, 'task_report_get')).toEqual([]);
      expect(calls(service, 'today_get')).toEqual([]);
    },
  );
  it('opens the bound candidate from Today without a view mutation or a delivery decision', async () => {
    const service = openProject();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '验收' }));
    expect(await screen.findByRole('button', { name: '加入合并队列' })).toBeEnabled();
    expect(location.search).toBe(row.path.slice(1));
    expect(calls(service, 'task_report_get')).toEqual([locator]);
    await user.click(screen.getByRole('button', { name: '返回今天' }));
    expect(await screen.findByText(row.title)).toBeVisible();
    for (const method of ['today_view_set', 'merge_enqueue', 'task_rework'])
      expect(calls(service, method)).toEqual([]);
  });
  it('refuses a replacement on the first read, even for the same candidate after withdrawal', async () => {
    history.replaceState(null, '', row.path);
    const service = openProject(todayFixture(), {
      task_report_get: () => ({
        taskId: 'done',
        ...reportFixture({ ...locator, resultVersion: 'd'.repeat(64) }),
      }),
    });
    expect(await screen.findByText(/报告已过期/)).toBeVisible();
    expect(calls(service, 'task_report_get')).toEqual([locator]);
    expect(screen.queryByRole('button', { name: '加入合并队列' })).toBeNull();
  });
});

describe('R39 Today snapshots and counts', () => {
  it('deduplicates objects across sections without swallowing another request on a repeated card', () => {
    const first = decisions(request('r1'));
    const next = decisions(request('r1'), request('r2'));
    first.sections.saved = first.sections.acceptance;
    const merged = mergeTodayPages(first, next, 'decisions');
    expect(merged.sections.decisions?.items[0].requests.map((r) => r.itemId)).toEqual(['r1', 'r2']);
    expect(merged.sections.saved?.items).toEqual([]);
    expect(() => mergeTodayPages(first, { ...next, snapshotId: 'later' }, 'decisions')).toThrow();
    expect(() => mergeTodayPages(first, { ...next, projectId: 'other' }, 'decisions')).toThrow();
    const mixed = todayFixture();
    candidate(mixed).locator.projectId = 'q';
    expect(() => mergeTodayPages(mixed)).toThrow();
  });
  it('uses first-page account totals, distinct project requests and filtered project counts', async () => {
    const p = decisions(request('r1'), request('r2'));
    const q = todayFixture('q');
    q.counts.decisions = 1;
    q.counts.decisionCards = 1;
    const a = request('r1'),
      b = request('r2'),
      c = request('r1', 'q');
    const today = {
      scope: 'account',
      decisions: 3,
      acceptance: 2,
      projects: [p, q].map(({ counts, snapshotId, projectId }) => ({
        counts,
        snapshotId,
        projectId,
      })),
    };
    const service = openProject(p, {
      identity: () => ({ ...owner, projects: ['*'] }),
      projects_list: () => [project, secondProject],
      today_get: ({ projectId }) => ({ ...empty, projection: projectId === 'q' ? q : p }),
      needs_you_list: ({ cursor }) =>
        cursor ? { items: [a, b, c], nextCursor: null } : { today, items: [a], nextCursor: 'more' },
    });
    const user = userEvent.setup();
    const bell = await screen.findByRole('button', { name: '需要你决定，3 项，等你验收，2 项' });
    expect(screen.getByText('2 条请求')).toBeVisible();
    expect(calls(service, 'today_get')).toEqual([{ projectId: 'p' }]);
    await user.click(bell);
    const panel = within(screen.getByRole('dialog', { name: '通知' }));
    expect(await panel.findByText(/候选版本 q/)).toBeVisible();
    expect(panel.getAllByRole('link')).toHaveLength(3);
    expect(calls(service, 'today_get')).toContainEqual({ projectId: 'q', section: 'acceptance' });
    await user.selectOptions(panel.getByRole('combobox'), 'p');
    expect(panel.getByRole('heading', { name: '需要你决定 2' })).toBeVisible();
    expect(panel.getByRole('heading', { name: '等你验收 1' })).toBeVisible();
    expect(panel.getAllByRole('link')).toHaveLength(2);
    expect(panel.queryByText(/候选版本 q/)).toBeNull();
    await user.click(panel.getByRole('button', { name: /候选版本 p/ }));
    await waitFor(() => expect(calls(service, 'task_report_get')).toEqual([locator]));
    expect(calls(service, 'today_view_set')).toEqual([]);
  });
  it('drops a foreign read that finishes after authorization shrinks', async () => {
    const p = todayFixture(),
      q = todayFixture('q');
    let all = true;
    let finish!: (value: unknown) => void;
    const service = openProject(p, {
      identity: () => ({ ...owner, projects: all ? ['*'] : ['p'] }),
      projects_list: () => [project, secondProject],
      today_get: ({ projectId }) =>
        projectId === 'q'
          ? new Promise((resolve) => {
              finish = resolve;
            })
          : { ...empty, projection: p },
      needs_you_list: () => ({
        items: [],
        nextCursor: null,
        today: { scope: 'account', projects: [p, q], decisions: 0, acceptance: 2 },
      }),
    });
    await userEvent.setup().click(await screen.findByRole('button', { name: /等你验收，2 项/ }));
    await waitFor(() => expect(finish).toBeDefined());
    all = false;
    await act(async () => FakeEventSource.live[0].emit(31));
    await waitFor(() =>
      expect(calls(service, 'needs_you_list')).toContainEqual({ projectId: 'p', limit: 500 }),
    );
    await act(async () => finish({ ...empty, projection: q }));
    await userEvent.setup().click(await screen.findByRole('button', { name: /等你验收，1 项/ }));
    expect(screen.queryByText(/候选版本 q/)).toBeNull();
    expect(screen.queryByLabelText('筛选通知项目')).toBeNull();
  });
  it('discards an expired cursor, re-reads the first page and keeps the event cursor independent', async () => {
    const p = todayFixture();
    p.sections.acceptance!.nextCursor = 'page-2';
    let moved = false;
    const service = openProject(p, {
      today_get: ({ cursor }) => {
        if (cursor) {
          moved = true;
          throw httpError(409, 'snapshot changed');
        }
        const next = todayFixture();
        next.snapshotId = 'new';
        candidate(next).title = '新的候选';
        return { ...empty, projection: moved ? next : p };
      },
    });
    sessionStorage.setItem('cursor:owner:p', '64');
    await userEvent.setup().click(await screen.findByRole('button', { name: '加载更多' }));
    expect(await screen.findByText('新的候选')).toBeVisible();
    expect(calls(service, 'today_get')).toEqual([
      { projectId: 'p' },
      { projectId: 'p', section: 'acceptance', cursor: 'page-2' },
      { projectId: 'p' },
    ]);
    expect(screen.queryByText(row.title)).toBeNull();
    expect(sessionStorage.getItem('cursor:owner:p')).toBe('64');
  });
  it('refreshes an ongoing review correction even without a new task event', async () => {
    const current = todayFixture();
    current.counts.processing = 1;
    current.sections.processing = {
      items: [
        {
          key: 'active',
          taskId: 'active',
          projectId: 'p',
          kind: 'processing',
          title: '调整任务汇报',
          phase: 'REVIEW',
          status: 'RUNNING',
          summary: '正在独立审查改动',
          updatedAt: 1,
          path: '/?running=active',
          stopPending: false,
          canCancel: true,
          mergeEntryId: null,
        },
      ],
      nextCursor: null,
    };
    const service = openProject(current);
    expect(await screen.findByText('正在独立审查改动')).toBeVisible();
    const next = structuredClone(current);
    next.snapshotId = 'correcting';
    next.sections.processing!.items[0].summary = '缺少红线检查项，正在补充审查报告（第 1 次）';
    service.handlers.today_get = () => ({ ...empty, projection: next });
    expect(await screen.findByText(/缺少红线检查项/, {}, { timeout: 8000 })).toBeVisible();
    expect(screen.queryByText('正在独立审查改动')).toBeNull();
    expect(calls(service, 'task_review_retry')).toHaveLength(0);
  }, 10000);

  it('ignores a delayed page after an event and suppresses both counts offline', async () => {
    const p = todayFixture();
    p.sections.acceptance!.nextCursor = 'page-2';
    let finish!: (value: unknown) => void;
    const service = openProject(p, {
      today_get: ({ cursor }) =>
        cursor
          ? new Promise((resolve) => {
              finish = resolve;
            })
          : { ...empty, projection: p },
    });
    await userEvent.setup().click(await screen.findByRole('button', { name: '加载更多' }));
    const fresh = todayFixture();
    fresh.snapshotId = 'new';
    candidate(fresh).title = '替代版本';
    service.handlers.today_get = () => ({ ...empty, projection: fresh });
    await act(async () => FakeEventSource.live[0].emit(71));
    expect(await screen.findByText('替代版本')).toBeVisible();
    await act(async () => finish({ ...empty, projection: todayFixture() }));
    expect(screen.queryByText(row.title)).toBeNull();
    act(() => window.dispatchEvent(new Event('offline')));
    expect(screen.queryByText('替代版本')).toBeNull();
    expect(screen.getByRole('button', { name: /等你验收的数量未知/ })).toBeVisible();
    expect(screen.queryByText('没有需要你决定的事')).toBeNull();
  });
});

describe('R39 explicit personal actions', () => {
  it('sends one scoped action per click, then restores the saved version from history', async () => {
    const p = todayFixture();
    const saved = todayFixture();
    const result = candidate(saved);
    Object.assign(result.view!, { savedAt: 1, revision: 1, allowed: ['restore'] });
    saved.snapshotId = 'saved';
    saved.sections.saved = saved.sections.acceptance;
    saved.sections.acceptance = { items: [], nextCursor: null };
    saved.counts.acceptance = 0;
    saved.counts.saved = 1;
    let current = p;
    const service = openProject(p, {
      today_get: () => ({ ...empty, projection: current }),
      today_view_set: ({ action }) => {
        current = action === 'save' ? saved : p;
        return { applied: true, duplicate: false, revision: action === 'save' ? 1 : 2 };
      },
      tasks_list: () => ({ rows: [], nextCursor: null }),
    });
    const user = userEvent.setup();
    const button = await screen.findByRole('button', { name: '暂存到历史' });
    fireEvent.click(button);
    fireEvent.click(button);
    const historyLink = await screen.findByRole('link', { name: /暂存和已阅 1/ });
    expect(calls(service, 'today_view_set')).toEqual([
      { key: row.view!.key, expectedRevision: 0, action: 'save' },
    ]);
    await user.click(historyLink);
    await user.click(await screen.findByRole('button', { name: '恢复待验收' }));
    await waitFor(() => expect(screen.queryByText('恢复待验收')).toBeNull());
    expect(calls(service, 'today_view_set')[1]).toEqual({
      key: row.view!.key,
      expectedRevision: 1,
      action: 'restore',
    });
    expect(calls(service, 'merge_enqueue')).toEqual([]);
  });
  it('rejects missing view permission and removes stale actions on a denied refresh', async () => {
    const p = todayFixture();
    candidate(p).view!.allowed = [];
    const service = openProject(p);
    expect(await screen.findByText(row.title)).toBeVisible();
    expect(screen.queryByText('暂存到历史')).toBeNull();
    service.handlers.today_get = () => {
      throw httpError(403, '无权访问此项目');
    };
    await act(async () => FakeEventSource.live[0].emit(2));
    expect(await screen.findByText('无权访问此项目')).toBeVisible();
    expect(screen.queryByText(row.title)).toBeNull();
    expect(calls(service, 'today_view_set')).toEqual([]);
  });
});

it('keeps the current Today layout and focused composer while the first snapshot loads', async () => {
  let release!: () => void;
  const pending = new Promise<void>((done) => {
    release = done;
  });
  openProject(todayFixture(), {
    today_get: async () => {
      await pending;
      return { ...empty, projection: todayFixture() };
    },
  });
  const input = await screen.findByRole('textbox', { name: '用一句话描述目标' });
  expect(screen.queryByRole('heading', { name: /今天交给 Baton 什么/ })).toBeNull();
  expect(screen.queryByRole('heading', { name: '进行中' })).toBeNull();
  expect(screen.getByRole('heading', { name: '今天想完成什么？' })).toBeVisible();
  expect(screen.getByText('正在加载今天的事项…')).toBeInTheDocument();
  expect(screen.queryByText('没有需要你决定的事')).toBeNull();
  expect(screen.queryByText('当前待办和验收数量未知。')).toBeNull();
  await userEvent.setup().type(input, '继续写');
  await act(async () => release());
  expect(await screen.findByText(row.title)).toBeVisible();
  expect(screen.queryByText('正在加载今天的事项…')).toBeNull();
  expect(input).toHaveFocus();
  expect(input).toHaveValue('继续写');
});

it('keeps the structured skeleton until both today_get and needs_you_list complete without flashing checking text', async () => {
  let releaseNeeds!: () => void;
  const pendingNeeds = new Promise<void>((done) => {
    releaseNeeds = done;
  });
  openProject(todayFixture(), {
    needs_you_list: async () => {
      await pendingNeeds;
      return { items: [], nextCursor: null };
    },
  });
  await screen.findByRole('textbox', { name: '用一句话描述目标' });
  expect(screen.getByText('正在加载今天的事项…')).toBeInTheDocument();
  expect(screen.queryByText('正在核对最新事项…')).toBeNull();
  expect(screen.queryByText(row.title)).toBeNull();
  await act(async () => releaseNeeds());
  expect(await screen.findByText(row.title)).toBeVisible();
  expect(screen.queryByText('正在加载今天的事项…')).toBeNull();
});

it('keeps a failed initial read distinct from a legacy response and an empty project', async () => {
  openProject(todayFixture(), {
    today_get: () => {
      throw httpError(500, '无法获取首页快照');
    },
  });
  expect(await screen.findByText('无法获取首页快照')).toBeVisible();
  expect(screen.getByRole('heading', { name: '今天想完成什么？' })).toBeVisible();
  expect(screen.getByText('当前待办和验收数量未知。')).toBeVisible();
  expect(screen.queryByText('正在加载今天的事项…')).toBeNull();
  expect(screen.queryByRole('heading', { name: '进行中' })).toBeNull();
  expect(screen.queryByText('没有需要你决定的事')).toBeNull();
});

it('uses the legacy Today layout only after receiving a snapshot without sections', async () => {
  let release!: () => void;
  const pending = new Promise<void>((done) => {
    release = done;
  });
  openProject(todayFixture(), {
    today_get: async () => {
      await pending;
      return empty;
    },
  });
  await screen.findByRole('textbox', { name: '用一句话描述目标' });
  expect(screen.queryByRole('heading', { name: '进行中' })).toBeNull();
  await act(async () => release());
  expect(await screen.findByRole('heading', { name: '进行中' })).toBeVisible();
  expect(screen.getByRole('heading', { name: /今天交给 Baton 什么/ })).toBeVisible();
  expect(screen.queryByText('正在加载今天的事项…')).toBeNull();
});

it('retires a still-pending first read when a newer event arrives', async () => {
  let finish!: (value: unknown) => void;
  const fresh = todayFixture();
  candidate(fresh).title = '事件后的结果';
  let reads = 0;
  openProject(todayFixture(), {
    today_get: () =>
      ++reads === 1
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : { ...empty, projection: fresh },
  });
  await waitFor(() => expect(finish).toBeDefined());
  await act(async () => FakeEventSource.live[0].emit(101));
  expect(await screen.findByText('事件后的结果')).toBeVisible();
  await act(async () => finish({ ...empty, projection: todayFixture() }));
  expect(screen.queryByText(row.title)).toBeNull();
});

it('reconciles contradictory account totals without announcing a false zero', async () => {
  const p = todayFixture();
  const service = openProject(p, {
    identity: () => ({ ...owner, projects: ['*'] }),
    needs_you_list: () => ({
      items: [],
      nextCursor: null,
      today: {
        scope: 'account',
        decisions: 0,
        acceptance: 0,
        projects: [{ projectId: 'p', snapshotId: 'older', counts: { ...p.counts, acceptance: 0 } }],
      },
    }),
  });
  await waitFor(() => expect(calls(service, 'needs_you_list')).toHaveLength(2));
  await userEvent.setup().click(screen.getByRole('button', { name: /等你验收的数量未知/ }));
  const panel = within(screen.getByRole('dialog', { name: '通知' }));
  expect(panel.queryByText('没有待处理的通知。')).toBeNull();
  expect(panel.queryByRole('heading', { name: '等你验收 0' })).toBeNull();
  expect(panel.getByText(/候选版本 p/)).toBeVisible();
});

it('finds an inspection beyond the first saved page, only marks unread on explicit request', async () => {
  const p = todayFixture();
  p.counts.saved = 2;
  p.sections.saved!.nextCursor = 'second';
  const { key } = inspectionRow.view;
  const inspection = {
    ...inspectionRow,
    view: { key, allowed: ['mark_unread'], revision: 3, readAt: 5, savedAt: null, laterAt: null },
  };
  history.replaceState(null, '', inspection.path);
  const service = openProject(p, {
    identity: () => ({ ...owner, channelClass: 'local' }),
    inspection_get: () => reported,
    today_get: ({ cursor }) => ({
      ...empty,
      projection: cursor
        ? {
            ...p,
            sections: {
              saved: { items: [inspection], nextCursor: null },
            },
          }
        : p,
    }),
    today_view_set: () => ({ applied: true, revision: 4, duplicate: false }),
  });
  expect(await screen.findByText('只读报告没有合并权限')).toBeVisible();
  const unread = await screen.findByRole('button', { name: '标为未读' });
  expect(calls(service, 'inspection_get')).toEqual([
    {
      projectId: 'p',
      inspectionId: inspection.inspectionId,
      reportVersion: inspection.reportVersion,
    },
  ]);
  expect(calls(service, 'today_get')).toContainEqual({
    projectId: 'p',
    section: 'saved',
    cursor: 'second',
  });
  expect(calls(service, 'task_report_get')).toEqual([]);
  expect(calls(service, 'today_view_set')).toEqual([]);
  expect(screen.queryByRole('button', { name: '加入合并队列' })).toBeNull();
  await userEvent.setup().click(unread);
  expect(calls(service, 'today_view_set')).toEqual([
    { key, action: 'mark_unread', expectedRevision: 3 },
  ]);
});

it('uses the selected project snapshot when the account page predates a new review', async () => {
  const p = todayFixture(),
    q = todayFixture('q');
  const service = openProject(p, {
    identity: () => ({ ...owner, projects: ['*'] }),
    projects_list: () => [project, secondProject],
    today_get: ({ projectId }) => ({ ...empty, projection: projectId === 'p' ? p : q }),
    needs_you_list: () => ({
      items: [],
      nextCursor: null,
      today: {
        scope: 'account',
        decisions: 0,
        acceptance: 1,
        projects: [
          p,
          { projectId: 'q', snapshotId: 'prior', counts: { ...q.counts, acceptance: 0 } },
        ],
      },
    }),
  });
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /等你验收，1 项/ }));
  const panel = within(screen.getByRole('dialog', { name: '通知' }));
  await user.selectOptions(panel.getByRole('combobox'), 'q');
  expect(await panel.findByText(/候选版本 q/)).toBeVisible();
  expect(panel.getByRole('heading', { name: '等你验收 1' })).toBeVisible();
  expect(calls(service, 'today_get')).toContainEqual({ projectId: 'q', section: 'acceptance' });
  expect(calls(service, 'today_view_set')).toEqual([]);
});

it('does not retry a timed out save before the authoritative read finishes', async () => {
  const p = todayFixture();
  let finish!: (value: unknown) => void;
  const service = openProject(p, {
    today_view_set: () => new Promise(() => {}),
  });
  const save = await screen.findByRole('button', { name: '暂存到历史' });
  await waitFor(() => expect(save).toBeEnabled());
  service.handlers.today_get = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  vi.useFakeTimers();
  fireEvent.click(save);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(calls(service, 'today_get')).toHaveLength(2);
  expect(save).toBeDisabled();
  fireEvent.click(save);
  expect(calls(service, 'today_view_set')).toHaveLength(1);
  expect(screen.getByText(row.title)).toBeVisible();
  await act(async () => finish({ ...empty, projection: p }));
  vi.useRealTimers();
  await waitFor(() => expect(save).toBeEnabled());
});
