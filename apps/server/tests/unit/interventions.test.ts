// Covers design.md Property 37 (was tests/prop-37.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { setup, drain } from '../support/helpers.js';
import {
  computeTaskMetrics,
  interventionCount,
  type TaskMetrics,
} from '../../src/workflow/metrics.js';
import type { Task } from '../../src/domain/types.js';
import { scenario } from '../support/scenario.js';

type Op = 'question' | 'blocker' | 'view' | 'restart' | 'duplicate';
const KINDS = new Set(['answer', 'acceptance', 'start_defaults', 'unblock', 'contract_revision']);
const rows = (h: { store: ReturnType<typeof setup>['store'] }, taskId: string) =>
  h.store.db.prepare('SELECT kind, cause_ref FROM interventions WHERE task_id=?').all(taskId) as {
    kind: string;
    cause_ref: string;
  }[];

test('Property 37: the persisted count equals the intervention events; repeats and reads add none', () => {
  fc.assert(
    fc.property(
      fc.array(fc.constantFrom<Op>('question', 'blocker', 'view', 'restart', 'duplicate'), {
        maxLength: 12,
      }),
      (ops) => {
        const h = setup();
        try {
          const t = h.start();
          let expected = 0;
          let lastRequest: string | null = null;
          for (const [i, op] of ops.entries()) {
            if (op === 'view') {
              h.core.facts(t.id);
              h.core.task(t.id);
            } else if (op === 'restart') h.restart();
            else if (op === 'duplicate') {
              // Re-submitting an answered request is refused and does not count.
              if (lastRequest) assert.throws(() => h.core.answer(lastRequest!, 'again'));
            } else {
              h.core.ask(t.id, `${op} ${i}`, op === 'blocker' ? 'blocker' : 'question');
              drain(h.core);
              const r = h.core.facts(t.id).requests.find((x) => x.status === 'open')!;
              h.core.answer(r.id, 'yes');
              lastRequest = r.id;
              expected++;
              h.core.queue(t.id);
              h.core.launch(t.id);
              h.core.step();
            }
          }
          const recorded = rows(h, t.id);
          assert.equal(recorded.length, expected);
          assert.ok(recorded.every((r) => KINDS.has(r.kind) && r.cause_ref.startsWith('request:')));
          h.core.abort(t.id, 'end of sequence');
          const m = h.store.get<TaskMetrics>('task_metrics', t.id)!;
          assert.equal(m.status, 'FAILED');
          assert.equal(m.interventions, expected);
          assert.equal(m.interventions, interventionCount(h.store, t.id));
          // After a restart, recomputing from the facts gives the same count.
          h.restart();
          const task = h.store.get<Task>('tasks', t.id)!;
          assert.equal(
            computeTaskMetrics(h.store, task, 'FAILED', 0).interventions,
            m.interventions,
          );
        } finally {
          h.close();
        }
      },
    ),
    { numRuns: 30 },
  );
});

test('answer, unblock and acceptance are told apart; a finished task with no help counts 0', () => {
  const h = scenario('normal', { human: true });
  try {
    assert.equal(h.run().status, 'WAITING_INPUT');
    const p = h.workflow.get(h.id);
    h.workflow.approve(h.id, p.candidateId!, 'looks right');
    assert.equal(h.run().status, 'DONE');
    assert.deepEqual(
      rows(h, h.id).map((r) => r.kind),
      ['acceptance'],
    );
    const m = h.store.get<TaskMetrics>('task_metrics', h.id)!;
    assert.deepEqual(
      [m.status, m.interventions, m.repairRounds, m.reassignments],
      ['DONE', 1, 0, 0],
    );
    assert.ok(m.totalSeconds !== null && m.totalSeconds >= 0);
  } finally {
    h.close();
  }
  const q = scenario('normal', { reviewers: false });
  try {
    assert.equal(q.run().status, 'WAITING_INPUT');
    const { core, driver } = q.core();
    try {
      const r = core.facts(q.id).requests.find((x) => x.status === 'open')!;
      assert.equal(r.kind, 'blocker');
      core.answer(r.id, 'certified a reviewer');
    } finally {
      driver.close();
    }
    assert.deepEqual(
      rows(q, q.id).map((r) => r.kind),
      ['unblock'],
    );
  } finally {
    q.close();
  }
  const n = scenario('normal');
  try {
    assert.equal(n.run().status, 'DONE');
    assert.equal(n.store.get<TaskMetrics>('task_metrics', n.id)!.interventions, 0);
  } finally {
    n.close();
  }
});
