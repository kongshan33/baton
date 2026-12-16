import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildConsolePageUrl, readConsolePage, resolveSettings } from './navigate';
import { reportFixture } from './report-fixture';
import {
  draftAssessment,
  installService,
  owner,
  project,
  renderApp,
  renderWithQuery,
  type Service,
} from './test-helpers';
import { RunningView } from './components/RunningView';
import { SettingsView } from './components/SettingsView';

const localOwner = () =>
  ({
    ...owner,
    role: 'owner',
    identity: 'user',
    via: 'command_center',
    channelClass: 'local',
  }) as const;

function open(url = '/?project=p', handlers: Partial<Service['handlers']> = {}) {
  history.replaceState(null, '', url);
  const service = installService({
    identity: localOwner,
    projects_list: () => [project],
    ...handlers,
  });
  renderApp();
  return service;
}

afterEach(() => {
  history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('return navigation and detour standardization', () => {
  it('syncs the top bar title and handles browser Back cleanly during a Draft -> Settings detour', async () => {
    const user = userEvent.setup();
    const base = draftAssessment();
    const draftData = {
      ...base,
      task: {
        id: 't-detour-1',
        projectId: 'p',
        goal: '修复草稿返回体验',
        title: '修复草稿返回体验',
        scope: 'apps/web',
        scopePaths: ['apps/web/**'],
        acceptance: ['草稿跳设置后可返回'],
        acceptanceIds: ['AC-1'],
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
        maxMs: 3600000,
        phaseMs: 300000,
        maxAttempts: 6,
        repairRounds: 0,
        maxRepairs: 2,
        maxUnits: null,
        units: 0,
        error: null,
        riskLevel: 'normal',
        createdAt: 1000,
      },
      fieldSources: {},
      modifiedFields: [],
      suggestions: [],
      openQuestion: null,
      openQuestions: [],
      assumptions: [],
      notes: [],
      messages: [],
      importedDiscussions: [],
      rejectedAlternatives: [],
      decisions: [],
      invariants: [],
      acceptanceItems: [{ id: 'AC-1', text: '草稿跳设置后可返回' }],
      interfaceSignatures: [],
      discussion: [],
      coordinatorProgress: { status: 'ok', toolCalls: [] },
      developerPreference: null,
      readiness: [
        {
          gate: 'checks',
          state: 'missing',
          code: 'check_set_missing',
          text: '尚未配置必需检查',
          blocks: ['confirm'],
        },
      ],
      startAvailability: {
        confirm: {
          available: false,
          reasons: [
            {
              code: 'check_set_missing',
              text: '尚未配置必需检查',
              link: '/?project=p&view=settings&section=checks',
            },
          ],
        },
        defaults: { available: false, reasons: [] },
      },
    };
    open('/?project=p&draft=t-detour-1', {
      draft_get: () => draftData,
      integrations_models: () => ({ integrations: [] }),
      checks_get: () => ({
        projectId: 'p',
        targetBranch: 'main',
        activeSet: null,
        openProposal: null,
        items: [],
        trials: [],
        proposalStale: false,
      }),
    });

    await screen.findByTestId('draft-view');
    await user.click(await screen.findByRole('button', { name: '前往项目设置' }));

    // Top bar reflects Settings instead of stale Draft title, and unified ReturnBanner appears.
    expect(await screen.findByTestId('settings-view')).toBeVisible();
    const banner = screen.getByTestId('return-banner');
    expect(within(banner).getByRole('button', { name: '返回草稿并重新检查' })).toBeVisible();
    expect(document.querySelector('header')?.textContent).toContain('设置 · Libitu');

    // Browser Back returns to Draft without leaving the draft URL.
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(screen.queryByTestId('settings-view')).toBeNull());
    expect(screen.getByTestId('draft-view')).toBeVisible();
    expect(location.search).toBe('?project=p&draft=t-detour-1');
  });

  it('returns from Task Report to All Tasks with the previous status filter preserved', async () => {
    const user = userEvent.setup();
    const taskId = 't-done-1';
    const rep = { ...reportFixture({ taskId }), taskId };
    open('/?project=p', {
      tasks_list: () => ({
        rows: [
          {
            taskId,
            title: '已完成交付任务',
            status: 'DONE',
            reverted: false,
            executor: 'codex',
            durationSeconds: 42,
            deviation: false,
            evidencePurged: false,
            statusChangedAt: 2000,
            localDate: '2026-12-16',
          },
        ],
        nextCursor: null,
      }),
      task_report_get: () => rep,
      tasks_get: () => ({
        task: {
          id: taskId,
          projectId: 'p',
          title: '已完成交付任务',
          goal: '已完成交付任务',
          scope: 'apps/web',
          acceptance: [],
          status: 'DONE',
          phase: 'DONE',
          version: 1,
          specVersion: 1,
          maxAttempts: 6,
          maxRepairs: 2,
          maxMs: 60000,
        },
        requests: [],
        attempts: [],
        candidates: [],
        routingDecisions: [],
      }),
    });

    await user.click(await screen.findByRole('link', { name: '全部任务' }));
    await user.click(await screen.findByRole('button', { name: '已完成' }));
    await user.click(await screen.findByText('已完成交付任务'));

    const backBtn = await screen.findByRole('button', { name: '返回全部任务' });
    expect(backBtn).toHaveTextContent('全部任务');
    await user.click(backBtn);

    expect(await screen.findByRole('button', { name: '已完成' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(location.search).toContain('allTasks=1');
    expect(location.search).toContain('f=done');
  });

  it('omits back navigation on top-level Merge Queue', async () => {
    const user = userEvent.setup();
    open('/?project=p', {
      merge_queue_list: () => ({
        projectId: 'p',
        targetBranch: 'main',
        queue: [],
        merged: [],
        canEnqueue: true,
        missionPrompt: null,
      }),
    });

    await user.click(await screen.findByRole('link', { name: '合并队列' }));
    await screen.findByTestId('merge-queue-view');
    expect(screen.queryByRole('button', { name: /返回今天|← 今天/ })).toBeNull();
  });

  it('provides a ReturnBanner back to OnboardingWizard when visiting Agent Fleet from setup', async () => {
    const user = userEvent.setup();
    open('/?project=p', {
      identity: () => ({ ...localOwner(), projects: ['*'] }),
      projects_list: () => [],
      wizard_pending: () => [
        { projectId: 'p', name: 'Libitu', repoPath: '/tmp/libitu', step: 'agents' },
      ],
      agents_list: () => [],
      integrations_discover: () => [],
      wizard_jobs_list: () => ({ jobs: [] }),
      wizard_agents_discover: () => ({ agents: [], notice: '' }),
      wizard_get: () => ({
        projectId: 'p',
        name: 'Libitu',
        root: '/tmp/libitu',
        step: 'agents',
        completed: ['repo', 'setup'],
        kinds: [],
        decision: null,
        setup: {
          targetBranch: 'main',
          pushAfterMerge: false,
          requireSignedCommits: false,
          hasPrePushHook: false,
          hasRemote: false,
          remoteName: null,
          gitIdentity: { ok: true, name: 'Test', email: 'test@example.com' },
          signing: { available: false, reason: 'none' },
          checks: [],
          lockfiles: [],
        },
      }),
    });

    const openAgentsBtn = await screen.findByRole('button', { name: '前往 Agent 页' });
    await user.click(openAgentsBtn);

    const banner = await screen.findByTestId('return-banner');
    const returnBtn = within(banner).getByRole('button', { name: '返回添加项目' });
    await user.click(returnBtn);

    expect(await screen.findByTestId('onboarding-wizard')).toBeVisible();
  });

  it('supports optional section on resolveSettings while keeping strict URL validation', () => {
    const target = { projectId: 'p', taskId: 't1', itemId: 'task:t1', requestId: 'r1' };
    const page = resolveSettings(target, 'ret-1', 'settings', 'policy');
    const href = buildConsolePageUrl(page, '?stale=1', '/');
    expect(readConsolePage(href.slice(1))).toMatchObject({
      kind: 'settings',
      section: 'policy',
      need: {
        projectId: 'p',
        itemId: 'task:t1',
        requestId: 'r1',
        returnId: 'ret-1',
        needTask: 't1',
      },
    });
    expect(readConsolePage(href.slice(1) + '&extra=1').need?.itemId).toBe('');
    expect(
      readConsolePage(href.slice(1).replace('section=policy', 'section=unknown')).need?.itemId,
    ).toBe('');
  });

  it('only shows the Checks return banner in Settings deps tab when navigated from Checks', async () => {
    const user = userEvent.setup();
    installService({
      checks_get: () => ({
        projectId: 'p',
        targetBranch: 'main',
        activeSet: null,
        openProposal: {
          id: 'prop-1',
          revision: 'a'.repeat(40),
          diff: { added: [], removed: [], changed: [] },
          detection: {
            candidates: [
              {
                key: 'npm:build',
                label: 'build',
                command: 'npm run build',
                use: 'build',
                source: 'package_json',
                defaultRequired: true,
              },
            ],
          },
        },
        trials: [
          {
            id: 'tr-1',
            item_key: 'npm:build',
            result: 'infra',
            infra_reason: 'dependency_cache_missing',
            lockfile_hash: 'a'.repeat(64),
            actions: ['retry'],
            extraction: null,
            failure_ids_json: null,
          },
        ],
        proposalStale: false,
      }),
      deps_get: () => ({
        projectId: 'p',
        allowDependencyScripts: false,
        targetRevision: 'a'.repeat(40),
        lockfiles: [
          { ecosystem: 'npm', path: 'package-lock.json', hash: 'a'.repeat(64), state: null },
        ],
        caches: [],
        lastLogRef: null,
      }),
    });

    renderWithQuery(<SettingsView project={project} identity={localOwner()} onBack={vi.fn()} />);
    await screen.findByText(/依赖缓存缺失/);

    // Direct tab click does not show the detour return banner.
    await user.click(screen.getByRole('tab', { name: '依赖缓存' }));
    await screen.findByText('package-lock.json');
    expect(screen.queryByRole('button', { name: '返回检查与提议' })).toBeNull();

    // Going back to Checks and clicking the guided link DOES show ReturnBanner.
    await user.click(screen.getByRole('tab', { name: '检查与提议' }));
    await user.click(await screen.findByRole('button', { name: '前往构建依赖缓存' }));
    const banner = await screen.findByTestId('return-banner');
    expect(within(banner).getByRole('button', { name: '返回检查与提议' })).toBeVisible();
  });

  it('avoids duplicate home actions and navigates to focusNeeds on expired RunningView request', async () => {
    const navigate = vi.fn();
    const onBack = vi.fn();
    installService({
      tasks_get: () => ({
        task: {
          id: 't-expired',
          projectId: 'p',
          title: '旧任务',
          goal: '旧任务',
          status: 'DONE',
          specVersion: 1,
          maxAttempts: 6,
          maxRepairs: 2,
          maxMs: 60000,
        },
        requests: [{ id: 'req-1', kind: 'open_question', status: 'open', question: '旧问题' }],
        attempts: [],
        routingDecisions: [],
      }),
    });

    renderWithQuery(
      <RunningView
        actorId="u1"
        taskId="t-expired"
        project={project}
        onBack={onBack}
        navigate={navigate}
        routingItem={{
          itemId: 'item-1',
          projectId: 'p',
          projectName: 'Libitu',
          taskId: 't-expired',
          kind: 'open_question',
          requestId: 'req-1',
          summary: '旧问题',
          noticeSummary: '旧问题',
          createdAt: 1000,
          link: '/?project=p&running=t-expired',
        }}
      />,
    );

    const inboxBtn = await screen.findByRole('button', { name: '查看最新待办' });
    // Card has only the primary inbox button (no redundant ghost "打开「今天」"/"返回今天" inside the card).
    expect(screen.queryByRole('button', { name: '打开「今天」' })).toBeNull();
    fireEvent.click(inboxBtn);
    expect(navigate).toHaveBeenCalledWith({ kind: 'home', focusNeeds: true });
    expect(onBack).not.toHaveBeenCalled();
  });

  it('redirects direct &running= links for pending human acceptance tasks into ReportView with overview review', async () => {
    const acceptanceDetail = {
      task: {
        id: 't-accept',
        projectId: 'p',
        title: '待人工验收任务',
        goal: '待人工验收任务',
        status: 'WAITING_INPUT',
        phase: 'FINALIZE',
        specVersion: 1,
        stopRequested: null,
        activeRun: null,
        maxAttempts: 6,
        maxRepairs: 2,
        maxMs: 60000,
      },
      execution: {
        operationId: 'op-1',
        attemptId: 'att-1',
        executor: 'agent',
        action: 'launch',
        state: 'stopped',
        stopRequested: false,
        stopConfirmed: true,
        allowedActions: [],
      },
      humanAcceptance: {
        required: true,
        candidateId: 'cand-1',
        approved: false,
      },
      candidates: [{ id: 'cand-1', commit: 'abc1234', specVersion: 1 }],
      requests: [
        {
          id: 'req-acc',
          taskId: 't-accept',
          kind: 'acceptance',
          status: 'open',
          specVersion: 1,
          question: 'Human acceptance required for candidate cand-1',
          answer: null,
        },
      ],
      attempts: [],
      routingDecisions: [],
    };
    const report = {
      ...reportFixture({
        taskId: 't-accept',
        candidateId: 'cand-1',
        specVersion: 1,
      }),
      taskId: 't-accept',
      l0: '待人工验收',
      evidencePurged: false,
    };

    open('/?project=p&running=t-accept', {
      needs_you: () => [],
      tasks_get: () => acceptanceDetail,
      task_report_get: () => report,
      task_evidence_get: () => ({ content: 'Review verdict: pass' }),
    });

    expect(await screen.findByTestId('report-view')).toBeVisible();
    expect(await screen.findByTestId('overview-review-section')).toBeVisible();
    await waitFor(() => {
      const params = new URLSearchParams(location.search);
      expect(params.get('report')).toBe('t-accept');
      expect(params.get('running')).toBeNull();
    });
  });

  it('opens pending human acceptance tasks from AllTasksView directly in ReportView and keeps Back to AllTasks', async () => {
    const user = userEvent.setup();
    const acceptanceNeed = {
      itemId: 'request:req-acc',
      requestId: 'req-acc',
      projectId: 'p',
      projectName: 'Libitu',
      taskId: 't-accept',
      taskTitle: '待人工验收任务',
      kind: 'human_acceptance' as const,
      summary: 'Human acceptance required for candidate cand-1',
      noticeSummary: '待人工验收',
      createdAt: 1000,
      link: '/?project=p&report=t-accept&itemId=request%3Areq-acc&needKind=human_acceptance&needAt=1000&requestId=req-acc',
    };

    open('/?project=p&allTasks=1', {
      needs_you: () => [acceptanceNeed],
      tasks_list: () => ({
        rows: [
          {
            taskId: 't-accept',
            title: '待人工验收任务',
            status: 'WAITING_INPUT',
            reverted: false,
            executor: 'codex',
            durationSeconds: 30,
            deviation: false,
            evidencePurged: false,
            statusChangedAt: 1000,
            localDate: '2026-12-16',
          },
        ],
        nextCursor: null,
      }),
      tasks_get: () => ({
        task: {
          id: 't-accept',
          projectId: 'p',
          title: '待人工验收任务',
          goal: '待人工验收任务',
          status: 'WAITING_INPUT',
          phase: 'FINALIZE',
          specVersion: 1,
          stopRequested: null,
          activeRun: null,
          maxAttempts: 6,
          maxRepairs: 2,
          maxMs: 60000,
        },
        humanAcceptance: { required: true, candidateId: 'cand-1', approved: false },
        candidates: [{ id: 'cand-1', commit: 'abc1234', specVersion: 1 }],
        requests: [
          {
            id: 'req-acc',
            taskId: 't-accept',
            kind: 'acceptance',
            status: 'open',
            specVersion: 1,
            question: 'Human acceptance required for candidate cand-1',
            answer: null,
          },
        ],
        attempts: [],
        routingDecisions: [],
      }),
      task_report_get: () => ({
        ...reportFixture({ taskId: 't-accept', candidateId: 'cand-1', specVersion: 1 }),
        taskId: 't-accept',
        l0: '待人工验收',
        evidencePurged: false,
      }),
    });

    await user.click(await screen.findByRole('button', { name: /待人工验收任务/ }));
    expect(await screen.findByTestId('report-view')).toBeVisible();
    expect(await screen.findByTestId('overview-review-section')).toBeVisible();
    expect(new URLSearchParams(location.search).get('report')).toBe('t-accept');

    await user.click(screen.getByRole('button', { name: '返回全部任务' }));
    expect(await screen.findByRole('region', { name: '全部任务' })).toBeVisible();
  });

  it('keeps non-acceptance WAITING_INPUT tasks on RunningView', async () => {
    open('/?project=p&running=t-blocker', {
      needs_you: () => [
        {
          itemId: 'request:req-q',
          requestId: 'req-q',
          projectId: 'p',
          projectName: 'Libitu',
          taskId: 't-blocker',
          taskTitle: '需要答复的任务',
          kind: 'question',
          summary: '请确认实现方案',
          noticeSummary: '请确认实现方案',
          createdAt: 1000,
          link: '/?project=p&running=t-blocker&itemId=request%3Areq-q&needKind=question&needAt=1000&requestId=req-q',
        },
      ],
      tasks_get: () => ({
        task: {
          id: 't-blocker',
          projectId: 'p',
          title: '需要答复的任务',
          goal: '需要答复的任务',
          scope: '',
          scopePaths: [],
          acceptance: [],
          status: 'WAITING_INPUT',
          phase: 'PLAN',
          specVersion: 1,
          stopRequested: null,
          activeRun: null,
          maxAttempts: 6,
          maxRepairs: 2,
          maxMs: 60000,
        },
        candidates: [],
        requests: [
          {
            id: 'req-q',
            taskId: 't-blocker',
            kind: 'blocker',
            status: 'open',
            specVersion: 1,
            question: '请确认实现方案',
            answer: null,
          },
        ],
        attempts: [],
        routingDecisions: [],
      }),
    });

    expect(await screen.findByText('请确认实现方案')).toBeVisible();
    expect(screen.queryByTestId('report-view')).toBeNull();
    expect(new URLSearchParams(location.search).get('running')).toBe('t-blocker');
  });
});
