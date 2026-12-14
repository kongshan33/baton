import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MergeQueueView } from './components/MergeQueueView';
import { ReportView } from './components/ReportView';
import { ACTION_TIMEOUT_MS, TIMEOUT_REASON } from './hooks/useAction';
import { httpError, installService, project, renderWithQuery } from './test-helpers';
import type { MergeQueueEntry, MergeRecoveryView, NeedsYouItem } from './types';

const targetRef = 'release';
const revision = '2'.repeat(40);
const target: MergeRecoveryView = {
  binding: {
    projectId: project.id,
    entryId: 'e1',
    entryVersion: 'opaque-v1',
    generation: 1,
    operationId: null,
  },
  block: {
    entryId: 'e1',
    generation: 1,
    reason: 'target_missing',
    firstSeen: 1000,
    targetRef,
    expectedHead: null,
    operationId: null,
  },
  receipt: { targetRef, remoteName: 'origin', revision: null, push: null, localSync: null },
  allowedActions: ['recheck', 'withdraw'],
};
const identity: MergeRecoveryView = {
  ...target,
  binding: { ...target.binding, generation: 2, entryVersion: 'opaque-v2' },
  block: { ...target.block!, generation: 2, reason: 'identity_missing', firstSeen: 2000 },
};
const unknown: MergeRecoveryView = {
  binding: { ...target.binding, entryVersion: 'v3', generation: null, operationId: 'op-push' },
  block: null,
  receipt: { ...target.receipt, revision, push: 'unknown' },
  allowedActions: [],
};
const pending: MergeRecoveryView = {
  ...unknown,
  binding: { ...unknown.binding, entryVersion: 'v4', operationId: 'op-sync' },
  receipt: { ...unknown.receipt, push: 'pushed', localSync: 'pending' },
  allowedActions: ['sync_local'],
};
const failed: MergeRecoveryView = {
  ...unknown,
  binding: { ...unknown.binding, entryVersion: 'v5' },
  receipt: { ...unknown.receipt, push: 'failed', localSync: 'synced' },
  allowedActions: ['retry_push'],
};
const done: MergeRecoveryView = {
  ...pending,
  binding: { ...pending.binding, entryVersion: 'v6' },
  receipt: { ...pending.receipt, localSync: 'synced' },
  allowedActions: [],
};

