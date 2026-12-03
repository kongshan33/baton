// Feature: coordinator-command-center, Property 69: 跨项目共享槽位调度
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  planSchedule,
  type SchedulerProjectState,
  type SchedulerQueuedTask,
} from '../../src/workflow/scheduler.js';

test('Property 69: cross-project scheduling shares integration slots, enforces per-project maxParallel, skips inactive/unavailable, and never creates cross-project scope_overlap blocks', () => {
  fc.assert(
    fc.property(
      fc.record({
        p1Active: fc.boolean(),
        p1RepoOk: fc.boolean(),
        p1Cap: fc.integer({ min: 1, max: 3 }),
        p2Active: fc.boolean(),
        p2RepoOk: fc.boolean(),
        p2Cap: fc.integer({ min: 1, max: 3 }),
        intSlots: fc.integer({ min: 1, max: 5 }),
      }),
      fc.array(
        fc.record({
          id: fc.stringMatching(/^t-[a-z0-9]{2,4}$/),
          projectId: fc.constantFrom('p1', 'p2'),
          queueKey: fc.integer({ min: 1, max: 40 }),
          scopePath: fc.constantFrom('src/shared.ts', 'src/a.ts', 'src/b.ts'),
        }),
        { minLength: 2, maxLength: 10 },
      ),
      (cfg, rawTasks) => {
        const projects: Record<string, SchedulerProjectState> = {
          p1: {
            id: 'p1',
            lifecycle: cfg.p1Active ? 'active' : 'importing',
            repoStatus: cfg.p1RepoOk ? 'ok' : 'unavailable',
            maxParallel: cfg.p1Cap,
          },
          p2: {
            id: 'p2',
            lifecycle: cfg.p2Active ? 'active' : 'removing',
            repoStatus: cfg.p2RepoOk ? 'ok' : 'unavailable',
            maxParallel: cfg.p2Cap,
          },
        };

        const seen = new Set<string>();
        const queuedTasks: SchedulerQueuedTask[] = [];
        for (const rt of rawTasks) {
          if (seen.has(rt.id)) continue;
          seen.add(rt.id);
          queuedTasks.push({
            id: rt.id,
            projectId: rt.projectId,
            phase: 'IMPLEMENT',
            queueKey: rt.queueKey,
            scopePaths: [rt.scopePath],
            blockedReasons: [],
          });
        }

        const plan = planSchedule({
          projects,
          integrations: [
            {
              id: 'shared-int',
              kind: 'codex',
              roleVerified: true,
              quota: 'ok',
              runtimeStatus: 'idle',
              maxConcurrency: cfg.intSlots,
              activeRuns: 0,
              recentVerifiedSuccesses: 3,
            },
          ],
          runningTasks: [],
          queuedTasks,
        });

        // Total dispatches across all projects <= integration slot capacity
        assert.ok(plan.dispatches.length <= cfg.intSlots);

        // Per-project dispatch counts <= maxParallel and 0 for inactive/unavailable
        const byProj: Record<string, number> = { p1: 0, p2: 0 };
        for (const d of plan.dispatches) {
          byProj[d.projectId] = (byProj[d.projectId] ?? 0) + 1;
          const proj = projects[d.projectId];
          assert.equal(proj.lifecycle, 'active');
          assert.equal(proj.repoStatus, 'ok');
        }
        assert.ok(byProj.p1 <= cfg.p1Cap);
        assert.ok(byProj.p2 <= cfg.p2Cap);

        // Scope overlap blocks NEVER link tasks from different projects
        const taskProj = new Map(queuedTasks.map((t) => [t.id, t.projectId]));
        for (const b of plan.scopeOverlapBlocks) {
          assert.equal(b.projectId, taskProj.get(b.taskId));
          assert.equal(b.projectId, taskProj.get(b.refTaskId));
        }
      },
    ),
    { numRuns: 100 },
  );
});

test('Property 69 (example): identical scope paths in different projects run in parallel without blocked_by', () => {
  const plan = planSchedule({
    projects: {
      p1: { id: 'p1', lifecycle: 'active', repoStatus: 'ok', maxParallel: 2 },
      p2: { id: 'p2', lifecycle: 'active', repoStatus: 'ok', maxParallel: 2 },
    },
    integrations: [
      {
        id: 'codex',
        kind: 'codex',
        roleVerified: true,
        quota: 'ok',
        runtimeStatus: 'idle',
        maxConcurrency: 2,
        activeRuns: 0,
        recentVerifiedSuccesses: 1,
      },
    ],
    runningTasks: [],
    queuedTasks: [
      {
        id: 't1',
        projectId: 'p1',
        phase: 'IMPLEMENT',
        queueKey: 10,
        scopePaths: ['src/index.ts'],
        blockedReasons: [],
      },
      {
        id: 't2',
        projectId: 'p2',
        phase: 'IMPLEMENT',
        queueKey: 20,
        scopePaths: ['src/index.ts'],
        blockedReasons: [],
      },
    ],
  });
  assert.deepEqual(
    plan.dispatches.map((d) => d.taskId),
    ['t1', 't2'],
  );
  assert.equal(plan.scopeOverlapBlocks.length, 0);
});
