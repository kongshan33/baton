import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_GATE_NOTICE,
  CERTIFY_QUOTA_NOTICE,
  MAIN_WORKTREE_NOTICE,
  SCAN_READONLY_NOTICE,
  TCC_SCAN_NOTICE,
  type ProjectJobItem,
} from './components/OnboardingWizard';
import {
  CHECK_PRIVILEGE_NOTICE,
  NO_TEST_CHECK_WARNING,
  PRE_PUSH_NOTICE,
} from './components/SettingsView';
import { ApiError } from './api';
import { installService, renderApp, type Service } from './test-helpers';

let service: Service;
const reload = vi.fn();
const assign = vi.fn();

const wildcardOwner = { id: 'user.local', role: 'owner', projects: ['*'] };

const baseSetup = {
  branch: 'main',
  ambiguous: false,
  branches: ['main'],
  remotes: ['origin'],
  remote: 'origin',
  upstream: 'refs/heads/main',
  remoteUrl: 'github.com:river/shop-web.git',
  identity: { name: 'River', email: 'river@example.com' },
  signing: { required: false, format: 'ssh', hasSigningKey: true },
  prePush: true,
};

const baseDetect = {
  branch: 'main',
  proposal: {
    id: 'prop-1',
    targetRevision: 'abc1234',
    manifestDigest: 'dig-1',
    detection: {
      candidates: [
        {
          key: 'build',
          use: 'build',
          source: 'package_json',
          command: 'npm run build',
        },
        {
          key: 'lint',
          use: 'lint',
          source: 'package_json',
          command: 'npm run lint',
        },
      ],
    },
  },
  lockfiles: [
    {
      ecosystem: 'node',
      file: 'package-lock.json',
      hash: 'lockhash1',
      installCommand: 'npm ci --ignore-scripts',
    },
  ],
  setup: baseSetup,
};

