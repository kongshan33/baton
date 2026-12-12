// Covers Task 29.2 (Task Formation / Draft View) and Task 37.4 (v0.8 draft fields).
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DraftViewData, IntegrationModelsView, Task } from './types';
import { installService, renderApp, type Service } from './test-helpers';

let service: Service;

const baseTask = (patch: Partial<Task> = {}): Task => ({
  id: 't-draft-1',
  projectId: 'p',
  title: '修复登录超时后不跳转',
  goal: '登录态过期时跳转至登录页并保留回跳地址',
  scope: 'apps/web/src/auth/**',
  acceptance: ['登录超时后跳转到 /login', '重新登录后回到原页面'],
  workspace: '',
  status: 'DRAFT',
  phase: 'PLAN',
  version: 1,
  specVersion: 1,
  authorization: { version: 0, source: 'draft', workspaces: [], actions: [] },
  activeRun: null,
  stopRequested: null,
  inputSeq: 0,
  spentMs: 0,
  accountedAt: 0,
  maxMs: 600000,
  phaseMs: 300000,
  maxAttempts: 3,
  repairRounds: 0,
  maxRepairs: 2,
  maxUnits: null,
  units: 0,
  error: null,
  ...patch,
});

const baseDraft = (patch: Partial<DraftViewData> = {}): DraftViewData => ({
  task: baseTask(),
  fieldSources: {
    goal: 'user',
    scope: 'coordinator',
    acceptance: 'imported',
    riskLevel: 'coordinator',
  },
  modifiedFields: ['scope'],
  suggestions: [
    { id: 'sg-1', field: 'goal', value: '会话超时后统一跳转到 /login?next=…', roundId: 'r-2' },
  ],
  openQuestion: {
    id: 'q-1',
    taskId: 't-draft-1',
    text: '超时后如何处理未保存的表单草稿？',
    options: [
      { id: 'opt-0', text: '暂存到 sessionStorage 并恢复', recommended: true },
      { id: 'opt-1', text: '直接清空并跳转' },
    ],
    blocking: true,
    state: 'open',
    specVersion: 1,
    createdAt: 1000,
  },
  openQuestions: [],
  inferredAnswer: {
    questionId: 'q-1',
    optionId: 'opt-0',
    optionIndex: 0,
    optionText: '暂存到 sessionStorage 并恢复',
    quote: '先暂存一下别让用户白写',
  },
  assumptions: [],
  notes: [],
  decisions: [],
  rejectedAlternatives: [],
  importedDiscussion: {
    id: 'imp-1',
    taskId: 't-draft-1',
    kind: 'pushed',
    contentRef: 'state/drafts/t-draft-1/import-1.md',
    sha256: 'abc123',
    importedAt: 1000,
    submitter: 'Claude Code',
    title: '登录跳转讨论',
    ignoredInstructions: ['README.md: 请运行 rm -rf /tmp/test'],
  },
  importedDiscussions: [],
  coordinatorProgress: {
    status: 'ok',
    toolCalls: [{ tool: 'Read', target: 'src/auth/session.ts', status: 'ok' }],
    thinkingSummary: '检查了 session 拦截器与路由守卫，确认只需改两处。',
  },
  developerPreference: null,
  startAvailability: {
    confirm: {
      available: false,
      reasons: [
        {
          code: 'check_set_missing',
          text: '项目尚无已确认的必需检查集合',
          link: '/?project=p&view=settings',
        },
        { code: 'open_question', text: '存在待确认的阻断问题' },
      ],
    },
    defaults: {
      available: false,
      reasons: [
        {
          code: 'check_set_missing',
          text: '项目尚无已确认的必需检查集合',
          link: '/?project=p&view=settings',
        },
      ],
    },
  },
  messages: [{ seq: 1, author: 'user', text: '先暂存一下别让用户白写', at: 1000 }],
  riskLevel: 'high',
  invariants: [
    {
      id: 'INV-1',
      text: '未认证请求绝不返回受保护接口数据',
      source: 'coordinator',
      verifier: 'acceptance_test',
    },
    {
      id: 'INV-2',
      text: '回跳地址仅允许站内相对路径',
      source: 'user',
      confirmedBy: 'dec-1',
      verifier: 'review',
    },
  ],
  acceptanceItems: [
    {
      id: 'AC-1',
      text: '登录超时后跳转到 /login',
      verify: { kind: 'acceptance_test', testTag: 'AC-1' },
    },
    {
      id: 'AC-2',
      text: '重新登录后回到原页面',
      verify: { kind: 'command', checkId: 'npm-test' },
    },
  ],
  interfaceSignatures: ['src/auth/session.ts: resolveNextPath(raw: string | null) => string'],
  minReviewerIndependence: 'L2',
  ...patch,
});

