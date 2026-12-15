import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { AllTasksView } from './components/AllTasksView';
import { Hero } from './components/Hero';
import { ImportDiscussionDialog } from './components/ImportDiscussionDialog';
import { SavedResults, TodaySections } from './components/TodaySections';
import { TodayViewActions } from './components/TodayViewActions';
import { ACTION_TIMEOUT_MS } from './hooks/useAction';
import { httpError, installService, renderWithQuery } from './test-helpers';
import { todayFixture } from './today-fixture';
import type { TodayNeed, TodayViewControl } from './types';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const row = { projectId: 'p', updatedAt: 10, path: '/?project=p', summary: '' };
const view = { revision: 3, laterAt: null, readAt: null, savedAt: null };
function request(itemId: string): TodayNeed {
  return {
    projectId: 'p',
    projectName: '示例',
    taskId: 'blocked',
    itemId,
    kind: 'waiting_input',
    requestId: itemId,
    createdAt: 10,
    link: '/?project=p&running=blocked',
    summary: '请确认范围',
    noticeSummary: '请确认范围',
    view: {
      ...view,
      allowed: ['defer'],
      key: {
        projectId: 'p',
        taskId: 'blocked',
        kind: 'request',
        objectId: itemId,
        version: 'f'.repeat(64),
      },
    },
  };
}
function props() {
  return {
    projection: todayFixture(),
    onResult: vi.fn(),
    onNeed: vi.fn(),
    onMore: vi.fn(),
    onDraft: vi.fn(),
    onProcessing: vi.fn(),
    onHistory: vi.fn(),
    onImport: vi.fn(),
    renderView: (control: TodayViewControl) => (
      <TodayViewActions control={control} disabled={false} />
    ),
  };
}

it('animates only running tasks until a stop is pending', () => {
  const p = props();
  const active = {
    ...row,
    key: 'active',
    taskId: 'active',
    kind: 'processing',
    title: '实现导出',
    phase: 'IMPLEMENT',
    status: 'RUNNING',
    stopPending: false,
    canCancel: true,
    mergeEntryId: null,
  } as const;
  p.projection.counts.processing = 3;
  p.projection.sections.processing = {
    items: [
      active,
      { ...active, key: 'waiting', taskId: 'waiting', title: '等待导出', status: 'QUEUED' },
      { ...active, key: 'stopping', taskId: 'stopping', title: '停止导出', stopPending: true },
    ],
    nextCursor: null,
  };
  renderWithQuery(<TodaySections {...p} />);
  const icon = (title: string) => screen.getByText(title).closest('li')?.querySelector('svg');
  expect(icon('实现导出')).toHaveClass('processing');
  expect(icon('等待导出')).not.toHaveClass('processing');
  expect(icon('停止导出')).not.toHaveClass('processing');
});

it('counts requests, groups them once, and keeps each original link and defer action', async () => {
  const user = userEvent.setup();
  const service = installService({
    today_view_set: () => ({ applied: true, duplicate: false, revision: 4 }),
  });
  const p = props();
  const { counts, sections } = p.projection;
  Object.assign(counts, { decisions: 2, decisionCards: 1, drafts: 1, processing: 1 });
  const requests = [request('r1'), request('r2')];
  sections.decisions = {
    items: [
      {
        ...row,
        key: 'blocked',
        taskId: 'blocked',
        kind: 'decision',
        title: '核对导出范围',
        requests,
      },
    ],
    nextCursor: null,
  };
  sections.drafts = {
    items: [{ ...row, key: 'draft', taskId: 'draft', kind: 'draft', title: '草拟导出方案' }],
    nextCursor: null,
  };
  sections.processing = {
    items: [
      {
        ...row,
        key: 'active',
        taskId: 'active',
        kind: 'processing',
        title: '停止导出',
        phase: 'VERIFY',
        status: 'RUNNING',
        stopPending: true,
        canCancel: false,
        mergeEntryId: null,
      },
    ],
    nextCursor: null,
  };
  renderWithQuery(<TodaySections {...p} />);
  expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
    '继续草稿1',
    '需要你决定2',
    '等你验收1',
    '正在处理1',
  ]);
  const decisions = within(screen.getByRole('region', { name: /需要你决定/ }));
  expect(decisions.getAllByRole('listitem')).toHaveLength(1);
  expect(decisions.getByText('2 条请求')).toBeVisible();
  const links = decisions.getAllByRole('link', { name: '处理' });
  await user.click(links[1]);
  expect(p.onNeed).toHaveBeenCalledWith(requests[1], expect.stringContaining('requestId=r2'));
  expect(service.calls).toEqual([]);
  await user.click(decisions.getAllByRole('button', { name: '稍后' })[1]);
  await waitFor(() =>
    expect(service.calls).toEqual([
      {
        method: 'today_view_set',
        params: { key: requests[1].view.key, expectedRevision: 3, action: 'defer' },
      },
    ]),
  );
  expect(decisions.getAllByRole('link', { name: '处理' })).toHaveLength(2);
  await user.click(screen.getByRole('button', { name: '继续' }));
  expect(p.onDraft).toHaveBeenCalledWith(sections.drafts.items[0]);
  await user.click(screen.getByRole('button', { name: '等待停写' }));
  expect(p.onProcessing).toHaveBeenCalledWith(sections.processing.items[0]);
  expect(screen.queryByText('已停止')).toBeNull();
});

