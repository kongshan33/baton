import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { DraftWorkspace } from './components/DraftLanding';
import { ACTION_TIMEOUT_MS } from './hooks/useAction';
import { buildConsolePageUrl, readConsolePage } from './navigate';
import {
  FakeEventSource,
  httpError,
  installService,
  owner,
  project,
  renderApp,
  renderWithQuery,
  type Service,
} from './test-helpers';
import type { DraftPrefill, DraftProgress } from './types';

const revision = 'a'.repeat(64);
const marker = 'b'.repeat(64);
const identity = () =>
  ({
    ...owner,
    role: 'owner',
    identity: 'user',
    via: 'command_center',
    channelClass: 'local',
  }) as const;
const locator = { projectId: 'p', taskId: 'original', revision };
const link = '/?project=p&handoff=original&revision=' + revision;
const quickLink = '/?project=p&prefill=' + marker;
const prefill: DraftPrefill = {
  projectId: 'p',
  inputId: 'quick:12345678',
  intent: 'complete',
  goal: '修复导出',
  attachments: [{ name: 'notes.txt', text: '保留格式' }],
};
const progress = (taskId = 'original'): DraftProgress => ({
  handoff: {
    ...locator,
    taskId,
    shortId: 'B7D2',
    state: 'DRAFT',
    path: '/?project=p&handoff=' + taskId + '&revision=' + revision,
  },
  needsYou: false,
  summary: { acceptanceCount: 2, scopePathCount: 1 },
});
const calls = (service: Service, method: string) =>
  service.calls.filter((call) => call.method === method).map((call) => call.params);
