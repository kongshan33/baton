// Covers design.md Property 52: 任务进入终态时作废未确认修订 (Task 18.12, R19.3, R19.12, R19.19).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { Core } from '../../src/core/core.js';
import { collectRuntimeFacts, runtimeFailures } from '../../src/core/gate.js';
import { Store } from '../../src/store/store.js';
import { Revisions, RevisionError } from '../../src/workflow/revision.js';
import type { Driver } from '../../src/domain/types.js';

const noopDriver: Driver = {
  identity: { name: 'dev1', version: '1.0', provider: null, model: null },
  execute: () => ({ stopped: true, proof: 'ok' }),
  query: () => ({ status: 'not_applied' }),
  inspect: () => 'stopped',
};

function setup() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'prop-52-')));
  const store = new Store(join(root, 'control.sqlite'));
  const core = new Core(store, noopDriver);
  core.policy('p1', 'test', [root], ['launch', 'deliver']);
  const task = core.create({
    projectId: 'p1',
    goal: 'Goal 1',
    scope: 'src/a.ts',
    acceptance: ['AC one'],
    workspace: root,
  });
  core.queue(task.id);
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

test('Property 52: pending revision does not block gate, is voided atomically on terminal transition (FAILED/CANCELLED), and rejects later confirm/edit/cancel with create_related_task', () => {
  fc.assert(
    fc.property(
      fc.constantFrom<'FAILED' | 'CANCELLED'>('FAILED', 'CANCELLED'),
      (terminalTarget) => {
        const env = setup();
        try {
          const rev = env.revisions.create({
            taskId: env.taskId,
            diff: { goal: 'Pending goal' },
            origin: 'manual',
            createdBy: 'user-1',
            channel: 'command_center',
          });
          const { previewDigest } = env.revisions.get(rev.id);

          // Pending revision does NOT produce applying_revision gate failure (R19.3)
          const rt = collectRuntimeFacts(env.store, env.core.task(env.taskId));
          assert.equal(
            runtimeFailures(rt, 'before').some((f) => f.condition === 'applying_revision'),
            false,
          );

          // Move task to terminal state
          if (terminalTarget === 'CANCELLED') {
            env.core.cancel(env.taskId);
          } else {
            env.core.abort(env.taskId, 'fatal error');
          }

          const afterRev = env.revisions.get(rev.id).revision;
          assert.equal(afterRev.state, 'voided');
          assert.equal(afterRev.voidedTerminalStatus, terminalTarget);
          assert.ok(afterRev.voidedAt != null);

          const taskAfter = env.core.task(env.taskId);
          assert.equal(taskAfter.specVersion, 1);
          assert.equal(taskAfter.goal, 'Goal 1');

          const voidedEvents = env.store.db
            .prepare("SELECT body FROM events WHERE task_id=? AND kind='contract_revision.voided'")
            .all(env.taskId) as { body: string }[];
          assert.equal(voidedEvents.length, 1);
          const body = JSON.parse(voidedEvents[0].body);
          assert.equal(body.revisionId, rev.id);
          assert.equal(body.terminalStatus, terminalTarget);

          // Subsequent confirm must fail 409 with create_related_task suggestedAction
          assert.throws(
            () =>
              env.revisions.confirm({
                revisionId: rev.id,
                previewDigest,
                idempotencyKey: 'confirm-after-void',
                confirmedBy: 'user-1',
                confirmedVia: 'command_center',
              }),
            (err: unknown) => {
              if (!(err instanceof RevisionError)) return false;
              const sa = err.details.suggestedAction as
                | { kind?: string; fromTaskId?: string }
                | undefined;
              return (
                err.status === 409 &&
                err.code === 'revision_voided' &&
                sa?.kind === 'create_related_task' &&
                sa?.fromTaskId === env.taskId
              );
            },
          );

          // Subsequent update and cancel must also return 409
          assert.throws(
            () => env.revisions.update({ revisionId: rev.id, diff: { goal: 'Another' } }),
            (err: unknown) => err instanceof RevisionError && err.status === 409,
          );
          assert.throws(
            () => env.revisions.cancel({ revisionId: rev.id }),
            (err: unknown) => err instanceof RevisionError && err.status === 409,
          );
        } finally {
          env.close();
        }
      },
    ),
    { numRuns: 20 },
  );
});
