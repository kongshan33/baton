import { reportFixture } from './report-fixture';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DraftContractCard } from './components/DraftContractCard';
import { ReportView, type TaskReportData } from './components/ReportView';
import { buildConsolePageUrl, readConsolePage } from './navigate';
import { installService, project, renderApp } from './test-helpers';
import type { AgentView, DraftViewData, Task } from './types';

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const makeTask = (patch: Partial<Task> = {}): Task => ({
  id: 't-p0-draft',
  projectId: 'p',
  title: '修复草稿回退',
  goal: '修复草稿自动整理回退流程',
  scope: '',
  acceptance: [],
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

const makeDraft = (patch: Partial<DraftViewData> = {}): DraftViewData => ({
  revision: 'a'.repeat(64),
  task: makeTask(),
  fieldSources: { goal: 'user', scope: 'coordinator', acceptance: 'coordinator' },
  modifiedFields: [],
  suggestions: [],
  openQuestion: null,
  openQuestions: [],
  inferredAnswer: null,
  assumptions: [],
  notes: [],
  decisions: [],
  rejectedAlternatives: [],
  importedDiscussion: null,
  importedDiscussions: [],
  coordinatorProgress: {
    status: 'unavailable',
    toolCalls: [],
    unavailableReason: '当前没有可用的已认证协调者',
  },
  developerPreference: null,
  startAvailability: {
    confirm: { available: false, reasons: [] },
    defaults: { available: false, reasons: [] },
  },
  messages: [],
  riskLevel: 'standard',
  invariants: [],
  acceptanceItems: [],
  interfaceSignatures: [],
  minReviewerIndependence: 'L2',
  ...patch,
});

const makeReport = (patch: Partial<TaskReportData> = {}): TaskReportData => ({
  taskId: 't-done-1',
  title: '修复退出登录',
  specVersion: 1,
  candidateId: 'c-1',
  l0: '可以合并：检查 4/4 通过，独立审查通过',
  l1Tags: [{ id: 'checks', label: '检查', value: '4/4', tone: 'ok' }],
  deviations: [],
  expandedByDefault: false,
  l2Phases: [{ phase: '开发', actor: 'codex', duration: '1 分钟', summary: '完成' }],
  canEnqueue: false,
  canRework: true,
  reportVersion: 'r1',
  ...patch,
});

beforeEach(() => {
  vi.stubGlobal('location', {
    pathname: '/',
    search: '',
    reload: vi.fn(),
    assign: vi.fn(),
  });
});

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

describe('P0 Draft fallback, retry, and field sync', () => {
  it('auto-opens manual edit when coordinator is unavailable on empty contract, supports retry and Agent status link', async () => {
    vi.stubGlobal('location', {
      pathname: '/',
      search: '?draft=t-p0-draft',
      reload: vi.fn(),
      assign: vi.fn(),
    });
    const pushSpy = vi.spyOn(history, 'pushState').mockImplementation((_s, _t, url) => {
      const str = String(url ?? '');
      const q = str.includes('?') ? str.slice(str.indexOf('?')) : '';
      (location as { search: string }).search = q;
    });
    const service = installService({
      draft_get: () => makeDraft(),
      draft_investigate_retry: () => ({ taskId: 't-p0-draft', status: 'running' }),
      integration_models_list: () => ({ integrations: [] }),
    });
    const user = userEvent.setup();
    renderApp();

    // Auto-opened manual edit form because scope & acceptance are empty while unavailable
    expect(await screen.findByText('协调者暂时不可用')).toBeInTheDocument();
    expect(screen.getByTestId('manual-edit-form')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消编辑' })).toBeInTheDocument();

    // Clicking retry calls draft_investigate_retry and invalidates draft/today
    const retryBtn = screen.getByRole('button', { name: '重试自动整理' });
    await user.click(retryBtn);
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'draft_investigate_retry',
        params: { taskId: 't-p0-draft' },
      }),
    );

    // Agent status link navigates to agents view in-page
    const agentsLink = screen.getByRole('link', { name: '查看 Agent 状态' });
    expect(agentsLink).toHaveAttribute('href', '/?project=p&view=agents');
    await user.click(agentsLink);
    expect(await screen.findByRole('heading', { name: 'Agent 舰队' })).toBeInTheDocument();

    pushSpy.mockRestore();
  });

  it('syncs coordinator-populated fields when manualEditOpen transitions false -> true and labels toggle as 取消编辑', async () => {
    const initialDraft = makeDraft({
      task: makeTask({ goal: '初始目标', scope: '', acceptance: [] }),
      coordinatorProgress: { status: 'running', toolCalls: [] },
    });
    const updatedDraft = makeDraft({
      task: makeTask({
        goal: '协调者整理后的目标',
        scope: 'apps/web/src/components/**',
        acceptance: ['打开手工编辑不覆盖字段', '按钮显示取消编辑'],
      }),
      coordinatorProgress: { status: 'ok', toolCalls: [] },
    });

    const noop = async () => {};
    const { rerender } = render(
      <DraftContractCard
        draft={initialDraft}
        manualEditOpen={false}
        busy={false}
        onToggleManualEdit={vi.fn()}
        onSaveManualEdit={noop}
        onAcceptSuggestion={noop}
        onConfirmInvariant={noop}
      />,
    );

    // Coordinator populates fields while manualEditOpen is still false
    rerender(
      <DraftContractCard
        draft={updatedDraft}
        manualEditOpen={false}
        busy={false}
        onToggleManualEdit={vi.fn()}
        onSaveManualEdit={noop}
        onAcceptSuggestion={noop}
        onConfirmInvariant={noop}
      />,
    );

    // External caller (e.g. DraftQuestionCard) opens manual edit: false -> true
    rerender(
      <DraftContractCard
        draft={updatedDraft}
        manualEditOpen={true}
        busy={false}
        onToggleManualEdit={vi.fn()}
        onSaveManualEdit={noop}
        onAcceptSuggestion={noop}
        onConfirmInvariant={noop}
      />,
    );

    const form = screen.getByTestId('manual-edit-form');
    expect(within(form).getByLabelText('目标')).toHaveValue('协调者整理后的目标');
    expect(within(form).getByLabelText('修改范围')).toHaveValue('apps/web/src/components/**');
    expect(within(form).getByLabelText(/验收条件/)).toHaveValue(
      '打开手工编辑不覆盖字段\n按钮显示取消编辑',
    );
    expect(screen.getByRole('button', { name: '取消编辑' })).toBeInTheDocument();
  });
});

