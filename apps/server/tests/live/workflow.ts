/** Explicit real-model acceptance. Uses only fresh disposable repositories under work/p0. */
import { mkdirSync, writeFileSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../../src/store/store.js';
import { Core } from '../../src/core/core.js';
import type { Task, Review, Finding } from '../../src/domain/types.js';
import { NativeDriver } from '../../src/agents/native-driver.js';
import { Registry } from '../../src/agents/registry.js';
import { hash } from '../../src/domain/hash.js';
import { Workspaces, git } from '../../src/workspace/workspace.js';
import { REVIEWER_PROBES, Reviews } from '../../src/workflow/reviews.js';
import { Workflow } from '../../src/workflow/workflow.js';
const directory = resolve(
  'work/p0/p3',
  'live-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 6),
);
mkdirSync(directory, { recursive: true });
const store = new Store(resolve(directory, 'control.sqlite')),
  registry = new Registry(store);
const artifacts = resolve(directory, 'artifacts');
const configs = [
  {
    id: 'codex',
    kind: 'codex' as const,
    command: [realpathSync('/Users/river/.local/bin/codex')],
    version: '0.160.0',
  },
  {
    id: 'claude',
    kind: 'claude' as const,
    command: [realpathSync('/Users/river/.local/bin/claude')],
    version: '2.1.90',
  },
  {
    id: 'dsh',
    kind: 'dsh' as const,
    command: [realpathSync('work/p0/tools/node_modules/.bin/dsh')],
    version: '0.2.1-rc.5',
  },
];
for (const c of configs)
  registry.register({
    ...c,
    environment: 'builtin',
    declared: ['execute', 'stop', 'workspace_write'],
  });
const factory = (id: string) =>
  new NativeDriver(
    resolve(directory, 'native'),
    registry.get(id),
    resolve('work/p0/venv/bin/python'),
    resolve('packages/harness/runtime/worker.py'),
  );
const results: Record<string, unknown>[] = [];
const record = (item: Record<string, unknown>) => {
  results.push(item);
  writeFileSync(
    resolve(directory, 'acceptance.json'),
    JSON.stringify({ directory, results }, null, 2),
  );
  console.log(JSON.stringify(item));
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const acceptance = [
  'add(2,3) == 5 and add(-2,1) == -1',
  'multiply(2,3) == 6 and multiply(-2,3) == -6',
];
const both = [
  '/usr/local/bin/python3',
  '-B',
  '-c',
  'from calc import add,multiply; assert add(2,3)==5; assert add(-2,1)==-1; assert multiply(2,3)==6; assert multiply(-2,3)==-6',
];
function fixture(label: string, core: Core) {
  const repo = resolve(directory, label + '-repo');
  mkdirSync(repo);
  git(repo, ['init', '-q']);
  writeFileSync(
    resolve(repo, 'calc.py'),
    'def add(a,b):\n    return a-b\ndef multiply(a,b):\n    return a+b\n',
  );
  git(repo, ['add', 'calc.py']);
  git(repo, ['diff', '--cached', '--stat']);
  git(repo, ['diff', '--cached']);
  git(repo, [
    '-c',
    'user.name=Baton fixture',
    '-c',
    'user.email=baton@example.invalid',
    'commit',
    '-qm',
    'test: add isolated workflow fixture',
  ]);
  const cwd = new Workspaces(core, artifacts).create(repo, resolve(directory, label + '-worktree'));
  core.policy(label, 'authorized isolated P3 acceptance', [cwd], ['launch', 'deliver']);
  return core.create({
    projectId: label,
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
    if (driver.job(runId)?.awaiting) driver.closeInput(runId);
    driver.ensureSupervisors();
    core.recover();
    core.step();
  }
  if (core.task(taskId).activeRun) {
    core.cancel(taskId);
    core.step();
    throw new Error('native execution timeout');
  }
  const job = driver.job(runId)!;
  if (!job.success || !job.cleanup?.quiescent || job.cancelled)
    throw new Error('native run failed: ' + (job.error ?? 'unknown'));
  return job;
}
try {
  let probeTask = '',
    probeCandidate = '';
  for (const config of configs) {
    const driver = factory(config.id),
      core = new Core(store, driver);
    try {
      const t = fixture('probe-' + config.id, core);
      core.queue(t.id);
      core.advance(t.id, 'IMPLEMENT');
      const job = await execute(core, driver, t.id),
        ws = new Workspaces(core, artifacts),
        c = ws.freeze(t.id),
        check = ws.check(c.id, both);
      registry.certify(config.id, job, c, check);
      record({
        case: 'developer-probe',
        harness: config.id,
        taskId: t.id,
        runId: job.runId,
        model: job.model,
        candidateId: c.id,
        checkId: check.id,
        passed: check.passed,
      });
      if (config.id === 'codex') {
        probeTask = t.id;
        probeCandidate = c.id;
      }
    } finally {
      driver.close();
    }
  }
  {
    const driver = factory('claude'),
      core = new Core(store, driver),
      reviews = new Reviews(core, driver, artifacts);
    try {
      core.advance(probeTask, 'VERIFY', false);
      core.advance(probeTask, 'REVIEW');
      // P5: the review role needs three consecutive first-round valid probes (R2.12).
      const streak: Review[] = [];
      let review: Review | undefined;
      for (let i = 0; i < REVIEWER_PROBES + 2 && streak.length < REVIEWER_PROBES; i++) {
        const snapshot = reviews.prepare(probeCandidate);
        driver.context = reviews.packet(probeCandidate);
        driver.execution = { workspace: snapshot.workspace, role: 'reviewer' };
        if (core.task(probeTask).status !== 'QUEUED') core.retry(probeTask);
        const job = await execute(core, driver, probeTask);
        review = reviews.record(job.runId, probeCandidate, snapshot.workspace, snapshot.hash);
        if (review.valid) streak.push(review);
        else streak.length = 0;
      }
      if (streak.length >= REVIEWER_PROBES) reviews.certifyReviewer(streak.map((r) => r.id));
      const passed =
        review?.valid === true &&
        review.output?.verdict === 'pass' &&
        registry.eligible('claude', 'reviewer');
      record({
        case: 'reviewer-probe',
        harness: 'claude',
        reviewId: review?.id,
        model: review?.model,
        independent: review?.independent,
        passed,
        error: review?.error,
      });
      if (!passed) throw new Error('reviewer certification failed');
    } finally {
      driver.close();
    }
  }
  const workflow = new Workflow(store, factory, artifacts);
  for (const [label, author] of [
    ['normal', 'codex'],
    ['check-failure', 'dsh'],
    ['missing-requirement', 'codex'],
  ]) {
    const driver = factory(author),
      core = new Core(store, driver);
    const task = fixture(label, core);
    driver.close();
    workflow.configure(task.id, {
      developer: author,
      reviewers: ['claude'],
      humanRequired: false,
      checks: [
        {
          id: 'required',
          argv:
            label === 'missing-requirement'
              ? both
                  .slice(0, 3)
                  .concat('from calc import add; assert add(2,3)==5; assert add(-2,1)==-1')
              : both,
          timeoutMs: 20000,
        },
      ],
    });
    let injected = false;
    const deadline = Date.now() + 600000;
    while (Date.now() < deadline) {
      const p = workflow.get(task.id),
        t = store.get<Task>('tasks', task.id)!;
      if (
        label !== 'normal' &&
        !injected &&
        p.stage === 'develop' &&
        t.phase === 'IMPLEMENT' &&
        p.runId
      ) {
        const observer = factory(author);
        try {
          const job = observer.job(p.runId);
          if (job?.success && observer.inspect(p.runId) === 'stopped') {
            const file = resolve(task.workspace, 'calc.py'),
              before = hash(readFileSync(file));
            writeFileSync(
              file,
              `def add(a,b):\n    return a${label === 'check-failure' ? '-' : '+'}b\ndef multiply(a,b):\n    return a${label === 'missing-requirement' ? '+' : '*'}b\n`,
            );
            injected = true;
            record({
              case: 'controlled-defect-injection',
              scenario: label,
              taskId: task.id,
              afterStoppedRun: p.runId,
              beforeHash: before,
              afterHash: hash(readFileSync(file)),
              passed: true,
            });
          }
        } finally {
          observer.close();
        }
      }
      const current = workflow.tick(task.id);
      if (['DONE', 'FAILED', 'WAITING_INPUT', 'CANCELLED'].includes(current.status)) break;
      await sleep(200);
    }
    const t = store.get<Task>('tasks', task.id)!,
      p = workflow.get(task.id);
    const reviews = store.all<Review>('reviews').filter((r) => r.taskId === task.id),
      findings = store.all<Finding>('findings').filter((f) => f.taskId === task.id);
    const passed =
      t.status === 'DONE' &&
      (label === 'normal' || (injected && t.repairRounds === 1)) &&
      reviews.every((r) => r.valid && r.independent);
    record({
      case: 'workflow',
      scenario: label,
      author,
      reviewer: 'claude',
      taskId: task.id,
      status: t.status,
      candidateId: p.candidateId,
      repairRounds: t.repairRounds,
      checkIds: p.checkIds,
      reviewIds: reviews.map((r) => r.id),
      verdicts: reviews.map((r) => r.output?.verdict),
      resolvedFindings: findings.filter((f) => f.status === 'resolved').map((f) => f.id),
      failures: p.failures,
      passed,
    });
    if (!passed) throw new Error('workflow acceptance failed: ' + label + ' ' + t.status);
  }
  record({ case: 'complete', passed: true });
} catch (error) {
  record({
    case: 'error',
    error: error instanceof Error ? error.message : 'unknown',
    passed: false,
  });
  process.exitCode = 1;
} finally {
  // Stop only runs belonging to this disposable acceptance store on a failed runner.
  for (const task of store.all<Task>('tasks').filter((t) => t.activeRun)) {
    const driver = factory('codex'),
      core = new Core(store, driver);
    try {
      core.cancel(task.id);
      core.step();
      for (let i = 0; i < 100 && core.task(task.id).activeRun; i++) {
        await sleep(200);
        core.recover();
        core.step();
      }
    } finally {
      driver.close();
    }
  }
  store.close();
  writeFileSync(resolve('work/p0/p3/latest-live.txt'), directory + '\n');
}
