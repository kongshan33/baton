import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { installService, renderApp, httpError } from './test-helpers';
import type { AgentView } from './types';

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});
const failed: AgentView = {
  id: 'acp-1',
  setupId: 'setup-1',
  canRetryConnection: true,
  kind: 'acp',
  name: 'Example',
  roles: ['reviewer'],
  status: 'connection_failed',
  failedStep: 'handshake_timeout',
  runtimeStatus: 'offline',
  developer: false,
  reviewer: false,
  filesystemSandboxCertified: false,
  qaWriteScopeCertified: false,
  qaAuthor: { status: 'pending', missing: ['qa_write_scope'] },
};
it('validates inputs, preserves the request key across a lost response, then retries and removes the setup', async () => {
  history.replaceState(null, '', '/?view=agents');
  let rows: AgentView[] = [];
  let attempts = 0;
  const service = installService({
    agents_list: () => rows,
    integrations_add: () => {
      if (++attempts === 1) throw httpError(503, '连接中断');
      rows = [failed];
      return {};
    },
    integrations_retry: () => {
      rows = [{ ...failed, status: 'certifying', runtimeStatus: 'busy', failedStep: undefined }];
      return {};
    },
    integrations_remove: () => {
      rows = [];
      return {};
    },
  });
  const user = userEvent.setup();
  renderApp();
  await user.click(await screen.findByRole('button', { name: '添加 ACP Agent' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText(/以你的用户权限运行/)).toBeInTheDocument();
  const save = dialog.getByRole('button', { name: '保存并检查连接' });
  await user.type(dialog.getByLabelText('启动命令'), 'fixture acp');
  expect(save).toBeDisabled();
  await user.click(dialog.getByRole('checkbox', { name: '独立审查' }));
  const env = dialog.getByLabelText(/环境变量名/);
  await user.type(env, 'EXAMPLE_KEY=value');
  expect(save).toBeDisabled();
  await user.clear(env);
  await user.type(env, 'EXAMPLE_KEY');
  await user.click(save);
  expect(await dialog.findByText('连接中断')).toBeInTheDocument();
  await user.click(save);
  const card = within(await screen.findByRole('article', { name: 'Example' }));
  expect(card.getByText(/连接检查失败 · 握手超时/)).toBeInTheDocument();
  expect(card.getByText('声明支持 · 未验证 · 不派单')).toBeInTheDocument();
  expect(card.getByText('未验证 · 不派单')).toBeInTheDocument();
  const adds = service.calls.filter((c) => c.method === 'integrations_add');
  expect(adds).toHaveLength(2);
  expect(adds[0].params).toEqual({
    command: 'fixture acp',
    roles: ['reviewer'],
    envNames: ['EXAMPLE_KEY'],
    idempotencyKey: expect.any(String),
  });
  expect(adds[1]).toEqual(adds[0]);
  await user.click(card.getByRole('button', { name: '重试' }));
  expect(await card.findByText('正在认证角色')).toBeInTheDocument();
  await user.click(card.getByRole('button', { name: '移除 Agent' }));
  expect(service.calls.some((c) => c.method === 'integrations_remove')).toBe(false);
  await user.click(card.getByRole('button', { name: '确认移除' }));
  expect(await screen.findByText('当前没有可见的 Agent。')).toBeInTheDocument();
  for (const method of ['integrations_retry', 'integrations_remove'])
    expect(service.calls).toContainEqual({ method, params: { integrationId: 'setup-1' } });
});
it('refreshes changed runtime and verification within three seconds, with read-only access', async () => {
  history.replaceState(null, '', '/?view=agents');
  let row = { ...failed };
  installService({
    agents_list: () => [row],
    identity: () => ({ id: 'reader', role: 'coordinator', projects: ['p'] }),
  });
  renderApp();
  const card = within(await screen.findByRole('article', { name: 'Example' }));
  expect(card.getByText('离线')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '添加 ACP Agent' })).toBeNull();
  expect(card.queryByRole('button', { name: '重试' })).toBeNull();
  row = {
    ...row,
    runtimeStatus: 'idle',
    status: 'ready',
    reviewer: true,
    modelFamily: 'example-family',
    qaWriteScopeCertified: true,
    qaAuthor: { status: 'available', missing: [] },
    failedStep: undefined,
  };
  await waitFor(() => expect(card.getByText('空闲')).toBeInTheDocument(), { timeout: 2950 });
  expect(card.getByText('已验证')).toBeInTheDocument();
  expect(card.getByText('example-family')).toBeInTheDocument();
  expect(card.getByText('QA 撰写者可派单')).toBeInTheDocument();
});
it('lets owners trigger certification for uncertified built-in agents directly from fleet cards', async () => {
  history.replaceState(null, '', '/?view=agents');
  let codex: AgentView = {
    id: 'codex',
    certifications: {
      developer: { status: 'pending', expired: false, missing: ['check'], canRetry: true },
      reviewer: {
        status: 'prerequisite',
        expired: false,
        missing: ['review_contract'],
        canRetry: false,
        unavailableReason: 'independent_developer_required',
      },
    },
    kind: 'codex',
    version: '0.172.0',
    roles: ['developer', 'reviewer'],
    runtimeStatus: 'idle',
    developer: false,
    reviewer: false,
    filesystemSandboxCertified: false,
    qaWriteScopeCertified: false,
    qaAuthor: { status: 'pending', missing: ['qa_write_scope'] },
  };
  const service = installService({
    agents_list: () => [codex],
    integrations_certify: () => {
      codex = {
        ...codex,
        status: 'certifying',
        runtimeStatus: 'busy',
        certifications: {
          ...codex.certifications!,
          developer: { ...codex.certifications!.developer, status: 'running', canRetry: false },
        },
      };
      return { integrationId: 'codex', status: 'certifying', roles: ['developer', 'reviewer'] };
    },
  });
  const user = userEvent.setup();
  renderApp();
  const card = within(await screen.findByRole('article', { name: 'codex' }));
  await user.click(card.getByRole('button', { name: '认证开发' }));
  expect(service.calls).toContainEqual({
    method: 'integrations_certify',
    params: { integrationId: 'codex', roles: ['developer'] },
  });
  expect(await card.findByText(/开发认证中/)).toBeInTheDocument();
  expect(card.queryByRole('button', { name: '移除 Agent' })).toBeNull();
});