function queue(recovery: MergeRecoveryView, patch: Partial<MergeQueueEntry> = {}) {
  const row: MergeQueueEntry = {
    id: 'e1',
    taskId: 't1',
    title: '导出日志',
    candidateId: 'c1',
    targetBranch: targetRef,
    state: recovery.receipt.revision ? 'merged' : 'queued',
    canCancel: true,
    pushStatus: 'failed',
    recovery,
    ...patch,
  };
  return {
    targetBranch: 'main',
    queue: row.state === 'queued' ? [row] : [],
    merged: row.state === 'merged' ? [row] : [],
  };
}
const button = (name: string) => screen.getByRole('button', { name });
const writes = (service: ReturnType<typeof installService>) =>
  service.calls.filter((c) => c.method !== 'merge_queue_list');

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('42.1.2 queue recovery', () => {
  it('keeps the original target and order, cancels the confirmation, then withdraws that binding only', async () => {
    const user = userEvent.setup();
    const normal: MergeRecoveryView = {
      ...target,
      block: null,
      binding: { ...target.binding, generation: null },
      allowedActions: ['withdraw'],
    };
    const data = queue(normal);
    data.queue.push({ id: 'e2', taskId: 't2', state: 'queued', title: '下一项' });
    const service = installService({
      merge_queue_list: () => data,
      merge_recover: () => ({ entryId: 'e1', accepted: true }),
    });
    renderWithQuery(<MergeQueueView entryId="e1" project={project} canWrite />);
    expect(await screen.findByText('正在核对目标分支')).toBeVisible();
    expect(screen.getByText('等待第 1 项完成')).toBeVisible();
    await user.click(button('移出队列'));
    const dialog = screen.getByRole('dialog', { name: '移出本条合并？' });
    expect(dialog).toHaveTextContent('release');
    expect(dialog).toHaveTextContent('保留原候选');
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    expect(writes(service)).toEqual([]);
    await user.click(button('移出队列'));
    await user.click(button('移出'));
    await waitFor(() => expect(service.calls.at(-1)?.method).toBe('merge_queue_list'));
    expect(writes(service)).toEqual([
      { method: 'merge_recover', params: { ...normal.binding, action: 'withdraw' } },
    ]);
    expect(screen.queryByText('已移出队列')).toBeNull();
  });

  it('drops an open confirmation when the cause, generation or opaque version changes', async () => {
    const service = installService();
    const renderView = (view: MergeRecoveryView) => (
      <MergeQueueView project={project} canWrite data={queue(view)} />
    );
    const { rerender } = renderWithQuery(renderView(target));
    expect(screen.getByText('找不到目标分支 release')).toBeVisible();
    expect(screen.queryByText(/等待前面的|合并到单独分支/)).toBeNull();
    for (const changed of [
      identity,
      { ...identity, binding: { ...identity.binding, entryVersion: 'v2b' } },
    ]) {
      fireEvent.click(button('移出队列'));
      expect(screen.getByRole('dialog')).toBeVisible();
      rerender(renderView(changed));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByText(/user.email/)).toBeVisible();
    }
    expect(service.calls).toEqual([]);
  });

  it('rereads a 409 once and never replays an action on the new cause', async () => {
    let current = target;
    let unlock: (() => void) | undefined;
    let pause = false;
    const service = installService({
      merge_queue_list: () =>
        pause
          ? new Promise((resolve) => {
              unlock = () => resolve(queue(current));
            })
          : queue(current),
      merge_recover: () => {
        current = identity;
        throw httpError(409, 'stale');
      },
    });
    renderWithQuery(<MergeQueueView project={project} canWrite />);
    fireEvent.click(await screen.findByRole('button', { name: '重新检查' }));
    expect(await screen.findByText(/user.email/)).toBeVisible();
    expect(screen.getByText(/条目或权限已变化/)).toBeVisible();
    await waitFor(() => expect(button('刷新队列')).toBeEnabled());
    pause = true;
    fireEvent.click(button('刷新队列'));
    expect(button('重新检查')).toBeDisabled();
    fireEvent.click(button('重新检查'));
    await waitFor(() => expect(unlock).toBeDefined());
    await act(async () => unlock!());
    await waitFor(() => expect(button('重新检查')).toBeEnabled());
    expect(screen.queryByText(/条目或权限已变化/)).toBeNull();
    expect(writes(service)).toEqual([
      { method: 'merge_recover', params: { ...target.binding, action: 'recheck' } },
    ]);
  });

  it('rereads after access is revoked and never falls back to legacy cancellation', async () => {
    const service = installService({
      merge_queue_list: () => queue(identity),
      merge_recover: () => {
        throw httpError(403, 'forbidden');
      },
    });
    renderWithQuery(<MergeQueueView project={project} canWrite />);
    fireEvent.click(await screen.findByRole('button', { name: '移出队列' }));
    fireEvent.click(button('移出'));
    expect(await screen.findByText(/条目或权限已变化/)).toBeVisible();
    expect(screen.queryByText(/user.email|原预期提交|核对目标和交付依据/)).toBeNull();
    expect(screen.queryByRole('button', { name: /移出队列|重新检查/ })).toBeNull();
    expect(service.calls.map(({ method }) => method)).toEqual([
      'merge_queue_list',
      'merge_recover',
      'merge_queue_list',
    ]);
  });

  it('uses the latest operation binding even if the block was first observed earlier', async () => {
    const view = { ...target, binding: { ...target.binding, operationId: 'last-op' } };
    const service = installService({
      merge_queue_list: () => queue(view),
      merge_recover: () => ({ entryId: 'different', accepted: true }),
    });
    renderWithQuery(<MergeQueueView project={project} canWrite />);
    fireEvent.click(await screen.findByRole('button', { name: '重新检查' }));
    expect(await screen.findByText(/未确认受理/)).toBeVisible();
    expect(writes(service)).toEqual([
      { method: 'merge_recover', params: { ...view.binding, action: 'recheck' } },
    ]);
    expect(service.calls.at(-1)?.method).toBe('merge_queue_list');
  });

  it('keeps unverified, read-only, inconsistent and in-flight entries off legacy paths', () => {
    const unavailable: MergeRecoveryView = {
      ...target,
      block: { ...target.block!, reason: 'verification_unavailable' },
    };
    const { rerender } = renderWithQuery(
      <MergeQueueView project={project} data={queue(unavailable)} />,
    );
    expect(screen.getByText('无法核实合并条件')).toBeVisible();
    const assertNoWrite = () =>
      expect(screen.queryByRole('button', { name: /移出|重新检查|取消|单独分支/ })).toBeNull();
    assertNoWrite();
    for (const data of [
      queue({ ...target, allowedActions: [] }),
      queue({ ...target, binding: { ...target.binding, projectId: 'other' } }),
      queue({ ...target, binding: { ...target.binding, generation: 2 } }),
      queue(target, {
        execution: {
          operationId: 'op1',
          attemptId: 'a',
          executor: 'git',
          action: 'hooks',
          state: 'unknown',
          stopRequested: true,
          stopConfirmed: false,
          allowedActions: ['merge_cancel'],
        },
      }),
    ]) {
      rerender(<MergeQueueView project={project} data={data} canWrite />);
      assertNoWrite();
    }
    expect(screen.getByText(/仍保留占用/)).toBeVisible();
  });
});

