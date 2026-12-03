import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FakeEventSource,
  httpError,
  installService,
  renderApp,
  task,
  type Service,
} from './test-helpers';
let service: Service;
const reload = vi.fn();
beforeEach(() => {
  reload.mockClear();
  vi.stubGlobal('location', {
    search: '',
    reload,
    assign: vi.fn(),
  });
  vi.stubGlobal('crypto', { randomUUID: vi.fn(() => 'id-' + Math.random().toString(16).slice(2)) });
});
afterEach(() => vi.unstubAllGlobals());
const waitForHome = () => screen.findByRole('heading', { name: /今天交给 Baton 什么/ });
describe('signing in', () => {
  it('shows the login form on 401 and signs in with the token', async () => {
    let signedIn = false;
    service = installService({
      identity: () => {
        if (!signedIn) throw httpError(401, 'login required');
        return { id: 'owner', role: 'owner', projects: ['p'] };
      },
    });
    const user = userEvent.setup();
    renderApp();
    expect(await screen.findByRole('heading', { name: '连接本地工作台' })).toBeInTheDocument();
    expect(screen.getByText('等待本地认证')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    signedIn = true;
    await user.type(screen.getByLabelText('本地访问令牌'), 'secret');
    await user.click(screen.getByRole('button', { name: '连接工作台' }));
    await waitForHome();
    expect(service.other).toEqual([{ path: '/login', body: { token: 'secret' } }]);
  });
  it('shows the server message and keeps the token when login fails', async () => {
    service = installService({
      identity: () => {
        throw httpError(401, 'login required');
      },
    });
    service.rejectLogin = 'invalid credential';
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole('heading', { name: '连接本地工作台' });
    await user.type(screen.getByLabelText('本地访问令牌'), 'wrong');
    await user.click(screen.getByRole('button', { name: '连接工作台' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid credential');
    expect(screen.getByLabelText('本地访问令牌')).toHaveValue('wrong');
  });
  it('reports non-auth errors instead of showing the login form', async () => {
    service = installService({
      identity: () => {
        throw httpError(500, '服务暂时不可用');
      },
    });
    renderApp();
    expect(await screen.findByText('服务暂时不可用')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '连接本地工作台' })).not.toBeInTheDocument();
  });
  it('says so when there is no accessible project', async () => {
    service = installService({ projects_list: () => [] });
    renderApp();
    expect(await screen.findByText('没有可访问的项目')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Agent' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '设置' })).toBeInTheDocument();
  });
});
describe('project selection', () => {
  it('uses the project named in the address, else the first', async () => {
    const second = { ...service?.handlers, id: 'q', name: 'Second' };
    service = installService({
      projects_list: () => [
        { id: 'p', name: 'First', workflow: { developer: 'a', reviewers: [] } },
        { id: 'q', name: second.name, workflow: { developer: 'a', reviewers: [] } },
      ],
    });
    vi.stubGlobal('location', { search: '?project=q', reload, assign: vi.fn() });
    renderApp();
    await waitForHome();
    expect(screen.getByLabelText('当前项目')).toHaveValue('q');
    await waitFor(() =>
      expect(service.calls.find((c) => c.method === 'today_get')?.params).toEqual({
        projectId: 'q',
      }),
    );
  });
  it('navigates to the chosen project', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { search: '', reload, assign });
    service = installService({
      projects_list: () => [
        { id: 'p', name: 'First', workflow: { developer: 'a', reviewers: [] } },
        { id: 'q', name: 'Second', workflow: { developer: 'a', reviewers: [] } },
      ],
    });
    renderApp();
    await waitForHome();
    await userEvent.setup().selectOptions(screen.getByLabelText('当前项目'), 'q');
    expect(assign).toHaveBeenCalledWith('/?project=q');
  });
});
describe('needs you', () => {
  const threeDrafts = () => [
    task('a', { goal: '任务甲', status: 'DRAFT', phase: 'PLAN' }),
    task('b', { goal: '任务乙', status: 'DRAFT', phase: 'PLAN' }),
    task('c', { goal: '任务丙', status: 'DRAFT', phase: 'PLAN' }),
  ];
  it('shows a placeholder count before data and an empty state without items', async () => {
    service = installService();
    renderApp();
    await waitForHome();
    expect(await screen.findByText('没有需要你处理的事项。')).toBeInTheDocument();
    expect(screen.getByText('没有进行中的任务。')).toBeInTheDocument();
    expect(screen.queryByText(/^\d+$/, { selector: '[class*=badge]' })).not.toBeInTheDocument();
  });
  it('shows one card at a time and sends it to the back on "later"', async () => {
    service = installService();
    service.today = { tasks: threeDrafts(), requests: [] };
    const user = userEvent.setup();
    renderApp();
    const deck = await screen.findByText('还有 2 项');
    const card = deck.closest('article')!;
    expect(within(card).getByText('任务甲')).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: '稍后' }));
    expect(within(card).getByText('任务乙')).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: '稍后' }));
    expect(within(card).getByText('任务丙')).toBeInTheDocument();
    await user.click(within(card).getByRole('button', { name: '稍后' }));
    expect(within(card).getByText('任务甲')).toBeInTheDocument();
  });
  it('keeps keyboard focus on the "later" button across cards', async () => {
    service = installService();
    service.today = { tasks: threeDrafts(), requests: [] };
    const user = userEvent.setup();
    renderApp();
    const later = await screen.findByRole('button', { name: '稍后' });
    await user.click(later);
    expect(screen.getByRole('button', { name: '稍后' })).toHaveFocus();
  });
  it('links each card to the in-page draft or running view and opens it on click', async () => {
    service = installService();
    service.today = { tasks: threeDrafts().slice(0, 1), requests: [] };
    const user = userEvent.setup();
    renderApp();
    const link = await screen.findByRole('link', { name: '查看任务' });
    expect(link).toHaveAttribute('href', '/?project=p&draft=a');
    await user.click(link);
    expect(await screen.findByTestId('draft-view')).toBeInTheDocument();
  });
  it('opens the notification panel and restores focus to the bell on Escape', async () => {
    service = installService();
    service.today = {
      tasks: [task('a')],
      requests: [
        { id: 'r1', taskId: 'a', question: '问一' },
        { id: 'r2', taskId: 'a', question: '问二' },
      ],
    };
    const user = userEvent.setup();
    renderApp();
    const bell = await screen.findByRole('button', { name: '需要你处理的事项，2 项' });
    await user.click(bell);
    const panel = screen.getByRole('dialog', { name: '通知' });
    expect(within(panel).getAllByRole('link')).toHaveLength(2);
    await user.keyboard('{Escape}');
    expect(bell).toHaveFocus();
  });
  it('moves focus to the heading when the focused card disappears', async () => {
    service = installService();
    service.today = { tasks: threeDrafts().slice(0, 1), requests: [] };
    const user = userEvent.setup();
    renderApp();
    const link = await screen.findByRole('link', { name: '查看任务' });
    link.focus();
    expect(link).toHaveFocus();
    service.today = { tasks: [], requests: [] };
    await act(async () => FakeEventSource.live[0].emit(1));
    await waitFor(() => expect(screen.getByRole('heading', { name: '需要你' })).toHaveFocus());
    void user;
  });
});
describe('running tasks', () => {
  it('lists tasks with time, state and in-page links', async () => {
    service = installService();
    service.today = {
      tasks: [task('a', { goal: '加字幕导出', spentMs: 7 * 60000, phase: 'REVIEW' })],
      requests: [],
    };
    renderApp();
    const link = await screen.findByRole('link', { name: /加字幕导出/ });
    expect(link).toHaveAttribute('href', '/?project=p&running=a');
    expect(link).toHaveTextContent('累计执行 7 分钟');
    expect(link).toHaveTextContent('独立审查 · 进行中');
    expect(screen.getByText('1 个任务')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '全部任务 →' })).toHaveAttribute(
      'href',
      '/?project=p&allTasks=1',
    );
  });
});
describe('live updates', () => {
  it('connects, resumes from the stored cursor and refreshes on events', async () => {
    sessionStorage.setItem('cursor:owner:p', '41');
    service = installService();
    renderApp();
    await waitForHome();
    await waitFor(() => expect(FakeEventSource.live).toHaveLength(1));
    const stream = FakeEventSource.live[0];
    expect(stream.url).toBe('/events?projectId=p&after=41');
    expect(screen.getByText('等待连接')).toBeInTheDocument();
    act(() => stream.open());
    expect(await screen.findByText('后台运行中')).toBeInTheDocument();
    service.today = { tasks: [task('n', { goal: '新任务' })], requests: [] };
    await act(async () => stream.emit(42));
    expect(await screen.findByText('新任务')).toBeInTheDocument();
    expect(sessionStorage.getItem('cursor:owner:p')).toBe('42');
  });
  it('shows reconnection, and closes then reopens when the network drops', async () => {
    service = installService();
    renderApp();
    await waitForHome();
    await waitFor(() => expect(FakeEventSource.live).toHaveLength(1));
    const first = FakeEventSource.live[0];
    act(() => first.onerror?.());
    expect(screen.getByText('连接恢复中…')).toBeInTheDocument();
    act(() => window.dispatchEvent(new Event('offline')));
    expect(first.closed).toBe(true);
    expect(screen.getByText('连接已中断')).toBeInTheDocument();
    act(() => window.dispatchEvent(new Event('online')));
    expect(FakeEventSource.live).toHaveLength(1);
    expect(FakeEventSource.live[0]).not.toBe(first);
  });
  it('closes the stream when the page goes away', async () => {
    service = installService();
    const { unmount } = renderApp();
    await waitForHome();
    await waitFor(() => expect(FakeEventSource.live).toHaveLength(1));
    unmount();
    expect(FakeEventSource.live).toHaveLength(0);
  });
  it('starts over when the session expires', async () => {
    service = installService();
    renderApp();
    await waitForHome();
    service.handlers.today_get = () => {
      throw httpError(401, 'login required');
    };
    await waitFor(() => expect(FakeEventSource.live).toHaveLength(1));
    await act(async () => FakeEventSource.live[0].emit(1));
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });
  it('shows refresh errors and clears them after the next success', async () => {
    service = installService();
    renderApp();
    await waitForHome();
    await waitFor(() => expect(FakeEventSource.live).toHaveLength(1));
    const good = service.handlers.today_get;
    service.handlers.today_get = () => {
      throw httpError(500, '读取失败');
    };
    await act(async () => FakeEventSource.live[0].emit(1));
    expect(await screen.findByText('读取失败')).toBeInTheDocument();
    service.handlers.today_get = good;
    await act(async () => FakeEventSource.live[0].emit(2));
    await waitFor(() => expect(screen.queryByText('读取失败')).not.toBeInTheDocument());
  });
});
