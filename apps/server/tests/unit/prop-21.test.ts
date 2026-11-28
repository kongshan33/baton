// P6 task 13.4: Property 21 — non-local high-risk requests, non-user answers, and memory_reader boundaries.
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { resolve } from 'node:path';
import { scenario } from '../support/scenario.js';
import { App } from '../../src/server/app.js';
import { provision } from '../../src/server/auth.js';
import {
  ANSWER_METHODS,
  HIGH_RISK,
  MEMORY_READER_ALLOWED,
  classify,
  identityOf,
  type HighRiskMethod,
} from '../../src/server/permissions.js';
import { decodeFeedEvent } from '../../src/server/schemas.js';
import type { Policy } from '../../src/domain/types.js';
import type { Principal, Project, Via } from '../../src/server/types.js';

function fixture() {
  const h = scenario();
  const project: Project = {
    id: 'p',
    name: 'Prop21 fixture',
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

const HIGH_RISK_METHODS = Object.keys(HIGH_RISK) as HighRiskMethod[];

/** Args that trigger high-risk classification for conditional methods (`memory_change`, `deps_scripts_set`). */
function highRiskArgs(method: HighRiskMethod, secret: string): Record<string, unknown> {
  if (method === 'memory_change') return { projectId: 'p', id: 'm1', operation: 'delete', secret };
  if (method === 'deps_scripts_set') return { projectId: 'p', allowed: true, secret };
  return { projectId: 'p', taskId: 't1', secret };
}

test('Property 21: every HIGH_RISK method is refused on non-local channels or non-user identities and audited without args', () => {
  const h = fixture();
  try {
    const principals: Principal[] = [
      {
        id: 'user.local',
        role: 'owner',
        identity: 'user',
        channelClass: 'local',
        projects: ['*'],
        tokenHash: '',
      },
      {
        id: 'coord.p',
        role: 'coordinator',
        identity: 'coordinator',
        channelClass: 'mcp',
        projects: ['p'],
        tokenHash: '',
      },
      {
        id: 'dev.p',
        role: 'developer',
        identity: 'developer',
        channelClass: 'agent',
        projects: ['p'],
        taskIds: [h.id],
        tokenHash: '',
      },
      {
        id: 'rev.p',
        role: 'reviewer',
        identity: 'reviewer',
        channelClass: 'agent',
        projects: ['p'],
        taskIds: [h.id],
        tokenHash: '',
      },
      {
        id: 'disc.p',
        role: 'coordinator',
        identity: 'discussion',
        channelClass: 'agent',
        projects: ['p'],
        taskIds: [h.id],
        tokenHash: '',
      },
      {
        id: 'reader.p',
        role: 'memory_reader',
        identity: 'memory_reader',
        channelClass: 'mcp',
        projects: ['p'],
        tokenHash: '',
      },
    ];
    const vias: Via[] = ['command_center', 'cli', 'mcp', 'agent'];

    fc.assert(
      fc.property(
        fc.constantFrom(...HIGH_RISK_METHODS),
        fc.constantFrom(...principals),
        fc.constantFrom(...vias),
        fc.string({ minLength: 12, maxLength: 32 }).map((s) => 'SECRET_' + s.replace(/\s/g, 'x')),
        (method, principal, via, secret) => {
          const args = highRiskArgs(method, secret);
          const operation = classify(method, args);
          assert.ok(operation, `${method} must classify as high-risk`);

          const allowed =
            identityOf(principal) === 'user' &&
            (operation === 'command_center_only'
              ? via === 'command_center'
              : via === 'command_center' || via === 'cli');
          if (allowed) return;

          const before = Number(
            h.store.db.prepare("SELECT count(*) n FROM feed WHERE kind='permission.denied'").get()!
              .n,
          );
          assert.throws(
            () => h.app.dispatch(principal, method, args, via),
            (err: unknown) => (err as { status?: number })?.status === 403,
          );
          const rows = h.store.db
            .prepare(
              "SELECT source, kind, doc FROM feed WHERE kind='permission.denied' ORDER BY cursor DESC LIMIT 1",
            )
            .all() as { source: string; kind: string; doc: string }[];
          const after = Number(
            h.store.db.prepare("SELECT count(*) n FROM feed WHERE kind='permission.denied'").get()!
              .n,
          );
          assert.equal(after, before + 1);
          assert.ok(!rows[0].doc.includes(secret), 'audit event must not contain argument body');
          const decoded = decodeFeedEvent(rows[0].source, rows[0].kind, rows[0].doc);
          assert.ok(decoded.ok);
          assert.equal(decoded.payload.method, method);
          assert.equal(decoded.payload.via, via);
          assert.equal(decoded.payload.identity, identityOf(principal));
          assert.equal(decoded.payload.principalId, principal.id);
          assert.equal(decoded.payload.operation, operation);
        },
      ),
      { numRuns: 200 },
    );
  } finally {
    h.close();
  }
});

test('Property 21: decision 0021 endpoints and memory_reader admin endpoints are local-only; command_center_only refuses CLI', () => {
  const h = fixture();
  try {
    const user: Principal = {
      id: 'user.local',
      role: 'owner',
      identity: 'user',
      channelClass: 'local',
      projects: ['*'],
      tokenHash: '',
    };
    for (const method of [
      'draft_developer_preference_set',
      'developer_model_recover',
      'memory_reader_issue',
      'memory_reader_revoke',
    ] as const) {
      assert.throws(
        () => h.app.dispatch(user, method, { projectId: 'p' }, 'mcp'),
        (err: unknown) => (err as { status?: number })?.status === 403,
      );
    }
    for (const method of [
      'repo_pick_folder',
      'repo_scan_recent',
      'draft_session_list',
      'draft_session_read',
      'discussion_open_terminal',
    ] as const) {
      assert.throws(
        () => h.app.dispatch(user, method, { projectId: 'p' }, 'cli'),
        (err: unknown) =>
          (err as { status?: number })?.status === 403 &&
          /channel_not_allowed/.test((err as Error).message),
      );
    }
  } finally {
    h.close();
  }
});

test('Property 21: ANSWER_METHODS refuse every non-user identity on every channel and write answer.denied', () => {
  const h = fixture();
  try {
    const nonUsers: Principal[] = [
      {
        id: 'coord.p',
        role: 'coordinator',
        identity: 'coordinator',
        channelClass: 'mcp',
        projects: ['p'],
        tokenHash: '',
      },
      {
        id: 'dev.p',
        role: 'developer',
        identity: 'developer',
        channelClass: 'agent',
        projects: ['p'],
        taskIds: [h.id],
        tokenHash: '',
      },
      {
        id: 'rev.p',
        role: 'reviewer',
        identity: 'reviewer',
        channelClass: 'agent',
        projects: ['p'],
        taskIds: [h.id],
        tokenHash: '',
      },
      {
        id: 'disc.p',
        role: 'coordinator',
        identity: 'discussion',
        channelClass: 'agent',
        projects: ['p'],
        taskIds: [h.id],
        tokenHash: '',
      },
      {
        id: 'reader.p',
        role: 'memory_reader',
        identity: 'memory_reader',
        channelClass: 'mcp',
        projects: ['p'],
        tokenHash: '',
      },
    ];
    const vias: Via[] = ['command_center', 'cli', 'mcp', 'agent'];

    fc.assert(
      fc.property(
        fc.constantFrom(...ANSWER_METHODS),
        fc.constantFrom(...nonUsers),
        fc.constantFrom(...vias),
        fc.string({ minLength: 10, maxLength: 24 }).map((s) => 'ANS_' + s.replace(/\s/g, 'x')),
        (method, principal, via, secretAnswer) => {
          const before = Number(
            h.store.db.prepare("SELECT count(*) n FROM feed WHERE kind='answer.denied'").get()!.n,
          );
          assert.throws(
            () =>
              h.app.dispatch(
                principal,
                method,
                { taskId: h.id, requestId: 'r1', text: secretAnswer },
                via,
              ),
            (err: unknown) => (err as { status?: number })?.status === 403,
          );
          const after = Number(
            h.store.db.prepare("SELECT count(*) n FROM feed WHERE kind='answer.denied'").get()!.n,
          );
          assert.equal(after, before + 1);
          const row = h.store.db
            .prepare(
              "SELECT source, kind, doc FROM feed WHERE kind='answer.denied' ORDER BY cursor DESC LIMIT 1",
            )
            .get() as { source: string; kind: string; doc: string };
          assert.ok(!row.doc.includes(secretAnswer));
          const decoded = decodeFeedEvent(row.source, row.kind, row.doc);
          assert.ok(decoded.ok);
          assert.equal(decoded.payload.method, method);
          assert.equal(decoded.payload.identity, identityOf(principal));
        },
      ),
      { numRuns: 80 },
    );
  } finally {
    h.close();
  }
});

test('memory_reader identity is strictly limited to MEMORY_READER_ALLOWED and tags proposals as external_agent/assessment', () => {
  const h = fixture();
  try {
    // provision enforces single-project binding and forbids wildcard for memory_reader.
    assert.throws(
      () =>
        provision(resolve(h.dir, 'bad1'), [
          { id: 'mr', role: 'memory_reader', projects: ['p', 'q'] },
        ]),
      /invalid principal scope/,
    );
    assert.throws(
      () =>
        provision(resolve(h.dir, 'bad2'), [{ id: 'mr', role: 'memory_reader', projects: ['*'] }]),
      /invalid principal scope/,
    );
    const reader: Principal = {
      id: 'reader.p',
      role: 'memory_reader',
      identity: 'memory_reader',
      channelClass: 'mcp',
      projects: ['p'],
      tokenHash: '',
    };
    const caps = h.app.dispatch(reader, 'capabilities', {}, 'mcp') as string[];
    assert.deepEqual(caps, [
      'memory_search',
      'memory_get',
      'decisions_search',
      'tasks_history',
      'memory_propose',
    ]);
    assert.equal(h.app.dispatch(reader, 'identity', {}, 'mcp').identity, 'memory_reader');

    const forbidden = [
      'projects_list',
      'agents_list',
      'tasks_list',
      'tasks_get',
      'tasks_submit',
      'tasks_cancel',
      'tasks_start',
      'today_get',
      'messages_send',
      'context_get',
      'memory_list',
      'memory_create',
      'external_tools_list',
      'credential_reset',
      'draft_developer_preference_set',
    ];
    for (const method of forbidden) {
      assert.ok(!(MEMORY_READER_ALLOWED as readonly string[]).includes(method));
      assert.throws(
        () => h.app.dispatch(reader, method, { projectId: 'p', taskId: h.id }, 'mcp'),
        (err: unknown) => (err as { status?: number })?.status === 403,
      );
    }

    const prop = h.app.dispatch(
      reader,
      'memory_propose',
      { projectId: 'p', content: 'External observation', sourceRefs: ['ext:session-1'] },
      'mcp',
    );
    assert.equal(prop.status, 'proposed');
    const saved = h.store.get<{ sources?: { authorRole: string; stance: string; ref: string }[] }>(
      'knowledge',
      prop.id,
    )!;
    assert.equal(saved.sources?.length, 1);
    assert.equal(saved.sources![0].authorRole, 'external_agent');
    assert.equal(saved.sources![0].stance, 'assessment');
    assert.equal(saved.sources![0].ref, 'ext:session-1');
  } finally {
    h.close();
  }
});

test('C-1/C-3: non-local tasks_submit stays DRAFT with warning and never widens workspaceRoots; App.register rejects duplicates', () => {
  const h = fixture();
  try {
    const coord: Principal = {
      id: 'coord.p',
      role: 'coordinator',
      identity: 'coordinator',
      channelClass: 'mcp',
      projects: ['p'],
      tokenHash: '',
    };
    const policyBefore = h.store.get<Policy>('policies', 'p');
    const created = h.app.dispatch(
      coord,
      'tasks_submit',
      {
        projectId: 'p',
        inputId: 'mcp-1',
        goal: 'Draft only',
        scope: 'calc.py',
        acceptance: ['adds'],
        start: true,
      },
      'mcp',
    );
    assert.equal(created.status, 'DRAFT');
    assert.equal(created.warnings?.[0]?.field, 'start');
    assert.deepEqual(h.store.get<Policy>('policies', 'p'), policyBefore);
    assert.throws(() => h.app.register('identity', () => ({})), /duplicate RPC handler/);
  } finally {
    h.close();
  }
});
