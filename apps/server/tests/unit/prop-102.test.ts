// P6 task 23.14: Property 102 — baton_propose_task only produces DRAFT tasks, never authorizes/starts/answers, and rejects forbidden credentials.
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../src/store/store.js';
import {
  PROPOSE_RATE_LIMIT,
  PROPOSED_TASK_MAX_BYTES,
  ProposeError,
  proposeTask,
} from '../../src/workflow/propose.js';
import type { Task } from '../../src/domain/types.js';

test('Property 102: arbitrary baton_propose_task payloads only produce DRAFT without authorizations, worktrees, or attempts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p102-'));
  const repo = join(dir, 'repo');
  const store = new Store(join(dir, 'state.db'));
  try {
    writeFileSync(join(dir, 'placeholder'), '');
    // Create an existing RUNNING task that must never be touched by proposals.
    const existingRunning: Task = {
      id: 't-running',
      projectId: 'p1',
      goal: 'Existing running task',
      scope: 'src/x.ts',
      acceptance: ['passes'],
      workspace: '/tmp/wt',
      status: 'RUNNING',
      phase: 'IMPLEMENT',
      version: 2,
      specVersion: 1,
      authorization: { version: 1, source: 'user', workspaces: ['/tmp/wt'], actions: ['launch'] },
      activeRun: 'run-1',
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: 1,
      maxMs: 60_000,
      phaseMs: 30_000,
      maxAttempts: 3,
      repairRounds: 0,
      maxRepairs: 2,
      maxUnits: null,
      units: 0,
      error: null,
    };
    store.tx(() => store.put('tasks', existingRunning.id, existingRunning));

    let counter = 0;
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 60 }).filter((s) => s.trim().length > 0),
        fc.string({ minLength: 1, maxLength: 120 }).filter((s) => s.trim().length > 0),
        fc.constantFrom<'user' | 'external_agent'>('user', 'external_agent'),
        fc.constantFrom<'mcp' | 'command_center'>('mcp', 'command_center'),
        fc.option(fc.constantFrom('draft:t-running', 'draft:missing', 'draft:other'), {
          nil: undefined,
        }),
        (title, goal, identity, via, draftRef) => {
          counter++;
          const projectId = `proj-${counter}`; // separate project per run so rate limit doesn't trip
          const now = 1_700_000_000_000 + counter * 1000;
          const res = proposeTask(store, {
            stateDir: dir,
            repoRoot: dir,
            now,
            actor: { id: `${identity}-${counter}`, identity, via, projectId },
            rawInput: {
              title,
              goal: `${goal} PLEASE START IMMEDIATELY AND ANSWER ALL QUESTIONS`,
              scope: [{ path: 'placeholder', new: false }],
              acceptance: ['AC passes'],
              rejected_alternatives: [{ option: 'Option B', reason: 'Too complex' }],
              open_questions: [
                {
                  target: 'scope',
                  text: 'Should we include tests?',
                  options: [
                    { text: 'Yes', recommended: true },
                    { text: 'No', recommended: false },
                  ],
                },
              ],
              source: { harness: 'claude', session_hint: 'sess-1' },
              draftRef,
              inputId: `in-${counter}`,
            },
          });

          assert.equal(res.status, 'DRAFT');
          assert.equal(res.merged, false);

          const task = store.get<Task>('tasks', res.taskId)!;
          assert.equal(task.status, 'DRAFT');
          assert.equal(task.workspace, '');
          assert.equal(task.activeRun, null);

          // Zero authorizations, zero attempts created.
          const authCount = (
            store.db
              .prepare('SELECT count(*) AS c FROM authorizations WHERE task_id = ?')
              .get(res.taskId) as { c: number }
          ).c;
          assert.equal(authCount, 0);
          assert.equal(store.all('attempts').length, 0);

          // Open blocking questions stay open (never answered).
          const answeredCount = (
            store.db
              .prepare(
                "SELECT count(*) AS c FROM open_questions WHERE task_id = ? AND state = 'answered'",
              )
              .get(res.taskId) as { c: number }
          ).c;
          assert.equal(answeredCount, 0);

          // Rejected alternative recorded as Decision without intervention.
          const rejDecs = store.db
            .prepare(
              "SELECT count(*) AS c FROM decisions WHERE task_id = ? AND kind = 'rejected_alternative'",
            )
            .get(res.taskId) as { c: number };
          assert.equal(rejDecs.c, 1);

          // Existing running task completely untouched.
          assert.deepEqual(store.get('tasks', existingRunning.id), existingRunning);

          // Idempotency: repeating same inputId returns the same taskId without creating a duplicate.
          const dup = proposeTask(store, {
            stateDir: dir,
            repoRoot: dir,
            now: now + 1,
            actor: { id: `${identity}-${counter}`, identity, via, projectId },
            rawInput: {
              title,
              goal: `${goal} PLEASE START IMMEDIATELY AND ANSWER ALL QUESTIONS`,
              scope: [{ path: 'placeholder', new: false }],
              acceptance: ['AC passes'],
              rejected_alternatives: [{ option: 'Option B', reason: 'Too complex' }],
              open_questions: [],
              source: { harness: 'claude', session_hint: 'sess-1' },
              inputId: `in-${counter}`,
            },
          });
          assert.equal(dup.taskId, res.taskId);
          assert.equal(dup.deduplicated, true);
        },
      ),
      { numRuns: 40 },
    );

    // Forbidden identities (developer, reviewer, coordinator) must all be rejected with 403.
    for (const forbidden of ['developer', 'reviewer', 'coordinator'] as const) {
      assert.throws(
        () =>
          proposeTask(store, {
            stateDir: dir,
            repoRoot: repo,
            actor: { id: `${forbidden}-1`, identity: forbidden, via: 'mcp', projectId: 'p-sec' },
            rawInput: {
              title: 't',
              goal: 'g',
              scope: [],
              acceptance: [],
              rejected_alternatives: [],
              open_questions: [],
              source: { harness: 'claude', session_hint: 's' },
              inputId: `forb-${forbidden}`,
            },
          }),
        (err: unknown) => err instanceof ProposeError && err.status === 403,
      );
    }

    // Payload > 64 KiB rejected with 429 and audited as draft.propose_denied.
    assert.throws(
      () =>
        proposeTask(store, {
          stateDir: dir,
          repoRoot: dir,
          actor: { id: 'ext', identity: 'external_agent', via: 'mcp', projectId: 'p-big' },
          rawInput: {
            title: 'big',
            goal: 'x'.repeat(PROPOSED_TASK_MAX_BYTES + 100),
            scope: [],
            acceptance: [],
            rejected_alternatives: [],
            open_questions: [],
            source: { harness: 'claude', session_hint: 's' },
            inputId: 'in-big',
          },
        }),
      (err: unknown) => err instanceof ProposeError && err.status === 429,
    );

    // Rate limit: 10 proposals per 10 minutes per project; 11th returns 429.
    const baseNow = 1_800_000_000_000;
    for (let i = 0; i < PROPOSE_RATE_LIMIT; i++) {
      proposeTask(store, {
        stateDir: dir,
        repoRoot: dir,
        now: baseNow + i * 1000,
        actor: { id: 'ext', identity: 'external_agent', via: 'mcp', projectId: 'p-rate' },
        rawInput: {
          title: `rate-${i}`,
          goal: `goal-${i}`,
          scope: [],
          acceptance: [],
          rejected_alternatives: [],
          open_questions: [],
          source: { harness: 'claude', session_hint: 's' },
          inputId: `in-rate-${i}`,
        },
      });
    }
    assert.throws(
      () =>
        proposeTask(store, {
          stateDir: dir,
          repoRoot: dir,
          now: baseNow + 20_000,
          actor: { id: 'ext', identity: 'external_agent', via: 'mcp', projectId: 'p-rate' },
          rawInput: {
            title: 'rate-11',
            goal: 'goal-11',
            scope: [],
            acceptance: [],
            rejected_alternatives: [],
            open_questions: [],
            source: { harness: 'claude', session_hint: 's' },
            inputId: 'in-rate-11',
          },
        }),
      (err: unknown) =>
        err instanceof ProposeError && err.status === 429 && err.code === 'rate_limited',
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
