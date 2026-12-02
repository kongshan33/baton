// P6 task 23.7: Property 91 — user/imported fields and background notes are never overwritten without suggestion_accept Decision.
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../src/store/store.js';
import {
  acceptSuggestion,
  fieldDigest,
  mergeRound,
  SuggestionError,
  type DraftFieldSource,
  type DraftSnapshot,
} from '../../src/coordinator/merge-round.js';
import { validateDraftOutput, type CoordinatorDraftOutput } from '../../src/coordinator/output.js';
import { proposeTask } from '../../src/workflow/propose.js';
import type { Task } from '../../src/domain/types.js';

const sourceArb = fc.constantFrom<DraftFieldSource>('user', 'imported', 'coordinator', 'default');

const scopePathArb = fc.record({
  path: fc.constantFrom('src/a.ts', 'src/b.ts', 'src/c.ts', 'docs/readme.md'),
  new: fc.boolean(),
});

const draftNoteArb = fc.record({
  id: fc.constantFrom('n1', 'n2', 'n3'),
  text: fc.string({ minLength: 1, maxLength: 60 }),
  source: sourceArb,
  refs: fc.array(fc.constantFrom('src/a.ts', 'src/b.ts'), { maxLength: 2 }),
});

const draftOutputArb: fc.Arbitrary<CoordinatorDraftOutput> = fc.record({
  note: fc.string({ maxLength: 80 }),
  fields: fc.record({
    goal: fc.record({
      value: fc.string({ minLength: 1, maxLength: 80 }),
      source: fc.constantFrom<'coordinator' | 'imported'>('coordinator', 'imported'),
      refs: fc.array(fc.constantFrom('src/a.ts', 'src/b.ts'), { maxLength: 2 }),
    }),
    scope: fc.record({
      paths: fc.array(scopePathArb, { maxLength: 3 }),
      source: fc.constantFrom<'coordinator' | 'imported'>('coordinator', 'imported'),
      refs: fc.array(fc.constantFrom('src/a.ts', 'src/b.ts'), { maxLength: 2 }),
    }),
    acceptance: fc.record({
      items: fc.array(fc.string({ minLength: 1, maxLength: 40 }), { maxLength: 3 }),
      source: fc.constantFrom<'coordinator' | 'imported'>('coordinator', 'imported'),
      refs: fc.array(fc.constantFrom('src/a.ts', 'src/b.ts'), { maxLength: 2 }),
    }),
  }),
  questions: fc.constant([]),
  assumptions: fc.constant([]),
  ignored_instructions: fc.constant([]),
  notes: fc.array(
    fc.record({
      id: fc.option(fc.constantFrom('n1', 'n2', 'n3', 'n-new'), { nil: undefined }),
      text: fc.string({ minLength: 1, maxLength: 60 }),
      refs: fc.array(fc.constantFrom('src/a.ts'), { maxLength: 1 }),
    }),
    { maxLength: 4 },
  ),
});

test('Property 91: mergeRound never overwrites user/imported fields or notes and emits exact suggestions', () => {
  fc.assert(
    fc.property(
      fc.record({
        goal: fc.string({ minLength: 1, maxLength: 60 }),
        scope: fc.array(scopePathArb, { maxLength: 3 }),
        acceptance: fc.array(fc.string({ minLength: 1, maxLength: 40 }), { maxLength: 3 }),
        fieldSources: fc.record({
          goal: sourceArb,
          scope: sourceArb,
          acceptance: sourceArb,
        }),
        notes: fc
          .array(draftNoteArb, { maxLength: 3 })
          .map((arr) => [...new Map(arr.map((n) => [n.id, n])).values()]),
      }),
      fc.array(draftOutputArb, { minLength: 1, maxLength: 5 }),
      (init, rounds) => {
        let cur: DraftSnapshot = {
          ...(JSON.parse(JSON.stringify(init)) as Omit<
            DraftSnapshot,
            'fieldRefs' | 'openQuestions'
          >),
          fieldRefs: { goal: [], scope: [], acceptance: [] },
          openQuestions: [],
        };

        for (let r = 0; r < rounds.length; r++) {
          const out = JSON.parse(JSON.stringify(rounds[r])) as CoordinatorDraftOutput;
          // Deduplicate incoming note ids per round so semantics are well-defined.
          const dedupedOut: CoordinatorDraftOutput = {
            ...out,
            notes: [...new Map(out.notes.map((n, i) => [n.id ?? `anon-${i}`, n])).values()],
          };
          const before = structuredClone(cur);
          const res = mergeRound(cur, dedupedOut, `r-${r}`);

          for (const field of ['goal', 'scope', 'acceptance'] as const) {
            const beforeVal = before[field];
            const afterVal = res.next[field];
            const incVal =
              field === 'goal'
                ? dedupedOut.fields.goal.value
                : field === 'scope'
                  ? dedupedOut.fields.scope.paths
                  : dedupedOut.fields.acceptance.items;
            const changed = fieldDigest(beforeVal) !== fieldDigest(incVal);

            if (
              before.fieldSources[field] === 'user' ||
              before.fieldSources[field] === 'imported'
            ) {
              assert.deepEqual(afterVal, beforeVal);
              assert.equal(res.next.fieldSources[field], before.fieldSources[field]);
              const fieldSugs = res.suggestions.filter((s) => s.field === field);
              assert.equal(fieldSugs.length, changed ? 1 : 0);
            } else if (changed) {
              assert.deepEqual(afterVal, incVal);
              assert.equal(res.next.fieldSources[field], 'coordinator');
              assert.ok(res.updates.includes(field));
            }
          }

          // Protected notes must remain unchanged in place without suggestion_accept.
          for (const origNote of before.notes) {
            if (origNote.source === 'user' || origNote.source === 'imported') {
              const kept = res.next.notes.find((n) => n.id === origNote.id);
              assert.ok(kept, `protected note ${origNote.id} must not be deleted`);
              assert.deepEqual(kept, origNote);
            }
          }

          cur = res.next;
        }
      },
    ),
    { numRuns: 100 },
  );
});

