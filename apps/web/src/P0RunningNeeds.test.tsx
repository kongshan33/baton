import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunningView, type RunningTaskDetail } from './components/RunningView';
import { installService, project, renderApp, httpError } from './test-helpers';
import { needHref } from './model';
import type { Task, NeedsYouItem, ResolveAction, ResolveReceipt } from './types';

function makeTask(patch: Partial<Task> = {}): Task {
  return {
    id: 't-p0',
    projectId: project.id,
    title: '支持用户导出审计日志',
    goal: '支持用户导出审计日志',
    scope: 'src/audit/',
    scopePaths: ['src/audit/export.ts'],
    acceptance: ['支持 CSV 导出', '权限校验生效'],
    acceptanceIds: ['AC-1', 'AC-2'],
    workspace: '/tmp/baton/worktrees/t-p0',
    status: 'WAITING_INPUT',
    phase: 'REVIEW',
    version: 4,
    specVersion: 1,
    authorization: {
      version: 1,
      source: 'user',
      workspaces: ['/tmp/baton/worktrees/t-p0'],
      actions: ['launch'],
    },
    activeRun: null,
    stopRequested: null,
    inputSeq: 0,
    spentMs: 8 * 60_000,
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
    branch: 'baton/t-p0',
    baseCommit: 'abc1234',
    requests: [],
    attempts: [],
    candidates: [{ id: 'c-99', tree: '99aa88bb00', specVersion: 1 }],
    routingDecisions: [],
    gateChecks: [],
    ...patch,
  };
}

function renderRunning(
  detail: RunningTaskDetail,
  extraHandlers: Record<string, (params: Record<string, unknown>) => unknown> = {},
) {
  const service = installService({
    tasks_get: () => detail,
    checkpoint_list: () => [],
    tasks_answer: () => ({ answered: true }),
    tasks_approve: () => ({ approved: true }),
    tasks_resume: () => ({ resumed: true }),
    ...extraHandlers,
  });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onBack = vi.fn();
  const onOpenReport = vi.fn();
  const onOpenAgents = vi.fn();

  const view = render(
    <QueryClientProvider client={qc}>
      <RunningView
        owner
        manage
        userConsole
        taskId={detail.task.id}
        project={project}
        onBack={onBack}
        onOpenReport={onOpenReport}
        onOpenAgents={onOpenAgents}
      />
    </QueryClientProvider>,
  );
  return { ...view, service, onBack, onOpenReport, onOpenAgents };
}

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

