import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { installService, renderApp, httpError } from './test-helpers';
import type { AgentView } from './types';

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});
const consoleOwner = () => ({
  id: 'owner',
  role: 'owner',
  projects: ['p'],
  identity: 'user',
  via: 'command_center',
  channelClass: 'local',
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
it('discovers local CLIs and separates native registration from confirmation of an ACP connection', async () => {
  history.replaceState(null, '', '/?view=agents');
  let registered = false;
  const service = installService({
    identity: consoleOwner,
    agents_list: () =>
      registered
        ? [{ id: 'codex', kind: 'codex', runtimeStatus: 'idle', developer: false, reviewer: false }]
        : [],
    integrations_discover: () =>
      [
        { kind: 'codex', path: '/bin/codex', binding: 'v1' },
        { kind: 'claude', path: '/bin/claude', binding: 'v2' },
        { kind: 'agy', path: '/My Tools/agy', binding: 'v3' },
      ].filter((tool) => !registered || tool.kind !== 'codex'),
    integrations_register_builtin: () => {
      registered = true;
      return { integrationId: 'codex' };
    },
  });
  const user = userEvent.setup();
  renderApp();
  const section = within(await screen.findByRole('region', { name: '本机工具' }));
  const add = await section.findByRole('button', { name: '添加 Codex' });
  expect(section.getByText('Claude Code')).toBeVisible();
  expect(section.getByText('Antigravity')).toBeVisible();
  expect(screen.queryByText('当前没有可见的 Agent。')).toBeNull();
  expect(screen.queryByRole('article')).toBeNull();
  expect(
    service.calls.filter((c) => c.method.startsWith('integrations_')).map((c) => c.method),
  ).toEqual(['integrations_discover']);
  await user.click(add);
  const card = await screen.findByRole('article', { name: 'codex' });
  expect(within(card).getByText('暂无已认证角色')).toBeVisible();
  expect(service.calls.filter((c) => c.method === 'integrations_register_builtin')).toEqual([
    { method: 'integrations_register_builtin', params: { kind: 'codex', binding: 'v1' } },
  ]);
  expect(section.queryByRole('button', { name: '添加 Codex' })).toBeNull();
  await user.click(section.getByRole('button', { name: '配置 ACP' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByLabelText('启动命令')).toHaveValue('"/My Tools/agy" acp');
  expect(dialog.getByRole('button', { name: '保存并检查连接' })).toBeDisabled();
  expect(dialog.getByText(/可能消耗模型额度/)).toBeVisible();
  expect(
    service.calls.some((c) => ['integrations_add', 'integrations_certify'].includes(c.method)),
  ).toBe(false);
});
it('validates inputs and preserves the request key across a lost response', async () => {
  history.replaceState(null, '', '/?view=agents');
  let rows: AgentView[] = [];
  let attempts = 0;
  const service = installService({
    identity: consoleOwner,
    agents_list: () => rows,
    integrations_add: () => {
      if (++attempts === 1) throw httpError(503, '连接中断');
      rows = [failed];
      return {};
    },
  });
  const user = userEvent.setup();
  renderApp();
  await user.click(await screen.findByRole('button', { name: '添加 ACP Agent' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText(/以你的用户权限运行/)).toBeInTheDocument();
  const save = dialog.getByRole('button', { name: '保存并检查连接' });
  fireEvent.change(dialog.getByLabelText('启动命令'), { target: { value: 'fixture acp' } });
  expect(save).toBeDisabled();
  await user.click(dialog.getByRole('checkbox', { name: '独立审查' }));
  const env = dialog.getByLabelText(/环境变量名/);
  fireEvent.change(env, { target: { value: 'EXAMPLE_KEY=value' } });
  expect(save).toBeDisabled();
  fireEvent.change(env, { target: { value: 'EXAMPLE_KEY' } });
  await user.click(save);
  expect(await dialog.findByText('连接中断')).toBeInTheDocument();
  await user.click(save);
  const summary = within(await screen.findByRole('article', { name: 'Example' }));
  expect(summary.getByText('连接超时')).toBeInTheDocument();
  expect(summary.queryByText(/声明支持/)).toBeNull();
  const adds = service.calls.filter((c) => c.method === 'integrations_add');
  expect(adds).toHaveLength(2);
  expect(adds[0].params).toEqual({
    command: 'fixture acp',
    roles: ['reviewer'],
    envNames: ['EXAMPLE_KEY'],
    idempotencyKey: expect.any(String),
  });
  expect(adds[1]).toEqual(adds[0]);
});

it('shows connection evidence, retries the setup and confirms removal in the drawer', async () => {
  history.replaceState(null, '', '/?view=agents');
  let rows: AgentView[] = [failed];
  const service = installService({
    identity: consoleOwner,
    agents_list: () => rows,
    integrations_discover: () => [],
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
  const summary = within(await screen.findByRole('article', { name: 'Example' }));
  await user.click(summary.getByRole('button'));
  const card = within(screen.getByRole('dialog', { name: 'Example' }));
  expect(card.getByText(/连接检查失败 · 握手超时/)).toBeInTheDocument();
  expect(card.getByText('声明支持 · 未验证 · 不派单')).toBeInTheDocument();
  expect(card.getByText('未验证 · 不派单')).toBeInTheDocument();
  await user.click(card.getByRole('button', { name: '重试' }));
  expect(await card.findByText('正在认证角色')).toBeInTheDocument();
  await user.click(card.getByRole('button', { name: '移除 Agent' }));
  expect(service.calls.some((c) => c.method === 'integrations_remove')).toBe(false);
  await user.click(card.getByRole('button', { name: '确认移除' }));
  expect(await screen.findByText(/未找到可添加的命令行工具/)).toBeInTheDocument();
  expect(screen.queryByRole('article', { name: 'Example' })).toBeNull();
  for (const method of ['integrations_retry', 'integrations_remove'])
    expect(service.calls).toContainEqual({ method, params: { integrationId: 'setup-1' } });
});
it('adds an ACP agent with just QA and keeps the badge hidden until verification', async () => {
  history.replaceState(null, '', '/?view=agents');
  let rows: AgentView[] = [];
  const service = installService({
    identity: consoleOwner,
    agents_list: () => rows,
    integrations_add: () => {
      rows = [{ ...failed, name: 'Antigravity', roles: ['qa_author'] }];
      return {};
    },
  });
  const user = userEvent.setup();
  renderApp();
  await user.click(await screen.findByRole('button', { name: '添加 ACP Agent' }));
  const dialog = within(screen.getByRole('dialog'));
  await user.type(dialog.getByLabelText('启动命令'), 'agy acp');
  await user.click(dialog.getByRole('checkbox', { name: 'QA 撰写者' }));
  await user.click(dialog.getByRole('button', { name: '保存并检查连接' }));
  const card = await screen.findByRole('article', { name: 'Antigravity' });
  expect(service.calls.find((c) => c.method === 'integrations_add')?.params.roles).toEqual([
    'qa_author',
  ]);
  expect(card.querySelector('img')).toHaveAttribute(
    'src',
    expect.stringContaining('agent-antigravity'),
  );
  expect(within(card).queryByText('QA 撰写者')).toBeNull();
});

it('refreshes changed runtime and verification within three seconds, with read-only access', async () => {
  history.replaceState(null, '', '/?view=agents');
  let row = { ...failed };
  const service = installService({
    agents_list: () => [row],
    identity: () => ({ id: 'reader', role: 'coordinator', projects: ['p'] }),
  });
  renderApp();
  const card = within(await screen.findByRole('article', { name: 'Example' }));
  expect(card.getByText('离线')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '添加 ACP Agent' })).toBeNull();
  expect(service.calls.some((c) => c.method === 'integrations_discover')).toBe(false);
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
  expect(card.getByText('独立审查')).toBeInTheDocument();
  expect(card.getByText('QA 撰写者')).toBeInTheDocument();
  expect(card.queryByText('开发')).toBeNull();
  expect(card.queryByText('example-family')).toBeNull();
  await userEvent.click(card.getByRole('button'));
  const drawer = within(screen.getByRole('dialog', { name: 'Example' }));
  expect(drawer.queryByRole('button', { name: /移除|重试|认证/ })).toBeNull();
  expect(drawer.getByText('已验证')).toBeInTheDocument();
  expect(drawer.getByText('example-family')).toBeInTheDocument();
  expect(drawer.getByText('QA 撰写者可派单')).toBeInTheDocument();
});
it('lets owners trigger certification for uncertified built-in agents from the fleet drawer', async () => {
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
    identity: consoleOwner,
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
  await user.click(await screen.findByRole('tab', { name: /需处理/ }));
  const summary = within(screen.getByRole('article', { name: 'codex' }));
  expect(summary.getByText('暂无已认证角色')).toBeInTheDocument();
  await user.click(summary.getByRole('button'));
  const card = within(screen.getByRole('dialog', { name: 'codex' }));
  await user.click(card.getByRole('button', { name: '认证开发' }));
  expect(service.calls).toContainEqual({
    method: 'integrations_certify',
    params: { integrationId: 'codex', roles: ['developer'] },
  });
  expect(await card.findByText(/开发认证中/)).toBeInTheDocument();
  expect(card.queryByRole('button', { name: '移除 Agent' })).toBeNull();
  await user.click(card.getByRole('button', { name: '关闭详情' }));
  expect(screen.getByRole('tab', { name: /需处理/ })).toHaveFocus();
  expect(screen.queryByRole('article')).toBeNull();
  await user.keyboard('{ArrowLeft}');
  expect(screen.getByRole('article', { name: 'codex' })).toBeInTheDocument();
  expect(screen.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow');
});

it('keeps verified roles visible on partial failures and restores the card on close', async () => {
  history.replaceState(null, '', '/?view=agents');
  const { setupId, failedStep, ...base } = failed;
  const agents: AgentView[] = [
    {
      ...base,
      id: 'a',
      name: 'Claude',
      kind: 'claude',
      developer: true,
      runtimeStatus: 'idle',
      status: 'ready',
    },
    {
      ...base,
      id: 'b',
      name: 'Partially certified',
      developer: true,
      runtimeStatus: 'idle',
      status: 'certification_blocked',
      certifications: {
        developer: { status: 'passed', missing: [], expired: false, canRetry: false },
        reviewer: { status: 'blocked', missing: ['readonly'], expired: false, canRetry: true },
      },
    },
    failed,
  ];
  installService({ agents_list: () => agents });
  const user = userEvent.setup();
  renderApp();
  const all = await screen.findByRole('tab', { name: '全部 3' });
  await user.click(all);
  await user.keyboard('{End}');
  expect(screen.getByRole('tab', { name: '需处理 2' })).toHaveFocus();
  expect(screen.getAllByRole('article')).toHaveLength(2);
  const summary = within(screen.getByRole('article', { name: 'Partially certified' }));
  expect(summary.getByText('开发')).toBeInTheDocument();
  expect(summary.getByText('独立审查认证受阻')).toBeInTheDocument();
  expect(summary.queryByText('独立审查')).toBeNull();
  const opener = summary.getByRole('button');
  await user.click(opener);
  await user.click(screen.getByRole('button', { name: '关闭详情' }));
  expect(opener).toHaveFocus();
  await user.click(screen.getByRole('tab', { name: '空闲 2' }));
  expect(screen.getByRole('article', { name: 'Claude' })).toBeInTheDocument();
});

const testAgent = (certifications: AgentView['certifications']): AgentView => ({
  id: 'engine',
  kind: 'codex',
  name: 'Engine',
  version: '1',
  roles: ['developer', 'reviewer', 'qa_author'],
  status: 'certification_blocked',
  runtimeStatus: 'idle',
  developer: certifications?.developer.status === 'passed',
  reviewer: false,
  certifications,
  filesystemSandboxCertified: false,
  qaWriteScopeCertified: false,
  qaAuthor: { status: 'pending', missing: ['qa_write_scope'] },
});

it('lists only expired roles, scopes a retest to one role and refreshes on rejection', async () => {
  history.replaceState(null, '', '/?project=p&view=agents');
  const agent = testAgent({
    developer: { status: 'expired', expired: true, canRetry: true, missing: ['execute', 'stop'] },
    reviewer: {
      status: 'prerequisite',
      expired: true,
      unavailableReason: 'independent_developer_required',
      canRetry: false,
      missing: ['readonly', 'review_contract'],
    },
    qa_author: { status: 'pending', expired: false, canRetry: false, missing: ['qa_write_scope'] },
  });
  const service = installService({
    identity: consoleOwner,
    agents_list: () => [agent],
    integrations_certify: () => {
      throw httpError(409, 'private provider detail');
    },
  });
  const user = userEvent.setup();
  renderApp();
  const row = await screen.findByRole('article', { name: 'Engine' });
  expect(row).toHaveTextContent('开发、独立审查认证已过期');
  await user.click(within(row).getByRole('button'));
  const drawer = within(screen.getByRole('dialog', { name: 'Engine' }));
  expect(drawer.getByText(/版本或指纹变化/)).toHaveTextContent('开发、独立审查');
  expect(drawer.getByText(/版本或指纹变化/)).not.toHaveTextContent('QA');
  expect(drawer.getByRole('group', { name: '开发' })).toHaveTextContent('执行、停写确认');
  expect(drawer.getByRole('button', { name: '重测独立审查' })).toBeDisabled();
  await user.click(drawer.getByRole('button', { name: '重测开发' }));
  expect(await drawer.findByText(/认证条件或权限已变化/)).toBeInTheDocument();
  expect(screen.queryByText(/private provider detail/)).toBeNull();
  expect(service.calls.filter((c) => c.method === 'integrations_certify')).toEqual([
    { method: 'integrations_certify', params: { integrationId: 'engine', roles: ['developer'] } },
  ]);
  expect(service.calls.filter((c) => c.method === 'agents_list').length).toBeGreaterThan(1);
});

it.each([
  ['failed', 'review_contract_invalid', '返回的审查报告未通过契约校验'],
  ['blocked', 'auth', '身份认证受阻，请核对登录和授权'],
  ['blocked', 'quota', '额度耗尽'],
  ['pending', undefined, '待验证，尚无有效实测证据'],
] as const)(
  'keeps a passing developer separate from reviewer %s %s for a viewer',
  async (status, reason, label) => {
    history.replaceState(null, '', '/?project=p&view=agents');
    const agent = testAgent({
      developer: { status: 'passed', expired: false, canRetry: false, missing: [] },
      reviewer: { status, reason, expired: false, canRetry: true, missing: ['review_contract'] },
    });
    installService({
      identity: () => ({ ...consoleOwner(), role: 'coordinator' }),
      agents_list: () => [agent],
    });
    renderApp();
    const row = await screen.findByRole('article', { name: 'Engine' });
    await userEvent.setup().click(within(row).getByRole('button'));
    const drawer = within(screen.getByRole('dialog', { name: 'Engine' }));
    expect(drawer.getByText(/开发已通过/)).toBeVisible();
    expect(drawer.getByRole('group', { name: '独立审查' })).toHaveTextContent(label);
    expect(drawer.getByRole('group', { name: '独立审查' })).toHaveTextContent('审查报告契约');
    expect(drawer.queryByText(/版本或指纹变化/)).toBeNull();
    expect(drawer.getByText(/当前账号只可查看/)).toBeVisible();
    expect(drawer.queryByRole('button', { name: /重试独立审查|认证独立审查/ })).toBeNull();
  },
);
