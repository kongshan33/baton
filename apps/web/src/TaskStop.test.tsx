import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunningView, type RunningTaskDetail } from './components/RunningView';
import { hasPendingStop, TaskStopLookup } from './components/TaskStop';
import { ACTION_TIMEOUT_MS } from './hooks/useAction';
import { httpError, installService, project, renderWithQuery } from './test-helpers';
import type { TaskStopReceipt } from './types';

const active: TaskStopReceipt = {
  projectId: project.id,
  taskId: 't-stop',
  status: 'RUNNING',
  operationId: 'launch:a1',
  attemptId: 'a1',
  version: 'stop-v1',
  accepted: false,
  stopConfirmed: false,
  executionHeld: true,
  state: 'active',
  canCancel: true,
  duplicate: false,
};
const pending: TaskStopReceipt = {
  ...active,
  accepted: true,
  canCancel: false,
  state: 'requested',
};
const stopped: TaskStopReceipt = {
  ...pending,
  status: 'CANCELLED',
  stopConfirmed: true,
  executionHeld: false,
  state: 'stopped',
};

function detail(projectId: string): RunningTaskDetail {
  return {
    task: {
      id: active.taskId,
      projectId,
      goal: '执行 ' + projectId,
      scope: 'src',
      acceptance: ['验收'],
      workspace: 'workspace',
      status: 'RUNNING',
      phase: 'IMPLEMENT',
      version: 1,
      specVersion: 1,
      authorization: { version: 1, source: 'user', workspaces: ['workspace'], actions: ['launch'] },
      activeRun: 'a1',
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: 10,
      maxMs: 100,
      phaseMs: 50,
      maxAttempts: 1,
      repairRounds: 0,
      maxRepairs: 1,
      maxUnits: null,
      units: 0,
      error: null,
    },
    execution: {
      executor: 'agent',
      operationId: 'launch:a1',
      attemptId: 'a1',
      action: 'launch',
      state: 'running',
      stopRequested: false,
      stopConfirmed: false,
      allowedActions: ['tasks_cancel'],
    },
    requests: [],
    attempts: [],
    candidates: [{ id: 'original' }],
  };
}

function open(id = project.id, owner = true) {
  return (
    <RunningView
      actorId="owner"
      owner={owner}
      userConsole
      manage
      project={{ ...project, id }}
      taskId={active.taskId}
      onBack={vi.fn()}
    />
  );
}

function setup(handlers: Parameters<typeof installService>[0]) {
  return installService({
    tasks_get: () => detail(project.id),
    checkpoint_list: () => [],
    task_stop_get: ({ idempotencyKey }) => (idempotencyKey ? pending : active),
    ...handlers,
  });
}

