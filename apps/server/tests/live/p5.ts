/**
 * Explicit P5 real-harness probes and samples; never imported by npm test. Every run uses fresh
 * repositories under work/p0/p5-<mode>-<time>/ and the integrations already registered in --state
 * (register and certify them with `npm run certify:live` first).
 *
 *   npm run p5:live -- structured --state <dir> [--only claude,codex,dsh]
 *   npm run p5:live -- multiturn  --state <dir> [--only claude,dsh]
 *   npm run p5:live -- samples    --state <dir> --developers dsh,codex,claude --reviewers claude,dsh,codex [--count 17]
 *
 * structured  10.1: ordinary reviewer worker (Claude --json-schema, Codex turn/start.outputSchema).
 *             ACP integrations have no native channel and are recorded inconclusive.
 * multiturn   10.3: a first round that omits a field, then a correction in the same session.
 * samples     10.4: real tasks through the full workflow; reviews by real harnesses are samples.
 * Each external process has a total timeout and is killed with its process group.
 */
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { fingerprintMatches } from '../../src/domain/integration.js';
import { resolve } from 'node:path';
import { Store } from '../../src/store/store.js';
import { Core } from '../../src/core/core.js';
import { NativeDriver } from '../../src/agents/native-driver.js';
import { Registry } from '../../src/agents/registry.js';
import { Workspaces, git } from '../../src/workspace/workspace.js';
import { Reviews, treeDigest } from '../../src/workflow/reviews.js';
import { Workflow } from '../../src/workflow/workflow.js';
import {
  correctionMessage,
  reviewOutputSchema,
  validateReport,
} from '../../src/workflow/review-contract.js';
import { reviewMetrics } from '../../src/workflow/metrics.js';
import { taskAcceptanceIds } from '../../src/domain/acceptance.js';
import type { Review, Task } from '../../src/domain/types.js';

const [mode, ...rest] = process.argv.slice(2);
const option = (name: string) => {
  const i = rest.indexOf(name);
  return i >= 0 ? rest[i + 1] : undefined;
};
const stateArg = option('--state');
if (!['structured', 'multiturn', 'samples'].includes(mode ?? '') || !stateArg) {
  console.error('Usage: p5 structured|multiturn|samples --state <dir> [options]');
  process.exit(2);
}
const state = resolve(stateArg);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const lab = resolve('work/p0', `p5-${mode}-${stamp}`);
mkdirSync(lab, { recursive: true });
const python = process.env.BATON_PYTHON ?? resolve('work/p0/venv/bin/python');
const worker = resolve('packages/harness/runtime/worker.py');
const store = new Store(resolve(state, 'control.sqlite'));
const registry = new Registry(store);
const artifacts = resolve(state, 'artifacts');
const results: Record<string, unknown>[] = [];
const record = (item: Record<string, unknown>) => {
  results.push(item);
  writeFileSync(
    resolve(lab, 'results.json'),
    JSON.stringify({ mode, state, lab, node: process.version, results }, null, 2),
  );
  console.log(JSON.stringify(item));
};
const factory = (id: string) =>
  new NativeDriver(resolve(state, 'native'), registry.get(id), python, worker);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const list = (name: string, fallback: string) =>
  (option(name) ?? fallback).split(',').filter(Boolean);

function repo(label: string) {
  const dir = resolve(lab, label);
  mkdirSync(dir);
  git(dir, ['init', '-q']);
  writeFileSync(
    resolve(dir, 'calc.py'),
    'def add(a,b):\n    return a-b\ndef multiply(a,b):\n    return a+b\n',
  );
  git(dir, ['add', 'calc.py']);
  git(dir, [
    '-c',
    'user.name=Baton fixture',
    '-c',
    'user.email=baton@example.invalid',
    'commit',
    '-qm',
    'test: add p5 fixture',
  ]);
  return dir;
}
const acceptance = [
  'add(2,3) == 5 and add(-2,1) == -1',
  'multiply(2,3) == 6 and multiply(-2,3) == -6',
];
const check = [
  '/usr/local/bin/python3',
  '-B',
  '-c',
  'from calc import add,multiply; assert add(2,3)==5; assert add(-2,1)==-1; assert multiply(2,3)==6; assert multiply(-2,3)==-6',
];

