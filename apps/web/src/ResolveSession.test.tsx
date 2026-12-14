import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResolveSession } from './components/ResolveSession';
import { ReturnToRequest } from './components/OriginalRequest';
import { receiptMatches } from './components/resolveRequest';
import { ACTION_TIMEOUT_MS } from './hooks/useAction';
import { buildConsolePageUrl, readConsolePage, resolveSettings } from './navigate';
import { httpError, installService } from './test-helpers';
import type { ResolveAction, ResolveReceipt } from './types';

const target = { projectId: 'p', taskId: 'a', itemId: 'task:a', requestId: 'r1' };
const detail: ResolveAction = {
  ...target,
  path: '/?project=p&running=a&itemId=task%3Aa&requestId=r1&decisionId=d1',
  version: 'v1',
  returnId: 'ref',
  candidateId: 'c1',
  kind: 'routing',
  roles: [
    {
      roleKey: 'review-v2',
      integrationId: 'reviewer',
      role: 'reviewer',
      version: '2',
      status: 'expired',
      reason: 'identity_changed',
      canRetry: true,
      expectedCertificationRuns: 1,
      mayConsumeModelQuota: true,
    },
  ],
  canContinueAfterPass: true,
  canRetryRouting: false,
  queueOnly: false,
  dependency: null,
  blockedBy: null,
};
const receipt: ResolveReceipt = {
  ...target,
  ticket: 'one',
  action: 'reverify',
  duplicate: false,
  attemptId: 'mine',
  certification: 'ready',
  continuation: 'manual',
  dependency: 'none',
  buildJobId: null,
};