describe('42.1.3 remote receipt and local sync', () => {
  it.each(['unconfirmed', 'awaiting_remote_proof'])(
    'withholds legacy retries while %s',
    (pushError) => {
      renderWithQuery(
        <MergeQueueView
          project={project}
          canWrite
          data={queue(failed, { recovery: undefined, pushError })}
        />,
      );
      expect(screen.getByText(/推送结果未知/)).toBeVisible();
      expect(screen.queryByRole('button', { name: /推送|撤销合并/ })).toBeNull();
    },
  );

  it('does not expose a stale retry on a reverted entry', () => {
    renderWithQuery(
      <MergeQueueView
        project={project}
        canWrite
        data={queue(failed, { revertedByTaskId: 'undo' })}
      />,
    );
    expect(screen.getByText('已撤销')).toBeVisible();
    expect(screen.queryByRole('button', { name: /推送|撤销合并/ })).toBeNull();
  });
  it.each([
    [pending, '重新检查本地', 'sync_local'],
    [failed, '重试推送', 'retry_push'],
  ] as const)('sends only the original binding and %s action', async (view, label, action) => {
    let current = view;
    const service = installService({
      merge_queue_list: () => queue(current),
      merge_recover: () => {
        current = done;
        return { entryId: 'e1', accepted: true };
      },
    });
    renderWithQuery(<MergeQueueView project={project} canWrite />);
    const trigger = await screen.findByRole('button', { name: label });
    expect(screen.getByText('origin/release')).toBeVisible();
    expect(screen.getByText(revision)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: action === 'sync_local' ? /推送/ : /重新检查本地/ }),
    ).toBeNull();
    fireEvent.click(trigger);
    expect(await screen.findByText('已合并并推送到 release')).toBeVisible();
    expect(screen.getByText('本地已同步')).toBeVisible();
    expect(screen.getByText(/后续 CI/)).toBeVisible();
    expect(writes(service)).toEqual([
      { method: 'merge_recover', params: { ...view.binding, action } },
    ]);
  });

  it('requires a matching grant and confirmed rejection before retrying, even with a legacy failed status', () => {
    const renderView = (view: MergeRecoveryView) => (
      <MergeQueueView project={project} canWrite data={queue(view)} />
    );
    const { rerender } = renderWithQuery(
      renderView({ ...unknown, allowedActions: ['retry_push', 'sync_local'] }),
    );
    expect(screen.getByText(/正在核对原推送/)).toBeVisible();
    expect(screen.queryByText(/推送失败/)).toBeNull();
    expect(screen.queryByRole('button', { name: /推送|重新检查本地|撤销合并/ })).toBeNull();
    for (const view of [pending, failed]) {
      rerender(renderView({ ...view, allowedActions: [] }));
      expect(screen.queryByRole('button', { name: /推送|重新检查本地/ })).toBeNull();
    }
  });

  it('rereads after timeout, ignores a late acknowledgement and suppresses double submission', async () => {
    let late!: (reply: unknown) => void;
    const service = installService({
      merge_queue_list: () => queue(failed),
      merge_recover: () =>
        new Promise((resolve) => {
          late = resolve;
        }),
    });
    renderWithQuery(<MergeQueueView project={project} canWrite />);
    const retry = await screen.findByRole('button', { name: '重试推送' });
    vi.useFakeTimers();
    fireEvent.click(retry);
    expect(retry).toBeDisabled();
    fireEvent.click(retry);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACTION_TIMEOUT_MS);
    });
    expect(screen.getByText(TIMEOUT_REASON)).toBeVisible();
    expect(screen.getByText(/未重发操作/)).toBeVisible();
    await act(async () => late({ entryId: 'e1', accepted: true }));
    expect(screen.queryByText(/请求已受理/)).toBeNull();
    expect(service.calls.map((c) => c.method)).toEqual([
      'merge_queue_list',
      'merge_recover',
      'merge_queue_list',
    ]);
  });

  it.each([
    [target, '合并受阻', '找不到目标分支 release'],
    [pending, '本地待同步', '无需再次推送'],
    [unknown, '推送结果未知', '核对原推送'],
    [failed, '推送失败', '远端拒绝'],
  ] as const)('uses the queue receipt in the task report for %s', async (view, label, detail) => {
    installService({
      tasks_get: () => ({
        task: { id: 't1', projectId: project.id, status: 'DONE', specVersion: 1 },
      }),
      task_report_get: () => ({
        taskId: 't1',
        l0: '已完成',
        l1: [],
        l2: [],
        deviations: [],
        summary: null,
        evidencePurged: false,
      }),
      merge_queue_list: () => queue(view),
    });
    renderWithQuery(<ReportView project={project} taskId="t1" needs={[]} />);
    await waitFor(() => expect(screen.getByTestId('report-l0')).toHaveTextContent(label));
    expect(screen.getByTestId('decision-summary')).toHaveTextContent(detail);
  });
});

