import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../src/store/store.js';
import { App } from '../../src/server/app.js';
import { serve } from '../../src/server/server.js';
import { ensureLocalCredential, noKeychain, readLocalCredential } from '../../src/server/access.js';
import { provision } from '../../src/server/auth.js';
import {
  NOTICE_RECEIPT_TIMEOUT_MS,
  notificationTitle,
  sanitizeNotificationBody,
  setNotificationRule,
  type NoticeDeliveryDoc,
} from '../../src/server/notify.js';
import { listProjects, selectProject } from '../../src/projects/projects.js';
import type { InputRequest, Task } from '../../src/domain/types.js';
import type { Project } from '../../src/server/types.js';

const noDriver = () => {
  throw new Error('no driver in notification tests');
};

function makeProject(id: string, name: string, repo: string): Project {
  return {
    id,
    name,
    repo,
    workflow: { developer: 'fake-dev', reviewers: ['fake-rev'], checks: [], humanRequired: false },
  };
}

function makeTask(id: string, projectId: string, status: Task['status'] = 'WAITING_INPUT'): Task {
  return {
    id,
    projectId,
    goal: 'Fix login redirect',
    scope: 'src/auth.ts',
    acceptance: ['works'],
    workspace: '/tmp/ws',
    status,
    phase: 'IMPLEMENT',
    version: 1,
    specVersion: 1,
    authorization: {
      version: 1,
      source: 'test',
      workspaces: ['/tmp/ws'],
      actions: ['launch', 'deliver'],
    },
    activeRun: null,
    stopRequested: null,
    inputSeq: 0,
    spentMs: 0,
    accountedAt: 1000,
    maxMs: 60000,
    phaseMs: 30000,
    maxAttempts: 5,
    repairRounds: 0,
    maxRepairs: 2,
    maxUnits: null,
    units: 0,
    error: null,
    createdAt: 1000,
    statusChangedAt: 1000,
  };
}