describe('RunningView P0-2 Unified Needs You Decision Cards', () => {
  it.each(['option', 'text'])('answers a generic open request once via %s', async (mode) => {
    const user = userEvent.setup();
    const { service, onOpenAgents } = renderRunning(
      makeDetail({
        task: makeTask({ status: 'WAITING_INPUT', phase: 'IMPLEMENT' }),
        requests: [
          {
            id: 'req-generic-1',
            taskId: 't-p0',
            question: 'No qualified QA_Author integration with verified qa_write_scope capability.',
            answer: null,
            status: 'open',
            specVersion: 1,
            kind: 'blocker',
            options: ['等待认证后重试', '跳过高危 QA 检查'],
          },
        ],
      }),
    );

    const card = await screen.findByTestId('decision-need-card');
    await userEvent.setup().click(await screen.findByRole('button', { name: '答复协调者' }));
    expect(card).toHaveTextContent('需要你决定');
    expect(card).toHaveTextContent('No qualified QA_Author');

    // Send button is disabled when input is empty
    const sendBtn = within(card).getByRole('button', { name: '发送答复' });
    expect(sendBtn).toBeDisabled();

    // Agent context link is shown when question mentions QA / Agent / quota
    const agentsBtn = within(card).getByRole('button', { name: '查看 Agent 状态' });
    await user.click(agentsBtn);
    expect(onOpenAgents).toHaveBeenCalledTimes(1);

    if (mode === 'option') {
      await user.click(within(card).getByRole('button', { name: '等待认证后重试' }));
      await waitFor(() => {
        expect(service.calls).toContainEqual({
          method: 'tasks_answer',
          params: {
            taskId: 't-p0',
            requestId: 'req-generic-1',
            text: '等待认证后重试',
          },
        });
      });

      expect(within(card).getByRole('button', { name: '等待认证后重试' })).toBeDisabled();
      return;
    }
    const input = within(card).getByLabelText('输入答复');
    await user.type(input, '已补充 QA 认证，继续执行');
    expect(sendBtn).toBeEnabled();
    await user.click(sendBtn);

    await waitFor(() => {
      expect(service.calls).toContainEqual({
        method: 'tasks_answer',
        params: {
          taskId: 't-p0',
          requestId: 'req-generic-1',
          text: '已补充 QA 认证，继续执行',
        },
      });
    });
  });

  it('uses legacy reviewer prose only for navigation and never infers a same-source waiver', async () => {
    const user = userEvent.setup();
    const { service, onOpenAgents } = renderRunning(
      makeDetail({
        task: makeTask({ status: 'WAITING_INPUT', phase: 'REVIEW' }),
        requests: [
          {
            id: 'req-no-rev',
            taskId: 't-p0',
            question:
              'No qualified independent reviewer; author self-review cannot satisfy this gate.\n- claude uses the same harness as the author',
            answer: null,
            status: 'open',
            specVersion: 1,
            kind: 'blocker',
          },
        ],
      }),
    );

    const card = await screen.findByTestId('decision-need-card');
    await userEvent.setup().click(await screen.findByRole('button', { name: '答复协调者' }));
    expect(card).toHaveTextContent('需要你决定');
    expect(card).toHaveTextContent('No qualified independent reviewer');

    await user.click(within(card).getByRole('button', { name: '查看 Agent 状态' }));
    expect(onOpenAgents).toHaveBeenCalledTimes(1);
    expect(within(card).queryByRole('button', { name: /允许同源审查/ })).toBeNull();
    expect(
      service.calls.some((c) => ['review_settings_set', 'tasks_answer'].includes(c.method)),
    ).toBe(false);
  });

  it.each(['approve', 'changes'])(
    'binds a human acceptance decision to the current request (%s)',
    async (mode) => {
      const user = userEvent.setup();
      const { service } = renderRunning(
        makeDetail({
          task: makeTask({ status: 'WAITING_INPUT', phase: 'FINALIZE', riskLevel: 'high' }),
          humanAcceptance: {
            required: true,
            candidateId: 'c-99',
            approved: false,
          },
          requests: [
            {
              id: 'req-accept',
              taskId: 't-p0',
              question: 'Human acceptance required for candidate c-99',
              answer: null,
              status: 'open',
              specVersion: 1,
              kind: 'acceptance',
            },
          ],
        }),
      );

      const card = await screen.findByTestId('human-acceptance-need-card');
      expect(card).toHaveTextContent('需要你决定');
      expect(card).toHaveTextContent('c-99');

      if (mode === 'approve') {
        await userEvent.setup().click(await screen.findByRole('button', { name: '核对并验收' }));
        expect(within(card).getByRole('button', { name: '确认验收通过' })).toBeDisabled();
        await user.click(within(card).getByRole('checkbox', { name: /已逐项核对/ }));
        await user.click(within(card).getByRole('button', { name: '确认验收通过' }));
        await waitFor(() => {
          expect(service.calls).toContainEqual({
            method: 'tasks_approve',
            params: {
              taskId: 't-p0',
              candidateId: 'c-99',
              requestId: 'req-accept',
              source: 'command_center',
            },
          });
        });
        expect(service.calls.some((c) => c.method === 'tasks_answer')).toBe(false);

        expect(within(card).queryByRole('button', { name: '要求修改' })).toBeNull();
        expect(within(card).getByRole('button', { name: '返回' })).toBeDisabled();
        return;
      }
      await user.click(within(card).getByRole('button', { name: '要求修改' }));
      const input = within(card).getByLabelText('修改意见');
      await user.type(input, '请补充空列表导出边界测试');
      await user.click(within(card).getByRole('button', { name: '发送修改意见' }));

      await waitFor(() => {
        expect(service.calls).toContainEqual({
          method: 'tasks_answer',
          params: {
            taskId: 't-p0',
            requestId: 'req-accept',
            text: '请补充空列表导出边界测试',
          },
        });
      });
    },
  );

  it.each(['FINALIZE', 'IMPLEMENT'] as const)(
    'does not manufacture approval or resume from WAITING_INPUT in %s',
    async (phase) => {
      const { service } = renderRunning(makeDetail({ task: makeTask({ phase }), requests: [] }));
      expect(await screen.findByText(/没有可用的处理动作/)).toBeVisible();
      expect(screen.queryByRole('button', { name: '确认验收通过' })).toBeNull();
      expect(screen.queryByRole('button', { name: '继续推进' })).toBeNull();
      expect(service.calls.some((c) => ['tasks_approve', 'tasks_resume'].includes(c.method))).toBe(
        false,
      );
    },
  );
});

const consoleOwner = {
  id: 'u',
  role: 'owner',
  identity: 'user',
  via: 'command_center',
  projects: ['p'],
};
const item: NeedsYouItem = {
  projectId: project.id,
  projectName: project.name,
  taskId: 't-p0',
  itemId: 'task:t-p0',
  link: '/?project=p&task=t-p0',
  kind: 'question',
  summary: '请核对审查资格',
  noticeSummary: '派工受阻',
  createdAt: 123,
  retry: { action: 'retry_routing', requestId: 'r/1', decisionId: 'd+1', reason: 'no_eligible' },
};
const blocked = () =>
  makeDetail({
    requests: [
      {
        id: 'r/1',
        taskId: 't-p0',
        question: '没有合格的独立审查者',
        status: 'open',
        answer: null,
        specVersion: 1,
        kind: 'blocker',
        meta: { ...item.retry, phase: 'REVIEW' },
      },
    ],
  });

const target = { projectId: 'p', taskId: 't-p0', itemId: item.itemId, requestId: 'r/1' };
const retryDetail: ResolveAction = {
  ...target,
  kind: 'routing',
  path: needHref(item),
  returnId: 'original',
  version: 'current',
  candidateId: 'c-99',
  roles: [],
  canRetryRouting: true,
  canContinueAfterPass: false,
  blockedBy: null,
  dependency: null,
  queueOnly: false,
};
const retryReceipt: ResolveReceipt = {
  ...target,
  ticket: 'original-ticket',
  action: 'retry_routing',
  duplicate: true,
  attemptId: null,
  certification: 'none',
  continuation: 'requeued',
  dependency: 'none',
  buildJobId: null,
};