it('shows a stale reason and a separate read-only report without consuming either on open', async () => {
  const user = userEvent.setup();
  const service = installService();
  const p = props();
  const acceptance = p.projection.sections.acceptance!;
  const candidate = acceptance.items[0];
  if (candidate.kind !== 'candidate') throw Error('Missing fixture candidate');
  candidate.invalidReason = '目标分支已前进';
  acceptance.items.push({
    ...row,
    kind: 'inspection',
    key: 'scan',
    taskId: null,
    title: '检查已有改动',
    inspectionId: 'scan',
    reportVersion: 'd'.repeat(64),
    view: {
      ...view,
      key: {
        projectId: 'p',
        taskId: null,
        kind: 'inspection',
        objectId: 'scan',
        version: 'd'.repeat(64),
      },
      allowed: ['mark_read'],
    },
  });
  p.projection.counts.acceptance = 2;
  p.projection.counts.inspections = 1;
  renderWithQuery(<TodaySections {...p} />);
  const [stale, report] = screen.getAllByRole('listitem');
  expect(stale).toHaveTextContent('目标分支已前进');
  expect(report).toHaveTextContent('检查报告 · 只读');
  expect(within(report).getByRole('button', { name: '标为已阅' })).toBeEnabled();
  expect(within(report).queryByText('验收')).toBeNull();
  await user.click(within(stale).getByRole('button', { name: '查看' }));
  await user.click(within(report).getByRole('button', { name: '查看' }));
  expect(p.onResult.mock.calls).toEqual([[candidate], [acceptance.items[1]]]);
  expect(service.calls).toEqual([]);
});

it('restores only the saved result version and loads subsequent history pages separately', async () => {
  const user = userEvent.setup();
  const service = installService({
    today_view_set: () => ({ applied: true, duplicate: false, revision: 4 }),
  });
  const p = props();
  const item = p.projection.sections.acceptance!.items[0];
  if (item.kind !== 'candidate') throw Error('Missing fixture candidate');
  item.view = {
    ...view,
    savedAt: 12,
    allowed: ['restore'],
    key: {
      projectId: 'p',
      taskId: item.taskId,
      kind: 'candidate',
      objectId: 'c1',
      version: item.locator.resultVersion,
    },
  };
  p.projection.sections.saved = { items: [item], nextCursor: 'next' };
  p.projection.counts.saved = 2;
  p.projection.sections.acceptance = { items: [], nextCursor: null };
  p.projection.counts.acceptance = 0;
  renderWithQuery(<SavedResults {...p} />);
  await user.click(screen.getByRole('button', { name: '加载更多' }));
  expect(p.onMore).toHaveBeenCalledWith('saved');
  await user.click(screen.getByRole('button', { name: '恢复待验收' }));
  await waitFor(() =>
    expect(service.calls).toEqual([
      {
        method: 'today_view_set',
        params: { key: item.view!.key, expectedRevision: 3, action: 'restore' },
      },
    ]),
  );
});