async function withServer(
  fn: (ctx: {
    dir: string;
    store: Store;
    app: App;
    url: string;
    token: string;
    mcpToken: string;
  }) => Promise<void>,
) {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p7b-'));
  const store = new Store(join(dir, 'control.sqlite'));
  provision(dir, [
    {
      id: 'user.mcp.p1',
      role: 'owner',
      projects: ['proj-1'],
      identity: 'user',
      channelClass: 'mcp',
    },
  ]);
  const mcpToken = readFileSync(join(dir, 'tokens', 'user.mcp.p1.token'), 'utf8').trim();
  ensureLocalCredential(dir, { keychain: noKeychain });
  const token = readLocalCredential(dir, { keychain: noKeychain });
  const app = new App(store, dir, noDriver, {
    keychain: noKeychain,
    gitRunner: () => ({ status: 0, stdout: 'true\n', stderr: '' }),
  });
  const srv = await serve(app, 0);
  try {
    await fn({ dir, store, app, url: srv.url, token, mcpToken });
  } finally {
    await srv.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('P7b: sanitizeNotificationBody strips secrets, diffs, and code blocks (R31.16)', () => {
  const raw = [
    'Auth failed with Bearer super_secret_token_1234567890',
    '```ts',
    'const key = "sk-1234567890abcdef";',
    '```',
    'diff --git a/src/a.ts b/src/a.ts',
    '@@ -1,2 +1,2 @@',
    '+const secret = 1;',
    'Need your decision on retry.',
  ].join('\n');
  const clean = sanitizeNotificationBody(raw);
  assert.ok(!clean.includes('super_secret_token_1234567890'), 'must redact bearer token');
  assert.ok(!clean.includes('sk-1234567890abcdef'), 'must strip code block');
  assert.ok(!clean.includes('diff --git'), 'must strip diff header');
  assert.ok(!clean.includes('@@ -1,2'), 'must strip hunk header');
  assert.ok(clean.includes('Need your decision on retry.'));
  assert.equal(notificationTitle('needs_you'), '需要你');
});

test('P7b: desktop notice streams via service SSE, accepts receipt, and preserves in_app on failure (R31.16, R31.18)', async () => {
  await withServer(async ({ store, app, url, token, mcpToken }) => {
    store.tx(() => {
      store.put('projects', 'proj-1', makeProject('proj-1', 'Alpha', '/tmp/alpha'));
      store.put('tasks', 'task-1', makeTask('task-1', 'proj-1', 'WAITING_INPUT'));
    });

    // Non-local MCP credential cannot subscribe to scope=service or post receipts
    const deniedSse = await fetch(`${url}/events?scope=service`, {
      headers: { Authorization: `Bearer ${mcpToken}` },
    });
    assert.equal(deniedSse.status, 403);

    // Dispatch a needs_you notice
    const deliveries = app.dispatchNotice({
      sourceEventId: 'ev-1',
      eventKind: 'input.requested',
      projectId: 'proj-1',
      projectName: 'Alpha',
      taskId: 'task-1',
      summary: 'Please confirm API key rotation without leaking Bearer secret_xyz_987654321',
      todoId: 'req-1',
      taskVersion: 1,
    });
    const desktop = deliveries.find((d) => d.channel === 'desktop');
    const inApp = deliveries.find((d) => d.channel === 'in_app');
    assert.ok(desktop, 'desktop delivery should be created for needs_you');
    assert.ok(inApp, 'in_app delivery should be created for needs_you');

    // Read SSE stream for scope=service and verify notice.deliver payload
    const ac = new AbortController();
    const sseRes = await fetch(`${url}/events?scope=service`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: ac.signal,
    });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let deliveredEvent: Record<string, unknown> | null = null;
    while (!deliveredEvent) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (const line of buffer.split('\n')) {
        if (line.startsWith('data:')) {
          const parsed = JSON.parse(line.slice(5)) as Record<string, unknown>;
          if (parsed.kind === 'notice.deliver') {
            deliveredEvent = parsed;
            break;
          }
        }
      }
    }
    ac.abort();
    await reader.cancel().catch(() => {});

    assert.ok(deliveredEvent, 'must receive notice.deliver over service SSE');
    assert.equal(deliveredEvent!.noticeId, desktop!.noticeId);
    assert.equal(deliveredEvent!.channel, 'desktop');
    assert.equal(deliveredEvent!.title, '需要你');
    assert.ok(String(deliveredEvent!.body).startsWith('[Alpha] '));
    assert.ok(!String(deliveredEvent!.body).includes('secret_xyz_987654321'));
    assert.equal(deliveredEvent!.projectId, 'proj-1');
    assert.equal(deliveredEvent!.itemId, 'req-1');
    assert.equal(deliveredEvent!.target, '/?project=proj-1&running=task-1');

    // Report permission_denied failure receipt -> desktop becomes failed, in_app unaffected
    const failRes = await fetch(`${url}/notices/${desktop!.noticeId}/receipt`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        channel: 'desktop',
        status: 'failed',
        error: 'notification_permission_denied',
      }),
    });
    assert.equal(failRes.status, 200);
    const failedDoc = (await failRes.json()) as NoticeDeliveryDoc;
    assert.equal(failedDoc.state, 'failed');
    assert.equal(failedDoc.error, 'notification_permission_denied');

    const inAppRow = store.db
      .prepare("SELECT state FROM notice_deliveries WHERE notice_id = ? AND channel = 'in_app'")
      .get(inApp!.noticeId) as { state: string };
    assert.equal(inAppRow.state, 'sent', 'in_app delivery must stay unaffected by desktop failure');

    // Second notice: report sent receipt -> desktop becomes sent
    const deliveries2 = app.dispatchNotice({
      sourceEventId: 'ev-2',
      eventKind: 'input.requested',
      projectId: 'proj-1',
      projectName: 'Alpha',
      taskId: 'task-1',
      summary: 'Ready for approval',
      taskVersion: 1,
    });
    const desktop2 = deliveries2.find((d) => d.channel === 'desktop')!;
    const sentRes = await fetch(`${url}/notices/${desktop2.noticeId}/receipt`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ channel: 'desktop', status: 'sent' }),
    });
    assert.equal(sentRes.status, 200);
    const sentDoc = (await sentRes.json()) as NoticeDeliveryDoc;
    assert.equal(sentDoc.state, 'sent');
    assert.ok(sentDoc.receipt);

    // Third notice: no receipt for 30s -> transitions to unknown
    const baseTime = Date.now();
    const deliveries3 = app.dispatchNotice({
      sourceEventId: 'ev-3',
      eventKind: 'input.requested',
      projectId: 'proj-1',
      projectName: 'Alpha',
      taskId: 'task-1',
      summary: 'Waiting for receipt timeout',
      taskVersion: 1,
      now: baseTime,
    });
    const desktop3 = deliveries3.find((d) => d.channel === 'desktop')!;
    const timedOut = app.notifier.reconcileTimeouts(baseTime + NOTICE_RECEIPT_TIMEOUT_MS + 100);
    assert.ok(timedOut.some((d) => d.noticeId === desktop3.noticeId && d.state === 'unknown'));
  });
});

