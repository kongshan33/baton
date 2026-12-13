import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MergeQueueView } from './components/MergeQueueView';
import { httpError, installService, project, renderWithQuery } from './test-helpers';
import type { MergeQueueEntry, MergeRecoveryView, ReportLocator } from './types';

const locator: ReportLocator = {
  projectId: 'p',
  taskId: 'original',
  candidateId: 'c1',
  specVersion: 3,
  resultVersion: 'c'.repeat(64),
  reportVersion: 'a'.repeat(64),
};
const receipt: MergeRecoveryView['receipt'] = {
  targetRef: 'release',
  remoteName: 'origin',
  revision: 'f'.repeat(40),
  push: 'pushed',
  localSync: 'synced',
};

function entry(id = 'mq-1', patch: Partial<typeof receipt> = {}): MergeQueueEntry {
  return {
    id,
    taskId: 'original',
    title: '提交修复',
    candidateId: 'c1',
    specVersion: 3,
    targetBranch: 'release',
    state: 'merged',
    recovery: {
      binding: {
        projectId: 'p',
        entryId: id,
        entryVersion: 'version-' + id,
        generation: null,
        operationId: null,
      },
      block: null,
      receipt: { ...receipt, ...patch },
      allowedActions: [],
    },
  };
}
function report(id = 'mq-1', override: Partial<ReportLocator> = {}) {
  const version = { ...locator, ...override };
  return {
    ...version,
    decision: {
      locator: version,
      disposition: {
        accepted: { eventId: 'event-1', at: 1234 },
        enqueued: { entryId: id, state: 'merged', at: 2345 },
        returned: null,
        delivery: receipt,
      },
    },
  };
}
const view = (item: MergeQueueEntry, onOpenReport = vi.fn()) => (
  <MergeQueueView
    project={project}
    data={{ targetBranch: 'release', queue: [], merged: [item] }}
    entryId={item.id}
    originTaskId="original"
    canWrite
    onOpenReport={onOpenReport}
  />
);

afterEach(() => vi.unstubAllGlobals());

describe('42.4.3 original queue entry and actual delivery', () => {
  it('reads the focused task once and opens only the matching version, without writing', async () => {
    const service = installService({ task_report_get: () => report() });
    const open = vi.fn();
    renderWithQuery(view(entry(), open));
    await screen.findByText('已明确接受');
    expect(screen.getByText('已入队')).toBeVisible();
    expect(screen.getByText('已生成合并提交')).toBeVisible();
    expect(screen.getByText('远端已收到提交')).toBeVisible();
    expect(screen.getByText('本地已同步')).toBeVisible();
    expect(screen.getByText(/后续 CI/)).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: '查看交付依据' }));
    expect(open).toHaveBeenCalledWith(locator);
    expect(service.calls).toEqual([{ method: 'task_report_get', params: { taskId: 'original' } }]);
  });

  it.each([
    report('other-entry'),
    report('mq-1', { candidateId: 'c2' }),
    report('mq-1', { specVersion: 4 }),
    report('mq-1', { projectId: 'other' }),
    report('mq-1', { taskId: 'other' }),
    report('mq-1', { resultVersion: 'missing' }),
    report('mq-1', { reportVersion: 'missing' }),
  ])('does not borrow acceptance from unrelated report %#', async (data) => {
    const service = installService({ task_report_get: () => data });
    renderWithQuery(view(entry()));
    await waitFor(() => expect(service.calls).toHaveLength(1));
    expect(screen.getByText('接受记录待核对')).toBeVisible();
    expect(screen.queryByRole('button', { name: '查看交付依据' })).toBeNull();
  });

  it.each([401, 403, 404, 409, 410])(
    'does not display an old receipt or a write after status %i',
    async (status) => {
      installService({
        task_report_get: () => {
          throw httpError(status, 'denied');
        },
      });
      renderWithQuery(view(entry()));
      await screen.findByText(/原条目已变化/);
      expect(screen.queryByText('提交修复')).toBeNull();
      expect(screen.queryByText('交付完成')).toBeNull();
      expect(screen.queryByRole('button', { name: '查看交付依据' })).toBeNull();
    },
  );

  it.each([
    { localSync: 'pending' as const },
    { push: 'unknown' as const },
    { push: 'failed' as const },
    { revision: null },
    { remoteName: null },
  ])('keeps partial receipts separate and does not claim completed delivery %o', async (patch) => {
    installService({ task_report_get: () => report() });
    renderWithQuery(view(entry('mq-1', patch)));
    await screen.findByText('已明确接受');
    expect(screen.queryByText('交付完成')).toBeNull();
    expect(screen.queryByText('已合并并推送到 release')).toBeNull();
    expect(screen.queryByRole('button', { name: '重试推送' })).toBeNull();
  });

  it('ignores a late response from a previously selected entry', async () => {
    let finish!: (result: unknown) => void;
    let calls = 0;
    installService({
      task_report_get: () =>
        ++calls === 1
          ? new Promise((resolve) => {
              finish = resolve;
            })
          : report('mq-2', { reportVersion: 'b'.repeat(64) }),
    });
    const open = vi.fn();
    const page = renderWithQuery(view(entry(), open));
    await waitFor(() => expect(calls).toBe(1));
    page.rerender(view(entry('mq-2'), open));
    await screen.findByText('已明确接受');
    await act(async () => finish(report()));
    await userEvent.setup().click(screen.getByRole('button', { name: '查看交付依据' }));
    expect(open).toHaveBeenCalledWith({ ...locator, reportVersion: 'b'.repeat(64) });
  });
});

it('retains a labelled task history link for a matching legacy report only', async () => {
  installService({
    task_report_get: () => ({
      taskId: locator.taskId,
      candidateId: locator.candidateId,
      specVersion: locator.specVersion,
    }),
  });
  const open = vi.fn();
  renderWithQuery(<MergeQueueView {...view(entry()).props} onOpenTask={open} />);
  await userEvent.setup().click(await screen.findByRole('button', { name: '查看任务历史' }));
  expect(open).toHaveBeenCalledWith(locator.taskId);
  expect(screen.queryByRole('button', { name: '查看交付依据' })).toBeNull();
});
