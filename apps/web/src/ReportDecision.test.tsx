import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReportView, type TaskReportData } from './components/ReportView';
import { ACTION_TIMEOUT_MS, TIMEOUT_REASON } from './hooks/useAction';
import { reportFixture } from './report-fixture';
import { httpError, installService, project, renderWithQuery } from './test-helpers';

const base = reportFixture();
const { locator, review, destination } = base.decision;
const taskId = locator.taskId;
const report = (fields: Partial<TaskReportData> = {}): TaskReportData => ({
  taskId,
  title: '修复超时撤销',
  l0: '旧版摘要',
  l1Tags: [],
  l2Phases: [],
  deviations: [],
  ...base,
  specVersion: 1,
  ...fields,
});
const task = () => ({
  task: { id: taskId, projectId: project.id, status: 'DONE', specVersion: 1 },
});
const readback = () =>
  report({
    ...reportFixture(
      { reportVersion: 'r2' },
      {
        disposition: {
          accepted: { eventId: 'event1', at: 10 },
          enqueued: { entryId: 'entry1', state: 'merged', at: 20 },
          returned: null,
          delivery: {
            targetRef: 'refs/heads/main',
            remoteName: 'origin',
            revision: '1223334444',
            localSync: 'synced',
            push: 'failed',
          },
        },
      },
    ),
    canEnqueue: false,
    canRework: false,
  });