async function prompt() {
  fireEvent.click(await screen.findByRole('button', { name: '更多操作' }));
  fireEvent.click(await screen.findByRole('button', { name: '取消任务' }));
  return screen.getByRole('button', { name: '确定取消' });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('42.5.2 versioned task stop', () => {
  it('uses the stop grant for an inbox task without a separate processing row', async () => {
    const item = detail(project.id);
    item.task.status = 'WAITING_INPUT';
    item.task.activeRun = null;
    item.execution = null;
    item.requests = [
      {
        taskId: item.task.id,
        id: 'r1',
        specVersion: 1,
        status: 'open',
        question: '选择操作',
        answer: null,
      },
    ];
    const grant: TaskStopReceipt = {
      ...active,
      status: 'WAITING_INPUT',
      operationId: null,
      attemptId: null,
      executionHeld: false,
      state: 'inactive',
    };
    const service = setup({
      tasks_get: () => item,
      task_stop_get: ({ idempotencyKey }) =>
        idempotencyKey ? { ...grant, state: 'requested', accepted: true, canCancel: false } : grant,
      task_stop_request: () => ({ ...grant, state: 'requested', accepted: true, canCancel: false }),
    });
    renderWithQuery(
      <RunningView
        actorId="owner"
        owner
        userConsole
        manage
        project={project}
        taskId={item.task.id}
        processing={null}
        onBack={vi.fn()}
      />,
    );
    fireEvent.click(await prompt());
    expect(await screen.findByText('已受理，等待停写确认。')).toBeVisible();
    expect(screen.queryByRole('button', { name: '发送答复' })).toBeNull();
    expect(service.calls).toContainEqual({
      method: 'task_stop_request',
      params: {
        projectId: project.id,
        taskId: item.task.id,
        version: grant.version,
        idempotencyKey: expect.any(String),
      },
    });
  });

  it('reads the original operation after timeout and ignores late success even after a reload', async () => {
    let finish!: (value: TaskStopReceipt) => void;
    const service = setup({
      task_stop_request: () =>
        new Promise<TaskStopReceipt>((resolve) => {
          finish = resolve;
        }),
    });
    const first = renderWithQuery(open());
    const submit = await prompt();
    vi.useFakeTimers();
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(screen.queryByRole('button', { name: '暂停' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }));
    expect(screen.queryByRole('button', { name: '修改契约' })).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACTION_TIMEOUT_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    vi.useRealTimers();
    const writes = service.calls.filter((c) => c.method === 'task_stop_request');
    expect(writes).toHaveLength(1);
    const params = {
      taskId: active.taskId,
      projectId: project.id,
      idempotencyKey: writes[0].params.idempotencyKey,
    };
    expect(writes[0].params).toEqual({ ...params, version: active.version });
    expect(params.idempotencyKey).toEqual(expect.any(String));
    expect(service.calls).toContainEqual({ method: 'task_stop_get', params });
    expect(await screen.findByText(/取消请求超时/)).toBeVisible();
    expect(await screen.findByText('已受理，等待停写确认。')).toBeVisible();
    first.unmount();
    const offset = service.calls.length;
    expect(hasPendingStop('owner', project.id, active.taskId)).toBe(true);
    expect(hasPendingStop('owner', 'other', active.taskId)).toBe(false);
    expect(hasPendingStop('other', project.id, active.taskId)).toBe(false);
    renderWithQuery(
      <TaskStopLookup actorId="owner" projectId={project.id} taskId={active.taskId} />,
    );
    expect(await screen.findByText(/工作区仍被占用/)).toBeVisible();
    expect(service.calls.slice(offset)).toEqual([
      {
        method: 'task_stop_get',
        params,
      },
    ]);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText('workspace')).toBeNull();
    await act(async () => finish(stopped));
    expect(screen.queryByText(/任务已取消/)).toBeNull();
    expect(screen.queryByRole('button', { name: '取消任务' })).toBeNull();
    expect(service.calls.filter((c) => c.method === 'task_stop_request')).toHaveLength(1);
    expect(
      service.calls.some((c) =>
        ['tasks_cancel', 'tasks_resume', 'resolve_action_set'].includes(c.method),
      ),
    ).toBe(false);
  });

  it('reads the task again after a missing receipt without resubmitting', async () => {
    const service = setup({
      task_stop_request: () => {
        throw httpError(503, 'unavailable');
      },
      task_stop_get: ({ idempotencyKey }) => {
        if (idempotencyKey) throw httpError(404, 'missing');
        return active;
      },
    });
    renderWithQuery(open());
    fireEvent.click(await prompt());
    expect(await screen.findByText(/未找到这次取消的回执/)).toBeVisible();
    await waitFor(() =>
      expect(service.calls.filter((c) => c.method === 'task_stop_get')).toHaveLength(3),
    );
    expect(service.calls.filter((c) => c.method === 'task_stop_request')).toHaveLength(1);
    expect(screen.queryByText('已收到取消请求')).toBeNull();
  });

  it.each([403, 409])(
    'rejects a denied or replaced operation (%i) and never reuses its grant',
    async (status) => {
      const service = setup({
        task_stop_request: () => {
          throw httpError(status, 'sensitive');
        },
      });
      renderWithQuery(open());
      fireEvent.click(await prompt());
      expect(
        await screen.findByText(status === 403 ? /没有权限核对/ : /取消目标已变化/),
      ).toBeVisible();
      expect(screen.queryByText(/sensitive/)).toBeNull();
      expect(screen.queryByRole('button', { name: '取消任务' })).toBeNull();
      expect(service.calls.filter((c) => c.method === 'task_stop_request')).toHaveLength(1);
    },
  );

  it('discards a late reply on a project switch and never gives a coordinator the owner action', async () => {
    let finish!: (value: TaskStopReceipt) => void;
    const service = setup({
      task_stop_request: () =>
        new Promise<TaskStopReceipt>((resolve) => {
          finish = resolve;
        }),
    });
    const view = renderWithQuery(open());
    fireEvent.click(await prompt());
    service.handlers.tasks_get = () => detail('other');
    view.rerender(open('other', false));
    await screen.findByRole('heading', { name: '执行 other' });
    await act(async () => finish(stopped));
    expect(screen.queryByRole('region', { name: '停写进度' })).toBeNull();
    expect(screen.queryByRole('button', { name: '取消任务' })).toBeNull();
    expect(
      service.calls.filter((c) => c.method === 'task_stop_get' && c.params.idempotencyKey),
    ).toHaveLength(0);
  });

  it('does not attach a grant from another attempt to the visible execution', async () => {
    setup({ task_stop_get: () => ({ ...active, attemptId: 'a2' }) });
    renderWithQuery(open());
    expect(await screen.findByText(/取消目标已变化/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '取消任务' })).toBeNull();
  });

  it('requires released execution in addition to a terminal task and stop marker', async () => {
    const item = detail(project.id);
    item.task.status = 'CANCELLED';
    item.task.activeRun = null;
    item.execution = {
      ...item.execution!,
      state: 'stopped',
      stopConfirmed: true,
      allowedActions: [],
    };
    setup({ tasks_get: () => item, task_stop_get: () => ({ ...stopped, executionHeld: true }) });
    renderWithQuery(open());
    expect(await screen.findByText(/工作区仍被占用/)).toBeVisible();
    expect(screen.queryByText('已取消')).toBeNull();
    expect(screen.queryByText(/任务已取消/)).toBeNull();
  });
});
