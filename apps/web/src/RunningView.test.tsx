import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CircuitBreakWaiverView,
  type CircuitBreakWaiverViewProps,
} from './components/CircuitBreakWaiverView';
import {
  REVISION_STOP_IN_PROGRESS_MESSAGE,
  REVISION_VOID_NOTICE,
  RunningView,
  type RunningCheckpoint,
  type RunningTaskDetail,
} from './components/RunningView';
import { installService, project } from './test-helpers';
import type { NeedsYouItem, Task, TodayProcessing } from './types';

function makeTask(patch: Partial<Task> = {}): Task {
  return {
    id: 't-42',
    projectId: project.id,
    title: '修复登录超时后不跳转',
    goal: '修复登录超时后不跳转',
    scope: 'src/auth/',
    scopePaths: ['src/auth/redirect.ts', 'src/auth/session.ts'],
    acceptance: ['超时后跳回原页面', '保留未提交表单'],
    acceptanceIds: ['AC-1', 'AC-2'],
    workspace: '/tmp/baton/worktrees/t-42',
    status: 'RUNNING',
    phase: 'IMPLEMENT',
    version: 3,
    specVersion: 1,
    authorization: {
      version: 1,
      source: 'user',
      workspaces: ['/tmp/baton/worktrees/t-42'],
      actions: ['launch'],
    },
    activeRun: 'run-1',
    stopRequested: null,
    inputSeq: 0,
    spentMs: 12 * 60_000,
    accountedAt: Date.now(),
    maxMs: 90 * 60_000,
    phaseMs: 30 * 60_000,
    maxAttempts: 5,
    repairRounds: 0,
    maxRepairs: 2,
    maxUnits: null,
    units: 0,
    error: null,
    reassignments: 0,
    maxReassignments: 2,
    repairSwitches: 0,
    ...patch,
  };
}

function makeDetail(patch: Partial<RunningTaskDetail> = {}): RunningTaskDetail {
  return {
    task: makeTask(),
    branch: 'baton/t-42-login-timeout',
    baseCommit: 'a41c9e2',
    requests: [],
    attempts: [],
    candidates: [{ id: 'c-7f3a', tree: '7f3a91d000', specVersion: 1 }],
    routingDecisions: [],
    gateChecks: [],
    ...patch,
  };
}

function renderRunning(
  detail: RunningTaskDetail,
  checkpoints: RunningCheckpoint[] = [],
  extraHandlers: Record<string, (params: Record<string, unknown>) => unknown> = {},
  processing?: TodayProcessing,
  routingItem?: NeedsYouItem,
) {
  const service = installService({
    tasks_get: () => detail,
    task_stop_get: () => ({
      projectId: project.id,
      taskId: detail.task.id,
      version: 'stop-v1',
      operationId: detail.execution?.operationId ?? null,
      attemptId: detail.execution?.attemptId ?? null,
      status: detail.task.status,
      accepted: false,
      stopConfirmed: false,
      executionHeld: !!detail.execution,
      state: detail.execution ? 'active' : 'inactive',
      canCancel: true,
      duplicate: false,
    }),
    checkpoint_list: () => checkpoints,
    integration_models_list: () => [
      {
        integrationId: 'codex',
        kind: 'codex',
        version: '0.172.0',
        modelFamily: 'openai',
        certifiedDeveloper: true,
        quotaState: 'ok',
        models: [{ id: 'gpt-5.3-codex' }],
        customModelAllowed: true,
      },
      {
        integrationId: 'claude',
        kind: 'claude',
        version: '2.1.90',
        modelFamily: 'anthropic',
        certifiedDeveloper: true,
        quotaState: 'ok',
        models: [{ id: 'claude-sonnet-4-6' }],
        customModelAllowed: true,
      },
    ],
    ...extraHandlers,
  });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onBack = vi.fn();
  const onOpenReport = vi.fn();
  const view = render(
    <QueryClientProvider client={qc}>
      <RunningView
        owner
        manage
        userConsole
        taskId={detail.task.id}
        processing={processing}
        routingItem={routingItem}
        project={{ ...project, targetBranch: 'main' }}
        onBack={onBack}
        onOpenReport={onOpenReport}
      />
    </QueryClientProvider>,
  );
  return { ...view, service, onBack, onOpenReport };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it('shows the remaining attempt budget while running', async () => {
  renderRunning(
    makeDetail({
      attemptBudget: {
        infraRetries: 1,
        limit: 6,
        used: 2,
        remaining: 4,
        separate: true,
        infrastructure: 1,
        reserved: true,
        useReserve: false,
        exhausted: false,
      },
    }),
  );
  await userEvent.setup().click(await screen.findByRole('tab', { name: '任务信息' }));
  await userEvent.setup().click(await screen.findByText('时间与执行预算'));
  expect(await screen.findByText(/常规执行剩余 4\/6 次/)).toHaveTextContent(
    '超时及基础设施故障 1 次',
  );
});
it('requires confirmation before adding an attempt', async () => {
  const add = vi.fn(() => ({ taskId: 't-42', status: 'QUEUED' }));
  renderRunning(
    makeDetail({
      task: makeTask({ status: 'FAILED', phase: 'REVIEW', activeRun: null }),
      attemptExtension: { revision: 'bound', remainingMs: 1020000 },
    }),
    [],
    { task_attempt_extend: add },
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: '核对追加条件' }));
  expect(screen.getByText(/剩余约 17 分钟/)).toBeVisible();
  expect(add).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '确认追加 1 次并继续' })).toBeDisabled();
  await user.click(screen.getByRole('checkbox', { name: '同意追加本次执行' }));
  await user.click(screen.getByRole('button', { name: '确认追加 1 次并继续' }));
  expect(add).toHaveBeenCalledExactlyOnceWith({ taskId: 't-42', revision: 'bound' });
  expect(await screen.findByText(/已追加 1 次/)).toBeVisible();
});
describe('42.4.2 original decision', () => {
  const item: NeedsYouItem = {
    projectId: project.id,
    projectName: project.name,
    taskId: 't-42',
    itemId: 'task:t-42',
    requestId: 'req/2',
    kind: 'question',
    summary: '第二个问题',
    noticeSummary: '待答复',
    link: '/?project=p&task=t-42',
    createdAt: 123,
  };
  const task = makeTask({ status: 'WAITING_INPUT', activeRun: null });
  const first = {
    id: 'req/1',
    question: '第一个问题',
    options: ['答复一'],
    taskId: task.id,
    specVersion: 1,
    status: 'open' as const,
    answer: null,
  };
  const second = { ...first, id: 'req/2', question: '第二个问题', options: ['答复二'] };

  it('keeps an open request discoverable when the task is DONE without enabling an answer', async () => {
    renderRunning(
      makeDetail({ task: { ...task, status: 'DONE' }, requests: [first, second] }),
      [],
      {},
      undefined,
      item,
    );
    expect(await screen.findByText('第二个问题')).toBeVisible();
    expect(screen.queryByText('第一个问题')).toBeNull();
    expect(screen.getByText(/任务已结束，当前不能答复/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '答复二' })).toBeNull();
  });

  it('binds a reply to the selected request even if it is not first', async () => {
    const { service } = renderRunning(
      makeDetail({ task, requests: [first, second] }),
      [],
      { tasks_answer: () => ({ answered: true }) },
      undefined,
      item,
    );
    const card = await screen.findByTestId('decision-need-card');
    expect(card).toHaveAttribute('data-request-id', item.requestId);
    expect(screen.queryByText('第一个问题')).toBeNull();
    await userEvent.setup().click(await screen.findByRole('button', { name: '答复协调者' }));
    await userEvent.setup().click(within(card).getByRole('button', { name: '答复二' }));
    expect(service.calls.filter((call) => call.method === 'tasks_answer')).toEqual([
      { method: 'tasks_answer', params: { taskId: task.id, requestId: second.id, text: '答复二' } },
    ]);
  });

  it.each([{ status: 'answered' as const }, { specVersion: 2 }, { taskId: 'other' }])(
    'does not switch a stale item to another open request %o',
    async (patch) => {
      renderRunning(
        makeDetail({ task, requests: [first, { ...second, ...patch }] }),
        [],
        {},
        undefined,
        item,
      );
      expect(await screen.findByText(/原事项已处理、已变化/)).toBeVisible();
      expect(screen.queryByTestId('decision-need-card')).toBeNull();
    },
  );
});

