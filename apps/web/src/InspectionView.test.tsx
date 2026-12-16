import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTION_TIMEOUT_MS } from './hooks/useAction';
import { mergeTodayPages } from './hooks/useTodayProjection';
import { inspectionRow, plan, prepared, reported, sources } from './inspection-fixture';
import { buildConsolePageUrl, readConsolePage } from './navigate';
import {
  empty,
  httpError,
  installService,
  owner,
  project,
  renderApp,
  type Service,
} from './test-helpers';
import { todayFixture } from './today-fixture';
import type { InspectionReceipt, InspectionView } from './types';

const local = { ...owner, channelClass: 'local' };
const target = { projectId: 'p', inspectionId: prepared.inspectionId };
const active = buildConsolePageUrl({ kind: 'inspect', ...target }, '', '/');
const picker = '/?project=p&view=inspect';
const queued: InspectionView = {
  ...prepared,
  version: 2,
  state: 'queued',
  execution: 'pending',
  operationId: 'op1',
  canStart: false,
};
const running: InspectionView = { ...queued, version: 3, state: 'running', execution: 'running' };
const stopping: InspectionView = {
  ...running,
  version: 4,
  execution: 'unknown',
  stopRequested: true,
  canCancel: false,
};
const cancelled: InspectionView = {
  ...queued,
  version: 5,
  state: 'cancelled',
  execution: null,
  canCancel: false,
};
const receipt = (
  command: InspectionReceipt['command'],
  view: InspectionView,
): InspectionReceipt => ({
  ...target,
  command,
  version: view.version,
  operationId: view.operationId,
  duplicate: false,
});
const calls = (service: Service, method: string) =>
  service.calls.filter((c) => c.method === method).map((c) => c.params);
const button = (name: string) => screen.findByRole('button', { name });
const heading = (name: string) => screen.findByRole('heading', { name, level: 1 });
const actions = (s: Service) =>
  s.calls.filter(({ method }) =>
    /^(?:inspection_(?:prepare|start|cancel)|tasks_|task_|merge_|today_view_set|draft_)/.test(
      method,
    ),
  );
