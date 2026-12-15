import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import { prepared, sources } from './inspection-fixture';
import type { WizardCheckpoint, WizardFirstView, WizardFirstInput } from './types';

const url = '/?onboarding=1&wizardProject=p';
const local = { ...owner, channelClass: 'local', projects: ['*'] };
const setup = {
  branch: 'main',
  branches: ['main', 'topic'],
  ambiguous: false,
  remote: null,
  remotes: [],
  upstream: null,
  remoteUrl: null,
  identity: { name: null, email: null },
  signing: { required: false, format: 'ssh', hasSigningKey: false },
  prePush: false,
};
const existing = {
  projectId: 'p',
  name: 'Project',
  step: 'setup',
  completed: [],
  setup,
  decision: null,
  kinds: null,
  root: '/mock',
};
const revision = '1'.repeat(40);
const digest = 'a'.repeat(64);
const original = { intent: 'repair', goal: '  Fix addition  ' } as const;
const noGoal: WizardFirstView = {
  version: 1,
  projectId: 'p',
  saved: { status: 'empty', checkpoint: null },
  canFill: true,
  preparation: null,
  handoff: null,
  canChooseChanges: false,
  canInspect: false,
  canStart: false,
};
const handoff = {
  projectId: 'p',
  taskId: 't1',
  state: 'DRAFT',
  path: '/',
  revision: digest,
  shortId: 't1',
} as const;
function saved(
  input: WizardFirstInput = original,
  version = 1,
  dest: WizardCheckpoint['destination'] = null,
  skip = false,
): WizardFirstView {
  const cp: WizardCheckpoint = {
    ...input,
    version: 1,
    projectId: 'p',
    inputId: 'first-input',
    revision: version,
    ...(dest
      ? ({ state: 'handed_off', destination: dest } as const)
      : { state: skip ? ('skipped' as const) : ('editing' as const), destination: null }),
  };
  return {
    ...noGoal,
    saved: { status: 'saved', checkpoint: cp },
    canFill: !dest,
    canChooseChanges: dest?.kind === 'changes' || dest?.kind === 'inspection',
    handoff: dest?.kind === 'draft' ? handoff : null,
    preparation: {
      projectId: 'p',
      digest,
      intent: cp.intent,
      branch: 'main',
      revision,
      checkSetVersion: 1,
      openProposalId: null,
      requirements: [
        {
          kind: 'developer',
          state: 'unavailable',
          text: '缺少开发角色',
          code: 'unavailable',
          requiredFor: ['start'],
        },
        {
          kind: 'knowledge',
          state: 'skipped',
          text: '稍后导入知识',
          code: 'skipped',
          requiredFor: [],
        },
      ],
    },
  };
}
function open(
  view: () => WizardFirstView,
  handlers: Partial<Service['handlers']> = {},
  href = url,
) {
  history.replaceState(null, '', href);
  const service = installService({
    identity: () => local,
    wizard_pending: () => [],
    wizard_first_get: view,
    wizard_get: () => existing,
    project_jobs_list: () => [],
    checks_get: () => ({
      currentVersion: 1,
      targetBranch: 'main',
      items: [],
      trials: [],
      openProposal: null,
    }),
    ...handlers,
  });
  const app = renderApp();
  return {
    service,
    app,
    calls: (method: string) =>
      service.calls.filter((c) => c.method === method).map((c) => c.params),
  };
}
const button = (name: string) => screen.findByRole('button', { name });
const goal = () => screen.findByRole('textbox', { name: '已保存的目标' });
const receipt = (revision: number) => ({ projectId: 'p', revision, duplicate: false });
const changes = { kind: 'changes' } as const;
const inspection = { kind: 'inspection', inspectionId: prepared.inspectionId } as const;
const draft = { kind: 'draft', taskId: 't1' } as const;
const executions = (s: Service) =>
  s.calls.filter((c) =>
    /^(tasks_draft_start|inspection_start|import_setup_confirm|wizard_advance|wizard_agents_confirm|wizard_certify_retry|wizard_trial_retry|deps_cache_build|merge_)/.test(
      c.method,
    ),
  );
afterEach(() => {
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});

