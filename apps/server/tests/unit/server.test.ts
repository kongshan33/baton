import { commandCenterRpc } from '../support/draft-rpc.js';
import { tickAndWait } from '../support/tick.js';
// Covers P4 (was tests/p4.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { scenario } from '../support/scenario.js';
import { configureLocalDelivery, confirmFixtureCheck } from '../support/confirmed-check.js';
import { DatabaseSync } from 'node:sqlite';
import type { Pipeline } from '../../src/domain/types.js';
import { Contexts } from '../../src/knowledge/context.js';
import { Core } from '../../src/core/core.js';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import { App } from '../../src/server/app.js';
import { Workspaces, git } from '../../src/workspace/workspace.js';
import { serve } from '../../src/server/server.js';
import { provision, Auth } from '../../src/server/auth.js';
import type { Principal, Project } from '../../src/server/types.js';
import type { Memory } from '../../src/knowledge/context.js';
function fixture() {
  const h = scenario();
  const project: Project = {
    id: 'p',
    name: 'P4 fixture',
    repo: h.workspace,
    workflow: {
      developer: 'author',
      reviewers: ['reviewer'],
      humanRequired: false,
      checks: [
        {
          id: 'adds',
          argv: ['/usr/local/bin/python3', '-B', '-c', 'from calc import add; assert add(2,3)==5'],
          timeoutMs: 3000,
        },
      ],
    },
  };
  h.store.tx(() => {
    h.store.put('projects', 'p', project);
    h.store.put('projects', 'q', { ...project, id: 'q' });
  });
  const app = new App(h.store, h.dir, h.factory);
  const owner: Principal = { id: 'owner', role: 'owner', projects: ['p', 'q'], tokenHash: '' };
  const worker: Principal = {
    id: 'worker',
    role: 'reviewer',
    projects: ['p'],
    taskIds: [h.id],
    tokenHash: '',
  };
  return {
    ...h,
    get store() {
      return h.store;
    },
    app,
    owner,
    worker,
  };
}
test('11.3 task detail exposes the frozen candidate and its excluded paths', () => {
  const h = fixture();
  const { core, driver } = h.core();
  try {
    const ws = new Workspaces(core, resolve(h.dir, 'artifacts'));
    git(h.workspace, ['config', 'core.excludesFile', '/dev/null']);
    writeFileSync(resolve(h.workspace, 'build.tsbuildinfo'), 'cache');
    const candidate = ws.freeze(h.id, true);
    const detail = h.app.dispatch(h.worker, 'tasks_get', { taskId: h.id });
    assert.equal(detail.candidates.length, 1);
    assert.equal(detail.candidates[0].id, candidate.id);
    assert.deepEqual(detail.candidates[0].excluded_generated, ['build.tsbuildinfo']);
  } finally {
    driver.close();
    h.close();
  }
});
test('P4 message attribution, conflicts, references and idempotency', () => {
  const h = fixture();
  try {
    const { app, owner: p } = h;
    const a = app.message(p, { projectId: 'p', inputId: '1', text: 'ambiguous' });
    assert.equal(a.status, 'pending');
    const d = app.dispatch(p, 'messages_route', { messageId: a.id, taskId: h.id });
    assert.equal(d.taskId, h.id);
    const b = app.message(p, { projectId: 'p', inputId: '2', text: 'quoted', reference: a.id });
    assert.equal(b.taskId, h.id);
    assert.deepEqual(
      app.message(p, { projectId: 'p', inputId: '2', text: 'quoted', reference: a.id }),
      b,
    );
    assert.throws(() => app.message(p, { projectId: 'p', inputId: '2', text: 'different' }));
    app.dispatch(p, 'context_bind', { contextId: 'tab', taskId: h.id });
    const c = app.message(p, { projectId: 'p', inputId: '3', text: 'bound', contextId: 'tab' });
    assert.equal(c.taskId, h.id);
    const t = app.submit(p, {
      projectId: 'p',
      inputId: 'other',
      goal: 'other',
      scope: 'calc.py',
      acceptance: ['adds'],
    });
    assert.equal(
      app.message(p, {
        projectId: 'p',
        inputId: '4',
        text: 'conflict',
        contextId: 'tab',
        taskId: t.id,
      }).status,
      'pending',
    );
  } finally {
    h.close();
  }
});
test('P4 terminal messages become linked drafts with a new contract', async () => {
  const h = fixture();
  try {
    assert.equal(h.run().status, 'DONE');
    const m = h.app.message(h.owner, {
      projectId: 'p',
      inputId: 'follow',
      taskId: h.id,
      text: 'next improvement',
    });
    const t = h.app.task(h.owner, m.taskId!);
    assert.equal(m.status, 'followup');
    assert.equal(t.status, 'DRAFT');
    assert.throws(
      () => h.app.dispatch(h.owner, 'tasks_start', { taskId: t.id }, 'command_center'),
      /check_set_unconfirmed/,
    );
    await confirmFixtureCheck(h.app, h.owner, 'p', 'test -f calc.py');
    assert.throws(
      () => h.app.dispatch(h.owner, 'tasks_start', { taskId: t.id }, 'command_center'),
      /define/,
    );
    commandCenterRpc(h.app, h.owner, 'tasks_define', {
      taskId: t.id,
      scope: 'calc.py',
      acceptance: ['adds', 'multiplies'],
    });
    assert.equal(
      h.store.get<{ needsDefinition: boolean }>('relations', t.id)?.needsDefinition,
      false,
    );
  } finally {
    h.close();
  }
});
test('P4 credentials constrain project, task and privileged operations', () => {
  const h = fixture();
  try {
    const w = h.worker;
    for (const [method, args] of [
      ['tasks_cancel', { taskId: h.id }],
      ['memory_change', { id: 'x', operation: 'activate' }],
      ['tasks_approve', { taskId: h.id }],
      ['tasks_list', { projectId: 'q' }],
      ['today_get', { projectId: 'q' }],
      ['tasks_get', { taskId: 'foreign' }],
      ['context_get', { taskId: h.id, role: 'coordinator' }],
      ['finish', { taskId: h.id }],
    ] as const)
      assert.throws(() => h.app.dispatch(w, method, args));
    assert(!h.app.allowedMethods(w).includes('tasks_submit'));
    // A refused request to mark the task DONE leaves an audit event naming the channel.
    const denied = h.store.db
      .prepare("SELECT doc FROM feed WHERE kind='task.done_denied'")
      .all() as { doc: string }[];
    assert.equal(denied.length, 1);
    assert.equal(JSON.parse(denied[0].doc).via, 'agent');
    assert.throws(() =>
      h.app.dispatch(w, 'memory_propose', { projectId: 'p', content: 'no source given' }),
    );
    const m = h.app.dispatch(w, 'memory_propose', {
      projectId: 'p',
      content: 'untrusted proposal',
      sourceRefs: ['task:' + h.id],
    });
    assert.equal(m.status, 'proposed');
    assert.throws(() => h.app.dispatch(w, 'memory_get', { id: m.id }));
  } finally {
    h.close();
  }
});
test('P4 today lists only active visible tasks and their open questions', () => {
  const h = fixture();
  try {
    const draft = h.app.submit(h.owner, {
      projectId: 'p',
      inputId: 'draft',
      goal: 'Draft',
      scope: 'calc.py',
      acceptance: ['adds'],
    });
    h.app.withCore('p', (c) => c.ask(draft.id, 'Which output?'));
    const read = () => h.app.dispatch(h.owner, 'today_get', { projectId: 'p' });
    assert.deepEqual(
      read().requests.map((r: { question: string }) => r.question),
      ['Which output?'],
    );
    const limited = h.app.dispatch(h.worker, 'today_get', { projectId: 'p' });
    assert.deepEqual(limited.requests, []);
    assert.deepEqual(
      limited.tasks.map((t: { id: string }) => t.id),
      [h.id],
    );
    h.app.dispatch(h.owner, 'tasks_answer', {
      taskId: draft.id,
      requestId: read().requests[0].id,
      text: 'CSV',
    });
    assert.deepEqual(read().requests, []);
    h.app.dispatch(h.owner, 'tasks_cancel', { taskId: draft.id });
    assert(!read().tasks.some((t: { id: string }) => t.id === draft.id));
  } finally {
    h.close();
  }
});
test('P4 bilingual, path and version search filters before retrieval', () => {
  const h = fixture();
  try {
    const a = h.app.memories.create(
      h.owner,
      'p',
      '取消子进程 lifecycle src/core.ts version v1.2.3',
      ['coordinator', 'developer'],
    );
    h.app.memories.create(h.owner, 'q', '取消子进程 cross-project', ['coordinator', 'developer']);
    h.app.memories.create(h.owner, 'p', '取消子进程 hidden', ['reviewer']);
    for (const q of ['取消子进程', 'lifecycle', 'src/core.ts', 'v1.2.3', 'lifecycle v1.2.3'])
      assert.deepEqual(
        h.app
          .dispatch(h.owner, 'memory_search', { taskId: h.id, query: q })
          .map((m: Memory) => m.id),
        [a.id],
      );
    assert.deepEqual(
      h.app.dispatch(h.owner, 'memory_search', { taskId: h.id, query: 'does-not-exist' }),
      [],
    );
    assert.deepEqual(
      h.app.dispatch(h.worker, 'memory_search', { taskId: h.id, query: 'lifecycle' }),
      [],
    );
  } finally {
    h.close();
  }
});
test('P4 memory correction, invalidation, deprecation and deletion purge copies', () => {
  const h = fixture();
  try {
    const a = h.app.memories.create(h.owner, 'p', 'OLD-MEMORY-SECRET', [
      'coordinator',
      'developer',
    ]);
    const snapshot = h.app.dispatch(h.owner, 'context_get', { taskId: h.id });
    assert(h.store.get('contexts', snapshot.id));
    const changed = h.app.memories.change(h.owner, a.id, 'correct', 'NEW-CONTENT');
    assert.equal(changed.job?.status, 'done');
    assert.equal(h.store.get('contexts', snapshot.id), undefined);
    assert.deepEqual(
      h.app.dispatch(h.owner, 'memory_search', { taskId: h.id, query: 'OLD-MEMORY-SECRET' }),
      [],
    );
    assert.equal(h.app.memories.get(h.owner, a.id).entry.content, 'NEW-CONTENT');
    h.app.memories.change(h.owner, a.id, 'deprecate');
    assert.deepEqual(
      h.app.dispatch(h.owner, 'memory_search', { taskId: h.id, query: 'NEW-CONTENT' }),
      [],
    );
    const path = (h.app.memories.get(h.owner, a.id).entry as Memory).source;
    h.app.memories.change(h.owner, a.id, 'delete');
    assert(!existsSync(path));
    assert.equal(h.app.memories.get(h.owner, a.id).entry.content, '');
    assert(!JSON.stringify(h.store.all('memory_jobs')).includes('NEW-CONTENT'));
  } finally {
    h.close();
  }
});
test('P4 stale files cannot bypass retrieval through memory_get', () => {
  const h = fixture();
  try {
    const a = h.app.memories.create(h.owner, 'p', 'original', ['reviewer']);
    const m = h.store.get<Memory>('knowledge', a.id)!;
    writeFileSync(m.source, 'changed');
    assert.throws(() => h.app.memories.get(h.worker, a.id), /stale/);
    assert.deepEqual(
      h.app.dispatch(h.worker, 'memory_search', { taskId: h.id, query: 'original' }),
      [],
    );
  } finally {
    h.close();
  }
});
test('P4 submit idempotency and new workspace policy do not interrupt existing task', async () => {
  const h = fixture();
  try {
    const args = {
      projectId: 'p',
      inputId: 'submit',
      goal: 'implement',
      scope: 'calc.py',
      acceptance: ['adds', 'multiplies'],
      start: true,
    };
    assert.throws(
      () => h.app.submit(h.owner, args, undefined, 'command_center'),
      /check_set_unconfirmed/,
    );
    assert.equal(h.store.all('submissions').length, 0);
    assert.equal(existsSync(resolve(h.dir, 'workspaces', 'p')), false);
    configureLocalDelivery(h.app, h.owner, 'p');
    await confirmFixtureCheck(h.app, h.owner, 'p', 'test -f calc.py');
    assert.throws(() => h.app.submit(h.owner, args, undefined, 'command_center'), {
      status: 409,
      code: 'draft_binding_required',
    });
    args.start = false;
    const t = h.app.submit(h.owner, args, undefined, 'command_center');
    const confirm = (taskId: string) =>
      commandCenterRpc(h.app, h.owner, 'tasks_draft_start', { taskId, mode: 'confirm' });
    confirm(t.id);
    assert.equal(
      h.store.db.prepare('SELECT check_set_version FROM tasks WHERE id=?').get(t.id)
        ?.check_set_version,
      1,
    );
    assert.equal(h.app.submit(h.owner, args, undefined, 'command_center').id, t.id);
    assert.throws(() =>
      h.app.submit(h.owner, { ...args, goal: 'other' }, undefined, 'command_center'),
    );
    const before = h.store.get<{ version: number }>('policies', 'p')!.version;
    confirm(h.app.submit(h.owner, { ...args, inputId: 'another' }, undefined, 'command_center').id);
    assert.equal(h.store.get<{ version: number }>('policies', 'p')!.version, before);
    for (
      let i = 0;
      i < 30 && !['DONE', 'FAILED', 'WAITING_INPUT'].includes(h.app.task(h.owner, t.id).status);
      i++
    )
      await tickAndWait(h.app);
    assert.equal(h.app.task(h.owner, t.id).status, 'DONE');
  } finally {
    h.close();
  }
});
async function child(args: string[], stdin = '') {
  return new Promise<string>((ok, fail) => {
    const p = spawn(process.execPath, args, {
      cwd: process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '',
      err = '';
    p.stdout.on('data', (x) => (out += x));
    p.stderr.on('data', (x) => (err += x));
    p.on('error', fail);
    p.on('exit', (code) => (code === 0 ? ok(out) : fail(Error(err))));
    p.stdin.end(stdin);
  });
}
test('P4 HTTP, CLI and MCP share state; authentication, SSE and background loop', async () => {
  const h = fixture();
  let host: Awaited<ReturnType<typeof serve>> | undefined;
  try {
    provision(h.dir, [
      { id: 'owner', role: 'owner', projects: ['p'] },
      { id: 'coord', role: 'coordinator', projects: ['p'] },
      { id: 'worker', role: 'reviewer', projects: ['p'], taskIds: [h.id] },
    ]);
    host = await serve(h.app);
    const url = host.url,
      tokenFile = resolve(h.dir, 'tokens/owner.token'),
      mcpTokenFile = resolve(h.dir, 'tokens/coord.token'),
      token = readFileSync(tokenFile, 'utf8').trim();
    assert.equal((await fetch(url + '/api', { method: 'POST', body: '{}' })).status, 401);
    assert.equal(
      (
        await fetch(url + '/api', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, Origin: 'http://evil.invalid' },
          body: '{}',
        })
      ).status,
      403,
    );
    const login = await fetch(url + '/login', {
      method: 'POST',
      headers: { Origin: url },
      body: JSON.stringify({ token }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    assert.equal(
      (
        await fetch(url + '/api', {
          method: 'POST',
          headers: { Cookie: cookie },
          body: JSON.stringify({ method: 'identity' }),
        })
      ).status,
      403,
    );
    assert((await (await fetch(url)).text()).includes('任务工作台'));
    for (let i = 0; i < 60 && h.app.task(h.owner, h.id).status !== 'DONE'; i++)
      await new Promise((r) => setTimeout(r, 100));
    assert.equal(h.app.task(h.owner, h.id).status, 'DONE');
    const draftParams = {
      projectId: 'p',
      inputId: 'cross-entry',
      goal: 'shared draft',
      scope: 'calc.py',
      acceptance: ['adds'],
      start: false,
    };
    const file = resolve(h.dir, 'request.json');
    writeFileSync(file, JSON.stringify(draftParams));
    const draft = JSON.parse(
      await child([
        'apps/server/build/src/cli/ui.js',
        'call',
        url,
        tokenFile,
        'tasks_submit',
        file,
      ]),
    );
    h.app.withCore('p', (c) => c.ask(draft.id, 'Confirm scope'));
    const pending = h.app
      .dispatch(h.owner, 'tasks_get', { taskId: draft.id })
      .requests.find((r: { status: string }) => r.status === 'open');
    writeFileSync(
      file,
      JSON.stringify({ taskId: draft.id, requestId: pending.id, text: 'Confirmed' }),
    );
    await child(['apps/server/build/src/cli/ui.js', 'call', url, tokenFile, 'tasks_answer', file]);
    assert.equal(
      h.app.dispatch(h.owner, 'tasks_get', { taskId: draft.id }).requests[0].status,
      'answered',
    );
    // MCP bridge refuses to start with the local user credential (Task 13.1 / design 1.2).
    await assert.rejects(
      child(['apps/server/build/src/cli/mcp.js', url, tokenFile], ''),
      /local user credential/,
    );
    const shared = await child(
      ['apps/server/build/src/cli/mcp.js', url, mcpTokenFile],
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize' },
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'tasks_get', arguments: { taskId: draft.id } },
        },
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'tasks_submit', arguments: { ...draftParams, start: true } },
        },
      ]
        .map((x) => JSON.stringify(x))
        .join('\n') + '\n',
    );
    const sharedReplies = shared
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x));
    assert.equal(JSON.parse(sharedReplies[1].result.content[0].text).task.id, draft.id);
    const mcpDraft = JSON.parse(sharedReplies[2].result.content[0].text);
    assert.equal(mcpDraft.status, 'DRAFT');
    assert.equal(mcpDraft.warnings?.[0]?.field, 'start');
    const cli = JSON.parse(
      await child(['apps/server/build/src/cli/ui.js', 'call', url, tokenFile, 'projects_list']),
    );
    assert.equal(cli[0].id, 'p');
    const rpc = await child(
      ['apps/server/build/src/cli/mcp.js', url, mcpTokenFile],
      [
        { jsonrpc: '2.0', id: 1, method: 'initialize' },
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'tasks_list', arguments: { projectId: 'p' } },
        },
      ]
        .map((x) => JSON.stringify(x))
        .join('\n') + '\n',
    );
    const replies = rpc
      .trim()
      .split('\n')
      .map((x) => JSON.parse(x));
    assert.equal(replies[0].result.protocolVersion, '2025-11-25');
    assert(replies[1].result.tools.some((x: { name: string }) => x.name === 'tasks_submit'));
    assert.ok(
      JSON.parse(replies[2].result.content[0].text).rows.some(
        (r: { taskId: string }) => r.taskId === h.id,
      ),
    );
    const events = h.app.events(h.owner, 'p');
    assert(events.length);
    assert.deepEqual(h.app.events(h.owner, 'p', events.at(-1)!.cursor), []);
    const abort = new AbortController();
    const stream = await fetch(url + '/events?projectId=p&after=0', {
      headers: { Authorization: 'Bearer ' + token },
      signal: abort.signal,
    });
    const reader = stream.body!.getReader();
    let data = '';
    while (!data.includes('id:')) {
      const v = await reader.read();
      data += new TextDecoder().decode(v.value);
    }
    abort.abort();
    assert(data.includes('data:'));
    await fetch(url + '/logout', { method: 'POST', headers: { Origin: url, Cookie: cookie } });
    assert.equal(
      (
        await fetch(url + '/api', {
          method: 'POST',
          headers: { Origin: url, Cookie: cookie },
          body: JSON.stringify({ method: 'identity' }),
        })
      ).status,
      401,
    );
    const records = JSON.parse(readFileSync(resolve(h.dir, 'auth.json'), 'utf8'));
    writeFileSync(
      resolve(h.dir, 'auth.json'),
      JSON.stringify(records.filter((x: { id: string }) => x.id !== 'owner')),
    );
    assert.throws(() => new Auth(h.dir).principal(token));
  } finally {
    await host?.close();
    h.close();
  }
});
test('P4 external tools deny role, project and undeclared names before process launch', () => {
  const h = fixture();
  try {
    h.store.tx(() =>
      h.store.put('tool_grants', 'test', {
        id: 'test',
        projectId: 'p',
        roles: ['owner'],
        command: ['/bin/false'],
        tools: ['echo'],
        timeoutMs: 1000,
      }),
    );
    for (const [p, a] of [
      [h.worker, { id: 'test', tool: 'echo', taskId: h.id }],
      [h.owner, { id: 'test', tool: 'write' }],
      [
        { ...h.owner, projects: ['q'] as string[] },
        { id: 'test', tool: 'echo' },
      ],
    ] as const)
      assert.throws(() => h.app.dispatch(p, 'external_tools_call', a), /not granted/);
  } finally {
    h.close();
  }
});
test('P4 memory edits survive service reconstruction', () => {
  const h = fixture();
  try {
    const a = h.app.memories.create(h.owner, 'p', 'persistent', ['coordinator']);
    h.app.memories.change(h.owner, a.id, 'correct', 'persisted revision');
    h.restart();
    const app = new App(h.store, h.dir, h.factory);
    assert.equal(app.memories.get(h.owner, a.id).entry.content, 'persisted revision');
    assert.equal(app.task(h.owner, h.id).id, h.id);
  } finally {
    h.close();
  }
});
test('P4 external MCP protocol executes allowed tools and bounds timeouts', () => {
  const h = fixture();
  try {
    h.store.tx(() =>
      h.store.put('tool_grants', 'echo', {
        id: 'echo',
        projectId: 'p',
        roles: ['owner'],
        command: ['/usr/local/bin/python3', resolve('apps/server/tests/fixtures/mcp-fixture.py')],
        tools: ['echo', 'slow'],
        timeoutMs: 400,
      }),
    );
    const r = h.app.dispatch(h.owner, 'external_tools_call', {
      id: 'echo',
      tool: 'echo',
      arguments: { value: 'hello' },
    });
    assert.equal(JSON.parse(r.content[0].text).value, 'hello');
    const started = Date.now();
    assert.throws(
      () => h.app.dispatch(h.owner, 'external_tools_call', { id: 'echo', tool: 'slow' }),
      /failed/,
    );
    assert(Date.now() - started < 10000);
  } finally {
    h.close();
  }
});
test('P4 memory removal waits for stop proof and purges durable launch contexts', () => {
  const h = fixture();
  try {
    const a = h.app.memories.create(h.owner, 'p', 'WITHDRAW-ME', ['coordinator']);
    h.tick(); // Persist the baseline check before simulating the interrupted writer.
    class MemoryDriver extends FakeDriver {
      job() {
        return undefined;
      }
    }
    const make = () => new MemoryDriver(resolve(h.dir, 'memory-execution.sqlite'));
    const initial = make();
    const core = new Core(h.store, initial);
    core.launch(h.id);
    core.step();
    initial.close();
    const task = h.app.task(h.owner, h.id);
    const run = task.activeRun;
    assert(run);
    const pipeline = h.store.get<Pipeline>('pipelines', h.id)!;
    pipeline.runId = run;
    h.store.tx(() => h.store.put('pipelines', h.id, pipeline));
    const factory = () => {
      const driver = make();
      driver.stopConfirmed = false;
      return driver;
    };
    const app = new App(h.store, h.dir, factory);
    app.memories.change(h.owner, a.id, 'delete');
    assert.equal(h.store.all<{ status: string }>('memory_jobs')[0].status, 'pending');
    assert.equal(h.store.get<Memory>('knowledge', a.id)?.content, 'WITHDRAW-ME');
    const stopped = make();
    stopped.db.prepare("UPDATE runs SET status='stopped' WHERE id=?").run(run);
    stopped.close();
    app.memories.drain();
    assert.equal(h.store.all<{ status: string }>('memory_jobs')[0].status, 'done');
    assert.equal(h.app.task(h.owner, h.id).activeRun, null);
    assert.equal(h.store.get<Pipeline>('pipelines', h.id)?.runId, null);
    const request = h.app
      .dispatch(h.owner, 'tasks_get', { taskId: h.id })
      .requests.find((r: { status: string }) => r.status === 'open');
    h.app.dispatch(h.owner, 'tasks_answer', {
      taskId: h.id,
      requestId: request.id,
      text: 'Rebuild from current knowledge',
    });
    h.app.dispatch(h.owner, 'tasks_resume', { taskId: h.id });
    for (let i = 0; i < 5 && !h.app.task(h.owner, h.id).activeRun; i++) h.app.tick();
    assert(
      h.app.task(h.owner, h.id).activeRun,
      JSON.stringify({
        task: h.app.task(h.owner, h.id),
        requests: h.app.dispatch(h.owner, 'tasks_get', { taskId: h.id }).requests,
        pipeline: h.store.get('pipelines', h.id),
      }),
    );
    assert.notEqual(h.app.task(h.owner, h.id).activeRun, run);
    assert.equal(h.store.get<Memory>('knowledge', a.id)?.content, '');
    assert(!JSON.stringify(h.store.all('effects')).includes('WITHDRAW-ME'));
  } finally {
    h.close();
  }
});
test('P4 deletion removes native ledger copies while preserving imported repository files', () => {
  const h = fixture();
  try {
    h.run();
    const { core, driver } = h.core();
    let m;
    try {
      m = new Contexts(core).import(
        { projectId: 'p', taskId: h.id, role: 'coordinator' },
        h.workspace,
        'calc.py',
        { roles: ['coordinator'], kind: 'source' },
      );
    } finally {
      driver.close();
    }
    mkdirSync(resolve(h.dir, 'native'));
    const db = new DatabaseSync(resolve(h.dir, 'native/native.sqlite'));
    db.exec('CREATE TABLE jobs(id TEXT PRIMARY KEY,doc TEXT NOT NULL)');
    db.prepare('INSERT INTO jobs VALUES (?,?)').run(
      'native-copy',
      JSON.stringify({
        taskId: h.id,
        state: 'stopped',
        cleanup: { quiescent: true },
        prompt: m.content,
        answer: 'old answer',
      }),
    );
    db.close();
    h.app.memories.change(h.owner, m.id, 'delete');
    assert(existsSync(resolve(h.workspace, 'calc.py')));
    const check = new DatabaseSync(resolve(h.dir, 'native/native.sqlite'));
    const j = JSON.parse(String(check.prepare('SELECT doc FROM jobs').get()!.doc));
    check.close();
    assert.equal(j.contextWithdrawn, true);
    assert.equal(j.answer, undefined);
    assert(!j.prompt.includes('def add'));
    assert.equal(h.app.memories.get(h.owner, m.id).entry.content, '');
  } finally {
    h.close();
  }
});
test('P4 task-scoped event cursor is not starved by other tasks', () => {
  const h = fixture();
  try {
    h.store.tx(() => {
      for (let i = 0; i < 510; i++) h.app.emit('p', 'foreign', { index: i }, 'other-task');
      h.app.emit('p', 'visible', { taskId: h.id }, h.id);
    });
    const events = h.app.events(h.worker, 'p');
    assert(events.some((e) => e.kind === 'visible'));
    assert(!events.some((e) => e.kind === 'foreign'));
  } finally {
    h.close();
  }
});
