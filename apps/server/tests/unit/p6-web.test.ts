// Covers Task 29.11 Web console example tests:
// 1. Five shell regions switch in-page without opening new windows (R13.8)
// 2. actionButton 3-state & 30s write timeout (R13.6, R13.10)
// 3. HTTP 410 cursor expiry & resync (R13.9)
// 4. Start buttons gated by startAvailability with reasons & settings links (R8.5, R20.36)
// 5. Report deviation auto-expand (R13.8 / report L1)
// 6. Cancel-revision disabled & rejected in stop window (R19.18)
// 7. Recent repo scan & folder picker restricted to Command_Center cookie session (R24.21)
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../src/store/store.js';
import { Core } from '../../src/core/core.js';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import type { RunDriver } from '../../src/agents/types.js';
import { App } from '../../src/server/app.js';
import { serve } from '../../src/server/server.js';
import { provision } from '../../src/server/auth.js';
import { RecentSessions } from '../../src/projects/recent-sessions.js';
import type { Principal, Project } from '../../src/server/types.js';
import type { Task } from '../../src/domain/types.js';

class InertDriver extends FakeDriver implements RunDriver {
  job() {
    return undefined;
  }
}

function createFixture(t: test.TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'p6-web-')));
  const repo = join(dir, 'repo');
  const fakeHome = join(dir, 'home');
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(fakeHome, 'Code', 'sample-repo'), { recursive: true });
  const git = (args: string[], cwd = repo) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  for (const r of [repo, join(fakeHome, 'Code', 'sample-repo')]) {
    git(['init', '-b', 'main'], r);
    writeFileSync(join(r, 'README.md'), 'hello\n');
    git(['add', 'README.md'], r);
    git(
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'init'],
      r,
    );
  }
  const store = new Store(join(dir, 'control.sqlite'));
  const proj: Project = {
    id: 'p1',
    name: 'Demo',
    repo,
    workflow: {
      developer: 'author',
      reviewers: ['reviewer'],
      humanRequired: false,
      checks: [{ id: 'noop', argv: ['/usr/bin/true'], timeoutMs: 1000 }],
    },
  };
  store.tx(() => {
    store.put('projects', proj.id, proj);
    store.sql(
      "UPDATE projects SET repo_path=?, lifecycle='active', target_branch='main' WHERE id=?",
      repo,
      proj.id,
    );
  });
  provision(dir, [
    { id: 'owner', role: 'owner', projects: ['*'] },
    { id: 'mcp-user', role: 'owner', projects: ['p1'], channelClass: 'mcp' },
  ]);
  const principals = JSON.parse(readFileSync(join(dir, 'auth.json'), 'utf8')) as Principal[];
  const owner = principals.find((p) => p.id === 'owner')!;
  const mcpUser = principals.find((p) => p.id === 'mcp-user')!;
  const ownerToken = readFileSync(join(dir, 'tokens/owner.token'), 'utf8').trim();
  const seedDriver = new InertDriver(join(dir, 'seed-fake.sqlite'));
  new Core(store, seedDriver).policy('p1', 'test', [repo], ['launch', 'deliver']);
  seedDriver.close();
  const app = new App(store, dir, () => new InertDriver(join(dir, 'fake.sqlite')), {
    recentSessions: new RecentSessions(fakeHome),
  });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, repo, store, app, owner, mcpUser, ownerToken };
}