test('Property 91: invalid output fails validation and changes zero fields', () => {
  const badOutputs: unknown[] = [
    null,
    'not-an-object',
    { note: 'x', extraKey: true },
    {
      note: 'x',
      fields: {
        goal: { value: 'g', source: 'user', refs: [] }, // invalid source
        scope: { paths: [], source: 'coordinator', refs: [] },
        acceptance: { items: [], source: 'coordinator', refs: [] },
      },
      questions: [],
      assumptions: [],
      ignored_instructions: [],
      notes: [],
    },
    {
      note: 'x',
      fields: {
        goal: { value: 'g', source: 'coordinator', refs: [] },
        scope: { paths: [], source: 'coordinator', refs: [] },
        acceptance: { items: [], source: 'coordinator', refs: [] },
      },
      questions: [
        {
          target: 'scope',
          text: 'q',
          blocking: true, // forbidden extra property
          options: [
            { text: 'a', recommended: true },
            { text: 'b', recommended: false },
          ],
        },
      ],
      assumptions: [],
      ignored_instructions: [],
      notes: [],
    },
  ];
  for (const raw of badOutputs) {
    const res = validateDraftOutput(raw);
    assert.equal(res.ok, false);
  }
});

test('Property 91: acceptSuggestion writes Decision, keeps source=user, and rejects stale (409)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p91-'));
  const store = new Store(join(dir, 'state.db'));
  try {
    const now = Date.now();
    const taskId = 't-p91';
    const baseTask: Task & Record<string, unknown> = {
      id: taskId,
      projectId: 'p1',
      goal: 'Original user goal',
      scope: 'src/a.ts',
      scopePaths: ['src/a.ts'],
      acceptance: ['AC 1'],
      workspace: '',
      status: 'DRAFT',
      phase: 'PLAN',
      version: 0,
      specVersion: 1,
      authorization: { version: 0, source: 'unconfirmed', workspaces: [], actions: [] },
      activeRun: null,
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: now,
      maxMs: 60_000,
      phaseMs: 30_000,
      maxAttempts: 3,
      repairRounds: 0,
      maxRepairs: 2,
      maxUnits: null,
      units: 0,
      error: null,
      fieldSources: { goal: 'user', scope: 'coordinator', acceptance: 'imported' },
      draftNotes: [],
      draftSuggestions: [],
    };
    store.tx(() => store.put('tasks', taskId, baseTask));

    // Pushed merge via draftRef must also protect user & imported fields (R6.7c).
    const mergeRes = proposeTask(store, {
      stateDir: dir,
      repoRoot: dir,
      actor: { id: 'ext-agent', identity: 'external_agent', via: 'mcp', projectId: 'p1' },
      rawInput: {
        title: 'Push update',
        goal: 'Suggested new goal',
        scope: [{ path: 'src/b.ts', new: true }],
        acceptance: ['Suggested AC'],
        rejected_alternatives: [],
        open_questions: [],
        source: { harness: 'claude', session_hint: 's1' },
        draftRef: `draft:${taskId}`,
        inputId: 'in-p91-1',
      },
    });
    assert.equal(mergeRes.merged, true);
    const afterPush = store.get<Task & Record<string, unknown>>('tasks', taskId)!;
    assert.equal(afterPush.goal, 'Original user goal');
    assert.deepEqual(afterPush.acceptance, ['AC 1']);
    assert.equal((afterPush.fieldSources as Record<string, string>).goal, 'user');
    assert.equal((afterPush.fieldSources as Record<string, string>).acceptance, 'imported');
    // Coordinator-sourced scope was updated in-place to imported.
    assert.deepEqual(afterPush.scopePaths, ['src/b.ts']);
    assert.equal((afterPush.fieldSources as Record<string, string>).scope, 'imported');

    const goalSug = mergeRes.suggestions.find((s) => s.field === 'goal');
    const accSug = mergeRes.suggestions.find((s) => s.field === 'acceptance');
    assert.ok(goalSug && accSug);

    // Accept goal suggestion via local command_center channel.
    const accepted = acceptSuggestion(store, {
      taskId,
      suggestionId: goalSug.id,
      actor: { id: 'user', via: 'command_center' },
      now: now + 100,
    });
    assert.equal(accepted.task.goal, 'Suggested new goal');
    assert.equal((accepted.task.fieldSources as Record<string, string>).goal, 'user');
    const dec = store.db
      .prepare('SELECT kind, decided_by, via FROM decisions WHERE id = ?')
      .get(accepted.decisionId) as { kind: string; decided_by: string; via: string };
    assert.equal(dec.kind, 'suggestion_accept');
    assert.equal(dec.decided_by, 'user');
    assert.equal(dec.via, 'command_center');

    // Mutate acceptance manually -> accepting stale suggestion must fail with 409.
    store.tx(() => {
      const t = store.get<Task>('tasks', taskId)!;
      store.put('tasks', taskId, { ...t, acceptance: ['Manually edited AC'] });
    });
    assert.throws(
      () =>
        acceptSuggestion(store, {
          taskId,
          suggestionId: accSug.id,
          actor: { id: 'user', via: 'command_center' },
        }),
      (err: unknown) =>
        err instanceof SuggestionError && err.status === 409 && err.code === 'suggestion_stale',
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
