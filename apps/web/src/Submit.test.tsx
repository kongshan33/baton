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
let ids = 0;
beforeEach(() => {
  ids = 0;
  reload.mockClear();
  vi.stubGlobal('location', { search: '', reload, assign: vi.fn() });
  vi.stubGlobal('crypto', { randomUUID: () => 'input-' + ++ids });
});
afterEach(() => vi.unstubAllGlobals());
const submits = () => service.calls.filter((c) => c.method === 'tasks_submit');
describe('asking Baton', () => {
  it('enables the button only for non-blank goals', async () => {
    service = installService();
    const user = userEvent.setup();
    renderApp();
    const button = await screen.findByRole('button', { name: '交给 Baton' });
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText('用一句话描述目标'), '   ');
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText('用一句话描述目标'), '做点事');
    expect(button).toBeEnabled();
  });
  it('hides the ask box from roles that cannot start tasks', async () => {
    service = installService({ identity: () => ({ id: 'w', role: 'reviewer', projects: ['p'] }) });
    renderApp();
    await screen.findByRole('heading', { name: /今天交给 Baton 什么/ });
    expect(screen.queryByLabelText('用一句话描述目标')).not.toBeInTheDocument();
    expect(screen.queryByText(/接下来确认修改范围/)).not.toBeInTheDocument();
  });
  it.each(['', '手工目标'])(
    'creates a manual draft with goal %j without starting it',
    async (goal) => {
      service = installService({ tasks_submit: () => ({ id: 'manual' }) });
      const user = userEvent.setup();
      renderApp();
      const manual = await screen.findByRole('button', { name: '手工填写契约' });
      if (goal) await user.type(screen.getByLabelText('用一句话描述目标'), goal);
      await user.click(manual);
      await screen.findByTestId('draft-view');
      expect(submits()).toEqual([
        {
          method: 'tasks_submit',
          params: { manual: true, goal, projectId: 'p', start: false, inputId: 'input-1' },
        },
      ]);
    },
  );

  it('keeps the draft input on failure and uses a new id after changing the goal', async () => {
    service = installService({
      tasks_submit: () => {
        throw httpError(409, '请重试');
      },
    });
    const user = userEvent.setup();
    renderApp();
    const manual = await screen.findByRole('button', { name: '手工填写契约' });
    await user.click(manual);
    await screen.findByText('请重试');
    await user.type(screen.getByLabelText('用一句话描述目标'), '修改后的目标');
    await user.click(manual);
    expect(submits().map((c) => c.params.inputId)).toEqual(['input-1', 'input-2']);
    expect(screen.getByLabelText('用一句话描述目标')).toHaveValue('修改后的目标');
  });
});
describe('panels', () => {
  it('opens the fleet from navigation and shows versions in agent details', async () => {
    service = installService();
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('link', { name: 'Agent 舰队' }));
    for (const [name, version] of Object.entries({ codex: '0.169.0', claude: '2.1.90' })) {
      const summary = await screen.findByRole('article', { name });
      await user.click(within(summary).getByRole('button'));
      const details = screen.getByRole('dialog', { name });
      expect(details).toHaveTextContent(version);
      await user.click(within(details).getByRole('button', { name: '关闭详情' }));
    }
    expect(screen.getByRole('article', { name: 'other' })).toBeInTheDocument();
  });
  it('reports an agent lookup failure inside the panel', async () => {
    service = installService({
      agents_list: () => {
        throw httpError(500, '读取 Agent 失败');
      },
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('link', { name: 'Agent 舰队' }));
    expect(await screen.findByText('读取 Agent 失败')).toBeInTheDocument();
  });
  it('shows the local identity and signs out', async () => {
    service = installService();
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('link', { name: '设置' }));
    await user.click(await screen.findByRole('tab', { name: '全局设置' }));
    const identityLine = await screen.findByText(/当前身份：/);
    expect(identityLine).toHaveTextContent('owner');
    await user.click(screen.getByRole('button', { name: '退出工作台' }));
    expect(await screen.findByText('已退出工作台')).toBeInTheDocument();
    expect(service.other).toContainEqual({ path: '/logout', body: undefined });
  });
  it('keeps the page and shows the reason when sign-out fails', async () => {
    service = installService();
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('link', { name: '设置' }));
    await user.click(await screen.findByRole('tab', { name: '全局设置' }));
    const original = fetch;
    vi.stubGlobal('fetch', async (path: string, init?: RequestInit) =>
      path === '/logout'
        ? ({ ok: false, status: 500, json: async () => ({ error: '退出失败' }) } as Response)
        : original(path, init),
    );
    await user.click(await screen.findByRole('button', { name: '退出工作台' }));
    expect(await screen.findByText('退出失败')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });
});
describe('keyboard focus after updates', () => {
  it('keeps focus on a task row that is updated in place', async () => {
    service = installService();
    service.today = { tasks: [task('a', { spentMs: 60000 })], requests: [] };
    renderApp();
    const row = await screen.findByRole('link', { name: /任务 a/ });
    row.focus();
    service.today = { tasks: [task('a', { spentMs: 120000 })], requests: [] };
    await waitFor(() => expect(FakeEventSource.live).toHaveLength(1));
    await act(async () => FakeEventSource.live[0].emit(1));
    await screen.findByText('累计执行 2 分钟');
    expect(screen.getByRole('link', { name: /任务 a/ })).toBe(row);
    expect(row).toHaveFocus();
  });
});