test('P7b: clicking notification exchanges one-time link, switches project, and redirects safely (R31.17, R23.8)', async () => {
  await withServer(async ({ store, url, token }) => {
    store.tx(() => {
      store.put('projects', 'proj-1', makeProject('proj-1', 'Alpha', '/tmp/alpha'));
      store.put('projects', 'proj-2', makeProject('proj-2', 'Beta', '/tmp/beta'));
      store.put('tasks', 'task-beta', makeTask('task-beta', 'proj-2', 'WAITING_INPUT'));
      const req: InputRequest = {
        id: 'req-beta',
        taskId: 'task-beta',
        question: 'Confirm migration?',
        answer: null,
        status: 'open',
        specVersion: 1,
        kind: 'question',
      };
      store.put('requests', req.id, req);
    });

    // Initially select proj-1
    selectProject(store, 'proj-1');

    // Exchange with cross-project notification target (proj-2)
    const exRes = await fetch(`${url}/exchange`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        projectId: 'proj-2',
        itemId: 'req-beta',
        taskId: 'task-beta',
        target: '/?project=proj-2&running=task-beta',
      }),
    });
    assert.equal(exRes.status, 200);
    const { url: openUrl } = (await exRes.json()) as { url: string };
    assert.ok(openUrl.startsWith(`${url}/open?code=`));

    // Redeem link without following redirect
    const openRes = await fetch(openUrl, { redirect: 'manual' });
    assert.equal(openRes.status, 302);
    const target = new URL(openRes.headers.get('location')!, url);
    assert.deepEqual(Object.fromEntries(target.searchParams), {
      project: 'proj-2',
      running: 'task-beta',
      itemId: 'task:task-beta',
      needKind: 'question',
      needAt: '0',
      requestId: 'req-beta',
    });
    assert.equal((await fetch(openUrl, { redirect: 'manual' })).status, 401);
    assert.ok(openRes.headers.get('set-cookie')?.includes('baton_session='));

    // Verify last-selected project switched to proj-2
    const projects = listProjects(store, () => true);
    const beta = projects.find((p) => p.id === 'proj-2');
    assert.equal(beta?.lastSelected, true, 'must switch active project to proj-2 on click-through');

    // Open redirect attempt must fall back safely to '/'
    const evilRes = await fetch(`${url}/exchange`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ target: 'https://evil.example/phish' }),
    });
    assert.equal(evilRes.status, 200);
    const { url: evilOpenUrl } = (await evilRes.json()) as { url: string };
    const evilRedeem = await fetch(evilOpenUrl, { redirect: 'manual' });
    assert.equal(evilRedeem.status, 302);
    assert.equal(evilRedeem.headers.get('location'), '/');
  });
});