describe('41.4.3 Web decision origin', () => {
  it.each([
    '/?project=p&task=t-p0&itemId=task%3At-p0',
    needHref(item) + '&requestId=other',
    needHref(item) + '&running=other',
    needHref(item) + '&task=other',
  ])(
    'does not upgrade an incomplete or ambiguous notification to a current decision %s',
    async (url) => {
      history.replaceState(null, '', url);
      const service = installService({
        identity: () => consoleOwner,
        tasks_get: blocked,
        resolve_action_get: () => retryDetail,
      });
      service.needs = [item];
      renderApp();
      expect(await screen.findByText(/原事项已处理、已变化/)).toBeVisible();
      expect(
        service.calls.some((c) => ['tasks_get', 'resolve_action_get'].includes(c.method)),
      ).toBe(false);
    },
  );
  it('resolves a complete generic task notification to the original request', async () => {
    history.replaceState(null, '', needHref(item).replace('running=', 'task='));
    const service = installService({
      identity: () => consoleOwner,
      tasks_get: blocked,
      checkpoint_list: () => [],
      resolve_action_get: () => retryDetail,
    });
    service.needs = [item];
    renderApp();
    expect(await screen.findByRole('button', { name: '重试派工' })).toBeEnabled();
    expect(service.calls.find((c) => c.method === 'resolve_action_get')?.params).toEqual(target);
    expect(new URLSearchParams(location.search).get('running')).toBe('t-p0');
  });
  it('leaves a running task read-only for cancellation without execution metadata', async () => {
    renderRunning(makeDetail({ task: makeTask({ status: 'RUNNING' }) }));
    await screen.findByRole('heading', { name: '支持用户导出审计日志' });
    expect(screen.queryByRole('button', { name: '取消任务' })).toBeNull();
  });

  it('deduplicates pages, preserves request identity through reload and fleet, and refreshes a duplicate acknowledgement', async () => {
    history.replaceState(null, '', '/?project=p');
    let resolved = false;
    const service = installService({
      identity: () => consoleOwner,
      needs_you_list: ({ cursor }) => ({
        items: resolved ? [] : [item],
        nextCursor: cursor || resolved ? null : 'next',
      }),
      tasks_get: () =>
        resolved ? makeDetail({ task: makeTask({ status: 'QUEUED' }) }) : blocked(),
      checkpoint_list: () => [],
      resolve_action_get: ({ returnId }) => ({
        ...retryDetail,
        version: returnId ? 'fresh' : 'current',
      }),
      resolve_receipt_get: () => retryReceipt,
      resolve_action_set: () => {
        resolved = true;
        return retryReceipt;
      },
    });
    const user = userEvent.setup();
    const view = renderApp();
    await user.click(await screen.findByRole('link', { name: '去处理' }));
    await screen.findByRole('button', { name: '重试派工' });
    const params = new URLSearchParams(location.search);
    expect(Object.fromEntries(params)).toMatchObject({
      project: 'p',
      itemId: 'task:t-p0',
      running: 't-p0',
      decisionId: 'd+1',
      requestId: 'r/1',
      needAt: '123',
    });
    expect(
      service.calls.some((c) => c.method === 'needs_you_list' && c.params.cursor === 'next'),
    ).toBe(true);
    view.unmount();
    renderApp();
    await user.click(await screen.findByRole('button', { name: '前往 Agent 舰队' }));
    expect(new URLSearchParams(location.search).get('itemId')).toBe(item.itemId);
    await user.click(await screen.findByRole('button', { name: /返回任务/ }));
    await waitFor(() => expect(new URLSearchParams(location.search).get('running')).toBe('t-p0'));
    params.set('returnId', 'original');
    expect(Object.fromEntries(new URLSearchParams(location.search))).toEqual(
      Object.fromEntries(params),
    );
    expect(
      service.calls.some(
        (c) => c.method === 'resolve_action_get' && c.params.returnId === 'original',
      ),
    ).toBe(true);
    expect(screen.queryByText(/仅本任务允许同源/)).toBeNull();
    await user.click(await screen.findByRole('button', { name: '重试派工' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '重试派工' })).toBeNull());
    expect(service.calls.filter((c) => c.method === 'resolve_action_set')).toEqual([
      {
        method: 'resolve_action_set',
        params: {
          ...target,
          version: 'fresh',
          action: 'retry_routing',
          idempotencyKey: expect.any(String),
        },
      },
    ]);
    expect(service.calls.some((c) => c.method === 'tasks_resume')).toBe(false);
    expect(screen.queryByText(/已启动任务/)).toBeNull();
    expect(await screen.findByText(/已读回原操作/)).toBeVisible();
    await user.click(await screen.findByRole('button', { name: '查看任务进度' }));
    expect(await screen.findByText(/排队中|等待调度/)).toBeVisible();
  });

  it('rejects a stale submit and does not bind the same task item to a replacement decision', async () => {
    history.replaceState(null, '', needHref(item));
    const service = installService({
      identity: () => consoleOwner,
      tasks_get: blocked,
      checkpoint_list: () => [],
      resolve_action_get: () => retryDetail,
      resolve_action_set: () => {
        service.needs = [{ ...item, retry: { ...item.retry!, requestId: 'r2', decisionId: 'd2' } }];
        throw httpError(409, 'stale');
      },
    });
    service.needs = [item];
    renderApp();
    await userEvent.setup().click(await screen.findByRole('button', { name: '重试派工' }));
    expect(await screen.findByText(/原事项已处理、已变化/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '重试派工' })).toBeNull();
    expect(service.calls.filter((c) => c.method === 'resolve_action_set')).toHaveLength(1);
    await userEvent.setup().click(screen.getByRole('button', { name: '查看最新待办' }));
    expect((await screen.findByRole('link', { name: '去处理' })).getAttribute('href')).toContain(
      'requestId=r2',
    );
  });

  it.each(['coordinator', 'decision', 'spec'] as const)(
    'withholds actions on a mismatched %s',
    async (mismatch) => {
      history.replaceState(null, '', needHref(item));
      const detail = blocked();
      if (mismatch === 'decision') detail.requests[0].meta!.decisionId = 'changed';
      if (mismatch === 'spec') detail.requests[0].specVersion = 2;
      const service = installService({
        identity: () => ({
          ...consoleOwner,
          role: mismatch === 'coordinator' ? 'coordinator' : 'owner',
        }),
        tasks_get: () => detail,
        checkpoint_list: () => [],
      });
      service.needs = [item];
      renderApp();
      expect(await screen.findByRole('region', { name: '派工受阻' })).toBeVisible();
      expect(screen.queryByRole('button', { name: '重试派工' })).toBeNull();
      expect(screen.queryByText(/仅本任务允许同源/)).toBeNull();
    },
  );

  it('never opens a task under a different project or item', async () => {
    history.replaceState(null, '', needHref({ ...item, projectId: 'other' }));
    const service = installService({ identity: () => consoleOwner, tasks_get: blocked });
    service.needs = [item];
    renderApp();
    expect(await screen.findByText(/原事项已处理、已变化/)).toBeVisible();
    expect(service.calls.some((c) => c.method === 'tasks_get')).toBe(false);
    expect(screen.queryByRole('button', { name: '重试派工' })).toBeNull();
  });

  it('refreshes a rejected submission without turning it into a generic resume', async () => {
    history.replaceState(null, '', needHref(item));
    const service = installService({
      identity: () => consoleOwner,
      tasks_get: blocked,
      checkpoint_list: () => [],
      resolve_action_get: () => retryDetail,
      resolve_action_set: () => {
        throw httpError(409, 'stale');
      },
    });
    service.needs = [item];
    renderApp();
    await userEvent.setup().click(await screen.findByRole('button', { name: '重试派工' }));
    expect(await screen.findByText(/请刷新并核对最新待办/)).toBeVisible();
    expect(service.calls.some((c) => c.method === 'tasks_resume')).toBe(false);
    expect(service.calls.filter((c) => c.method === 'resolve_action_set')).toEqual([
      {
        method: 'resolve_action_set',
        params: {
          ...target,
          version: 'current',
          action: 'retry_routing',
          idempotencyKey: expect.any(String),
        },
      },
    ]);
    expect(service.calls.filter((c) => c.method === 'needs_you_list').length).toBeGreaterThan(1);
  });

  it('returns from settings only after checking the original locator and clears prior choices', async () => {
    const user = userEvent.setup();
    history.replaceState(null, '', needHref(item));
    const service = installService({
      identity: () => consoleOwner,
      tasks_get: blocked,
      checkpoint_list: () => [],
      resolve_action_get: ({ returnId }) => ({
        ...retryDetail,
        version: returnId ? 'fresh' : 'initial',
        canRetryRouting: false,
        canContinueAfterPass: true,
        roles: [
          {
            roleKey: returnId ? 'fresh-key' : 'old-key',
            integrationId: 'claude',
            version: '2',
            role: 'reviewer',
            reason: 'identity_changed',
            status: 'expired',
            canRetry: true,
            expectedCertificationRuns: 1,
            mayConsumeModelQuota: true,
          },
        ],
      }),
    });
    service.needs = [item];
    renderApp();
    const control = () => screen.findByRole('checkbox', { name: '复验通过后继续本次派工' });
    await user.click(await control());
    await user.click(screen.getByRole('button', { name: '前往设置' }));
    expect(Object.fromEntries(new URLSearchParams(location.search))).toEqual({
      project: 'p',
      view: 'settings',
      itemId: item.itemId,
      needTask: item.taskId,
      requestId: 'r/1',
      returnId: 'original',
    });
    await user.click(await screen.findByRole('button', { name: /返回任务 · 原事项/ }));
    expect(await control()).not.toBeChecked();
    expect(service.calls.filter((c) => c.method === 'resolve_action_get').at(-1)?.params).toEqual({
      ...target,
      returnId: 'original',
    });
    expect(service.calls.some((c) => c.method === 'resolve_action_set')).toBe(false);
  });

  it.each(['approve_dependency', 'reject_dependency'] as const)(
    'opens one dependency request from its task and sends only %s',
    async (action) => {
      const user = userEvent.setup();
      history.replaceState(null, '', '/?project=p&running=t-p0');
      const depItem = { ...item, retry: undefined, requestId: 'r/1' };
      const reply: ResolveReceipt = {
        ...retryReceipt,
        action,
        duplicate: false,
        continuation: 'none',
        dependency: action === 'approve_dependency' ? 'approved' : 'rejected',
      };
      const response: ResolveAction = {
        ...retryDetail,
        kind: 'dependency',
        path: needHref(depItem),
        canRetryRouting: false,
        dependency: {
          digest: 'exact-preview',
          scope: 'one_cache_build',
          ecosystem: 'npm',
          previousLockfileHash: 'prior',
          lockfileHash: 'next',
          changes: [{ name: 'extra', from: null, to: '2.4.0' }],
          files: ['package-lock.json'],
          scripts: false,
          network: true,
        },
      };
      const service = installService({
        identity: () => consoleOwner,
        tasks_get: () =>
          makeDetail({
            requests: [
              {
                id: 'r/1',
                taskId: 't-p0',
                specVersion: 1,
                kind: 'dependency_cache_missing',
                answer: null,
                status: 'open',
                question: '构建依赖？',
              },
            ],
          }),
        checkpoint_list: () => [],
        resolve_action_get: () => response,
        resolve_action_set: () => reply,
        resolve_receipt_get: () =>
          action === 'approve_dependency' ? { ...reply, buildJobId: 'build-1' } : reply,
      });
      service.needs = [depItem];
      renderApp();
      await user.click(await screen.findByRole('button', { name: '查看依赖' }));
      await user.click(await screen.findByRole('button', { name: '查看原事项' }));
      const approve = action === 'approve_dependency';
      await user.click(
        await screen.findByRole('button', { name: approve ? '批准本次构建' : '拒绝本次构建' }),
      );
      expect(
        await screen.findByText(approve ? /尚未确认创建构建任务/ : /已拒绝，本次不会联网或构建/),
      ).toBeVisible();
      expect(service.calls.filter((c) => c.method === 'resolve_action_set')).toEqual([
        {
          method: 'resolve_action_set',
          params: {
            ...target,
            version: 'current',
            idempotencyKey: expect.any(String),
            action,
            previewDigest: 'exact-preview',
          },
        },
      ]);
      if (approve) {
        await user.click(screen.getByRole('button', { name: '查询回执' }));
        expect(await screen.findByText('build-1')).toBeVisible();
      }
      expect(
        service.calls.some((c) =>
          ['tasks_answer', 'deps_cache_build', 'deps_scripts_set', 'tasks_resume'].includes(
            c.method,
          ),
        ),
      ).toBe(false);
    },
  );

  const check = {
    operationId: 'op1',
    attemptId: 'a1',
    action: 'check',
    executor: 'check',
    state: 'running',
    stopRequested: false,
    stopConfirmed: false,
    allowedActions: ['tasks_cancel'],
  } satisfies NonNullable<RunningTaskDetail['execution']>;
  it('rereads an accepted cancellation, withholds a second cancel and keeps unknown ownership visible', async () => {
    const detail = makeDetail({ task: makeTask({ status: 'RUNNING' }), execution: check });
    const pending = makeDetail({
      task: makeTask({ status: 'RUNNING', stopRequested: 'cancel' }),
      execution: { ...check, state: 'unknown', stopRequested: true, allowedActions: [] },
    });
    let accepted = false;
    const stop = {
      projectId: project.id,
      taskId: detail.task.id,
      operationId: check.operationId,
      attemptId: check.attemptId,
      version: 'stop-v1',
      status: 'RUNNING',
      accepted: false,
      stopConfirmed: false,
      executionHeld: true,
      state: 'active',
      canCancel: true,
      duplicate: false,
    };
    const unknown = { ...stop, canCancel: false, accepted: true, state: 'unknown' };
    const { service } = renderRunning(detail, {
      tasks_get: () => (accepted ? pending : detail),
      task_stop_get: ({ idempotencyKey }) => (idempotencyKey ? unknown : stop),
      task_stop_request: () => {
        accepted = true;
        return unknown;
      },
    });
    const user = userEvent.setup();
    await userEvent.setup().click(await screen.findByRole('button', { name: '更多操作' }));
    await user.click(await screen.findByRole('button', { name: '取消任务' }));
    await user.click(screen.getByRole('button', { name: '确定取消' }));
    expect(await screen.findByText(/仍保留占用/)).toBeVisible();
    expect(await screen.findByText('已收到取消请求')).toBeVisible();
    expect(screen.getByText(/执行状态未知，等待核对停写/)).toBeVisible();
    expect(await screen.findByText(/工作区仍被占用，不派发替补/)).toBeVisible();
    const write = service.calls.find((c) => c.method === 'task_stop_request')!;
    expect(service.calls).toContainEqual({
      method: 'task_stop_get',
      params: {
        taskId: 't-p0',
        projectId: project.id,
        idempotencyKey: write.params.idempotencyKey,
      },
    });
    expect(screen.queryByText('已取消')).toBeNull();
    expect(screen.queryByRole('button', { name: '取消任务' })).toBeNull();
    expect(service.calls.filter((c) => c.method === 'tasks_get').length).toBeGreaterThan(1);
  });
  it('omits the ordinary agent launch line and execution identifiers from task detail', async () => {
    renderRunning(
      makeDetail({
        task: makeTask({ status: 'RUNNING', phase: 'IMPLEMENT' }),
        execution: { ...check, action: 'launch', executor: 'agent' },
      }),
    );
    await screen.findByRole('tab', { name: '概览' });
    expect(screen.queryByText(/启动 Agent|执行中/)).toBeNull();
    expect(screen.queryByText(check.operationId)).toBeNull();
    expect(screen.queryByText(check.attemptId)).toBeNull();
  });
  it.each(['running', 'stopping', 'stopped'] as const)(
    'does not infer cancel or task success from execution %s',
    async (state) => {
      renderRunning(
        makeDetail({
          task: makeTask({ status: 'RUNNING' }),
          execution: {
            ...check,
            state,
            stopConfirmed: state === 'stopped',
            stopRequested: state === 'stopping',
            allowedActions: [],
          },
        }),
      );
      await screen.findByRole('tab', { name: '概览' });
      expect(screen.queryByText(check.operationId)).toBeNull();
      if (state === 'running') expect(screen.getByText('检查中')).toBeVisible();
      if (state === 'stopping') expect(screen.getByText(/已请求停止，等待停写确认/)).toBeVisible();
      expect(screen.queryByRole('button', { name: '取消任务' })).toBeNull();
      expect(screen.queryByText('已完成')).toBeNull();
      expect(screen.queryByText('已取消')).toBeNull();
      if (state === 'stopped') {
        await userEvent.setup().click(await screen.findByRole('tab', { name: '证据' }));
        const stopped = screen.getByText(/本次操作已确认停写/);
        expect(stopped).not.toBeVisible();
        await userEvent.setup().click(screen.getByText('执行与停写'));
        expect(stopped).toBeVisible();
      }
    },
  );
});

