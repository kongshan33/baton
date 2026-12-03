// Feature: coordinator-command-center, Property 61: 任务列表只读且限于调用方项目
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import { tasksList } from '../../src/server/task-list.js';
import { ApiError, type Principal } from '../../src/server/types.js';
import type { Status, Task } from '../../src/domain/types.js';

const ALL_STATUSES: Status[] = [
  'DRAFT',
  'QUEUED',
  'RUNNING',
  'WAITING_INPUT',
  'PAUSED',
  'RECOVERING',
  'DONE',
  'FAILED',
  'CANCELLED',
];

function snapshotAllTables(store: Store): string {
  const tables = store.db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'task_search%' ORDER BY name",
    )
    .all() as { name: string }[];
  const snap: Record<string, unknown[]> = {};
  for (const { name } of tables) {
    snap[name] = store.db.prepare(`SELECT * FROM "${name}"`).all();
  }
  return JSON.stringify(snap);
}

function insertTask(
  store: Store,
  id: string,
  projectId: string,
  status: Status,
  statusChangedAt: number,
) {
  const t: Task = {
    id,
    projectId,
    title: `Title ${id}`,
    goal: `Goal for ${id}`,
    scope: 'src/',
    acceptance: ['AC-1'],
    workspace: '/tmp/ws',
    status,
    phase: 'IMPLEMENT',
    version: 1,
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
    spentMs: 1000,
    accountedAt: statusChangedAt,
    maxMs: 60_000,
    phaseMs: 30_000,
    maxAttempts: 5,
    repairRounds: 0,
    maxRepairs: 2,
    maxUnits: null,
    units: 0,
    error: null,
    createdAt: statusChangedAt,
    statusChangedAt,
  };
  store.put('tasks', t.id, t);
}

test('Property 61: tasks_list is strictly read-only, scoped to caller projects/taskIds, and paginates completely without duplicates', () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          projectId: fc.constantFrom('p1', 'p2', 'p3'),
          status: fc.constantFrom(...ALL_STATUSES),
          ts: fc.integer({ min: 1_700_000_000_000, max: 1_700_000_100_000 }),
        }),
        { minLength: 1, maxLength: 25 },
      ),
      fc.integer({ min: 1, max: 7 }),
      fc.boolean(),
      (specs, pageSize, restrictTaskIds) => {
        const dir = mkdtempSync(join(tmpdir(), 'baton-prop61-'));
        const store = new Store(join(dir, 'control.sqlite'));
        try {
          store.tx(() => {
            specs.forEach((s, idx) => {
              insertTask(
                store,
                `task-${String(idx).padStart(3, '0')}`,
                s.projectId,
                s.status,
                s.ts,
              );
            });
          });

          const before = snapshotAllTables(store);

          const p1Tasks = specs
            .map((s, idx) => ({
              id: `task-${String(idx).padStart(3, '0')}`,
              projectId: s.projectId,
            }))
            .filter((x) => x.projectId === 'p1')
            .map((x) => x.id);

          const allowedTaskIds = restrictTaskIds
            ? p1Tasks.filter((_, idx) => idx % 2 === 0)
            : undefined;

          const caller: Principal = {
            id: 'user-p1',
            role: 'coordinator',
            tokenHash: 'test-hash',
            projects: ['p1'],
            ...(allowedTaskIds ? { taskIds: allowedTaskIds } : {}),
          };

          // Unauthorized project must be rejected with 403
          assert.throws(
            () => tasksList(store, caller, { projectId: 'p2' }),
            (err: unknown) => err instanceof ApiError && err.status === 403,
          );

          // Paginate through all pages of p1
          const collected: string[] = [];
          let cursor: string | undefined;
          let guard = 0;
          do {
            const page = tasksList(store, caller, {
              projectId: 'p1',
              cursor,
              limit: pageSize,
            });
            for (const row of page.rows) {
              collected.push(row.taskId);
            }
            cursor = page.nextCursor ?? undefined;
            guard++;
            assert.ok(guard <= 100, 'pagination loop must terminate');
          } while (cursor);

          // Exact union, no duplicates
          const expectedIds = new Set(allowedTaskIds ?? p1Tasks);
          assert.equal(
            collected.length,
            expectedIds.size,
            'union size must match without duplicates',
          );
          assert.deepEqual(new Set(collected), expectedIds);

          // Strictly read-only: every table identical row-for-row
          const after = snapshotAllTables(store);
          assert.equal(after, before, 'tasks_list must not mutate any table');
        } finally {
          store.close();
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 40 },
  );
});