function today(withReport = false) {
  const projection = todayFixture();
  // The server includes the report rows in the snapshot digest.
  if (withReport) projection.snapshotId += '-reported';
  const count = withReport ? 1 : 0;
  projection.counts.acceptance = count;
  projection.counts.inspections = count;
  projection.sections.acceptance!.items = withReport ? [inspectionRow] : [];
  return { ...empty, projection };
}
function open(href: string, handlers: Partial<Service['handlers']> = {}) {
  history.replaceState(null, '', href);
  const service = installService({
    identity: () => local,
    today_get: () => today(),
    inspection_sources: () => sources,
    inspection_get: () => prepared,
    ...handlers,
  });
  return { service, app: renderApp() };
}

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('42.6.1 from Today to a fixed snapshot', () => {
  it('previews only the two branches, confirms the displayed snapshot once and follows its report', async () => {
    const user = userEvent.setup();
    let state = prepared;
    const { service } = open('/?project=p', {
      today_get: () => today(state === reported),
      inspection_prepare: () => receipt('prepare', prepared),
      inspection_get: () => state,
      inspection_start: () => {
        state = queued;
        return receipt('start', queued);
      },
    });
    const goal = await screen.findByRole('textbox', { name: '用一句话描述目标' });
    await user.type(goal, '保留输入');
    await user.click(await button('帮我检查'));
    expect(location.search).toBe('?project=p&view=inspect');
    expect(await heading('要检查哪些改动？')).toHaveFocus();
    expect(calls(service, 'inspection_sources')).toEqual([{ projectId: 'p' }]);
    expect(actions(service)).toEqual([]);
    await user.selectOptions(screen.getByRole('combobox', { name: '来源分支' }), 'topic');
    await user.click(await button('预览改动'));
    const start = await button('确认并开始检查');
    expect(location.search).toBe(active.slice(1));
    expect(screen.getByText(plan.source.commit)).toBeVisible();
    expect(screen.getByText(plan.base.commit)).toBeVisible();
    expect(actions(service)).toEqual([
      {
        method: 'inspection_prepare',
        params: {
          projectId: 'p',
          baseBranch: 'main',
          sourceBranch: 'topic',
          idempotencyKey: expect.any(String),
        },
      },
    ]);
    fireEvent.click(start);
    fireEvent.click(start);
    expect(await heading('检查正在排队')).toBeVisible();
    expect(calls(service, 'inspection_start')).toEqual([
      {
        ...target,
        version: 1,
        snapshotDigest: prepared.snapshotDigest,
        idempotencyKey: expect.any(String),
      },
    ]);
    expect(actions(service)[0].params.idempotencyKey).not.toBe(
      actions(service)[1].params.idempotencyKey,
    );
    await user.click(await button('后台继续，返回今天'));
    expect(await screen.findByRole('textbox', { name: '用一句话描述目标' })).toHaveValue(
      '保留输入',
    );
    state = running;
    await user.click(await button('返回上次检查'));
    expect(await heading('正在检查固定快照')).toBeVisible();
    expect(screen.queryByText(/已通过|独立审查通过/)).toBeNull();
    state = reported;
    await user.click(await button('刷新'));
    expect(await heading('本次检查未发现问题')).toBeVisible();
    expect(location.search).toBe(inspectionRow.path.slice(1));
    expect(calls(service, 'inspection_get').at(-1)).toEqual({
      ...target,
      reportVersion: reported.reportVersion,
    });
    expect(await button('标为已阅')).toBeVisible();
    expect(screen.getByRole('main')).not.toHaveTextContent(/帮我修好|签收|入队|推送|DONE/);
    expect(actions(service)).toHaveLength(2);
  });

  it('opens the empty home entry without starting a task or guessing an unavailable provider', async () => {
    const { service } = open('/', {
      inspection_sources: () => ({
        ...sources,
        available: false,
        reason: 'inspection_unavailable',
      }),
    });
    fireEvent.click(await button('检查已有改动'));
    expect(await screen.findByText(/暂时无法检查固定提交/)).toBeVisible();
    expect(within(screen.getByRole('main')).queryByRole('combobox')).toBeNull();
    expect(actions(service)).toEqual([]);
  });

  it.each([{ freshness: 'changed' }, { freshness: 'unknown' }, { canStart: false }] as const)(
    'requires new confirmation when the original permission is missing (%j)',
    async (patch) => {
      const { service } = open(active, { inspection_get: () => ({ ...prepared, ...patch }) });
      fireEvent.click(await button('重新选择改动'));
      expect(await heading('要检查哪些改动？')).toBeVisible();
      expect(actions(service)).toEqual([]);
      expect(screen.queryByRole('button', { name: '确认并开始检查' })).toBeNull();
    },
  );

  it('withholds confirmation when the plan no longer identifies fixed commits', async () => {
    const { service } = open(active, {
      inspection_get: () => ({
        ...prepared,
        plan: { ...plan, source: { ...plan.source, commit: 'topic' } },
      }),
    });
    expect(await screen.findByText(/检查记录已变化/)).toBeVisible();
    expect(screen.queryByRole('button', { name: '确认并开始检查' })).toBeNull();
    expect(actions(service)).toEqual([]);
  });

  it('rejects a stale confirmation, then prepares a new inspection under a new key', async () => {
    const user = userEvent.setup();
    const second = {
      ...prepared,
      inspectionId: 'inspection:two' as const,
      snapshotDigest: 'd'.repeat(64),
    };
    const { service } = open(active, {
      inspection_get: ({ inspectionId }) =>
        inspectionId === second.inspectionId ? second : prepared,
      inspection_start: () => {
        throw httpError(409, 'stale');
      },
      inspection_prepare: () => ({
        ...receipt('prepare', second),
        inspectionId: second.inspectionId,
      }),
    });
    await user.click(await button('确认并开始检查'));
    expect(await screen.findByText(/检查记录已变化/)).toBeVisible();
    await user.click(await button('重新选择改动'));
    await user.selectOptions(await screen.findByRole('combobox', { name: '来源分支' }), 'topic');
    await user.click(await button('预览改动'));
    expect(await button('确认并开始检查')).toBeEnabled();
    expect(calls(service, 'inspection_get').at(-1)).toEqual({
      projectId: 'p',
      inspectionId: second.inspectionId,
    });
    const writes = actions(service);
    expect(writes.map((c) => c.method)).toEqual(['inspection_start', 'inspection_prepare']);
    expect(writes[0].params.idempotencyKey).not.toBe(writes[1].params.idempotencyKey);
  });
});

