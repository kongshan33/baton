import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AllTasksView,
  STATUS_FILTERS,
  type TaskListRow,
  type TasksListResponse,
} from './components/AllTasksView';
import { installService, renderApp } from './test-helpers';

afterEach(() => {
  vi.unstubAllGlobals();
});

function row(overrides: Partial<TaskListRow> & { taskId: string; title: string }): TaskListRow {
  return {
    status: 'RUNNING',
    reverted: false,
    executor: 'codex',
    durationSeconds: 180,
    deviation: false,
    evidencePurged: false,
    statusChangedAt: 1_700_000_000_000,
    localDate: '2026-12-03',
    ...overrides,
  };
}

describe('AllTasksView (Task 29.8, R22)', () => {
  it('renders 7 status filter pills and queries tasks_list when switching filters', async () => {
    const service = installService({
      tasks_list: (): TasksListResponse => ({
        rows: [row({ taskId: 't-1', title: '修复登录' })],
        nextCursor: null,
      }),
    });

    const user = userEvent.setup();
    render(
      <AllTasksView
        projectId="p"
        projectName="Baton"
        onOpenDraft={vi.fn()}
        onOpenRunning={vi.fn()}
        onOpenReport={vi.fn()}
      />,
    );

    const group = await screen.findByRole('group', { name: '按状态筛选' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons).toHaveLength(7);
    expect(buttons.map((b) => b.textContent)).toEqual(STATUS_FILTERS.map((f) => f.label));
    expect(within(group).getByRole('button', { name: '全部' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    for (const filter of STATUS_FILTERS.slice(1)) {
      await user.click(within(group).getByRole('button', { name: filter.label }));
      await waitFor(() => {
        const last = service.calls.filter((c) => c.method === 'tasks_list').at(-1);
        expect(last?.params).toEqual({ projectId: 'p', statusFilter: filter.id });
      });
      expect(within(group).getByRole('button', { name: filter.label })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    }
  });

  it('sends search query to tasks_list', async () => {
    const service = installService({
      tasks_list: (params): TasksListResponse => ({
        rows:
          params.query === '导出'
            ? [row({ taskId: 't-exp', title: '导出 Excel' })]
            : [row({ taskId: 't-1', title: '登录页' })],
        nextCursor: null,
      }),
    });

    const user = userEvent.setup();
    render(
      <AllTasksView
        projectId="p"
        onOpenDraft={vi.fn()}
        onOpenRunning={vi.fn()}
        onOpenReport={vi.fn()}
      />,
    );

    expect(await screen.findByText('登录页')).toBeInTheDocument();
    const input = screen.getByRole('searchbox', { name: '搜索任务' });
    await user.type(input, '导出');

    await waitFor(() => {
      const last = service.calls.filter((c) => c.method === 'tasks_list').at(-1);
      expect(last?.params).toEqual({
        projectId: 'p',
        statusFilter: 'all',
        query: '导出',
      });
    });
    expect(await screen.findByText('导出 Excel')).toBeInTheDocument();
  });

  it('groups rows by localDate and merges adjacent groups across pagination', async () => {
    const service = installService({
      tasks_list: (params): TasksListResponse => {
        if (!params.cursor) {
          return {
            rows: [
              row({ taskId: 't-1', title: '任务一', localDate: '2026-12-03' }),
              row({ taskId: 't-2', title: '任务二', localDate: '2026-12-03' }),
              row({ taskId: 't-3', title: '任务三', localDate: '2026-12-02' }),
            ],
            nextCursor: 'cursor-page-2',
          };
        }
        return {
          rows: [
            row({ taskId: 't-4', title: '任务四', localDate: '2026-12-02' }),
            row({ taskId: 't-5', title: '任务五', localDate: '2026-11-30' }),
          ],
          nextCursor: null,
        };
      },
    });

    const user = userEvent.setup();
    const { container } = render(
      <AllTasksView
        projectId="p"
        onOpenDraft={vi.fn()}
        onOpenRunning={vi.fn()}
        onOpenReport={vi.fn()}
      />,
    );

    expect(await screen.findByText('任务一')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-date-group]')).toHaveLength(2);
    expect(
      within(container.querySelector('[data-date-group="2026-12-03"]')!).getAllByRole('listitem'),
    ).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: '加载更早的任务' }));
    expect(await screen.findByText('任务五')).toBeInTheDocument();

    expect(container.querySelectorAll('[data-date-group]')).toHaveLength(3);
    expect(
      within(container.querySelector('[data-date-group="2026-12-02"]')!).getAllByRole('listitem'),
    ).toHaveLength(2);
    expect(screen.queryByRole('button', { name: '加载更早的任务' })).not.toBeInTheDocument();
    expect(service.calls.filter((c) => c.method === 'tasks_list').at(-1)?.params).toEqual({
      projectId: 'p',
      statusFilter: 'all',
      cursor: 'cursor-page-2',
    });
  });

  it('displays executor, duration, deviation badge, reverted label, and purged evidence badge', async () => {
    installService({
      tasks_list: (): TasksListResponse => ({
        rows: [
          row({
            taskId: 't-rev',
            title: '搜索排序优化',
            status: 'DONE',
            reverted: true,
            executor: 'claude',
            durationSeconds: 1860,
            deviation: true,
            evidencePurged: false,
            localDate: '2026-12-03',
          }),
          row({
            taskId: 't-purged',
            title: '初始化脚手架',
            status: 'DONE',
            reverted: false,
            executor: 'codex',
            durationSeconds: 4080,
            deviation: false,
            evidencePurged: true,
            localDate: '2026-05-01',
          }),
        ],
        nextCursor: null,
      }),
    });

    render(
      <AllTasksView
        projectId="p"
        projectName="Baton"
        onOpenDraft={vi.fn()}
        onOpenRunning={vi.fn()}
        onOpenReport={vi.fn()}
      />,
    );

    const revBtn = (await screen.findByText('搜索排序优化')).closest('button')!;
    expect(within(revBtn).getByText('已合并 · 已撤销')).toBeInTheDocument();
    expect(within(revBtn).getByText('有偏差')).toBeInTheDocument();
    expect(within(revBtn).getByText('claude · 31 分钟')).toBeInTheDocument();

    const purgedBtn = screen.getByText('初始化脚手架').closest('button')!;
    expect(within(purgedBtn).getByText('证据已过期清除')).toBeInTheDocument();
    expect(within(purgedBtn).getByText('codex · 1 小时 8 分')).toBeInTheDocument();

    // Strictly read-only, no batch actions.
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.getByText(/这里只看不改/)).toBeInTheDocument();
  });

  it('routes DRAFT to Draft view, non-terminal to Running view, and terminal to Report view', async () => {
    installService({
      tasks_list: (): TasksListResponse => ({
        rows: [
          row({ taskId: 't-draft', title: '草稿任务', status: 'DRAFT' }),
          row({ taskId: 't-run', title: '运行中任务', status: 'RUNNING' }),
          row({ taskId: 't-wait', title: '等待输入任务', status: 'WAITING_INPUT' }),
          row({ taskId: 't-done', title: '已完成任务', status: 'DONE' }),
          row({ taskId: 't-fail', title: '失败任务', status: 'FAILED' }),
          row({ taskId: 't-cancel', title: '取消任务', status: 'CANCELLED' }),
        ],
        nextCursor: null,
      }),
    });

    const onOpenDraft = vi.fn();
    const onOpenRunning = vi.fn();
    const onOpenReport = vi.fn();
    const user = userEvent.setup();

    render(
      <AllTasksView
        projectId="p"
        onOpenDraft={onOpenDraft}
        onOpenRunning={onOpenRunning}
        onOpenReport={onOpenReport}
      />,
    );

    await user.click(await screen.findByRole('button', { name: /草稿任务/ }));
    expect(onOpenDraft).toHaveBeenCalledWith('t-draft');

    await user.click(screen.getByRole('button', { name: /运行中任务/ }));
    await user.click(screen.getByRole('button', { name: /等待输入任务/ }));
    expect(onOpenRunning).toHaveBeenNthCalledWith(1, 't-run');
    expect(onOpenRunning).toHaveBeenNthCalledWith(2, 't-wait');

    await user.click(screen.getByRole('button', { name: /已完成任务/ }));
    await user.click(screen.getByRole('button', { name: /失败任务/ }));
    await user.click(screen.getByRole('button', { name: /取消任务/ }));
    expect(onOpenReport).toHaveBeenNthCalledWith(1, 't-done');
    expect(onOpenReport).toHaveBeenNthCalledWith(2, 't-fail');
    expect(onOpenReport).toHaveBeenNthCalledWith(3, 't-cancel');
  });

  it('opens AllTasksView in-page from the Today view "全部任务 →" entry', async () => {
    const pushSpy = vi.spyOn(history, 'pushState').mockImplementation((_s, _t, url) => {
      const str = String(url ?? '');
      const q = str.includes('?') ? str.slice(str.indexOf('?')) : '';
      (location as { search: string }).search = q;
    });
    vi.stubGlobal('location', {
      pathname: '/',
      search: '',
      reload: vi.fn(),
      assign: vi.fn(),
    });
    installService({
      tasks_list: (): TasksListResponse => ({
        rows: [row({ taskId: 't-all-1', title: '列表里的历史任务', status: 'DONE' })],
        nextCursor: null,
      }),
    });

    const user = userEvent.setup();
    renderApp();
    const entry = await screen.findByRole('link', { name: '全部任务 →' });
    await user.click(entry);

    expect(await screen.findByRole('heading', { name: '全部任务' })).toBeInTheDocument();
    expect(await screen.findByText('列表里的历史任务')).toBeInTheDocument();
    pushSpy.mockRestore();
  });
});
