import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ResolvePanel, ResolveResult } from './components/ResolvePanel';
import type { DependencyPreview, ResolveAction, ResolveReceipt, ResolveRole } from './types';

const target = { projectId: 'project', taskId: 'task', itemId: 'task:task', requestId: 'request' };
const reviewer: ResolveRole = {
  roleKey: 'key-a',
  integrationId: 'review-tool',
  role: 'reviewer',
  version: '2.0',
  status: 'expired',
  reason: 'identity_changed',
  canRetry: true,
  expectedCertificationRuns: 1,
  mayConsumeModelQuota: true,
};
const routing: ResolveAction = {
  ...target,
  version: 'v1',
  returnId: 'original',
  path: '/?project=project&running=task',
  candidateId: 'retained',
  kind: 'routing',
  blockedBy: null,
  roles: [reviewer],
  canContinueAfterPass: false,
  canRetryRouting: false,
  queueOnly: false,
  dependency: null,
};
const receipt: ResolveReceipt = {
  ...target,
  ticket: 'ticket',
  action: 'reverify',
  duplicate: false,
  attemptId: 'this-attempt',
  certification: 'ready',
  continuation: 'manual',
  dependency: 'none',
  buildJobId: null,
};
const preview: DependencyPreview = {
  ecosystem: 'npm',
  previousLockfileHash: 'old-lock',
  lockfileHash: 'new-lock',
  changes: [
    { name: 'parser', from: '1.0', to: '2.0' },
    { name: 'extra', from: null, to: '3.0' },
  ],
  files: ['package.json', 'package-lock.json'],
  network: true,
  scripts: false,
  scope: 'one_cache_build',
  digest: 'only-this-snapshot',
};

function mount(fields: Partial<ResolveAction> = {}, result: ResolveReceipt | null = null) {
  const user = userEvent.setup();
  const props = {
    detail: { ...routing, ...fields },
    receipt: result,
    busy: false,
    onRefresh: vi.fn(),
    onSettings: vi.fn(),
    onFleet: vi.fn(),
    onSubmit: vi.fn(),
  };
  const { rerender } = render(<ResolvePanel {...props} />);
  return { user, ...props, rerender };
}

const button = (name: string) => screen.getByRole('button', { name });