describe('RunningView (Task 29.3 & 37.4)', () => {
  it('fetches adjudication requests when the waiver URL opens without a task prop', async () => {
    const detail = makeDetail({
      requests: [
        {
          id: 'cb',
          taskId: 't-42',
          question: '需要人工接管',
          answer: null,
          status: 'open',
          specVersion: 1,
          kind: 'circuit_broken',
        },
      ],
    });
    const service = installService({ tasks_get: () => detail });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <CircuitBreakWaiverView taskId="t-42" projectId="p" />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('需要人工接管')).toBeInTheDocument();
    expect(service.calls).toContainEqual({ method: 'tasks_get', params: { taskId: 't-42' } });
  });

  it('shows the checkout command and closes a manually handed-off task', async () => {
    const detail = makeDetail({
      task: makeTask({ status: 'PAUSED', activeRun: null, handedOffBranch: 'baton/manual' }),
    });
    const stop = {
      projectId: project.id,
      taskId: detail.task.id,
      operationId: null,
      attemptId: null,
      version: 'stop-v1',
      status: 'PAUSED',
      accepted: false,
      stopConfirmed: false,
      executionHeld: false,
      state: 'inactive',
      canCancel: true,
      duplicate: false,
    };
    const closed = {
      ...stop,
      status: 'CANCELLED',
      canCancel: false,
      accepted: true,
      stopConfirmed: true,
      state: 'stopped',
    };
    const { service } = renderRunning(detail, [], {
      task_stop_get: ({ idempotencyKey }) => (idempotencyKey ? closed : stop),
      task_stop_request: () => {
        detail.task = makeTask({ status: 'CANCELLED', activeRun: null });
        return closed;
      },
    });
    expect(await screen.findByDisplayValue('git checkout baton/manual')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '继续' })).not.toBeInTheDocument();
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: '我已手动处理完，取消此任务' }));
    expect(service.calls.some((c) => c.method === 'task_stop_request')).toBe(false);
    await userEvent.setup().click(screen.getByRole('button', { name: '确定取消' }));
    expect(service.calls).toContainEqual({
      method: 'task_stop_request',
      params: {
        projectId: project.id,
        taskId: 't-42',
        version: 'stop-v1',
        idempotencyKey: expect.any(String),
      },
    });
    expect(await screen.findByText('已确认停写，任务已取消')).toBeVisible();
    expect(service.calls.some((c) => c.method === 'tasks_cancel')).toBe(false);
  });

  it('shows both branch names with matching icons, including generated identifiers', async () => {
    renderRunning(makeDetail({ branch: 'baton/t-42' }));
    await userEvent.setup().click(await screen.findByRole('tab', { name: '任务信息' }));
    await userEvent.setup().click(await screen.findByText('工作区与候选'));
    const workspace = within(await screen.findByTestId('workspace-section'));
    for (const name of ['main', 'baton/t-42']) {
      const branch = workspace.getByText(name);
      expect(branch).toBeVisible();
      expect(branch.parentElement?.querySelector('svg')).toBeInTheDocument();
    }
    expect(workspace.queryByText('查看分支标识')).toBeNull();
  });

  it('renders branch, worktree, candidate identity, and "无路由记录" when no routing decisions exist', async () => {
    renderRunning(makeDetail({ routingDecisions: [] }));

    await screen.findByRole('heading', { name: '修复登录超时后不跳转' });
    await userEvent.setup().click(await screen.findByRole('tab', { name: '任务信息' }));
    await userEvent.setup().click(await screen.findByText('工作区与候选'));
    await userEvent.setup().click(await screen.findByText('派工与换人'));
    const ws = screen.getByTestId('workspace-section');
    expect(ws).toHaveTextContent('baton/t-42-login-timeout');
    expect(ws).toHaveTextContent('/tmp/baton/worktrees/t-42');
    expect(ws).toHaveTextContent('c-7f3a');
    expect(screen.getByTestId('no-routing-record')).toHaveTextContent('无路由记录');
  });

  it('highlights routing deviation from user preference and distinguishes repair handoff vs fault reassignment', async () => {
    renderRunning(
      makeDetail({
        task: makeTask({ repairRounds: 1, repairSwitches: 1, reassignments: 1 }),
        routingDecisions: [
          {
            id: 'rd-1',
            phase: 'IMPLEMENT',
            chosen: 'acp',
            effectiveModel: 'default',
            requestedPreference: { integrationId: 'codex', model: 'gpt-5.3-codex' },
            deviatedFromUserChoice: true,
            deviationReason: 'quota_limited',
            createdAt: 1000,
          },
          {
            id: 'rd-2',
            phase: 'REVIEW',
            chosen: 'claude',
            deviatedFromUserChoice: false,
            createdAt: 2000,
          },
        ],
        repairRouting: [
          {
            round: 2,
            action: 'SWITCH_HETEROGENEOUS_DEVELOPER',
            targetHarness: 'claude',
            reason: 'same blocking failure repeated',
          },
        ],
        developerHistory: [
          {
            integrationId: 'codex',
            runId: 'run-0',
            failureKind: 'quota',
            replacedBy: 'acp',
            at: 1000,
          },
        ],
      }),
    );

    await userEvent.setup().click(await screen.findByRole('tab', { name: '任务信息' }));
    const routingSection = screen.getByTestId('routing-section');
    const summary = routingSection.querySelector('summary')!;
    expect(summary).toHaveTextContent('acp');
    expect(summary).toHaveTextContent('Claude');
    expect(summary.querySelector('img')).toBeInTheDocument();
    expect(summary).not.toHaveTextContent('codex');
    await userEvent.setup().click(summary);
    expect(within(routingSection).getByText('已偏离用户指定')).toBeVisible();
    expect(within(routingSection).getByText('原指定工具额度受限')).toBeVisible();
    expect(routingSection).toHaveTextContent('原指定：codex / gpt-5.3-codex');
    expect(routingSection).toHaveTextContent('原指定工具额度受限');
    expect(within(routingSection).queryByText('派工依据')).toBeNull();
    expect(routingSection.querySelector('[data-routing-phase="REPAIR"]')).toBeNull();
    expect(routingSection.querySelector('[data-routing-phase="REVIEW"]')).toHaveTextContent(
      'Claude',
    );

    // Repair handoff vs fault reassignment distinction (37.4)
    const dist = screen.getByTestId('handoff-vs-reassign');
    expect(dist).toHaveTextContent('修复换人（质量/审查触发）· 1 次');
    expect(dist).toHaveTextContent('切换异构开发者');
    expect(dist).toHaveTextContent('故障改派（R4 额度/认证故障）· 1/2 次');
    expect(dist).toHaveTextContent('codex（额度受限）→ acp');
  });

  it('renders invalid_model recovery card and dispatches use_default and change_model actions', async () => {
    const user = userEvent.setup();
    const { service } = renderRunning(
      makeDetail({
        task: makeTask({
          status: 'WAITING_INPUT',
          error: 'invalid_model: gpt-nonexistent not found',
          developerPreference: { integrationId: 'codex', model: 'gpt-nonexistent' },
        }),
        attempts: [
          {
            runId: 'run-bad',
            phase: 'IMPLEMENT',
            status: 'stopped',
            driver: { name: 'codex', version: '0.172.0', provider: null, model: 'gpt-nonexistent' },
            failureKind: 'invalid_model',
          },
        ],
      }),
      [],
      {
        developer_model_recover: () => ({ ok: true }),
      },
    );

    await userEvent.setup().click(await screen.findByRole('button', { name: '核对模型' }));
    const card = await screen.findByTestId('invalid-model-card');
    expect(card).toHaveTextContent('gpt-nonexistent');

    await user.click(within(card).getByRole('button', { name: '改回工具默认模型并重试' }));
    await waitFor(() => {
      expect(service.calls).toContainEqual({
        method: 'developer_model_recover',
        params: { taskId: 't-42', action: 'use_default' },
      });
    });

    await user.click(within(card).getByRole('button', { name: '更换开发模型' }));
    const picker = await screen.findByTestId('change-model-panel');
    await user.selectOptions(within(picker).getByLabelText('选择开发工具'), 'claude');
    await user.type(within(picker).getByLabelText('新模型 ID'), 'claude-sonnet-4-6');
    await user.click(within(picker).getByRole('button', { name: '确认更换并重试' }));

    await waitFor(() => {
      expect(service.calls).toContainEqual({
        method: 'developer_model_recover',
        params: {
          taskId: 't-42',
          action: 'change_model',
          integrationId: 'claude',
          model: 'claude-sonnet-4-6',
        },
      });
    });
  });

  it('handles contract revision preview, spec_version N->N+1, REVISION_VOID_NOTICE, and disables cancel during stop_requested window', async () => {
    const user = userEvent.setup();
    const previewResponse = {
      revision: {
        id: 'rev-1',
        taskId: 't-42',
        state: 'pending' as const,
        baseSpecVersion: 1,
      },
      preview: {
        revisionId: 'rev-1',
        taskId: 't-42',
        state: 'pending',
        voidNotice: REVISION_VOID_NOTICE,
        specVersion: { from: 1, to: 2 },
        fieldDiff: {
          scopePaths: {
            from: ['src/auth/redirect.ts'],
            to: ['src/auth/redirect.ts', 'src/auth/legacy.ts'],
            added: ['src/auth/legacy.ts'],
            removed: [],
          },
        },
        ineligibleEvidence: {
          checkRunIds: ['chk-1'],
          reviewIds: ['rev-9'],
          approvalIds: [],
        },
        requiresStop: true,
      },
      previewDigest: 'digest-abc',
    };

    const detail = makeDetail();
    const { service, unmount } = renderRunning(detail, [], {
      contract_revision_create: () => {
        detail.activeRevision = previewResponse;
        return previewResponse.revision;
      },
      contract_revision_confirm: () => ({ ok: true }),
    });

    await screen.findByRole('heading', { name: '修复登录超时后不跳转' });
    await userEvent.setup().click(await screen.findByRole('button', { name: '更多操作' }));
    await user.click(screen.getByRole('button', { name: '修改契约' }));

    const panel = screen.getByTestId('revision-panel');
    expect(screen.getByTestId('revision-void-notice')).toHaveTextContent(REVISION_VOID_NOTICE);

    fireEvent.change(within(panel).getByLabelText('新增范围路径'), {
      target: { value: 'src/auth/legacy.ts' },
    });
    fireEvent.change(within(panel).getByLabelText('AC-1'), { target: { value: '更新验收' } });
    await user.click(within(panel).getByRole('button', { name: '删除 AC-2' }));
    await user.click(within(panel).getByRole('button', { name: '预览修改影响' }));

    const preview = await screen.findByTestId('revision-preview');
    expect(preview).toHaveTextContent('v1 → v2');
    expect(
      service.calls.find((c) => c.method === 'contract_revision_create')?.params.diff,
    ).toMatchObject({
      acceptance: { edit: [{ id: 'AC-1', text: '更新验收' }], remove: ['AC-2'] },
    });
    expect(preview).toHaveTextContent('检查 chk-1');
    expect(preview).toHaveTextContent('审查 rev-9');

    await user.click(within(preview).getByRole('button', { name: '确认修改契约' }));
    await waitFor(() => {
      expect(service.calls.some((c) => c.method === 'contract_revision_confirm')).toBe(true);
    });
    unmount();

    // Now render during stop_requested window: banner shown and "取消修改" disabled with explanation
    const stopping = renderRunning(
      makeDetail({
        task: makeTask({ stopRequested: 'contract_revision' }),
        activeRevision: {
          ...previewResponse,
          revision: { ...previewResponse.revision, state: 'applying', stopStatus: 'requested' },
        },
      }),
    );

    const banner = await screen.findByTestId('revision-stop-banner');
    expect(banner).toHaveTextContent('正在停止以应用契约修改');
    const cancelBtn = screen.getByRole('button', { name: '取消修改' });
    expect(cancelBtn).toBeDisabled();
    expect(screen.getByTestId('revision-panel')).toHaveTextContent(
      REVISION_STOP_IN_PROGRESS_MESSAGE,
    );
    stopping.unmount();
    const timeout = renderRunning(
      makeDetail({
        activeRevision: {
          ...previewResponse,
          revision: { ...previewResponse.revision, state: 'applying', stopStatus: 'timed_out' },
        },
      }),
      [],
      { contract_revision_retry_stop: () => ({}) },
    );
    expect(await screen.findByRole('button', { name: '取消本次修改' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: '重试停止' }));
    expect(timeout.service.calls).toContainEqual({
      method: 'contract_revision_retry_stop',
      params: { revisionId: 'rev-1' },
    });
  });

  it('handles scope violation actions: 扩大范围 and 拒绝扩大 (scope_violation_reject)', async () => {
    const user = userEvent.setup();
    const { service } = renderRunning(
      makeDetail({
        task: makeTask({ status: 'WAITING_INPUT' }),
        requests: [
          {
            id: 'req-scope',
            taskId: 't-42',
            question: '改动超出声明范围：src/auth/legacy.ts',
            answer: null,
            status: 'open',
            specVersion: 1,
            kind: 'scope_violation',
            meta: { files: ['src/auth/legacy.ts'] },
          },
        ],
      }),
      [],
      {
        scope_violation_reject: () => ({ ok: true }),
      },
    );

    await userEvent.setup().click(await screen.findByRole('button', { name: '核对范围变化' }));
    const scopeCard = await screen.findByTestId('scope-violation-card');
    expect(scopeCard).toHaveTextContent('src/auth/legacy.ts');

    // Expand scope opens revision panel prefilled
    await user.click(within(scopeCard).getByRole('button', { name: '扩大范围' }));
    const revPanel = screen.getByTestId('revision-panel');
    expect(within(revPanel).getByLabelText('新增范围路径')).toHaveValue('src/auth/legacy.ts');

    // Reject scope calls scope_violation_reject
    await user.click(within(scopeCard).getByRole('button', { name: '拒绝扩大' }));
    await waitFor(() => {
      expect(service.calls).toContainEqual({
        method: 'scope_violation_reject',
        params: { taskId: 't-42' },
      });
    });
  });

  it('renders turn checkpoints, missing badge, two-point diff comparison, and rollback', async () => {
    const user = userEvent.setup();
    const checkpoints: RunningCheckpoint[] = [
      {
        taskId: 't-42',
        n: 1,
        kind: 'turn',
        commit: '1111111aaaa',
        status: 'ok',
        createdAt: Date.now() - 60_000,
      },
      {
        taskId: 't-42',
        n: 2,
        kind: 'turn',
        commit: null,
        status: 'missing',
        reason: 'git write-tree failed',
        createdAt: Date.now() - 30_000,
      },
      {
        taskId: 't-42',
        n: 3,
        kind: 'turn',
        commit: '3333333cccc',
        status: 'ok',
        createdAt: Date.now(),
      },
    ];

    const { service } = renderRunning(makeDetail(), checkpoints, {
      checkpoint_diff: () => ({ diff: '+ export const ok = true;' }),
      checkpoint_rollback: () => ({ ok: true }),
    });

    await userEvent.setup().click(await screen.findByRole('tab', { name: '任务信息' }));
    await userEvent.setup().click(await screen.findByText('逐回合检查点'));
    const section = await screen.findByTestId('checkpoints-section');
    expect(section).toHaveTextContent('检查点缺失');
    expect(within(section).getByLabelText('选择检查点 #2')).toBeDisabled();

    // Select #1 and #3 to compare
    await user.click(within(section).getByLabelText('选择检查点 #1'));
    await user.click(within(section).getByLabelText('选择检查点 #3'));
    await user.click(within(section).getByRole('button', { name: '比较检查点 #1 → #3' }));

    const diffViewer = await screen.findByTestId('checkpoint-diff-viewer');
    expect(diffViewer).toHaveTextContent('+ export const ok = true;');
    expect(service.calls).toContainEqual({
      method: 'checkpoint_diff',
      params: { taskId: 't-42', fromCommit: '1111111aaaa', toCommit: '3333333cccc' },
    });

    // Rollback to checkpoint #1
    const row1 = section.querySelector('[data-checkpoint="1"]') as HTMLElement;
    await user.click(within(row1).getByRole('button', { name: '回滚到检查点' }));
    const confirmDialog = screen.getByRole('alertdialog', { name: '确认回滚到检查点' });
    await user.click(within(confirmDialog).getByRole('button', { name: '确认回滚' }));

    await waitFor(() => {
      expect(
        service.calls.some(
          (c) =>
            c.method === 'checkpoint_rollback' &&
            c.params.taskId === 't-42' &&
            c.params.targetN === 1,
        ),
      ).toBe(true);
    });
  });

  it.each([
    '验收条件 AC-1 (multiply-boundary) 缺少测试执行记录。',
    '盲测 boundary-suite 缺少当前候选的通过结果。',
  ])(
    'shows the open contract evidence blocker despite green ordinary checks: %s',
    async (question) => {
      renderRunning(
        makeDetail({
          task: makeTask({ status: 'WAITING_INPUT', phase: 'VERIFY' }),
          requests: [
            {
              id: 'req',
              taskId: 't-42',
              kind: 'blocker',
              status: 'open',
              specVersion: 1,
              answer: null,
              question,
              meta: { gateLevel: 'GATE_3_SANDBOX_TEST' },
            },
          ],
          gateChecks: [
            {
              id: 'check',
              gateLevel: 'GATE_3_SANDBOX_TEST',
              ruleId: 'gate3.check:unit',
              status: 'PASS',
              summary: 'ordinary tests passed',
            },
          ],
        }),
      );
      const strip = await screen.findByTestId('gate-status-strip');
      const gate = strip.querySelector('[data-gate-level="GATE_3_SANDBOX_TEST"]');
      expect(gate).toHaveTextContent('缺少证据');
      expect(gate).toHaveTextContent(question);
      expect(gate).not.toHaveTextContent('PASS');
    },
  );

  it('withholds passing labels when review independence falls short or gate receipts are incomplete', async () => {
    renderRunning(
      makeDetail({
        task: makeTask({ phase: 'REVIEW' }),
        verification: {
          specVersion: 1,
          candidateId: 'c-7f3a',
          checks: [],
          baseline: [],
          acceptance: [],
          review: {
            required: 'L3',
            expected: 1,
            actual: ['L2'],
            reports: [{ id: 'review', independent: true, level: 'L2', verdict: 'pass' }],
          },
          gates: [{ gateLevel: 'GATE_3_SANDBOX_TEST', status: 'MISSING' }],
        },
        gateChecks: [
          {
            id: 'check',
            gateLevel: 'GATE_3_SANDBOX_TEST',
            ruleId: 'gate3.check:unit',
            status: 'PASS',
            summary: 'unit passed',
          },
        ],
      }),
    );
    await userEvent.setup().click(await screen.findByRole('tab', { name: '证据' }));
    const strip = screen.getByTestId('gate-status-strip');
    expect(
      strip.querySelector('[data-gate-level="GATE_3_SANDBOX_TEST"] summary'),
    ).toHaveTextContent('缺少证据');
    expect(strip).toHaveTextContent('独立性不足');
    expect(strip).not.toHaveTextContent('已通过');
  });

  it('shows the exact blocked compatibility surface in Gate 1', async () => {
    const question = 'settings.py · default:retry_count.attempts · 默认值变更未获授权';
    renderRunning(
      makeDetail({
        task: makeTask({ status: 'WAITING_INPUT' }),
        requests: [
          {
            id: 'scope',
            taskId: 't-42',
            kind: 'blocker',
            status: 'open',
            specVersion: 1,
            answer: null,
            question,
            meta: { gateLevel: 'GATE_1_BOUNDARY' },
          },
        ],
      }),
    );
    const strip = await screen.findByTestId('gate-status-strip');
    const gate = strip.querySelector('[data-gate-level="GATE_1_BOUNDARY"]');
    expect(gate).toHaveTextContent('已阻断');
    expect(gate).toHaveTextContent(question);
  });

  it('keeps the QA phase current even before the test-authoring details arrive', async () => {
    renderRunning(makeDetail({ task: makeTask({ phase: 'AUTHOR_TESTS', status: 'RUNNING' }) }));
    const pipe = await screen.findByRole('list', { name: '阶段进度条' });
    expect(pipe.querySelectorAll('[role="listitem"]')).toHaveLength(6);
    const current = pipe.querySelector('[aria-current="step"]');
    expect(current).toHaveAttribute('data-phase', 'AUTHOR_TESTS');
    expect(current).toHaveTextContent('先红测试');
  });

  it('renders v0.8 AUTHOR_TESTS phase bar, Gate 1/2/3 live badges, and distinguishes environment ERROR from candidate FAIL', async () => {
    renderRunning(
      makeDetail({
        task: makeTask({ riskLevel: 'high', phase: 'VERIFY' }),
        authorTests: { enabled: true, status: 'red_verified' },
        gateChecks: [
          {
            id: 'g1',
            gateLevel: 'GATE_1_BOUNDARY',
            ruleId: 'gate1.scope_boundary',
            status: 'PASS',
            summary: '边界检查通过',
          },
          {
            id: 'g2',
            gateLevel: 'GATE_2_SEMANTIC',
            ruleId: 'ast_suppression',
            status: 'FAIL',
            summary: '发现禁止的 @ts-ignore',
          },
          {
            id: 'g3',
            gateLevel: 'GATE_3_SANDBOX_TEST',
            ruleId: 'unit_test',
            status: 'ERROR',
            errorKind: 'cache_missing',
            summary: '依赖缓存缺失，未执行测试',
          },
        ],
      }),
    );

    await screen.findByText('先红测试');
    expect(screen.getByText('初始必红已校验')).toBeInTheDocument();

    await userEvent.setup().click(await screen.findByRole('tab', { name: '证据' }));
    const strip = screen.getByTestId('gate-status-strip');
    const gates = within(strip);
    const user = userEvent.setup();
    await user.click(gates.getByText('边界与防作弊'));
    expect(gates.getByText('改动范围')).toBeVisible();
    expect(gates.getByText('g1')).not.toBeVisible();
    await user.click(gates.getByText('改动范围'));
    expect(gates.getByText('gate1.scope_boundary')).toBeVisible();
    expect(gates.getByText('g1')).toBeVisible();
    await user.click(gates.getByText('改动范围'));
    expect(gates.getByText('g1')).not.toBeVisible();
    await user.click(gates.getByText('语义与契约'));
    expect(gates.getByText('发现禁止的 @ts-ignore')).toBeVisible();
    expect(gates.getByText('g2')).not.toBeVisible();
    expect(strip.querySelector('[data-gate-level="GATE_1_BOUNDARY"]')).toHaveTextContent('PASS');
    expect(strip.querySelector('[data-gate-level="GATE_2_SEMANTIC"]')).toHaveTextContent(
      'FAIL · 候选失败',
    );
    expect(strip.querySelector('[data-gate-level="GATE_3_SANDBOX_TEST"]')).toHaveTextContent(
      'ERROR · 环境错误',
    );
    expect(strip.querySelector('[data-gate-level="GATE_3_SANDBOX_TEST"]')).toHaveTextContent(
      '环境错误（非候选代码失败）：依赖缓存缺失',
    );
    expect(screen.getByTestId('error-fail-distinction')).toHaveTextContent(
      '环境 ERROR（1 项，不归咎于候选代码）',
    );
  });
});