describe('42.5 original queue exception', () => {
  const need: NeedsYouItem = {
    itemId: 'merge:e1:1',
    projectId: project.id,
    projectName: project.name,
    taskId: 't1',
    kind: 'merge_blocked',
    createdAt: target.block!.firstSeen,
    mergeBlock: target.block!,
    summary: '原目标分支缺失',
    noticeSummary: '合并受阻',
    link: '/?project=p&view=merge&entry=e1&itemId=merge%3Ae1%3A1&generation=1',
  };

  it('shows the retained work and the original generation in expanded evidence', () => {
    renderWithQuery(
      <MergeQueueView
        project={project}
        data={queue(target)}
        entryId="e1"
        originItem={need}
        canWrite
      />,
    );
    expect(screen.getByText(/原候选和排队位置已保留/)).toBeVisible();
    const summary = screen.getByText('核对目标和交付依据');
    fireEvent.click(summary);
    const evidence = summary.closest('details')!;
    expect(evidence).toHaveTextContent('Libitu · 原目标 release → origin/release');
    expect(evidence).toHaveTextContent('第 1 次阻塞');
    expect(evidence).toHaveTextContent('原候选 c1');
    expect(button('重新检查')).toBeEnabled();
  });

  it.each([
    { link: need.link + '&generation=2' },
    { link: need.link + '&entry=e2' },
    { createdAt: 1 },
    { mergeBlock: { ...need.mergeBlock!, expectedHead: 'changed' } },
  ])('keeps an ambiguous or replaced notice off the queue controls %#', (patch) => {
    renderWithQuery(
      <MergeQueueView
        project={project}
        data={queue(target)}
        entryId="e1"
        originItem={{ ...need, ...patch }}
        canWrite
      />,
    );
    expect(screen.getByText(/原条目已变化/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /重新检查|移出队列/ })).toBeNull();
  });

  it('cannot apply a delayed acknowledgement to a replacement block at the same entry', async () => {
    let finish!: (reply: unknown) => void;
    const service = installService({
      merge_recover: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    const page = (view: MergeRecoveryView) => (
      <MergeQueueView project={project} data={queue(view)} entryId="e1" canWrite />
    );
    const { rerender } = renderWithQuery(page(target));
    fireEvent.click(button('重新检查'));
    rerender(page(identity));
    expect(button('重新检查')).toBeDisabled();
    await act(async () => finish({ entryId: 'e1', accepted: true }));
    expect(screen.getByText(/原记录已变化/)).toBeVisible();
    expect(screen.queryByText(/请求已受理/)).toBeNull();
    expect(screen.getByText(/user.email/)).toBeVisible();
    expect(writes(service)).toEqual([
      { method: 'merge_recover', params: { ...target.binding, action: 'recheck' } },
    ]);
  });

  it('discards a late access refusal after leaving the original project', async () => {
    let reject!: (error: Error) => void;
    const other = { ...project, id: 'other', name: 'Other' };
    const service = installService({
      merge_queue_list: ({ projectId }) =>
        queue(
          projectId === other.id
            ? { ...identity, binding: { ...identity.binding, projectId: other.id } }
            : target,
        ),
      merge_recover: () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    });
    const page = (selected: typeof project) => (
      <MergeQueueView key={selected.id} project={selected} entryId="e1" canWrite />
    );
    const { rerender } = renderWithQuery(page(project));
    fireEvent.click(await screen.findByRole('button', { name: '重新检查' }));
    rerender(page(other));
    await screen.findByText(/user.email/);
    await act(async () => reject(httpError(403, 'forbidden')));
    expect(screen.queryByText(/条目或权限已变化/)).toBeNull();
    expect(button('重新检查')).toBeEnabled();
    expect(writes(service)).toEqual([
      { method: 'merge_recover', params: { ...target.binding, action: 'recheck' } },
    ]);
  });

  it.each([
    { remoteName: 'another' },
    { commitHash: '1'.repeat(40) },
    { pushError: 'awaiting_remote_proof' },
  ])('hides remote retry when the receipt contradicts the row %#', (patch) => {
    renderWithQuery(<MergeQueueView project={project} data={queue(failed, patch)} canWrite />);
    expect(screen.getByText(/无法核实原条目/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /推送|检查本地|撤销合并/ })).toBeNull();
  });

  it.each([
    ['auth', '远端认证失败'],
    ['protected', '远端分支受保护'],
    ['hook_failed', '推送钩子未通过'],
  ])('explains the %s refusal and limits recovery to the original push', (pushError, reason) => {
    renderWithQuery(
      <MergeQueueView project={project} data={queue(failed, { pushError })} canWrite />,
    );
    expect(screen.getByText(new RegExp(reason))).toBeVisible();
    expect(screen.getByText(/原合并提交已保留/)).toBeVisible();
    expect(button('重试推送')).toBeEnabled();
    expect(screen.queryByRole('button', { name: /检查本地|移出队列/ })).toBeNull();
  });
});
