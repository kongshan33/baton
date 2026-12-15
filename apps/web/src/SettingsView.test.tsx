import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHECK_PRIVILEGE_NOTICE,
  DEPENDENCY_SCRIPTS_NOTICE,
  NO_TEST_CHECK_WARNING,
  PRE_PUSH_NOTICE,
  SettingsView,
  type ChecksGetResponse,
  type DepsGetResponse,
  type NotificationRuleMatrix,
} from './components/SettingsView';
import { httpError, installService } from './test-helpers';
import type { IdentityView, PolicyStatusView, ProjectView } from './types';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const sampleProject: ProjectView = {
  id: 'proj-1',
  name: 'Baton',
  targetBranch: 'main',
  workflow: { developer: 'codex', reviewers: ['claude'], checks: [], humanRequired: false },
};

const sampleIdentity: IdentityView = {
  id: 'owner',
  role: 'owner',
  projects: ['proj-1'],
  identity: 'user',
  channelClass: 'local',
  via: 'command_center',
};

function makeChecksResponse(overrides: Partial<ChecksGetResponse> = {}): ChecksGetResponse {
  return {
    currentVersion: null,
    targetBranch: 'main',
    items: [],
    openProposal: {
      id: 'prop-1',
      baseVersion: 0,
      revision: 'abcdef1234567890',
      manifestDigest: 'digest-abc',
      detection: {
        candidates: [
          {
            key: 'npm:build',
            use: 'build',
            source: 'package_json',
            command: 'npm run build',
            resolvedCommand: 'tsc -p tsconfig.json',
          },
          {
            key: 'npm:lint',
            use: 'lint',
            source: 'package_json',
            command: 'npm run lint',
            resolvedCommand: 'eslint src',
          },
        ],
        warnings: ['no_test_check'],
      },
      diff: {
        added: [
          {
            key: 'npm:build',
            use: 'build',
            source: 'package_json',
            command: 'npm run build',
            resolvedCommand: 'tsc -p tsconfig.json',
            required: true,
          },
        ],
        removed: [],
        changed: [],
      },
    },
    trials: [
      {
        id: 'trial-1',
        item_key: 'npm:build',
        result: 'pass',
        cleanup_quiescent: 1,
        extraction: null,
        failure_ids_json: null,
        actions: ['enable', 'not_required'],
      },
      {
        id: 'trial-2',
        item_key: 'npm:lint',
        result: 'baseline_fail',
        cleanup_quiescent: 1,
        extraction: 'complete',
        failure_ids_json: JSON.stringify(['no-unused-vars:src/a.ts:12']),
        actions: ['fix', 'known_failure', 'not_required'],
      },
    ],
    ...overrides,
  };
}

