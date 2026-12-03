// Covers Task 29.1 Web shell behaviors: 5 regions, HTTP 410 cursor resync + amber ConnectionBanner,
// ActionButton 30s timeout preserving user input, and cross-project NoticePanel + project_select.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION_TIMEOUT_MS, TIMEOUT_REASON } from './hooks/useAction';
import { FakeEventSource, installService, renderApp, task, type Service } from './test-helpers';

let service: Service;
const reload = vi.fn();
const assign = vi.fn();

beforeEach(() => {
  sessionStorage.clear();
  reload.mockClear();
  assign.mockClear();
  vi.stubGlobal('location', {
    pathname: '/',
    search: '',
    reload,
    assign,
  });
  let seq = 0;
  vi.stubGlobal('crypto', { randomUUID: () => 'uuid-' + ++seq });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const waitForHome = () => screen.findByRole('heading', { name: /今天交给 Baton 什么/ });

describe('five workspace regions (R13.8)', () => {
  it('switches among all 5 regions in place without reloading or navigating away', async () => {
    const pushSpy = vi.spyOn(history, 'pushState').mockImplementation((_s, _t, url) => {
      const str = String(url ?? '');
      const q = str.includes('?') ? str.slice(str.indexOf('?')) : '';
      (location as { search: string }).search = q;
    });
    service = installService();
    service.today = {
      summary: { delivered: 3, interventions: 1 },
      mergeQueue: [{ taskId: 'm-1', state: 'verifying' }],
      tasks: [task('t-1', { goal: '修复登录' })],
      requests: [],
    };
    const user = userEvent.setup();
    renderApp();
    await waitForHome();

    expect((await screen.findByText(/今天交付/)).textContent).toContain('3');
    const nav = screen.getByRole('navigation', { name: '工作区域' });

    await user.click(within(nav).getByRole('button', { name: '需要你' }));
    expect(screen.getByRole('heading', { name: '需要你' })).toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: '合并队列' }));
    expect(screen.getByRole('heading', { name: '合并队列' })).toBeInTheDocument();
    expect(screen.getByText(/verifying/)).toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: '汇报' }));
    expect(screen.getByRole('heading', { name: '汇报' })).toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: 'Agent 舰队' }));
    expect(screen.getByRole('heading', { name: 'Agent 舰队' })).toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: '任务' }));
    await waitForHome();

    expect(reload).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    expect(pushSpy).toHaveBeenCalledTimes(5);
    pushSpy.mockRestore();
  });
});

describe('SSE 410 cursor expiry and resync banner (R13.9)', () => {
  it('hides stale snapshot while resyncing on 410, updates cursor, reconnects, and shows dismissible amber banner', async () => {
    sessionStorage.setItem('cursor:owner:p', '12');
    service = installService();
    service.today = {
      tasks: [task('old-1', { goal: '旧快照任务' })],
      requests: [],
    };

    let releaseSnapshot!: () => void;
    let gateNextSnapshot = false;
    const baseToday = service.handlers.today_get;
    service.handlers.today_get = async (params) => {
      if (gateNextSnapshot) {
        await new Promise<void>((r) => {
          releaseSnapshot = r;
        });
      }
      return baseToday(params);
    };

    const baseFetch = fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input.startsWith('/events?')) {
        return {
          ok: false,
          status: 410,
          json: async () => ({ error: 'event cursor out of retention range', cursor: 88 }),
        } as Response;
      }
      return baseFetch(input, init);
    });

    const user = userEvent.setup();
    renderApp();
    expect(await screen.findByText('旧快照任务')).toBeInTheDocument();
    await waitFor(() => expect(FakeEventSource.live).toHaveLength(1));
    const firstStream = FakeEventSource.live[0]!;
    expect(firstStream.url).toBe('/events?projectId=p&after=12');
    act(() => firstStream.open());

    // Now simulate EventSource giving up on 410 while snapshot reload is in flight.
    gateNextSnapshot = true;
    service.today = {
      tasks: [task('new-1', { goal: '同步后的新任务' })],
      requests: [],
    };
    await act(async () => {
      firstStream.giveUp();
    });

    // While resyncing, old state must NOT be shown as current (`live.stale === true`).
    expect(await screen.findByText('断开太久，正在重新加载当前状态…')).toBeInTheDocument();
    expect(screen.queryByText('旧快照任务')).not.toBeInTheDocument();

    // Release the fresh snapshot.
    gateNextSnapshot = false;
    await act(async () => {
      releaseSnapshot();
    });

    expect(
      await screen.findByText('已重新同步。断开期间的部分事件明细补不回来，当前状态是准确的'),
    ).toBeInTheDocument();
    expect(await screen.findByText('同步后的新任务')).toBeInTheDocument();
    expect(sessionStorage.getItem('cursor:owner:p')).toBe('88');
    await waitFor(() => expect(FakeEventSource.live).toHaveLength(1));
    expect(FakeEventSource.live[0]!.url).toBe('/events?projectId=p&after=88');

    await user.click(screen.getByRole('button', { name: '知道了' }));
    expect(
      screen.queryByText('已重新同步。断开期间的部分事件明细补不回来，当前状态是准确的'),
    ).not.toBeInTheDocument();
  });
});