it.each([
  [0, '审查超时'],
  [1, '审查超时，已重试 1 次'],
  [2, '审查超时，已重试 2 次'],
] as const)('shows %i actual retries after review timeout', async (count, label) => {
  renderRunning(
    makeDetail({
      task: makeTask({ status: 'FAILED', phase: 'REVIEW' }),
      reviewTimeoutRetries: count,
    }),
  );
  expect(await screen.findByText(label)).toBeVisible();
  expect(screen.queryByRole('button', { name: '重试审查' })).toBeNull();
  expect(screen.queryByRole('button', { name: '重新审查' })).toBeNull();
});

it('manually queues only the offered review once and refreshes the task', async () => {
  const detail = makeDetail({
    task: makeTask({ status: 'FAILED' }),
    reviewTimeoutRetries: 1,
    reviewRetry: { revision: 'retry-v1', limitMs: 1_800_000 },
  });
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const retry = vi.fn(async () => {
    await pending;
    return { taskId: 't-p0', status: 'QUEUED' };
  });
  const { service } = renderRunning(detail, { task_review_retry: retry });
  await userEvent.setup().click(await screen.findByRole('button', { name: '重新审查' }));
  expect(retry).not.toHaveBeenCalled();
  const button = screen.getByRole('button', { name: '确认重新排队' });
  expect(screen.getByText('审查超时，已重试 1 次')).toBeVisible();
  expect(
    screen.getByText(/保留现有改动.*复用仍有效的检查结果.*最多 30 分钟.*剩余总预算/),
  ).toBeVisible();
  expect(retry).not.toHaveBeenCalled();
  const user = userEvent.setup();
  await user.dblClick(button);
  expect(button).toBeDisabled();
  expect(retry).toHaveBeenCalledExactlyOnceWith({ taskId: 't-p0', revision: 'retry-v1' });
  service.handlers.tasks_get = () => makeDetail({ task: makeTask({ status: 'QUEUED' }) });
  release();
  await waitFor(() => expect(button).not.toBeInTheDocument());
  expect(screen.queryByText('审查超时，已重试 1 次')).toBeNull();
  expect(service.calls.filter((c) => c.method === 'tasks_get')).toHaveLength(2);
  expect(service.calls.some((c) => c.method === 'tasks_resume')).toBe(false);
});

