// Task 28.7: Channel narrowing (Decision 0022) & MCP_Gateway boundary tests (R12.5, R12.7, R15.10, R15.11).
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { scenario } from '../support/scenario.js';
import { App } from '../../src/server/app.js';
import { provision } from '../../src/server/auth.js';
import { serve } from '../../src/server/server.js';
import { ApiError, type Principal, type Project } from '../../src/server/types.js';

function createChannelFixture() {
  const h = scenario();
  const project: Project = {
    id: 'p',
    name: 'Channels Fixture',
    repo: h.workspace,
    workflow: {
      developer: 'author',
      reviewers: ['reviewer'],
      humanRequired: false,
      checks: [{ id: 'noop', argv: ['/usr/bin/true'], timeoutMs: 1000 }],
    },
  };
  h.store.tx(() => h.store.put('projects', 'p', project));
  const app = new App(h.store, h.dir, h.factory);
  return { ...h, app };
}

test('Task 28.7: MCP tasks_submit{start:true} stays DRAFT without worktree and is idempotent on inputId', () => {
  const h = createChannelFixture();
  try {
    const coordMcp: Principal = {
      id: 'coord.p',
      role: 'coordinator',
      identity: 'coordinator',
      channelClass: 'mcp',
      projects: ['p'],
      tokenHash: '',
    };
    const first = h.app.dispatch(
      coordMcp,
      'tasks_submit',
      {
        projectId: 'p',
        inputId: 'mcp-1',
        goal: 'draft via mcp',
        scope: 'src/',
        acceptance: ['passes'],
        start: true,
      },
      'mcp',
    );
    assert.equal(first.status, 'DRAFT');
    assert.equal(existsSync(resolve(h.dir, 'workspaces', 'p')), false);
    assert.ok(Array.isArray(first.warnings) && first.warnings[0]?.field === 'start');

    // Repeating same inputId returns the first task without creating another.
    const second = h.app.dispatch(
      coordMcp,
      'tasks_submit',
      {
        projectId: 'p',
        inputId: 'mcp-1',
        goal: 'draft via mcp',
        scope: 'src/',
        acceptance: ['passes'],
        start: true,
      },
      'mcp',
    );
    assert.equal(second.id, first.id);
  } finally {
    h.close();
  }
});

test('Task 28.7: user.mcp and user.cli Bearer calling business high-risk endpoints get 403 and prompt Command Center, while /exchange and /stop remain open to CLI Bearer', async () => {
  const h = createChannelFixture();
  let host: Awaited<ReturnType<typeof serve>> | undefined;
  try {
    provision(h.dir, [
      { id: 'user.local', role: 'owner', projects: ['*'] },
      { id: 'coord.p', role: 'coordinator', projects: ['p'] },
    ]);
    host = await serve(h.app);
    const localToken = readFileSync(resolve(h.dir, 'tokens/user.local.token'), 'utf8').trim();
    const coordToken = readFileSync(resolve(h.dir, 'tokens/coord.p.token'), 'utf8').trim();

    const highRiskCases: Array<[string, Record<string, unknown>]> = [
      ['merge_enqueue', { projectId: 'p', taskId: h.id }],
      ['contract_revision_confirm', { projectId: 'p', taskId: h.id }],
      ['checks_confirm', { projectId: 'p', baseVersion: 0, items: [] }],
      ['tasks_draft_start', { projectId: 'p', taskId: h.id }],
      ['policy_trust', { projectId: 'p', policyHash: 'abc' }],
    ];

    for (const [method, params] of highRiskCases) {
      // CLI Bearer (via = cli) -> 403 with Command Center hint
      const cliRes: Response = await fetch(host.url + '/api', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + localToken },
        body: JSON.stringify({ method, params }),
      });
      assert.equal(cliRes.status, 403, `CLI Bearer ${method} must return 403`);
      const cliBody = (await cliRes.json()) as { error: string };
      assert.match(cliBody.error, /Command Center/);

      // MCP channel -> 403
      const mcpRes: Response = await fetch(host.url + '/api', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + coordToken,
          'X-Baton-Channel': 'mcp',
        },
        body: JSON.stringify({ method, params }),
      });
      assert.equal(mcpRes.status, 403, `MCP ${method} must return 403`);
    }

    // /exchange still works for local CLI Bearer
    const exRes = await fetch(host.url + '/exchange', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + localToken },
    });
    assert.equal(exRes.status, 200);

    // /stop still accepts local CLI Bearer (returns 202 when draining or 409 when active executions exist, never 403)
    const stopRes = await fetch(host.url + '/stop', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + localToken },
      body: JSON.stringify({ cancelRunning: true }),
    });
    assert.equal(stopRes.status, 202);
  } finally {
    await host?.close();
    h.close();
  }
});