describe('42.6.1 cancellation and recovery', () => {
  it('shows a pre-launch denial without claiming that any checks ran', async () => {
    const { service } = open(active, {
      inspection_get: () => ({
        ...queued,
        version: 3,
        state: 'failed',
        failure: 'authorization_changed',
        execution: null,
        canCancel: false,
      }),
    });
    expect(await heading('检查未完成')).toBeVisible();
    expect(screen.getByText(/授权已变化，检查未启动/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /确认并开始|取消检查/ })).toBeNull();
    expect(actions(service)).toEqual([]);
  });

  it('cancels an unclaimed check only after reading its terminal state', async () => {
    let state = queued;
    const { service } = open(active, {
      inspection_get: () => state,
      inspection_cancel: () => {
        state = { ...cancelled, version: queued.version + 1 };
        return receipt('cancel', state);
      },
    });
    fireEvent.click(await button('取消检查'));
    expect(await heading('检查已取消')).toBeVisible();
    expect(calls(service, 'inspection_get')).toEqual([target, target]);
    expect(actions(service)).toHaveLength(1);
    expect(screen.queryByRole('button', { name: '取消检查' })).toBeNull();
  });

  it('rereads the original inspection when a claim races cancellation and waits for another click', async () => {
    let state = queued;
    const { service } = open(active, {
      inspection_get: () => state,
      inspection_cancel: ({ version }) => {
        if (version === queued.version) {
          state = running;
          throw httpError(409, 'claimed');
        }
        state = stopping;
        return receipt('cancel', state);
      },
    });
    fireEvent.click(await button('取消检查'));
    expect(await screen.findByText(/本次取消未受理/)).toBeVisible();
    expect(await heading('正在检查固定快照')).toBeVisible();
    expect(calls(service, 'inspection_cancel')).toHaveLength(1);
    fireEvent.click(await button('取消检查'));
    expect(await heading('正在取消检查')).toBeVisible();
    const writes = calls(service, 'inspection_cancel');
    expect(writes.map((c) => c.version)).toEqual([queued.version, running.version]);
    expect(writes[0].idempotencyKey).not.toBe(writes[1].idempotencyKey);
  });

  it('reopens an unknown stop and polls until its terminal record without releasing early', async () => {
    let state = running;
    const { service, app } = open(active, {
      inspection_get: () => state,
      inspection_cancel: () => {
        state = stopping;
        return receipt('cancel', stopping);
      },
    });
    fireEvent.click(await button('取消检查'));
    expect(await heading('正在取消检查')).toBeVisible();
    app.unmount();
    renderApp();
    expect(await screen.findByText(/执行状态未知，仍保留占用/)).toBeVisible();
    expect(screen.queryByText('检查已取消')).toBeNull();
    expect(screen.queryByRole('button', { name: '取消检查' })).toBeNull();
    state = cancelled;
    await waitFor(() => expect(screen.getByRole('heading', { name: '检查已取消' })).toBeVisible(), {
      timeout: 4500,
    });
    expect(actions(service)).toEqual([
      {
        method: 'inspection_cancel',
        params: {
          ...target,
          version: running.version,
          snapshotDigest: running.snapshotDigest,
          idempotencyKey: expect.any(String),
        },
      },
    ]);
  });

  it('reads a timed-out start by its original key, ignores late replies and does not replay', async () => {
    let resolve!: (r: InspectionReceipt) => void;
    let state = prepared;
    const { service } = open(active, {
      inspection_get: () => state,
      inspection_start: () =>
        new Promise<InspectionReceipt>((done) => {
          resolve = done;
        }),
      inspection_receipt_get: () => {
        state = running;
        return { ...receipt('start', queued), duplicate: true };
      },
    });
    const start = await button('确认并开始检查');
    vi.useFakeTimers();
    fireEvent.click(start);
    expect(start).toBeDisabled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACTION_TIMEOUT_MS);
    });
    const [{ idempotencyKey }] = calls(service, 'inspection_start');
    expect(calls(service, 'inspection_receipt_get')).toEqual([{ projectId: 'p', idempotencyKey }]);
    expect(screen.getByText('正在检查固定快照')).toBeVisible();
    await act(async () =>
      resolve({ ...receipt('start', queued), inspectionId: 'inspection:other' }),
    );
    expect(actions(service)).toHaveLength(1);
    expect(location.search).toBe(active.slice(1));
  });

  it('recovers an interrupted preview on reload, without resending a missing command', async () => {
    const user = userEvent.setup();
    const { service, app } = open(picker, {
      inspection_prepare: () => {
        throw httpError(503, 'offline');
      },
      inspection_receipt_get: () => {
        throw httpError(404, 'missing');
      },
    });
    await user.selectOptions(await screen.findByRole('combobox', { name: '来源分支' }), 'topic');
    await user.click(await button('预览改动'));
    expect(await screen.findByText(/尚未查到本次回执/)).toBeVisible();
    app.unmount();
    service.handlers.inspection_receipt_get = () => receipt('prepare', prepared);
    renderApp();
    expect(await button('确认并开始检查')).toBeEnabled();
    expect(actions(service)).toHaveLength(1);
    const { idempotencyKey } = actions(service)[0].params;
    expect(calls(service, 'inspection_receipt_get')).toEqual(
      Array(2).fill({ projectId: 'p', idempotencyKey }),
    );
  });

  it('keeps an unresolved command across a rejected historical read and recovers only by its original key', async () => {
    let state = prepared;
    const { service, app } = open(active, {
      inspection_start: () => ({}),
      inspection_receipt_get: () => {
        throw httpError(503, 'offline');
      },
      inspection_get: ({ reportVersion }) => {
        if (reportVersion) throw httpError(409, 'stale');
        return state;
      },
    });
    fireEvent.click(await button('确认并开始检查'));
    expect(await screen.findByText(/尚未确认操作结果/)).toBeVisible();
    app.unmount();
    history.replaceState(null, '', inspectionRow.path);
    const stale = renderApp();
    expect(await screen.findByText(/检查记录已变化/)).toBeVisible();
    stale.unmount();
    service.handlers.inspection_receipt_get = () => receipt('start', queued);
    state = running;
    history.replaceState(null, '', active);
    renderApp();
    expect(await heading('正在检查固定快照')).toBeVisible();
    expect(actions(service)).toHaveLength(1);
    const { idempotencyKey } = actions(service)[0].params;
    expect(calls(service, 'inspection_receipt_get')).toEqual(
      Array(2).fill({ projectId: 'p', idempotencyKey }),
    );
  });

  it('ignores a late receipt after switching projects', async () => {
    let finish!: (r: InspectionReceipt) => void;
    const { service } = open(active, {
      identity: () => ({ ...local, projects: ['p', 'q'] }),
      projects_list: () => ['p', 'q'].map((id) => ({ ...project, id, name: id })),
      today_get: ({ projectId }) => ({ ...empty, projection: todayFixture(String(projectId)) }),
      inspection_sources: ({ projectId }) => ({ ...sources, projectId }),
      inspection_start: () =>
        new Promise<InspectionReceipt>((done) => {
          finish = done;
        }),
    });
    fireEvent.click(await button('确认并开始检查'));
    await act(async () => {
      history.pushState(null, '', '/?project=q&view=inspect');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await act(async () => finish(receipt('start', queued)));
    expect(location.search).toBe('?project=q&view=inspect');
    expect(await heading('要检查哪些改动？')).toBeVisible();
    expect(calls(service, 'inspection_get')).toEqual([target]);
    expect(calls(service, 'inspection_receipt_get')).toEqual([]);
    expect(actions(service)).toHaveLength(1);
  });
});