const enqueue = () => screen.getByRole('button', { name: '加入合并队列' });
const rework = () => screen.getByRole('button', { name: '退回修复' });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('42.4.3 report decisions', () => {
  it('pins all locator fields on first read and separates insufficient independence from the two permissions', async () => {
    const service = installService({
      tasks_get: task,
      task_report_get: () => ({
        taskId,
        l0: '完成',
        l1: [],
        l2: [],
        summary: null,
        deviations: [],
        evidencePurged: false,
        expandedByDefault: false,
        ...reportFixture(
          {},
          {
            review: {
              ...review,
              actual: ['L2'],
              baseline: 'failed',
              missingEvidence: ['复验记录'],
              waivers: ['检查例外'],
              deviations: ['未达到要求'],
            },
            destination: { ...destination, pushAfterMerge: null, text: '推送未知' },
          },
        ),
        canEnqueue: false,
        enqueueDisabledReason: '独立性不足',
      }),
    });
    renderWithQuery(<ReportView project={project} canWrite taskId={taskId} locator={locator} />);
    const details = await screen.findByTestId('decision-summary');
    expect(service.calls.filter((c) => c.method === 'task_report_get')).toEqual([
      { method: 'task_report_get', params: locator },
    ]);
    for (const text of [
      '要求 L3',
      '实际 L2 · 不同工具',
      '基线 · 未通过',
      '缺证 · 复验记录',
      '偏差 · 未达到要求',
      '豁免 · 检查例外',
      'review-1',
    ])
      expect(details).toHaveTextContent(text);
    expect(within(details).getByTestId('report-review-focus')).toHaveTextContent(
      '未证实模型族不同',
    );
    expect(within(details).getByTestId('report-gates').querySelectorAll('details')).toHaveLength(3);
    expect(screen.getByText('尚未确认合并后是否推送。')).toBeVisible();
    expect(screen.queryByText(/自动推送/)).toBeNull();
    expect(enqueue()).toBeDisabled();
    expect(enqueue()).toHaveAccessibleDescription('独立性不足');
    expect(rework()).toBeEnabled();
    expect(service.calls.map((c) => c.method).sort()).toEqual(['task_report_get', 'tasks_get']);
  });

  it('keeps old reports readable and withholds writes when no server decision or candidate is present', () => {
    const { rerender } = renderWithQuery(
      <ReportView
        project={project}
        taskId={taskId}
        canWrite
        report={report({ decision: undefined })}
      />,
    );
    expect(screen.getByText('旧版摘要')).toBeVisible();
    expect(screen.queryByRole('button', { name: '加入合并队列' })).toBeNull();
    rerender(
      <ReportView
        project={project}
        taskId={taskId}
        canWrite
        report={report(reportFixture({ candidateId: null }))}
      />,
    );
    expect(enqueue()).toBeDisabled();
    expect(rework()).toBeDisabled();
  });

  it.each([
    { reportVersion: 'target-moved' },
    { resultVersion: 'withdrawn' },
    { candidateId: 'other' },
    { projectId: 'p2' },
    { specVersion: 2 },
  ])('does not follow another report on an old URL (%o)', async (fields) => {
    const onBack = vi.fn();
    installService({ tasks_get: task, task_report_get: () => report(reportFixture(fields)) });
    renderWithQuery(
      <ReportView project={project} canWrite taskId={taskId} locator={locator} onBack={onBack} />,
    );
    expect(await screen.findByText(/报告已过期/)).toBeVisible();
    expect(screen.queryByText('修复超时撤销')).toBeNull();
    expect(screen.queryByRole('button', { name: '加入合并队列' })).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /返回/ }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it.each([403, 409])('discards old decisions and their evidence on HTTP %i', async (status) => {
    const service = installService({
      merge_enqueue: () => {
        throw httpError(status, 'expired');
      },
    });
    renderWithQuery(<ReportView canWrite project={project} taskId={taskId} report={report()} />);
    fireEvent.click(enqueue());
    expect(await screen.findByText(/报告已过期/)).toBeVisible();
    expect(screen.queryByText('review-1')).toBeNull();
    expect(screen.queryByRole('button', { name: '退回修复' })).toBeNull();
    expect(service.calls.filter((c) => c.method === 'merge_enqueue')).toHaveLength(1);
  });

  it('only offers personal actions for the current result, with no implicit writes on open', async () => {
    const service = installService({
      today_view_set: () => ({ applied: true, duplicate: false, revision: 2 }),
    });
    const entry = (version: string, write: boolean) => (
      <ReportView
        canWrite={write}
        project={project}
        taskId={taskId}
        report={report(
          reportFixture(
            {},
            {
              view: {
                revision: 1,
                readAt: null,
                savedAt: null,
                laterAt: null,
                allowed: ['save'],
                key: { projectId: 'p', taskId, kind: 'candidate', objectId: 'c-81b2', version },
              },
            },
          ),
        )}
      />
    );
    const { rerender } = renderWithQuery(entry('prior-result', true));
    expect(screen.queryByRole('button', { name: '暂存到历史' })).toBeNull();
    rerender(entry(locator.resultVersion, false));
    expect(screen.getByRole('button', { name: '暂存到历史' })).toBeDisabled();
    expect(enqueue()).toBeDisabled();
    expect(rework()).toBeDisabled();
    rerender(entry(locator.resultVersion, true));
    expect(service.calls).toHaveLength(0);
    await userEvent.setup().click(screen.getByRole('button', { name: '暂存到历史' }));
    expect(service.calls).toEqual([
      {
        method: 'today_view_set',
        params: {
          action: 'save',
          expectedRevision: 1,
          key: {
            projectId: 'p',
            taskId,
            kind: 'candidate',
            objectId: 'c-81b2',
            version: locator.resultVersion,
          },
        },
      },
    ]);
  });

  it('does not display newer candidate code whose spec version shares a prefix', async () => {
    installService({
      task_evidence_get: () => ({ content: 'Candidate: c-81b2 (spec v10)\nnewer patch' }),
    });
    renderWithQuery(<ReportView project={project} canWrite taskId={taskId} report={report()} />);
    await userEvent.setup().click(screen.getByText('全部改动'));
    expect(
      await within(screen.getByText('全部改动').closest('details')!).findByText(
        /未找到本次候选的差异/,
      ),
    ).toBeVisible();
    expect(screen.getByTestId('report-view')).not.toHaveTextContent('newer patch');
  });

  it('opens a matching code hunk lazily, keeps evidence expandable and requires a written condition for rework', async () => {
    const user = userEvent.setup();
    const service = installService({
      task_evidence_get: () => ({
        content: [
          'Candidate: c-81b2 (spec v1)',
          '--- diff ---',
          'diff --git a/auth.ts b/auth.ts',
          '--- a/auth.ts',
          '+++ b/auth.ts',
          '@@ -4 +4 @@',
          '-before',
          '+after',
        ].join('\n'),
      }),
      task_rework: () => ({ taskId: 'unconfirmed' }),
      task_report_get: () => report(),
    });
    const open = vi.fn();
    renderWithQuery(
      <ReportView
        project={project}
        canWrite
        taskId={taskId}
        onOpenTask={open}
        report={report({
          assurance: {
            candidateId: locator.candidateId,
            specVersion: 1,
            acceptance: [
              { id: 'AC-1', text: '撤销后保留输入', basis: 'review', sourceRef: 'review1' },
            ],
            changeTrace: [
              { file: 'auth.ts', line: 4, target: 'AC-1', hunk: 'h1', reason: '恢复缓存' },
            ],
            checkLimits: [],
            waivers: [],
            waiverHistoryIncomplete: false,
            escapedDefects: { affected: 0, merged: 0, rate: null },
          },
        })}
      />,
    );
    expect(service.calls).toHaveLength(0);
    const trigger = within(screen.getByTestId('report-review-focus')).getByRole('button', {
      name: '查看代码',
    });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'auth.ts:4' });
    expect(await within(dialog).findByText('+after')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: '关闭' }));
    expect(trigger).toHaveFocus();
    await user.click(screen.getByText('全部改动'));
    expect(service.calls.filter((c) => c.method === 'task_evidence_get')).toHaveLength(1);
    await user.click(screen.getByText('核对详细证据'));
    expect(screen.getByRole('link', { name: '核对候选、验收与豁免' })).toBeVisible();
    await user.click(rework());
    await user.click(screen.getByRole('checkbox', { name: /AC-1/ }));
    const send = screen.getByRole('button', { name: '确认退回修复' });
    expect(send).toBeDisabled();
    await user.type(screen.getByLabelText('退回原因'), '输入丢失');
    await user.click(send);
    await screen.findByRole('button', { name: '重新核对' });
    expect(open).not.toHaveBeenCalled();
    expect(service.calls).toContainEqual({
      method: 'task_rework',
      params: {
        ...locator,
        idempotencyKey: expect.stringMatching(/^task_rework-/),
        reason: 'AC-1 · 撤销后保留输入\n输入丢失',
      },
    });
  });

  it('reads back after timeout, ignores late replies and never resubmits while verifying', async () => {
    let resolve!: (value: unknown) => void;
    let confirmed = false;
    const service = installService({
      merge_enqueue: () =>
        new Promise((done) => {
          resolve = done;
        }),
      task_report_get: () => (confirmed ? readback() : report()),
    });
    const open = vi.fn();
    renderWithQuery(
      <ReportView
        project={project}
        canWrite
        taskId={taskId}
        report={report()}
        onOpenMergeQueue={open}
      />,
    );
    vi.useFakeTimers();
    fireEvent.click(enqueue());
    fireEvent.click(enqueue());
    expect(rework()).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACTION_TIMEOUT_MS);
    });
    expect(screen.getByText(TIMEOUT_REASON)).toBeVisible();
    await act(async () => {
      resolve({ id: 'late', state: 'queued' });
      await vi.advanceTimersByTimeAsync(50);
    });
    vi.useRealTimers();
    expect(screen.queryByTestId('report-enqueued-banner')).toBeNull();
    expect(enqueue()).toBeDisabled();
    confirmed = true;
    fireEvent.click(await screen.findByRole('button', { name: '重新核对' }));
    const disposition = await screen.findByRole('region', { name: '本次处置记录' });
    for (const text of ['已接受', 'event1', '已入队', 'entry1', '本地已同步', '推送失败'])
      expect(disposition).toHaveTextContent(text);
    expect(disposition).not.toHaveTextContent('已推送');
    expect(service.calls.filter((c) => c.method === 'merge_enqueue')).toHaveLength(1);
    expect(service.calls.filter((c) => c.method === 'task_report_get')).toHaveLength(2);
    fireEvent.click(within(disposition).getByRole('button', { name: '查看合并条目' }));
    expect(open).toHaveBeenCalledWith('entry1');
  });

  it('refuses a disposition from another result after a nominally successful write', async () => {
    const service = installService({
      merge_enqueue: () => ({ id: 'entry1', state: 'queued' }),
      task_report_get: () =>
        report({
          ...reportFixture(
            { resultVersion: 'after-withdrawal' },
            { disposition: readback().decision!.disposition },
          ),
        }),
    });
    renderWithQuery(<ReportView project={project} canWrite taskId={taskId} report={report()} />);
    fireEvent.click(enqueue());
    await waitFor(() =>
      expect(service.calls).toContainEqual({ method: 'task_report_get', params: { taskId } }),
    );
    expect(await screen.findByText(/报告已过期/)).toBeVisible();
    expect(screen.queryByTestId('report-enqueued-banner')).toBeNull();
  });
});