describe('42.7.1 project setup and saved goal recovery', () => {
  it('ignores a slow project response after switching to another permitted project', async () => {
    let release!: (view: WizardFirstView) => void;
    const slow = new Promise<WizardFirstView>((resolve) => {
      release = resolve;
    });
    const { calls } = open(() => noGoal, {
      projects_list: () => [project, { ...project, id: 'other' }],
      wizard_first_get: ({ projectId }) =>
        projectId === 'p' ? slow : { ...noGoal, projectId: 'other' },
      wizard_get: ({ projectId }) => ({ ...existing, projectId, name: 'Second' }),
    });
    await waitFor(() => expect(calls('wizard_first_get')).toEqual([{ projectId: 'p' }]));
    act(() => {
      history.replaceState(null, '', '/?onboarding=1&wizardProject=other');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await screen.findByRole('heading', { name: '项目设置' });
    await act(async () => {
      release(saved());
      await slow;
    });
    expect(screen.queryByText('Fix addition')).toBeNull();
    expect(screen.queryByText('保存目标并继续')).toBeNull();
    expect(calls('wizard_get')).toEqual([{ projectId: 'other' }]);
    expect(calls('wizard_first_set')).toEqual([]);
  });

  it('closes the write controls when project access narrows during save', async () => {
    const { calls } = open(() => saved(), {
      wizard_first_set: () => {
        throw httpError(403, 'denied');
      },
    });
    fireEvent.click(await button('编辑目标'));
    const save = await button('保存目标并继续');
    fireEvent.change(await goal(), { target: { value: 'unsaved' } });
    fireEvent.click(save);
    await screen.findByText(/无法核对项目权限/);
    expect(await goal()).toHaveValue('unsaved');
    expect(screen.queryByRole('button', { name: '保存目标并继续' })).toBeNull();
    expect(calls('wizard_get')).toHaveLength(1);
    expect(calls('wizard_first_set')).toHaveLength(1);
  });
  it('creates an ordinary draft from an empty Today without detouring through setup', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(width < 1024px)' || query === '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const projection = todayFixture();
    projection.counts.acceptance = 0;
    projection.sections.acceptance!.items = [];
    const { calls } = open(
      () => noGoal,
      { today_get: () => ({ ...empty, projection }), tasks_submit: () => ({ id: 'new-draft' }) },
      '/?project=p',
    );
    const user = userEvent.setup();
    const send = await button('交给 Baton');
    expect(send).toBeDisabled();
    expect(screen.queryByText(/第一件事|继续准备/)).toBeNull();
    expect(await button('帮我检查')).toBeEnabled();
    await user.type(
      screen.getByRole('textbox', { name: '用一句话描述目标' }),
      'secret-free goal{Enter}',
    );
    await waitFor(() =>
      expect(calls('tasks_submit')).toEqual([
        { projectId: 'p', goal: 'secret-free goal', start: false, inputId: expect.any(String) },
      ]),
    );
    expect(calls('wizard_first_get')).toEqual([]);
    expect(calls('wizard_first_set')).toEqual([]);
    expect(calls('tasks_draft_start')).toEqual([]);
    expect(location.href).not.toContain('secret');
  });
  it('36 goes from picker cancellation and access refusal to manual repo setup without a goal', async () => {
    let attempts = 0;
    const { calls } = open(
      () => noGoal,
      {
        wizard_session_open: () => ({ wizardSessionId: 's', pickerAvailable: true, macOS: true }),
        repo_scan_recent: () => ({
          listed: 0,
          items: [],
          skippedRoots: [],
          unreadable: 0,
          limitHit: null,
        }),
        repo_pick_folder: () =>
          attempts++ ? { status: 'failed', reason: 'tcc_denied' } : { status: 'cancelled' },
        projects_add: () => ({ ...existing, root: '/mock' }),
      },
      '/?onboarding=1',
    );
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: '选一个 Git 仓库' });
    expect(screen.queryByRole('radio')).toBeNull();
    await user.click(await button('选择文件夹…'));
    expect(await screen.findByRole('alert')).toHaveTextContent('取消');
    await user.click(await button('选择文件夹…'));
    await screen.findByText(/无法打开或访问/);
    expect(screen.queryByText(/目标仍在|第一件事/)).toBeNull();
    expect(calls('projects_add')).toEqual([]);
    await user.type(screen.getByRole('textbox', { name: '仓库路径' }), '/mock{Enter}');
    await screen.findByRole('heading', { name: '项目设置' });
    expect(calls('wizard_first_get')).toEqual([]);
    expect(calls('tasks_submit')).toEqual([]);
    expect(calls('projects_add')).toEqual([{ path: '/mock', wizardSessionId: 's' }]);
    expect(calls('wizard_first_set')).toEqual([]);
  });
  it('adds only the project, rejects a mismatched receipt and safely retries without setup jobs', async () => {
    let wrong = true;
    const { calls, service } = open(
      () => noGoal,
      {
        wizard_session_open: () => ({ wizardSessionId: 's', pickerAvailable: false, macOS: false }),
        repo_scan_recent: () => ({
          listed: 0,
          items: [],
          skippedRoots: [],
          unreadable: 0,
          limitHit: null,
        }),
        projects_add: () => existing,
        wizard_advance: ({ from, action, projectId }) => {
          if (from === 'agents' && wrong) {
            wrong = false;
            return { projectId: 'other', from, to: 'knowledge', action };
          }
          return {
            projectId,
            from,
            to: from === 'setup' ? 'agents' : from === 'agents' ? 'knowledge' : 'done',
            action,
          };
        },
      },
      '/?onboarding=1',
    );
    const user = userEvent.setup();
    await user.type(await screen.findByRole('textbox', { name: '仓库路径' }), '/mock{Enter}');
    const only = await button('仅添加项目');
    fireEvent.click(only);
    fireEvent.click(only);
    await screen.findByText('项目进度已变化，请刷新后核对。');
    const first = calls('wizard_advance');
    expect(first.map((c) => c.from)).toEqual(['setup', 'agents']);
    expect(await button('跳过，继续配置 Agent')).toBeDisabled();
    await user.click(only);
    await screen.findByRole('textbox', { name: '用一句话描述目标' });
    const advances = calls('wizard_advance');
    expect(advances.slice(2, 4)).toEqual(first);
    expect(advances.slice(2).map((c) => c.from)).toEqual(['setup', 'agents', 'knowledge']);
    expect(advances.every((c) => c.projectId === 'p' && c.action === 'skip')).toBe(true);
    expect(new Set(advances.map((c) => c.idempotencyKey)).size).toBe(3);
    expect(calls('projects_add')).toHaveLength(1);
    expect(calls('wizard_first_get')).toEqual([]);
    expect(calls('wizard_first_set')).toEqual([]);
    expect(calls('tasks_submit')).toEqual([]);
    expect(executions(service).filter((c) => c.method !== 'wizard_advance')).toEqual([]);
  });
  it('34 follows the existing project in an already_added receipt without a second add', async () => {
    const { calls } = open(
      () => noGoal,
      {
        wizard_session_open: () => ({ wizardSessionId: 's', pickerAvailable: false, macOS: false }),
        repo_scan_recent: () => ({
          listed: 0,
          items: [],
          skippedRoots: [],
          unreadable: 0,
          limitHit: null,
        }),
      },
      '/?onboarding=1',
    );
    const user = userEvent.setup();
    await screen.findByRole('heading', { name: '选一个 Git 仓库' });
    const send = window.fetch;
    let adds = 0;
    vi.stubGlobal('fetch', (path: string, init?: RequestInit) => {
      if (path === '/api' && JSON.parse(String(init?.body)).method === 'projects_add') {
        adds++;
        return Promise.resolve({
          ok: false,
          status: 409,
          json: async () => ({ error: 'already_added', projectId: 'p' }),
        });
      }
      return send(path, init);
    });
    await user.type(screen.getByRole('textbox', { name: '仓库路径' }), '/duplicate{Enter}');
    await user.click(await button('切换到已有项目'));
    await screen.findByRole('textbox', { name: '用一句话描述目标' });
    expect(calls('wizard_first_get')).toEqual([]);
    expect(adds).toBe(1);
    expect(calls('wizard_first_set')).toEqual([]);
  });
  it.each(['save', 'skip'])(
    '34 → 35 waits for the %s receipt and does not start jobs',
    async (action) => {
      let current = saved({ intent: 'complete', goal: 'existing goal' });
      let release!: () => void;
      const wait = new Promise<void>((done) => {
        release = done;
      });
      const { calls, service } = open(() => current, {
        wizard_first_set: async () => {
          await wait;
          current = saved(original, 2, null, action === 'skip');
          return receipt(2);
        },
        project_jobs_list: () => [{ id: 'j', kind: 'trial', projectId: 'p', state: 'interrupted' }],
      });
      fireEvent.click(await button('编辑目标'));
      const send = await button(action === 'save' ? '保存目标并继续' : '跳过，保存草稿');
      fireEvent.click(screen.getByRole('radio', { name: '帮我修好' }));
      fireEvent.change(await goal(), { target: { value: original.goal } });
      fireEvent.click(send);
      fireEvent.click(send);
      expect(send).toBeDisabled();
      expect(calls('wizard_first_set')).toEqual([
        {
          projectId: 'p',
          input: original,
          action,
          expectedRevision: 1,
          idempotencyKey: expect.any(String),
        },
      ]);
      expect(screen.queryByText('只准备这次需要的内容')).toBeNull();
      await act(async () => {
        release();
        await wait;
      });
      expect(await screen.findByText(/已中断，未重试/)).toBeVisible();
      expect(screen.getByText(/缺少开发角色/)).toBeVisible();
      expect(await button('选择已有改动')).toBeEnabled();
      expect(executions(service)).toEqual([]);
      expect(calls('checks_trial')).toEqual([]);
    },
  );
  it('rereads a lost receipt before allowing an explicit identical retry', async () => {
    let count = 0;
    let current = saved({ intent: 'complete', goal: 'old' });
    const { calls } = open(() => current, {
      wizard_first_set: () => {
        current = saved({ intent: 'complete', goal: '' }, 2);
        if (!count++) throw httpError(503, 'unconfirmed');
        return { ...receipt(2), duplicate: true };
      },
    });
    fireEvent.click(await button('编辑目标'));
    fireEvent.change(await goal(), { target: { value: '' } });
    fireEvent.click(await button('保存目标并继续'));
    const retry = await button('按原请求重试');
    expect(calls('wizard_first_get')).toHaveLength(2);
    expect(calls('wizard_first_set')).toHaveLength(1);
    fireEvent.click(retry);
    expect(await button('创建草稿并核对')).toBeDisabled();
    const writes = calls('wizard_first_set');
    expect(writes).toEqual([writes[0], writes[0]]);
  });
  it('does not overwrite edits on a conflicting revision, then explicitly accepts the new version', async () => {
    let current = saved();
    const { calls } = open(() => current, {
      wizard_first_set: () => {
        current = saved({ ...original, goal: 'newer' }, 2);
        throw httpError(409, 'wizard_first_changed');
      },
    });
    fireEvent.click(await button('编辑目标'));
    fireEvent.change(await goal(), { target: { value: 'mine' } });
    fireEvent.click(await button('保存目标并继续'));
    await screen.findByText('newer');
    expect(await goal()).toHaveValue('mine');
    fireEvent.click(await button('保留我的输入'));
    expect(await goal()).toHaveValue('mine');
    expect(calls('wizard_first_set')).toHaveLength(1);
    expect(calls('wizard_first_set')[0].expectedRevision).toBe(1);
  });
  it('resumes old progress on an unknown method only', async () => {
    const { calls } = open(
      () => {
        throw httpError(404, 'unknown operation');
      },
      {
        wizard_get: () => ({ ...existing, step: 'knowledge', completed: ['setup', 'agents'] }),
        wizard_knowledge_options: () => ({ revision, documents: ['README.md'], rules: [] }),
      },
    );
    expect(await screen.findByRole('navigation', { name: '导入步骤' })).toBeVisible();
    await waitFor(() => expect(calls('wizard_knowledge_options')).toHaveLength(1));
    expect(await screen.findByRole('checkbox', { name: /README.md/ })).not.toBeChecked();
    expect(calls('wizard_first_set')).toEqual([]);
  });
  it.each([403, 404, 409])(
    'does not fetch old details or submit after rejection %s',
    async (status) => {
      const { calls } = open(() => {
        throw httpError(status, 'not_found');
      });
      await screen.findByRole('alert');
      expect(calls('wizard_get')).toEqual([]);
      expect(calls('wizard_first_set')).toEqual([]);
      expect(screen.queryByRole('navigation', { name: '导入步骤' })).toBeNull();
    },
  );
  it('refuses an unknown format and a different project on refresh', async () => {
    let current: WizardFirstView = {
      ...noGoal,
      canFill: false,
      saved: { status: 'unsupported', checkpoint: null },
    };
    const { calls } = open(() => current);
    await screen.findByText(/暂不支持此目标记录/);
    current = { ...saved(), projectId: 'other' };
    fireEvent.click(await button('刷新进度'));
    await screen.findByText(/无法核对当前目标/);
    expect(calls('wizard_first_set')).toEqual([]);
    expect(screen.queryByText('Fix addition')).toBeNull();
  });
  it('requires a separate activation before continuing, with no bundled setup', async () => {
    let active = false;
    const { calls, service } = open(() => saved(), {
      projects_list: () => [{ ...project, lifecycle: active ? 'active' : 'importing' }],
      wizard_first_set: () => {
        active = true;
        return receipt(1);
      },
    });
    fireEvent.click(await button('启用这个项目'));
    await button('选择已有改动');
    expect(calls('wizard_first_set')).toEqual([
      {
        action: 'activate',
        projectId: 'p',
        expectedRevision: 1,
        preparationDigest: digest,
        idempotencyKey: expect.any(String),
      },
    ]);
    expect(executions(service)).toEqual([]);
  });
});

