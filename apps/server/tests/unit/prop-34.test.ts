// Feature: coordinator-command-center, Property 34: 入队幂等
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../../src/store/store.js';
import { enqueueMerge } from '../../src/workflow/merge.js';
import { missionMergeIdempotencyKey } from '../../src/workflow/mission.js';
import type { Candidate, Task } from '../../src/domain/types.js';

function seedDoneTask(store: Store, id: string, candId: string, status: Task['status'] = 'DONE') {
  store.put('tasks', id, {
    id,
    projectId: 'p1',
    goal: `goal ${id}`,
    scope: 'src/a.ts',
    acceptance: ['AC-1'],
    workspace: '',
    status,
    phase: 'FINALIZE',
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
  } satisfies Task);
  store.put('candidates', candId, {
    id: candId,
    taskId: id,
    projectId: 'p1',
    specVersion: 1,
    tree: 'tree-1',
    base: 'base-1',
    archive: '/tmp/a',
    sha256: 'sha',
    createdAt: 1,
    purpose: 'implementation',
  } satisfies Candidate);
}

test('Property 34: enqueueMerge deduplicates by idempotencyKey, keeps stable position, and rejects non-DONE or stale candidates', () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          taskIdx: fc.integer({ min: 0, max: 3 }),
          validCand: fc.boolean(),
          keyTag: fc.constantFrom('k1', 'k2', 'k3', 'mission'),
        }),
        { minLength: 1, maxLength: 12 },
      ),
      (reqs) => {
        const dir = mkdtempSync(join(tmpdir(), 'baton-p34-'));
        const store = new Store(join(dir, 'control.sqlite'));
        try {
          store.put('projects', 'p1', { id: 'p1', name: 'P1', repo: dir, createdAt: 1 });
          store.sql("UPDATE projects SET target_branch='main' WHERE id='p1'");
          seedDoneTask(store, 't-0', 'c-0', 'DONE');
          seedDoneTask(store, 't-1', 'c-1', 'DONE');
          seedDoneTask(store, 't-2', 'c-2', 'RUNNING'); // illegal: non-DONE
          seedDoneTask(store, 't-3', 'c-3', 'DONE');

          const validKeys = new Map<string, { id: string; position: number }>();

          for (const r of reqs) {
            const taskId = `t-${r.taskIdx}`;
            const candId = r.validCand ? `c-${r.taskIdx}` : 'c-stale';
            const key =
              r.keyTag === 'mission'
                ? missionMergeIdempotencyKey(taskId, candId)
                : `${taskId}:${r.keyTag}`;

            const isLegal = r.taskIdx !== 2 && r.validCand;
            if (validKeys.has(key)) {
              const entry = enqueueMerge(store, {
                projectId: 'p1',
                taskId,
                candidateId: candId,
                idempotencyKey: key,
              });
              assert.equal(entry.id, validKeys.get(key)!.id);
              assert.equal(entry.position, validKeys.get(key)!.position);
            } else if (isLegal) {
              const entry = enqueueMerge(store, {
                projectId: 'p1',
                taskId,
                candidateId: candId,
                idempotencyKey: key,
              });
              validKeys.set(key, { id: entry.id, position: entry.position });
            } else {
              assert.throws(() =>
                enqueueMerge(store, {
                  projectId: 'p1',
                  taskId,
                  candidateId: candId,
                  idempotencyKey: key,
                }),
              );
            }
          }

          const count = (
            store.db.prepare('SELECT COUNT(*) AS n FROM merge_entries').get() as { n: number }
          ).n;
          assert.equal(count, validKeys.size);
        } finally {
          store.close();
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 30 },
  );
});