test('p6-web (29.11): top-level pages and home navigation switch in-page without opening new windows', () => {
  const sidebar = readFileSync('apps/web/src/components/Sidebar.tsx', 'utf8');
  const header = readFileSync('apps/web/src/components/Header.tsx', 'utf8');
  const consoleSrc = readFileSync('apps/web/src/Console.tsx', 'utf8');
  const routing = readFileSync('apps/web/src/hooks/useConsolePage.ts', 'utf8');

  for (const label of ['今天', '合并队列', '全部任务', 'Agent 舰队', '设置']) {
    assert.ok(sidebar.includes(label));
  }
  assert.match(header, /onBell/);
  assert.match(routing, /popstate/);
  assert.match(consoleSrc, /SettingsView/);
  assert.match(consoleSrc, /AgentFleet/);
  assert.match(consoleSrc, /AllTasksView/);

  // In-page navigation only: never open new browser windows/tabs for shell regions
  for (const src of [sidebar, header, consoleSrc, routing]) {
    assert.doesNotMatch(src, /window\.open\s*\(/);
    assert.doesNotMatch(src, /target=['"]_blank['"]/);
  }
});

test('p6-web (29.11): actionButton enforces 3-state transitions and 30s timeout', () => {
  const useAction = readFileSync('apps/web/src/hooks/useAction.ts', 'utf8');
  const actionBtn = readFileSync('apps/web/src/components/ActionButton.tsx', 'utf8');

  assert.match(useAction, /export const ACTION_TIMEOUT_MS\s*=\s*30_000/);
  assert.match(useAction, /'idle'\s*\|\s*'pending'\s*\|\s*'ok'\s*\|\s*'failed'/);
  assert.match(useAction, /timedOut/);
  assert.match(actionBtn, /disabled=\{disabled \|\| state === 'pending' \|\| !!unavailable\}/);
  assert.match(actionBtn, /timedOut/);
});

test('p6-web (29.11): SSE /events returns HTTP 410 with latest cursor when cursor is expired, and client resyncs', async (t) => {
  const { app, store, owner, ownerToken } = createFixture(t);
  const host = await serve(app, 0);
  t.after(() => host.close());

  // Emit events and advance feed_floor past cursor 1 to simulate retention expiry
  store.tx(() => {
    app.emit('p1', 'fixture.e1', { n: 1 });
    app.emit('p1', 'fixture.e2', { n: 2 });
    store.put('service_meta', 'feed_floor', { cursor: 2 });
  });

  // Exchange one-time link to obtain a Command Center cookie session
  const link = host.createOpenLink(owner).url;
  const openRes = await fetch(link, { redirect: 'manual' });
  const cookie = openRes.headers.get('set-cookie')?.split(';')[0] ?? '';
  assert.ok(cookie.includes('baton_session='), 'expected session cookie');

  // Stale cursor (1 < floor 2) triggers HTTP 410 with cursor_expired and current cursor
  const res = await fetch(`${host.url}/events?project=p1&after=1`, {
    headers: { Cookie: cookie },
  });
  assert.equal(res.status, 410);
  const body = (await res.json()) as { code?: string; cursor?: number };
  assert.equal(body.code, 'cursor_expired');
  assert.equal(typeof body.cursor, 'number');
  assert.ok((body.cursor ?? 0) >= 2);

  // Verify the web SSE hook handles HTTP 410 by resyncing with the returned cursor
  const hook = readFileSync('apps/web/src/hooks/useTodayEvents.ts', 'utf8');
  assert.match(hook, /status === 410/);
  assert.ok(ownerToken.length > 0);
});

test('p6-web (29.11): draft_get startAvailability disables start with structured reasons and links', (t) => {
  const { app, owner, repo } = createFixture(t);
  const created = app.dispatch(
    owner,
    'tasks_submit',
    {
      projectId: 'p1',
      inputId: 'draft-gate-1',
      goal: '测试启动门禁',
      scope: 'src/a.ts',
      acceptance: ['测试通过'],
      start: false,
      workspace: repo,
    },
    'command_center',
  ) as Task;

  // No confirmed check set and no verified developer -> both start modes unavailable with reasons
  const draft = app.dispatch(owner, 'draft_get', { taskId: created.id }, 'command_center') as {
    startAvailability: {
      confirm: { available: boolean; reasons: { code: string; text: string; link?: string }[] };
      defaults: { available: boolean; reasons: { code: string; text: string; link?: string }[] };
    };
  };
  assert.equal(draft.startAvailability.confirm.available, false);
  assert.equal(draft.startAvailability.defaults.available, false);
  assert.ok(draft.startAvailability.confirm.reasons.length > 0);
  assert.ok(
    draft.startAvailability.confirm.reasons.some((r) => r.code && r.text && r.link),
    'expected reason with code, text, and settings link',
  );

  // Both buttons must consult the mode-specific server decision and fail closed.
  const draftView = readFileSync('apps/web/src/components/DraftView.tsx', 'utf8');
  const summary = readFileSync('apps/web/src/components/DraftSummary.tsx', 'utf8');
  assert.match(summary, /draft\.startAvailability\?\.\[mode\]\?\.available !== true/);
  assert.match(draftView, /!disableStart && draftModeAvailable\(draft, mode\)/);
  assert.match(draftView, /disabled=\{!canStart\('confirm'\)\}/);
  assert.match(draftView, /disabled=\{!canStart\('defaults'\)\}/);
});

test('p6-web (29.11): task report surfaces deviations and ReportView auto-expands L1 on deviation', (t) => {
  const { app, store, owner, repo } = createFixture(t);
  const driver = new FakeDriver(join(tmpdir(), `p6-web-report-${Date.now()}.sqlite`));
  t.after(() => driver.close());
  const core = new Core(store, driver);
  core.policy('p1', 'test', [repo], ['launch', 'deliver']);
  const task = core.create({
    projectId: 'p1',
    goal: '含偏差的完成任务',
    scope: 'src/a.ts',
    acceptance: ['检查通过'],
    workspace: repo,
  });
  // Seed two implement attempts so repairRounds > 0 triggers a deviation in buildReport
  store.tx(() => {
    store.put('tasks', task.id, { ...core.task(task.id), status: 'DONE', phase: 'DONE' });
    store.put('attempts', 'att-1', {
      runId: 'att-1',
      taskId: task.id,
      phase: 'IMPLEMENT',
      status: 'failed',
      driver: 'codex',
      startedAt: Date.now() - 2000,
      finishedAt: Date.now() - 1000,
    });
    store.put('attempts', 'att-2', {
      runId: 'att-2',
      taskId: task.id,
      phase: 'IMPLEMENT',
      status: 'succeeded',
      driver: 'codex',
      startedAt: Date.now() - 900,
      finishedAt: Date.now(),
    });
  });

  const report = app.dispatch(owner, 'task_report_get', { taskId: task.id }, 'command_center') as {
    l1: { label: string; value: string; deviation: boolean }[];
    deviations: { kind: string; label: string; detail: string }[];
  };
  assert.ok(report.deviations.length > 0, 'expected non-empty deviations');
  assert.ok(
    report.l1.some((tag) => tag.deviation === true),
    'expected at least one L1 tag marked deviation=true',
  );

  // Verify ReportView auto-expands L1 when deviations exist
  const reportView = readFileSync('apps/web/src/components/ReportView.tsx', 'utf8');
  assert.match(reportView, /report\.deviations\.length > 0/);
  assert.match(reportView, /data-deviation=/);
});

test('p6-web (29.11): contract_revision_cancel is rejected with 409 during stop window', (t) => {
  const { app, store, owner, repo } = createFixture(t);
  const driver = new FakeDriver(join(tmpdir(), `p6-web-rev-${Date.now()}.sqlite`));
  t.after(() => driver.close());
  const core = new Core(store, driver);
  core.policy('p1', 'test', [repo], ['launch', 'deliver']);
  const task = core.create({
    projectId: 'p1',
    goal: '停止窗口取消修改测试',
    scope: 'src/a.ts',
    acceptance: ['检查通过'],
    workspace: repo,
  });
  store.tx(() => {
    store.put('tasks', task.id, {
      ...core.task(task.id),
      status: 'RUNNING',
      phase: 'IMPLEMENT',
      activeRun: 'run-live-1',
    });
  });

  const created = app.dispatch(
    owner,
    'contract_revision_create',
    { taskId: task.id, diff: { goal: '更新后的目标' } },
    'command_center',
  ) as { id: string };

  const revDetails = app.dispatch(
    owner,
    'contract_revision_get',
    { revisionId: created.id },
    'command_center',
  ) as { previewDigest: string };

  const confirmed = app.dispatch(
    owner,
    'contract_revision_confirm',
    {
      revisionId: created.id,
      previewDigest: revDetails.previewDigest,
      idempotencyKey: 'rev-confirm-1',
    },
    'command_center',
  ) as { revision?: { state: string; stopStatus: string }; state?: string; stopStatus?: string };
  const revState = confirmed.revision?.state ?? confirmed.state;
  const revStop = confirmed.revision?.stopStatus ?? confirmed.stopStatus;
  assert.equal(revState, 'applying');
  assert.equal(revStop, 'requested');

  // Inside the stop window (applying + stopStatus='requested'), cancel MUST be rejected with 409
  assert.throws(
    () =>
      app.dispatch(owner, 'contract_revision_cancel', { revisionId: created.id }, 'command_center'),
    { status: 409, code: 'revision_stop_in_progress' },
  );

  // RunningView disables cancel while revision stop is in progress
  const runningView = readFileSync('apps/web/src/components/RunningView.tsx', 'utf8');
  assert.match(runningView, /REVISION_STOP_IN_PROGRESS_MESSAGE/);
});

test('p6-web (29.11): repo scan and folder picker are restricted to Command_Center cookie sessions', async (t) => {
  const { app, owner, mcpUser, ownerToken } = createFixture(t);
  const host = await serve(app, 0);
  t.after(() => host.close());

  // Direct non-cookie channels (CLI, MCP) must be rejected
  for (const [principal, via] of [
    [owner, 'cli'],
    [mcpUser, 'mcp'],
  ] as const) {
    assert.throws(() => app.dispatch(principal, 'wizard_session_open', {}, via), { status: 403 });
    assert.throws(() => app.dispatch(principal, 'repo_pick_folder', {}, via), { status: 403 });
    assert.throws(
      () => app.dispatch(principal, 'repo_scan_recent', { wizardSessionId: 'ws-1' }, via),
      { status: 403 },
    );
  }

  // Bearer token over HTTP (no Command_Center cookie session) must be rejected
  const bearerRes = await fetch(`${host.url}/api`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ownerToken}`,
    },
    body: JSON.stringify({ method: 'wizard_session_open', params: {} }),
  });
  assert.equal(bearerRes.status, 403);

  // Real Command Center cookie session succeeds and isolates wizardSessionId per cookie session
  const open1 = await fetch(host.createOpenLink(owner).url, { redirect: 'manual' });
  const cookie1 = open1.headers.get('set-cookie')?.split(';')[0] ?? '';
  const open2 = await fetch(host.createOpenLink(owner).url, { redirect: 'manual' });
  const cookie2 = open2.headers.get('set-cookie')?.split(';')[0] ?? '';

  const wsRes = await fetch(`${host.url}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie1, Origin: host.url },
    body: JSON.stringify({ method: 'wizard_session_open', params: {} }),
  });
  assert.equal(wsRes.status, 200);
  const { wizardSessionId } = (await wsRes.json()) as { wizardSessionId: string };
  assert.ok(wizardSessionId);

  const scanOwn = await fetch(`${host.url}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie1, Origin: host.url },
    body: JSON.stringify({ method: 'repo_scan_recent', params: { wizardSessionId } }),
  });
  assert.equal(scanOwn.status, 200);

  // Another cookie session cannot read session 1's scan results
  const scanOther = await fetch(`${host.url}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie2, Origin: host.url },
    body: JSON.stringify({ method: 'repo_scan_recent', params: { wizardSessionId } }),
  });
  assert.ok(scanOther.status === 403 || scanOther.status === 404);
});