beforeEach(() => {
  sessionStorage.clear();
  reload.mockClear();
  assign.mockClear();
  vi.stubGlobal('location', {
    pathname: '/',
    search: '',
    reload,
    assign,
  });
  let seq = 0;
  vi.stubGlobal('crypto', { randomUUID: () => 'wiz-uuid-' + ++seq });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OnboardingWizard (Task 29.9)', () => {
  it('scans immediately on mount without consent prompt, enforces 8-item cap, shows limitHit, skippedRoots, TCC_SCAN_NOTICE, and closes session on unmount', async () => {
    const now = Date.now();
    const tenRepos = Array.from({ length: 10 }, (_, i) => ({
      root: `/Users/river/Code/repo-${i}`,
      name: `repo-${i}`,
      gitCommonDir: `/Users/river/Code/repo-${i}/.git`,
      head: { branch: 'main' as const },
      activity: now - (i + 1) * 3_600_000,
      imported: i === 1,
      projectId: i === 1 ? 'existing-1' : null,
    }));
    service = installService({
      identity: () => wildcardOwner,
      projects_list: () => [],
      wizard_pending: () => [],
      wizard_session_open: () => ({
        wizardSessionId: 'sess-1',
        pickerAvailable: true,
        macOS: true,
      }),
      wizard_session_close: () => ({ closed: true }),
      repo_scan_recent: () => ({
        items: tenRepos,
        listed: 2000,
        unreadable: 0,
        skippedRoots: [{ root: '/Users/river/Desktop', reason: 'tcc_denied' }],
        limitHit: 'dirs',
      }),
    });

    const { unmount } = renderApp();

    // Immediately calls wizard_session_open and repo_scan_recent with no consent button
    expect(await screen.findByRole('heading', { name: '选一个 Git 仓库' })).toBeInTheDocument();
    await waitFor(() => expect(service.calls.map((c) => c.method)).toContain('repo_scan_recent'));
    expect(service.calls.find((c) => c.method === 'repo_scan_recent')?.params).toEqual({
      wizardSessionId: 'sess-1',
    });

    // At most 8 items shown; item 1 is marked 已导入 and disabled
    const list = screen.getByRole('list');
    const buttons = within(list).getAllByRole('button');
    expect(buttons).toHaveLength(8);
    expect(buttons[0]).toHaveTextContent('repo-0');
    expect(buttons[0]).toHaveTextContent('1 小时前');
    expect(buttons[0]).toBeEnabled();
    expect(buttons[1]).toHaveTextContent('repo-1');
    expect(buttons[1]).toHaveTextContent('已导入');
    expect(buttons[1]).toBeDisabled();

    // Limit hit, skippedRoots, read-only note, TCC_SCAN_NOTICE, MAIN_WORKTREE_NOTICE
    expect(screen.getByText(/扫描达到上限，结果不完整/)).toBeInTheDocument();
    expect(screen.getByText(/未获得 macOS 访问权限/)).toBeInTheDocument();
    expect(screen.getByText(/\/Users\/river\/Desktop/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(SCAN_READONLY_NOTICE))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(TCC_SCAN_NOTICE))).toBeInTheDocument();
    expect(screen.getByText(MAIN_WORKTREE_NOTICE)).toBeInTheDocument();

    unmount();
    await waitFor(() =>
      expect(service.calls.find((c) => c.method === 'wizard_session_close')?.params).toEqual({
        wizardSessionId: 'sess-1',
      }),
    );
  });

  it('completes all 4 steps end-to-end, supports read-only look-back on completed steps, and shows agent gate + quota notices', async () => {
    let projectsList: unknown[] = [];
    let pendingList: unknown[] = [];
    let jobsList: unknown[] = [];
    service = installService({
      identity: () => wildcardOwner,
      projects_list: () => projectsList,
      wizard_pending: () => pendingList,
      wizard_session_open: () => ({
        wizardSessionId: 'sess-e2e',
        pickerAvailable: true,
        macOS: true,
      }),
      wizard_session_close: () => ({ closed: true }),
      repo_scan_recent: () => ({
        items: [
          {
            root: '/Users/river/Code/shop-web',
            name: 'shop-web',
            gitCommonDir: '/Users/river/Code/shop-web/.git',
            head: { branch: 'main' },
            activity: Date.now() - 2 * 3_600_000,
            imported: false,
            projectId: null,
          },
        ],
        listed: 12,
        unreadable: 0,
        skippedRoots: [],
        limitHit: null,
      }),
      projects_add: () => {
        projectsList = [
          {
            id: 'proj-1',
            name: 'shop-web',
            lifecycle: 'importing',
            workflow: { developer: '', reviewers: [] },
          },
        ];
        pendingList = [
          {
            projectId: 'proj-1',
            name: 'shop-web',
            repoPath: '/Users/river/Code/shop-web',
            lifecycle: 'importing',
            step: 'setup',
            completed: [],
            updatedAt: Date.now(),
          },
        ];
        jobsList = [
          {
            id: 'job-detect',
            projectId: 'proj-1',
            kind: 'detect',
            refId: null,
            state: 'passed',
            progress: { branch: 'main' },
            error: null,
            retry: null,
            createdAt: 1,
            updatedAt: 2,
          },
        ];
        return {
          projectId: 'proj-1',
          root: '/Users/river/Code/shop-web',
          step: 'setup',
          setup: baseSetup,
        };
      },
      // The four-step compatibility flow reads the saved project after selection.
      wizard_get: () => ({
        projectId: 'proj-1',
        name: 'shop-web',
        root: '/Users/river/Code/shop-web',
        step: 'setup',
        completed: [],
        decision: null,
        kinds: null,
        setup: baseSetup,
      }),
      wizard_detect: () => baseDetect,
      import_setup_confirm: () => {
        projectsList = [
          {
            id: 'proj-1',
            name: 'shop-web',
            lifecycle: 'active',
            workflow: { developer: '', reviewers: [] },
          },
        ];
        pendingList = [
          {
            projectId: 'proj-1',
            name: 'shop-web',
            repoPath: '/Users/river/Code/shop-web',
            lifecycle: 'active',
            step: 'agents',
            completed: ['setup:confirm'],
            updatedAt: Date.now(),
          },
        ];
        jobsList = [
          ...jobsList,
          {
            id: 'job-deps',
            projectId: 'proj-1',
            kind: 'deps_build',
            refId: 'node:lockhash1',
            state: 'running',
            progress: {},
            error: null,
            retry: null,
            createdAt: 3,
            updatedAt: 4,
          },
        ];
        return {
          projectId: 'proj-1',
          from: 'setup',
          to: 'agents',
          action: 'confirm',
          branch: 'main',
          lifecycle: 'active',
          jobs: { detect: 'job-detect', deps: ['job-deps'], trial: null },
          at: Date.now(),
        };
      },
      wizard_agents_discover: () => ({
        notice: CERTIFY_QUOTA_NOTICE,
        agents: [
          {
            kind: 'claude',
            path: '/usr/local/bin/claude',
            fingerprint: 'fp-1',
            reportedVersion: '2.1.90',
            developer: false,
            reviewer: false,
          },
        ],
      }),
      agents_list: () => [],
      wizard_agents_confirm: () => {
        pendingList = [
          {
            projectId: 'proj-1',
            name: 'shop-web',
            repoPath: '/Users/river/Code/shop-web',
            lifecycle: 'active',
            step: 'knowledge',
            completed: ['setup:confirm', 'agents:confirm'],
            updatedAt: Date.now(),
          },
        ];
        return {
          projectId: 'proj-1',
          from: 'agents',
          to: 'knowledge',
          action: 'confirm',
          kinds: ['claude'],
          jobs: [],
          at: Date.now(),
        };
      },
      wizard_knowledge_options: () => ({
        revision: 'abc1234',
        documents: ['README.md', 'AGENTS.md', 'docs/DESIGN.md'],
        rules: [{ path: 'AGENTS.md', kind: 'agents_md', sha256: 'h1' }],
      }),
      wizard_advance: () => {
        pendingList = [];
        return {
          projectId: 'proj-1',
          from: 'knowledge',
          to: 'done',
          action: 'advance',
          at: Date.now(),
        };
      },
      project_jobs_list: () => jobsList,
    });

    const user = userEvent.setup();
    renderApp();

    // Step 1: click recent repo
    const repoBtn = await screen.findByRole('button', { name: /shop-web/ });
    await user.click(repoBtn);

    // Step 2: 项目设置
    expect(await screen.findByRole('heading', { name: '项目设置' })).toBeInTheDocument();
    expect(await screen.findByText('npm run build')).toBeInTheDocument();
    expect(screen.getByText(PRE_PUSH_NOTICE)).toBeInTheDocument();
    expect(screen.getByText(CHECK_PRIVILEGE_NOTICE)).toBeInTheDocument();
    expect(screen.getByText(NO_TEST_CHECK_WARNING)).toBeInTheDocument();

    // This older service has no channelClass. Selection alone cannot submit setup.
    expect(service.calls.some((c) => c.method === 'import_setup_confirm')).toBe(false);
    await user.click(screen.getByRole('button', { name: '确认，开始准备' }));

    // Step 3: Agent
    expect(await screen.findByRole('heading', { name: 'Agent' })).toBeInTheDocument();
    expect(await screen.findByText('Claude Code')).toBeInTheDocument();
    expect(screen.getByText('2.1.90')).toBeInTheDocument();
    expect(screen.getByText(AGENT_GATE_NOTICE)).toBeInTheDocument();
    expect(screen.getByText(CERTIFY_QUOTA_NOTICE)).toBeInTheDocument();

    // Look-back on completed Step 2 (read-only, cannot undo)
    const stepper = screen.getByRole('navigation', { name: '导入步骤' });
    await user.click(within(stepper).getByRole('button', { name: /项目设置/ }));
    expect(screen.getByText(/已提交的确认不可在此撤销/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认，开始准备' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '返回当前步骤' }));
    expect(await screen.findByRole('heading', { name: 'Agent' })).toBeInTheDocument();

    // Confirm Agent
    expect(service.calls.some((c) => c.method === 'wizard_agents_confirm')).toBe(false);
    await user.click(screen.getByRole('button', { name: '确认并继续' }));

    // Step 4: 知识
    expect(await screen.findByRole('heading', { name: '项目知识（可选）' })).toBeInTheDocument();
    expect(await screen.findByText('README.md')).toBeInTheDocument();
    expect(screen.getAllByText('导入后先标为待验证 / proposed').length).toBeGreaterThan(0);
    expect(screen.getByText(/已识别提交规则来源：AGENTS\.md/)).toBeInTheDocument();

    // Complete wizard -> Ready view
    await user.click(screen.getByRole('button', { name: '完成' }));
    expect(await screen.findByRole('heading', { name: 'shop-web 准备好了' })).toBeInTheDocument();

    // Click 进入项目 -> transitions into Console
    await user.click(screen.getByRole('button', { name: '进入项目' }));
    expect(await screen.findByRole('heading', { name: /今天交给 Baton 什么/ })).toBeInTheDocument();
  });

  it('resumes at persisted step when reopened and retries failed background jobs', async () => {
    let jobsList: ProjectJobItem[] = [
      {
        id: 'job-trial-1',
        projectId: 'proj-res',
        kind: 'trial',
        refId: 't-1',
        state: 'failed',
        progress: { done: 1, total: 2 },
        error: 'no_passing_checks',
        retry: 'wizard_trial_retry',
        createdAt: 1,
        updatedAt: 2,
      },
      {
        id: 'job-cert-1',
        projectId: 'proj-res',
        kind: 'certify',
        refId: 'claude',
        state: 'interrupted',
        progress: { done: 0, total: 2 },
        error: 'service_restarted',
        retry: 'wizard_certify_retry',
        createdAt: 3,
        updatedAt: 4,
      },
    ];

    service = installService({
      identity: () => wildcardOwner,
      projects_list: () => [
        {
          id: 'proj-res',
          name: 'resume-repo',
          lifecycle: 'active',
          workflow: { developer: '', reviewers: [] },
        },
      ],
      wizard_pending: () => [
        {
          projectId: 'proj-res',
          name: 'resume-repo',
          repoPath: '/Users/river/Code/resume-repo',
          lifecycle: 'active',
          step: 'agents',
          completed: ['setup:confirm'],
          updatedAt: Date.now(),
        },
      ],
      wizard_get: () => ({
        projectId: 'proj-res',
        name: 'resume-repo',
        root: '/Users/river/Code/resume-repo',
        step: 'agents',
        completed: ['setup:confirm'],
        decision: null,
        kinds: null,
        setup: baseSetup,
      }),
      wizard_agents_discover: () => ({
        notice: CERTIFY_QUOTA_NOTICE,
        agents: [],
      }),
      agents_list: () => [],
      project_jobs_list: () => jobsList,
      wizard_trial_retry: () => {
        jobsList = jobsList.map((j) =>
          j.id === 'job-trial-1' ? { ...j, state: 'running', error: null, retry: null } : j,
        );
        return { jobId: 'job-trial-1' };
      },
      wizard_certify_retry: () => {
        jobsList = jobsList.map((j) =>
          j.id === 'job-cert-1' ? { ...j, state: 'running', error: null, retry: null } : j,
        );
        return { jobId: 'job-cert-1' };
      },
    });

    const user = userEvent.setup();
    renderApp();

    // Resumed directly at Step 3 (Agent)
    expect(await screen.findByText(/接着上次的进度：第 3 步「Agent」/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Agent' })).toBeInTheDocument();

    // Background jobs panel shows failed trial & interrupted certify with retry buttons
    const panel = await screen.findByRole('complementary', { name: '后台准备中' });
    expect(within(panel).getByText('no_passing_checks')).toBeInTheDocument();
    expect(within(panel).getByText('service_restarted')).toBeInTheDocument();

    const retryBtns = within(panel).getAllByRole('button', { name: '重试' });
    expect(retryBtns).toHaveLength(2);

    await user.click(retryBtns[0]!);
    await waitFor(() =>
      expect(service.calls.find((c) => c.method === 'wizard_trial_retry')?.params).toEqual({
        projectId: 'proj-res',
        jobId: 'job-trial-1',
      }),
    );

    const remainingRetry = within(panel).getByRole('button', { name: '重试' });
    await user.click(remainingRetry);
    await waitFor(() =>
      expect(service.calls.find((c) => c.method === 'wizard_certify_retry')?.params).toEqual({
        projectId: 'proj-res',
        jobId: 'job-cert-1',
      }),
    );
  });

  it('handles pickerAvailable=true (relocated, not_git_repo, cancelled) and pickerAvailable=false fallback', async () => {
    let pickStep = 0;
    service = installService({
      identity: () => wildcardOwner,
      projects_list: () => [],
      wizard_pending: () => [],
      wizard_session_open: () => ({
        wizardSessionId: 'sess-pick',
        pickerAvailable: true,
        macOS: true,
      }),
      wizard_session_close: () => ({ closed: true }),
      repo_scan_recent: () => ({
        items: [],
        listed: 5,
        unreadable: 0,
        skippedRoots: [],
        limitHit: null,
      }),
      repo_pick_folder: () => {
        pickStep++;
        if (pickStep === 1) return { status: 'cancelled' };
        if (pickStep === 2) return { status: 'not_git_repo' };
        return {
          status: 'picked',
          selected: '/Users/river/Code/sub-repo/packages/a',
          root: '/Users/river/Code/sub-repo',
          relocated: true,
        };
      },
      projects_add: () => ({
        projectId: 'proj-sub',
        root: '/Users/river/Code/sub-repo',
        step: 'setup',
        setup: baseSetup,
      }),
      wizard_detect: () => baseDetect,
      project_jobs_list: () => [],
    });

    const user = userEvent.setup();
    const firstRender = renderApp();

    const pickBtn = await screen.findByRole('button', { name: '选择文件夹…' });

    // 1. cancelled -> stays silently on Step 1
    await user.click(pickBtn);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // 2. not_git_repo -> shows error and keeps picker button
    await user.click(pickBtn);
    expect(await screen.findByRole('alert')).toHaveTextContent('该文件夹不是 Git 仓库');
    expect(screen.getByRole('button', { name: '选择文件夹…' })).toBeEnabled();

    // 3. picked + relocated -> shows relocated notice and advances to Step 2
    await user.click(pickBtn);
    expect(await screen.findByRole('heading', { name: '项目设置' })).toBeInTheDocument();
    expect(screen.getByText('已定位到仓库根目录 /Users/river/Code/sub-repo')).toBeInTheDocument();

    firstRender.unmount();

    // Now test pickerAvailable = false: picker hidden, paste-path input primary & auto-focused
    service = installService({
      identity: () => wildcardOwner,
      projects_list: () => [],
      wizard_pending: () => [],
      wizard_session_open: () => ({
        wizardSessionId: 'sess-nopick',
        pickerAvailable: false,
        macOS: false,
      }),
      wizard_session_close: () => ({ closed: true }),
      repo_scan_recent: () => ({
        items: [],
        listed: 0,
        unreadable: 0,
        skippedRoots: [],
        limitHit: null,
      }),
    });

    renderApp();
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '选择文件夹…' })).not.toBeInTheDocument();
      expect(screen.getByLabelText('仓库路径')).toHaveFocus();
    });
  });

  it('handles already_added error with switch-to-existing button and opens wizard from Header add-project', async () => {
    service = installService({
      identity: () => wildcardOwner,
      projects_list: () => [
        {
          id: 'p-existing',
          name: 'ExistingRepo',
          lifecycle: 'active',
          workflow: { developer: 'codex', reviewers: [] },
        },
      ],
      wizard_pending: () => [],
      wizard_session_open: () => ({
        wizardSessionId: 'sess-add',
        pickerAvailable: false,
        macOS: false,
      }),
      wizard_session_close: () => ({ closed: true }),
      repo_scan_recent: () => ({
        items: [],
        listed: 0,
        unreadable: 0,
        skippedRoots: [],
        limitHit: null,
      }),
      projects_add: () => {
        throw new ApiError('already_added', 409, {
          error: 'already_added',
          projectId: 'p-existing',
        });
      },
    });

    // Make fetch preserve error details object on 409
    const baseFetch = fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      if (input === '/api' && init?.body) {
        const parsed = JSON.parse(String(init.body)) as { method: string };
        if (parsed.method === 'projects_add') {
          return {
            ok: false,
            status: 409,
            json: async () => ({ error: 'already_added', projectId: 'p-existing' }),
          } as Response;
        }
      }
      return baseFetch(input, init);
    });

    const user = userEvent.setup();
    renderApp();

    // Start in Console for ExistingRepo, select "添加项目…" from Header
    expect(await screen.findByRole('heading', { name: /今天交给 Baton 什么/ })).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('当前项目'), '');
    expect(await screen.findByRole('heading', { name: '选一个 Git 仓库' })).toBeInTheDocument();

    // Paste path -> 409 already_added -> shows switch button and wires field validation attrs
    const pathField = screen.getByLabelText('仓库路径');
    await user.type(pathField, '/Users/river/Code/existing');
    await user.click(screen.getByRole('button', { name: '下一步' }));
    const errText = await screen.findByText('该仓库已作为项目添加。');
    expect(errText).toBeInTheDocument();
    expect(pathField).toHaveAttribute('aria-invalid', 'true');
    expect(pathField).toHaveAttribute('aria-describedby', errText.closest('[role="alert"]')?.id);

    // Click switch button -> returns to ExistingRepo console
    await user.click(screen.getByRole('button', { name: '切换到已有项目' }));
    expect(await screen.findByRole('heading', { name: /今天交给 Baton 什么/ })).toBeInTheDocument();
  });
});