describe('42.7.2 / 42.8.1 same goal handoff', () => {
  it('restores the original inspect-only preview and withdraws start on changed check evidence', async () => {
    const current = saved({ intent: 'inspect', goal: '' }, 3, inspection);
    current.canInspect = true;
    const { calls, service } = open(() => current, { inspection_get: () => prepared });
    fireEvent.click(await button('返回原检查'));
    const start = await button('确认并开始检查');
    expect(start).toBeEnabled();
    expect(readConsolePage()).toMatchObject({
      kind: 'inspect',
      first: true,
      inspectionId: prepared.inspectionId,
    });
    current.canInspect = false;
    current.preparation = { ...current.preparation!, openProposalId: 'changed' };
    fireEvent.click(await button('刷新'));
    await waitFor(() => expect(calls('inspection_get')).toHaveLength(2));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '确认并开始检查' })).toBeNull(),
    );
    expect(calls('wizard_first_set')).toEqual([]);
    expect(executions(service)).toEqual([]);
  });
  it('10 → 07 opens the original manual draft despite an unmet developer gate and never creates another on return', async () => {
    const input = { ...original, intent: 'complete' as const };
    let current = saved(input);
    const { app, service, calls } = open(() => current, {
      wizard_first_set: () => {
        current = saved(input, 2, draft);
        return receipt(2);
      },
      draft_resolve: () => ({ handoff }),
    });
    fireEvent.click(await button('创建草稿并核对'));
    await waitFor(() =>
      expect(calls('draft_resolve')).toEqual([{ projectId: 'p', taskId: 't1', revision: digest }]),
    );
    expect(calls('wizard_first_set')).toEqual([
      {
        projectId: 'p',
        action: 'continue',
        expectedRevision: 1,
        preparationDigest: digest,
        idempotencyKey: expect.any(String),
      },
    ]);
    app.unmount();
    current = { ...current, handoff: { ...handoff, state: 'RUNNING' } };
    history.replaceState(null, '', url);
    renderApp();
    await screen.findByText(/原交接已启动/);
    expect(calls('wizard_first_set')).toHaveLength(1);
    expect(executions(service)).toEqual([]);
  });
  it('requires a nonblank repair goal both before 28 and on a bookmarked picker', async () => {
    const blank = { ...original, goal: '  ' };
    const { app, calls } = open(() => saved(blank));
    expect(await button('选择已有改动')).toBeDisabled();
    app.unmount();
    open(() => saved(blank, 2, changes), {}, '/?project=p&view=inspect&first=1');
    await screen.findByText(/无法准备这次检查/);
    expect(calls('wizard_first_set')).toEqual([]);
    expect(screen.queryByRole('combobox', { name: '来源分支' })).toBeNull();
  });
  it('28 → 32 → 07 pins the original inspection, stable input and trimmed goal with the current revision', async () => {
    let current = saved();
    const { calls, service } = open(() => current, {
      wizard_first_set: () => {
        current = saved(original, 2, changes);
        return receipt(2);
      },
      inspection_sources: () => ({ ...sources, repairEnabled: true }),
      inspection_prepare: () => {
        current = saved(original, 3, inspection);
        return {
          projectId: 'p',
          inspectionId: prepared.inspectionId,
          version: 1,
          command: 'prepare',
          operationId: null,
          duplicate: false,
        };
      },
      inspection_get: () => ({ ...prepared, canRepair: true, repairReason: null }),
      inspection_repair_draft: () => {
        current = saved(original, 4, draft);
        return { projectId: 'p', taskId: 't1', duplicate: false };
      },
    });
    fireEvent.click(await button('选择已有改动'));
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByRole('combobox', { name: '来源分支' }), 'topic');
    await user.click(await button('预览改动'));
    await user.click(await button('提交已有失败证据'));
    expect(calls('inspection_prepare')).toEqual([
      {
        projectId: 'p',
        sourceBranch: 'topic',
        baseBranch: 'main',
        idempotencyKey: expect.any(String),
        wizard: { expectedRevision: 2, preparationDigest: digest },
      },
    ]);
    const target = screen.getByRole('textbox', { name: '修复目标' });
    expect(target).toHaveAttribute('readonly');
    expect(target).toHaveValue(original.goal.trim());
    await user.type(screen.getByRole('textbox', { name: '原始失败说明' }), 'wrong sum');
    await user.type(screen.getByRole('textbox', { name: '验收条件' }), 'returns 3');
    fireEvent.click(await button('保存修复草稿'));
    await waitFor(() =>
      expect(readConsolePage()).toMatchObject({
        kind: 'draft',
        taskId: 't1',
        repair: { sourceInspectionId: prepared.inspectionId },
      }),
    );
    expect(calls('inspection_repair_draft')).toEqual([
      {
        projectId: 'p',
        sourceInspectionId: prepared.inspectionId,
        version: 1,
        snapshotDigest: prepared.snapshotDigest,
        reportVersion: null,
        inputId: 'first-input',
        goal: 'Fix addition',
        failure: 'wrong sum',
        acceptance: ['returns 3'],
        additionalPaths: [],
        wizard: { expectedRevision: 3, preparationDigest: digest },
      },
    ]);
    expect(executions(service)).toEqual([]);
  });
  it('refuses an inspection from another handoff without opening the repair editor', async () => {
    const href = buildConsolePageUrl(
      { kind: 'inspect', projectId: 'p', first: true, inspectionId: 'inspection:other' },
      '',
      '/',
    );
    const { calls } = open(() => saved(original, 3, inspection), {}, href);
    await screen.findByText(/检查记录已变化/);
    expect(calls('inspection_get')).toEqual([]);
    expect(calls('inspection_repair_draft')).toEqual([]);
    expect(readConsolePage('?project=p&first=1&draft=t1')).toMatchObject({ invalidReport: true });
  });
});