it('locks a rejected revision and rechecks the offer without resubmitting', async () => {
  const retry = vi.fn(() => {
    throw httpError(409, 'stale');
  });
  const { service } = renderRunning(
    makeDetail({
      task: makeTask({ status: 'FAILED' }),
      reviewRetry: { revision: 'expired', limitMs: 300_000 },
    }),
    { task_review_retry: retry },
  );
  const user = userEvent.setup();
  await userEvent.setup().click(await screen.findByRole('button', { name: '重新审查' }));
  expect(retry).not.toHaveBeenCalled();
  const button = screen.getByRole('button', { name: '确认重新排队' });
  await user.click(button);
  expect(await screen.findByText(/审查条件或权限已变化/)).toBeVisible();
  expect(button).toBeDisabled();
  await user.click(button);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(service.calls.filter((c) => c.method === 'tasks_get')).toHaveLength(2);
});

it.each([
  ['RUNNING', 'REVIEW'],
  ['FAILED', 'IMPLEMENT'],
] as const)('ignores an inconsistent retry offer for %s / %s', async (status, phase) => {
  renderRunning(
    makeDetail({
      task: makeTask({ status, phase }),
      reviewRetry: { revision: 'bad', limitMs: 1_800_000 },
    }),
  );
  expect(await screen.findByText('支持用户导出审计日志')).toBeVisible();
  expect(screen.queryByRole('button', { name: '重新审查' })).toBeNull();
});