function land(url: string, overrides: Partial<Service['handlers']> = {}) {
  history.replaceState(null, '', url);
  const service = installService({
    identity,
    draft_resolve: ({ taskId }) => progress(String(taskId)),
    draft_prefill_take: () => prefill,
    ...overrides,
  });
  renderApp();
  return service;
}
afterEach(() => {
  history.replaceState(null, '', '/');
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('42.2.1 draft receipts', () => {
  it('retains edits while checking agent eligibility and refreshes on return', async () => {
    const service = installService({
      agents_list: () => [],
      integrations_discover: () => [{ kind: 'codex', path: '/bin/codex', binding: 'v1' }],
    });
    const onRefresh = vi.fn();
    const user = userEvent.setup();
    renderWithQuery(
      <DraftWorkspace
        identity={identity()}
        project={project}
        onRefresh={onRefresh}
        onBack={vi.fn()}
      >
        {(repair) => (
          <>
            <input aria-label="编辑中的目标" />
            <button type="button" onClick={() => repair('agents')}>
              检查资格
            </button>
          </>
        )}
      </DraftWorkspace>,
    );
    const input = screen.getByLabelText('编辑中的目标');
    await user.type(input, '修改导出样式');
    await user.click(screen.getByRole('button', { name: '检查资格' }));
    expect(input).not.toBeVisible();
    expect(await screen.findByRole('button', { name: '添加 Codex' })).toBeVisible();
    expect(calls(service, 'integrations_register_builtin')).toEqual([]);
    expect(calls(service, 'integrations_certify')).toEqual([]);
    await user.click(screen.getByRole('button', { name: '返回草稿并重新检查' }));
    expect(screen.getByLabelText('编辑中的目标')).toHaveValue('修改导出样式');
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
  it('keeps the previously verified editor mounted through notification resync', async () => {
    const service = land('/?project=p&draft=original&itemId=question&needKind=open_question', {
      needs_you_list: () => ({
        items: [
          {
            itemId: 'question',
            projectId: 'p',
            kind: 'open_question',
            taskId: 'original',
            createdAt: 1000,
            link: '/?project=p&draft=original',
            summary: '问题',
            noticeSummary: '问题',
            projectName: 'Libitu',
          },
        ],
        nextCursor: null,
      }),
    });
    const view = await screen.findByTestId('draft-view');
    const stream = FakeEventSource.live[0];
    act(() => stream.onerror?.());
    expect(view).not.toBeVisible();
    await act(async () => stream.open());
    await waitFor(() => expect(view).toBeVisible());
    expect(calls(service, 'tasks_draft_start')).toEqual([]);
  });
  it('links a verified post-start handoff to its pending action, without reopening the draft', async () => {
    const service = land(link, {
      draft_resolve: () => ({
        ...progress(),
        handoff: { ...progress().handoff, state: 'WAITING_INPUT' },
      }),
    });
    expect(await screen.findByRole('link', { name: '查看待办' })).toHaveAttribute(
      'href',
      '/?project=p&running=original',
    );
    expect(calls(service, 'draft_get')).toEqual([]);
    expect(calls(service, 'tasks_draft_start')).toEqual([]);
  });
  it('keeps the original revision through the first draft read', async () => {
    const service = land(link, {
      draft_get: () => {
        throw httpError(409, 'changed');
      },
    });
    await waitFor(() => expect(calls(service, 'draft_get')).toHaveLength(1));
    expect(calls(service, 'draft_resolve')).toEqual([locator]);
    expect(calls(service, 'draft_get')).toEqual([
      { projectId: 'p', taskId: 'original', expectedRevision: revision },
    ]);
    expect(calls(service, 'tasks_draft_start')).toEqual([]);
    expect(buildConsolePageUrl({ kind: 'home' })).toBe('/?project=p');
  });
  it.each([
    link + '&project=p',
    link + '&handoff=other',
    link + '&revision=' + revision,
    link + '&draft=new',
    link + '&prefill=' + marker,
    link + '&view=agents',
    link + '&inputId=x',
    '?handoff=original',
    '?project=p&revision=' + revision,
    '?project=p&handoff=t&revision=x',
    quickLink + '&prefill=' + marker,
    quickLink + '&goal=from-url',
    quickLink + '&task=other',
  ])('refuses ambiguous or incomplete landing %s', (url) => {
    expect(readConsolePage(url.split('?')[1])).toEqual({ kind: 'home', invalidEntry: true });
  });
  it.each([link, quickLink])('does not create a new session for %s', async (url) => {
    const service = land(url, {
      identity: () => {
        throw httpError(401, 'login required');
      },
    });
    await screen.findByText('这个入口已失效');
    expect(service.other).toEqual([]);
    expect(service.calls.map((call) => call.method)).toEqual(['identity']);
  });
  it('does not substitute the last project when access is missing', async () => {
    const service = land(link.replace('project=p', 'project=other'));
    await screen.findByText('这个入口已失效');
    expect(calls(service, 'draft_resolve')).toEqual([]);
    expect(calls(service, 'today_get')).toEqual([]);
  });
  it('does not grant access to a non-Web identity', async () => {
    const service = land(link, { identity: () => ({ ...identity(), via: 'mcp' }) });
    await screen.findByText('这个入口已失效');
    expect(calls(service, 'draft_resolve')).toEqual([]);
    expect(calls(service, 'draft_get')).toEqual([]);
  });
  it.each([403, 409])('does not open another version after HTTP %s', async (code) => {
    const service = land(link, {
      draft_resolve: () => {
        throw httpError(code, 'private server detail');
      },
    });
    await screen.findByText('这个入口已失效');
    expect(screen.queryByText('private server detail')).toBeNull();
    expect(calls(service, 'draft_get')).toEqual([]);
    await userEvent.setup().click(screen.getByRole('button', { name: '返回今天' }));
    expect(location.search).toBe('?project=p');
  });
  it('requires a selection on a short ID collision and resolves only that version', async () => {
    const service = land('/?project=p', {
      draft_lookup: () => ({ matches: [progress('first'), progress('second')] }),
    });
    const user = userEvent.setup();
    const historyLink = await screen.findByRole('link', { name: '全部任务' });
    expect(screen.queryByText('按短号找回草稿')).toBeNull();
    await user.click(historyLink);
    await user.click(await screen.findByText('按短号找回草稿'));
    await user.type(screen.getByLabelText('草稿短号'), 'b7d2');
    await user.click(screen.getByRole('button', { name: '查找草稿' }));
    const selected = await screen.findByRole('button', { name: /second/ });
    expect(calls(service, 'draft_lookup')).toEqual([{ projectId: 'p', shortId: 'B7D2' }]);
    expect(calls(service, 'draft_resolve')).toEqual([]);
    await user.click(selected);
    await waitFor(() =>
      expect(calls(service, 'draft_resolve')).toEqual([{ ...locator, taskId: 'second' }]),
    );
    expect(location.search).toBe(progress('second').handoff.path.slice(1));
  });
});

describe('42.2.2 single-use quick input', () => {
  it('takes once under StrictMode, preserves edits offline and submits only the visible text on confirmation', async () => {
    history.replaceState(null, '', quickLink);
    const service = installService({
      identity,
      draft_prefill_take: () => prefill,
      tasks_submit: () => ({ id: 'created' }),
    });
    renderWithQuery(
      <StrictMode>
        <App />
      </StrictMode>,
    );
    const input = await screen.findByRole('textbox', { name: '将要发送的目标与上下文' });
    expect(input).toHaveValue('修复导出\n\nnotes.txt\n保留格式');
    const button = screen.getByRole('button', { name: '确认创建草稿' });
    const editor = userEvent.setup();
    await editor.type(input, '。');
    const stream = FakeEventSource.live[0];
    act(() => stream.onerror?.());
    expect(button).toBeDisabled();
    await act(async () => stream.open());
    await waitFor(() => expect(button).toBeEnabled());
    expect(input).toHaveValue('修复导出\n\nnotes.txt\n保留格式。');
    expect(calls(service, 'draft_prefill_take')).toEqual([{ projectId: 'p', marker }]);
    expect(calls(service, 'tasks_submit')).toEqual([]);
    await editor.click(button);
    await waitFor(() => expect(location.search).toBe('?project=p&draft=created'));
    expect(calls(service, 'tasks_submit')).toEqual([
      { projectId: 'p', inputId: prefill.inputId, goal: '修复导出\n\nnotes.txt\n保留格式。' },
    ]);
    expect(calls(service, 'tasks_draft_start')).toEqual([]);
    expect(
      JSON.stringify([localStorage, sessionStorage, location.href, history.state]),
    ).not.toMatch(/notes\.txt|保留格式|quick:12345678/);
  });
  it('offers a safe fallback on 410 without retrying take', async () => {
    const service = land(quickLink, {
      draft_prefill_take: () => {
        throw httpError(410, 'expired');
      },
    });
    await screen.findByText('快速输入已过期或已取出');
    await userEvent.setup().click(screen.getByRole('button', { name: '返回今天' }));
    expect(location.search).toBe('?project=p');
    expect(calls(service, 'draft_prefill_take')).toHaveLength(1);
    expect(calls(service, 'tasks_submit')).toEqual([]);
  });
  it('blocks retry until the latest lookup rules out a pending input', async () => {
    const service = land(quickLink, {
      tasks_submit: () => {
        throw httpError(503, 'offline');
      },
      baton_task_status: () => ({ found: false, pending: false }),
    });
    const user = userEvent.setup();
    const submit = await screen.findByRole('button', { name: '确认创建草稿' });
    await user.click(submit);
    await screen.findByText(/暂未查到任务/);
    expect(submit).toBeEnabled();
    service.handlers.baton_task_status = () => ({ found: false, pending: true });
    await user.click(submit);
    await screen.findByText(/原输入仍在等待取出/);
    expect(submit).toBeDisabled();
    expect(calls(service, 'tasks_submit')).toHaveLength(2);
    expect(calls(service, 'tasks_submit')[1]).toEqual(calls(service, 'tasks_submit')[0]);
  });
  it('honors cancellation of unsaved navigation', async () => {
    const service = land(quickLink);
    await screen.findByText('核对快速输入');
    const user = userEvent.setup();
    await user.click(screen.getByRole('link', { name: '今天' }));
    const firstDialog = await screen.findByRole('dialog', { name: '放弃未保存的内容？' });
    expect(within(firstDialog).getByText(/放弃这次快速输入/)).toBeVisible();
    await user.click(within(firstDialog).getByRole('button', { name: '继续编辑' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('textbox', { name: '将要发送的目标与上下文' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: '取消' }));
    const secondDialog = await screen.findByRole('dialog', { name: '放弃未保存的内容？' });
    await user.click(within(secondDialog).getByRole('button', { name: '放弃并离开' }));
    await waitFor(() => expect(location.search).toBe('?project=p'));
    expect(calls(service, 'tasks_submit')).toEqual([]);
  });
  it('queries the original input after a timeout, without resubmitting or opening automatically', async () => {
    const service = land(quickLink, {
      tasks_submit: () => new Promise(() => {}),
      baton_task_status: () => ({ found: true, ...progress() }),
    });
    const submit = await screen.findByRole('button', { name: '确认创建草稿' });
    vi.useFakeTimers();
    fireEvent.click(submit);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACTION_TIMEOUT_MS);
    });
    vi.useRealTimers();
    await screen.findByRole('button', { name: '查看草稿' });
    expect(calls(service, 'baton_task_status')).toEqual([
      { projectId: 'p', inputId: prefill.inputId, source: 'quick' },
    ]);
    expect(calls(service, 'tasks_submit')).toHaveLength(1);
    expect(calls(service, 'draft_resolve')).toEqual([]);
    expect(calls(service, 'draft_get')).toEqual([]);
  });
});

it('protects a changed quick retry when a late first submission already owns the input ID', async () => {
  const user = userEvent.setup();
  let first = true;
  const service = land(quickLink, {
    tasks_submit: () => {
      throw httpError(409, 'submission_identity_conflict');
    },
    baton_task_status: () => {
      if (first) {
        first = false;
        return { found: false, pending: false };
      }
      return { found: true, ...progress() };
    },
  });
  const submit = await screen.findByRole('button', { name: '确认创建草稿' });
  await user.click(submit);
  await waitFor(() => expect(submit).toBeEnabled());
  const input = screen.getByRole('textbox', { name: '将要发送的目标与上下文' });
  await user.type(input, ' revised');
  await user.click(submit);
  const found = await screen.findByRole('button', { name: '查看草稿' });
  expect(screen.getByText(/无法确认上面的修改已保存/)).toBeVisible();
  await user.click(found);
  const confirmModal = await screen.findByRole('dialog', { name: '放弃未保存的内容？' });
  await user.click(within(confirmModal).getByRole('button', { name: '继续编辑' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(input).toHaveValue('修复导出\n\nnotes.txt\n保留格式 revised');
  expect(calls(service, 'tasks_submit')).toHaveLength(2);
  expect(calls(service, 'draft_resolve')).toHaveLength(0);
});
