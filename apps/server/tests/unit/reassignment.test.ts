// Covers P5 task 6 (was tests/p5-reassign.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scenario, ScriptedDriver } from '../support/scenario.js';
import { clock } from '../support/helpers.js';
import type { Attempt, Review, Task } from '../../src/domain/types.js';

type Harness = ReturnType<typeof scenario>;
const events = (h: Harness, kind: string) =>
  h.store.db.prepare('SELECT body FROM events WHERE task_id=? AND kind=?').all(h.id, kind) as {
    body: string;
  }[];
const openQuestion = (h: Harness) => {
  const { core, driver } = h.core();
  try {
    return core.facts(h.id).requests.find((r) => r.status === 'open')?.question ?? '';
  } finally {
    driver.close();
  }
};

test('a Codex quota failure is reassigned after stop confirmation and the task completes', () => {
  const h = scenario('quota-once', { extraReviewer: 'dsh' });
  try {
    assert.equal(h.run().status, 'DONE');
    const attempts = h.store.all<Attempt>('attempts');
    const failed = attempts.find((a) => a.failureKind === 'quota')!;
    assert.equal(failed.driver.name, 'author');
    assert.equal(failed.status, 'stopped');
    const [reassigned] = events(h, 'task.reassigned').map((e) => JSON.parse(e.body));
    assert.deepEqual(
      { from: reassigned.from, to: reassigned.to, kind: reassigned.failureKind },
      { from: 'author', to: 'reviewer', kind: 'quota' },
    );
    const p = h.workflow.get(h.id);
    assert.equal(p.developer, 'reviewer');
    assert.deepEqual(
      p.developerHistory!.map((x) => [x.integrationId, x.replacedBy, x.failureKind]),
      [['author', 'reviewer', 'quota']],
    );
    const task = h.store.get<Task>('tasks', h.id)!;
    assert.equal(task.reassignments, 1);
    assert.equal(task.pendingReassign, null);
    // The new executor started in a new session with the structured handoff, never the old session.
    const next = attempts.find((a) => a.driver.name === 'reviewer' && a.phase === 'IMPLEMENT')!;
    assert.ok(next && next.sessionId !== failed.sessionId);
    assert.ok(next.routing);
    const d = h.factory('reviewer') as ScriptedDriver;
    try {
      const prompt = JSON.parse(d.job(next.runId)!.prompt);
      const context = JSON.parse(prompt.context);
      assert.equal(context.handoff.header.task_id, h.id);
      assert.deepEqual(context.handoff.header.acceptanceIds, ['AC-1', 'AC-2']);
      assert.deepEqual(
        context.handoff.header.failed_attempts.map((a: { runId: string }) => a.runId),
        [failed.runId],
      );
    } finally {
      d.close();
    }
    // Claude developed after the handoff; a non-Claude integration reviewed it.
    const [review] = h.store.all<Review>('reviews');
    assert.equal(review.harness, 'dsh');
    // The quota failure did not spend the infrastructure retry budget.
    assert.equal(
      Object.values(p.infraFailures).reduce((a, b) => a + b, 0),
      0,
    );
  } finally {
    h.close();
  }
});

test('without stop confirmation within 120 s the task waits and keeps the workspace reserved', () => {
  const time = clock(Date.now());
  const h = scenario('quota-unconfirmed', { extraReviewer: 'dsh', now: time.now });
  try {
    for (let i = 0; i < 10; i++) h.tick();
    assert.equal(h.store.get<Task>('tasks', h.id)!.status, 'RECOVERING');
    time.advance(119_000);
    h.tick();
    assert.equal(h.store.get<Task>('tasks', h.id)!.status, 'RECOVERING');
    time.advance(2_000);
    h.tick();
    const t = h.store.get<Task>('tasks', h.id)!;
    assert.equal(t.status, 'WAITING_INPUT');
    const failed = h.store.all<Attempt>('attempts').find((a) => a.failureKind === 'quota')!;
    const q = openQuestion(h);
    assert.match(q, new RegExp(failed.runId));
    assert.match(q, /author/);
    assert.match(q, /not confirmed/);
    // No new attempt, the run still owns the workspace, nothing was reassigned.
    assert.equal(h.store.all<Attempt>('attempts').filter((a) => a.phase === 'IMPLEMENT').length, 1);
    assert.equal(Number(h.store.db.prepare('SELECT count(*) AS n FROM ownership').get()!.n), 1);
    assert.equal(events(h, 'task.reassigned').length, 0);
    assert.equal(t.activeRun, failed.runId);
  } finally {
    h.close();
  }
});

test('with no other qualified executor the task waits and lists every exclusion and action', () => {
  const h = scenario('quota-once', { soloDeveloper: true });
  try {
    assert.equal(h.run().status, 'WAITING_INPUT');
    const q = openQuestion(h);
    assert.match(q, /author: quota limited, failed this task/);
    assert.match(
      q,
      /reviewer: no current verified developer role \(missing: workspace_write, check\)/,
    );
    assert.match(q, /retry; wait for the quota to reset; or re-authenticate/);
    assert.equal(events(h, 'task.reassigned').length, 0);
    const t = h.store.get<Task>('tasks', h.id)!;
    assert.equal(t.pendingReassign, null);
    assert.equal(t.status, 'WAITING_INPUT');
  } finally {
    h.close();
  }
});
