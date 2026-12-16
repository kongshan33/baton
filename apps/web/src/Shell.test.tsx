// Covers Task 29.1 Web shell behaviors: home navigation, HTTP 410 cursor resync + amber ConnectionBanner,
// ActionButton 30s timeout preserving user input, and cross-project NoticePanel + project_select.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION_TIMEOUT_MS, TIMEOUT_REASON } from './hooks/useAction';
import {
  FakeEventSource,
  installService,
  project,
  renderApp,
  task,
  type Service,
} from './test-helpers';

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

describe('home navigation (R13.8)', () => {
  it('switches between today and the queue, and opens Agents from the persistent sidebar', async () => {
    const pushSpy = vi.spyOn(history, 'pushState').mockImplementation((_s, _t, url) => {
      const str = String(url ?? '');
      const q = str.includes('?') ? str.slice(str.indexOf('?')) : '';
      (location as { search: string }).search = q;
    });
    let releaseQueue!: () => void;
    service = installService({
      merge_queue_list: async () => {
        await new Promise<void>((resolve) => {
          releaseQueue = resolve;
        });
        return {
          targetBranch: 'main',
          queue: [{ id: 'entry-1', taskId: 'm-1', title: '更新登录表单', state: 'verifying' }],
          merged: [],
        };
      },
    });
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

    expect(within(nav).getAllByRole('link')).toHaveLength(3);
    expect(within(nav).getByRole('link', { name: '全部任务' })).toHaveAttribute(
      'href',
      '/?allTasks=1',
    );
    expect(within(nav).getByRole('link', { name: '今天' })).toHaveAttribute('aria-current', 'page');
    await user.click(within(nav).getByRole('link', { name: '合并队列 (1)' }));
    expect(screen.getByRole('heading', { name: '合并队列' })).toBeInTheDocument();
    const queueView = screen.getByTestId('merge-queue-view');
    expect(within(queueView).getByRole('status')).toHaveTextContent('正在加载合并队列');
    expect(screen.queryByRole('link', { name: 'm-1' })).toBeNull();
    expect(within(queueView).queryByText(/队列是空的/)).toBeNull();
    releaseQueue();
    expect(await within(queueView).findByText('更新登录表单')).toBeInTheDocument();
    expect(within(queueView).queryByRole('status')).toBeNull();
    await user.click(within(nav).getByRole('link', { name: '今天' }));
    await waitForHome();
    await user.click(screen.getByRole('link', { name: 'Agent 舰队' }));
    expect(screen.getByRole('heading', { name: 'Agent 舰队' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Agent 舰队' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await user.click(
      within(screen.getByRole('navigation', { name: '工作区域' })).getByRole('link', {
        name: '今天',
      }),
    );
    await waitForHome();
    expect(reload).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    expect(pushSpy).toHaveBeenCalledTimes(4);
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
    const manual = screen.getByRole('button', { name: '手工填写契约' });
    vi.useFakeTimers();
    fireEvent.click(manual);
    expect(manual).toBeDisabled();
    await act(async () => {
      vi.advanceTimersByTime(ACTION_TIMEOUT_MS);
    });
    expect(manual).toBeEnabled();
    expect(screen.getByText(TIMEOUT_REASON)).toBeInTheDocument();
    expect(screen.getByLabelText('用一句话描述目标')).toHaveValue('超时测试任务');
    await act(async () => resolveLate({ id: 'late' }));
    expect(screen.queryByTestId('draft-view')).not.toBeInTheDocument();
    vi.useRealTimers();
    await act(async () => {
      fireEvent.click(manual);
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
  it('reads later pages once for both the project deck and the cross-project bell', async () => {
    const item = (projectId: string, summary: string) => ({
      itemId: projectId,
      projectId,
      projectName: projectId,
      taskId: null,
      kind: 'check_set_proposal',
      summary,
      noticeSummary: summary,
      createdAt: 1,
      link: '/?project=' + projectId + '&view=settings&section=checks',
    });
    service = installService({
      identity: () => ({ id: 'owner', role: 'owner', projects: ['*'] }),
      projects_list: () => [project, { ...project, id: 'q', name: 'Baton' }],
      needs_you_list: ({ cursor }) =>
        cursor
          ? { items: [item('q', '其他项目的检查'), item('p', '本项目的检查')], nextCursor: null }
          : { items: [item('q', '其他项目的检查')], nextCursor: 'page-2' },
    });
    renderApp();
    const card = await screen.findByRole('article');
    expect(within(card).getByText('本项目的检查')).toBeInTheDocument();
    expect(within(card).queryByText('其他项目的检查')).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: '需要你处理的事项，2 项' }));
    const dialog = screen.getByRole('dialog', { name: '通知' });
    expect(within(dialog).getAllByRole('link')).toHaveLength(2);
    expect(within(dialog).getByRole('link', { name: /本项目的检查/ })).toHaveAttribute(
      'href',
      within(card).getByRole('link').getAttribute('href'),
    );
    expect(service.calls.filter((c) => c.method === 'needs_you_list').map((c) => c.params)).toEqual(
      [{ limit: 500 }, { limit: 500, cursor: 'page-2' }],
    );
  });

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
    const destination = new URL(assign.mock.calls[0][0], document.baseURI);
    expect(Object.fromEntries(destination.searchParams)).toMatchObject({
      project: 'q',
      view: 'settings',
      proposal: 'prop-1',
      itemId: 'check_set_proposal:q::prop-1',
      needKind: 'check_set_proposal',
    });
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

    const openCard = async (summary: string, later: number) => {
      const card = await screen.findByRole('article');
      for (let i = 0; i < later; i++)
        await user.click(within(card).getByRole('button', { name: '稍后' }));
      expect(within(card).getByText(summary)).toBeInTheDocument();
      await user.click(within(card).getByRole('link', { name: '去处理' }));
    };
    await openCard('请确认草稿范围', 0);
    expect(await screen.findByTestId('draft-view')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();

    // Go back home and open check_set_proposal -> SettingsView (checks tab)
    await user.click(screen.getByRole('button', { name: '返回今天' }));
    await openCard('确认必需检查集合', 1);
    expect(
      await screen.findByRole('tab', { name: '检查与提议', selected: true }),
    ).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();

    // Go back home and open dependency_cache_proposal -> SettingsView (deps tab)
    await user.click(screen.getByRole('link', { name: '今天' }));
    await openCard('构建依赖缓存', 2);
    expect(
      await screen.findByRole('tab', { name: '依赖缓存', selected: true }),
    ).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();

    pushSpy.mockRestore();
  });
});
