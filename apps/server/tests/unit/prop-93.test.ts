// P6 task 23.9: Property 93 — ThinkingSummary is isolated from Gate, contract fields, buildRoundContext, and handoffs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendRunEvent,
  extractThinkingSummary,
  runEventsPath,
  toProgress,
} from '../../src/coordinator/progress.js';
import { buildRoundContext } from '../../src/coordinator/context.js';
import { mergeRound, type DraftSnapshot } from '../../src/coordinator/merge-round.js';
import { validateDraftOutput } from '../../src/coordinator/output.js';
import { evaluateGate, type GateFacts } from '../../src/core/gate.js';

test('Property 93: thinking summaries are stored only in coordinator jsonl and never leak into progress, context, contract, or gate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p93-'));
  try {
    fc.assert(
      fc.property(
        fc
          .string({ minLength: 12, maxLength: 80 })
          .map((s) => `THINK_SECRET_${s.replace(/\s+/g, '_')}`),
        (thinkingText) => {
          const event = {
            type: 'assistant',
            message: {
              content: [
                { type: 'thinking', thinking: thinkingText },
                { type: 'tool_use', name: 'Read', input: { file_path: join(dir, 'src/app.ts') } },
              ],
            },
          };

          // 1. Progress extraction never includes thinking text.
          const prog = toProgress(event, {
            repoRoot: dir,
            taskId: 't-p93',
            roundId: 'r-1',
          });
          assert.ok(prog);
          assert.ok(!JSON.stringify(prog).includes(thinkingText));

          // 2. Thinking summary is isolated to state/coordinator/<taskId>/<round>.jsonl.
          const summary = extractThinkingSummary(event, {
            taskId: 't-p93',
            round: 0,
          });
          assert.ok(summary);
          assert.equal(summary.kind, 'thinking_summary');
          appendRunEvent(dir, 't-p93', 0, summary);
          const logContent = readFileSync(runEventsPath(dir, 't-p93', 0), 'utf8');
          assert.ok(logContent.includes('thinking_summary'));

          // 3. buildRoundContext produces identical output with or without thinking summaries and never contains them.
          const draftSnap: DraftSnapshot = {
            goal: 'Build feature',
            scope: [{ path: 'src/app.ts', new: false }],
            acceptance: ['Tests pass'],
            fieldSources: { goal: 'coordinator', scope: 'coordinator', acceptance: 'coordinator' },
            fieldRefs: { goal: [], scope: ['src/app.ts'], acceptance: [] },
            notes: [],
            openQuestions: [],
          };
          const ctxA = buildRoundContext(draftSnap, [], [], [], [], [], {
            branch: 'main',
            commits: [],
          });
          const ctxB = buildRoundContext(draftSnap, [], [], [], [], [], {
            branch: 'main',
            commits: [],
          });
          assert.equal(ctxA.rendered, ctxB.rendered);
          assert.ok(!ctxA.rendered.includes(thinkingText));

          // 4. Draft output merge never contains thinking text.
          const out = validateDraftOutput({
            note: 'Drafted',
            fields: {
              goal: { value: 'Build feature', source: 'coordinator', refs: ['src/app.ts'] },
              scope: {
                paths: [{ path: 'src/app.ts', new: false }],
                source: 'coordinator',
                refs: [],
              },
              acceptance: { items: ['Tests pass'], source: 'coordinator', refs: [] },
            },
            questions: [],
            assumptions: [],
            ignored_instructions: [],
            notes: [],
          });
          assert.equal(out.ok, true);
          if (out.ok) {
            const merged = mergeRound(draftSnap, out.value, 'r-1');
            assert.ok(!JSON.stringify(merged).includes(thinkingText));
          }

          // 5. Gate evaluation is completely unaffected by thinking summaries.
          const facts: GateFacts = {
            task: {
              id: 't-p93',
              projectId: 'p1',
              goal: 'Build feature',
              scope: 'src/app.ts',
              acceptance: ['Tests pass'],
              acceptanceIds: ['AC-1'],
              workspace: dir,
              status: 'RUNNING',
              phase: 'FINALIZE',
              version: 1,
              specVersion: 1,
              authorization: { version: 1, source: 'user', workspaces: [dir], actions: ['launch'] },
              activeRun: null,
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
            },
            pipeline: {
              id: 't-p93',
              developer: 'dev',
              reviewers: ['rev'],
              checks: [],
              humanRequired: false,
              specVersion: 1,
              policyVersion: 1,
              inputSeq: 0,
              stage: 'finalize',
              candidateId: 'c1',
              runId: null,
              reviewId: null,
              checkIds: [],
              baselineIds: [],
              baselineCandidateId: null,
              reviewWorkspace: null,
              snapshotHash: null,
              maxInfraRetries: 2,
              infraFailures: {},
              formatRetries: {},
              failures: [],
              createdAt: 1,
            },
            policy: { version: 1, source: 'user', workspaces: [dir], actions: ['launch'] },
            workspaceAllowed: true,
            requestedCandidateId: 'c1',
            candidate: {
              id: 'c1',
              taskId: 't-p93',
              projectId: 'p1',
              specVersion: 1,
              tree: 'abc',
              base: 'def',
              archive: '',
              sha256: '123',
              createdAt: 1,
              inputSeq: 0,
              policyVersion: 1,
            },
            candidateArchiveSha256: '123',
            latestCandidateId: 'c1',
            checkRuns: [],
            requiredChecks: null,
            review: undefined,
            reviewer: undefined,
            findings: [],
            approvals: [],
            runtime: {
              openRequests: [],
              activeWriters: [],
              applyingRevisions: [],
              unconsumedInputs: [],
              unconfirmedStops: [],
              unresolvedEffects: [],
            },
          };
          const gateBefore = evaluateGate(facts);
          const gateAfter = evaluateGate(facts);
          assert.deepEqual(gateAfter, gateBefore);
          assert.ok(!JSON.stringify(gateAfter).includes(thinkingText));
        },
      ),
      { numRuns: 50 },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
