// Covers design.md Property 49: 未应用的修订不改变任务事实 (Task 18.10, R19.3, R19.5, R19.10).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { Core } from '../../src/core/core.js';
import { Store } from '../../src/store/store.js';
import { Revisions } from '../../src/workflow/revision.js';
import type { CheckRun, Driver, Review } from '../../src/domain/types.js';

const noopDriver: Driver = {
  identity: { name: 'dev1', version: '1.0', provider: null, model: null },
  execute: () => ({ proof: 'ok' }),
  query: () => ({ status: 'not_applied' }),
  inspect: () => 'stopped',
};

function setup() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'prop-49-')));
  const store = new Store(join(root, 'control.sqlite'));
  const core = new Core(store, noopDriver);
  core.policy('p1', 'test', [root], ['launch', 'deliver']);
  const task = core.create({
    projectId: 'p1',
    goal: 'Original Goal',
    scope: 'src/a.ts',
    acceptance: ['AC one'],
    workspace: root,
  });
  core.queue(task.id);
  store.tx(() => {
    store.put('checks', 'chk-1', {
      id: 'chk-1',
      taskId: task.id,
      candidateId: 'c1',
      definitionHash: 'h',
      argv: ['npm', 'test'],
      exitCode: 0,
      passed: true,
      error: null,
      stdout: '',
      stderr: '',
      startedAt: 1,
    } satisfies CheckRun);
    store.put('reviews', 'rev-1', {
      id: 'rev-1',
      taskId: task.id,
      candidateId: 'c1',
      specVersion: 1,
      inputSeq: 0,
      policyVersion: 1,
      runId: 'run-rev-1',
      integrationId: 'r1',
      fingerprint: 'fp',
      model: null,
      sessionId: 'sess-rev-1',
      authorRunId: 'run-dev-1',
      independent: true,
      snapshotHash: 'snap-1',
      valid: true,
      error: null,
      rawHash: 'raw-1',
      output: null,
      createdAt: 1,
    } satisfies Review);
  });
  return {
    store,
    core,
    taskId: task.id,
    revisions: new Revisions(store),
    close() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('Property 49: create, update, and cancel of unapplied revisions never alter task facts, authorizations, or evidence eligibility', () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.string({ minLength: 3, maxLength: 30 }).filter((s) => s.trim().length > 0),
        { minLength: 1, maxLength: 5 },
      ),
      (goals) => {
        const env = setup();
        try {
          const taskBefore = JSON.stringify(env.core.task(env.taskId));
          const chkBefore = JSON.stringify(env.store.get('checks', 'chk-1'));
          const revEvBefore = JSON.stringify(env.store.get('reviews', 'rev-1'));
          const authCountBefore = (
            env.store.db.prepare('SELECT count(*) AS n FROM authorizations').get() as { n: number }
          ).n;

          const r = env.revisions.create({
            taskId: env.taskId,
            diff: { goal: goals[0] },
            origin: 'manual',
            createdBy: 'user-1',
            channel: 'command_center',
          });
          for (const g of goals.slice(1)) {
            env.revisions.update({ revisionId: r.id, diff: { goal: g } });
          }
          env.revisions.cancel({ revisionId: r.id });

          assert.equal(JSON.stringify(env.core.task(env.taskId)), taskBefore);
          assert.equal(JSON.stringify(env.store.get('checks', 'chk-1')), chkBefore);
          assert.equal(JSON.stringify(env.store.get('reviews', 'rev-1')), revEvBefore);
          assert.equal(
            (
              env.store.db.prepare('SELECT count(*) AS n FROM authorizations').get() as {
                n: number;
              }
            ).n,
            authCountBefore,
          );
          assert.equal(env.revisions.get(r.id).revision.state, 'cancelled');
        } finally {
          env.close();
        }
      },
    ),
    { numRuns: 25 },
  );
});
