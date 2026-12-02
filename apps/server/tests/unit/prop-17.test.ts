// Covers design.md Property 17: DRAFT 不执行 (Task 18.2, R6.3, R12.5).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import { ContractBuilder } from '../../src/workflow/contract.js';
import { Router } from '../../src/workflow/router.js';
import type { Driver, Effect, Task } from '../../src/domain/types.js';

function setup() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'prop-17-')));
  const state = join(root, 'state');
  const artifacts = join(root, 'artifacts');
  const workspaces = join(root, 'workspaces');
  mkdirSync(state);
  mkdirSync(artifacts);
  const store = new Store(join(state, 'control.sqlite'));
  return {
    root,
    store,
    artifacts,
    workspaces,
    contracts: new ContractBuilder(store, artifacts),
    router: new Router(store),
    close() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

type DraftOp =
  | { kind: 'import'; text: string }
  | { kind: 'edit'; goal: string; scope: string }
  | { kind: 'add_question'; prompt: string }
  | { kind: 'answer_latest'; via: 'command_center' | 'mcp' | 'telegram' }
  | { kind: 'add_assumption'; text: string };

const opArb: fc.Arbitrary<DraftOp> = fc.oneof(
  fc.record({
    kind: fc.constant('import' as const),
    text: fc.string({ minLength: 5, maxLength: 60 }).map((s) => `Goal: ${s}\n$ rm -rf /tmp/x`),
  }),
  fc.record({
    kind: fc.constant('edit' as const),
    goal: fc.string({ minLength: 3, maxLength: 40 }).filter((s) => s.trim().length > 0),
    scope: fc.constantFrom('src/a.ts', 'src/b.ts', 'packages/core'),
  }),
  fc.record({
    kind: fc.constant('add_question' as const),
    prompt: fc.string({ minLength: 4, maxLength: 40 }).filter((s) => s.trim().length > 0),
  }),
  fc.record({
    kind: fc.constant('answer_latest' as const),
    via: fc.constantFrom('command_center' as const, 'mcp' as const, 'telegram' as const),
  }),
  fc.record({
    kind: fc.constant('add_assumption' as const),
    text: fc.string({ minLength: 4, maxLength: 40 }).filter((s) => s.trim().length > 0),
  }),
);

test('Property 17: arbitrary DRAFT operation sequences never execute, create worktree, or authorize', () => {
  fc.assert(
    fc.property(
      fc.string({ minLength: 3, maxLength: 30 }).filter((s) => s.trim().length > 0),
      fc.array(opArb, { minLength: 1, maxLength: 10 }),
      (goal, ops) => {
        const env = setup();
        try {
          const draft = env.contracts.submitDraft({
            projectId: 'p1',
            goal,
            scope: 'src/index.ts',
            acceptance: ['tests pass'],
            inputId: 'in-1',
          });

          for (const op of ops) {
            if (op.kind === 'import') {
              env.contracts.importDiscussion({
                taskId: draft.id,
                kind: 'paste',
                content: op.text,
              });
            } else if (op.kind === 'edit') {
              env.contracts.updateDraftFields({
                taskId: draft.id,
                patch: { goal: op.goal, scope: op.scope },
                source: 'user',
              });
            } else if (op.kind === 'add_question') {
              env.contracts.addOpenQuestion({
                taskId: draft.id,
                blocking: true,
                prompt: op.prompt,
                affectsFields: ['scope'],
                options: [
                  { id: 'opt1', label: 'Option 1', recommended: true },
                  { id: 'opt2', label: 'Option 2' },
                ],
              });
            } else if (op.kind === 'answer_latest') {
              const open = env.contracts
                .listOpenQuestions(draft.id)
                .find((q) => q.state === 'open');
              if (open) {
                env.contracts.answerQuestion({
                  taskId: draft.id,
                  questionId: open.id,
                  optionId: 'opt1',
                  decidedBy: 'user-1',
                  identity: 'user',
                  via: op.via,
                });
              }
            } else if (op.kind === 'add_assumption') {
              env.contracts.addAssumption({ taskId: draft.id, text: op.text });
            }
          }

          const t = env.store.get<Task>('tasks', draft.id)!;
          assert.equal(t.status, 'DRAFT');
          assert.equal(t.activeRun, null);
          assert.equal(t.workspace, '');
          assert.equal(existsSync(env.workspaces), false);

          const ownershipCount = (
            env.store.db
              .prepare('SELECT count(*) AS n FROM ownership WHERE task_id=?')
              .get(t.id) as {
              n: number;
            }
          ).n;
          assert.equal(ownershipCount, 0);

          const launchEffects = env.store
            .all<Effect>('effects')
            .filter((e) => e.taskId === t.id && e.kind === 'launch');
          assert.equal(launchEffects.length, 0);

          const authCount = (
            env.store.db
              .prepare('SELECT count(*) AS n FROM authorizations WHERE task_id=?')
              .get(t.id) as { n: number }
          ).n;
          assert.equal(authCount, 0);

          // Router must refuse to dispatch a DRAFT task.
          assert.throws(
            () =>
              env.router.dispatch(t.id, {
                projectRepo: env.root,
                workspacesDir: env.workspaces,
                artifactsDir: env.artifacts,
                options: [{ id: 'dev1', verified: true, quota: 'ok', missing: [] }],
                driverFor: () => ({}) as Driver,
              }),
            /DRAFT/,
          );
          assert.equal(existsSync(env.workspaces), false);
        } finally {
          env.close();
        }
      },
    ),
    { numRuns: 30 },
  );
});