describe('P0 AgentFleet subtle coordinator readiness note', () => {
  it('shows muted note only for claude/codex when not ready and adds no 4th certification button', async () => {
    vi.stubGlobal('location', {
      pathname: '/',
      search: '?view=agents',
      reload: vi.fn(),
      assign: vi.fn(),
    });
    const agents: AgentView[] = [
      {
        id: 'claude',
        kind: 'claude',
        version: '2.1.332',
        roles: ['developer', 'reviewer'],
        runtimeStatus: 'idle',
        developer: true,
        reviewer: true,
        filesystemSandboxCertified: true,
        qaWriteScopeCertified: false,
        qaAuthor: { status: 'pending', missing: ['qa_write_scope'] },
        coordinator: { status: 'ready' },
      },
      {
        id: 'codex',
        kind: 'codex',
        version: '0.172.0',
        roles: ['developer', 'reviewer'],
        runtimeStatus: 'idle',
        developer: true,
        reviewer: true,
        filesystemSandboxCertified: false,
        qaWriteScopeCertified: false,
        qaAuthor: { status: 'pending', missing: ['qa_write_scope'] },
        coordinator: { status: 'pending' },
      },
      {
        id: 'agy',
        kind: 'acp',
        name: 'Antigravity',
        version: '1.5.28',
        roles: ['developer', 'reviewer'],
        runtimeStatus: 'idle',
        developer: true,
        reviewer: true,
        filesystemSandboxCertified: true,
        qaWriteScopeCertified: true,
        qaAuthor: { status: 'available', missing: [] },
        coordinator: { status: 'unavailable' },
      },
    ];
    installService({ agents_list: () => agents });
    renderApp();

    const claudeCard = within(await screen.findByRole('article', { name: 'claude' }));
    expect(claudeCard.queryByText(/后台起草/)).toBeNull();

    const codexCard = within(screen.getByRole('article', { name: 'codex' }));
    expect(codexCard.queryByText(/后台起草/)).toBeNull();
    await userEvent.click(codexCard.getByRole('button'));
    const drawer = within(screen.getByRole('dialog', { name: 'codex' }));
    expect(drawer.getByText('后台起草：随认证自动就绪')).toBeInTheDocument();
    expect(drawer.queryByRole('button', { name: /协调者|起草/ })).toBeNull();
    await userEvent.click(drawer.getByRole('button', { name: '关闭详情' }));

    const acpCard = within(screen.getByRole('article', { name: 'Antigravity' }));
    expect(acpCard.queryByText(/后台起草/)).toBeNull();
  });
});

