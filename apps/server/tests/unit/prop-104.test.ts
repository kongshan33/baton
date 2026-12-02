// P6 task 23.10a: Property 104 — session resume failure falls back cleanly to rebuild without losing information.
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../src/store/store.js';
import {
  canResume,
  closeDraftSession,
  getActiveSession,
  upsertActiveSession,
  type CoordinatorSession,
} from '../../src/coordinator/session.js';
import { runCoordinatorRound } from '../../src/coordinator/invoke.js';
import {
  COORDINATOR_REQUIRED_CAPABILITIES,
  type CoordinatorCandidate,
} from '../../src/coordinator/select.js';
import type { CapabilityObservation, Integration, Task } from '../../src/domain/types.js';
import type { CoordinatorDraftOutput } from '../../src/coordinator/output.js';

function initTempRepo(dir: string) {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
  writeFileSync(join(dir, 'index.ts'), 'export const v = 1;\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

function makeCandidate(version = '2.1.90', fp = 'fp-1'): CoordinatorCandidate {
  const integration: Integration = {
    id: 'int-claude',
    kind: 'claude',
    command: [process.execPath, '-e', 'process.exit(0)'],
    version,
    environment: 'minimal',
    declared: ['coordinator'],
    fingerprint: fp,
  };
  const observations: CapabilityObservation[] = [
    ...COORDINATOR_REQUIRED_CAPABILITIES,
    'coordinator_resume',
  ].map((cap, idx) => ({
    id: `obs-${idx}`,
    integrationId: integration.id,
    capability: cap,
    evidenceLevel: 'verified',
    result: 'pass',
    harness: 'claude',
    provider: null,
    model: null,
    harnessVersion: version,
    envFingerprint: fp,
    evidenceRef: 'probe',
    observedAt: 1000,
  }));
  return { integration, observations, quota: { state: 'ok' } };
}

test('Property 104: canResume enforces all 6 conditions strictly', () => {
  const baseSession: CoordinatorSession = {
    taskId: 't-1',
    harness: 'claude',
    harnessVersion: '2.1.90',
    envFingerprint: 'fp-1',
    sessionId: 'sess-1',
    lastRoundId: 'r-0',
    contextTokens: 50_000,
    modelWindow: 200_000,
    status: 'active',
    createdAt: 1,
    updatedAt: 1,
  };
  const baseObs = {
    harness: 'claude',
    harnessVersion: '2.1.90',
    envFingerprint: 'fp-1',
    resumeSupported: true,
  };

  assert.equal(canResume(baseSession, { taskId: 't-1', status: 'DRAFT' }, baseObs, 'ok'), true);

  // > 60% context window -> false
  assert.equal(
    canResume(
      { ...baseSession, contextTokens: 120_001 },
      { taskId: 't-1', status: 'DRAFT' },
      baseObs,
      'ok',
    ),
    false,
  );
  // Missing context tokens or modelWindow -> false
  assert.equal(
    canResume(
      { ...baseSession, contextTokens: null },
      { taskId: 't-1', status: 'DRAFT' },
      baseObs,
      'ok',
    ),
    false,
  );
  // Harness version or fingerprint changed -> false
  assert.equal(
    canResume(
      baseSession,
      { taskId: 't-1', status: 'DRAFT' },
      { ...baseObs, harnessVersion: '2.2.0' },
      'ok',
    ),
    false,
  );
  assert.equal(
    canResume(
      baseSession,
      { taskId: 't-1', status: 'DRAFT' },
      { ...baseObs, envFingerprint: 'fp-2' },
      'ok',
    ),
    false,
  );
  // Previous run status not ok -> false
  assert.equal(
    canResume(baseSession, { taskId: 't-1', status: 'DRAFT' }, baseObs, 'budget_wall'),
    false,
  );
  // Task left DRAFT -> false
  assert.equal(canResume(baseSession, { taskId: 't-1', status: 'QUEUED' }, baseObs, 'ok'), false);
  // Closed session -> false
  assert.equal(
    canResume(
      { ...baseSession, status: 'closed' },
      { taskId: 't-1', status: 'DRAFT' },
      baseObs,
      'ok',
    ),
    false,
  );
});

test('Property 104: injecting resume failure at arbitrary rounds falls back to rebuild with identical draft result', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p104-'));
  const repo = join(dir, 'repo');
  execFileSync('mkdir', ['-p', repo]);
  initTempRepo(repo);

  try {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.boolean(), { minLength: 2, maxLength: 4 }),
        async (failResumeAtRound) => {
          const runDir = mkdtempSync(join(dir, 'run-'));
          const storeA = new Store(join(runDir, 'a.db'));
          const storeB = new Store(join(runDir, 'b.db'));
          try {
            const seed = (store: Store) => {
              const now = 1_700_000_000_000;
              const task: Task & Record<string, unknown> = {
                id: 't-104',
                projectId: 'p1',
                goal: 'Start goal',
                scope: 'index.ts',
                scopePaths: ['index.ts'],
                acceptance: ['AC-1'],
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
                fieldSources: { goal: 'coordinator', scope: 'coordinator', acceptance: 'user' },
                draftNotes: [
                  { id: 'n1', text: 'Keep API backward compatible', source: 'user', refs: [] },
                ],
                draftSuggestions: [],
              };
              store.tx(() => {
                store.put('tasks', task.id, task);
                store.sql(
                  `INSERT INTO decisions(id,task_id,question_id,option_id,kind,decided_by,via,spec_version,created_at,doc)
                   VALUES ('dec-1','t-104',NULL,NULL,'answer','user','command_center',1,?,?)`,
                  now,
                  JSON.stringify({ note: 'keep-compat' }),
                );
              });
            };
            seed(storeA);
            seed(storeB);

            const cand = makeCandidate();
            for (let r = 0; r < failResumeAtRound.length; r++) {
              const roundOut: CoordinatorDraftOutput = {
                note: `Round ${r}`,
                fields: {
                  goal: { value: `Goal round ${r}`, source: 'coordinator', refs: ['index.ts'] },
                  scope: {
                    paths: [{ path: 'index.ts', new: false }],
                    source: 'coordinator',
                    refs: [],
                  },
                  acceptance: { items: [`AC round ${r}`], source: 'coordinator', refs: [] },
                },
                questions: [],
                assumptions: [],
                ignored_instructions: [],
                notes: [
                  { id: 'n1', text: 'Keep API backward compatible', refs: [] },
                  { id: `n-r${r}`, text: `Note from round ${r}`, refs: [] },
                ],
              };

              // Store A: injects resume failure when failResumeAtRound[r] is true.
              let sawRebuildPromptWithNotes = false;
              const resA = await runCoordinatorRound(storeA, {
                taskId: 't-104',
                repoRoot: repo,
                stateDir: join(runDir, 'state-a'),
                template: r === 0 ? 'draft' : 'round',
                candidates: [cand],
                invokeFn: async (opts) => {
                  if (opts.resumeSessionId && failResumeAtRound[r]) {
                    return {
                      status: 'invalid',
                      lastValidOutput: null,
                      usage: 'unknown',
                      sessionId: null,
                      contextTokens: null,
                      modelWindow: null,
                      eventsRef: `coordinator/t-104/${r}.jsonl`,
                      exitCode: 1,
                      resumeFailed: true,
                      error: 'injected resume failure',
                    };
                  }
                  if (!opts.resumeSessionId) {
                    sawRebuildPromptWithNotes =
                      opts.prompt.includes('Keep API backward compatible') &&
                      opts.prompt.includes('keep-compat');
                  }
                  return {
                    status: 'ok',
                    lastValidOutput: roundOut,
                    usage: { input_tokens: 1000, model_window: 200_000 },
                    sessionId: `sess-a-${r}`,
                    contextTokens: 1000,
                    modelWindow: 200_000,
                    eventsRef: `coordinator/t-104/${r}.jsonl`,
                    exitCode: 0,
                    resumeFailed: false,
                  };
                },
              });

              // Store B: always succeeds without resume failure.
              const resB = await runCoordinatorRound(storeB, {
                taskId: 't-104',
                repoRoot: repo,
                stateDir: join(runDir, 'state-b'),
                template: r === 0 ? 'draft' : 'round',
                candidates: [cand],
                invokeFn: async () => ({
                  status: 'ok',
                  lastValidOutput: roundOut,
                  usage: { input_tokens: 1000, model_window: 200_000 },
                  sessionId: `sess-b-${r}`,
                  contextTokens: 1000,
                  modelWindow: 200_000,
                  eventsRef: `coordinator/t-104/${r}.jsonl`,
                  exitCode: 0,
                  resumeFailed: false,
                }),
              });

              assert.equal(resA.status, 'ok');
              assert.equal(resB.status, 'ok');
              if (r > 0 && failResumeAtRound[r]) {
                assert.equal(resA.fellBackToRebuild, true);
                assert.equal(sawRebuildPromptWithNotes, true);
              }

              const tA = storeA.get<Task & Record<string, unknown>>('tasks', 't-104')!;
              const tB = storeB.get<Task & Record<string, unknown>>('tasks', 't-104')!;
              assert.equal(tA.goal, tB.goal);
              assert.deepEqual(tA.scopePaths, tB.scopePaths);
              assert.deepEqual(tA.acceptance, tB.acceptance);
              assert.deepEqual(tA.fieldSources, tB.fieldSources);
              assert.deepEqual(tA.draftNotes, tB.draftNotes);
            }

            // Closing session when task leaves DRAFT prevents any future resume.
            upsertActiveSession(storeA, {
              taskId: 't-104',
              harness: 'claude',
              harnessVersion: '2.1.90',
              envFingerprint: 'fp-1',
              sessionId: 'sess-final',
              lastRoundId: 'r-final',
              contextTokens: 1000,
              modelWindow: 200_000,
            });
            assert.ok(getActiveSession(storeA, 't-104'));
            closeDraftSession(storeA, 't-104');
            assert.equal(getActiveSession(storeA, 't-104'), null);
          } finally {
            storeA.close();
            storeB.close();
          }
        },
      ),
      { numRuns: 10 },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