it.each([401, 403])(
  'drops history, saved actions and the next cursor after a %s',
  async (status) => {
    const user = userEvent.setup();
    const onAccessDenied = vi.fn();
    installService({
      tasks_list: ({ cursor }) => {
        if (cursor) throw httpError(status, '权限已变更');
        return {
          rows: [{ taskId: 'old', title: '受限历史任务', status: 'DONE', localDate: '2026-12-12' }],
          nextCursor: 'next',
        };
      },
    });
    renderWithQuery(
      <AllTasksView
        projectId="p"
        onAccessDenied={onAccessDenied}
        savedResults={<div>暂存结果</div>}
        onOpenDraft={vi.fn()}
        onOpenReport={vi.fn()}
        onOpenRunning={vi.fn()}
      />,
    );
    expect(await screen.findByText('受限历史任务')).toBeVisible();
    expect(screen.getByText('暂存结果')).toBeVisible();
    await user.click(screen.getByRole('button', { name: '加载更早的任务' }));
    expect(await screen.findByText('权限已变更')).toBeVisible();
    expect(onAccessDenied).toHaveBeenCalledOnce();
    expect(screen.queryByText('受限历史任务')).toBeNull();
    expect(screen.queryByText('暂存结果')).toBeNull();
    expect(screen.queryByText('加载更早的任务')).toBeNull();
    expect(screen.queryByText('没有符合条件的任务。')).toBeNull();
  },
);

it('offers a first action only on a confirmed empty snapshot and keeps the goal on disconnect', async () => {
  const user = userEvent.setup();
  const p = props();
  p.projection.sections.acceptance = { items: [], nextCursor: null };
  p.projection.counts.acceptance = 0;
  const onAsk = vi.fn();
  function home(disabled: boolean) {
    return (
      <>
        <Hero
          projected
          empty
          canAsk
          goal="写一份使用说明"
          mood="idle"
          greeting=""
          busy={false}
          onGoal={vi.fn()}
          onAsk={onAsk}
          onManual={vi.fn()}
          disabled={disabled}
        />
        <TodaySections {...p} disabled={disabled} />
      </>
    );
  }
  const page = render(home(true));
  expect(screen.queryByText('没有需要你决定的事')).toBeNull();
  expect(screen.getByRole('button', { name: '交给 Baton' })).toBeDisabled();
  expect(screen.getByRole('textbox')).toHaveValue('写一份使用说明');
  page.rerender(home(false));
  expect(screen.getByText('没有需要你决定的事')).toBeVisible();
  await user.click(screen.getByRole('button', { name: '从讨论创建草稿' }));
  expect(p.onImport).toHaveBeenCalledOnce();
  expect(onAsk).not.toHaveBeenCalled();
});

it('keeps the pasted notes when viewing the MCP example and imports only on confirmation', async () => {
  const service = installService({ draft_import: () => ({ taskId: 'imported' }) });
  const user = userEvent.setup();
  const onImported = vi.fn();
  render(
    <ImportDiscussionDialog
      projected
      open
      projectId="p"
      onClose={vi.fn()}
      onImported={onImported}
    />,
  );
  await user.type(screen.getByLabelText('粘贴讨论摘要'), '补齐导出测试');
  await user.click(screen.getByRole('button', { name: '查看 MCP 示例' }));
  expect(screen.getByText(/请调用 baton_propose_task/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: '返回粘贴' }));
  expect(screen.getByLabelText('粘贴讨论摘要')).toHaveValue('补齐导出测试');
  expect(service.calls).toEqual([]);
  await user.click(screen.getByRole('button', { name: '整理为草稿' }));
  await waitFor(() => expect(onImported).toHaveBeenCalledWith('imported'));
  expect(service.calls).toEqual([
    { method: 'draft_import', params: { projectId: 'p', content: '补齐导出测试', kind: 'paste' } },
  ]);
});

it('refreshes after an import timeout and ignores a late receipt without resending', async () => {
  vi.useFakeTimers();
  let respond!: (receipt: { taskId: string }) => void;
  const late = new Promise<{ taskId: string }>((resolve) => {
    respond = resolve;
  });
  const service = installService({ draft_import: () => late });
  const onUncertain = vi.fn();
  const onImported = vi.fn();
  render(
    <ImportDiscussionDialog
      projected
      open
      projectId="p"
      onClose={vi.fn()}
      onImported={onImported}
      onUncertain={onUncertain}
    />,
  );
  fireEvent.change(screen.getByLabelText('粘贴讨论摘要'), { target: { value: '补齐导出测试' } });
  fireEvent.click(screen.getByRole('button', { name: '整理为草稿' }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ACTION_TIMEOUT_MS);
  });
  expect(onUncertain).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: '整理为草稿' })).toBeDisabled();
  expect(screen.getByText(/导入结果未知/)).toBeVisible();
  await act(async () => {
    respond({ taskId: 'late' });
  });
  expect(service.calls).toHaveLength(1);
  expect(onImported).not.toHaveBeenCalled();
});