describe('P0 ReportView rework navigation & human approval', () => {
  it('calls task_rework and navigates to returned follow-up taskId via onOpenTask', async () => {
    const service = installService({
      task_rework: () => ({ taskId: 't-rework-2', status: 'QUEUED' }),
      task_report_get: () =>
        makeReport({
          ...reportFixture(
            { taskId: 't-done-1', candidateId: 'c-1', reportVersion: 'r2' },
            {
              disposition: {
                accepted: null,
                enqueued: null,
                returned: { taskId: 't-rework-2', at: 1 },
                delivery: null,
              },
            },
          ),
          canEnqueue: false,
          canRework: false,
        }),
    });
    const onOpenTask = vi.fn();
    const user = userEvent.setup();
    renderWithQuery(
      <ReportView
        taskId="t-done-1"
        project={project}
        canWrite
        report={makeReport({
          ...reportFixture({ taskId: 't-done-1', candidateId: 'c-1' }),
          canEnqueue: false,
        })}
        onOpenTask={onOpenTask}
      />,
    );

    expect(screen.getByRole('button', { name: '加入合并队列' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '退回修复' }));
    await user.type(screen.getByLabelText('退回原因'), '补充空值边界处理');
    await user.click(screen.getByRole('button', { name: '确认退回修复' }));

    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'task_rework',
        params: {
          projectId: 'p',
          taskId: 't-done-1',
          candidateId: 'c-1',
          specVersion: 1,
          reportVersion: 'r1',
          resultVersion: 'result-1',
          idempotencyKey: expect.stringMatching(/^task_rework-/),
          reason: '补充空值边界处理',
        },
      }),
    );
    await waitFor(() => expect(onOpenTask).toHaveBeenCalledWith('t-rework-2'));
  });

  it('uses ?task= for fallback revert link when onOpenTask is not provided', () => {
    installService();
    renderWithQuery(
      <ReportView
        taskId="t-done-1"
        project={project}
        report={makeReport({
          canEnqueue: false,
          reverted: true,
          revertedByTaskId: 't-revert-7',
        })}
      />,
    );

    const link = screen.getByRole('link', { name: /查看撤销任务 t-revert-7/ });
    expect(link).toHaveAttribute('href', '/?project=p&task=t-revert-7');
  });

  it.each(['changed', 'readonly'])('withholds human approval for a %s report', async (mode) => {
    const service = installService({
      task_report_get: () => makeReport({ canEnqueue: false }),
      tasks_get: () => ({
        task: {
          id: 't-done-1',
          projectId: 'p',
          status: 'WAITING_INPUT',
          phase: 'FINALIZE',
          specVersion: 1,
        },
        requests: [
          { id: 'req-1', taskId: 't-done-1', kind: 'acceptance', status: 'open', specVersion: 1 },
        ],
        humanAcceptance: {
          required: true,
          candidateId: mode === 'changed' ? 'another-candidate' : 'c-1',
          approved: false,
        },
      }),
    });
    renderWithQuery(
      <ReportView allowApproval={mode !== 'readonly'} taskId="t-done-1" project={project} />,
    );
    expect(
      await screen.findByText(
        mode === 'changed' ? /当前候选或请求尚未核对/ : /请由所有者在用户指挥台/,
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: '确认验收通过' })).toBeNull();
    expect(service.calls.some((c) => c.method === 'tasks_approve')).toBe(false);
  });

  it('allows approving pending humanAcceptance from ReportView when loaded live', async () => {
    const service = installService({
      task_report_get: () => makeReport({ canEnqueue: false }),
      tasks_get: () => ({
        task: { id: 't-done-1', status: 'WAITING_INPUT', phase: 'FINALIZE', specVersion: 1 },
        requests: [
          { id: 'req-1', taskId: 't-done-1', kind: 'acceptance', status: 'open', specVersion: 1 },
        ],
        humanAcceptance: { required: true, candidateId: 'c-1', approved: false },
      }),
      tasks_approve: () => ({ approved: true }),
    });
    const user = userEvent.setup();
    renderWithQuery(<ReportView allowApproval taskId="t-done-1" project={project} />);

    expect(await screen.findByTestId('report-human-acceptance-need')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '核对并验收' }));
    expect(screen.getByRole('button', { name: '确认验收通过' })).toBeDisabled();
    expect(service.calls.some((call) => call.method === 'tasks_approve')).toBe(false);
    await user.click(screen.getByRole('checkbox', { name: /我已核对当前候选/ }));
    await user.click(screen.getByRole('button', { name: '确认验收通过' }));
    await waitFor(() =>
      expect(service.calls).toContainEqual({
        method: 'tasks_approve',
        params: {
          taskId: 't-done-1',
          candidateId: 'c-1',
          requestId: 'req-1',
          source: 'command_center',
        },
      }),
    );
  });
});

