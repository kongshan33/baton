import { act, screen, waitFor } from '@testing-library/react';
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
async function openDialog(user: ReturnType<typeof userEvent.setup>, goal = '给扩展加导出') {
  await user.type(await screen.findByLabelText('用一句话描述目标'), goal);
  await user.click(screen.getByRole('button', { name: '交给 Baton' }));
  return screen.findByRole('dialog', { name: '确认任务' });
}
const fill = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.type(screen.getByLabelText('修改范围'), 'apps/extension');
  await user.type(screen.getByLabelText(/验收条件/), '测试通过{Enter}  构建通过  {Enter}{Enter}');
};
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
  it('copies the goal into the dialog and puts it back on "back"', async () => {
    service = installService();
    const user = userEvent.setup();
    renderApp();
    const dialog = await openDialog(user, '  原始目标  ');
    expect(screen.getByLabelText('目标')).toHaveValue('原始目标');
    expect(screen.getByLabelText('修改范围')).toHaveFocus();
    await user.clear(screen.getByLabelText('目标'));
    await user.type(screen.getByLabelText('目标'), '改过的目标');
    await user.click(screen.getByRole('button', { name: '返回' }));
    expect(dialog).not.toHaveAttribute('open');
    expect(screen.getByLabelText('用一句话描述目标')).toHaveValue('改过的目标');
  });
});
describe('submitting', () => {
  it('sends the confirmed contract, then clears the form and refreshes', async () => {
    service = installService({ tasks_submit: () => ({ id: 'new' }) });
    const user = userEvent.setup();
    renderApp();
    const dialog = await openDialog(user);
    await fill(user);
    await user.click(screen.getByRole('button', { name: '确认并启动' }));
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
    expect(submits()).toEqual([
      {
        method: 'tasks_submit',
        params: {
          projectId: 'p',
          goal: '给扩展加导出',
          scope: 'apps/extension',
          acceptance: ['测试通过', '构建通过'],
          start: true,
          inputId: 'input-1',
        },
      },
    ]);
    expect(await screen.findByText('已提交任务「给扩展加导出」。')).toBeInTheDocument();
    expect(screen.getByLabelText('用一句话描述目标')).toHaveValue('');
    expect(service.calls.filter((c) => c.method === 'today_get').length).toBeGreaterThan(1);
    // The next dialog starts empty.
    await openDialog(user, '另一件事');
    expect(screen.getByLabelText('修改范围')).toHaveValue('');
    expect(screen.getByLabelText(/验收条件/)).toHaveValue('');
  });
  it('reuses the input id when the same content is retried after a failure', async () => {
    let fail = true;
    service = installService({
      tasks_submit: () => {
        if (fail) throw httpError(500, '服务繁忙');
        return {};
      },
    });
    const user = userEvent.setup();
    renderApp();
    await openDialog(user);
    await fill(user);
    await user.click(screen.getByRole('button', { name: '确认并启动' }));
    expect(await screen.findByText('服务繁忙')).toBeInTheDocument();
    expect(screen.getByLabelText('修改范围')).toHaveValue('apps/extension');
    fail = false;
    await user.click(screen.getByRole('button', { name: '确认并启动' }));
    await waitFor(() => expect(submits()).toHaveLength(2));
    expect(submits().map((c) => c.params.inputId)).toEqual(['input-1', 'input-1']);
  });
  it('uses a new input id when the content changed between attempts', async () => {
    let fail = true;
    service = installService({
      tasks_submit: () => {
        if (fail) throw httpError(409, '冲突');
        return {};
      },
    });
    const user = userEvent.setup();
    renderApp();
    await openDialog(user);
    await fill(user);
    await user.click(screen.getByRole('button', { name: '确认并启动' }));
    await screen.findByText('冲突');
    fail = false;
    await user.type(screen.getByLabelText('修改范围'), '/src');
    await user.click(screen.getByRole('button', { name: '确认并启动' }));
    await waitFor(() => expect(submits()).toHaveLength(2));
    expect(submits().map((c) => c.params.inputId)).toEqual(['input-1', 'input-2']);
  });
  it('locks the form while a submission is in flight and refuses to be cancelled', async () => {
    let release!: () => void;
    service = installService({
      tasks_submit: () => new Promise((ok) => (release = () => ok({}))),
    });
    const user = userEvent.setup();
    renderApp();
    const dialog = await openDialog(user);
    await fill(user);
    await user.click(screen.getByRole('button', { name: '确认并启动' }));
    await waitFor(() => expect(screen.getByLabelText('修改范围')).toBeDisabled());
    expect(screen.getByRole('button', { name: '返回' })).toBeDisabled();
    const cancel = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    await act(async () => release());
    await waitFor(() => expect(dialog).not.toHaveAttribute('open'));
    const free = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(free);
    expect(free.defaultPrevented).toBe(false);
  });
});
describe('panels', () => {
  it('lists current project agents and other registered agents separately', async () => {
    service = installService();
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    const dialog = await screen.findByRole('dialog', { name: '项目 Agent' });
    expect(await screen.findByText('codex · 0.169.0 · 开发')).toBeInTheDocument();
    expect(screen.getByText('claude · 2.1.90 · 开发、独立审查')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('其他已注册 Agent（未配置到当前项目）');
    expect(dialog).toHaveTextContent('other · 1 · 开发');
  });
  it('reports an agent lookup failure inside the panel', async () => {
    service = installService({
      agents_list: () => {
        throw httpError(500, '读取 Agent 失败');
      },
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    expect(await screen.findByText('读取 Agent 失败')).toBeInTheDocument();
  });
  it('shows the local identity and signs out', async () => {
    service = installService();
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole('button', { name: '设置' }));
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
    await user.click(await screen.findByRole('button', { name: '设置' }));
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