it('shows a retryable review fault without asking for input or approval', async () => {
  const user = userEvent.setup();
  const { service } = renderRunning(
    makeDetail({
      task: makeTask({ status: 'PAUSED', phase: 'REVIEW', workflowFault: 'review_dispatch' }),
      requests: [
        {
          id: 'old',
          taskId: 't-p0',
          status: 'superseded',
          specVersion: 1,
          kind: 'blocker',
          question: 'Background workflow requires attention',
          answer: null,
        },
      ],
    }),
  );
  const retry = await screen.findByRole('button', { name: '重试审查' });
  expect(screen.getByText(/审查派工异常/)).toBeVisible();
  expect(screen.queryByText(/Background workflow/)).toBeNull();
  expect(screen.queryByRole('button', { name: /发送答复|确认验收通过/ })).toBeNull();
  expect(service.calls.some((c) => c.method === 'tasks_resume')).toBe(false);
  await user.click(retry);
  await waitFor(() =>
    expect(service.calls.filter((c) => c.method === 'tasks_resume')).toEqual([
      { method: 'tasks_resume', params: { taskId: 't-p0' } },
    ]),
  );
  expect(service.calls.some((c) => ['tasks_answer', 'tasks_approve'].includes(c.method))).toBe(
    false,
  );
});