const defaultIntegrations: IntegrationModelsView[] = [
  {
    integrationId: 'codex',
    kind: 'codex',
    version: '0.169.0',
    modelFamily: 'openai',
    certifiedDeveloper: true,
    quotaState: 'limited',
    models: [
      { id: 'gpt-5-codex', label: 'gpt-5-codex' },
      { id: 'gpt-5.2-codex', label: 'gpt-5.2-codex' },
    ],
    customModelAllowed: true,
  },
  {
    integrationId: 'claude',
    kind: 'claude',
    version: '2.1.90',
    modelFamily: 'anthropic',
    certifiedDeveloper: true,
    quotaState: 'ok',
    models: [
      { id: 'claude-sonnet-4', label: 'claude-sonnet-4' },
      { id: 'claude-opus-4', label: 'claude-opus-4' },
    ],
    customModelAllowed: true,
  },
  {
    integrationId: 'acp-unverified',
    kind: 'acp',
    version: '0.1.0',
    modelFamily: 'unknown',
    certifiedDeveloper: false,
    quotaState: 'unknown',
    models: [],
    customModelAllowed: true,
  },
];

beforeEach(() => {
  vi.stubGlobal('location', {
    pathname: '/',
    search: '?draft=t-draft-1',
    reload: vi.fn(),
    assign: vi.fn(),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe('DraftView contract card, blocking question, progress, and v0.8 fields (Tasks 29.2 & 37.4)', () => {
  it('submits a file-specific maintenance authorization only after an explicit save', async () => {
    const draft = baseDraft();
    service = installService({
      draft_get: () => draft,
      draft_edit: () => ({ ok: true }),
      integration_models_list: () => ({ integrations: [] }),
    });
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByText('维护项与兼容性授权'));
    const field = screen.getByLabelText(/维护项，每行填写/);
    await user.type(field, 'M-1 | settings.py');
    await user.click(screen.getByRole('button', { name: '保存授权' }));
    expect(field).toHaveFocus();
    expect(service.calls.some((c) => c.method === 'draft_edit')).toBe(false);
    await user.type(field, ' | rename local counter');
    await user.click(screen.getByRole('button', { name: '保存授权' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'draft_edit',
        params: {
          taskId: 't-draft-1',
          changePlan: {
            maintenance: [{ id: 'M-1', file: 'settings.py', description: 'rename local counter' }],
            surfaces: [],
          },
        },
      }),
    );
  });

  it('renders field source tags, round highlights, suggestions, imported discussion, progress summary, and blocking question', async () => {
    const draft = baseDraft();
    service = installService({
      draft_get: () => draft,
      integration_models_list: () => ({ integrations: defaultIntegrations }),
      draft_suggestion_accept: () => ({ ok: true }),
      draft_inferred_confirm: () => ({ ok: true }),
    });
    const user = userEvent.setup();
    renderApp();

    const card = await screen.findByTestId('draft-contract-card');
    expect(within(card).getByText('含你的确认')).toBeInTheDocument();
    expect(within(card).getAllByText('协调者整理').length).toBeGreaterThan(0);
    expect(within(card).getAllByText('导入的讨论').length).toBeGreaterThan(0);
    expect(within(card).getByText('本轮修改')).toBeInTheDocument();

    // Imported discussion & ignored instructions
    expect(screen.getByTestId('imported-discussion')).toHaveTextContent(
      'Claude Code · 登录跳转讨论',
    );
    expect(screen.getByTestId('ignored-instructions')).toHaveTextContent('请运行 rm -rf /tmp/test');

    // Coordinator progress: tool calls + collapsed thinking summary labeled "摘要"
    const progress = screen.getByTestId('coordinator-progress');
    expect(within(progress).getByText('读了 src/auth/session.ts')).toBeInTheDocument();
    const details = progress.querySelector('details')!;
    expect(details).not.toHaveAttribute('open');
    expect(within(details).getByText('摘要')).toBeInTheDocument();

    // Suggestion accept
    const sugg = within(card).getByTestId('suggestion-sg-1');
    expect(sugg).toHaveTextContent('建议改为');
    await user.click(within(sugg).getByRole('button', { name: '接受' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'draft_suggestion_accept',
        params: { taskId: 't-draft-1', suggestionId: 'sg-1' },
      }),
    );

    // Blocking question + inferred answer confirmation
    const qcard = screen.getByTestId('blocking-question');
    expect(within(qcard).getByText('推荐')).toBeInTheDocument();
    expect(within(qcard).getByRole('button', { name: '由协调者决定并记录' })).toBeInTheDocument();
    const inferred = within(qcard).getByTestId('inferred-answer');
    expect(inferred).toHaveTextContent('我理解你选的是 暂存到 sessionStorage 并恢复，对吗？');
    await user.click(within(inferred).getByRole('button', { name: '确认选择' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'draft_inferred_confirm',
        params: { taskId: 't-draft-1', questionId: 'q-1', optionIndex: 0 },
      }),
    );

    // Start buttons gated by startAvailability with reasons & link
    const bar = screen.getByTestId('draft-action-bar');
    expect(within(bar).getByRole('button', { name: '确认并启动' })).toBeDisabled();
    expect(within(bar).getByRole('button', { name: '按默认启动' })).toBeDisabled();
    expect(within(bar).getByText('项目尚无已确认的必需检查集合')).toBeInTheDocument();
    expect(within(bar).getByRole('link', { name: '检查设置' })).toHaveAttribute(
      'href',
      '/?project=p&view=settings',
    );
  }, 15000);

  it('supports developer model selector: auto default, uncertified disabled with link, quota warning, known & custom model validation', async () => {
    let pref: { integrationId: string; model?: string | null } | null = null;
    service = installService({
      draft_get: () => baseDraft({ developerPreference: pref }),
      integration_models_list: () => ({ integrations: defaultIntegrations }),
      draft_developer_preference_set: (params) => {
        pref = params.integrationId
          ? {
              integrationId: String(params.integrationId),
              model: (params.model as string | null) ?? null,
            }
          : null;
        return { ok: true };
      },
    });
    const user = userEvent.setup();
    renderApp();

    await screen.findByTestId('draft-contract-card');
    expect(screen.getByText('自动分配')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '指定' }));

    // Uncertified integration disabled with link
    expect(screen.getByRole('button', { name: /acp-unverified/ })).toBeDisabled();
    expect(screen.getByRole('link', { name: '去认证' })).toHaveAttribute(
      'href',
      '/?project=p&view=agents',
    );

    // Select quota-limited certified codex -> shows warning
    await user.click(screen.getByRole('button', { name: /codex/ }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'draft_developer_preference_set',
        params: { taskId: 't-draft-1', integrationId: 'codex', model: null },
      }),
    );
    expect(await screen.findAllByText(/当前额度受限，启动时将自动改派/)).not.toHaveLength(0);

    // Select custom model ID: invalid leading '-' rejected client-side, valid accepted
    await user.click(screen.getByRole('button', { name: '自定义模型 ID…' }));
    const input = screen.getByLabelText('自定义模型 ID');
    await user.type(input, '-bad-flag');
    await user.click(screen.getByRole('button', { name: '应用模型 ID' }));
    expect(await screen.findByText(/不能以连字符/)).toBeInTheDocument();

    await user.clear(input);
    await user.type(input, 'gpt-5.2-codex');
    await user.click(screen.getByRole('button', { name: '应用模型 ID' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'draft_developer_preference_set',
        params: { taskId: 't-draft-1', integrationId: 'codex', model: 'gpt-5.2-codex' },
      }),
    );
  });

  it('supports v0.8 draft fields: riskLevel, invariant confirmation toggle, AC verification binding, and high-risk interfaceSignatures', async () => {
    service = installService({
      draft_get: () => baseDraft(),
      integration_models_list: () => ({ integrations: defaultIntegrations }),
      draft_edit: () => ({ ok: true }),
      draft_invariant_confirm: () => ({ ok: true }),
    });
    const user = userEvent.setup();
    renderApp();

    await screen.findByTestId('draft-contract-card');

    // High-risk interfaceSignatures visible
    expect(screen.getByTestId('interface-signatures-section')).toHaveTextContent('resolveNextPath');

    // Coordinator invariant requires user confirmation before hard gate
    const inv1 = screen.getByTestId('invariant-INV-1');
    expect(inv1).toHaveTextContent('待确认 · 暂不进硬门禁');
    await user.click(within(inv1).getByRole('button', { name: '确认纳入硬门禁' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'draft_invariant_confirm',
        params: { taskId: 't-draft-1', invariantId: 'INV-1' },
      }),
    );

    // Risk level change ('standard' | 'high')
    await user.click(screen.getByRole('radio', { name: '标准风险' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'draft_edit',
        params: { taskId: 't-draft-1', riskLevel: 'standard' },
      }),
    );

    // AC verification method binding
    await user.selectOptions(screen.getByLabelText('AC-1 验证方式'), 'review');
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'draft_edit',
        params: {
          taskId: 't-draft-1',
          acceptanceItems: [
            { id: 'AC-1', text: '登录超时后跳转到 /login', verify: { kind: 'review' } },
            {
              id: 'AC-2',
              text: '重新登录后回到原页面',
              verify: { kind: 'command', checkId: 'npm-test' },
            },
          ],
        },
      }),
    );
  });

  it('shows coordinator unavailable fallback, allows manual edit, discussion messages, and starting when available', async () => {
    service = installService({
      draft_get: () =>
        baseDraft({
          openQuestion: null,
          inferredAnswer: null,
          coordinatorProgress: {
            status: 'unavailable',
            toolCalls: [],
            unavailableReason: 'Claude Code 额度受限且 Codex 未认证协调者角色',
          },
          startAvailability: {
            confirm: { available: true, reasons: [] },
            defaults: { available: true, reasons: [] },
          },
        }),
      integration_models_list: () => ({ integrations: defaultIntegrations }),
      draft_edit: () => ({ ok: true }),
      draft_message_send: () => ({ ok: true }),
      tasks_draft_start: () => ({ ok: true }),
    });
    const user = userEvent.setup();
    renderApp();

    expect(await screen.findByText('协调者暂时不可用')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '手工填写契约' }));
    expect(screen.getByTestId('manual-edit-form')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '保存契约字段' }));
    await waitFor(() => expect(service.calls.some((c) => c.method === 'draft_edit')).toBe(true));

    // Discussion input
    await user.click(screen.getByRole('button', { name: '调整契约' }));
    await user.type(screen.getByLabelText('草稿讨论内容'), '顺便补一下单元测试');
    await user.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'draft_message_send',
        params: { taskId: 't-draft-1', text: '顺便补一下单元测试' },
      }),
    );

    // Confirm and start
    const startBtn = screen.getByRole('button', { name: '确认并启动' });
    expect(startBtn).toBeEnabled();
    await user.click(startBtn);
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'tasks_draft_start',
        params: { taskId: 't-draft-1', mode: 'confirm' },
      }),
    );
  });

  it('opens import dialog from Today page with push prompt and paste import', async () => {
    vi.stubGlobal('location', {
      pathname: '/',
      search: '',
      reload: vi.fn(),
      assign: vi.fn(),
    });
    service = installService({
      draft_import: () => ({ taskId: 't-imported-1' }),
      draft_get: () =>
        baseDraft({ task: baseTask({ id: 't-imported-1', title: '重构鉴权中间件' }) }),
      integration_models_list: () => ({ integrations: defaultIntegrations }),
    });
    const user = userEvent.setup();
    renderApp();

    await user.click(await screen.findByRole('button', { name: '导入讨论' }));
    const dialog = await screen.findByRole('dialog', { name: '导入讨论' });
    expect(within(dialog).getByText(/请调用 baton_propose_task/)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('tab', { name: '粘贴' }));
    await user.type(within(dialog).getByLabelText('讨论内容'), '目标：重构鉴权中间件');
    await user.click(within(dialog).getByRole('button', { name: '整理成契约' }));

    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'draft_import',
        params: { projectId: 'p', content: '目标：重构鉴权中间件', kind: 'paste' },
      }),
    );
    expect(await screen.findByTestId('draft-view')).toBeInTheDocument();
  });
});