async function structured() {
  for (const id of list('--only', 'claude,codex')) {
    const integration = registry.get(id);
    if (!fingerprintMatches(integration))
      throw new Error('Refresh the integration fingerprint before probing ' + id);
    let outcome: 'pass' | 'fail' | 'unknown' = 'unknown';
    let detail: Record<string, unknown> = { reason: 'ACP uses prompt-only review' };
    if (integration.kind !== 'acp') {
      const probeStore = new Store(resolve(lab, id + '.sqlite'));
      const driver = new NativeDriver(resolve(lab, 'native-' + id), integration, python, worker);
      try {
        const core = new Core(probeStore, driver);
        const cwd = repo('structured-' + id);
        core.policy(id, 'isolated structured review probe', [cwd], ['launch', 'deliver']);
        const task = core.create({
          projectId: id,
          workspace: cwd,
          goal: 'Review calc.py addition',
          scope: 'calc.py',
          acceptance: ['add returns the sum of its arguments'],
        });
        core.queue(task.id);
        const expected = {
          candidateId: 'probe-candidate',
          specVersion: task.specVersion,
          acceptanceIds: taskAcceptanceIds(task),
          previous: [],
          requireRedlines: true,
        };
        driver.context =
          'Review calc.py. Report candidate_id probe-candidate, cover AC-1 and all four redlines, with empty rechecks and change_trace.';
        driver.execution = {
          workspace: cwd,
          role: 'reviewer',
          reviewOutputSchema: reviewOutputSchema(expected),
        };
        const before = treeDigest(cwd);
        core.launch(task.id);
        const runId = core.task(task.id).activeRun!;
        core.step();
        await waitFor(
          () => !!driver.job(runId)?.rounds?.length || driver.job(runId)?.state === 'stopped',
          driver,
          core,
          195_000,
        );
        driver.closeInput(runId);
        await waitFor(() => driver.job(runId)?.state === 'stopped', driver, core, 30_000);
        const job = driver.job(runId);
        const validation = validateReport(job?.answer ?? '', expected);
        const unchanged = treeDigest(cwd) === before;
        outcome =
          job?.success &&
          job.cleanup?.quiescent &&
          job.readonlyEvidence?.denied &&
          unchanged &&
          validation.ok
            ? 'pass'
            : job?.success
              ? 'fail'
              : 'unknown';
        detail = {
          runId,
          errors: validation.errors.map((e) => e.field),
          failureKind: job?.failureKind,
          readonly: job?.readonlyEvidence?.denied,
          unchanged,
          quiescent: job?.cleanup?.quiescent,
        };
      } finally {
        driver.close();
        probeStore.close();
      }
    }
    store.tx(() => {
      if (
        registry.get(id).fingerprint !== integration.fingerprint ||
        !fingerprintMatches(integration)
      )
        throw new Error('Integration changed during probe: ' + id);
      registry.observe(id, 'structured_output', outcome, 'p5-structured:' + lab + ':' + id);
    });
    record({
      case: 'structured_output',
      harness: id,
      version: integration.version,
      fingerprint: integration.fingerprint,
      result: outcome === 'unknown' ? 'inconclusive' : outcome,
      ...detail,
    });
  }
}

