// Covers design.md Property 18: 草稿字段来源与问题展示 (Task 18.3, R6.2, R6.4, R6.10).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import {
  COORDINATOR_DECIDES_OPTION,
  ContractBuilder,
  VALID_FIELD_SOURCES,
  nextBlockingQuestion,
  startAvailability,
  validateBlockingQuestionOptions,
  type OpenQuestionOption,
} from '../../src/workflow/contract.js';

function setup() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'prop-18-')));
  const store = new Store(join(root, 'control.sqlite'));
  const artifacts = join(root, 'artifacts');
  mkdirSync(artifacts);
  return {
    store,
    contracts: new ContractBuilder(store, artifacts),
    close() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('Property 18: field sources are always valid, at most 1 blocking question shown with 2-4 options + 1 recommended + coordinator_decides', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 2, max: 4 }),
      fc.integer({ min: 1, max: 4 }),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      (optionCount, questionCount, hasGoal, hasScope, hasAcceptance) => {
        const env = setup();
        try {
          const draft = env.contracts.submitDraft({
            projectId: 'p1',
            goal: 'initial goal',
            scope: hasScope ? 'src/a.ts' : '',
            acceptance: hasAcceptance ? ['passes'] : [],
            inputId: 'in-1',
          });
          if (!hasGoal) {
            const t = env.store.get<typeof draft>('tasks', draft.id)!;
            t.goal = '';
            env.store.put('tasks', t.id, t);
          }

          for (let qIdx = 0; qIdx < questionCount; qIdx++) {
            const options: OpenQuestionOption[] = Array.from({ length: optionCount }, (_, i) => ({
              id: `o${i + 1}`,
              label: `Choice ${i + 1}`,
              recommended: i === 0,
            }));
            env.contracts.addOpenQuestion({
              taskId: draft.id,
              blocking: true,
              prompt: `Question ${qIdx + 1}`,
              affectsFields: ['scope'],
              options,
            });
          }

          const task = env.store.get<typeof draft>('tasks', draft.id)!;
          for (const src of Object.values(task.fieldSources ?? {})) {
            assert.ok(VALID_FIELD_SOURCES.has(src!), `invalid field source: ${src}`);
          }

          const allQs = env.contracts.listOpenQuestions(draft.id);
          const presented = nextBlockingQuestion(allQs);
          assert.ok(presented !== null);
          assert.ok(presented.options.length >= 2 && presented.options.length <= 4);
          assert.equal(
            presented.options.filter((o) => o.recommended).length,
            1,
            'exactly one recommended option',
          );
          assert.deepEqual(presented.fixedOptions, [COORDINATOR_DECIDES_OPTION]);

          // Check startAvailability when checkSetGate is ok
          const avail = startAvailability(
            {
              projectId: task.projectId,
              goal: task.goal,
              scope: task.scope,
              scopePaths: task.scopePaths,
              acceptance: task.acceptance,
              openQuestions: allQs,
            },
            { checkSet: { ok: true } },
          );

          const missingFields: string[] = [];
          if (!hasGoal) missingFields.push('goal');
          if (!hasScope) missingFields.push('scope');
          if (!hasAcceptance) missingFields.push('acceptance');

          const expectedConfirmUnavailable = missingFields.length > 0 || questionCount > 0;
          assert.equal(avail.confirm.available, !expectedConfirmUnavailable);

          const reportedMissing = avail.confirm.reasons
            .filter((r) => r.code === 'missing_field')
            .map((r) => r.field);
          assert.deepEqual(reportedMissing, missingFields);

          const reportedQuestions = avail.confirm.reasons
            .filter((r) => r.code === 'open_blocking_question')
            .map((r) => r.questionId);
          assert.equal(reportedQuestions.length, questionCount);
        } finally {
          env.close();
        }
      },
    ),
    { numRuns: 40 },
  );
});

test('Property 18: blocking question validation rejects <2 or >4 options or !=1 recommended', () => {
  assert.throws(() =>
    validateBlockingQuestionOptions([{ id: 'a', label: 'A', recommended: true }]),
  );
  assert.throws(() =>
    validateBlockingQuestionOptions([
      { id: 'a', label: 'A', recommended: true },
      { id: 'b', label: 'B', recommended: true },
    ]),
  );
  assert.throws(() =>
    validateBlockingQuestionOptions([
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ]),
  );
  assert.throws(() =>
    validateBlockingQuestionOptions([
      { id: 'a', label: 'A', recommended: true },
      { id: 'b', label: 'B' },
      { id: 'c', label: 'C' },
      { id: 'd', label: 'D' },
      { id: 'e', label: 'E' },
    ]),
  );
});