describe('ActionButton 30s write timeout (R13.6, R13.10)', () => {
  it('flips pending to failed after 30s, keeps user input, ignores late completion, and retries with same inputId', async () => {
    let resolveLate!: (v: unknown) => void;
    let attemptCount = 0;
    service = installService({
      tasks_submit: () => {
        attemptCount++;
        if (attemptCount === 1) {
          return new Promise((r) => {
            resolveLate = r;
          });
        }
        return Promise.resolve({ id: 't-ok' });
      },
    });

    renderApp();
    await waitForHome();

    fireEvent.change(screen.getByLabelText('用一句话描述目标'), {
      target: { value: '超时测试任务' },
    });
    fireEvent.click(screen.getByRole('button', { name: '交给 Baton' }));
    await screen.findByRole('dialog', { name: '确认任务' });

    fireEvent.change(screen.getByLabelText('修改范围'), { target: { value: 'apps/web' } });
    fireEvent.change(screen.getByLabelText(/验收条件/), { target: { value: '保持输入不丢失' } });

    vi.useFakeTimers();
    fireEvent.submit(screen.getByRole('button', { name: '确认并启动' }).closest('form')!);

    expect(screen.getByRole('button', { name: '处理中' })).toBeDisabled();

    await act(async () => {
      vi.advanceTimersByTime(ACTION_TIMEOUT_MS);
    });

    const dialog = screen.getByRole('dialog', { name: '确认任务' });
    const retryBtn = screen.getByRole('button', { name: '没有响应，重试' });
    expect(retryBtn).toBeEnabled();
    expect(within(dialog).getByRole('alert')).toHaveTextContent(TIMEOUT_REASON);
    expect(screen.getByLabelText('目标')).toHaveValue('超时测试任务');
    expect(screen.getByLabelText('修改范围')).toHaveValue('apps/web');
    expect(screen.getByLabelText(/验收条件/)).toHaveValue('保持输入不丢失');

    // A late resolution from attempt #1 must NOT mark the dialog as succeeded.
    await act(async () => {
      resolveLate({ id: 'late' });
    });
    expect(screen.getByRole('dialog', { name: '确认任务' })).toHaveAttribute('open');

    vi.useRealTimers();
    // Retry reuses the same inputId because the payload did not change.
    await act(async () => {
      fireEvent.click(retryBtn);
    });
    await waitFor(() =>
      expect(service.calls.filter((c) => c.method === 'tasks_submit')).toHaveLength(2),
    );
    const ids = service.calls
      .filter((c) => c.method === 'tasks_submit')
      .map((c) => c.params.inputId);
    expect(ids).toEqual(['uuid-1', 'uuid-1']);
  });
});

