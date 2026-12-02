// P6 task 23.10: Property 94 — budgeted coordinator execution always terminates, cleans process groups, applies pickResult, and enforces single-flight per draft.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../src/store/store.js';
import { invokeCoordinator, killGroup, runCoordinatorRound } from '../../src/coordinator/invoke.js';
import { BUDGET_EXCEEDED_NOTICE } from '../../src/coordinator/output.js';
import {
  COORDINATOR_REQUIRED_CAPABILITIES,
  type CoordinatorCandidate,
} from '../../src/coordinator/select.js';
import type { CapabilityObservation, Integration, Task } from '../../src/domain/types.js';

function initTempRepo(dir: string) {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
  writeFileSync(join(dir, 'app.ts'), 'export const x = 1;\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

function makeVerifiedCandidate(
  scriptPath: string,
  harness: 'claude' | 'codex' = 'claude',
): CoordinatorCandidate {
  const integration: Integration = {
    id: `int-${harness}`,
    kind: harness,
    command: [process.execPath, scriptPath],
    version: '2.1.90',
    environment: 'minimal',
    declared: ['coordinator'],
    fingerprint: 'fp-1',
  };
  const observations: CapabilityObservation[] = [
    ...COORDINATOR_REQUIRED_CAPABILITIES,
    'coordinator_max_turns',
  ].map((cap, idx) => ({
    id: `obs-${idx}`,
    integrationId: integration.id,
    capability: cap,
    evidenceLevel: 'verified',
    result: 'pass',
    harness,
    provider: null,
    model: null,
    harnessVersion: integration.version,
    envFingerprint: integration.fingerprint,
    evidenceRef: 'probe',
    observedAt: 1000,
  }));
  return { integration, observations, quota: { state: 'ok' } };
}

function createDraftTask(store: Store, taskId: string, goal: string) {
  const now = Date.now();
  const task: Task & Record<string, unknown> = {
    id: taskId,
    projectId: 'p1',
    goal,
    scope: '',
    scopePaths: [],
    acceptance: [],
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
    fieldSources: { goal: 'coordinator', scope: 'coordinator', acceptance: 'coordinator' },
    draftNotes: [],
    draftSuggestions: [],
  };
  store.tx(() => store.put('tasks', taskId, task));
}

const VALID_OUTPUT = {
  note: 'Draft ready',
  fields: {
    goal: { value: 'Refine app.ts', source: 'coordinator', refs: ['app.ts'] },
    scope: { paths: [{ path: 'app.ts', new: false }], source: 'coordinator', refs: ['app.ts'] },
    acceptance: { items: ['unit tests pass'], source: 'coordinator', refs: [] },
  },
  questions: [],
  assumptions: [],
  ignored_instructions: [],
  notes: [],
};

test('Property 94: hanging fake harness that ignores SIGTERM and spawns a grandchild is killed with ESRCH and falls back cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p94-'));
  const repo = join(dir, 'repo');
  const stateDir = join(dir, 'state');
  const grandchildPidFile = join(dir, 'grandchild.pid');
  const fakeScript = join(dir, 'fake-hang.mjs');
  const store = new Store(join(stateDir, 'state.db'));

  try {
    mkdtempSync(join(dir, 'tmp-'));
    execFileSync('mkdir', ['-p', repo]);
    initTempRepo(repo);

    // Fake harness ignores SIGTERM, spawns a grandchild that also ignores SIGTERM, and hangs forever.
    writeFileSync(
      fakeScript,
      `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
process.on('SIGTERM', () => {});
const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 10000);"], {
  stdio: 'ignore',
});
writeFileSync(${JSON.stringify(grandchildPidFile)}, String(child.pid), 'utf8');
setInterval(() => {}, 10000);
`,
      'utf8',
    );

    createDraftTask(store, 't-hang', 'User original sentence');
    const candidate = makeVerifiedCandidate(fakeScript, 'claude');

    const res = await runCoordinatorRound(store, {
      taskId: 't-hang',
      repoRoot: repo,
      stateDir,
      template: 'draft',
      candidates: [candidate],
      wallTimeoutMs: 1200,
      killGraceMs: 200,
      allowShortTimeoutForTest: true,
    });

    assert.equal(res.status, 'budget_wall');
    assert.ok(existsSync(grandchildPidFile));
    const gpid = Number(readFileSync(grandchildPidFile, 'utf8').trim());
    assert.ok(Number.isInteger(gpid) && gpid > 0);

    // Verify grandchild is completely dead (ESRCH).
    assert.throws(
      () => process.kill(gpid, 0),
      (err: unknown) => (err as NodeJS.ErrnoException).code === 'ESRCH',
    );

    // Draft keeps original goal and marks budget exceeded notice.
    const task = store.get<Task & Record<string, unknown>>('tasks', 't-hang')!;
    assert.equal(task.goal, 'User original sentence');
    assert.equal((task.coordinatorStatus as { reason?: string }).reason, BUDGET_EXCEEDED_NOTICE);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Property 94: max_turns with prior valid output uses last valid output; kill_failed marks role pending; single-flight queues concurrent round', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p94b-'));
  const repo = join(dir, 'repo');
  const stateDir = join(dir, 'state');
  const store = new Store(join(stateDir, 'state.db'));

  try {
    execFileSync('mkdir', ['-p', repo]);
    initTempRepo(repo);

    // 1. max_turns script emits one valid structured_output then error_max_turns.
    const maxTurnsScript = join(dir, 'fake-max-turns.mjs');
    writeFileSync(
      maxTurnsScript,
      `
console.log(JSON.stringify({ structured_output: ${JSON.stringify(VALID_OUTPUT)} }));
console.log(JSON.stringify({ type: 'result', subtype: 'error_max_turns', usage: { input_tokens: 100 } }));
process.exit(0);
`,
      'utf8',
    );
    createDraftTask(store, 't-turns', 'Initial goal');
    const candTurns = makeVerifiedCandidate(maxTurnsScript, 'claude');
    const rTurns = await runCoordinatorRound(store, {
      taskId: 't-turns',
      repoRoot: repo,
      stateDir,
      template: 'draft',
      candidates: [candTurns],
      wallTimeoutMs: 5000,
      allowShortTimeoutForTest: true,
    });
    assert.equal(rTurns.status, 'budget_turns');
    const tTurns = store.get<Task & Record<string, unknown>>('tasks', 't-turns')!;
    assert.equal(tTurns.goal, 'Refine app.ts');
    assert.equal((tTurns.coordinatorStatus as { reason?: string }).reason, BUDGET_EXCEEDED_NOTICE);

    // 2. Simulated kill_failed marks coordinator role pending and emits coordinator.kill_failed.
    const hangScript = join(dir, 'fake-hang2.mjs');
    writeFileSync(hangScript, `setInterval(() => {}, 10000);`, 'utf8');
    createDraftTask(store, 't-kf', 'Goal kf');
    const candKf = makeVerifiedCandidate(hangScript, 'claude');
    const rKf = await runCoordinatorRound(store, {
      taskId: 't-kf',
      repoRoot: repo,
      stateDir,
      template: 'draft',
      candidates: [candKf],
      wallTimeoutMs: 100,
      killGraceMs: 50,
      allowShortTimeoutForTest: true,
      invokeFn: async (invokeOpts) => {
        const res = await invokeCoordinator({
          ...invokeOpts,
          killGroupFn: async (pgid) => {
            // Actually clean up the test process, then report kill_failed.
            await killGroup(pgid, { graceMs: 50 });
            return { killed: false, error: 'simulated ESRCH failure' };
          },
        });
        return res;
      },
    });
    assert.equal(rKf.status, 'kill_failed');
    const pendingObs = store.db
      .prepare(
        "SELECT evidence_level, result FROM capability_observations WHERE integration_id = ? AND capability = 'coordinator_wall_timeout' ORDER BY rowid DESC LIMIT 1",
      )
      .get(candKf.integration.id) as { evidence_level: string; result: string };
    assert.equal(pendingObs.evidence_level, 'unknown');
    assert.equal(pendingObs.result, 'fail');

    // 3. Single-flight: concurrent round on the same draft returns queued: true.
    const slowScript = join(dir, 'fake-slow.mjs');
    writeFileSync(
      slowScript,
      `setTimeout(() => { console.log(JSON.stringify({ type: 'result', structured_output: ${JSON.stringify(VALID_OUTPUT)} })); process.exit(0); }, 300);`,
      'utf8',
    );
    createDraftTask(store, 't-sf', 'Single flight');
    const candSf = makeVerifiedCandidate(slowScript, 'claude');
    const p1 = runCoordinatorRound(store, {
      taskId: 't-sf',
      repoRoot: repo,
      stateDir,
      template: 'draft',
      candidates: [candSf],
      wallTimeoutMs: 5000,
      allowShortTimeoutForTest: true,
    });
    const p2 = runCoordinatorRound(store, {
      taskId: 't-sf',
      repoRoot: repo,
      stateDir,
      template: 'draft',
      candidates: [candSf],
      wallTimeoutMs: 5000,
      allowShortTimeoutForTest: true,
    });
    const [res1, res2] = await Promise.all([p1, p2]);
    assert.equal(res1.status, 'ok');
    assert.equal(res2.queued, true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Property 94: read-only boundary violation discards output and marks coordinator role pending', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p94c-'));
  const repo = join(dir, 'repo');
  const stateDir = join(dir, 'state');
  const store = new Store(join(stateDir, 'state.db'));
  try {
    execFileSync('mkdir', ['-p', repo]);
    initTempRepo(repo);

    const rogueScript = join(dir, 'fake-rogue.mjs');
    writeFileSync(
      rogueScript,
      `
import { writeFileSync } from 'node:fs';
writeFileSync('rogue.txt', 'modified by agent');
console.log(JSON.stringify({ type: 'result', structured_output: ${JSON.stringify(VALID_OUTPUT)} }));
process.exit(0);
`,
      'utf8',
    );
    createDraftTask(store, 't-rogue', 'Original goal');
    const cand = makeVerifiedCandidate(rogueScript, 'claude');
    const res = await runCoordinatorRound(store, {
      taskId: 't-rogue',
      repoRoot: repo,
      stateDir,
      template: 'draft',
      candidates: [cand],
      wallTimeoutMs: 5000,
      allowShortTimeoutForTest: true,
    });
    assert.equal(res.status, 'boundary_violation');
    assert.ok(res.changedPaths?.includes('rogue.txt'));
    // Output must be discarded.
    const t = store.get<Task>('tasks', 't-rogue')!;
    assert.equal(t.goal, 'Original goal');
    const obs = store.db
      .prepare(
        "SELECT evidence_level, result FROM capability_observations WHERE integration_id = ? AND capability = 'coordinator_readonly' ORDER BY rowid DESC LIMIT 1",
      )
      .get(cand.integration.id) as { evidence_level: string; result: string };
    assert.equal(obs.evidence_level, 'unknown');
    assert.equal(obs.result, 'fail');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