test('Task 28.2: baton_propose_task rejects execution agents and coordinator credentials; MCP rejects multi-project scope; tasks_cancel persists without core.step()', () => {
  const h = createChannelFixture();
  try {
    const dev: Principal = {
      id: 'dev.p',
      role: 'developer',
      identity: 'developer',
      channelClass: 'agent',
      projects: ['p'],
      taskIds: [h.id],
      tokenHash: '',
    };
    const coord: Principal = {
      id: 'coord.p',
      role: 'coordinator',
      identity: 'coordinator',
      channelClass: 'mcp',
      projects: ['p'],
      tokenHash: '',
    };
    const multiMcp: Principal = {
      id: 'coord.multi',
      role: 'coordinator',
      identity: 'coordinator',
      channelClass: 'mcp',
      projects: ['p', 'p2'],
      tokenHash: '',
    };

    for (const p of [dev, coord]) {
      assert.throws(
        () =>
          h.app.dispatch(
            p,
            'baton_propose_task',
            { projectId: 'p', inputId: 'prop-1', goal: 'hack' },
            p.channelClass === 'mcp' ? 'mcp' : 'agent',
          ),
        (e: unknown) => e instanceof ApiError && e.status === 403,
      );
    }

    assert.throws(
      () => h.app.dispatch(multiMcp, 'tasks_list', { projectId: 'p' }, 'mcp'),
      (e: unknown) =>
        e instanceof ApiError && e.status === 403 && /single project/i.test(e.message),
    );

    // tasks_cancel persists cancel request on a DRAFT/non-terminal task and is idempotent on repeat
    const draft = h.app.dispatch(
      coord,
      'tasks_submit',
      {
        projectId: 'p',
        inputId: 'cancel-me',
        goal: 'cancel test',
        scope: 'src/',
        acceptance: ['ok'],
        start: false,
      },
      'mcp',
    );
    const c1 = h.app.dispatch(coord, 'tasks_cancel', { taskId: draft.id }, 'mcp');
    const c2 = h.app.dispatch(coord, 'tasks_cancel', { taskId: draft.id }, 'mcp');
    assert.equal(c1.id, draft.id);
    assert.equal(c2.id, draft.id);
  } finally {
    h.close();
  }
});

test('Web API alignment: integration_models_list matches IntegrationModelsView and draft_import without taskId creates a DRAFT and returns taskId', () => {
  const h = createChannelFixture();
  try {
    const user: Principal = {
      id: 'user.local',
      role: 'owner',
      identity: 'user',
      channelClass: 'local',
      projects: ['*'],
      tokenHash: '',
    };
    const models = h.app.dispatch(user, 'integration_models_list', {}, 'command_center') as Array<{
      integrationId: string;
      kind: string;
      version: string;
      modelFamily: string;
      certifiedDeveloper: boolean;
      quotaState: string;
      models: Array<{ id: string }>;
      customModelAllowed: boolean;
    }>;
    assert.ok(Array.isArray(models) && models.length > 0);
    for (const m of models) {
      assert.equal(typeof m.integrationId, 'string');
      assert.equal(typeof m.certifiedDeveloper, 'boolean');
      assert.equal(typeof m.quotaState, 'string');
      assert.equal(m.customModelAllowed, true);
      assert.ok(m.models.every((opt) => typeof opt.id === 'string'));
    }

    const imported = h.app.dispatch(
      user,
      'draft_import',
      { projectId: 'p', kind: 'paste', content: 'Goal: build feature X\nScope: src/x.ts' },
      'command_center',
    ) as { taskId: string };
    assert.equal(typeof imported.taskId, 'string');
    const draft = h.app.dispatch(
      user,
      'draft_get',
      { taskId: imported.taskId },
      'command_center',
    ) as { task: { id: string; status: string } };
    assert.equal(draft.task.id, imported.taskId);
    assert.equal(draft.task.status, 'DRAFT');
  } finally {
    h.close();
  }
});