describe('Review size split', () => {
  const acceptance = ['说明失败原因', '成功后说明合并决定', '隐藏哈希', '展开和收起都清晰'];
  const view = { requestId: 'size', limits: { lines: 400, bytes: 65536 } };
  const waiting = () =>
    makeDetail({
      task: makeTask({ acceptance }),
      requests: [
        {
          id: 'size',
          taskId: 't-p0',
          question: '请拆分',
          status: 'answered',
          answer: '同意拆分',
          specVersion: 1,
          kind: 'blocker',
        },
      ],
      reviewSplit: { ...view, revision: 'split-v1' },
    });
  it('keeps the answered request actionable via Today, then shows the linked drafts without launching', async () => {
    const notice = {
      ...item,
      kind: 'review_split',
      retry: undefined,
      requestId: view.requestId,
      summary: '请核对拆分方案',
    };
    history.replaceState(null, '', '/?project=p');
    const user = userEvent.setup();
    const children = [
      { id: 'c1', title: '说明失败原因', status: 'DRAFT' },
      { id: 'c2', title: '成功后说明合并决定', status: 'DRAFT' },
    ];
    let resolved = false;
    const service = installService({
      identity: () => consoleOwner,
      needs_you_list: () => ({ items: resolved ? [] : [notice], nextCursor: null }),
      checkpoint_list: () => [],
      tasks_get: () =>
        resolved
          ? {
              ...waiting(),
              task: makeTask({ status: 'PAUSED', acceptance }),
              reviewSplit: { ...view, children },
            }
          : waiting(),
      task_review_split: () => {
        resolved = true;
        return { ids: ['c1', 'c2'], duplicate: false };
      },
    });
    renderApp();
    await user.click(await screen.findByRole('link', { name: '核对拆分方案' }));
    const plan = within(await screen.findByRole('region', { name: '拆分方案' }));
    expect(plan.getByText(/已收到你的回复/)).toBeVisible();
    expect(screen.queryByTestId('decision-need-card')).toBeNull();
    expect(plan.getAllByRole('combobox').map((s) => (s as HTMLSelectElement).value)).toEqual([
      '2',
      '1',
      '2',
      '0',
      '0',
    ]);
    expect(service.calls.some((c) => c.method === 'task_review_split')).toBe(false);
    await user.click(plan.getByRole('button', { name: '确认拆分为 2 份草稿' }));
    await userEvent.setup().click(await screen.findByRole('button', { name: '查看关联草稿' }));
    const result = within(await screen.findByRole('region', { name: '关联任务' }));
    expect(result.getByText(/原任务已暂停/)).toBeVisible();
    expect(result.getByRole('link', { name: /说明失败原因/ })).toHaveAttribute(
      'href',
      '/?project=p&draft=c1',
    );
    expect(result.getAllByRole('link')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: '继续' })).toBeNull();
    expect(
      service.calls.filter((c) =>
        ['task_review_split', 'tasks_answer', 'tasks_resume', 'tasks_draft_start'].includes(
          c.method,
        ),
      ),
    ).toEqual([
      {
        method: 'task_review_split',
        params: {
          projectId: 'p',
          taskId: 't-p0',
          requestId: 'size',
          revision: 'split-v1',
          groups: [1, 2, 0, 0],
        },
      },
    ]);
  });

  it('supports regrouping an open blocker and disallows an empty draft', async () => {
    const user = userEvent.setup();
    const detail = waiting();
    detail.requests[0].status = 'open';
    detail.requests[0].answer = null;
    const { service } = renderRunning(detail, {
      task_review_split: () => {
        throw httpError(409, 'stale');
      },
    });
    await userEvent.setup().click(await screen.findByRole('button', { name: '预览拆分' }));
    const plan = within(await screen.findByRole('region', { name: '拆分方案' }));
    expect(screen.queryByTestId('decision-need-card')).toBeNull();

    await user.selectOptions(plan.getByLabelText('拆分数量'), '3');
    const button = plan.getByRole('button', { name: '确认拆分为 3 份草稿' });
    await user.selectOptions(plan.getByLabelText(acceptance[2]), '0');
    expect(button).toBeDisabled();
    await user.selectOptions(plan.getByLabelText(acceptance[3]), '3');
    await user.click(button);
    expect(await plan.findByText(/方案已变化/)).toBeVisible();
    expect(service.calls).toContainEqual({
      method: 'task_review_split',
      params: expect.objectContaining({ groups: [1, 2, 0, 3] }),
    });
  });
});