describe('42.5.1 original routing request', () => {
  it('explains the cost and keeps automatic continuation off when unavailable', async () => {
    const { user, onSubmit } = mount();
    expect(screen.getByText(/已保留候选 retained/)).toBeVisible();
    expect(screen.getByText(/预计 1 次认证流程，可能消耗模型额度/)).toBeVisible();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    await user.click(button('复验角色'));
    expect(onSubmit).toHaveBeenCalledWith({
      action: 'reverify',
      roleKey: 'key-a',
      continueAfterPass: false,
    });
  });

  it('binds one explicit opt-in to one selected role and drops it on a role change', async () => {
    const { user, onSubmit } = mount({
      roles: [reviewer, { ...reviewer, integrationId: 'other', roleKey: 'key-b' }],
      canContinueAfterPass: true,
    });
    const toggle = screen.getByRole('checkbox');
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByRole('radio', { name: /other/ }));
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await user.click(button('复验角色'));
    expect(onSubmit.mock.calls).toEqual([
      [{ action: 'reverify', roleKey: 'key-b', continueAfterPass: true }],
    ]);
  });

  it('separates login, quota and unconfirmed cleanup from a certification retry', async () => {
    const reasons = ['login', 'quota', 'cleanup_unconfirmed'] as const;
    const { user, onSettings, onRefresh, onSubmit, onFleet } = mount({
      roles: reasons.map((reason) => ({ ...reviewer, roleKey: reason, reason, canRetry: false })),
    });
    for (const text of [/在原工具中重新登录/, /复验无法恢复额度/, /尚未确认停写/]) {
      expect(screen.getByText(text)).toBeVisible();
    }
    await user.click(button('前往设置'));
    await user.click(button('前往 Agent 舰队'));
    await user.click(button('重新核对'));
    for (const callback of [onSettings, onFleet, onRefresh])
      expect(callback).toHaveBeenCalledOnce();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('requires manual retry on the refreshed original request and preserves it after dismissal', async () => {
    const { user, onSubmit } = mount({ canRetryRouting: true, roles: [] }, receipt);
    const dialog = screen.getByRole('dialog', { name: '复验已通过' });
    expect(within(dialog).getByRole('button', { name: '重试派工' })).toBeEnabled();
    await user.click(within(dialog).getByRole('button', { name: '关闭' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onSubmit).not.toHaveBeenCalled();
    await user.click(button('重试派工'));
    expect(onSubmit.mock.calls).toEqual([[{ action: 'retry_routing' }]]);
  });

  it('offers only a queue retry for capacity and never claims a dispatch from a duplicate receipt', async () => {
    const { user, onSubmit, rerender, ...props } = mount({
      canRetryRouting: true,
      queueOnly: true,
    });
    expect(screen.getByText(/槽位已满/)).toBeVisible();
    await user.click(button('重新排队'));
    expect(onSubmit).toHaveBeenCalledWith({ action: 'retry_routing' });
    rerender(
      <ResolvePanel
        {...props}
        onSubmit={onSubmit}
        receipt={{ ...receipt, continuation: 'requeued', duplicate: true }}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('已重新排队，实际派工请查看任务进度');
    expect(screen.getByRole('status')).toHaveTextContent('没有重复提交');
    expect(screen.queryByRole('button', { name: '重新排队' })).toBeNull();
  });

  it.each(['certification_failed', 'certification_blocked'] as const)(
    'keeps the candidate after %s and reports the original attempt',
    (certification) => {
      mount({}, { ...receipt, certification });
      expect(screen.getByRole('status')).toHaveTextContent(
        certification === 'certification_failed' ? '复验失败' : '复验受阻',
      );
      expect(screen.getByRole('status')).toHaveTextContent('this-attempt');
      expect(screen.getByText(/已保留候选 retained/)).toBeVisible();
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it.each(['invalidated', 'pending'] as const)(
    'holds writes while the original continuation is %s',
    (continuation) => {
      mount({ canRetryRouting: true }, { ...receipt, continuation });
      expect(screen.queryByRole('button', { name: '重试派工' })).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent(
        continuation === 'invalidated' ? '接续已失效' : '自动接续待核对',
      );
    },
  );
});

describe('42.5.2 single cache build', () => {
  const item = { ...routing, kind: 'dependency' as const, roles: [], dependency: preview };
  it.each([
    ['拒绝本次构建', 'reject_dependency'],
    ['批准本次构建', 'approve_dependency'],
  ])('binds %s only to the displayed preview', async (label, action) => {
    const { user, onSubmit, rerender, ...props } = mount(item);
    const changes = screen.getByRole('list', { name: '依赖变化' });
    for (const text of [
      'parser · 1.0 → 2.0',
      'extra · 新增 → 3.0',
      'package-lock.json',
      'old-lock → new-lock',
    ]) {
      expect(changes).toHaveTextContent(text);
    }
    expect(screen.getByText('构建期间允许联网')).toBeVisible();
    expect(screen.getByText('禁止执行')).toBeVisible();
    expect(screen.getByText(/仅按以上版本构建一次缓存/)).toBeVisible();
    await user.click(button(label));
    expect(onSubmit.mock.calls).toEqual([[{ action, previewDigest: preview.digest }]]);
    rerender(<ResolvePanel {...props} onSubmit={onSubmit} busy />);
    expect(button('批准本次构建')).toBeDisabled();
    expect(button('拒绝本次构建')).toBeDisabled();
  });

  it('exposes no sensitive details on permission loss and no decision on an incomplete preview', () => {
    const {
      rerender,
      user: _,
      ...props
    } = mount({ ...item, blockedBy: 'owner_required', roles: [reviewer] }, receipt);
    expect(screen.getByText(/请联系所有者/)).toBeVisible();
    expect(document.body).not.toHaveTextContent(
      /review-tool|parser|new-lock|this-attempt|retained/,
    );
    rerender(
      <ResolvePanel
        {...props}
        receipt={null}
        detail={{ ...item, dependency: { ...preview, digest: '' } }}
      />,
    );
    expect(screen.getByText(/无法核实依赖变化/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /本次构建/ })).toBeNull();
  });

  it('separates approval from build creation and states that rejection never builds', () => {
    const approved = {
      ...receipt,
      action: 'approve_dependency' as const,
      dependency: 'approved' as const,
      attemptId: null,
      certification: 'none' as const,
      continuation: 'none' as const,
    };
    const { rerender } = render(<ResolveResult receipt={approved} />);
    expect(screen.getByRole('status')).toHaveTextContent('尚未确认创建构建任务');
    rerender(<ResolveResult receipt={{ ...approved, buildJobId: 'cache-job' }} />);
    expect(screen.getByRole('status')).toHaveTextContent('结果待核对 · cache-job');
    rerender(
      <ResolveResult
        receipt={{ ...approved, action: 'reject_dependency', dependency: 'rejected' }}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('已拒绝，本次不会联网或构建');
  });
});
