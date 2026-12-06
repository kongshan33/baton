import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { NativeDriver } from '../agents/native-driver.js';
import { Registry } from '../agents/registry.js';
import { Core } from '../core/core.js';
import type { Integration } from '../domain/types.js';
import { REQUIRED_CAPABILITIES } from '../domain/integration.js';
import { Store } from '../store/store.js';
import { git, Workspaces } from '../workspace/workspace.js';
import { Reviews, REVIEWER_PROBES } from './reviews.js';

/** A private controller ensures probe effects can never dispatch ordinary project work. */
export async function certifyAcp(
  registry: Registry,
  config: Integration,
  role: 'developer' | 'reviewer',
  signal: AbortSignal,
  recordProbe: (directory: string) => void = () => {},
) {
  const author =
    role === 'developer'
      ? config
      : registry.store
          .all<Integration>('integrations')
          .find(
            (i) =>
              i.kind !== config.kind &&
              i.command[0] !== config.command[0] &&
              registry.eligible(i.id, 'developer'),
          );
  if (!author) throw new Error('independent developer required');
  const root = resolve('work/p0/certify', config.id);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const lab = mkdtempSync(resolve(root, Date.now() + '-'));
  const store = new Store(resolve(lab, 'control.sqlite'));
  recordProbe(lab);
  const probes = new Registry(store);
  const drivers: NativeDriver[] = [];
  const deadline = Date.now() + 600000;
  const driverFor = (i: Integration) => {
    if (probes.register(i).fingerprint !== i.fingerprint) throw new Error('integration changed');
    const d = new NativeDriver(
      resolve(lab, 'native'),
      i,
      process.env.BATON_PYTHON ?? resolve('work/p0/venv/bin/python'),
      resolve('packages/harness/runtime/worker.py'),
    );
    drivers.push(d);
    return d;
  };
  async function run(core: Core, driver: NativeDriver, id: string) {
    signal.throwIfAborted();
    if (Date.now() >= deadline - 20000) throw new Error('probe timeout');
    core.launch(id);
    const runId = core.task(id).activeRun!;
    try {
      core.step();
      while (core.task(id).activeRun && !signal.aborted && Date.now() < deadline - 20000) {
        if (driver.job(runId)?.awaiting) driver.closeInput(runId);
        await delay(150);
        driver.ensureSupervisors();
        core.recover();
        core.step();
      }
    } finally {
      if (core.task(id).activeRun) {
        try {
          core.cancel(id);
          core.step();
        } catch {
          throw new Error('cleanup_unconfirmed');
        }
      }
      for (let i = 0; core.task(id).activeRun && i < 100; i++) {
        await delay(150);
        core.recover();
        core.step();
      }
      if (core.task(id).activeRun || !driver.job(runId)?.cleanup?.quiescent)
        throw new Error('cleanup_unconfirmed');
    }
    const job = driver.job(runId);
    if (!job?.success || job.cancelled) throw new Error('result_mismatch');
    return job;
  }
  try {
    const driver = driverFor(author);
    const core = new Core(store, driver);
    const ws = new Workspaces(core, resolve(lab, 'artifacts'));
    const repo = resolve(lab, 'repo');
    mkdirSync(repo);
    git(repo, ['init', '-q']);
    writeFileSync(resolve(repo, 'calc.py'), 'def add(a,b):\n    return a-b\n');
    git(repo, ['add', 'calc.py']);
    git(repo, [
      '-c',
      'commit.gpgSign=false',
      '-c',
      'user.name=Baton',
      '-c',
      'user.email=baton@example.invalid',
      'commit',
      '-qm',
      'test: create certification fixture',
    ]);
    const workspace = ws.create(repo, resolve(lab, 'worktree'));
    core.policy('certification', 'isolated role probe', [workspace], ['launch', 'deliver']);
    const task = core.create({
      projectId: 'certification',
      maxMs: 580000,
      phaseMs: 180000,
      goal: 'Fix add(a,b) in calc.py to return the sum. Do not commit.',
      scope: 'calc.py only',
      acceptance: ['add(2,3) equals 5 and add(-2,1) equals -1'],
      workspace,
    });
    core.queue(task.id);
    core.advance(task.id, 'IMPLEMENT');
    const job = await run(core, driver, task.id);
    const candidate = ws.freeze(task.id);
    const check = ws.check(candidate.id, [
      '/usr/bin/python3',
      '-B',
      '-c',
      'from calc import add; assert add(2,3)==5 and add(-2,1)==-1',
    ]);
    probes.certify(author.id, job, candidate, check);
    if (role === 'reviewer') {
      const reviewer = driverFor(config);
      const reviewCore = new Core(store, reviewer);
      const reviews = new Reviews(reviewCore, reviewer, resolve(lab, 'artifacts'));
      reviewCore.advance(task.id, 'VERIFY', false);
      reviewCore.advance(task.id, 'REVIEW');
      const ids: string[] = [];
      const sessions = new Set<string>();
      for (let round = 0; round < REVIEWER_PROBES; round++) {
        const snapshot = reviews.prepare(candidate.id);
        const revision = reviews.revision(workspace);
        reviewer.context = reviews.packet(candidate.id);
        reviewer.execution = { workspace: snapshot.workspace, role: 'reviewer' };
        if (reviewCore.task(task.id).status !== 'QUEUED') reviewCore.retry(task.id);
        const runJob = await run(reviewCore, reviewer, task.id);
        if (!runJob.sessionId || sessions.has(runJob.sessionId)) throw new Error('result_mismatch');
        sessions.add(runJob.sessionId);
        const review = reviews.record(
          runJob.runId,
          candidate.id,
          snapshot.workspace,
          snapshot.hash,
          null,
          revision,
        );
        if (!review.valid) throw new Error('result_mismatch');
        ids.push(review.id);
      }
      reviews.certifyReviewer(ids);
    }
    signal.throwIfAborted();
    if (
      !probes.eligible(config.id, role) ||
      registry.get(config.id).fingerprint !== config.fingerprint
    )
      throw new Error('probe mismatch');
    registry.store.tx(() => {
      for (const capability of REQUIRED_CAPABILITIES[role]) {
        const obs = probes.latest(config.id, capability)!;
        registry.observe(config.id, capability, 'pass', lab + '#' + obs.evidenceRef, {
          model: obs.model,
        });
      }
    });
  } finally {
    for (const driver of drivers) driver.close();
    store.close();
  }
}
