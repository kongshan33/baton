import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunningView, type RunningTaskDetail } from './components/RunningView';
import { installService, project, renderApp, httpError } from './test-helpers';
import { needHref } from './model';
import type { Task, NeedsYouItem } from './types';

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
        await user.click(within(card).getByRole('button', { name: '确认验收通过' }));
        await waitFor(() => {
          expect(service.calls).toContainEqual({
            method: 'tasks_approve',
            params: {
              taskId: 't-p0',
              candidateId: 'c-99',
              source: 'command_center',
            },
          });
        });
        expect(service.calls.some((c) => c.method === 'tasks_answer')).toBe(false);

        expect(within(card).getByRole('button', { name: '要求继续修改' })).toBeDisabled();
        return;
      }
      await user.click(within(card).getByRole('button', { name: '要求继续修改' }));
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

describe('41.4.3 Web decision origin', () => {
  it('resolves a task notification against the current item before enabling the original request', async () => {
    history.replaceState(null, '', '/?project=p&task=t-p0&itemId=task%3At-p0');
    const service = installService({
      identity: () => consoleOwner,
      tasks_get: blocked,
      checkpoint_list: () => [],
    });
    service.needs = [item];
    renderApp();
    expect(await screen.findByRole('button', { name: '重试派工' })).toBeEnabled();
    expect(Object.fromEntries(new URLSearchParams(location.search))).toMatchObject({
      project: 'p',
      itemId: item.itemId,
      running: 't-p0',
      decisionId: 'd+1',
      requestId: 'r/1',
    });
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
      tasks_resume: () => {
        resolved = true;
        return { resumed: true, duplicate: true };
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
    expect(new URLSearchParams(location.search)).toEqual(params);
    expect(screen.queryByText(/仅本任务允许同源/)).toBeNull();
    await user.click(await screen.findByRole('button', { name: '重试派工' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '重试派工' })).toBeNull());
    expect(service.calls.filter((c) => c.method === 'tasks_resume')).toEqual([
      { method: 'tasks_resume', params: { taskId: 't-p0', requestId: 'r/1' } },
    ]);
    expect(new URLSearchParams(location.search).has('itemId')).toBe(false);
    expect(screen.queryByText(/已启动任务/)).toBeNull();
    expect(await screen.findByText(/此请求已处理/)).toBeVisible();
    expect(await screen.findByText(/排队中|等待调度/)).toBeVisible();
  });

  it('rejects a stale submit and does not bind the same task item to a replacement decision', async () => {
    history.replaceState(null, '', needHref(item));
    const service = installService({
      identity: () => consoleOwner,
      tasks_get: blocked,
      checkpoint_list: () => [],
      tasks_resume: () => {
        service.needs = [{ ...item, retry: { ...item.retry!, requestId: 'r2', decisionId: 'd2' } }];
        throw httpError(409, 'stale');
      },
    });
    service.needs = [item];
    renderApp();
    await userEvent.setup().click(await screen.findByRole('button', { name: '重试派工' }));
    expect(await screen.findByText(/原事项已处理、已变化/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '重试派工' })).toBeNull();
    expect(service.calls.filter((c) => c.method === 'tasks_resume')).toHaveLength(1);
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
      tasks_resume: () => {
        throw httpError(409, 'stale');
      },
    });
    service.needs = [item];
    renderApp();
    await userEvent.setup().click(await screen.findByRole('button', { name: '重试派工' }));
    expect(await screen.findByText(/请刷新并核对最新待办/)).toBeVisible();
    expect(service.calls.filter((c) => c.method === 'tasks_resume')).toEqual([
      { method: 'tasks_resume', params: { taskId: 't-p0', requestId: 'r/1' } },
    ]);
    expect(service.calls.filter((c) => c.method === 'needs_you_list').length).toBeGreaterThan(1);
  });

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
    const { service } = renderRunning(detail, {
      tasks_get: () => (accepted ? pending : detail),
      tasks_cancel: () => {
        accepted = true;
        return pending.task;
      },
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '取消任务' }));
    await user.click(screen.getByRole('button', { name: '确定取消' }));
    expect(await screen.findByText(/仍保留占用/)).toBeVisible();
    expect(screen.getByText(/取消请求已受理，尚未确认停写/)).toBeVisible();
    expect(screen.queryByText('已取消')).toBeNull();
    expect(screen.queryByRole('button', { name: '取消任务' })).toBeNull();
    expect(service.calls.filter((c) => c.method === 'tasks_get').length).toBeGreaterThan(1);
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
      await screen.findByText('执行记录');
      expect(screen.queryByRole('button', { name: '取消任务' })).toBeNull();
      expect(screen.queryByText('已完成')).toBeNull();
      expect(screen.queryByText('已取消')).toBeNull();
      if (state === 'stopped') expect(screen.getByText(/本次操作已确认停写/)).toBeVisible();
    },
  );
});