describe('CircuitBreakWaiverView (Task 37.3)', () => {
  function renderWaiver(props: Partial<CircuitBreakWaiverViewProps> = {}, handlers = {}) {
    const service = installService({
      circuit_break_extend: () => ({ extended: true }),
      circuit_break_handoff: (p) => ({ branch: p.branch }),
      circuit_break_abandon: () => ({ status: 'FAILED' }),
      deps_cache_build: () => ({ jobId: 'job-1' }),
      waiver_issue: () => ({ decisionId: 'dec-w1' }),
      ...handlers,
    });
    const onResolved = vi.fn();
    const onOpenRevise = vi.fn();
    const view = render(
      <CircuitBreakWaiverView
        taskId="t-42"
        projectId={project.id}
        task={{
          id: 't-42',
          goal: '修复登录超时',
          status: 'WAITING_INPUT',
          specVersion: 2,
          repairRounds: 2,
          maxRepairs: 2,
          circuitBreakExtended: false,
        }}
        onResolved={onResolved}
        onOpenRevise={onOpenRevise}
        {...props}
      />,
    );
    return { ...view, service, onResolved, onOpenRevise };
  }

  it('handles all 3 circuit break exits and disables extend when already used once', async () => {
    const user = userEvent.setup();
    const { service, unmount } = renderWaiver({
      circuitBreak: {
        summary: '连续 2 轮修复仍存在阻塞项 F-1',
        repairRounds: 2,
        maxRepairs: 2,
        alreadyExtended: false,
      },
    });

    const card = screen.getByTestId('circuit-break-card');
    expect(card).toHaveTextContent('高风险 · 计 1 次介入 · 限 1 次');

    // 1. Extend
    await user.click(within(card).getByRole('button', { name: '追加一轮' }));
    await waitFor(() => {
      expect(service.calls.some((c) => c.method === 'circuit_break_extend')).toBe(true);
    });

    // 2. Handoff
    const branchInput = within(card).getByLabelText('导出接管分支名');
    expect(branchInput).toHaveValue('');
    expect(branchInput).toHaveAttribute('placeholder', '留空按任务自动命名');
    await user.clear(branchInput);
    await user.type(branchInput, 'baton/manual-t-42');
    await user.click(within(card).getByRole('button', { name: '导出分支接管' }));
    await waitFor(() => {
      expect(service.calls).toContainEqual({
        method: 'circuit_break_handoff',
        params: { taskId: 't-42', branch: 'baton/manual-t-42' },
      });
    });

    // 3. Abandon
    await user.click(within(card).getByRole('button', { name: '放弃' }));
    const confirm = screen.getByRole('alertdialog', { name: '确认放弃任务' });
    await user.click(within(confirm).getByRole('button', { name: '确认放弃' }));
    await waitFor(() => {
      expect(service.calls).toContainEqual({
        method: 'circuit_break_abandon',
        params: { taskId: 't-42' },
      });
    });
    unmount();

    // Already extended disables extend button with reason
    renderWaiver({
      circuitBreak: {
        summary: '再次熔断',
        repairRounds: 3,
        maxRepairs: 3,
        alreadyExtended: true,
      },
    });
    expect(screen.getByRole('button', { name: '追加一轮' })).toBeDisabled();
    expect(screen.getByTestId('circuit-break-card')).toHaveTextContent(
      '本任务已使用过一次追加机会',
    );
  });

  it('routes dependency decisions to the inbox without exposing a legacy preview or direct build', async () => {
    const service = installService({
      tasks_get: () =>
        makeDetail({
          dependencyApproval: {
            ecosystem: 'npm',
            lockfileHash: 'sha256-lock-abc123',
            sbomDiff: [{ name: 'zod', change: 'added', toVersion: '3.24.0' }],
          },
        }),
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <CircuitBreakWaiverView taskId="t-42" projectId={project.id} />
      </QueryClientProvider>,
    );
    const card = await screen.findByTestId('dependency-sbom-card');
    expect(card).not.toHaveTextContent(/zod|sha256-lock/);
    expect(within(card).queryByRole('button')).toBeNull();
    expect(within(card).getByRole('link', { name: '查看最新待办' })).toHaveAttribute(
      'href',
      '/?project=p&view=needs',
    );
    expect(service.calls.some((c) => c.method === 'deps_cache_build')).toBe(false);
  });

  it('issues hunk-bound Waiver (waiver_issue) or opens contract revision on ESCALATE', async () => {
    const user = userEvent.setup();
    const { service, onOpenRevise } = renderWaiver({
      escalations: [
        {
          id: 'esc-1',
          ruleId: 'protected_path_edit',
          gateLevel: 'GATE_1_BOUNDARY',
          summary: '修改了受保护的认证中间件',
          offending: [{ file: 'src/auth/middleware.ts', line: 42, hunkHash: 'hunk-9f8e7d' }],
        },
      ],
    });

    const card = screen.getByTestId('escalate-waiver-card');
    expect(card).toHaveTextContent('src/auth/middleware.ts:42');
    expect(card).toHaveTextContent('hunk:hunk-9f8e7d');

    // Test "修改契约并升版" callback
    await user.click(within(card).getByRole('button', { name: '修改契约并升版' }));
    expect(onOpenRevise).toHaveBeenCalledWith(['src/auth/middleware.ts']);

    // Test hunk-bound waiver issuance
    await user.type(
      within(card).getByLabelText('豁免原因 src/auth/middleware.ts'),
      '需要补充超时重定向白名单校验',
    );
    await user.click(within(card).getByRole('button', { name: '签发 hunk 豁免' }));

    await waitFor(() => {
      expect(
        service.calls.some(
          (c) =>
            c.method === 'waiver_issue' &&
            c.params.taskId === 't-42' &&
            c.params.ruleId === 'protected_path_edit' &&
            c.params.file === 'src/auth/middleware.ts' &&
            c.params.hunkHash === 'hunk-9f8e7d' &&
            c.params.reason === '需要补充超时重定向白名单校验',
        ),
      ).toBe(true);
    });
    expect(await screen.findByText(/已签发豁免 · dec-w1/)).toBeInTheDocument();
  });

  it('validates empty waiver reason with aria-invalid + aria-describedby and renders Empty when idle', async () => {
    const user = userEvent.setup();
    const { unmount } = renderWaiver({
      escalations: [
        {
          id: 'esc-empty',
          ruleId: 'protected_path_edit',
          summary: '修改了受保护文件',
          offending: [{ file: 'src/auth/guard.ts', line: 10, hunkHash: 'hunk-empty' }],
        },
      ],
    });
    const input = screen.getByLabelText('豁免原因 src/auth/guard.ts');
    await user.click(screen.getByRole('button', { name: '签发 hunk 豁免' }));
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const errId = input.getAttribute('aria-describedby');
    expect(errId).toBeTruthy();
    expect(document.getElementById(errId!)).toHaveTextContent('请填写豁免原因');
    unmount();

    renderWaiver({ circuitBreak: null, hasDependency: false, escalations: [] });
    expect(screen.getByText('当前没有待处理的熔断、依赖审批或豁免仲裁事项。')).toBeInTheDocument();
  });

  it('uses native <dialog> for revision drawer with backdrop/cancel guards and field validation', async () => {
    const user = userEvent.setup();
    const { unmount } = renderRunning(makeDetail());
    await screen.findByRole('heading', { name: '修复登录超时后不跳转' });
    await user.click(await screen.findByRole('button', { name: '更多操作' }));
    await user.click(screen.getByRole('button', { name: '修改契约' }));

    const dialog = screen.getByTestId('revision-panel');
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog).toHaveAttribute('open');

    // Previewing without edits shows accessible field validation error
    await user.click(within(dialog).getByRole('button', { name: '预览修改影响' }));
    const goalInput = within(dialog).getByLabelText('修改任务目标');
    expect(goalInput).toHaveAttribute('aria-invalid', 'true');
    const errId = goalInput.getAttribute('aria-describedby');
    expect(errId).toBeTruthy();
    expect(document.getElementById(errId!)).toHaveTextContent('请至少修改一项契约内容后再预览');

    // Backdrop click closes when no activeRevision
    fireEvent.click(dialog);
    expect(screen.queryByTestId('revision-panel')).toBeNull();
    unmount();

    // When activeRevision is truthy, cancel event and backdrop click are blocked
    renderRunning(
      makeDetail({
        activeRevision: {
          revision: { id: 'rev-lock', taskId: 't-42', state: 'pending', baseSpecVersion: 1 },
          preview: {
            revisionId: 'rev-lock',
            taskId: 't-42',
            state: 'pending',
            voidNotice: REVISION_VOID_NOTICE,
            specVersion: { from: 1, to: 2 },
            fieldDiff: {},
            ineligibleEvidence: { checkRunIds: [], reviewIds: [], approvalIds: [] },
            requiresStop: false,
          },
          previewDigest: 'digest-lock',
        },
      }),
    );
    const lockedDialog = await screen.findByTestId('revision-panel');
    expect(lockedDialog.tagName).toBe('DIALOG');
    expect(lockedDialog).toHaveAttribute('open');
    fireEvent(lockedDialog, new Event('cancel', { cancelable: true }));
    fireEvent.click(lockedDialog);
    expect(screen.getByTestId('revision-panel')).toBeInTheDocument();
  });
});

