// Feature: coordinator-command-center, Property 46: 已检出分支的写入判定
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { checkedOutGate, type WorktreeStatusSnapshot } from '../../src/workflow/merge.js';

const pathArb = fc.constantFrom('src/a.ts', 'src/b.ts', 'dist/out.js', 'README.md', '.env.local');
const opArb = fc.constantFrom<'merge' | 'rebase' | 'cherry-pick' | 'revert'>(
  'merge',
  'rebase',
  'cherry-pick',
  'revert',
);

test('Property 46: checkedOutGate collects all blocking conditions (dirty tracked, path collision, in-progress ops) before rebase/write', () => {
  fc.assert(
    fc.property(
      fc.array(pathArb, { maxLength: 3 }),
      fc.array(pathArb, { maxLength: 3 }),
      fc.array(pathArb, { maxLength: 3 }),
      fc.array(opArb, { maxLength: 3 }),
      fc.boolean(),
      fc.boolean(),
      (tracked, untrackedAndIgnored, incoming, ops, branchMatches, revMatches) => {
        const snap: WorktreeStatusSnapshot = {
          worktreePath: '/tmp/wt',
          checkedOutBranch: branchMatches ? 'main' : 'other',
          headRevision: revMatches ? 'rev-1' : 'rev-2',
          trackedChanges: tracked,
          untrackedAndIgnored,
          inProgressOperations: ops,
        };
        const decision = checkedOutGate(snap, incoming, 'main', 'rev-1');
        const hasCollision = untrackedAndIgnored.some((p) => incoming.includes(p));
        const shouldWait = tracked.length > 0 || hasCollision || ops.length > 0;

        if (shouldWait) {
          assert.equal(decision.action, 'wait');
          const kinds = new Set(decision.reasons.map((r) => r.kind));
          assert.equal(kinds.has('dirty_tracked'), tracked.length > 0);
          assert.equal(kinds.has('path_collision'), hasCollision);
          assert.equal(kinds.has('in_progress_operation'), ops.length > 0);
        } else if (!branchMatches || !revMatches) {
          assert.equal(decision.action, 'rebase');
        } else {
          assert.equal(decision.action, 'write');
        }
      },
    ),
    { numRuns: 200 },
  );
});