describe('P0 deep-link routing (?task=<id> and legacy settings links)', () => {
  it('parses and cleans ?task= in navigate helpers', () => {
    expect(readConsolePage('?project=p&task=t-42')).toEqual({ kind: 'task', taskId: 't-42' });
    expect(buildConsolePageUrl({ kind: 'report', taskId: 't-42' }, '?project=p&task=t-42')).toBe(
      '/?project=p&report=t-42',
    );
    expect(buildConsolePageUrl({ kind: 'task', taskId: 't-42' }, '?project=p&draft=t-1')).toBe(
      '/?project=p&task=t-42',
    );
  });

  it('resolves ?task=<id> via tasks_get when task is absent from today_get', async () => {
    vi.stubGlobal('location', {
      pathname: '/',
      search: '?project=p&task=t-revert-9',
      reload: vi.fn(),
      assign: vi.fn(),
    });
    const replaceSpy = vi.spyOn(history, 'replaceState').mockImplementation((_s, _t, url) => {
      const str = String(url ?? '');
      const q = str.includes('?') ? str.slice(str.indexOf('?')) : '';
      (location as { search: string }).search = q;
    });
    const service = installService({
      tasks_get: () => ({ task: { id: 't-revert-9', status: 'DONE' } }),
      task_report_get: () => makeReport({ taskId: 't-revert-9', title: '撤销合并任务' }),
    });
    renderApp();

    expect(await screen.findByTestId('report-view')).toBeInTheDocument();
    expect(service.calls).toContainEqual({
      method: 'tasks_get',
      params: { taskId: 't-revert-9' },
    });
    expect(replaceSpy).toHaveBeenCalledWith(null, '', '/?project=p&report=t-revert-9');
    replaceSpy.mockRestore();
  });

  it('maps legacy /settings/projects/<id>/git links in DraftView reason links to in-page settings', async () => {
    vi.stubGlobal('location', {
      pathname: '/',
      search: '?draft=t-p0-draft',
      reload: vi.fn(),
      assign: vi.fn(),
    });
    const pushSpy = vi.spyOn(history, 'pushState').mockImplementation((_s, _t, url) => {
      const str = String(url ?? '');
      const q = str.includes('?') ? str.slice(str.indexOf('?')) : '';
      (location as { search: string }).search = q;
    });
    installService({
      draft_get: () =>
        makeDraft({
          task: makeTask({ scope: 'apps/web', acceptance: ['ok'] }),
          coordinatorProgress: { status: 'ok', toolCalls: [] },
          startAvailability: {
            confirm: {
              available: false,
              reasons: [
                {
                  code: 'git_identity_missing',
                  text: '未配置 Git 身份',
                  link: '/settings/projects/p/git',
                },
              ],
            },
            defaults: { available: false, reasons: [] },
          },
        }),
      integration_models_list: () => ({ integrations: [] }),
    });
    const user = userEvent.setup();
    renderApp();

    const gitLink = await screen.findByRole('link', { name: 'Git 身份' });
    await user.click(gitLink);
    expect(await screen.findByRole('tab', { name: /Git/, selected: true })).toBeInTheDocument();
    expect(location.assign).not.toHaveBeenCalled();
    pushSpy.mockRestore();
  });
});
