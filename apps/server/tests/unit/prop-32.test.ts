// Feature: coordinator-command-center, Property 32: 调度不变量
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../../src/store/store.js';
import {
  planSchedule,
  Scheduler,
  type SchedulerQueuedTask,
  type SchedulerSnapshot,
} from '../../src/workflow/scheduler.js';
import { overlap } from '../../src/workflow/scope.js';

const scopeArb = fc.array(
  fc.constantFrom('src/a.ts', 'src/b.ts', 'src/c.ts', 'src/sub/', 'docs/readme.md'),
  { minLength: 1, maxLength: 2 },
);

test('Property 32: Scheduler invariants — cap, no overlapping active holders, blocked tasks skipped, exact (queueKey, id) order', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 4 }),
      fc.integer({ min: 1, max: 4 }),
      fc.array(
        fc.record({
          id: fc.stringMatching(/^t-[a-z0-9]{2,4}$/),
          queueKey: fc.integer({ min: 1, max: 50 }),
          scopePaths: scopeArb,
          blocked: fc.constantFrom<'none' | 'waiting_merge' | 'predecessor_terminated'>(
            'none',
            'waiting_merge',
            'predecessor_terminated',
          ),
        }),
        { minLength: 1, maxLength: 10 },
      ),
      (maxParallel, maxConcurrency, rawTasks) => {
        // Deduplicate task ids
        const seen = new Set<string>();
        const queuedTasks: SchedulerQueuedTask[] = [];
        for (const rt of rawTasks) {
          if (seen.has(rt.id)) continue;
          seen.add(rt.id);
          queuedTasks.push({
            id: rt.id,
            projectId: 'p1',
            phase: 'IMPLEMENT',
            queueKey: rt.queueKey,
            scopePaths: rt.scopePaths,
            blockedReasons: rt.blocked === 'none' ? [] : [rt.blocked],
          });
        }

        const snapshot: SchedulerSnapshot = {
          projects: {
            p1: { id: 'p1', lifecycle: 'active', repoStatus: 'ok', maxParallel },
          },
          integrations: [
            {
              id: 'dev-1',
              kind: 'codex',
              roleVerified: true,
              quota: 'ok',
              runtimeStatus: 'idle',
              maxConcurrency,
              activeRuns: 0,
              recentVerifiedSuccesses: 5,
            },
          ],
          runningTasks: [],
          queuedTasks,
        };

        const plan = planSchedule(snapshot);

        // 1. Dispatched count <= min(free slots, maxParallel)
        assert.ok(plan.dispatches.length <= Math.min(maxConcurrency, maxParallel));

        // 2. No two dispatched tasks overlap in scope
        const dispatchedTasks = plan.dispatches.map(
          (d) => queuedTasks.find((q) => q.id === d.taskId)!,
        );
        for (let i = 0; i < dispatchedTasks.length; i++) {
          for (let j = i + 1; j < dispatchedTasks.length; j++) {
            assert.equal(
              overlap(dispatchedTasks[i].scopePaths, dispatchedTasks[j].scopePaths).overlap,
              false,
            );
          }
        }

        // 3. No task with waiting_merge or predecessor_terminated is dispatched
        for (const t of dispatchedTasks) {
          assert.equal(t.blockedReasons.length, 0);
        }

        // 4. Dispatched order is strictly ascending by (queueKey, id)
        for (let i = 1; i < dispatchedTasks.length; i++) {
          const prev = dispatchedTasks[i - 1];
          const curr = dispatchedTasks[i];
          assert.ok(
            prev.queueKey < curr.queueKey || (prev.queueKey === curr.queueKey && prev.id < curr.id),
          );
        }

        // 5. Every scope_overlap skipped task has a corresponding scopeOverlapBlocks entry
        for (const s of plan.skipped.filter((x) => x.reason === 'scope_overlap')) {
          assert.ok(plan.scopeOverlapBlocks.some((b) => b.taskId === s.taskId));
        }
      },
    ),
    { numRuns: 100 },
  );
});

test('Property 32 (persistence): blocked_by and queue_key survive service restart unchanged', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-sched-'));
  const dbPath = join(dir, 'control.sqlite');
  try {
    const store1 = new Store(dbPath);
    store1.put('projects', 'p1', { id: 'p1', name: 'P1', repo: dir, createdAt: 1 });
    store1.put('tasks', 't-run', {
      id: 't-run',
      projectId: 'p1',
      goal: 'g',
      scope: 'src/a.ts',
      scopePaths: ['src/a.ts'],
      acceptance: ['a'],
      workspace: '',
      status: 'RUNNING',
      phase: 'IMPLEMENT',
      version: 1,
      specVersion: 1,
      authorization: { version: 1, source: 'u', workspaces: [], actions: [] },
      activeRun: 'r1',
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: 0,
      maxMs: 1000,
      phaseMs: 1000,
      maxAttempts: 2,
      repairRounds: 0,
      maxRepairs: 2,
      maxUnits: null,
      units: 0,
      error: null,
    });
    store1.put('tasks', 't-wait', {
      id: 't-wait',
      projectId: 'p1',
      goal: 'g2',
      scope: 'src/a.ts',
      scopePaths: ['src/a.ts'],
      acceptance: ['a'],
      workspace: '',
      status: 'QUEUED',
      phase: 'IMPLEMENT',
      version: 1,
      specVersion: 1,
      authorization: { version: 1, source: 'u', workspaces: [], actions: [] },
      activeRun: null,
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: 0,
      maxMs: 1000,
      phaseMs: 1000,
      maxAttempts: 2,
      repairRounds: 0,
      maxRepairs: 2,
      maxUnits: null,
      units: 0,
      error: null,
    });
    store1.sql('UPDATE tasks SET queue_key=? WHERE id=?', 12345, 't-wait');

    const sched1 = new Scheduler(store1);
    const plan1 = sched1.evaluate([
      {
        id: 'dev-1',
        kind: 'codex',
        roleVerified: true,
        quota: 'ok',
        runtimeStatus: 'idle',
        maxConcurrency: 2,
        activeRuns: 1,
        recentVerifiedSuccesses: 1,
      },
    ]);
    assert.equal(plan1.dispatches.length, 0);
    assert.equal(plan1.scopeOverlapBlocks.length, 1);
    store1.close();

    // Reopen store (simulating restart) and verify queue_key & blocked_by persisted
    const store2 = new Store(dbPath);
    const qRow = store2.db.prepare('SELECT queue_key FROM tasks WHERE id=?').get('t-wait') as {
      queue_key: number;
    };
    assert.equal(qRow.queue_key, 12345);
    const blocks = store2.db
      .prepare(
        "SELECT task_id, ref_task_id FROM blocked_by WHERE reason_type='scope_overlap' AND cleared_at IS NULL",
      )
      .all() as Array<{ task_id: string; ref_task_id: string }>;
    assert.deepEqual(
      blocks.map((b) => ({ task_id: b.task_id, ref_task_id: b.ref_task_id })),
      [{ task_id: 't-wait', ref_task_id: 't-run' }],
    );
    store2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