it('requires a confirmed stop even when the task and the report say DONE', async () => {
  installService({
    task_report_get: () => report(),
    tasks_get: () => ({
      ...task(),
      execution: {
        executor: 'git',
        action: 'commit',
        state: 'unknown',
        stopConfirmed: false,
        stopRequested: true,
      },
    }),
  });
  renderWithQuery(<ReportView taskId={taskId} project={project} canWrite locator={locator} />);
  expect(await screen.findByText(/执行状态未知/)).toBeVisible();
  expect(enqueue()).toBeDisabled();
  expect(rework()).toBeDisabled();
});

it.each(['second', 'missing'])(
  'binds human approval to the selected request %s',
  async (selected) => {
    const service = installService({
      task_report_get: () => report(),
      tasks_get: () => ({
        task: { ...task().task, status: 'WAITING_INPUT', phase: 'FINALIZE' },
        humanAcceptance: { required: true, candidateId: locator.candidateId, approved: false },
        requests: ['first', 'second'].map((id) => ({
          id,
          taskId,
          status: 'open',
          kind: 'acceptance',
          specVersion: 1,
        })),
      }),
      tasks_approve: () => ({ approved: true }),
    });
    renderWithQuery(
      <ReportView
        taskId={taskId}
        project={project}
        canWrite
        allowApproval
        approvalRequestId={selected}
      />,
    );
    if (selected === 'missing') {
      expect(await screen.findByText(/原验收请求已变化/)).toBeVisible();
      expect(screen.queryByRole('button', { name: '确认验收通过' })).toBeNull();
      expect(enqueue()).toBeDisabled();
    } else {
      await userEvent.setup().click(await screen.findByRole('button', { name: '确认验收通过' }));
      expect(
        service.calls.filter((c) => c.method === 'tasks_approve').map((c) => c.params.requestId),
      ).toEqual(['second']);
    }
  },
);
