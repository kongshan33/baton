/**
 * Explicit real-model certification into a chosen state directory; never imported by npm test.
 *
 *   npm run certify:live -- --state <dir> [--only codex,claude,dsh] [--reviewers claude,dsh,codex]
 *
 * Registers each harness with the version its binary reports, then proves roles with real runs in
 * disposable repositories under work/p0/certify-<time>/:
 * - developer (all): edit, stop confirmation, frozen candidate, independent check;
 * - reviewer (each of --reviewers, default claude): three consecutive first-round valid read-only
 *   reviews of another harness's candidate, each in a fresh session (R2.12).
 * Integrations that already hold a role with their current fingerprint are not probed again.
 * Probe tasks are recorded in the state directory under projects named `baton-certify-*`.
 */
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Store } from '../../src/store/store.js';
import { Core } from '../../src/core/core.js';
import type { Candidate, Integration, Review, Task } from '../../src/domain/types.js';
import { NativeDriver } from '../../src/agents/native-driver.js';
import { Registry } from '../../src/agents/registry.js';
import { Workspaces, git } from '../../src/workspace/workspace.js';
import { REVIEWER_PROBES, Reviews } from '../../src/workflow/reviews.js';
const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const stateArg = option('--state');
if (!stateArg) {
  console.error('Usage: certify --state <dir> [--only codex,claude,dsh]');
  process.exit(2);
}
const state = resolve(stateArg);
const only = new Set((option('--only') ?? 'codex,claude,dsh').split(','));
const reviewerKinds = (option('--reviewers') ?? 'claude').split(',') as (
  | 'codex'
  | 'claude'
  | 'dsh'
  | 'antigravity'
)[];
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const lab = resolve('work/p0', 'certify-' + stamp);
mkdirSync(lab, { recursive: true });
mkdirSync(state, { recursive: true, mode: 0o700 });
const python = process.env.BATON_PYTHON ?? resolve('work/p0/venv/bin/python');
const worker = resolve('packages/harness/runtime/worker.py');
type Kind = 'codex' | 'claude' | 'dsh' | 'antigravity';
const launchers: Record<Kind, string> = {
  codex: process.env.BATON_CODEX ?? '/Users/river/.local/bin/codex',
  claude: process.env.BATON_CLAUDE ?? '/Users/river/.local/bin/claude',
  dsh: process.env.BATON_DSH ?? resolve('work/p0/tools/node_modules/.bin/dsh'),
  antigravity: process.env.BATON_AGY ?? '/Users/river/.local/bin/agy',
};
/** Version as reported by the binary itself, so evidence never carries a stale label. */
function version(binary: string) {
  const r = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 20000 });
  const m = (r.stdout + r.stderr).match(/\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/);
  if (r.status !== 0 || !m) throw new Error('cannot read version of ' + binary);
  return m[0];
}
const store = new Store(resolve(state, 'control.sqlite')),
  registry = new Registry(store),
  artifacts = resolve(state, 'artifacts');
const results: Record<string, unknown>[] = [];
const record = (item: Record<string, unknown>) => {
  results.push(item);
  writeFileSync(
    resolve(lab, 'acceptance.json'),
    JSON.stringify({ state, lab, node: process.version, results }, null, 2),
  );
  console.log(JSON.stringify(item));
};
const factory = (id: string) =>
  new NativeDriver(resolve(state, 'native'), registry.get(id), python, worker);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
