import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunningView, type RunningTaskDetail } from './components/RunningView';
import { installService, project } from './test-helpers';
import type { Task } from './types';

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
    review_settings_set: () => ({ allowed: true }),
    ...extraHandlers,
  });

  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onBack = vi.fn();
  const onOpenReport = vi.fn();
  const onOpenAgents = vi.fn();

  const view = render(
    <QueryClientProvider client={qc}>
      <RunningView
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
  vi.unstubAllGlobals();
});

describe('RunningView P0-2 Unified Needs You Decision Cards', () => {
  it('renders generic open InputRequest with options and custom text reply calling tasks_answer', async () => {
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

    // Clicking a capsule option dispatches tasks_answer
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

    // Typing custom text and submitting dispatches tasks_answer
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

  it('renders no-independent-reviewer card and enables task-scoped same-source review + tasks_answer', async () => {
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

    const card = await screen.findByTestId('no-reviewer-need-card');
    expect(card).toHaveTextContent('需要你决定');
    expect(card).toHaveTextContent('No qualified independent reviewer');

    // Primary button navigates to Agents page
    await user.click(within(card).getByRole('button', { name: '前往 Agent 页认证（推荐）' }));
    expect(onOpenAgents).toHaveBeenCalledTimes(1);

    // Secondary button enables task-scoped same-source review AND answers the request
    await user.click(
      within(card).getByRole('button', { name: '仅本任务允许同源审查（记为偏差）' }),
    );

    await waitFor(() => {
      expect(service.calls).toContainEqual({
        method: 'review_settings_set',
        params: { scope: 'task', scopeId: 't-p0', allowed: true },
      });
      expect(service.calls).toContainEqual({
        method: 'tasks_answer',
        params: {
          taskId: 't-p0',
          requestId: 'req-no-rev',
          text: 'allow_same_source_review',
        },
      });
    });
  });

  it('renders pending human acceptance card calling tasks_approve and supports inline change feedback', async () => {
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

    // Primary button calls tasks_approve directly without calling tasks_answer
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

    // Secondary button opens inline reply input and calls tasks_answer when submitted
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
  });

  it('renders human acceptance card when WAITING_INPUT in FINALIZE with no open requests and opens revision panel on Request changes', async () => {
    const user = userEvent.setup();
    const { service } = renderRunning(
      makeDetail({
        task: makeTask({ status: 'WAITING_INPUT', phase: 'FINALIZE' }),
        requests: [],
      }),
    );

    const card = await screen.findByTestId('human-acceptance-need-card');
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

    // Without an open request, Request changes opens the contract revision panel
    await user.click(within(card).getByRole('button', { name: '要求继续修改' }));
    expect(screen.getByTestId('revision-panel')).toBeInTheDocument();
  });

  it('renders fallback resume card when WAITING_INPUT has no open requests outside FINALIZE', async () => {
    const user = userEvent.setup();
    const { service } = renderRunning(
      makeDetail({
        task: makeTask({ status: 'WAITING_INPUT', phase: 'IMPLEMENT' }),
        requests: [],
      }),
    );

    const card = await screen.findByTestId('resume-fallback-need-card');
    await user.click(within(card).getByRole('button', { name: '继续推进' }));

    await waitFor(() => {
      expect(service.calls).toContainEqual({
        method: 'tasks_resume',
        params: { taskId: 't-p0' },
      });
    });
  });
});