const command = {
  key: 'unit',
  source: 'package_json',
  use: 'test',
  command: 'npm test',
  resolvedCommand: 'node --test',
};
const proposal = {
  id: 'proposal',
  baseVersion: 0,
  revision,
  manifestDigest: 'b'.repeat(64),
  detection: { candidates: [command] },
};
const trial = { id: 'new', item_key: 'unit', result: 'pass', stale: false, cleanup_quiescent: 1 };
const checks = {
  currentVersion: null,
  targetBranch: 'main',
  openProposal: proposal,
  proposalStale: false,
  trials: [trial],
  items: [],
};
function pendingChecks() {
  const current = saved({ intent: 'inspect', goal: '' });
  current.preparation = {
    ...current.preparation!,
    openProposalId: proposal.id,
    checkSetVersion: null,
  };
  return current;
}
const preview = {
  previewDigest: 'd'.repeat(64),
  relaxation: false,
  diff: { added: [{ ...command, required: true }], removed: [], changed: [] },
};
const afterTrialDigest = 'c'.repeat(64);
function trialSession() {
  let ran = false;
  return open(
    () => {
      const view = pendingChecks();
      if (ran) view.preparation!.digest = afterTrialDigest;
      return view;
    },
    {
      checks_get: (p) =>
        p.items
          ? preview
          : { ...checks, trials: ran ? [trial] : [{ ...trial, id: 'old', stale: true }] },
      checks_trial: () => {
        ran = true;
        return {
          projectId: 'p',
          target: { branch: 'main', revision, manifestDigest: proposal.manifestDigest },
          items: [{ ...command, id: trial.id }],
        };
      },
      checks_confirm: () => ({ version: 1, changed: true, relaxation: false }),
    },
  );
}
describe('42.7.2 explicit check setup', () => {
  it.each(['repo_unavailable', 'offline_read_unavailable'])(
    'does not load checks for %s',
    async (code) => {
      const view = pendingChecks();
      view.preparation!.requirements.push({
        kind: 'repository',
        state: 'unavailable',
        code,
        text: '暂不可读取仓库',
        requiredFor: ['inspect'],
      });
      const { calls } = open(() => view);
      await screen.findByText(/暂不可读取仓库/);
      expect(screen.queryByRole('heading', { name: '检查基线与命令' })).toBeNull();
      expect(calls('checks_get')).toEqual([]);
      expect(calls('checks_trial')).toEqual([]);
    },
  );
  it('35 keeps ambiguous branches unselected and separates the baseline from detection', async () => {
    let configured = false;
    const { calls } = open(
      () => {
        const view = pendingChecks();
        if (!configured) {
          view.preparation = {
            ...view.preparation!,
            branch: null,
            revision: null,
            openProposalId: null,
            digest: 'b'.repeat(64),
          };
        }
        return view;
      },
      {
        wizard_get: () =>
          configured
            ? existing
            : { ...existing, setup: { ...setup, branch: null, ambiguous: true } },
        checks_get: () =>
          configured ? checks : { ...checks, targetBranch: null, openProposal: null },
        target_branch_set: () => {
          configured = true;
          return { branch: 'main' };
        },
        wizard_detect: () => ({ branch: 'main', proposal }),
      },
    );
    const set = await button('确认设置检查基线');
    expect(set).toBeDisabled();
    const user = userEvent.setup();
    await user.selectOptions(screen.getByRole('combobox', { name: '检查基线分支' }), 'main');
    expect(calls('target_branch_set')).toEqual([]);
    await user.click(set);
    const detect = await button('读取检查提案');
    expect(calls('target_branch_set')).toEqual([{ projectId: 'p', branch: 'main' }]);
    expect(calls('wizard_detect')).toEqual([]);
    await user.click(detect);
    await waitFor(() =>
      expect(calls('wizard_detect')).toEqual([{ projectId: 'p', branch: 'main' }]),
    );
    expect(calls('checks_trial')).toEqual([]);
  });
  it('35-trial waits for the exact trial, returns focus on cancel and confirms a fresh preview once', async () => {
    const { calls, service } = trialSession();
    const user = userEvent.setup();
    const box = await screen.findByRole('checkbox', { name: /node --test/ });
    expect(box).not.toBeChecked();
    box.focus();
    await user.keyboard(' ');
    const review = await button('核对试跑结果');
    expect(review).toBeDisabled();
    expect(calls('checks_trial')).toEqual([]);
    const run = await button('确认并试跑所选命令');
    fireEvent.click(run);
    fireEvent.click(run);
    await waitFor(() => expect(review).toBeEnabled());
    expect(calls('checks_trial')).toEqual([
      {
        projectId: 'p',
        wizard: { expectedRevision: 1, preparationDigest: digest, proposalId: proposal.id },
        items: [{ key: 'unit', command: 'node --test' }],
      },
    ]);
    expect(calls('checks_confirm')).toEqual([]);
    await user.click(review);
    const modal = await screen.findByRole('dialog', { name: '确认纳入这些检查？' });
    expect(calls('checks_get').filter((p) => p.items)).toEqual([
      { projectId: 'p', baseVersion: 0, items: [{ key: 'unit', required: true }] },
    ]);
    expect(within(modal).getByText('node --test')).toBeVisible();
    await user.click(within(modal).getByRole('button', { name: '返回核对' }));
    await waitFor(() => expect(review).toHaveFocus());
    expect(calls('checks_confirm')).toEqual([]);
    await user.keyboard('{Enter}');
    const approve = await button('确认检查并继续');
    fireEvent.click(approve);
    fireEvent.click(approve);
    await waitFor(() =>
      expect(calls('checks_confirm')).toEqual([
        {
          projectId: 'p',
          baseVersion: 0,
          items: [{ key: 'unit', required: true }],
          previewDigest: preview.previewDigest,
          idempotencyKey: expect.any(String),
        },
      ]),
    );
    expect(executions(service)).toEqual([]);
  });
  it('refuses a changed preparation digest without a local trial receipt', async () => {
    const { calls, service } = open(pendingChecks, {
      checks_get: (p) => (p.items ? preview : checks),
    });
    fireEvent.click(await screen.findByRole('checkbox', { name: /node --test/ }));
    const changed = pendingChecks();
    changed.preparation!.digest = afterTrialDigest;
    service.handlers.wizard_first_get = () => changed;
    fireEvent.click(await button('核对试跑结果'));
    await screen.findByText(/未确认结果/);
    expect(calls('checks_get').filter((p) => p.items)).toEqual([]);
    expect(calls('checks_confirm')).toEqual([]);
  });
  it.each(['checkpoint', 'branch', 'revision', 'version', 'proposal', 'command', 'trial ID'])(
    'refuses a new digest when the %s changed before preview',
    async (field) => {
      const { calls, service } = trialSession();
      fireEvent.click(await screen.findByRole('checkbox', { name: /node --test/ }));
      fireEvent.click(await button('确认并试跑所选命令'));
      const review = await button('核对试跑结果');
      await waitFor(() => expect(review).toBeEnabled());
      const view = pendingChecks();
      const prep = view.preparation!;
      prep.digest = afterTrialDigest;
      if (field === 'checkpoint') view.saved.checkpoint!.revision++;
      if (field === 'branch') prep.branch = 'topic';
      if (field === 'revision') prep.revision = '2'.repeat(40);
      if (field === 'version') prep.checkSetVersion = 2;
      if (field === 'proposal') prep.openProposalId = 'other';
      service.handlers.wizard_first_get = () => view;
      if (field === 'command')
        service.handlers.checks_get = () => ({
          ...checks,
          openProposal: {
            ...proposal,
            detection: { candidates: [{ ...command, resolvedCommand: 'other' }] },
          },
        });
      if (field === 'trial ID')
        service.handlers.checks_get = () => ({ ...checks, trials: [{ ...trial, id: 'other' }] });
      fireEvent.click(review);
      await screen.findByText(/未确认结果/);
      expect(calls('checks_get').filter((p) => p.items)).toEqual([]);
      expect(calls('checks_confirm')).toEqual([]);
    },
  );
  it.each(['digest', 'trial ID'])(
    'keeps the selection and refuses %s drift during confirmation',
    async (field) => {
      const { calls, service } = trialSession();
      const box = await screen.findByRole('checkbox', { name: /node --test/ });
      fireEvent.click(box);
      fireEvent.click(await button('确认并试跑所选命令'));
      const review = await button('核对试跑结果');
      await waitFor(() => expect(review).toBeEnabled());
      fireEvent.click(review);
      const approve = await button('确认检查并继续');
      // Even a return to the original pre-trial digest invalidates the open preview.
      if (field === 'digest') service.handlers.wizard_first_get = pendingChecks;
      else service.handlers.checks_get = () => ({ ...checks, trials: [{ ...trial, id: 'other' }] });
      fireEvent.click(approve);
      await screen.findByText(/未确认结果/);
      expect(box).toBeInTheDocument();
      expect(box).toBeChecked();
      expect(review).toBeDisabled();
      expect(calls('checks_confirm')).toEqual([]);
      expect(calls('checks_trial')).toHaveLength(1);
    },
  );
  it.each([{ stale: true }, { result: 'interrupted' }, { cleanup_quiescent: 0 }])(
    'blocks unverified evidence %j',
    async (patch) => {
      const { calls } = open(pendingChecks, {
        checks_get: () => ({ ...checks, trials: [{ ...trial, ...patch }] }),
      });
      fireEvent.click(await screen.findByRole('checkbox', { name: /node --test/ }));
      expect(await button('核对试跑结果')).toBeDisabled();
      expect(calls('checks_confirm')).toEqual([]);
    },
  );
  it('rejects changed commands after selection without re-detecting or retrying', async () => {
    let changed = false;
    const { calls } = open(pendingChecks, {
      checks_get: () =>
        changed
          ? {
              ...checks,
              openProposal: {
                ...proposal,
                detection: { candidates: [{ ...command, resolvedCommand: 'other' }] },
              },
            }
          : checks,
    });
    fireEvent.click(await screen.findByRole('checkbox', { name: /node --test/ }));
    changed = true;
    fireEvent.click(await button('确认并试跑所选命令'));
    await screen.findByText(/未确认结果/);
    expect(calls('checks_trial')).toEqual([]);
    expect(calls('wizard_detect')).toEqual([]);
  });
  it('refuses a preview without a digest instead of using the proposal digest', async () => {
    const { calls } = open(pendingChecks, {
      checks_get: (p) => (p.items ? { ...preview, previewDigest: undefined } : checks),
    });
    fireEvent.click(await screen.findByRole('checkbox', { name: /node --test/ }));
    fireEvent.click(await button('核对试跑结果'));
    await screen.findByText(/未确认结果/);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls('checks_confirm')).toEqual([]);
  });
});
