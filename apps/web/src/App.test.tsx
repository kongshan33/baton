import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NeedsYou } from './components/NeedsYou';
import { Header } from './components/Header';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FakeEventSource,
  httpError,
  installService,
  owner,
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
describe('local session connection', () => {
  it('automatically establishes a local session on 401 without asking for a token', async () => {
    let signedIn = false;
    service = installService({
      identity: () => {
        if (!signedIn) {
          signedIn = true;
          throw httpError(401, 'login required');
        }
        return { id: 'owner', role: 'owner', projects: ['p'] };
      },
    });
    renderApp();
    await waitForHome();
    expect(service.other).toEqual([{ path: '/session', body: undefined }]);
    expect(screen.queryByLabelText('本地访问令牌')).not.toBeInTheDocument();
  });
  it('shows the server message and a reconnect button when session creation fails', async () => {
    service = installService({
      identity: () => {
        throw httpError(401, 'login required');
      },
    });
    service.rejectSession = 'no local owner credential';
    const user = userEvent.setup();
    renderApp();
    expect(await screen.findByText('no local owner credential')).toBeInTheDocument();
    expect(screen.queryByLabelText('本地访问令牌')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '重新连接' }));
    expect(service.other.filter((o) => o.path === '/session')).toHaveLength(2);
  });
  it('reports non-auth errors instead of attempting reconnect', async () => {
    service = installService({
      identity: () => {
        throw httpError(500, '服务暂时不可用');
      },
    });
    renderApp();
    expect(await screen.findByText('服务暂时不可用')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重新连接' })).not.toBeInTheDocument();
    expect(service.other).toEqual([]);
  });
  it('says so when there is no accessible project', async () => {
    service = installService({ projects_list: () => [] });
    renderApp();
    expect(await screen.findByText('没有可访问的项目')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('link', { name: 'Agent 舰队' }));
    expect(await screen.findByRole('article', { name: 'codex' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '设置' })).not.toBeInTheDocument();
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
      identity: () => ({ ...owner, projects: ['p', 'q'] }),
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
      identity: () => ({ ...owner, projects: ['p', 'q'] }),
    });
    renderApp();
    await waitForHome();
    await userEvent.setup().selectOptions(screen.getByLabelText('当前项目'), 'q');
    expect(assign).toHaveBeenCalledWith('/?project=q');
  });
});
describe('needs you', () => {
  const threeNeeds = () =>
    ['任务甲', '任务乙', '任务丙'].map((summary, i) => {
      const taskId = ['a', 'b', 'c'][i];
      return {
        itemId: 'question-' + taskId,
        projectId: 'p',
        projectName: 'Libitu',
        taskId,
        kind: 'open_question',
        summary,
        noticeSummary: summary,
        createdAt: i,
        link: '/?project=p&draft=' + taskId,
      };
    });
  it('shows a placeholder count before data and an empty state without items', async () => {
    service = installService();
    renderApp();
    await waitForHome();
    expect(await screen.findByText('暂无待办，待验收数量未知。')).toBeInTheDocument();
    expect(screen.getByText('没有进行中的任务。')).toBeInTheDocument();
    expect(screen.queryByText(/^\d+$/, { selector: '[class*=badge]' })).not.toBeInTheDocument();
  });
  it('shows one card at a time and sends it to the back on "later"', async () => {
    service = installService();
    service.needs = threeNeeds();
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
    service.needs = threeNeeds();
    const user = userEvent.setup();
    renderApp();
    const later = await screen.findByRole('button', { name: '稍后' });
    await user.click(later);
    expect(screen.getByRole('button', { name: '稍后' })).toHaveFocus();
  });
  it('keeps the live card usable during deferral and only dismisses a removed item', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    // jsdom exposes WebkitAnimation but no AnimationEvent, so React listens for the prefix.
    const finish = (element: Element) => {
      if ('AnimationEvent' in window) fireEvent.animationEnd(element);
      else fireEvent(element, new Event('webkitAnimationEnd', { bubbles: true }));
    };
    const items = threeNeeds();
    const deck = (needs: typeof items | null) => (
      <NeedsYou needs={needs} error={null} headingRef={{ current: null }} onOpen={vi.fn()} />
    );
    const { container, rerender } = render(deck(items));
    const later = screen.getByRole('button', { name: '稍后' });
    await userEvent.setup().click(later);
    expect(later).toHaveFocus();
    expect(screen.getByRole('article')).toHaveTextContent('任务乙');
    const sink = container.querySelector('[inert]')!;
    expect(sink).toHaveClass('sink');
    expect(sink).toHaveTextContent('任务甲');
    finish(sink);
    expect(container.querySelector('[inert]')).toBeNull();
    rerender(deck(null));
    rerender(deck([...items]));
    expect(screen.getByRole('article')).toHaveTextContent('任务乙');
    expect(container.querySelector('[inert]')).toBeNull();
    rerender(deck([items[0], items[2]]));
    expect(container.querySelector('[inert]')).toHaveClass('dismiss');
    expect(screen.getByRole('article')).toHaveTextContent('任务丙');
    finish(container.querySelector('[inert]')!);
    expect(container.querySelector('[inert]')).toBeNull();
  });
  it('animates the badge on a new ID even with unchanged count, never on reorder or resync', () => {
    const [a, b, c] = threeNeeds();
    const header = (needs: ReturnType<typeof threeNeeds> | null) => (
      <Header
        title="Baton"
        needs={needs}
        connection={{ text: '在线', connected: true }}
        onBell={vi.fn()}
      />
    );
    const { rerender } = render(header([a, b]));
    const dot = (n: number) =>
      screen.getByRole('button', { name: `需要你处理的事项，${n} 项` }).querySelector('span');
    expect(dot(2)).not.toHaveClass('arrived');
    rerender(header([b, a]));
    expect(dot(2)).not.toHaveClass('arrived');
    rerender(header([c, a]));
    expect(dot(2)).toHaveClass('arrived');
    rerender(header([a]));
    expect(dot(1)).not.toHaveClass('arrived');
    rerender(header(null));
    rerender(header([a, b, c]));
    expect(dot(3)).not.toHaveClass('arrived');
    rerender(header([]));
    expect(dot(0)).toBeNull();
  });
  it('links each card to the in-page draft or running view and opens it on click', async () => {
    service = installService();
    service.needs = threeNeeds().slice(0, 1);
    const user = userEvent.setup();
    renderApp();
    const link = await screen.findByRole('link', { name: '去处理' });
    expect(link).toHaveAttribute(
      'href',
      '/?project=p&draft=a&itemId=question-a&needKind=open_question&needAt=0',
    );
    await user.click(link);
    expect(await screen.findByTestId('draft-view')).toBeInTheDocument();
  });
  it('opens the notification panel and restores focus to the bell on Escape', async () => {
    service = installService();
    service.needs = threeNeeds().slice(0, 2);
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
    service.needs = threeNeeds().slice(0, 1);
    const user = userEvent.setup();
    renderApp();
    const link = await screen.findByRole('link', { name: '去处理' });
    link.focus();
    expect(link).toHaveFocus();
    service.needs = [];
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
    expect(screen.getByRole('banner')).toHaveAttribute('data-connected', 'true');
    expect(screen.queryByText(/后台运行中|本地模式|等待连接/)).not.toBeInTheDocument();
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