const button = (name: string) => screen.findByRole('button', { name });
const session = (projectId = 'p', refresh = vi.fn()) => (
  <ResolveSession
    actor="me"
    target={{ ...target, projectId }}
    kind="routing"
    question="Review requires review_contract"
    navigate={vi.fn()}
    refresh={refresh}
  />
);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('42.5 original operation and return', () => {
  it('does not present a rejection with a build job or dispatch as a confirmed decision', () => {
    const rejected = {
      ...receipt,
      action: 'reject_dependency',
      dependency: 'rejected',
      certification: 'none',
      attemptId: null,
      continuation: 'none',
    } satisfies ResolveReceipt;
    const handle = { idempotencyKey: 'key', returnId: 'ref', action: rejected.action };
    expect(receiptMatches(target, handle, rejected)).toBe(true);
    expect(receiptMatches(target, handle, { ...rejected, buildJobId: 'job' })).toBe(false);
    expect(receiptMatches(target, handle, { ...rejected, continuation: 'requeued' })).toBe(false);
  });

  it('requires an explicit retry after a manual pass, bound to the new version', async () => {
    let passed = false;
    const service = installService({
      resolve_action_get: () =>
        passed ? { ...detail, version: 'v2', canRetryRouting: true } : detail,
      resolve_action_set: ({ action }) => {
        if (action === 'reverify') {
          passed = true;
          return receipt;
        }
        return {
          ...receipt,
          ticket: 'two',
          action,
          attemptId: null,
          certification: 'none',
          continuation: 'requeued',
        };
      },
    });
    render(session());
    fireEvent.click(await button('复验角色'));
    const dialog = await screen.findByRole('dialog', { name: '复验已通过' });
    const writes = () =>
      service.calls.filter((c) => c.method === 'resolve_action_set').map((c) => c.params);
    expect(writes()).toEqual([
      {
        ...target,
        action: 'reverify',
        roleKey: 'review-v2',
        version: 'v1',
        continueAfterPass: false,
        idempotencyKey: expect.any(String),
      },
    ]);
    expect(service.calls.at(-1)?.params).toEqual({ ...target, returnId: 'ref' });
    fireEvent.click(within(dialog).getByRole('button', { name: '重试派工' }));
    expect(await screen.findByText(/已重新排队/)).toBeVisible();
    expect(writes()).toHaveLength(2);
    expect(writes()[1]).toEqual({
      ...target,
      action: 'retry_routing',
      version: 'v2',
      idempotencyKey: expect.any(String),
    });
    expect(writes()[1].idempotencyKey).not.toBe(writes()[0].idempotencyKey);
  });

  it('checks the same key after timeout, ignores late success and compares the attempt on reload', async () => {
    let finish!: (r: ResolveReceipt) => void;
    let changed = false;
    const service = installService({
      resolve_action_get: () => detail,
      resolve_action_set: () =>
        new Promise<ResolveReceipt>((resolve) => {
          finish = resolve;
        }),
      resolve_receipt_get: () => ({
        ...receipt,
        attemptId: changed ? 'different' : 'mine',
        certification: 'certifying',
        continuation: 'pending',
      }),
    });
    const first = render(session());
    const submit = await button('复验角色');
    fireEvent.click(screen.getByRole('checkbox'));
    vi.useFakeTimers();
    fireEvent.click(submit);
    fireEvent.click(submit);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACTION_TIMEOUT_MS);
    });
    expect(screen.getByText(/正在复验角色/)).toHaveTextContent('mine');
    const write = service.calls.find((c) => c.method === 'resolve_action_set')!.params;
    expect(write).toMatchObject({ continueAfterPass: true, roleKey: 'review-v2' });
    await act(async () => {
      finish({ ...receipt, continuation: 'requeued' });
    });
    expect(screen.queryByText(/已重新排队/)).toBeNull();
    first.unmount();
    vi.useRealTimers();
    changed = true;
    render(session());
    expect(await screen.findByText(/原事项已处理、已变化/)).toBeVisible();
    expect(screen.queryByText(/different/)).toBeNull();
    expect(service.calls.filter((c) => c.method === 'resolve_action_set')).toHaveLength(1);
    expect(
      service.calls.filter((c) => c.method === 'resolve_receipt_get').map((c) => c.params),
    ).toEqual(Array(2).fill({ projectId: 'p', taskId: 'a', idempotencyKey: write.idempotencyKey }));
  });

  it('rereads on a missing receipt and waits for a new decision, without resending', async () => {
    const service = installService({
      resolve_action_get: () => detail,
      resolve_action_set: () => {
        throw httpError(503, 'offline');
      },
      resolve_receipt_get: () => {
        throw httpError(404, 'missing');
      },
    });
    render(session());
    fireEvent.click(await button('复验角色'));
    expect(await screen.findByText(/尚未查到本次回执/)).toBeVisible();
    expect(service.calls.map((c) => c.method)).toEqual([
      'resolve_action_get',
      'resolve_action_set',
      'resolve_receipt_get',
      'resolve_action_get',
    ]);
    expect(service.calls.at(-1)?.params).toEqual({ ...target, returnId: 'ref' });
    expect(screen.queryByRole('button', { name: '复验角色' })).toBeNull();
    fireEvent.click(await button('重新核对后另行决定'));
    expect(await button('复验角色')).toBeEnabled();
    expect(service.calls.filter((c) => c.method === 'resolve_action_set')).toHaveLength(1);
  });

  it('does not let a late result refresh or authorize a different project', async () => {
    let finish!: (r: ResolveReceipt) => void;
    const refresh = vi.fn();
    const service = installService({
      resolve_action_get: ({ projectId }) =>
        projectId === 'p'
          ? detail
          : {
              ...detail,
              projectId,
              path: detail.path.replace('project=p', 'project=q'),
              blockedBy: 'owner_required',
            },
      resolve_action_set: () =>
        new Promise<ResolveReceipt>((resolve) => {
          finish = resolve;
        }),
    });
    const { rerender } = render(session('p', refresh));
    fireEvent.click(await button('复验角色'));
    rerender(session('q'));
    await act(async () => {
      finish({ ...receipt, continuation: 'requeued' });
    });
    expect(await screen.findByText(/请联系所有者/)).toBeVisible();
    expect(refresh).not.toHaveBeenCalled();
    expect(document.body).not.toHaveTextContent(/已重新排队|reviewer|mine|review_contract/);
    expect(service.calls.filter((c) => c.method === 'resolve_receipt_get')).toHaveLength(0);
  });

  it('removes details on loss of access, without exposing the error body', async () => {
    installService({
      resolve_action_get: () => detail,
      resolve_action_set: () => {
        throw httpError(403, 'private detail');
      },
    });
    render(session());
    expect(await screen.findByText(/review_contract/)).toBeVisible();
    fireEvent.click(await button('复验角色'));
    expect(await screen.findByText(/权限不足/)).toBeVisible();
    expect(document.body).not.toHaveTextContent(/reviewer|review_contract|private detail|候选 c1/);
    expect(screen.queryByRole('button', { name: '复验角色' })).toBeNull();
  });

  it('does not reuse the opt-in across a fingerprint change', async () => {
    let replaced = false;
    const service = installService({
      resolve_action_get: () =>
        replaced
          ? { ...detail, version: 'v2', roles: [{ ...detail.roles[0], roleKey: 'new-key' }] }
          : detail,
    });
    render(session());
    fireEvent.click(await screen.findByRole('checkbox'));
    replaced = true;
    fireEvent.click(await button('重新核对'));
    await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeChecked());
    expect(service.calls.some((c) => c.method === 'resolve_action_set')).toBe(false);
  });

  it.each(['settings', 'agents'] as const)(
    'only round trips the original locator through %s',
    (kind) => {
      const page = resolveSettings(detail, detail.returnId, kind);
      const href = buildConsolePageUrl(page, '?decisionId=old&foo=stale', '/');
      const params = new URLSearchParams(href.slice(1));
      expect(Object.fromEntries(params)).toEqual({
        project: 'p',
        [kind === 'agents' ? 'routingTask' : 'needTask']: 'a',
        itemId: 'task:a',
        requestId: 'r1',
        returnId: 'ref',
        view: kind,
      });
      expect(readConsolePage(params.toString())).toMatchObject(page);
      expect(readConsolePage(params + '&returnId=other').need?.itemId).toBe('');
      expect(readConsolePage(params + '&project=q').need?.itemId).toBe('');
    },
  );

  it.each([
    { projectId: 'q' },
    { requestId: 'replacement' },
    { returnId: 'changed' },
    { path: 'https://example.org/' },
    { path: detail.path + '&running=b' },
  ])('rejects a mismatched settings response %o', async (delta) => {
    const navigate = vi.fn();
    const service = installService({ resolve_action_get: () => ({ ...detail, ...delta }) });
    render(<ReturnToRequest target={target} returnId="ref" navigate={navigate} />);
    fireEvent.click(screen.getByRole('button', { name: /返回任务/ }));
    expect(await screen.findByText(/原事项已处理、已变化/)).toBeVisible();
    expect(service.calls).toEqual([
      { method: 'resolve_action_get', params: { ...target, returnId: 'ref' } },
    ]);
    expect(navigate).not.toHaveBeenCalled();
  });
});