function fixture(label: string, core: Core) {
  const repo = resolve(lab, label + '-repo');
  mkdirSync(repo);
  git(repo, ['init', '-q']);
  writeFileSync(
    resolve(repo, 'calc.py'),
    'def add(a,b):\n    return a-b\ndef multiply(a,b):\n    return a+b\n',
  );
  git(repo, ['add', 'calc.py']);
  git(repo, [
    '-c',
    'user.name=Baton fixture',
    '-c',
    'user.email=baton@example.invalid',
    'commit',
    '-qm',
    'test: add isolated certification fixture',
  ]);
  const cwd = new Workspaces(core, artifacts).create(repo, resolve(lab, label + '-worktree'));
  const project = 'baton-certify-' + label;
  core.policy(project, 'authorized isolated certification probe', [cwd], ['launch', 'deliver']);
  return core.create({
    projectId: project,
    goal: 'Implement correct addition and multiplication in calc.py. Preserve function signatures; modify only calc.py. Do not commit.',
    scope: 'calc.py only',
    acceptance,
    workspace: cwd,
  });
}
async function execute(core: Core, driver: NativeDriver, taskId: string) {
  core.launch(taskId);
  const runId = core.task(taskId).activeRun!;
  core.step();
  const deadline = Date.now() + 210000;
  while (core.task(taskId).activeRun && Date.now() < deadline) {
    await sleep(200);
    // Reviewer sessions wait for a correction; certification judges only the first round.
    if (driver.job(runId)?.awaiting) driver.closeInput(runId);
    driver.ensureSupervisors();
    core.recover();
    core.step();
  }
  if (core.task(taskId).activeRun) {
    core.cancel(taskId);
    core.step();
    for (let i = 0; i < 75 && core.task(taskId).activeRun; i++) {
      await sleep(200);
      driver.ensureSupervisors();
      core.recover();
    }
    throw new Error('native execution timeout');
  }
  const job = driver.job(runId)!;
  if (!job.success || !job.cleanup?.quiescent || job.cancelled)
    throw new Error('native run failed: ' + (job.error ?? 'unknown'));
  return job;
}
const candidates: { harness: string; taskId: string; candidateId: string }[] = [];
try {
  for (const kind of ['codex', 'claude', 'dsh', 'antigravity'] as Kind[]) {
    if (!only.has(kind)) continue;
    let config: Integration;
    try {
      const binary = realpathSync(launchers[kind]);
      const isAgy = kind === 'antigravity';
      config = registry.register({
        id: kind,
        kind: isAgy ? 'acp' : kind,
        command: isAgy ? [binary, 'acp', '--disable-telemetry'] : [binary],
        version: version(binary),
        environment: isAgy ? 'minimal' : 'builtin',
        declared: ['execute', 'stop', 'workspace_write'],
      });
      record({ case: 'register', harness: kind, version: config.version, binary });
    } catch (e) {
      record({ case: 'register', harness: kind, passed: false, error: String(e) });
      continue;
    }
    if (registry.eligible(kind, 'developer')) {
      record({ case: 'developer-probe', harness: kind, skipped: 'already certified' });
      const prevTask = store
        .all<Task>('tasks')
        .filter(
          (t) =>
            t.projectId === 'baton-certify-developer-' + kind &&
            !t.activeRun &&
            t.status !== 'DONE' &&
            store.all<{ taskId: string }>('attempts').filter((a) => a.taskId === t.id).length < 6,
        )
        .at(-1);
      const prevCand = prevTask
        ? store
            .all<Candidate>('candidates')
            .filter((c) => c.taskId === prevTask.id && c.specVersion === prevTask.specVersion)
            .at(-1)
        : undefined;
      if (prevTask && prevCand)
        candidates.push({ harness: kind, taskId: prevTask.id, candidateId: prevCand.id });
      continue;
    }
    const driver = factory(kind),
      core = new Core(store, driver);
    try {
      const t = fixture('developer-' + kind, core);
      core.queue(t.id);
      core.advance(t.id, 'IMPLEMENT');
      const job = await execute(core, driver, t.id),
        ws = new Workspaces(core, artifacts),
        c = ws.freeze(t.id),
        run = ws.check(c.id, check);
      if (run.passed) registry.certify(kind, job, c, run);
      record({
        case: 'developer-probe',
        harness: kind,
        version: config.version,
        model: job.model,
        taskId: t.id,
        runId: job.runId,
        candidateId: c.id,
        checkId: run.id,
        passed: run.passed && registry.eligible(kind, 'developer'),
      });
      if (run.passed) candidates.push({ harness: kind, taskId: t.id, candidateId: c.id });
    } catch (e) {
      record({
        case: 'developer-probe',
        harness: kind,
        passed: false,
        error: e instanceof Error ? e.message : String(e),
      });
    } finally {
      driver.close();
    }
  }
  for (const reviewer of reviewerKinds) {
    if (!only.has(reviewer)) continue;
    const author = candidates.find((c) => c.harness !== reviewer);
    if (registry.eligible(reviewer, 'reviewer'))
      record({ case: 'reviewer-probe', harness: reviewer, skipped: 'already certified' });
    else if (!author)
      record({
        case: 'reviewer-probe',
        harness: reviewer,
        passed: false,
        blocked: 'no candidate from another harness in this run',
      });
    else {
      const driver = factory(reviewer),
        core = new Core(store, driver),
        reviews = new Reviews(core, driver, artifacts);
      const streak: Review[] = [];
      const attempts: Record<string, unknown>[] = [];
      try {
        const t = core.task(author.taskId);
        if (t.phase === 'IMPLEMENT') {
          core.advance(author.taskId, 'VERIFY', false);
          core.advance(author.taskId, 'REVIEW');
        }
        for (let i = 0; i < REVIEWER_PROBES + 2 && streak.length < REVIEWER_PROBES; i++) {
          const snapshot = reviews.prepare(author.candidateId);
          const revision = reviews.revision(core.task(author.taskId).workspace);
          driver.context = reviews.packet(author.candidateId);
          driver.execution = { workspace: snapshot.workspace, role: 'reviewer' };
          if (core.task(author.taskId).status !== 'QUEUED') core.retry(author.taskId);
          const job = await execute(core, driver, author.taskId);
          const review = reviews.record(
            job.runId,
            author.candidateId,
            snapshot.workspace,
            snapshot.hash,
            null,
            revision,
          );
          attempts.push({ reviewId: review.id, valid: review.valid, error: review.error });
          if (review.valid && review.output?.verdict !== 'inconclusive') streak.push(review);
          else streak.length = 0;
        }
        if (streak.length >= REVIEWER_PROBES) reviews.certifyReviewer(streak.map((r) => r.id));
        record({
          case: 'reviewer-probe',
          harness: reviewer,
          author: author.harness,
          attempts,
          model: streak[0]?.model,
          passed: registry.eligible(reviewer, 'reviewer'),
        });
      } catch (e) {
        record({
          case: 'reviewer-probe',
          harness: reviewer,
          attempts,
          passed: false,
          error: e instanceof Error ? e.message : String(e),
        });
      } finally {
        driver.close();
      }
    }
  }
  const roles = store.all<Integration>('integrations').map((i) => ({
    id: i.id,
    version: i.version,
    developer: registry.eligible(i.id, 'developer'),
    reviewer: registry.eligible(i.id, 'reviewer'),
  }));
  record({ case: 'summary', roles });
} finally {
  store.close();
}
