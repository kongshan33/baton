// Covers design.md Property 48: 存在未确认执行时不应用修订 (Task 18.9, R5.4, R19.6, R19.10, R19.16, R19.17, R19.18).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { Core } from '../../src/core/core.js';
import { collectRuntimeFacts, runtimeFailures } from '../../src/core/gate.js';
import { Store } from '../../src/store/store.js';
import { interventionCount } from '../../src/store/interventions.js';
import {
  Revisions,
  RevisionError,
  applyRevision,
  unconfirmedRuns,
} from '../../src/workflow/revision.js';
import type { Driver } from '../../src/domain/types.js';

function makeDriver(state: { inspect: 'running' | 'stopped' }): Driver {
  return {
    identity: { name: 'dev1', version: '1.0', provider: null, model: null },
    execute(effect) {
      if (effect.kind === 'launch') return { sessionId: 'sess-1', proof: 'launch-ok' };
      if (effect.kind === 'cancel') {
        if (state.inspect === 'stopped') return { stopped: true, proof: 'stop-ok' };
        return { stopped: false, proof: 'still-running' };
      }
      return { proof: 'ok' };
    },
    query() {
      return { status: 'unknown' };
    },
    inspect() {
      return state.inspect;
    },
  };
}

function setup() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'prop-48-')));
  const store = new Store(join(root, 'control.sqlite'));
  let now = 10_000;
  const driverState = { inspect: 'running' as 'running' | 'stopped' };
  const driver = makeDriver(driverState);
  const revisions = new Revisions(store, () => now);
  const core = new Core(
    store,
    driver,
    () => now,
    (t, revId, path) => {
      const rev = revisions.openForTask(t.id);
      if (rev) {
        applyRevision(
          store,
          revId,
          { by: rev.confirmedBy ?? 'user-1', via: rev.confirmedVia ?? 'command_center' },
          path,
          now,
        );
      }
    },
  );
  core.policy('p1', 'test', [root], ['launch', 'deliver']);
  const task = core.create({
    projectId: 'p1',
    goal: 'Initial',
    scope: 'src/a.ts',
    acceptance: ['AC 1'],
    workspace: root,
  });
  core.queue(task.id);
  core.launch(task.id);
  core.step(); // launch -> running

  return {
    store,
    core,
    revisions,
    driverState,
    taskId: task.id,
    getNow: () => now,
    advance(ms: number) {
      now += ms;
    },
    close() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('Property 48: revision never applies while unconfirmedRuns is non-empty; cancel during stop window returns 409 without mutating anything; timeout -> late receipt -> retry applies', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1_000, max: 110_000 }),
      fc.integer({ min: 121_000, max: 200_000 }),
      (withinWindowMs, pastTimeoutMs) => {
        const env = setup();
        try {
          const rev = env.revisions.create({
            taskId: env.taskId,
            diff: { goal: 'Revised goal' },
            origin: 'manual',
            createdBy: 'user-1',
            channel: 'command_center',
          });
          const { previewDigest } = env.revisions.get(rev.id);

          // Confirm while RUNNING -> enters applying + stop_requested
          const conf = env.revisions.confirm({
            revisionId: rev.id,
            previewDigest,
            idempotencyKey: 'conf-1',
            confirmedBy: 'user-1',
            confirmedVia: 'command_center',
            requestStop: (t, reuse) => env.core.requestRevisionStop(t.id, reuse),
          });
          assert.equal(conf.revision.state, 'applying');
          assert.equal(conf.revision.stopStatus, 'requested');
          assert.ok(unconfirmedRuns(env.store, env.taskId).length > 0);

          // Gate must reject DONE while revision is applying
          const rt = collectRuntimeFacts(env.store, env.core.task(env.taskId));
          assert.ok(runtimeFailures(rt, 'before').some((f) => f.condition === 'applying_revision'));

          // Direct applyRevision MUST refuse while unconfirmedRuns is non-empty
          assert.throws(
            () =>
              env.store.tx(() =>
                applyRevision(
                  env.store,
                  rev.id,
                  { by: 'user-1', via: 'command_center' },
                  'running_stopped',
                  env.getNow(),
                ),
              ),
            (err: unknown) =>
              err instanceof RevisionError && err.code === 'unconfirmed_runs_present',
          );

          // Cancel inside stop window MUST return 409 revision_stop_in_progress with ZERO mutations
          env.advance(withinWindowMs);
          const taskSnap = JSON.stringify(env.core.task(env.taskId));
          const revSnap = JSON.stringify(env.revisions.get(rev.id).revision);
          const eventsBefore = (
            env.store.db.prepare('SELECT count(*) AS n FROM events').get() as { n: number }
          ).n;
          const interventionsBefore = interventionCount(env.store, env.taskId);

          assert.throws(
            () => env.revisions.cancel({ revisionId: rev.id }),
            (err: unknown) =>
              err instanceof RevisionError &&
              err.status === 409 &&
              err.code === 'revision_stop_in_progress',
          );

          assert.equal(JSON.stringify(env.core.task(env.taskId)), taskSnap);
          assert.equal(JSON.stringify(env.revisions.get(rev.id).revision), revSnap);
          assert.equal(
            (env.store.db.prepare('SELECT count(*) AS n FROM events').get() as { n: number }).n,
            eventsBefore,
          );
          assert.equal(interventionCount(env.store, env.taskId), interventionsBefore);

          // Advance past timeout -> checkStopTimeouts moves task to WAITING_INPUT, keeps ownership
          env.advance(pastTimeoutMs);
          const timedOut = env.revisions.checkStopTimeouts(env.getNow());
          assert.deepEqual(timedOut, [rev.id]);
          assert.equal(env.core.task(env.taskId).status, 'WAITING_INPUT');
          assert.equal(env.revisions.get(rev.id).revision.stopStatus, 'timed_out');
          assert.ok(unconfirmedRuns(env.store, env.taskId).length > 0);

          // Late stop confirmation does NOT auto-apply; marks stop_status='confirmed'
          const activeRun = env.core.task(env.taskId).activeRun!;
          env.revisions.handleLateStopConfirmed(env.taskId, activeRun, env.getNow());
          assert.equal(env.revisions.get(rev.id).revision.state, 'applying');
          assert.equal(env.revisions.get(rev.id).revision.stopStatus, 'confirmed');
          assert.equal(env.core.task(env.taskId).specVersion, 1);

          // Retry stop now sees stop_status='confirmed' & empty unconfirmedRuns -> applies immediately!
          const retried = env.revisions.retryStop({
            revisionId: rev.id,
            actor: { by: 'user-1', via: 'command_center' },
          });
          assert.equal(retried.applied, true);
          assert.equal(retried.revision.state, 'applied');
          assert.equal(retried.task.specVersion, 2);
          assert.equal(retried.task.status, 'QUEUED');
          assert.equal(unconfirmedRuns(env.store, env.taskId).length, 0);
        } finally {
          env.close();
        }
      },
    ),
    { numRuns: 15 },
  );
});
