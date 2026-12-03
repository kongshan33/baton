// Feature: coordinator-command-center, Property 51: 应用修订保留排队顺序键
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../../src/store/store.js';
import { Revisions } from '../../src/workflow/revision.js';
import { planSchedule } from '../../src/workflow/scheduler.js';

test('Property 51: applyRevision preserves immutable queue_key and keeps revised task ahead of later QUEUED tasks', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1000, max: 50000 }),
      fc.integer({ min: 1, max: 10000 }),
      fc.constantFrom<'QUEUED' | 'PAUSED' | 'WAITING_INPUT'>('QUEUED', 'PAUSED', 'WAITING_INPUT'),
      (qKeyA, delta, statusA) => {
        const qKeyB = qKeyA + delta;
        const dir = mkdtempSync(join(tmpdir(), 'baton-p51-'));
        const store = new Store(join(dir, 'control.sqlite'));
        try {
          store.put('projects', 'p1', { id: 'p1', name: 'P1', repo: dir, createdAt: 1 });
          store.put('tasks', 'task-A', {
            id: 'task-A',
            projectId: 'p1',
            goal: 'goal A',
            scope: 'src/a.ts',
            scopePaths: ['src/a.ts'],
            acceptance: ['AC-1'],
            acceptanceIds: ['AC-1'],
            workspace: '',
            status: statusA,
            phase: 'IMPLEMENT',
            version: 1,
            specVersion: 1,
            authorization: { version: 1, source: 'u', workspaces: [], actions: [] },
            activeRun: null,
            stopRequested: null,
            inputSeq: 0,
            spentMs: 0,
            accountedAt: 0,
            maxMs: 60000,
            phaseMs: 30000,
            maxAttempts: 3,
            repairRounds: 0,
            maxRepairs: 2,
            maxUnits: null,
            units: 0,
            error: null,
          });
          store.sql('UPDATE tasks SET queue_key=? WHERE id=?', qKeyA, 'task-A');

          const mgr = new Revisions(store);
          const created = mgr.create({
            taskId: 'task-A',
            origin: 'manual',
            diff: { goal: 'updated goal A' },
            createdBy: 'user-local',
            channel: 'command_center',
          });
          const preview = mgr.get(created.id);
          mgr.confirm({
            revisionId: created.id,
            previewDigest: preview.previewDigest,
            confirmedBy: 'user-local',
            confirmedVia: 'command_center',
            idempotencyKey: `confirm-${created.id}`,
          });

          const rowAfter = store.db
            .prepare('SELECT queue_key FROM tasks WHERE id=?')
            .get('task-A') as { queue_key: number };
          assert.equal(rowAfter.queue_key, qKeyA);

          // Direct mutation of existing queue_key must be rejected by DB trigger tasks_queue_key_once
          assert.throws(() => {
            store.sql('UPDATE tasks SET queue_key=? WHERE id=?', qKeyA + 999, 'task-A');
          });

          // With 1 free slot, revised task A (queueKey = qKeyA) is dispatched before task B (queueKey = qKeyB)
          const plan = planSchedule({
            projects: { p1: { id: 'p1', lifecycle: 'active', repoStatus: 'ok', maxParallel: 2 } },
            integrations: [
              {
                id: 'dev-1',
                kind: 'codex',
                roleVerified: true,
                quota: 'ok',
                runtimeStatus: 'idle',
                maxConcurrency: 1,
                activeRuns: 0,
                recentVerifiedSuccesses: 1,
              },
            ],
            runningTasks: [],
            queuedTasks: [
              {
                id: 'task-B',
                projectId: 'p1',
                phase: 'IMPLEMENT',
                queueKey: qKeyB,
                scopePaths: ['src/b.ts'],
                blockedReasons: [],
              },
              {
                id: 'task-A',
                projectId: 'p1',
                phase: 'IMPLEMENT',
                queueKey: rowAfter.queue_key,
                scopePaths: ['src/a.ts'],
                blockedReasons: [],
              },
            ],
          });
          assert.deepEqual(
            plan.dispatches.map((d) => d.taskId),
            ['task-A'],
          );
        } finally {
          store.close();
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 30 },
  );
});
