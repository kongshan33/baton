// Feature: coordinator-command-center, Property 35: 顺序 Mission 的等待记录
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../../src/store/store.js';
import {
  createSequentialMission,
  listActiveBlocks,
  missionMergeIdempotencyKey,
  onMissionPredecessorMerged,
  onMissionPredecessorTerminated,
} from '../../src/workflow/mission.js';
import type { Task } from '../../src/domain/types.js';

function putTask(store: Store, id: string, projectId = 'p1') {
  const t: Task = {
    id,
    projectId,
    goal: `goal ${id}`,
    scope: 'src/a.ts',
    scopePaths: ['src/a.ts'],
    acceptance: ['AC-1'],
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
    maxMs: 60000,
    phaseMs: 30000,
    maxAttempts: 3,
    repairRounds: 0,
    maxRepairs: 2,
    maxUnits: null,
    units: 0,
    error: null,
  };
  store.put('tasks', id, t);
}

test('Property 35: sequential Mission with 2..20 tasks writes waiting_merge for tasks[1..n-1] pointing to tasks[i-1], and none for tasks[0]', () => {
  fc.assert(
    fc.property(fc.integer({ min: 2, max: 20 }), (count) => {
      const dir = mkdtempSync(join(tmpdir(), 'baton-p35-'));
      const store = new Store(join(dir, 'control.sqlite'));
      try {
        const taskIds = Array.from({ length: count }, (_, i) => `t-${i}`);
        for (const id of taskIds) putTask(store, id);

        const mission = createSequentialMission(store, {
          projectId: 'p1',
          taskIds,
          createdBy: 'user-local',
        });
        assert.equal(mission.taskIds.length, count);

        // Task 0 has NO waiting_merge block
        assert.equal(listActiveBlocks(store, taskIds[0]).length, 0);

        // Tasks 1..count-1 each have exactly one waiting_merge pointing to taskIds[i - 1]
        for (let i = 1; i < count; i++) {
          const blocks = listActiveBlocks(store, taskIds[i]);
          assert.equal(blocks.length, 1);
          assert.equal(blocks[0].reasonType, 'waiting_merge');
          assert.equal(blocks[0].refTaskId, taskIds[i - 1]);
        }
      } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
      }
    }),
    { numRuns: 30 },
  );
});

test('Property 35 (transitions): predecessor merge unblocks successor with baseRevision; predecessor termination creates predecessor_terminated and Needs-You', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p35-tr-'));
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    for (const id of ['t-0', 't-1', 't-2']) putTask(store, id);
    createSequentialMission(store, {
      projectId: 'p1',
      taskIds: ['t-0', 't-1', 't-2'],
      createdBy: 'user-local',
    });

    // Reject invalid counts (< 2 or > 20)
    assert.throws(() =>
      createSequentialMission(store, { projectId: 'p1', taskIds: ['t-0'], createdBy: 'u' }),
    );

    // Deterministic merge idempotency key (R17.5)
    assert.equal(
      missionMergeIdempotencyKey('t-0', 'cand-1'),
      missionMergeIdempotencyKey('t-0', 'cand-1'),
    );
    assert.notEqual(
      missionMergeIdempotencyKey('t-0', 'cand-1'),
      missionMergeIdempotencyKey('t-0', 'cand-2'),
    );

    // Merging t-0 unblocks t-1 and records its baseRevision
    const unblocked = onMissionPredecessorMerged(store, 't-0', 'abc1234');
    assert.deepEqual(unblocked, ['t-1']);
    assert.equal(listActiveBlocks(store, 't-1').length, 0);
    assert.equal(
      store.get<Task & { baseRevision?: string }>('tasks', 't-1')?.baseRevision,
      'abc1234',
    );

    // Terminating t-1 replaces t-2's waiting_merge with predecessor_terminated
    const affected = onMissionPredecessorTerminated(store, 't-1', 'FAILED');
    assert.deepEqual(affected, ['t-2']);
    const t2Blocks = listActiveBlocks(store, 't-2');
    assert.equal(t2Blocks.length, 1);
    assert.equal(t2Blocks[0].reasonType, 'predecessor_terminated');
    assert.equal(t2Blocks[0].refTerminalStatus, 'FAILED');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