describe('42.4.2 processing details', () => {
  const row: TodayProcessing = {
    key: 'task:t-42',
    kind: 'processing',
    projectId: 'p',
    taskId: 't-42',
    title: '登录超时',
    summary: '正在处理登录回跳',
    path: '/?project=p&running=t-42',
    updatedAt: 123,
    status: 'RUNNING',
    phase: 'IMPLEMENT',
    stopPending: false,
    canCancel: true,
    mergeEntryId: null,
  };
  const execution: NonNullable<RunningTaskDetail['execution']> = {
    operationId: 'op1',
    attemptId: 'a1',
    executor: 'agent',
    action: 'launch',
    state: 'running',
    stopConfirmed: false,
    stopRequested: false,
    allowedActions: ['tasks_cancel'],
  };
  it('reads changes only on expansion and only between the original candidate trees', async () => {
    const base = 'a'.repeat(40),
      tree = 'b'.repeat(40);
    const { service } = renderRunning(
      makeDetail({
        execution,
        candidates: [
          { id: 'c1', specVersion: 1, base, tree, createdAt: 42 },
          { id: 'base-only', specVersion: 1, base, tree: base, purpose: 'baseline' },
          { id: 'old', specVersion: 0, base, tree: base },
        ],
      }),
      [],
      { checkpoint_diff: () => ({ diff: '+ restoreLogin()' }) },
      row,
    );
    await screen.findByText(row.summary);
    expect(service.calls.some((c) => c.method === 'checkpoint_diff')).toBe(false);
    await userEvent.setup().click(await screen.findByRole('tab', { name: '证据' }));
    await userEvent.setup().click(screen.getByText('查看本次改动'));
    expect(await screen.findByText('+ restoreLogin()')).toBeVisible();
    expect(service.calls.filter((c) => c.method === 'checkpoint_diff')).toEqual([
      { method: 'checkpoint_diff', params: { taskId: 't-42', fromCommit: base, toCommit: tree } },
    ]);
  });

  it.each([
    { canCancel: false },
    { stopPending: true },
    { mergeEntryId: 'entry-1' },
    { projectId: 'other' },
    { taskId: 'other' },
    { phase: 'REVIEW' as const },
  ])('does not reuse an absent or mismatched cancellation grant %o', async (delta) => {
    const { service } = renderRunning(makeDetail({ execution }), [], {}, { ...row, ...delta });
    await screen.findByRole('heading', { name: '修复登录超时后不跳转' });
    await userEvent.setup().click(await screen.findByRole('button', { name: '更多操作' }));
    expect(screen.queryByRole('button', { name: '取消任务' })).toBeNull();
    expect(
      service.calls.some((c) => c.method === 'tasks_cancel' || c.method === 'task_stop_request'),
    ).toBe(false);
  });

  it('requires confirmation and does not count waiting for stop as finished', async () => {
    const { service } = renderRunning(makeDetail({ execution }), [], {}, row);
    const user = userEvent.setup();
    await userEvent.setup().click(await screen.findByRole('button', { name: '更多操作' }));
    await user.click(await screen.findByRole('button', { name: '取消任务' }));
    const dialog = screen.getByRole('dialog', { name: '请求取消任务？' });
    expect(dialog).toHaveTextContent('等待所有执行者停止写入');
    await user.click(within(dialog).getByRole('button', { name: '不取消' }));
    expect(
      service.calls.some((c) => c.method === 'tasks_cancel' || c.method === 'task_stop_request'),
    ).toBe(false);
  });
});