describe('42.6.1 report links and personal state', () => {
  it('opens the exact Today report and writes only after the user marks it read', async () => {
    const user = userEvent.setup();
    const { service } = open('/?project=p', {
      today_get: () => today(true),
      inspection_get: () => reported,
      today_view_set: () => ({ applied: true, revision: 1, duplicate: false }),
    });
    const article = (await screen.findByText(inspectionRow.title)).closest('li')!;
    expect(article).toHaveTextContent('检查报告 · 只读');
    await user.click(within(article).getByRole('button', { name: '查看' }));
    expect(await heading('本次检查未发现问题')).toBeVisible();
    expect(location.search).toBe(inspectionRow.path.slice(1));
    expect(actions(service)).toEqual([]);
    expect(calls(service, 'inspection_get')).toEqual([
      { ...target, reportVersion: reported.reportVersion },
    ]);
    await user.click(await button('标为已阅'));
    expect(actions(service)).toEqual([
      {
        method: 'today_view_set',
        params: { key: inspectionRow.view.key, action: 'mark_read', expectedRevision: 0 },
      },
    ]);
  });

  it.each([
    { ...reported, projectId: 'q' },
    { ...reported, inspectionId: 'inspection:wrong' },
    { ...reported, reportVersion: 'a'.repeat(64) },
    { ...reported, report: { ...reported.report!, snapshotDigest: 'd'.repeat(64) } },
    { ...prepared, canStart: true },
  ])('never upgrades a mismatched or unsealed historical target', async (reply) => {
    const { service } = open(inspectionRow.path, {
      today_get: () => today(true),
      inspection_get: () => reply,
    });
    expect(await screen.findByText(/检查记录已变化/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /标为已阅|确认并开始检查/ })).toBeNull();
    expect(actions(service)).toEqual([]);
  });

  it('does not leak evidence or read controls when access is revoked', async () => {
    const { service } = open(inspectionRow.path, {
      today_get: () => today(true),
      inspection_get: () => {
        throw httpError(403, 'private details');
      },
    });
    expect(await screen.findByText(/当前会话无权/)).toBeVisible();
    expect(screen.getByRole('main')).not.toHaveTextContent(/private details|标为已阅|calc.py/);
    expect(actions(service)).toEqual([]);
  });

  it.each([{ channelClass: 'mcp' }, { role: 'coordinator' }, { projects: ['q'] }])(
    'does not fall back to another channel, role or project (%j)',
    async (patch) => {
      const { service } = open(inspectionRow.path, { identity: () => ({ ...local, ...patch }) });
      expect(await screen.findByText(/结果链接已失效/)).toBeVisible();
      expect(calls(service, 'inspection_get')).toEqual([]);
      expect(actions(service)).toEqual([]);
    },
  );

  it('rejects task aliases, duplicate fields and incomplete links without substituting a newer result', () => {
    for (const href of [
      '?project=p&inspection=inspection:one',
      '?project=p&view=inspect&view=inspect',
      '?project=p&view=inspect&files=a',
      active.slice(1) + '&running=task',
      inspectionRow.path.slice(1) + '&project=q',
      inspectionRow.path.slice(1) + '&reportVersion=' + reported.reportVersion,
      '?project=p&inspection=task&reportVersion=' + reported.reportVersion,
      '?project=p&report=inspection:one',
      '?project=p&task=inspection:one',
      '?project=p&view=merge&entry=inspection:one',
    ])
      expect(readConsolePage(href)).toEqual({ kind: 'home', invalidReport: true });
    const p = today(true).projection;
    p.sections.acceptance!.items = [
      {
        ...inspectionRow,
        taskId: 'task',
        view: { ...inspectionRow.view, key: { ...inspectionRow.view.key, taskId: 'task' } },
      },
    ];
    expect(() => mergeTodayPages(p)).toThrow();
  });
});