test('P7b: GET /menubar/status supports ETag/304 and local-only auth', async () => {
  await withServer(async ({ store, url, token, mcpToken }) => {
    store.tx(() => {
      store.put('projects', 'proj-1', makeProject('proj-1', 'Alpha', '/tmp/alpha'));
      store.put('tasks', 'task-1', makeTask('task-1', 'proj-1', 'WAITING_INPUT'));
    });

    const denied = await fetch(`${url}/menubar/status`, {
      headers: { Authorization: `Bearer ${mcpToken}` },
    });
    assert.equal(denied.status, 403);

    const first = await fetch(`${url}/menubar/status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(first.status, 200);
    const etag = first.headers.get('etag');
    assert.ok(etag);
    const body = (await first.json()) as {
      running: boolean;
      needsYou: number;
      activeRuns: number;
      draining: boolean;
    };
    assert.equal(body.running, true);
    assert.equal(body.needsYou, 1);
    assert.equal(body.activeRuns, 0);
    assert.equal(body.draining, false);

    const notModified = await fetch(`${url}/menubar/status`, {
      headers: { Authorization: `Bearer ${token}`, 'If-None-Match': etag! },
    });
    assert.equal(notModified.status, 304);
  });
});

test('42.4.2 menu and Web share one original result and revalidate again at redemption', async () => {
  await withServer(async ({ store, app, url, token, dir }) => {
    const projectId = 'proj-1',
      taskId = 'done',
      candidateId = 'candidate-1';
    const task = makeTask(taskId, projectId, 'DONE');
    store.put('projects', projectId, makeProject(projectId, 'Alpha', dir));
    store.put('tasks', taskId, task);
    store.put('candidates', candidateId, {
      id: candidateId,
      projectId,
      taskId,
      tree: 'tree',
      base: 'base',
      sha256: 'digest',
      specVersion: 1,
      inputSeq: 0,
      policyVersion: 1,
      createdAt: Date.now(),
    });
    setNotificationRule(store, 'completed', { desktop: true });
    store.sql(
      "INSERT INTO events(id,task_id,version,kind,body) VALUES(?,?,?,'task.completed',?)",
      'done-1',
      taskId,
      task.version,
      JSON.stringify({ gate: { candidateId, specVersion: 1, inputSeq: 0 } }),
    );
    const p = { id: 'fixture', role: 'owner' as const, projects: ['*'], tokenHash: '' };
    const read = (method: string, params: Record<string, unknown>) =>
      app.dispatch(p, method, params, 'command_center', 'session');
    const today = () => read('today_get', { projectId }).projection;
    const item = today().sections.acceptance.items[0];
    // Include the periodic project/retention refresh regardless of machine speed.
    app.tick();
    assert.equal(item.locator.candidateId, candidateId);
    assert.deepEqual(read('task_report_get', item.locator).decision.locator, item.locator);
    assert.equal(read('needs_you_list', {}).today.acceptance, 1);
    const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    const res = await fetch(url + '/menubar/status', { headers });
    assert.equal(((await res.json()) as { awaitingAcceptance: number }).awaitingAcceptance, 1);
    const notice = app.serviceEvents(p).find((e) => e.kind === 'notice.deliver')!;
    assert.equal(notice.target, item.path);
    async function mint() {
      const response = await fetch(url + '/exchange', {
        method: 'POST',
        headers,
        body: JSON.stringify({ projectId, taskId, itemId: candidateId, target: item.path }),
      });
      assert.equal(response.status, 200);
      return ((await response.json()) as { url: string }).url;
    }
    const good = await mint();
    assert.equal((await fetch(good, { redirect: 'manual' })).headers.get('location'), item.path);
    const late = await mint();
    const save = { key: item.view.key, action: 'save', expectedRevision: 0 };
    assert.throws(() => app.dispatch(p, 'today_view_set', save, 'cli'), { status: 403 });
    assert.equal(read('today_view_set', save).duplicate, false);
    assert.equal(read('today_view_set', save).duplicate, true);
    assert.equal(today().counts.acceptance, 0);
    assert.equal(
      app.serviceEvents(p).some((e) => e.kind === 'notice.deliver'),
      false,
    );
    assert.equal(read('needs_you_list', {}).today.acceptance, 0);
    store.sql("UPDATE projects SET target_branch='other' WHERE id=?", projectId);
    assert.throws(() => read('task_report_get', item.locator), { status: 409 });
    const redirect = (await fetch(late, { redirect: 'manual' })).headers.get('location')!;
    assert.equal(new URL(redirect, url).searchParams.get('needKind'), 'expired');
    assert.equal(new URL(redirect, url).searchParams.has('report'), false);
  });
});

test('42.4.2 a full filtered service page cannot strand the next refresh', async () => {
  await withServer(async ({ app, store }) => {
    const owner = { id: 'fixture', role: 'owner' as const, projects: ['proj-1'], tokenHash: '' };
    store.tx(() => {
      for (let i = 0; i < 500; i++)
        app.emitServiceEvent('notice.deliver', { projectId: 'private', taskId: 'task' });
      app.emitServiceEvent('service.status', { draining: true });
    });
    assert.deepEqual(
      app.serviceEvents(owner).map((e) => e.kind),
      ['service.status'],
    );
    const last = app.serviceEvents(owner)[0].cursor;
    store.put('service_meta', 'feed_floor', { cursor: last + 1 });
    assert.throws(() => app.serviceEvents(owner, last, { strictCursor: true }), { status: 410 });
  });
});