describe('cross-project NoticePanel and ProjectSwitcher (R23.1, R23.7, R23.8)', () => {
  it('lists cross-project NeedsYou items for wildcard owners and calls project_select before navigating', async () => {
    service = installService({
      identity: () => ({ id: 'user.local', role: 'owner', projects: ['*'] }),
      projects_list: () => [
        {
          id: 'p',
          name: 'Alpha',
          lifecycle: 'active',
          inProgressCount: 2,
          needsYouCount: 0,
          workflow: { developer: 'codex', reviewers: [] },
        },
        {
          id: 'q',
          name: 'Beta',
          lifecycle: 'active',
          inProgressCount: 0,
          needsYouCount: 1,
          workflow: { developer: 'codex', reviewers: [] },
        },
        {
          id: 'imp',
          name: 'Gamma',
          lifecycle: 'importing',
          workflow: { developer: 'codex', reviewers: [] },
        },
      ],
      needs_you_list: () => ({
        items: [
          {
            itemId: 'check_set_proposal:q::prop-1',
            projectId: 'q',
            projectName: 'Beta',
            taskId: null,
            kind: 'check_set_proposal',
            summary: '确认必需检查集合',
            noticeSummary: '[Beta] 确认必需检查集合',
            createdAt: 10,
            link: '/?project=q&view=settings&proposal=prop-1',
          },
        ],
        nextCursor: null,
      }),
      project_select: ({ projectId }) => ({ id: projectId }),
    });

    const user = userEvent.setup();
    renderApp();
    await waitForHome();

    // Importing project option is disabled and shows lifecycle label.
    const switcher = screen.getByLabelText('当前项目');
    const impOption = within(switcher).getByRole('option', { name: /Gamma · 导入中/ });
    expect(impOption).toBeDisabled();

    // Bell badge shows cross-project count (1) and panel scopes to 全部项目.
    const bell = await screen.findByRole('button', { name: '需要你处理的事项，1 项' });
    await user.click(bell);
    const dialog = screen.getByRole('dialog', { name: '通知' });
    expect(within(dialog).getByText('全部项目')).toBeInTheDocument();
    expect(within(dialog).getByText('Beta · 切换项目')).toBeInTheDocument();
    expect(within(dialog).getByText('检查待确认')).toBeInTheDocument();

    const itemLink = within(dialog).getByRole('link', { name: /确认必需检查集合/ });
    await user.click(itemLink);

    await waitFor(() =>
      expect(service.calls.find((c) => c.method === 'project_select')?.params).toEqual({
        projectId: 'q',
      }),
    );
    expect(assign).toHaveBeenCalledWith('/?project=q&view=settings&proposal=prop-1');
  });

  it('opens same-project open_question, check_set_proposal, and dependency_cache_proposal in-page without full reload', async () => {
    const pushSpy = vi.spyOn(history, 'pushState').mockImplementation((_s, _t, url) => {
      const str = String(url ?? '');
      const q = str.includes('?') ? str.slice(str.indexOf('?')) : '';
      (location as { search: string }).search = q;
    });
    service = installService({
      identity: () => ({ id: 'user.local', role: 'owner', projects: ['*'] }),
      needs_you_list: () => ({
        items: [
          {
            itemId: 'open_question:p:t-draft-1',
            projectId: 'p',
            projectName: 'Libitu',
            taskId: 't-draft-1',
            kind: 'open_question',
            summary: '请确认草稿范围',
            noticeSummary: '[Libitu] 请确认草稿范围',
            createdAt: 10,
            link: '/?project=p&task=t-draft-1',
          },
          {
            itemId: 'check_set_proposal:p::prop-1',
            projectId: 'p',
            projectName: 'Libitu',
            taskId: null,
            kind: 'check_set_proposal',
            summary: '确认必需检查集合',
            noticeSummary: '[Libitu] 确认必需检查集合',
            createdAt: 20,
            link: '/?project=p&view=settings&proposal=prop-1',
          },
          {
            itemId: 'dependency_cache_proposal:p::npm:hash1',
            projectId: 'p',
            projectName: 'Libitu',
            taskId: null,
            kind: 'dependency_cache_proposal',
            summary: '构建依赖缓存',
            noticeSummary: '[Libitu] 构建依赖缓存',
            createdAt: 30,
            link: '/?project=p&view=settings&ecosystem=npm&lockfileHash=hash1',
          },
        ],
        nextCursor: null,
      }),
    });

    const user = userEvent.setup();
    renderApp();
    await waitForHome();

    const nav = screen.getByRole('navigation', { name: '工作区域' });
    await user.click(within(nav).getByRole('button', { name: '需要你' }));

    // 1. Clicking draft open_question opens DraftView in-page
    await user.click(await screen.findByRole('link', { name: /请确认草稿范围/ }));
    expect(await screen.findByTestId('draft-view')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();

    // Go back home and open check_set_proposal -> SettingsView (checks tab)
    await user.click(screen.getByRole('button', { name: '← 今天' }));
    await user.click(await screen.findByRole('link', { name: /确认必需检查集合/ }));
    expect(
      await screen.findByRole('tab', { name: '检查与提议', selected: true }),
    ).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();

    // Go back home and open dependency_cache_proposal -> SettingsView (deps tab)
    await user.click(screen.getByRole('button', { name: /← 返回/ }));
    await user.click(await screen.findByRole('link', { name: /构建依赖缓存/ }));
    expect(
      await screen.findByRole('tab', { name: '依赖缓存', selected: true }),
    ).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();

    pushSpy.mockRestore();
  });
});
