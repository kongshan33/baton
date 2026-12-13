import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeEventSource, installService, owner, project, renderApp } from './test-helpers';
import type { MergeBlock, MergeRecoveryView, NeedsYouItem } from './types';

const block: MergeBlock = {
  entryId: 'e1',
  generation: 2,
  reason: 'identity_missing',
  firstSeen: 2000,
  targetRef: 'main',
  expectedHead: '1'.repeat(40),
  operationId: null,
};
const notice: NeedsYouItem = {
  projectId: project.id,
  projectName: project.name,
  taskId: 't1',
  kind: 'merge_blocked',
  mergeBlock: block,
  itemId: 'merge:e1:2',
  createdAt: block.firstSeen,
  summary: 'Git 提交身份缺失',
  noticeSummary: '合并受阻',
  link: '/?project=p&view=merge&entry=e1&itemId=merge%3Ae1%3A2&generation=2',
};

function openNotice(url: string, taskId = 't1', generation = 2) {
  history.replaceState(null, '', url);
  const recovery: MergeRecoveryView = {
    binding: {
      projectId: project.id,
      entryId: block.entryId,
      entryVersion: 'v' + generation,
      generation,
      operationId: null,
    },
    block: { ...block, generation },
    receipt: {
      targetRef: 'main',
      remoteName: 'origin',
      revision: null,
      push: null,
      localSync: null,
    },
    allowedActions: ['recheck', 'withdraw'],
  };
  const service = installService({
    identity: () => ({ ...owner, identity: 'user', via: 'command_center' }),
    merge_queue_list: () => ({
      targetBranch: 'main',
      queue: [
        {
          id: 'e1',
          taskId,
          title: '导出日志',
          state: 'queued',
          canCancel: false,
          cancelDisabledReason: 'protected_state',
          recovery,
        },
      ],
      merged: [],
    }),
  });
  service.needs = [notice];
  renderApp();
  return service;
}

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

describe('42.1.2 merge notices', () => {
  it('opens the original entry from a native link without initiating a write', async () => {
    const service = openNotice(notice.link);
    expect(await screen.findByRole('button', { name: '重新检查' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '移出队列' })).toBeEnabled();
    expect(service.calls.filter(({ method }) => method.startsWith('merge_'))).toEqual([
      { method: 'merge_queue_list', params: { projectId: project.id } },
    ]);
  });

  it('keeps the same item and generation through Today and bell navigation', async () => {
    openNotice('/?project=p');
    const user = userEvent.setup();
    const card = await screen.findByRole('article');
    expect(card).toHaveTextContent('合并受阻');
    expect(card).toHaveTextContent(/Git 提交身份.*main/);
    const href = within(card).getByRole('link').getAttribute('href')!;
    await user.click(screen.getByRole('button', { name: '需要你处理的事项，1 项' }));
    const link = within(screen.getByRole('dialog', { name: '通知' })).getByRole('link');
    expect(link).toHaveAttribute('href', href);
    expect(link).toHaveTextContent('合并受阻');
    expect(link).toHaveTextContent(/Git 提交身份.*main/);
    await user.click(link);
    expect(await screen.findByRole('button', { name: '重新检查' })).toBeEnabled();
    expect(Object.fromEntries(new URLSearchParams(location.search))).toMatchObject({
      project: 'p',
      view: 'merge',
      entry: 'e1',
      itemId: notice.itemId,
      generation: '2',
      needTask: 't1',
    });
  });

  it.each([
    notice.link.replace('&generation=2', ''),
    notice.link.replace('generation=2', 'generation=1'),
    notice.link + '&generation=1',
    notice.link.replace('&itemId=merge%3Ae1%3A2', ''),
    notice.link.replace('itemId=merge%3Ae1%3A2', 'itemId=merge%3Ae1%3A1'),
    notice.link.replace('entry=e1', 'entry=e2'),
    notice.link.replace('project=p', 'project=q'),
    notice.link + '&needTask=t2',
  ])('refuses an invalid origin before opening a queue: %s', async (url) => {
    const service = openNotice(url);
    expect(await screen.findByText(/原事项已/)).toBeVisible();
    expect(service.calls.some(({ method }) => method.startsWith('merge_'))).toBe(false);
  });

  it.each([
    ['t2', 2],
    ['t1', 3],
  ] as const)(
    'does not expose a replacement when the queue returns task %s generation %i',
    async (taskId, generation) => {
      openNotice(notice.link, taskId, generation);
      expect(await screen.findByText(/原条目|原事项已/)).toBeVisible();
      expect(screen.queryByText(/导出日志/)).toBeNull();
      expect(screen.queryByRole('button', { name: /重新检查|移出队列/ })).toBeNull();
    },
  );

  it('stops reporting an empty deck and bell when the connection drops', async () => {
    const service = installService();
    renderApp();
    await screen.findByText('暂无待办，待验收数量未知。');
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: '需要你决定和等你验收的数量未知' }));
    expect(screen.getByText(/^待验收数量未知。$/)).toBeVisible();
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(screen.queryByText(/暂无待办|没有待处理的通知/)).toBeNull();
    expect(screen.getByRole('button', { name: '需要你决定和等你验收的数量未知' })).toBeVisible();
    let release!: () => void;
    const snapshot = new Promise<void>((resolve) => {
      release = resolve;
    });
    service.handlers.needs_you_list = async () => {
      await snapshot;
      return { items: [notice], nextCursor: null };
    };
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(FakeEventSource.live).toHaveLength(1));
    act(() => FakeEventSource.live[0].open());
    expect(screen.queryByText(/暂无待办|没有待处理的通知/)).toBeNull();
    await act(async () => release());
    expect(await screen.findByRole('button', { name: '需要你处理的事项，1 项' })).toBeVisible();
  });
});