describe('SettingsView (Tasks 29.7 & 37.2)', () => {
  it('shows a resolved check only when it adds information', async () => {
    const data = makeChecksResponse();
    const check = data.openProposal!.detection.candidates[1];
    check.resolvedCommand = check.command;
    installService({ checks_get: () => data });
    render(
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="checks"
        onBack={vi.fn()}
      />,
    );
    expect(await screen.findByText('→ tsc -p tsconfig.json')).toBeInTheDocument();
    expect(screen.queryByText('→ npm run lint')).not.toBeInTheDocument();
    expect(screen.getByText(CHECK_PRIVILEGE_NOTICE)).toBeInTheDocument();
  });

  it('requires an explicit choice when a failed trial has no usable failure IDs', async () => {
    const data = makeChecksResponse();
    const trial = data.trials.find((item) => item.item_key === 'npm:lint')!;
    Object.assign(trial, {
      extraction: 'unavailable',
      failure_ids_json: null,
      actions: ['fix', 'not_required'],
    });
    installService({ checks_get: () => data });
    const user = userEvent.setup();
    render(
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="checks"
        onBack={vi.fn()}
      />,
    );
    expect(await screen.findByText(/npm run lint 当前无法设为必需/)).toBeInTheDocument();
    const confirm = screen.getByRole('button', { name: '确认检查集合' });
    expect(confirm).toBeDisabled();
    expect(screen.getByRole('button', { name: '记为已知失败并加入' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: '暂不设为必需' }));
    expect(confirm).toBeEnabled();
  });

  it('renders checks notices, proposal diff, baseline-fail 3 options, and confirms check set', async () => {
    const onChanged = vi.fn();
    const service = installService({
      checks_get: (params) => {
        if (params.items !== undefined) {
          return { previewDigest: 'preview-digest-999', relaxation: false };
        }
        return makeChecksResponse();
      },
      checks_confirm: () => ({ version: 1, changed: true, relaxation: false }),
      checks_proposal_dismiss: () => ({ proposalId: 'prop-1', state: 'dismissed' }),
      checks_detect: () => ({ id: 'prop-2' }),
    });

    const user = userEvent.setup();
    render(
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="checks"
        proposalId="prop-1"
        onBack={vi.fn()}
        onChanged={onChanged}
      />,
    );

    expect(await screen.findByText(CHECK_PRIVILEGE_NOTICE)).toBeInTheDocument();
    expect(screen.getByText(NO_TEST_CHECK_WARNING)).toBeInTheDocument();
    expect(screen.getByText('未确认')).toBeInTheDocument();
    expect(screen.getAllByText('来自 package.json').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('→ tsc -p tsconfig.json')).toBeInTheDocument();
    expect(screen.getByTestId('checks-proposal')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: '确认检查集合' })).toBeDisabled();
    expect(screen.getByText(/存在基线失败，请选择如何处理/)).toBeInTheDocument();

    // Baseline failure shows 3 explicit options
    const baseline = screen.getByTestId('baseline-options-npm:lint');
    expect(within(baseline).getByRole('button', { name: '记为已知失败并加入' })).toBeEnabled();
    expect(within(baseline).getByRole('button', { name: '先修好，暂不加入' })).toBeEnabled();
    expect(within(baseline).getByRole('button', { name: '暂不设为必需' })).toBeEnabled();

    await user.click(within(baseline).getByRole('button', { name: '记为已知失败并加入' }));
    await user.click(screen.getByRole('button', { name: '确认检查集合' }));

    await waitFor(() => {
      const confirmCall = service.calls.find((c) => c.method === 'checks_confirm');
      expect(confirmCall).toBeDefined();
      expect(confirmCall?.params).toMatchObject({
        projectId: 'proj-1',
        baseVersion: 0,
        previewDigest: 'preview-digest-999',
        proposalId: 'prop-1',
        items: [
          { key: 'npm:build', required: true },
          { key: 'npm:lint', required: true, knownFailure: true },
        ],
      });
    });
    expect(onChanged).toHaveBeenCalled();

    // Dismiss proposal action
    await user.click(screen.getByRole('button', { name: '忽略提议' }));
    await waitFor(() => {
      expect(
        service.calls.some(
          (c) =>
            c.method === 'checks_proposal_dismiss' &&
            c.params.projectId === 'proj-1' &&
            c.params.proposalId === 'prop-1',
        ),
      ).toBe(true);
    });
  });

  it('triggers checks_trial and checks_detect from checks section', async () => {
    const service = installService({
      checks_get: () => makeChecksResponse(),
      checks_trial: () => ({ id: 'job-1', state: 'running' }),
      checks_detect: () => ({ id: 'prop-2' }),
    });

    const user = userEvent.setup();
    render(
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="checks"
        onBack={vi.fn()}
      />,
    );

    await screen.findByText(CHECK_PRIVILEGE_NOTICE);
    await user.click(screen.getByRole('button', { name: '重新试跑全部' }));
    await waitFor(() => {
      const trialCall = service.calls.find((c) => c.method === 'checks_trial');
      expect(trialCall?.params).toEqual({
        projectId: 'proj-1',
        items: [{ key: 'npm:build' }, { key: 'npm:lint' }],
      });
    });

    await user.click(screen.getByRole('button', { name: '重新探测' }));
    await waitFor(() => {
      expect(
        service.calls.some((c) => c.method === 'checks_detect' && c.params.projectId === 'proj-1'),
      ).toBe(true);
    });
  });

  it('tracks an active trial, replaces old results and retains selections without confirming', async () => {
    vi.useFakeTimers();
    const data = makeChecksResponse();
    for (const row of data.trials) row.stale = true;
    const service = installService({
      checks_get: () => structuredClone(data),
      checks_trial: () => {
        data.activeTrial = {
          matchesTarget: true,
          items: [
            { key: 'npm:build', phase: 'running' },
            { key: 'npm:lint', phase: 'queued' },
          ],
        };
      },
    });
    await act(async () => {
      render(<SettingsView project={sampleProject} identity={sampleIdentity} onBack={vi.fn()} />);
    });
    const run = screen.getByRole('button', { name: '试跑剩余 2 项' });
    const confirm = screen.getByRole('button', { name: '确认检查集合' });
    const optional = within(screen.getByTestId('check-item-npm:lint')).getByRole('checkbox');
    fireEvent.click(optional);
    await act(async () => {
      fireEvent.click(run);
    });
    expect(screen.getByText(/已完成 0\/2 项。正在运行 npm:build/)).toBeVisible();
    expect(screen.getByText('等待试跑')).toBeVisible();
    expect(screen.queryByText(/过期|基线已有失败/)).toBeNull();
    expect(run).toBeDisabled();
    expect(confirm).toBeDisabled();
    data.activeTrial!.items[0].phase = 'done';
    data.activeTrial!.items[1].phase = 'running';
    data.trials[0].stale = false;
    const tick = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
    await tick();
    expect(screen.getByText(/已完成 1\/2 项。正在运行 npm:lint/)).toBeVisible();
    expect(screen.getByText('试跑通过')).toBeVisible();
    expect(confirm).toBeDisabled();
    data.activeTrial = null;
    data.trials[1] = { ...data.trials[0], id: 'new', item_key: 'npm:lint' };
    await tick();
    expect(screen.getAllByText('试跑通过')).toHaveLength(2);
    expect(optional).not.toBeChecked();
    expect(confirm).toBeEnabled();
    await tick();
    expect(service.calls.map((c) => c.method)).toEqual([
      'checks_get',
      'checks_trial',
      'checks_get',
      'checks_get',
      'checks_get',
    ]);
  });

  it('keeps an old target separate and stops polling when leaving checks', async () => {
    vi.useFakeTimers();
    const data = makeChecksResponse({
      activeTrial: { matchesTarget: false, items: [{ key: 'npm:build', phase: 'running' }] },
    });
    const read = vi.fn(() => structuredClone(data));
    installService({ checks_get: read });
    await act(async () => {
      render(<SettingsView project={sampleProject} identity={sampleIdentity} onBack={vi.fn()} />);
    });
    expect(screen.getByText(/试跑目标已变化/)).toBeVisible();
    expect(screen.queryByText('正在试跑')).toBeNull();
    expect(screen.getByRole('button', { name: '只试跑 npm run lint' })).toBeDisabled();
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: '依赖缓存' }));
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('flags stale trials and disables confirmation until re-run', async () => {
    const data = makeChecksResponse({
      trials: [
        {
          id: 'trial-1',
          item_key: 'npm:build',
          result: 'pass',
          cleanup_quiescent: 1,
          extraction: null,
          failure_ids_json: null,
          actions: ['enable', 'not_required'],
          stale: true,
        },
        {
          id: 'trial-2',
          item_key: 'npm:lint',
          result: 'pass',
          cleanup_quiescent: 1,
          extraction: null,
          failure_ids_json: null,
          actions: ['enable', 'not_required'],
          stale: false,
        },
      ],
    });
    const service = installService({ checks_get: () => data, checks_trial: () => ({}) });
    render(
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="checks"
        onBack={vi.fn()}
      />,
    );

    await screen.findByText('试跑已过期');
    expect(screen.getByText('npm run build 的试跑结果已过期，请先重新试跑。')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: '确认检查集合' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await userEvent.setup().click(screen.getByRole('button', { name: '只试跑 npm run build' }));
    expect(service.calls.find((c) => c.method === 'checks_trial')?.params.items).toEqual([
      { key: 'npm:build' },
    ]);
  });

  it('keeps four passes and retries only the timed-out full command before confirming its new timeout', async () => {
    vi.useFakeTimers();
    const data = makeChecksResponse();
    const candidates = data.openProposal!.detection.candidates;
    const command =
      'npm run build:test && npm run build:web && npm run test:server && npm run test:web';
    Object.assign(candidates[1], {
      key: 'npm:test',
      command,
      resolvedCommand: command,
      use: 'test',
    });
    data.trials[1] = {
      ...data.trials[0],
      id: 'timeout',
      item_key: 'npm:test',
      result: 'timeout',
      timeout_ms: 600000,
      suggestion: 'vitest run',
      nextTimeoutMs: 1800000,
      actions: ['retry', 'not_required'],
    };
    for (const key of ['npm:lint', 'npm:check', 'npm:build:web']) {
      candidates.push({ ...candidates[0], key, command: key, resolvedCommand: key });
      data.trials.push({ ...data.trials[0], id: key, item_key: key });
    }
    const service = installService({
      checks_get: (params) => (params.items ? { previewDigest: 'preview' } : structuredClone(data)),
      checks_trial: () => {
        data.activeTrial = { matchesTarget: true, items: [{ key: 'npm:test', phase: 'running' }] };
        return { id: 'retry' };
      },
      checks_confirm: () => ({ version: 1 }),
    });
    await act(async () => {
      render(<SettingsView project={sampleProject} identity={sampleIdentity} onBack={vi.fn()} />);
    });
    const button = (name: string) => screen.getByRole('button', { name });
    const run = button('只试跑 npm test');
    const confirm = button('确认检查集合');
    const input = screen.getByRole('spinbutton', { name: '时限（秒）' });
    expect(screen.getByText(/上次时限 600 秒/)).toBeVisible();
    expect(screen.queryByText(/vitest run/)).toBeNull();
    expect(screen.getByText(command)).toBeVisible();
    expect(input).toHaveValue(1800);
    expect(confirm).toBeDisabled();
    const checkbox = within(screen.getByTestId('check-item-npm:test')).getByRole('checkbox');
    fireEvent.click(checkbox);
    for (const value of ['', '9', '1801', '60.5']) {
      fireEvent.change(input, { target: { value } });
      expect(run).toBeDisabled();
      expect(button('仅重试本项')).toBeDisabled();
      expect(button('重新试跑全部')).toBeDisabled();
      expect(confirm).toBeDisabled();
    }
    fireEvent.change(input, { target: { value: '1200' } });
    expect(confirm).toBeDisabled();
    fireEvent.click(checkbox);
    await act(async () => {
      fireEvent.click(run);
    });
    expect(
      service.calls.filter((c) => c.method === 'checks_trial').map((c) => c.params.items),
    ).toEqual([[{ key: 'npm:test', timeoutMs: 1200000 }]]);
    expect(screen.getAllByText('试跑通过')).toHaveLength(4);
    expect(confirm).toBeDisabled();
    data.activeTrial = null;
    data.trials[1] = { ...data.trials[0], id: 'retry', item_key: 'npm:test', timeout_ms: 1200000 };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getAllByText('试跑通过')).toHaveLength(5);
    expect(button('重新试跑全部')).toBeEnabled();
    expect(confirm).toBeEnabled();
    expect(service.calls.some((c) => c.method === 'checks_confirm')).toBe(false);
    await act(async () => {
      fireEvent.click(confirm);
    });
    const expectedItems = candidates.map(({ key }) => ({
      key,
      required: true,
      ...(key === 'npm:test' ? { timeoutMs: 1200000 } : {}),
    }));
    expect(
      service.calls
        .filter((c) => c.params.items && c.method !== 'checks_trial')
        .map((c) => c.params.items),
    ).toEqual([expectedItems, expectedItems]);
  });

  it('includes untried optional checks and skips only explicitly accepted known failures', async () => {
    const data = makeChecksResponse();
    data.trials.shift();
    const service = installService({ checks_get: () => data, checks_trial: () => ({}) });
    render(<SettingsView project={sampleProject} identity={sampleIdentity} onBack={vi.fn()} />);
    await screen.findByRole('button', { name: '试跑剩余 2 项' });
    fireEvent.click(within(screen.getByTestId('check-item-npm:build')).getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '记为已知失败并加入' }));
    expect(screen.getByRole('button', { name: '确认检查集合' })).toBeDisabled();
    await userEvent.setup().click(screen.getByRole('button', { name: '只试跑 npm run build' }));
    expect(service.calls.find((c) => c.method === 'checks_trial')?.params.items).toEqual([
      { key: 'npm:build' },
    ]);
  });

  it('requires cleanup before retrying or confirming an earlier timeout', async () => {
    const data = makeChecksResponse();
    Object.assign(data.trials[1], {
      result: 'timeout',
      timeout_ms: 600000,
      actions: ['retry'],
      cleanup_quiescent: 0,
    });
    installService({ checks_get: () => data });
    render(<SettingsView project={sampleProject} identity={sampleIdentity} onBack={vi.fn()} />);
    await screen.findByText(/清理尚未确认/);
    for (const name of ['只试跑 npm run lint', '仅重试本项', '重新试跑全部', '确认检查集合'])
      expect(screen.getByRole('button', { name })).toBeDisabled();
  });

  function missingDependencies() {
    const checks = makeChecksResponse();
    const deps: DepsGetResponse = {
      projectId: sampleProject.id,
      allowDependencyScripts: false,
      targetRevision: checks.openProposal!.revision,
      lockfiles: [
        { ecosystem: 'npm', path: 'package-lock.json', hash: 'a'.repeat(64), state: null },
      ],
      caches: [],
      lastLogRef: null,
    };
    checks.trials = checks.trials.map((trial) => ({
      ...trial,
      result: 'infra',
      infra_reason: 'dependency_cache_missing',
      lockfile_hash: deps.lockfiles[0].hash,
      actions: ['retry', 'not_required'],
      extraction: null,
      failure_ids_json: null,
    }));
    return { checks, deps };
  }

  it('guides cache recovery without building, retrying or confirming on behalf of the user', async () => {
    const { checks, deps } = missingDependencies();
    const service = installService({
      checks_get: (params) =>
        params.items ? { previewDigest: 'preview' } : structuredClone(checks),
      deps_get: () => structuredClone(deps),
      deps_cache_build: () => {
        deps.lockfiles[0].state = 'building';
        return { jobId: 'build' };
      },
      checks_trial: () => ({ id: 'retry' }),
      checks_confirm: () => ({ version: 1 }),
    });
    const user = userEvent.setup();
    render(<SettingsView project={sampleProject} identity={sampleIdentity} onBack={vi.fn()} />);
    const button = (name: string) => screen.getByRole('button', { name });
    const optional = () => within(screen.getByTestId('check-item-npm:lint')).getByRole('checkbox');
    await screen.findByText(/依赖缓存缺失，离线试跑无法执行/);
    expect(screen.queryByText(/dependency_cache_missing|取消「设为必需」/)).not.toBeInTheDocument();
    expect(screen.getByText(/试跑包括非必需检查/)).toBeInTheDocument();
    await user.click(optional());
    expect(button('确认检查集合')).toBeDisabled();
    await user.click(button('前往构建依赖缓存'));
    expect(await screen.findByText('package-lock.json')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '依赖缓存' })).toHaveFocus();
    expect(service.calls.every((c) => c.method.endsWith('_get'))).toBe(true);
    await user.click(button('构建依赖缓存'));
    expect(await screen.findByText('构建中')).toBeInTheDocument();
    deps.lockfiles[0].state = 'ready';
    await user.click(button('刷新状态'));
    await screen.findByText(/缓存已就绪。请返回/);
    await user.click(button('返回检查与提议'));
    await screen.findByText(/缓存已就绪。请点击/);
    expect(optional()).not.toBeChecked();
    expect(button('确认检查集合')).toBeDisabled();
    expect(service.calls.filter((c) => !c.method.endsWith('_get')).map((c) => c.method)).toEqual([
      'deps_cache_build',
    ]);
    await user.click(button('试跑剩余 2 项'));
    expect(service.calls.find((c) => c.method === 'checks_trial')?.params.items).toEqual([
      { key: 'npm:build' },
      { key: 'npm:lint' },
    ]);
    expect(button('确认检查集合')).toBeDisabled();
    checks.trials = checks.trials.map((t) => ({
      ...t,
      id: 'new-' + t.id,
      result: 'pass',
      infra_reason: null,
      actions: ['enable', 'not_required'],
    }));
    await user.click(button('刷新试跑结果'));
    await waitFor(() => expect(button('确认检查集合')).toBeEnabled());
    expect(optional()).not.toBeChecked();
    expect(screen.queryByText(/缓存已就绪/)).not.toBeInTheDocument();
    expect(service.calls.some((c) => c.method === 'checks_confirm')).toBe(false);
    await user.click(button('确认检查集合'));
    expect(service.calls.find((c) => c.method === 'checks_confirm')?.params.items).toEqual([
      { key: 'npm:build', required: true },
      { key: 'npm:lint', required: false },
    ]);
  });

  it('rechecks current lockfiles on entry and refresh, without transferring choices to a new proposal', async () => {
    const { checks, deps } = missingDependencies();
    deps.lockfiles[0].state = 'ready';
    installService({
      checks_get: () => structuredClone(checks),
      deps_get: () => structuredClone(deps),
    });
    const user = userEvent.setup();
    render(<SettingsView project={sampleProject} identity={sampleIdentity} onBack={vi.fn()} />);
    await screen.findByText(/缓存已就绪。请点击/);
    expect(screen.queryByText('前往构建依赖缓存')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认检查集合' })).toBeDisabled();
    const choice = screen.getAllByRole('checkbox')[0];
    await user.click(choice);
    checks.openProposal!.id = 'new-proposal';
    deps.lockfiles[0].hash = 'b'.repeat(64);
    await user.click(screen.getByRole('button', { name: '刷新试跑结果' }));
    await screen.findByText(/请核对当前依赖缓存状态/);
    expect(choice).toBeChecked();
    expect(screen.queryByText(/缓存已就绪/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '确认检查集合' })).toBeDisabled();
  });

  it('ignores an older cache response when the user switches tabs while status is loading', async () => {
    const { checks, deps } = missingDependencies();
    let resolveOld!: (value: DepsGetResponse) => void;
    const slow = new Promise<DepsGetResponse>((resolve) => {
      resolveOld = resolve;
    });
    const old = structuredClone(deps);
    deps.lockfiles[0].state = 'ready';
    const read = vi.fn().mockReturnValueOnce(slow).mockResolvedValue(deps);
    installService({ checks_get: () => checks, deps_get: read });
    const user = userEvent.setup();
    render(<SettingsView project={sampleProject} identity={sampleIdentity} onBack={vi.fn()} />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: '查看依赖缓存' }));
    await screen.findByText('已就绪');
    resolveOld(old);
    await user.tab();
    expect(screen.getByText('已就绪')).toBeInTheDocument();
    expect(screen.queryByText('未构建')).not.toBeInTheDocument();
  });

  it('supports deps cache build and install-scripts high-risk toggle with audit confirmation', async () => {
    let scriptsAllowed = false;
    const service = installService({
      deps_get: (): DepsGetResponse => ({
        projectId: 'proj-1',
        allowDependencyScripts: scriptsAllowed,
        targetRevision: '1234567890abcdef',
        lockfiles: [
          {
            ecosystem: 'npm',
            path: 'package-lock.json',
            hash: 'a'.repeat(64),
            state: 'proposed',
          },
        ],
        caches: [],
        lastLogRef: null,
      }),
      deps_cache_build: () => ({ jobId: 'dep-job-1', existing: false }),
      deps_scripts_set: (params) => {
        scriptsAllowed = Boolean(params.allowed);
        return { allowed: scriptsAllowed, changed: true };
      },
    });

    const user = userEvent.setup();
    render(
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="deps"
        ecosystem="npm"
        lockfileHash={'a'.repeat(64)}
        onBack={vi.fn()}
      />,
    );

    expect(await screen.findByText('package-lock.json')).toBeInTheDocument();
    expect(screen.getByText('待构建')).toBeInTheDocument();
    expect(screen.getByText(DEPENDENCY_SCRIPTS_NOTICE)).toBeInTheDocument();

    // Build cache
    await user.click(screen.getByRole('button', { name: '构建依赖缓存' }));
    await waitFor(() => {
      const buildCall = service.calls.find((c) => c.method === 'deps_cache_build');
      expect(buildCall?.params).toMatchObject({
        projectId: 'proj-1',
        ecosystem: 'npm',
        lockfileHash: 'a'.repeat(64),
      });
    });

    // Enable scripts requires audit checkbox confirmation
    await user.click(screen.getByRole('switch', { name: '允许依赖安装脚本' }));
    const confirmBox = await screen.findByTestId('deps-scripts-confirm');
    const confirmBtn = within(confirmBox).getByRole('button', { name: '确认开启（高风险）' });
    expect(confirmBtn).toBeDisabled();

    await user.click(within(confirmBox).getByRole('checkbox'));
    expect(confirmBtn).toBeEnabled();
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(
        service.calls.some(
          (c) =>
            c.method === 'deps_scripts_set' &&
            c.params.projectId === 'proj-1' &&
            c.params.allowed === true,
        ),
      ).toBe(true);
    });
  });

  it('renders read-only project policy and disables host blind checks when sandbox is uncertified', async () => {
    installService({
      policy_status: (): PolicyStatusView => ({
        projectId: 'proj-1',
        mismatch: false,
        trustedHash: 'sha256-trusted-9988',
        currentHash: 'sha256-trusted-9988',
        baseBranch: 'main',
        baseCommit: '1234567abcdef',
        diff: null,
        trustedPolicy: {
          immutableEvalPaths: ['tests/eval/**'],
          protectedPaths: ['apps/server/src/domain/**'],
          acceptanceTestPaths: ['tests/acceptance/**'],
          astRules: {
            blockSuppressions: true,
            blockEmptyCatch: true,
            blockSecurityDowngrade: true,
            warnMockInSrc: false,
            reportNewCapabilities: true,
          },
          requireApprovalOnNewDeps: true,
          minReviewerIndependence: 'L3',
          blindCheckRefs: [{ id: 'blind-auth-1', contentHash: 'hash998877665544' }],
        },
        currentPolicy: null,
        updatedAt: Date.now(),
        error: null,
      }),
      agents_list: () => [
        { id: 'codex', kind: 'codex', version: '0.172.0', developer: true, reviewer: true },
      ],
    });

    render(
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="policy"
        onBack={vi.fn()}
      />,
    );

    expect(await screen.findByTestId('policy-active-hash')).toHaveTextContent(
      'sha256-trusted-9988',
    );
    expect(screen.getByText('tests/eval/**')).toBeInTheDocument();
    expect(screen.getByText('apps/server/src/domain/**')).toBeInTheDocument();
    expect(screen.getByText('tests/acceptance/**')).toBeInTheDocument();
    expect(screen.getByTestId('policy-independence')).toHaveTextContent('L3');
    expect(screen.getByText('需人工审批（ESCALATE）')).toBeInTheDocument();
    expect(screen.getByText('blind-auth-1')).toBeInTheDocument();

    // Blind checks disabled with prerequisite notice
    const blindCard = screen.getByTestId('blind-checks-card');
    expect(within(blindCard).queryByRole('button')).toBeNull();
    expect(blindCard).toHaveTextContent('生产环境未启用宿主盲测');
    expect(screen.getByTestId('blind-checks-prereq')).toHaveTextContent('文件系统沙箱认证');
  });

  it('renders git settings with PRE_PUSH_NOTICE, unsigned key notice, and updates target branch', async () => {
    const service = installService({
      checks_get: () => makeChecksResponse({ currentVersion: 2, targetBranch: 'main' }),
      review_settings_get: () => ({ allowed: false }),
      target_branch_set: (params) => ({ branch: params.branch }),
    });

    const user = userEvent.setup();
    render(
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="git"
        onBack={vi.fn()}
      />,
    );

    expect(await screen.findByText(PRE_PUSH_NOTICE)).toBeInTheDocument();
    expect(screen.getByText('未配置签名密钥')).toBeInTheDocument();

    const input = screen.getByLabelText('合并目标分支');
    await user.clear(input);
    await user.type(input, 'develop');
    await user.click(screen.getByRole('button', { name: '更新目标分支' }));

    await waitFor(() => {
      expect(
        service.calls.some(
          (c) =>
            c.method === 'target_branch_set' &&
            c.params.projectId === 'proj-1' &&
            c.params.branch === 'develop',
        ),
      ).toBe(true);
    });
  });

  it('reloads the saved retention and renders non-preset and unlimited periods faithfully', async () => {
    const user = userEvent.setup();
    let backup = 45;
    installService({
      notification_rules_get: () => ({}),
      retention_get: () => ({
        days: { conversation: null, log: 17, evidence: 180, knowledge: null, backup },
      }),
      retention_set: ({ category, days }) => {
        expect(category).toBe('backup');
        backup = Number(days);
        return {};
      },
    });
    const settings = (
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="global"
        onBack={vi.fn()}
      />
    );
    const mounted = render(settings);
    expect(await screen.findByLabelText('数据库备份保留天数')).toHaveValue('45');
    expect(screen.getByLabelText('对话记录保留天数')).toHaveValue('never');
    expect(screen.getByLabelText('运行日志保留天数')).toHaveValue('17');
    await user.selectOptions(screen.getByLabelText('数据库备份保留天数'), '90');
    await screen.findByText('保留期限已更新');
    mounted.unmount();
    render(settings);
    expect(await screen.findByLabelText('数据库备份保留天数')).toHaveValue('90');
    expect(screen.getByTestId('retention-notice')).toHaveTextContent('90 天');
  });

  it('renders notification matrix with needs_you.in_app locked on, retentionNotice, and logout', async () => {
    let rules: NotificationRuleMatrix = {
      needs_you: { in_app: true, desktop: true },
      completed: { in_app: true, desktop: false },
      failed: { in_app: true, desktop: true },
      info: { in_app: true, desktop: false },
    };
    const service = installService({
      retention_get: () => ({
        days: { conversation: 90, log: 30, evidence: 180, knowledge: null, backup: 30 },
      }),
      notification_rules_get: () => rules,
      notification_rules_set: (params) => {
        const cat = params.category as keyof NotificationRuleMatrix;
        rules = {
          ...rules,
          [cat]: { ...rules[cat], ...(params.channels as Record<string, boolean>) },
        };
        return rules;
      },
    });

    const user = userEvent.setup();
    render(
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="global"
        onBack={vi.fn()}
      />,
    );

    const needsYouInApp = (await screen.findByLabelText('需要你 · 应用内')) as HTMLInputElement;
    expect(needsYouInApp.checked).toBe(true);
    expect(needsYouInApp).toBeDisabled();
    expect(needsYouInApp).toHaveAccessibleDescription('始终开启');
    expect(screen.getByTestId('language-settings-card')).not.toHaveTextContent('切换工作台');

    const completedDesktop = screen.getByLabelText('已完成 · 桌面通知') as HTMLInputElement;
    expect(completedDesktop.checked).toBe(false);
    await user.click(completedDesktop);

    await waitFor(() => {
      expect(
        service.calls.some(
          (c) =>
            c.method === 'notification_rules_set' &&
            c.params.category === 'completed' &&
            (c.params.channels as Record<string, boolean>).desktop === true,
        ),
      ).toBe(true);
    });

    expect(screen.getByTestId('retention-notice')).toHaveTextContent('30 天');

    await user.click(screen.getByRole('button', { name: '退出工作台' }));
    await waitFor(() => {
      expect(service.other.some((o) => o.path === '/logout')).toBe(true);
    });
  });

  it('handles RPC 404/errors gracefully without crashing', async () => {
    installService({
      checks_get: () => {
        throw httpError(404, 'checks endpoint unavailable');
      },
    });

    render(
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="checks"
        onBack={vi.fn()}
      />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('checks endpoint unavailable');
    expect(screen.getByTestId('settings-view')).toBeInTheDocument();
  });

  it('integrates real git settings, project rules, and project remove preview/confirm', async () => {
    const onBack = vi.fn();
    const onChanged = vi.fn();
    const service = installService({
      checks_get: () => makeChecksResponse({ currentVersion: 1, targetBranch: 'main' }),
      review_settings_get: () => ({ allowed: false }),
      wizard_get: () => ({
        setup: {
          branch: 'main',
          remotes: ['origin'],
          remote: 'origin',
          signing: { required: true, format: 'ssh', hasSigningKey: true },
          prePush: true,
        },
        decision: { pushAfterMerge: true, requireSigning: true },
      }),
      wizard_knowledge_options: () => ({
        revision: 'abc1234',
        documents: ['AGENTS.md'],
        rules: [{ path: 'AGENTS.md', kind: 'agents', sha256: 'hash-1' }],
      }),
      git_settings_set: (params) => ({
        requireSigning: params.requireSigning ?? true,
        pushAfterMerge: params.pushAfterMerge ?? true,
      }),
      project_remove_preview: () => ({
        projectId: 'proj-1',
        projectName: 'Baton',
        nonTerminalTasks: 0,
        activeMergeEntries: 0,
        purgeCounts: { tasks: 0 },
        worktrees: [],
        branches: [],
        repoUntouchedNotice: '仓库文件、分支、提交、Git 配置与工作目录不会被修改或删除。',
        retentionNotice: { backupDays: 30, text: '已删除内容最长保留 30 天' },
        previewDigest: 'digest-remove-1',
      }),
      project_remove: () => ({ removed: true }),
    });

    const user = userEvent.setup();
    render(
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="git"
        onBack={onBack}
        onChanged={onChanged}
      />,
    );

    expect(await screen.findByText('已配置签名密钥（ssh）')).toBeInTheDocument();
    expect(screen.getByText('已检测到 pre-push 钩子')).toBeInTheDocument();
    expect(screen.getByTestId('project-rules-list')).toHaveTextContent('AGENTS.md');

    await user.click(screen.getByRole('button', { name: '要求签名：已开启' }));
    await waitFor(() => {
      expect(
        service.calls.some(
          (c) =>
            c.method === 'git_settings_set' &&
            c.params.projectId === 'proj-1' &&
            c.params.requireSigning === false,
        ),
      ).toBe(true);
    });

    await user.click(screen.getByRole('button', { name: '移除项目' }));
    const removeBox = await screen.findByTestId('project-remove-confirm');
    expect(removeBox).toHaveTextContent('仓库文件、分支、提交、Git 配置与工作目录不会被修改或删除');
    await user.click(within(removeBox).getByRole('button', { name: '确认移除项目' }));
    await waitFor(() => {
      expect(
        service.calls.some(
          (c) =>
            c.method === 'project_remove' &&
            c.params.projectId === 'proj-1' &&
            c.params.previewDigest === 'digest-remove-1',
        ),
      ).toBe(true);
    });
    expect(onBack).toHaveBeenCalled();
  });

  it('supports credential_reset confirmation in global settings', async () => {
    const onChanged = vi.fn();
    const service = installService({
      notification_rules_get: () => ({
        needs_you: { in_app: true, desktop: true },
        completed: { in_app: true, desktop: false },
        failed: { in_app: true, desktop: true },
        info: { in_app: true, desktop: false },
      }),
      credential_reset: () => ({ id: 'owner', generation: 2, storage: 'file' }),
    });

    const user = userEvent.setup();
    render(
      <SettingsView
        project={sampleProject}
        identity={sampleIdentity}
        initialSection="global"
        onBack={vi.fn()}
        onChanged={onChanged}
      />,
    );

    await screen.findByLabelText('需要你 · 应用内');
    await user.click(screen.getByRole('button', { name: '重置本地凭据' }));
    const confirmBox = await screen.findByTestId('credential-reset-confirm');
    await user.click(within(confirmBox).getByRole('button', { name: '确认重置凭据' }));
    await waitFor(() => {
      expect(service.calls.some((c) => c.method === 'credential_reset')).toBe(true);
    });
    expect(onChanged).toHaveBeenCalled();
  });
});
