/**
 * Seeded Baton service for browser checks (screenshots, parity, end-to-end).
 *
 *   node apps/server/build/tests/fixtures/web-fixture.js [busy|empty|multi] [--port N]
 *
 * Prints one JSON line `{ url, link, token }` and serves until SIGTERM. No model is ever called:
 * tasks are created directly in the store and no pipeline exists, so the scheduler never launches.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { freshStore } from '../support/fresh-store.js';
import { freshRepo } from '../support/repo-template.js';
import { Core } from '../../src/core/core.js';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import { Registry } from '../../src/agents/registry.js';
import type { RunDriver } from '../../src/agents/types.js';
import { App } from '../../src/server/app.js';
import { RecentSessions } from '../../src/projects/recent-sessions.js';
import { serve } from '../../src/server/server.js';
import { provision } from '../../src/server/auth.js';
import type { Principal, Project } from '../../src/server/types.js';
import type { Task } from '../../src/domain/types.js';
import { git } from '../../src/workspace/workspace.js';
import { confirmFixtureCheck } from '../support/confirmed-check.js';
/** A driver that can be created and closed but never has a job; no execution can start through it. */
class InertDriver extends FakeDriver implements RunDriver {
  job() {
    return undefined;
  }
}
export type Scenario = 'busy' | 'empty' | 'multi' | 'onboarding' | 'settings';
const project = (id: string, name: string, repo: string): Project => ({
  id,
  name,
  repo,
  workflow: {
    developer: 'author',
    reviewers: ['reviewer'],
    humanRequired: false,
    // A workflow needs at least one required check; this one is never run by the fixture.
    checks: [{ id: 'noop', argv: ['/usr/bin/true'], timeoutMs: 1000 }],
  },
});
export async function startWebFixture(scenario: Scenario = 'busy', port = 0) {
  const base = resolve('work/p0/web');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(resolve(base, 'fixture-'));
  const fakeHome = resolve(dir, 'home');
  const repo =
    scenario === 'onboarding' ? resolve(fakeHome, 'Code', 'demo-repo') : resolve(dir, 'repo');
  const variant = scenario === 'settings' || scenario === 'onboarding' ? scenario : 'basic';
  freshRepo(repo, 'web-' + variant, (repo) => {
    git(repo, ['init', '-q']);
    writeFileSync(resolve(repo, 'README.md'), 'fixture\n');
    if (scenario === 'onboarding') {
      writeFileSync(resolve(repo, 'AGENTS.md'), '# Rules\nUse conventional commits.\n');
      git(repo, ['add', 'README.md', 'AGENTS.md']);
    } else if (scenario === 'settings') {
      writeFileSync(resolve(repo, 'AGENTS.md'), '# Rules\nUse conventional commits.\n');
      writeFileSync(
        resolve(repo, 'package.json'),
        JSON.stringify(
          { name: 'imported-demo', scripts: { test: 'node -e "process.exit(0)"' } },
          null,
          2,
        ) + '\n',
      );
      mkdirSync(resolve(repo, '.baton'), { recursive: true });
      writeFileSync(
        resolve(repo, '.baton/policy.json'),
        JSON.stringify(
          {
            immutableEvalPaths: ['tests/eval/**'],
            protectedPaths: ['src/core/**'],
            acceptanceTestPaths: ['tests/acceptance/**'],
            astRules: {
              blockSuppressions: true,
              blockEmptyCatch: true,
              blockSecurityDowngrade: true,
              warnMockInSrc: true,
              reportNewCapabilities: true,
            },
            requireApprovalOnNewDeps: true,
            minReviewerIndependence: 'L3',
            blindCheckRefs: [{ id: 'blind-smoke', contentHash: 'deadbeef12345678' }],
          },
          null,
          2,
        ) + '\n',
      );
      git(repo, ['add', 'README.md', 'AGENTS.md', 'package.json', '.baton/policy.json']);
    } else {
      git(repo, ['add', 'README.md']);
    }
    git(repo, [
      '-c',
      'user.name=Baton fixture',
      '-c',
      'user.email=baton@example.invalid',
      'commit',
      '-qm',
      'test: seed web fixture',
    ]);
  });
  const store = freshStore(dir);
  const projects =
    scenario === 'onboarding' || scenario === 'settings'
      ? []
      : scenario === 'multi'
        ? [project('alpha', 'Alpha 项目', repo), project('beta', 'Beta 项目', repo)]
        : [project('p', 'Libitu', repo)];
  store.tx(() => {
    for (const p of projects) store.put('projects', p.id, p);
  });
  // The project's developer and reviewer must hold verified roles for a submission to be accepted.
  // These are synthetic proofs for a fixture; no process behind them is ever started.
  const registry = new Registry(store);
  if (scenario !== 'onboarding') {
    for (const [id, kind, caps] of [
      ['author', 'codex', ['execute', 'stop', 'workspace_write', 'check']],
      ['reviewer', 'claude', ['execute', 'stop', 'readonly', 'review_contract']],
    ] as const) {
      registry.register({
        id,
        kind,
        command: ['/bin/echo'],
        version: 'fixture-1',
        environment: 'builtin',
        declared: [],
      });
      for (const cap of caps) registry.observe(id, cap, 'pass', 'web fixture synthetic proof');
    }
  }
  const driver = new FakeDriver(resolve(dir, 'fake.sqlite'));
  const core = new Core(store, driver);
  const seed = (projectId: string, goal: string, patch: Partial<Task>, question?: string): Task => {
    core.policy(projectId, 'web fixture', [repo], ['launch', 'deliver']);
    const t = core.create({
      projectId,
      goal,
      scope: 'apps/extension',
      acceptance: ['检查通过'],
      workspace: repo,
    });
    if (question) core.ask(t.id, question);
    const next = { ...core.task(t.id), ...patch };
    store.tx(() => store.put('tasks', t.id, next));
    return next;
  };
  if (scenario === 'busy') {
    seed('p', '给扩展增加字幕导出', { status: 'RUNNING', phase: 'IMPLEMENT', spentMs: 7 * 60000 });
    seed('p', '修复 YouTube 字幕语言识别', {
      status: 'RUNNING',
      phase: 'REVIEW',
      spentMs: 21 * 60000,
    });
    seed('p', '整理缓冲区桥接的错误提示', {}, '应该保留旧的错误码吗？');
    seed('p', '补充 PCM 缓冲区文档', { status: 'DRAFT', phase: 'PLAN' });
    seed('p', '升级内容脚本身份校验', { status: 'PAUSED', phase: 'VERIFY', spentMs: 3 * 60000 });
    seed('p', '启动失败的任务', {
      status: 'WAITING_INPUT',
      phase: 'IMPLEMENT',
      error: '额度已用尽',
    });
  }
  if (scenario === 'multi') {
    seed('alpha', 'Alpha：正在推进', { status: 'RUNNING', phase: 'IMPLEMENT' });
    seed('beta', 'Beta：等待处理', {}, 'Beta 有一个问题');
  }
  driver.close();
  const principals = [
    {
      id: 'owner',
      role: 'owner' as const,
      projects:
        scenario === 'onboarding' || scenario === 'settings' ? ['*'] : projects.map((p) => p.id),
    },
  ];
  provision(dir, principals);
  // Drivers can be created (task submission needs one) but nothing here ever launches an execution:
  // the registry holds no integration, so the workflow cannot start a run.
  const app = new App(
    store,
    dir,
    () => new InertDriver(resolve(dir, 'inert.sqlite')),
    scenario === 'onboarding'
      ? {
          recentSessions: new RecentSessions(fakeHome),
          discover: async () => [],
          certify: async () => {},
        }
      : {},
  );
  const token = readFileSync(resolve(dir, 'tokens/owner.token'), 'utf8').trim();
  const owner = (JSON.parse(readFileSync(resolve(dir, 'auth.json'), 'utf8')) as Principal[]).find(
    (p) => p.role === 'owner',
  )!;
  for (const p of projects) await confirmFixtureCheck(app, owner, p.id, 'test -f README.md');
  if (scenario === 'settings') {
    const added = app.dispatch(
      owner,
      'projects_add',
      { path: repo },
      'command_center',
      'fixture-settings-cookie',
    ) as { projectId: string };
    await app.dispatch(
      owner,
      'import_setup_confirm',
      {
        projectId: added.projectId,
        idempotencyKey: 'fixture-settings-setup',
      },
      'command_center',
    );
    await app.finishBackgroundWork();
    // Complete wizard steps so console opens directly to the imported project
    app.dispatch(
      owner,
      'wizard_advance',
      {
        projectId: added.projectId,
        from: 'agents',
        action: 'skip',
        idempotencyKey: 'fixture-settings-agents-skip',
      },
      'command_center',
    );
    app.dispatch(
      owner,
      'wizard_advance',
      {
        projectId: added.projectId,
        from: 'knowledge',
        action: 'advance',
        paths: [],
        idempotencyKey: 'fixture-settings-knowledge-done',
      },
      'command_center',
    );
  }
  const host = await serve(app, port);
  return {
    dir,
    app,
    store,
    host,
    token,
    /** Adds a task after the service started and announces it on the event stream. */
    seed(projectId: string, goal: string, patch: Partial<Task> = {}, question?: string) {
      const t = seed(projectId, goal, patch, question);
      app.emit(projectId, 'fixture.changed', { taskId: t.id }, t.id);
      return t;
    },
    /** A fresh single-use login link. */
    link: (redirectTo?: string) => host.createOpenLink(owner, { redirectTo }).url,
    close: async () => {
      await host.close();
      store.close();
    },
  };
}
const entry = process.argv[1]?.endsWith('web-fixture.js');
if (entry) {
  const scenario = (process.argv[2] ?? 'busy') as Scenario;
  const portArg = process.argv.indexOf('--port');
  const f = await startWebFixture(scenario, portArg > 0 ? Number(process.argv[portArg + 1]) : 0);
  writeFileSync(resolve(f.dir, 'fixture.json'), JSON.stringify({ url: f.host.url }));
  console.log(JSON.stringify({ url: f.host.url, link: f.link(), token: f.token }));
  for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => void f.close());
}
