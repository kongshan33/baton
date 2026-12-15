import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { scenario } from '../support/scenario.js';
import { Workspaces } from '../../src/workspace/workspace.js';
import { reviewFamily, pairFamilyProblem } from '../../src/domain/review-family.js';
import { measureReviewDiff } from '../../src/gate/review-size.js';
import {
  affectedCompletions,
  reassessCompletion,
  upgradeHistory,
} from '../../src/workflow/gate-upgrade.js';
import { App } from '../../src/server/app.js';
import type { Principal } from '../../src/server/types.js';
import type { Pipeline, Review, Task } from '../../src/domain/types.js';

test('family comparison uses runtime names, not provider prefix or an unknown alias', () => {
  assert.equal(reviewFamily('codex/gpt-6.2-astra[1m]'), 'gpt');
  assert.equal(reviewFamily('anthropic/deepseek-v4-pro'), 'deepseek');
  assert.equal(reviewFamily('myconfiguredmodel'), null);
  for (const [a, b] of [
    ['gpt-5', 'openai/o3'],
    ['anthropic/deepseek-v4', 'deepseek-v3'],
    ['claude-haiku-4', 'claude-opus-4'],
    ['gemini-2.5', 'google/gemini-3'],
  ])
    assert.match(pairFamilyProblem(a, b)!, /同一/);
  for (const [a, b] of [
    ['claude-opus-4', 'gemini-2.5'],
    ['gpt-5', 'qwen3'],
    ['deepseek-v4', 'grok-3'],
    ['o3', 'llama3'],
  ])
    assert.equal(pairFamilyProblem(a, b), null);
  assert.match(pairFamilyProblem(undefined, 'claude-opus-4')!, /缺少/);
});
test('frozen review budget covers exact limit, one long line and one extra line', () => {
  const h = scenario(),
    { core, driver } = h.core();
  try {
    const ws = new Workspaces(core, resolve(h.dir, 'artifacts'));
    for (const [value, status] of [
      ['a', 'PASS'],
      ['short\n'.repeat(399), 'PASS'],
      ['x'.repeat(1024), 'PASS'],
      ['x\n'.repeat(400), 'PASS'],
      ['x\n'.repeat(401), 'FAIL'],
      ['x'.repeat(65536), 'FAIL'],
      ['é'.repeat(32768), 'FAIL'],
      ['x\n'.repeat(512), 'FAIL'],
    ] as const) {
      writeFileSync(resolve(h.workspace, 'guide.md'), value);
      const c = ws.freeze(h.id, true);
      assert.equal(measureReviewDiff(h.workspace, c.base, c.tree).status, status);
    }
  } finally {
    driver.close();
    h.close();
  }
});
test('upgrade evaluates the sealed candidate, deduplicates observations and preserves original DONE evidence', () => {
  const h = scenario('normal');
  try {
    assert.equal(h.run().status, 'DONE');
    const t = h.store.get<Task>('tasks', h.id)!;
    assert.deepEqual(affectedCompletions(h.store, t.projectId), []);
    const p = h.store.get<Pipeline>('pipelines', h.id)!,
      r = h.store.get<Review>('reviews', p.reviewId!)!;
    const original = h.store.db
      .prepare("SELECT body FROM events WHERE task_id=? AND kind='task.completed'")
      .get(h.id)!;
    const seal = JSON.parse(String(original.body)).gate;
    // Separate seeded historical receipts; the actual completion from the normal workflow stays untouched.
    h.store.put('reviews', 'prior-b', {
      ...r,
      id: 'prior-b',
      integrationId: 'old-second',
      sessionId: 'prior-session',
      model: 'provider/' + r.model,
    });
    h.store.put('reviews', 'prior-c', {
      ...r,
      id: 'prior-c',
      integrationId: 'different',
      sessionId: 'prior-c-session',
      model: 'gemini-2.5',
    });
    const insert = (id: string, extra: object) =>
      h.store.sql(
        "INSERT INTO events(id,task_id,version,kind,body) VALUES(?,?,?,'task.completed',?)",
        id,
        h.id,
        t.version,
        JSON.stringify({
          gate: { ...seal, rulePackVersion: 'v0.8.4', riskTier: 'high', ...extra },
        }),
      );
    insert('prior-bad', { reviewIds: [r.id, 'prior-b'] });
    insert('prior-good', { reviewIds: [r.id, 'prior-c'] });
    insert('prior-missing', { candidateId: 'purged' });
    const snapshot = () =>
      JSON.stringify([
        h.store.db
          .prepare("SELECT id,body FROM events WHERE kind='task.completed' ORDER BY cursor")
          .all(),
        h.store.db.prepare('SELECT doc FROM gate_check_results ORDER BY rowid').all(),
        h.store.get<Task>('tasks', h.id),
      ]);
    const before = snapshot();
    assert.equal(affectedCompletions(h.store, t.projectId).length, 3);
    for (const [id, expected] of [
      ['prior-bad', 'fail'],
      ['prior-good', 'pass'],
      ['prior-missing', 'blocked'],
    ]) {
      const item = reassessCompletion(h.store, t, id, 500);
      assert.equal(item.status, expected, JSON.stringify(item.rules));
      assert.deepEqual(reassessCompletion(h.store, t, id, 800), item);
    }
    assert.equal(upgradeHistory(h.store, h.id).length, 3);
    assert.equal(snapshot(), before);
    assert.deepEqual(affectedCompletions(h.store, 'other-project'), []);
    h.store.put('projects', t.projectId, {
      id: t.projectId,
      name: 'Review fixture',
      repo: h.workspace,
      workflow: { developer: 'author', reviewers: ['reviewer'], checks: [], humanRequired: false },
    });
    const app = new App(h.store, h.dir, h.factory);
    const owner: Principal = { id: 'owner', role: 'owner', projects: [t.projectId], tokenHash: '' };
    const rpc = (method: string, args: object) =>
      app.dispatch(owner, method, args, 'command_center');
    assert.equal(rpc('gate_upgrade_list', { projectId: t.projectId }).affected.length, 3);
    assert.equal(
      rpc('gate_upgrade_reassess', { taskId: h.id, completionId: 'prior-bad' }).status,
      'fail',
    );
    assert.equal(rpc('task_report_get', { taskId: h.id }).gateReassessments.length, 3);
    assert.throws(() =>
      app.dispatch(
        { ...owner, role: 'coordinator' },
        'gate_upgrade_reassess',
        { taskId: h.id, completionId: 'prior-bad' },
        'command_center',
      ),
    );
  } finally {
    h.close();
  }
});
