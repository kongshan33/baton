// Feature: coordinator-command-center, Property 40: 通知身份与抑制
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import {
  NOTICE_RECEIPT_TIMEOUT_MS,
  Notifier,
  computeNoticeId,
  getNotificationRules,
  setNotificationRule,
  type NotificationCategory,
  type NotificationChannel,
} from '../../src/server/notify.js';
import type { InputRequest, Task } from '../../src/domain/types.js';

function withTempStore<T>(fn: (store: Store) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'baton-prop40-'));
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    return fn(store);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function seedTask(store: Store, id = 'task-1', version = 1): Task {
  const t: Task = {
    id,
    projectId: 'proj-1',
    goal: 'Test notification',
    scope: 'src/',
    acceptance: ['works'],
    workspace: '/tmp/ws',
    status: 'WAITING_INPUT',
    phase: 'IMPLEMENT',
    version,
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
    maxMs: 60_000,
    phaseMs: 30_000,
    maxAttempts: 5,
    repairRounds: 0,
    maxRepairs: 2,
    maxUnits: null,
    units: 0,
    error: null,
    createdAt: 1000,
    statusChangedAt: 1000,
  };
  store.tx(() => store.put('tasks', t.id, t));
  return t;
}

test('Property 40: deterministic notice_id per (event, channel) across repeated triggers and retries', () => {
  fc.assert(
    fc.property(
      fc.string({ minLength: 1, maxLength: 32 }),
      fc.integer({ min: 1, max: 5 }),
      (eventId, repeats) => {
        withTempStore((store) => {
          seedTask(store);
          const notifier = new Notifier(store, () => 10_000);
          const seenIds = new Map<NotificationChannel, string>();

          for (let i = 0; i < repeats; i++) {
            const deliveries = notifier.notify({
              sourceEventId: eventId,
              eventKind: 'input.requested',
              projectId: 'proj-1',
              projectName: 'Alpha',
              taskId: 'task-1',
              summary: 'Need your input',
              taskVersion: 1,
            });
            for (const d of deliveries) {
              assert.equal(d.noticeId, computeNoticeId(eventId, d.channel));
              assert.ok(
                d.summary.startsWith('[Alpha] '),
                `summary must have project prefix: ${d.summary}`,
              );
              if (seenIds.has(d.channel)) {
                assert.equal(d.noticeId, seenIds.get(d.channel));
              } else {
                seenIds.set(d.channel, d.noticeId);
              }
            }
          }

          const rowCount = (
            store.db.prepare('SELECT count(*) AS n FROM notice_deliveries').get() as { n: number }
          ).n;
          assert.equal(rowCount, seenIds.size, 'at most one delivery row per (event, channel)');
        });
      },
    ),
    { numRuns: 50 },
  );
});

test('Property 40: stale todo or changed task version suppresses delivery before sending', () => {
  fc.assert(
    fc.property(fc.constantFrom('todo_answered', 'version_changed'), (staleMode) => {
      withTempStore((store) => {
        const t = seedTask(store, 'task-1', 2);
        const req: InputRequest = {
          id: 'req-1',
          taskId: 'task-1',
          question: 'Proceed?',
          answer: null,
          status: 'open',
          specVersion: 1,
          kind: 'question',
        };
        store.tx(() => store.put('requests', req.id, req));

        const notifier = new Notifier(store, () => 20_000);
        const [delivery] = notifier.notify({
          sourceEventId: 'ev-stale',
          eventKind: 'input.requested',
          projectId: 'proj-1',
          projectName: 'Beta',
          taskId: 'task-1',
          summary: 'Answer question',
          todoId: 'req-1',
          taskVersion: 2,
        });

        // Mutate state before delivery
        store.tx(() => {
          if (staleMode === 'todo_answered') {
            store.put('requests', req.id, { ...req, status: 'answered', answer: 'yes' });
          } else {
            store.put('tasks', t.id, { ...t, version: 3 });
          }
        });

        let senderCalled = false;
        const result = notifier.deliver(delivery.noticeId, delivery.channel, () => {
          senderCalled = true;
          return { ok: true, receipt: { proof: 'ok' } };
        });

        assert.equal(senderCalled, false, 'stale notice must not invoke channel sender');
        assert.equal(result.state, 'suppressed');
      });
    }),
    { numRuns: 20 },
  );
});

test('Property 40: needs_you always keeps in_app enabled; 30s without receipt becomes unknown', () => {
  withTempStore((store) => {
    seedTask(store);
    // Attempting to disable in_app for needs_you must fail
    assert.throws(
      () =>
        setNotificationRule(store, 'needs_you', { in_app: false, desktop: false, telegram: false }),
      /in_app/,
    );
    const rules = getNotificationRules(store);
    assert.equal(rules.needs_you.in_app, true);

    // Other categories can disable in_app freely
    for (const cat of ['completed', 'failed', 'info'] as NotificationCategory[]) {
      const updated = setNotificationRule(store, cat, {
        in_app: false,
        desktop: false,
        telegram: false,
      });
      assert.equal(updated[cat].in_app, false);
      assert.equal(updated.needs_you.in_app, true);
    }

    // 30s without receipt transitions pending -> unknown
    let clock = 100_000;
    const notifier = new Notifier(store, () => clock);
    const deliveries = notifier.notify({
      sourceEventId: 'ev-timeout',
      eventKind: 'input.requested',
      projectId: 'proj-1',
      projectName: 'Gamma',
      taskId: 'task-1',
      summary: 'Timeout test',
      taskVersion: 1,
    });
    assert.ok(deliveries.length >= 1);

    // At +29s, still pending
    clock += NOTICE_RECEIPT_TIMEOUT_MS - 1;
    assert.equal(notifier.reconcileTimeouts(clock).length, 0);

    // At +30s, marked unknown
    clock += 1;
    const timedOut = notifier.reconcileTimeouts(clock);
    assert.equal(timedOut.length, deliveries.length);
    for (const d of timedOut) {
      assert.equal(d.state, 'unknown');
    }
  });
});