it('shows active corrections, attempt timing and safe recent steps in place of a generic subtitle', async () => {
  const label = '缺少红线检查项，正在补充审查报告（第 1 次）';
  const now = new Date(2026, 11, 15, 22, 53).getTime();
  renderRunning(
    makeDetail({
      task: makeTask({ status: 'RUNNING', phase: 'REVIEW' }),
      progress: { summary: label, startedAt: now, deadline: now + 1800000 },
      activity: [{ at: now - 1000, label: '审查报告缺少红线检查项' }],
    }),
  );
  expect(await screen.findByText(label)).toBeVisible();
  expect(screen.getByText(/22:53 开始，23:23 截止/)).toBeVisible();
  expect(screen.getByText('审查报告缺少红线检查项')).toBeVisible();
  expect(screen.queryByText(/审查中。可以关闭页面/)).toBeNull();
});
it('keeps repair and check milestones after the attempt budget blocked review', async () => {
  const label = '已用完 6 次执行额度，未能启动修复后复审';
  renderRunning(
    makeDetail({
      task: makeTask({ status: 'FAILED', phase: 'REVIEW' }),
      progress: { summary: label, failure: true },
      activity: [
        { at: 20, label: '改动检查全部通过（4/4）' },
        { at: 10, label: '修复已结束' },
      ],
    }),
  );
  expect(await screen.findByText(label)).toBeVisible();
  expect(screen.getByText('改动检查全部通过（4/4）')).toBeVisible();
  expect(screen.queryByText(/审查超时/)).toBeNull();
});

describe('Task detail navigation and confirmation boundaries', () => {
  it('opens original authorization evidence, rechecks read-only, and never sends a free-form answer', async () => {
    const user = userEvent.setup();
    const request = {
      id: 'permission',
      taskId: 't-p0',
      kind: 'blocker',
      status: 'open' as const,
      specVersion: 1,
      answer: null,
      question: 'Current authorization no longer permits execution',
    };
    const { service } = renderRunning(
      makeDetail({
        task: makeTask({ phase: 'PLAN', workspace: '' }),
        requests: [request],
        candidates: [],
        authorizationCheck: {
          requestId: request.id,
          policyVersion: 4,
          launch: false,
          deliver: true,
          workspace: false,
          allowed: false,
        },
      }),
    );
    const view = await screen.findByRole('button', { name: '查看授权要求' });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText(request.question)).toBeNull();
    expect(screen.queryByRole('list', { name: '阶段进度条' })).toBeNull();
    await user.click(view);
    expect(screen.getByText('启动权限').parentElement).toHaveTextContent('不允许');
    await user.click(screen.getByRole('button', { name: '查看原始记录' }));
    expect(screen.getByRole('tab', { name: '证据' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(request.question)).toBeVisible();
    await user.click(screen.getByRole('button', { name: '重新核对授权' }));
    expect(await screen.findByText(/已重新核对，仍无法确认/)).toBeVisible();
    expect(service.calls.filter((c) => c.method === 'tasks_get')).toHaveLength(2);
    expect(
      service.calls.some((c) =>
        ['tasks_resume', 'tasks_answer', 'tasks_approve'].includes(c.method),
      ),
    ).toBe(false);
  });

  it('uses the active contract and candidate for the AC status and links to the right record', async () => {
    const user = userEvent.setup();
    const task = makeTask({
      status: 'RUNNING',
      phase: 'IMPLEMENT',
      acceptanceIds: ['AC-3'],
      acceptance: ['保留用户输入'],
      acceptanceItems: [{ id: 'AC-3', text: '保留用户输入', verify: { kind: 'manual' } }],
    });
    renderRunning(
      makeDetail({
        task,
        verification: {
          specVersion: 1,
          candidateId: 'old',
          acceptance: [{ id: 'AC-3', basis: 'manual', status: 'pass' }],
          checks: [],
          baseline: [],
          review: { required: null, expected: 1, reports: [], actual: null },
        },
      }),
    );
    const label = await screen.findByText('AC-3');
    expect(label.parentElement).toHaveTextContent('人工核对');
    expect(label.parentElement).not.toHaveTextContent('缺少证据');
    const summary = label.closest('summary')!;
    expect(summary).toHaveTextContent('缺少证据');
    expect(summary).not.toHaveTextContent('已通过');
    expect(within(summary).getByText('缺少证据').parentElement).toBe(summary);
    await user.click(screen.getByRole('button', { name: '契约 v1' }));
    expect(screen.getByText('任务契约').closest('details')).toHaveAttribute('open');
    await user.click(screen.getByRole('tab', { name: '任务信息' }));
    await user.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: '概览' })).toHaveFocus();
    const more = screen.getByRole('button', { name: '更多操作' });
    await user.click(more);
    await user.keyboard('{Tab}{Escape}');
    expect(more).toHaveFocus();
    expect(more).toHaveAttribute('aria-expanded', 'false');
  });

  it('indicates a quiet active run without inferring completion and pauses only after confirmation', async () => {
    const user = userEvent.setup();
    const start = Date.now() - 270000;
    const { service } = renderRunning(
      makeDetail({
        task: makeTask({ status: 'RUNNING', phase: 'IMPLEMENT', activeRun: 'r-1' }),
        progress: { summary: '正在开发', startedAt: start, deadline: start + 1800000 },
        journal: [
          {
            at: start,
            id: 'evt-5',
            source: 'execution',
            phase: 'IMPLEMENT',
            tone: 'info',
            actor: 'Codex',
            specVersion: 1,
            label: '已分配开发任务',
          },
        ],
      }),
      { tasks_pause: () => ({ ok: true }) },
    );
    expect(
      await screen.findByRole('heading', { name: /Codex 正在开发，4 分钟未收到新进展/ }),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: '暂停' }));
    await user.click(screen.getByRole('tab', { name: '执行记录' }));
    expect(service.calls.some((c) => c.method === 'tasks_pause')).toBe(false);
    await user.click(screen.getByRole('button', { name: '确认暂停' }));
    await waitFor(() =>
      expect(service.calls.filter((c) => c.method === 'tasks_pause')).toHaveLength(1),
    );
  });
});