/** A task in REVIEW with a frozen candidate, for probes that need a reviewer session. */
function reviewTarget(core: Core, label: string) {
  const r = repo(label);
  const cwd = new Workspaces(core, artifacts).create(r, resolve(lab, label + '-worktree'));
  const project = 'baton-p5-' + label;
  core.policy(project, 'authorized isolated P5 probe', [cwd], ['launch', 'deliver']);
  const t = core.create({
    projectId: project,
    goal: 'Implement correct add and multiply in calc.py.',
    scope: 'calc.py only',
    acceptance,
    workspace: cwd,
  });
  core.queue(t.id);
  core.advance(t.id, 'IMPLEMENT');
  core.advance(t.id, 'VERIFY', false);
  core.advance(t.id, 'REVIEW');
  const c = new Workspaces(core, artifacts).freeze(t.id, true);
  return { task: core.task(t.id), candidate: c };
}
async function waitFor(fn: () => boolean, driver: NativeDriver, core: Core, ms: number) {
  const deadline = Date.now() + ms;
  while (!fn() && Date.now() < deadline) {
    await sleep(300);
    driver.ensureSupervisors();
    core.recover();
    core.step();
  }
  return fn();
}
async function multiturn() {
  for (const id of list('--only', 'claude')) {
    const driver = factory(id),
      core = new Core(store, driver),
      reviews = new Reviews(core, driver, artifacts);
    try {
      const { task, candidate } = reviewTarget(core, 'multiturn-' + id);
      const snapshot = reviews.prepare(candidate.id);
      const packet = JSON.parse(reviews.packet(candidate.id));
      // First round deliberately incomplete: the reviewer is told to leave out candidate_id.
      delete packet.responseContract.candidate_id;
      delete packet.binding;
      packet.bindingReminder = 'For this first answer only, omit the candidate_id field entirely.';
      driver.context = JSON.stringify(packet);
      driver.execution = { workspace: snapshot.workspace, role: 'reviewer' };
      if (core.task(task.id).status !== 'QUEUED') core.retry(task.id);
      core.launch(task.id);
      const runId = core.task(task.id).activeRun!;
      core.step();
      const expected = {
        candidateId: candidate.id,
        specVersion: candidate.specVersion,
        acceptanceIds: taskAcceptanceIds(core.task(task.id)),
        previous: [],
      };
      const first = await waitFor(
        () => (driver.job(runId)?.rounds?.length ?? 0) >= 1 && !!driver.job(runId)?.awaiting,
        driver,
        core,
        210_000,
      );
      const r1 = first ? validateReport(driver.job(runId)!.rounds![0].answer, expected) : null;
      let r2: ReturnType<typeof validateReport> | null = null;
      if (first && r1 && !r1.ok) {
        driver.correct(runId, `probe-correct:${runId}`, correctionMessage(r1.errors, expected));
        const second = await waitFor(
          () => (driver.job(runId)?.rounds?.length ?? 0) >= 2,
          driver,
          core,
          150_000,
        );
        if (second) r2 = validateReport(driver.job(runId)!.rounds![1].answer, expected);
      }
      driver.closeInput(runId);
      await waitFor(() => !core.task(task.id).activeRun, driver, core, 60_000);
      const j = driver.job(runId);
      const unchanged = treeDigest(snapshot.workspace) === snapshot.hash;
      const outcome =
        !first || !r1
          ? 'unknown'
          : r1.ok
            ? 'unknown'
            : r2?.ok && unchanged && j?.cleanup?.quiescent
              ? 'pass'
              : 'fail';
      const o = registry.observe(id, 'review_multiturn', outcome, `p5-multiturn:${runId}`, {
        model: j?.model ?? null,
      });
      record({
        case: 'review_multiturn',
        harness: id,
        runId,
        sessionId: j?.sessionId,
        rounds: j?.rounds?.length ?? 0,
        firstRoundErrors: r1?.errors.map((e) => e.field),
        secondRoundOk: r2?.ok ?? null,
        snapshotUnchanged: unchanged,
        quiescent: j?.cleanup?.quiescent ?? null,
        result: o.result,
        note: r1?.ok ? 'reviewer ignored the instruction to omit a field; inconclusive' : undefined,
      });
    } catch (e) {
      record({
        case: 'review_multiturn',
        harness: id,
        result: 'error',
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      driver.close();
    }
  }
}

async function samples() {
  const developers = list('--developers', 'codex,claude');
  const reviewers = list('--reviewers', 'claude,codex');
  const count = Number(option('--count') ?? 17);
  const workflow = new Workflow(store, factory, artifacts);
  for (let n = 0; n < count; n++) {
    const developer = developers[n % developers.length];
    const d = factory(developer),
      core = new Core(store, d);
    let task: Task;
    try {
      const r = repo(`sample-${n}-${developer}`);
      const cwd = new Workspaces(core, artifacts).create(r, resolve(lab, `sample-${n}-worktree`));
      const project = 'baton-p5-samples';
      core.policy(project, 'authorized isolated P5 samples', [cwd], ['launch', 'deliver']);
      task = core.create({
        projectId: project,
        goal: 'Implement correct add and multiply in calc.py. Preserve signatures; modify only calc.py. Do not commit.',
        scope: 'calc.py only',
        acceptance,
        workspace: cwd,
      });
    } finally {
      d.close();
    }
    workflow.configure(task.id, {
      developer,
      reviewers,
      humanRequired: false,
      checks: [{ id: 'calc', argv: check, timeoutMs: 60_000 }],
    });
    const deadline = Date.now() + 20 * 60_000;
    let t = task;
    while (Date.now() < deadline) {
      try {
        t = workflow.tick(task.id);
      } catch (e) {
        record({
          case: 'sample-error',
          n,
          taskId: task.id,
          error: e instanceof Error ? e.message : String(e),
        });
        break;
      }
      if (
        ['DONE', 'FAILED', 'CANCELLED', 'WAITING_INPUT', 'PAUSED'].includes(t.status) &&
        !t.activeRun
      )
        break;
      await sleep(500);
    }
    const reviewsOf = store.all<Review>('reviews').filter((r) => r.taskId === task.id);
    const reassigned = store.db
      .prepare("SELECT body FROM events WHERE task_id=? AND kind='task.reassigned'")
      .all(task.id);
    const question = store
      .all<{ taskId: string; status: string; question: string }>('requests')
      .find((q) => q.taskId === task.id && q.status === 'open')?.question;
    record({
      case: 'sample',
      n,
      taskId: task.id,
      developer: workflow.get(task.id).developer,
      status: t.status,
      reassigned: reassigned.length,
      blocked: t.status === 'WAITING_INPUT' ? question?.slice(0, 300) : undefined,
      reviews: reviewsOf.map((r) => ({
        id: r.id,
        harness: r.harness,
        model: r.model,
        real: r.real,
        firstRoundValid: r.firstRoundValid,
        corrections: r.corrections,
        correctionPath: r.correctionPath,
        finalValid: r.finalValid,
        verdict: r.output?.verdict ?? null,
      })),
    });
  }
  const m = reviewMetrics(store);
  record({
    case: 'metrics',
    reviewContract: m.reviewContract.overall,
    correctionSuccess: m.correctionSuccess,
    byHarness: m.reviewContract.byHarness,
  });
}

try {
  realpathSync(state);
  if (mode === 'structured') await structured();
  else if (mode === 'multiturn') await multiturn();
  else await samples();
} finally {
  store.close();
}
